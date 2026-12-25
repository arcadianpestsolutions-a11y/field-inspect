// ---------------------------------------------------------------------------
// kept-copies.js - v234: a frozen copy of every signed report.
//
// WHY       Tal, 16 Dec 2026. Asked "Keep a frozen copy of each report as
//           signed?", he said "yes to all keep on". Until now Scope kept
//           only the report as it stands now: changes after signing are in
//           its history (long answers cut to 140 characters), and the copy on
//           the client's link (report.pdf) is replaced on every change.
//
// WHAT      When a report is signed, and each time a change to it is saved
//           after signing, the device that did it draws the report's PDF
//           (the same maker the client's copy comes from, drawn quietly),
//           takes its SHA-256 and keeps it:
//             1. on this device first, in its own small database, so the
//                copy is never lost while it waits for signal;
//             2. then in Scope's cloud, bucket "signed-copies", at
//                  <job id>/v<NN>-<sha256>.pdf
//                The rules (migration 078) let the business ADD a copy and
//                never replace or delete one. Only the owner (and the person
//                whose device made it) can read one back. The client's link
//                copy lives in another bucket and never touches these.
//           A line goes in the report's history (event 'copy-kept'): which
//           copy, signed or changed when, who, SHA-256, size and where it is
//           kept. It is not an amendment: nothing in the report changes and
//           the printout never shows it (report-print.js prints only the
//           answers changed after signing).
//             "Signed copy 1 (signed 12 Dec 2026 3:04 pm AEDT)"
//             "Version 2 (changed 14 Dec 2026 9:12 am AEDT)"
//
// OFFLINE   The copy is made on the device at signing and waits there like a
//           photo: tried after each sync and when signal comes back, waiting
//           longer after each failure (1 minute doubling to an hour; a day
//           when the store refuses the file outright). The sync bar counts it
//           ("1 signed copy still to upload"). Signing never waits for it.
//           Photos not on this device yet: it waits for them (never a copy
//           with a photo left out), and is made after a later sync.
//
// NEVER     - from a subcontractor's phone (their report is the business's
//             to check first);
//           - invented: a report signed before v234 has no copy as signed,
//             and the history and the records pack say so;
//           - replaced or deleted by the app (upload never asks to overwrite;
//             nothing here removes a file).
//
// EMAILS    The report email attaches a PDF drawn for the email. emailNote()
//           records which kept copy it was drawn from (the same report) and
//           the SHA-256 of the file actually sent, honestly: a new drawing is
//           not byte for byte the kept file.
//
// DEMO      ?demo=1 keeps the copies on the device only, nothing uploaded.
//
// EXPOSES   window.KeptCopies = { init, enabled, keepSoon, keepNow, idle,
//             noteAmended, decide, entriesOf, label, whenWords, title,
//             fileName, mayOpen, open, fetchCopy, forPack, emailNote,
//             blobFor, pendingCount, isWaiting, isConflict, uploadPending,
//             runDue, checkMerged, copySig, noneReason, noneWhy,
//             serverList, subJob, SINCE, BUCKET, pathFor, when, _io,
//             _state, _reset }
//
// v234 REVIEW (16 Dec 2026)
//           - A name already taken in the cloud is read back and compared;
//             a different file there leaves the copy on this device,
//             marked, and the owner is told (SEC-3).
//           - Copies are matched on the report less where its photos are
//             stored (copySig), so an email after the photos upload still
//             names its kept copy (R2-1).
//           - A subcontractor's report is kept on the business's device when
//             it is reviewed or sent: "Reviewed copy 1" (R2-2). Why a report
//             has no copy is said only when true (noneReason).
//           - Changes from two devices that met in a sync are kept as one
//             more version (checkMerged, R2-3).
//           - The records pack lists the server's own record of the files
//             (serverList, migration 078 signed_copies_of) (SEC-1).
// DEPENDS   DB, ReportPrint.generatePdfBlob; report.js calls init() with the
//           report's content signature, the history's actor and the photo
//           check. Optional: Sync, SyncUploadRetry, ErrorLog, Common.
// TESTS     tests/run-tests.js "(v234 frozen ...)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.KeptCopies) return;

  const BUCKET = 'signed-copies';
  const STORE = 'copies';
  const DUE_KEY = 'scope-kept-due-v1';
  const AMENDED_KEY = 'scope-kept-amended-v1';
  const WAIT_MS = 1200;
  const RETRY_FIRST_MS = 60 * 1000;
  const RETRY_MAX_MS = 60 * 60 * 1000;
  const REFUSED_MS = 24 * 60 * 60 * 1000;
  const STOP_IN_A_ROW = 3;
  // v255: the business's own clock (org.js timeZone).
  const clockNow = () => (window.Org && window.Org.clockName ? window.Org.clockName() : 'Sydney');
  const zoneNow = () => (window.Org && window.Org.timeZone ? window.Org.timeZone() : 'Australia/Sydney');
  // v234 review (R2-2): no Scope kept a copy before this moment (16 Dec 2026,
  // midnight in Sydney, the day v234 was built). A report signed earlier has
  // none because of that; one signed later and without a copy has another
  // reason, and is never told this one.
  const SINCE = Date.UTC(2026, 11, 15, 13, 0, 0);
  // v234 review (R2-3): how far back a sync's merge is checked for changes
  // that came together from two devices with no copy of the result.
  const MERGE_LOOK_MS = 30 * 24 * 60 * 60 * 1000;

  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  const note = (err, where) => { try { if (window.ErrorLog) window.ErrorLog.note(err, where); } catch (e) { /* nothing */ } };
  const isSub = () => !!(window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub());

  // From report.js: sig(report) (what the client's PDF shows that can
  // change after signing), actor() (who, for the history) and
  // photosMissing(job, report) (photos the PDF would show that are not here).
  const deps = { sig: null, actor: null, photosMissing: null };
  function init(d) { Object.assign(deps, d || {}); }

  // v234 review (R2-1): the signature a kept copy is matched on. The
  // report's own signature less what only says where a photo is stored:
  // sync writes each photo's `path` into the report once it uploads, which
  // changes nothing the PDF shows, and an email of the unchanged report then
  // matched no kept copy.
  function copySig(report) {
    if (!deps.sig || !report) return '';
    try {
      const sections = JSON.parse(JSON.stringify(report.sections || {}, (k, v) => (k === 'blob' || k === 'path' ? undefined : v)));
      return String(deps.sig({ ...report, sections }) || '');
    } catch (e) { return ''; }
  }

  // v234 review (R2-2): a subcontractor's job, seen by the business, and
  // whether the business has reviewed (or sent) the report as now signed.
  function subJob(job) {
    try { return !!(job && job.assignedTo && window.Org && window.Org.isSubcontractorEmail && window.Org.isSubcontractorEmail(job.assignedTo)); } catch (e) { return false; }
  }
  function reviewedNow(job, report) {
    const S = window.Subcontractor;
    try {
      return !!(S && ((S.reviewState && S.reviewState(report).state === 'reviewed') || (S.signedByHost && S.signedByHost(report, job && job.assignedTo))));
    } catch (e) { return false; }
  }

  // The suite switches it on for its own tests; every other test signs
  // reports without drawing a copy in the background.
  const state = { testOn: false };
  function enabled() {
    if (isSub()) return false;
    if (window.IS_TEST && !state.testOn) return false;
    return !!(window.crypto && window.crypto.subtle);
  }

  // ---------- Times (the business's clock, with the zone) ----------
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let zoneFmt = null;
  let zoneFor = '';
  function parts(ms) {
    const TZ = zoneNow();
    if (!zoneFmt || zoneFor !== TZ) {
      zoneFor = TZ;
      zoneFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
    }
    const o = {};
    for (const x of zoneFmt.formatToParts(new Date(Number(ms)))) o[x.type] = x.value;
    return { y: o.year, m: Number(o.month), d: Number(o.day), hour: Number(o.hour) % 24, min: o.minute, zone: o.timeZoneName || `${clockNow()} time` };
  }
  // "12 Dec 2026 3:04 pm AEDT"
  function when(ms) {
    if (!ms || !Number.isFinite(Number(ms))) return '';
    const z = parts(ms);
    return `${z.d} ${MONTHS[z.m - 1]} ${z.y} ${z.hour % 12 === 0 ? 12 : z.hour % 12}:${z.min} ${z.hour < 12 ? 'am' : 'pm'} ${z.zone}`;
  }
  // "12 Dec 2026"
  function day(ms) {
    if (!ms || !Number.isFinite(Number(ms))) return '';
    const z = parts(ms);
    return `${z.d} ${MONTHS[z.m - 1]} ${z.y}`;
  }

  // ---------- The history's lines ----------
  const isEntry = (e) => !!e && typeof e === 'object' && e.event === 'copy-kept';
  function entriesOf(report) {
    const log = report && Array.isArray(report.auditLog) ? report.auditLog : [];
    return log.filter(isEntry).slice().sort((a, b) => ((Number(a.version) || 0) - (Number(b.version) || 0)) || ((a.at || 0) - (b.at || 0)));
  }
  // v234 review (R2-2): 'reviewed' is a subcontractor's report, kept on the
  // business's device when it was marked reviewed or sent to the client.
  function label(e) {
    const n = Number(e && e.version) || 1;
    if (e && e.kind === 'signed') return `Signed copy ${n}`;
    if (e && e.kind === 'reviewed') return `Reviewed copy ${n}`;
    return `Version ${n}`;
  }
  function whenWords(e) {
    if (!e) return '';
    if (e.kind === 'signed') return `signed ${when(e.of || e.at)}`;
    if (e.kind === 'reviewed') return `reviewed ${when(e.at)}`;
    return `changed ${when(e.changedAt || e.at)}`;
  }
  const title = (e) => `${label(e)} (${whenWords(e)})`;
  // "Signed copy 1 - as signed 12 Dec 2026.pdf", "Version 2 - as changed 14 Dec 2026.pdf"
  function fileName(e) {
    const k = e && e.kind;
    const as = k === 'signed' ? 'signed' : k === 'reviewed' ? 'reviewed' : 'changed';
    const ms = k === 'signed' ? (e.of || e.at) : k === 'reviewed' ? e.at : (e.changedAt || e.at);
    return `${label(e)} - as ${as} ${day(ms)}.pdf`;
  }

  // v234 review (R2-2): why a signed report has no copy as signed, said only
  // when it is true. 'before': signed before any Scope kept copies; 'sub': a
  // subcontractor's report the business has not reviewed or sent yet;
  // 'unknown': none has reached this device (made on the device it was
  // signed on; or signed on a Scope older than v234).
  function noneReason(report, job) {
    if (!report || !report.finalizedAt) return '';
    if (Number(report.finalizedAt) < SINCE) return 'before';
    if (subJob(job) && !reviewedNow(job, report)) return 'sub';
    return 'unknown';
  }
  const NONE_WHY = {
    before: 'it was signed before Scope began keeping copies (December 2026, Scope v234)',
    sub: 'it is a subcontractor\'s report: its copy is kept when the business marks it reviewed or sends it to the client',
    unknown: 'none has reached this device. A copy is made on the device the report was signed on and uploads when that device has signal; a report signed on a version of Scope older than v234 has none',
  };
  const noneWhy = (code) => NONE_WHY[code] || NONE_WHY.unknown;
  const pad = (n) => String(n).padStart(2, '0');
  const pathFor = (jobId, version, sha) => `${jobId}/v${pad(version)}-${sha}.pdf`;

  // The answers changed after signing: how many, and the latest.
  function amendmentsOf(report) {
    const log = report && Array.isArray(report.auditLog) ? report.auditLog : [];
    let count = 0;
    let lastAt = 0;
    for (const e of log) {
      if (!e || !e.afterFinalize || e.event !== 'field-changed') continue;
      count += 1;
      lastAt = Math.max(lastAt, Number(e.at) || 0);
    }
    return { count, lastAt };
  }

  // What to keep for this report now, or null. Pure.
  //   mode 'signing': it has just been signed on this device;
  //   mode 'amended': a change after signing has just been saved here.
  //   mode 'reviewed' (v234 review, R2-2): the business has just reviewed or
  //     sent a subcontractor's report (no copy is made on their phone).
  //   locals: this device's own copies of the job (they count before their
  //     history line has synced anywhere).
  //   atSigning: how many changes after signing there were when it was
  //     signed (a copy still due from then is drawn later).
  function decide(report, mode, locals, atSigning) {
    if (!report || !report.finalizedAt) return null;
    const am = amendmentsOf(report);
    const mine = (locals || []).filter((r) => r && r.jobId === report.jobId);
    const entries = entriesOf(report);
    const ofThis = entries.filter((e) => e.of === report.finalizedAt).concat(mine.filter((r) => r.of === report.finalizedAt));
    if (ofThis.length) {
      const last = Math.max(...ofThis.map((e) => Number(e.amendments) || 0));
      if (am.count <= last) return null; // nothing changed since the last copy
    } else if (mode === 'amended') {
      if (!am.count) return null;
    } else if (mode !== 'signing' && mode !== 'reviewed') {
      return null;
    }
    const signedNow = mode === 'signing' && !ofThis.length
      && am.count === (Number.isFinite(Number(atSigning)) && atSigning !== null ? Number(atSigning) : am.count);
    const reviewed = mode === 'reviewed' && !ofThis.length;
    const version = Math.max(0, ...entries.map((e) => Number(e.version) || 0), ...mine.map((r) => Number(r.version) || 0)) + 1;
    return {
      kind: signedNow ? 'signed' : reviewed ? 'reviewed' : 'changed',
      version,
      amendments: am.count,
      changedAt: signedNow || reviewed ? null : (am.lastAt || Date.now()),
    };
  }

  // ---------- This device's own copies ----------
  const dbName = () => (window.IS_TEST ? 'scope-kept-copies-test' : window.IS_DEMO ? 'scope-kept-copies-demo' : 'scope-kept-copies');
  let dbPromise = null;
  // v247 (audit PROD-3): set when this phone deletes the business's work
  // (team-leave.js): nothing opens the copies again on this page.
  let closedForWipe = false;
  async function closeForWipe() {
    closedForWipe = true;
    if (dbPromise) { try { (await dbPromise).close(); } catch (e) { /* never opened */ } }
    dbPromise = null;
  }
  function openDb() {
    if (closedForWipe) return Promise.reject(new Error('closed'));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName(), 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
    return dbPromise;
  }
  const asPromise = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  async function store(mode) { return (await openDb()).transaction(STORE, mode).objectStore(STORE); }
  async function allLocal() { return (await asPromise((await store('readonly')).getAll())) || []; }
  async function localFor(jobId) { return jobId ? (await allLocal()).filter((r) => r && r.jobId === jobId) : []; }
  async function getLocal(id) { return (await asPromise((await store('readonly')).get(id))) || null; }
  async function putLocal(rec) { await asPromise((await store('readwrite')).put(rec)); return rec; }

  // What the history card shows without waiting: which copies are still on
  // this device only. Read again after every change.
  const waiting = new Set();
  // v234 review (SEC-3): copies whose name in the cloud is held by a
  // different file. Kept on this device, never counted as uploaded.
  const conflicts = new Set();
  async function refreshCache() {
    try {
      const all = await allLocal();
      waiting.clear();
      conflicts.clear();
      for (const r of all) {
        if (r.conflict && r.blob) conflicts.add(r.sha256);
        else if (r.blob && !r.uploadedAt && !window.IS_DEMO) waiting.add(r.sha256);
      }
    } catch (e) { /* none known */ }
  }
  const isWaiting = (sha) => waiting.has(sha);
  const isConflict = (sha) => conflicts.has(sha);
  async function pendingCount() {
    if (window.IS_DEMO || (window.IS_TEST && !state.testOn)) return 0;
    try { return (await allLocal()).filter((r) => r.blob && !r.uploadedAt && !r.conflict).length; } catch (e) { return 0; }
  }
  function changed() {
    refreshCache().then(() => {
      try { window.dispatchEvent(new Event('scope-captures-changed')); } catch (e) { /* not a page */ }
      try { window.dispatchEvent(new CustomEvent('scope:kept-copies-changed')); } catch (e) { /* not a page */ }
    });
  }

  // Small maps kept across app opens: copies still due (photos not here yet,
  // or the app closed before one was drawn) and changes saved since the last.
  function readMap(key) { try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { return {}; } }
  function writeMap(key, m) { try { localStorage.setItem(key, JSON.stringify(m)); } catch (e) { /* asked again next time */ } }
  function setIn(key, jobId, v) { const m = readMap(key); if (v === undefined) delete m[jobId]; else m[jobId] = v; writeMap(key, m); }

  async function sha256Hex(bytes) {
    const digest = new Uint8Array(await window.crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ---------- Keeping one ----------
  function entryFor(rec) {
    return {
      at: rec.at,
      userId: rec.userId || null,
      userEmail: rec.userEmail || '',
      afterFinalize: false,
      schemaVersion: window.REPORT_SCHEMA_VERSION || null,
      event: 'copy-kept',
      version: rec.version,
      kind: rec.kind,
      of: rec.of,
      changedAt: rec.changedAt || null,
      amendments: rec.amendments,
      sha256: rec.sha256,
      size: rec.size,
      path: rec.path,
      bucket: BUCKET,
      sig: rec.sig || '',
    };
  }

  // The line goes on the report as it is now (read again), once.
  async function stamp(rec) {
    const fresh = await window.DB.getReport(rec.jobId);
    if (!fresh) return false;
    const log = Array.isArray(fresh.auditLog) ? fresh.auditLog.slice() : [];
    if (log.some((e) => isEntry(e) && e.sha256 === rec.sha256)) return false;
    const entry = entryFor(rec);
    log.push(entry);
    log.sort((a, b) => (Number(a && a.at) || 0) - (Number(b && b.at) || 0));
    await window.DB.saveReport({ ...fresh, auditLog: log });
    try { window.dispatchEvent(new CustomEvent('scope:copy-kept', { detail: { jobId: rec.jobId, entry } })); } catch (e) { /* nothing listening */ }
    return true;
  }

  async function keepOne(jobId, mode) {
    if (!enabled() || !jobId) return null;
    const [job, report] = await Promise.all([window.DB.getJob(jobId), window.DB.getReport(jobId)]);
    if (!job || !report || !report.finalizedAt) { setIn(DUE_KEY, jobId, undefined); setIn(AMENDED_KEY, jobId, undefined); return null; }
    const due = readMap(DUE_KEY)[jobId];
    const dueNow = due && due.of === report.finalizedAt ? due : null;
    const useMode = dueNow && (dueNow.mode === 'signing' || dueNow.mode === 'reviewed') ? dueNow.mode : mode;
    const am = amendmentsOf(report);
    // A change noted, but not saved yet: the save that brings it comes back here.
    // A change never saved (the app closed first) is forgotten after a day.
    let mark = readMap(AMENDED_KEY)[jobId];
    if (mark && Number(mark.count) > am.count && Date.now() - (Number(mark.at) || 0) > REFUSED_MS) {
      setIn(AMENDED_KEY, jobId, undefined);
      mark = null;
    }
    if (useMode === 'amended' && mark && Number(mark.count) > am.count) return null;
    const locals = await localFor(jobId);
    const plan = decide(report, useMode, locals, dueNow ? dueNow.amendments : undefined);
    if (mark && am.count >= Number(mark.count || 0)) setIn(AMENDED_KEY, jobId, undefined);
    if (!plan) { if (dueNow) setIn(DUE_KEY, jobId, undefined); return null; }
    // Never with a photo left out (the v226 rule for the client's copy):
    // kept as due and drawn after a later sync brings the photo here.
    const missing = deps.photosMissing ? Number(deps.photosMissing(job, report)) || 0 : 0;
    if (missing) {
      setIn(DUE_KEY, jobId, { mode: useMode, of: report.finalizedAt, amendments: dueNow ? dueNow.amendments : am.count, at: Date.now() });
      return { waiting: missing };
    }
    const sig = copySig(report);
    const drawn = await window.ReportPrint.generatePdfBlob(job, report, { quiet: true });
    if (!drawn || !drawn.size) throw new Error('the report PDF came out empty');
    const bytes = new Uint8Array(await drawn.arrayBuffer());
    const sha256 = await sha256Hex(bytes);
    const blob = drawn.type === 'application/pdf' ? drawn : new Blob([bytes], { type: 'application/pdf' });
    const actor = (deps.actor && deps.actor()) || { userId: null, userEmail: '' };
    const rec = {
      id: `${jobId}:${sha256}`,
      jobId,
      version: plan.version,
      kind: plan.kind,
      of: report.finalizedAt,
      changedAt: plan.changedAt,
      amendments: plan.amendments,
      at: Date.now(),
      sha256,
      size: blob.size,
      path: pathFor(jobId, plan.version, sha256),
      sig,
      userId: actor.userId || null,
      userEmail: actor.userEmail || '',
      blob,
      uploadedAt: null,
      fails: 0,
      nextAt: 0,
      refused: false,
    };
    // On this device first: from here it is never lost.
    await putLocal(rec);
    setIn(DUE_KEY, jobId, undefined);
    await stamp(rec);
    uploadSoon();
    return rec;
  }

  // One at a time, in order: a slow phone draws one PDF before the next.
  let chain = Promise.resolve();
  const running = new Map();
  function keepNow(jobId, mode) {
    const p = chain.then(() => keepOne(jobId, mode)).catch((e) => {
      console.warn('[kept copies] could not keep a copy:', (e && e.message) || e);
      note(e, 'kept copy: keep');
      return null;
    });
    chain = p.then(() => null, () => null);
    running.set(jobId, p);
    p.then(() => { if (running.get(jobId) === p) running.delete(jobId); changed(); });
    return p;
  }
  // A moment after the last save, so a burst of saves makes one copy.
  const timers = new Map();
  function keepSoon(jobId, mode) {
    if (!jobId || !enabled()) return;
    const prev = timers.get(jobId);
    const m = (prev && (prev.mode === 'signing' || prev.mode === 'reviewed')) ? prev.mode : mode;
    if (prev) clearTimeout(prev.t);
    // Signing: remembered at once, so a phone closed straight after still
    // draws it at the next open (never a copy invented later: the rule in
    // decide() says "changed" when anything changed meanwhile).
    if (m === 'signing' || m === 'reviewed') {
      window.DB.getReport(jobId).then((r) => {
        if (r && r.finalizedAt && !readMap(DUE_KEY)[jobId]) {
          setIn(DUE_KEY, jobId, { mode: m, of: r.finalizedAt, amendments: amendmentsOf(r).count, at: Date.now() });
        }
      }).catch(() => {});
    }
    const t = setTimeout(() => { timers.delete(jobId); keepNow(jobId, m); }, WAIT_MS);
    timers.set(jobId, { t, mode: m });
  }
  // What the history card says while a report has no copy yet: 'drawing'
  // (being kept now), 'due' (waiting for its photos) or null.
  function statusFor(jobId) {
    if (!jobId || !enabled()) return null;
    if (timers.has(jobId) || running.has(jobId)) return 'drawing';
    if (readMap(DUE_KEY)[jobId]) return 'due';
    return null;
  }
  // Resolves once nothing is waiting or being drawn for the job.
  async function idle(jobId) {
    for (let i = 0; i < 600; i += 1) {
      const busy = jobId ? (timers.has(jobId) || running.has(jobId)) : (timers.size > 0 || running.size > 0);
      if (!busy) return;
      // eslint-disable-next-line no-await-in-loop
      await (running.get(jobId) || new Promise((r) => setTimeout(r, 100)));
    }
  }

  // report.js appendAudit: an answer changed on a signed report. The copy is
  // made when the report is saved with it (scope:report-saved below).
  function noteAmended(report) {
    if (!report || !report.jobId || !report.finalizedAt || !enabled()) return;
    setIn(AMENDED_KEY, report.jobId, { count: amendmentsOf(report).count, at: Date.now() });
  }

  // A save of a signed report on this device (DB.saveReport says so).
  async function heal(jobId) {
    // A line lost to an older copy of the report saved over it: put back.
    try {
      const locals = await localFor(jobId);
      if (!locals.length) return;
      const report = await window.DB.getReport(jobId);
      if (!report) return;
      const have = new Set(entriesOf(report).map((e) => e.sha256));
      for (const rec of locals.sort((a, b) => a.at - b.at)) {
        // eslint-disable-next-line no-await-in-loop
        if (!have.has(rec.sha256)) await stamp(rec);
      }
      await keepMerged(jobId, locals);
    } catch (e) { console.warn('[kept copies] could not check the history:', (e && e.message) || e); }
  }
  // v234 review (R2-3): two devices changed a signed report before either
  // had synced. Each kept its own copy of its own change; sync put both
  // changes together, and no copy shows the report as it now stands. The
  // device that took part (it has a copy of this signing) keeps one more,
  // numbered after every copy it now knows of.
  async function keepMerged(jobId, given) {
    if (!enabled() || !jobId || timers.has(jobId) || running.has(jobId)) return false;
    if (readMap(AMENDED_KEY)[jobId] || readMap(DUE_KEY)[jobId]) return false;
    const report = await window.DB.getReport(jobId);
    if (!report || !report.finalizedAt) return false;
    const locals = given || await localFor(jobId);
    if (!locals.some((r) => r.of === report.finalizedAt)) return false;
    if (!decide(report, 'amended', locals)) return false;
    keepSoon(jobId, 'amended');
    return true;
  }
  // After a sync: each job this device kept a copy of lately.
  async function checkMerged() {
    if (!enabled()) return 0;
    let n = 0;
    try {
      const since = Date.now() - MERGE_LOOK_MS;
      const byJob = new Map();
      for (const r of await allLocal()) {
        if (!r || !r.jobId || (Number(r.at) || 0) < since) continue;
        if (!byJob.has(r.jobId)) byJob.set(r.jobId, []);
        byJob.get(r.jobId).push(r);
      }
      for (const jobId of byJob.keys()) {
        // eslint-disable-next-line no-await-in-loop
        if (await keepMerged(jobId, await localFor(jobId))) n += 1;
      }
    } catch (e) { console.warn('[kept copies] could not check merged changes:', (e && e.message) || e); }
    return n;
  }
  window.addEventListener('scope:report-saved', (ev) => {
    const d = (ev && ev.detail) || {};
    if (!d.jobId || !d.finalized || !enabled()) return;
    if (readMap(AMENDED_KEY)[d.jobId]) keepSoon(d.jobId, 'amended');
    else heal(d.jobId);
  });

  // ---------- Uploading (never replacing) ----------
  const alreadyThere = (e) => {
    const code = String((e && (e.statusCode || e.status)) || '');
    return code === '409' || /already exists|duplicate/i.test(String((e && (e.message || e.error)) || ''));
  };
  const io = {
    online: () => !(typeof navigator !== 'undefined' && navigator.onLine === false),
    signedIn: () => {
      try { return !!(window.Sync && typeof window.Sync.currentUser === 'function' && window.Sync.currentUser()); } catch (e) { return false; }
    },
    // Resolves { ok }, { ok: false, exists: true } or { ok: false, error }.
    // upsert is always false. v234 review (SEC-3): "already there" is NOT
    // the upload done: anyone in the business may add a file under a name,
    // and the server cannot check the bytes against the SHA-256 in it. The
    // file there is read back and compared first (uploadPending).
    async upload(path, blob) {
      const sc = window.supabaseClient;
      if (!sc || !sc.storage) return { ok: false, error: { message: 'Scope\'s cloud is not set up on this device' } };
      try {
        const { error } = await sc.storage.from(BUCKET).upload(path, blob, { upsert: false, contentType: 'application/pdf' });
        if (!error) return { ok: true };
        if (alreadyThere(error)) return { ok: false, exists: true };
        return { ok: false, error: { message: String(error.message || error), status: error.status || null, statusCode: error.statusCode || null } };
      } catch (e) {
        return { ok: false, error: { message: String((e && e.message) || e), status: (e && e.status) || null, statusCode: (e && e.statusCode) || null } };
      }
    },
    async download(path) {
      const sc = window.supabaseClient;
      if (!sc || !sc.storage) return null;
      const { data, error } = await sc.storage.from(BUCKET).download(path);
      if (error) throw error;
      return data || null;
    },
    isApple: () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
    // The person's own tap saves it: the share sheet on an iPhone, else a download.
    async deliver(file) {
      if (io.isApple() && navigator.canShare && navigator.share) {
        let ok = false;
        try { ok = navigator.canShare({ files: [file] }); } catch (e) { ok = false; }
        if (ok) {
          try { await navigator.share({ files: [file], title: file.name }); return 'shared'; } catch (e) {
            if (e && e.name === 'AbortError') return 'cancelled';
          }
        }
      }
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 120000);
      return 'downloaded';
    },
  };
  function canUpload() {
    if (window.IS_DEMO || isSub()) return false;
    if (window.IS_TEST && !state.testOn) return false;
    return io.signedIn() && io.online();
  }
  const refusedErr = (err) => {
    const R = window.SyncUploadRetry;
    if (R && typeof R.uploadRefused === 'function') return R.uploadRefused(err);
    return [err && err.status, err && err.statusCode].map((c) => Number(c) || 0).some((c) => c === 413 || c === 415);
  };
  const answeredErr = (err) => {
    const R = window.SyncUploadRetry;
    if (R && typeof R.serverAnswered === 'function') return R.serverAnswered(err);
    return [err && err.status, err && err.statusCode].map((c) => Number(c) || 0).some((c) => c >= 400 && c < 500 && c !== 408 && c !== 429);
  };

  // v234 review (SEC-3): whether the file already under this copy's name is
  // this copy. true: the same SHA-256; false: a different file, or one this
  // login may not read (the uploader can always read its own, so it is not
  // this device's); null: no answer (tried again later).
  async function sameInCloud(rec) {
    let blob = null;
    try {
      blob = await io.download(rec.path);
    } catch (err) {
      const e = err || {};
      const st = Number(e.statusCode || e.status) || 0;
      if (answeredErr(e) || (st >= 400 && st < 500 && st !== 408 && st !== 429) || /not found|object not found|denied|row-level/i.test(String(e.message || ''))) return false;
      return null;
    }
    if (!blob || !blob.size) return false;
    try {
      return (await sha256Hex(new Uint8Array(await blob.arrayBuffer()))) === rec.sha256;
    } catch (e) { return null; }
  }

  let uploading = null;
  // force: every copy now, whatever its wait (signal back, Sync now).
  async function uploadPending(force) {
    if (uploading) return uploading;
    uploading = (async () => {
      const out = { uploaded: 0, failed: 0, stopped: false };
      if (!canUpload()) return out;
      let inARow = 0;
      const now = Date.now();
      for (const rec of await allLocal()) {
        if (!rec || !rec.blob || rec.uploadedAt) continue;
        if (rec.conflict) continue;
        if (!force && (Number(rec.nextAt) || 0) > now) continue;
        if (force && rec.refused && (Number(rec.nextAt) || 0) > now) continue;
        // eslint-disable-next-line no-await-in-loop
        let r = (await io.upload(rec.path, rec.blob)) || {};
        // v234 review (SEC-3): its name is taken. Done only if the file
        // there is this very copy (read back, SHA-256 compared: an earlier
        // try of this device whose answer was lost). Otherwise the copy
        // stays on this device, marked, and the owner is told.
        if (r.exists) {
          // eslint-disable-next-line no-await-in-loop
          const there = await sameInCloud(rec);
          if (there === true) r = { ok: true };
          else if (there === false) {
            // eslint-disable-next-line no-await-in-loop
            const cur = (await getLocal(rec.id)) || rec;
            // eslint-disable-next-line no-await-in-loop
            await putLocal({ ...cur, conflict: true, nextAt: 0 });
            out.conflicts = (out.conflicts || 0) + 1;
            note(new Error('A signed copy of a report could not be uploaded: a different file already has its name in Scope\'s cloud. The copy stays on the device that made it.'), 'kept copy: name taken');
            continue;
          } else {
            r = { ok: false, error: { message: 'Could not read back the file already under this name', status: null } };
          }
        }
        // eslint-disable-next-line no-await-in-loop
        const fresh = (await getLocal(rec.id)) || rec;
        if (r.ok) {
          // In the cloud now: the bytes leave this device (the owner opens
          // it from the cloud), its record stays.
          // eslint-disable-next-line no-await-in-loop
          await putLocal({ ...fresh, uploadedAt: Date.now(), blob: null, fails: 0, nextAt: 0, refused: false });
          out.uploaded += 1;
          inARow = 0;
          continue;
        }
        out.failed += 1;
        const refused = refusedErr(r.error);
        const fails = (Number(fresh.fails) || 0) + 1;
        const wait = refused ? REFUSED_MS : Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * (2 ** (fails - 1)));
        // eslint-disable-next-line no-await-in-loop
        await putLocal({ ...fresh, fails, refused, nextAt: Date.now() + wait });
        if ((refused && fails === 1) || (!refused && fails === 3)) {
          note(new Error(`A signed copy of a report has not uploaded after ${fails} ${fails === 1 ? 'try' : 'tries'}: ${(r.error && r.error.message) || 'no answer from the server'}`), 'kept copy: upload');
        }
        if (answeredErr(r.error)) { inARow = 0; continue; }
        inARow += 1;
        if (inARow >= STOP_IN_A_ROW) { out.stopped = true; break; }
      }
      changed();
      return out;
    })();
    try { return await uploading; } finally { uploading = null; }
  }
  // 12 seconds after a copy is kept: after the client's link copy (made 8
  // seconds after the last save, report.js portalCopySoon) has taken the
  // same file from this device instead of drawing the report again.
  let uploadTimer = null;
  function uploadSoon() {
    if (!canUpload()) return;
    clearTimeout(uploadTimer);
    uploadTimer = setTimeout(() => { uploadPending(false).catch(() => {}); }, 12000);
  }

  // Copies still due (photos came down, the app was closed) and waiting
  // uploads, after each sync and when signal comes back.
  function runDue() {
    if (!enabled()) return;
    for (const jobId of Object.keys(readMap(DUE_KEY))) keepSoon(jobId, readMap(DUE_KEY)[jobId].mode || 'signing');
    for (const jobId of Object.keys(readMap(AMENDED_KEY))) if (!timers.has(jobId)) keepSoon(jobId, 'amended');
    // v234 review (R2-3): changes from two devices that met in the sync.
    return checkMerged();
  }
  if (!window.IS_TEST) {
    if (window.Sync && typeof window.Sync.onStatusChange === 'function') {
      window.Sync.onStatusChange((s) => { if (s && s.state === 'synced') { runDue(); uploadPending(false).catch(() => {}); } });
    }
    window.addEventListener('online', () => { setTimeout(() => { uploadPending(true).catch(() => {}); }, 4000); });
    setTimeout(() => { runDue(); refreshCache(); }, 6000);
  }

  // ---------- Opening one (the owner) ----------
  function mayOpen() {
    if (isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (!S || typeof S.isAdmin !== 'function') return true;
    try { return !!S.isAdmin(); } catch (e) { return false; }
  }

  // The kept file for a history line: this device first, then the cloud.
  // Checked against its SHA-256 either way. Resolves { blob, from } or
  // { blob: null, why, reason } ('offline', 'missing', 'mismatch').
  async function fetchCopy(jobId, e, opts) {
    const o = opts || {};
    const name = label(e);
    let local = null;
    try { local = (await localFor(jobId)).find((r) => r.sha256 === e.sha256 && r.path === e.path && r.blob) || null; } catch (err) { local = null; }
    let blob = local ? local.blob : null;
    let from = local ? 'device' : 'cloud';
    if (!blob) {
      if (window.IS_DEMO) return { blob: null, reason: 'missing', why: `${name} is not on this device.` };
      if (o.cloud === false || !io.online() || !io.signedIn()) {
        return { blob: null, reason: 'offline', why: `${name} is kept in Scope's cloud. Sign in with signal to open it.` };
      }
      try { blob = await io.download(e.path); } catch (err) { blob = null; }
      from = 'cloud';
      if (!blob || !blob.size) {
        return { blob: null, reason: 'missing', why: `${name} could not be downloaded. It may not have uploaded yet from the device it was made on. Try again later.` };
      }
    }
    const got = await sha256Hex(new Uint8Array(await blob.arrayBuffer()));
    if (got !== e.sha256) return { blob: null, reason: 'mismatch', why: `${name} did not match its fingerprint (SHA-256), so it was not used.`, sha256: got };
    return { blob: blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' }), from, conflict: !!(local && local.conflict) };
  }

  let opening = false;
  // A double tap saves it once: the same copy again within 1.5 seconds of
  // the last tap on it does nothing (a real second tap, or a script's).
  let lastOpen = { sha: '', at: 0 };
  const OPEN_REST_MS = 1500;
  async function open(jobId, sha) {
    if (lastOpen.sha === sha && Date.now() - lastOpen.at < OPEN_REST_MS) return null;
    if (opening) { toast('Already opening a kept copy.'); return null; }
    if (!mayOpen()) { toast('Only the owner can open a kept copy.'); return null; }
    lastOpen = { sha, at: Date.now() };
    opening = true;
    try {
      const report = await window.DB.getReport(jobId);
      const e = entriesOf(report).find((x) => x.sha256 === sha);
      if (!e) { toast('That kept copy is not in this report\'s history.'); return null; }
      const got = await fetchCopy(jobId, e);
      if (!got.blob) { toast(got.why); return null; }
      const job = await window.DB.getJob(jobId).catch(() => null);
      const where = String((report.sections && report.sections.clientDetails && report.sections.clientDetails.propertyAddress) || (job && job.address) || '')
        .replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
      const file = new File([got.blob], `${where ? `${where} - ` : ''}${fileName(e)}`, { type: 'application/pdf' });
      const how = await io.deliver(file);
      if (how === 'cancelled') toast('Not saved: the share sheet was closed.');
      else if (how === 'shared') toast(`${label(e)} ready to save or share.`);
      else if (how) toast(`${label(e)} saved. Look in Downloads.`);
      return { entry: e, blob: got.blob, file, how };
    } catch (err) {
      note(err, 'kept copy: open');
      toast('The kept copy could not be opened. Try again.');
      return null;
    } finally {
      opening = false;
    }
  }

  // For the records pack: every kept copy in the history, each with its
  // file or why it is not there.
  async function forPack(jobId, report, opts) {
    const out = [];
    for (const e of entriesOf(report)) {
      // eslint-disable-next-line no-await-in-loop
      out.push({ entry: e, ...(await fetchCopy(jobId, e, opts)) });
    }
    return out;
  }

  // ---------- The email ----------
  // What the report email carried: the SHA-256 of the PDF attached, and the
  // kept copy it was drawn from (the same report as it stood), if any.
  // The line for the history; null when there is nothing to say.
  async function emailNote(report, pdfBlob) {
    try {
      if (!report || !report.finalizedAt || !pdfBlob || !(window.crypto && window.crypto.subtle)) return null;
      const sha256 = await sha256Hex(new Uint8Array(await pdfBlob.arrayBuffer()));
      const sig = copySig(report);
      const entries = entriesOf(report);
      let locals = [];
      try { locals = await localFor(report.jobId); } catch (e) { locals = []; }
      const all = entries.concat(locals.filter((r) => !entries.some((e) => e.sha256 === r.sha256)).map(entryFor));
      const match = sig ? all.filter((e) => e.sig === sig).sort((a, b) => (Number(a.version) || 0) - (Number(b.version) || 0)).pop() : null;
      return {
        event: 'emailed-copy',
        afterFinalize: false,
        sha256,
        size: pdfBlob.size,
        version: match ? match.version : null,
        kind: match ? match.kind : null,
        keptSha256: match ? match.sha256 : null,
        sameFile: !!match && match.sha256 === sha256,
      };
    } catch (e) {
      console.warn('[kept copies] could not note what the email carried:', (e && e.message) || e);
      return null;
    }
  }

  // The newest copy of this report as it stands (its content signature),
  // still on this device: the client's link copy is the same file then,
  // instead of a second drawing (report.js uploadReportPdf).
  // `of`: the report (matched as emailNote does), or a signature made by copySig.
  async function blobFor(jobId, of) {
    const sig = of && typeof of === 'object' ? copySig(of) : of;
    if (!enabled() || !jobId || !sig) return null;
    try {
      const recs = (await localFor(jobId)).filter((r) => r.blob && r.sig === sig).sort((a, b) => a.at - b.at);
      return recs.length ? recs[recs.length - 1].blob : null;
    } catch (e) { return null; }
  }

  // v234 review (SEC-1): Scope's own list of the files kept for a job, read
  // from the server (migration 078, signed_copies_of: the owner only), with
  // who uploaded each and when, by the server's record rather than the
  // history line's. Resolves [{ name, size, uploadedAt, uploadedBy }], or
  // null when it cannot be asked (demo, no signal, not the owner, older
  // server).
  async function serverList(jobId) {
    if (!jobId || window.IS_DEMO || !mayOpen() || !io.online() || !io.signedIn()) return null;
    try { return await io.list(jobId); } catch (e) { return null; }
  }
  io.list = async (jobId) => {
    const sc = window.supabaseClient;
    if (!sc || typeof sc.rpc !== 'function') return null;
    const { data, error } = await sc.rpc('signed_copies_of', { p_job_id: String(jobId) });
    if (error || !Array.isArray(data)) return null;
    return data.map((r) => ({
      name: String((r && r.name) || ''),
      size: Number(r && r.size) || 0,
      uploadedAt: r && r.uploaded_at ? Date.parse(r.uploaded_at) || null : null,
      uploadedBy: String((r && r.uploaded_by) || ''),
    })).filter((r) => r.name);
  };

  // ---------- Tests and the demo ----------
  async function reset() {
    if (!window.IS_TEST && !window.IS_DEMO) throw new Error('KeptCopies reset is for the suite and the demo only');
    for (const v of timers.values()) clearTimeout(v.t);
    timers.clear();
    lastOpen = { sha: '', at: 0 };
    await chain;
    const s = await store('readwrite');
    await asPromise(s.clear());
    writeMap(DUE_KEY, {});
    writeMap(AMENDED_KEY, {});
    await refreshCache();
  }

  refreshCache();

  window.KeptCopies = {
    init, enabled, keepSoon, keepNow, idle, statusFor, noteAmended, decide, amendmentsOf, entriesOf, label, whenWords, title, fileName,
    mayOpen, open, fetchCopy, forPack, emailNote, blobFor, pendingCount, isWaiting, isConflict, uploadPending, runDue, checkMerged, localFor, allLocal,
    copySig, noneReason, noneWhy, serverList, subJob, SINCE,
    BUCKET, pathFor, when, day, _io: io, _state: state, _reset: reset,
    // v247: the database's name, and closing it so it can be deleted.
    dbName, closeForWipe,
  };
})();
