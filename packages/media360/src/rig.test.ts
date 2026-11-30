import { describe, expect, it } from 'vitest';
import { layoutForSize, rigLayout } from './eac';
import { mulVec, transpose, type Vec3 } from './math';
import { djiRig, instaRig, lensPoint, parseInstaOffset, rigLookup, rigUniforms, thetaRig, type DjiLensInput } from './rig';

// Calibration strings as an X5 and an X3 write them.
const X5 = '2_2.000000_4266.040_4266.390_2689.250_2703.080_0.409_-0.381_89.965_0.000000_0.000000_0.000000_0.24259843_1.33183777_0.03402105_-4.60448074_0.00000000_-0.00078776_-0.00109209_0.01341257_0.00341814_-0.00505066_0.00070317_-0.00831295_-0.00288465_10752_5376_113_2.000000_4273.750_4275.240_8079.520_2688.520_-0.574_-0.313_89.604_-0.000202_-0.000151_-0.031897_0.23359746_1.47924089_-0.63781452_-3.66537929_0.00000000_-0.00160438_0.00146465_0.01153687_-0.00606955_-0.00421255_0.00088728_-0.00692103_0.01957353_10752_5376_113_394240';
const X3 = '2_1.948170_4597.920_4596.740_2971.240_2999.860_-0.032_-0.132_90.087_0.000000_0.000000_0.000000_0.39580351_1.26307452_-3.94253397_0.00006722_0.00005392_11904_5952_71_1.948170_4613.020_4612.550_8925.880_2984.840_0.033_-0.117_90.268_0.000828_-0.000003_-0.027023_0.40179503_1.18871808_-3.76753139_-0.00176296_0.00066290_11904_5952_71_199424';
const window = (src: number, dst: number) => ({ srcW: src, srcH: src, dstW: dst, dstH: dst, offX: 0, offY: 0 });

/** The direction a lens looks along, in the app's axes (y up). */
const axis = (m: number[]): Vec3 => { const z = mulVec(transpose(m as never), [0, 0, 1]); return [z[0], -z[1], z[2]]; };

describe('fisheye rigs', () => {
  it('reads Insta360 calibration strings', () => {
    const x5 = parseInstaOffset(X5)!, x3 = parseInstaOffset(X3)!;
    expect(x5.version).toBe(6);
    expect(x5.lenses).toHaveLength(2);
    expect(x5.lenses[0]!.dist).toHaveLength(13);
    expect(x5.lenses[1]!.type).toBe(113);
    expect(x3.version).toBe(3);
    expect(x3.lenses[0]!.dist).toHaveLength(5);
    expect(parseInstaOffset('2_1_2_3')).toBeNull();
  });

  it('puts the X5 lenses back to back, centred in their pictures', () => {
    const rig = instaRig({ offset: X5, window: window(5376, 5312), pictureW: 3840, pictureH: 3840, reversed: true })!;
    const [a, b] = rig.lenses;
    // Reversed: the first lens is on the second track.
    expect([a!.stream, b!.stream]).toEqual([1, 0]);
    expect(a!.cx).toBeCloseTo(0.5, 1);
    expect(b!.cy).toBeCloseTo(0.5, 1);
    const za = axis(a!.camFromRig), zb = axis(b!.camFromRig);
    expect(za[2]).toBeGreaterThan(0.99);
    expect(zb[2]).toBeLessThan(-0.99);
    expect([a!.back, b!.back]).toEqual([false, true]);
    // Straight ahead is the middle of the front lens, and only that lens is used.
    const ahead = rigLookup(rig, [0, 0, 1]);
    expect(ahead.w).toBe(0);
    expect(ahead.lenses[0]!.p!.u).toBeCloseTo(a!.cx, 2);
    expect(rigLookup(rig, [0, 0, -1]).w).toBe(1);
    // On the seam both lenses see it, and they are blended.
    const side = rigLookup(rig, [1, 0, 0]);
    expect(side.lenses.every((l) => l.ok)).toBe(true);
    expect(side.w).toBeGreaterThan(0.1);
    expect(side.w).toBeLessThan(0.9);
  });

  it('keeps an X3 lens inside its picture out to its field', () => {
    const rig = instaRig({ offset: X3, window: window(5952, 5760), pictureW: 2880, pictureH: 2880 })!;
    for (const l of rig.lenses) {
      for (let a = 0; a < 2 * Math.PI; a += 0.5) {
        const t = l.maxTheta;
        const p = lensPoint(l, [Math.sin(t) * Math.cos(a), Math.sin(t) * Math.sin(a), Math.cos(t)])!;
        expect(p.u).toBeGreaterThan(-0.01);
        expect(p.u).toBeLessThan(1.01);
        expect(Math.hypot(p.u - l.cx, p.v - l.cy)).toBeGreaterThan(0.4);
      }
    }
  });

  it('builds a DJI Osmo 360 rig with the forward lens on its track', () => {
    const lens = (yaw: number): DjiLensInput => ({ fx: 1046, fy: 1046, cx: 1920, cy: 1916, k: [0.068, -0.0138, 0, 0, 0.001], p: [0.0118, -0.0073], width: 3840, height: 3840, yaw, pitch: 90.6, roll: 0.4 });
    const rig = djiRig(lens(-0.5), lens(179.5), 1);
    const [slave, master] = rig.lenses;
    expect(master!.stream).toBe(1);
    expect(slave!.stream).toBe(0);
    expect(axis(master!.camFromRig)[2]).toBeGreaterThan(0.99);
    expect(master!.back).toBe(false);
    // A lens 90° out: about 0.23 of the picture from its centre at this focal length.
    const p = lensPoint(master!, [1, 0, 0])!;
    expect(Math.hypot(p.u - master!.cx, p.v - master!.cy)).toBeCloseTo((1046 / 3840) * (Math.PI / 2) * 1.15, 1);
    const ahead = rigLookup(rig, [0, 0, 1]);
    expect(ahead.w).toBe(1);
    expect(ahead.lenses[1]!.p!.u).toBeCloseTo(0.5, 2);
  });

  it('keeps each Theta S lens on its own half of the picture', () => {
    const rig = thetaRig();
    expect(rigLookup(rig, [0, 0, 1]).lenses[0]!.p!.u).toBeLessThan(0.5);
    expect(rigLookup(rig, [0, 0, -1]).lenses[1]!.p!.u).toBeGreaterThan(0.5);
    for (const d of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0]] as Vec3[]) expect(rigLookup(rig, d).lenses.some((l) => l.ok)).toBe(true);
  });

  it('packs the shader uniforms and keeps them when resized', () => {
    const rig = instaRig({ offset: X5, window: window(5376, 5312), pictureW: 3840, pictureH: 3840, reversed: true })!;
    const u = rigUniforms(rig);
    expect(u).toHaveLength(96);
    expect(u[3]).toBe(1); // first lens: stream 1
    expect(u[7]).toBe(1); // generation 6 distortion
    expect(u[13 * 0 + 12]).toBeCloseTo(rig.lenses[0]!.fx, 5);
    expect(u[29]).toBeCloseTo(rig.lenses[0]!.maxTheta, 5);
    expect(u[48 + 30]).toBe(1); // second lens faces back
    const small = layoutForSize(rigLayout('X5', 3840, 3840, rig), 960, 960);
    expect(small.rig).toBe(rig);
    expect(small.streamWidth).toBe(960);
  });
});
