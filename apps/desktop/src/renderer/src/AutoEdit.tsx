// Auto edit: pick rides and a song, and the app cuts the best moments to the beat.
// The result is saved as a new project, so the edit that's open now is never touched.

import { useRef, useState } from 'react';
import type { Pace, TimelineClip } from '@ace/project';
import { ace, baseName } from './api';
import { buildAutoEdit, type AutoEditChoice, type AutoEditResult } from './autoEditRun';
import { mediaNow } from './media';
import { fmtTime, Seg } from './ui';

const LENGTHS: ['30' | '60' | '180' | 'song', string][] = [['30', '30 s'], ['60', '1 min'], ['180', '3 min'], ['song', 'The song']];
const SHAPES: [string, string][] = [['16:9', '16:9'], ['9:16', '9:16'], ['1:1', '1:1'], ['4:5', '4:5']];
/** How wide 360 clips are seen (field of view). */
const VIEWS: ['100' | '120' | '150', string][] = [['100', 'Normal'], ['120', 'Wide'], ['150', 'Very wide']];
const PACES: [Pace, string][] = [['calm', 'Calm'], ['normal', 'Normal'], ['fast', 'Fast']];
const LOOK_FOR: [keyof AutoEditChoice['use'], string, string][] = [
  ['jumps', 'Jumps', 'From the camera’s motion sensor: every takeoff and landing'],
  ['hilights', 'HiLight tags', 'Where you pressed the camera’s HiLight button'],
  ['speed', 'Top speed', 'Your fastest stretches, from GPS'],
  ['g', 'Hard turns and hits', 'Where the bike was thrown around hardest'],
  ['loud', 'Loud moments', 'Shouts, engines, crowds'],
];

export function AutoEditDialog(p: {
  /** Videos in Media, in their order there. */
  paths: string[];
  /** Songs already in the edit, to pick from. */
  songs: string[];
  framing: string;
  clipFor: (path: string) => TimelineClip | null;
  onMade: (r: AutoEditResult) => Promise<void>;
  onClose: () => void;
}) {
  const ready = p.paths.filter((x) => mediaNow(x));
  const [picked, setPicked] = useState<Set<string>>(() => new Set(ready));
  const [music, setMusic] = useState<string | null>(p.songs[0] ?? null);
  const [length, setLength] = useState<'30' | '60' | '180' | 'song'>('60');
  const [framing, setFraming] = useState(SHAPES.some(([f]) => f === p.framing) ? p.framing : '16:9');
  const [pace, setPace] = useState<Pace>('normal');
  const [use, setUse] = useState<AutoEditChoice['use']>({ jumps: true, hilights: true, speed: true, g: true, loud: false });
  const [slowJumps, setSlowJumps] = useState(true);
  const [follow, setFollow] = useState(true);
  const [view, setView] = useState<'100' | '120' | '150'>('120');
  const [job, setJob] = useState<{ f: number; what: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const chooseMusic = async () => { const [m] = await ace.openAudioDialog(); if (m) setMusic(m); };
  const rides = ready.filter((x) => picked.has(x));
  const any360 = rides.some((x) => mediaNow(x)?.is360);
  const start = async () => {
    const a = new AbortController();
    abort.current = a;
    setError(null);
    setJob({ f: 0, what: 'Starting' });
    try {
      const r = await buildAutoEdit(
        { paths: rides, musicPath: music, length: length === 'song' ? (music ? 'song' : 60e6) : Number(length) * 1e6, framing, pace, use, slowJumps, follow, viewFov: Number(view) },
        p.clipFor, (f, what) => setJob({ f, what }), a.signal,
      );
      await p.onMade(r);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    } finally {
      setJob(null);
      abort.current = null;
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal auto-edit-dialog" role="dialog" aria-label="Auto edit">
        <h2>Auto edit</h2>
        <p className="hint">Picks the best moments of your rides from what the camera recorded (jumps, HiLight tags, speed) and cuts them to the beat of a song. It’s saved as a new project; the edit you have open stays as it is.</p>
        <div className="field">Rides
          <div className="auto-edit-rides">
            {ready.length ? ready.map((x) => {
              const m = mediaNow(x)!;
              const jumps = m.telemetry.jumps({}).length;
              return (
                <label key={x} className="check">
                  <input type="checkbox" checked={picked.has(x)} disabled={!!job} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(x); else n.delete(x); return n; })} />
                  <span>{baseName(x)}</span>
                  <span className="muted small">{fmtTime(m.durationUs)}{jumps ? ` · ${jumps} jump${jumps === 1 ? '' : 's'}` : ''}{m.hilights.length ? ` · ${m.hilights.length} HiLight${m.hilights.length === 1 ? '' : 's'}` : ''}{!m.telemetry.hasGps && !m.telemetry.hasAccel ? ' · no ride data' : ''}</span>
                </label>
              );
            }) : <p className="hint">Import some videos into Media first.</p>}
          </div>
        </div>
        <div className="field">Music
          <div className="row-buttons">
            <select value={music ?? ''} disabled={!!job} onChange={(e) => setMusic(e.target.value || null)}>
              <option value="">No music</option>
              {[...new Set([...p.songs, ...(music ? [music] : [])])].map((s) => <option key={s} value={s}>{baseName(s)}</option>)}
            </select>
            <button disabled={!!job} onClick={() => void chooseMusic()}>Choose a song…</button>
          </div>
          {music && <p className="hint">The song is re-cut at its bar lines to fit, keeping its start and its real ending.</p>}
        </div>
        <div className="field">Length <Seg value={length} options={LENGTHS} onChange={setLength} disabled={!!job} /></div>
        <div className="field">Shape <Seg value={framing} options={SHAPES} onChange={setFraming} disabled={!!job} /></div>
        {any360 && (
          <div className="field">View <Seg value={view} options={VIEWS} onChange={setView} disabled={!!job} />
            <p className="hint">How much of the 360 picture each clip shows. It’s the same on every clip: change it later in Lens, then Use this lens on all clips.</p>
          </div>
        )}
        <div className="field">Cuts <Seg value={pace} options={PACES} onChange={setPace} disabled={!!job} /></div>
        <div className="field">Look for
          {LOOK_FOR.map(([k, label, what]) => (
            <label key={k} className="check" title={what}>
              <input type="checkbox" checked={use[k]} disabled={!!job} onChange={(e) => setUse((u) => ({ ...u, [k]: e.target.checked }))} /> {label}
            </label>
          ))}
        </div>
        <label className="check"><input type="checkbox" checked={slowJumps} disabled={!!job} onChange={(e) => setSlowJumps(e.target.checked)} /> Slow down every jump</label>
        <label className="check"><input type="checkbox" checked={follow} disabled={!!job} onChange={(e) => setFollow(e.target.checked)} /> Follow the riding (360 clips face where you ride; others keep the action in frame)</label>
        {job && (
          <div>
            <p className="hint">{job.what}… {Math.round(job.f * 100)}%</p>
            <div className="flow-progress"><span style={{ width: `${Math.round(job.f * 100)}%` }} /></div>
          </div>
        )}
        {error && <p className="error-text">The auto edit couldn’t be made: {error}</p>}
        <div className="modal-actions">
          {job ? <button onClick={() => abort.current?.abort()}>Stop</button> : <button onClick={p.onClose}>Cancel</button>}
          <button className="primary" disabled={!!job || !rides.length} onClick={() => void start()}>Make the edit</button>
        </div>
      </div>
    </div>
  );
}
