// Copy a clip's settings and paste chosen groups of them onto other clips (like Paste Attributes
// in Premiere, or copying edits in Insta360 Studio). Nothing here is saved in the project: the
// copied settings live in the app until something else is copied.

import type { Curve, KeyGroup } from './curves';
import { curvesNeutral, denoiseOn, wheelsNeutral } from './grading';
import { newId } from './id';
import { curveOf, keyframeNear, lookAt, sortKeys, type Keyframe } from './keyframes';
import { isIdentityXf, NEUTRAL_GRADE, type Look } from './look';
import type { Mask } from './masks';
import { NO_SOUND_FX } from './sound';
import type { Timeline, TimelineClip } from './timeline';

export type AttrGroup = 'grade' | 'qualifiers' | 'input' | 'view' | 'stabilize' | 'effects' | 'denoise' | 'placement' | 'masks' | 'lenses' | 'sound';

export const ATTR_GROUPS: { id: AttrGroup; label: string; detail: string }[] = [
  { id: 'grade', label: 'Color grade', detail: 'Light and color sliders, LUT strength, color wheels, curves, film look and shot match' },
  { id: 'qualifiers', label: 'Color ranges', detail: 'Corrections to one range of colors, like the greenery' },
  { id: 'input', label: 'Input color', detail: 'How the camera recorded color, like GP-Log' },
  { id: 'view', label: 'View and lens', detail: 'Where the view points, field of view, fisheye and lens' },
  { id: 'stabilize', label: 'Stabilization', detail: 'Smoothing, horizon, direction lock and crop' },
  { id: 'effects', label: 'Effects', detail: 'Grain, glow, light leaks, motion blur and the rest' },
  { id: 'denoise', label: 'Noise reduction', detail: 'Cleaning up grain in low light' },
  { id: 'placement', label: 'Position, size and crop', detail: 'Where the clip sits in the frame, and fill or fit' },
  { id: 'masks', label: 'Masks', detail: 'Blurred, pixelated, hidden or colored areas' },
  { id: 'lenses', label: 'Lens matching', detail: '360 clips: corrections to make the two lenses match' },
  { id: 'sound', label: 'Volume and sound', detail: 'Volume, EQ, compressor and wind reduction' },
];

/** The copied clip, and the moment it was copied at (where still values are read). */
export interface CopiedAttributes {
  clip: TimelineClip;
  atUs: number;
}

/** A snapshot of a clip's settings, so later changes to it don't change what is pasted. */
export function copyAttributes(clip: TimelineClip, atUs: number): CopiedAttributes {
  return { clip: JSON.parse(JSON.stringify(clip)) as TimelineClip, atUs };
}

/** Which keyframed values each group holds. */
const KEYED: Partial<Record<AttrGroup, KeyGroup>> = { grade: 'grade', view: 'view', effects: 'fx', placement: 'xf' };
const LOOK_FIELDS: Record<KeyGroup, (keyof Look)[]> = {
  view: ['yaw', 'pitch', 'roll', 'fov', 'fisheye', 'pan'],
  xf: ['xf'],
  grade: ['grade', 'wheels'],
  fx: ['fx', 'motionBlur'],
};
/** Switched-off settings (`off`) that belong to each group. */
const OFF_ROOTS: Partial<Record<AttrGroup, string[]>> = {
  grade: ['grade', 'wheels', 'curves', 'film', 'match'],
  qualifiers: ['qualifier'],
  effects: ['fx', 'motionBlur'],
  denoise: ['denoise'],
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const clone = <T>(x: T): T => (x === undefined ? x : (JSON.parse(JSON.stringify(x)) as T));

function takeFields(into: Look, from: Look, groups: KeyGroup[]): Look {
  const out = { ...into } as Record<string, unknown>;
  for (const g of groups) {
    for (const f of LOOK_FIELDS[g]) {
      if (from[f] === undefined) delete out[f];
      else out[f] = clone(from[f]);
    }
  }
  return out as unknown as Look;
}
const fieldsOf = (l: Look, g: KeyGroup) => LOOK_FIELDS[g].map((f) => l[f]);

/** The group's keyframed values change over the clip. */
export function animates(clip: TimelineClip, g: AttrGroup): boolean {
  const k = KEYED[g];
  if (!k || clip.keyframes.length < 2) return false;
  const first = fieldsOf(clip.keyframes[0]!.look, k);
  return clip.keyframes.some((kf) => !same(fieldsOf(kf.look, k), first));
}

/** Groups the clip has changed from a new clip's settings (these start ticked). */
export function changedGroups(clip: TimelineClip): AttrGroup[] {
  const looks = [clip.look, ...clip.keyframes.map((k) => k.look)];
  const any = (f: (l: Look) => boolean) => looks.some(f);
  const out: AttrGroup[] = [];
  if (any((l) => !same({ ...NEUTRAL_GRADE, ...l.grade }, NEUTRAL_GRADE) || !wheelsNeutral(l.wheels)) || !curvesNeutral(clip.curves) || clip.film || clip.match) out.push('grade');
  if (clip.qualifiers?.length) out.push('qualifiers');
  if ((clip.inputColor && clip.inputColor !== 'auto') || clip.wideColor !== undefined) out.push('input');
  if (any((l) => l.yaw !== 0 || l.pitch !== 0 || l.roll !== 0 || l.fov !== 100 || l.fisheye !== 0 || !!l.pan) || clip.lensMode || clip.lensFix || clip.lensLook) out.push('view');
  const s = clip.stabilize;
  if (s.smoothing !== 'off' || s.horizon || s.lock || s.crop || s.rolling) out.push('stabilize');
  if (any((l) => l.motionBlur > 0 || Object.values(l.fx ?? {}).some((v) => v > 0))) out.push('effects');
  if (denoiseOn(clip.denoise)) out.push('denoise');
  if (any((l) => !isIdentityXf(l.xf)) || clip.fit !== 'fill') out.push('placement');
  if (clip.masks?.length) out.push('masks');
  if (clip.lenses && Object.values(clip.lenses).some((v) => v && Object.keys(v).length)) out.push('lenses');
  if (clip.volume !== 1 || (clip.sound && !same({ ...NO_SOUND_FX, ...clip.sound }, NO_SOUND_FX))) out.push('sound');
  return out;
}

/** Drops a group's own curve from a keyframe (its values now follow the keyframe's curve). */
function withCurves(k: Keyframe, set: Partial<Record<KeyGroup, Curve | undefined>>): Keyframe {
  const curves = { ...k.curves };
  for (const [g, c] of Object.entries(set) as [KeyGroup, Curve | undefined][]) {
    if (c) curves[g] = c;
    else delete curves[g];
  }
  const { curves: _c, ...rest } = k;
  return Object.keys(curves).length ? { ...rest, curves } : rest;
}

/**
 * The changes that paste the chosen groups of `copied` onto `target` (one updateClip patch).
 * Keyframed values (view, color, effects, placement) that don't change on the copied clip are
 * set on the whole target clip, keyframes included. With `moves`, values that do change are
 * pasted as keyframes, timed from each clip's start, merged with the target's own keyframes.
 */
export function pasteAttributes(target: TimelineClip, copied: CopiedAttributes, groups: readonly AttrGroup[], moves = true): Partial<TimelineClip> {
  const src = copied.clip;
  const has = (g: AttrGroup) => groups.includes(g);
  const patch: Partial<TimelineClip> = {};

  // Values keyframed with the look.
  const keyed = groups.filter((g) => KEYED[g]);
  const moving = moves ? keyed.filter((g) => animates(src, g)).map((g) => KEYED[g]!) : [];
  const still = keyed.map((g) => KEYED[g]!).filter((k) => !moving.includes(k));
  if (keyed.length) {
    const now = lookAt(src.keyframes, src.look, copied.atUs);
    const unset = Object.fromEntries(still.map((k) => [k, undefined])) as Partial<Record<KeyGroup, undefined>>;
    let look = takeFields(target.look, now, still);
    let keys = target.keyframes.map((k) => withCurves({ ...k, look: takeFields(k.look, now, still) }, unset));
    if (moving.length) {
      const shift = target.inUs - src.inUs;
      const srcKeys = sortKeys(src.keyframes);
      const own = sortKeys(keys);
      const merged: Keyframe[] = own.map((k) => {
        const s = keyframeNear(srcKeys.map((x) => ({ ...x, t: x.t + shift })), k.t);
        const from = s ? s.look : lookAt(srcKeys, src.look, k.t - shift);
        const curves = Object.fromEntries(moving.map((g) => [g, s ? curveOf(s, g) : undefined]));
        return withCurves({ ...k, look: takeFields(k.look, from, moving) }, curves);
      });
      for (const s of srcKeys) {
        const t = s.t + shift;
        if (keyframeNear(own, t)) continue;
        // A new keyframe: the target's own values there, with the copied clip's moving ones.
        const before = [...own].reverse().find((k) => k.t < t);
        const theirs = Object.fromEntries((['view', 'xf', 'grade', 'fx'] as KeyGroup[]).filter((g) => !moving.includes(g)).map((g) => [g, before ? curveOf(before, g) : undefined]));
        const mine = Object.fromEntries(moving.map((g) => [g, curveOf(s, g)]));
        const look2 = takeFields(lookAt(own, look, t), s.look, moving);
        merged.push(withCurves({ id: newId('k'), t, look: look2, easing: s.easing, ...(s.bezier ? { bezier: s.bezier } : {}) }, { ...theirs, ...mine }));
      }
      keys = sortKeys(merged);
      // With keyframes the base look isn't used, but keep it like the first keyframe's values.
      look = takeFields(look, keys[0]!.look, moving);
    }
    if (has('view')) {
      // A pasted view replaces what smart reframe did to this clip.
      keys = keys.map(({ smart: _s, ...k }) => k);
      patch.smartReframed = undefined;
      patch.reframeBefore = undefined;
      patch.reframeShift = undefined;
    }
    patch.look = look;
    patch.keyframes = keys;
  }

  if (has('grade')) { patch.curves = clone(src.curves); patch.film = clone(src.film); patch.match = clone(src.match); }
  if (has('qualifiers')) patch.qualifiers = clone(src.qualifiers);
  if (has('input')) { patch.inputColor = src.inputColor; patch.wideColor = src.wideColor; }
  if (has('view')) { patch.lensMode = src.lensMode; patch.lensFix = clone(src.lensFix); patch.lensLook = clone(src.lensLook); }
  if (has('stabilize')) patch.stabilize = clone(src.stabilize);
  if (has('denoise')) patch.denoise = clone(src.denoise);
  if (has('placement')) patch.fit = src.fit;
  if (has('masks')) {
    const shift = target.inUs - src.inUs;
    const masks: Mask[] | undefined = src.masks?.map((m) => ({ ...clone(m), id: newId('k'), keys: m.keys.map((k) => ({ ...k, id: newId('k'), t: k.t + shift })) }));
    patch.masks = masks?.length ? masks : undefined;
  }
  if (has('lenses')) patch.lenses = clone(src.lenses);
  if (has('sound')) { patch.volume = src.volume; patch.sound = clone(src.sound); }

  // Settings switched off to compare go with their group.
  const roots = groups.flatMap((g) => OFF_ROOTS[g] ?? []);
  if (roots.length) {
    const mine = (k: string) => roots.some((r) => k === r || k.startsWith(`${r}.`));
    const off = [...(target.off ?? []).filter((k) => !mine(k)), ...(src.off ?? []).filter(mine)];
    patch.off = off.length ? off : undefined;
  }
  return patch;
}

/** Pastes onto each clip in `ids` (main row and tracks above), in one change. */
export function pasteAttributesOnto(tl: Timeline, ids: readonly string[], copied: CopiedAttributes, groups: readonly AttrGroup[], moves = true): Timeline {
  const want = new Set(ids);
  const put = <C extends TimelineClip>(c: C): C => (want.has(c.id) ? { ...c, ...pasteAttributes(c, copied, groups, moves) } : c);
  return { ...tl, clips: tl.clips.map(put), connected: tl.connected.map(put) };
}
