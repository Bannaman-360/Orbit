#!/usr/bin/env bash
# Double-click this in Finder. The app opens and shows you, step by step on screen, each feature
# that isn't in a beta yet: a pointer clicks the controls, a caption says what's happening, and it
# checks that each one worked. At the end it lists what worked and what didn't.
# It takes a few minutes and plays sound, so leave the Mac alone while it runs.
# From Terminal, `"./Try new features.command" --all` shows every feature, released ones too.
set -uo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"
APP="$ROOT/apps/desktop"
OUT="$ROOT/selftest-out"
mkdir -p "$OUT"
export PATH="$HOME/.local/share/fnm:$PATH"
eval "$(fnm env 2>/dev/null)" >/dev/null 2>&1 || true

all=""
[ "${1:-}" = "--all" ] && all="--selftest-all=1"

# The newest version from GitHub, when this folder is on main with nothing changed.
if [ "$(git branch --show-current 2>/dev/null)" = "main" ] && [ -z "$(git status --porcelain --untracked-files=no 2>/dev/null)" ]; then
  echo "Getting the newest version…"
  git pull -q --ff-only origin main 2>/dev/null || echo "(Couldn't reach GitHub: trying the version that's here.)"
  pnpm install -s --frozen-lockfile >"$OUT/walk-install.log" 2>&1 || { echo "Installing packages failed (see $OUT/walk-install.log)."; exit 1; }
fi

# One run at a time (Claude's hidden tests use the same test folder).
LOCK="${TMPDIR:-/tmp}/ace-selftest.lock"
said=0
until mkdir "$LOCK" 2>/dev/null; do
  holder="$(cat "$LOCK/pid" 2>/dev/null)"
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then rm -rf "$LOCK"; continue; fi
  [ $said = 0 ] && { echo "Claude is running tests right now: starting as soon as they finish…"; said=1; }
  sleep 5
done
echo $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT
while pgrep -f -- '--selftest-mode=' >/dev/null 2>&1; do
  [ $said = 0 ] && { echo "Claude is running tests right now: starting as soon as they finish…"; said=1; }
  sleep 5
done

stamp="$APP/out/.built"
if [ ! -f "$stamp" ] || [ -n "$(find "$APP/src" "$ROOT/packages" -newer "$stamp" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.css' -o -name '*.wgsl' \) -not -path '*/node_modules/*' -not -name '*.test.ts' -print -quit)" ]; then
  echo "Building the app (about a minute)…"
  (cd "$APP" && npx electron-vite build >"$OUT/build.log" 2>&1) || { echo "The build failed (see $OUT/build.log). Tell Claude."; exit 1; }
  touch "$stamp"
fi

rm -f "$OUT/walk-summary.txt"
echo "Starting. Watch the app window; press Close on the list at the end."
(cd "$APP" && npx electron . --selftest --selftest-mode=walk --selftest-show --selftest-watch=1 --selftest-timeout=3600 $all) >"$OUT/log-walk.txt" 2>&1
echo
if [ -f "$OUT/walk-summary.txt" ]; then cat "$OUT/walk-summary.txt"; else echo "The app closed before the end (see $OUT/log-walk.txt). Tell Claude."; fi
echo
