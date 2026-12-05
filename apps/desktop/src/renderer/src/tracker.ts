// Subject tracking. Renders a small undistorted view aimed at the subject,
// finds where the subject moved within it (MOSSE correlation tracker), re-aims, and repeats
// for every frame. Because the view is re-aimed each frame the subject always sits near the
// centre of a rectilinear patch, so 360 distortion and wrap-around never get in the way.

import { fitToSelection, type Extent } from './subjectFit';
import { TrackDecoder } from '@ace/engine';
import { cameraRay, effectiveLens, lensForward, Mosse, mulVec, ReframeRenderer, transpose, viewRotation, type Vec3 } from '@ace/media360';
import { DEFAULT_LOOK, NEUTRAL_GRADE, NO_EFFECTS, type Look, type TimelineClip, type TrackPoint } from '@ace/project';
import { clipViewToWorld, presentLook, pushClipFrame, pushWorldView, WORLD_STABILIZE, worldInPicture } from './frameRender';
import { backgroundShift, STILL } from './background';
import type { Media } from './media';

const RAD = Math.PI / 180;

/** Tracker settings (tuned on real footage; adjustable for testing). */
export const TRACKER = {
  /** Patch size, pixels (power of two). */
  N: 128,
  /**
   * 'gray' = brightness only (most accurate on real footage so far); 'rich' adds colour and
   * edge-direction channels (more robust to lighting changes, slower, a little less precise).
   */
  features: 'gray' as 'rich' | 'gray',
  /** How fast the subject's appearance is re-learned (0–1). */
  rate: 0.1,
  /** View width around the subject, as a multiple of its size (room to move between frames). */
  context: 3.5,
  /** Narrowest tracking view (degrees): small subjects still get some room to move. */
  minFov: 12,
  /**
   * Widest tracking view (degrees). Wider makes following less precise on real footage (a
   * moving camera's background takes over), so a subject bigger than maxFov / context is
   * followed by what moves instead while it passes the camera (see `chase`), in a view bent
   * towards an even-angle (fisheye) lens: flat up to `bendFrom`, even-angle from `bendFull`.
   */
  maxFov: 80,
  /** Regular clips: only part of the sphere was recorded, so the view stays flat and narrower. */
  maxFovFlat: 80,
  /** The tracking view starts bending towards fisheye above this (degrees) and is fully even-angle at `bendFull`. */
  bendFrom: 80,
  bendFull: 140,
  /** Aim where the subject is heading before looking (fraction of last step's motion). */
  predict: 0,
  /**
   * Motion channel: difference between this frame and the previous one seen from the same
   * direction. The view is world-steady, so a still background cancels out and only moving
   * things (the subject) remain — the tracker can't settle on background that doesn't move.
   * Weight of the motion channel vs. appearance (0 = off).
   */
  motion: 1,
  /**
   * For a moving subject (movement concentrated in its box, measured over the first frames:
   * inside ÷ outside above `movingFocus`) motion counts this much instead, and each step
   * pulls the aim towards the centre of the movement by `recentre`. On labelled footage of a
   * rider this took tracking from 35/82 to 82/82 points; things fixed to the camera or not
   * moving (focus < 1) need the plain weight above.
   */
  movingMotion: 3,
  movingFocus: 1.6,
  /** The same without motion data (still things measured up to 1.45 there, the rider from 1.58). */
  movingFocusBlind: 1.5,
  recentre: 0.1,
  /**
   * Stronger for the first `recentreStartUs`, so a box started a little off the subject settles
   * onto it before its look is learned. (0.2 all along also did that, but then the view clung to
   * the trees above a rider passing the camera instead of losing them and following what moves.)
   */
  recentreStart: 0.25,
  recentreStartUs: 1_000_000,
  /** Weight of the appearance (brightness) channel. */
  appearance: 1,
  /**
   * Wide search view as a last resort when the narrow view is unsure (see wideSearch).
   * Off: on real footage it never improved tracking (the narrow view already follows fast
   * passes once sizes are tracked) and, used freely, it picked wrong matches.
   */
  wide: false,
  /** Look wide when the narrow view's confidence is below this. */
  wideBelowPsr: 6,
  /** A wide-view match must be this much more confident than the narrow one to be taken. */
  wideMargin: 1.6,
  /** Zoom factors tried when checking the subject's size, and how much of a better one to adopt. */
  scaleSteps: [0.88, 0.94, 1.06, 1.13],
  scaleAdopt: 0.7,
  /**
   * Something racing up to the camera (or away) changes size fast: a rider passing a 360 camera
   * at arm's length goes from 8° to 80° across in a third of a second. When the size changes by
   * more than `zoomFast` (×e per second) or the match gets unsure, the size is checked every step
   * with these bigger steps, and the view keeps zooming at the measured rate before looking.
   */
  zoomFast: 1,
  /** Size change measured over this long (µs). */
  zoomOver: 300_000,
  /** Lost within this long (µs) of coming closer fast: it may be passing the camera. */
  approachHold: 600_000,
  /** The above (fast size changes, wider rescue views) on 360 clips; off = as before (for comparing). */
  closeRange: true,
  scaleStepsFast: [0.72, 0.84, 0.92, 1.09, 1.19, 1.38],
  /** Zoomed-out views tried when the subject is lost (it may have come much closer). */
  rescueZoom: [1.5, 2.2, 3.2],
  /**
   * Passing right by the camera, a moving subject turns from front to side to back within a few
   * frames and swings 100°+ around it: no picture of it stays the same long enough to follow.
   * When it is lost like that, follow what moves instead (in a view `chaseFov` wide around where
   * it was) until it is small again (`relockSize`°) for `relockSteps` steps, then learn its new look.
   */
  chase: true,
  chaseFov: 320,
  relockSize: 22,
  relockSteps: 4,
  /** After that, a subject that stops showing any movement for this long (µs) has gone: chase again (and end if nothing moves). */
  relockStill: 600_000,
  /**
   * While following what moves past the camera: aim at most this far below the top of the
   * movement (degrees), so a subject taller than the view keeps its head in it (0 = the middle of
   * the movement). The followed view at its widest (170°, 16:9) reaches about 48° above and below.
   */
  headRoom: 25,
  /** How much a match where nothing moves still counts (1 = motion doesn't veto at all). */
  priorFloor: 1,
  /**
   * Estimate size from the moving blob. Off: size comes from trying slightly zoomed views and
   * keeping the best match — steadier on real footage (the blob also catches ground streaming
   * past when both riders move).
   */
  blobSize: false,
  /**
   * Measure the outline of what moves around the subject (see subjectFit.ts) when it is clearly
   * the only thing moving: movement inside its box ÷ outside at least this (0 = never). Its size
   * then comes from that outline, not from the zoomed views above.
   */
  extentFocus: 3,
  /** A pixel counts as moving when its brightness changed by more than this (0–255). */
  extentThreshold: 15,
  /**
   * The two pictures compared are at least this far apart (µs); further (up to extentGapMaxUs)
   * while nothing shows up, e.g. a rider going straight away barely changes between frames.
   */
  extentGapUs: 45_000,
  extentGapMaxUs: 250_000,
  /**
   * After a close pass the tracker learns the subject's look again; if it learned the background
   * instead, the outline of what moves shows the subject elsewhere. Two measurements in a row that
   * agree, more than this many outline sizes from the aim, move the tracker back onto it.
   */
  extentReaim: 1,
  /** Fade the background outside the subject's box (strength 0–1; 0 = off). */
  focus: 0.85,
  /** Track every frame when the subject moves faster than this fraction of the view per step (else every other frame on 50/60 fps). */
  fastStep: 0.06,
};

/** Brightness, colour-difference and edge-direction feature channels from an RGBA patch. */
export function features(px: Uint8ClampedArray, N: number, kind: 'rich' | 'gray'): Float64Array[] {
  const n = N * N;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = 0.299 * px[i * 4]! + 0.587 * px[i * 4 + 1]! + 0.114 * px[i * 4 + 2]!;
  if (kind === 'gray') return [g];
  const c1 = new Float64Array(n), c2 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = px[i * 4]!, gr = px[i * 4 + 1]!, b = px[i * 4 + 2]!;
    c1[i] = r - gr;
    c2[i] = (r + gr) / 2 - b;
  }
  // Edge directions: Sobel gradient, magnitude split into 4 unsigned orientation bins.
  const bins = [0, 1, 2, 3].map(() => new Float64Array(n));
  for (let y = 1; y < N - 1; y++)
    for (let x = 1; x < N - 1; x++) {
      const at = (dx: number, dy: number) => g[(y + dy) * N + x + dx]!;
      const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1);
      const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1);
      const m = Math.hypot(gx, gy);
      if (m < 1e-6) continue;
      const th = Math.atan2(gy, gx);
      for (let k = 0; k < 4; k++) bins[k]![y * N + x] = m * Math.max(0, Math.cos(2 * (th - (k * Math.PI) / 4)));
    }
  // A light 3×3 blur makes edge channels tolerant of small shape changes (like HOG cells).
  const blur = (a: Float64Array) => {
    const o = new Float64Array(n);
    for (let y = 1; y < N - 1; y++)
      for (let x = 1; x < N - 1; x++) {
        let s = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += a[(y + dy) * N + x + dx]!;
        o[y * N + x] = s / 9;
      }
    return o;
  };
  return [g, c1, c2, ...bins.map(blur)];
}
/** Below this confidence the subject is probably hidden or lost. */
const LOST_PSR = 5.5;
let N = 64;
/** A search result must be at least this sure to re-acquire a lost subject. */
const REACQUIRE_PSR = 8;
/** How long to keep going without seeing the subject before giving up. */
const COAST_US = 1_000_000;
const wrapDeg = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

/** View direction (yaw/pitch, degrees) of a point on a rendered view of `look`. */
/** The tracking view's lens at a field of view: flat up to `bendFrom`, even-angle from `bendFull`. */
export function trackBend(fov: number): number {
  const u = Math.max(0, Math.min(1, (fov - TRACKER.bendFrom) / (TRACKER.bendFull - TRACKER.bendFrom)));
  return (2 / 3) * u * u * (3 - 2 * u); // (fisheye ⅔ = even-angle lens)
}

export function directionAt(look: Look, aspect: number, nx: number, ny: number): { yaw: number; pitch: number } | null {
  const lens = effectiveLens({ fov: look.fov, fisheye: look.fisheye, autoLens: true });
  const ray = cameraRay(lens.k, lens.fov, aspect, nx, ny);
  if (!ray) return null;
  return toYawPitch(mulVec(viewRotation(look.yaw * RAD, look.pitch * RAD, look.roll * RAD), ray));
}

const dirVec = (a: { yaw: number; pitch: number }): Vec3 => [Math.cos(a.pitch * RAD) * Math.sin(a.yaw * RAD), Math.sin(a.pitch * RAD), Math.cos(a.pitch * RAD) * Math.cos(a.yaw * RAD)];
/** Angle between two directions (degrees). */
const angleBetweenDirs = (a: { yaw: number; pitch: number }, b: { yaw: number; pitch: number }) => {
  const u = dirVec(a), v = dirVec(b);
  return Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]))) / RAD;
};
const toYawPitch = (d: Vec3) => ({ yaw: Math.atan2(d[0], d[2]) / RAD, pitch: Math.asin(Math.max(-1, Math.min(1, d[1]))) / RAD });
/** The direction a share `u` of the way from a to b along the great circle between them. */
const slerpDir = (a: { yaw: number; pitch: number }, b: { yaw: number; pitch: number }, u: number) => {
  const p = dirVec(a), q = dirVec(b);
  const om = Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])));
  if (om < 1e-6) return { ...a };
  const ka = Math.sin((1 - u) * om) / Math.sin(om), kb = Math.sin(u * om) / Math.sin(om);
  return toYawPitch([ka * p[0] + kb * q[0], ka * p[1] + kb * q[1], ka * p[2] + kb * q[2]]);
};

/** Angle in degrees between two view points (for the size of the selection box). */
export function angleBetween(look: Look, aspect: number, a: [number, number], b: [number, number]): number {
  const lens = effectiveLens({ fov: look.fov, fisheye: look.fisheye, autoLens: true });
  const ra = cameraRay(lens.k, lens.fov, aspect, a[0], a[1]);
  const rb = cameraRay(lens.k, lens.fov, aspect, b[0], b[1]);
  if (!ra || !rb) return 20;
  return Math.acos(Math.max(-1, Math.min(1, ra[0] * rb[0] + ra[1] * rb[1] + ra[2] * rb[2]))) / RAD;
}

export interface TrackStart {
  clip: TimelineClip;
  media: Media;
  /** Media time to start tracking from. */
  startUs: number;
  /** Where the subject is, in the clip's own view (as seen on the preview). */
  yaw: number;
  pitch: number;
  /** Angular size of the subject (degrees). */
  sizeDeg: number;
  /** `yaw` / `pitch` are already in the world-steady frame. */
  world?: boolean;
}

export interface TrackOutcome {
  /** The subject's path in the world-steady frame (store as a 'world' track). */
  points: TrackPoint[];
  /** Media time where the subject was lost (tracking stopped early). */
  lostAt?: number;
  /** It was lost because it went out of the recorded picture (regular clips). */
  left?: boolean;
  /** Confidence (PSR) per step, for diagnostics. */
  confidence?: number[];
  /** Raw motion-blob size per step (degrees; -1 = nothing moving), for diagnostics. */
  blobs?: number[];
  /** While following what moves past the camera: middle → top of the movement per step ('t:yaw/pitch→yaw/pitch'), for diagnostics. */
  tops?: string[];
  /** How often the wide view was searched / its result taken, for diagnostics. */
  wide?: { searched: number; taken: number };
  /** Movement inside the box ÷ outside it at the start, for diagnostics. */
  motionFocus?: number;
  probe?: number[];
  /** Outlines of what moved, as measured (see subjectFit.ts), for diagnostics. */
  extents?: Extent[];
  /** The selection ÷ the outline of what moves (1 ≈ the whole subject); unset = sizes as tracked. */
  fitRatio?: number;
  /** Times the outline of what moves put the tracker back onto the subject, for diagnostics. */
  reaims?: number;
  cancelled?: boolean;
}

export async function trackSubject(s: TrackStart, onProgress: (fraction: number) => void, signal: AbortSignal, debugPatches?: Float64Array[]): Promise<TrackOutcome> {
  const { clip, media } = s;
  N = TRACKER.N;
  const canvas = new OffscreenCanvas(N, N);
  const r = await ReframeRenderer.create(canvas);
  r.setLayout(media.layout);
  const read = new OffscreenCanvas(N, N).getContext('2d', { willReadFrequently: true })!;
  const decs = media.tracks.map((t) => new TrackDecoder(media.reader, t));
  // ~30 tracking steps per second is plenty for slow subjects (halves the work on 60 fps
  // footage); when the subject moves fast, every frame is tracked so it stays in view.
  const every = media.fps > 45 ? 2 : 1;
  const all = media.tracks[0]!.samples.map((x) => x.timestamp).sort((a, b) => a - b);
  const first = all.findIndex((t) => t >= s.startUs - 1);
  // One frame before the start too: the motion channel needs a previous frame to compare with.
  const times = all.slice(Math.max(0, first - (TRACKER.motion > 0 ? 1 : 0))).filter((t) => t < clip.outUs);
  const warmup = TRACKER.motion > 0 && first > 0 ? 1 : 0;
  decs.forEach((d) => { d.maxAhead = 6; d.seek(times[0] ?? s.startUs); });

  let { yaw, pitch } = s.world ? { yaw: s.yaw, pitch: s.pitch } : clipViewToWorld(media, clip, times[0] ?? s.startUs, s.yaw, s.pitch);
  // Regular clips only recorded part of the sphere.
  const flat = !!media.lens;
  /** Nothing is known about how the camera moved. */
  const blind = !media.stabilizer.hasOrientation;
  const placeAt = (t: number) => (flat ? worldInPicture(media, clip, t) : null);
  const widest = flat ? TRACKER.maxFovFlat : TRACKER.maxFov;
  /** Ready for subjects that race up to the camera (360 clips; see TRACKER.zoomFast). */
  const close = !flat && TRACKER.closeRange;
  /** The tracking view aimed at (y, p), `f` degrees wide (bent towards fisheye when wide). */
  const viewLook = (y: number, p: number, f: number): Look => ({ ...DEFAULT_LOOK, yaw: y, pitch: p, roll: 0, fov: f, fisheye: flat ? 0 : trackBend(f) });
  /** Image radius of the view's edge for its lens (pixels per radian in the middle = (n/2) / this). */
  const edgeR = (f: number) => { const l = effectiveLens({ fov: f, fisheye: flat ? 0 : trackBend(f), autoLens: true }); return lensForward(l.k, (l.fov * RAD) / 2); };
  /** Whether a direction is inside the recorded picture (always, for 360 clips). */
  const recorded = (t: number, y: number, p: number) => { const q = placeAt(t)?.(y, p); return !q || (q.inside && Math.abs(q.x) < 0.985 && Math.abs(q.y) < 0.985); };
  /** Pixels of an n×n view that show nothing recorded (null = every one does). */
  const missing = (t: number, y: number, p: number, f: number, n: number): Uint8Array | null => {
    const at = placeAt(t);
    if (!at) return null;
    const G = 32, cell = n / G, out = new Uint8Array(G * G);
    let any = false;
    const look = viewLook(y, p, f);
    const test = (gx: number, gy: number) => {
      const d = directionAt(look, 1, ((gx + 0.5) / G) * 2 - 1, 1 - ((gy + 0.5) / G) * 2);
      return !d || !at(d.yaw, d.pitch).inside;
    };
    for (let k = 0; k < G; k++) for (const [gx, gy] of [[k, 0], [k, G - 1], [0, k], [G - 1, k]] as const) if (test(gx, gy)) any = true;
    if (!any) return null;
    for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) if (test(gx, gy)) out[gy * G + gx] = 1;
    // One cell of margin, so no sliver of the border is left.
    const mask = new Uint8Array(n * n);
    for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
      let hit = 0;
      for (let dy = -1; dy <= 1 && !hit; dy++) for (let dx = -1; dx <= 1; dx++) if (out[Math.max(0, Math.min(G - 1, gy + dy)) * G + Math.max(0, Math.min(G - 1, gx + dx))]) { hit = 1; break; }
      if (hit) for (let yy = Math.floor(gy * cell); yy < (gy + 1) * cell; yy++) mask.fill(1, yy * n + Math.floor(gx * cell), yy * n + Math.ceil((gx + 1) * cell));
    }
    return mask;
  };
  /** Share of the subject's box (middle of a view) that was recorded. */
  const boxSeen = (mask: Uint8Array | null, f: number): number => {
    if (!mask) return 1;
    const h = Math.max(3, Math.round(((sizeEst / f) * N) / 2)), m = N / 2;
    let seen = 0, all = 0;
    for (let yy = Math.max(0, m - h); yy < Math.min(N, m + h); yy++) for (let xx = Math.max(0, m - h); xx < Math.min(N, m + h); xx++) { all++; if (!mask[yy * N + xx]) seen++; }
    return seen / Math.max(1, all);
  };
  let lastMask: Uint8Array | null = null;
  let fov = Math.max(TRACKER.minFov, Math.min(widest, s.sizeDeg * TRACKER.context));
  // The tracking view keeps the subject at a constant share of itself, so its width tells us
  // the subject's size: size = sizeDeg × fov / fov₀.
  const fov0 = fov;
  /** Current estimate of the subject's size (degrees across). */
  let sizeEst = s.sizeDeg;
  const sizeNow = () => sizeEst;
  /**
   * Size from the motion channel: the moving pixels near the centre form a blob whose spread
   * follows the subject's size. Calibrated against the user's box on the first measurements.
   */
  let blobToSize: number | null = null;
  const calib: number[] = [];
  const blobSize = (m: Float64Array, f: number): number | null => {
    let max = 0;
    for (let i = 0; i < m.length; i++) if (m[i]! > max) max = m[i]!;
    if (max < 6) return null; // nothing clearly moving
    const thr = max * 0.3, half = N / 2, lim = N * 0.45;
    let w = 0, sx = 0, sy = 0;
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        if (Math.abs(x - half) > lim || Math.abs(y - half) > lim) continue;
        const v = m[y * N + x]! - thr;
        if (v <= 0) continue;
        w += v; sx += v * x; sy += v * y;
      }
    if (w <= 0) return null;
    const cx = sx / w, cy = sy / w;
    let vx = 0, vy = 0;
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        if (Math.abs(x - half) > lim || Math.abs(y - half) > lim) continue;
        const v = m[y * N + x]! - thr;
        if (v <= 0) continue;
        vx += v * (x - cx) ** 2; vy += v * (y - cy) ** 2;
      }
    const spreadPx = Math.sqrt(Math.sqrt(vx / w) * Math.sqrt(vy / w));
    if (spreadPx < 0.8) return null;
    return (spreadPx * f) / N; // degrees
  };
  const updateSize = (patch: Float64Array[]) => {
    if (TRACKER.motion <= 0 || !TRACKER.blobSize) return false;
    const b = blobSize(patch[patch.length - 1]!, fov);
    blobLog?.push(b === null ? -1 : +b.toFixed(1));
    if (b === null) return false;
    if (blobToSize === null) {
      // Calibrate against the user's box from the median of the first measurements.
      calib.push(b);
      if (calib.length >= 8) blobToSize = s.sizeDeg / [...calib].sort((x, y) => x - y)[calib.length >> 1]!;
      return false;
    }
    const measured = Math.max(1, Math.min(150, b * blobToSize));
    // Smooth, and never jump more than 25% per step (one noisy frame can't yank the zoom).
    const ratio = Math.max(0.8, Math.min(1.25, measured / sizeEst));
    sizeEst *= ratio ** 0.35;
    fov = Math.max(TRACKER.minFov, Math.min(widest, sizeEst * TRACKER.context));
    return true;
  };
  // The subject fills about 1/context of the view; weight that part (see Mosse `target`).
  const mosse = new Mosse(N, TRACKER.rate, N / 16, 0.1, TRACKER.focus > 0 ? Math.min(1, (s.sizeDeg / fov) * 1.3) : 0, 1 - TRACKER.focus);
  const nApp = TRACKER.features === 'rich' ? 7 : 1;
  mosse.weights = [...Array(nApp).fill(TRACKER.appearance), ...(TRACKER.motion > 0 ? [TRACKER.motion] : [])];
  // Motion keeps its real strength: a still subject gives an empty channel, not amplified noise.
  // ~12 grey levels of change counts as "clearly moving".
  if (TRACKER.motion > 0) mosse.fixedScale[nApp] = 12;
  /** How concentrated movement is in the subject's box (see the probe below). */
  let motionFocus = 0;
  let moving = false;
  const points: TrackPoint[] = [];
  const confidence: number[] = [];
  let step = 0;
  let motionSized = false;
  let lastPsr = 99, wideUsed = 0, wideTaken = 0;
  const blobLog: number[] | undefined = debugPatches ? [] : undefined;
  const topLog: string[] = [];
  let vel = { yaw: 0, pitch: 0 };
  /** How fast the subject's size is changing (natural log per second), smoothed. */
  let zoomRate = 0;
  /** Until when it counts as coming closer fast (the size check can lag behind once it is very close). */
  let approachUntil = -Infinity;
  const setFov = (f: number) => { fov = Math.max(TRACKER.minFov, Math.min(widest, f)); sizeEst = (s.sizeDeg * fov) / fov0; };
  let coastStart: { index: number; t: number } | null = null;

  // A bare clip in the world-steady frame (head turns already removed using the camera's
  // motion data), neutral colour, no effects, no blur. The tracker then only has to follow
  // the subject's own motion, and the path works with any stabilisation setting.
  const bare: TimelineClip = { ...clip, keyframes: [], track: undefined, stabilize: WORLD_STABILIZE };
  type Prev = { gray: Float64Array; yaw: number; pitch: number; fov: number; step: number; mask: Uint8Array | null };
  /** Renders an n×n view and returns its feature channels (+ motion vs. `pv`, same size). */
  const renderView = async (
    rend: ReframeRenderer, cnv: OffscreenCanvas, rd: OffscreenCanvasRenderingContext2D, n: number,
    t: number, frames: VideoFrame[], y: number, p: number, f: number, pv: Prev | null,
  ): Promise<Float64Array[]> => {
    rend.resetHistory();
    if (flat) pushWorldView(rend, clip, media, t, frames, { yaw: y, pitch: p, fov: f });
    else pushClipFrame(rend, { ...bare, look: { ...viewLook(y, p, f), grade: NEUTRAL_GRADE, fx: NO_EFFECTS } }, media, t, frames);
    presentLook(rend, { ...DEFAULT_LOOK, grade: NEUTRAL_GRADE, fx: NO_EFFECTS, motionBlur: 0 });
    const bmp = await createImageBitmap(cnv);
    rd.drawImage(bmp, 0, 0);
    bmp.close();
    const chans = features(rd.getImageData(0, 0, n, n).data, n, TRACKER.features);
    if (TRACKER.motion <= 0 && !flat) return chans;
    // Motion channel against the previous frame, seen from (approximately) the same direction.
    const g = chans[0]!;
    // Nothing recorded there: neither an edge to hold on to nor something that moves.
    const mask = (lastMask = missing(t, y, p, f, n));
    if (mask) {
      for (const ch of chans) {
        let sum = 0, cnt = 0;
        for (let i = 0; i < n * n; i++) if (!mask[i]) { sum += ch[i]!; cnt++; }
        const mean = cnt ? sum / cnt : 0;
        for (let i = 0; i < n * n; i++) if (mask[i]) ch[i] = mean;
      }
    }
    const motion = new Float64Array(n * n);
    if (pv) {
      const pxPerDeg = (n / 2 / edgeR(f)) * RAD;
      const sx = Math.round(wrapDeg(y - pv.yaw) * Math.cos(p * RAD) * pxPerDeg);
      const sy = Math.round(-(p - pv.pitch) * pxPerDeg);
      // (Pixels per degree in the middle of the previous view ÷ this one's.)
      const scale = flat || (trackBend(pv.fov) === 0 && trackBend(f) === 0) ? pv.fov / f : edgeR(pv.fov) / edgeR(f);
      // No motion data: the camera's own movement shows as everything moving. Take it out.
      let bg = STILL;
      if (blind) {
        const back = new Float64Array(n * n), backMask = pv.mask ? new Uint8Array(n * n) : null;
        for (let yy = 0; yy < n; yy++)
          for (let xx = 0; xx < n; xx++) {
            const px = Math.round((xx - n / 2 + sx) / scale + n / 2), py = Math.round((yy - n / 2 + sy) / scale + n / 2);
            const at = Math.min(n - 1, Math.max(0, py)) * n + Math.min(n - 1, Math.max(0, px));
            back[yy * n + xx] = pv.gray[at]!;
            if (backMask) backMask[yy * n + xx] = px < 0 || py < 0 || px >= n || py >= n || pv.mask![at] ? 1 : 0;
          }
        bg = backgroundShift(g, back, n, Math.min(n * 0.3, ((sizeEst / f) * n) / 2 + 4), mask, backMask);
      }
      const mid = (n - 1) / 2;
      for (let yy = 0; yy < n; yy++)
        for (let xx = 0; xx < n; xx++) {
          // Where this pixel was in the previous view (shift for the aim change, scale for zoom).
          const ux = xx - mid, uy = yy - mid;
          const bx = xx + bg.dx + bg.a * ux - bg.b * uy, by = yy + bg.dy + bg.b * ux + bg.a * uy;
          const px = Math.round((bx - n / 2 + sx) / scale + n / 2), py = Math.round((by - n / 2 + sy) / scale + n / 2);
          if (blind && (px < 0 || py < 0 || px >= n || py >= n)) continue;
          const at = Math.min(n - 1, Math.max(0, py)) * n + Math.min(n - 1, Math.max(0, px));
          if (mask?.[yy * n + xx] || pv.mask?.[at]) continue;
          const v = pv.gray[at]!;
          motion[yy * n + xx] = Math.abs(g[yy * n + xx]! - v);
        }
    }
    // Light blur: one solid blob per moving thing, not edge speckle.
    const blurred = new Float64Array(n * n);
    for (let yy = 1; yy < n - 1; yy++)
      for (let xx = 1; xx < n - 1; xx++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += motion[(yy + dy) * n + xx + dx]!;
        blurred[yy * n + xx] = sum / 9;
      }
    return [...chans, blurred];
  };
  const patchAt = (t: number, frames: VideoFrame[], y: number, p: number, f: number) => renderView(r, canvas, read, N, t, frames, y, p, f, prev);

  // --- Wide search view: twice the angle and twice the pixels (same detail per degree, so the
  // same filter recognises the subject), searched in overlapping N×N sections. Used when the
  // subject moves fast or the narrow view is unsure, so fast subjects don't escape the view.
  const NW = N * 2;
  const wideCanvas = new OffscreenCanvas(NW, NW);
  const wideR = await ReframeRenderer.create(wideCanvas);
  wideR.setLayout(media.layout);
  const wideRead = new OffscreenCanvas(NW, NW).getContext('2d', { willReadFrequently: true })!;
  let prevWide: Prev | null = null;
  const crop = (ch: Float64Array, ox: number, oy: number) => {
    const out = new Float64Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) out[y * N + x] = ch[(oy + y) * NW + ox + x]!;
    return out;
  };
  /** Best match in a wide view around (y, p): direction and confidence. */
  const wideSearch = async (t: number, frames: VideoFrame[], y: number, p: number) => {
    const fw = Math.min(150, fov * 2);
    const pv = prevWide && step - prevWide.step <= 3 ? prevWide : null;
    const chans = await renderView(wideR, wideCanvas, wideRead, NW, t, frames, y, p, fw, pv);
    prevWide = { gray: chans[0]!, yaw: y, pitch: p, fov: fw, step, mask: null };
    let best: { yaw: number; pitch: number; psr: number } | null = null;
    for (const oy of [0, N / 2, N]) for (const ox of [0, N / 2, N]) {
      const res = mosse.find(chans.map((c) => crop(c, ox, oy)));
      const px = ox + N / 2 + res.dx, py = oy + N / 2 + res.dy;
      const d = directionAt(viewLook(y, p, fw), 1, (px - NW / 2) / (NW / 2), -(py - NW / 2) / (NW / 2));
      if (d && (!best || res.psr > best.psr)) best = { ...d, psr: res.psr };
    }
    return best;
  };

  /**
   * "Where is something moving" weights for the response: a blurred, normalised motion map
   * with a small floor. Null when nothing in view is clearly moving (still subject).
   */
  const motionPrior = (patch: Float64Array[]): Float64Array | null => {
    if (TRACKER.motion <= 0 || !prev || TRACKER.priorFloor >= 1) return null;
    const m = patch[patch.length - 1]!;
    let max = 0;
    for (let i = 0; i < m.length; i++) if (m[i]! > max) max = m[i]!;
    if (max < 8) return null;
    // Spread each moving pixel over a few pixels so the subject's whole area counts.
    const r = 3, out = new Float64Array(N * N);
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        let s0 = 0, c = 0;
        for (let dy = -r; dy <= r; dy += 1) {
          const yy = y + dy;
          if (yy < 0 || yy >= N) continue;
          for (let dx = -r; dx <= r; dx += 1) {
            const xx = x + dx;
            if (xx < 0 || xx >= N) continue;
            s0 += m[yy * N + xx]!; c++;
          }
        }
        out[y * N + x] = s0 / c;
      }
    let omax = 0;
    for (let i = 0; i < out.length; i++) if (out[i]! > omax) omax = out[i]!;
    const fl = TRACKER.priorFloor;
    for (let i = 0; i < out.length; i++) out[i] = fl + (1 - fl) * Math.sqrt(out[i]! / omax);
    return out;
  };
  // --- Chasing what moves (see TRACKER.chase).
  type Chase = { yaw: number; pitch: number; prev: Prev | null; seen: number; last: { yaw: number; pitch: number } | null };
  let chase: Chase | null = null;
  /** Re-learned after a chase: since when nothing has moved where it is aimed (null = it moves). */
  let relocked = false, stillSince: number | null = null, activity = 1;
  /** Pixel of a direction in an n×n view (null = behind it). */
  const pixelOf = (lk: Look, n: number, y: number, p: number): [number, number] | null => {
    const l = effectiveLens({ fov: lk.fov, fisheye: lk.fisheye, autoLens: true });
    const c = mulVec(transpose(viewRotation(lk.yaw * RAD, lk.pitch * RAD, 0)), [Math.cos(p * RAD) * Math.sin(y * RAD), Math.sin(p * RAD), Math.cos(p * RAD) * Math.cos(y * RAD)]);
    const th = Math.acos(Math.max(-1, Math.min(1, c[2])));
    if (th * 2 > (l.fov * RAD) * 0.999) return null;
    const rr = lensForward(l.k, th) / lensForward(l.k, (l.fov * RAD) / 2), ph = Math.atan2(c[1], c[0]);
    return [n / 2 + rr * Math.cos(ph) * (n / 2), n / 2 - rr * Math.sin(ph) * (n / 2)];
  };
  /**
   * Looks for the moving subject in the wide chase view: the movement nearest to where it should
   * be. Null when nothing clearly moves there, or when everything moves (the camera itself).
   */
  const chaseLook = async (c: Chase, t: number, frames: VideoFrame[], guess: { yaw: number; pitch: number }) => {
    const f = TRACKER.chaseFov, lk = viewLook(c.yaw, c.pitch, f);
    const chans = await renderView(r, canvas, read, N, t, frames, c.yaw, c.pitch, f, c.prev);
    const had = c.prev;
    c.prev = { gray: chans[0]!, yaw: c.yaw, pitch: c.pitch, fov: f, step, mask: null };
    if (!had) return null;
    const m = chans[chans.length - 1]!;
    let max = 0;
    for (let i = 0; i < m.length; i++) if (m[i]! > max) max = m[i]!;
    if (max < 10) return null;
    const at = pixelOf(lk, N, guess.yaw, guess.pitch) ?? [N / 2, N / 2];
    const thr = max * 0.25;
    // Centre of the movement near the guess, then again more tightly around that.
    let cx = at[0], cy = at[1];
    for (const sigma of [N / 4, N / 8]) {
      let w = 0, sx = 0, sy = 0;
      for (let yy = 0; yy < N; yy++) for (let xx = 0; xx < N; xx++) {
        const v = m[yy * N + xx]! - thr;
        if (v <= 0) continue;
        const g = v * Math.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * sigma * sigma));
        w += g; sx += g * xx; sy += g * yy;
      }
      if (w <= 0) return null;
      cx = sx / w; cy = sy / w;
    }
    // Its spread gives its size; movement must be concentrated there, not everywhere.
    let w = 0, vx = 0, vy = 0, inS = 0, inC = 0, outS = 0, outC = 0;
    for (let yy = 0; yy < N; yy++) for (let xx = 0; xx < N; xx++) {
      const v = m[yy * N + xx]! - thr;
      if (v <= 0) continue;
      const g = v * Math.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * (N / 8) ** 2));
      w += g; vx += g * (xx - cx) ** 2; vy += g * (yy - cy) ** 2;
    }
    const spread = Math.sqrt((vx + vy) / 2 / Math.max(1e-9, w));
    for (let yy = 0; yy < N; yy++) for (let xx = 0; xx < N; xx++) {
      const d = Math.hypot(xx - cx, yy - cy), v = m[yy * N + xx]!;
      if (d <= 2 * spread + 2) { inS += v; inC++; } else { outS += v; outC++; }
    }
    if (inS / Math.max(1, inC) < 3 * Math.max(0.5, outS / Math.max(1, outC))) return null;
    let d = directionAt(lk, 1, (cx - N / 2) / (N / 2), -(cy - N / 2) / (N / 2));
    // (The movement covers where it was and where it is now: take the step out of its size.)
    const smear = c.last && d ? angleBetweenDirs(c.last, d) : 0;
    // Right by the camera the subject is taller than any view, and the middle of the movement is
    // the legs and bike (they move most): aim no further than `headRoom` below its top instead,
    // so the head and body stay in the picture and only the lowest part is left out.
    if (d && TRACKER.headRoom > 0) {
      const band = 2 * spread + 2;
      let total = 0;
      const rows = new Float64Array(N), rowX = new Float64Array(N);
      for (let yy = 0; yy < N; yy++) for (let xx = 0; xx < N; xx++) {
        const v = m[yy * N + xx]! - thr / 2;
        if (v <= 0 || Math.abs(xx - cx) > band || Math.abs(yy - cy) > 2 * band) continue;
        rows[yy] = rows[yy]! + v; rowX[yy] = rowX[yy]! + v * xx; total += v;
      }
      // The top: where the highest 3% of the movement ends.
      let acc = 0, ty = -1;
      for (let yy = 0; yy < N && ty < 0; yy++) { acc += rows[yy]!; if (acc >= total * 0.03) ty = yy; }
      if (ty >= 0 && ty < cy) {
        let w = 0, sx = 0;
        for (let yy = ty; yy <= Math.min(N - 1, ty + 2); yy++) { w += rows[yy]!; sx += rowX[yy]!; }
        const top = directionAt(lk, 1, (w > 0 ? sx / w - N / 2 : cx - N / 2) / (N / 2), -(ty - N / 2) / (N / 2));
        const span = top ? angleBetweenDirs(top, d) : 0;
        if (top) topLog.push(`${(t / 1e6).toFixed(2)}:${d.yaw.toFixed(0)}/${d.pitch.toFixed(0)}→${top.yaw.toFixed(0)}/${top.pitch.toFixed(0)}`);
        if (top && span > TRACKER.headRoom) d = slerpDir(top, d, TRACKER.headRoom / span);
      }
    }
    return d && { ...d, size: Math.max(3, Math.min(150, 4 * spread * (f / N) - smear)) };
  };

  /** The previous step's final patch (brightness) and where it was aimed. */
  let prev: Prev | null = null;
  const remember = (patch: Float64Array[], y: number, p: number, f: number) => {
    prev = { gray: patch[0]!, yaw: y, pitch: p, fov: f, step, mask: lastMask };
  };
  /** Moves the aim to where (dx, dy) pixels of the current patch point. */
  const reaim = (dx: number, dy: number) => {
    const d = directionAt(viewLook(yaw, pitch, fov), 1, dx / (N / 2), -dy / (N / 2));
    if (d) ({ yaw, pitch } = d);
  };

  /** Found it again: replace the guessed stretch with a straight line between the last sure point and this one. */
  const endCoast = (t: number) => {
    if (!coastStart) return;
    const a0 = points[coastStart.index - 1];
    if (a0) {
      for (let k = coastStart.index; k < points.length; k++) {
        const f = (points[k]!.t - a0.t) / (t - a0.t);
        points[k] = { t: points[k]!.t, yaw: a0.yaw + wrapDeg(yaw - a0.yaw) * f, pitch: a0.pitch + (pitch - a0.pitch) * f, size: (a0.size ?? sizeEst) * (sizeEst / (a0.size ?? sizeEst)) ** f };
      }
    }
    coastStart = null;
  };
  /** Not seen for COAST_US: tracking ends where it was last seen. */
  const lostResult = (t: number) => {
    const cs = coastStart!;
    const last = points[cs.index - 1] ?? points[0]!;
    const spot = placeAt(last.t)?.(last.yaw, last.pitch);
    const left = !!spot && (Math.abs(spot.x) > 0.85 || Math.abs(spot.y) > 0.85 || !recorded(t, yaw, pitch));
    return finish({ left, points: points.slice(0, cs.index), lostAt: cs.t, confidence, blobs: blobLog, tops: topLog, wide: { searched: wideUsed, taken: wideTaken }, motionFocus, probe: probeLog });
  };
  // --- The outline of what moves (see subjectFit.ts): the same view at two moments, compared.
  /** Points that keep the tracker's own values (following what moves past the camera, or guessed while lost). */
  const keptIdx = new Set<number>();
  const extents: Extent[] = [];
  /** The first picture of a pair: where it was aimed and how wide. */
  let mBase: { t: number; i: number; y: number; p: number; f: number; gray: Float64Array } | null = null;
  /** Size of the outline last measured (sets how wide the next view is). */
  let mSize = s.sizeDeg;
  let mGap = TRACKER.extentGapUs;
  const measuring = () => TRACKER.extentFocus > 0 && TRACKER.motion > 0 && moving && motionFocus >= TRACKER.extentFocus;
  const grayAt = async (t: number, fr: VideoFrame[], y: number, p: number, f: number) => {
    const keep = lastMask;
    const g = (await renderView(r, canvas, read, N, t, fr, y, p, f, null))[0]!;
    lastMask = keep;
    return g;
  };
  const measure = async (t: number, fr: VideoFrame[], i: number) => {
    if (!mBase) {
      // (After a close pass, at least as wide as the tracking view: the subject may be anywhere in it.)
      const f = Math.max(16, Math.min(120, Math.max(4 * mSize, relocked && TRACKER.extentReaim > 0 ? fov : 0)));
      mBase = { t, i, y: yaw, p: pitch, f, gray: await grayAt(t, fr, yaw, pitch, f) };
      return;
    }
    if (t - mBase.t < mGap) return;
    const b = mBase;
    mBase = null;
    const g = await grayAt(t, fr, b.y, b.p, b.f);
    const e = outlineOf(g, b.gray);
    if (e === 'clipped') { mSize = Math.min(60, mSize * 1.6); return; }
    // Nothing moved enough: compare pictures further apart, in a narrower view.
    if (!e) { mGap = Math.min(TRACKER.extentGapMaxUs, mGap * 1.5); mSize = Math.max(2, mSize * 0.85); return; }
    mGap = Math.max(TRACKER.extentGapUs, mGap * 0.85);
    const lk = viewLook(b.y, b.p, b.f);
    const at = (x: number, y: number) => directionAt(lk, 1, ((x + 0.5) / N) * 2 - 1, 1 - ((y + 0.5) / N) * 2);
    const cx = (e.x0 + e.x1) / 2, cy = (e.y0 + e.y1) / 2;
    const l = at(e.x0 - 0.5, cy), rr = at(e.x1 + 0.5, cy), tp = at(cx, e.y0 - 0.5), bt = at(cx, e.y1 + 0.5), mid = at(cx, cy);
    if (!l || !rr || !tp || !bt || !mid) return;
    // The outline covers where it was and where it is now: take the step in between out of it.
    const from = points[b.i] ?? { yaw: b.y, pitch: b.p };
    const sx = Math.abs(wrapDeg(yaw - from.yaw)) * Math.cos(pitch * RAD), sy = Math.abs(pitch - from.pitch);
    const w0 = angleBetweenDirs(l, rr), h0 = angleBetweenDirs(tp, bt);
    const w = Math.max(0.5 * w0, w0 - sx), h = Math.max(0.5 * h0, h0 - sy);
    extents.push({ i, t, w, h, yaw: mid.yaw, pitch: mid.pitch });
    mSize = Math.max(2, Math.min(40, Math.max(w, h)));
    const E = Math.max(3, w, h);
    if (relocked && TRACKER.extentReaim > 0 && angleBetweenDirs(mid, { yaw, pitch }) > TRACKER.extentReaim * E) {
      if (reaimAt && angleBetweenDirs(reaimAt, mid) < E) {
        // Learn the subject's look again where it really is.
        yaw = mid.yaw; pitch = mid.pitch;
        vel = { yaw: 0, pitch: 0 };
        sizeEst = E;
        fov = Math.max(TRACKER.minFov, Math.min(widest, E * TRACKER.context));
        prev = null;
        const p0 = await patchAt(t, fr, yaw, pitch, fov);
        mosse.init(p0);
        remember(p0, yaw, pitch, fov);
        reaimAt = null;
        reaims++;
      } else reaimAt = mid;
    } else reaimAt = null;
  };
  let reaimAt: { yaw: number; pitch: number } | null = null, reaims = 0;
  /** Pixels in the box (x0…x1, y0…y1) of what moved, joined to the middle of the view. */
  const outlineOf = (a: Float64Array, b: Float64Array): { x0: number; x1: number; y0: number; y1: number } | 'clipped' | null => {
    const n = N, m = new Uint8Array(n * n), grown = new Uint8Array(n * n);
    for (let k = 0; k < m.length; k++) m[k] = Math.abs(a[k]! - b[k]!) > TRACKER.extentThreshold ? 1 : 0;
    // Grown a little, so the parts of one rider (helmet, arms, wheels) join up.
    const R = 2;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y * n + x])
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < n && xx >= 0 && xx < n) grown[yy * n + xx] = 1;
      }
    let seed = -1, best = n / 3;
    for (let k = 0; k < grown.length; k++) if (grown[k]) { const d = Math.hypot((k % n) - n / 2, Math.floor(k / n) - n / 2); if (d < best) { best = d; seed = k; } }
    if (seed < 0) return null;
    const seen = new Uint8Array(n * n), stack = [seed];
    seen[seed] = 1;
    let x0 = n, x1 = -1, y0 = n, y1 = -1, count = 0;
    while (stack.length) {
      const k = stack.pop()!, x = k % n, y = (k - x) / n;
      if (m[k]) { count++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      if (x > 0 && !seen[k - 1] && grown[k - 1]) { seen[k - 1] = 1; stack.push(k - 1); }
      if (x < n - 1 && !seen[k + 1] && grown[k + 1]) { seen[k + 1] = 1; stack.push(k + 1); }
      if (y > 0 && !seen[k - n] && grown[k - n]) { seen[k - n] = 1; stack.push(k - n); }
      if (y < n - 1 && !seen[k + n] && grown[k + n]) { seen[k + n] = 1; stack.push(k + n); }
    }
    if (count < 6 || x1 < x0) return null;
    if (x0 <= 1 || y0 <= 1 || x1 >= n - 2 || y1 >= n - 2) return 'clipped';
    return { x0, x1, y0, y1 };
  };
  /** The path fitted to the selection (sizes from the measured outlines), before it is handed back. */
  const finish = (o: TrackOutcome): TrackOutcome => {
    const fit = fitToSelection(o.points, extents, s.sizeDeg, (i) => keptIdx.has(i));
    return { ...o, points: fit.points, extents, fitRatio: fit.ratio, reaims };
  };
  let probeLog: number[] = [];
  const framesFor = async (t: number): Promise<VideoFrame[]> => {
    for (let tries = 0; ; tries++) {
      for (const d of decs) void d.pump();
      const frames = decs.map((d) => d.frameAt(t));
      if (frames.every(Boolean)) return frames as VideoFrame[];
      if (tries > 3000) throw new Error(`Decoding stalled at ${(t / 1e6).toFixed(2)}s`);
      await Promise.race(decs.map((d) => d.nextFrame(20))); // (waits for the next picture, not a fixed nap)
    }
  };

  try {
    // Probe: over the first few frames, is the box what moves, or does everything move?
    if (TRACKER.motion > 0 && times.length > 8) {
      let inS = 0, inC = 0, outS = 0, outC = 0;
      const rad = Math.max(2, ((s.sizeDeg / fov) * N) / 2);
      for (let k = 0; k < 6; k++) {
        const fr = await framesFor(times[k]!);
        const pt = await patchAt(times[k]!, fr, yaw, pitch, fov);
        if (prev) {
          const m = pt[pt.length - 1]!;
          for (let y = 2; y < N - 2; y++) for (let x = 2; x < N - 2; x++) {
            const d = Math.hypot(x - N / 2, y - N / 2);
            if (d <= rad) { inS += m[y * N + x]!; inC++; } else if (d > rad * 1.3) { outS += m[y * N + x]!; outC++; }
          }
        }
        remember(pt, yaw, pitch, fov);
      }
      const inMean = inS / Math.max(1, inC);
      motionFocus = inC && outC ? inS / inC / Math.max(0.5, outS / outC) : 0;
      moving = inMean > 1.5 && motionFocus > (blind ? TRACKER.movingFocusBlind : TRACKER.movingFocus);
      if (moving) mosse.weights[nApp] = TRACKER.movingMotion;
      probeLog = [inS / Math.max(1, inC), outS / Math.max(1, outC)];
      prev = null;
      decs.forEach((d) => d.seek(times[0]!));
    }
    for (let i = 0; i < times.length; i++) {
      if (signal.aborted) return finish({ points, cancelled: true });
      const t = times[i]!;
      const fast = Math.hypot(vel.yaw, vel.pitch) > fov * TRACKER.fastStep;
      if (i > warmup && (i - warmup) % every !== 0 && !fast && !coastStart && !chase) continue;
      step++;
      const fr = await framesFor(t);
      if (i < warmup) {
        remember(await patchAt(t, fr, yaw, pitch, fov), yaw, pitch, fov);
        continue;
      }
      if (i === warmup) {
        const p0 = await patchAt(t, fr, yaw, pitch, fov);
        mosse.init(p0);
        remember(p0, yaw, pitch, fov);
        points.push({ t, yaw, pitch, size: sizeNow() });
        continue;
      }
      if (chase) {
        const c: Chase = chase;
        const guess = { yaw: wrapDeg(yaw + vel.yaw), pitch: Math.max(-89, Math.min(89, pitch + vel.pitch)) };
        const b = await chaseLook(c, t, fr, guess);
        confidence.push(0);
        if (!b) {
          yaw = guess.yaw; pitch = guess.pitch;
          vel = { yaw: vel.yaw * 0.9, pitch: vel.pitch * 0.9 };
          coastStart ??= { index: points.length, t };
          if (t - coastStart.t > COAST_US) return lostResult(t);
          keptIdx.add(points.length);
          points.push({ t, yaw, pitch, size: sizeNow() });
          continue;
        }
        // (The movement shows where it was and where it is: half a step behind.)
        const now = c.last ? { yaw: wrapDeg(b.yaw - c.last.yaw), pitch: b.pitch - c.last.pitch } : vel;
        c.last = { yaw: b.yaw, pitch: b.pitch };
        vel = now;
        yaw = wrapDeg(b.yaw + now.yaw * 0.5);
        pitch = Math.max(-89, Math.min(89, b.pitch + now.pitch * 0.5));
        sizeEst = b.size;
        fov = Math.max(TRACKER.minFov, Math.min(widest, sizeEst * TRACKER.context));
        endCoast(t);
        keptIdx.add(points.length);
        mBase = null;
        points.push({ t, yaw, pitch, size: sizeEst });
        c.seen++;
        if (c.seen >= TRACKER.relockSteps && b.size <= TRACKER.relockSize) {
          // Small again: learn how it looks now and follow that.
          chase = null;
          prev = null;
          zoomRate = 0;
          relocked = true;
          stillSince = null;
          activity = 1;
          const p0 = await patchAt(t, fr, yaw, pitch, fov);
          mosse.init(p0);
          remember(p0, yaw, pitch, fov);
        } else if (angleBetweenDirs(c, b) > TRACKER.chaseFov * 0.3) {
          // Keep it well inside the chase view.
          c.yaw = b.yaw; c.pitch = b.pitch; c.prev = null;
          await chaseLook(c, t, fr, b);
        }
        if (i % 5 === 0) onProgress(i / times.length);
        continue;
      }
      // Coming closer or going away fast: keep zooming at that rate before looking.
      const lastT = points[points.length - 1]?.t ?? t;
      let rescued = false;
      // (Half of it: the size check below confirms the rest, so a wrong rate dies away.)
      if (close && Math.abs(zoomRate) > TRACKER.zoomFast && !coastStart) setFov(fov * Math.exp(0.5 * zoomRate * ((t - lastT) / 1e6)));
      // Find the subject, re-aim, and look again until the correction is tiny. If the first
      // look is unsure (something passing in front), don't trust it: coast instead.
      let psr = 0;
      const before = { yaw, pitch };
      // Pre-aim along the subject's recent motion so fast movers stay inside the view.
      if (TRACKER.predict > 0 && !coastStart) {
        yaw += vel.yaw * TRACKER.predict;
        pitch = Math.max(-89, Math.min(89, pitch + vel.pitch * TRACKER.predict));
      }
      for (let pass = 0; pass < 3; pass++) {
        const pt = await patchAt(t, fr, yaw, pitch, fov);
        const res = mosse.find(pt, motionPrior(pt) ?? undefined);
        psr = res.psr;
        if (pass === 0 && TRACKER.wide && (psr < TRACKER.wideBelowPsr || lastPsr < TRACKER.wideBelowPsr)) {
          // Fast or unsure: look in the wide view too; take it only if clearly better.
          const w = await wideSearch(t, fr, yaw, pitch);
          wideUsed++;
          if (w && w.psr > Math.max(psr * TRACKER.wideMargin, LOST_PSR)) {
            yaw = w.yaw;
            pitch = w.pitch;
            psr = w.psr;
            wideTaken++;
            continue; // refine in the narrow view from the new aim
          }
        }
        if (psr < LOST_PSR) break;
        reaim(res.dx, res.dy);
        if (Math.hypot(res.dx, res.dy) < 0.3) break;
      }
      // Small drifts add up unnoticed (the filter re-learns whatever is centred): pull the aim
      // gently towards the middle of the movement around the subject.
      if (moving && TRACKER.recentre > 0 && psr >= LOST_PSR) {
        const m = (await patchAt(t, fr, yaw, pitch, fov)).at(-1)!;
        const rad = Math.max(4, Math.min(N * 0.4, (sizeEst / fov) * N * 0.75));
        let max = 0;
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (Math.hypot(x - N / 2, y - N / 2) <= rad) max = Math.max(max, m[y * N + x]!);
        // Re-learned after passing the camera, and nothing moves there any more: it has gone
        // (ridden off into the trees) and the filter is holding on to the background.
        if (relocked) {
          // (Mostly still: one speck of noise now and then doesn't count as movement.)
          activity = activity * 0.85 + (max > 8 ? 0.15 : 0);
          stillSince = activity > 0.25 ? null : stillSince ?? t;
          if (stillSince !== null && t - stillSince > TRACKER.relockStill) {
            const from = points.findIndex((q) => q.t >= stillSince!);
            coastStart = { index: from < 0 ? points.length : from, t: stillSince };
            relocked = false;
            chase = { yaw, pitch, prev: null, seen: 0, last: null };
            await chaseLook(chase, t, fr, { yaw, pitch });
            confidence.push(0);
            keptIdx.add(points.length);
            mBase = null;
            points.push({ t, yaw, pitch, size: sizeNow() });
            continue;
          }
        }
        if (max > 8) {
          let w = 0, sx = 0, sy = 0;
          for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
            if (Math.hypot(x - N / 2, y - N / 2) > rad) continue;
            const v = m[y * N + x]! - max * 0.3;
            if (v > 0) { w += v; sx += v * (x - N / 2); sy += v * (y - N / 2); }
          }
          if (w > 0) {
            const k = t - (times[warmup] ?? t) < TRACKER.recentreStartUs ? Math.max(TRACKER.recentre, TRACKER.recentreStart) : TRACKER.recentre;
            reaim((sx / w) * k, (sy / w) * k);
          }
        }
      }
      // Out of the picture: nothing there to follow.
      if (!recorded(t, yaw, pitch)) psr = 0;
      lastPsr = psr;
      confidence.push(+psr.toFixed(1));
      // Lost something that was coming closer fast? Then it may be passing the camera: look wider,
      // and follow what moves (only then: otherwise wide views find wrong matches).
      const approaching = close && t <= approachUntil;
      if (psr < LOST_PSR) {
        // Unsure: search a 3×3 grid of nearby views (half a view apart) around where the
        // subject should be; snap back if one of them clearly finds it.
        const guess = { yaw: before.yaw + vel.yaw, pitch: before.pitch + vel.pitch };
        let found: { yaw: number; pitch: number; psr: number } | null = null;
        // It may have come much closer (bigger than the view expects): look wider around the guess.
        if (approaching) {
          let wider: { yaw: number; pitch: number; psr: number; f: number } | null = null;
          for (const k of TRACKER.rescueZoom) {
            const f = Math.min(widest, fov * k);
            if (f <= fov) break;
            const pt = await patchAt(t, fr, guess.yaw, guess.pitch, f);
            const res = mosse.find(pt);
            if (res.psr > (wider?.psr ?? REACQUIRE_PSR)) {
              const d = directionAt(viewLook(guess.yaw, guess.pitch, f), 1, res.dx / (N / 2), -res.dy / (N / 2));
              if (d) wider = { ...d, psr: res.psr, f };
            }
          }
          if (wider) {
            rescued = true;
            setFov(wider.f);
            ({ yaw, pitch } = wider);
            psr = wider.psr;
            confidence[confidence.length - 1] = +psr.toFixed(1);
          }
        }
        if (psr < LOST_PSR) {
        for (const oy of [-0.7, 0, 0.7]) for (const ox of [-0.7, 0, 0.7]) {
          const d = directionAt(viewLook(guess.yaw, guess.pitch, fov), 1, ox, oy);
          if (!d || !recorded(t, d.yaw, d.pitch)) continue;
          const pt = await patchAt(t, fr, d.yaw, d.pitch, fov);
          const res = mosse.find(pt, motionPrior(pt) ?? undefined);
          if (res.psr > (found?.psr ?? REACQUIRE_PSR)) {
            ({ yaw, pitch } = d);
            reaim(res.dx, res.dy);
            found = { yaw, pitch, psr: res.psr };
          }
        }
        if (found) {
          ({ yaw, pitch } = found);
          psr = found.psr;
          confidence[confidence.length - 1] = +psr.toFixed(1);
        }
        }
      }
      if (psr < LOST_PSR) {
        // Blocked or unsure: keep moving the way the subject was going (slowing down), and
        // give up only after COAST_US without seeing it again.
        ({ yaw, pitch } = before);
        yaw += vel.yaw * 0.9;
        pitch += vel.pitch * 0.9;
        vel = { yaw: vel.yaw * 0.9, pitch: vel.pitch * 0.9 };
        coastStart ??= { index: points.length, t };
        if (t - coastStart.t > COAST_US) return lostResult(t);
        // A moving subject lost up close: follow what moves from the next frame on.
        if (approaching && moving && TRACKER.chase && !chase) {
          chase = { yaw: before.yaw, pitch: before.pitch, prev: null, seen: 0, last: null };
          await chaseLook(chase, t, fr, before);
        }
        keptIdx.add(points.length);
        mBase = null;
        points.push({ t, yaw, pitch, size: sizeNow() });
        continue;
      }
      endCoast(t);
      const lastPt = points[points.length - 1];
      if (lastPt) vel = { yaw: wrapDeg(yaw - lastPt.yaw), pitch: pitch - lastPt.pitch };
      // Every few steps, check whether the subject got bigger or smaller.
      // (Every step, with bigger steps, while it is changing size fast.)
      const hurry = close && Math.abs(zoomRate) > TRACKER.zoomFast;
      if (!motionSized && (step % 2 === 0 || hurry) && psr > (hurry ? LOST_PSR : 6)) {
        let best = { f: fov, psr };
        for (const k of hurry ? TRACKER.scaleStepsFast : TRACKER.scaleSteps) {
          const f = Math.max(TRACKER.minFov, Math.min(widest, fov * k));
          if (f === fov) continue;
          const p = mosse.find(await patchAt(t, fr, yaw, pitch, f)).psr;
          if (p > best.psr * 1.02) best = { f, psr: p };
        }
        setFov(fov + (best.f - fov) * TRACKER.scaleAdopt);
      }
      // How fast the size is changing (only from sure steps, so a lost stretch doesn't count).
      // (Over the last zoomOver of sure points, so one size check doesn't look like a fast change.)
      if (close && !rescued) {
        let k = points.length - 1;
        while (k > 0 && t - points[k]!.t < TRACKER.zoomOver) k--;
        const p0 = points[k];
        zoomRate = p0 && t - p0.t >= TRACKER.zoomOver && p0.size ? Math.log(sizeEst / p0.size) / ((t - p0.t) / 1e6) : 0;
        if (zoomRate > TRACKER.zoomFast) approachUntil = t + TRACKER.approachHold;
      }
      // Learn the subject's new appearance (only when confident, so we don't learn background).
      {
        const patch = await patchAt(t, fr, yaw, pitch, fov);
        if (psr > 7 && boxSeen(lastMask, fov) > 0.6) mosse.update(patch);
        remember(patch, yaw, pitch, fov);
        motionSized = updateSize(patch);
        debugPatches?.push(patch[patch.length - 1]!);
      }
      if (measuring()) await measure(t, fr, points.length);
      points.push({ t, yaw, pitch, size: sizeNow() });
      if (i % 5 === 0) onProgress(i / times.length);
    }
    return finish({ points, confidence, blobs: blobLog, tops: topLog, wide: { searched: wideUsed, taken: wideTaken }, motionFocus, probe: probeLog });
  } finally {
    wideR.destroy();
    decs.forEach((d) => d.close());
    r.destroy();
  }
}
