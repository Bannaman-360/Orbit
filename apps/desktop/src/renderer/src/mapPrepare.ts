// Gets the map pictures an export (or a frame grab) will need before the first frame is drawn.
// The preview asks for tiles as it draws; an export can't wait mid-frame, so everything a map
// gauge shows is fetched first. Offline, the ones that don't arrive leave the gauge as it was.

import type { Timeline } from '@ace/project';
import { mapView, visibleTiles } from './mapLayout';
import { getMedia, mediaNow } from './media';
import { gaugeSource } from './overlayRender';
import { warmTiles } from './mapTiles';
import { warmTrailImage } from './mapTrails';

/** Fetches what every map gauge in the timeline shows; returns how many tiles became ready. */
export async function prepareMapTiles(tl: Timeline, H: number, signal?: AbortSignal): Promise<number> {
  let loaded = 0;
  for (const o of tl.overlays) {
    if (o.kind !== 'map') continue;
    const basemap = o.basemap ?? 'satellite';
    if (basemap === 'none' || o.size <= 0) continue;
    // The ride data under a gauge can change at a cut; each clip under it has its own route.
    // Sampling is enough to catch every clip the gauge goes over, without knowing where the cuts are.
    const span = o.endUs - o.startUs;
    const step = Math.max(1e6, span / 120);
    const times: number[] = [];
    for (let T = o.startUs; T < o.endUs; T += step) times.push(T);
    times.push(Math.max(o.startUs, o.endUs - 1));
    const seen = new Set<string>();
    for (const T of times) {
      signal?.throwIfAborted();
      const at = gaugeSource(tl, T, o);
      if (!at || seen.has(at.clip.id)) continue;
      seen.add(at.clip.id);
      // (An export may start before the clip has been opened for the preview.)
      const m = mediaNow(at.clip.mediaPath) ?? await getMedia(at.clip.mediaPath).catch(() => null);
      if (!m?.telemetry.hasGps) continue;
      if (basemap === 'trails') {
        if (await warmTrailImage(m.telemetry.geo, o.size * H)) loaded++;
        continue;
      }
      const view = mapView(m.telemetry.geo, o.size * H, o.style === 'round' ? 0.18 : 0.08);
      if (!view) continue;
      loaded += await warmTiles('satellite', visibleTiles(view));
    }
  }
  return loaded;
}
