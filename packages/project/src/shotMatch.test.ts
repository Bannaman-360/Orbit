import { describe, expect, it } from 'vitest';
import { applyShotMatch, cleanShotMatch, fitShotMatch, lookDistance, matchPixels, mixedMatch, shotMatchUniforms, type Pixels, type ShotMatch } from './shotMatch';

/** A ride-like picture: sky, trees, dirt and a grey road, with some texture. */
function scene(seed = 1): Pixels {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out: number[] = [];
  for (let y = 0; y < 60; y++) for (let x = 0; x < 100; x++) {
    const n = (rnd() - 0.5) * 0.06;
    let c: [number, number, number];
    if (y < 18) c = [0.45 + 0.2 * (y / 18), 0.6 + 0.15 * (y / 18), 0.85];
    else if (y < 32) c = [0.18, 0.32 + 0.1 * (x / 100), 0.12];
    else if (x < 50) c = [0.5, 0.36, 0.22];
    else c = [0.25 + 0.5 * ((y - 32) / 28), 0.25 + 0.5 * ((y - 32) / 28), 0.26 + 0.5 * ((y - 32) / 28)];
    out.push(...c.map((v) => Math.max(0, Math.min(1, v + n))));
  }
  return Float32Array.from(out);
}

const look = (p: Partial<ShotMatch>): ShotMatch => ({ balance: [1, 1, 1], black: 0, gain: 1, gamma: 1, sat: 1, mix: 1, to: '', ...p });

describe('shot match', () => {
  it('fits nothing between a picture and itself', () => {
    const p = scene();
    const m = fitShotMatch(p, p)!;
    expect(m.balance.every((v) => Math.abs(v - 1) < 0.005)).toBe(true);
    expect(Math.abs(m.black)).toBeLessThan(0.005);
    expect(Math.abs(m.gain - 1)).toBeLessThan(0.01);
    expect(Math.abs(m.gamma - 1)).toBeLessThan(0.03);
    expect(Math.abs(m.sat - 1)).toBeLessThan(0.01);
  });

  it('brings a warm, dark, flat camera back to the reference', () => {
    const ref = scene();
    const other = matchPixels(ref, look({ balance: [1.15, 1, 0.82], gain: 0.8, gamma: 1.2, black: 0.04, sat: 0.75 }));
    const before = lookDistance(other, ref);
    const m = fitShotMatch(other, ref, 'Clip 1')!;
    const after = lookDistance(matchPixels(other, m), ref);
    expect(m.to).toBe('Clip 1');
    expect(m.balance[2]).toBeGreaterThan(1.05); // adds blue back
    expect(m.balance[0]).toBeLessThan(0.99); // takes red out
    expect(m.sat).toBeGreaterThan(1.1);
    expect(after).toBeLessThan(before * 0.25);
  });

  it('works on a different picture from the same camera look', () => {
    const ref = scene(1), shot = scene(7);
    const other = matchPixels(shot, look({ balance: [0.9, 1, 1.12], gain: 1.15, sat: 1.2 }));
    const m = fitShotMatch(other, ref)!;
    expect(lookDistance(matchPixels(other, m), ref)).toBeLessThan(lookDistance(other, ref) * 0.4);
  });

  it('mix moves from no change to the full match', () => {
    const m = look({ balance: [1.2, 1, 0.8], black: 0.1, gain: 1.3, gamma: 0.8, sat: 1.4, mix: 0 });
    const e = mixedMatch(m);
    expect(applyShotMatch([0.3, 0.5, 0.7], e).map((v) => +v.toFixed(5))).toEqual([0.3, 0.5, 0.7]);
    expect(shotMatchUniforms(m)).toBeNull();
    expect(shotMatchUniforms({ ...m, mix: 1 })).toEqual([1.2, 1, 0.8, 1, 0.1, 1.3, 0.8, 1.4]);
  });

  it('reads saved matches safely', () => {
    expect(cleanShotMatch(null)).toBeUndefined();
    const m = cleanShotMatch({ balance: [9, 'x', 1], gain: -3, mix: 2, to: 5 })!;
    expect(m.balance).toEqual([1.4, 1, 1]);
    expect(m.gain).toBe(0.6);
    expect(m.mix).toBe(1);
    expect(m.to).toBe('');
  });

  it('needs pictures to go by', () => {
    expect(fitShotMatch(new Float32Array(30), scene())).toBeNull();
  });
});
