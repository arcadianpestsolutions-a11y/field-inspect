// Every photo, before it is kept (v129).
//
// Since v129 photos come from the phone's own camera app (or its gallery)
// rather than a viewfinder inside Scope: better focus, flash and low light,
// which is what a subfloor needs. The catch is size. A phone camera photo is
// 3 to 12 MB at 4000 pixels across, and every one of them is stored on the
// phone, uploaded, and read by the AI, which refuses images over about 5 MB.
//
// So each one is made a sensible size here: at most 2048 pixels on its long
// side, saved as a JPEG. That is far more than a report page or an AI read
// needs, and keeps fine detail (frass, mud tubes, a moisture reading on a
// meter screen) clear when zoomed. Typically 400 KB to 1 MB.
//
// It is drawn through an <img>, which applies the photo's own rotation
// (EXIF), so a portrait shot stays portrait. If anything at all goes wrong
// (an image the browser cannot decode, no canvas, out of memory) the
// ORIGINAL file is kept: a photo too big is a nuisance, a photo lost is not
// acceptable.
//
// EXPOSES: window.PhotoPrep = { prepare, prepareChecked, refusedMessage, MAX_EDGE, QUALITY }

(() => {
  'use strict';

  const MAX_EDGE = 2048;
  const QUALITY = 0.85;
  // Already small and already a JPEG: leave it exactly as it is.
  const SMALL_ENOUGH_BYTES = 900 * 1024;

  function loadImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('could not decode the photo')); };
      img.src = url;
    });
  }

  // The same, saying whether the file is a photo this browser could read
  // (v211, button-mash M15): { blob, readable }. Not readable: an empty
  // file, one that says it is not an image (a PDF, a text file), or one that
  // will not decode. The inspection screen refuses those rather than keep
  // one as the report's cover, where it showed as a broken picture.
  async function prepareChecked(file, { maxEdge = MAX_EDGE, quality = QUALITY, smallEnough = SMALL_ENOUGH_BYTES } = {}) {
    if (!file || !(file instanceof Blob) || !file.size) return { blob: file, readable: false };
    if (!/^image\//.test(file.type || 'image/')) return { blob: file, readable: false };
    let img;
    try {
      img = await loadImage(file);
    } catch (e) {
      console.warn('[photo-prep] could not read the photo:', (e && e.message) || e);
      return { blob: file, readable: false };
    }
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) return { blob: file, readable: false };
    try {
      const longEdge = Math.max(w, h);
      if (longEdge <= maxEdge && file.type === 'image/jpeg' && file.size <= smallEnough) return { blob: file, readable: true };
      const scale = Math.min(1, maxEdge / longEdge);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const g = canvas.getContext('2d');
      if (!g) return { blob: file, readable: true };
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      // Never swap a photo for something bigger, or for nothing.
      if (!out || !out.size || (out.size >= file.size && longEdge <= maxEdge)) return { blob: file, readable: true };
      return { blob: out, readable: true };
    } catch (e) {
      console.warn('[photo-prep] kept the original photo:', (e && e.message) || e);
      return { blob: file, readable: true };
    }
  }

  // The photo made a sensible size, or the original if that fails.
  async function prepare(file, opts) {
    return (await prepareChecked(file, opts)).blob;
  }

  // v248 (audit OPS-4): 24 phone photos came to about 41 MB, more than one AI
  // request may hold, after minutes of uploading. Photos that fit go as they
  // are, so the AI keeps every detail; a set that does not is redrawn
  // smaller, one at a time (a phone cannot hold 24 open at once).
  const AI_SEND_BYTES = 14 * 1024 * 1024;
  const AI_SMALL_EDGE = 1568;
  async function fitForAi(blobs, limit) {
    const max = limit || AI_SEND_BYTES;
    const size = (list) => list.reduce((n, b) => n + ((b && b.size) || 0), 0);
    if (size(blobs) <= max) return blobs;
    const out = [];
    for (const b of blobs) out.push(await prepare(b, { maxEdge: AI_SMALL_EDGE, quality: 0.8, smallEnough: 0 }));
    if (size(out) > max * 1.4) throw new Error('These photos are too big to send to the AI together. Try again with fewer photos.');
    return out;
  }

  // v226 (bug hunt TAP-2): what to say when files were not kept, in the
  // inspection screen's words, for every place photos come in.
  function refusedMessage(refused, total) {
    if (!refused) return '';
    if (refused === total) {
      return total === 1 ? 'That file is not a photo Scope can read, so it was not kept. Take the photo again.'
        : 'Those files are not photos Scope can read, so none was kept. Take the photo again.';
    }
    return `${refused} of those files ${refused === 1 ? 'is not a photo' : 'are not photos'} Scope can read, so ${refused === 1 ? 'it was' : 'they were'} not kept.`;
  }

  window.PhotoPrep = { prepare, prepareChecked, fitForAi, refusedMessage, MAX_EDGE, QUALITY };
})();
