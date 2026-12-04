import { describe, expect, it } from 'vitest';
import { airtimeStats, findJumps, findJumpsAdaptive, gpsSaysStill, jumpDistance } from './airtime';

const RATE = 50; // Hz, like the averaged GoPro accelerometer
let seed = 3;
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.16;

/** A ride: 1 G riding with noise, with stretches of given G. */
function ride(seconds: number, parts: { at: number; len: number; g: number }[]) {
  const n = seconds * RATE, t = new Float64Array(n), g = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = i / RATE;
    t[i] = s * 1e6;
    g[i] = 1 + 0.25 * Math.sin(s * 3) + noise();
    for (const p of parts) if (s >= p.at && s < p.at + p.len) g[i] = p.g + Math.abs(noise()) * 0.5;
  }
  return { t, g };
}

describe('airtime', () => {
  it('finds jumps where they are, to about a sample', () => {
    const { t, g } = ride(30, [
      { at: 5, len: 0.3, g: 0.05 }, { at: 5.3, len: 0.15, g: 3.2 }, // short jump, landing
      { at: 12, len: 1.0, g: 0.1 }, { at: 13, len: 0.2, g: 4.1 }, // big jump, hard landing
      { at: 20, len: 0.12, g: 0.1 }, // a dip, too short
    ]);
    const j = findJumps(t, g);
    expect(j).toHaveLength(2);
    expect(Math.abs(j[0]!.startUs - 5e6)).toBeLessThan(25_000);
    expect(Math.abs(j[0]!.airMs - 300)).toBeLessThan(45);
    expect(Math.abs(j[1]!.airMs - 1000)).toBeLessThan(45);
    expect(j[1]!.landingG).toBeGreaterThan(3.9);
    const st = airtimeStats(j);
    expect(st.count).toBe(2);
    expect(st.longestMs).toBe(j[1]!.airMs);
    expect(st.hardestG).toBe(j[1]!.landingG);
  });
  it('a bump in the air doesn’t split a jump', () => {
    const { t, g } = ride(10, [{ at: 3, len: 0.4, g: 0.1 }, { at: 3.4, len: 0.04, g: 0.9 }, { at: 3.44, len: 0.5, g: 0.1 }, { at: 3.94, len: 0.1, g: 3 }]);
    const j = findJumps(t, g);
    expect(j).toHaveLength(1);
    expect(Math.abs(j[0]!.airMs - 940)).toBeLessThan(45);
  });
  it('the threshold and shortest jump can be changed', () => {
    const { t, g } = ride(10, [{ at: 2, len: 0.5, g: 0.5 }, { at: 2.5, len: 0.1, g: 2 }, { at: 6, len: 0.15, g: 0.1 }, { at: 6.15, len: 0.1, g: 2 }]);
    expect(findJumps(t, g)).toHaveLength(0);
    expect(findJumps(t, g, { below: 0.7 })).toHaveLength(1);
    expect(findJumps(t, g, { minMs: 100 })).toHaveLength(1);
  });
  it('nothing on flat ground, nothing from too little data', () => {
    const { t, g } = ride(20, []);
    expect(findJumps(t, g)).toHaveLength(0);
    expect(findJumps([0, 1], [0, 0])).toHaveLength(0);
  });
  it('a shallower dip ending in a hard landing counts; pumping doesn’t', () => {
    // Dips to ~0.5 G (never under 0.4): one lands at 3.5 G, one at 1.6 G, one is too short.
    const { t, g } = ride(20, [
      { at: 4, len: 0.35, g: 0.45 }, { at: 4.35, len: 0.1, g: 3.5 },
      { at: 9, len: 0.35, g: 0.45 }, { at: 9.35, len: 0.1, g: 1.6 },
      { at: 14, len: 0.12, g: 0.45 }, { at: 14.12, len: 0.1, g: 3.5 },
    ]);
    const j = findJumps(t, g);
    expect(j).toHaveLength(1);
    expect(Math.abs(j[0]!.startUs - 4e6)).toBeLessThan(25_000);
    expect(Math.abs(j[0]!.airMs - 350)).toBeLessThan(45);
    expect(findJumps(t, g, { shape: false })).toHaveLength(0);
  });
  it('a mid-air lift joins into one jump, unless asked not to', () => {
    const { t, g } = ride(10, [{ at: 3, len: 0.3, g: 0.15 }, { at: 3.3, len: 0.2, g: 0.65 }, { at: 3.5, len: 0.3, g: 0.15 }, { at: 3.8, len: 0.1, g: 4 }]);
    const j = findJumps(t, g);
    expect(j).toHaveLength(1);
    expect(Math.abs(j[0]!.airMs - 800)).toBeLessThan(45);
    // The reading never gets back above 1 G in between, so it stays one jump even when parts
    // aren't joined by time: the joining setting is for knocks above 1 G.
    const apart = findJumps(t, g, { joinMs: 80 });
    expect(apart).toHaveLength(1);
    expect(Math.abs(apart[0]!.airMs - 800)).toBeLessThan(45);
  });
  it('a short knock mid-air (a wheel clipping the next roller) doesn’t split a jump', () => {
    // As at 6:49 in GS010004: 0.3 s up, a 0.1 s knock of ~3.5 G, 0.26 s falling, 0.5 s up, landing.
    const parts = [{ at: 3, len: 0.3, g: 0.2 }, { at: 3.3, len: 0.1, g: 3.5 }, { at: 3.4, len: 0.26, g: 0.8 }, { at: 3.66, len: 0.5, g: 0.2 }, { at: 4.16, len: 0.15, g: 5 }];
    const { t, g } = ride(10, parts);
    const j = findJumps(t, g);
    expect(j).toHaveLength(1);
    expect(Math.abs(j[0]!.airMs - 1160)).toBeLessThan(60);
    // A real touchdown in between (on the ground for 0.3 s) is two jumps.
    const twice = ride(10, [{ at: 3, len: 0.3, g: 0.2 }, { at: 3.3, len: 0.3, g: 2.5 }, { at: 3.6, len: 0.5, g: 0.2 }, { at: 4.1, len: 0.15, g: 5 }]);
    expect(findJumps(twice.t, twice.g)).toHaveLength(2);
    // Two short pumping dips around a knock aren't joined into a jump.
    const pump = ride(10, [{ at: 3, len: 0.15, g: 0.2 }, { at: 3.15, len: 0.1, g: 3 }, { at: 3.25, len: 0.1, g: 0.8 }, { at: 3.35, len: 0.15, g: 0.2 }, { at: 3.5, len: 0.1, g: 3 }]);
    expect(findJumps(pump.t, pump.g, { shape: false })).toHaveLength(0);
  });
  it('a jump ends when the wheels touch, not when the rider reaches for the landing', () => {
    // 0.6 s falling, then 0.2 s at ~0.7 G pushing the bike down to meet the ground, landing at 3.8 s.
    const { t, g } = ride(10, [{ at: 3, len: 0.6, g: 0.1 }, { at: 3.6, len: 0.2, g: 0.65 }, { at: 3.8, len: 0.15, g: 4 }]);
    const j = findJumps(t, g);
    expect(j).toHaveLength(1);
    expect(Math.abs(j[0]!.endUs - 3.8e6)).toBeLessThan(40_000);
    expect(Math.abs(j[0]!.airMs - 800)).toBeLessThan(45);
    // A hard landing straight from falling still ends where it did.
    const hard = ride(10, [{ at: 3, len: 0.6, g: 0.1 }, { at: 3.6, len: 0.15, g: 4 }]);
    expect(Math.abs(findJumps(hard.t, hard.g)[0]!.endUs - 3.6e6)).toBeLessThan(30_000);
    // As at 1:11.9 in GS010004: 0.3 s falling, then a long reach for the landing, 0.4 s at
    // 0.45–0.8 G, landing at 3.7 s. Ends only once the reading is above 1 G.
    const reach = ride(10, [{ at: 3, len: 0.3, g: 0.15 }, { at: 3.3, len: 0.2, g: 0.45 }, { at: 3.5, len: 0.2, g: 0.7 }, { at: 3.7, len: 0.15, g: 4.2 }]);
    const rj = findJumps(reach.t, reach.g);
    expect(rj).toHaveLength(1);
    expect(Math.abs(rj[0]!.endUs - 3.7e6)).toBeLessThan(40_000);
    expect(Math.abs(rj[0]!.airMs - 700)).toBeLessThan(45);
    // Rolling down a steep landing (under 1 G for a long while) doesn't stretch the jump.
    const roll = ride(10, [{ at: 3, len: 0.6, g: 0.1 }, { at: 3.6, len: 0.1, g: 1.6 }, { at: 3.7, len: 1.5, g: 0.75 }]);
    const r = findJumps(roll.t, roll.g);
    expect(r).toHaveLength(1);
    expect(r[0]!.endUs).toBeLessThan(3.65e6);
  });
  it('the bike bouncing back after a hard landing isn’t another jump', () => {
    // As at 0:23.8 in GS010118: a 6 G landing, then 0.3 s dipping to 0.25 G and 0.3 s drifting back
    // up to 1 G with no hit after it.
    const { t, g } = ride(10, [{ at: 3, len: 0.7, g: 0.15 }, { at: 3.7, len: 0.2, g: 6 }, { at: 3.9, len: 0.3, g: 0.25 }, { at: 4.2, len: 0.3, g: 0.7 }, { at: 4.5, len: 0.5, g: 1.15 }]);
    const j = findJumps(t, g);
    expect(j).toHaveLength(1);
    expect(Math.abs(j[0]!.endUs - 3.7e6)).toBeLessThan(40_000);
  });
  it('no landing, no jump', () => {
    const { t, g } = ride(10, [{ at: 3, len: 0.5, g: 0.1 }, { at: 3.5, len: 2, g: 1 }]);
    expect(findJumps(t, g)).toHaveLength(0);
  });
  it('distance is ground speed × time in the air', () => {
    const j = { startUs: 5e6, endUs: 5.8e6, airMs: 800, landingG: 4 };
    const d = jumpDistance(j, () => 6.25);
    expect(d.speedMs).toBe(6.25);
    expect(d.distanceM).toBe(5);
    // Speed read across the jump: a slowing rider gets the average.
    const slowing = jumpDistance(j, (t) => 8 - (t - 4.85e6) / 1e6 * 2.5);
    expect(slowing.distanceM!).toBeGreaterThan(5.2);
    expect(slowing.distanceM!).toBeLessThan(5.6);
    // No GPS, no distance.
    expect(jumpDistance(j, () => NaN).distanceM).toBeUndefined();
    expect(airtimeStats([d, { ...j, startUs: 9e6 }]).farthestM).toBe(5);
    expect(airtimeStats([j]).farthestM).toBeUndefined();
  });
});

describe('airtime on changing ground', () => {
  // 50 Hz. 0–20 s smooth riding, 20–40 s very rough (jitter like GS010144 at 2:08), 40–50 s still.
  function changing() {
    let r = 11;
    const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647 - 0.5;
    const n = 50 * RATE, t = new Float64Array(n), g = new Float64Array(n);
    const smoothJumps = [5, 12], roughJumps = [24, 29, 34];
    for (let i = 0; i < n; i++) {
      const s = i / RATE;
      t[i] = s * 1e6;
      if (s < 20) {
        g[i] = 1 + 0.1 * Math.sin(s * 3) + rnd() * 0.1;
        for (const at of smoothJumps) { if (s >= at && s < at + 0.5) g[i] = 0.1 + Math.abs(rnd()) * 0.1; if (s >= at + 0.5 && s < at + 0.65) g[i] = 3.5; }
      } else if (s < 40) {
        g[i] = 1.1 + rnd() * 1;
        // In the air the reading is noisy, with short knocks above 1 G (as in GS010144 at 2:15) that
        // cut it into pieces too short to be jumps for the usual settings.
        for (const at of roughJumps) {
          if (s >= at && s < at + 0.32) g[i] = i % 10 === 4 || i % 10 === 5 ? 1.5 : 0.3 + rnd() * 0.3;
          if (s >= at + 0.32 && s < at + 0.47) g[i] = 3;
        }
      } else g[i] = 1 + rnd() * 0.04;
    }
    return { t, g, smoothJumps, roughJumps };
  }
  const riding = (until: number) => {
    const gt = Array.from({ length: 500 }, (_, i) => i * 1e5);
    return { t: gt, speed: gt.map((x) => (x < until * 1e6 ? 9 : 0)) };
  };

  it('finds the jumps on smooth and on very rough ground', () => {
    const { t, g, smoothJumps, roughJumps } = changing();
    // The usual settings see only the smooth ones.
    expect(findJumps(t, g).map((j) => Math.round(j.startUs / 1e6))).toEqual(smoothJumps);
    const j = findJumpsAdaptive(t, g, riding(40));
    expect(j.map((x) => Math.round(x.startUs / 1e6))).toEqual([...smoothJumps, ...roughJumps]);
    for (const x of j.slice(2)) expect(Math.abs(x.airMs - 320)).toBeLessThan(90);
    // Without GPS the clip is judged by how it feels: the same jumps.
    expect(findJumpsAdaptive(t, g).length).toBe(5);
  });
  it('no jumps while standing still, however the camera is shaken', () => {
    const { t, g } = changing();
    // GPS says the rider stood still from 20 s: the rough stretch is handling, not riding.
    expect(findJumpsAdaptive(t, g, riding(20)).map((x) => Math.round(x.startUs / 1e6))).toEqual([5, 12]);
    // Standing still with no GPS reads smooth: nothing is added there either.
    const still = Array.from({ length: 10 * RATE }, (_, i) => 1 + Math.sin(i) * 0.02);
    expect(findJumpsAdaptive(Array.from(still, (_, i) => (i / RATE) * 1e6), still)).toHaveLength(0);
  });
  it('a camera picked up while standing still isn’t a jump (GX010149 at 15:19)', () => {
    // 30 s on a tripod reading a steady 1 G, then lifted: a dip and a 3.2 G knock in the last second.
    const n = 30 * RATE, t = Array.from({ length: n }, (_, i) => (i / RATE) * 1e6);
    const g = t.map((us) => { const s = us / 1e6; return s >= 28.6 && s < 29 ? 0.1 : s >= 29 && s < 29.1 ? 3.2 : 1 + Math.sin(s * 40) * 0.005; });
    expect(findJumps(t, g)).toHaveLength(1);
    const gt = Array.from({ length: 300 }, (_, i) => i * 1e5 + 50_000); // 10 Hz, ends 0.05 s before the clip
    const at = (v: number) => ({ t: gt, speed: gt.map(() => v) });
    expect(findJumpsAdaptive(t, g, at(0.3))).toHaveLength(0);
    // Riding, the same reading is a jump.
    expect(findJumpsAdaptive(t, g, at(8))).toHaveLength(1);
    // Without GPS, or with the lock lost around it, nothing is known: it stays.
    expect(findJumpsAdaptive(t, g)).toHaveLength(1);
    const lost = gt.filter((x) => x < 25e6);
    expect(findJumpsAdaptive(t, g, { t: lost, speed: lost.map(() => 0.3) })).toHaveLength(1);
  });
  it('GPS says still only where it covers the whole time slowly', () => {
    const gt = [0, 1e6, 2e6, 3e6, 6e6, 7e6], slow = gt.map(() => 0.5);
    expect(gpsSaysStill(gt, slow, 0.5e6, 2.5e6)).toBe(true);
    expect(gpsSaysStill(gt, slow, 2.5e6, 6.5e6)).toBe(false); // 3 s without a reading
    expect(gpsSaysStill(gt, slow, 7.5e6, 8.5e6)).toBe(true); // just past the last reading
    expect(gpsSaysStill(gt, slow, 9.5e6, 10e6)).toBe(false); // long after it
    expect(gpsSaysStill(gt, [0.5, 0.5, 3, 0.5, 0.5, 0.5], 0.5e6, 1.5e6)).toBe(false); // riding nearby
  });
  it('unweighting over a crest on rough ground isn’t a jump', () => {
    let r = 5;
    const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647 - 0.5;
    const n = 20 * RATE, t = new Float64Array(n), g = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const s = i / RATE;
      t[i] = s * 1e6;
      g[i] = 1 + rnd();
      // Light for a third of a second (about 0.7 G, as at 1:58 in GS010144), then a hard hit.
      if (s >= 8 && s < 8.35) g[i] = 0.7 + rnd() * 0.3;
      if (s >= 8.35 && s < 8.5) g[i] = 3;
    }
    expect(findJumpsAdaptive(t, g)).toHaveLength(0);
  });
  it('jostling across a rough car park doesn’t hide extra jumps the way real rough ground does', () => {
    // A baseline pushed well above gravity (1.3, not ~1): constant jostling, not hopping, as when
    // picking a way across a choppy, refrozen car park between parked cars (GS010144 at 2:08-2:16).
    // The dip alone is too shallow for the usual settings (it never reaches 0.4): on real rough
    // ground the ground-roughness pass would rescue it, but ground this jostled isn't trusted to
    // hide real jumps, so it's left alone.
    let r = 7;
    const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647 - 0.5;
    const n = 20 * RATE, t = new Float64Array(n), g = new Float64Array(n);
    const bumps = [5, 9, 13];
    for (let i = 0; i < n; i++) {
      const s = i / RATE;
      t[i] = s * 1e6;
      g[i] = 1.3 + rnd();
      for (const at of bumps) {
        if (s >= at && s < at + 0.3) g[i] = 0.5 + Math.abs(rnd()) * 0.1;
        if (s >= at + 0.3 && s < at + 0.42) g[i] = 2.3;
      }
    }
    expect(findJumps(t, g)).toHaveLength(0);
    expect(findJumpsAdaptive(t, g)).toHaveLength(0);
  });
  it('a landing far harder than anything nearby is a jump, even where the ground is too mild to call rough', () => {
    // The accelerometer reading at GS010144 2:00–2:02 (ms, G), the jump the ground-roughness pass
    // doesn't reach (noise 0.13, under ROUGH_NOISE) because the broken, scattered low samples
    // beforehand never read as one clean dip — yet it lands over 7 G.
    const raw: [number, number][] = [
      [5, 1.707], [25, 1.891], [45, 1.8], [65, 1.816], [85, 2.07], [105, 2.297], [125, 2.481], [144, 1.978], [164, 1.719], [184, 1.545],
      [204, 2.397], [224, 2.127], [244, 2.025], [264, 2.967], [284, 2.377], [304, 2.523], [324, 3.446], [344, 2.992], [364, 1.874], [384, 1.584],
      [404, 1.64], [424, 1.059], [444, 0.539], [464, 0.786], [484, 1.317], [504, 2.983], [524, 2.773], [544, 0.803], [564, 0.855], [584, 1.19],
      [604, 0.897], [624, 0.501], [664, 0.655], [684, 0.593], [704, 0.627], [724, 0.62], [744, 0.86], [764, 0.59], [783, 0.183], [803, 1.095],
      [823, 0.946], [843, 1.729], [863, 1.545], [883, 0.78], [903, 0.86], [923, 1.502], [943, 1.538], [963, 1.135], [983, 1.051], [1003, 1.349],
      [1023, 1.57], [1043, 1.686], [1063, 1.785], [1083, 1.167], [1103, 0.758], [1123, 0.662], [1143, 1.269], [1163, 0.63], [1183, 2.223], [1203, 1.403],
      [1223, 1.228], [1243, 1.505], [1263, 2.078], [1283, 2.043], [1303, 0.676], [1323, 0.607], [1343, 0.803], [1363, 1.29], [1383, 0.854], [1402, 0.351],
      [1422, 0.542], [1442, 1.552], [1462, 1.1], [1482, 0.983], [1502, 3.493], [1522, 7.198], [1542, 1.126], [1562, 8.042], [1582, 6.735], [1602, 7.696],
      [1622, 8.003], [1642, 6.94], [1662, 5.968], [1682, 4.299], [1702, 2.778], [1722, 2.034], [1742, 2.712], [1762, 2.863], [1782, 3.253], [1802, 3.916],
      [1822, 3.456], [1842, 1.066], [1862, 1.088], [1882, 1.275], [1902, 1.347], [1922, 0.694], [1942, 0.886], [1962, 1.911], [1982, 2.768],
    ];
    const t = raw.map(([ms]) => ms * 1000), g = raw.map(([, v]) => v);
    expect(findJumps(t, g)).toHaveLength(0);
    const j = findJumpsAdaptive(t, g);
    expect(j).toHaveLength(1);
    expect(j[0]!.landingG).toBeGreaterThan(5);
  });
});

describe('airtime off a kicker', () => {
  // 50 Hz: riding, a ramp pushing ~2.2 G up to the lip at 5 s, then `air` until a 7 G landing.
  function kicker(air: (s: number) => number, landAt: number) {
    let r = 7;
    const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647 - 0.5;
    const n = 10 * RATE, t = new Float64Array(n), g = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const s = i / RATE;
      t[i] = s * 1e6;
      g[i] = 1 + rnd() * 0.1;
      if (s >= 4.4 && s < 5) g[i] = 2.2 + rnd() * 0.4;
      if (s >= 5 && s < landAt) g[i] = air(s);
      if (s >= landAt && s < landAt + 0.15) g[i] = 7;
    }
    return { t, g };
  }

  it('times the jump from the lip, even when the reading in the air bounces around 1 G', () => {
    // As GS010144 at 2:00.3: off the lip the reading drops, then bounces (the body turning in
    // the air), never settling near 0 G or holding at 1 G.
    const { t, g } = kicker((s) => (s < 5.1 ? 0.4 : 1.3 + 0.5 * Math.sin((2 * Math.PI * (s - 5.1)) / 0.12)), 6.05);
    expect(findJumps(t, g)).toHaveLength(0);
    const j = findJumpsAdaptive(t, g);
    expect(j).toHaveLength(1);
    expect(Math.abs(j[0]!.startUs - 5e6)).toBeLessThan(30_000);
    expect(Math.abs(j[0]!.endUs - 6.05e6)).toBeLessThan(30_000);
    expect(Math.abs(j[0]!.airMs - 1050)).toBeLessThan(60);
    expect(j[0]!.landingG).toBe(7);
  });
  it('riding on after the ramp: only the hop before the landing is in the air', () => {
    // As GS010083 at 0:10.8: off the ramp, 0.5 s riding along at 1 G, then a short hop.
    const { t, g } = kicker((s) => (s < 5.06 ? 0.4 : s < 5.7 ? 1 + 0.03 * Math.sin(s * 40) : s < 5.75 ? 1 : 0.7), 6.05);
    const j = findJumpsAdaptive(t, g);
    expect(j).toHaveLength(1);
    expect(j[0]!.startUs).toBeGreaterThan(5.7e6);
    expect(j[0]!.airMs).toBeLessThan(400);
  });
});
