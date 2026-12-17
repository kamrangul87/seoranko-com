-- Phase 2: move every stuck row of the two retired fix pipelines to a terminal
-- state with a machine-readable reason. No rows are deleted; no table changes.
-- Evidence was gathered read-only on 2026-12-16/17 (see the Phase 2 PR and
-- docs/audit/2026-12/PHASE2-PRECHECKS.md §3). Nothing here claims a
-- verification that was not observed on the live site.

-- 1) fix_strategies_fix_flows (per-finding flow, retired). All 14 rows are the
--    `related/internal-links/related-articles` finding on one site, approved
--    2026-11-11 08:06 UTC. Only a browser button click ever advanced this flow.

-- 11 rows stuck at `approved`: the commit step never ran.
UPDATE public.fix_strategies_fix_flows
SET step = 'failed',
    error_detail = 'abandoned:never_committed — approve recorded but the commit step never ran; per-finding fix flow retired in Phase 2 (fixes now run per site via fix_strategies_runs)',
    flag_detail = 'phase2_close_out',
    updated_at = now()
WHERE step = 'approved'
  AND created_at < '2026-12-01';

-- 3 rows stuck at `committed` on the same PR. Its head commit is not in the
-- target repository's main branch (checked 2026-12-16), so nothing shipped.
UPDATE public.fix_strategies_fix_flows
SET step = 'failed',
    error_detail = 'abandoned:pr_not_merged — PR head e35ae1d not in the target main branch (checked 2026-12-16); verify never ran; per-finding fix flow retired in Phase 2',
    flag_detail = 'phase2_close_out',
    updated_at = now()
WHERE step = 'committed'
  AND created_at < '2026-12-01';

-- 2) fix_agent_attempts (legacy Copilot Fix Agent, retired).

-- pending_merge: its PR head (da49d86) is not in the target main branch.
UPDATE public.fix_agent_attempts
SET status = 'abandoned',
    error_message = 'pr_not_merged — PR head da49d86 not in the target main branch (checked 2026-12-16); legacy Copilot Fix Agent retired in Phase 2'
WHERE id = 'a80f02fc-ee9c-496a-9d80-7d02be220a2b'
  AND status = 'pending_merge';

-- pending_deploy: the committed file really is live. GET of the production
-- URL returned 200 with a body byte-identical to the file on main.
UPDATE public.fix_agent_attempts
SET status = 'verified',
    verification_detail = coalesce(verification_detail, '') ||
      ' | Phase 2 live check 2026-12-17T06:43:51Z: GET /llms.txt on the production origin → HTTP 200, 320 bytes, sha256 9e483793a95d6582dbb4aeb435344dbd98541ecc96780f635ca296b6b7f22a78 = sha256 of public/llms.txt on the target main branch (commit 56e6494).'
WHERE id = 'bbbe2065-b113-4e09-9e3d-80114277e1b5'
  AND status = 'pending_deploy';
