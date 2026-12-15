#!/usr/bin/env bash
# Mechanical acceptance checks for the Dec 2026 audit. Run from repo root. Exit 1 on any FAIL.
set -uo pipefail
D=docs/audit/2026-12; R=$D/STATE-OF-SEORANKO.md; EV=$D/evidence; fail=0
ok(){ echo "PASS  $*"; }; bad(){ echo "FAIL  $*"; fail=1; }; unt(){ echo "UNTESTED  $*"; }

# 1. only docs/audit/ changed vs origin/main
out=$(git diff --name-only origin/main...HEAD | grep -v '^docs/audit/' || true)
[[ -z "$out" ]] && ok "diff vs origin/main touches only docs/audit/ ($(git diff --name-only origin/main...HEAD | wc -l) files)" || bad "paths outside docs/audit/: $out"

# 2. read-only gate evidence
if grep -q '^on$' $EV/PRE-08-db-readonly-gate.txt 2>/dev/null; then ok "default_transaction_read_only = on"; else unt "read-only gate: $(tail -1 $EV/PRE-08-db-readonly-gate.txt) (no DB query run)"; fi

# 3. tables in report == pg_tables (needs DB) ; at least every candidate table is listed
n_cand=$(grep -vc '^$' $EV/D-01-candidate-tables.txt)
n_rep=$(awk '/<!-- GEN:TABLES -->/{f=1} /<!-- \/GEN:TABLES -->/{f=0} f && /^\| [a-z0-9_]+ \|/ && !/^\| table \|/' $R | wc -l)
[[ "$n_rep" == "$n_cand" ]] && ok "section 7 lists all $n_cand candidate tables" || bad "section 7 tables $n_rep != candidates $n_cand"
unt "pg_tables count comparison (no SUPABASE_DB_URL)"

# 4. every route file appears in section 4
n_files=$(find src/app -type f \( -name 'page.tsx' -o -name 'page.ts' -o -name 'page.jsx' -o -name 'route.ts' -o -name 'route.tsx' -o -name 'route.js' \) | wc -l)
miss=0; while read -r f; do grep -qF "\`$f\`" $R || { echo "   missing route: $f"; miss=1; }; done < <(find src/app -type f \( -name 'page.tsx' -o -name 'page.ts' -o -name 'page.jsx' -o -name 'route.ts' -o -name 'route.tsx' -o -name 'route.js' \))
[[ $miss == 0 ]] && ok "all $n_files route/page files appear in section 4" || bad "route files missing from report"

# 5. every docs/fix-strategies file appears in section 6
n_fs=$(ls docs/fix-strategies | wc -l); miss=0
for f in $(ls docs/fix-strategies); do grep -qF "\`$f\`" $R || { echo "   missing dossier file: $f"; miss=1; }; done
[[ $miss == 0 ]] && ok "all $n_fs docs/fix-strategies files appear in section 6" || bad "fix-strategies files missing"

# 6. every evidence ID cited exists
miss=0; ids=$(grep -oE '\[ev:[A-Za-z0-9_.-]+\]' $R | sort -u | sed -E 's/\[ev:(.*)\]/\1/')
for id in $ids; do compgen -G "$EV/$id*" >/dev/null || compgen -G "$EV/screens/$id*" >/dev/null || { echo "   missing evidence: $id"; miss=1; }; done
[[ $miss == 0 ]] && ok "all $(echo "$ids" | wc -l) cited evidence IDs resolve to files" || bad "missing evidence files"
# every PASS/FAIL table row cites evidence
nocite=$(grep -E '^\|.*\*\*(PASS|FAIL)\*\*|^\|.*\| (PASS|FAIL)' $R | grep -v '\[ev:' | wc -l)
[[ $nocite == 0 ]] && ok "every PASS/FAIL row cites an evidence ID" || bad "$nocite PASS/FAIL rows without evidence"

# 7. secret scan
hits=$(grep -rIlE 'sk_live|sk_test|whsec_|eyJ|service_role|password=' docs/audit/ --exclude=acceptance.sh || true)
# allow the literal word inside the report/scripts only when it is not a value: check report + evidence separately
real=$(grep -rIoE 'sk_live_[A-Za-z0-9]+|sk_test_[A-Za-z0-9]+|whsec_[A-Za-z0-9]+|eyJ[A-Za-z0-9_-]{10,}|password=[^ &"]+' docs/audit/ --exclude=acceptance.sh || true)
lit=$(grep -rIlE 'sk_live|sk_test|whsec_|eyJ|service_role|password=' docs/audit/ --exclude=acceptance.sh || true)
[[ -z "$real" && -z "$lit" ]] && ok "secret scan clean (sk_live, sk_test, whsec_, eyJ, service_role, password=)" || bad "secret scan hits: ${lit} ${real}"

# 8. request log: <=60 and GET/HEAD only for each owned site
for h in autodun.com minsofurniture.co.uk; do
  n=$(awk -F'\t' -v h=$h 'NR>1 && $6==h' $EV/request-log.tsv | wc -l)
  nm=$(awk -F'\t' -v h=$h 'NR>1 && $6==h && $2!="GET" && $2!="HEAD"' $EV/request-log.tsv | wc -l)
  (( n <= 60 && nm == 0 )) && ok "$h: $n requests, all GET/HEAD" || bad "$h: $n requests, $nm non-GET/HEAD"
done

# 9. no PR opened on autodun-ai (before == after)
b=$(grep total_pr_refs $EV/PRE-07-autodun-prs-before.txt | awk '{print $2}'); a=$(grep total_pr_refs $EV/Z-01-autodun-prs-after.txt | awk '{print $2}')
[[ "$b" == "$a" ]] && ok "autodun-ai PR refs before=$b after=$a" || bad "autodun-ai PR refs changed $b -> $a"
exit $fail
