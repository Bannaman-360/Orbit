// What the AI improvements are working on: one row for each improved copy the edit wants (smooth
// slow motion, sharper pictures), made one at a time in the background, with progress and time left.
// Kept free of the app's other parts so it can be checked on its own.

import { enhanceOn, type TimelineClip } from '@ace/project';

export type CopyState = { state: 'none' } | { state: 'ready' } | { state: 'making'; fraction: number } | { state: 'waiting' } | { state: 'failed'; error: string };

export interface AiJob {
  /** One copy can serve several clips (the same part with the same improvements). */
  key: string;
  clip: TimelineClip;
  /** How many clips share it. */
  clips: number;
  /** "Smooth slow motion", "Sharper picture (2×)" or both. */
  what: string;
  state: 'making' | 'waiting' | 'failed' | 'ready';
  fraction: number;
  error?: string;
}

/** What a clip's copy improves, in words. */
export function jobWhat(c: TimelineClip, is360 = false): string {
  const e = c.enhance ?? {};
  const parts: string[] = [];
  if (e.smooth) parts.push('Smooth slow motion');
  if (e.upscale && !is360) parts.push(`Sharper picture (${e.upscale}×)`);
  if (parts.length === 2) return `${parts[0]} and ${parts[1]!.toLowerCase()}`;
  return parts[0] ?? 'Improved copy';
}

const ORDER = { making: 0, waiting: 1, failed: 2, ready: 3 } as const;

/** The copies the clips want, the one being made first, then waiting, failed and ready ones. */
export function aiJobs(clips: TimelineClip[], stateOf: (c: TimelineClip) => CopyState, keyOf: (c: TimelineClip) => string, is360: (c: TimelineClip) => boolean = () => false): AiJob[] {
  const byKey = new Map<string, AiJob>();
  for (const c of clips) {
    if (!enhanceOn(c.enhance) || c.mediaPath.startsWith('seq:')) continue;
    const key = keyOf(c);
    const had = byKey.get(key);
    if (had) { had.clips++; continue; }
    const s = stateOf(c);
    if (s.state === 'none') continue;
    byKey.set(key, { key, clip: c, clips: 1, what: jobWhat(c, is360(c)), state: s.state, fraction: s.state === 'making' ? s.fraction : s.state === 'ready' ? 1 : 0, error: s.state === 'failed' ? s.error : undefined });
  }
  return [...byKey.values()].sort((a, b) => ORDER[a.state] - ORDER[b.state]);
}

/** A short line for the status bar, or null when nothing is being made or has failed. */
export function jobsSummary(jobs: AiJob[], name: (c: TimelineClip) => string): string | null {
  const making = jobs.find((j) => j.state === 'making');
  const waiting = jobs.filter((j) => j.state === 'waiting').length;
  const failed = jobs.filter((j) => j.state === 'failed').length;
  const more = [waiting ? `${waiting} waiting` : '', failed ? `${failed} couldn’t be made` : ''].filter(Boolean).join(', ');
  if (making) return `${making.what}: ${name(making.clip)} ${Math.round(making.fraction * 100)}%${more ? ` (${more})` : ''}`;
  if (waiting) return `AI: ${more}`;
  if (failed) return `AI: ${failed} cop${failed === 1 ? 'y' : 'ies'} couldn’t be made`;
  return null;
}

/** Time left for jobs in progress, from how fast each has moved since it was first seen, and
 *  how long since each last moved (a job stuck at the same point shows it). */
export class TimeLeft {
  private seen = new Map<string, { t0: number; f0: number; last: number; lastF: number }>();
  /** Per job: seconds left (null while it's too early to tell) and seconds since it last moved.
   *  Forgets jobs not in `live`. */
  update(live: { key: string; fraction: number }[], now: number): Map<string, { left: number | null; still: number }> {
    const out = new Map<string, { left: number | null; still: number }>();
    const keys = new Set(live.map((j) => j.key));
    for (const k of [...this.seen.keys()]) if (!keys.has(k)) this.seen.delete(k);
    for (const j of live) {
      let s = this.seen.get(j.key);
      if (!s || j.fraction < s.f0) { s = { t0: now, f0: j.fraction, last: now, lastF: j.fraction }; this.seen.set(j.key, s); }
      if (j.fraction !== s.lastF) { s.last = now; s.lastF = j.fraction; }
      const moved = j.fraction - s.f0, took = (now - s.t0) / 1000;
      out.set(j.key, { left: moved >= 0.02 && took >= 3 ? (took / moved) * (1 - j.fraction) : null, still: (now - s.last) / 1000 });
    }
    return out;
  }
}

/** "about 3 min left", "about 40 s left". */
export function fmtLeft(s: number): string {
  if (s < 60) return `about ${Math.max(5, Math.round(s / 5) * 5)} s left`;
  if (s < 3600) return `about ${Math.round(s / 60)} min left`;
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return `about ${h} h${m ? ` ${m} min` : ''} left`;
}
