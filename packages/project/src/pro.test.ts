import { describe, expect, it } from 'vitest';
import { FREE_TITLES, FREE_TRANSITIONS, groupProUses, proExportSettings, proUses, usesHdExport } from './pro';
import { emptyTimeline, newAudioClip, newClip, TRANSITIONS, type Timeline } from './timeline';
import { GAUGES, gaugeLooks, newGaugeOverlay, newTextOverlay, newTitleOverlay, TITLE_TEMPLATES } from './overlays';
import { newMask } from './masks';
import { NO_SOUND_FX } from './sound';

const S = 1e6;
const edit = (): Timeline => ({ ...emptyTimeline(), clips: [newClip('/a.mp4', 10 * S, true), newClip('/b.mp4', 10 * S, true)] });

describe('pro features in an edit', () => {
  it('finds nothing in a plain edit with free tools', () => {
    const tl = edit();
    tl.clips[1]!.transitionIn = { kind: 'crossfade', durationUs: S };
    tl.clips[0]!.look = { ...tl.clips[0]!.look, fx: { ...tl.clips[0]!.look.fx, grain: 0.5 } };
    tl.overlays.push(newTextOverlay(0, S), newTitleOverlay('lt-bar', 0, S), newGaugeOverlay('speed', 0, S));
    tl.audio.push(newAudioClip('/m.mp3', 10 * S));
    expect(proUses(tl)).toEqual([]);
  });

  it('allows free gauge exports only for speed, altitude and distance in Classic or Sport', () => {
    const tl = edit();
    for (const [kind] of GAUGES) {
      for (const { design, style } of gaugeLooks(kind)) {
        tl.overlays = [{ ...newGaugeOverlay(kind, 0, S), design, style }];
        const free = ['speed', 'altitude', 'distance'].includes(kind) && ['classic', 'sport'].includes(design);
        expect(proUses(tl).map(use => use.feature), `${kind}/${design}/${style}`).toEqual(free ? [] : ['gauges']);
      }
    }
  });

  it('lists each Pro feature with where it is', () => {
    const tl = edit();
    tl.clips[1]!.transitionIn = { kind: 'glitch', durationUs: S };
    tl.clips[0]!.masks = [newMask('rect')];
    tl.clips[0]!.look = { ...tl.clips[0]!.look, fx: { ...tl.clips[0]!.look.fx, vhs: 0.4 } };
    tl.clips[0]!.sound = { ...NO_SOUND_FX, lowCut: 80 };
    tl.clips[0]!.enhance = { smooth: true };
    tl.overlays.push(newTitleOverlay('tc-glitch', 0, S), newGaugeOverlay('airtime', 0, S));
    const caption = newTextOverlay(0, S, 'hello');
    tl.overlays.push({ ...caption, caption: true });
    const got = proUses(tl);
    expect(got).toContainEqual({ feature: 'transitions', where: 'Clip 2' });
    expect(got).toContainEqual({ feature: 'masks', where: 'Clip 1' });
    expect(got).toContainEqual({ feature: 'effects', where: 'Clip 1' });
    expect(got).toContainEqual({ feature: 'sound', where: 'Clip 1' });
    expect(got).toContainEqual({ feature: 'enhance', where: 'Clip 1' });
    expect(got).toContainEqual({ feature: 'titles', where: 'Title “FULL SEND”' });
    expect(got).toContainEqual({ feature: 'gauges', where: 'Airtime gauge' });
    expect(got).toContainEqual({ feature: 'subtitles', where: 'Subtitles' });
    const groups = groupProUses(got);
    expect(groups.map((g) => g.feature)).toEqual(['masks', 'effects', 'transitions', 'titles', 'gauges', 'sound', 'enhance', 'subtitles']);
  });

  it('ignores the first clip’s transition and settings switched off to compare', () => {
    const tl = edit();
    tl.clips[0]!.transitionIn = { kind: 'glitch', durationUs: S };
    tl.clips[0]!.look = { ...tl.clips[0]!.look, fx: { ...tl.clips[0]!.look.fx, vhs: 0.4 } };
    tl.clips[0]!.off = ['fx.vhs'];
    expect(proUses(tl)).toEqual([]);
  });

  it('counts a free gauge in a Pro design, track clips, and picture stabilizing', () => {
    const tl = edit();
    tl.overlays.push({ ...newGaugeOverlay('speed', 0, S), design: 'neon' });
    tl.tracks.push({ id: 't1' });
    tl.connected.push({ ...newClip('/c.mp4', 5 * S, false), trackId: 't1', startUs: 0 });
    tl.clips[1]!.stabilize = { smoothing: 'medium', horizon: false };
    const got = proUses(tl, { pictureStab: (c) => c.mediaPath === '/b.mp4' });
    expect(got).toContainEqual({ feature: 'gauges', where: 'Speed gauge' });
    expect(got).toContainEqual({ feature: 'layers', where: 'Track V2 clip' });
    expect(got).toContainEqual({ feature: 'pictureStab', where: 'Clip 2' });
    // A hidden track isn't exported.
    tl.tracks[0]!.hidden = true;
    expect(proUses(tl).some((u) => u.feature === 'layers')).toBe(false);
  });

  it('checks export settings against the free limits', () => {
    expect(proExportSettings({ resolution: 1080, fps: 30, codec: 'avc' })).toEqual([]);
    expect(proExportSettings({ resolution: 2160, fps: 60, codec: 'hevc', reframes: true, customBitrate: true }).map((u) => u.feature)).toEqual(['resolution', 'frameRate', 'codec', 'bitrate', 'smartReframe']);
    expect(usesHdExport(720)).toBe(false);
    expect(usesHdExport(1080)).toBe(true);
  });

  it('keeps the free starter sets to real ids, about a third of each library', () => {
    for (const k of FREE_TRANSITIONS) expect(TRANSITIONS.some(([t]) => t === k)).toBe(true);
    for (const id of FREE_TITLES) expect(TITLE_TEMPLATES.some((t) => t.id === id)).toBe(true);
    expect(FREE_TRANSITIONS.size / TRANSITIONS.length).toBeGreaterThan(0.25);
    expect(FREE_TRANSITIONS.size / TRANSITIONS.length).toBeLessThan(0.4);
  });
});
