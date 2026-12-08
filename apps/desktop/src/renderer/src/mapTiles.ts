// Map pictures for the GPS map gauge, kept as ready-to-draw bitmaps. The bytes come from the main
// process (mapTiles.ts there fetches and saves them), decoded once and kept in memory; a tile that
// couldn't be fetched is tried again later, so a ride looked at offline fills in once online.
//
// Drawing never waits: the gauge draws whatever is ready and asks for the rest for the next frame.

import { ace } from './api';
import type { MapTile } from './mapLayout';

/** The pictures fetched a tile at a time (the trail map is drawn by mapTrails.ts instead). */
export type BasemapKind = 'satellite';

/** About 15 maps at once; enough for the preview, and old ones give way rather than grow forever. */
const MAX_BITMAPS = 240;
/** How long before a tile that failed (offline) is asked for again. */
const RETRY_MS = 20_000;

const bitmaps = new Map<string, ImageBitmap>();
const failed = new Map<string, number>();
const loading = new Set<string>();
let version = 0;
const subs = new Set<() => void>();

const keyOf = (kind: BasemapKind, t: MapTile) => `${kind}/${t.z}/${t.x}/${t.y}`;

/** A tile already decoded, stamped as just used (null when it isn't here yet). */
export function getTile(kind: BasemapKind, t: MapTile): ImageBitmap | null {
  const key = keyOf(kind, t);
  const bmp = bitmaps.get(key);
  if (!bmp) return null;
  // Most recently used last, so the first key is the one to let go of.
  bitmaps.delete(key);
  bitmaps.set(key, bmp);
  return bmp;
}

function keep(key: string, bmp: ImageBitmap) {
  bitmaps.set(key, bmp);
  while (bitmaps.size > MAX_BITMAPS) {
    const old = bitmaps.keys().next().value as string;
    bitmaps.get(old)?.close();
    bitmaps.delete(old);
  }
}

/**
 * Fetches and decodes tiles that aren't here yet. Returns how many became ready; resolves when all
 * the ones that were missing have been tried (an export waits for this, the preview doesn't).
 */
export function warmTiles(kind: BasemapKind, tiles: readonly MapTile[]): Promise<number> {
  const now = performance.now();
  const todo = tiles.filter((t) => {
    const key = keyOf(kind, t);
    const tried = failed.get(key);
    return !bitmaps.has(key) && !loading.has(key) && (tried === undefined || now - tried > RETRY_MS);
  });
  if (!todo.length) return Promise.resolve(0);
  for (const t of todo) loading.add(keyOf(kind, t));
  return load(kind, todo).finally(() => { for (const t of todo) loading.delete(keyOf(kind, t)); });
}

async function load(kind: BasemapKind, tiles: readonly MapTile[]): Promise<number> {
  let bytes: (Uint8Array | null)[];
  try {
    bytes = await ace.mapTiles(kind, tiles.map((t) => [t.z, t.x, t.y] as [number, number, number]));
  } catch {
    bytes = tiles.map(() => null);
  }
  let got = 0;
  await Promise.all(tiles.map(async (t, i) => {
    const key = keyOf(kind, t);
    const b = bytes[i];
    if (!b?.length) { failed.set(key, performance.now()); return; }
    try {
      // (One per tile: a corrupt picture is just a tile that didn't arrive.)
      const bmp = await createImageBitmap(new Blob([b as unknown as BlobPart]));
      keep(key, bmp);
      failed.delete(key);
      got++;
    } catch { failed.set(key, performance.now()); }
  }));
  if (got) { version++; for (const f of subs) f(); }
  return got;
}

/** Changes when new map pictures arrive (for anything that redraws on its own schedule). */
export const mapTilesVersion = () => version;
export const subscribeMapTiles = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** For checks: forget what's cached (so tiles are fetched again). */
export const forgetMapTiles = () => {
  for (const b of bitmaps.values()) b.close();
  bitmaps.clear();
  failed.clear();
  version++;
  for (const f of subs) f();
};
