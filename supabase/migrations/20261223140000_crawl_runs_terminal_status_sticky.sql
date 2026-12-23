-- A finished crawl run (complete / partial / failed) never goes back to
-- queued / running.
--
-- Why: on 2026-12-23 an operator stopped a looping run (failed); the tick
-- that was still in flight finished with `status = running` and chained the
-- next tick, so the stop did not hold. Ticks also write status at the end of
-- their work, so any terminal write made meanwhile (watchdog, abandon, stop)
-- could be undone the same way. No product path restarts a terminal run (a
-- new crawl is a new row; "Retry" re-ticks, which returns at once for
-- terminal runs). Trigger only; no table or grant changes.
CREATE OR REPLACE FUNCTION public.fix_strategies_crawl_runs_keep_terminal()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status IN ('complete', 'partial', 'failed')
     AND NEW.status IN ('queued', 'running') THEN
    NEW.status := OLD.status;
    NEW.progress_phase := OLD.progress_phase;
    NEW.finished_at := OLD.finished_at;
    NEW.error_detail := OLD.error_detail;
    NEW.partial_reason := OLD.partial_reason;
    NEW.is_partial := OLD.is_partial;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fix_strategies_crawl_runs_keep_terminal() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS fix_strategies_crawl_runs_keep_terminal ON public.fix_strategies_crawl_runs;
CREATE TRIGGER fix_strategies_crawl_runs_keep_terminal
  BEFORE UPDATE OF status ON public.fix_strategies_crawl_runs
  FOR EACH ROW
  EXECUTE FUNCTION public.fix_strategies_crawl_runs_keep_terminal();
