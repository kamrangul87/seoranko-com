#!/usr/bin/env bash
# Guarded, logged HTTP request helper for the SEORANKO read-only audit.
# Usage: req.sh <EVIDENCE_ID> <METHOD> <URL> [UA] [extra curl args...]
# - autodun.com / minsofurniture.co.uk: GET/HEAD only, >=1s between requests, max 60 per site.
# - seoranko.com: GET/HEAD only, except the explicitly allowed webhook POST (see LIVE TESTS).
# - Every request is appended to evidence/request-log.tsv (time, method, url, status, UA).
# - Response headers + first 2 KB of body are saved to evidence/<EVIDENCE_ID>.txt
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
EV="$HERE/../evidence"
LOG="$EV/request-log.tsv"
ID="$1"; METHOD="$2"; URL="$3"; UA="${4:-SEORANKO-Audit/1.0 (read-only; owner audit)}"; shift 4 || shift $#
host="$(printf '%s' "$URL" | sed -E 's#^[a-z]+://([^/:]+).*#\1#' | sed 's/^www\.//')"
case "$host" in
  autodun.com|minsofurniture.co.uk)
    [[ "$METHOD" == GET || "$METHOD" == HEAD ]] || { echo "ABORT: $METHOD not allowed to $host" >&2; exit 2; }
    n=$(awk -F'\t' -v h="$host" '$6==h' "$LOG" 2>/dev/null | wc -l)
    (( n < 60 )) || { echo "ABORT: 60-request cap reached for $host" >&2; exit 3; }
    last="$HERE/.last_$host"; now=$(date +%s.%N)
    if [[ -f "$last" ]]; then d=$(echo "$now - $(cat "$last")" | bc); if (( $(echo "$d < 1.1" | bc) )); then sleep "$(echo "1.1 - $d" | bc)"; fi; fi
    ;;
  seoranko.com)
    if [[ "$METHOD" != GET && "$METHOD" != HEAD ]]; then
      [[ "$METHOD" == POST && ( "$URL" == "https://seoranko.com/api/webhooks/stripe" || "$URL" == "https://www.seoranko.com/api/webhooks/stripe" ) ]] || { echo "ABORT: $METHOD $URL not in LIVE TESTS allowlist" >&2; exit 2; }
    fi ;;
esac
[[ -f "$LOG" ]] || printf 'time\tmethod\turl\tstatus\tua\thost\n' > "$LOG"
out="$EV/$ID.txt"
if [[ "$METHOD" == HEAD ]]; then flag=(-I); else flag=(-X "$METHOD"); fi
res=$(curl -s -m 30 "${flag[@]}" -A "$UA" -D "$out.hdr" -o "$out.body" -w '%{http_code}|%{exitcode}|%{errormsg}' "$@" "$URL" || true)
status="${res%%|*}"; cerr="${res#*|}"
[[ -f "$out.body" ]] || : > "$out.body"; [[ -f "$out.hdr" ]] || : > "$out.hdr"
date +%s.%N > "$HERE/.last_$host" 2>/dev/null || true
printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$METHOD" "$URL" "$status" "$UA" "$host" "$cerr" >> "$LOG"
{ echo "# $METHOD $URL"; echo "# UA: $UA"; echo "# status: $status"; echo "# curl: $cerr"; echo "# time: $(date -u +%FT%TZ)"; echo "## headers"; grep -vi -E '^(set-cookie|authorization|cookie):' "$out.hdr" || true; echo "## body (first 2048 bytes)"; head -c 2048 "$out.body" 2>/dev/null || true; echo; } > "$out"
rm -f "$out.hdr"; [[ -n "${KEEP_BODY:-}" ]] && mv "$out.body" "$EV/$ID.body.html" || rm -f "$out.body"
echo "$status"
