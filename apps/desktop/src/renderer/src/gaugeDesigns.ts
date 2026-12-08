// The gauge designs that have their own shapes (see GAUGE_DESIGNS in @ace/project). The others
// (classic, minimal, neon, carbon) reuse the standard drawings in overlayRender.ts with their
// own colours, a panel (carbon) or a glow pass (neon).
//
// Parts that never change while playing (dial faces, ticks, panels) are drawn once into a small
// bitmap and reused, so a frame costs no more than the plain gauges.

import type { Overlay, OverlayFont } from '@ace/project';
import type { GaugeReading } from './overlayRender';
import { TEX, texKey } from './gaugeTextures';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Fonts = Record<OverlayFont, string>;

let STACK: Fonts;
export const setFontStack = (f: Fonts) => { STACK = f; };
const font = (o: Overlay, px: number, weight?: number, italic = o.italic) => `${italic ? 'italic ' : ''}${weight ?? (o.bold ? 700 : 400)} ${Math.max(1, px)}px ${STACK[o.font]}`;
export const rgba = (hex: string, a: number) => {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const dim = (ctx: Ctx2D, r: GaugeReading) => { ctx.globalAlpha *= r.available ? 1 : 0.55; };
const shadow = (ctx: Ctx2D, blur: number, color = 'rgba(0,0,0,0.6)', dy = blur * 0.25) => { ctx.shadowColor = color; ctx.shadowBlur = blur; ctx.shadowOffsetY = dy; };
const noShadow = (ctx: Ctx2D) => { ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0; };

// --- Cached static parts -----------------------------------------------------------------------

const cache = new Map<string, OffscreenCanvas>();
/** A part drawn once (per key) at w×h px and reused. */
function still(key: string, w: number, h: number, draw: (c: OffscreenCanvasRenderingContext2D) => void): OffscreenCanvas {
  const k = `${key}|${Math.round(w)}x${Math.round(h)}`;
  let c = cache.get(k);
  if (!c) {
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
    c = new OffscreenCanvas(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h)));
    draw(c.getContext('2d')!);
    cache.set(k, c);
  }
  return c;
}

/** Draws `img` to fill x,y,w,h (cropped, never stretched), at `scale` source px per px or more. */
function coverTexture(c: OffscreenCanvasRenderingContext2D, img: ImageBitmap, x: number, y: number, w: number, h: number, scale: number) {
  const k = Math.max(scale, w / img.width, h / img.height);
  const sw = Math.min(img.width, w / k), sh = Math.min(img.height, h / k);
  c.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

/** The panel's outline: a rounded rectangle or a circle. */
function shape(c: Ctx2D, x: number, y: number, w: number, h: number, round: boolean, inset = 0, add = false) {
  if (!add) c.beginPath();
  const rr = Math.max(0.5, w / 2 - inset);
  if (round) { c.moveTo(x + w / 2 + rr, y + h / 2); c.arc(x + w / 2, y + h / 2, rr, 0, Math.PI * 2); }
  else c.roundRect(x + inset, y + inset, Math.max(1, w - inset * 2), Math.max(1, h - inset * 2), Math.max(0, Math.min(w, h) * 0.16 - inset * 0.6));
}

/** A brushed-metal ring between the outline and `t` inside it: gunmetal, lit from the top left. */
export function metalRim(c: OffscreenCanvasRenderingContext2D, w: number, h: number, t: number, round: boolean, tone: 'dark' | 'light' = 'dark') {
  c.save();
  shape(c, 0, 0, w, h, round);
  shape(c, 0, 0, w, h, round, t, true);
  c.clip('evenodd');
  const g = c.createLinearGradient(0, 0, w * 0.6, h);
  if (tone === 'light') { g.addColorStop(0, '#d9dde2'); g.addColorStop(0.45, '#7d838b'); g.addColorStop(0.55, '#5c6168'); g.addColorStop(1, '#c4c9cf'); }
  else { g.addColorStop(0, '#7b8188'); g.addColorStop(0.35, '#33373c'); g.addColorStop(0.65, '#1c1e22'); g.addColorStop(1, '#5a6067'); }
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
  if (TEX.brushed) {
    c.globalCompositeOperation = 'overlay';
    c.globalAlpha = 0.55;
    coverTexture(c, TEX.brushed, 0, 0, w, h, 0.4);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
  }
  c.restore();
  // A bright outer edge and a dark groove where the rim meets the face.
  c.lineWidth = Math.max(1, t * 0.14);
  c.strokeStyle = 'rgba(255,255,255,0.35)';
  shape(c, 0, 0, w, h, round, c.lineWidth / 2); c.stroke();
  c.strokeStyle = 'rgba(0,0,0,0.7)';
  shape(c, 0, 0, w, h, round, t - c.lineWidth / 2); c.stroke();
}

/**
 * Carbon panel: a photo of real twill weave under a clear-coat shine, set in a brushed gunmetal
 * rim, with a fine accent line. Drawn once per size and reused.
 */
export function carbonPanel(ctx: Ctx2D, o: Overlay, x: number, y: number, w: number, h: number, round: boolean) {
  const s = o.size * (ctx.canvas.height || 1);
  const t = Math.max(1.5, Math.min(w, h) * (round ? 0.04 : 0.055));
  const panel = still(`carbon|${texKey()}|${round}|${o.accent}|${Math.round(s)}`, w, h, (c) => {
    // The weave: one tow about 4% of the gauge's size, so every panel shows the same weave.
    c.save();
    shape(c, 0, 0, w, h, round, t * 0.5);
    c.clip();
    c.fillStyle = '#0c0d10';
    c.fillRect(0, 0, w, h);
    if (TEX.carbon) { coverTexture(c, TEX.carbon, 0, 0, w, h, Math.max(0.15, (s * 0.05) / 48)); c.fillStyle = 'rgba(6,7,9,0.18)'; c.fillRect(0, 0, w, h); }
    else {
      // Stand-in until the photo is loaded: a plain diagonal twill.
      const q = Math.max(3, s * 0.03);
      for (let i = -h / q; i < (w + h) / q; i++) { c.fillStyle = i % 2 ? '#191b1f' : '#121417'; c.beginPath(); c.moveTo(i * q, 0); c.lineTo(i * q + q, 0); c.lineTo(i * q + q - h, h); c.lineTo(i * q - h, h); c.fill(); }
    }
    // Clear coat: a broad soft reflection across the top left, darker towards the bottom.
    const cc = c.createLinearGradient(0, 0, w * 0.55, h * 1.1);
    cc.addColorStop(0, 'rgba(255,255,255,0.16)'); cc.addColorStop(0.38, 'rgba(255,255,255,0.05)'); cc.addColorStop(0.42, 'rgba(255,255,255,0)'); cc.addColorStop(1, 'rgba(0,0,0,0.32)');
    c.fillStyle = cc; c.fillRect(0, 0, w, h);
    // Shade where the rim overhangs the face.
    c.shadowColor = 'rgba(0,0,0,0.85)'; c.shadowBlur = t * 1.6; c.shadowOffsetY = t * 0.35;
    c.lineWidth = t * 2; c.strokeStyle = '#000';
    shape(c, 0, 0, w, h, round, -t * 0.5); c.stroke();
    c.restore();
    metalRim(c, w, h, t, round);
    // A fine accent line inside the rim, along the bottom (round: the lower part of the ring).
    c.save();
    c.strokeStyle = o.accent; c.lineWidth = Math.max(1, s * 0.012); c.lineCap = 'round';
    c.beginPath();
    if (round) c.arc(w / 2, h / 2, w / 2 - t - c.lineWidth * 1.5, Math.PI * 0.3, Math.PI * 0.7);
    else { const yb = h - t - c.lineWidth * 1.6, r = Math.min(w, h) * 0.16; c.moveTo(r + t, yb); c.lineTo(w - r - t, yb); }
    c.stroke();
    c.restore();
  });
  ctx.save();
  // A soft shadow under the panel lifts it off the picture.
  shadow(ctx, s * 0.12, 'rgba(0,0,0,0.55)', s * 0.03);
  ctx.globalAlpha *= o.bgOpacity;
  ctx.fillStyle = '#000';
  shape(ctx, x, y, w, h, round, 1);
  ctx.fill();
  noShadow(ctx);
  ctx.drawImage(panel, x, y, w, h);
  ctx.restore();
}

/** Round numbers for a scale from 0 to max: about `count` of them, each with its place (0–1). */
export function scaleLabels(max: number, count: number): { v: number; f: number; text: string }[] {
  if (!(max > 0)) return [];
  const raw = max / count, mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const out: { v: number; f: number; text: string }[] = [];
  for (let v = 0; v <= max * 1.0001; v += step) out.push({ v, f: v / max, text: String(+v.toFixed(2)) });
  return out;
}

// --- The designs -------------------------------------------------------------------------------------

/** Footprint of a design's gauge, in multiples of its size (for hit-testing and placing). */
export function designBox(o: Overlay): { w: number; h: number } | null {
  switch (o.design) {
    case 'sport': return o.style === 'bar' ? { w: 3.4, h: 0.9 } : { w: 2.6, h: 1 };
    case 'tape': return { w: 3.2, h: 1 };
    case 'arc': case 'moto': case 'cockpit': return { w: 1, h: 1 };
    default: return null;
  }
}

export interface DesignInput { ctx: Ctx2D; o: Overlay; r: GaugeReading; W: number; H: number; /** Readings a little before and after (Tape). */ around?: (dt: number) => number }

/** Draws gauges whose design has its own shape. False = use the standard drawing. */
export function drawDesigned(p: DesignInput): boolean {
  switch (p.o.design) {
    case 'sport': if (p.o.style === 'bar') sportBar(p); else sport(p); return true;
    case 'tape': tape(p); return true;
    case 'arc': arc(p); return true;
    case 'moto': moto(p); return true;
    case 'cockpit': cockpit(p); return true;
    default: return false;
  }
}

function sport({ ctx, o, r, W, H }: DesignInput) {
  const s = o.size * H, w = s * 2.6, h = s * 1, cx = o.x * W, cy = o.y * H, x0 = cx - w / 2, y0 = cy - h / 2;
  const k = h * 0.28; // slant
  dim(ctx, r);
  ctx.save();
  shadow(ctx, s * 0.1);
  ctx.fillStyle = rgba(o.bgColor, o.bgOpacity);
  ctx.beginPath(); ctx.moveTo(x0 + k, y0); ctx.lineTo(x0 + w, y0); ctx.lineTo(x0 + w - k, y0 + h); ctx.lineTo(x0, y0 + h); ctx.closePath(); ctx.fill();
  noShadow(ctx);
  ctx.fillStyle = o.accent;
  ctx.beginPath(); ctx.moveTo(x0 + k, y0); ctx.lineTo(x0 + k + s * 0.16, y0); ctx.lineTo(x0 + s * 0.16, y0 + h); ctx.lineTo(x0, y0 + h); ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = o.accent;
  ctx.font = font(o, s * 0.2, 800);
  const lx = x0 + k + s * 0.3;
  ctx.fillText(r.label.toUpperCase(), lx, y0 + s * 0.3);
  ctx.fillStyle = o.color;
  ctx.font = font(o, s * 0.6, 900);
  ctx.fillText(r.value, lx - s * 0.06, y0 + h - s * 0.14);
  const vw = ctx.measureText(r.value).width;
  ctx.font = font(o, s * 0.22, 700);
  ctx.fillStyle = rgba(o.color, 0.75);
  ctx.fillText(r.unit.toUpperCase(), lx - s * 0.06 + vw + s * 0.08, y0 + h - s * 0.16);
}

function sportBar({ ctx, o, r, W, H }: DesignInput) {
  const s = o.size * H, w = s * 3.4, h = s * 0.9, x0 = o.x * W - w / 2, y0 = o.y * H - h / 2;
  dim(ctx, r);
  ctx.save(); shadow(ctx, s * 0.08);
  ctx.fillStyle = rgba(o.bgColor, o.bgOpacity);
  const k = h * 0.25;
  ctx.beginPath(); ctx.moveTo(x0 + k, y0); ctx.lineTo(x0 + w, y0); ctx.lineTo(x0 + w - k, y0 + h); ctx.lineTo(x0, y0 + h); ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = o.accent; ctx.font = font(o, s * 0.2, 800); ctx.textAlign = 'left';
  ctx.fillText(r.label.toUpperCase(), x0 + k + s * 0.12, y0 + s * 0.3);
  ctx.fillStyle = o.color; ctx.font = font(o, s * 0.32, 900); ctx.textAlign = 'right';
  ctx.fillText(`${r.value} ${r.unit}`.trim(), x0 + w - k - s * 0.1, y0 + s * 0.34);
  // Slanted segments, lit up to the reading.
  const n = 16, bx = x0 + k + s * 0.1, bw = w - 2 * k - s * 0.2, sw = bw / n, by = y0 + h * 0.52, bh = h * 0.3;
  const lit = Math.round(clamp01(r.fraction) * n);
  const red = Math.floor(n * 0.8) + 1;
  const segments = (from: number, to: number, color: string) => {
    if (from >= to) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = from; i < to; i++) {
      const x = bx + i * sw;
      ctx.moveTo(x + sw * 0.35, by);
      ctx.lineTo(x + sw * 0.9, by);
      ctx.lineTo(x + sw * 0.55, by + bh);
      ctx.lineTo(x, by + bh);
      ctx.closePath();
    }
    ctx.fill();
  };
  segments(0, Math.min(lit, red), o.accent);
  segments(red, lit, '#ff3b30');
  segments(lit, n, 'rgba(255,255,255,0.14)');
}

/** A ruler scrolling past a fixed pointer, like an aircraft's speed tape (horizontal). */
function tape({ ctx, o, r, W, H, around }: DesignInput) {
  const s = o.size * H, w = s * 3.2, h = s * 1, x0 = o.x * W - w / 2, y0 = o.y * H - h / 2, cx = o.x * W;
  dim(ctx, r);
  ctx.save(); shadow(ctx, s * 0.08);
  ctx.fillStyle = rgba(o.bgColor, o.bgOpacity);
  ctx.beginPath(); ctx.roundRect(x0, y0, w, h, s * 0.12); ctx.fill();
  ctx.restore();
  const v = r.num;
  // Ticks every `step`, numbers every 5 steps, `span` units across.
  const span = r.max > 0 ? Math.max(4, r.max / 3) : 20;
  const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500].find((x) => span / x <= 24) ?? 1000;
  const pxPer = w / span;
  ctx.save();
  ctx.beginPath(); ctx.rect(x0, y0, w, h); ctx.clip();
  if (Number.isFinite(v)) {
    const first = Math.ceil((v - span / 2) / step);
    ctx.strokeStyle = rgba(o.color, 0.8); ctx.fillStyle = rgba(o.color, 0.85);
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.font = font(o, s * 0.16, 600, false);
    const major = new Path2D(), minor = new Path2D();
    for (let i = first; i * step <= v + span / 2; i++) {
      const x = cx + (i * step - v) * pxPer, big = i % 5 === 0;
      const ticks = big ? major : minor;
      ticks.moveTo(x, y0 + h);
      ticks.lineTo(x, y0 + h - s * (big ? 0.22 : 0.12));
      if (big) ctx.fillText(String(+(i * step).toFixed(1)), x, y0 + h - s * 0.3);
    }
    ctx.lineWidth = Math.max(1, s * 0.012);
    ctx.stroke(minor);
    ctx.lineWidth = Math.max(1, s * 0.022);
    ctx.stroke(major);
    // Where it is heading: a short trend arrow from the reading 1 s from now.
    const ahead = around?.(1e6);
    if (ahead !== undefined && Number.isFinite(ahead)) {
      ctx.strokeStyle = o.accent; ctx.lineWidth = s * 0.04; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx, y0 + h - s * 0.05); ctx.lineTo(cx + Math.max(-w / 2, Math.min(w / 2, (ahead - v) * pxPer)), y0 + h - s * 0.05); ctx.stroke();
    }
  }
  // Fade at the ends.
  ctx.globalCompositeOperation = 'destination-out';
  for (const [a, b] of [[x0, x0 + w * 0.18], [x0 + w, x0 + w * 0.82]] as const) {
    const g = ctx.createLinearGradient(a, 0, b, 0);
    g.addColorStop(0, 'rgba(0,0,0,0.9)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(Math.min(a, b), y0, Math.abs(b - a), h);
  }
  ctx.restore();
  // Pointer and the value box.
  ctx.fillStyle = o.accent;
  ctx.beginPath(); ctx.moveTo(cx - s * 0.09, y0 + h * 0.42); ctx.lineTo(cx + s * 0.09, y0 + h * 0.42); ctx.lineTo(cx, y0 + h * 0.55); ctx.fill();
  ctx.font = font(o, s * 0.27, 800, false);
  const vw = ctx.measureText(r.value).width;
  ctx.font = font(o, s * 0.12, 700, false);
  const uw = r.unit ? ctx.measureText(r.unit).width + s * 0.06 : 0;
  const bw = vw + uw + s * 0.3, bx = cx - bw / 2, by = y0 + s * 0.05, bh = h * 0.36;
  ctx.fillStyle = rgba(o.bgColor, Math.max(0.85, o.bgOpacity));
  ctx.strokeStyle = o.accent; ctx.lineWidth = Math.max(1, s * 0.025);
  ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, s * 0.06); ctx.fill(); ctx.stroke();
  ctx.fillStyle = o.color; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.font = font(o, s * 0.27, 800, false);
  ctx.fillText(r.value, bx + s * 0.15, by + bh / 2);
  ctx.font = font(o, s * 0.12, 700, false);
  ctx.fillText(r.unit, bx + s * 0.15 + vw + s * 0.06, by + bh / 2 + s * 0.03);
  ctx.fillStyle = rgba(o.color, 0.7);
  ctx.fillText(r.label.toUpperCase(), x0 + s * 0.12, by + bh / 2);
}

/** A thick 270° arc with a big number in the middle. */
function arc({ ctx, o, r, W, H }: DesignInput) {
  const s = o.size * H, cx = o.x * W, cy = o.y * H, R = s * 0.42, a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
  dim(ctx, r);
  if (o.bgOpacity > 0) { ctx.fillStyle = rgba(o.bgColor, o.bgOpacity); ctx.beginPath(); ctx.arc(cx, cy, s * 0.5, 0, Math.PI * 2); ctx.fill(); }
  ctx.lineCap = 'round';
  ctx.lineWidth = s * 0.12;
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.beginPath(); ctx.arc(cx, cy, R, a0, a1); ctx.stroke();
  const f = clamp01(r.fraction);
  if (f > 0.001) {
    const g = ctx.createConicGradient(a0, cx, cy);
    g.addColorStop(0, rgba(o.accent, 0.55)); g.addColorStop(0.75, o.accent); g.addColorStop(1, o.accent);
    ctx.save(); shadow(ctx, s * 0.08, rgba(o.accent, 0.6), 0);
    ctx.strokeStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, R, a0, a0 + (a1 - a0) * f); ctx.stroke();
    ctx.restore();
  }
  ctx.save(); shadow(ctx, s * 0.06);
  ctx.fillStyle = o.color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = font(o, s * 0.34, 800, false);
  ctx.fillText(r.value, cx, cy - s * 0.02);
  ctx.font = font(o, s * 0.1, 700, false);
  ctx.fillStyle = rgba(o.color, 0.75);
  ctx.fillText(r.unit, cx, cy + s * 0.19);
  ctx.fillText(r.label.toUpperCase(), cx, cy + s * 0.38);
  ctx.restore();
}

/** Rev counter: lit segments sweep round, red near the top of the scale. */
function moto({ ctx, o, r, W, H }: DesignInput) {
  const s = o.size * H, cx = o.x * W, cy = o.y * H, R = s * 0.45;
  const a0 = Math.PI * 0.8, a1 = Math.PI * 2.05, n = 28;
  dim(ctx, r);
  const face = still(`moto|${o.bgColor}|${o.bgOpacity}|${o.color}|${o.font}|${r.max}`, s, s, (c) => {
    c.fillStyle = rgba(o.bgColor, o.bgOpacity);
    c.beginPath(); c.arc(s / 2, s / 2, s / 2, 0, Math.PI * 2); c.fill();
    c.fillStyle = rgba(o.color, 0.7); c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = font(o, s * 0.075, 700, false);
    for (const l of scaleLabels(r.max, 4)) {
      const a = a0 + (a1 - a0) * l.f;
      c.fillText(l.text, s / 2 + Math.cos(a) * R * 0.62, s / 2 + Math.sin(a) * R * 0.62);
    }
  });
  ctx.drawImage(face, cx - s / 2, cy - s / 2);
  const lit = clamp01(r.fraction) * n;
  ctx.lineCap = 'butt';
  for (let i = 0; i < n; i++) {
    const a = a0 + ((a1 - a0) * (i + 0.15)) / n, b = a0 + ((a1 - a0) * (i + 0.85)) / n;
    const red = i >= n * 0.8;
    ctx.strokeStyle = i < lit ? (red ? o.accent : o.color) : red ? rgba(o.accent, 0.25) : 'rgba(255,255,255,0.14)';
    ctx.lineWidth = s * (0.07 + 0.05 * (i / n));
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.86, a, b); ctx.stroke();
  }
  ctx.save(); shadow(ctx, s * 0.05);
  ctx.fillStyle = o.color; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.font = font(o, s * 0.3, 900);
  ctx.fillText(r.value, cx, cy + s * 0.2);
  ctx.font = font(o, s * 0.085, 700);
  ctx.fillText(r.unit.toUpperCase(), cx, cy + s * 0.31);
  ctx.fillStyle = o.accent;
  ctx.fillText(r.label.toUpperCase(), cx, cy + s * 0.43);
  ctx.restore();
}

/** Aviation instrument: black face, bezel with screws, white ticks, orange needle. */
function cockpit({ ctx, o, r, W, H }: DesignInput) {
  const s = o.size * H, cx = o.x * W, cy = o.y * H, R = s * 0.4;
  const a0 = Math.PI * 0.75, span = Math.PI * 1.5;
  dim(ctx, r);
  const face = still(`cockpit|${texKey()}|${o.bgColor}|${o.color}|${o.font}|${r.max}|${r.unit}|${r.label}`, s, s, (c) => {
    const m = s / 2;
    // Brushed gunmetal plate with four screws.
    c.save();
    c.beginPath(); c.roundRect(0, 0, s, s, s * 0.12); c.clip();
    const bez = c.createLinearGradient(0, 0, s * 0.7, s);
    bez.addColorStop(0, '#6f757c'); bez.addColorStop(0.5, '#2c2f34'); bez.addColorStop(1, '#4d5258');
    c.fillStyle = bez; c.fillRect(0, 0, s, s);
    if (TEX.brushed) { c.globalCompositeOperation = 'overlay'; c.globalAlpha = 0.5; coverTexture(c, TEX.brushed, 0, 0, s, s, 0.3); c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1; }
    c.restore();
    c.strokeStyle = 'rgba(255,255,255,0.3)'; c.lineWidth = Math.max(1, s * 0.006);
    c.beginPath(); c.roundRect(c.lineWidth / 2, c.lineWidth / 2, s - c.lineWidth, s - c.lineWidth, s * 0.12); c.stroke();
    for (const [sx, sy] of [[0.09, 0.09], [0.91, 0.09], [0.09, 0.91], [0.91, 0.91]] as const) {
      const sg = c.createRadialGradient(sx * s - s * 0.01, sy * s - s * 0.01, 0, sx * s, sy * s, s * 0.035);
      sg.addColorStop(0, '#c9cdd2'); sg.addColorStop(0.6, '#6d7278'); sg.addColorStop(1, '#25282c');
      c.fillStyle = sg; c.beginPath(); c.arc(sx * s, sy * s, s * 0.032, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#1b1d20'; c.lineWidth = s * 0.008; c.beginPath(); c.moveTo(sx * s - s * 0.02, sy * s + s * 0.008); c.lineTo(sx * s + s * 0.02, sy * s - s * 0.008); c.stroke();
    }
    // Recess round the face, then the face, a touch lighter in the middle.
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.9)'; c.shadowBlur = s * 0.03; c.shadowOffsetY = s * 0.008;
    c.fillStyle = '#0b0c0e'; c.beginPath(); c.arc(m, m, s * 0.465, 0, Math.PI * 2); c.fill();
    c.restore();
    const fc = c.createRadialGradient(m, m * 0.85, 0, m, m, s * 0.45);
    fc.addColorStop(0, rgba(o.bgColor === '#0a0a0a' ? '#1d1f23' : o.bgColor, 1)); fc.addColorStop(1, o.bgColor);
    c.fillStyle = fc; c.beginPath(); c.arc(m, m, s * 0.45, 0, Math.PI * 2); c.fill();
    c.strokeStyle = o.color; c.fillStyle = o.color; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = font(o, s * 0.08, 700, false);
    for (let i = 0; i <= 40; i++) {
      const a = a0 + (span * i) / 40, big = i % 5 === 0;
      c.lineWidth = s * (big ? 0.014 : 0.006);
      c.globalAlpha = big ? 1 : 0.65;
      c.beginPath(); c.moveTo(m + Math.cos(a) * R * (big ? 0.82 : 0.9), m + Math.sin(a) * R * (big ? 0.82 : 0.9)); c.lineTo(m + Math.cos(a) * R, m + Math.sin(a) * R); c.stroke();
    }
    c.globalAlpha = 1;
    for (const l of scaleLabels(r.max, 5)) {
      if (l.f < 0.02 || l.f > 0.9) continue;
      const a = a0 + span * l.f;
      c.fillText(l.text, m + Math.cos(a) * R * 0.64, m + Math.sin(a) * R * 0.64);
    }
    c.font = font(o, s * 0.055, 700, false);
    c.fillText(r.label.toUpperCase(), m, m - R * 0.3);
    c.fillText(r.unit.toUpperCase(), m, m + R * 0.7);
    // Glass.
    const gl = c.createLinearGradient(0, 0, 0, s);
    gl.addColorStop(0, 'rgba(255,255,255,0.10)'); gl.addColorStop(0.5, 'rgba(255,255,255,0)');
    c.fillStyle = gl; c.beginPath(); c.arc(m, m, s * 0.45, Math.PI, 0); c.fill();
  });
  ctx.drawImage(face, cx - s / 2, cy - s / 2);
  const a = a0 + span * clamp01(r.fraction);
  ctx.save(); shadow(ctx, s * 0.03, 'rgba(0,0,0,0.8)', s * 0.01);
  ctx.fillStyle = o.accent;
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(a) * R * 0.92, cy + Math.sin(a) * R * 0.92);
  ctx.lineTo(cx + Math.cos(a + Math.PI / 2) * s * 0.022, cy + Math.sin(a + Math.PI / 2) * s * 0.022);
  ctx.lineTo(cx - Math.cos(a) * R * 0.18, cy - Math.sin(a) * R * 0.18);
  ctx.lineTo(cx + Math.cos(a - Math.PI / 2) * s * 0.022, cy + Math.sin(a - Math.PI / 2) * s * 0.022);
  ctx.closePath(); ctx.fill();
  ctx.restore();
  const hub = ctx.createRadialGradient(cx - s * 0.012, cy - s * 0.012, 0, cx, cy, s * 0.045);
  hub.addColorStop(0, '#c9cdd2'); hub.addColorStop(0.55, '#5d6268'); hub.addColorStop(1, '#1e2023');
  ctx.fillStyle = hub; ctx.beginPath(); ctx.arc(cx, cy, s * 0.04, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = o.color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = font(o, s * 0.1, 700, false);
  ctx.fillText(r.value, cx, cy + R * 0.47);
}
