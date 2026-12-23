# Phase 4 pre-checks — crawler trustworthy & fast (2026-12-23)

Base: `origin/main` = `a7d92a6` (#297). DB: Supabase `ddfboapzwclecbdjoqex` (read-only queries).
Production reads through the Vercel tools only; no request went to autodun.com or
minsofurniture.co.uk except plain GETs of `/`, `/robots.txt` (no writes).

**Result: STOPPED — three premises in the prompt do not match what is there (§7).**
Work-in-progress code is on branch `phase4/crawler-trustworthy` (no PR).

---

## 1. Pipeline map (code at a7d92a6)

| Stage | Where | What it does |
|---|---|---|
| Start | `crawl/orchestrator.ts` `startCrawlRun` | creates run, discovery, enqueues, caps at `CRAWL_MAX_DISCOVERED` 2000 / plan `maxUrls` |
| Discovery | `crawl/discover.ts` | robots `Sitemap:` docs → `<loc>`s; fallback `/sitemap.xml`; homepage. **A sitemap index's child-sitemap URLs are enqueued as pages** (no recursion). Link-graph expansion during ticks via `extractSameHostLinks` |
| Robots | `crawl/crawler-identity.ts` | `Disallow/Allow` by **prefix on pathname only** — `*`, `$` and query strings unsupported; `Crawl-delay` ignored |
| Queue | `fix_strategies_crawl_url_jobs` | `claimUrlChunk` selects queued `ORDER BY created_at LIMIT n`, then sets `running` (no CAS) |
| Tick | `processCrawlTick` | chunk 5 (`CRAWL_URL_CHUNK_SIZE`), multi-chunk until 240 s soft deadline − 30 s headroom; serial (concurrency 1); per-host gap 500 ms (`crawlPerHostMinGapMs`), detector probes 250 ms with their own clock; render if `detectRenderNeeded`, **max 2 renders/tick** (`crawlRenderMaxPerTick`), chunk shrinks to 2 once a run has rendered; per-page detectors run **once at the end of the tick for every page crawled in it** |
| Driving | pg_cron `seoranko-run-heartbeat` `* * * * *` → `/api/internal/heartbeat` | lists unfinished runs, claims `tick_lease_until` (`claim_run_tick` CAS), ticks each run **serially in one 300 s invocation**; browser tab also POSTs `action: 'tick'` |
| Evidence | `updateUrlJob` → `body_html`, `fix_strategies_url_observations`, `fix_strategies_run_emits.payload`, `fix_strategies_page_render_evidence`, `internal_link_edges` |
| Detectors | `crawl/run-detectors.ts` per page; `crawl/post-crawl.ts` whole-site phases (persist_inspection … rollup, resolve_sources) across ticks |
| Terminal | end of `processCrawlTick` | `complete` only if no failed / client_only / render_failed / backoff / cap note; any failed URL ⇒ `partial`. `failed` via abandon (30 min) or heartbeat watchdog (15 min without `last_progress_at`) |

## 2. Reads that can exceed 1,000 rows (PostgREST `max-rows` = 1000)

| Read | File | Paged? | Stable order? |
|---|---|---|---|
| `countJobsByStatus` (`select status`) | supabase-store | **no** | — |
| `enqueueUrlsReturningNew` (diffs two `countJobsByStatus`) | supabase-store | **no** | — |
| `listJobsForRun` (`select *` incl. `body_html`) | supabase-store | **no** | — |
| `listRunsForSite` / `listRunsForDetectOrigin` | supabase-store | no | created_at only |
| `resolveAbsentFindings` candidates | supabase-store | **no** | — |
| `supersedePresentFindingDuplicates` | supabase-store | **no** | — |
| `upsertFindings` topic→finding map | supabase-store | **no** | — |
| `listFindings`, `counts`, `listEvidenceForFinding(Ids)`, `listUrlObservations` | supabase-store | **no** | no tiebreaker |
| `listRunEmits` | supabase-store | offset `range` | (created_at, id) — fixed in #293 |
| `listLinkEdges`, `listSlimCrawlJobs`, `listCrawlJobsWithHtml` | internal-link-map/persist.ts | offset `range` | **no ORDER BY** (unstable pages) |

**Max-rows hypothesis for run `587fc06a` (minsofurniture.co.uk, 15 Dec, cap 2000): PROVEN.**

| | stored on the run row | actual `url_jobs` rows |
|---|---|---|
| discovered | 1000 | **1,969** |
| crawled | 1000 | **1,447** |
| failed | 0 | **522** |

Mechanism: once the run passed 1,000 jobs, `countJobsByStatus` read only 1,000 rows, so
`enqueueUrlsReturningNew` returned 0 for every later link batch (discovered froze at exactly
1,000), and the end-of-tick recompute set crawled/failed from the same truncated read.
The same truncated read made `frontierDrained` true while rows were still queued; post-crawl
then failed with `canceling statement due to statement timeout` (unpaged `select *` with bodies),
progress stopped (last_progress_at 08:23), and the watchdog failed the run at 08:38.
`run_emits` for this run: **0** — per-page detectors ran once per tick over every page and the
tick exceeded its budget (topic 1 probes every link target of every page with no shared cache),
so no verdicts were stored for any of the 1,447 pages.

## 3. Columns that receive raw page text

`crawl_url_jobs.body_html`, `.error_detail`, `.final_url`; `run_emits.payload` (jsonb: detail,
evidenceValues — snippets of page text); `findings.detail`, `.evidence_values`, `.proposed_diff`,
`.source_rows`, `.declaration_site`, `.page_url`; `finding_evidence.detail`; `crawl_runs.coverage_notes`,
`.sitemap_inspection`, `.link_graph`, `.error_detail`; `url_observations.url`, `.final_url`,
`.redirect_hops`, `.retry_after`; `internal_link_edges.href_raw`, `.anchor_text`.
None was sanitised. Run `587fc06a`: **522 / 1,969 (26.5 %)** jobs `failed` with
`unsupported Unicode escape sequence`, no body stored.

## 4. Render path and why autodun.com got 0 renders

puppeteer-core + `@sparticuz/chromium` in the crawl function (`crawl-render/render.ts`), 5 s +
15 s retry, triggered by `detectRenderNeeded` (`crawl-render/detect.ts`): zero anchors, < 50 words,
or JS shell without title+heading/paragraph. Measured production cost (DB): fixture 1,158 ms/render
over 497 renders; autodun.com 2,292 ms over 5 (Oct).

**Cause:** autodun.com's homepage is a Vite shell (`<div id="root">`, `type="module"
/assets/index-uTJXMqbz.js`) but ships a pre-render fallback inside `#root` — an `<h1>`, 12 links,
~75 words. All three old triggers pass, so render was never needed. Fixture
`src/lib/crawl-render/__fixtures__/vite-shell-autodun-home.html` is byte-identical to the
17 Dec crawl (sha256 `c4ba1fff…` = stored `raw_html_hash`).

## 5. How resolved / regressed are computed

`resolveAbsentFindings`: any open finding not re-emitted whose `page_url` was **assessed** —
crawled, **failed (incl. 404 / fetch error)** or client_only — becomes `resolved`; no-page findings
need a `complete` run. `upsertFindings`: re-emitted `resolved` → `regressed`. What-changed
("N resolved since the previous crawl", `what-changed.ts`) counts **every** finding with
`status = resolved` not seen in the current run — i.e. all historical resolutions, not ones this
run made. autodun.com currently has 44 such rows.

## 6. Dossier for content that only appears after rendering

Exists: `docs/fix-strategies/plumbing__pre_hydration_crawl_false_findings.md`, **Status: READY**,
topic 67. Verdict: client-rendered content is not a Google defect (R7, R10); judge the rendered DOM;
a raw-only signal that disappears after render is an informational `RAW_RENDER_MISMATCH`, never
actionable; on `render_failed` raw transport detectors run and render-dependent checks are
`render_unavailable`. Detector: `crawl-render/raw-render-mismatch.ts` (already wired for
thin/zero-link raw HTML).

## 7. Contradictions with the prompt (reason for STOP)

1. **Phase 3 design system is not on main.** No PR between #289 and #298 is a design system
   (#292 cut-to-core, #293–#297 fix flow / migrations). The UI uses Tailwind tokens from
   `tailwind.config.ts` and per-page classes; there is no component library or token package
   to "use only". The progress bar cannot follow a Phase 3 design system that is not there.
2. **15 Dec run values differ** from the prompt (prompt: crawled 1,533, last_progress_at null;
   DB now: crawled 1,000, last_progress_at 08:23). The row was overwritten by later ticks with
   truncated counts. The max-rows hypothesis itself is proven (§2).
3. **autodun.com is one SPA page plus 17 static pages.** Only `/` has `#root` + module bundle;
   `/about`, `/blog/*.html`, `/contact`, `/privacy` are server-rendered HTML with content. So
   "every page whose raw HTML is a shell" = 1 page on autodun.com.

Also: 30-day crawl outcomes are now 66 partial / 3 complete / 1 failed (prompt: 1 of 58).

## 8. Further defects found (not in the prompt)

- robots.txt wildcards ignored → the 15 Dec crawl fetched WooCommerce `?add-to-cart=` and
  `?filter_` URLs the site disallows (`/*?*add-to-cart=`). `add-to-cart` GETs can change cart
  state on the customer site.
- 973 of the 1,447 "crawled" jobs were HTTP 301s for junk URLs: `/%22https:////host//…webp/%22`
  (hrefs pulled out of escaped JSON) and robots-disallowed query variants.
- Sitemap indexes are not expanded (child sitemaps enqueued as pages).
- Topic 1 re-probes every link target on every page (no cross-page cache).
- Heartbeat ticks all runs serially in one 300 s function — two big crawls cannot both progress.
- Fix-run race (item 9): on 20 Dec, item `about.html` failed **3 s** after the merge deployment
  went Ready (`dpl_EuHRnU…` ready 06:14:13, item failed 06:14:16, preview had verified it at 06:09).
  Readiness came from the commit-status/check-run fallback in `checkProductionDeployOnce`, which
  returns `ok` **without a deployment id**; production logs show deployments-by-SHA returning
  `count: 0` minutes after merge on a good day. 22 Dec: same fallback → 9 × missing deployment_id.
  19 Dec: e2e failed at `crawl_compare` (surface mismatch on 17/42) before any fix run started,
  so no outcomes were written by design.

## 9. Work in progress on the branch (uncommitted to main, unreviewed)

Done (unit-tested): keyset paging helper with a 2,500-row tie test; NUL/surrogate sanitiser +
raw-byte sha256; SPA shell detector (named thresholds, test per threshold, real autodun fixture);
`RAW_RENDER_MISMATCH` wired to the shell signal; robots wildcard + Crawl-delay; sitemap-index
expansion; link hygiene; per-host 2 req/s slot shared by page fetches and probes; topic-1 probe
cache; render concurrency gate.
Done (compiles, tests pending): store rewrite (keyset reads, exact head counts, CAS claim,
sanitised writes, new resolution rule), batched concurrent tick with per-batch detectors and
DB-truth progress, complete/partial rule, lease-guarded tick runner + chaining, migration
`20261223120000_phase4_crawler_trustworthy.sql` (additive columns only, not applied).
Not started: internal tick route + heartbeat kick, Audit page progress UI, what-changed rule,
fix-run deployment race, updating 9 existing tests to the new semantics.
