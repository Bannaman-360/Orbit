// Licence keys and the free plan's export count, without Electron (so they can be unit-tested).
//
// A licence key is a small signed note: who bought Pro, and when. It's signed with our private key
// (kept off GitHub, see scripts/make-licence.mjs) and checked here with the public key, so it
// works offline and can't be made up.
//
// The free plan's 1080p exports are counted on this computer. With no server the count can't be
// made tamper-proof, only harder to reset: each copy is sealed with a code tied to this computer
// and user, two copies are kept in different places (the higher count wins), a copy that was
// edited counts as the month's exports used up, and time never goes backwards (the latest time
// seen is kept), so setting the clock back doesn't start a new month or stretch the trial.

import { createHash, createHmac, createPrivateKey, createPublicKey, sign, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import { FREE_HD_PER_MONTH, TRIAL_DAYS } from '@ace/project/src/pro';

/** Our licence public key (Ed25519). The private half signs keys. */
export const LICENCE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAfKwp7F07Fa4u4Q5hRMITogxhx490dQ3Zx1Vro7No0Qw=
-----END PUBLIC KEY-----`;

export interface LicencePayload {
  v: 1;
  /** Order or licence id. */
  id: string;
  /** Who it's for. */
  name: string;
  email?: string;
  plan: 'pro';
  /** When it was made, YYYY-MM-DD. */
  issued: string;
}

const PREFIX = 'ACE1-';
const b64u = (b: Buffer) => b.toString('base64url');

/** A licence key for this payload, signed with a private key (PEM or KeyObject). */
export function makeKey(p: LicencePayload, privateKey: string | KeyObject): string {
  const body = Buffer.from(JSON.stringify(p), 'utf8');
  const key = typeof privateKey === 'string' ? createPrivateKey(privateKey) : privateKey;
  return `${PREFIX}${b64u(body)}.${b64u(sign(null, body, key))}`;
}

/** The payload of a genuine key, or null. Spaces and line breaks from pasting are ignored. */
export function readKey(text: string, publicKey: string | KeyObject = LICENCE_PUBLIC_KEY): LicencePayload | null {
  const t = text.replace(/\s+/g, '');
  if (!t.startsWith(PREFIX)) return null;
  const [b, s] = t.slice(PREFIX.length).split('.');
  if (!b || !s) return null;
  try {
    const body = Buffer.from(b, 'base64url'), sig = Buffer.from(s, 'base64url');
    const key = typeof publicKey === 'string' ? createPublicKey(publicKey) : publicKey;
    if (!verify(null, body, key, sig)) return null;
    const p = JSON.parse(body.toString('utf8')) as LicencePayload;
    return p && p.v === 1 && p.plan === 'pro' && typeof p.id === 'string' && typeof p.name === 'string' ? p : null;
  } catch {
    return null;
  }
}

// --- The free plan's count --------------------------------------------------------------------

export interface Usage {
  /** The month counted, YYYY-MM (local time). */
  month: string;
  /** 1080p exports made in that month. */
  hd: number;
  /** The latest time seen (ms). */
  seen: number;
  /** When the Pro trial started (ms); 0 = used up long ago. */
  trialStart?: number;
}

export const monthKey = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
export const nextMonthStart = (ms: number) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(); };

/** The sealing secret for this computer and user. */
export const usageSecret = (machine: string) => createHash('sha256').update(`ace-usage-v1|${machine}|5f1c0e7a`).digest();

const mac = (u: Usage, secret: Buffer) => createHmac('sha256', secret).update(JSON.stringify([u.month, u.hd, u.seen, u.trialStart ?? null])).digest('base64url');

export function sealUsage(u: Usage, secret: Buffer): string {
  return JSON.stringify({ ...u, mac: mac(u, secret) });
}

/** A stored copy: its usage, 'tampered' when it was changed, or null when there is none. */
export function openUsage(text: string | null, secret: Buffer): Usage | 'tampered' | null {
  if (text === null) return null;
  try {
    const o = JSON.parse(text) as Usage & { mac?: string };
    const u: Usage = { month: String(o.month), hd: Number(o.hd), seen: Number(o.seen), ...(o.trialStart !== undefined ? { trialStart: Number(o.trialStart) } : {}) };
    const want = Buffer.from(mac(u, secret)), got = Buffer.from(String(o.mac ?? ''));
    return want.length === got.length && timingSafeEqual(want, got) && Number.isFinite(u.hd) && Number.isFinite(u.seen) ? u : 'tampered';
  } catch {
    return 'tampered';
  }
}

/** One usage from the stored copies, as of `now` (or the latest time seen, if that's later). */
export function mergeUsage(copies: (Usage | 'tampered' | null)[], now: number): Usage {
  const good = copies.filter((c): c is Usage => !!c && c !== 'tampered');
  const tampered = copies.includes('tampered');
  const at = Math.max(now, ...good.map((c) => c.seen));
  const month = monthKey(at);
  let hd = Math.max(0, ...good.filter((c) => c.month === month).map((c) => Math.min(FREE_HD_PER_MONTH, Math.max(0, c.hd))));
  if (tampered) hd = FREE_HD_PER_MONTH;
  const starts = good.map((c) => c.trialStart).filter((t): t is number => t !== undefined);
  if (tampered) starts.push(0);
  return { month, hd, seen: at, ...(starts.length ? { trialStart: Math.min(...starts) } : {}) };
}

export const TRIAL_MS = TRIAL_DAYS * 24 * 3600 * 1000;
/** When the trial ends (ms), or null when it was never started. */
export const trialEnds = (u: Usage) => (u.trialStart === undefined ? null : u.trialStart + TRIAL_MS);
export const trialActive = (u: Usage) => { const e = trialEnds(u); return e !== null && u.seen < e; };
