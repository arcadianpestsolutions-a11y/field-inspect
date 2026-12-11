// Blob backup to Supabase Storage — the durable half of sync.
//
// sync.js moves records (jobs, reports, capture metadata). This module
// moves the bytes those records point at: site photos, voice memos, inspection
// video, and the photos attached to report sections. Records are small and
// live in Postgres; bytes are large and live in the `inspection-media` bucket,
// referenced by an object path.
//
// Everything here is best-effort by design. A failed upload must never break
// the local save — the technician is standing in a subfloor with one bar of
// signal, and the local IndexedDB copy is still intact. Failed uploads are
// retried on the next full sync, because that sync re-checks every record for
// a missing path rather than trusting a queue.
(() => {
  'use strict';

  if (!window.supabaseClient) {
    console.warn('[media] Supabase not configured — media backup unavailable.');
    return;
  }
  const supabaseClient = window.supabaseClient;
  const BUCKET = 'inspection-media';

  // Keep a real extension on stored objects so the bucket stays browsable and
  // a downloaded file opens in the right app without renaming.
  const EXT_BY_TYPE = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
    'video/webm': 'webm', 'video/mp4': 'mp4', 'video/quicktime': 'mov',
    'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg',
  };

  function extFor(blob) {
    const type = (blob && blob.type) || '';
    if (EXT_BY_TYPE[type]) return EXT_BY_TYPE[type];
    // MediaRecorder hands back types like "video/webm;codecs=vp9,opus".
    const base = type.split(';')[0].trim();
    if (EXT_BY_TYPE[base]) return EXT_BY_TYPE[base];
    if (base.startsWith('image/')) return 'jpg';
    if (base.startsWith('video/')) return 'webm';
    if (base.startsWith('audio/')) return 'webm';
    return 'bin';
  }

  // Paths are grouped by job so a whole job's evidence can be found, exported,
  // or removed as one unit — which is what a three-year retention policy and a
  // subject-access request both actually need.
  function pathFor(jobId, kind, id, blob) {
    return `${jobId}/${kind}/${id}.${extFor(blob)}`;
  }

  // The type the bucket is told (v203). Since migration 055 it takes only the
  // kinds of file the app makes, so the recorder's codec note
  // ("audio/webm;codecs=opus") is left off: the type is the part before it.
  // A blob with no type at all is sent as unknown and the bucket refuses it,
  // which keeps it on the phone, listed as not uploaded, rather than storing
  // a file nobody can say what it is.
  function contentTypeFor(blob) {
    const base = String((blob && blob.type) || '').split(';')[0].trim().toLowerCase();
    return base || 'application/octet-stream';
  }

  // v223: an upload that says why it failed, so sync.js can tell a file the
  // bucket will never take (too big, a type it refuses, a folder its rules
  // refuse) from no signal, and try the first much less often. Resolves
  // { path } or { path: null, error }. The error holds the storage answer
  // (status and message) only, never anything personal.
  let lastError = null;
  // v224 (migration 070): only the report PDF is ever replaced. Every other
  // file is named after the one photo or voice note it holds, so a second
  // upload of the same name is the same bytes again (a retry whose first
  // answer was lost), and "already there" is the upload done. Asking to
  // overwrite would be refused once the report is signed, and the photo
  // would stay listed as not uploaded for ever.
  const replaceable = (path) => /\/report\/report\.pdf$/.test(String(path || ''));
  const alreadyThere = (e) => {
    const code = String((e && (e.statusCode || e.status)) || '');
    return code === '409' || /already exists|duplicate/i.test(String((e && (e.message || e.error)) || ''));
  };
  async function uploadWithReason(path, blob) {
    if (!blob || !path) return { path: null, error: null };
    try {
      const { error } = await supabaseClient.storage
        .from(BUCKET)
        .upload(path, blob, { upsert: replaceable(path), contentType: contentTypeFor(blob) });
      if (error && !(alreadyThere(error) && !replaceable(path))) throw error;
      return { path, error: null };
    } catch (e) {
      const err = { message: String((e && e.message) || e), status: (e && e.status) || null, statusCode: (e && e.statusCode) || null };
      lastError = { path, ...err };
      console.warn('[media] upload failed for', path, '-', err.message);
      return { path: null, error: err };
    }
  }
  // Returns the stored path, or null if the upload didn't happen. A retry of
  // a file already stored counts as done (above); the report PDF overwrites.
  async function uploadBlob(path, blob) {
    return (await uploadWithReason(path, blob)).path;
  }
  const lastUploadError = () => lastError;

  async function downloadBlob(path) {
    if (!path) return null;
    try {
      const { data, error } = await supabaseClient.storage.from(BUCKET).download(path);
      if (error) throw error;
      return data || null;
    } catch (e) {
      console.warn('[media] download failed for', path, '-', e.message || e);
      return null;
    }
  }

  async function removeBlobs(paths) {
    const list = (paths || []).filter(Boolean);
    if (!list.length) return;
    try {
      const { error } = await supabaseClient.storage.from(BUCKET).remove(list);
      if (error) throw error;
    } catch (e) {
      console.warn('[media] remove failed:', e.message || e);
    }
  }

  // Lists every object stored under a job, so job deletion can clean up the
  // bucket instead of leaving orphaned bytes behind forever.
  async function listJobPaths(jobId) {
    const found = [];
    for (const kind of ['capture', 'memo', 'report']) {
      try {
        const { data, error } = await supabaseClient.storage.from(BUCKET).list(`${jobId}/${kind}`, { limit: 1000 });
        if (error) throw error;
        for (const entry of data || []) found.push(`${jobId}/${kind}/${entry.name}`);
      } catch (e) {
        console.warn('[media] list failed for', jobId, kind, '-', e.message || e);
      }
    }
    return found;
  }

  window.Media = { BUCKET, pathFor, contentTypeFor, uploadBlob, uploadWithReason, lastUploadError, downloadBlob, removeBlobs, listJobPaths };
})();
