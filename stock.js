// ---------------------------------------------------------------------------
// stock.js - chemical stock (v230): what is on the shelf, worked out.
//
// WHY. Tal, 15 Dec 2026, step 2 of the launch plan: "chemical stock". His
// to-do list (item 1.2): "stock deducted when a product is used on a job,
// low-stock list, safety data sheet + label stored per product, stock on
// quotes".
//
// WORKED OUT, NEVER COUNTED DOWN. For each product the owner tracks:
//   on hand = the latest stock count (or nothing, from when tracking began)
//           + deliveries since that count
//           - what the treatment reports since then say was used
// "Used" is read off the same applied product rows the chemical register
// lists (chem-register.js), dated by the report's service date: the
// concentrate for a diluted product, the amount applied for a gel, bait or
// dust. Nothing is stored when a job uses stock, so:
//   - editing, amending or deleting a report puts the stock back by itself;
//   - two phones can never take the same job off twice;
//   - work done with no signal counts as soon as it syncs.
// A proposal's products ("productsProposed") were never applied, and are
// never counted (the register leaves them out, and so does this). A signed
// report is only read: stock never changes a report.
//
// UNITS. mL and L, g and kg, and "each" (stations, cartridges, cans). An
// amount whose unit can't be turned into the product's (grams on a product
// kept in litres, "2 tubes", "14 stations") is listed as NOT COUNTED with
// its job, never guessed.
//
// RECORDS (one IndexedDB store, `stock`; one table, chemical_stock, 074):
//   kind 'product'  { productKey, productName, unit, details: { lowLevel,
//                     supplier, packSize, sdsUrl, labelUrl, apvma } }
//   kind 'delivery' { productKey, productName, amount, unit, onDate,
//                     details: { batch, expiry, note } }
//   kind 'count'    { productKey, productName, amount, unit, onDate,
//                     details: { note } }
// each with createdByEmail, createdAt, updatedAt, removedAt, removedByEmail.
// Nothing is ever deleted: a record taken back is marked removed, and Undo
// clears the mark. The owner (an admin) records; everyone can see.
//
// EXPOSES  window.Stock. For quotes (builder Q, "stock on quotes"; quotes
//          never move stock): tracked(), onHand(productKey or name),
//          onHandText(...), sdsFor(...), labelFor(...), listForPicker(),
//          keyFor(name), ready(). The rest is for stock-ui.js and the suite.
// DEPENDS  DB (getStock, saveStock, getAllReports, getJobs), ChemRegister,
//          PestProducts; Sync for who is signed in.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const DAY = 86400000;

  // ---------- Units ----------
  const UNITS = {
    mL: { dim: 'volume', factor: 1 },
    L: { dim: 'volume', factor: 1000 },
    g: { dim: 'mass', factor: 1 },
    kg: { dim: 'mass', factor: 1000 },
    each: { dim: 'each', factor: 1 },
  };
  // The units a product can be kept in, as the owner reads them.
  const STOCK_UNITS = [
    { unit: 'L', label: 'Litres (L)' },
    { unit: 'mL', label: 'Millilitres (mL)' },
    { unit: 'kg', label: 'Kilograms (kg)' },
    { unit: 'g', label: 'Grams (g)' },
    { unit: 'each', label: 'Each (stations, cartridges, cans)' },
  ];
  const UNIT_WORDS = [
    [/^(ml|mls|millilitres?|milliliters?)$/i, 'mL'],
    [/^(l|lt|lts|ltr|ltrs|litres?|liters?)$/i, 'L'],
    [/^(g|gm|gms|gr|grams?|grammes?)$/i, 'g'],
    [/^(kg|kgs|kilos?|kilograms?)$/i, 'kg'],
    [/^(each|ea|stations?|cartridges?|baits?|blocks?|tubes?|cans?|units?|sachets?|traps?|packs?|bottles?|containers?|canisters?)$/i, 'each'],
  ];
  const sameDim = (a, b) => !!UNITS[a] && !!UNITS[b] && UNITS[a].dim === UNITS[b].dim;

  // An amount as typed on a report or a record: { qty, unit } (unit null
  // for a bare number), or null when it is not one. "48 mL", "1.45 L",
  // "35 g", "1.4 kg across 14 stations", "6 cartridges", "1,000 mL".
  // A strength ("8 mL / L"), "2 x 30 g" and words are not amounts.
  function parseAmount(text) {
    const t = String(text == null ? '' : text).trim().replace(/(\d),(\d{3})\b/g, '$1$2');
    if (!t) return null;
    const m = t.match(/^(\d+(?:\.\d+)?|\.\d+)\s*([a-zA-Z]+)?(.*)$/);
    if (!m) return null;
    const qty = parseFloat(m[1]);
    if (!Number.isFinite(qty) || qty < 0) return null;
    let unit = null;
    if (m[2]) {
      const hit = UNIT_WORDS.find(([re]) => re.test(m[2]));
      if (!hit) return null;
      unit = hit[1];
    }
    const rest = m[3] || '';
    if (/^\s*(\/|per\b)/i.test(rest)) return null;
    if (!unit && /\S/.test(rest)) return null;
    return { qty, unit };
  }

  // A mixing strength as typed in a report's dilution rate: "8 mL / L",
  // "5 mL per litre", "60 mL/10 L". Not a gel's "0.5 g per spot".
  function looksLikeStrength(text) {
    return /\d\s*(ml|l|g)\b[^/]*(\/|\bper\b|\bin\b)\s*(\d+(\.\d+)?\s*)?(l|lt|ltrs?|litres?|liters?)\b/i.test(String(text || ''));
  }

  // A parsed amount in `toUnit`, or null when it can't be turned into it. A
  // bare number counts only for a product kept as "each".
  function convert(parsed, toUnit) {
    const to = UNITS[toUnit];
    if (!parsed || !to) return null;
    if (!parsed.unit) return to.dim === 'each' ? parsed.qty : null;
    const from = UNITS[parsed.unit];
    if (!from || from.dim !== to.dim) return null;
    return (parsed.qty * from.factor) / to.factor;
  }

  // "2.35 L", "0.072 L", "480 mL", "1.5 kg", "6". Never "-0". The number
  // and its unit stay on one line.
  function fmtQty(n, unit) {
    if (n == null || !Number.isFinite(n)) return '';
    const abs = Math.abs(n);
    let places = abs < 1 ? 3 : 2;
    if (unit === 'mL' || unit === 'g') places = abs >= 10 ? 0 : 1;
    if (unit === 'each') places = Number.isInteger(Math.round(abs * 10) / 10) ? 0 : 1;
    let s = String(Number(n.toFixed(places)));
    if (s === '-0') s = '0';
    s = s.replace(/^-/, '−');
    return unit === 'each' || !unit ? s : `${s}\u00a0${unit}`;
  }

  // How a product is found: its name in lower case, spaces tidied.
  const keyFor = (name) => String(name == null ? '' : name).trim().replace(/\s+/g, ' ').toLowerCase();

  // ---------- Dates ----------
  function dayMs(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN;
  }
  function isoDay(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  const startOfDay = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  function minutesOf(hhmm) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '').trim());
    if (!m) return null;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    return h < 24 && mi < 60 ? h * 60 + mi : null;
  }

  // When a delivery or count happened. Recorded on its own day: the moment
  // it was recorded. Dated another day: a count at the end of that day (it
  // is what was on the shelf then), a delivery at its start (on the shelf
  // that day).
  function recordAt(rec) {
    const day = dayMs(rec.onDate);
    const made = Number(rec.createdAt) || 0;
    if (!Number.isFinite(day)) return made;
    if (made && startOfDay(made) === day) return made;
    return rec.kind === 'count' ? day + DAY - 1 : day;
  }
  // When a job used it: the report's service day at its finish (else start)
  // time, else midday.
  function usageAt(row) {
    if (row.dayMs == null || !Number.isFinite(row.dayMs)) return null;
    const mins = minutesOf(row.finishTime) != null ? minutesOf(row.finishTime) : minutesOf(row.startTime);
    return row.dayMs + (mins != null ? mins : 12 * 60) * 60000;
  }

  // ---------- Links ----------
  const isWebLink = (s) => /^https?:\/\/[^\s/]+\.[^\s]+$/i.test(String(s || '').trim());
  // The label on the APVMA's register, from a registration number like
  // "64371/155666" (the product number is the first part).
  function apvmaLabelUrl(apvma) {
    const m = /^\s*(\d{4,6})\b/.exec(String(apvma || ''));
    return m ? `https://elabels.apvma.gov.au/${m[1]}ELBL.pdf` : '';
  }
  function catalogueEntry(name) {
    const k = keyFor(name);
    return (window.PEST_PRODUCTS || []).find((p) => keyFor(p.name) === k) || null;
  }

  // ---------- Records ----------
  const str = (v) => (v == null ? '' : String(v));
  // Every key, always, so two phones' copies compare field by field.
  function shape(r) {
    const amount = r.amount == null || r.amount === '' ? null : Number(r.amount);
    return {
      id: str(r.id),
      kind: r.kind,
      productKey: keyFor(r.productKey || r.productName),
      productName: str(r.productName).trim(),
      amount: Number.isFinite(amount) ? amount : null,
      unit: UNITS[r.unit] ? r.unit : '',
      onDate: /^\d{4}-\d{2}-\d{2}$/.test(str(r.onDate)) ? r.onDate : '',
      details: r.details && typeof r.details === 'object' && !Array.isArray(r.details) ? { ...r.details } : {},
      createdByEmail: str(r.createdByEmail).toLowerCase(),
      createdAt: Number(r.createdAt) || 0,
      updatedAt: Number(r.updatedAt) || 0,
      removedAt: r.removedAt ? Number(r.removedAt) : null,
      removedByEmail: str(r.removedByEmail).toLowerCase(),
    };
  }

  // The tracked products from the store's rows: per product, the settings
  // most recently saved among rows not removed, and when tracking began.
  function productsFrom(rows) {
    const byKey = new Map();
    for (const r of rows || []) {
      if (!r || r.kind !== 'product' || r.removedAt || !r.productKey) continue;
      const have = byKey.get(r.productKey);
      if (!have) { byKey.set(r.productKey, { row: r, since: Number(r.createdAt) || 0 }); continue; }
      if ((Number(r.updatedAt) || 0) > (Number(have.row.updatedAt) || 0)) have.row = r;
      have.since = Math.min(have.since || Infinity, Number(r.createdAt) || Infinity);
    }
    return byKey;
  }

  // ---------- The working out (pure) ----------
  // stockRows: the store; reports, jobs: as DB gives them. Reports whose job
  // is not on the phone (deleted, or waiting to be) are not counted.
  // Returns { products: [...], byKey, low: [...] }, each product:
  //   { key, name, unit, settings, since, onHand, low, negative, lastCount,
  //     startAt, delivered, used, deliveries, used rows, notCounted, records }
  function compute({ stockRows, reports, jobs }) {
    const rows = (stockRows || []).map(shape);
    const tracked = productsFrom(rows);
    const jobIds = new Set((jobs || []).map((j) => j && j.id));
    const CR = window.ChemRegister;
    const reg = CR ? CR.build({ reports: (reports || []).filter((r) => r && jobIds.has(r.jobId)), jobs }) : [];
    const P = window.PestProducts;
    const usageByKey = new Map();
    for (const row of reg) {
      const key = keyFor(row.productName);
      if (!tracked.has(key)) continue;
      if (!usageByKey.has(key)) usageByKey.set(key, []);
      usageByKey.get(key).push(row);
    }
    const products = [];
    for (const [key, t] of tracked) {
      const s = t.row;
      const unit = UNITS[s.unit] ? s.unit : 'L';
      const settings = { ...s.details };
      const mine = rows.filter((r) => r.productKey === key && (r.kind === 'delivery' || r.kind === 'count'));
      const live = mine.filter((r) => !r.removedAt).map((r) => {
        const qty = convert({ qty: r.amount, unit: r.unit || null }, unit);
        return { rec: r, at: recordAt(r), qty };
      });
      const counts = live.filter((x) => x.rec.kind === 'count' && x.qty != null)
        .sort((a, b) => (b.at - a.at) || (b.rec.createdAt - a.rec.createdAt));
      const lastCount = counts[0] || null;
      const deliveriesAll = live.filter((x) => x.rec.kind === 'delivery');
      // No count yet: from when tracking began, or the first delivery if
      // that was dated earlier.
      const firstDelivery = deliveriesAll.reduce((m, x) => Math.min(m, x.at), Infinity);
      const startAt = lastCount ? lastCount.at : Math.min(t.since || Date.now(), firstDelivery);
      const deliveries = deliveriesAll.filter((x) => (lastCount ? x.at > startAt : true));
      const used = [];
      for (const row of usageByKey.get(key) || []) {
        const at = usageAt(row);
        if (at == null) {
          used.push(usedRow(row, null, null, 'The report has no service date'));
          continue;
        }
        if (at <= startAt) continue;
        // Diluted (only the concentrate figure counts) when the catalogue
        // says so, matched the way stock matches (any case or spacing), or
        // the row carries a strength ("8 mL / L"). A product not on the
        // catalogue kept in litres or mL is never counted from its mix: the
        // mix is mostly water (review R1-3, R3-1).
        const entry = catalogueEntry(row.productName);
        const diluted = (entry ? entry.form === 'concentrate' : !!(P && P.needsConcentrate && P.needsConcentrate(row.productName)))
          || looksLikeStrength(row.dilutionRate)
          || (!entry && UNITS[unit].dim === 'volume');
        let text = row.concentrateUsed;
        let reason = '';
        // A report not signed yet with no amount on it at all: the product was
        // only picked so far. Listed as still being filled in, not as an
        // amount that could not be counted (v230 review R2-6).
        if (!row.signed && !str(row.concentrateUsed).trim() && !str(row.totalApplied).trim()) {
          used.push({ ...usedRow(row, at, null, 'Still being filled in'), pending: true });
          continue;
        }
        if (!text) {
          if (diluted) reason = 'No concentrate amount on the report';
          else if (/\bmix\b/i.test(row.totalApplied)) reason = 'Only the mix is on the report, not the product';
          else text = row.totalApplied;
        }
        let qty = null;
        if (text) {
          const parsed = parseAmount(text);
          qty = convert(parsed, unit);
          if (qty == null) {
            reason = parsed
              ? `${text.trim()} can't be counted in ${unitWords(unit)}`
              : `"${text.trim()}" is not an amount Scope can read`;
          }
        } else if (!reason) {
          reason = 'No amount on the report';
        }
        used.push(usedRow(row, at, qty, reason, text));
      }
      used.sort((a, b) => (b.at || 0) - (a.at || 0));
      const deliveredQty = deliveries.reduce((sum, x) => sum + (x.qty || 0), 0);
      const usedQty = used.reduce((sum, u) => sum + (u.qty || 0), 0);
      const onHand = (lastCount ? lastCount.qty : 0) + deliveredQty - usedQty;
      const lowLevel = Number(settings.lowLevel);
      const hasLow = settings.lowLevel !== '' && settings.lowLevel != null && Number.isFinite(lowLevel) && lowLevel > 0;
      const negative = onHand < -1e-9;
      products.push({
        key,
        name: s.productName || key,
        unit,
        settings,
        lowLevel: hasLow ? lowLevel : null,
        since: t.since,
        startAt,
        onHand: Math.abs(onHand) < 1e-9 ? 0 : onHand,
        low: (hasLow && onHand <= lowLevel + 1e-9) || negative,
        negative,
        lastCount: lastCount ? { ...lastCount.rec, qty: lastCount.qty, at: lastCount.at } : null,
        delivered: deliveredQty,
        deliveries: deliveries.map((x) => ({ ...x.rec, qty: x.qty, at: x.at })),
        // Records in this product's history that can't be counted in its
        // unit (the unit was changed after they were made).
        unreadable: live.filter((x) => x.qty == null).map((x) => x.rec),
        used: usedQty,
        usedRows: used,
        notCounted: used.filter((u) => u.qty == null && !u.pending).length,
        records: mine.slice().sort((a, b) => (recordAt(b) - recordAt(a)) || (b.createdAt - a.createdAt)),
      });
    }
    products.sort((a, b) => a.name.localeCompare(b.name));
    const byKey = new Map(products.map((p) => [p.key, p]));
    const low = products.filter((p) => p.low);
    return { products, byKey, low };
  }

  function usedRow(row, at, qty, reason, text) {
    return {
      jobId: row.jobId,
      at,
      date: row.date || '',
      address: row.propertyAddress || '',
      amountText: str(text || row.concentrateUsed || row.totalApplied).trim(),
      qty,
      reason: qty == null ? reason : '',
      signed: !!row.signed,
    };
  }
  const unitWords = (u) => ({ mL: 'mL', L: 'litres', g: 'grams', kg: 'kilograms', each: 'single items' }[u] || u);

  // ---------- Kept, worked out once per change ----------
  let snap = { products: [], byKey: new Map(), low: [] };
  let snapStamp = '';
  let snapAt = 0;
  let computing = null;
  let loaded = false;
  const writes = (s) => (window.DB && typeof window.DB.writeCount === 'function' ? window.DB.writeCount(s) : 0);
  const stampNow = () => `${writes('stock')}|${writes('reports')}|${writes('jobs')}`;

  // Reads the store and the reports again and works it all out; at once
  // when nothing was written since the last time (and that was within a
  // minute: another window may have written). Says "scope-stock" when
  // anything a screen shows could have changed.
  async function refresh(opts) {
    const force = !!(opts && opts.force);
    if (!force && loaded && snapStamp === stampNow() && Date.now() - snapAt < 60000) return snap;
    if (computing) return computing;
    computing = (async () => {
      try {
        const stamp = stampNow();
        const [stockRows, reports, jobs] = await Promise.all([
          window.DB.getStock ? window.DB.getStock() : [],
          window.DB.getAllReports(),
          window.DB.getJobs(),
        ]);
        const before = describe(snap);
        snap = compute({ stockRows, reports, jobs });
        snapStamp = stamp;
        snapAt = Date.now();
        loaded = true;
        if (describe(snap) !== before) {
          try { document.dispatchEvent(new Event('scope-stock')); } catch (e) { /* not a page */ }
        }
        return snap;
      } finally {
        computing = null;
      }
    })();
    return computing;
  }
  const describe = (s) => s.products.map((p) => `${p.key}:${p.onHand.toFixed(4)}:${p.low ? 1 : 0}:${p.notCounted}:${JSON.stringify(p.settings)}`).join('|');
  const ready = () => (loaded ? Promise.resolve(snap) : refresh());

  // ---------- The API (from what was last worked out) ----------
  const findP = (keyOrName) => snap.byKey.get(keyFor(keyOrName)) || null;
  const pub = (p) => ({
    key: p.key,
    name: p.name,
    unit: p.unit,
    onHand: p.onHand,
    onHandText: fmtQty(p.onHand, p.unit),
    lowLevel: p.lowLevel,
    low: p.low,
    sdsUrl: p.settings.sdsUrl || '',
    labelUrl: p.settings.labelUrl || '',
    apvmaLabelUrl: apvmaLabelUrl(p.settings.apvma),
  });
  const tracked = () => snap.products.map(pub);
  const onHand = (k) => { const p = findP(k); return p ? p.onHand : null; };
  const onHandText = (k) => { const p = findP(k); return p ? fmtQty(p.onHand, p.unit) : ''; };
  const sdsFor = (k) => { const p = findP(k); return (p && p.settings.sdsUrl) || ''; };
  const labelFor = (k) => { const p = findP(k); return p ? (p.settings.labelUrl || apvmaLabelUrl(p.settings.apvma)) : ''; };
  const lowList = () => snap.low.map(pub);
  const lowCount = () => snap.low.length;
  const snapshot = () => snap;
  // For a quote line's product pick: the tracked products first (with what
  // is on hand), then the rest of the catalogue. Quotes never move stock.
  function listForPicker() {
    const out = tracked().map((p) => ({ ...p, tracked: true, active: (catalogueEntry(p.name) || {}).active || '' }));
    const have = new Set(out.map((p) => p.key));
    for (const c of window.PEST_PRODUCTS || []) {
      const key = keyFor(c.name);
      if (have.has(key)) continue;
      have.add(key);
      out.push({ key, name: c.name, active: c.active || '', tracked: false, unit: '', onHand: null, onHandText: '', low: false, sdsUrl: '', labelUrl: '', apvmaLabelUrl: apvmaLabelUrl(c.apvma) });
    }
    return out;
  }

  // ---------- Who ----------
  const lower = (s) => String(s || '').trim().toLowerCase();
  function currentEmail() {
    const u = window.Sync && window.Sync.currentUser ? window.Sync.currentUser() : null;
    if (u && u.email) return lower(u.email);
    if (window.Unavailability && window.Unavailability.currentEmail) return lower(window.Unavailability.currentEmail());
    return '';
  }
  // The owner records; a technician sees. The demo and a page with no
  // sign-in (the suite) are the owner. The server holds the real line (074).
  // Every check goes through the published one, so the screens and the
  // module always agree on who may record.
  const allowed = () => (window.Stock && window.Stock.canRecord ? window.Stock.canRecord() : canRecord());
  function canRecord() {
    if (window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub()) return false;
    if (window.IS_DEMO) return true;
    if (!window.Sync || typeof window.Sync.isAdmin !== 'function') return true;
    return !!window.Sync.isAdmin();
  }
  // Whether the server keeps them yet: true, false (no table yet: kept on
  // this phone), or null (not asked yet). The demo keeps them on the phone
  // by design, and says so elsewhere.
  function serverReady() {
    if (window.IS_DEMO || window.IS_TEST) return true;
    if (window.Sync && typeof window.Sync.stockReady === 'function') return window.Sync.stockReady();
    return null;
  }

  // ---------- Recording ----------
  const uid = () => (window.DB && window.DB.uid ? window.DB.uid() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`);
  function need(cond, message) { if (!cond) throw new Error(message); }
  function cleanNumber(v) {
    if (v === '' || v == null) return null;
    const n = Number(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : NaN;
  }
  function cleanSettings(d) {
    const out = {};
    const low = cleanNumber(d.lowLevel);
    need(!Number.isNaN(low) && (low == null || low >= 0), 'The low-stock level has to be a number, like 2.');
    if (low != null) out.lowLevel = low;
    const pack = cleanNumber(d.packSize);
    need(!Number.isNaN(pack) && (pack == null || pack > 0), 'The pack size has to be a number, like 5.');
    if (pack != null) out.packSize = pack;
    const supplier = str(d.supplier).trim().slice(0, 120);
    if (supplier) out.supplier = supplier;
    for (const k of ['sdsUrl', 'labelUrl']) {
      const v = str(d[k]).trim();
      need(!v || isWebLink(v), 'Paste the whole web address, starting with https://');
      if (v) out[k] = v.slice(0, 600);
    }
    const apvma = str(d.apvma).trim().slice(0, 40);
    if (apvma) out.apvma = apvma;
    return out;
  }

  async function allRows() { return ((window.DB.getStock ? await window.DB.getStock() : []) || []).map(shape); }

  // Starts tracking a product (or takes up one tracked before). `startCount`,
  // when given, records what is on the shelf now as its first count.
  async function track({ name, unit, startCount, ...settings }) {
    need(allowed(), 'Only the owner can change the stock.');
    const productName = str(name).trim().replace(/\s+/g, ' ');
    need(productName, 'Choose a product.');
    need(UNITS[unit], 'Choose how it is measured.');
    const key = keyFor(productName);
    const details = cleanSettings(settings);
    const cat = catalogueEntry(productName);
    if (!details.apvma && cat && cat.apvma) details.apvma = cat.apvma;
    const start = cleanNumber(startCount);
    need(!Number.isNaN(start) && (start == null || start >= 0), 'What you have now has to be a number, like 4.5.');
    const rows = await allRows();
    const old = rows.filter((r) => r.kind === 'product' && r.productKey === key)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    need(!old || old.removedAt, `${productName} is already tracked.`);
    const now = Date.now();
    const rec = old
      ? { ...old, productName, unit, details, removedAt: null, removedByEmail: '' }
      : shape({ id: uid(), kind: 'product', productKey: key, productName, unit, details, createdByEmail: currentEmail(), createdAt: now, updatedAt: now });
    const saved = await window.DB.saveStock(rec);
    if (start != null) await addRecord({ kind: 'count', key, amount: start, unit, onDate: isoDay(now) });
    await refresh({ force: true });
    return saved;
  }

  async function updateProduct(key, changes) {
    need(allowed(), 'Only the owner can change the stock.');
    const rows = await allRows();
    const k = keyFor(key);
    const cur = rows.filter((r) => r.kind === 'product' && r.productKey === k && !r.removedAt)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    need(cur, 'That product is not tracked.');
    const unit = changes.unit || cur.unit;
    need(UNITS[unit], 'Choose how it is measured.');
    // Records already made stay readable: litres to mL, kilograms to grams,
    // never litres to grams.
    const hasRecords = rows.some((r) => r.productKey === k && r.kind !== 'product' && !r.removedAt);
    need(!hasRecords || sameDim(unit, cur.unit), `It already has deliveries or counts in ${cur.unit}, so it can only change to ${UNITS[cur.unit].dim === 'volume' ? 'L or mL' : UNITS[cur.unit].dim === 'mass' ? 'kg or g' : 'each'}.`);
    const details = cleanSettings({ ...cur.details, ...changes });
    const saved = await window.DB.saveStock({ ...cur, unit, details });
    await refresh({ force: true });
    return saved;
  }

  // Stops tracking: the product's row is marked removed. Its deliveries and
  // counts stay, so tracking it again picks up where it was.
  async function stopTracking(key) {
    need(allowed(), 'Only the owner can change the stock.');
    const k = keyFor(key);
    const rows = (await allRows()).filter((r) => r.kind === 'product' && r.productKey === k && !r.removedAt);
    for (const r of rows) await window.DB.saveStock({ ...r, removedAt: Date.now(), removedByEmail: currentEmail() });
    await refresh({ force: true });
    return rows.length;
  }

  // A delivery or a count. `amount` in `unit` (any unit of the product's
  // kind: 500 mL into a product kept in litres).
  async function addRecord({ kind, key, amount, unit, onDate, batch, expiry, note }) {
    need(allowed(), 'Only the owner can record stock.');
    need(kind === 'delivery' || kind === 'count', 'Choose a delivery or a count.');
    const k = keyFor(key);
    const product = (await allRows()).filter((r) => r.kind === 'product' && r.productKey === k && !r.removedAt)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    need(product, 'That product is not tracked.');
    const n = cleanNumber(amount);
    need(n != null && !Number.isNaN(n), kind === 'count' ? 'Type how much you counted, like 4.5.' : 'Type how much came in, like 5.');
    need(n >= 0 && n <= 1e9, 'The amount has to be 0 or more.');
    need(kind === 'count' || n > 0, 'A delivery has to be more than 0.');
    const u = unit || product.unit;
    need(sameDim(u, product.unit), `${product.productName} is kept in ${product.unit}: use ${UNITS[product.unit].dim === 'volume' ? 'L or mL' : UNITS[product.unit].dim === 'mass' ? 'kg or g' : 'each'}.`);
    const today = isoDay(Date.now());
    const day = /^\d{4}-\d{2}-\d{2}$/.test(str(onDate)) ? onDate : today;
    need(day <= today, 'The date can\'t be in the future.');
    const details = {};
    if (str(batch).trim()) details.batch = str(batch).trim().slice(0, 60);
    if (/^\d{4}-\d{2}-\d{2}$/.test(str(expiry))) details.expiry = expiry;
    if (str(note).trim()) details.note = str(note).trim().slice(0, 300);
    const now = Date.now();
    const rec = shape({
      id: uid(), kind, productKey: k, productName: product.productName, amount: n, unit: u, onDate: day, details,
      createdByEmail: currentEmail(), createdAt: now, updatedAt: now,
    });
    const saved = await window.DB.saveStock(rec);
    await refresh({ force: true });
    return saved;
  }

  // Who may take a record back: whoever made it (the owner's own mistakes).
  function canRemove(rec) {
    if (!allowed() || !rec || rec.kind === 'product') return false;
    const me = currentEmail();
    return !rec.createdByEmail || !me || rec.createdByEmail === me;
  }
  async function setRemoved(id, removed) {
    const rec = (await allRows()).find((r) => r.id === id);
    need(rec && rec.kind !== 'product', 'That record is not here.');
    need(canRemove(rec), 'Only whoever made a record can take it back.');
    const saved = await window.DB.saveStock(removed
      ? { ...rec, removedAt: Date.now(), removedByEmail: currentEmail() }
      : { ...rec, removedAt: null, removedByEmail: '' });
    await refresh({ force: true });
    return saved;
  }
  const removeRecord = (id) => setRemoved(id, true);
  const undoRemove = (id) => setRemoved(id, false);

  // Products to pick from when starting to track one: the catalogue, and
  // any other product named on this business's reports, not yet tracked.
  async function productChoices() {
    const have = new Set(snap.products.map((p) => p.key));
    const out = new Map();
    for (const p of window.PEST_PRODUCTS || []) {
      const k = keyFor(p.name);
      if (!have.has(k)) out.set(k, { name: p.name, active: p.active || '', form: p.form || '', apvma: p.apvma || '' });
    }
    try {
      const CR = window.ChemRegister;
      const reports = await window.DB.getAllReports();
      for (const r of reports) {
        if (!CR) break;
        for (const [, list] of CR.appliedProductLists(r)) {
          for (const p of list) {
            const k = keyFor(p.productName);
            if (k && !have.has(k) && !out.has(k)) out.set(k, { name: String(p.productName).trim(), active: p.activeConstituent || '', form: '', apvma: '' });
          }
        }
      }
    } catch (e) { /* the catalogue alone */ }
    return Array.from(out.values()).sort((a, b) => a.name.localeCompare(b.name));
  }
  // The unit a product is most likely kept in, from its form.
  function suggestedUnit(name) {
    const c = catalogueEntry(name);
    if (!c) return 'L';
    if (c.form === 'concentrate') return 'L';
    if (c.form === 'gel' || c.form === 'dust') return 'g';
    if (c.form === 'rodenticide') return 'kg';
    if (c.form === 'aerosol') return 'each';
    if (c.form === 'bait') return /termite|always active/i.test(c.name) ? 'each' : 'g';
    if (c.form === 'foam') return 'each';
    return 'L';
  }

  // ---------- Demo (v230): three products, one running low ----------
  // Usage comes from the demo's own reports (Temprid 75 on two jobs, the
  // gel on one); Termidor HE is also on an action plan's proposal, which is
  // not counted. Only on the demo, only into an empty store.
  async function seedDemo() {
    if (!window.IS_DEMO || !window.DB || !window.DB.getStock) return false;
    if ((await window.DB.getStock()).length) return false;
    const owner = 'sam@samplepest.example';
    const at = (daysAgo, hour) => { const d = new Date(); d.setDate(d.getDate() - daysAgo); d.setHours(hour, 0, 0, 0); return d.getTime(); };
    const put = (r) => window.DB.putStockRaw(shape({ id: uid(), createdByEmail: owner, updatedAt: r.createdAt, ...r }));
    const product = (name, unit, details, daysAgo) => put({ kind: 'product', productName: name, unit, details, createdAt: at(daysAgo, 8) });
    const rec = (kind, name, amount, unit, daysAgo, details) => put({ kind, productName: name, amount, unit, onDate: isoDay(at(daysAgo, 8)), details: details || {}, createdAt: at(daysAgo, 17) });
    await product('Temprid 75', 'L', { lowLevel: 1, supplier: 'Globe Pest Solutions', packSize: 1, apvma: '64371/155666' }, 40);
    await product('Maxforce Gold Cockroach Gel', 'g', { lowLevel: 120, supplier: 'Globe Pest Solutions', packSize: 30 }, 40);
    await product('Termidor HE Residual Termiticide', 'L', { lowLevel: 2, supplier: 'Globe Pest Solutions', packSize: 5, apvma: '80820/146381' }, 40);
    await rec('count', 'Temprid 75', 1.5, 'L', 30);
    await rec('delivery', 'Temprid 75', 1, 'L', 20, { batch: 'TP-2026-0418' });
    await rec('count', 'Maxforce Gold Cockroach Gel', 150, 'g', 30);
    await rec('count', 'Termidor HE Residual Termiticide', 3, 'L', 30);
    await rec('delivery', 'Termidor HE Residual Termiticide', 5, 'L', 25, { batch: 'TD-2026-0912', expiry: isoDay(at(-700, 8)) });
    await refresh({ force: true });
    return true;
  }

  // Kept current: after each sync, and once the app has started.
  let soon = null;
  const later = () => { clearTimeout(soon); soon = setTimeout(() => { refresh().catch(() => {}); }, 400); };
  document.addEventListener('scope-sync-state', later);
  document.addEventListener('scope-stock-synced', () => { snapStamp = ''; later(); });
  window.addEventListener('load', () => {
    setTimeout(async () => {
      try { if (window.IS_DEMO) await seedDemo(); } catch (e) { console.warn('[stock] demo stock not added:', e); }
      later();
    }, window.IS_DEMO ? 1500 : 800);
  });

  window.Stock = {
    UNITS, STOCK_UNITS, keyFor, parseAmount, convert, fmtQty, sameDim, apvmaLabelUrl, isWebLink, recordAt, usageAt,
    compute, refresh, ready, snapshot,
    tracked, onHand, onHandText, sdsFor, labelFor, lowList, lowCount, listForPicker,
    currentEmail, canRecord, canRemove, serverReady,
    track, updateProduct, stopTracking, addRecord, removeRecord, undoRemove, productChoices, suggestedUnit,
    seedDemo, isoDay, dayMs,
  };
})();
