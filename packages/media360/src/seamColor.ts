// Where the two lenses of a 360 camera meet. On some recordings (8K Max 2 clips, for one) the two
// halves of each split face differ a little right at the cut: up to about 4 % more or less red or
// blue and 2 % in brightness, changing along the seam and steady over the clip. The lenses are
// crossfaded over only a few degrees, so a strong grade turns that into a visible pink or cyan
// line. The difference is measured along the seam once per clip and faded out over a wide band
// either side of it, each lens moving half way. What differs over a whole lens (a hazy or darker
// lens) is left to lens matching (lensMatch.ts), which measures after this. CPU reference for the
// WGSL below.

import type { Rgb } from './inputColor';
import type { Vec3 } from './math';

/** Bins around the seam (the great circle between the lenses), by angle round the camera's z axis. */
export const SEAM_BINS = 64;
/** The correction fades out by this far from the seam (sine of the angle: 30°). */
export const SEAM_REACH = 0.5;
/** The largest correction (natural log of a channel ratio, about 8 %). */
const LIMIT = 0.08;
/** Spots that differ by more than this (natural log) are not the same thing seen twice. */
const OUTLIER = 0.12;

/** The same spot as each lens records it (0–1, as the picture is decoded), where on the seam, and at which moment of the clip. */
export interface SeamSample { angle: number; front: Rgb; back: Rgb; moment?: number }

/** Angle round the seam of a direction (front lens = +z), −π…π. */
export const seamAngle = (d: Vec3) => Math.atan2(d[1], d[0]);

const luma = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const med = (v: number[]) => { const q = [...v].sort((a, b) => a - b); return q[q.length >> 1]!; };

/**
 * How much more of each channel the back lens records than the front one, along the seam:
 * SEAM_BINS × 3 natural-log ratios. Each moment is measured on its own; where the moments
 * disagree (things near the camera, seen from two places, or a scene that keeps changing) the
 * correction is made smaller, down to none. Null when too little of the seam could be seen.
 */
export function fitSeamColor(samples: SeamSample[]): Float32Array | null {
  // moment → bin → channel → values
  const moments = new Map<number, number[][][]>();
  for (const s of samples) {
    if (![...s.front, ...s.back].every((v) => v > 0.04 && v < 0.96)) continue;
    // Near things are seen from two places, so the spots differ by far more than the lenses do:
    // those are left out.
    if (Math.abs(Math.log(luma(s.back) / luma(s.front))) > 0.06) continue;
    const r = [0, 1, 2].map((k) => Math.log(s.back[k]! / s.front[k]!));
    if (r.some((v) => Math.abs(v) > OUTLIER)) continue;
    const b = Math.floor(((s.angle / (2 * Math.PI) + 0.5) * SEAM_BINS) % SEAM_BINS + SEAM_BINS) % SEAM_BINS;
    let bins = moments.get(s.moment ?? 0);
    if (!bins) moments.set(s.moment ?? 0, (bins = Array.from({ length: SEAM_BINS }, () => [[], [], []])));
    for (let k = 0; k < 3; k++) bins[b]![k]!.push(r[k]!);
  }
  const n = moments.size, single = n === 1;
  const got = Array.from({ length: SEAM_BINS }, (_, b) => {
    // Each moment's own figure for this bin.
    const each = [...moments.values()].filter((m) => m[b]![0]!.length >= (single ? 8 : 4)).map((m) => m[b]!.map(med));
    if (!each.length || each.length < Math.ceil(n / 3)) return null;
    return [0, 1, 2].map((k) => {
      const v = each.map((e) => e[k]!), m = med(v);
      if (each.length < 3) return m;
      // How sure the figure is: the spread between moments, against its size.
      const spread = 1.4826 * med(v.map((x) => Math.abs(x - m))), err2 = (1.57 * spread * spread) / each.length;
      return (m * m * m) / (m * m + err2 + 1e-12);
    });
  });
  const known = got.flatMap((g, i) => (g ? [i] : []));
  if (known.length < SEAM_BINS / 4) return null;
  // Fill the bins that couldn't be seen from their neighbours round the circle.
  const filled = got.map((g, i) => {
    if (g) return g;
    const before = [...known].reverse().find((j) => j < i) ?? known[known.length - 1]! - SEAM_BINS;
    const after = known.find((j) => j > i) ?? known[0]! + SEAM_BINS;
    const f = (i - before) / (after - before), a = got[(before + SEAM_BINS) % SEAM_BINS]!, b = got[after % SEAM_BINS]!;
    return [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * f);
  });
  let cur = filled;
  for (let pass = 0; pass < 1; pass++) {
    cur = cur.map((_, i) => [0, 1, 2].map((k) => (cur[(i + SEAM_BINS - 1) % SEAM_BINS]![k]! + 2 * cur[i]![k]! + cur[(i + 1) % SEAM_BINS]![k]!) / 4));
  }
  const out = new Float32Array(SEAM_BINS * 3);
  cur.forEach((c, i) => c.forEach((v, k) => { out[i * 3 + k] = Math.max(-LIMIT, Math.min(LIMIT, v)); }));
  return out;
}

/** How much of the correction a direction gets: all of it on the seam, none from SEAM_REACH on. */
export function seamWeight(d: Vec3): number {
  const z = Math.abs(d[2]) / Math.hypot(d[0], d[1], d[2]);
  const t = Math.min(1, z / SEAM_REACH);
  return 1 - t * t * (3 - 2 * t);
}

/** The ratios at an angle round the seam (interpolated between bins). */
export function seamRatio(profile: Float32Array, angle: number): Rgb {
  const p = (angle / (2 * Math.PI) + 0.5) * SEAM_BINS - 0.5;
  const i = Math.floor(p), f = p - i, a = ((i % SEAM_BINS) + SEAM_BINS) % SEAM_BINS, b = (a + 1) % SEAM_BINS;
  return [0, 1, 2].map((k) => profile[a * 3 + k]! * (1 - f) + profile[b * 3 + k]! * f) as Rgb;
}

/** What a lens's recorded colour is multiplied by at a direction. */
export function seamGain(profile: Float32Array | null | undefined, d: Vec3, back: boolean): Rgb {
  if (!profile) return [1, 1, 1];
  const w = seamWeight(d) * (back ? -0.5 : 0.5), r = seamRatio(profile, seamAngle(d));
  return r.map((v) => Math.exp(v * w)) as Rgb;
}

/** The shader's uniforms: SEAM_BINS × (r, g, b, on). */
export function seamUniforms(profile: Float32Array | null | undefined): Float32Array {
  const out = new Float32Array(SEAM_BINS * 4);
  if (profile) for (let i = 0; i < SEAM_BINS; i++) out.set([profile[i * 3]!, profile[i * 3 + 1]!, profile[i * 3 + 2]!, 1], i * 4);
  return out;
}

export const SEAM_WGSL = /* wgsl */ `
fn seamGain(dirIn : vec3f, back : bool) -> vec3f {
  if (u.seam[0].w < 0.5) { return vec3f(1.0); }
  let d = normalize(dirIn);
  let w = (1.0 - smoothstep(0.0, ${SEAM_REACH.toFixed(4)}, abs(d.z))) * select(0.5, -0.5, back);
  if (w == 0.0) { return vec3f(1.0); }
  let p = (atan2(d.y, d.x) / (2.0 * PI) + 0.5) * ${SEAM_BINS}.0 - 0.5;
  let i = floor(p);
  let a = u32((i32(i) + ${SEAM_BINS}) % ${SEAM_BINS});
  let b = (a + 1u) % ${SEAM_BINS}u;
  return exp(mix(u.seam[a].xyz, u.seam[b].xyz, p - i) * w);
}
`;
