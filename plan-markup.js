// ===========================================================================
// plan-markup.js - the builder's plan, marked up (v243).
//
// WHY. Tal's list, item 1.12: "Plan markup: open a builder's PDF plan, draw
// the termite barrier, add measurements, attach to the certificate" (AVRO
// has it; pre-construction work). On a new build the builder sends a plan.
// The technician marks where the barrier went on it, and that marked-up
// plan goes on the Certificate of Installation as its diagram (AS 3660.1
// cl 5.9 (d): a diagram showing where the system components are).
//
// WHERE. One question on the certificate's System Diagram page
// (termite-management-schemas.js: builderPlan, type 'planMarkup', with its
// data in builderPlanData). It is a report answer like any other, so the
// rules a certificate already has are the rules it gets:
//   - stored and synced exactly like a report photo: the value is a list of
//     { id, blob } (sync.js uploads each to the job's own folder in the
//     business's bucket, keeps { id, path }, and brings it down on another
//     phone). Nothing new on the server, no new table, no migration.
//   - on a signed certificate a change is an amendment: the page's Save asks
//     for the reason and records it (report.js commitSection), and the
//     frozen copy of each signed version is made as for any amendment.
//   - it is never sent anywhere by itself: it prints in the certificate PDF,
//     which a person sends as today.
//
// WHAT IS KEPT.
//   builderPlan      [{ id: 'pln-o-...', blob }, { id: 'pln-m-...', blob }]
//                    the plan as added (a photo, or the chosen page of a
//                    PDF drawn as a picture), never drawn on; and the
//                    marked-up copy, a separate picture made on Save (a new
//                    id each time, so a stored file is never overwritten).
//   builderPlanData  JSON: which entry is which, the page, the marks (in the
//                    plan picture's own pixels) so they can be changed
//                    before signing, the scale, who marked it up and when.
//
// HONEST MEASUREMENTS. A length is worked out only from a scale the
// technician set (two ends of a dimension printed on the plan, and its
// length typed). The marked-up copy says so on it: "Scale set by technician
// from a 10.0 m dimension on the plan. Lengths are approximate, not
// surveyed." With no scale set, no length is shown at all.
//
// PDF. Read with Mozilla's pdf.js (vendor/pdfjs, pdfjs-dist 6.5.438, legacy
// build), loaded only when a PDF is chosen, never on start. Only the chosen
// page is drawn, at most 3000 pixels on its long side, and a file over
// 30 MB is refused. The PDF itself is not kept: the page, as a picture, is.
// v243 review: scanned pictures (CCITT, JBIG2, JPEG 2000) are decoded by
// pdf.js's own JavaScript decoders vendored beside it, and a page with a
// picture that still cannot be shown is refused, not shown blank; more than
// 200 pages is refused; opening has a Cancel and a 45-second limit.
// v244: the PDF is opened and drawn in a worker (plan-pdf-worker.js), so a
// page that takes long to draw never freezes the app and Cancel and the
// limit really work; on the page itself only where a worker cannot draw
// (window.PLAN_PDF_ON_PAGE says so for the suite).
//
// EXPOSES  window.PlanMarkup = { render, forPrint, summarise, planFromFile,
//          flatten, samplePlanBlob, lengthsOf, MAX_FILE_BYTES, MAX_EDGE }
// DEPENDS  Common (toast, askPrompt, askConfirm, fmtDay), DB.uid.
// TESTS    tests/run-tests.js "(v243 plan markup ...)".
// ===========================================================================
(() => {
  'use strict';

  const { toast, askPrompt, askConfirm, fmtDay } = window.Common;

  const MAX_FILE_BYTES = 30 * 1024 * 1024;
  const MAX_EDGE = 3000;
  const QUALITY = 0.88;
  const THUMB_PAGES = 30;
  // v244 review (R2-244-1): how near (screen px) a double tap's first tap
  // must be to the corner before it to count as on top of it.
  const ON_CORNER = 10;
  const ORIG = 'pln-o-';
  const MARK = 'pln-m-';
  const PDFJS_DIR = 'vendor/pdfjs/';
  const PDFJS_SRC = `${PDFJS_DIR}pdf.min.js`;
  const PDFJS_WORKER = `${PDFJS_DIR}pdf.worker.min.js`;
  // v244 fix M7: where a PDF is opened and drawn, off the screen's thread.
  const PLAN_WORKER = 'plan-pdf-worker.js';
  const COLOUR = {
    barrier: '#d0021b', measure: '#1565c0', scale: '#2e7d32',
    labelBg: '#fff59d', labelInk: '#111111', point: '#ff6f00',
  };
  const LABEL_MAX = 60;

  const uid = () => (window.DB && window.DB.uid ? window.DB.uid() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
  const said = (msg) => { const e = new Error(msg); e.userMessage = msg; return e; };

  // ---------- numbers ----------
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function polyLen(pts) {
    let n = 0;
    for (let i = 1; i < (pts || []).length; i++) n += dist(pts[i - 1], pts[i]);
    return n;
  }
  function metresPerPx(scale) {
    if (!scale || !(scale.m > 0)) return 0;
    const d = dist(scale.a, scale.b);
    return d > 0 ? scale.m / d : 0;
  }
  const fmtM = (m) => `${m >= 100 ? Math.round(m) : m.toFixed(1)} m`;
  // v243 review (R1-5): the scale's own length as the technician typed it
  // (kept to 3 decimals): 2.45 m stays 2.45, 10 shows as 10.0. Never
  // rounded to a figure that is not on the plan.
  const fmtScaleM = (m) => {
    const t = (Math.round(Number(m) * 1000) / 1000).toFixed(3).replace(/0+$/, '');
    return `${t.endsWith('.') ? `${t}0` : t} m`;
  };
  const emptyMarks = () => ({ lines: [], labels: [], measures: [], scale: null });
  const markCount = (m) => (m ? (m.lines || []).length + (m.labels || []).length + (m.measures || []).length + (m.scale ? 1 : 0) : 0);
  // v243 review (R1-4): what makes the plan a diagram of the system: a
  // barrier line or a label on it. A scale or a measurement alone does not
  // show where anything is.
  const showsWhere = (m) => !!m && ((m.lines || []).length + (m.labels || []).length) > 0;

  // A length as fmtM shows it, as a number: whole metres from 100 m, else
  // to a tenth.
  const shownM = (m) => (m >= 100 ? Math.round(m) : Number(m.toFixed(1)));
  // What each line and measurement comes to, in metres (0 with no scale).
  // v244 fix L3/L4: the barrier's total is the sum of the line lengths as
  // each is printed beside its line, so the figures on the plan add up to
  // the total under it; barrierText is that total in words, the one
  // figure the hint, the plan's key, the caption and the certificate use.
  function lengthsOf(marks) {
    const k = metresPerPx(marks && marks.scale);
    const lines = ((marks && marks.lines) || []).map((l) => polyLen(l.pts) * k);
    const measures = ((marks && marks.measures) || []).map((x) => dist(x.a, x.b) * k);
    const shown = lines.map(shownM);
    const barrierTotal = Math.round(shown.reduce((a, b) => a + b, 0) * 10) / 10;
    const barrierText = shown.length && shown.every((v) => v >= 100) ? `${Math.round(barrierTotal)} m` : `${barrierTotal.toFixed(1)} m`;
    return { scaled: k > 0, lines, measures, barrierTotal, barrierText };
  }

  // The words printed on the plan and under it in the PDF.
  function scaleNote(marks) {
    const s = marks && marks.scale;
    return s && s.m > 0
      ? `Scale set by technician from a ${fmtScaleM(s.m)} dimension on the plan. Lengths are approximate, not surveyed.`
      : 'No scale set: the lines show where, not how long.';
  }

  function parseData(str) {
    if (!str || typeof str !== 'string') return null;
    try {
      const d = JSON.parse(str);
      return d && d.plan === 1 ? d : null;
    } catch (e) { return null; }
  }
  const marksOf = (d) => ({
    lines: Array.isArray(d && d.lines) ? d.lines : [],
    labels: Array.isArray(d && d.labels) ? d.labels : [],
    measures: Array.isArray(d && d.measures) ? d.measures : [],
    scale: d && d.scale && d.scale.m > 0 ? d.scale : null,
  });

  // ---------- pictures ----------
  function loadImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('could not decode')); };
      img.src = url;
    });
  }
  const toJpeg = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY));

  // A photo or picture of the plan, on white (a PNG with a see-through
  // background would otherwise turn black as a JPEG), at most MAX_EDGE.
  async function imagePlan(file) {
    let img;
    try { img = await loadImage(file); } catch (e) { img = null; }
    if (!img || !img.naturalWidth || !img.naturalHeight) {
      throw said('Scope can\'t read that file as a plan. Choose a PDF, or a photo (JPG or PNG) of the plan.');
    }
    const k = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    const blob = await toJpeg(c);
    if (!blob || !blob.size) throw said('Scope could not make a copy of that plan on this phone. Try a smaller photo.');
    return { blob, w: c.width, h: c.height, from: 'image' };
  }

  // ---------- PDF (pdf.js, only when a PDF is chosen) ----------
  let pdfjsLoading = null;
  function loadPdfJs() {
    if (!pdfjsLoading) {
      const base = document.baseURI;
      pdfjsLoading = import(new URL(PDFJS_SRC, base).href).then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = new URL(PDFJS_WORKER, base).href;
        return lib;
      }).catch((e) => { pdfjsLoading = null; throw e; });
    }
    return pdfjsLoading;
  }

  // v243 review (R1-1): a picture on the page that pdf.js could not decode
  // (it only warns, and draws the page without it). Each image the page
  // drew is kept by pdf.js under an id with the page in it ("img_p2_1",
  // or "g_d0_img_p2_1" when shared); one it could not decode is kept as
  // null.
  function imageFailed(page, n) {
    const mine = new RegExp(`(^|_)img_p${n - 1}_\\d+$`);
    for (const store of [page.objs, page.commonObjs]) {
      if (!store || typeof store[Symbol.iterator] !== 'function') continue;
      try {
        for (const [id, data] of store) if (data === null && mine.test(String(id))) return true;
      } catch (e) { /* nothing to read */ }
    }
    return false;
  }

  // `hold.task` is the drawing under way, so it can be stopped (Cancel, the
  // time limit, or a thumbnail no longer needed).
  async function renderPage(doc, n, maxEdge, hold) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(maxEdge / Math.max(base.width, base.height), 8);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.floor(vp.width));
    c.height = Math.max(1, Math.floor(vp.height));
    if (hold && hold.stopped) throw new Error('stopped');
    const task = page.render({ canvas: c, viewport: vp, background: '#ffffff' });
    if (hold) hold.task = task;
    try { await task.promise; } finally { if (hold && hold.task === task) hold.task = null; }
    c.__imageFailed = imageFailed(page, n);
    try { page.cleanup(); } catch (e) { /* nothing to free */ }
    return c;
  }

  // v244 fix M7: the PDF opened and drawn in a worker of its own
  // (plan-pdf-worker.js). A page that takes a long time to draw (one huge
  // line) froze the whole app when drawn here: no tap worked, so Cancel and
  // the time limit never could. Stopping the drawing closes the worker (the
  // next page drawn opens the file again in a new one). Same shape as
  // mainDoc below: { numPages, render(n, maxEdge, hold), destroy() }.
  function workerDoc(file) {
    const abs = (p) => new URL(p, document.baseURI).href;
    let w = null;
    let opening = null;   // the open under way: one promise, shared
    let ended = false;    // destroy()ed: nothing more is drawn
    let seq = 0;
    const waits = new Map(); // id -> { resolve, reject }
    let onOpen = null;
    const stoppedError = () => { const e = new Error('stopped'); e.code = 'stopped'; return e; };
    const kill = () => {
      if (w) { try { w.terminate(); } catch (e) { /* already gone */ } }
      w = null;
      opening = null;
      if (onOpen) { const f = onOpen; onOpen = null; f.reject(stoppedError()); }
      for (const [, x] of waits) x.reject(stoppedError());
      waits.clear();
    };
    const open = () => {
      if (ended) return Promise.reject(stoppedError());
      if (opening) return opening;
      opening = new Promise((resolve, reject) => {
        onOpen = { resolve, reject };
        let me;
        try { me = new Worker(abs(PLAN_WORKER), { type: 'module' }); } catch (e) {
          onOpen = null;
          const u = new Error('unsupported'); u.code = 'unsupported';
          reject(u);
          return;
        }
        w = me;
        me.onmessage = (ev) => {
          const m = (ev && ev.data) || {};
          if (m.id != null) {
            const x = waits.get(m.id);
            if (!x) { if (m.bitmap && m.bitmap.close) m.bitmap.close(); return; }
            waits.delete(m.id);
            if (m.type === 'rendered') x.resolve(m);
            else { const e = new Error('draw'); e.code = 'draw'; x.reject(e); }
            return;
          }
          // v244 review (R1-M7-a): pdf.js is fetched; the open itself next.
          if (m.type === 'loaded') {
            const f = api.onLoaded;
            api.onLoaded = null;
            if (f && onOpen) f();
            return;
          }
          if (!onOpen) return;
          const f = onOpen; onOpen = null;
          if (m.type === 'opened') f.resolve(m.pages);
          else { const e = new Error(m.code || 'damaged'); e.code = m.code || 'damaged'; f.reject(e); }
        };
        // The worker itself could not start (an older browser): drawn on
        // the page instead. After it has opened, a draw that dies is a
        // page that could not be drawn.
        me.onerror = (ev) => {
          if (ev && ev.preventDefault) ev.preventDefault();
          if (onOpen) {
            const f = onOpen; onOpen = null;
            const u = new Error('unsupported'); u.code = 'unsupported';
            if (w === me) { try { me.terminate(); } catch (e) { /* gone */ } w = null; opening = null; }
            f.reject(u);
            return;
          }
          for (const [, x] of waits) { const e = new Error('draw'); e.code = 'draw'; x.reject(e); }
          waits.clear();
        };
        me.postMessage({ type: 'open', file, lib: abs(PDFJS_SRC), workerLib: abs(PDFJS_WORKER), wasmUrl: abs(PDFJS_DIR) });
      });
      return opening;
    };
    const api = {
      numPages: 0,
      onLoaded: null, // called once, when the worker has pdf.js (R1-M7-a)
      async open() { api.numPages = await open(); return api.numPages; },
      async render(n, maxEdge, hold) {
        if (hold && hold.stopped) throw stoppedError();
        await open();
        if (ended || (hold && hold.stopped)) throw stoppedError();
        const id = ++seq;
        const got = new Promise((resolve, reject) => { waits.set(id, { resolve, reject }); });
        const task = { cancel: () => kill() };
        if (hold) hold.task = task;
        w.postMessage({ type: 'render', id, n, maxEdge });
        let m;
        try { m = await got; } finally { if (hold && hold.task === task) hold.task = null; }
        const c = document.createElement('canvas');
        c.width = m.w;
        c.height = m.h;
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(m.bitmap, 0, 0);
        try { m.bitmap.close(); } catch (e) { /* freed */ }
        c.__imageFailed = !!m.imageFailed;
        return c;
      },
      destroy() { ended = true; kill(); },
    };
    return api;
  }
  // The same, drawn here on the page (before v244, and where a worker
  // cannot draw).
  const mainDoc = (doc) => ({
    numPages: doc.numPages,
    render: (n, maxEdge, hold) => renderPage(doc, n, maxEdge, hold),
    destroy() {},
  });
  const canUseWorker = () => typeof Worker === 'function' && typeof OffscreenCanvas === 'function'
    && typeof createImageBitmap === 'function' && !window.PLAN_PDF_ON_PAGE;

  async function isPdf(file) {
    try {
      const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
      return String.fromCharCode.apply(null, head) === '%PDF-';
    } catch (e) { return false; }
  }

  // v243 review (R2-1, R2-2): a PDF with more pages than any set of plans
  // (a page list that repeats one page can claim millions) is refused before
  // a list is drawn, and opening one page has a time limit and a Cancel.
  const MAX_PAGES = 200;
  const OPEN_LIMIT_MS = 45000;
  const TOO_DETAILED = 'That plan is too detailed to open on this phone. Take a photo of it instead.';
  const LOCKED = 'That PDF is locked with a password, so Scope can\'t open it. Take a photo of the plan instead.';
  const DAMAGED = 'Scope couldn\'t open that PDF. It may be damaged. Take a photo of the plan instead.';

  // opts: { signal (an AbortSignal: Cancel), limitMs }. Resolves null when
  // cancelled or no page was chosen.
  async function pdfPlan(file, choose, opts) {
    const o = opts || {};
    const signal = o.signal || null;
    const limitMs = o.limitMs > 0 ? o.limitMs : OPEN_LIMIT_MS;
    if (signal && signal.aborted) return null;
    let doc;
    let task = null;
    let viaWorker = null;
    const hold = { task: null };
    let stopped = '';   // 'cancel' or 'time'
    let timer = null;
    // The file is closed after (its worker too): the loading task is what
    // pdf.js closes, not the document.
    const close = () => {
      try { if (task) task.destroy(); } catch (e) { /* already closed */ }
      try { if (viaWorker) viaWorker.destroy(); } catch (e) { /* already closed */ }
    };
    const stop = (why) => {
      if (stopped) return;
      stopped = why;
      hold.stopped = true;
      try { if (hold.task) hold.task.cancel(); } catch (e) { /* already done */ }
      close();
    };
    const limit = () => { clearTimeout(timer); timer = setTimeout(() => stop('time'), limitMs); };
    const unlimit = () => { clearTimeout(timer); timer = null; };
    const onAbort = () => stop('cancel');
    if (signal) signal.addEventListener('abort', onAbort);
    // Stopped on purpose: Cancel is nothing; the time limit is said.
    const ifStopped = () => {
      if (stopped === 'time') throw said(TOO_DETAILED);
      return stopped === 'cancel';
    };
    // On the page itself (before v244, and where the worker can't).
    // Resolves null when stopped.
    // v244 review (R1-M7-a): fetching pdf.js (the first time, on weak
    // signal, slow) is never timed: only the opening and drawing are.
    const openOnPage = async () => {
      let lib;
      unlimit();
      try { lib = await loadPdfJs(); } catch (e) {
        if (ifStopped()) return null;
        throw said('Opening a PDF needs signal the first time, to fetch the PDF reader. Try again with signal, or take a photo of the plan instead.');
      }
      if (ifStopped()) return null;
      limit();
      try {
        const data = new Uint8Array(await file.arrayBuffer());
        // The pictures a scanned plan is made of (CCITT fax, JBIG2, JPEG
        // 2000) are decoded by pdf.js's own JavaScript decoders, vendored
        // beside it (wasmUrl). No WebAssembly: the app's security policy
        // allows none, and the JavaScript ones need nothing extra.
        task = lib.getDocument({
          data, isEvalSupported: false, disableWorkerRendering: true, useWorkerFetch: false, enableXfa: false,
          useWasm: false, wasmUrl: new URL(PDFJS_DIR, document.baseURI).href,
        });
        return mainDoc(await task.promise);
      } catch (e) {
        if (ifStopped()) return null;
        if (e && e.name === 'PasswordException') throw said(LOCKED);
        throw said(DAMAGED);
      }
    };
    // v244 fix M7: the worker is done with; the page tries instead.
    const dropWorker = () => { if (viaWorker) viaWorker.destroy(); viaWorker = null; };
    try {
      // v244 fix M7: opened in a worker first. Anything but a password
      // (or a stop) the worker could not do is tried again on the page, as
      // before v244, so a browser short of something the worker needs
      // still opens every plan it opened before.
      // v244 review (R1-M7-a): the time limit starts once the worker has
      // pdf.js (Cancel works all the while).
      if (canUseWorker()) {
        viaWorker = workerDoc(file);
        viaWorker.onLoaded = () => { if (!stopped) limit(); };
        try { await viaWorker.open(); doc = viaWorker; } catch (e) {
          if (ifStopped()) return null;
          if (e && e.code === 'password') throw said(LOCKED);
          dropWorker();
        }
      }
      if (!doc) {
        doc = await openOnPage();
        if (!doc) return null;
      }
      unlimit();
      const pages = doc.numPages;
      if (!(pages >= 1)) throw said(DAMAGED);
      if (pages > MAX_PAGES) {
        throw said(`This PDF has ${pages} pages, more than Scope opens (${MAX_PAGES}). Save just the plan page as a PDF of its own, or take a photo of it.`);
      }
      const page = pages > 1 ? await choose(doc, pages) : 1;
      if (!page || ifStopped()) return null;
      limit();
      let c = null;
      try { c = await doc.render(page, MAX_EDGE, hold); } catch (e) {
        if (ifStopped()) return null;
        if (doc === viaWorker && e && e.code === 'draw') {
          dropWorker();
          const here = await openOnPage();
          if (!here) return null;
          try { c = await here.render(page, MAX_EDGE, hold); } catch (e2) {
            if (ifStopped()) return null;
            c = null;
          }
        }
        if (!c) throw said(`Scope couldn't draw page ${page} of that PDF. Try another page, or take a photo of the plan.`);
      }
      unlimit();
      if (ifStopped()) return null;
      if (c.__imageFailed) throw said('Part of this page could not be shown, so Scope did not open it. Take a photo of the plan instead.');
      const blob = await toJpeg(c);
      if (!blob || !blob.size) throw said('Scope could not make a copy of that page on this phone.');
      return { blob, w: c.width, h: c.height, from: 'pdf', page, pages };
    } finally {
      unlimit();
      if (signal) signal.removeEventListener('abort', onAbort);
      close();
    }
  }

  // Which page is the site plan: a page each, with a small picture of the
  // first THUMB_PAGES. Resolves the page number, or null for Cancel.
  function choosePage(doc, pages) {
    return new Promise((resolve) => {
      const old = document.getElementById('plan-pages-panel');
      if (old) old.remove();
      const panel = document.createElement('section');
      panel.id = 'plan-pages-panel';
      panel.className = 'modal plan-pages-panel';
      panel.__openedAt = Date.now();
      const bar = document.createElement('header');
      bar.className = 'topbar';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.id = 'plan-pages-cancel';
      cancel.className = 'btn btn-secondary plan-bar-btn';
      cancel.textContent = 'Cancel';
      const title = document.createElement('div');
      title.className = 'topbar-title';
      const h = document.createElement('h1');
      h.textContent = 'Which page is the plan?';
      const sub = document.createElement('span');
      sub.className = 'subtitle';
      sub.textContent = `This PDF has ${pages} pages. Tap the one to mark up.`;
      title.append(h, sub);
      bar.append(title, cancel);
      const list = document.createElement('div');
      list.className = 'content plan-pages-list';
      let done = false;
      // The small picture being drawn when a page is chosen (or Cancel) is
      // stopped (v243 review, R2-2), and the file is closed, or its big page
      // drawn, once it has stopped.
      let drawing = Promise.resolve();
      const hold = { task: null };
      const finish = (v) => {
        if (done) return;
        done = true;
        panel.remove();
        hold.stopped = true;
        try { if (hold.task) hold.task.cancel(); } catch (e) { /* already done */ }
        let sent = false;
        const send = () => { if (!sent) { sent = true; resolve(v); } };
        drawing.then(send, send);
        setTimeout(send, 1500); // never held up by a page that will not draw
      };
      panel.__back = () => finish(null);
      cancel.addEventListener('click', () => finish(null));
      const thumbs = [];
      for (let n = 1; n <= pages; n++) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'plan-page-choice';
        b.dataset.page = String(n);
        const pic = document.createElement('span');
        pic.className = 'plan-page-pic';
        const words = document.createElement('span');
        words.className = 'plan-page-words';
        words.textContent = `Page ${n}`;
        b.append(pic, words);
        b.addEventListener('click', () => finish(n));
        list.appendChild(b);
        if (n <= THUMB_PAGES) thumbs.push({ n, pic });
      }
      panel.append(bar, list);
      document.body.appendChild(panel);
      // One page at a time, so a long set of plans never holds every page
      // in memory at once; stops when the panel goes.
      (async () => {
        for (const t of thumbs) {
          if (done) return;
          try {
            drawing = doc.render(t.n, 220, hold);
            const c = await drawing;
            if (done) return;
            c.className = 'plan-page-thumb';
            c.setAttribute('aria-hidden', 'true');
            t.pic.appendChild(c);
          } catch (e) { /* that page stays a number */ }
        }
      })();
    });
  }

  // A chosen file as a plan picture: { blob, w, h, from, page?, pages? },
  // null when a page was not chosen, or throws with .userMessage.
  async function planFromFile(file, opts) {
    const o = opts || {};
    if (!file || !file.size) throw said('That file is empty. Choose the plan again.');
    if (file.size > MAX_FILE_BYTES) {
      // v243 review (R2-3): rounded up to a tenth, so a file just over the
      // limit is never said to be the limit.
      const mb = (Math.ceil(file.size / (1024 * 1024) * 10) / 10).toFixed(1);
      throw said(`That file is too big (${mb} MB). Scope takes a plan up to 30 MB. Save just the plan page, or take a photo of it.`);
    }
    if (await isPdf(file)) return pdfPlan(file, o.choosePage || choosePage, { signal: o.signal, limitMs: o.limitMs });
    if (/pdf/i.test(file.type || '')) throw said('Scope couldn\'t open that PDF. It may be damaged. Take a photo of the plan instead.');
    return imagePlan(file);
  }

  // ---------- drawing the marks ----------
  // One painter for the screen and for the saved copy. `map` turns a point
  // in the plan's own pixels into the canvas being drawn on; `u` is one
  // "unit" of line width and type size there. `hits` (screen only) gets
  // each label's box, for tapping a label to change it.
  // v243 review (R3-3): a tag is kept inside `bounds` (the plan's edges):
  // one that would run off the right goes to the left of its point (`ax`),
  // and one off the top or bottom comes in, so the saved copy never cuts a
  // figure or a label short.
  function tag(g, text, x, y, u, bg, ink, o) {
    const opt = o || {};
    g.save();
    g.font = `600 ${Math.round(13 * u)}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
    const pad = 4 * u;
    const w = g.measureText(text).width + pad * 2;
    const h = 18 * u;
    const B = opt.bounds;
    if (B && B.w > 0 && B.h > 0) {
      const m = 2 * u;
      if (x + w > B.w - m && typeof opt.ax === 'number') x = opt.ax - (x - opt.ax) - w;
      x = Math.max(m, Math.min(x, B.w - m - w));
      y = Math.max(m + h / 2, Math.min(y, B.h - m - h / 2));
    }
    g.fillStyle = bg;
    g.strokeStyle = 'rgba(0,0,0,0.55)';
    g.lineWidth = Math.max(1, u);
    g.beginPath();
    g.rect(x, y - h / 2, w, h);
    g.fill();
    g.stroke();
    g.fillStyle = ink;
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillText(text, x + pad, y + 0.5 * u);
    g.restore();
    if (opt.hits) opt.hits.push({ ref: opt.ref, x, y: y - h / 2, w, h });
  }

  function ticks(g, a, b, u) {
    const len = dist(a, b) || 1;
    const nx = -(b[1] - a[1]) / len;
    const ny = (b[0] - a[0]) / len;
    for (const p of [a, b]) {
      g.beginPath();
      g.moveTo(p[0] - nx * 7 * u, p[1] - ny * 7 * u);
      g.lineTo(p[0] + nx * 7 * u, p[1] + ny * 7 * u);
      g.stroke();
    }
  }

  // extra: { current, pending, hits, bounds }. Every line is painted first
  // and every figure and label after (v243 review, R3-3): a barrier line
  // along a measured wall never hides the measurement's figure.
  function paintMarks(g, marks, map, u, extra) {
    const x = extra || {};
    const k = metresPerPx(marks.scale);
    const halo = (w) => { g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = w; };
    const tags = [];
    const later = (text, tx, ty, bg, ink, more) => tags.push({ text, tx, ty, bg, ink, more: more || {} });
    g.save();
    g.lineJoin = 'round';
    g.lineCap = 'round';
    // The scale line.
    if (marks.scale) {
      const a = map(marks.scale.a);
      const b = map(marks.scale.b);
      halo(7 * u);
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
      g.strokeStyle = COLOUR.scale;
      g.lineWidth = 3 * u;
      g.setLineDash([10 * u, 6 * u]);
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
      g.setLineDash([]);
      ticks(g, a, b, u);
      // Beside its first end, not over the middle, where the plan's own
      // figure for that dimension usually is.
      const ax = Math.min(a[0], b[0]);
      later(`Scale ${fmtScaleM(marks.scale.m)}`, ax + 10 * u, Math.min(a[1], b[1]) - 14 * u, 'rgba(232,245,233,0.9)', COLOUR.scale, { ax });
    }
    // Measurements.
    for (const m of marks.measures || []) {
      const a = map(m.a);
      const b = map(m.b);
      halo(7 * u);
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
      g.strokeStyle = COLOUR.measure;
      g.lineWidth = 3 * u;
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke();
      ticks(g, a, b, u);
      const mx = (a[0] + b[0]) / 2;
      if (k > 0) later(fmtM(dist(m.a, m.b) * k), mx + 6 * u, (a[1] + b[1]) / 2 + 14 * u, '#e3f2fd', COLOUR.measure, { ax: mx });
    }
    // Barrier lines, and the one being drawn.
    const lines = (marks.lines || []).concat(x.current && x.current.pts.length ? [x.current] : []);
    for (const line of lines) {
      const pts = line.pts.map(map);
      if (pts.length > 1) {
        halo(9 * u);
        g.beginPath();
        pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
        g.stroke();
        g.strokeStyle = COLOUR.barrier;
        g.lineWidth = 5 * u;
        g.beginPath();
        pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
        g.stroke();
      }
      g.fillStyle = COLOUR.barrier;
      const r = (line === x.current ? 5 : 3) * u;
      for (const p of pts) { g.beginPath(); g.arc(p[0], p[1], r, 0, Math.PI * 2); g.fill(); }
      if (k > 0 && pts.length > 1 && line !== x.current) {
        const end = pts[pts.length - 1];
        later(fmtM(polyLen(line.pts) * k), end[0] + 8 * u, end[1] - 14 * u, '#ffebee', COLOUR.barrier, { ax: end[0] });
      }
    }
    // Labels: the dot now, the words with the other tags.
    for (const l of marks.labels || []) {
      const p = map([l.x, l.y]);
      g.fillStyle = COLOUR.point;
      g.strokeStyle = '#fff';
      g.lineWidth = 2 * u;
      g.beginPath(); g.arc(p[0], p[1], 5 * u, 0, Math.PI * 2); g.fill(); g.stroke();
      later(l.text, p[0] + 9 * u, p[1], COLOUR.labelBg, COLOUR.labelInk, { ax: p[0], hits: x.hits, ref: l });
    }
    for (const t of tags) tag(g, t.text, t.tx, t.ty, u, t.bg, t.ink, { ...t.more, bounds: x.bounds });
    // The first tap of a measurement or the scale.
    if (x.pending) {
      const p = map(x.pending.p);
      g.strokeStyle = x.pending.tool === 'scale' ? COLOUR.scale : COLOUR.measure;
      g.lineWidth = 3 * u;
      g.beginPath(); g.arc(p[0], p[1], 8 * u, 0, Math.PI * 2); g.stroke();
      g.beginPath(); g.moveTo(p[0] - 12 * u, p[1]); g.lineTo(p[0] + 12 * u, p[1]); g.moveTo(p[0], p[1] - 12 * u); g.lineTo(p[0], p[1] + 12 * u); g.stroke();
    }
    g.restore();
  }

  // Words broken to fit a width.
  function wrap(g, text, width) {
    const out = [];
    let line = '';
    for (const word of String(text).split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && g.measureText(next).width > width) { out.push(line); line = word; } else line = next;
    }
    if (line) out.push(line);
    return out;
  }

  // The marked-up copy: the plan, the marks, and a white strip under it
  // with the key, the note about the scale, and who marked it up and when.
  // The plan itself is drawn as it is; nothing covers it but the marks.
  async function flatten(image, w, h, marks, meta) {
    const m = meta || {};
    const u = Math.max(w, h) / 900;
    const fs = Math.max(14, Math.round(Math.max(w, h) / 75));
    const pad = Math.round(fs * 0.8);
    const font = `${fs}px system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = font;
    const L = lengthsOf(marks);
    const key = [];
    if ((marks.lines || []).length) key.push({ kind: 'barrier', text: L.scaled ? `Termite barrier line: ${L.barrierText} in total` : 'Termite barrier line' });
    if ((marks.measures || []).length) key.push({ kind: 'measure', text: 'Measurement' });
    if ((marks.labels || []).length) key.push({ kind: 'label', text: 'Label' });
    if (marks.scale) key.push({ kind: 'scale', text: 'Scale line' });
    const who = m.by ? `Marked up by ${m.by}` : 'Marked up';
    const words = [scaleNote(marks), `${who}${m.at ? `, ${fmtDay(m.at)}` : ''}. The builder's original plan is kept unchanged.`];
    const textLines = [];
    for (const t of words) textLines.push(...wrap(probe, t, w - pad * 2));
    const swatch = fs * 2.2;
    // The key, item by item, flowing onto more rows when it must.
    const rows = [];
    let row = [];
    let used = 0;
    for (const item of key) {
      const iw = swatch + fs * 0.5 + probe.measureText(item.text).width + fs * 1.5;
      if (row.length && used + iw > w - pad * 2) { rows.push(row); row = []; used = 0; }
      row.push({ ...item, width: iw });
      used += iw;
    }
    if (row.length) rows.push(row);
    const lineH = Math.round(fs * 1.45);
    const stripH = pad * 2 + (rows.length + textLines.length) * lineH;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h + stripH;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(image, 0, 0, w, h);
    paintMarks(g, marks, (p) => p, u, { bounds: { w, h } });
    g.fillStyle = '#333';
    g.fillRect(0, h, w, Math.max(1, Math.round(u)));
    g.font = font;
    g.textBaseline = 'middle';
    let y = h + pad + lineH / 2;
    for (const r of rows) {
      let x = pad;
      for (const item of r) {
        g.save();
        g.lineCap = 'round';
        if (item.kind === 'barrier') { g.strokeStyle = COLOUR.barrier; g.lineWidth = fs * 0.35; }
        if (item.kind === 'measure') { g.strokeStyle = COLOUR.measure; g.lineWidth = fs * 0.22; }
        if (item.kind === 'scale') { g.strokeStyle = COLOUR.scale; g.lineWidth = fs * 0.22; g.setLineDash([fs * 0.5, fs * 0.3]); }
        if (item.kind === 'label') {
          g.fillStyle = COLOUR.labelBg; g.strokeStyle = '#555'; g.lineWidth = Math.max(1, fs * 0.08);
          g.beginPath(); g.rect(x, y - fs * 0.45, swatch, fs * 0.9); g.fill(); g.stroke();
        } else {
          g.beginPath(); g.moveTo(x, y); g.lineTo(x + swatch, y); g.stroke();
        }
        g.restore();
        g.fillStyle = '#111';
        g.fillText(item.text, x + swatch + fs * 0.5, y);
        x += item.width;
      }
      y += lineH;
    }
    g.fillStyle = '#222';
    for (const t of textLines) { g.fillText(t, pad, y); y += lineH; }
    const blob = await toJpeg(c);
    if (!blob || !blob.size) throw said('Scope could not save the marked-up plan on this phone. Close other apps and try again.');
    return blob;
  }

  // ---------- the full-screen editor ----------
  let openEditorNow = null; // for the suite: { view, marks, tool, toScreen }

  function button(id, text, cls, label) {
    const b = document.createElement('button');
    b.type = 'button';
    if (id) b.id = id;
    b.className = cls || 'btn btn-secondary';
    b.textContent = text;
    if (label) b.setAttribute('aria-label', label);
    return b;
  }

  // v244 fix M4: where the tap that opened the plan was (from its click),
  // and how soon after the plan opens a tap there is still that same
  // double tap.
  const OPEN_TAP_MS = 450;
  const tapAt = (e) => (e && (e.clientX || e.clientY) ? { x: e.clientX, y: e.clientY } : null);

  // opts: { image, w, h, marks, subtitle, signed, by, isNew, openedBy }. Resolves the
  // saved { marks, blob } (the marked-up copy), or null when left unsaved.
  function openEditor(opts) {
    return new Promise((resolve) => {
      const old = document.getElementById('plan-markup');
      if (old) old.remove();
      const { image, w, h } = opts;
      let marks = JSON.parse(JSON.stringify(opts.marks || emptyMarks()));
      const savedText = JSON.stringify(marks);
      let current = null;      // the barrier line being drawn
      let pending = null;      // { tool, p } first tap of a measurement or the scale
      let tool = 'line';
      const undoStack = [];
      const redoStack = [];
      let lastTap = null;      // { at, sx, sy } for a double tap
      let tookBack = false;    // a double tap's first corner was taken back (R2-244-1)
      let saving = false;
      let asking = false;
      let closed = false;

      const panel = document.createElement('section');
      panel.id = 'plan-markup';
      panel.className = 'modal plan-markup';
      panel.__openedAt = Date.now();
      const opener = opts.openedBy || null; // v244 fix M4

      const bar = document.createElement('header');
      bar.className = 'topbar plan-markup-bar';
      const back = button('plan-markup-back', '←', 'icon-btn', 'Back');
      const title = document.createElement('div');
      title.className = 'topbar-title';
      const h1 = document.createElement('h1');
      h1.textContent = 'Builder\'s plan';
      const sub = document.createElement('span');
      sub.className = 'subtitle';
      sub.textContent = opts.subtitle || '';
      title.append(h1, sub);
      const save = button('plan-markup-save', 'Save', 'btn btn-primary plan-bar-btn');
      bar.append(back, title, save);

      // v243 review (R3-1): the zoom buttons sit in a strip of their own
      // beside the plan, never on top of it, so a tap meant for a corner
      // is never taken by a button.
      const stage = document.createElement('div');
      stage.className = 'plan-stage';
      const area = document.createElement('div');
      area.className = 'plan-canvas-wrap';
      const canvas = document.createElement('canvas');
      canvas.id = 'plan-markup-canvas';
      canvas.className = 'plan-canvas';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', 'The builder\'s plan. Drag to move it, pinch or scroll to zoom.');
      const zoom = document.createElement('div');
      zoom.className = 'plan-zoom';
      const zoomIn = button('plan-zoom-in', '+', 'plan-zoom-btn', 'Zoom in');
      const zoomOut = button('plan-zoom-out', '−', 'plan-zoom-btn', 'Zoom out');
      const fitBtn = button('plan-fit', 'Fit', 'plan-zoom-btn', 'Show the whole plan');
      zoom.append(zoomIn, zoomOut, fitBtn);
      area.appendChild(canvas);
      stage.append(area, zoom);

      const hint = document.createElement('p');
      hint.id = 'plan-markup-hint';
      hint.className = 'plan-hint';
      hint.setAttribute('aria-live', 'polite');

      const tools = document.createElement('div');
      tools.className = 'plan-tools';
      const TOOLS = [
        ['line', 'plan-tool-line', 'Barrier line'],
        ['label', 'plan-tool-label', 'Label'],
        ['scale', 'plan-tool-scale', 'Set scale'],
        ['measure', 'plan-tool-measure', 'Measure'],
      ];
      const toolBtns = {};
      for (const [key, id, text] of TOOLS) {
        const b = button(id, text, 'btn btn-secondary plan-tool');
        b.dataset.tool = key;
        b.addEventListener('click', () => setTool(key));
        toolBtns[key] = b;
        tools.appendChild(b);
      }
      const actions = document.createElement('div');
      actions.className = 'plan-actions';
      const undoBtn = button('plan-undo', 'Undo', 'btn btn-secondary plan-action', 'Undo the last change');
      const redoBtn = button('plan-redo', 'Redo', 'btn btn-secondary plan-action', 'Put back what was undone');
      // Always in its place (greyed while no line is being drawn), so the
      // plan never changes size mid-line (v243 review, R3-1).
      const finishBtn = button('plan-finish', 'Finish line', 'btn btn-secondary plan-action');
      const clearBtn = button('plan-clear', 'Clear', 'btn btn-secondary plan-action', 'Clear every mark');
      actions.append(undoBtn, redoBtn, finishBtn, clearBtn);

      panel.append(bar, stage, hint, tools, actions);
      document.body.appendChild(panel);

      const ctx = canvas.getContext('2d');
      const view = { s: 1, x: 0, y: 0, fit: 1 };
      let hits = [];
      let sized = false;
      const dpr = () => Math.max(1, Math.min(3, window.devicePixelRatio || 1));

      function fit() {
        const W = area.clientWidth || 1;
        const H = area.clientHeight || 1;
        const s = Math.min(W / w, H / h) * 0.96;
        view.fit = s;
        view.s = s;
        view.x = (W - w * s) / 2;
        view.y = (H - h * s) / 2;
      }
      function resize() {
        const W = area.clientWidth;
        const H = area.clientHeight;
        if (!W || !H) return;
        const r = dpr();
        canvas.width = Math.round(W * r);
        canvas.height = Math.round(H * r);
        if (!sized) { fit(); sized = true; }
        draw();
      }
      const toScreen = (p) => [p[0] * view.s + view.x, p[1] * view.s + view.y];
      const toPlan = (sx, sy) => [(sx - view.x) / view.s, (sy - view.y) / view.s];
      function draw() {
        const r = dpr();
        ctx.setTransform(r, 0, 0, r, 0, 0);
        ctx.fillStyle = '#d9dde3';
        ctx.fillRect(0, 0, canvas.width / r, canvas.height / r);
        ctx.save();
        ctx.translate(view.x, view.y);
        ctx.scale(view.s, view.s);
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(image, 0, 0, w, h);
        ctx.restore();
        hits = [];
        paintMarks(ctx, marks, toScreen, 1, { current, pending, hits, bounds: { w: canvas.width / r, h: canvas.height / r } });
      }
      function zoomAt(sx, sy, factor) {
        const s = Math.max(view.fit * 0.5, Math.min(Math.max(view.fit * 14, 3), view.s * factor));
        const p = toPlan(sx, sy);
        view.s = s;
        view.x = sx - p[0] * s;
        view.y = sy - p[1] * s;
        draw();
      }

      // ----- the words under the plan, for the tool in hand -----
      // v243 review (R3-1, R3-4): short enough for the hint's three lines
      // (it keeps one size, so the plan never jumps mid-line), and the scale
      // says to zoom in on each end: a finger's few pixels at Fit put every
      // length out by several per cent.
      function sayHint() {
        // v244 fix L3: with the line being drawn, as Save counts it.
        const withCurrent = { ...marks, lines: (marks.lines || []).concat(current && current.pts.length >= 2 ? [current] : []) };
        const L = lengthsOf(withCurrent);
        let t = '';
        if (tool === 'line') {
          // v244 review (R2-244-1): a double tap on the last corner ended the
          // line there, and added no second corner on top of it: said.
          t = current && current.pts.length
            ? 'Tap the next corner. Double-tap, or Finish line, to end it.'
            : (tookBack ? 'Line ended on its last corner (the double tap was on it).'
              : 'Tap along the slab edge to draw the termite barrier. Drag to move; pinch or + to zoom.');
        } else if (tool === 'label') {
          t = 'Tap a spot to label it (e.g. "Physical barrier to penetrations"). Tap a label to change it.';
        } else if (tool === 'scale') {
          t = pending ? 'Now zoom in (+) on the other end and tap it exactly.'
            : 'Zoom in (+) on one end of a dimension printed on the plan and tap it exactly, then the other end.';
        } else if (tool === 'measure') {
          t = !marks.scale ? 'Set the scale first: tap Set scale, then both ends of a dimension printed on the plan.'
            : (pending ? 'Now tap the other end.' : 'Tap two points to measure. Measure another printed dimension to check the scale.');
        }
        if (L.scaled && withCurrent.lines.length) t += ` Barrier in total: ${L.barrierText}.`;
        hint.textContent = t;
      }
      function syncButtons() {
        for (const k of Object.keys(toolBtns)) {
          const on = k === tool;
          toolBtns[k].classList.toggle('active', on);
          toolBtns[k].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        undoBtn.disabled = !undoStack.length;
        redoBtn.disabled = !redoStack.length;
        clearBtn.disabled = !markCount(marks) && !(current && current.pts.length);
        finishBtn.disabled = !(tool === 'line' && current && current.pts.length);
        sayHint();
      }
      function refresh() { draw(); syncButtons(); }

      // ----- undo / redo -----
      const snapshot = () => JSON.stringify({ marks, current });
      function remember() {
        undoStack.push(snapshot());
        if (undoStack.length > 60) undoStack.shift();
        redoStack.length = 0;
      }
      function restore(text) {
        const s = JSON.parse(text);
        marks = s.marks;
        current = s.current;
      }
      function undo() {
        if (!undoStack.length) return;
        tookBack = false;
        redoStack.push(snapshot());
        restore(undoStack.pop());
        pending = null;
        refresh();
      }
      function redo() {
        if (!redoStack.length) return;
        tookBack = false;
        undoStack.push(snapshot());
        restore(redoStack.pop());
        pending = null;
        refresh();
      }

      function finishLine() {
        if (!current) return;
        if (current.pts.length >= 2) marks.lines.push(current);
        current = null;
      }
      function setTool(next) {
        if (current) finishLine();
        tookBack = false;
        pending = null;
        tool = next;
        refresh();
      }

      // ----- a tap on the plan -----
      function labelAt(sx, sy) {
        for (let i = hits.length - 1; i >= 0; i--) {
          const b = hits[i];
          // The box and the dot beside it (9 px to its left, or its right when
          // the label sits to the left of its spot near the edge).
          if (sx >= b.x - 18 && sx <= b.x + b.w + 18 && sy >= b.y - 6 && sy <= b.y + b.h + 6) return b.ref;
        }
        return null;
      }
      // v243 review (R3-2): a length as it is printed on the plan. Most
      // builders' plans give millimetres ("12000"): a bare number over 100
      // is millimetres, and "12000mm", "12 m" and "12.0" are read too.
      // { m, mm } or null.
      function parseLength(text) {
        // v244 fix L9: a comma between thousands ("120,000", "12,000mm")
        // goes; any other comma is a decimal point ("12,5").
        const t = String(text || '').trim().toLowerCase().replace(/\s+/g, '')
          .replace(/(\d),(?=\d{3}(\D|$))/g, '$1').replace(',', '.');
        const mm = /^(\d+(?:\.\d+)?)mm$/.exec(t);
        if (mm) return { m: Number(mm[1]) / 1000, mm: true };
        const unit = /^(\d+(?:\.\d+)?)(m|metres|meters)$/.exec(t);
        if (unit) return { m: Number(unit[1]), mm: false };
        const bare = /^(\d+(?:\.\d+)?)$/.exec(t);
        if (!bare) return null;
        const n = Number(bare[1]);
        return n > 100 ? { m: n / 1000, mm: true } : { m: n, mm: false };
      }
      async function onTap(sx, sy) {
        const p = toPlan(sx, sy);
        const inside = p[0] >= 0 && p[1] >= 0 && p[0] <= w && p[1] <= h;
        const now = Date.now();
        const prev = lastTap;
        lastTap = { at: now, sx, sy, added: false };
        tookBack = false;
        if (tool === 'line') {
          // v243 review (R3-5): a double tap is one gesture. Two taps close
          // together in time and place end the line; a corner the first of
          // them put down is taken back (a finger is never exactly on the
          // last corner), and a double tap with no line under way (the
          // phone's usual "zoom here") starts nothing.
          // v244 fix M2: the first tap's corner is only taken back when it
          // sits on top of the corner before it (or began the line); a
          // double tap on a new corner keeps that corner and ends the line
          // there, and one on the first corner closes the loop on it.
          // v244 review (R2-244-1): "on top of" is a finger's slip (under
          // ON_CORNER px), not 24 px: at a phone's fitted zoom 24 px is about
          // 2 m of slab, and a short last leg (a porch return) was dropped.
          if (prev && now - prev.at < 400 && Math.hypot(prev.sx - sx, prev.sy - sy) < 24) {
            lastTap = null;
            if (prev.added && current && current.pts.length) {
              const pts = current.pts;
              const n = pts.length;
              const before = n >= 2 ? toScreen(pts[n - 2]) : null;
              const start = n >= 4 ? toScreen(pts[0]) : null;
              if (!before || Math.hypot(before[0] - prev.sx, before[1] - prev.sy) < ON_CORNER) {
                if (undoStack.length) restore(undoStack.pop());
                if (before) tookBack = true;
              } else if (start && Math.hypot(start[0] - prev.sx, start[1] - prev.sy) < 24) {
                pts[n - 1] = pts[0].slice();
              }
            }
            if (current && current.pts.length >= 2) { remember(); finishLine(); }
            refresh();
            return;
          }
          if (!inside) return;
          if (current && current.pts.length) {
            const last = toScreen(current.pts[current.pts.length - 1]);
            // A tap on top of the last corner again adds nothing.
            if (Math.hypot(last[0] - sx, last[1] - sy) < 6) return;
          }
          remember();
          if (!current) current = { id: uid(), pts: [] };
          current.pts.push([Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]);
          lastTap.added = true;
          refresh();
          return;
        }
        if (tool === 'label') {
          const hit = labelAt(sx, sy);
          if (!hit && !inside) return;
          if (asking) return;
          asking = true;
          let text;
          try {
            text = await askPrompt(hit ? 'Change the words, or clear them to take the label off.' : 'What does this spot show?',
              hit ? hit.text : '', { title: hit ? 'Change the label' : 'Add a label', okLabel: hit ? 'Save label' : 'Add label',
                placeholder: 'e.g. Physical barrier to penetrations', maxLength: LABEL_MAX });
          } finally { asking = false; }
          if (text === null || text === undefined || closed) return;
          const words = String(text).replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
          if (hit) {
            if (words === hit.text) return;
            remember();
            const i = marks.labels.findIndex((l) => l.id === hit.id);
            if (i >= 0) { if (words) marks.labels[i].text = words; else marks.labels.splice(i, 1); }
          } else {
            if (!words) return;
            remember();
            marks.labels.push({ id: uid(), x: Math.round(p[0] * 10) / 10, y: Math.round(p[1] * 10) / 10, text: words });
          }
          refresh();
          return;
        }
        if (tool === 'measure' && !marks.scale) {
          toast('Set the scale first: tap Set scale, then both ends of a dimension printed on the plan.');
          return;
        }
        if (tool === 'measure' || tool === 'scale') {
          if (!inside) return;
          if (!pending) { pending = { tool, p }; refresh(); return; }
          const a = toScreen(pending.p);
          if (Math.hypot(a[0] - sx, a[1] - sy) < 10) return; // the same spot again (a double tap)
          const first = pending.p;
          pending = null;
          if (tool === 'measure') {
            remember();
            marks.measures.push({ id: uid(), a: first, b: p });
            refresh();
            return;
          }
          refresh();
          if (asking) return;
          asking = true;
          // Asked again once if it can't be read, so the two taps are not
          // lost to a slip of the finger (v243 review, R3-2).
          let got = null;
          let shown = '';
          try {
            for (let round = 0; round < 2 && !got; round++) {
              const text = await askPrompt(round
                ? `Scope can't read "${shown}" as a length. Type it as printed on the plan: metres (e.g. 12.0) or millimetres (e.g. 12000).`
                : 'How long is that dimension on the plan? Type it as printed: metres (e.g. 12.0) or millimetres (e.g. 12000).', '',
              { title: 'Set the scale', okLabel: 'Set scale', placeholder: 'e.g. 12000', inputType: 'text', inputMode: 'decimal' });
              if (text === null || text === undefined || closed) return;
              const r = parseLength(text);
              if (r && r.m >= 0.1 && r.m <= 1000) got = r;
              else shown = String(text).trim().slice(0, 20);
            }
          } finally { asking = false; }
          if (!got) {
            toast('The scale was not set. Tap Set scale and try again, with the length in metres (e.g. 12.0) or millimetres (e.g. 12000).');
            return;
          }
          if (dist(first, p) * view.s < 10) { toast('Those two points are too close together. Zoom in, then tap the two ends again.'); return; }
          remember();
          marks.scale = { a: first, b: p, m: Math.round(got.m * 1000) / 1000 };
          refresh();
          // v243 review (R3-4): a check worth doing, said straight away.
          toast(`Scale set: ${fmtScaleM(marks.scale.m)}${got.mm ? ` (${Math.round(got.m * 1000)} mm)` : ''} between those points. Check it: measure another dimension printed on the plan.`);
        }
      }

      // ----- touch, pen and mouse -----
      const down = new Map();
      let gesture = null;
      const local = (e) => {
        const r = canvas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
      };
      canvas.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        // v244 fix M4: the second tap of a double tap on the button that
        // opened the plan (Try the sample plan, Mark up) lands on the plan
        // as it opens: not a corner.
        if (opener && Date.now() - panel.__openedAt < OPEN_TAP_MS
          && Math.hypot(e.clientX - opener.x, e.clientY - opener.y) < 40) { e.preventDefault(); return; }
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* a synthetic pointer */ }
        down.set(e.pointerId, local(e));
        if (down.size === 1) {
          const p = down.get(e.pointerId);
          gesture = { kind: 'tap', id: e.pointerId, start: p, last: p };
        } else if (down.size === 2) {
          const [a, b] = Array.from(down.values());
          gesture = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: view.s, mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, x0: view.x, y0: view.y };
        }
        e.preventDefault();
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!down.has(e.pointerId) || !gesture) return;
        const p = local(e);
        down.set(e.pointerId, p);
        if (gesture.kind === 'pinch' && down.size >= 2) {
          const [a, b] = Array.from(down.values());
          const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          const s = Math.max(view.fit * 0.5, Math.min(Math.max(view.fit * 14, 3), gesture.s0 * d / gesture.d0));
          const planPt = [(gesture.mid0.x - gesture.x0) / gesture.s0, (gesture.mid0.y - gesture.y0) / gesture.s0];
          view.s = s;
          view.x = mid.x - planPt[0] * s;
          view.y = mid.y - planPt[1] * s;
          draw();
        } else if (gesture.kind === 'tap' || gesture.kind === 'pan') {
          if (e.pointerId !== gesture.id) return;
          if (gesture.kind === 'tap' && Math.hypot(p.x - gesture.start.x, p.y - gesture.start.y) > 8) gesture.kind = 'pan';
          if (gesture.kind === 'pan') {
            view.x += p.x - gesture.last.x;
            view.y += p.y - gesture.last.y;
            draw();
          }
          gesture.last = p;
        }
        e.preventDefault();
      });
      const lift = (e, cancelled) => {
        if (!down.has(e.pointerId)) return;
        const p = local(e);
        down.delete(e.pointerId);
        if (gesture && gesture.kind === 'tap' && gesture.id === e.pointerId && !cancelled) {
          gesture = null;
          onTap(p.x, p.y);
          return;
        }
        if (gesture && gesture.kind === 'pinch' && down.size === 1) {
          // One finger left after a pinch moves the plan; it never marks it.
          const [id, q] = Array.from(down.entries())[0];
          gesture = { kind: 'pan', id, start: q, last: q };
          return;
        }
        if (!down.size) gesture = null;
      };
      canvas.addEventListener('pointerup', (e) => lift(e, false));
      canvas.addEventListener('pointercancel', (e) => lift(e, true));
      canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const p = local(e);
        zoomAt(p.x, p.y, Math.exp(-(e.deltaY || 0) * 0.0015));
      }, { passive: false });

      zoomIn.addEventListener('click', () => zoomAt(area.clientWidth / 2, area.clientHeight / 2, 1.5));
      zoomOut.addEventListener('click', () => zoomAt(area.clientWidth / 2, area.clientHeight / 2, 1 / 1.5));
      fitBtn.addEventListener('click', () => { fit(); draw(); });
      undoBtn.addEventListener('click', undo);
      redoBtn.addEventListener('click', redo);
      finishBtn.addEventListener('click', () => {
        if (!current) return;
        remember();
        finishLine();
        refresh();
      });
      clearBtn.addEventListener('click', async () => {
        if (!markCount(marks) && !(current && current.pts.length)) return;
        if (asking) return;
        asking = true;
        let ok;
        try {
          ok = await askConfirm('Every line, label and measurement goes, and the scale. The plan stays. Undo brings them back.',
            { title: 'Clear the marks?', okLabel: 'Clear', cancelLabel: 'Keep them', danger: true });
        } finally { asking = false; }
        if (!ok || closed) return;
        remember();
        marks = emptyMarks();
        current = null;
        pending = null;
        tookBack = false;
        refresh();
      });
      // Ctrl+Z / Ctrl+Y while the editor is open, wherever focus is (a
      // greyed-out Undo or Finish line drops focus to the page), except in
      // a box being typed in or while a question is open.
      const onKeys = (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || asking || saving) return;
        const t = e.target;
        if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName || ''))) return;
        if (document.querySelector('dialog[open]')) return;
        const k = String(e.key || '').toLowerCase();
        if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); } else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
      };
      document.addEventListener('keydown', onKeys);

      // ----- leaving -----
      const marksNow = () => {
        const m = JSON.parse(JSON.stringify(marks));
        if (current && current.pts.length >= 2) m.lines.push(current);
        return m;
      };
      const unsaved = () => JSON.stringify(marksNow()) !== savedText;
      let ro = null;
      function close(result) {
        if (closed) return;
        closed = true;
        openEditorNow = null;
        if (ro) ro.disconnect();
        window.removeEventListener('resize', resize);
        document.removeEventListener('keydown', onKeys);
        panel.remove();
        resolve(result);
      }
      async function leave() {
        if (saving || asking) return;
        if (!unsaved()) {
          if (opts.isNew) toast('The plan was not added.');
          close(null);
          return;
        }
        asking = true;
        let go;
        try {
          go = await askConfirm(opts.isNew ? 'The plan and your marks are not kept.' : 'Your changes to the marks are not kept.',
            { title: 'Leave without saving?', okLabel: 'Leave', cancelLabel: 'Keep marking', danger: true });
        } finally { asking = false; }
        if (go) close(null);
      }
      panel.__back = leave;
      back.addEventListener('click', leave);
      save.addEventListener('click', async () => {
        if (saving || asking || closed) return;
        // v243 review (R1-3): only looked at, nothing changed: nothing is
        // saved, so no new copy, no amendment, and the plan keeps who marked
        // it up and when.
        if (!opts.isNew && !unsaved()) {
          toast('No change to the marks.');
          close(null);
          return;
        }
        // v243 review (R1-4): the plan stands in for the certificate's
        // diagram, so it has to show where the system is.
        if (!showsWhere(marksNow())) {
          toast('Mark where the barrier is first: draw a barrier line, or add a label.');
          return;
        }
        saving = true;
        save.disabled = true;
        const prevText = save.textContent;
        save.textContent = 'Saving…';
        try {
          if (current) finishLine();
          pending = null;
          const final = marksNow();
          const blob = await flatten(image, w, h, final, { by: opts.by, at: Date.now() });
          close({ marks: final, blob });
        } catch (err) {
          if (window.ErrorLog) window.ErrorLog.note(err, 'plan markup: save');
          toast(err.userMessage || 'Scope could not save the marked-up plan. Try again.');
          saving = false;
          save.disabled = false;
          save.textContent = prevText;
        }
      });

      openEditorNow = {
        view, toScreen, toPlan,
        marks: () => marks, current: () => current, pending: () => pending, tool: () => tool,
        canvas, size: { w, h },
      };
      if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(() => resize()); ro.observe(area); }
      window.addEventListener('resize', resize);
      requestAnimationFrame(() => { resize(); syncButtons(); });
      resize();
      syncButtons();
    });
  }

  // ---------- the question on the certificate ----------
  // host: { values(), changed(), signed(), markerName(), job() }
  function render(field, host) {
    const dataId = field.dataField || `${field.id}Data`;
    const values = () => host.values();
    const wrapEl = document.createElement('div');
    wrapEl.className = 'plan-field';
    let thumbUrl = null;
    let busy = false;
    // v244 review (R2-244-2): this page is still the one on the screen.
    const onScreen = () => wrapEl.isConnected && wrapEl.getClientRects().length > 0;

    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'plan-file-input';
    input.accept = 'application/pdf,image/*';
    input.className = 'hidden';
    input.setAttribute('aria-hidden', 'true');
    input.tabIndex = -1;

    const entries = () => { const v = values()[field.id]; return Array.isArray(v) ? v.filter((e) => e && typeof e === 'object') : []; };
    const data = () => parseData(values()[dataId]);
    const find = (id) => entries().find((e) => e.id === id) || null;
    function originalOf(d) {
      return (d && d.originalId && find(d.originalId)) || entries().find((e) => String(e.id || '').startsWith(ORIG)) || null;
    }
    function markedOf(d) {
      return (d && d.markedId && find(d.markedId)) || entries().slice().reverse().find((e) => String(e.id || '').startsWith(MARK)) || null;
    }
    const signed = () => !!(host.signed && host.signed());

    async function blobOf(entry) {
      if (!entry) return null;
      if (entry.blob) return entry.blob;
      if (entry.path && window.Media && window.Media.downloadBlob) {
        const b = await window.Media.downloadBlob(entry.path);
        if (b) { entry.blob = b; return b; }
      }
      return null;
    }

    function draw() {
      if (thumbUrl) { URL.revokeObjectURL(thumbUrl); thumbUrl = null; }
      wrapEl.textContent = '';
      wrapEl.appendChild(input);
      const d = data();
      const orig = originalOf(d);
      if (!orig) {
        // v243 review (R3-7): the question's help says what it is; no
        // second paragraph saying it again.
        const add = button('plan-add-btn', 'Add the builder\'s plan', 'btn btn-secondary full plan-field-btn');
        add.addEventListener('click', () => { if (!busy) input.click(); });
        wrapEl.append(add);
        if (window.IS_DEMO) {
          const sample = button('plan-sample-btn', 'Try the sample plan', 'btn btn-secondary full plan-field-btn');
          sample.addEventListener('click', async (e) => {
            if (busy) return;
            busy = true;
            const openedBy = tapAt(e);
            try {
              const s = await samplePlanBlob();
              await edit({ blob: s.blob, w: s.w, h: s.h, from: 'sample', isNew: true, openedBy });
            } finally { busy = false; }
          });
          wrapEl.appendChild(sample);
        }
        return;
      }
      const marked = markedOf(d);
      const shown = marked || orig;
      const fig = document.createElement('button');
      fig.type = 'button';
      fig.id = 'plan-thumb';
      fig.className = 'plan-thumb';
      fig.setAttribute('aria-label', 'Open the plan to mark it up');
      if (shown.blob) {
        const img = document.createElement('img');
        thumbUrl = URL.createObjectURL(shown.blob);
        img.src = thumbUrl;
        img.alt = '';
        fig.appendChild(img);
      } else {
        const none = document.createElement('span');
        none.className = 'plan-thumb-none';
        none.textContent = 'This plan is not on this phone yet. Tap to bring it down (needs signal).';
        fig.appendChild(none);
      }
      fig.addEventListener('click', (e) => openSaved(tapAt(e)));
      const cap = document.createElement('p');
      cap.className = 'plan-field-caption';
      cap.id = 'plan-caption';
      // v243 review (R1-2): the marks are only described beside the copy
      // they were saved with.
      const matched = !!(marked && d && d.markedId === marked.id);
      const m = marksOf(matched ? d : null);
      const L = lengthsOf(m);
      const bits = [];
      if (d && d.from === 'pdf' && d.page) bits.push(`Page ${d.page}${d.pages ? ` of ${d.pages}` : ''} of the PDF.`);
      if (marked && !matched) bits.push('Marked up.');
      else if (marked && d) bits.push(`${markCount(m) ? 'Marked up' : 'Added'} by ${d.by || 'the technician'}${d.at ? `, ${fmtDay(d.at)}` : ''}.`);
      else bits.push('Not marked up yet.');
      if (L.scaled && m.lines.length) bits.push(`Barrier line ${L.barrierText} (from the scale set on the plan).`);
      cap.textContent = bits.join(' ');
      const row = document.createElement('div');
      row.className = 'plan-field-buttons';
      const kept = marksOf(d);
      const editBtn = button('plan-edit-btn', markCount(kept) ? 'Change the marks' : 'Mark up the plan', 'btn btn-secondary plan-field-btn');
      editBtn.addEventListener('click', (e) => openSaved(tapAt(e)));
      const replace = button('plan-replace-btn', 'Use a different plan', 'btn btn-secondary plan-field-btn');
      replace.addEventListener('click', async () => {
        if (busy) return;
        if (markCount(kept) && !(await askConfirm('The new plan starts with no marks. This one comes off when you save the page.',
          { title: 'Use a different plan?', okLabel: 'Choose a plan', cancelLabel: 'Keep this one' }))) return;
        input.click();
      });
      row.append(editBtn, replace);
      if (!signed()) {
        const remove = button('plan-remove-btn', 'Remove the plan', 'btn btn-secondary plan-field-btn');
        remove.addEventListener('click', async () => {
          if (busy) return;
          if (!(await askConfirm('The plan and its marks come off this certificate. The builder\'s own file is not touched.',
            { title: 'Remove the plan?', okLabel: 'Remove', cancelLabel: 'Keep it', danger: true }))) return;
          values()[field.id] = [];
          values()[dataId] = '';
          if (host.changed) host.changed();
          draw();
        });
        row.appendChild(remove);
      }
      wrapEl.append(fig, cap, row);
      if (signed()) {
        const note = document.createElement('p');
        note.className = 'plan-field-signed';
        note.id = 'plan-signed-note';
        note.textContent = 'This certificate is signed. A change to the plan is an amendment: you will be asked why when you save this page, and it goes in the history.';
        wrapEl.appendChild(note);
      }
    }

    // The editor on a plan picture; on Save the plan and the marked-up copy
    // go into the page's answers (saved with the page, as every answer is).
    async function edit(src) {
      let image;
      try { image = await loadImage(src.blob); } catch (e) {
        toast('Scope could not show that plan on this phone.');
        return;
      }
      const subtitle = src.from === 'pdf' ? `Page ${src.page} of ${src.pages}`
        : (src.from === 'sample' ? 'Sample plan (demo)' : 'Photo of the plan');
      const by = (host.markerName && host.markerName()) || '';
      // v244 review (R2-244-2): the page this plan is for was left while the
      // plan opened: no editor over another screen, whose Save had nowhere
      // to keep the plan.
      if (!onScreen()) { toast('The plan was not added.'); return; }
      const result = await openEditor({ image, w: src.w, h: src.h, marks: src.marks, subtitle, by, isNew: !!src.isNew, openedBy: src.openedBy });
      if (!result) return;
      const keep = src.originalId ? find(src.originalId) : null;
      const originalId = keep ? keep.id : `${ORIG}${uid()}`;
      const original = keep || { id: originalId, blob: src.blob };
      const markedId = `${MARK}${uid()}`;
      values()[field.id] = [original, { id: markedId, blob: result.blob }];
      const out = {
        plan: 1, originalId, markedId, w: src.w, h: src.h, from: src.from,
        page: src.page || null, pages: src.pages || null,
        lines: result.marks.lines, labels: result.marks.labels, measures: result.marks.measures, scale: result.marks.scale,
        by, at: Date.now(),
      };
      values()[dataId] = JSON.stringify(out);
      if (host.changed) host.changed();
      draw();
      toast(signed() ? 'Plan changed. Save this page to record the amendment.' : 'Marked-up plan added. Save this page to keep it.');
    }

    async function openSaved(openedBy) {
      if (busy) return;
      busy = true;
      try {
        const d = data();
        const orig = originalOf(d);
        const blob = await blobOf(orig);
        if (!blob) { toast('This plan is not on this phone yet. Try again with signal.'); return; }
        let w = d && d.w;
        let h = d && d.h;
        if (!(w > 0 && h > 0)) {
          const img = await loadImage(blob).catch(() => null);
          if (!img) { toast('Scope could not show that plan on this phone.'); return; }
          w = img.naturalWidth; h = img.naturalHeight;
        }
        await edit({ blob, w, h, marks: marksOf(d), from: (d && d.from) || 'image', page: d && d.page, pages: d && d.pages, originalId: orig.id, openedBy });
      } finally { busy = false; }
    }

    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (!file || busy) return;
      busy = true;
      // v243 review (R2-2): a plan that takes long to draw can be stopped.
      const stopper = typeof AbortController === 'function' ? new AbortController() : null;
      const status = document.createElement('div');
      status.className = 'plan-field-status';
      status.id = 'plan-status';
      const words = document.createElement('span');
      words.textContent = 'Opening the plan…';
      status.appendChild(words);
      if (stopper) {
        const stop = button('plan-status-cancel', 'Cancel', 'btn btn-secondary plan-field-btn plan-status-cancel');
        stop.addEventListener('click', () => { words.textContent = 'Stopping…'; stop.disabled = true; stopper.abort(); });
        status.appendChild(stop);
      }
      wrapEl.appendChild(status);
      // v244 review (R2-244-2): leaving the page (Back, or any other screen)
      // while the plan opens stops it, as Cancel does.
      const watch = stopper ? setInterval(() => { if (!onScreen() && !stopper.signal.aborted) stopper.abort(); }, 200) : null;
      try {
        const plan = await planFromFile(file, { signal: stopper ? stopper.signal : null });
        clearInterval(watch);
        status.remove();
        if (!plan) {
          if (stopper && stopper.signal.aborted) toast('The plan was not added.');
          return;
        }
        await edit({ ...plan, isNew: true });
      } catch (err) {
        status.remove();
        if (!err || !err.userMessage) { if (window.ErrorLog) window.ErrorLog.note(err, 'plan markup: open'); }
        toast((err && err.userMessage) || 'Scope could not open that plan.');
      } finally { clearInterval(watch); busy = false; }
    });

    draw();
    return wrapEl;
  }

  // ---------- printing (report-print.js) ----------
  // What the certificate PDF shows for the plan: the marked-up copy, its
  // heading, and the note about the scale. Null when there is nothing to show.
  function forPrint(values, field) {
    const v = values || {};
    const list = Array.isArray(v[field.id]) ? v[field.id].filter((e) => e && typeof e === 'object') : [];
    if (!list.length) return null;
    const d = parseData(v[field.dataField || `${field.id}Data`]);
    const matched = (d && d.markedId && list.find((e) => e.id === d.markedId)) || null;
    const entry = matched || list.slice().reverse().find((e) => String(e.id || '').startsWith(MARK)) || null;
    if (!entry) return null;
    // v243 review (R1-2): the marks are only printed beside the picture
    // they were saved with. Any other copy prints as it is: its own key and
    // note are on it.
    if (!matched) return { entry, caption: 'Builder\'s plan, marked up', note: '' };
    const m = marksOf(d);
    const verb = markCount(m) ? 'marked up' : 'added';
    const caption = `Builder's plan (${verb} by ${(d && d.by) || 'the technician'}${d && d.at ? `, ${fmtDay(d.at)}` : ''})`;
    const L = lengthsOf(m);
    // v243 review (R3-6): the note about the scale is on the picture
    // itself; only the barrier's total is said again under it, as words.
    const note = L.scaled && m.lines.length ? `Termite barrier line: ${L.barrierText} in total (from the scale set on the plan).` : '';
    return { entry, caption, note };
  }

  // A line for the history (report.js summariseValue), or null.
  function summarise(value) {
    if (typeof value === 'string' && value.startsWith('{"plan":1')) {
      const d = parseData(value);
      if (!d) return null;
      const m = marksOf(d);
      const n = (x, one) => `${x} ${one}${x === 1 ? '' : 's'}`;
      return `Plan marks: ${n(m.lines.length, 'barrier line')}, ${n(m.labels.length, 'label')}, ${n(m.measures.length, 'measurement')}${m.scale ? ', scale set' : ''}`;
    }
    if (Array.isArray(value) && value.length && value.every((e) => e && typeof e === 'object' && String(e.id || '').startsWith('pln-'))) {
      return value.some((e) => String(e.id).startsWith(MARK)) ? 'Builder\'s plan, marked up' : 'Builder\'s plan';
    }
    return null;
  }

  // ---------- the demo's sample plan ----------
  // Drawn here: a simple slab outline with its dimensions, at 100 pixels to
  // the metre (16.0 m across the top). Not a real builder's plan, and it says so.
  async function samplePlanBlob() {
    const W = 2400;
    const H = 1700;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, W, H);
    const font = (px, bold) => `${bold ? '700 ' : ''}${px}px Arial, Helvetica, sans-serif`;
    // Title block.
    g.strokeStyle = '#222';
    g.lineWidth = 3;
    g.strokeRect(20, 20, W - 40, H - 40);
    g.fillStyle = '#222';
    g.font = font(44, true);
    g.textBaseline = 'alphabetic';
    g.fillText('SAMPLE PLAN - for trying Scope. Not a real builder\'s plan.', 60, 95);
    g.font = font(30);
    g.fillText('Lot 112, sample estate. Slab plan. Dimensions in metres.', 60, 140);
    // The lot boundary.
    g.setLineDash([24, 14]);
    g.lineWidth = 3;
    g.strokeStyle = '#777';
    g.strokeRect(160, 230, 2080, 1380);
    g.setLineDash([]);
    // The slab: an L shape, 16.0 m by 11.0 m with a garage notch.
    const S = (x, y) => [300 + x * 100, 350 + y * 100];
    const outline = [S(0, 0), S(16, 0), S(16, 11), S(6, 11), S(6, 7), S(0, 7)];
    g.fillStyle = '#eef2f6';
    g.strokeStyle = '#111';
    g.lineWidth = 8;
    g.beginPath();
    outline.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
    g.closePath();
    g.fill();
    g.stroke();
    // Rooms.
    g.lineWidth = 3;
    g.strokeStyle = '#555';
    const wall = (a, b) => { g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); };
    wall(S(6, 0), S(6, 7));
    wall(S(11, 0), S(11, 11));
    wall(S(11, 5), S(16, 5));
    wall(S(0, 4), S(6, 4));
    g.fillStyle = '#333';
    g.font = font(34, true);
    g.textAlign = 'center';
    [['GARAGE', 3, 2], ['LIVING', 8.5, 4], ['BED 1', 13.5, 2.5], ['BED 2', 13.5, 8], ['LAUNDRY', 3, 5.6], ['KITCHEN', 8.5, 9]].forEach(([t, x, y]) => {
      const p = S(x, y);
      g.fillText(t, p[0], p[1]);
    });
    // Service penetrations.
    g.font = font(24);
    g.strokeStyle = '#1a1a1a';
    g.lineWidth = 3;
    [[2.2, 6.2, 'WM'], [9.5, 10.2, 'SINK'], [15.2, 6.2, 'WC'], [12, 10.3, 'SHR'], [10.6, 0.6, 'HWS']].forEach(([x, y, t]) => {
      const p = S(x, y);
      g.fillStyle = '#fff';
      g.beginPath(); g.arc(p[0], p[1], 16, 0, Math.PI * 2); g.fill(); g.stroke();
      g.fillStyle = '#1a1a1a';
      g.fillText(t, p[0], p[1] + 48);
    });
    // Dimension lines, as a builder's plan has them.
    g.strokeStyle = '#000';
    g.fillStyle = '#000';
    g.lineWidth = 3;
    g.font = font(36, true);
    const dimH = (x0, x1, y, text) => {
      wall([x0, y], [x1, y]);
      wall([x0, y - 20], [x0, y + 20]);
      wall([x1, y - 20], [x1, y + 20]);
      g.textAlign = 'center';
      g.fillText(text, (x0 + x1) / 2, y - 16);
    };
    const dimV = (x, y0, y1, text) => {
      wall([x, y0], [x, y1]);
      wall([x - 20, y0], [x + 20, y0]);
      wall([x - 20, y1], [x + 20, y1]);
      g.save();
      g.translate(x + 18, (y0 + y1) / 2);
      g.rotate(-Math.PI / 2);
      g.textAlign = 'center';
      g.fillText(text, 0, 30);
      g.restore();
    };
    dimH(300, 1900, 300, '16.0');
    dimH(300, 900, 1120, '6.0');
    dimV(1960, 350, 1450, '11.0');
    dimV(240, 350, 1050, '7.0');
    // North point.
    g.textAlign = 'center';
    g.font = font(36, true);
    g.beginPath(); g.moveTo(2150, 330); g.lineTo(2125, 400); g.lineTo(2175, 400); g.closePath(); g.fill();
    g.fillText('N', 2150, 315);
    const blob = await toJpeg(c);
    return { blob, w: W, h: H };
  }

  window.PlanMarkup = {
    render, forPrint, summarise, planFromFile, flatten, samplePlanBlob, lengthsOf, scaleNote,
    MAX_FILE_BYTES, MAX_EDGE,
    // For the suite: the editor on screen (its view and marks), and pdf.js.
    _editor: () => openEditorNow,
    _loadPdfJs: loadPdfJs,
  };
})();
