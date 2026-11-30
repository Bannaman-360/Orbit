// The Projects page: save an edit with a name, later changes saved into it as you go, the page
// listing it, rename, duplicate, New project, and opening a project again.
// (Move to Trash isn't tried: it would put test files in the user's real Trash.)

import { addClip, emptyTimeline, newClip } from '@ace/project';
import { ace } from './api';
import { getMedia } from './media';
import type { EditorApi } from './selftest';
import { sleep } from './sleep';

const $$ = (q: string) => [...document.querySelectorAll<HTMLElement>(q)];
const typeInto = (el: HTMLInputElement, text: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const until = async (f: () => boolean, ms = 5000) => { const t = performance.now(); while (!f() && performance.now() - t < ms) await sleep(50); return f(); };

export async function projectsCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };
  const tag = Date.now().toString(36);
  const name = `Test ride ${tag}`;
  const all = await ace.listFixtures();
  const a = await getMedia(all.find((f) => f.endsWith('GX010133.MP4'))!);
  const b = await getMedia(all.find((f) => f.endsWith('GX010132.MP4'))!);
  await api.importPaths([a.path, b.path]);
  api.setTimeline(addClip(emptyTimeline(), newClip(a.path, a.durationUs, false)));
  await sleep(400);

  // Save: asks for a name, then it's in Projects.
  api.run!('save');
  await until(() => !!document.querySelector('input[aria-label="Project name"]'));
  typeInto(document.querySelector<HTMLInputElement>('input[aria-label="Project name"]')!, name);
  await sleep(100);
  document.querySelector<HTMLFormElement>('form[aria-label="Save project"]')!.requestSubmit();
  await sleep(800);
  let list = await ace.projectsList();
  const saved = list.find((p) => p.name === name);
  ok('saving asks for a name and puts the edit in Projects', !!saved && saved.inLibrary && saved.clips === 1, saved ? { name: saved.name, clips: saved.clips } : list.map((p) => p.name).slice(0, 5));
  ok('with a picture that lasts after the app quits', !!saved?.thumb?.startsWith('data:image/'), saved?.thumb?.slice(0, 30));

  // A later change goes into the project by itself.
  api.setTimeline(addClip(api.getTimeline(), newClip(b.path, b.durationUs, false)));
  await sleep(2000);
  const text = saved ? (await ace.projectsOpen(saved.path)).text : '{}';
  ok('later changes are saved into it as you go', (JSON.parse(text).timeline?.clips?.length ?? 0) === 2, JSON.parse(text).timeline?.clips?.length);

  // The Projects page lists it, marked as open now.
  api.run!('projects');
  await until(() => $$('.project-card').some((c) => c.textContent?.includes(name)));
  const card = () => $$('.project-card').find((c) => c.querySelector('b')?.textContent === name || c.querySelector('input.project-rename'));
  ok('the Projects page lists it as open now', !!card() && /Open now/.test(card()!.textContent ?? '') && /2 clips/.test(card()!.textContent ?? ''), card()?.textContent);
  await sleep(700); // (after it fades in)
  await ace.capture('projects-page');

  // Hovering a thumbnail lifts it but keeps the picture filling it (no shrinking or tiling).
  const thumb = card()!.querySelector<HTMLElement>('.project-thumb')!;
  const tr = thumb.getBoundingClientRect();
  await ace.selftestInput({ type: 'mouseMove', x: Math.round(tr.x + tr.width / 2), y: Math.round(tr.y + tr.height / 2), button: 'left', modifiers: [] });
  await until(() => thumb.matches(':hover'), 1500);
  await sleep(300);
  const hs = getComputedStyle(thumb);
  ok('hovering a project keeps its picture filling the frame', thumb.matches(':hover') && hs.backgroundSize === 'cover' && hs.backgroundRepeat === 'no-repeat' && hs.backgroundPositionX === '50%' && hs.backgroundPositionY === '50%', { hover: thumb.matches(':hover'), size: hs.backgroundSize, repeat: hs.backgroundRepeat, pos: `${hs.backgroundPositionX} ${hs.backgroundPositionY}` });
  await ace.selftestInput({ type: 'mouseMove', x: 4, y: 4, button: 'left', modifiers: [] });

  // Rename on the page.
  card()!.querySelector('b')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await until(() => !!document.querySelector('input.project-rename'));
  const field = document.querySelector<HTMLInputElement>('input.project-rename')!;
  field.value = `${name} renamed`;
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await until(() => $$('.project-card b').some((e) => e.textContent === `${name} renamed`));
  list = await ace.projectsList();
  ok('renames it', list.some((p) => p.name === `${name} renamed`) && !list.some((p) => p.name === name), list.map((p) => p.name).filter((n) => n.includes(tag)));

  // Duplicate from its menu.
  const renamed = () => $$('.project-card').find((c) => c.querySelector('b')?.textContent === `${name} renamed`)!;
  renamed().querySelector<HTMLButtonElement>('.project-more')!.click();
  await sleep(200);
  $$('button, [role="menuitem"]').find((e) => e.textContent?.trim() === 'Duplicate')?.click();
  await until(() => $$('.project-card b').some((e) => e.textContent === `${name} renamed copy`));
  ok('duplicates it', (await ace.projectsList()).some((p) => p.name === `${name} renamed copy`));

  // New project: an empty edit (the renamed project stays as it was).
  $$('.projects button.primary').find((e) => /New project/.test(e.textContent ?? ''))!.click();
  await until(() => !document.querySelector('.projects'));
  await sleep(300);
  ok('New project starts an empty edit', api.getTimeline().clips.length === 0 && !document.querySelector('.projects'));

  // Open the copy again from the page.
  api.run!('projects');
  await until(() => $$('.project-card b').some((e) => e.textContent === `${name} renamed copy`));
  $$('.project-card').find((c) => c.querySelector('b')?.textContent === `${name} renamed copy`)!.querySelector<HTMLButtonElement>('.project-thumb')!.click();
  await until(() => api.getTimeline().clips.length === 2, 8000);
  ok('opens a project again from the page', api.getTimeline().clips.length === 2 && !document.querySelector('.projects'), api.getTimeline().clips.length);

  // An edit that was never saved: opening another project asks to save it first.
  const sheet = () => document.querySelector<HTMLFormElement>('form[aria-label="Save this edit first"]');
  const sheetButton = (label: string) => [...(sheet()?.querySelectorAll('button') ?? [])].find((e) => e.textContent?.trim() === label) as HTMLButtonElement | undefined;
  const openCopy = async () => {
    api.run!('projects');
    await until(() => $$('.project-card b').some((e) => e.textContent === `${name} renamed copy`));
    $$('.project-card').find((c) => c.querySelector('b')?.textContent === `${name} renamed copy`)!.querySelector<HTMLButtonElement>('.project-thumb')!.click();
  };
  api.run!('newProject');
  await until(() => api.getTimeline().clips.length === 0);
  await sleep(300);
  api.setTimeline(addClip(api.getTimeline(), newClip(a.path, a.durationUs, false)));
  await sleep(300);
  await openCopy();
  await until(() => !!sheet());
  ok('opening another project asks to save a never-saved edit first, with a name', !!sheet() && !!sheet()!.querySelector('input[aria-label="Project name"]') && !!sheetButton('Don’t save') && !!sheetButton('Cancel') && !!sheetButton('Save'));
  await ace.capture('projects-save-first');
  sheetButton('Cancel')?.click();
  await until(() => !sheet());
  await sleep(300);
  ok('Cancel keeps the edit open', !sheet() && api.getTimeline().clips.length === 1, api.getTimeline().clips.length);
  if (document.querySelector('.projects')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await until(() => !document.querySelector('.projects'));
  const before = (await ace.projectsList()).length;
  await openCopy();
  await until(() => !!sheet());
  sheetButton('Don’t save')?.click();
  await until(() => api.getTimeline().clips.length === 2, 8000);
  const after = (await ace.projectsList()).length;
  ok('Don’t save opens the other project and keeps nothing', api.getTimeline().clips.length === 2 && after === before, { clips: api.getTimeline().clips.length, added: after - before });

  // New project asks too, and Save keeps the edit in Projects under the name given.
  api.run!('newProject');
  await until(() => api.getTimeline().clips.length === 0);
  await sleep(300);
  api.setTimeline(addClip(api.getTimeline(), newClip(b.path, b.durationUs, false)));
  await sleep(300);
  api.run!('newProject');
  await until(() => !!sheet());
  typeInto(sheet()!.querySelector<HTMLInputElement>('input[aria-label="Project name"]')!, `${name} kept`);
  await sleep(100);
  sheet()!.requestSubmit();
  await until(() => !sheet() && api.getTimeline().clips.length === 0, 8000);
  const kept = (await ace.projectsList()).find((p) => p.name === `${name} kept`);
  ok('New project asks too, and Save keeps the edit in Projects with its name', !!kept && kept.clips === 1 && api.getTimeline().clips.length === 0, kept ? { clips: kept.clips } : null);
  // (An empty edit just goes, with no question.)
  api.run!('newProject');
  await sleep(500);
  ok('an empty edit doesn’t ask', !sheet());

  // Esc closes the page.
  api.run!('projects');
  await until(() => !!document.querySelector('.projects'));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep(200);
  ok('Esc closes the page', !document.querySelector('.projects'));
  return { fails, ...out };
}
