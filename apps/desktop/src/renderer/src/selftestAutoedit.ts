// Auto edit and music fit (milestone 6): a real pump-track lap with known jumps and a 120 BPM song.
// The builder on its own (length, beats, jumps, music end), then the same through the dialog, as a
// rider would: it opens as a new project.

import { addClip, applyMusicFit, clipStarts, emptyTimeline, fitEndUs, fitMusic, fittedBeats, localAt, lookAt, newAudioClip, newClip, timelineDuration } from '@ace/project';
import { ace } from './api';
import { buildAutoEdit } from './autoEditRun';
import { getMedia, loadMusic } from './media';
import { analyseBeats, beatsOf } from './musicBeats';
import type { EditorApi } from './selftest';
import { sleep } from './sleep';

const S = 1e6;
const $ = (q: string) => document.querySelector<HTMLElement>(q);

export async function autoEditCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };
  const all = await ace.listFixtures();
  const lap = all.find((f) => f.endsWith('GS010083.360'))!, other = all.find((f) => f.endsWith('GS010120.360'))!;
  const song = `${(await ace.info()).fixtures}/synthetic/beats-120.wav`;
  const [m1, m2, music] = await Promise.all([getMedia(lap), getMedia(other), loadMusic(song)]);
  analyseBeats(song);
  for (const t0 = performance.now(); !beatsOf(song) && performance.now() - t0 < 20_000;) await sleep(100);
  const grid = beatsOf(song)!;
  ok('the song’s beats are found', !!grid && grid.downbeats.length > 4, { bpm: grid?.bpm, bars: grid?.bars?.length });

  // --- Music fit on its own -------------------------------------------------------------------
  // (The song is 12 bars: 18 s keeps its first and last 4 and drops some in between.)
  for (const target of [18, Math.round(music.durationUs / S * 1.6)]) {
    const fit = fitMusic(grid, music.durationUs, target * S);
    const a = newAudioClip(song, music.durationUs, S);
    const tl = applyMusicFit({ ...emptyTimeline(), audio: [a] }, a.id, fit, 4);
    const end = fitEndUs(tl, tl.audio[0]!);
    ok(`music fits ${target} s, joined at bar lines`, Math.abs(end - (target + 1) * S) < 2000 && fit.mode === 'bars' && Math.abs(fit.speed - 1) <= 0.03,
      { pieces: tl.audio.length, speed: +fit.speed.toFixed(4), endS: end / S });
  }

  // --- The builder ------------------------------------------------------------------------------
  const jumps = m1.telemetry.jumps({});
  ok('the lap has jumps to find', jumps.length >= 3, jumps.length);
  const t0 = performance.now();
  const r = await buildAutoEdit(
    { paths: [lap, other], musicPath: song, length: 20 * S, framing: '9:16', pace: 'normal', use: { jumps: true, hilights: true, speed: true, g: true, loud: false }, slowJumps: true, follow: true, viewFov: 120 },
    (p) => newClip(p, p === lap ? m1.durationUs : m2.durationUs, true), () => {}, new AbortController().signal,
  );
  const ms = Math.round(performance.now() - t0);
  const tl = r.timeline, dur = timelineDuration(tl);
  ok('the edit is as long as asked (to a frame)', Math.abs(dur - 20 * S) < S / 30, { s: dur / S, cuts: tl.clips.length, ms });
  ok('the music ends with the edit', tl.audio.length > 0 && Math.abs(fitEndUs(tl, tl.audio[0]!) - dur) < 50_000, tl.audio.length && fitEndUs(tl, tl.audio[0]!) / S);
  const fit = fitMusic(grid, music.durationUs, 20 * S);
  const beats = [0, ...fittedBeats(fit, grid)];
  const starts = clipStarts(tl);
  const offBeat = starts.map((t) => Math.min(...beats.map((b) => Math.abs(b - t))));
  ok('every cut starts on a beat', Math.max(...offBeat) < 10_000, offBeat.map((x) => Math.round(x / 1000)));
  const jumpCuts = r.cuts.filter((c) => c.kind === 'jump');
  ok('jumps are picked first', jumpCuts.length >= Math.min(3, jumps.length) && jumpCuts.every((c) => jumps.some((j) => j.endUs === c.landingUs)), { jumps: jumpCuts.length, summary: r.summary });
  const landings = jumpCuts.map((c) => {
    const at = c.atUs + localAt({ ...c, speed: 1 }, c.landingUs!);
    return Math.round(Math.min(...beats.map((b) => Math.abs(b - at))) / 1000);
  });
  ok('each landing falls on a beat', landings.every((x) => x < 10), landings);
  ok('jumps are slowed down', jumpCuts.every((c) => c.speedKeys?.some((k) => k.speed < 1)));
  ok('360 clips follow the riding', tl.clips.some((c) => c.smartReframed), tl.clips.map((c) => c.smartReframed ?? false));
  // The view width is the clip's own, the same on every clip; smart reframe's keyframes only turn the view.
  const fovs = tl.clips.map((c) => [c.look.fov, ...[100e3, 400e3, 900e3].map((f) => lookAt(c.keyframes, c.look, c.inUs + f * (c.outUs - c.inUs) / 1e6).fov)]);
  ok('every clip has the chosen view width, never keyframed', fovs.every((f) => f.every((x) => x === 120)), fovs);
  ok('cuts keep ride order', r.cuts.every((c, i) => i === 0 || r.cuts[i - 1]!.key !== c.key || r.cuts[i - 1]!.outUs <= c.inUs));

  // --- Through the dialog ---------------------------------------------------------------------
  await api.importPaths([lap]);
  const base = { ...addClip(emptyTimeline(), newClip(lap, m1.durationUs, true)), audio: [newAudioClip(song, music.durationUs, 0)] };
  api.setTimeline(base);
  await sleep(300);
  api.run!('autoEdit');
  for (const t = performance.now(); !$('.auto-edit-dialog') && performance.now() - t < 3000;) await sleep(50);
  ok('Auto edit opens', !!$('.auto-edit-dialog'));
  const pick = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.auto-edit-dialog .seg button, .auto-edit-dialog button')].find((b) => b.textContent?.trim() === label);
  pick('30 s')?.click();
  await sleep(100);
  pick('Make the edit')?.click();
  // The open edit was never saved: it asks first, as New project does. Don't save it.
  let asked = false;
  for (const t = performance.now(); $('.auto-edit-dialog') && performance.now() - t < 120_000;) {
    const no = [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Don’t save');
    if (no) { asked = true; no.click(); }
    await sleep(200);
  }
  ok('it asks before leaving an unsaved edit', asked);
  await sleep(500);
  const made = api.getTimeline();
  const madeDur = timelineDuration(made);
  ok('the dialog makes a new edit with music', !$('.auto-edit-dialog') && made.clips.length > 2 && made.audio.length > 0, { clips: made.clips.length, s: madeDur / S, error: $('.auto-edit-dialog .error-text')?.textContent });
  // The lap is 25 s with a little standing at the start: the edit can't be longer than its riding.
  ok('and it ends with its music', made.audio.length > 0 && Math.abs(fitEndUs(made, made.audio[0]!) - madeDur) < 50_000);
  const saved = api.saveText?.() ?? '';
  ok('it was saved as a project of its own', (await ace.projectsList()).some((p) => /auto edit/.test(p.name)), saved.length);

  // It plays.
  api.player.seek(0);
  api.player.play();
  await sleep(1500);
  const played = api.player.time;
  api.player.pause();
  ok('it plays', played > 0.8 * S, played / S);

  return { ...out, fails };
}
