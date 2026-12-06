import { describe, expect, it } from 'vitest';
import { aiClean, cleanSound, duckBlock, fftInPlace, isNeutralSound, newDuckState, WIND_FRAME, WindReducer, windFromCleaned } from './sound';

const SR = 48000;
function rng(seed: number) { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 - 0.5; }; }
/** Low rumble like wind: noise through a one-pole low-pass. */
function rumble(n: number, seed: number) {
  const r = rng(seed), out = new Float32Array(n);
  let y = 0;
  for (let i = 0; i < n; i++) { y = 0.985 * y + 0.015 * r() * 40; out[i] = y; }
  return out;
}
const tone = (n: number, f: number, a: number) => Float32Array.from({ length: n }, (_, i) => a * Math.sin((2 * Math.PI * f * i) / SR));
const run = (w: WindReducer, chans: Float32Array[]) => {
  const n = chans[0]!.length, out = chans.map(() => new Float32Array(n));
  for (let i = 0; i < n; i += 128) w.process(chans.map((c) => c.subarray(i, i + 128)), out.map((c) => c.subarray(i, i + 128)));
  return out;
};
/** Energy in a band (Hz) of a stretch of signal. */
function band(x: Float32Array, from: number, to: number) {
  const N = 8192, re = new Float32Array(N), im = new Float32Array(N);
  re.set(x.subarray(x.length - N));
  fftInPlace(re, im);
  let e = 0;
  for (let k = Math.round((from * N) / SR); k <= Math.round((to * N) / SR); k++) e += re[k]! ** 2 + im[k]! ** 2;
  return e;
}

describe('FFT', () => {
  it('goes there and back', () => {
    const r = rng(1), re = Float32Array.from({ length: 64 }, r), keep = re.slice(), im = new Float32Array(64);
    fftInPlace(re, im); fftInPlace(re, im, true);
    re.forEach((v, i) => expect(v).toBeCloseTo(keep[i]!, 5));
  });
});

describe('wind reduction', () => {
  it('passes sound through untouched (one frame late) when off', () => {
    const x = tone(SR / 2, 440, 0.5);
    const [y] = run(new WindReducer(1, SR, 0), [x]);
    for (let i = 5000; i < 6000; i++) expect(y![i]!).toBeCloseTo(x[i - (WIND_FRAME - 1)]!, 3);
  });
  it('turns down wind and keeps the voice', () => {
    const n = SR * 2;
    const voice = tone(n, 1200, 0.1);
    const l = rumble(n, 7), r = rumble(n, 99);
    const L = l.map((v, i) => v + voice[i]!), R = r.map((v, i) => v + voice[i]!);
    const [yl] = run(new WindReducer(2, SR, 1), [L, R]);
    const windBefore = band(L, 20, 300), windAfter = band(yl!, 20, 300);
    expect(10 * Math.log10(windBefore / windAfter)).toBeGreaterThan(8);
    const vBefore = band(L, 1100, 1300), vAfter = band(yl!, 1100, 1300);
    expect(Math.abs(10 * Math.log10(vBefore / vAfter))).toBeLessThan(1.5);
  });
  it('leaves a low sound that both microphones hear alike', () => {
    const n = SR * 2, bass = tone(n, 110, 0.3);
    const [y] = run(new WindReducer(2, SR, 1), [bass, bass]);
    expect(Math.abs(10 * Math.log10(band(bass, 90, 130) / band(y!, 90, 130)))).toBeLessThan(3);
  });
  it('smooths the suppression mask across neighbouring bins, so no bin flickers on its own', () => {
    // A bin gated independently of its neighbours is what sounds like a hiss (musical noise):
    // feed decorrelated rumble and watch the per-bin gain mask throughout, checking it never
    // jumps sharply from one bin to the next within the band it ever touches.
    const n = SR * 2;
    const w = new WindReducer(2, SR, 1) as unknown as { process: WindReducer['process']; gain: Float32Array; top: number };
    const l = rumble(n, 11), r = rumble(n, 42), out = [new Float32Array(128), new Float32Array(128)];
    let maxJump = 0;
    for (let i = 0; i < n; i += 128) {
      w.process([l.subarray(i, i + 128), r.subarray(i, i + 128)], out);
      for (let k = 1; k <= w.top; k++) maxJump = Math.max(maxJump, Math.abs(w.gain[k]! - w.gain[k - 1]!));
    }
    expect(maxJump).toBeLessThan(0.3);
  });
});

describe('ducking', () => {
  it('turns music down while there is talking and back up after', () => {
    const n = SR * 4, music = [new Float32Array(n).fill(0.5)], key = [new Float32Array(n)];
    for (let i = SR; i < 2 * SR; i++) key[0]![i] = Math.sin(i / 7) * 0.3;
    const out = [new Float32Array(n)], st = newDuckState();
    for (let i = 0; i < n; i += 128) duckBlock(music.map((c) => c.subarray(i, i + 128)), key.map((c) => c.subarray(i, i + 128)), 12, SR, st, out.map((c) => c.subarray(i, i + 128)));
    expect(out[0]![SR - 10]).toBeCloseTo(0.5, 3);
    expect(20 * Math.log10(out[0]![Math.round(1.8 * SR)]! / 0.5)).toBeCloseTo(-12, 0);
    expect(out[0]![n - 1]!).toBeGreaterThan(0.45);
  });
  it('a steady roar does not keep the music down, words above it do', () => {
    const n = SR * 8, r = rng(3);
    const noise = Float32Array.from({ length: n }, () => r() * 0.02);
    const words = noise.slice();
    // Bursts of "speech" (20 dB above the roar) from 5 s on: 0.3 s on, 0.2 s off.
    for (let i = 5 * SR; i < n; i++) if ((i % (SR / 2)) < 0.3 * SR) words[i] = words[i]! + Math.sin(i / 5) * 0.2;
    const duck = (key: Float32Array) => {
      const music = [new Float32Array(n).fill(0.5)], out = [new Float32Array(n)], st = newDuckState();
      for (let i = 0; i < n; i += 128) duckBlock(music.map((c) => c.subarray(i, i + 128)), [key.subarray(i, i + 128)], 12, SR, st, out.map((c) => c.subarray(i, i + 128)));
      return out[0]!;
    };
    const steady = duck(noise), talking = duck(words);
    // (The first moment, before the background is known, doesn't count.)
    expect(steady.subarray(2 * SR, 5 * SR).reduce((a, b) => Math.min(a, b), 1)).toBeGreaterThan(0.45);
    expect(talking[Math.round(7.2 * SR)]!).toBeLessThan(0.2);
  });
});

describe('sound settings', () => {
  it('are cleaned when loaded', () => {
    expect(cleanSound(null)).toBeUndefined();
    expect(cleanSound({ low: 50, comp: 'loud', wind: 2, lowCut: 5, duck: 40, voice: 'yes' })).toEqual({ low: 12, mid: 0, high: 0, lowCut: 20, comp: 'off', wind: 1, duck: 24 });
    expect(isNeutralSound(cleanSound({}))).toBe(true);
    expect(isNeutralSound(cleanSound({ wind: 0.2 }))).toBe(false);
  });
});

describe('wind cleanup from the voice cleanup', () => {
  const n = SR * 2;
  const voice = tone(n, 900, 0.3), tyres = tone(n, 6000, 0.05);
  const windL = rumble(n, 7), windR = rumble(n, 8);
  const mix = (w: Float32Array) => Float32Array.from(voice, (v, i) => v + tyres[i]! + w[i]!);
  const L = mix(windL), R = mix(windR);
  // What the AI hands back: the voice alone (wind and tyres gone).
  const cleaned = voice.slice();
  const db = (a: number, b: number) => 10 * Math.log10(a / Math.max(1e-20, b));

  it('takes the wind out and keeps the voice, the tyres and both channels', () => {
    const [l, r] = windFromCleaned([L, R], cleaned, SR, 1);
    expect(db(band(L, 20, 120), band(l!, 20, 120))).toBeGreaterThan(15);
    expect(Math.abs(db(band(voice, 880, 920), band(l!, 880, 920)))).toBeLessThan(1.5);
    expect(Math.abs(db(band(L, 5800, 6200), band(l!, 5800, 6200)))).toBeLessThan(0.5);
    expect(r!.length).toBe(n);
    expect(l!.some((v, i) => Math.abs(v - r![i]!) > 1e-3)).toBe(true);
  });

  it('changes nothing at no amount or when the AI took nothing out', () => {
    for (const [out] of [windFromCleaned([L, R], cleaned, SR, 0), windFromCleaned([L, L], L, SR, 1)]) {
      let err = 0;
      for (let i = 0; i < n; i++) err = Math.max(err, Math.abs(out![i]! - L[i]!));
      expect(err).toBeLessThan(1e-4);
    }
  });

  it('voice cleanup wins over wind cleanup', () => {
    expect(aiClean({ ...cleanSound({ clean: 0.5, windClean: 1 })! })).toEqual({ amount: 0.5, wind: false });
    expect(aiClean(cleanSound({ windClean: 1 }))).toEqual({ amount: 0.8, wind: true });
    expect(aiClean(cleanSound({}))).toBeNull();
  });

  it('is quick enough for a 20-second stretch', () => {
    const m = SR * 20, a = rumble(m, 1), b = rumble(m, 2), c = new Float32Array(m);
    const t0 = performance.now();
    windFromCleaned([a, b], c, SR, 1);
    // (About 0.35 s on the Mac; the app runs it in a worker, a block ahead of playback.)
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});
