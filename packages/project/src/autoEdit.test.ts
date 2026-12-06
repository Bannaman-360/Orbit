import { describe, expect, it } from 'vitest';
import { findMoments, planAutoEdit, type AutoEditOptions, type RideSignals } from './autoEdit';
import { localAt, playLength } from './speed';

const S = 1e6;
const ALL = { jumps: true, hilights: true, speed: true, g: true, loud: true };

/** A 2-minute ride sampled every 0.1 s: cruising at 8 m/s, a fast stretch at 60–66 s, two jumps, one HiLight. */
function ride(key = 'a.mp4', o: Partial<RideSignals> = {}): RideSignals {
  const n = 1200;
  const speed = Array.from({ length: n }, (_, i) => (i >= 600 && i < 660 ? 16 : 8) + Math.sin(i) * 0.3);
  const g = Array.from({ length: n }, (_, i) => 1 + Math.sin(i * 1.7) * 0.1);
  return {
    key, durationUs: 120 * S, stepUs: 100_000, speed, g, loud: Array.from({ length: n }, () => -30),
    jumps: [{ startUs: 20 * S, endUs: 20.8 * S, airMs: 800, distanceM: 9 }, { startUs: 90 * S, endUs: 90.5 * S, airMs: 500 }],
    hilights: [40 * S],
    ...o,
  };
}
const opts = (o: Partial<AutoEditOptions> = {}): AutoEditOptions => ({
  targetUs: 30 * S, beats: Array.from({ length: 100 }, (_, i) => (i + 1) * 0.5 * S), pace: 'normal', use: ALL, ...o,
});
const onBeat = (t: number) => Math.abs(t / (0.5 * S) - Math.round(t / (0.5 * S))) < 0.002;

describe('findMoments', () => {
  it('finds the jumps, the HiLight and the fast stretch, jumps first', () => {
    const m = findMoments(ride(), ALL);
    expect(m[0]!.kind).toBe('jump');
    expect(m.filter((x) => x.kind === 'jump')).toHaveLength(2);
    expect(m.some((x) => x.kind === 'hilight')).toBe(true);
    expect(m.some((x) => x.kind === 'speed' && x.peakUs > 59 * S && x.peakUs < 67 * S)).toBe(true);
  });

  it('makes nothing of going fast while standing still (no riding there)', () => {
    const m = findMoments(ride('a', { riding: [[0, 50 * S], [70 * S, 120 * S]] }), { ...ALL, jumps: false, hilights: false });
    expect(m.some((x) => x.peakUs > 55 * S && x.peakUs < 70 * S)).toBe(false);
  });
});

describe('planAutoEdit', () => {
  for (const slowJumps of [undefined, 0.4]) {
    it(`cuts on the beats, lands jumps on a beat, fills the length exactly${slowJumps ? ' (jumps slowed)' : ''}`, () => {
      const cuts = planAutoEdit([ride()], opts({ slowJumps }));
      expect(cuts.filter((c) => c.kind === 'jump')).toHaveLength(2);
      expect(cuts.some((c) => c.kind === 'hilight')).toBe(true);
      expect(cuts[0]!.atUs).toBe(0);
      for (let i = 1; i < cuts.length; i++) {
        expect(cuts[i]!.atUs).toBe(cuts[i - 1]!.atUs + cuts[i - 1]!.lengthUs);
        expect(onBeat(cuts[i]!.atUs)).toBe(true);
        expect(cuts[i]!.inUs).toBeGreaterThanOrEqual(cuts[i - 1]!.outUs); // ride order, no overlaps
      }
      const last = cuts[cuts.length - 1]!;
      expect(last.atUs + last.lengthUs).toBe(30 * S);
      for (const c of cuts) {
        expect(Math.abs(playLength({ ...c, speed: 1 }) - c.lengthUs)).toBeLessThan(2000);
        expect(c.inUs).toBeGreaterThanOrEqual(0);
        expect(c.outUs).toBeLessThanOrEqual(120 * S);
      }
      for (const c of cuts.filter((x) => x.kind === 'jump')) {
        const landing = c.landingUs!;
        expect([20.8 * S, 90.5 * S]).toContain(landing);
        expect(landing).toBeGreaterThan(c.inUs);
        expect(onBeat(c.atUs + localAt({ ...c, speed: 1 }, landing))).toBe(true);
        if (slowJumps) expect(c.speedKeys?.some((k) => k.speed === 0.4)).toBe(true);
      }
    });
  }

  it('lands a jump right at the start of a file on a beat too, inside the file', () => {
    const early = ride('e', { jumps: [{ startUs: 0.6 * S, endUs: 1.2 * S, airMs: 600 }], hilights: [] });
    for (const slowJumps of [undefined, 0.4]) {
      const c = planAutoEdit([early], opts({ slowJumps })).find((x) => x.kind === 'jump')!;
      expect(c.inUs).toBeGreaterThanOrEqual(0);
      expect(onBeat(c.atUs + localAt({ ...c, speed: 1 }, c.landingUs!))).toBe(true);
    }
  });

  it('uses every ride, in the order given', () => {
    const cuts = planAutoEdit([ride('a'), ride('b')], opts({ targetUs: 60 * S }));
    const keys = cuts.map((c) => c.key);
    expect(keys).toContain('a');
    expect(keys).toContain('b');
    expect(keys.lastIndexOf('a')).toBeLessThan(keys.indexOf('b'));
  });

  it('fills with riding when there is little to pick, and stops short when the ride is too short', () => {
    const quiet = ride('q', { jumps: [], hilights: [], speed: undefined, g: undefined, loud: undefined, durationUs: 40 * S });
    const cuts = planAutoEdit([quiet], opts({ targetUs: 60 * S }));
    expect(cuts.length).toBeGreaterThan(0);
    expect(cuts.every((c) => c.kind === 'ride')).toBe(true);
    const end = cuts[cuts.length - 1]!.atUs + cuts[cuts.length - 1]!.lengthUs;
    expect(end).toBeLessThan(60 * S);
    expect(onBeat(end)).toBe(true);
  });

  it('cuts faster at a fast pace', () => {
    const calm = planAutoEdit([ride()], opts({ pace: 'calm' })).length;
    const fast = planAutoEdit([ride()], opts({ pace: 'fast' })).length;
    expect(fast).toBeGreaterThan(calm);
  });

  it('plays a steady 120 BPM with no music', () => {
    const cuts = planAutoEdit([ride()], opts({ beats: [] }));
    for (const c of cuts) expect(onBeat(c.atUs)).toBe(true);
  });
});
