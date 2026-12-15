#!/usr/bin/env bash
# Section D anon exposure test: for each candidate table, GET /rest/v1/<t>?select=*&limit=1 with ONLY the public anon key.
# Records status, number of rows returned, PostgREST error code, and column NAMES only (never row values).
# The anon key is read from a file outside the repo (it is the public key shipped in the live JS bundle); it is never written to evidence.
# Usage: anon-exposure.sh <anon-key-file> <table-list-file> > evidence/D-02-anon-exposure.tsv
set -uo pipefail
K=$(cat "$1"); BASE=https://ddfboapzwclecbdjoqex.supabase.co/rest/v1
printf 'table\tstatus\trows_returned\tpgrst_code\tmessage\tcolumns_if_rows\n'
while read -r t; do
  [[ -z "$t" ]] && continue
  body=$(curl -s -m 20 -w $'\n%{http_code}' "$BASE/$t?select=*&limit=1" -H "apikey: $K" -H "Authorization: Bearer $K")
  code="${body##*$'\n'}"; json="${body%$'\n'*}"
  node -e '
    const [t,code,j]=process.argv.slice(1); let o; try{o=JSON.parse(j)}catch{o=null}
    if(Array.isArray(o)) console.log([t,code,o.length,"","",o.length?Object.keys(o[0]).join(","):""].join("\t"))
    else console.log([t,code,"",o?.code||"",(o?.message||String(j)).replace(/\s+/g," ").slice(0,120),""].join("\t"))' "$t" "$code" "$json"
  sleep 0.2
done < "$2"
