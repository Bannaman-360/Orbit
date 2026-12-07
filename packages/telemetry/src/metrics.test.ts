import { describe, expect, it } from 'vitest';
import { dropPositionGlitches, TelemetrySeries, usableGps, type GpsSample } from './metrics';

// 10 Hz GPS heading north at 10 m/s for 20 s, climbing 1 m/s.
const track = (fix = 3): GpsSample[] =>
  Array.from({ length: 201 }, (_, i) => ({ t: i * 100_000, lat: 45 + (i * 1) / 111_195, lon: 7, alt: 100 + i / 10, speed: 10, fix }));

describe('TelemetrySeries', () => {
  it('reports speed, altitude and distance', () => {
    const t = new TelemetrySeries(track());
    expect(t.hasGps).toBe(true);
    expect(t.speedAt(10e6)).toBeCloseTo(10, 5);
    expect(t.altitudeAt(10e6)).toBeCloseTo(110, 0);
    expect(t.distanceAt(20e6)).toBeCloseTo(200, -1);
    expect(t.maxSpeed).toBeCloseTo(10, 5);
  });
  it('ignores samples without a fix (GoPro writes 0,0 while searching)', () => {
    const t = new TelemetrySeries(track(0));
    expect(t.hasGps).toBe(false);
    expect(Number.isNaN(t.speedAt(1e6))).toBe(true);
  });
  it('takes a ride the camera never marked as a fix when its precision is usable (GS010144)', () => {
    const weak = track(0).map((s) => ({ ...s, dop: 6.3 }));
    const t = new TelemetrySeries(weak);
    expect(t.hasGps).toBe(true);
    expect(t.weakGps).toBe(true);
    expect(t.maxSpeed).toBeCloseTo(10, 5);
    expect(t.distanceAt(20e6)).toBeCloseTo(200, -1);
    // No signal at all (99.99), or no precision given: still no GPS.
    expect(new TelemetrySeries(track(0).map((s) => ({ ...s, dop: 99.99 }))).hasGps).toBe(false);
    // With a fix anywhere, only the fixes count, as before.
    const mixed = weak.map((s, i) => (i < 100 ? s : { ...s, fix: 3 }));
    expect(usableGps(mixed)).toMatchObject({ weak: false });
    expect(usableGps(mixed).samples).toHaveLength(101);
    expect(new TelemetrySeries(track()).weakGps).toBe(false);
  });
  it('a weak signal’s position glitches are left out', () => {
    // Standing still, 10 Hz: a one-off 20 m jump, then the position moving 60 m away and staying.
    const still = Array.from({ length: 100 }, (_, i) => ({ t: i * 100_000, lat: 45, lon: 7, alt: 100, speed: 0.3, fix: 0, dop: 6 }));
    still[20] = { ...still[20]!, lat: 45 + 20 / 111_195 };
    for (let i = 50; i < 100; i++) still[i] = { ...still[i]!, lat: 45 + 60 / 111_195 };
    const kept = dropPositionGlitches(still);
    expect(kept.some((s) => s.t === 2e6)).toBe(false);
    // The move is believed once it has held for 2 s, and only then.
    expect(kept.filter((s) => s.t >= 5e6 && s.t < 7e6)).toHaveLength(0);
    expect(kept.filter((s) => s.t >= 7e6)).toHaveLength(30);
    // Standing still, the distance doesn't count the jumps.
    expect(new TelemetrySeries(still).totalDistance).toBeLessThan(1);
    // Riding at 14 m/s, 1.4 m every 0.1 s, nothing is dropped.
    expect(dropPositionGlitches(track(0).map((s, i) => ({ ...s, lat: 45 + (i * 1.4) / 111_195, speed: 14 })))).toHaveLength(201);
  });
  it('fits the track into the map square', () => {
    const t = new TelemetrySeries(track());
    const xs = t.track.map((p) => p.x), ys = t.track.map((p) => p.y);
    expect(Math.min(...ys)).toBeCloseTo(0, 5);
    expect(Math.max(...ys)).toBeCloseTo(1, 5);
    expect(xs.every((x) => Math.abs(x - 0.5) < 1e-6)).toBe(true);
    // Heading north: later = higher up on the map (smaller y).
    expect(t.positionAt(20e6)!.y).toBeLessThan(t.positionAt(0)!.y);
  });
  it('turns accelerometer readings into G', () => {
    const accl = Array.from({ length: 100 }, (_, i) => ({ t: i * 20_000, v: [0, 9.80665 * 2, 0] as [number, number, number] }));
    expect(new TelemetrySeries([], accl).gforceAt(1e6)).toBeCloseTo(2, 5);
  });

  it('leaves out the jumps the rider removed', () => {
    // 50 Hz, 1 G riding with two jumps: 2.0–2.5 s and 6.0–6.5 s, landing at 3 G.
    const accl = Array.from({ length: 500 }, (_, i) => {
      const s = i / 50, inAir = (s >= 2 && s < 2.5) || (s >= 6 && s < 6.5), land = (s >= 2.5 && s < 2.6) || (s >= 6.5 && s < 6.6);
      return { t: s * 1e6, v: [0, 0, (inAir ? 0.05 : land ? 3 : 1) * 9.80665] as [number, number, number] };
    });
    const ts = new TelemetrySeries([], accl);
    expect(ts.jumps()).toHaveLength(2);
    // A time inside the jump removes it, even if its edges move a little.
    expect(ts.jumps({ removed: [2.3e6] }).map((j) => Math.round(j.startUs / 1e6))).toEqual([6]);
    expect(ts.jumps({ removed: [4e6] })).toHaveLength(2);
    expect(ts.jumps({ minMs: 100, removed: [2.3e6, 6.2e6] })).toHaveLength(0);
    // The full list is still there for bringing them back.
    expect(ts.jumps()).toHaveLength(2);
  });
});

it('reads long rides without exceeding the argument limit', () => {
  const count = 200_000;
  const gps = Array.from({ length: count }, (_, i) => ({ t: i * 100000, lat: 45, lon: 1, alt: 10, speed: 2, fix: 3 }));
  const accl = Array.from({ length: count }, (_, i) => ({ t: i * 5000, v: [0, 0, 9.80665] as [number, number, number] }));
  const ride = new TelemetrySeries(gps, accl);
  expect([ride.maxSpeed, ride.maxG, ride.minAltitude, ride.maxAltitude]).toEqual([2, 1, 10, 10]);
});

it('interpolates locally across the international date line in both directions', () => {
  for (const sign of [1, -1]) {
    const fixes = [179.999, -179.999].map((lon, i) => ({ lon: sign * lon, t: i * 1e6, lat: 45, alt: 1, speed: 150, fix: 3 }));
    const ride = new TelemetrySeries(fixes);
    expect(Math.abs(ride.latLonAt(500000)!.lon)).toBeCloseTo(180);
    expect(Math.sign(ride.track[1]!.x - ride.track[0]!.x)).toBe(sign);
  }
});
