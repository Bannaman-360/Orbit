// Wind cleanup away from the screen: a 20-second block takes about a third of a second, too
// long for the window's thread while it plays. See `windFromCleaned` in the project package.

import { windFromCleaned } from '@ace/project/src/sound';

export interface WindIn { id: number; channels: Float32Array[]; cleaned: Float32Array; sampleRate: number; amount: number }
export interface WindOut { id: number; channels?: Float32Array[]; error?: string }

self.onmessage = (e: MessageEvent<WindIn>) => {
  const m = e.data;
  try {
    const channels = windFromCleaned(m.channels, m.cleaned, m.sampleRate, m.amount);
    (self as unknown as Worker).postMessage({ id: m.id, channels } satisfies WindOut, channels.map((c) => c.buffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: m.id, error: String(err) } satisfies WindOut);
  }
};
