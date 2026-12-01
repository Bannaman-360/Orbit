import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeKey, mergeUsage, monthKey, nextMonthStart, openUsage, readKey, sealUsage, trialActive, TRIAL_MS, usageSecret, type LicencePayload, type Usage } from './licenceCore';

const pair = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const payload: LicencePayload = { v: 1, id: 'order-1', name: 'Rider One', email: 'rider@example.com', plan: 'pro', issued: '2026-12-01' };

describe('licence keys', () => {
  it('reads a key it signed, even pasted with spaces and line breaks', () => {
    const key = makeKey(payload, pair.privateKey);
    expect(readKey(key, pair.publicKey)).toEqual(payload);
    const pasted = ` ${key.slice(0, 40)}\n  ${key.slice(40)} `;
    expect(readKey(pasted, pair.publicKey)).toEqual(payload);
  });
  it('refuses keys signed by someone else, changed, or made up', () => {
    expect(readKey(makeKey(payload, other.privateKey), pair.publicKey)).toBeNull();
    const key = makeKey(payload, pair.privateKey);
    const [body, sig] = key.slice(5).split('.');
    const forged = Buffer.from(JSON.stringify({ ...payload, name: 'Someone else' })).toString('base64url');
    expect(readKey(`ACE1-${forged}.${sig}`, pair.publicKey)).toBeNull();
    expect(readKey(`ACE1-${body}`, pair.publicKey)).toBeNull();
    expect(readKey('ACE1-hello.world', pair.publicKey)).toBeNull();
    expect(readKey('', pair.publicKey)).toBeNull();
  });
  it('accepts no key with the shipped public key unless signed by its private half', () => {
    expect(readKey(makeKey(payload, pair.privateKey))).toBeNull();
  });
});

describe('the free plan’s count', () => {
  const secret = usageSecret('mac|rider');
  const at = (s: string) => new Date(s).getTime();

  it('round-trips a sealed copy and spots edits', () => {
    const u: Usage = { month: '2026-12', hd: 2, seen: at('2026-12-05T10:00:00'), trialStart: at('2026-12-01T09:00:00') };
    const text = sealUsage(u, secret);
    expect(openUsage(text, secret)).toEqual(u);
    expect(openUsage(text.replace('"hd":2', '"hd":0'), secret)).toBe('tampered');
    expect(openUsage(text, usageSecret('another computer'))).toBe('tampered');
    expect(openUsage('not json', secret)).toBe('tampered');
    expect(openUsage(null, secret)).toBeNull();
  });

  it('keeps the higher count of two copies, and starts again in a new month', () => {
    const now = at('2026-12-20T12:00:00');
    const a: Usage = { month: '2026-12', hd: 1, seen: at('2026-12-10T12:00:00') };
    const b: Usage = { month: '2026-12', hd: 3, seen: at('2026-12-11T12:00:00') };
    expect(mergeUsage([a, b], now).hd).toBe(3);
    // One copy removed: the other still counts.
    expect(mergeUsage([null, b], now).hd).toBe(3);
    // Both gone: a fresh start (the limit of an offline count).
    expect(mergeUsage([null, null], now)).toEqual({ month: '2026-12', hd: 0, seen: now });
    expect(mergeUsage([b], at('2027-01-02T08:00:00')).hd).toBe(0);
  });

  it('treats an edited copy as the month used up and the trial used', () => {
    const u = mergeUsage([{ month: '2026-12', hd: 0, seen: at('2026-12-01T00:00:00') }, 'tampered'], at('2026-12-02T00:00:00'));
    expect(u.hd).toBe(3);
    expect(u.trialStart).toBe(0);
    expect(trialActive(u)).toBe(false);
  });

  it('ignores the clock being set back', () => {
    const later: Usage = { month: '2027-01', hd: 3, seen: at('2027-01-15T12:00:00') };
    // Clock set back to December: still January, still used up.
    const u = mergeUsage([later], at('2026-12-15T12:00:00'));
    expect(u.month).toBe('2027-01');
    expect(u.hd).toBe(3);
  });

  it('runs the trial for seven days from its start, clock tricks or not', () => {
    const start = at('2026-12-01T09:00:00');
    const during = mergeUsage([{ month: '2026-12', hd: 0, seen: start, trialStart: start }], start + TRIAL_MS - 1000);
    expect(trialActive(during)).toBe(true);
    const after = mergeUsage([{ ...during, seen: start + TRIAL_MS + 1000 }], start);
    expect(trialActive(after)).toBe(false);
  });

  it('names months and their ends in local time', () => {
    expect(monthKey(at('2026-12-31T23:30:00'))).toBe('2026-12');
    expect(nextMonthStart(at('2026-12-31T23:30:00'))).toBe(at('2027-01-01T00:00:00'));
  });
});
