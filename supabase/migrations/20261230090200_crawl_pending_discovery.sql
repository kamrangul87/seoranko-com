-- Scheduled crawls are only created by the scheduler. Their first tick finds
-- the site's pages, with this page limit: {"maxUrls": n, "planLabel": "…"}.
ALTER TABLE public.fix_strategies_crawl_runs ADD COLUMN IF NOT EXISTS pending_discovery jsonb;
