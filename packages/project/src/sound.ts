// Sound tools for a clip or a piece of music: a 3-band EQ with a low cut, a compressor with
// presets, wind cleanup (AI), and (music) ducking under speech. The settings live with the clip;
// the audio engine builds them into each sound's chain, so playback and export match.

export type CompPreset = 'off' | 'gentle' | 'voice' | 'punchy' | 'limit';

export interface SoundFx {
  /** EQ, dB (−12…12): low shelf at 150 Hz, a bell at 1 kHz, high shelf at 6 kHz. */
  low: number;
  mid: number;
  high: number;
  /** Cuts rumble below this frequency, Hz (0 = off; 40–300). */
  lowCut: number;
  comp: CompPreset;
  /** This sound is talking: music set to duck goes down while it is heard. */
  voice?: boolean;
  /** Music only: how far it goes down under talking, dB (0 = off; up to 24). */
  duck?: number;
  /** Voice cleanup (AI): how much of the cleaned voice is heard instead of the sound as recorded, 0–1 (0 = off).
   *  The cleaned sound is worked out once per file (see voiceClean.ts in the app) and played in place of the original. */
  clean?: number;
  /** Wind cleanup (AI): the voice cleanup's work used only on the wind, 0–1 (0 = off); see `windFromCleaned`.
   *  Ignored while voice cleanup is on (that takes the wind out already). */
  windClean?: number;
}

export const NO_SOUND_FX: SoundFx = { low: 0, mid: 0, high: 0, lowCut: 0, comp: 'off' };

/** Compressor settings (Web Audio DynamicsCompressor values) and make-up gain. */
export interface CompSettings { threshold: number; knee: number; ratio: number; attack: number; release: number; makeup: number }
export const COMP_PRESETS: [CompPreset, string, CompSettings | null][] = [
  ['off', 'Off', null],
  ['gentle', 'Gentle', { threshold: -24, knee: 12, ratio: 2, attack: 0.02, release: 0.25, makeup: 3 }],
  ['voice', 'Voice', { threshold: -28, knee: 8, ratio: 4, attack: 0.005, release: 0.15, makeup: 7 }],
  ['punchy', 'Punchy', { threshold: -20, knee: 4, ratio: 6, attack: 0.03, release: 0.1, makeup: 6 }],
  ['limit', 'Even out', { threshold: -12, knee: 0, ratio: 20, attack: 0.002, release: 0.2, makeup: 4 }],
];
export const compSettings = (p: CompPreset) => COMP_PRESETS.find(([id]) => id === p)?.[2] ?? null;

/** One-click sound settings for typical footage. */
export const SOUND_PRESETS: [string, Partial<SoundFx>][] = [
  // (AI wind cleanup; music, which has no cleanup, gets WINDY_RIDE_PLAIN instead.)
  ['Windy ride', { windClean: 1, lowCut: 60, low: 0, mid: 1, high: 1, comp: 'gentle' }],
  ['Talking', { lowCut: 90, low: -2, mid: 2, high: 2, comp: 'voice', voice: true }],
  ['Engine', { lowCut: 40, low: 2, mid: 0, high: -2, comp: 'punchy' }],
  ['Clean up', { lowCut: 70, low: 0, mid: 0, high: 0, comp: 'gentle' }],
];

/** The Windy ride preset for music, which has no AI cleanup: its low cut and EQ alone. */
export const WINDY_RIDE_PLAIN: Partial<SoundFx> = { lowCut: 200, low: -3, mid: 1, high: 3, comp: 'gentle' };

/** True when the settings change nothing (no nodes needed). */
export function isNeutralSound(s: SoundFx | undefined): boolean {
  return !s || (!s.low && !s.mid && !s.high && !s.lowCut && s.comp === 'off');
}

const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);
/** Sound settings made safe (from a file); undefined when there are none. */
export function cleanSound(raw: unknown): SoundFx | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<SoundFx>;
  const lowCut = num(r.lowCut, 0, 300, 0);
  const out: SoundFx = {
    low: num(r.low, -12, 12, 0), mid: num(r.mid, -12, 12, 0), high: num(r.high, -12, 12, 0),
    lowCut: lowCut && lowCut < 20 ? 20 : lowCut,
    comp: COMP_PRESETS.some(([id]) => id === r.comp) ? r.comp! : 'off',
  };
  if (r.voice === true) out.voice = true;
  const duck = num(r.duck, 0, 24, 0);
  if (duck) out.duck = duck;
  const clean = num(r.clean, 0, 1, 0);
  if (clean) out.clean = clean;
  const windClean = num(r.windClean, 0, 1, 0);
  if (windClean) out.windClean = windClean;
  return out;
}

// ---- Ducking -----------------------------------------------------------------------------------

/**
 * How music ducks: the talking's level is followed, and so is the steady background under it
 * (wind, road). The music goes down while the talking stands out above that background by
 * `overDb` (and is above `thresholdDb` at all), so a steady roar doesn't keep it down.
 */
export const DUCK = { thresholdDb: -66, overDb: 8, floorRiseS: 3, attackS: 0.08, releaseS: 0.5, holdS: 0.6, keyAttackS: 0.01 };

/**
 * Follows the talking (`key`) and turns `music` down by up to `depthDb` while it is heard.
 * Works in blocks across calls; `state` carries on from one block to the next.
 */
export interface DuckState { env: number; gain: number; hold: number; floor: number }
export const newDuckState = (): DuckState => ({ env: 0, gain: 1, hold: 0, floor: 1 });
export function duckBlock(music: Float32Array[], key: Float32Array[], depthDb: number, sampleRate: number, st: DuckState, out: Float32Array[]) {
  const n = music[0]?.length ?? out[0]?.length ?? 0;
  // (env holds the key's mean square over about 30 ms; the floor follows its quiet level.)
  const ka = 1 - Math.exp(-1 / (DUCK.keyAttackS * 3 * sampleRate));
  const ga = Math.exp(-1 / (DUCK.attackS * sampleRate)), gr = Math.exp(-1 / (DUCK.releaseS * sampleRate));
  const thr = 10 ** (DUCK.thresholdDb / 10), over = 10 ** (DUCK.overDb / 10), low = 10 ** (-depthDb / 20), hold = DUCK.holdS * sampleRate;
  const rise = 1 - Math.exp(-1 / (DUCK.floorRiseS * sampleRate)), fall = 1 - Math.exp(-1 / (0.15 * sampleRate));
  for (let i = 0; i < n; i++) {
    let k = 0;
    for (const c of key) k = Math.max(k, Math.abs(c[i] ?? 0));
    st.env += (k * k - st.env) * ka;
    // The background: drops quickly to the quieter level, creeps up slowly.
    st.floor += (st.env - st.floor) * (st.env < st.floor ? fall : rise);
    if (st.env > thr && st.env > st.floor * over) st.hold = hold; else if (st.hold > 0) st.hold--;
    const target = st.hold > 0 ? low : 1;
    st.gain = target < st.gain ? ga * st.gain + (1 - ga) * target : gr * st.gain + (1 - gr) * target;
    for (let c = 0; c < out.length; c++) out[c]![i] = ((music[c] ?? music[0])?.[i] ?? 0) * st.gain;
  }
}

// ---- FFT (for wind cleanup) ---------------------------------------------------------------------

/** FFT size and hop for estimating the wind residual. */
export const WIND_FRAME = 2048;
export const WIND_HOP = 512;

/** In-place radix-2 FFT (re, im of length n, a power of two). */
export function fftInPlace(re: Float32Array, im: Float32Array, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci, ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti;
        re[a] = re[a]! + tr; im[a] = im[a]! + ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i]! /= n; im[i]! /= n; }
}

// ---- Wind cleanup (AI) -------------------------------------------------------------------------

/** Remove low rumble, tapering the subtraction to zero before the speech presence range. */
export const WIND_CLEAN = { fullHz: 200, noneHz: 650, top: 0.8 };

/** Which AI cleanup a sound asks for: voice cleanup wins (it takes the wind out as well). */
export function aiClean(s: SoundFx | undefined): { amount: number; wind: boolean } | null {
  if ((s?.clean ?? 0) > 0) return { amount: s!.clean!, wind: false };
  if ((s?.windClean ?? 0) > 0) return { amount: s!.windClean! * WIND_CLEAN.top, wind: true };
  return null;
}

/**
 * Subtract only the rumbling part of what voice cleanup removed. Each original channel stays
 * on the dry path. The aligned mono model output is used only to estimate the residual.
 */
export function windFromCleaned(channels: Float32Array[], cleaned: Float32Array, sampleRate: number, amount: number): Float32Array[] {
  if (amount <= 0) return channels.map((c) => c.slice());
  const N = WIND_FRAME, H = WIND_HOP;
  const window = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  const last = Math.min(N / 2, Math.floor(WIND_CLEAN.noneHz * N / sampleRate));
  const weight = Float32Array.from({ length: last + 1 }, (_, k) => {
    const hz = k * sampleRate / N;
    const fade = Math.max(0, (hz - WIND_CLEAN.fullHz) / (WIND_CLEAN.noneHz - WIND_CLEAN.fullHz));
    return 0.5 + 0.5 * Math.cos(Math.PI * fade);
  });
  const re = new Float32Array(N), im = new Float32Array(N);
  const power = new Float64Array(N / 2 + 1);
  return channels.map((source) => {
    const out = source.slice();
    for (let start = H - N; start < source.length; start += H) {
      re.fill(0); im.fill(0);
      const first = Math.max(0, -start), end = Math.min(N, source.length - start);
      for (let i = first; i < end; i++) {
        const j = start + i;
        re[i] = (source[j]! - cleaned[j]!) * window[i]!;
      }
      fftInPlace(re, im);
      for (let k = 0; k <= Math.min(N / 2, last + 3); k++) power[k] = re[k]! ** 2 + im[k]! ** 2;
      for (let k = 0; k <= last; k++) {
        // Wind spreads across adjacent frequencies. Limit the subtraction at narrow peaks
        // (e.g. a motor's harmonics) to the surrounding rumble, even if the AI removed both.
        const left = power[Math.abs(k - 3)]!, right = power[Math.min(N / 2, k + 3)]!;
        const rumble = Math.min(1, Math.sqrt(9 * (left + right) / (power[k]! + 1e-20)));
        const gain = weight[k]! * rumble;
        re[k]! *= gain; im[k]! *= gain;
        if (k > 0 && k < N / 2) { re[N - k] = re[k]!; im[N - k] = -im[k]!; }
      }
      re.fill(0, last + 1, N - last); im.fill(0, last + 1, N - last);
      fftInPlace(re, im, true);
      // Squared Hann windows sum to 1.5 at quarter-frame hops.
      for (let i = first; i < end; i++) out[start + i]! -= amount * re[i]! * window[i]! / 1.5;
    }
    return out;
  });
}
