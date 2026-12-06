// Shot match in the app: pictures of a clip as it is shown (its grade, wheels, curves, qualifiers,
// colour masks left out; no LUT or film look, which come after the match), at several moments,
// small, so the fit in shotMatch.ts can compare two clips.

import { ReframeRenderer } from '@ace/media360';
import { fitShotMatch, framingAspect, rgbaToPixels, type Pixels, type ShotMatch, type Timeline, type TimelineClip } from '@ace/project';
import { framesAt } from './calib';
import { cropReady, presentLook, pushClipFrame } from './frameRender';
import { getMedia, mediaNow } from './media';

/** Moments of a clip looked at (shares of its length). */
const MOMENTS = [0.1, 0.3, 0.5, 0.7, 0.9];
const WIDE = 192;

/** A clip as the match sees it: as shown, without its own match and film look. */
const forMatch = (c: TimelineClip): TimelineClip => { const { match: _m, film: _f, ...rest } = c; return rest; };

/** Pixels of a clip at a few moments, as shown before the LUT, film look and its own match. */
export async function clipPixels(tl: Timeline, clip: TimelineClip, keepMatch = false, moments = MOMENTS): Promise<Pixels> {
  const media = mediaNow(clip.mediaPath) ?? (await getMedia(clip.mediaPath));
  const aspect = framingAspect(tl.framing);
  const w = aspect >= 1 ? WIDE : Math.round(WIDE * aspect), h = aspect >= 1 ? Math.round(WIDE / aspect) : WIDE;
  const cv = new OffscreenCanvas(w, h), r = await ReframeRenderer.create(cv);
  const shown = keepMatch ? (() => { const { film: _f, ...rest } = clip; return rest as TimelineClip; })() : forMatch(clip);
  const out: Pixels[] = [];
  try {
    await cropReady(clip, media, aspect);
    r.setLayout(media.layout);
    const span = clip.outUs - clip.inUs;
    for (const f of moments) {
      const t = Math.max(0, Math.min(media.durationUs - 100_000, clip.inUs + span * f));
      const got = await framesAt(media, t).catch(() => null);
      if (!got?.frames.length) { got?.close(); continue; }
      try {
        r.resetHistory();
        const look = pushClipFrame(r, clip, media, t, got.frames);
        presentLook(r, { ...look, motionBlur: 0 }, { time: t, clip: shown });
        await r.idle();
        const bmp = await createImageBitmap(cv);
        const c2 = new OffscreenCanvas(w, h), x = c2.getContext('2d', { willReadFrequently: true })!;
        x.drawImage(bmp, 0, 0);
        bmp.close();
        out.push(rgbaToPixels(x.getImageData(0, 0, w, h).data));
      } finally {
        got.close();
      }
    }
  } finally {
    r.destroy();
  }
  const all = new Float32Array(out.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of out) { all.set(p, o); o += p.length; }
  return all;
}

/** What a clip is called in the match ("Clip 3 · GX010042"). */
export function clipName(tl: Timeline, id: string): string {
  const i = tl.clips.findIndex((c) => c.id === id);
  const c = i >= 0 ? tl.clips[i] : tl.connected.find((x) => x.id === id);
  if (!c) return 'another clip';
  const file = c.mediaPath.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
  return i >= 0 ? `Clip ${i + 1} · ${file}` : `${file}`;
}

/** The match that makes `target` look like `reference` (null: too little to go by). */
export async function fitClipTo(tl: Timeline, target: TimelineClip, reference: TimelineClip, refPixels?: Pixels): Promise<ShotMatch | null> {
  const ref = refPixels ?? (await clipPixels(tl, reference, true));
  const tgt = await clipPixels(tl, target);
  const m = fitShotMatch(tgt, ref, clipName(tl, reference.id));
  return m ? { ...m, mix: target.match?.mix ?? 1 } : null;
}

/** Matches each target to the reference, one by one (the reference is looked at once). */
export async function matchClips(tl: Timeline, targetIds: string[], referenceId: string, onProgress?: (done: number, total: number) => void): Promise<Map<string, ShotMatch | null>> {
  const find = (id: string) => tl.clips.find((c) => c.id === id) ?? tl.connected.find((c) => c.id === id);
  const reference = find(referenceId);
  const out = new Map<string, ShotMatch | null>();
  if (!reference) return out;
  const ref = await clipPixels(tl, reference, true);
  let done = 0;
  for (const id of targetIds) {
    const t = find(id);
    if (t && id !== referenceId) out.set(id, await fitClipTo(tl, t, reference, ref).catch(() => null));
    onProgress?.(++done, targetIds.length);
  }
  return out;
}
