// Two fisheye lenses back to back, stitched as the picture is drawn: Insta360, DJI Osmo 360 and
// Ricoh Theta recordings keep each lens's own picture (on their own track, or side by side) and
// say in the file how each lens bends light and which way it faces. The shader (RIG_WGSL) looks
// a direction up in both lenses and blends them across the seam; this file is its CPU reference,
// plus the builders that turn each camera's calibration into lenses.
//
// Lens geometry follows gyroflow's telemetry-parser and video-types (MIT / Apache-2.0). Directions
// on the rig use x right, y down, z forward (the app's own axes have y up).

import { type Mat3, type Vec3, mulMat, mulVec, normalize, rotX, rotY, rotZ, transpose } from './math';

/**
 * How a lens maps a ray to its picture.
 * - 'mei': unified sphere (Insta360). `dist` is k1 k2 k3 p1 p2 (calibration generation 3) or the
 *   13 terms of generation 6 (`radtan` true).
 * - 'kb': Kannala–Brandt (DJI, Theta). `dist` is k1…k5, p1, p2.
 */
export type LensModel = 'mei' | 'kb';

export interface FisheyeLens {
  /** Video stream (track) that holds this lens's picture. */
  stream: number;
  model: LensModel;
  /** Mei: the 13-term distortion (generation 6) instead of 5. */
  radtan?: boolean;
  /** Turns a direction on the rig (x right, y down, z forward) into this lens's camera axes. */
  camFromRig: Mat3;
  /** Mei only. */
  xi?: number;
  /** Focal length and centre as shares of the picture (0–1 across, 0–1 down). */
  fx: number; fy: number; cx: number; cy: number;
  dist: number[];
  /** Widest angle from the lens axis this lens is trusted for (radians). */
  maxTheta: number;
  /** Part of the stream the lens's picture is in (u0, v0, u1, v1; 0–1). Defaults to all of it. */
  rect?: [number, number, number, number];
  /** Faces backwards (for matching the lenses' colour). */
  back: boolean;
}

export interface RigLayoutInfo {
  lenses: FisheyeLens[];
  /** Half-width of the band the lenses are blended across (radians). */
  band: number;
}

const DEG = Math.PI / 180;
/** The app's axes (y up) ↔ the rig's (y down). */
const flip = (d: Vec3): Vec3 => [d[0], -d[1], d[2]];

/** Where a lens sees a direction (in its camera axes): picture point (0–1) and angle off the axis, or null. */
export function lensPoint(l: FisheyeLens, cam: Vec3): { u: number; v: number; theta: number } | null {
  const [X, Y, Z] = normalize(cam);
  const theta = Math.acos(Math.max(-1, Math.min(1, Z)));
  let xd: number, yd: number;
  const d = l.dist;
  const c = (i: number) => d[i] ?? 0;
  if (l.model === 'mei') {
    const den = (l.xi ?? 0) + Z;
    if (den <= 1e-6) return null;
    const mx = X / den, my = Y / den, r2 = mx * mx + my * my;
    if (l.radtan) {
      const R = 1 + r2 * (c(0) + r2 * (c(1) + r2 * (c(2) + r2 * (c(3) + r2 * c(4)))));
      xd = mx * R + (r2 + 2 * mx * mx) * (c(5) + c(7) * r2) + 2 * mx * my * (c(6) + c(8) * r2) + c(9) * r2 + c(11) * r2 * r2;
      yd = my * R + (r2 + 2 * my * my) * (c(6) + c(8) * r2) + 2 * mx * my * (c(5) + c(7) * r2) + c(10) * r2 + c(12) * r2 * r2;
    } else {
      const R = 1 + r2 * (c(0) + r2 * (c(1) + r2 * c(2)));
      xd = mx * R + 2 * c(3) * mx * my + c(4) * (r2 + 2 * mx * mx);
      yd = my * R + c(3) * (r2 + 2 * my * my) + 2 * c(4) * mx * my;
    }
  } else {
    const rho = Math.hypot(X, Y);
    const t2 = theta * theta;
    const td = theta * (1 + t2 * (c(0) + t2 * (c(1) + t2 * (c(2) + t2 * (c(3) + t2 * c(4))))));
    const x = rho > 1e-9 ? (td * X) / rho : 0, y = rho > 1e-9 ? (td * Y) / rho : 0;
    const p1 = c(5), p2 = c(6);
    xd = x + 2 * p1 * x * y + p2 * (td * td + 2 * x * x);
    yd = y + p1 * (td * td + 2 * y * y) + 2 * p2 * x * y;
  }
  return { u: l.cx + l.fx * xd, v: l.cy + l.fy * yd, theta };
}

/** Whether a lens's answer is usable: within its field and inside its part of the picture. */
export function lensSees(l: FisheyeLens, p: { u: number; v: number; theta: number } | null): boolean {
  if (!p || p.theta > l.maxTheta) return false;
  const [u0, v0, u1, v1] = l.rect ?? [0, 0, 1, 1];
  return p.u >= u0 && p.u <= u1 && p.v >= v0 && p.v <= v1;
}

const smoothstep = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * A direction (app axes: x right, y up, z forward) → where each lens sees it and how much of the
 * second lens to use (0–1). Mirrors the shader's sampleRig.
 */
export function rigLookup(rig: RigLayoutInfo, dir: Vec3) {
  const d = flip(normalize(dir));
  const seen = rig.lenses.map((l) => { const p = lensPoint(l, mulVec(l.camFromRig, d)); return { stream: l.stream, p, ok: lensSees(l, p) }; });
  const a = seen[0]!, b = seen[1];
  let w = 0;
  if (b) {
    w = smoothstep(-rig.band, rig.band, (a.p?.theta ?? Math.PI) - (b.p?.theta ?? Math.PI));
    if (!a.ok && b.ok) w = 1;
    if (a.ok && !b.ok) w = 0;
  }
  return { lenses: seen, w };
}

// --- Insta360 ------------------------------------------------------------------------------------

/** Field limit by lens type (half of the lens's field), as Insta360 Studio uses. */
function instaHalfField(type: number): number {
  if ([19, 33, 38, 40, 41, 44, 70, 71, 85, 113, 131, 142, 149, 150, 193].includes(type)) return 100 * DEG;
  if ([140, 141, 156].includes(type)) return 97.5 * DEG;
  return 95 * DEG;
}

/** Insta360's lens orientation: world → camera for lens i of n, from yaw / pitch / roll in degrees. */
function instaVendor(ypr: [number, number, number], i: number, n: number): Mat3 {
  let R = mulMat(mulMat(rotY((ypr[1] + 90) * DEG), rotZ(ypr[0] * DEG)), rotX(ypr[2] * DEG));
  if (i === 0 && n === 2) R = mulMat(R, rotZ(Math.PI));
  return R;
}

export interface InstaOffsetLens {
  xi: number; fx: number; fy: number; cx: number; cy: number;
  ypr: [number, number, number];
  dist: number[];
  width: number; height: number; type: number;
}

/** An Insta360 calibration ("offset") string, generation 3 or 6. */
export function parseInstaOffset(s: string): { version: number; mirror0: boolean; lenses: InstaOffsetLens[] } | null {
  const t = s.trim().split('_').map(Number);
  const flags = t[t.length - 1]!, version = Math.floor(flags / 65536), x = Math.floor(flags / 256) % 256;
  if (version !== 3 && version !== 6) return null;
  const n = t[0]!, per = version === 3 ? 19 : 27, nc = version === 3 ? 5 : 13;
  if (!(n >= 1 && n <= 2) || t.length < 1 + n * per + 1) return null;
  const lenses: InstaOffsetLens[] = [];
  for (let i = 0; i < n; i++) {
    const b = 1 + i * per, f = (k: number) => t[b + k]!;
    lenses.push({ xi: f(0), fx: f(1), fy: f(2), cx: f(3), cy: f(4), ypr: [f(5), f(6), f(7)], dist: Array.from({ length: nc }, (_, k) => f(11 + k)), width: f(11 + nc), height: f(12 + nc), type: f(13 + nc) });
  }
  if (lenses.some((l) => ![l.xi, l.fx, l.fy, l.cx, l.cy, ...l.ypr, ...l.dist, l.width, l.height].every(Number.isFinite) || l.fx <= 0 || l.width <= 0)) return null;
  return { version, mirror0: x === 5, lenses };
}

export interface InstaRigInput {
  offset: string;
  /** The sensor window the calibration describes and the part recorded (window_crop_info). */
  window?: { srcW: number; srcH: number; dstW: number; dstH: number; offX: number; offY: number };
  /** Size of one lens's picture as stored. */
  pictureW: number;
  pictureH: number;
  /** Second lens on the first track. */
  reversed?: boolean;
}

/** The lenses of an Insta360 recording, from its calibration; null when it can't be read. */
export function instaRig(input: InstaRigInput): RigLayoutInfo | null {
  const cal = parseInstaOffset(input.offset);
  if (!cal || cal.lenses.length !== 2) return null;
  const n = cal.lenses.length;
  const frameW = cal.lenses[0]!.width / n, frameH = cal.lenses[0]!.height;
  const base = instaVendor([0, 0, 90], 0, n);
  const win = input.window;
  const windowed = !!win && win.srcW > 0 && win.dstW > 0 && frameW * win.srcH === frameH * win.srcW;
  const lenses = cal.lenses.map((l, i): FisheyeLens => {
    // Each lens's own frame (lens 1 is stated a frame to the right), then the recorded window.
    let cx = l.cx - frameW * i, cy = l.cy, fx = l.fx, fy = l.fy, calibW = frameW;
    if (windowed) {
      const k = win.srcW / frameW;
      cx = k * (cx + 0.5) - 0.5 - (win.srcW - win.dstW) / 2 - win.offX;
      cy = k * (cy + 0.5) - 0.5 - (win.srcH - win.dstH) / 2 - win.offY;
      fx *= k; fy *= k; calibW = win.dstW;
    }
    // Calibration pixel x lands at x / (width − 1) of the picture.
    const s = input.pictureW / (calibW - 1);
    const rigFromCam = mulMat(base, transpose(instaVendor(l.ypr, i, n)));
    const camFromRig = transpose(rigFromCam);
    return {
      stream: input.reversed ? n - 1 - i : i,
      model: 'mei',
      radtan: cal.version === 6,
      camFromRig,
      xi: l.xi,
      fx: ((i === 0 && cal.mirror0 ? -fx : fx) * s) / input.pictureW,
      fy: (fy * s) / input.pictureH,
      cx: (cx * s) / input.pictureW,
      cy: (cy * s) / input.pictureH,
      dist: l.dist,
      maxTheta: instaHalfField(l.type),
      back: rigFromCam[8] < 0,
    };
  });
  return { lenses, band: 2.5 * DEG };
}

// --- DJI -----------------------------------------------------------------------------------------

export interface DjiLensInput {
  fx: number; fy: number; cx: number; cy: number;
  k: number[]; p: [number, number];
  width: number; height: number;
  yaw: number; pitch: number; roll: number;
}

function djiLens(l: DjiLensInput, stream: number): FisheyeLens {
  const camFromRig = mulMat(mulMat(rotY(l.yaw * DEG), rotZ(l.roll * DEG)), rotX((l.pitch - 90) * DEG));
  return {
    stream,
    model: 'kb',
    camFromRig,
    fx: l.fx / l.width, fy: l.fy / l.height, cx: l.cx / l.width, cy: l.cy / l.height,
    dist: [0, 1, 2, 3, 4].map((k) => l.k[k] ?? 0).concat(l.p),
    maxTheta: 98 * DEG,
    back: camFromRig[8] < 0,
  };
}

/** The lenses of a DJI 360 recording: the forward ("master") lens on `masterTrack`, the other on the other track. */
export function djiRig(master: DjiLensInput, slave: DjiLensInput, masterTrack: number): RigLayoutInfo {
  return { lenses: [djiLens(slave, 1 - masterTrack), djiLens(master, masterTrack)], band: 2.5 * DEG };
}

// --- Ricoh Theta S -------------------------------------------------------------------------------

/**
 * Ricoh Theta S: both lenses side by side in one 16:9 picture (1920 × 1080: two circles in the top
 * 1920 × 960), with no calibration in the file. Fitted once, by matching each lens against
 * Ricoh's own stitch of a sample recording; the rig is turned so the first lens looks straight
 * ahead with the horizon level. Pixels of a 1920 × 1080 picture.
 */
export const THETA_S_LENSES: { cx: number; cy: number; f: number; k: [number, number]; camFromRig: Mat3 }[] = [
  { cx: 481.33, cy: 479.66, f: 285.89, k: [0.0001, -0.009], camFromRig: [-0.0763, 0.9971, 0, -0.9971, -0.0763, 0, 0, 0, 1] },
  { cx: 1438.65, cy: 478.88, f: 286.82, k: [0.0027, -0.0101], camFromRig: [0.0783, -0.9969, -0.0016, -0.9969, -0.0783, 0.0028, -0.0029, 0.0014, -1] },
];

/** A Theta S rig for a picture of the given size (both lenses in stream 0). */
export function thetaRig(): RigLayoutInfo {
  // (As shares of the picture, so smaller copies work the same.)
  const lenses = THETA_S_LENSES.map((l, i): FisheyeLens => ({
    stream: 0,
    model: 'kb',
    camFromRig: orthonormalize(l.camFromRig),
    fx: l.f / 1920, fy: l.f / 1080, cx: l.cx / 1920, cy: l.cy / 1080,
    dist: [l.k[0], l.k[1], 0, 0, 0, 0, 0],
    maxTheta: 97 * DEG,
    rect: i === 0 ? [0, 0, 0.5, 960 / 1080] : [0.5, 0, 1, 960 / 1080],
    back: i === 1,
  }));
  return { lenses, band: 2.5 * DEG };
}

/** The nearest rotation (rows made unit length and square to each other). */
function orthonormalize(m: Mat3): Mat3 {
  const a = normalize([m[0], m[1], m[2]]);
  let b: Vec3 = [m[3], m[4], m[5]];
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  b = normalize([b[0] - d * a[0], b[1] - d * a[1], b[2] - d * a[2]]);
  const c: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  return [...a, ...b, ...c] as Mat3;
}

/** The shader's uniforms for a rig: 48 numbers a lens (three of its tile slots), two lenses. */
export function rigUniforms(rig: RigLayoutInfo): Float32Array {
  const out = new Float32Array(96);
  rig.lenses.slice(0, 2).forEach((l, i) => {
    const m = l.camFromRig, d = (k: number) => l.dist[k] ?? 0;
    const kind = l.model === 'kb' ? 2 : l.radtan ? 1 : 0;
    const [u0, v0, u1, v1] = l.rect ?? [0, 0, 1, 1];
    out.set([
      m[0], m[1], m[2], l.stream,
      m[3], m[4], m[5], kind,
      m[6], m[7], m[8], l.xi ?? 0,
      l.fx, l.fy, l.cx, l.cy,
      d(0), d(1), d(2), d(3),
      d(4), d(5), d(6), d(7),
      d(8), d(9), d(10), d(11),
      d(12), l.maxTheta, l.back ? 1 : 0, rig.band,
      u0, v0, u1, v1,
    ], i * 48);
  });
  return out;
}

/**
 * The shader's side (see rigLookup): lens i is in tiles[3i] and tiles[3i + 1], with the part of
 * the picture it is in at tiles[3i + 2].center.
 */
export const RIG_WGSL = /* wgsl */ `
// Where lens i sees a direction on the rig: picture point (xy), angle off its axis (z), usable (w).
fn rigLens(i : u32, d : vec3f) -> vec4f {
  let a = u.tiles[i * 3u];
  let b = u.tiles[i * 3u + 1u];
  let r = u.tiles[i * 3u + 2u].center;
  let p = normalize(vec3f(dot(a.center.xyz, d), dot(a.right.xyz, d), dot(a.down.xyz, d)));
  let theta = acos(clamp(p.z, -1.0, 1.0));
  let kind = a.right.w;
  var xd = 0.0;
  var yd = 0.0;
  var ok = true;
  if (kind < 1.5) {
    let den = a.down.w + p.z;
    ok = den > 1e-6;
    let m = p.xy / max(den, 1e-6);
    let r2 = dot(m, m);
    if (kind < 0.5) {
      let c = b.center;
      let R = 1.0 + r2 * (c.x + r2 * (c.y + r2 * c.z));
      xd = m.x * R + 2.0 * c.w * m.x * m.y + b.right.x * (r2 + 2.0 * m.x * m.x);
      yd = m.y * R + c.w * (r2 + 2.0 * m.y * m.y) + 2.0 * b.right.x * m.x * m.y;
    } else {
      let c = b.center;
      let e = b.right;
      let g = b.down;
      let R = 1.0 + r2 * (c.x + r2 * (c.y + r2 * (c.z + r2 * (c.w + r2 * e.x))));
      xd = m.x * R + (r2 + 2.0 * m.x * m.x) * (e.y + e.w * r2) + 2.0 * m.x * m.y * (e.z + g.x * r2) + g.y * r2 + g.w * r2 * r2;
      yd = m.y * R + (r2 + 2.0 * m.y * m.y) * (e.z + g.x * r2) + 2.0 * m.x * m.y * (e.y + e.w * r2) + g.z * r2 + b.rect.x * r2 * r2;
    }
  } else {
    let c = b.center;
    let e = b.right;
    let rho = length(p.xy);
    let t2 = theta * theta;
    let td = theta * (1.0 + t2 * (c.x + t2 * (c.y + t2 * (c.z + t2 * (c.w + t2 * e.x)))));
    let q = select(vec2f(0.0), p.xy * (td / max(rho, 1e-9)), rho > 1e-9);
    xd = q.x + 2.0 * e.y * q.x * q.y + e.z * (td * td + 2.0 * q.x * q.x);
    yd = q.y + e.y * (td * td + 2.0 * q.y * q.y) + 2.0 * e.z * q.x * q.y;
  }
  let uv = a.rect.zw + a.rect.xy * vec2f(xd, yd);
  ok = ok && theta <= b.rect.y && all(uv >= r.xy) && all(uv <= r.zw);
  return vec4f(uv, theta, select(0.0, 1.0, ok));
}

// The sphere through two fisheye lenses, blended across the seam (a = the back lens's share).
fn sampleRig(dirIn : vec3f) -> vec4f {
  let d = normalize(dirIn) * vec3f(1.0, -1.0, 1.0);
  let p0 = rigLens(0u, d);
  let p1 = rigLens(1u, d);
  let band = u.tiles[1].rect.w;
  var w = smoothstep(-band, band, p0.z - p1.z);
  w = select(w, 1.0, p0.w < 0.5 && p1.w > 0.5);
  w = select(w, 0.0, p0.w > 0.5 && p1.w < 0.5);
  let b0 = u.tiles[1].rect.z > 0.5;
  let b1 = u.tiles[4].rect.z > 0.5;
  // Clamp half a pixel inside the lens's part of the picture, so filtering stays in it.
  let h = vec2f(0.5) / u.stream.xy;
  let r0 = u.tiles[2].center;
  let r1 = u.tiles[5].center;
  let c0 = fromLens(u.tiles[0].center.w, clamp(p0.xy, r0.xy + h, r0.zw - h), b0, vec3f(1.0));
  let c1 = fromLens(u.tiles[3].center.w, clamp(p1.xy, r1.xy + h, r1.zw - h), b1, vec3f(1.0));
  let back = select(0.0, 1.0, b0) * (1.0 - w) + select(0.0, 1.0, b1) * w;
  // Neither lens sees it (outside both circles): black.
  let seen = select(0.0, 1.0, p0.w > 0.5 || p1.w > 0.5);
  return vec4f(mix(c0, c1, w) * seen, back);
}
`;
