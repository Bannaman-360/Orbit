// How long a card import rests between pieces while something is playing.

/** Share of the time the copy may keep working while playback runs. */
export const PLAYING_SHARE = 0.4;

/**
 * The rest after a piece of work that took `busyMs`: enough that the copy uses at most
 * PLAYING_SHARE of the time, never under 8 ms (so playback's reads get in between pieces even on a
 * fast disk) and never over 250 ms (so a stuck read doesn't stretch into a long stop).
 */
export function yieldMs(busyMs: number): number {
  if (!(busyMs >= 0)) return 8;
  return Math.round(Math.min(250, Math.max(8, (busyMs * (1 - PLAYING_SHARE)) / PLAYING_SHARE)));
}
