// Runs the voice cleanup model (DeepFilterNet3) away from the screen. It takes 48 kHz mono in
// steps of 10 ms (480 samples) and carries what it has heard in a state vector from step to step;
// its answer comes 30 ms (1440 samples) late, which is taken off here. A stretch comes in with a
// little sound before it to settle on (`skip` samples), which isn't sent back.

import * as ort from 'onnxruntime-web/webgpu';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

ort.env.wasm.wasmPaths = { wasm: wasmUrl };
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error'; // (the runtime's notes arrive on the error stream)

export const VOICE_RATE = 48000;
/** One step of the model. */
export const HOP = 480;
/** How late the model's answer comes (samples). */
export const DELAY = 1440;
const STATES = 45304;

export type VoiceIn =
  | { kind: 'load'; model: ArrayBuffer }
  | { kind: 'clean'; id: number; pcm: Float32Array; skip: number };
export type VoiceOut =
  | { kind: 'ready' }
  | { kind: 'progress'; id: number; fraction: number }
  | { kind: 'done'; id: number; pcm: Float32Array; ms: number }
  | { kind: 'error'; id: number; message: string };

let session: ort.InferenceSession | null = null;
const post = (m: VoiceOut, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

async function clean(pcm: Float32Array, skip: number, onProgress: (f: number) => void): Promise<Float32Array> {
  const s = session!;
  const total = Math.ceil((pcm.length + DELAY) / HOP);
  const out = new Float32Array(total * HOP);
  let states: ort.Tensor = new ort.Tensor('float32', new Float32Array(STATES), [STATES]);
  const lim = new ort.Tensor('float32', new Float32Array([0]), []);
  const frame = new Float32Array(HOP);
  for (let f = 0; f < total; f++) {
    frame.fill(0);
    const a = f * HOP;
    if (a < pcm.length) frame.set(pcm.subarray(a, Math.min(pcm.length, a + HOP)));
    const r = await s.run({ input_frame: new ort.Tensor('float32', frame, [HOP]), states, atten_lim_db: lim });
    out.set(r.enhanced_audio_frame!.data as Float32Array, a);
    states = r.new_states as ort.Tensor;
    if (f % 500 === 0) onProgress(f / total);
  }
  return out.slice(DELAY + skip, DELAY + pcm.length);
}

self.onmessage = async (e: MessageEvent<VoiceIn>) => {
  const m = e.data;
  if (m.kind === 'load') {
    try {
      session ??= await ort.InferenceSession.create(new Uint8Array(m.model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 });
      post({ kind: 'ready' });
    } catch (err) {
      post({ kind: 'error', id: -1, message: String(err) });
    }
    return;
  }
  try {
    const t0 = performance.now();
    const pcm = await clean(m.pcm, m.skip, (fraction) => post({ kind: 'progress', id: m.id, fraction }));
    post({ kind: 'done', id: m.id, pcm, ms: performance.now() - t0 }, [pcm.buffer]);
  } catch (err) {
    post({ kind: 'error', id: m.id, message: String(err) });
  }
};
