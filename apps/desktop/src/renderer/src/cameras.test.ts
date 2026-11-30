import { describe, expect, it, vi } from 'vitest';
vi.mock('./api', () => ({ ace: {}, baseName: (p: string) => p.split(/[\\/]/).pop(), ipcReader: () => null }));
import { withoutSecondLens } from './cameras';

describe('Insta360 recordings kept in two files', () => {
  it('imports the pair as one, by its first file', () => {
    const a = '/v/VID_20231218_150323_00_022.insv', b = '/v/VID_20231218_150323_10_022.insv';
    expect(withoutSecondLens([a, b, '/v/x.mp4'])).toEqual([a, '/v/x.mp4']);
    expect(withoutSecondLens([b], [a.toUpperCase()])).toEqual([]);
    expect(withoutSecondLens([b])).toEqual([b]);
    expect(withoutSecondLens(['C:\\v\\VID_20231218_150323_10_022.insv', 'C:\\v\\vid_20231218_150323_00_022.insv'])).toHaveLength(1);
  });
});
