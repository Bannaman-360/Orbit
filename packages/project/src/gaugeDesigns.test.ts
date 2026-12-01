import { describe, expect, it } from 'vitest';
import { fixOverlay, GAUGE_DESIGNS, newGaugeOverlay, RETIRED_DESIGNS } from './overlays';
import { FREE_GAUGE_DESIGNS } from './pro';

describe('gauge designs', () => {
  it('a saved gauge in a retired design moves to its replacement, keeping its place and size', () => {
    const old = { ...newGaugeOverlay('speed', 0, 1e6), design: 'lcd', style: 'digital', x: 0.2, y: 0.7, size: 0.11, color: '#1d2a12', bgColor: '#a8c27a' } as never;
    const o = fixOverlay(old);
    expect(o.design).toBe('sport');
    expect([o.x, o.y, o.size]).toEqual([0.2, 0.7, 0.11]);
    expect(o.color).toBe(GAUGE_DESIGNS.find((d) => d.id === 'sport')!.patch.color);
    expect(fixOverlay({ ...newGaugeOverlay('gforce', 0, 1e6), design: 'ring', style: 'dial' } as never).design).toBe('arc');
    expect(fixOverlay({ ...newGaugeOverlay('altitude', 0, 1e6), design: 'badge', style: 'digital' } as never).design).toBe('sport');
  });
  it('every replacement is a design that exists, and the free designs all still exist', () => {
    const ids = new Set(GAUGE_DESIGNS.map((d) => d.id));
    for (const to of Object.values(RETIRED_DESIGNS)) expect(ids.has(to)).toBe(true);
    for (const d of FREE_GAUGE_DESIGNS) expect(ids.has(d)).toBe(true);
    for (const old of Object.keys(RETIRED_DESIGNS)) expect(ids.has(old as never)).toBe(false);
  });
  it('a gauge in a current design is left alone', () => {
    const o = { ...newGaugeOverlay('speed', 0, 1e6), design: 'carbon' as const, color: '#123456' };
    expect(fixOverlay(o).color).toBe('#123456');
  });
});
