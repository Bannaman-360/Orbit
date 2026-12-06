// The Sound tools section for a clip or a piece of music: wind reduction, low cut, a 3-band EQ,
// a compressor, and (music) ducking under talking. Changes are heard on the next play.

import { COMP_PRESETS, NO_SOUND_FX, SOUND_PRESETS, WINDY_RIDE_PLAIN, isNeutralSound, type CompPreset, type SoundFx } from '@ace/project';
import { megabytes, useModels } from './aiModels';
import { Seg, Slider } from './ui';
import { checkVoice, cleanVoice, useVoiceVersion, VOICE_MODEL, voiceState } from './voiceClean';

const db = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
const hz = (v: number) => (v ? `${Math.round(v)} Hz` : 'Off');
const pct = (v: number) => (v ? `${Math.round(v * 100)}%` : 'Off');

export function SoundTools({ sound, onSound, music, hasVoiceClips, voicePath }: {
  sound: SoundFx | undefined;
  /** The video file whose own sound this is (offers voice cleanup). */
  voicePath?: string;
  onSound: (s: SoundFx | undefined, key: string) => void;
  /** Music (not a clip's own sound): offers ducking instead of "this is talking". */
  music?: boolean;
  /** Some clip is marked as talking (ducking has something to follow). */
  hasVoiceClips?: boolean;
}) {
  const s = sound ?? NO_SOUND_FX;
  const set = (patch: Partial<SoundFx>, key: string) => {
    const next = { ...s, ...patch };
    if (!next.windClean) delete next.windClean;
    const empty = isNeutralSound(next) && !next.voice && !next.duck && !next.clean && !next.windClean;
    onSound(empty ? undefined : next, key);
  };
  return (
    <>
      <div className="chips">
        {SOUND_PRESETS.filter(([name]) => !music || name !== 'Talking').map(([name, patch]) => (
          // (Wind cleanup needs a clip's own sound; music gets the wind reduction filter.)
          <button key={name} onClick={() => set(patch.windClean && !voicePath ? WINDY_RIDE_PLAIN : patch, `snd-preset-${name}`)}>{name}</button>
        ))}
        {sound && <button onClick={() => onSound(sound.duck || sound.voice || sound.clean ? { ...NO_SOUND_FX, ...(sound.duck ? { duck: sound.duck } : {}), ...(sound.voice ? { voice: true } : {}), ...(sound.clean ? { clean: sound.clean } : {}) } : undefined, 'snd-reset')}>Reset</button>}
      </div>
      {voicePath && <VoiceCleanup path={voicePath} amount={s.clean ?? 0} onAmount={(v) => set({ clean: v || undefined }, 'snd-clean')} />}
      {voicePath && <VoiceCleanup wind path={voicePath} amount={s.windClean ?? 0} overridden={(s.clean ?? 0) > 0} onAmount={(v) => set({ windClean: v || undefined }, 'snd-windclean')} />}
      <Slider label="Wind reduction" value={s.wind} min={0} max={1} step={0.01} reset={0} format={pct} hint="A quick filter (no AI) that turns down the low roar of wind across the microphones. Wind cleanup above does it better on a clip’s own sound." onChange={(v) => set({ wind: v }, 'snd-wind')} />
      <Slider label="Low cut" value={s.lowCut} min={0} max={300} step={1} reset={0} format={hz} hint="Removes rumble below this pitch (80–120 Hz suits most rides)." onChange={(v) => set({ lowCut: v < 20 ? 0 : v }, 'snd-lowcut')} />
      <Slider label="Bass" value={s.low} min={-12} max={12} step={0.5} reset={0} format={db} onChange={(v) => set({ low: v }, 'snd-low')} />
      <Slider label="Middle" value={s.mid} min={-12} max={12} step={0.5} reset={0} format={db} hint="Voices sit here: a little more makes talking clearer." onChange={(v) => set({ mid: v }, 'snd-mid')} />
      <Slider label="Treble" value={s.high} min={-12} max={12} step={0.5} reset={0} format={db} onChange={(v) => set({ high: v }, 'snd-high')} />
      <label className="field">Compressor
        <Seg value={s.comp} options={COMP_PRESETS.map(([id, label]) => [id, label] as [CompPreset, string])} onChange={(v) => set({ comp: v }, 'snd-comp')} />
      </label>
      {music ? (
        <>
          <Slider label="Lower under talking" value={s.duck ?? 0} min={0} max={24} step={1} reset={12} format={(v) => (v ? `−${v} dB` : 'Off')} hint="Turns the music down while a clip marked as talking is heard, and back up after." onChange={(v) => set({ duck: v || undefined }, 'snd-duck')} />
          {(s.duck ?? 0) > 0 && !hasVoiceClips && <p className="hint">No clip is marked as talking yet: tick “This is talking” under Sound tools on the clips where someone speaks.</p>}
        </>
      ) : (
        <label className="check" title="Music set to “Lower under talking” goes down while this clip's sound is heard">
          <input type="checkbox" checked={!!s.voice} onChange={(e) => set({ voice: e.target.checked || undefined }, 'snd-voice')} /> This is talking (music goes down under it)
        </label>
      )}
    </>
  );
}

/** Voice cleanup (AI): how much of the cleaned voice is heard, and how far the file's cleanup has got.
 *  `wind`: wind cleanup, the same AI used only on the wind (`overridden` while voice cleanup is on). */
function VoiceCleanup({ path, amount, onAmount, wind, overridden }: { path: string; amount: number; onAmount: (v: number) => void; wind?: boolean; overridden?: boolean }) {
  useVoiceVersion();
  const model = useModels().find((m) => m.id === VOICE_MODEL);
  const st = voiceState(path);
  if (st.state === 'none' && amount > 0) void checkVoice(path).then((x) => { if (x.state === 'none') void cleanVoice(path).catch(() => {}); });
  const start = (v: number) => { onAmount(v); if (v > 0 && voiceState(path).state !== 'ready') void cleanVoice(path).catch(() => {}); };
  return (
    <div className="voice-clean" data-voice-clean={wind ? undefined : true} data-wind-clean={wind ? true : undefined}>
      {wind ? (
        <Slider label="Wind cleanup" value={amount} min={0} max={1} step={0.01} reset={0} format={pct}
          hint="AI takes the roar of wind out and keeps the rest of the ride: voices, tyres and gravel, in stereo. Uses the same AI as voice cleanup. If the wind drowns everything out, there’s too little left to save: it can’t help and may sound worse, so compare before you keep it."
          onChange={(v) => start(v)} />
      ) : (
        <Slider label="Voice cleanup" value={amount} min={0} max={1} step={0.01} reset={0} format={pct}
          hint="AI takes wind, engine, tyre and road noise out from under talking, like Enhance Speech in Premiere. 100% keeps only the voice; less lets some of the ride back in."
          onChange={(v) => start(v)} />
      )}
      {amount === 0 && <div className="row-buttons"><button onClick={() => start(wind ? 1 : 0.8)}>{wind ? 'Clean up the wind' : 'Clean up the voice'}</button></div>}
      {amount > 0 && overridden && <p className="hint">Voice cleanup is on, and it takes the wind out already.</p>}
      {amount > 0 && !overridden && st.state === 'working' && (
        <p className="hint" aria-live="polite" data-voice-state="working">
          {st.stage === 'download' ? `Getting the voice model (${megabytes(model?.bytes ?? 16e6)}, once)…` : `Cleaning up this file’s sound: ${Math.round(st.fraction * 100)}%. It’s done once and kept (for voice and wind alike); until then you hear it as recorded.`}
        </p>
      )}
      {amount > 0 && !overridden && st.state === 'failed' && (
        <p className="hint error" data-voice-state="failed">{wind ? 'Wind' : 'Voice'} cleanup didn’t work: {st.error}. <button className="link" onClick={() => void cleanVoice(path).catch(() => {})}>Try again</button></p>
      )}
      {amount > 0 && !overridden && st.state === 'ready' && <p className="hint" data-voice-state="ready">Cleaned. Changes are heard on the next play.</p>}
    </div>
  );
}
