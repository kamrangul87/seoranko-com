-- Each site gets its own next scheduled crawl, on any day of the week. Before
-- this, the scheduler only ran on Mondays, so a site that missed its Monday
-- waited a week while the "due but not started" alert kept firing.

CREATE TABLE IF NOT EXISTS public.crawl_schedule (
  site_id uuid PRIMARY KEY REFERENCES public.connected_sites (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- NULL until the scheduler has worked it out, and for sites never crawled.
  next_crawl_at timestamptz,
  -- Cadence next_crawl_at was worked out from. NULL = work it out again.
  every_days smallint CHECK (every_days > 0),
  -- Why the site is not crawled: 'placeholder_domain' or 'does_not_resolve'.
  skip_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crawl_schedule_next_idx ON public.crawl_schedule (next_crawl_at);
CREATE INDEX IF NOT EXISTS crawl_schedule_user_idx ON public.crawl_schedule (user_id);

ALTER TABLE public.crawl_schedule ENABLE ROW LEVEL SECURITY;
-- anon: no grants (private data). The app reads and writes with the service
-- role; owners may read their own rows and never write one.
REVOKE ALL ON public.crawl_schedule FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crawl_schedule TO service_role;
GRANT SELECT ON public.crawl_schedule TO authenticated;
DROP POLICY IF EXISTS crawl_schedule_owner_read ON public.crawl_schedule;
CREATE POLICY crawl_schedule_owner_read ON public.crawl_schedule
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

INSERT INTO public.crawl_schedule (site_id, user_id)
SELECT id, user_id FROM public.connected_sites WHERE user_id IS NOT NULL
ON CONFLICT DO NOTHING;

-- A plan change (Stripe subscription or complimentary grant) asks the
-- scheduler to work the date out again from the new plan's cadence.
CREATE OR REPLACE FUNCTION public.crawl_schedule_plan_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.crawl_schedule
  SET every_days = NULL, updated_at = now()
  WHERE user_id = CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.crawl_schedule_plan_changed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS subscriptions_crawl_schedule ON public.subscriptions;
CREATE TRIGGER subscriptions_crawl_schedule
  AFTER INSERT OR UPDATE OR DELETE ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.crawl_schedule_plan_changed();
DROP TRIGGER IF EXISTS complimentary_plans_crawl_schedule ON public.complimentary_plans;
CREATE TRIGGER complimentary_plans_crawl_schedule
  AFTER INSERT OR UPDATE OR DELETE ON public.complimentary_plans
  FOR EACH ROW EXECUTE FUNCTION public.crawl_schedule_plan_changed();

-- Placeholder sites (reserved names, never a real customer): monitoring off.
-- src/lib/placeholder-sites.ts holds the same rule for crawls and new sites.
INSERT INTO public.notification_preferences (site_id, user_id, monitoring_enabled)
SELECT id, user_id, false FROM public.connected_sites
WHERE user_id IS NOT NULL
  AND (domain ~* '(^|\.)(example|test|invalid|localhost)$' OR domain ~* '(^|\.)example\.(com|net|org)$')
ON CONFLICT (site_id) DO UPDATE SET monitoring_enabled = false, updated_at = now();

-- Every 15 minutes, every day. Each call takes only the sites that are due.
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
  '*/15 * * * *',
  $$SELECT public.invoke_scheduled_recrawl();$$
);
