#!/usr/bin/env bash
# Section I static checks. Each step capped at 300 s (owner rule); timeouts recorded, not retried.
cd "$(git rev-parse --show-toplevel)"; E=docs/audit/2026-12/evidence
run() { local id="$1"; shift; local t0=$(date +%s); { echo "# $*"; echo "# start $(date -u +%FT%TZ)"; } > "$E/$id.txt"
  timeout 300 "$@" >> "$E/$id.txt" 2>&1; local rc=$?; local el=$(( $(date +%s)-t0 ))
  if [ $rc -eq 124 ]; then echo "# TIMEOUT after ${el}s (killed at 300s)" >> "$E/$id.txt"; else echo "# exit $rc after ${el}s" >> "$E/$id.txt"; fi; }
run I-01-tsc npx tsc --noEmit -p tsconfig.json
run I-02-lint npm run lint
run I-03-tests npx vitest run --reporter=dot
run I-04-knip npx --yes knip@5 --no-progress --reporter compact --no-exit-code
