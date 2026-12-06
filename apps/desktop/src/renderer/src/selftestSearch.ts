// Search by what happened (milestone 7) on a real pump-track lap: jumps, speed, a named place and
// spoken words, found by the search itself and then through the Media panel as a rider types them,
// with a smart bin and a found moment added to the timeline.

import { emptyTimeline, parseSearch, searchClips } from '@ace/project';
import { ace } from './api';
import { getMedia } from './media';
import { addPlace, clipCentre, clipFacts, forgetWords, getPlaces, heard, listenToClips, setPlaces } from './rideFacts';
import type { EditorApi } from './selftest';
import { sleep } from './sleep';
import { getPrefs, setTheme } from './ui/prefs';

const S = 1e6;
const $ = (q: string) => document.querySelector<HTMLElement>(q);
const $$ = (q: string) => [...document.querySelectorAll<HTMLElement>(q)];
const NOW = Date.now() - new Date().getTimezoneOffset() * 60_000;

function typeSearch(text: string) {
  const el = $('.bin-filter input[type=search]') as HTMLInputElement | null;
  if (!el) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}
async function until(f: () => boolean, ms = 3000) { for (const t = performance.now(); !f() && performance.now() - t < ms;) await sleep(50); return f(); }

export async function searchCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };
  const all = await ace.listFixtures();
  // The lap has jumps but no GPS fix; the longer ride has GPS (up to about 50 km/h).
  const lap = all.find((f) => f.endsWith('GS010083.360'))!, rideFile = all.find((f) => f.endsWith('GS010144.360'))!;
  const [m, ride] = await Promise.all([getMedia(lap), getMedia(rideFile)]);
  const savedPlaces = getPlaces();
  setPlaces([]);
  try {
    // --- The search on its own ---------------------------------------------------------------------
    const t0 = performance.now();
    const facts = clipFacts(m);
    const factsMs = Math.round(performance.now() - t0);
    const find = (text: string) => searchClips([facts], parseSearch(text, getPlaces(), NOW));
    const jumps = m.telemetry.jumps({});
    const found = find('jumps');
    ok('every jump is found', jumps.length >= 3 && found.length === jumps.length && found.every((f, i) => f.peakUs === jumps[i]!.endUs), { jumps: jumps.length, found: found.map((f) => f.label), factsMs });
    const big = find('big jumps');
    ok('big jumps are the biggest of them', big.length >= 1 && big.length < jumps.length && big.every((b) => found.some((f) => f.peakUs === b.peakUs)), big.map((f) => f.label));
    const rf = clipFacts(ride);
    const findRide = (text: string) => searchClips([facts, rf], parseSearch(text, getPlaces(), NOW));
    ok('a clip without GPS has no speed to find', find('fastest').length === 0);
    const best = findRide('fastest')[0];
    ok('top speed is found where it was fastest', !!best && best.kind === 'speed' && best.key === rideFile && Math.abs(best.score - ride.telemetry.maxSpeed) < 1, { label: best?.label, max: ride.telemetry.maxSpeed * 3.6 });
    const over30 = findRide('faster than 30 km/h');
    ok('stretches over 30 km/h', over30.length >= 1 && over30.every((f) => f.kind === 'speed' && f.score >= 30 / 3.6), over30.map((f) => f.label));
    const over = findRide(`faster than ${Math.floor(ride.telemetry.maxSpeed * 3.6) + 5} km/h`);
    ok('nothing is faster than the top speed', over.length === 0, over.length);
    ok('a date the lap wasn’t recorded finds nothing', find('jumps 2001').length === 0);
    ok('the lap has its recording date', !!m.info.created && find(`jumps ${m.info.created.toISOString().slice(0, 10)}`).length === jumps.length, m.info.created?.toISOString());

    // A named place.
    const centre = clipCentre(ride);
    ok('a clip without GPS has no place', !clipCentre(m));
    ok('the ride has GPS to name a place from', !!centre);
    if (centre) addPlace('Bike park', centre);
    const there = findRide('bike park');
    ok('a named place finds the time spent there, and only that ride', there.length >= 1 && there.every((f) => f.key === rideFile) && parseSearch('fast at bike park', getPlaces(), NOW).places.length === 1, there.map((f) => f.label));
    ok('fast riding at the place', findRide('fast at bike park').length >= 1);
    ok('and none at a place far away', (() => { setPlaces([{ ...getPlaces()[0]!, lat: centre!.lat + 1 }]); const n = findRide('bike park').length + findRide('fast at bike park').length; setPlaces([]); if (centre) addPlace('Bike park', centre); return n === 0; })());

    // --- Spoken words: listened to once, kept on disk ------------------------------------------
    const t1 = performance.now();
    await listenToClips([m], 'en', () => {}, new AbortController().signal);
    const listenMs = Math.round(performance.now() - t1);
    const file = await ace.wordsPath(lap);
    ok('the lap is listened to and its words kept', heard(m) && file.exists, { listenMs, said: clipFacts(m).words?.map((w) => w.text) });
    // Known words, as if they were heard, read back from disk.
    await ace.writeFile(file.path, JSON.stringify({ version: 1, language: 'en', words: [{ startUs: 3 * S, endUs: 4.5 * S, text: "Let's go!" }] }));
    forgetWords();
    await getMedia(lap).then((x) => clipFacts(x));
    await until(() => !!clipFacts(m).words?.length);
    const said = find("let's go");
    ok('spoken words are found where they were said', said.length === 1 && said[0]!.kind === 'words' && said[0]!.startUs === 2.5 * S, said.map((f) => f.label));

    // --- Through the Media panel ---------------------------------------------------------------
    await api.importPaths([lap, rideFile]);
    api.setTimeline(emptyTimeline());
    await until(() => !!$('.bin-filter input[type=search]'));
    ok('Media has a search box', typeSearch('jumps'));
    await until(() => $$('.bin-moment').length > 0);
    ok('typing “jumps” lists each jump', $$('.bin-moment').length === jumps.length + rf.jumps.length, $$('.bin-moment').map((e) => e.textContent));
    ok('it shows what it understood', $$('.bin-chip').some((c) => c.textContent === 'Jumps'));
    ok('the ride shows where it was recorded', $$('.bin-item').some((e) => /Bike park/.test(e.textContent ?? '')));
    typeSearch('fast at bike park');
    await until(() => $$('.bin-chip').some((c) => c.textContent === 'At Bike park'));
    ok('a named place is understood', $$('.bin-chip').map((c) => c.textContent).join('|') === 'Fast riding|At Bike park', $$('.bin-chip').map((c) => c.textContent));
    const save = $$('.bin-save-smart')[0] as HTMLButtonElement | undefined;
    save?.click();
    await until(() => !!$('.bin-folder.smart'));
    typeSearch('');
    await until(() => !$('.bin-search'));
    const smartItems = $$('.bin-folder.smart .bin-item').map((e) => e.textContent ?? '');
    ok('a search is kept as a smart bin holding just the ride', $('.bin-folder.smart .bin-folder-name')?.textContent === 'Fast riding, At Bike park' && smartItems.length === 1 && smartItems[0]!.includes('GS010144'), { name: $('.bin-folder.smart .bin-folder-name')?.textContent, smartItems });
    ok('the smart bin is saved with the project', /"query":"fast at bike park"/.test(api.saveText?.() ?? ''));
    typeSearch('jumps');
    await until(() => $$('.bin-moment').length === jumps.length + rf.jumps.length);
    // Pictures of the panel, light and dark (selftest-out/search-*.png).
    const theme = getPrefs().theme;
    for (const mode of ['light', 'dark'] as const) { setTheme({ ...theme, mode }); await sleep(300); await ace.capture(`search-${mode}`); }
    setTheme(theme);
    const add = $$('.bin-moment')[0]?.querySelector<HTMLButtonElement>('button[aria-label="Add to timeline"]');
    add?.click();
    await until(() => api.getTimeline().clips.length === 1);
    const c = api.getTimeline().clips[0];
    ok('＋ adds just that moment to the timeline', !!c && c.inUs === Math.max(0, found[0]!.startUs) && c.outUs === found[0]!.endUs, c && { inS: c.inUs / S, outS: c.outUs / S });
    typeSearch('');
  } finally {
    setPlaces(savedPlaces);
  }
  return { ...out, fails };
}
