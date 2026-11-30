// Recordings from other cameras: Insta360 X5 and X3, DJI Osmo 360 and 360 II, DJI Osmo Action 5
// Pro, the original GoPro MAX, Garmin VIRB 360 and Ricoh Theta S. Each file is looked for under
// fixtures/other-cameras (see SOURCES.md there) and skipped when it isn't there.
//
// For each: it opens as the right kind of video, the stitching shader draws what its CPU reference
// (rig.ts) says, the lenses line up along the seam (better than a 5° wrong calibration would),
// its motion data says down is down, it decodes in real time, and a sheet of views is saved
// (selftest-out/cameras.png) to look at.

import { addClip, DEFAULT_LOOK, emptyTimeline, newClip, type Look } from '@ace/project';
import { TrackDecoder } from '@ace/engine';
import { cameraRay, effectiveLens, IDENTITY, layoutForSize, mulMat, mulVec, ReframeRenderer, rigLookup, rotY, rotZ, sampleMatrix, type Mat3, type RigLayoutInfo, type Vec3 } from '@ace/media360';
import { DEFAULT_AXIS_MAP } from '@ace/telemetry';
import { ace } from './api';
import { framesAt } from './calib';
import { presentLook, pushClipFrame } from './frameRender';
import { getMedia, type Media } from './media';
import type { EditorApi } from './selftest';
import { sleep } from './sleep';

const S = 1_000_000;
const look = (o: Partial<Look>): Look => ({ ...DEFAULT_LOOK, ...o });

type Kind = 'rig' | 'tiles' | 'equirect' | 'regular';
const CAMERAS: { name: string; file: string; kind: Kind; tracks: number; motion?: boolean; gps?: boolean; accel?: boolean; at?: number; seam?: false; seamWhy?: string }[] = [
  { name: 'Insta360 X5', file: 'VID_20250416_143628_00_005.insv', kind: 'rig', tracks: 2, motion: true },
  { name: 'Insta360 X3', file: 'VID_20231218_150323_00_022.insv', kind: 'rig', tracks: 2, motion: true, at: 15, seam: false, seamWhy: 'filmed beside other cameras on stands, so the seam is all parallax' },
  { name: 'Insta360 X3 (second file)', file: 'VID_20231218_150323_10_022.insv', kind: 'rig', tracks: 2, motion: true, at: 15, seam: false, seamWhy: 'filmed beside other cameras on stands, so the seam is all parallax' },
  { name: 'DJI Osmo 360', file: 'CAM_20250715191201_0003_D.OSV', kind: 'rig', tracks: 2, motion: true },
  { name: 'DJI Osmo 360 II', file: 'CAM_20260822131942_0016_D_1.osv', kind: 'rig', tracks: 2, motion: true, gps: true },
  { name: 'DJI Osmo Action 5 Pro', file: 'DJI_20241215105216_0003_D.MP4', kind: 'regular', tracks: 1, accel: true },
  { name: 'GoPro MAX', file: 'GS010513.360', kind: 'tiles', tracks: 2, motion: true, gps: true, at: 60 },
  { name: 'Garmin VIRB 360', file: 'V1160176.GLV', kind: 'equirect', tracks: 1 },
  { name: 'Ricoh Theta S', file: 'R0012328.MP4', kind: 'rig', tracks: 1, at: 65 },
];

const kindOf = (m: Media): Kind => (m.layout?.rig ? 'rig' : m.layout?.equirect ? 'equirect' : m.layout ? 'tiles' : 'regular');

/** A decoded picture made small enough to compare on the CPU, and the same as a frame for the GPU. */
async function small(f: VideoFrame, maxW = 1024) {
  const k = Math.min(1, maxW / f.displayWidth), w = Math.round(f.displayWidth * k), h = Math.round(f.displayHeight * k);
  const c = new OffscreenCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(f, 0, 0, w, h);
  return { w, h, data: x.getImageData(0, 0, w, h).data, frame: new VideoFrame(c, { timestamp: 0 }) };
}
type Pic = Awaited<ReturnType<typeof small>>;

/** Bilinear sample (u, v in 0–1), as the GPU does. */
function at(p: Pic, u: number, v: number): [number, number, number] {
  const x = Math.max(0, Math.min(p.w - 1, u * p.w - 0.5)), y = Math.max(0, Math.min(p.h - 1, v * p.h - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(p.w - 1, x0 + 1), y1 = Math.min(p.h - 1, y0 + 1), fx = x - x0, fy = y - y0;
  const g = (xx: number, yy: number, k: number) => p.data[(yy * p.w + xx) * 4 + k]!;
  return [0, 1, 2].map((k) => g(x0, y0, k) * (1 - fx) * (1 - fy) + g(x1, y0, k) * fx * (1 - fy) + g(x0, y1, k) * (1 - fx) * fy + g(x1, y1, k) * fx * fy) as [number, number, number];
}

/** The rig's colour for a direction, worked out on the CPU (rig.ts). */
function cpuColour(rig: RigLayoutInfo, pics: Pic[], d: Vec3): [number, number, number] | null {
  const L = rigLookup(rig, d);
  if (!L.lenses.some((l) => l.ok)) return null;
  const c = L.lenses.map((l) => {
    const [u0, v0, u1, v1] = rig.lenses[L.lenses.indexOf(l)]!.rect ?? [0, 0, 1, 1];
    const p = pics[l.stream]!, hu = 0.5 / p.w, hv = 0.5 / p.h;
    return l.p ? at(p, Math.max(u0 + hu, Math.min(u1 - hu, l.p.u)), Math.max(v0 + hv, Math.min(v1 - hv, l.p.v))) : [0, 0, 0];
  });
  const b = c[1] ?? c[0]!;
  return [0, 1, 2].map((k) => c[0]![k]! * (1 - L.w) + b[k]! * L.w) as [number, number, number];
}

/**
 * How well the two lenses' fine detail lines up where both see the world, near the horizon (where
 * the scenery is usually far off, so there is little parallax): the correlation of their grey
 * pictures with the coarse shading taken out, from −1 to 1.
 */
function seamMatch(rig: RigLayoutInfo, pics: Pic[]): number {
  const W = 720, H = 360, R = 4, n = W * H, a = new Float32Array(n), b = new Float32Array(n), seen = new Uint8Array(n);
  const near = (10 * Math.PI) / 180, band = (30 * Math.PI) / 180;
  const grey = (l: ReturnType<typeof rigLookup>['lenses'][number]) => { const c = at(pics[l.stream]!, l.p!.u, l.p!.v); return 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]; };
  for (let j = 0; j < H; j++) {
    const lat = (0.5 - (j + 0.5) / H) * Math.PI;
    if (Math.abs(lat) > band) continue;
    for (let i = 0; i < W; i++) {
      const lon = ((i + 0.5) / W - 0.5) * 2 * Math.PI;
      const [p, q] = rigLookup(rig, [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)]).lenses;
      if (!p?.ok || !q?.ok || !p.p || !q.p || Math.abs(p.p.theta - q.p.theta) > near) continue;
      const k = j * W + i;
      seen[k] = 1; a[k] = grey(p); b[k] = grey(q);
    }
  }
  let ab = 0, aa = 0, bb = 0;
  for (let j = R; j < H - R; j++) for (let i = R; i < W - R; i++) {
    const k = j * W + i;
    if (!seen[k]) continue;
    let ma = 0, mb = 0, c = 0, whole = true;
    for (let y = -R; y <= R && whole; y++) for (let x = -R; x <= R; x++) {
      const kk = k + y * W + x;
      if (!seen[kk]) { whole = false; break; }
      ma += a[kk]!; mb += b[kk]!; c++;
    }
    if (!whole) continue;
    const da = a[k]! - ma / c, db = b[k]! - mb / c;
    ab += da * db; aa += da * da; bb += db * db;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

export async function camerasCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };
  const fixtures = (await ace.listFixtures()).filter((f) => /other-cameras/.test(f));
  const found = CAMERAS.map((c) => ({ ...c, path: fixtures.find((f) => f.endsWith(`/${c.file}`)) })).filter((c) => c.path);
  out.skipped = CAMERAS.filter((c) => !found.some((f) => f.name === c.name)).map((c) => c.name);
  if (!found.length) return { fails: ['no other-camera sample files in fixtures/other-cameras'], ...out };

  const VW = 480, VH = 270, views = [{ fov: 100 }, { yaw: 180, fov: 100 }, { yaw: 90, fov: 90 }, { pitch: -90, fov: 260, fisheye: 0.33 }];
  const sheet = new OffscreenCanvas(VW * views.length, VH * found.length), sx = sheet.getContext('2d')!;
  sx.font = '20px sans-serif';
  const view = new OffscreenCanvas(VW, VH), vr = await ReframeRenderer.create(view);

  for (const [row, c] of found.entries()) {
    const p = c.path!, tag = c.name;
    let m: Media;
    try {
      m = await getMedia(p);
    } catch (e) {
      ok(`${tag}: opens`, false, String(e));
      continue;
    }
    const facts = { kind: kindOf(m), is360: m.is360, tracks: m.tracks.map((t) => `${t.width}x${t.height}`), fps: +m.fps.toFixed(2), seconds: +(m.durationUs / S).toFixed(1), camera: m.camera.model, note: m.partsNote, motion: m.stabilizer.hasOrientation, gps: m.telemetry.gpsRange, accel: m.telemetry.accelRange };
    ok(`${tag}: opens as ${c.kind === 'regular' ? 'a regular video' : `360 (${c.kind})`}`, kindOf(m) === c.kind && m.is360 === (c.kind !== 'regular') && m.tracks.length === c.tracks, facts);
    const t = Math.min((c.at ?? 5) * S, m.durationUs / 2);

    // Its motion data: the camera's own idea of down points down the picture (all these were upright).
    if (c.motion) {
      const g = m.stabilizer.gravityIn(t, { axisMap: DEFAULT_AXIS_MAP });
      ok(`${tag}: motion data says which way is down`, !!g && g[1] < -0.5, g?.map((x) => +x.toFixed(2)));
    }
    if (c.gps) ok(`${tag}: GPS for the gauges`, !!m.telemetry.gpsRange, m.telemetry.gpsRange);
    if (c.accel) ok(`${tag}: accelerometer for the G-force gauge`, m.telemetry.hasAccel, m.telemetry.accelRange);

    // Decoding: every track, a second and a half from a keyframe, faster than it plays.
    {
      const decs = m.tracks.map((tr) => new TrackDecoder(m.reader, tr));
      const times = m.tracks[0]!.samples.map((s) => s.timestamp).sort((a, b) => a - b);
      const k0 = times.findIndex((x) => x >= t), want = times.slice(k0, k0 + Math.round(m.fps * 1.5));
      decs.forEach((d) => d.seek(want[0]!));
      const t0 = performance.now();
      let got = 0;
      for (const w of want) {
        const until = performance.now() + 4000;
        let fr = decs.map(() => null as VideoFrame | null);
        while (fr.some((f) => !f) && performance.now() < until) { decs.forEach((d) => void d.pump()); fr = decs.map((d) => d.frameAt(w)); if (fr.some((f) => !f)) await Promise.race(decs.map((d) => d.nextFrame(20))); }
        if (fr.every(Boolean)) got++;
      }
      const ms = performance.now() - t0, fps = (got / ms) * 1000;
      decs.forEach((d) => d.close());
      ok(`${tag}: decodes faster than it plays`, got === want.length && fps > m.fps, { fps: +fps.toFixed(1), of: +m.fps.toFixed(1), frames: `${got}/${want.length}` });
    }

    const { frames, close } = await framesAt(m, t);
    try {
      if (m.layout?.rig) {
        const rig = m.layout.rig;
        const pics = await Promise.all(frames.map((f) => small(f)));
        // The shader against its CPU reference, through several views.
        const w = 240, h = 135, cv = new OffscreenCanvas(w, h), r = await ReframeRenderer.create(cv);
        r.setLayout(layoutForSize(m.layout, pics[0]!.w, pics[0]!.h));
        const errs: number[] = [];
        for (const v of [{ yaw: 0, pitch: 0, fov: 100 }, { yaw: 90, pitch: 0, fov: 90 }, { yaw: -90, pitch: 30, fov: 90 }, { yaw: 180, pitch: -20, fov: 100 }, { yaw: 0, pitch: 90, fov: 120 }]) {
          const l = look(v);
          r.resetHistory();
          r.pushFrame({ frames: pics.map((q) => q.frame) as [VideoFrame] | [VideoFrame, VideoFrame], mode: '360', view: { yaw: l.yaw, pitch: l.pitch, roll: l.roll, fov: l.fov, fisheye: l.fisheye, autoLens: true } });
          presentLook(r, look({}));
          const o = new OffscreenCanvas(w, h), ox = o.getContext('2d', { willReadFrequently: true })!;
          ox.drawImage(await createImageBitmap(cv), 0, 0);
          const px = ox.getImageData(0, 0, w, h).data;
          const M = sampleMatrix(l, IDENTITY), e = effectiveLens({ fov: l.fov, fisheye: l.fisheye, autoLens: true });
          for (let j = 1; j < h; j += 3) for (let i = 1; i < w; i += 3) {
            const ray = cameraRay(e.k, e.fov, w / h, ((i + 0.5) / w) * 2 - 1, 1 - ((j + 0.5) / h) * 2);
            const want = ray && cpuColour(rig, pics, mulVec(M, ray));
            if (!want) continue;
            errs.push(Math.max(...[0, 1, 2].map((k) => Math.abs(px[(j * w + i) * 4 + k]! - want[k]!))));
          }
        }
        r.destroy();
        errs.sort((a, b) => a - b);
        const med = errs[errs.length >> 1] ?? 99, p95 = errs[Math.floor(errs.length * 0.95)] ?? 99;
        ok(`${tag}: the stitching shader matches its reference`, med <= 4 && p95 <= 24, { median: med, p95, points: errs.length });

        // The seam: the lenses line up there, clearly better than with the second lens turned 5° off
        // (about the axes that move things across or along the seam at the sides).
        const seam = seamMatch(rig, pics);
        const turned = (R: (a: number) => Mat3, deg: number): RigLayoutInfo => ({ ...rig, lenses: rig.lenses.map((l, i) => (i === 1 ? { ...l, camFromRig: mulMat(l.camFromRig, R((deg * Math.PI) / 180)) } : l)) });
        const wrong = Object.fromEntries((['y', 'z'] as const).flatMap((ax) => [-5, 5].map((d) => [`${ax}${d > 0 ? '+' : ''}${d}`, +seamMatch(turned(ax === 'y' ? rotY : rotZ, d), pics).toFixed(3)])));
        const worst = Math.max(...Object.values(wrong));
        const info = { match: +seam.toFixed(3), turned5deg: wrong };
        if (c.seam === false) out[`${tag}: seam (not checked: ${c.seamWhy})`] = info;
        else ok(`${tag}: the lenses line up along the seam`, seam > 0.1 && seam > worst + 0.08, info);
        pics.forEach((q) => q.frame.close());
      }

      // Views for the sheet.
      vr.setLayout(m.layout);
      const base = newClip(p, m.durationUs, m.is360);
      for (const [k, v] of views.entries()) {
        if (!m.is360 && k) continue;
        vr.resetHistory();
        pushClipFrame(vr, { ...base, look: look(m.is360 ? v : {}) }, m, t, frames);
        presentLook(vr, look({}));
        sx.drawImage(await createImageBitmap(view), k * VW, row * VH);
      }
      sx.fillStyle = '#ff0';
      sx.fillText(tag, 8, row * VH + 24);
    } finally {
      close();
    }
  }
  vr.destroy();
  await ace.writeFile(await ace.selftestOut('cameras.png'), new Uint8Array(await (await sheet.convertToBlob({ type: 'image/png' })).arrayBuffer()));

  // --- In the app: importing them all, then playing two of them -------------------------------------------
  await api.importPaths(found.map((c) => c.path!));
  await sleep(1500);
  const items = [...document.querySelectorAll<HTMLElement>('.bin-item')];
  const names = items.map((e) => e.textContent ?? '');
  const second = found.find((c) => c.file.includes('_10_'));
  ok('importing them all: one item each, the second lens’s file goes with the first', !second || !names.some((n) => n.includes(second.file.replace(/\.insv$/i, ''))), names.length);
  const broken = items.filter((e) => e.querySelector('.bin-why'));
  ok('importing them all: none says it can’t be opened', !broken.length, broken.map((e) => e.textContent));
  for (const c of found.filter((x) => ['Insta360 X5', 'DJI Osmo 360'].includes(x.name))) {
    const m = await getMedia(c.path!);
    api.setTimeline(addClip(emptyTimeline(), newClip(c.path!, m.durationUs, m.is360), 0));
    await sleep(800);
    api.player.seek(2 * S);
    await sleep(1500);
    const s0 = api.player.stalls, p0 = api.player.time, w0 = performance.now();
    api.player.play();
    await sleep(5000);
    api.player.pause();
    const speed = (api.player.time - p0) / 1000 / (performance.now() - w0);
    ok(`${c.name}: plays in real time in the editor`, speed > 0.9 && api.player.stalls - s0 < 8, [+speed.toFixed(3), api.player.stalls - s0]);
    await ace.capture(`cameras-${c.name.replace(/\W+/g, '-').toLowerCase()}`);
  }
  return { fails, ...out };
}
