// ---------------------------------------------------------------------------
// quotes.js - stand-alone quotes (v230), the record and its rules.
//
// WHY       Tal, 15 Dec 2026, step 2 of the launch plan: "quotes". His to-do
//           list, item 1.8: "Stand-alone quotes for general pest and other
//           work, quote accepted -> job booked". Until now a quote lived only
//           inside the termite Action Plan (plan-options.js); that is not
//           touched by any of this.
//
// WHAT A QUOTE IS
//           A client and a location, lines (services at their price,
//           products, free lines; GST per line worked out by invoicing.js,
//           exactly as an invoice), a "valid until" day (30 days to start),
//           notes and terms. Numbered Q-0001 from its OWN series: the
//           business's quote counter (migration 075), else this device's own
//           count. Never a tax invoice, never in the invoice store, never in
//           Xero or Square, never money owed.
//
// STATUS    draft -> sent -> accepted -> booked, or declined; "expired" is
//           worked out (a sent quote whose valid-until day has passed with no
//           answer). Sending keeps a copy of exactly what was sent
//           (sentCopies, one per revision). A change after sending stays on
//           the quote, and the client goes on seeing the last copy until it
//           is sent again as the next revision. Accepted or booked: locked
//           (copy it to change it).
//
// ANSWERS   The client answers on their own page (portal.html?q=, the
//           client-portal function): clientResponse, written only by the
//           server. The office can record an answer taken by phone:
//           officeResponse. The newest one for the revision last sent counts.
//
// NOTHING IS SENT FROM HERE. quotes-ui.js sends, when a person presses
// Send on the send sheet. Products on a quote never move stock: stock.js
// works stock out from reports alone.
//
// EXPOSES   window.Quotes (see the bottom of the file).
// DEPENDS   Invoicing (money, dates, who), DB (quotes store), Pipeline
//           (quiet-quote rules), TeamPermissions (makeQuotes), Sync (who).
// TESTS     tests/run-tests.js "(v230 quotes ...)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const DAY = 86400000;
  const VALID_DAYS = 30;
  // How long the client's link opens the quote. Long enough for a client who
  // sits on it for a season; the quote itself ends on its valid-until day.
  const LINK_DAYS = 365;
  const MAX_LINES = 60;
  const MAX_NOTES = 4000;

  const I = () => window.Invoicing;
  const str = (v) => (v == null ? '' : String(v)).trim();
  const lower = (v) => str(v).toLowerCase();
  const copyOf = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const uid = () => (window.DB && window.DB.uid ? window.DB.uid() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`);

  const STATUS_WORDS = {
    draft: 'Draft',
    sent: 'Sent',
    accepted: 'Accepted',
    declined: 'Declined',
    expired: 'Expired',
    booked: 'Booked',
    removed: 'Thrown away',
  };

  // The line prices are without GST and GST is added in the total (v230
  // review R3-4: "Prices include GST where shown" read as the opposite). A
  // business not registered for GST says nothing about it.
  const DEFAULT_TERMS = 'Prices are shown without GST; GST is added in the total. Work is booked once the quote is accepted. Please get in touch if anything here is not what you asked for.';
  const DEFAULT_TERMS_NO_GST = 'Work is booked once the quote is accepted. Please get in touch if anything here is not what you asked for.';
  const termsFor = (gstRegistered) => (gstRegistered === false ? DEFAULT_TERMS_NO_GST : DEFAULT_TERMS);
  const isDefaultTerms = (t) => t === DEFAULT_TERMS || t === DEFAULT_TERMS_NO_GST;

  // ---------- Dates ----------
  const todayISO = (now) => {
    const d = new Date(Number.isFinite(now) ? now : Date.now());
    return I() ? I().toLocalISODate(d) : d.toISOString().slice(0, 10);
  };
  const addDays = (iso, n) => (I() ? I().addDaysISO(iso, n) : iso);
  const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(str(s));
  function dayWords(iso) {
    if (!isDay(iso)) return '';
    const d = new Date(`${iso}T00:00:00`);
    return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  // ---------- Money (invoicing.js, never a copy of it) ----------
  function totals(q) {
    return I().computeTotals({ lineItems: (q && q.lineItems) || [], gstRegistered: !q || q.gstRegistered !== false });
  }
  const money = (cents) => I().formatMoney(cents);

  // A line as kept: the invoice's line shape, plus where it came from.
  function cleanLine(l) {
    const src = l || {};
    const qty = Number(src.quantity);
    const unit = Number(src.unitAmountCents);
    const I_ = I();
    const out = {
      id: str(src.id) || uid(),
      description: String(src.description == null ? '' : src.description).slice(0, 300),
      quantity: Number.isFinite(qty) ? Math.min(I_.MAX_QUANTITY, Math.max(0, qty)) : 1,
      unitAmountCents: Number.isFinite(unit) ? Math.min(I_.MAX_UNIT_CENTS, Math.max(-I_.MAX_UNIT_CENTS, Math.round(unit))) : 0,
      taxExempt: !!src.taxExempt,
      kind: ['service', 'product', 'line'].includes(src.kind) ? src.kind : 'line',
    };
    if (src.serviceId) out.serviceId = str(src.serviceId).slice(0, 80);
    if (src.productKey) out.productKey = str(src.productKey).slice(0, 200);
    return out;
  }

  // A line for one of the business's services, at its price.
  function serviceLine(service) {
    if (!service) return null;
    return cleanLine({
      description: service.name || 'Service',
      quantity: 1,
      unitAmountCents: Number.isInteger(service.priceCents) ? service.priceCents : 0,
      kind: 'service',
      serviceId: service.id,
    });
  }

  // A line for a product (window.Stock.listForPicker / the product list).
  // On the quote for the client to read, priced or not; it never moves stock.
  function productLine(product, opts) {
    if (!product || !product.name) return null;
    const o = opts || {};
    return cleanLine({
      description: product.name,
      quantity: Number.isFinite(Number(o.quantity)) ? Number(o.quantity) : 1,
      unitAmountCents: Number.isFinite(Number(o.unitAmountCents)) ? Number(o.unitAmountCents) : 0,
      kind: 'product',
      productKey: product.key || lower(product.name),
    });
  }

  // ---------- The record ----------
  // v246 (audit PROD-2): a new quote adds GST when the business is
  // registered for it (Settings > Business details), as before until it says.
  const gstDefault = () => !window.Org || typeof window.Org.gstDefault !== 'function' || window.Org.gstDefault();
  function blank(fields) {
    const f = fields || {};
    const now = Date.now();
    const issue = todayISO(now);
    const gst = f.gstRegistered != null ? f.gstRegistered !== false : gstDefault();
    return {
      id: uid(),
      number: '',
      clientId: f.clientId || null,
      clientName: str(f.clientName).slice(0, 200),
      clientEmail: str(f.clientEmail).slice(0, 320),
      clientPhone: str(f.clientPhone).slice(0, 40),
      siteId: str(f.siteId).slice(0, 80),
      propertyAddress: str(f.propertyAddress).slice(0, 300),
      leadId: f.leadId || null,
      fromJobId: f.fromJobId || null,
      bookedJobId: null,
      bookedAt: null,
      // Every line: a copy keeps them all (v230 review R3-2). The editor
      // stops at MAX_LINES (quotes-ui.js), the server at 64 KB.
      lineItems: (Array.isArray(f.lineItems) ? f.lineItems : []).map(cleanLine),
      gstRegistered: gst,
      issueDate: issue,
      validUntil: addDays(issue, VALID_DAYS),
      notes: String(f.notes == null ? '' : f.notes).slice(0, MAX_NOTES),
      terms: f.terms != null ? String(f.terms).slice(0, MAX_NOTES) : termsFor(gst),
      sentCopies: [],
      linkToken: '',
      linkExpiresAt: null,
      clientResponse: null,
      officeResponse: null,
      chase: {},
      emailProviderId: null,
      emailedAt: null,
      createdByEmail: currentEmail(),
      createdAt: now,
      updatedAt: now,
      removedAt: null,
      removedByEmail: '',
    };
  }

  const sentCopies = (q) => (q && Array.isArray(q.sentCopies) ? q.sentCopies.filter((c) => c && typeof c === 'object') : []);
  const lastSent = (q) => { const l = sentCopies(q); return l.length ? l[l.length - 1] : null; };
  const isSent = (q) => sentCopies(q).length > 0;
  const revisionOf = (q) => { const c = lastSent(q); return c ? (Number(c.revision) || sentCopies(q).length) : 0; };

  // The answer that counts: the newest for the revision last sent.
  function responseOf(q) {
    if (!q) return null;
    const rev = revisionOf(q);
    const all = [q.clientResponse, q.officeResponse]
      .filter((r) => r && typeof r === 'object' && (r.kind === 'accepted' || r.kind === 'declined') && (Number(r.revision) || 0) === rev);
    all.sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
    return all.length ? all[all.length - 1] : null;
  }

  // Ended: sent, not answered, and the last copy's valid-until day has gone.
  function isExpired(q, now) {
    const c = lastSent(q);
    if (!c || responseOf(q) || (q && q.bookedJobId)) return false;
    return isDay(c.validUntil) && c.validUntil < todayISO(now);
  }

  function statusOf(q, now) {
    if (!q) return 'draft';
    if (q.removedAt) return 'removed';
    if (q.bookedJobId) return 'booked';
    const r = responseOf(q);
    if (r) return r.kind;
    if (isSent(q)) return isExpired(q, now) ? 'expired' : 'sent';
    return 'draft';
  }
  const statusWords = (q, now) => STATUS_WORDS[statusOf(q, now)] || 'Draft';

  // Changes after an answer would change what the client agreed to: an
  // accepted or booked quote is copied to be changed, never edited.
  function isLocked(q, now) {
    const s = statusOf(q, now);
    return s === 'accepted' || s === 'booked' || s === 'removed';
  }

  // What a sent copy holds, for comparing with the quote as it is now.
  function contentOf(q) {
    return JSON.stringify({
      lines: ((q && q.lineItems) || []).map((l) => [str(l.description), Number(l.quantity) || 0, Number(l.unitAmountCents) || 0, !!l.taxExempt]),
      gst: !q || q.gstRegistered !== false,
      until: str(q && q.validUntil),
      notes: str(q && q.notes),
      terms: str(q && q.terms),
      who: str(q && q.clientName),
      where: str(q && q.propertyAddress),
    });
  }
  // Changed since it was last sent: the client still sees the old copy.
  function changedSinceSent(q) {
    const c = lastSent(q);
    if (!c) return false;
    return contentOf(q) !== contentOf({ ...c, lineItems: c.lineItems || [] });
  }

  // A random 64-hex token for the client's page (client-link.js's shape).
  function newToken() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  const withLink = (q, now) => (q.linkToken && /^[a-f0-9]{64}$/.test(q.linkToken) ? q
    : { ...q, linkToken: newToken(), linkExpiresAt: (Number.isFinite(now) ? now : Date.now()) + LINK_DAYS * DAY });

  // The quote with the copy that is going to the client added: the next
  // revision, exactly as it is now. Pure.
  function withSentCopy(q, opts) {
    const o = opts || {};
    const now = Number.isFinite(o.now) ? o.now : Date.now();
    const copies = sentCopies(q);
    const t = totals(q);
    const copy = {
      revision: copies.length + 1,
      at: now,
      byEmail: lower(o.byEmail || currentEmail()),
      number: str(q.number),
      issueDate: isDay(q.issueDate) ? q.issueDate : todayISO(now),
      validUntil: isDay(q.validUntil) ? q.validUntil : '',
      clientName: str(q.clientName),
      propertyAddress: str(q.propertyAddress),
      lineItems: copyOf((q.lineItems || []).map(cleanLine)),
      gstRegistered: q.gstRegistered !== false,
      subtotalCents: t.subtotalCents,
      gstCents: t.gstCents,
      totalCents: t.totalCents,
      notes: str(q.notes),
      terms: str(q.terms),
      to: Array.isArray(o.to) ? o.to.slice(0, 5).map(String) : [],
    };
    return { ...withLink(q, now), sentCopies: copies.concat([copy]) };
  }

  // An answer the office took (a phone call): accepted, or declined with why.
  function withOfficeResponse(q, { kind, name, reason, now, byEmail }) {
    if (kind !== 'accepted' && kind !== 'declined') throw new Error('Choose accepted or declined.');
    return {
      ...q,
      officeResponse: {
        kind,
        name: str(name).slice(0, 120),
        reason: kind === 'declined' ? str(reason).slice(0, 500) : '',
        at: Number.isFinite(now) ? now : Date.now(),
        byEmail: lower(byEmail || currentEmail()),
        revision: revisionOf(q),
        source: 'office',
      },
    };
  }

  // A new draft from an old quote: the same client, place and lines, a new
  // id, no number, nothing sent, and its own 30 days.
  function copyFrom(q) {
    const fresh = blank({
      clientId: q.clientId, clientName: q.clientName, clientEmail: q.clientEmail, clientPhone: q.clientPhone,
      siteId: q.siteId, propertyAddress: q.propertyAddress,
      lineItems: (q.lineItems || []).map((l) => ({ ...l, id: uid() })),
      gstRegistered: q.gstRegistered, notes: q.notes, terms: q.terms,
    });
    return fresh;
  }

  // The lines an invoice starts with when the job was booked from a quote:
  // the copy the client accepted (else the last sent, else the quote as it
  // is), each new, and marked so invoicing.js never remembers them as the
  // next client's prices.
  function invoiceLinesFrom(q) {
    const r = responseOf(q);
    const copies = sentCopies(q);
    const agreed = (r && copies.find((c) => (Number(c.revision) || 0) === (Number(r.revision) || 0))) || lastSent(q);
    const lines = (agreed && Array.isArray(agreed.lineItems)) ? agreed.lineItems : (q.lineItems || []);
    return lines.map((l) => ({
      id: uid(),
      description: String(l.description || ''),
      quantity: Number.isFinite(Number(l.quantity)) ? Number(l.quantity) : 1,
      unitAmountCents: Number.isFinite(Number(l.unitAmountCents)) ? Math.round(Number(l.unitAmountCents)) : 0,
      taxExempt: !!l.taxExempt,
      quoteLineId: str(l.id) || uid(),
    }));
  }
  function agreedGst(q) {
    const r = responseOf(q);
    const c = (r && sentCopies(q).find((x) => (Number(x.revision) || 0) === (Number(r.revision) || 0))) || lastSent(q);
    return c ? c.gstRegistered !== false : q.gstRegistered !== false;
  }

  // ---------- Numbers: the quote's own series ----------
  // This device's count: one above every Q- number it holds.
  function nextQuoteNumber(existing) {
    let highest = 0;
    for (const q of existing || []) {
      const m = /^Q-(\d+)$/.exec(str(q && q.number));
      if (m) highest = Math.max(highest, parseInt(m[1], 10) || 0);
    }
    return `Q-${String(highest + 1).padStart(4, '0')}`;
  }

  // sync.js plugs in the business's counter (public.next_quote_number,
  // migration 075). It answers { number } | { missing } | { offline } |
  // { failed }. No source: this device numbers its own (the demo, a phone
  // with no cloud, the test page).
  let numberSource = null;
  function setNumberSource(fn) { numberSource = typeof fn === 'function' ? fn : null; }
  const hasSharedNumbers = () => !!numberSource;
  const NUMBER_LATER = 'Number given when online';
  const numberLabel = (q) => (q && q.number ? String(q.number) : NUMBER_LATER);

  function readCounterAnswer(res) {
    const r = res || {};
    const e = r.error;
    if (e) {
      const msg = `${e.message || ''} ${e.details || ''} ${e.hint || ''}`;
      if (e.code === 'PGRST202' || e.code === '42883' || /could not find the function|function .* does not exist/i.test(msg)) return { missing: true };
      if (/fetch|network|timed? ?out|load failed/i.test(msg)) return { offline: true };
      return { failed: true, message: String(e.message || '') };
    }
    const n = typeof r.data === 'string' ? r.data.trim() : '';
    if (/^Q-\d{4,}$/.test(n)) return { number: n };
    return { failed: true, message: 'The counter gave no number.' };
  }

  let numberWaitMs = 5000;
  function setNumberWait(ms) { numberWaitMs = Number.isFinite(ms) && ms > 0 ? ms : 5000; }
  async function askCounter() {
    let timer = null;
    try {
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ offline: true, late: true }), numberWaitMs); });
      return await Promise.race([Promise.resolve().then(() => numberSource()), late]);
    } catch (e) {
      return { offline: true };
    } finally {
      clearTimeout(timer);
    }
  }

  async function assignNumber(q, existing) {
    if (q && q.number) return { number: String(q.number), how: 'kept' };
    if (!numberSource) return { number: nextQuoteNumber(existing), how: 'device' };
    const answer = await askCounter();
    if (answer && answer.number) return { number: String(answer.number), how: 'shared' };
    if (answer && answer.missing) return { number: nextQuoteNumber(existing), how: 'device' };
    return { number: '', how: 'later' };
  }

  // Gives a stored quote with no number its number, once. Two callers at the
  // same moment share the one request.
  const numbering = new Map();
  async function numberQuote(q) {
    if (!q || q.number || !q.id) return q;
    if (numbering.has(q.id)) return numbering.get(q.id);
    const run = (async () => {
      const stored = await window.DB.getQuote(q.id).catch(() => null);
      if (stored && stored.number) return { ...q, number: stored.number };
      const all = await window.DB.getQuotes().catch(() => []);
      const got = await assignNumber(q, all);
      if (!got.number) return q;
      const latest = (await window.DB.getQuote(q.id).catch(() => null)) || stored;
      if (latest && latest.number) return { ...q, number: latest.number };
      const out = { ...(latest || q), number: got.number };
      if (latest) await window.DB.saveQuote(out);
      return out;
    })();
    numbering.set(q.id, run);
    try { return await run; } finally { numbering.delete(q.id); }
  }

  // A number the server already holds on another quote of the business
  // (only possible for two made on devices' own counts before migration
  // 075). Only the counter gives the replacement.
  async function renumber(q) {
    if (!q || !q.id || !numberSource) return q;
    const answer = await askCounter();
    if (!answer || !answer.number || answer.number === q.number) return q;
    const stored = await window.DB.getQuote(q.id).catch(() => null);
    const next = { ...(stored || q), number: String(answer.number), updatedAt: Date.now() };
    await window.DB.putQuoteRaw(next);
    return next;
  }

  // ---------- Who may do what ----------
  function currentEmail() {
    try {
      const S = window.Sync;
      const u = S && typeof S.currentUser === 'function' ? S.currentUser() : null;
      return lower(u && u.email);
    } catch (e) { return ''; }
  }
  // The owner has every quote. A technician makes and sends them while the
  // owner lets them (permissions.js "makeQuotes", on by default; the server
  // checks the same switch, migration 075), and sees their own and those on
  // their jobs. A subcontractor has none.
  function access() {
    const ia = I() && I().access ? I().access() : { admin: true, sub: false, email: '' };
    const P = window.TeamPermissions;
    const switchOn = !P || typeof P.mine !== 'function' || !P.known || !P.known('makeQuotes') || P.mine('makeQuotes') !== false;
    return {
      admin: !!ia.admin,
      sub: !!ia.sub,
      email: lower(ia.email || currentEmail()),
      make: !ia.sub && (ia.admin || switchOn),
    };
  }
  const WHY_NOT = {
    sub: 'Quotes are made by the business you work for.',
    off: 'The owner has quotes switched off for your login. Ask them to make it, or to switch it on in Team.',
  };
  function whyNot(who) {
    const w = who || access();
    if (w.sub) return WHY_NOT.sub;
    if (!w.make) return WHY_NOT.off;
    return '';
  }

  // The quotes this person sees.
  function visible(quotes, jobs, who) {
    const w = who || access();
    const list = (quotes || []).filter((q) => q && !q.removedAt);
    if (w.sub) return [];
    if (w.admin) return list;
    const own = (jobs || []).filter((j) => j && I().ownsJob(j, w.email)).map((j) => j.id);
    const mine = new Set(own);
    return list.filter((q) => lower(q.createdByEmail) === w.email || (q.fromJobId && mine.has(q.fromJobId)) || (q.bookedJobId && mine.has(q.bookedJobId)));
  }
  // May this person change this quote? The owner any; a technician their
  // own, while the switch is on.
  function mayEdit(q, who) {
    const w = who || access();
    if (!w.make) return false;
    if (w.admin) return true;
    return !q || !q.createdByEmail || lower(q.createdByEmail) === w.email;
  }

  // ---------- The store ----------
  async function all() { return window.DB && window.DB.getQuotes ? window.DB.getQuotes() : []; }
  async function get(id) { return window.DB && window.DB.getQuote ? window.DB.getQuote(id) : null; }
  async function save(q) { return window.DB.saveQuote(q); }

  // A new draft, kept, with its number when one can be had now.
  async function create(fields) {
    const w = access();
    const no = whyNot(w);
    if (no) throw new Error(no);
    let q = blank(fields);
    q = await save(q);
    try { q = await numberQuote(q); } catch (e) { /* numbered when it is sent */ }
    return q;
  }

  // A draft never sent can be thrown away; it is kept, marked, and never
  // shown again. A sent quote is a record: it is declined, not removed.
  async function remove(q) {
    if (!q || isSent(q)) throw new Error('A quote that was sent is kept. Mark it declined instead.');
    const stored = (await get(q.id)) || q;
    return save({ ...stored, removedAt: Date.now(), removedByEmail: currentEmail() });
  }

  // The quote a job was booked from (newest first), or null.
  async function forJob(jobId) {
    if (!jobId) return null;
    const list = (await all()).filter((q) => q && !q.removedAt && q.bookedJobId === jobId);
    list.sort((a, b) => (Number(b.bookedAt) || 0) - (Number(a.bookedAt) || 0));
    return list[0] || null;
  }
  // Quotes made from a job ("Quote extra work") or booked as it.
  async function aboutJob(jobId) {
    if (!jobId) return [];
    return (await all()).filter((q) => q && !q.removedAt && (q.fromJobId === jobId || q.bookedJobId === jobId));
  }
  async function forClient(clientId) {
    if (!clientId) return [];
    return (await all()).filter((q) => q && !q.removedAt && q.clientId === clientId);
  }
  async function forLead(leadId) {
    if (!leadId) return [];
    return (await all()).filter((q) => q && !q.removedAt && q.leadId === leadId);
  }

  // The job made from it: the quote reads "Booked" from now on, and its
  // lead (if any) is won with this job.
  // Only someone who may change the quote books it (v230 review R1-1): the
  // server takes the booking from no one else, and a booking it refused
  // left the office told to book the same work again. Refused anyway (the
  // switch turned off meanwhile): the person is told, never left to think
  // the quote reads Booked for everyone.
  async function bookedAs(quoteId, job) {
    const q = await get(quoteId);
    if (!q || !job || !job.id) return null;
    if (q.bookedJobId && q.bookedJobId !== job.id) return q;
    if (!mayEdit(q)) throw new Error('The office books the job from this quote. Tell them this job is booked.');
    const saved = await save({ ...q, bookedJobId: job.id, bookedAt: Date.now() });
    await applyToLead(saved).catch(() => null);
    const S = window.Sync;
    const pushed = S && typeof S.pushQuote === 'function' ? await Promise.resolve(S.pushQuote(saved)).catch(() => 'failed') : 'offline';
    if (pushed === 'refused') {
      const say = window.Common && window.Common.toast;
      if (say) say(`Scope's server did not take the booking on ${saved.number || 'the quote'}. Tell the office this job is booked, so it is not booked twice.`);
    }
    return saved;
  }

  // ---------- Its enquiry (pipeline.js) ----------
  // Sent: the enquiry is "Quoted", at the quote's total. Accepted or booked:
  // won (with the job once there is one). Declined: lost, with the reason.
  // null when nothing needs to change. An enquiry already won or lost by
  // hand is left as the person put it, except that a booking records its job.
  function leadPatchFor(q, lead, now) {
    if (!q || !lead) return null;
    const at = Number.isFinite(now) ? now : Date.now();
    const s = statusOf(q, at);
    const r = responseOf(q);
    const total = totals(lastSent(q) ? { ...lastSent(q), lineItems: lastSent(q).lineItems || [] } : q).totalCents;
    const open = lead.stage === 'new' || lead.stage === 'contacted' || lead.stage === 'quoted';
    if (s === 'booked') {
      // Booked work is won, whatever the enquiry said before.
      if (lead.stage === 'won' && lead.convertedJobId) return null;
      return { stage: 'won', stageChangedAt: lead.stage === 'won' ? (lead.stageChangedAt || at) : at, convertedJobId: lead.convertedJobId || q.bookedJobId };
    }
    if (s === 'accepted') return open ? { stage: 'won', stageChangedAt: (r && r.at) || at } : null;
    if (s === 'declined') {
      return open ? { stage: 'lost', stageChangedAt: (r && r.at) || at, lostReason: str(r && r.reason) || `Declined quote ${q.number || ''}`.trim() } : null;
    }
    if (s === 'sent' || s === 'expired') {
      if (lead.stage === 'new' || lead.stage === 'contacted') {
        const c = lastSent(q);
        return { stage: 'quoted', stageChangedAt: (c && c.at) || at, quotedCents: total };
      }
      if (lead.stage === 'quoted' && lead.quotedCents !== total) return { quotedCents: total };
    }
    return null;
  }
  // opts.answersOnly (a sync): only an answer or a booking moves it; the
  // figure a person typed on the enquiry is left alone otherwise.
  async function applyToLead(q, opts) {
    if (!q || !q.leadId || !window.DB || !window.DB.getLead) return null;
    if (opts && opts.answersOnly && !['accepted', 'declined', 'booked'].includes(statusOf(q))) return null;
    const lead = await window.DB.getLead(q.leadId).catch(() => null);
    const patch = leadPatchFor(q, lead);
    if (!patch) return null;
    return window.DB.saveLead({ ...lead, ...patch });
  }

  // ---------- Follow-ups ----------
  // Accepted and waiting to be booked: the office's to do. Sent and quiet
  // past the pipeline's quotedDays (pipeline.js, the same rule as a quoted
  // enquiry): to chase. Snoozed until a day, not shown till then.
  function followUps(quotes, opts) {
    const o = opts || {};
    const now = Number.isFinite(o.now) ? o.now : Date.now();
    const P = window.Pipeline;
    const out = { accepted: [], quiet: [] };
    for (const q of quotes || []) {
      if (!q || q.removedAt) continue;
      const s = statusOf(q, now);
      if (s === 'accepted') {
        const r = responseOf(q);
        out.accepted.push({ kind: 'accepted', quote: q, at: (r && r.at) || 0, text: 'Quote accepted - book it' });
        continue;
      }
      if ((s !== 'sent' && s !== 'expired') || !P) continue;
      const c = lastSent(q);
      const chase = q.chase && typeof q.chase === 'object' ? q.chase : {};
      const due = P.followUpFor({
        stage: 'quoted',
        stageChangedAt: (c && c.at) || q.createdAt || 0,
        lastFollowUpAt: Number(chase.lastAt) || 0,
        followUpCount: Number(chase.count) || 0,
        snoozedUntil: Number(chase.snoozedUntil) || 0,
        // The clock starts when it was sent, not when the draft was begun.
        createdAt: 0,
      }, { now, config: o.config });
      if (!due) continue;
      const text = s === 'expired'
        ? `Ended ${dayWords(c.validUntil)} with no answer`
        : String(due.text || '').replace(/^Quoted/, 'Sent');
      out.quiet.push({ kind: 'quiet', quote: q, reason: due.reason, action: due.action, text, at: (c && c.at) || 0, expired: s === 'expired' });
    }
    out.accepted.sort((a, b) => a.at - b.at);
    out.quiet.sort((a, b) => a.at - b.at);
    return out;
  }

  // A chase a person made (a call, a text, an email they sent themselves).
  function withChase(q, now) {
    const chase = q.chase && typeof q.chase === 'object' ? q.chase : {};
    return { ...q, chase: { ...chase, count: (Number(chase.count) || 0) + 1, lastAt: Number.isFinite(now) ? now : Date.now() } };
  }
  function withSnooze(q, days, now) {
    const chase = q.chase && typeof q.chase === 'object' ? q.chase : {};
    return { ...q, chase: { ...chase, snoozedUntil: (Number.isFinite(now) ? now : Date.now()) + (days || 7) * DAY } };
  }

  // ---------- The client's page ----------
  function portalBase() {
    return location.href.replace(/[^/]*([?#].*)?$/, '') + 'portal.html';
  }
  const linkFor = (q) => (q && /^[a-f0-9]{64}$/.test(str(q.linkToken)) ? `${portalBase()}?q=${q.linkToken}` : '');

  // ---------- The demo (v230) ----------
  // Four quotes, only on the demo's own database: a draft, one sent and
  // gone quiet (from Elena Marsh's enquiry), one accepted and waiting to be
  // booked, and one declined with the client's reason. Nothing is sent.
  async function seedDemo() {
    if (!window.IS_DEMO || !window.DB || !window.DB.getQuotes) return;
    if ((await all()).length) return;
    const now = Date.now();
    const S = window.Services;
    const svc = (id) => (S && S.get ? S.get(id) : null);
    const line = (description, cents, extra) => cleanLine({ description, quantity: 1, unitAmountCents: cents, kind: 'line', ...(extra || {}) });
    const serviceOr = (id, name, cents) => {
      const s = svc(id);
      return s ? cleanLine({ ...serviceLine(s), description: s.name, unitAmountCents: Number.isInteger(s.priceCents) ? s.priceCents : cents }) : line(name, cents);
    };
    const clients = window.DB.getClients ? await window.DB.getClients().catch(() => []) : [];
    const leads = window.DB.getLeads ? await window.DB.getLeads().catch(() => []) : [];
    const client = (name) => clients.find((c) => c.name === name) || null;
    const sendAt = (q, daysAgo, to) => withSentCopy(q, { now: now - daysAgo * DAY, byEmail: 'office@demo.example', to: [to || q.clientEmail || ''] });
    const make = (fields) => ({ ...blank(fields), createdByEmail: 'office@demo.example' });
    let n = 0;
    const numbered = (q) => { n += 1; return { ...q, number: `Q-${String(n).padStart(4, '0')}` }; };

    // 1. A draft for a strata building.
    const rydal = client('Rydal Street Units');
    let q1 = numbered(make({
      clientId: rydal ? rydal.id : null, clientName: rydal ? rydal.name : 'Rydal Street Units',
      clientEmail: rydal ? rydal.email : '', clientPhone: rydal ? rydal.phone : '',
      propertyAddress: (rydal && rydal.address) || '22 Rydal Street, Campbelltown NSW 2560',
      lineItems: [serviceOr('general-pest-spray', 'General Pest Spray', 32000), line('Common areas and bin room, 12 units', 18000), line('Strata discount', -5000)],
      notes: 'Treatment of the common areas only. Units are quoted separately on request.',
    }));
    q1 = { ...q1, createdAt: now - 1 * DAY };

    // 2. Sent five days ago from Elena Marsh's enquiry, and quiet since.
    const elena = leads.find((l) => l.name === 'Elena Marsh');
    let q2 = numbered(make({
      leadId: elena ? elena.id : null, clientName: 'Elena Marsh', clientEmail: 'elena.marsh@example.com', clientPhone: (elena && elena.phone) || '0402 889 140',
      propertyAddress: (elena && elena.address) || '27 Riverview Road, Camden NSW 2570',
      lineItems: [line('Chemical treated zone, full perimeter (about 64 m)', 198000), line('Drill and inject the garage slab', 27000), line('Inspection 3 months after treatment', 0, { taxExempt: false })],
      notes: 'Mud leads on the garage door frame. The treated zone protects the whole house, garage included.',
    }));
    q2 = { ...sendAt({ ...q2, createdAt: now - 6 * DAY }, 5), createdAt: now - 6 * DAY };

    // 3. Accepted on the client's page yesterday, waiting to be booked.
    const jess = client('Jess Hartley');
    let q3 = numbered(make({
      clientId: jess ? jess.id : null, clientName: jess ? jess.name : 'Jess Hartley',
      clientEmail: (jess && jess.email) || 'jess.hartley@example.com', clientPhone: jess ? jess.phone : '',
      propertyAddress: (jess && jess.address) || '5 Lantana Close, Mount Annan NSW 2567',
      lineItems: [{ ...serviceOr('rodent-treatment', 'Rodent Treatment', 26000), description: 'Rodent Treatment: roof void and garage, 6 lockable stations', unitAmountCents: 26000 }, line('Follow-up visit in 4 weeks', 9000)],
      notes: 'Stations are locked and placed out of reach of children and pets.',
    }));
    q3 = sendAt({ ...q3, createdAt: now - 4 * DAY }, 3);
    q3 = { ...q3, clientResponse: { kind: 'accepted', name: q3.clientName, reason: '', at: now - 1 * DAY, revision: revisionOf(q3), source: 'client' } };

    // 4. Declined, with the client's reason.
    const cafe = client('Minto Marketplace Cafe');
    let q4 = numbered(make({
      clientId: cafe ? cafe.id : null, clientName: cafe ? cafe.name : 'Minto Marketplace Cafe',
      clientEmail: (cafe && cafe.email) || 'manager@mintocafe.example', clientPhone: cafe ? cafe.phone : '',
      propertyAddress: (cafe && cafe.address) || 'Shop 4, Minto Marketplace, Minto NSW 2566',
      lineItems: [line('Monthly commercial pest service, 12 months', 1440000), line('Fly control units, supply and fit (2)', 52000)],
      notes: 'Monthly visits outside trading hours, with the HACCP log signed each visit.',
    }));
    q4 = sendAt({ ...q4, createdAt: now - 12 * DAY }, 11);
    q4 = { ...q4, clientResponse: { kind: 'declined', name: 'Cafe manager', reason: 'Went with a company that also does our grease traps.', at: now - 8 * DAY, revision: revisionOf(q4), source: 'client' } };

    for (const q of [q1, q2, q3, q4]) await window.DB.putQuoteRaw(q);
    if (elena) {
      const patch = leadPatchFor(q2, elena, now);
      // The enquiry says "Quoted" five days ago already; its figure is the quote's.
      if (patch) await window.DB.saveLead({ ...elena, quotedCents: totals(q2).totalCents, ...(elena.stage === 'quoted' ? {} : patch) });
    }
  }

  // The business's counter, when sync.js (loaded before this file) has one.
  if (window.Sync && typeof window.Sync.nextQuoteNumber === 'function') setNumberSource(window.Sync.nextQuoteNumber);

  window.Quotes = {
    VALID_DAYS, LINK_DAYS, STATUS_WORDS, DEFAULT_TERMS, DEFAULT_TERMS_NO_GST, termsFor, isDefaultTerms, MAX_LINES, NUMBER_LATER, WHY_NOT,
    todayISO, dayWords, totals, money, cleanLine, serviceLine, productLine,
    blank, sentCopies, lastSent, isSent, revisionOf, responseOf, isExpired, statusOf, statusWords, isLocked,
    changedSinceSent, withSentCopy, withOfficeResponse, withChase, withSnooze, copyFrom, invoiceLinesFrom, agreedGst,
    nextQuoteNumber, setNumberSource, hasSharedNumbers, numberLabel, readCounterAnswer, setNumberWait, assignNumber, numberQuote, renumber,
    currentEmail, access, whyNot, visible, mayEdit,
    all, get, save, create, remove, forJob, aboutJob, forClient, forLead, bookedAs,
    leadPatchFor, applyToLead, followUps, portalBase, linkFor, newToken, seedDemo,
  };
})();
