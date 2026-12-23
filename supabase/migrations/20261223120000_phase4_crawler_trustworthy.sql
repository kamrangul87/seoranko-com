-- Phase 4 — crawler trustworthy & fast (2026-12-23).
--
-- Additive columns on existing tables only. No new tables, so no new RLS or
-- Data API grants are needed (CLAUDE.md "Migrations — public table Data API
-- grants" applies to CREATE TABLE). Existing RLS and grants are unchanged.

-- ── Crawl run progress + honesty ───────────────────────────────────────────
ALTER TABLE public.fix_strategies_crawl_runs
  ADD COLUMN IF NOT EXISTS urls_queued integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS progress_phase text,
  ADD COLUMN IF NOT EXISTS partial_reason text,
  ADD COLUMN IF NOT EXISTS invariant_violation text,
  ADD COLUMN IF NOT EXISTS pages_sanitised integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tick_count integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fix_strategies_crawl_runs_progress_phase_check'
  ) THEN
    ALTER TABLE public.fix_strategies_crawl_runs
      ADD CONSTRAINT fix_strategies_crawl_runs_progress_phase_check
      CHECK (progress_phase IS NULL OR progress_phase IN
        ('discovering', 'crawling', 'post_crawl', 'finishing', 'complete', 'partial', 'failed'));
  END IF;
END $$;

COMMENT ON COLUMN public.fix_strategies_crawl_runs.progress_phase IS
  'Phase 4: what the run is doing now (Audit page progress).';
COMMENT ON COLUMN public.fix_strategies_crawl_runs.partial_reason IS
  'Phase 4: why the crawl stopped before attempting every discovered URL (cap, time, error). NULL when complete.';
COMMENT ON COLUMN public.fix_strategies_crawl_runs.invariant_violation IS
  'Phase 4: set when crawled + failed > discovered was observed (counter bug flag).';

-- ── Per-page evidence: sanitising + which HTML the verdict used ────────────
ALTER TABLE public.fix_strategies_crawl_url_jobs
  ADD COLUMN IF NOT EXISTS raw_body_sha256 text,
  ADD COLUMN IF NOT EXISTS body_sanitised boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS body_sanitised_chars integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS verdict_source text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fix_strategies_crawl_url_jobs_verdict_source_check'
  ) THEN
    ALTER TABLE public.fix_strategies_crawl_url_jobs
      ADD CONSTRAINT fix_strategies_crawl_url_jobs_verdict_source_check
      CHECK (verdict_source IS NULL OR verdict_source IN ('raw', 'rendered'));
  END IF;
END $$;

COMMENT ON COLUMN public.fix_strategies_crawl_url_jobs.raw_body_sha256 IS
  'sha256 of the original response bytes, before NUL/surrogate stripping.';
COMMENT ON COLUMN public.fix_strategies_crawl_url_jobs.body_sanitised IS
  'True when characters Postgres cannot store (U+0000, lone surrogates) were stripped from body_html.';

ALTER TABLE public.fix_strategies_page_render_evidence
  ADD COLUMN IF NOT EXISTS verdict_source text,
  ADD COLUMN IF NOT EXISTS shell_evidence jsonb,
  ADD COLUMN IF NOT EXISTS render_took_ms integer;

-- ── Findings: resolution needs a re-check of the evidence source ───────────
ALTER TABLE public.fix_strategies_findings
  ADD COLUMN IF NOT EXISTS resolved_by_run_id uuid,
  ADD COLUMN IF NOT EXISTS resolution_evidence jsonb,
  ADD COLUMN IF NOT EXISTS last_recheck_run_id uuid,
  ADD COLUMN IF NOT EXISTS last_recheck_state text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fix_strategies_findings_last_recheck_state_check'
  ) THEN
    ALTER TABLE public.fix_strategies_findings
      ADD CONSTRAINT fix_strategies_findings_last_recheck_state_check
      CHECK (last_recheck_state IS NULL OR last_recheck_state IN ('present', 'resolved', 'not_rechecked'));
  END IF;
END $$;

COMMENT ON COLUMN public.fix_strategies_findings.resolved_by_run_id IS
  'Phase 4: crawl run whose successful re-fetch of the evidence source resolved this finding. NULL for resolutions recorded before Phase 4 (history not rewritten).';
COMMENT ON COLUMN public.fix_strategies_findings.last_recheck_state IS
  'Phase 4: outcome of the latest crawl for this finding — present, resolved, or not_rechecked (evidence source not successfully re-fetched).';

-- ── Keyset paging indexes (ORDER BY created_at, id) ────────────────────────
CREATE INDEX IF NOT EXISTS idx_fs_crawl_url_jobs_run_created_id
  ON public.fix_strategies_crawl_url_jobs (run_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_fs_crawl_url_jobs_run_status
  ON public.fix_strategies_crawl_url_jobs (run_id, status);
CREATE INDEX IF NOT EXISTS idx_fs_run_emits_run_created_id
  ON public.fix_strategies_run_emits (run_id, created_at, id);
