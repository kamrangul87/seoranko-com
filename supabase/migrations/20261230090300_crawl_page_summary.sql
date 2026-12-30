-- Per-page summaries, saved when a page is crawled.
--   page_digest  what the site-wide checks read of the page. Working data,
--                cleared with body_html when the run ends.
--   page_summary the page before and after JavaScript, in numbers (~1 KB).
--                Kept with the job row (the last two runs of a site).
-- Owner access is unchanged: the table's existing policies cover new columns.
ALTER TABLE public.fix_strategies_crawl_url_jobs
  ADD COLUMN IF NOT EXISTS page_digest jsonb,
  ADD COLUMN IF NOT EXISTS page_summary jsonb;
