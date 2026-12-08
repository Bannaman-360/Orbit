// Draws text and telemetry overlays, and composites transitions, onto a 2D canvas.
// Shared by the preview overlay layer, export and frame grabs so they always match.

import {
  locate, overlayState, transitionLook, mediaAt, playLength, type TimelineClip,
  gaugeCount, pieceMedia, pieceTime, type GaugePiece,
  isIdentityXf, shownRect, type Transform,
  type LayerXf, type Overlay, type Reveal, type Timeline, type TransitionLook,
} from '@ace/project';
import { TelemetrySeries } from '@ace/telemetry';
import { mediaNow } from './media';
import { scrollingGraph, smoothAt, textTime, type GraphPoint } from './gaugeMath';
import { soundLevelAt, SOUND_SCALE } from './soundLevels';
import { completeSoundLevels, spectrumColumns, spectrumSource } from './soundSpectrum';
import { barsAt, BANDS, sampleBars } from './spectrum';
import { carbonPanel, designBox, drawDesigned, setFontStack } from './gaugeDesigns';
import { BASEMAP_CREDIT, mapView, project, TILE_PX, visibleTiles } from './mapLayout';
import { getTile, warmTiles } from './mapTiles';
import { trailImage, trailViewFor } from './mapTrails';
import { FONT_STACK, font, rgba } from './textStyle';
import { drawTextOnPath, drawTitle, pathBox, titleBox } from './motionTitles';

export { FONT_STACK };

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

setFontStack(FONT_STACK);

/** Sample telemetry used instead of the timeline's while drawing a look preview. */
let forced: { t: TelemetrySeries; mediaUs: number } | null = null;

/**
 * The clip a gauge reads its ride data from at timeline time T: the clip it is set to (on a track
 * above the main row: the moment of it at T, held at its ends), or else the main-row clip there.
 */
export function gaugeSource(tl: Timeline, T: number, o?: Pick<Overlay, 'sourceClipId'>): { clip: TimelineClip; mediaUs: number } | null {
  const id = o?.sourceClipId;
  let own = id ? tl.connected.find((c) => c.id === id) ?? null : null;
  // Past its ends: a piece of the same recording on that track (after a split) takes over.
  if (own && (T < own.startUs || T >= own.startUs + playLength(own))) {
    const o2 = own;
    own = tl.connected.find((c) => c.trackId === o2.trackId && c.mediaPath === o2.mediaPath && T >= c.startUs && T < c.startUs + playLength(c)) ?? own;
  }
  if (own) {
    const local = Math.max(0, Math.min(playLength(own) - 1, T - own.startUs));
    return { clip: own, mediaUs: Math.min(own.outUs - 1, mediaAt(own, local)) };
  }
  const at = locate(tl, T);
  return at ? { clip: at.clip, mediaUs: at.mediaUs } : null;
}

/** Telemetry of the clip a gauge reads at timeline time T. */
function telemetryAt(tl: Timeline, T: number, o?: Overlay): { t: TelemetrySeries; mediaUs: number; created?: Date } | null {
  if (forced) return { ...forced, created: new Date(2026, 5, 14, 16, 42, 0) };
  const at = gaugeSource(tl, T, o);
  const m = at && mediaNow(at.clip.mediaPath);
  return m ? { t: m.telemetry, mediaUs: at.mediaUs, created: m.info.created } : null;
}

const NEEDS_GPS = new Set<string>(['speed', 'altitude', 'distance', 'jumpdist', 'lean', 'map']);
const NEEDS_MOTION = new Set<string>(['gforce', 'airtime', 'jumpdist']);
const NEEDS_TILT = new Set<string>(['tilt']);
/**
 * Why a gauge stays empty on the clip it reads at time T, in words a rider understands, or null
 * when it has what it needs (or there's no clip there to ask about).
 */
export function rideDataNote(tl: Timeline, T: number, o: Overlay): string | null {
  const at = gaugeSource(tl, T, o);
  const m = at && mediaNow(at.clip.mediaPath);
  if (!m) return null;
  const tm = m.telemetry;
  const gps = NEEDS_GPS.has(o.kind) && !tm.hasGps, motion = NEEDS_MOTION.has(o.kind) && !tm.hasAccel;
  const tilt = NEEDS_TILT.has(o.kind) && !tm.hasTilt;
  if (!gps && !motion && !tilt) return null;
  if (!tm.hasGps && !tm.hasAccel && !tm.hasTilt) return 'This clip has no ride data from the camera, so the gauge stays empty. Files saved again by another app or a phone usually lose it: use the original file from the camera’s card.';
  if (gps) return 'This clip has no GPS, so the gauge stays empty. Turn GPS on in the camera’s settings and give it a minute outdoors to find its position before you record.';
  if (tilt) return 'This clip has no camera tilt data, so the gauge stays empty. 360 cameras record it; a file saved again by another app may lose it: use the original file from the camera’s card.';
  return 'This clip has no motion data from the camera, so the gauge stays empty.';
}

export interface GaugeReading {
  value: string;
  unit: string;
  label: string;
  /** 0–1 for dials, bars and needles. */
  fraction: number;
  available: boolean;
  /** Scale end, in display units (for needle tick labels). */
  max: number;
  /** Display value as a number (for graphs). */
  num: number;
  /** A signed reading drawn around zero (lean, camera tilt). */
  signed?: boolean;
  /** Which way a signed reading leans. */
  side?: 'L' | 'R';
  /** A small line under the reading (the biggest left/right so far). */
  footnote?: string;
}

/** Converts a raw telemetry value into display units for a gauge. */
function toDisplay(o: Overlay, raw: number): number {
  const imp = o.units === 'imperial';
  switch (o.kind) {
    case 'speed': return raw * (imp ? 2.23694 : 3.6);
    case 'altitude': case 'jumpdist': return raw * (imp ? 3.28084 : 1);
    case 'distance': return raw / (imp ? 1609.344 : 1000);
    default: return raw;
  }
}

function rawAt(o: Overlay, tm: TelemetrySeries, t: number): number {
  switch (o.kind) {
    case 'speed': return tm.speedAt(t);
    case 'altitude': return tm.altitudeAt(t);
    case 'distance': return tm.distanceAt(t);
    case 'gforce': return tm.gforceAt(t);
    case 'lean': return tm.leanAt(t);
    case 'tilt': return tm.tiltAt(t);
    default: return NaN;
  }
}

const pad2 = (n: number) => String(Math.floor(n)).padStart(2, '0');

/** What a gauge has counted by T: only footage shown under it, from its start or the last cut. */
const counted = (o: Overlay, tl: Timeline, T: number) => (forced ? null : gaugeCount(tl, o, T));
const seriesOf = (p: GaugePiece) => mediaNow(p.clip.mediaPath)?.telemetry;
/** Metres travelled over part of a piece (NaN without GPS). */
function travelled(p: GaugePiece, a: number, b: number): number {
  const tm = seriesOf(p);
  const d = tm ? tm.distanceAt(b) - tm.distanceAt(a) : NaN;
  return Number.isFinite(d) ? Math.max(0, d) : NaN;
}
/** Adds up numbers, NaN when none of them is a number. */
const sumOf = (xs: number[]) => xs.reduce((a, x) => (Number.isFinite(x) ? (Number.isFinite(a) ? a + x : x) : a), NaN);

/** Extra calming (± µs) for needles and numbers; the sensors' own noise makes them shiver. */
const CALM = { speed: 250_000, gforce: 180_000, lean: 250_000, tilt: 200_000, sound: 120_000 };

export function gaugeReading(o: Overlay, tl: Timeline, T: number): GaugeReading {
  const src = telemetryAt(tl, T, o);
  const imp = o.units === 'imperial';
  const tm = src?.t;
  let t = src?.mediaUs ?? 0;
  const label = o.text.trim();
  const blank = (unit: string, def: string, max = 1): GaugeReading => ({ value: '--', unit, label: label || def, fraction: 0, available: false, max, num: NaN });
  switch (o.kind) {
    case 'speed': {
      const max = Math.max(imp ? 20 : 30, Math.ceil(toDisplay(o, tm?.maxSpeed ?? 0) / 10) * 10);
      const f = (x: number) => tm!.speedAt(x);
      const v = tm ? toDisplay(o, smoothAt(f, t, CALM.speed)) : NaN;
      if (!Number.isFinite(v)) return blank(imp ? 'mph' : 'km/h', 'SPEED', max);
      const shown = toDisplay(o, smoothAt(f, textTime(t), CALM.speed));
      return { value: Math.round(shown).toString(), unit: imp ? 'mph' : 'km/h', label: label || 'SPEED', fraction: Math.min(1, v / max), available: true, max, num: v };
    }
    case 'altitude': {
      const v = tm ? toDisplay(o, tm.altitudeAt(t)) : NaN;
      if (!Number.isFinite(v)) return blank(imp ? 'ft' : 'm', 'ALTITUDE');
      const lo = toDisplay(o, tm!.minAltitude), hi = toDisplay(o, tm!.maxAltitude);
      return { value: Math.round(v).toLocaleString(), unit: imp ? 'ft' : 'm', label: label || 'ALTITUDE', fraction: hi > lo ? (v - lo) / (hi - lo) : 0.5, available: true, max: hi, num: v };
    }
    case 'distance': {
      const c = counted(o, tl, T);
      // From where the gauge starts (or the last cut), over the footage actually shown.
      const metres = !c ? tm?.distanceAt(t) ?? NaN : sumOf([...c.done.map((p) => travelled(p, p.m0, p.m1)), c.now ? travelled(c.now, c.now.m0, pieceMedia(c.now, T)) : NaN]);
      const v = c && !c.done.length && !c.now ? 0 : toDisplay(o, metres);
      if (!Number.isFinite(v) || !tm?.hasGps) return blank(imp ? 'mi' : 'km', 'DISTANCE');
      const total = toDisplay(o, c ? sumOf(c.run.map((p) => travelled(p, p.m0, p.m1))) : tm!.totalDistance);
      return { value: v.toFixed(2), unit: imp ? 'mi' : 'km', label: label || 'DISTANCE', fraction: total > 0 ? v / total : 0, available: true, max: total, num: v };
    }
    case 'gforce': {
      const max = Math.max(2, Math.ceil(tm?.maxG ?? 0));
      const f = (x: number) => tm!.gforceAt(x);
      const v = tm ? smoothAt(f, t, CALM.gforce) : NaN;
      if (!Number.isFinite(v)) return blank('G', 'G-FORCE', max);
      return { value: smoothAt(f, textTime(t), CALM.gforce).toFixed(1), unit: 'G', label: label || 'G-FORCE', fraction: Math.min(1, v / max), available: true, max, num: v };
    }
    case 'airtime':
    case 'jumpdist': {
      const dist = o.kind === 'jumpdist';
      const c = counted(o, tl, T);
      // Only jumps shown under the gauge since it started (or since the last cut), in timeline time.
      const all = !tm ? [] : !c ? tm.jumps() : c.run.flatMap((p) => {
        const s = seriesOf(p);
        if (!s?.hasAccel) return [];
        return s.jumps(p.clip.airtime ?? {}).filter((j) => j.startUs >= p.m0 && j.startUs < p.m1).map((j) => ({ ...j, startUs: pieceTime(p, j.startUs), endUs: Math.max(pieceTime(p, j.startUs) + 1, Math.min(p.T1, pieceTime(p, j.endUs))) }));
      });
      if (c) t = T;
      const unit = dist ? (imp ? 'ft' : 'm') : 's';
      if (!tm?.hasAccel || (dist && !tm.hasGps)) return blank(unit, dist ? 'JUMP' : 'AIRTIME');
      // What each jump is worth, in display units: its time in the air, or how far it went.
      const jumps = dist ? all.filter((j) => j.distanceM !== undefined) : all;
      const of = (j: (typeof all)[number]) => (dist ? toDisplay(o, j.distanceM!) : j.airMs / 1000);
      const best = jumps.reduce((a, j) => Math.max(a, of(j)), 0) || 1;
      const now = jumps.find((j) => t >= j.startUs && t < j.endUs);
      const done = jumps.filter((j) => j.endUs <= t);
      const last = done[done.length - 1];
      // In the air: counting up. Just landed: that jump, for 3 s. Otherwise as chosen.
      let v: number, lab = label || (dist ? 'JUMP' : 'AIRTIME');
      const sofar = done.reduce((a, j) => a + of(j), 0);
      const inAir = now ? of(now) * Math.min(1, (t - now.startUs) / (now.endUs - now.startUs)) : 0;
      if (o.airShow === 'running') {
        // Only the total: it grows through every jump and stays put on the ground.
        v = sofar + inAir; lab = label || (dist ? 'TOTAL JUMPED' : 'TOTAL AIR');
        const all = jumps.reduce((a, j) => a + of(j), 0) || 1;
        return { value: v.toFixed(dist ? 1 : 2), unit, label: lab, fraction: Math.min(1, v / all), available: true, max: all, num: v };
      }
      if (now) v = inAir;
      else if (last && t - last.endUs < 3e6) v = of(last);
      else if (o.airShow === 'total') { v = sofar; lab = label || (dist ? 'TOTAL JUMPED' : 'TOTAL AIR'); }
      else if (o.airShow === 'last') v = last ? of(last) : 0;
      else { v = done.reduce((a, j) => Math.max(a, of(j)), 0); lab = label || (dist ? 'LONGEST JUMP' : 'BEST AIR'); }
      return { value: v.toFixed(dist ? 1 : 2), unit, label: lab, fraction: Math.min(1, v / best), available: true, max: best, num: v };
    }
    case 'lean':
    case 'tilt': {
      const isLean = o.kind === 'lean';
      const at = (x: number) => (isLean ? tm?.leanAt(x) ?? NaN : tm?.tiltAt(x) ?? NaN);
      const maxL = isLean ? tm?.maxLeanLeft ?? 0 : tm?.maxTiltLeft ?? 0;
      const maxR = isLean ? tm?.maxLeanRight ?? 0 : tm?.maxTiltRight ?? 0;
      const now = tm ? at(t) : NaN;
      const maxAbs = Math.max(maxL, maxR, Number.isFinite(now) ? Math.abs(now) : 0);
      const scale = Math.max(45, Math.min(180, Math.ceil(maxAbs / 15) * 15));
      const v = tm ? smoothAt(at, t, isLean ? CALM.lean : CALM.tilt) : NaN;
      if (!Number.isFinite(v) || !(isLean ? tm?.hasLean : tm?.hasTilt)) return blank('°', isLean ? 'LEAN' : 'CAMERA TILT', scale);
      const side = v >= 0 ? 'R' : 'L';
      const footnote = maxL > 0 || maxR > 0 ? `max L ${Math.round(maxL)}°  R ${Math.round(maxR)}°` : undefined;
      return {
        value: Math.round(Math.abs(v)).toString(),
        unit: '°',
        label: label || (isLean ? 'LEAN' : 'CAMERA TILT'),
        fraction: Math.min(1, Math.max(0, (v + scale) / (2 * scale))),
        available: true, max: scale, num: v, signed: true, side, footnote,
      };
    }
    case 'sound': {
      // The clip's own sound, how loud it is now (an estimate in dB: the microphone isn't calibrated).
      const at = forced ? null : gaugeSource(tl, T, o);
      const [lo, hi] = SOUND_SCALE;
      const f = (x: number) => (forced ? 62 + 14 * Math.sin(x / 400_000) + 6 * Math.sin(x / 90_000) : at ? soundLevelAt(at.clip.mediaPath, x) : NaN);
      const mt = forced ? t : at?.mediaUs ?? NaN;
      const v = smoothAt(f, mt, CALM.sound);
      if (!Number.isFinite(v)) return blank('dB', 'SOUND', hi);
      return { value: Math.round(smoothAt(f, textTime(mt), CALM.sound)).toString(), unit: 'dB', label: label || 'SOUND', fraction: Math.max(0, Math.min(1, (v - lo) / (hi - lo))), available: true, max: hi, num: v };
    }
    case 'timer': {
      const s = Math.max(0, (T - (counted(o, tl, T)?.from ?? o.startUs)) / 1e6);
      return { value: `${pad2(s / 60)}:${pad2(s % 60)}.${Math.floor((s * 10) % 10)}`, unit: '', label: label || 'TIME', fraction: 0, available: true, max: 0, num: s };
    }
    case 'clock': {
      if (!src?.created || src.created.getTime() < 86_400_000 * 365) return blank('', 'TIME OF DAY');
      const d = new Date(src.created.getTime() + t / 1000);
      return { value: `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`, unit: '', label: label || 'TIME OF DAY', fraction: 0, available: true, max: 0, num: 0 };
    }
    default:
      return { value: '', unit: '', label: label || 'MAP', fraction: 0, available: !!tm?.hasGps, max: 0, num: NaN };
  }
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/**
 * Fills in ride words in a title: {gps}, {alt} and {date} as they were when the title starts,
 * {time} and {speed} as they are now. Left as "--" when the footage has no such data.
 */
export function fillTokens(s: string, o: Overlay, tl: Timeline, T: number): string {
  if (!s.includes('{')) return s;
  const imp = o.units === 'imperial';
  const at0 = s.match(/\{(gps|alt|date)\}/) ? telemetryAt(tl, o.startUs, { ...o, sourceClipId: undefined }) : null;
  const now = s.match(/\{(time|speed)\}/) ? telemetryAt(tl, T, { ...o, sourceClipId: undefined }) : null;
  const real = (d?: Date) => !!d && d.getTime() > 86_400_000 * 365;
  return s.replace(/\{(gps|alt|date|time|speed)\}/g, (_, k: string) => {
    switch (k) {
      case 'gps': {
        const p = at0?.t.latLonAt(at0.mediaUs);
        if (!p) return '--';
        return `${Math.abs(p.lat).toFixed(4)}° ${p.lat >= 0 ? 'N' : 'S'}  ${Math.abs(p.lon).toFixed(4)}° ${p.lon >= 0 ? 'E' : 'W'}`;
      }
      case 'alt': {
        const a = at0?.t.altitudeAt(at0.mediaUs) ?? NaN;
        return Number.isFinite(a) ? `${Math.round(a * (imp ? 3.28084 : 1)).toLocaleString()} ${imp ? 'ft' : 'm'}` : '--';
      }
      case 'date': {
        if (!real(at0?.created)) return '--';
        const d = new Date(at0!.created!.getTime() + at0!.mediaUs / 1000);
        return `${pad2(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
      }
      case 'time': {
        if (!real(now?.created)) return '--';
        const d = new Date(now!.created!.getTime() + now!.mediaUs / 1000);
        return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
      }
      default: {
        const v = now?.t.speedAt(now.mediaUs) ?? NaN;
        return Number.isFinite(v) ? `${Math.round(v * (imp ? 2.23694 : 3.6))} ${imp ? 'mph' : 'km/h'}` : '--';
      }
    }
  });
}

function withShadow(ctx: Ctx2D, o: Overlay, px: number) {
  if (o.background === 'shadow') {
    ctx.shadowColor = 'rgba(0,0,0,0.75)';
    ctx.shadowBlur = px * 0.14;
    ctx.shadowOffsetY = px * 0.03;
  } else if (o.background === 'glow') {
    ctx.shadowColor = o.color;
    ctx.shadowBlur = px * 0.45;
    ctx.shadowOffsetY = 0;
  } else {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }
}
const noShadow = (ctx: Ctx2D) => {
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
};

function roundRect(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Panel behind a gauge, in the overlay's background colour/opacity (none for 'none'). */
function panel(ctx: Ctx2D, o: Overlay, x: number, y: number, w: number, h: number, r: number) {
  if (o.background === 'none' || o.bgOpacity <= 0) return;
  noShadow(ctx);
  ctx.fillStyle = rgba(o.bgColor, o.bgOpacity);
  roundRect(ctx, x, y, w, h, r);
  ctx.fill();
}

const isRound = (o: Overlay) => (o.kind === 'speed' || o.kind === 'gforce' || o.kind === 'lean' || o.kind === 'tilt') && (o.style === 'dial' || o.style === 'needle');

/** Bounding box of an overlay in pixels (for hit-testing and selection outlines). */
export function overlayBox(o: Overlay, W: number, H: number): { x: number; y: number; w: number; h: number } {
  if (o.kind === 'text' && o.title) return titleBox(o, W, H);
  if (o.kind === 'text' && o.path) return pathBox(o, W, H);
  const s = o.size * H;
  if (o.kind === 'spectrum') return o.style === 'radial' ? { x: o.x * W - s / 2, y: o.y * H - s / 2, w: s, h: s } : { x: o.x * W - s * 1.6, y: o.y * H - s / 2, w: s * 3.2, h: s };
  const d = o.kind !== 'text' && o.kind !== 'map' ? designBox(o) : null;
  if (d) return { x: o.x * W - (d.w * s) / 2, y: o.y * H - (d.h * s) / 2, w: d.w * s, h: d.h * s };
  if (o.kind === 'map' || isRound(o)) return { x: o.x * W - s / 2, y: o.y * H - s / 2, w: s, h: s };
  if (o.kind === 'text') {
    const lines = (o.text || ' ').split('\n');
    const est = Math.max(...lines.map((l) => l.length)) * s * (0.55 + o.tracking);
    const x0 = o.align === 'left' ? o.x * W : o.align === 'right' ? o.x * W - est : o.x * W - est / 2;
    return { x: x0 - s * 0.3, y: o.y * H - (lines.length * s * 1.2) / 2, w: est + s * 0.6, h: lines.length * s * 1.2 };
  }
  if (o.style === 'graph') return { x: o.x * W - s * 1.6, y: o.y * H - s * 0.6, w: s * 3.2, h: s * 1.2 };
  if (o.style === 'bar') return { x: o.x * W - s * 1.6, y: o.y * H - s * 0.45, w: s * 3.2, h: s * 0.9 };
  return { x: o.x * W - s * 1.1, y: o.y * H - s * 0.6, w: s * 2.2, h: s * 1.2 };
}

function drawText(ctx: Ctx2D, o: Overlay, W: number, H: number, reveal: number) {
  const px = o.size * H;
  const text = o.uppercase ? o.text.toUpperCase() : o.text;
  const lines = text.split('\n');
  let total = Math.round(text.length * reveal);
  const shown = lines.map((l) => {
    const part = l.slice(0, Math.max(0, total));
    total -= l.length + 1;
    return part;
  });
  ctx.font = font(o, px);
  (ctx as CanvasRenderingContext2D).letterSpacing = `${(o.tracking * px).toFixed(1)}px`;
  ctx.textAlign = o.align;
  ctx.textBaseline = 'middle';
  const lh = px * 1.2;
  const y0 = o.y * H - ((lines.length - 1) * lh) / 2;
  const x = o.x * W;
  if (o.background === 'box') {
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + px * 0.8;
    const bx = o.align === 'left' ? x - px * 0.4 : o.align === 'right' ? x - w + px * 0.4 : x - w / 2;
    ctx.fillStyle = rgba(o.bgColor, o.bgOpacity);
    roundRect(ctx, bx, y0 - lh / 2 - px * 0.1, w, lh * lines.length + px * 0.2, px * 0.25);
    ctx.fill();
  }
  if (o.outline > 0) {
    noShadow(ctx);
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = o.outline * px * 2;
    ctx.strokeStyle = o.outlineColor;
    shown.forEach((l, i) => ctx.strokeText(l, x, y0 + i * lh));
  }
  withShadow(ctx, o, px);
  ctx.fillStyle = o.color;
  shown.forEach((l, i) => ctx.fillText(l, x, y0 + i * lh));
  // A second pass makes neon brighter.
  if (o.background === 'glow') shown.forEach((l, i) => ctx.fillText(l, x, y0 + i * lh));
  (ctx as CanvasRenderingContext2D).letterSpacing = '0px';
}

function valueWithUnit(ctx: Ctx2D, o: Overlay, r: GaugeReading, x: number, y: number, vPx: number, uPx: number, align: 'left' | 'center') {
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = font(o, vPx, 700);
  const vw = ctx.measureText(r.value).width;
  ctx.font = font(o, uPx, 600);
  const uw = r.unit ? ctx.measureText(r.unit).width + uPx * 0.3 : 0;
  const x0 = align === 'center' ? x - (vw + uw) / 2 : x;
  ctx.font = font(o, vPx, 700);
  ctx.fillText(r.value, x0, y);
  if (r.unit) {
    ctx.font = font(o, uPx, 600);
    ctx.fillText(r.unit, x0 + vw + uPx * 0.3, y);
  }
}

/** A gauge's name: small capitals, spaced out and a little quieter than the reading. */
function label(ctx: Ctx2D, o: Overlay, text: string, x: number, y: number, px: number) {
  const a = ctx.globalAlpha;
  ctx.globalAlpha = a * 0.78;
  ctx.font = font(o, px, 700);
  (ctx as CanvasRenderingContext2D).letterSpacing = `${(px * 0.12).toFixed(1)}px`;
  ctx.fillText(text.toUpperCase(), x + (ctx.textAlign === 'center' ? px * 0.06 : 0), y);
  (ctx as CanvasRenderingContext2D).letterSpacing = '0px';
  ctx.globalAlpha = a;
}

// Small transparent layers reusable across frames. Draw directly during fades and glow
// passes, when blending the individual shapes produces a different result.
const gaugeLayers = new Map<string, OffscreenCanvas>();
const GAUGE_LAYER_PIXELS = 4 * 1024 * 1024;
let gaugeLayerPixels = 0;

function gaugeLayer(ctx: Ctx2D, key: string, x: number, y: number, w: number, h: number, draw: (c: Ctx2D) => void) {
  const left = Math.floor(x), top = Math.floor(y);
  const width = Math.ceil(x + w) - left, height = Math.ceil(y + h) - top;
  const pixels = width * height;
  if (ctx.globalAlpha !== 1 || ctx.filter !== 'none' || width <= 0 || height <= 0 || pixels > GAUGE_LAYER_PIXELS / 4) {
    draw(ctx);
    return;
  }
  key = JSON.stringify([key, x - left, y - top, width, height]);
  let layer = gaugeLayers.get(key);
  if (layer) gaugeLayers.delete(key);
  else {
    while (gaugeLayerPixels + pixels > GAUGE_LAYER_PIXELS || gaugeLayers.size >= 64) {
      const oldest = gaugeLayers.keys().next().value!;
      const old = gaugeLayers.get(oldest)!;
      gaugeLayerPixels -= old.width * old.height;
      gaugeLayers.delete(oldest);
    }
    layer = new OffscreenCanvas(width, height);
    const c = layer.getContext('2d')!;
    c.translate(-left, -top);
    draw(c);
    gaugeLayerPixels += pixels;
  }
  gaugeLayers.set(key, layer);
  ctx.drawImage(layer, left, top);
}

function drawDigital(ctx: Ctx2D, o: Overlay, r: GaugeReading, W: number, H: number) {
  const s = o.size * H;
  const cx = o.x * W, cy = o.y * H;
  if (o.background === 'box') panel(ctx, o, cx - s * 1.1, cy - s * 0.6, s * 2.2, s * 1.2, s * 0.18);
  withShadow(ctx, o, s);
  ctx.fillStyle = o.color;
  ctx.globalAlpha *= r.available ? 1 : 0.55;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'center';
  label(ctx, o, r.label, cx, cy - s * 0.28, s * 0.2);
  valueWithUnit(ctx, o, r, cx, cy + s * 0.36, s * 0.62, s * 0.26, 'center');
}

const lastDigitalReading = new WeakMap<Overlay, string>();

function drawDigitalLayer(ctx: Ctx2D, o: Overlay, r: GaugeReading, W: number, H: number, owner: Overlay) {
  const s = o.size * H;
  const draw = (c: Ctx2D) => drawDigital(c, o, r, W, H);
  if (s < 8 || r.label.length > 20 || r.value.length > 10) { draw(ctx); return; }
  // Include room for glyphs beyond the panel and for the widest glow.
  const key = JSON.stringify(['digital', s, o.background, o.bgColor, o.bgOpacity, o.color,
    o.font, o.italic, r.label, r.value, r.unit, r.available]);
  const previous = lastDigitalReading.get(owner);
  lastDigitalReading.set(owner, key);
  if (previous !== key) { draw(ctx); return; }
  const halfWidth = s * Math.max(2, r.label.length * 0.15 + 1, r.value.length * 0.34 + r.unit.length * 0.14 + 1);
  gaugeLayer(ctx, key, o.x * W - halfWidth, o.y * H - s * 1.6, halfWidth * 2, s * 3.2, draw);
}

function drawDial(ctx: Ctx2D, o: Overlay, r: GaugeReading, W: number, H: number) {
  const s = o.size * H;
  const cx = o.x * W, cy = o.y * H, rad = s * 0.46;
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
  ctx.globalAlpha *= r.available ? 1 : 0.55;
  if (o.background !== 'none') {
    noShadow(ctx);
    ctx.fillStyle = rgba(o.bgColor, o.background === 'box' ? Math.max(o.bgOpacity, 0.5) : o.bgOpacity * 0.7);
    ctx.beginPath();
    ctx.arc(cx, cy, s * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.lineCap = 'round';
  ctx.lineWidth = s * 0.07;
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.beginPath();
  ctx.arc(cx, cy, rad * 0.86, a0, a1);
  ctx.stroke();
  const f = Math.max(0.001, Math.min(1, r.fraction)), ae = a0 + (a1 - a0) * f;
  const g = ctx.createConicGradient(a0, cx, cy);
  g.addColorStop(0, rgba(o.accent, 0.45)); g.addColorStop(0.75, o.accent); g.addColorStop(1, o.accent);
  ctx.save();
  ctx.shadowColor = rgba(o.accent, 0.55); ctx.shadowBlur = s * 0.06; ctx.shadowOffsetY = 0;
  ctx.strokeStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, rad * 0.86, a0, ae);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(cx + Math.cos(ae) * rad * 0.86, cy + Math.sin(ae) * rad * 0.86, s * 0.022, 0, Math.PI * 2);
  ctx.fill();
  withShadow(ctx, o, s);
  ctx.fillStyle = o.color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = font(o, s * 0.3, 700);
  ctx.fillText(r.value, cx, cy - s * 0.02);
  ctx.font = font(o, s * 0.11, 600);
  ctx.fillText(r.unit, cx, cy + s * 0.2);
  label(ctx, o, r.label, cx, cy + s * 0.36, s * 0.085);
}

function drawNeedleFace(ctx: Ctx2D, o: Overlay, r: GaugeReading, s: number, cx: number, cy: number) {
  const R = s * 0.46;
  const a0 = Math.PI * 0.75, span = Math.PI * 1.5;
  ctx.globalAlpha *= r.available ? 1 : 0.55;
  const alpha = ctx.globalAlpha;
  if (o.background !== 'none') {
    noShadow(ctx);
    ctx.fillStyle = rgba(o.bgColor, Math.max(0.35, o.bgOpacity));
    ctx.beginPath();
    ctx.arc(cx, cy, s * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  // Ticks: 10 major, 4 minor between.
  const majors = 10;
  ctx.strokeStyle = o.color;
  ctx.fillStyle = o.color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = font(o, s * 0.075, 600);
  for (let i = 0; i <= majors * 5; i++) {
    const a = a0 + (span * i) / (majors * 5);
    const major = i % 5 === 0;
    const r1 = R * (major ? 0.8 : 0.87), r2 = R * 0.95;
    ctx.lineWidth = major ? s * 0.016 : s * 0.007;
    ctx.globalAlpha = alpha * (major ? 1 : 0.6);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    ctx.stroke();
    if (major && i % 10 === 0) {
      const v = (r.max * i) / (majors * 5);
      ctx.fillText(Number.isInteger(v) ? String(v) : v.toFixed(1), cx + Math.cos(a) * R * 0.66, cy + Math.sin(a) * R * 0.66);
    }
  }
  ctx.globalAlpha = alpha;
  // Red zone in the accent colour, fading in.
  const zone = ctx.createConicGradient(a0 + span * 0.78, cx, cy);
  zone.addColorStop(0, rgba(o.accent, 0)); zone.addColorStop(0.04, o.accent); zone.addColorStop(1, o.accent);
  ctx.strokeStyle = zone;
  ctx.lineWidth = s * 0.035;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.975, a0 + span * 0.78, a0 + span);
  ctx.stroke();
}

/** Classic speedometer: ticks, numbers and a needle. */
function drawNeedle(ctx: Ctx2D, o: Overlay, r: GaugeReading, W: number, H: number) {
  const s = o.size * H, cx = o.x * W, cy = o.y * H, R = s * 0.46;
  const a0 = Math.PI * 0.75, span = Math.PI * 1.5;
  const key = JSON.stringify(['needle', s, o.background, o.bgColor, o.bgOpacity, o.color,
    o.accent, o.font, o.italic, r.available, r.max]);
  gaugeLayer(ctx, key, cx - s * 0.55, cy - s * 0.55, s * 1.1, s * 1.1,
    (c) => drawNeedleFace(c, o, r, s, cx, cy));
  ctx.globalAlpha = 1;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Reading and units first, so the needle passes over them.
  noShadow(ctx);
  ctx.fillStyle = o.color;
  ctx.font = font(o, s * 0.17, 700);
  ctx.fillText(r.value, cx, cy + R * 0.5);
  ctx.globalAlpha = 0.78;
  ctx.font = font(o, s * 0.065, 700);
  ctx.fillText(`${r.unit} ${r.label.toUpperCase()}`.trim(), cx, cy + R * 0.74);
  ctx.globalAlpha = 1;
  // Needle: tapered, with a short tail, glowing faintly in the accent colour.
  const a = a0 + span * Math.max(0, Math.min(1, r.fraction));
  const ux = Math.cos(a), uy = Math.sin(a), nx = -uy, ny = ux, wd = s * 0.022;
  ctx.save();
  ctx.shadowColor = rgba(o.accent, 0.6); ctx.shadowBlur = s * 0.04; ctx.shadowOffsetY = 0;
  ctx.fillStyle = o.accent;
  ctx.beginPath();
  ctx.moveTo(cx + ux * R * 0.9, cy + uy * R * 0.9);
  ctx.lineTo(cx + nx * wd, cy + ny * wd);
  ctx.lineTo(cx - ux * R * 0.16 + nx * wd * 0.6, cy - uy * R * 0.16 + ny * wd * 0.6);
  ctx.lineTo(cx - ux * R * 0.16 - nx * wd * 0.6, cy - uy * R * 0.16 - ny * wd * 0.6);
  ctx.lineTo(cx - nx * wd, cy - ny * wd);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  // Hub: a small metal cap.
  const hub = ctx.createRadialGradient(cx - s * 0.015, cy - s * 0.015, 0, cx, cy, s * 0.05);
  hub.addColorStop(0, '#f4f5f7'); hub.addColorStop(0.5, '#8d9299'); hub.addColorStop(1, '#2a2d31');
  ctx.fillStyle = hub;
  ctx.beginPath();
  ctx.arc(cx, cy, s * 0.045, 0, Math.PI * 2);
  ctx.fill();
}

/** Horizontal bar with label and value. */
/** A signed angle gauge (lean, camera tilt): zero at the top, left and right either side. */
function drawLean(ctx: Ctx2D, o: Overlay, r: GaugeReading, W: number, H: number) {
  if (o.style === 'digital') drawLeanDigital(ctx, o, r, W, H);
  else if (o.style === 'bar') drawLeanBar(ctx, o, r, W, H);
  else drawLeanDial(ctx, o, r, W, H);
}

const leanSide = (r: GaugeReading) => (!r.available || !Number.isFinite(r.num) || Math.abs(r.num) < 0.5 ? '' : r.side ?? (r.num > 0 ? 'R' : 'L'));
const leanValue = (r: GaugeReading) => (r.available ? `${r.value}°` : '--');

function drawLeanFoot(ctx: Ctx2D, o: Overlay, r: GaugeReading, x: number, y: number, px: number) {
  if (!r.footnote) return;
  noShadow(ctx);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = font(o, px, 600);
  ctx.fillStyle = rgba(o.color, 0.7);
  ctx.fillText(r.footnote, x, y);
}

function drawLeanDial(ctx: Ctx2D, o: Overlay, r: GaugeReading, W: number, H: number) {
  const s = o.size * H, cx = o.x * W, cy = o.y * H, R = s * 0.46;
  const a0 = Math.PI * 0.75, span = Math.PI * 1.5, mid = a0 + span / 2;
  ctx.save();
  ctx.globalAlpha *= r.available ? 1 : 0.55;
  const alpha = ctx.globalAlpha;
  if (o.background !== 'none' && o.bgOpacity > 0) {
    noShadow(ctx);
    ctx.fillStyle = rgba(o.bgColor, o.background === 'box' ? Math.max(o.bgOpacity, 0.5) : o.bgOpacity * 0.75);
    ctx.beginPath();
    ctx.arc(cx, cy, s * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.lineCap = 'round';
  ctx.lineWidth = s * 0.065;
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.86, a0, a0 + span);
  ctx.stroke();
  // Ticks, with only the ends and the middle labelled: a lean gauge is read by the needle, not the numbers.
  ctx.strokeStyle = rgba(o.color, 0.55);
  ctx.fillStyle = rgba(o.color, 0.8);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = font(o, s * 0.075, 600);
  for (let i = 0; i <= 8; i++) {
    const a = a0 + (span * i) / 8;
    const major = i % 4 === 0;
    ctx.lineWidth = major ? s * 0.016 : s * 0.007;
    ctx.globalAlpha = alpha * (major ? 1 : 0.6);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * R * (major ? 0.78 : 0.84), cy + Math.sin(a) * R * (major ? 0.78 : 0.84));
    ctx.lineTo(cx + Math.cos(a) * R * 0.92, cy + Math.sin(a) * R * 0.92);
    ctx.stroke();
    if (major) ctx.fillText(i === 4 ? '0' : `${i === 0 ? '-' : '+'}${Math.round(r.max)}`, cx + Math.cos(a) * R * 0.66, cy + Math.sin(a) * R * 0.66);
  }
  ctx.globalAlpha = alpha;
  // The zero mark.
  ctx.strokeStyle = o.accent;
  ctx.lineWidth = s * 0.014;
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(mid) * R * 0.74, cy + Math.sin(mid) * R * 0.74);
  ctx.lineTo(cx + Math.cos(mid) * R * 0.94, cy + Math.sin(mid) * R * 0.94);
  ctx.stroke();
  // The lean itself: a bright arc from zero to the current angle.
  if (r.available) {
    const f = Math.min(1, Math.max(0, r.fraction));
    const ae = a0 + span * f;
    ctx.save();
    ctx.shadowColor = rgba(o.accent, 0.55);
    ctx.shadowBlur = s * 0.06;
    ctx.strokeStyle = o.accent;
    ctx.lineWidth = s * 0.06;
    ctx.beginPath();
    if (ae >= mid) ctx.arc(cx, cy, R * 0.86, mid, ae);
    else ctx.arc(cx, cy, R * 0.86, ae, mid);
    ctx.stroke();
    ctx.restore();
  }
  withShadow(ctx, o, s);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = o.accent;
  ctx.font = font(o, s * 0.13, 800);
  const side = leanSide(r);
  if (side) ctx.fillText(side, cx, cy - s * 0.2);
  ctx.fillStyle = o.color;
  ctx.font = font(o, s * 0.32, 800);
  ctx.fillText(leanValue(r), cx, cy + s * 0.04);
  noShadow(ctx);
  ctx.font = font(o, s * 0.085, 700);
  ctx.fillStyle = rgba(o.color, 0.78);
  ctx.fillText(r.label.toUpperCase(), cx, cy + s * 0.33);
  drawLeanFoot(ctx, o, r, cx, cy + s * 0.45, s * 0.067);
  ctx.restore();
}

function drawLeanDigital(ctx: Ctx2D, o: Overlay, r: GaugeReading, W: number, H: number) {
  const s = o.size * H, cx = o.x * W, cy = o.y * H;
  ctx.save();
  ctx.globalAlpha *= r.available ? 1 : 0.55;
  if (o.background === 'box') panel(ctx, o, cx - s * 1.1, cy - s * 0.6, s * 2.2, s * 1.2, s * 0.18);
  withShadow(ctx, o, s);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = o.color;
  ctx.font = font(o, s * 0.2, 700);
  ctx.fillText(r.label.toUpperCase(), cx, cy - s * 0.28);
  ctx.font = font(o, s * 0.6, 800);
  const value = leanValue(r);
  ctx.fillText(value, cx, cy + s * 0.12);
  const side = leanSide(r);
  if (side) {
    const vw = ctx.measureText(value).width;
    ctx.font = font(o, s * 0.2, 800);
    ctx.fillStyle = o.accent;
    ctx.fillText(side, cx + Math.max(s * 0.34, vw / 2 + s * 0.12), cy + s * 0.12);
  }
  drawLeanFoot(ctx, o, r, cx, cy + s * 0.43, s * 0.075);
  ctx.restore();
}

function drawLeanBar(ctx: Ctx2D, o: Overlay, r: GaugeReading, W: number, H: number) {
  const s = o.size * H, w = s * 3.2, h = s * 0.9;
  const x0 = o.x * W - w / 2, y0 = o.y * H - h / 2;
  panel(ctx, o, x0, y0, w, h, s * 0.14);
  ctx.save();
  ctx.globalAlpha *= r.available ? 1 : 0.55;
  const pad = s * 0.18;
  withShadow(ctx, o, s);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  label(ctx, o, r.label, x0 + pad, y0 + pad + s * 0.16, s * 0.17);
  ctx.textAlign = 'right';
  ctx.font = font(o, s * 0.28, 700);
  ctx.fillStyle = o.color;
  const side = leanSide(r);
  ctx.fillText(`${leanValue(r)}${side ? ` ${side}` : ''}`, x0 + w - pad, y0 + pad + s * 0.22);
  noShadow(ctx);
  const by = y0 + h - pad - s * 0.16, bw = w - pad * 2, bh = s * 0.16;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  roundRect(ctx, x0 + pad, by, bw, bh, bh / 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = Math.max(1, s * 0.01);
  ctx.stroke();
  const mid = x0 + pad + bw / 2;
  if (r.available) {
    const f = Math.min(1, Math.max(0, r.fraction));
    const x = x0 + pad + bw * f;
    const left = Math.min(mid, x), right = Math.max(mid, x);
    ctx.save();
    ctx.shadowColor = rgba(o.accent, 0.5);
    ctx.shadowBlur = s * 0.06;
    ctx.fillStyle = o.accent;
    roundRect(ctx, left, by, Math.max(bh, right - left), bh, bh / 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.lineWidth = Math.max(1, s * 0.012);
  ctx.beginPath();
  ctx.moveTo(mid, by - s * 0.02);
  ctx.lineTo(mid, by + bh + s * 0.02);
  ctx.stroke();
  drawLeanFoot(ctx, o, r, x0 + w / 2, y0 + h - s * 0.04, s * 0.06);
  ctx.restore();
}

function drawBar(ctx: Ctx2D, o: Overlay, r: GaugeReading, W: number, H: number) {
  const s = o.size * H;
  const w = s * 3.2, h = s * 0.9;
  const x0 = o.x * W - w / 2, y0 = o.y * H - h / 2;
  panel(ctx, o, x0, y0, w, h, s * 0.14);
  ctx.globalAlpha *= r.available ? 1 : 0.55;
  const pad = s * 0.18;
  withShadow(ctx, o, s);
  ctx.fillStyle = o.color;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  label(ctx, o, r.label, x0 + pad, y0 + pad + s * 0.16, s * 0.17);
  ctx.textAlign = 'right';
  ctx.font = font(o, s * 0.3, 700);
  ctx.fillText(`${r.value}${r.unit ? ` ${r.unit}` : ''}`, x0 + w - pad, y0 + pad + s * 0.22);
  noShadow(ctx);
  const by = y0 + h - pad - s * 0.16, bw = w - pad * 2, bh = s * 0.16;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  roundRect(ctx, x0 + pad, by, bw, bh, bh / 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = Math.max(1, s * 0.01);
  ctx.stroke();
  const fw = Math.max(bh, bw * Math.max(0, Math.min(1, r.fraction)));
  const g = ctx.createLinearGradient(x0 + pad, 0, x0 + pad + bw, 0);
  g.addColorStop(0, rgba(o.accent, 0.55));
  g.addColorStop(1, o.accent);
  ctx.save();
  ctx.shadowColor = rgba(o.accent, 0.5); ctx.shadowBlur = s * 0.06;
  ctx.fillStyle = g;
  roundRect(ctx, x0 + pad, by, fw, bh, bh / 2);
  ctx.fill();
  ctx.restore();
  // Gloss along the top of the fill.
  const gl = ctx.createLinearGradient(0, by, 0, by + bh);
  gl.addColorStop(0, 'rgba(255,255,255,0.45)'); gl.addColorStop(0.5, 'rgba(255,255,255,0.05)'); gl.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gl;
  roundRect(ctx, x0 + pad, by, fw, bh, bh / 2);
  ctx.fill();
}

// Keep recent grid samples for each graph. A different source, unit or grid spacing needs
// new samples, and partially analyzed sound can still change behind the playhead.
const graphCache = new WeakMap<Overlay, {
  source: TelemetrySeries | Float32Array; count: number; units: Overlay['units'];
  bins: Map<number, number>; profile?: GraphPoint[];
}>();

function graphData(o: Overlay, source: TelemetrySeries | Float32Array, count: number) {
  const previous = graphCache.get(o);
  if (previous?.source === source && previous.count === count && previous.units === o.units) return previous;
  const data = { source, count, units: o.units, bins: new Map<number, number>(), profile: undefined as GraphPoint[] | undefined };
  graphCache.set(o, data);
  return data;
}

/** Line graph: the last 10 s (speed / G-force) or the whole file (altitude profile). */
function drawGraph(ctx: Ctx2D, o: Overlay, r: GaugeReading, tl: Timeline, T: number, W: number, H: number, owner: Overlay) {
  const s = o.size * H;
  const w = s * 3.2, h = s * 1.2;
  const x0 = o.x * W - w / 2, y0 = o.y * H - h / 2;
  panel(ctx, o, x0, y0, w, h, s * 0.14);
  const src = telemetryAt(tl, T, o);
  const sound = o.kind === 'sound' ? (forced ? { path: '', mediaUs: src?.mediaUs ?? 0 } : (() => { const g = gaugeSource(tl, T, o); return g ? { path: g.clip.mediaPath, mediaUs: g.mediaUs } : null; })()) : null;
  const tm = src?.t;
  const pad = s * 0.14;
  ctx.globalAlpha *= r.available ? 1 : 0.55;
  withShadow(ctx, o, s);
  ctx.fillStyle = o.color;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  label(ctx, o, r.label, x0 + pad, y0 + pad + s * 0.12, s * 0.15);
  ctx.textAlign = 'right';
  ctx.font = font(o, s * 0.26, 700);
  ctx.fillText(`${r.value}${r.unit ? ` ${r.unit}` : ''}`, x0 + w - pad, y0 + pad + s * 0.2);
  noShadow(ctx);
  if (!r.available) return;
  if (o.kind === 'sound') { if (sound) drawGraphLine(ctx, o, r, (x) => (forced ? 62 + 14 * Math.sin(x / 400_000) + 6 * Math.sin(x / 90_000) : soundLevelAt(sound.path, x)), sound.mediaUs, 0, x0, y0, w, h, s, pad, sound.path, owner); return; }
  if (!tm || !src) return;
  const range = o.kind === 'gforce' ? tm.accelRange : tm.gpsRange;
  if (!range) return;
  const profile = o.kind === 'altitude';
  const gx = x0 + pad, gy = y0 + pad + s * 0.32, gw = w - pad * 2, gh = h - pad * 2 - s * 0.32;
  // About one point per 3 pixels. Scrolling graphs use a grid fixed in time so the line slides
  // without wobbling; the profile is the whole file and doesn't move.
  const N = Math.max(40, Math.min(240, Math.round(gw / 3)));
  const f = (x: number) => toDisplay(o, rawAt(o, tm, x));
  const SPAN = 10_000_000;
  const data = graphData(owner, tm, N);
  const pts = profile
    ? data.profile ??= Array.from({ length: N + 1 }, (_, i) => ({ x: i / N, v: f(range[0] + ((range[1] - range[0]) * i) / N) })).filter((p) => Number.isFinite(p.v))
    : scrollingGraph(f, src.mediaUs, SPAN, N, range[0], data.bins);
  if (pts.length < 2) return;
  let lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v));
  if (o.kind === 'speed' || o.kind === 'gforce') { lo = 0; hi = Math.max(hi, r.max); }
  if (hi - lo < 1e-6) hi = lo + 1;
  const P = (x: number, v: number) => [gx + gw * x, gy + gh - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * gh] as const;
  const g = ctx.createLinearGradient(0, gy, 0, gy + gh);
  g.addColorStop(0, rgba(o.accent, 0.55));
  g.addColorStop(1, rgba(o.accent, 0));
  // Clipped to the graph area: points slide in from the left edge.
  ctx.save();
  ctx.beginPath();
  ctx.rect(gx, gy - gh, gw, gh * 2);
  ctx.clip();
  const first = pts[0]!, last = pts[pts.length - 1]!;
  ctx.beginPath();
  ctx.moveTo(P(first.x, lo)[0], gy + gh);
  pts.forEach((p) => ctx.lineTo(...P(p.x, p.v)));
  ctx.lineTo(P(last.x, lo)[0], gy + gh);
  ctx.closePath();
  ctx.fillStyle = g;
  ctx.fill();
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(...P(p.x, p.v)) : ctx.moveTo(...P(p.x, p.v))));
  ctx.strokeStyle = o.accent;
  ctx.lineWidth = Math.max(1.5, s * 0.025);
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
  // Where we are: the right edge for scrolling graphs, a marker on the profile.
  const [mx, my] = profile ? P((src.mediaUs - range[0]) / Math.max(1, range[1] - range[0]), f(src.mediaUs)) : P(1, last.v);
  ctx.fillStyle = o.color;
  ctx.beginPath();
  ctx.arc(mx, my, Math.max(2.5, s * 0.045), 0, Math.PI * 2);
  ctx.fill();
}

/** A scrolling line graph of any reading (the last 10 s up to `now`), in the graph area of a panel. */
function drawGraphLine(ctx: Ctx2D, o: Overlay, r: GaugeReading, f: (t: number) => number, now: number, from: number, x0: number, y0: number, w: number, h: number, s: number, pad: number, path: string, owner: Overlay) {
  const gx = x0 + pad, gy = y0 + pad + s * 0.32, gw = w - pad * 2, gh = h - pad * 2 - s * 0.32;
  const N = Math.max(40, Math.min(240, Math.round(gw / 3)));
  const levels = forced ? null : completeSoundLevels(path);
  const bins = levels ? graphData(owner, levels, N).bins : undefined;
  const pts = scrollingGraph(f, now, 10_000_000, N, from, bins);
  if (pts.length < 2) return;
  const lo = SOUND_SCALE[0], hi = r.max;
  const P = (x: number, v: number) => [gx + gw * x, gy + gh - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * gh] as const;
  const g = ctx.createLinearGradient(0, gy, 0, gy + gh);
  g.addColorStop(0, rgba(o.accent, 0.55));
  g.addColorStop(1, rgba(o.accent, 0));
  ctx.save();
  ctx.beginPath();
  ctx.rect(gx, gy - gh, gw, gh * 2);
  ctx.clip();
  const first = pts[0]!, last = pts[pts.length - 1]!;
  ctx.beginPath();
  ctx.moveTo(P(first.x, lo)[0], gy + gh);
  pts.forEach((p) => ctx.lineTo(...P(p.x, p.v)));
  ctx.lineTo(P(last.x, lo)[0], gy + gh);
  ctx.closePath();
  ctx.fillStyle = g;
  ctx.fill();
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(...P(p.x, p.v)) : ctx.moveTo(...P(p.x, p.v))));
  ctx.strokeStyle = o.accent;
  ctx.lineWidth = Math.max(1.5, s * 0.025);
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
  const [mx, my] = P(1, last.v);
  ctx.fillStyle = o.color;
  ctx.beginPath();
  ctx.arc(mx, my, Math.max(2.5, s * 0.045), 0, Math.PI * 2);
  ctx.fill();
}

type RoutePoint = { x: number; y: number };
let nextRouteId = 0;

class GaugeRoute {
  readonly id = ++nextRouteId;
  readonly full: Path2D;
  private prefix = new Path2D();
  private end = -1;

  constructor(private readonly points: RoutePoint[]) {
    this.full = new Path2D();
    const first = points[0]!;
    this.full.moveTo(first.x, first.y);
    for (let i = 1; i < points.length; i++) this.full.lineTo(points[i]!.x, points[i]!.y);
  }

  progress(index: number, dot: RoutePoint | null) {
    const end = Math.max(0, Math.min(index, this.points.length - 1));
    if (end < this.end) {
      this.prefix = new Path2D();
      this.end = -1;
    }
    for (let i = this.end + 1; i <= end; i++) {
      const p = this.points[i]!;
      if (i === 0) this.prefix.moveTo(p.x, p.y);
      else this.prefix.lineTo(p.x, p.y);
    }
    this.end = end;
    if (!dot) return this.prefix;
    const path = new Path2D(this.prefix);
    path.lineTo(dot.x, dot.y);
    return path;
  }
}

const mapGeometry = new WeakMap<TelemetrySeries, Map<string, ReturnType<typeof makeMapGeometry>>>();

function makeMapGeometry(tm: TelemetrySeries, s: number, round: boolean, basemap: NonNullable<Overlay['basemap']>) {
  const pad = s * (round ? 0.2 : 0.1), inner = s - pad * 2;
  const flatPoint = (p: RoutePoint) => ({ x: pad + p.x * inner, y: pad + p.y * inner });
  const view = basemap === 'trails' ? trailViewFor(tm.geo, s)
    : basemap === 'satellite' ? mapView(tm.geo, s, round ? 0.18 : 0.08) : null;
  return {
    flatPoint, flat: new GaugeRoute(tm.track.map(flatPoint)), view,
    projected: view ? new GaugeRoute(tm.geo.map((p) => project(view, p))) : null,
    tiles: view && basemap === 'satellite' ? visibleTiles(view) : [],
  };
}

function gaugeMapGeometry(tm: TelemetrySeries, s: number, round: boolean, basemap: NonNullable<Overlay['basemap']>) {
  let sizes = mapGeometry.get(tm);
  if (!sizes) mapGeometry.set(tm, sizes = new Map());
  const key = `${s}|${round}|${basemap}`;
  let geometry = sizes.get(key);
  if (!geometry) {
    if (sizes.size >= 4) sizes.delete(sizes.keys().next().value!);
    geometry = makeMapGeometry(tm, s, round, basemap);
    sizes.set(key, geometry);
  }
  return geometry;
}

function drawMap(ctx: Ctx2D, o: Overlay, tl: Timeline, T: number, W: number, H: number) {
  const s = o.size * H;
  const x0 = o.x * W - s / 2, y0 = o.y * H - s / 2;
  const round = o.style === 'round';
  const basemap = o.basemap ?? 'satellite';
  ctx.save();
  ctx.beginPath();
  if (round) ctx.arc(o.x * W, o.y * H, s / 2, 0, Math.PI * 2);
  else ctx.roundRect(x0, y0, s, s, s * 0.08);
  if (o.background !== 'none') {
    ctx.fillStyle = rgba(o.bgColor, o.bgOpacity);
    ctx.fill();
  }
  ctx.clip();
  const src = telemetryAt(tl, T, o);
  const tm = src?.t;
  if (!tm?.hasGps || tm.track.length < 2) {
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = font(o, s * 0.08, 600);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('No GPS', o.x * W, o.y * H);
    ctx.restore();
    return;
  }
  const { flatPoint, flat, view, projected, tiles } = gaugeMapGeometry(tm, s, round, basemap);
  ctx.translate(x0, y0);
  let drewMap = false;
  if (view && basemap === 'trails') {
    const picture = trailImage(tm.geo, s);
    if (picture) {
      ctx.drawImage(picture, 0, 0, s, s);
      drewMap = true;
    }
  } else if (view && basemap === 'satellite') {
    void warmTiles('satellite', tiles);
    for (const tile of tiles) {
      const bmp = getTile('satellite', tile);
      if (bmp) {
        ctx.drawImage(bmp, tile.dx, tile.dy, TILE_PX, TILE_PX);
        drewMap = true;
      }
    }
    if (drewMap) {
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(0, 0, s, s);
    }
  }
  const onMap = view && projected && drewMap;
  const route = onMap ? projected : flat;
  const mediaUs = src!.mediaUs;
  const position = onMap ? tm.latLonAt(mediaUs) : null;
  const flatPosition = onMap ? null : tm.positionAt(mediaUs);
  const dot = position && view ? project(view, position) : flatPosition ? flatPoint(flatPosition) : null;
  const lw = Math.max(1.5, s * 0.02);
  const stroke = (c: Ctx2D, path: Path2D, color: string, width: number) => {
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke(path);
  };
  gaugeLayer(ctx, `route|${route.id}|${o.color}|${onMap}`, 0, 0, s, s, (c) => {
    if (onMap) stroke(c, route.full, 'rgba(0,0,0,0.45)', lw * 2.4);
    stroke(c, route.full, rgba(o.color, onMap ? 0.72 : 0.35), onMap ? lw : Math.max(1.5, s * 0.018));
  });
  const progress = route.progress(tm.trackIndexAt(mediaUs), dot);
  if (onMap) stroke(ctx, progress, 'rgba(0,0,0,0.45)', lw * 2.6);
  stroke(ctx, progress, o.accent, onMap ? lw * 1.35 : Math.max(2, s * 0.028));
  if (dot) {
    ctx.fillStyle = o.color;
    ctx.strokeStyle = o.accent;
    ctx.lineWidth = Math.max(1.5, s * 0.016);
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, Math.max(3, s * 0.04), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  if (onMap) mapCredit(ctx, o, basemap === 'trails' ? 'trails' : 'satellite', 0, 0, s, round);
  ctx.restore();
}

/** The small print the map services ask for, on the map's bottom edge (round gauges: above it). */
function mapCredit(ctx: Ctx2D, o: Overlay, kind: 'satellite' | 'trails', x0: number, y0: number, s: number, round: boolean) {
  const size = Math.max(6, s * 0.03);
  ctx.save();
  ctx.font = font(o, size, 500);
  ctx.textAlign = round ? 'center' : 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.shadowColor = 'rgba(0,0,0,0.9)';
  ctx.shadowBlur = Math.max(2, size * 0.7);
  ctx.fillText(BASEMAP_CREDIT[kind], round ? x0 + s / 2 : x0 + s * 0.97, y0 + s * (round ? 0.86 : 0.985));
  ctx.restore();
}

const SPECTRUM_DIRECTIONS = Array.from({ length: BANDS * 2 }, (_, k) => {
  const angle = -Math.PI / 2 + ((k + 0.5) / (BANDS * 2)) * Math.PI * 2;
  return { x: Math.cos(angle), y: Math.sin(angle) };
});

/** A sound spectrum: band levels (0–1) and peak caps, in one of five looks. */
function drawSpectrum(ctx: Ctx2D, o: Overlay, tl: Timeline, T: number, W: number, H: number) {
  let levels: { bars: Float32Array; peaks: Float32Array };
  if (forced) levels = sampleBars(forced.mediaUs);
  else {
    const src = spectrumSource(tl, T, o);
    levels = barsAt(src ? spectrumColumns(src.path, src.music, src.mediaUs) : null, src?.mediaUs ?? 0);
  }
  const { bars, peaks } = levels;
  const b = overlayBox(o, W, H), s = o.size * H;
  const round = o.style === 'radial';
  panel(ctx, o, b.x, b.y, b.w, b.h, round ? b.w / 2 : s * 0.12);
  const pad = round ? 0 : s * 0.1;
  const x0 = b.x + pad, y0 = b.y + pad, w = b.w - pad * 2, h = b.h - pad * 2;
  const n = BANDS, gap = 0.28, bw = w / n;
  /** Accent at the base, the text colour at the tips. */
  const grad = (top: number, base: number) => { const g = ctx.createLinearGradient(0, base, 0, top); g.addColorStop(0, o.accent); g.addColorStop(0.55, o.accent); g.addColorStop(1, o.color); return g; };
  withShadow(ctx, o, s * 0.6);
  // (Shapes of one colour go in one path, filled once: a shadow is blurred per fill, and 32 or more
  // blurs a picture made playback with the gauge stutter.)
  switch (o.style) {
    case 'mirror': {
      const mid = y0 + h / 2;
      const mg = ctx.createLinearGradient(0, y0, 0, y0 + h);
      mg.addColorStop(0, o.color); mg.addColorStop(0.5, o.accent); mg.addColorStop(1, o.color);
      ctx.fillStyle = mg;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const v = Math.max(0.02, bars[i]!) * (h / 2);
        ctx.roundRect(x0 + i * bw + (bw * gap) / 2, mid - v, bw * (1 - gap), v * 2, Math.min(bw * 0.3, v));
      }
      ctx.fill();
      break;
    }
    case 'radial': {
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2, r0 = b.w * 0.22, len = b.w * 0.26;
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1.5, ((2 * Math.PI * r0) / (n * 2)) * 0.75);
      // Each band twice, mirrored left and right, so the ring is whole. Low bands in the accent.
      for (const low of [true, false]) {
        ctx.strokeStyle = low ? o.accent : o.color;
        ctx.beginPath();
        for (let k = 0; k < n * 2; k++) {
          const i = k < n ? k : 2 * n - 1 - k;
          if (i / n < 0.5 !== low) continue;
          const { x, y } = SPECTRUM_DIRECTIONS[k]!;
          const v = r0 + Math.max(0.04, bars[i]!) * len;
          ctx.moveTo(cx + x * r0, cy + y * r0); ctx.lineTo(cx + x * v, cy + y * v);
        }
        ctx.stroke();
      }
      ctx.fillStyle = o.accent;
      ctx.globalAlpha *= 0.35;
      ctx.beginPath(); ctx.arc(cx, cy, r0 * (0.7 + 0.3 * (bars[0]! + bars[1]!) / 2), 0, Math.PI * 2); ctx.fill();
      break;
    }
    case 'wave': {
      const pts = Array.from(bars, (v, i) => [x0 + (i + 0.5) * bw, y0 + h - Math.max(0.02, v) * h] as const);
      ctx.beginPath();
      ctx.moveTo(x0, y0 + h);
      ctx.lineTo(x0, pts[0]![1]);
      for (let i = 0; i < pts.length - 1; i++) { const [ax, ay] = pts[i]!, [bx, by] = pts[i + 1]!; ctx.quadraticCurveTo(ax, ay, (ax + bx) / 2, (ay + by) / 2); }
      ctx.lineTo(x0 + w, pts[pts.length - 1]![1]);
      ctx.lineTo(x0 + w, y0 + h);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, y0, 0, y0 + h);
      g.addColorStop(0, rgba(o.accent, 0.85)); g.addColorStop(1, rgba(o.accent, 0.1));
      ctx.fillStyle = g; ctx.fill();
      // The outline along the top only.
      ctx.beginPath();
      ctx.moveTo(x0, pts[0]![1]);
      for (let i = 0; i < pts.length - 1; i++) { const [ax, ay] = pts[i]!, [bx, by] = pts[i + 1]!; ctx.quadraticCurveTo(ax, ay, (ax + bx) / 2, (ay + by) / 2); }
      ctx.lineTo(x0 + w, pts[pts.length - 1]![1]);
      ctx.strokeStyle = o.color; ctx.lineWidth = Math.max(1.5, s * 0.025); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.stroke();
      break;
    }
    case 'leds': {
      const rows = 12, rh = h / rows, alpha = ctx.globalAlpha;
      // Compute each band's lit rows once, then draw the LED cells in six batches.
      const litRows = Array.from(bars, (v, i) => {
        const top = Math.max(1, Math.round(v * rows));
        const peak = Math.min(rows - 1, Math.round(peaks[i]! * rows) - 1);
        return { top, peak };
      });
      for (const [lo, hi, colour] of [[0, rows - 5, '#30d158'], [rows - 5, rows - 2, '#ffd60a'], [rows - 2, rows, '#ff453a']] as const) {
        for (const lit of [true, false]) {
          ctx.fillStyle = colour;
          ctx.globalAlpha = alpha * (lit ? 1 : 0.13);
          ctx.beginPath();
          for (let i = 0; i < n; i++) {
            const x = x0 + i * bw + (bw * gap) / 2;
            const { top, peak } = litRows[i]!;
            for (let k = lo; k < hi; k++) {
              if ((k < top || k === peak) === lit) ctx.rect(x, y0 + h - (k + 1) * rh + rh * 0.15, bw * (1 - gap), rh * 0.7);
            }
          }
          ctx.fill();
        }
      }
      ctx.globalAlpha = alpha;
      break;
    }
    default: {
      // Bars, with peak caps.
      ctx.fillStyle = grad(y0, y0 + h);
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const v = Math.max(0.02, bars[i]!) * h;
        ctx.roundRect(x0 + i * bw + (bw * gap) / 2, y0 + h - v, bw * (1 - gap), v, Math.min(bw * 0.25, v / 2));
      }
      ctx.fill();
      ctx.fillStyle = o.color;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const py = y0 + h - Math.max(0.02, peaks[i]!) * h - s * 0.035;
        ctx.rect(x0 + i * bw + (bw * gap) / 2, py, bw * (1 - gap), Math.max(1, s * 0.022));
      }
      ctx.fill();
    }
  }
  noShadow(ctx);
}

/** One gauge, in its design. */
function drawGauge(ctx: Ctx2D, o: Overlay, tl: Timeline, T: number, W: number, H: number) {
  const r = o.kind === 'map' || o.kind === 'spectrum' ? null : gaugeReading(o, tl, T);
  const plain = (oo: Overlay) => {
    if (oo.kind === 'map') drawMap(ctx, oo, tl, T, W, H);
    else if (oo.kind === 'spectrum') drawSpectrum(ctx, oo, tl, T, W, H);
    else if (oo.kind === 'lean' || oo.kind === 'tilt') drawLean(ctx, oo, r!, W, H);
    else if (drawDesigned({ ctx, o: oo, r: r!, W, H, around: (dt) => gaugeReading(oo, tl, T + dt).num })) return;
    else if (isRound(oo) && oo.style === 'needle') drawNeedle(ctx, oo, r!, W, H);
    else if (isRound(oo)) drawDial(ctx, oo, r!, W, H);
    else if (oo.style === 'bar') drawBar(ctx, oo, r!, W, H);
    else if (oo.style === 'graph') drawGraph(ctx, oo, r!, tl, T, W, H, o);
    else drawDigitalLayer(ctx, oo, r!, W, H, o);
  };
  if (o.design === 'carbon') {
    // The carbon panel, then the gauge on it without its own background.
    const b = overlayBox(o, W, H), round = (o.kind === 'map' && o.style === 'round') || (o.kind === 'spectrum' && o.style === 'radial') || isRound(o);
    const pad = round ? 0 : o.size * H * 0.04;
    carbonPanel(ctx, o, b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2, round);
    plain({ ...o, background: o.kind === 'map' ? 'none' : 'shadow', bgOpacity: 0 });
  } else if (o.design === 'neon') {
    // A blurred copy underneath makes the lines and numbers glow.
    ctx.save();
    ctx.filter = `blur(${Math.max(1, o.size * H * 0.05).toFixed(1)}px)`;
    ctx.globalAlpha *= 0.9;
    plain({ ...o, background: 'none', bgOpacity: 0 });
    ctx.restore();
    plain(o);
  } else plain(o);
}

let sample: TelemetrySeries | null = null;
/** A made-up ride (a loop with a jump at 5 s) for previews of gauge looks. */
function sampleRide(): TelemetrySeries {
  if (sample) return sample;
  const gps = Array.from({ length: 121 }, (_, i) => {
    const a = (i / 120) * Math.PI * 2;
    return { t: i * 100_000, lat: 46.2 + 0.0004 * Math.sin(a), lon: 7.3 + 0.0006 * Math.cos(a) * (1 + 0.3 * Math.sin(a * 3)), alt: 520 + 8 * Math.sin(a * 2), speed: 9 + 3 * Math.sin(a * 2.2), fix: 3 };
  });
  const accl = Array.from({ length: 600 }, (_, i) => {
    const t = i * 20_000, air = t >= 5e6 && t < 5.84e6, land = t >= 5.84e6 && t < 6e6;
    const g = air ? 0.08 : land ? 3.4 : 1 + 0.5 * Math.sin(i / 9) + 0.2 * Math.sin(i / 2.3);
    return { t, v: [0, 0, g * 9.80665] as [number, number, number] };
  });
  const grav = Array.from({ length: 600 }, (_, i) => {
    const t = i * 20_000;
    const roll = ((20 * Math.sin(t / 3e6) + 8 * Math.sin(t / 700_000)) * Math.PI) / 180;
    return { t, v: [Math.sin(roll), Math.cos(roll), 0] as [number, number, number] };
  });
  return (sample = new TelemetrySeries(gps, accl, grav));
}
const PREVIEW_TL = { clips: [], overlays: [], audio: [] } as unknown as Timeline;
/** Draws a gauge with sample readings (look pickers, the tour). */
export function drawGaugePreview(ctx: Ctx2D, o: Overlay, W: number, H: number) {
  forced = { t: sampleRide(), mediaUs: 7.2e6 };
  try { ctx.save(); drawGauge(ctx, o, PREVIEW_TL, 83.4e6, W, H); ctx.restore(); } finally { forced = null; }
}

/** Draws every overlay visible at timeline time T. */
export function drawOverlays(ctx: Ctx2D, W: number, H: number, tl: Timeline, T: number, selectedId?: string | null) {
  for (const o of tl.overlays) {
    const st = overlayState(o, T);
    if (!st) continue;
    if (o.kind === 'text' && o.title) {
      drawTitle(ctx, { ...o, text: fillTokens(o.text, o, tl, T), subtitle: fillTokens(o.subtitle ?? '', o, tl, T) }, W, H, T);
      if (o.id === selectedId) outline(ctx, overlayBox(o, W, H));
      continue;
    }
    ctx.save();
    ctx.globalAlpha = st.alpha;
    const cx = o.x * W, cy = o.y * H;
    ctx.translate(cx, cy + st.dy * H);
    ctx.scale(st.scale, st.scale);
    ctx.translate(-cx, -cy);
    if (o.kind === 'text' && o.path) drawTextOnPath(ctx, { ...o, text: fillTokens(o.text, o, tl, T) }, W, H, st.reveal);
    else if (o.kind === 'text') drawText(ctx, { ...o, text: fillTokens(o.text, o, tl, T) }, W, H, st.reveal);
    else drawGauge(ctx, o, tl, T, W, H);
    ctx.restore();
    if (o.id === selectedId) outline(ctx, overlayBox(o, W, H));
  }
}

/** The dashed outline round the selected overlay. */
function outline(ctx: Ctx2D, b: { x: number; y: number; w: number; h: number }) {
  ctx.save();
  ctx.strokeStyle = '#3d8bfd';
  ctx.setLineDash([6, 4]);
  ctx.lineWidth = 1.5;
  ctx.strokeRect(b.x, b.y, b.w, b.h);
  ctx.restore();
}

/** Topmost overlay under a point (pixels), for click-to-select on the preview. */
export function hitOverlay(tl: Timeline, T: number, W: number, H: number, px: number, py: number): Overlay | null {
  for (let i = tl.overlays.length - 1; i >= 0; i--) {
    const o = tl.overlays[i]!;
    if (!overlayState(o, T)) continue;
    const b = overlayBox(o, W, H);
    if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return o;
  }
  return null;
}

/** Transition movement of a whole main-row layer (about the frame's centre). */
function withTransition(ctx: Ctx2D, W: number, H: number, x: LayerXf, draw: () => void) {
  if (x.alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha *= x.alpha;
  if (x.blur > 0.0005) ctx.filter = `blur(${(x.blur * W).toFixed(1)}px)`;
  ctx.translate(W / 2 + x.dx * W, H / 2 + x.dy * H);
  if (x.rotate) ctx.rotate((x.rotate * Math.PI) / 180);
  if (x.scale !== 1) ctx.scale(x.scale, x.scale);
  ctx.translate(-W / 2, -H / 2);
  draw();
  ctx.restore();
}

/** Pixel sizes of a placed layer's frame: corner radius, border and shadow (shared with the preview). */
export function placedStyle(xf: Transform, W: number, H: number) {
  const r = shownRect(xf);
  const w = r.w * W, h = r.h * H;
  const s = xf.shadow;
  return {
    rect: { x: r.x * W, y: r.y * H, w, h },
    radius: xf.radius * Math.min(w, h),
    border: xf.border * H,
    shadow: s > 0.001 ? { blur: 0.05 * H * s, dy: 0.015 * H * s, alpha: Math.min(0.85, 0.65 * s) } : null,
  };
}

/** Adds a rectangle (rounded when r > 0) to the current path. */
function rectPath(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number) {
  if (r > 0.01) ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
  else ctx.rect(x, y, w, h);
}

/** Draws one clip's picture (the size of the frame) where its transform puts it. */
export function drawPlaced(ctx: Ctx2D, W: number, H: number, src: CanvasImageSource & { width: number; height: number }, xf: Transform | undefined) {
  if (isIdentityXf(xf)) { ctx.drawImage(src, 0, 0, W, H); return; }
  const x = xf!;
  if (x.opacity <= 0.001) return;
  const st = placedStyle(x, W, H);
  const { w, h } = st.rect;
  if (w < 0.5 || h < 0.5) return;
  ctx.save();
  ctx.globalAlpha *= x.opacity;
  ctx.translate(st.rect.x + w / 2, st.rect.y + h / 2);
  if (x.rotate) ctx.rotate((x.rotate * Math.PI) / 180);
  const b = st.border, outerR = st.radius > 0.01 ? st.radius + b : 0;
  if (st.shadow) {
    // Only outside the picture (as a CSS box shadow): a see-through picture shows no shadow under it.
    ctx.save();
    ctx.beginPath();
    ctx.rect(-W * 4, -H * 4, W * 8, H * 8);
    rectPath(ctx, -w / 2 - b, -h / 2 - b, w + 2 * b, h + 2 * b, outerR);
    ctx.clip('evenodd');
    ctx.shadowColor = `rgba(0,0,0,${st.shadow.alpha})`;
    ctx.shadowBlur = st.shadow.blur;
    ctx.shadowOffsetY = st.shadow.dy;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    rectPath(ctx, -w / 2 - b, -h / 2 - b, w + 2 * b, h + 2 * b, outerR);
    ctx.fill();
    ctx.restore();
  }
  if (b > 0.01) {
    ctx.save();
    ctx.beginPath();
    rectPath(ctx, -w / 2 - b, -h / 2 - b, w + 2 * b, h + 2 * b, outerR);
    rectPath(ctx, -w / 2, -h / 2, w, h, st.radius);
    ctx.fillStyle = x.borderColor;
    ctx.fill('evenodd');
    ctx.restore();
  }
  if (st.radius > 0.01) {
    ctx.beginPath();
    rectPath(ctx, -w / 2, -h / 2, w, h, st.radius);
    ctx.clip();
  }
  const [l, t, r, bt] = x.crop, sw = src.width, sh = src.height;
  ctx.drawImage(src, l * sw, t * sh, Math.max(1, (1 - l - r) * sw), Math.max(1, (1 - t - bt) * sh), -w / 2, -h / 2, w, h);
  ctx.restore();
}

function clipReveal(ctx: Ctx2D, W: number, H: number, r: Reveal) {
  ctx.beginPath();
  if (r.kind === 'rect') ctx.rect(r.r[0] * W, r.r[1] * H, (r.r[2] - r.r[0]) * W, (r.r[3] - r.r[1]) * H);
  else if (r.kind === 'circle') ctx.arc(W / 2, H / 2, (r.r * Math.hypot(W, H)) / 2, 0, Math.PI * 2);
  else r.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * W, y * H) : ctx.moveTo(x * W, y * H)));
  ctx.clip();
}

/** One picture to composite: a clip's rendered frame (the size of the output) and where it goes. */
export interface CompLayer {
  src: CanvasImageSource & { width: number; height: number };
  xf?: Transform;
  /** Main row during a transition. */
  role?: 'out' | 'in';
  /** 0 = main row. */
  track: number;
}

/**
 * Composites what is on screen, bottom first: the main row (a transition from `out` to `in`, with
 * its colour dip), then the clips on the tracks above, each where its transform puts it.
 */
export function compositeLayers(ctx: Ctx2D, W: number, H: number, layers: CompLayer[], look: TransitionLook | null) {
  ctx.save();
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  let dipped = false;
  const dip = () => {
    if (dipped) return;
    dipped = true;
    if (look?.dip && look.dipAlpha > 0) {
      ctx.save();
      ctx.globalAlpha = look.dipAlpha;
      ctx.fillStyle = look.dip;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  };
  // (Some transitions move the outgoing clip away over the incoming one.)
  const order = look?.aOnTop ? [...layers].sort((x, y) => (x.role === 'out' && y.role === 'in' ? 1 : x.role === 'in' && y.role === 'out' ? -1 : 0)) : layers;
  for (const l of order) {
    if (l.track > 0) dip();
    if (!look || !l.role) { drawPlaced(ctx, W, H, l.src, l.xf); continue; }
    if (l.role === 'out') { withTransition(ctx, W, H, look.a, () => drawPlaced(ctx, W, H, l.src, l.xf)); continue; }
    ctx.save();
    if (look.reveal) clipReveal(ctx, W, H, look.reveal);
    withTransition(ctx, W, H, look.b, () => drawPlaced(ctx, W, H, l.src, l.xf));
    ctx.restore();
  }
  dip();
  ctx.restore();
}

/** CSS for one video layer of the preview during a transition. */
export function layerCss(x: LayerXf, widthPx: number, reveal: Reveal | null): Partial<CSSStyleDeclaration> {
  const transform = [
    x.dx || x.dy ? `translate(${x.dx * 100}%, ${x.dy * 100}%)` : '',
    x.rotate ? `rotate(${x.rotate}deg)` : '',
    x.scale !== 1 ? `scale(${x.scale})` : '',
  ].join(' ').trim();
  let clipPath = '';
  if (reveal?.kind === 'rect') {
    const [x0, y0, x1, y1] = reveal.r;
    clipPath = `inset(${y0 * 100}% ${(1 - x1) * 100}% ${(1 - y1) * 100}% ${x0 * 100}%)`;
  } else if (reveal?.kind === 'circle') {
    // circle() percentages are of the diagonal / √2; the half-diagonal is that / √2.
    clipPath = `circle(${reveal.r * 70.7107}% at 50% 50%)`;
  } else if (reveal?.kind === 'polygon') {
    clipPath = `polygon(${reveal.pts.map(([px, py]) => `${px * 100}% ${py * 100}%`).join(', ')})`;
  }
  return {
    opacity: String(x.alpha),
    transform,
    filter: x.blur > 0.0005 ? `blur(${(x.blur * widthPx).toFixed(1)}px)` : '',
    clipPath,
  };
}

/**
 * CSS that places a clip in the preview as `drawPlaced` does in export: the box (the shown part of
 * the picture, with corners, border and shadow) and the canvas inside it (the whole picture,
 * shifted so the crop lines up). `W`, `H`: the preview frame's size in CSS pixels.
 */
export function placedCss(xf: Transform | undefined, W: number, H: number): { box: Partial<CSSStyleDeclaration>; canvas: Partial<CSSStyleDeclaration> } {
  if (isIdentityXf(xf)) {
    return {
      box: { left: '0', top: '0', width: '100%', height: '100%', transform: '', opacity: '', borderRadius: '', overflow: '', boxShadow: '', visibility: '' },
      canvas: { left: '0', top: '0', width: '100%', height: '100%' },
    };
  }
  const x = xf!, st = placedStyle(x, W, H), r = shownRect(x);
  const shadows: string[] = [];
  if (st.border > 0.01) shadows.push(`0 0 0 ${st.border.toFixed(2)}px ${x.borderColor}`);
  if (st.shadow) shadows.push(`0 ${st.shadow.dy.toFixed(2)}px ${st.shadow.blur.toFixed(2)}px ${st.border.toFixed(2)}px rgba(0,0,0,${st.shadow.alpha})`);
  const pct = (v: number) => `${(v * 100).toFixed(4)}%`;
  const [l, t] = x.crop;
  return {
    box: {
      left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h),
      transform: x.rotate ? `rotate(${x.rotate}deg)` : '',
      opacity: x.opacity < 1 ? String(x.opacity) : '',
      borderRadius: st.radius > 0.01 ? `${Math.min(st.radius, st.rect.w / 2, st.rect.h / 2).toFixed(2)}px` : '',
      overflow: 'hidden',
      boxShadow: shadows.join(', '),
      visibility: r.w <= 0 || r.h <= 0 || x.opacity <= 0.001 ? 'hidden' : '',
    },
    canvas: {
      left: pct(r.w > 0 ? (-l * x.scale) / r.w : 0), top: pct(r.h > 0 ? (-t * x.scale) / r.h : 0),
      width: pct(r.w > 0 ? x.scale / r.w : 1), height: pct(r.h > 0 ? x.scale / r.h : 1),
    },
  };
}

export { transitionLook };
