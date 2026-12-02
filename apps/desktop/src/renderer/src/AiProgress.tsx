// "AI progress": what the AI tools are working on now, so a long job can be followed: the improved
// copies (smooth slow motion, sharper pictures, made one at a time in the background or for an
// export), smart reframe, and AI model downloads.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { TimelineClip } from '@ace/project';
import { baseName } from './api';
import { copyState, keyOf, onCopyChange } from './aiCopy';
import { aiJobs, fmtLeft, TimeLeft, type AiJob } from './aiJobs';
import { megabytes, useModels } from './aiModels';
import { mediaNow } from './media';

let tick = 0;
onCopyChange(() => { tick++; });
const copyTick = () => tick;

/** The improved copies the clips want, in the order they're made. */
export const copyJobs = (clips: TimelineClip[]): AiJob[] => aiJobs(clips, copyState, keyOf, (c) => !!mediaNow(c.mediaPath)?.is360);
export const clipName = (c: TimelineClip) => baseName(c.mediaPath);

const STATE: Record<AiJob['state'], string> = { making: 'Making', waiting: 'Waiting', failed: 'Couldn’t be made', ready: 'Ready' };

export function AiProgressPanel(p: {
  clips: TimelineClip[];
  reframe: { label: string; progress: number } | null;
  onStopReframe: () => void;
  onGoTo: (c: TimelineClip) => void;
  onRetry: (c: TimelineClip) => void;
  onClose: () => void;
}) {
  useSyncExternalStore(onCopyChange, copyTick);
  const models = useModels().filter((m) => m.state === 'downloading');
  const jobs = copyJobs(p.clips);
  // A clock for "time left" and "hasn't moved", while something is being made.
  const live = jobs.some((j) => j.state === 'making') || !!p.reframe;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  const left = useMemo(() => new TimeLeft(), []);
  const reframeKey = `reframe|${p.reframe?.label ?? ''}`;
  const times = left.update([...jobs.filter((j) => j.state === 'making').map((j) => ({ key: j.key, fraction: j.fraction })), ...(p.reframe ? [{ key: reframeKey, fraction: p.reframe.progress }] : [])], Math.max(now, Date.now()));
  const timeLine = (key: string, fraction: number) => {
    const t = times.get(key);
    if (!t) return null;
    if (t.still >= 30) return `Hasn’t moved for ${t.still >= 120 ? `${Math.round(t.still / 60)} min` : `${Math.round(t.still)} s`}. Large or 360 clips can take a while per picture.`;
    if (fraction <= 0) return 'Getting ready (the first time, this includes loading the AI model)…';
    return t.left === null ? 'Working out the time left…' : fmtLeft(t.left);
  };
  const empty = !jobs.length && !p.reframe && !models.length;
  return (
    <div className="queue-panel ai-progress" role="dialog" aria-label="AI progress">
      <div className="queue-head">
        <h3>AI progress</h3>
        <span className="grow" />
        <button className="ghost" aria-label="Close" onClick={p.onClose}>×</button>
      </div>
      {empty && <p className="hint">Nothing is being worked on. Smooth slow motion and sharper pictures (Clip ▸ Smooth &amp; sharp) are made here one clip at a time, and Smart reframe shows here while it runs.</p>}
      {!empty && <p className="hint small">Improved copies are made one at a time. The preview shows the original until a copy is ready; an export waits for it.</p>}
      <div className="queue-list">
        {p.reframe && (
          <div className="queue-job running" data-ai-job="reframe">
            <div className="queue-row"><b>{p.reframe.label}</b><span className="muted">{Math.round(p.reframe.progress * 100)}%</span></div>
            <div className="bar"><div style={{ width: `${p.reframe.progress * 100}%` }} /></div>
            {timeLine(reframeKey, p.reframe.progress) && <span className="muted small">{timeLine(reframeKey, p.reframe.progress)}</span>}
            <div className="queue-actions"><button className="danger" onClick={p.onStopReframe}>Stop</button></div>
          </div>
        )}
        {models.map((m) => (
          <div key={m.id} className="queue-job running" data-ai-job={`model:${m.id}`}>
            <div className="queue-row"><b>Downloading {m.name}</b><span className="muted">{Math.round(m.fraction * 100)}%</span></div>
            <div className="bar"><div style={{ width: `${m.fraction * 100}%` }} /></div>
            <span className="muted small">{megabytes(m.bytes)}, once. It runs on this computer.</span>
          </div>
        ))}
        {jobs.map((j) => (
          <div key={j.key} className={`queue-job ${j.state === 'making' ? 'running' : j.state === 'ready' ? 'done' : j.state}`} data-ai-job={j.state}>
            <div className="queue-row">
              <b title={j.clip.mediaPath}>{clipName(j.clip)}{j.clips > 1 ? ` (${j.clips} clips)` : ''}</b>
              <span className="muted">{STATE[j.state]}{j.state === 'making' ? ` · ${Math.round(j.fraction * 100)}%` : ''}</span>
            </div>
            <span className="muted small">{j.what}</span>
            {(j.state === 'making' || j.state === 'waiting') && <div className="bar"><div style={{ width: `${j.fraction * 100}%` }} /></div>}
            {j.state === 'making' && timeLine(j.key, j.fraction) && <span className="muted small">{timeLine(j.key, j.fraction)}</span>}
            {j.state === 'failed' && <span className="error small">{j.error}</span>}
            <div className="queue-actions">
              <button onClick={() => p.onGoTo(j.clip)}>Show clip</button>
              {j.state === 'failed' && <button onClick={() => p.onRetry(j.clip)}>Try again</button>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
