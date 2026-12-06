// Diagnostic for a reported clip: how much the picture still shakes, and how subject tracking holds.
//   --selftest-mode=clipshake --selftest-file=<path> --selftest-at=<seconds>
//   optional view: --selftest-yaw= --selftest-pitch= --selftest-roll= --selftest-fov= (default a narrow view)
//   optional tracking: --selftest-vyaw= --selftest-vpitch= --selftest-size= (subject in that view, degrees)
//   or --selftest-wyaw= --selftest-wpitch= (a saved world-track point: reports where it sits in the view)
// Renders 4 s, finds how far the picture moves from frame to frame, and reports the jitter (movement
// minus its own smooth path) in pixels per frame. Writes a strip of frames per run as PNG.
import { TrackDecoder } from '@ace/engine';
import { ReframeRenderer } from '@ace/media360';
import { DEFAULT_LOOK, newClip, type TimelineClip } from '@ace/project';
import { ace } from './api';
import { presentLook, pushClipFrame, worldToClipView } from './frameRender';
import { getMedia, type Media } from './media';
import { sleep } from './sleep';
import { trackSubject } from './tracker';

const S = 1_000_000;
const W = 320, H = 180;

/** Whole-picture shift between two grey frames (brute force over ±R px on the middle). */
function shift(a: Uint8Array, b: Uint8Array, R = 14): [number, number] {
  let best = Infinity, bx = 0, by = 0;
  const x0 = 40, x1 = W - 40, y0 = 30, y1 = H - 30;
  for (let dy = -R; dy <= R; dy++)
    for (let dx = -R; dx <= R; dx++) {
      let sad = 0;
      for (let y = y0; y < y1; y += 2) {
        const ra = y * W, rb = (y + dy) * W + dx;
        for (let x = x0; x < x1; x += 2) sad += Math.abs(a[ra + x]! - b[rb + x]!);
      }
      if (sad < best) { best = sad; bx = dx; by = dy; }
    }
  return [bx, by];
}

/** Renders `clip` at each time; returns jitter and movement (px/frame) and saves a 6-frame strip. */
async function measure(r: ReframeRenderer, canvas: OffscreenCanvas, media: Media, clip: TimelineClip, times: number[], name: string) {
  const read = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
  const strip = new OffscreenCanvas(W * 6, H);
  const sctx = strip.getContext('2d')!;
  const decs = media.tracks.map((t) => new TrackDecoder(media.reader, t));
  decs.forEach((d) => d.seek(times[0]!));
  const greys: Uint8Array[] = [];
  const every = Math.max(1, Math.floor(times.length / 6));
  for (let k = 0; k < times.length; k++) {
    const t = times[k]!;
    let fr: (VideoFrame | null)[] = [];
    for (let i = 0; i < 5000; i++) {
      decs.forEach((d) => void d.pump());
      fr = decs.map((d) => d.frameAt(t));
      if (fr.every(Boolean)) break;
      await sleep(2);
    }
    r.resetHistory();
    const lk = pushClipFrame(r, clip, media, t, fr as VideoFrame[]);
    presentLook(r, { ...lk, motionBlur: 0 });
    await r.idle();
    const bmp = await createImageBitmap(canvas);
    read.drawImage(bmp, 0, 0);
    if (k % every === 0 && k / every < 6) sctx.drawImage(bmp, (k / every) * W, 0);
    bmp.close();
    const px = read.getImageData(0, 0, W, H).data;
    const g = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) g[i] = (px[i * 4]! * 2 + px[i * 4 + 1]! * 5 + px[i * 4 + 2]!) >> 3;
    greys.push(g);
  }
  decs.forEach((d) => d.close());
  const d = greys.slice(1).map((g, i) => shift(greys[i]!, g));
  // Jitter: each step's movement minus the average movement around it (±5 frames).
  let jit = 0, move = 0;
  for (let i = 0; i < d.length; i++) {
    const lo = Math.max(0, i - 5), hi = Math.min(d.length, i + 6);
    let mx = 0, my = 0;
    for (let j = lo; j < hi; j++) { mx += d[j]![0]; my += d[j]![1]; }
    mx /= hi - lo; my /= hi - lo;
    jit += Math.hypot(d[i]![0] - mx, d[i]![1] - my);
    move += Math.hypot(...d[i]!);
  }
  const blob = await strip.convertToBlob({ type: 'image/png' });
  await ace.writeFile(await ace.selftestOut(`clipshake-${name}.png`), new Uint8Array(await blob.arrayBuffer()));
  return { jitterPx: +(jit / d.length).toFixed(2), movePx: +(move / d.length).toFixed(2) };
}

export async function clipShake() {
  const args = (await ace.info()).selftestArgs ?? {};
  const num = (k: string, def: number) => (args[k] !== undefined && Number.isFinite(Number(args[k])) ? Number(args[k]) : def);
  if (!args.file) throw new Error('no --selftest-file given');
  const media = await getMedia(args.file);
  const at = num('at', 0) * S;
  const base: TimelineClip = {
    ...newClip(media.path, media.durationUs, true),
    look: { ...DEFAULT_LOOK, yaw: num('yaw', -45), pitch: num('pitch', -3), roll: num('roll', 25), fov: num('fov', 39) },
  };
  const canvas = new OffscreenCanvas(W, H);
  const r = await ReframeRenderer.create(canvas);
  r.setLayout(media.layout);
  const all = media.tracks[0]!.samples.map((x) => x.timestamp).sort((a, b) => a - b);
  const times = all.filter((t) => t >= at && t < at + 4 * S);
  const out: Record<string, unknown> = {
    file: args.file, at: at / S, frames: times.length,
    coriFit: media.stabilizer.coriFit, hasOrientation: media.stabilizer.hasOrientation,
  };
  for (const level of ['off', 'medium', 'high'] as const) {
    out[level] = await measure(r, canvas, media, { ...base, stabilize: { smoothing: level, horizon: false } }, times, level);
  }

  // View positions are taken without stabilisation, so they mean the same spot of the camera's
  // picture whichever way the stabiliser reads the camera's motion (compare builds with them).
  const clip: TimelineClip = { ...base, stabilize: { smoothing: 'off', horizon: false } };
  if (args.wyaw !== undefined) out.viewOfWorldPoint = worldToClipView(media, clip, times[0]!, num('wyaw', 0), num('wpitch', 0));
  if (args.vyaw !== undefined) {
    // Track the subject from where it sits in the view, for 4 s, then play the tracked view.
    const tclip = { ...clip, inUs: times[0]!, outUs: times[0]! + 4 * S };
    const res = await trackSubject({ clip: tclip, media, startUs: times[0]!, yaw: num('vyaw', 0), pitch: num('vpitch', 0), sizeDeg: num('size', 3) }, () => {}, new AbortController().signal);
    const pts = res.points;
    let jumps = 0;
    for (let i = 1; i < pts.length; i++) if (Math.hypot(pts[i]!.yaw - pts[i - 1]!.yaw, pts[i]!.pitch - pts[i - 1]!.pitch) > 3) jumps++;
    const conf = res.confidence ?? [];
    out.track = {
      points: pts.length,
      lostAfterS: res.lostAt !== undefined ? +((res.lostAt - times[0]!) / S).toFixed(2) : null,
      jumpsOver3deg: jumps,
      meanConfidence: conf.length ? +(conf.reduce((a, b) => a + b, 0) / conf.length).toFixed(1) : null,
    };
    if (pts.length > 1) {
      const tracked: TimelineClip = { ...tclip, stabilize: { smoothing: 'medium', horizon: false }, track: { space: 'world', points: pts, smoothing: 0.25, offsetYaw: 0, offsetPitch: 0, autoZoom: 0 } };
      out.trackedView = await measure(r, canvas, media, tracked, times.filter((t) => t <= pts.at(-1)!.t), 'tracked');
    }
  }
  r.destroy();
  return out;
}
