// Smart reframe: turns a measured path (where the interest is, moment by moment) into a calm
// camera move, stored as ordinary keyframes the user can edit afterwards.
//
// The measuring is done elsewhere (motion in the picture, or the direction of travel); this file
// only has the maths, so it can be tested without footage.

import { lookAt, sortKeys, type Keyframe } from './keyframes';
import type { Look } from './look';
import type { ReframeBefore, ReframeShift, ShiftRange, ShiftView, TimelineClip } from './timeline';

/** A value at a media time (µs), with how sure the measurement is (0–1, missing = 1). */
export interface PathPoint { t: number; v: number; w?: number }

/** Degrees made continuous (no jump from 179 to −179), so they can be smoothed. */
export function unwrapDegrees(vs: number[]): number[] {
  const out: number[] = [];
  for (const v of vs) {
    if (!out.length) { out.push(v); continue; }
    const prev = out[out.length - 1]!;
    out.push(prev + ((((v - prev) % 360) + 540) % 360) - 180);
  }
  return out;
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]!; };

/**
 * Smooths a path: a median first (one wrong measurement can't pull the camera), then a weighted
 * Gaussian. Where there is little to go on, the path drifts towards `rest` (e.g. the middle).
 */
export function smoothPath(pts: PathPoint[], sigmaUs: number, rest = 0, restWeight = 0.02): PathPoint[] {
  if (!pts.length) return [];
  const w = pts.map((p) => Math.max(0, Math.min(1, p.w ?? 1)));
  const med = pts.map((_, i) => {
    const near: number[] = [];
    for (let j = Math.max(0, i - 2); j <= Math.min(pts.length - 1, i + 2); j++) if (w[j]! > 0.05) near.push(pts[j]!.v);
    return near.length ? median(near) : pts[i]!.v;
  });
  return pts.map((p, i) => {
    let sw = restWeight, sv = rest * restWeight;
    for (let j = i; j >= 0 && p.t - pts[j]!.t < sigmaUs * 3; j--) { const k = Math.exp(-0.5 * ((p.t - pts[j]!.t) / sigmaUs) ** 2) * w[j]!; sw += k; sv += k * med[j]!; }
    for (let j = i + 1; j < pts.length && pts[j]!.t - p.t < sigmaUs * 3; j++) { const k = Math.exp(-0.5 * ((pts[j]!.t - p.t) / sigmaUs) ** 2) * w[j]!; sw += k; sv += k * med[j]!; }
    return { t: p.t, v: sv / sw, w: Math.min(1, sw) };
  });
}

/**
 * A camera operator who doesn't chase every little move: the camera stays put while the
 * interest moves less than `dead` from where it points, then follows, keeping it at that distance.
 */
export function lazyFollow(pts: PathPoint[], dead: number): PathPoint[] {
  if (!pts.length) return [];
  let cam = pts[0]!.v;
  return pts.map((p) => {
    const d = p.v - cam;
    if (Math.abs(d) > dead) cam += d - Math.sign(d) * dead;
    return { t: p.t, v: cam, w: p.w };
  });
}

export const clampPath = (pts: PathPoint[], lo: number, hi: number): PathPoint[] => pts.map((p) => ({ ...p, v: Math.max(lo, Math.min(hi, p.v)) }));

/** The path's value at time t (straight between points, held at the ends). */
export function pathAt(pts: PathPoint[], t: number): number {
  if (!pts.length) return 0;
  if (t <= pts[0]!.t) return pts[0]!.v;
  const last = pts[pts.length - 1]!;
  if (t >= last.t) return last.v;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m]!.t <= t) lo = m; else hi = m; }
  const a = pts[lo]!, b = pts[hi]!;
  return a.v + ((b.v - a.v) * (t - a.t)) / Math.max(1, b.t - a.t);
}

/**
 * The fewest points that stay within `tol` of the path (Ramer–Douglas–Peucker), at least
 * `minGapUs` apart. These become the keyframes.
 */
export function simplifyPath(pts: PathPoint[], tol: number, minGapUs = 0): PathPoint[] {
  if (pts.length <= 2) return pts.map((p) => ({ t: p.t, v: p.v }));
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const A = pts[a]!, B = pts[b]!;
    let worst = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      const p = pts[i]!, line = A.v + ((B.v - A.v) * (p.t - A.t)) / Math.max(1, B.t - A.t), d = Math.abs(p.v - line);
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tol && at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  const out: PathPoint[] = [];
  pts.forEach((p, i) => {
    if (!keep[i]) return;
    const prev = out[out.length - 1];
    // Too close to the one before: the last point always stays, so the move ends where it should.
    if (prev && p.t - prev.t < minGapUs && i !== pts.length - 1) return;
    if (prev && p.t - prev.t < minGapUs && out.length > 1) out.pop();
    out.push({ t: p.t, v: p.v });
  });
  return out;
}

/**
 * How the GPS course (degrees clockwise from north) turns into a direction in the camera's
 * world-steady frame, found by comparing it with where the camera faced while moving. The rider
 * looks around, but mostly faces the way they go, so the typical difference is the offset.
 * Null when the two don't agree well enough (or there's too little movement).
 */
export function courseToWorld(camYaw: number[], course: number[]): ((c: number) => number) | null {
  if (camYaw.length < 5 || camYaw.length !== course.length) return null;
  let best: { sign: number; off: number; r: number } | null = null;
  for (const sign of [1, -1]) {
    let sx = 0, sy = 0;
    for (let i = 0; i < camYaw.length; i++) { const d = ((camYaw[i]! - sign * course[i]!) * Math.PI) / 180; sx += Math.cos(d); sy += Math.sin(d); }
    const r = Math.hypot(sx, sy) / camYaw.length;
    if (!best || r > best.r) best = { sign, off: (Math.atan2(sy, sx) * 180) / Math.PI, r };
  }
  if (!best || best.r < 0.5) return null;
  const { sign, off } = best;
  return (c) => ((((off + sign * c) % 360) + 540) % 360) - 180;
}

/** Course over ground (degrees clockwise from north) between two GPS positions. */
export function courseBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

let counter = 0;
const keyId = () => `k${Date.now().toString(36)}r${(counter++).toString(36)}`;

/**
 * Writes a path into a clip's keyframes: a keyframe at each path point (straight moves between
 * them), and the clip's own keyframes keep everything else but take the path's value too.
 */
export function pathKeyframes(clip: { look: Look; keyframes: Keyframe[] }, path: PathPoint[], set: (look: Look, v: number) => Look, nearUs = 150_000): Keyframe[] {
  if (!path.length) return clip.keyframes;
  const own = sortKeys(clip.keyframes);
  const kept = own.map((k) => ({ ...k, look: set(k.look, pathAt(path, k.t)) }));
  const added: Keyframe[] = path
    .filter((p) => !own.some((k) => Math.abs(k.t - p.t) < nearUs))
    .map((p) => ({ id: keyId(), t: Math.round(p.t), look: set(lookAt(own, clip.look, p.t), p.v), easing: 'linear', smart: true }));
  return sortKeys([...kept, ...added]);
}

/**
 * Where nothing was measured, the interest is taken to be where it was last seen (or, before it
 * was first seen, where that was): a subject standing still doesn't move.
 */
export function holdGaps(pts: PathPoint[], sure = 0.15): PathPoint[] {
  const first = pts.find((p) => (p.w ?? 1) >= sure);
  if (!first) return pts;
  let last = first.v;
  return pts.map((p) => {
    if ((p.w ?? 1) >= sure) { last = p.v; return p; }
    return { t: p.t, v: last, w: Math.max(p.w ?? 0, 0.3) };
  });
}

/** The usual steps from measured points to keyframes. `dead` and `tol` are in the path's units. */
export function planPath(raw: PathPoint[], o: { sigmaUs: number; dead: number; tol: number; minGapUs: number; lo: number; hi: number; rest?: number }): PathPoint[] {
  const smooth = smoothPath(holdGaps(raw), o.sigmaUs, o.rest ?? 0);
  const calm = smoothPath(lazyFollow(clampPath(smooth, o.lo, o.hi), o.dead), o.sigmaUs / 2, o.rest ?? 0, 0);
  return simplifyPath(clampPath(calm, o.lo, o.hi), o.tol, o.minGapUs);
}

/** Keyframe ids smart reframe gave before its keyframes were marked (`k`, the time, `r`, a count). */
const OLD_SMART_ID = /^k[0-9a-z]{8}r[0-9a-z]{1,3}$/;

/** A keyframe smart reframe made (marked, or from a project saved before they were marked). */
export const isSmartKey = (c: Pick<TimelineClip, 'smartReframed' | 'reframeBefore'>, k: Keyframe): boolean =>
  !!k.smart || (!!c.smartReframed && !c.reframeBefore && OLD_SMART_ID.test(k.id));

/** Smart reframe is on this clip, so it can be taken off. */
export const isSmartReframed = (c: TimelineClip): boolean => !!c.smartReframed || !!c.reframeBefore || c.keyframes.some((k) => k.smart);

/** How many of a clip's keyframes smart reframe made. */
export const smartKeyCount = (c: TimelineClip): number => c.keyframes.filter((k) => isSmartKey(c, k)).length;

/** What smart reframe will change on this clip, as it is now (kept so it can be taken off again). */
export function reframeBefore(c: TimelineClip): ReframeBefore {
  const view = (l: Look) => ({ yaw: l.yaw, ...(l.pan ? { pan: { ...l.pan } } : {}) });
  return {
    look: view(c.look),
    fit: c.fit,
    stabilize: { smoothing: c.stabilize.smoothing, horizon: c.stabilize.horizon, ...(c.stabilize.lock ? { lock: { ...c.stabilize.lock } } : {}) },
    keys: Object.fromEntries(c.keyframes.map((k) => [k.id, view(k.look)])),
  };
}

/**
 * Takes smart reframe off a clip in one go: the keyframes it made are removed, and the view, fit
 * and steadying it changed go back to how they were. The rider's own keyframes stay, everything
 * else on them as it is now. (Projects reframed before this was kept lose the keyframes only.)
 */
export function withoutSmartReframe(c0: TimelineClip): Partial<TimelineClip> {
  if (!isSmartReframed(c0)) return {};
  // (Any move of every keyframe goes first, so the rider's own keyframes are as they were.)
  const c = c0.reframeShift ? { ...c0, ...unshiftReframe(c0) } : c0;
  const b = c.reframeBefore;
  const back = (l: Look, v?: Pick<Look, 'yaw' | 'pan'>): Look => {
    if (!v) return l;
    const { pan: _p, ...rest } = l;
    return { ...rest, yaw: v.yaw, ...(v.pan ? { pan: { ...v.pan } } : {}) };
  };
  const keyframes = c.keyframes.filter((k) => !isSmartKey(c, k)).map((k) => (b?.keys[k.id] ? { ...k, look: back(k.look, b.keys[k.id]) } : k));
  const patch: Partial<TimelineClip> = { keyframes, smartReframed: undefined, reframeBefore: undefined, reframeShift: undefined };
  if (c !== c0) patch.look = c.look;
  if (b) {
    patch.look = back(c.look, b.look);
    patch.fit = b.fit;
    const { lock: _l, ...stab } = c.stabilize;
    patch.stabilize = { ...stab, smoothing: b.stabilize.smoothing, horizon: b.stabilize.horizon, ...(b.stabilize.lock ? { lock: { ...b.stabilize.lock } } : {}) };
  }
  return patch;
}

/** The clip with smart reframe taken off (see `withoutSmartReframe`). */
export function clipWithoutSmartReframe<C extends TimelineClip>(c: C): C {
  const patch = withoutSmartReframe(c);
  if (!Object.keys(patch).length) return c;
  const out = { ...c, ...patch } as C;
  delete out.smartReframed;
  delete out.reframeBefore;
  delete out.reframeShift;
  return out;
}

// --- Moving every keyframe together ---
// When smart reframe points the wrong way (say 30° off), one move fixes the whole clip: every
// keyframe turns, tilts, pans, zooms or bends by the same amount, so the move keeps its shape.

export type ShiftAxis = 'yaw' | 'pitch' | 'x' | 'y' | 'fov' | 'fisheye';
const AXES: ShiftAxis[] = ['yaw', 'pitch', 'x', 'y', 'fov', 'fisheye'];
const wrapDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Where the zoom and fisheye stop by default (the 360 lens's ends; regular clips pass their own). */
const FOV_RANGE: [number, number] = [1, 360];
const FISHEYE_RANGE: [number, number] = [-0.5, 1]; // MIN_FISHEYE in media360's projection.ts

/** How far every keyframe is moved along one axis (0 = not moved). */
export const shiftOf = (c: Pick<TimelineClip, 'reframeShift'>, axis: ShiftAxis): number => c.reframeShift?.[axis] ?? 0;

type View = Required<ShiftView>;
const viewOf = (l: Look): View => ({ yaw: l.yaw, pitch: l.pitch, x: l.pan?.x ?? 0, y: l.pan?.y ?? 0, fov: l.fov, fisheye: l.fisheye });

/** A view moved by s (turns wrap round; tilt, the part shown, zoom and fisheye stop at their ends). */
function moved(v: View, s: Partial<Record<ShiftAxis, number>>, r: ShiftRange = {}): View {
  const [f0, f1] = r.fov ?? FOV_RANGE, [e0, e1] = r.fisheye ?? FISHEYE_RANGE;
  return {
    yaw: s.yaw ? wrapDeg(v.yaw + s.yaw) : v.yaw,
    pitch: s.pitch ? clamp(v.pitch + s.pitch, -90, 90) : v.pitch,
    x: s.x ? clamp(v.x + s.x, -1, 1) : v.x,
    y: s.y ? clamp(v.y + s.y, -1, 1) : v.y,
    fov: s.fov ? clamp(v.fov + s.fov, f0, f1) : v.fov,
    fisheye: s.fisheye ? clamp(v.fisheye + s.fisheye, e0, e1) : v.fisheye,
  };
}

const sameView = (a: View, b: View) =>
  Math.abs(wrapDeg(a.yaw - b.yaw)) < 1e-6 && Math.abs(a.pitch - b.pitch) < 1e-6 && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6
  && Math.abs(a.fov - b.fov) < 1e-6 && Math.abs(a.fisheye - b.fisheye) < 1e-6;

/** The look with a view written in (the part shown only where the look has one, or it moves). */
function withView(l: Look, v: View): Look {
  const pan = l.pan || v.x || v.y ? { pan: { x: v.x, y: v.y } } : {};
  return { ...l, yaw: v.yaw, pitch: v.pitch, fov: v.fov, fisheye: v.fisheye, ...pan };
}

/**
 * Moves every keyframe of the clip (and its own look) together: `amount` is how far along `axis`
 * from where they were before any move, so dragging back and forth never wears the path down
 * at the picture's edges. A keyframe changed since the last move (or added) keeps that change,
 * and moves from there. `range` is where the zoom and fisheye stop for this clip's lens.
 */
export function shiftReframe(c: TimelineClip, axis: ShiftAxis, amount: number, range?: ShiftRange): Partial<TimelineClip> {
  const old = c.reframeShift;
  const before = old?.range ?? {}, r = range ?? before;
  const was = Object.fromEntries(AXES.map((a) => [a, old?.[a] ?? 0])) as Record<ShiftAxis, number>;
  const now: Record<ShiftAxis, number> = { ...was, [axis]: axis === 'yaw' ? wrapDeg(amount) : amount };
  const baseOf = (id: string, l: Look): View => {
    const cur = viewOf(l), b0 = old?.base[id];
    // (Moves saved before zoom and fisheye could move have no zoom or fisheye of their own.)
    const b = b0 && { ...b0, fov: b0.fov ?? cur.fov, fisheye: b0.fisheye ?? cur.fisheye };
    if (b && sameView(moved(b, was, before), cur)) return b;
    // Changed since (or new): where it would be without the move.
    return { yaw: wrapDeg(cur.yaw - was.yaw), pitch: cur.pitch - was.pitch, x: cur.x - was.x, y: cur.y - was.y, fov: cur.fov - was.fov, fisheye: cur.fisheye - was.fisheye };
  };
  const base: Record<string, View> = {};
  const move = (id: string, l: Look): Look => {
    const b = (base[id] = baseOf(id, l));
    return withView(l, moved(b, now, r));
  };
  const look = move('', c.look);
  const keyframes = c.keyframes.map((k) => ({ ...k, look: move(k.id, k.look) }));
  const any = AXES.some((a) => now[a] !== 0);
  const reframeShift: ReframeShift | undefined = any ? { ...Object.fromEntries(AXES.filter((a) => now[a] !== 0).map((a) => [a, now[a]])), base, ...(r.fov || r.fisheye ? { range: r } : {}) } : undefined;
  return { look, keyframes, reframeShift };
}

/** Takes every move off: each keyframe goes back to where it was (keeping changes made since). */
export function unshiftReframe(c: TimelineClip): Partial<TimelineClip> {
  if (!c.reframeShift) return {};
  let out = c;
  for (const a of AXES) if (shiftOf(out, a)) out = { ...out, ...shiftReframe(out, a, 0) };
  return { look: out.look, keyframes: out.keyframes, reframeShift: undefined };
}

// --- Flipping the view ---
// Smart reframe sometimes points backwards, or the rider wants to look back the way they came:
// one press turns the whole clip round to face the opposite way (front to back, up to down).

const flipLook = (l: Look): Look => ({ ...l, yaw: wrapDeg(l.yaw + 180), pitch: l.pitch ? -l.pitch : 0 });

/**
 * Points the view the opposite way for the whole clip: every keyframe and the clip's own look
 * turn 180° and their tilt mirrors (a direction lock turns with them). Zoom, fisheye, roll and
 * the rest stay. Pressing it again puts the view back.
 */
export function flipView(c: TimelineClip): Partial<TimelineClip> {
  const patch: Partial<TimelineClip> = { look: flipLook(c.look), keyframes: c.keyframes.map((k) => ({ ...k, look: flipLook(k.look) })) };
  const lock = c.stabilize.lock;
  if (lock) patch.stabilize = { ...c.stabilize, lock: { ...lock, yaw: wrapDeg(lock.yaw + 180), pitch: lock.pitch ? -lock.pitch : 0 } };
  return patch;
}
