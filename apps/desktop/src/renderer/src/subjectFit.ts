// Fits a tracked path to what the user selected, using how big the moving subject really is.
//
// The tracker follows how the subject looks. Its own idea of the subject's size drifts: as a rider
// comes closer it settles on their most detailed part (the helmet), and the size stops growing (or,
// riding away, stops shrinking). Where the subject is the only thing moving (a camera set beside the
// trail), the outline of what moves is measured instead. The user's selection, compared with that
// outline when tracking starts, says what to frame: a box around the whole rider and bike frames all
// of it (and aims at its middle); a box around a face frames a face-sized part, aimed by the tracker.

import type { TrackPoint } from '@ace/project';

/** The outline of what moves around the subject at one step (degrees; world directions). */
export interface Extent {
  /** Index of the path point measured. */
  i: number;
  t: number;
  /** Width and height across (degrees). */
  w: number;
  h: number;
  /** Direction of the outline's middle. */
  yaw: number;
  pitch: number;
}

export const FIT = {
  /** Measurements from this long after the first one calibrate the selection against the outline (µs). */
  calibrateUs: 1_000_000,
  /** A selection at least this share of the outline counts as the whole subject: aim at the outline's middle. */
  wholeFrom: 0.6,
  /** A path point takes the measurements within this long of it (µs); further away it keeps the tracker's own size. */
  reachUs: 700_000,
  /** Measurements are smoothed over this (σ, µs), so the zoom and aim change calmly. */
  smoothUs: 300_000,
  /** The aim correction is smoothed more (σ, µs): it only has to keep the subject's middle in view. */
  aimSmoothUs: 500_000,
  /** Fewer measurements than this: the path is left as tracked. */
  minCount: 6,
};

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1]! : NaN; };
const wrap = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
const RAD = Math.PI / 180;

export interface Fitted {
  points: TrackPoint[];
  /** Selection ÷ outline (1 ≈ the whole subject was selected); undefined = not fitted. */
  ratio?: number;
  whole?: boolean;
}

/**
 * Sizes (and, for a whole-subject selection, aim) of `points` from the measured outlines.
 * `selected` is the selection's size (degrees across, its larger side); `kept[i]` marks points that
 * keep the tracker's values (following what moves past the camera, or guessed while it was lost).
 */
export function fitToSelection(points: TrackPoint[], ext: Extent[], selected: number, kept: (i: number) => boolean): Fitted {
  const ok = ext.filter((e) => e.w > 0 && e.h > 0 && e.i < points.length && !kept(e.i));
  if (ok.length < FIT.minCount || !(selected > 0)) return { points };
  const E = (e: Extent) => Math.max(e.w, e.h);
  let early = ok.filter((e) => e.t <= ok[0]!.t + FIT.calibrateUs);
  if (early.length < 4) early = ok.slice(0, 6);
  const ratio = Math.max(0.15, Math.min(2.5, selected / median(early.map(E))));
  const whole = ratio >= FIT.wholeFrom;
  // Where the selection sat on the outline (in outline sizes), kept as the subject grows or shrinks.
  const off = (e: Extent) => {
    const p = points[e.i]!;
    return [(wrap(p.yaw - e.yaw) * Math.cos(e.pitch * RAD)) / E(e), (p.pitch - e.pitch) / E(e)] as const;
  };
  const ox = whole ? Math.max(-0.5, Math.min(0.5, median(early.map((e) => off(e)[0])))) : 0;
  const oy = whole ? Math.max(-0.5, Math.min(0.5, median(early.map((e) => off(e)[1])))) : 0;
  // Per measurement: log size, and the aim correction (degrees) for whole-subject selections.
  const raw = ok.map((e) => {
    const p = points[e.i]!, s = E(e);
    let dy = 0, dp = 0;
    if (whole) {
      const ty = e.yaw + (ox * s) / Math.max(0.2, Math.cos(e.pitch * RAD)), tp = e.pitch + oy * s;
      dy = wrap(ty - p.yaw); dp = tp - p.pitch;
      const lim = 0.5 * s, d = Math.hypot(dy * Math.cos(p.pitch * RAD), dp);
      if (d > lim) { dy *= lim / d; dp *= lim / d; }
    }
    return { i: e.i, t: e.t, ls: Math.log(ratio * s), dy, dp };
  });
  // One bad frame (a shadow, a branch) mustn't yank the zoom: median of five.
  const m5 = (k: number, f: (r: (typeof raw)[number]) => number) => median(raw.slice(Math.max(0, k - 2), k + 3).map(f));
  const med = raw.map((r, k) => ({ ...r, ls: m5(k, (q) => q.ls), dy: m5(k, (q) => q.dy), dp: m5(k, (q) => q.dp) }));
  // Stretches between points that keep the tracker's values.
  const seg = new Int32Array(points.length);
  for (let i = 1; i < points.length; i++) seg[i] = seg[i - 1]! + (kept(i) !== kept(i - 1) ? 1 : 0);
  // Then smoothed over time (within a stretch).
  const meas = med.map((r) => {
    let w = 0, ls = 0, wa = 0, dy = 0, dp = 0;
    for (const q of med) {
      if (seg[q.i] !== seg[r.i] || Math.abs(q.t - r.t) > 3 * FIT.aimSmoothUs) continue;
      const g = Math.exp(-0.5 * ((q.t - r.t) / FIT.smoothUs) ** 2), ga = Math.exp(-0.5 * ((q.t - r.t) / FIT.aimSmoothUs) ** 2);
      w += g; ls += g * q.ls; wa += ga; dy += ga * q.dy; dp += ga * q.dp;
    }
    return { ...r, ls: ls / w, dy: dy / wa, dp: dp / wa };
  });
  const out = points.map((p) => ({ ...p }));
  let k = 0;
  for (let i = 0; i < points.length; i++) {
    if (kept(i)) continue;
    const p = points[i]!;
    while (k < meas.length - 1 && meas[k + 1]!.t <= p.t) k++;
    const a = meas[k]!, b = meas[k + 1];
    const near = (m: typeof a | undefined) => m && seg[m.i] === seg[i] && Math.abs(m.t - p.t) <= FIT.reachUs ? m : undefined;
    let A = near(a.t <= p.t ? a : undefined), B = near(a.t <= p.t ? b : a);
    if (!A && !B) continue;
    // Past the last measurement (or before the first), hand back to the tracker's own values gradually.
    // ...and it starts from the selection as drawn, moving over to the measurements while they calibrate.
    const fade = (A && B ? 1 : 1 - Math.abs((A ?? B)!.t - p.t) / FIT.reachUs) * Math.min(1, (p.t - points[0]!.t) / FIT.calibrateUs);
    A ??= B; B ??= A;
    const f = B!.t > A!.t ? Math.max(0, Math.min(1, (p.t - A!.t) / (B!.t - A!.t))) : 0;
    const ls = A!.ls + (B!.ls - A!.ls) * f;
    out[i]!.size = p.size !== undefined ? Math.exp(Math.log(p.size) + (ls - Math.log(p.size)) * fade) : Math.exp(ls);
    if (whole) {
      out[i]!.yaw = wrap(p.yaw + (A!.dy + (B!.dy - A!.dy) * f) * fade);
      out[i]!.pitch = Math.max(-89, Math.min(89, p.pitch + (A!.dp + (B!.dp - A!.dp) * f) * fade));
    }
  }
  return { points: out, ratio, whole };
}
