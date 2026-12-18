// plan-pdf-worker.js (v244 fix M7): opens a builder's plan PDF and draws its
// pages away from the screen's own thread, so a page that takes a long time
// to draw (one huge line, say) never freezes the app: Cancel and the time
// limit can still be tapped, and stop it by closing this worker.
//
// Started by plan-markup.js as a module worker, one per plan being opened.
// pdf.js (vendor/pdfjs) runs inside it, with its own reading part in the
// same thread (no worker inside a worker).
//
// Messages in:
//   { type: 'open', file (Blob), lib, workerLib, wasmUrl }  (full URLs)
//   { type: 'render', id, n, maxEdge }
// Messages out:
//   { type: 'loaded' }  (pdf.js is fetched and ready; the file is opened next)
//   { type: 'opened', pages }
//   { type: 'error', code: 'unsupported' | 'password' | 'damaged' }
//   { type: 'rendered', id, bitmap (ImageBitmap), w, h, imageFailed }
//   { type: 'error', id, code: 'draw' }
// 'unsupported' means this browser cannot draw here: plan-markup.js then
// draws on the page itself, as before v244.

let lib = null;
let pdfDoc = null;

// pdf.js draws into canvases it makes for itself (masks, patterns): here
// they are OffscreenCanvases, since a worker has no page to make them on.
class OffscreenCanvasFactory {
  create(width, height) {
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
  }
  reset(cc, width, height) {
    if (!cc.canvas) throw new Error('Canvas is not specified');
    if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
    cc.canvas.width = width;
    cc.canvas.height = height;
  }
  destroy(cc) {
    if (cc.canvas) { cc.canvas.width = 0; cc.canvas.height = 0; }
    cc.canvas = null;
    cc.context = null;
  }
  getNoAlphaContext(canvas) {
    return canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  }
}

// The colour filters pdf.js would make as page elements are left out (as
// pdf.js does itself where there is no page): nothing a plan needs.
class NoFilterFactory {
  addFilter() { return 'none'; }
  addHCMFilter() { return 'none'; }
  addAlphaFilter() { return 'none'; }
  addLuminosityFilter() { return 'none'; }
  addKnockoutFilter() { return 'none'; }
  addHighlightHCMFilter() { return 'none'; }
  addSelectionHCMFilter() { return 'none'; }
  addSelectionFilter() { return 'none'; }
  createSelectionStyle() { return null; }
  destroy() {}
}

// As plan-markup.js's imageFailed: a picture on the page pdf.js could not
// decode is kept by it as null, under an id with the page in it.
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

function canDrawHere() {
  try {
    if (typeof OffscreenCanvas !== 'function') return false;
    const c = new OffscreenCanvas(1, 1);
    return !!c.getContext('2d') && typeof c.transferToImageBitmap === 'function';
  } catch (e) { return false; }
}

async function open(m) {
  if (!canDrawHere()) { self.postMessage({ type: 'error', code: 'unsupported' }); return; }
  try {
    if (!lib) {
      // The reading part first: pdf.js then uses it in this same thread.
      // Loaded in a worker, it would take this worker over as its own (it
      // sets itself up on any worker that can post): hidden from it while
      // it loads, so it only sets itself up for pdf.js here.
      const post = Object.getOwnPropertyDescriptor(self, 'postMessage');
      self.postMessage = null;
      try { await import(m.workerLib); } finally {
        if (post) Object.defineProperty(self, 'postMessage', post); else delete self.postMessage;
      }
      if (!self.pdfjsWorker || !self.pdfjsWorker.WorkerMessageHandler) throw new Error('no reader');
      lib = await import(m.lib);
      lib.GlobalWorkerOptions.workerSrc = m.workerLib;
    }
  } catch (e) {
    // No signal for the first fetch, or a browser that cannot load it
    // here: the page tries itself, and says so in its own words.
    lib = null;
    self.postMessage({ type: 'error', code: 'unsupported' });
    return;
  }
  // v244 review (R1-M7-a): the reader is here (its first fetch can be slow
  // on weak signal): only now does the plan's time limit start.
  self.postMessage({ type: 'loaded' });
  try {
    const data = new Uint8Array(await m.file.arrayBuffer());
    const task = lib.getDocument({
      data, isEvalSupported: false, useWorkerFetch: false, enableXfa: false,
      useWasm: false, wasmUrl: m.wasmUrl,
      disableFontFace: true, useSystemFonts: false,
      CanvasFactory: OffscreenCanvasFactory, FilterFactory: NoFilterFactory,
    });
    pdfDoc = await task.promise;
    self.postMessage({ type: 'opened', pages: pdfDoc.numPages });
  } catch (e) {
    self.postMessage({ type: 'error', code: e && e.name === 'PasswordException' ? 'password' : 'damaged' });
  }
}

async function render(m) {
  try {
    if (!pdfDoc) throw new Error('not open');
    const page = await pdfDoc.getPage(m.n);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(m.maxEdge / Math.max(base.width, base.height), 8);
    const vp = page.getViewport({ scale });
    const w = Math.max(1, Math.floor(vp.width));
    const h = Math.max(1, Math.floor(vp.height));
    const canvas = new OffscreenCanvas(w, h);
    await page.render({ canvas, viewport: vp, background: '#ffffff' }).promise;
    const failed = imageFailed(page, m.n);
    const bitmap = canvas.transferToImageBitmap();
    try { page.cleanup(); } catch (e) { /* nothing to free */ }
    self.postMessage({ type: 'rendered', id: m.id, bitmap, w, h, imageFailed: failed }, [bitmap]);
  } catch (e) {
    self.postMessage({ type: 'error', id: m.id, code: 'draw' });
  }
}

self.onmessage = (e) => {
  const m = (e && e.data) || {};
  if (m.type === 'open') open(m);
  else if (m.type === 'render') render(m);
};
