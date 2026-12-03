#!/usr/bin/env bash
# Sets up (or refreshes) a worktree for a branch on the Mac, ready for self-tests, in one go:
#   scripts/mac-worktree.sh <branch> [folder]      (folder defaults to /Applications/orbit-wt)
# Then: cd <folder> && scripts/selftest.sh <mode>...
# Run it from the main checkout. It:
#  - fetches the branch and checks it out in the worktree (an existing worktree is reused and reset
#    to origin/<branch>, so it works for any branch, one after another);
#  - clones fixtures/ with `cp -Rc` (APFS clone: no extra space; self-tests don't follow a symlink);
#  - links build-deps/ and resources/ffmpeg/ (built once, shared);
#  - installs packages and Electron's binary when missing (pnpm can skip it in a new worktree).
set -euo pipefail
BR="${1:?usage: scripts/mac-worktree.sh <branch> [folder]}"
WT="${2:-/Applications/orbit-wt}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.local/share/fnm:$PATH"
eval "$(fnm env 2>/dev/null)" >/dev/null 2>&1 || true
cd "$ROOT"

git fetch -q origin "$BR"
# (FETCH_HEAD is per worktree: name the fetched commit, so reusing a worktree works too.)
REV="$(git rev-parse FETCH_HEAD)"
if [ -d "$WT/.git" ] || [ -f "$WT/.git" ]; then
  [ -z "$(git -C "$WT" status --porcelain --untracked-files=no)" ] || { echo "$WT has uncommitted changes; commit or stash them first"; exit 1; }
  git -C "$WT" checkout -q -B "$BR" "$REV"
else
  git worktree add -q -B "$BR" "$WT" "$REV"
fi

[ -d "$WT/fixtures/max2" ] || { rm -rf "$WT/fixtures"; cp -Rc "$ROOT/fixtures" "$WT/fixtures"; }
[ -e "$WT/build-deps" ] || [ ! -d "$ROOT/build-deps" ] || ln -s "$ROOT/build-deps" "$WT/build-deps"
FF="apps/desktop/resources/ffmpeg"
[ -e "$WT/$FF" ] || [ ! -d "$ROOT/$FF" ] || { mkdir -p "$(dirname "$WT/$FF")"; ln -s "$ROOT/$FF" "$WT/$FF"; }

cd "$WT"
pnpm install --frozen-lockfile >/tmp/orbit-wt-install.log 2>&1 || { echo "install FAILED"; tail -15 /tmp/orbit-wt-install.log; exit 1; }
EL="$(cd apps/desktop && node -p "require.resolve('electron/package.json').replace(/package.json$/, '')")"
[ -f "$EL/path.txt" ] || (cd "$EL" && node install.js >/dev/null 2>&1) || { echo "Electron's binary didn't install (run node install.js in $EL)"; exit 1; }
echo "ready: $WT on $BR ($(git rev-parse --short HEAD)). Next: cd \"$WT\" && scripts/selftest.sh <mode>..."
