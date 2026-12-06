import { pickDownloads, versionLine } from './downloads.js';

const repo = document.documentElement.dataset.repo;

// Mark the download card for the visitor's computer.
const ua = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent || '';
const os = /mac/i.test(ua) ? 'mac' : /win/i.test(ua) ? 'win' : '';
if (os) document.querySelector(`.dl-card[data-os="${os}"]`)?.classList.add('is-yours');

// Refresh the download links, in case a release came out after the site was built.
if (repo) {
  fetch(`https://api.github.com/repos/${repo}/releases?per_page=10`, { headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((releases) => {
      const picked = pickDownloads(releases);
      for (const a of document.querySelectorAll('[data-dl]')) {
        const p = picked[a.dataset.dl];
        if (p) a.href = p.url;
      }
      const line = versionLine(picked);
      const el = document.querySelector('[data-dl-version]');
      if (line && el) el.textContent = line;
    })
    .catch(() => { /* keep the links baked in at build time */ });
}

// The headline swaps the ride for another, and the readout under it follows, the way the
// app's gauges would. Visitors who prefer less motion keep the first one.
const RIDES = [
  { word: 'your ride', label: 'Speed', value: '58 km/h' },
  { word: 'your jump', label: 'Airtime', value: '1.07 s' },
  { word: 'your drop', label: 'Altitude', value: '2,310 m' },
  { word: 'your lap', label: 'G-force', value: '2.5 G' },
];
const word = document.querySelector('[data-rot]');
const sigLabel = document.querySelector('[data-sig-label]');
const sigValue = document.querySelector('[data-sig-value]');
if (word && sigLabel && sigValue && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  let i = 0;
  setInterval(() => {
    if (document.hidden) return;
    i = (i + 1) % RIDES.length;
    const next = RIDES[i];
    word.classList.add('is-swapping');
    setTimeout(() => {
      word.textContent = next.word;
      sigLabel.textContent = next.label;
      sigValue.textContent = next.value;
      word.classList.remove('is-swapping');
    }, 260);
  }, 3600);
}

// Scroll effects are CSS only (styles.css, 'Motion'): they follow the scroll position
// on the browser's own timeline, so no script runs while the page scrolls.
