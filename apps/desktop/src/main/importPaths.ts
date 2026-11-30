// What a set of dropped or picked files and folders holds that can be imported.

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const VIDEO_EXT = ['360', 'mp4', 'mov', 'lrv', 'm4v', 'insv', 'osv', 'glv'];
export const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg'];
const ext = (p: string) => path.extname(p).slice(1).toLowerCase();
export const hasExt = (p: string, list: string[]) => list.includes(ext(p));

export interface Found {
  video: string[];
  audio: string[];
  /** Things left out, and why (shown to the user). */
  skipped: { name: string; why: string }[];
}

/** Folders are looked into this deep (a card's DCIM/100GOPRO is two levels down). */
const DEPTH = 3;
const MAX_FILES = 2000;

/**
 * Sorts paths into videos and sound. Folders are searched (hidden ones and macOS packages are
 * not). A GoPro's low-resolution .LRV copy is left out when its full recording is there too.
 */
export async function findImportable(paths: string[]): Promise<Found> {
  const files: string[] = [];
  const skipped: Found['skipped'] = [];
  const walk = async (p: string, depth: number, top: boolean) => {
    if (files.length >= MAX_FILES) return;
    const s = await stat(p).catch(() => null);
    if (!s) { if (top) skipped.push({ name: path.basename(p), why: 'not found' }); return; }
    if (s.isDirectory()) {
      if (depth >= DEPTH || /\.(app|photoslibrary|fcpbundle|aplibrary)$/i.test(p)) return;
      const entries = await readdir(p, { withFileTypes: true }).catch(() => []);
      for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (e.name.startsWith('.')) continue;
        await walk(path.join(p, e.name), depth + 1, false);
      }
      return;
    }
    if (!s.isFile()) return;
    if (hasExt(p, VIDEO_EXT) || hasExt(p, AUDIO_EXT)) files.push(path.resolve(p));
    else if (top) skipped.push({ name: path.basename(p), why: ext(p) ? `.${ext(p)} files can’t be imported` : 'not a video' });
  };
  for (const p of paths) await walk(p, 0, true);

  // GoPro: GL010133.LRV is the proxy of GX010133.MP4 (same number, same folder).
  const full = new Set(files.filter((f) => !hasExt(f, ['lrv'])).map((f) => path.join(path.dirname(f), path.basename(f, path.extname(f)).slice(2).toLowerCase())));
  const video: string[] = [], audio: string[] = [];
  const have = new Set(files.map((f) => f.toLowerCase()));
  for (const f of [...new Set(files)]) {
    if (hasExt(f, ['lrv']) && full.has(path.join(path.dirname(f), path.basename(f, path.extname(f)).slice(2).toLowerCase()))) continue;
    if (otherCameraCopy(f, have)) continue;
    (hasExt(f, AUDIO_EXT) ? audio : video).push(f);
  }
  if (files.length >= MAX_FILES) skipped.push({ name: `More than ${MAX_FILES} files`, why: 'only the first ones were imported' });
  return { video, audio, skipped };
}

/**
 * Files other cameras write next to a recording that aren't recordings of their own: an Insta360
 * low-resolution copy (LRV_…_11_022.lrv beside VID_…_00_022.insv), the second lens of a recording
 * kept in two files (VID_…_10_022.insv: it's opened with VID_…_00_022.insv), and a Garmin VIRB's
 * low-resolution copy (V1160176.GLV beside V1160176.MP4). `have`: every path found, lower case.
 */
export function otherCameraCopy(f: string, have: Set<string>): boolean {
  const dir = path.dirname(f), name = path.basename(f), lower = (n: string) => path.join(dir, n).toLowerCase();
  let m = /^VID_(\d{8}_\d{6})_10_(\d+)\.insv$/i.exec(name);
  if (m) return have.has(lower(`VID_${m[1]}_00_${m[2]}.insv`));
  m = /^LRV_(\d{8}_\d{6})_\d{2}_(\d+)\.lrv$/i.exec(name);
  if (m) return [...have].some((h) => path.dirname(h) === dir.toLowerCase() && new RegExp(`^vid_${m![1]}_\\d{2}_${m![2]}\\.insv$`).test(path.basename(h)));
  m = /^(.+)\.glv$/i.exec(name);
  if (m) return have.has(lower(`${m[1]}.mp4`));
  return false;
}

export interface Wanted { path: string; size?: number }
export interface Candidate { path: string; size: number }
export interface Relink { from: string; to: string; how: 'name and size' | 'name' | 'size' }

/**
 * Finds where missing files went. Best: same name and size. Then the same name (the size wasn't
 * known), then the same size to the byte (a renamed file: sizes of videos are practically unique).
 * Each candidate is used once.
 */
export function matchMissing(wanted: Wanted[], candidates: Candidate[]): Relink[] {
  const used = new Set<string>();
  const out: Relink[] = [];
  const base = (p: string) => path.basename(p).toLowerCase();
  const take = (w: Wanted, test: (c: Candidate) => boolean, how: Relink['how']) => {
    const c = candidates.find((x) => !used.has(x.path) && test(x));
    if (!c) return false;
    used.add(c.path);
    out.push({ from: w.path, to: c.path, how });
    return true;
  };
  const left: Wanted[] = [];
  for (const w of wanted) if (!(w.size !== undefined && take(w, (c) => base(c.path) === base(w.path) && c.size === w.size, 'name and size'))) left.push(w);
  const left2: Wanted[] = [];
  for (const w of left) if (!(w.size === undefined && take(w, (c) => base(c.path) === base(w.path), 'name'))) left2.push(w);
  for (const w of left2) if (w.size !== undefined && w.size > 1_000_000) take(w, (c) => c.size === w.size, 'size');
  return out;
}
