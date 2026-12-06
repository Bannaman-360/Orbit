// The free plan and Pro: which parts of an edit need Pro to export.
// Free users can try everything in the preview; exporting an edit that uses a Pro feature asks
// for Pro (CapCut's desktop model). This file only answers "what in this edit is Pro"; the app
// shows the badges and asks at export.

import { curvesNeutral, denoiseOn, wheelsNeutral, wheelsWithOff } from './grading';
import { enhanceOn } from './enhance';
import type { Effects, Look } from './look';
import type { GaugeDesign, GaugeKind, Overlay } from './overlays';
import { aiClean, type SoundFx } from './sound';
import type { Timeline, TimelineClip, TransitionKind } from './timeline';

/** Exports a free user can make each month at 1080p (720p is unlimited). */
export const FREE_HD_PER_MONTH = 3;
/** Biggest export size and frame rate on the free plan. */
export const FREE_MAX_RESOLUTION = 1080;
export const FREE_MAX_FPS = 30;
/** Length of the Pro trial, days (once per computer). */
export const TRIAL_DAYS = 7;

/** The free starter sets: everything else in these libraries is Pro. */
export const FREE_TRANSITIONS: ReadonlySet<TransitionKind> = new Set<TransitionKind>([
  'crossfade', 'dip-black', 'dip-white', 'flash', 'wipe-left', 'wipe-right', 'wipe-up', 'wipe-down',
  'slide-left', 'slide-right', 'push-up', 'push-down', 'zoom',
]);
export const FREE_TITLES: ReadonlySet<string> = new Set(['lt-bar', 'lt-minimal', 'tc-spread', 'tc-type', 'end-thanks', 'loc-pin', 'loc-stamp']);
export const FREE_EFFECTS: ReadonlySet<keyof Effects> = new Set<keyof Effects>(['grain', 'glow', 'zoomBlur', 'bars']);
export const FREE_FILM_LOOKS: ReadonlySet<string> = new Set(['Warm print', 'Teal and orange', 'Silver mono']);
export const FREE_GAUGE_KINDS: ReadonlySet<GaugeKind> = new Set<GaugeKind>(['speed', 'altitude', 'distance', 'gforce', 'timer', 'clock']);
export const FREE_GAUGE_DESIGNS: ReadonlySet<GaugeDesign> = new Set<GaugeDesign>(['classic', 'minimal', 'sport']);

export const isProTransition = (k: TransitionKind) => !FREE_TRANSITIONS.has(k);
export const isProTitle = (id: string) => !FREE_TITLES.has(id);
export const isProEffect = (k: keyof Effects) => !FREE_EFFECTS.has(k);
export const isProFilmLook = (name: string) => !FREE_FILM_LOOKS.has(name);
export const isProGauge = (kind: GaugeKind, design: GaugeDesign | undefined) => !FREE_GAUGE_KINDS.has(kind) || !FREE_GAUGE_DESIGNS.has(design ?? 'classic');

/** Pro features, with the name a rider sees. */
export const PRO_FEATURES = {
  layers: 'Picture in picture and tracks V2–V6',
  compound: 'Compound clips',
  multicam: 'Multicam',
  masks: 'Masks and blur',
  wheels: 'Colour wheels',
  curves: 'Colour curves',
  qualifier: 'Colour qualifier',
  denoise: 'Noise reduction',
  film: 'Film looks',
  shotMatch: 'Shot match',
  voiceClean: 'Voice and wind cleanup',
  effects: 'Effects',
  transitions: 'Transitions',
  titles: 'Motion titles',
  gauges: 'Gauges',
  sound: 'Sound tools (EQ, compressor, wind reduction, ducking)',
  pictureStab: 'Stabilizing from the picture',
  enhance: 'Smooth slow motion',
  subtitles: 'Auto subtitles',
  smartReframe: 'Smart reframe',
  musicFit: 'Music fit to length',
  resolution: 'Exports bigger than 1080p',
  frameRate: 'Exports over 30 fps',
  codec: 'HEVC, 10-bit and ProRes',
  bitrate: 'Your own bit rate',
  queue: 'Export queue and batch export',
  presets: 'Your own export presets',
  beats: 'Beat detection and snapping',
} as const;
export type ProFeature = keyof typeof PRO_FEATURES;

/** One use of a Pro feature in an edit, and where it is. */
export interface ProUse { feature: ProFeature; where: string }

export interface ProScanContext {
  /** Whether this clip is stabilized with motion worked out from its picture. */
  pictureStab?: (c: TimelineClip) => boolean;
}

const soundOn = (s: SoundFx | undefined) => !!s && (s.low !== 0 || s.mid !== 0 || s.high !== 0 || s.lowCut > 0 || s.comp !== 'off' || s.wind > 0 || (s.duck ?? 0) > 0);

function lookUses(l: Look, off: Set<string>, add: (f: ProFeature, detail?: string) => void) {
  if (!wheelsNeutral(wheelsWithOff(l.wheels, off))) add('wheels');
  for (const k of Object.keys(l.fx) as (keyof Effects)[]) {
    if (l.fx[k] > 0.001 && isProEffect(k) && !off.has(`fx.${k}`)) add('effects', k);
  }
}

/** Every Pro feature an edit uses (each feature once per place). Compound clips' insides are not scanned: the compound clip is Pro already. */
export function proUses(tl: Timeline, ctx: ProScanContext = {}): ProUse[] {
  const out: ProUse[] = [];
  const seen = new Set<string>();
  const push = (feature: ProFeature, where: string) => {
    const key = `${feature}|${where}`;
    if (!seen.has(key)) { seen.add(key); out.push({ feature, where }); }
  };
  const clip = (c: TimelineClip, where: string, first: boolean) => {
    const off = new Set(c.off ?? []);
    const add = (f: ProFeature) => push(f, where);
    if (c.mediaPath.startsWith('seq:')) add('compound');
    if (c.multicam) add('multicam');
    if (c.masks?.length) add('masks');
    lookUses(c.look, off, add);
    for (const k of c.keyframes) lookUses(k.look, off, add);
    if (!off.has('curves') && !curvesNeutral(c.curves)) add('curves');
    if (!off.has('qualifier') && c.qualifiers?.length) add('qualifier');
    if (!off.has('denoise') && denoiseOn(c.denoise)) add('denoise');
    if (!off.has('film') && c.film && c.film.mix > 0.001 && isProFilmLook(c.film.look)) add('film');
    if (!off.has('match') && c.match && c.match.mix > 0.001) add('shotMatch');
    if (aiClean(c.sound) && c.volume > 0) add('voiceClean');
    if (!first && c.transitionIn && c.transitionIn.durationUs > 0 && isProTransition(c.transitionIn.kind)) add('transitions');
    if (soundOn(c.sound)) add('sound');
    if (enhanceOn(c.enhance)) add('enhance');
    if (c.smartReframed) add('smartReframe');
    if (c.stabilize.smoothing !== 'off' && ctx.pictureStab?.(c)) add('pictureStab');
  };
  tl.clips.forEach((c, i) => clip(c, `Clip ${i + 1}`, i === 0));
  const hidden = new Set(tl.tracks.filter((t) => t.hidden).map((t) => t.id));
  tl.connected.forEach((c) => {
    if (hidden.has(c.trackId)) return;
    const n = tl.tracks.findIndex((t) => t.id === c.trackId);
    const where = `Track V${n + 2} clip`;
    push('layers', where);
    clip(c, where, true);
  });
  tl.audio.forEach((a, i) => { if (soundOn(a.sound)) push('sound', tl.audio.length > 1 ? `Sound ${i + 1}` : 'Sound'); });
  if (tl.audio.some((a) => a.fit)) push('musicFit', 'Music');
  for (const o of tl.overlays) {
    const where = overlayWhere(o);
    if (o.caption) push('subtitles', 'Subtitles');
    else if (o.kind === 'text') { if (o.title && isProTitle(o.title)) push('titles', where); }
    else if (isProGauge(o.kind, o.design)) push('gauges', where);
  }
  return out;
}

function overlayWhere(o: Overlay): string {
  if (o.kind === 'text') {
    const t = o.text.split('\n')[0]!.trim();
    return t ? `Title “${t.length > 24 ? `${t.slice(0, 23)}…` : t}”` : 'Title';
  }
  const name: Record<GaugeKind, string> = { speed: 'Speed', altitude: 'Altitude', distance: 'Distance', gforce: 'G-force', airtime: 'Airtime', jumpdist: 'Jump distance', sound: 'Sound level', spectrum: 'Sound spectrum', map: 'Map', timer: 'Timer', clock: 'Clock' };
  return `${name[o.kind]} gauge`;
}

/** Export settings a free user can't use. `reframes`: the export changes the edit's shape and reframes each clip for it. */
export function proExportSettings(o: { resolution: number; fps: number; codec: string; reframes?: boolean; customBitrate?: boolean }): ProUse[] {
  const out: ProUse[] = [];
  if (o.resolution > FREE_MAX_RESOLUTION) out.push({ feature: 'resolution', where: 'Export settings' });
  if (o.fps > FREE_MAX_FPS) out.push({ feature: 'frameRate', where: 'Export settings' });
  if (o.codec !== 'avc') out.push({ feature: 'codec', where: 'Export settings' });
  if (o.customBitrate) out.push({ feature: 'bitrate', where: 'Export settings' });
  if (o.reframes) out.push({ feature: 'smartReframe', where: 'Export settings' });
  return out;
}

/** Whether a free export at this size uses one of the month's 1080p exports. */
export const usesHdExport = (resolution: number) => resolution >= FREE_MAX_RESOLUTION;

/** The uses grouped by feature, in the order of PRO_FEATURES: for the "needs Pro" list. */
export function groupProUses(uses: ProUse[]): { feature: ProFeature; label: string; where: string[] }[] {
  return (Object.keys(PRO_FEATURES) as ProFeature[])
    .map((f) => ({ feature: f, label: PRO_FEATURES[f], where: uses.filter((u) => u.feature === f).map((u) => u.where) }))
    .filter((g) => g.where.length);
}
