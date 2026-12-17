// ---------------------------------------------------------------------------
// photo-coach.js - the photo coach (v238, Tal's to-do list 2.7).
//
// PURPOSE   "This photo is blurry / too dark" before you leave the property,
//           not when the office opens the report. Right after a photo is
//           taken on the inspection screen (walk, "What's in this photo?",
//           the front photo) or in a report's photo box, the phone looks at
//           it and, only when it looks blurry, too dark or washed out, says
//           so in one small line under it: Retake or Keep it. Before
//           signing, the photos it flagged that nobody answered are listed
//           once, each a tap away.
// RULES     It ADVISES. It never blocks finishing, signing or sending (the
//           photos a report must have are decided where they always were),
//           never deletes or changes a photo by itself (Retake replaces the
//           photo only when the person has tapped Retake and the new photo
//           has landed), never asks for a photo of anything, and adds
//           nothing to the report or its PDF. Nothing leaves the phone: the
//           check is pixel maths on a small copy of the photo, so it works
//           with no signal, costs nothing and takes a moment. No AI.
// HOW       measure(): the photo drawn at most 640 px on its long side
//           (decoding is the only real cost; an old phone does this in well
//           under a tenth of a second), then its brightness (luminance
//           percentiles) and sharpness: on the strongest 10% of edges, the
//           second derivative over the first, across and down, the softer of
//           the two (a shake smears one way), with the photo's grain taken
//           off. That ratio is the width of an edge, whatever the light or
//           the contrast, so a dark subfloor lit by a flash is judged the
//           same as a sunny wall. judge() turns the numbers into 'dark' |
//           'bright' | 'blurry' | null.
//           Thresholds (LIMITS) were set on 266 real inspection photos
//           (Tal's Formitize trial, Oct 2026, and Commons photos) and set
//           again in the v238 review for shake, noise and torch light (the
//           figures are with LIMITS). None of the real ones was dark: a
//           phone's own exposure sees to that, so "too dark" is kept for a
//           photo where even its lit part is dim (a roof void lit by a torch
//           or a flash, black around a bright patch, passes).
//           What was flagged, and whether the person answered, is kept on
//           this phone (localStorage, per job: photo ids and a word, no
//           client details) and nowhere else.
// SWITCH    On unless the owner switches it off in Settings ("Photo coach").
//           Kept in the business's list of parts switched off
//           (organisations.parts_off, migration 049) as 'photoCoach', so no
//           new column: an app from v225 on keeps ids it does not know.
// EXPOSES   window.PhotoCoach = { LIMITS, OFF_ID, HOLD_MS, measure, judge, check,
//           isOn, words, note, answer, forget, flagged, open, strip, card,
//           dropCard, settingsSection, partsOffWith }
// TESTS     tests/run-tests.js - "(v238 photo coach ...)" and "(v238 review ...)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const OFF_ID = 'photoCoach';
  const EDGE = 640;
  const LIMITS = {
    // Too dark: judged on the lit part (v238 review R3-238-2). Even the
    // brightest 1% is dim, or less than 2% of the photo has any light. A
    // roof void lit by a torch is mostly black and was flagged before;
    // its lit patch is bright, so it passes now. Set on the 266 real
    // photos darkened (at 30% of their light every one is flagged, at 45%
    // none) and on 32 of them lit like a torch in the dark (none flagged:
    // the dimmest lit one's brightest 1% was 110).
    darkP99: 80,
    darkP98: 50,
    // Washed out: much of it burnt to white, or nothing in it dark at all.
    brightClipShare: 0.4,
    brightP5: 235,
    // Blurry: edge sharpness (the softer way) under this. Set again in the
    // v238 review (R1-3) on the 266 real photos (245 Formitize, 21
    // Commons), stored as a phone stores them (2048 px, JPEG): it flags the
    // two that were flagged before (a blurry photo of a screen, a
    // placeholder) and none of the rest (the next lowest 0.265). Blurred by
    // 0.2% of their width, 83% are flagged; 0.3%, 99%. A sideways or
    // up-and-down shake of 1% (20 px), 93-95% (it was 7%). Blurred 0.3%
    // with sensor noise (sigma 6 or 12), every one (it was 56% and 1%).
    // Sharp with heavy noise (sigma 12): 4 of 266 flagged, 2 of them the
    // two above.
    blurRatio: 0.25,
    // Too flat or too few edges to tell (a bare wall): not judged.
    minSpan: 24,
    minEdges: 200,
    // An edge is at least this steep (in the photo's own 0-255 range, over
    // two pixels), so the steps of a smooth patch (a JPEG's blocks, sky)
    // are not taken for sharp edges.
    edgeFloor: 12,
    // A photo with plenty of contrast and not one edge that steep: blurry.
    softSpan: 60,
  };

  // ---------- measuring (on the phone) ----------

  function canvasOf(w, h) {
    if (typeof OffscreenCanvas === 'function') {
      try { return new OffscreenCanvas(w, h); } catch (e) { /* fall through */ }
    }
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  // The numbers for one photo, or null when it cannot be read. `source` is
  // a Blob, or anything drawImage takes (the tests pass a canvas).
  async function measure(source) {
    let bmp = null;
    try {
      let img = source;
      if (source && typeof Blob !== 'undefined' && source instanceof Blob) {
        bmp = await createImageBitmap(source);
        img = bmp;
      }
      const W = img && (img.width || img.naturalWidth);
      const H = img && (img.height || img.naturalHeight);
      if (!W || !H) return null;
      const k = Math.min(1, EDGE / Math.max(W, H));
      const w = Math.max(1, Math.round(W * k));
      const h = Math.max(1, Math.round(H * k));
      if (w < 32 || h < 32) return null;
      const c = canvasOf(w, h);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingQuality = 'medium';
      ctx.drawImage(img, 0, 0, w, h);
      return numbers(ctx.getImageData(0, 0, w, h).data, w, h);
    } catch (e) {
      return null;
    } finally {
      if (bmp && bmp.close) bmp.close();
    }
  }

  function numbers(data, w, h) {
    const n = w * h;
    const y = new Uint8ClampedArray(n);
    const hist = new Uint32Array(256);
    let sum = 0;
    let clipHi = 0;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const v = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
      y[i] = v;
      hist[v]++;
      sum += v;
      if (v >= 250) clipHi++;
    }
    const pct = (p) => {
      const t = p * n;
      let c = 0;
      for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= t) return v; }
      return 255;
    };
    const p1 = pct(0.01), p5 = pct(0.05), p50 = pct(0.5), p95 = pct(0.95), p98 = pct(0.98), p99 = pct(0.99);
    const span = Math.max(1, p99 - p1);
    // Stretched to the photo's own range, so a dim photo's edges count.
    const s = new Float32Array(n);
    const f = 255 / span;
    for (let i = 0; i < n; i++) { const v = (y[i] - p1) * f; s[i] = v < 0 ? 0 : v > 255 ? 255 : v; }
    // Pass 1: how strong the strongest 10% of edges are.
    const gHist = new Uint32Array(512);
    let nonzero = 0;
    for (let r = 1; r < h - 1; r++) {
      for (let c = 1, i = r * w + 1; c < w - 1; c++, i++) {
        const g = Math.abs(s[i + 1] - s[i - 1]) + Math.abs(s[i + w] - s[i - w]);
        if (g > 0) { gHist[Math.min(511, g | 0)]++; nonzero++; }
      }
    }
    let gT = 1;
    { const t = nonzero * 0.9; let cum = 0; for (let b = 0; b < 512; b++) { cum += gHist[b]; if (cum >= t) { gT = Math.max(1, b); break; } } }
    gT = Math.max(gT, LIMITS.edgeFloor);
    // How many steep edges it has (a bare wall has few: not judged).
    let edges = 0;
    for (let r = 1; r < h - 1; r++) {
      for (let c = 1, i = r * w + 1; c < w - 1; c++, i++) {
        if (Math.abs(s[i + 1] - s[i - 1]) + Math.abs(s[i + w] - s[i - w]) >= gT) edges++;
      }
    }
    // Sharpness across and down, and the softer of the two counts (v238
    // review R1-3): a camera shake smears one way only, and the edges
    // across it stayed sharp and passed the photo.
    const across = sharpness(s, w, h, 1, w);
    const down = sharpness(s, w, h, w, 1);
    return {
      w, h,
      mean: Math.round(sum / n),
      p1, p5, p50, p95, p98, p99, span,
      clipHi: Math.round((clipHi / n) * 1000) / 1000,
      sharp: Math.round(Math.min(across, down) * 1000) / 1000,
      edges,
    };
  }

  // Sharpness one way (`step` 1: across, w: down): on the strongest 10% of
  // edges that way, how sudden they are (the second derivative over the
  // first, root mean square). Each pixel is first averaged with its two
  // neighbours the other way, and the photo's grain is measured in its
  // flatter half and taken off (as a square), so sensor noise in a dim
  // subfloor no longer makes a blurred photo read as sharp (R1-3).
  function sharpness(s, w, h, step, perp) {
    const n = w * h;
    const t = new Float32Array(n);
    for (let r = 1; r < h - 1; r++) {
      for (let c = 1, i = r * w + 1; c < w - 1; c++, i++) t[i] = (s[i - perp] + 2 * s[i] + s[i + perp]) * 0.25;
    }
    const gHist = new Uint32Array(256);
    let all = 0;
    for (let r = 2; r < h - 2; r++) {
      for (let c = 2, i = r * w + 2; c < w - 2; c++, i++) { gHist[Math.min(255, Math.abs(t[i + step] - t[i - step]) | 0)]++; all++; }
    }
    const at = (p) => { const k = all * p; let cum = 0; for (let b = 0; b < 256; b++) { cum += gHist[b]; if (cum >= k) return b; } return 255; };
    const gT = Math.max(LIMITS.edgeFloor, at(0.9), 1);
    const flat = at(0.5) + 1;
    let e = 0, sumG = 0, sumL2 = 0, flatN = 0, flatL2 = 0;
    for (let r = 2; r < h - 2; r++) {
      for (let c = 2, i = r * w + 2; c < w - 2; c++, i++) {
        const g = Math.abs(t[i + step] - t[i - step]);
        const d2 = t[i - step] + t[i + step] - 2 * t[i];
        if (g < flat) { flatL2 += d2 * d2; flatN++; }
        if (g < gT) continue;
        sumL2 += d2 * d2;
        sumG += g;
        e++;
      }
    }
    if (!e) return 1;
    const grain = flatL2 / Math.max(1, flatN);
    return Math.sqrt(Math.max(0, sumL2 / e - grain)) / Math.max(1e-6, sumG / e);
  }

  function judge(m) {
    if (!m) return null;
    const L = LIMITS;
    if (m.p99 < L.darkP99 || m.p98 < L.darkP98) return 'dark';
    if (m.clipHi > L.brightClipShare || m.p5 >= L.brightP5) return 'bright';
    if (m.span >= L.minSpan && m.edges >= L.minEdges && m.sharp < L.blurRatio) return 'blurry';
    if (m.span >= L.softSpan && m.edges < L.minEdges) return 'blurry';
    return null;
  }

  // ---------- the switch ----------

  function orgNow() { return window.Org && window.Org.get ? window.Org.get() : null; }
  function isOn(org) {
    const o = org || orgNow();
    return !(o && Array.isArray(o.partsOff) && o.partsOff.includes(OFF_ID));
  }
  // The business's list of parts switched off, with the coach on or off.
  function partsOffWith(list, on) {
    const base = (Array.isArray(list) ? list : []).filter((id) => typeof id === 'string' && id !== OFF_ID);
    return on ? base : base.concat(OFF_ID);
  }

  // Resolves { why, m } when the photo looks wrong, null when it is fine,
  // cannot be read, or the coach is off. Never throws.
  async function check(source) {
    if (!isOn()) return null;
    // The suite takes hundreds of drawn photos; only the coach's own tests
    // switch it on (as the house screen's do).
    if (window.IS_TEST && !window.PHOTO_COACH_IN_TEST) return null;
    const m = await measure(source);
    const why = judge(m);
    return why ? { why, m } : null;
  }

  const WORDS = { blurry: 'looks blurry', dark: 'looks too dark', bright: 'looks washed out' };
  function words(why) { return WORDS[why] || 'may need retaking'; }

  // ---------- what was flagged, on this phone ----------
  // { [photoId]: { w: why, a: '' | 'kept', t: when } } per job.

  const KEY = (jobId) => 'scope.photoCoach.' + jobId;
  function load(jobId) {
    if (!jobId) return {};
    try {
      const v = JSON.parse(localStorage.getItem(KEY(jobId)) || '{}');
      return v && typeof v === 'object' ? v : {};
    } catch (e) { return {}; }
  }
  function save(jobId, v) {
    if (!jobId) return;
    try {
      const ids = Object.keys(v);
      if (!ids.length) localStorage.removeItem(KEY(jobId));
      else localStorage.setItem(KEY(jobId), JSON.stringify(v));
    } catch (e) { /* private mode: the coach still speaks, it just forgets */ }
  }
  function note(jobId, id, why) {
    if (!jobId || !id || !WORDS[why]) return;
    const v = load(jobId);
    v[id] = { w: why, a: '', t: Date.now() };
    // A job never needs more than this: the oldest go first.
    const ids = Object.keys(v).sort((a, b) => (v[a].t || 0) - (v[b].t || 0));
    while (ids.length > 60) delete v[ids.shift()];
    save(jobId, v);
  }
  function answer(jobId, id, how) {
    const v = load(jobId);
    if (!v[id]) return;
    v[id].a = how === 'kept' ? 'kept' : '';
    save(jobId, v);
  }
  function forget(jobId, id) {
    const v = load(jobId);
    if (!v[id]) return;
    delete v[id];
    save(jobId, v);
  }
  function flagged(jobId, id) { const e = load(jobId)[id]; return e ? e.w : null; }
  // Flagged and not answered, among the photos still on the job (a list of
  // ids; a photo deleted since is forgotten). Oldest first.
  function open(jobId, stillThere) {
    const v = load(jobId);
    const keep = stillThere ? new Set(stillThere) : null;
    let changed = false;
    const out = [];
    for (const id of Object.keys(v)) {
      if (keep && !keep.has(id)) { delete v[id]; changed = true; continue; }
      if (!v[id].a) out.push({ id, why: v[id].w, at: v[id].t || 0 });
    }
    if (changed) save(jobId, v);
    return out.sort((a, b) => a.at - b.at);
  }

  // ---------- the line under a photo ----------
  // strip({ why, label, onRetake, onKeep, id }) -> element. One tap of
  // either button answers it: the line becomes a short word in the same
  // space for HOLD_MS, then goes, so a second tap lands on nothing.
  const HOLD_MS = 700;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function strip({ why, label, onRetake, onKeep, id }) {
    const box = el('div', 'photo-coach');
    box.setAttribute('role', 'status');
    if (id) box.dataset.coachFor = id;
    box.dataset.coach = why;
    const say = el('p', 'photo-coach-text');
    say.appendChild(el('strong', null, (label ? label + ': this photo ' : 'This photo ') + words(why) + '.'));
    say.appendChild(document.createTextNode(onRetake ? ' Retake replaces it.' : ''));
    box.appendChild(say);
    const row = el('div', 'photo-coach-actions');
    let used = false;
    // v238 review (R3-238-1): the line keeps its place for a moment after
    // the tap, as a short word of the same height, then goes. Taken away at
    // once, what was below slid up under the finger, and the second tap of
    // a double tap landed there ("Rest are OK" marked a whole area OK).
    const go = (fn, said) => (e) => {
      if (used) return;
      used = true;
      const tall = box.getBoundingClientRect().height;
      if (tall) box.style.minHeight = tall + 'px';
      box.classList.add('photo-coach-done');
      box.dataset.coachDone = '1';
      box.replaceChildren(el('p', 'photo-coach-text', said));
      setTimeout(() => box.remove(), HOLD_MS);
      try { fn && fn(e); } catch (err) { console.warn('[photo coach]', err && err.message); }
    };
    if (onRetake) {
      const r = el('button', 'btn btn-primary photo-coach-retake', 'Retake');
      r.type = 'button';
      r.dataset.coachAction = 'retake';
      r.addEventListener('click', go(onRetake, 'Opening the camera…'));
      row.appendChild(r);
    }
    const k = el('button', 'btn btn-secondary photo-coach-keep', 'Keep it');
    k.type = 'button';
    k.dataset.coachAction = 'keep';
    k.addEventListener('click', go(onKeep, 'Kept.'));
    row.appendChild(k);
    box.appendChild(row);
    return box;
  }

  // ---------- "Photos to look at", before signing ----------
  // card(jobId, { id, onLook(captureId), onRetake(captureId), onDone() })
  // resolves the card, or null when there is nothing to say. The photos
  // the coach flagged on this job that nobody answered (a "Keep it" is an
  // answer, and is not asked again), each a tap to look at and a Retake.
  // Advice: it says so, and nothing about it is required.
  async function card(jobId, { id, onLook, onRetake, onDone } = {}) {
    if (!jobId || !isOn() || !window.DB || !window.DB.getCaptures) return null;
    let caps = null;
    try { caps = await window.DB.getCaptures(jobId); } catch (e) { caps = null; }
    if (!caps) return null;
    const byId = new Map(caps.map((c) => [c.id, c]));
    // A photo just deleted (its Undo bar still up) is left off, not forgotten.
    const hidden = (cid) => !!(window.UndoDelete && window.UndoDelete.hides && window.UndoDelete.hides('capture', cid));
    const list = open(jobId, caps.map((c) => c.id)).filter((item) => !hidden(item.id));
    if (!list.length) return null;
    // What each row is called. Two the same ("Photo", "Photo") get the time
    // each was taken, and a number if that is the same too (v238 review
    // R3-238-7), so big text and a small picture still tell them apart.
    const baseName = (c) => (c && c.isFrontElevation ? 'Front photo' : String((c && c.zone) || 'Photo'));
    const timeOf = (c) => {
      const t = c && c.createdAt ? new Date(c.createdAt) : null;
      return t && !isNaN(t) ? t.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }) : '';
    };
    const names = list.map((item) => baseName(byId.get(item.id)));
    const named = list.map((item, i) => {
      if (names.filter((x) => x === names[i]).length < 2) return names[i];
      const at = timeOf(byId.get(item.id));
      return at ? `${names[i]}, ${at}` : names[i];
    });
    const shown = named.map((name, i) => {
      const same = named.filter((x) => x === name);
      if (same.length < 2) return name;
      return `${name} (${named.slice(0, i + 1).filter((x) => x === name).length})`;
    });
    const box = el('section', 'card photo-coach-card');
    if (id) box.id = id;
    box.appendChild(el('h2', 'photo-coach-card-title', list.length === 1 ? 'A photo to look at' : `${list.length} photos to look at`));
    box.appendChild(el('p', 'photo-coach-card-hint', 'Flagged on this device: these may be blurry or too dark. Your call: nothing here stops you signing.'));
    const urls = [];
    const ul = el('ul', 'photo-coach-list');
    list.forEach((item, rowAt) => {
      const c = byId.get(item.id);
      const li = el('li', 'photo-coach-item');
      li.dataset.coachPhoto = item.id;
      const look = el('button', 'photo-coach-look');
      look.type = 'button';
      if (c && c.photoBlob) {
        const img = document.createElement('img');
        const u = URL.createObjectURL(c.photoBlob);
        urls.push(u);
        img.src = u;
        img.alt = '';
        look.appendChild(img);
      }
      const where = shown[rowAt];
      look.appendChild(el('span', 'photo-coach-look-words', `${where}: ${words(item.why)}`));
      look.setAttribute('aria-label', `Look at the photo: ${where}, ${words(item.why)}`);
      look.addEventListener('click', () => { if (onLook) onLook(item.id); });
      li.appendChild(look);
      if (onRetake) {
        const r = el('button', 'btn btn-outline photo-coach-retake', 'Retake');
        r.type = 'button';
        r.addEventListener('click', () => {
          if (r.disabled) return;
          r.disabled = true;
          Promise.resolve(onRetake(item.id)).finally(() => { r.disabled = false; });
        });
        li.appendChild(r);
      }
      ul.appendChild(li);
    });
    box.appendChild(ul);
    const fine = el('button', 'btn btn-secondary full photo-coach-allfine', list.length === 1 ? 'It’s fine' : 'They’re all fine');
    fine.type = 'button';
    let fineDone = false;
    fine.addEventListener('click', () => {
      if (fineDone) return;
      fineDone = true;
      for (const item of list) answer(jobId, item.id, 'kept');
      // As the line does (R3-238-1): the card keeps its place for a moment,
      // so a double tap does not land on Sign, or the tick, moved up under it.
      const tall = box.getBoundingClientRect().height;
      if (tall) box.style.minHeight = tall + 'px';
      box.classList.add('photo-coach-done');
      box.replaceChildren(el('p', 'photo-coach-card-hint', 'Kept as they are.'));
      setTimeout(() => dropCard(box), HOLD_MS);
      if (onDone) onDone();
    });
    box.appendChild(fine);
    box.__photoCoachUrls = urls;
    return box;
  }
  // Takes a card off the page, and its pictures out of memory.
  function dropCard(node) {
    if (!node) return;
    for (const u of node.__photoCoachUrls || []) URL.revokeObjectURL(u);
    node.remove();
  }

  // ---------- Settings ----------
  function settingsSection() {
    const node = el('div', 'photo-coach-settings');
    node.appendChild(el('h3', 'business-subhead', 'Photo coach'));
    const row = el('label', 'parts-row');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.id = 'photo-coach-on';
    box.checked = isOn();
    const wordsEl = el('span', 'parts-words');
    wordsEl.appendChild(el('strong', null, 'Say when a photo looks blurry or too dark'));
    wordsEl.appendChild(el('span', 'parts-blurb', 'Straight after a photo is taken, the phone checks it and offers Retake or Keep it. '
      + 'It never stops anyone finishing or signing, works with no signal and sends nothing anywhere: what it flags stays on the phone that took the photo, so the office does not see it. For everyone in the business.'));
    row.append(box, wordsEl);
    node.appendChild(row);
    return { node, value: () => box.checked };
  }

  window.PhotoCoach = {
    LIMITS, OFF_ID, HOLD_MS, measure, judge, check, isOn, words,
    note, answer, forget, flagged, open, strip, card, dropCard, settingsSection, partsOffWith,
  };
})();
