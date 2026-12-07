#!/usr/bin/env node
// Writes apps/desktop/resources/THIRD-PARTY-NOTICES.txt: the copyright notices and licences of
// everything the app ships or downloads that asks for them (MIT, Apache-2.0, BSD and MPL all do).
//   - the libraries bundled into the app (and what they use), read from node_modules,
//   - the AI models it downloads on first use (listed by hand below),
//   - the bundled ffmpeg and Electron are covered by their own files (see the end of the notices).
// Run after adding or updating a library or a model: node scripts/third-party-notices.mjs
// (`--check` exits 1 when the file is out of date, for CI.)

import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'apps/desktop');
const OUT = path.join(APP, 'resources/THIRD-PARTY-NOTICES.txt');

/** Libraries the app's code imports at run time (bundled by electron-vite), from apps/desktop and packages/*. */
const ROOTS = [
  ['react', APP], ['react-dom', APP], ['maplibre-gl', APP], ['mediabunny', APP], ['onnxruntime-web', APP],
  ['mp4box', path.join(ROOT, 'packages/engine')], ['gopro-telemetry', path.join(ROOT, 'packages/telemetry')],
];

const MIT = (copyright) => `MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
const APACHE = readFileSync(path.join(ROOT, 'scripts/licences/Apache-2.0.txt'), 'utf8').trim();

/** AI models downloaded on first use (see apps/desktop/src/main/models.ts). */
const MODELS = [
  {
    name: 'Whisper base (speech to text: auto subtitles, search by spoken words)',
    source: 'https://github.com/openai/whisper; ONNX export by onnx-community, https://huggingface.co/onnx-community/whisper-base',
    licence: MIT('Copyright (c) 2022 OpenAI'),
    extra: 'The ONNX export by onnx-community is distributed under the Apache License 2.0 (full text below).',
  },
  {
    name: 'RIFE 4.25 lite (smooth slow motion)',
    source: 'https://github.com/hzwer/Practical-RIFE',
    licence: MIT('Copyright (c) 2021 hzwer'),
  },
  {
    name: 'DeepFilterNet3 (voice cleanup)',
    source: 'https://github.com/Rikorose/DeepFilterNet; ONNX export via torchDF, https://github.com/grazder/DeepFilterNet',
    licence: MIT('Copyright (c) 2021 Hendrik Schröter'),
    extra: 'DeepFilterNet is dual-licensed under the MIT License or the Apache License 2.0, at your option; it is used here under the MIT License.',
  },
];

const ISC = (copyright) => `ISC License

${copyright}

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`;

/** Packages published without a licence file: their licence (as their package.json states) and its holder. */
const NO_FILE = {
  'onnxruntime-web': () => MIT('Copyright (c) Microsoft Corporation'),
  'onnxruntime-common': () => MIT('Copyright (c) Microsoft Corporation'),
  'guid-typescript': () => ISC('Copyright (c) Nicolas Gentile (NicolasDeveloper)'),
  // (Ships no licence file; its package.json says MIT, author Gary Court.)
  'murmurhash-js': () => MIT('Copyright (c) Gary Court'),
};

const LICENCE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i;

/** A package's folder, found from `from` the way Node would. */
function pkgDir(name, from) {
  const req = createRequire(path.join(from, 'package.json'));
  // (Some packages don't export package.json; walk up from their main file instead.)
  try { return path.dirname(realpathSync(req.resolve(`${name}/package.json`))); } catch { /* try the entry */ }
  let d = path.dirname(realpathSync(req.resolve(name)));
  while (!existsSync(path.join(d, 'package.json')) || JSON.parse(readFileSync(path.join(d, 'package.json'), 'utf8')).name !== name) d = path.dirname(d);
  return d;
}

function libraries() {
  const seen = new Map();
  const walk = (name, from) => {
    const dir = pkgDir(name, from);
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const key = `${pkg.name}@${pkg.version}`;
    if (seen.has(key)) return;
    const files = readdirSync(dir).filter((f) => LICENCE_FILE.test(f)).sort();
    const text = files.map((f) => readFileSync(path.join(dir, f), 'utf8').trim()).join('\n\n') || NO_FILE[pkg.name]?.() || '';
    const licence = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'see below';
    seen.set(key, { name: pkg.name, version: pkg.version, licence, home: pkg.homepage ?? (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url) ?? '', text });
    // (Type definitions are only read while building: none of them ships.)
    for (const dep of Object.keys(pkg.dependencies ?? {})) if (!dep.startsWith('@types/') && dep !== 'undici-types') walk(dep, dir);
  };
  for (const [name, from] of ROOTS) walk(name, from);
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const RULE = '='.repeat(78);
function build() {
  const libs = libraries();
  const missing = libs.filter((l) => !l.text);
  if (missing.length) throw new Error(`No licence file in: ${missing.map((l) => l.name).join(', ')}`);
  const parts = [
    'Action Cam Editor: third-party notices',
    '',
    'Action Cam Editor uses the software and AI models listed here. Each is the work of its authors',
    'and is used under the licence shown with it. Made by scripts/third-party-notices.mjs.',
    '',
    RULE, 'AI MODELS (downloaded the first time a tool needs them)', RULE,
  ];
  for (const m of MODELS) parts.push('', `${m.name}`, `Source: ${m.source}`, ...(m.extra ? [m.extra] : []), '', m.licence, '', '-'.repeat(78));
  parts.push('', RULE, 'LIBRARIES', RULE);
  for (const l of libs) parts.push('', `${l.name} ${l.version} (${l.licence})`, ...(l.home ? [l.home.replace(/^git\+/, '')] : []), '', l.text, '', '-'.repeat(78));
  parts.push('', RULE, 'MAP PICTURES', RULE, '',
    'The GPS map gauge can show real map pictures, drawn when a gauge is shown and kept on this',
    'computer, with their credit on the map:',
    '',
    'Trail maps: map data © OpenStreetMap contributors (ODbL), tiles from OpenFreeMap, map style and',
    'schema © OpenMapTiles. The map is drawn by MapLibre GL JS (listed below).',
    '',
    'Satellite pictures: Esri, Maxar, Earthstar Geographics, and the GIS User Community, under the',
    'Esri Master License Agreement; the app asks for no map key.',
    '',
    'The pictures are shown only inside the editor and its exports.',
    '', RULE, 'OTHER PARTS', RULE, '',
    'FFmpeg: an LGPL 2.1 build with no GPL or non-free parts. Its licence and the source it was built',
    'from are in the ffmpeg folder next to this file.',
    '',
    'Electron and Chromium: their licences are in the LICENSE.electron.txt and LICENSES.chromium.html',
    'files that come with the app.',
    '', RULE, 'APACHE LICENSE 2.0 (full text, for the parts above that use it)', RULE, '', APACHE, '');
  return parts.join('\n');
}

const text = build();
if (process.argv.includes('--check')) {
  const now = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.log('THIRD-PARTY-NOTICES.txt is out of date: run node scripts/third-party-notices.mjs'); process.exit(1); }
  console.log('third-party notices up to date');
} else {
  writeFileSync(OUT, text);
  console.log(`wrote ${path.relative(ROOT, OUT)} (${text.split('\n').length} lines)`);
}
