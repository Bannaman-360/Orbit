// How fast the AI tools export (smooth slow motion, sharper pictures), and where the time goes.
// Not a pass/fail check of the pictures' content (the `ai` mode does that): it times exports of a
// real 360 ride and of a regular clip, and checks the models' pictures still match the ones kept
// from an earlier run (selftest-out/aispeed-ref-*.png, written the first time), so a faster way
// of running them can be seen not to change what they make.

import { addClip, emptyTimeline, newClip, type TimelineClip } from '@ace/project';
import { ace } from './api';
import { aiCost, between, copyFor, enhanceEp, enhanceHalf, forgetCopies, lastBuild, loadModels, modelsVariant, upscale4 } from './aiCopy';
import { exportAiStats, exportTimeline } from './exporter';
import { getMedia } from './media';
import { framesOf, subjectClip, type Pic } from './selftestAi';

const S = 1e6;
const r1 = (v: number) => +v.toFixed(1);

function resetCost() { Object.assign(aiCost, { calls: 0, wait: 0, prep: 0, run: 0, post: 0 }); }
/** Where an export's time went, ms per output frame. */
function breakdown(frames: number) {
  const n = Math.max(1, frames), e = exportAiStats;
  return {
    total: r1(e.ms / n), ai: r1(e.aiMs / n), model: r1(aiCost.run / n), workerPrep: r1(aiCost.prep / n), workerPost: r1(aiCost.post / n),
    toAndFro: r1((aiCost.wait - aiCost.run - aiCost.prep - aiCost.post) / n), readBack: r1(e.readMs / n), putBack: r1(e.putMs / n),
    decode: r1(e.decodeMs / n), compose: r1(e.composeMs / n), encode: r1(e.takeMs / n), calls: aiCost.calls,
  };
}

async function png(path: string, p: { w: number; h: number; d: Uint8ClampedArray }) {
  const cv = new OffscreenCanvas(p.w, p.h);
  cv.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(p.d), p.w, p.h), 0, 0);
  const blob = await cv.convertToBlob({ type: 'image/png' });
  await ace.writeFile(path, new Uint8Array(await blob.arrayBuffer()));
}
async function readPng(path: string): Promise<Pic | null> {
  try {
    const bmp = await createImageBitmap(new Blob([(await ace.readAll(path)) as Uint8Array<ArrayBuffer>]));
    const x = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true })!;
    x.drawImage(bmp, 0, 0);
    return { w: bmp.width, h: bmp.height, d: x.getImageData(0, 0, bmp.width, bmp.height).data };
  } catch { return null; }
}
/** PSNR (dB) of b against a, over RGB. */
function psnr(a: Pic, b: Pic): number {
  let se = 0, n = 0;
  for (let i = 0; i < a.d.length; i += 4) for (let c = 0; c < 3; c++) { const d = a.d[i + c]! - b.d[i + c]!; se += d * d; n++; }
  return se === 0 ? 99 : 10 * Math.log10((255 * 255) / (se / n));
}
/** Compares a model's picture with the one kept from the first run (written then). */
async function sameAsBefore(name: string, refName: string, p: Pic, out: Record<string, unknown>, ok: (k: string, c: boolean, d?: unknown) => void) {
  await png(await ace.selftestOut(`aispeed-new-${name}.png`), p);
  const refPath = await ace.selftestOut(`aispeed-ref-${refName}.png`);
  const ref = await readPng(refPath);
  if (!ref) { await png(refPath, p); out[`${name}: reference`] = 'written now'; return; }
  const db = psnr(ref, p);
  out[`${name}: PSNR against the reference (dB)`] = r1(db);
  ok(`${name}: the same picture as before (PSNR ≥ 40 dB)`, ref.w === p.w && ref.h === p.h && db >= 40, [ref.w, ref.h, p.w, p.h, r1(db)]);
}

export async function aiSpeedCheck() {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (k: string, c: boolean, d?: unknown) => { out[k] = c ? `ok${d !== undefined ? ' ' + JSON.stringify(d) : ''}` : `FAIL ${JSON.stringify(d)}`; if (!c) fails.push(k); };
  const all = await ace.listFixtures();
  const ride = all.find((f) => f.endsWith('max2/GS010004.360'));

  const tl0 = performance.now();
  await loadModels(true, true);
  out['models loaded (ms)'] = Math.round(performance.now() - tl0);
  out['models run on'] = enhanceEp;

  // --- The models alone, on fixed pictures: full floats, then as exports run them (half floats
  // where the graphics chip can), each against the pictures kept from the first run -------------
  {
    const path = await subjectClip();
    const fr = await framesOf(path, 1280, 720, 3 * S, 3.1 * S);
    const a = fr[0]!.pic, b = fr[1]!.pic;
    const small = (await framesOf(path, 640, 360, 3 * S, 3.04 * S))[0]!.pic;
    for (const how of ['full', 'export'] as const) {
      await modelsVariant(how === 'full' ? { half: false } : {});
      const tag = how === 'full' ? 'full floats' : enhanceHalf ? 'half floats' : 'full floats (no half floats here)';
      await between(new Uint8ClampedArray(a.d), new Uint8ClampedArray(b.d), 1280, 720, [0.5]); // (warm up)
      resetCost();
      let t = performance.now();
      const [mid] = await between(new Uint8ClampedArray(a.d), new Uint8ClampedArray(b.d), 1280, 720, [0.5]);
      out[`RIFE 720p, one picture, ${tag} (ms)`] = { all: Math.round(performance.now() - t), model: Math.round(aiCost.run), prep: Math.round(aiCost.prep), post: Math.round(aiCost.post) };
      await sameAsBefore(`rife720-${how}`, 'rife720', { w: 1280, h: 720, d: mid! }, out, ok);
      await upscale4(new Uint8ClampedArray(small.d), 640, 360); // (warm up)
      resetCost();
      t = performance.now();
      const up = await upscale4(new Uint8ClampedArray(small.d), 640, 360);
      out[`Real-ESRGAN 640×360 → 2560×1440, ${tag} (ms)`] = { all: Math.round(performance.now() - t), model: Math.round(aiCost.run), prep: Math.round(aiCost.prep), post: Math.round(aiCost.post) };
      await sameAsBefore(`esrgan360p-${how}`, 'esrgan360p', { w: up.w, h: up.h, d: up.img }, out, ok);
    }
    out['exports run in half floats'] = enhanceHalf;
  }

  // --- 360 exports, as made from what the export draws ---------------------------------------------
  const run = async (label: string, clip: TimelineClip, resolution: 720 | 1080 | 2160) => {
    resetCost();
    const t0 = performance.now();
    await exportTimeline(addClip(emptyTimeline(), clip), { path: await ace.selftestOut(`aispeed-${label}.mp4`), resolution, fps: 30, codec: 'avc', quality: 'high' }, () => {}, new AbortController().signal);
    const took = (performance.now() - t0) / 1000;
    out[`${label}: took (s)`] = r1(took);
    out[`${label}: s per frame`] = +(took / Math.max(1, exportAiStats.frames)).toFixed(2);
    out[`${label}: ms per frame, where`] = breakdown(exportAiStats.frames);
    out[`${label}: frames, AI pictures`] = [exportAiStats.frames, exportAiStats.made];
  };
  if (ride) {
    const rm = await getMedia(ride);
    const base = { ...newClip(ride, rm.durationUs, true), id: 'aispeed', inUs: 61 * S };
    try {
      // A plain 1080p export of the same part, for comparison (no AI).
      await run('360 plain 1080p', { ...base, outUs: 61.5 * S }, 1080);
      await run('360 sharper 1080p', { ...base, outUs: 61.3 * S, enhance: { upscale: 2 } }, 1080);
      await run('360 smooth 1080p', { ...base, outUs: 61.25 * S, speed: 0.25, enhance: { smooth: true } }, 1080);
      await run('360 smooth+sharper 1080p', { ...base, outUs: 61.1 * S, speed: 0.25, enhance: { smooth: true, upscale: 2 } }, 1080);
      await run('360 sharper 4K', { ...base, outUs: 61.1 * S, enhance: { upscale: 2 } }, 2160);
    } catch (e) { ok('360 AI exports run', false, String(e)); }
  } else out['360'] = 'skipped (no GS010004.360)';

  // --- Regular clips: smooth slow motion made in the export, from what it draws -----------------
  const flat = all.find((f) => f.endsWith('GX010133.MP4'));
  if (flat) {
    const fm = await getMedia(flat);
    const base = { ...newClip(flat, fm.durationUs, false), fit: 'fit' as const, id: 'aispeed-flat', inUs: 2 * S };
    const rec = `${fm.tracks[0]!.width}×${fm.tracks[0]!.height}`;
    try {
      await run(`regular ${rec} plain 1080p`, { ...base, outUs: 2.5 * S }, 1080);
      await run(`regular ${rec} smooth 1080p`, { ...base, outUs: 2.25 * S, speed: 0.25, enhance: { smooth: true } }, 1080);
      await run(`regular ${rec} smooth 4K`, { ...base, outUs: 2.1 * S, speed: 0.25, enhance: { smooth: true } }, 2160);
      ok('regular smooth: in-between pictures made in the export', exportAiStats.made > 0, exportAiStats.made);
    } catch (e) { ok('regular smooth slow motion exports', false, String(e)); }
  } else out['regular'] = 'skipped (no GX010133.MP4)';

  // --- Regular clips: the sharper copy made before the export ------------------------------------
  {
    const path = await subjectClip();
    const m = await getMedia(path);
    const clip0 = newClip(path, m.durationUs, false);
    await ace.aiCopyClear();
    forgetCopies();
    const copy = async (label: string, c: TimelineClip) => {
      resetCost();
      await copyFor(c);
      out[`${label}: took (s)`] = r1(lastBuild.ms / 1000);
      out[`${label}: ms per picture, where`] = { total: r1(lastBuild.ms / Math.max(1, lastBuild.made)), model: r1(aiCost.run / Math.max(1, lastBuild.made)), workerPrep: r1(aiCost.prep / Math.max(1, lastBuild.made)), workerPost: r1(aiCost.post / Math.max(1, lastBuild.made)), toAndFro: r1((aiCost.wait - aiCost.run - aiCost.prep - aiCost.post) / Math.max(1, lastBuild.made)), pictures: lastBuild.made, calls: aiCost.calls };
    };
    try {
      await copy('720p clip sharper (2×, 0.2 s)', { ...clip0, inUs: 3 * S, outUs: 3.2 * S, enhance: { upscale: 2 } });
    } catch (e) { ok('regular AI copies are made', false, String(e)); }
  }
  return { fails, ...out };
}
