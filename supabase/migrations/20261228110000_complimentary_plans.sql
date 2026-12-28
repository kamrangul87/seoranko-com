-- Complimentary plans: an explicit, auditable grant of a paid plan without a
-- Stripe subscription. Replaces the owner-email check in plan logic.
-- Grants are never deleted or edited: ending one sets revoked_at.

CREATE TABLE IF NOT EXISTS public.complimentary_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  plan_id text NOT NULL CHECK (plan_id IN ('seoranko_starter', 'seoranko_pro', 'seoranko_agency')),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  granted_by text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS complimentary_plans_one_active_per_user
  ON public.complimentary_plans (user_id)
  WHERE revoked_at IS NULL;

ALTER TABLE public.complimentary_plans ENABLE ROW LEVEL SECURITY;

-- Users may see their own grant (Billing). Nobody writes one from the browser,
-- and the app itself only reads: a grant is made in a migration.
REVOKE ALL ON public.complimentary_plans FROM anon, authenticated;
GRANT SELECT ON public.complimentary_plans TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.complimentary_plans TO service_role;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.complimentary_plans FROM service_role;

DROP POLICY IF EXISTS complimentary_plans_owner_read ON public.complimentary_plans;
CREATE POLICY complimentary_plans_owner_read ON public.complimentary_plans
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- The product owner's account, by user id. Selecting from auth.users makes this
-- a no-op on a database where that account doesn't exist.
INSERT INTO public.complimentary_plans (user_id, plan_id, reason, granted_by)
SELECT u.id, 'seoranko_agency', 'Product owner account', 'migration 20261228110000'
FROM auth.users u
WHERE u.id = 'bc220f04-3fa5-41e4-a580-18ab533e1b80'
ON CONFLICT DO NOTHING;
