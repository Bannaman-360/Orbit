import { describe, expect, it } from 'vitest';
import { enhanceKey, newClip, type TimelineClip } from '@ace/project';
import { aiJobs, fmtLeft, jobsSummary, TimeLeft, type CopyState } from './aiJobs';

const clip = (path: string, enhance: TimelineClip['enhance'], speed = 1): TimelineClip => ({ ...newClip(path, 10e6, false), enhance, speed });
const keyOf = (c: TimelineClip) => `${c.mediaPath}|${enhanceKey(c)}`;
const name = (c: TimelineClip) => c.mediaPath.split('/').pop()!;

describe('AI progress', () => {
  const slow = clip('/v/a.mp4', { smooth: true }, 0.25);
  const sharp = clip('/v/b.mp4', { upscale: 2 });
  const both = clip('/v/c.mp4', { smooth: true, upscale: 4 }, 0.5);
  const plain = clip('/v/d.mp4', undefined);
  const states: Record<string, CopyState> = { '/v/a.mp4': { state: 'waiting' }, '/v/b.mp4': { state: 'making', fraction: 0.42 }, '/v/c.mp4': { state: 'failed', error: 'Decoding stalled' } };
  const stateOf = (c: TimelineClip) => states[c.mediaPath] ?? { state: 'none' };

  it('lists the copies the clips want, the one being made first', () => {
    const jobs = aiJobs([slow, sharp, both, plain], stateOf, keyOf);
    expect(jobs.map((j) => [name(j.clip), j.state, j.what])).toEqual([
      ['b.mp4', 'making', 'Sharper picture (2×)'],
      ['a.mp4', 'waiting', 'Smooth slow motion'],
      ['c.mp4', 'failed', 'Smooth slow motion and sharper picture (4×)'],
    ]);
    expect(jobs[0]!.fraction).toBe(0.42);
    expect(jobs[2]!.error).toBe('Decoding stalled');
  });

  it('shows a copy shared by two clips once, and 360 clips are never upscaled', () => {
    const again = { ...slow, id: 'other' };
    const jobs = aiJobs([slow, again], stateOf, keyOf);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.clips).toBe(2);
    expect(aiJobs([both], stateOf, keyOf, () => true)[0]!.what).toBe('Smooth slow motion');
  });

  it('sums it up for the status bar', () => {
    expect(jobsSummary(aiJobs([slow, sharp, both], stateOf, keyOf), name)).toBe('Sharper picture (2×): b.mp4 42% (1 waiting, 1 couldn’t be made)');
    expect(jobsSummary(aiJobs([both], stateOf, keyOf), name)).toBe('AI: 1 copy couldn’t be made');
    expect(jobsSummary(aiJobs([plain], stateOf, keyOf), name)).toBeNull();
    expect(jobsSummary(aiJobs([slow], () => ({ state: 'ready' }), keyOf), name)).toBeNull();
  });

  it('works out the time left, and how long a job has been stuck', () => {
    const t = new TimeLeft();
    expect(t.update([{ key: 'k', fraction: 0.1 }], 0).get('k')).toEqual({ left: null, still: 0 });
    // 10 s for 10%: the 80% left takes 80 s.
    expect(t.update([{ key: 'k', fraction: 0.2 }], 10_000).get('k')!.left).toBeCloseTo(80);
    expect(t.update([{ key: 'k', fraction: 0.2 }], 50_000).get('k')!.still).toBe(40);
    // Forgotten once it's gone; a restart starts again.
    t.update([], 60_000);
    expect(t.update([{ key: 'k', fraction: 0 }], 61_000).get('k')).toEqual({ left: null, still: 0 });
    expect(fmtLeft(42)).toBe('about 40 s left');
    expect(fmtLeft(185)).toBe('about 3 min left');
    expect(fmtLeft(3600 + 20 * 60)).toBe('about 1 h 20 min left');
  });
});
