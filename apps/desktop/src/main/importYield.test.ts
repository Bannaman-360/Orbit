import { describe, expect, it } from 'vitest';
import { PLAYING_SHARE, yieldMs } from './importYield';

describe('import steps aside for playback', () => {
  it('rests long enough to keep the copy to its share of the time', () => {
    const busy = 40, rest = yieldMs(busy);
    expect(busy / (busy + rest)).toBeCloseTo(PLAYING_SHARE, 2);
  });
  it('always leaves a gap, but never a long stop', () => {
    expect(yieldMs(0)).toBe(8);
    expect(yieldMs(1)).toBe(8);
    expect(yieldMs(5000)).toBe(250);
    expect(yieldMs(Number.NaN)).toBe(8);
  });
});
