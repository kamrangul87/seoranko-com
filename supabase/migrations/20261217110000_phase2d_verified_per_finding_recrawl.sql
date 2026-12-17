-- Phase 2d: recrawl confirmation is per finding, not per crawl.
--
-- 20261217090000 required recrawl_result.crawlStatus = 'complete' for a
-- verified (recrawl_confirmed) outcome. Any crawl with one failed URL ends
-- 'partial' (1 of 58 crawls in the 30 days to 2026-12-17 ended 'complete';
-- the e2e fixture serves a deliberate 404), so no fix could ever be verified.
--
-- New rule (code: fix-run/outcomes.ts classifyItemOutcome +
-- missingVerifiedEvidence; fix-run/recrawl.ts evaluateRecrawlSource):
-- verified needs a finished recrawl (complete or partial) that re-read the
-- finding's own evidence source (its page fetched 2xx, robots.txt or a
-- sitemap document re-read) and did not re-observe the finding. Results
-- recorded before the per-finding check (no sourceRefetched key) still need
-- a complete crawl.
--
-- Constraint only; no table is created, so no grant changes. Existing rows:
-- none are recrawl_confirmed (checked 2026-12-17), so it validates.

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
      AND nullif(recrawl_result ->> 'crawlRunId', '') IS NOT NULL
      AND (recrawl_result ->> 'findingObserved') = 'false'
      AND (
        (
          (recrawl_result ->> 'sourceRefetched') = 'true'
          AND (recrawl_result ->> 'crawlStatus') IN ('complete', 'partial')
        )
        OR (
          recrawl_result -> 'sourceRefetched' IS NULL
          AND (recrawl_result ->> 'crawlStatus') = 'complete'
        )
      )
    )
  );
