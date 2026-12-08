// Builds the website into site/dist. No packages needed: `node site/build.mjs`.
// Fills {{keys}} in src/index.html from site.config.json (the app's name, prices, links),
// and bakes in the newest download links from GitHub Releases (the page refreshes them on load).
// `--preview` also writes a separate editable preview.
import { readFile, writeFile, mkdir, cp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickDownloads, versionLine } from './src/downloads.js';

const root = dirname(fileURLToPath(import.meta.url));
const src = join(root, 'src');
const out = join(root, 'dist');
const cfg = JSON.parse(await readFile(join(root, 'site.config.json'), 'utf8'));

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function releases() {
  // SITE_RELEASES_JSON: a saved copy of the release list, for builds without GitHub access.
  if (process.env.SITE_RELEASES_JSON) return JSON.parse(await readFile(process.env.SITE_RELEASES_JSON, 'utf8'));
  try {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'site-build' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const r = await fetch(`https://api.github.com/repos/${cfg.repo}/releases?per_page=10`, { headers, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    return await r.json();
  } catch (e) {
    console.warn(`Couldn't read releases (${e.message}); download buttons will open the releases page.`);
    return [];
  }
}

const picked = pickDownloads(await releases());
const releasesPage = `https://github.com/${cfg.repo}/releases`;
const vars = {
  ...Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, esc(v)])),
  dlMacArm: esc(picked.macArm?.url ?? releasesPage),
  dlMacIntel: esc(picked.macIntel?.url ?? releasesPage),
  dlWin: esc(picked.win?.url ?? releasesPage),
  dlWinPortable: esc(picked.winPortable?.url ?? releasesPage),
  dlVersion: esc(versionLine(picked)),
  buyButton: cfg.buyUrl
    ? `<a class="btn btn-primary btn-block" href="${esc(cfg.buyUrl)}">Buy Pro</a>`
    : `<a class="btn btn-primary btn-block" href="#download" aria-describedby="buy-note">Try Pro free in the app</a><p class="fine" id="buy-note">No payment yet; the beta is free.</p>`,
};

const fill = (text) => text.replace(/\{\{(\w+)\}\}/g, (m, k) => {
  if (!(k in vars)) throw new Error(`index.html uses {{${k}}}, which site.config.json doesn't have`);
  return vars[k];
});

const html = fill(await readFile(join(src, 'index.html'), 'utf8'));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await writeFile(join(out, 'index.html'), html);
for (const f of ['styles.css', 'main.js', 'downloads.js', 'img']) await cp(join(src, f), join(out, f), { recursive: true });
await writeFile(join(out, '.nojekyll'), '');

// Every local file the page points at must exist.
const missing = [...html.matchAll(/(?:src|href)="([^"#:]+)"/g)].map((m) => m[1]).filter((p) => !existsSync(join(out, p)));
if (missing.length) throw new Error(`Missing files: ${missing.join(', ')}`);

console.log(`Built ${out} for ${cfg.name}. Downloads: ${Object.keys(picked).join(', ') || 'releases page'}. ${vars.dlVersion}`);

if (process.argv.includes('--preview')) {
  // The editable preview loads its starting content from content.html.
  const pv = join(root, 'dist-preview');
  await rm(pv, { recursive: true, force: true });
  await mkdir(pv, { recursive: true });
  await cp(join(src, 'img'), join(pv, 'img'), { recursive: true });
  const css = await readFile(join(src, 'styles.css'), 'utf8');
  const edCss = await readFile(join(root, 'editor', 'editor.css'), 'utf8');
  const edJs = await readFile(join(root, 'editor', 'editor.js'), 'utf8');
  const siteJs = (await readFile(join(src, 'downloads.js'), 'utf8')).replace(/^export /gm, '') +
    'window.initSite = () => {\n' + (await readFile(join(src, 'main.js'), 'utf8')).replace(/^import .*$/m, '') + '};\n';
  const introStart = /<script id="intro-start">[\s\S]*?<\/script>/.exec(html)[0];
  const title = /<title>.*<\/title>/.exec(html)[0];
  const fonts = /<link rel="stylesheet" href="https:\/\/fonts[^>]+>/.exec(html)[0];
  const body = /<body>([\s\S]*)<\/body>/.exec(html)[1].replace(/<script type="module"[^>]*><\/script>/, '').trim();
  await writeFile(join(pv, 'content.html'), body + '\n');
  await writeFile(join(pv, 'preview.html'),
    `<!doctype html>\n<html lang="en"><head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n${introStart}\n${title}\n<meta name="claude:viewport-fit-sides" content="cover">\n${fonts}\n<style>\n${css}\n${edCss}</style></head><body>\n` +
    `<div id="page" aria-busy="true"></div>\n<script>\n${siteJs}</script>\n<script>\n${edJs}</script>\n</body></html>\n`);
  console.log(`Preview: ${join(pv, 'preview.html')} (content in content.html)`);
}
