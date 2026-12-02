#!/usr/bin/env bash
# Runs hidden self-tests: scripts/selftest.sh ui tour drop
# Builds first only when a source file is newer than the last build (or with --build).
# Each mode's report is kept as selftest-out/report-<mode>.json; a line per mode is printed:
#   ui pass   /   gauges FAILS [...]
# Exit code: 0 when every mode passed. Output stays short on purpose (logs go to selftest-out/):
# at most 8 fails per mode, each cut to 240 characters; the full list is in report-<mode>.json.
# Only one run at a time (they share the ace-selftest user-data folder): a second run waits for
# the first, up to 30 minutes, instead of skewing its timings.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/apps/desktop"
OUT="$ROOT/selftest-out"
mkdir -p "$OUT"
export PATH="$HOME/.local/share/fnm:$PATH"
eval "$(fnm env)" >/dev/null 2>&1 || true

force=0; modes=()
for a in "$@"; do [ "$a" = "--build" ] && force=1 || modes+=("$a"); done
[ ${#modes[@]} -eq 0 ] && { echo "usage: scripts/selftest.sh [--build] <mode>..."; exit 2; }

# One run at a time: wait for any other self-test run (this script or a bare --selftest).
LOCK="${TMPDIR:-/tmp}/ace-selftest.lock"
waited=0
until mkdir "$LOCK" 2>/dev/null; do
  holder="$(cat "$LOCK/pid" 2>/dev/null)"
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then rm -rf "$LOCK"; continue; fi
  [ $waited = 0 ] && echo "waiting for another self-test run (pid ${holder:-?})…"
  waited=$((waited+10)); [ $waited -gt 1800 ] && { echo "gave up: another self-test run held the lock for 30 minutes"; exit 3; }
  sleep 10
done
echo $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT
while pgrep -f -- '--selftest-mode=' >/dev/null 2>&1; do
  [ $waited = 0 ] && echo "waiting for a self-test started outside this script…"
  waited=$((waited+10)); [ $waited -gt 1800 ] && { echo "gave up waiting for another self-test"; exit 3; }
  sleep 10
done

stamp="$APP/out/.built"
stale() {
  [ $force = 1 ] || [ ! -f "$stamp" ] && return 0
  [ -n "$(find "$APP/src" "$ROOT/packages" -newer "$stamp" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.css' -o -name '*.wgsl' \) -not -path '*/node_modules/*' -not -name '*.test.ts' -print -quit)" ]
}
if stale; then
  echo "building…"
  (cd "$APP" && npx electron-vite build >"$OUT/build.log" 2>&1) || { echo "BUILD FAILED (see $OUT/build.log)"; tail -20 "$OUT/build.log"; exit 1; }
  touch "$stamp"
fi

rc=0
for m in "${modes[@]}"; do
  t=420; [ "$m" = rider ] && t=560; [ "$m" = long ] && t=600
  rm -f "$OUT/report.json"; t0=$(date +%s)
  (cd "$APP" && timeout "$t" npx electron . --selftest --selftest-mode="$m" >"$OUT/log-$m.txt" 2>&1)
  if [ ! -f "$OUT/report.json" ]; then echo "$m NO REPORT (crashed or timed out; see $OUT/log-$m.txt)"; rc=1; continue; fi
  cp "$OUT/report.json" "$OUT/report-$m.json"
  python3 - "$m" "$OUT/report.json" "$(( $(date +%s) - t0 ))" <<'PY' || rc=1
import json, sys
m, f, secs = sys.argv[1], sys.argv[2], sys.argv[3]
r = json.load(open(f))
if 'error' in r: print(m, 'ERROR', str(r['error'])[:300]); sys.exit(1)
fails = r.get('fails', [])
if not fails: print(f'{m} pass ({secs}s)'); sys.exit(0)
print(f'{m} FAILS {len(fails)} ({secs}s; all in selftest-out/report-{m}.json)')
for x in fails[:8]:
  x = x if isinstance(x, str) else json.dumps(x)
  print('  -', x[:240] + ('…' if len(x) > 240 else ''))
if len(fails) > 8: print(f'  … {len(fails) - 8} more')
sys.exit(1 if fails else 0)
PY
done
exit $rc
