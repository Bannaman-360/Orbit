// What each clip in Media is known for, for Search (rideSearch.ts in @ace/project): its ride data,
// where it was, when it was recorded, and what was said in it. Spoken words are written down once
// per file with Whisper, on request ("Listen for spoken words"), and kept in the data folder's
// `words/`, so a search never waits for them. Named places are the rider's own, kept for every
// project.

import { addClip, emptyTimeline, newClip, PLACE_RADIUS_M, type ClipFacts, type Place, type Spoken } from '@ace/project';
import { useSyncExternalStore } from 'react';
import { ensureModel } from './aiModels';
import { ace, baseName } from './api';
import type { Media } from './media';
import { editSpeech, listen, WHISPER } from './subtitles';

const STEP = 100_000;
const ROUTE_STEP = 2_000_000;
const WORDS_VERSION = 1;

// --- Change notices (a search shows new words or places as soon as they're known) --------------
let version = 0;
const subs = new Set<() => void>();
const changed = () => { version++; for (const f of subs) f(); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** Re-renders when words are heard or places change. */
export const useSearchData = () => useSyncExternalStore(subscribe, () => version);

// --- Places ---------------------------------------------------------------------------------
const PLACES_KEY = 'ace.places.v1';
let places: Place[] = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(PLACES_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((p): p is Place => !!p && typeof p.id === 'string' && typeof p.name === 'string' && Number.isFinite(p.lat) && Number.isFinite(p.lon)).map((p) => ({ ...p, radiusM: Number.isFinite(p.radiusM) && p.radiusM > 0 ? p.radiusM : PLACE_RADIUS_M })) : [];
  } catch { return []; }
})();
export const getPlaces = () => places;
export function setPlaces(next: Place[]) {
  places = next;
  try { localStorage.setItem(PLACES_KEY, JSON.stringify(places)); } catch { /* private mode */ }
  changed();
}
export function addPlace(name: string, at: { lat: number; lon: number }): Place {
  const p: Place = { id: `pl${Date.now().toString(36)}`, name: name.trim() || 'New place', lat: at.lat, lon: at.lon, radiusM: PLACE_RADIUS_M };
  setPlaces([...places, p]);
  return p;
}

// --- Ride facts -------------------------------------------------------------------------------
const facts = new WeakMap<Media, ClipFacts>();
const words = new Map<string, Spoken[] | null>();

/** Where a clip mostly was: the middle of its route (for naming a place). */
export function clipCentre(m: Media): { lat: number; lon: number } | null {
  const tm = m.telemetry;
  return tm.hasGps ? tm.latLonAt(m.durationUs / 2) : null;
}

/** A clip's facts (worked out once per clip; words added once they're known). */
export function clipFacts(m: Media): ClipFacts {
  let f = facts.get(m);
  if (!f) {
    const tm = m.telemetry, n = Math.floor(m.durationUs / STEP);
    const speed = tm.hasGps ? Float32Array.from({ length: n }, (_, i) => tm.speedAt(i * STEP)) : undefined;
    const g = tm.hasAccel ? Float32Array.from({ length: n }, (_, i) => tm.gforceAt(i * STEP)) : undefined;
    const route = tm.hasGps
      ? Array.from({ length: Math.floor(m.durationUs / ROUTE_STEP) + 1 }, (_, i) => { const p = tm.latLonAt(i * ROUTE_STEP)!; return { t: i * ROUTE_STEP, ...p }; }).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon))
      : undefined;
    f = {
      key: m.path, name: baseName(m.path), durationUs: m.durationUs, stepUs: STEP, speed, g, route, is360: m.is360,
      jumps: tm.jumps({}), hilights: m.hilights, ...(m.info.created ? { created: m.info.created.getTime() } : {}),
    };
    facts.set(m, f);
  }
  if (!words.has(m.path)) void loadWords(m.path);
  f.words = words.get(m.path) ?? undefined;
  return f;
}

// --- Spoken words -----------------------------------------------------------------------------
interface WordsFile { version: number; language: string; words: Spoken[] }

/** Loads words heard earlier (once). Null: not listened to yet. */
async function loadWords(path: string): Promise<Spoken[] | null> {
  if (words.has(path)) return words.get(path) ?? null;
  words.set(path, null);
  try {
    const f = await ace.wordsPath(path);
    if (!f.exists) return null;
    const w = JSON.parse(new TextDecoder().decode(await ace.readAll(f.path))) as WordsFile;
    if (w.version !== WORDS_VERSION || !Array.isArray(w.words)) return null;
    words.set(path, w.words);
    changed();
    return w.words;
  } catch { return null; }
}

/** Has this clip been listened to? (Clips without sound count as done.) */
export const heard = (m: Media) => !m.info.audioTracks.length || !!words.get(m.path);

export interface ListenProgress { done: number; of: number; name: string; fraction: number; stage: 'download' | 'sound' | 'listen' }

/** Writes down what's said in each clip not listened to yet; keeps the words on disk. */
export async function listenToClips(media: Media[], language: string, onProgress: (p: ListenProgress) => void, signal: AbortSignal): Promise<number> {
  const todo = media.filter((m) => !heard(m));
  let found = 0;
  if (!todo.length) return 0;
  onProgress({ done: 0, of: todo.length, name: '', fraction: 0, stage: 'download' });
  await ensureModel(WHISPER);
  for (const [i, m] of todo.entries()) {
    if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
    const name = baseName(m.path);
    onProgress({ done: i, of: todo.length, name, fraction: 0, stage: 'sound' });
    const pcm = await editSpeech(addClip(emptyTimeline(), newClip(m.path, m.durationUs, m.is360)));
    const heardNow: Spoken[] = [];
    let lang = language;
    if (pcm) {
      const r = await listen(pcm, language, (fraction) => onProgress({ done: i, of: todo.length, name, fraction, stage: 'listen' }), signal);
      lang = r.language;
      for (const s of r.segments) if (s.text.trim()) heardNow.push({ startUs: Math.round(s.start * 1e6), endUs: Math.round(s.end * 1e6), text: s.text.trim() });
    }
    found += heardNow.length;
    words.set(m.path, heardNow);
    const f = facts.get(m);
    if (f) f.words = heardNow;
    try { const p = await ace.wordsPath(m.path); await ace.writeFile(p.path, JSON.stringify({ version: WORDS_VERSION, language: lang, words: heardNow } satisfies WordsFile)); } catch { /* heard again next time */ }
    changed();
  }
  return found;
}

/** For checks: forget words kept in memory (so they're read from disk again). */
export const forgetWords = () => { words.clear(); changed(); };
