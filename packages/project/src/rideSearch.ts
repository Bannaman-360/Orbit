// Search by what happened (milestone 7). Premiere's Search panel and Resolve's IntelliSearch find
// shots by what they look like and by what is said in them; neither reads the camera's ride data.
// Here a rider types what they remember ("big jumps at the pump track", "over 40 km/h",
// "yesterday", "said let's go") and gets the moments, not just the files: every jump, fast
// stretch, HiLight, hard hit, stop or spoken phrase that matches, with where it starts and ends.
// Like Premiere, spoken words match as exact text. Searches can be kept as smart bins (as in
// Resolve) that fill themselves as clips are added.
// Pure maths: the app gathers each clip's facts (rideFacts.ts) and shows what's found.

import type { RideSignals } from './autoEdit';
import type { Spoken } from './captions';

const S = 1e6;
const KMH = 3.6, MPH = 2.236936;

/** Everything known about one clip, for searching. */
export interface ClipFacts extends RideSignals {
  /** File name, for matching names. */
  name: string;
  is360?: boolean;
  /** When it was recorded, as the camera's clock read it (ms; its UTC fields are the wall clock). */
  created?: number;
  /** Where the camera was, a few seconds apart (media µs, degrees). */
  route?: { t: number; lat: number; lon: number }[];
  /** What was said, once it has been listened to. */
  words?: Spoken[];
}

/** A place the rider named. */
export interface Place { id: string; name: string; lat: number; lon: number; radiusM: number }
export const PLACE_RADIUS_M = 300;

export type FoundKind = 'jump' | 'speed' | 'hilight' | 'hard' | 'still' | 'words' | 'clip';

/** One thing found: a stretch of a clip (media µs). */
export interface Found {
  key: string;
  kind: FoundKind;
  startUs: number;
  endUs: number;
  /** The heart of it: a landing, the fastest point, a HiLight. */
  peakUs: number;
  /** Bigger is better (air time, speed, G…), for "best first". */
  score: number;
  /** In a rider's words: "Jump · 0.8 s in the air, 6 m". */
  label: string;
}

export interface SearchQuery {
  jumps?: { minAirS?: number; minDistM?: number; big?: boolean };
  speed?: { minMs?: number; top?: boolean };
  hilights?: boolean;
  hard?: boolean;
  still?: boolean;
  /** Spoken (or file name) text, exact words. */
  phrase?: string;
  places: Place[];
  /** Recorded between (wall-clock ms). */
  when?: { from: number; to: number };
  kind360?: boolean;
  /** Superlatives ("biggest", "fastest"): show the best first. */
  best: boolean;
  /** Speeds in labels. */
  mph: boolean;
  /** What it understood, to show as chips. */
  understood: string[];
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WORDS: Record<string, 'jump' | 'big' | 'best' | 'speed' | 'top' | 'hilight' | 'hard' | 'still' | '360' | 'regular'> = {};
const set = (kind: (typeof WORDS)[string], ws: string) => ws.split(' ').forEach((w) => { WORDS[w] = kind; });
set('jump', 'jump jumps jumped jumping air airtime airs drop drops send sends gap gaps');
set('big', 'big bigger huge massive large high');
set('best', 'biggest largest longest best highest');
set('speed', 'fast faster speed speedy quick flat-out');
set('top', 'fastest quickest');
set('hilight', 'hilight hilights highlight highlights tag tags tagged');
set('hard', 'crash crashes crashed hit hits hard slam slams landing landings impact impacts bump bumps rough');
set('still', 'stop stopped stops stopping standing still rest resting break parked');
set('360', '360');
set('regular', 'regular');
const SKIP = new Set(('a an and at by clip clips every find for from i in is it me moment moments my near of on or over above more than ride rides riding '
  + 'show some that the there to under was were when where with video videos any all who what km kmh mph s').split(' '));

/** Turns what a rider typed into a search. `now` is the wall clock (local time read as UTC). */
export function parseSearch(text: string, places: readonly Place[], now: number, mph = false): SearchQuery {
  const q: SearchQuery = { places: [], best: false, mph, understood: [] };
  let t = ` ${text.toLowerCase().replace(/[’‘]/g, "'")} `;
  const take = (re: RegExp, f: (m: RegExpMatchArray) => void) => { t = t.replace(re, (...a) => { f(a as unknown as RegExpMatchArray); return ' '; }); };
  const words: string[] = [];
  take(/"([^"]+)"|“([^”]+)”/g, (m) => { words.push((m[1] ?? m[2] ?? '').trim()); });
  take(/\bsaid\s+(.+)$/g, (m) => { words.push(m[1]!.trim()); });
  // Numbers with units.
  take(/(\d+(?:[.,]\d+)?)\s*(km\/?h|kph|kmh|mph|m\/s)/g, (m) => {
    const v = parseFloat(m[1]!.replace(',', '.')), u = m[2]!;
    q.speed = { ...q.speed, minMs: u === 'mph' ? v / MPH : u === 'm/s' ? v : v / KMH };
    if (u === 'mph') q.mph = true;
  });
  take(/(\d+(?:[.,]\d+)?)\s*(s|sec|secs|seconds?)\b/g, (m) => { q.jumps = { ...q.jumps, minAirS: parseFloat(m[1]!.replace(',', '.')) }; });
  take(/(\d+(?:[.,]\d+)?)\s*(m|metres?|meters?|ft|feet)\b/g, (m) => {
    const v = parseFloat(m[1]!.replace(',', '.'));
    q.jumps = { ...q.jumps, minDistM: /^f/.test(m[2]!) ? v * 0.3048 : v };
  });
  // Places, longest names first.
  for (const p of [...places].sort((a, b) => b.name.length - a.name.length)) {
    const name = p.name.trim().toLowerCase();
    if (!name) continue;
    const re = new RegExp(`(^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`, 'g');
    if (re.test(t)) { q.places.push(p); t = t.replace(re, ' '); }
  }
  // When.
  const day = 86_400_000, today = Math.floor(now / day) * day;
  const range = (from: number, to: number, what: string) => { q.when = { from, to }; q.understood.push(what); };
  take(/\btoday\b/g, () => range(today, today + day, 'Recorded today'));
  take(/\byesterday\b/g, () => range(today - day, today, 'Recorded yesterday'));
  take(/\b(this|last) (week|month)\b/g, (m) => {
    const span = m[2] === 'week' ? 7 * day : 30 * day;
    range(m[1] === 'this' ? now - span : now - 2 * span, m[1] === 'this' ? today + day : now - span, `Recorded ${m[1]} ${m[2]}`);
  });
  take(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => { const d = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!); range(d, d + day, `Recorded ${m[1]}-${m[2]}-${m[3]}`); });
  take(new RegExp(`\\b(${MONTHS.join('|')}|${MONTHS.map((x) => x.slice(0, 3)).join('|')})\\b(?:\\s+(\\d{4}))?`, 'g'), (m) => {
    const mi = MONTHS.findIndex((x) => x.startsWith(m[1]!)), n = new Date(now);
    const y = m[2] ? +m[2] : n.getUTCMonth() >= mi ? n.getUTCFullYear() : n.getUTCFullYear() - 1;
    range(Date.UTC(y, mi, 1), Date.UTC(y, mi + 1, 1), `Recorded in ${MONTHS[mi]![0]!.toUpperCase()}${MONTHS[mi]!.slice(1)} ${y}`);
  });
  take(/\b(20\d\d)\b/g, (m) => { if (!q.when) range(Date.UTC(+m[1]!, 0, 1), Date.UTC(+m[1]! + 1, 0, 1), `Recorded in ${m[1]}`); });
  // Words.
  const rest: string[] = [];
  let big = false;
  for (const w of t.split(/[^a-z0-9'/-]+/).filter(Boolean)) {
    const k = WORDS[w];
    if (k === 'jump') q.jumps = { ...q.jumps };
    else if (k === 'big') big = true;
    else if (k === 'best') { big = true; q.best = true; }
    else if (k === 'speed') q.speed = { ...q.speed };
    else if (k === 'top') { q.speed = { ...q.speed, top: true }; q.best = true; }
    else if (k === 'hilight') q.hilights = true;
    else if (k === 'hard') q.hard = true;
    else if (k === 'still') q.still = true;
    else if (k === '360') q.kind360 = true;
    else if (k === 'regular') q.kind360 = false;
    else if (!SKIP.has(w) && !/^\d+$/.test(w)) rest.push(w);
  }
  if (big && !q.jumps && !q.speed && !q.hard) q.jumps = {};
  if (big && q.jumps) q.jumps.big = true;
  if (big && q.hard) q.best = true;
  if (big && q.speed && !q.jumps) { q.speed.top = true; q.best = true; }
  const phrase = [...words, rest.join(' ')].filter(Boolean).join(' ').trim();
  if (phrase) q.phrase = phrase;
  // Chips, in the order a rider reads them.
  const sp = (ms: number) => (q.mph ? `${Math.round(ms * MPH)} mph` : `${Math.round(ms * KMH)} km/h`);
  const chips: string[] = [];
  if (q.jumps) {
    const j = q.jumps;
    chips.push(`${j.big ? 'Big jumps' : 'Jumps'}${j.minAirS !== undefined ? `, ${j.minAirS} s or more in the air` : ''}${j.minDistM !== undefined ? `, ${q.mph ? `${Math.round(j.minDistM / 0.3048)} ft` : `${j.minDistM} m`} or longer` : ''}`);
  }
  if (q.speed) chips.push(q.speed.minMs !== undefined ? `Faster than ${sp(q.speed.minMs)}` : q.speed.top ? 'Top speed' : 'Fast riding');
  if (q.hilights) chips.push('HiLights');
  if (q.hard) chips.push(q.best ? 'Hardest hits' : 'Hard hits');
  if (q.still) chips.push('Stopped');
  if (q.phrase) chips.push(`“${q.phrase}”`);
  for (const p of q.places) chips.push(`At ${p.name}`);
  if (q.kind360 !== undefined) chips.push(q.kind360 ? '360 clips' : 'Regular clips');
  q.understood = [...chips, ...q.understood];
  return q;
}

/** Nothing to look for. */
export const emptySearch = (q: SearchQuery) => !q.jumps && !q.speed && !q.hilights && !q.hard && !q.still && !q.phrase && !q.places.length && !q.when && q.kind360 === undefined;

/** Metres between two points. */
export function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Where the camera was at a media time (nearest route point). */
export function whereAt(c: ClipFacts, us: number): { lat: number; lon: number } | null {
  const r = c.route;
  if (!r?.length) return null;
  let best = r[0]!;
  for (const p of r) if (Math.abs(p.t - us) < Math.abs(best.t - us)) best = p;
  return best;
}

const inPlace = (c: ClipFacts, us: number, p: Place) => { const w = whereAt(c, us); return !!w && metresBetween(w, p) <= p.radiusM; };

/** Stretches where `ok(i)` holds for at least `minUs`, joining gaps shorter than `joinUs`. */
function runs(n: number, stepUs: number, ok: (i: number) => boolean, minUs: number, joinUs: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    if (!ok(i)) continue;
    const t = i * stepUs, last = out[out.length - 1];
    if (last && t - last[1] <= joinUs) last[1] = t + stepUs;
    else out.push([t, t + stepUs]);
  }
  return out.filter(([a, b]) => b - a >= minUs);
}

const norm = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
const fmtS = (us: number) => `${Math.round(us / S)} s`;

/** Everything in these clips that matches, best first or in the order the clips are given. */
export function searchClips(clips: readonly ClipFacts[], q: SearchQuery): Found[] {
  const spd = (ms: number) => (q.mph ? `${Math.round(ms * MPH)} mph` : `${Math.round(ms * KMH)} km/h`);
  const when = q.when;
  const pool = clips.filter((c) => (!when || (c.created !== undefined && c.created >= when.from && c.created < when.to))
    && (q.kind360 === undefined || !!c.is360 === q.kind360)
    && (!q.places.length || q.places.some((p) => c.route?.some((w) => metresBetween(w, p) <= p.radiusM))));
  const phrase = q.phrase ? norm(q.phrase) : '';
  const named = (c: ClipFacts) => !!phrase && norm(c.name).includes(phrase);
  const said = (c: ClipFacts) => (phrase ? (c.words ?? []).filter((w) => ` ${norm(w.text)} `.includes(` ${phrase} `)) : []);
  const events = !!(q.jumps || q.speed || q.hilights || q.hard || q.still);
  const out: Found[] = [];
  const add = (f: Found, c: ClipFacts) => {
    f.startUs = Math.max(0, f.startUs); f.endUs = Math.min(c.durationUs, f.endUs);
    if (q.places.length && !q.places.some((p) => inPlace(c, f.peakUs, p))) return;
    out.push(f);
  };
  // Fastest speed among the clips, for "fast" without a number.
  let topSpeed = 0;
  if (q.speed && q.speed.minMs === undefined) for (const c of pool) if (c.speed) for (let i = 0; i < c.speed.length; i++) { const v = c.speed[i]!; if (v > topSpeed) topSpeed = v; }
  // How big a big jump is: the top third, and at least 0.3 s in the air.
  let bigAir = 0;
  if (q.jumps?.big) {
    const all = pool.flatMap((c) => c.jumps.map((j) => j.airMs)).sort((a, b) => a - b);
    bigAir = Math.max(300, all.length ? all[Math.floor(all.length * 0.67)]! : 0);
  }

  for (const c of pool) {
    // With other things to find, words narrow them down to clips named or saying it.
    if (events && phrase && !named(c) && !said(c).length) continue;
    if (q.jumps) {
      const j = q.jumps;
      for (const x of c.jumps) {
        if (j.minAirS !== undefined && x.airMs < j.minAirS * 1000) continue;
        if (j.minDistM !== undefined && !(x.distanceM !== undefined && x.distanceM >= j.minDistM)) continue;
        if (j.big && x.airMs < bigAir) continue;
        const dist = x.distanceM !== undefined ? `, ${q.mph ? `${Math.round(x.distanceM / 0.3048)} ft` : `${Math.round(x.distanceM)} m`}` : '';
        add({ key: c.key, kind: 'jump', startUs: x.startUs - 1.5 * S, endUs: x.endUs + 1 * S, peakUs: x.endUs, score: x.airMs / 1000, label: `Jump · ${(x.airMs / 1000).toFixed(1)} s in the air${dist}` }, c);
      }
    }
    if (q.speed && c.speed) {
      const sp = c.speed, n = sp.length;
      const min = q.speed.minMs ?? topSpeed * 0.85;
      if (min > 0.5) {
        for (const [a, b] of runs(n, c.stepUs, (i) => sp[i]! >= min, 1 * S, 2 * S)) {
          let peak = a, pv = 0;
          for (let i = Math.floor(a / c.stepUs); i < Math.min(n, b / c.stepUs); i++) if (sp[i]! > pv) { pv = sp[i]!; peak = i * c.stepUs; }
          add({ key: c.key, kind: 'speed', startUs: a - 1 * S, endUs: b + 1 * S, peakUs: peak, score: pv, label: `Up to ${spd(pv)}` }, c);
        }
      }
    }
    if (q.hilights) for (const h of c.hilights) add({ key: c.key, kind: 'hilight', startUs: h - 3 * S, endUs: h + 2 * S, peakUs: h, score: 1, label: 'HiLight' }, c);
    if (q.hard && c.g) {
      // Peaks over 3 G, at least 3 s apart; a jump's landing counts as a hit too.
      const g = c.g, n = g.length, gap = Math.round((3 * S) / c.stepUs);
      let last = -gap;
      for (let i = 1; i < n - 1; i++) {
        const v = g[i]!;
        if (!(v >= 3) || v < g[i - 1]! || v < g[i + 1]!) continue;
        if (i - last < gap) { const prev = out[out.length - 1]; if (prev?.kind === 'hard' && prev.key === c.key && v > prev.score) { prev.score = v; prev.peakUs = i * c.stepUs; prev.label = `Hard hit · ${v.toFixed(1)} G`; } continue; }
        last = i;
        add({ key: c.key, kind: 'hard', startUs: i * c.stepUs - 2 * S, endUs: i * c.stepUs + 1.5 * S, peakUs: i * c.stepUs, score: v, label: `Hard hit · ${v.toFixed(1)} G` }, c);
      }
    }
    if (q.still && c.speed) {
      const sp = c.speed;
      for (const [a, b] of runs(sp.length, c.stepUs, (i) => sp[i]! < 0.8, 8 * S, 1 * S)) {
        add({ key: c.key, kind: 'still', startUs: a, endUs: b, peakUs: a, score: (b - a) / S, label: `Stopped · ${fmtS(b - a)}` }, c);
      }
    }
    if (!events && phrase) {
      const heard = said(c);
      for (const w of heard) add({ key: c.key, kind: 'words', startUs: w.startUs - 0.5 * S, endUs: w.endUs + 0.5 * S, peakUs: w.startUs, score: 1, label: `Said “${w.text.trim()}”` }, c);
      if (!heard.length && named(c)) out.push({ key: c.key, kind: 'clip', startUs: 0, endUs: c.durationUs, peakUs: 0, score: 0, label: 'Whole clip' });
    }
    if (!events && !phrase) {
      // Only where or when: the clip, or the stretches of it spent at the place.
      if (q.places.length && c.route?.length) {
        const r = c.route, here = (i: number) => q.places.some((p) => metresBetween(r[i]!, p) <= p.radiusM);
        let a = -1;
        for (let i = 0; i <= r.length; i++) {
          if (i < r.length && here(i)) { if (a < 0) a = i; continue; }
          if (a < 0) continue;
          const from = r[a]!.t, to = i < r.length ? r[i]!.t : c.durationUs;
          const p = q.places.find((x) => metresBetween(r[a]!, x) <= x.radiusM)!;
          out.push({ key: c.key, kind: 'clip', startUs: a === 0 ? 0 : from, endUs: to, peakUs: from, score: (to - from) / S, label: a === 0 && i === r.length ? `Whole clip · at ${p.name}` : `At ${p.name} · ${fmtS(to - from)}` });
          a = -1;
        }
      } else if (!q.places.length) out.push({ key: c.key, kind: 'clip', startUs: 0, endUs: c.durationUs, peakUs: 0, score: 0, label: 'Whole clip' });
    }
  }
  // A hard hit or fast stretch in a jump is shown as the jump; stretches of the same kind that
  // overlap join. Jumps and words are always listed one by one.
  out.sort((a, b) => (a.key === b.key ? a.startUs - b.startUs : 0));
  const merged: Found[] = [];
  for (const f of out) {
    const single = (k: FoundKind) => k === 'clip' || k === 'words' || k === 'hilight';
    const m = single(f.kind) ? undefined : merged.find((x) => x.key === f.key && !single(x.kind) && f.startUs < x.endUs && x.startUs < f.endUs && !(x.kind === 'jump' && f.kind === 'jump') && (x.kind === f.kind || x.kind === 'jump' || f.kind === 'jump'));
    if (!m) { merged.push({ ...f }); continue; }
    if (f.kind === 'jump' && m.kind !== 'jump') Object.assign(m, { kind: f.kind, label: f.label, peakUs: f.peakUs, score: f.score });
    else if (f.kind === m.kind && f.score > m.score) Object.assign(m, { label: f.label, peakUs: f.peakUs, score: f.score });
    m.startUs = Math.min(m.startUs, f.startUs); m.endUs = Math.max(m.endUs, f.endUs);
  }
  const order = new Map(clips.map((c, i) => [c.key, i]));
  const rank = (f: Found) => (f.kind === 'jump' ? f.score * 10 : f.kind === 'speed' ? f.score / 2 : f.kind === 'hard' ? f.score : f.score);
  return merged.sort((a, b) => (q.best ? rank(b) - rank(a) : 0) || order.get(a.key)! - order.get(b.key)! || a.startUs - b.startUs);
}

/** A sensible name for a smart bin made from a search. */
export function smartBinName(q: SearchQuery, text: string): string {
  const s = q.understood.join(', ') || text.trim();
  return (s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 48);
}
