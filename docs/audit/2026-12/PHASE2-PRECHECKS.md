# Phase 2: pre-check results (fix flow reliability)

- Date: 2026-12-16 (UTC). Base: `main` @ `e3bcff6` (Phase 1 merge).
- DB: read-only `SELECT`s against Supabase `ddfboapzwclecbdjoqex`. No rows were changed.
- autodun-ai: read-only `git ls-remote` / `git fetch` of the public repo. The GitHub REST API for autodun-ai is not reachable from this session, so PR open/closed state, checks and deployments are **UNTESTED**. Merge state below comes from git ancestry against `main`.
- **Status: STOPPED before IMPLEMENTATION.** There are two independent reasons (see "Blockers").

## Blockers

1. **Credentials missing.** `OWNER_EMAIL`, `OWNER_PASSWORD`, `AUDIT_USER_EMAIL` and `AUDIT_USER_PASSWORD` are not set in this environment. `NEXT_PUBLIC_SUPABASE_URL` and the anon key are not set either. The prompt says to stop before IMPLEMENTATION in this case. Every signed-in check below is UNTESTED.
2. **The prompt's pipeline premise is contradicted by production data** (pre-check 2):
   - The pipeline the Fixes UI uses is `fix_strategies_runs` / `fix_strategies_run_items`, not `fix_strategies_fix_flows`.
   - That pipeline already runs commit → PR → preview verify → merge → production verify. It completes daily (latest run today, 06:02 → 06:20 UTC, 9/9 items `verified_live`).
   - It already has a Supabase pg_cron heartbeat every minute, reading its secret from Vault, with a 15-minute no-progress watchdog.
   - Building a new state machine, watchdog and pg_cron job on `fix_strategies_fix_flows` would duplicate the working pipeline and keep the wrong one. This needs a decision before any code is written.

## 1. Audit nav link (code + unauthenticated probe; signed-in check UNTESTED)

- The **Audit** nav item points to `/dashboard/findings` (`src/lib/dashboard-nav-items.ts`), **not** `/dashboard/audit`.
- `/dashboard/audit` is "Diagnostics". It is owner-only by design (`src/app/dashboard/audit/layout.tsx` → `requireAdminPageOr404`; middleware lines 57–60).
- Unauthenticated, live:
  - `/dashboard/findings` → 307 to `/login`
  - `/dashboard/receipts` → 307 to `/login`
  - `/dashboard/audit` → 404
  - `/dashboard/experiments` → 404
- Code says a normal user reaches their audit (`/dashboard/findings` has no admin gate), so item 0 would **not** apply. Confirming 200 as AUDIT_USER is UNTESTED (no credentials).

## 2. Fix pipelines (writers, entry points, reachability)

| Pipeline | Tables written | Started by (UI → API) | Advanced by | Reachable now? | Data |
|---|---|---|---|---|---|
| **A. Fix run** (`findings-ui/fix-run/*`) | `fix_strategies_runs`, `fix_strategies_run_items` | Audit page "Fix my site" → `POST /api/fix-strategies/runs`, then `POST /runs/[id]/tick`. Also `/api/cron/fix-agent-e2e` (Vercel, 06:00 daily) | Browser tick poll **plus** pg_cron `seoranko-run-heartbeat` (`* * * * *`) → `public.invoke_run_heartbeat()` → `POST /api/internal/heartbeat` (Vault secret `heartbeat_cron_secret`) → `runHeartbeat` → `tickFixRun`. 15-min watchdog (`run-heartbeat/heartbeat.ts`). `recoverStaleFixReceipts` | **Yes, and the Fixes nav (`/dashboard/receipts`) reads it** (`fix-receipt.ts` reads `fix_strategies_run_items`) | 69 runs (34 complete, 35 failed); items: 270 `verified_live`, 56 `preview_verified`, 126 `committed`, 35 `pending`, 8 `failed`, 10 `noop`. Latest run today. cron.job_run_details: 1,440/1,440 succeeded in the last 24 h |
| **B. Per-finding fix flow** (`findings-ui/fix-flow/*`) | `fix_strategies_fix_flows` | Finding page → `/dashboard/findings/[id]/fix` → `POST /api/fix-strategies/findings/[id]/fix` with `action: approve \| commit \| verify` | **Only those three button clicks.** No cron, heartbeat or webhook touches this table | Yes (finding detail → Fix) | 14 rows, all 10–11 Nov 2026 |
| **C. Legacy Copilot Fix Agent** (`src/lib/fix-agent.ts`) | `fix_agent_attempts`, `site_autofix_log` | `POST /api/copilot/fix-agent`: no UI caller; returns **403** unless `LEGACY_CUSTOMER_WRITES_ENABLED` | Nothing | No (gated off) | Attempts all 7–16 Sep 2026 |
| — | `fix_missions` | **No writer in `src/`** | — | No | 1 row (`planned`, 8 Oct) |

**The single pipeline the Fixes UI uses: A (`fix_strategies_runs`).** Pipeline B is a second, manual-step path that is still reachable from the finding page.

## 3. Stuck rows

### fix_strategies_fix_flows (14). All on site `50b305a3` (autodun.com), all `related/internal-links/related-articles`, all approved 2026-11-11 08:06 UTC

| finding | page | step | PR | why it stopped |
|---|---|---|---|---|
| c94184ac | /blog/mot-history-check-uk.html | approved | — | `commit` was never clicked; nothing else advances B |
| ac04c604 | /blog/uk-vehicle-data-tools.html | approved | — | same |
| 43f462f0 | /blog/ulez-checker-uk.html | approved | — | same |
| 772b09e7 | /blog/electric-car-charger-map-uk.html | approved | — | same |
| 15c62379 | /blog/mot-advisories-explained-uk.html | approved | — | same |
| 6b35f954 | /blog/ev-charging-on-uk-motorways.html | approved | — | same |
| 5deac155 | /blog/motorbike-mot-cost-uk-2026.html | approved | — | same |
| 6541541c | /blog/why-uk-councils-are-flying-blind… | approved | — | same |
| 141530c7 | /blog/ev-charging-reliability-uk.html | approved | — | same |
| 08a74078 | /blog/mot-changes-2026-dvsa-updates.html | approved | — | same |
| 75dbe1e2 | /blog/mot-retest-cost-uk-2026.html | approved | — | same |
| 09cecc10 | /blog/electric-car-mot-whats-checked-uk-2026.html | committed | autodun-ai #89 | `verify` was never clicked. PR #89 head `e35ae1d` is **not** in autodun-ai `main` (unmerged); there is no `refs/pull/89/merge`, so the PR is closed or unmergeable (exact state UNTESTED) |
| 2b0b5b55 | /blog/mot-cost-uk-2026.html | committed | autodun-ai #89 | same PR, same state |
| cd31ea90 | /privacy | committed | autodun-ai #89 | same PR, same state |

`error_detail` is null on all 14. `needs_human_attention` is false on all 14.

Related context: autodun-ai #86 and #87 ("add related reading links", 12 pages) **were merged on 10 Nov**. Live check today: the target links of the 5 single-target findings (`charger-map→mot-advisories`, `mot-changes→ulez`, `uk-vehicle-data→ulez`, `electric-car-mot→/about`, `mot-cost→/privacy`) are all present on the live pages. These findings are likely stale; the last crawl was 9 Nov.

### fix_agent_attempts, 3 non-terminal (pipeline C; nothing advances them)

| id | issue | status | evidence today |
|---|---|---|---|
| a80f02fc | rewrite-link-href (ai.autodun.com → /ai-assistant) | pending_merge | autodun-ai PR #33 head `da49d86` not in `main` (unmerged) |
| bbbe2065 | llms.txt | pending_deploy | commit `56e6494` "add llms.txt" is in `main`; `https://autodun.com/llms.txt` → 200 (320 bytes). Really deployed |
| d8d75765 | remove dead link to /privacy | verified | already terminal (`verified`). Live homepage still links `/privacy`; that page now exists (#72, 9 Nov) |

### For comparison: autodun.com fix runs on pipeline A

- **Merged and verified live:** #64 (merge `3a28ab5`) and #65 (merge `67e6d4a`), both on 27 Oct and both in autodun-ai `main`, each with one item `verified_live`.
- **Failed by the existing watchdog:** #60–#63 ("No progress for 15 minutes — failed by heartbeat watchdog").

The prompt's "0 merged" is true only of table B.

## 4. FIX_VERIFY_OUTCOME_RECORD.md / outcome-record.ts

- **Writers** (`appendOutcomeRecordLocal`, `node:fs` append):
  - `fix-run/tick.ts:1506` (pipeline A, production)
  - `fix-flow/auto-merge.ts:349` and `:397` (pipeline B)
  - Tests (with temp roots): `outcome-record.test.ts`, `auto-merge.test.ts`
- **Readers** (`readFileSync` of the repo file):
  - `findings-ui/share-report.ts:92`. **The public share report** (`/api/public/fix-report/[token]`) reads `fix_strategies_findings` plus this file for PR/commit/production-verify fields.
  - `crawl/regression-report.ts:42`
  - `src/lib/proof-examples.ts` (homepage/case-study proof)
- On Vercel the append cannot persist (read-only bundle), so production outcomes never reach the share report or proof. This confirms I-08.

## 5. The 13 "regressed" findings on autodun.com: classification

All 13 are informational structured-data findings: 9 × topic 39 (`FAQPage` deprecated) and 4 × topic 35 (`author.url` recommended-absent). **None was ever fixed** (`fixed_at` null on all).

| finding | topic | page | gap runs (page fetched 200, finding not emitted) | source changed between flanking runs? | class |
|---|---|---|---|---|---|
| 08825eaa | 39 | ev-charging-on-uk-motorways | 10-19 10:04 | no autodun-ai commit 10-14 11:20 → 10-22 | **flapping** |
| 6681d223 | 39 | ev-charging-reliability-uk | 10-19 10:04 | no | **flapping** |
| 9563fbf8 | 39 | mot-advisories-explained-uk | 10-19 10:04 | no | **flapping** |
| 10cfcdf1 | 39 | mot-changes-2026-dvsa-updates | 10-19 08:44, 09:08, 09:18, 10:04 | no | **flapping** |
| 7d4b440c | 39 | mot-cost-uk-2026 | 10-14 09:40 … 10-19 10:04 (8 runs) | the 10-14 runs follow commits #55/#56. The 10-19 gaps and the 10:57 reappearance have no commit | **flapping** |
| c21ae180 | 39 | mot-history-check-uk | 10-19 08:44, 09:08, 09:18 | no | **flapping** |
| 36bb3150 | 39 | ulez-checker-uk | 10-19 ×3, 11-09 08:45 | no (11-09 07:56 and 08:45 both fall between #70 07:20 and #71 08:54) | **flapping** |
| 725f6a9f | 39 | electric-car-mot-whats-checked-uk-2026 | 11-09 08:45 | no | **flapping** |
| c49632a7 | 39 | mot-retest-cost-uk-2026 | 11-09 08:45 | no | **flapping** |
| fc42596d | 35 | ev-charging-on-uk-motorways | 10-19 10:04 | no | **flapping** |
| 5728fe25 | 35 | mot-history-check-uk | 10-19 08:44, 09:08, 09:18 | no | **flapping** |
| 9f2e512b | 35 | uk-vehicle-data-tools | 10-19 08:44, 09:08, 09:18 | no | **flapping** |
| cd4304fd | 35 | ulez-checker-uk | 10-19 ×3, 11-09 08:45 | no | **flapping** |

**Shared cause (confirmed, fixed in Phase 2):** `listRunEmits`
(`crawl/supabase-store.ts`) reads a run's detector emits in 1,000-row pages
ordered by `created_at` only.

- One batch insert gives every row the same `created_at`. Run f0f217 has 2,120 emits but only 21 distinct timestamps, and one tie group of 1,876 rows spans both page boundaries (rows 1,000 and 2,000).
- Postgres may return tied rows in a different order for each `range()` request, so rows near a boundary were read twice and others were skipped.
- The topic-35/39 emits for the flapping pages **are present** in `fix_strategies_run_emits` for f0f217, inside that tie group, yet those findings were not observed in that run. A skipped emit means the finding is not upserted. The page was crawled (assessed), so the finding is resolved, and the next crawl re-observes it as "regressed".
- This also explains why a whole block of HTML-body topics went missing for a page in one run: those emits sit together in the batch.

**Fix:** add `ORDER BY id` as a tiebreaker so the order is total. Test: `crawl/run-emits-tie-order.test.ts`, with the stored fixture `crawl/__fixtures__/run-emits-tie-2026-11-09.json` (the real tie structure of f0f217). The test reproduces the skip with created_at-only ordering, and **fails** on the old query.

## 6. Live-run candidate on autodun.com

- Open/regressed **actionable** findings: `related/internal-links/related-articles` × 14 (auto_fixable, single source file each), `58/gsc/indexed-vs-crawl-mismatch` × 2 (not auto-fixable), `72/privacy/consent` × 1 (human review).
- **No candidate meets the prompt's rule** ("dossier verdict auto-fixable, single file"):
  - There is **no dossier** for topic `related` in `docs/fix-strategies/`.
  - The related findings appear already satisfied live (see §3). They were last crawled on 9 Nov, before #86/#87 merged.
- A fresh crawl as OWNER is needed before a candidate can be picked. That crawl is blocked by the missing credentials.

## 7. GitHub App webhook

- Handler: `src/app/api/webhooks/github/route.ts`. It verifies `X-Hub-Signature-256` (`src/lib/github-app/webhook.ts`) and handles **only** `installation` and `installation_repositories`.
- Every other event (`pull_request`, `deployment_status`, `check_suite`, …) is acknowledged with `{ ok: true, ignored: <event> }` and does nothing.
- Fix progress today comes from polling (browser tick, pg_cron heartbeat, `recoverStaleFixReceipts`), not webhooks.
- Which events the App is **subscribed** to is UNTESTED. Reading `GET /app` needs the App's JWT/private key, which is not in this environment.
