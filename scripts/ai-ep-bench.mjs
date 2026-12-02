// Times the picture models with onnxruntime-node's execution providers (CPU, CoreML: Neural Engine / GPU).
// node ep-bench.mjs <models dir>   (the folder with rife-4.25-lite/ and realesr-general-x4v3/)
import * as ort from 'onnxruntime-node';
import path from 'node:path';
const dir = process.argv[2];
const ESR = (f) => path.join(dir, 'realesr-general-x4v3', f), RIF = (f) => path.join(dir, 'rife-4.25-lite', f);
function picture(c, h, w, shift = 0) {
  const a = new Float32Array(c * h * w);
  for (let k = 0; k < c; k++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const xx = x - shift;
    a[k * h * w + y * w + x] = 0.5 + 0.25 * Math.sin(xx / 17 + k) * Math.cos(y / 23) + 0.15 * Math.sin((xx * y) / 900 + k * 2) + 0.1 * (((xx >> 3) + (y >> 3)) % 2);
  }
  return a;
}
const psnr = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = Math.min(1, Math.max(0, a[i])) - Math.min(1, Math.max(0, b[i])); s += d * d; } return s ? 10 * Math.log10(1 / (s / a.length)) : 99; };
const eps = [
  ['cpu', ['cpu']],
  ['coreml MLProgram ALL', [{ name: 'coreml', ModelFormat: 'MLProgram', MLComputeUnits: 'ALL', RequireStaticInputShapes: '1' }]],
  ['coreml MLProgram CPU+ANE', [{ name: 'coreml', ModelFormat: 'MLProgram', MLComputeUnits: 'CPUAndNeuralEngine', RequireStaticInputShapes: '1' }]],
  ['coreml MLProgram CPU+GPU', [{ name: 'coreml', ModelFormat: 'MLProgram', MLComputeUnits: 'CPUAndGPU', RequireStaticInputShapes: '1' }]],
  ['coreml NeuralNetwork ALL', [{ name: 'coreml', ModelFormat: 'NeuralNetwork', MLComputeUnits: 'ALL', RequireStaticInputShapes: '1' }]],
];
async function bench(label, file, dims, feeds, reps) {
  const ref = {};
  for (const [name, ep] of eps) {
    for (const f of file) {
      const t0 = Date.now();
      let s;
      try { s = await ort.InferenceSession.create(f, { executionProviders: ep, graphOptimizationLevel: 'all', freeDimensionOverrides: dims, logSeverityLevel: 3 }); }
      catch (e) { console.log(label, path.basename(f), name, 'LOAD FAILED', String(e).slice(0, 200)); continue; }
      const load = Date.now() - t0;
      try {
        let o = await s.run(feeds); // warm up (CoreML compiles here)
        const warm = Date.now() - t0 - load;
        const t1 = Date.now();
        for (let i = 0; i < reps; i++) o = await s.run(feeds);
        const ms = (Date.now() - t1) / reps;
        const out = Object.values(o)[0].data;
        if (!ref.d) ref.d = out;
        console.log(`${label} ${path.basename(f)} ${name}: ${ms.toFixed(0)} ms per run (load ${load} ms, first run ${warm} ms), PSNR vs cpu fp32 ${psnr(ref.d, out).toFixed(1)} dB`);
      } catch (e) { console.log(label, path.basename(f), name, 'RUN FAILED', String(e).slice(0, 200)); }
      await s.release();
    }
  }
}
const W = 960, H = 540;
await bench('ESRGAN 960x540', [ESR('realesr-general-x4v3.onnx'), ESR('realesr-general-x4v3_fp16.onnx')], { height: H, width: W }, { input: new ort.Tensor('float32', picture(3, H, W), [1, 3, H, W]) }, 3);
const RW = 1920, RH = 1088;
await bench('RIFE 1920x1088', [RIF('rife_v425lite.onnx'), RIF('rife_v425lite_fp16.onnx')], { h: RH, w: RW }, { img0: new ort.Tensor('float32', picture(3, RH, RW), [1, 3, RH, RW]), img1: new ort.Tensor('float32', picture(3, RH, RW, 4), [1, 3, RH, RW]), timestep: new ort.Tensor('float32', Float32Array.of(0.5), [1, 1, 1, 1]) }, 3);
