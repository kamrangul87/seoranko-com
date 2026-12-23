#!/usr/bin/env bash
# Fail if a migration added (or renamed into place) by this change has a
# version <= the newest migration version already on the base branch.
#
# Why: `supabase db push` refuses local migrations that sort before the last
# migration applied on the remote ("Found local migration files to be inserted
# before the last migration on remote database"). Two PRs branched from the
# same main, each adding a migration, merge in the "wrong" order and the
# production build bricks (#295 after #296). This catches it in CI, pre-merge.
#
# Base selection:
#   pull_request  -> origin/$GITHUB_BASE_REF (fetched fresh, i.e. main's tip now)
#   push          -> $GITHUB_EVENT_BEFORE (main before this push)
#   otherwise     -> origin/main if it exists, else skip
# Override with --base <ref>. `--self-test` runs the built-in cases.
set -euo pipefail

MIG_DIR='supabase/migrations'

newest_version_in() { # $1 = ref
  git ls-tree --name-only "$1" -- "$MIG_DIR/" 2>/dev/null \
    | sed -n 's#.*/\([0-9]\{14\}\)_[^/]*\.sql$#\1#p' \
    | sort | tail -n 1
}

run_check() { # $1 = base ref
  local base="$1" range files newest bad=0 checked=0 f ver
  newest="$(newest_version_in "$base")"
  if [[ -z "$newest" ]]; then
    echo "check-migration-order: no migrations on base ($base) — ok"
    return 0
  fi
  # Three-dot (merge-base) for PRs so only this change's files count;
  # two-dot for push, where base is the exact pre-push commit.
  if [[ "${DIFF_MODE:-three}" == 'two' ]]; then range="$base..HEAD"; else range="$base...HEAD"; fi
  # Captured (not process-substituted) so a git error fails the check
  # instead of silently reporting zero new files.
  if ! files="$(git diff --name-only -M --diff-filter=ACR "$range" -- "$MIG_DIR/*.sql")"; then
    echo "::error::check-migration-order: git diff $range failed"
    return 2
  fi
  while IFS= read -r f; do
    [[ -z "$f" ]] && continue
    checked=$((checked + 1))
    ver="$(basename "$f")"; ver="${ver%%_*}"
    if [[ ! "$ver" =~ ^[0-9]{14}$ ]]; then
      echo "::error file=$f::Migration filename must start with a 14-digit timestamp"
      bad=1
    elif [[ "$ver" < "$newest" || "$ver" == "$newest" ]]; then
      echo "::error file=$f::Migration version $ver is not newer than the newest on base ($newest). supabase db push would reject it. Rename it with git mv to a timestamp later than $newest."
      bad=1
    else
      echo "  ok: $f ($ver > $newest)"
    fi
  done <<< "$files"
  if [[ $bad -ne 0 ]]; then
    echo "::error::New migrations must sort after every migration already on base ($base, newest $newest)."
    return 1
  fi
  echo "check-migration-order: ok ($checked new migration file(s); base $base newest $newest)"
}

self_test() {
  local tmp rc fails=0
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  (
    set -e
    cd "$tmp"
    git init -q -b main
    git config user.email ci@example.invalid; git config user.name ci
    mkdir -p "$MIG_DIR"
    echo 'select 1;' > "$MIG_DIR/20260101000000_a.sql"
    echo 'select 1;' > "$MIG_DIR/20260103000000_c.sql"
    git add -A; git commit -qm base
  )
  expect() { # $1 = expected rc, $2 = label, $3 = setup commands
    ( cd "$tmp" && git checkout -q main && git checkout -q -B case && eval "$3" && git add -A && git commit -qm case )
    set +e; ( cd "$tmp" && run_check main >/dev/null 2>&1 ); rc=$?; set -e
    if [[ $rc -ne $1 ]]; then echo "self-test FAIL: $2 (rc=$rc, want $1)"; fails=1; else echo "self-test ok: $2"; fi
  }
  expect 1 'older-than-newest added'   "echo x > $MIG_DIR/20260102000000_b.sql"
  expect 1 'equal-to-newest added'     "echo x > $MIG_DIR/20260103000000_dup.sql"
  expect 0 'newer added'               "echo x > $MIG_DIR/20260104000000_d.sql"
  expect 0 'no migration change'       "echo x > README.md"
  expect 0 'edit of existing migration' "echo 'select 2;' > $MIG_DIR/20260101000000_a.sql"
  expect 1 'rename to an old version'  "git mv $MIG_DIR/20260103000000_c.sql $MIG_DIR/20260102000000_c.sql"
  expect 0 'rename to a newer version' "git mv $MIG_DIR/20260101000000_a.sql $MIG_DIR/20260105000000_a.sql"
  [[ $fails -eq 0 ]] || { echo '::error::check-migration-order self-test failed'; return 1; }
  echo 'check-migration-order: self-test ok'
}

if [[ "${1:-}" == '--self-test' ]]; then self_test; exit $?; fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

base=''
if [[ "${1:-}" == '--base' ]]; then
  base="${2:?--base needs a ref}"
elif [[ "${GITHUB_EVENT_NAME:-}" == 'pull_request' ]]; then
  b="${GITHUB_BASE_REF:-main}"
  git fetch -q origin "+refs/heads/$b:refs/remotes/origin/$b"
  base="origin/$b"
elif [[ "${GITHUB_EVENT_NAME:-}" == 'push' ]]; then
  before="${GITHUB_EVENT_BEFORE:-}"
  if [[ -z "$before" || "$before" =~ ^0+$ ]] || ! git cat-file -e "$before^{commit}" 2>/dev/null; then
    echo "check-migration-order: no usable pre-push commit — skip"
    exit 0
  fi
  base="$before"
  export DIFF_MODE=two
elif git rev-parse --verify -q origin/main >/dev/null; then
  base='origin/main'
else
  echo "check-migration-order: no base ref — skip"
  exit 0
fi

run_check "$base"
