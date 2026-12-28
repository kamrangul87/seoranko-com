-- Weekly crawl scheduling moves from one Vercel cron call a week to pg_cron.
-- One call starts at most a few sites, so with a single call the same oldest
-- sites took every slot and later sites were never crawled on schedule.
-- Every 15 minutes on Mondays from 07:00 UTC; sites already crawled are skipped.

CREATE OR REPLACE FUNCTION public.invoke_scheduled_recrawl()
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
    RAISE WARNING 'invoke_scheduled_recrawl: vault secret heartbeat_cron_secret missing';
    RETURN NULL;
  END IF;

  SELECT net.http_get(
    url := 'https://www.seoranko.com/api/cron/scheduled-recrawl',
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret),
    timeout_milliseconds := 55000
  ) INTO request_id;

  RETURN request_id;
END;
$$;

REVOKE ALL ON FUNCTION public.invoke_scheduled_recrawl() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.invoke_scheduled_recrawl() TO postgres;

DO $$
BEGIN
  PERFORM cron.unschedule(jobid)
  FROM cron.job
  WHERE jobname = 'seoranko-scheduled-recrawl';
EXCEPTION
  WHEN undefined_table THEN
    NULL;
  WHEN undefined_function THEN
    NULL;
END $$;

SELECT cron.schedule(
  'seoranko-scheduled-recrawl',
  '*/15 7-23 * * 1',
  $$SELECT public.invoke_scheduled_recrawl();$$
);
