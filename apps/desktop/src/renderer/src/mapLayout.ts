// Where a GPS track sits on a real map: Web Mercator (the projection map tiles use), the zoom that
// fits a route into a gauge, and which tiles that covers. Pure numbers, so they can be tested
// without the app (mapLayout.test.ts); mapTiles.ts fetches and draws them.

export const TILE_PX = 256;
/** The closest the map zooms in (about 0.6 m a pixel; imagery gets soft past this anyway). */
export const MAX_ZOOM = 18;
export const MIN_ZOOM = 2;

export interface LatLon { lat: number; lon: number }

/** A gauge's map: `scale` world pixels across at `zoom`, and the world pixel at its top-left. */
export interface MapView {
  zoom: number;
  scale: number;
  left: number;
  top: number;
  /** Side of the square, in pixels. */
  size: number;
  /** The longitudes in `points` were taken the short way round from this one. */
  lon0: number;
}

export interface MapTile {
  z: number;
  x: number;
  y: number;
  /** Where the tile's top-left corner goes in the gauge (pixels). */
  dx: number;
  dy: number;
}

const clampLat = (lat: number) => Math.max(-85.05112878, Math.min(85.05112878, lat));

/** Longitude and latitude to the unit square map tiles are cut from (0,0 top-left; 1,1 bottom-right). */
export function mercator(lat: number, lon: number): { x: number; y: number } {
  const s = Math.sin((clampLat(lat) * Math.PI) / 180);
  return { x: (lon + 180) / 360, y: 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI) };
}

/**
 * The view that fits `points` in a square gauge of `sizePx`, with a margin so the track doesn't run
 * along the edge. Null without two usable positions.
 */
export function mapView(points: readonly LatLon[], sizePx: number, margin = 0.08): MapView | null {
  if (sizePx < 2) return null;
  const ok = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && (p.lat !== 0 || p.lon !== 0));
  if (ok.length < 2) return null;
  // Positions that cross the 180° meridian are kept together (a ride is never the width of the
  // world, so this is always the short way round).
  const lon0 = ok[0]!.lon;
  const m = ok.map((p) => mercator(p.lat, shortLon(lon0, p.lon)));
  const x0 = Math.min(...m.map((p) => p.x)), x1 = Math.max(...m.map((p) => p.x));
  const y0 = Math.min(...m.map((p) => p.y)), y1 = Math.max(...m.map((p) => p.y));
  const span = Math.max(x1 - x0, y1 - y0, 1e-7);
  const inner = sizePx * Math.max(0.2, 1 - 2 * margin);
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.floor(Math.log2(inner / (TILE_PX * span)))));
  const scale = TILE_PX * 2 ** zoom;
  const cx = ((x0 + x1) / 2) * scale, cy = ((y0 + y1) / 2) * scale;
  return { zoom, scale, left: cx - sizePx / 2, top: cy - sizePx / 2, size: sizePx, lon0 };
}

/** The tiles a view shows, with where each goes. Missing ones (past the edge of the world) are left out. */
export function visibleTiles(view: MapView): MapTile[] {
  const n = 2 ** view.zoom;
  const minX = Math.floor(view.left / TILE_PX);
  const maxX = Math.floor((view.left + view.size - 1) / TILE_PX);
  const minY = Math.max(0, Math.floor(view.top / TILE_PX));
  const maxY = Math.min(n - 1, Math.floor((view.top + view.size - 1) / TILE_PX));
  const out: MapTile[] = [];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      out.push({ z: view.zoom, x: ((x % n) + n) % n, y, dx: x * TILE_PX - view.left, dy: y * TILE_PX - view.top });
    }
  }
  return out;
}

/**
 * The same map at another size: `view` was worked out for an image of its own size (a cached
 * picture), and the gauge draws it smaller or larger, keeping exactly the same ground.
 */
export function scaleView(view: MapView, sizePx: number): MapView {
  const k = sizePx / view.size;
  const cx = view.left + view.size / 2, cy = view.top + view.size / 2;
  return { ...view, scale: view.scale * k, size: sizePx, left: cx * k - sizePx / 2, top: cy * k - sizePx / 2 };
}

/** Where the middle of the view is, in degrees (for a map camera). */
export function viewCentre(view: MapView): { lat: number; lon: number } {
  const x = (view.left + view.size / 2) / view.scale;
  const y = (view.top + view.size / 2) / view.scale;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
  return { lat, lon: ((((x * 360 - 180) % 360) + 540) % 360) - 180 };
}

/** A position in the gauge, in pixels from its top-left. */
export function project(view: MapView, p: LatLon): { x: number; y: number } {
  const m = mercator(p.lat, shortLon(view.lon0, p.lon));
  return { x: m.x * view.scale - view.left, y: m.y * view.scale - view.top };
}

/** `lon` taken the short way round from `lon0` (across the 180° meridian). */
function shortLon(lon0: number, lon: number): number {
  return lon0 + ((((lon - lon0) % 360) + 540) % 360) - 180;
}

/** What the imagery is credited to, drawn small on the map (full credits are in LICENSING.md). */
export const BASEMAP_CREDIT = {
  satellite: '© Esri, Maxar, Earthstar Geographics',
  trails: '© OpenMapTiles, © OpenStreetMap contributors',
} as const;
