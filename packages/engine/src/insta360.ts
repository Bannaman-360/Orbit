// Insta360 recordings (.insv): what the camera keeps after the video, in a "trailer" at the end
// of the file. It holds the lens calibration (how to stitch the two fisheye pictures), the motion
// sensor (gyro and accelerometer) and, on some cameras, GPS. Layout as read by gyroflow's
// telemetry-parser (MIT / Apache-2.0), checked on X3 and X5 recordings.
//
// The last 72 bytes: 32 bytes of padding, the trailer's size (u32), its version (u32), and a
// 32-character marker. Before them, records one after the other, each followed by a 6-byte
// descriptor (format u8, id u8, size u32), so they are walked from the end backwards.

import { pbFields, pbGet, pbMsg, pbNumber, pbText, type PbField } from './protobuf';
import type { ByteReader } from './source';

const MAGIC = '8db42d694ccc418790edff439fe026bf';

/** Record ids. */
const OFFSETS = 0, METADATA = 1, GYRO = 3, GPS = 7;

export interface InstaWindow {
  /** The sensor window the calibration describes, and the part of it recorded. */
  srcW: number; srcH: number; dstW: number; dstH: number;
  offX: number; offY: number;
}

export interface InstaMotion {
  /** Media time of each reading, µs. */
  t: Float64Array;
  /** Accelerometer, g, in the sensor's own axes (x, y, z per reading). */
  acc: Float32Array;
  /** Gyro, radians per second, sensor axes. */
  gyro: Float32Array;
}

export interface InstaGps {
  /** Seconds since 1970. */
  unix: number;
  fix: boolean;
  lat: number;
  lon: number;
  /** m/s */
  speed: number;
  alt: number;
}

export interface Insta360Info {
  camera: string;
  /** The newest lens calibration the file has (an "offset" string), or undefined. */
  offset?: string;
  window?: InstaWindow;
  /** Picture size the camera says it recorded. */
  dimension?: [number, number];
  /** The two lenses' pictures are in the file's tracks the other way round (second lens first). */
  tracksReversed: boolean;
  /** One lens per file (X3, ONE X2, ONE RS): the other lens is in the file named …_10_… */
  perFile: boolean;
  motion?: InstaMotion;
  gps?: InstaGps[];
}

/** Whether the file ends with an Insta360 trailer. */
export async function hasInstaTrailer(reader: ByteReader): Promise<boolean> {
  if (reader.size < 72) return false;
  const foot = await reader.read(reader.size - 72, 72);
  return new TextDecoder('latin1').decode(foot.subarray(40, 72)) === MAGIC;
}

/** The records of the trailer, by id (each read on its own; the pictures in it are skipped). */
export async function instaRecords(reader: ByteReader, want: number[]): Promise<Map<number, Uint8Array>> {
  const out = new Map<number, Uint8Array>();
  if (!(await hasInstaTrailer(reader))) return out;
  const foot = await reader.read(reader.size - 72, 72);
  const n = new DataView(foot.buffer, foot.byteOffset, 72).getUint32(32, true);
  if (n < 78 || n > reader.size) return out;
  const start = reader.size - n;
  const where = new Map<number, { at: number; size: number }>();
  let pos = n - 78;
  for (let guard = 0; pos > 0 && guard < 256; guard++) {
    const d = await reader.read(start + pos, 6);
    const id = d[1]!, size = new DataView(d.buffer, d.byteOffset, 6).getUint32(2, true);
    if (size > pos) break;
    if (!where.has(id)) where.set(id, { at: pos - size, size });
    pos -= size + 6;
  }
  // The table of where each record is (newer cameras), for any the walk didn't reach.
  const table = where.get(OFFSETS);
  if (table && table.size % 10 === 0 && table.size <= 10 * 256) {
    const t = await reader.read(start + table.at, table.size);
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
    for (let k = 0; k < t.byteLength; k += 10) {
      const id = t[k]!, size = v.getUint32(k + 2, true), at = v.getUint32(k + 6, true);
      if (id && !where.has(id) && at + size <= n) where.set(id, { at, size });
    }
  }
  for (const id of want) {
    const w = where.get(id);
    if (w) out.set(id, await reader.read(start + w.at, w.size));
  }
  return out;
}

/** A signed 32-bit number sent as a varint (negative ones come as 64-bit two's complement). */
const int32 = (x: PbField | undefined) => {
  const v = x?.n ?? 0;
  return v >= 2 ** 63 ? v - 2 ** 64 : v >= 2 ** 31 && v < 2 ** 32 ? v - 2 ** 32 : v;
};

/** Calibration generation stated in an offset string's last number (0, 2, 3, 6…). */
export const offsetVersion = (s: string) => {
  const t = s.trim().split('_');
  const flags = Number(t[t.length - 1]);
  return Number.isFinite(flags) ? Math.floor(flags / 65536) : -1;
};

/** What the camera wrote into its trailer; null for files that aren't Insta360 recordings. */
export async function readInsta360(reader: ByteReader): Promise<Insta360Info | null> {
  const recs = await instaRecords(reader, [METADATA, GYRO, GPS]);
  const metaBytes = recs.get(METADATA);
  // (The second file of an X3 pair has motion data but no metadata of its own.)
  if (!metaBytes && !recs.size) return null;
  let meta: PbField[] = [];
  try {
    meta = metaBytes ? pbFields(metaBytes) : [];
  } catch {
    meta = [];
  }
  const camera = pbText(meta, 2) ?? '';
  // Newest calibration first: offset_v6, v3, then the older strings.
  let offset: string | undefined;
  for (const f of [111, 54, 53, 5]) {
    const s = pbText(meta, f)?.trim();
    if (s && [6, 3].includes(offsetVersion(s))) { offset = s; break; }
  }
  const crop = pbMsg(meta, 27);
  const window: InstaWindow | undefined = crop.length
    ? { srcW: int32(pbGet(crop, 1)), srcH: int32(pbGet(crop, 2)), dstW: int32(pbGet(crop, 3)), dstH: int32(pbGet(crop, 4)), offX: int32(pbGet(crop, 5)), offY: int32(pbGet(crop, 6)) }
    : undefined;
  const dim = pbMsg(meta, 19);
  const streamType = pbGet(meta, 131)?.n ?? 0, order = pbGet(meta, 80)?.n ?? 0, panoType = pbGet(meta, 79)?.n ?? 0;
  // As telemetry-parser: the listed newer bodies say when their tracks are reversed; older ones,
  // which state none of this, record one lens per file.
  const orderBodies = ['Insta360 X4', 'Insta360 X5', 'Insta360 X4 Air', 'Insta360 X6', 'Antigravity A1', 'Insta360 DM'];
  const perFile = streamType === 2 || panoType === 3 || (!streamType && !order && !panoType);
  const tracksReversed = !perFile && orderBodies.includes(camera) && streamType !== 1 && order === 1;

  const firstFrameUs = pbGet(meta, 24)?.n ?? 0;
  const gyroDelayMs = pbNumber(pbGet(meta, 28)) ?? 0;
  const cfg = pbMsg(meta, 65);
  const raw = (pbGet(meta, 62)?.n ?? 0) === 1;
  const motion = parseGyro(recs.get(GYRO), raw, cfg.length ? (pbGet(cfg, 1)?.n || 16) : 16, cfg.length ? (pbGet(cfg, 2)?.n || 2000) : 2000, firstFrameUs, gyroDelayMs);
  return {
    camera,
    offset,
    window: window && window.srcW > 0 && window.dstW > 0 ? window : undefined,
    dimension: dim.length ? [int32(pbGet(dim, 1)), int32(pbGet(dim, 2))] : undefined,
    tracksReversed,
    perFile,
    motion,
    gps: parseGps(recs.get(GPS)),
  };
}

/**
 * The gyro record: a reading every millisecond or so. Raw cameras store each as a time (µs, u64)
 * and six 16-bit numbers (accelerometer then gyro, offset by 32768, scaled by the ranges the
 * metadata states); others store six doubles (g and radians per second).
 */
export function parseGyro(d: Uint8Array | undefined, raw: boolean, accRange: number, gyroRange: number, firstFrameUs: number, gyroDelayMs: number): InstaMotion | undefined {
  if (!d) return undefined;
  const size = raw ? 20 : 56, n = Math.floor(d.byteLength / size);
  if (n < 2) return undefined;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const t = new Float64Array(n), acc = new Float32Array(n * 3), gyro = new Float32Array(n * 3);
  const accK = accRange / 32768, gyroK = ((gyroRange / 32768) * Math.PI) / 180;
  for (let i = 0; i < n; i++) {
    const at = i * size;
    t[i] = Number(v.getBigUint64(at, true)) - firstFrameUs - gyroDelayMs * 1000;
    for (let k = 0; k < 3; k++) {
      if (raw) {
        acc[i * 3 + k] = (v.getUint16(at + 8 + k * 2, true) - 32768) * accK;
        gyro[i * 3 + k] = (v.getUint16(at + 14 + k * 2, true) - 32768) * gyroK;
      } else {
        acc[i * 3 + k] = v.getFloat64(at + 8 + k * 8, true);
        gyro[i * 3 + k] = v.getFloat64(at + 32 + k * 8, true);
      }
    }
  }
  return { t, acc, gyro };
}

/** GPS record: 53 bytes a fix. */
export function parseGps(d: Uint8Array | undefined): InstaGps[] | undefined {
  if (!d || d.byteLength < 53) return undefined;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength), out: InstaGps[] = [];
  for (let at = 0; at + 53 <= d.byteLength; at += 53) {
    const unix = Number(v.getBigUint64(at, true)) + v.getUint16(at + 8, true) / 1000;
    const lat = v.getFloat64(at + 11, true), lon = v.getFloat64(at + 20, true);
    out.push({
      unix,
      fix: d[at + 10] === 0x41, // 'A'
      lat: d[at + 19] === 0x53 ? -Math.abs(lat) : lat, // 'S'
      lon: d[at + 28] === 0x57 ? -Math.abs(lon) : lon, // 'W'
      speed: v.getFloat64(at + 29, true),
      alt: v.getFloat64(at + 45, true),
    });
  }
  return out.length ? out : undefined;
}

/**
 * The file holding the other lens of a one-lens-per-file recording: VID_…_00_022.insv ↔
 * VID_…_10_022.insv. Null for other names.
 */
export function instaPartner(name: string): { name: string; second: boolean } | null {
  const parts = name.split('_');
  if (parts.length < 3) return null;
  const k = parts.length - 2, lens = parts[k]!;
  if (lens !== '00' && lens !== '10') return null;
  parts[k] = lens === '00' ? '10' : '00';
  return { name: parts.join('_'), second: lens === '00' };
}
