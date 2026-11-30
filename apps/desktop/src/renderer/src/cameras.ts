// Recordings from cameras other than GoPro: Insta360 (.insv), DJI (.OSV, .MP4) and Ricoh Theta S.
// Works out how to stitch their two fisheye pictures (see rig.ts in media360) and reads their
// motion sensor and GPS into the same streams GoPro files give. Garmin VIRB 360 and stitched files
// need nothing here: they carry the usual 360 tags.

import { djiTrack, hasInstaTrailer, joinReaders, openMedia, readDji, readInsta360, topLevelBoxes, type ByteReader, type MediaInfo, type VideoTrackInfo } from '@ace/engine';
import { djiRig, instaRig, rigLayout, thetaRig, type EacLayout } from '@ace/media360';
import { attitudeOrientation, DJI_AXES, gpsFromFixes, imuOrientation, INSTA_AXES, type OrientationData } from '@ace/telemetry';
import { ace, baseName, ipcReader } from './api';

export interface OtherCamera {
  model: string;
  /** How to stitch it; null for a regular (not 360) video. */
  layout: EacLayout | null;
  /** When the recording is more than this file (Insta360's two files, one lens each): what to read instead. */
  reader?: ByteReader;
  info?: MediaInfo;
  /** The tracks to decode, in the order the layout's streams number them. */
  tracks: VideoTrackInfo[];
  orientation: OrientationData | null;
  /** The other file it's made of. */
  partner?: string;
  /** Something to know (a missing file). */
  note?: string;
}

/** An Insta360 recording made as one file a lens: …_00_… and …_10_…. */
const INSTA_LENS_FILE = /^(VID|PRO_VID|LRV)_.*_(00|10)_\d+\.insv$/i;

/**
 * Leaves out the second lens's file of an Insta360 recording kept in two files (…_10_…) when its
 * first file (…_00_…) is also there or already imported: it opens with that one.
 */
export function withoutSecondLens(paths: string[], have: string[] = []): string[] {
  const all = new Set([...paths, ...have].map((p) => p.toLowerCase()));
  return paths.filter((p) => {
    const m = /^(.*[\\/])?(VID_\d{8}_\d{6})_10_(\d+\.insv)$/i.exec(p);
    return !m || !all.has(`${m[1] ?? ''}${m[2]}_00_${m[3]}`.toLowerCase());
  });
}

const sameSize = (a?: VideoTrackInfo, b?: VideoTrackInfo) => !!a && !!b && a.width === b.width && a.height === b.height;

/** A track whose samples are `by` bytes further on (its file comes after another in a joined reader). */
const shifted = (t: VideoTrackInfo, by: number): VideoTrackInfo => ({ ...t, samples: t.samples.map((s) => ({ ...s, offset: s.offset + by })) });

/** What another camera's file needs, or null when it is none of these (or a GoPro). */
export async function otherCamera(path: string, reader: ByteReader, info: MediaInfo): Promise<OtherCamera | null> {
  if (info.gpmfTrack) return null;
  // (The second file of an X3 pair, …_10_…, has no trailer of its own: it is known by its name.)
  if (INSTA_LENS_FILE.test(baseName(path)) || (await hasInstaTrailer(reader).catch(() => false))) return insta360(path, reader, info);
  if (djiTrack(info)) return dji(reader, info);
  return theta(reader, info);
}

async function open(p: string) {
  const r = ipcReader(p, (await ace.stat(p)).size);
  return { path: p, reader: r, info: await openMedia(r) };
}

async function insta360(path: string, reader: ByteReader, info: MediaInfo): Promise<OtherCamera | null> {
  let meta = await readInsta360(reader).catch(() => null);
  let first = { path, reader, info };
  let second: typeof first | null = null, note: string | undefined, partner: string | undefined;
  const v = info.videoTracks;
  // One lens a file (X3, ONE X2, ONE RS): …_00_ has the first lens and the calibration, …_10_ the other.
  if (v.length === 1 && (!meta || meta.perFile || !meta.offset)) {
    const pair = await ace.lensPair(path).catch(() => null);
    const other = pair && await open(pair.path).catch(() => null);
    if (other) partner = other.path;
    if (other && pair.second) second = other;
    else if (other) {
      second = first;
      first = other;
      meta = (await readInsta360(other.reader).catch(() => null)) ?? meta;
    } else note = `The other lens’s file (${baseName(path).replace(/_(00|10)_/, (_m, l: string) => (l === '00' ? '_10_' : '_00_'))}) isn’t in the folder, so only one lens can be shown.`;
  }
  if (!meta) return note ? { model: 'Insta360', layout: null, tracks: v.slice(0, 1), orientation: null, note } : null;
  const model = meta.camera || 'Insta360';
  const orientation = meta.motion ? imuOrientation(meta.motion, INSTA_AXES) : null;
  const t0 = first.info.videoTracks[0];
  if (!meta.offset || !t0) return { model, layout: null, tracks: v.slice(0, 1), orientation, note };
  if (second) {
    const t1 = second.info.videoTracks[0];
    if (!sameSize(t0, t1)) return { model, layout: null, tracks: v.slice(0, 1), orientation, note: 'The two lenses’ files don’t match, so only one lens can be shown.' };
    const rig = instaRig({ offset: meta.offset, window: meta.window, pictureW: t0.width, pictureH: t0.height });
    const tracks = [t0, shifted(t1!, first.reader.size)];
    const joined = joinReaders([first.reader, second.reader]);
    return { model, layout: rig && rigLayout(model, t0.width, t0.height, rig), reader: joined, info: { ...first.info, videoTracks: tracks }, tracks, orientation, partner };
  }
  if (v.length >= 2 && sameSize(v[0], v[1])) {
    const rig = instaRig({ offset: meta.offset, window: meta.window, pictureW: v[0]!.width, pictureH: v[0]!.height, reversed: meta.tracksReversed });
    if (rig) return { model, layout: rigLayout(model, v[0]!.width, v[0]!.height, rig), tracks: v.slice(0, 2), orientation, note };
  }
  return { model, layout: null, tracks: v.slice(0, 1), orientation, note };
}

async function dji(reader: ByteReader, info: MediaInfo): Promise<OtherCamera | null> {
  const d = await readDji(reader, info);
  if (!d) return null;
  const v = info.videoTracks;
  const is360 = !!d.lenses && v.length >= 2 && sameSize(v[0], v[1]);
  const gps = d.gps?.length ? gpsFromFixes(d.gps) : undefined;
  let orientation: OrientationData | null = null;
  if (d.motion && is360) orientation = { ...attitudeOrientation(d.motion, DJI_AXES, d.accel), gps };
  else if (d.accel || gps) {
    // A regular clip: its sensors' readings for the gauges (G-force, speed), no orientation.
    const a = d.accel ? attitudeOrientation({ t: new Float64Array(0), q: new Float32Array(0) }, DJI_AXES, d.accel) : null;
    orientation = { cori: [], grav: [], accl: a?.accl, gps, streams: ['ACCL'], axesKnown: true };
  }
  if (!is360) return { model: d.product, layout: null, tracks: v.slice(0, 1), orientation };
  const rig = djiRig(d.lenses!.master, d.lenses!.slave, d.lenses!.masterTrack);
  return { model: d.product, layout: rigLayout(d.product, v[0]!.width, v[0]!.height, rig), tracks: v.slice(0, 2), orientation };
}

/** Ricoh Theta S: both lenses side by side in a 16:9 picture; the camera's name is in the file's header. */
async function theta(reader: ByteReader, info: MediaInfo): Promise<OtherCamera | null> {
  const t = info.videoTracks[0];
  if (!t || info.videoTracks.length !== 1 || Math.abs(t.width / t.height - 16 / 9) > 0.02) return null;
  const moov = (await topLevelBoxes(reader).catch(() => [])).find((b) => b.type === 'moov');
  if (!moov || moov.size > 16 * 1024 * 1024) return null;
  const text = new TextDecoder('latin1').decode(await reader.read(moov.offset, moov.size));
  if (!/RICOH THETA S\b/.test(text)) return null;
  return { model: 'Ricoh Theta S', layout: rigLayout('Ricoh Theta S', t.width, t.height, thetaRig()), tracks: [t], orientation: null };
}
