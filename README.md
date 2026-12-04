# Action Cam Editor (working name)

Cross-platform (macOS + Windows) desktop editor for action-camera footage, starting with GoPro Max / Max 2 360 video.

Stack: Electron + TypeScript + React, WebCodecs decode, WebGPU rendering, pnpm monorepo.

| Package | Purpose |
|---|---|
| `apps/desktop` | Electron main/preload, file system, card import, React UI, player, exporter, self-tests |
| `packages/engine` | Decode scheduling, frame cache, GPU compositor, audio |
| `packages/media360` | `.360` parsing, EAC reprojection shaders, horizon leveling |
| `packages/telemetry` | GPMF extraction and overlay widgets |
| `packages/project` | Timeline model, undo/redo, versioned project schema |

Sample footage for testing goes in `fixtures/` (see `fixtures/README.md`).

## How features get built

When a feature or problem comes up, first look at how established editors (GoPro Player, Insta360 Studio, DaVinci Resolve, Premiere, Final Cut) handle the same or a similar thing, and base the approach on theirs rather than inventing one from scratch.

## Running

```bash
pnpm install
pnpm dev            # opens the app
pnpm test           # unit tests
pnpm selftest       # renders test views to selftest-out/ and writes selftest-out/report.json
```

The self-test generates a synthetic `.360` file, then also opens every real clip in `fixtures/`.
