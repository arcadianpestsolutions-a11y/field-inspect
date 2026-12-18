// ---------------------------------------------------------------------------
// whats-new.js - "What's new": what other people did while you were busy
// (v237, Tal's list item 1.10: "Notifications: job booked, invoice paid,
// client opened the report").
//
// WHAT IT IS. A bell with a count on the job list (a phone) and on the bar
// across the top (a PC). Tapping it opens a short list, newest first, of the
// last 30 days, one line each, and a tap on a line opens that job, invoice
// or quote:
//   Job booked: Pat Bill, Tue 9am (by Alex)          (someone else booked it)
//   Pat Bill paid invoice INV-0123 ($220.00, Square)
//   Pat Bill opened their report (3 times)
//   Agreement signed: Pat Bill (12 Smith St)
//   Quote Q-0045 accepted by Pat Bill
//   Job request from Alex: Pat Bill
// Under each line, when it happened, in words: "New · Booked 9:14am",
// "Paid yesterday" (v237 review R3-8: never a bare time beside a job's own
// time). The count is what has come in since you last opened the list. Each
// kind can be switched off in the list itself ("Choose what shows"); while
// any is off the list says so (R3-1).
//
// WHAT IT IS NOT. Nothing here is ever sent to anyone: no email, no text, no
// push to a phone. It lives in the app only, for the business's own people.
//
// WHO SEES WHAT.
//   The owner (admin): every kind.
//   A technician: only jobs given to them by someone else (a new job booked
//     for them, or a job moved to them). Nothing about money, clients or
//     quotes: those are the owner's (the same line as Home and Money).
//   A subcontractor: nothing. No bell.
// One business never sees another's: everything is worked out from what this
// device already holds for its own business, and the one read it makes of the
// server (below) goes through the business wall (row rules) and is checked
// again here against the business's id and the jobs on this device.
//
// WHERE EACH KIND COMES FROM.
//   booked, paid  Noticed by sync.js as it brings records down (pulled()): a
//                 job new to this device that someone else booked (jobs.
//                 booked_by, migration 080, set by the server when the job is
//                 made; v237 review R2-1: created_by is whoever saved it
//                 last), or moved to this technician by someone else (who
//                 last saved it); an invoice that came down paid when this
//                 device had it unpaid (Square, or marked paid by someone
//                 else), or that Xero or Square told this device was paid
//                 (xero.js, square.js; R2-3). Kept on this device, per person.
//                 Nothing is noticed until this device has finished one whole
//                 sync for that person, so signing in on a new phone does not
//                 announce years of work, and each line carries the time it
//                 happened (booked, moved, paid), not when this device heard:
//                 older than three days (a fortnight for Xero, whose payments
//                 are often matched days later) is old news (R2-2, R2-4).
//   quote         A quote's client answer (quotes.js clientResponse, written
//                 only by the server), from the quotes already synced.
//   request       The open job requests the owner has to decide (job-requests.js).
//   order         v240: inspections agents ordered from their client page,
//                 waiting for the owner (client-orders.js, read after each
//                 sync). A tap goes to the order on Home.
//   opened, signed  The only new read: after each sync (at most every five
//                 minutes, the owner only, with signal) Scope asks the server
//                 which client links were opened in the last 30 days
//                 (client_access: job, count, when) and which agreements or
//                 action plans were signed (client_acceptances: job, kind,
//                 when). Not the names, the signatures or anything else. Kept
//                 on the device, so the list still shows them offline.
// READ OR NOT. Per person, on this device (no server record): opening the
// list marks what it shows as read, and a line tapped is marked "Checked"
// (R3-3), so a busy person can see which they have already looked at. What
// was read stays read until it is 30 days old, even while its kind is
// switched off or a group it was in splits up (R2-5). A report opened again
// comes back as new ("3 times").
// STORAGE. localStorage, one record per person: ids, counts and times only,
// never a client's name or details. 30 days kept.
//
// EXPOSES   window.WhatsNew = { build, pulled, afterSync, readServer, refresh,
//           open, close, count, model, KINDS, kindsFor, setOff, isOff,
//           markRead, markDone, whenWords, ... }
// CALLED BY sync.js (pulled, afterSync), xero.js and square.js (pulled, a
//           payment they were told about).
// DEPENDS   DB (jobs, invoices, quotes), Desk (who), Team (me, names), Org
//           (business id, who made a job), Invoicing (money, paid),
//           Quotes (answers), JobRequests (open requests), Dialog (the
//           double-tap guard), supabaseClient (live only).
// TESTS     tests/run-tests.js "(v237 notifications ...)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.WhatsNew) return;

  const DAY = 86400000;
  const KEEP_MS = 30 * DAY;
  // A record that arrives older than this is old work reaching a device late,
  // not news.
  const FRESH_MS = 3 * DAY;
  // Xero says only the day an invoice was paid, and a bookkeeper often
  // matches a payment days later (v237 review R2-3).
  const XERO_FRESH_MS = 14 * DAY;
  const MAX_READ = 1000;
  // Three or more jobs booked by one person within ten minutes is one line.
  const GROUP_MS = 10 * 60000;
  const GROUP_MIN = 3;
  const MAX_ITEMS = 50;
  const MAX_EVENTS = 200;
  const SERVER_EVERY_MS = 5 * 60000;
  const BASE = 'scope.whats-new.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));

  const KINDS = Object.freeze([
    Object.freeze({ key: 'booked', label: 'Jobs booked by someone else', techLabel: 'Jobs given to you' }),
    Object.freeze({ key: 'paid', label: 'Invoices paid' }),
    Object.freeze({ key: 'opened', label: 'Clients opening their report' }),
    Object.freeze({ key: 'signed', label: 'Agreements and action plans signed' }),
    Object.freeze({ key: 'quote', label: 'Quote answers' }),
    Object.freeze({ key: 'request', label: 'Job requests from your team' }),
    // v240: inspections agents ordered from their client page (client-orders.js).
    Object.freeze({ key: 'order', label: 'Orders from clients' }),
  ]);

  const lower = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (Number(v) || 0));
  // A time as epoch ms, whether stored as a number or as text.
  function toMs(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (v == null || v === '') return 0;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
    const t = Date.parse(String(v));
    return Number.isFinite(t) ? t : 0;
  }
  // When something happened, never later than now (a phone's clock ahead).
  const happened = (v, now) => Math.min(now, toMs(v) || now);

  // ---------- who ----------
  function who() {
    const d = window.Desk && typeof window.Desk.who === 'function' ? window.Desk.who() : null;
    if (d) return d;
    return { sub: false, admin: true, parts: { invoices: true } };
  }
  function me() {
    if (window.Team && typeof window.Team.me === 'function') return lower(window.Team.me());
    return '';
  }
  function myUserId() {
    const S = window.Sync;
    if (!S) return '';
    try {
      if (typeof S.currentUserId === 'function') { const id = S.currentUserId(); if (id) return String(id); }
      if (typeof S.currentUser === 'function') { const u = S.currentUser(); if (u && u.id) return String(u.id); }
    } catch (e) { /* not signed in */ }
    return '';
  }
  // 'admin', 'tech' or 'none' (a subcontractor).
  function roleOf(w) {
    if (!w || w.sub) return 'none';
    return w.admin ? 'admin' : 'tech';
  }
  // The kinds a person may see, in the order of KINDS.
  function kindsFor(role, parts) {
    if (role === 'admin') {
      return KINDS.map((k) => k.key).filter((k) => k !== 'paid' || !parts || parts.invoices !== false);
    }
    if (role === 'tech') return ['booked'];
    return [];
  }

  // ---------- what is kept, per person ----------
  const keyFor = (email) => `${BASE}:${email || 'me'}`;
  // read and done: { line key: when the line happened }, so each is kept
  // until the line itself is too old to list (v237 review R2-5).
  const blank = (now) => ({ since: now, primed: false, events: [], read: {}, done: {}, off: {}, opened: [], signed: [], serverAt: 0 });
  function keyMap(v, now) {
    if (Array.isArray(v)) { const out = {}; for (const k of v) if (typeof k === 'string') out[k] = now; return out; }
    return v && typeof v === 'object' ? v : {};
  }
  function load(email) {
    const e = email === undefined ? me() : email;
    let st = null;
    try { st = JSON.parse(localStorage.getItem(keyFor(e)) || 'null'); } catch (err) { st = null; }
    if (!st || typeof st !== 'object') {
      st = blank(Date.now());
      save(st, e);
    }
    const base = blank(num(st.since) || Date.now());
    return {
      ...base, ...st,
      events: Array.isArray(st.events) ? st.events : [],
      read: keyMap(st.read, Date.now()),
      done: keyMap(st.done, Date.now()),
      off: st.off && typeof st.off === 'object' ? st.off : {},
      opened: Array.isArray(st.opened) ? st.opened : [],
      signed: Array.isArray(st.signed) ? st.signed : [],
    };
  }
  function save(st, email) {
    const e = email === undefined ? me() : email;
    try { localStorage.setItem(keyFor(e), JSON.stringify(st)); } catch (err) { /* private window: this visit only */ }
  }
  function prune(st, now) {
    const since = now - KEEP_MS;
    st.events = st.events.filter((x) => x && num(x.at) >= since).slice(-MAX_EVENTS);
    st.opened = st.opened.filter((x) => x && num(x.at) >= since);
    st.signed = st.signed.filter((x) => x && num(x.at) >= since);
    st.read = pruneKeys(st.read, since);
    st.done = pruneKeys(st.done, since);
    return st;
  }
  // Keys of lines still young enough to list, the newest MAX_READ.
  function pruneKeys(map, since) {
    const kept = Object.entries(map || {}).filter(([, at]) => num(at) >= since - DAY)
      .sort((a, b) => num(b[1]) - num(a[1])).slice(0, MAX_READ);
    return Object.fromEntries(kept);
  }
  // One line per thing: a second notice of the same job or invoice replaces
  // the first.
  function addEvent(st, ev) {
    st.events = st.events.filter((x) => !(x && x.kind === ev.kind && x.id === ev.id));
    st.events.push(ev);
  }

  // ---------- words ----------
  const pad = (n) => String(n).padStart(2, '0');
  function clock(ts) {
    if (window.Today && typeof window.Today.timeLabel === 'function') return window.Today.timeLabel(ts);
    const d = new Date(ts);
    const h = d.getHours();
    const m = d.getMinutes();
    return `${h % 12 === 0 ? 12 : h % 12}${m ? ':' + pad(m) : ''}${h < 12 ? 'am' : 'pm'}`;
  }
  const startOfDay = (ts) => { const d = new Date(ts); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const dayDiff = (ts, now) => Math.round((startOfDay(ts) - startOfDay(now)) / DAY);
  // When a booked job is: "today 9am", "tomorrow 2:30pm", "Tue 9am", or
  // "Tue 23 Dec, 9am" further out.
  function bookedWords(ts, now) {
    const n = dayDiff(ts, now);
    const d = new Date(ts);
    if (n === 0) return `today ${clock(ts)}`;
    if (n === 1) return `tomorrow ${clock(ts)}`;
    const wd = d.toLocaleDateString('en-AU', { weekday: 'short' });
    if (n > 1 && n < 7) return `${wd} ${clock(ts)}`;
    return `${wd} ${d.getDate()} ${d.toLocaleDateString('en-AU', { month: 'short' })}, ${clock(ts)}`;
  }
  // When it happened, beside the line: "9:14am", "Yesterday", "Mon 15 Dec".
  // dayOnly: the day is known but not the time (Xero), so "today".
  function whenLabel(ts, now, dayOnly) {
    const n = dayDiff(ts, now);
    if (n === 0) return dayOnly ? 'Today' : clock(ts);
    if (n === -1) return 'Yesterday';
    const d = new Date(ts);
    return `${d.toLocaleDateString('en-AU', { weekday: 'short' })} ${d.getDate()} ${d.toLocaleDateString('en-AU', { month: 'short' })}`;
  }
  // The line under each one (v237 review R3-8): what happened and when, so
  // "5:15pm" never reads as the job's own time. "Booked 5:15pm", "Paid
  // yesterday", "Last opened Mon 15 Dec".
  function whenWords(it, now) {
    const w = whenLabel(it.at, now, it.dayOnly);
    const at = /^(Today|Yesterday)$/.test(w) ? w.toLowerCase() : w;
    return it.verb ? `${it.verb} ${at}` : w;
  }
  function personName(email) {
    const e = lower(email);
    if (!e) return '';
    if (window.Team && typeof window.Team.shortName === 'function') return window.Team.shortName(e) || e;
    if (window.Org && typeof window.Org.nameFor === 'function') return String(window.Org.nameFor(e) || e).split(/\s+/)[0];
    return e.split('@')[0];
  }
  function emailForUser(uid) {
    if (!uid || !window.Org || typeof window.Org.emailForUser !== 'function') return '';
    try { return lower(window.Org.emailForUser(uid)); } catch (e) { return ''; }
  }
  const jobName = (job) => String((job && (job.name || job.address)) || '').trim() || 'a job';
  // " (41 Airds Road)": the street, after a client's name; nothing when the
  // line already names the place.
  function placeAfter(job) {
    const name = String((job && job.name) || '').trim();
    const street = String((job && job.address) || '').split(',')[0].trim();
    return name && street && lower(street) !== lower(name) ? ` (${street})` : '';
  }
  const isPaid = (inv) => (window.Invoicing && typeof window.Invoicing.isPaid === 'function'
    ? !!window.Invoicing.isPaid(inv) : !!(inv && inv.paidAt));
  const isVoided = (inv) => String((inv && inv.xeroStatus) || '').toUpperCase() === 'VOIDED';
  function moneyOf(inv) {
    const I = window.Invoicing;
    if (!I || typeof I.computeTotals !== 'function' || typeof I.formatMoney !== 'function') return '';
    try { return I.formatMoney(I.computeTotals(inv).totalCents); } catch (e) { return ''; }
  }
  function howPaid(inv) {
    const m = String((inv && inv.paidMethod) || '').trim();
    if (/square/i.test(m)) return 'Square';
    if (m) return m;
    if (String((inv && inv.xeroStatus) || '').toUpperCase() === 'PAID') return 'Xero';
    return '';
  }

  // ---------- the list, worked out ----------
  // Pure: records in, { items, unread } out. No DOM, no storage, the clock
  // passed in. Each item: { key, kind, at, text, ref, unread }.
  function build(o) {
    const now = num(o.now) || Date.now();
    const since = now - KEEP_MS;
    const role = o.role || 'none';
    const allowed = kindsFor(role, o.parts);
    const off = o.off || {};
    const on = (k) => allowed.includes(k) && !off[k];
    const mine = lower(o.me);
    const jobs = o.jobs instanceof Map ? o.jobs : new Map((o.jobs || []).filter((j) => j && j.id).map((j) => [j.id, j]));
    const invoices = o.invoices instanceof Map ? o.invoices : new Map((o.invoices || []).filter((i) => i && i.id).map((i) => [i.id, i]));
    const items = [];
    const recent = (at) => at >= since && at <= now + 60000;

    // Jobs booked, or given to a technician.
    if (on('booked')) {
      const seen = new Set();
      const rows = [];
      const events = (o.events || []).filter((e) => e && (e.kind === 'booked' || e.kind === 'given') && recent(num(e.at)))
        .sort((a, b) => num(b.at) - num(a.at));
      for (const e of events) {
        if (seen.has(e.id)) continue;
        const job = jobs.get(e.id);
        if (!job) continue; // deleted, or not on this device
        // A technician: only a job that is still theirs.
        if (role !== 'admin' && (!mine || lower(job.assignedTo) !== mine)) continue;
        seen.add(e.id);
        rows.push({ e, job });
      }
      const keyOf = (e, job) => `${e.kind}:${job.id}:${num(e.at)}`;
      for (let i = 0; i < rows.length; i++) {
        const first = rows[i];
        const by = lower(first.e.byEmail) || emailForUser(first.e.by);
        // e.at is when each job was booked (or moved), not when this device
        // heard (v237 review R2-4): jobs booked hours apart stay apart.
        let k = i;
        while (k + 1 < rows.length && rows[k + 1].e.kind === first.e.kind && rows[k + 1].e.by === first.e.by
          && num(first.e.at) - num(rows[k + 1].e.at) <= GROUP_MS) k++;
        const n = k - i + 1;
        const name = personName(by);
        const verb = first.e.kind === 'given' ? 'Moved to you' : 'Booked';
        if (n >= GROUP_MIN) {
          const group = rows.slice(i, k + 1);
          const ids = group.map((r) => r.job.id).sort();
          items.push({
            key: `booked-group:${ids.join(',')}`, kind: 'booked', at: num(first.e.at), count: n, verb,
            // Read with the group is read alone too, should the group split.
            members: group.map((r) => ({ key: keyOf(r.e, r.job), at: num(r.e.at), got: num(r.e.got) })),
            text: role === 'admin' ? (name ? `${name} booked ${n} jobs` : `${n} jobs booked`) : `${n} new jobs for you${name ? ` (from ${name})` : ''}`,
            ref: { type: 'jobs' },
          });
          i = k;
          continue;
        }
        const { e, job } = first;
        const when = num(job.scheduledAt) ? bookedWords(num(job.scheduledAt), now) : '';
        let text;
        if (role !== 'admin') {
          text = `${e.kind === 'given' ? 'Job given to you' : 'New job for you'}: ${jobName(job)}${when ? `, ${when}` : ''}${name ? ` (from ${name})` : ''}`;
        } else {
          text = `${when ? 'Job booked' : 'New job'}: ${jobName(job)}${when ? `, ${when}` : ''}${name ? ` (by ${name})` : ''}`;
        }
        items.push({ key: keyOf(e, job), kind: 'booked', at: num(e.at), got: num(e.got), verb, text, ref: { type: 'job', id: job.id } });
      }
    }

    // Invoices paid.
    if (on('paid')) {
      const seen = new Set();
      const events = (o.events || []).filter((e) => e && e.kind === 'paid' && recent(num(e.at))).sort((a, b) => num(b.at) - num(a.at));
      for (const e of events) {
        if (seen.has(e.id)) continue;
        const inv = invoices.get(e.id);
        if (!inv || isVoided(inv) || !isPaid(inv)) continue;
        seen.add(e.id);
        const no = inv.number ? `invoice ${inv.number}` : 'an invoice';
        const bits = [moneyOf(inv), howPaid(inv)].filter(Boolean).join(', ');
        const client = String(inv.clientName || '').trim();
        const text = client ? `${client} paid ${no}${bits ? ` (${bits})` : ''}`
          : `${no.charAt(0).toUpperCase()}${no.slice(1)} paid${bits ? ` (${bits})` : ''}`;
        items.push({
          key: `paid:${inv.id}:${num(e.at)}`, kind: 'paid', at: num(e.at), got: num(e.got), verb: 'Paid', dayOnly: !!e.dayOnly,
          text, ref: { type: 'invoice', id: inv.id, jobId: inv.jobId || null },
        });
      }
    }

    // Clients opening their report link: one line a job, with how often.
    if (on('opened')) {
      for (const r of (o.opened || [])) {
        if (!r || !recent(num(r.at))) continue;
        const job = jobs.get(r.jobId);
        if (!job) continue;
        const n = Math.max(1, Math.round(num(r.n)));
        // Keyed by when it was last opened (v237 review R2-5): that changes
        // only when someone opens it again, never when an older link's
        // views pass 30 days and the count drops.
        items.push({
          key: `opened:${job.id}:${num(r.at)}`, kind: 'opened', at: num(r.at), count: n, verb: 'Last opened',
          text: `${jobName(job)} opened their report${n > 1 ? ` (${n} times)` : ''}`,
          ref: { type: 'job', id: job.id },
        });
      }
    }

    // Agreements and action plans signed through the client's link.
    if (on('signed')) {
      const seen = new Set();
      for (const r of (o.signed || []).slice().sort((a, b) => num(b.at) - num(a.at))) {
        if (!r || !recent(num(r.at))) continue;
        const job = jobs.get(r.jobId);
        const k = `${r.jobId}:${r.kind}`;
        if (!job || seen.has(k)) continue;
        seen.add(k);
        items.push({
          key: `signed:${r.kind}:${job.id}:${num(r.at)}`, kind: 'signed', at: num(r.at), verb: r.kind === 'agreement' ? 'Signed' : 'Accepted',
          // Named like every other line, the place after (v237 review R3-7).
          text: r.kind === 'agreement' ? `Agreement signed: ${jobName(job)}${placeAfter(job)}` : `${jobName(job)} accepted the action plan`,
          ref: { type: 'job', id: job.id },
        });
      }
    }

    // A quote's answer from the client, on their own page.
    if (on('quote')) {
      for (const q of (o.quotes || [])) {
        if (!q || q.removedAt) continue;
        const r = q.clientResponse;
        if (!r || typeof r !== 'object' || (r.kind !== 'accepted' && r.kind !== 'declined')) continue;
        const at = num(r.at);
        if (!recent(at)) continue;
        const no = q.number ? `Quote ${q.number}` : 'A quote';
        const by = String(r.name || q.clientName || '').trim();
        items.push({
          key: `quote:${q.id}:${r.kind}:${at}`, kind: 'quote', at, verb: r.kind === 'accepted' ? 'Accepted' : 'Declined',
          text: `${no} ${r.kind}${by ? ` by ${by}` : ''}`,
          ref: { type: 'quote', id: q.id },
        });
      }
    }

    // Open requests from the team, for the owner to decide.
    if (on('request')) {
      for (const r of (o.requests || [])) {
        if (!r || r.status !== 'open' || !recent(num(r.createdAt))) continue;
        const job = jobs.get(r.jobId);
        if (!job) continue;
        const from = personName(r.requestedByEmail) || 'Someone';
        items.push({
          key: `request:${r.id}`, kind: 'request', at: num(r.createdAt), verb: 'Asked',
          text: `Job request from ${from}: ${jobName(job)}`,
          ref: { type: 'job', id: job.id },
        });
      }
    }

    // v240: inspections agents ordered from their client page, waiting for
    // the owner to book or decline (client-orders.js). A tap goes to the
    // order on Home.
    if (on('order')) {
      for (const r of (o.orders || [])) {
        if (!r || r.status !== 'waiting' || !r.id || !recent(num(r.createdAt))) continue;
        const who = String(r.clientName || '').trim() || 'A client';
        const street = String(r.address || '').split(',')[0].trim();
        const where = [String(r.unit || '').trim(), street].filter(Boolean).join(', ');
        items.push({
          key: `order:${r.id}`, kind: 'order', at: num(r.createdAt), verb: 'Ordered',
          // v241: and the time they asked for, if they picked one.
          text: `Order from ${who}: ${String(r.serviceName || '').trim() || 'an inspection'}${where ? ` (${where})` : ''}${r.requestedAt && window.ClientOrders && window.ClientOrders.whenWords ? `, for ${window.ClientOrders.whenWords(r.requestedAt)}` : ''}`,
          ref: { type: 'order', id: r.id },
        });
      }
    }

    items.sort((a, b) => b.at - a.at);
    const shown = items.slice(0, MAX_ITEMS);
    const read = keyMap(o.read, now);
    const done = keyMap(o.done, now);
    const fromAt = num(o.since);
    // New: not read, and come in since this person's list began. A booking
    // or payment counts from when this device heard of it (got), since it
    // carries when it happened (v237 review R2-2), which can be earlier.
    const isNew = (key, at, got) => !Object.prototype.hasOwnProperty.call(read, key) && (num(got) || at) > fromAt;
    let unread = 0;
    for (const it of shown) {
      it.unread = it.members
        ? it.members.some((m) => isNew(m.key, m.at, m.got)) && !Object.prototype.hasOwnProperty.call(read, it.key)
        : isNew(it.key, it.at, it.got);
      it.done = Object.prototype.hasOwnProperty.call(done, it.key);
      if (it.unread) unread++;
    }
    return { items: shown, unread, now };
  }

  // ---------- noticed by sync.js as records come down ----------
  // before: this device's copy before the pull (null: new here); after: the
  // record as stored. Jobs: extra.bookedBy, who booked it (sync.js
  // whoBookedJob: migration 080's booked_by); extra.by, who last saved it
  // (created_by), which for a job just moved is who moved it. Invoices:
  // extra.via 'xero' when Xero told this device (xero.js).
  // Each line carries when it happened (at) and when this device heard
  // (got), and nothing older than FRESH_MS when heard is news (v237 review
  // R2-2): a phone that has not synced for weeks does not announce weeks
  // of payments as today's.
  let soon = null;
  function refreshSoon() {
    if (soon) return;
    soon = setTimeout(() => { soon = null; refresh().catch(() => {}); }, 300);
  }
  function pulled(table, before, after, extra) {
    try {
      const w = who();
      const role = roleOf(w);
      if (role === 'none' || !after || !after.id) return false;
      const email = me();
      const st = load(email);
      const now = Date.now();
      let added = false;
      // Before this person's first whole sync here, nothing is news.
      if (!st.primed) return false;
      const myId = myUserId();
      // Unknown, or this person (on another device): not news.
      const someoneElse = (uid) => {
        if (!uid || (myId && uid === myId)) return '';
        const e = emailForUser(uid);
        return e && e === email ? '' : (e || '-');
      };
      if (table === 'jobs') {
        const forMe = !!email && lower(after.assignedTo) === email;
        if (!before) {
          // Who BOOKED it (v237 review R2-1), not who saved it last.
          const by = String((extra && (Object.prototype.hasOwnProperty.call(extra, 'bookedBy') ? extra.bookedBy : extra.by)) || '');
          const byEmail = someoneElse(by);
          if (!byEmail) return false;
          if (role !== 'admin' && !forMe) return false;
          const at = happened(after.createdAt, now);
          if (at < now - FRESH_MS) return false;
          addEvent(st, { kind: 'booked', id: String(after.id), at, got: now, by, byEmail: byEmail === '-' ? '' : byEmail });
          added = true;
        } else if (role !== 'admin' && forMe && lower(before.assignedTo) !== email) {
          // Moved to them: whoever saved it last moved it.
          const by = String((extra && extra.by) || '');
          const byEmail = someoneElse(by);
          if (!byEmail) return false;
          const at = happened(after.updatedAt, now);
          if (at < now - FRESH_MS) return false;
          addEvent(st, { kind: 'given', id: String(after.id), at, got: now, by, byEmail: byEmail === '-' ? '' : byEmail });
          added = true;
        }
      } else if (table === 'invoices') {
        if (role !== 'admin' || !after.paidAt) return false;
        if (before && before.paidAt) return false;
        const paid = toMs(after.paidAt);
        const at = happened(after.paidAt, now);
        const xero = !!(extra && extra.via === 'xero');
        if (at < now - (xero ? XERO_FRESH_MS : FRESH_MS)) return false;
        const ev = { kind: 'paid', id: String(after.id), at, got: now };
        // Xero gives the day (midnight UTC), not the time.
        if (paid && paid % DAY === 0) ev.dayOnly = true;
        addEvent(st, ev);
        added = true;
      }
      if (added) {
        save(prune(st, now), email);
        refreshSoon();
      }
      return added;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'whats new: noticing a pulled record');
      return false;
    }
  }

  // ---------- the one read of the server: links opened, things signed ----------
  let testClient = null;
  let onlineOverride = null;
  const client = () => testClient || ((window.IS_TEST || window.IS_DEMO) ? null : (window.supabaseClient || null));
  const online = () => (onlineOverride !== null ? onlineOverride : (typeof navigator === 'undefined' || navigator.onLine !== false));
  let reading = null;
  async function readServer(force) {
    if (reading) return reading;
    const w = who();
    if (roleOf(w) !== 'admin') return false;
    const c = client();
    if (!c || !online()) return false;
    const email = me();
    const first = load(email);
    const now = Date.now();
    if (!force && now - num(first.serverAt) < SERVER_EVERY_MS) return false;
    reading = (async () => {
      const since = now - KEEP_MS;
      const orgId = window.Org && typeof window.Org.get === 'function' ? String(window.Org.get().id || '') : '';
      const sameBiz = (row) => !orgId || !row.org_id || String(row.org_id) === orgId;
      let opened = null;
      let signed = null;
      try {
        const { data, error } = await c.from('client_access')
          .select('job_id, org_id, view_count, last_seen_at')
          .gte('last_seen_at', since)
          .order('last_seen_at', { ascending: false })
          .limit(300);
        if (!error && Array.isArray(data)) {
          const byJob = new Map();
          for (const row of data) {
            if (!row || !row.job_id || !sameBiz(row) || !(num(row.view_count) > 0)) continue;
            const was = byJob.get(row.job_id) || { jobId: String(row.job_id), n: 0, at: 0 };
            was.n += Math.round(num(row.view_count));
            was.at = Math.max(was.at, num(row.last_seen_at));
            byJob.set(row.job_id, was);
          }
          opened = Array.from(byJob.values());
        }
      } catch (e) { /* kept as it was */ }
      try {
        const { data, error } = await c.from('client_acceptances')
          .select('job_id, org_id, kind, accepted_at')
          .gte('accepted_at', since)
          .is('superseded_at', null)
          .order('accepted_at', { ascending: false })
          .limit(200);
        if (!error && Array.isArray(data)) {
          signed = data.filter((row) => row && row.job_id && sameBiz(row) && (row.kind === 'agreement' || row.kind === 'quote'))
            .map((row) => ({ jobId: String(row.job_id), kind: row.kind, at: num(row.accepted_at) }));
        }
      } catch (e) { /* kept as it was */ }
      // Signed out or switched person part way: not theirs to keep.
      if (me() !== email) return false;
      const st = load(email);
      if (opened) st.opened = opened;
      if (signed) st.signed = signed;
      st.serverAt = now;
      save(prune(st, now), email);
      return !!(opened || signed);
    })();
    try { return await reading; } finally { reading = null; }
  }

  // After every whole sync (sync.js): from now on, what comes down is news
  // for this person on this device; then the links and signatures.
  async function afterSync() {
    const w = who();
    if (roleOf(w) === 'none') return;
    const email = me();
    const st = load(email);
    if (!st.primed) { st.primed = true; save(st, email); }
    await readServer(false).catch(() => false);
    await refresh();
  }

  // ---------- reading the device's records, kept until written to ----------
  const cache = Object.create(null);
  let fullAt = 0;
  const FULL_MS = 5 * 60000;
  const writes = (store) => (window.DB && typeof window.DB.writeCount === 'function' ? window.DB.writeCount(store) : NaN);
  async function readStore(store, fn) {
    const count = writes(store);
    const hit = cache[store];
    if (hit && hit.count === count) return hit.rows;
    let rows = [];
    try { rows = (await fn()) || []; } catch (e) { rows = []; }
    cache[store] = { count, rows };
    return rows;
  }
  async function records(role) {
    if (Date.now() - fullAt > FULL_MS) { for (const k of Object.keys(cache)) delete cache[k]; fullAt = Date.now(); }
    const DB = window.DB;
    if (!DB) return { jobs: [], invoices: [], quotes: [] };
    const out = { jobs: await readStore('jobs', () => DB.getJobs()), invoices: [], quotes: [] };
    if (role === 'admin') {
      if (DB.getAllInvoices) out.invoices = await readStore('invoices', () => DB.getAllInvoices());
      if (DB.getQuotes) out.quotes = await readStore('quotes', () => DB.getQuotes());
    }
    return out;
  }
  function openRequests() {
    const R = window.JobRequests;
    if (!R) return [];
    try { return typeof R.openList === 'function' ? R.openList().filter((r) => r.pending !== 'make') : []; } catch (e) { return []; }
  }

  // ---------- the count, and keeping it current ----------
  let lastModel = { items: [], unread: 0, now: Date.now() };
  // One at a time; a call that arrives mid-way gets the run after it, so
  // whoever waits on it sees what was true when they asked.
  let running = null;
  let queued = null;
  function refresh() {
    if (running) {
      if (!queued) queued = running.then(() => { queued = null; return refresh(); });
      return queued;
    }
    running = work().finally(() => { running = null; });
    return running;
  }
  async function work() {
    try {
      placeBells();
      const w = who();
      const role = roleOf(w);
      if (role === 'none') {
        lastModel = { items: [], unread: 0, now: Date.now() };
      } else {
        const email = me();
        const st = load(email);
        const got = await records(role);
        lastModel = build({
          now: Date.now(), role, parts: w.parts, me: email, off: st.off, read: st.read, done: st.done, since: st.since,
          events: st.events, opened: st.opened, signed: st.signed,
          jobs: got.jobs, invoices: got.invoices, quotes: got.quotes,
          requests: role === 'admin' ? openRequests() : [],
          orders: role === 'admin' && window.ClientOrders && window.ClientOrders.waiting ? window.ClientOrders.waiting() : [],
        });
      }
      drawCount(lastModel.unread);
      return lastModel;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'whats new: refresh');
      return lastModel;
    }
  }

  // Read stays read until the line is 30 days old (prune), not only while it
  // is on the list (v237 review R2-5, R3-2): a kind switched off and on
  // again, or a group that splits, does not come back as new. A group's
  // own lines are read with it.
  function markRead(items) {
    const email = me();
    const st = load(email);
    const keys = new Set();
    for (const it of items || []) {
      if (!it || !it.key) continue;
      st.read[it.key] = num(it.at);
      keys.add(it.key);
      for (const m of it.members || []) st.read[m.key] = num(m.at);
    }
    save(prune(st, Date.now()), email);
    for (const it of lastModel.items) if (keys.has(it.key)) it.unread = false;
    lastModel.unread = lastModel.items.filter((it) => it.unread).length;
    drawCount(lastModel.unread);
  }
  // A line tapped: "Checked" from then on (v237 review R3-3).
  function markDone(it) {
    if (!it || !it.key) return;
    const email = me();
    const st = load(email);
    st.done[it.key] = num(it.at);
    st.read[it.key] = num(it.at);
    for (const m of it.members || []) { st.done[m.key] = num(m.at); st.read[m.key] = num(m.at); }
    save(prune(st, Date.now()), email);
    for (const x of lastModel.items) if (x.key === it.key) { x.done = true; x.unread = false; }
  }

  function setOff(kind, isOffNow) {
    const email = me();
    const st = load(email);
    if (isOffNow) st.off[kind] = true; else delete st.off[kind];
    save(st, email);
  }
  const isOff = (kind) => !!load().off[kind];

  // ---------- the bell ----------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const BELL = 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0';
  function bell(id) {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = id;
    b.className = 'icon-btn whats-new-btn hidden';
    b.setAttribute('aria-label', 'What\'s new');
    b.title = 'What\'s new';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'whats-new-icon');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', BELL);
    svg.appendChild(p);
    const count = document.createElement('span');
    count.className = 'whats-new-count hidden';
    count.setAttribute('aria-hidden', 'true');
    b.append(svg, count);
    b.addEventListener('click', () => { open().catch(() => {}); });
    return b;
  }
  function placeBells() {
    if (!document.body) return;
    const show = roleOf(who()) !== 'none';
    const top = document.querySelector('#view-joblist > .topbar');
    if (top && !document.getElementById('whats-new-btn')) {
      const h1 = top.querySelector('h1');
      const b = bell('whats-new-btn');
      if (h1 && h1.nextSibling) top.insertBefore(b, h1.nextSibling); else top.appendChild(b);
    }
    const acts = document.querySelector('#desk-bar .desk-actions');
    if (acts && !document.getElementById('desk-whats-new')) acts.insertBefore(bell('desk-whats-new'), acts.firstChild);
    for (const id of ['whats-new-btn', 'desk-whats-new']) {
      const b = document.getElementById(id);
      if (b) b.classList.toggle('hidden', !show);
    }
  }
  function drawCount(n) {
    placeBells();
    for (const id of ['whats-new-btn', 'desk-whats-new']) {
      const b = document.getElementById(id);
      if (!b) continue;
      const c = b.querySelector('.whats-new-count');
      if (c) {
        c.textContent = n > 9 ? '9+' : String(n);
        c.classList.toggle('hidden', !(n > 0));
      }
      const words = n > 0 ? `What's new, ${n} new` : 'What\'s new';
      b.setAttribute('aria-label', words);
      b.title = words;
    }
  }

  // ---------- the list ----------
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
  const panelEl = () => document.getElementById('whats-new-panel');

  const deskOn = () => !!(window.Desk && typeof window.Desk.isOn === 'function' && window.Desk.isOn());
  // v237 review (R3-4): opened from the job list on a phone, an invoice or a
  // quote goes Back straight to the job list, where the bell is (not to the
  // invoice's job, or the quotes list). A PC's Back already goes Home.
  let openedFromList = false;
  const backToList = () => { if (window.showJobListView) window.showJobListView(); };
  // v244 (L7): opened from Home on a PC, a quote goes Back to Home (not the
  // quotes list).
  let openedFromHome = false;
  const backToHome = () => { if (window.HomeUI && window.HomeUI.open) window.HomeUI.open(); };
  async function openRef(ref, fromList, fromHome) {
    if (!ref) return;
    try {
      if (ref.type === 'job') { if (window.showJobViewById) await window.showJobViewById(ref.id); return; }
      if (ref.type === 'jobs') {
        if (window.TabBar && window.TabBar.go && !deskOn()) window.TabBar.go('jobs');
        else { if (window.TodayUI) window.TodayUI.setTab('all'); if (window.showJobListView) window.showJobListView(); }
        return;
      }
      const back = fromList && !deskOn() ? backToList : null;
      if (ref.type === 'invoice' && window.InvoiceUI) {
        if (window.InvoiceUI.openById) await window.InvoiceUI.openById(ref.id, back ? { back } : undefined);
        else if (ref.jobId) await window.InvoiceUI.open(ref.jobId);
        return;
      }
      if (ref.type === 'quote' && window.QuotesUI && window.QuotesUI.openQuote) { await window.QuotesUI.openQuote(ref.id, back || (fromHome && deskOn() ? backToHome : undefined)); }
      if (ref.type === 'order' && window.ClientOrders && window.ClientOrders.show) { await window.ClientOrders.show(ref.id); }
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'whats new: opening ' + ref.type);
    }
  }

  // The kinds this person may see, and how many of them are switched off.
  function offState() {
    const w = who();
    const kinds = kindsFor(roleOf(w), w.parts);
    const off = load().off;
    const n = kinds.filter((k) => off[k]).length;
    return { all: kinds.length > 0 && n === kinds.length, some: n > 0 };
  }
  function showKinds(open) {
    const kinds = document.getElementById('whats-new-kinds');
    const choose = document.getElementById('whats-new-choose');
    if (!kinds) return;
    kinds.classList.toggle('hidden', !open);
    if (choose) choose.setAttribute('aria-expanded', String(!!open));
    if (open) drawKinds();
  }

  let tapping = false;
  function drawList(model) {
    const list = document.getElementById('whats-new-list');
    if (!list) return;
    list.textContent = '';
    // v237 review (R3-1): a kind switched off is said, never taken for
    // "nothing new"; everything off opens the switches.
    const offNow = offState();
    const note = document.getElementById('whats-new-off-note');
    if (note) {
      note.textContent = offNow.all ? '' : 'Some are switched off. Choose what shows to see them.';
      note.classList.toggle('hidden', offNow.all || !offNow.some);
    }
    if (!model.items.length) {
      list.appendChild(el('li', {
        class: 'empty-hint whats-new-empty', id: 'whats-new-empty',
        text: offNow.all ? 'You\'ve switched everything off. Tick what you want to see below.' : 'Nothing new in the last 30 days.',
      }));
      if (offNow.all) {
        const kinds = document.getElementById('whats-new-kinds');
        if (kinds && kinds.classList.contains('hidden')) showKinds(true);
      }
      return;
    }
    for (const it of model.items) {
      const b = el('button', {
        type: 'button', class: `whats-new-item${it.unread ? ' is-new' : ''}${it.done && !it.unread ? ' is-done' : ''}`,
        'data-key': it.key, 'data-kind': it.kind, 'data-ref': it.ref ? `${it.ref.type}:${it.ref.id || ''}` : '',
      }, [
        el('span', { class: 'whats-new-dot', 'aria-hidden': 'true' }),
        el('span', { class: 'whats-new-text', text: it.text }),
        el('span', { class: 'whats-new-when', text: `${it.unread ? 'New · ' : (it.done ? 'Checked · ' : '')}${whenWords(it, model.now)}` }),
      ]);
      b.addEventListener('click', async () => {
        if (tapping) return;
        tapping = true;
        try {
          const fromList = openedFromList;
          const fromHome = openedFromHome;
          markDone(it);
          close();
          await openRef(it.ref, fromList, fromHome);
        } finally {
          setTimeout(() => { tapping = false; }, 400);
        }
      });
      list.appendChild(el('li', { class: 'whats-new-row' }, [b]));
    }
  }

  function drawKinds() {
    const box = document.getElementById('whats-new-kinds');
    if (!box) return;
    box.textContent = '';
    const w = who();
    const role = roleOf(w);
    const st = load();
    for (const key of kindsFor(role, w.parts)) {
      const k = KINDS.find((x) => x.key === key);
      const input = el('input', { type: 'checkbox', id: `whats-new-kind-${key}`, 'data-kind': key });
      input.checked = !st.off[key];
      input.addEventListener('change', async () => {
        setOff(key, !input.checked);
        // Switched off: gone from the list at once, not after the recount
        // (a slow phone with years of jobs took seconds).
        if (!input.checked && panelEl()) {
          drawList({ ...lastModel, items: (lastModel.items || []).filter((it) => it.kind !== key) });
        }
        const m = await refresh();
        if (!panelEl()) return;
        drawList(m);
        // On the screen now: looked at, as when the list opens (R3-2).
        markRead(m.items);
      });
      const row = el('label', { class: 'whats-new-kind' }, [
        input, el('span', { text: role === 'admin' ? k.label : (k.techLabel || k.label) }),
      ]);
      // A tap on the words ticks the box here, not by the browser passing it
      // on: Chromium 129 (GitHub's test browser) did not pass it on.
      row.addEventListener('click', (e) => {
        if (e.target === input) return;
        e.preventDefault();
        input.checked = !input.checked;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      box.appendChild(row);
    }
  }

  let opening = false;
  async function open() {
    if (opening) return;
    const existing = panelEl();
    if (existing) return;
    opening = true;
    // A line tapped in the last list does not hold up this one.
    tapping = false;
    try {
      const sheet = document.getElementById('more-sheet');
      if (sheet && !sheet.classList.contains('hidden')) sheet.classList.add('hidden');
      const role = roleOf(who());
      if (role === 'none') return;
      // Where it was opened from: the job list on a phone (R3-4).
      const jl = document.getElementById('view-joblist');
      openedFromList = !deskOn() && !!jl && !jl.classList.contains('hidden');
      // v244 (L7): or Home on a PC.
      const home = document.getElementById('view-home');
      openedFromHome = deskOn() && !!home && !home.classList.contains('hidden');
      const list = el('ul', { class: 'whats-new-list', id: 'whats-new-list', 'aria-live': 'polite' });
      const note = el('p', { class: 'business-hint whats-new-off hidden', id: 'whats-new-off-note' });
      const choose = el('button', { type: 'button', class: 'link-btn whats-new-choose', id: 'whats-new-choose', 'aria-expanded': 'false', 'aria-controls': 'whats-new-kinds', text: 'Choose what shows' });
      const kinds = el('fieldset', { class: 'whats-new-kinds hidden', id: 'whats-new-kinds' });
      const closeBtn = el('button', { type: 'button', class: 'btn btn-secondary full', id: 'whats-new-close', text: 'Close' });
      // The lines and the switches scroll; Close stays in sight below them
      // on a short screen (v237 review R3-6).
      const body = el('div', { class: 'whats-new-body', id: 'whats-new-body' }, [list, note, choose, kinds]);
      const card = el('div', { class: 'business-card whats-new-card' }, [
        el('h2', { text: 'What\'s new' }),
        el('p', { class: 'business-hint whats-new-hint', text: role === 'admin'
          ? 'The last 30 days. Tap a line to open it. Nothing here is sent to anyone.'
          : 'Jobs given to you in the last 30 days. Tap one to open it.' }),
        body, closeBtn,
      ]);
      const panel = el('section', { id: 'whats-new-panel', class: 'modal whats-new-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'What\'s new' }, [card]);
      // A double tap on Choose what shows opens it once (v237 review R3-5).
      let chosenAt = -1e9;
      const tick = () => (window.performance && typeof window.performance.now === 'function' ? window.performance.now() : Date.now());
      choose.addEventListener('click', () => {
        const t = tick();
        if (t - chosenAt < 400) return;
        chosenAt = t;
        showKinds(kinds.classList.contains('hidden'));
      });
      closeBtn.addEventListener('click', () => close());
      // A tap on the dark around the card puts it away (R3-6).
      panel.addEventListener('click', (e) => { if (e.target === panel) close(); });
      list.appendChild(el('li', { class: 'empty-hint', text: 'Loading…' }));
      document.body.appendChild(panel);
      // The second tap of a double tap on the bell must not open a line.
      if (window.Dialog && typeof window.Dialog.armTapGuard === 'function') window.Dialog.armTapGuard();
      const model = await refresh();
      if (!panelEl()) return;
      drawList(model);
      markRead(model.items);
      // Then ask the server about links and signatures, and show anything new.
      if (role === 'admin') {
        readServer(false).then(async (changed) => {
          if (!changed || !panelEl()) return;
          const m = await refresh();
          if (!panelEl()) return;
          drawList(m);
          markRead(m.items);
        }).catch(() => {});
      }
    } finally {
      opening = false;
    }
  }
  function close() {
    const p = panelEl();
    if (p) p.remove();
  }

  // ---------- the demo: a few to see ----------
  async function seedDemo() {
    if (!window.IS_DEMO || !window.DB) return false;
    const email = me();
    const st = load(email);
    const jobs = await window.DB.getJobs();
    const invoices = window.DB.getAllInvoices ? await window.DB.getAllInvoices() : [];
    // Seeded once; again only if the demo's jobs were made afresh since.
    const ids = new Set([...jobs.map((j) => j && j.id), ...invoices.map((i) => i && i.id)]);
    if (st.demoSeeded && (st.events.some((e) => ids.has(e.id)) || st.opened.some((r) => ids.has(r.jobId)))) return false;
    if (!jobs.length) return false;
    const now = Date.now();
    const H = 3600000;
    const alex = 'alex@samplepest.example';
    const booked = jobs.filter((j) => j && num(j.scheduledAt) > now && j.status !== 'completed')
      .sort((a, b) => num(a.scheduledAt) - num(b.scheduledAt));
    const done = jobs.filter((j) => j && j.status === 'completed').sort((a, b) => num(b.inspectionEndedAt) - num(a.inspectionEndedAt));
    const paid = invoices.filter((i) => i && isPaid(i) && !isVoided(i));
    const out = blank(0);
    out.primed = true;
    out.demoSeeded = true;
    out.off = st.off || {};
    if (booked[0]) out.events.push({ kind: 'booked', id: booked[0].id, at: now - 25 * 60000, by: 'demo-alex', byEmail: alex });
    if (paid[0]) out.events.push({ kind: 'paid', id: paid[0].id, at: now - 2 * H });
    if (done[0]) out.opened.push({ jobId: done[0].id, n: 3, at: now - 50 * 60000 });
    if (done[1]) out.opened.push({ jobId: done[1].id, n: 1, at: now - 26 * H });
    if (booked[1]) out.signed.push({ jobId: booked[1].id, kind: 'agreement', at: now - 5 * H });
    out.serverAt = now;
    save(out, email);
    await refresh();
    return true;
  }

  // ---------- keeping the count current ----------
  function wire() {
    placeBells();
    refresh().catch(() => {});
    document.addEventListener('scope-sync-state', () => { refresh().catch(() => {}); });
    document.addEventListener('scope-org', () => { refresh().catch(() => {}); });
    document.addEventListener('scope-desk', () => { refresh().catch(() => {}); });
    document.addEventListener('scope-job-requests', () => { refresh().catch(() => {}); });
    document.addEventListener('scope-quotes-counts', () => { refresh().catch(() => {}); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh().catch(() => {}); });
    if (window.Sync && typeof window.Sync.onAuthChange === 'function') {
      window.Sync.onAuthChange(() => { close(); for (const k of Object.keys(cache)) delete cache[k]; refresh().catch(() => {}); });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();

  window.WhatsNew = {
    KINDS, KEEP_MS, FRESH_MS, XERO_FRESH_MS, GROUP_MS, GROUP_MIN, MAX_ITEMS, SERVER_EVERY_MS,
    build, kindsFor, pulled, afterSync, readServer, refresh, open, close, markRead, markDone,
    setOff, isOff, seedDemo, bookedWords, whenLabel, whenWords,
    count: () => lastModel.unread,
    model: () => lastModel,
    keyFor,
    // For the suite.
    _load: (email) => load(email),
    _save: (st, email) => save(st, email),
    _reset(email) { try { localStorage.removeItem(keyFor(email === undefined ? me() : email)); } catch (e) { /* nothing kept */ } for (const k of Object.keys(cache)) delete cache[k]; lastModel = { items: [], unread: 0, now: Date.now() }; },
    _prime(email) { const e = email === undefined ? me() : email; const st = load(e); st.primed = true; save(st, e); },
    _useClient(c) { testClient = c || null; },
    _setOnline(v) { onlineOverride = v === null || v === undefined ? null : !!v; },
  };
})();
