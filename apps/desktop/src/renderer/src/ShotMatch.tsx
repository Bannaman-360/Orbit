// The Shot match section of the Color panel: match this clip's colour to another clip (two
// cameras on the same ride), or every other clip to this one. Its own correction, as in Resolve:
// the grade stays as it is, and Remove takes the match off.

import { useState } from 'react';
import type { OffKey, Timeline, TimelineClip } from '@ace/project';
import { Section, Slider, type Units } from './ui';
import { clipName } from './shotMatchRun';

const PCT: Units = { to: (v) => v * 100, from: (n) => n / 100, digits: 0 };
const pct = (v: number) => `${Math.round(v * 100)}%`;

export function ShotMatchSection(p: {
  clip: TimelineClip;
  timeline: Timeline;
  onClip: (patch: Partial<TimelineClip>, key: string) => void;
  sw: (key: OffKey) => { on: boolean; onToggle: () => void };
  /** Working on it: what it says while it does. */
  busy: string | null;
  onMatchTo: (referenceId: string) => void;
  onMatchAllToThis: () => void;
}) {
  const { clip, timeline: tl } = p;
  const m = clip.match;
  const t = p.sw('match');
  const others = [...tl.clips, ...tl.connected].filter((c) => c.id !== clip.id && !c.mediaPath.startsWith('seq:'));
  const [pick, setPick] = useState('');
  const ref = others.some((c) => c.id === pick) ? pick : others[0]?.id ?? '';
  return (
    <Section title="Shot match" pro badge={m ? (t.on ? 'On' : 'Off') : undefined} actions={m ? <button className="link" onClick={() => p.onClip({ match: undefined }, 'match-off')}>Remove</button> : undefined}>
      {m && <p className="hint" data-shot-match-to>Matched to {m.to || 'another clip'}.</p>}
      {m && <Slider label="Strength" value={m.mix} min={0} max={1} reset={1} units={PCT} format={pct} toggle={t} onChange={(v) => p.onClip({ match: { ...m, mix: v } }, 'match-mix')} />}
      {others.length ? (
        <>
          <label className="field">Match this clip to
            <select value={ref} onChange={(e) => setPick(e.target.value)} disabled={!!p.busy}>
              {others.map((c) => <option key={c.id} value={c.id}>{clipName(tl, c.id)}</option>)}
            </select>
          </label>
          <div className="row-buttons">
            <button disabled={!!p.busy || !ref} onClick={() => p.onMatchTo(ref)} data-shot-match>{m ? 'Match again' : 'Match'}</button>
            <button disabled={!!p.busy} onClick={p.onMatchAllToThis} title="Every other clip gets a match to this one" data-shot-match-all>Match all clips to this one</button>
          </div>
        </>
      ) : (
        <p className="hint">Add another clip to match this one to.</p>
      )}
      {p.busy && <p className="hint" aria-live="polite">{p.busy}</p>}
      <p className="hint">Looks at five moments of both clips and evens out colour balance, brightness and how strong colours are, like Shot Match in DaVinci Resolve. It’s kept apart from your grade, which you can still change; the LUT and film look go on top. Works best when both clips show similar light.</p>
    </Section>
  );
}
