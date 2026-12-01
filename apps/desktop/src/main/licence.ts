// Pro licence and the free plan's limits, for the renderer (see licenceCore.ts for how they work).

import { ipcMain, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FREE_HD_PER_MONTH } from '@ace/project/src/pro';
import { mergeUsage, nextMonthStart, openUsage, readKey, sealUsage, trialActive, trialEnds, usageSecret, type LicencePayload, type Usage } from './licenceCore';

/** Where Pro is sold (empty until the shop is open: the Buy button is hidden). */
export const BUY_URL = '';

export interface LicenceState {
  plan: 'free' | 'trial' | 'pro';
  /** Pro: who it's licensed to. */
  name?: string;
  email?: string;
  /** Trial: when it ends (ms). */
  trialEndsAt?: number;
  /** The trial was started on this computer (it can't be started again). */
  trialUsed: boolean;
  /** Free: 1080p exports this month. */
  hdUsed: number;
  hdLimit: number;
  /** When the count starts again (ms). */
  resetsAt: number;
  canBuy: boolean;
  /** For the free plan's watermark. */
  appName: string;
}

interface Setup {
  userData: string;
  /** Development self-tests run as Pro (except the licence mode, which tests the free plan). */
  testPro: boolean;
  selftest: boolean;
  appName: string;
}

export function setupLicence({ userData, testPro, selftest, appName }: Setup) {
  const keyFile = path.join(userData, 'licence.key');
  const usageFiles = [path.join(userData, 'usage.dat'), selftest ? path.join(userData, 'usage-2.dat') : secondCopy()];
  const secret = usageSecret(`${os.hostname()}|${os.userInfo().username}`);
  let licence: LicencePayload | null = null;
  let licenceRead = false;
  /** 1080p exports claimed and not yet finished: only these can be given back. */
  const claims = new Set<string>();

  const readText = (f: string) => readFile(f, 'utf8').catch(() => null);
  const loadLicence = async () => {
    if (!licenceRead) { licence = readKey((await readText(keyFile)) ?? ''); licenceRead = true; }
    return licence;
  };
  const loadUsage = async () => mergeUsage(await Promise.all(usageFiles.map(async (f) => openUsage(await readText(f), secret))), Date.now());
  const saveUsage = async (u: Usage) => {
    const text = sealUsage(u, secret);
    await Promise.all(usageFiles.map(async (f) => {
      try { mkdirSync(path.dirname(f), { recursive: true }); await writeFile(f, text); } catch { /* the other copy still counts */ }
    }));
  };

  const state = async (): Promise<LicenceState> => {
    const u = await loadUsage();
    const base = { trialUsed: u.trialStart !== undefined, hdUsed: u.hd, hdLimit: FREE_HD_PER_MONTH, resetsAt: nextMonthStart(u.seen), canBuy: !!BUY_URL, appName };
    if (testPro) return { ...base, plan: 'pro', name: 'Self-test' };
    const l = await loadLicence();
    if (l) return { ...base, plan: 'pro', name: l.name, ...(l.email ? { email: l.email } : {}) };
    if (trialActive(u)) return { ...base, plan: 'trial', trialEndsAt: trialEnds(u)! };
    return { ...base, plan: 'free' };
  };

  ipcMain.handle('licence:state', async () => {
    // Keep the latest time seen moving forward, so a clock set back doesn't undo a month or a trial.
    const u = await loadUsage();
    await saveUsage(u);
    return state();
  });
  ipcMain.handle('licence:activate', async (_e, text: string) => {
    const p = readKey(String(text ?? ''));
    if (!p) return { error: 'That key isn’t right. Copy the whole key from your receipt email, from ACE1- to the end, and paste it again.' };
    await writeFile(keyFile, String(text).replace(/\s+/g, ''));
    licence = p; licenceRead = true;
    return { state: await state() };
  });
  ipcMain.handle('licence:remove', async () => {
    await rm(keyFile, { force: true });
    licence = null; licenceRead = true;
    return state();
  });
  ipcMain.handle('licence:start-trial', async () => {
    const u = await loadUsage();
    if (u.trialStart !== undefined) return { error: 'The free trial has already been used on this computer.' };
    await saveUsage({ ...u, trialStart: u.seen });
    return { state: await state() };
  });
  /** A free 1080p export is starting: use one of the month's (Pro and trial always may). */
  ipcMain.handle('licence:claim-hd', async () => {
    const s = await state();
    if (s.plan !== 'free') return { ok: true, state: s };
    const u = await loadUsage();
    if (u.hd >= FREE_HD_PER_MONTH) return { ok: false, state: s };
    await saveUsage({ ...u, hd: u.hd + 1 });
    const claim = randomUUID();
    claims.add(claim);
    return { ok: true, claim, state: await state() };
  });
  /** A free 1080p export failed or was cancelled: give it back. */
  ipcMain.handle('licence:refund-hd', async (_e, claim: string) => {
    if (claims.delete(String(claim))) {
      const u = await loadUsage();
      if (u.hd > 0) await saveUsage({ ...u, hd: u.hd - 1 });
    }
    return state();
  });
  /** A free 1080p export finished: its claim can no longer be given back. */
  ipcMain.handle('licence:spend-hd', (_e, claim: string) => { claims.delete(String(claim)); });
  ipcMain.handle('licence:buy', () => { if (BUY_URL) void shell.openExternal(BUY_URL); });
  /** Self-tests only: start from a new computer's state. */
  ipcMain.handle('licence:selftest-reset', async () => {
    if (!selftest) return;
    await Promise.all([keyFile, ...usageFiles].map((f) => rm(f, { force: true })));
    licence = null; licenceRead = true;
  });
}

/** The second copy of the count, outside the app's own folder (so removing that doesn't reset it). */
function secondCopy(): string {
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', '.ace-state');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), '.ace-state');
  return path.join(process.env.XDG_STATE_HOME || path.join(home, '.local', 'state'), '.ace-state');
}
