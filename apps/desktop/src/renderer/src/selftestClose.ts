// Subject tracking when the subject comes right up to a 360 camera (GS010023.MP4, a GoPro
// cloud export with no motion data: the rider walks past the camera at arm's length).
// Runs the tracker the old way (flat view capped at 80°) and the current way, and draws both
// paths on wide views of the scene plus what the followed view shows, for checking by eye.

import { DEFAULT_LOOK, fitSubjectFrac, newClip, type ClipTrack, type Look, type TimelineClip } from '@ace/project';
import { effectiveLens, lensForward, mulVec, ReframeRenderer, transpose, viewRotation, type Vec3 } from '@ace/media360';
import { ace } from './api';
import { framesAt } from './calib';
import { clipLookAt, presentLook, pushClipFrame, shareOf, WORLD_STABILIZE, worldToClipView } from './frameRender';
import { getMedia } from './media';
import { directionAt, TRACKER, trackSubject } from './tracker';

const S = 1_000_000, RAD = Math.PI / 180;
const look = (o: Partial<Look>): Look => ({ ...DEFAULT_LOOK, ...o });
const dirOf = (yaw: number, pitch: number): Vec3 => [Math.cos(pitch * RAD) * Math.sin(yaw * RAD), Math.sin(pitch * RAD), Math.cos(pitch * RAD) * Math.cos(yaw * RAD)];
const angle = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / RAD;
const wrapYaw = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
const png = async (c: OffscreenCanvas) => new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());

/** The rider's direction (s, world yaw°, pitch°), labelled by eye on closetrack-paths.png. */
const RIDER: [number, number, number][] = [[89.49, 58, 13], [90.02, 67, 15], [90.82, -60, -7], [91.36, -75, -24], [92.16, -78, -19], [93.23, -80, -14]];
/**
 * The rider's head, or the hips where the head can't be seen (s, world yaw°, pitch°), while passing
 * the camera: labelled by eye on closetrack-label.png. From below the rider spans about −30° to +40°.
 */
const HEAD: [number, number, number][] = [[90.39, 43, 29], [90.49, 22, 38], [90.56, 17, 28], [90.59, 2, 27], [90.62, -11, 25], [90.69, -36, 15], [90.79, -52, 6]];
/** The user's own pick: tracking started at 87.32 s on the rider (world yaw/pitch, size). */
const CASE = { file: 'GS010023.MP4', inS: 87.253685, outS: 95.540949, startS: 87.321, yaw: 53.635, pitch: 14.833, size: 5.604 };

export async function closeTrackCheck() {
  const file = (await ace.listFixtures()).find((f) => f.toUpperCase().endsWith(CASE.file));
  if (!file) return { fails: [`fixture ${CASE.file} missing`] };
  const media = await getMedia(file);
  const base: TimelineClip = { ...newClip(media.path, media.durationUs, true), inUs: CASE.inS * S, outUs: CASE.outS * S, stabilize: { smoothing: 'off', horizon: false } };
  const t0 = media.tracks[0]!.samples.map((x) => x.timestamp).sort((a, b) => a - b).find((t) => t >= CASE.startS * S - 1)!;
  const saved = { ...TRACKER };
  const runs: Record<string, { t: number; yaw: number; pitch: number; size?: number }[]> = {};
  const out: Record<string, unknown> = {};
  let res2: Awaited<ReturnType<typeof trackSubject>> = { points: [] };
  for (const variant of ['before', 'after'] as const) {
    Object.assign(TRACKER, saved, variant === 'before' ? { maxFov: 80, bendFrom: 1000, bendFull: 1001, closeRange: false } : {});
    const tA = performance.now();
    const res = await trackSubject({ clip: base, media, startUs: t0, yaw: CASE.yaw, pitch: CASE.pitch, sizeDeg: CASE.size, world: true }, () => {}, new AbortController().signal);
    const ms = performance.now() - tA;
    Object.assign(TRACKER, saved);
    runs[variant] = res.points;
    if (variant === 'after') res2 = res;
    const steps = res.points.slice(1).map((p, i) => angle(dirOf(p.yaw, p.pitch), dirOf(res.points[i]!.yaw, res.points[i]!.pitch)));
    const every = (k: number) => res.points.filter((_, i) => i % k === 0);
    out[variant] = {
      trackedTo: +((res.points.at(-1)?.t ?? t0) / S).toFixed(2),
      lostAt: res.lostAt ? +(res.lostAt / S).toFixed(2) : null,
      biggestStepDeg: +Math.max(0, ...steps).toFixed(1),
      path: every(8).map((p) => `${(p.t / S).toFixed(2)}:${p.yaw.toFixed(0)}/${p.pitch.toFixed(0)}/${(p.size ?? 0).toFixed(0)}`).join(' '),
      psr: res.confidence?.filter((_, i) => i % 4 === 0).join(' '),
      tops: res.tops?.join(' '),
      // Every step around the close pass: time:yaw/pitch/size/confidence.
      pass: res.points.map((p, i) => [p, res.confidence?.[i - 1]] as const).filter(([p]) => p.t >= 90 * S && p.t <= 92.4 * S).map(([p, c]) => `${(p.t / S).toFixed(2)}:${p.yaw.toFixed(0)}/${p.pitch.toFixed(0)}/${(p.size ?? 0).toFixed(0)}/${c ?? '-'}`).join(' '),
      focus: res.motionFocus?.toFixed(2),
      speed: `${(((res.points.at(-1)?.t ?? t0) - t0) / 1e3 / ms).toFixed(2)}× realtime`,
    };
  }

  // Wide even-angle views of the scene with both paths marked (red: before, cyan: after).
  const W = 320, FOV = 250, AIM = { yaw: -15, pitch: -5 };
  const times = media.tracks[0]!.samples.map((x) => x.timestamp).sort((a, b) => a - b).filter((t) => t >= t0 && t <= CASE.outS * S && Math.round((t - t0) / (S / 30)) % 8 === 0);
  const cols = 6, sheet = new OffscreenCanvas(cols * W, Math.ceil(times.length / cols) * W), sc = sheet.getContext('2d')!;
  const cv = new OffscreenCanvas(W, W), r = await ReframeRenderer.create(cv);
  r.setLayout(media.layout);
  const wide = look({ ...AIM, fov: FOV, fisheye: 2 / 3 });
  const lens = effectiveLens({ fov: FOV, fisheye: 2 / 3, autoLens: true }), edge = lensForward(lens.k, (lens.fov * RAD) / 2);
  const back = transpose(viewRotation(AIM.yaw * RAD, AIM.pitch * RAD, 0));
  const toPx = (yaw: number, pitch: number) => {
    const c = mulVec(back, dirOf(yaw, pitch));
    const th = Math.acos(Math.max(-1, Math.min(1, c[2]))), ph = Math.atan2(c[1], c[0]), rr = lensForward(lens.k, th) / edge;
    return [W / 2 + rr * Math.cos(ph) * (W / 2), W / 2 - rr * Math.sin(ph) * (W / 2), (lensForward(lens.k, Math.min(th + 0.01, Math.PI)) / edge - rr) / 0.01 * (W / 2) * RAD] as const;
  };
  const bare: TimelineClip = { ...base, stabilize: WORLD_STABILIZE };
  for (const [k, t] of times.entries()) {
    const { frames, close } = await framesAt(media, t);
    r.resetHistory();
    pushClipFrame(r, { ...bare, look: wide }, media, t, frames);
    presentLook(r, { ...wide, motionBlur: 0 });
    close();
    const ox = (k % cols) * W, oy = Math.floor(k / cols) * W;
    sc.drawImage(await createImageBitmap(cv), ox, oy);
    for (const [variant, colour] of [['before', '#ff4040'], ['after', '#35e0ff']] as const) {
      const p = runs[variant]!.find((q) => q.t >= t - 1);
      if (!p || p.t - t > 40_000) continue;
      const [x, y, perDeg] = toPx(p.yaw, p.pitch);
      sc.strokeStyle = colour; sc.lineWidth = 2;
      sc.beginPath(); sc.arc(ox + x, oy + y, Math.max(3, ((p.size ?? 5) / 2) * perDeg), 0, Math.PI * 2); sc.stroke();
    }
    sc.fillStyle = '#ff0'; sc.font = 'bold 14px sans-serif';
    sc.fillText(`${(t / S).toFixed(2)}s`, ox + 6, oy + 16);
  }
  r.destroy();
  await ace.writeFile(await ace.selftestOut('closetrack-paths.png'), await png(sheet));

  // What the followed view shows (the user's settings: auto zoom up to 170°, bent lens).
  const VW = 256, VH = 144, vc = new OffscreenCanvas(VW, VH), vr = await ReframeRenderer.create(vc);
  vr.setLayout(media.layout);
  let followed: TimelineClip | null = null;
  const views = new OffscreenCanvas(2 * cols * VW, Math.ceil(times.length / cols) * VH), vs = views.getContext('2d')!;
  for (const [j, variant] of (['before', 'after'] as const).entries()) {
    const track: ClipTrack = { space: 'world', points: runs[variant]!, smoothing: 0.06, offsetYaw: 0, offsetPitch: 0, autoZoom: 1, maxFov: 170, lens: 0.6, ease: 0.6 };
    const clip: TimelineClip = { ...base, look: look({ yaw: -4.4, pitch: -10.3, fov: 100 }), track };
    track.subjectFrac = fitSubjectFrac(track, 0.135, 0, shareOf(media, clip));
    const fovs: string[] = [];
    for (const [k, t] of times.entries()) {
      const { frames, close } = await framesAt(media, t);
      vr.resetHistory();
      const lk = pushClipFrame(vr, clip, media, t, frames);
      presentLook(vr, { ...lk, motionBlur: 0 });
      close();
      fovs.push(lk.fov.toFixed(0));
      const ox = (j * cols + (k % cols)) * VW, oy = Math.floor(k / cols) * VH;
      vs.drawImage(await createImageBitmap(vc), ox, oy);
      vs.fillStyle = '#ff0'; vs.font = '12px sans-serif';
      vs.fillText(`${variant} ${(t / S).toFixed(2)}s ${lk.fov.toFixed(0)}°`, ox + 4, oy + 14);
    }
    if (variant === 'after') followed = clip;
    (out[variant] as Record<string, unknown>).subjectFrac = +track.subjectFrac.toFixed(3);
    (out[variant] as Record<string, unknown>).zoomFov = fovs.join(' ');
  }
  vr.destroy();
  await ace.writeFile(await ace.selftestOut('closetrack-views.png'), await png(views));

  // Wide views of the closest moments with a 10° grid, aimed where the view looks, for labelling the head by eye.
  const passAt = [90.49, 90.53, 90.56, 90.59, 90.62, 90.66], LW = 360, LF = 200;
  const label = new OffscreenCanvas(passAt.length * LW, LW), lc = label.getContext('2d')!;
  const lv = new OffscreenCanvas(LW, LW), lr = await ReframeRenderer.create(lv);
  lr.setLayout(media.layout);
  const tags: [number, number, number][] = [];
  const tag = (x: number, y: number, v: number) => { if (!tags.some(([a, b, w]) => w === v && Math.hypot(a - x, b - y) < 30)) tags.push([x, y, v]); };
  for (const [k, ts] of passAt.entries()) {
    const t = media.tracks[0]!.samples.map((x) => x.timestamp).sort((a, b) => a - b).find((x) => x >= ts * S - 1)!;
    const p = runs.after!.find((q) => q.t >= t - 1) ?? runs.after!.at(-1)!;
    const lk = look({ yaw: p.yaw, pitch: Math.min(60, p.pitch + 30), fov: LF, fisheye: 2 / 3 });
    const { frames, close } = await framesAt(media, t);
    lr.resetHistory();
    pushClipFrame(lr, { ...bare, look: lk }, media, t, frames);
    presentLook(lr, { ...lk, motionBlur: 0 });
    close();
    lc.drawImage(await createImageBitmap(lv), k * LW, 0);
    lc.fillStyle = '#ff0'; lc.font = '11px sans-serif';
    for (let py = 0; py < LW; py += 2) for (let px = 0; px < LW; px += 2) {
      const d = directionAt(lk, 1, (px - LW / 2) / (LW / 2), -(py - LW / 2) / (LW / 2));
      if (!d) continue;
      const near = (v: number) => Math.abs(v / 10 - Math.round(v / 10)) * 10 < 0.5;
      if (near(d.yaw) || near(d.pitch)) lc.fillRect(k * LW + px, py, 1, 1);
      if (near(d.yaw) && Math.round(d.yaw) % 20 === 0 && py === LW / 2) tag(k * LW + px, py, Math.round(d.yaw));
      if (near(d.pitch) && Math.round(d.pitch) % 20 === 0 && px === LW / 2) tag(k * LW + px, py, Math.round(d.pitch));
    }
    for (const [x, y, v] of tags) { lc.fillStyle = 'rgba(0,0,0,.75)'; lc.fillRect(x, y - 11, 26, 13); lc.fillStyle = '#ff0'; lc.fillText(`${v}`, x + 2, y); }
    tags.length = 0;
    lc.font = 'bold 14px sans-serif';
    lc.fillText(`${(t / S).toFixed(2)}s  aim ${p.yaw.toFixed(0)}/${p.pitch.toFixed(0)}`, k * LW + 6, 16);
  }
  lr.destroy();
  await ace.writeFile(await ace.selftestOut('closetrack-label.png'), await png(label));
  // Where the rider really is (checked by eye on the wide views), before, through and after the pass.
  const fails: string[] = [];
  const after = runs.after!;
  for (const [ts, y, p] of RIDER) {
    const q = after.find((x) => x.t >= ts * S - 1);
    const e = q ? angle(dirOf(q.yaw, q.pitch), dirOf(y, p)) : Infinity;
    // (Within 8°, or half the rider's size once they're big: the view aims at the middle of rider and bike.)
    if (!(e < Math.max(8, 0.5 * (q?.size ?? 0)))) fails.push(`rider at ${ts}s: ${q ? `${e.toFixed(0)}° off` : 'not tracked'}`);
  }
  // Right by the camera the rider is taller than the view: the head must stay in the 16:9 picture.
  const heads: string[] = [];
  for (const [ts, y, p] of HEAD) {
    const t = media.tracks[0]!.samples.map((x) => x.timestamp).sort((a, b) => a - b).find((x) => x >= ts * S - 1)!;
    const lk = clipLookAt(followed!, t), v = worldToClipView(media, followed!, t, y, p);
    const lens = effectiveLens({ fov: lk.fov, fisheye: lk.fisheye, autoLens: true });
    const c = mulVec(transpose(viewRotation(lk.yaw * RAD, lk.pitch * RAD, lk.roll * RAD)), dirOf(v.yaw, v.pitch));
    const th = Math.acos(Math.max(-1, Math.min(1, c[2]))), ph = Math.atan2(c[1], c[0]);
    const rr = th * 2 >= lens.fov * RAD ? Infinity : lensForward(lens.k, th) / lensForward(lens.k, (lens.fov * RAD) / 2);
    const x = rr * Math.cos(ph), yy = rr * Math.sin(ph) * (16 / 9);
    heads.push(`${ts}:${x.toFixed(2)},${yy.toFixed(2)}@${lk.yaw.toFixed(0)}/${lk.pitch.toFixed(0)}/${lk.fov.toFixed(0)}`);
    if (!(Math.abs(x) < 0.97 && Math.abs(yy) < 0.95)) fails.push(`rider's head or hips out of the picture at ${ts}s (x ${x.toFixed(2)}, y ${yy.toFixed(2)}; ±1 = edge)`);
  }
  (out.after as Record<string, unknown>).headInView = heads.join(' ');
  const widestAtPass = Math.max(...((out.after as Record<string, string>).zoomFov ?? '').split(' ').map(Number));
  if (!(widestAtPass >= 160)) fails.push(`zoom only opened to ${widestAtPass}° as the rider passed the camera`);
  // Gone into the trees from about 94 s: the view may end or hold there, but must not wander off.
  const gone = after.filter((q) => q.t >= 94.2 * S);
  const wander = gone.length ? Math.max(...gone.map((q) => angle(dirOf(q.yaw, q.pitch), dirOf(gone[0]!.yaw, gone[0]!.pitch)))) : 0;
  if (!(wander < 5)) fails.push(`the view wandered ${wander.toFixed(0)}° after the rider had gone`);
  // Its size follows the rider: growing as they come up to the camera, shrinking as they ride away
  // (the outline of what moves, not the tracker's zoomed views, which stuck to the helmet).
  const sizeAt = (ts: number) => after.find((q) => q.t >= ts * S - 1)?.size ?? 0;
  const grew = sizeAt(90.0) / sizeAt(88.0), shrank = sizeAt(93.0) / sizeAt(91.3);
  (out.after as Record<string, unknown>).sizeChange = `×${grew.toFixed(1)} coming, ×${shrank.toFixed(2)} going (fit ${res2.fitRatio?.toFixed(2) ?? '-'}, re-aimed ${res2.reaims ?? 0}×)`;
  if (!(grew > 2)) fails.push(`the rider's size only grew ×${grew.toFixed(1)} coming up to the camera (88 → 90 s)`);
  if (!(shrank < 0.6)) fails.push(`the rider's size only went ×${shrank.toFixed(2)} riding away (91.3 → 93 s)`);
  return { fails, ...out };
}

