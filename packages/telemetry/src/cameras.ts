// Motion data from other cameras, turned into the same orientation streams GoPro files carry
// (see orientation.ts): Insta360's raw gyro and accelerometer, DJI's attitude.
//
// Both come out with `axesKnown`: CORI is already in the convention the stabiliser expects (the
// default axis map), so it doesn't have to be guessed from the footage. As with GoPro, a CORI
// quaternion q here means quatToMat(q) = P · R · P, where R turns the camera's directions (app
// axes) into the world's and P = diag(1, −1, 1): that is, R in axes with y pointing down, which
// is how both cameras' rigs are described (see rig.ts in media360). GRAV is which way is down,
// in those same camera axes.

import { type Mat3, type Vec3, axisAngle, cross, dot, matToQuat, mulMat, mulVec, normalize, rotationBetween, transpose } from '@ace/media360';
import type { GpsSample } from './metrics';
import type { OrientationData, TimedQuat, TimedVec3 } from './orientation';

const G = 9.80665;
const DOWN: Vec3 = [0, 1, 0];

/**
 * Insta360's sensor axes onto the rig's (x right, y down, z forward): rig = (−z, x, −y).
 * Worked out on X5 footage by matching the gyro's turns against the picture; the X3's gravity
 * reading agrees.
 */
export const INSTA_AXES: Mat3 = [0, 0, -1, 1, 0, 0, 0, -1, 0];

/**
 * DJI's body axes onto the rig's: rig = (y, z, x). The same matrix turns north-east-down (the
 * world DJI's attitude is in) into east-down-north, which is the world here. Worked out on
 * Osmo 360 II footage.
 */
export const DJI_AXES: Mat3 = [0, 1, 0, 0, 0, 1, 1, 0, 0];

export interface ImuReadings {
  /** µs, media time. */
  t: Float64Array;
  /** g, sensor axes. */
  acc: Float32Array;
  /** rad/s, sensor axes. */
  gyro: Float32Array;
}

/**
 * Orientation from a gyro and accelerometer: the gyro's turns added up, with the accelerometer
 * slowly pulling "down" back where gravity is (over about `settleS` seconds, so leaning into a
 * corner doesn't tip the horizon).
 */
export function imuOrientation(m: ImuReadings, axes: Mat3, opts: { stepUs?: number; settleS?: number } = {}): OrientationData {
  const n = m.t.length, step = opts.stepUs ?? 20_000, settle = opts.settleS ?? 5;
  const acc = (i: number): Vec3 => mulVec(axes, [m.acc[i * 3]!, m.acc[i * 3 + 1]!, m.acc[i * 3 + 2]!]);
  const gyro = (i: number): Vec3 => mulVec(axes, [m.gyro[i * 3]!, m.gyro[i * 3 + 1]!, m.gyro[i * 3 + 2]!]);
  // Start level with the first half second's gravity.
  const start: Vec3 = [0, 0, 0];
  for (let i = 0; i < n && m.t[i]! - m.t[0]! < 500_000; i++) { const a = acc(i); start[0] -= a[0]; start[1] -= a[1]; start[2] -= a[2]; }
  let R: Mat3 = Math.hypot(...start) > 1e-6 ? rotationBetween(normalize(start), DOWN) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const cori: TimedQuat[] = [], grav: TimedVec3[] = [], accl: TimedVec3[] = [];
  let nextOut = -Infinity, nextAcc = -Infinity;
  for (let i = 0; i < n; i++) {
    const t = m.t[i]!;
    if (i > 0) {
      const dt = Math.min(0.05, Math.max(0, (t - m.t[i - 1]!) / 1e6));
      const w = gyro(i), rate = Math.hypot(...w);
      if (rate * dt > 1e-9) R = mulMat(R, axisAngle(w, rate * dt));
      const a = acc(i), g = Math.hypot(...a);
      // Only readings near 1 g say where down is.
      if (g > 0.75 && g < 1.25 && dt > 0) {
        const meas = normalize([-a[0], -a[1], -a[2]]), pred = mulVec(transpose(R), DOWN);
        const ax = cross(meas, pred), s = Math.hypot(...ax);
        const angle = Math.atan2(s, dot(meas, pred));
        if (s > 1e-9) R = mulMat(R, axisAngle(ax, angle * Math.min(1, dt / settle)));
      }
      // Keep it a rotation.
      if (i % 1000 === 0) R = orthonormal(R);
    }
    if (t >= nextOut) {
      cori.push({ t, q: matToQuat(R) });
      grav.push({ t, v: mulVec(transpose(R), DOWN) });
      nextOut = t + step;
    }
    if (t >= nextAcc) {
      const a = acc(i);
      accl.push({ t, v: [a[0] * G, a[1] * G, a[2] * G] });
      nextAcc = t + 5_000;
    }
  }
  return { cori, grav, accl, streams: ['IMU'], axesKnown: true };
}

function orthonormal(m: Mat3): Mat3 {
  const x = normalize([m[0], m[3], m[6]]);
  let y: Vec3 = [m[1], m[4], m[7]];
  y = normalize([y[0] - x[0] * dot(x, y), y[1] - x[1] * dot(x, y), y[2] - x[2] * dot(x, y)]);
  const z = cross(x, y);
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

export interface AttitudeReadings {
  t: Float64Array;
  /** (w, x, y, z) a reading: body → world (north, east, down). */
  q: Float32Array;
}

/** Orientation from a camera that works out its own attitude (DJI). */
export function attitudeOrientation(a: AttitudeReadings, axes: Mat3, accel?: { t: Float64Array; v: Float32Array }): OrientationData {
  const At = transpose(axes);
  const cori: TimedQuat[] = [], grav: TimedVec3[] = [];
  for (let i = 0; i < a.t.length; i++) {
    const q: [number, number, number, number] = [a.q[i * 4]!, a.q[i * 4 + 1]!, a.q[i * 4 + 2]!, a.q[i * 4 + 3]!];
    const R = mulMat(mulMat(axes, quatMat(q)), At);
    cori.push({ t: a.t[i]!, q: matToQuat(R) });
    grav.push({ t: a.t[i]!, v: mulVec(transpose(R), DOWN) });
  }
  const accl: TimedVec3[] = [];
  if (accel) for (let i = 0, last = -Infinity; i < accel.t.length; i++) {
    const t = accel.t[i]!;
    if (t < last + 5_000) continue;
    last = t;
    const v = mulVec(axes, [accel.v[i * 3]!, accel.v[i * 3 + 1]!, accel.v[i * 3 + 2]!]);
    accl.push({ t, v: [v[0] * G, v[1] * G, v[2] * G] });
  }
  return { cori, grav, accl: accl.length ? accl : undefined, streams: ['ATTITUDE'], axesKnown: true };
}

function quatMat([w, x, y, z]: [number, number, number, number]): Mat3 {
  const n = Math.hypot(w, x, y, z) || 1;
  w /= n; x /= n; y /= n; z /= n;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
}

/** Positions with a time each: ground speed worked out from the fixes about a second either side. */
export function gpsFromFixes(fixes: { t: number; lat: number; lon: number; alt: number }[]): GpsSample[] {
  const r = Math.PI / 180, R = 6_371_000;
  const dist = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
    const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  };
  return fixes.map((f, i) => {
    let lo = i, hi = i;
    while (lo > 0 && f.t - fixes[lo - 1]!.t <= 1e6) lo--;
    while (hi < fixes.length - 1 && fixes[hi + 1]!.t - f.t <= 1e6) hi++;
    const dt = (fixes[hi]!.t - fixes[lo]!.t) / 1e6;
    return { t: f.t, lat: f.lat, lon: f.lon, alt: f.alt, speed: dt > 0.2 ? dist(fixes[lo]!, fixes[hi]!) / dt : 0, fix: 3 };
  });
}
