// Shot match: makes one clip's colour look like another's (two cameras on the same ride, a
// GoPro and an Insta360, a clip shot as the sun went in). Like Resolve's Shot Match it is its own
// correction, kept apart from the clip's grade: it is applied after the clip's colour (grade,
// wheels, curves, qualifiers, colour masks) and before the project LUT and film look, so the same
// look over both clips then looks the same. Removing it leaves the grade as it was.
//
// It is fitted from pictures of both clips (several moments of each, as shown, before LUT and film
// look) in three steps, each on what the one before left:
//   1. colour balance: a multiplier per channel that makes the near-grey parts of the picture
//      the same colour (falls back to the whole picture's average when little is grey),
//   2. tone: brightness y → black + gain · y^gamma, fitted to the two pictures' brightness spread,
//   3. colour amount: how strong colours are, from the typical distance from grey.
// Pure maths, shared by the finish shader's uniforms (finish.ts `shotMatch`) and the tests.

export type Rgb3 = [number, number, number];

export interface ShotMatch {
  /** Colour balance: a multiplier per channel (brightness kept). */
  balance: Rgb3;
  /** Tone on brightness: y → black + gain · y^gamma. */
  black: number;
  gain: number;
  gamma: number;
  /** Colour amount (1 = as it was). */
  sat: number;
  /** How much of the match is used, 0–1. */
  mix: number;
  /** What it was matched to, as shown ("Clip 3 · GX010042"). */
  to: string;
}

/** Rec. 709 brightness weights. */
export const LUMA: Rgb3 = [0.2126, 0.7152, 0.0722];
const luma = (r: number, g: number, b: number) => LUMA[0] * r + LUMA[1] * g + LUMA[2] * b;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Limits of a fitted match: beyond them the pictures are too unlike to go by. */
export const MATCH_LIMITS = { balance: [0.7, 1.4], black: [-0.15, 0.15], gain: [0.6, 1.6], gamma: [0.5, 2], sat: [0.5, 1.8] } as const;

export const NO_MATCH: Omit<ShotMatch, 'to'> = { balance: [1, 1, 1], black: 0, gain: 1, gamma: 1, sat: 1, mix: 1 };

/** The match as used, with its mix: every part moves from "no change" towards the fitted value. */
export function mixedMatch(m: ShotMatch): Omit<ShotMatch, 'mix' | 'to'> {
  const f = clamp(m.mix, 0, 1);
  return {
    balance: m.balance.map((v) => v ** f) as Rgb3,
    black: m.black * f,
    gain: m.gain ** f,
    gamma: m.gamma ** f,
    sat: m.sat ** f,
  };
}

/** The finish shader's two vec4s: balance and on/off, then black, gain, gamma, colour amount. */
export function shotMatchUniforms(m: ShotMatch | null | undefined): number[] | null {
  if (!m || m.mix <= 0.001) return null;
  const e = mixedMatch(m);
  return [...e.balance, 1, e.black, e.gain, e.gamma, e.sat];
}

/** One colour (0–1) through the match (as finish.ts `shotMatch` does). */
export function applyShotMatch(rgb: Rgb3, m: Omit<ShotMatch, 'mix' | 'to'>): Rgb3 {
  const r = rgb[0] * m.balance[0], g = rgb[1] * m.balance[1], b = rgb[2] * m.balance[2];
  const y = luma(r, g, b);
  const y2 = clamp(m.black + m.gain * Math.max(0, y) ** m.gamma, 0, 1);
  return [r, g, b].map((v) => clamp(y2 + (v - y) * m.sat, 0, 1)) as Rgb3;
}

// --- Fitting ------------------------------------------------------------------------------------------

/** Pixels of one or more pictures: RGB triples, 0–1. */
export type Pixels = Float32Array;

/** RGBA bytes (canvas ImageData) to the 0–1 triples fitting reads. */
export function rgbaToPixels(rgba: Uint8ClampedArray | Uint8Array): Pixels {
  const n = rgba.length >> 2, out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { out[i * 3] = rgba[i * 4]! / 255; out[i * 3 + 1] = rgba[i * 4 + 1]! / 255; out[i * 3 + 2] = rgba[i * 4 + 2]! / 255; }
  return out;
}

const clipped = (r: number, g: number, b: number) => Math.max(r, g, b) > 0.985 || Math.max(r, g, b) < 0.015;

/** Average colour of the near-grey, well-exposed parts (and how many there were), and of everything not clipped. */
function balanceStats(p: Pixels): { grey: Rgb3; greyShare: number; all: Rgb3 } {
  const grey: Rgb3 = [0, 0, 0], all: Rgb3 = [0, 0, 0];
  let ng = 0, na = 0;
  const n = p.length / 3;
  for (let i = 0; i < n; i++) {
    const r = p[i * 3]!, g = p[i * 3 + 1]!, b = p[i * 3 + 2]!;
    if (clipped(r, g, b)) continue;
    all[0] += r; all[1] += g; all[2] += b; na++;
    const y = luma(r, g, b);
    if (y < 0.12 || y > 0.88) continue;
    if ((Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(y, 0.05) > 0.3) continue;
    grey[0] += r; grey[1] += g; grey[2] += b; ng++;
  }
  const div = (v: Rgb3, k: number) => (k ? (v.map((x) => x / k) as Rgb3) : ([0.5, 0.5, 0.5] as Rgb3));
  return { grey: div(grey, ng), greyShare: n ? ng / n : 0, all: div(all, na) };
}

/** Brightness at these shares of the pixels (sorted). */
const PCT = [0.02, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.98];
function lumaPercentiles(p: Pixels, bal: Rgb3 = [1, 1, 1]): number[] {
  const n = p.length / 3, ys = new Float32Array(n);
  for (let i = 0; i < n; i++) ys[i] = luma(p[i * 3]! * bal[0], p[i * 3 + 1]! * bal[1], p[i * 3 + 2]! * bal[2]);
  ys.sort();
  return PCT.map((q) => ys[Math.min(n - 1, Math.floor(q * n))] ?? 0);
}

/** Typical colour strength (median distance from grey) of the mid-bright, unclipped pixels. */
function colourStrength(p: Pixels, m?: Omit<ShotMatch, 'mix' | 'to' | 'sat'>): number {
  const n = p.length / 3, d: number[] = [];
  for (let i = 0; i < n; i++) {
    let rgb: Rgb3 = [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!];
    if (clipped(...rgb)) continue;
    if (m) rgb = applyShotMatch(rgb, { ...m, sat: 1 });
    const y = luma(...rgb);
    if (y < 0.08 || y > 0.92) continue;
    d.push(Math.hypot(rgb[0] - y, rgb[1] - y, rgb[2] - y));
  }
  if (!d.length) return 0;
  d.sort((a, b) => a - b);
  return d[d.length >> 1]!;
}

/**
 * The match that makes `target` (pixels of the clip to change, as it is now, without a match)
 * look like `reference`. Null when there is too little in either picture to go by.
 */
export function fitShotMatch(target: Pixels, reference: Pixels, to = ''): ShotMatch | null {
  if (target.length < 300 || reference.length < 300) return null;
  const L = MATCH_LIMITS;
  // 1. Colour balance.
  const t = balanceStats(target), r = balanceStats(reference);
  const greyOk = t.greyShare >= 0.01 && r.greyShare >= 0.01;
  const tm = greyOk ? t.grey : t.all, rm = greyOk ? r.grey : r.all;
  // (Without grey to go by, the average colour is only half trusted: a red jacket isn't a colour cast.)
  const trust = greyOk ? 1 : 0.5;
  let balance = [0, 1, 2].map((i) => (tm[i]! > 0.01 ? 1 + trust * ((rm[i]! / tm[i]!) * (luma(...tm) / Math.max(1e-4, luma(...rm))) - 1) : 1)) as Rgb3;
  // Keep the brightness of that average colour: tone is step 2's job.
  const keep = luma(...tm) / Math.max(1e-4, luma(tm[0] * balance[0], tm[1] * balance[1], tm[2] * balance[2]));
  balance = balance.map((v) => clamp(v * keep, L.balance[0], L.balance[1])) as Rgb3;

  // 2. Tone: fit reference brightness = black + gain · target^gamma at matching shares of the pixels.
  const tp = lumaPercentiles(target, balance), rp = lumaPercentiles(reference);
  let best = { err: Infinity, black: 0, gain: 1, gamma: 1 };
  for (let k = 0; k <= 80; k++) {
    const gamma = Math.exp(Math.log(L.gamma[0]) + ((Math.log(L.gamma[1]) - Math.log(L.gamma[0])) * k) / 80);
    const xs = tp.map((x) => Math.max(0, x) ** gamma);
    const n = xs.length, mx = xs.reduce((s, v) => s + v, 0) / n, my = rp.reduce((s, v) => s + v, 0) / n;
    let sxy = 0, sxx = 0;
    for (let i = 0; i < n; i++) { sxy += (xs[i]! - mx) * (rp[i]! - my); sxx += (xs[i]! - mx) ** 2; }
    const gain = clamp(sxx > 1e-9 ? sxy / sxx : 1, L.gain[0], L.gain[1]);
    const black = clamp(my - gain * mx, L.black[0], L.black[1]);
    let err = 0;
    for (let i = 0; i < n; i++) err += (black + gain * xs[i]! - rp[i]!) ** 2;
    // (A hair of preference for no change, so equal pictures fit exactly "nothing".)
    err += 1e-7 * Math.abs(Math.log(gamma));
    if (err < best.err) best = { err, black, gain, gamma };
  }

  // 3. Colour amount, measured after steps 1 and 2.
  const part = { balance, black: best.black, gain: best.gain, gamma: best.gamma };
  const ct = colourStrength(target, part), cr = colourStrength(reference);
  const sat = ct > 0.005 && cr > 0.0 ? clamp(cr / ct, L.sat[0], L.sat[1]) : 1;
  const round = (v: number) => Math.round(v * 10000) / 10000;
  return {
    balance: balance.map(round) as Rgb3, black: round(best.black), gain: round(best.gain), gamma: round(best.gamma), sat: round(sat),
    mix: 1, to,
  };
}

/** How far apart two sets of pixels look (for checks): mean brightness spread gap, colour balance gap and colour amount gap. */
export function lookDistance(a: Pixels, b: Pixels): number {
  const pa = lumaPercentiles(a), pb = lumaPercentiles(b);
  const tone = pa.reduce((s, v, i) => s + Math.abs(v - pb[i]!), 0) / pa.length;
  const ma = balanceStats(a).all, mb = balanceStats(b).all;
  const ya = luma(...ma), yb = luma(...mb);
  const cast = [0, 1, 2].reduce((s, i) => s + Math.abs(ma[i]! - ya - (mb[i]! - yb)), 0) / 3;
  const sat = Math.abs(colourStrength(a) - colourStrength(b));
  return tone + cast + sat;
}

/** Every pixel through the match (for checks and the before/after preview). */
export function matchPixels(p: Pixels, m: ShotMatch): Pixels {
  const e = mixedMatch(m), out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) out.set(applyShotMatch([p[i]!, p[i + 1]!, p[i + 2]!], e), i);
  return out;
}

const finite = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
/** A match made safe (from a file); undefined when there is none. */
export function cleanShotMatch(raw: unknown): ShotMatch | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Partial<ShotMatch>;
  const L = MATCH_LIMITS;
  const bal = Array.isArray(o.balance) && o.balance.length === 3 ? o.balance : [1, 1, 1];
  return {
    balance: bal.map((v) => clamp(finite(v, 1), L.balance[0], L.balance[1])) as Rgb3,
    black: clamp(finite(o.black, 0), L.black[0], L.black[1]),
    gain: clamp(finite(o.gain, 1), L.gain[0], L.gain[1]),
    gamma: clamp(finite(o.gamma, 1), L.gamma[0], L.gamma[1]),
    sat: clamp(finite(o.sat, 1), L.sat[0], L.sat[1]),
    mix: clamp(finite(o.mix, 1), 0, 1),
    to: typeof o.to === 'string' ? o.to.slice(0, 200) : '',
  };
}
