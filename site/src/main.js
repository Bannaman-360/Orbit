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

// Count the hero readout up once, unless the visitor prefers less motion.
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const els = [...document.querySelectorAll('[data-count]')];
  const t0 = performance.now();
  const dur = 1100;
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    for (const el of els) el.textContent = (Number(el.dataset.count) * e).toFixed(Number(el.dataset.dec || 0));
    if (k < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// Scroll effects: blocks rise in as they come into view; the hero drift and the progress
// bar are pure CSS (see styles.css).
// Scrolling itself is never slowed or taken over. Off for visitors who prefer less motion.
if (!matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window) {
  const root = document.documentElement;
  root.classList.add('fx');

  // A few big blocks, not every card, so they don't arrive in batches.
  const REVEAL = '.sec-h, .sec-sub, .only-lead, .vs-wrap, .apps-wrap, .feat, .pair, .more, .plans, .dl-grid';
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.dataset.rv = 'in';
      io.unobserve(e.target);
    }
  }, { rootMargin: '0px 0px 15% 0px' }); // start just before a block scrolls into view
  for (const el of document.querySelectorAll(REVEAL)) {
    if (el.getBoundingClientRect().top < innerHeight) continue; // already on screen: leave it be
    el.dataset.rv = '';
    io.observe(el);
  }

  // The hero drift and the progress bar run on the browser's own scroll timeline (styles.css),
  // so nothing here runs while the page scrolls.
  const bar = document.createElement('div');
  bar.className = 'scroll-bar';
  bar.setAttribute('aria-hidden', 'true');
  document.body.append(bar);
}
