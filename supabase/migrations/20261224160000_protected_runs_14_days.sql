-- Protected test runs keep full detail for 14 days only (2026-12-24).
--
-- The fixture site held 8.27 MB after #307 because all 173 of its crawl runs
-- are referenced by e2e_runs or fix_outcomes and were protected forever
-- (+~0.1 MB a day). Now a referenced run is protected for 14 days after it
-- was created. After that it keeps everything proof pages read — the run
-- summary row, the e2e_runs row, fix_outcomes rows and run items, none of
-- which crawl_storage_cleanup ever deletes — and its emits, job rows and link
-- data are cleaned like any other run's. fix_outcomes and proof pages are
-- never deleted.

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
  n_agg_rows int := 0;
  n_emits_aggregated int := 0;
  agg_run uuid;
  finished boolean := true;
  result jsonb;
BEGIN
  -- One cleanup at a time.
  IF NOT pg_try_advisory_xact_lock(hashtext('seoranko_crawl_storage_cleanup')) THEN
    RETURN jsonb_build_object('skipped', 'another cleanup is running');
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.storage_keep_runs (id uuid PRIMARY KEY) ON COMMIT DROP;
  TRUNCATE pg_temp.storage_keep_runs;
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.storage_protected_runs (id uuid PRIMARY KEY) ON COMMIT DROP;
  TRUNCATE pg_temp.storage_protected_runs;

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

  -- Never touched beyond page HTML: active runs, and — for 14 days — runs
  -- that proof pages / outcomes / e2e / missions reference. After 14 days a
  -- referenced run keeps what proof pages read (the run summary row, the
  -- e2e_runs row, fix_outcomes and run items — none of which this function
  -- touches) and its emits, job rows and link data are cleaned like any run.
  INSERT INTO pg_temp.storage_protected_runs (id)
  SELECT id FROM public.fix_strategies_crawl_runs WHERE status IN ('queued', 'running')
  ON CONFLICT DO NOTHING;

  INSERT INTO pg_temp.storage_protected_runs (id)
  SELECT r.id
  FROM public.fix_strategies_crawl_runs r
  WHERE r.created_at > now() - interval '14 days'
    AND (
      EXISTS (
        SELECT 1 FROM public.fix_outcomes o
        WHERE o.recrawl_result ? 'crawlRunId'
          AND (o.recrawl_result ->> 'crawlRunId') = r.id::text
      )
      OR EXISTS (SELECT 1 FROM public.e2e_runs e WHERE e.crawl_run_id = r.id)
      OR EXISTS (SELECT 1 FROM public.fix_missions m WHERE m.crawl_run_id = r.id)
    )
  ON CONFLICT DO NOTHING;

  INSERT INTO pg_temp.storage_keep_runs (id)
  SELECT id FROM pg_temp.storage_protected_runs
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

  -- c2) Every finished, unprotected run (the latest 2 included): per-edge
  --     link rows dropped (no reader; the run's link graph JSON keeps the
  --     graph) and "left alone" emits aggregated per (check, verdict).
  LOOP
    EXIT WHEN clock_timestamp() > deadline;
    DELETE FROM public.fix_strategies_crawl_link_edges
    WHERE id IN (
      SELECT e.id
      FROM public.fix_strategies_crawl_link_edges e
      JOIN public.fix_strategies_crawl_runs r ON r.id = e.run_id
      WHERE r.status IN ('complete', 'partial', 'failed', 'cancelled')
        AND NOT EXISTS (SELECT 1 FROM pg_temp.storage_protected_runs p WHERE p.id = e.run_id)
      LIMIT p_batch
    );
    GET DIAGNOSTICS n = ROW_COUNT;
    n_edges := n_edges + n;
    EXIT WHEN n = 0;
  END LOOP;

  FOR agg_run IN
    SELECT DISTINCT e.run_id
    FROM public.fix_strategies_run_emits e
    JOIN public.fix_strategies_crawl_runs r ON r.id = e.run_id
    WHERE r.status IN ('complete', 'partial', 'failed', 'cancelled')
      AND e.payload ->> 'bucket' = 'internal'
      AND COALESCE(e.payload -> 'evidenceValues' ->> 'aggregated', 'false') <> 'true'
      AND NOT EXISTS (SELECT 1 FROM pg_temp.storage_protected_runs p WHERE p.id = e.run_id)
  LOOP
    EXIT WHEN clock_timestamp() > deadline;
    INSERT INTO public.fix_strategies_run_emits (run_id, payload)
    SELECT agg_run,
      (array_agg(e.payload ORDER BY e.id))[1]
        || jsonb_build_object(
          'pageUrl', '',
          'detail', count(DISTINCT e.payload ->> 'pageUrl') || ' pages left alone (' || (e.payload ->> 'verdict') || ')',
          'evidenceValues', jsonb_build_object(
            'aggregated', true,
            'pages', count(DISTINCT e.payload ->> 'pageUrl'),
            'samplePages', to_jsonb((array_agg(DISTINCT e.payload ->> 'pageUrl'))[1:5])
          )
        )
    FROM public.fix_strategies_run_emits e
    WHERE e.run_id = agg_run
      AND e.payload ->> 'bucket' = 'internal'
      AND COALESCE(e.payload -> 'evidenceValues' ->> 'aggregated', 'false') <> 'true'
    GROUP BY e.payload ->> 'topicId', e.payload ->> 'verdict';
    GET DIAGNOSTICS n = ROW_COUNT;
    n_agg_rows := n_agg_rows + n;
    DELETE FROM public.fix_strategies_run_emits e
    WHERE e.run_id = agg_run
      AND e.payload ->> 'bucket' = 'internal'
      AND COALESCE(e.payload -> 'evidenceValues' ->> 'aggregated', 'false') <> 'true';
    GET DIAGNOSTICS n = ROW_COUNT;
    n_emits_aggregated := n_emits_aggregated + n;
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
    'internal_emits_aggregated', n_emits_aggregated,
    'aggregate_rows_written', n_agg_rows,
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
