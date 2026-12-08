// Two angles for the gauges:
//   lean  — how far the bike is leaning, from the GPS track (speed and how fast the heading turns).
//           It works whatever the camera mount, because it never looks at the camera's own motion.
//   tilt  — how far the camera itself is tilted from level, from its gravity reading. On a bike
//           mount that is the bike; on a helmet it is the rider's head.
//
// Both are pure series: sampled at the file's own times, so a gauge can ask for any moment.

import type { GpsSample } from './metrics';

export interface AngleSeries {
  /** Media time of each sample, µs. */
  t: Float64Array;
  /** Signed degrees: positive right, negative left. */
  deg: Float32Array;
  /** Biggest angle to the left, degrees (positive). */
  maxLeft: number;
  /** Biggest angle to the right, degrees (positive). */
  maxRight: number;
  /** At least two usable samples. */
  has: boolean;
}

const DEG = 180 / Math.PI;
const G = 9.80665;
/** More than this is a GPS glitch or a crash, not a lean a rider can hold. */
const MAX_LEAN = 75;
/** Camera tilt is shown up to edge-on; past that the camera is upside down, which reads as 90°. */
const MAX_TILT = 90;
/** Below this the heading wanders and the formula divides by almost nothing. */
const MIN_LEAN_SPEED = 2; // m/s
/** The heading is read across at least this much time, so GPS noise does not become a lean. */
const HEADING_BASELINE_S = 0.8;
/** The heading change is read across at least this much time. */
const RATE_BASELINE_S = 0.5;
const EMPTY: AngleSeries = { t: new Float64Array(0), deg: new Float32Array(0), maxLeft: 0, maxRight: 0, has: false };

const RAD = Math.PI / 180;

/** Wraps an angle to −π…π. */
const wrapPi = (a: number) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = (b.lat - a.lat) * RAD, dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, radians clockwise from north. */
function bearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const p1 = a.lat * RAD, p2 = b.lat * RAD, dl = (b.lon - a.lon) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return Math.atan2(y, x);
}

/** First index whose time is at or after `t`. */
function atOrAfter(times: Float64Array, t: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * Lean angle from a GPS track. For a steady turn the bike leans by atan(v·ω/g), where ω is how
 * fast the heading turns; the angle is read across a short baseline so a single noisy fix cannot
 * throw it. Below walking pace the heading is meaningless, so the lean is 0.
 */
export function leanFromGps(gps: readonly GpsSample[], speed?: ArrayLike<number>): AngleSeries {
  const n = gps.length;
  if (n < 3) return EMPTY;
  const times = Float64Array.from(gps, (s) => s.t);
  const heading = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const a = atOrAfter(times, times[i]! - HEADING_BASELINE_S * 1e6);
    const b = Math.min(n - 1, atOrAfter(times, times[i]! + HEADING_BASELINE_S * 1e6));
    if (a >= b || b <= 0) continue;
    if (times[b]! - times[a]! > 3e6) continue;
    if (distanceM(gps[a]!, gps[b]!) < 0.5) continue;
    heading[i] = bearing(gps[a]!, gps[b]!);
  }
  // Unwrap the headings into one continuous turn, so 359° → 1° is +2°, not −358°.
  let prev = NaN, turned = 0;
  for (let i = 0; i < n; i++) {
    const h = heading[i]!;
    if (!Number.isFinite(h)) continue;
    turned = Number.isFinite(prev) ? turned + wrapPi(h - prev) : h;
    heading[i] = turned;
    prev = h;
  }
  const deg = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = speed ? speed[i]! : gps[i]!.speed;
    const a = atOrAfter(times, times[i]! - RATE_BASELINE_S * 1e6);
    const b = Math.min(n - 1, atOrAfter(times, times[i]! + RATE_BASELINE_S * 1e6));
    const ha = heading[a]!, hb = heading[b]!;
    const dt = (times[b]! - times[a]!) / 1e6;
    let angle = 0;
    if (v > MIN_LEAN_SPEED && dt > 0.1 && dt < 3 && Number.isFinite(ha) && Number.isFinite(hb)) {
      const omega = wrapPi(hb - ha) / dt; // rad/s, positive turning right
      angle = Math.atan2(v * omega, G) * DEG;
      if (!Number.isFinite(angle)) angle = 0;
      angle = Math.max(-MAX_LEAN, Math.min(MAX_LEAN, angle));
    }
    deg[i] = angle;
  }
  // One light pass takes the last of the fix-to-fix jitter out without softening a real turn.
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = deg[Math.max(0, i - 1)]!, c = deg[i]!, q = deg[Math.min(n - 1, i + 1)]!;
    out[i] = (p + c * 2 + q) / 4;
  }
  return finish(times, out);
}

/**
 * Camera tilt (roll) from gravity samples. The streams use x right, y down, z forward, so a level
 * camera reads [0, 1, 0] and a camera rolled right reads [sin θ, cos θ, 0].
 */
export function tiltFromGravity(grav: readonly { t: number; v: [number, number, number] }[]): AngleSeries {
  if (grav.length < 2) return EMPTY;
  const times = new Float64Array(grav.length);
  const raw = new Float32Array(grav.length);
  let n = 0;
  for (const s of grav) {
    const [x, y] = s.v;
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.hypot(x, y) < 1e-6) continue;
    let a = Math.atan2(x, y) * DEG; // positive right
    if (a > 180) a -= 360; else if (a < -180) a += 360;
    a = Math.max(-MAX_TILT, Math.min(MAX_TILT, a));
    times[n] = s.t;
    raw[n++] = a;
  }
  if (n < 2) return EMPTY;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = raw[Math.max(0, i - 1)]!, c = raw[i]!, q = raw[Math.min(n - 1, i + 1)]!;
    out[i] = (p + c * 2 + q) / 4;
  }
  return finish(times.subarray(0, n), out);
}

function finish(t: Float64Array, deg: Float32Array): AngleSeries {
  let maxLeft = 0, maxRight = 0;
  for (const a of deg) {
    if (a < 0) maxLeft = Math.max(maxLeft, -a); else maxRight = Math.max(maxRight, a);
  }
  return { t, deg, maxLeft, maxRight, has: deg.length >= 2 };
}
