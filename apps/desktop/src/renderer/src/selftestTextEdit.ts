// Text edit (milestone 9): cut the edit by deleting words from the transcript.
// The transcript is made from captions with known times, so what the words and the cuts should do
// is known exactly: the video under the words goes (never a frame of the recording either side),
// the captions keep only what is left, undo puts it all back, and the preview still plays.

import { addClip, captionOverlays, emptyTimeline, makeCaptions, newClip, timelineDuration, transcriptWords, withCaptions, type Timeline } from '@ace/project';
import { ace } from './api';
import { getMedia } from './media';
import type { EditorApi } from './selftest';
import { getPrefs, setTheme } from './ui/prefs';
import { sleep } from './sleep';

const S = 1e6;
const $ = (q: string) => document.querySelector<HTMLElement>(q);
const $$ = (q: string) => [...document.querySelectorAll<HTMLElement>(q)];

/** The words the dialog is showing, in order. */
const shown = () => $$('.te-word').map((b) => b.textContent ?? '');
/** Clicks a word; Shift-click extends the selection, as in the dialog. */
function clickWord(i: number, shift = false) {
  const b = $(`.te-word[data-word="${i}"]`);
  if (!b) return false;
  if (shift) b.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  else b.click();
  return true;
}
async function press(key: string) {
  await ace.selftestInput({ type: 'keyDown', keyCode: key });
  await ace.selftestInput({ type: 'keyUp', keyCode: key });
  await sleep(300);
}
async function until(f: () => boolean, ms = 3000) { for (const t = performance.now(); !f() && performance.now() - t < ms;) await sleep(50); return f(); }

export async function textEditCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? false }; if (!pass) fails.push(n); };
  const file = (await ace.listFixtures()).find((f) => f.endsWith('GS010083.360'));
  if (!file) return { fails: ['fixture GS010083.360 missing'] };
  const m = await getMedia(file);

  // Two clips of the lap, 6 s each, with speech captioned over them. "that was big" runs across the
  // join between the two clips, so deleting it has to cut on both sides of the cut.
  const clip = (inUs: number) => ({ ...newClip(file, m.durationUs, true), inUs, outUs: inUs + 6 * S });
  const plain = addClip(addClip(emptyTimeline(), clip(0)), clip(10 * S));
  const base: Timeline = withCaptions(plain, captionOverlays(makeCaptions([
    { startUs: 1 * S, endUs: 1.7 * S, text: 'um' },
    { startUs: 2 * S, endUs: 4 * S, text: 'so this is the drop' },
    { startUs: 5.5 * S, endUs: 6.9 * S, text: 'that was big' },
    { startUs: 9 * S, endUs: 10.5 * S, text: 'let’s go again' },
  ])));
  const said = transcriptWords(base);
  const start = timelineDuration(base);

  await api.importPaths([file]);
  api.setTimeline(base);
  api.player.seek(0);
  await sleep(400);
  api.run!('textEdit');
  const opened = await until(() => !!$('.text-edit-dialog'));
  ok('Text edit opens with the edit’s transcript', opened && $$('.te-word').length > 0, { words: $$('.te-word').length });
  ok('the words are in the order they were said', shown().join(' ') === said.map((w) => w.text).join(' '), shown());
  ok('each caption is its own paragraph', $$('.te-line').length === new Set(said.map((w) => w.captionId)).size, $$('.te-line').length);

  // Clicking a word puts the playhead where it was said.
  const drop = said.findIndex((w) => w.text === 'drop');
  clickWord(drop);
  await sleep(400);
  ok('clicking a word moves the playhead to it', Math.abs(api.player.time - said[drop]!.startUs) < 100_000, { at: api.player.time / S, word: said[drop]!.startUs / S });
  ok('the word pick shows', $$('.te-word.on').length === 1, $$('.te-word.on').length);
  // Pictures of the dialog, light and dark (selftest-out/textedit-*.png).
  const theme = getPrefs().theme;
  for (const mode of ['light', 'dark'] as const) { setTheme({ ...theme, mode }); await sleep(300); await ace.capture(`textedit-${mode}`); }
  setTheme(theme);
  await sleep(200);

  // --- Deleting a word --------------------------------------------------------------------------
  const um = said[0]!;
  clickWord(0);
  await sleep(200);
  await press('Delete');
  const cut1 = api.getTimeline();
  const after1 = transcriptWords(cut1);
  ok('deleting “um” takes it out of the transcript', shown().join(' ').split(' ').indexOf('um') < 0 && after1.every((w) => w.text !== 'um'), shown().join(' '));
  ok('and the edit is shorter by exactly its time', Math.abs(timelineDuration(cut1) - (start - (um.endUs - um.startUs))) < 2, { cutS: (start - timelineDuration(cut1)) / S, wordS: (um.endUs - um.startUs) / S });
  ok('the caption that said only that goes with it', cut1.overlays.filter((o) => o.caption).length === base.overlays.filter((o) => o.caption).length - 1);
  ok('the video is still one recording either side of the cut', cut1.clips[0]!.inUs === 0 && Math.abs(cut1.clips[0]!.outUs - um.startUs) < 2 && Math.abs(cut1.clips[1]!.inUs - um.endUs) < 2,
    { first: [cut1.clips[0]!.inUs / S, cut1.clips[0]!.outUs / S], second: cut1.clips[1]!.inUs / S });
  ok('the dialog stays open for the next cut', !!$('.text-edit-dialog'));
  ok('it says what it did', !!$('.text-edit-dialog .notice-text')?.textContent?.includes('cut out'), $('.text-edit-dialog .notice-text')?.textContent);

  // --- Deleting words that run across the join between the two clips ---------------------------
  const now = transcriptWords(cut1);
  const from = now.findIndex((w) => w.text === 'that'), to = now.findIndex((w) => w.text === 'big');
  const room = now[to]!.endUs - now[from]!.startUs;
  clickWord(from);
  await sleep(150);
  clickWord(to, true);
  await sleep(150);
  ok('Shift-click picks a run of words', $$('.te-word.on').length === to - from + 1, $$('.te-word.on').length);
  const before2 = timelineDuration(cut1);
  await press('Delete');
  const cut2 = api.getTimeline();
  ok('deleting words across the join cuts on both sides of it', Math.abs(before2 - timelineDuration(cut2) - room) < 2, { cutS: (before2 - timelineDuration(cut2)) / S, wordsS: room / S });
  ok('the pictures still follow on from each other', cut2.clips.every((c) => c.outUs > c.inUs) && cut2.clips.length >= 2, cut2.clips.map((c) => [c.inUs / S, c.outUs / S]));
  ok('no deleted word is left in the captions', ['that', 'was', 'big'].every((t) => !transcriptWords(cut2).some((w) => w.text === t)), transcriptWords(cut2).map((w) => w.text).join(' '));

  // --- Undo ------------------------------------------------------------------------------------
  api.run!('undo');
  await sleep(300);
  api.run!('undo');
  await sleep(300);
  const back = api.getTimeline();
  ok('undo puts the words and the video back', Math.abs(timelineDuration(back) - start) < 2 && transcriptWords(back).length === said.length, { s: timelineDuration(back) / S, words: transcriptWords(back).length });
  ok('the transcript is back in the dialog', shown().join(' ') === said.map((w) => w.text).join(' '), shown().join(' '));

  // It plays, as the timeline is now.
  api.player.seek(0);
  await sleep(300);
  api.player.play();
  await sleep(1500);
  const played = api.player.time;
  api.player.pause();
  ok('the edit plays after the cuts', played > 0.8 * S, played / S);

  // --- An edit with nothing said yet ------------------------------------------------------------
  [...document.querySelectorAll<HTMLButtonElement>('.text-edit-dialog .modal-actions button')].find((b) => b.textContent?.trim() === 'Done')?.click();
  await until(() => !$('.text-edit-dialog'));
  api.setTimeline(plain);
  await sleep(300);
  api.run!('textEdit');
  const empty = await until(() => !!$('.text-edit-dialog'));
  ok('with no transcript it offers to listen first', empty && !!$$('.text-edit-dialog .modal-actions button').find((b) => b.textContent?.trim() === 'Listen to the clips'), $$('.text-edit-dialog .modal-actions button').map((b) => b.textContent));
  [...document.querySelectorAll<HTMLButtonElement>('.text-edit-dialog .modal-actions button')].find((b) => b.textContent?.trim() === 'Cancel')?.click();
  await until(() => !$('.text-edit-dialog'));
  ok('closing it leaves the edit alone', timelineDuration(api.getTimeline()) === timelineDuration(plain));

  return { ...out, fails };
}
