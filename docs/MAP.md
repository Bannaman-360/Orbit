# Code map

Where things live, so a task can go straight to the right file. Line counts are rough (2026-12).
**Big files (300+ lines): grep for the function you need and read only that range, never the whole file.**
**The marketing website is `site/` — not the app. Website work: `site/AGENTS.md`; only `site/`.**

## Main process: `apps/desktop/src/main/`
- `index.ts` (650): window, IPC handlers (`ipcMain.handle('…')`), self-test flags (`--selftest-mode`), fixtures path.
- `card.ts`, `importer.ts`, `importWorker.ts`, `importYield.ts` (copy steps aside while playing), `importPaths.ts`: memory-card import and dropped files.
- `encoder.ts`: hardware encoders per platform (bundled ffmpeg; 10-bit and ProRes go here).
- `licence.ts` + `licenceCore.ts` (unit-tested): Pro keys, free plan's 1080p count.
- `models.ts`: AI model downloads from the `models-v1` release (pinned SHA-256).
- `mapTiles.ts`: map tiles for the GPS gauge (fetched here, kept in the data folder’s `map/`).
- `updater.ts`, `versions.ts`: updates from GitHub Releases.
- `projects.ts`, `projectNames.ts`: saved projects library. `diagnostics*.ts`: problem log.

Preload bridge: `apps/desktop/src/preload/` (`window.ace`). Renderer's view of it: `renderer/src/api.ts`.
`brand.ts`: the app's name in one place (`APP_NAME`: window, About box, watermark, title bar).

## Renderer: `apps/desktop/src/renderer/src/`
- `App.tsx` (2900): app shell, state, edit tools, keyboard. **Grep, don't read.**
- `Inspector.tsx` (1340): clip panels (sections). `TimelineView.tsx` (770): timeline UI.
- Playback: `timelinePlayer.ts`, `frameRender.ts` (one render step shared by preview, export and frame grabs), `media.ts` (per-file cache), `proxy.ts`, `reverseCache.ts`, `filmstrip.ts`.
- Export: `exporter.ts` (610), `exportQueue.ts`, `exportPresets.ts`, `exportReframe.ts`, `exportAi.ts`, `deepExport.ts` (10-bit), `loudness.ts`. Dialog: `ExportDialog.tsx`, `QueuePanel.tsx`.
- Overlays and gauges: `overlayRender.ts` (1100, also transitions), `gaugeDesigns.ts`, `gaugeMath.ts`, `gaugeTextures.ts`, `motionTitles.ts` (660), `textStyle.ts`, `alignGuides.ts`.
- Map gauge: `mapLayout.ts` (the projection, the zoom that fits a route, the tiles it covers; unit-tested), `mapTiles.ts` (decoded tiles, kept for the next frame), `mapPrepare.ts` (gets an export’s maps before its first frame).
- Sound: `audioEngine.ts`, `soundWorklet.ts`, `stretch.ts`/`wsola.ts`, `soundLevels.ts`, `soundSpectrum.ts`/`spectrum.ts` (levels and spectrum worked out ahead in one pass, kept on disk in the data folder's `sound/`), `musicBeats.ts`.
- Colour and lens: `color.ts`, `Grading.tsx`, `Scopes.tsx`, `gradeView.ts`, `lensMatching.ts`, `lensSeam.ts`, `masksRender.ts`.
- Tracking and stabilizing: `tracker.ts` (1050), `subjectFit.ts` (fits the path to the selection from the outline of what moves), `flowStab.ts`, `background.ts`, `interest.ts`, `smartReframe.ts`.
- Auto edit: `AutoEdit.tsx` (dialog, opened from Media, AI tools and the `autoEdit` command), `autoEditRun.ts` (reads ride data, fits the music, builds the timeline; saved as a new project by `madeAutoEdit` in `App.tsx`).
- Text edit (m9): `TextEdit.tsx` (the transcript, word by word: pick words and Delete cuts them out of the edit), `textEdit.ts` in `packages/project` (word times from the captions, `cutRange` and `cutTranscript`).
- Search (m7): `rideFacts.ts` (each clip's ride data, route, date and spoken words for search; named places; listening kept in `words/`), the search UI and smart bins in `MediaBin.tsx`.
- Match and clean (m8): `shotMatchRun.ts` (pictures of a clip for the fit, matching clips), `ShotMatch.tsx` (Color ▸ Shot match), `voiceClean.ts` (voice cleanup jobs, the `voice/` cache, `voicedSound` used by the audio engine), `voiceCleanWorker.ts` (DeepFilterNet3), `windCleanWorker.ts` (wind cleanup: the voice cleanup's result used only on the wind, `windFromCleaned` in `packages/project/src/sound.ts`; the Windy ride preset).
- AI: `whisper.ts`/`whisperWorker.ts`/`subtitles.ts`, `smoothMotion.ts`/`enhanceWorker.ts`, `aiModels.ts`, `aiJobs.ts`, `AiDialogs.tsx`, `AiProgress.tsx`.
- Other cameras: `cameras.ts`. Card import UI: `cardImport.ts`, `ImportWindow.tsx`.
- Panels: `MediaBin.tsx`, `Markers.tsx`, `Hilights.tsx`, `Multicam.tsx`/`multicamSync.ts`, `SoundTools.tsx`, `CurveEditor.tsx`, `SpeedLine.tsx`, `TitlePicker.tsx`, `TransitionTiles.tsx`, `Projects.tsx`, `Pro.tsx`, `Tour.tsx`, `Menu.tsx`, `ReportProblem.tsx`.
- Interface kit `ui/`: `theme.ts` (colour tokens → CSS variables), `prefs.ts`, `Dock.tsx`/`dockModel.ts` (panels), `Bars.tsx` (toolbars), `commands.ts` (shortcuts), `Customize.tsx`, `Icon.tsx`. Shared bits: `ui.tsx`.
- `synth.ts`: makes synthetic .360 files for tests.

## Packages
- `packages/engine` (MP4): `source.ts` (moov index, sample reads), `decoder.ts` (WebCodecs, seeking), `chapters.ts`, `audio.ts`, `beats.ts`, `boxes.ts`, `udta.ts`, `spherical.ts`, `insta360.ts`, `dji.ts`, `protobuf.ts`.
- `packages/media360` (WebGPU): `renderer.ts` (546), `shader.ts` (WGSL; keep in sync with `eac.ts`/`projection.ts`), `finish.ts` (666: blur, masks, sharpen, NR, grading pass), `rig.ts` (dual fisheye), `sourceLens.ts` (regular clips), `eac.ts`, `projection.ts`, `calibrate.ts`, `seamColor.ts`, `lensMatch.ts`, `inputColor.ts`, `scopes.ts`, `flow.ts`, `mosse.ts`, `lut.ts`.
- `packages/telemetry` (GPMF): `gpmf-node.ts` (main process), `gpmf-klv.ts`, `orientation.ts` (524, stabilizer), `gyro.ts`, `crop.ts`, `airtime.ts` (466, airtime and jump distance), `lean.ts` (lean from GPS, camera tilt from gravity), `metrics.ts` (gauge readouts), `cameras.ts` (other cameras' motion).
- `packages/project` (edit model): `timeline.ts` (807), `overlays.ts` (699), `layers.ts`, `look.ts`, `keyframes.ts`, `curves.ts`, `speed.ts`, `grading.ts` (514), `masks.ts`, `sound.ts`, `compound.ts`, `multicam.ts`, `captions.ts`, `reframe.ts`, `track.ts`, `musicFit.ts` (re-cut a song at bar lines to a length; fitted pieces grouped by `AudioClip.fit`), `autoEdit.ts` (moments from ride data, cuts on the beat), `rideSearch.ts` (search by what happened: plain words to moments), `textEdit.ts` (words from the captions; cutting by deleting them), `shotMatch.ts` (shot match: fit and apply, mirrored by `shotMatch` in `finish.ts`), `snap.ts`, `pro.ts` (what needs Pro), `gaugeSpan.ts`, `enhance.ts`, `lensLook.ts`.
- Unit tests sit beside the code as `*.test.ts`.

## Self-tests
- Dispatch: `renderer/src/selftest.ts` (`api.mode === '…'`, around line 850). Mode `x` lives in `selftestX.ts` (e.g. `beta8` → `selftestBeta8.ts`, `scrubback` → `selftestScrub.ts`, `tenbitexport` → `selftestTenbit.ts`, `seamcheck` → `selftestSeam.ts`); `ui`, `zoom`, `perf`, `rider` are in `selftest.ts`/`selftestUi.ts`.
- What each mode checks:
  - interface: `ui`, `tour`, `drop`, `report` (problem log, GPU errors, recovering from a lost graphics device), `startup`, `compat` (newer projects, the error screen and nothing failing after it)
  - `edits`: copy/paste attributes (its window), undo/redo (keys and menu), session autosave. `projects`: Projects page, saving into a project as you go. `cardquit`: quitting mid-import leaves no half-copied file (checked by `selftest.sh` after the app quits). `sync`: gyro-to-video sync on a real .360. `clipshake` (diagnostic, for a reported clip outside fixtures): `scripts/selftest.sh clipshake --selftest-file=<path> --selftest-at=<s>` reports shake per stabilization level, and with `--selftest-vyaw= --selftest-vpitch= --selftest-size=` replays subject tracking from that spot (`--selftest-wyaw/wpitch` turns a saved world-track point into those view angles); PNG strips in `selftest-out/`.
  - playback and editing: `perf`, `full`, `speed`, `scrubback`, `framestep` (one frame per arrow press, and holding it), `strip`, `zoom`, `follow`, `closetrack` (a rider passing a 360 camera at arm's length; needs local `fixtures/max2/GS010023.MP4`), `stab`, `flat`, `protrim` (roll/slip/slide, JKL, Source view), `snap` (snapping, beats), `markers` (markers, project v2, missing files), `keys` (keyframes)
  - colour, lens, 360: `color`, `lens`, `lenslook`, `equirect`, `seamcheck`, `cameras`
  - files: `chapters`, `card`, `odd`, `long`, `pool` (ratings, folders, relink, preview copies), `highlights` (HiLight tags; makes a tagged copy of `GS010114.360`), `autoedit` (m6: music fit, auto edit of `GS010083.360` to `beats-120.wav`, the dialog, the new project), `search` (m7: jumps on `GS010083.360`, speed and a named place on `GS010144.360`, spoken words, the Media panel, smart bins; pictures `search-light/dark.png`)
  - `match` (m8: shot match on GX010133 graded as another camera and against GS010083; preview and export; the Color panel; voice cleanup of a noisy speech clip it makes from `speech.wav`: clearer, lined up, at any amount; Sound tools; pictures `match-*`, `voice-*`)
  - `textedit` (m9: the transcript of captioned clips, picking and deleting words with the key, the cut across a clip join, undo, the empty state; pictures not needed)
  - `regular` (360 vs regular detection, Fit, crop; preview vs export), `layers` (V2–V6, PiP, split screen; 2×4K playback), `masks`
  - milestones: `beta8` (m2: track headers, solo, compound, multicam, social presets), `motion` (m3: curves, titles, sound tools, queue), `finish` (m4: grading, effects, scopes; 4K grading playback), `ai` (m5: reframe, subtitles, slow motion; downloads models once; needs `fixtures/synthetic/speech.wav` from `scripts/make-speech-fixture.sh`)
  - ride data and export: `gauges`, `airtime`, `spectrum`, `export`, `tenbitexport`, `rider`
  - `walk`: the walkthrough of features not in a beta yet (`selftestWalk.ts`, each with `release: 'next'`; `release-prep.sh` marks them released). Hidden it is a quick check; `Try new features.command` (repo root, double-click) runs it on screen for the user, slowly, with a pointer and captions.
  - `licence`: runs on the free plan (limits, 1080p count, watermark, trial, keys); every other mode runs as Pro.
- A mode that runs past its time is stopped by the app 20 s before `selftest.sh`'s limit: the report then has `error` and `lastLines` (the window's last lines). `regress.sh` keeps a failed first try as `report-<mode>.try1.json`.
- Footage: `fixtures/max2/` (real rides), `fixtures/synthetic/` (generated), `fixtures/synthetic/odd/` (broken files).

| Changed | Run (besides `scripts/check.sh`) |
|---|---|
| playback, `timelinePlayer`, `frameRender`, `media`, decoder | `perf scrubback framestep full` |
| `exporter`, encoder, export dialog | `export tenbitexport` (+ the feature's own mode) |
| `media360` shaders, lens, colour | `color lens lenslook seamcheck equirect` |
| regular clips, `sourceLens` | `regular flat` |
| timeline editing, trims | `protrim snap markers keys edits` |
| undo, copy/paste attributes, autosave, projects | `edits projects` |
| problem report, error screen, self-test scripts | `report compat` |
| lost graphics device (`onDeviceLost`, renderer `lost`) | `report strip` |
| gauges, overlays, telemetry | `gauges airtime rider spectrum` |
| grading, effects (`finish.ts`, `Grading.tsx`) | `finish` |
| layers, masks | `layers masks` |
| sound, titles, queue | `motion` |
| AI tools | `ai` |
| auto edit, music fit (`autoEdit*`, `musicFit`, beat finding) | `autoedit snap motion` |
| search, smart bins, places (`rideSearch`, `rideFacts`, `MediaBin`) | `search pool` |
| text edit (`TextEdit.tsx`, `textEdit.ts`, captions) | `textedit` (+ `ai` for the listening) |
| import, card, files | `card drop odd chapters pool` |
| interface only | `ui tour` |
| subject tracking (`tracker.ts`, `track.ts`) | `follow rider zoom closetrack` |
| shot match, voice cleanup (`shotMatch*`, `voiceClean*`) | `match` (+ `finish` for the shader, `motion` for sound) |
| licence, Pro | `licence` |
| before a release | `scripts/regress.sh --quick` (the user runs the full one) |

## Other
- Website: `site/` (`site.config.json` for name and prices; `site/README.md`; website-only agent guide: `site/AGENTS.md`). Static HTML/CSS/JS, not part of the app and not covered by the app self-tests. Workflows: `.github/workflows/installers.yml` (checks every push; releases), `site.yml`.
- `scripts/third-party-notices.mjs`: writes `apps/desktop/resources/THIRD-PARTY-NOTICES.txt` (libraries from node_modules, AI models listed in the script); run after adding a library or model.
- `scripts/ride-data.ts <file>` (run with `npx -y tsx`): a file's GPS lock, speeds per minute and jumps, without the app or coordinates. Use it first when a clip's speed or jumps look wrong.
- Docs: `docs/ROADMAP.md` (milestones, decisions; read only for milestone work), `docs/LICENSING.md`, `docs/INSTALL.md`, `docs/BETA.md`, `CHANGELOG.md` (newest first: read the top only).
