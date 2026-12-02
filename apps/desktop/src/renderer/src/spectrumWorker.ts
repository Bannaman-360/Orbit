// Works out sound spectrum columns away from the window, so playback never waits on it.
import { columnsOf } from './spectrum';

interface Job { id: number; left: Float32Array; right: Float32Array | null; rate: number; startS: number; first: number; s0: number; s1: number }

self.onmessage = (e: MessageEvent<Job>) => {
  const j = e.data;
  const data = columnsOf(j.left, j.right, j.rate, j.startS, j.first, j.s0, j.s1);
  (self as unknown as Worker).postMessage({ id: j.id, data }, [data.buffer]);
};
