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
    scrollBy({ top: dt * 0.45, behavior: 'instant' });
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


// Advance the banner by small visual steps. Safari can delay a frame during a
// trackpad gesture; resuming at wall-clock time would skip the intervening words.
function initTicker() {
  const track = document.querySelector('.ticker-track');
  if (!track) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let period = track.offsetWidth / 2;
  let offset = 0;
  let previousTime = null;
  let frame = 0;
  let visible = false;

  function draw(time) {
    if (previousTime !== null && period > 0) {
      const elapsed = Math.min(time - previousTime, 1000 / 30);
      offset = (offset + elapsed * period / 34000) % period;
    }
    previousTime = time;
    track.style.transform = `translate3d(${-offset}px, 0, 0)`;
    frame = requestAnimationFrame(draw);
  }

  function sync() {
    cancelAnimationFrame(frame);
    previousTime = null;
    if (reduced.matches) {
      offset = 0;
      track.style.removeProperty('transform');
    } else if (visible && !document.hidden) {
      frame = requestAnimationFrame(draw);
    }
  }

  new ResizeObserver(([entry]) => {
    period = entry.contentRect.width / 2;
  }).observe(track);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  }, { rootMargin: '100px' }).observe(track.parentElement);
  reduced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
}

initTicker();

// ---------- scroll effects ---------------------------------------------------------------
// Keep the photo reveal working without CSS scroll-driven animations.
function initScrollEffects() {
  if (CSS.supports('animation-timeline: scroll()')) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const photos = [...document.querySelectorAll('.statement > img, .cta-bg')];
  const clamp = (n) => Math.min(1, Math.max(0, n));
  let raf = 0;
  const draw = () => {
    raf = 0;
    if (reduce) return;
    const vh = innerHeight;
    for (const img of photos) {
      const r = img.parentElement.getBoundingClientRect();
      const p = clamp((vh - r.top) / (vh + r.height));
      const reveal = Math.max(0, 1 - p * 1.65) * 15;
      img.style.transform = `scale(${(1.12 - p * 0.04).toFixed(4)}) translateY(${((p - 0.5) * -9).toFixed(2)}%)`;
      img.style.clipPath = `inset(${reveal.toFixed(2)}% 0 ${reveal.toFixed(2)}% 0)`;
    }
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('resize', schedule);
  draw();
}

initScrollEffects();


// The title folds into the editor's video preview before the homepage hero comes into view.
// The stage stays pinned briefly on the settled hero, then scrolls into the next section.
function initHero() {
  const hero = document.getElementById('top');
  const stage = hero?.querySelector('.hero-stage');
  const image = stage?.querySelector('.hero-app img');
  const titleCard = stage?.querySelector('.hero-title-card');
  const lockup = titleCard?.querySelector('.hero-lockup');
  if (!stage || !image || !lockup) return;

  const root = document.documentElement;
  const motion = matchMedia('(min-width: 901px) and (min-height: 540px) and (prefers-reduced-motion: no-preference)');
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const ease = (n) => {
    const t = clamp(n);
    return t * t * (3 - 2 * t);
  };

  let frame = 0;
  let previousRemaining;
  let motionDistance;
  let editorDistance;
  let maxScale;
  let titleDistance;
  let previewInsets;
  let previewRadius;

  const draw = () => {
    frame = 0;
    const offset = Math.max(0, -hero.getBoundingClientRect().top);
    const remaining = Math.max(0, motionDistance - offset);
    if (remaining === previousRemaining) return;
    previousRemaining = remaining;

    const editorProgress = remaining / editorDistance;
    const zoom = ease(editorProgress);
    const details = 1 - ease((editorProgress - 0.04) / 0.66);
    const titleProgress = clamp(offset / titleDistance);
    const spread = 1 - ease(titleProgress / 0.65);
    // Let the opaque title frame settle inside the player before revealing the footage.
    const reveal = ease((titleProgress - 0.72) / 0.28);
    const [top, right, bottom, left] = previewInsets.map(inset => inset * (1 - spread));
    const chrome = ease((editorProgress - 0.08) / 0.62);

    hero.style.setProperty('--hero-scale', 1 + (maxScale - 1) * zoom);
    hero.style.setProperty('--hero-details', details);
    hero.classList.toggle('is-expanded', details === 0);
    titleCard.style.setProperty('--hero-cue-opacity', 1 - ease(titleProgress / 0.12));
    titleCard.style.opacity = 1 - reveal;
    titleCard.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px round ${previewRadius * (1 - spread)}px)`;
    lockup.style.translate = `${(left - right) / 2}px ${(top - bottom) / 2}px`;
    lockup.style.scale = 0.48 + 0.64 * spread;
    root.style.setProperty('--hero-chrome', 1 - chrome);
    root.style.setProperty('--hero-toolbar-y', `${-chrome * 100}%`);
    root.style.setProperty('--hero-timeline-y', `${chrome * 100}%`);
    root.classList.toggle('chrome-hidden', chrome === 1);
  };

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };

  const measure = () => {
    if (!motion.matches) return;
    const stageWidth = stage.clientWidth;
    const stageHeight = stage.clientHeight;
    const pinDistance = hero.clientHeight - stageHeight;
    const settleDistance = parseFloat(getComputedStyle(hero).getPropertyValue('--hero-settle-distance'));
    motionDistance = pinDistance - settleDistance;
    editorDistance = motionDistance * 0.4;
    titleDistance = motionDistance - editorDistance;
    const imageStyle = getComputedStyle(image);
    const imageWidth = parseFloat(imageStyle.width);
    const imageHeight = parseFloat(imageStyle.height);
    maxScale = Math.min(stageWidth / imageWidth, stageHeight / imageHeight);

    const width = imageWidth * maxScale;
    const height = imageHeight * maxScale;
    const gutterX = (stageWidth - width) / 2;
    const gutterY = (stageHeight - height) / 2;
    if (image.getAttribute('src') === 'img/app-hero.webp') {
      // The rounded video viewport in the 2354 × 1478 screenshot ends above the transport bar.
      const scaleX = width / 2354;
      const scaleY = height / 1478;
      const edgeBleed = 2; // Cover the color fringe baked into the screenshot's antialiased edges.
      previewInsets = [
        gutterY + (118 - edgeBleed) * scaleY,
        gutterX + (2354 - 1752 - edgeBleed) * scaleX,
        gutterY + (1478 - 860 - edgeBleed) * scaleY,
        gutterX + (430 - edgeBleed) * scaleX,
      ];
      previewRadius = (9 + edgeBleed) * Math.min(scaleX, scaleY);
    } else {
      // An image picked in the editor uses its full bounds as the destination.
      previewInsets = [gutterY, gutterX, gutterY, gutterX];
      previewRadius = 6 * maxScale;
    }
    previousRemaining = undefined;
    if (titleDistance > 0 && Number.isFinite(maxScale)) {
      cancelAnimationFrame(frame);
      draw();
    }
  };

  const syncMotion = () => {
    root.classList.toggle('hero-motion', motion.matches);
    if (motion.matches) {
      addEventListener('scroll', schedule, { passive: true });
      addEventListener('resize', measure);
      measure();
    } else {
      removeEventListener('scroll', schedule);
      removeEventListener('resize', measure);
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };

  motion.addEventListener('change', syncMotion);
  syncMotion();
}

initHero();

// Each sheet contains the editor-rendered looks for one gauge, four cells per row.
const gaugeSheets = [
  { id: "speed", label: "Speed", looks: {
    classic: ["Number", "Dial", "Speedometer", "Bar", "Graph"],
    minimal: ["Number", "Dial", "Bar", "Graph"],
    sport: ["Number", "Bar"],
    neon: ["Number", "Dial", "Speedometer", "Bar", "Graph"],
    carbon: ["Number", "Dial", "Speedometer", "Bar", "Graph"],
    cockpit: ["Cockpit"],
    arc: ["Arc"],
    tape: ["Tape"],
    moto: ["Moto"]
  } },
  { id: "altitude", label: "Altitude", looks: {
    classic: ["Number", "Bar", "Profile"],
    minimal: ["Number", "Bar", "Profile"],
    sport: ["Number", "Bar"],
    neon: ["Number", "Bar", "Profile"],
    carbon: ["Number", "Bar", "Profile"],
    cockpit: ["Cockpit"],
    arc: ["Arc"],
    tape: ["Tape"]
  } },
  { id: "distance", label: "Distance", looks: {
    classic: ["Number", "Progress"],
    minimal: ["Number", "Progress"],
    sport: ["Number", "Progress"],
    neon: ["Number", "Progress"],
    carbon: ["Number", "Progress"],
    arc: ["Arc"]
  } },
  { id: "gforce", label: "G-force", looks: {
    classic: ["Number", "Dial", "Meter", "Bar", "Graph"],
    minimal: ["Number", "Dial", "Bar", "Graph"],
    sport: ["Number", "Bar"],
    neon: ["Number", "Dial", "Meter", "Bar", "Graph"],
    carbon: ["Number", "Dial", "Meter", "Bar", "Graph"],
    cockpit: ["Cockpit"],
    arc: ["Arc"],
    tape: ["Tape"],
    moto: ["Moto"]
  } },
  { id: "airtime", label: "Airtime", looks: {
    classic: ["Number", "Bar"],
    minimal: ["Number", "Bar"],
    sport: ["Number", "Bar"],
    neon: ["Number", "Bar"],
    carbon: ["Number", "Bar"],
    cockpit: ["Cockpit"],
    arc: ["Arc"]
  } },
  { id: "jumpdist", label: "Jump distance", looks: {
    classic: ["Number", "Bar"],
    minimal: ["Number", "Bar"],
    sport: ["Number", "Bar"],
    neon: ["Number", "Bar"],
    carbon: ["Number", "Bar"],
    cockpit: ["Cockpit"],
    arc: ["Arc"]
  } },
  { id: "sound", label: "Sound level", looks: {
    classic: ["Number", "Dial", "Meter", "Bar", "Graph"],
    minimal: ["Number", "Dial", "Bar", "Graph"],
    sport: ["Number", "Bar"],
    neon: ["Number", "Dial", "Meter", "Bar", "Graph"],
    carbon: ["Number", "Dial", "Meter", "Bar", "Graph"],
    cockpit: ["Cockpit"],
    arc: ["Arc"]
  } },
  { id: "spectrum", label: "Sound spectrum", looks: {
    classic: ["Bars", "Mirrored", "Circle", "Curve", "Led meter"],
    minimal: ["Bars", "Mirrored", "Circle", "Curve", "Led meter"],
    neon: ["Bars", "Mirrored", "Circle", "Curve", "Led meter"],
    carbon: ["Bars", "Mirrored", "Circle", "Curve", "Led meter"]
  } },
  { id: "map", label: "GPS map", looks: {
    classic: ["Square", "Round"],
    minimal: ["Square", "Round"],
    neon: ["Square", "Round"],
    carbon: ["Square", "Round"]
  } },
  { id: "timer", label: "Timer", looks: {
    classic: ["Number"],
    minimal: ["Number"],
    sport: ["Number"],
    neon: ["Number"],
    carbon: ["Number"]
  } },
  { id: "clock", label: "Time of day", looks: {
    classic: ["Number"],
    minimal: ["Number"],
    sport: ["Number"],
    neon: ["Number"],
    carbon: ["Number"]
  } },
];

const looksGrid = document.querySelector('.looks');
if (looksGrid) {
  const tiles = [...looksGrid.querySelectorAll('[data-design]')];
  const panel = looksGrid.querySelector('.gauge-preview');
  const picker = panel.querySelector('select');
  const variants = panel.querySelector('.gauge-variants');
  const freeKinds = new Set(['speed', 'altitude', 'distance']);
  const freeDesigns = new Set(['classic', 'sport']);
  let activeTile;

  function placePanel() {
    if (!activeTile) return;
    const columns = getComputedStyle(looksGrid).gridTemplateColumns.split(' ').length;
    const rowEnd = Math.ceil((tiles.indexOf(activeTile) + 1) / columns) * columns;
    tiles[Math.min(rowEnd, tiles.length) - 1].after(panel);
  }

  function showVariants() {
    const sheet = gaugeSheets.find(sheet => sheet.id === picker.value);
    const design = activeTile.dataset.design;
    const names = sheet.looks[design];
    const groups = Object.keys(sheet.looks);
    const offset = groups.slice(0, groups.indexOf(design))
      .reduce((count, key) => count + sheet.looks[key].length, 0);
    const rows = Math.ceil(Object.values(sheet.looks).flat().length / 4);
    variants.replaceChildren(...names.map((name, i) => {
      const index = offset + i;
      const card = document.createElement('figure');
      const picture = document.createElement('div');
      picture.className = 'gauge-image';
      picture.style.backgroundImage = `url("img/gauges/${sheet.id}.jpg")`;
      // Crop the original 400 × 230 cells above their baked-in caption.
      picture.style.backgroundSize = `400% ${rows * 230 / 206 * 100}%`;
      picture.style.backgroundPosition = `${index % 4 / 3 * 100}% ${Math.floor(index / 4) * 230 / (rows * 230 - 206) * 100}%`;
      const caption = document.createElement('figcaption');
      caption.textContent = names.length === 1 ? sheet.label : `${sheet.label} · ${name}`;
      card.append(picture, caption);
      return card;
    }));
  }

  picker.addEventListener('change', showVariants);
  tiles.forEach(tile => tile.addEventListener('click', () => {
    activeTile?.setAttribute('aria-expanded', 'false');
    if (activeTile === tile) {
      activeTile = null;
      panel.hidden = true;
      return;
    }
    activeTile = tile;
    const design = tile.dataset.design;
    const previousKind = picker.value;
    const sheets = gaugeSheets.filter(sheet => sheet.looks[design]);
    picker.replaceChildren(...sheets.map(sheet => {
      const tier = freeDesigns.has(design) && freeKinds.has(sheet.id) ? 'Free' : 'Pro';
      return new Option(`${sheet.label} · ${tier}`, sheet.id);
    }));
    if (sheets.some(sheet => sheet.id === previousKind)) picker.value = previousKind;
    panel.querySelector('h3').textContent = tile.querySelector('.look-name').textContent + ' gauges';
    tile.setAttribute('aria-expanded', 'true');
    placePanel();
    showVariants();
    panel.hidden = false;
  }));
  new ResizeObserver(placePanel).observe(looksGrid);
}
