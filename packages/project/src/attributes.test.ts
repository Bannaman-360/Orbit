import { describe, expect, it } from 'vitest';
import { animates, changedGroups, copyAttributes, pasteAttributes, pasteAttributesOnto } from './attributes';
import { lookAt } from './keyframes';
import { DEFAULT_LOOK, NEUTRAL_GRADE, type Look } from './look';
import { newMask } from './masks';
import { addClip, emptyTimeline, newClip, type TimelineClip } from './timeline';

const S = 1_000_000;
const graded = (): TimelineClip => {
  const c = newClip('/a.360', 10 * S, true);
  return {
    ...c,
    look: { ...DEFAULT_LOOK, yaw: 40, fov: 120, grade: { ...NEUTRAL_GRADE, exposure: 0.5, saturation: 0.3 }, fx: { ...DEFAULT_LOOK.fx, grain: 0.4 } },
    film: { look: 'kodak', mix: 0.6 },
    off: ['grade.exposure', 'fx.grain'],
    inputColor: 'gplog',
  };
};

describe('copy and paste attributes', () => {
  it('pastes only the chosen groups', () => {
    const src = copyAttributes(graded(), 0);
    const target = newClip('/b.360', 8 * S, true);
    const p = pasteAttributes(target, src, ['grade']);
    expect(p.look!.grade.exposure).toBe(0.5);
    expect(p.look!.yaw).toBe(0);
    expect(p.look!.fx.grain).toBe(0);
    expect(p.film).toEqual({ look: 'kodak', mix: 0.6 });
    expect(p.off).toEqual(['grade.exposure']);
    expect(p.inputColor).toBeUndefined();
    expect('stabilize' in p).toBe(false);
  });

  it('is a snapshot: later changes to the copied clip are not pasted', () => {
    const c = graded();
    const src = copyAttributes(c, 0);
    c.look.grade.exposure = 2;
    expect(pasteAttributes(newClip('/b.mp4', S, false), src, ['grade']).look!.grade.exposure).toBe(0.5);
  });

  it('sets still values on every keyframe of the target', () => {
    const src = copyAttributes(graded(), 0);
    const base = newClip('/b.360', 8 * S, true);
    const target: TimelineClip = { ...base, keyframes: [
      { id: 'k1', t: 0, look: { ...DEFAULT_LOOK, yaw: 10 }, easing: 'smooth', curves: { grade: { easing: 'linear' } } },
      { id: 'k2', t: 4 * S, look: { ...DEFAULT_LOOK, yaw: 90 }, easing: 'smooth' },
    ] };
    const p = pasteAttributes(target, src, ['grade']);
    expect(p.keyframes!.map((k) => k.look.grade.exposure)).toEqual([0.5, 0.5]);
    // The target's own view moves are kept, and its colour curve is dropped (the colour is still now).
    expect(p.keyframes!.map((k) => k.look.yaw)).toEqual([10, 90]);
    expect(p.keyframes![0]!.curves).toBeUndefined();
  });

  it('pastes moving values as keyframes timed from the clip start', () => {
    const c = newClip('/a.360', 10 * S, true);
    const move = (yaw: number): Look => ({ ...DEFAULT_LOOK, yaw, grade: { ...NEUTRAL_GRADE, contrast: 0.2 } });
    const src: TimelineClip = { ...c, inUs: 2 * S, keyframes: [
      { id: 'a', t: 2 * S, look: move(0), easing: 'linear' },
      { id: 'b', t: 5 * S, look: move(60), easing: 'smooth' },
    ] };
    expect(animates(src, 'view')).toBe(true);
    expect(animates(src, 'grade')).toBe(false);
    const target = { ...newClip('/b.360', 10 * S, true), inUs: 1 * S };
    const copied = copyAttributes(src, 3 * S);
    const p = pasteAttributes(target, copied, ['view', 'grade']);
    expect(p.keyframes!.map((k) => k.t)).toEqual([1 * S, 4 * S]);
    expect(p.keyframes!.map((k) => k.look.yaw)).toEqual([0, 60]);
    expect(p.keyframes![0]!.easing).toBe('linear');
    expect(p.keyframes!.every((k) => k.look.grade.contrast === 0.2)).toBe(true);
    // Without the moves, the view at the copied moment is used for the whole clip.
    const still = pasteAttributes(target, copied, ['view'], false);
    expect(still.keyframes).toEqual([]);
    expect(still.look!.yaw).toBeCloseTo(lookAt(src.keyframes, src.look, 3 * S).yaw, 6);
  });

  it('merges moving values into the target’s own keyframes', () => {
    const c = newClip('/a.360', 10 * S, true);
    const src: TimelineClip = { ...c, keyframes: [
      { id: 'a', t: 0, look: { ...DEFAULT_LOOK, yaw: 0 }, easing: 'linear' },
      { id: 'b', t: 4 * S, look: { ...DEFAULT_LOOK, yaw: 80 }, easing: 'linear' },
    ] };
    const target: TimelineClip = { ...newClip('/b.360', 10 * S, true), keyframes: [
      { id: 'x', t: 2 * S, look: { ...DEFAULT_LOOK, grade: { ...NEUTRAL_GRADE, exposure: 1 } }, easing: 'smooth' },
      { id: 'y', t: 6 * S, look: { ...DEFAULT_LOOK, grade: { ...NEUTRAL_GRADE, exposure: -1 } }, easing: 'smooth' },
    ] };
    const p = pasteAttributes(target, copyAttributes(src, 0), ['view']);
    const keys = p.keyframes!;
    expect(keys.map((k) => k.t)).toEqual([0, 2 * S, 4 * S, 6 * S]);
    expect(keys.map((k) => Math.round(k.look.yaw))).toEqual([0, 40, 80, 80]);
    // The target's exposure still runs from its own keyframes.
    expect(keys[1]!.look.grade.exposure).toBe(1);
    expect(keys[3]!.look.grade.exposure).toBe(-1);
    expect(keys.find((k) => k.id === 'x')).toBeTruthy();
  });

  it('copies masks with new ids and shifted keyframes', () => {
    const m = { ...newMask('ellipse'), keys: [{ id: 'mk', t: 3 * S, x: 0.2, y: 0.5, w: 0.2, h: 0.2, rotate: 0, feather: 0, expand: 0, amount: 1 }] };
    const src = { ...newClip('/a.mp4', 10 * S, false), inUs: 2 * S, masks: [m] };
    const p = pasteAttributes(newClip('/b.mp4', 10 * S, false), copyAttributes(src, 0), ['masks']);
    expect(p.masks![0]!.id).not.toBe(m.id);
    expect(p.masks![0]!.keys[0]!.t).toBe(1 * S);
  });

  it('a pasted view takes smart reframe off the target', () => {
    const target: TimelineClip = { ...newClip('/b.360', S, true), smartReframed: true, keyframes: [{ id: 'k', t: 0, look: DEFAULT_LOOK, easing: 'smooth', smart: true }] };
    const p = pasteAttributes(target, copyAttributes(graded(), 0), ['view']);
    expect(p.smartReframed).toBeUndefined();
    expect('smartReframed' in p).toBe(true);
    expect(p.keyframes![0]!.smart).toBeUndefined();
  });

  it('lists what the copied clip changed', () => {
    expect(changedGroups(newClip('/a.mp4', S, false))).toEqual([]);
    expect(changedGroups(newClip('/a.360', S, true))).toEqual(['stabilize']);
    expect(changedGroups(graded())).toEqual(expect.arrayContaining(['grade', 'input', 'view', 'effects']));
  });

  it('pastes onto main-row and track clips in one change', () => {
    let tl = addClip(addClip(emptyTimeline(), newClip('/a.360', S, true)), newClip('/b.360', S, true));
    const layer = { ...newClip('/c.360', S, true), trackId: 't1', startUs: 0 };
    tl = { ...tl, connected: [layer] };
    const out = pasteAttributesOnto(tl, [tl.clips[1]!.id, layer.id], copyAttributes(graded(), 0), ['grade']);
    expect(out.clips[0]!.look.grade.exposure).toBe(0);
    expect(out.clips[1]!.look.grade.exposure).toBe(0.5);
    expect(out.connected[0]!.look.grade.exposure).toBe(0.5);
    expect(out.connected[0]!.trackId).toBe('t1');
  });
});
