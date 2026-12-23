-- fix_outcomes_append_only() (trigger function, Phase 2 migration
-- 20261216100000) kept Supabase's default EXECUTE grants to anon and
-- authenticated, so check-function-grants fails the Supabase migrations
-- workflow on every push to main since #293.
--
-- Same treatment as the other trigger functions in
-- 20260928090000_revoke_anon_function_execute.sql: a trigger fires without
-- the firing session holding EXECUTE on its function, so these grants were
-- never needed. Revoked from PUBLIC and from each role by name (Supabase
-- grants anon/authenticated directly, not only through PUBLIC).

REVOKE ALL ON FUNCTION public.fix_outcomes_append_only() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fix_outcomes_append_only() FROM anon;
REVOKE ALL ON FUNCTION public.fix_outcomes_append_only() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.fix_outcomes_append_only() TO service_role;
