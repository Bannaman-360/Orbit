// Plays the edit: finds what is on screen at the playhead (one clip, or two during a
// transition), keeps their decoders fed, and pre-rolls the next clip shortly before
// it is needed so cuts and transitions are seamless.

import { TrackDecoder } from '@ace/engine';
import { clipStarts, connectedSpan, speedAt, stackAt, timelineDuration, type StackLayer, type Timeline, type TimelineClip, type Transition } from '@ace/project';
import type { EacLayout } from '@ace/media360';
import { mediaNow, type Media } from './media';
import { previewSource, type PreviewSource } from './proxy';
import { ReverseCache } from './reverseCache';

interface Slot {
  clipId: string;
  media: Media;
  /** Original file or a proxy (see proxy.ts). */
  source: PreviewSource;
  decoders: TrackDecoder[];
  /** Media time the decoders were last seeked to (NaN = must re-seek). */
  seekedTo: number;
  /** Timestamp of the frame last shown from this slot. */
  shownTs: number;
  /** Dragging backward shows keyframes; the exact frame is fetched here once the drag pauses. */
  refineTo?: number;
  /** The previous target (to tell which way the pointer is moving). */
  lastTarget: number;
  /** Share of recent refreshes its pictures weren't ready for. */
  behind: number;
  /** performance.now() of its last restart. */
  since: number;
  /** Pictures kept for dragging backward (made when first dragged backward). */
  reverse?: ReverseCache;
  /** When the kept pictures were first missed while dragging back. */
  backSince?: number;
  /** How fast the pointer goes back (media µs per ms), and where it was. */
  backSpeed?: number;
  backLast?: { t: number; us: number };
}

export interface LayerFrame {
  clip: TimelineClip;
  /** Index in the main row (track 0) or in the track clips (`tl.connected`). */
  index: number;
  /** 0 = main row, 1 = V2, … */
  track: number;
  /** Main row during a transition: the outgoing or the incoming clip. */
  role?: 'out' | 'in';
  media: Media;
  /** 360 layout of the frames (proxies are smaller than the original). */
  layout: EacLayout | null;
  /** 1 = original, 2/4/8 = proxy. */
  level: number;
  mediaUs: number;
  frames: VideoFrame[];
}

export interface TickResult {
  /** The main (outgoing, during a transition) clip — what the inspector edits. */
  clip: TimelineClip;
  index: number;
  media: Media;
  mediaUs: number;
  frames: VideoFrame[] | null;
  /** Everything to draw, bottom first: the main row ([clip] or [outgoing, incoming]), then V2, V3… Null while decoding. */
  layers: LayerFrame[] | null;
  transition?: Transition;
  progress: number;
}

const PREROLL_US = 1_200_000;
/** Speeds this computer turned out not to decode a source at. */
const tooFast = new WeakMap<PreviewSource, number>();
/** How long a scrub restart may take before a newer target replaces it. */
const RESTART_WAIT_MS = 150;
/** No new seek for this long = the user stopped dragging. */
const DRAG_PAUSE_MS = 120;
/**
 * Pictures this big (pixels, one lens) take long to decode from a keyframe: holding the left arrow
 * there shows the kept smaller pictures (as when dragging back), and the sharp one once let go.
 */
const BIG_PICTURE = 9e6;
/** A held key that hasn't repeated for this long has been let go of (in case its keyup was missed). */
const HOLD_GONE_MS = 400;
/** Holding the key: a run from the keyframe is let land (it takes longer on big pictures) before aiming again. */
const HELD_RESTART_WAIT_MS = 600;
/** After a step back on big pictures, the kept pictures are made for this long (in case the key is held). */
const WARM_MS = 2000;

export class TimelinePlayer {
  /** Keeps pictures for dragging backward (off: only keyframes, as before; for comparing). */
  static keepBackward = true;
  time = 0;
  playing = false;
  /** Forward playback speed (JKL shuttle: 1, 2, 4, 8). Sound plays only at 1. */
  rate = 1;
  stalls = 0;
  private lastTick: number | null = null;
  private stallStart: number | null = null;
  private slots = new Map<string, Slot>();
  private lastSeekAt = 0;
  /** Got here by the arrow keys (not a drag): only the exact frame is shown. */
  private stepping = false;
  /** When the last repeat of a held step back came (0: not holding). */
  private holdAt = 0;
  /** When the last step back came (0: the last move wasn't one). */
  private backAt = 0;
  /** How long a screen refresh takes (ms). */
  private refreshMs = 1000 / 60;
  /** Called when playback starts, stops, seeks or crosses a cut (audio follows). */
  onTransport?: (playing: boolean, time: number) => void;

  constructor(private getTimeline: () => Timeline) {}

  get duration() {
    return timelineDuration(this.getTimeline());
  }

  play() {
    if (this.time >= this.duration - 20_000) this.seek(0);
    this.playing = true;
    this.stepping = false;
    this.holdAt = 0;
    this.backAt = 0;
    this.lastTick = null;
    this.onTransport?.(true, this.time);
  }

  pause() {
    this.playing = false;
    this.onTransport?.(false, this.time);
  }

  seek(T: number) {
    this.lastSeekAt = performance.now();
    this.stepping = false;
    this.holdAt = 0;
    this.backAt = 0;
    this.time = Math.max(0, Math.min(T, Math.max(0, this.duration - 1)));
    this.resync();
    this.onTransport?.(this.playing, this.time);
  }

  /**
   * Steps `frames` frames (arrow keys). Not a drag: the exact frame comes up, nothing on the way
   * (no keyframe or small stand-in while going back). Presses quicker than the frames can be
   * decoded add up; the picture catches up to where they lead.
   * `held`: a repeat of a held key. Holding the left arrow on big pictures steps through the
   * kept smaller ones (each a whole run from the keyframe would take half a second); the sharp
   * frame comes up once the key is let go of.
   */
  step(frames: number, fps: number, held = false) {
    this.pause();
    this.lastSeekAt = 0;
    this.stepping = true;
    this.holdAt = held && frames < 0 ? performance.now() : 0;
    this.backAt = frames < 0 ? performance.now() : 0;
    this.time = Math.max(0, Math.min(this.time + (frames * 1e6) / fps, Math.max(0, this.duration - 1)));
    this.resync();
    this.onTransport?.(this.playing, this.time);
  }

  /** A key was let go of: a held step back ends (the sharp frame comes up). */
  releaseHold() {
    this.holdAt = 0;
  }

  /** Holding the left arrow (and the key still repeating). */
  private get holdingBack() {
    return this.holdAt > 0 && this.stepping && !this.playing && performance.now() - this.holdAt < HOLD_GONE_MS;
  }

  /** Holding the left arrow on this clip steps through the kept smaller pictures. */
  private heldBack(s: Slot) {
    return this.holdingBack && this.bigOriginal(s);
  }
  private bigOriginal(s: Slot) {
    const t = s.media.tracks[0];
    return s.source.level === 1 && TimelinePlayer.keepBackward && !!t && t.width * t.height > BIG_PICTURE;
  }
  /**
   * Just stepped back on big pictures: the kept pictures for here are made meanwhile, so that
   * holding the key (it repeats after a moment) doesn't start with a wait.
   */
  private warmBack(s: Slot) {
    return this.backAt > 0 && this.stepping && !this.playing && performance.now() - this.backAt < WARM_MS && this.bigOriginal(s);
  }

  /**
   * Starts every clip's decoding again (after the graphics device was lost: the decoders and the
   * pictures they hold may belong to it). For a few seconds after, a decoder that fails is
   * replaced too, since the crash can reach it a moment later.
   */
  restart() {
    for (const id of [...this.slots.keys()]) this.drop(id);
    this.healUntil = performance.now() + 5000;
  }
  private healUntil = 0;

  /** Re-sync after the timeline was edited (clip trimmed, moved, removed…). */
  invalidate() {
    this.resync();
    this.time = Math.min(this.time, Math.max(0, this.duration - 1));
  }

  private resync() {
    for (const s of this.slots.values()) s.seekedTo = Number.NaN;
  }

  private slotFor(clip: TimelineClip, media: Media, mediaUs: number): Slot {
    let s = this.slots.get(clip.id);
    const source = previewSource(media);
    // (Shortly after a graphics crash a decoder can fail: it is made again.)
    const healing = !!s && this.healUntil > performance.now() && s.decoders.some((d) => d.failed);
    if (s && (s.media !== media || s.source !== source || healing)) {
      this.drop(clip.id);
      s = undefined;
    }
    if (!s) {
      s = { clipId: clip.id, media, source, decoders: source.tracks.map((t) => new TrackDecoder(source.reader, t)), seekedTo: Number.NaN, shownTs: -1, lastTarget: Number.NaN, behind: 0, since: 0 };
      this.slots.set(clip.id, s);
    }
    const dragging = !this.playing && performance.now() - this.lastSeekAt < DRAG_PAUSE_MS;
    if (Number.isNaN(s.seekedTo)) {
      s.since = performance.now();
      // Scrubbing: while a restart hasn't shown its first frame yet, don't restart again on
      // every tiny pointer move (that would never show anything); retarget after it lands
      // or after RESTART_WAIT_MS.
      const settling = Math.max(0, ...s.decoders.map((d) => d.settlingMs));
      // (No need to wait when the decoders are on their way there anyway: stepping back a frame
      // while the last step is still being decoded just aims a little lower.)
      const reached = !dragging && s.decoders.every((d) => d.reaches(mediaUs));
      if (this.heldBack(s) && s.reverse?.has(mediaUs)) {
        // Holding the left arrow, and the kept picture is there: the decoders wait for the key to be
        // let go of (a run from the keyframe on every step would only slow the kept pictures down).
        s.seekedTo = mediaUs;
        s.refineTo = mediaUs;
        s.lastTarget = mediaUs;
      } else if (reached || !(settling > 0 && settling < (this.heldBack(s) ? HELD_RESTART_WAIT_MS : RESTART_WAIT_MS) && !this.playing)) {
        // Which way is the pointer moving? (Not compared with the picture: while dragging
        // backward the picture is a keyframe behind the pointer.)
        const backward = Number.isFinite(s.lastTarget) && mediaUs < s.lastTarget - 1000;
        const keepBackward = s.refineTo !== undefined && mediaUs <= s.refineTo + 1000;
        s.lastTarget = mediaUs;
        // (A preview copy has a keyframe every quarter second and small pictures: going back to the
        // exact frame is quick, so the picture follows the pointer frame by frame.)
        if (dragging && (backward || keepBackward) && s.source.level === 1) {
          // Dragging backward: show the keyframe just before the pointer (one frame to
          // decode, and it moves the same way as the hand); fetch the exact frame later.
          const kt = s.decoders[0]!.keyframeTimeBefore(mediaUs);
          for (const d of s.decoders) d.seek(kt, false);
          s.seekedTo = kt;
          s.refineTo = mediaUs;
        } else {
          // (Going back without dragging, a step say: only its own frame, never the ones on the
          // way from the keyframe, which would be behind it and then climb up to it.)
          const back = s.shownTs >= 0 && mediaUs < s.shownTs - 1000;
          for (const d of s.decoders) d.seek(mediaUs, !this.playing && (dragging || !back));
          s.seekedTo = mediaUs;
          s.refineTo = undefined;
          s.lastTarget = mediaUs;
        }
      }
    } else if (s.refineTo !== undefined && !dragging && !this.heldBack(s)) {
      // The drag paused (or the held key was let go of): now get the exact frame (the picture that
      // is up stays until it's ready).
      for (const d of s.decoders) d.seek(s.refineTo, false);
      s.seekedTo = s.refineTo;
      s.refineTo = undefined;
    }
    return s;
  }

  private drop(id: string) {
    const s = this.slots.get(id);
    if (s) for (const d of s.decoders) d.close();
    s?.reverse?.close();
    this.slots.delete(id);
  }

  tick(now: number): TickResult | null {
    const tl = this.getTimeline();
    const st = stackAt(tl, this.time);
    if (!st) {
      for (const id of [...this.slots.keys()]) this.drop(id);
      return null;
    }
    const visible: StackLayer[] = st.layers;
    const main = visible.filter((v) => v.track === 0);
    const L = { a: main[0]!, transition: st.transition, progress: st.progress };
    const keep = new Set(visible.map((v) => v.clip.id));

    // Pre-roll the clips that come on screen next: on the main row, and on the tracks above.
    const prerolls: { clip: TimelineClip; media: Media }[] = [];
    if (this.playing) {
      const last = main[main.length - 1]!;
      const next = tl.clips[last.index + 1];
      const soon = (clip: TimelineClip, start: number) => {
        const nm = mediaNow(clip.mediaPath);
        if (nm && !keep.has(clip.id) && start > this.time && start - this.time < PREROLL_US) {
          prerolls.push({ clip, media: nm });
          keep.add(clip.id);
        }
      };
      if (next) soon(next, clipStarts(tl)[last.index + 1]!);
      for (const c of tl.connected) if (!tl.tracks.find((t) => t.id === c.trackId)?.hidden) soon(c, connectedSpan(c).start);
    }
    for (const id of [...this.slots.keys()]) if (!keep.has(id)) this.drop(id);

    let holding = false;
    const layers: (LayerFrame | null)[] = visible.map((v) => {
      const media = mediaNow(v.clip.mediaPath);
      if (!media) return null;
      const speed = speedAt(v.clip, v.mediaUs);
      // Playing too fast to decode everything (see below): keyframes only, until it slows down.
      const known = this.slots.get(v.clip.id);
      const skim = this.playing && !!known && speed > (tooFast.get(known.source) ?? Infinity);
      if (known && known.decoders[0]!.skim !== skim) {
        for (const d of known.decoders) if (skim) d.startSkim(); else if (this.playing) d.endSkim(v.mediaUs, speed * 150_000); else d.endSkim(v.mediaUs, Infinity);
        if (!this.playing) known.seekedTo = Number.NaN;
      }
      const slot = this.slotFor(v.clip, media, v.mediaUs);
      for (const d of slot.decoders) {
        d.pace = this.playing ? speed * this.rate * this.refreshMs * 1000 : 0;
        // Paused: the last few frames stay, for stepping back.
        d.keepBehind(this.playing ? 0 : visible.length === 1 ? 8 : 3);
        void d.pump();
      }
      // Paused (scrubbing / stepping): show the nearest decoded frame at or before the target
      // while decoding catches up. Playing: only the exact frame.
      // While dragging backward, stay on the keyframe (frames decoded after it would creep forward).
      const at = slot.refineTo !== undefined ? Math.min(v.mediaUs, slot.seekedTo) : v.mediaUs;
      // Holding the left arrow on big pictures: the kept picture for this very frame when it's there,
      // else the exact frame from the decoders, as for a single step.
      const held = this.heldBack(slot);
      if (held) {
        slot.reverse ??= new ReverseCache(media);
        const kept = slot.reverse.frameAt(v.mediaUs);
        // (Only the picture for this very frame, never the one before it while a stretch is made.)
        if (kept && slot.reverse.has(v.mediaUs) && (slot.shownTs < 0 || kept[0]!.timestamp <= slot.shownTs + 500)) {
          slot.shownTs = kept[0]!.timestamp;
          return { clip: v.clip, index: v.index, track: v.track, role: v.role, media, mediaUs: v.mediaUs, frames: kept, layout: slot.reverse.layout, level: slot.reverse.level };
        }
        // (Gone meanwhile, with the decoders not aimed here: aim them, and keep what is up until then.)
        if (slot.refineTo !== undefined) { slot.refineTo = undefined; slot.seekedTo = Number.NaN; holding = true; return null; }
      } else if (slot.refineTo !== undefined && slot.source.level === 1 && TimelinePlayer.keepBackward) {
        slot.reverse ??= new ReverseCache(media);
        const now = performance.now();
        if (slot.backLast && now > slot.backLast.t) slot.backSpeed = (slot.backSpeed ?? 0) * 0.8 + (Math.max(0, slot.backLast.us - v.mediaUs) / (now - slot.backLast.t)) * 0.2;
        slot.backLast = { t: now, us: v.mediaUs };
        const kept = slot.reverse.frameAt(v.mediaUs);
        // Never later than what is up (that would pull the picture the wrong way).
        if (kept && (slot.shownTs < 0 || kept[0]!.timestamp <= slot.shownTs + 500)) {
          slot.shownTs = kept[0]!.timestamp;
          slot.backSince = 0;
          return { clip: v.clip, index: v.index, track: v.track, role: v.role, media, mediaUs: v.mediaUs, frames: kept, layout: slot.reverse.layout, level: slot.reverse.level };
        }
        // Not made yet: keep what is up for a moment rather than jump to the keyframe.
        slot.backSince ||= performance.now();
        // (Unless the pointer goes back faster than stretches can be made: then keyframes, as before.)
        const outrun = (slot.backSpeed ?? 0) * slot.reverse.buildMs * 1.2 > slot.reverse.stretchUs;
        // (Longer while the first stretch is made: it's about as long as making one takes.)
        const wait = slot.reverse.stats.made ? 300 : Math.min(900, Math.max(250, slot.reverse.buildMs * 1.5));
        if (!outrun && performance.now() - slot.backSince < wait) { holding = true; return null; }
      } else {
        slot.backSince = 0;
        slot.backLast = undefined;
        slot.backSpeed = 0;
        if (this.warmBack(slot)) (slot.reverse ??= new ReverseCache(media)).warm(v.mediaUs);
        else slot.reverse?.idle();
      }
      const frames = slot.decoders.map((d) => (this.playing ? d.frameAt(at) : d.frameAtOrBefore(at)));
      // Stepping: never a frame before the one asked for (it would show the picture jumping back a
      // few frames, then up again); the one that is up stays until the right one is decoded.
      // (Ends within a millisecond of the playhead counts as before it, as frames are found that way;
      // the last frame of the file never does.)
      const frameUs = 1e6 / (media.fps || 30);
      if (this.stepping && !this.playing && frames.some((f) => f && f.timestamp + (f.duration || frameUs) <= Math.min(v.mediaUs + 1000, media.durationUs - 1000))) { holding = true; return null; }
      if (frames[0]) slot.shownTs = frames[0].timestamp;
      // Can't keep up? (Not counting the moment it takes to get going.)
      if (this.playing && speed > 1.2 && performance.now() - slot.since > 350) {
        slot.behind += ((frames.every(Boolean) ? 0 : 1) - slot.behind) * 0.1;
        if (slot.behind > 0.22 && !slot.decoders[0]!.skim) { tooFast.set(slot.source, speed * 0.9); slot.behind = 0; }
      } else slot.behind = 0;
      // With pictures left out, the halves of a 360 picture can be a moment apart: hold the last one.
      if (frames.length > 1 && frames.every(Boolean) && frames.some((f) => Math.abs(f!.timestamp - frames[0]!.timestamp) > 2000)) { holding = true; return null; }
      return frames.every((f): f is VideoFrame => f !== null)
        ? { clip: v.clip, index: v.index, track: v.track, role: v.role, media, mediaUs: v.mediaUs, frames, layout: slot.source.layout, level: slot.source.level }
        : null;
    });
    for (const pre of prerolls) {
      const slot = this.slotFor(pre.clip, pre.media, pre.clip.inUs);
      for (const d of slot.decoders) void d.pump();
    }
    const mainMedia = mediaNow(L.a.clip.mediaPath);
    if (!mainMedia) return null;
    const ready = layers.every((l): l is LayerFrame => l !== null);

    if (this.playing) {
      const dt = this.lastTick === null ? 0 : (now - this.lastTick) * 1000;
      if (dt > 3000 && dt < 40_000) this.refreshMs += (dt / 1000 - this.refreshMs) * 0.05;
      this.lastTick = now;
      if (ready || holding) {
        // After a decoder stall the video clock held still while audio kept going: resync audio.
        if (this.stallStart !== null && now - this.stallStart > 80) this.onTransport?.(true, this.time);
        this.stallStart = null;
        this.time = Math.min(this.time + Math.min(dt, 100_000) * this.rate, this.duration);
        if (this.time >= this.duration - 1) {
          this.time = Math.max(0, this.duration - 1);
          this.pause();
        }
      } else {
        this.stalls++;
        this.stallStart ??= now;
      }
    }
    return {
      clip: L.a.clip,
      index: L.a.index,
      media: mainMedia,
      mediaUs: L.a.mediaUs,
      frames: ready ? layers[0]!.frames : null,
      layers: ready ? (layers as LayerFrame[]) : null,
      transition: L.transition,
      progress: L.progress,
    };
  }

  /** The clip at the playhead plays faster than this computer can decode: fewer pictures are shown. */
  get skimming() {
    return this.playing && [...this.slots.values()].some((s) => s.decoders[0]!.skim);
  }

  /** Memory used by pictures kept for dragging backward (bytes). */
  get reverseBytes() {
    let n = 0;
    for (const s of this.slots.values()) n += s.reverse?.bytes ?? 0;
    return n;
  }
  /** For checking. */
  get reverseStats() {
    return [...this.slots.values()].map((s) => s.reverse && { level: s.reverse.level, ...s.reverse.stats });
  }

  /** State of the decoders, for diagnostics. */
  debug() {
    return [...this.slots.values()].map((s) => ({ seekedTo: s.seekedTo, refineTo: s.refineTo, shownTs: s.shownTs, dec: s.decoders.map((d) => d.debug()) }));
  }

  close() {
    for (const id of [...this.slots.keys()]) this.drop(id);
  }
}
