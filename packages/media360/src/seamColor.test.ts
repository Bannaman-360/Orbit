import { describe, expect, it } from 'vitest';
import { fitSeamColor, SEAM_BINS, seamAngle, seamGain, seamRatio, seamUniforms, seamWeight, type SeamSample } from './seamColor';
import type { Rgb } from './inputColor';

// A seam where the back lens records 3 % more red and 2 % less blue towards one side.
const truth = (a: number): Rgb => [0.03 * Math.max(0, Math.cos(a)), 0, -0.02 * Math.max(0, Math.cos(a))];
function samples(extra: (i: number) => Partial<SeamSample> = () => ({})): SeamSample[] {
  const out: SeamSample[] = [];
  for (let i = 0; i < 4000; i++) {
    const angle = -Math.PI + (2 * Math.PI * (i + 0.5)) / 4000, f: Rgb = [0.6 + 0.2 * Math.sin(i), 0.62, 0.7], r = truth(angle);
    out.push({ angle, front: f, back: f.map((v, k) => v * Math.exp(r[k]!)) as Rgb, ...extra(i) });
  }
  return out;
}

describe('colour where the lenses meet', () => {
  it('finds the difference along the seam', () => {
    const p = fitSeamColor(samples())!;
    expect(p).not.toBeNull();
    for (const a of [-2.5, -1, 0, 0.7, 2]) seamRatio(p, a).forEach((v, k) => expect(v).toBeCloseTo(truth(a)[k]!, 2));
  });
  it('is not misled by near things each lens sees differently', () => {
    // Every third spot is something else entirely in the back lens.
    const p = fitSeamColor(samples((i) => (i % 3 ? {} : { back: [0.2, 0.62, 0.9] })))!;
    seamRatio(p, 0).forEach((v, k) => expect(v).toBeCloseTo(truth(0)[k]!, 2));
  });
  it('fills what could not be seen from the neighbours, and gives up when too little was seen', () => {
    const dark = samples((i) => (i > 1000 && i < 1500 ? { front: [0.01, 0.01, 0.01], back: [0.01, 0.01, 0.01] } : {}));
    const p = fitSeamColor(dark)!;
    const hole = -Math.PI + (2 * Math.PI * 1250) / 4000;
    seamRatio(p, hole).forEach((v, k) => expect(v).toBeCloseTo(truth(hole)[k]!, 2));
    expect(fitSeamColor(samples().slice(0, 600))).toBeNull();
  });
  it('meets in the middle on the seam and fades out by 30°', () => {
    const p = fitSeamColor(samples())!;
    const on: [number, number, number] = [1, 0, 0], f = seamGain(p, on, false), b = seamGain(p, on, true);
    // Front × its gain = back × its gain, for the same spot.
    const front: Rgb = [0.5, 0.5, 0.5], back = front.map((v, k) => v * Math.exp(truth(seamAngle(on))[k]!)) as Rgb;
    front.forEach((v, k) => expect(v * f[k]!).toBeCloseTo(back[k]! * b[k]!, 3));
    expect(seamWeight([1, 0, Math.tan((30 * Math.PI) / 180)])).toBeCloseTo(0, 6);
    expect(seamGain(p, [0, 0, 1], false)).toEqual([1, 1, 1]);
    expect(seamGain(null, on, true)).toEqual([1, 1, 1]);
  });
  it('packs the shader uniforms, off when nothing was measured', () => {
    expect(seamUniforms(null).every((v) => v === 0)).toBe(true);
    const u = seamUniforms(fitSeamColor(samples()));
    expect(u.length).toBe(SEAM_BINS * 4);
    expect(u[3]).toBe(1);
  });
});
