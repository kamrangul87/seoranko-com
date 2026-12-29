# Change Monitoring — Stage 3 (master plan §3.3)

**Status:** Landing on `cursor/change-monitoring-sched-922c` (2026-09-28).

## Scope

Weekly scheduled recrawl per connected site.

| Constraint | How |
|---|---|
| Schedule | `crawl_schedule.next_crawl_at` per site, from the plan's `crawlEveryDays`, at the site's own time of day. pg_cron calls the route every 15 minutes, every day (since 29 Dec 2026; before that Mondays only) |
| Plan change | A trigger on `subscriptions` / `complimentary_plans` clears `every_days`; the next call works the date out again |
| Storage | `assertCrawlFitsStorage` refuses a crawl that would not fit; reported to Sentry, tried again the next day |
| Placeholder sites | Reserved names (`.example`, `.test`, `.invalid`, `.localhost`, `example.com`) and domains without DNS are never crawled (`src/lib/placeholder-sites.ts`) |
| Crawl-start quota | `reserveCrawlStart` (Postgres P2) — never bypassed |
| Plan page limit | `crawlPageQuotaForUser` → `maxUrls` + `plan_page_limit` note |
| Capped run | status `partial`, limit named — never silent truncate |
| Render | Unchanged selective rules in orchestrator |
| Two failures | Skip one crawl; report why |
| Terminal status | Drain ticks until `complete`/`partial`/`failed` + `finished_at` |
| Resolution | Orchestrator: only URLs assessed in that run |

## Pieces

| Piece | Location |
|---|---|
| `trigger` column | `supabase/migrations/20260928074000_crawl_run_trigger.sql` |
| Decision + drain | `scheduled-recrawl.ts` |
| Cron | `/api/cron/scheduled-recrawl` (+ `?domain=` filter) |
| Tests | `scheduled-recrawl.test.ts`, live `scheduled-recrawl.live.test.ts` |

## Acceptance

1. Live scheduled run vs autodun → terminal status, pages crawled/rendered, resolve/regress counts.
2. Second call before the next date → `not_due` skip.

## Not in this stage

What-changed digest (§3.4).
