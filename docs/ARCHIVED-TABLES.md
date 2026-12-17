# Archived tables (Phase 1)

Tables that only the features cut in Phase 1 used. **Nothing was dropped and no
data was deleted.** This list is the input for a later drop migration.

- Source: read-only SQL against production (`ddfboapzwclecbdjoqex`), 2026-12-16.
- "Last write" is `max()` of the timestamp column(s) named; `—` means the table is empty.
- "Code refs after Phase 1" was checked with `grep -rlw <table> src scripts`
  (excluding tests) on the `phase1/cut-to-core` branch: **0** for every row below.
- `agent_logs` and `tracked_articles` also had their public `FOR ALL USING (true)`
  policy dropped in `20261215120000_phase1_lock_remaining_public_tables.sql`
  (service role only now).

| Table | Rows | Last write (UTC) | Timestamp column | Cut feature that used it |
|---|---:|---|---|---|
| `agent_logs` | 8 | 2026-06-17 06:37 | created_at | Rank tracking / Ranking Agent |
| `ai_citation_tests` | 0 | — | tested_at | AI visibility and citation tests |
| `ai_visibility_prompts` | 32 | 2026-11-09 08:56 | created_at | AI visibility and citation tests |
| `ai_visibility_results` | 657 | 2026-12-14 08:02 | checked_at | AI visibility and citation tests (written by the removed weekly-jobs cron) |
| `ai_visibility_runs` | 42 | 2026-12-14 08:01 | started_at | AI visibility and citation tests (written by the removed weekly-jobs cron) |
| `articles` | 22 | 2026-08-24 08:59 | created_at / updated_at | Article writing |
| `brand_settings` | 0 | — | created_at / updated_at | Article writing (brand logo for article schema) |
| `cannibalization_results` | 1 | 2026-08-17 08:04 | checked_at | Cannibalisation |
| `content_briefs` | 7 | 2026-09-01 09:37 | created_at | Content briefs |
| `entity_cache` | 0 | — | checked_at | Keyword research (entity checker) |
| `image_generation_logs` | 323 | 2026-08-27 08:15 | created_at | Image generation |
| `internal_link_registry` | 4 | 2026-07-15 07:15 | created_at | Internal-link registry for articles |
| `pages` | 50 | 2026-08-27 08:54 | created_at / updated_at | Article writing (publish pipeline shadow record) |
| `publications` | 0 | — | created_at / updated_at | Article writing (hosted publish / brand blog) |
| `quality_gate_history` | 422 | 2026-08-27 08:16 | created_at | Article Quality Gate |
| `rank_checks` | 2 | 2026-08-17 07:29 | checked_at | Rank tracking |
| `rank_ground_truth` | 0 | — | observed_at | Rank tracking |
| `rank_history` | 110 | 2026-12-14 08:00 | created_at / checked_at | Rank tracking (written by the removed weekly-jobs cron) |
| `ranking_agent_articles` | 5 | 2026-08-17 07:40 | created_at / updated_at | Rank tracking / Ranking Agent |
| `ranko_change_outcomes` | 0 | — | created_at | RANKO |
| `ranko_diagnoses` | 42 | 2026-08-31 07:23 | diagnosed_at | RANKO |
| `ranko_winnability_cache` | 17 | 2026-09-01 11:21 | checked_at | RANKO / keyword research (winnability) |
| `saved_keywords` | 0 | — | created_at | Keyword research |
| `scheduled_citation_tests` | 17 | 2026-08-27 10:38 | created_at / run_at | AI visibility and citation tests |
| `score_history` | 49 | 2026-08-20 10:38 | recorded_at | Article writing (score drift tracker) |
| `serp_intent_cache` | 0 | — | analysed_at | Keyword research (SERP intent) |
| `temporal_claims` | 0 | — | detected_at | Article writing (temporal-claims freshness) |
| `topical_maps` | 1 | 2026-08-18 10:52 | created_at / generated_at | Topical map |
| `tracked_articles` | 4 | 2026-06-17 06:35 | created_at / updated_at | Rank tracking |
| `universal_tag_fixes` | 0 | — | created_at | Script-tag connector (Universal Tag) |

## Not archivable yet

`seo_fixes` belongs to the cut script-tag connector, but
`src/lib/supabase/fixes-db.ts` still reads and writes it, and that module is
imported by the legacy write route `/api/site-audit/fix` (the WordPress /
Shopify / Webflow write path, kept in code and disabled behind
`LEGACY_CUSTOMER_WRITES_ENABLED`). Archive it once that route is rebuilt in
Phase 5. Its public policies were already dropped in Phase 0.

## Unreferenced, not part of a cut feature

No code references these either, but they do not belong to a feature cut in
Phase 1, so they are out of scope here: `fix_mission_items`, `fix_missions`,
`seo_issue_relationship`.

# Archived tables (Phase 2: one fix pipeline)

Phase 2 kept one fix pipeline: `fix_strategies_runs` / `fix_strategies_run_items`
(commit → PR → preview verify → merge → production verify → recrawl), with
outcomes in `fix_outcomes`. The tables below belonged to the retired
pipelines. **Nothing was dropped and no rows were deleted**; the 14 stuck
`fix_strategies_fix_flows` rows and 3 non-terminal `fix_agent_attempts` rows
were moved to terminal states with reasons (see the Phase 2 PR).

| Table | Rows | Last write (UTC) | Retired pipeline | Code refs after Phase 2 |
|---|---:|---|---|---|
| `fix_strategies_fix_flows` | 14 | 2026-11-11 08:06 | Per-finding approve/commit/verify flow (`/dashboard/findings/[id]/fix`, `POST /api/fix-strategies/findings/[id]/fix`) — route, page and `fix-flow/orchestrate`/`persist` removed | 0 writers, 0 readers |
| `fix_agent_attempts` | 86 | 2026-09-16 10:24 | Legacy Copilot Fix Agent (`/api/copilot/fix-agent*`, `src/lib/fix-agent.ts`) — routes and lib removed | 0 writers; health route removed; onboarding checklist now reads `fix_outcomes` |
| `site_autofix_log` | 15 | 2026-09-09 07:23 | Legacy Copilot Fix Agent (mirror log) | 0 writers; still read by `src/lib/treatment-log.ts` (washout check over historical rows) |
| `fix_missions` | 1 | 2026-10-08 06:28 | No writer in code since before Phase 1 (also listed above) | 0 |
