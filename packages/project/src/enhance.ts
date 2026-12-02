// AI smooth slow motion: in-between frames where a clip plays slowly, made once into a copy of
// the part of the clip in use. The preview plays the copy when it is ready; the export always uses it.
// (Older projects may also ask for a sharper picture, `upscale`: that tool is gone, and loading
// a project drops it, see cleanEnhance.)

import { speedAt, speedRange } from './speed';
import type { TimelineClip } from './timeline';

export interface Enhance {
  /** Make in-between frames where the clip plays slower than recorded. */
  smooth?: boolean;
}

/** Slower than this counts as slow motion. */
export const SLOW = 0.95;
/** At most this many pictures for each recorded one. */
export const MAX_SMOOTH = 8;

export const enhanceOn = (e: Enhance | undefined): e is Enhance => !!e?.smooth;

/** What a saved project asked for, keeping only what still exists (undefined: nothing). */
export function cleanEnhance(raw: unknown): Enhance | undefined {
  return raw && typeof raw === 'object' && (raw as Enhance).smooth ? { smooth: true } : undefined;
}

/** The slowest the clip plays (its speed, or its ramp's slowest point). */
export const slowest = (c: Pick<TimelineClip, 'speed' | 'speedKeys' | 'inUs' | 'outUs'>): number => speedRange(c).min;

/** Pictures made for each recorded one in the slowest part (1 = none needed). */
export const smoothFactor = (c: Pick<TimelineClip, 'speed' | 'speedKeys' | 'inUs' | 'outUs'>): number => {
  const s = slowest(c);
  return s >= SLOW ? 1 : Math.min(MAX_SMOOTH, Math.ceil(1 / Math.max(0.01, s) - 1e-6));
};

/**
 * For each gap between recorded frames (times, µs), how many pictures in all it gets: 1 where the
 * clip plays at about normal speed, more where it is slowed down (enough for the slowest part).
 */
export function framesPerGap(c: TimelineClip, times: number[]): number[] {
  const k = smoothFactor(c);
  return times.slice(0, -1).map((t, i) => {
    if (k <= 1) return 1;
    const s = Math.min(speedAt(c, t), speedAt(c, (t + times[i + 1]!) / 2), speedAt(c, times[i + 1]!));
    return s >= SLOW ? 1 : Math.min(k, Math.ceil(1 / Math.max(0.01, s) - 1e-6));
  });
}

/** What decides a copy: the clip's part and its speeds. (The `u1` part stays so copies already
 *  made keep their names.) */
export function enhanceKey(c: TimelineClip): string {
  const e = c.enhance ?? {};
  const speeds = e.smooth ? `${smoothFactor(c)}:${c.speed}:${(c.speedKeys ?? []).map((k) => `${k.t},${k.speed}`).join(';')}` : '';
  return `${c.inUs}-${c.outUs}|s${e.smooth ? 1 : 0}|u1|${speeds}`;
}
