// Pictures along each clip on the timeline: the keyframe nearest each spot, framed the way the
// preview frames it. Made in the background, one at a time, and never while playing.

import { useSyncExternalStore } from 'react';
import { decoderConfig, type VideoTrackInfo } from '@ace/engine';
import { gpuLosses, onDeviceLost, ReframeRenderer } from '@ace/media360';
import { DEFAULT_LOOK, NO_EFFECTS, type TimelineClip } from '@ace/project';
import { clipLookAt, presentLook, pushClipFrame, reframeSignature } from './frameRender';
import type { Media } from './media';
import { previewSource } from './proxy';

export const STRIP_W = 160, STRIP_H = 90;

const pictures = new Map<string, string>();
const wanted = new Map<string, { clip: TimelineClip; media: Media; key: number; near: number }>();
let version = 0, busy = false, paused = false, renderer: Promise<ReframeRenderer> | null = null, makeFails = 0;
const subs = new Set<() => void>();
const changed = () => { version++; subs.forEach((f) => f()); };
export const useFilmstrip = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => version);

// The graphics device was lost: its renderer draws nothing, and pictures made just before may be
// blank. All are made again on a new device.
onDeviceLost(() => {
  renderer = null;
  for (const url of pictures.values()) URL.revokeObjectURL(url);
  pictures.clear();
  changed();
});

/** While playing nothing is made (decoding must go to playback). */
export function pauseFilmstrip(p: boolean) {
  if (p === paused) return;
  paused = p;
  if (!p) void work();
}

const keyframes = new WeakMap<VideoTrackInfo, number[]>();
/** Presentation time of the keyframe at or before a media time. */
export function keyframeAt(track: VideoTrackInfo, us: number): number {
  let k = keyframes.get(track);
  if (!k) keyframes.set(track, (k = track.samples.filter((s) => s.isSync).map((s) => s.timestamp).sort((a, b) => a - b)));
  let lo = 0, hi = k.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (k[m]! <= us) lo = m; else hi = m - 1; }
  return k[lo] ?? 0;
}

const pictureKey = (clip: TimelineClip, media: Media, key: number) => {
  const look = clipLookAt(clip, key);
  return `${media.path}|${previewSource(media).level}|${key}|${reframeSignature(clip, look, 'strip')}`;
};

/**
 * The picture for a spot of a clip (media time), or null while it is being made. `near` orders
 * the work: smaller is sooner.
 */
export function stripPicture(clip: TimelineClip, media: Media, mediaUs: number, near: number): { url: string | null; key: number } {
  const key = keyframeAt(previewSource(media).tracks[0]!, mediaUs);
  const k = pictureKey(clip, media, key);
  const url = pictures.get(k) ?? null;
  if (!url) {
    const w = wanted.get(k);
    if (!w || near < w.near) wanted.set(k, { clip, media, key, near });
    if (!busy) queueMicrotask(() => void work());
  }
  return { url, key };
}

async function decodeKey(track: VideoTrackInfo, reader: ReturnType<typeof previewSource>['reader'], at: number): Promise<VideoFrame> {
  const s = track.samples.find((x) => x.isSync && x.timestamp === at) ?? track.samples.find((x) => x.isSync)!;
  const data = await reader.read(s.offset, s.size);
  return new Promise<VideoFrame>((resolve, reject) => {
    const done = () => { if (d.state !== 'closed') d.close(); };
    const d = new VideoDecoder({ output: (f) => { resolve(f); }, error: (e) => { reject(e); done(); } });
    d.configure(decoderConfig(track));
    d.decode(new EncodedVideoChunk({ type: 'key', timestamp: s.timestamp, duration: s.duration, data }));
    // (A picture that decodes to nothing must not hold up every other clip's strip for good.)
    void d.flush().then(() => { reject(new Error('No picture')); done(); }, (e) => { reject(e); done(); });
  });
}

async function work() {
  if (busy || paused) return;
  busy = true;
  let again = false;
  try {
    renderer ??= ReframeRenderer.create(new OffscreenCanvas(STRIP_W, STRIP_H));
    let r: ReframeRenderer;
    try {
      r = await renderer;
    } catch {
      // (Right after a graphics crash there may be no device for a moment: tried again shortly.)
      renderer = null;
      again = gpuLosses() > 0 && ++makeFails < 12;
      return;
    }
    makeFails = 0;
    if (r.lost) { renderer = null; again = true; return; }
    while (wanted.size && !paused && !r.lost) {
      let pick: [string, { clip: TimelineClip; media: Media; key: number; near: number }] | null = null;
      for (const e of wanted) if (!pick || e[1].near < pick[1].near) pick = e;
      const [k, w] = pick!;
      wanted.delete(k);
      if (pictures.has(k)) continue;
      const src = previewSource(w.media);
      const got = await Promise.allSettled(src.tracks.map((t) => decodeKey(t, src.reader, keyframeAt(src.tracks[0]!, w.key))));
      const frames = got.flatMap((g) => (g.status === 'fulfilled' ? [g.value] : []));
      // (One lens failed: the other's picture is let go of.)
      if (frames.length < got.length) { frames.forEach((f) => f.close()); continue; }
      try {
        r.setLayout(src.layout);
        r.resetHistory();
        const look = pushClipFrame(r, w.clip, w.media, frames[0]!.timestamp, frames);
        presentLook(r, { ...look, motionBlur: 0, fx: { ...NO_EFFECTS, bars: look.fx?.bars ?? DEFAULT_LOOK.fx.bars } });
        const blob = await (r.canvas as OffscreenCanvas).convertToBlob({ type: 'image/jpeg', quality: 0.75 });
        // (Drawn on a device that was lost meanwhile: blank. Made again on the new one.)
        if (r.lost) { wanted.set(k, w); break; }
        pictures.set(k, URL.createObjectURL(blob));
        // (Old pictures of edited clips are let go, keeping the last few hundred.)
        if (pictures.size > 600) for (const [old, url] of pictures) { if (pictures.size <= 500) break; URL.revokeObjectURL(url); pictures.delete(old); }
        changed();
      } finally {
        frames.forEach((f) => f.close());
      }
      // A breath between pictures, so the interface never waits on this.
      await new Promise((res) => setTimeout(res, 4));
    }
    if (r.lost) { renderer = null; again = true; }
  } finally {
    busy = false;
    if (again) setTimeout(() => void work(), 250 * Math.max(1, makeFails));
  }
}

/** For tests: how many are waiting to be made. */
export const filmstripPending = () => wanted.size + (busy ? 1 : 0);
