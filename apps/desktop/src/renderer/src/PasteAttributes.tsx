// Paste attributes: pick which of the copied clip's settings to paste, and which clips get them.

import { useMemo, useState } from 'react';
import { animates, ATTR_GROUPS, changedGroups, type AttrGroup, type CopiedAttributes } from '@ace/project';

export interface PasteTarget {
  id: string;
  /** "Clip 3" or "V2". */
  where: string;
  name: string;
  is360: boolean;
}

export function PasteAttributesDialog(p: {
  copied: CopiedAttributes;
  copiedName: string;
  copied360: boolean;
  targets: PasteTarget[];
  /** Clips ticked to start with. */
  picked: string[];
  onPaste: (ids: string[], groups: AttrGroup[], moves: boolean) => void;
  onClose: () => void;
}) {
  const changed = useMemo(() => changedGroups(p.copied.clip), [p.copied]);
  const [groups, setGroups] = useState<Set<AttrGroup>>(() => new Set(changed.filter((g) => g !== 'sound')));
  const [ids, setIds] = useState<Set<string>>(() => new Set(p.picked.filter((id) => p.targets.some((t) => t.id === id))));
  const [moves, setMoves] = useState(true);
  const flip = <T,>(set: Set<T>, x: T) => { const n = new Set(set); if (n.has(x)) n.delete(x); else n.add(x); return n; };
  const moving = [...groups].filter((g) => animates(p.copied.clip, g));
  const kinds = [...ids].map((id) => p.targets.find((t) => t.id === id)).filter((t) => t && t.is360 !== p.copied360).length;
  const lensy = groups.has('view') || groups.has('stabilize') || groups.has('lenses');
  const n = ids.size;
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && p.onClose()}>
      <div className="modal paste-attrs" role="dialog" aria-label="Paste attributes">
        <h2>Paste attributes</h2>
        <p className="hint">From <b>{p.copiedName}</b>. Pick what to paste, then the clips to paste it onto. You can undo it in one step.</p>
        <div className="paste-cols">
          <div className="paste-col">
            <div className="paste-head"><b>What to paste</b><span className="grow" />
              <button className="link" onClick={() => setGroups(new Set(ATTR_GROUPS.map((g) => g.id)))}>All</button>
              <button className="link" onClick={() => setGroups(new Set())}>None</button>
            </div>
            <div className="paste-list">
              {ATTR_GROUPS.map((g) => (
                <label key={g.id} className="check paste-row" title={g.detail}>
                  <input type="checkbox" checked={groups.has(g.id)} onChange={() => setGroups(flip(groups, g.id))} />
                  <span className="paste-text">
                    <span>{g.label}</span>
                    <span className="muted small">{changed.includes(g.id) ? g.detail : 'Not changed on the copied clip: pasting it sets it back'}</span>
                  </span>
                </label>
              ))}
            </div>
            {moving.length > 0 && (
              <label className="check paste-moves">
                <input type="checkbox" checked={moves} onChange={() => setMoves(!moves)} />
                <span>Keyframed moves too, timed from each clip’s start <span className="muted small">(off: the settings at the copied frame, for the whole clip)</span></span>
              </label>
            )}
          </div>
          <div className="paste-col">
            <div className="paste-head"><b>Paste onto</b><span className="grow" />
              <button className="link" onClick={() => setIds(new Set(p.targets.map((t) => t.id)))}>All</button>
              <button className="link" onClick={() => setIds(new Set())}>None</button>
            </div>
            <div className="paste-list">
              {p.targets.length === 0 && <p className="muted small">There are no other clips on the timeline.</p>}
              {p.targets.map((t) => (
                <label key={t.id} className="check paste-row">
                  <input type="checkbox" checked={ids.has(t.id)} onChange={() => setIds(flip(ids, t.id))} />
                  <span className="paste-text">
                    <span>{t.where} · {t.name}</span>
                    <span className="muted small">{t.is360 ? '360°' : 'Regular'}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
        {lensy && kinds > 0 && <p className="hint">{kinds === 1 ? 'One picked clip is' : `${kinds} picked clips are`} {p.copied360 ? 'regular, not 360°' : '360°, not regular'}, so the view, lens and stabilization may look different there.</p>}
        <div className="modal-actions">
          <button onClick={p.onClose}>Cancel</button>
          <button className="primary" disabled={!n || !groups.size} onClick={() => p.onPaste([...ids], ATTR_GROUPS.map((g) => g.id).filter((g) => groups.has(g)), moves)}>
            {n ? `Paste onto ${n} clip${n === 1 ? '' : 's'}` : 'Paste'}
          </button>
        </div>
      </div>
    </div>
  );
}
