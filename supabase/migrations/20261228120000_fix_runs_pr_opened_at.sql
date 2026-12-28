-- The fix proof page shows when each step happened. "PR opened" had no column.
ALTER TABLE public.fix_strategies_runs
  ADD COLUMN IF NOT EXISTS pr_opened_at timestamptz;

COMMENT ON COLUMN public.fix_strategies_runs.pr_opened_at IS
  'When the pull request was opened (GitHub created_at).';
COMMENT ON COLUMN public.fix_strategies_runs.merged_at IS
  'When the pull request was merged, by SEORANKO or the customer. merged_by_customer says who.';
