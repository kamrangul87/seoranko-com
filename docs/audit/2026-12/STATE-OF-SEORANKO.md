# State of SEORANKO — read-only audit (Dec 2026)

- Audit date: 2026-12-15 (UTC). Repo `kamrangul87/seoranko-com`, audited SHA **794751ddbc2e1a08a715629419e9100e04a3682d** (= `origin/main` HEAD = live Production deployment `8050594933`, [ev:PRE-06]).
- Every live result below is tied to that SHA. Evidence lives in `docs/audit/2026-12/evidence/`; an ID like `[ev:E-08]` means the file(s) starting with `E-08` in that folder (screenshots in `evidence/screens/`). The read-only scripts are in `docs/audit/2026-12/scripts/`.
- **Scope limit, read first.** This sandbox had **none** of `SUPABASE_DB_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `AUDIT_USER_EMAIL` or `AUDIT_USER_PASSWORD` ([ev:PRE-05]). As instructed, everything that needs a direct DB query or a signed-in session is marked **UNTESTED**. **No database query was run** ([ev:PRE-08]). The anon exposure test (§7) used only the **public** anon key that the live login page ships to every browser ([ev:D-02]). The key is not stored in this repo.
- Labels: **PASS / FAIL / PARTIAL / UNTESTED**. "Code" = established by reading source at the audited SHA; "live" = observed against production.

---

## 1. Verdict

| Journey step | Result | Evidence |
|---|---|---|
| Sign up | UNTESTED (page loads 200 and uses Cloudflare Turnstile; no account was created) | [ev:H-24] [ev:A-02] |
| Add domain | UNTESTED (needs signed-in session) | [ev:PRE-05] |
| Run audit | PARTIAL: signed-in crawl UNTESTED; the no-signup Index Diagnosis **works live** (autodun.com: 18/18 URLs, HTTP 200 in ~3 s) | [ev:L6-00] [ev:L6-01] |
| Short list of real problems | PARTIAL (code): any detector verdict the bucket rules don't recognise defaults to **actionable**; 56 detector topics / 57 kinds can surface. Live count UNTESTED | [ev:C-01] [ev:C-02] |
| One-button fix | **FAIL** for WordPress / Shopify / Webflow / other: connect + detect APIs return 410 and every fixer is a GitHub repo transform. GitHub-hosted: UNTESTED live | [ev:E-08] [ev:E-09] [ev:E-15] [ev:C-01] |
| Proof the fix is live | UNTESTED (DB). Public proof on the homepage dates from Sep 2026 and claims "14" fixes but lists 6. The outcome ledger is a repo file that serverless code cannot persist to | [ev:H-11] [ev:H-20] [ev:I-08] |
| Pay | UNTESTED end-to-end (checkout needs a signed-in user). Webhook rejects an unsigned POST (400) **only on www**; the apex URL 308-redirects | [ev:G-01] [ev:G-02] |

**Readiness to take money:** not demonstrated. No checkout was exercised here, and three P0s exist: unauthenticated Search Console data endpoints, and two tables readable with the public anon key.

---

## 2. Top issues (ranked by harm to a paying user)

Customer types: GH = GitHub-hosted, WP = WordPress, SH = Shopify, WF = Webflow, OT = other. Within a severity, issues are ordered by number of types affected.

| # | Sev | Issue | Evidence | Root cause (if known) | Affected |
|---|---|---|---|---|---|
| 1 | P0 | 5 `/api/gsc/*` routes (`opportunities`, `before-after`, `internal-links/suggest`, `content-gaps/suggest`, `title-meta/suggest`) return 200 to **unauthenticated** callers. They query Search Console tables with the service-role client for any `siteId` passed in. | [ev:D-20] [ev:D-21] [ev:D-22] [ev:A-01] | No session or ownership check in the handlers. Middleware does not gate `/api/gsc/*`. `siteId` is returned publicly by `/api/public/fix-report/[token]` (`src/app/api/public/fix-report/[token]/route.ts:48`), so anyone holding a shared report link can read that site's query/click data | GH WP SH WF OT (any site with GSC connected) |
| 2 | P0 | Table `rank_history` returns rows to the **public anon key** over PostgREST (columns include `user_id`, `keyword`, `url`, `competitor_urls`). | [ev:D-02] [ev:D-03] | Created in `20260713000001_phase3_ranking_agent.sql` with no `ENABLE ROW LEVEL SECURITY` in any migration | users of the legacy rank tracker (any type) |
| 3 | P0 | Table `seo_fixes` returns rows to the **public anon key** (`site_id`, `page_url`, `old_value`, `new_value`). | [ev:D-02] | Not created in any migration. `/api/fixes` reads it with the anon client by design (legacy DOM-fix tag) | users of the legacy tag (any type) |
| 4 | P0 (conditional, unverified) | `https://seoranko.com/api/webhooks/stripe` (apex) answers POST with **308** → www. Stripe does not follow redirects. If the Stripe endpoint is registered on the apex, every webhook fails and payments never activate a plan. | [ev:G-01] [ev:G-02] | Apex → www redirect at Vercel. Stripe endpoint configuration not visible from here | all paying users |
| 5 | P1 | CMS connection cannot complete. **Sites → Connect** calls `/api/ranko/detect-cms` and `/api/ranko/connect-site`, both **410 Gone** live, so the modal always shows "No WordPress/Shopify/Webflow fingerprint found". | [ev:E-08] [ev:E-09] [ev:E-16] [ev:E-13] | Commit `0870edf` (2026-10-13, #208 "410 legacy APIs") retired both routes; `src/components/ConnectSiteModal.tsx:158,191` still calls them | WP SH WF OT |
| 6 | P1 | Fixes only work for GitHub repos. All 19 fixer entries transform repo source files and ship via PR. The WordPress, Shopify, Webflow and script-tag write paths are "legacy" purposes, blocked unless `LEGACY_CUSTOMER_WRITES_ENABLED=1`. `publisher-adapters/*` are unused files. | [ev:C-01] [ev:E-15] [ev:E-14] [ev:I-04] | `src/lib/customer-write-gate.ts:1-12`. Live probe of `/api/fixes` is consistent with the flag being OFF (inferred) | WP SH WF OT |
| 7 | P1 | 2,000-page crawls take hours. Without an open tab, the heartbeat advances a run at most 1 tick/min; each tick handles ≤5 URLs and ≤2 headless renders, so 2,000 pages is ≥400 ticks (≥6.7 h). | [ev:F-01] | `constants.ts:13` chunk 5, `product-decisions.ts:219,226` render 2/tick, pg_cron `* * * * *` heartbeat, browser `drainCrawlTicks` loop capped at 500 ticks | GH WP SH WF OT (large sites) |
| 8 | P2 | Findings noise: `classifyVerdictBucket` returns **actionable** for any verdict it doesn't recognise, so new or unknown verdicts land in the main list. | [ev:C-02] | `buckets.ts` default branch | all |
| 9 | P2 | Paid tiers only differ if Stripe Price/Product/Subscription metadata `seoranko_crawl_pages` (or `crawl_pages_per_run`) is set. Otherwise every paid tier gets **100** pages, while the pricing page sells 100/500/2000. | [ev:G-03] [ev:H-10] | `src/lib/stripe/plans.ts:36-48`, `entitlements.ts:131-180` fallback. Stripe metadata not visible (UNTESTED) | Pro/Agency buyers, all types |
| 10 | P2 | The public Index Diagnosis ranks **"Thin content"** as the #1 reason pages may not be indexed on autodun.com. The product's own dossier `content__thin_content` refuses that framing (`not_mechanically_fixable`, documented refusal). | [ev:L6-00] [ev:C-01] | Public tool's classifier is separate from the dossier rules (`src/lib/public-index-diagnosis/classify.ts`) | all (public visitors) |
| 11 | P2 | The marketing homepage claims "14 production-verified fixes" but lists 6, all dated 22–24 Sep 2026. No demo or sample report on any public page. | [ev:H-11] [ev:H-20] [ev:H-10] | Static copy | all (prospects) |
| 12 | P2 | Privacy and Terms are live as **"DRAFT — PENDING OWNER REVIEW"**, with "Registered office: [PLACEHOLDER — owner to fill registered office address]". | [ev:H-11] [ev:H-pub_privacy] [ev:H-pub_terms] | Unfinished copy | all |
| 13 | P2 | Topic registry ↔ dossier drift: topics 32, 40, 41 map to slugs that don't match the dossier for that topic. Two of those slugs (`structured-data__missing_article_json_ld`, `__missing_faq_json_ld`) have no file. 20 dossiers say "auto-fixable" but have no fixer. | [ev:C-01] | `findings-ui/topic-registry.ts` vs dossier `Topic:` lines | all |
| 14 | P2 | `/api/detect-platform` (used by **Install**) sends UA `Mozilla/5.0 (compatible; SEORANKO-Detect/1.0)`, ignores HTTP status, and maps any fetch error to "HTML / Custom". It has no `isSafePublicUrl` guard (authenticated SSRF surface). | [ev:E-16] | `src/app/api/detect-platform/route.ts:85-120` | WP SH WF OT |
| 15 | P2 | `/api/geo-audit` is a live route, but its table `geo_audits` does not exist in the live DB (PostgREST PGRST205), although migration `20260713000000_phase2_geo_toolkit.sql` creates it. | [ev:D-02] [ev:D-03] | Migration drift (live catalog UNTESTED) | users of that route |
| 16 | P2 | `site-audit/fix` rewrites customer content with a hardcoded `Contact: support@autodun.com` and treats any non-autodun contact email as "wrong". Blocked by the legacy write gate. | [ev:I-05] | `src/app/api/site-audit/fix/route.ts:403-410` | any site if the gate is turned on |
| 17 | P3 | Leftovers: 49 API routes return 410; 26 legacy dashboard routes kept and 307'd; 87 lib files named for removed products; env vars for DataForSEO, Replicate, Gemini, OpenAI, SerpAPI, Unsplash, Pexels still read; knip reports 75 unused files. | [ev:A-02] [ev:I-04] [ev:I-06] | — | maintenance |
| 18 | P3 | Duplicates: 20 URL-normalisation functions, 3 CMS/platform detectors (one with no live caller), 8 Supabase client factories, 9 crawler/fetch entry files, 10 files with location maps. | [ev:I-07] [ev:E-16] | — | maintenance |
| 19 | P3 | Test suite: 3 tests fail (all hit real network hosts this sandbox blocks), plus 1 file that vitest picks up with no suite. `tsc` and `lint` pass. | [ev:I-01] [ev:I-02] [ev:I-03] | — | maintenance |
| 20 | P2 | The "outcome record" ledger is a repo Markdown file (`docs/fix-strategies/FIX_VERIFY_OUTCOME_RECORD.md`), appended with `node:fs` from the production fix-run tick (`fix-run/tick.ts:1506` → `outcome-record.ts` `appendOutcomeRecordLocal`). On Vercel's read-only bundle this cannot persist; the function swallows the error. Public proof (homepage, case study) is read from that file (`src/lib/proof-examples.ts`), so it only changes when someone commits the ledger by hand. This is consistent with proof frozen at Sep 2026. Live behaviour UNTESTED. | [ev:I-08] [ev:H-20] | Ledger design is file-based, not DB-based | all |
| 21 | P3 | Running the test suite writes to a tracked file: `vitest run` appended 200 lines to `FIX_VERIFY_OUTCOME_RECORD.md`. The audit reverted it. | [ev:I-08] | Tests call `appendOutcomeRecordLocal` without a temp root | maintenance |

---

## 3. Pre-checks

| Check | Result | Evidence |
|---|---|---|
| Network reach (first attempt) | All 4 hosts refused by the sandbox egress proxy (403 "no rule allows this host") | [ev:PRE-00] |
| Environment change | A personal environment `seoranko-com` was created, with your approval, allowing exactly the audit hosts; this session moved onto it | — |
| `curl -sI https://seoranko.com` | 308 → `https://www.seoranko.com/`, `server: Vercel` | [ev:PRE-01] |
| `curl -sI https://autodun.com` | 200, `server: Vercel` | [ev:PRE-02] |
| `curl -sI https://minsofurniture.co.uk` | 200, `server: nginx`, `link: <…/wp-json/>; rel="https://api.w.org/"`, `x-httpd-modphp: 1` | [ev:PRE-03] |
| Supabase host | 404 at `/` (reachable; Cloudflare) | [ev:PRE-04] |
| Env vars (names only) | SUPABASE_DB_URL, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, AUDIT_USER_EMAIL, AUDIT_USER_PASSWORD: **all MISSING** | [ev:PRE-05] |
| DB read-only gate (`SHOW default_transaction_read_only`) | **Not run**: no `SUPABASE_DB_URL`. No DB connection was opened | [ev:PRE-08] |
| main HEAD vs Production | `794751d…` (2026-11-25) == latest Production deployment `8050594933`, status `success` | [ev:PRE-06] |
| Playwright + Chromium | Pre-installed Chromium 158 works; UI results below are browser-verified | [ev:PRE-09] |
| autodun-ai PR baseline | 92 PR refs, highest #92 (via `git ls-remote`; `gh pr list` uses GraphQL, which this sandbox refuses) | [ev:PRE-07] |
| Git history | The clone started shallow, which gave wrong "last commit" dates; full history was fetched before generating §4 | — |

---

## 4. Route and page inventory (A)

Summary [ev:A-01] [ev:A-02]:
- 209 route files: 53 pages, 156 API.
- Of the 156 API routes, 49 are 410-Gone stubs and 107 do real work.
- Live unauthenticated GET:
  - Pages: 15 return 200, 37 return 307 (to `/login` or to `/dashboard` for legacy routes), 1 returns 404 (the dynamic-blog probe).
  - API: 43 return 401, 49 return 410, 5 return 307, 3 return 400, 4 return 200 (`/api/fixes`, `/api/github/app/status`, `/api/quality-gate/recurring-check`, `/api/universal-tag/fixes`). 52 API routes were not probed (no GET handler, dynamic segment, or a GET with side effects).
  - **No 5xx observed.**
- **API routes touching the DB with no auth check in the handler (code):** the 5 `/api/gsc/*` data routes (issue #1), `/api/gsc/callback` (protected by a signed OAuth `state`, `src/app/api/gsc/callback/route.ts:47`), `/api/public/*` (public by design, Turnstile and/or token), `/api/universal-tag/*` (secret site token), `/api/auth/signout`.
- **Orphans** (no literal path string in any other source file; excludes Vercel crons): 34 non-410 routes. These include externally-invoked endpoints (`/api/webhooks/*`, `/api/github/app/*callback`, `/api/gsc/callback`, `/api/internal/heartbeat` called by pg_cron), so "orphan" here means "not linked from the UI", not necessarily dead.
- Middleware (`src/middleware.ts`) only checks that an `sb-*-auth-token` cookie is **present** for `/dashboard*`. Every `/api/*` route outside the public list passes through to the handler, so handler checks are the only gate.

<!-- GEN:ROUTES -->
Route files in app tree: **209** (pages 53, API 156). Unauthenticated live GET status from [ev:A-02]; code facts from [ev:A-01]. Authenticated GET: UNTESTED (no AUDIT_USER credentials, [ev:PRE-05]).

| path | type | methods | middleware | handler auth (code) | maxDuration | last commit | inbound refs | live unauth GET | flags | file |
|---|---|---|---|---|---|---|---|---|---|---|
| / | page | GET | public-listed | NONE in handler |  | 2026-11-23 | 0 | 200 | orphan legacy-307 | `src/app/(home)/page.tsx` |
| /blog/[brand]/[slug] | page | GET | passes-through (no middleware gate) | NONE in handler |  | 2026-08-18 | 7 | 404 |  | `src/app/(public)/blog/[brand]/[slug]/page.tsx` |
| /blog/[brand]/llms.txt | API | GET | passes-through (no middleware gate) | NONE in handler |  | 2026-08-18 | 0 | not probed (dynamic segment) | orphan | `src/app/(public)/blog/[brand]/llms.txt/route.ts` |
| /about | page | GET | public-listed | NONE in handler |  | 2026-11-23 | 6 | 200 |  | `src/app/about/page.tsx` |
| /admin/fix-agent-e2e | page | GET | passes-through (no middleware gate) | requireMasterUser, redirectToLogin |  | 2026-10-08 | 1 | 307 → /login |  | `src/app/admin/fix-agent-e2e/page.tsx` |
| /admin/fix-failures | page | GET | passes-through (no middleware gate) | requireMasterUser, redirectToLogin |  | 2026-10-12 | 0 | 307 → /login | orphan | `src/app/admin/fix-failures/page.tsx` |
| /admin/github-app-setup | page | GET | passes-through (no middleware gate) | requireMasterUser, redirectToLogin |  | 2026-10-08 | 1 | 307 → /login |  | `src/app/admin/github-app-setup/page.tsx` |
| /api/admin/fix-agent-e2e | API | GET,POST | passes-through (no middleware gate) | requireMasterUser | 300 | 2026-10-19 | 1 | 401 |  | `src/app/api/admin/fix-agent-e2e/route.ts` |
| /api/admin/fix-failures | API | GET,POST | passes-through (no middleware gate) | requireMasterUser |  | 2026-10-12 | 1 | 401 |  | `src/app/api/admin/fix-failures/route.ts` |
| /api/admin/fixture-seed-push | API | POST | passes-through (no middleware gate) | getUser, requireCronSecret | 60 | 2026-10-19 | 0 | not probed (no GET handler) | orphan | `src/app/api/admin/fixture-seed-push/route.ts` |
| /api/admin/github-app-health | API | GET | passes-through (no middleware gate) | requireMasterUser |  | 2026-09-23 | 0 | 401 | orphan | `src/app/api/admin/github-app-health/route.ts` |
| /api/article-competitor | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/article-competitor/route.ts` |
| /api/article-download | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/article-download/route.ts` |
| /api/article-fix-all | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/article-fix-all/route.ts` |
| /api/article-improve-score | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/article-improve-score/route.ts` |
| /api/article-improve | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/article-improve/route.ts` |
| /api/article-quality-recheck | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/article-quality-recheck/route.ts` |
| /api/article-v2 | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/article-v2/route.ts` |
| /api/article | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 4 | 410 | 410-gone | `src/app/api/article/route.ts` |
| /api/articles/manage | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/articles/manage/route.ts` |
| /api/audit/[auditId]/links/export | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 0 | not probed (dynamic segment) | orphan | `src/app/api/audit/[auditId]/links/export/route.ts` |
| /api/audit/[auditId]/links/findings | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 0 | not probed (dynamic segment) | orphan | `src/app/api/audit/[auditId]/links/findings/route.ts` |
| /api/audit/[auditId]/links | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 0 | not probed (dynamic segment) | orphan | `src/app/api/audit/[auditId]/links/route.ts` |
| /api/audit/[auditId]/links/run | API | POST | passes-through (no middleware gate) | getUser | 300 | 2026-10-19 | 0 | not probed (no GET handler) | orphan | `src/app/api/audit/[auditId]/links/run/route.ts` |
| /api/audit/health | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | 401 |  | `src/app/api/audit/health/route.ts` |
| /api/audit/saved | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 2 | 401 |  | `src/app/api/audit/saved/route.ts` |
| /api/auth/signout | API | POST | public-prefix | NONE in handler |  | 2026-07-28 | 1 | not probed (no GET handler) | DB-without-auth | `src/app/api/auth/signout/route.ts` |
| /api/auth/signup | API | POST | public-prefix | NONE in handler |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/auth/signup/route.ts` |
| /api/beta/onboarding-status | API | GET | passes-through (no middleware gate) | getUser |  | 2026-11-04 | 2 | 401 |  | `src/app/api/beta/onboarding-status/route.ts` |
| /api/billing/checkout | API | POST | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/billing/checkout/route.ts` |
| /api/billing/portal | API | POST | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/billing/portal/route.ts` |
| /api/billing/subscription | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | 401 |  | `src/app/api/billing/subscription/route.ts` |
| /api/cannibalization | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/cannibalization/route.ts` |
| /api/check-citation | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/check-citation/route.ts` |
| /api/cluster | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/cluster/route.ts` |
| /api/compliance/assemble-privacy | API | POST | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/compliance/assemble-privacy/route.ts` |
| /api/connected-sites/jurisdiction | API | POST | passes-through (no middleware gate) | getUser |  | 2026-11-09 | 1 | not probed (no GET handler) |  | `src/app/api/connected-sites/jurisdiction/route.ts` |
| /api/copilot/ai-visibility/prompts | API | GET,POST,DELETE | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | 401 |  | `src/app/api/copilot/ai-visibility/prompts/route.ts` |
| /api/copilot/ai-visibility/run | API | POST,GET | passes-through (no middleware gate) | getUser | 300 | 2026-10-19 | 1 | 401 |  | `src/app/api/copilot/ai-visibility/run/route.ts` |
| /api/copilot/audit/cwv | API | POST | passes-through (no middleware gate) | getUser | 180 | 2026-10-19 | 0 | not probed (no GET handler) | orphan | `src/app/api/copilot/audit/cwv/route.ts` |
| /api/copilot/audit | API | POST | passes-through (no middleware gate) | getUser | 300 | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/copilot/audit/route.ts` |
| /api/copilot/brief | API | GET,POST | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 3 | 401 |  | `src/app/api/copilot/brief/route.ts` |
| /api/copilot/csp | API | GET,POST | passes-through (no middleware gate) | requireUser, getUser | 60 | 2026-10-19 | 0 | 401 | orphan | `src/app/api/copilot/csp/route.ts` |
| /api/copilot/fix-agent/health | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 0 | 401 | orphan | `src/app/api/copilot/fix-agent/health/route.ts` |
| /api/copilot/fix-agent/revert | API | POST | passes-through (no middleware gate) | getUser | 60 | 2026-10-19 | 0 | not probed (no GET handler) | orphan | `src/app/api/copilot/fix-agent/revert/route.ts` |
| /api/copilot/fix-agent | API | POST,GET | passes-through (no middleware gate) | getUser | 120 | 2026-10-19 | 0 | 401 | orphan | `src/app/api/copilot/fix-agent/route.ts` |
| /api/copilot/site-connection | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 2 | 401 |  | `src/app/api/copilot/site-connection/route.ts` |
| /api/copilot/sitemap | API | POST | passes-through (no middleware gate) | getUser | 300 | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/copilot/sitemap/route.ts` |
| /api/cron/fix-agent-e2e | API | GET | passes-through (no middleware gate) | requireCronSecret | 300 | 2026-10-19 | 0 | 401 |  | `src/app/api/cron/fix-agent-e2e/route.ts` |
| /api/cron/fix-failure-digest | API | GET | passes-through (no middleware gate) | requireCronSecret | 60 | 2026-10-13 | 0 | 401 |  | `src/app/api/cron/fix-failure-digest/route.ts` |
| /api/cron/fix-site | API | GET | passes-through (no middleware gate) | requireCronSecret | 300 | 2026-10-22 | 0 | 401 | orphan | `src/app/api/cron/fix-site/route.ts` |
| /api/cron/gsc-sync | API | GET | passes-through (no middleware gate) | requireCronSecret | 300 | 2026-11-09 | 0 | 401 |  | `src/app/api/cron/gsc-sync/route.ts` |
| /api/cron/repair-articles | API | GET | passes-through (no middleware gate) | requireCronSecret | 300 | 2026-10-19 | 0 | 401 | orphan | `src/app/api/cron/repair-articles/route.ts` |
| /api/cron/scheduled-recrawl | API | GET | passes-through (no middleware gate) | requireCronSecret | 300 | 2026-10-19 | 0 | 401 |  | `src/app/api/cron/scheduled-recrawl/route.ts` |
| /api/cron/verify-link-registry | API | GET | passes-through (no middleware gate) | requireCronSecret | 60 | 2026-10-19 | 0 | 401 | orphan | `src/app/api/cron/verify-link-registry/route.ts` |
| /api/cron/verify-liveness | API | GET | passes-through (no middleware gate) | requireCronSecret | 60 | 2026-10-19 | 0 | 401 |  | `src/app/api/cron/verify-liveness/route.ts` |
| /api/cron/verify-publications | API | GET | passes-through (no middleware gate) | requireCronSecret | 60 | 2026-10-19 | 0 | 401 |  | `src/app/api/cron/verify-publications/route.ts` |
| /api/cron/weekly-jobs | API | GET | passes-through (no middleware gate) | requireCronSecret | 300 | 2026-10-19 | 0 | 401 |  | `src/app/api/cron/weekly-jobs/route.ts` |
| /api/debug/sentry-test | API | POST | passes-through (no middleware gate) | NONE in handler |  | 2026-09-22 | 0 | not probed (no GET handler) | orphan | `src/app/api/debug/sentry-test/route.ts` |
| /api/detect-platform | API | GET | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-13 | 1 | 401 |  | `src/app/api/detect-platform/route.ts` |
| /api/discovery/find | API | POST | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/discovery/find/route.ts` |
| /api/experiments/analyze | API | POST | passes-through (no middleware gate) | requireUser, getUser |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/experiments/analyze/route.ts` |
| /api/experiments/create | API | POST | passes-through (no middleware gate) | requireUser, getUser |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/experiments/create/route.ts` |
| /api/experiments/status | API | GET,POST | passes-through (no middleware gate) | requireUser, getUser |  | 2026-10-19 | 1 | 401 |  | `src/app/api/experiments/status/route.ts` |
| /api/export-article | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/export-article/route.ts` |
| /api/fetch-article-content | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/fetch-article-content/route.ts` |
| /api/fix-strategies/findings/[id]/fix | API | POST | passes-through (no middleware gate) | getUser | 300 | 2026-11-10 | 0 | not probed (no GET handler) | orphan | `src/app/api/fix-strategies/findings/[id]/fix/route.ts` |
| /api/fix-strategies/findings/[id] | API | GET,PATCH | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 4 | not probed (dynamic segment) |  | `src/app/api/fix-strategies/findings/[id]/route.ts` |
| /api/fix-strategies/findings/crawl | API | POST,GET | passes-through (no middleware gate) | getUser | 300 | 2026-10-19 | 1 | 401 |  | `src/app/api/fix-strategies/findings/crawl/route.ts` |
| /api/fix-strategies/findings/list | API | GET(re-export) | passes-through (no middleware gate) | NONE in handler |  | 2026-10-14 | 0 | 401 | orphan | `src/app/api/fix-strategies/findings/list/route.ts` |
| /api/fix-strategies/findings | API | GET | passes-through (no middleware gate) | getUser |  | 2026-11-09 | 4 | 401 |  | `src/app/api/fix-strategies/findings/route.ts` |
| /api/fix-strategies/receipts/[id] | API | GET,POST | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 2 | not probed (dynamic segment) |  | `src/app/api/fix-strategies/receipts/[id]/route.ts` |
| /api/fix-strategies/receipts | API | GET | passes-through (no middleware gate) | getUser |  | 2026-11-09 | 2 | 401 |  | `src/app/api/fix-strategies/receipts/route.ts` |
| /api/fix-strategies/reports/token | API | POST,DELETE | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/fix-strategies/reports/token/route.ts` |
| /api/fix-strategies/runs/[id] | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 2 | not probed (dynamic segment) |  | `src/app/api/fix-strategies/runs/[id]/route.ts` |
| /api/fix-strategies/runs/[id]/tick | API | POST | passes-through (no middleware gate) | requireMasterUser | 300 | 2026-10-28 | 0 | not probed (no GET handler) | orphan | `src/app/api/fix-strategies/runs/[id]/tick/route.ts` |
| /api/fix-strategies/runs | API | POST,GET | passes-through (no middleware gate) | requireMasterUser, getUser | 60 | 2026-11-09 | 2 | 401 |  | `src/app/api/fix-strategies/runs/route.ts` |
| /api/fixes | API | OPTIONS,GET,POST | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-19 | 0 | 200 | orphan | `src/app/api/fixes/route.ts` |
| /api/geo-audit | API | POST | passes-through (no middleware gate) | requireSignedInUser, getUser | 120 | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/geo-audit/route.ts` |
| /api/github/app/callback | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 0 | 307 → /dashboard/settings | orphan | `src/app/api/github/app/callback/route.ts` |
| /api/github/app/manifest/callback | API | GET | passes-through (no middleware gate) | requireMasterUser |  | 2026-09-23 | 0 | 307 → /login | orphan | `src/app/api/github/app/manifest/callback/route.ts` |
| /api/github/app/manifest/start | API | GET | passes-through (no middleware gate) | requireMasterUser |  | 2026-09-23 | 0 | 307 → /login | orphan | `src/app/api/github/app/manifest/start/route.ts` |
| /api/github/app/manual-register | API | POST | passes-through (no middleware gate) | requireMasterUser |  | 2026-09-23 | 0 | not probed (no GET handler) | orphan | `src/app/api/github/app/manual-register/route.ts` |
| /api/github/app/setup | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 0 | 307 → /dashboard/settings | orphan | `src/app/api/github/app/setup/route.ts` |
| /api/github/app/status | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | 200 |  | `src/app/api/github/app/status/route.ts` |
| /api/gsc/before-after | API | GET | passes-through (no middleware gate) | NONE in handler |  | 2026-11-02 | 1 | 400 | DB-without-auth | `src/app/api/gsc/before-after/route.ts` |
| /api/gsc/callback | API | GET | passes-through (no middleware gate) | NONE in handler |  | 2026-10-19 | 0 | 307 → https://seoranko.com/dashboard/experiments | DB-without-auth orphan | `src/app/api/gsc/callback/route.ts` |
| /api/gsc/connect | API | GET,POST | passes-through (no middleware gate) | requireUser, getUser | 60 | 2026-10-19 | 1 | 401 |  | `src/app/api/gsc/connect/route.ts` |
| /api/gsc/content-gaps/suggest | API | GET | passes-through (no middleware gate) | NONE in handler | 60 | 2026-11-03 | 1 | not probed (unsafe side effect on GET) | DB-without-auth | `src/app/api/gsc/content-gaps/suggest/route.ts` |
| /api/gsc/googles-view | API | GET | passes-through (no middleware gate) | requireUser, getUser | 60 | 2026-10-19 | 1 | 401 |  | `src/app/api/gsc/googles-view/route.ts` |
| /api/gsc/inspections | API | GET,POST | passes-through (no middleware gate) | requireUser, getUser |  | 2026-10-19 | 1 | 401 |  | `src/app/api/gsc/inspections/route.ts` |
| /api/gsc/internal-links/apply | API | POST | passes-through (no middleware gate) | getUser | 120 | 2026-11-03 | 1 | not probed (no GET handler) |  | `src/app/api/gsc/internal-links/apply/route.ts` |
| /api/gsc/internal-links/suggest | API | GET | passes-through (no middleware gate) | NONE in handler | 120 | 2026-11-03 | 1 | 400 | DB-without-auth | `src/app/api/gsc/internal-links/suggest/route.ts` |
| /api/gsc/opportunities | API | GET | passes-through (no middleware gate) | NONE in handler |  | 2026-11-09 | 1 | 400 | DB-without-auth | `src/app/api/gsc/opportunities/route.ts` |
| /api/gsc/properties | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | 401 |  | `src/app/api/gsc/properties/route.ts` |
| /api/gsc/register | API | POST | passes-through (no middleware gate) | getUser | 60 | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/gsc/register/route.ts` |
| /api/gsc/title-meta/apply | API | POST | passes-through (no middleware gate) | getUser | 120 | 2026-11-03 | 1 | not probed (no GET handler) |  | `src/app/api/gsc/title-meta/apply/route.ts` |
| /api/gsc/title-meta/suggest | API | GET | passes-through (no middleware gate) | NONE in handler | 60 | 2026-11-03 | 1 | not probed (unsafe side effect on GET) | DB-without-auth | `src/app/api/gsc/title-meta/suggest/route.ts` |
| /api/humanize | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/humanize/route.ts` |
| /api/images/cleanup | API | POST | passes-through (no middleware gate) | getUser | 60 | 2026-10-19 | 0 | not probed (no GET handler) | orphan | `src/app/api/images/cleanup/route.ts` |
| /api/images | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/images/route.ts` |
| /api/improve-article-stream | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/improve-article-stream/route.ts` |
| /api/improve-article | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 3 | 410 | 410-gone | `src/app/api/improve-article/route.ts` |
| /api/install/github-pr | API | POST | passes-through (no middleware gate) | requireSignedInUser, customerWriteGate |  | 2026-10-13 | 1 | not probed (no GET handler) |  | `src/app/api/install/github-pr/route.ts` |
| /api/internal-link-map/approvals | API | GET,POST | passes-through (no middleware gate) | getUser | 300 | 2026-11-11 | 1 | 401 |  | `src/app/api/internal-link-map/approvals/route.ts` |
| /api/internal-link-map/health | API | GET,POST | passes-through (no middleware gate) | getUser | 60 | 2026-11-10 | 1 | 401 |  | `src/app/api/internal-link-map/health/route.ts` |
| /api/internal-link-map/plan | API | POST | passes-through (no middleware gate) | getUser | 60 | 2026-11-10 | 1 | not probed (no GET handler) |  | `src/app/api/internal-link-map/plan/route.ts` |
| /api/internal-link-map | API | GET | passes-through (no middleware gate) | getUser | 60 | 2026-11-10 | 1 | 401 |  | `src/app/api/internal-link-map/route.ts` |
| /api/internal-link-map/suggest-fix | API | POST | passes-through (no middleware gate) | getUser | 60 | 2026-11-10 | 1 | not probed (no GET handler) |  | `src/app/api/internal-link-map/suggest-fix/route.ts` |
| /api/internal/heartbeat | API | POST,GET | passes-through (no middleware gate) | requireCronSecret | 300 | 2026-11-09 | 0 | 401 | orphan | `src/app/api/internal/heartbeat/route.ts` |
| /api/keywords/build-page | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/keywords/build-page/route.ts` |
| /api/keywords/expand | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/keywords/expand/route.ts` |
| /api/keywords | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/keywords/route.ts` |
| /api/link-registry/verify | API | POST | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-13 | 1 | not probed (no GET handler) |  | `src/app/api/link-registry/verify/route.ts` |
| /api/nlp/analyse | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/nlp/analyse/route.ts` |
| /api/pipeline/audit | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/pipeline/audit/route.ts` |
| /api/pipeline/classify | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/pipeline/classify/route.ts` |
| /api/pipeline/search | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/pipeline/search/route.ts` |
| /api/pipeline/verify | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/pipeline/verify/route.ts` |
| /api/pipeline/write | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) | 60 | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/pipeline/write/route.ts` |
| /api/public/fix-report/[token] | API | GET | public-prefix | NONE in handler |  | 2026-10-19 | 1 | not probed (dynamic segment) | DB-without-auth | `src/app/api/public/fix-report/[token]/route.ts` |
| /api/public/index-diagnosis | API | POST | public-prefix | NONE in handler | 120 | 2026-10-19 | 1 | not probed (no GET handler) | DB-without-auth | `src/app/api/public/index-diagnosis/route.ts` |
| /api/public/index-diagnosis/unlock | API | POST | public-prefix | NONE in handler |  | 2026-10-19 | 1 | not probed (no GET handler) | DB-without-auth | `src/app/api/public/index-diagnosis/unlock/route.ts` |
| /api/public/receipt/[token] | API | GET | public-prefix | NONE in handler |  | 2026-10-15 | 1 | not probed (dynamic segment) |  | `src/app/api/public/receipt/[token]/route.ts` |
| /api/publish/approve | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/publish/approve/route.ts` |
| /api/publish | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/publish/route.ts` |
| /api/publish/verify | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/publish/verify/route.ts` |
| /api/quality-gate/recurring-check | API | GET | passes-through (no middleware gate) | getUser |  | 2026-10-19 | 1 | 200 |  | `src/app/api/quality-gate/recurring-check/route.ts` |
| /api/rank/check | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/rank/check/route.ts` |
| /api/rank/checks-report | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/rank/checks-report/route.ts` |
| /api/rank/diagnose | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/rank/diagnose/route.ts` |
| /api/rank/ground-truth | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/rank/ground-truth/route.ts` |
| /api/rank/track | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/rank/track/route.ts` |
| /api/rank/velocity | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/rank/velocity/route.ts` |
| /api/ranking-agent/autofix | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/ranking-agent/autofix/route.ts` |
| /api/ranking-agent/check | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/ranking-agent/check/route.ts` |
| /api/ranking-agent/debug | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/ranking-agent/debug/route.ts` |
| /api/ranking-agent/track | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/ranking-agent/track/route.ts` |
| /api/ranko/apply-site-fix | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/ranko/apply-site-fix/route.ts` |
| /api/ranko/connect-site | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/ranko/connect-site/route.ts` |
| /api/ranko/connect-wordpress | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/ranko/connect-wordpress/route.ts` |
| /api/ranko/detect-cms | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/ranko/detect-cms/route.ts` |
| /api/ranko/diagnose | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 2 | 410 | 410-gone | `src/app/api/ranko/diagnose/route.ts` |
| /api/ranko/winnability | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/ranko/winnability/route.ts` |
| /api/regenerate-images | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 0 | 410 | 410-gone orphan | `src/app/api/regenerate-images/route.ts` |
| /api/reports/weekly | API | GET | passes-through (no middleware gate) | getUser | 60 | 2026-11-09 | 2 | 401 |  | `src/app/api/reports/weekly/route.ts` |
| /api/robots-check | API | POST | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-13 | 1 | not probed (no GET handler) |  | `src/app/api/robots-check/route.ts` |
| /api/serp-intent | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/serp-intent/route.ts` |
| /api/site-audit/apply-fix | API | OPTIONS,POST | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/site-audit/apply-fix/route.ts` |
| /api/site-audit/citations | API | POST | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/site-audit/citations/route.ts` |
| /api/site-audit/drift | API | GET | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-19 | 1 | 401 |  | `src/app/api/site-audit/drift/route.ts` |
| /api/site-audit/fix | API | POST | passes-through (no middleware gate) | requireSignedInUser, customerWriteGate | 300 | 2026-10-13 | 1 | not probed (no GET handler) |  | `src/app/api/site-audit/fix/route.ts` |
| /api/site-audit/generate-sitemap | API | POST | passes-through (no middleware gate) | requireSignedInUser, customerWriteGate | 60 | 2026-10-13 | 1 | not probed (no GET handler) |  | `src/app/api/site-audit/generate-sitemap/route.ts` |
| /api/site-audit | API | POST | passes-through (no middleware gate) | getUser | 300 | 2026-10-19 | 1 | not probed (no GET handler) |  | `src/app/api/site-audit/route.ts` |
| /api/sites | API | GET | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-19 | 1 | 401 |  | `src/app/api/sites/route.ts` |
| /api/topical-map | API | GET,POST,PUT,PATCH,DELETE | passes-through (no middleware gate) | n/a (410 stub) |  | 2026-10-13 | 1 | 410 | 410-gone | `src/app/api/topical-map/route.ts` |
| /api/universal-tag/[siteToken] | API | GET | passes-through (no middleware gate) | NONE in handler |  | 2026-10-19 | 0 | not probed (dynamic segment) | DB-without-auth orphan | `src/app/api/universal-tag/[siteToken]/route.ts` |
| /api/universal-tag/fixes | API | OPTIONS,GET | passes-through (no middleware gate) | NONE in handler |  | 2026-10-19 | 1 | 200 | DB-without-auth | `src/app/api/universal-tag/fixes/route.ts` |
| /api/utils/extract-keyword | API | POST | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-13 | 1 | not probed (no GET handler) |  | `src/app/api/utils/extract-keyword/route.ts` |
| /api/verify-install | API | GET | passes-through (no middleware gate) | requireSignedInUser |  | 2026-10-19 | 1 | 401 |  | `src/app/api/verify-install/route.ts` |
| /api/webhooks/github | API | POST | passes-through (no middleware gate) | githubSignature |  | 2026-09-22 | 0 | not probed (no GET handler) | orphan | `src/app/api/webhooks/github/route.ts` |
| /api/webhooks/stripe | API | POST | passes-through (no middleware gate) | stripeSignature |  | 2026-09-05 | 0 | not probed (no GET handler) | orphan | `src/app/api/webhooks/stripe/route.ts` |
| /auth/callback | page | GET | public-listed | NONE in handler |  | 2026-11-04 | 1 | 200 |  | `src/app/auth/callback/page.tsx` |
| /bot | page | GET | public-listed | NONE in handler |  | 2026-11-23 | 3 | 200 |  | `src/app/bot/page.tsx` |
| /case-studies/autodun | page | GET | public-prefix | NONE in handler |  | 2026-11-23 | 6 | 200 |  | `src/app/case-studies/autodun/page.tsx` |
| /dashboard/ai-visibility | page | GET | public-prefix | getUser |  | 2026-08-31 | 1 | 307 → /dashboard | legacy-307 | `src/app/dashboard/ai-visibility/page.tsx` |
| /dashboard/audit | page | GET | public-prefix | NONE in handler |  | 2026-10-06 | 4 | 307 → /login |  | `src/app/dashboard/audit/page.tsx` |
| /dashboard/billing | page | GET | public-prefix | NONE in handler |  | 2026-11-04 | 5 | 307 → /login |  | `src/app/dashboard/billing/page.tsx` |
| /dashboard/briefs | page | GET | public-prefix | NONE in handler |  | 2026-09-01 | 3 | 307 → /dashboard | legacy-307 | `src/app/dashboard/briefs/page.tsx` |
| /dashboard/content-roi | page | GET | public-prefix | NONE in handler |  | 2026-07-15 | 1 | 307 → /dashboard | legacy-307 | `src/app/dashboard/content-roi/page.tsx` |
| /dashboard/content | page | GET | public-prefix | NONE in handler |  | 2026-07-16 | 1 | 307 → /dashboard | legacy-307 | `src/app/dashboard/content/page.tsx` |
| /dashboard/discovery | page | GET | public-prefix | NONE in handler |  | 2026-08-03 | 1 | 307 → /dashboard | legacy-307 | `src/app/dashboard/discovery/page.tsx` |
| /dashboard/experiments | page | GET | public-prefix | getUser |  | 2026-11-09 | 4 | 307 → /login |  | `src/app/dashboard/experiments/page.tsx` |
| /dashboard/extension | page | GET | public-prefix | NONE in handler |  | 2026-06-29 | 1 | 307 → /dashboard | legacy-307 | `src/app/dashboard/extension/page.tsx` |
| /dashboard/findings/[id]/fix | page | GET | public-prefix | NONE in handler |  | 2026-10-12 | 0 | 307 → /login | orphan | `src/app/dashboard/findings/[id]/fix/page.tsx` |
| /dashboard/findings/[id] | page | GET | public-prefix | NONE in handler |  | 2026-11-09 | 11 | 307 → /login |  | `src/app/dashboard/findings/[id]/page.tsx` |
| /dashboard/findings | page | GET | public-prefix | getUser |  | 2026-11-09 | 11 | 307 → /login |  | `src/app/dashboard/findings/page.tsx` |
| /dashboard/images | page | GET | public-prefix | NONE in handler |  | 2026-07-16 | 1 | 307 → /dashboard | legacy-307 | `src/app/dashboard/images/page.tsx` |
| /dashboard/improve | page | GET | public-prefix | NONE in handler |  | 2026-08-06 | 3 | 307 → /dashboard | legacy-307 | `src/app/dashboard/improve/page.tsx` |
| /dashboard/install | page | GET | public-prefix | NONE in handler |  | 2026-11-04 | 4 | 307 → /login |  | `src/app/dashboard/install/page.tsx` |
| /dashboard/intelligence | page | GET | public-prefix | NONE in handler |  | 2026-07-20 | 2 | 307 → /dashboard | legacy-307 | `src/app/dashboard/intelligence/page.tsx` |
| /dashboard/keywords | page | GET | public-prefix | NONE in handler |  | 2026-08-17 | 5 | 307 → /dashboard | legacy-307 | `src/app/dashboard/keywords/page.tsx` |
| /dashboard/links | page | GET | public-prefix | getUser |  | 2026-11-11 | 3 | 307 → /login |  | `src/app/dashboard/links/page.tsx` |
| /dashboard/nlp | page | GET | public-prefix | NONE in handler |  | 2026-08-15 | 2 | 307 → /dashboard | legacy-307 | `src/app/dashboard/nlp/page.tsx` |
| /dashboard/optimise | page | GET | public-prefix | NONE in handler |  | 2026-08-03 | 3 | 307 → /dashboard | legacy-307 | `src/app/dashboard/optimise/page.tsx` |
| /dashboard | page | GET | public-listed | NONE in handler |  | 2026-10-19 | 52 | 307 → /login | legacy-307 | `src/app/dashboard/page.tsx` |
| /dashboard/performance | page | GET | public-prefix | NONE in handler |  | 2026-07-20 | 1 | 307 → /dashboard | legacy-307 | `src/app/dashboard/performance/page.tsx` |
| /dashboard/ranking-agent | page | GET | public-prefix | NONE in handler |  | 2026-07-13 | 1 | 307 → /dashboard | legacy-307 | `src/app/dashboard/ranking-agent/page.tsx` |
| /dashboard/rankings | page | GET | public-prefix | getUser |  | 2026-09-28 | 2 | 307 → /dashboard | legacy-307 | `src/app/dashboard/rankings/page.tsx` |
| /dashboard/receipts/[id] | page | GET | public-prefix | NONE in handler |  | 2026-11-04 | 3 | 307 → /login |  | `src/app/dashboard/receipts/[id]/page.tsx` |
| /dashboard/receipts | page | GET | public-prefix | NONE in handler |  | 2026-11-09 | 3 | 307 → /login |  | `src/app/dashboard/receipts/page.tsx` |
| /dashboard/reports | page | GET | public-prefix | getUser |  | 2026-11-09 | 2 | 307 → /login |  | `src/app/dashboard/reports/page.tsx` |
| /dashboard/research | page | GET | public-prefix | NONE in handler |  | 2026-07-20 | 1 | 307 → /dashboard | legacy-307 | `src/app/dashboard/research/page.tsx` |
| /dashboard/settings | page | GET | public-prefix | getUser |  | 2026-11-04 | 9 | 307 → /login |  | `src/app/dashboard/settings/page.tsx` |
| /dashboard/site-audit | page | GET | public-prefix | NONE in handler |  | 2026-09-22 | 3 | 307 → /dashboard | legacy-307 | `src/app/dashboard/site-audit/page.tsx` |
| /dashboard/site-audit/repair-order | page | GET | public-prefix | getUser |  | 2026-09-01 | 2 | 307 → /dashboard | legacy-307 | `src/app/dashboard/site-audit/repair-order/page.tsx` |
| /dashboard/sitemap | page | GET | public-prefix | NONE in handler |  | 2026-09-01 | 3 | 307 → /dashboard | legacy-307 | `src/app/dashboard/sitemap/page.tsx` |
| /dashboard/topical-map | page | GET | public-prefix | NONE in handler |  | 2026-08-17 | 3 | 307 → /dashboard | legacy-307 | `src/app/dashboard/topical-map/page.tsx` |
| /dashboard/write | page | GET | public-prefix | NONE in handler |  | 2026-08-27 | 4 | 307 → /dashboard | legacy-307 | `src/app/dashboard/write/page.tsx` |
| /forgot-password | page | GET | public-listed | turnstile |  | 2026-10-19 | 5 | 200 |  | `src/app/forgot-password/page.tsx` |
| /login | page | GET | public-listed | turnstile |  | 2026-11-04 | 19 | 200 |  | `src/app/login/page.tsx` |
| /pricing | page | GET | public-listed | NONE in handler |  | 2026-11-23 | 5 | 200 |  | `src/app/pricing/page.tsx` |
| /privacy | page | GET | public-listed | NONE in handler |  | 2026-10-06 | 9 | 200 |  | `src/app/privacy/page.tsx` |
| /receipt/[token] | page | GET | passes-through (no middleware gate) | NONE in handler |  | 2026-10-15 | 1 | 200 |  | `src/app/receipt/[token]/page.tsx` |
| /report/[token] | page | GET | passes-through (no middleware gate) | NONE in handler |  | 2026-09-29 | 1 | 200 |  | `src/app/report/[token]/page.tsx` |
| /reset-password | page | GET | public-listed | NONE in handler |  | 2026-10-19 | 5 | 200 |  | `src/app/reset-password/page.tsx` |
| /signup | page | GET | public-listed | turnstile |  | 2026-11-04 | 7 | 200 |  | `src/app/signup/page.tsx` |
| /terms | page | GET | public-listed | NONE in handler |  | 2026-10-06 | 3 | 200 |  | `src/app/terms/page.tsx` |
| /tools/index-diagnosis | page | GET | public-prefix | NONE in handler |  | 2026-10-15 | 4 | 200 |  | `src/app/tools/index-diagnosis/page.tsx` |
<!-- /GEN:ROUTES -->

---

## 5. Feature reality matrix (B)

"Last real activity" needs DB queries → UNTESTED for every row ([ev:PRE-08]).

| Feature | Code location | In UI? (where) | Live result | Evidence |
|---|---|---|---|---|
| Crawler + detectors + rollup | `src/app/api/fix-strategies/findings/crawl/route.ts`, `findings-ui/crawl/*` | yes (nav "Audit" `/dashboard/findings`) | UNTESTED (auth). Code: 56 topics / 57 kinds, 3 buckets | [ev:B-01] [ev:C-01] |
| Fix Agent (commit → PR → preview → prod verify → recrawl → outcome) | `findings-ui/fix-run/*`, `fix-flow/*`, `src/app/api/fix-strategies/findings/[id]/fix/route.ts` | yes (`/dashboard/findings/[id]/fix`) | UNTESTED (auth). Code: GitHub only | [ev:B-01] [ev:E-15] |
| 67 dossiers | `docs/fix-strategies/` | n/a | Code: **74** dossier files + 47 supporting = 121 | [ev:C-01] |
| GitHub App "seoranko-fix" | `src/lib/github-app/*`, `/api/github/app/*` | yes (Sites) | `/api/github/app/status` 200 unauth | [ev:A-02] |
| WordPress / Shopify / Webflow / Script-tag connectors | `src/lib/site-adapters/*`, `publisher-adapters/*` (unused) | Sites → Connect modal | **FAIL**: connect + detect APIs 410 | [ev:E-08] [ev:E-09] [ev:E-15] |
| CMS detection | `site-adapters/detect-cms.ts` (no live caller), `/api/detect-platform`, `site-type-detector.ts` | Sites (via the 410 route), Install (via detect-platform) | Sites: FAIL (410). Install: UNTESTED (auth) | [ev:E-16] [ev:E-10] |
| Index Diagnosis, public no-signup | `src/app/tools/index-diagnosis/page.tsx`, `/api/public/index-diagnosis` | yes (marketing nav "Free index check", homepage box) | **PASS** (runs; see issue #10 on content) | [ev:L6-00] [ev:L6-01] |
| GSC OAuth + URL Inspection diff | `/api/gsc/connect`, `/api/gsc/callback`, `/api/gsc/inspections`, `/api/gsc/googles-view` | yes (nav "Google status") | UNTESTED (auth). Data routes unauthenticated (issue #1) | [ev:D-20] [ev:B-01] |
| Causal Experiment Engine | `/api/experiments/{create,analyze,status}`, `src/lib/intervention/*` | under "Google status" | UNTESTED (auth) | [ev:B-01] |
| Receipts (private + public share) | `/dashboard/receipts`, `/receipt/[token]`, `/api/public/receipt/[token]` | yes (nav) | public page 200 for bogus token | [ev:A-02] |
| Link map | `/dashboard/links`, `/api/internal-link-map/*`, `/api/audit/[auditId]/links/*` | yes (nav) | UNTESTED (auth) | [ev:B-01] |
| Reports (weekly GSC) | `/dashboard/reports`, `/api/reports/weekly` | yes (nav) | UNTESTED (auth) | [ev:B-01] |
| Diagnostics | `/dashboard/audit` | yes (nav) | UNTESTED (auth) | [ev:B-01] |
| Install (script tag) | `/dashboard/install`, `/api/universal-tag/*`, `public/seoranko.js` (knip: unused) | yes (nav) | UNTESTED (auth) | [ev:B-01] [ev:I-04] |
| Billing (Stripe) | `/api/billing/{checkout,portal,subscription}`, `/api/webhooks/stripe` | yes (nav) | webhook signature check PASS on www; checkout UNTESTED | [ev:G-02] [ev:G-03] |
| Weekly recrawl, fix e2e, digests (crons) | `vercel.json` crons (7) | n/a | 401 without secret (by design) | [ev:A-02] [ev:F-01] |
| Run heartbeat (pg_cron every minute) | `supabase/migrations/20261012140000_run_heartbeat_pg_cron.sql`, `/api/internal/heartbeat` | n/a | UNTESTED (DB) | [ev:F-01] |
| AI visibility, GEO audit, copilot | `/api/copilot/*`, `/api/geo-audit` | no nav entry (legacy pages 307) | `geo_audits` table missing live | [ev:D-02] [ev:A-02] |
| Article writing, keywords, rank tracking, images, humanize (removed products) | 49 × 410 routes, 26 legacy pages, 87 lib files | no (307 to /dashboard) | 410 live | [ev:A-02] [ev:I-06] |
| Chrome extension | `chrome-extension/` (last commit 2026-06-29) | `/dashboard/extension` 307 | not tested | [ev:B-01] [ev:I-04] |

---

## 6. Detectors ↔ dossiers ↔ fixers (C)

Method: finding codes were extracted from the crawler's emission calls (`takeBuckets('<topic>', '<kind>', …)` and topic/kind literals in `findings-ui/crawl/run-detectors.ts` and `post-crawl.ts`), not from docs. Severity is assigned per finding at runtime from the detector result (`item.severity`), so it is not a static attribute of a code. Bucket is derived at runtime from the verdict string (`buckets.ts`). Fixers come from the `REGISTRY` in `findings-ui/fix-run/apply-registry.ts`.

- **Fix runs recorded in the DB:** UNTESTED (no DB access).
- **"11 fixes verified on autodun.com":** cannot be confirmed or refuted from the DB. The public site claims **14** and lists **6** ([ev:H-11] [ev:H-20]).

<!-- GEN:DETECTORS -->
Counts [ev:C-01]: topics emitted by crawler **56** (distinct kinds 57); dossiers **74**; supporting docs 47; files in docs/fix-strategies **121**; fixer registry entries 19 over 14 topic ids (incl. non-detector ids `titlemeta`, `fixture`, `related`).

| finding (topic) | kind(s) emitted | emitted by detector? | dossier | dossier verdict | fixer implemented? | platforms | ever applied live | ever verified live | orphan flags |
|---|---|---|---|---|---|---|---|---|---|
| 1 | internal-links/broken | yes | broken-internal-link__target_returns_4xx | auto-fixable | yes: auto-fixable | GitHub only | UNTESTED (DB) | UNTESTED (DB) |  |
| 2 | — | no | soft-404__200_no_real_content | — | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 2b | indexability/potential-soft-404 | yes | soft-404__200_no_real_content | — | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 3 | availability/5xx | yes | status__5xx_responses | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 4 | redirect/chain | yes | redirect__chains | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 5 | redirect/loop | yes | redirect__loops_and_self_redirects | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 6 | redirect/temporary-where-permanent | yes | redirect__302_where_301_correct | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 7 | redirect/target-not-200 | yes | redirect__target_not_200 | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 8 | duplicate-url/trailing-slash, duplicate-url/index-html | yes | duplicate-url__trailing_slash | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 9 | duplicate-url/http-https | yes | duplicate-url__http_vs_https | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 10 | duplicate-url/www-non-www | yes | duplicate-url__www_vs_non_www | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 11 | duplicate-url/path-case | yes | duplicate-url__uppercase_vs_lowercase | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 12 | duplicate-url/query-params | yes | duplicate-url__query_parameter_variants | — | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 13 | canonical/tag-absent | yes | canonical__tag_absent | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 14 | canonical/target-not-200 | yes | canonical__points_to_non_200 | auto-fixable | yes: auto-self-canonical, auto-strip-spa-shell-canonical | GitHub only | UNTESTED (DB) | UNTESTED (DB) |  |
| 15 | canonical/points-to-noindexed | yes | canonical__points_to_noindexed | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 16 | canonical/html-header-disagree | yes | canonical__html_and_http_link_disagree | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 17 | canonical/multiple-tags | yes | canonical__multiple_tags | auto-fixable | yes: auto-collapse-redundant, auto-remove-body-misplaced | GitHub only | UNTESTED (DB) | UNTESTED (DB) |  |
| 18 | — | no | canonical__cross_domain_unrelated | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 19 | indexability/noindex-should-index | yes | indexability__noindex_on_should_be_indexed | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 20 | indexability/meta-header-disagree | yes | indexability__meta_robots_x_robots_disagree | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 21 | robots/blocked-render-resources | yes | robots__blocking_css_js | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 22 | robots/invalid-or-unreachable | yes | robots__syntax_invalid_or_unreachable | auto-fixable | yes: auto-remove-crawl-delay | GitHub only | UNTESTED (DB) | UNTESTED (DB) |  |
| 23 | — | no | indexability__nofollow_on_internal_links | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 24 | sitemap/missing-or-unreachable | yes | sitemap__missing_or_unreachable | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 25 | sitemap/xml-invalid | yes | sitemap__xml_invalid | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 26 | sitemap/not-indexable | yes | sitemap__urls_return_4xx | auto-fixable | yes: auto-remove-confirmed-4xx, auto-remove-repo-noindex, auto-remove-injected-noindex, auto-replace-single-hop-redirect | GitHub only | UNTESTED (DB) | UNTESTED (DB) |  |
| 27 | sitemap/indexable-urls-absent | yes | sitemap__indexable_urls_absent | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 28 | sitemap/not-referenced-in-robots | yes | sitemap__not_referenced_in_robots | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 29 | head/tags-outside-head | yes | head__tags_outside_head | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 30 | head/missing-or-malformed-title | yes | head__missing_or_malformed_title | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 31 | head/missing-meta-description | yes | head__missing_meta_description | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 32 | content/client-rendered-shell | yes | head__missing_og_twitter | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer registry≠dossier |
| 33 | head/duplicate-titles-descriptions | yes | head__duplicate_titles_descriptions | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 34 | head/missing-or-wrong-lang | yes | head__missing_or_wrong_lang | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 35 | structured-data/required-properties-absent | yes | structured-data__required_properties_absent | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 36 | structured-data/urls-dont-resolve | yes | structured-data__urls_dont_resolve | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 37 | structured-data/invalid-or-mismatched-type | yes | structured-data__invalid_or_mismatched_type | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 38 | structured-data/contradicts-visible-page | yes | structured-data__contradicts_visible_page | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 39 | structured-data/deprecated-types | yes | structured-data__deprecated_types | informational | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 40 | structured-data/missing-article | yes | remove-dead-anchors | TBD — candidate auto-fixable | yes: auto-add-article-json-ld | GitHub only | UNTESTED (DB) | UNTESTED (DB) | registry≠dossier |
| 41 | structured-data/missing-faq | yes | internal-links__remove_vs_301_vs_recreate | — | yes: auto-add-faq-json-ld | GitHub only | UNTESTED (DB) | UNTESTED (DB) | registry≠dossier |
| 42 | internal-links/through-redirects | yes | internal-links__pointing_at_redirects | auto-fixable | yes: auto-rewrite | GitHub only | UNTESTED (DB) | UNTESTED (DB) |  |
| 43 | internal-links/orphan-pages | yes | internal-links__orphan_pages | detect-and-report | yes: auto-add-nav-link | GitHub only | UNTESTED (DB) | UNTESTED (DB) |  |
| 44 | — | no | internal-links__missing_destination_routes | TBD | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 45 | internal-links/crawl-depth | yes | internal-links__excessive_crawl_depth | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 46 | hreflang/missing-return-links | yes | hreflang__missing_return_links | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 47 | hreflang/invalid-language-region-codes | yes | hreflang__invalid_language_region_codes | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 48 | hreflang/alternate-target-not-indexable | yes | hreflang__non_200_or_noindexed | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | auto-fixable-dossier-no-fixer |
| 49 | performance/img-missing-dimensions | yes | performance__images_missing_width_height | auto-fixable | yes: auto-set-dimensions | GitHub only | UNTESTED (DB) | UNTESTED (DB) |  |
| 50 | — | no | performance__lazy_on_lcp_hero | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector auto-fixable-dossier-no-fixer |
| 51 | — | no | performance__lcp_image_not_preloaded | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector auto-fixable-dossier-no-fixer |
| 52 | — | no | performance__fonts_missing_font_display | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector auto-fixable-dossier-no-fixer |
| 53 | — | no | performance__missing_cache_control | auto-fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector auto-fixable-dossier-no-fixer |
| 54 | — | no | performance__missing_security_compression_headers | — | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 55 | gsc/google-chosen-canonical-mismatch | yes | gsc__google_chosen_canonical_mismatch | connection-required | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 56 | gsc/discovered-not-indexed | yes | gsc__discovered_not_indexed | connection-required | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 57 | gsc/crawled-not-indexed | yes | gsc__crawled_not_indexed | connection-required | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 58 | gsc/indexed-vs-crawl-mismatch | yes | gsc__indexed_vs_crawl_mismatch | connection-required | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 59 | gsc/impressions-no-internal-links | yes | gsc__impressions_no_internal_links | connection-required | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 60 | — | no | content__thin_content | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 61 | — | no | content__lcp_cls_inp_metrics | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 62 | — | no | content__render_blocking_scripts | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 63 | — | no | content__eeat_authorship | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 64 | — | no | content__search_intent_mismatch | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 65 | — | no | content__keyword_cannibalisation | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 66 | — | no | content__off_page_backlinks_citations | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 67 | — | no | plumbing__pre_hydration_crawl_false_findings | — | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 68 | — | no | plumbing__single_fetch_insufficiency_refetch | — | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 69 | — | no | plumbing__final_url_definition | **Satisfied by existing helpers.** Do not implement a parall | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 70 | — | no | plumbing__repo_to_url_site_model | — | no | — | UNTESTED (DB) | UNTESTED (DB) | dossier-no-detector |
| 71 | pagination/series-misconfigured | yes | pagination__series_misconfigured | not_mechanically_fixable | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 72 | privacy/consent | yes | privacy-consent | human-review | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 73 | crawlability/zero-raw-crawlable-anchors | yes | crawlability__zero_raw_crawlable_anchors | zero-raw-crawlable-anchors | no | — | UNTESTED (DB) | UNTESTED (DB) |  |
| 74 | internal-links/origin-prefixed-external-href | yes | internal-links__origin_prefixed_external_href | auto-unwrap-origin-prefix | yes: auto-unwrap-origin-prefix | GitHub only | UNTESTED (DB) | UNTESTED (DB) |  |
| related | internal-links/no-outbound-content-links | yes | — | — | yes: auto-add-related-articles | GitHub only | UNTESTED (DB) | UNTESTED (DB) | detector-no-dossier |
<!-- /GEN:DETECTORS -->

Orphans in every direction (from the table above):
- **Dossier with no detector:** topics 18, 23, 44, 50–54, 60–70.
- **Detector with no dossier:** `related` (`internal-links/no-outbound-content-links`).
- **Fixer with no detector:** `titlemeta`, `fixture`.
- **Dossier verdict "auto-fixable" with no fixer:** 9, 13, 24, 25, 28, 29, 30, 31, 32, 34, 35, 36, 37, 46, 47, 48, 50, 51, 52, 53.
- **Registry ≠ dossier:** 32, 40, 41.

<!-- GEN:DOSSIERS -->
All 121 files in docs/fix-strategies/ [ev:C-01]:

| file | kind | topic | status line | verdict |
|---|---|---|---|---|
| `broken-internal-link__target_returns_4xx.md` | dossier | 1 | READY FOR IMPLEMENTATION — depends on topic 70 (site model) and topic  | auto-fixable |
| `canonical__cross_domain_unrelated.md` | dossier | 18 | READY | human-review |
| `canonical__html_and_http_link_disagree.md` | dossier | 16 | READY | human-review |
| `canonical__multiple_tags.md` | dossier | 17 | READY | auto-fixable |
| `canonical__points_to_noindexed.md` | dossier | 15 | READY | human-review |
| `canonical__points_to_non_200.md` | dossier | 14 | READY | auto-fixable |
| `canonical__tag_absent.md` | dossier | 13 | READY | auto-fixable |
| `content__eeat_authorship.md` | dossier | 63 | READY — documented refusal | not_mechanically_fixable |
| `content__keyword_cannibalisation.md` | dossier | 65 | READY — documented refusal, and the term itself is rejected | not_mechanically_fixable |
| `content__lcp_cls_inp_metrics.md` | dossier | 61 | READY — documented refusal | not_mechanically_fixable |
| `content__off_page_backlinks_citations.md` | dossier | 66 | READY — documented refusal | not_mechanically_fixable |
| `content__render_blocking_scripts.md` | dossier | 62 | READY with research gap — documented refusal; dedicated research pass  | not_mechanically_fixable |
| `content__search_intent_mismatch.md` | dossier | 64 | READY — documented refusal | not_mechanically_fixable |
| `content__thin_content.md` | dossier | 60 | READY — documented refusal | not_mechanically_fixable |
| `crawlability__zero_raw_crawlable_anchors.md` | dossier | 73 | READY — report-only | zero-raw-crawlable-anchors |
| `duplicate-url__http_vs_https.md` | dossier | 9 | READY | auto-fixable |
| `duplicate-url__query_parameter_variants.md` | dossier | 12 | READY — narrow scope |  |
| `duplicate-url__trailing_slash.md` | dossier | 8 | READY | human-review |
| `duplicate-url__uppercase_vs_lowercase.md` | dossier | 11 | READY | human-review |
| `duplicate-url__www_vs_non_www.md` | dossier | 10 | READY | human-review |
| `gsc__crawled_not_indexed.md` | dossier | 57 | READY — report-only, and deliberately uninformative | connection-required |
| `gsc__discovered_not_indexed.md` | dossier | 56 | READY — report-only | connection-required |
| `gsc__google_chosen_canonical_mismatch.md` | dossier | 55 | READY | connection-required |
| `gsc__impressions_no_internal_links.md` | dossier | 59 | READY | connection-required |
| `gsc__indexed_vs_crawl_mismatch.md` | dossier | 58 | READY | connection-required |
| `head__duplicate_titles_descriptions.md` | dossier | 33 | READY | not_mechanically_fixable |
| `head__missing_meta_description.md` | dossier | 31 | READY — low severity by design | auto-fixable |
| `head__missing_og_twitter.md` | dossier | 32 | READY — Open Graph researched; Twitter Card portion NOT RESEARCHED | auto-fixable |
| `head__missing_or_malformed_title.md` | dossier | 30 | READY | auto-fixable |
| `head__missing_or_wrong_lang.md` | dossier | 34 | READY — standards finding, no Search claim | auto-fixable |
| `head__tags_outside_head.md` | dossier | 29 | READY | auto-fixable |
| `hreflang__invalid_language_region_codes.md` | dossier | 47 | READY | auto-fixable |
| `hreflang__missing_return_links.md` | dossier | 46 | READY | auto-fixable |
| `hreflang__non_200_or_noindexed.md` | dossier | 48 | READY | auto-fixable |
| `indexability__meta_robots_x_robots_disagree.md` | dossier | 20 | READY | human-review |
| `indexability__nofollow_on_internal_links.md` | dossier | 23 | READY — verdict is a documented refusal | not_mechanically_fixable |
| `indexability__noindex_on_should_be_indexed.md` | dossier | 19 | READY — report-only | not_mechanically_fixable |
| `internal-links__excessive_crawl_depth.md` | dossier | 45 | READY — metric, not a defect | not_mechanically_fixable |
| `internal-links__missing_destination_routes.md` | dossier | 44 | NOT RESEARCHED — topic 44 (legal/policy scaffolding referenced by topi | TBD |
| `internal-links__origin_prefixed_external_href.md` | dossier | 74 | READY — auto-fixable | auto-unwrap-origin-prefix |
| `internal-links__orphan_pages.md` | dossier | 43 | READY | detect-and-report |
| `internal-links__pointing_at_redirects.md` | dossier | 42 | READY — implemented, see `TOPIC42_STAGE_REPORT.md` | auto-fixable |
| `internal-links__remove_vs_301_vs_recreate.md` | dossier | 41 | READY — implemented, see topic 1 |  |
| `pagination__series_misconfigured.md` | dossier | 71 | READY — report-only (no safe mechanical rewrite of series architecture | not_mechanically_fixable |
| `performance__fonts_missing_font_display.md` | dossier | 52 | READY | auto-fixable |
| `performance__images_missing_width_height.md` | dossier | 49 | READY — implemented, see `TOPIC49_STAGE_REPORT.md` | auto-fixable |
| `performance__lazy_on_lcp_hero.md` | dossier | 50 | READY — narrow provable slice only | auto-fixable |
| `performance__lcp_image_not_preloaded.md` | dossier | 51 | READY — mostly not mechanically fixable | auto-fixable |
| `performance__missing_cache_control.md` | dossier | 53 | READY — reframed by P24 | auto-fixable |
| `performance__missing_security_compression_headers.md` | dossier | 54 | **NOT RESEARCHED** |  |
| `plumbing__final_url_definition.md` | dossier | 69 | SATISFIED BY EXISTING HELPERS (no separate topic-69 module) | **Satisfied by existing helpers.** Do not implement a parall |
| `plumbing__pre_hydration_crawl_false_findings.md` | dossier | 67 | READY |  |
| `plumbing__repo_to_url_site_model.md` | dossier | 70 | READY — middleware open question closed against Autodun middleware |  |
| `plumbing__single_fetch_insufficiency_refetch.md` | dossier | 68 | READY — fallback interval values to be set as a product decision |  |
| `privacy-consent.md` | dossier | 72 | READY — human-review only (never auto-merge) | human-review |
| `redirect__302_where_301_correct.md` | dossier | 6 | READY | human-review |
| `redirect__chains.md` | dossier | 4 | READY | human-review |
| `redirect__loops_and_self_redirects.md` | dossier | 5 | READY | human-review |
| `redirect__target_not_200.md` | dossier | 7 | READY | human-review |
| `remove-dead-anchors.md` | dossier | 40 | IMPLEMENTED AND PROVEN LIVE | TBD — candidate auto-fixable |
| `robots__blocking_css_js.md` | dossier | 21 | READY — report-only | not_mechanically_fixable |
| `robots__syntax_invalid_or_unreachable.md` | dossier | 22 | READY | auto-fixable |
| `sitemap__indexable_urls_absent.md` | dossier | 27 | READY | human-review |
| `sitemap__missing_or_unreachable.md` | dossier | 24 | READY | auto-fixable |
| `sitemap__not_referenced_in_robots.md` | dossier | 28 | READY — informational | auto-fixable |
| `sitemap__urls_return_4xx.md` | dossier | 26 | READY | auto-fixable |
| `sitemap__xml_invalid.md` | dossier | 25 | READY | auto-fixable |
| `soft-404__200_no_real_content.md` | dossier | 2 | READY — 2a implementable, 2b report-only |  |
| `status__5xx_responses.md` | dossier | 3 | READY — report-only, no auto-fix | not_mechanically_fixable |
| `structured-data__contradicts_visible_page.md` | dossier | 38 | READY — mostly report-only | human-review |
| `structured-data__deprecated_types.md` | dossier | 39 | READY — informational, and deliberately so | informational |
| `structured-data__invalid_or_mismatched_type.md` | dossier | 37 | READY | auto-fixable |
| `structured-data__required_properties_absent.md` | dossier | 35 | READY | auto-fixable |
| `structured-data__urls_dont_resolve.md` | dossier | 36 | READY | auto-fixable |
| `AUDIT_FOUR_FIXES_2026-09-17.md` | supporting (report / shared facts / index) | — | — | — |
| `AUDIT_FOUR_FIXES_AUTODUN_ROLLUP.json` | supporting (report / shared facts / index) | — | — | — |
| `BACKLOG_LOCAL_URL_COMPARE.md` | supporting (report / shared facts / index) | — | — | — |
| `CHANGE_MONITORING_STAGE_1.md` | supporting (report / shared facts / index) | — | — | — |
| `CHANGE_MONITORING_STAGE_2.md` | supporting (report / shared facts / index) | — | — | — |
| `CHANGE_MONITORING_STAGE_3.md` | supporting (report / shared facts / index) | — | — | — |
| `CHANGE_MONITORING_STAGE_4.md` | supporting (report / shared facts / index) | — | — | — |
| `CONSOLIDATION_AUDIT_2026-09-17.md` | supporting (report / shared facts / index) | — | — | — |
| `CONSOLIDATION_AUDIT_AUTODUN_RUN.json` | supporting (report / shared facts / index) | — | — | — |
| `FINDINGS_UI_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `FIX_FLOW_E2E_AUTODUN_STATUS.md` | supporting (report / shared facts / index) | — | — | — |
| `FIX_SITE_REDIRECT_LOOP.md` | supporting (report / shared facts / index) | — | — | — |
| `FIX_VERIFY_OUTCOME_RECORD.md` | supporting (report / shared facts / index) | — | — | — |
| `ISSUE_LIVE_AUTODUN_SITEMAP_TEST.md` | supporting (report / shared facts / index) | — | — | — |
| `LAUNCH_READINESS_AUDIT.md` | supporting (report / shared facts / index) | — | — | — |
| `OWNER_COPY_VERDICT_LIST.md` | supporting (report / shared facts / index) | — | — | — |
| `README.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC1_STAGE_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC26_STAGE_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC42_STAGE_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC49_STAGE_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC67_STAGE1_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC_CANONICAL_13_17_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC_DETECT_REPORT_2B_3_15_38_43_45_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC_DUPLICATE_URL_8_12_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC_HEAD_29_34_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC_HREFLANG_46_48_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC_REDIRECT_4_7_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC_ROBOTS_19_22_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC_SITEMAP_24_28_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `TOPIC_STRUCTURED_DATA_35_39_REPORT.md` | supporting (report / shared facts / index) | — | — | — |
| `_canonical_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
| `_gsc_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
| `_head_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
| `_hreflang_iso_code_tables.md` | supporting (report / shared facts / index) | — | — | — |
| `_hreflang_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
| `_implementation-rules.md` | supporting (report / shared facts / index) | — | — | — |
| `_internal_links_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
| `_open-questions.md` | supporting (report / shared facts / index) | — | — | — |
| `_performance_adjacent_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
| `_robots_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
| `_sitemap_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
| `_sources.md` | supporting (report / shared facts / index) | — | — | — |
| `_structured_data_deprecation_table.md` | supporting (report / shared facts / index) | — | — | — |
| `_structured_data_requirement_table.md` | supporting (report / shared facts / index) | — | — | — |
| `_structured_data_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
| `_tier_c_shared_facts.md` | supporting (report / shared facts / index) | — | — | — |
<!-- /GEN:DOSSIERS -->

---

## 7. Database and RLS (D)

- Live catalog (pg_class / pg_policies / row counts / max(created_at) / triggers): **UNTESTED**. No `SUPABASE_DB_URL`, and the read-only gate was not run ([ev:PRE-08]). The acceptance check "tables in report == pg_tables count" is therefore UNTESTED. The table below lists every candidate table from migrations and code.
- **Anon exposure (live, public anon key only):**
  - 82 tables probed.
  - **2 return rows** (`rank_history`, `seo_fixes`: P0).
  - 47 are granted to anon but return 0 rows (RLS-filtered, or empty; can't tell which without DB).
  - 32 are denied (42501).
  - 1 is missing live (`geo_audits`, PGRST205) [ev:D-02].
- **Broken references** (code `.from()` on a table that doesn't exist live): `geo_audits` [ev:D-02].
- **Created in migrations but not referenced in code:** `cannibalization_results`, `fix_strategies_crawl_daily_starts`, `intervention_taxonomy`, `rank_ground_truth`, `ranko_diagnoses`, `seo_issue_relationship`, `serp_intent_cache`, `topical_maps`, `treatments` (static, [ev:D-01] [ev:D-04]).
- **Referenced in code but created outside migrations** (dashboard-created; existence confirmed via PostgREST): `ai_citation_tests`, `articles`, `audit_history`, `entity_cache`, `image_generation_logs`, `internal_link_registry`, `publications`, `ranking_agent_articles`, `scheduled_citation_tests`, `score_history`, `seo_fixes`, `seo_sites`, `site_audit_results`, `user_profiles`.
- **SECURITY DEFINER functions:** 5 in migrations, all with `SET search_path` (static, [ev:D-03]). Live catalog UNTESTED.
- **Schemas other than public used by code:** none found (`grep schema(` in src: 0 hits). `auth.users` is referenced as an FK and `vault.decrypted_secrets` by the heartbeat function.

<!-- GEN:TABLES -->
Candidate tables: **82** = union of tables created in supabase/ and tables referenced via `.from()` in src ([ev:D-01]). Live pg_tables count UNTESTED (no SUPABASE_DB_URL, [ev:PRE-08]).

| table | row count | RLS enabled (migrations, static) | RLS forced | policies in migrations | `.from()` refs in src | max(created_at) | anon PostgREST `select=*&limit=1` [ev:D-02] |
|---|---|---|---|---|---|---|---|
| ai_citation_tests | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 3 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| ai_visibility_prompts | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 6 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| ai_visibility_results | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 5 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| ai_visibility_runs | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 3 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| articles | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 15 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| audit_history | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 3 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| baseline_readiness_checks | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 4 | UNTESTED (DB) | no anon grant (42501) |
| brand_settings | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 3 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| cannibalization_results | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 0 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| causal_results | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 2 | UNTESTED (DB) | no anon grant (42501) |
| connected_sites | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 70 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| content_briefs | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 3 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| e2e_runs | UNTESTED (DB) | True | UNTESTED (DB) | 0 | 11 | UNTESTED (DB) | no anon grant (42501) |
| entity_cache | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 3 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| experiment_preregistrations | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 2 | UNTESTED (DB) | no anon grant (42501) |
| experiment_urls | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 1 | UNTESTED (DB) | no anon grant (42501) |
| experiments | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 3 | UNTESTED (DB) | no anon grant (42501) |
| fix_agent_attempts | UNTESTED (DB) | True | UNTESTED (DB) | 2 | 9 | UNTESTED (DB) | no anon grant (42501) |
| fix_failures | UNTESTED (DB) | True | UNTESTED (DB) | 0 | 6 | UNTESTED (DB) | no anon grant (42501) |
| fix_strategies_crawl_daily_starts | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 0 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| fix_strategies_crawl_link_edges | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 2 | UNTESTED (DB) | no anon grant (42501) |
| fix_strategies_crawl_runs | UNTESTED (DB) | True | UNTESTED (DB) | 2 | 9 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| fix_strategies_crawl_url_jobs | UNTESTED (DB) | True | UNTESTED (DB) | 2 | 9 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| fix_strategies_finding_evidence | UNTESTED (DB) | True | UNTESTED (DB) | 2 | 6 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| fix_strategies_finding_observations | UNTESTED (DB) | True | UNTESTED (DB) | 2 | 1 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| fix_strategies_findings | UNTESTED (DB) | True | UNTESTED (DB) | 3 | 19 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| fix_strategies_fix_flows | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 4 | UNTESTED (DB) | no anon grant (42501) |
| fix_strategies_page_render_evidence | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 1 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| fix_strategies_run_emits | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 3 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| fix_strategies_run_items | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 9 | UNTESTED (DB) | no anon grant (42501) |
| fix_strategies_runs | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 13 | UNTESTED (DB) | no anon grant (42501) |
| fix_strategies_url_observations | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 2 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| fix_type_status | UNTESTED (DB) | True | UNTESTED (DB) | 0 | 7 | UNTESTED (DB) | no anon grant (42501) |
| geo_audits | UNTESTED (DB) | False | UNTESTED (DB) | 0 | 1 | UNTESTED (DB) | table not found live |
| github_app_config | UNTESTED (DB) | True | UNTESTED (DB) | 0 | 4 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| github_installations | UNTESTED (DB) | True | UNTESTED (DB) | 0 | 9 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| gsc_accounts | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 8 | UNTESTED (DB) | no anon grant (42501) |
| gsc_connections | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 36 | UNTESTED (DB) | no anon grant (42501) |
| gsc_inspection_deferred | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 4 | UNTESTED (DB) | no anon grant (42501) |
| gsc_inspection_quota_usage | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 1 | UNTESTED (DB) | no anon grant (42501) |
| gsc_inspection_scheduler_cursor | UNTESTED (DB) | True | UNTESTED (DB) | 0 | 2 | UNTESTED (DB) | no anon grant (42501) |
| gsc_query_page_daily | UNTESTED (DB) | True | UNTESTED (DB) | 0 | 7 | UNTESTED (DB) | no anon grant (42501) |
| gsc_revision_checks | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 1 | UNTESTED (DB) | no anon grant (42501) |
| gsc_url_inspections | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 7 | UNTESTED (DB) | no anon grant (42501) |
| image_generation_logs | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 2 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| index_diagnosis_runs | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 10 | UNTESTED (DB) | no anon grant (42501) |
| internal_link_registry | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 10 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| intervention_events | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 7 | UNTESTED (DB) | no anon grant (42501) |
| intervention_taxonomy | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 0 | UNTESTED (DB) | no anon grant (42501) |
| link_edges | UNTESTED (DB) | True | UNTESTED (DB) | 3 | 2 | UNTESTED (DB) | no anon grant (42501) |
| link_findings | UNTESTED (DB) | True | UNTESTED (DB) | 3 | 10 | UNTESTED (DB) | no anon grant (42501) |
| link_graph_audits | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 8 | UNTESTED (DB) | no anon grant (42501) |
| link_targets | UNTESTED (DB) | True | UNTESTED (DB) | 3 | 3 | UNTESTED (DB) | no anon grant (42501) |
| page_treatments | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 2 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| pages | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 18 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| public_scans | UNTESTED (DB) | True | UNTESTED (DB) | 2 | 4 | UNTESTED (DB) | no anon grant (42501) |
| publications | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 17 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| quality_gate_history | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 2 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| rank_checks | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 1 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| rank_ground_truth | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 0 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| rank_history | UNTESTED (DB) | False | UNTESTED (DB) | 0 | 3 | UNTESTED (DB) | **ROWS RETURNED (P0)** |
| ranking_agent_articles | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 17 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| ranko_diagnoses | UNTESTED (DB) | False | UNTESTED (DB) | 0 | 0 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| scheduled_citation_tests | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 1 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| score_history | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 3 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| seo_fixes | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 9 | UNTESTED (DB) | **ROWS RETURNED (P0)** |
| seo_issue | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 6 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| seo_issue_relationship | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 0 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| seo_service_event | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 1 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| seo_sites | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 2 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| serp_intent_cache | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 0 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| site_audit_results | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 9 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| site_autofix_log | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 5 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| site_connections | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 8 | UNTESTED (DB) | no anon grant (42501) |
| site_csp_policies | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 7 | UNTESTED (DB) | no anon grant (42501) |
| subscriptions | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 8 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| temporal_claims | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 4 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| topical_maps | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 0 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| treatments | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 0 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| universal_tag_fixes | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 3 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
| url_metrics_daily | UNTESTED (DB) | True | UNTESTED (DB) | 1 | 10 | UNTESTED (DB) | no anon grant (42501) |
| user_profiles | UNTESTED (DB) | not created in migrations | UNTESTED (DB) | — | 4 | UNTESTED (DB) | granted to anon, 0 rows (RLS-filtered or empty) |
<!-- /GEN:TABLES -->

---

## 8. CMS detection and connectors (E)

### Detection implementations (all of them) [ev:E-16]
| # | Where | Signals checked | UA | Timeout | On non-200 | Live caller |
|---|---|---|---|---|---|---|
| 1 | `src/lib/site-adapters/detect-cms.ts` `detectCMS()` | Shopify: `x-shopify-stage`/`x-shopid` headers, `cdn.shopify.com`, `Shopify.theme`. Webflow: generator meta, `website-files.com`. WordPress: generator meta, `/wp-content/`, `/wp-json/`, `/wp-includes/` | `SEORANKO-Detector/1.0` | 15 s | ignores status, parses the body; throw → `unknown` | **none** (only re-exported from `site-adapters/index.ts`) |
| 2 | `src/app/api/detect-platform/route.ts` | `/wp-content/`, `/wp-includes/`, `wp-json`, generator WordPress; Shopify CDN; Wix; Squarespace; Webflow; `__NEXT_DATA__`/`/_next/`; Ghost | `Mozilla/5.0 (compatible; SEORANKO-Detect/1.0)` | 8 s | ignores status; throw → `html` ("HTML / Custom") | `/dashboard/install` |
| 3 | `src/lib/site-type-detector.ts` `detectSiteType()` | HTML-only ecommerce/site-type heuristics | n/a (given HTML) | n/a | n/a | `page-audit-engine.ts` |
| 4 | `src/components/ConnectSiteModal.tsx` | none of its own: POSTs `/api/ranko/detect-cms` and reads `data.platform` | browser | — | missing `platform` → `unknown` | Sites page (`SitesManager`), `RANKODiagnosisPanel` |

### Root cause: "No WordPress fingerprint found" on minsofurniture.co.uk
**Single root cause:** the Sites → Connect modal never runs a detector. It POSTs `/api/ranko/detect-cms`, which has been a **410 Gone stub since commit `0870edf` (2026-10-13, #208)**. The JSON has no `platform`, so the modal falls back to `unknown` and prints "No WordPress/Shopify/Webflow fingerprint found" (`ConnectSiteModal.tsx:158-176, 251-254`). That happens for **every** domain, whatever its platform.

Evidence:
- **Live, from Vercel:** GET `https://www.seoranko.com/api/ranko/detect-cms` → **410** `{"error":"Gone","code":"FEATURE_REMOVED"}` [ev:E-08]; same for `connect-site` [ev:E-09]. The route exports one `gone()` handler for GET/POST/PUT/PATCH/DELETE, so the modal's POST gets the same 410. POST itself was not sent: it is outside the allowed live non-GET calls.
- **Code:** [ev:E-16].
- The site *is* detectable. The homepage fetched with the detector's own UA returned 200 and contains every WordPress signal `detectCMS()` checks: `/wp-content/` ×141, `/wp-includes/` ×21, `/wp-json/` ×7, the `wp-json` Link header, and Rank Math markers. No generator meta, no SiteGround or captcha markers [ev:E-01] [ev:E-07]. Running the **real `detectCMS()` code** on that HTML (fetch mocked) returns `wordpress` [ev:E-13].
- **Live test 3** (detection through the signed-in UI on Vercel) is **UNTESTED**: no audit-user credentials.

Sandbox UA comparison, **labelled as a sandbox network artifact and not evidence about the target**, per your instruction:
- From this sandbox, browser-like UAs (Chrome, and detect-platform's `Mozilla/5.0 (compatible; …)`) got curl 92 "HTTP/2 PROTOCOL_ERROR" or curl 52 "Empty reply" from minsofurniture.co.uk [ev:E-02b] [ev:E-02c] [ev:E-05].
- The same Chrome UA through the same proxy got **200 from autodun.com** [ev:E-11].
- So the drop is specific to how minsofurniture.co.uk answers this sandbox's egress IP. Nothing here shows how it answers Vercel [ev:E-12].

### Connectors [ev:E-15]
| Connector | Write ops in code | Finding codes it can fix | Automated test | Ever applied live (DB) |
|---|---|---|---|---|
| GitHub (App + PR) | branch/commit/PR/merge via `fix-run/github-ops.ts`; `github-adapter.ts` PUT/DELETE | all 19 registry entries (topics 1, 14, 17, 22, 26, 40, 41, 42, 43, 49, 74 + `titlemeta`, `related`, `fixture`) | yes (`github-adapter.test.ts`, fix-run tests) | UNTESTED (DB) |
| WordPress | `injectSchema`, `appendContent`, `rewritePageHtml` via `wordpress-connector.updateContent` (gated) | none in the Fix Agent registry | none | UNTESTED (DB) |
| Shopify | PUT page/article (gated) | none in the registry | only the gate test | UNTESTED (DB) |
| Webflow | PATCH item + POST publish (gated) | none in the registry | only the gate test | UNTESTED (DB) |
| Script tag (universal tag) | `injectSchema` → `universal_tag_fixes` rows served by `/api/universal-tag/*` | none in the registry | only the gate test | UNTESTED (DB) |

No write path was called.

---

## 9. Crawl performance (F)

- Last 20 crawl runs from the DB: **UNTESTED** ([ev:PRE-08]).
- Where the time goes (code, [ev:F-01]):
  - Chunk = 5 URLs per tick (`constants.ts:13`).
  - Soft tick deadline 240 s under `maxDuration` 300 (`constants.ts:21`, `crawl/route.ts:21`).
  - Per-step hard timeout 30 s; probe fetch 8 s; 250 ms politeness gap per request (`constants.ts:55,58,61`).
  - Headless render (Chromium via `@sparticuz/chromium`): 5 s, retry 15 s, budget 12 s, **max 2 renders per tick** (`product-decisions.ts:198-226`).
  - Each URL also gets a confirming re-fetch (topic 68).
  - Post-crawl whole-site phases run across further ticks.
- **Resumption:**
  - (a) The browser tab loops POST `{action:'tick'}` (`findings/page.tsx:460-500`, guard 500 ticks). Closing the tab stops this.
  - (b) Supabase **pg_cron every minute** calls `/api/internal/heartbeat`, which advances each unfinished run by at most one tick (`heartbeat.ts:88`). The watchdog fails runs with no progress for 15 min.
  - The **Vercel Hobby once-a-day cron limit does not affect resumption**: none of the 7 `vercel.json` crons drive crawl ticks.
- Arithmetic from code: 2,000 URLs ÷ 5 per tick ≥ 400 ticks. Heartbeat-only, that is ≥ 400 min (≈ 6.7 h). With the tab open it's faster, but ticks are serial and renders are capped at 2 per tick. This is consistent with the reported 4–6 h.
- **Progress:**
  - The DB run row stores `urls_found`, `urls_discovered`, `urls_crawled`, `urls_failed`, `post_crawl_phase`, `pages_rendered`, `status`.
  - The Findings page shows "Status: Still working…", "Duration …" and "*N crawled · M found*", polling every 5 s (`findings/page.tsx:716-746`, `crawl-progress-ui.ts`).
  - There is **no percentage, ETA or post-crawl stage label** for customers.
  - So "no progress shown" is **partly refuted by code**. Live display is UNTESTED (auth).

---

## 10. Billing (G)

Code [ev:G-03]:
- **Checkout:** `POST /api/billing/checkout` (signed-in user via `auth.getUser()`), `mode: 'subscription'`, one line item.
- **Price IDs:** chosen by plan id → env var `STRIPE_STARTER_PRICE_ID` / `STRIPE_PRO_PRICE_ID` / `STRIPE_AGENCY_PRICE_ID`.
- **Webhook:**
  - `/api/webhooks/stripe` needs `STRIPE_WEBHOOK_SECRET` and a `stripe-signature` header, verified with `constructEvent` (400 on missing or invalid).
  - Handles `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_failed`.
  - **No event-ID idempotency store.** Writes are `subscriptions` upserts `onConflict: user_id`.
- **What a payment changes:** the `subscriptions` row (status, price, period) for the user.
- **Limit enforcement (server):**
  - `crawlPageQuotaForUser` in `/api/fix-strategies/findings/crawl`: free 25 pages, 5 starts per day.
  - Paid pages come from Stripe metadata `seoranko_crawl_pages` or `crawl_pages_per_run`, falling back to **100**.
  - `assertFixWriteEntitled` gates fixes behind an active subscription.
- **Client-side-only plan checks:** none found. Pricing-page page counts are display-only (`pagesPerCrawlDisplay`).

Live:
- Unsigned empty POST to the **apex** `https://seoranko.com/api/webhooks/stripe` → **308** to www; it never reached the handler [ev:G-01].
- The same POST to `https://www.seoranko.com/api/webhooks/stripe` → **400** `{"error":"Missing stripe-signature"}`, i.e. PASS [ev:G-02].
- Starter checkout via the app button: **UNTESTED** (needs AUDIT_USER). Stripe-page price: UNTESTED.
- Marketing prices (live): Free £0 (25 pages), Starter £29/mo (100), Pro £79/mo (500), Agency £149/mo (2000), GBP only [ev:H-10] [ev:H-21].

**Exact remaining gap to a verified paid checkout:**
1. A signed-in checkout start that redirects to `checkout.stripe.com` showing the Starter price.
2. A completed live payment.
3. A real signed webhook delivered to the URL Stripe has registered (apex vs www unknown).
4. The resulting `subscriptions` row.
5. A crawl confirming the paid page cap actually applied (which depends on Stripe metadata being set on each Price).

None of these were exercised.

---

## 11. Marketing site and public copy (H)

Public pages live (200): `/`, `/pricing`, `/about`, `/case-studies/autodun`, `/tools/index-diagnosis`, `/bot`, `/privacy`, `/terms`, `/login`, `/signup`, `/forgot-password`, `/reset-password`, plus token pages `/receipt/[token]`, `/report/[token]` [ev:A-02]. Screenshots: [ev:H-20] [ev:H-21] [ev:H-22] [ev:H-23] [ev:H-24] [ev:H-25].

Main claims, homepage [ev:H-11] [ev:H-20]:
- Title: "Find, fix and verify the technical problems blocking Google indexing".
- "Google can't index what's broken. We find it, fix it, and prove it's live."
- "Works with GitHub-connected sites · Audit-only for WordPress, Shopify & Wix".
- "14 production-verified fixes on autodun.com", with 6 rows shown (PRs #34, #36, #37, #38, #46, #47; 22–24 Sep 2026).
- Case study: "Search Console weekly impressions grew from 322 to 1,414; clicks are still very low."

Term hits in **live public text** (word-boundary match; the brand "SEORANKO" excluded) [ev:H-10]:
- rank / ranking / traffic / visibility / penalty / "page one": **0 hits**.
- guarantee: 1 (Terms: "SEO outcomes are not guaranteed").
- MINSO / Minso Ltd: Privacy ×3, Terms ×3 (operator identity).
- Autodun: homepage ×11, case study ×25, sitemap ×1.
- UK: case study ×5 ("a UK motoring site"), Privacy ×3 (UK GDPR / ICO).
- £ prices: home, pricing, signup. GBP-only pricing; no other currency shown.

Repo-wide (all files, public and not) [ev:I-05]:
- `'United Kingdom'` in 7 files.
- `'en-GB'` in 14 files (date formatting, mostly legacy components).
- `autodun` in 39 non-test source files.
- `£` in 28.
- `2826` (UK DataForSEO location) in 5.

Demo / sample report / free tool:
- No demo or sample report on any public page (no "demo"/"sample report" text) [ev:H-10].
- The no-signup Index Diagnosis is live and works [ev:L6-00].

Prices: marketing £29/£79/£149 matches `src/lib/stripe/plans.ts` display strings. The **Stripe checkout price is UNTESTED**, so marketing ↔ Stripe can't be confirmed.

Placeholders live: Privacy and Terms are marked "DRAFT — PENDING OWNER REVIEW", with "[PLACEHOLDER — owner to fill registered office address]" [ev:H-11].

---

## 12. Dead, duplicate and half-built (I)

- `npx tsc --noEmit`: **pass** (0 errors) [ev:I-01].
- `npm run lint`: **pass** (no warnings) [ev:I-02].
- `vitest run`:
  - 355 files: 345 pass, 4 fail, 6 skipped.
  - 2,109 tests: 2,099 pass, **3 fail**, 7 skipped.
  - The 3 failures make live network calls to hosts this sandbox blocks (registry tool subdomains, DNS for the public-domain validator, autodun live sitemap).
  - The 4th failing file is `scripts/check-supabase-no-store.test.mjs`: "No test suite found" (a node script that vitest picks up) [ev:I-03].
- Test side effect: `vitest run` modifies the tracked `docs/fix-strategies/FIX_VERIFY_OUTCOME_RECORD.md`; the audit reverted it [ev:I-08].
- knip [ev:I-04]: 75 unused files (including all of `src/lib/publisher-adapters/*`, `src/lib/dataforseo.ts`, `article-*`, 6 components, `public/seoranko.js`), 263 unused exports, 408 unused types; unused deps `@types/parse5`, `zod`. (knip also lists this audit's own scripts; ignore those.)
- TODO/FIXME/HACK: 5 in non-test source (`structured-article-schema.ts` 2, `src/app/api` 2, `article-master.ts` 1) [ev:I-05].
- Feature flags [ev:I-05]:
  - `LEGACY_CUSTOMER_WRITES_ENABLED` (10 refs) and `NEXT_PUBLIC_LEGACY_CUSTOMER_WRITES_ENABLED` (2) gate all CMS, tag and direct-push writes.
  - `STRUCTURED_ARTICLE_WRITING_ENABLED` gates removed article writing.
  - `CRAWL_RENDER_DISABLED` disables headless render.
- Leftovers [ev:I-06]: 49 × 410 routes; 26 legacy dashboard routes (307); 87 lib files for removed products; env vars `DATAFORSEO_*`, `REPLICATE_API_TOKEN`, `GEMINI_API_KEY`, `OPENAI_*`, `SERPAPI_KEY`, `UNSPLASH_ACCESS_KEY`, `PEXELS_API_KEY`, `ANTHROPIC_API_KEY` still read; deps `replicate`, `@google/genai`, `@anthropic-ai/sdk`, 8 × `retext-*`; tables `articles`, `ranking_agent_articles`, `publications`, `rank_history`, `ai_visibility_*`, `content_briefs`, `image_generation_logs`, etc. still referenced.
- Duplicates [ev:I-07]: 20 URL-normalisation functions; 3 CMS detectors; 8 Supabase client factories; 9 crawler/fetch entry files (`crawl-fetch.ts`, `fetch-page-content.ts`, `safe-crawl-fetch.ts`, `safe-secondary-fetch.ts`, `hop-recording-fetch.ts`, `findings-ui/crawl/fetch-page.ts`, …); 10 files with location/market maps (`markets.ts`, `rank-tracker.ts`, …).

**KEEP** (working and on-promise; evidence):
- Public Index Diagnosis tool, which runs live [ev:L6-00].
- Crawl orchestrator with lease, heartbeat and watchdog, tsc/test-clean [ev:F-01] [ev:I-03].
- Detector packages for the 56 emitted topics [ev:C-01].
- GitHub App PR fix path and its 19 registry fixers [ev:C-01] [ev:E-15].
- Customer write gate [ev:E-15].
- Stripe webhook signature check on www [ev:G-02].
- Dossier library (74) [ev:C-01].

**CUT** (dead, off-promise or duplicated; evidence):
- 49 × 410 API stubs and 26 legacy dashboard pages [ev:A-02] [ev:I-06].
- 87 removed-product lib files and their env vars and deps [ev:I-06].
- knip's 75 unused files, including `publisher-adapters/*` [ev:I-04].
- `detectCMS()`, which has no live caller [ev:E-16].
- Duplicate URL normalisers, Supabase factories and fetch helpers [ev:I-07].
- Tables created but unreferenced [ev:D-01].
- `seo_fixes` / `/api/fixes` legacy DOM-fix path [ev:D-02] [ev:E-14].

**REBUILD** (on-promise but broken; evidence):
- Sites → Connect / CMS detection, which calls 410 routes [ev:E-08] [ev:E-16].
- Non-GitHub fix delivery, gated off with no fixer [ev:E-15].
- `/api/gsc/*` data routes, which have no auth [ev:D-20].
- `rank_history` RLS exposure [ev:D-02].
- Crawl throughput, at ≤5 URLs and 2 renders per tick and 1 tick/min without a tab [ev:F-01].
- Findings bucket default (unknown → actionable) [ev:C-02].
- Topic registry ↔ dossier drift and the 20 auto-fixable dossiers with no fixer [ev:C-01].
- Paid-tier page caps that depend on Stripe metadata [ev:G-03].
- Marketing proof and legal drafts [ev:H-11].
- Outcome ledger written to a repo file from a serverless function [ev:I-08].

---

## 13. Untested items

| Item | Exact reason | What would unblock it |
|---|---|---|
| All DB facts: row counts, RLS enabled/forced, policies, max(created_at), triggers, SECURITY DEFINER in the live catalog, fix-run history, the "11 fixes verified" count, last 20 crawl runs, last real activity per feature, "ever applied/verified live" per finding | `SUPABASE_DB_URL` not set; read-only gate not run, so no DB connection was opened [ev:PRE-05] [ev:PRE-08] | Set `SUPABASE_DB_URL` (read-only role preferred) as a secret available to the session. Note the direct DB host speaks Postgres, not HTTPS; it must be reachable through the sandbox (pooler host + port) |
| "Tables in report == pg_tables count" acceptance | Same | Same; then re-run with `scripts/` |
| Live test 1: sign in, screenshot nav pages, count findings, console/network errors | `AUDIT_USER_EMAIL` / `AUDIT_USER_PASSWORD` not set. Login uses Cloudflare Turnstile and `challenges.cloudflare.com` is blocked in this sandbox [ev:L6-00] | Provide the credentials as secrets; allow `challenges.cloudflare.com` (or a Turnstile test key on a preview) |
| Live test 2: audit of autodun.com through the UI with 45-min polling | Same | Same |
| Live test 3: CMS detection for minsofurniture.co.uk through the signed-in UI (on Vercel) | Same. Root cause established from live 410 + code instead (§8) | Same |
| Live test 4: Fix Agent view for an autodun.com finding | Same | Same |
| Live test 5a: Starter checkout start, Stripe page price, close without paying | Same | Same; also allow `checkout.stripe.com` assets (already allowed) |
| Stripe Price metadata (`seoranko_crawl_pages` / `crawl_pages_per_run` = 100/500/2000) and the registered webhook URL (apex vs www) | Not readable from code or public HTTP; outside the listed audit methods | Read-only Stripe dashboard/API check by the owner |
| Authenticated GET of every route | No session | Credentials as above |
| How minsofurniture.co.uk responds to Vercel egress | The sandbox is not the detector's network [ev:E-12] | Live test 3 |
| 52 API routes not probed live | No GET handler, dynamic segment, or GET with side effects (`/api/debug/sentry-test`, `/api/gsc/title-meta/suggest`, `/api/gsc/content-gaps/suggest`) [ev:A-02] | Signed-in tests with real ids |
| `LEGACY_CUSTOMER_WRITES_ENABLED` value in production | Env values not read; only inferred from the `/api/fixes` response [ev:E-14] | Owner check of Vercel env |

### Guardrail and safety statement
- **Git:** only files under `docs/audit/` changed (`git diff --name-only origin/main...audit/state-2026-12`; see the PR).
- **HTTP to owned sites:** GET/HEAD only, ≥1 s apart, logged in [ev:request-log]. Counts are checked by `scripts/acceptance.sh`.
- **No Stripe payment** was started or completed; checkout was not opened at all.
- **No PR was opened** on `kamrangul87/autodun-ai`: 92 PR refs, highest #92, before and after [ev:PRE-07] [ev:Z-01].
- **No connector credentials** were entered; the connect modal was never opened.
- **No fix was triggered.**
- The only non-GET call to seoranko.com besides browser page loads was the unsigned empty webhook POST (apex + www) [ev:G-01] [ev:G-02]. The Index Diagnosis run is Live test 6 (its form POST) [ev:L6-00].
- **Note:** the merge of this PR triggers a production build, and `npm run build` runs `scripts/vercel-production-migrate.sh` (`supabase db push`). This PR adds no migrations, so the push should have nothing to apply.
