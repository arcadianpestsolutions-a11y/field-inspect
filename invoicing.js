// Invoice model and money arithmetic.
//
// Kept deliberately separate from the Xero client (xero.js): an invoice is a
// real document in its own right, and must be creatable, printable and
// emailable whether or not Xero is connected or reachable. Xero is a
// destination for an invoice, not the source of truth for one.
//
// MONEY IS HANDLED IN WHOLE CENTS, as integers, everywhere except the moment
// it's displayed or sent. Doing GST in floating-point dollars produces the
// classic 0.1 + 0.2 problem — a $181.50 invoice whose lines sum to $181.49 —
// and an invoice that doesn't add up is worse than no invoice at all.
(() => {
  'use strict';

  const GST_RATE = 0.10; // Australia, 10%

  // Upper bounds on what one invoice line may hold. Nothing a pest-control business
  // bills comes near them, and without a cap a slip of the thumb (or pasted junk)
  // produced totals thousands of pixels wide that stretched the screen sideways and
  // could not be read, let alone sent to Xero.
  const MAX_QUANTITY = 100000;
  const MAX_UNIT_CENTS = 100000000; // $1,000,000.00 per unit
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

  // "$1,234.50" and "-50" (a discount line) are prices; "abc-250" is not.
  // Stripping every non-digit used to turn it into -250.00 (break-it test,
  // v186). Only spaces, commas and a dollar sign are tidied away now;
  // anything else makes it zero.
  // A price as typed, with its dollar sign and spaces gone and commas only
  // where they sit between thousands ("1,250.50"). Anything else with a comma
  // in it is not a price (null): "1,5" was read as $15 and "12,50" as
  // $1,250, without a word (v211 review, R5 and E6). The quantity box reads
  // "1,5" as one and a half; a price box says to use a full stop instead.
  function plainMoney(value) {
    const s = String(value == null ? '' : value).replace(/[\s$]/g, '');
    if (!s.includes(',')) return s;
    return /^-?\d{1,3}(,\d{3})+(\.\d*)?$/.test(s) ? s.replace(/,/g, '') : null;
  }

  function centsFromInput(value) {
    const s = plainMoney(value);
    if (s == null || !/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return 0;
    const n = Number(s);
    if (!Number.isFinite(n)) return 0;
    return clamp(Math.round(n * 100), -MAX_UNIT_CENTS, MAX_UNIT_CENTS);
  }

  function formatMoney(cents) {
    const sign = cents < 0 ? '-' : '';
    const abs = Math.abs(Math.round(cents));
    return `${sign}$${Math.floor(abs / 100).toLocaleString('en-AU')}.${String(abs % 100).padStart(2, '0')}`;
  }

  // GST is computed per line and then summed, rather than computed once on the
  // subtotal. Xero rounds per line too, so doing it any other way produces an
  // invoice whose total disagrees with the same invoice in Xero by a cent or
  // two — which is exactly the sort of thing a bookkeeper has to chase down.
  function lineSubtotalCents(line) {
    const qty = Number(line.quantity);
    const unit = Number(line.unitAmountCents);
    if (!Number.isFinite(qty) || !Number.isFinite(unit)) return 0;
    // Clamped here as well as at the input: invoices also arrive from sync and from
    // older versions, and the arithmetic must be safe whatever it is handed.
    return Math.round(clamp(qty, -MAX_QUANTITY, MAX_QUANTITY) * clamp(unit, -MAX_UNIT_CENTS, MAX_UNIT_CENTS));
  }

  // Half a cent rounds AWAY from zero, both ways, as Xero does. Math.round
  // rounds -0.5 up to 0, so a credit line of -$45.45 got -$4.54 GST here and
  // -$4.55 in Xero: a "$50 off" that came to $49.99 (found writing the
  // referral credit, v121). Positive lines round exactly as before.
  function lineGstCents(line, gstRegistered) {
    if (!gstRegistered || line.taxExempt) return 0;
    const raw = lineSubtotalCents(line) * GST_RATE;
    return Math.sign(raw) * Math.round(Math.abs(raw));
  }

  function computeTotals(invoice) {
    const gstRegistered = invoice.gstRegistered !== false;
    const lines = invoice.lineItems || [];
    let subtotal = 0;
    let gst = 0;
    for (const line of lines) {
      subtotal += lineSubtotalCents(line);
      gst += lineGstCents(line, gstRegistered);
    }
    return { subtotalCents: subtotal, gstCents: gst, totalCents: subtotal + gst, gstRegistered };
  }

  // Sensible starting lines for a new invoice, by job type. The technician
  // edits these — they're a starting point, not a price list. Last-used
  // amounts are remembered per job type below so the second invoice of a kind
  // is close to a one-tapper.
  const DEFAULT_LINES = {
    termite: [{ description: 'Termite Inspection and Report (AS 3660.2-2017)', quantity: 1 }],
    pest_treatment: [{ description: 'General Pest Treatment', quantity: 1 }],
  };

  const RATE_MEMORY_KEY = 'field-inspect-last-rates';

  // v210 review: which memory a job's invoice uses. A job booked as a
  // service remembers that service's lines, so a Flea Treatment invoice never
  // starts with the General Pest Spray lines and price (all six pest services
  // share one job type). An older job, booked before services, keeps the job
  // type's memory as before.
  function rateKeyFor(job) {
    if (job && job.serviceId) return `svc:${String(job.serviceId).slice(0, 60)}`;
    return (job && job.jobType) || 'termite';
  }

  // The job form's own test of an email address (job-details.js).
  const looksLikeEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '').trim());

  // v211: a line worth starting the next invoice with: a price above $0 for
  // a quantity above 0, and not a referral credit. A discount is a line below
  // $0, so it is never one. The words are not read (v211 review, R4): a
  // priced "Discounted re-treatment" line is a rate like any other.
  // v214: nor a line from an action plan (planLineId): it is what one client
  // agreed to, and remembered it started the next plan's invoice with the
  // last client's lines. v214 review: nor the plan's rounding line.
  // v230: nor a line from a quote the client accepted (quoteLineId): one
  // client's agreed price, not the next client's starting one.
  function isRememberable(l) {
    return !!l && !l.referralId && !l.planLineId && !l.planRounding && !l.quoteLineId && Number(l.unitAmountCents) > 0 && Number(l.quantity) > 0;
  }

  function rememberRates(jobType, lineItems) {
    try {
      const all = JSON.parse(localStorage.getItem(RATE_MEMORY_KEY) || '{}');
      // A referral credit belongs to one invoice for one client. Remembered, it
      // would start every later invoice of this kind with $50 off.
      // v211: and so does a discount, or any line below $0 or for nothing:
      // a repeat customer's "-$30" started the next client's invoice.
      const kept = (lineItems || []).filter(isRememberable).map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitAmountCents: l.unitAmountCents,
        taxExempt: !!l.taxExempt,
      }));
      // Nothing worth remembering (only a discount, say): the last good set stays.
      if (!kept.length) return;
      all[jobType || 'termite'] = kept;
      localStorage.setItem(RATE_MEMORY_KEY, JSON.stringify(all));
    } catch (e) {
      // A full or disabled localStorage must never break invoicing.
      console.warn('[invoicing] could not remember rates:', e.message || e);
    }
  }

  function recallRates(jobType) {
    try {
      const all = JSON.parse(localStorage.getItem(RATE_MEMORY_KEY) || '{}');
      // v211: a discount remembered by v210 is not handed out either.
      const remembered = Array.isArray(all[jobType || 'termite']) ? all[jobType || 'termite'].filter(isRememberable) : [];
      return remembered.length ? remembered : null;
    } catch (e) {
      return null;
    }
  }

  // Dates here are calendar dates in the technician's own timezone, never
  // instants. toISOString() converts to UTC first, so in Australia (UTC+10/11)
  // it reports the PREVIOUS day for anything before ~10am local — an invoice
  // raised at 8am would be dated yesterday, and a 14-day term would land a day
  // early. Formatting from the local components avoids the conversion.
  function toLocalISODate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function todayISO() { return toLocalISODate(new Date()); }

  function addDaysISO(iso, days) {
    const d = new Date(iso + 'T00:00:00'); // local midnight
    d.setDate(d.getDate() + days);
    return toLocalISODate(d);
  }

  // This device's own count, with a year prefix: INV-2026-0042. Since v209 it
  // is only the fallback. A business with Scope's cloud numbers its invoices
  // from one shared counter (assignNumber below, migration 057), so the PC and
  // a technician's phone can never hand out the same number. The device count
  // is used where there is no cloud to share (a phone used without signing
  // in, the demo, the test page) and for a business whose database does not
  // have the counter yet. It always starts above every number this device
  // holds, including the ones that came down from the cloud.
  function nextInvoiceNumber(existingInvoices, forYear) {
    const year = Number.isInteger(forYear) ? forYear : new Date().getFullYear();
    const prefix = `INV-${year}-`;
    let highest = 0;
    for (const inv of existingInvoices || []) {
      if (!inv || !inv.number || !String(inv.number).startsWith(prefix)) continue;
      const n = parseInt(String(inv.number).slice(prefix.length), 10);
      if (Number.isFinite(n) && n > highest) highest = n;
    }
    return prefix + String(highest + 1).padStart(4, '0');
  }

  // ---------- Numbers never used twice (v218, 30-user test, B23) ----------
  // Deleting a job deleted its numbered invoice, and on the device's own
  // count (the demo, a phone not signed in, a database before 057) the next
  // invoice took the same number again. The highest number each year that
  // this device has seen deleted is kept, and the device count starts above
  // it. (The business's counter, migration 057, never goes back anyway.)
  const RETIRED_KEY = 'scope.invoice-numbers-retired.v1';
  const readRetired = () => {
    try { const m = JSON.parse(localStorage.getItem(RETIRED_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch (e) { return {}; }
  };
  function retireNumbers(numbers) {
    const m = readRetired();
    let changed = false;
    for (const n of numbers || []) {
      const hit = /^INV-(\d{4})-(\d+)$/.exec(String(n || ''));
      if (!hit) continue;
      const v = parseInt(hit[2], 10);
      if (Number.isFinite(v) && v > (Number(m[hit[1]]) || 0)) { m[hit[1]] = v; changed = true; }
    }
    if (changed) { try { localStorage.setItem(RETIRED_KEY, JSON.stringify(m)); } catch (e) { /* private window: not kept */ } }
  }
  // A list of invoices, with the retired numbers added as stand-ins, for
  // the device count to step over. The pure nextInvoiceNumber is unchanged.
  function withRetired(list) {
    const m = readRetired();
    const extra = Object.keys(m).filter((y) => /^\d{4}$/.test(y) && Number(m[y]) > 0)
      .map((y) => ({ number: `INV-${y}-${String(m[y]).padStart(4, '0')}` }));
    return (list || []).concat(extra);
  }

  // ---------- Changes to a sent invoice (v218, 30-user test, B02) ----------
  // Two copies of an invoice's change notes, as one list: every note kept
  // (by its id), oldest first. A note is never dropped by an older copy.
  function mergeSentChanges(a, b) {
    const byId = new Map();
    for (const c of [].concat(Array.isArray(a) ? a : [], Array.isArray(b) ? b : [])) {
      if (!c || typeof c !== 'object' || !c.id) continue;
      const had = byId.get(c.id);
      if (!had || (Number(c.at) || 0) >= (Number(had.at) || 0)) byId.set(c.id, c);
    }
    return Array.from(byId.values()).sort((x, y) => (Number(x.at) || 0) - (Number(y.at) || 0));
  }

  // ---------- Invoice numbers from the business's counter (v209) ----------
  // sync.js plugs in the counter (public.next_invoice_number, migration 057)
  // when Scope's cloud is set up. The source answers one of:
  //   { number: 'INV-2026-0042' }  the counter gave this one
  //   { missing: true }            the database has no counter yet (no 057)
  //   { offline: true }            it cannot be asked now (no signal, signed out)
  //   { failed: true }             it was asked and said no
  // With no source at all, the device numbers its own, as it always has.
  let numberSource = null;
  function setNumberSource(fn) { numberSource = typeof fn === 'function' ? fn : null; }
  const hasSharedNumbers = () => !!numberSource;

  // What a draft made with no signal says where its number goes.
  const NUMBER_LATER = 'Number given when online';
  const numberLabel = (inv) => (inv && inv.number ? String(inv.number) : NUMBER_LATER);

  // The year an invoice's number belongs to: the year of its issue date, so a
  // draft made on 31 December and numbered on 2 January is still last year's.
  function yearOf(invoice) {
    const m = /^(\d{4})-\d{2}-\d{2}$/.exec(String((invoice && invoice.issueDate) || ''));
    const y = m ? Number(m[1]) : NaN;
    const now = new Date().getFullYear();
    return Number.isInteger(y) && Math.abs(y - now) <= 1 ? y : now;
  }

  // What the counter's answer means. Pure, so the suite can hand it every
  // shape the server and the network produce.
  function readCounterAnswer(res) {
    const r = res || {};
    const e = r.error;
    if (e) {
      const msg = `${e.message || ''} ${e.details || ''} ${e.hint || ''}`;
      // PostgREST says PGRST202 for a function it does not know; Postgres 42883.
      if (e.code === 'PGRST202' || e.code === '42883' || /could not find the function|function .* does not exist/i.test(msg)) return { missing: true };
      if (/fetch|network|timed? ?out|load failed/i.test(msg)) return { offline: true };
      return { failed: true, message: String(e.message || '') };
    }
    const n = typeof r.data === 'string' ? r.data.trim() : '';
    if (/^INV-\d{4}-\d{4,}$/.test(n)) return { number: n };
    return { failed: true, message: 'The counter gave no number.' };
  }

  // The counter is given this long (v209 review). On site a weak signal still
  // counts as "online", and a request that never answers held the invoice
  // screen shut. Past this the invoice simply has no number yet, as with no
  // signal, and asks again later; a number the counter hands out after that
  // is never used, which only leaves a gap.
  let numberWaitMs = 5000;
  function setNumberWait(ms) { numberWaitMs = Number.isFinite(ms) && ms > 0 ? ms : 5000; }

  async function askCounter(year) {
    let timer = null;
    try {
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ offline: true, late: true }), numberWaitMs); });
      return await Promise.race([Promise.resolve().then(() => numberSource({ year })), late]);
    } catch (e) {
      return { offline: true };
    } finally {
      clearTimeout(timer);
    }
  }

  // { number, how }: how is 'kept' (it had one), 'shared' (the counter),
  // 'device' (this device's own count) or 'later' (no number yet).
  async function assignNumber(invoice, existingInvoices) {
    if (invoice && invoice.number) return { number: String(invoice.number), how: 'kept' };
    const year = yearOf(invoice);
    if (!numberSource) return { number: nextInvoiceNumber(existingInvoices, year), how: 'device' };
    const answer = await askCounter(year);
    if (answer && answer.number) return { number: String(answer.number), how: 'shared' };
    // A business whose database has no counter yet keeps the old count.
    if (answer && answer.missing) return { number: nextInvoiceNumber(existingInvoices, year), how: 'device' };
    return { number: '', how: 'later' };
  }

  // Tells the screens an invoice has its number (the invoice screen shows it
  // at once). renumberedFrom is set when a clash made it take a new one.
  function announceNumber(id, number, how, renumberedFrom) {
    try {
      document.dispatchEvent(new CustomEvent('scope-invoice-numbered', { detail: { id, number, how, renumberedFrom: renumberedFrom || '' } }));
    } catch (e) { /* no document: nothing is listening */ }
  }

  // Gives a stored invoice with no number its number, once. Two callers at
  // the same moment (the screen and a sync) share the one request, so the
  // counter is asked once and no number is wasted. Returns the invoice with
  // its number, or as it was when no number can be had yet.
  const numbering = new Map();
  async function numberInvoice(invoice) {
    if (!invoice || invoice.number || !invoice.id) return invoice;
    if (numbering.has(invoice.id)) return numbering.get(invoice.id);
    const run = (async () => {
      const db = window.DB;
      const read = async () => (db && db.getInvoice ? db.getInvoice(invoice.id).catch(() => null) : null);
      const stored = await read();
      if (stored && stored.number) return { ...invoice, number: stored.number };
      const all = withRetired(db && db.getAllInvoices ? await db.getAllInvoices().catch(() => []) : []);
      const got = await assignNumber(invoice, all);
      if (!got.number) return invoice;
      let out = { ...invoice, number: got.number };
      if (stored) {
        // Read again: the screen may have saved while the counter was asked.
        const latest = (await read()) || stored;
        if (latest.number) return { ...latest };
        out = { ...latest, number: got.number, updatedAt: Date.now() };
        await db.putInvoiceRaw(out);
      }
      announceNumber(invoice.id, got.number, got.how);
      return out;
    })();
    numbering.set(invoice.id, run);
    try { return await run; } finally { numbering.delete(invoice.id); }
  }

  // A number the server already holds on another invoice of the business
  // (only possible for one made on a device's own count before migration
  // 057). Only the counter gives the replacement, so it cannot clash again.
  async function renumberInvoice(invoice) {
    if (!invoice || !invoice.id || !numberSource) return invoice;
    const answer = await askCounter(yearOf(invoice));
    if (!answer || !answer.number || answer.number === invoice.number) return invoice;
    const db = window.DB;
    const stored = db && db.getInvoice ? await db.getInvoice(invoice.id).catch(() => null) : null;
    const next = { ...(stored || invoice), number: String(answer.number), updatedAt: Date.now() };
    if (stored) await db.putInvoiceRaw(next);
    announceNumber(invoice.id, next.number, 'shared', invoice.number || '');
    return next;
  }

  function buildDraftInvoice(job, report, existingInvoices) {
    const jobType = (job && job.jobType) || 'termite';
    const remembered = recallRates(rateKeyFor(job));
    // v210: a job booked as a priced service starts its invoice with that
    // service at its price. v210 review: an unpriced service starts with the
    // lines last charged for THAT service, else one line named after it at
    // $0 for the technician to price. Never another service's lines. An old
    // job (no service): the job type's lines as before.
    const service = job && job.serviceId && window.Services ? window.Services.get(job.serviceId) : null;
    const serviceName = (service && service.name) || (job && job.serviceId ? String(job.serviceName || '') : '');
    const priced = service && Number.isInteger(service.priceCents) && service.priceCents > 0
      ? [{ description: service.name, quantity: 1, unitAmountCents: service.priceCents, taxExempt: false }]
      : null;
    const named = job && job.serviceId && serviceName
      ? [{ description: serviceName, quantity: 1, unitAmountCents: 0, taxExempt: false }]
      : null;
    const lineItems = (priced || remembered || named || DEFAULT_LINES[jobType] || DEFAULT_LINES.termite).map((l) => ({
      id: DB.uid(),
      description: l.description || '',
      quantity: Number.isFinite(Number(l.quantity)) ? Number(l.quantity) : 1,
      unitAmountCents: Number.isFinite(Number(l.unitAmountCents)) ? Number(l.unitAmountCents) : 0,
      taxExempt: !!l.taxExempt,
    }));

    const clientDetails = (report && report.sections && report.sections.clientDetails) || {};
    const issueDate = todayISO();
    // v246 (audit PROD-2): the business's own settings (Settings > Business
    // details): GST only for a business registered for it whose ABN is a
    // real one (a tax invoice needs it), and its own days to pay. Until the
    // business says, as before: GST on, 14 days.
    const terms = draftTerms();

    return {
      id: DB.uid(),
      jobId: job.id,
      // With the shared counter the number comes from numberInvoice(), once
      // the counter can be asked; never from this device's own count.
      number: numberSource ? '' : nextInvoiceNumber(existingInvoices),
      issueDate,
      dueDate: addDaysISO(issueDate, terms.days),
      clientName: clientDetails.clientName || job.name || '',
      // v211: the report's Client Email only when it is an email address.
      // It is a plain text box on the report, and "not an email" there
      // became the invoice's address over the checked one on the job.
      clientEmail: (looksLikeEmail(clientDetails.clientEmail) ? String(clientDetails.clientEmail).trim() : '')
        || job.clientEmail || '',
      propertyAddress: clientDetails.propertyAddress || job.address || '',
      reference: job.name || '',
      lineItems,
      gstRegistered: terms.gst,
      status: 'draft',
      xeroInvoiceId: null,
      xeroStatus: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  // v246 (audit PROD-2): what a new invoice starts with. gst: the business
  // is registered for GST and may issue a tax invoice (a real ABN); days:
  // how long clients have to pay. Org missing (a stale page): as before.
  function draftTerms() {
    const O = window.Org;
    const P = window.PaymentDetails;
    const registered = !O || typeof O.gstDefault !== 'function' || O.gstDefault();
    const taxOk = !P || typeof P.taxOk !== 'function' || P.taxOk();
    const pay = O && typeof O.payment === 'function' ? O.payment() : null;
    const days = pay && Number.isInteger(pay.termsDays) ? pay.termsDays : 14;
    return { gst: registered && taxOk, days };
  }
  // Whether this invoice may still say GST: issued ones keep what they were
  // sent with; a draft only with a real ABN (PaymentDetails.taxOk).
  function gstAllowed(inv) {
    if (isIssued(inv)) return true;
    const P = window.PaymentDetails;
    return !P || typeof P.taxOk !== 'function' || P.taxOk();
  }

  // Paid: marked so by hand, or Xero says so. The one rule, read by the
  // invoice screen (lock), the delete warning, referrals and the business
  // figures; it used to be written out in each of them.
  const isPaid = (inv) => !!inv && (!!inv.paidAt || String(inv.xeroStatus || '').toUpperCase() === 'PAID');

  // Issued: it has its number and has gone to the client, to Xero, or been
  // paid. The same "sent" as home.js and reporting.js, plus paid. For what is
  // done with an invoice beyond this device (the Square copy, v209 part B).
  const isIssued = (inv) => !!inv && !!inv.number
    && (inv.status === 'sent' || !!inv.emailedAt || !!inv.xeroInvoiceId || isPaid(inv));

  // ---------- Who may invoice what (v209) ----------
  // Tal: "Alex raises invoices on site." The owner (admin) has every invoice.
  // A technician has the invoices of their own jobs: they can make, change,
  // send and mark paid those, but never delete one, and never see the
  // business's figures. A subcontractor has none. The same rule as the
  // database (migration 057): what this says is a courtesy, the server's
  // rules are the lock. No signed-in session (the demo, a phone with no
  // cloud, the test page) means no server rule to mirror, so the full app,
  // as app.js isAdminUser.
  const lower = (s) => String(s || '').trim().toLowerCase();
  function access() {
    const S = window.Sync;
    const sub = !!(window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub());
    let admin;
    if (sub) admin = false;
    else if (window.IS_DEMO) admin = true;
    else if (!S || typeof S.isAdmin !== 'function') admin = true;
    else admin = !!S.isAdmin();
    let email = '';
    try { const u = S && typeof S.currentUser === 'function' ? S.currentUser() : null; email = lower(u && u.email); } catch (e) { email = ''; }
    // A technician's invoices are taken by the server only once it has
    // migration 057; until sync.js has seen that, their phone offers none,
    // so nothing they make is stranded on it.
    const serverTakesThem = !S || typeof S.techInvoicingReady !== 'function' || S.techInvoicingReady() === true;
    // v216: may they invoice a job nobody is assigned to? The owner always;
    // a technician unless the owner switched it off for them (permissions.js,
    // migration 062). Not known on this phone: allowed, the default.
    const P = window.TeamPermissions;
    const unassigned = admin || !P || typeof P.mine !== 'function' || P.mine('invoiceUnassigned') !== false;
    return { admin, sub, email, technician: !admin && !sub, invoicing: !sub && (admin || serverTakesThem), unassigned };
  }

  // public.owns_job (migration 016): assigned to them, or to nobody yet.
  function ownsJob(job, email) {
    const assigned = lower(job && job.assignedTo);
    if (!assigned) return true;
    return !!email && assigned === lower(email);
  }

  // Nobody is assigned to it yet.
  const unassignedJob = (job) => !!job && !lower(job.assignedTo);

  // A job whose invoices are this person's, as a technician (v216): their
  // own (owns_job), except one nobody is assigned to when the owner has
  // switched that off for them. The same rule as the database's
  // public.tech_may_invoice_job (migration 062).
  function ownsJobForInvoice(job, w) {
    if (!ownsJob(job, w && w.email)) return false;
    return !unassignedJob(job) || !w || w.unassigned !== false;
  }

  function mayInvoiceJob(job, who) {
    const w = who || access();
    if (!job || w.sub || !w.invoicing) return false;
    return w.admin || ownsJobForInvoice(job, w);
  }

  // What a technician is told when a job nobody is assigned to is not theirs
  // to invoice (v216): on the job screen, a forced open, and a refused sync.
  const UNASSIGNED_OFF_WORDS = 'Nobody is assigned to this job, and you\'re set to invoice only jobs given to you. Ask the owner to give you this job.';

  // Why this person may not invoice this job, in words; '' when they may.
  function whyNot(job, who) {
    const w = who || access();
    if (w.sub) return 'Invoices are made by the business you work for.';
    if (w.admin) return '';
    if (!w.invoicing) return 'Invoicing from your login is not switched on yet. Ask the business owner.';
    if (!job) return 'That invoice is no longer here.';
    if (!ownsJob(job, w.email)) return 'This job is assigned to someone else, so its invoice is theirs.';
    if (!ownsJobForInvoice(job, w)) return UNASSIGNED_OFF_WORDS;
    return '';
  }

  // Deleting an invoice is the owner's alone (057 gives technicians no delete).
  const mayDeleteInvoices = (who) => { const w = who || access(); return !w.sub && w.admin; };

  // The invoices this person sees: every one for the owner, those on their own
  // jobs for a technician, none for a subcontractor.
  function visibleInvoices(invoices, jobs, who) {
    const w = who || access();
    const list = Array.isArray(invoices) ? invoices.filter(Boolean) : [];
    if (w.sub || !w.invoicing) return [];
    if (w.admin) return list;
    const mine = new Set((jobs || []).filter((j) => j && ownsJobForInvoice(j, w)).map((j) => j.id));
    return list.filter((inv) => mine.has(inv.jobId));
  }

  // ---------- Hooks for what happens beyond this device (v209) ----------
  // The invoice email asks each registered function for extra details to
  // send with it ({ payOnlineUrl } from the Square copy, part B). One that
  // throws or is slow costs nothing but its own details.
  const emailExtraFns = [];
  const EMAIL_EXTRA_WAIT_MS = 8000;
  // Returns a function that takes it off again.
  function addEmailExtra(fn) {
    if (typeof fn !== 'function') return () => {};
    emailExtraFns.push(fn);
    return () => { const i = emailExtraFns.indexOf(fn); if (i >= 0) emailExtraFns.splice(i, 1); };
  }
  async function emailExtras(invoice, waitMs) {
    const out = {};
    const limit = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : EMAIL_EXTRA_WAIT_MS;
    for (const fn of emailExtraFns) {
      let timer = null;
      try {
        const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('took too long')), limit); });
        const got = await Promise.race([Promise.resolve().then(() => fn(invoice)), late]);
        if (got && typeof got === 'object') Object.assign(out, got);
      } catch (e) {
        console.warn('[invoicing] email extra skipped:', (e && e.message) || e);
      } finally {
        clearTimeout(timer);
      }
    }
    return out;
  }

  window.Invoicing = {
    GST_RATE,
    isPaid,
    isIssued,
    access,
    ownsJob,
    ownsJobForInvoice,
    unassignedJob,
    whyNot,
    UNASSIGNED_OFF_WORDS,
    mayInvoiceJob,
    mayDeleteInvoices,
    visibleInvoices,
    setNumberSource,
    setNumberWait,
    hasSharedNumbers,
    readCounterAnswer,
    assignNumber,
    numberInvoice,
    renumberInvoice,
    numberLabel,
    NUMBER_LATER,
    addEmailExtra,
    emailExtras,
    MAX_QUANTITY,
    MAX_UNIT_CENTS,
    centsFromInput,
    plainMoney,
    formatMoney,
    lineSubtotalCents,
    lineGstCents,
    computeTotals,
    buildDraftInvoice,
    draftTerms,
    gstAllowed,
    nextInvoiceNumber,
    retireNumbers,
    withRetired,
    RETIRED_KEY,
    mergeSentChanges,
    rememberRates,
    recallRates,
    rateKeyFor,
    addDaysISO,
    todayISO,
    toLocalISODate,
  };
})();
