-- Cancel crawl + honest "not fully checked" counter (2026-12-23).
--
-- 1. New terminal status `cancelled` (owner pressed "Cancel crawl"), with who
--    and when. Terminal and sticky like complete / partial / failed.
-- 2. urls_detector_failed: pages fetched but not fully checked (detectors
--    timed out / failed) — shown as "Not fully checked", never "Fetch failed".
-- Existing table only; RLS and grants unchanged.

ALTER TABLE public.fix_strategies_crawl_runs
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid,
  ADD COLUMN IF NOT EXISTS urls_detector_failed integer NOT NULL DEFAULT 0;

ALTER TABLE public.fix_strategies_crawl_runs
  DROP CONSTRAINT IF EXISTS fix_strategies_crawl_runs_status_check;
ALTER TABLE public.fix_strategies_crawl_runs
  ADD CONSTRAINT fix_strategies_crawl_runs_status_check
  CHECK (status IN ('queued', 'running', 'complete', 'failed', 'partial', 'cancelled'));

ALTER TABLE public.fix_strategies_crawl_runs
  DROP CONSTRAINT IF EXISTS fix_strategies_crawl_runs_progress_phase_check;
ALTER TABLE public.fix_strategies_crawl_runs
  ADD CONSTRAINT fix_strategies_crawl_runs_progress_phase_check
  CHECK (progress_phase IS NULL OR progress_phase IN
    ('discovering', 'crawling', 'post_crawl', 'finishing', 'complete', 'partial', 'failed', 'cancelled'));

-- Keep-terminal guard (20261223140000) now covers `cancelled`, and a terminal
-- run cannot be relabelled as another terminal status either (a cancelled run
-- never becomes "complete").
CREATE OR REPLACE FUNCTION public.fix_strategies_crawl_runs_keep_terminal()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status IN ('complete', 'partial', 'failed', 'cancelled')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status := OLD.status;
    NEW.progress_phase := OLD.progress_phase;
    NEW.finished_at := OLD.finished_at;
    NEW.error_detail := OLD.error_detail;
    NEW.partial_reason := OLD.partial_reason;
    NEW.is_partial := OLD.is_partial;
    NEW.cancelled_at := OLD.cancelled_at;
    NEW.cancelled_by := OLD.cancelled_by;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fix_strategies_crawl_runs_keep_terminal() FROM PUBLIC, anon, authenticated;

COMMENT ON COLUMN public.fix_strategies_crawl_runs.cancelled_by IS
  'User who cancelled the crawl (site owner, checked server-side).';
