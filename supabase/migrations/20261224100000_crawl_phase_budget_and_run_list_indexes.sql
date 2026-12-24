-- Post-crawl phase budget + bounded run-list indexes (2026-12-24).
--
-- minsofurniture.co.uk run b2b55687: every post-crawl tick timed out in its
-- preamble (listJobsForRun select=* over 54 MB of page HTML, 8 s statement
-- timeout) and the Audit page's GET read every run row with select=*.
-- Existing table only; RLS and grants unchanged.

-- 1. Tick time spent on the current post-crawl phase, summed across ticks.
--    Over its budget the phase is recorded in post_crawl_errors and skipped.
ALTER TABLE public.fix_strategies_crawl_runs
  ADD COLUMN IF NOT EXISTS post_crawl_phase_ms integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.fix_strategies_crawl_runs.post_crawl_phase_ms IS
  'Tick time (ms) spent on the current post-crawl phase across ticks; reset when the phase changes. Over the phase budget the phase is failed and skipped.';

-- 2. Audit page / start guard: latest runs for a site or detect origin,
--    WHERE … ORDER BY created_at DESC LIMIT n (index scan, no sort).
CREATE INDEX IF NOT EXISTS idx_fs_crawl_runs_site_created_desc
  ON public.fix_strategies_crawl_runs (site_id, created_at DESC)
  WHERE site_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_fs_crawl_runs_detect_created_desc
  ON public.fix_strategies_crawl_runs (user_id, detect_origin, created_at DESC)
  WHERE detect_only = true;
