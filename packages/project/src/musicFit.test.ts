import { describe, expect, it } from 'vitest';
import { fitMusic, fittedBeats, type FitGrid, type MusicFit } from './musicFit';

const S = 1e6;
/** A 64 s song at 120 BPM: 32 bars in four 8-bar sections A B A B, with an offbeat start (0.25 s pickup). */
function song(confidence = 0.8): { grid: FitGrid; durationUs: number } {
  const beats = Array.from({ length: 128 }, (_, i) => 0.25 + i * 0.5);
  const downbeats = Array.from({ length: 32 }, (_, i) => i * 4);
  const bars = downbeats.map((_, b) => (Math.floor(b / 8) % 2 === 0 ? [1, 2, 3, 2, 1] : [3, 1, 0, 2, 4]).map((v) => v + (b % 3) * 0.05));
  return { grid: { beats, downbeats, confidence, bars }, durationUs: 64.5 * S };
}
const endOf = (f: MusicFit) => Math.max(...f.pieces.map((p) => p.atUs + (p.outUs - p.inUs) / f.speed));
const downbeatUs = (g: FitGrid) => g.downbeats.map((k) => Math.round(g.beats[k]! * S));

describe('fitMusic', () => {
  for (const targetS of [30, 41.3, 120]) {
    it(`lands exactly on ${targetS} s, keeping start and end, joining at bar lines`, () => {
      const { grid, durationUs } = song();
      const f = fitMusic(grid, durationUs, targetS * S);
      expect(f.mode).toBe('bars');
      expect(Math.abs(f.speed - 1)).toBeLessThanOrEqual(0.03);
      expect(Math.abs(endOf(f) - targetS * S)).toBeLessThan(1000);
      expect(f.pieces[0]!.inUs).toBe(0);
      expect(f.pieces[f.pieces.length - 1]!.outUs).toBe(durationUs);
      const db = downbeatUs(grid);
      for (const p of f.pieces.slice(1)) {
        // Each piece's downbeat (after its crossfade lead-in) is a bar line, and lands on the join.
        expect(db).toContain(p.inUs + Math.round(p.fadeInUs * f.speed));
        const prev = f.pieces[f.pieces.indexOf(p) - 1]!;
        const join = prev.atUs + (prev.outUs - prev.inUs) / f.speed;
        expect(Math.abs(p.atUs + p.fadeInUs - join)).toBeLessThan(2000);
      }
    });
  }

  it('keeps the first and last four bars whole', () => {
    const { grid, durationUs } = song();
    const f = fitMusic(grid, durationUs, 30 * S);
    const db = downbeatUs(grid);
    expect(f.pieces[0]!.outUs).toBeGreaterThanOrEqual(db[4]!);
    expect(f.pieces[f.pieces.length - 1]!.inUs).toBeLessThanOrEqual(db[28]!);
  });

  it('joins on phrase lines (every 4 bars) when the music repeats', () => {
    const { grid, durationUs } = song();
    const f = fitMusic(grid, durationUs, 40.5 * S);
    const db = downbeatUs(grid);
    for (let i = 1; i < f.pieces.length; i++) {
      const outBar = db.findIndex((t) => t >= f.pieces[i - 1]!.outUs);
      const inBar = db.indexOf(f.pieces[i]!.inUs + Math.round(f.pieces[i]!.fadeInUs * f.speed));
      expect((inBar - outBar) % 4).toBe(0);
    }
  });

  it('plays the whole song a touch faster when it is nearly the right length', () => {
    const { grid, durationUs } = song();
    const f = fitMusic(grid, durationUs, 63.5 * S);
    expect(f.pieces).toHaveLength(1);
    expect(f.speed).toBeCloseTo(64.5 / 63.5, 6);
  });

  it('fades out when there is no clear beat', () => {
    const { grid, durationUs } = song(0.05);
    const f = fitMusic(grid, durationUs, 30 * S);
    expect(f.mode).toBe('fade');
    expect(f.pieces).toHaveLength(1);
    expect(f.pieces[0]!.outUs).toBe(30 * S);
    expect(f.pieces[0]!.fadeOutUs).toBe(2 * S);
  });

  it('fades out when too short to keep the start and the end', () => {
    const { grid, durationUs } = song();
    expect(fitMusic(grid, durationUs, 8 * S).mode).toBe('fade');
  });

  it('plays a beatless song again, crossfaded, to fill a longer edit', () => {
    const { grid, durationUs } = song(0.05);
    const f = fitMusic(grid, durationUs, 150 * S);
    expect(f.pieces.length).toBe(3);
    expect(Math.abs(endOf(f) - 150 * S)).toBeLessThan(1000);
    expect(f.pieces[1]!.fadeInUs).toBeGreaterThan(0);
    expect(f.pieces[2]!.fadeOutUs).toBeGreaterThan(0);
  });
});

describe('fittedBeats', () => {
  it('gives steady beats from the start to the end of the fitted song', () => {
    const { grid, durationUs } = song();
    const f = fitMusic(grid, durationUs, 30 * S);
    const b = fittedBeats(f, grid);
    expect(Math.abs(b[0]! - 250_000 / f.speed)).toBeLessThan(2);
    for (let i = 1; i < b.length; i++) expect(Math.abs(b[i]! - b[i - 1]! - 500_000 / f.speed)).toBeLessThan(3000);
    expect(b[b.length - 1]!).toBeLessThanOrEqual(30 * S);
    expect(b[b.length - 1]!).toBeGreaterThan(29 * S);
  });
});

describe('fitted songs on the timeline', async () => {
  const { applyMusicFit, unfitMusic, moveFitGroup, removeFitGroup, fitEndUs, fitGroupOf } = await import('./musicFit');
  const { emptyTimeline, newAudioClip } = await import('./timeline');
  const { grid, durationUs } = song();
  const music = { ...newAudioClip('/song.mp3', durationUs, 2 * S), volume: 0.6 };
  const tl = { ...emptyTimeline(), audio: [music] };

  it('writes the pieces as music clips that start where the song started and end on time', () => {
    const f = fitMusic(grid, durationUs, 30 * S);
    const t = applyMusicFit(tl, music.id, f, 4);
    expect(t.audio).toHaveLength(f.pieces.length);
    expect(t.audio[0]!.id).toBe(music.id);
    expect(t.audio.every((a) => a.volume === 0.6 && a.keepPitch && a.fit?.targetUs === 30 * S)).toBe(true);
    expect(Math.abs(fitEndUs(t, t.audio[0]!) - 32 * S)).toBeLessThan(1000);
  });

  it('fits again from the original, moves and removes as one, and goes back exactly', () => {
    const t1 = applyMusicFit(tl, music.id, fitMusic(grid, durationUs, 30 * S), 4);
    const t2 = applyMusicFit(t1, t1.audio[1]!.id, fitMusic(grid, durationUs, 45 * S), 4);
    expect(Math.abs(fitEndUs(t2, t2.audio[0]!) - 47 * S)).toBeLessThan(1000);
    expect(new Set(t2.audio.map((a) => a.fit!.group)).size).toBe(1);
    const moved = moveFitGroup(t2, t2.audio[1]!.id, t2.audio[1]!.startUs + S);
    expect(moved.audio.map((a) => a.startUs)).toEqual(t2.audio.map((a) => a.startUs + S));
    expect(fitGroupOf(moved, moved.audio[0]!)).toHaveLength(t2.audio.length);
    expect(unfitMusic(t2, t2.audio[t2.audio.length - 1]!.id).audio).toEqual([music]);
    expect(removeFitGroup(t2, t2.audio[0]!.id).audio).toEqual([]);
  });
});
