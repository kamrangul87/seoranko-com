-- Site monitor: a daily check of what can stop Google indexing a site, one
-- incident per confirmed break, and an email outbox.
--
-- The browser role reads its own rows only. Every write goes through the
-- server (service role) after the site-owner check.

-- 1. Preferences (one row per site) -------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_preferences (
  site_id uuid PRIMARY KEY REFERENCES public.connected_sites (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  monitoring_enabled boolean NOT NULL DEFAULT true,
  -- Turned off by the unsubscribe link; checks and in-app alerts continue.
  email_enabled boolean NOT NULL DEFAULT true,
  -- Critical alerts are always immediate; this is for the others.
  noncritical_delivery text NOT NULL DEFAULT 'immediate'
    CHECK (noncritical_delivery IN ('immediate', 'digest')),
  unsubscribe_token uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Watched pages ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.monitor_watched_urls (
  site_id uuid NOT NULL REFERENCES public.connected_sites (id) ON DELETE CASCADE,
  url text NOT NULL CHECK (length(url) <= 2048),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  position smallint NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'owner')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, url)
);

-- 3. Schedule, lease, baseline and the unconfirmed breaks of each site --------
CREATE TABLE IF NOT EXISTS public.monitor_state (
  site_id uuid PRIMARY KEY REFERENCES public.connected_sites (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  confirm_at timestamptz,
  confirm_attempts smallint NOT NULL DEFAULT 0,
  pending jsonb NOT NULL DEFAULT '[]'::jsonb,
  lease_until timestamptz,
  baseline jsonb,
  baseline_at timestamptz,
  last_check_at timestamptz,
  last_outcome text,
  unreachable_days smallint NOT NULL DEFAULT 0,
  last_unreachable_day date,
  manual_requested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS monitor_state_due_idx ON public.monitor_state (next_check_at);
CREATE INDEX IF NOT EXISTS monitor_state_confirm_idx
  ON public.monitor_state (confirm_at) WHERE confirm_at IS NOT NULL;

-- 4. Check records: values and a hash, never page bodies ----------------------
CREATE TABLE IF NOT EXISTS public.monitor_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES public.connected_sites (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('daily', 'confirm')),
  outcome text NOT NULL CHECK (outcome IN ('healthy', 'break', 'unreachable')),
  checked_at timestamptz NOT NULL DEFAULT now(),
  requests smallint NOT NULL DEFAULT 0,
  hash text NOT NULL,
  -- NULL after 90 days: only the daily summary is kept.
  "values" jsonb
);
CREATE INDEX IF NOT EXISTS monitor_checks_site_idx
  ON public.monitor_checks (site_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS monitor_checks_age_idx ON public.monitor_checks (checked_at);

-- 5. Incidents ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.monitor_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.connected_sites (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('critical', 'warning', 'info')),
  subject text NOT NULL,
  -- [{ url, before, after }]
  evidence jsonb NOT NULL,
  first_seen_at timestamptz NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  resolution text CHECK (resolution IN ('recovered', 'accepted', 'superseded')),
  recovery jsonb,
  CHECK ((closed_at IS NULL) = (resolution IS NULL))
);
-- One open incident per problem.
CREATE UNIQUE INDEX IF NOT EXISTS monitor_incidents_one_open_idx
  ON public.monitor_incidents (site_id, kind, subject) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS monitor_incidents_site_idx
  ON public.monitor_incidents (site_id, confirmed_at DESC);

-- 6. Email outbox: one row per incident event, so no alert is ever dropped ----
CREATE TABLE IF NOT EXISTS public.alert_sends (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES public.monitor_incidents (id) ON DELETE CASCADE,
  site_id uuid NOT NULL REFERENCES public.connected_sites (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('opened', 'recovered', 'reminder')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'unsent')),
  -- Why it has not been sent, or why it never will be.
  reason text,
  delivery text CHECK (delivery IN ('immediate', 'digest')),
  -- Several rows share one id when one email carried them.
  resend_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (incident_id, kind)
);
CREATE INDEX IF NOT EXISTS alert_sends_queued_idx
  ON public.alert_sends (created_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS alert_sends_sent_idx
  ON public.alert_sends (sent_at) WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS alert_sends_site_idx ON public.alert_sends (site_id);

-- 7. Account-wide email usage, as last reported by the email provider ---------
CREATE TABLE IF NOT EXISTS public.email_quota_usage (
  day date PRIMARY KEY,
  used_day integer NOT NULL DEFAULT 0,
  used_month integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 8. RLS + grants -------------------------------------------------------------
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitor_watched_urls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitor_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitor_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitor_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_quota_usage ENABLE ROW LEVEL SECURITY;

-- anon: no grants on any of them (private data).
REVOKE ALL ON public.notification_preferences FROM anon, authenticated;
REVOKE ALL ON public.monitor_watched_urls FROM anon, authenticated;
REVOKE ALL ON public.monitor_state FROM anon, authenticated;
REVOKE ALL ON public.monitor_checks FROM anon, authenticated;
REVOKE ALL ON public.monitor_incidents FROM anon, authenticated;
REVOKE ALL ON public.alert_sends FROM anon, authenticated;
-- Operator data only: never read with a user session.
REVOKE ALL ON public.email_quota_usage FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_preferences TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.monitor_watched_urls TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.monitor_state TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.monitor_checks TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.monitor_incidents TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.alert_sends TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.email_quota_usage TO service_role;

GRANT SELECT ON public.notification_preferences TO authenticated;
GRANT SELECT ON public.monitor_watched_urls TO authenticated;
GRANT SELECT ON public.monitor_state TO authenticated;
GRANT SELECT ON public.monitor_checks TO authenticated;
GRANT SELECT ON public.monitor_incidents TO authenticated;
GRANT SELECT ON public.alert_sends TO authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_preferences', 'monitor_watched_urls', 'monitor_state',
                           'monitor_checks', 'monitor_incidents', 'alert_sends'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_owner_read', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()))',
      t || '_owner_read', t);
  END LOOP;
END $$;

-- 9. An incident and its email row are written in one statement ---------------
CREATE OR REPLACE FUNCTION public.monitor_queue_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.alert_sends (incident_id, site_id, user_id, kind)
    VALUES (NEW.id, NEW.site_id, NEW.user_id, 'opened')
    ON CONFLICT DO NOTHING;
  ELSIF OLD.closed_at IS NULL AND NEW.resolution = 'recovered' THEN
    INSERT INTO public.alert_sends (incident_id, site_id, user_id, kind)
    VALUES (NEW.id, NEW.site_id, NEW.user_id, 'recovered')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.monitor_queue_alert() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS monitor_incidents_queue_alert ON public.monitor_incidents;
CREATE TRIGGER monitor_incidents_queue_alert
  AFTER INSERT OR UPDATE OF closed_at ON public.monitor_incidents
  FOR EACH ROW EXECUTE FUNCTION public.monitor_queue_alert();

-- 10. Claim the due sites: one batch at a time, one lease per site ------------
CREATE OR REPLACE FUNCTION public.monitor_claim_due(p_limit integer, p_lease_seconds integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  claimed jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('seoranko_monitor_claim')) THEN
    RETURN jsonb_build_object('busy', true, 'sites', '[]'::jsonb);
  END IF;
  IF EXISTS (SELECT 1 FROM public.monitor_state WHERE lease_until > now()) THEN
    RETURN jsonb_build_object('busy', true, 'sites', '[]'::jsonb);
  END IF;

  -- Sites added since the last batch. First check now; later ones on the
  -- site's own time of day.
  INSERT INTO public.notification_preferences (site_id, user_id)
  SELECT id, user_id FROM public.connected_sites WHERE user_id IS NOT NULL
  ON CONFLICT DO NOTHING;
  INSERT INTO public.monitor_state (site_id, user_id)
  SELECT id, user_id FROM public.connected_sites WHERE user_id IS NOT NULL
  ON CONFLICT DO NOTHING;

  WITH due AS (
    SELECT s.site_id
    FROM public.monitor_state s
    JOIN public.notification_preferences p ON p.site_id = s.site_id
    WHERE p.monitoring_enabled
      AND (s.next_check_at <= now() OR s.confirm_at <= now())
    ORDER BY least(s.next_check_at, coalesce(s.confirm_at, s.next_check_at))
    LIMIT greatest(1, least(p_limit, 50))
  ), leased AS (
    UPDATE public.monitor_state s
    SET lease_until = now() + make_interval(secs => p_lease_seconds)
    FROM due
    WHERE s.site_id = due.site_id
    RETURNING s.*
  )
  SELECT jsonb_agg(to_jsonb(l) || jsonb_build_object('domain', c.domain))
  INTO claimed
  FROM leased l
  JOIN public.connected_sites c ON c.id = l.site_id;

  RETURN jsonb_build_object('busy', false, 'sites', coalesce(claimed, '[]'::jsonb));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.monitor_claim_due(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitor_claim_due(integer, integer) TO service_role;

-- 11. Default watched pages: most internal links in the latest crawl ----------
CREATE OR REPLACE FUNCTION public.monitor_top_linked_pages(p_site_id uuid, p_limit integer)
RETURNS TABLE (url text, links bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH run AS (
    SELECT id, link_graph
    FROM public.fix_strategies_crawl_runs
    WHERE site_id = p_site_id
      AND status IN ('complete', 'partial')
      AND link_graph IS NOT NULL
    ORDER BY created_at DESC
    LIMIT 1
  )
  SELECT e ->> 'toNormalized', count(DISTINCT e ->> 'fromNormalized')
  FROM run
  CROSS JOIN LATERAL jsonb_array_elements(run.link_graph -> 'edges') e
  WHERE (e ->> 'crawlable')::boolean
    AND EXISTS (
      SELECT 1 FROM public.fix_strategies_crawl_url_jobs j
      WHERE j.run_id = run.id AND j.url = e ->> 'toNormalized' AND j.http_status = 200
    )
  GROUP BY 1
  ORDER BY 2 DESC, length(e ->> 'toNormalized'), 1
  LIMIT greatest(1, least(p_limit, 50));
$$;
REVOKE EXECUTE ON FUNCTION public.monitor_top_linked_pages(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitor_top_linked_pages(uuid, integer) TO service_role;

-- Addresses only: the stored inspection also holds the sitemap bodies.
CREATE OR REPLACE FUNCTION public.monitor_known_sitemaps(p_site_id uuid)
RETURNS TABLE (url text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT d ->> 'url'
  FROM (
    SELECT sitemap_inspection
    FROM public.fix_strategies_crawl_runs
    WHERE site_id = p_site_id
      AND status IN ('complete', 'partial')
      AND sitemap_inspection IS NOT NULL
    ORDER BY created_at DESC
    LIMIT 1
  ) run
  CROSS JOIN LATERAL jsonb_array_elements(run.sitemap_inspection -> 'documents') d
  WHERE d ->> 'fetchOutcome' = 'ok' AND d ->> 'origin' IS DISTINCT FROM 'index-child'
  LIMIT 5;
$$;
REVOKE EXECUTE ON FUNCTION public.monitor_known_sitemaps(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitor_known_sitemaps(uuid) TO service_role;

-- 12. Retention: 90 days of checks, then one summary row per site and day -----
CREATE OR REPLACE FUNCTION public.monitor_storage_cleanup()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n_deleted int;
  n_summarised int;
  n_sends int;
BEGIN
  DELETE FROM public.monitor_checks c
  USING (
    SELECT id, row_number() OVER (
      PARTITION BY site_id, (checked_at AT TIME ZONE 'UTC')::date
      ORDER BY (kind = 'daily') DESC, checked_at DESC
    ) AS rn
    FROM public.monitor_checks
    WHERE checked_at < now() - interval '90 days'
  ) old
  WHERE c.id = old.id AND old.rn > 1;
  GET DIAGNOSTICS n_deleted = ROW_COUNT;

  UPDATE public.monitor_checks SET "values" = NULL
  WHERE checked_at < now() - interval '90 days' AND "values" IS NOT NULL;
  GET DIAGNOSTICS n_summarised = ROW_COUNT;

  DELETE FROM public.alert_sends
  WHERE created_at < now() - interval '180 days' AND status <> 'queued';
  GET DIAGNOSTICS n_sends = ROW_COUNT;

  DELETE FROM public.email_quota_usage WHERE day < current_date - 90;

  RETURN jsonb_build_object(
    'checks_deleted', n_deleted, 'checks_summarised', n_summarised, 'sends_deleted', n_sends);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.monitor_storage_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.monitor_storage_cleanup() TO service_role;

-- 13. Storage guard: report the monitor's share next to the total -------------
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
    'pct', round(100.0 * pg_database_size(current_database()) / 524288000, 1),
    'monitor_bytes',
      pg_total_relation_size('public.monitor_checks')
      + pg_total_relation_size('public.monitor_incidents')
      + pg_total_relation_size('public.monitor_watched_urls')
      + pg_total_relation_size('public.monitor_state')
      + pg_total_relation_size('public.notification_preferences')
      + pg_total_relation_size('public.alert_sends')
  );
$$;
REVOKE EXECUTE ON FUNCTION public.crawl_storage_status() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crawl_storage_status() TO service_role;

-- 14. Schedules ---------------------------------------------------------------
-- Same vault secret and pattern as invoke_run_heartbeat.
CREATE OR REPLACE FUNCTION public.invoke_site_monitor()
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
    RAISE WARNING 'invoke_site_monitor: vault secret heartbeat_cron_secret missing';
    RETURN NULL;
  END IF;

  SELECT net.http_post(
    url := 'https://www.seoranko.com/api/internal/monitor',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  ) INTO request_id;

  RETURN request_id;
END;
$$;
REVOKE ALL ON FUNCTION public.invoke_site_monitor() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invoke_site_monitor() TO postgres;

-- cron.schedule replaces a job of the same name.
SELECT cron.schedule(
  'seoranko-site-monitor',
  '*/15 * * * *',
  $$SELECT public.invoke_site_monitor();$$
);

SELECT cron.schedule(
  'seoranko-storage-cleanup',
  '17 3 * * *',
  $$SELECT public.crawl_storage_cleanup(240000, 500, 'cron'); SELECT public.monitor_storage_cleanup();$$
);
