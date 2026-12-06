// Voice cleanup (milestone 8): the AI model DeepFilterNet3 takes wind, engine, road and tyre noise
// out from under talking, like Premiere's Enhance Speech and Resolve's Voice Isolation.
//
// Each file's sound is cleaned once, all of it, in the background (several workers, a 20-second
// stretch each, with a second before it to settle on) and kept in the data folder's `voice/` as
// 48 kHz mono 16-bit samples, so it's never done twice. Playback and export then hear the cleaned
// sound mixed with the sound as recorded by the clip's amount (SoundFx.clean), block by block,
// as the original is decoded: changing the amount is instant.
//
// Wind cleanup (SoundFx.windClean) uses the same cleaned file another way: only what the AI took
// out of the low band, where wind lives, is taken out of each channel (`windFromCleaned`, in a
// worker), so tyres, gravel and the stereo picture stay.

import { useEffect, useState } from 'react';
import { ace } from './api';
import { ensureModel, modelFile } from './aiModels';
import { clipSound, getMedia, mediaNow, type Sound } from './media';
import type { VoiceIn, VoiceOut } from './voiceCleanWorker';
import type { WindIn, WindOut } from './windCleanWorker';
import { aiClean, type SoundFx } from '@ace/project';

export const VOICE_MODEL = 'deepfilternet3';
export const VOICE_RATE = 48000;
/** Stretches sent to a worker (the same as a clip sound block, so one decode serves one stretch). */
const CHUNK_S = 20;
/** Sound before each stretch for the model to settle on. */
const WARM_S = 1;
/** Bump to clean every file again (a new model or a change in how it's done). */
const FILE_VERSION = 1;

export type VoiceState =
  | { state: 'none' }
  | { state: 'working'; fraction: number; stage: 'download' | 'clean' }
  | { state: 'ready'; file: string; samples: number }
  | { state: 'failed'; error: string };

const states = new Map<string, VoiceState>();
const jobs = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let version = 0;
const set = (path: string, s: VoiceState) => { states.set(path, s); version++; listeners.forEach((f) => f()); };

/** Where a file's cleaned sound is or goes. */
const storeOf = (path: string) => ace.voicePath(path, `v${FILE_VERSION}`);

/** A file's voice cleanup as known now (call `checkVoice` to look on disk). */
export const voiceState = (path: string): VoiceState => states.get(path) ?? { state: 'none' };
/** Changes whenever a file's cleanup moves on (for effects that must notice). */
export const voiceVersion = () => version;
export function useVoiceVersion(): number {
  const [, bump] = useState(0);
  useEffect(() => { const f = () => bump((n) => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return version;
}
/** Every file being cleaned now, for the AI progress panel. */
export const voiceJobs = () => [...states].flatMap(([path, s]) => (s.state === 'working' ? [{ path, fraction: s.fraction, stage: s.stage }] : []));

/** Looks on disk for a file's cleaned sound (once), so a cleaned file plays cleaned straight away. */
export async function checkVoice(path: string): Promise<VoiceState> {
  const s = states.get(path);
  if (s && s.state !== 'none') return s;
  const f = await storeOf(path).catch(() => null);
  if (!f?.exists) return voiceState(path);
  const st = await ace.stat(f.path).catch(() => null);
  const m = mediaNow(path) ?? (await getMedia(path).catch(() => null));
  const sound = m && clipSound(m);
  const want = sound ? Math.round(sound.seconds * VOICE_RATE) : -1;
  // (A file cut short, by the app closing while it was written, is done again.)
  if (!st || st.size !== want * 2) return voiceState(path);
  const ready: VoiceState = { state: 'ready', file: f.path, samples: want };
  set(path, ready);
  return ready;
}

// --- Cleaning ------------------------------------------------------------------------------------

interface Slot { worker: Worker; busy: boolean }
let pool: Slot[] | null = null;
let modelBytes: ArrayBuffer | null = null;
let nextId = 1;
const waiting = new Map<number, { done: (pcm: Float32Array) => void; fail: (e: Error) => void; progress: (f: number) => void }>();
/** For checks: time spent in the model, and stretches cleaned. */
export const voiceStats = { ms: 0, chunks: 0, workers: 0 };

async function workers(): Promise<Slot[]> {
  if (pool) return pool;
  const bytes = await modelFile(VOICE_MODEL, 'denoiser_model.onnx');
  modelBytes ??= bytes.slice().buffer as ArrayBuffer;
  const n = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 3)));
  const made = await Promise.all(Array.from({ length: n }, () => new Promise<Slot>((resolve, reject) => {
    const worker = new Worker(new URL('./voiceCleanWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<VoiceOut>) => {
      const m = e.data;
      if (m.kind === 'ready') { resolve({ worker, busy: false }); return; }
      const w = waiting.get(m.kind === 'error' && m.id < 0 ? -1 : m.id);
      if (m.kind === 'error' && m.id < 0) { reject(new Error(m.message)); return; }
      if (!w) return;
      if (m.kind === 'progress') w.progress(m.fraction);
      else if (m.kind === 'done') { waiting.delete(m.id); voiceStats.ms += m.ms; voiceStats.chunks++; w.done(m.pcm); }
      else if (m.kind === 'error') { waiting.delete(m.id); w.fail(new Error(m.message)); }
    };
    worker.onerror = (e) => reject(new Error(e.message || 'The voice cleanup worker stopped'));
    worker.postMessage({ kind: 'load', model: modelBytes!.slice(0) } satisfies VoiceIn);
  })));
  voiceStats.workers = n;
  return (pool = made);
}

/** Runs one stretch on a free worker. */
async function cleanOn(slots: Slot[], pcm: Float32Array, skip: number, progress: (f: number) => void): Promise<Float32Array> {
  let slot = slots.find((s) => !s.busy);
  while (!slot) { await new Promise((r) => setTimeout(r, 20)); slot = slots.find((s) => !s.busy); }
  slot.busy = true;
  const id = nextId++;
  try {
    return await new Promise<Float32Array>((done, fail) => {
      waiting.set(id, { done, fail, progress });
      slot!.worker.postMessage({ kind: 'clean', id, pcm, skip } satisfies VoiceIn, [pcm.buffer]);
    });
  } finally {
    slot.busy = false;
  }
}

/** One block of a sound as 48 kHz mono, without the bit it runs on into the next. */
async function monoBlock(sound: Sound, i: number): Promise<Float32Array> {
  const b = await (sound.peek ? sound.peek(i) : sound.fetch(i));
  if (!b) return new Float32Array(0);
  const sr = b.sampleRate, len = Math.min(b.length, Math.round(sound.blockS * sr));
  const l = b.getChannelData(0), r = b.numberOfChannels > 1 ? b.getChannelData(1) : l;
  const mono = new Float32Array(len);
  for (let k = 0; k < len; k++) mono[k] = 0.5 * (l[k]! + r[k]!);
  return sr === VOICE_RATE ? mono : resample(mono, sr, VOICE_RATE);
}

/** Linear resampling (only for the rare file not recorded at 48 kHz). */
export function resample(x: Float32Array, from: number, to: number): Float32Array {
  const n = Math.round((x.length * to) / from), out = new Float32Array(n), k = from / to;
  for (let i = 0; i < n; i++) {
    const p = i * k, a = Math.floor(p), f = p - a;
    out[i] = (x[a] ?? 0) * (1 - f) + (x[Math.min(x.length - 1, a + 1)] ?? 0) * f;
  }
  return out;
}

/**
 * Cleans a file's sound (once; later calls share the same job). Downloads the model the first
 * time. Resolves when the cleaned sound is on disk.
 */
export function cleanVoice(path: string): Promise<void> {
  const running = jobs.get(path);
  if (running) return running;
  const job = (async () => {
    if ((await checkVoice(path)).state === 'ready') return;
    set(path, { state: 'working', fraction: 0, stage: 'download' });
    await ensureModel(VOICE_MODEL);
    set(path, { state: 'working', fraction: 0, stage: 'clean' });
    const media = mediaNow(path) ?? (await getMedia(path));
    const sound = clipSound(media);
    if (!sound) throw new Error('This clip has no sound to clean up');
    const blockS = sound.blockS === Infinity ? sound.seconds : sound.blockS;
    if (Math.abs(blockS - CHUNK_S) > 1e-6 && sound.blockS !== Infinity) throw new Error('Unexpected sound block length');
    const samples = Math.round(sound.seconds * VOICE_RATE);
    const blocks = Math.max(1, Math.ceil(sound.seconds / blockS - 1e-9));
    const f = await storeOf(path);
    const slots = await workers();
    await ace.createFile(f.path);
    try {
      const share = new Float32Array(blocks);
      const tell = () => set(path, { state: 'working', stage: 'clean', fraction: Math.min(0.99, share.reduce((s, v) => s + v, 0) / blocks) });
      let next = 0;
      const one = async () => {
        for (;;) {
          const i = next++;
          if (i >= blocks) return;
          const body = await monoBlock(sound, i);
          const warm = i > 0 ? (await monoBlock(sound, i - 1)).slice(-WARM_S * VOICE_RATE) : new Float32Array(0);
          const pcm = new Float32Array(warm.length + body.length);
          pcm.set(warm); pcm.set(body, warm.length);
          const out = await cleanOn(slots, pcm, warm.length, (x) => { share[i] = x; tell(); });
          const at = i * CHUNK_S * VOICE_RATE;
          const n = Math.max(0, Math.min(out.length, samples - at));
          const q = new Int16Array(n);
          for (let k = 0; k < n; k++) q[k] = Math.max(-32768, Math.min(32767, Math.round(out[k]! * 32767)));
          await ace.writeAt(f.path, at * 2, new Uint8Array(q.buffer));
          share[i] = 1;
          tell();
        }
      };
      await Promise.all(slots.map(() => one()));
      // (A file a few samples short of its length is filled with silence.)
      const end = Math.min(samples, blocks * CHUNK_S * VOICE_RATE);
      if (end < samples) await ace.writeAt(f.path, end * 2, new Uint8Array((samples - end) * 2));
      await ace.closeFile(f.path);
    } catch (e) {
      await ace.discardFile(f.path).catch(() => {});
      throw e;
    }
    set(path, { state: 'ready', file: f.path, samples });
  })().catch((e) => {
    const msg = String(e instanceof Error ? e.message : e);
    set(path, msg === 'Cancelled' ? { state: 'none' } : { state: 'failed', error: msg });
    throw e;
  }).finally(() => jobs.delete(path));
  jobs.set(path, job);
  return job;
}

/** Cleans every file the timeline's sounds want cleaned (before an export). */
export async function prepareVoice(paths: Iterable<string>): Promise<void> {
  for (const p of new Set(paths)) await cleanVoice(p);
}

// --- Hearing it ----------------------------------------------------------------------------------

const KEEP_BLOCKS = 10;

let windWorker: Worker | null = null;
const windWaiting = new Map<number, { done: (c: Float32Array[]) => void; fail: (e: Error) => void }>();
/** Wind cleanup of one block, in the worker. */
function windOff(channels: Float32Array[], cleaned: Float32Array, sampleRate: number, amount: number): Promise<Float32Array[]> {
  if (!windWorker) {
    windWorker = new Worker(new URL('./windCleanWorker.ts', import.meta.url), { type: 'module' });
    windWorker.onmessage = (e: MessageEvent<WindOut>) => {
      const w = windWaiting.get(e.data.id);
      if (!w) return;
      windWaiting.delete(e.data.id);
      if (e.data.channels) w.done(e.data.channels); else w.fail(new Error(e.data.error ?? 'Wind cleanup stopped'));
    };
  }
  const id = nextId++;
  return new Promise((done, fail) => {
    windWaiting.set(id, { done, fail });
    windWorker!.postMessage({ id, channels, cleaned, sampleRate, amount } satisfies WindIn, [...channels.map((c) => c.buffer), cleaned.buffer]);
  });
}

/** A sound with its cleaned voice mixed in by `mix` (0–1), or (`wind`) its wind taken out, block by block. */
class CleanSound implements Sound {
  readonly seconds: number;
  readonly blockS: number;
  private blocks = new Map<number, AudioBuffer | null>();
  private loading = new Map<number, Promise<AudioBuffer | null>>();
  constructor(private base: Sound, private file: string, private samples: number, private mix: number, private wind = false) {
    this.seconds = base.seconds;
    this.blockS = base.blockS;
  }
  ready(i: number) {
    const b = this.blocks.get(i);
    if (b !== undefined) { this.blocks.delete(i); this.blocks.set(i, b); }
    return b;
  }
  fetch(i: number): Promise<AudioBuffer | null> {
    const b = this.ready(i);
    if (b !== undefined) return Promise.resolve(b);
    let p = this.loading.get(i);
    if (!p) {
      p = this.make(i, false).catch(() => null).then((x) => {
        this.loading.delete(i);
        this.blocks.set(i, x);
        for (const k of this.blocks.keys()) { if (this.blocks.size <= KEEP_BLOCKS) break; this.blocks.delete(k); }
        return x;
      });
      this.loading.set(i, p);
    }
    return p;
  }
  peek(i: number) { return this.blocks.get(i) !== undefined ? Promise.resolve(this.blocks.get(i)!) : this.make(i, true); }
  private async make(i: number, once: boolean): Promise<AudioBuffer | null> {
    const orig = once && this.base.peek ? await this.base.peek(i) : await this.base.fetch(i);
    if (!orig) return null;
    const sr = orig.sampleRate, n = orig.length;
    const start = (this.blockS === Infinity ? 0 : i * this.blockS) * VOICE_RATE;
    const a = Math.max(0, Math.min(this.samples, Math.floor(start))), want = Math.ceil((n * VOICE_RATE) / sr) + 2;
    const b = Math.min(this.samples, a + want);
    const bytes = b > a ? await ace.read(this.file, a * 2, (b - a) * 2) : new Uint8Array(0);
    const q = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
    const voice = (k: number) => {
      // Sample k of the block, at the original rate, in the cleaned sound.
      const p = (k * VOICE_RATE) / sr, j = Math.floor(p), f = p - j;
      return (((q[j] ?? 0) * (1 - f) + (q[j + 1] ?? q[j] ?? 0) * f) / 32767);
    };
    const out = new AudioBuffer({ numberOfChannels: orig.numberOfChannels, length: n, sampleRate: sr });
    const m = this.mix;
    if (this.wind) {
      const cleaned = new Float32Array(n);
      for (let k = 0; k < n; k++) cleaned[k] = voice(k);
      const chans = Array.from({ length: orig.numberOfChannels }, (_, c) => orig.getChannelData(c).slice());
      const res = await windOff(chans, cleaned, sr, m);
      res.forEach((d, c) => out.copyToChannel(new Float32Array(d.buffer as ArrayBuffer, d.byteOffset, d.length), c));
      return out;
    }
    for (let c = 0; c < orig.numberOfChannels; c++) {
      const src = orig.getChannelData(c), dst = new Float32Array(n);
      for (let k = 0; k < n; k++) dst[k] = (1 - m) * src[k]! + m * voice(k);
      out.copyToChannel(dst, c);
    }
    return out;
  }
}

const made = new Map<string, CleanSound>();
/** The sound to play for a clip: cleaned (voice or wind) when it asks for it and the cleaned
 *  sound is ready (starting the cleanup when it isn't yet), else the sound as recorded.
 *  `fx` is the clip's sound settings (or, for checks, a voice cleanup amount). */
export function voicedSound(base: Sound, path: string, fx: SoundFx | number | undefined): { sound: Sound; key: string } {
  const ai = typeof fx === 'number' ? (fx > 0 ? { amount: fx, wind: false } : null) : aiClean(fx);
  if (!ai) return { sound: base, key: path };
  const clean = ai.amount;
  const s = voiceState(path);
  if (s.state !== 'ready') {
    if (s.state === 'none') void checkVoice(path).then((x) => { if (x.state !== 'ready') void cleanVoice(path).catch(() => {}); });
    return { sound: base, key: path };
  }
  const mix = Math.round(clean * 100) / 100;
  const key = `${path}|${ai.wind ? 'wind' : 'voice'}:${mix}`;
  let c = made.get(key);
  if (!c) {
    made.set(key, (c = new CleanSound(base, s.file, s.samples, mix, ai.wind)));
    for (const k of made.keys()) { if (made.size <= 12) break; made.delete(k); }
  }
  return { sound: c, key };
}
