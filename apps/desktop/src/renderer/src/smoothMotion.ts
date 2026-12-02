// Smooth slow motion's model (RIFE), run in a worker: makes the pictures in between two recorded
// ones. The export asks for them while it draws a slowed-down clip (see exportAi.ts), at its own
// size and only for the frames it shows. The preview shows the clip without them.

import { ensureModel, modelFile } from './aiModels';
import type { EnhanceIn, EnhanceOut, Variant } from './enhanceWorker';

export const RIFE = 'rife-4.25-lite';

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
  loaded = false;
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
/** How the model runs, for checking ('webgpu' on the graphics chip, 'wasm' if not). */
export let enhanceEp = '';
let loaded = false;
const rifeBytes = async () => (await modelFile(RIFE, 'rife_v425lite.onnx')).slice().buffer;
const ready = (r: EnhanceOut) => { if (r.kind === 'ready') enhanceEp = r.ep; };
/** Makes sure the model is downloaded and loaded (a cancel stops waiting at once). */
export async function loadModels(signal?: AbortSignal) {
  if (loaded) return;
  await untilAborted(ensureModel(RIFE), signal);
  ready(await ask({ kind: 'load', id: nextId++, rife: await rifeBytes() }, [], signal));
  loaded = true;
}
/** Where the AI pictures' time went (ms, added up; for checking and tuning). `wait`: from asking
 *  to the answer, all in; prep/run/post: the worker's own parts (see enhanceWorker.ts). */
export const aiCost = { calls: 0, wait: 0, prep: 0, run: 0, post: 0 };
const timed = async (m: EnhanceIn, transfer: Transferable[], signal?: AbortSignal) => {
  const t0 = performance.now();
  const r = await ask(m, transfer, signal);
  aiCost.calls++;
  aiCost.wait += performance.now() - t0;
  if (r.kind === 'frames') { aiCost.prep += r.ms.prep; aiCost.run += r.ms.run; aiCost.post += r.ms.post; }
  return r;
};
export const between = async (a: Uint8ClampedArray, b: Uint8ClampedArray, w: number, h: number, ts: number[], signal?: AbortSignal) => {
  // (The models may have been stopped by a cancel elsewhere: loaded again if so.)
  await loadModels(signal);
  const r = await timed({ kind: 'between', id: nextId++, a, b, w, h, ts }, [], signal);
  return r.kind === 'frames' ? r.frames : [];
};

/** For checking: loads RIFE another way (layout, graph optimisation, CPU, full floats). */
export async function rifeVariant(variant: Variant) {
  await ensureModel(RIFE);
  ready(await ask({ kind: 'load', id: nextId++, rife: await rifeBytes(), variant }));
  loaded = true;
}
