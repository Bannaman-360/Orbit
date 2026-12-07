// The trail map under the GPS gauge: OpenStreetMap data from OpenFreeMap's public vector tiles,
// drawn by MapLibre into one picture per clip, kept in memory and on disk, then simply drawn by the
// gauge. No account, key or map server. The map is drawn without labels, so it stays clean when it
// is scaled down to a gauge; the credit is drawn on it by the gauge ("© OpenMapTiles, © OpenStreetMap").
//
// Pictures are made at a size close to the gauge. The route is projected with the same camera
// (scaleView), so the line sits exactly on the trails.

import { Map as MapLibreMap, setWorkerUrl, type StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { ace } from './api';
import { mapView, scaleView, viewCentre, type LatLon, type MapView } from './mapLayout';

// (MapLibre v6 ships its worker as a module; the bundler makes a self-contained one.)
setWorkerUrl(workerUrl);

/** Pictures are made at the size the gauge is drawn, from this ladder (so lines stay the right
 *  weight in a small preview and in a 4K export alike). */
const SIZES = [128, 192, 256, 320, 384, 512, 640, 768, 896, 1024, 1280, 1536];
/** The same margin the route is fitted with (see mapView). */
const MARGIN = 0.08;
const STYLE_TAG = 'gauge-v3';
const VERSION = 1;
/** Maximum number of pictures kept decoded at once. */
const MAX_IMAGES = 12;
const RETRY_MS = 30_000;
const RENDER_TIMEOUT_MS = 15_000;

/** A small, dark trail-map style of our own: trails light, roads dim, ski pistes dashed blue, no labels.
 *  Keeping it here (rather than fetching one of OpenFreeMap's styles) means no style, sprite or font
 *  requests, and trails that still read when the gauge is only a few hundred pixels across. */
const STYLE: StyleSpecification = {
  version: 8,
  sources: {
    ofm: {
      type: 'vector',
      url: 'https://tiles.openfreemap.org/planet',
      attribution: 'OpenFreeMap © OpenMapTiles, data © OpenStreetMap contributors',
    },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#0b0e10' } },
    {
      id: 'land', type: 'fill', source: 'ofm', 'source-layer': 'landcover',
      paint: {
        'fill-color': ['match', ['get', 'class'], 'wood', '#101a13', 'grass', '#0f1a12', 'farmland', '#12190f', 'rock', '#151515', 'ice', '#16242b', '#0e1411'],
        'fill-opacity': 0.72,
      },
    },
    {
      id: 'landuse', type: 'fill', source: 'ofm', 'source-layer': 'landuse',
      paint: {
        'fill-color': ['match', ['get', 'class'], 'residential', '#121416', 'park', '#0f1a12', 'commercial', '#131517', '#101214'],
        'fill-opacity': 0.5,
      },
    },
    { id: 'water', type: 'fill', source: 'ofm', 'source-layer': 'water', paint: { 'fill-color': '#0d2a3a' } },
    { id: 'waterway', type: 'line', source: 'ofm', 'source-layer': 'waterway', paint: { 'line-color': '#0d2a3a', 'line-width': 1 } },
    { id: 'building', type: 'fill', source: 'ofm', 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': '#181d20', 'fill-opacity': 0.8 } },
    {
      id: 'road', type: 'line', source: 'ofm', 'source-layer': 'transportation',
      filter: ['match', ['get', 'class'], ['path', 'track', 'rail', 'transit', 'ferry'], false, true],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'class'], 'motorway', '#7d8a95', 'trunk', '#75818c', 'primary', '#6b7681', 'secondary', '#5d6771', 'tertiary', '#535c65', 'minor', '#48515a', 'service', '#3f474f', '#3a4249'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.5, 14, 1.5, 18, 3.2],
      },
    },
    {
      id: 'path', type: 'line', source: 'ofm', 'source-layer': 'transportation',
      filter: ['match', ['get', 'class'], ['path', 'track'], true, false],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['match', ['get', 'class'], 'track', '#9db6c9', '#8ea6ba'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 14, 2.2, 18, 3.8],
        'line-opacity': 0.95,
      },
    },
    {
      id: 'piste', type: 'line', source: 'ofm', 'source-layer': 'piste',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#5f8fb0',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.7, 14, 1.6, 18, 2.8],
        'line-dasharray': [2, 1.5],
        'line-opacity': 0.8,
      },
    },
  ],
};

const images = new Map<string, ImageBitmap>();
const pending = new Map<string, Promise<ImageBitmap | null>>();
const failed = new Map<string, number>();

const trailKeys = new WeakMap<readonly LatLon[], string>();

function trailSizeFor(sizePx: number): number {
  return SIZES.find((size) => size >= sizePx) ?? SIZES[SIZES.length - 1]!;
}

/** A stable name for a route picture at the selected render size. */
function trailKey(points: readonly LatLon[], sizePx: number): string {
  const size = trailSizeFor(sizePx);
  const cached = trailKeys.get(points);
  if (cached) return `${cached}-${size}`;
  let h = 0x811c9dc5;
  const add = (s: string) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } };
  add(`v${VERSION}|${STYLE_TAG}|`);
  for (const p of points) add(`${p.lat.toFixed(5)},${p.lon.toFixed(5)};`);
  const key = `trail-v${VERSION}-${(h >>> 0).toString(36)}-${points.length}`;
  trailKeys.set(points, key);
  return `${key}-${size}`;
}

/** The camera the gauge uses for a trail picture: the picture's own view, scaled to the gauge. */
export function trailViewFor(points: readonly LatLon[], sizePx: number): MapView | null {
  const base = mapView(points, trailSizeFor(sizePx), MARGIN);
  return base ? scaleView(base, sizePx) : null;
}

/** A ready picture for this route at this gauge size, or null (asking for one for the next frame). */
export function trailImage(points: readonly LatLon[], sizePx: number): ImageBitmap | null {
  const key = trailKey(points, sizePx);
  const image = images.get(key);
  if (image) return image;
  const tried = failed.get(key);
  if (!pending.has(key) && (tried === undefined || performance.now() - tried > RETRY_MS)) void warmTrailImage(points, sizePx);
  return null;
}

/** Makes (or reads) the picture, for an export to wait on. Null when it can't be had (offline). */
export function warmTrailImage(points: readonly LatLon[], sizePx: number): Promise<ImageBitmap | null> {
  const key = trailKey(points, sizePx);
  const there = images.get(key);
  if (there) return Promise.resolve(there);
  const now = pending.get(key);
  if (now) return now;
  const p = loadOrRender(points, key, trailSizeFor(sizePx)).finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

async function loadOrRender(points: readonly LatLon[], key: string, renderPx: number): Promise<ImageBitmap | null> {
  try {
    const saved = await ace.mapImageRead(key);
    if (saved?.length) {
      const image = await createImageBitmap(new Blob([saved as unknown as BlobPart], { type: 'image/png' }));
      keep(key, image);
      failed.delete(key);
      return image;
    }
  } catch { /* not kept, or a bad file: draw a new one */ }
  try {
    const drawn = await draw(points, renderPx);
    if (!drawn) { failed.set(key, performance.now()); return null; }
    keep(key, drawn.image);
    failed.delete(key);
    // Kept for next time (and for playing and exporting without the internet).
    void ace.mapImageWrite(key, drawn.png).catch(() => {});
    return drawn.image;
  } catch {
    // No WebGL, no network, or a map that never loaded: the gauge draws just the route.
    failed.set(key, performance.now());
    return null;
  }
}

function keep(key: string, image: ImageBitmap) {
  images.set(key, image);
  while (images.size > MAX_IMAGES) {
    const old = images.keys().next().value as string;
    images.get(old)?.close();
    images.delete(old);
  }
}

/** One MapLibre map at a time (a second WebGL context at the same moment only costs memory). */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.then(() => {}, () => {});
  return p;
}

function draw(points: readonly LatLon[], renderPx: number): Promise<{ image: ImageBitmap; png: Uint8Array } | null> {
  return oneAtATime(() => render(points, renderPx));
}

async function render(points: readonly LatLon[], renderPx: number): Promise<{ image: ImageBitmap; png: Uint8Array } | null> {
  const view = mapView(points, renderPx, MARGIN);
  if (!view) return null;
  const centre = viewCentre(view);
  const holder = document.createElement('div');
  // In the page (so it is laid out and drawn) but invisible and out of the way.
  holder.style.cssText = `position:fixed;left:0;top:0;width:${renderPx}px;height:${renderPx}px;opacity:0;pointer-events:none;z-index:-1;`;
  holder.setAttribute('aria-hidden', 'true');
  document.body.append(holder);
  let map: MapLibreMap | null = null;
  try {
    map = new MapLibreMap({
      container: holder,
      style: STYLE,
      center: [centre.lon, centre.lat],
      // (MapLibre's world is 512 px at zoom 0; mapView's is 256, so its zoom is one less.)
      zoom: view.zoom - 1,
      interactive: false,
      attributionControl: false,
      canvasContextAttributes: { preserveDrawingBuffer: true },
      fadeDuration: 0,
      maxZoom: 18,
      pixelRatio: 1,
    });
    const loaded = await settle(map);
    if (!loaded) return null;
    // No labels: at gauge sizes they shrink to noise. Trails, roads and water still read.
    for (const layer of map.getStyle().layers) {
      if (layer.type === 'symbol') {
        try { map.removeLayer(layer.id); } catch { /* already gone */ }
      }
    }
    if (!(await settle(map))) return null;
    const canvas = map.getCanvas();
    const sized = canvas.width === renderPx && canvas.height === renderPx ? canvas : copyTo(canvas, renderPx);
    const blob = await new Promise<Blob | null>((resolve) => sized.toBlob(resolve, 'image/png'));
    if (!blob) return null;
    const png = new Uint8Array(await blob.arrayBuffer());
    const image = await createImageBitmap(blob);
    return { image, png };
  } finally {
    try { map?.remove(); } catch { /* already gone */ }
    holder.remove();
  }
}

/** Resolves when the map has finished (or after the timeout); true when its style is ready. */
function settle(map: MapLibreMap): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      let ready = false;
      try { ready = map.isStyleLoaded() === true; } catch { ready = false; }
      resolve(ready);
    };
    try { map.once('idle', finish); } catch { finish(); }
    setTimeout(finish, RENDER_TIMEOUT_MS);
  });
}

function copyTo(source: HTMLCanvasElement, side: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side;
  canvas.getContext('2d')!.drawImage(source, 0, 0, side, side);
  return canvas;
}
