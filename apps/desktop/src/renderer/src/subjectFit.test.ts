import { describe, expect, it } from 'vitest';
import type { TrackPoint } from '@ace/project';
import { fitToSelection, type Extent } from './subjectFit';

const S = 1_000_000;
// A rider coming closer: the outline doubles every second. After the first 1.2 s the tracker settles
// on the helmet (the outline's middle is 0.3 outline sizes below its aim), and its own size stays put.
const n = 60;
const points: TrackPoint[] = Array.from({ length: n }, (_, i) => ({ t: (i * S) / 20, yaw: 10, pitch: 5, size: 6 }));
const outline = (i: number) => 6 * 2 ** (i / 20);
const ext: Extent[] = points.filter((_, i) => i % 2 === 0).map((p, k) => {
  const i = k * 2, s = outline(i);
  return { i, t: p.t, w: s * 0.8, h: s, yaw: 10, pitch: 5 - (p.t > 1.2 * S ? 0.3 * s : 0) };
});

describe('fitToSelection', () => {
  it('frames the whole subject when the whole subject was selected', () => {
    const fit = fitToSelection(points, ext, 6, () => false);
    expect(fit.whole).toBe(true);
    expect(fit.ratio).toBeCloseTo(6 / outline(10), 0);
    // Starts at the selection as drawn, then grows with the outline (×2.4 over 1.25 s), not the tracker's stuck size.
    expect(fit.points[0]!.size).toBeCloseTo(6);
    expect(fit.points[50]!.size! / fit.points[25]!.size!).toBeGreaterThan(2);
    // Aimed at the outline's middle (keeping where the selection sat on it at the start).
    const drop = (i: number) => 5 - fit.points[i]!.pitch;
    expect(drop(10)).toBeLessThan(0.1 * outline(10));
    expect(drop(50)).toBeGreaterThan(0.25 * outline(50));
  });

  it('frames a part (a face) at its own size, aimed by the tracker', () => {
    const fit = fitToSelection(points, ext, 1.5, () => false);
    expect(fit.whole).toBe(false);
    expect(fit.points[25]!.size!).toBeLessThan(3);
    expect(fit.points[50]!.size! / fit.points[25]!.size!).toBeGreaterThan(2);
    expect(fit.points[50]!.pitch).toBe(5);
  });

  it('leaves points that follow what moves past the camera as they are', () => {
    const fit = fitToSelection(points, ext, 6, (i) => i >= 30 && i < 40);
    expect(fit.points[35]).toEqual(points[35]);
    expect(fit.points[45]!.size).not.toBe(6);
  });

  it('leaves the path as tracked with too few measurements', () => {
    expect(fitToSelection(points, ext.slice(0, 3), 6, () => false).points).toBe(points);
  });
});
