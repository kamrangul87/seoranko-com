-- Scheduled crawls follow the pricing page: a weekly crawl on paid and
-- complimentary plans, none on the free plan. crawl_schedule.skip_reason
-- = 'not_in_plan' says so; a plan change clears it, so the scheduler works the
-- site out again. 'switched_off' is a decision about one site and stays.
CREATE OR REPLACE FUNCTION public.crawl_schedule_plan_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.crawl_schedule
  SET every_days = NULL, skip_reason = NULLIF(skip_reason, 'not_in_plan'), updated_at = now()
  WHERE user_id = CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.crawl_schedule_plan_changed() FROM PUBLIC, anon, authenticated;

COMMENT ON COLUMN public.crawl_schedule.skip_reason IS
  'Why the site has no scheduled crawl: placeholder_domain, does_not_resolve, not_in_plan or switched_off.';

-- Existing sites: work every date out again with the new rule.
UPDATE public.crawl_schedule SET every_days = NULL, updated_at = now() WHERE skip_reason IS NULL;
