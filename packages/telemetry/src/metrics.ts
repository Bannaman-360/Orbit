// Readouts for telemetry overlays: speed, altitude, distance travelled, G-force and the
// GPS track for a map. Built once per file from GPS and accelerometer samples.

export interface GpsSample {
  /** µs, media time */
  t: number;
  lat: number;
  lon: number;
  /** metres */
  alt: number;
  /** ground speed, m/s */
  speed: number;
  /** 0 = no fix, 2 = 2D, 3 = 3D */
  fix: number;
  /** Dilution of precision as the camera reports it: under 5 is good, 99.99 means no signal. */
  dop?: number;
}

interface TimedV { t: number; v: [number, number, number] }

import { findJumpsAdaptive, jumpDistance, type AirtimeSettings, type Jump } from './airtime';
import { leanFromGps, tiltFromGravity } from './lean';

const G = 9.80665;
const EARTH_R = 6_371_000;

function haversine(a: GpsSample, b: GpsSample): number {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Linear interpolation of a sampled series at t (clamped at the ends). */
function interp(ts: Float64Array, vs: Float32Array | Float64Array, t: number): number {
  const n = ts.length;
  if (!n) return NaN;
  if (t <= ts[0]!) return vs[0]!;
  if (t >= ts[n - 1]!) return vs[n - 1]!;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (ts[m]! <= t) lo = m; else hi = m;
  }
  const f = (t - ts[lo]!) / (ts[hi]! - ts[lo]! || 1);
  return vs[lo]! + (vs[hi]! - vs[lo]!) * f;
}

/** Centred moving average over ±radius samples. */
function smooth(v: Float64Array, radius: number): Float64Array<ArrayBuffer> {
  const out = new Float64Array(v.length);
  for (let i = 0; i < v.length; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(v.length - 1, i + radius); j++) { s += v[j]!; n++; }
    out[i] = s / n;
  }
  return out;
}

/** Without a fix, readings this precise are still a usable track (GS010144, a MAX 2 never flagged
 *  a fix but read 5.7–7 while the rider went down a hill at 50 km/h); 99.99 is no signal at all. */
const NO_FIX_MAX_DOP = 20;

/**
 * The GPS readings to use. Ones the camera marked as a fix, when there are any. A camera can also
 * record a whole ride without ever marking one (GS010144: real positions and speeds, every sample
 * fix 0); then the readings with a usable precision are taken, without the position glitches a
 * weak signal brings (`dropPositionGlitches`).
 */
export function usableGps(gps: GpsSample[]): { samples: GpsSample[]; weak: boolean } {
  const located = gps.filter((s) => !(s.lat === 0 && s.lon === 0) && Number.isFinite(s.lat) && Number.isFinite(s.lon));
  const fixes = located.filter((s) => s.fix >= 2);
  if (fixes.length >= 2) return { samples: fixes, weak: false };
  const fair = located.filter((s) => s.dop !== undefined && s.dop < NO_FIX_MAX_DOP);
  return fair.length >= 2 ? { samples: dropPositionGlitches(fair), weak: true } : { samples: fixes, weak: false };
}

/** A position may run this much faster than the speed reported beside it (m/s, and ×), plus a few
 *  metres of wander, before it counts as a glitch. */
const GLITCH_SLACK_MS = 5;
const GLITCH_FACTOR = 1.5;
const GLITCH_SLACK_M = 3;
/** After this long (s) of positions all far from the last good one, the camera has really moved
 *  there (a weak signal found a better one): carry on from the new place. */
const GLITCH_SETTLE_S = 2;

/**
 * Leaves out readings whose position jumps further than the speed reported with them allows. The
 * speed is measured by Doppler and stays right on a weak signal; the position wanders (GS010144:
 * 20 m in 0.1 s at 1.7 km/h, then 60 m in a second while standing).
 */
export function dropPositionGlitches(gps: GpsSample[]): GpsSample[] {
  if (gps.length < 2) return gps;
  const out: GpsSample[] = [gps[0]!];
  let firstBad = -1;
  for (let i = 1; i < gps.length; i++) {
    const s = gps[i]!, last = out[out.length - 1]!;
    const dt = Math.max(0, (s.t - last.t) / 1e6);
    const allowed = (Math.max(s.speed, last.speed) * GLITCH_FACTOR + GLITCH_SLACK_MS) * dt + GLITCH_SLACK_M;
    if (haversine(last, s) <= allowed) { out.push(s); firstBad = -1; continue; }
    if (firstBad < 0) firstBad = s.t;
    if ((s.t - firstBad) / 1e6 >= GLITCH_SETTLE_S) { out.push(s); firstBad = -1; }
  }
  return out;
}

export class TelemetrySeries {
  readonly hasGps: boolean;
  /** The camera never marked a GPS fix; the readings used are weaker (positions wander more). */
  readonly weakGps: boolean;
  readonly hasAccel: boolean;
  /** Fastest smoothed speed in the file, m/s (for dial scales). */
  readonly maxSpeed: number;
  readonly minAltitude: number;
  readonly maxAltitude: number;
  readonly maxG: number;
  /** Bike lean from the GPS track is available. */
  readonly hasLean: boolean;
  /** Camera tilt from the gravity stream is available. */
  readonly hasTilt: boolean;
  /** Biggest lean to the left / right in the file, degrees (positive). */
  readonly maxLeanLeft: number;
  readonly maxLeanRight: number;
  /** Biggest camera tilt to the left / right in the file, degrees (positive). */
  readonly maxTiltLeft: number;
  readonly maxTiltRight: number;
  /** GPS track projected flat: x right (east), y down (south), fitted to 0–1 keeping the aspect. */
  readonly track: { x: number; y: number }[] = [];
  /** The same samples as `track`, in degrees, for drawing them on a real map. */
  readonly geo: { lat: number; lon: number }[] = [];

  private gT: Float64Array<ArrayBuffer> = new Float64Array(0);
  private speedV: Float64Array<ArrayBuffer> = new Float64Array(0);
  private altV: Float64Array<ArrayBuffer> = new Float64Array(0);
  private distV: Float64Array<ArrayBuffer> = new Float64Array(0);
  private xV: Float64Array<ArrayBuffer> = new Float64Array(0);
  private yV: Float64Array<ArrayBuffer> = new Float64Array(0);
  private latV: Float64Array<ArrayBuffer> = new Float64Array(0);
  private lonV: Float64Array<ArrayBuffer> = new Float64Array(0);
  private aT: Float64Array<ArrayBuffer> = new Float64Array(0);
  private gV: Float64Array<ArrayBuffer> = new Float64Array(0);
  /** G without the readout smoothing (for airtime). */
  private rawG: Float64Array<ArrayBuffer> = new Float64Array(0);
  private leanT: Float64Array = new Float64Array(0);
  private leanV: Float32Array = new Float32Array(0);
  private tiltT: Float64Array = new Float64Array(0);
  private tiltV: Float32Array = new Float32Array(0);
  private jumpCache = new Map<string, Jump[]>();

  constructor(gps: GpsSample[] = [], accl: TimedV[] = [], grav: TimedV[] = []) {
    // Real fixes (GoPro writes 0,0 while searching for satellites), or a weak but usable track.
    const { samples: fixes, weak } = usableGps(gps);
    this.hasGps = fixes.length >= 2;
    this.weakGps = this.hasGps && weak;
    if (this.hasGps) {
      const n = fixes.length;
      this.gT = Float64Array.from(fixes, (s) => s.t);
      const rate = (n - 1) / ((fixes[n - 1]!.t - fixes[0]!.t) / 1e6 || 1); // samples per second
      const r1 = Math.max(1, Math.round(rate * 0.5));
      this.speedV = smooth(Float64Array.from(fixes, (s) => s.speed), r1);
      this.altV = smooth(Float64Array.from(fixes, (s) => s.alt), Math.max(1, Math.round(rate * 1.5)));
      this.minAltitude = this.altV.reduce((a, b) => Math.min(a, b), Infinity);
      this.maxAltitude = this.altV.reduce((a, b) => Math.max(a, b), -Infinity);
      // Distance: sum of steps, ignoring GPS wander while standing still.
      this.distV = new Float64Array(n);
      for (let i = 1; i < n; i++) {
        const step = haversine(fixes[i - 1]!, fixes[i]!);
        this.distV[i] = this.distV[i - 1]! + (this.speedV[i]! > 0.5 ? step : 0);
      }
      // Map projection (equirectangular around the middle), fitted into a unit square.
      this.latV = Float64Array.from(fixes, (s) => s.lat);
      this.lonV = Float64Array.from(fixes, (s) => s.lon);
      const lat0 = (fixes.reduce((a, s) => a + s.lat, 0) / n) * (Math.PI / 180);
      // Keep successive fixes on the same local map across the date line.
      for (let i = 1; i < n; i++) {
        const delta = fixes[i]!.lon - fixes[i - 1]!.lon;
        this.lonV[i] = this.lonV[i - 1]! + (delta > 180 ? delta - 360 : delta < -180 ? delta + 360 : delta);
      }
      const px = Array.from(this.lonV, lon => lon * Math.cos(lat0));
      const py = fixes.map((s) => -s.lat);
      const x0 = px.reduce((a, b) => Math.min(a, b), Infinity), x1 = px.reduce((a, b) => Math.max(a, b), -Infinity), y0 = py.reduce((a, b) => Math.min(a, b), Infinity), y1 = py.reduce((a, b) => Math.max(a, b), -Infinity);
      const span = Math.max(x1 - x0, y1 - y0) || 1e-9;
      const ox = (1 - (x1 - x0) / span) / 2, oy = (1 - (y1 - y0) / span) / 2;
      this.xV = Float64Array.from(px, (x) => ox + (x - x0) / span);
      this.yV = Float64Array.from(py, (y) => oy + (y - y0) / span);
      const step = Math.max(1, Math.floor(n / 600));
      for (let i = 0; i < n; i += step) {
        this.track.push({ x: this.xV[i]!, y: this.yV[i]! });
        this.geo.push({ lat: this.latV[i]!, lon: this.lonV[i]! });
      }
      this.maxSpeed = this.speedV.reduce((a, b) => Math.max(a, b), -Infinity);
    } else {
      this.minAltitude = NaN;
      this.maxAltitude = NaN;
      this.maxSpeed = 0;
    }

    const lean = this.hasGps ? leanFromGps(fixes, this.speedV) : null;
    this.hasLean = !!lean?.has;
    this.leanT = lean?.t ?? new Float64Array(0);
    this.leanV = lean?.deg ?? new Float32Array(0);
    this.maxLeanLeft = lean?.maxLeft ?? 0;
    this.maxLeanRight = lean?.maxRight ?? 0;

    const tilt = tiltFromGravity(grav);
    this.hasTilt = tilt.has;
    this.tiltT = tilt.t;
    this.tiltV = tilt.deg;
    this.maxTiltLeft = tilt.maxLeft;
    this.maxTiltRight = tilt.maxRight;

    this.hasAccel = accl.length >= 2;
    if (this.hasAccel) {
      this.aT = Float64Array.from(accl, (s) => s.t);
      const rate = (accl.length - 1) / ((accl[accl.length - 1]!.t - accl[0]!.t) / 1e6 || 1);
      // Total acceleration in G (1 G at rest), lightly smoothed so the number is readable.
      this.rawG = Float64Array.from(accl, (s) => Math.hypot(...s.v) / G);
      this.gV = smooth(this.rawG, Math.max(1, Math.round(rate * 0.1)));
      this.maxG = this.gV.reduce((a, b) => Math.max(a, b), -Infinity);
    } else {
      this.maxG = 0;
    }
  }

  /** Media time range covered by GPS / accelerometer data (µs), or null. */
  get gpsRange(): [number, number] | null {
    return this.hasGps ? [this.gT[0]!, this.gT[this.gT.length - 1]!] : null;
  }
  get accelRange(): [number, number] | null {
    return this.hasAccel ? [this.aT[0]!, this.aT[this.aT.length - 1]!] : null;
  }
  get totalDistance() { return this.hasGps ? this.distV[this.distV.length - 1]! : NaN; }

  /** m/s */
  speedAt(t: number) { return this.hasGps ? interp(this.gT, this.speedV, t) : NaN; }
  /** metres */
  altitudeAt(t: number) { return this.hasGps ? interp(this.gT, this.altV, t) : NaN; }
  /** metres travelled since the start of the file */
  distanceAt(t: number) { return this.hasGps ? interp(this.gT, this.distV, t) : NaN; }
  /** G */
  gforceAt(t: number) { return this.hasAccel ? interp(this.aT, this.gV, t) : NaN; }
  /** Signed lean, degrees: positive right, negative left. NaN without a usable GPS track. */
  leanAt(t: number) { return this.hasLean ? interp(this.leanT, this.leanV, t) : NaN; }
  /** Signed camera tilt, degrees: positive right, negative left. NaN without gravity data. */
  tiltAt(t: number) { return this.hasTilt ? interp(this.tiltT, this.tiltV, t) : NaN; }
  /** Jumps in this file (worked out once per setting), without the ones the rider removed: those
   *  are media times (µs), and a jump goes when one falls within it. */
  jumps(s: Partial<AirtimeSettings> & { removed?: readonly number[] } = {}): Jump[] {
    if (!this.hasAccel) return [];
    const { removed, ...set } = s;
    const all = this.foundJumps(set);
    return removed?.length ? all.filter((j) => !removed.some((t) => t >= j.startUs && t <= j.endUs)) : all;
  }
  private foundJumps(s: Partial<AirtimeSettings>): Jump[] {
    const key = `${s.below ?? ''}|${s.minMs ?? ''}|${s.shape ?? ''}|${s.joinMs ?? ''}|${s.medianSamples ?? ''}|${s.hysteresis ?? ''}|${s.minLandingG ?? ''}`;
    let j = this.jumpCache.get(key);
    if (!j) {
      // GPS speed tells riding from standing still, so rough ground is judged per stretch of riding.
      j = findJumpsAdaptive(this.aT, this.rawG, this.hasGps ? { t: this.gT, speed: this.speedV } : undefined, s);
      if (this.hasGps) { const [g0, g1] = this.gpsRange!; j = j.map((x) => (x.startUs >= g0 && x.endUs <= g1 ? jumpDistance(x, (t) => this.speedAt(t)) : x)); }
      this.jumpCache.set(key, j);
    }
    return j;
  }
  /** Where the camera was (degrees), or null without GPS. */
  latLonAt(t: number): { lat: number; lon: number } | null {
    return this.hasGps ? { lat: interp(this.gT, this.latV, t), lon: ((interp(this.gT, this.lonV, t) + 180) % 360 + 360) % 360 - 180 } : null;
  }
  /** Position on the fitted map (0–1). */
  positionAt(t: number): { x: number; y: number } | null {
    return this.hasGps ? { x: interp(this.gT, this.xV, t), y: interp(this.gT, this.yV, t) } : null;
  }
  /** Index into `track` reached at time t (for drawing the travelled part). */
  trackIndexAt(t: number): number {
    if (!this.hasGps) return 0;
    const n = this.gT.length;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (this.gT[m]! <= t) lo = m; else hi = m;
    }
    const step = Math.max(1, Math.floor(n / 600));
    return Math.min(this.track.length - 1, Math.floor(lo / step));
  }
}
