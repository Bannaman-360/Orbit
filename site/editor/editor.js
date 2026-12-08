// Edits the website preview. Local drafts live in the browser. Hosted previews use the artifact.
(() => {
  const page = document.getElementById('page');
  const use = window.claude?.use;
  const BLOCKS = '.feat, .tile, .apps-table tbody tr, .app, .faq details, .cam-list li, .plan, .dl-card, .pair figure, .ticks li, .compare tbody tr, main > section';
  const TEXT = 'h1, h2, h3, p, li:not(:has(li, p)), summary, figcaption, th, td, caption, .btn, .nav-links a, .brand span, .hud-k, .hud-v, .hud-u, .dl-ver';
  const DRAG = '.g-pos, .track';
  let artifact = null, assets = null, editing = false, dirty = false, saving = false, replacing = false;

  function draft(mode, operation) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('pluto-website-editor', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('drafts');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('drafts', mode);
        const request = operation(tx.objectStore('drafts'));
        tx.oncomplete = () => { db.close(); resolve(request.result); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    });
  }

  // ---------- load the content ----------
  async function load() {
    const saved = use ? null : await draft('readonly', store => store.get('page')).catch(() => null);
    const fetchContent = () => fetch('content.html', { cache: 'no-store' })
      .then(r => r.ok ? r.text() : null).catch(() => null);
    const html = saved ?? await fetchContent();
    if (html == null) {
      page.innerHTML = '<p class="page-msg">This page couldn\'t load its content. Reload to try again.</p>';
      return false;
    }
    page.innerHTML = html;
    // Add the audio chapter to pre-audio drafts without replacing edited copy.
    const main = page.querySelector('main');
    if (saved && main && !main.hasAttribute('data-audio-chapter')) {
      const current = await fetchContent();
      if (current) {
        const source = new DOMParser().parseFromString(current, 'text/html');
        const insert = (container, selector, before) => {
          const parent = page.querySelector(container);
          const node = source.querySelector(container)?.querySelector(selector);
          if (parent && node && !parent.querySelector(selector)) {
            parent.insertBefore(node, parent.querySelector(before));
          }
        };
        insert('main', '#audio', '#export');
        insert('.nav-links', 'a[href="#audio"]', 'a[href="#pricing"]');
        insert('.foot-grid nav', 'a[href="#audio"]', 'a[href="#pricing"]');
        insert('.tl-track', 'a[href="#audio"]', 'a[href="#export"]');
        for (const selector of ['.tl-time > span', '.tl-ruler', '.tl-side-r span:last-child']) {
          const old = page.querySelector(selector), updated = source.querySelector(selector);
          if (old && updated) old.replaceWith(updated);
        }
        for (const id of ['export', 'pricing', 'faq', 'download']) {
          for (const el of page.querySelectorAll(`a[href="#${id}"] > span:first-child, #${id} .kicker:first-child`)) {
            const number = el.firstElementChild?.firstChild ?? el.firstChild;
            if (number?.nodeType === Node.TEXT_NODE) number.textContent = number.textContent.replace(/^0[5-8]\b/, n => String(Number(n) + 1).padStart(2, '0'));
          }
        }
        main.setAttribute('data-audio-chapter', '');
      }
    }
    // Earlier drafts can contain the ticker's old scroll offset.
    for (const track of page.querySelectorAll('.ticker-track')) {
      track.style.removeProperty('translate');
      track.style.removeProperty('transform');
    }
    page.removeAttribute('aria-busy');
    window.initSite?.();
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    say(saved ? 'Draft saved in this browser.' : '');
    return true;
  }

  // ---------- toolbar ----------
  const bar = document.createElement('div');
  bar.className = 'ed-bar';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Page editor');
  bar.innerHTML = `
    <button type="button" class="ed-btn ed-primary" data-act="edit">Edit page</button>
    <span class="ed-tools" hidden>
      <label class="ed-colour" title="Accent colour">Accent <input type="color" id="ed-accent" value="#ff6a2b"></label>
      <select class="ed-btn" aria-label="Replace image"><option value="">Replace image…</option></select>
      <button type="button" class="ed-btn" data-act="discard">Discard</button>
      <button type="button" class="ed-btn ed-primary" data-act="save">Save</button>
    </span>
    <span class="ed-status" role="status" aria-live="polite"></span>`;
  const tools = bar.querySelector('.ed-tools');
  const status = bar.querySelector('.ed-status');
  const editBtn = bar.querySelector('[data-act="edit"]');
  const accent = bar.querySelector('#ed-accent');
  const imageList = bar.querySelector('select');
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

  const imageLabels = {
    'hero-bg': 'Hero background',
    'hero-logo': 'Opening logo',
    'hero-wordmark': 'Opening wordmark',
    'cta-bg': 'Download background',
    'brand-mark': 'Brand logo',
  };
  let images = [];
  function refreshImages() {
    images = [...page.querySelectorAll('img')];
    imageList.length = 1;
    for (const [index, img] of images.entries()) {
      const label = Object.keys(imageLabels).find(name => img.classList.contains(name));
      imageList.add(new Option((imageLabels[label] || img.alt || `Image ${index + 1}`).slice(0, 80), index));
    }
    imageList.value = '';
  }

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
      if (on) el.setAttribute('contenteditable', 'plaintext-only'); else el.removeAttribute('contenteditable');
    }
    for (const d of page.querySelectorAll('details')) if (on) d.open = true;
    if (on) {
      accent.value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ff6a2b';
      refreshImages();
      say('Click text to edit it. Click a photo or use Replace image.');
    } else {
      blockBar.hidden = true;
      linkBox.hidden = true;
    }
  }

  // Links and buttons don't navigate while editing; clicking a photo replaces it.
  let imgTarget = null;
  function chooseImage(img) {
    if (!img || replacing || (use && !assets)) return;
    imgTarget = img;
    picker.value = '';
    picker.click();
  }

  imageList.addEventListener('change', () => {
    if (imageList.value !== '') chooseImage(images[Number(imageList.value)]);
    imageList.value = '';
  });

  page.addEventListener('click', (e) => {
    if (!editing) return;
    const a = e.target.closest('a');
    if (a) { e.preventDefault(); e.stopPropagation(); showLink(a); }
    if (e.target.closest('summary')) e.preventDefault();
    // The hero photo sits behind the words, so a click on the hero's empty space means it.
    const img = e.target.closest('img') || (e.target.matches('.hero, .hero-in') ? page.querySelector('.hero-bg') : null);
    if (img && !e.target.closest(DRAG)) chooseImage(img);
  }, true);

  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    if (!file || !imgTarget || replacing) return;
    if (file.size > 20 * 1024 * 1024) { say('Pick an image under 20 MB.'); return; }
    const img = imgTarget;
    replacing = true;
    say('Opening image…');
    try {
      const src = assets ? '/_blob/' + (await assets.upload(file)).id : await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      if (!assets && !src.startsWith('data:image/')) throw new Error('Image required');
      const decoded = new Image();
      decoded.src = src;
      await decoded.decode();
      if (!editing || !page.contains(img)) return;
      img.removeAttribute('srcset');
      img.setAttribute('width', decoded.naturalWidth);
      img.setAttribute('height', decoded.naturalHeight);
      img.src = src;
      markDirty();
      say('Image replaced. Save to keep it.');
    } catch (err) {
      say(err?.code === 'too_large' ? 'Pick an image under 20 MB.' : 'Could not open that image. Try another file.');
    } finally {
      replacing = false;
    }
  });

  page.addEventListener('input', () => { if (editing) markDirty(); });

  // Link box follows the focused link or button.
  let linkTarget = null;
  function showLink(a) {
    linkTarget = a;
    hrefInput.value = a.getAttribute('href') || '';
    const r = a.getBoundingClientRect();
    linkBox.hidden = false;
    linkBox.style.left = Math.max(8, Math.min(r.left, innerWidth - 320)) + 'px';
    linkBox.style.top = Math.max(8, Math.min(r.bottom + 6, innerHeight - 52)) + 'px';
  }
  page.addEventListener('focusin', (e) => {
    const a = e.target.closest('a');
    if (editing && a) showLink(a);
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
    refreshImages();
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
        t.setAttribute('contenteditable', 'plaintext-only');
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
    st.textContent = `:root { --accent: ${accent.value}; --accent-fill: color-mix(in srgb, ${accent.value} 82%, #141416); }`;
    markDirty();
  });

  // ---------- save ----------
  function cleanContent() {
    const c = page.cloneNode(true);
    for (const track of c.querySelectorAll('.ticker-track')) track.style.removeProperty('transform');
    for (const el of c.querySelectorAll('[contenteditable]')) el.removeAttribute('contenteditable');
    for (const el of c.querySelectorAll('.is-yours')) el.classList.remove('is-yours');
    for (const el of c.querySelectorAll('[class=""]')) el.removeAttribute('class');
    for (const el of c.querySelectorAll('[data-count]')) el.textContent = el.dataset.count = el.textContent.trim();
    for (const d of c.querySelectorAll('details[open]')) d.removeAttribute('open');
    for (const el of c.querySelectorAll('[data-rv]')) el.removeAttribute('data-rv');
    return c.innerHTML.trim() + '\n';
  }

  async function save() {
    if (saving || replacing) return;
    saving = true;
    say('Saving…');
    try {
      const content = cleanContent();
      if (artifact) await artifact.publish({ 'content.html': { content, contentType: 'text/html' } });
      else await draft('readwrite', store => store.put(content, 'page'));
      dirty = false;
      if (!artifact) { location.reload(); return; }
      say('Saved');
      setEditing(false);
    } catch (err) {
      const c = err?.code;
      if (c === 'conflict') say('Someone else saved first. The page is reloading with their version.');
      else if (c === 'not_writer' || c === 'not_granted') { setEditing(false); bar.remove(); }
      else if (c === 'capability_disabled') say('Saving isn\'t available here. Open the page on claude.ai to save.');
      else if (c === 'rate_limited') say('Too many saves at once. Wait a moment, then save again.');
      else say('The page didn\'t save. Check browser storage and try again.');
    } finally {
      saving = false;
    }
  }

  bar.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'edit') setEditing(true);
    if (act === 'save') save();
    if (act === 'discard') { dirty = false; location.reload(); }
  });

  addEventListener('beforeunload', (event) => {
    if (dirty) { event.preventDefault(); event.returnValue = ''; }
  });

  // ---------- start ----------
  load().then(async (loaded) => {
    if (!loaded) return;
    if (!use) { document.body.append(bar, blockBar, linkBox, picker); return; }
    const [a, s, u] = await Promise.all([use('artifact'), use('assets'), use('user')]);
    artifact = a; assets = s;
    if (!artifact) return;
    imageList.disabled = !assets;
    const canEdit = u ? await u.canEdit().catch(() => true) : true;
    if (!canEdit) return;
    document.body.append(bar, blockBar, linkBox, picker);
  });
})();
