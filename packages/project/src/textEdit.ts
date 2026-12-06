// Text editing (milestone 9): cut the edit by deleting words from a transcript.
//
// The transcript is the captions already on the timeline (Auto subtitles), so it always matches
// what the preview shows and follows every cut, like Premiere's text-based editing cuts a sequence.
// Whisper times whole stretches of speech, not single words, so a caption's words are spread across
// its own span by how long they are. That puts each join in the gap between two words, which is
// where a cut through talking belongs.

import { wrapLines } from './captions';
import { clipStarts, MIN_CLIP_US, removeClipRipple, splitAt, timelineDuration, type Timeline } from './timeline';

/** One word of the transcript, in timeline time. */
export interface Word {
  text: string;
  startUs: number;
  endUs: number;
  /** The caption it was read from. */
  captionId: string;
}

/** How long a word holds the floor: its letters and numbers, plus the pause after it. */
const weight = (w: string) => w.replace(/[^\p{L}\p{N}]/gu, '').length + 1;

/** Every word said in the edit, in order: the captions, with their words spread across each one. */
export function transcriptWords(tl: Timeline): Word[] {
  const out: Word[] = [];
  for (const c of tl.overlays.filter((o) => o.caption).sort((a, b) => a.startUs - b.startUs)) {
    const words = c.text.trim().split(/\s+/).filter(Boolean);
    const total = words.reduce((n, w) => n + weight(w), 0);
    if (!words.length || total <= 0) continue;
    const span = Math.max(1, c.endUs - c.startUs);
    let t = c.startUs;
    for (const text of words) {
      const d = (span * weight(text)) / total;
      out.push({ text, startUs: Math.round(t), endUs: Math.round(t + d), captionId: c.id });
      t += d;
    }
  }
  return out;
}

/**
 * Cuts everything between two times out of the edit and closes the gap (a ripple delete):
 * the clip under each end is split there, the pieces between go, and text, gauges, markers,
 * clip sound and the tracks above move up with the pictures that are left.
 */
export function cutRange(tl: Timeline, fromUs: number, toUs: number): Timeline {
  const start = Math.max(0, Math.round(fromUs)), end = Math.round(toUs);
  if (end - start < MIN_CLIP_US || start >= timelineDuration(tl)) return tl;
  let out = splitAt(tl, start);
  out = splitAt(out, end);
  // Every clip that now starts between the two times is a piece of what was cut out.
  const starts = clipStarts(out);
  const gone = out.clips.filter((_, i) => starts[i]! >= start - 1 && starts[i]! < end - 1).map((c) => c.id);
  for (const id of gone) out = removeClipRipple(out, id);
  return out;
}

/**
 * Deletes words from the transcript: the edits those words were said over are cut out, and the
 * captions lose the words themselves. The cut is only ever made between two words.
 */
export function cutTranscript(tl: Timeline, fromUs: number, toUs: number): Timeline {
  const start = Math.max(0, Math.round(fromUs)), end = Math.round(toUs);
  if (end - start < MIN_CLIP_US) return tl;
  // What each caption keeps: the words that were not cut (a word inside the cut goes with it).
  const kept = new Map<string, string[]>();
  for (const w of transcriptWords(tl)) {
    if (w.endUs <= start + 1 || w.startUs >= end - 1) kept.set(w.captionId, [...(kept.get(w.captionId) ?? []), w.text]);
  }
  const out = cutRange(tl, start, end);
  const overlays = out.overlays.flatMap((o) => {
    if (!o.caption) return [o];
    const text = (kept.get(o.id) ?? []).join(' ');
    // A caption whose every word was cut goes with them.
    if (!text) return [];
    return [{ ...o, text: wrapLines(text).join('\n') }];
  });
  return { ...out, overlays };
}
