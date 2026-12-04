// How loud a clip's own sound is over time, for the Sound level gauge. Worked out with the clip's
// spectrum (soundSpectrum.ts): each file's sound is read once, in the background as soon as a sound
// gauge is on the timeline, and kept on disk, so playback only looks the values up.

import type { Timeline } from '@ace/project';
import { keptLevels as kept, levelsInfo, loadSpectrum, onSpectrum, wantSound } from './soundSpectrum';
import { levelAt } from './spectrum';

export { DB_AT_FULL_SCALE, LEVEL_STEP_US, rmsDb, SOUND_SCALE } from './spectrum';

/** Called when more of a file's levels are ready (to redraw a paused preview). */
export const onSoundLevels = onSpectrum;

/** Reads a file's loudness (once); resolves when all of it is known (null: no sound). */
export async function loadSoundLevels(path: string, urgent = false): Promise<{ db: Float32Array; done: boolean } | null> {
  await loadSpectrum(path, false, 0, urgent);
  const db = kept(path);
  return db ? { db, done: !!levelsInfo(path)?.done } : null;
}

/** Reads the loudness of every clip a timeline's sound gauges might show (for export). */
export async function prepareSoundLevels(tl: Timeline): Promise<void> {
  if (!tl.overlays.some((o) => o.kind === 'sound')) return;
  const paths = new Set([...tl.clips, ...tl.connected].map((c) => c.mediaPath));
  await Promise.all([...paths].map((p) => loadSoundLevels(p, true)));
}

/**
 * Loudness (dB, estimated) of a file's sound at a media time: NaN while it's still being read or
 * when the file has none. Starts reading it (from there) the first time it's asked for.
 */
export function soundLevelAt(path: string, mediaUs: number): number {
  wantSound(path, false, mediaUs);
  const db = kept(path);
  return db ? levelAt(db, mediaUs) : NaN;
}

/** For checks: how much of a file's loudness is known. */
export const soundLevelsInfo = levelsInfo;
