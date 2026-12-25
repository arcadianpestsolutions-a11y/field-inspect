// ---------------------------------------------------------------------------
// client-orders.js - inspections agents order from their client page (v240).
//
// WHY       Tal's list, item 2.5: "Agent / property manager ordering page: an
//           agent orders a pre-purchase inspection for any of their
//           locations" ("agents are repeat buyers"). The agent's side is the
//           client page (portal.html?c=, the client-portal function's POST,
//           supabase/functions/_shared/client-orders.js). This is the
//           office's side.
// WHAT      An order is something to accept, never a booking. The owner sees
//           waiting orders as an "Orders" card at the top of Home (phone and
//           PC) and in What's new. "Book it" opens New Job filled in (the
//           agent as the client, the address, the service, the days that
//           suit and how to get in in the notes); saving that job marks the
//           order booked, with the job (app.js createJobFromForm). Nothing
//           is booked or sent until a person saves the job, and any
//           confirmation to the agent is the usual booking question after
//           saving. "Decline" asks for a short reason, which the agent sees
//           on their page. A new address the agent typed is offered as a new
//           location for them by New Job itself (v227), ticked, never forced.
// WHO       The owner only (admin), as quotes and client pages. A technician
//           and a subcontractor see none, and the server's rules say the
//           same (migration 081). Rows of another business are never kept.
// SWITCH    Per client page, on the client's card (client-page-link.js):
//           "Let them order inspections from this page". Off until ticked.
//           Which services can be ordered: each service's own tick in
//           Settings > Services (services.js `orderable`; unset, its timber
//           pest inspections).
// SIGNAL    Orders are read after each sync (sync.js) and kept on the phone
//           (localStorage, per login) so the card shows with no signal. Book
//           it and Decline work with no signal: the answer is kept and sent
//           at the next sync. An order answered on another device first is
//           said in words, once.
// STORED    public.client_orders (migration 081). The phone keeps only the
//           waiting ones.
// EXPOSES   window.ClientOrders = { sync, pull, flush, all, waiting, find,
//           book, bookedAs, decline, card, renderHome, show, notesFor,
//           accessWords, isOwner, TABLE, _useClient, _reset, _seed, seedDemo }
// DEPENDS   DB (clients), Org (business id), Sync (who is signed in),
//           Subcontractor, Common (toast, askPrompt), Dialog (tap guard),
//           app.js openNewJobForOrder.
// v241      A time the agent picked (Settings > Online booking, migration
//           082) shows on the order ("Asked for Tue 23 Dec, 9am"); Book it
//           fills New Job's day and time with it, with who was free then on
//           "Who is doing it?", and says so if something has been booked
//           over it or it has been blocked out since (takenWhy). It is a
//           request: nothing is held, and saving still asks about a clash.
// TESTS     tests/run-tests.js - "(v240 agent ordering ...)", "(v241 online
//           booking ...)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.ClientOrders) return;

  const TABLE = 'client_orders';
  const COLS = 'id, org_id, client_id, site_id, address, unit, new_address, service_id, service_name, from_day, to_day, access, tenant_name, tenant_phone, notes, ordered_by, ordered_phone, created_at, status, booked_job_id, decline_reason, requested_at, requested_tech';
  // v241: before migration 082 the two time columns are not there; the
  // orders are read without them (and have no time asked for).
  const COLS_BEFORE_082 = COLS.replace(', requested_at, requested_tech', '');
  const MAX_REASON = 300;
  const KEY_BASE = 'scope.client-orders.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  // How the agent said we get in, in the office's words.
  const ACCESS_WORDS = {
    keys: 'Keys: pick up from the agent\'s office',
    tenant: 'The tenant will let you in',
    vacant: 'Vacant: keys from the agent\'s office',
  };

  const lower = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const toast = (m) => (window.Common && window.Common.toast ? window.Common.toast(m) : null);
  const isSub = () => !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());

  // ---------- who ----------
  let testClient = null;
  const memoryMode = () => !testClient && !!(window.IS_DEMO || window.IS_TEST);
  const client = () => testClient || (memoryMode() ? null : (window.supabaseClient || null));
  // The owner: never a subcontractor; the demo is the owner; signed in, an
  // admin (as client-page-link.js mayUse).
  function isOwner() {
    if (isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (!S || typeof S.isAdmin !== 'function') return !!window.IS_TEST;
    try { return !!S.isAdmin(); } catch (e) { return false; }
  }
  function me() {
    try {
      const u = window.Sync && typeof window.Sync.currentUser === 'function' ? window.Sync.currentUser() : null;
      return u && u.email ? lower(u.email) : '';
    } catch (e) { return ''; }
  }
  function orgId() {
    try { return window.Org && typeof window.Org.get === 'function' ? String((window.Org.get() || {}).id || '') : ''; } catch (e) { return ''; }
  }

  // ---------- kept on the phone ----------
  const keyNow = () => `${KEY_BASE}:${me() || 'me'}`;
  function list() {
    try {
      const v = JSON.parse(localStorage.getItem(keyNow()) || '[]');
      return Array.isArray(v) ? v.filter((o) => o && typeof o === 'object' && o.id) : [];
    } catch (e) { return []; }
  }
  function save(arr) {
    try { localStorage.setItem(keyNow(), JSON.stringify(arr.slice(0, 300))); } catch (e) { /* this visit only */ }
  }
  function emit() { document.dispatchEvent(new CustomEvent('scope-client-orders')); }

  const all = () => list().map((o) => ({ ...o }));
  const find = (id) => list().find((o) => o.id === id) || null;
  const waiting = () => (isOwner() ? list().filter((o) => o.status === 'waiting').sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)) : []);

  const s = (v, n) => String(v == null ? '' : v).slice(0, n);
  function fromRow(r) {
    return {
      id: s(r.id, 80),
      orgId: s(r.org_id, 80),
      clientId: s(r.client_id, 80),
      siteId: s(r.site_id, 80),
      address: s(r.address, 300),
      unit: s(r.unit, 40),
      newAddress: r.new_address === true,
      serviceId: s(r.service_id, 60),
      serviceName: s(r.service_name, 120),
      fromDay: /^\d{4}-\d{2}-\d{2}$/.test(String(r.from_day || '')) ? r.from_day : '',
      toDay: /^\d{4}-\d{2}-\d{2}$/.test(String(r.to_day || '')) ? r.to_day : '',
      access: Object.prototype.hasOwnProperty.call(ACCESS_WORDS, r.access) ? r.access : '',
      tenantName: s(r.tenant_name, 80),
      tenantPhone: s(r.tenant_phone, 30),
      notes: s(r.notes, 500),
      orderedBy: s(r.ordered_by, 80),
      orderedPhone: s(r.ordered_phone, 30),
      createdAt: Number(r.created_at) || 0,
      status: ['waiting', 'booked', 'declined'].includes(r.status) ? r.status : 'waiting',
      bookedJobId: s(r.booked_job_id, 80),
      declineReason: s(r.decline_reason, MAX_REASON),
      // v241: the time they asked for (null: none), and who was free then.
      requestedAt: Number(r.requested_at) > 0 ? Number(r.requested_at) : null,
      requestedTech: lower(s(r.requested_tech, 320)),
    };
  }

  // ---------- words ----------
  const placeOf = (o) => (o.unit ? `${o.unit}, ${o.address}` : o.address);
  function dayWords(day) {
    const d = new Date(`${day}T00:00:00`);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
  }
  // v240 verifier: the same words as the agent's own page (portal.html
  // orderDaysWords): "Suits from", "Suits until", "Suits ... to ...".
  function daysWords(o) {
    if (o.fromDay && o.toDay) return o.fromDay === o.toDay ? `Suits ${dayWords(o.fromDay)}` : `Suits ${dayWords(o.fromDay)} to ${dayWords(o.toDay)}`;
    if (o.fromDay) return `Suits from ${dayWords(o.fromDay)}`;
    if (o.toDay) return `Suits until ${dayWords(o.toDay)}`;
    return 'Any day suits';
  }
  // v241: "Tue 23 Dec, 9am" / "Tue 23 Dec, 1:30pm", on this device's clock.
  function whenWords(ms) {
    const d = new Date(Number(ms));
    if (!ms || Number.isNaN(d.getTime())) return '';
    const day = d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
    const h = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12;
    return `${day}, ${h}${d.getMinutes() ? `:${String(d.getMinutes()).padStart(2, '0')}` : ''}${d.getHours() < 12 ? 'am' : 'pm'}`;
  }
  // The order's "when": the time they asked for, else the days that suit.
  const whenOf = (o) => (o.requestedAt ? `Asked for ${whenWords(o.requestedAt)}` : daysWords(o));
  function accessWords(o) {
    const base = ACCESS_WORDS[o.access] || '';
    if (o.access !== 'tenant') return base;
    const who = [o.tenantName, o.tenantPhone].filter(Boolean).join(', ');
    return who ? `${base}: ${who}` : base;
  }
  function agoWords(ts) {
    if (!ts) return '';
    const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
    if (mins < 2) return 'just now';
    if (mins < 60) return `${mins} minutes ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
    const days = Math.round(hours / 24);
    return `${days} day${days === 1 ? '' : 's'} ago`;
  }
  const clientNameOf = (o) => o.clientName || 'A client';

  // The job's notes, from the order: who ordered it, the days, how to get in
  // and the agent's notes. New Job keeps 1000 characters.
  function notesFor(o) {
    const who = [o.orderedBy, o.orderedPhone].filter(Boolean).join(', ');
    const lines = [`Ordered on their client page${who ? ` by ${who}` : ''}.`,
      o.requestedAt ? `They asked for ${whenWords(o.requestedAt)} (a request: confirm it with them).` : `${daysWords(o)}.`];
    const acc = accessWords(o);
    if (acc) lines.push(`${acc}.`);
    if (o.notes) lines.push(`Their notes: ${o.notes}`);
    return lines.join('\n').slice(0, 1000);
  }

  // ---------- the server ----------
  let missing = false;
  const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
  function kindOf(e) {
    const raw = String((e && (e.message || e.details)) || e || '');
    const code = String((e && e.code) || '');
    if (code === '42P01' || code === 'PGRST205' || /relation .*client_orders.* does not exist|could not find the table|schema cache/i.test(raw)) return 'missing';
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw)) return 'offline';
    return 'other';
  }
  async function namesFor(orders) {
    const D = window.DB;
    for (const o of orders) {
      if (o.clientName || !o.clientId || !D || !D.getClient) continue;
      try { const c = await D.getClient(o.clientId); if (c) o.clientName = String(c.name || '').slice(0, 120); } catch (e) { /* the card says "A client" */ }
    }
    return orders;
  }

  // Reads the business's waiting orders. Answers kept here and not sent yet
  // stay as they are until sent.
  async function pull() {
    if (!isOwner()) return false;
    const c = client();
    if (!c || offline()) return false;
    let res;
    try {
      res = await c.from(TABLE).select(COLS).eq('status', 'waiting').order('created_at', { ascending: false }).limit(200);
      // v241: a server without 082 yet: read as before.
      const e0 = res && res.error;
      if (e0 && (String(e0.code) === '42703' || /requested_(at|tech)/.test(String(e0.message || '')))) {
        res = await c.from(TABLE).select(COLS_BEFORE_082).eq('status', 'waiting').order('created_at', { ascending: false }).limit(200);
      }
    } catch (e) { return false; }
    const { data, error } = res || {};
    if (error) {
      if (kindOf(error) === 'missing') missing = true;
      else if (window.ErrorLog) window.ErrorLog.note(error, 'client orders: read');
      return false;
    }
    missing = false;
    const biz = orgId();
    const fresh = (Array.isArray(data) ? data : [])
      .filter((r) => r && r.id && (!biz || !r.org_id || String(r.org_id) === biz))
      .map(fromRow);
    const kept = list();
    const held = kept.filter((o) => o.pending);
    const heldIds = new Set(held.map((o) => o.id));
    const names = new Map(kept.map((o) => [o.id, o.clientName]));
    for (const o of fresh) if (names.get(o.id)) o.clientName = names.get(o.id);
    await namesFor(fresh);
    save(held.concat(fresh.filter((o) => !heldIds.has(o.id))));
    emit();
    return true;
  }

  // Sends the answers kept on this phone. An order already answered on
  // another device is said once and dropped.
  let flushing = null;
  function flush() {
    if (flushing) return flushing;
    flushing = flushOnce().finally(() => { flushing = null; });
    return flushing;
  }
  async function flushOnce() {
    // The demo and the test page have no cloud: an answer is settled here.
    if (memoryMode()) {
      if (!isOwner()) return false;
      const before = list();
      if (before.some((o) => o.pending)) { save(before.filter((o) => !o.pending)); emit(); }
      return true;
    }
    const c = client();
    if (!c || offline() || !isOwner()) return false;
    for (const o of list().filter((x) => x.pending)) {
      const p = o.pending;
      const patch = { status: p.status, booked_job_id: p.status === 'booked' ? p.jobId : '', decline_reason: p.status === 'declined' ? p.reason : '' };
      let res;
      try {
        res = await c.from(TABLE).update(patch).eq('id', o.id).eq('status', 'waiting').select('id, status, booked_job_id');
      } catch (e) { return false; }
      if (res && res.error) {
        const k = kindOf(res.error);
        if (k === 'offline') return false;
        if (k === 'missing') { missing = true; return false; }
      }
      let settled = !!(res && !res.error && Array.isArray(res.data) && res.data.length);
      if (!settled) {
        // Answered already: by this very answer (a retry), or another.
        // v240 review R1-1: the answer is dropped only once the server is
        // read and says so. A read that fails in any way (a lapsed login, a
        // server fault) keeps it, to be tried again at the next sync.
        let r;
        try {
          r = await c.from(TABLE).select('id, status, booked_job_id, decline_reason').eq('id', o.id).limit(1);
        } catch (e) { return false; }
        if (!r || r.error) {
          if (r && r.error && kindOf(r.error) === 'offline') return false;
          if (window.ErrorLog) window.ErrorLog.note((r && r.error) || (res && res.error) || new Error('order answer not checked'), 'client orders: answer check');
          continue;
        }
        const row = Array.isArray(r.data) ? r.data[0] : null;
        if (!row) {
          // Gone, or not this login's to see: said, so a job saved for it
          // is looked at.
          toast(p.status === 'booked'
            ? `The order for ${placeOf(o)} is no longer there. The job you saved for it is still in your list.`
            : `The order for ${placeOf(o)} is no longer there.`);
        } else if (row.status === 'waiting') {
          // Refused for another reason: kept, tried again next sync.
          if (window.ErrorLog) window.ErrorLog.note(res && res.error ? res.error : new Error('order answer not taken'), 'client orders: answer');
          continue;
        } else {
          const same = row.status === p.status && (p.status !== 'booked' || row.booked_job_id === p.jobId);
          if (!same) toast(elsewhereWords(o, row.status, p.status));
        }
        settled = true;
      }
      if (settled) save(list().filter((x) => x.id !== o.id));
    }
    emit();
    return true;
  }

  async function sync() {
    if (!isOwner()) return false;
    await flush();
    return pull();
  }

  // An order answered on another device first, in words. Booked here too:
  // the job saved here may be a second one.
  function elsewhereWords(o, theirs, ours) {
    const was = theirs === 'booked' ? 'booked' : 'declined';
    if (ours === 'booked') {
      return theirs === 'booked'
        ? `The order for ${placeOf(o)} was already booked on another device. Check it has not been booked twice.`
        : `The order for ${placeOf(o)} was already declined on another device. The job you saved for it is still in your list.`;
    }
    return `The order for ${placeOf(o)} was already ${was} on another device.`;
  }

  // ---------- answering ----------
  // v240 review R1-2: the order New Job was opened for by "Book it", kept
  // here so saving the job still marks it even if a sync took it off this
  // phone's list meanwhile (answered on another device).
  let opened = null;
  function answer(id, pending) {
    const arr = list();
    let o = arr.find((x) => x.id === id);
    if (!o && pending.status === 'booked' && opened && opened.id === id) {
      o = { ...opened };
      arr.unshift(o);
    }
    if (!o) return null;
    o.status = pending.status;
    o.pending = { ...pending, at: Date.now(), by: me() };
    if (pending.status === 'booked') o.bookedJobId = pending.jobId;
    else o.declineReason = pending.reason;
    save(arr);
    emit();
    return o;
  }

  // "Book it": a last look at the server (with signal), then New Job filled
  // in. Nothing is marked until the job is saved (bookedAs).
  async function book(id) {
    const o = find(id);
    if (!o || o.status !== 'waiting' || !isOwner()) return false;
    const c = client();
    if (c && !offline()) {
      try {
        const r = await c.from(TABLE).select('id, status').eq('id', id).limit(1);
        // Read: [] gone, [row] as it is now. Not read (no signal, an error):
        // New Job opens anyway, and the answer is checked when it is sent.
        const rows = r && !r.error && Array.isArray(r.data) ? r.data : null;
        const row = rows ? rows[0] : null;
        if (rows && !row) {
          save(list().filter((x) => x.id !== id));
          emit();
          toast('That order is no longer there.');
          return false;
        }
        if (row && row.status !== 'waiting') {
          save(list().filter((x) => x.id !== id));
          emit();
          toast(`That order was already ${row.status === 'booked' ? 'booked' : 'declined'} on another device.`);
          return false;
        }
      } catch (e) { /* no signal after all: New Job opens anyway */ }
    }
    if (typeof window.openNewJobForOrder !== 'function') return false;
    opened = { ...o };
    await window.openNewJobForOrder({ ...o });
    return true;
  }

  // Called by app.js once the job made from "Book it" is saved. Kept here
  // at once and sent without holding up the screen (v240 review R1-5): the
  // card says "Sending to their page when there is signal" meanwhile.
  function bookedAs(id, job) {
    if (!id || !job || !job.id) return false;
    const o = answer(id, { status: 'booked', jobId: String(job.id).slice(0, 80) });
    if (opened && opened.id === id) opened = null;
    if (!o) return false;
    flush().catch(() => { /* sent at the next sync */ });
    return true;
  }

  let asking = false;
  // Whether New Job is open for this order (Book it, not saved yet).
  const beingBooked = (id) => {
    try { return typeof window.newJobOrderId === 'function' && window.newJobOrderId() === id; } catch (e) { return false; }
  };
  async function decline(id) {
    const o = find(id);
    if (!o || o.status !== 'waiting' || !isOwner() || asking) return false;
    // v240 review R1-2: not while New Job is open for it.
    if (beingBooked(id)) { toast('New Job is open for this order. Save it or cancel it first.'); return false; }
    const ask = window.Common && window.Common.askPrompt;
    if (!ask) return false;
    asking = true;
    let reason = null;
    try {
      reason = await ask(`${clientNameOf(o)} will see this on their page, under the order for ${placeOf(o)}.`, '', {
        title: 'Decline this order?', okLabel: 'Decline order', cancelLabel: 'Keep it',
        placeholder: 'For example: We do not service that area', maxLength: MAX_REASON,
      });
    } finally { asking = false; }
    if (reason == null) return false;
    const why = String(reason).replace(/\s+/g, ' ').trim().slice(0, MAX_REASON);
    if (!why) { toast('Say why in a few words, so they know. Nothing was changed.'); return false; }
    answer(id, { status: 'declined', reason: why });
    try { await flush(); } catch (e) { /* sent at the next sync */ }
    toast(`Declined. ${clientNameOf(o)} will see your reason on their page.`);
    return true;
  }

  // ---------- v241: is the time asked for still free? ----------
  // '' (free, or no time asked for), 'past', 'booked' (a job now overlaps it,
  // for whoever was free then when the business has a team) or 'blocked'
  // (blocked out since). Book it says so on New Job; saving still asks about
  // a clash as for any booking.
  async function takenWhy(o) {
    if (!o || !o.requestedAt) return '';
    const start = Number(o.requestedAt);
    if (start <= Date.now()) return 'past';
    const S = window.Services && o.serviceId ? window.Services.get(o.serviceId) : null;
    const len = S && Number(S.lengthMins) > 0 ? Number(S.lengthMins) : 60;
    const end = start + len * 60000;
    let jobs = [];
    try { jobs = window.DB && window.DB.getJobs ? await window.DB.getJobs() : []; } catch (e) { jobs = []; }
    const T = window.Team;
    const team = !!(T && T.isTeamMode && T.isTeamMode(jobs));
    const who = lower(o.requestedTech);
    const hit = jobs.some((j) => {
      if (!j || !j.scheduledAt) return false;
      const jEnd = j.scheduledAt + (j.scheduledDurationMins || 60) * 60000;
      if (!(j.scheduledAt < end && jEnd > start)) return false;
      return !team || !who || !lower(j.assignedTo) || lower(j.assignedTo) === who;
    });
    if (hit) return 'booked';
    const U = window.Unavailability;
    if (U && U.conflictsFor) {
      try {
        const person = who || (U.currentEmail ? U.currentEmail() : '');
        if (U.conflictsFor(person, start, end).length) return 'blocked';
      } catch (e) { /* not known: said as free */ }
    }
    return '';
  }
  const TAKEN_WORDS = {
    past: 'That time has already gone: pick another.',
    booked: 'Something has been booked at that time since they asked: pick another.',
    blocked: 'That time has been blocked out since they asked: pick another.',
  };

  // ---------- drawing ----------
  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    });
    (children || []).forEach((c) => { if (c) node.appendChild(c); });
    return node;
  }

  let busy = false;
  async function guarded(fn) {
    if (busy) return;
    busy = true;
    try { await fn(); } finally {
      // The screen has changed under the finger: the second tap of a double
      // tap must not land on what is there now (dialog.js).
      busy = false;
      emit();
    }
  }

  // v240 verifier: the order What's new went to stays marked for a few
  // seconds, through every redraw of the card meanwhile (a sync, the job
  // list drawn again), not only on the row that was there at the tap.
  const FLASH_MS = 3000;
  let flash = null;
  let flashTimer = null;
  const flashing = (id) => !!flash && flash.id === id && Date.now() < flash.until;
  function startFlash(id) {
    if (flashTimer) clearTimeout(flashTimer);
    flash = { id, until: Date.now() + FLASH_MS };
    flashTimer = setTimeout(() => {
      flash = null;
      flashTimer = null;
      document.querySelectorAll('.orders-item-flash').forEach((n) => n.classList.remove('orders-item-flash'));
    }, FLASH_MS);
  }

  function item(o) {
    const li = el('li', { class: `requests-item orders-item${flashing(o.id) ? ' orders-item-flash' : ''}`, 'data-order': o.id });
    li.appendChild(el('p', { class: 'requests-what orders-what', text: `${clientNameOf(o)}: ${o.serviceName || 'an inspection'}` }));
    li.appendChild(el('p', { class: 'orders-where', text: `${placeOf(o)}${o.newAddress ? ' (a new address for them)' : ''}` }));
    li.appendChild(el('p', { class: 'requests-now orders-when', text: whenOf(o) }));
    const acc = accessWords(o);
    if (acc) li.appendChild(el('p', { class: 'requests-now orders-access', text: acc }));
    if (o.notes) li.appendChild(el('p', { class: 'requests-note orders-note', text: `“${o.notes}”` }));
    const who = [o.orderedBy, o.orderedPhone].filter(Boolean).join(', ');
    li.appendChild(el('p', { class: 'requests-now orders-who', text: `Ordered${who ? ` by ${who}` : ''}${o.createdAt ? `, ${agoWords(o.createdAt)}` : ''}` }));
    if (o.pending) {
      li.appendChild(el('p', { class: 'requests-now orders-pending', text: o.status === 'booked' ? 'Booked. Sending to their page when there is signal.' : 'Declined. Sending to their page when there is signal.' }));
      return li;
    }
    const yes = el('button', { type: 'button', class: 'btn btn-primary orders-book', 'data-book': o.id, text: 'Book it' });
    yes.addEventListener('click', () => guarded(() => book(o.id)));
    // v240 review R1-2: no Decline while New Job is open for it.
    const kids = [yes];
    if (beingBooked(o.id)) {
      li.appendChild(el('p', { class: 'requests-now orders-open-note', text: 'New Job is open for this order.' }));
    } else {
      const no = el('button', { type: 'button', class: 'btn btn-secondary orders-decline', 'data-decline': o.id, text: 'Decline' });
      no.addEventListener('click', () => guarded(() => decline(o.id)));
      kids.push(no);
    }
    li.appendChild(el('div', { class: 'requests-actions orders-actions' }, kids));
    return li;
  }

  // The owner's "Orders" card, or null when nothing is waiting.
  function card(opts) {
    if (!isOwner()) return null;
    // Waiting first, newest first; then answers kept here until sent.
    const open = waiting();
    const shown = open.concat(list().filter((o) => o.pending));
    if (!shown.length) return null;
    const n = open.length;
    const box = el('div', { class: 'card requests-card orders-card', id: (opts && opts.id) || 'client-orders-card', role: 'region', 'aria-label': 'Orders from clients' });
    if (!(opts && opts.noHeading)) {
      box.appendChild(el('h2', { class: 'requests-head', text: n === 1 ? 'Order from a client' : (n ? `Orders from clients (${n})` : 'Orders from clients') }));
    }
    const ul = el('ul', { class: 'requests-list orders-list' });
    for (const o of shown) ul.appendChild(item(o));
    box.appendChild(ul);
    return box;
  }

  const deskIsOn = () => !!(window.Desk && window.Desk.isOn && window.Desk.isOn());

  // The card at the top of a phone's job list, under the team's requests.
  // v240 verifier: a phone's only. A PC shows it on Home (home-ui.js
  // ordersBlock), so its job list draws none: one set of Book it and
  // Decline buttons per layout, never a hidden second set.
  function renderHome() {
    const view = document.getElementById('view-joblist');
    const content = view ? view.querySelector('.content') : null;
    if (!content) return;
    let host = document.getElementById('client-orders-home');
    const node = deskIsOn() ? null : card({ id: 'client-orders-card' });
    if (!node) { if (host) host.remove(); return; }
    if (!host) {
      host = el('div', { id: 'client-orders-home', class: 'requests-home orders-home' });
      const after = document.getElementById('job-requests-home') || content.querySelector('#home-tabs');
      if (after && after.parentNode === content) content.insertBefore(host, after.nextSibling);
      else content.insertBefore(host, content.firstChild);
    }
    host.textContent = '';
    host.appendChild(node);
  }

  // Opens where the card is (What's new): a PC's Home, a phone's job list,
  // and puts the order in view.
  async function show(id) {
    const deskOn = deskIsOn();
    // Marked before the card is drawn, so each drawing of it keeps the mark.
    if (find(id)) startFlash(id);
    if (deskOn && window.HomeUI && window.HomeUI.open) await window.HomeUI.open();
    else if (window.showJobListView) window.showJobListView();
    if (!deskOn) renderHome();
    const row = Array.from(document.querySelectorAll('[data-order]')).find((n) => n.dataset.order === id && n.getBoundingClientRect().height > 0);
    if (row) {
      row.scrollIntoView({ block: 'center' });
      if (flashing(id)) row.classList.add('orders-item-flash');
    } else {
      flash = null;
      toast('That order has been answered.');
    }
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  }

  // Redrawn wherever it shows (a PC's Home redraws itself: home-ui.js).
  document.addEventListener('scope-client-orders', () => {
    renderHome();
    if (window.WhatsNew && typeof window.WhatsNew.refresh === 'function') window.WhatsNew.refresh().catch(() => {});
  });
  document.addEventListener('scope-access-changed', () => emit());
  // A PC turned into a phone's width, or back: the job list's card follows.
  document.addEventListener('scope-desk', () => renderHome());

  // ---------- v241: Settings > Online booking ----------
  // The owner's switch (organisations.order_times_on, migration 082), off
  // until ticked. Saved with the rest of Settings (app.js): value() goes
  // into Org.save. Before the server has the column it is shown, not ticked
  // and not changeable, with why.
  function timesSettingsSection() {
    const o = window.Org && window.Org.get ? (window.Org.get() || {}) : {};
    const supported = !!window.IS_DEMO || o.orderTimesSupported === true;
    const node = el('div', { class: 'online-booking-settings', id: 'business-online-booking' });
    node.appendChild(el('h3', { class: 'business-subhead', text: 'Online booking' }));
    // v241 review R3-241-8: what is really offered (the public hours until
    // working hours are set; never within a day), shorter. R1-3: the times
    // are Sydney's.
    const WH = window.WorkingHours;
    // v255: the business's own clock and public holidays.
    const clock = window.Org && window.Org.clockName ? window.Org.clockName() : 'Sydney';
    const hoursSet = !!(WH && WH.isSet && WH.isSet());
    node.appendChild(el('p', { class: 'business-hint', id: 'business-order-times-hint', text:
      'A client you let order from their client page can also pick a time: a few free times in the next three weeks, '
      + 'worked out from your diary, working hours and blocked-out time, with a drive allowed either side of each job. '
      + (hoursSet ? '' : 'Until you set your working hours, that is Mon\u2013Fri 8am\u20135pm and Sat 8am\u201312pm. ')
      + 'Never within a day, never on a public holiday. Times are ' + clock + ' time. They see only the times, never your other jobs. '
      + 'A time they pick is a request: it is not held, and nothing is booked until you book the order. '
      + 'Off until you tick it.' }));
    const label = el('label', { class: 'business-toggle' });
    const box = el('input', { type: 'checkbox', id: 'business-order-times' });
    box.checked = supported && o.orderTimesOn === true;
    box.disabled = !supported;
    label.append(box, document.createTextNode(' Let clients pick a time when they order'));
    node.appendChild(label);
    if (!supported) {
      node.appendChild(el('p', { class: 'business-hint', id: 'business-order-times-later', text: 'This can be switched on once Scope\u2019s server has its next update.' }));
    }
    return { node, value: () => box.checked === true, supported };
  }

  // ---------- the demo ----------
  // The sample agent's two orders: one waiting (a rental with no job yet),
  // and one already booked (shown on their page only; the office keeps only
  // waiting ones). demo.js calls this with the sample agent.
  function seedDemo(agent) {
    if (!window.IS_DEMO || !agent || !agent.id) return;
    const now = Date.now();
    // 1:30pm four days out (the next weekday that is not a holiday): free in
    // the demo diary (v241 review R3-241-6: 9am sat in the sample Pemberton
    // job, so Book it opened on "Something has been booked"). The sample
    // agent's page (portal.html askedSample) asks for the same.
    const asked = (() => {
      const A = window.Availability;
      const d = new Date(now + 4 * 86400000);
      const key = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
      const holiday = (x) => !!(A && A.nswHolidays && A.nswHolidays(x.getFullYear()).includes(key(x)));
      for (let i = 0; i < 16 && (d.getDay() === 0 || d.getDay() === 6 || holiday(d)); i++) d.setDate(d.getDate() + 1);
      d.setHours(13, 30, 0, 0);
      return d.getTime();
    })();
    const rest = list().filter((o) => !/^co_demo_/.test(o.id));
    rest.unshift({
      id: 'co_demo_0001', orgId: '', clientId: agent.id, clientName: agent.name || 'Harbour Lane Property', siteId: '',
      address: '52 Lithgow Street, Campbelltown NSW 2560', unit: 'Unit 3', newAddress: false,
      // v241: with a time asked for, as the sample agent's page shows it
      // (the business has time-picking on in the demo).
      serviceId: 'termite-inspection', serviceName: 'Termite Inspection', fromDay: '', toDay: '',
      requestedAt: asked, requestedTech: '',
      access: 'tenant', tenantName: 'Priya Nair', tenantPhone: '0400 555 017', notes: 'Buyer settles in three weeks. Report to us and the buyer\'s solicitor, please.',
      orderedBy: 'Jordan Ellis', orderedPhone: '0412 555 240', createdAt: now - 2 * 3600000, status: 'waiting', bookedJobId: '', declineReason: '',
    });
    save(rest);
    emit();
  }

  window.ClientOrders = {
    TABLE, ACCESS_WORDS, sync, pull, flush, all, waiting, find, book, bookedAs, decline,
    card, renderHome, show, notesFor, accessWords, daysWords, isOwner, seedDemo,
    whenWords, whenOf, takenWhy, TAKEN_WORDS, timesSettingsSection,
    missing: () => missing,
    _useClient: (c) => { testClient = c || null; },
    _reset: () => { try { localStorage.removeItem(keyNow()); } catch (e) { /* nothing kept */ } missing = false; opened = null; flash = null; emit(); },
    _seed: (orders) => { save((orders || []).map((o) => ({ ...o }))); emit(); },
    fromRow,
  };
})();
