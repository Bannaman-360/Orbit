// Photo textures for the premium gauge designs (Carbon's weave, the brushed-metal bezels).
// They ship with the app; where each comes from and its licence: assets/gauges/CREDITS.md.
// Loaded once at start; until they are in, the designs draw a plain stand-in, and export
// waits for them (gaugeAssetsReady) so a file never gets the stand-in.

import carbonUrl from './assets/gauges/carbon-weave.jpg';
import brushedUrl from './assets/gauges/brushed-metal.jpg';

export interface GaugeTextures { carbon: ImageBitmap | null; brushed: ImageBitmap | null }
export const TEX: GaugeTextures = { carbon: null, brushed: null };

async function load(url: string): Promise<ImageBitmap> {
  const img = new Image();
  img.src = url;
  await img.decode();
  return createImageBitmap(img);
}

let ready: Promise<void> | null = null;
/** Resolves once the textures are loaded (or failed to load: the stand-ins are used then). */
export function gaugeAssetsReady(): Promise<void> {
  if (typeof Image === 'undefined') return Promise.resolve();
  return (ready ??= Promise.all([
    load(carbonUrl).then((b) => { TEX.carbon = b; }),
    load(brushedUrl).then((b) => { TEX.brushed = b; }),
  ]).then(() => undefined, (e) => { console.warn('Gauge textures did not load', e); }));
}
void gaugeAssetsReady();

/** A key part for caches of drawings that use the textures, so they redraw once those arrive. */
export const texKey = () => `${TEX.carbon ? 1 : 0}${TEX.brushed ? 1 : 0}`;
