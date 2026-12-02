// Improved copies of clips (AI): the part of a clip in use, made once with in-between frames
// where it plays slowly (RIFE) and/or bigger and sharper (Real-ESRGAN), kept on this computer.
// The copy has the recording's own timeline (the same media times, more of them where smoothed),
// so the player and the export just read it instead of the original.
// Smooth slow motion is different: the export makes the in-between frames from what it draws
// (see exportAi.ts), and the preview shows the clip without them. Copying a whole 4K or 5.3K clip
// with in-between frames at its recorded size took hours (and held the export at 0% meanwhile),
// where the export only needs the pictures it shows, at its own size. 360 videos get sharper
// pictures that way too; only sharper pictures on regular clips still make a copy.

import { CanvasSource, canEncodeVideo, Mp4OutputFormat, Output, QUALITY_VERY_HIGH, StreamTarget, type StreamTargetChunk } from 'mediabunny';
import { find360Pair, openMedia, TrackDecoder, type VideoTrackInfo } from '@ace/engine';
import { equirectLayout, goproMaxLayout, ReframeRenderer, layoutForSize } from '@ace/media360';
import { enhancedSize, enhanceKey, enhanceOn, framesPerGap, type TimelineClip } from '@ace/project';
import { ace, ipcReader } from './api';
import { ensureModel, modelFile } from './aiModels';
import { copyInput, specialColor } from './color';
import { getMedia, mediaNow, type Media } from './media';
import type { PreviewSource } from './proxy';
import type { EnhanceIn, EnhanceOut, Variant } from './enhanceWorker';
import { sleep } from './sleep';

export const RIFE = 'rife-4.25-lite', ESRGAN = 'realesr-general-x4v3';
const KEYFRAME_S = 0.5;

/** One copy per recording part and improvements (clips can share one). */
export const keyOf = (c: TimelineClip) => `${c.mediaPath}|${enhanceKey(c)}`;
/** Ready copies, by key. */
const opened = new Map<string, PreviewSource>();
/** Build progress (0–1) by key, and why a build failed. */
export const copyProgress = new Map<string, number>();
export const copyErrors = new Map<string, string>();
const listeners = new Set<() => void>();
export const onCopyChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const notify = () => listeners.forEach((f) => f());

/** Whether a clip's AI improvements are made while exporting (not as a copy, not in the preview):
 *  all of a 360 video's, and smooth slow motion on its own on a regular clip. */
export const inExport = (c: TimelineClip, m: { is360: boolean } | null | undefined) => !!m?.is360 || !c.enhance?.upscale;
/** The same, for the clip's recording as loaded now. */
export const exportOnly = (c: TimelineClip) => inExport(c, mediaNow(c.mediaPath));

/** The copy to play for a clip, when it is ready (null: play the original). */
export function aiSource(c: TimelineClip): PreviewSource | null {
  return enhanceOn(c.enhance) && !exportOnly(c) ? opened.get(keyOf(c)) ?? null : null;
}
/** What a clip's copy is doing: ready, being made (with progress), waiting, failed, or none wanted. */
export function copyState(c: TimelineClip): { state: 'none' } | { state: 'ready' } | { state: 'making'; fraction: number } | { state: 'waiting' } | { state: 'failed'; error: string } {
  if (!enhanceOn(c.enhance) || exportOnly(c)) return { state: 'none' };
  const k = keyOf(c);
  if (opened.has(k)) return { state: 'ready' };
  if (copyProgress.has(k)) return { state: 'making', fraction: copyProgress.get(k)! };
  if (copyErrors.has(k)) return { state: 'failed', error: copyErrors.get(k)! };
  return { state: 'waiting' };
}

/** The recorded frames the copy is made from: the clip's part, and one frame either side. */
function sourceTimes(c: TimelineClip, m: Media): number[] {
  const all = m.tracks[0]!.samples.map((s) => s.timestamp).sort((a, b) => a - b);
  let i0 = all.findIndex((t) => t >= c.inUs - 1);
  if (i0 < 0) i0 = all.length - 1;
  let i1 = all.findIndex((t) => t >= c.outUs);
  if (i1 < 0) i1 = all.length - 1;
  return all.slice(Math.max(0, i0 - 1), Math.min(all.length, i1 + 2));
}

async function openCopy(c: TimelineClip, m: Media, file: string): Promise<PreviewSource> {
  const { size } = await ace.stat(file);
  const reader = ipcReader(file, size);
  const info = await openMedia(reader);
  const pair = find360Pair(info);
  const raw = pair ?? info.videoTracks.slice(0, m.layout?.rig ? m.tracks.length : 1);
  if (!raw.length) throw new Error('The copy has no video');
  // Written from 0: back onto the recording's own times.
  const base = sourceTimes(c, m)[0] ?? 0;
  const tracks: VideoTrackInfo[] = raw.map((t) => {
    const shift = base - (t.samples.length ? Math.min(...t.samples.map((s) => s.timestamp)) : 0);
    return { ...t, samples: t.samples.map((s) => ({ ...s, timestamp: s.timestamp + shift })) };
  });
  const t0 = tracks[0]!;
  return { level: 1, reader, tracks, layout: m.layout?.rig ? layoutForSize(m.layout, t0.width, t0.height) : pair ? goproMaxLayout(t0.width, t0.height) : m.layout?.equirect ? equirectLayout(t0.width, t0.height) : null };
}

// --- The models, in a worker ---------------------------------------------------------------------
let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { ok: (m: EnhanceOut) => void; fail: (e: Error) => void }>();
const cancelled = () => new DOMException('Cancelled', 'AbortError');
/** Stops the models at once (a cancel can't wait for a picture that takes seconds): the worker is
 *  ended, and everything it was doing stops. Loaded again when next needed. */
function stopWorker() {
  worker?.terminate();
  worker = null;
  loaded.rife = loaded.esrgan = false;
  for (const w of waiting.values()) w.fail(cancelled());
  waiting.clear();
}
/** Resolves as `p` does, or rejects as soon as `signal` is aborted. */
export function untilAborted<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise<T>((ok, fail) => {
    const stop = () => fail(cancelled());
    signal.addEventListener('abort', stop, { once: true });
    p.then(ok, fail).finally(() => signal.removeEventListener('abort', stop));
  });
}
function ask(m: EnhanceIn, transfer: Transferable[] = [], signal?: AbortSignal): Promise<EnhanceOut> {
  if (signal?.aborted) return Promise.reject(cancelled());
  if (!worker) {
    worker = new Worker(new URL('./enhanceWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<EnhanceOut>) => {
      const w = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (e.data.kind === 'error') w?.fail(new Error(e.data.message)); else w?.ok(e.data);
    };
    worker.onerror = (e) => { for (const w of waiting.values()) w.fail(new Error(e.message || 'The picture tools stopped.')); waiting.clear(); worker = null; };
  }
  const onAbort = () => stopWorker();
  signal?.addEventListener('abort', onAbort, { once: true });
  const done = () => signal?.removeEventListener('abort', onAbort);
  return new Promise((ok, fail) => {
    waiting.set(m.id, { ok: (r) => { done(); ok(r); }, fail: (e) => { done(); fail(e); } });
    worker!.postMessage(m, transfer);
  });
}
/** How the models run, for checking ('webgpu' on the graphics chip, 'wasm' if not), and whether in half floats. */
export let enhanceEp = '';
export let enhanceHalf = false;
const loaded = { rife: false, esrgan: false };
// Real-ESRGAN also comes in half floats, used where the graphics chip can: about a third quicker,
// the same pictures. (RIFE in half floats measured no quicker on an M4, so it stays in full floats.)
const FILES = { rife: ['rife_v425lite.onnx', null], esrgan: ['realesr-general-x4v3.onnx', 'realesr-general-x4v3_fp16.onnx'] } as const;
const bytes = async (id: string, name: string) => (await modelFile(id, name)).slice().buffer;
/** A model's files: full floats, and half floats where there are some. */
const both = async (id: string, which: 'rife' | 'esrgan') => {
  const [full, half] = FILES[which];
  return { full: await bytes(id, full), half: half ? await bytes(id, half).catch(() => undefined) : undefined };
};
const ready = (r: EnhanceOut) => { if (r.kind === 'ready') { enhanceEp = r.ep; enhanceHalf = r.half; } };
/** Makes sure the models are downloaded and loaded (a cancel stops waiting at once). */
export async function loadModels(smooth: boolean, upscale: boolean, signal?: AbortSignal) {
  if (smooth && !loaded.rife) { await untilAborted(ensureModel(RIFE), signal); const b = await both(RIFE, 'rife'); ready(await ask({ kind: 'load', id: nextId++, rife: b.full, rife16: b.half }, [], signal)); loaded.rife = true; }
  if (upscale && !loaded.esrgan) { await untilAborted(ensureModel(ESRGAN), signal); const b = await both(ESRGAN, 'esrgan'); ready(await ask({ kind: 'load', id: nextId++, esrgan: b.full, esrgan16: b.half }, [], signal)); loaded.esrgan = true; }
}
/** For checking: loads both models another way (e.g. `{ half: false }`: full floats only). */
export async function modelsVariant(variant: Variant) {
  await ensureModel(RIFE); await ensureModel(ESRGAN);
  const r = await both(RIFE, 'rife'), e = await both(ESRGAN, 'esrgan');
  ready(await ask({ kind: 'load', id: nextId++, rife: r.full, rife16: r.half, esrgan: e.full, esrgan16: e.half, variant }));
  loaded.rife = loaded.esrgan = true;
}
/** Where the AI pictures' time went (ms, added up; for checking and tuning). `wait`: from asking
 *  to the answer, all in; prep/run/post: the worker's own parts (see enhanceWorker.ts). */
export const aiCost = { calls: 0, wait: 0, prep: 0, run: 0, post: 0 };
const timed = async (m: EnhanceIn, transfer: Transferable[], signal?: AbortSignal) => {
  const t0 = performance.now();
  const r = await ask(m, transfer, signal);
  aiCost.calls++;
  aiCost.wait += performance.now() - t0;
  if (r.kind === 'frames' || r.kind === 'image') { aiCost.prep += r.ms.prep; aiCost.run += r.ms.run; aiCost.post += r.ms.post; }
  return r;
};
export const between = async (a: Uint8ClampedArray, b: Uint8ClampedArray, w: number, h: number, ts: number[], signal?: AbortSignal) => {
  // (The models may have been stopped by a cancel elsewhere: loaded again if so.)
  await loadModels(true, false, signal);
  const r = await timed({ kind: 'between', id: nextId++, a, b, w, h, ts }, [], signal);
  return r.kind === 'frames' ? r.frames : [];
};
export const upscale4 = async (img: Uint8ClampedArray, w: number, h: number, signal?: AbortSignal) => {
  await loadModels(false, true, signal);
  const r = await timed({ kind: 'upscale', id: nextId++, img, w, h }, [img.buffer], signal);
  if (r.kind !== 'image') throw new Error('Upscaling gave nothing back');
  return r;
};

/** For checking: loads RIFE another way (layout, graph optimisation, CPU, full floats). */
export async function rifeVariant(variant: Variant) {
  await ensureModel(RIFE);
  const b = await both(RIFE, 'rife');
  ready(await ask({ kind: 'load', id: nextId++, rife: b.full, rife16: b.half, variant }));
  loaded.rife = true;
}

/** Stats of the last copy made, for checking. */
export const lastBuild = { frames: 0, made: 0, ms: 0, width: 0, height: 0 };

/** Makes the copy of a clip into `file`. `onProgress`: 0–1. */
async function build(c: TimelineClip, m: Media, file: string, onProgress: (f: number) => void, signal: AbortSignal) {
  const e = c.enhance!;
  if (inExport(c, m)) throw new Error('This clip gets its AI improvements while exporting');
  const smooth = !!e.smooth, up = !!e.upscale;
  onProgress(0);
  await loadModels(smooth, up, signal);
  const t0 = performance.now();
  const times = sourceTimes(c, m);
  const gaps = smooth ? framesPerGap(c, times) : times.slice(0, -1).map(() => 1);
  const sw = m.tracks[0]!.width, sh = m.tracks[0]!.height;
  const size = up ? enhancedSize(sw, sh, e) : { w: sw, h: sh, scale: 1 };
  const codec = (await canEncodeVideo('avc', { width: size.w, height: size.h })) ? 'avc' : (await canEncodeVideo('hevc', { width: size.w, height: size.h })) ? 'hevc' : 'vp9';
  const part = `${file}.part`;
  await ace.createFile(part);
  const writable = new WritableStream<StreamTargetChunk>({ write: (chunk) => ace.writeAt(part, chunk.position, chunk.data) });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(writable) });
  // One picture per stream (two for a .360): read at its recorded size, written at the copy's.
  const readers = m.tracks.map(() => new OffscreenCanvas(sw, sh));
  const rctx = readers.map((cv) => cv.getContext('2d', { willReadFrequently: true })!);
  const writers = m.tracks.map(() => new OffscreenCanvas(size.w, size.h));
  const wctx = writers.map((cv) => { const x = cv.getContext('2d')!; x.imageSmoothingQuality = 'high'; return x; });
  const big = up ? new OffscreenCanvas(sw * 4, sh * 4) : null, bctx = big?.getContext('2d') ?? null;
  // Log, HLG and wide-colour files keep their recorded values (as preview copies do).
  const special = specialColor(m.color);
  const renderers = special ? await Promise.all(m.tracks.map(() => ReframeRenderer.create(new OffscreenCanvas(sw, sh)))) : null;
  const sources = writers.map((cv) => new CanvasSource(cv, { codec, bitrate: QUALITY_VERY_HIGH, keyFrameInterval: KEYFRAME_S }));
  for (const s of sources) output.addVideoTrack(s, { frameRate: m.fps * Math.max(...gaps) });
  await output.start();
  const decs = m.tracks.map((t) => new TrackDecoder(m.reader, t));
  decs.forEach((d) => { d.maxAhead = 6; d.seek(times[0]!); });
  const base = times[0]!;
  const total = gaps.reduce((a, b) => a + b, 0) + 1;
  let made = 0;
  /** The recorded picture at a time, as RGBA bytes, per stream. */
  const grab = async (t: number): Promise<Uint8ClampedArray[]> => {
    let frames: (VideoFrame | null)[] = [];
    for (let tries = 0; ; tries++) {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      for (const d of decs) void d.pump();
      frames = decs.map((d) => d.frameAt(t));
      if (frames.every(Boolean)) break;
      if (tries > 3000) throw new Error(`Decoding stalled at ${(t / 1e6).toFixed(2)} s`);
      await Promise.race(decs.map((d) => d.nextFrame(20))); // (waits for the next picture, not a fixed nap)
    }
    return frames.map((f, k) => {
      if (renderers) {
        const r = renderers[k]!;
        r.resetHistory();
        r.pushFrame({ frames: [f!], mode: 'flat', view: { yaw: 0, pitch: 0, roll: 0, fov: 90, fisheye: 0 }, fill: true, input: copyInput(m) });
        r.present({ blendFrames: 1, bypass: true });
        rctx[k]!.drawImage(r.canvas as OffscreenCanvas, 0, 0);
      } else rctx[k]!.drawImage(f!, 0, 0, sw, sh);
      return rctx[k]!.getImageData(0, 0, sw, sh).data;
    });
  };
  /** Writes one picture per stream at media time t, shown for `dur`. */
  const write = async (pics: Uint8ClampedArray[], t: number, dur: number) => {
    for (let k = 0; k < pics.length; k++) {
      if (up) {
        const r = await upscale4(new Uint8ClampedArray(pics[k]!), sw, sh, signal);
        bctx!.putImageData(new ImageData(r.img as Uint8ClampedArray<ArrayBuffer>, r.w, r.h), 0, 0);
        wctx[k]!.drawImage(big!, 0, 0, size.w, size.h);
      } else wctx[k]!.putImageData(new ImageData(pics[k]! as Uint8ClampedArray<ArrayBuffer>, sw, sh), 0, 0);
      signal.throwIfAborted();
      await sources[k]!.add((t - base) / 1e6, dur / 1e6);
    }
    made++;
    onProgress(Math.min(0.999, made / total));
  };
  try {
    let cur = await grab(times[0]!);
    for (let i = 0; i < times.length; i++) {
      const t = times[i]!, next = times[i + 1];
      if (next === undefined) { await write(cur, t, 1e6 / m.fps); break; }
      const n = gaps[i]!, step = (next - t) / n;
      await write(cur, t, step);
      const after = await grab(next);
      if (n > 1) {
        const ts = Array.from({ length: n - 1 }, (_, j) => (j + 1) / n);
        const mids = await Promise.all(cur.map((a, k) => between(a, after[k]!, sw, sh, ts, signal)));
        for (let j = 0; j < n - 1; j++) await write(mids.map((x) => x[j]!), t + step * (j + 1), step);
      }
      cur = after;
    }
    await output.finalize();
    await ace.closeFile(part);
    await ace.aiCopyFinish(file);
    Object.assign(lastBuild, { frames: times.length, made, ms: performance.now() - t0, width: size.w, height: size.h });
  } catch (err) {
    await output.cancel().catch(() => {});
    await ace.closeFile(part).catch(() => {});
    await ace.aiCopyDiscard(file).catch(() => {});
    throw err;
  } finally {
    decs.forEach((d) => d.close());
    renderers?.forEach((r) => r.destroy());
  }
}

const tagOf = (c: TimelineClip, m: Media) => `${enhanceKey(c)}|${m.parts.length > 1 ? `${m.parts.length}|${m.size}` : ''}|${specialColor(m.color) ? 'recorded1' : ''}|v3`;

const stopped = (e: unknown) => (e as Error)?.name === 'AbortError' || (e as Error)?.message === 'Cancelled';
/** Copies being made now, by clip: an export and the background never make the same one at once
 *  (both would write the same file). */
const making = new Map<string, Promise<PreviewSource>>();

/** The copy of a clip, made first if needed (the export waits for it). */
export async function copyFor(c: TimelineClip, onProgress: (f: number) => void = () => {}, signal: AbortSignal = new AbortController().signal): Promise<PreviewSource> {
  const k = keyOf(c);
  for (;;) {
    const have = opened.get(k);
    if (have) return have;
    const other = making.get(k);
    if (!other) break;
    // Already being made: wait for that one (its progress is shown here too).
    signal.throwIfAborted();
    const tick = setInterval(() => onProgress(copyProgress.get(k) ?? 0), 250);
    try {
      return await new Promise<PreviewSource>((res, rej) => {
        const stop = () => rej(new DOMException('Cancelled', 'AbortError'));
        signal.addEventListener('abort', stop, { once: true });
        other.then(res, rej).finally(() => signal.removeEventListener('abort', stop));
      });
    } catch (e) {
      // Whoever was making it stopped (not this caller): make it here instead.
      if (signal.aborted || !stopped(e)) throw e;
    } finally {
      clearInterval(tick);
    }
  }
  const job: Promise<PreviewSource> = makeCopy(c, k, onProgress, signal).finally(() => { if (making.get(k) === job) making.delete(k); });
  making.set(k, job);
  return job;
}

async function makeCopy(c: TimelineClip, k: string, onProgress: (f: number) => void, signal: AbortSignal): Promise<PreviewSource> {
  const m = await getMedia(c.mediaPath);
  const { path: file, exists } = await ace.aiCopyPath(m.path, tagOf(c, m));
  if (!exists) {
    copyProgress.set(k, 0);
    notify();
    try {
      await build(c, m, file, (f) => { copyProgress.set(k, f); onProgress(f); notify(); }, signal);
      copyErrors.delete(k);
    } catch (e) {
      if (!stopped(e)) copyErrors.set(k, (e as Error).message);
      throw e;
    } finally {
      copyProgress.delete(k);
      notify();
    }
  }
  const src = await openCopy(c, m, file);
  opened.set(k, src);
  notify();
  return src;
}

// --- Background: one copy at a time, for the clips that want one ---------------------------------
const queue: TimelineClip[] = [];
let running: { key: string; abort: AbortController } | null = null;
async function runQueue() {
  if (running) return;
  for (;;) {
    const c = queue.shift();
    if (!c) break;
    const k = keyOf(c);
    if (opened.has(k) || copyErrors.has(k)) continue;
    if (inExport(c, await getMedia(c.mediaPath).catch(() => null))) continue;
    const r = (running = { key: k, abort: new AbortController() });
    try { await copyFor(c, () => {}, r.abort.signal); } catch (e) {
      // (Stopped by a cancel elsewhere, which stops the models: tried again.)
      if (stopped(e) && !r.abort.signal.aborted) queue.push(c);
    }
    running = null;
  }
}

/** Makes sure the copies these clips want exist or are being made; stops ones no longer wanted. */
export function ensureCopies(clips: TimelineClip[]) {
  const want = clips.filter((c) => enhanceOn(c.enhance) && !exportOnly(c));
  const keys = new Set(want.map(keyOf));
  if (running && !keys.has(running.key)) running.abort.abort();
  queue.length = 0;
  // (A copy just stopped, for clips no longer wanted or deleted copies, doesn't count as being made.)
  for (const c of want) if (!opened.has(keyOf(c)) && !(running?.key === keyOf(c) && !running.abort.signal.aborted)) queue.push(c);
  void runQueue();
}
/** Tries a failed copy again. */
export function retryCopy(c: TimelineClip) { copyErrors.delete(keyOf(c)); notify(); ensureCopies([c]); }
/** Waits for the background copies (self-test). */
export async function copiesIdle() { while (running || queue.length) await sleep(100); }
/** After the copies were deleted. */
export function forgetCopies() { opened.clear(); copyErrors.clear(); running?.abort.abort(); queue.length = 0; notify(); }
