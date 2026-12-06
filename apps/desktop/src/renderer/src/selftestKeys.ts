// Keyframes: changing a setting while on one keyframe changes that keyframe only. Two keyframes
// on a 360 clip and on a regular clip; the playhead goes to the second (as clicking it in the
// list does), then every slider in every panel is moved in turn: the first keyframe must stay as
// it was. Runs hidden.

import { addClip, emptyTimeline, IDENTITY_XF, isAnimated, newClip, NEUTRAL_GRADE, NO_EFFECTS, type Keyframe, type TimelineClip } from '@ace/project';
import { ace } from './api';
import { getMedia } from './media';
import type { EditorApi } from './selftest';
import { openSection } from './ui';
import { sleep } from './sleep';

const S = 1e6;
const $$ = <T extends HTMLElement = HTMLElement>(q: string, root: ParentNode = document) => [...root.querySelectorAll<T>(q)];
const setRange = (el: HTMLInputElement, v: number) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, String(v));
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
/** Settings of the recording itself, which rightly change every keyframe. */
const WHOLE_CLIP = ['Lens details ▸ Recorded width'];
const PANELS = ['reframe', 'stabilize', 'color', 'effects', 'clip'];
const ALL_ANIM: string[] = [...Object.keys(NEUTRAL_GRADE).map((k) => `grade.${k}`), ...Object.keys(NO_EFFECTS).map((k) => `fx.${k}`), ...Object.keys(IDENTITY_XF).map((k) => `xf.${k}`), 'motionBlur', 'wheels'];

export async function keysCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };
  const all = await ace.listFixtures();

  for (const name of ['GS010113.360', 'GX010133.MP4']) {
    const path = all.find((f) => f.endsWith(`max2/${name}`));
    if (!path) { out[name] = 'skipped (missing)'; continue; }
    const m = await getMedia(path);
    await api.importPaths([m.path]);
    // (Set up as the app sets up a new clip: regular clips start reframable, through their lens.)
    const made = { ...newClip(m.path, m.durationUs, m.is360), ...(m.is360 ? {} : { fit: 'fit' as const }) };
    // (Every setting animated, so each change belongs to the keyframe it was made on; settings
    // that aren't animated change for the whole clip, checked in wholeClip.)
    const base = { ...(m.lens ? { ...made, lensMode: 'source' as const, look: { ...made.look, fov: m.lens.hfov } } : made), animated: ALL_ANIM };
    const k1: Keyframe = { id: 'kA', t: 1 * S, look: { ...base.look }, easing: 'smooth' };
    const k2: Keyframe = { id: 'kB', t: 3 * S, look: { ...base.look }, easing: 'smooth' };
    api.setTimeline(addClip(emptyTimeline(), { ...base, keyframes: [k1, k2] }));
    await sleep(500);
    const clip = (): TimelineClip => api.getTimeline().clips[0]!;
    const leaks: string[] = [], missed: string[] = [], added: string[] = [];
    let tried = 0;
    for (const panel of PANELS) {
      document.querySelector<HTMLElement>(`.dock-tab[data-panel="${panel}"]`)?.click();
      await sleep(250);
      const body = document.querySelector(`[data-panel-body="${panel}"]`);
      if (!body) continue;
      for (const s of $$('[data-section]', body)) openSection(s.dataset.section!);
      await sleep(300);
      const sliders = $$<HTMLInputElement>('input[type="range"]', body).filter((x) => !x.disabled);
      for (const el of sliders) {
        const label = `${panel} ▸ ${el.closest('[data-section]')?.getAttribute('data-section')} ▸ ${el.getAttribute('aria-label')}`;
        // On the second keyframe, as clicking it in the list (Reframe ▸ Keyframes) does.
        const row = $$<HTMLButtonElement>('.kf-row button[title="Go to this keyframe"]')[1];
        if (row) row.click(); else api.player.seek(3 * S);
        await sleep(150);
        if (Math.abs(api.player.time - 3 * S) > 1000) (out[`${name} playhead off the keyframe`] ??= [] as unknown[]) && (out[`${name} playhead off the keyframe`] as unknown[]).push([label, api.player.time, !!row]);
        const before = clip();
        const a0 = JSON.stringify(before.keyframes.find((k) => k.id === 'kA')?.look);
        const b0 = JSON.stringify(before.keyframes.find((k) => k.id === 'kB')?.look);
        const min = +el.min, max = +el.max, v = +el.value;
        const to = v + (max - min) * 0.23 <= max ? v + (max - min) * 0.23 : v - (max - min) * 0.23;
        setRange(el, to);
        await sleep(120);
        tried++;
        const after = clip();
        if (after === before) continue; // not a clip setting (or nothing changed)
        const a1 = JSON.stringify(after.keyframes.find((k) => k.id === 'kA')?.look);
        const b1 = JSON.stringify(after.keyframes.find((k) => k.id === 'kB')?.look);
        if (after.keyframes.length !== before.keyframes.length) added.push(`${label} (${before.keyframes.length}→${after.keyframes.length})`);
        if (a1 !== a0 && !WHOLE_CLIP.some((w) => label.endsWith(w))) leaks.push(label);
        else if (b1 === b0 && after.keyframes.length === before.keyframes.length) missed.push(label);
        // Back to the two plain keyframes for the next one.
        api.setTimeline(addClip(emptyTimeline(), { ...base, keyframes: [k1, k2] }));
        await sleep(150);
      }
    }
    // The choice buttons and switches too.
    const seen = new Set<string>();
    const labelOf = (panel: string, x: HTMLElement) => `${panel} ▸ ${x.closest('[data-section]')?.getAttribute('data-section')} ▸ ${x.textContent?.trim() || x.closest('label')?.textContent?.trim()}`;
    for (const panel of PANELS) {
      document.querySelector<HTMLElement>(`.dock-tab[data-panel="${panel}"]`)?.click();
      await sleep(250);
      const body = document.querySelector(`[data-panel-body="${panel}"]`);
      if (!body) continue;
      for (const s of $$('[data-section]', body)) openSection(s.dataset.section!);
      await sleep(300);
      const labels = [...$$<HTMLElement>('.seg button:not(.on):not(:disabled), label.check input[type="checkbox"]:not(:disabled)', body)].map((x) => labelOf(panel, x));
      for (const label of labels) {
        if (seen.has(label)) continue;
        seen.add(label);
        const row = $$<HTMLButtonElement>('.kf-row button[title="Go to this keyframe"]')[1];
        if (row) row.click(); else api.player.seek(3 * S);
        await sleep(150);
        const before = clip();
        const a0 = JSON.stringify(before.keyframes.find((k) => k.id === 'kA')?.look);
        const b0 = JSON.stringify(before.keyframes.find((k) => k.id === 'kB')?.look);
        // (Found again: resetting the timeline draws the controls anew.)
        const live = $$<HTMLElement>('.seg button, label.check input[type="checkbox"]', document.querySelector(`[data-panel-body="${panel}"]`) ?? document).find((x) => labelOf(panel, x) === label);
        if (!live) continue;
        live.click();
        await sleep(150);
        tried++;
        const after = clip();
        if (after !== before) {
          const a1 = JSON.stringify(after.keyframes.find((k) => k.id === 'kA')?.look);
          const b1 = JSON.stringify(after.keyframes.find((k) => k.id === 'kB')?.look);
          if (a1 !== a0 && !WHOLE_CLIP.some((w) => label.endsWith(w))) leaks.push(label);
          else if (b1 === b0) missed.push(label);
        }
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        api.setTimeline(addClip(emptyTimeline(), { ...base, keyframes: [k1, k2] }));
        await sleep(150);
      }
    }
    out[`${name} sliders tried`] = tried;
    out[`${name} clip-wide (not keyframed)`] = missed;
    ok(`${name}: on the second keyframe, no slider changes the first`, !leaks.length, leaks);
    ok(`${name}: and none adds a keyframe`, !added.length, added);
  }
  await variants(api, ok, out);
  await typedThenDiamond(api, ok, out);
  await afterTracking(api, ok, out);
  await draftAndKeep(api, ok, out);
  await wholeClip(api, ok, out);
  await drawnView(api, ok, out);
  return { fails, ...out };
}

/**
 * The same with the clip sped up, slowed down, trimmed and second on the timeline, reaching the
 * keyframe by the list, by "next keyframe", and with the playhead between keyframes.
 */
async function variants(api: EditorApi, ok: (n: string, pass: boolean, info?: unknown) => void, out: Record<string, unknown>) {
  const all = await ace.listFixtures();
  const path = all.find((f) => f.endsWith('max2/GS010113.360'))!;
  const m = await getMedia(path);
  const plain = newClip(m.path, m.durationUs, true);
  const k = (id: string, t: number): Keyframe => ({ id, t, look: { ...plain.look }, easing: 'smooth' });
  const cases: [string, Partial<TimelineClip>, boolean][] = [
    ['plain', {}, false], ['speed 2×', { speed: 2 }, false], ['speed 0.5×', { speed: 0.5 }, false], ['speed 0.37×', { speed: 0.37 }, false],
    ['ramp', { speedKeys: [{ id: 's1', t: 0, speed: 1 }, { id: 's2', t: 2 * S, speed: 0.3 }] as TimelineClip['speedKeys'] }, false],
    ['trimmed', { inUs: 0.4 * S }, false], ['second on the timeline', {}, true], ['second, trimmed, 1.5×', { inUs: 0.55 * S, speed: 1.5 }, true],
  ];
  const report: string[] = [];
  for (const [name, patch, second] of cases) {
    for (const how of ['list', 'next', 'between', 'on first'] as const) {
      const clip = { ...plain, id: 'cX', ...patch, keyframes: [k('kA', 1 * S), k('kB', 3 * S)] };
      const tl = second ? addClip(addClip(emptyTimeline(), { ...plain, id: 'c0', outUs: 1.7 * S }), clip) : addClip(emptyTimeline(), clip);
      api.setTimeline(tl);
      await sleep(250);
      document.querySelector<HTMLElement>('.dock-tab[data-panel="reframe"]')?.click();
      await sleep(150);
      const startUs = second ? 1.7 * S : 0;
      api.player.seek(startUs + 1000);
      await sleep(150);
      if (how === 'list' || how === 'on first') {
        openSection('Keyframes');
        await sleep(150);
        $$<HTMLButtonElement>('.kf-row button[title="Go to this keyframe"]')[how === 'list' ? 1 : 0]?.click();
      } else if (how === 'next') { api.run!('nextKey'); await sleep(100); api.run!('nextKey'); }
      else {
        // Half way between the keyframes, in the clip's own time.
        const c = api.getTimeline().clips.find((x) => x.id === 'cX')!;
        const { localAt } = await import('@ace/project');
        api.player.seek(startUs + localAt(c, 2 * S));
      }
      await sleep(200);
      openSection('View');
      await sleep(150);
      const pan = $$<HTMLInputElement>('[data-panel-body="reframe"] input[type="range"][aria-label="Pan"]')[0];
      if (!pan) { report.push(`${name} / ${how}: no Pan slider`); continue; }
      setRange(pan, 77);
      await sleep(200);
      const c = api.getTimeline().clips.find((x) => x.id === 'cX')!;
      const yaw = (id: string) => c.keyframes.find((x) => x.id === id)?.look.yaw;
      const fresh = c.keyframes.filter((x) => x.id !== 'kA' && x.id !== 'kB');
      // Between keyframes, moving the view adds no keyframe: it is shown, and kept once one is added (K).
      const want = how === 'list' || how === 'next' ? 'kB' : how === 'on first' ? 'kA' : 'none';
      const got = fresh.length ? `new at ${(fresh[0]!.t / S).toFixed(3)}s` : yaw('kA') === 77 && yaw('kB') === 77 ? 'both' : yaw('kA') === 77 ? 'kA' : yaw('kB') === 77 ? 'kB' : 'none';
      let good = got === want, extra = '';
      if (how === 'between') {
        const shown = +(pan.value);
        api.run!('keyframe');
        await sleep(200);
        const after = api.getTimeline().clips.find((x) => x.id === 'cX')!.keyframes.filter((x) => x.id !== 'kA' && x.id !== 'kB');
        good &&= Math.abs(shown - 77) < 0.6 && after.length === 1 && Math.abs(after[0]!.look.yaw - 77) < 0.6;
        extra = `, shown ${shown}, after K: ${after.map((x) => x.look.yaw.toFixed(1)).join(',') || 'nothing'}`;
      }
      report.push(`${good ? 'ok  ' : 'BAD '} ${name} / ${how}: changed ${got} (want ${want})${extra}, playhead ${(api.player.time / S).toFixed(4)}s`);
    }
  }
  out.variants = report;
  ok('each case changes the right keyframe', report.every((r) => r.startsWith('ok')), report.filter((r) => !r.startsWith('ok')));
}

/**
 * A value typed in a slider's box and then a click on another keyframe's ◆: the value belongs to
 * the keyframe it was typed on (the box saves when it loses focus, which the click causes only
 * after the playhead has moved). A box opened and left unchanged changes nothing.
 */
async function typedThenDiamond(api: EditorApi, ok: (n: string, pass: boolean, info?: unknown) => void, out: Record<string, unknown>) {
  const all = await ace.listFixtures();
  const m = await getMedia(all.find((f) => f.endsWith('max2/GS010113.360'))!);
  const plain = newClip(m.path, m.durationUs, true);
  const k = (id: string, t: number): Keyframe => ({ id, t, look: { ...plain.look }, easing: 'smooth' });
  const reset = async () => { api.setTimeline(addClip(emptyTimeline(), { ...plain, id: 'cT', keyframes: [k('kA', 1 * S), k('kB', 3 * S)] })); await sleep(250); api.player.seek(1 * S); await sleep(200); };
  const yaw = (id: string) => api.getTimeline().clips[0]!.keyframes.find((x) => x.id === id)?.look.yaw;
  const keys = () => api.getTimeline().clips[0]!.keyframes.map((x) => `${x.id}@${(x.t / S).toFixed(2)} yaw ${x.look.yaw}`);
  const panBox = () => document.querySelector<HTMLElement>('[data-panel-body="reframe"] [data-section="View"] .slider:first-of-type .num');
  /** A real click on a ◆: pointer down (where the app acts), then focus moves, as in a browser. */
  const clickDiamond = (i: number) => {
    const d = $$<HTMLButtonElement>('.clip-kf')[i]!;
    const r = d.getBoundingClientRect(), at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, pointerId: 1 };
    d.dispatchEvent(new PointerEvent('pointerdown', at));
    // (What the browser then does on mouse down: the box loses focus. A hidden window has no
    // focus of its own, so this is done by hand.)
    const box = document.querySelector<HTMLInputElement>('input.num-edit');
    if (box) { if (document.activeElement === box) box.blur(); else box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); }
    d.focus();
    d.dispatchEvent(new PointerEvent('pointerup', at));
    d.dispatchEvent(new MouseEvent('click', at));
  };
  document.querySelector<HTMLElement>('.dock-tab[data-panel="reframe"]')?.click();
  await reset();
  openSection('View');
  await sleep(200);
  panBox()?.click();
  await sleep(100);
  const field = document.querySelector<HTMLInputElement>('input.num-edit');
  ok('a slider’s value box opens for typing', !!field);
  if (!field) return;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '33');
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(50);
  clickDiamond(1);
  await sleep(300);
  out['typed, then ◆'] = keys();
  ok('a value typed on one keyframe stays on it when another ◆ is clicked', yaw('kA') === 33 && yaw('kB') === 0 && api.getTimeline().clips[0]!.keyframes.length === 2, keys());
  ok('and the playhead goes to the clicked ◆', Math.abs(api.player.time - 3 * S) < 1000, api.player.time);

  await reset();
  openSection('View');
  await sleep(200);
  api.player.seek(2 * S); // between the keyframes
  await sleep(200);
  panBox()?.click();
  await sleep(100);
  clickDiamond(1);
  await sleep(300);
  out['opened, unchanged, then ◆'] = keys();
  ok('a value box opened and left as it was changes nothing', JSON.stringify(keys()) === JSON.stringify(['kA@1.00 yaw 0', 'kB@3.00 yaw 0']), keys());
}

/**
 * Keyframes after subject tracking has stopped (and holds its last view): each keeps its own
 * view, and the preview shows it. (Before, every change there went into the one held view.)
 */
async function afterTracking(api: EditorApi, ok: (n: string, pass: boolean, info?: unknown) => void, out: Record<string, unknown>) {
  const all = await ace.listFixtures();
  const m = await getMedia(all.find((f) => f.endsWith('max2/GS010113.360'))!);
  const plain = newClip(m.path, m.durationUs, true);
  const k = (id: string, t: number): Keyframe => ({ id, t, look: { ...plain.look }, easing: 'smooth' });
  // Tracked 0–2 s, used to 1.5 s, held after, on a view chosen there; keyframes at 2.5, 3 and 3.5 s.
  const track = {
    space: 'world' as const, smoothing: 0.25, offsetYaw: 0, offsetPitch: 0, to: 1.5 * S, end: { yaw: 0, pitch: -20, fov: 120 },
    points: Array.from({ length: 61 }, (_, i) => ({ t: (i / 30) * S, yaw: 30 + i, pitch: 5 })),
  };
  api.setTimeline(addClip(emptyTimeline(), { ...plain, id: 'cK', track, keyframes: [k('k1', 2.5 * S), k('k2', 3 * S), k('k3', 3.5 * S)] }));
  await sleep(400);
  document.querySelector<HTMLElement>('.dock-tab[data-panel="reframe"]')?.click();
  await sleep(200);
  openSection('View');
  await sleep(200);
  const pan = () => $$<HTMLInputElement>('[data-panel-body="reframe"] input[type="range"][aria-label="Pan"]')[0];
  const want = [-40, 25, 90];
  for (const [i, v] of want.entries()) {
    const d = $$<HTMLButtonElement>('.clip-kf')[i]!;
    d.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: d.getBoundingClientRect().left + 4, clientY: d.getBoundingClientRect().top + 4 }));
    d.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    await sleep(250);
    const el = pan();
    if (el) setRange(el, v);
    await sleep(250);
  }
  const c = api.getTimeline().clips[0]!;
  const yaws = c.keyframes.map((x) => +x.look.yaw.toFixed(1));
  out['after tracking: keyframe pans'] = yaws;
  ok('after tracking stops, each keyframe keeps its own view', JSON.stringify(yaws) === JSON.stringify(want) && c.keyframes.length === 3, { yaws, held: c.track?.end });
  ok('the held view isn’t changed by them', JSON.stringify(c.track?.end) === JSON.stringify(track.end), c.track?.end);
  const shown: number[] = [];
  for (const i of [0, 1, 2]) {
    $$<HTMLButtonElement>('.clip-kf')[i]!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    await sleep(250);
    shown.push(+(+(pan()?.value ?? NaN)).toFixed(1));
  }
  ok('and the view shows each keyframe’s pan', JSON.stringify(shown) === JSON.stringify(want), shown);
}

/**
 * Moving the view between keyframes is only shown (let go when the playhead moves), and a
 * keyframe set to keep its direction holds it in the world until the next keyframe.
 */
async function draftAndKeep(api: EditorApi, ok: (n: string, pass: boolean, info?: unknown) => void, out: Record<string, unknown>) {
  const all = await ace.listFixtures();
  const m = await getMedia(all.find((f) => f.endsWith('max2/GS010113.360'))!);
  const plain = newClip(m.path, m.durationUs, true);
  const k = (id: string, t: number, yaw: number): Keyframe => ({ id, t, look: { ...plain.look, yaw }, easing: 'smooth' });
  api.setTimeline(addClip(emptyTimeline(), { ...plain, id: 'cD', keyframes: [k('kA', 1 * S, 20), k('kB', 3 * S, -30)] }));
  await sleep(400);
  document.querySelector<HTMLElement>('.dock-tab[data-panel="reframe"]')?.click();
  await sleep(200);
  openSection('View');
  openSection('Keyframes');
  await sleep(200);
  const pan = () => $$<HTMLInputElement>('[data-panel-body="reframe"] input[type="range"][aria-label="Pan"]')[0];
  const clip = () => api.getTimeline().clips[0]!;
  // 1. Between keyframes: shown, not stored, gone when the playhead moves.
  api.player.seek(2 * S);
  await sleep(250);
  const before = +(pan()?.value ?? NaN);
  setRange(pan()!, 60);
  await sleep(250);
  const shown = +(pan()?.value ?? NaN);
  const keysAfter = clip().keyframes.map((x) => `${x.id} ${x.look.yaw}`);
  api.player.seek(2.5 * S);
  await sleep(250);
  api.player.seek(2 * S);
  await sleep(250);
  const back = +(pan()?.value ?? NaN);
  out['draft: before, shown, after moving away'] = [before, shown, back, keysAfter];
  ok('moving the view between keyframes shows it', Math.abs(shown - 60) < 0.6, shown);
  ok('and adds or changes no keyframe', JSON.stringify(keysAfter) === JSON.stringify(['kA 20', 'kB -30']), keysAfter);
  ok('and is let go when the playhead moves', Math.abs(back - before) < 0.6, [before, back]);

  // 2. Keep direction on the first keyframe (its checkbox).
  api.player.seek(1 * S);
  await sleep(300);
  const box = $$<HTMLLabelElement>('label.check').find((l) => l.textContent?.includes('Keep direction until the next keyframe'))?.querySelector('input');
  box?.click();
  await sleep(250);
  ok('the keyframe’s Keep direction box turns it on', !!box && clip().keyframes.find((x) => x.id === 'kA')?.keep === true, !!box);
  const c = clip();
  const { clipLookAt, clipViewToWorld } = await import('./frameRender');
  const world: { yaw: number; pitch: number }[] = [];
  for (let t = 1 * S; t < 3 * S; t += 0.25 * S) {
    const lk = clipLookAt(c, t);
    world.push(clipViewToWorld(m, c, t, lk.yaw, lk.pitch));
  }
  const off = (a: { yaw: number; pitch: number }, b: { yaw: number; pitch: number }) => Math.max(Math.abs(((a.yaw - b.yaw + 540) % 360) - 180), Math.abs(a.pitch - b.pitch));
  const drift = Math.max(...world.map((w) => off(w, world[0]!)));
  out['keep: world direction 1–3 s'] = world.map((w) => `${w.yaw.toFixed(1)},${w.pitch.toFixed(1)}`);
  ok('the direction holds in the world until the next keyframe', drift < 0.5, +drift.toFixed(2));
  ok('the next keyframe’s own view applies from it on', Math.abs(clipLookAt(c, 3 * S).yaw + 30) < 0.01 && Math.abs(clipLookAt(c, 1 * S).yaw - 20) < 0.01, [clipLookAt(c, 1 * S).yaw, clipLookAt(c, 3 * S).yaw]);
  // A keyframe added inside the kept stretch starts from the direction shown there.
  api.player.seek(2 * S);
  await sleep(250);
  const heldYaw = clipLookAt(clip(), 2 * S).yaw;
  api.run!('keyframe');
  await sleep(250);
  const added = clip().keyframes.find((x) => x.id !== 'kA' && x.id !== 'kB');
  ok('a keyframe added there starts from the kept direction', !!added && Math.abs(added.look.yaw - heldYaw) < 0.05, [added?.look.yaw, heldYaw]);
}

/**
 * Colour and effects on a keyframed clip: a setting that isn't animated changes for the whole
 * clip, wherever the playhead is. Its ◆ animates it; then changes go to keyframes.
 */
async function wholeClip(api: EditorApi, ok: (n: string, pass: boolean, info?: unknown) => void, out: Record<string, unknown>) {
  const all = await ace.listFixtures();
  const m = await getMedia(all.find((f) => f.endsWith('max2/GS010113.360'))!);
  const plain = newClip(m.path, m.durationUs, true);
  const k = (id: string, t: number, yaw: number): Keyframe => ({ id, t, look: { ...plain.look, yaw }, easing: 'smooth' });
  api.setTimeline(addClip(emptyTimeline(), { ...plain, id: 'cW', keyframes: [k('kA', 1 * S, 0), k('kB', 3 * S, 40)] }));
  await sleep(400);
  document.querySelector<HTMLElement>('.dock-tab[data-panel="color"]')?.click();
  await sleep(250);
  const body = () => document.querySelector('[data-panel-body="color"]')!;
  for (const s of $$('[data-section]', body())) openSection(s.dataset.section!);
  await sleep(300);
  const slider = (label: string) => $$<HTMLInputElement>(`input[type="range"][aria-label="${label}"]`, body())[0];
  const clip = () => api.getTimeline().clips[0]!;
  const exp = () => [clip().look.grade.exposure, ...clip().keyframes.map((x) => +x.look.grade.exposure.toFixed(3))];
  // 1. On a keyframe, and between keyframes: the whole clip changes, no keyframe is added.
  api.player.seek(3 * S);
  await sleep(250);
  setRange(slider('Exposure')!, 1);
  await sleep(200);
  api.player.seek(2 * S);
  await sleep(250);
  setRange(slider('Contrast')!, 0.4);
  await sleep(200);
  const c1 = clip();
  out['whole clip: exposure (clip, kA, kB)'] = exp();
  ok('a colour change on a keyframe changes the whole clip', JSON.stringify(exp()) === JSON.stringify([1, 1, 1]), exp());
  ok('one between keyframes too, without adding a keyframe', c1.keyframes.length === 2 && c1.keyframes.every((x) => Math.abs(x.look.grade.contrast - 0.4) < 1e-9) && c1.keyframes.map((x) => x.look.yaw).join() === '0,40', c1.keyframes.map((x) => [x.look.grade.contrast, x.look.yaw]));
  // 2. Its ◆ animates it from here; then a change between keyframes adds one.
  const diamond = () => slider('Exposure')!.closest('.slider')!.querySelector<HTMLButtonElement>('.anim-key')!;
  ok('each colour setting has a ◆, off while not animated', !!diamond() && diamond().classList.contains('off'));
  diamond().click();
  await sleep(200);
  const c2 = clip();
  ok('clicking it animates the setting and puts a keyframe here', isAnimated(c2, 'grade.exposure') && c2.keyframes.length === 3 && diamond().classList.contains('here'), [c2.animated, c2.keyframes.length]);
  setRange(slider('Exposure')!, -1);
  await sleep(200);
  const at2 = clip().keyframes.find((x) => Math.abs(x.t - 2 * S) < 40_000)!;
  ok('now a change goes into the keyframe here only', at2.look.grade.exposure === -1 && clip().keyframes.filter((x) => x !== at2).every((x) => x.look.grade.exposure === 1), exp());
  ok('and other settings still change for the whole clip', !isAnimated(clip(), 'grade.contrast'));
  // 3. Right-click stops animating it: the value here for the whole clip.
  diamond().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await sleep(200);
  ok('right-clicking the ◆ stops animating, keeping the value here everywhere', !isAnimated(clip(), 'grade.exposure') && exp().every((v) => v === -1), exp());
}

/**
 * What the preview really draws (the look at the shown frame's own time, from the clip the
 * player has), after panning: on a keyframe, between keyframes, and after a Keep direction
 * keyframe, then pressing K and panning that new keyframe again.
 */
async function drawnView(api: EditorApi, ok: (n: string, pass: boolean, info?: unknown) => void, out: Record<string, unknown>) {
  const all = await ace.listFixtures();
  const m = await getMedia(all.find((f) => f.endsWith('max2/GS010113.360'))!);
  const plain = newClip(m.path, m.durationUs, true);
  const k = (id: string, t: number, yaw: number, keep = false): Keyframe => ({ id, t, look: { ...plain.look, yaw }, easing: 'smooth', ...(keep ? { keep: true } : {}) });
  const { clipLookAt } = await import('./frameRender');
  const drawn = async () => {
    await sleep(150);
    await api.nextRender();
    await api.nextRender();
    const l = api.lastResult()?.layers?.[0];
    return l?.frames[0] ? +clipLookAt(l.clip, l.frames[0].timestamp).yaw.toFixed(1) : NaN;
  };
  const pan = () => $$<HTMLInputElement>('[data-panel-body="reframe"] input[type="range"][aria-label="Pan"]')[0]!;
  const steps: Record<string, number> = {};
  // Keyframes at 1.003 s (keeps its direction) and 4.003 s: off the frame starts, as set by hand.
  api.setTimeline(addClip(emptyTimeline(), { ...plain, id: 'cV', keyframes: [k('kA', 1.003 * S, 10, true), k('kB', 4.003 * S, -20)] }));
  await sleep(400);
  document.querySelector<HTMLElement>('.dock-tab[data-panel="reframe"]')?.click();
  await sleep(200);
  openSection('View');
  await sleep(200);
  // 1. On the keep keyframe: panning changes it, and the picture shows it.
  api.player.seek(1.003 * S);
  setRange(pan(), 35);
  steps['on keep keyframe'] = await drawn();
  // 2. Between keyframes (direction kept there): panning shows the new view.
  api.player.seek(2.5 * S);
  await sleep(200);
  setRange(pan(), 70);
  steps['between, after keep'] = await drawn();
  // 3. K keeps it; panning that new keyframe again changes it.
  api.run!('keyframe');
  await sleep(200);
  setRange(pan(), 80);
  steps['new keyframe, panned again'] = await drawn();
  const c = api.getTimeline().clips[0]!;
  const added = c.keyframes.find((x) => x.id !== 'kA' && x.id !== 'kB');
  // 4. On the last keyframe (after the new one).
  api.player.seek(4.003 * S);
  await sleep(200);
  setRange(pan(), -50);
  steps['on last keyframe'] = await drawn();
  out['drawn pan after each step'] = steps;
  const near = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180) < 1;
  ok('panning on a Keep direction keyframe changes the picture', near(steps['on keep keyframe']!, 35), steps);
  ok('panning after it, between keyframes, changes the picture', near(steps['between, after keep']!, 70), steps);
  ok('a keyframe added there can be panned again, and the picture follows', near(steps['new keyframe, panned again']!, 80) && !!added && near(added.look.yaw, 80), [steps, added?.look.yaw]);
  ok('panning on another keyframe changes the picture', near(steps['on last keyframe']!, -50), steps);
}
