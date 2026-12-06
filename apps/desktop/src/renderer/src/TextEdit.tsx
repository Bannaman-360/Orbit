// Text edit (milestone 9): cut the edit by deleting words.
//
// The transcript is the captions on the timeline (Auto subtitles), so it always matches the
// picture and moves with every cut, the way Premiere's text-based editing cuts a sequence:
// deleting words cuts the video they were said over and closes the gap.

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { transcriptWords, type Overlay, type Timeline } from '@ace/project';
import { ace } from './api';
import { ModelNeeded } from './AiDialogs';
import { LANGUAGES, makeSubtitles, WHISPER, type SubtitleProgress } from './subtitles';
import { fmtTime } from './ui';

const STAGE: Record<SubtitleProgress['stage'], string> = { download: 'Downloading speech to text', sound: 'Gathering the sound', listen: 'Listening' };

export function TextEditDialog(p: {
  timeline: Timeline;
  onSeek: (t: number) => void;
  onCut: (fromUs: number, toUs: number) => void;
  onCaptions: (captions: Overlay[]) => void;
  onClose: () => void;
}) {
  const words = transcriptWords(p.timeline);
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [language, setLanguage] = useState('auto');
  const [job, setJob] = useState<SubtitleProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const box = useRef<HTMLDivElement | null>(null);

  // The keys (Delete) work straight away, without clicking anything first.
  useEffect(() => { box.current?.focus(); }, []);
  // Every cut changes the words: nothing stays picked.
  useEffect(() => { setSel(null); }, [p.timeline]);

  /** The words between the two ends of the selection, in order. */
  const range = sel ? ([Math.min(sel.a, sel.b), Math.max(sel.a, sel.b)] as const) : null;
  const pick = (i: number, extend: boolean) => {
    setSel(extend && sel ? { a: sel.a, b: i } : { a: i, b: i });
    p.onSeek(words[i]!.startUs);
  };
  const cut = () => {
    if (!range) return;
    const [lo, hi] = range;
    const n = hi - lo + 1, from = words[lo]!.startUs, to = words[hi]!.endUs;
    p.onCut(from, to);
    setSel(null);
    setDone(`${n} word${n === 1 ? '' : 's'} cut out (${fmtTime(to - from)}). ⌘Z puts ${n === 1 ? 'it' : 'them'} back.`);
  };

  const listen = async () => {
    const a = new AbortController();
    abort.current = a;
    setError(null);
    setDone(null);
    setJob({ stage: 'download', fraction: 0 });
    try {
      const r = await makeSubtitles(p.timeline, language, setJob, a.signal);
      p.onCaptions(r.captions);
      setDone(r.captions.length ? 'Ready. Click a word to pick it, Shift-click for more, then Delete.' : 'No talking was heard in the clips’ sound, so there’s nothing to edit this way.');
    } catch (e) {
      if ((e as Error).name !== 'AbortError' && (e as Error).message !== 'Cancelled') setError((e as Error).message);
    } finally {
      setJob(null);
      abort.current = null;
    }
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    e.preventDefault();
    e.stopPropagation();
    cut();
  };

  // The transcript, one paragraph per caption.
  const lines: { id: string; from: number; to: number }[] = [];
  words.forEach((w, i) => {
    const last = lines[lines.length - 1];
    if (last && last.id === w.captionId) last.to = i;
    else lines.push({ id: w.captionId, from: i, to: i });
  });

  return (
    <div className="modal-backdrop">
      <div className="modal text-edit-dialog" role="dialog" aria-label="Text edit" tabIndex={-1} ref={box} onKeyDown={onKey}>
        <h2>Text edit</h2>
        {words.length === 0 ? (
          <>
            <p className="hint">Cut the edit from what was said: select words in the transcript and press Delete. It listens to the clips’ own sound first (not the music) and writes it down as captions — the same text Auto subtitles makes, which stays on the timeline to change.</p>
            <label className="field">Language spoken
              <select value={language} disabled={!!job} onChange={(e) => setLanguage(e.target.value)}>
                {LANGUAGES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
              </select>
            </label>
            <ModelNeeded id={WHISPER} />
            {job && (
              <div>
                <p className="hint">{STAGE[job.stage]}… {job.stage === 'sound' ? '' : `${Math.round(job.fraction * 100)}%`}</p>
                <div className="flow-progress"><span style={{ width: `${Math.round(job.fraction * 100)}%` }} /></div>
              </div>
            )}
            {done && <p className="notice-text">{done}</p>}
            {error && <p className="error-text">The clips couldn’t be listened to: {error}</p>}
          </>
        ) : (
          <>
            <p className="hint">Click a word to pick it, Shift-click for more, then press Delete: the video it was said over is cut out and the gap closes by itself. Captions keep only what’s left. ⌘Z undoes it.</p>
            <div className="te-body">
              {lines.map((l) => (
                <p className="te-line" key={l.id}>
                  {words.slice(l.from, l.to + 1).map((w, k) => {
                    const i = l.from + k, on = !!range && i >= range[0] && i <= range[1];
                    return (
                      <button key={i} data-word={i} className={`te-word${on ? ' on' : ''}`} title={`${fmtTime(w.startUs)} – ${fmtTime(w.endUs)}`} onClick={(e) => pick(i, e.shiftKey)}>
                        {w.text}
                      </button>
                    );
                  })}
                </p>
              ))}
            </div>
            {range && <p className="hint">{range[1] - range[0] + 1} word{range[1] > range[0] ? 's' : ''} · {fmtTime(words[range[1]]!.endUs - words[range[0]]!.startUs)} of the edit</p>}
            {done && <p className="notice-text">{done}</p>}
          </>
        )}
        <div className="modal-actions">
          {job ? (
            <button onClick={() => { abort.current?.abort(); void ace.modelsCancel(WHISPER); }}>Stop</button>
          ) : (
            <>
              <button onClick={p.onClose}>{words.length ? 'Done' : 'Cancel'}</button>
              {words.length === 0 && <button className="primary" disabled={!p.timeline.clips.length} onClick={() => void listen()}>Listen to the clips</button>}
              {words.length > 0 && <button className="primary te-delete" disabled={!range} onClick={cut}>Delete words</button>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
