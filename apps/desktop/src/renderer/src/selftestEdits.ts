// Self-test `edits`: copy and paste attributes (through the Paste attributes window), undo and
// redo (menu commands and the keys), and the session autosave (the edit is saved as you go and
// opens again the same).

import { addClip, emptyTimeline, newClip, updateClip, type Timeline } from '@ace/project';
import { ace } from './api';
import { getMedia } from './media';
import type { EditorApi } from './selftest';
import { sleep } from './sleep';

const S = 1e6;
const $$ = <T extends HTMLElement = HTMLElement>(q: string, root: ParentNode = document) => [...root.querySelectorAll<T>(q)];

/** Presses a shortcut as the keyboard would (⌘ on a Mac, Ctrl elsewhere). */
async function press(key: string, shift = false, keepFocus = false) {
  const mod = /Mac/i.test(navigator.platform) ? 'meta' : 'control';
  const modifiers = [mod, ...(shift ? ['shift'] : [])] as ('meta' | 'control' | 'shift')[];
  if (!keepFocus) (document.activeElement as HTMLElement | null)?.blur?.();
  await ace.selftestInput({ type: 'keyDown', keyCode: key, modifiers });
  await ace.selftestInput({ type: 'char', keyCode: key, modifiers });
  await ace.selftestInput({ type: 'keyUp', keyCode: key, modifiers });
  await sleep(250);
}

export async function editsCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; console.log('AUDIT check', n, pass, JSON.stringify(info)); if (!pass) fails.push(n); };
  const path = (await ace.listFixtures()).find((f) => f.endsWith('GX010133.MP4'));
  if (!path) return { fails: ['fixture GX010133.MP4 missing'] };
  const m = await getMedia(path);
  await api.importPaths([path]);

  // Two clips from the same file; the first gets a grade and a turned view.
  const a = { ...newClip(m.path, m.durationUs, false), inUs: 0, outUs: 4 * S };
  const b = { ...newClip(m.path, m.durationUs, false), inUs: 5 * S, outUs: 9 * S };
  let tl: Timeline = addClip(addClip(emptyTimeline(), a), b);
  const [ca, cb] = tl.clips as [typeof a, typeof b];
  tl = updateClip(tl, ca.id, { look: { ...ca.look, yaw: 40, grade: { ...ca.look.grade, exposure: 1.5, contrast: 0.3 } } });
  api.setTimeline(tl);
  await sleep(400);
  const clipB = () => api.getTimeline().clips.find((c) => c.id === cb.id)!;
  const clipA = () => api.getTimeline().clips.find((c) => c.id === ca.id)!;
  const b0 = { exposure: clipB().look.grade.exposure, contrast: clipB().look.grade.contrast, yaw: clipB().look.yaw };

  // --- Copy and paste attributes ---------------------------------------------------------------
  api.player.seek(1 * S);
  await sleep(300);
  api.run!('copyAttrs');
  await sleep(300);
  const notices = () => $$('.notice').map((n) => n.textContent ?? '').join(' ');
  ok('Copy attributes copies the clip under the playhead', /Copied the settings of GX010133/.test(notices()), notices().slice(0, 120));
  api.player.seek(6 * S);
  await sleep(300);
  api.run!('pasteAttrs');
  await sleep(400);
  const dialog = document.querySelector<HTMLElement>('.paste-attrs');
  const cols = dialog ? $$('.paste-col', dialog) : [];
  const ticked = (col: HTMLElement | undefined) => (col ? $$<HTMLInputElement>('.paste-row input', col).filter((i) => i.checked).length : -1);
  ok('Paste attributes opens with the clip under the playhead ticked', !!dialog && cols.length === 2 && ticked(cols[1]) === 1, { dialog: !!dialog, ticked: ticked(cols[1]) });
  ok('and the changed settings ticked to paste', ticked(cols[0]) >= 2, ticked(cols[0]));
  // Only the colour grade: the turned view must stay as it was.
  $$<HTMLButtonElement>('.paste-head button', cols[0] ?? document).find((x) => x.textContent === 'None')?.click();
  await sleep(100);
  $$<HTMLLabelElement>('.paste-row', cols[0] ?? document).find((r) => /^Color grade/.test(r.textContent ?? ''))?.querySelector('input')?.click();
  await sleep(100);
  const go = dialog && $$<HTMLButtonElement>('.modal-actions button.primary', dialog)[0];
  ok('the button says how many clips', !!go && /Paste onto 1 clip/.test(go.textContent ?? '') && !go.disabled, go?.textContent);
  go?.click();
  await sleep(400);
  const pasted = { exposure: clipB().look.grade.exposure, contrast: clipB().look.grade.contrast, yaw: clipB().look.yaw };
  ok('pastes the grade onto the other clip', pasted.exposure === 1.5 && pasted.contrast === 0.3, pasted);
  ok('and leaves what wasn’t picked alone', pasted.yaw === b0.yaw && clipA().look.yaw === 40, { b: pasted.yaw, a: clipA().look.yaw });
  ok('the window closes and says what was pasted', !document.querySelector('.paste-attrs') && /Pasted color grade onto 1 clip/.test(notices()), notices().slice(0, 120));

  // --- Undo and redo ---------------------------------------------------------------------------
  await press('z');
  ok('⌘Z undoes the paste in one step', clipB().look.grade.exposure === b0.exposure && clipB().look.grade.contrast === b0.contrast, clipB().look.grade.exposure);
  ok('and keeps the copied clip as it was', clipA().look.grade.exposure === 1.5 && clipA().look.yaw === 40);
  await press('z', true);
  ok('⇧⌘Z redoes it', clipB().look.grade.exposure === 1.5, clipB().look.grade.exposure);
  // Three separate edits come back one at a time, in order, and all redo.
  const steps = [0.2, 0.4, 0.6];
  for (const v of steps) { api.setTimeline(updateClip(api.getTimeline(), cb.id, { volume: v })); await sleep(50); }
  const undone: number[] = [];
  for (let i = 0; i < 3; i++) { api.run!('undo'); await sleep(150); undone.push(clipB().volume); }
  ok('Undo steps back through edits in order', JSON.stringify(undone) === JSON.stringify([0.4, 0.2, cb.volume]), undone);
  for (let i = 0; i < 3; i++) { api.run!('redo'); await sleep(150); }
  ok('and Redo brings them all back', clipB().volume === 0.6, clipB().volume);
  // A new edit after undoing drops what could be redone.
  api.run!('undo');
  await sleep(150);
  api.setTimeline(updateClip(api.getTimeline(), cb.id, { volume: 0.9 }));
  await sleep(150);
  api.run!('redo');
  await sleep(150);
  ok('a new edit after Undo replaces what Redo would bring back', clipB().volume === 0.9, clipB().volume);
  // Undo while typing in a text box changes the text, not the edit.
  const box = document.createElement('input');
  document.body.appendChild(box);
  box.focus();
  box.value = 'ride';
  const before = clipB().volume;
  await press('z', false, true);
  ok('Undo while typing leaves the edit alone', clipB().volume === before, clipB().volume);
  box.remove();

  // --- Session autosave --------------------------------------------------------------------------
  api.setTimeline(updateClip(api.getTimeline(), cb.id, { look: { ...clipB().look, grade: { ...clipB().look.grade, exposure: -0.7 } } }));
  let saved: string | null = null;
  const t0 = performance.now();
  while (performance.now() - t0 < 5000) {
    await sleep(300);
    saved = await ace.autosaveLoad();
    if (saved && (JSON.parse(saved) as { timeline?: Timeline }).timeline?.clips?.[1]?.look.grade.exposure === -0.7) break;
  }
  const savedTl = saved ? (JSON.parse(saved) as { timeline?: Timeline }).timeline : undefined;
  out.autosaveMs = Math.round(performance.now() - t0);
  ok('the edit is autosaved within a few seconds', savedTl?.clips?.[1]?.look.grade.exposure === -0.7, savedTl?.clips?.map((c) => c.look.grade.exposure));
  api.setTimeline(emptyTimeline());
  await sleep(200);
  if (saved) await api.restore!(saved);
  await sleep(600);
  const back = api.getTimeline();
  ok('and the autosave opens as it was', back.clips.length === 2 && back.clips[1]!.look.grade.exposure === -0.7 && back.clips[0]!.look.yaw === 40 && back.clips[1]!.volume === 0.9, { clips: back.clips.length, exposure: back.clips[1]?.look.grade.exposure });
  await ace.capture('edits');
  return { fails, ...out };
}
