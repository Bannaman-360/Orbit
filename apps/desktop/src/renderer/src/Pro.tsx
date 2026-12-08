// Pro: the licence state, the small "Pro" badge on Pro tools, and the Pro window (enter a key,
// start the trial, see what in an edit needs Pro). Free users can try every Pro tool in the
// preview; exporting asks for Pro (see proUses in @ace/project).

import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { FREE_HD_PER_MONTH, groupProUses, TRIAL_DAYS, type ProUse } from '@ace/project';
import { APP_NAME } from '../../brand';
import { ace, type LicenceState } from './api';
import { overlayRoot } from './ui/drag';

const FREE: LicenceState = { plan: 'free', trialUsed: false, hdUsed: 0, hdLimit: FREE_HD_PER_MONTH, resetsAt: 0, canBuy: false, appName: APP_NAME };
let current: LicenceState | null = null;
const listeners = new Set<() => void>();
const set = (s: LicenceState) => { current = s; for (const l of listeners) l(); };

/** Reads the licence again (after a change, or when the app comes back to the front). */
export async function refreshLicence(): Promise<LicenceState> {
  try { set(await ace.licenceState()); } catch { if (!current) set(FREE); }
  return current!;
}
export const licenceNow = () => current ?? FREE;
/** Pro or trial: everything unlocked, no watermark. */
export const hasPro = (s: LicenceState = licenceNow()) => s.plan !== 'free';
export const setLicence = set;

const subscribe = (f: () => void) => { listeners.add(f); if (!current) void refreshLicence(); return () => { listeners.delete(f); }; };
export const useLicence = () => useSyncExternalStore(subscribe, licenceNow);

/** The small badge on a Pro tool, shown on the free plan only. */
export function ProBadge({ title = 'A Pro feature: try it here, and export it with Pro' }: { title?: string }) {
  const s = useLicence();
  if (hasPro(s)) return null;
  return <span className="pro-badge" title={title}>Pro</span>;
}

/** The free plan's watermark words, or undefined with Pro. */
export const watermarkFor = (s: LicenceState = licenceNow()) => (hasPro(s) ? undefined : `Made with ${s.appName}`);

const dateOf = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
/** "2 of 3 left this month", for the free plan. */
export const hdLeftText = (s: LicenceState) => {
  const left = Math.max(0, s.hdLimit - s.hdUsed);
  return left ? `${left} of ${s.hdLimit} free 1080p exports left this month` : `This month’s ${s.hdLimit} free 1080p exports are used. More on ${dateOf(s.resetsAt)}.`;
};

// --- The Pro window -----------------------------------------------------------------------------

export type ProAsk =
  /** Opened from the menu: the plan, and the key. */
  | { why: 'account' }
  /** An export or a Pro-only action: what needs Pro. */
  | { why: 'needs'; uses: ProUse[]; action?: string }
  /** The month's free 1080p exports are used. */
  | { why: 'hd'; onSmaller?: () => void };

let ask: ProAsk | null = null;
const askListeners = new Set<() => void>();
let resolveAsk: ((pro: boolean) => void) | null = null;
const setAsk = (a: ProAsk | null) => { ask = a; for (const l of askListeners) l(); };

/** Opens the Pro window; resolves true when the user ends it with Pro (key entered or trial started). */
export function askPro(a: ProAsk): Promise<boolean> {
  resolveAsk?.(false);
  setAsk(a);
  return new Promise((res) => { resolveAsk = res; });
}
/** For a Pro-only action (batch export, saved presets, beats): true when it may go ahead. */
export async function needPro(feature: ProUse['feature'], action: string): Promise<boolean> {
  if (hasPro()) return true;
  return askPro({ why: 'needs', uses: [{ feature, where: action }], action });
}

/** The Pro window, mounted once at the top of the app. */
export function ProWindow() {
  const a = useSyncExternalStore((f) => { askListeners.add(f); return () => { askListeners.delete(f); }; }, () => ask);
  const s = useLicence();
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setKey(''); setError(null); if (a) void refreshLicence(); }, [a]);
  if (!a) return null;
  const close = (pro = hasPro()) => { const r = resolveAsk; resolveAsk = null; setAsk(null); r?.(pro); };
  const done = (next: LicenceState | undefined, err: string | undefined) => {
    if (next) set(next);
    if (err) setError(err);
    else if (next && hasPro(next) && a.why !== 'account') close(true);
  };
  const activate = async () => {
    setBusy(true);
    try { const r = await ace.licenceActivate(key); done(r.state, r.error); } finally { setBusy(false); }
  };
  const trial = async () => {
    setBusy(true);
    try { const r = await ace.licenceStartTrial(); done(r.state, r.error); } finally { setBusy(false); }
  };
  const remove = async () => set(await ace.licenceRemove());
  const groups = a.why === 'needs' ? groupProUses(a.uses) : [];
  const free = !hasPro(s);

  return createPortal(
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal pro-window" role="dialog" aria-label="Pro">
        <h2>{a.why === 'account' ? (s.plan === 'pro' ? 'You have Pro' : s.plan === 'trial' ? 'Pro trial' : 'Get Pro') : a.why === 'hd' ? 'Free 1080p exports used' : a.action ? `${a.action} is a Pro feature` : 'This edit uses Pro features'}</h2>
        {a.why === 'needs' && (
          <>
            <p className="muted">{a.action ? 'Try it free for ' + TRIAL_DAYS + ' days, or get Pro to use it.' : 'You can keep trying them here. To export this edit, start the free trial or get Pro, or take these out:'}</p>
            {!a.action && (
              <ul className="pro-uses">
                {groups.map((g) => <li key={g.feature}><b>{g.label}</b><span className="muted">{g.where.slice(0, 4).join(', ')}{g.where.length > 4 ? ` and ${g.where.length - 4} more` : ''}</span></li>)}
              </ul>
            )}
          </>
        )}
        {a.why === 'hd' && <p className="muted">The free plan exports 1080p {s.hdLimit} times a month, and 720p as often as you like. The count starts again on {dateOf(s.resetsAt)}. Pro has no limit, and exports up to 4K.</p>}
        {a.why === 'account' && s.plan === 'pro' && <p>Licensed to <b>{s.name}</b>{s.email ? ` (${s.email})` : ''}. Every feature is unlocked and exports have no watermark.</p>}
        {a.why === 'account' && s.plan === 'trial' && <p>Every Pro feature is unlocked until {dateOf(s.trialEndsAt!)}. After that, edits keep their Pro features, and exporting them needs Pro.</p>}
        {a.why === 'account' && s.plan === 'free' && (
          <>
            <p className="muted">You’re on the free plan: every editing tool to try, exports up to 1080p at 30 fps with a small watermark, and {hdLeftText(s).charAt(0).toLowerCase() + hdLeftText(s).slice(1)}</p>
            <ul className="pro-perks">
              <li>Exports up to 4K at 60 fps, with no watermark and no monthly limit</li>
              <li>Picture in picture, masks, multicam and compound clips</li>
              <li>Colour wheels, curves, film looks and noise reduction</li>
              <li>Every title, transition, effect and gauge</li>
              <li>Sound tools and AI tools</li>
            </ul>
          </>
        )}
        {free && (
          <>
            <div className="field-row">
              <input value={key} placeholder="Paste your licence key (ACE1-…)" aria-label="Licence key" spellCheck={false} onChange={(e) => { setKey(e.target.value); setError(null); }} onKeyDown={(e) => { if (e.key === 'Enter' && key.trim()) void activate(); }} />
              <button disabled={!key.trim() || busy} onClick={() => void activate()}>Activate</button>
            </div>
            {error && <p className="error">{error}</p>}
          </>
        )}
        <div className="modal-actions">
          {s.plan === 'pro' && a.why === 'account' && s.name !== 'Self-test' && <button className="ghost" onClick={() => void remove()} title="Take the licence off this computer, to move it to another one">Remove licence</button>}
          {a.why === 'hd' && a.onSmaller && <button onClick={() => { close(false); a.onSmaller!(); }}>Export at 720p</button>}
          <button onClick={() => close()}>{free ? 'Not now' : 'Close'}</button>
          {free && !s.trialUsed && <button className={s.canBuy ? '' : 'primary'} disabled={busy} onClick={() => void trial()}>Try Pro free for {TRIAL_DAYS} days</button>}
          {free && s.canBuy && <button className="primary" onClick={() => void ace.licenceBuy()}>Get Pro</button>}
        </div>
      </div>
    </div>,
    overlayRoot(),
  );
}
