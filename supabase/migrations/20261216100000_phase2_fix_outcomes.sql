-- Phase 2: fix outcomes ledger in the database (replaces the repo Markdown
-- ledger docs/fix-strategies/FIX_VERIFY_OUTCOME_RECORD.md, which a read-only
-- serverless bundle could never persist to).
--
-- One row per fix-run item when it reaches a terminal state. Append-only:
-- rows are inserted by the service role (Fix Agent tick / heartbeat) and are
-- never updated or deleted (trigger below blocks both, for every role).
-- "flow" in the Phase 2 brief = one fix_strategies_run_items row here.

CREATE TABLE IF NOT EXISTS public.fix_outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.fix_strategies_runs (id) ON DELETE CASCADE,
  -- Exactly one outcome per run item (compare-and-set: INSERT ... ON CONFLICT DO NOTHING).
  run_item_id uuid NOT NULL UNIQUE REFERENCES public.fix_strategies_run_items (id) ON DELETE CASCADE,
  finding_id uuid NULL,
  site_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  finding_code text NOT NULL,
  dossier_version text NULL,
  terminal_step text NOT NULL CHECK (terminal_step IN (
    'recrawl_confirmed',
    'recrawl_not_confirmed',
    'apply_failed',
    'noop',
    'preview_verify_failed',
    'production_verify_failed',
    'merge_blocked',
    'abandoned'
  )),
  reason text NOT NULL,
  pr_url text NULL,
  pr_number integer NULL,
  merge_sha text NULL,
  deployment_id text NULL,
  production_verified_at timestamptz NULL,
  before_evidence jsonb NULL,
  after_evidence jsonb NULL,
  recrawl_result jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fix_outcomes_site_created
  ON public.fix_outcomes (site_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fix_outcomes_user
  ON public.fix_outcomes (user_id);
CREATE INDEX IF NOT EXISTS idx_fix_outcomes_run
  ON public.fix_outcomes (run_id);

ALTER TABLE public.fix_outcomes ENABLE ROW LEVEL SECURITY;

-- Owner may read their own outcomes. No INSERT/UPDATE/DELETE policy:
-- authenticated users cannot write; only the service role inserts.
DROP POLICY IF EXISTS fix_outcomes_owner_select ON public.fix_outcomes;
CREATE POLICY fix_outcomes_owner_select ON public.fix_outcomes
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON public.fix_outcomes FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fix_outcomes TO service_role;
GRANT SELECT ON public.fix_outcomes TO authenticated;
-- anon: no grants. The public share report reads through a server route that
-- resolves the share token and uses the service role.

-- Append-only: block UPDATE and direct DELETE for every role (service role
-- included). A DELETE cascaded from a foreign key (account deletion) runs
-- inside the FK trigger (pg_trigger_depth() > 1) and is allowed.
CREATE OR REPLACE FUNCTION public.fix_outcomes_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'fix_outcomes is append-only (% blocked)', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS fix_outcomes_no_update_delete ON public.fix_outcomes;
CREATE TRIGGER fix_outcomes_no_update_delete
  BEFORE UPDATE OR DELETE ON public.fix_outcomes
  FOR EACH ROW EXECUTE FUNCTION public.fix_outcomes_append_only();

COMMENT ON TABLE public.fix_outcomes IS
  'Append-only fix outcome ledger: one row per fix-run item terminal state, with before/after live evidence.';

-- Runs left non-terminal for more than 24 h are flagged by the heartbeat.
ALTER TABLE public.fix_strategies_runs
  ADD COLUMN IF NOT EXISTS needs_human_attention boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS attention_reason text NULL,
  ADD COLUMN IF NOT EXISTS attention_at timestamptz NULL;
