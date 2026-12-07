// Hardware video decoding for one track via WebCodecs, with seeking and a small
// look-ahead queue of decoded frames.

import type { ByteReader, SampleRef, VideoTrackInfo } from './source';

export interface DecoderSupport {
  supported: boolean;
  hardware: boolean | 'unknown';
  codec: string;
  detail?: string;
}

// Keep the configuration accepted for this recording, including across seeks and thumbnail reads.
const softwareFallback = new WeakSet<VideoTrackInfo>();
export function decoderConfig(track: VideoTrackInfo, hw: HardwareAcceleration = softwareFallback.has(track) ? 'no-preference' : 'prefer-hardware'): VideoDecoderConfig {
  return {
    codec: track.codec,
    codedWidth: track.width,
    codedHeight: track.height,
    description: track.description,
    hardwareAcceleration: hw,
    optimizeForLatency: false,
  };
}

/** Checks whether this machine can decode the track, and whether it can do so in hardware. */
export async function probeDecoder(track: VideoTrackInfo): Promise<DecoderSupport> {
  if (typeof VideoDecoder === 'undefined') return { supported: false, hardware: false, codec: track.codec, detail: 'WebCodecs unavailable' };
  try {
    const hwOnly = await VideoDecoder.isConfigSupported(decoderConfig(track, 'prefer-hardware'));
    if (hwOnly.supported) {
      softwareFallback.delete(track);
      return { supported: true, hardware: true, codec: track.codec };
    }
    const any = await VideoDecoder.isConfigSupported(decoderConfig(track, 'no-preference'));
    if (any.supported) softwareFallback.add(track);
    return { supported: !!any.supported, hardware: false, codec: track.codec };
  } catch (e) {
    return { supported: false, hardware: 'unknown', codec: track.codec, detail: String(e) };
  }
}

export interface DecoderStats {
  decoded: number;
  dropped: number;
  queued: number;
  errors: string[];
}

/** How close to its end a frame counts as possibly over (µs). */
const EDGE_US = 500;

export class TrackDecoder {
  private decoder: VideoDecoder;
  private frames: VideoFrame[] = [];
  private next = 0; // next sample index to feed (decode order)
  private discardBefore = 0; // µs: frames ending before this are dropped (seek accuracy)
  private generation = 0;
  private pumping = false;
  /** Keyframe (sample index) the current decode run started from. */
  private runKey = -1;
  /** performance.now() of the last restart, and whether a frame has come out since. */
  private restartAt = 0;
  private sinceRestart = 0;
  /** Timestamp of the latest frame out of the decoder in this run, kept or not (frames come out in time order). */
  private lastOut = -Infinity;
  /**
   * The frames just before the first queued one, kept while paused so that stepping back a frame
   * or two needs no new run from the keyframe (oldest first).
   */
  private behind: VideoFrame[] = [];
  /**
   * How many frames to keep behind (0 while playing). They come out of the same small pool as
   * the ones ahead, so fewer are decoded ahead meanwhile.
   */
  private history = 0;
  keepBehind(n: number) {
    this.history = n;
    while (this.behind.length > n) this.behind.shift()!.close();
  }
  readonly stats: DecoderStats = { decoded: 0, dropped: 0, queued: 0, errors: [] };

  /** Samples read from disk per request (fewer round trips when catching up). */
  static readBatch = 8;

  /** Decoded frames held ahead of the playhead. Hardware decoders have small frame pools, keep this low. */
  maxAhead = 5;

  /**
   * Media time one screen refresh covers while playing (µs; 0 = not playing). When that is more
   * than a frame, the ones in between are decoded but not kept, and decoding isn't paced by the screen.
   */
  pace = 0;
  private get fast() { return this.pace > this.frameUs * 1.15; }
  private readonly frameUs: number;
  private get stride() { return 2 ** Math.max(0, Math.floor(Math.log2((this.pace * 0.6) / this.frameUs))); }

  /**
   * Only decode keyframes: for playing faster than this computer can decode. Shows the nearest
   * one, so the picture keeps up with the clock.
   */
  get skim() { return this.skimming; }
  startSkim() { this.skimming = true; }
  /**
   * Back to every frame, from the next keyframe that can be ready in time (`lead` µs of media
   * ahead); until then the picture that is up stays.
   */
  endSkim(us: number, lead: number) {
    if (!this.skimming) return;
    this.skimming = false;
    const s = this.track.samples;
    let k = this.keyframeBefore(us) + 1;
    while (k < s.length && !(s[k]!.isSync && s[k]!.timestamp >= us + lead)) k++;
    // Frames were left out, so carrying on from here is not possible.
    if (k >= s.length || this.decoder.state !== 'configured') { this.runKey = -1; this.seek(us); return; }
    this.generation++;
    this.decoder.reset();
    this.decoder.configure(decoderConfig(this.track));
    while (this.frames.length > 1 && this.frames[1]!.timestamp <= us) this.frames.shift()!.close();
    for (const f of this.frames.splice(1)) f.close();
    this.forget();
    this.next = k;
    this.runKey = k;
    this.lastOut = -Infinity;
    this.discardBefore = s[k]!.timestamp;
    this.bridge = s[k]!.timestamp;
    this.restartAt = performance.now();
    this.sinceRestart = 0;
    void this.pump();
  }
  private skimming = false;
  /** Until this media time, the picture that is up stays. */
  private bridge = -Infinity;

  constructor(
    private readonly reader: ByteReader,
    readonly track: VideoTrackInfo,
  ) {
    this.frameUs = 1e6 / (track.fps || 30);
    this.decoder = this.createDecoder();
  }

  /** The decoder stopped by itself (an error, say the graphics process crashed); seek() makes a new one. */
  get failed() { return this.decoder.state === 'closed' && !this.shut; }
  private shut = false;

  private createDecoder() {
    const d = new VideoDecoder({
      // reset() discards everything queued, so frames arriving belong to the current run.
      output: (f) => this.onFrame(f, this.generation),
      error: (e) => { this.stats.errors.push(e.message); this.wake(); },
    });
    d.configure(decoderConfig(this.track));
    return d;
  }

  private onFrame(frame: VideoFrame, gen: number) {
    if (gen === this.generation) this.lastOut = Math.max(this.lastOut, frame.timestamp);
    if (gen !== this.generation || frame.timestamp + (frame.duration ?? 0) <= this.discardBefore) {
      // (On the way to the target: the last few are kept for stepping back.)
      if (gen === this.generation && !this.frames.length) this.retire(frame);
      else frame.close();
      if (gen === this.generation) {
        this.stats.dropped++;
        // On the way to the target after a restart: keep feeding the decoder rather than wait
        // for the next screen refresh (that would make every step back take several refreshes).
        void this.pump();
      }
      return;
    }
    this.stats.decoded++;
    this.sinceRestart++;
    // Playing fast: this picture would be gone before the screen's next refresh. (Which ones are
    // kept depends on their place alone, so both halves of a 360 picture keep the same ones.)
    if (this.fast && !this.skimming && this.frames.length && frame.timestamp > this.target && Math.round(frame.timestamp / this.frameUs) % this.stride) {
      frame.close();
      this.stats.dropped++;
      void this.pump();
      return;
    }
    this.frames.push(frame);
    this.frames.sort((a, b) => a.timestamp - b.timestamp);
    // Frames left out just before this one (aiming further on meanwhile): the ones before the gap
    // are of no use any more, and showing one of them would be the wrong picture.
    const j = this.frames.indexOf(frame);
    if (j > 0 && !this.fast && this.place(this.frames[j - 1]!.timestamp) !== this.place(frame.timestamp) - 1) {
      for (const f of this.frames.splice(0, j)) f.close();
      this.forget();
    }
    this.wake();
    // Still on the way to the target: only the newest frame before it matters, so don't fill up
    // with the ones on the way (that would pace decoding by the screen's refreshes).
    while (this.frames.length > 1 && this.frames[1]!.timestamp <= this.target) this.retire(this.frames.shift()!);
    // Keep the decoder busy between screen refreshes while catching up after a restart.
    if (this.catchingUp || this.fast) void this.pump();
  }

  /** Presentation time of the keyframe at or before `us`. */
  keyframeTimeBefore(us: number): number {
    return this.track.samples[this.keyframeBefore(us)]!.timestamp;
  }

  /** Index of the last keyframe at or before `us` (in decode order). */
  private keyframeBefore(us: number): number {
    const s = this.track.samples;
    let k = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i]!.dts > us) break;
      // (A keyframe can be shown later than it is decoded: frames before it belong to the previous run.)
      if (s[i]!.isSync && s[i]!.timestamp <= us) k = i;
    }
    return k;
  }

  /**
   * Moves to media time `us`. If `us` lies ahead within the stretch already being decoded,
   * decoding simply carries on (cheap); otherwise it restarts from the keyframe before `us`.
   * `progressive`: keep frames from the keyframe onwards so something can be shown at once
   * while decoding catches up (scrubbing); otherwise frames before `us` are dropped.
   * Returns true if it had to restart.
   */
  seek(us: number, progressive = false): boolean {
    this.bridge = -Infinity;
    this.target = us;
    const k = this.keyframeBefore(us);
    if (this.fromBehind(us)) this.discardBefore = Math.min(this.discardBefore, us);
    const head = this.frames[0]?.timestamp ?? this.discardBefore;
    // (A decoder that failed has to be made again, from the keyframe.)
    const sameRun = !this.failed && this.sameRun(k);
    if (sameRun && !this.skimming && us < head - 1000 && this.notYetOut(us)) {
      // Back a little, to a frame this run hasn't reached yet (stepping back while the decoder
      // is still on its way from the keyframe): aim lower instead of starting over.
      this.discardBefore = us;
      for (const f of this.frames.splice(0)) f.close();
      void this.pump();
      return false;
    }
    // (The frame for `us` must be queued, or still to come and not to be left out.)
    const canContinue = sameRun && us >= head - 1000 && (this.queued(us) || this.notYetOut(us));
    if (canContinue) {
      // Same run: drop what is now behind us and keep going.
      if (!progressive) this.discardBefore = us;
      else this.discardBefore = Math.min(this.discardBefore, us);
      while (this.frames.length > 1 && this.frames[1]!.timestamp <= us) this.retire(this.frames.shift()!);
      void this.pump();
      return false;
    }
    this.generation++;
    for (const f of this.frames) f.close();
    this.frames = [];
    this.forget();
    if (this.decoder.state === 'configured') {
      this.decoder.reset();
      this.decoder.configure(decoderConfig(this.track));
    } else {
      if (this.decoder.state !== 'closed') this.decoder.close();
      this.decoder = this.createDecoder();
    }
    this.next = k;
    this.runKey = k;
    this.lastOut = -Infinity;
    // Progressive display only when moving forward: going backward, showing the keyframe and
    // then frames creeping forward towards the target feels like being pulled the wrong way.
    // Then the caller keeps showing the old picture until the exact frame is ready.
    const forward = us >= head;
    this.discardBefore = progressive && forward ? this.track.samples[k]!.timestamp : us;
    this.restartAt = performance.now();
    this.sinceRestart = 0;
    void this.pump();
    return true;
  }

  private sameRun(k: number) {
    return this.decoder.state === 'configured' && this.runKey >= 0 && k <= Math.max(this.next - 1, this.runKey) && k >= this.runKey;
  }
  /** A frame that has been passed: kept behind while paused, else let go of. */
  private retire(f: VideoFrame) {
    if (!this.history || this.skimming) { f.close(); return; }
    this.behind.push(f);
    while (this.behind.length > this.history) this.behind.shift()!.close();
  }
  private forget() {
    for (const f of this.behind) f.close();
    this.behind = [];
  }
  private order: number[] | null = null;
  /** Place of a frame in presentation order. */
  private place(ts: number) {
    const o = (this.order ??= this.track.samples.map((x) => x.timestamp).sort((a, b) => a - b));
    let lo = 0, hi = o.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (o[m]! <= ts + 2) lo = m; else hi = m - 1; }
    return lo;
  }
  /** Index in `behind` of the frame to show at `us`, if it's there and joins on to what is queued. */
  private behindFor(us: number): number {
    const b = this.behind;
    if (!b.length || this.skimming || b[0]!.timestamp > us + 1000) return -1;
    const head = this.frames[0];
    if (head ? head.timestamp <= us + 1000 : b[b.length - 1]!.timestamp !== this.lastOut) return -1;
    let i = b.length - 1;
    while (i > 0 && b[i]!.timestamp > us + 1000) i--;
    // It must be the frame for `us` itself, not just one before it (the decoder may still be on its way).
    if (this.place(b[i]!.timestamp) !== this.place(us + 1000)) return -1;
    // Every frame from there on must follow the one before (nothing left out in between).
    const chain = [...b.slice(i), ...(head ? [head] : [])];
    for (let j = 1; j < chain.length; j++) if (this.place(chain[j]!.timestamp) !== this.place(chain[j - 1]!.timestamp) + 1) return -1;
    return i;
  }
  /** Puts the kept frames from the one for `us` on back in front of the queue. */
  private fromBehind(us: number): boolean {
    const i = this.behindFor(us);
    if (i < 0) return false;
    this.frames = [...this.behind.splice(i), ...this.frames];
    return true;
  }

  /** The frame for `us` is in the queue. */
  private queued(us: number) {
    const want = this.place(us + 1000);
    return this.frames.some((f) => this.place(f.timestamp) === want);
  }
  /** The frame showing at `us` hasn't come out of the decoder yet in this run. */
  private notYetOut(us: number) {
    return this.lastOut < us + 1000 - this.frameUs;
  }
  /** Seeking to `us` (exactly) needs no restart: the current run will get there. */
  reaches(us: number): boolean {
    if (this.behindFor(us) >= 0) return true;
    const k = this.keyframeBefore(us);
    if (!this.sameRun(k) || this.skimming) return false;
    return this.queued(us) || this.notYetOut(us);
  }

  /** Still decoding towards the target after a restart (frames before it don't count). */
  private get catchingUp() {
    const last = this.frames[this.frames.length - 1];
    return !!last && last.timestamp < this.target;
  }
  private target = 0;
  /** After a restart, still short of the first frame that is kept. */
  private get discarding() {
    return this.frames.length === 0 && this.lastOut + this.frameUs < this.discardBefore;
  }

  /** True while a restart has not produced its first frame yet (and for how long). */
  get settlingMs(): number {
    return this.sinceRestart === 0 && this.runKey >= 0 ? performance.now() - this.restartAt : 0;
  }

  private get room() {
    // (A few more underway when most of them won't be kept.)
    // (Also while frames on the way to a target are let go of at once: none are held.)
    if (this.skimming) return 3;
    if (this.fast) return this.maxAhead + 8;
    // (Frames kept behind come out of the same small pool as the ones ahead.)
    const base = Math.max(2, this.maxAhead - this.behind.length);
    // On the way to a target, only as many more underway as are still short of it: the rest would
    // all be held once it's reached, and a hardware decoder with no frames left to give stops.
    return this.discarding ? Math.min(this.maxAhead + 8, base + this.shortOfTarget()) : base;
  }
  private shortOfTarget() {
    const s = this.track.samples;
    let n = 0;
    for (let i = this.next; i < s.length && n < 16 && s[i]!.dts < this.discardBefore - EDGE_US; i++) n++;
    return n;
  }
  /** Keeps the decoder fed until enough frames are queued. Safe to call often. */
  async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    const gen = this.generation;
    try {
      const samples = this.track.samples;
      while (
        gen === this.generation &&
        this.next < samples.length &&
        this.frames.length + this.decoder.decodeQueueSize < this.room &&
        this.decoder.state === 'configured'
      ) {
        // Read several upcoming samples in one go (they sit close together in the file):
        // far fewer round trips than one read per frame.
        const room = Math.max(1, this.room - this.frames.length - this.decoder.decodeQueueSize);
        const batch: SampleRef[] = [];
        let lo = Infinity, hi = 0;
        if (this.skimming) {
          while (this.next < samples.length && !samples[this.next]!.isSync) this.next++;
          const s = samples[this.next];
          if (!s) break;
          const data = await this.reader.read(s.offset, s.size);
          if (gen !== this.generation || this.decoder.state !== 'configured') break;
          this.next++;
          this.decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: s.timestamp, duration: s.duration, data }));
          continue;
        }
        for (let i = this.next; i < samples.length && batch.length < Math.min(TrackDecoder.readBatch, room); i++) {
          const s = samples[i]!;
          const nlo = Math.min(lo, s.offset), nhi = Math.max(hi, s.offset + s.size);
          if (batch.length && nhi - nlo > 24 * 1024 * 1024) break;
          batch.push(s);
          lo = nlo;
          hi = nhi;
        }
        const data = await this.reader.read(lo, hi - lo);
        if (gen !== this.generation || this.decoder.state !== 'configured') break;
        for (const s of batch) {
          this.next++;
          this.decoder.decode(
            new EncodedVideoChunk({ type: s.isSync ? 'key' : 'delta', timestamp: s.timestamp, duration: s.duration, data: data.subarray(s.offset - lo, s.offset - lo + s.size) }),
          );
        }
      }
      // Flush at end of stream so the last frames come out.
      if (gen === this.generation && this.next >= samples.length && this.decoder.state === 'configured') {
        await this.decoder.flush().catch(() => {});
      }
    } finally {
      this.pumping = false;
      this.stats.queued = this.frames.length;
    }
  }

  /**
   * The frame to show at `us`, or null if it has not been decoded yet.
   * Frames entirely before `us` are released.
   */
  frameAt(us: number): VideoFrame | null {
    this.target = us;
    while (this.frames.length > 1 && this.frames[1]!.timestamp <= us) this.retire(this.frames.shift()!);
    const f = this.frames[0];
    if (!f) return null;
    if (this.skimming || us < this.bridge) return f;
    const end = f.timestamp + (f.duration ?? 0);
    // Times are rounded to whole microseconds, so a frame can seem to last into the next one.
    // Right at that edge, wait for the next frame to be decoded before deciding (otherwise the
    // previous picture is taken for this moment, with the wrong stabilisation).
    const sure = this.frames.length > 1 || end - EDGE_US > us || this.isLastFrame(f);
    return f.timestamp <= us + 1000 && sure ? f : null;
  }

  private lastTs: number | null = null;
  private isLastFrame(f: VideoFrame) {
    this.lastTs ??= this.track.samples.reduce((m, s) => Math.max(m, s.timestamp), 0);
    return f.timestamp >= this.lastTs;
  }

  private waiters: (() => void)[] = [];
  private wake() {
    if (this.waiters.length) for (const w of this.waiters.splice(0)) w();
  }
  /**
   * Resolves when the next frame comes out of the decoder (or it fails or closes), or after
   * `ms` at most. For waiting on a frame without polling.
   */
  nextFrame(ms = 50): Promise<void> {
    return new Promise((res) => {
      const t = setTimeout(done, ms);
      function done() { clearTimeout(t); res(); }
      this.waiters.push(done);
    });
  }

  /**
   * Latest decoded frame at or before `us` (scrubbing: shows the nearest frame while
   * decoding catches up). Older frames are released.
   */
  frameAtOrBefore(us: number): VideoFrame | null {
    while (this.frames.length > 1 && this.frames[1]!.timestamp <= us + 1000) this.retire(this.frames.shift()!);
    const f = this.frames[0];
    return f && f.timestamp <= us + 1000 ? f : null;
  }

  debug() {
    return { behind: this.behind.map((f) => f.timestamp), skim: this.skimming, state: this.decoder.state, next: this.next, runKey: this.runKey, frames: this.frames.map((f) => f.timestamp), discardBefore: this.discardBefore, queue: this.decoder.decodeQueueSize, errors: this.stats.errors.slice(-2), pumping: this.pumping };
  }

  /** Releases frames and closes the decoder. */
  close() {
    this.shut = true;
    this.wake();
    this.generation++;
    for (const f of this.frames) f.close();
    this.frames = [];
    this.forget();
    if (this.decoder.state !== 'closed') this.decoder.close();
  }
}
