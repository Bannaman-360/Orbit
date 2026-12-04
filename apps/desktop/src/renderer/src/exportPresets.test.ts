import { describe, expect, it } from 'vitest';
import { batchChoices, batchOptions, maxCustomMbps, type UserPreset } from './exportPresets';

const mine: UserPreset[] = [
  { id: 'u1', name: 'Fast 4K', resolution: 2160, fps: 60, codec: 'avc', quality: 'high', loudness: -14, bitrate: 150e6 },
  { id: 'u2', name: 'Smooth skies', resolution: 2160, fps: 30, codec: 'hevc10', quality: 'max', loudness: null, bitrate: 300e6 },
  { id: 'u3', name: 'Keep', resolution: 2160, fps: 30, codec: 'prores', quality: 'high', loudness: -14 },
];
const gopro = { fps: 59.94, width: 3840, height: 2160 };

describe('batch export settings', () => {
  it('uses a saved custom bit rate, held like the Export window', () => {
    expect(batchOptions('u1', mine, gopro, '16:9')).toMatchObject({ codec: 'avc', fps: 60, bitrate: 150e6, exactBitrate: true });
    expect(batchOptions('u2', mine, gopro, '16:9')).toMatchObject({ codec: 'hevc10', bitrate: 300e6, exactBitrate: true });
  });
  it('gives ProRes no bit rate and built-in presets their own', () => {
    const p = batchOptions('u3', mine, gopro, '16:9')!;
    expect(p.codec).toBe('prores');
    expect(p.bitrate).toBeUndefined();
    expect(batchOptions('youtube', mine, gopro, '16:9')).toMatchObject({ codec: 'avc', resolution: 2160, fps: 60, bitrate: 60e6 });
    expect(batchOptions('youtube', mine, gopro, '16:9')!.exactBitrate).toBeUndefined();
    expect(batchOptions('nope', mine, gopro, '16:9')).toBeNull();
  });
  it('offers 10-bit and ProRes settings only where the computer can write them, and says which are left out', () => {
    const none = batchChoices(mine, {});
    expect(none.offered.map((p) => p.id)).toContain('u1');
    expect(none.offered.map((p) => p.id)).not.toContain('u2');
    expect(none.offered.map((p) => p.id)).not.toContain('archive');
    expect(none.missing.map((p) => p.name)).toEqual(['Archive (ProRes)', 'Smooth skies', 'Keep']);
    const all = batchChoices(mine, { hevc10: 'hevc_nvenc', prores: 'prores_ks' });
    expect(all.missing).toEqual([]);
    expect(all.offered.map((p) => p.id)).toEqual(expect.arrayContaining(['u2', 'u3', 'archive']));
  });
  it('holds H.264 and HEVC to 240 Mbit/s and 10-bit HEVC to 400', () => {
    expect([maxCustomMbps('avc'), maxCustomMbps('hevc'), maxCustomMbps('hevc10')]).toEqual([240, 240, 400]);
  });
});
