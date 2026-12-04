// Self-test: problems from the window reach the log, with folders and names removed, and
// Help → Report a Problem shows them along with the app and computer facts.

import { gpuLosses, loseDeviceForTest, sharedDevice } from '@ace/media360';
import { addClip, emptyTimeline, newClip } from '@ace/project';
import { filmstripPending } from './filmstrip';
import { getMedia } from './media';
import { ace } from './api';
import type { EditorApi } from './selftest';
import { sleep } from './sleep';

export async function reportCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };
  const tag = `t${Date.now().toString(36)}`;
  // An uncaught error and a failed promise, both mentioning a private folder.
  setTimeout(() => { throw new Error(`thrown-${tag} reading /Users/privateperson/Movies/Secret Trip/GX010001.MP4`); }, 0);
  void Promise.reject(new Error(`rejected-${tag} at C:\\Users\\privateperson\\Videos\\ride.mp4`));
  // A GPU mistake (a buffer that can't exist) — normally invisible.
  const dev = await sharedDevice();
  dev.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.MAP_WRITE });
  // The GPU reports its mistake later, from its own process, and a busy GPU can take seconds:
  // wait for the queue to catch up, then for all three to reach the log (up to 10 s).
  await Promise.race([dev.queue.onSubmittedWorkDone(), sleep(3000)]);
  let text = '';
  const t0 = performance.now();
  do {
    await sleep(300);
    text = await ace.reportText('selftest adapter');
  } while (performance.now() - t0 < 10_000 && !(text.includes(`thrown-${tag}`) && text.includes(`rejected-${tag}`) && /GPU error/.test(text)));
  out.waitedMs = Math.round(performance.now() - t0);
  out.report = text.split('\n').slice(0, 8);
  ok('the uncaught error is in the log', text.includes(`thrown-${tag}`) && text.includes('GX010001.MP4'));
  ok('the failed promise is in the log', text.includes(`rejected-${tag}`) && text.includes('ride.mp4'));
  ok('GPU errors are in the log', /GPU error/.test(text));
  ok('no folder or person names', !/privateperson|Secret Trip|\/Users\/|\\Users\\/.test(text), text.match(/.{0,40}(privateperson|Secret Trip|\/Users\/).{0,20}/)?.[0]);
  ok('version, system and graphics are given', /\d+\.\d+\.\d+/.test(text.split('\n')[0]!) && /System: /.test(text) && /Graphics: .*selftest adapter/.test(text) && /10-bit HEVC: /.test(text), text.split('\n').slice(0, 5));
  // The dialog opens from the Help menu command and shows the same.
  api.run?.('report');
  await sleep(1500);
  const box = document.querySelector<HTMLTextAreaElement>('.report-text');
  ok('Help → Report a Problem shows it', !!box && box.value.includes(`thrown-${tag}`), box?.value.slice(0, 80));
  await ace.capture('report');
  dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await sleep(300);
  await lostDeviceCheck(api, ok, out);
  return { fails, ...out };
}

/**
 * The graphics card crashes (the GPU process is lost): the preview, the film strip and playback
 * come back on their own on a new device, the rider is told, and the log has it.
 */
async function lostDeviceCheck(api: EditorApi, ok: (n: string, pass: boolean, info?: unknown) => void, out: Record<string, unknown>) {
  const S = 1e6;
  const until = async (f: () => boolean, ms: number) => { const t = performance.now(); while (!f() && performance.now() - t < ms) await sleep(50); return f(); };
  const all = await ace.listFixtures();
  const flat = await getMedia(all.find((f) => f.endsWith('GX010133.MP4'))!);
  await api.importPaths([flat.path]);
  api.setTimeline(addClip(emptyTimeline(), newClip(flat.path, flat.durationUs, false)));
  api.player.seek(2 * S);
  /** The preview's picture, small: its mean brightness and its pixels. */
  const grab = async () => {
    await sleep(300);
    await Promise.race([api.nextRender(), sleep(1000)]);
    const f = document.querySelector('.frame canvas.layer') as HTMLCanvasElement | null;
    if (!f) return { mean: -1, px: new Uint8ClampedArray(0) };
    const o = new OffscreenCanvas(64, 36), x = o.getContext('2d')!;
    x.drawImage(await createImageBitmap(f), 0, 0, 64, 36);
    const px = x.getImageData(0, 0, 64, 36).data;
    let m = 0;
    for (let i = 0; i < px.length; i += 4) m += (px[i]! + px[i + 1]! + px[i + 2]!) / 3;
    return { mean: m / (px.length / 4), px };
  };
  const diff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => { let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i]! - b[i]!); return a.length ? d / a.length : 255; };
  await until(() => filmstripPending() === 0, 20000);
  const before = await grab();
  ok('lost device: the preview shows the clip first', before.mean > 10, +before.mean.toFixed(1));
  const losses = gpuLosses();
  await loseDeviceForTest();
  ok('lost device: the loss is noticed', await until(() => gpuLosses() > losses, 5000));
  // A different moment, so a picture has to be drawn on the new device.
  api.player.seek(3 * S);
  const t0 = performance.now();
  let after = await grab();
  while (performance.now() - t0 < 8000 && !(after.mean > 10 && diff(before.px, after.px) < 40)) after = await grab();
  // (From the moment the loss was noticed until the preview showed the clip again.)
  out.lostDeviceRecoverMs = Math.round(performance.now() - t0);
  /** What the problem log noted since the loss (for a failure). */
  const noted = async () => { const t = await ace.reportText('selftest adapter'); const i = t.indexOf('GPU device lost'); return i < 0 ? [] : t.slice(i).split('\n').slice(0, 12).map((l) => l.slice(0, 300)); };
  const drewAgain = after.mean > 10 && Math.abs(after.mean - before.mean) < 30;
  ok('lost device: the preview draws again', drewAgain, { before: +before.mean.toFixed(1), after: +after.mean.toFixed(1), diff: +diff(before.px, after.px).toFixed(1), ...(drewAgain ? {} : { log: await noted(), preview: api.previewState?.(), freshCanvas: await freshCanvasMean() }) });
  const notice = document.querySelector('.notice')?.textContent ?? '';
  ok('lost device: the rider is told', /graphics card/i.test(notice), notice.slice(0, 80));
  // Playing goes on (the decoders were made again too).
  const p0 = api.player.time, stalls0 = api.player.stalls;
  let renders = 0, counting = true;
  void (async () => { while (counting) { await Promise.race([api.nextRender(), sleep(200)]); renders++; } })();
  api.player.play();
  await sleep(1500);
  const playingState = api.player.debug();
  api.player.pause();
  counting = false;
  const played = await grab();
  const playedOn = api.player.time - p0 > 1.0 * S && played.mean > 10;
  ok('lost device: playback goes on', playedOn, playedOn ? { movedS: +((api.player.time - p0) / S).toFixed(2) } : { movedS: +((api.player.time - p0) / S).toFixed(2), mean: +played.mean.toFixed(1), stalls: api.player.stalls - stalls0, renders, state: playingState, log: await noted() });
  // The film strip is made again.
  const stripped = await until(() => filmstripPending() === 0 && document.querySelectorAll('.clip-strip .strip-tile').length > 0 && [...document.querySelectorAll<HTMLElement>('.clip-strip .strip-tile')].every((t) => !!t.style.backgroundImage), 20000);
  ok('lost device: the film strip comes back', stripped, { pending: filmstripPending(), tiles: document.querySelectorAll('.clip-strip .strip-tile').length });
  const text = await ace.reportText('selftest adapter');
  ok('lost device: it is in the log', /GPU device lost/.test(text));
  await ace.capture('report-lostdevice');
}

/** A new canvas on the shared device, cleared to grey and read back: its mean brightness (-1 if it fails). */
async function freshCanvasMean(): Promise<number | string> {
  try {
    const device = await sharedDevice();
    const c = document.createElement('canvas');
    c.width = 32; c.height = 18;
    document.body.appendChild(c);
    const ctx = c.getContext('webgpu') as GPUCanvasContext;
    ctx.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'opaque' });
    const enc = device.createCommandEncoder();
    enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0.5, g: 0.5, b: 0.5, a: 1 } }] }).end();
    device.queue.submit([enc.finish()]);
    const o = new OffscreenCanvas(32, 18), x = o.getContext('2d')!;
    x.drawImage(await createImageBitmap(c), 0, 0);
    c.remove();
    const px = x.getImageData(0, 0, 32, 18).data;
    let m = 0;
    for (let i = 0; i < px.length; i += 4) m += px[i]!;
    return m / (px.length / 4);
  } catch (e) {
    return String(e);
  }
}
