// Sound spectrum and sound level gauges: each file's sound (a clip's own, or music) read once, a
// block at a time, and kept as columns of band levels every 25 ms (and, for a clip, its loudness
// every 50 ms). It's worked out ahead: in the background as soon as such a gauge is on the timeline
// (prepareSoundGauges), and kept on disk, so a file is only ever read once. Gauges then look the
// values up at any time without waiting, so preview, scrubbing and export draw the same.

import { mediaAt, type Overlay, type Timeline } from '@ace/project';
import { ace } from './api';
import { clipSound, getMedia, getMusic, type Sound } from './media';
import { BANDS, columnsOf, FFT_N, LEVEL_STEP_US, levelsOf, packSound, SOUND_FILE_VERSION, SPECTRUM_STEP_US, unpackSound, type Columns } from './spectrum';
import { gaugeSource } from './overlayRender';

const kept = new Map<string, Columns>();
/** A clip's loudness (dB every LEVEL_STEP_US, NaN where not read yet), by its path. */
const levels = new Map<string, Float32Array>();
/** Sources read in full. */
const complete = new Set<string>();
const loading = new Map<string, Promise<Columns | null>>();
const listeners = new Set<() => void>();
/** Called when more columns are ready (to redraw a paused preview). */
export const onSpectrum = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

async function soundOf(path: string, music: boolean): Promise<Sound | null> {
  if (music) return (await getMusic(path)).sound;
  return clipSound(await getMedia(path));
}

/** Columns worked out at a time (10 s of sound), so the bars fill in steadily. */
const CHUNK = 400;

let worker: Worker | null | undefined;
let nextId = 0;
const waiting = new Map<number, { done: (d: Uint8Array) => void; failed: () => void }>();

/** Columns s0–s1 of a stretch of sound, worked out in a worker (in the window if there is none). */
async function analyse(left: Float32Array, right: Float32Array | null, rate: number, startS: number, first: number, s0: number, s1: number): Promise<Uint8Array> {
  if (worker === undefined) {
    try {
      worker = new Worker(new URL('./spectrumWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<{ id: number; data: Uint8Array }>) => { waiting.get(e.data.id)?.done(e.data.data); waiting.delete(e.data.id); };
      worker.onerror = () => { worker?.terminate(); worker = null; waiting.forEach((w) => w.failed()); waiting.clear(); };
    } catch { worker = null; }
  }
  if (worker) {
    const w = worker, id = nextId++;
    const got = await new Promise<Uint8Array | null>((done) => {
      waiting.set(id, { done, failed: () => done(null) });
      w.postMessage({ id, left, right, rate, startS, first, s0, s1 }, right ? [left.buffer, right.buffer] : [left.buffer]);
    });
    if (got) return got;
  }
  // (No worker: a little at a time, letting the editor breathe in between.)
  const out = new Uint8Array((s1 - s0) * BANDS);
  for (let a = s0; a < s1; a += 40) {
    out.set(columnsOf(left, right, rate, startS, first, a, Math.min(s1, a + 40)), (a - s0) * BANDS);
    await new Promise((res) => setTimeout(res, 0));
  }
  return out;
}

/** `first`, `first + 1` … to `n - 1`, then `0` … `first - 1`. */
const fromHere = (n: number, first: number) => Array.from({ length: n }, (_, k) => (k + Math.max(0, Math.min(n - 1, first))) % n);

/**
 * A file being read: where its gauge last looked (media µs), whether an export is waiting for all
 * of it, and how to wake the reader when either changes.
 */
interface Job { want: number; urgent: boolean; wake: (() => void) | null }
const jobs = new Map<string, Job>();
let playing = false;
/** For checks: blocks of sound read for spectrums, and how many of them while playing. */
export const spectrumStats = { blocks: 0, whilePlaying: 0 };
/** Within this many seconds of the next block's start, it is read during playback too. */
const AHEAD_S = 4;

/**
 * While playing, only the sound at the playhead is read (playback is decoding it anyway); the rest
 * waits for a pause. Reading a long ride's whole sound while it plays took the editor's time from
 * the picture: frames came late on long rides.
 */
export function pauseSpectrum(p: boolean) {
  if (p === playing) return;
  playing = p;
  if (!p) jobs.forEach((j) => j.wake?.());
}

const keyOf = (path: string, music: boolean) => `${music ? 'm' : 'c'}|${path}`;

/** For checks: whether a file's sound is kept on disk (off: always read it), and how often it was. */
export const soundFiles: { use: boolean; loaded: number; saved: number; missed: number; error?: string } = { use: true, loaded: 0, saved: 0, missed: 0 };
const fileTag = (music: boolean) => `${music ? 'm' : 'c'}${SOUND_FILE_VERSION}`;

async function loadKept(path: string, music: boolean) {
  if (!soundFiles.use) return null;
  try {
    const f = await ace.soundPath(path, fileTag(music));
    if (!f.exists) return null;
    const got = unpackSound(await ace.readAll(f.path));
    if (got) soundFiles.loaded++;
    return got;
  } catch { return null; }
}
async function saveKept(path: string, music: boolean, c: Columns, l: Float32Array | null) {
  if (!soundFiles.use) return;
  try { const f = await ace.soundPath(path, fileTag(music)); await ace.writeFile(f.path, packSound(c, l)); soundFiles.saved++; } catch (e) { soundFiles.error = String(e); /* worked out again next time */ }
}

/**
 * Starts reading a file's spectrum (once), from about `nearUs` (the playhead) on and then the rest;
 * resolves when all of it is known (null: no sound). `urgent` (export) reads it all straight away,
 * even while playing.
 */
export function loadSpectrum(path: string, music: boolean, nearUs = 0, urgent = false): Promise<Columns | null> {
  const key = keyOf(path, music);
  const job = jobs.get(key);
  if (job && urgent && !job.urgent) { job.urgent = true; job.wake?.(); }
  let p = loading.get(key);
  if (!p) {
    const j: Job = { want: nearUs, urgent, wake: null };
    jobs.set(key, j);
    p = (async () => {
      const onDisk = await loadKept(path, music);
      if (onDisk) {
        kept.set(key, onDisk.columns);
        if (!music && onDisk.levels) levels.set(path, onDisk.levels);
        complete.add(key);
        listeners.forEach((f) => f());
        return onDisk.columns;
      }
      const sound = await soundOf(path, music);
      if (!sound) return null;
      const steps = Math.ceil((sound.seconds * 1e6) / SPECTRUM_STEP_US);
      const c: Columns = { data: new Uint8Array(steps * BANDS), steps, known: new Uint8Array(steps) };
      kept.set(key, c);
      const lv = music ? null : new Float32Array(Math.ceil((sound.seconds * 1e6) / LEVEL_STEP_US)).fill(NaN);
      if (lv) levels.set(path, lv);
      let missed = false;
      const blocked = Number.isFinite(sound.blockS);
      const blocks = blocked ? Math.ceil(sound.seconds / sound.blockS) : 1;
      const done = new Uint8Array(blocks);
      for (let left = blocks; left > 0; left--) {
        // The block the gauge is looking at, or the nearest one after it not read yet.
        let i = 0, fetchIt = false;
        for (;;) {
          const here = blocked ? Math.max(0, Math.min(blocks - 1, Math.floor(j.want / 1e6 / sound.blockS))) : 0;
          i = fromHere(blocks, here).find((k) => !done[k])!;
          const soon = i === here || (i === here + 1 && i * sound.blockS - j.want / 1e6 < AHEAD_S);
          if (!playing || j.urgent || soon) { fetchIt = playing && soon; break; }
          await new Promise<void>((res) => { j.wake = res; });
          j.wake = null;
        }
        done[i] = 1;
        spectrumStats.blocks++;
        if (playing) spectrumStats.whilePlaying++;
        // (While playing, the block is kept: playback wants the same one.)
        const buf = await (fetchIt || !sound.peek ? sound.fetch(i) : sound.peek(i));
        if (!buf) { missed = true; continue; }
        const sr = buf.sampleRate, start = blocked ? i * sound.blockS : 0;
        const l = buf.getChannelData(0), r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
        const end = blocked ? Math.min(sound.seconds, start + sound.blockS) : sound.seconds;
        // Loudness first (quick): the level gauge shows straight away.
        if (lv) levelsOf(r ? [l, r] : [l], sr, Math.round((start * 1e6) / LEVEL_STEP_US), Math.ceil((end * 1e6) / LEVEL_STEP_US), lv);
        const s0 = Math.ceil((start * 1e6) / SPECTRUM_STEP_US), s1 = Math.min(steps, Math.ceil((end * 1e6) / SPECTRUM_STEP_US));
        const chunks = Math.ceil((s1 - s0) / CHUNK);
        const near = Math.round(j.want / SPECTRUM_STEP_US);
        for (const k of fromHere(chunks, near >= s0 && near < s1 ? Math.floor((near - s0) / CHUNK) : 0)) {
          const a = s0 + k * CHUNK, b = Math.min(s1, a + CHUNK);
          if (a >= b) continue;
          // The samples these columns' windows cover (copied: they go to the worker).
          const from = Math.max(0, Math.floor(((a * SPECTRUM_STEP_US) / 1e6 - start) * sr - FFT_N / 2 - 1));
          const to = Math.min(l.length, Math.ceil((((b - 1) * SPECTRUM_STEP_US) / 1e6 - start) * sr + FFT_N / 2 + 1));
          const data = await analyse(l.slice(from, to), r?.slice(from, to) ?? null, sr, start, from, a, b);
          c.data.set(data, a * BANDS);
          c.known.fill(1, a, b);
          listeners.forEach((f) => f());
        }
      }
      complete.add(key);
      // (Saved before it counts as read, so reading it again finds it on disk.)
      if (!missed) await saveKept(path, music, c, lv);
      else soundFiles.missed++;
      return c;
    })().catch(() => null).finally(() => { jobs.delete(key); });
    loading.set(key, p);
  }
  return p;
}

/** What a spectrum gauge listens to at timeline time T: a file, whether it's music, and where in it. */
export function spectrumSource(tl: Timeline, T: number, o: Pick<Overlay, 'listen' | 'sourceClipId'>): { path: string; music: boolean; mediaUs: number } | null {
  const music = () => {
    const a = tl.audio.find((x) => !x.linkedClipId && T >= x.startUs && T < x.startUs + (x.outUs - x.inUs) / (x.speed ?? 1));
    return a ? { path: a.path, music: true, mediaUs: mediaAt(a, T - a.startUs) } : null;
  };
  const clip = () => { const g = gaugeSource(tl, T, o); return g ? { path: g.clip.mediaPath, music: false, mediaUs: g.mediaUs } : null; };
  if (o.listen === 'music') return music();
  if (o.listen === 'clip') return clip();
  // Missing: the music while there is some, else the clip's own sound.
  return music() ?? clip();
}

/** Tells a source's reader where its gauge is looking (it reads from there on); starts it the first time. */
export function wantSound(path: string, music: boolean, nearUs: number) {
  const key = keyOf(path, music), job = jobs.get(key);
  if (job) { job.want = nearUs; job.wake?.(); }
  else if (!complete.has(key) && !loading.has(key)) void loadSpectrum(path, music, nearUs);
}

/** The columns of a source, when (some of) it is read; starts reading it the first time, from `nearUs`. */
export function spectrumColumns(path: string, music: boolean, nearUs = 0): Columns | null {
  wantSound(path, music, nearUs);
  return kept.get(keyOf(path, music)) ?? null;
}

/** A clip's loudness values, when (some of) its sound is read. */
export const keptLevels = (path: string): Float32Array | null => levels.get(path) ?? null;
/** The stable level samples, once the whole source has been analyzed. */
export const completeSoundLevels = (path: string) => complete.has(keyOf(path, false)) ? keptLevels(path) : null;
/** For checks: how much of a clip's loudness is known. */
export function levelsInfo(path: string): { values: number; known: number; done: boolean } | null {
  const l = levels.get(path);
  return l ? { values: l.length, known: l.filter((x) => !Number.isNaN(x)).length, done: complete.has(keyOf(path, false)) } : null;
}
/** For checks: forgets what was read of a source (not what's on disk). */
export function forgetSound(path: string, music: boolean) {
  const key = keyOf(path, music);
  kept.delete(key); loading.delete(key); complete.delete(key);
  if (!music) levels.delete(path);
}

/** The sources (file, music or not) a timeline's sound gauges listen to. */
function gaugeSources(tl: Timeline): [string, boolean][] {
  const spectrum = tl.overlays.some((o) => o.kind === 'spectrum'), level = tl.overlays.some((o) => o.kind === 'sound');
  if (!spectrum && !level) return [];
  const out = new Map<string, [string, boolean]>();
  for (const c of [...tl.clips, ...tl.connected]) out.set(keyOf(c.mediaPath, false), [c.mediaPath, false]);
  if (spectrum) for (const a of tl.audio) if (!a.linkedClipId) out.set(keyOf(a.path, true), [a.path, true]);
  return [...out.values()];
}

/**
 * Starts working out, in the background, everything a timeline's sound gauges will show, so it's
 * ready before playback (while playing, only the sound at the playhead is read; the rest waits).
 */
export function prepareSoundGauges(tl: Timeline) {
  for (const [path, music] of gaugeSources(tl)) {
    const key = keyOf(path, music);
    if (!complete.has(key) && !loading.has(key)) void loadSpectrum(path, music, 0);
  }
}

/** Reads every source a timeline's sound gauges might show, straight away (for export). */
export async function prepareSpectrum(tl: Timeline): Promise<void> {
  await Promise.all(gaugeSources(tl).map(([path, music]) => loadSpectrum(path, music, 0, true)));
}
