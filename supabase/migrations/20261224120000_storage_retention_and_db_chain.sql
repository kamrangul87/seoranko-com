-- Storage retention for the Supabase FREE plan (500 MB DB) + chaining crawl
-- ticks from the database (2026-12-24).
--
-- Before: 268 MB, of which fix_strategies_crawl_url_jobs 83 MB (page HTML),
-- run_emits 78 MB, crawl_link_edges 37 MB. A 167-page crawl stored ~54 MB of
-- raw HTML; a 2,000-page crawl would add ~600 MB. Past 500 MB the DB goes
-- read-only and the whole app stops.
--
-- Rules:
--   * Page HTML (body_html) is working data: cleared on every terminal run.
--   * Per site (or detect origin) full detail — jobs, emits, link edges, the
--     run's link graph / sitemap inspection JSON — is kept for the latest 2
--     terminal runs only. Older runs keep the run summary row; findings and
--     finding evidence are never touched.
--   * Never touched: any crawl run referenced by fix_outcomes.recrawl_result
--     (proof pages), e2e_runs.crawl_run_id or fix_missions.crawl_run_id, and
--     queued/running runs.

-- 1. Columns ------------------------------------------------------------------
ALTER TABLE public.fix_strategies_crawl_runs
  ADD COLUMN IF NOT EXISTS detected_platform text,
  ADD COLUMN IF NOT EXISTS page_findings_published_at timestamptz;

COMMENT ON COLUMN public.fix_strategies_crawl_runs.detected_platform IS
  'Platform fingerprint (wordpress, shopify, …) taken from a stored page before its HTML is cleared — the Sites page reads this, not body_html.';
COMMENT ON COLUMN public.fix_strategies_crawl_runs.page_findings_published_at IS
  'When per-page findings were published (before post-crawl): a failing post-crawl check never hides them.';

ALTER TABLE public.fix_strategies_crawl_url_jobs
  ADD COLUMN IF NOT EXISTS x_robots_tag text;

COMMENT ON COLUMN public.fix_strategies_crawl_url_jobs.x_robots_tag IS
  'X-Robots-Tag response header seen by the crawl, so post-crawl checks reuse the crawl''s fetch instead of re-requesting the page.';

-- 2. Cleanup log (new public table: RLS + explicit grants, service_role only) --
CREATE TABLE IF NOT EXISTS public.crawl_storage_cleanup_log (
  id bigserial PRIMARY KEY,
  ran_at timestamptz NOT NULL DEFAULT now(),
  trigger text NOT NULL,
  removed jsonb NOT NULL,
  db_bytes_before bigint NOT NULL,
  db_bytes_after bigint NOT NULL,
  duration_ms integer NOT NULL,
  finished boolean NOT NULL
);

ALTER TABLE public.crawl_storage_cleanup_log ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crawl_storage_cleanup_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.crawl_storage_cleanup_log_id_seq TO service_role;
-- Operator data only: never read with a user session.
REVOKE ALL ON public.crawl_storage_cleanup_log FROM authenticated;
-- anon: no grants (not public data).
REVOKE ALL ON public.crawl_storage_cleanup_log FROM anon;

-- 3. Storage status (size budget + 70 % guard read this) ---------------------
CREATE OR REPLACE FUNCTION public.crawl_storage_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'limit_bytes', 524288000,
    'pct', round(100.0 * pg_database_size(current_database()) / 524288000, 1)
  );
$$;

REVOKE EXECUTE ON FUNCTION public.crawl_storage_status() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crawl_storage_status() TO service_role;

-- 4. Cleanup: batched, time-limited, logged -----------------------------------
CREATE OR REPLACE FUNCTION public.crawl_storage_cleanup(
  p_time_budget_ms integer DEFAULT 20000,
  p_batch integer DEFAULT 500,
  p_trigger text DEFAULT 'manual'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  t0 timestamptz := clock_timestamp();
  deadline timestamptz := clock_timestamp() + make_interval(secs => greatest(p_time_budget_ms, 1000) / 1000.0);
  db_before bigint := pg_database_size(current_database());
  body_batch int := greatest(1, least(p_batch, 50));
  n int;
  n_bodies int := 0;
  n_jobs int := 0;
  n_emits int := 0;
  n_edges int := 0;
  n_json int := 0;
  finished boolean := true;
  result jsonb;
BEGIN
  -- One cleanup at a time.
  IF NOT pg_try_advisory_xact_lock(hashtext('seoranko_crawl_storage_cleanup')) THEN
    RETURN jsonb_build_object('skipped', 'another cleanup is running');
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.storage_keep_runs (id uuid PRIMARY KEY) ON COMMIT DROP;
  TRUNCATE pg_temp.storage_keep_runs;

  INSERT INTO pg_temp.storage_keep_runs (id)
  SELECT id FROM (
    SELECT id, row_number() OVER (
      PARTITION BY COALESCE(site_id::text, user_id::text || '|' || COALESCE(detect_origin, ''))
      ORDER BY created_at DESC
    ) AS rn
    FROM public.fix_strategies_crawl_runs
    WHERE status IN ('complete', 'partial', 'failed', 'cancelled')
  ) t
  WHERE rn <= 2
  ON CONFLICT DO NOTHING;

  INSERT INTO pg_temp.storage_keep_runs (id)
  SELECT id FROM public.fix_strategies_crawl_runs WHERE status IN ('queued', 'running')
  ON CONFLICT DO NOTHING;

  -- Proof pages / outcomes / e2e / missions reference these runs.
  INSERT INTO pg_temp.storage_keep_runs (id)
  SELECT DISTINCT (recrawl_result ->> 'crawlRunId')::uuid
  FROM public.fix_outcomes
  WHERE recrawl_result ? 'crawlRunId'
    AND (recrawl_result ->> 'crawlRunId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ON CONFLICT DO NOTHING;

  INSERT INTO pg_temp.storage_keep_runs (id)
  SELECT crawl_run_id FROM public.e2e_runs WHERE crawl_run_id IS NOT NULL
  ON CONFLICT DO NOTHING;

  INSERT INTO pg_temp.storage_keep_runs (id)
  SELECT crawl_run_id FROM public.fix_missions WHERE crawl_run_id IS NOT NULL
  ON CONFLICT DO NOTHING;

  -- a) Page HTML of every terminal run (small batches: bodies are large).
  LOOP
    EXIT WHEN clock_timestamp() > deadline;
    UPDATE public.fix_strategies_crawl_url_jobs SET body_html = NULL
    WHERE id IN (
      SELECT j.id
      FROM public.fix_strategies_crawl_url_jobs j
      JOIN public.fix_strategies_crawl_runs r ON r.id = j.run_id
      WHERE r.status IN ('complete', 'partial', 'failed', 'cancelled')
        AND j.body_html IS NOT NULL
      LIMIT body_batch
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    n_bodies := n_bodies + n;
    EXIT WHEN n = 0;
  END LOOP;

  -- b) Detail rows of terminal runs outside the keep set.
  LOOP
    EXIT WHEN clock_timestamp() > deadline;
    DELETE FROM public.fix_strategies_run_emits
    WHERE id IN (
      SELECT e.id
      FROM public.fix_strategies_run_emits e
      JOIN public.fix_strategies_crawl_runs r ON r.id = e.run_id
      WHERE r.status IN ('complete', 'partial', 'failed', 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM pg_temp.storage_keep_runs k WHERE k.id = e.run_id)
      LIMIT p_batch
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    n_emits := n_emits + n;
    EXIT WHEN n = 0;
  END LOOP;

  LOOP
    EXIT WHEN clock_timestamp() > deadline;
    DELETE FROM public.fix_strategies_crawl_link_edges
    WHERE id IN (
      SELECT e.id
      FROM public.fix_strategies_crawl_link_edges e
      JOIN public.fix_strategies_crawl_runs r ON r.id = e.run_id
      WHERE r.status IN ('complete', 'partial', 'failed', 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM pg_temp.storage_keep_runs k WHERE k.id = e.run_id)
      LIMIT p_batch
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    n_edges := n_edges + n;
    EXIT WHEN n = 0;
  END LOOP;

  LOOP
    EXIT WHEN clock_timestamp() > deadline;
    DELETE FROM public.fix_strategies_crawl_url_jobs
    WHERE id IN (
      SELECT j.id
      FROM public.fix_strategies_crawl_url_jobs j
      JOIN public.fix_strategies_crawl_runs r ON r.id = j.run_id
      WHERE r.status IN ('complete', 'partial', 'failed', 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM pg_temp.storage_keep_runs k WHERE k.id = j.run_id)
      LIMIT p_batch
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    n_jobs := n_jobs + n;
    EXIT WHEN n = 0;
  END LOOP;

  -- c) Large JSON on run rows outside the keep set (the summary row stays).
  IF clock_timestamp() <= deadline THEN
    UPDATE public.fix_strategies_crawl_runs r
    SET link_graph = NULL, sitemap_inspection = NULL
    WHERE r.status IN ('complete', 'partial', 'failed', 'cancelled')
      AND (r.link_graph IS NOT NULL OR r.sitemap_inspection IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM pg_temp.storage_keep_runs k WHERE k.id = r.id);
    GET DIAGNOSTICS n_json = ROW_COUNT;
  END IF;

  finished := clock_timestamp() <= deadline;

  result := jsonb_build_object(
    'bodies_cleared', n_bodies,
    'emits_deleted', n_emits,
    'link_edges_deleted', n_edges,
    'jobs_deleted', n_jobs,
    'run_json_cleared', n_json,
    'kept_runs', (SELECT count(*) FROM pg_temp.storage_keep_runs),
    'finished', finished
  );

  INSERT INTO public.crawl_storage_cleanup_log
    (trigger, removed, db_bytes_before, db_bytes_after, duration_ms, finished)
  VALUES (
    left(coalesce(p_trigger, 'manual'), 40),
    result,
    db_before,
    pg_database_size(current_database()),
    (extract(epoch FROM clock_timestamp() - t0) * 1000)::int,
    finished
  );

  RAISE LOG 'crawl_storage_cleanup %: %', p_trigger, result;
  RETURN result;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.crawl_storage_cleanup(integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crawl_storage_cleanup(integer, integer, text) TO service_role;

-- 5. Chain the next crawl tick from the database (pg_net) ----------------------
-- A tick chained by an HTTP self-call carries the caller's trace, and Vercel's
-- loop detection answered 508 after a few hops (run 0f13283c, 09:39:29). A
-- request sent by pg_net starts fresh, like the minute heartbeat.
CREATE OR REPLACE FUNCTION public.request_crawl_tick(p_run_id uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, net, vault
AS $$
DECLARE
  secret text;
  request_id bigint;
BEGIN
  SELECT decrypted_secret INTO secret
  FROM vault.decrypted_secrets
  WHERE name = 'heartbeat_cron_secret'
  LIMIT 1;

  IF secret IS NULL OR length(secret) = 0 THEN
    RAISE WARNING 'request_crawl_tick: vault secret heartbeat_cron_secret missing';
    RETURN NULL;
  END IF;

  SELECT net.http_post(
    url := 'https://www.seoranko.com/api/internal/crawl-tick',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || secret
    ),
    body := jsonb_build_object('runId', p_run_id),
    timeout_milliseconds := 10000
  ) INTO request_id;

  RETURN request_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.request_crawl_tick(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_crawl_tick(uuid) TO service_role;

-- 6. Recovery: a run whose pages were all checked may move failed → partial
--    ("Complete with errors") once its page findings are published. Every
--    other terminal transition stays blocked.
CREATE OR REPLACE FUNCTION public.fix_strategies_crawl_runs_keep_terminal()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'failed'
     AND NEW.status = 'partial'
     AND NEW.page_findings_published_at IS NOT NULL
     AND NEW.partial_reason LIKE 'Complete with errors%' THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('complete', 'partial', 'failed', 'cancelled')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status := OLD.status;
    NEW.progress_phase := OLD.progress_phase;
    NEW.finished_at := OLD.finished_at;
    NEW.error_detail := OLD.error_detail;
    NEW.partial_reason := OLD.partial_reason;
    NEW.is_partial := OLD.is_partial;
    NEW.cancelled_at := OLD.cancelled_at;
    NEW.cancelled_by := OLD.cancelled_by;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fix_strategies_crawl_runs_keep_terminal() FROM PUBLIC, anon, authenticated;

-- 7. Daily schedule (pg_cron): cleanup, then VACUUM so freed space is reused.
DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job
  WHERE jobname IN ('seoranko-storage-cleanup', 'seoranko-storage-vacuum');
EXCEPTION
  WHEN undefined_table OR undefined_function THEN NULL;
END $$;

SELECT cron.schedule(
  'seoranko-storage-cleanup',
  '17 3 * * *',
  $cron$SELECT public.crawl_storage_cleanup(240000, 500, 'cron')$cron$
);

SELECT cron.schedule(
  'seoranko-storage-vacuum',
  '47 3 * * *',
  $cron$VACUUM (ANALYZE) public.fix_strategies_crawl_url_jobs, public.fix_strategies_run_emits, public.fix_strategies_crawl_link_edges, public.fix_strategies_crawl_runs$cron$
);
