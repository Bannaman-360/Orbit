// Real map imagery behind the GPS map gauge. The renderer can't reach the internet (the page's
// security policy allows no connections), so the main process fetches the tiles, keeps them in the
// app's data folder (`map/`), and hands back the image bytes. Saved tiles mean a replay or an export
// doesn't need the internet again.
//
// The services are Esri's public World Imagery and World Street Map tiles, used with the credit
// drawn on the map (see LICENSING.md). Both are looked up by the same z/x/y tile scheme.

import { app, ipcMain, net } from 'electron';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SOURCES = {
  satellite: (z: number, x: number, y: number) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
} as const;
type Kind = keyof typeof SOURCES;

const MAX_Z = 19;
/** Tiles asked for in one go (a gauge shows at most 3 × 3, and a few clips at once). */
const MAX_BATCH = 32;
const TIMEOUT_MS = 12_000;
const MIN_BYTES = 200;
const MAX_BYTES = 5_000_000;

const isKind = (k: unknown): k is Kind => typeof k === 'string' && k in SOURCES;
const isTile = (z: unknown, x: unknown, y: unknown) => {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
  const n = 2 ** (z as number);
  return (z as number) >= 0 && (z as number) <= MAX_Z && (x as number) >= 0 && (x as number) < n && (y as number) >= 0 && (y as number) < n;
};

const cacheDir = () => path.join(app.getPath('userData'), 'map');
const fileFor = (kind: Kind, z: number, x: number, y: number) => path.join(cacheDir(), kind, String(z), String(x), `${y}.img`);
/** Rendered trail maps, kept by the renderer (one picture per clip). */
const trailsDir = () => path.join(app.getPath('userData'), 'map-pictures');
const imageFile = (key: string) => path.join(trailsDir(), `${key}.png`);
const isKey = (k: unknown): k is string => typeof k === 'string' && /^[a-z0-9-]{8,80}$/.test(k);

/** A tile kept from last time, or null. */
async function fromDisk(file: string): Promise<Uint8Array | null> {
  try {
    const b = await readFile(file);
    return b.length >= MIN_BYTES ? new Uint8Array(b) : null;
  } catch { return null; }
}

async function download(kind: Kind, z: number, x: number, y: number): Promise<Uint8Array | null> {
  const file = fileFor(kind, z, x, y);
  const saved = await fromDisk(file);
  if (saved) return saved;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const r = await net.fetch(SOURCES[kind](z, x, y), {
      signal: stop.signal,
      headers: { 'User-Agent': `ActionCamEditor/${app.getVersion()} (map gauge)` },
    });
    if (!r.ok || !/^image\//i.test(r.headers.get('content-type') ?? '')) return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.length < MIN_BYTES || bytes.length > MAX_BYTES) return null;
    // Written beside the real file and renamed, so a quit halfway never leaves half a picture.
    await mkdir(path.dirname(file), { recursive: true });
    const part = `${file}.part`;
    await writeFile(part, bytes);
    await rename(part, file);
    return bytes;
  } catch {
    // Offline, timed out, or the service said no: the gauge draws without imagery.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One tile, shared with any other request for the same one already underway. */
const pending = new Map<string, Promise<Uint8Array | null>>();
function tile(kind: Kind, z: number, x: number, y: number): Promise<Uint8Array | null> {
  const key = `${kind}/${z}/${x}/${y}`;
  const now = pending.get(key);
  if (now) return now;
  const p = download(kind, z, x, y).finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

/** A batch, a few at a time (the renderer asks for what a gauge shows). */
async function batch(kind: Kind, list: [number, number, number][]): Promise<(Uint8Array | null)[]> {
  const out: (Uint8Array | null)[] = new Array(list.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      const [z, x, y] = list[i]!;
      out[i] = await tile(kind, z, x, y);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
  return out;
}

/** Registers the map tile requests (see mapTiles.ts in the renderer). */
export function setupMapTiles() {
  ipcMain.handle('map:tile', (_e, kind: unknown, z: unknown, x: unknown, y: unknown) =>
    isKind(kind) && isTile(z, x, y) ? tile(kind, z as number, x as number, y as number) : null);
  ipcMain.handle('map:image-read', async (_e, key: unknown) => {
    if (!isKey(key)) return null;
    try {
      const b = await readFile(imageFile(key));
      return b.length > 200 && b.length < 12_000_000 ? new Uint8Array(b) : null;
    } catch { return null; }
  });
  ipcMain.handle('map:image-write', async (_e, key: unknown, data: unknown) => {
    if (!isKey(key) || !(data instanceof Uint8Array) || data.length < 200 || data.length > 12_000_000) return false;
    const file = imageFile(key);
    await mkdir(path.dirname(file), { recursive: true });
    // (Written beside it and renamed, so a quit halfway never leaves half a picture.)
    await writeFile(`${file}.part`, data);
    await rename(`${file}.part`, file);
    return true;
  });
  ipcMain.handle('map:tiles', async (_e, kind: unknown, list: unknown) => {
    if (!isKind(kind) || !Array.isArray(list)) return [];
    const items = list.slice(0, MAX_BATCH);
    const out: (Uint8Array | null)[] = new Array(items.length).fill(null);
    const wanted: [number, number, number][] = [], at: number[] = [];
    items.forEach((t, i) => {
      if (Array.isArray(t) && t.length === 3 && isTile(t[0], t[1], t[2])) { wanted.push(t as [number, number, number]); at.push(i); }
    });
    const got = await batch(kind, wanted);
    got.forEach((b, i) => { out[at[i]!] = b; });
    return out;
  });
}
