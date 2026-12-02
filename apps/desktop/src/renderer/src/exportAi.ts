// AI improvements for 360 clips, made while exporting. A 360 recording is far too big to copy
// with in-between frames (two 4K-wide streams for every picture, the way regular clips are done in
// aiCopy.ts), so the export works on what it draws instead: the reframed view, at the export's own
// size. That is several times less work, and the view never crosses the lens seams.
//
//  - Smooth slow motion: the two recorded frames either side of the moment are drawn the same way
//    (the view as at that moment, each steadied for its own time), and RIFE makes the picture in
//    between.
//  - Sharper picture: Real-ESRGAN redraws the picture at twice the export size, then it is brought
//    back down (finer detail and cleaner edges than the reframe alone).
//
// The preview can't do either (a picture takes far longer than a frame lasts): it shows the clip
// without them.

import { SLOW, speedAt, type Look, type TimelineClip } from '@ace/project';
import type { ReframeRenderer } from '@ace/media360';
import { between, upscale4 } from './aiCopy';
import { presentLook, pushClipFrame } from './frameRender';
import { applyMasks } from './masksRender';
import type { Media } from './media';

/** Whether a clip plays slowly enough here to get in-between pictures. */
export const smoothHere = (clip: TimelineClip, mediaUs: number) => !!clip.enhance?.smooth && speedAt(clip, mediaUs) < SLOW;

interface Pair { t0: number; f0: VideoFrame[]; t1: number | undefined; f1: VideoFrame[] | null }
const close = (fs: VideoFrame[] | null | undefined) => fs?.forEach((f) => f.close());
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

export class ExportAi {
  /** The recorded frames either side of the moment, per clip (held, so going on through a gap
   *  needs no decoding). */
  private pairs = new Map<string, Pair>();
  /** The finished picture of each clip, handed to the compositor instead of the renderer's. */
  private outs = new Map<string, OffscreenCanvasRenderingContext2D>();
  private readCtx: OffscreenCanvasRenderingContext2D;
  private small: OffscreenCanvasRenderingContext2D | null = null;
  private big: OffscreenCanvasRenderingContext2D | null = null;
  /** Pictures made (for checking). */
  made = 0;
  /** Time spent (ms) drawing the views and reading them back, and putting the answers back on a canvas. */
  cost = { read: 0, put: 0 };

  constructor(private width: number, private height: number, private signal: AbortSignal, private maskWidth: number) {
    this.readCtx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  }

  private outFor(clipId: string) {
    let c = this.outs.get(clipId);
    if (!c) { c = new OffscreenCanvas(this.width, this.height).getContext('2d')!; c.imageSmoothingQuality = 'high'; this.outs.set(clipId, c); }
    return c;
  }
  private read(src: OffscreenCanvas): Uint8ClampedArray {
    const t0 = performance.now();
    this.readCtx.clearRect(0, 0, this.width, this.height);
    this.readCtx.drawImage(src, 0, 0);
    const d = this.readCtx.getImageData(0, 0, this.width, this.height).data;
    this.cost.read += performance.now() - t0;
    return d;
  }

  /**
   * Draws a slowed-down clip at media time `mediaUs` with an in-between picture where the moment
   * falls between recorded frames. `times`: the clip's recorded frame times; `grab(t)`: the frames
   * at t (asked for in order), kept here until done with. Returns the look, how many recorded
   * frames are now used up, and the picture (null: the renderer's canvas holds it).
   */
  async smooth(clip: TimelineClip, media: Media, r: ReframeRenderer, mediaUs: number, times: number[], grab: (t: number) => Promise<VideoFrame[]>): Promise<{ look: Look; used: number; canvas: OffscreenCanvas | null }> {
    let i = 0;
    while (i + 1 < times.length && times[i + 1]! <= mediaUs + 1000) i++;
    const t0 = times[i] ?? mediaUs, t1 = times[i + 1];
    let p = this.pairs.get(clip.id);
    if (!p || p.t0 !== t0) {
      let f0: VideoFrame[];
      if (p && p.t1 === t0 && p.f1) { f0 = p.f1; close(p.f0); }
      else { close(p?.f0); close(p?.f1); f0 = await grab(t0); }
      this.pairs.delete(clip.id);
      const f1 = t1 === undefined ? null : await grab(t1);
      p = { t0, f0, t1, f1 };
      this.pairs.set(clip.id, p);
    }
    const draw = (t: number, frames: VideoFrame[]) => {
      r.resetHistory();
      const look = pushClipFrame(r, clip, media, t, frames, { viewUs: mediaUs });
      applyMasks(r, clip, media, look, mediaUs, this.maskWidth);
      // (One recorded frame at a time: blending frames for motion blur would mix the two.)
      presentLook(r, { ...look, motionBlur: 0 }, { time: mediaUs, clip });
      return look;
    };
    const a = p.f1 && p.t1 !== undefined ? Math.min(1, Math.max(0, (mediaUs - t0) / (p.t1 - t0))) : 0;
    const used = i + 1;
    if (a < 0.02 || !p.f1) return { look: draw(t0, p.f0), used, canvas: null };
    if (a > 0.98) return { look: draw(p.t1!, p.f1), used, canvas: null };
    const look = draw(t0, p.f0);
    const A = this.read(r.canvas as OffscreenCanvas);
    draw(p.t1!, p.f1);
    const B = this.read(r.canvas as OffscreenCanvas);
    const [mid] = await between(A, B, this.width, this.height, [a], this.signal);
    if (!mid) throw new Error('Smooth slow motion gave no picture');
    const p0 = performance.now();
    const out = this.outFor(clip.id);
    out.putImageData(new ImageData(mid as Uint8ClampedArray<ArrayBuffer>, this.width, this.height), 0, 0);
    this.cost.put += performance.now() - p0;
    this.made++;
    return { look, used, canvas: out.canvas };
  }

  /** A sharper version of a clip's picture, at the export's size. */
  async sharpen(clipId: string, src: OffscreenCanvas): Promise<OffscreenCanvas> {
    const hw = even(this.width / 2), hh = even(this.height / 2);
    if (!this.small || this.small.canvas.width !== hw) { this.small = new OffscreenCanvas(hw, hh).getContext('2d', { willReadFrequently: true })!; this.small.imageSmoothingQuality = 'high'; }
    let t0 = performance.now();
    this.small.clearRect(0, 0, hw, hh);
    this.small.drawImage(src, 0, 0, hw, hh);
    const px = this.small.getImageData(0, 0, hw, hh).data;
    this.cost.read += performance.now() - t0;
    const up = await upscale4(px, hw, hh, this.signal);
    t0 = performance.now();
    if (!this.big || this.big.canvas.width !== up.w || this.big.canvas.height !== up.h) this.big = new OffscreenCanvas(up.w, up.h).getContext('2d')!;
    this.big.putImageData(new ImageData(up.img as Uint8ClampedArray<ArrayBuffer>, up.w, up.h), 0, 0);
    const out = this.outFor(clipId);
    out.clearRect(0, 0, this.width, this.height);
    out.drawImage(this.big.canvas, 0, 0, this.width, this.height);
    this.cost.put += performance.now() - t0;
    this.made++;
    return out.canvas;
  }

  /** A clip has left the screen: lets go of its frames. */
  release(clipId: string) {
    const p = this.pairs.get(clipId);
    if (p) { close(p.f0); close(p.f1); this.pairs.delete(clipId); }
  }
  dispose() {
    for (const id of [...this.pairs.keys()]) this.release(id);
    this.outs.clear();
  }
}
