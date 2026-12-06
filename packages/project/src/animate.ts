// Which settings move with keyframes. As in DaVinci Resolve, each colour, effect and transform
// setting has its own diamond: a setting that isn't animated has one value for the whole clip
// (changing it anywhere changes it everywhere), an animated one changes from keyframe to
// keyframe. Keyframes store the whole look, so a setting that isn't animated simply has the
// same value in every keyframe (and in the clip's own look): drawing needs no change.
// The view (pan, tilt, roll, zoom, fisheye) always moves with keyframes.

import { lookAt, sortKeys, type Keyframe } from './keyframes';
import { IDENTITY_XF, type Effects, type Grade, type Look, type Transform } from './look';

/** A setting that can be animated: `grade.<name>`, `fx.<name>`, `xf.<name>`, `motionBlur` or `wheels`. */
export type AnimKey = `grade.${keyof Grade}` | `fx.${keyof Effects}` | `xf.${keyof Transform}` | 'motionBlur' | 'wheels';

interface Animatable { look: Look; keyframes: Keyframe[]; animated?: string[] }

/** A setting's value in a look. */
export function animValue(look: Look, key: AnimKey): unknown {
  if (key === 'motionBlur') return look.motionBlur;
  if (key === 'wheels') return look.wheels;
  const [group, name] = key.split('.') as ['grade' | 'fx' | 'xf', string];
  if (group === 'grade') return look.grade[name as keyof Grade];
  if (group === 'fx') return look.fx?.[name as keyof Effects] ?? 0;
  return (look.xf ?? IDENTITY_XF)[name as keyof Transform];
}

/** A look with one setting set. */
export function withAnimValue(look: Look, key: AnimKey, v: unknown): Look {
  if (key === 'motionBlur') return { ...look, motionBlur: v as number };
  if (key === 'wheels') {
    const { wheels: _w, ...rest } = look;
    return v === undefined ? rest : { ...rest, wheels: v as Look['wheels'] };
  }
  const [group, name] = key.split('.') as ['grade' | 'fx' | 'xf', string];
  if (group === 'grade') return { ...look, grade: { ...look.grade, [name]: v } };
  if (group === 'fx') return { ...look, fx: { ...look.fx, [name]: v } };
  return { ...look, xf: { ...(look.xf ?? IDENTITY_XF), [name]: v } };
}

const same = (a: unknown, b: unknown) =>
  typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-9 : JSON.stringify(a) === JSON.stringify(b);

/** The animatable settings that differ between two looks. */
export function changedAnimKeys(a: Look, b: Look): AnimKey[] {
  const out: AnimKey[] = [];
  for (const k of Object.keys({ ...a.grade, ...b.grade })) if (!same(a.grade[k as keyof Grade], b.grade[k as keyof Grade])) out.push(`grade.${k}` as AnimKey);
  for (const k of Object.keys({ ...a.fx, ...b.fx })) if (!same(a.fx?.[k as keyof Effects] ?? 0, b.fx?.[k as keyof Effects] ?? 0)) out.push(`fx.${k}` as AnimKey);
  if (a.xf || b.xf) for (const k of Object.keys(IDENTITY_XF)) if (!same(animValue(a, `xf.${k}` as AnimKey), animValue(b, `xf.${k}` as AnimKey))) out.push(`xf.${k}` as AnimKey);
  if (!same(a.motionBlur, b.motionBlur)) out.push('motionBlur');
  if (!same(a.wheels, b.wheels)) out.push('wheels');
  return out;
}

/**
 * Whether a setting is animated: turned on with its diamond, or (projects from before the
 * diamonds) already different from one keyframe to another.
 */
export function isAnimated(clip: Animatable, key: AnimKey): boolean {
  if (clip.animated?.includes(key)) return true;
  const ks = clip.keyframes;
  if (ks.length < 2) return false;
  const first = animValue(ks[0]!.look, key);
  return ks.some((k) => !same(animValue(k.look, key), first));
}

/** Sets these settings for the whole clip: its own look and every keyframe. */
export function setWholeClip<C extends Animatable>(clip: C, from: Look, keys: readonly AnimKey[]): Pick<C, 'look' | 'keyframes'> {
  const put = (l: Look) => keys.reduce((acc, k) => withAnimValue(acc, k, animValue(from, k)), l);
  return { look: put(clip.look), keyframes: clip.keyframes.map((k) => ({ ...k, look: put(k.look) })) };
}

/**
 * Turns animation on for a setting (Resolve's diamond on a setting that isn't animated): a
 * keyframe at t holds its value there. `here` is the clip's own look at t.
 */
export function startAnimating(clip: Animatable, key: AnimKey, t: number, here: Look, addKey: (keys: Keyframe[], t: number, look: Look) => Keyframe[]): Pick<Animatable, 'keyframes' | 'animated'> {
  const animated = clip.animated?.includes(key) ? clip.animated : [...(clip.animated ?? []), key];
  return { keyframes: addKey(clip.keyframes, t, here), animated };
}

/** Stops animating a setting: the value at t becomes its value for the whole clip. */
export function stopAnimating<C extends Animatable>(clip: C, key: AnimKey, here: Look): Pick<C, 'look' | 'keyframes'> & { animated: string[] | undefined } {
  const rest = (clip.animated ?? []).filter((k) => k !== key);
  return { ...setWholeClip(clip, here, [key]), animated: rest.length ? rest : undefined };
}

/**
 * Takes one setting out of a keyframe (Resolve's filled diamond): there it follows the
 * keyframes either side of it instead.
 */
export function dropKeyValue(clip: Animatable, key: AnimKey, keyId: string): Keyframe[] {
  const others = sortKeys(clip.keyframes.filter((k) => k.id !== keyId));
  const me = clip.keyframes.find((k) => k.id === keyId);
  if (!me || !others.length) return clip.keyframes;
  const v = animValue(lookAt(others, clip.look, me.t), key);
  return clip.keyframes.map((k) => (k.id === keyId ? { ...k, look: withAnimValue(k.look, key, v) } : k));
}
