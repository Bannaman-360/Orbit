import { describe, expect, it } from 'vitest';
import { unwrapView, wrapView } from './look';

const R = Math.PI / 180;
// The camera rotation the renderer uses (media360 viewRotation): rotY(yaw) · rotX(−pitch) · rotZ(−roll).
type M = number[];
const mul = (a: M, b: M) => [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!));
const rx = (a: number) => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
const ry = (a: number) => [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
const rz = (a: number) => [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];
const viewRotation = (y: number, p: number, r: number) => mul(mul(ry(y), rx(-p)), rz(-r));
const mat = (v: { yaw: number; pitch: number; roll: number }) => viewRotation(v.yaw * R, v.pitch * R, v.roll * R);
const same = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i]!, 9));

describe('free 360 panning', () => {
  it('shows the same picture after wrapping, for any pitch', () => {
    for (const yaw of [-170, -30, 0, 45, 179]) for (const roll of [-20, 0, 10, 170]) for (let pitch = -400; pitch <= 400; pitch += 17) {
      const w = wrapView(yaw, pitch, roll);
      expect(Math.abs(w.pitch)).toBeLessThanOrEqual(90);
      expect(Math.abs(w.yaw)).toBeLessThanOrEqual(180);
      expect(Math.abs(w.roll)).toBeLessThanOrEqual(180);
      same(mat(w), mat({ yaw, pitch, roll }));
    }
  });
  it('unwraps an upside-down look into a pitch past 90° and back', () => {
    const w = wrapView(30, 130, 0);
    expect(w).toEqual({ yaw: -150, pitch: 50, roll: -180 });
    const u = unwrapView(w);
    expect(u.pitch).toBeCloseTo(130);
    same(mat(u), mat(w));
    expect(unwrapView({ yaw: 10, pitch: 20, roll: 5 })).toEqual({ yaw: 10, pitch: 20, roll: 5 });
  });
});
