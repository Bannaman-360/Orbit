// Self-test: the free plan and Pro. Runs as a new computer on the free plan (this mode isn't
// given Pro like the others): the export window shows the free limits and asks for Pro when the
// edit or settings need it; 1080p exports are counted (3 a month), given back when one doesn't
// finish, and refused once used up; free exports carry the watermark; the trial and licence keys
// unlock Pro. A real key is checked when fixtures/licence/selftest.key exists (made with
// scripts/make-licence.mjs; never committed).

import { addClip, emptyTimeline, newClip, type Timeline } from '@ace/project';
import { ace } from './api';
import { framesAt } from './calib';
import { exportTimeline, type ExportOptions } from './exporter';
import { cancelJob, enqueue, queueJobs } from './exportQueue';
import { getMedia } from './media';
import { hasPro, refreshLicence, watermarkFor } from './Pro';
import type { EditorApi } from './selftest';
import { sleep } from './sleep';

const S = 1e6;
const $ = <T extends HTMLElement = HTMLElement>(q: string) => document.querySelector<T>(q);
const click = (el: HTMLElement | null | undefined) => el?.click();
const byText = (q: string, text: string) => [...document.querySelectorAll<HTMLElement>(q)].find((b) => b.textContent?.includes(text));
const pick = (sel: HTMLSelectElement, v: string) => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, v);
  sel.dispatchEvent(new Event('change', { bubbles: true }));
};
async function until(f: () => boolean, ms = 60_000) {
  const end = performance.now() + ms;
  while (!f() && performance.now() < end) await sleep(100);
  return f();
}

export async function licenceCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };

  await ace.licenceSelftestReset();
  let s = await refreshLicence();
  ok('a new computer is on the free plan', s.plan === 'free' && s.hdUsed === 0 && !s.trialUsed && !!watermarkFor(), s);

  const all = await ace.listFixtures();
  const src = all.find((f) => f.endsWith('c8-709.mp4'));
  if (!src) return { fails: [...fails, 'fixture c8-709.mp4 missing'], ...out };
  const m = await getMedia(src);
  await api.importPaths([m.path]);
  const clip = () => ({ ...newClip(m.path, Math.min(m.durationUs, 1 * S), false), outUs: Math.min(m.durationUs, 1 * S) });
  let tl: Timeline = addClip(addClip(emptyTimeline(), clip(), 0), clip(), 1);
  tl = { ...tl, clips: tl.clips.map((c, i) => (i === 1 ? { ...c, transitionIn: { kind: 'glitch' as const, durationUs: 0.3 * S } } : c)) };
  api.setTimeline(tl);
  await sleep(500);

  // 1. The export window on the free plan.
  api.run?.('export');
  await until(() => !!$('.free-plan'), 5000);
  ok('the export window shows the free plan', !!$('.free-plan') && /1080p exports left this month/.test($('.free-plan')?.textContent ?? ''), $('.free-plan')?.textContent);
  const res = [...document.querySelectorAll<HTMLSelectElement>('.modal select')][0]!;
  ok('4K is marked Pro', [...res.options].some((o) => o.textContent === '4K (Pro)'));
  pick(res, '2160');
  await sleep(200);
  click(byText('.modal-actions button', 'Export…'));
  await until(() => !!$('.pro-window'), 5000);
  const listed = $('.pro-window')?.textContent ?? '';
  ok('exporting asks for Pro, listing what needs it', listed.includes('Exports bigger than 1080p') && listed.includes('Transitions') && listed.includes('Clip 2'), listed.slice(0, 200));
  await sleep(600);
  await ace.capture('licence-needs-pro');
  click(byText('.pro-window button', 'Not now'));
  await until(() => !$('.pro-window'), 3000);
  ok('“Not now” closes it without exporting', !$('.pro-window') && !queueJobs().length);
  click(byText('.modal-actions button', 'Close'));
  await sleep(300);

  // 2. The month's count: three claims, then refused; only a real claim can be given back.
  const claims: string[] = [];
  for (let i = 0; i < 3; i++) { const c = await ace.licenceClaimHd(); if (c.ok && c.claim) claims.push(c.claim); }
  const fourth = await ace.licenceClaimHd();
  ok('three 1080p exports a month, then refused', claims.length === 3 && !fourth.ok && fourth.state.hdUsed === 3, fourth.state);
  s = await ace.licenceRefundHd('made-up');
  ok('a made-up claim gives nothing back', s.hdUsed === 3, s.hdUsed);
  s = await ace.licenceRefundHd(claims[0]!);
  ok('a claim for an export that didn’t finish is given back once', s.hdUsed === 2 && (await ace.licenceRefundHd(claims[0]!)).hdUsed === 2);
  await ace.licenceSelftestReset();
  await refreshLicence();

  // 3. A free 1080p export through the queue: counted, with the watermark.
  const one = addClip(emptyTimeline(), clip(), 0);
  const marked = await ace.selftestOut('licence-free.mp4'), plain = await ace.selftestOut('licence-plain.mp4');
  const base: Omit<ExportOptions, 'path'> = { resolution: 1080, fps: 30, codec: 'avc', quality: 'standard', loudness: null };
  const id = enqueue('licence-free.mp4', one, { ...base, path: marked, watermark: watermarkFor(), claimHd: true });
  await until(() => ['done', 'failed', 'cancelled'].includes(queueJobs().find((j) => j.id === id)?.status ?? ''), 120_000);
  const job = queueJobs().find((j) => j.id === id);
  s = await refreshLicence();
  ok('a free 1080p export finishes and uses one of the month’s', job?.status === 'done' && s.hdUsed === 1, { status: job?.status, error: job?.error, hdUsed: s.hdUsed });
  await exportTimeline(one, { ...base, path: plain }, () => {}, new AbortController().signal);
  const corner = await cornerDiff(marked, plain);
  ok('free exports carry the watermark in the bottom-right corner only', corner.corner > 6 && corner.rest < 3, corner);

  // 4. A cancelled export gives its count back; once used up, the queue refuses.
  // (Eight seconds long, cancelled once its pictures are being made: a one-second export can finish before the cancel.)
  let eight: Timeline = emptyTimeline();
  for (let i = 0; i < 8; i++) eight = addClip(eight, clip(), i);
  const id2 = enqueue('licence-cancel.mp4', eight, { ...base, path: await ace.selftestOut('licence-cancel.mp4'), watermark: watermarkFor(), claimHd: true });
  const job2 = () => queueJobs().find((j) => j.id === id2);
  await until(() => /^Rendering/.test(job2()?.progress?.stage ?? '') || !['waiting', 'running'].includes(job2()?.status ?? ''), 60_000);
  cancelJob(id2);
  await until(() => ['done', 'failed', 'cancelled'].includes(job2()?.status ?? ''), 30_000);
  s = await refreshLicence();
  const cancelled = job2()?.status;
  ok('a cancelled export gives its 1080p export back', cancelled === 'cancelled' && s.hdUsed === 1, { status: cancelled, hdUsed: s.hdUsed });
  await ace.licenceClaimHd(); await ace.licenceClaimHd();
  const id3 = enqueue('licence-refused.mp4', one, { ...base, path: await ace.selftestOut('licence-refused.mp4'), watermark: watermarkFor(), claimHd: true });
  await until(() => ['done', 'failed', 'cancelled'].includes(queueJobs().find((j) => j.id === id3)?.status ?? ''), 30_000);
  const j3 = queueJobs().find((j) => j.id === id3);
  ok('once the month’s are used, a 1080p export is refused', j3?.status === 'failed' && /used/.test(j3.error ?? ''), { status: j3?.status, error: j3?.error });

  // 5. Licence keys: a wrong one is refused; a real one (when the fixture exists) unlocks Pro.
  const bad = await ace.licenceActivate('ACE1-not-a-real-key.at-all');
  ok('a wrong key is refused with a plain message', !!bad.error && !bad.state, bad.error);
  // (The fixture list holds only media, so the key is read from its known place.)
  const key = await ace.readAll(`${(await ace.info()).fixtures}/licence/selftest.key`).then((d) => new TextDecoder().decode(d), () => null);
  if (key) {
    const good = await ace.licenceActivate(key);
    ok('a real key unlocks Pro', good.state?.plan === 'pro' && !!good.state.name, good.state ?? good.error);
    s = await refreshLicence();
    ok('Pro exports have no watermark', hasPro(s) && watermarkFor(s) === undefined);
    s = await ace.licenceRemove();
    ok('removing the key goes back to free', s.plan === 'free', s.plan);
  } else out.realKey = 'skipped (no fixtures/licence/selftest.key)';

  // 6. The trial: once per computer.
  const t = await ace.licenceStartTrial();
  ok('the trial unlocks Pro for 7 days', t.state?.plan === 'trial' && Math.abs((t.state.trialEndsAt ?? 0) - Date.now() - 7 * 24 * 3600e3) < 60_000, t.state);
  const again = await ace.licenceStartTrial();
  ok('the trial can’t be started twice', !!again.error, again.error);
  await refreshLicence();
  api.run?.('export');
  await sleep(800);
  ok('with the trial, the export window shows no free-plan limits', !$('.free-plan'));
  click(byText('.modal-actions button', 'Close'));

  await ace.licenceSelftestReset();
  await refreshLicence();
  return { fails, ...out };
}

/** How much the bottom-right corner (and the rest of the picture) differs between two exports, half a second in. */
async function cornerDiff(a: string, b: string) {
  const read = async (p: string) => {
    const x = await getMedia(p), f = await framesAt(x, 0.5 * S);
    const fr = f.frames[0]!, cv = new OffscreenCanvas(fr.displayWidth, fr.displayHeight), c = cv.getContext('2d', { willReadFrequently: true })!;
    c.drawImage(fr, 0, 0);
    f.close();
    return c.getImageData(0, 0, cv.width, cv.height);
  };
  const A = await read(a), B = await read(b);
  const W = A.width, H = A.height;
  const mean = (x0: number, y0: number, x1: number, y1: number) => {
    let s = 0, n = 0;
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const i = (y * W + x) * 4; s += Math.abs(A.data[i]! - B.data[i]!) + Math.abs(A.data[i + 1]! - B.data[i + 1]!) + Math.abs(A.data[i + 2]! - B.data[i + 2]!); n += 3; }
    return +(s / n).toFixed(2);
  };
  // The mark's box: the right third of the bottom tenth.
  return { corner: mean(Math.round(W * 0.68), Math.round(H * 0.9), W - Math.round(H * 0.03), H - Math.round(H * 0.03)), rest: mean(0, 0, W, Math.round(H * 0.8)) };
}
