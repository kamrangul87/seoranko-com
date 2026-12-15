-- Phase 0: close public (anon-key) access to rank_history and seo_fixes.
--
-- Verified against production on 2026-12-15 (pg_policies):
--   rank_history  "Public read rank_history"   FOR ALL TO public USING (true)
--   seo_fixes     anon_insert_fixes            INSERT TO public WITH CHECK (true)
--   seo_fixes     anon_update_fixes            UPDATE TO public USING (true)
--   seo_fixes     anon_delete_fixes            DELETE TO public USING (true)
--   seo_fixes     public_read_enabled_fixes    SELECT TO public USING (enabled = true)
-- With the public anon key anyone could read, insert, update and delete rows.
--
-- RLS is already enabled on both tables. This migration only changes policies:
-- no table, column, grant or row is dropped. FORCE ROW LEVEL SECURITY is not
-- needed (service_role bypasses RLS; the table owner is not used by the app).
-- Idempotent: every DROP is IF EXISTS and the one CREATE is guarded.

-- ── rank_history ────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Public read rank_history" ON public.rank_history;

-- Browser code reads rank_history with the signed-in user's session
-- (src/components/RankingAgentDashboard.tsx embeds rank_history from
-- ranking_agent_articles). Allow that user to read only their own rows.
-- All writes stay service-role only (cron/weekly-jobs).
DROP POLICY IF EXISTS rank_history_owner_select ON public.rank_history;
CREATE POLICY rank_history_owner_select ON public.rank_history
  FOR SELECT TO authenticated
  USING (user_id = (select auth.uid()));

-- ── seo_fixes ───────────────────────────────────────────────────────────────
-- The script-tag connector is being cut. No public access at all:
-- with RLS on and zero policies the table is service-role only.
DROP POLICY IF EXISTS anon_insert_fixes ON public.seo_fixes;
DROP POLICY IF EXISTS anon_update_fixes ON public.seo_fixes;
DROP POLICY IF EXISTS anon_delete_fixes ON public.seo_fixes;
DROP POLICY IF EXISTS public_read_enabled_fixes ON public.seo_fixes;
