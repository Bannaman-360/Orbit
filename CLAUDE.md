# Pluto

Electron editor for GoPro and action-camera footage (Mac and Windows), meant to be sold. The user tests; Claude writes the code.

## Two products: the app and the website

This repository contains two independent products:

- **The desktop app** — `apps/desktop/`, `packages/`, `scripts/`, `fixtures/`. This is the Electron editor. The commands, rules and self-tests below apply to it.
- **The marketing website** — `site/`. It is a static HTML/CSS/JS site, not bundled into the app and not covered by the app self-tests. If a task says website, site, landing page, hero, marketing page or a page section, it means `site/`: read `site/AGENTS.md` first, work only in `site/`, and use the dedicated website worktree at `.worktrees/website` (a sparse `site/` checkout; see `site/AGENTS.md`).

If a task says app, editor, export, timeline, camera, gauge or playback (the product itself), it means the app code. Leave `site/` alone for those.

## Two products: the app and the website

This repository contains two independent products:

- **The desktop app** — `apps/desktop/`, `packages/`, `scripts/`, `fixtures/`. This is the Electron editor. The commands, rules and self-tests below apply to it.
- **The marketing website** — `site/`. It is a static HTML/CSS/JS site, not bundled into the app and not covered by the app self-tests. If a task says website, site, landing page, hero, marketing page or a page section, it means `site/`: read `site/AGENTS.md` first, work only in `site/`, and use the dedicated website worktree at `.worktrees/website` (a sparse `site/` checkout; see `site/AGENTS.md`).

If a task says app, editor, export, timeline, camera, gauge or playback (the product itself), it means the app code. Leave `site/` alone for those.

**Where things are: `docs/MAP.md`** (every source file in one line, big files to grep rather than read, which self-test modes cover which change). Read it instead of exploring the tree.
- `apps/desktop/` Electron app (electron-vite): `src/main/`, `src/preload/` (the `ace` bridge), `src/renderer/src/` (React UI, player, exporter, `selftest*.ts`).
- `packages/`: `engine` (MP4), `media360` (WebGPU), `telemetry` (GPMF, stabilizer, airtime), `project` (edit model, overlays).
- `fixtures/`: local footage, never committed (`max2/` real rides incl. `GS010004.360`, 6.7 GB with GPS; `synthetic/`, `synthetic/odd/`).
- `site/` marketing website (`site/README.md`, `site/AGENTS.md`); a static site, never bundled with the app. `docs/` (LICENSING, INSTALL, BETA, ROADMAP), `CHANGELOG.md`.
- `docs/ROADMAP.md`: pro-features plan and the user's decisions. Read it only for milestone work.

## Commands
All scripts print a line per step and only what failed; full logs go to `selftest-out/`. Don't re-run a check that passed if nothing changed, and don't cat the logs unless the summary isn't enough.
- `scripts/check.sh [path]`: typecheck + Vitest (no footage; installs packages if missing). Works in the cloud.
- `scripts/selftest.sh <mode>...`: hidden self-tests (Mac; rebuilds only when sources changed, `--build` forces). Prints `<mode> pass (Ns)` or up to 8 fails. Waits if another run is going. Report: `selftest-out/report-<mode>.json`.
- `scripts/regress.sh --quick` (~5 min) or `scripts/regress.sh` (all modes, ~45 min, retries a failed mode once; ends with `ALL n PASS` or `FAILED: …`).
- Timing checks (`gauges`, `scrubback`) can fail once when the Mac is busy: rerun before treating it as a bug.
- `scripts/mac-worktree.sh <branch>`: a ready worktree for a branch on the Mac (fixtures cloned, ffmpeg linked, Electron installed).
- Node from fnm (scripts do this): `export PATH="$HOME/.local/share/fnm:$PATH"; eval "$(fnm env)"`.
- Underlying self-test: `cd apps/desktop && npx electron . --selftest --selftest-mode=<mode>` (writes `selftest-out/report.json`). Packaged: `<App>.app/Contents/MacOS/Pluto --selftest --selftest-mode=<mode>` with `ACE_REPO_ROOT` set.

## Releasing
0. `scripts/regress.sh --quick` on main must end with `ALL n PASS` (not the full run: the user runs that).
1. `scripts/release-prep.sh <version>`: sets the version, turns `## Unreleased` into its heading, prints the next commands.
2. Commit to main, then start Actions → Installers on main (`gh api -X POST repos/Bannaman-360/Orbit/actions/workflows/installers.yml/dispatches -f ref=main`): tags main, builds Windows, publishes.
3. On the Mac: `git fetch origin --tags && git checkout v<version> && scripts/release-mac.sh` (builds, checks the app starts, uploads). Apps update once their platform's half is in the release.
Installers locally: `pnpm --filter action-cam-editor dist:mac`. Bundled ffmpeg: `scripts/build-ffmpeg-mac.sh`.

## Rules
- **Tests run hidden.** Never use `--selftest-show` or anything that takes the user's screen, focus or sound.
- **Research first:** for any feature or problem, see how established editors do it before building (README.md, "How features get built").
- **Work on your own:** the user is busy and often away, so don't wait for them. Claude may, without asking: commit, push branches, open pull requests and merge them into main once checks pass, delete branches already merged, start workflows, run self-tests on the Mac, and download what the work needs (see Downloads).
- **Still ask first only for:** publishing a release, force-pushing, rewriting main's history, deleting anything not already merged, spending money, and decisions about the product. Say what was done afterwards.
- **One self-test run at a time on the Mac:** runs share the `ace-selftest` user-data folder, so overlapping runs give false timing failures. `scripts/selftest.sh` waits for other runs; for a bare `--selftest` run, check `pgrep -fl selftest` first.
- **Commits:** all must use the user's GitHub no-reply email (`360384248+Bannaman-360@users.noreply.github.com`), never their personal one. The remote is `github.com/Bannaman-360/Orbit`.
- **Downloads:** packages, runtimes, ffmpeg source and builds, tools via `npx`, AI models and test footage are fine. Keep large files out of git (`fixtures/`, `build-deps/` or another ignored folder), and keep to the licensing rule.
- **Never commit `marketing/`:** it stays local.
- **Licensing:** ffmpeg must stay LGPL; never add x264/x265 or other GPL parts. The app is unsigned for now.
- **UI:** Apple-like and customizable through the theme tokens in `src/renderer/src/ui/theme.ts`; use the CSS variables, not fixed colours. It must not hurt playback performance (`perf` mode).
- **New features get a walkthrough:** each user-facing feature adds its steps to `selftestWalk.ts` (`release: 'next'`) in the same change, so the user can watch it with `Try new features.command` before a beta. Check it with `scripts/selftest.sh walk`.
- **Copy:** plain words a rider understands, sentence case; errors say what happened and what to do.
- **AI models:** downloaded at first use from the `models-v1` release (`src/main/models.ts`); a new model needs a pinned SHA-256 and an upload there.
- **Hardware limits:** WebCodecs on this Mac can't write 10-bit, so 10-bit and ProRes go through the bundled ffmpeg. The bundled ffmpeg is minimal: no lavfi and no H.264 encoder (HEVC via VideoToolbox only).
- **Keep it cheap:** grep and read line ranges of big files; read only the top of `CHANGELOG.md`; use the scripts rather than raw commands; run only the self-test modes the change touches (table in MAP.md). Run the full regression only when asked.
