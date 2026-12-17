// ---------------------------------------------------------------------------
// services.js - the business's services (v210).
//
// PURPOSE   New Job used to offer three chips: Inspection, Monitoring and
//           General Pest. Tal's real work is about a dozen kinds of job, and
//           each one has its own usual length, price, form and follow-up. A
//           service says all of that once: which form it starts, which job
//           type that is, how long it is booked for, its starting price (ex
//           GST, as an invoice line is), its colour in the diary, after how
//           many months the client is reminded (blank: never), and the PPE
//           ticked when a general pest report starts. The owner edits the
//           list in Settings > Services; technicians read it.
//
//           Nothing is ever deleted: old jobs point at a service by its id, so
//           a service the business stops offering is hidden instead.
//
// STORED    organisations.services (jsonb, migration 059). null means "use the
//           starting list below", which is what every business has until the
//           owner saves a change. org.js reads and caches it with the rest of
//           the business row, so New Job works with no signal. A database
//           without 059 has no such column (Org.get().servicesSupported is
//           false): the starting list is used and it cannot be changed yet.
//
// OLD JOBS  A job made before v210 has no serviceId. It keeps working exactly
//           as before (its jobType and preferredDocumentType still decide the
//           report), and for colours and lengths it is matched to the usual
//           service for its form (DEFAULT_FOR_FORM). Its label stays as it was.
//
// EXPOSES   window.Services = { STARTING, PALETTE, FORMS, all, list, get, forJob,
//           labelFor, colourKey, colourVar, jobTypeFor, defaultIdFor, normalise,
//           startingPricesFrom, refreshPrices, supported, stored, canEdit, save,
//           lastPicked, rememberPick, newJobChoices, renderPicker, openEditor,
//           ppeFor, remindMonthsFor, lengthLabel, priceLabel }
// DEPENDS   Org (org.js) for the stored list; DB for starting prices; Common.
// TESTS     tests/run-tests.js - "Services (v210)" group.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  // The diary colours. Keys, not hex: each has a light and a dark value in
  // styles.css (--svc-<key>), chosen to stand out as a stripe or a dot
  // against both the white and the near-black background.
  const PALETTE = ['green', 'lime', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'purple', 'pink', 'red', 'orange', 'amber', 'brown', 'slate'];
  const PALETTE_LABELS = {
    green: 'Green', lime: 'Lime', teal: 'Teal', cyan: 'Cyan', sky: 'Sky blue', blue: 'Blue', indigo: 'Indigo',
    purple: 'Purple', pink: 'Pink', red: 'Red', orange: 'Orange', amber: 'Amber', brown: 'Brown', slate: 'Grey',
  };

  // The forms a service can start (report.js DOCUMENT_TYPES), with the job
  // type each one belongs to. The words are ours, for the Settings screen.
  // v210 review: short enough for a phone's box, and named like the report
  // each one prints.
  const FORMS = [
    { id: 'general_pest', jobType: 'pest_treatment', label: 'General pest treatment report' },
    { id: 'timber_pest_inspection', jobType: 'termite', label: 'Termite inspection report' },
    { id: 'termite_monitoring', jobType: 'termite', label: 'Monitoring or retic record' },
    { id: 'termite_action_plan', jobType: 'termite', label: 'Termite action plan' },
    { id: 'termite_certificate', jobType: 'termite', label: 'Certificate of installation' },
  ];
  const FORM_IDS = new Set(FORMS.map((f) => f.id));
  const formLabel = (id) => (FORMS.find((f) => f.id === id) || FORMS[0]).label;
  const jobTypeFor = (documentType) => (documentType === 'general_pest' ? 'pest_treatment' : 'termite');

  // PPE ticked by default, from the general pest report's own job kinds
  // (pest-treatment-schema.js PEST_JOB_CATEGORIES). Equipment worn is a
  // description of the visit, never a finding, so a default is allowed; the
  // technician unticks what they did not wear.
  const PPE_SPRAY = ['Chemical-Resistant Nitrile Gloves', 'Eye Protection (Safety Glasses/Goggles)', 'Respirator/Mask', 'Enclosed Footwear'];
  const PPE_FLEA = ['Nitrile Gloves', 'Eye Protection (Safety Glasses/Goggles)', 'Half-Face Respirator (A1P2 Filter)', 'Disposable Coveralls', 'Shoe Covers'];
  const PPE_RODENT = ['Heavy-Duty Rubber/Nitrile Gloves', 'Dust Mask / P2 Respirator', 'Eye Protection (Safety Glasses/Goggles)'];
  const PPE_OPTIONS_FALLBACK = ['Nitrile Gloves', 'Chemical-Resistant Nitrile Gloves', 'Heavy-Duty Rubber/Nitrile Gloves',
    'Eye Protection (Safety Glasses/Goggles)', 'Respirator/Mask', 'Half-Face Respirator (A1P2 Filter)',
    'Dust Mask / P2 Respirator', 'Enclosed Footwear', 'Long Sleeves/Pants', 'Disposable Coveralls', 'Shoe Covers'];
  function ppeOptions() {
    const schema = window.PEST_TREATMENT_SCHEMA;
    if (Array.isArray(schema)) {
      for (const s of schema) {
        const f = (s.fields || []).find((x) => x.id === 'ppeUsed');
        if (f && Array.isArray(f.options)) return f.options.filter((o) => o !== 'Other');
      }
    }
    return PPE_OPTIONS_FALLBACK.slice();
  }

  // The starting list: Tal's Formitize job types that are real jobs. Leave,
  // days off, meetings and the like are Block out time (v200); quotes and
  // follow-ups are enquiries and Follow-ups. Commercial rodent stations use
  // the general pest report, which has its own Rodent Bait Stations section;
  // the termite service record is for termite stations and reticulation.
  // Lengths are a sensible start; everything is editable.
  const STARTING = Object.freeze([
    { id: 'general-pest-spray', name: 'General Pest Spray', documentType: 'general_pest', lengthMins: 60, colour: 'green', ppe: PPE_SPRAY },
    { id: 'end-of-lease-flea', name: 'End of Lease Flea Treatment', documentType: 'general_pest', lengthMins: 45, colour: 'pink', ppe: PPE_FLEA },
    { id: 'flea-treatment', name: 'Flea Treatment', documentType: 'general_pest', lengthMins: 45, colour: 'purple', ppe: PPE_FLEA },
    { id: 'german-cockroach', name: 'German Cockroach Treatment', documentType: 'general_pest', lengthMins: 60, colour: 'orange', ppe: PPE_SPRAY },
    { id: 'rodent-treatment', name: 'Rodent Treatment', documentType: 'general_pest', lengthMins: 45, colour: 'slate', ppe: PPE_RODENT },
    { id: 'commercial-rodent-stations', name: 'Commercial Rodent Stations - set up / refill', documentType: 'general_pest', lengthMins: 60, colour: 'brown', ppe: PPE_RODENT },
    { id: 'termite-inspection', name: 'Termite Inspection', documentType: 'timber_pest_inspection', lengthMins: 120, colour: 'amber', remindMonths: 12 },
    { id: 'specialist-timber-pest', name: 'Specialist Visual Timber Pest Inspection', documentType: 'timber_pest_inspection', lengthMins: 150, colour: 'red' },
    { id: 'termite-proposal', name: 'Termite Management Proposal', documentType: 'termite_action_plan', lengthMins: 60, colour: 'indigo' },
    { id: 'termite-installation', name: 'Termite System Installation', documentType: 'termite_certificate', lengthMins: 240, colour: 'blue' },
    { id: 'termite-renewal', name: 'Termite System Renewal + Yearly Inspection', documentType: 'timber_pest_inspection', lengthMins: 120, colour: 'lime', remindMonths: 12 },
    { id: 'retic-refill', name: 'Reticulation System Refill', documentType: 'termite_monitoring', lengthMins: 90, colour: 'sky', remindMonths: 32 },
    { id: 'monitoring-inspection', name: 'Monitoring Station Inspection', documentType: 'termite_monitoring', lengthMins: 60, colour: 'teal' },
    { id: 'new-construction-certificate', name: 'New Construction - Certificate of Installation', documentType: 'termite_certificate', lengthMins: 120, colour: 'cyan' },
  ].map((s) => Object.freeze({ ...s, ppe: Object.freeze((s.ppe || []).slice()) })));

  // The usual service for each form: what an old job (made before services)
  // is matched to for its colour and length, and what its invoices count
  // towards when the starting prices are worked out.
  const DEFAULT_FOR_FORM = {
    general_pest: 'general-pest-spray',
    timber_pest_inspection: 'termite-inspection',
    termite_monitoring: 'monitoring-inspection',
    termite_service_record: 'monitoring-inspection',
    termite_action_plan: 'termite-proposal',
    termite_certificate: 'termite-installation',
  };
  const defaultIdFor = (documentType) => DEFAULT_FOR_FORM[documentType] || '';
  // The form a job is for: what it was booked as, else its job type's usual one.
  const formOf = (job) => {
    const doc = (job && job.preferredDocumentType) || '';
    if (doc === 'termite_service_record') return 'termite_monitoring';
    if (FORM_IDS.has(doc)) return doc;
    return job && job.jobType === 'pest_treatment' ? 'general_pest' : 'timber_pest_inspection';
  };

  const MAX_SERVICES = 100;
  const MAX_PRICE_CENTS = 100000000; // the most one invoice line may be (invoicing.js)
  const LENGTH_MIN = 15;
  const LENGTH_MAX = 600;
  const clampInt = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(n)));

  // One service, made safe to use whatever it was handed (a saved row from
  // an older version, a hand-edited database, a half-filled form).
  function normaliseOne(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id == null ? '' : raw.id).trim().slice(0, 60);
    const name = String(raw.name == null ? '' : raw.name).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!id || !name) return null;
    const documentType = FORM_IDS.has(raw.documentType) ? raw.documentType : 'general_pest';
    const len = Number(raw.lengthMins);
    const price = raw.priceCents == null || raw.priceCents === '' ? NaN : Number(raw.priceCents);
    const remind = raw.remindMonths == null || raw.remindMonths === '' ? NaN : Number(raw.remindMonths);
    const options = new Set(ppeOptions());
    return {
      id,
      name,
      documentType,
      jobType: jobTypeFor(documentType),
      lengthMins: Number.isFinite(len) && len > 0 ? clampInt(len / 15, 1, LENGTH_MAX / 15) * 15 : 60,
      priceCents: Number.isFinite(price) && price >= 0 ? clampInt(price, 0, MAX_PRICE_CENTS) : null,
      colour: PALETTE.includes(raw.colour) ? raw.colour : PALETTE[(index || 0) % PALETTE.length],
      remindMonths: Number.isFinite(remind) && remind >= 1 ? clampInt(remind, 1, 120) : null,
      // Only the general pest report has a PPE list.
      ppe: documentType === 'general_pest' && Array.isArray(raw.ppe)
        ? Array.from(new Set(raw.ppe.filter((p) => typeof p === 'string' && options.has(p)))).slice(0, 12)
        : [],
      hidden: raw.hidden === true,
      // v240: whether agents can order it from their client page, only when
      // the owner has said (unset: its form decides, isOrderable below).
      ...(raw.orderable === true || raw.orderable === false ? { orderable: raw.orderable } : {}),
    };
  }

  // v240: whether an agent can order this service from their client page
  // (client-orders.js). The owner's tick when they set one; otherwise its
  // timber pest inspections can be. The client-portal function decides by
  // the same rule (_shared/client-orders.js isOrderable).
  // v240 review R3-5: not the yearly renewal until the owner ticks it (it
  // means nothing to an agent ordering an inspection).
  const NOT_ORDERABLE_BY_DEFAULT = ['termite-renewal'];
  const orderableByForm = (documentType, id) => documentType === 'timber_pest_inspection' && !NOT_ORDERABLE_BY_DEFAULT.includes(String(id || ''));
  function isOrderable(s) {
    if (!s) return false;
    if (s.orderable === true || s.orderable === false) return s.orderable;
    return orderableByForm(s.documentType, s.id);
  }

  function normalise(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    list.forEach((raw, i) => {
      if (out.length >= MAX_SERVICES) return;
      const s = normaliseOne(raw, i);
      if (!s || seen.has(s.id)) return;
      seen.add(s.id);
      out.push(s);
    });
    return out;
  }

  // ---------- Starting prices ----------
  // "Prices start from what you last charged": for each starting service,
  // the first priced line of the latest invoice on a job of that service
  // that this device can see. A job made before services counts towards the
  // usual service for its form. Referral credits and voided invoices are not
  // prices. Pure, so the suite can hand it anything.
  function wasCharged(inv) {
    return inv.status === 'sent' || !!inv.emailedAt || !!inv.sentAt || !!inv.xeroInvoiceId
      || !!inv.squareInvoiceId || !!inv.paidAt || String(inv.xeroStatus || '').toUpperCase() === 'PAID';
  }

  function startingPricesFrom(invoices, jobs) {
    const jobById = new Map((Array.isArray(jobs) ? jobs : []).filter((j) => j && j.id).map((j) => [j.id, j]));
    const starting = new Set(STARTING.map((s) => s.id));
    const best = {};
    for (const inv of Array.isArray(invoices) ? invoices : []) {
      if (!inv || /^(VOIDED|DELETED)$/.test(String(inv.xeroStatus || '').toUpperCase())) continue;
      // v210 review: only what was actually charged. A draft saves itself the
      // moment it opens, so an untouched draft (or one with a wrong line) is
      // not a price. Sent (email, Xero, Square) or paid counts, the same rule
      // home.js and reporting.js use for "sent".
      if (!wasCharged(inv)) continue;
      const job = jobById.get(inv.jobId);
      if (!job) continue;
      const id = job.serviceId && starting.has(job.serviceId) ? job.serviceId : (job.serviceId ? '' : defaultIdFor(formOf(job)));
      if (!id) continue;
      const line = (inv.lineItems || []).find((l) => l && !l.referralId && Number(l.unitAmountCents) > 0 && Number(l.quantity) > 0);
      if (!line) continue;
      // Latest by issue date, then by when it was made.
      const issued = Date.parse(String(inv.issueDate || '') + 'T00:00:00');
      const stamp = [Number.isFinite(issued) ? issued : 0, Number(inv.createdAt) || 0];
      const prev = best[id];
      if (!prev || stamp[0] > prev.stamp[0] || (stamp[0] === prev.stamp[0] && stamp[1] > prev.stamp[1])) {
        best[id] = { stamp, cents: clampInt(Number(line.unitAmountCents), 0, MAX_PRICE_CENTS) };
      }
    }
    const out = {};
    for (const [id, v] of Object.entries(best)) out[id] = v.cents;
    return out;
  }

  // Kept per device (and never in the demo or the test suite, which share
  // this browser's storage with the real app).
  const PRICES_KEY = 'scope.services.prices.v1';
  const LAST_KEY = window.IS_DEMO ? 'scope.services.last.demo.v1' : 'scope.services.last.v1';
  const KEEP_PRICES = !window.IS_DEMO && !window.IS_TEST;
  let prices = {};
  if (KEEP_PRICES) {
    try { const p = JSON.parse(localStorage.getItem(PRICES_KEY) || '{}'); if (p && typeof p === 'object') prices = p; } catch (e) { prices = {}; }
  }
  let memo = { src: undefined, prices: null, list: null };

  async function refreshPrices() {
    if (!window.DB || typeof window.DB.getAllInvoices !== 'function' || typeof window.DB.getJobs !== 'function') return { ...prices };
    try {
      const [invoices, jobs] = await Promise.all([window.DB.getAllInvoices(), window.DB.getJobs()]);
      prices = startingPricesFrom(invoices, jobs);
      memo = { src: undefined, prices: null, list: null };
      if (KEEP_PRICES) { try { localStorage.setItem(PRICES_KEY, JSON.stringify(prices)); } catch (e) { /* worked out again next time */ } }
    } catch (e) {
      console.warn('[services] could not work out starting prices:', (e && e.message) || e);
    }
    return { ...prices };
  }

  // ---------- The list ----------
  const org = () => (window.Org && typeof window.Org.get === 'function' ? window.Org.get() : {});
  const supported = () => !!org().servicesSupported;
  // The owner's saved list, or null when the business still uses the starting list.
  function stored() {
    const o = org();
    return Array.isArray(o.services) && o.services.length ? o.services : null;
  }

  function all() {
    const src = stored();
    if (memo.list && memo.src === src && memo.prices === prices) return memo.list;
    const list = src
      ? normalise(src)
      : normalise(STARTING.map((s) => ({ ...s, priceCents: Number.isInteger(prices[s.id]) ? prices[s.id] : null })));
    memo = { src, prices, list: list.length ? list : normalise(STARTING) };
    return memo.list;
  }
  const copy = (s) => (s ? { ...s, ppe: s.ppe.slice() } : null);
  // Shown on New Job, in the owner's order.
  const list = () => all().filter((s) => !s.hidden).map(copy);
  function get(id) {
    if (!id) return null;
    return copy(all().find((s) => s.id === id) || null);
  }

  // The service for a job: the one it was booked as, else the usual one for
  // its form. Always something for a job (an empty list cannot be saved).
  function forJob(job) {
    if (!job) return null;
    const services = all();
    if (job.serviceId) {
      const s = services.find((x) => x.id === job.serviceId);
      if (s) return copy(s);
    }
    const doc = formOf(job);
    return copy(services.find((x) => x.id === defaultIdFor(doc)) || services.find((x) => x.documentType === doc) || null);
  }

  // The service's name for a job that was booked as one: its current name
  // (a rename reaches old jobs), or the name it was booked under when this
  // device does not know that service. '' for a job made before services,
  // which keeps the label it always had.
  function labelFor(job) {
    if (!job || !job.serviceId) return '';
    const s = all().find((x) => x.id === job.serviceId);
    return (s && s.name) || String(job.serviceName || '');
  }

  // A service, a job or a palette key -> the key / the CSS colour.
  function colourKey(x) {
    if (!x) return '';
    if (typeof x === 'string') return PALETTE.includes(x) ? x : '';
    if (x.colour && x.documentType) return PALETTE.includes(x.colour) ? x.colour : '';
    const s = forJob(x);
    return s ? s.colour : '';
  }
  function colourVar(x) {
    const k = colourKey(x);
    return k ? `var(--svc-${k})` : '';
  }

  // For the general pest report (v210 point 5) and the client reminder
  // (point 4): what the job's service says, or nothing for an old job.
  function ppeFor(job) {
    const s = job && job.serviceId ? all().find((x) => x.id === job.serviceId) : null;
    return s ? s.ppe.slice() : [];
  }
  function remindMonthsFor(job) {
    const s = job && job.serviceId ? all().find((x) => x.id === job.serviceId) : null;
    return s && s.remindMonths ? s.remindMonths : null;
  }

  // ---------- Words ----------
  function lengthLabel(mins) {
    const m = Math.round(Number(mins) || 0);
    const h = Math.floor(m / 60);
    const r = m % 60;
    if (!h) return `${r} min`;
    return `${h} hr${h === 1 ? '' : 's'}${r ? ` ${r} min` : ''}`;
  }
  const priceLabel = (cents) => (Number.isInteger(cents)
    ? (window.Invoicing ? window.Invoicing.formatMoney(cents) : `$${(cents / 100).toFixed(2)}`)
    : '');
  function summaryOf(s) {
    const bits = [formLabel(s.documentType), lengthLabel(s.lengthMins)];
    if (Number.isInteger(s.priceCents)) bits.push(`${priceLabel(s.priceCents)} ex GST`);
    if (s.remindMonths) bits.push(`reminder after ${s.remindMonths} month${s.remindMonths === 1 ? '' : 's'}`);
    return bits.join(' · ');
  }

  // ---------- Who may change it ----------
  // The owner (admin), as the database says (organisations is written by
  // admins only). The demo can change it for the session.
  function canEdit() {
    if (window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (S && typeof S.isAdmin === 'function') return !!S.isAdmin();
    return true;
  }

  // v210 review: two screens open on the list at once (the PC and a phone)
  // must not undo each other. Pure. Given the list the editor started from
  // (base), what this editor wants (mine) and what is stored now (theirs):
  // a service this editor changed is this editor's; one it did not touch
  // takes the other screen's change; an addition from either side is kept;
  // no id is ever dropped. In this editor's order, the other's additions
  // after it.
  function mergeLists(base, mine, theirs) {
    const key = (x) => JSON.stringify(x || null);
    const byId = (xs) => new Map((Array.isArray(xs) ? xs : []).filter((x) => x && x.id).map((x) => [x.id, x]));
    const B = byId(base); const M = byId(mine); const T = byId(theirs);
    const out = [];
    const taken = new Set();
    const pick = (id) => {
      const b = B.get(id); const m = M.get(id); const t = T.get(id);
      if (m && (!b || key(m) !== key(b))) return m;
      return t || m || b;
    };
    for (const m of Array.isArray(mine) ? mine : []) {
      if (!m || !m.id || taken.has(m.id)) continue;
      taken.add(m.id);
      out.push(pick(m.id));
    }
    for (const t of Array.isArray(theirs) ? theirs : []) {
      if (!t || !t.id || taken.has(t.id)) continue;
      taken.add(t.id);
      out.push(t);
    }
    for (const b of Array.isArray(base) ? base : []) {
      if (!b || !b.id || taken.has(b.id)) continue;
      taken.add(b.id);
      out.push(b);
    }
    return out;
  }

  // What the server keeps (059 caps the list at 256 KB).
  const MAX_SAVED_BYTES = 256 * 1024;
  const TOO_LONG = 'That list is too long to save. Shorten some names, or hide services you no longer offer.';
  const bytesOf = (x) => {
    const text = JSON.stringify(x);
    try { return new TextEncoder().encode(text).length; } catch (e) { return text.length * 3; }
  };

  // base: the list the editor started from (openEditor). Without it, the
  // list is saved as given.
  async function save(nextList, base) {
    let wanted = nextList;
    if (Array.isArray(base) && window.Org && typeof window.Org.refresh === 'function' && !window.IS_DEMO) {
      await window.Org.refresh().catch(() => {});
      const now = all().map(copy);
      if (JSON.stringify(now) !== JSON.stringify(base)) wanted = mergeLists(base, nextList, now);
    }
    const clean = normalise(wanted);
    if (!clean.length) throw new Error('Keep at least one service.');
    if (!clean.some((s) => !s.hidden)) throw new Error('Keep at least one service showing on New Job.');
    if (!window.Org || typeof window.Org.save !== 'function') throw new Error('Business details are not loaded yet.');
    if (!window.IS_DEMO && !supported()) throw new Error('Services cannot be changed until Scope\'s server has its next update.');
    if (bytesOf(clean) > MAX_SAVED_BYTES) throw new Error(TOO_LONG);
    try {
      await window.Org.save({ services: clean });
    } catch (e) {
      // 23514: the server's own check of the list (its shape or size) said no.
      if (e && (e.code === '23514' || /23514|check constraint/i.test(String(e.message || '')))) throw new Error(TOO_LONG);
      throw e;
    }
    memo = { src: undefined, prices: null, list: null };
    document.dispatchEvent(new Event('scope-services'));
    return clean.map(copy);
  }

  // ---------- New Job ----------
  // The test suite keeps it in memory: its page shares localStorage with the
  // real app on the same address, and one test's pick must not become the
  // next page load's default. rememberPick('') forgets.
  let testLast = '';
  function lastPicked() {
    if (window.IS_TEST) return testLast;
    try { return localStorage.getItem(LAST_KEY) || ''; } catch (e) { return ''; }
  }
  function rememberPick(id) {
    const value = String(id || '').slice(0, 60);
    if (window.IS_TEST) { testLast = value; return; }
    try {
      if (value) localStorage.setItem(LAST_KEY, value);
      else localStorage.removeItem(LAST_KEY);
    } catch (e) { /* not essential */ }
  }

  // What New Job offers: the last service picked on this device first and
  // selected; with none yet, a termite inspection, as New Job always started.
  function newJobChoices() {
    const shown = list();
    const last = shown.find((s) => s.id === lastPicked());
    const selected = last
      || shown.find((s) => s.id === 'termite-inspection')
      || shown.find((s) => s.documentType === 'timber_pest_inspection')
      || shown[0] || null;
    const ordered = selected ? [selected, ...shown.filter((s) => s.id !== selected.id)] : shown;
    return { ordered, selected };
  }

  // How many show before More: five and the More button fill three rows of
  // two on a phone (two rows of three on a PC), so the form below is not
  // pushed far down the screen.
  const SHOWN_FIRST = 5;

  // Draws the service buttons into New Job's picker (#job-type-picker) and
  // returns the selected service. Each is a .job-type-chip with the same
  // data-job-type / data-doc-type the old chips had, so app.js's tap handler
  // and the agreement row read them unchanged, plus data-service-id.
  function renderPicker(container) {
    if (!container) return null;
    const { ordered, selected } = newJobChoices();
    // v210 review: a PC shows every service (Tal books every kind of job, and
    // fourteen fit in three columns). A phone keeps five and More.
    const wide = !!(window.matchMedia && window.matchMedia('(min-width: 1024px)').matches);
    const shownFirst = wide ? Infinity : SHOWN_FIRST;
    container.innerHTML = '';
    container.classList.add('svc-picker');
    container.setAttribute('aria-label', 'Service');
    ordered.forEach((s, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'job-type-chip svc-chip';
      if (i >= shownFirst) b.classList.add('svc-extra', 'hidden');
      b.dataset.serviceId = s.id;
      b.dataset.jobType = s.jobType;
      b.dataset.docType = s.documentType;
      b.dataset.lengthMins = String(s.lengthMins);
      b.setAttribute('role', 'radio');
      const on = selected && s.id === selected.id;
      b.classList.toggle('active', !!on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      const dot = document.createElement('span');
      dot.className = 'svc-dot';
      dot.style.setProperty('--svc', colourVar(s.colour));
      dot.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'svc-chip-name';
      name.textContent = s.name;
      b.append(dot, name);
      container.appendChild(b);
    });
    const extra = wide ? 0 : ordered.length - SHOWN_FIRST;
    if (extra > 0) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'svc-more';
      more.id = 'job-services-more';
      more.setAttribute('aria-expanded', 'false');
      more.textContent = `More services (${extra})`;
      more.addEventListener('click', () => {
        // The extra services are drawn where this button was, so the second
        // tap of a double tap picked one ("Rodent Treatment") and changed the
        // job's form and length without a word (v211 review, E1).
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        const open = more.getAttribute('aria-expanded') !== 'true';
        container.querySelectorAll('.svc-extra').forEach((n) => n.classList.toggle('hidden', !open));
        more.setAttribute('aria-expanded', open ? 'true' : 'false');
        more.textContent = open ? 'Fewer services' : `More services (${extra})`;
      });
      container.appendChild(more);
    }
    return selected ? copy(selected) : null;
  }

  // ---------- Settings > Services (the owner) ----------
  const EDIT_LENGTHS = [15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 210, 240, 300, 360, 420, 480, 540, 600];
  const REMIND_CHOICES = [1, 2, 3, 4, 6, 9, 12, 18, 24, 30, 32, 36, 48, 60];

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function field(labelText, control) {
    const wrap = el('label', 'business-field');
    wrap.appendChild(el('span', 'business-label', labelText));
    wrap.appendChild(control);
    return wrap;
  }
  const toast = (m) => (window.Common ? window.Common.toast(m) : console.log(m));
  const newId = () => `svc-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  // The list screen. Changes are made to a working copy and kept with Save.
  async function openEditor() {
    if (!canEdit()) { toast('Only the business owner can change the services.'); return; }
    if (window.Org && typeof window.Org.refresh === 'function') await window.Org.refresh().catch(() => {});
    if (!stored()) await refreshPrices();
    const editable = window.IS_DEMO || supported();
    let working = all().map(copy);
    // What the editor started from, so Save can merge with a change saved
    // from another screen meanwhile (mergeLists).
    const startedFrom = all().map(copy);
    let dirty = false;

    const old = document.getElementById('services-panel');
    if (old) old.remove();
    const panel = el('section', 'modal');
    panel.id = 'services-panel';
    const card = el('div', 'business-card services-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'services-title');
    const h = el('h2', '', 'Services');
    h.id = 'services-title';
    card.appendChild(h);
    card.appendChild(el('p', 'business-hint',
      'What New Job offers. Each service sets the form, how long it is booked for, the starting price, its colour in the diary and when the client is reminded. '
      + 'A service is never deleted, because old jobs point at it. Hide one you no longer offer.'));
    if (!editable) {
      const note = el('p', 'business-hint services-locked', 'You can look at the services, but they cannot be changed until Scope\'s server has its next update. Until then everyone gets this starting list.');
      note.id = 'services-locked';
      card.appendChild(note);
    } else if (!stored()) {
      card.appendChild(el('p', 'business-hint', 'This is the starting list. Prices start from what you last charged for that kind of job. Tap a service to change it.'));
    }
    const listEl = el('ul', 'services-list');
    listEl.id = 'services-list';
    card.appendChild(listEl);

    function draw() {
      listEl.innerHTML = '';
      working.forEach((s, i) => {
        const li = el('li', `services-row${s.hidden ? ' services-row-hidden' : ''}`);
        li.dataset.serviceId = s.id;
        const open = el('button', 'services-open');
        open.type = 'button';
        open.disabled = !editable;
        const dot = el('span', 'svc-dot');
        dot.style.setProperty('--svc', colourVar(s.colour));
        dot.setAttribute('aria-hidden', 'true');
        const text = el('span', 'services-text');
        const name = el('span', 'services-name', s.name);
        if (s.hidden) name.appendChild(el('span', 'services-hidden-tag', 'Hidden'));
        text.append(name, el('span', 'services-sub', summaryOf(s)));
        open.append(dot, text);
        open.addEventListener('click', () => editOne(s, (changed) => { working[i] = changed; dirty = true; draw(); }));
        li.appendChild(open);
        if (editable) {
          const move = el('span', 'services-move');
          const up = el('button', 'icon-btn services-up', '↑');
          up.type = 'button';
          up.setAttribute('aria-label', `Move ${s.name} up`);
          up.disabled = i === 0;
          // Nothing past the ends, even if a click reaches an arrow that is
          // off (a script's click does; v211 review).
          up.addEventListener('click', () => { if (i <= 0 || i >= working.length) return; [working[i - 1], working[i]] = [working[i], working[i - 1]]; dirty = true; draw(); refocus(i - 1, 'up'); armGuard(); });
          const down = el('button', 'icon-btn services-down', '↓');
          down.type = 'button';
          down.setAttribute('aria-label', `Move ${s.name} down`);
          down.disabled = i === working.length - 1;
          down.addEventListener('click', () => { if (i < 0 || i >= working.length - 1) return; [working[i + 1], working[i]] = [working[i], working[i + 1]]; dirty = true; draw(); refocus(i + 1, 'down'); armGuard(); });
          move.append(up, down);
          li.appendChild(move);
        }
        listEl.appendChild(li);
      });
    }
    // v226 (OFF-5): the rows move under the finger, so the second tap of a
    // double tap on ↓ pressed the neighbour's ↓ and put it straight back.
    function armGuard() { if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(); }
    // v210 review: focus stays on the same arrow of the row that moved, so a
    // row can be moved several places (or by keyboard) without finding it
    // again. At the top or bottom, where that arrow is off, the other one.
    function refocus(at, which) {
      const row = listEl.children[at];
      if (!row) return;
      const same = row.querySelector(which === 'up' ? '.services-up' : '.services-down');
      const other = row.querySelector(which === 'up' ? '.services-down' : '.services-up');
      const target = same && !same.disabled ? same : other;
      if (target) target.focus();
    }
    draw();

    if (editable) {
      const add = el('button', 'btn btn-outline full', '+ Add a service');
      add.type = 'button';
      add.id = 'services-add';
      add.addEventListener('click', () => {
        if (working.length >= MAX_SERVICES) { toast(`Scope keeps up to ${MAX_SERVICES} services.`); return; }
        const blank = { id: newId(), name: '', documentType: 'general_pest', jobType: 'pest_treatment', lengthMins: 60, priceCents: null, colour: PALETTE[working.length % PALETTE.length], remindMonths: null, ppe: [], hidden: false };
        editOne(blank, (made) => { working.push(made); dirty = true; draw(); }, true);
      });
      card.appendChild(add);
    }

    const actions = el('div', 'row gap');
    const cancel = el('button', 'btn btn-secondary flex1', editable ? 'Cancel' : 'Close');
    cancel.type = 'button';
    cancel.id = 'services-cancel';
    cancel.addEventListener('click', async () => {
      if (dirty && window.Common && !(await window.Common.askConfirm('Your changes to the services will be lost.', { title: 'Leave without saving?', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true }))) return;
      panel.remove();
    });
    actions.appendChild(cancel);
    if (editable) {
      const saveBtn = el('button', 'btn btn-primary flex1', 'Save');
      saveBtn.type = 'button';
      saveBtn.id = 'services-save';
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          await save(working, startedFrom);
          toast('Services saved. New Job uses them now.');
          panel.remove();
        } catch (e) {
          if (window.ErrorLog) window.ErrorLog.note(e, 'services: save');
          toast((e && e.message) || 'Could not save the services.');
          saveBtn.disabled = false;
        }
      });
      actions.appendChild(saveBtn);
    }
    card.appendChild(actions);
    panel.appendChild(card);
    document.body.appendChild(panel);
    h.tabIndex = -1;
    h.focus();
  }

  // One service, in its own sheet over the list. done(changed) on Done.
  function editOne(service, done, isNew) {
    const s = { ...service, ppe: (service.ppe || []).slice() };
    const old = document.getElementById('service-edit-panel');
    if (old) old.remove();
    const panel = el('section', 'modal');
    panel.id = 'service-edit-panel';
    const card = el('div', 'business-card services-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'service-edit-title');
    const h = el('h2', '', isNew ? 'New service' : 'Change service');
    h.id = 'service-edit-title';
    card.appendChild(h);

    const name = el('input');
    name.type = 'text';
    name.id = 'service-edit-name';
    name.maxLength = 80;
    name.value = s.name;
    name.placeholder = 'For example: Spider Treatment';
    card.appendChild(field('Name', name));

    const form = el('select', 'booking-edit-select');
    form.id = 'service-edit-form';
    for (const f of FORMS) {
      const o = el('option', '', f.label);
      o.value = f.id;
      if (f.id === s.documentType) o.selected = true;
      form.appendChild(o);
    }
    card.appendChild(field('Form it starts', form));

    const length = el('select', 'booking-edit-select');
    length.id = 'service-edit-length';
    const lengths = EDIT_LENGTHS.includes(s.lengthMins) ? EDIT_LENGTHS : [...EDIT_LENGTHS, s.lengthMins].sort((a, b) => a - b);
    for (const m of lengths) {
      const o = el('option', '', lengthLabel(m));
      o.value = String(m);
      if (m === s.lengthMins) o.selected = true;
      length.appendChild(o);
    }
    card.appendChild(field('Usual length', length));

    const price = el('input');
    price.type = 'text';
    price.inputMode = 'decimal';
    price.id = 'service-edit-price';
    price.placeholder = 'Leave blank for no starting price';
    price.value = Number.isInteger(s.priceCents) ? (s.priceCents / 100).toFixed(2) : '';
    card.appendChild(field('Starting price, ex GST ($)', price));

    card.appendChild(el('span', 'business-label', 'Colour in the diary'));
    const swatches = el('div', 'svc-swatches');
    swatches.id = 'service-edit-colours';
    swatches.setAttribute('role', 'radiogroup');
    swatches.setAttribute('aria-label', 'Colour in the diary');
    for (const key of PALETTE) {
      const b = el('button', 'svc-swatch');
      b.type = 'button';
      b.dataset.colour = key;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', PALETTE_LABELS[key]);
      b.title = PALETTE_LABELS[key];
      b.style.setProperty('--svc', colourVar(key));
      const on = key === s.colour;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.addEventListener('click', () => {
        s.colour = key;
        swatches.querySelectorAll('.svc-swatch').forEach((x) => {
          x.classList.toggle('active', x === b);
          x.setAttribute('aria-checked', x === b ? 'true' : 'false');
        });
      });
      swatches.appendChild(b);
    }
    card.appendChild(swatches);

    const remind = el('select', 'booking-edit-select');
    remind.id = 'service-edit-remind';
    const choices = s.remindMonths && !REMIND_CHOICES.includes(s.remindMonths) ? [...REMIND_CHOICES, s.remindMonths].sort((a, b) => a - b) : REMIND_CHOICES;
    const none = el('option', '', 'No reminder');
    none.value = '';
    remind.appendChild(none);
    for (const m of choices) {
      const o = el('option', '', `${m} month${m === 1 ? '' : 's'} after the job`);
      o.value = String(m);
      if (m === s.remindMonths) o.selected = true;
      remind.appendChild(o);
    }
    if (!s.remindMonths) none.selected = true;
    card.appendChild(field('Remind the client', remind));
    card.appendChild(el('p', 'business-hint', 'Scope asks before this reminder is sent. (The 9 and 11 month emails, once turned on in Settings, go by themselves.) '
      + 'When the report already sets the next visit for about the same time (a yearly inspection does), that visit is the reminder, and no second one is added.'));

    // PPE: only the general pest report has a list to tick.
    const ppeBox = el('fieldset', 'services-ppe');
    ppeBox.id = 'service-edit-ppe';
    ppeBox.appendChild(el('legend', 'business-label', 'PPE ticked when the report starts'));
    for (const opt of ppeOptions()) {
      const row = el('label', 'business-toggle');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = opt;
      cb.checked = s.ppe.includes(opt);
      row.append(cb, document.createTextNode(` ${opt}`));
      ppeBox.appendChild(row);
    }
    const syncPpe = () => ppeBox.classList.toggle('hidden', form.value !== 'general_pest');
    form.addEventListener('change', syncPpe);
    syncPpe();
    card.appendChild(ppeBox);

    const hideRow = el('label', 'business-toggle');
    const hide = el('input');
    hide.type = 'checkbox';
    hide.id = 'service-edit-hidden';
    hide.checked = !!s.hidden;
    hideRow.append(hide, document.createTextNode(' Hide from New Job (old jobs keep it)'));
    card.appendChild(hideRow);

    // v240: agents can order it from their client page (client-orders.js).
    const orderRow = el('label', 'business-toggle');
    const orderable = el('input');
    orderable.type = 'checkbox';
    orderable.id = 'service-edit-orderable';
    orderable.checked = isOrderable(s);
    orderRow.append(orderable, document.createTextNode(' Agents can order this from their client page'));
    card.appendChild(orderRow);
    // Unset and untouched, it follows the form chosen.
    let orderTouched = s.orderable === true || s.orderable === false;
    orderable.addEventListener('change', () => { orderTouched = true; });
    form.addEventListener('change', () => { if (!orderTouched) orderable.checked = orderableByForm(form.value, s.id); });

    // What the sheet held when it opened, to tell whether Cancel, Esc or Back
    // would throw anything away (v211 review, E7: they did, without a word).
    const picked = () => Array.from(ppeBox.querySelectorAll('input[type=checkbox]')).filter((c) => c.checked).map((c) => c.value);
    const formNow = () => JSON.stringify([name.value, form.value, length.value, price.value.trim(), s.colour, remind.value, picked(), hide.checked, orderable.checked]);
    const actions = el('div', 'row gap');
    const cancel = el('button', 'btn btn-secondary flex1', 'Cancel');
    cancel.type = 'button';
    cancel.id = 'service-edit-cancel';
    let asking = false;
    cancel.addEventListener('click', async () => {
      if (asking) return;
      if (formNow() !== openedAs && window.Common && window.Common.askConfirm) {
        asking = true;
        let go = false;
        try {
          go = await window.Common.askConfirm(`Your changes to ${s.name ? `"${s.name}"` : 'this service'} will be lost.`,
            { title: 'Leave without saving?', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true });
        } finally { asking = false; }
        if (!go) return;
      }
      panel.remove();
    });
    const ok = el('button', 'btn btn-primary flex1', 'Done');
    ok.type = 'button';
    ok.id = 'service-edit-done';
    ok.addEventListener('click', () => {
      const typedName = name.value.replace(/\s+/g, ' ').trim();
      if (!typedName) { toast('Give the service a name.'); name.focus(); return; }
      let cents = null;
      const rawPrice = price.value.trim();
      if (rawPrice) {
        // A comma only between thousands, "1,250.00" (v211 review, E6): "1,5"
        // was kept as $15.00 and "12,50" as $1,250.00 without a word.
        const bare = rawPrice.replace(/[\s$]/g, '');
        if (bare.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(bare)) { toast('Use a full stop for cents, like 12.50. A comma only goes between thousands, like 1,250.'); price.focus(); return; }
        const plain = bare.replace(/,/g, '');
        if (!/^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(plain)) { toast('Type the price in dollars, like 165 or 165.00, or leave it blank.'); price.focus(); return; }
        cents = Math.round(Number(plain) * 100);
        if (cents > MAX_PRICE_CENTS) { toast('That price is more than one invoice line can be.'); price.focus(); return; }
      }
      const changed = normaliseOne({
        ...s,
        name: typedName,
        documentType: form.value,
        lengthMins: Number(length.value),
        priceCents: cents,
        remindMonths: remind.value ? Number(remind.value) : null,
        ppe: form.value === 'general_pest' ? picked() : [],
        hidden: hide.checked,
        orderable: orderTouched ? orderable.checked : undefined,
      }, 0);
      panel.remove();
      done(changed);
    });
    actions.append(cancel, ok);
    card.appendChild(actions);
    panel.appendChild(card);
    document.body.appendChild(panel);
    const openedAs = formNow();
    name.focus();
  }

  window.Services = {
    STARTING, PALETTE, FORMS, DEFAULT_FOR_FORM,
    all: () => all().map(copy),
    list, get, forJob, labelFor, colourKey, colourVar, jobTypeFor, defaultIdFor, formOf,
    normalise, startingPricesFrom, refreshPrices,
    supported, stored: () => (stored() ? normalise(stored()) : null),
    canEdit, save, mergeLists, MAX_SAVED_BYTES,
    lastPicked, rememberPick, newJobChoices, renderPicker, openEditor,
    ppeFor, remindMonthsFor, lengthLabel, priceLabel, summaryOf, isOrderable, NOT_ORDERABLE_BY_DEFAULT,
  };

  // Starting prices are worked out once the app has its data, and again
  // after each sync (invoices may have arrived). Never holds anything up.
  if (!window.IS_TEST) {
    window.addEventListener('load', () => { setTimeout(() => { refreshPrices(); }, 1500); });
    document.addEventListener('scope-sync-state', () => { if (!stored()) refreshPrices(); });
  }
})();
