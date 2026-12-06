# Roadmap: pro editing features

The user asked for 17 pro features (2026-11-23). They are built in five milestones, in order.
After each one the user tries it before the next starts: finish a milestone, give a short list of
what to try, then wait for the go-ahead.

## Decisions the user made
- **One milestone at a time**, each checked by the user.
- **AI models are downloaded on first use**, once each, with progress, into `userData/models`, with
  pinned versions and SHA-256 checks. Claude may download models during development without asking.
- **Loudness:** exports aim for −14 LUFS by default; export presets set their own target.
- **Licensing:** nothing GPL (the app is sold). OK: onnxruntime-web (MIT), transformers.js
  (Apache-2.0), RIFE (MIT), Whisper (MIT).
- **Model hosting (milestone 5):** the app downloads models from our own GitHub release `models-v1`
  (assets named `<model>--<file>`), falling back to the same pinned files on Hugging Face. Every file has a
  pinned size and SHA-256 (`apps/desktop/src/main/models.ts`).
- **Branches:** each milestone is built on its own branch, then merged into `main` and released as
  the next beta (see Releasing in CLAUDE.md).

## Status
| Milestone | Items | Status |
|---|---|---|
| 1. Editing core | 3, 10, 15, 16 + project format 2 | **Done**: released in 0.1.0-beta.5 |
| 2. Layers | 1, 2, 4, 14 | **Done** (0.1.0-beta.8 prepared): tracks, N-layer pipeline, Transform and layouts (beta 7); masks and tracked blur, compound clips, multicam |
| 3. Motion and sound | 5, 6, 7, 9 | **Done** (0.1.0-beta.10 prepared): curves, motion titles and text paths, sound tools and ducking, true-peak loudness, export queue, presets and batch |
| 4. Colour and finishing | 11, 12, 13, 17 | **Done** (0.1.0-beta.11 prepared): wheels, curves, qualifier, power windows, film looks, scopes, noise reduction, stabilizing from the picture, 5 effects, 17 transitions |
| 5. AI tools | 8 | **Done** (on `features/m5-ai-tools`, for 0.1.0-beta.14): smart reframe, auto subtitles, smooth slow motion (sharper pictures were taken out after beta 25) |

The numbers are the user's original list:
1. Multiple video tracks and layering: picture-in-picture, split screen.
2. Multicam, synced by audio or timecode, cut live.
3. Beat detection with snapping.
4. Masks and tracked blur.
5. Keyframe curve editor.
6. Motion titles.
7. Audio tools: wind reduction, loudness, ducking, EQ and compressor.
8. AI tools: frame interpolation, upscaling, smart 9:16 reframe, auto subtitles.
9. Export presets, render queue and batch export.
10. Markers and ratings.
11. Advanced grading and scopes.
12. Noise reduction.
13. Optical-flow stabilization.
14. Compound clips and nested timelines.
15. Media management.
16. Pro trimming.
17. Effects and transitions library.

## How the app works today (what the milestones build on)
- **Timeline model** (`packages/project/src/timeline.ts`):
  - The main row is magnetic. `TimelineClip` has no start time; `clipStarts` derives starts from
    clip order and transitions.
  - `layersAt` returns at most two layers, used for transitions.
  - Overlays, audio and markers float freely with their own `startUs`.
  - The project format is version 2 (`TIMELINE_VERSION`); `loadTimeline` upgrades older files.
- **Two-layer pipeline:**
  - Preview: two canvases and two `ReframeRenderer`s, chosen by clip `index % 2` (`App.tsx`), and
    styled by `styleLayers` / `layerCss`.
  - Export: `Compositor` with a fixed pair of renderers (`exporter.ts`), and `compositeLayers` in
    `overlayRender.ts`, which is hard-wired to two sources.
  - `drawLayer` already applies alpha, translate, scale, rotate and blur to a layer.
- **Player** (`timelinePlayer.ts`): one slot per visible clip plus a 1.2 s pre-roll.
- **Colour:** one WGSL finish pass (`packages/media360/src/finish.ts`): blend → grade → LUT →
  effects. Its uniforms are vec4s packed in `renderer.ts present()`.
- **Keyframes:** each one snapshots the whole look, with easing `smooth|linear|hold`
  (`keyframes.ts`). Speed keys have their own easing (`speed.ts`).
- **Audio:** WebAudio. `voices()` in `audioEngine.ts` serves both live playback and the offline
  export mix.
- **Tracking:** MOSSE (`tracker.ts`). It outputs view directions (`TrackPoint{t, yaw, pitch, size}`),
  not boxes. Use `trackAt` with `worldToClipView` (`frameRender.ts`) to place things in the picture.

## Milestone 2: Layers (items 1, 2, 4, 14)
Done so far (self-test mode `layers`): tracks V2–V6 (`tl.tracks`, `tl.connected`, project format 3),
`stackAt` in `packages/project/src/layers.ts`, renderer pools in preview and export, `compositeLayers`
taking an array, the transform as `look.xf` (keyframed with the look), layout templates, track sound.
Masks (self-test mode `masks`): `clip.masks` (`packages/project/src/masks.ts`, up to 4, own keyframes),
coverage drawn in `masksRender.ts` into one RGBA texture (one mask per channel) read by the finish
pass; "Follow subject" uses the clip's track (`steer: false` = masks only, view stays put).
- **Tracks V2–V6** above the main row (like Final Cut's connected clips):
  - Clips on these tracks are placed freely with a `startUs` and draw over the main row.
  - The main row keeps working exactly as now.
  - Each track header has show, lock and mute.
  - A Transform section: position, scale, crop, rotation, opacity, corner radius, border, shadow.
    All keyframeable.
  - Layout templates: picture-in-picture in the four corners, split 2 (side by side or stacked),
    split 3, a 2×2 grid, and a vertical stack for 9:16.
- **N-layer pipeline:**
  - `layersAt` returns `LayerFrame[]`, each with a placement.
  - A pool of renderers replaces `index % 2`, for up to 6 visible layers.
  - `compositeLayers` takes an array. Preview (CSS) and export (2D) must still match.
  - Performance budget: 2 × 4K layers in real time at Full; 4 layers on proxies.
- **Masks and tracked blur:**
  - Shapes: rectangle, ellipse, freehand. Each has feather, invert and expand.
  - Effects: blur, pixelate, hide.
  - Each mask is drawn per frame as a small mask texture and sampled in the finish pass.
  - "Follow subject" uses the existing tracker. Masks are keyframeable.
  - The same masks become colour power windows in milestone 4.
Compound clips (`packages/project/src/compound.ts`): a clip's `mediaPath` is `seq:<id>` and its in/out are
times in `tl.sequences[…]`; `flattenTimeline` expands them for the player, sound, overlays and export (the
edit view keeps the compound block). Opening one swaps the edited timeline (`nestRef` in `App.tsx`);
`storeSequence` puts it back. Multicam (`multicam.ts`, `multicamSync.ts`, `Multicam.tsx`): `tl.multicams`
holds each angle's start on a shared clock; cuts are main-row clips tagged `multicam: {group, angle}`.
Self-test mode `beta8` covers these and the beta 8 fixes.
- **Compound clips and nested timelines:**
  - A clip can point to a sequence instead of a file. It's evaluated by flattening into layers, not
    by rendering to a texture.
  - Several timelines per project, with a breadcrumb to go back up.
- **Multicam:**
  - Sync by audio cross-correlation (FFT of envelopes), or by camera clock, timecode or GPS time.
  - A 2×2 angle viewer (from proxies), with live cutting on keys 1–4 while playing.
  - Cuts are written as ordinary main-row cuts, tagged with a group. "Switch angle" works on any
    cut later.

## Milestone 3: Motion and sound (items 5, 6, 7, 9)
Done (self-test mode `motion`). Curves: `packages/project/src/curves.ts` (named curves and Bézier
handles; `Keyframe.bezier`, per-group `Keyframe.curves` for view / xf / grade / fx), `CurveEditor.tsx`.
Titles: `TITLE_TEMPLATES` and `TextPath` in `overlays.ts` (`Overlay.title`, `subtitle`, `path`), drawn
by `motionTitles.ts`; ride words filled by `fillTokens` in `overlayRender.ts`. Sound: `sound.ts`
(`SoundFx` on clips and music; wind STFT reducer and ducking gate, pure and unit-tested), run by the
`soundWorklet.ts` AudioWorklet and Web Audio filters/compressor in `audioEngine.ts` `soundChain`.
Loudness: true peak by 4× oversampling in `loudness.ts`. Export: `exportQueue.ts` (jobs, pause via
`ExportOptions.gate`), `QueuePanel.tsx` (queue and batch), user presets in `exportPresets.ts`.
Not done: curves for mask keyframes and speed points (they keep their own easing); compound
clips' own sound settings (the clips inside keep theirs).
- **Curve editor:**
  - Bézier handles per keyframe segment, plus per-value overrides.
  - A Curves panel for any keyframed value.
  - Presets: ease in, ease out, overshoot, bounce. The existing smooth / linear / hold become
    named curves.
- **Motion titles:**
  - About 20 templates: lower thirds, title cards, end cards, location tags.
  - Text on a path: arc, wave, circle, freehand.
  - Drawn in Canvas2D, the same code as overlays.
- **Audio tools:**
  - Per-clip 3-band EQ with a low cut, and a compressor with presets.
  - Wind reduction as an AudioWorklet: STFT with gated low-band suppression.
  - Auto-duck music under voice.
  - BS.1770 loudness with a true-peak limiter at −1 dBTP, and a meter in Export.
  - These sit in the `voices()` chain, so playback and export match.
- **Export presets, render queue and batch:**
  - Presets: YouTube 4K / 1080, Reels, TikTok, Shorts (9:16), Archive (ProRes), plus the user's
    own.
  - A background queue with pause and cancel.
  - Batch export of several Media clips.

## Milestone 4: Colour and finishing (items 11, 12, 13, 17)
Done (self-test mode `finish`). Grading model: `packages/project/src/grading.ts` (wheels in `look.wheels`,
keyframed in the grade group; `clip.curves`, `clip.qualifiers` (up to 4), `clip.denoise`, `clip.film`, clip-level;
power windows are masks with `effect: 'grade'` and `mask.grade`). Shader: optional parts of the finish
pass (`finishWgsl({ masks, pro, nr, fx2 })`, one pipeline per combination, so plain clips stay lean);
curves are a 256×2 LUT texture, film looks a second 3D LUT made in code (`filmLut`). Preview and export
both go through `presentLook(..., { clip })` → `clipFinish`. Scopes: `packages/media360/src/scopes.ts`
(compute pass on the finished preview picture via `ReframeRenderer.tap`, `Scopes.tsx`, `gradeView.ts`).
Optical flow: `packages/media360/src/flow.ts` (FAST, pyramidal LK, Horn + RANSAC), run in `flowWorker.ts`
by `flowStab.ts`, which turns the result into orientation data for a `Stabilizer` and keeps it in
`userData/motion`. Checked against a clip whose true shake is known (0.11° per 0.1 s) and against the
Max 2 gyro on a real ride. Transitions: 17 new in `transitionLook`, `aOnTop` for ones where the outgoing
clip moves away over the incoming one; picker tiles in `TransitionTiles.tsx`.
Not done: stabilizing stitched 360 videos from their picture (regular clips only); rolling-shutter fix for
picture-stabilized clips (needs a gyro); temporal noise reduction on a paused frame (needs frames before it).
- **Grading:**
  - Wheels: lift, gamma, gain, offset.
  - Curves: RGB, luma, hue vs sat, hue vs hue, as a 1D LUT texture.
  - An HSL qualifier.
  - Power windows: milestone 2's masks applied to a second grade.
- **Scopes:** waveform, RGB parade, vectorscope and histogram, as GPU compute in a Scopes panel.
- **Noise reduction:** spatial (edge-preserving) and temporal (a motion-checked blend of the
  motion-blur history frames).
- **Optical-flow stabilization** for clips without gyro data: FAST corners and pyramidal
  Lucas–Kanade give a camera path, which goes through the existing smoothing and `planCrop`.
- **More effects and transitions:**
  - Effects: bloom and glow, halation, our own film LUTs, VHS, light leaks, shake, RGB split.
  - Transitions: about 15 more, with animated previews.

## Milestone 5: AI tools (item 8)
Done (self-test mode `ai`). Runtime: onnxruntime-web 1.31 (MIT) only, its WebGPU build (`ort-wasm-simd-threaded.asyncify.wasm`,
also used for CPU). transformers.js was left out (it pulls in onnxruntime-node and sharp); Whisper's log-mel, timestamp rules and
byte-level decoding are in `whisper.ts`. Models: `main/models.ts` (download, SHA-256, `userData/models`), `aiModels.ts`.
- Smart reframe: `packages/project/src/reframe.ts` (path maths), `interest.ts` (what moves after `backgroundShift`, brightness and
  colour; the point a forward-moving camera heads to), `smartReframe.ts`. Regular clips pan with `look.pan` (flat shader,
  `src2.xy`); clips reframed through their lens turn instead; 360 clips: GPS course lined up with where the camera faced
  (`courseToWorld`), stabilization set to Locked.
- Auto subtitles: Whisper base (quantized, CPU in `whisperWorker.ts`), captions are overlays with `caption: true`
  (`captions.ts`, .srt in and out). About 2.7× faster than real time on this Mac.
- Smooth slow motion: `clip.enhance` (`enhance.ts`). Made while exporting, for 360 and regular clips alike
  (`exportAi.ts`): the two recorded frames either side of the moment are drawn as the export draws them, at its size,
  and RIFE makes the picture between them (`smoothMotion.ts`). The preview shows the clip without them. (Until beta 25,
  regular clips got a copy of the whole clip at its recorded size first, which took hours on 4K footage.)
  RIFE 4.25 lite runs on WebGPU in `enhanceWorker.ts`. RIFE must use the NCHW layout: with
  ORT's default NHWC on WebGPU its warping is wrong (in-between frames at the wrong moment); checked against the CPU.
- Sharper pictures (Real-ESRGAN upscaling) shipped in beta 14 and were taken out after beta 25 at the user's request
  (2026-12-02): too slow to be useful. Projects that used it open without it (`cleanEnhance`), and the app deletes the
  downloaded model at start.
Not done: whisper small (the code reads its size from config.json, but it isn't in the manifest or tested); multithreaded
CPU (needs cross-origin isolation); subtitles from music or voice-over tracks.

- **Smooth slow motion:** RIFE frames for slow parts of speed ramps. Cached; preview plays the
  cache, and export always uses it.
- ~~**Upscale:** 2× and 4× with Real-ESRGAN compact. Cached.~~ Taken out after beta 25.
- **Smart reframe to 9:16** (no model needed):
  - Follows the tracker, or motion saliency after background compensation (`background.ts`).
  - On 360 clips, follows the direction of travel.
  - Produces an editable keyframed path.
- **Auto subtitles:** Whisper (base, or small for better accuracy) makes a captions track and an
  `.srt` file.

# Second roadmap: ideas from DaVinci Resolve and Premiere Pro (2026-12-05)

The user compared the app with Resolve 20 and Premiere Pro 25 and chose all of these, starting with
milestone 6. Same rules as above: one milestone at a time, each tried by the user before the next.
Our edge over both: gyro, GPS, airtime and HiLight tags in every clip, which neither editor reads.

| Milestone | What | Seen in | Status |
|---|---|---|---|
| 6. Auto edit | Auto edit from a ride; music fit to length; "slow down every jump" | Premiere Remix; neither has a ride-aware auto edit | **Done** (for the next beta; self-test mode `autoedit`) |
| 7. Search | Search by what happened: smart bins from ride data (jumps, speed, place) and spoken words | Premiere Media Intelligence, Resolve IntelliSearch | **Done** (for the next beta; self-test mode `search`) |
| 8. Match and clean | Shot match colour between cameras; AI voice cleanup against wind and engine | Resolve Shot Match / Voice Isolation, Premiere Color Match / Enhance Speech | **Done** (for the next beta; self-test mode `match`) |
| 9. AI masks and words | AI object mask (click a rider); text-based editing (cut by deleting words) | Resolve Magic Mask, Premiere Object Mask / Text-based editing | **Started**: text-based editing is in (self-test mode `textedit`); AI object mask not started |
| Later | Scene cut detection, render-in-place cache, relight and depth effects | Resolve | |

AI models for 8 and 9 must be MIT or Apache-2.0 (same hosting as milestone 5).

## Milestone 6: Auto edit and music fit
- **Music fit to length** (`packages/project/src/musicFit.ts`): re-cuts a song at bar lines so it
  lasts as long as the edit. Keeps the intro and the song's real ending; drops (or repeats) whole
  bars in the middle where the joins sound alike. Written as ordinary music clips from the same file,
  crossfaded, grouped by `AudioClip.fitGroup`. Weak beat grids end with a fade instead.
- **Auto edit** (`packages/project/src/autoEdit.ts`, `autoEditRun.ts`, `AutoEdit.tsx`): scores each
  second of a ride from jumps, HiLight tags, speed, hard G and loud moments (standing still scores
  nothing), picks moments spread across the ride in ride order, cuts each to whole beats, fits the
  music, and saves the result as a new project so the current edit is never touched. 360 clips
  follow the direction of travel; "Slow down every jump" adds a speed ramp on each jump.
- Self-test mode `autoedit`.
- Research (2026-12-05): Premiere's Remix (from Audition) keeps the song's beginning and ending
  unchanged, removes or loops middle sections at beat-matched cut points, lands within about a second
  and time-stretches the rest; a Segments setting trades fewer joins (longer pieces) against smaller
  jumps in the music. GoPro Quik "Beat Sync" lines key moments up with beats (it doesn't say it reads
  GPS or HiLights). Insta360 Studio has only Auto Frame (highlight clips from 360 footage, no ride
  data); AI Auto Edit is in its phone app. So: we keep start and end, pick joins by how alike the
  bars sound, stretch by at most 3 % with pitch kept to land exactly, and put each jump's landing
  on a beat.

## Milestone 7: Search by what happened
- **The search** (`packages/project/src/rideSearch.ts`): `parseSearch` reads plain words (jumps, big/biggest, air time
  in s, distance in m or ft, speed in km/h, mph or m/s, fast/fastest, HiLights, hard hits, stopped, 360/regular, today,
  yesterday, this/last week or month, month names, years, ISO dates, named places, quoted or `said …` words) and lists
  what it understood. `searchClips` returns moments with their in and out: jumps (1.5 s before takeoff to 1 s after
  landing), speed stretches, HiLights, hard hits (peaks over 3 G), stops (8 s or more), spoken words, or the time spent
  at a place. Places and dates narrow everything down; other words narrow events to clips named or saying them.
- **Facts per clip** (`rideFacts.ts`): ride data sampled every 0.1 s, a route every 2 s, the recording date (MP4
  `created`, read as the camera's wall clock). Named places (300 m) are kept in localStorage for every project.
- **Spoken words**: Whisper base over each clip's own sound, once, on request; kept in the data folder's `words/`
  (`words:path`). `subtitles.ts` `listen()` is shared with Auto subtitles.
- **Media panel** (`MediaBin.tsx`): chips, the moments list (View opens Source view with in and out marked, ＋ adds the
  moment), Save as smart bin (`MediaFolder.query`, saved with the project), the pin to name a place, places in •••.
- Research (2026-12-05): Premiere's Search panel (Media Intelligence) matches visuals by description but transcripts
  and metadata as exact text, all on the computer; Resolve's IntelliSearch searches dialogue, faces and objects in the
  open project and turns results into a dynamic smart bin. Neither reads GPS, jumps or HiLights. So: exact words like
  Premiere, smart bins like Resolve, and ride data as the main thing to search by. Not done: searching by what the
  picture shows (needs a vision model; later, with milestone 9's object mask).

## Milestone 8: Match and clean
- **Shot match** (`packages/project/src/shotMatch.ts`, `shotMatchRun.ts`, `ShotMatch.tsx`): its own correction on the
  clip (`TimelineClip.match`), applied in the finish shader after the grade, wheels, curves, qualifiers and colour masks
  and before the project LUT and film look (`shotMatch` in `finish.ts`). Fitted from five moments of each clip, rendered
  small as shown (without LUT, film look or the target's own match): a colour balance per channel from the near-grey
  parts (the whole picture's average, half trusted, when little is grey), tone on brightness `black + gain · y^gamma`
  fitted at 13 shares of the pixels, then colour amount from the median distance from grey. Limits stop a bad pair of
  pictures from doing anything wild. Strength mixes every part back towards no change; `off: ['match']` compares.
- **Voice cleanup** (`voiceClean.ts`, `voiceCleanWorker.ts`): DeepFilterNet3 (MIT or Apache-2.0), the torchDF one-file
  streaming ONNX export (16 MB, `deepfilternet3` in `models.ts`, mirrored to `models-v1`). 48 kHz mono in 10 ms steps
  with a state vector; 30 ms late, taken off. Each file is cleaned once, whole, in 20 s stretches with 1 s before each to
  settle on, on up to 4 workers, into the data folder's `voice/` (16-bit, 48 kHz mono). `SoundFx.clean` (0–1) mixes the
  cleaned voice with the sound as recorded, block by block as playback decodes it (`voicedSound` in the audio engine),
  so the amount changes instantly. Export (`mixTimeline`) waits for the cleanup.
- Self-test mode `match`.
- Research (2026-12-06): Resolve's Shot Match (right-click the reference ▸ Shot Match to This Clip) puts its
  correction in its own node without moving the wheels and works best on normalised clips; Premiere's Color Match
  (Lumetri ▸ Color Wheels & Match) compares two frames side by side. Premiere's Enhance Speech has one amount (Mix,
  now "Enhancement"), and turning it down is the usual fix for words that sound damaged; Resolve's Voice Isolation is
  on/off with an amount. So: a separate, removable match with a strength, fitted from several moments rather than one
  frame (rides change light), and voice cleanup as one amount that mixes the cleaned voice back with the original.

## Milestone 9: AI masks and words
- **Text editing** (`packages/project/src/textEdit.ts`, `TextEdit.tsx`): the transcript is the edit's
  captions (Auto subtitles), so it always matches the picture and moves with every cut, as Premiere's
  text-based editing does on a sequence. Words have no times of their own — Whisper times whole
  stretches — so a caption's words are spread across its own span by length, which puts every join in
  the gap between two words. Deleting words splits the clip at each end of the run, removes the
  pieces between and ripples everything up (markers, text, gauges, clip sound and the tracks above
  move with the pictures); a caption keeps only the words that are left, and one whose words all go
  goes with them. The empty state listens first (the same Whisper `listen()` as Auto subtitles), so
  nothing has to be made in another panel. Self-test mode `textedit`.
- **AI object mask** (not started): Resolve's Magic Mask, Premiere's Object Mask.
- Research (2026-12-06): Premiere's Text-Based Editing keeps a sequence transcript, cuts at word
  boundaries and always ripple deletes, and can remove pauses and filler words in bulk; DaVinci
  Resolve has a transcription window with word-level cueing (its cueing is known to clip the tops and
  tails of words, and users trim afterwards); Final Cut Pro only turns audio into captions and has no
  text-based editing. So: cut between words and ripple like Premiere, keep the words on the timeline
  as ordinary captions (editable, exportable as .srt) rather than locking them in a separate
  document, and leave pauses and filler-word detection for later.

## Verification for every milestone
- **Unit tests** for the model and maths.
- **Hidden self-tests** for each feature. Preview and export must match.
- **Performance budgets** in `perf`.
- **A full regression** with `scripts/regress.sh`.
- **Screenshots** in light and dark.
- **A try-list** for the user at the end.
