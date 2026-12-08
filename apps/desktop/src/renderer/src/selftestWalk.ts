// The walkthrough ("Try new features.command" in the repository): the app shows, on screen and step
// by step, each feature that isn't in a beta yet, doing what a rider would (a pointer moves to each
// control and clicks it, a caption says what's happening), checks each result, and ends with a
// list of what worked. Run hidden (scripts/selftest.sh walk) it does the same quickly, as a check.
//
// Each feature has `release: '0.1.0-beta.33'` until a beta has it: scripts/release-prep.sh then writes the
// version there, so the walkthrough only shows what's new. `--selftest-all=1` shows every feature.
// A new feature adds its walkthrough here, with release 'next', in the same change.

import { addClip, emptyTimeline, lookAt, lookDistance, newAudioClip, newClip, newGaugeOverlay, pathKeyframes, reframeBefore, timelineDuration, type Timeline, type TimelineClip } from '@ace/project';
import { ace } from './api';
import { getMedia, type Media } from './media';
import type { EditorApi } from './selftest';
import { speechClip } from './selftestAi';
import { noisyClip, speech48, voiceGain } from './selftestMatch';
import { clipPixels } from './shotMatchRun';
import { sleep } from './sleep';
import { voiceState } from './voiceClean';
import { getTile } from './mapTiles';
import { trailImage, warmTrailImage } from './mapTrails';
import { mapView, visibleTiles } from './mapLayout';

const S = 1e6;
const $ = (q: string, root: ParentNode = document) => root.querySelector<HTMLElement>(q);

interface Check { name: string; pass: boolean; info?: unknown }
interface Feature { name: string; release: string; run(w: Walk): Promise<void> }

/** The pointer, the caption and the checks of one walkthrough. */
class Walk {
  checks: Check[] = [];
  private caption: HTMLDivElement;
  private pointer: HTMLDivElement;
  constructor(public api: EditorApi, public watching: boolean) {
    this.caption = Object.assign(document.createElement('div'), { className: 'walk-caption' });
    this.pointer = Object.assign(document.createElement('div'), { className: 'walk-pointer' });
    const style = document.createElement('style');
    style.textContent = `
      .walk-caption { position: fixed; left: 50%; top: 14px; transform: translateX(-50%); z-index: 100000; max-width: min(760px, 80vw);
        padding: 12px 18px; border-radius: var(--radius); background: var(--accent); color: var(--on-accent); font: 600 15px/1.35 var(--font);
        box-shadow: var(--shadow); pointer-events: none; text-align: center; }
      .walk-caption:empty { display: none; }
      .walk-caption small { display: block; font-weight: 500; opacity: 0.85; margin-top: 2px; }
      .walk-pointer { position: fixed; left: 0; top: 0; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%; z-index: 100001;
        border: 3px solid var(--accent); background: var(--accent-soft); pointer-events: none; transition: left 0.6s ease, top 0.6s ease, transform 0.15s; }
      .walk-pointer.down { transform: scale(0.7); }
      .walk-summary { position: fixed; inset: 0; z-index: 100002; display: grid; place-items: center; background: rgb(0 0 0 / 0.35); }
      .walk-summary > div { width: min(640px, 90vw); max-height: 80vh; overflow: auto; padding: 22px 26px; border-radius: var(--radius);
        background: var(--panel); color: var(--text); font: 14px/1.45 var(--font); box-shadow: var(--shadow); }
      .walk-summary h2 { margin: 0 0 4px; font-size: 20px; }
      .walk-summary h3 { margin: 16px 0 4px; font-size: 15px; }
      .walk-summary li { list-style: none; margin: 2px 0; }
      .walk-summary ul { padding: 0; margin: 0; }
      .walk-summary .pass { color: var(--ok); } .walk-summary .fail { color: var(--error); }
      .walk-summary .info { color: var(--muted); font-size: 12px; }
      .walk-summary button { margin-top: 18px; }`;
    document.head.append(style);
    document.body.append(this.caption, this.pointer);
    this.pointer.style.left = `${innerWidth / 2}px`;
    this.pointer.style.top = `${innerHeight / 2}px`;
    if (!watching) this.pointer.style.transition = 'none';
  }
  /** Waits; quickly when nobody is watching. */
  wait(ms: number) { return sleep(this.watching ? ms : Math.min(ms, 120)); }
  async until(f: () => boolean, ms = 5000) { for (const t = performance.now(); !f() && performance.now() - t < ms;) await sleep(50); return f(); }
  async say(text: string, more = '', ms = 2600) {
    this.caption.textContent = text;
    if (more) this.caption.append(Object.assign(document.createElement('small'), { textContent: more }));
    await this.wait(ms);
  }
  check(name: string, pass: boolean, info?: unknown) { this.checks.push({ name, pass, info }); return pass; }
  clip(id: string) { return this.api.getTimeline().clips.find((c) => c.id === id); }
  async media(name: string): Promise<Media | null> {
    const f = (await ace.listFixtures()).find((x) => x.endsWith(name));
    return f ? getMedia(f) : null;
  }
  /** Moves the pointer onto an element. */
  async point(el: Element) {
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    this.pointer.style.left = `${r.left + r.width / 2}px`;
    this.pointer.style.top = `${r.top + r.height / 2}px`;
    await this.wait(750);
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }
  /** Clicks a point of the preview, as a fraction across and down it (to pick an overlay). */
  async clickAt(fx: number, fy: number) {
    const c = document.querySelector<HTMLCanvasElement>('canvas.overlay-layer');
    if (!c) return false;
    const r = c.getBoundingClientRect();
    const p = { x: Math.round(r.left + r.width * fx), y: Math.round(r.top + r.height * fy) };
    this.pointer.style.left = `${p.x}px`;
    this.pointer.style.top = `${p.y}px`;
    await this.wait(350);
    this.pointer.classList.add('down');
    await ace.selftestInput({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 });
    await ace.selftestInput({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
    await sleep(120);
    this.pointer.classList.remove('down');
    await this.wait(500);
    return true;
  }
  /** Clicks it, with the real mouse. */
  async click(el: Element | null | undefined) {
    if (!el) return false;
    const p = await this.point(el);
    this.pointer.classList.add('down');
    await ace.selftestInput({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 });
    await ace.selftestInput({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
    await sleep(120);
    this.pointer.classList.remove('down');
    await this.wait(500);
    return true;
  }
  button(text: string, root: ParentNode = document) {
    return [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text && !b.disabled);
  }
  /** Shows a section of a panel (opening the panel and the section) and returns it. */
  async section(title: string): Promise<HTMLElement | null> {
    const q = `[data-section="${title}"]`;
    if (!$(q)) {
      for (const tab of document.querySelectorAll<HTMLElement>('.dock-tab[data-panel]')) {
        tab.click();
        await sleep(250);
        if ($(q)) { await this.point(tab); break; }
      }
    }
    const sec = $(q);
    if (!sec) return null;
    const h = $('.section-toggle', sec);
    if (h && h.getAttribute('aria-expanded') !== 'true') await this.click(h);
    sec.scrollIntoView({ block: 'start' });
    await this.wait(400);
    return $(q);
  }
  /** Sets a slider (by its name) inside `root`, as if dragged there. */
  async slide(root: ParentNode | null, label: string, value: number) {
    const input = root?.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${label}"]`);
    if (!input) return false;
    await this.point(input);
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    // In a few steps, so it's seen moving.
    const from = Number(input.value), steps = this.watching ? 8 : 1;
    for (let i = 1; i <= steps; i++) {
      set.call(input, String(from + ((value - from) * i) / steps));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(this.watching ? 60 : 0);
    }
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await this.wait(500);
    return true;
  }
  async choose(select: HTMLSelectElement | null, value: string) {
    if (!select) return false;
    await this.point(select);
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await this.wait(500);
    return true;
  }
  /** Plays from `fromUs` for a while (only a moment when nobody is watching). */
  async play(fromUs: number, seconds: number) {
    this.api.player.seek(fromUs);
    await sleep(300);
    this.api.player.play();
    await this.wait(seconds * 1000);
    this.api.player.pause();
    await sleep(200);
  }
  end() { this.caption.remove(); this.pointer.remove(); }
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

// --- The features ----------------------------------------------------------------------------------------

const FEATURES: Feature[] = [
  {
    name: 'Real map under the GPS gauge',
    release: '0.1.0-beta.33',
    async run(w) {
      const ride = await w.media('GS010004.360');
      if (!w.check('the GPS ride is there (fixtures/max2/GS010004.360)', !!ride?.telemetry.hasGps)) return;
      await w.api.importPaths([ride!.path]);
      const len = Math.min(ride!.durationUs, 300 * S);
      const clip: TimelineClip = { ...newClip(ride!.path, ride!.durationUs, true), outUs: len };
      const o = { ...newGaugeOverlay('map', 0, len), x: 0.78, y: 0.72, size: 0.36 };
      w.api.setTimeline({ ...addClip(emptyTimeline(), clip), overlays: [o] });
      w.api.player.seek(150 * S);
      await w.say('A real map', 'The GPS gauge now shows a real trail and street map of where you rode, on top of the video, with the route and the part already ridden in colour.', 3200);
      void warmTrailImage(ride!.telemetry.geo, o.size * 720);
      const arrived = await w.until(() => !!trailImage(ride!.telemetry.geo, o.size * 720), 45_000);
      w.check('the trail map of the ride is drawn', arrived);
      await w.wait(900);
      await w.clickAt(o.x, o.y);
      const look = () => document.querySelector<HTMLElement>('[data-section="Look"]');
      if (!w.check('the map gauge opens its Look section', !!(await w.section('Look')))) return;
      const pick = (label: string) => [...(look()?.querySelectorAll<HTMLButtonElement>('.seg button') ?? [])].find((b) => b.textContent?.trim() === label);
      await w.say('Trails, satellite or none', 'Trails is a map from OpenStreetMap, with no account. Satellite shows pictures of the ground. None keeps just the route, for working offline.', 2600);
      await w.click(pick('Satellite'));
      w.check('Satellite is chosen', (w.api.getTimeline().overlays[0]?.basemap ?? 'satellite') === 'satellite', w.api.getTimeline().overlays[0]?.basemap);
      const tiles = () => { const v = mapView(ride!.telemetry.geo, o.size * 720); return v ? visibleTiles(v) : []; };
      w.check('satellite pictures arrive', await w.until(() => tiles().some((t) => getTile('satellite', t)), 30_000), { tiles: tiles().length });
      await w.wait(1400);
      await w.click(pick('None'));
      w.check('None keeps just the route, for working offline', w.api.getTimeline().overlays[0]?.basemap === 'none', w.api.getTimeline().overlays[0]?.basemap);
      await w.wait(1200);
      await w.click(pick('Trails'));
      w.check('Trails brings the trail map back', w.api.getTimeline().overlays[0]?.basemap === 'trails', w.api.getTimeline().overlays[0]?.basemap);
      await w.wait(1200);
      await w.say('The credit', 'The small print on the map credits the map data, as its terms ask.', 1800);
      await w.play(150 * S, 4);
      await ace.capture('walk-map');
    },
  },
  {
    name: 'Lean angle and camera tilt',
    release: 'next',
    async run(w) {
      const ride = await w.media('GS010004.360');
      if (!w.check('the GPS ride is there (fixtures/max2/GS010004.360)', !!ride?.telemetry.hasGps)) return;
      await w.api.importPaths([ride!.path]);
      const len = ride!.durationUs;
      const lean = { ...newGaugeOverlay('lean', 0, len), x: 0.27, y: 0.68, size: 0.24 };
      const tilt = { ...newGaugeOverlay('tilt', 0, len), x: 0.73, y: 0.68, size: 0.24 };
      w.api.setTimeline({ ...addClip(emptyTimeline(), newClip(ride!.path, len, true)), overlays: [lean, tilt] });
      const range = ride!.telemetry.gpsRange!;
      let at = range[0], best = 0;
      for (let t = range[0]; t < range[1]; t += S) {
        const v = ride!.telemetry.leanAt(t);
        if (Number.isFinite(v) && Math.abs(v) > best) { best = Math.abs(v); at = t; }
      }
      w.api.player.seek(at);
      await w.wait(600);
      w.check('the ride has a lean to show', best > 5, { deg: +best.toFixed(1), at: +(at / S).toFixed(1) });
      w.check('the lean gauge has a reading', Number.isFinite(ride!.telemetry.leanAt(at)));
      w.check('the camera tilt gauge has a reading', Number.isFinite(ride!.telemetry.tiltAt(at)));
      await w.say('Lean angle', 'How far the bike is leaning, from the GPS track: speed and how fast the direction changes. It works whatever the camera mount.', 3000);
      await w.clickAt(lean.x, lean.y);
      w.check('the lean gauge opens its Look section', !!(await w.section('Look')));
      await w.say('Biggest left and right', 'The small line under the angle keeps the biggest lean each way on the ride.', 2200);
      await w.clickAt(tilt.x, tilt.y);
      w.check('the camera tilt gauge opens its Look section', !!(await w.section('Look')));
      await w.say('Camera tilt', 'How far the camera itself is tilted from level, from its motion sensor. On a helmet mount that is your head, not the bike.', 3000);
      await w.play(at, 4);
      await ace.capture('walk-lean');
    },
  },
  {
    name: 'Shot match',
    release: '0.1.0-beta.33',
    async run(w) {
      const gx = await w.media('GX010133.MP4');
      if (!w.check('the test clip is there (fixtures/max2/GX010133.MP4)', !!gx)) return;
      await w.api.importPaths([gx!.path]);
      const A: TimelineClip = { ...newClip(gx!.path, gx!.durationUs, false), inUs: 0, outUs: 6 * S };
      const B0: TimelineClip = { ...newClip(gx!.path, gx!.durationUs, false), inUs: 0, outUs: 6 * S };
      const B: TimelineClip = { ...B0, look: { ...B0.look, grade: { ...B0.look.grade, temperature: 0.5, tint: 0.15, exposure: -0.6, contrast: -0.35, saturation: -0.35 } } };
      const tl: Timeline = addClip(addClip(emptyTimeline(), A), B);
      w.api.setTimeline(tl);
      w.api.player.seek(2 * S);
      await w.say('Shot match', 'Two clips of the same ride. This is clip 1…', 2500);
      w.api.player.seek(8 * S);
      await w.say('Shot match', '…and clip 2 looks like it came from another camera: warmer, darker and duller.', 3000);
      const sec = await w.section('Shot match');
      if (!w.check('Color has a Shot match section', !!sec)) return;
      await w.say('Shot match', 'Matching clip 2 to clip 1: pick clip 1, then press Match.', 1200);
      await w.choose($('select', sec!) as HTMLSelectElement, A.id);
      await w.click($('[data-shot-match]', sec!));
      const done = await w.until(() => !!w.clip(B.id)?.match, 30_000);
      if (!w.check('pressing Match matches clip 2', done)) return;
      const matched = w.clip(B.id)!;
      const [pa, pb, pm] = await Promise.all([clipPixels(tl, A, true), clipPixels(tl, B, true), clipPixels(w.api.getTimeline(), matched, true)]);
      const before = lookDistance(pb, pa), after = lookDistance(pm, pa);
      w.check('clip 2 now looks like clip 1', after < before * 0.5, `${pct(1 - after / before)} closer in colour and brightness`);
      await w.say('Matched', `Clip 2 is now ${pct(1 - after / before)} closer to clip 1 in colour and brightness. Watch the cut between them.`, 1500);
      await w.play(4 * S, 4);

      w.api.player.seek(8 * S);
      await w.wait(400);
      const sec2 = await w.section('Shot match');
      await w.say('Strength', 'Half strength: in between.', 600);
      await w.slide(sec2, 'Strength', 0.5);
      w.check('Strength sets how much is used', Math.abs((w.clip(B.id)?.match?.mix ?? 1) - 0.5) < 0.02, w.clip(B.id)?.match?.mix);
      await w.wait(1500);
      await w.slide(sec2, 'Strength', 1);
      await w.say('The switch', 'Off shows the clip without the match, on brings it back.', 600);
      const sw = $('.slider-toggle', sec2!);
      await w.click(sw);
      w.check('the switch turns it off', !!w.clip(B.id)?.off?.includes('match'), w.clip(B.id)?.off);
      await w.wait(1500);
      await w.click($('.slider-toggle', sec2!));
      w.check('and on again', !w.clip(B.id)?.off?.includes('match'), w.clip(B.id)?.off);
      await w.wait(1200);

      await w.say('Remove', 'Remove takes the match off.', 600);
      await w.click(w.button('Remove', sec2!));
      w.check('Remove takes it off', !w.clip(B.id)?.match);
      await w.wait(1200);
      await w.say('Match all clips to this one', 'From clip 1: every other clip is matched to it in one go.', 600);
      w.api.player.seek(2 * S);
      await w.wait(600);
      const sec3 = await w.section('Shot match');
      await w.click($('[data-shot-match-all]', sec3!));
      w.check('Match all clips to this one matches clip 2', await w.until(() => !!w.clip(B.id)?.match, 30_000));
      await w.play(4 * S, 3);
    },
  },
  {
    name: 'Voice cleanup',
    release: '0.1.0-beta.33',
    async run(w) {
      const clean = await speech48();
      if (!w.check('the speech test file is there (scripts/make-speech-fixture.sh makes it)', !!clean)) return;
      await w.say('Voice cleanup', 'Making a test clip: someone talking on a ride, under wind and an engine…', 500);
      const path = await noisyClip(clean!);
      const media = await getMedia(path);
      // Cleaned from scratch, so the cleaning is seen.
      const stored = await ace.voicePath(path, 'v1');
      if (stored.exists) await ace.discardFile(stored.path);
      const len = Math.min(media.durationUs, Math.round(clean!.duration * S));
      const c = { ...newClip(path, media.durationUs, false), outUs: len };
      w.api.setTimeline(addClip(emptyTimeline(), c));
      await w.say('Voice cleanup', 'Listen to it as it was recorded.', 300);
      await w.play(0, 6);
      const sec = await w.section('Sound tools');
      const block = sec && $('[data-voice-clean]', sec);
      if (!w.check('Sound tools has Voice cleanup', !!block)) return;
      await w.say('Voice cleanup at 100%', 'The first time, the file is cleaned on this computer (and the voice model downloads once).', 300);
      await w.slide(block, 'Voice cleanup', 1);
      const ready = await w.until(() => voiceState(path).state === 'ready', 180_000);
      if (!w.check('the voice is cleaned', ready, voiceState(path))) return;
      const g = await voiceGain(clean!, path, media, 1);
      w.check('the noise between words goes', g.quieter > 15, `${g.quieter.toFixed(0)} dB quieter`);
      w.check('the voice comes through clearer', g.clearer > 6, `${g.clearer.toFixed(0)} dB clearer`);
      await w.say('Cleaned', `The noise between words is ${g.quieter.toFixed(0)} dB quieter and the voice ${g.clearer.toFixed(0)} dB clearer. Listen again.`, 1500);
      await w.play(0, 6);
      await w.say('Voice cleanup at 50%', 'Less lets some of the ride back in.', 300);
      await w.slide($('[data-voice-clean]'), 'Voice cleanup', 0.5);
      w.check('the amount is kept on the clip', w.api.getTimeline().clips[0]?.sound?.clean === 0.5, w.api.getTimeline().clips[0]?.sound?.clean);
      await w.play(0, 6);
    },
  },
  {
    name: 'Wind cleanup (Windy ride)',
    release: '0.1.0-beta.33',
    async run(w) {
      const clean = await speech48();
      if (!w.check('the speech test file is there (scripts/make-speech-fixture.sh makes it)', !!clean)) return;
      await w.say('Wind cleanup', 'The same AI as voice cleanup, used only on the wind: the rest of the ride stays.', 500);
      const path = await noisyClip(clean!);
      const media = await getMedia(path);
      const len = Math.min(media.durationUs, Math.round(clean!.duration * S));
      w.api.setTimeline(addClip(emptyTimeline(), { ...newClip(path, media.durationUs, false), outUs: len }));
      await w.say('Wind cleanup', 'Listen to it as it was recorded.', 300);
      await w.play(0, 6);
      const sec = await w.section('Sound tools');
      await w.say('Windy ride', 'The Windy ride preset now turns on Wind cleanup.', 300);
      await w.click(sec && w.button('Windy ride', sec));
      const fx = w.api.getTimeline().clips[0]?.sound;
      w.check('Windy ride turns on Wind cleanup', (fx?.windClean ?? 0) > 0, fx);
      w.check('Sound tools shows Wind cleanup', !!$('[data-wind-clean]'));
      const ready = await w.until(() => voiceState(path).state === 'ready', 180_000);
      if (!w.check('the sound is cleaned', ready, voiceState(path))) return;
      await w.say('Wind gone', 'The roar is gone; the voice, hiss and stereo are as recorded. Listen again.', 1200);
      await w.play(0, 6);
    },
  },
  {
    name: 'Smart reframe',
    release: '0.1.0-beta.33',
    async run(w) {
      const [m1, m2] = [await w.media('GS010083.360'), await w.media('GS010120.360')];
      if (!w.check('the test rides are there (fixtures/max2/GS010083.360, GS010120.360)', !!m1 && !!m2)) return;
      await w.api.importPaths([m1!.path, m2!.path]);
      const c1: TimelineClip = { ...newClip(m1!.path, m1!.durationUs, true), inUs: 2 * S, outUs: 14 * S };
      const c2: TimelineClip = { ...newClip(m2!.path, m2!.durationUs, true), inUs: 2 * S, outUs: 8 * S };
      w.api.setTimeline({ ...addClip(addClip(emptyTimeline(), c1), c2), framing: '9:16' });
      w.api.player.seek(1 * S);
      await w.say('Smart reframe', 'A 360 ride, for a tall video. Smart reframe points the view where you’re riding.', 1200);
      const sec = await w.section('Smart reframe');
      await w.click(sec && w.button('Smart reframe this clip', sec));
      const done = await w.until(() => !!w.clip(c1.id)?.smartReframed, 120_000);
      const keys = w.clip(c1.id)?.keyframes.length ?? 0;
      if (!w.check('smart reframe makes keyframes', done && keys > 0, keys)) return;
      await w.say('Reframed', `It made ${keys} keyframes that turn the view. Have a look.`, 600);
      await w.play(1 * S, 4);

      const at = (c: TimelineClip, f: number) => lookAt(c.keyframes, c.look, c.inUs + f * (c.outUs - c.inUs));
      w.api.player.seek(3 * S);
      await w.say('One change, the whole clip', 'Changing the field of view once, here. Before, that only changed one of its keyframes.', 600);
      await w.slide(await w.section('Lens'), 'Field of view', 140);
      const after = w.clip(c1.id)!;
      const fovs = [0.05, 0.3, 0.6, 0.95].map((f) => Math.round(at(after, f).fov));
      w.check('the whole clip follows a zoom change', fovs.every((f) => f === 140), fovs);
      await w.say('Done', `The whole clip is now ${fovs[0]}° wide, from start to end.`, 500);
      await w.play(1 * S, 3);

      const yaw0 = at(w.clip(c1.id)!, 0.5).yaw;
      await w.say('Flip view 180°', 'Turns the whole clip round to look the other way. Handy to look back the way you came.', 600);
      const sec2 = await w.section('Smart reframe');
      await w.click(sec2 && w.button('Flip view 180°', sec2));
      const turned = (((at(w.clip(c1.id)!, 0.5).yaw - yaw0) % 360) + 360) % 360;
      w.check('Flip view turns the view round', Math.abs(turned - 180) < 1, Math.round(turned));
      await w.play(1 * S, 3);
      await w.click(sec2 && w.button('Flip view 180°', sec2));
      w.check('and pressing it again turns it back', Math.abs(at(w.clip(c1.id)!, 0.5).yaw - yaw0) < 1e-6);

      await w.say('Use this lens on all clips', 'Gives clip 2 the same 140° view, for its whole length.', 600);
      w.api.player.seek(3 * S);
      await w.wait(400);
      const lens = await w.section('Lens');
      await w.click(lens && w.button('Use this lens on all clips', lens));
      const fov2 = Math.round(w.clip(c2.id)?.look.fov ?? 0);
      w.check('the other 360 clip gets the same view', fov2 === 140, fov2);
      await w.play(11 * S, 3);
    },
  },
  {
    name: 'Auto edit: View',
    release: '0.1.0-beta.33',
    async run(w) {
      const lap = await w.media('GS010083.360');
      const song = `${(await ace.info()).fixtures}/synthetic/beats-120.wav`;
      if (!w.check('the test ride is there (fixtures/max2/GS010083.360)', !!lap)) return;
      await w.api.importPaths([lap!.path]);
      w.api.setTimeline({ ...addClip(emptyTimeline(), newClip(lap!.path, lap!.durationUs, true)), audio: [newAudioClip(song, 24 * S, 0)] });
      await w.say('Auto edit', 'For 360 rides there’s a new View choice: Normal, Wide or Very wide. It starts on Wide.', 600);
      w.api.run!('autoEdit');
      const open = await w.until(() => !!$('.auto-edit-dialog'), 3000);
      if (!w.check('Auto edit opens', open)) return;
      const dialog = $('.auto-edit-dialog')!;
      const viewRow = [...dialog.querySelectorAll<HTMLElement>('.field')].find((f) => f.firstChild?.textContent?.trim() === 'View');
      w.check('it has the View choice, on Wide', !!viewRow && $('.seg button.on', viewRow)?.textContent?.trim() === 'Wide', $('.seg button.on', viewRow ?? dialog)?.textContent);
      await w.click(viewRow && w.button('Very wide', viewRow));
      await w.click(w.button('30 s', dialog));
      await w.say('Auto edit', 'Making the edit, Very wide…', 300);
      await w.click(w.button('Make the edit', dialog));
      for (const t = performance.now(); $('.auto-edit-dialog') && performance.now() - t < 180_000;) {
        const no = w.button('Don’t save');
        if (no) await w.click(no);
        await sleep(200);
      }
      const tl = w.api.getTimeline();
      const is360 = await Promise.all(tl.clips.map(async (c) => (await getMedia(c.mediaPath)).is360));
      const fovs = tl.clips.filter((_, i) => is360[i]).map((c) => [c.look.fov, ...[0.1, 0.5, 0.9].map((f) => lookAt(c.keyframes, c.look, c.inUs + f * (c.outUs - c.inUs)).fov)]);
      if (!w.check('it makes the edit', !$('.auto-edit-dialog') && tl.clips.length > 1, tl.clips.length)) return;
      w.check('every 360 clip is Very wide (150°), not keyframed', fovs.length > 0 && fovs.every((f) => f.every((x) => Math.round(x) === 150)), fovs);
      await w.say('Done', `${tl.clips.length} clips, every 360 one at 150°.`, 300);
      await w.play(0, 6);
    },
  },
  {
    name: 'Smart reframe: zoom and fisheye on every keyframe',
    release: '0.1.0-beta.33',
    async run(w) {
      const lap = await w.media('GS010083.360');
      if (!w.check('the test ride is there (fixtures/max2/GS010083.360)', !!lap)) return;
      await w.api.importPaths([lap!.path]);
      // A clip as smart reframe leaves it: a turning view made of keyframes.
      const c0: TimelineClip = { ...newClip(lap!.path, lap!.durationUs, true), inUs: 0, outUs: 10 * S };
      const path = [{ t: 0, v: -0.4 }, { t: 3 * S, v: 0.3 }, { t: 6 * S, v: -0.2 }, { t: 9 * S, v: 0.4 }];
      const c: TimelineClip = { ...c0, keyframes: pathKeyframes(c0, path, (l, v) => ({ ...l, yaw: v * 120 })), smartReframed: true, reframeBefore: reframeBefore(c0) };
      w.api.setTimeline(addClip(emptyTimeline(), c));
      w.api.player.seek(2 * S);
      const fovs = () => w.clip(c.id)!.keyframes.map((k) => k.look.fov);
      const bends = () => w.clip(c.id)!.keyframes.map((k) => k.look.fisheye);
      const was = fovs();
      await w.say('Smart reframe', 'Besides pan and tilt, you can now widen or tighten every keyframe at once, and add fisheye to all of them.', 3000);
      const sec = await w.section('Smart reframe');
      if (!w.check('Inspector has a Smart reframe section', !!sec)) return;
      await w.say('Field of view, all keyframes', '20° wider at every keyframe.', 600);
      if (!w.check('there is a Field of view slider for all keyframes', await w.slide(sec, 'Field of view, all keyframes', 20))) return;
      w.check('every keyframe is 20° wider', fovs().every((f, i) => Math.abs(f - was[i]! - 20) < 0.01), fovs());
      const shown = (t: number) => { const k = w.clip(c.id)!; return lookAt(k.keyframes, k.look, t * S).fov; };
      w.check('and so is the view all through the clip', [1, 4.5, 8].every((t) => Math.abs(shown(t) - lookAt(c.keyframes, c.look, t * S).fov - 20) < 0.01), [1, 4.5, 8].map(shown));
      await w.play(0, 4);
      const sec2 = await w.section('Smart reframe');
      await w.say('Fisheye, all keyframes', '30% more fisheye at every keyframe.', 600);
      if (!w.check('there is a Fisheye slider for all keyframes', await w.slide(sec2, 'Fisheye, all keyframes', 0.3))) return;
      w.check('every keyframe has 30% more fisheye', bends().every((b) => Math.abs(b - 0.3) < 0.01), bends());
      w.check('the turn of the view is kept', w.clip(c.id)!.keyframes.every((k, i) => Math.abs(k.look.yaw - c.keyframes[i]!.look.yaw) < 1e-6));
      await w.play(0, 4);
      const sec3 = await w.section('Smart reframe');
      await w.say('Back to 0', 'Both at 0 put every keyframe back as it was.', 600);
      await w.slide(sec3, 'Field of view, all keyframes', 0);
      await w.slide(sec3, 'Fisheye, all keyframes', 0);
      w.check('at 0 every keyframe is as it was', fovs().every((f, i) => Math.abs(f - was[i]!) < 1e-6) && bends().every((b) => Math.abs(b) < 1e-6), { fov: fovs(), fisheye: bends() });
    },
  },
  {
    name: 'Text edit',
    release: '0.1.0-beta.33',
    async run(w) {
      const speech = await speechClip();
      if (!w.check('the speech test file is there (scripts/make-speech-fixture.sh makes it)', !!speech)) return;
      const m = await getMedia(speech!);
      await w.api.importPaths([speech!]);
      w.api.setTimeline(addClip(emptyTimeline(), newClip(speech!, m.durationUs, false)));
      await w.say('Text edit', 'A clip of someone talking. Text edit turns what was said into words you can cut.', 2400);
      w.api.run!('textEdit');
      if (!w.check('Text edit opens', await w.until(() => !!$('.text-edit-dialog'), 5000))) return;
      await w.say('Listening', 'It listens to the clip’s own sound the first time, and writes it down.', 600);
      await w.click(w.button('Listen to the clips', $('.text-edit-dialog')!));
      const words = () => [...document.querySelectorAll<HTMLElement>('.te-word')];
      if (!w.check('it writes down what was said', await w.until(() => words().length > 2, 240_000), words().length)) return;
      await w.say('The transcript', 'Each word is a button: click it and the playhead goes there. Shift-click picks several.', 2200);
      const before = timelineDuration(w.api.getTimeline());
      const first = words()[0]!;
      const gone = first.textContent ?? '';
      await w.click(first);
      await w.wait(600);
      await w.say('Cut it', `Delete “${gone}”: the video under it is cut out and the gap closes by itself.`, 1200);
      await ace.selftestInput({ type: 'keyDown', keyCode: 'Delete' });
      await ace.selftestInput({ type: 'keyUp', keyCode: 'Delete' });
      await w.wait(800);
      const after = timelineDuration(w.api.getTimeline());
      w.check('deleting a word cuts the edit shorter', after < before, { before: +(before / S).toFixed(2), after: +(after / S).toFixed(2) });
      w.check('and the word goes from the transcript', !words().some((b) => b.textContent === gone), words().map((b) => b.textContent).join(' '));
      w.check('the captions keep only what’s left', w.api.getTimeline().overlays.filter((o) => o.caption).every((o) => !o.text.split(/\s+/).includes(gone)), w.api.getTimeline().overlays.filter((o) => o.caption).map((o) => o.text));
      await w.say('Undo', '⌘Z puts the word and its video back.', 900);
      w.api.run!('undo');
      await w.wait(900);
      w.check('undo puts it all back', Math.abs(timelineDuration(w.api.getTimeline()) - before) < 2 && words().some((b) => b.textContent === gone));
      await w.say('Done', 'Cut talking out like you cut words out of a note.', 600);
      await w.play(0, 4);
    },
  },
];

/** Shows what worked; waits for Close when someone is watching. */
async function summary(results: { name: string; checks: Check[] }[], watching: boolean) {
  const box = document.createElement('div');
  box.className = 'walk-summary';
  const card = document.createElement('div');
  const bad = results.filter((r) => r.checks.some((c) => !c.pass)).length;
  card.innerHTML = `<h2>${!results.length ? 'Nothing new since the last beta' : bad ? `${bad} of ${results.length} new features had a problem` : `All ${results.length} new features worked`}</h2>
    <p class="info">${results.length ? 'Tell Claude about any ✗ (and about anything that looked wrong).' : 'Every feature here is already in a beta.'}</p>`;
  for (const r of results) {
    const h = document.createElement('h3');
    const ok = r.checks.every((c) => c.pass);
    h.innerHTML = `<span class="${ok ? 'pass' : 'fail'}">${ok ? '✓' : '✗'}</span> `;
    h.append(r.name);
    const ul = document.createElement('ul');
    for (const c of r.checks) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="${c.pass ? 'pass' : 'fail'}">${c.pass ? '✓' : '✗'}</span> `;
      li.append(c.name);
      if (c.info !== undefined) li.append(Object.assign(document.createElement('span'), { className: 'info', textContent: `  ${typeof c.info === 'string' ? c.info : JSON.stringify(c.info)}` }));
      ul.append(li);
    }
    card.append(h, ul);
  }
  const close = Object.assign(document.createElement('button'), { className: 'primary', textContent: 'Close' });
  card.append(close);
  box.append(card);
  document.body.append(box);
  if (watching) await new Promise<void>((res) => close.addEventListener('click', () => res()));
  else await sleep(300);
}

export async function walkCheck(api: EditorApi) {
  const args = (await ace.info()).selftestArgs ?? {};
  const watching = args.watch === '1';
  const list = FEATURES.filter((f) => args.all === '1' || f.release === 'next');
  const w = new Walk(api, watching);
  await w.wait(800);
  if (list.length) await w.say('Trying the new features', list.map((f) => f.name).join(' · '), 3000);
  const results: { name: string; checks: Check[] }[] = [];
  for (const f of list) {
    w.checks = [];
    try { await f.run(w); } catch (e) { w.check('it ran to the end', false, String(e)); }
    api.player.pause();
    results.push({ name: f.name, checks: w.checks });
  }
  w.end();
  const fails = results.flatMap((r) => r.checks.filter((c) => !c.pass).map((c) => `${r.name}: ${c.name}${c.info === undefined ? '' : ` (${typeof c.info === 'string' ? c.info : JSON.stringify(c.info)})`}`));
  // (Written now as well, so the Terminal can say how it went even if the window is closed.)
  await ace.writeFile(await ace.selftestOut('walk-summary.txt'), new TextEncoder().encode(results.map((r) => `${r.checks.every((c) => c.pass) ? '✓' : '✗'} ${r.name}\n${r.checks.map((c) => `   ${c.pass ? '✓' : '✗'} ${c.name}${c.info === undefined ? '' : ` (${typeof c.info === 'string' ? c.info : JSON.stringify(c.info)})`}`).join('\n')}`).join('\n') || 'Nothing new since the last beta.'));
  await summary(results, watching);
  return { fails, features: results.map((r) => r.name) };
}
