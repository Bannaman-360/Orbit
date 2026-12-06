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

/** FFT size and hop of wind cleanup (WIND_FRAME − 1 samples of delay when it gates the whole band). */
export const WIND_FRAME = 1024;
export const WIND_HOP = 256;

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

/**
 * Where wind cleanup works: the AI voice cleanup's suppression is used in full below `fullHz`,
 * fading to none at `noneHz`. Wind's roar sits low; tyres, chain, gravel and air above it stay.
 * The slider's 100% is `top` of the full effect: past that, what's left sounds hollow and garbled.
 */
export const WIND_CLEAN = { fullHz: 1200, noneHz: 3500, floor: 0.01, top: 0.8 };

/** Which AI cleanup a sound asks for: voice cleanup wins (it takes the wind out as well). */
export function aiClean(s: SoundFx | undefined): { amount: number; wind: boolean } | null {
  if ((s?.clean ?? 0) > 0) return { amount: s!.clean!, wind: false };
  if ((s?.windClean ?? 0) > 0) return { amount: s!.windClean! * WIND_CLEAN.top, wind: true };
  return null;
}

/**
 * Wind cleanup from the voice cleanup's result: per frequency and moment, how far the AI turned
 * the sound down (cleaned against the mono original) is applied to each channel of the original,
 * but only in the low band where wind lives (WIND_CLEAN). So the wind goes as it does with voice
 * cleanup, while the rest of the ride and the stereo picture stay as recorded.
 * `cleaned` must be lined up with `channels` and at the same rate. Returns new channels.
 */
export function windFromCleaned(channels: Float32Array[], cleaned: Float32Array, sampleRate: number, amount: number): Float32Array[] {
  const N = WIND_FRAME, H = WIND_HOP, bins = N / 2 + 1;
  const n = channels[0]?.length ?? 0, ch = channels.length;
  if (amount <= 0) return channels.map((c) => c.slice());
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const full = Math.floor((WIND_CLEAN.fullHz * N) / sampleRate), none = Math.min(bins - 1, Math.ceil((WIND_CLEAN.noneHz * N) / sampleRate));
  const weight = new Float32Array(none + 1);
  for (let k = 0; k <= none; k++) weight[k] = k <= full ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (k - full)) / Math.max(1, none - full));
  const out = channels.map(() => new Float32Array(n + 2 * N));
  const mr = new Float32Array(N), mi = new Float32Array(N), cr = new Float32Array(N), ci = new Float32Array(N);
  const re = channels.map(() => new Float32Array(N)), im = channels.map(() => new Float32Array(N));
  const gain = new Float32Array(none + 1), cpow = new Float32Array(none + 1), mpow = new Float32Array(none + 1);
  const at = (x: Float32Array, j: number) => (j >= 0 && j < n ? x[j]! : 0);
  // (Frames start a frame before the stretch and end a frame after, so every sample is covered evenly.)
  for (let s = -N; s < n + N - H; s += H) {
    mi.fill(0); ci.fill(0);
    for (const q of im) q.fill(0);
    for (let i = 0; i < N; i++) {
      let m = 0;
      for (let c = 0; c < ch; c++) { const v = at(channels[c]!, s + i) * win[i]!; re[c]![i] = v; m += v; }
      mr[i] = m / ch;
      cr[i] = at(cleaned, s + i) * win[i]!;
    }
    fftInPlace(mr, mi); fftInPlace(cr, ci);
    for (let k = 0; k <= none; k++) {
      const pm = mr[k]! ** 2 + mi[k]! ** 2, pc = cr[k]! ** 2 + ci[k]! ** 2;
      // How far the AI turned this bin down, from the mono mix it was given.
      gain[k] = pm > 1e-14 ? Math.max(WIND_CLEAN.floor, Math.min(1, Math.sqrt(pc / pm))) : 1;
      cpow[k] = pc; mpow[k] = pm;
    }
    for (let c = 0; c < ch; c++) {
      const r = re[c]!, q = im[c]!, o = out[c]!;
      fftInPlace(r, q);
      for (let k = 0; k <= none; k++) {
        // Wind differs between the microphones and can cancel in the mono mix, so a bin can look
        // clean there while one channel still roars. Where a channel is over twice as loud as
        // the mix (cancelled), go by that channel against what the AI kept instead.
        const px = r[k]! ** 2 + q[k]! ** 2;
        const own = px > 2 * mpow[k]! && px > 1e-14 ? Math.max(WIND_CLEAN.floor, Math.min(1, Math.sqrt(cpow[k]! / px))) : 1;
        const g = 1 - amount * weight[k]! * (1 - Math.min(gain[k]!, own));
        r[k]! *= g; q[k]! *= g;
        if (k > 0 && k < N / 2) { r[N - k]! *= g; q[N - k]! *= g; }
      }
      fftInPlace(r, q, true);
      // Root-Hann in and out with a hop of a quarter frame adds up to 2: halve it.
      for (let i = 0; i < N; i++) o[s + N + i]! += r[i]! * win[i]! * 0.5;
    }
  }
  return out.map((o) => o.slice(N, N + n));
}
