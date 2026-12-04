// Runs an import away from the main process, so copying and checking never hold up playback.

import { parentPort, workerData } from 'node:worker_threads';
import { runImport, Stopped, type ImportJob } from './card';
import { yieldMs } from './importYield';

type Msg = 'pause' | 'resume' | 'stop' | 'playing' | 'still';
const { job, slowMs, playing: playingAtStart } = workerData as { job: ImportJob; slowMs: number; playing?: boolean };
let paused = false, stopped = false, playing = !!playingAtStart;
let wake: (() => void)[] = [];
parentPort!.on('message', (m: Msg) => {
  if (m === 'playing' || m === 'still') { playing = m === 'playing'; return; }
  if (m === 'pause') { paused = true; return; }
  if (m === 'stop') stopped = true;
  paused = false;
  const w = wake;
  wake = [];
  w.forEach((f) => f());
});

// When the last piece of work (one read, write or check of up to 4 MB) ended its wait.
let since = performance.now();
void runImport(job, {
  async gate() {
    // (Self-tests slow a copy down to have time to pause it.)
    if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
    while (paused && !stopped) await new Promise<void>((r) => wake.push(r));
    if (stopped) throw new Stopped();
    // While something plays, the copy steps aside between pieces: the disk, the file-reading
    // threads it shares with playback, and the processor go to playback first.
    if (playing) {
      const ms = yieldMs(performance.now() - since);
      if (ms) await new Promise((r) => setTimeout(r, ms));
      if (stopped) throw new Stopped();
    }
    since = performance.now();
  },
}, (e) => parentPort!.postMessage(e)).finally(() => parentPort!.close());
