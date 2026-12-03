// Page editor for the website preview (the claude.ai artifact only, not the real site).
// The page's content lives in content.html beside the page. This script loads it,
// and for people who can edit the artifact adds an Edit button: click any text to change it,
// click a photo to replace it, drag gauges, move, copy or delete blocks, change the accent
// colour and links. Save writes content.html back as a new version of the artifact.
(() => {
  const page = document.getElementById('page');
  const BLOCKS = '.feat, .tile, .apps-table tbody tr, .app, .faq details, .cam-list li, .plan, .dl-card, .pair figure, .ticks li, .compare tbody tr, main > section';
  const TEXT = 'h1, h2, h3, p, li:not(:has(li, p)), summary, figcaption, th, td, caption, .btn, .nav-links a, .brand span, .hud-k, .hud-v, .hud-u, .dl-ver';
  const DRAG = '.g-pos, .track';
  let artifact = null, assets = null, editing = false, dirty = false, saving = false;

  // ---------- load the content ----------
  async function load() {
    let html = null;
    try {
      const r = await fetch('content.html', { cache: 'no-store' });
      if (r.ok) html = await r.text();
    } catch { /* shown below */ }
    if (html == null) {
      page.innerHTML = '<p class="page-msg">This page couldn\'t load its content. Reload to try again.</p>';
      return;
    }
    page.innerHTML = html;
    page.removeAttribute('aria-busy');
    if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
    window.initSite?.();
  }

  // ---------- toolbar ----------
  const bar = document.createElement('div');
  bar.className = 'ed-bar';
  bar.innerHTML = `
    <button type="button" class="ed-btn ed-primary" data-act="edit">Edit page</button>
    <span class="ed-tools" hidden>
      <label class="ed-colour" title="Accent colour">Accent <input type="color" id="ed-accent" value="#ff6a2b"></label>
      <button type="button" class="ed-btn" data-act="discard">Discard</button>
      <button type="button" class="ed-btn ed-primary" data-act="save">Save</button>
    </span>
    <span class="ed-status" role="status" aria-live="polite"></span>`;
  const tools = bar.querySelector('.ed-tools');
  const status = bar.querySelector('.ed-status');
  const editBtn = bar.querySelector('[data-act="edit"]');
  const accent = bar.querySelector('#ed-accent');
  const say = (t) => { status.textContent = t; };

  const blockBar = document.createElement('div');
  blockBar.className = 'ed-block';
  blockBar.hidden = true;
  blockBar.innerHTML = `
    <button type="button" data-blk="up" title="Move up" aria-label="Move up">\u2191</button>
    <button type="button" data-blk="down" title="Move down" aria-label="Move down">\u2193</button>
    <button type="button" data-blk="copy" title="Duplicate" aria-label="Duplicate">\u29C9</button>
    <button type="button" data-blk="del" title="Delete" aria-label="Delete">\u2715</button>`;

  const linkBox = document.createElement('div');
  linkBox.className = 'ed-link';
  linkBox.hidden = true;
  linkBox.innerHTML = '<label for="ed-href">Link</label><input id="ed-href" type="text" spellcheck="false" placeholder="https://\u2026 or #section">';
  const hrefInput = linkBox.querySelector('input');

  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = 'image/*';
  picker.hidden = true;

  // ---------- edit mode ----------
  function markDirty() {
    if (!dirty) { dirty = true; say('Unsaved changes'); }
  }

  function setEditing(on) {
    editing = on;
    document.documentElement.classList.toggle('ed-on', on);
    tools.hidden = !on;
    editBtn.hidden = on;
    for (const el of page.querySelectorAll(TEXT)) {
      if (el.closest(DRAG)) continue;
      if (on) el.setAttribute('contenteditable', 'true'); else el.removeAttribute('contenteditable');
    }
    for (const d of page.querySelectorAll('details')) if (on) d.open = true;
    if (on) {
      accent.value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ff6a2b';
      say(assets ? 'Click text to type, a photo to replace it, drag gauges to move them.' : 'Click text to type, drag gauges to move them.');
    } else {
      blockBar.hidden = true;
      linkBox.hidden = true;
    }
  }

  // Links and buttons don't navigate while editing; clicking a photo replaces it.
  let imgTarget = null;
  page.addEventListener('click', (e) => {
    if (!editing) return;
    const a = e.target.closest('a');
    if (a) e.preventDefault();
    if (e.target.closest('summary')) e.preventDefault();
    // The hero photo sits behind the words, so a click on the hero's empty space means it.
    const img = e.target.closest('img') || (e.target.matches('.hero, .hero-in') ? page.querySelector('.hero-bg') : null);
    if (img && assets && !e.target.closest(DRAG)) {
      imgTarget = img;
      picker.value = '';
      picker.click();
    }
  }, true);

  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    if (!file || !imgTarget) return;
    say('Uploading photo…');
    try {
      const res = await assets.upload(file, file.type ? undefined : { type: 'image/jpeg' });
      const img = imgTarget;
      img.src = '/_blob/' + res.id;
      img.removeAttribute('srcset');
      img.addEventListener('load', () => {
        img.setAttribute('width', img.naturalWidth);
        img.setAttribute('height', img.naturalHeight);
      }, { once: true });
      markDirty();
      say('Photo replaced. Save to keep it.');
    } catch (err) {
      say(err?.code === 'too_large' ? 'That photo is too big. Pick one under 20 MB.' : 'The photo didn\'t upload. Try again or pick another.');
    }
  });

  page.addEventListener('input', () => { if (editing) markDirty(); });

  // Link box follows the focused link or button.
  let linkTarget = null;
  page.addEventListener('focusin', (e) => {
    if (!editing) return;
    const a = e.target.closest('a');
    if (!a) return;
    linkTarget = a;
    hrefInput.value = a.getAttribute('href') || '';
    const r = a.getBoundingClientRect();
    linkBox.hidden = false;
    linkBox.style.left = Math.max(8, Math.min(r.left, innerWidth - 320)) + 'px';
    linkBox.style.top = (r.bottom + 6) + 'px';
  });
  page.addEventListener('focusout', (e) => {
    if (linkBox.contains(e.relatedTarget)) return;
    linkBox.hidden = true;
  });
  hrefInput.addEventListener('input', () => {
    if (!linkTarget) return;
    const v = hrefInput.value.trim();
    if (/^(https:\/\/|#|mailto:|\/_blob\/)/i.test(v) || v === '') { linkTarget.setAttribute('href', v || '#'); markDirty(); }
  });
  hrefInput.addEventListener('blur', () => { linkBox.hidden = true; });
  addEventListener('scroll', () => { linkBox.hidden = true; }, { passive: true });

  // Block controls on hover.
  let block = null;
  page.addEventListener('pointerover', (e) => {
    if (!editing) return;
    const b = e.target.closest(BLOCKS);
    if (!b || !page.contains(b)) return;
    block = b;
    const r = b.getBoundingClientRect();
    blockBar.hidden = false;
    blockBar.style.left = Math.max(4, Math.min(r.right - 132, innerWidth - 136)) + 'px';
    blockBar.style.top = Math.max(4, r.top + scrollY + 4) + 'px';
  });
  blockBar.addEventListener('click', (e) => {
    const act = e.target.closest('[data-blk]')?.dataset.blk;
    if (!act || !block) return;
    if (act === 'up' && block.previousElementSibling) block.previousElementSibling.before(block);
    if (act === 'down' && block.nextElementSibling) block.nextElementSibling.after(block);
    if (act === 'copy') { const c = block.cloneNode(true); c.removeAttribute('id'); block.after(c); }
    if (act === 'del') { block.remove(); blockBar.hidden = true; block = null; }
    markDirty();
  });

  // Drag gauges and the tracking box around their picture; a click without moving edits the text.
  page.addEventListener('pointerdown', (e) => {
    if (!editing) return;
    const g = e.target.closest(DRAG);
    if (!g) return;
    const frame = g.closest('.frame');
    if (!frame) return;
    e.preventDefault();
    const fr = frame.getBoundingClientRect(), gr = g.getBoundingClientRect();
    const dx = e.clientX - gr.left, dy = e.clientY - gr.top;
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moved = true;
      const left = Math.min(Math.max(0, ev.clientX - fr.left - dx), fr.width - gr.width);
      const top = Math.min(Math.max(0, ev.clientY - fr.top - dy), fr.height - gr.height);
      g.style.left = (left / fr.width * 100).toFixed(2) + '%';
      g.style.top = (top / fr.height * 100).toFixed(2) + '%';
      g.style.right = g.style.bottom = '';
    };
    const up = (ev) => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (moved) { markDirty(); return; }
      const t = ev.target.closest('b, span, em, i');
      if (t && g.contains(t)) {
        t.setAttribute('contenteditable', 'true');
        t.focus();
        t.addEventListener('blur', () => t.removeAttribute('contenteditable'), { once: true });
      }
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });

  accent.addEventListener('input', () => {
    let st = page.querySelector('style[data-theme]');
    if (!st) { st = document.createElement('style'); st.dataset.theme = ''; page.prepend(st); }
    st.textContent = `:root { --accent: ${accent.value}; }`;
    markDirty();
  });

  // ---------- save ----------
  function cleanContent() {
    const c = page.cloneNode(true);
    for (const el of c.querySelectorAll('[contenteditable]')) el.removeAttribute('contenteditable');
    for (const el of c.querySelectorAll('.is-yours')) el.classList.remove('is-yours');
    for (const el of c.querySelectorAll('[class=""]')) el.removeAttribute('class');
    for (const el of c.querySelectorAll('[data-count]')) el.textContent = el.dataset.count = el.textContent.trim();
    for (const d of c.querySelectorAll('details[open]')) d.removeAttribute('open');
    for (const el of c.querySelectorAll('[data-rv]')) el.removeAttribute('data-rv');
    return c.innerHTML.trim() + '\n';
  }

  async function save() {
    if (saving) return;
    saving = true;
    say('Saving…');
    try {
      await artifact.publish({ 'content.html': { content: cleanContent(), contentType: 'text/html' } });
      dirty = false;
      say('Saved');
      setEditing(false);
    } catch (err) {
      const c = err?.code;
      if (c === 'conflict') say('Someone else saved first. The page is reloading with their version.');
      else if (c === 'not_writer' || c === 'not_granted') { setEditing(false); bar.remove(); }
      else if (c === 'capability_disabled') say('Saving isn\'t available here. Open the page on claude.ai to save.');
      else if (c === 'rate_limited') say('Too many saves at once. Wait a moment, then save again.');
      else say('The page didn\'t save. Try again.');
    } finally {
      saving = false;
    }
  }

  bar.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'edit') setEditing(true);
    if (act === 'save') save();
    if (act === 'discard') location.reload();
  });

  // ---------- start ----------
  load().then(async () => {
    const use = window.claude?.use;
    if (!use) return;
    const [a, s, u] = await Promise.all([use('artifact'), use('assets'), use('user')]);
    artifact = a; assets = s;
    if (!artifact) return;
    const canEdit = u ? await u.canEdit().catch(() => true) : true;
    if (!canEdit) return;
    document.body.append(bar, blockBar, linkBox, picker);
  });
})();
