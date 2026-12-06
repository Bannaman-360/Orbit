#!/usr/bin/env bash
# Typecheck and unit tests (no footage needed), quietly. Prints one line each, plus only what failed:
#   typecheck ok   /   typecheck FAILED (first 30 errors)
#   third-party notices up to date   /   …out of date: run node scripts/third-party-notices.mjs
#   tests ok (Test Files 120 passed …)   /   tests FAILED (failing tests and their first lines)
# Full output: selftest-out/typecheck.log and selftest-out/test.log.
# Extra arguments go to Vitest, e.g. scripts/check.sh packages/project  (tests in one folder only).
# Installs packages first when node_modules is missing (without Electron's binary).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
OUT="$ROOT/selftest-out"; mkdir -p "$OUT"
export PATH="$HOME/.local/share/fnm:$PATH"
eval "$(fnm env 2>/dev/null)" >/dev/null 2>&1 || true

if [ ! -d node_modules ]; then
  ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile >"$OUT/install.log" 2>&1 \
    || { echo "install FAILED (see $OUT/install.log)"; tail -15 "$OUT/install.log"; exit 1; }
fi

rc=0
if [ $# -eq 0 ]; then
  if pnpm -s typecheck >"$OUT/typecheck.log" 2>&1; then echo "typecheck ok"
  else echo "typecheck FAILED ($(grep -c 'error TS' "$OUT/typecheck.log") errors)"; grep 'error TS' "$OUT/typecheck.log" | head -30; rc=1; fi
fi

if [ $# -eq 0 ]; then
  # A library or AI model added or updated without its notice.
  node scripts/third-party-notices.mjs --check || rc=1
fi

if pnpm -s exec vitest run "$@" >"$OUT/test.log" 2>&1; then
  echo "tests ok ($(grep -E '^\s*Tests' "$OUT/test.log" | tail -1 | sed -E 's/\x1b\[[0-9;]*m//g; s/^ +//'))"
else
  echo "tests FAILED"
  sed -E 's/\x1b\[[0-9;]*m//g' "$OUT/test.log" | grep -E '^ *(FAIL|×|✗|AssertionError|Error:|Tests |Test Files )|expected' | head -40
  rc=1
fi
exit $rc
