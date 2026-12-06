import { describe, expect, it } from 'vitest';
import { emptySearch, metresBetween, parseSearch, searchClips, smartBinName, type ClipFacts, type Place } from './rideSearch';

const S = 1e6;
const NOW = Date.UTC(2026, 11, 5, 15);
const TRACK: Place = { id: 'p1', name: 'Pump track', lat: 46.5, lon: 7.5, radiusM: 300 };

/** A 2-minute ride every 0.1 s: 8 m/s, fast at 60–66 s, stopped 100–115 s, two jumps, a HiLight, a hard hit at 40 s. */
function clip(key = 'GS010001.360', o: Partial<ClipFacts> = {}): ClipFacts {
  const n = 1200;
  const speed = Array.from({ length: n }, (_, i) => (i >= 600 && i < 660 ? 16 : i >= 1000 && i < 1150 ? 0.2 : 8));
  const g = Array.from({ length: n }, (_, i) => (i === 400 ? 3.6 : i === 405 ? 3.2 : 1));
  return {
    key, name: key, durationUs: 120 * S, stepUs: 100_000, speed, g, is360: true, created: Date.UTC(2026, 11, 5, 10),
    jumps: [{ startUs: 20 * S, endUs: 20.8 * S, airMs: 800, distanceM: 9 }, { startUs: 90 * S, endUs: 90.3 * S, airMs: 300 }],
    hilights: [70 * S],
    route: Array.from({ length: 61 }, (_, i) => ({ t: i * 2 * S, lat: TRACK.lat + (i < 30 ? 0 : 0.02), lon: TRACK.lon })),
    words: [{ startUs: 30 * S, endUs: 32 * S, text: " Let's go, here we go!" }],
    ...o,
  };
}

describe('parseSearch', () => {
  it('reads jumps, sizes and units', () => {
    const q = parseSearch('big jumps over 1.5 s', [], NOW);
    expect(q.jumps).toEqual({ minAirS: 1.5, big: true });
    expect(q.phrase).toBeUndefined();
    expect(parseSearch('jumps longer than 30 ft', [], NOW).jumps?.minDistM).toBeCloseTo(9.144);
  });
  it('reads speeds in km/h and mph', () => {
    expect(parseSearch('faster than 40 km/h', [], NOW).speed?.minMs).toBeCloseTo(40 / 3.6);
    const m = parseSearch('over 25 mph', [], NOW);
    expect(m.speed?.minMs).toBeCloseTo(25 / 2.236936);
    expect(m.mph).toBe(true);
    expect(m.understood).toContain('Faster than 25 mph');
    const top = parseSearch('fastest', [], NOW);
    expect(top.speed?.top).toBe(true);
    expect(top.best).toBe(true);
  });
  it('finds named places and dates', () => {
    const q = parseSearch('jumps at the pump track yesterday', [TRACK], NOW);
    expect(q.places).toEqual([TRACK]);
    expect(q.when).toEqual({ from: Date.UTC(2026, 11, 4), to: Date.UTC(2026, 11, 5) });
    expect(q.phrase).toBeUndefined();
    expect(q.understood).toEqual(['Jumps', 'At Pump track', 'Recorded yesterday']);
    const nov = parseSearch('november', [], NOW).when!;
    expect(nov.from).toBe(Date.UTC(2026, 10, 1));
    // A month still to come this year means last year's.
    expect(parseSearch('jumps in march', [], Date.UTC(2026, 1, 1)).when!.from).toBe(Date.UTC(2025, 2, 1));
  });
  it('keeps other words as spoken text', () => {
    expect(parseSearch('said let\'s go', [], NOW).phrase).toBe("let's go");
    expect(parseSearch('"whoa"', [], NOW).phrase).toBe('whoa');
    expect(parseSearch('sick line', [], NOW).phrase).toBe('sick line');
    expect(emptySearch(parseSearch('  ', [], NOW))).toBe(true);
    expect(emptySearch(parseSearch('360', [], NOW))).toBe(false);
  });
  it('names a smart bin from what it understood', () => {
    expect(smartBinName(parseSearch('big jumps', [], NOW), 'big jumps')).toBe('Big jumps');
  });
});

describe('searchClips', () => {
  const run = (text: string, clips = [clip()], places: Place[] = [TRACK]) => searchClips(clips, parseSearch(text, places, NOW));
  it('finds jumps, with the time around them', () => {
    const f = run('jumps');
    expect(f.map((x) => x.kind)).toEqual(['jump', 'jump']);
    expect(f[0]).toMatchObject({ startUs: 18.5 * S, endUs: 21.8 * S, peakUs: 20.8 * S, label: 'Jump · 0.8 s in the air, 9 m' });
    expect(run('jumps over 0.5 s')).toHaveLength(1);
    expect(run('jumps over 5 m')).toHaveLength(1);
    expect(run('big jumps')).toHaveLength(1);
  });
  it('finds fast stretches and stops', () => {
    const fast = run('faster than 50 km/h');
    expect(fast).toHaveLength(1);
    expect(fast[0]!.startUs).toBe(59 * S);
    expect(fast[0]!.label).toBe('Up to 58 km/h');
    expect(run('fast')).toHaveLength(1);
    const still = run('stopped');
    expect(still).toHaveLength(1);
    expect(still[0]!.label).toBe('Stopped · 15 s');
  });
  it('finds HiLights and hard hits (close peaks count once)', () => {
    expect(run('hilights').map((f) => f.peakUs)).toEqual([70 * S]);
    const hits = run('hard hits');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.label).toBe('Hard hit · 3.6 G');
  });
  it('finds spoken words as exact text, and file names', () => {
    expect(run("let's go")).toMatchObject([{ kind: 'words', startUs: 29.5 * S, label: "Said “Let's go, here we go!”" }]);
    expect(run('lets go')).toHaveLength(0);
    expect(run('gs010001')).toMatchObject([{ kind: 'clip', label: 'Whole clip' }]);
    // With other things to find, words narrow the clips down.
    expect(run('jumps "here we go"')).toHaveLength(2);
    expect(run('jumps "nope"')).toHaveLength(0);
  });
  it('keeps to a place: only what happened there', () => {
    // The route leaves the pump track after 60 s: the second jump (90 s) is elsewhere.
    expect(run('jumps at pump track').map((f) => f.peakUs)).toEqual([20.8 * S]);
    const there = run('pump track');
    expect(there).toHaveLength(1);
    expect(there[0]).toMatchObject({ startUs: 0, endUs: 60 * S, label: 'At Pump track · 60 s' });
    expect(run('jumps at pump track', [clip('far', { route: [{ t: 0, lat: 0, lon: 0 }] })])).toHaveLength(0);
  });
  it('keeps to a date and kind of clip', () => {
    const old = clip('old.mp4', { created: Date.UTC(2026, 10, 2), is360: false });
    expect(run('jumps today', [clip(), old]).every((f) => f.key === 'GS010001.360')).toBe(true);
    expect(run('jumps november', [clip(), old]).every((f) => f.key === 'old.mp4')).toBe(true);
    expect(run('regular', [clip(), old])).toMatchObject([{ key: 'old.mp4', kind: 'clip' }]);
    expect(run('today', [clip(), old, clip('nodate', { created: undefined })])).toHaveLength(1);
  });
  it('joins a jump that is also a hard hit, and sorts best first', () => {
    const c = clip('a', { g: Array.from({ length: 1200 }, (_, i) => (i === 208 ? 4 : 1)) });
    const f = run('jumps and hard hits', [c]);
    expect(f.map((x) => x.kind)).toEqual(['jump', 'jump']);
    const b = clip('b', { jumps: [{ startUs: 5 * S, endUs: 6.2 * S, airMs: 1200 }] });
    expect(run('biggest jumps', [clip('a'), b])[0]!.key).toBe('b');
    expect(run('jumps', [clip('a'), b])[0]!.key).toBe('a');
  });
  it('measures distance on the ground', () => {
    expect(metresBetween({ lat: 0, lon: 0 }, { lat: 0.001, lon: 0 })).toBeCloseTo(111.2, 0);
  });
});
