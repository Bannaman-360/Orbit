import { describe, expect, it } from 'vitest';
import { mapView, mercator, project, TILE_PX, visibleTiles, type LatLon } from './mapLayout';

const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) < e;

// A short ride: about 500 m north and 900 m east of the start (around 50° N).
const ride: LatLon[] = Array.from({ length: 40 }, (_, i) => ({ lat: 50 + i * 0.00012, lon: -120 + i * 0.00025 }));

describe('map layout', () => {
  it('projects the world the way map tiles are cut', () => {
    expect(mercator(0, 0).x).toBeCloseTo(0.5, 9);
    expect(mercator(0, 0).y).toBeCloseTo(0.5, 9);
    expect(mercator(0, -180).x).toBeCloseTo(0, 9);
    expect(mercator(0, 180).x).toBeCloseTo(1, 9);
    // The top of the projection, 85.0511° N, is the top of the world.
    expect(mercator(85.05112878, 0).y).toBeCloseTo(0, 5);
    // North is up: a higher latitude is a smaller y.
    expect(mercator(51, 0).y).toBeLessThan(mercator(50, 0).y);
  });

  it('fits the ride into the gauge, with a margin', () => {
    const v = mapView(ride, 300)!;
    expect(v).not.toBeNull();
    const pts = ride.map((p) => project(v, p));
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    // Everything is inside, and it fills most of the box.
    expect(Math.min(...xs)).toBeGreaterThan(300 * 0.1);
    expect(Math.max(...xs)).toBeLessThan(300 * 0.9);
    expect(Math.min(...ys)).toBeGreaterThan(300 * 0.1);
    expect(Math.max(...ys)).toBeLessThan(300 * 0.9);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(300 * 0.4);
  });

  it('zooms in further for a smaller ride and a bigger gauge', () => {
    const small = ride.slice(0, 10);
    expect(mapView(small, 300)!.zoom).toBeGreaterThan(mapView(ride, 300)!.zoom);
    expect(mapView(ride, 600)!.zoom).toBeGreaterThan(mapView(ride, 300)!.zoom);
    // Never past the closest zoom, even for a ride that barely moved.
    expect(mapView([ride[0]!, ride[0]!], 400)!.zoom).toBeLessThanOrEqual(18);
  });

  it('covers the whole gauge with tiles', () => {
    const v = mapView(ride, 300)!;
    const tiles = visibleTiles(v);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.every((t) => t.z === v.zoom)).toBe(true);
    expect(Math.min(...tiles.map((t) => t.dx))).toBeLessThanOrEqual(0);
    expect(Math.min(...tiles.map((t) => t.dy))).toBeLessThanOrEqual(0);
    expect(Math.max(...tiles.map((t) => t.dx + TILE_PX))).toBeGreaterThanOrEqual(300);
    expect(Math.max(...tiles.map((t) => t.dy + TILE_PX))).toBeGreaterThanOrEqual(300);
    // A 300 px gauge needs at most 3 × 3 tiles.
    expect(tiles.length).toBeLessThanOrEqual(9);
    // No duplicates.
    expect(new Set(tiles.map((t) => `${t.z}/${t.x}/${t.y}`)).size).toBe(tiles.length);
  });

  it('takes the short way round the 180° meridian', () => {
    const v = mapView([{ lat: 0, lon: 179.99 }, { lat: 0, lon: -179.99 }], 300)!;
    // The two are 0.02° apart, not 359.98°: they land close together.
    const a = project(v, { lat: 0, lon: 179.99 }), b = project(v, { lat: 0, lon: -179.99 });
    expect(Math.abs(a.x - b.x)).toBeLessThan(300);
    expect(v.zoom).toBeGreaterThan(10);
  });

  it('needs two real positions', () => {
    expect(mapView([], 300)).toBeNull();
    expect(mapView([{ lat: 0, lon: 0 }, { lat: 0, lon: 0 }], 300)).toBeNull();
    expect(mapView([{ lat: 50, lon: -120 }], 300)).toBeNull();
    expect(mapView(ride, 1)).toBeNull();
  });

  it('stays inside the map at the edge of the world', () => {
    const v = mapView([{ lat: 84, lon: 0 }, { lat: 84.1, lon: 0.1 }], 300)!;
    const tiles = visibleTiles(v);
    const n = 2 ** v.zoom;
    expect(tiles.every((t) => t.x >= 0 && t.x < n && t.y >= 0 && t.y < n)).toBe(true);
  });
});
