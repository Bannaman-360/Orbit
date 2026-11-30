// Measuring how the colour of a 360 clip's two lenses differs along the seam (see
// packages/media360/src/seamColor.ts). Done once per clip, in the background, one clip at a time;
// the result is kept with the clip's layout, so preview, export and preview copies all use it.

import { fitSeamColor, seamAngle, streamToDirection, tileOverlap, type Rgb, type SeamSample } from '@ace/media360';
import { framesAt } from './calib';
import type { Media } from './media';

const BW = 12, BH = 16;
/** Moments looked at, as shares of the clip. */
const AT = Array.from({ length: 12 }, (_, i) => 0.04 + (0.92 * i) / 11);

const pending = new WeakMap<Media, Promise<void>>();
let queue: Promise<unknown> = Promise.resolve();

/** Starts measuring (once); resolves when the clip's layout has its seam colour, or none can be had. */
export function seamColorReady(m: Media): Promise<void> {
  if (!m.layout || m.layout.equirect || m.layout.rig || m.tracks.length !== 2 || m.layout.seamColor !== undefined) return Promise.resolve();
  let p = pending.get(m);
  if (!p) {
    p = queue.then(() => measure(m)).catch(() => { if (m.layout) m.layout.seamColor = null; });
    queue = p;
    pending.set(m, p);
  }
  return p;
}

/** The spots both lenses record, at some moments of the clip. */
export async function seamSamples(m: Media): Promise<SeamSample[]> {
  const L = m.layout!, H = L.streamHeight;
  const out: SeamSample[] = [];
  // Keyframes, so each moment costs one picture per lens.
  const keys = m.tracks[0]!.samples.filter((s) => s.isSync).map((s) => s.timestamp).sort((a, b) => a - b);
  const times = [...new Set(AT.map((f) => keys.reduce((best, t) => (Math.abs(t - f * m.durationUs) < Math.abs(best - f * m.durationUs) ? t : best), keys[0] ?? 0)))];
  for (const [moment, t] of times.entries()) {
    const { frames, close } = await framesAt(m, t);
    try {
      for (const tile of L.tiles.filter((q) => q.gap)) {
        const cut = tile.x + (tile.size + tile.gap!) / 2, over = Math.round(tileOverlap(tile)), span = over * 2;
        const c = new OffscreenCanvas(span, H), x = c.getContext('2d', { willReadFrequently: true })!;
        x.drawImage(frames[tile.stream]!, cut - over, 0, span, H, 0, 0, span, H);
        const d = x.getImageData(0, 0, span, H).data;
        const block = (x0: number, y0: number): Rgb => {
          const s: Rgb = [0, 0, 0];
          for (let j = 0; j < BH; j++) for (let i = 0; i < BW; i++) { const k = ((y0 + j) * span + x0 + i) * 4; s[0] += d[k]!; s[1] += d[k + 1]!; s[2] += d[k + 2]!; }
          return s.map((v) => v / (BW * BH * 255)) as Rgb;
        };
        // Left of the cut is the near half; the same place is `over` pixels to the right.
        const nearFront = tile.right[2] < 0;
        for (let y = 8; y + BH < H - 8; y += BH) for (let o = 3; o + BW <= over - 3; o += BW + 4) {
          const dir = streamToDirection(L, tile.stream, cut - over + o + BW / 2, y + BH / 2);
          if (!dir) continue;
          const a = block(o, y), b = block(o + over, y);
          out.push({ angle: seamAngle(dir), front: nearFront ? a : b, back: nearFront ? b : a, moment });
        }
      }
    } finally {
      close();
    }
  }
  return out;
}

async function measure(m: Media) {
  const profile = fitSeamColor(await seamSamples(m));
  if (m.layout) m.layout.seamColor = profile;
}
