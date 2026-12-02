import { describe, expect, it } from 'vitest';
import { cleanEnhance, enhanceKey, enhanceOn, framesPerGap, smoothFactor } from './enhance';
import { loadTimeline, newClip } from './timeline';

const S = 1e6;
const clip = (speed: number) => ({ ...newClip('a.mp4', 10 * S, false), speed });

describe('AI improvements', () => {
  it('smooth slow motion makes enough frames for the slowest part', () => {
    expect(smoothFactor(clip(1))).toBe(1);
    expect(smoothFactor(clip(0.5))).toBe(2);
    expect(smoothFactor(clip(0.25))).toBe(4);
    expect(smoothFactor(clip(0.3))).toBe(4);
    expect(smoothFactor(clip(0.05))).toBe(8);
  });

  it('only where the clip plays slowly', () => {
    const c = { ...clip(1), speedKeys: [{ id: 'a', t: 0, speed: 1, ease: 'linear' as const }, { id: 'b', t: 4 * S, speed: 1, ease: 'linear' as const }, { id: 'c', t: 4.5 * S, speed: 0.25, ease: 'linear' as const }, { id: 'd', t: 8 * S, speed: 0.25 }] };
    expect(smoothFactor(c)).toBe(4);
    const times = Array.from({ length: 300 }, (_, i) => (i * S) / 30);
    const n = framesPerGap(c, times);
    expect(n[30]).toBe(1);
    expect(n[150]).toBe(4);
    expect(n.every((x) => x >= 1 && x <= 4)).toBe(true);
  });

  it('projects that asked for a sharper picture open without it, keeping smooth slow motion', () => {
    expect(cleanEnhance({ upscale: 2 })).toBeUndefined();
    expect(cleanEnhance({ smooth: true, upscale: 4 })).toEqual({ smooth: true });
    expect(cleanEnhance(null)).toBeUndefined();
    const saved = { clips: [{ ...clip(1), enhance: { upscale: 2 } }, { ...clip(0.5), enhance: { smooth: true, upscale: 4 } }], connected: [{ ...clip(1), trackId: 'v2', startUs: 0, enhance: { upscale: 2 } }], tracks: [{ id: 'v2' }] };
    const tl = loadTimeline(JSON.parse(JSON.stringify(saved)));
    expect('enhance' in tl.clips[0]!).toBe(false);
    expect(tl.clips[1]!.enhance).toEqual({ smooth: true });
    expect(enhanceOn(tl.clips[1]!.enhance)).toBe(true);
    expect('enhance' in tl.connected[0]!).toBe(false);
  });

  it('a copy is made again only when what it depends on changes', () => {
    const a = { ...clip(0.5), enhance: { smooth: true } };
    expect(enhanceKey(a)).toBe(enhanceKey({ ...a, look: { ...a.look, yaw: 30 } }));
    expect(enhanceKey(a)).not.toBe(enhanceKey({ ...a, speed: 0.25 }));
    expect(enhanceKey(a)).not.toBe(enhanceKey({ ...a, outUs: 5 * S }));
    expect(enhanceKey({ ...a, enhance: {} })).toBe(enhanceKey({ ...a, speed: 0.3, enhance: {} }));
    // (The same names as before sharper pictures went, so copies already made are kept.)
    expect(enhanceKey(a)).toMatch(/\|s1\|u1\|/);
  });
});
