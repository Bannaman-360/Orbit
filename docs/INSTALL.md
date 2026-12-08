# Installing and building Pluto

## For people installing it

**Mac** (macOS 12 or later): download the one for your Mac — `…-mac-arm64.dmg` for Apple Silicon
(M1 and later), `…-mac-x64.dmg` for Intel (Apple menu → About This Mac shows which). Open it and
drag the app onto **Applications**.

The app isn't signed by Apple yet, so the first time it opens macOS says it can't check it.
- macOS 15 and later: click **Done**, then open **System Settings → Privacy & Security**, scroll
  down and click **Open Anyway** next to "Pluto", then **Open**.
- macOS 12–14: right-click (or Control-click) the app in Applications, choose **Open**, then **Open**.

This is needed once. After that it opens like any other app.

**Windows** (10 or 11, 64-bit): run `Pluto-<version>-setup.exe`. It installs for your
user (no administrator password), adds Start menu and desktop shortcuts, and starts the app.
If SmartScreen says "Windows protected your PC", click **More info → Run anyway** (shown until
the app is signed). `…-portable.exe` runs without installing.

Double-clicking a project (`.acproj`) opens it in the app. Videos can be opened with it
(right-click → Open With).

## For building it

```
pnpm install
scripts/build-ffmpeg-mac.sh      # once: the LGPL ffmpeg used for 10-bit and ProRes export (Mac)
pnpm --filter pluto dist:mac
```
The two .dmg files (Apple Silicon and Intel) land in `apps/desktop/release/`. `build-ffmpeg-mac.sh` needs the official source
tarball in `build-deps/ffmpeg-dl/` (see the script). Without ffmpeg the app still works; only the
10-bit HEVC and ProRes export choices are unavailable.

On GitHub, the **Installers** workflow checks every push (types and tests). Pushing a version tag
(`git tag v0.1.0-beta.2 && git push --tags`) builds both Mac downloads and the Windows ones and puts
them in a draft Release, with that version's notes from `CHANGELOG.md`; publish it when it's
ready. It can also be run by hand from the Actions tab. For Windows it fetches a pinned LGPL ffmpeg
and checks its checksum. 10-bit HEVC on Windows uses the graphics chip's encoder
(Nvidia, AMD or Intel); ProRes works on any PC.

## Problems

**Help → Report a Problem…** shows the app version, the computer's system and graphics, and the
recent problems the app noted, and copies them to send. The log itself is `logs/app.log` in the
app's data folder (Mac: `~/Library/Application Support/Pluto`, Windows: `%APPDATA%\Pluto`). An
older folder called `Action Cam Editor` is moved there the first time Pluto opens, so existing
projects, settings and licences carry over; if it can't be moved, Pluto keeps using it. Folder
names are removed before anything is written to it.

## Licences

The bundled ffmpeg is an LGPL 2.1 build with no GPL or non-free parts; its licence and the source
it was built from are listed in `resources/ffmpeg/` inside the app. Electron and Chromium licences
are in the app's `Resources` folder.

The libraries bundled into the app and the AI models it downloads are credited in
`THIRD-PARTY-NOTICES.txt` (in the app's `Resources` folder, and Help ▸ Third-Party Notices). It is
made by `scripts/third-party-notices.mjs` from `node_modules` plus the models listed in the script:
run it after adding or updating a library or a model (`scripts/check.sh` says when it's out of date).

## Later

- **Signing** (no warnings on first launch): see the top of `apps/desktop/electron-builder.yml`.
  Mac needs an Apple Developer ID ($99/year); Windows a code-signing certificate.
- **Automatic updates** are built in (`apps/desktop/src/main/updater.ts`): the app reads GitHub
  Releases. The Installers workflow publishes each release with the Windows files, and `scripts/release-mac.sh`, run on a Mac, adds the Mac half; each platform's apps update once their half (and its `checksums-mac.txt` / `checksums-windows.txt`) is there. It downloads the
  zipped Mac app or the Windows installer, checks it against the release's checksums, and
  installs on Restart. Testers on a beta get betas; people on a finished version only get
  finished ones. Once the app is signed, `electron-updater` could take over (Squirrel.Mac needs
  a signed app).
