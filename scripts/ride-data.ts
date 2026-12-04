// What a GoPro file's ride data looks like, without the app: camera, GPS lock, speeds and jumps.
// Prints no coordinates, only distances, so the output can be shared.
//   npx -y tsx scripts/ride-data.ts <file.MP4|.360> [more files]
import { open } from 'node:fs/promises';
import goproTelemetry from '../packages/telemetry/node_modules/gopro-telemetry';
import { openMedia } from '../packages/engine/src/source';
import { extractOrientation } from '../packages/telemetry/src/gpmf-node';
import { TelemetrySeries, type GpsSample } from '../packages/telemetry/src/metrics';

const R = 6371000;
function metres(a: GpsSample, b: GpsSample) {
  const p = Math.PI / 180, dLat = (b.lat - a.lat) * p, dLon = (b.lon - a.lon) * p;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * p) * Math.cos(b.lat * p) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const pct = (v: number[], q: number) => { const s = [...v].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : NaN; };
const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : '-');
const kmh = (ms: number) => f1(ms * 3.6);

async function main() {
for (const path of process.argv.slice(2)) {
  const fh = await open(path, 'r');
  const size = (await fh.stat()).size;
  const read = async (o: number, l: number) => { const b = Buffer.alloc(l); await fh.read(b, 0, l, o); return b; };
  const info = await openMedia({ size, read: async (o, l) => new Uint8Array(await read(o, l)) });
  console.log(`\n== ${path.split('/').pop()}  ${(size / 1e9).toFixed(2)} GB, ${f1(info.durationUs / 1e6)} s, ${info.videoTracks.map((v) => `${v.codec} ${v.width}x${v.height}`).join(' + ')}`);
  if (!info.gpmfTrack) { console.log('no GPMF track'); await fh.close(); continue; }
  const req = {
    samples: info.gpmfTrack.samples.map(({ offset, size, timestamp, duration }) => ({ offset, size, timestamp, duration })),
    durationUs: info.durationUs,
    created: info.created?.toISOString(),
  };
  const d = await extractOrientation(read, req);
  console.log(`streams: ${d.streams?.join(' ')}`);
  const gps = d.gps;
  console.log(`GPS samples: ${gps.length}${gps.length ? `, ${f1(gps[0]!.t / 1e6)}–${f1(gps[gps.length - 1]!.t / 1e6)} s` : ''}`);
  if (gps.length) {
    const fixes = new Map<number, number>();
    for (const s of gps) fixes.set(s.fix, (fixes.get(s.fix) ?? 0) + 1);
    console.log(`fix: ${[...fixes].map(([k, n]) => `${k}→${n}`).join(', ')}; zero positions: ${gps.filter((s) => s.lat === 0 && s.lon === 0).length}`);
    const sp = gps.map((s) => s.speed);
    console.log(`reported 2D speed km/h: max ${kmh(Math.max(...sp))}, p95 ${kmh(pct(sp, 0.95))}, p50 ${kmh(pct(sp, 0.5))}`);
    // Speed from the positions themselves, over 1 s steps.
    const derived: number[] = [];
    let total = 0;
    for (let i = 1, j = 0; i < gps.length; i++) {
      total += metres(gps[i - 1]!, gps[i]!);
      while (gps[i]!.t - gps[j]!.t > 1e6) j++;
      if (j > 0 && gps[i]!.t - gps[j - 1]!.t > 0) derived.push(metres(gps[j - 1]!, gps[i]!) / ((gps[i]!.t - gps[j - 1]!.t) / 1e6));
    }
    console.log(`speed from positions km/h: max ${kmh(Math.max(...derived))}, p95 ${kmh(pct(derived, 0.95))}, p50 ${kmh(pct(derived, 0.5))}; path ${f1(total)} m, start→end ${f1(metres(gps[0]!, gps[gps.length - 1]!))} m`);
    const alt = gps.map((s) => s.alt);
    console.log(`altitude: ${f1(Math.min(...alt))}–${f1(Math.max(...alt))} m (first ${f1(alt[0]!)}, last ${f1(alt[alt.length - 1]!)})`);
    // Per 60 s: fix, reported speed, speed from positions, metres moved, altitude change.
    console.log('  from s | fix | n | reported max km/h | from positions max km/h | moved m | alt Δ m');
    const step = 60e6;
    for (let a = 0; a < info.durationUs; a += step) {
      const w = gps.filter((s) => s.t >= a && s.t < a + step);
      if (!w.length) { console.log(`  ${(a / 1e6).toFixed(0).padStart(6)} | none`); continue; }
      let moved = 0, fast = 0;
      for (let i = 1; i < w.length; i++) moved += metres(w[i - 1]!, w[i]!);
      for (let i = 1, j = 0; i < w.length; i++) { while (w[i]!.t - w[j]!.t > 1e6) j++; if (j > 0) fast = Math.max(fast, metres(w[j - 1]!, w[i]!) / ((w[i]!.t - w[j - 1]!.t) / 1e6)); }
      const fx = [...new Set(w.map((s) => s.fix))].join('/');
      console.log(`  ${(a / 1e6).toFixed(0).padStart(6)} | ${fx} | ${w.length} | ${kmh(Math.max(...w.map((s) => s.speed)))} | ${kmh(fast)} | ${f1(moved)} | ${f1(w[w.length - 1]!.alt - w[0]!.alt)}`);
    }
    // A few raw samples (no coordinates) to see the field layout.
    for (const i of [0, Math.floor(gps.length / 2), gps.length - 1]) { const s = gps[i]!; console.log(`  sample ${i}: t ${f1(s.t / 1e6)} s, alt ${s.alt}, speed ${s.speed}, fix ${s.fix}`); }
  }
  if (process.env.RAW) {
    // The GPS streams as the camera wrote them: every field but the position, and the sticky values.
    const parts: Buffer[] = [];
    for (const s of req.samples) parts.push(await read(s.offset, s.size));
    const raw = (await goproTelemetry({ rawData: Buffer.concat(parts) }, { stream: ['GPS5', 'GPS9'], timeOut: 'cts', tolerant: true })) as unknown as Record<string, { 'device name'?: string; streams?: Record<string, { samples?: { cts: number; value: number[]; sticky?: Record<string, unknown> }[] }> }>;
    for (const dev of Object.values(raw)) for (const [k, st] of Object.entries(dev.streams ?? {})) {
      const ss = st.samples ?? [];
      const sticky = new Map<string, number>();
      for (const x of ss) if (x.sticky) sticky.set(JSON.stringify(x.sticky), (sticky.get(JSON.stringify(x.sticky)) ?? 0) + 1);
      console.log(`raw ${dev['device name']} ${k}: ${ss.length} samples, ${ss[0]?.value.length} fields; sticky: ${[...sticky].slice(0, 8).map(([v, n]) => `${v}×${n}`).join(' ')}`);
      for (let f = 2; f < (ss[0]?.value.length ?? 0); f++) {
        const v = ss.map((x) => x.value[f]!).filter(Number.isFinite);
        console.log(`  field ${f}: min ${Math.min(...v)}, p50 ${pct(v, 0.5)}, max ${Math.max(...v)}, distinct ${new Set(v).size}`);
      }
    }
    // Jumps in position: steps faster than 30 m/s (108 km/h), with the reported speed there.
    const bad: string[] = [];
    for (let i = 1; i < gps.length; i++) {
      const dt = (gps[i]!.t - gps[i - 1]!.t) / 1e6, m = metres(gps[i - 1]!, gps[i]!);
      if (dt > 0 && m / dt > 30) bad.push(`${f1(gps[i]!.t / 1e6)} s: ${f1(m)} m in ${dt.toFixed(2)} s (reported ${kmh(gps[i]!.speed)} km/h, fix ${gps[i]!.fix})`);
    }
    console.log(`position jumps over 108 km/h: ${bad.length}${bad.length ? `\n  ${bad.slice(0, 15).join('\n  ')}` : ''}`);
  }
  const series = new TelemetrySeries(gps, d.accl);
  console.log(`app: hasGps ${series.hasGps}${series.weakGps ? " (weak, no fix marked)" : ""}, max speed ${kmh(series.maxSpeed)} km/h, distance ${f1(series.totalDistance)} m, max G ${f1(series.maxG)}`);
  const jumps = series.jumps();
  console.log(`jumps: ${jumps.length}`);
  for (const j of jumps.slice(0, 40)) console.log(`  ${f1(j.startUs / 1e6)} s, ${j.airMs} ms, landing ${j.landingG} G${j.speedMs !== undefined ? `, ${kmh(j.speedMs)} km/h, ${j.distanceM} m` : ''}`);
  // The last 20 s of accelerometer, in 1 s steps: min and max G.
  const g = d.accl.map((s) => ({ t: s.t, g: Math.hypot(...s.v) / 9.81 }));
  const end = g.length ? g[g.length - 1]!.t : 0;
  const tail: string[] = [];
  for (let a = end - 20e6; a < end; a += 1e6) { const w = g.filter((s) => s.t >= a && s.t < a + 1e6).map((s) => s.g); if (w.length) tail.push(`${f1(a / 1e6)}:${Math.min(...w).toFixed(2)}–${Math.max(...w).toFixed(2)}`); }
  console.log(`last 20 s G (min–max per second): ${tail.join('  ')}`);
  await fh.close();
}
}
void main();
