-- Phase 1: close the last two anon-writable tables, agent_logs and tracked_articles.
--
-- Verified against production on 2026-12-15 (pg_policies):
--   agent_logs        "Public read agent_logs"        FOR ALL TO public USING (true)
--   tracked_articles  "Public read tracked_articles"  FOR ALL TO public USING (true)
-- With the public anon key anyone could read, insert, update and delete rows.
--
-- Both tables belong to the removed rank-tracking / article features. No file in
-- the repo reads or writes either table (grep for both names finds no hits outside
-- docs/), so neither the browser nor the server needs a policy: with RLS enabled
-- and zero policies, only service_role (which bypasses RLS) can touch them.
--
-- RLS is already enabled on both tables (pg_class.relrowsecurity = true).
-- This migration only drops policies: no table, column, grant or row is dropped.
-- Rows stay in place for the later drop listed in docs/ARCHIVED-TABLES.md.
-- Idempotent: every DROP is IF EXISTS.

DROP POLICY IF EXISTS "Public read agent_logs" ON public.agent_logs;
DROP POLICY IF EXISTS "Public read tracked_articles" ON public.tracked_articles;

-- Belt and braces: fail the migration if RLS were somehow off, rather than
-- leaving the tables wide open with no policies.
DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.agent_logs'::regclass) THEN
    RAISE EXCEPTION 'agent_logs: row level security is not enabled';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.tracked_articles'::regclass) THEN
    RAISE EXCEPTION 'tracked_articles: row level security is not enabled';
  END IF;
END $$;
