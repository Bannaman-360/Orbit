// Makes an auto edit: reads each ride's data, fits the music, plans the cuts (autoEdit.ts in
// @ace/project) and builds the timeline. The app saves it as a new project.

import {
  addClip, applyMusicFit, clipWithoutSmartReframe, emptyTimeline, fitMusic, fittedBeats, framingAspect, newAudioClip, planAutoEdit,
  reframeBefore, withoutSmartReframe, type AutoCut, type AutoEditOptions, type Pace, type RideSignals, type Timeline, type TimelineClip,
} from '@ace/project';
import { baseName } from './api';
import { getMedia, loadMusic, type Media } from './media';
import { analyseBeats, beatsOf } from './musicBeats';
import { smartReframe } from './smartReframe';
import { LEVEL_STEP_US, loadSoundLevels } from './soundLevels';

export interface AutoEditChoice {
  /** The rides, in the order they happened. */
  paths: string[];
  musicPath: string | null;
  /** How long (µs), or as long as the song. */
  length: number | 'song';
  framing: string;
  pace: Pace;
  use: AutoEditOptions['use'];
  slowJumps: boolean;
  /** Turn each clip to follow the riding (smart reframe). */
  follow: boolean;
  /** How wide 360 clips are seen (field of view, degrees); missing = as new clips start. */
  viewFov?: number;
}

export interface AutoEditResult {
  timeline: Timeline;
  name: string;
  /** What it picked, in a rider's words. */
  summary: string;
  cuts: AutoCut[];
}

const S = 1e6;
const STEP = 100_000;
/** How slow a slowed jump plays. */
export const SLOW_JUMP = 0.4;
/** Clip sound under music. */
const UNDER_MUSIC = 0.25;

/** Stretches of riding from GPS speed: faster than walking, short stops joined. */
function ridingFrom(speed: number[]): [number, number][] {
  const out: [number, number][] = [];
  speed.forEach((v, i) => {
    if (!(v > 2)) return;
    const t = i * STEP, last = out[out.length - 1];
    if (last && t - last[1] < 5 * S) last[1] = t;
    else out.push([t, t]);
  });
  return out.map(([a, b]) => [Math.max(0, a - 2 * S), b + 2 * S] as [number, number]).filter(([a, b]) => b - a > 3 * S);
}

/** A ride's data for the planner. */
export async function rideSignals(m: Media, loud: boolean): Promise<RideSignals> {
  const tm = m.telemetry, n = Math.floor(m.durationUs / STEP);
  const speed = tm.hasGps ? Array.from({ length: n }, (_, i) => tm.speedAt(i * STEP)) : undefined;
  const g = tm.hasAccel ? Array.from({ length: n }, (_, i) => tm.gforceAt(i * STEP)) : undefined;
  let level: number[] | undefined;
  if (loud && m.info.audioTracks.length) {
    const l = await loadSoundLevels(m.path, true).catch(() => null);
    if (l) level = Array.from({ length: n }, (_, i) => l.db[Math.floor((i * STEP) / LEVEL_STEP_US)] ?? NaN);
  }
  return {
    key: m.path, durationUs: m.durationUs, stepUs: STEP, speed, g, loud: level,
    jumps: tm.jumps({}), hilights: m.hilights,
    ...(speed && !tm.weakGps ? { riding: ridingFrom(speed) } : {}),
  };
}

async function beatsReady(path: string, signal: AbortSignal) {
  analyseBeats(path);
  const t0 = performance.now();
  while (!beatsOf(path) && performance.now() - t0 < 90_000) {
    if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
    await new Promise((r) => setTimeout(r, 150));
  }
  return beatsOf(path);
}

/**
 * Builds the edit. `clipFor` makes a clip for a file the way the app sets new clips up.
 * `onProgress`: 0–1 and what it's doing.
 */
export async function buildAutoEdit(
  ch: AutoEditChoice,
  clipFor: (path: string) => TimelineClip | null,
  onProgress: (f: number, what: string) => void,
  signal: AbortSignal,
): Promise<AutoEditResult> {
  const stop = () => { if (signal.aborted) throw new DOMException('Stopped', 'AbortError'); };
  onProgress(0, 'Reading the rides');
  const medias: Media[] = [];
  const rides: RideSignals[] = [];
  for (const [i, p] of ch.paths.entries()) {
    const m = await getMedia(p);
    stop();
    medias.push(m);
    rides.push(await rideSignals(m, ch.use.loud));
    onProgress((0.3 * (i + 1)) / ch.paths.length, 'Reading the rides');
  }
  const byPath = new Map(medias.map((m) => [m.path, m]));

  // The music, fitted to the length; its beats are where the cuts go.
  let fitTo = (targetUs: number) => ({ beats: [] as number[], apply: (t: Timeline) => t, targetUs });
  let targetUs = typeof ch.length === 'number' ? ch.length : 60 * S;
  if (ch.musicPath) {
    onProgress(0.3, 'Finding the beat');
    const music = await loadMusic(ch.musicPath);
    const grid = await beatsReady(ch.musicPath, signal);
    if (ch.length === 'song') targetUs = music.durationUs;
    fitTo = (t: number) => {
      const fit = grid ? fitMusic(grid, music.durationUs, t) : fitMusic({ beats: [], downbeats: [], confidence: 0 }, music.durationUs, t);
      return {
        targetUs: t,
        beats: grid ? fittedBeats(fit, grid) : [],
        apply: (tl: Timeline) => {
          const a = newAudioClip(ch.musicPath!, music.durationUs, 0);
          const with1 = { ...tl, audio: [{ ...a, fadeOutUs: 0 }] };
          return fit.pieces.length === 1 && fit.speed === 1 && fit.pieces[0]!.outUs === music.durationUs ? with1 : applyMusicFit(with1, a.id, fit, 4);
        },
      };
    };
  }
  stop();
  onProgress(0.4, 'Picking the best moments');
  const plan = (f: ReturnType<typeof fitTo>) => planAutoEdit(rides, {
    targetUs: f.targetUs, beats: f.beats, pace: ch.pace, use: ch.use, ...(ch.slowJumps ? { slowJumps: SLOW_JUMP } : {}),
  });
  let fit = fitTo(targetUs);
  let cuts = plan(fit);
  if (!cuts.length) throw new Error('There’s nothing to cut in these clips: they may be too short. Pick longer rides, or more of them.');
  // Not enough riding to fill it: make the edit (and the song) as long as what there is.
  const end = cuts[cuts.length - 1]!.atUs + cuts[cuts.length - 1]!.lengthUs;
  if (end < fit.targetUs - S / 2) { fit = fitTo(end); cuts = plan(fit); }

  // The timeline.
  let tl: Timeline = { ...emptyTimeline(), framing: ch.framing };
  const aspect = framingAspect(ch.framing);
  for (const [i, c] of cuts.entries()) {
    stop();
    const base = clipFor(c.key);
    const m = byPath.get(c.key)!;
    if (!base) continue;
    let clip: TimelineClip = {
      ...base, inUs: c.inUs, outUs: c.outUs, ...(c.speedKeys ? { speedKeys: c.speedKeys } : {}),
      fit: 'fill', volume: ch.musicPath ? UNDER_MUSIC : base.volume,
      // One width for every 360 clip, on the clip itself (never per keyframe), so changing it later is one move.
      ...(m.is360 && ch.viewFov ? { look: { ...base.look, fov: ch.viewFov } } : {}),
    };
    if (ch.follow) {
      onProgress(0.45 + (0.5 * i) / cuts.length, 'Following the riding');
      const r = await smartReframe(clipWithoutSmartReframe(clip), m, aspect, () => {}, signal).catch((e) => { if ((e as Error).name === 'AbortError') throw e; return null; });
      if (r && r.how !== 'still') clip = { ...clip, ...withoutSmartReframe(clip), ...r.patch, smartReframed: true, reframeBefore: reframeBefore(clip) };
    }
    tl = addClip(tl, clip);
  }
  tl = fit.apply(tl);
  onProgress(1, 'Done');

  const count = (k: string) => cuts.filter((c) => c.kind === k).length;
  const parts = [
    count('jump') && `${count('jump')} jump${count('jump') === 1 ? '' : 's'}`,
    count('hilight') && `${count('hilight')} HiLight${count('hilight') === 1 ? '' : 's'}`,
    count('speed') && `${count('speed')} fast stretch${count('speed') === 1 ? '' : 'es'}`,
    (count('g') + count('loud')) && `${count('g') + count('loud')} wild moment${count('g') + count('loud') === 1 ? '' : 's'}`,
  ].filter(Boolean);
  const first = baseName(ch.paths[0]!).replace(/\.[^.]+$/, '');
  return {
    timeline: tl,
    name: `${first}${ch.paths.length > 1 ? ` + ${ch.paths.length - 1}` : ''} auto edit`,
    summary: `${cuts.length} cuts${parts.length ? `: ${parts.join(', ')}` : ''}.`,
    cuts,
  };
}
