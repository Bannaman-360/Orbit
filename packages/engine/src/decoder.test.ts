// Stepping back through long-GOP video: a decoder that is still on its way to the target
// aims lower instead of starting over, and catching up doesn't wait for screen refreshes.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TrackDecoder } from './decoder';
import type { SampleRef, VideoTrackInfo } from './source';

const F = 1e6 / 30;
const GOP = 30;

/** A pretend hardware decoder: frames come out in order, a moment after they go in. */
class FakeDecoder {
  static decodes = 0;
  /** Frames out and not let go of yet (a hardware decoder has only a few). */
  static held = 0;
  static maxHeld = 0;
  state: 'unconfigured' | 'configured' | 'closed' = 'unconfigured';
  decodeQueueSize = 0;
  private gen = 0;
  constructor(private init: { output: (f: unknown) => void; error: (e: Error) => void }) {}
  configure() { this.state = 'configured'; }
  reset() { this.gen++; this.decodeQueueSize = 0; this.state = 'unconfigured'; }
  close() { this.gen++; this.state = 'closed'; }
  decode(c: { timestamp: number; duration: number }) {
    FakeDecoder.decodes++;
    this.decodeQueueSize++;
    const g = this.gen;
    setTimeout(() => {
      if (g !== this.gen) return;
      this.decodeQueueSize--;
      FakeDecoder.held++;
      FakeDecoder.maxHeld = Math.max(FakeDecoder.maxHeld, FakeDecoder.held);
      let open = true;
      this.init.output({ timestamp: c.timestamp, duration: c.duration, close() { if (open) { open = false; FakeDecoder.held--; } } });
    }, 1);
  }
  flush() { return new Promise((r) => setTimeout(r, 5)); }
}

const g = globalThis as Record<string, unknown>;
beforeEach(() => {
  FakeDecoder.decodes = 0;
  FakeDecoder.held = 0;
  FakeDecoder.maxHeld = 0;
  g.VideoDecoder = FakeDecoder;
  g.EncodedVideoChunk = class { constructor(o: object) { Object.assign(this, o); } };
});
afterEach(() => {
  delete g.VideoDecoder;
  delete g.EncodedVideoChunk;
  // Never more frames held at once than a hardware decoder can give.
  expect(FakeDecoder.maxHeld).toBeLessThanOrEqual(8);
});

function track(n = 90): VideoTrackInfo {
  const samples: SampleRef[] = Array.from({ length: n }, (_, i) => ({ offset: i * 10, size: 10, timestamp: Math.round(i * F), duration: Math.round(F), dts: Math.round(i * F), isSync: i % GOP === 0 }));
  return { id: 1, codec: 'hvc1', width: 64, height: 32, samples, fps: 30, turns: 0 };
}
const reader = { size: 1e6, read: async (_o: number, len: number) => new Uint8Array(len) };
/** Waits for the frame at frame number `i` without anything else calling pump() (no screen refreshes). */
async function frameAt(d: TrackDecoder, i: number, ms = 2000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const f = d.frameAtOrBefore(Math.round(i * F) + 10);
    if (f && Math.abs(f.timestamp - Math.round(i * F)) < 2) return true;
    if (f && f.timestamp > Math.round(i * F) + 2) return false;
    await d.nextFrame(20);
  }
  return false;
}

describe('TrackDecoder stepping back', () => {
  it('a step back to a frame the decoder has not reached yet carries on from the same keyframe', async () => {
    const d = new TrackDecoder(reader, track());
    expect(d.seek(Math.round(55 * F))).toBe(true);
    // Straight away (nothing decoded yet): two more steps back.
    expect(d.seek(Math.round(54 * F))).toBe(false);
    expect(d.seek(Math.round(53 * F))).toBe(false);
    expect(await frameAt(d, 53)).toBe(true);
    // From the keyframe at 30 to 53 once, plus what is read ahead: not three runs.
    expect(FakeDecoder.decodes).toBeLessThan(23 + 16);
    d.close();
  });

  it('a step back past what was already decoded starts again from the keyframe, and lands exactly', async () => {
    const d = new TrackDecoder(reader, track());
    d.seek(Math.round(55 * F));
    expect(await frameAt(d, 55)).toBe(true);
    expect(d.reaches(Math.round(54 * F))).toBe(false);
    expect(d.seek(Math.round(54 * F))).toBe(true);
    expect(await frameAt(d, 54)).toBe(true);
    // Across a keyframe: the one before.
    d.seek(Math.round(29 * F));
    expect(await frameAt(d, 29)).toBe(true);
    d.close();
  });

  it('paused, the last few frames are kept, so stepping back a frame or two is instant', async () => {
    const d = new TrackDecoder(reader, track());
    d.keepBehind(3);
    d.seek(Math.round(55 * F));
    expect(await frameAt(d, 55)).toBe(true);
    for (const i of [54, 53, 52]) {
      expect(d.seek(Math.round(i * F))).toBe(false);
      expect(d.frameAtOrBefore(Math.round(i * F) + 10)?.timestamp).toBe(Math.round(i * F));
    }
    // And forward again over the same frames.
    expect(d.seek(Math.round(53 * F))).toBe(false);
    expect(d.frameAtOrBefore(Math.round(53 * F) + 10)?.timestamp).toBe(Math.round(53 * F));
    // Further back than that: a new run, exact.
    expect(d.seek(Math.round(48 * F))).toBe(true);
    expect(await frameAt(d, 48)).toBe(true);
    // Playing: none kept.
    d.keepBehind(0);
    expect(d.debug().behind).toEqual([]);
    d.close();
  });

  it('holding the key back, then forward: lands where the presses add up to', async () => {
    const d = new TrackDecoder(reader, track(120));
    d.keepBehind(3);
    d.seek(Math.round(75 * F));
    expect(await frameAt(d, 75)).toBe(true);
    // Presses quicker than frames come out, with screen refreshes in between.
    for (let i = 74; i >= 20; i--) {
      d.seek(Math.round(i * F));
      for (let r = 0; r < 3; r++) { d.frameAtOrBefore(Math.round(i * F) + 10); void d.pump(); await new Promise((res) => setTimeout(res, 1)); }
    }
    expect(await frameAt(d, 20)).toBe(true);
    for (let i = 21; i <= 26; i++) {
      d.seek(Math.round(i * F));
      expect(await frameAt(d, i)).toBe(true);
    }
    for (let i = 25; i >= 18; i--) {
      d.seek(Math.round(i * F));
      expect(await frameAt(d, i)).toBe(true);
    }
    // Never more held than a hardware decoder can give.
    expect(FakeDecoder.maxHeld).toBeLessThanOrEqual(8);
    d.close();
  });

  it('aiming further on and then back a little still lands on the exact frame', async () => {
    const d = new TrackDecoder(reader, track(120));
    d.keepBehind(3);
    d.seek(Math.round(35 * F));
    expect(await frameAt(d, 35)).toBe(true);
    d.seek(Math.round(38 * F));
    expect(await frameAt(d, 38)).toBe(true);
    d.seek(Math.round(36 * F));
    expect(await frameAt(d, 36)).toBe(true);
    // On, then back before getting there; then on and back after getting there.
    d.seek(Math.round(50 * F));
    d.seek(Math.round(44 * F));
    expect(await frameAt(d, 44)).toBe(true);
    d.seek(Math.round(55 * F));
    expect(await frameAt(d, 55)).toBe(true);
    d.seek(Math.round(47 * F));
    expect(await frameAt(d, 47)).toBe(true);
    d.seek(Math.round(48 * F));
    expect(await frameAt(d, 48)).toBe(true);
    d.close();
  });

  it('while on its way to a target, a frame kept behind is not shown for a later moment', async () => {
    const d = new TrackDecoder(reader, track(120));
    d.keepBehind(3);
    d.seek(Math.round(58 * F));
    // Part way there (some frames on the way are kept behind), aim a little lower.
    while ((d.debug().behind.at(-1) ?? 0) < 40 * F) await new Promise((r) => setTimeout(r, 0));
    d.seek(Math.round(55 * F));
    const seen: number[] = [];
    for (let n = 0; n < 200; n++) {
      const f = d.frameAtOrBefore(Math.round(55 * F) + 10);
      if (f && seen[seen.length - 1] !== f.timestamp) seen.push(f.timestamp);
      if (f?.timestamp === Math.round(55 * F)) break;
      await d.nextFrame(5);
    }
    expect(seen).toEqual([Math.round(55 * F)]);
    d.close();
  });

  it('catching up after a restart does not wait for screen refreshes', async () => {
    const d = new TrackDecoder(reader, track());
    d.seek(Math.round(59 * F));
    const t0 = Date.now();
    expect(await frameAt(d, 59)).toBe(true);
    // 30 frames at about 1 ms each, not 6 refreshes' worth of 5 frames.
    expect(Date.now() - t0).toBeLessThan(500);
    d.close();
  });
});
