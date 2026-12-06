#!/usr/bin/env bash
# Runs hidden self-tests: scripts/selftest.sh ui tour drop
# Builds first only when a source file is newer than the last build (or with --build).
# Each mode's report is kept as selftest-out/report-<mode>.json; a line per mode is printed:
#   ui pass   /   gauges FAILS [...]
# Exit code: 0 when every mode passed. Output stays short on purpose (logs go to selftest-out/):
# at most 8 fails per mode, each cut to 240 characters; the full list is in report-<mode>.json.
# A mode that runs past its time is stopped, with Electron and its helpers, and says where it was.
# Only one run at a time (they share the ace-selftest user-data folder): a second run waits for
# the first, up to 30 minutes, instead of skewing its timings.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/apps/desktop"
OUT="$ROOT/selftest-out"
mkdir -p "$OUT"
export PATH="$HOME/.local/share/fnm:$PATH"
eval "$(fnm env)" >/dev/null 2>&1 || true

force=0; modes=(); extra=()
# --selftest-file=<path> --selftest-at=<s> go to the app (diagnostic modes such as clipshake).
for a in "$@"; do case "$a" in --build) force=1 ;; --selftest-*) extra+=("$a") ;; *) modes+=("$a") ;; esac; done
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

# Stops every process of a self-test run (npx, Electron and its helpers), gently and then not.
stop_run() {
  pkill -TERM -f -- '--selftest-mode=' 2>/dev/null
  for _ in 1 2 3 4 5; do pgrep -f -- '--selftest-mode=' >/dev/null 2>&1 || return 0; sleep 1; done
  pkill -KILL -f -- '--selftest-mode=' 2>/dev/null
}

rc=0
for m in "${modes[@]}"; do
  # Seconds a mode may take. The app stops itself 20 s before this, writing where it got to;
  # this script then makes sure nothing of the run is left.
  t=420
  case "$m" in rider) t=560 ;; long) t=600 ;; layers|edits) t=480 ;; walk) t=900 ;; motion) t=1080 ;; ai) t=1500 ;; esac
  rm -f "$OUT/report.json" "$OUT/report-$m.json"; t0=$(date +%s); timedout=0
  (cd "$APP" && exec npx electron . --selftest --selftest-mode="$m" --selftest-timeout=$((t - 20)) ${extra[@]+"${extra[@]}"}) >"$OUT/log-$m.txt" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ $(( $(date +%s) - t0 )) -ge "$t" ]; then timedout=1; stop_run; kill -9 "$pid" 2>/dev/null; break; fi
    sleep 1
  done
  wait "$pid" 2>/dev/null
  # (A helper that outlived the app would hold the user-data folder for the next mode.)
  pgrep -f -- '--selftest-mode=' >/dev/null 2>&1 && stop_run
  if [ ! -f "$OUT/report.json" ]; then
    if [ $timedout = 1 ]; then echo "$m TIMED OUT after ${t}s and was stopped (see $OUT/log-$m.txt)"; else echo "$m NO REPORT (crashed; see $OUT/log-$m.txt)"; fi
    rc=1; continue
  fi
  cp "$OUT/report.json" "$OUT/report-$m.json"
  python3 - "$m" "$OUT/report.json" "$(( $(date +%s) - t0 ))" "$OUT" <<'PY' || rc=1
import json, os, sys
m, f, secs, out = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
r = json.load(open(f))
fails = list(r.get('fails', []))
# cardquit: the app quit in the middle of copying; once it's gone, no half-copied file may be left.
if m == 'cardquit':
  left = [os.path.join(d, n) for d, _, ns in os.walk(os.path.join(out, 'imported')) for n in ns if n.endswith('.part')]
  if left: fails.append('a half-copied file was left after quitting: ' + ', '.join(os.path.relpath(x, out) for x in left[:3]))
if 'error' in r:
  print(m, 'ERROR', str(r['error'])[:300])
  for line in (r.get('lastLines') or [])[-4:]: print('  >', str(line)[:200])
  sys.exit(1)
# Checks that couldn't run (a missing file) are said, so a pass is never mistaken for a full one.
skipped = [k for k, v in r.items() if isinstance(v, str) and v.startswith('skipped')]
note = f' (skipped: {", ".join(skipped)[:160]})' if skipped else ''
if not fails: print(f'{m} pass ({secs}s){note}'); sys.exit(0)
print(f'{m} FAILS {len(fails)} ({secs}s; all in selftest-out/report-{m}.json){note}')
for x in fails[:8]:
  x = x if isinstance(x, str) else json.dumps(x)
  print('  -', x[:240] + ('…' if len(x) > 240 else ''))
if len(fails) > 8: print(f'  … {len(fails) - 8} more')
sys.exit(1)
PY
done
exit $rc
