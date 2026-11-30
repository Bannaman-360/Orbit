import { describe, expect, it } from 'vitest';
import { IDENTITY, quatToMat, type Mat3 } from '@ace/media360';
import { attitudeOrientation, DJI_AXES, gpsFromFixes, imuOrientation } from './cameras';
import { DEFAULT_AXIS_MAP, Stabilizer } from './orientation';

const opts = { smoothing: 'off', horizon: false, axisMap: DEFAULT_AXIS_MAP } as const;

/** Readings at 1 kHz for `s` seconds. */
function readings(s: number, acc: [number, number, number], gyro: [number, number, number]) {
  const n = Math.round(s * 1000);
  const t = new Float64Array(n), a = new Float32Array(n * 3), g = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { t[i] = i * 1000; a.set(acc, i * 3); g.set(gyro, i * 3); }
  return { t, acc: a, gyro: g };
}

describe('other cameras’ motion data', () => {
  it('finds down from a still camera’s accelerometer', () => {
    // Identity axes: the sensor's +y reads 1 g (it points up), so down is −y in the rig, which is up in the app's axes.
    const d = imuOrientation(readings(2, [0, -1, 0], [0, 0, 0]), IDENTITY);
    expect(d.axesKnown).toBe(true);
    const g = new Stabilizer(d).gravityIn(1e6, opts)!;
    expect(g[1]).toBeCloseTo(-1, 3);
  });

  it('adds up the gyro’s turns', () => {
    // A quarter turn about the rig's down axis in one second (no gravity reading to pull it back).
    const d = imuOrientation(readings(1.001, [0, 0, 0], [0, Math.PI / 2, 0]), IDENTITY);
    const last = quatToMat(d.cori[d.cori.length - 1]!.q);
    // The camera's forward (z) now points along the rig's +x… in world terms: turned 90° about y.
    expect(Math.abs(last[2])).toBeCloseTo(1, 2);
    expect(last[8]).toBeCloseTo(0, 2);
  });

  it('stays level while still for a long time', () => {
    const d = imuOrientation(readings(20, [0, -1, 0], [0, 0, 0]), IDENTITY, { settleS: 2 });
    const g = d.grav[d.grav.length - 1]!.v;
    expect(g[1]).toBeCloseTo(1, 3);
  });

  it('turns DJI attitude into camera orientation with down where it should be', () => {
    // Level and still: body = north-east-down, so the camera looks north with down along body z.
    const t = Float64Array.from([0, 40_000]), q = Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0]);
    const d = attitudeOrientation({ t, q }, DJI_AXES, { t: Float64Array.from([0]), v: Float32Array.from([0, 0, -1]) });
    // Body z (down) is the rig's y (down): level.
    expect(d.grav[0]!.v).toEqual([0, 1, 0]);
    const R = quatToMat(d.cori[0]!.q) as Mat3;
    R.forEach((x, i) => expect(x).toBeCloseTo(IDENTITY[i]!, 6));
    expect(Math.hypot(...d.accl![0]!.v)).toBeCloseTo(9.80665, 4);
    expect(new Stabilizer(d).coriFit).toEqual({ axisMap: DEFAULT_AXIS_MAP, invert: false, score: 0 });
  });

  it('works out speed from GPS fixes', () => {
    // 0.001° of latitude a second is about 111 m/s.
    const fixes = Array.from({ length: 21 }, (_, i) => ({ t: i * 100_000, lat: 50 + i * 0.0001, lon: 0, alt: 10 }));
    const g = gpsFromFixes(fixes);
    expect(g[10]!.speed).toBeCloseTo(111.2, 0);
    expect(g[10]!.fix).toBe(3);
  });
});
