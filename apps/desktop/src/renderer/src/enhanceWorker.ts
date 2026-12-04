// Runs the smooth slow motion model away from the screen, on the graphics chip where it can:
// RIFE makes in-between frames.
// Pictures come and go as RGBA bytes.

import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

ort.env.wasm.wasmPaths = { wasm: wasmUrl };
ort.env.wasm.numThreads = 1;
// Only the runtime's real errors: its notes ("some nodes were not assigned to the preferred
// execution providers") arrive on the error stream and filled the problem log on every AI run.
ort.env.logLevel = 'error';
const QUIET = { logSeverityLevel: 3 } as const;

export type EnhanceIn =
  | { kind: 'load'; id: number; rife: ArrayBuffer;
      /** For checking: other ways to run it (replaces the loaded model). */ variant?: Variant }
  | { kind: 'between'; id: number; a: Uint8ClampedArray; b: Uint8ClampedArray; w: number; h: number; ts: number[] };
export type EnhanceOut =
  | { kind: 'ready'; id: number; ep: string }
  | { kind: 'frames'; id: number; frames: Uint8ClampedArray[]; ms: Cost }
  | { kind: 'error'; id: number; message: string };

/** Where a job's time went (ms): getting the pictures ready, the model, turning its answer back. */
export interface Cost { prep: number; run: number; post: number }
let cost: Cost = { prep: 0, run: 0, post: 0 };
const now = () => performance.now();

export interface Variant { layout?: 'NCHW' | 'NHWC'; opt?: 'disabled' | 'basic' | 'extended' | 'all'; ep?: 'webgpu' | 'wasm' }
let rife: ort.InferenceSession | null = null, ep = 'webgpu';
const post = (m: EnhanceOut, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

async function session(bytes: ArrayBuffer, v: Variant = {}): Promise<ort.InferenceSession> {
  if (v.ep === 'wasm') { ep = 'wasm'; return ort.InferenceSession.create(new Uint8Array(bytes), { ...QUIET, executionProviders: ['wasm'] }); }
  try {
    const s = await ort.InferenceSession.create(new Uint8Array(bytes), { // (NCHW: with the default NHWC layout the graphics-chip version of RIFE's warping goes wrong,
    // and in-between frames come out at the wrong moment. NCHW matches the CPU exactly.)
    ...QUIET, executionProviders: [{ name: 'webgpu', preferredLayout: v.layout ?? 'NCHW' }], graphOptimizationLevel: v.opt ?? 'all' });
    ep = 'webgpu';
    return s;
  } catch {
    // No usable graphics chip: slower, but it works.
    ep = 'wasm';
    return ort.InferenceSession.create(new Uint8Array(bytes), { ...QUIET, executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  }
}

/** RGBA bytes → planar RGB 0–1, padded (edge pixels repeated) to pw × ph. */
function planar(rgba: Uint8ClampedArray, w: number, h: number, pw = w, ph = h): Float32Array {
  const out = new Float32Array(3 * pw * ph), plane = pw * ph;
  for (let y = 0; y < ph; y++) {
    const sy = Math.min(h - 1, y);
    for (let x = 0; x < pw; x++) {
      const i = (sy * w + Math.min(w - 1, x)) * 4, o = y * pw + x;
      out[o] = rgba[i]! / 255; out[o + plane] = rgba[i + 1]! / 255; out[o + 2 * plane] = rgba[i + 2]! / 255;
    }
  }
  return out;
}
/** 0–1 → 0–255, rounded. */
const byte = (v: number) => { const x = v * 255 + 0.5; return x <= 0 ? 0 : x >= 255 ? 255 : x | 0; };
/** One RGBA pixel as a 32-bit word (opaque; little-endian, as every Mac and PC is). */
const word = (r: number, g: number, b: number) => (byte(r) | (byte(g) << 8) | (byte(b) << 16) | 0xff000000) >>> 0;

/** Planar RGB 0–1 (pw wide) → RGBA bytes w × h (the top-left part). */
function rgbaOf(p: Float32Array, pw: number, ph: number, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4), o32 = new Uint32Array(out.buffer), plane = pw * ph;
  for (let y = 0; y < h; y++) {
    let i = y * pw, o = y * w;
    for (let x = 0; x < w; x++, i++, o++) o32[o] = word(p[i]!, p[i + plane]!, p[i + 2 * plane]!);
  }
  return out;
}

async function between(a: Uint8ClampedArray, b: Uint8ClampedArray, w: number, h: number, ts: number[]): Promise<Uint8ClampedArray[]> {
  const pw = Math.ceil(w / 64) * 64, ph = Math.ceil(h / 64) * 64;
  let c0 = now();
  const img0 = new ort.Tensor('float32', planar(a, w, h, pw, ph), [1, 3, ph, pw]);
  const img1 = new ort.Tensor('float32', planar(b, w, h, pw, ph), [1, 3, ph, pw]);
  const [n0, n1, nt] = rife!.inputNames;
  const out: Uint8ClampedArray[] = [];
  cost.prep += now() - c0;
  for (const t of ts) {
    c0 = now();
    const r = await rife!.run({ [n0!]: img0, [n1!]: img1, [nt!]: new ort.Tensor('float32', Float32Array.of(t), [1, 1, 1, 1]) });
    const f = Object.values(r)[0]!;
    const c1 = now();
    cost.run += c1 - c0;
    out.push(rgbaOf(f.data as Float32Array, pw, ph, w, h));
    f.dispose();
    cost.post += now() - c1;
  }
  return out;
}

// One job at a time: the models can't run two at once (an export and a copy being made may both ask).
let chain: Promise<void> = Promise.resolve();
self.onmessage = (e: MessageEvent<EnhanceIn>) => { chain = chain.then(() => handle(e.data)); };

async function handle(m: EnhanceIn) {
  cost = { prep: 0, run: 0, post: 0 };
  try {
    if (m.kind === 'load') {
      if (!rife || m.variant) { await rife?.release(); rife = await session(m.rife, m.variant); }
      post({ kind: 'ready', id: m.id, ep });
    } else if (m.kind === 'between') {
      const frames = await between(m.a, m.b, m.w, m.h, m.ts);
      post({ kind: 'frames', id: m.id, frames, ms: cost }, frames.map((f) => f.buffer));
    }
  } catch (err) {
    post({ kind: 'error', id: m.id, message: (err as Error).message ?? String(err) });
  }
}
