// ---------------------------------------------------------------------------
// records-pack.js - the records pack (v232): one job's records in one file.
//
// WHY       Tal, 15 Dec 2026, step 4 of his to-do list: "the dispute pack".
//           Item 2.2: "one tap exports the signed report, photos, history of
//           changes, signed agreement, weather and chemical records for one
//           job as a zip". When a client disputes the work, the office hands
//           it to an insurer, a tribunal (Fair Trading, NCAT) or a solicitor.
//
// WHO       The owner (admin) only, on a job whose report is signed (any
//           kind of report). Never a technician, never a subcontractor: the
//           button is not drawn for them, and open() refuses them too.
//
// WHERE     "Records pack" on the job screen (in the status card, under
//           Open Report) and on the signed report's top card.
//
// WHAT      One .zip, built on this device (no server needed):
//             00-Contents.html     every file, its size and SHA-256, who made
//                                  the pack, when, and with which build
//             01-Signed copy 1 - as signed <day>.pdf, 01-Version 2 - as
//                                  changed <day>.pdf (v234, kept-copies.js):
//                                  the PDFs kept at the time, exactly as kept
//                                  (this device, else Scope's cloud), each
//                                  checked against its recorded SHA-256
//             01-Report as kept now  the PDF drawn again, when the pack is
//                                  made, from the report as it stands now
//                                  (with any changes made after signing); the
//                                  copy stored for the client's link too, as
//                                  stored, when signed in and online
//             02-History           every entry of the report's history (HTML +
//                                  CSV), and the server's own record of the
//                                  report when signed in and online
//             03-Agreement         the agreement and the client's acceptance
//             04-Weather, times and chemicals (+ CSV of the chemical rows)
//             05-Invoices          each invoice (PDF) and the payment record
//             06-Quotes            the quote it was booked from (as sent)
//             07-Messages          what was sent or opened for this job
//             photos/              every photo of the report and the job, as
//                                  kept (full size), named by the report's own
//                                  section and question, and the time
//
// TIMES     Every time is on the business's own clock (v255) with its zone
//           written after it, whatever the device's clock is set to; the spreadsheets
//           also give UTC.
//             voice-notes/         voice notes, when there are any
//
// SIGNED REPORTS ARE NEVER CHANGED. The pack reads the report and copies it.
//           It records that it was made on the JOB (job.followUp.recordsPacks,
//           which syncs in jobs.follow_up, migration 046), never on the
//           report: "Records pack made by Sam".
//
// NOTHING LEAVES THE DEVICE. The pack is saved to the device (a download,
//           or the share sheet on an iPhone) by the person's own tap. Nothing
//           is sent to anyone. Photos not on this device yet are downloaded
//           from the business's own photo store first (the v222 way, as Send
//           does), and anything still missing is asked about: Wait (the
//           default) makes nothing.
//
// MEMORY    zip-writer.js reads one file at a time and keeps Blobs, never
//           base64 copies, so a phone with 300 photos keeps going.
//
// EXPOSES   window.RecordsPack = { mayMake, safeName, packName, fmtSize,
//             photoItems, historyRows, historyCsv, csvCell, build, record,
//             packsOf, EVENT_WORDS, STATEMENT, _io }
//           window.RecordsPackUI = { renderJobRow, renderReportButton, open,
//             busy, close }
// DEPENDS   ZipWriter, DB, ReportPrint (generatePdfBlob), ReportUI
//           (reportTitleFor, auditEntryHtml), Common; optional: Media,
//           ChemRegister, InvoiceUI, Invoicing, Quotes, QuotesUI, QuickTexts,
//           ClientHistory, SendSheet, Org, Sync, Subcontractor.
// TESTS     tests/run-tests.js "(v232 pack ...)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.RecordsPack) return;

  const DAY = 86400000;
  const PACKS_KEPT = 20;
  const SERVER_WAIT_MS = 8000;
  const PHOTO_WAIT_MS = 20000;
  const SAVE_REST_MS = 3000;
  // The first sentence of the contents page, always. What it says about the
  // report PDF depends on the report: see reportStatement().
  const STATEMENT = 'Copies made by Scope from the records kept for this job.';
  // v255: the business's own clock (org.js timeZone).
  const clockNow = () => (window.Org && window.Org.clockName ? window.Org.clockName() : 'Sydney');
  const zoneNow = () => (window.Org && window.Org.timeZone ? window.Org.timeZone() : 'Australia/Sydney');
  const zoneNote = () => `${clockNow()} time, with the zone after each time. The spreadsheets also give each time in UTC.`;

  const esc = (s) => (window.Common && window.Common.escapeHtml ? window.Common.escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  const str = (v) => (v == null ? '' : Array.isArray(v) ? v.filter(Boolean).join(', ') : String(v)).trim();
  const pad = (n) => String(n).padStart(2, '0');
  const isBlob = (b) => !!b && typeof b === 'object' && typeof b.arrayBuffer === 'function' && typeof b.size === 'number';
  const isSub = () => !!(window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub());

  // ---------- Who may make one ----------
  // The owner. The demo and a page with no sign-in code (the suite) have no
  // server deciding anything, so they show it, except as a subcontractor.
  function mayMake() {
    if (isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (!S || typeof S.isAdmin !== 'function') return true;
    try { return !!S.isAdmin(); } catch (e) { return false; }
  }

  // ---------- Names ----------
  const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
  // A file name every computer accepts: letters, numbers, spaces and . _ ( )
  // & ' -; accents taken off; nothing that means a folder, a drive or a
  // device; never a name that starts with a dot. '' in, `fallback` out.
  function safeName(text, max, fallback) {
    const limit = Number.isFinite(max) && max > 0 ? max : 80;
    let s = String(text == null ? '' : text);
    try { s = s.normalize('NFKD').replace(/[̀-ͯ]/g, ''); } catch (e) { /* an old browser: left as it is */ }
    s = s.replace(/[^A-Za-z0-9 ._()&'-]+/g, ' ').replace(/\s+/g, ' ').trim();
    s = s.replace(/^[.\s-]+/, '').replace(/\.{2,}/g, '.');
    if (s.length > limit) s = s.slice(0, limit);
    s = s.replace(/[.\s]+$/, '').trim();
    if (RESERVED.test(s)) s = `_${s}`;
    return s || (fallback == null ? 'file' : fallback);
  }

  // The business's clock, never the device's own zone (a laptop on UTC or a phone set
  // to Brisbane would otherwise move every time with nothing to show it).
  let zoneFmt = null;
  let zoneFor = '';
  function zoned(ms) {
    const TZ = zoneNow();
    if (!zoneFmt || zoneFor !== TZ) {
      zoneFor = TZ;
      zoneFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
    }
    const o = {};
    for (const x of zoneFmt.formatToParts(new Date(Number(ms)))) o[x.type] = x.value;
    const hour = Number(o.hour) % 24;
    return { y: o.year, m: o.month, d: o.day, hour, min: o.minute, zone: o.timeZoneName || `${clockNow()} time` };
  }
  const isoDay = (ms) => { const z = zoned(ms); return `${z.y}-${z.m}-${z.d}`; };
  const hhmm = (ms) => { const z = zoned(ms); return `${pad(z.hour)}${z.min}`; };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function when(ms) {
    if (!Number.isFinite(Number(ms)) || !ms) return '';
    const z = zoned(ms);
    const h = z.hour;
    return `${Number(z.d)} ${MONTHS[Number(z.m) - 1]} ${z.y}, ${h % 12 === 0 ? 12 : h % 12}:${z.min} ${h < 12 ? 'am' : 'pm'} ${z.zone}`;
  }
  function day(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] || m[2]} ${m[1]}` : String(iso || '');
  }

  function addressOf(job, report) {
    const cd = (report && report.sections && report.sections.clientDetails) || {};
    return str(cd.propertyAddress) || str(job && job.address) || str(job && job.name) || 'Job';
  }
  // "Records pack - 12 Smith St Camden - 2026-12-14.zip"
  function packName(job, report, now) {
    const where = safeName(addressOf(job, report).replace(/,/g, ' '), 60, 'Job');
    return `Records pack - ${where} - ${isoDay(Number.isFinite(now) ? now : Date.now())}.zip`;
  }

  function fmtSize(bytes) {
    const b = Number(bytes) || 0;
    if (b < 1024) return `${b} bytes`;
    if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
    if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
    return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  const extOf = (blob, path) => {
    const type = String((blob && blob.type) || '').split(';')[0].toLowerCase();
    const byType = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic',
      'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg' };
    if (byType[type]) return byType[type];
    const m = /\.([a-z0-9]{2,4})$/i.exec(String(path || ''));
    return m ? m[1].toLowerCase() : 'jpg';
  };

  // ---------- The report's questions, for names ----------
  function schemas() {
    return [window.REPORT_SCHEMA, window.PEST_TREATMENT_SCHEMA, window.TERMITE_ACTION_PLAN_SCHEMA,
      window.TERMITE_CERTIFICATE_SCHEMA, window.TERMITE_MONITORING_SCHEMA].filter(Array.isArray);
  }
  // The report's own schema first (a monitoring record's "Activity Found" is
  // not the inspection's section of the same id), the others only when that
  // cannot be told.
  function ownSchema(job, report) {
    try {
      const R = window.ReportUI;
      const own = R && typeof R.schemaFor === 'function' ? R.schemaFor(job && job.jobType, report) : null;
      return Array.isArray(own) ? own : null;
    } catch (e) { return null; }
  }
  // Numbered as the report shows it: its place among the sections on screen
  // for this report (report.js counts the same way), else the form's own
  // number.
  function fieldInfo(sectionId, fieldId, own, shown) {
    const info = (schema) => {
      const i = schema.findIndex((x) => x && x.id === sectionId);
      if (i < 0) return null;
      const sec = schema[i];
      const f = (sec.fields || []).find((x) => x && x.id === fieldId);
      const at = schema === own && Array.isArray(shown) ? shown.findIndex((x) => x && x.id === sectionId) : -1;
      const number = at >= 0 ? at + 1 : (Number.isFinite(sec.number) ? sec.number : i + 1);
      // printLabel: what the client's copy calls it ("Front of property").
      return { number, section: sec.title || sectionId, label: (f && (f.printLabel || f.label)) || fieldId, type: (f && f.type) || '', has: !!f };
    };
    const mine = own ? info(own) : null;
    if (mine) return mine;
    // Not known to its own form: the form that has this very question, else
    // the first with the section.
    const found = schemas().map(info).filter(Boolean);
    const best = found.find((x) => x.has) || found[0];
    return best || { number: 0, section: sectionId, label: fieldId, type: '', has: false };
  }

  // ---------- Photos ----------
  // Every photo (and voice note) of the report and of the job, each with the
  // name it gets in the pack, and the Blob when this device holds it.
  //   report photos: photos/report/05 Subfloor - Subfloor photos - 01 - 2026-12-14 1032.jpg
  //   job photos:    photos/job/2026-12-14 1032 - Subfloor - 03.jpg
  // A job photo filed into the report as the same picture is listed once,
  // under the report, and said so.
  function photoItems(job, report, captures) {
    const items = [];
    const used = new Set();
    const unique = (path) => {
      let name = path;
      let n = 2;
      while (used.has(name.toLowerCase())) {
        name = path.replace(/(\.[a-z0-9]+)$/i, ` (${n})$1`);
        n += 1;
      }
      used.add(name.toLowerCase());
      return name;
    };
    const caps = (captures || []).filter((c) => c && typeof c === 'object');
    const capById = new Map(caps.map((c) => [c.id, c]));
    const filedSame = new Map(); // capture id -> pack name of the report copy
    const sections = (report && report.sections) || {};
    const own = ownSchema(job, report);
    let shown = null;
    try {
      const U = window.ReportSchemaUtils;
      shown = own && U && typeof U.visibleSchema === 'function' ? U.visibleSchema(own, report) : null;
    } catch (e) { shown = null; }
    for (const [sectionId, values] of Object.entries(sections)) {
      if (!values || typeof values !== 'object') continue;
      for (const [fieldId, val] of Object.entries(values)) {
        if (!Array.isArray(val)) continue;
        const info = fieldInfo(sectionId, fieldId, own, shown);
        const photoField = info.type === 'photos' || info.type === 'photo';
        // Numbered by its place in the report (photo 3 stays photo 3). In a
        // photo question every entry counts, including one this device holds
        // only as { id } because its upload failed (sync.js): it is listed as
        // missing, never dropped without a word.
        const photos = val.map((p, at) => ({ p, at })).filter(({ p }) => p && typeof p === 'object' && !p.productName
          && (isBlob(p.blob) || (typeof p.path === 'string' && p.path) || (photoField && (p.id || p.captureId))));
        if (!photos.length) continue;
        photos.forEach(({ p, at: i }) => {
          const cap = p.captureId ? capById.get(p.captureId) : null;
          const at = cap && Number.isFinite(cap.createdAt) ? cap.createdAt : null;
          const head = `${info.number ? pad(info.number) + ' ' : ''}${safeName(info.section, 40, 'Section')} - ${safeName(info.label, 40, 'Photos')} - ${pad(i + 1)}`;
          const name = unique(`photos/report/${head}${at ? ` - ${isoDay(at)} ${hhmm(at)}` : ''}.${extOf(p.blob, p.path)}`);
          items.push({
            kind: 'photo', from: 'report', name, sectionId, fieldId, index: i,
            where: `${info.section}: ${info.label}, photo ${i + 1}`,
            at, blob: isBlob(p.blob) ? p.blob : null, path: typeof p.path === 'string' ? p.path : '',
            entry: p,
          });
          if (cap && isBlob(p.blob) && isBlob(cap.photoBlob) && cap.photoBlob.size === p.blob.size) filedSame.set(cap.id, name);
        });
      }
    }
    const byTime = caps.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    let n = 0;
    for (const c of byTime) {
      const hasPhoto = isBlob(c.photoBlob) || !!c.photoPath || c.type === 'photo';
      const at = Number.isFinite(c.createdAt) ? c.createdAt : null;
      const zone = safeName(c.zone, 40, 'Photo');
      if (hasPhoto) {
        const same = filedSame.get(c.id);
        if (same) {
          items.push({ kind: 'photo', from: 'job', name: '', sameAs: same, captureId: c.id, where: `Job photo: ${c.zone || 'no area'}`, at, blob: null, path: '' });
        } else {
          n += 1;
          const name = unique(`photos/job/${at ? `${isoDay(at)} ${hhmm(at)} - ` : ''}${zone} - ${pad(n)}.${extOf(c.photoBlob, c.photoPath)}`);
          items.push({
            kind: 'photo', from: 'job', name, captureId: c.id, where: `Job photo: ${c.zone || 'no area'}`,
            at, blob: isBlob(c.photoBlob) ? c.photoBlob : null, path: c.photoPath || '',
          });
        }
      }
      if (isBlob(c.audioBlob) || c.audioPath) {
        const name = unique(`voice-notes/${at ? `${isoDay(at)} ${hhmm(at)} - ` : ''}${zone}.${extOf(c.audioBlob, c.audioPath || '.webm')}`);
        items.push({
          kind: 'voice', from: 'job', name, captureId: c.id, where: `Voice note: ${c.zone || 'no area'}`,
          at, blob: isBlob(c.audioBlob) ? c.audioBlob : null, path: c.audioPath || '',
        });
      }
    }
    return items;
  }

  // ---------- History ----------
  const EVENT_WORDS = {
    created: 'Report created',
    finalized: 'Report signed',
    'signed-off': 'Technician sign-off ticked',
    'field-changed': 'Answer changed',
    returned: 'Sent back to the subcontractor',
    reviewed: 'Reviewed by the business',
    'photo-backed-up': 'Photos backed up after signing',
    'carried-forward': 'Carried forward from an earlier report',
    'carried-checked': 'Carried-forward details checked',
    'not-carried': 'Not brought across from the inspection',
    'ai-draft-prepared': 'AI suggestions prepared',
    'client-agreement-applied': 'Inspection agreement signed by the client (by link)',
    'client-acceptance-applied': 'Quote accepted by the client (by link)',
    'asked-again': 'Starting answer taken off',
    'auto-filled': 'Filled in by Scope',
    'answer-kept': 'Kept as it is on Check and sign',
    'register-started': 'Station register started',
    'register-left': 'Station register left as it was',
    'register-rebuilt': 'Station register updated',
    'standard-check-changed': 'Standard check changed',
    // v234 (kept-copies.js)
    'copy-kept': 'Copy of the report kept',
    'emailed-copy': 'Report emailed',
  };
  const K = () => window.KeptCopies || null;
  const eventWords = (e) => {
    if (e.event === 'copy-kept' && K()) return `${K().label(e)} kept`;
    const w = EVENT_WORDS[e.event] || String(e.event || 'Event').replace(/[-_]/g, ' ');
    return e.event === 'field-changed' && e.afterFinalize ? 'Answer changed after signing' : w;
  };
  // v234: what a kept copy's line and an email's line say in the history.
  // v234 review (R3-3): where the copy is, as far as this pack found out
  // (where: SHA-256 -> 'cloud', 'device', 'conflict' or nothing known), and
  // only what is true of it: once uploaded nobody using Scope can change or
  // delete it; Scope's own server key still could.
  function keptDetail(e, where) {
    const k = K();
    if (e.event === 'copy-kept') {
      const at = where && typeof where.get === 'function' ? where.get(str(e.sha256)) : '';
      const place = at === 'cloud'
        ? `In Scope's cloud as ${str(e.path)}: nobody using Scope can change or delete it there.`
        : at === 'device'
          ? `Kept on the device it was made on, waiting to upload (its name in Scope's cloud: ${str(e.path)}).`
          : at === 'conflict'
            ? `Kept on the device it was made on only: a different file already had its name in Scope's cloud (${str(e.path)}), so it was not uploaded.`
            : `Its name in Scope's cloud: ${str(e.path)}. Where it is was not checked when this pack was made.`;
      return `${k ? k.title(e) : `Version ${e.version || ''}`}. SHA-256 ${str(e.sha256)}, ${fmtSize(Number(e.size) || 0)}. ${place}`;
    }
    if (e.event === 'emailed-copy') {
      const from = e.version
        ? `The PDF emailed was drawn from the report as kept in ${k ? k.label(e) : `version ${e.version}`}${e.sameFile ? ' and is that same file' : ', drawn again for the email, so it is not the same file'}.`
        : 'The PDF emailed was drawn from the report as it stood then. No kept copy matches it.';
      return `${from} SHA-256 of the PDF emailed: ${str(e.sha256)}.`;
    }
    return null;
  }
  const auditLogOf = (report) => (report && Array.isArray(report.auditLog) ? report.auditLog.filter((e) => e && typeof e === 'object') : []);
  const isoUtc = (ms) => (Number.isFinite(Number(ms)) && ms ? new Date(Number(ms)).toISOString() : '');

  // One row per history entry, oldest first (the order they happened).
  function historyRows(report, where) {
    return auditLogOf(report).map((e, i) => ({ e, i })).sort((a, b) => ((a.e.at || 0) - (b.e.at || 0)) || (a.i - b.i)).map(({ e }) => ({
      at: Number(e.at) || 0,
      local: when(e.at),
      utc: isoUtc(e.at),
      event: eventWords(e),
      eventId: String(e.event || ''),
      who: str(e.userEmail) || (e.event === 'carried-forward' || e.event === 'not-carried' || e.event === 'auto-filled' ? 'Scope' : 'unknown'),
      section: str(e.sectionTitle) || str(e.sectionId),
      question: str(e.label) || str(e.fieldId),
      from: e.from == null ? '' : String(e.from),
      to: keptDetail(e, where) != null ? keptDetail(e, where) : e.to != null ? String(e.to) : (e.statement ? String(e.statement) : (e.note ? String(e.note) : '')),
      reason: str(e.reason) || (e.event === 'returned' ? str(e.note) : ''),
      afterSigning: e.afterFinalize ? 'Yes' : 'No',
      via: str(e.via),
    }));
  }
  // A leading = + - @ would run as a formula in a spreadsheet: kept as text
  // (the same rule as the chemical register and the invoice export).
  function csvCell(v) {
    const s = String(v == null ? '' : v);
    const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
    return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  }
  const csv = (head, rows) => '﻿' + [head.map(csvCell).join(',')].concat(rows.map((r) => r.map(csvCell).join(','))).join('\r\n') + '\r\n';
  const HISTORY_HEAD = ['When', 'When (UTC)', 'What happened', 'Who', 'Section', 'Question', 'From', 'To', 'Reason', 'After signing', 'How'];
  function historyCsv(rows) {
    return csv(HISTORY_HEAD, rows.map((r) => [r.local, r.utc, r.event, r.who, r.section, r.question, r.from, r.to, r.reason, r.afterSigning, r.via]));
  }

  // ---------- The job's own record of packs ----------
  const fu = (job) => (job && job.followUp && typeof job.followUp === 'object' ? job.followUp : {});
  const packsOf = (job) => (Array.isArray(fu(job).recordsPacks) ? fu(job).recordsPacks.filter((p) => p && Number.isFinite(p.at)) : []);
  function whoAmI() {
    let email = '';
    try {
      const u = window.Sync && typeof window.Sync.currentUser === 'function' ? window.Sync.currentUser() : null;
      email = u && u.email ? String(u.email).toLowerCase() : '';
    } catch (e) { email = ''; }
    let name = '';
    try { name = window.Org && window.Org.me ? str((window.Org.me() || {}).displayName) : ''; } catch (e) { name = ''; }
    if (!name && email && window.Org && window.Org.nameFor) name = str(window.Org.nameFor(email));
    if (!name) name = email || (window.IS_DEMO ? 'Demo user' : 'this device');
    return { email, name };
  }
  // Adds "Records pack made by X" to the job (not the report). The newest 20.
  async function record(jobId, entry) {
    const fresh = await window.DB.getJob(jobId);
    if (!fresh) return null;
    const f = { ...fu(fresh) };
    const list = packsOf(fresh);
    list.push({
      at: Number.isFinite(entry.at) ? entry.at : Date.now(),
      by: str(entry.by),
      name: str(entry.name),
      files: Number(entry.files) || 0,
      bytes: Number(entry.bytes) || 0,
      missing: Number(entry.missing) || 0,
      build: str(entry.build),
    });
    f.recordsPacks = list.slice(-PACKS_KEPT);
    return window.DB.updateJob(fresh.id, { followUp: f });
  }
  const packLine = (p) => `Records pack made by ${p.name || p.by || 'someone'}, ${when(p.at)}`;

  // ---------- Pages ----------
  const PAGE_STYLE = `
    body { font: 14px/1.45 -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #111; margin: 24px; max-width: 980px; }
    h1 { font-size: 1.4rem; margin: 0 0 4px; } h2 { font-size: 1.1rem; margin: 22px 0 6px; }
    .muted { color: #555; } .statement { border-left: 4px solid #0a6b37; padding: 8px 12px; background: #f3f7f4; }
    table { border-collapse: collapse; width: 100%; margin: 6px 0 12px; }
    th, td { border: 1px solid #ccc; padding: 5px 7px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    th { background: #f2f2f2; } td.num { text-align: right; white-space: nowrap; } code { font-size: 0.78rem; overflow-wrap: anywhere; }
    .flag { color: #9a3412; font-weight: 600; } img.sig { max-width: 320px; border: 1px solid #ccc; background: #fff; }
    @media print { body { margin: 0; } }`;
  function page(title, head, body) {
    return `<!DOCTYPE html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${PAGE_STYLE}</style></head><body>`
      + `<h1>${esc(title)}</h1><p class="muted">${head}</p>${body}</body></html>`;
  }
  const table = (heads, rows) => (rows.length
    ? `<table><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<p class="muted">None.</p>');
  const kv = (pairs) => table(['', ''], pairs.filter(([, v]) => v !== '' && v != null).map(([k, v]) => [esc(k), esc(v)])).replace('<thead><tr><th></th><th></th></tr></thead>', '');

  // ---------- Server records (signed in and online only) ----------
  function online() {
    if (window.IS_DEMO || window.IS_TEST) return false;
    if (!window.supabaseClient) return false;
    let user = null;
    try { user = window.Sync && typeof window.Sync.currentUser === 'function' ? window.Sync.currentUser() : null; } catch (e) { user = null; }
    return !!user && !(typeof navigator !== 'undefined' && navigator.onLine === false);
  }
  function inTime(promise) {
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).finally(() => clearTimeout(timer)),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: new Error('took too long') }), io.serverWaitMs || SERVER_WAIT_MS); }),
    ]);
  }
  const FAILED = {
    acceptances: 'The server\'s record of what the client accepted by link (their internet address and device, and the words they were shown)',
    events: 'The server\'s own record of each time the report was signed, emailed or changed after signing',
    messages: 'The server\'s record of booking notices, reminders and texts back from the client',
    clientCopy: 'The copy of the report stored for the client\'s link (none was found, or the photo store did not answer)',
  };
  async function serverRecords(jobId) {
    // failed: each read that was asked and did not answer (an error, or no
    // answer in 8 seconds), named for the contents page.
    const out = { asked: false, demo: false, acceptances: null, events: null, messages: null, clientCopy: null, failed: [] };
    // The demo's sample notices and replies, held on this device (client-history.js).
    if (window.IS_DEMO) {
      out.demo = true;
      try {
        const got = window.ClientHistory && window.ClientHistory.fetchServer ? await window.ClientHistory.fetchServer([jobId]) : null;
        if (got && got.ok) out.messages = got;
      } catch (e) { /* none */ }
      return out;
    }
    if (!io.online()) return out;
    out.asked = true;
    const sc = window.supabaseClient;
    try {
      const { data, error } = await inTime(sc.from('client_acceptances')
        .select('id, kind, document_type, accepted_name, accepted_at, ip, user_agent, applied_to_report_at, superseded_at, report_finalized_at, presented')
        .eq('job_id', jobId).order('accepted_at', { ascending: true }));
      if (!error) out.acceptances = data || [];
      else out.failed.push(FAILED.acceptances);
    } catch (e) { out.failed.push(FAILED.acceptances); }
    try {
      const { data, error } = await inTime(sc.from('report_events')
        .select('at, op, finalized_at, prev_finalized_at, emailed_at, sections_md5, audit_entries, actor')
        .eq('job_id', jobId).order('at', { ascending: true }));
      if (!error) out.events = data || [];
      else out.failed.push(FAILED.events);
    } catch (e) { out.failed.push(FAILED.events); }
    try {
      if (window.ClientHistory && window.ClientHistory.fetchServer) {
        const got = await inTime(window.ClientHistory.fetchServer([jobId]));
        if (got && got.ok) out.messages = got;
        else out.failed.push(FAILED.messages);
      }
    } catch (e) { out.failed.push(FAILED.messages); }
    try {
      if (window.Media && typeof window.Media.downloadBlob === 'function') {
        const blob = await inTime(window.Media.downloadBlob(`${jobId}/report/report.pdf`));
        if (isBlob(blob) && blob.size) out.clientCopy = blob;
        else out.failed.push(FAILED.clientCopy);
      }
    } catch (e) { out.failed.push(FAILED.clientCopy); }
    return out;
  }

  // ---------- PDFs of the other documents ----------
  async function htmlPdf(html, style, filename) {
    await window.Common.ensureHtml2pdf();
    const overlay = window.Common.pdfSheet({ quiet: true });
    const box = document.createElement('div');
    box.style.width = '800px';
    box.style.margin = '0 auto';
    box.style.background = '#fff';
    const st = document.createElement('style');
    st.textContent = style || '';
    const content = document.createElement('div');
    content.innerHTML = html;
    box.append(st, content);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    try {
      await window.Common.settled(box);
      return await window.html2pdf()
        .set({ margin: 10, filename, html2canvas: { scale: 2 }, jsPDF: { unit: 'pt', format: 'a4' } })
        .from(box)
        .outputPdf('blob');
    } finally {
      overlay.remove();
    }
  }

  // What the report PDF (file 01) really is, said once on the contents page
  // and again against the file. Never "the copy as signed": it is drawn again
  // when the pack is made, from the report as it stands now.
  function reportStatement({ report, made, amended, firstChangeAt, photosMissing, keptFiles }) {
    const n = Number(amended) || 0;
    // v234: with kept copies in the pack there is more than one file 01, so
    // the one drawn again is named.
    let out = keptFiles
      ? `The report PDF "01-Report as kept now" is drawn again on ${when(made)} from the report as kept now. `
      : `The report PDF (file 01) is drawn again on ${when(made)} from the report as kept now. `;
    out += n
      ? `It includes the ${n === 1 ? 'change' : `${n} changes`} made after signing (listed on its last page and in the history), so it is not the copy as first signed.`
      : 'Nothing in it was changed after it was signed.';
    if (report && report.emailedAt) {
      out += n && Number.isFinite(Number(firstChangeAt)) && Number(report.emailedAt) < Number(firstChangeAt)
        ? ` The client was emailed the report on ${when(report.emailedAt)}, before the change on ${when(firstChangeAt)}. Scope does not keep that emailed copy.`
        : ` It may look different from the copy emailed to the client on ${when(report.emailedAt)}, which Scope does not keep.`;
    }
    const m = Number(photosMissing) || 0;
    if (m) out += ` It is missing ${m === 1 ? '1 photo' : `${m} photos`} of the report that ${m === 1 ? 'was' : 'were'} not on this device (listed under "Missing from this pack").`;
    return out;
  }

  // v234: what the pack holds of the copies Scope kept as the report was
  // signed and changed (kept-copies.js), said plainly on the contents page.
  // kept: [{ entry, blob, file, reason, why }] in the order kept.
  // v234 review (R2-2): why there is no copy is said only when true
  // (KeptCopies.noneReason: signed before v234, a subcontractor's report not
  // yet reviewed, or none has reached this device). job is optional.
  function keptStatement({ report, kept, job }) {
    const list = kept || [];
    const k = K();
    const titleOf = (e) => (k ? k.title(e) : `Version ${e.version || ''}`);
    const hasSigned = list.some((x) => x.entry.kind === 'signed' && x.entry.of === (report && report.finalizedAt));
    const why = k && k.noneReason ? k.noneReason(report, job) : 'before';
    if (!list.length) {
      if (why === 'before') return 'Scope holds no kept copy of this report: copies are kept for reports signed from December 2026 (Scope v234) on, so this pack has only the report drawn again.';
      return `Scope holds no kept copy of this report: ${k.noneWhy(why)}. This pack has only the report drawn again.`;
    }
    const inPack = list.filter((x) => x.file);
    const out = [];
    if (inPack.length) {
      out.push(`${inPack.length === 1 ? 'The file' : 'The files'} ${inPack.map((x) => `"${x.file}"`).join(', ')} ${inPack.length === 1 ? 'is the PDF' : 'are the PDFs'} Scope kept at the time, exactly as kept: ${inPack.map((x) => titleOf(x.entry)).join('; ')}. Each one's SHA-256 matches the one recorded in the history when it was kept.`);
    }
    if (!hasSigned) {
      const first = list[0] && list[0].entry;
      if (why === 'before') out.push('There is no copy as first signed: the report was signed before Scope began keeping copies (December 2026), so the kept copies start from the first change after that.');
      else if (first && first.kind === 'reviewed') out.push('There is no copy as first signed: this is a subcontractor\'s report, and its first copy was kept when the business reviewed it or sent it to the client.');
      else out.push('There is no copy as first signed: the first copy kept was drawn after a change was saved (the change came before the copy as signed could be drawn).');
    }
    for (const x of list.filter((y) => !y.file)) {
      const why = x.reason === 'offline'
        ? 'it is kept in Scope\'s cloud and the pack was made without signal or signed out'
        : x.reason === 'mismatch'
          ? 'the file found did not match the SHA-256 recorded when it was kept, so it was left out'
          : 'it could not be found (it may not have uploaded yet from the device it was made on)';
      out.push(`${titleOf(x.entry)} is not in this pack: ${why}. Make the pack again signed in, with signal, to add it.`);
    }
    return out.join(' ');
  }

  // ---------- Building ----------
  class Cancelled extends Error {}

  // The io a test replaces: saving the finished file, and the question.
  const io = {
    isApple: () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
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
    ask: (msg, opts) => window.Common.askConfirm(msg, opts),
    // The server's own records (signed in and online only).
    server: (jobId) => serverRecords(jobId),
    // Whether to ask the server, and how long to wait for each answer: a
    // test sets these to read serverRecords itself.
    online: () => online(),
    serverWaitMs: 0,
    // v234: whether the kept copies may come from Scope's cloud (signed in
    // and online); a test sets it.
    keptCloud: () => online(),
  };

  // Downloads what this device does not hold yet, saying how far it has got,
  // and keeps what came down (as Send does, v222).
  async function fetchMissing(jobId, items, step, isCancelled) {
    const want = items.filter((it) => it.name && !it.blob && it.path);
    if (!want.length || !window.Media || typeof window.Media.downloadBlob !== 'function'
      || (typeof navigator !== 'undefined' && navigator.onLine === false)) return new Map();
    let done = 0;
    const got = new Map();
    for (const it of want) {
      if (isCancelled()) throw new Cancelled();
      step(`Downloading photos: ${done + 1} of ${want.length}`, done / want.length);
      let timer = null;
      // eslint-disable-next-line no-await-in-loop
      const blob = await Promise.race([
        Promise.resolve().then(() => window.Media.downloadBlob(it.path)).catch(() => null),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), PHOTO_WAIT_MS); }),
      ]);
      clearTimeout(timer);
      done += 1;
      if (isBlob(blob) && blob.size) { it.blob = blob; got.set(it.path, blob); }
    }
    if (!got.size) return got;
    // Kept on this device, on the stored records as they are now: no edit,
    // nothing uploaded again.
    try {
      const stored = await window.DB.getReport(jobId);
      if (stored && stored.sections) {
        let changed = false;
        for (const values of Object.values(stored.sections)) {
          for (const val of Object.values(values || {})) {
            if (!Array.isArray(val)) continue;
            for (const e of val) if (e && typeof e === 'object' && !e.blob && got.has(e.path)) { e.blob = got.get(e.path); changed = true; }
          }
        }
        if (changed) await window.DB.putReportRaw(stored);
      }
      for (const c of await window.DB.getCaptures(jobId)) {
        const photo = !c.photoBlob && c.photoPath && got.get(c.photoPath);
        const audio = !c.audioBlob && c.audioPath && got.get(c.audioPath);
        if (photo || audio) await window.DB.putCaptureRaw({ ...c, ...(photo ? { photoBlob: photo } : {}), ...(audio ? { audioBlob: audio } : {}) });
      }
    } catch (e) { console.warn('[records pack] could not keep the downloaded photos:', (e && e.message) || e); }
    return got;
  }

  // Builds the pack. `ui` = { step(text, fraction), cancelled() }.
  // Resolves { blob, name, files: [{ name, size, sha256, what }], missing,
  // bytes } or null when the person chose Wait. Throws Cancelled on Cancel.
  async function build(jobId, ui) {
    const u = ui || {};
    const step = (text, frac) => { if (u.step) u.step(text, frac); };
    const isCancelled = () => !!(u.cancelled && u.cancelled());
    const check = () => { if (isCancelled()) throw new Cancelled(); };
    const Z = window.ZipWriter;
    if (!Z) throw new Error('The pack maker did not load. Close Scope and open it again.');
    if (!mayMake()) throw new Error('Only the owner can make a records pack.');

    step('Reading the job\'s records', 0.02);
    const job = await window.DB.getJob(jobId);
    if (!job) throw new Error('This job is no longer on this device.');
    let report = await window.DB.getReport(jobId);
    if (!report || !report.finalizedAt) throw new Error('A records pack is made once the report is signed.');
    const captures = await window.DB.getCaptures(jobId).catch(() => []);
    const invoices = window.DB.getInvoicesForJob ? await window.DB.getInvoicesForJob(jobId).catch(() => []) : [];
    const quotes = window.Quotes && window.Quotes.aboutJob ? await window.Quotes.aboutJob(jobId).catch(() => []) : [];
    check();

    // Photos first: the signed PDF is drawn with them.
    let items = photoItems(job, report, captures);
    const got = await fetchMissing(jobId, items, (t, f) => step(t, 0.05 + 0.25 * f), isCancelled);
    check();
    const missing = items.filter((it) => it.name && !it.blob);
    const missingPhotos = missing.filter((it) => it.kind === 'photo');
    if (missingPhotos.length) {
      const n = missingPhotos.length;
      const them = n === 1 ? 'it' : 'them';
      const count = n === 1 ? '1 photo' : `${n} photos`;
      const notUp = missingPhotos.filter((it) => !it.path).length;
      const why = !notUp ? '' : notUp === n
        ? ` ${n === 1 ? 'It has' : 'They have'} not been uploaded yet from the phone ${n === 1 ? 'it was' : 'they were'} taken on.`
        : ` ${notUp} of them ${notUp === 1 ? 'has' : 'have'} not been uploaded yet from the phone ${notUp === 1 ? 'it was' : 'they were'} taken on.`;
      const go = await io.ask(
        `${count} could not be downloaded. Wait, or build the pack without ${them}?${why} To wait, check you have signal and tap Records pack again in a minute. Built without ${them}, the contents page lists what is missing.`,
        { title: `${count} could not be downloaded`, okLabel: `Build without ${them}`, cancelLabel: 'Wait', startOnCancel: true },
      );
      if (!go) return null;
      check();
    }
    // What this device holds now (the download kept them on the stored
    // report), with anything downloaded that could not be kept put on this
    // copy too. This copy is read, never saved.
    report = (await window.DB.getReport(jobId)) || report;
    const caps = await window.DB.getCaptures(jobId).catch(() => captures);
    if (got.size) {
      for (const values of Object.values(report.sections || {})) {
        for (const val of Object.values(values || {})) {
          if (!Array.isArray(val)) continue;
          for (const e of val) if (e && typeof e === 'object' && !e.blob && got.has(e.path)) e.blob = got.get(e.path);
        }
      }
      for (const c of caps) {
        if (!c.photoBlob && got.has(c.photoPath)) c.photoBlob = got.get(c.photoPath);
        if (!c.audioBlob && got.has(c.audioPath)) c.audioBlob = got.get(c.audioPath);
      }
    }
    items = photoItems(job, report, caps);

    const made = Date.now();
    const me = whoAmI();
    const appBuild = String(window.APP_VERSION || '');
    const zip = Z.create();
    const files = [];
    const taken = new Set();
    // Two invoices with the same number, two drafts on one day: each keeps
    // its own file, the second called "(2)".
    const free = (name) => {
      let out = name;
      for (let n = 2; taken.has(out.toLowerCase()); n += 1) out = name.replace(/(\.[a-z0-9]+)$/i, ` (${n})$1`);
      taken.add(out.toLowerCase());
      return out;
    };
    const add = async (name, data, what, date) => {
      check();
      const info = await zip.add(free(name), data, { date: date || made, sha256: true });
      files.push({ name: info.name, size: info.size, sha256: info.sha256, what });
      return info;
    };

    // 01: the report as kept NOW, drawn again by today's report maker. It is
    // not the copy as first signed (Scope keeps no such copy) and may look
    // different from the copy emailed: reportStatement() says so plainly.
    step('Making the report PDF', 0.32);
    const title = (window.ReportUI && window.ReportUI.reportTitleFor ? window.ReportUI.reportTitleFor(job.jobType, report) : '') || 'Report';
    let pdf = null;
    try {
      pdf = await window.ReportPrint.generatePdfBlob(job, report, { quiet: true });
    } catch (e) {
      throw new Error(`The signed report's PDF could not be made: ${(e && e.message) || e}`);
    }
    if (!isBlob(pdf) || !pdf.size) throw new Error('The signed report\'s PDF came out empty. Try again.');
    check();
    const signedDay = isoDay(report.finalizedAt);
    let rows = historyRows(report);
    const changedAfter = rows.filter((r) => r.eventId === 'field-changed' && r.afterSigning === 'Yes');
    const amended = changedAfter.length;
    const reportPhotosMissing = items.filter((it) => it.from === 'report' && it.name && !it.blob).length;

    // v234: the copies kept as the report was signed and changed, exactly as
    // kept (this device first, then Scope's cloud), before the one drawn again.
    step('Adding the kept copies', 0.4);
    const kept = window.KeptCopies ? await window.KeptCopies.forPack(jobId, report, { cloud: !!io.keptCloud() }) : [];
    check();
    // v234 review (SEC-1): the server's own list of the files kept for this
    // job (the owner, signed in, with signal): who uploaded each and when,
    // by the server's record, and any file no history line names.
    const cloudList = window.KeptCopies && window.KeptCopies.serverList && io.keptCloud() ? await window.KeptCopies.serverList(jobId) : null;
    check();
    const cloudByName = new Map((cloudList || []).map((f) => [f.name, f]));
    const where = new Map();
    for (const x of kept) {
      const sha = str(x.entry.sha256);
      if (x.conflict) where.set(sha, 'conflict');
      else if (x.from === 'cloud' || cloudByName.has(str(x.entry.path))) where.set(sha, 'cloud');
      else if (x.from === 'device') where.set(sha, 'device');
    }
    rows = historyRows(report, where);
    for (const x of kept) {
      if (!x.blob) continue;
      const up = cloudByName.get(str(x.entry.path));
      const byWho = up
        ? `uploaded to Scope's cloud ${when(up.uploadedAt)} by ${up.uploadedBy || 'an account no longer in Scope'} (the server's own record)`
        : `kept by ${x.entry.userEmail || 'unknown'} (as the device that kept it recorded)`;
      const info = await add(`01-${window.KeptCopies.fileName(x.entry)}`, x.blob,
        `${window.KeptCopies.title(x.entry)}: the PDF Scope kept at the time, exactly as kept, ${byWho}. Its SHA-256 is the one recorded in the history then.`,
        Number(x.entry.at) || made);
      // Checked again as it went in: never a file that differs from the one kept.
      if (info.sha256 && info.sha256 !== x.entry.sha256) throw new Error(`${window.KeptCopies.label(x.entry)} changed while the pack was made. Try again.`);
      x.file = info.name;
    }
    const keptSays = window.KeptCopies ? keptStatement({ report, kept, job }) : '';
    // Files in the cloud that no line of the history names (SEC-1): listed,
    // never put in the pack as if kept.
    const named = new Set(kept.map((x) => str(x.entry.path)));
    const strays = (cloudList || []).filter((f) => !named.has(f.name));
    // Why there is no copy as first signed, only the reason that is true (R2-2).
    const whyNone = window.KeptCopies && window.KeptCopies.noneReason ? window.KeptCopies.noneReason(report, job) : 'before';
    const firstSignedWhy = whyNone === 'before' ? 'it was signed before Scope began keeping one (December 2026)'
      : kept.some((x) => x.entry.kind === 'reviewed') ? 'this is a subcontractor\'s report, and its first copy was kept when the business reviewed it or sent it to the client'
        : kept.length ? 'the first copy kept was drawn after a change was saved'
          : window.KeptCopies.noneWhy(whyNone);
    const pdfSays = reportStatement({ report, made, amended, firstChangeAt: amended ? changedAfter[0].at : null, photosMissing: reportPhotosMissing, keptFiles: kept.some((x) => x.file) });
    await add(`01-Report as kept now - ${safeName(title, 60, 'Report')} - signed ${signedDay}.pdf`, pdf, pdfSays);

    step('Reading the server\'s records', 0.45);
    const server = (await io.server(jobId)) || {};
    check();
    if (server.clientCopy) {
      await add('01-Report - copy stored for the client link.pdf', server.clientCopy,
        'The PDF stored for the client\'s own link, exactly as stored: the closest copy kept to what the client was given. It is replaced each time the report is saved after signing.');
    }

    // 02: the history.
    step('Writing the history', 0.5);
    const packsBefore = packsOf(job);
    // The same rows, words and times as 02-History.csv: one wording per pack.
    const detailHtml = (r) => {
      const bits = [];
      const where = [r.section, r.question].filter(Boolean).join(': ');
      if (where) bits.push(`<strong>${esc(where)}</strong>`);
      if (r.from !== '' || r.to !== '') bits.push(`${r.from !== '' ? `${esc(r.from)} &rarr; ` : ''}${esc(r.to)}`);
      if (r.reason) bits.push(`Reason: ${esc(r.reason)}`);
      if (r.via) bits.push(`How: ${esc(r.via)}`);
      return bits.join('<br>');
    };
    const head = `${esc(addressOf(job, report))} &middot; ${esc(title)} &middot; signed ${esc(when(report.finalizedAt))}`;
    const historyHtml = page('History of the report', head,
      `<p>${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}, oldest first. ${amended ? `<span class="flag">${amended} answer${amended === 1 ? '' : 's'} changed after signing</span>, each with the reason given.` : 'No answer was changed after signing.'}</p>`
      + (kept.length
        ? `<p class="muted">Every change is listed here with what the answer was before and after (long answers are shortened to 140 characters). Scope also kept a PDF of the report ${kept.some((x) => x.entry.kind === 'signed') ? 'as signed and ' : ''}after each change saved since December 2026: those lines say "kept", and the copies are files 01 of this pack.</p>`
        : `<p class="muted">Scope keeps the report as it stands now. It does not keep a separate copy of each earlier version: every change is listed here with what the answer was before and after (long answers are shortened to 140 characters).</p>`)
      + table(['When', 'What happened', 'Who', 'Details', 'After signing'], rows.map((r) => [esc(r.local), esc(r.event), esc(r.who), detailHtml(r), r.afterSigning === 'Yes' ? '<span class="flag">Yes</span>' : 'No']))
      + `<h2>Records packs made before this one</h2>${packsBefore.length ? `<ul>${packsBefore.map((p) => `<li>${esc(packLine(p))}</li>`).join('')}</ul>` : '<p class="muted">None.</p>'}`);
    await add('02-History.html', historyHtml, 'Every entry in the report\'s history, readable.');
    await add('02-History.csv', historyCsv(rows), 'The same history as a spreadsheet, one row per entry.');
    if (server.events) {
      const evRows = server.events.map((r) => [isoUtc(Date.parse(r.at)), r.op, isoUtc(r.finalized_at), isoUtc(r.prev_finalized_at), isoUtc(r.emailed_at), r.audit_entries, r.sections_md5, r.actor]);
      await add('02-Server record of the report.csv', csv(['When (UTC)', 'What happened', 'Signed at (UTC)', 'Signed before (UTC)', 'Emailed at (UTC)', 'History entries', 'Answers fingerprint (MD5)', 'Account id'], evRows),
        'Scope\'s server keeps its own record of each time the report was signed, emailed or changed after signing. Nobody can write to it except the database.');
    }

    // 03: the agreement and the acceptance.
    step('Adding the agreement', 0.54);
    const s = report.sections || {};
    const ag = s.agreement || {};
    const ack = s.acknowledgement || {};
    const log = auditLogOf(report);
    const byLink = log.find((e) => e.event === 'client-agreement-applied');
    const ackByLink = log.find((e) => e.event === 'client-acceptance-applied');
    const sigImg = (src) => {
      const safe = window.HtmlSafe && window.HtmlSafe.imageSrc ? window.HtmlSafe.imageSrc(src) : '';
      return safe ? `<p><img class="sig" src="${safe}" alt="Signature"></p>` : '';
    };
    let agBody = '';
    if (ag.agreementStatus || ag.agreementAcceptedBy || ag.agreementSignature || ag.noAgreementReason) {
      agBody += '<h2>Inspection agreement</h2>' + kv([
        ['Status', ag.agreementStatus || (ag.agreementSignature ? 'Signed by the client' : '')],
        ['Accepted by', ag.agreementAcceptedBy],
        ['Date agreed', day(ag.agreementAcceptedAt)],
        ['Signed at', ag.agreementSignedAt ? when(ag.agreementSignedAt) : ''],
        ['How', ag.agreementSignature ? (byLink ? `By the client's own link, filed on the report ${when(byLink.at)} by ${byLink.userEmail || 'unknown'}` : 'On site, on the technician\'s device') : ''],
        ['Why there is no signed agreement', ag.noAgreementReason],
      ]) + sigImg(ag.agreementSignature);
    }
    if (ack.ackStatus || ack.clientAckName || ack.clientSignature) {
      agBody += '<h2>Client acknowledgement on the report</h2>' + kv([
        ['Status', ack.ackStatus],
        ['Name', ack.clientAckName],
        ['Date', day(ack.clientAckDate)],
        ['How', ack.clientSignature ? (ackByLink ? `By the client's own link, filed on the report ${when(ackByLink.at)} by ${ackByLink.userEmail || 'unknown'}` : 'On site, on the technician\'s device') : ''],
        ['Note', ack.ackNotSignedNote],
      ]) + sigImg(ack.clientSignature);
    }
    if (server.acceptances && server.acceptances.length) {
      agBody += '<h2>The server\'s record of what the client accepted by link</h2>'
        + '<p class="muted">Written by Scope\'s server when the client pressed accept on their own link. The address and device are what their browser reported.</p>'
        + table(['What', 'Name given', 'When', 'Internet address', 'Device (browser)', 'Put on the report', 'Replaced'],
          server.acceptances.map((r) => [esc(r.kind === 'agreement' ? 'Inspection agreement' : 'Quote / report acceptance'), esc(r.accepted_name), esc(when(r.accepted_at)),
            esc(r.ip || ''), `<code>${esc(r.user_agent || '')}</code>`, esc(when(r.applied_to_report_at)), esc(when(r.superseded_at))]));
      // The words their link showed them, frozen by the server the moment
      // they accepted (migration 030: never a live lookup).
      for (const r of server.acceptances) {
        const pr = r && r.presented && typeof r.presented === 'object' ? r.presented : null;
        if (!pr) continue;
        if (Array.isArray(pr.terms) && pr.terms.length) {
          agBody += `<h2>The words ${esc(r.accepted_name || 'the client')} agreed to on their link${pr.version ? ` (agreement version ${esc(pr.version)})` : ''}</h2>`
            + pr.terms.map((t) => `<p><strong>${esc(t && t.heading)}</strong> ${esc(t && t.text)}</p>`).join('')
            + (pr.accessLimitations ? `<p><strong>Access limitations agreed:</strong> ${esc(pr.accessLimitations)}</p>` : '');
        } else {
          agBody += `<h2>What ${esc(r.accepted_name || 'the client')} was shown when they accepted</h2><pre>${esc(JSON.stringify(pr, null, 2).slice(0, 20000))}</pre>`;
        }
      }
    }
    if (server.failed && server.failed.includes(FAILED.acceptances)) {
      agBody += `<p class="flag">${esc(FAILED.acceptances)} could not be read from the server when this pack was made (an error, or no answer in 8 seconds). Make the pack again with signal to add it.</p>`;
    }
    if (!agBody) agBody = '<p>No agreement or client acknowledgement is recorded on this report.</p>';
    agBody += '<p class="muted">The words the client agreed to are the terms printed in the report PDF (file 01).</p>';
    await add('03-Agreement and acceptance.html', page('Agreement and acceptance', head, agBody), 'The agreement, who accepted it, when and how.');

    // 04: weather, times and chemicals.
    step('Adding the weather, times and chemicals', 0.57);
    const cd = s.clientDetails || {};
    const safety = s.safety || {};
    const insp = s.inspector || {};
    const chemRows = window.ChemRegister && window.ChemRegister.rowsForReport ? window.ChemRegister.rowsForReport(report, job, {}) : [];
    const timesBody = '<h2>Times</h2>' + kv([
      ['Booked for', when(job.scheduledAt)],
      ['Date on the report', day(cd.inspectionDate)],
      ['Start time on the report', str(cd.inspectionTime)],
      ['Finish time on the report', str(cd.applicationFinishTime)],
      ['Inspection started in Scope', when(job.inspectionStartedAt)],
      ['Inspection finished in Scope', when(job.inspectionEndedAt)],
      ['Report signed', when(report.finalizedAt)],
      ['Report emailed', when(report.emailedAt)],
    ]) + '<h2>Weather</h2>' + kv([
      ['Weather on the report', str(cd.weather) || 'Not recorded'],
      ['Applied outdoors with spray equipment', str(safety.appliedOutdoorsWithSpray)],
      ['Wind speed (km/h)', str(safety.windSpeed)],
      ['Wind direction', str(safety.windDirection)],
      ['Temperature (C)', str(safety.temperature)],
      ['Wind changes', str(safety.windChanges)],
    ]) + '<h2>Who did the work</h2>' + kv([
      ['Technician', str(insp.inspectorName)],
      ['Licence', str(insp.inspectorLicence)],
      ['Assigned to in Scope', str(job.assignedTo)],
    ]) + '<h2>Chemicals applied</h2>'
      + table(['Product', 'Active constituent', 'Area applied', 'Concentrate used', 'Dilution rate', 'Total applied', 'Batch', 'Applicator'],
        chemRows.map((r) => [r.productName, r.activeConstituent, r.areaApplied, r.concentrateUsed, r.dilutionRate, r.totalApplied, r.batchNumber, [r.applicatorName, r.applicatorLicence].filter(Boolean).join(', ')].map(esc)))
      + (chemRows.length ? '<p class="muted">The same rows as the business\'s chemical register, in 04-Chemicals applied.csv.</p>' : '');
    await add('04-Weather, times and chemicals.html', page('Weather, times and chemicals', head, timesBody), 'When the work was booked, started, finished and signed; the weather; who did it; the chemicals applied.');
    if (chemRows.length && window.ChemRegister.toCsv) {
      await add('04-Chemicals applied.csv', '﻿' + window.ChemRegister.toCsv(chemRows) + '\r\n', 'This job\'s rows of the chemical register.');
    }

    // 05: invoices and payments.
    const I = window.Invoicing;
    const invList = (invoices || []).filter((inv) => inv && typeof inv === 'object').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    if (invList.length) {
      step('Adding the invoices', 0.6);
      const invRows = [];
      for (const inv of invList) {
        const label = safeName(inv.number || `draft ${isoDay(inv.createdAt || made)}`, 40, 'Invoice');
        let file = '';
        if (window.InvoiceUI && window.InvoiceUI.htmlFor) {
          try {
            // eslint-disable-next-line no-await-in-loop
            const blob = await htmlPdf(window.InvoiceUI.htmlFor(inv), window.InvoiceUI.STYLE, `${label}.pdf`);
            // eslint-disable-next-line no-await-in-loop
            file = (await add(`05-Invoice ${label}.pdf`, blob, `Invoice ${inv.number || '(not numbered)'}, as it stands in Scope.`)).name;
          } catch (e) {
            if (e instanceof Cancelled) throw e;
            file = '';
          }
        }
        const totals = I && I.computeTotals ? I.computeTotals(inv) : { totalCents: 0 };
        const paid = I && I.isPaid ? I.isPaid(inv) : !!inv.paidAt;
        invRows.push([inv.number || '(not numbered)', day(inv.issueDate), day(inv.dueDate), I && I.formatMoney ? I.formatMoney(totals.totalCents) : String(totals.totalCents / 100),
          paid ? `Paid${inv.paidAt ? ' ' + when(inv.paidAt) : ''}${inv.paidMethod ? ' by ' + inv.paidMethod : ''}` : 'Not paid',
          inv.emailedAt ? `${when(inv.emailedAt)}${inv.clientEmail ? ' to ' + inv.clientEmail : ''}` : '',
          [inv.xeroStatus ? `Xero: ${inv.xeroStatus}` : '', inv.squareStatus ? `Square: ${inv.squareStatus}` : ''].filter(Boolean).join('; '),
          file || 'not made']);
      }
      await add('05-Invoices and payments.html', page('Invoices and payments', head,
        table(['Invoice', 'Issued', 'Due', 'Total', 'Payment', 'Emailed', 'Accounts', 'File'], invRows.map((r) => r.map(esc)))),
      'Each invoice for this job and how it was paid.');
    }

    // 06: the quote it was booked from (v230), as sent.
    const Q = window.Quotes;
    const quoteList = (quotes || []).filter((q) => q && typeof q === 'object');
    if (quoteList.length && Q) {
      step('Adding the quote', 0.63);
      let qBody = '';
      for (const q of quoteList) {
        const r = Q.responseOf ? Q.responseOf(q) : null;
        const copies = Q.sentCopies ? Q.sentCopies(q) : [];
        const agreed = (r && copies.find((c) => (Number(c.revision) || 0) === (Number(r.revision) || 0))) || (copies.length ? copies[copies.length - 1] : null);
        const shown = agreed ? { ...q, ...agreed, lineItems: agreed.lineItems, revision: agreed.revision } : q;
        const label = safeName(q.number || 'not numbered', 30, 'Quote');
        const which = q.bookedJobId === jobId ? 'booked from' : 'quoted from this job';
        let file = '';
        if (window.QuotesUI && window.QuotesUI.quoteHtml) {
          try {
            // eslint-disable-next-line no-await-in-loop
            const blob = await htmlPdf(window.QuotesUI.quoteHtml(shown), window.QuotesUI.STYLE || '', `${label}.pdf`);
            // eslint-disable-next-line no-await-in-loop
            file = (await add(`06-Quote ${label}${agreed ? ` (revision ${Number(agreed.revision) || copies.length}, as sent)` : ' (never sent)'}.pdf`, blob,
              `Quote ${q.number || ''}, ${which} (${agreed ? 'the copy the client was sent' : 'never sent'}).`)).name;
          } catch (e) {
            if (e instanceof Cancelled) throw e;
            file = '';
          }
        }
        qBody += `<h2>Quote ${esc(q.number || '(not numbered)')} (${esc(which)})</h2>` + kv([
          ['Status', Q.statusWords ? Q.statusWords(q) : str(q.status)],
          ['Answer', r ? `${r.kind === 'accepted' ? 'Accepted' : 'Declined'} by ${r.name || 'the client'}, ${when(r.at)}, ${r.source === 'office' ? `taken by the office (${r.byEmail || 'unknown'})` : 'on the client\'s own link'}${r.reason ? `. Reason: ${r.reason}` : ''}` : 'No answer recorded'],
          ['Booked', q.bookedAt ? when(q.bookedAt) : ''],
          ['File', file || 'not made'],
        ]) + table(['Revision', 'Sent', 'By', 'To', 'Total'], copies.map((c) => [String(c.revision || ''), when(c.at), c.byEmail || '', (c.to || []).join(', '),
          I && I.formatMoney ? I.formatMoney(c.totalCents || 0) : String((c.totalCents || 0) / 100)].map(esc)));
      }
      await add('06-Quotes.html', page('Quotes', head, qBody), 'The quote this job was booked from: each copy sent and the answer.');
    }

    // 07: messages sent or opened for this job.
    step('Adding the messages', 0.66);
    const msgs = messageRows(job, report, invList, quoteList, server);
    await add('07-Messages.html', page('Messages for this job', head,
      `<p class="muted">What Scope recorded as sent, opened or said for this job. A message opened in the person's own Messages or email app is recorded by its kind, when and by whom; Scope does not keep its words.${server.asked ? '' : server.demo ? ' This is the demo: nothing was read from a server.' : ' The server\'s own records (booking notices, reminders and text replies) were not read: make the pack signed in, with signal, to add them.'}</p>`
      + (server.failed && server.failed.includes(FAILED.messages) ? `<p class="flag">${esc(FAILED.messages)} could not be read from the server when this pack was made (an error, or no answer in 8 seconds), so this list may be short. Make the pack again with signal to add it.</p>` : '')
      + table(['When', 'What', 'How', 'By', 'To / detail', 'Status'], msgs.map((m) => [when(m.at), m.what, m.how, m.by, m.detail, m.status].map(esc)))),
    'Every message sent, opened or logged for this job.');
    await add('07-Messages.csv', csv(['When', 'When (UTC)', 'What', 'How', 'By', 'To / detail', 'Status'], msgs.map((m) => [when(m.at), isoUtc(m.at), m.what, m.how, m.by, m.detail, m.status])), 'The same list as a spreadsheet.');

    // Photos: one at a time, each read once and let go.
    const toAdd = items.filter((it) => it.name && it.blob);
    for (let i = 0; i < toAdd.length; i += 1) {
      step(`Adding photos: ${i + 1} of ${toAdd.length}`, 0.68 + 0.28 * (i / Math.max(1, toAdd.length)));
      const it = toAdd[i];
      // eslint-disable-next-line no-await-in-loop
      await add(it.name, it.blob, it.kind === 'voice' ? it.where : `${it.where}${it.at ? `, taken ${when(it.at)}` : ''}`, it.at || made);
    }
    const stillMissing = items.filter((it) => it.name && !it.blob);
    const sameAs = items.filter((it) => it.sameAs);

    // 00: the contents, last, so it lists everything above.
    step('Writing the contents page', 0.97);
    const B = window.Org ? window.Org.get() : {};
    const business = (window.Org && window.Org.businessName && window.Org.businessName()) || B.name || '';
    const nPhotos = files.filter((f) => f.name.startsWith('photos/')).length;
    const contents = page('Records pack', `${esc(business)}${B.abn ? ` &middot; ABN ${esc(B.abn)}` : ''}`,
      `<p class="statement">${esc(STATEMENT)} ${keptSays && kept.some((x) => x.file) ? `${esc(keptSays)} ${esc(pdfSays)}` : `${esc(pdfSays)}${keptSays ? ` ${esc(keptSays)}` : ''}`}</p>`
      + '<h2>The job</h2>' + kv([
        ['Client', str(cd.clientName) || str(job.name)],
        ['Property', addressOf(job, report)],
        ['Report', title],
        ['Signed', `${when(report.finalizedAt)}${str(insp.inspectorName) ? ` by ${str(insp.inspectorName)}` : ''}${str(insp.inspectorLicence) ? ` (licence ${str(insp.inspectorLicence)})` : ''}`],
        ['Emailed to the client', when(report.emailedAt)],
        ['Changed after signing', amended ? `${amended} time${amended === 1 ? '' : 's'}, each listed in the history` : 'No'],
        ['Copies kept as signed and changed', window.KeptCopies ? (kept.length
          ? `${kept.length}: ${kept.map((x) => `${window.KeptCopies.title(x.entry)}${x.file ? '' : ' (not in this pack)'}`).join('; ')}`
          : `None (${{ before: 'signed before Scope kept copies, December 2026', sub: 'a subcontractor\'s report not yet reviewed', unknown: 'none has reached this device' }[window.KeptCopies.noneReason ? window.KeptCopies.noneReason(report, job) : 'before'] || 'none has reached this device'})`) : ''],
        ['Scope job number', String(job.id || '')],
      ])
      + '<h2>This pack</h2>' + kv([
        ['Made by', me.email && me.email !== me.name ? `${me.name} (${me.email})` : me.name],
        ['Made', `${when(made)} (${isoUtc(made)})`],
        ['Times in this pack', zoneNote()],
        ['Made with', `Scope ${appBuild || '(build not known)'}`],
        ['Files', `${files.length + 1}, with ${nPhotos} photo${nPhotos === 1 ? '' : 's'}`],
      ])
      + '<h2>Files</h2><p class="muted">The SHA-256 fingerprint of each file is as it was put in this pack. A copy with the same fingerprint has not been changed since.</p>'
      + table(['File', 'What it is', 'Size', 'SHA-256'], [['00-Contents.html', 'This page.', '', '']].concat(files.map((f) => [f.name, f.what, fmtSize(f.size), f.sha256]))
        .map((r, i) => [`<span class="file">${esc(r[0])}</span>`, esc(r[1]), i ? esc(r[2]) : '', r[3] ? `<code>${esc(r[3])}</code>` : '']))
      + (sameAs.length ? `<p class="muted">${sameAs.length} of the job's photo${sameAs.length === 1 ? ' is' : 's are'} the same picture filed into the report, so ${sameAs.length === 1 ? 'it is' : 'they are'} in the pack once, under photos/report.</p>` : '')
      + '<h2>Missing from this pack</h2>'
      + (kept.some((x) => !x.file)
        ? `<p class="flag">${kept.filter((x) => !x.file).length === 1 ? 'A kept copy is' : 'Kept copies are'} not in this pack:</p><ul>${kept.filter((x) => !x.file).map((x) => `<li>${esc(window.KeptCopies.title(x.entry))}: ${esc(x.why || 'not found')}</li>`).join('')}</ul>`
        : '')
      + (strays.length
        ? `<p class="flag">${strays.length === 1 ? 'A file is' : `${strays.length} files are`} in Scope's store of kept copies for this job that no line of the report's history names. ${strays.length === 1 ? 'It is' : 'They are'} not in this pack and ${strays.length === 1 ? 'is' : 'are'} not a kept copy of this report:</p><ul>${strays.map((f) => `<li>${esc(f.name)}: ${esc(fmtSize(f.size))}, uploaded ${esc(when(f.uploadedAt))} by ${esc(f.uploadedBy || 'an account no longer in Scope')} (the server's own record)</li>`).join('')}</ul>`
        : '')
      + (server.failed && server.failed.length
        ? `<p class="flag">${server.failed.length === 1 ? 'This server record' : 'These server records'} could not be read when the pack was made (an error, or no answer in 8 seconds). Make the pack again with signal to add ${server.failed.length === 1 ? 'it' : 'them'}.</p><ul>${server.failed.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`
        : '')
      + (stillMissing.length
        ? `<p class="flag">${stillMissing.length} file${stillMissing.length === 1 ? ' was' : 's were'} not on this device and could not be downloaded when the pack was made. The person making it chose to go ahead without ${stillMissing.length === 1 ? 'it' : 'them'}.</p>`
          + table(['Would have been', 'What', 'Why'], stillMissing.map((it) => [it.name, it.where, it.path ? 'Could not be downloaded (no signal, or the photo store did not answer)' : 'Not uploaded yet from the phone it was taken on'].map(esc)))
        : `<p>${(server.failed && server.failed.length) || kept.some((x) => !x.file) ? 'No photos are missing: ' : 'Nothing: '}every photo of the report and the job is in the pack.</p>`)
      + '<h2>What Scope does not keep</h2><ul>'
      // v234: a report signed from v234 on has its copy as signed kept.
      + (kept.some((x) => x.entry.kind === 'signed' && x.entry.of === report.finalizedAt)
        ? ''
        : `<li>A separate copy of the report as it was first signed, for this report: ${esc(firstSignedWhy)}. Scope keeps the report as it stands now, and every change made after signing is listed in the history with what it said before and after, who changed it, when and why (long answers shortened to 140 characters).</li>`)
      + `<li>The exact PDF file attached to each email. Scope keeps when the report was emailed, to whom and what the email service said about delivery${kept.length ? ', and (from December 2026) which kept copy the emailed PDF was drawn from and that PDF\'s SHA-256, in the history' : ''}. The report PDF ${kept.some((x) => x.file) ? '"01-Report as kept now"' : 'in this pack'} is drawn again today from the report as kept now; Scope's report layout has changed over time, so it may look different from the copy emailed.${server.clientCopy ? ' The copy stored for the client\'s link is included exactly as stored.' : ''}</li>`
      + '<li>The words of texts and emails opened in the person\'s own Messages or email app ("On my way", review requests, follow-ups). Scope records their kind, when and by whom.</li>'
      + '<li>What was said on phone calls. Scope keeps the outcome chosen and any note typed.</li>'
      + (server.asked ? '' : server.demo ? '<li>This is the demo: the pack was made from the demo\'s records on this device, and nothing was read from a server.</li>' : '<li>This pack was made without the server\'s own records (signed out, the demo, or no signal): its record of each signing and email, the client\'s acceptance by link with their internet address and device, booking notices and text replies. Make it again signed in, with signal, to add them.</li>')
      + '</ul>');
    await add('00-Contents.html', contents, 'This page.');
    const listed = files.pop(); // the contents page lists itself first
    files.unshift(listed);

    step('Finishing', 1);
    const blob = zip.finish({ first: ['00-Contents.html'] });
    const name = packName(job, report, made);
    return { blob, name, files, bytes: blob.size, missing: stillMissing, photos: nPhotos, made, by: me };
  }

  // Everything sent, opened or logged for this job, oldest first.
  const VIA = { text: 'Opened in Messages', email: 'Opened in email', copy: 'Copied to send', skipped: 'Skipped (nothing sent)', phone: 'Told by phone or in person (nothing sent)' };
  const KIND = { on_my_way: '"On my way" text', review: 'Review request', followup: 'Follow-up', booking_told: 'Client marked as told of the booking' };
  const TOPIC = { due: 'Follow-up', service: 'Service reminder', invoice: 'Invoice reminder' };
  function messageRows(job, report, invoices, quotes, server) {
    const out = [];
    const statusWords = (st) => (window.ClientHistory && window.ClientHistory.statusWords ? window.ClientHistory.statusWords(st) : str(st));
    const sendsTo = (rec, fallback) => {
      const SS = window.SendSheet;
      const sends = SS && SS.currentSends ? SS.currentSends(rec) : [];
      return sends.length ? sends.map((x) => x.email).filter(Boolean).join(', ') : (fallback || '');
    };
    const cd = (report && report.sections && report.sections.clientDetails) || {};
    if (report && report.emailedAt) {
      out.push({ at: report.emailedAt, what: 'Report emailed', how: 'Email from Scope', by: '', detail: sendsTo(report, cd.clientEmail || job.clientEmail), status: statusWords(report.emailStatus) });
    }
    for (const inv of invoices || []) {
      if (inv && inv.emailedAt) out.push({ at: inv.emailedAt, what: `Invoice ${inv.number || ''} emailed`.replace(/\s+/g, ' '), how: 'Email from Scope', by: '', detail: sendsTo(inv, inv.clientEmail), status: statusWords(inv.emailStatus) });
    }
    for (const q of quotes || []) {
      const copies = window.Quotes && window.Quotes.sentCopies ? window.Quotes.sentCopies(q) : [];
      for (const c of copies) out.push({ at: c.at, what: `Quote ${q.number || ''} sent (revision ${c.revision || ''})`, how: 'Email from Scope', by: c.byEmail || '', detail: (c.to || []).join(', '), status: '' });
    }
    const f = fu(job);
    for (const e of (Array.isArray(f.ownMessages) ? f.ownMessages : [])) {
      if (!e || !Number.isFinite(e.at)) continue;
      const what = e.kind === 'followup' ? (TOPIC[e.topic] || 'Follow-up') : (KIND[e.kind] || str(e.kind));
      out.push({ at: e.at, what, how: VIA[e.via] || str(e.via), by: str(e.by), detail: Number.isFinite(e.etaAt) ? `Said about ${when(e.etaAt)}` : (Number.isFinite(e.forAt) ? `For the visit ${when(e.forAt)}` : ''), status: '' });
    }
    for (const e of (Array.isArray(f.log) ? f.log : [])) {
      if (!e || !Number.isFinite(e.at)) continue;
      const o = window.FollowUps && window.FollowUps.outcome ? window.FollowUps.outcome(e.outcome) : null;
      out.push({ at: e.at, what: `Call: ${o ? o.label : str(e.outcome).replace(/_/g, ' ')}`, how: 'Phone', by: '', detail: str(e.note), status: '' });
    }
    if (f.serviceReminder && Number.isFinite(f.serviceReminder.sentAt)) {
      out.push({ at: f.serviceReminder.sentAt, what: 'Service reminder', how: f.serviceReminder.sentBy === 'email' ? 'Email' : 'Text', by: '', detail: str(f.serviceReminder.serviceName), status: 'The person said it went' });
    }
    if (server && server.messages && window.ClientHistory && window.ClientHistory.serverEntries) {
      for (const m of window.ClientHistory.serverEntries(server.messages.rows, server.messages.sms, [job])) {
        out.push({ at: m.at, what: m.title, how: m.kind === 'reply' ? 'Text to the business' : 'Sent by Scope\'s server', by: '', detail: m.detail, status: m.status || '' });
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }

  window.RecordsPack = {
    mayMake, safeName, packName, fmtSize, photoItems, historyRows, historyCsv, csvCell, build, record, packsOf, packLine,
    messageRows, reportStatement, keptStatement, serverRecords, EVENT_WORDS, STATEMENT, zoneNote, zoneNow, FAILED, when, isoDay, Cancelled, _io: io,
  };

  // =========================================================================
  // The screen part: the button on the job and on the signed report, and the
  // panel that shows the pack being made and says its size before saving.
  // =========================================================================
  const ROW_ID = 'records-pack-row';
  const PANEL_ID = 'records-pack-panel';
  let busy = false;
  let rowTicket = 0;

  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const LABEL = '🗂 Records pack';

  async function signedReportFor(jobId) {
    const r = jobId ? await window.DB.getReport(jobId).catch(() => null) : null;
    return r && r.finalizedAt ? r : null;
  }

  // On the job screen, in the status card under Open Report.
  async function renderJobRow(job, opts) {
    const ticket = ++rowTicket;
    const drop = () => { const old = document.getElementById(ROW_ID); if (old) old.remove(); };
    const card = document.querySelector('#view-job .inspection-card');
    if (!card || !job || (opts && opts.sub) || !mayMake()) { drop(); return null; }
    // Another job's button never stays on this job's screen while its report
    // is read: a quick tap would have made that other job's pack.
    { const old = document.getElementById(ROW_ID); if (old && old.dataset.jobId !== job.id) old.remove(); }
    const report = await signedReportFor(job.id);
    if (ticket !== rowTicket) return null;
    if (!report) { drop(); return null; }
    const row = make('div', 'records-pack-row');
    row.id = ROW_ID;
    row.dataset.jobId = job.id;
    const btn = make('button', 'btn btn-outline full records-pack-btn', LABEL);
    btn.type = 'button';
    btn.id = 'records-pack-btn';
    btn.addEventListener('click', () => open(job.id));
    row.appendChild(btn);
    const last = packsOf(job).slice(-1)[0];
    const line = make('p', 'records-pack-last', last ? packLine(last) : 'The signed report, photos, history, agreement, chemicals and invoices in one file, for an insurer or a dispute.');
    line.id = 'records-pack-last';
    row.appendChild(line);
    const old = document.getElementById(ROW_ID);
    if (old) old.replaceWith(row);
    else {
      const after = document.getElementById('client-link-btn') || document.getElementById('view-invoice-btn') || document.getElementById('view-report-btn');
      if (after && after.parentNode === card) after.insertAdjacentElement('afterend', row);
      else card.appendChild(row);
    }
    return row;
  }

  // On the signed report's top card (report.js renderReportProgress).
  function renderReportButton(card, report) {
    const old = document.getElementById('report-records-pack-btn');
    if (!card || !report || !report.finalizedAt || !mayMake()) { if (old) old.remove(); return null; }
    if (old && old.dataset.jobId === report.jobId) return old;
    if (old) old.remove();
    const btn = make('button', 'btn btn-outline full records-pack-btn', LABEL);
    btn.type = 'button';
    btn.id = 'report-records-pack-btn';
    btn.dataset.jobId = report.jobId;
    btn.addEventListener('click', () => open(report.jobId));
    card.appendChild(btn);
    return btn;
  }

  function close() {
    const p = document.getElementById(PANEL_ID);
    if (p) { p.__cancelled = true; p.remove(); }
  }

  // One pack at a time: a second tap while one is being made says so and
  // makes nothing.
  async function open(jobId) {
    if (busy) { toast('Already making the records pack.'); return null; }
    if (!mayMake()) { toast('Only the owner can make a records pack.'); return null; }
    busy = true;
    try { return await openNow(jobId); } finally { busy = false; }
  }

  async function openNow(jobId) {
    close();
    const panel = make('section', 'modal records-pack-panel');
    panel.id = PANEL_ID;
    const card = make('div', 'business-card records-pack-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'records-pack-title');
    const h = make('h2', '', 'Records pack');
    h.id = 'records-pack-title';
    h.tabIndex = -1;
    const hint = make('p', 'business-hint records-pack-hint', 'One file with this job\'s records, for an insurer, a tribunal or a solicitor. Made on this device. Nothing is sent to anyone.');
    const status = make('p', 'records-pack-status', 'Starting');
    status.id = 'records-pack-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const bar = make('div', 'progress-bar records-pack-bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-labelledby', 'records-pack-status');
    const fill = make('span');
    fill.id = 'records-pack-fill';
    bar.appendChild(fill);
    const ready = make('div', 'records-pack-ready hidden');
    ready.id = 'records-pack-ready';
    const err = make('p', 'two-step-error hidden');
    err.id = 'records-pack-error';
    err.setAttribute('role', 'alert');
    const actions = make('div', 'records-pack-actions');
    const download = make('button', 'btn btn-primary full hidden', 'Download');
    download.type = 'button';
    download.id = 'records-pack-download';
    const closeBtn = make('button', 'btn btn-secondary full', 'Cancel');
    closeBtn.type = 'button';
    closeBtn.id = 'records-pack-close';
    closeBtn.addEventListener('click', close);
    actions.append(download, closeBtn);
    card.append(h, hint, status, bar, ready, err, actions);
    panel.appendChild(card);
    document.body.appendChild(panel);
    try { h.focus({ preventScroll: true }); } catch (e) { /* focus is a courtesy */ }

    const step = (text, frac) => {
      if (!panel.isConnected) return;
      status.textContent = text;
      const pct = Math.max(0, Math.min(100, Math.round((frac || 0) * 100)));
      fill.style.width = `${pct}%`;
      bar.setAttribute('aria-valuenow', String(pct));
    };
    let result = null;
    try {
      result = await build(jobId, { step, cancelled: () => !!panel.__cancelled || !panel.isConnected });
    } catch (e) {
      if (e instanceof Cancelled || !panel.isConnected) return null;
      if (window.ErrorLog) window.ErrorLog.note(e, 'records pack: build');
      status.textContent = 'The records pack could not be made.';
      err.textContent = (e && e.message) || 'Something went wrong. Try again.';
      err.classList.remove('hidden');
      closeBtn.textContent = 'Close';
      return null;
    }
    if (!result) { close(); toast('Nothing made. Tap Records pack again once the photos have come down.'); return null; }
    if (!panel.isConnected || panel.__cancelled) return null;

    // Recorded on the job: "Records pack made by Sam".
    try {
      const saved = await record(jobId, { at: result.made, by: result.by.email, name: result.by.name, files: result.files.length, bytes: result.bytes, missing: result.missing.length, build: String(window.APP_VERSION || '') });
      if (saved) {
        const line = document.getElementById('records-pack-last');
        if (line && document.getElementById(ROW_ID) && document.getElementById(ROW_ID).dataset.jobId === jobId) line.textContent = packLine(packsOf(saved).slice(-1)[0]);
      }
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'records pack: record on the job');
    }

    const size = fmtSize(result.bytes);
    step(`Ready: ${result.files.length} files, ${size}`, 1);
    ready.innerHTML = '';
    const name = make('p', 'records-pack-name', result.name);
    name.id = 'records-pack-name';
    const what = make('ul', 'records-pack-list');
    what.id = 'records-pack-list';
    const has = (re) => result.files.some((f) => re.test(f.name));
    const keptIn = result.files.filter((f) => /^01-(Signed copy|Reviewed copy|Version) \d+ - /.test(f.name)).length;
    const lines = [
      // v234: the copies kept as it was signed and changed, exactly as kept.
      keptIn ? `${keptIn} cop${keptIn === 1 ? 'y' : 'ies'} kept as signed and changed (PDF)` : '',
      'The report as kept now (PDF)',
      `${result.photos} photo${result.photos === 1 ? '' : 's'}`,
      'History of the report (page and spreadsheet)',
      has(/^03-/) ? 'Agreement and acceptance' : '',
      'Weather, times and chemicals',
      has(/^05-/) ? 'Invoices and payments' : '',
      has(/^06-/) ? 'The quote' : '',
      'Messages for this job',
    ].filter(Boolean);
    for (const l of lines) what.appendChild(make('li', '', l));
    ready.append(name, what);
    if (result.missing.length) {
      const miss = make('p', 'records-pack-missing', `${result.missing.length} file${result.missing.length === 1 ? ' is' : 's are'} missing. The contents page lists ${result.missing.length === 1 ? 'it' : 'them'}.`);
      miss.id = 'records-pack-missing';
      ready.appendChild(miss);
    }
    ready.classList.remove('hidden');
    download.textContent = `Download (${size})`;
    download.classList.remove('hidden');
    closeBtn.textContent = 'Close';
    const file = new File([result.blob], result.name, { type: 'application/zip' });
    // A download starts at once and io.deliver returns straight away, so a
    // double tap would save it twice (hundreds of MB on a big job). After a
    // save the button rests for a few seconds, then offers "Save again".
    let saving = false;
    download.addEventListener('click', async () => {
      if (saving) return;
      saving = true;
      download.disabled = true;
      let how = null;
      try {
        how = await io.deliver(file);
        if (how === 'cancelled') toast('Not saved: the share sheet was closed.');
        else if (how) toast(how === 'shared' ? 'Records pack ready to save or share.' : `Records pack saved (${size}). Look in Downloads.`);
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'records pack: save');
        toast('The records pack could not be saved. Try again.');
      }
      const again = () => { saving = false; download.disabled = false; };
      if (how === 'downloaded' || how === 'shared') {
        download.textContent = how === 'shared' ? 'Shared' : 'Saved. Look in Downloads.';
        setTimeout(() => { download.textContent = `Save again (${size})`; again(); }, SAVE_REST_MS);
      } else again();
    });
    try { download.focus({ preventScroll: true }); } catch (e) { /* a courtesy */ }
    return result;
  }

  window.RecordsPackUI = { renderJobRow, renderReportButton, open, close, busy: () => busy };
})();
