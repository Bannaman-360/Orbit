// Time left for long AI jobs (smart reframe), shown in the AI progress panel.
// Kept free of the app's other parts so it can be checked on its own.

/** Time left for jobs in progress, from how fast each has moved since it was first seen, and
 *  how long since each last moved (a job stuck at the same point shows it). */
export class TimeLeft {
  private seen = new Map<string, { t0: number; f0: number; last: number; lastF: number }>();
  /** Per job: seconds left (null while it's too early to tell) and seconds since it last moved.
   *  Forgets jobs not in `live`. */
  update(live: { key: string; fraction: number }[], now: number): Map<string, { left: number | null; still: number }> {
    const out = new Map<string, { left: number | null; still: number }>();
    const keys = new Set(live.map((j) => j.key));
    for (const k of [...this.seen.keys()]) if (!keys.has(k)) this.seen.delete(k);
    for (const j of live) {
      let s = this.seen.get(j.key);
      if (!s || j.fraction < s.f0) { s = { t0: now, f0: j.fraction, last: now, lastF: j.fraction }; this.seen.set(j.key, s); }
      if (j.fraction !== s.lastF) { s.last = now; s.lastF = j.fraction; }
      const moved = j.fraction - s.f0, took = (now - s.t0) / 1000;
      out.set(j.key, { left: moved >= 0.02 && took >= 3 ? (took / moved) * (1 - j.fraction) : null, still: (now - s.last) / 1000 });
    }
    return out;
  }
}

/** "about 3 min left", "about 40 s left". */
export function fmtLeft(s: number): string {
  if (s < 60) return `about ${Math.max(5, Math.round(s / 5) * 5)} s left`;
  if (s < 3600) return `about ${Math.round(s / 60)} min left`;
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return `about ${h} h${m ? ` ${m} min` : ''} left`;
}
