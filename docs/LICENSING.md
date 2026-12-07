# Free plan and Pro

Decided with the user on 2026-12-01. It follows CapCut's desktop model: free users can try every
Pro tool in the preview (marked with a small **Pro** badge), and exporting an edit that uses one
asks for Pro.

## What's free and what's Pro

| | Free | Pro |
|---|---|---|
| Export size | 720p without limit; 1080p 3 times a month | Up to 4K, no limit |
| Frame rate | Up to 30 fps | 60 fps and up |
| Watermark | "Made with <app name>" in the bottom-right corner (also on frame grabs) | None |
| Formats | H.264 | Also HEVC, 10-bit and ProRes |
| Layers | Main row only | Tracks V2–V6 (picture in picture, split screen), compound clips, multicam |
| Colour | Basic sliders, LUTs, 3 film looks | Wheels, curves, qualifier, noise reduction, every film look |
| Stabilizing | From the camera's motion data | Also from the picture |
| Gauges | Speed, altitude, distance, G-force, timer, clock in the Classic, Minimal and Sport designs | Every gauge and design (airtime, jump distance, map, sound) |
| Titles, effects, transitions | Starter sets, about a third | All |
| Masks and blur | None | All |
| Sound | Volume, fades, loudness | EQ, compressor, cleanup, ducking, beat snapping |
| AI tools | None | Smart reframe, auto subtitles, smooth slow motion |
| Export tools | Presets (kept within the free limits) | Queue, batch export, your own presets |

Free users get a 7-day Pro trial, once per computer. The free starter sets and limits are in
`packages/project/src/pro.ts` (`FREE_*`); `proUses` lists what in an edit needs Pro.

## How it works

- **Licence keys** (`apps/desktop/src/main/licenceCore.ts`): `ACE1-<payload>.<signature>`, the
  payload signed with an Ed25519 private key and checked offline with the public key built into
  the app. A key can't be made up or edited. It's saved in the app's data folder (`licence.key`).
  Keys aren't yet tied to a number of computers; that needs the shop's activation server.
- **Making a key**: `node scripts/make-licence.mjs "Name" [email] [order-id]`. It needs the
  private key at `build-deps/licence/private-key.pem` (or `$ACE_LICENCE_KEY`). The private key
  never goes in git. Keep a backup: without it no new keys can be made, and replacing it means
  shipping a new public key, which turns off every key already sold.
- **The free count** (1080p exports a month and the trial): kept on the computer, so it can only
  be made harder to reset, not impossible. Each copy is sealed with a code tied to the computer
  and user; there are two copies (the app's data folder and a hidden file outside it), and the
  higher count wins; an edited copy counts as the month used up and the trial used; and time only
  moves forward (the latest time seen is kept), so setting the clock back doesn't help. Deleting
  both copies does reset it. An online check can be added when the shop is set up.
- **Exports** (`ExportDialog.tsx`, `exportQueue.ts`): the dialog checks the edit and settings
  before exporting. A free 1080p export claims one of the month's when it starts in the queue and
  gives it back if it fails or is cancelled.
- **Self-tests** run as Pro in development, except the `licence` mode, which starts as a new
  computer on the free plan. Packaged apps never get Pro from a self-test flag. With
  `fixtures/licence/selftest.key` (made with the script), the mode also checks a real key.
- **Buying**: `BUY_URL` in `apps/desktop/src/main/licence.ts`. Empty until the shop is open, so
  the Get Pro button stays hidden and only the trial and key entry show.

## Map pictures in the GPS gauge

The map gauge can draw a real map under the route:

- **Trails** (the default for new gauges): OpenStreetMap data served as vector tiles by
  [OpenFreeMap](https://openfreemap.org/), drawn on this computer by MapLibre into one picture per
  clip, then kept in the app’s data folder (`map-pictures/`). No account, key or map server. The map
  data is © OpenStreetMap contributors under the ODbL, the tiles and schema are © OpenMapTiles, and
  the credit is drawn on the map. OpenFreeMap’s terms allow commercial use and offline downloads up
  to 3,000 tiles / 50 MB per area, with a clear User-Agent — a route picture needs a few tiles. The
  public instance is run on donations and has no SLA; `mapTrails.ts` can point at a self-hosted
  instance or a proxy without changing the gauge.
- **Satellite**: imagery from Esri’s public **World Imagery** service (`mapTiles.ts` in the main
  process). Each tile is fetched once, only when a gauge that uses it is shown, and kept in the app’s
  data folder (`map/`) so the same edit plays and exports offline afterwards.

Nothing is uploaded: the requests are for the map at a place, and the place is where the clip was
ridden. A gauge set to **None** draws no map and needs no internet.

The credit each source asks for is drawn on every map (the full lines):

- Trails: *© OpenMapTiles, © OpenStreetMap contributors* (OpenFreeMap data from OpenStreetMap).
- Satellite: *Esri, Maxar, Earthstar Geographics, and the GIS User Community.*

Satellite is used without a map key, under the Esri Master License Agreement. If its usage grows past
what the public service allows, it moves behind an ArcGIS Location Platform key and a small proxy;
the app’s tile fetcher is one file, so only that changes. Trails needs no key; if the public
OpenFreeMap instance is not enough, it can be self-hosted or put behind the same proxy.

## Photos inside the app

The Carbon and Cockpit gauges draw two photos from Unsplash (carbon fibre weave, brushed steel),
used under the Unsplash License, which allows commercial use without credit. Their sources,
photographers and the changes made are in
`apps/desktop/src/renderer/src/assets/gauges/CREDITS.md`.
