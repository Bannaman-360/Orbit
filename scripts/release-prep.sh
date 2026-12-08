#!/usr/bin/env bash
# The first release step in one command: scripts/release-prep.sh 0.1.0-beta.26
#  - checks the version is new (no such tag yet) and newer than the last tag;
#  - sets it in apps/desktop/package.json;
#  - renames CHANGELOG.md's "## Unreleased" heading to it (or checks a heading for it exists);
#  - marks the walkthrough's new features (selftestWalk.ts, release 'next') as in this version;
#  - prints the commit and the call that starts Actions → Installers on main.
# It commits nothing and starts nothing: publishing a release needs the user's go-ahead.
set -euo pipefail
V="${1:?usage: scripts/release-prep.sh <version, e.g. 0.1.0-beta.26>}"; V="${V#v}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
git fetch -q origin --tags 2>/dev/null || true
git rev-parse -q --verify "refs/tags/v$V" >/dev/null && { echo "v$V is already tagged; pick the next version"; exit 1; }
LAST="$(git tag -l 'v*' --sort=-v:refname | head -1)"
if [ -n "$LAST" ] && [ "$(printf '%s\nv%s\n' "$LAST" "$V" | sort -V | tail -1)" != "v$V" ]; then
  echo "v$V isn't newer than the last tag $LAST"; exit 1; fi
node -e '
const fs=require("fs"),f="apps/desktop/package.json",p=JSON.parse(fs.readFileSync(f));
p.version=process.argv[1];fs.writeFileSync(f,JSON.stringify(p,null,2)+"\n")' "$V"
if ! grep -qx "## $V" CHANGELOG.md; then
  grep -qx '## Unreleased' CHANGELOG.md || { echo "CHANGELOG.md has no '## Unreleased' or '## $V' heading: add the notes first"; exit 1; }
  sed -i.bak "s/^## Unreleased\$/## $V/" CHANGELOG.md && rm -f CHANGELOG.md.bak
fi
# The walkthrough ("Try new features.command") shows only what isn't in a beta: these now are.
W=apps/desktop/src/renderer/src/selftestWalk.ts
sed -i.bak "s/release: 'next'/release: '$V'/" "$W" && rm -f "$W.bak"
echo "set $V (last tag ${LAST:-none}). Notes:"
awk -v h="## $V" '$0==h{on=1;next} on&&/^## /{exit} on' CHANGELOG.md | grep . | cut -c1-140 | head -12
cat <<NEXT

Next, once the user has said yes to the release:
  git commit -am "Release $V" && git push origin HEAD:main   (or via a PR)
  gh api -X POST repos/Bannaman-360/Pluto/actions/workflows/installers.yml/dispatches -f ref=main
Then on the Mac: git fetch origin --tags && git checkout v$V && scripts/release-mac.sh
NEXT
