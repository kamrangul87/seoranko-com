-- Fix-run deployment race (2026-12-23).
--
-- The deployment_status webhook for a fix run's merge SHA arrived while a tick
-- held the run's lease and was dropped, and the production wait fell back to
-- commit statuses that carry no deployment id → outcomes with
-- missing_evidence:deployment_id (20 and 22 Dec). The webhook now records the
-- Production deployment here, outside the tick's summary JSON so a running
-- tick's save cannot overwrite it. Additive columns on an existing table: RLS
-- and grants unchanged.
ALTER TABLE public.fix_strategies_runs
  ADD COLUMN IF NOT EXISTS production_deployment_id text,
  ADD COLUMN IF NOT EXISTS production_deployment_sha text,
  ADD COLUMN IF NOT EXISTS production_deployment_ready_at timestamptz;

COMMENT ON COLUMN public.fix_strategies_runs.production_deployment_id IS
  'GitHub deployment id of the successful Production deployment for production_deployment_sha (from the deployment_status webhook).';
