// Music fit to length: re-cuts a song at its bar lines so it lasts exactly as long as the edit,
// the way Premiere's Remix does. The start and the real ending are kept; whole bars in the middle
// are left out (or played again, to make it longer). Joins go where the bars on either side sound
// alike and where a 4-bar phrase starts, so they don't show. What's left over (a fraction of a bar)
// is taken up by playing every piece a little faster or slower, at most 3 %, with the pitch kept.
// A song without a clear beat just fades out at the right time (or plays again from the start).
//
import { newId } from './id';
import { playLength } from './speed';
import type { AudioClip, Timeline } from './timeline';

// The result is a list of pieces of the same file, written as ordinary music clips that overlap by
// a short crossfade, all at one speed.

/** What the beat finder gives (see @ace/engine beats.ts): seconds from the start of the file. */
export interface FitGrid {
  beats: number[];
  /** Indexes into `beats` that start a bar. */
  downbeats: number[];
  confidence: number;
  /** How each bar sounds (one entry per downbeat), to find bars that sound alike. */
  bars?: number[][];
}

/** A piece of the song (file time) and where it starts after the music's own start (timeline µs). */
export interface FitPiece { inUs: number; outUs: number; atUs: number; fadeInUs: number; fadeOutUs: number }

export interface MusicFit {
  pieces: FitPiece[];
  /** Speed every piece plays at (1 = as recorded); pitch is kept. */
  speed: number;
  /** How long it lasts (µs): the target. */
  lengthUs: number;
  /** 'bars': cut at bar lines. 'fade': no clear beat, or too short to keep start and end: fades out. */
  mode: 'bars' | 'fade';
}

export interface FitOptions {
  /** Shortest piece between two joins, in bars (more: fewer joins; fewer: smaller steps). Default 4. */
  pieceBars?: number;
  /** Largest change of speed used to land exactly. Default 0.03. */
  maxStretch?: number;
  /** Crossfade at each join (µs). Default 40 ms. */
  crossfadeUs?: number;
  /** Fade at the end when the song is cut short (µs). Default 2 s. */
  endFadeUs?: number;
}

const S = 1e6;
/** Below this the beat grid is a guess: fade instead of cutting at "bars". */
export const FIT_MIN_CONFIDENCE = 0.2;

interface Bars { pre: number; start: number[]; end: number[]; tail: number }

/** Bars of a song (seconds): the bit before the first downbeat, each bar, and the bit after the last. */
export function songBars(grid: FitGrid, durationS: number): Bars | null {
  const st = grid.downbeats.map((k) => grid.beats[k]!).filter((t) => t >= 0 && t < durationS);
  if (st.length < 3) return null;
  const typical = median(st.slice(1).map((t, i) => t - st[i]!));
  const end = st.map((t, i) => st[i + 1] ?? Math.min(durationS, t + typical));
  return { pre: st[0]!, start: st, end, tail: Math.max(0, durationS - end[end.length - 1]!) };
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}

/** How unalike each pair of bars sounds, scaled so a typical pair of neighbours is about 1. */
function barDistance(bars: number[][] | undefined, m: number): (a: number, b: number) => number {
  if (!bars || bars.length < m) return () => 0;
  const d = (a: number, b: number) => {
    const x = bars[a]!, y = bars[b]!;
    let s = 0;
    for (let k = 0; k < x.length; k++) s += (x[k]! - (y[k] ?? 0)) ** 2;
    return Math.sqrt(s);
  };
  const scale = median(Array.from({ length: m - 1 }, (_, i) => d(i, i + 1))) || 1;
  return (a, b) => d(a, b) / scale;
}

/**
 * Re-cuts a song (its beat grid and length) to last `targetUs`.
 * Each piece plays at `speed`, so a piece fills (outUs - inUs) / speed of the timeline.
 */
export function fitMusic(grid: FitGrid, durationUs: number, targetUs: number, o: FitOptions = {}): MusicFit {
  const R = Math.max(1, Math.round(o.pieceBars ?? 4));
  const maxStretch = o.maxStretch ?? 0.03;
  const xf = o.crossfadeUs ?? 40_000;
  const durationS = durationUs / S, target = targetUs / S;
  const bars = grid.confidence >= FIT_MIN_CONFIDENCE ? songBars(grid, durationS) : null;
  if (bars && Math.abs(target / durationS - 1) <= maxStretch) {
    // Close enough already: the whole song, a touch faster or slower.
    return { pieces: [{ inUs: 0, outUs: durationUs, atUs: 0, fadeInUs: 0, fadeOutUs: 0 }], speed: durationS / target, lengthUs: targetUs, mode: 'bars' };
  }
  const path = bars ? bestPath(bars, barDistance(grid.bars, bars.start.length), target, R, maxStretch) : null;
  if (!bars || !path) return fadeFit(durationUs, targetUs, o.endFadeUs ?? 2 * S, xf);

  // Runs of bars that follow on in the song become pieces.
  const m = bars.start.length;
  const runs: [number, number][] = [];
  for (const b of path) {
    const r = runs[runs.length - 1];
    if (r && b === r[1] + 1) r[1] = b;
    else runs.push([b, b]);
  }
  let total = 0;
  const raw = runs.map(([a, b]) => {
    const inS = a === 0 ? 0 : bars.start[a]!, outS = b === m - 1 ? durationS : bars.end[b]!;
    const p = { inS, outS, at: total };
    total += outS - inS;
    return p;
  });
  const speed = total / target;
  const pieces = raw.map((p, i): FitPiece => {
    const first = i === 0, last = i === raw.length - 1;
    // The piece coming in starts a crossfade early, so its downbeat lands right on the join.
    const lead = first ? 0 : Math.min(xf, Math.round(p.inS * S));
    return {
      inUs: Math.round(p.inS * S) - lead,
      outUs: Math.round(p.outS * S),
      atUs: Math.round((p.at * S) / speed) - Math.round(lead / speed),
      fadeInUs: first ? 0 : Math.round(lead / speed),
      fadeOutUs: last ? 0 : Math.round(xf / speed),
    };
  });
  return { pieces, speed, lengthUs: targetUs, mode: 'bars' };
}

/**
 * The order to play bars in: starts with bar 0, ends with the last bar, at least R bars between
 * joins (so the intro and ending are kept whole), as close to the target length as the stretch
 * allows, with the joins that show least. Returns bar indexes, or null when nothing fits.
 */
function bestPath(bars: Bars, dist: (a: number, b: number) => number, target: number, R: number, maxStretch: number): number[] | null {
  const m = bars.start.length;
  const len = bars.start.map((t, i) => bars.end[i]! - t);
  const fixed = bars.pre + bars.tail;
  const mean = len.reduce((s, v) => s + v, 0) / m;
  const want = (target - fixed) / mean;
  if (want < 2 * R - 0.5 || m < 2 * R) return null;
  // Cost of jumping from the end of bar i to the start of bar j (anything but the next bar).
  const JUMP = 1, OFF_PHRASE = 0.6;
  const jump = (i: number, j: number) =>
    JUMP + dist(Math.min(i + 1, m - 1), j) + 0.5 * dist(i, Math.max(0, j - 1)) + ((j - (i + 1)) % 4 !== 0 ? OFF_PHRASE : 0);
  let best: { path: number[]; score: number } | null = null;
  for (const N of [Math.round(want) - 1, Math.round(want), Math.round(want) + 1]) {
    if (N < 2 * R) continue;
    const r = pathOfLength(m, N, R, jump);
    if (!r) continue;
    const length = fixed + r.path.reduce((s, b) => s + len[b]!, 0);
    const stretch = Math.abs(length / target - 1);
    if (stretch > maxStretch) continue;
    // A stretch of 1 % costs about as much as one more join.
    const score = r.cost + stretch * 100;
    if (!best || score < best.score) best = { path: r.path, score };
  }
  return best?.path ?? null;
}

/** Cheapest path of exactly N bars from bar 0 to bar m-1, with runs of at least R bars between jumps. */
function pathOfLength(m: number, N: number, R: number, jump: (i: number, j: number) => number): { path: number[]; cost: number } | null {
  // State: after k bars, sitting on bar i, having played r bars in a row (capped at R).
  const idx = (k: number, i: number, r: number) => (k * m + i) * (R + 1) + r;
  const cost = new Float64Array(N * m * (R + 1)).fill(Infinity);
  const from = new Int32Array(N * m * (R + 1)).fill(-1);
  cost[idx(0, 0, 1)] = 0;
  for (let k = 0; k < N - 1; k++) {
    for (let i = 0; i < m; i++) {
      for (let r = 1; r <= R; r++) {
        const c = cost[idx(k, i, r)]!;
        if (c === Infinity) continue;
        // Play on into the next bar.
        if (i + 1 < m) {
          const t = idx(k + 1, i + 1, Math.min(R, r + 1));
          if (c < cost[t]!) { cost[t] = c; from[t] = idx(k, i, r); }
        }
        // Jump, once the piece is long enough.
        if (r === R) {
          for (let j = 1; j < m; j++) {
            if (j === i + 1) continue;
            const t = idx(k + 1, j, 1), cj = c + jump(i, j);
            if (cj < cost[t]!) { cost[t] = cj; from[t] = idx(k, i, r); }
          }
        }
      }
    }
  }
  const end = idx(N - 1, m - 1, R);
  if (cost[end] === Infinity) return null;
  const path: number[] = [];
  for (let s = end; s >= 0; s = from[s]!) path.push(Math.floor(s / (R + 1)) % m);
  path.reverse();
  return { path, cost: cost[end]! };
}

/** No clear bars: play from the start and fade out, or play the song again (crossfaded) until it's long enough. */
function fadeFit(durationUs: number, targetUs: number, endFadeUs: number, xf: number): MusicFit {
  const loopXf = Math.round(Math.min(S, durationUs / 4, Math.max(xf, 250_000)));
  const pieces: FitPiece[] = [];
  for (let at = 0; ; at += durationUs - loopXf) {
    const len = Math.min(durationUs, targetUs - at);
    const cut = len < durationUs;
    pieces.push({ inUs: 0, outUs: len, atUs: at, fadeInUs: at ? loopXf : 0, fadeOutUs: cut ? Math.min(endFadeUs, Math.round(len / 2)) : loopXf });
    if (at + len >= targetUs) break;
  }
  const last = pieces[pieces.length - 1]!;
  if (last.outUs === durationUs) last.fadeOutUs = 0;
  return { pieces, speed: 1, lengthUs: targetUs, mode: 'fade' };
}

/** Where the song's beats fall after fitting (µs after the music's start), in order, each once. */
export function fittedBeats(fit: MusicFit, grid: FitGrid): number[] {
  const out: number[] = [];
  for (const p of fit.pieces) {
    const from = p.inUs + p.fadeInUs * fit.speed, to = p.outUs - p.fadeOutUs * fit.speed + 1;
    for (const b of grid.beats) {
      const t = b * S;
      if (t < from - 1 || t >= to) continue;
      const at = Math.round(p.atUs + (t - p.inUs) / fit.speed);
      if (at > (out[out.length - 1] ?? -Infinity) + 50_000 && at <= fit.lengthUs) out.push(at);
    }
  }
  return out;
}

/** The music clips that make up one fitted song (or just the clip itself). */
export const fitGroupOf = (tl: Timeline, a: AudioClip): AudioClip[] =>
  a.fit ? tl.audio.filter((x) => x.fit?.group === a.fit!.group) : [a];

/** Puts a music clip (or a fitted song) back as it was before fitting. */
export function unfitMusic(tl: Timeline, id: string): Timeline {
  const a = tl.audio.find((x) => x.id === id);
  if (!a?.fit) return tl;
  const group = fitGroupOf(tl, a), first = group.reduce((p, x) => (x.startUs < p.startUs ? x : p));
  const { fit: _fit, ...rest } = first;
  const fit = a.fit;
  const back: AudioClip = { ...rest, ...fit.from, startUs: first.startUs };
  if (fit.from.speed === undefined) delete back.speed;
  if (fit.from.keepPitch === undefined) delete back.keepPitch;
  const ids = new Set(group.map((x) => x.id));
  const at = tl.audio.findIndex((x) => ids.has(x.id));
  const audio = tl.audio.filter((x) => !ids.has(x.id));
  audio.splice(at, 0, back);
  return { ...tl, audio };
}

/**
 * Replaces a music clip (or an earlier fit of it) with the pieces of `fit`, starting where it starts.
 * Volume, sound tools and the song stay the same on every piece.
 */
export function applyMusicFit(tl: Timeline, id: string, fit: MusicFit, pieceBars: number): Timeline {
  const a = tl.audio.find((x) => x.id === id);
  if (!a) return tl;
  // (Unfitting keeps the id of the song's first piece.)
  const baseId = fitGroupOf(tl, a).reduce((p, x) => (x.startUs < p.startUs ? x : p)).id;
  const t0 = unfitMusic(tl, id);
  const base = t0.audio.find((x) => x.id === baseId)!;
  const from = { inUs: base.inUs, outUs: base.outUs, fadeInUs: base.fadeInUs, fadeOutUs: base.fadeOutUs, ...(base.speed !== undefined ? { speed: base.speed } : {}), ...(base.keepPitch !== undefined ? { keepPitch: base.keepPitch } : {}) };
  const group = newId('f');
  const pieces = fit.pieces.map((p, i): AudioClip => ({
    ...base,
    id: i === 0 ? base.id : newId('a'),
    startUs: base.startUs + p.atUs,
    inUs: p.inUs,
    outUs: p.outUs,
    fadeInUs: p.fadeInUs,
    fadeOutUs: p.fadeOutUs,
    speed: fit.speed,
    keepPitch: true,
    speedKeys: undefined,
    fit: { group, targetUs: fit.lengthUs, pieceBars, from },
  }));
  for (const p of pieces) if (!p.speedKeys) delete p.speedKeys;
  const at = t0.audio.indexOf(base);
  const audio = [...t0.audio];
  audio.splice(at, 1, ...pieces);
  return { ...t0, audio };
}

/** Moves a fitted song as one: every piece by the same amount. */
export function moveFitGroup(tl: Timeline, id: string, startUs: number): Timeline {
  const a = tl.audio.find((x) => x.id === id);
  if (!a?.fit) return tl;
  const first = Math.min(...fitGroupOf(tl, a).map((x) => x.startUs));
  const d = Math.max(startUs - a.startUs, -first);
  return { ...tl, audio: tl.audio.map((x) => (x.fit?.group === a.fit!.group ? { ...x, startUs: x.startUs + d } : x)) };
}

/** Removes a fitted song (every piece). */
export const removeFitGroup = (tl: Timeline, id: string): Timeline => {
  const a = tl.audio.find((x) => x.id === id);
  const ids = new Set((a ? fitGroupOf(tl, a) : []).map((x) => x.id));
  return { ...tl, audio: tl.audio.filter((x) => !ids.has(x.id)) };
};

/** End of a fitted song on the timeline (µs). */
export const fitEndUs = (tl: Timeline, a: AudioClip): number => Math.max(...fitGroupOf(tl, a).map((x) => x.startUs + playLength(x)));

/**
 * Changes a music clip. On a fitted song the fade in goes on its first piece, the fade out on its
 * last, and everything else (volume, sound tools) on every piece, so the song stays one thing.
 */
export function patchMusic(tl: Timeline, id: string, patch: Partial<AudioClip>): Timeline {
  const a = tl.audio.find((x) => x.id === id);
  if (!a) return tl;
  if (!a.fit) return { ...tl, audio: tl.audio.map((x) => (x.id === id ? { ...x, ...patch } : x)) };
  const group = fitGroupOf(tl, a);
  const first = group.reduce((p, x) => (x.startUs < p.startUs ? x : p)), last = group.reduce((p, x) => (x.startUs > p.startUs ? x : p));
  const { fadeInUs, fadeOutUs, ...rest } = patch;
  return {
    ...tl,
    audio: tl.audio.map((x) => {
      if (x.fit?.group !== a.fit!.group) return x;
      return { ...x, ...rest, ...(fadeInUs !== undefined && x === first ? { fadeInUs } : {}), ...(fadeOutUs !== undefined && x === last ? { fadeOutUs } : {}) };
    }),
  };
}
