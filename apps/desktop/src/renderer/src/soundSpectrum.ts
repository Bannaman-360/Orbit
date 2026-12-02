// Sound spectrum gauges: each file's sound (a clip's own, or music) read once in the background,
// a block at a time, and kept as columns of band levels every 25 ms. Gauges then read them at any
// time without waiting, so preview, scrubbing and export draw the same.

import { mediaAt, type Overlay, type Timeline } from '@ace/project';
import { clipSound, getMedia, getMusic, type Sound } from './media';
import { BANDS, columnsOf, FFT_N, SPECTRUM_STEP_US, type Columns } from './spectrum';
import { gaugeSource } from './overlayRender';

const kept = new Map<string, Columns>();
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
 * Starts reading a file's spectrum (once), from about `nearUs` (the playhead) on and then the rest;
 * resolves when all of it is known (null: no sound).
 */
export function loadSpectrum(path: string, music: boolean, nearUs = 0): Promise<Columns | null> {
  const key = `${music ? 'm' : 'c'}|${path}`;
  let p = loading.get(key);
  if (!p) {
    p = (async () => {
      const sound = await soundOf(path, music);
      if (!sound) return null;
      const steps = Math.ceil((sound.seconds * 1e6) / SPECTRUM_STEP_US);
      const c: Columns = { data: new Uint8Array(steps * BANDS), steps, known: new Uint8Array(steps) };
      kept.set(key, c);
      const blocked = Number.isFinite(sound.blockS);
      const blocks = blocked ? Math.ceil(sound.seconds / sound.blockS) : 1;
      const near = Math.round(nearUs / SPECTRUM_STEP_US);
      for (const i of fromHere(blocks, blocked ? Math.floor(nearUs / 1e6 / sound.blockS) : 0)) {
        const buf = await (sound.peek ? sound.peek(i) : sound.fetch(i));
        if (!buf) continue;
        const sr = buf.sampleRate, start = blocked ? i * sound.blockS : 0;
        const l = buf.getChannelData(0), r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
        const end = blocked ? Math.min(sound.seconds, start + sound.blockS) : sound.seconds;
        const s0 = Math.ceil((start * 1e6) / SPECTRUM_STEP_US), s1 = Math.min(steps, Math.ceil((end * 1e6) / SPECTRUM_STEP_US));
        const chunks = Math.ceil((s1 - s0) / CHUNK);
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
      return c;
    })().catch(() => null);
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

/** The columns of a source, when (some of) it is read; starts reading it the first time, from `nearUs`. */
export function spectrumColumns(path: string, music: boolean, nearUs = 0): Columns | null {
  const c = kept.get(`${music ? 'm' : 'c'}|${path}`);
  if (!c) void loadSpectrum(path, music, nearUs);
  return c ?? null;
}

/** Reads every source a timeline's spectrum gauges might show (for export). */
export async function prepareSpectrum(tl: Timeline): Promise<void> {
  if (!tl.overlays.some((o) => o.kind === 'spectrum')) return;
  const jobs: Promise<unknown>[] = [];
  for (const c of [...tl.clips, ...tl.connected]) jobs.push(loadSpectrum(c.mediaPath, false));
  for (const a of tl.audio) if (!a.linkedClipId) jobs.push(loadSpectrum(a.path, true));
  await Promise.all(jobs);
}
