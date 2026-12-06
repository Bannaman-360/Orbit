import { describe, expect, it } from 'vitest';
import { changedAnimKeys, dropKeyValue, isAnimated, setWholeClip, startAnimating, stopAnimating } from './animate';
import { lookAt, setKeyframe, type Keyframe } from './keyframes';
import { DEFAULT_LOOK, type Look } from './look';

const L = (o: Partial<Look> & { exposure?: number } = {}): Look => {
  const { exposure, ...rest } = o;
  return { ...DEFAULT_LOOK, ...rest, grade: { ...DEFAULT_LOOK.grade, ...(exposure !== undefined ? { exposure } : {}) } };
};
const key = (id: string, t: number, look: Look): Keyframe => ({ id, t, look, easing: 'linear' });

describe('animated settings', () => {
  const clip = { look: L({ exposure: 0.5 }), keyframes: [key('a', 0, L({ yaw: 0, exposure: 0.5 })), key('b', 2e6, L({ yaw: 90, exposure: 0.5 }))] };

  it('a setting that is the same everywhere is not animated; one that changes is', () => {
    expect(isAnimated(clip, 'grade.exposure')).toBe(false);
    const moving = { ...clip, keyframes: [clip.keyframes[0]!, key('b', 2e6, L({ yaw: 90, exposure: 1 }))] };
    expect(isAnimated(moving, 'grade.exposure')).toBe(true);
    expect(isAnimated({ ...clip, animated: ['grade.exposure'] }, 'grade.exposure')).toBe(true);
  });

  it('finds what changed', () => {
    expect(changedAnimKeys(L(), L({ exposure: 1, motionBlur: 0.2 }))).toEqual(['grade.exposure', 'motionBlur']);
    expect(changedAnimKeys(L(), L({ yaw: 40 }))).toEqual([]);
  });

  it('sets a setting for the whole clip without touching the view', () => {
    const out = setWholeClip(clip, L({ exposure: -1 }), ['grade.exposure']);
    expect(out.look.grade.exposure).toBe(-1);
    expect(out.keyframes.map((k) => k.look.grade.exposure)).toEqual([-1, -1]);
    expect(out.keyframes.map((k) => k.look.yaw)).toEqual([0, 90]);
  });

  it('starts, drops and stops animating', () => {
    const on = { ...clip, ...startAnimating(clip, 'grade.exposure', 1e6, L({ yaw: 45, exposure: 2 }), (ks, t, l) => setKeyframe(ks, t, l)) };
    expect(on.animated).toEqual(['grade.exposure']);
    expect(lookAt(on.keyframes, on.look, 1e6).grade.exposure).toBe(2);
    const mid = on.keyframes.find((k) => k.t === 1e6)!;
    const dropped = dropKeyValue(on, 'grade.exposure', mid.id);
    expect(dropped.find((k) => k.id === mid.id)!.look.grade.exposure).toBeCloseTo(0.5);
    const off = stopAnimating(on, 'grade.exposure', L({ exposure: 2 }));
    expect(off.animated).toBeUndefined();
    expect(off.keyframes.every((k) => k.look.grade.exposure === 2)).toBe(true);
  });
});
