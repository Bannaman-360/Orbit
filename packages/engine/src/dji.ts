// DJI recordings (Osmo 360 .OSV, Osmo Action .MP4): the camera writes a 'djmd' track, one
// protocol-buffer message a frame. The first also says which camera it is and, on the 360
// cameras, how each lens bends the picture (to stitch them). Every frame has the camera's
// attitude from its motion sensor (about 40 readings a frame), and some have GPS. Field numbers
// as read by gyroflow's telemetry-parser (MIT / Apache-2.0), checked on Osmo 360 and Osmo 360 II
// recordings.

import { pbAll, pbFloats, pbGet, pbMsg, pbNumber, pbText, pbTry, type PbField } from './protobuf';
import type { ByteReader, DataTrackInfo, MediaInfo } from './source';

/** One lens's calibration (pixels of a `width` × `height` picture; angles in degrees). */
export interface DjiLens {
  fx: number; fy: number; cx: number; cy: number;
  /** Kannala–Brandt radial terms k1…k5. */
  k: number[];
  /** Tangential terms p1, p2. */
  p: [number, number];
  width: number; height: number;
  yaw: number; pitch: number; roll: number;
}

export interface DjiMotion {
  /** Media time of each reading, µs. */
  t: Float64Array;
  /** The camera's attitude (w, x, y, z): body to world (north, east, down). */
  q: Float32Array;
}

export interface DjiAccel {
  t: Float64Array;
  /** g, in the sensor's axes. */
  v: Float32Array;
}

export interface DjiGps { t: number; lat: number; lon: number; alt: number }

export interface DjiInfo {
  product: string;
  /** The two lenses of a 360 camera: the one facing forward (the screen side) and the other. */
  lenses?: { master: DjiLens; slave: DjiLens; masterTrack: number };
  motion?: DjiMotion;
  accel?: DjiAccel;
  gps?: DjiGps[];
}

/** The DJI data track of a file, if it has one. */
export const djiTrack = (info: MediaInfo): DataTrackInfo | undefined => info.dataTracks?.find((t) => t.codec.startsWith('djmd') && t.samples.length > 0);

function dewarp(fields: PbField[]): DjiLens | null {
  const n = (f: number) => pbNumber(pbGet(fields, f)) ?? 0;
  const fx = n(1), width = n(10), height = n(11);
  if (!(fx > 0 && width > 0 && height > 0)) return null;
  const k = [n(5), n(6), n(7), n(8), n(15)];
  let p = pbFloats(pbGet(fields, 20)) as number[];
  // Some write the tangential terms where k3 and k4 go.
  if (!(p.length >= 2 && (p[0] || p[1]))) { p = [k[2]!, k[3]!]; k[2] = 0; k[3] = 0; }
  return { fx, fy: n(2) || fx, cx: n(3), cy: n(4), k, p: [p[0] ?? 0, p[1] ?? 0], width, height, yaw: n(12), pitch: n(13), roll: n(14) };
}

/** Which lens faces forward is told by the product: the newer bodies put it on the first track. */
const MASTER_FIRST = /360 II|Osmo 360 2|Air|Avata 360/i;

/** The camera and lens calibration from the first message. */
export function djiHeader(first: Uint8Array): Pick<DjiInfo, 'product' | 'lenses'> | null {
  const top = pbTry(first);
  const header = pbMsg(pbMsg(top, 1), 1);
  const product = pbText(header, 10);
  if (!product) return null;
  const stream = pbMsg(top, 2);
  let lenses: DjiInfo['lenses'];
  // The lens calibration's place differs between bodies (6 on the Osmo 360, 5 on later ones).
  for (const field of [6, 5]) {
    const pano = pbMsg(stream, field);
    const slot = (i: number) => { const d = pbMsg(pano, i); return d.length ? dewarp(d) : null; };
    // Slots come in pairs, odd the second lens, even the forward one: 1/2 as calibrated, 5/6 with
    // lens guards on, 9/10 under water (the mode is in the next field).
    const mode = pbGet(pbMsg(stream, field + 1), 1)?.n ?? 0;
    const pair = mode === 1 ? [5, 6] : mode === 2 ? [9, 10] : [1, 2];
    const slave = slot(pair[0]!) ?? slot(1), master = slot(pair[1]!) ?? slot(2);
    if (slave && master) {
      lenses = { slave, master, masterTrack: MASTER_FIRST.test(product) ? 0 : 1 };
      break;
    }
  }
  return { product, lenses };
}

const quat = (fields: PbField[]): [number, number, number, number] => [1, 2, 3, 4].map((f) => pbNumber(pbGet(fields, f)) ?? 0) as [number, number, number, number];

/** What one frame's message says about motion and position. */
export function djiFrame(buf: Uint8Array): { q?: [number, number, number, number]; acc?: [number, number, number][]; gps?: Omit<DjiGps, 't'> } {
  const frame = pbMsg(pbTry(buf), 3);
  if (!frame.length) return {};
  const out: ReturnType<typeof djiFrame> = {};
  const imu = pbMsg(frame, 3);
  const att = pbMsg(pbMsg(imu, 2), 1);
  const qs = pbAll(att, 3).map((x) => quat(pbTry(x.b)));
  if (qs.length && Math.hypot(...qs[0]!) > 0.5) out.q = qs[0];
  // Accelerometer: the raw readings (later bodies, 4–6 of each) or one a frame (Osmo 360).
  const raw = pbAll(pbMsg(imu, 5), 2).map((x) => { const f = pbTry(x.b); return [4, 5, 6].map((k) => pbNumber(pbGet(f, k)) ?? 0) as [number, number, number]; });
  if (raw.length) out.acc = raw;
  else {
    const a = pbMsg(pbMsg(frame, 2), 10);
    const v = [2, 3, 4].map((k) => pbNumber(pbGet(a, k)) ?? 0) as [number, number, number];
    if (a.length && Math.hypot(...v) > 0.05) out.acc = [v];
  }
  const where = pbMsg(frame, 4);
  for (const f of [4, 2]) {
    const g = pbMsg(where, f);
    const c = pbMsg(g, 1);
    const lat = pbNumber(pbGet(c, 2)), lon = pbNumber(pbGet(c, 3));
    if (lat !== undefined && lon !== undefined && (lat || lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      out.gps = { lat, lon, alt: (pbGet(g, 2)?.n ?? 0) / 1000 };
      break;
    }
  }
  return out;
}

/** Everything the DJI track says, or null for files without one. */
export async function readDji(reader: ByteReader, info: MediaInfo, opts: { motion?: boolean } = {}): Promise<DjiInfo | null> {
  const tracks = info.dataTracks?.filter((t) => t.codec.startsWith('djmd') && t.samples.length) ?? [];
  for (const track of tracks) {
    const first = track.samples[0]!;
    const head = djiHeader(await reader.read(first.offset, first.size));
    if (!head) continue;
    const out: DjiInfo = { ...head };
    if (opts.motion === false) return out;
    const n = track.samples.length;
    const qt: number[] = [], qv: number[] = [], at: number[] = [], av: number[] = [], gps: DjiGps[] = [];
    const BATCH = 48;
    for (let i = 0; i < n; i += BATCH) {
      const part = track.samples.slice(i, i + BATCH);
      const bufs = await Promise.all(part.map((s) => reader.read(s.offset, s.size)));
      for (const [j, s] of part.entries()) {
        const f = djiFrame(bufs[j]!);
        if (f.q) { qt.push(s.timestamp); qv.push(...f.q); }
        if (f.acc) f.acc.forEach((a, k) => { at.push(s.timestamp + (k * s.duration) / f.acc!.length); av.push(...a); });
        const last = gps[gps.length - 1];
        // (Each frame repeats the latest fix.)
        if (f.gps && !(last && last.lat === f.gps.lat && last.lon === f.gps.lon)) gps.push({ t: s.timestamp, ...f.gps });
      }
    }
    if (qt.length > 1) out.motion = { t: Float64Array.from(qt), q: Float32Array.from(qv) };
    if (at.length > 1) out.accel = { t: Float64Array.from(at), v: Float32Array.from(av) };
    if (gps.length) out.gps = gps;
    return out;
  }
  return null;
}
