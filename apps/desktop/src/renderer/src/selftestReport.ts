// Self-test: problems from the window reach the log, with folders and names removed, and
// Help → Report a Problem shows them along with the app and computer facts.

import { sharedDevice } from '@ace/media360';
import { ace } from './api';
import type { EditorApi } from './selftest';
import { sleep } from './sleep';

export async function reportCheck(api: EditorApi) {
  const out: Record<string, unknown> = {};
  const fails: string[] = [];
  const ok = (n: string, pass: boolean, info: unknown = undefined) => { out[n] = pass ? `ok${info === undefined ? '' : ` ${JSON.stringify(info)}`}` : { FAILED: info ?? true }; if (!pass) fails.push(n); };
  const tag = `t${Date.now().toString(36)}`;
  // An uncaught error and a failed promise, both mentioning a private folder.
  setTimeout(() => { throw new Error(`thrown-${tag} reading /Users/privateperson/Movies/Secret Trip/GX010001.MP4`); }, 0);
  void Promise.reject(new Error(`rejected-${tag} at C:\\Users\\privateperson\\Videos\\ride.mp4`));
  // A GPU mistake (a buffer that can't exist) — normally invisible.
  const dev = await sharedDevice();
  dev.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.MAP_WRITE });
  // The GPU reports its mistake later, from its own process, and a busy GPU can take seconds:
  // wait for the queue to catch up, then for all three to reach the log (up to 10 s).
  await Promise.race([dev.queue.onSubmittedWorkDone(), sleep(3000)]);
  let text = '';
  const t0 = performance.now();
  do {
    await sleep(300);
    text = await ace.reportText('selftest adapter');
  } while (performance.now() - t0 < 10_000 && !(text.includes(`thrown-${tag}`) && text.includes(`rejected-${tag}`) && /GPU error/.test(text)));
  out.waitedMs = Math.round(performance.now() - t0);
  out.report = text.split('\n').slice(0, 8);
  ok('the uncaught error is in the log', text.includes(`thrown-${tag}`) && text.includes('GX010001.MP4'));
  ok('the failed promise is in the log', text.includes(`rejected-${tag}`) && text.includes('ride.mp4'));
  ok('GPU errors are in the log', /GPU error/.test(text));
  ok('no folder or person names', !/privateperson|Secret Trip|\/Users\/|\\Users\\/.test(text), text.match(/.{0,40}(privateperson|Secret Trip|\/Users\/).{0,20}/)?.[0]);
  ok('version, system and graphics are given', /\d+\.\d+\.\d+/.test(text.split('\n')[0]!) && /System: /.test(text) && /Graphics: .*selftest adapter/.test(text) && /10-bit HEVC: /.test(text), text.split('\n').slice(0, 5));
  // The dialog opens from the Help menu command and shows the same.
  api.run?.('report');
  await sleep(1500);
  const box = document.querySelector<HTMLTextAreaElement>('.report-text');
  ok('Help → Report a Problem shows it', !!box && box.value.includes(`thrown-${tag}`), box?.value.slice(0, 80));
  await ace.capture('report');
  return { fails, ...out };
}
