-- Phase 2c: a "verified" fix outcome must carry its proof.
--
-- Code rule (src/lib/fix-strategies/findings-ui/fix-run/outcomes.ts,
-- enforceOutcomeCompleteness): a row is written as recrawl_confirmed only with
-- live after-evidence, a production deployment ID and a confirmed recrawl
-- result; otherwise it is written as the non-verified terminal step
-- 'evidence_incomplete' with the missing fields as the reason.
--
-- This migration (1) allows that new terminal step and (2) adds a CHECK
-- backstop so no writer can insert recrawl_confirmed without the three
-- columns. No table is created, so no grant changes. Existing rows: none are
-- recrawl_confirmed (checked 2026-12-17), so the new constraint validates.

ALTER TABLE public.fix_outcomes
  DROP CONSTRAINT IF EXISTS fix_outcomes_terminal_step_check;

ALTER TABLE public.fix_outcomes
  ADD CONSTRAINT fix_outcomes_terminal_step_check CHECK (terminal_step IN (
    'recrawl_confirmed',
    'recrawl_not_confirmed',
    'apply_failed',
    'noop',
    'preview_verify_failed',
    'production_verify_failed',
    'merge_blocked',
    'abandoned',
    'evidence_incomplete'
  ));

ALTER TABLE public.fix_outcomes
  DROP CONSTRAINT IF EXISTS fix_outcomes_verified_has_evidence;

ALTER TABLE public.fix_outcomes
  ADD CONSTRAINT fix_outcomes_verified_has_evidence CHECK (
    terminal_step <> 'recrawl_confirmed'
    OR (
      after_evidence IS NOT NULL
      AND (after_evidence ->> 'postconditionMet') = 'true'
      AND nullif(after_evidence ->> 'bodySha256', '') IS NOT NULL
      AND nullif(after_evidence ->> 'fetchedAt', '') IS NOT NULL
      AND nullif(trim(deployment_id), '') IS NOT NULL
      AND recrawl_result IS NOT NULL
      AND (recrawl_result ->> 'crawlStatus') = 'complete'
    )
  );
