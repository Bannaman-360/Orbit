// Airtime: in the air, the camera falls with the rider and its accelerometer reads close to 0 G
// (on the ground it reads about 1 G, more in turns and landings). A stretch below a threshold,
// long enough, is a jump.

export interface AirtimeSettings {
  /** Below this many G counts as in the air. */
  below: number;
  /** Shorter dips aren't jumps (ms). */
  minMs: number;
  /** Also count a shallower dip that ends in a hard landing (the dip-then-spike shape). */
  shape: boolean;
  /** Stretches in the air closer together than this (ms) are one jump: a rider moving mid-air
   *  lifts the reading for a moment without landing. */
  joinMs: number;
  /** Median filter over this many samples instead of the light average (rough ground, see
   *  `findJumpsAdaptive`). 0 = off. */
  medianSamples?: number;
  /** Back on the ground only once the reading is this far above the threshold (G). */
  hysteresis?: number;
  /** A landing must reach at least this many G. */
  minLandingG?: number;
}
export const DEFAULT_AIRTIME: AirtimeSettings = { below: 0.4, minMs: 200, shape: true, joinMs: 300 };
/** Dip-then-spike: the dip may read this much above the threshold… */
const SHAPE_SLACK = 0.2;
/** …when it ends in a landing at least this hard (G), within LAND_WINDOW_US. Pumping over a
 *  roller dips about as low but lands softer or the dip is shorter (measured on pump-track rides). */
const SHAPE_LANDING_G = 2.5;
const LAND_WINDOW_US = 300_000;
/** Between two parts of one jump the reading stays under this: a lift mid-air, not a landing. */
const STILL_IN_AIR_G = 1.0;
/** A wheel that clips something mid-air (the lip, the next roller) reads one short knock above
 *  STILL_IN_AIR_G and goes straight back to falling: still one jump when the knock lasts no longer
 *  than this… */
const KNOCK_MS = 150;
/** …and the parts are at most this many times joinMs apart (500 ms by default; measured on a jump
 *  at 6:49 in GS010004 that split in two: a 120 ms knock of 3.9 G between parts 360 ms apart). */
const KNOCK_JOIN = 5 / 3;
/** Every jump ends in a landing: a reading that never comes back above this wasn't in the air. */
const MIN_LANDING_G = 1.3;
/** Touchdown is looked for this long after the reading comes back up through the threshold. Reaching
 *  for the landing can hold the reading at 0.4–0.9 G for a third of a second before the wheels touch
 *  (GS010004 at 1:12.2 and 6:03.1, GS010119 at 0:21.6); a reading that stays under 1 G for longer
 *  than this isn't followed by a landing, and the jump keeps its first end. */
const TOUCHDOWN_US = 1_000_000;
/** Back on the ground only once the reading is this much above the threshold (no chatter). */
const HYSTERESIS = 0.15;
/** Longer than this isn't a jump (a camera dropped or thrown). */
const MAX_MS = 8000;

export interface Jump {
  /** Takeoff and landing, media time µs. */
  startUs: number;
  endUs: number;
  airMs: number;
  /** Hardest reading in the landing (G). */
  landingG: number;
  /** Ground speed through the jump (m/s), from GPS; missing without a GPS fix. */
  speedMs?: number;
  /** How far it went along the ground (m): ground speed × time in the air. */
  distanceM?: number;
}

/**
 * Distance of a jump from the ground speed around it. In the air nothing pushes the bike
 * forward or holds it back (air drag over a second is a few cm), so the horizontal speed stays
 * what it was at takeoff and distance = speed × airtime. GPS speed is Doppler-measured and
 * smoothed over about a second, so it's read across the whole jump and a little either side,
 * which also steadies it against the jolt of the landing.
 */
export function jumpDistance(j: Jump, speedAt: (t: number) => number): Jump {
  const a = j.startUs - 150_000, b = j.endUs;
  let sum = 0, c = 0;
  for (let k = 0; k <= 10; k++) { const v = speedAt(a + ((b - a) * k) / 10); if (Number.isFinite(v)) { sum += v; c++; } }
  if (c < 6) return j;
  const speedMs = sum / c;
  return { ...j, speedMs: Math.round(speedMs * 100) / 100, distanceM: Math.round(speedMs * (j.airMs / 1000) * 10) / 10 };
}

/** Jumps in a G-force series (`t` in µs, `g` in G, gravity included), in time order. */
export function findJumps(t: ArrayLike<number>, g: ArrayLike<number>, s: Partial<AirtimeSettings> = {}): Jump[] {
  const { below, minMs, shape, joinMs, medianSamples = 0, hysteresis = HYSTERESIS, minLandingG = MIN_LANDING_G } = { ...DEFAULT_AIRTIME, ...s };
  const n = Math.min(t.length, g.length);
  if (n < 3) return [];
  // Light smoothing (±~20 ms): enough to steady single noisy samples, not to blur takeoff.
  const rate = (n - 1) / ((t[n - 1]! - t[0]!) / 1e6 || 1);
  const r = Math.max(0, Math.round(rate * 0.02));
  const v = new Float64Array(n);
  const half = medianSamples >> 1;
  const win: number[] = [];
  for (let i = 0; i < n; i++) {
    if (medianSamples >= 3) {
      win.length = 0;
      for (let k = Math.max(0, i - half); k <= Math.min(n - 1, i + half); k++) win.push(g[k]!);
      win.sort((a, b) => a - b);
      v[i] = win[win.length >> 1]!;
      continue;
    }
    let sum = 0, c = 0;
    for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++) { sum += g[k]!; c++; }
    v[i] = sum / c;
  }
  // When a level is crossed between two samples (linear).
  const cross = (i: number, level: number) => {
    const a = v[i - 1]!, b = v[i]!;
    const f = b === a ? 0 : (level - a) / (b - a);
    return t[i - 1]! + Math.max(0, Math.min(1, f)) * (t[i]! - t[i - 1]!);
  };
  // Stretches below a level, with the landing (back up through the level) found to the sample.
  const stretches = (level: number) => {
    const raw: { s: number; e: number; ei: number }[] = [];
    let inAir = false, s0 = 0;
    for (let i = 1; i < n; i++) {
      if (!inAir && v[i]! < level) { inAir = true; s0 = v[i - 1]! >= level ? cross(i, level) : t[i]!; }
      else if (inAir && v[i]! > level + hysteresis) {
        inAir = false;
        let j = i;
        while (j > 1 && v[j - 1]! >= level) j--;
        raw.push({ s: s0, e: cross(j, level), ei: i });
      }
    }
    // Parts of one jump: close together, and nothing in between that reads like touching down.
    // How long the reading spends at ground level between two parts (ms).
    const onGround = (from: number, until: number) => {
      let ms = 0;
      for (let k = Math.max(1, from - 1); k < n && t[k - 1]! < until; k++) if (v[k]! >= STILL_IN_AIR_G) ms += (t[k]! - t[k - 1]!) / 1000;
      return ms;
    };
    const merged: typeof raw = [];
    for (const x of raw) {
      const last = merged[merged.length - 1];
      const gap = last ? (x.s - last.e) / 1000 : Infinity;
      // A knock only joins two parts that are each long enough to be a jump: short dips around
      // a roller are pumping, not one jump.
      const jumpLike = last && (last.e - last.s) / 1000 >= minMs && (x.e - x.s) / 1000 >= minMs;
      const ground = gap < joinMs || (jumpLike && gap < joinMs * KNOCK_JOIN) ? onGround(last!.ei, x.s) : Infinity;
      if ((gap < joinMs && ground === 0) || (jumpLike && gap < joinMs * KNOCK_JOIN && ground <= KNOCK_MS)) { last!.e = x.e; last!.ei = x.ei; } else merged.push({ ...x });
    }
    return merged.filter((x) => { const ms = (x.e - x.s) / 1000; return ms >= minMs && ms <= MAX_MS; });
  };
  const found = stretches(below);
  if (shape) {
    // A shallower dip counts when a hard landing follows it straight away.
    for (const x of stretches(below + SHAPE_SLACK)) {
      if (found.some((f) => f.s < x.e && x.s < f.e)) continue;
      let spike = 0;
      for (let k = x.ei; k < n && t[k]! - x.e < LAND_WINDOW_US; k++) spike = Math.max(spike, v[k]!);
      if (spike >= SHAPE_LANDING_G) found.push(x);
    }
    found.sort((a, b) => a.s - b.s);
  }
  // Touching down: the reading coming back up through the threshold is often still in the air.
  // Reaching for the landing (legs and arms pushing the bike down) lifts the reading to 0.4–0.9 G,
  // and it can wobble back down, before the wheels touch. Only the ground pushes the reading back
  // above 1 G, so the jump ends where it first gets there.
  const touchdown = (x: { e: number; ei: number }) => {
    let k = x.ei - 1;
    while (k > 0 && t[k - 1]! >= x.e) k--;
    for (; k < n && t[k]! - x.e <= TOUCHDOWN_US; k++) {
      if (v[k]! >= STILL_IN_AIR_G) return k > 0 && v[k - 1]! < STILL_IN_AIR_G ? Math.max(x.e, cross(k, STILL_IN_AIR_G)) : Math.max(x.e, t[k]!);
    }
    return x.e;
  };
  // A dip that starts before the reading is back above 1 G is the same jump.
  const whole: { s: number; e: number; ei: number; land: number }[] = [];
  for (const x of found) {
    const last = whole[whole.length - 1];
    if (last && x.s < last.land) { last.e = x.e; last.ei = x.ei; last.land = Math.max(last.land, touchdown(x)); }
    else whole.push({ ...x, land: touchdown(x) });
  }
  const out: Jump[] = [];
  for (const x of whole) {
    const e = x.land;
    if ((e - x.s) / 1000 > MAX_MS) continue;
    const airMs = (e - x.s) / 1000;
    // A landing comes within 0.4 s of the reading first coming back up through the threshold. A
    // dip that only drifts back above 1 G later, with no hit, is the bike bouncing back after a
    // hard landing (GS010118 at 0:23.8), not a jump.
    let hit = 0;
    for (let k = x.ei; k < n && t[k]! - x.e < 400_000; k++) hit = Math.max(hit, g[k]!);
    if (hit < minLandingG) continue;
    // Hardest moment within 0.4 s of touching down.
    let peak = 0;
    for (let k = x.ei; k < n && t[k]! - e < 400_000; k++) peak = Math.max(peak, g[k]!);
    out.push({ startUs: Math.round(x.s), endUs: Math.round(e), airMs: Math.round(airMs), landingG: Math.round(peak * 10) / 10 });
  }
  return out;
}

/** Totals for a list of jumps. */
export function airtimeStats(j: Jump[]) {
  const total = j.reduce((a, x) => a + x.airMs, 0);
  const far = j.filter((x) => x.distanceM !== undefined);
  return { farthestM: far.length ? far.reduce((a, x) => Math.max(a, x.distanceM!), 0) : undefined, count: j.length, longestMs: j.reduce((a, x) => Math.max(a, x.airMs), 0), totalMs: total, hardestG: j.reduce((a, x) => Math.max(a, x.landingG), 0) };
}

/** What the ground feels like over one stretch of riding. */
export interface GroundFeel {
  /** Typical reading on the ground (G). Rough ground and hard turns lift it above 1. */
  baseline: number;
  /** How much the reading jitters from one sample to the next (G). */
  noise: number;
}

function median(a: number[]): number {
  if (!a.length) return 0;
  const b = [...a].sort((x, y) => x - y);
  return b[b.length >> 1]!;
}

/** Baseline and jitter of a G series, ignoring the dips and landings of jumps. */
export function groundFeel(g: ArrayLike<number>): GroundFeel {
  const d: number[] = [], on: number[] = [];
  for (let i = 1; i < g.length; i++) {
    const x = g[i]!;
    if (x > 0.7 && x < 2) { on.push(x); if (g[i - 1]! > 0.7 && g[i - 1]! < 2) d.push(Math.abs(x - g[i - 1]!)); }
  }
  return { baseline: median(on) || 1, noise: median(d) };
}

/** Settings that suit a ground feel. Smooth snow or tarmac reads cleanly, so a short filter and a
 *  low threshold work. A bike on roots, or skis on a bumpy slope, jitter so much that the reading
 *  in the air is a noisy 0.2 to 0.7 and never settles below 0.4: it needs a longer median filter
 *  and a higher threshold, and a landing hard enough to stand out from the jitter. */
export function settingsForGround(f: GroundFeel, base: Partial<AirtimeSettings> = {}): Partial<AirtimeSettings> {
  const rough = Math.max(0, Math.min(1, (f.noise - 0.08) / 0.17));
  return {
    below: 0.4 + 0.2 * rough,
    medianSamples: rough > 0.5 ? 5 : 3,
    hysteresis: 0.15 + 0.1 * rough,
    minLandingG: Math.max(MIN_LANDING_G, Math.min(1.8, f.baseline + 0.4 * rough + 0.3)),
    ...base,
  };
}

/** Stretches of riding: where the ground speed is at least this (m/s). Walking and handling the
 *  camera are slower, and their dips aren't jumps. */
const RIDING_MS = 2;
/** Stretches of riding closer together than this (s) are one. */
const RIDING_GAP_S = 4;
const RIDING_PAD_S = 1.5;

/** When a rider was moving: [startUs, endUs] pairs, from GPS ground speed (m/s) over time (µs). */
export function ridingStretches(gt: ArrayLike<number>, speed: ArrayLike<number>): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < Math.min(gt.length, speed.length); i++) {
    if (!(speed[i]! >= RIDING_MS)) continue;
    const t = gt[i]!;
    const last = out[out.length - 1];
    if (last && t - last[1] < RIDING_GAP_S * 1e6) last[1] = t; else out.push([t, t]);
  }
  return out.map(([a, b]) => [a - RIDING_PAD_S * 1e6, b + RIDING_PAD_S * 1e6]);
}

/** GPS this far apart (s) leaves the time between unknown: lost lock under trees or in a tunnel. */
const GPS_GAP_S = 2;

/**
 * Whether GPS shows the camera standing still all through [a, b] (µs): readings close to its
 * start and end and none far apart in between, all slower than riding. A "jump" there is the
 * camera being picked up, put down or knocked (GX010149, a camera left standing for 15 minutes,
 * read 0.4 s in the air with a 3.2 G landing as it was picked up at 15:19). Where GPS doesn't
 * cover the time, nothing is known and the jump stays.
 */
export function gpsSaysStill(gt: ArrayLike<number>, speed: ArrayLike<number>, a: number, b: number): boolean {
  const n = Math.min(gt.length, speed.length);
  const gap = GPS_GAP_S * 1e6;
  let first = -1, last = -1;
  for (let i = 0; i < n; i++) {
    const x = gt[i]!;
    if (x < a - gap) continue;
    if (x > b + gap) break;
    if (!(speed[i]! < RIDING_MS)) return false;
    if (last >= 0 && x - gt[last]! > gap) return false;
    if (first < 0) first = i;
    last = i;
  }
  return first >= 0 && gt[first]! - a <= gap && b - gt[last]! <= gap;
}

/** Ground this rough (jitter in G, see `groundFeel`) hides jumps from the usual settings: the reading
 *  in the air is a noisy 0.2 to 0.7 and never settles below 0.4 (GS010144 at 2:08 to 2:17 reads
 *  0.25). A pump track ridden hard reads up to about 0.2 (GS010004), and its jumps are found as
 *  they are, so it isn't touched. */
const ROUGH_NOISE = 0.22;
/** A jump found on rough ground must average under this in the air: falling reads close to 0 G
 *  even with jitter on top. Unweighting over a crest stays nearer 0.7 (GS010144 at 1:58). */
const ROUGH_AIR_MEAN_G = 0.6;
/** Rough ground is only looked at again for hidden jumps when its baseline sits close to gravity:
 *  real hopping over roots or moguls still averages close to 1 G. A baseline pushed well above that
 *  (GS010144 at 2:08–2:16, 1.3 G: picking a way across a choppy, refrozen car park between two
 *  parked cars) is constant jostling, not jumping, and the usual settings' "6 jumps" there were
 *  never real. */
const ROUGH_BASELINE_SLACK = 0.15;

/**
 * Jumps on a clip whose ground changes: smooth snow or tarmac, then roots or a rough slope, or a
 * clip that changes sport. Everything `findJumps` finds stays as it is. On top, the clip is cut
 * into stretches of riding by GPS speed (the whole clip without GPS), each split again where the
 * ground feel changes (`feelChanges`). Stretches standing still or riding smoothly are left alone;
 * on very rough stretches the jumps are looked for again with settings suited to that ground
 * (`settingsForGround`), and ones the usual settings missed are added.
 */
export function findJumpsAdaptive(
  t: ArrayLike<number>,
  g: ArrayLike<number>,
  gps?: { t: ArrayLike<number>; speed: ArrayLike<number> },
  s: Partial<AirtimeSettings> = {},
): Jump[] {
  const n = Math.min(t.length, g.length);
  const pad = RIDING_PAD_S * 1e6;
  // Nobody jumps from standing still: what GPS shows happening while stopped is handling.
  const out = findJumps(t, g, s).filter((j) => !(gps && gpsSaysStill(gps.t, gps.speed, j.startUs - pad, j.endUs + pad)));
  if (n < 3) return out;
  const stretches: [number, number][] = gps && gps.t.length >= 2 ? ridingStretches(gps.t, gps.speed) : [[t[0]!, t[n - 1]!]];
  // The rider's own settings carry over: a higher threshold or a longer shortest jump moves the
  // rough-ground settings the same way.
  const shift = (s.below ?? DEFAULT_AIRTIME.below) - DEFAULT_AIRTIME.below;
  const keep = { ...(s.minMs !== undefined ? { minMs: s.minMs } : {}), ...(s.joinMs !== undefined ? { joinMs: s.joinMs } : {}), ...(s.shape !== undefined ? { shape: s.shape } : {}) };
  const added: Jump[] = [];
  for (const [a, b] of stretches) {
    let i0 = 0, i1 = n;
    while (i0 < n && t[i0]! < a) i0++;
    while (i1 > i0 && t[i1 - 1]! > b) i1--;
    if (i1 - i0 < 3) continue;
    const ts = Array.from({ length: i1 - i0 }, (_, k) => t[i0 + k]!);
    const gs = Array.from({ length: i1 - i0 }, (_, k) => g[i0 + k]!);
    for (const piece of feelChanges(ts, gs)) {
      const feel = groundFeel(piece.g);
      if (feel.noise < ROUGH_NOISE) continue;
      if (Math.abs(feel.baseline - 1) > ROUGH_BASELINE_SLACK) continue;
      const set = settingsForGround(feel);
      for (const j of findJumps(piece.t, piece.g, { ...set, ...keep, below: set.below! + shift })) {
        let sum = 0, c = 0;
        for (let k = 0; k < piece.t.length; k++) if (piece.t[k]! >= j.startUs && piece.t[k]! <= j.endUs) { sum += piece.g[k]!; c++; }
        if (!c || sum / c > ROUGH_AIR_MEAN_G) continue;
        if ([...out, ...added].some((x) => x.startUs < j.endUs && j.startUs < x.endUs)) continue;
        added.push(j);
      }
    }
    for (const j of findHardLandings(ts, gs)) {
      if ([...out, ...added].some((x) => x.startUs < j.endUs && j.startUs < x.endUs)) continue;
      added.push(j);
    }
  }
  return [...out, ...added].sort((x, y) => x.startUs - y.startUs);
}

/** A landing far harder than anything nearby is unmistakable even where the ground before it is too
 *  broken for the usual shape test to see one clean dip — a few scattered low samples rather than a
 *  smooth one (GS010144 at 2:01: a bumpy run-in the ground-roughness pass doesn't reach, 0.13 G of
 *  jitter, under what counts as very rough, ending in a hit over 7 G). Ordinary chatter, even a rough
 *  parking lot's, doesn't land anywhere near this hard. */
const HARD_LANDING_G = 4;
/** Some reduction beforehand, even a broken one, to tell a landing from a plain hard knock. */
const HARD_LANDING_DIP_G = 0.9;
const HARD_LANDING_LOOKBACK_MS = 600;
/** A sensor glitch is one sample; a real landing stays hard for a few. */
const HARD_LANDING_MIN_MS = 80;

/** A kicker pushes the rider up its face: the reading, averaged over ±RAMP_AVG_MS, stays at least
 *  RAMP_G for at least RAMP_MS right up to the lip. In the air it can bounce well above 1 G for a
 *  moment (skis and body moving, GS010144 at 2:00.7–2:01.1), but never for that long. */
const RAMP_G = 1.5;
const RAMP_MS = 250;
const RAMP_AVG_MS = 110;
/** How far before a hard landing to look for the ramp: a long jump is under about 3 s. */
const RAMP_LOOKBACK_MS = 3000;
/** Leaving the lip, the reading drops: below 1 G for takeoff, and below this within RAMP_DROP_MS
 *  (a berm or a turn eases off instead). */
const RAMP_DROP_G = 0.6;
const RAMP_DROP_MS = 300;
/** Riding along between the ramp and the landing means the ramp wasn't the takeoff: the averaged
 *  reading holds steady near 1 G (within RIDING_BAND) for RIDING_STEADY_MS (GS010083 at 0:10.8,
 *  0.4 s of it, then a separate hop). In the air it may bounce around 1 G but doesn't hold there
 *  (GS010144 at 2:00.7, 0.1 s at most). */
const RIDING_BAND = 0.15;
const RIDING_STEADY_MS = 300;
/** A landing starts at the first hard reading just before its hardest stretch. */
const LANDING_START_MS = 100;

/**
 * When a rider left the lip of a kicker that ended in landing `land` (an index): the end of the
 * last sustained push before it, where the reading drops below 1 G. Undefined when there's no ramp
 * to see (then the landing's own dip is used). GS010144: skis at the lip at 2:00.16, tails off at
 * 2:00.28, landing at 2:01.37: 1.08 s in the air, where the dip alone gave 0.16 s.
 */
function rampTakeoff(t: ArrayLike<number>, g: ArrayLike<number>, land: number, after: number): number | undefined {
  const avgAt = (i: number) => {
    let sum = 0, c = 0;
    for (let k = i; k >= 0 && t[i]! - t[k]! <= RAMP_AVG_MS * 1000; k--) { sum += g[k]!; c++; }
    for (let k = i + 1; k < land && t[k]! - t[i]! <= RAMP_AVG_MS * 1000; k++) { sum += g[k]!; c++; }
    return sum / c;
  };
  // Walk back from the landing to the last sustained push.
  let end = -1;
  for (let i = land - 1; i > after && t[land]! - t[i]! <= RAMP_LOOKBACK_MS * 1000; i--) {
    if (avgAt(i) < RAMP_G) continue;
    let a = i;
    while (a > after && avgAt(a - 1) >= RAMP_G) a--;
    if ((t[i]! - t[a]!) / 1000 >= RAMP_MS) { end = i; break; }
    i = a;
  }
  if (end < 0) return undefined;
  // The last firm reading on the ramp, then the first one below 1 G after it.
  let k = end;
  while (k > 0 && g[k]! < RAMP_G) k--;
  let i = k + 1;
  while (i < land && g[i]! >= 1) i++;
  if (i >= land) return undefined;
  let dropped = false;
  for (let j = i; j < land && t[j]! - t[i]! <= RAMP_DROP_MS * 1000; j++) if (g[j]! < RAMP_DROP_G) { dropped = true; break; }
  if (!dropped) return undefined;
  let steadyFrom = -1;
  for (let j = i; j < land; j++) {
    if (Math.abs(avgAt(j) - 1) <= RIDING_BAND) {
      if (steadyFrom < 0) steadyFrom = j;
      if ((t[j]! - t[steadyFrom]!) / 1000 >= RIDING_STEADY_MS) return undefined;
    } else steadyFrom = -1;
  }
  const f = (1 - g[i - 1]!) / (g[i]! - g[i - 1]!);
  return t[i - 1]! + Math.max(0, Math.min(1, f)) * (t[i]! - t[i - 1]!);
}

/** When a hard landing (its first reading over HARD_LANDING_G at index `i`) began: the first reading
 *  over 0.6 × HARD_LANDING_G within LANDING_START_MS before it, crossed to the sample. */
function landingStart(t: ArrayLike<number>, g: ArrayLike<number>, i: number): number {
  const level = HARD_LANDING_G * 0.6;
  let k = i;
  for (let j = i - 1; j > 0 && (t[i]! - t[j]!) / 1000 <= LANDING_START_MS; j--) if (g[j]! >= level) k = j;
  if (k < 1 || g[k - 1]! >= level) return t[k]!;
  const f = (level - g[k - 1]!) / (g[k]! - g[k - 1]!);
  return t[k - 1]! + Math.max(0, Math.min(1, f)) * (t[k]! - t[k - 1]!);
}

function findHardLandings(t: ArrayLike<number>, g: ArrayLike<number>): Jump[] {
  const n = Math.min(t.length, g.length);
  const out: Jump[] = [];
  let lastLand = 0;
  let i = 0;
  while (i < n) {
    if (g[i]! >= HARD_LANDING_G) {
      let j = i, peak = g[i]!;
      while (j < n && g[j]! >= HARD_LANDING_G * 0.6) { peak = Math.max(peak, g[j]!); j++; }
      const ms = (t[Math.min(j, n - 1)]! - t[i]!) / 1000;
      if (ms >= HARD_LANDING_MIN_MS) {
        let k = i, dipT = -1, dipG = Infinity;
        while (k > 0 && (t[i]! - t[k]!) / 1000 < HARD_LANDING_LOOKBACK_MS) { if (g[k]! < dipG) { dipG = g[k]!; dipT = t[k]!; } k--; }
        if (dipG < HARD_LANDING_DIP_G && dipT >= 0) {
          // Off a kicker the time in the air runs from the lip, not from the lowest reading.
          const from = Math.min(dipT, rampTakeoff(t, g, i, lastLand) ?? dipT);
          const to = Math.max(from, landingStart(t, g, i));
          out.push({ startUs: Math.round(from), endUs: Math.round(to), airMs: Math.round((to - from) / 1000), landingG: Math.round(peak * 10) / 10 });
        }
      }
      if (ms >= HARD_LANDING_MIN_MS) lastLand = j;
      i = j;
    } else i++;
  }
  return out;
}

/** Window for judging the ground feel (s). */
const FEEL_WIN_S = 6;
/** The ground feel has changed when the jitter moves this much between neighbouring windows (G). */
const FEEL_STEP = 0.07;

/**
 * Split a riding stretch where the ground feel changes for good (a different sport or surface),
 * so each part gets its own settings. Compares the jitter of neighbouring windows. A part under
 * `FEEL_WIN_S` isn't split off.
 */
export function feelChanges(t: number[], g: number[]): { t: number[]; g: number[] }[] {
  const n = t.length;
  const rate = (n - 1) / ((t[n - 1]! - t[0]!) / 1e6 || 1);
  const w = Math.round(rate * FEEL_WIN_S);
  if (w < 10 || n < w * 2 + 2) return [{ t, g }];
  const noise = (a: number, b: number) => groundFeel(g.slice(a, b)).noise;
  const cuts: number[] = [];
  let last = 0;
  for (let i = w; i + w <= n; i += Math.round(w / 3)) {
    if (i - last < w) continue;
    if (Math.abs(noise(i, i + w) - noise(i - w, i)) >= FEEL_STEP) { cuts.push(i); last = i; }
  }
  const out: { t: number[]; g: number[] }[] = [];
  let from = 0;
  for (const c of [...cuts, n]) {
    // Overlap a little so a jump over the cut isn't lost; duplicates are dropped by the caller.
    const a = Math.max(0, from - Math.round(rate * 0.5));
    out.push({ t: t.slice(a, c), g: g.slice(a, c) });
    from = c;
  }
  return out;
}
