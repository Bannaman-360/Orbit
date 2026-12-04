import { describe, expect, it } from 'vitest';
import { barsAt, BANDS, bandEdges, column, columnsOf, fft, levelAt, levelsOf, LEVEL_STEP_US, packSound, SOUND_SCALE, SPECTRUM_STEP_US, unpackSound, type Columns } from './spectrum';

const SR = 48000;
const tone = (hz: number, amp = 0.5, n = SR) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SR));

describe('sound spectrum', () => {
  it('fft finds a sine', () => {
    const n = 64, re = Float64Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * 5 * i) / n)), im = new Float64Array(n);
    fft(re, im);
    expect(Math.hypot(re[5]!, im[5]!)).toBeCloseTo(n / 2, 6);
    expect(Math.hypot(re[9]!, im[9]!)).toBeLessThan(1e-9);
  });

  it('a tone lights its own band', () => {
    const edges = bandEdges();
    for (const hz of [100, 1000, 8000]) {
      const out = new Uint8Array(BANDS);
      column(tone(hz), SR / 2, SR, out);
      const band = edges.findIndex((e, i) => hz >= e && hz < edges[i + 1]!);
      const loudest = out.indexOf(Math.max(...out));
      expect(Math.abs(loudest - band)).toBeLessThanOrEqual(1);
      // Bands well away from it stay low.
      expect(out[Math.max(0, band - 8)]! + out[Math.min(BANDS - 1, band + 8)]!).toBeLessThan(out[loudest]!);
    }
  });

  it('silence is empty, louder is taller', () => {
    const quiet = new Uint8Array(BANDS), loud = new Uint8Array(BANDS), none = new Uint8Array(BANDS);
    column(tone(1000, 0.05), SR / 2, SR, quiet);
    column(tone(1000, 0.5), SR / 2, SR, loud);
    column(new Float32Array(SR), SR / 2, SR, none);
    expect(Math.max(...none)).toBe(0);
    expect(Math.max(...loud)).toBeGreaterThan(Math.max(...quiet) + 40);
  });

  it('bars fall back smoothly and peak caps hold, then drop', () => {
    // A loud moment around step 12 (steps 6 to 14), then nothing.
    const steps = 200, data = new Uint8Array(steps * BANDS);
    data.fill(255, 6 * BANDS, 15 * BANDS);
    const c: Columns = { data, steps, known: new Uint8Array(steps).fill(1) };
    const at = (s: number) => barsAt(c, s * 1e6 + 12 * SPECTRUM_STEP_US);
    expect(at(0).bars[0]).toBeCloseTo(1, 2);
    expect(at(0.25).bars[0]).toBeCloseTo(1 - 0.25 * 1.6, 1);
    expect(at(1).bars[0]).toBe(0);
    expect(at(0.4).peaks[0]).toBeCloseTo(1, 2);
    expect(at(1).peaks[0]).toBeCloseTo(1 - 0.5 * 1.2, 1);
    expect(at(2).peaks[0]).toBe(0);
    // Before it: nothing.
    expect(barsAt(c, 2 * SPECTRUM_STEP_US).bars[0]).toBe(0);
  });

  it('falling bars and caps only ever go down, picture by picture', () => {
    const steps = 200, data = new Uint8Array(steps * BANDS);
    data.fill(255, 6 * BANDS, 15 * BANDS);
    const c: Columns = { data, steps, known: new Uint8Array(steps).fill(1) };
    for (const fps of [60, 50, 30, 24]) {
      let prev = barsAt(c, 15 * SPECTRUM_STEP_US);
      for (let t = 15 * SPECTRUM_STEP_US + 1e6 / fps; t < 3e6; t += 1e6 / fps) {
        const now = barsAt(c, t);
        expect(now.bars[0]!).toBeLessThanOrEqual(prev.bars[0]! + 1e-6);
        expect(now.peaks[0]!).toBeLessThanOrEqual(prev.peaks[0]! + 1e-6);
        // At the steady rate, not in steps.
        if (prev.bars[0]! > 0.05 && now.bars[0]! > 0) expect(prev.bars[0]! - now.bars[0]!).toBeCloseTo(1.6 / fps, 3);
        prev = now;
      }
    }
  });

  it('one loud instant is eased, so the bars don\'t flicker', () => {
    const steps = 100, data = new Uint8Array(steps * BANDS);
    data.fill(255, 50 * BANDS, 51 * BANDS);
    const c: Columns = { data, steps, known: new Uint8Array(steps).fill(1) };
    const b = barsAt(c, 50 * SPECTRUM_STEP_US).bars[0]!;
    expect(b).toBeGreaterThan(0.2);
    expect(b).toBeLessThan(0.5);
    // From one 60 fps picture to the next, noisy sound moves the bars only a little.
    let seed = 7;
    const noise = Float32Array.from({ length: SR * 4 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.6);
    const n = Math.floor(4e6 / SPECTRUM_STEP_US);
    const cols: Columns = { data: columnsOf(noise, null, SR, 0, 0, 0, n), steps: n, known: new Uint8Array(n).fill(1) };
    let worst = 0, prev = barsAt(cols, 1e6).bars;
    for (let t = 1e6; t < 3e6; t += 16_667) {
      const now = barsAt(cols, t).bars;
      for (let k = 0; k < BANDS; k++) worst = Math.max(worst, Math.abs(now[k]! - prev[k]!));
      prev = now;
    }
    expect(worst).toBeLessThan(0.1);
  });

  it('columns from a stretch of sound match columns from the whole file', () => {
    const left = tone(440, 0.3, SR * 2), right = tone(3000, 0.3, SR * 2);
    const whole = columnsOf(left, right, SR, 0, 0, 10, 50);
    const from = 9000, part = columnsOf(left.slice(from, 60_000), right.slice(from, 60_000), SR, 0, from, 20, 40);
    expect([...part]).toEqual([...whole.slice(10 * BANDS, 30 * BANDS)]);
  });
});

describe('sound levels and keeping them', () => {
  it('works out loudness every 50 ms and reads it at any time', () => {
    const sr = 48000, n = sr; // 1 s: half-scale sine, then silence
    const l = Float32Array.from({ length: n }, (_, i) => (i < n / 2 ? 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr) : 0));
    const out = new Float32Array(Math.ceil(1e6 / LEVEL_STEP_US)).fill(NaN);
    levelsOf([l, l], sr, 0, out.length, out);
    expect(out.every((x) => !Number.isNaN(x))).toBe(true);
    // RMS of a 0.5 sine ≈ −9 dB below full scale.
    expect(out[3]).toBeCloseTo(100 + 10 * Math.log10(0.125), 0);
    expect(out[15]).toBe(-Infinity);
    expect(levelAt(out, 0.9e6)).toBe(SOUND_SCALE[0]);
    expect(levelAt(new Float32Array(4).fill(NaN), 0)).toBeNaN();
  });
  it('packs columns and levels and reads them back', () => {
    const steps = 7, c: Columns = { data: Uint8Array.from({ length: steps * BANDS }, (_, i) => i % 256), steps, known: new Uint8Array(steps).fill(1) };
    const lv = Float32Array.from([60, -Infinity, 72.5]);
    const back = unpackSound(packSound(c, lv))!;
    expect(back.columns.steps).toBe(steps);
    expect([...back.columns.data]).toEqual([...c.data]);
    expect([...back.levels!]).toEqual([...lv]);
    expect(unpackSound(packSound(c, null))!.levels).toBeNull();
    expect(unpackSound(packSound(c, lv).slice(0, 30))).toBeNull();
  });
});
