import { describe, expect, it } from 'vitest';
import { clipWithoutSmartReframe, flipView, isSmartReframed, shiftOf, shiftReframe, unshiftReframe, reframeBefore, smartKeyCount, withoutSmartReframe, holdGaps, clampPath, courseBetween, courseToWorld, lazyFollow, pathAt, pathKeyframes, planPath, simplifyPath, smoothPath, unwrapDegrees } from './reframe';
import { lookAt, setKeyframe, type Keyframe } from './keyframes';
import { newClip, type TimelineClip } from './timeline';
import { DEFAULT_LOOK } from './look';

const S = 1e6;
const series = (n: number, f: (i: number) => number, dt = 0.1 * S) => Array.from({ length: n }, (_, i) => ({ t: i * dt, v: f(i) }));

describe('smart reframe paths', () => {
  it('unwraps degrees across ±180', () => {
    expect(unwrapDegrees([170, 179, -179, -170])).toEqual([170, 179, 181, 190]);
  });

  it('ignores a single wrong measurement', () => {
    const pts = series(50, (i) => (i === 25 ? 0.9 : 0.2));
    const s = smoothPath(pts, 0.3 * S);
    expect(Math.abs(s[25]!.v - 0.2)).toBeLessThan(0.02);
  });

  it('drifts to the middle where nothing was measured', () => {
    const pts = series(100, () => 0.8).map((p, i) => ({ ...p, w: i < 10 ? 1 : 0 }));
    const s = smoothPath(pts, 0.3 * S);
    expect(s[90]!.v).toBeCloseTo(0, 1);
    expect(s[2]!.v).toBeGreaterThan(0.7);
  });

  it('a subject that stops moving stays where it was last seen', () => {
    const pts = series(30, (i) => (i >= 10 && i < 20 ? 0.5 : 0)).map((p, i) => ({ ...p, w: i >= 10 && i < 20 ? 1 : 0 }));
    const h = holdGaps(pts);
    expect(h[0]!.v).toBe(0.5);
    expect(h[29]!.v).toBe(0.5);
  });

  it('a lazy camera stays put for small moves', () => {
    const pts = series(40, (i) => 0.05 * Math.sin(i));
    expect(lazyFollow(pts, 0.1).every((p) => p.v === 0)).toBe(true);
    const step = lazyFollow(series(10, (i) => (i < 5 ? 0 : 1)), 0.1);
    expect(step[9]!.v).toBeCloseTo(0.9);
  });

  it('simplifies to few keyframes that stay close to the path', () => {
    const pts = series(300, (i) => Math.sin(i / 40));
    const keys = simplifyPath(pts, 0.02, 0.4 * S);
    expect(keys.length).toBeLessThan(40);
    expect(keys[0]!.t).toBe(0);
    expect(keys[keys.length - 1]!.t).toBe(pts[pts.length - 1]!.t);
    for (const p of pts) expect(Math.abs(pathAt(keys, p.t) - p.v)).toBeLessThan(0.06);
    for (let i = 1; i < keys.length - 1; i++) expect(keys[i]!.t - keys[i - 1]!.t).toBeGreaterThanOrEqual(0.4 * S);
  });

  it('plans a calm, clamped move', () => {
    const raw = series(200, (i) => (i < 100 ? -2 : 0.6) + (i % 7) * 0.01);
    const keys = planPath(raw, { sigmaUs: 0.5 * S, dead: 0.08, tol: 0.03, minGapUs: 0.4 * S, lo: -1, hi: 1 });
    expect(Math.min(...keys.map((k) => k.v))).toBeGreaterThanOrEqual(-1);
    expect(pathAt(keys, 19 * S)).toBeGreaterThan(0.4);
    expect(keys.length).toBeLessThan(20);
    expect(clampPath([{ t: 0, v: 3 }], -1, 1)[0]!.v).toBe(1);
  });

  it('works out the GPS course offset and direction', () => {
    // The camera's world frame is turned 30° and counts the other way round from a compass.
    const course = Array.from({ length: 30 }, (_, i) => (i * 12) % 360);
    const cam = course.map((c, i) => 30 - c + (i % 3) * 4);
    const toWorld = courseToWorld(cam, course)!;
    expect(toWorld).not.toBeNull();
    const d = ((toWorld(90) - (30 - 90 + 4)) % 360 + 540) % 360 - 180;
    expect(Math.abs(d)).toBeLessThan(8);
    // Unrelated directions: no answer.
    expect(courseToWorld(course.map((_, i) => (i * 97) % 360), course.map((_, i) => (i * 211) % 360))).toBeNull();
  });

  it('course between positions', () => {
    expect(courseBetween({ lat: 0, lon: 0 }, { lat: 0.001, lon: 0 })).toBeCloseTo(0, 1);
    expect(courseBetween({ lat: 0, lon: 0 }, { lat: 0, lon: 0.001 })).toBeCloseTo(90, 1);
  });

  it('writes keyframes that keep the clip’s own changes', () => {
    const base = DEFAULT_LOOK;
    const own = [{ id: 'a', t: 1 * S, look: { ...base, grade: { ...base.grade, exposure: 1 } }, easing: 'smooth' as const }];
    const path = [{ t: 0, v: -0.5 }, { t: 1.05 * S, v: 0 }, { t: 2 * S, v: 0.5 }];
    const keys = pathKeyframes({ look: base, keyframes: own }, path, (l, v) => ({ ...l, pan: { x: v, y: 0 } }));
    // The one near the clip's own keyframe merges into it.
    expect(keys.length).toBe(3);
    expect(keys.find((k) => k.id === 'a')!.look.grade.exposure).toBe(1);
    expect(lookAt(keys, base, 1.5 * S).pan!.x).toBeCloseTo(0.25, 1);
    expect(lookAt(keys, base, 0).pan!.x).toBeCloseTo(-0.5);
  });
});

describe('removing smart reframe', () => {
  // Smart reframe as the app runs it: from the clip without any earlier smart reframe, keeping how it was.
  const reframe = (c: TimelineClip, path: { t: number; v: number }[], fit: 'fill' | 'fit' = 'fill'): TimelineClip => {
    const base = clipWithoutSmartReframe(c);
    const keyframes = pathKeyframes(base, path, (l, v) => ({ ...l, pan: { x: v, y: 0 } }));
    return { ...c, ...withoutSmartReframe(c), fit, keyframes, smartReframed: true, reframeBefore: reframeBefore(base) };
  };
  const own = (id: string, t: number, x: number): Keyframe => ({ id, t, look: { ...DEFAULT_LOOK, pan: { x, y: 0.1 }, fov: 80 }, easing: 'smooth' });
  const clip = (): TimelineClip => ({ ...newClip('a.mp4', 10 * S, false), fit: 'fit', keyframes: [own('mine1', 2 * S, -0.2), own('mine2', 8 * S, 0.4)] });
  const path = [{ t: 0, v: -0.5 }, { t: 3 * S, v: 0.5 }, { t: 5 * S, v: -0.3 }, { t: 9 * S, v: 0.2 }];

  it('marks the keyframes it makes', () => {
    const r = reframe(clip(), path);
    expect(r.keyframes.filter((k) => k.smart).length).toBe(4);
    expect(smartKeyCount(r)).toBe(4);
    expect(isSmartReframed(r)).toBe(true);
  });

  it('takes off its keyframes in one go and keeps the rider’s own, as they were', () => {
    const before = clip(), r = reframe(before, path);
    expect(r.keyframes.find((k) => k.id === 'mine1')!.look.pan!.x).not.toBe(-0.2);
    // The rider changes something else on their keyframe afterwards: that stays.
    const edited = { ...r, keyframes: r.keyframes.map((k) => (k.id === 'mine2' ? { ...k, look: { ...k.look, fov: 60 } } : k)) };
    const off = clipWithoutSmartReframe(edited);
    expect(off.keyframes.map((k) => k.id)).toEqual(['mine1', 'mine2']);
    expect(off.keyframes[0]!.look.pan).toEqual({ x: -0.2, y: 0.1 });
    expect(off.keyframes[1]!.look).toEqual({ ...before.keyframes[1]!.look, fov: 60 });
    expect(off.fit).toBe('fit');
    expect(off.smartReframed).toBeUndefined();
    expect(off.reframeBefore).toBeUndefined();
    expect(isSmartReframed(off)).toBe(false);
  });

  it('puts a 360 clip’s view and steadying back', () => {
    const c: TimelineClip = { ...newClip('a.360', 10 * S, true), look: { ...DEFAULT_LOOK, yaw: 30 } };
    const base = clipWithoutSmartReframe(c);
    const r: TimelineClip = { ...c, stabilize: { ...c.stabilize, smoothing: 'locked', horizon: true }, keyframes: pathKeyframes(base, path, (l, v) => ({ ...l, yaw: v * 90 })), smartReframed: true, reframeBefore: reframeBefore(base) };
    const off = clipWithoutSmartReframe(r);
    expect(off.keyframes).toEqual([]);
    expect(off.look.yaw).toBe(30);
    expect(off.stabilize.smoothing).toBe(c.stabilize.smoothing);
    expect(off.stabilize.horizon).toBe(c.stabilize.horizon);
  });

  it('running it again replaces the earlier run instead of piling up', () => {
    const once = reframe(clip(), path);
    const twice = reframe(once, [{ t: 1 * S, v: 0.1 }, { t: 6 * S, v: -0.1 }]);
    expect(twice.keyframes.filter((k) => k.smart).length).toBe(2);
    expect(twice.keyframes.filter((k) => !k.smart).map((k) => k.id)).toEqual(['mine1', 'mine2']);
    // And taking it off still goes back to the very start.
    const off = clipWithoutSmartReframe(twice);
    expect(off.keyframes).toEqual(clip().keyframes);
    expect(off.fit).toBe('fit');
  });

  it('works on projects reframed before its keyframes were marked', () => {
    const old: TimelineClip = { ...clip(), smartReframed: true, keyframes: [...clip().keyframes, { id: 'kmio3x2abr1f', t: 4 * S, look: DEFAULT_LOOK, easing: 'linear' }] };
    expect(smartKeyCount(old)).toBe(1);
    expect(clipWithoutSmartReframe(old).keyframes.map((k) => k.id)).toEqual(['mine1', 'mine2']);
  });

  it('leaves a clip that was never reframed alone', () => {
    const c = clip();
    expect(withoutSmartReframe(c)).toEqual({});
    expect(clipWithoutSmartReframe(c)).toBe(c);
  });
});

describe('moving every smart reframe keyframe at once', () => {
  const path = [{ t: 0, v: -0.5 }, { t: 3 * S, v: 0.5 }, { t: 5 * S, v: -0.3 }, { t: 9 * S, v: 0.2 }];
  const spin = (): TimelineClip => {
    const c: TimelineClip = { ...newClip('a.360', 10 * S, true), keyframes: [{ id: 'mine', t: 4 * S, look: { ...DEFAULT_LOOK, fov: 70 }, easing: 'smooth' }] };
    const base = clipWithoutSmartReframe(c);
    return { ...c, keyframes: pathKeyframes(base, path, (l, v) => ({ ...l, yaw: v * 340 })), smartReframed: true, reframeBefore: reframeBefore(base) };
  };
  const pans = (): TimelineClip => {
    const c: TimelineClip = { ...newClip('a.mp4', 10 * S, false), fit: 'fill' };
    return { ...c, keyframes: pathKeyframes(c, path, (l, v) => ({ ...l, pan: { x: v * 1.8, y: 0 } })), smartReframed: true, reframeBefore: reframeBefore(c) };
  };
  const apply = (c: TimelineClip, a: Parameters<typeof shiftReframe>[1], v: number): TimelineClip => ({ ...c, ...shiftReframe(c, a, v) });
  const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

  it('turns every keyframe by the same amount, so the move keeps its shape', () => {
    const r = spin(), s = apply(r, 'yaw', 30);
    expect(shiftOf(s, 'yaw')).toBe(30);
    s.keyframes.forEach((k, i) => expect(wrap(k.look.yaw - r.keyframes[i]!.look.yaw)).toBeCloseTo(30, 6));
    // Everywhere in between too (the view turns the short way round, like the keyframes).
    for (const t of [0.5, 2, 4.5, 7, 9.5]) expect(wrap(lookAt(s.keyframes, s.look, t * S).yaw - lookAt(r.keyframes, r.look, t * S).yaw)).toBeCloseTo(30, 4);
    // Nothing else on the keyframes changes.
    expect(s.keyframes.find((k) => k.id === 'mine')!.look.fov).toBe(70);
  });

  it('dragging back and forth ends exactly where it started, even past the picture’s edges', () => {
    const r = pans();
    let s = r;
    for (const v of [0.1, 0.3, 0.6, 0.9, 0.4, -0.7, -0.2, 0]) s = apply(s, 'x', v);
    expect(s.reframeShift).toBeUndefined();
    s.keyframes.forEach((k, i) => expect(k.look.pan!.x).toBeCloseTo(r.keyframes[i]!.look.pan!.x, 9));
    // Moved: the part shown stops at the edges instead of showing past them.
    const m = apply(r, 'x', 0.5);
    expect(m.keyframes.every((k) => Math.abs(k.look.pan!.x) <= 1)).toBe(true);
  });

  it('turns and tilts separately, and puts the tilt back too', () => {
    const r = spin();
    const s = apply(apply(r, 'yaw', -45), 'pitch', 10);
    expect(shiftOf(s, 'yaw')).toBe(-45);
    expect(shiftOf(s, 'pitch')).toBe(10);
    expect(s.keyframes.every((k) => k.look.pitch === 10)).toBe(true);
    const back = { ...s, ...unshiftReframe(s) };
    expect(back.reframeShift).toBeUndefined();
    back.keyframes.forEach((k, i) => { expect(k.look.yaw).toBeCloseTo(r.keyframes[i]!.look.yaw, 9); expect(k.look.pitch).toBe(0); });
  });

  it('zooms and bends every keyframe by the same amount, and puts them back exactly', () => {
    const r = spin();
    const s = apply(apply(r, 'fov', -20), 'fisheye', 0.25);
    expect(shiftOf(s, 'fov')).toBe(-20);
    expect(shiftOf(s, 'fisheye')).toBe(0.25);
    s.keyframes.forEach((k, i) => {
      expect(k.look.fov).toBeCloseTo(r.keyframes[i]!.look.fov - 20, 9);
      expect(k.look.fisheye).toBeCloseTo(r.keyframes[i]!.look.fisheye + 0.25, 9);
      expect(k.look.yaw).toBeCloseTo(r.keyframes[i]!.look.yaw, 9);
    });
    expect(s.keyframes.find((k) => k.id === 'mine')!.look.fov).toBeCloseTo(50, 9);
    const back = { ...s, ...unshiftReframe(s) };
    expect(back.reframeShift).toBeUndefined();
    back.keyframes.forEach((k, i) => { expect(k.look.fov).toBeCloseTo(r.keyframes[i]!.look.fov, 9); expect(k.look.fisheye).toBeCloseTo(r.keyframes[i]!.look.fisheye, 9); });
  });

  it('zoom stops at the lens’s ends, and still comes back exactly from there', () => {
    const r = spin(), range = { fov: [5, 110] as [number, number] };
    let s = r;
    for (const v of [5, 30, 60, -10, 45]) s = { ...s, ...shiftReframe(s, 'fov', v, range) };
    expect(s.keyframes.every((k) => k.look.fov <= 110)).toBe(true);
    // Taken off without the range (as Remove smart reframe does), it still uses the one the move was made with.
    const back = { ...s, ...unshiftReframe(s) };
    back.keyframes.forEach((k, i) => expect(k.look.fov).toBeCloseTo(r.keyframes[i]!.look.fov, 9));
  });

  it('a move saved before zoom and fisheye could move still works', () => {
    const s = apply(spin(), 'yaw', 30);
    const old = { ...s, reframeShift: { ...s.reframeShift!, base: Object.fromEntries(Object.entries(s.reframeShift!.base).map(([id, b]) => [id, { yaw: b.yaw, pitch: b.pitch, x: b.x, y: b.y }])) } };
    const z = apply(old, 'fov', 10);
    z.keyframes.forEach((k, i) => { expect(wrap(k.look.yaw - s.keyframes[i]!.look.yaw)).toBeCloseTo(0, 6); expect(k.look.fov).toBeCloseTo(s.keyframes[i]!.look.fov + 10, 9); });
    expect(apply(apply(z, 'fov', 0), 'yaw', 0).reframeShift).toBeUndefined();
  });

  it('a keyframe changed after the move keeps that change when the move changes', () => {
    const s = apply(spin(), 'yaw', 20);
    const id = s.keyframes[1]!.id;
    const edited = { ...s, keyframes: s.keyframes.map((k) => (k.id === id ? { ...k, look: { ...k.look, yaw: 100 } } : k)) };
    const more = apply(edited, 'yaw', 50);
    expect(more.keyframes.find((k) => k.id === id)!.look.yaw).toBeCloseTo(130, 6);
    // And with the move taken off, it is where the rider put it, less the move it was set under.
    expect(apply(more, 'yaw', 0).keyframes.find((k) => k.id === id)!.look.yaw).toBeCloseTo(80, 6);
  });

  it('removing smart reframe also takes off the move, and running it again starts afresh', () => {
    const r = apply(apply(spin(), 'yaw', 40), 'pitch', -15);
    const off = clipWithoutSmartReframe(r);
    expect(off.reframeShift).toBeUndefined();
    expect(off.keyframes.map((k) => [k.id, k.look.yaw, k.look.pitch])).toEqual([['mine', 0, 0]]);
    expect(off.look.pitch).toBe(0);
    expect(withoutSmartReframe(r).reframeShift).toBeUndefined();
  });
});

describe('smart reframe keyframes only point the view', () => {
  const base = (): TimelineClip => ({ ...newClip('a.360', 10 * S, true), look: { ...DEFAULT_LOOK, fov: 90, fisheye: 0.3, pitch: -10, roll: 2 } });
  const path = [{ t: 0, v: 0 }, { t: 5 * S, v: 90 }, { t: 10 * S, v: 180 }];
  const smart = (c: TimelineClip) => pathKeyframes(c, path, (l, v) => ({ ...l, yaw: v }));

  it('turns the view, while zoom, fisheye, tilt and roll stay the clip’s own', () => {
    const c = base();
    // Smart keyframes that happen to hold other values (e.g. from an older project) change only the turn.
    const keys = smart(c).map((k) => ({ ...k, look: { ...k.look, fov: 150, fisheye: 0.9, pitch: 40, roll: 30 } }));
    const l = lookAt(keys, c.look, 2.5 * S);
    expect(l.yaw).toBeCloseTo(45);
    expect([l.fov, l.fisheye, l.pitch, l.roll]).toEqual([90, 0.3, -10, 2]);
    // Changing the clip's zoom changes it everywhere, keyframes or not.
    expect(lookAt(keys, { ...c.look, fov: 120 }, 7 * S).fov).toBe(120);
  });

  it('the rider’s own keyframes still move zoom and the rest', () => {
    const c = base();
    const mine: Keyframe[] = [
      { id: 'a', t: 0, look: { ...c.look, fov: 60 }, easing: 'linear' },
      { id: 'b', t: 10 * S, look: { ...c.look, fov: 120 }, easing: 'linear' },
    ];
    const keys = pathKeyframes({ look: c.look, keyframes: mine }, path, (l, v) => ({ ...l, yaw: v }));
    const l = lookAt(keys, c.look, 5 * S);
    expect(l.yaw).toBeCloseTo(90);
    expect(l.fov).toBeCloseTo(Math.sqrt(60 * 120));
  });

  it('a smart keyframe that is changed becomes the rider’s own', () => {
    const keys = smart(base());
    const k = keys[1]!;
    const next = setKeyframe(keys, k.t, { ...k.look, fov: 70 });
    expect(next.find((x) => x.id === k.id)!.smart).toBeUndefined();
    expect(lookAt(next, base().look, 0).fov).toBe(70);
  });
});

describe('flipping the view', () => {
  it('turns every keyframe and the clip round, mirrors the tilt, and keeps the rest', () => {
    const c: TimelineClip = { ...newClip('a.360', 10 * S, true), look: { ...DEFAULT_LOOK, yaw: 10, pitch: 15, fov: 80 } };
    c.keyframes = pathKeyframes(c, [{ t: 0, v: 20 }, { t: 5 * S, v: 170 }], (l, v) => ({ ...l, yaw: v }));
    const f = { ...c, ...flipView(c) };
    expect(f.look.yaw).toBe(-170);
    expect(f.look.pitch).toBe(-15);
    expect(f.look.fov).toBe(80);
    expect(f.keyframes.map((k) => k.look.yaw)).toEqual([-160, -10]);
    expect(f.keyframes.every((k) => k.smart)).toBe(true);
    // Twice puts it back.
    const back = { ...f, ...flipView(f) };
    expect(back.keyframes.map((k) => k.look.yaw)).toEqual([20, 170]);
    expect(back.look).toEqual(c.look);
  });

  it('turns a direction lock with it', () => {
    const c = newClip('a.360', 10 * S, true);
    c.stabilize = { ...c.stabilize, lock: { yaw: -90, pitch: 5 } };
    expect(flipView(c).stabilize?.lock).toEqual({ yaw: 90, pitch: -5 });
  });
});
