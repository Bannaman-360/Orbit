// Auto edit: picks the best moments of one or more rides and cuts them to the music.
// Neither Premiere nor Resolve can do this: they don't read the camera's ride data. We know where
// every jump took off and landed, where the rider pressed HiLight, how fast they went, how hard
// the bike was thrown around and how loud it got. Each of those makes a moment; the best ones,
// spread over the ride and kept in ride order, become cuts a whole number of beats long, and a
// jump's landing falls on a beat. This file is pure maths: the app reads the ride data
// (autoEditRun.ts) and turns the cuts into clips.

import { newId } from './id';
import { localAt, mediaAt, type SpeedKey } from './speed';

const S = 1e6;

/** What a ride's camera recorded, for one file (media µs). */
export interface RideSignals {
  /** The file (or anything that tells rides apart). */
  key: string;
  durationUs: number;
  jumps: { startUs: number; endUs: number; airMs: number; distanceM?: number }[];
  hilights: number[];
  /** Samples every `stepUs` from 0; NaN where not known. */
  stepUs: number;
  /** Ground speed, m/s. */
  speed?: ArrayLike<number>;
  /** Total G. */
  g?: ArrayLike<number>;
  /** Sound level, dB. */
  loud?: ArrayLike<number>;
  /** Stretches of riding (µs); missing = all of it. Standing still makes no moments. */
  riding?: [number, number][];
}

export type MomentKind = 'jump' | 'hilight' | 'speed' | 'g' | 'loud' | 'ride';
export const MOMENT_NAMES: Record<MomentKind, string> = { jump: 'Jump', hilight: 'HiLight', speed: 'Top speed', g: 'Hard turn or hit', loud: 'Loud moment', ride: 'Riding' };

export interface Moment {
  key: string;
  kind: MomentKind;
  score: number;
  /** The heart of it (media µs): a jump's landing, a HiLight, a peak. */
  peakUs: number;
  /** A jump's takeoff. */
  takeoffUs?: number;
}

export type Pace = 'calm' | 'normal' | 'fast';
/** Beats in a cut at each pace (a jump may run longer). */
export const PACE_BEATS: Record<Pace, number> = { calm: 8, normal: 4, fast: 2 };

export interface AutoEditOptions {
  /** How long the edit is (µs). */
  targetUs: number;
  /** Where the music's beats fall (timeline µs from the edit's start). Empty: a steady 120 BPM. */
  beats: number[];
  pace: Pace;
  use: { jumps: boolean; hilights: boolean; speed: boolean; g: boolean; loud: boolean };
  /** Slow each jump down in the air to this speed (e.g. 0.4); missing = jumps play at normal speed. */
  slowJumps?: number;
}

/** One cut of the edit. */
export interface AutoCut {
  key: string;
  kind: MomentKind;
  inUs: number;
  outUs: number;
  /** Speed ramp (slowed jumps). */
  speedKeys?: SpeedKey[];
  /** A jump's landing (media µs): it falls on a beat. */
  landingUs?: number;
  /** Where it starts and how long it plays on the timeline (µs). */
  atUs: number;
  lengthUs: number;
}

/** Time a jump gets before takeoff and after landing. */
const JUMP_BEFORE = 1.5 * S, JUMP_AFTER = 1.0 * S;
/** Speed ramp into and out of a slowed jump. */
const RAMP = 0.25 * S;
/** Least a signal must rise above (G away from 1; m/s and dB: no floor), and least range it's judged on. */
const FLOOR: Partial<Record<MomentKind, number>> = { speed: -Infinity, g: 0.5, loud: -Infinity };
const SPREAD: Partial<Record<MomentKind, number>> = { speed: 3, g: 1.2, loud: 10 };
/** Moments of one file closer than this are one moment. */
const MIN_APART = 4 * S;

function percentile(v: number[], p: number): number {
  const s = v.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))]! : NaN;
}

const riding = (r: RideSignals, t: number) => !r.riding || r.riding.some(([a, b]) => t >= a && t <= b);

/** Every moment worth showing in a ride, best first. */
export function findMoments(r: RideSignals, use: AutoEditOptions['use']): Moment[] {
  const out: Moment[] = [];
  if (use.jumps) for (const j of r.jumps) out.push({ key: r.key, kind: 'jump', score: 5 + j.airMs / 400 + (j.distanceM ?? 0) / 8, peakUs: j.endUs, takeoffUs: j.startUs });
  if (use.hilights) for (const t of r.hilights) out.push({ key: r.key, kind: 'hilight', score: 4.5, peakUs: Math.max(0, t - 1.5 * S) });

  // Every second: how fast, how hard, how loud, each against this ride's own range.
  const n = Math.floor(r.durationUs / S);
  const per = (v: ArrayLike<number> | undefined, f: (x: number[]) => number) => {
    if (!v) return null;
    const step = Math.max(1, Math.round(S / r.stepUs));
    return Array.from({ length: n }, (_, s) => {
      const part: number[] = [];
      for (let k = s * step; k < Math.min(v.length, (s + 1) * step); k++) if (Number.isFinite(v[k]!)) part.push(v[k]!);
      return part.length ? f(part) : NaN;
    });
  };
  const signals: [MomentKind, number[] | null][] = [
    ['speed', use.speed ? per(r.speed, (x) => x.reduce((a, b) => a + b, 0) / x.length) : null],
    ['g', use.g ? per(r.g, (x) => Math.max(...x.map((g) => Math.abs(g - 1)))) : null],
    ['loud', use.loud ? per(r.loud, (x) => Math.max(...x)) : null],
  ];
  const norm = signals.map(([kind, v]): [MomentKind, number[]] | null => {
    if (!v) return null;
    // Against the ride's own range, but never less than a real difference: chatter on smooth
    // ground, or a ride at one speed, makes no moments.
    const lo = Math.max(percentile(v, 0.3), FLOOR[kind]!), hi = Math.max(percentile(v, 0.98), lo + SPREAD[kind]!);
    if (!Number.isFinite(lo)) return null;
    return [kind, v.map((x) => (Number.isFinite(x) ? Math.max(0, Math.min(1.2, (x - lo) / (hi - lo))) : 0))];
  }).filter((x): x is [MomentKind, number[]] => !!x);
  if (norm.length) {
    const WEIGHT: Partial<Record<MomentKind, number>> = { speed: 1, g: 0.8, loud: 0.6 };
    const score = Array.from({ length: n }, (_, s) => (riding(r, s * S + S / 2) ? norm.reduce((a, [k, v]) => a + WEIGHT[k]! * v[s]!, 0) : 0));
    // Over 3 s, so one bump doesn't count as a moment.
    const smooth = score.map((_, s) => (score[s - 1] ?? score[s]!) * 0.25 + score[s]! * 0.5 + (score[s + 1] ?? score[s]!) * 0.25);
    for (let s = 0; s < n; s++) {
      const v = smooth[s]!;
      if (v <= 0.3) continue;
      let peak = true;
      for (let d = -3; d <= 3 && peak; d++) if (d && (smooth[s + d] ?? -1) > v) peak = false;
      if (!peak) continue;
      // Named after what made it stand out most.
      let kind = norm[0]![0], most = -1;
      for (const [k, x] of norm) if (WEIGHT[k]! * x[s]! > most) { most = WEIGHT[k]! * x[s]!; kind = k; }
      out.push({ key: r.key, kind, score: 2 * v, peakUs: s * S + S / 2 });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Timeline beats, made steady at the end (and steady 120 BPM with no music) so there are always enough. */
function beatGrid(beats: number[], targetUs: number): number[] {
  const b = beats.filter((t) => t > 0 && t < targetUs);
  const step = b.length >= 2 ? (b[b.length - 1]! - b[0]!) / (b.length - 1) : 0.5 * S;
  const out = b.length ? [...b] : [step];
  while (out[out.length - 1]! < targetUs + 8 * step) out.push(out[out.length - 1]! + step);
  return out;
}

/** The speed ramp of a slowed jump (media µs). */
function slowKeys(takeoffUs: number, landingUs: number, slow: number): SpeedKey[] {
  const k = (t: number, speed: number): SpeedKey => ({ id: newId('k'), t: Math.round(t), speed, ease: 'smooth' });
  return [k(takeoffUs - RAMP, 1), k(takeoffUs, slow), k(landingUs, slow), k(landingUs + RAMP, 1)];
}

/**
 * Plans the edit: which moments, in what order, and each cut's media in and out so it lasts
 * exactly its beats on the timeline. The last cut ends at `targetUs`, unless the rides are too
 * short to fill it (then the edit ends sooner, on a beat).
 */
export function planAutoEdit(rides: RideSignals[], o: AutoEditOptions): AutoCut[] {
  const grid = beatGrid(o.beats, o.targetUs);
  const beatUs = (grid[grid.length - 1]! - grid[0]!) / (grid.length - 1);
  const unit = PACE_BEATS[o.pace];
  const byKey = new Map(rides.map((r) => [r.key, r]));
  const order = new Map(rides.map((r, i) => [r.key, i]));

  // How many beats a moment wants: a jump all of its approach, air and landing; others one unit.
  const beatsFor = (m: Moment) => {
    if (m.kind !== 'jump') return unit;
    const air = (m.peakUs - m.takeoffUs!) / (o.slowJumps ?? 1);
    return Math.min(3 * unit, Math.max(unit, Math.ceil((JUMP_BEFORE + air + JUMP_AFTER + (o.slowJumps ? RAMP : 0)) / beatUs)));
  };
  const span = (m: Moment, beats: number): [number, number] => {
    const len = beats * beatUs;
    if (m.kind === 'jump') return [m.takeoffUs! - JUMP_BEFORE, m.peakUs + JUMP_AFTER];
    return [m.peakUs - len / 2, m.peakUs + len / 2];
  };

  // Best first, but each pick makes others near it in the same ride (within 45 s) count for less,
  // so the edit shows the whole ride and not one good minute.
  const pool = rides.flatMap((r) => findMoments(r, o.use)).map((m) => ({ m, beats: beatsFor(m) }));
  const picked: { m: Moment; beats: number }[] = [];
  let total = 0;
  const wantBeats = Math.round(o.targetUs / beatUs);
  while (total < wantBeats && pool.length) {
    let best = -1, bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const { m } = pool[i]!;
      const near = picked.filter((p) => p.m.key === m.key && Math.abs(p.m.peakUs - m.peakUs) < 45 * S).length;
      const s = m.score * 0.7 ** near;
      if (s > bestScore) { bestScore = s; best = i; }
    }
    const c = pool.splice(best, 1)[0]!;
    const [a, b] = span(c.m, c.beats);
    const clash = picked.some((p) => {
      if (p.m.key !== c.m.key) return false;
      const [pa, pb] = span(p.m, p.beats);
      return a < pb + 0.5 * S && b > pa - 0.5 * S || Math.abs(p.m.peakUs - c.m.peakUs) < MIN_APART;
    });
    if (clash) continue;
    picked.push(c);
    total += c.beats;
  }
  // Not enough moments: fill with riding spread evenly over what's left of each ride.
  // (Wide apart first; closer together only if that isn't enough.)
  for (const gap of [15 * S, 8 * S, 4 * S, unit * beatUs + S]) {
    for (const r of rides) {
      for (let t = 5 * S; t + unit * beatUs < r.durationUs - S && total < wantBeats; t += Math.max(gap, unit * beatUs + S)) {
        if (!riding(r, t)) continue;
        const m: Moment = { key: r.key, kind: 'ride', score: 0, peakUs: t };
        const [a, b] = span(m, unit);
        if (picked.some((p) => { const [pa, pb] = span(p.m, p.beats); return p.m.key === r.key && a < pb + 0.5 * S && b > pa - 0.5 * S; })) continue;
        picked.push({ m, beats: unit });
        total += unit;
      }
    }
  }
  picked.sort((x, y) => (order.get(x.m.key)! - order.get(y.m.key)!) || x.m.peakUs - y.m.peakUs);
  // Too many beats: take the surplus off the cuts with the most to spare (never below 2 beats).
  for (let over = total - wantBeats; over > 0; over--) {
    const c = picked.reduce((p, x) => (x.beats - (x.m.kind === 'jump' ? beatsFor(x.m) : 2) > p.beats - (p.m.kind === 'jump' ? beatsFor(p.m) : 2) ? x : p));
    if (c.beats <= 2) break;
    c.beats--;
  }

  // Lay them out on the beats. The first cut starts at 0, the last ends at the target.
  const cuts: AutoCut[] = [];
  let b = 0;
  const beatAt = (i: number) => (i <= 0 ? 0 : grid[i - 1]!);
  // (grid[0] is the first beat: boundary i is the i-th beat, boundary 0 the start.)
  picked.forEach((p, i) => {
    const r = byKey.get(p.m.key)!;
    const atUs = Math.round(beatAt(b));
    const last = i === picked.length - 1;
    let endUs = Math.round(beatAt(b + p.beats));
    if (last && Math.abs(o.targetUs - endUs) < p.beats * beatUs) endUs = o.targetUs;
    const len = endUs - atUs;
    b += p.beats;
    cuts.push({ ...placeCut(r, p.m, len, atUs, o, beatAt, b - p.beats, p.beats), atUs, lengthUs: len });
  });
  return cuts;
}

/** Media in and out of a cut so it plays `len` µs: a jump's landing on a beat, others round their peak. */
function placeCut(r: RideSignals, m: Moment, len: number, atUs: number, o: AutoEditOptions, beatAt: (i: number) => number, b0: number, beats: number):
  Pick<AutoCut, 'key' | 'kind' | 'inUs' | 'outUs' | 'speedKeys' | 'landingUs'> {
  const fit = (inUs: number, keys?: SpeedKey[]) => {
    // Keep inside the file: move the whole cut rather than cut it short.
    const timed = (i: number) => ({ inUs: i, outUs: r.durationUs, speed: 1, ...(keys ? { speedKeys: keys } : {}) });
    let i = Math.max(0, inUs);
    let out = mediaAt(timed(i), len);
    if (out > r.durationUs) { i = Math.max(0, i - (out - r.durationUs)); out = Math.min(r.durationUs, mediaAt(timed(i), len)); }
    return { key: r.key, kind: m.kind, inUs: Math.round(i), outUs: Math.round(out), ...(keys ? { speedKeys: keys } : {}) };
  };
  if (m.kind !== 'jump') return fit(m.kind === 'hilight' ? m.peakUs - 0.6 * len : m.peakUs - len / 2);
  const keys = o.slowJumps ? slowKeys(m.takeoffUs!, m.peakUs, o.slowJumps) : undefined;
  const timed = (i: number) => ({ inUs: i, outUs: r.durationUs, speed: 1, ...(keys ? { speedKeys: keys } : {}) });
  /** Media in so the landing plays `before` µs after the cut starts (found by halving: the later
   *  the cut starts, the sooner the landing comes, through the ramp too). */
  const inFor = (before: number) => {
    let lo = m.peakUs - 10 * before - S, hi = m.peakUs;
    for (let k = 0; k < 60; k++) {
      const mid = (lo + hi) / 2;
      if (localAt(timed(mid), m.peakUs) > before) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  };
  // The beat to land on: the last one that leaves about a second after landing, or failing that
  // (a jump near the start or end of the file) any beat that keeps the whole cut inside the file.
  const beatsIn = Array.from({ length: Math.max(0, beats - 1) }, (_, k) => b0 + beats - 1 - k);
  const after = (l: number) => beatAt(b0 + beats) - beatAt(l) >= JUMP_AFTER * 0.8;
  const inside = (l: number) => { const i = inFor(beatAt(l) - atUs); return i >= 0 && mediaAt(timed(i), len) <= r.durationUs; };
  const land = beatsIn.find((l) => after(l) && inside(l)) ?? beatsIn.find(inside) ?? beatsIn.find(after) ?? b0 + beats - 1;
  return { ...fit(inFor(beatAt(land) - atUs), keys), landingUs: m.peakUs };
}
