import { describe, expect, it } from 'vitest';
import { leanFromGps, tiltFromGravity } from './lean';
import type { GpsSample } from './metrics';

const DEG = 180 / Math.PI;
const R = 60; // m
const V = 15; // m/s
const LAT0 = 46.2, LON0 = 7.3;

/** A GPS track around a circle, clockwise (right) or anticlockwise (left). */
function circle(right: boolean, seconds = 12, hz = 10): GpsSample[] {
  const out: GpsSample[] = [];
  const omega = V / R;
  for (let i = 0; i <= seconds * hz; i++) {
    const t = Math.round((i / hz) * 1e6);
    const a = (right ? 1 : -1) * omega * (t / 1e6);
    const north = R * Math.cos(a), east = R * Math.sin(a);
    out.push({
      t, fix: 3,
      lat: LAT0 + north / 111_320,
      lon: LON0 + east / (111_320 * Math.cos(LAT0 / DEG)),
      alt: 500,
      speed: V,
    });
  }
  return out;
}

function straight(seconds = 6, hz = 10): GpsSample[] {
  return Array.from({ length: seconds * hz + 1 }, (_, i) => ({
    t: Math.round((i / hz) * 1e6), fix: 3,
    lat: LAT0 + (V * i) / hz / 111_320,
    lon: LON0,
    alt: 500,
    speed: V,
  }));
}

describe('lean from the GPS track', () => {
  it('a right-hand circle leans right by atan(v² / (r·g))', () => {
    const s = leanFromGps(circle(true));
    const want = Math.atan((V * V) / (R * 9.80665)) * DEG;
    expect(s.has).toBe(true);
    expect(s.deg[s.deg.length >> 1]!).toBeGreaterThan(want - 2);
    expect(s.deg[s.deg.length >> 1]!).toBeLessThan(want + 2);
    expect(s.maxRight).toBeGreaterThan(want - 2);
    expect(s.maxLeft).toBeLessThan(1);
  });

  it('a left-hand circle leans left', () => {
    const s = leanFromGps(circle(false));
    const want = -Math.atan((V * V) / (R * 9.80665)) * DEG;
    expect(s.deg[s.deg.length >> 1]!).toBeLessThan(want + 2);
    expect(s.deg[s.deg.length >> 1]!).toBeGreaterThan(want - 2);
    expect(s.maxLeft).toBeGreaterThan(-want - 2);
    expect(s.maxRight).toBeLessThan(1);
  });

  it('a straight road is upright', () => {
    const s = leanFromGps(straight());
    expect(s.has).toBe(true);
    for (const a of s.deg) expect(Math.abs(a)).toBeLessThan(0.5);
  });

  it('standing still is upright, not a GPS glitch', () => {
    const s = leanFromGps(straight().map((p) => ({ ...p, speed: 0 })));
    expect(s.has).toBe(true);
    for (const a of s.deg) expect(a).toBe(0);
  });

  it('needs a few fixes to say anything', () => {
    expect(leanFromGps([]).has).toBe(false);
    expect(leanFromGps(straight().slice(0, 2)).has).toBe(false);
  });
});

describe('camera tilt from gravity', () => {
  const at = (deg: number): { t: number; v: [number, number, number] } => {
    const r = deg / DEG;
    return { t: 1e6, v: [Math.sin(r), Math.cos(r), 0] };
  };

  it('reads a roll to the right as positive and to the left as negative', () => {
    const s = tiltFromGravity([at(0), at(20), at(20), at(20), at(-30), at(-30), at(-30)]);
    expect(s.has).toBe(true);
    expect(s.maxRight).toBeGreaterThan(18);
    expect(s.maxRight).toBeLessThan(22);
    expect(s.maxLeft).toBeGreaterThan(28);
    expect(s.maxLeft).toBeLessThan(32);
  });

  it('a level camera is level', () => {
    const s = tiltFromGravity([at(0), at(0), at(0)]);
    expect(s.has).toBe(true);
    for (const a of s.deg) expect(a).toBe(0);
  });

  it('an upside-down camera reads as edge-on, not 180°', () => {
    const s = tiltFromGravity([at(0), at(170), at(170), at(170)]);
    expect(s.maxRight).toBe(90);
    expect(s.maxLeft).toBe(0);
  });

  it('needs at least two gravity readings', () => {
    expect(tiltFromGravity([]).has).toBe(false);
    expect(tiltFromGravity([at(10)]).has).toBe(false);
  });
});
