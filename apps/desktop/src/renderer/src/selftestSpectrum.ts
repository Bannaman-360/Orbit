// Sound spectrum gauges: the right bars light for the sound at each moment (clip sound and music),
// all five looks draw, and the preview matches the export. Runs hidden.

import { AudioBufferSource, BufferTarget, CanvasSource, canEncodeAudio, canEncodeVideo, Mp4OutputFormat, Output, QUALITY_HIGH } from 'mediabunny';
import { addClip, emptyTimeline, GAUGE_STYLES, newAudioClip, newClip, newGaugeOverlay, type Timeline } from '@ace/project';
import { ace } from './api';
import { framesAt } from './calib';
import { grabFrame } from './exporter';
import { getMedia, getMusic, soundStats } from './media';
import { drawGaugePreview, drawOverlays, overlayBox } from './overlayRender';
import type { EditorApi } from './selftest';
import { loadSoundLevels, soundLevelsInfo } from './soundLevels';
import { forgetSound, loadSpectrum, soundFiles, spectrumColumns, spectrumSource, spectrumStats } from './soundSpectrum';
import { BANDS, bandEdges, barsAt, SPECTRUM_STEP_US } from './spectrum';
import type { LayerFrame } from './timelinePlayer';
import { sleep } from './sleep';

const S = 1e6;
const TONES = [100, 1000, 8000];

/** 6 s: 100 Hz, then 1 kHz, then 8 kHz, two seconds each; a plain grey picture. */
async function toneClip(): Promise<string> {
  const { fixtures } = await ace.info();
  const path = `${fixtures}/synthetic/spectrum-tones.mp4`;
  if ((await ace.listFixtures()).some((f) => f.endsWith('synthetic/spectrum-tones.mp4'))) return path;
  const SR = 48000, n = SR * 6;
  const ctx = new OfflineAudioContext(2, n, SR), buf = ctx.createBuffer(2, n, SR);
  for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) d[i] = 0.4 * Math.sin((2 * Math.PI * TONES[Math.min(2, Math.floor(i / (SR * 2)))]! * i) / SR); }
  const W = 640, H = 360, fps = 30, cv = new OffscreenCanvas(W, H), x = cv.getContext('2d')!;
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const video = new CanvasSource(cv, { codec: (await canEncodeVideo('avc', { width: W, height: H })) ? 'avc' : 'vp9', bitrate: QUALITY_HIGH, keyFrameInterval: 1 });
  const audio = new AudioBufferSource({ codec: (await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SR })) ? 'aac' : 'opus', bitrate: QUALITY_HIGH });
  output.addVideoTrack(video, { frameRate: fps });
  output.addAudioTrack(audio);
  await output.start();
  await audio.add(buf);
  for (let f = 0; f < 6 * fps; f++) { x.fillStyle = '#3a3a3a'; x.fillRect(0, 0, W, H); await video.add(f / fps, 1 / fps); }
  await output.finalize();
  return ace.writeFile(path, new Uint8Array((output.target as BufferTarget).buffer!));
}

interface Pic { w: number; h: number; d: Uint8ClampedArray }
async function readPicture(path: string, crop?: { x: number; y: number; w: number; h: number }, size?: { w: number; h: number }): Promise<Pic> {
  const bmp = await createImageBitmap(new Blob([(await ace.readAll(path)) as Uint8Array<ArrayBuffer>]));
  const c = crop ?? { x: 0, y: 0, w: bmp.width, h: bmp.height };
  const w = size?.w ?? Math.round(c.w), h = size?.h ?? Math.round(c.h);
  const cv = new OffscreenCanvas(w, h), x = cv.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(bmp, c.x, c.y, c.w, c.h, 0, 0, w, h);
  return { w, h, d: x.getImageData(0, 0, w, h).data };
}
const diff = (a: Pic, b: Pic) => { let s = 0; for (let i = 0; i < a.d.length; i += 4) s += Math.abs(a.d[i]! - b.d[i]!) + Math.abs(a.d[i + 1]! - b.d[i + 1]!) + Math.abs(a.d[i + 2]! - b.d[i + 2]!); return s / (a.w * a.h * 3); };

export async function spectrumCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };

  const path = await toneClip();
  const m = await getMedia(path);
  const t0 = performance.now();
  const cols = await loadSpectrum(path, false);
  out['reading 6 s of sound took (ms)'] = Math.round(performance.now() - t0);
  ok('the clip’s sound is read', !!cols && cols.known.every(Boolean), cols && [cols.steps, cols.known.filter(Boolean).length]);
  const edges = bandEdges();
  const bandOf = (hz: number) => edges.findIndex((e, i) => hz >= e && hz < edges[i + 1]!);
  for (const [i, hz] of TONES.entries()) {
    const { bars } = barsAt(cols, (i * 2 + 1) * S);
    const top = bars.indexOf(Math.max(...bars));
    ok(`at ${i * 2 + 1} s the ${hz} Hz band is the tallest`, Math.abs(top - bandOf(hz)) <= 1 && bars[top]! > 0.6, { tallest: top, want: bandOf(hz), level: +bars[top]!.toFixed(2) });
  }
  // Right after the tone changes, the old band falls back rather than vanishing.
  const after = barsAt(cols, 2.15 * S).bars[bandOf(100)]!;
  ok('bars fall back smoothly after the sound changes', after > 0.3 && after < barsAt(cols, 1.9 * S).bars[bandOf(100)]!, +after.toFixed(2));

  // Listening: music while there is some, else the clip's sound.
  const music = await getMusic(path).catch(() => null);
  let tl: Timeline = { ...addClip(emptyTimeline(), newClip(path, m.durationUs, false)), overlays: [{ ...newGaugeOverlay('spectrum', 0, 6 * S), id: 'sp' }] };
  ok('without music it listens to the clip', spectrumSource(tl, 1 * S, tl.overlays[0]!)?.music === false);
  if (music) {
    tl = { ...tl, audio: [{ ...newAudioClip(path, music.durationUs, 3 * S), inUs: 0 }] };
    const src = spectrumSource(tl, 4 * S, tl.overlays[0]!);
    ok('with music playing it listens to the music, from where the music is', !!src && src.music && Math.abs(src.mediaUs - 1 * S) < 2000, src);
    ok('and can be told to listen to the clip', spectrumSource(tl, 4 * S, { ...tl.overlays[0]!, listen: 'clip' })?.music === false);
    await loadSpectrum(path, true);
    const { bars } = barsAt(spectrumColumns(path, true), 1 * S);
    ok('music is read too', bars[bandOf(100)]! > 0.6, +bars[bandOf(100)]!.toFixed(2));
  } else ok('music can be loaded', false);

  // Every look draws something (sample sound, as in the look picker).
  const looks = GAUGE_STYLES.spectrum;
  const sheet = new OffscreenCanvas(1280, 160 * looks.length), sx = sheet.getContext('2d')!;
  sx.fillStyle = '#20252b'; sx.fillRect(0, 0, sheet.width, sheet.height);
  const empty: string[] = [];
  for (const [i, [style]] of looks.entries()) {
    const o = { ...newGaugeOverlay('spectrum', 0, S), style, x: 0.5, y: (i + 0.5) / looks.length, size: 0.8 / looks.length };
    const c = new OffscreenCanvas(1280, 160 * looks.length), x = c.getContext('2d', { willReadFrequently: true })!;
    drawGaugePreview(x, o, c.width, c.height);
    const b = overlayBox(o, c.width, c.height), px = x.getImageData(Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h)).data;
    let lit = 0;
    for (let k = 3; k < px.length; k += 4) if (px[k]! > 100) lit++;
    if (lit < (b.w * b.h) / 40) empty.push(style);
    sx.drawImage(c, 0, 0);
  }
  ok('all five looks draw', !empty.length, empty);
  const blob = await sheet.convertToBlob({ type: 'image/png' });
  await ace.writeFile(await ace.selftestOut('spectrum-looks.png'), new Uint8Array(await blob.arrayBuffer()));

  // Preview and export draw the same bars.
  const T = 3.2 * S;
  const tl2: Timeline = { ...addClip(emptyTimeline(), newClip(path, m.durationUs, false)), overlays: [{ ...newGaugeOverlay('spectrum', 0, 6 * S), id: 'sp', size: 0.3, y: 0.6, style: 'bars' }] };
  api.setTimeline(tl2);
  api.player.seek(T);
  for (let i = 0; i < 8; i++) await Promise.race([api.nextRender(), sleep(1500)]);
  await sleep(500);
  const frame = document.querySelector<HTMLElement>('.frame')!.getBoundingClientRect();
  const shot = await ace.capture('spectrum-preview');
  const k = (await createImageBitmap(new Blob([(await ace.readAll(shot)) as Uint8Array<ArrayBuffer>]))).width / window.innerWidth;
  const ob = overlayBox(tl2.overlays[0]!, frame.width, frame.height);
  const shown = await readPicture(shot, { x: (frame.left + ob.x) * k, y: (frame.top + ob.y) * k, w: ob.w * k, h: ob.h * k }, { w: 160, h: 50 });
  const f = await framesAt(m, T);
  const layers: LayerFrame[] = [{ clip: tl2.clips[0]!, index: 0, track: 0, media: m, layout: m.layout, level: 1, mediaUs: T, frames: f.frames }];
  const png = await ace.selftestOut('spectrum-export.png');
  await grabFrame(tl2, T, layers, png, 720);
  f.close();
  const ex = await readPicture(png);
  const eb = overlayBox(tl2.overlays[0]!, ex.w, ex.h);
  const exported = await readPicture(png, eb, { w: 160, h: 50 });
  const d = diff(shown, exported);
  ok('the preview and the export draw the same bars', d < 10, +d.toFixed(2));
  // A real ride: smooth bars, and playback as smooth as without the gauge.
  const ride = await spectrumPlay(api);
  if (ride.fails.length === 1 && /no ride footage/.test(ride.fails[0]!)) out['ride'] = 'skipped (no ride footage)';
  else { fails.push(...ride.fails.map((n) => `ride: ${n}`)); out['ride'] = { ...ride, 'columns 120-124 s (base64)': undefined }; }
  return { fails, ...out };
}

/**
 * A real ride with a spectrum gauge: playback with and without it (frame times, main-thread long
 * tasks, sound blocks decoded), how much the bars move from one picture to the next, and how long
 * drawing the gauge takes. Fails when the bars shake or playback is slower with the gauge.
 */
export async function spectrumPlay(api: EditorApi): Promise<{ fails: string[] } & Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const all = await ace.listFixtures();
  const ride = all.find((f) => f.endsWith('max2/GS010004.360')) ?? all.find((f) => /max2[\\/].*\.360$/.test(f));
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };
  if (!ride) return { fails: ['no ride footage (fixtures/max2)'] };
  const m = await getMedia(ride);
  out.ride = `${ride.split(/[\\/]/).pop()} ${Math.round(m.durationUs / S)} s, sound: ${m.info.audioTracks[0]?.codec} ${m.info.audioTracks[0]?.channels} ch`;
  const base: Timeline = addClip(emptyTimeline(), newClip(ride, m.durationUs, m.is360));
  const withSp: Timeline = { ...base, overlays: [{ ...newGaugeOverlay('spectrum', 0, m.durationUs), id: 'sp' }] };
  const withLevel: Timeline = { ...base, overlays: [{ ...newGaugeOverlay('sound', 0, m.durationUs), id: 'lv' }] };
  const withBoth: Timeline = { ...base, overlays: [...withSp.overlays, { ...withLevel.overlays[0]!, y: 0.2 }] };
  // (Nothing from disk while measuring: each gauge's sound is read as if for the first time.)
  soundFiles.use = false;
  forgetSound(ride, false);

  const play = async (name: string, tl: Timeline, atS: number) => {
    api.setTimeline(tl);
    await sleep(800);
    api.player.seek(atS * S);
    for (let i = 0; i < 6; i++) await Promise.race([api.nextRender(), sleep(1500)]);
    await sleep(1500);
    const long: number[] = [];
    let obs: PerformanceObserver | null = null;
    try { obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) long.push(e.duration); }); obs.observe({ entryTypes: ['longtask'] }); } catch { /* not supported */ }
    const d0 = soundStats.decodes, s0 = api.player.stalls, r0 = spectrumStats.blocks;
    api.player.play();
    await sleep(300);
    const times: number[] = [];
    let last = performance.now(), go = true;
    const tick = (n: number) => { times.push(n - last); last = n; if (go) requestAnimationFrame(tick); };
    requestAnimationFrame((n) => { last = n; requestAnimationFrame(tick); });
    const t0 = performance.now(), p0 = api.player.time;
    await sleep(6000);
    go = false;
    const wall = performance.now() - t0, adv = (api.player.time - p0) / 1000;
    api.player.pause();
    obs?.disconnect();
    times.sort((a, b) => a - b);
    out[name] = {
      fps: +((times.length * 1000) / wall).toFixed(1), p95ms: +(times[Math.floor(times.length * 0.95)] ?? 0).toFixed(1), worstMs: +(times[times.length - 1] ?? 0).toFixed(1),
      slowFrames: times.filter((x) => x > 25).length, speed: +(adv / wall).toFixed(3), stalls: api.player.stalls - s0,
      longTasks: long.length, longTaskMs: Math.round(long.reduce((a, b) => a + b, 0)), worstTaskMs: Math.round(Math.max(0, ...long)), soundBlocksDecoded: soundStats.decodes - d0, spectrumBlocksRead: spectrumStats.blocks - r0,
    };
  };
  await play('without a spectrum', base, 120);
  // A gauge just added (its sound is worked out in the background before playing, as far as it gets).
  await play('sound level, first play', withLevel, 160);
  const tl0 = performance.now();
  await loadSoundLevels(ride);
  out['rest of the sound levels read in (ms)'] = Math.round(performance.now() - tl0);
  out['sound levels known'] = soundLevelsInfo(ride);
  forgetSound(ride, false);
  await play('spectrum, first play', withSp, 200);
  const t0 = performance.now();
  const cols = await loadSpectrum(ride, false);
  out['rest of the sound read in (ms)'] = Math.round(performance.now() - t0);
  // Both gauges, their sound worked out ahead by the editor itself (not by this check).
  forgetSound(ride, false);
  api.setTimeline(withBoth);
  const ahead0 = performance.now();
  while (!soundLevelsInfo(ride)?.done && performance.now() - ahead0 < 30_000) await sleep(100);
  out['worked out ahead in (ms)'] = Math.round(performance.now() - ahead0);
  ok('the editor works out a gauge’s sound before it is played', !!soundLevelsInfo(ride)?.done, soundLevelsInfo(ride));
  await play('spectrum, sound read', withBoth, 300);
  await play('without a spectrum again', base, 360);
  // Kept on disk: the second time, a ride's sound is read back, not worked out again.
  soundFiles.use = true;
  forgetSound(ride, false);
  const kept0 = soundFiles.saved + soundFiles.loaded;
  await loadSpectrum(ride, false);
  const saved = soundFiles.saved + soundFiles.loaded - kept0;
  forgetSound(ride, false);
  const l0 = soundFiles.loaded, k0 = performance.now();
  const again = await loadSpectrum(ride, false);
  const back = soundLevelsInfo(ride);
  out['read back from disk in (ms)'] = Math.round(performance.now() - k0);
  ok('a ride’s spectrum and levels are kept on disk and read back the same', saved > 0 && soundFiles.loaded === l0 + 1 && !!again && !!cols && again.steps === cols.steps && again.data.every((v, i) => v === cols.data[i]) && !!back?.done && back.known === back.values, { saved, loaded: soundFiles.loaded - l0, missed: soundFiles.missed, error: soundFiles.error, levels: back });
  type Run = { speed: number; slowFrames: number };
  const plain = out['without a spectrum'] as Run, plain2 = out['without a spectrum again'] as Run;
  for (const name of ['sound level, first play', 'spectrum, first play', 'spectrum, sound read']) {
    const r = out[name] as Run;
    ok(`${name}: plays in real time, as smoothly as without one`, r.speed > 0.95 && r.slowFrames <= Math.max(plain.slowFrames, plain2.slowFrames) + 12, { speed: r.speed, slowFrames: r.slowFrames, without: [plain.slowFrames, plain2.slowFrames] });
  }

  // How much the bars move from one 60 fps picture to the next on real sound.
  if (cols) {
    const steps: number[] = [];
    // A shake: a bar (or cap) that was falling goes up again on the next picture.
    let jumpy = 0, n = 0, sum = 0, full = 0, shakes = 0, capShakes = 0, prev = barsAt(cols, 120 * S);
    const fell = new Float32Array(BANDS), capFell = new Float32Array(BANDS);
    for (let t = 120 * S + 16_667; t < 180 * S; t += 16_667) {
      const now = barsAt(cols, t);
      let worst = 0;
      for (let k = 0; k < BANDS; k++) {
        const d = now.bars[k]! - prev.bars[k]!, dp = now.peaks[k]! - prev.peaks[k]!;
        steps.push(Math.abs(d)); worst = Math.max(worst, Math.abs(d)); sum += now.bars[k]!; if (now.bars[k]! > 0.97) full++;
        if (d > 0.003 && fell[k]! < -0.003) shakes++;
        if (dp > 0.003 && capFell[k]! < -0.003) capShakes++;
        fell[k] = d; capFell[k] = dp;
      }
      if (worst > 0.1) jumpy++;
      n++;
      prev = now;
    }
    steps.sort((a, b) => a - b);
    const perS = (x: number) => +(x / BANDS / 60).toFixed(2);
    out['bars on the ride, 60 fps'] = { meanStep: +(steps.reduce((a, b) => a + b, 0) / steps.length).toFixed(4), p99Step: +steps[Math.floor(steps.length * 0.99)]!.toFixed(3), framesWithAJump: +(jumpy / n).toFixed(3), meanLevel: +(sum / n / BANDS).toFixed(3), shareFull: +(full / n / BANDS).toFixed(3) };
    // (Before the fix, on GS010004.360 at 120 s: 3.3 and 2.0 a second; after: 1.6 and 0.2. What is
    // left on the bars is the sound itself getting louder again.)
    ok('on the ride, falling bars don’t shake', perS(shakes) < 2.5, { perBandPerSecond: perS(shakes) });
    ok('on the ride, falling peak caps don’t shake', perS(capShakes) < 1, { perBandPerSecond: perS(capShakes) });
    // 4 s of the raw columns (for looking at elsewhere).
    const a = Math.round((120 * S) / SPECTRUM_STEP_US), b = a + 160;
    out['columns 120-124 s (base64)'] = btoa(String.fromCharCode(...cols.data.subarray(a * BANDS, b * BANDS)));
    // 30 pictures in a row, as the preview shows them.
    const W = 1920, H = 1080, tl: Timeline = { ...withSp, overlays: [{ ...withSp.overlays[0]!, size: 0.3, y: 0.5 }] };
    const ob = overlayBox(tl.overlays[0]!, W, H);
    const c = new OffscreenCanvas(W, H), x = c.getContext('2d')!;
    const sheet = new OffscreenCanvas(Math.round(ob.w / 2) * 6, Math.round(ob.h / 2) * 5), sx = sheet.getContext('2d')!;
    sx.fillStyle = '#3a3a3a'; sx.fillRect(0, 0, sheet.width, sheet.height);
    for (let f = 0; f < 30; f++) {
      x.clearRect(0, 0, W, H);
      drawOverlays(x, W, H, tl, 150 * S + f * 16_667);
      sx.drawImage(c, ob.x, ob.y, ob.w, ob.h, (f % 6) * Math.round(ob.w / 2), Math.floor(f / 6) * Math.round(ob.h / 2), Math.round(ob.w / 2), Math.round(ob.h / 2));
    }
    await ace.writeFile(await ace.selftestOut('spectrum-ride-frames.png'), new Uint8Array(await (await sheet.convertToBlob({ type: 'image/png' })).arrayBuffer()));
    // Drawing time, at the preview's and at 4K's size.
    for (const [w, h] of [[1920, 1080], [3840, 2160]] as const) {
      const cv = new OffscreenCanvas(w, h), cx = cv.getContext('2d')!;
      const s1 = performance.now();
      for (let i = 0; i < 120; i++) { cx.clearRect(0, 0, w, h); drawOverlays(cx, w, h, withSp, 150 * S + i * 16_667); }
      cx.getImageData(0, 0, 1, 1);
      out[`drawing it at ${h}p (ms a picture)`] = +((performance.now() - s1) / 120).toFixed(2);
    }
  } else fails.push('the ride’s sound couldn’t be read');
  return { fails, ...out };
}
