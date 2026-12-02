// Runs the picture models away from the screen, on the graphics chip where it can:
// RIFE makes in-between frames, Real-ESRGAN makes a picture 4× bigger and sharper.
// Pictures come and go as RGBA bytes.

import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

ort.env.wasm.wasmPaths = { wasm: wasmUrl };
ort.env.wasm.numThreads = 1;

export type EnhanceIn =
  | { kind: 'load'; id: number; rife?: ArrayBuffer; esrgan?: ArrayBuffer;
      /** The same models in half floats: used instead where the graphics chip can (the same pictures, quicker). */
      rife16?: ArrayBuffer; esrgan16?: ArrayBuffer;
      /** For checking: other ways to run it (replaces loaded models). */ variant?: Variant }
  | { kind: 'between'; id: number; a: Uint8ClampedArray; b: Uint8ClampedArray; w: number; h: number; ts: number[] }
  | { kind: 'upscale'; id: number; img: Uint8ClampedArray; w: number; h: number };
export type EnhanceOut =
  | { kind: 'ready'; id: number; ep: string; half: boolean }
  | { kind: 'frames'; id: number; frames: Uint8ClampedArray[]; ms: Cost }
  | { kind: 'image'; id: number; img: Uint8ClampedArray; w: number; h: number; ms: Cost }
  | { kind: 'error'; id: number; message: string };

/** Where a job's time went (ms): getting the pictures ready, the model, turning its answer back. */
export interface Cost { prep: number; run: number; post: number }
let cost: Cost = { prep: 0, run: 0, post: 0 };
const now = () => performance.now();

export interface Variant { layout?: 'NCHW' | 'NHWC'; opt?: 'disabled' | 'basic' | 'extended' | 'all'; ep?: 'webgpu' | 'wasm'; /** false: full floats even where half would do. */ half?: boolean }
let rife: ort.InferenceSession | null = null, esrgan: ort.InferenceSession | null = null, ep = 'webgpu', half = false, esrganHalf = false;

/** Whether the graphics chip can do sums in half floats (WebGPU's shader-f16). */
let halfOk: Promise<boolean> | null = null;
const canHalf = () => (halfOk ??= (async () => {
  try { return !!(await navigator.gpu?.requestAdapter())?.features.has('shader-f16'); } catch { return false; }
})());

/** A model's session: the half-float version where it can run on the graphics chip, else full floats. */
async function pick(full: ArrayBuffer, halfBytes: ArrayBuffer | undefined, v: Variant): Promise<ort.InferenceSession> {
  if (halfBytes && v.half !== false && v.ep !== 'wasm' && (await canHalf())) {
    try {
      const s = await ort.InferenceSession.create(new Uint8Array(halfBytes), { executionProviders: [{ name: 'webgpu', preferredLayout: v.layout ?? 'NCHW' }], graphOptimizationLevel: v.opt ?? 'all' });
      ep = 'webgpu'; half = true;
      return s;
    } catch { /* (falls back to full floats) */ }
  }
  half = false;
  return session(full, v);
}
const post = (m: EnhanceOut, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

async function session(bytes: ArrayBuffer, v: Variant = {}): Promise<ort.InferenceSession> {
  if (v.ep === 'wasm') { ep = 'wasm'; return ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'] }); }
  try {
    const s = await ort.InferenceSession.create(new Uint8Array(bytes), { // (NCHW: with the default NHWC layout the graphics-chip version of RIFE's warping goes wrong,
    // and in-between frames come out at the wrong moment. NCHW matches the CPU exactly.)
    executionProviders: [{ name: 'webgpu', preferredLayout: v.layout ?? 'NCHW' }], graphOptimizationLevel: v.opt ?? 'all' });
    ep = 'webgpu';
    return s;
  } catch {
    // No usable graphics chip: slower, but it works.
    ep = 'wasm';
    return ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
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

/** Big pictures go through in tiles no bigger than this (in pixels; half floats take half the
 *  memory, so twice as many fit), overlapping by PAD so the seams don't show. Fewer, bigger tiles
 *  mean less overlap worked out twice (a 1080p export's picture goes through whole in half floats). */
const TILE_PX = 480 * 480, TILE_PX_HALF = 960 * 544, PAD = 12;
/** Splits a length into n near-equal parts (each tile the same size, so the model is set up once). */
const cuts = (len: number, n: number) => Array.from({ length: n + 1 }, (_, i) => Math.round((len * i) / n));
async function upscale(img: Uint8ClampedArray, w: number, h: number): Promise<{ img: Uint8ClampedArray; w: number; h: number }> {
  const S = 4, W = w * S, H = h * S;
  const out = new Uint8ClampedArray(W * H * 4), o32 = new Uint32Array(out.buffer);
  const name = esrgan!.inputNames[0]!;
  const most = esrganHalf ? TILE_PX_HALF : TILE_PX, side = Math.sqrt(most);
  // As few tiles as fit, keeping them roughly the picture's shape.
  let nx = Math.max(1, Math.ceil(w / side)), ny = Math.max(1, Math.ceil(h / side));
  if (w * h <= most) nx = ny = 1;
  else while (Math.ceil(w / nx) * Math.ceil(h / ny) > most) { if (w / nx >= h / ny) nx++; else ny++; }
  while (nx > 1 && Math.ceil(w / (nx - 1)) * Math.ceil(h / ny) <= most) nx--;
  while (ny > 1 && Math.ceil(w / nx) * Math.ceil(h / (ny - 1)) <= most) ny--;
  const xs = cuts(w, nx), ys = cuts(h, ny);
  for (let j = 0; j < ny; j++) for (let k = 0; k < nx; k++) {
    const tx = xs[k]!, ty = ys[j]!, TW = xs[k + 1]! - tx, TH = ys[j + 1]! - ty;
    // The tile with a margin round it (cut off afterwards, so the seams don't show).
    const x0 = Math.max(0, tx - PAD), y0 = Math.max(0, ty - PAD), x1 = Math.min(w, tx + TW + PAD), y1 = Math.min(h, ty + TH + PAD);
    const tw = x1 - x0, th = y1 - y0, plane = tw * th;
    const c0 = now();
    const t = new Float32Array(3 * plane);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const i = ((y0 + y) * w + x0 + x) * 4, o = y * tw + x;
      t[o] = img[i]! / 255; t[o + plane] = img[i + 1]! / 255; t[o + 2 * plane] = img[i + 2]! / 255;
    }
    const c1 = now();
    const r = await esrgan!.run({ [name]: new ort.Tensor('float32', t, [1, 3, th, tw]) });
    const o = Object.values(r)[0]!, d = o.data as Float32Array, OW = tw * S, OP = OW * th * S;
    const c2 = now();
    cost.prep += c1 - c0; cost.run += c2 - c1;
    const cx0 = (tx - x0) * S, cy0 = (ty - y0) * S, cw = TW * S, ch = TH * S;
    for (let y = 0; y < ch; y++) {
      let i = (cy0 + y) * OW + cx0, q = (ty * S + y) * W + tx * S;
      for (let x = 0; x < cw; x++, i++, q++) o32[q] = word(d[i]!, d[i + OP]!, d[i + 2 * OP]!);
    }
    o.dispose();
    cost.post += now() - c2;
  }
  return { img: out, w: W, h: H };
}

// One job at a time: the models can't run two at once (an export and a copy being made may both ask).
let chain: Promise<void> = Promise.resolve();
self.onmessage = (e: MessageEvent<EnhanceIn>) => { chain = chain.then(() => handle(e.data)); };

async function handle(m: EnhanceIn) {
  cost = { prep: 0, run: 0, post: 0 };
  try {
    if (m.kind === 'load') {
      if (m.rife && (!rife || m.variant)) { await rife?.release(); rife = await pick(m.rife, m.rife16, m.variant ?? {}); }
      // (Real-ESRGAN is right with the default layout, and faster with it.)
      if (m.esrgan && (!esrgan || m.variant)) { await esrgan?.release(); esrgan = await pick(m.esrgan, m.esrgan16, { layout: 'NHWC', ...m.variant }); esrganHalf = half; }
      post({ kind: 'ready', id: m.id, ep, half });
    } else if (m.kind === 'between') {
      const frames = await between(m.a, m.b, m.w, m.h, m.ts);
      post({ kind: 'frames', id: m.id, frames, ms: cost }, frames.map((f) => f.buffer));
    } else if (m.kind === 'upscale') {
      const r = await upscale(m.img, m.w, m.h);
      post({ kind: 'image', id: m.id, ...r, ms: cost }, [r.img.buffer]);
    }
  } catch (err) {
    post({ kind: 'error', id: m.id, message: (err as Error).message ?? String(err) });
  }
}
