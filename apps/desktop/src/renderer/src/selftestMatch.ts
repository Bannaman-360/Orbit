// Milestone 8: shot match (a clip graded like another camera, matched back to the first; a real
// GoPro clip and a real Max 2 clip; preview and export agree; the Color panel) and voice cleanup
// (speech under wind, engine and hiss: cleaned once, then heard in the mix, lined up, at any
// amount; the Sound tools section).

import { AudioBufferSource, BufferTarget, CanvasSource, canEncodeAudio, canEncodeVideo, Mp4OutputFormat, Output, QUALITY_HIGH } from 'mediabunny';
import { addClip, emptyTimeline, fftInPlace, WIND_CLEAN, lookDistance, newClip, proUses, type Pixels, type Timeline, type TimelineClip } from '@ace/project';
import { ace } from './api';
import { mixTimeline } from './audioEngine';
import { framesAt } from './calib';
import { grabFrame } from './exporter';
import { clipSound, getMedia, type Media } from './media';
import type { EditorApi } from './selftest';
import { clipPixels, matchClips } from './shotMatchRun';
import { sleep } from './sleep';
import type { LayerFrame } from './timelinePlayer';
import { getPrefs, setTheme } from './ui/prefs';
import { cleanVoice, voicedSound, voiceState, voiceStats, VOICE_RATE } from './voiceClean';

const S = 1e6;
const $ = (q: string) => document.querySelector<HTMLElement>(q);
async function until(f: () => boolean, ms = 3000) { for (const t = performance.now(); !f() && performance.now() - t < ms;) await sleep(50); return f(); }
const mae = (a: Pixels, b: Pixels) => { let s = 0; const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) s += Math.abs(a[i]! - b[i]!); return (s / Math.max(1, n)) * 255; };

interface Pic { w: number; h: number; d: Uint8ClampedArray }
async function readPicture(path: string, w = 320, h = 180): Promise<Pic> {
  const bmp = await createImageBitmap(new Blob([(await ace.readAll(path)) as Uint8Array<ArrayBuffer>]));
  const cv = new OffscreenCanvas(w, h), x = cv.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(bmp, 0, 0, w, h);
  return { w, h, d: x.getImageData(0, 0, w, h).data };
}
const diff = (a: Pic, b: Pic) => { let s = 0, n = 0; for (let i = 0; i < a.d.length; i += 4) { for (let k = 0; k < 3; k++) s += Math.abs(a.d[i + k]! - b.d[i + k]!); n += 3; } return s / n; };

/** Clean speech at 48 kHz (fixtures/synthetic/speech.wav, made by scripts/make-speech-fixture.sh). */
export async function speech48(): Promise<AudioBuffer | null> {
  const { fixtures } = await ace.info();
  const wav = `${fixtures}/synthetic/speech.wav`;
  if (!(await ace.stat(wav).then(() => true, () => false))) return null;
  const sound = await new OfflineAudioContext(1, 48000, 48000).decodeAudioData(((await ace.readAll(wav)) as Uint8Array).slice().buffer);
  const up = new OfflineAudioContext(2, Math.ceil(sound.duration * 48000), 48000);
  const src = up.createBufferSource();
  src.buffer = sound;
  src.connect(up.destination);
  src.start();
  return up.startRendering();
}

/** The same speech recorded on a ride: wind rumble, an engine's hum and hiss, louder than the voice at times. */
export async function noisyClip(clean: AudioBuffer): Promise<string> {
  const { fixtures } = await ace.info();
  const path = `${fixtures}/synthetic/voice-noisy.mp4`;
  if ((await ace.listFixtures()).some((f) => f.endsWith('synthetic/voice-noisy.mp4'))) return path;
  const n = clean.length, ctx = new OfflineAudioContext(2, n, 48000);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const noise = ctx.createBuffer(2, n, 48000);
  for (let c = 0; c < 2; c++) { const d = noise.getChannelData(c); for (let i = 0; i < n; i++) d[i] = rnd(); }
  const wind = ctx.createBufferSource(); wind.buffer = noise;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 250;
  const wg = ctx.createGain(); wg.gain.value = 0.9;
  // Gusts: the wind comes and goes.
  for (let t = 0; t < clean.duration; t += 0.5) wg.gain.setValueAtTime(0.5 + 0.5 * Math.abs(Math.sin(t * 1.3)), t);
  wind.connect(lp).connect(wg).connect(ctx.destination);
  const hiss = ctx.createBufferSource(); hiss.buffer = noise; hiss.playbackRate.value = 0.97;
  const hg = ctx.createGain(); hg.gain.value = 0.03;
  hiss.connect(hg).connect(ctx.destination);
  const engine = ctx.createOscillator(); engine.type = 'sawtooth'; engine.frequency.value = 92;
  const el = ctx.createBiquadFilter(); el.type = 'lowpass'; el.frequency.value = 900;
  const eg = ctx.createGain(); eg.gain.value = 0.08;
  engine.connect(el).connect(eg).connect(ctx.destination);
  const voice = ctx.createBufferSource(); voice.buffer = clean;
  voice.connect(ctx.destination);
  for (const s of [wind, hiss, engine, voice]) s.start();
  const buf = await ctx.startRendering();
  const W = 640, H = 360, fps = 30;
  const cv = new OffscreenCanvas(W, H), c = cv.getContext('2d')!;
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const video = new CanvasSource(cv, { codec: (await canEncodeVideo('avc', { width: W, height: H })) ? 'avc' : 'vp9', bitrate: QUALITY_HIGH, keyFrameInterval: 1 });
  const audio = new AudioBufferSource({ codec: (await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000 })) ? 'aac' : 'opus', bitrate: 256_000 });
  output.addVideoTrack(video, { frameRate: fps });
  output.addAudioTrack(audio);
  await output.start();
  await audio.add(buf);
  for (let f = 0; f < Math.ceil(buf.duration * fps); f++) {
    c.fillStyle = '#3a3020'; c.fillRect(0, 0, W, H);
    c.fillStyle = '#fff'; c.font = '40px sans-serif'; c.fillText(`windy ${(f / fps).toFixed(1)} s`, 40, 80);
    await video.add(f / fps, 1 / fps);
  }
  await output.finalize();
  return ace.writeFile(path, new Uint8Array((output.target as BufferTarget).buffer!));
}

/** Signal to distortion (dB) of `x` against the clean voice `ref`, after the best scale. */
function sdr(x: Float32Array, ref: Float32Array, from: number, to: number): number {
  let xr = 0, rr = 0;
  for (let i = from; i < to; i++) { xr += x[i]! * ref[i]!; rr += ref[i]! * ref[i]!; }
  const g = xr / Math.max(1e-12, rr);
  let e = 0;
  for (let i = from; i < to; i++) e += (x[i]! - g * ref[i]!) ** 2;
  return 10 * Math.log10((g * g * rr) / Math.max(1e-12, e));
}
/** Level (dB) of `x` where the clean voice is silent. */
function pauseDb(x: Float32Array, ref: Float32Array): number {
  const W = 4800;
  let s = 0, n = 0;
  for (let a = 0; a + W <= Math.min(x.length, ref.length); a += W) {
    let r = 0;
    for (let i = a; i < a + W; i++) r += ref[i]! * ref[i]!;
    if (Math.sqrt(r / W) > 1e-3) continue;
    for (let i = a; i < a + W; i++) s += x[i]! * x[i]!;
    n += W;
  }
  return 10 * Math.log10(s / Math.max(1, n) + 1e-12);
}
/** Lag (samples) at which `x` lines up best with `ref`. */
function lag(x: Float32Array, ref: Float32Array, from: number, len: number, max = 3000): number {
  let best = -Infinity, at = 0;
  for (let d = -max; d <= max; d++) {
    let c = 0;
    for (let i = from; i < from + len; i += 3) c += (x[i + d] ?? 0) * ref[i]!;
    if (c > best) { best = c; at = d; }
  }
  return at;
}

export async function matchCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };
  const all = await ace.listFixtures();
  const clickAt = async (el: Element) => { const r = el.getBoundingClientRect(), p = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; await ace.selftestInput({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 }); await ace.selftestInput({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 }); };
  const openSection = async (panel: string, id: string) => {
    const tab = $(`.dock-tab[data-panel="${panel}"]`);
    if (tab) { await clickAt(tab); await sleep(400); }
    const h = $(`[data-section="${id}"] .section-toggle`);
    if (h && h.getAttribute('aria-expanded') !== 'true') { h.click(); await sleep(300); }
    $(`[data-section="${id}"]`)?.scrollIntoView({ block: 'start' });
    await sleep(200);
    return !!h;
  };

  // --- Shot match ------------------------------------------------------------------------------------------
  {
    const gx: Media = await getMedia(all.find((f) => f.endsWith('GX010133.MP4'))!);
    await api.importPaths([gx.path]);
    const A: TimelineClip = { ...newClip(gx.path, gx.durationUs, false), inUs: 0, outUs: 8 * S };
    // The same moments as another camera would see them: warmer, darker, flatter and duller.
    const B: TimelineClip = { ...newClip(gx.path, gx.durationUs, false), inUs: 0, outUs: 8 * S };
    B.look = { ...B.look, grade: { ...B.look.grade, temperature: 0.5, tint: 0.15, exposure: -0.6, contrast: -0.35, saturation: -0.35 } };
    const tl = (b: TimelineClip): Timeline => addClip(addClip(emptyTimeline(), A), b);
    const t0 = performance.now();
    const m = (await matchClips(tl(B), [B.id], A.id)).get(B.id);
    const fitMs = Math.round(performance.now() - t0);
    ok('a match is fitted', !!m, { m, fitMs });
    if (m) {
      const Bm = { ...B, match: m };
      const [pa, pb, pm] = await Promise.all([clipPixels(tl(B), A, true), clipPixels(tl(B), B, true), clipPixels(tl(Bm), Bm, true)]);
      const before = mae(pa, pb), after = mae(pa, pm);
      ok('the other camera now looks like the first (pixel by pixel)', after < before * 0.45, { before: +before.toFixed(1), after: +after.toFixed(1) });
      const ld0 = lookDistance(pb, pa), ld1 = lookDistance(pm, pa);
      ok('and in tone, balance and colour amount', ld1 < ld0 * 0.35, { before: +ld0.toFixed(3), after: +ld1.toFixed(3) });
      ok('it warmed back down and lifted the colour', m.balance[2] > m.balance[0] && m.sat > 1.05 && m.to.startsWith('Clip 1'), { balance: m.balance, sat: m.sat, to: m.to });
      const half = await clipPixels(tl({ ...Bm, match: { ...m, mix: 0.5 } }), { ...Bm, match: { ...m, mix: 0.5 } }, true);
      const mid = mae(pa, half);
      ok('half strength lands in between', mid < before && mid > after, +mid.toFixed(1));
      const offed = await clipPixels(tl({ ...Bm, off: ['match'] }), { ...Bm, off: ['match'] }, true);
      ok('switching it off shows the clip without it', mae(offed, pb) < 0.5, +mae(offed, pb).toFixed(2));

      // Export (a frame grab goes the same way as an export) agrees with the preview.
      const T = 2 * S;
      const grab = async (t: Timeline, clip: TimelineClip, at: number, name: string) => {
        const f = await framesAt(gx, clip.inUs + T);
        const layers: LayerFrame[] = [{ clip, index: 0, track: 0, media: gx, layout: gx.layout, level: 1, mediaUs: clip.inUs + T, frames: f.frames }];
        const p = await ace.selftestOut(`match-${name}.png`);
        await grabFrame(t, at, layers, p, 720);
        f.close();
        return readPicture(p);
      };
      const gA = await grab(tl(B), A, T, 'a'), gB = await grab(tl(B), B, 8 * S + T, 'b'), gM = await grab(tl(Bm), Bm, 8 * S + T, 'b-matched');
      const dB = diff(gA, gB), dM = diff(gA, gM);
      ok('the exported frame is matched too', dM < dB * 0.5, { unmatched: +dB.toFixed(1), matched: +dM.toFixed(1) });
      ok('shot match is a Pro feature', proUses(tl(Bm)).some((u) => u.feature === 'shotMatch') && !proUses(tl(B)).some((u) => u.feature === 'shotMatch'));

      // Saved with the project.
      api.setTimeline(tl(Bm));
      await sleep(300);
      await api.restore!(api.saveText!());
      await sleep(600);
      const back = api.getTimeline().clips[1]?.match;
      ok('the match is saved and opened again', !!back && Math.abs(back.gain - m.gain) < 1e-6 && back.to === m.to, back);
    }

    // Two real cameras: a GoPro Max 2 360 lap and a HERO clip.
    const maxFile = all.find((f) => f.endsWith('GS010083.360'));
    if (maxFile) {
      const mx = await getMedia(maxFile);
      const C: TimelineClip = { ...newClip(mx.path, mx.durationUs, true), inUs: 2 * S, outUs: 12 * S };
      const t2 = addClip(addClip(emptyTimeline(), A), C);
      const m2 = (await matchClips(t2, [C.id], A.id)).get(C.id);
      if (!m2) ok('a 360 clip matches a regular one', false, 'no match');
      else {
        const [pa, pc, pcm] = await Promise.all([clipPixels(t2, A, true), clipPixels(t2, C, true), clipPixels(t2, { ...C, match: m2 }, true)]);
        const d0 = lookDistance(pc, pa), d1 = lookDistance(pcm, pa);
        ok('a 360 clip matches a regular one', d1 < d0 * 0.6, { before: +d0.toFixed(3), after: +d1.toFixed(3), m: m2 });
      }
    }

    // The Color panel: match the second clip to the first.
    api.setTimeline(tl(B));
    api.player.seek(10 * S);
    await sleep(500);
    const has = await openSection('color', 'Shot match');
    const sel = $('[data-section="Shot match"] select') as HTMLSelectElement | null;
    const btn = $('[data-shot-match]');
    ok('the Color panel has Shot match', has && !!sel && !!btn, { has, sel: !!sel, btn: !!btn });
    if (sel && btn) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, A.id);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(150);
      await clickAt(btn);
      const done = await until(() => !!api.getTimeline().clips[1]?.match, 30_000);
      await sleep(400);
      ok('Match in the panel matches the clip', done && !!$('[data-shot-match-to]')?.textContent?.includes('Clip 1'), $('[data-shot-match-to]')?.textContent);
      const prefs = getPrefs(), theme = prefs.theme;
      for (const mode of ['light', 'dark'] as const) { setTheme({ ...theme, mode }); await sleep(300); await ace.capture(`match-${mode}`); }
      setTheme(theme);
    }
  }

  // --- Voice cleanup -------------------------------------------------------------------------------------
  {
    const clean = await speech48();
    if (!clean) ok('speech fixture (scripts/make-speech-fixture.sh)', false, 'missing fixtures/synthetic/speech.wav');
    else {
      const path = await noisyClip(clean);
      const media = await getMedia(path);
      // Clean it from scratch each run.
      const stored = await ace.voicePath(path, 'v1');
      if (stored.exists) await ace.discardFile(stored.path);
      const t0 = performance.now();
      let err = '';
      await cleanVoice(path).catch((e) => { err = String(e); });
      const ms = performance.now() - t0;
      const seconds = clipSound(media)?.seconds ?? 0;
      const st = voiceState(path);
      ok('a clip’s voice is cleaned up', st.state === 'ready' && !err, { err, state: st.state, seconds: +seconds.toFixed(1), ms: Math.round(ms), modelMs: Math.round(voiceStats.ms), workers: voiceStats.workers });
      ok('faster than the sound plays', seconds / (ms / 1000) > 1.5, { all: `${(seconds / (ms / 1000)).toFixed(1)}× real time`, model: `${(seconds / (voiceStats.ms / 1000)).toFixed(1)}× per worker` });
      const again = performance.now();
      await cleanVoice(path);
      ok('and only once', performance.now() - again < 1000, Math.round(performance.now() - again));

      const len = Math.min(media.durationUs, Math.round(clean.duration * S));
      const clip = (amount: number): Timeline => {
        const c = newClip(path, media.durationUs, false);
        return addClip(emptyTimeline(), { ...c, outUs: len, sound: amount ? { low: 0, mid: 0, high: 0, lowCut: 0, comp: 'off', wind: 0, clean: amount } : undefined });
      };
      const mix = async (amount: number) => (await mixTimeline(clip(amount), len))!.getChannelData(0);
      const [raw, full, half] = [await mix(0), await mix(1), await mix(0.5)];
      // (The file's sound is a little late against the speech it was made from: the AAC encoder's
      // start-up. Line the speech up with the sound as recorded, then compare.)
      const at = Math.round(0.5 * VOICE_RATE);
      const shift = lag(raw, clean.getChannelData(0), at, 3 * VOICE_RATE);
      const ref = new Float32Array(raw.length);
      ref.set(clean.getChannelData(0).subarray(Math.max(0, -shift)).subarray(0, ref.length - Math.max(0, shift)), Math.max(0, shift));
      const n = Math.min(raw.length, ref.length);
      const s0 = sdr(raw, ref, 0, n), s1 = sdr(full, ref, 0, n), sh = sdr(half, ref, 0, n);
      ok('the voice comes through clearer', s1 - s0 > 6, { before: +s0.toFixed(1), after: +s1.toFixed(1), half: +sh.toFixed(1) });
      const p0 = pauseDb(raw, ref), p1 = pauseDb(full, ref), ph = pauseDb(half, ref);
      ok('the noise between words goes', p0 - p1 > 15, { before: +p0.toFixed(1), after: +p1.toFixed(1) });
      ok('half the amount lets some of the ride back', p0 - ph > 3 && p0 - ph < 10, +(p0 - ph).toFixed(1));
      // Lined up with the picture: the cleaned voice isn't late.
      const late = lag(full, raw, at, 3 * VOICE_RATE, 480);
      ok('the cleaned voice is lined up with the picture', Math.abs(late) <= 48, { late, recordedShift: shift });
      const base = clipSound(media)!;
      ok('playback hears the cleaned sound', voicedSound(base, path, 0.8).key !== path && voicedSound(base, path, 0).key === path);
      ok('voice cleanup is a Pro feature', proUses(clip(1)).some((u) => u.feature === 'voiceClean'));
      const models = await ace.modelsList();
      ok('the voice model is listed', models.some((x) => x.id === 'deepfilternet3' && x.state === 'ready'), models.map((x) => `${x.id}:${x.state}`));

      // Sound tools.
      api.setTimeline(clip(0.8));
      api.player.seek(1 * S);
      await sleep(500);
      const has = await openSection('clip', 'Sound tools');
      ok('Sound tools has Voice cleanup, ready', has && !!$('[data-voice-clean]') && (await until(() => !!$('[data-voice-state="ready"]'), 3000)), { has, block: !!$('[data-voice-clean]'), state: $('[data-voice-state]')?.dataset.voiceState });
      const prefs = getPrefs(), theme = prefs.theme;
      for (const mode of ['light', 'dark'] as const) { setTheme({ ...theme, mode }); await sleep(300); await ace.capture(`voice-${mode}`); }
      setTheme(theme);
      const saved = api.saveText!();
      await api.restore!(saved);
      await sleep(500);
      ok('the amount is saved with the project', api.getTimeline().clips[0]?.sound?.clean === 0.8, api.getTimeline().clips[0]?.sound);

      // Wind cleanup: the same cleaned sound, used only on the low band where wind lives.
      const windTl = (amount: number): Timeline => {
        const c = newClip(path, media.durationUs, false);
        return addClip(emptyTimeline(), { ...c, outUs: len, sound: { low: 0, mid: 0, high: 0, lowCut: 0, comp: 'off', wind: 0, windClean: amount } });
      };
      const tw = performance.now();
      const windy = (await mixTimeline(windTl(1), len))!;
      const windMs = performance.now() - tw;
      const rawBuf = (await mixTimeline(clip(0), len))!;
      const wL = windy.getChannelData(0), wR = windy.getChannelData(1), rL = rawBuf.getChannelData(0);
      // (Below the voice and the engine it's all wind; above, it should do what voice cleanup does
      // at 80%: wind cleanup's 100% is 80% of the full effect, WIND_CLEAN.top.)
      const drop = (x: Float32Array, f: number, t: number) => bandDb(rL, f, t) - bandDb(x, f, t);
      const voice80 = await mix(WIND_CLEAN.top);
      const rumble = drop(wL, 30, 80), like = [[80, 200], [200, 600], [600, 1200]].map(([f, t]) => +(drop(wL, f!, t!) - drop(voice80, f!, t!)).toFixed(1));
      const highKeep = drop(wL, 4000, 9000);
      ok('wind cleanup takes the wind out', rumble > 10 && like.every((d) => Math.abs(d) < 2), { rumble: +rumble.toFixed(1), againstVoiceCleanup: like, ms: Math.round(windMs) });
      ok('and keeps the rest of the ride', Math.abs(highKeep) < 1, +highKeep.toFixed(2));
      ok('and keeps the stereo', wL.some((v, i) => Math.abs(v - wR[i]!) > 1e-3));
      const wp = pauseDb(wL, ref), rp = pauseDb(rL, ref), vp = pauseDb(full, ref);
      ok('wind cleanup takes less out than voice cleanup', rp - wp > 3 && wp - vp > 3, { raw: +rp.toFixed(1), wind: +wp.toFixed(1), voice: +vp.toFixed(1) });
      ok('playback hears the wind cleanup', voicedSound(base, path, windTl(1).clips[0]!.sound).key.includes('|wind:'));
      ok('wind cleanup is a Pro feature', proUses(windTl(1)).some((u) => u.feature === 'voiceClean'));
      api.setTimeline(windTl(1));
      await sleep(500);
      ok('Sound tools has Wind cleanup, ready', !!$('[data-wind-clean] [data-voice-state="ready"]') || (await until(() => !!$('[data-wind-clean] [data-voice-state="ready"]'), 3000)));
      api.setTimeline(clip(0));
      await sleep(400);
      [...document.querySelectorAll<HTMLButtonElement>('.chips button')].find((b) => b.textContent === 'Windy ride')?.click();
      await sleep(300);
      ok('the Windy ride preset uses wind cleanup', (api.getTimeline().clips[0]?.sound?.windClean ?? 0) > 0 && !api.getTimeline().clips[0]?.sound?.wind, api.getTimeline().clips[0]?.sound);
    }
  }
  return { ...out, fails };
}

/** Average level of a band (Hz) over a stretch of 48 kHz sound, dB. */
function bandDb(x: Float32Array, from: number, to: number): number {
  const N = 8192, re = new Float32Array(N), im = new Float32Array(N);
  let e = 0, frames = 0;
  for (let a = 0; a + N <= x.length; a += N) {
    for (let i = 0; i < N; i++) re[i] = x[a + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    im.fill(0);
    fftInPlace(re, im);
    for (let k = Math.round((from * N) / 48000); k <= Math.round((to * N) / 48000); k++) e += re[k]! ** 2 + im[k]! ** 2;
    frames++;
  }
  return 10 * Math.log10(e / Math.max(1, frames) + 1e-20);
}

/** How much voice cleanup at `amount` took off between words, and how much clearer the voice is (dB), against the sound as recorded (for the walkthrough). */
export async function voiceGain(clean: AudioBuffer, path: string, media: Media, amount: number): Promise<{ quieter: number; clearer: number }> {
  const len = Math.min(media.durationUs, Math.round(clean.duration * S));
  const clip = (a: number): Timeline => {
    const c = newClip(path, media.durationUs, false);
    return addClip(emptyTimeline(), { ...c, outUs: len, sound: a ? { low: 0, mid: 0, high: 0, lowCut: 0, comp: 'off', wind: 0, clean: a } : undefined });
  };
  const raw = (await mixTimeline(clip(0), len))!.getChannelData(0), done = (await mixTimeline(clip(amount), len))!.getChannelData(0);
  const at = Math.round(0.5 * VOICE_RATE);
  const shift = lag(raw, clean.getChannelData(0), at, 3 * VOICE_RATE);
  const ref = new Float32Array(raw.length);
  ref.set(clean.getChannelData(0).subarray(Math.max(0, -shift)).subarray(0, ref.length - Math.max(0, shift)), Math.max(0, shift));
  const n = Math.min(raw.length, ref.length);
  return { quieter: pauseDb(raw, ref) - pauseDb(done, ref), clearer: sdr(done, ref, 0, n) - sdr(raw, ref, 0, n) };
}
