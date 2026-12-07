import { pickDownloads, versionLine } from './downloads.js';

const repo = document.documentElement.dataset.repo;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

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

// ---------- nav ------------------------------------------------------------------------------
const nav = document.getElementById('nav');
const navLinks = document.getElementById('nav-links');
const navToggle = document.querySelector('.nav-toggle');

function setNav() {
  nav?.classList.toggle('is-scrolled', window.scrollY > 24);
}
setNav();
addEventListener('scroll', setNav, { passive: true });

if (navToggle && navLinks) {
  const closeMenu = () => {
    navLinks.classList.remove('is-open');
    nav?.classList.remove('is-open');
    navToggle.setAttribute('aria-expanded', 'false');
    navToggle.textContent = 'Menu';
    document.body.style.removeProperty('overflow');
  };
  navToggle.addEventListener('click', () => {
    const open = navLinks.classList.toggle('is-open');
    nav?.classList.toggle('is-open', open);
    navToggle.setAttribute('aria-expanded', String(open));
    navToggle.textContent = open ? 'Close' : 'Menu';
    if (open) document.body.style.overflow = 'hidden';
    else document.body.style.removeProperty('overflow');
  });
  navLinks.addEventListener('click', (e) => { if (e.target.closest('a')) closeMenu(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  addEventListener('resize', () => { if (innerWidth > 1060) closeMenu(); });
}

// ---------- the colour grade ----------------------------------------------------------------
// One frame, two grades: the range under the pointer moves the split. The wheels and sliders
// push the graded side around, so the section does what the app does instead of just saying it.
function initGrade() {
  const stage = document.querySelector('[data-grade]');
  if (!stage) return;
  const viewport = stage.querySelector('.grade-viewport');
  const range = stage.querySelector('.grade-range');
  const colour = stage.querySelector('.grade-colour');
  const img = colour?.querySelector('img');
  const warmth = stage.querySelector('.grade-warmth');
  const dials = [...stage.querySelectorAll('.wheel')];
  const sliders = [...stage.querySelectorAll('[data-ctl]')];
  const chips = [...stage.querySelectorAll('.look-chip')];
  const reset = stage.querySelector('[data-reset]');
  if (!viewport || !range || !img) return;

  const DEFAULTS = { sat: 116, con: 110, temp: 0 };
  const LOOKS = {
    natural: { sat: 1, con: 1, sepia: 0, hue: 0 },
    warm: { sat: 1.04, con: 1.02, sepia: 0.16, hue: -5 },
    teal: { sat: 1.05, con: 1.1, sepia: 0, hue: 0 },
    mono: { sat: 0, con: 1.06, sepia: 0.06, hue: 0 },
  };
  const start = {};
  for (const d of dials) {
    const puck = d.querySelector('.wheel-puck');
    start[d.dataset.wheel] = {
      x: parseFloat(puck?.style.getPropertyValue('--px')) || 50,
      y: parseFloat(puck?.style.getPropertyValue('--py')) || 50,
    };
  }
  const wheels = {
    lift: { x: start.lift?.x ?? 50, y: start.lift?.y ?? 50 },
    gamma: { x: start.gamma?.x ?? 50, y: start.gamma?.y ?? 50 },
    gain: { x: start.gain?.x ?? 50, y: start.gain?.y ?? 50 },
  };
  let look = 'natural';

  const setSplit = (v) => {
    const n = Math.max(0, Math.min(100, Number(v) || 0));
    viewport.style.setProperty('--split', `${n}%`);
    if (range.value !== String(Math.round(n))) range.value = String(Math.round(n));
  };
  setSplit(range.value);

  let touched = false;
  range.addEventListener('input', () => {
    touched = true;
    viewport.style.setProperty('--split', `${range.value}%`);
  });
  // Clicking anywhere on the picture moves the split there.
  viewport.addEventListener('pointerdown', (e) => {
    if (e.target === range) return;
    touched = true;
    const r = viewport.getBoundingClientRect();
    setSplit(((e.clientX - r.left) / r.width) * 100);
  });

  const apply = () => {
    const sat = (Number(sliders.find((s) => s.dataset.ctl === 'sat')?.value) || DEFAULTS.sat) / 100;
    const con = (Number(sliders.find((s) => s.dataset.ctl === 'con')?.value) || DEFAULTS.con) / 100;
    const temp = Number(sliders.find((s) => s.dataset.ctl === 'temp')?.value) || 0;
    const g = LOOKS[look] || LOOKS.natural;
    const hue = g.hue + (wheels.gamma.x - 50) * 0.16 + (wheels.lift.x - 50) * 0.08 + (wheels.gain.x - 50) * 0.1;
    const bright = 1 + (wheels.gain.y - 50) * 0.0022 + (wheels.lift.y - 50) * 0.0012;
    const colourSat = sat * g.sat * (1 + (wheels.gain.x - 50) * 0.0012);
    const level = (wheels.gamma.y - 50) * 0.0014;
    img.style.filter = `saturate(${Math.max(0, colourSat).toFixed(3)}) contrast(${(con * g.con + level).toFixed(3)}) sepia(${g.sepia}) hue-rotate(${hue.toFixed(2)}deg) brightness(${bright.toFixed(3)})`;
    if (warmth) {
      const teal = look === 'teal' && !temp;
      let tint = temp > 0 ? 'rgb(255, 142, 58)' : temp < 0 ? 'rgb(47, 140, 255)' : 'rgb(255, 142, 58)';
      let amount = Math.min(0.34, Math.abs(temp) / 40 * 0.34);
      if (teal) { tint = 'rgb(8, 128, 150)'; amount = 0.5; }
      else if (!temp && look === 'warm') { tint = 'rgb(255, 142, 58)'; amount = 0.16; }
      warmth.style.background = tint;
      warmth.style.mixBlendMode = teal ? 'color' : 'soft-light';
      warmth.style.opacity = String(amount);
    }
    for (const s of sliders) {
      const out = stage.querySelector(`[data-out="${s.dataset.ctl}"]`);
      if (out) out.textContent = s.dataset.ctl === 'temp' ? (Number(s.value) > 0 ? `+${s.value}` : s.value) : s.value;
    }
  };

  for (const s of sliders) s.addEventListener('input', apply);

  for (const chip of chips) {
    chip.addEventListener('click', () => {
      look = chip.dataset.look || 'natural';
      for (const c of chips) c.classList.toggle('is-on', c === chip);
      apply();
    });
  }

  // Wheels: drag a puck, or use the arrow keys.
  const paintPuck = (wheel) => {
    const puck = wheel.el.querySelector('.wheel-puck');
    if (!puck) return;
    puck.style.setProperty('--px', `${wheel.x}%`);
    puck.style.setProperty('--py', `${wheel.y}%`);
    const hue = (Math.atan2(wheel.y - 50, wheel.x - 50) * 180 / Math.PI + 90 + 360) % 360;
    const dist = Math.min(100, Math.hypot(wheel.x - 50, wheel.y - 50) * 2);
    puck.style.setProperty('--puck', `hsl(${hue.toFixed(0)} 85% ${Math.max(30, 62 - dist * 0.16).toFixed(0)}%)`);
    wheel.el.setAttribute('aria-valuetext', `${Math.round(dist)}% toward ${hue.toFixed(0)} degrees`);
    wheel.el.setAttribute('aria-valuenow', String(Math.round(dist)));
  };
  for (const d of dials) {
    const key = d.dataset.wheel;
    const w = { el: d, get x() { return wheels[key].x; }, set x(v) { wheels[key].x = v; }, get y() { return wheels[key].y; }, set y(v) { wheels[key].y = v; } };
    paintPuck(w);
    const move = (e) => {
      const r = d.querySelector('.wheel-disc')?.getBoundingClientRect();
      if (!r) return;
      wheels[key].x = Math.max(4, Math.min(96, ((e.clientX - r.left) / r.width) * 100));
      wheels[key].y = Math.max(4, Math.min(96, ((e.clientY - r.top) / r.height) * 100));
      paintPuck(w);
      apply();
    };
    d.addEventListener('pointerdown', (e) => {
      d.setPointerCapture?.(e.pointerId);
      move(e);
      const up = () => { d.removeEventListener('pointermove', move); d.removeEventListener('pointerup', up); d.removeEventListener('pointercancel', up); };
      d.addEventListener('pointermove', move);
      d.addEventListener('pointerup', up);
      d.addEventListener('pointercancel', up);
    });
    d.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 1 : 5;
      let used = true;
      if (e.key === 'ArrowLeft') wheels[key].x -= step;
      else if (e.key === 'ArrowRight') wheels[key].x += step;
      else if (e.key === 'ArrowUp') wheels[key].y -= step;
      else if (e.key === 'ArrowDown') wheels[key].y += step;
      else if (e.key === 'Home') { wheels[key].x = 50; wheels[key].y = 50; }
      else used = false;
      if (!used) return;
      e.preventDefault();
      wheels[key].x = Math.max(4, Math.min(96, wheels[key].x));
      wheels[key].y = Math.max(4, Math.min(96, wheels[key].y));
      paintPuck(w);
      apply();
    });
  }

  reset?.addEventListener('click', () => {
    for (const s of sliders) s.value = String(DEFAULTS[s.dataset.ctl]);
    for (const key of Object.keys(wheels)) { wheels[key].x = start[key]?.x ?? 50; wheels[key].y = start[key]?.y ?? 50; const el = stage.querySelector(`[data-wheel="${key}"]`); if (el) paintPuck({ el, x: wheels[key].x, y: wheels[key].y }); }
    look = 'natural';
    for (const c of chips) c.classList.toggle('is-on', c.dataset.look === 'natural');
    touched = true;
    setSplit(46);
    apply();
  });

  apply();

  // Scroll-driven reveal: the graded side opens as the section comes in, until someone
  // touches the split. It is the one scroll moment that belongs to the colour tools.
  if (!reduceMotion) {
    const section = stage.closest('.colour') ?? stage;
    const onScroll = () => {
      if (touched) return;
      const r = section.getBoundingClientRect();
      const p = Math.min(1, Math.max(0, (innerHeight * .85 - r.top) / (innerHeight * .9 + r.height * .55)));
      // Start mostly flat and let the graded side take over as the section comes in.
      setSplit(72 - p * 52);
    };
    addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

}

initGrade();


// ---------- the project timeline -----------------------------------------------------------
// The page is framed as a project: the bottom timeline tracks the scroll position, the clips
// jump to a chapter, and Play runs the page like a sequence.
function initTimeline() {
  const tl = document.getElementById('project-timeline');
  if (!tl) return;
  const head = tl.querySelector('[data-tl-head]');
  const tc = tl.querySelector('[data-tl-tc]');
  const now = tl.querySelector('[data-tl-now]');
  const play = tl.querySelector('[data-tl-play]');
  const clips = [...tl.querySelectorAll('.tl-clip')];
  const sections = clips.map((a) => document.getElementById(a.getAttribute('href')?.slice(1) ?? '')).filter(Boolean);
  if (!head || !tc || !clips.length) return;

  const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  const update = () => {
    // Each chapter is one minute of the project timeline. The playhead moves across the
    // active clip as that section scrolls, so the red head and the lit clip always agree.
    const mid = scrollY + innerHeight * 0.38;
    const tops = sections.map((s) => s.getBoundingClientRect().top + scrollY);
    let idx = 0;
    for (let i = 0; i < tops.length; i++) if (tops[i] <= mid) idx = i;
    const start = tops[idx] ?? 0;
    const end = idx < tops.length - 1 ? tops[idx + 1] : document.documentElement.scrollHeight - innerHeight * 0.62;
    const frac = Math.min(1, Math.max(0, (mid - start) / Math.max(1, end - start)));
    const pos = (idx + frac) / Math.max(1, sections.length);
    head.style.left = `${pos * 100}%`;
    tc.textContent = fmt((idx + frac) * 60);
    const activeClip = clips[idx];
    for (const a of clips) a.classList.toggle('is-on', a === activeClip);
    if (now) now.textContent = activeClip?.querySelector('b')?.textContent ?? '';
    for (const a of document.querySelectorAll('.nav-links a')) a.classList.toggle('is-on', a.getAttribute('href') === `#${sections[idx]?.id}`);
  };
  addEventListener('scroll', update, { passive: true });
  addEventListener('resize', update);
  update();

  const ICON_PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.2v9.6L13 8z"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3h2v10H5zM9 3h2v10H9z"/></svg>';
  let playing = false, raf = 0, last = 0;
  const stop = () => {
    if (!playing) return;
    playing = false; cancelAnimationFrame(raf);
    play?.setAttribute('aria-pressed', 'false');
    if (play) { play.innerHTML = ICON_PLAY; play.setAttribute('aria-label', 'Play the page'); }
  };
  const tick = (t) => {
    if (!playing) return;
    const dt = Math.min(64, t - last); last = t;
    scrollBy(0, dt * 0.45);
    if (scrollY + innerHeight >= document.documentElement.scrollHeight - 2) stop();
    else raf = requestAnimationFrame(tick);
  };
  const start = () => {
    if (scrollY + innerHeight >= document.documentElement.scrollHeight - 4) scrollTo(0, 0);
    playing = true; last = performance.now();
    play?.setAttribute('aria-pressed', 'true');
    if (play) { play.innerHTML = ICON_PAUSE; play.setAttribute('aria-label', 'Pause the page'); }
    raf = requestAnimationFrame(tick);
  };
  play?.addEventListener('click', () => { if (playing) stop(); else start(); });
  addEventListener('wheel', stop, { passive: true });
  addEventListener('touchstart', (e) => { if (!(e.target instanceof Element && e.target.closest('.tl-play'))) stop(); }, { passive: true });
}

initTimeline();


// ---------- scroll effects ---------------------------------------------------------------
// Driven from script on purpose: the pinned hero still uses sticky CSS, but the mountain zoom,
// editor drift, photo reveal and ticker shift work in Safari and other browsers without
// scroll-driven animation support.
function initScrollEffects() {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hero = document.querySelector('.hero');
  const bg = document.querySelector('.hero-bg');
  const app = document.querySelector('.hero-app');
  const photos = [...document.querySelectorAll('.statement > img, .cta-bg')];
  const ticker = document.querySelector('.ticker-track');
  const clamp = (n) => Math.min(1, Math.max(0, n));
  let raf = 0;
  const draw = () => {
    raf = 0;
    if (reduce) return;
    const vh = innerHeight;
    const hr = hero?.getBoundingClientRect();
    const hp = hr ? clamp(-hr.top / Math.max(1, hr.height - vh + 60)) : 0;
    if (bg) bg.style.transform = `scale(${(1.03 + hp * 0.17).toFixed(4)}) translateY(${(hp * 7).toFixed(2)}%)`;
    if (app) app.style.transform = `translate(-50%, -50%) translateY(${(-hp * 4).toFixed(2)}%) scale(${(1 + hp * 0.025).toFixed(4)})`;
    for (const img of photos) {
      const r = img.parentElement.getBoundingClientRect();
      const p = clamp((vh - r.top) / (vh + r.height));
      const reveal = Math.max(0, 1 - p * 1.65) * 15;
      img.style.transform = `scale(${(1.12 - p * 0.04).toFixed(4)}) translateY(${((p - 0.5) * -9).toFixed(2)}%)`;
      img.style.clipPath = `inset(${reveal.toFixed(2)}% 0 ${reveal.toFixed(2)}% 0)`;
    }
    if (ticker) ticker.style.translate = `${(-scrollY * 0.06).toFixed(1)}px 0`;
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('resize', schedule);
  draw();
}

initScrollEffects();


// ---------- let the app screenshot take over the viewport --------------------------------
// As the hero scrolls, the app window grows out of its frame until it covers the page; then
// the same layer slides up with the scroll and the next section takes over.
function initAppFill() {
  const layer = document.querySelector('.app-fill');
  const hero = document.getElementById('top');
  const app = document.querySelector('.hero-shot');
  if (!layer || !hero || !app) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const heroText = [...hero.querySelectorAll('h1, .hero-copy')];
  let start = null;
  let raf = 0;
  const measure = () => {
    const r = app.getBoundingClientRect();
    start = { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  const off = () => {
    layer.classList.remove('is-on');
    document.documentElement.classList.remove('app-filling');
    heroText.forEach((el) => { el.style.opacity = ''; });
  };
  const draw = () => {
    raf = 0;
    if (reduce || innerWidth <= 900) { off(); return; }
    const y = scrollY;
    const end = hero.offsetTop + hero.offsetHeight;
    if (y <= 0 || y >= end) { off(); return; }
    const fillAt = innerHeight * 0.62;
    const slideStart = fillAt + innerHeight * 0.08;
    if (!start || y < 8) measure();
    const p = Math.min(1, Math.max(0, y / fillAt));
    const W = innerWidth;
    const H = innerHeight;
    const w = start.w + (W - start.w) * p;
    const h = start.h + (H - start.h) * p;
    const x = start.x * (1 - p);
    const top = start.y * (1 - p);
    const slide = Math.max(0, y - slideStart);
    layer.style.left = x + 'px';
    layer.style.top = top + 'px';
    layer.style.width = w + 'px';
    layer.style.height = h + 'px';
    layer.style.transform = 'translateY(' + (-slide) + 'px)';
    heroText.forEach((el) => { el.style.opacity = String(Math.max(0, 1 - p * 1.7)); });
    layer.classList.add('is-on');
    document.documentElement.classList.add('app-filling');
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('resize', () => { start = null; schedule(); });
  measure();
  schedule();
}

initAppFill();
