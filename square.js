// ---------------------------------------------------------------------------
// square.js - Scope invoices added to Square, and Square's "paid" back (v209).
//
// PURPOSE   Tal keeps Square as the business's payment app. With Settings >
//           Square > "Copy invoices to Square" on, every invoice Scope issues
//           is added to Square already filled in (client, lines, GST, total,
//           Scope's number), so it can be charged in the Square app, or the
//           client can pay online from the "Pay online" button in Scope's own
//           invoice email. When Square takes the money the invoice shows as
//           paid by itself (the square-webhook Edge Function). Marked paid here
//           by cash or transfer, the Square copy is cancelled so it cannot be
//           paid twice. Changed after it went, a fresh copy is made ("-2").
//           Drafts never go; issuing one (Email, Xero, or "Add to Square")
//           sends it. Nothing new goes while the switch is off.
//
//           The server does the work (supabase/functions/square-invoice, every
//           rule in supabase/functions/_shared/square-invoice.js) and holds
//           the Square token: this file never sees one. It asks the server to
//           copy an invoice the server can already read under the business's
//           own rules (the owner any, a technician their own jobs', a
//           subcontractor none), so the invoice is synced up first.
//
//           v209 review: every device checks the copies it can see after a
//           sync (reconcile), so a change or a cash payment made on a phone
//           that did not know about the copy still reaches Square; typing
//           (autosave) never makes a fresh copy, only a real save does.
// EXPOSES   window.SquareCopy = { on, live, copyNow, cancelNow, refreshLink,
//           reconcile, fingerprint, contactFor, renderInvoice, settingsSection,
//           describe, statusWords, processQueue, queued, setInvoker, FIELDS,
//           QUEUE_KEY, PAID_METHOD }
// DEPENDS   db.js, invoicing.js, common.js, dialog.js; sync.js
//           (Sync.pushInvoice) and supabaseClient when signed in. All looked
//           up when used.
// TOUCHES   localStorage "scope.square-queue.v1": copies and cancels waiting
//           for signal (this phone only).
// TESTS     tests/run-tests.js - "Square (v209)" tests.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const FUNCTION_NAME = 'square-invoice';
  const QUEUE_KEY = 'scope.square-queue.v1';
  const PAID_METHOD = 'Card (Square)';
  // The fields the server writes on an invoice (sync.js SQUARE_COLUMNS).
  const FIELDS = ['squareInvoiceId', 'squareOrderId', 'squareCustomerId', 'squareVersion', 'squareStatus',
    'squarePublicUrl', 'squareNumber', 'squareSyncedAt', 'squareError', 'squareFingerprint'];
  const PAYABLE = new Set(['UNPAID', 'SCHEDULED', 'PARTIALLY_PAID']);
  const ENDED = new Set(['CANCELED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED']);
  // Set-up problems are the owner's, in Settings, not this invoice's.
  const SETUP_CODES = new Set(['not-set-up', 'token', 'location', 'needs-update', 'other-business', 'owner-only']);
  // A copy changed on another device is left alone this long after its last
  // save, in case someone is still typing on it there.
  const QUIET_MS = 3 * 60000;
  // Square's pay-online link can expire; one held longer than this is fetched
  // again before it is handed out.
  const LINK_FRESH_MS = 24 * 3600000;
  const RETRY_MS = 60000;

  const WORDS = {
    needsCloud: "Square needs Scope's cloud. Sign in first.",
    noSignal: 'Goes to Square when you have signal.',
    noSignalCancel: 'The Square copy is cancelled when you have signal.',
    notAnswering: "Square isn't answering. Scope will try again shortly.",
    refused: "Scope's server would not take this invoice from your login, so it did not go to Square.",
    unreachable: "Could not reach Scope's server. It will try again when you have signal.",
    draft: 'Only a sent invoice goes to Square.',
    paid: 'This invoice is already paid, so it does not go to Square.',
    setupStaff: "Square isn't working yet. Tell the business owner.",
    needsContact: "Add the client's email above, or a mobile on the job, so Square can find them.",
    cancelledOff: 'Square copies are switched off, so the old copy in Square is cancelled.',
    alreadyCard: 'Square already has this payment. Nothing more to do.',
  };

  const upper = (s) => String(s || '').toUpperCase();
  const toast = (m) => (window.Common && window.Common.toast ? window.Common.toast(m) : console.log(m));
  const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;
  const getInv = (id) => (window.DB ? window.DB.getInvoice(id).catch(() => null) : Promise.resolve(null));
  const owner = () => {
    try { return window.Invoicing && window.Invoicing.access ? !!window.Invoicing.access().admin : true; } catch (e) { return true; }
  };

  // ---------- the switch ----------
  function on() {
    const o = window.Org && typeof window.Org.get === 'function' ? window.Org.get() : null;
    return !!(o && o.squareSupported && o.squareOn === true);
  }

  // ---------- the client, as the server works it out ----------
  // The same rules as contactFor/toE164AU/fingerprint in
  // supabase/functions/_shared/square-invoice.js; the suite checks the two
  // give the same fingerprint.
  function toE164AU(raw) {
    let digits = String(raw == null ? '' : raw).trim().replace(/[\s()\-.]/g, '');
    if (!digits) return '';
    const plus = digits.startsWith('+');
    digits = digits.replace(/\D/g, '');
    if (!plus && digits.startsWith('0011')) digits = digits.slice(4);
    let national;
    if (digits.startsWith('61') && (plus || digits.length === 11)) national = digits.slice(2);
    else if (digits.startsWith('0')) national = digits.slice(1);
    else if (plus) return '';
    else national = digits;
    if (national.startsWith('0')) national = national.slice(1);
    return /^[23478]\d{8}$/.test(national) ? `+61${national}` : '';
  }
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 500);
  function contactFor(inv, job) {
    const name = clean(inv && inv.clientName, 300);
    const rawEmail = clean(inv && inv.clientEmail, 254).toLowerCase();
    const email = EMAIL.test(rawEmail) ? rawEmail : '';
    const phone = toE164AU(job && job.clientPhone);
    return { name, email, phone, key: email ? `e:${email}` : (phone ? `p:${phone}` : '') };
  }
  async function sha256Hex(text) {
    const c = typeof crypto !== 'undefined' ? crypto : null;
    if (!c || !c.subtle || typeof TextEncoder === 'undefined') return '';
    const buf = await c.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // What the Square copy depends on ('' when this device cannot work it out).
  async function fingerprint(inv, job) {
    if (!inv) return '';
    const c = contactFor(inv, job);
    const lines = (Array.isArray(inv.lineItems) ? inv.lineItems : []).filter((x) => x && typeof x === 'object')
      .map((l) => [clean(l.description, 500), Number(l.quantity) || 0, Number(l.unitAmountCents) || 0, !!l.taxExempt]);
    try {
      return await sha256Hex(JSON.stringify({
        v: 1, n: clean(inv.number, 180), d: clean(inv.dueDate, 10), g: inv.gstRegistered !== false, l: lines, c: [c.name, c.email, c.phone],
      }));
    } catch (e) { return ''; }
  }

  // ---------- the server ----------
  let invoker = null; // the suite hands in a stand-in; never a real network call there
  function setInvoker(fn) { invoker = typeof fn === 'function' ? fn : null; }
  function defaultInvoker() {
    const c = window.supabaseClient;
    if (!c || !c.functions || typeof c.functions.invoke !== 'function') return null;
    return (body) => c.functions.invoke(FUNCTION_NAME, { body });
  }

  // -> { ok, ...answer } or { ok: false, error, code, retry, setup }
  async function call(body) {
    const inv = invoker || defaultInvoker();
    if (!inv) return { ok: false, error: WORDS.needsCloud, code: 'no-cloud' };
    let res;
    try { res = await inv(body); } catch (e) { return { ok: false, error: WORDS.unreachable, retry: true }; }
    const data = res && res.data;
    const error = res && res.error;
    if (error) {
      // functions.invoke hides the server's answer behind a status code; read it.
      let detail = null;
      try {
        const ctx = error.context;
        if (ctx && typeof ctx.json === 'function') detail = await (typeof ctx.clone === 'function' ? ctx.clone() : ctx).json();
      } catch (e) { detail = null; }
      if (detail && detail.error) return { ok: false, ...detail };
      return { ok: false, error: WORDS.unreachable, retry: true };
    }
    if (data && data.error) return { ok: false, ...data };
    return { ok: true, ...(data || {}) };
  }
  const isSetup = (res) => !!res && (res.setup === true || SETUP_CODES.has(res.code));

  function announce(id) {
    try { document.dispatchEvent(new CustomEvent('scope-square-changed', { detail: { id } })); } catch (e) { /* nothing listening */ }
  }

  // Writes what the server said onto the stored invoice, without counting as
  // an edit (no new stamp, no push, no "saved" event).
  async function applyFields(id, fields) {
    if (!id || !fields || !window.DB) return null;
    const latest = await getInv(id);
    if (!latest) return null;
    const next = { ...latest };
    for (const k of FIELDS) if (Object.prototype.hasOwnProperty.call(fields, k)) next[k] = fields[k];
    if (upper(fields.squareStatus) === 'PAID' && fields.paidAt && !next.paidAt) {
      next.paidAt = fields.paidAt;
      next.paidMethod = fields.paidMethod || PAID_METHOD;
    }
    await window.DB.putInvoiceRaw(next);
    // v237 review (R2-3): paid, as Square told this device: news for
    // "What's new" (whats-new.js decides; it sends nothing).
    if (next.paidAt && !latest.paidAt) {
      try { if (window.WhatsNew && typeof window.WhatsNew.pulled === 'function') window.WhatsNew.pulled('invoices', latest, next, null); } catch (e) { /* not news, then */ }
    }
    announce(id);
    return next;
  }

  // ---------- waiting for signal, or for Square ----------
  function readQueue() {
    try { const q = JSON.parse(localStorage.getItem(QUEUE_KEY) || '{}'); return q && typeof q === 'object' ? q : {}; } catch (e) { return {}; }
  }
  function writeQueue(q) { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (e) { /* tried again next time it is saved */ } }
  // why: 'signal' (no signal, or not synced up yet) or 'retry' (Square or
  // Scope's server did not answer; tried again shortly).
  function enqueue(id, op, issuing, why) {
    const q = readQueue();
    q[id] = { op, issuing: !!issuing, why: why || 'signal', at: Date.now() };
    writeQueue(q);
    announce(id);
    if (why === 'retry') retrySoon();
  }
  function dequeue(id) { const q = readQueue(); if (q[id]) { delete q[id]; writeQueue(q); announce(id); } }
  const queued = (id) => readQueue()[id] || null;
  let retryTimer = null;
  function retrySoon() {
    if (window.IS_TEST || retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; processQueue().catch(() => {}); }, RETRY_MS);
  }

  // ---------- one at a time per invoice ----------
  const running = new Map();
  function serial(id, fn) {
    const prev = running.get(id) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    running.set(id, next);
    announce(id);
    const done = () => { if (running.get(id) === next) running.delete(id); announce(id); };
    next.then(done, done);
    return next;
  }

  const isIssued = (inv) => (window.Invoicing && window.Invoicing.isIssued
    ? window.Invoicing.isIssued(inv)
    : !!inv && !!inv.number && (inv.status === 'sent' || !!inv.emailedAt || !!inv.xeroInvoiceId));
  // A copy in Square that can still be paid.
  const live = (inv) => !!inv && !!inv.squareInvoiceId && !ENDED.has(upper(inv.squareStatus)) && upper(inv.squareStatus) !== 'PAID';
  // What a Square copy depends on, as far as this phone can tell (the server
  // has the last word: an unchanged invoice is not copied again).
  const relevant = (inv) => JSON.stringify([
    inv.number || '',
    (inv.lineItems || []).map((l) => [l.description || '', Number(l.quantity) || 0, Number(l.unitAmountCents) || 0, !!l.taxExempt]),
    inv.gstRegistered !== false, inv.clientName || '', String(inv.clientEmail || '').trim().toLowerCase(), inv.dueDate || '',
  ]);

  // ---------- copy one invoice ----------
  // opts.issuing: the invoice is being sent right now (the email, or "Add to
  // Square"), so a draft may go. A draft whose copy is already in Square is
  // kept in step with it. Resolves { ok, queued, why, error, ... }.
  function copyNow(id, opts) {
    const o = opts || {};
    return serial(id, async () => {
      if (!on()) return { ok: false, off: true };
      let inv = await getInv(id);
      if (!inv) { dequeue(id); return { ok: false, error: 'That invoice is no longer here.' }; }
      if (inv.paidAt) { dequeue(id); return { ok: false, error: WORDS.paid, code: 'paid' }; }
      if (!o.issuing && !isIssued(inv) && !live(inv)) return { ok: false, error: WORDS.draft, code: 'draft' };
      if (!inv.number && window.Invoicing && window.Invoicing.numberInvoice) inv = await window.Invoicing.numberInvoice(inv);
      if (!inv || !inv.number || !online()) { enqueue(id, 'push', o.issuing, 'signal'); return { ok: false, queued: true, why: 'signal', error: WORDS.noSignal }; }
      const S = window.Sync;
      if (!S || typeof S.pushInvoice !== 'function') return { ok: false, error: WORDS.needsCloud, code: 'no-cloud' };
      // The server copies what it holds, so it must hold this version first.
      const pushed = await S.pushInvoice(inv);
      const r = pushed && pushed.result;
      if (r === 'refused' || r === 'skipped') { dequeue(id); return { ok: false, error: WORDS.refused, code: 'refused' }; }
      if (r !== 'stored' && r !== 'renumbered') { enqueue(id, 'push', o.issuing, 'signal'); return { ok: false, queued: true, why: 'signal', error: WORDS.noSignal }; }
      const res = await call({ action: 'push', invoiceId: id, issuing: o.issuing === true });
      if (res.square) await applyFields(id, res.square);
      const latest = await getInv(id);
      const emailed = !!(latest && latest.emailedAt);
      if (res.ok) { dequeue(id); return { ...res, emailed }; }
      if (res.retry) { enqueue(id, 'push', o.issuing, 'retry'); return { ...res, queued: true, why: 'retry' }; }
      dequeue(id);
      // Why it did not go stays on the invoice; a set-up problem is the
      // owner's, said in Settings, not written on every invoice.
      if (!res.square && res.error && !isSetup(res) && res.code !== 'switched-off' && res.code !== 'draft') await applyFields(id, { squareError: res.error });
      return res;
    });
  }

  // ---------- cancel the copy (paid by cash or transfer here) ----------
  function cancelNow(id) {
    return serial(id, async () => {
      const inv = await getInv(id);
      if (!inv || !inv.squareInvoiceId) { dequeue(id); return { ok: true, nothing: true }; }
      if (!online()) { enqueue(id, 'cancel', false, 'signal'); return { ok: false, queued: true, why: 'signal', error: WORDS.noSignalCancel }; }
      const res = await call({ action: 'cancel', invoiceId: id });
      if (res.square) await applyFields(id, res.square);
      if (res.ok) { dequeue(id); return res; }
      if (res.retry || res.code === 'no-cloud') {
        const why = res.retry ? 'retry' : 'signal';
        enqueue(id, 'cancel', false, why);
        return { ...res, queued: true, why };
      }
      dequeue(id);
      return res;
    });
  }

  // A current pay-online link (Square's can expire). Falls back to the one
  // held when there is no signal. Only ever a Square https address, and
  // never for an invoice already paid.
  async function refreshLink(id) {
    const inv = await getInv(id);
    if (!inv || !inv.squareInvoiceId) return { ok: false, error: 'This invoice is not in Square.' };
    if (inv.paidAt) return { ok: false, error: 'This invoice is paid, so there is nothing to pay online.' };
    let url = '';
    if (online()) {
      const res = await call({ action: 'refresh-link', invoiceId: id });
      if (res.square) await applyFields(id, res.square);
      if (res.ok) url = safePayUrl(res.url || '');
      else if (!res.retry && res.code !== 'no-cloud') return { ...res, error: errorWords(res) };
    }
    if (!url) {
      const latest = await getInv(id);
      if (latest && !latest.paidAt && PAYABLE.has(upper(latest.squareStatus))) url = latest.squarePublicUrl || '';
    }
    url = safePayUrl(url);
    return url ? { ok: true, url } : { ok: false, error: 'There is no pay-online link for this invoice right now.' };
  }

  function safePayUrl(url) {
    let u;
    try { u = new URL(String(url || '')); } catch (e) { return ''; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    const host = u.hostname.toLowerCase();
    return ['squareup.com', 'squareupsandbox.com'].some((d) => host === d || host.endsWith(`.${d}`)) ? u.href : '';
  }

  // ---------- what happened, said once ----------
  const squareFirst = (m) => (/^square\b/i.test(m) ? m : `Square: ${m}`);
  const sentence = (m) => (/[.!?]$/.test(m) ? m : `${m}.`);
  // A failure in words for whoever is signed in: a set-up problem is the
  // owner's to fix in Settings; anyone else is told who to tell.
  function errorWords(res) {
    const msg = String((res && res.error) || 'It did not go to Square.');
    if (isSetup(res)) return owner() ? `${sentence(squareFirst(msg))} See Settings > Square.` : WORDS.setupStaff;
    return squareFirst(msg);
  }
  function copiedWords(res) {
    const sq = res.square || {};
    const no = sq.squareNumber || '';
    const fresh = /-\d+$/.test(no) && !!res.emailed;
    if (fresh) return `Added to Square as ${no}. The pay-online link in the email you sent no longer works. Send the new one (Copy pay-online link) or email the invoice again.`;
    return `Added to Square${no ? ` as ${no}` : ''}.`;
  }
  // opts.auto: nobody tapped anything (a save, the queue, the check after a
  // sync). A set-up problem is then said to the owner once, and to nobody
  // else: Settings says it.
  let setupSaid = false;
  function report(res, what, opts) {
    const o = opts || {};
    if (!res || res.off || res.nothing) return;
    if (res.ok) {
      if (res.copied) toast(copiedWords(res));
      else if (res.cancelled) toast(what === 'cancel-off' ? WORDS.cancelledOff : 'The Square copy is cancelled, so it cannot be paid twice.');
      else if (res.paid) toast('Square says this invoice is paid.');
      return;
    }
    if (res.code === 'draft') return;
    if (res.queued) {
      toast(what === 'cancel' || what === 'cancel-off' ? WORDS.noSignalCancel : (res.why === 'retry' ? WORDS.notAnswering : WORDS.noSignal));
      return;
    }
    if (o.auto && isSetup(res)) {
      if (!owner() || setupSaid) return;
      setupSaid = true;
    }
    toast(errorWords(res));
  }
  // The cancel after "Mark as paid": Square may have the money already.
  function reportCancel(res, method, opts) {
    if (res && !res.ok && res.code === 'paid-in-square' && upper(res.squareStatus) === 'PAID') {
      toast(method === 'Card' ? WORDS.alreadyCard
        : 'Square says the client already paid this by card. If you took cash or a transfer as well, give one back.');
      return;
    }
    report(res, 'cancel', opts);
  }

  // ---------- automatically, as invoices are saved ----------
  // db.js says every save, with what it was before (v209 hook) and whether it
  // was the screen's own autosave. An invoice the "Add to Square" button is
  // sending itself is left to the button.
  const quiet = new Set();
  const typedSince = new Set(); // autosaved changes to a copy, not sent yet
  document.addEventListener('scope-invoice-saved', (e) => {
    const d = (e && e.detail) || {};
    const after = d.invoice;
    const before = d.before;
    if (!after || !after.id || quiet.has(after.id)) return;
    // Paid here by cash or a transfer: the Square copy must not be paid too.
    if (after.paidAt && !(before && before.paidAt) && after.paidMethod !== PAID_METHOD && live(after)) {
      const method = after.paidMethod;
      typedSince.delete(after.id);
      cancelNow(after.id).then((r) => reportCancel(r, method)).catch(() => {});
      return;
    }
    if (after.paidAt) return;
    const hasCopy = !!(after.squareInvoiceId || after.squareError);
    const changed = !!before && relevant(before) !== relevant(after);
    // Typing (v209 review): an autosave every 20 seconds made a fresh "-2",
    // "-3" copy each time. It is sent when the invoice is saved or left.
    if (d.autosave) { if (hasCopy && changed) typedSince.add(after.id); return; }
    const changedAny = !before || changed || typedSince.has(after.id);
    typedSince.delete(after.id);
    if (!on()) {
      // Switched off: nothing new goes, but a copy that no longer matches
      // the invoice is not left for the client to pay.
      if (before && live(after) && changedAny) cancelNow(after.id).then((r) => report(r, 'cancel-off', { auto: true })).catch(() => {});
      return;
    }
    const issuedNow = isIssued(after) || live(after);
    if (!issuedNow) return;
    const becameIssued = !before || !(isIssued(before) || live(before));
    const unpaidAgain = !!(before && before.paidAt) && !!after.squareInvoiceId;
    if (becameIssued || unpaidAgain || (hasCopy && changedAny)) copyNow(after.id).then((r) => report(r, 'push', { auto: true })).catch(() => {});
  });

  // ---------- the queue ----------
  let draining = false;
  async function processQueue() {
    if (draining || !online()) return;
    draining = true;
    try {
      for (const [id, entry] of Object.entries(readQueue())) {
        if (!online()) break;
        const r = entry && entry.op === 'cancel' ? await cancelNow(id) : await copyNow(id, { issuing: !!(entry && entry.issuing) });
        if (r && r.queued) continue;
        report(r, entry && entry.op, { auto: true });
      }
    } finally {
      draining = false;
    }
  }

  // ---------- every copy this device can see, after a sync ----------
  // v209 review: the copy was only kept right by the device that made the
  // change. A phone that marked an invoice paid by cash, or changed it,
  // before it had heard the copy existed, left the old copy payable in
  // Square. After each sync every device looks at the copies it holds:
  //   paid here (not through Square) -> the copy is cancelled;
  //   changed since the copy was made -> a fresh copy (switched off: the
  //   old one is cancelled).
  // The invoice open on this screen, and one saved in the last few minutes
  // (someone may still be typing on it somewhere), are left until later.
  // Each invoice is asked about once per change per session.
  const asked = new Map();
  let reconciling = false;
  function openInvoiceId() {
    const v = document.getElementById('view-invoice');
    if (!v || v.classList.contains('hidden')) return '';
    try { return window.InvoiceUI && typeof window.InvoiceUI.openId === 'function' ? window.InvoiceUI.openId() || '' : ''; } catch (e) { return ''; }
  }
  async function reconcile(opts) {
    const o = opts || {};
    const out = { checked: 0, copied: 0, cancelled: 0 };
    if (reconciling || !window.DB || typeof window.DB.getAllInvoices !== 'function' || !online()) return out;
    reconciling = true;
    try {
      const now = Number(o.now) || Date.now();
      const quietMs = o.quietMs == null ? QUIET_MS : Number(o.quietMs);
      const openId = o.openId !== undefined ? o.openId : openInvoiceId();
      const all = await window.DB.getAllInvoices().catch(() => []);
      for (const inv of all) {
        if (!inv || !inv.id || !live(inv) || queued(inv.id) || running.has(inv.id)) continue;
        out.checked++;
        if (inv.paidAt) {
          if (inv.paidMethod === PAID_METHOD) continue;
          const key = `paid|${inv.paidAt}`;
          if (asked.get(inv.id) === key) continue;
          asked.set(inv.id, key);
          const r = await cancelNow(inv.id);
          reportCancel(r, inv.paidMethod, { auto: true });
          if (r && r.ok && r.cancelled) out.cancelled++;
          continue;
        }
        if (inv.id === openId) continue;
        if (now - (Number(inv.updatedAt) || 0) < quietMs) continue;
        if (!inv.squareFingerprint) continue; // the server checks it on its next change
        const job = inv.jobId && window.DB.getJob ? await window.DB.getJob(inv.jobId).catch(() => null) : null;
        const fp = await fingerprint(inv, job);
        if (!fp || fp === inv.squareFingerprint || asked.get(inv.id) === fp) continue;
        asked.set(inv.id, fp);
        if (on()) {
          const r = await copyNow(inv.id);
          report(r, 'push', { auto: true });
          if (r && r.ok && r.copied) out.copied++;
        } else {
          const r = await cancelNow(inv.id);
          report(r, 'cancel-off', { auto: true });
          if (r && r.ok && r.cancelled) out.cancelled++;
        }
      }
    } finally {
      reconciling = false;
    }
    return out;
  }

  window.addEventListener('online', () => { processQueue().catch(() => {}); });
  if (!window.IS_TEST) {
    setTimeout(() => {
      processQueue().then(() => reconcile()).catch(() => {});
      if (window.Sync && typeof window.Sync.onStatusChange === 'function') {
        let last = '';
        window.Sync.onStatusChange((s) => {
          const state = s && s.state;
          if ((state === 'synced' || state === 'partial') && last === 'syncing') processQueue().then(() => reconcile()).catch(() => {});
          last = state || '';
        });
      }
    }, 8000);
  }

  // ---------- the invoice email ----------
  // The email carries a "Pay online" button when the invoice is in Square.
  // The server finds the link itself from the invoice (never a link sent
  // from here); this only says which invoice, once its copy is in Square.
  if (window.Invoicing && typeof window.Invoicing.addEmailExtra === 'function') {
    window.Invoicing.addEmailExtra(async (inv) => {
      if (!on() || !inv || !inv.id) return {};
      const r = await copyNow(inv.id, { issuing: true });
      const latest = await getInv(inv.id);
      return r && r.ok && live(latest) && !latest.paidAt ? { invoiceId: inv.id } : {};
    });
  }

  // ---------- what the invoice screen says ----------
  // Pure: { text, link (offer "Copy pay-online link"), copy ('' or the
  // button's words), tone ('' or 'warn') }.
  function describe(inv, state) {
    const s = state || {};
    const st = upper(inv && inv.squareStatus);
    const as = inv && inv.squareNumber && inv.number && inv.squareNumber !== inv.number ? ` as ${inv.squareNumber}` : '';
    const paid = !!(inv && inv.paidAt);
    const canCopy = !!s.on && !paid;
    const err = inv && inv.squareError ? String(inv.squareError) : '';
    const plus = err ? `. ${err}` : '';
    const none = { text: '', link: false, copy: '', tone: '' };
    if (s.busy) return { text: 'Sending to Square…', link: false, copy: '', tone: '' };
    if (s.queued && s.queued.op === 'cancel') return { text: 'Square: the copy is cancelled when you have signal.', link: false, copy: '', tone: '' };
    if (s.queued) return { text: s.queued.why === 'retry' ? 'Square: trying again shortly.' : 'Square: waiting for signal.', link: false, copy: '', tone: '' };
    if (inv && inv.squareInvoiceId) {
      if (st === 'PAID') {
        // "Paid by card through Square" above says it all, unless something
        // does not match (a different amount, or paid here as well).
        if (paid && inv.paidMethod === PAID_METHOD && !err) return none;
        return { text: `In Square${as}: paid${plus}`, link: false, copy: '', tone: err ? 'warn' : '' };
      }
      if (st === 'PARTIALLY_PAID') return { text: `In Square${as}: part paid${plus}`, link: !paid, copy: '', tone: err ? 'warn' : '' };
      if (st === 'PAYMENT_PENDING') return { text: `In Square${as}: a payment is on the way`, link: false, copy: '', tone: '' };
      if (st === 'UNPAID' || st === 'SCHEDULED') {
        return { text: `In Square${as}: waiting for payment${plus}`, link: !paid, copy: canCopy && err ? 'Try again' : '', tone: err ? 'warn' : '' };
      }
      if (st === 'CANCELED') {
        if (paid) return { text: `In Square${as}: cancelled, as it was paid here`, link: false, copy: '', tone: '' };
        // v210 (v209 check R2): a copy cancelled because a later step failed
        // says why in the warning colour, not in grey.
        return { text: `In Square${as}: cancelled${plus}`, link: false, copy: canCopy ? 'Add to Square again' : '', tone: err ? 'warn' : '' };
      }
      if (st === 'REFUNDED') return { text: `In Square${as}: money given back`, link: false, copy: '', tone: '' };
      if (st === 'PARTIALLY_REFUNDED') return { text: `In Square${as}: some money given back`, link: false, copy: '', tone: '' };
      if (err) return { text: `Not in Square yet: ${err}`, link: false, copy: canCopy ? 'Try again' : '', tone: 'warn' };
      return { text: `In Square${as}: not sent out yet`, link: false, copy: canCopy ? 'Try again' : '', tone: '' };
    }
    if (err) return { text: `Not in Square: ${err}`, link: false, copy: canCopy ? 'Try again' : '', tone: 'warn' };
    if (!s.on) return none;
    if (paid) return { text: 'Not in Square (already paid).', link: false, copy: '', tone: '' };
    if (!isIssued(inv)) return { text: 'Goes to Square once it is sent.', link: false, copy: 'Add to Square', tone: '' };
    return { text: 'Not in Square yet.', link: false, copy: 'Add to Square', tone: '' };
  }

  // Draws the Square line under "Paid" on the invoice screen. opts (from
  // invoice-ui.js): save(patch) saves the open invoice with patch applied
  // and resolves it; problems() lists what stops it being sent.
  function renderInvoice(inv, opts) {
    const o = opts || {};
    let row = document.getElementById('invoice-square-row');
    const anchor = document.getElementById('invoice-locked-note') || document.getElementById('invoice-paid-row');
    if (!row) {
      if (!anchor || !anchor.parentNode) return null;
      row = document.createElement('div');
      row.id = 'invoice-square-row';
      row.className = 'invoice-paid-row invoice-square-row';
      const text = document.createElement('span');
      text.id = 'invoice-square-text';
      text.className = 'invoice-paid-text';
      const link = document.createElement('button');
      link.type = 'button';
      link.id = 'invoice-square-link-btn';
      link.className = 'link-btn';
      link.textContent = 'Copy pay-online link';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.id = 'invoice-square-copy-btn';
      copy.className = 'btn btn-outline';
      row.append(text, link, copy);
      anchor.parentNode.insertBefore(row, anchor.nextSibling);
      link.addEventListener('click', () => onLink(row));
      copy.addEventListener('click', () => onCopy(row));
    }
    row._invoice = inv;
    row._opts = o;
    const d = describe(inv || {}, { on: on(), busy: !!(inv && running.has(inv.id)), queued: inv ? queued(inv.id) : null });
    row.classList.toggle('hidden', !d.text);
    row.classList.toggle('invoice-square-warn', d.tone === 'warn');
    row.querySelector('#invoice-square-text').textContent = d.text;
    row.querySelector('#invoice-square-link-btn').classList.toggle('hidden', !d.link || !(inv && inv.squarePublicUrl) && !online());
    const copyBtn = row.querySelector('#invoice-square-copy-btn');
    copyBtn.textContent = d.copy || 'Add to Square';
    copyBtn.classList.toggle('hidden', !d.copy);
    copyBtn.disabled = false;
    return row;
  }

  async function onCopy(row) {
    const inv = row._invoice;
    const o = row._opts || {};
    if (!inv || !inv.id) return;
    const btn = row.querySelector('#invoice-square-copy-btn');
    const problems = typeof o.problems === 'function' ? o.problems() : [];
    if (problems.length) { toast(problems[0]); return; }
    const totals = window.Invoicing ? window.Invoicing.computeTotals(inv) : { totalCents: 0 };
    if (totals.totalCents <= 0) { toast('Add a priced line first.'); return; }
    // Square needs a way to reach the client; said before the question, not
    // after it (v209 review).
    const job = inv.jobId && window.DB && window.DB.getJob ? await window.DB.getJob(inv.jobId).catch(() => null) : null;
    if (!contactFor(inv, job).key) { toast(WORDS.needsContact); return; }
    const issuing = !isIssued(inv);
    const label = window.Invoicing ? window.Invoicing.numberLabel(inv) : (inv.number || 'This invoice');
    const money = window.Invoicing.formatMoney(totals.totalCents);
    const sent = issuing ? ' It counts as sent from now on.' : '';
    const tail = ' Square sends the client nothing: you charge it in the Square app or send them the link.';
    const text = !inv.number && !online()
      ? `This ${money} invoice gets its number when you have signal, then goes to Square.${sent}${tail}`
      : `${label} for ${money}.${sent}${tail}`;
    const ask = window.Common && window.Common.askConfirm;
    if (ask && !await ask(text, { title: 'Add this invoice to Square?', okLabel: 'Add to Square' })) return;
    btn.disabled = true;
    try {
      // Saved first, with anything typed, and as sent when it was a draft.
      quiet.add(inv.id);
      try {
        if (typeof o.save === 'function') await o.save(issuing ? { status: 'sent' } : {});
      } finally {
        quiet.delete(inv.id);
        typedSince.delete(inv.id);
      }
      const r = await copyNow(inv.id, { issuing: true });
      if (r.ok && r.nothing) toast('It is already in Square.');
      else report(r, 'push');
    } finally {
      btn.disabled = false;
    }
  }

  // An iPhone only lets a page copy during the tap itself (v209 review: the
  // link was fetched first, so the copy was refused and nothing said why).
  // A link held from the last day is copied straight from the tap and fetched
  // again behind it; otherwise it is fetched, then shown with its own Copy.
  const heldAt = (inv) => {
    const v = inv && inv.squareSyncedAt;
    const t = typeof v === 'number' ? v : Date.parse(String(v || ''));
    return Number.isFinite(t) ? t : 0;
  };
  async function onLink(row) {
    const inv = row._invoice;
    if (!inv || !inv.id) return;
    const btn = row.querySelector('#invoice-square-link-btn');
    const held = safePayUrl(inv.squarePublicUrl || '');
    const fresh = !!held && !inv.paidAt && PAYABLE.has(upper(inv.squareStatus)) && Date.now() - heldAt(inv) < LINK_FRESH_MS;
    if (fresh) {
      let p = null;
      try { p = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(held) : null; } catch (e) { p = null; }
      refreshLink(inv.id).catch(() => {});
      if (p) {
        try { await p; toast('Pay-online link copied. Paste it into a text or email to the client.'); return; } catch (e) { /* shown instead */ }
      }
      await showLink(held);
      return;
    }
    btn.disabled = true;
    let r;
    try { r = await refreshLink(inv.id); } finally { btn.disabled = false; }
    if (!r.ok) { toast(r.error || 'There is no pay-online link right now.'); return; }
    let copied = false;
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(r.url); copied = true; } } catch (e) { copied = false; }
    if (copied) toast('Pay-online link copied. Paste it into a text or email to the client.');
    else await showLink(r.url);
  }
  async function showLink(url) {
    const msg = 'Copy this link and send it to the client, or tap Send.';
    if (window.Dialog && typeof window.Dialog.copyText === 'function') {
      await window.Dialog.copyText(msg, url, { title: 'Pay-online link', shareTitle: 'Pay online', shareText: 'Your invoice, to pay online:' });
    } else if (window.Common && window.Common.askPrompt) {
      await window.Common.askPrompt('Copy this link and send it to the client:', url, { title: 'Pay-online link' });
    } else toast(url);
  }

  // ---------- Settings > Square (the owner only; app.js decides) ----------
  // { node, value() }: value() is the switch, saved with the rest of Settings.
  // The switch stays off until Square answers that it is set up for this
  // business (v209 review: it could be turned on before any key was set, and
  // every invoice then failed quietly).
  function settingsSection(current) {
    const cur = current || {};
    const node = document.createElement('div');
    node.id = 'business-square';
    const head = document.createElement('h3');
    head.className = 'business-subhead';
    head.textContent = 'Square';
    const about = document.createElement('p');
    about.className = 'business-hint';
    about.textContent = 'Adds each invoice you send to Square, filled in, so it can be charged in the Square app or paid online '
      + 'from the button in Scope\'s invoice email. When Square takes the money, the invoice shows as paid here. '
      + 'Square sends the client nothing. Mark it paid here (cash or transfer) and its Square copy is cancelled, so it can\'t be paid twice.';
    const toggleWrap = document.createElement('label');
    toggleWrap.className = 'business-toggle';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.id = 'business-squareOn';
    toggle.checked = !!cur.squareOn;
    // Already on stays changeable (it can always be turned off); off waits
    // for Square to say it is ready.
    toggle.disabled = !cur.squareSupported || !cur.squareOn;
    toggleWrap.append(toggle, document.createTextNode(' Copy invoices to Square'));
    const state = document.createElement('p');
    state.className = 'business-hint';
    state.id = 'business-square-state';
    state.textContent = cur.squareSupported ? 'Checking Square…' : 'Needs a Scope server update first. Ask whoever looks after Scope\'s server.';

    const field = (labelText, id, value) => {
      const wrap = document.createElement('label');
      wrap.className = 'business-field';
      wrap.appendChild(Object.assign(document.createElement('span'), { className: 'business-label', textContent: labelText }));
      const input = document.createElement('input');
      input.type = 'text';
      input.readOnly = true;
      input.id = id;
      input.value = value;
      wrap.appendChild(input);
      return { wrap, input };
    };
    const copyButton = (id, label, input, done) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-outline full';
      b.id = id;
      b.textContent = label;
      b.addEventListener('click', () => {
        let p = null;
        try { p = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(input.value) : null; } catch (e) { p = null; }
        const by = () => { input.focus(); input.select(); toast('Select it and copy it.'); };
        if (p && typeof p.then === 'function') p.then(() => toast(done), by);
        else by();
      });
      return b;
    };

    const orgId = (() => { try { return (window.Org && window.Org.get && window.Org.get().id) || ''; } catch (e) { return ''; } })();
    const org = field('This business\'s id (for SQUARE_ORG_ID)', 'business-square-org', orgId);
    const copyOrg = copyButton('business-square-org-copy', 'Copy the business id', org.input, 'Business id copied.');
    const hook = field('Webhook address to paste into Square', 'business-square-webhook',
      `${String(window.SUPABASE_URL || 'https://aleadvxqoqmfxtqpiikd.supabase.co').replace(/\/+$/, '')}/functions/v1/square-webhook`);
    const copyHook = copyButton('business-square-webhook-copy', 'Copy the webhook address', hook.input, 'Webhook address copied.');

    const steps = document.createElement('ol');
    steps.className = 'business-hint square-steps';
    steps.id = 'business-square-steps';
    for (const s of [
      'Secrets go in Supabase: open the project, then Edge Functions > Secrets. Add SQUARE_ORG_ID with the business id above, so only this business uses the Square account.',
      'In Square\'s developer dashboard, make an app for your Square account and copy its production access token. Add it as the secret SQUARE_ACCESS_TOKEN.',
      'In that app, add a webhook subscription using the address above, for invoice.payment_made, invoice.updated and invoice.canceled. Add its signature key as the secret SQUARE_WEBHOOK_SIGNATURE_KEY.',
      'Come back here: once it says connected, turn on "Copy invoices to Square" and tap or click Save. Then send a $1 invoice to yourself and pay it to check it all works.',
    ]) steps.appendChild(Object.assign(document.createElement('li'), { textContent: s }));

    node.append(head, about, toggleWrap, state, org.wrap, copyOrg, hook.wrap, copyHook, steps);

    if (cur.squareSupported) {
      call({ action: 'status' }).then((r) => {
        // Another business in the same Scope: Square is not theirs at all.
        if (r && r.ok && r.thisBusiness === false) { node.classList.add('hidden'); node.hidden = true; return; }
        if (r && r.webhookUrl && safeHttps(r.webhookUrl)) hook.input.value = r.webhookUrl;
        const ready = squareReady(r);
        if (ready) toggle.disabled = false;
        state.textContent = statusWords(r) + (toggle.checked && !ready ? ' On, but nothing goes to Square until the steps below are done.' : '');
      }).catch(() => { state.textContent = 'Could not check Square just now.'; });
    }
    return { node, value: () => toggle.checked };
  }

  const safeHttps = (u) => { try { return new URL(u).protocol === 'https:'; } catch (e) { return false; } };
  // Square answered for this business with a token and a location.
  const squareReady = (r) => !!(r && r.ok && r.tokenSet && r.locationFound && r.thisBusiness !== false && r.orgSet !== false);

  // The status line in Settings, from the server's booleans. Pure.
  function statusWords(r) {
    if (!r || (!r.ok && r.code === 'no-cloud')) return 'Not set up yet.';
    if (!r.ok) return r.error ? `Could not check Square: ${r.error}` : 'Could not check Square just now.';
    if (r.thisBusiness === false) return 'Square is set up for another business.';
    if (r.orgSet === false) return 'Not set up yet: SQUARE_ORG_ID is not set (step 1).';
    if (!r.tokenSet) return 'Not set up yet.';
    const where = r.sandbox ? ' (Square\'s test site)' : '';
    if (!r.locationFound) return `Not working yet${where}: ${r.problem || 'Square did not answer.'}`;
    if (!r.webhookKeySet) return `Connected to Square${where}, but payments will not come back to Scope until SQUARE_WEBHOOK_SIGNATURE_KEY is set.`;
    return `Connected to Square${where}. Payments come back to Scope.`;
  }

  window.SquareCopy = {
    on, live, copyNow, cancelNow, refreshLink, reconcile, fingerprint, contactFor, toE164AU, renderInvoice, settingsSection,
    describe, statusWords, errorWords, processQueue, queued, setInvoker, safePayUrl, FIELDS, QUEUE_KEY, PAID_METHOD, WORDS,
  };
})();
