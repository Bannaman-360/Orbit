import { describe, expect, it } from 'vitest';
import { fmtLeft, TimeLeft } from './aiJobs';

describe('AI progress', () => {
  it('works out the time left, and how long a job has been stuck', () => {
    const t = new TimeLeft();
    expect(t.update([{ key: 'k', fraction: 0.1 }], 0).get('k')).toEqual({ left: null, still: 0 });
    // 10 s for 10%: the 80% left takes 80 s.
    expect(t.update([{ key: 'k', fraction: 0.2 }], 10_000).get('k')!.left).toBeCloseTo(80);
    expect(t.update([{ key: 'k', fraction: 0.2 }], 50_000).get('k')!.still).toBe(40);
    // Forgotten once it's gone; a restart starts again.
    t.update([], 60_000);
    expect(t.update([{ key: 'k', fraction: 0 }], 61_000).get('k')).toEqual({ left: null, still: 0 });
    expect(fmtLeft(42)).toBe('about 40 s left');
    expect(fmtLeft(185)).toBe('about 3 min left');
    expect(fmtLeft(3600 + 20 * 60)).toBe('about 1 h 20 min left');
  });
});
