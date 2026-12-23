-- Post-crawl loop breaker + database protection (2026-12-23).
--
-- Live failure (minsofurniture.co.uk run 2079b93d): post-crawl ticks failed
-- with "canceling statement due to statement timeout" (8 s, authenticator
-- role) and re-chained every 20–35 s without progress until Supabase
-- returned 521. Cause: reading 50,544 run_emits page by page with an
-- (created_at, id) keyset written as an OR filter — not an index condition,
-- so each page re-scanned every earlier row (page at row 49,000 visited
-- 50,001 rows / 63,291 buffers). Reads now key on (run_id, id) instead.
-- Existing tables only (plus one function); RLS and table grants unchanged.

-- 1. Keyset indexes: WHERE run_id = $1 AND id > $2 ORDER BY id LIMIT n.
CREATE INDEX IF NOT EXISTS idx_fs_run_emits_run_id_id
  ON public.fix_strategies_run_emits (run_id, id);
CREATE INDEX IF NOT EXISTS idx_fs_crawl_url_jobs_run_id_id
  ON public.fix_strategies_crawl_url_jobs (run_id, id);

-- 2. No-progress breaker + chain backoff state.
ALTER TABLE public.fix_strategies_crawl_runs
  ADD COLUMN IF NOT EXISTS no_progress_ticks integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_tick_not_before timestamptz,
  ADD COLUMN IF NOT EXISTS post_crawl_errors jsonb NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.fix_strategies_crawl_runs.no_progress_ticks IS
  'Consecutive ticks that advanced neither the URL queue nor the post-crawl phase/cursor. At 3 the stuck phase is marked failed (post_crawl_errors).';
COMMENT ON COLUMN public.fix_strategies_crawl_runs.next_tick_not_before IS
  'Exponential backoff after a no-progress tick: no chained or heartbeat tick starts before this.';
COMMENT ON COLUMN public.fix_strategies_crawl_runs.post_crawl_errors IS
  'Post-crawl checks that did not run: [{phase, reason, at}]. The run ends "Complete with errors".';

-- 3. One tick per run (existing lease) AND at most p_max crawl ticks at once
--    across all runs. The advisory lock serialises concurrent claims so the
--    count cannot be raced.
CREATE OR REPLACE FUNCTION public.claim_crawl_tick_capped(
  p_id uuid,
  p_lease_until timestamptz,
  p_max integer
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  active int;
  updated int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('seoranko_crawl_tick_cap'));
  SELECT count(*) INTO active
  FROM public.fix_strategies_crawl_runs
  WHERE tick_lease_until IS NOT NULL
    AND tick_lease_until > now()
    AND id <> p_id;
  IF active >= p_max THEN
    RETURN 'global_cap';
  END IF;
  UPDATE public.fix_strategies_crawl_runs
  SET tick_lease_until = p_lease_until
  WHERE id = p_id
    AND status IN ('queued', 'running')
    AND (tick_lease_until IS NULL OR tick_lease_until < now())
    AND (next_tick_not_before IS NULL OR next_tick_not_before <= now());
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated > 0 THEN
    RETURN 'claimed';
  END IF;
  RETURN 'lease_held';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_crawl_tick_capped(uuid, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_crawl_tick_capped(uuid, timestamptz, integer) TO service_role;
