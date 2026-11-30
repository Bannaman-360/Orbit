import { describe, expect, it } from 'vitest';
import { djiFrame, djiHeader } from './dji';
import { hasInstaTrailer, instaPartner, offsetVersion, readInsta360 } from './insta360';
import { pbFields, pbFloats, pbMsg, pbNumber, pbText } from './protobuf';

// --- A tiny protobuf writer, for building test messages ---
const varint = (n: number): number[] => { const out: number[] = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 128; out.push(b); } while (n); return out; };
const key = (f: number, w: number) => varint(f * 8 + w);
const v = (f: number, n: number) => [...key(f, 0), ...varint(n)];
const f32 = (f: number, x: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, x, true); return [...key(f, 5), ...b]; };
const f64 = (f: number, x: number) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x, true); return [...key(f, 1), ...b]; };
const bytes = (f: number, b: number[] | Uint8Array) => [...key(f, 2), ...varint(b.length), ...b];
const str = (f: number, s: string) => bytes(f, [...new TextEncoder().encode(s)]);
const msg = (f: number, ...parts: number[][]) => bytes(f, parts.flat());
const reader = (d: Uint8Array) => ({ size: d.length, read: async (o: number, n: number) => d.slice(o, o + n) });

describe('protobuf reader', () => {
  it('reads every wire type', () => {
    const b = Uint8Array.from([...v(1, 300), ...f32(2, 1.5), ...f64(3, -2.25), ...str(4, 'hi'), ...msg(5, v(1, 7)), ...bytes(6, [0, 0, 128, 63, 0, 0, 0, 64])]);
    const fs = pbFields(b);
    expect(fs.map((x) => x.f)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(fs[0]!.n).toBe(300);
    expect(pbNumber(fs[1])).toBe(1.5);
    expect(pbNumber(fs[2])).toBe(-2.25);
    expect(pbText(fs, 4)).toBe('hi');
    expect(pbMsg(fs, 5)[0]!.n).toBe(7);
    expect(pbFloats(fs[5])).toEqual([1, 2]);
  });
  it('refuses a cut-off message', () => {
    expect(() => pbFields(Uint8Array.from([...key(1, 2), 10, 1, 2]))).toThrow();
  });
});

const X5 = '2_2.000000_4266.040_4266.390_2689.250_2703.080_0.409_-0.381_89.965_0.000000_0.000000_0.000000_0.24259843_1.33183777_0.03402105_-4.60448074_0.00000000_-0.00078776_-0.00109209_0.01341257_0.00341814_-0.00505066_0.00070317_-0.00831295_-0.00288465_10752_5376_113_2.000000_4273.750_4275.240_8079.520_2688.520_-0.574_-0.313_89.604_-0.000202_-0.000151_-0.031897_0.23359746_1.47924089_-0.63781452_-3.66537929_0.00000000_-0.00160438_0.00146465_0.01153687_-0.00606955_-0.00421255_0.00088728_-0.00692103_0.01957353_10752_5376_113_394240';

/** An Insta360 file end: records, each followed by its descriptor, then the 72-byte footer. */
function trailer(records: [number, number[] | Uint8Array][]): Uint8Array {
  const body: number[] = [];
  for (const [id, data] of records) {
    body.push(...data, 0, id, ...[0, 8, 16, 24].map((s) => (data.length >>> s) & 255));
  }
  const n = body.length + 72;
  const foot = [...new Array(32).fill(0), ...[0, 8, 16, 24].map((s) => (n >>> s) & 255), 3, 0, 0, 0, ...new TextEncoder().encode('8db42d694ccc418790edff439fe026bf')];
  return Uint8Array.from([...new Array(100).fill(7), ...body, ...foot]);
}

describe('Insta360 trailer', () => {
  it('reads the calibration, layout and motion sensor', async () => {
    const meta = [
      ...str(2, 'Insta360 X5'), ...str(111, X5), ...v(24, 1_000_000), ...f64(28, 1.6), ...v(62, 1),
      ...msg(65, v(1, 16), v(2, 2000)), ...msg(27, v(1, 5376), v(2, 5376), v(3, 5312), v(4, 5312)),
      ...v(79, 2), ...v(80, 1), ...v(131, 4),
    ];
    // Two raw readings: time (µs), accelerometer then gyro, 16-bit offset by 32768.
    const imu = new Uint8Array(40), dv = new DataView(imu.buffer);
    [[1_100_000, 32768 + 2048, 32768, 32768, 32768, 32768, 32768 + 16384], [1_101_000, 32768, 32768, 32768, 32768, 32768, 32768]].forEach((r, i) => {
      dv.setBigUint64(i * 20, BigInt(r[0]!), true);
      for (let k = 0; k < 6; k++) dv.setUint16(i * 20 + 8 + k * 2, r[k + 1]!, true);
    });
    const file = trailer([[3, imu], [1, meta]]);
    expect(await hasInstaTrailer(reader(file))).toBe(true);
    const info = (await readInsta360(reader(file)))!;
    expect(info.camera).toBe('Insta360 X5');
    expect(info.offset).toBe(X5);
    expect(offsetVersion(info.offset!)).toBe(6);
    expect(info.window).toEqual({ srcW: 5376, srcH: 5376, dstW: 5312, dstH: 5312, offX: 0, offY: 0 });
    expect(info.tracksReversed).toBe(true);
    expect(info.perFile).toBe(false);
    const m = info.motion!;
    expect(m.t[0]).toBeCloseTo(100_000 - 1600, 3);
    expect(m.acc[0]).toBeCloseTo(1, 6); // 2048 / (32768 / 16) g
    expect(m.gyro[2]).toBeCloseTo((1000 * Math.PI) / 180, 6);
  });
  it('treats older cameras as one lens a file, and names the other file', async () => {
    const info = (await readInsta360(reader(trailer([[1, str(2, 'Insta360 X3')]]))))!;
    expect(info.perFile).toBe(true);
    expect(instaPartner('VID_20231218_150323_00_022.insv')).toEqual({ name: 'VID_20231218_150323_10_022.insv', second: true });
    expect(instaPartner('VID_20231218_150323_10_022.insv')).toEqual({ name: 'VID_20231218_150323_00_022.insv', second: false });
    expect(instaPartner('GS010004.360')).toBeNull();
  });
  it('ignores other files', async () => {
    expect(await readInsta360(reader(new Uint8Array(500)))).toBeNull();
  });
});

describe('DJI metadata', () => {
  const lens = (yaw: number) => [...f32(1, 1046), ...f32(2, 1046), ...f32(3, 1920), ...f32(4, 1916), ...f32(5, 0.068), ...f32(6, -0.0138), ...f32(7, 0.0118), ...f32(8, -0.0073), ...f32(10, 3840), ...f32(11, 3840), ...f32(12, yaw), ...f32(13, 90.6), ...f32(14, 0.4), ...f32(15, 0.001)];
  it('reads the camera and its lenses', () => {
    const first = Uint8Array.from([...msg(1, msg(1, str(1, 'dvtm_oq101.proto'), str(10, 'Osmo 360'))), ...msg(2, msg(6, msg(1, lens(179.5)), msg(2, lens(-0.5))))]);
    const h = djiHeader(first)!;
    expect(h.product).toBe('Osmo 360');
    expect(h.lenses!.masterTrack).toBe(1);
    expect(h.lenses!.master.yaw).toBeCloseTo(-0.5, 4);
    expect(h.lenses!.slave.yaw).toBeCloseTo(179.5, 4);
    // No tangential terms of their own: k3 and k4 are them.
    expect(h.lenses!.master.p[0]).toBeCloseTo(0.0118, 6);
    expect(h.lenses!.master.k[2]).toBe(0);
  });
  it('reads attitude, accelerometer and GPS from a frame', () => {
    const q = (w: number, x: number) => msg(3, f32(1, w), f32(2, x), f32(3, 0), f32(4, 0));
    const frame = Uint8Array.from(msg(3,
      msg(2, msg(10, f32(2, 0), f32(3, 0), f32(4, -1))),
      msg(3, msg(2, msg(1, v(1, 5), q(1, 0), q(0.9, 0.1)))),
      msg(4, msg(4, msg(1, v(1, 1), f64(2, 52.57), f64(3, -0.33)), v(2, 61224))),
    ));
    const f = djiFrame(frame);
    expect(f.q).toEqual([1, 0, 0, 0]);
    expect(f.acc).toEqual([[0, 0, -1]]);
    expect(f.gps).toEqual({ lat: 52.57, lon: -0.33, alt: 61.224 });
  });
});
