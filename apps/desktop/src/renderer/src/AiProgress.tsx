// "AI progress": what the AI tools are working on now, so a long job can be followed: smart
// reframe and AI model downloads. (Smooth slow motion is made while exporting: the export shows
// its progress.)

import { useEffect, useMemo, useState } from 'react';
import { fmtLeft, TimeLeft } from './aiJobs';
import { megabytes, useModels } from './aiModels';
import { useVoiceVersion, voiceJobs } from './voiceClean';

export function AiProgressPanel(p: {
  reframe: { label: string; progress: number } | null;
  onStopReframe: () => void;
  onClose: () => void;
}) {
  const models = useModels().filter((m) => m.state === 'downloading');
  useVoiceVersion();
  const voices = voiceJobs().filter((v) => v.stage === 'clean');
  // A clock for "time left" and "hasn't moved", while something is being made.
  const live = !!p.reframe || voices.length > 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  const left = useMemo(() => new TimeLeft(), []);
  const reframeKey = `reframe|${p.reframe?.label ?? ''}`;
  const times = left.update([...(p.reframe ? [{ key: reframeKey, fraction: p.reframe.progress }] : []), ...voices.map((v) => ({ key: `voice|${v.path}`, fraction: v.fraction }))], Math.max(now, Date.now()));
  const timeLine = (key: string, fraction: number) => {
    const t = times.get(key);
    if (!t) return null;
    if (t.still >= 30) return `Hasn’t moved for ${t.still >= 120 ? `${Math.round(t.still / 60)} min` : `${Math.round(t.still)} s`}. Large or 360 clips can take a while per picture.`;
    if (fraction <= 0) return 'Getting ready (the first time, this includes loading the AI model)…';
    return t.left === null ? 'Working out the time left…' : fmtLeft(t.left);
  };
  const empty = !p.reframe && !models.length && !voices.length;
  return (
    <div className="queue-panel ai-progress" role="dialog" aria-label="AI progress">
      <div className="queue-head">
        <h3>AI progress</h3>
        <span className="grow" />
        <button className="ghost" aria-label="Close" onClick={p.onClose}>×</button>
      </div>
      {empty && <p className="hint">Nothing is being worked on. Smart reframe, voice cleanup and AI model downloads show here while they run. Smooth slow motion is made while exporting.</p>}
      <div className="queue-list">
        {p.reframe && (
          <div className="queue-job running" data-ai-job="reframe">
            <div className="queue-row"><b>{p.reframe.label}</b><span className="muted">{Math.round(p.reframe.progress * 100)}%</span></div>
            <div className="bar"><div style={{ width: `${p.reframe.progress * 100}%` }} /></div>
            {timeLine(reframeKey, p.reframe.progress) && <span className="muted small">{timeLine(reframeKey, p.reframe.progress)}</span>}
            <div className="queue-actions"><button className="danger" onClick={p.onStopReframe}>Stop</button></div>
          </div>
        )}
        {voices.map((v) => (
          <div key={v.path} className="queue-job running" data-ai-job={`voice:${v.path}`}>
            <div className="queue-row"><b>Voice cleanup · {v.path.split(/[\\/]/).pop()}</b><span className="muted">{Math.round(v.fraction * 100)}%</span></div>
            <div className="bar"><div style={{ width: `${v.fraction * 100}%` }} /></div>
            {timeLine(`voice|${v.path}`, v.fraction) && <span className="muted small">{timeLine(`voice|${v.path}`, v.fraction)}</span>}
          </div>
        ))}
        {models.map((m) => (
          <div key={m.id} className="queue-job running" data-ai-job={`model:${m.id}`}>
            <div className="queue-row"><b>Downloading {m.name}</b><span className="muted">{Math.round(m.fraction * 100)}%</span></div>
            <div className="bar"><div style={{ width: `${m.fraction * 100}%` }} /></div>
            <span className="muted small">{megabytes(m.bytes)}, once. It runs on this computer.</span>
          </div>
        ))}
      </div>
    </div>
  );
}
