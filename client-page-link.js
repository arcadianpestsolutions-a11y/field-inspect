// ---------------------------------------------------------------------------
// client-page-link.js - "Client page": one link per client (v232).
//
// NAMING    Called "Client page" everywhere on screen, never "Client link":
//           that is the job screen's own per-job link (client-link.js), and
//           turning one off does not turn off the other.
//
// PURPOSE   Tal, 15 Dec 2026, step 4: "client portal accounts". On a
//           client's card the owner makes ONE link that shows the client
//           everything already shared with them, in one place:
//           portal.html?c=<token> (the client-portal function's ?c= path,
//           supabase/functions/_shared/client-links.js).
//           What the page shows: their jobs that already have a live link of
//           their own (each opens that job's page as before), their quotes
//           sent with a live link, their booked visits (day, time, service)
//           once they have been told about them for that time (v234), the
//           invoices emailed to them (v234) and the business's details.
//           Nothing else, and nothing new: a job never sent to them stays
//           off it.
// HERE      Owner only (admin, never a technician or subcontractor; the
//           server's rules say the same, migration 076). Make a client link
//           (works 12 months), Copy link, Send to client (the person's own
//           Messages or email opens with the words filled in: quick-texts.js
//           openComposer; Scope sends nothing), Turn off link (asks first).
//           Shows when it was last opened and when it was last sent.
//           v240: "Let them order inspections from this page" (off until
//           ticked; client_links.orders_on, migration 081): their page
//           offers "Order an inspection" (client-orders.js has the office's
//           side).
// SIGNAL    Making, sending's record and turning off need signal; it says so
//           plainly. Nothing here is kept on the device, so nothing breaks
//           offline: the card just says to try again with signal.
// DEMO      No server: a made-up link opens a sample page
//           (portal.html?demo=1&kind=client) in the business's name and
//           colour. Nothing leaves the device.
// STORED    public.client_links (migration 076): token, client, when it
//           ends, turned off, opened (count, last) and shares
//           [{ via: 'text' | 'email' | 'copy', at, by }] (newest 20).
// EXPOSES   window.ClientPageLink = { renderClientSection, clear, current, make,
//           turnOff, words, urlFor, mayUse, LIFETIME_DAYS, SECTION_ID }
// DEPENDS   Common, Dialog (tap guard), QuickTexts.openComposer,
//           ServiceReminders (greeting, contact, copyWords), Org, Sync
//           (isAdmin, currentUser, pushClient), Subcontractor, ErrorLog.
// TESTS     tests/run-tests.js - "(v232 client link ...)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.ClientPageLink) return;

  const DAY = 86400000;
  const LIFETIME_DAYS = 365;
  const SECTION_ID = 'client-page-link-section';
  const SHARES_MAX = 20;
  const COLUMNS = 'id, token, client_id, expires_at, revoked_at, created_at, created_by_email, last_seen_at, view_count, shares';
  // v240: the owner's "Let them order inspections" switch (migration 081).
  // Read when the server has it; until then the tick is not offered.
  const ORDERS_COLUMN = 'orders_on';
  let ordersMissing = false;
  const ordersColumnMissing = (e) => !!e && /orders_on/.test(String(e.message || e.details || '')) && (String(e.code) === '42703' || String(e.code) === 'PGRST204' || /does not exist|could not find/i.test(String(e.message || '')));

  const supa = () => window.supabaseClient || null;
  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  const isSub = () => !!(window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub());
  const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  const lower = (s) => String(s || '').toLowerCase();

  // The owner: never a subcontractor; the demo is the owner; signed in, an
  // admin. As the records pack (records-pack.js mayMake).
  function mayUse() {
    if (isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (!S || typeof S.isAdmin !== 'function') return true;
    try { return !!S.isAdmin(); } catch (e) { return false; }
  }

  function randomToken() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Built from where the app is served, as client-link.js does.
  const base = () => location.href.replace(/[^/]*([?#].*)?$/, '');
  const urlFor = (token) => `${base()}portal.html?c=${token}`;

  // `off`: the sample of what a turned-off link shows.
  // `orders`: the sample of an agent's page with ordering switched on (v240).
  function demoUrl(off, orders) {
    const o = window.Org && window.Org.get ? window.Org.get() : {};
    // v246 review (R2-4): the sample page shows the demo's own payment lines.
    if (window.PaymentDetails && window.PaymentDetails.keepForDemo) window.PaymentDetails.keepForDemo();
    const name = (window.Org && window.Org.businessName && window.Org.businessName()) || '';
    const q = new URLSearchParams({ demo: '1', kind: 'client' });
    if (off) q.set('off', '1');
    if (orders && !off) q.set('orders', '1');
    // v241: and times to pick, when Settings > Online booking is on.
    if (orders && !off && o && o.orderTimesOn === true) q.set('times', '1');
    if (name) q.set('n', name);
    if (/^#[0-9a-f]{6}$/i.test(String((o && o.brandColour) || ''))) q.set('c', o.brandColour);
    return `${base()}portal.html?${q.toString()}`;
  }

  function myEmail() {
    try {
      const u = window.Sync && typeof window.Sync.currentUser === 'function' ? window.Sync.currentUser() : null;
      return u && u.email ? lower(u.email) : '';
    } catch (e) { return ''; }
  }
  function bizName() {
    try { return (window.Org && window.Org.businessName && window.Org.businessName()) || ''; } catch (e) { return ''; }
  }

  // What went wrong, in words for the person holding the phone.
  function problemOf(err) {
    const raw = String((err && (err.message || err.details)) || err || '');
    const code = String((err && err.code) || '');
    if (code === '42P01' || code === 'PGRST205' || /relation .*client_links.* does not exist|could not find the table|schema cache/i.test(raw)) {
      // v246 (audit PROD-15): nobody named; the detail is in the problem log.
      return 'Client pages are not ready on Scope\'s server yet. Try again later, or tell Scope support in Help > Report a problem.';
    }
    if (code === '23503' || /client_links_client_id_fkey/i.test(raw)) {
      return 'This client has not reached Scope\'s server yet. Wait a minute for it to sync, then try again.';
    }
    if (code === '42501' || /permission denied|row-level security|not one of your business/i.test(raw)) {
      return 'Only the owner can make or turn off a client page. Sign in as the owner and try again.';
    }
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(raw) || navigator.onLine === false) {
      return 'This needs signal. Try again when you have signal.';
    }
    if (/jwt|not authenticated/i.test(raw)) return 'Sign in again, then try again.';
    return 'That did not work. Try again in a moment.';
  }

  // ---------- Reading and writing the link (signed in, online) ----------
  // Demo links live in this page only. demoOff: clients whose sample link
  // was turned off, so the card can show what the client would see now.
  const demoLinks = new Map();
  const demoOff = new Set();

  // The link that is not turned off and has not ended, or null.
  async function current(clientId) {
    if (window.IS_DEMO) return demoLinks.get(clientId) || null;
    const c = supa();
    if (!c) return null;
    // No signal: not even asked; the card says it needs signal.
    if (navigator.onLine === false) throw new Error('Failed to fetch');
    const read = (cols) => c.from('client_links')
      .select(cols)
      .eq('client_id', clientId)
      .is('revoked_at', null)
      .order('created_at', { ascending: false })
      .limit(1);
    let { data, error } = await read(ordersMissing ? COLUMNS : `${COLUMNS}, ${ORDERS_COLUMN}`);
    // v240: a server without migration 081: read as before, no tick.
    if (error && !ordersMissing && ordersColumnMissing(error)) {
      ordersMissing = true;
      ({ data, error } = await read(COLUMNS));
    } else if (!error) ordersMissing = false;
    if (error) throw error;
    const row = (data || [])[0] || null;
    return row && Number(row.expires_at) > Date.now() ? row : null;
  }

  // Makes the link. A link that ended but was never turned off is turned off
  // first (one link not turned off per client, migration 076).
  async function make(client) {
    if (!client || !client.id) throw new Error('No client');
    if (!mayUse()) { const e = new Error('Only the owner can make a client page.'); e.code = '42501'; throw e; }
    const now = Date.now();
    if (window.IS_DEMO) {
      // v240: the sample agent's page shows ordering switched on, so the
      // demo shows both sides; anyone else's starts off, as a real link.
      const row = { id: `demo-${client.id}`, token: 'demo', client_id: client.id, expires_at: now + LIFETIME_DAYS * DAY, revoked_at: null, created_at: now, created_by_email: '', last_seen_at: null, view_count: 0, shares: [], orders_on: client.contactType === 'agent', demo: true };
      demoLinks.set(client.id, row);
      demoOff.delete(client.id);
      return row;
    }
    const c = supa();
    if (!c) { const e = new Error('Sign in'); e.code = 'signed-out'; throw e; }
    if (navigator.onLine === false) throw new Error('Failed to fetch');
    // The client's record goes up first, so the server knows them.
    if (window.Sync && typeof window.Sync.pushClient === 'function') {
      try { await window.Sync.pushClient(client); } catch (e) { /* the insert below says if it did not */ }
    }
    {
      const { error } = await c.from('client_links')
        .update({ revoked_at: now })
        .eq('client_id', client.id)
        .is('revoked_at', null)
        .lt('expires_at', now);
      if (error) throw error;
    }
    const row = { token: randomToken(), client_id: client.id, expires_at: now + LIFETIME_DAYS * DAY };
    const { error } = await c.from('client_links').insert(row);
    if (error) {
      // Made a moment ago on another device, or by a second tap: use that one.
      if (String(error.code) === '23505') {
        const there = await current(client.id);
        if (there) return there;
      }
      throw error;
    }
    const saved = await current(client.id).catch(() => null);
    return saved || { ...row, revoked_at: null, created_at: now, created_by_email: myEmail(), last_seen_at: null, view_count: 0, shares: [] };
  }

  // v240: the owner lets this client order inspections from their page (or
  // stops it). Needs signal; the demo keeps it on the sample link.
  async function setOrders(row, on) {
    if (!row) return false;
    if (!mayUse()) { const e = new Error('Only the owner'); e.code = '42501'; throw e; }
    if (row.demo || window.IS_DEMO) { row.orders_on = !!on; return true; }
    const c = supa();
    if (!c) { const e = new Error('Sign in'); e.code = 'signed-out'; throw e; }
    if (navigator.onLine === false) throw new Error('Failed to fetch');
    const { error } = await c.from('client_links').update({ orders_on: !!on }).eq('id', row.id).is('revoked_at', null);
    if (error) throw error;
    row.orders_on = !!on;
    return true;
  }

  async function turnOff(row) {
    if (!row) return false;
    if (!mayUse()) { const e = new Error('Only the owner'); e.code = '42501'; throw e; }
    if (row.demo || window.IS_DEMO) { demoLinks.delete(row.client_id); demoOff.add(row.client_id); return true; }
    const c = supa();
    if (!c) { const e = new Error('Sign in'); e.code = 'signed-out'; throw e; }
    const { error } = await c.from('client_links')
      .update({ revoked_at: Date.now() })
      .eq('id', row.id)
      .is('revoked_at', null);
    if (error) throw error;
    return true;
  }

  // Notes that it was opened in Messages or email, or copied. Best effort:
  // the message is the person's, and a record that cannot be saved without
  // signal never stops it.
  async function noteShare(row, via) {
    const entry = { via, at: Date.now(), by: myEmail() };
    const shares = (Array.isArray(row.shares) ? row.shares : []).concat([entry]).slice(-SHARES_MAX);
    row.shares = shares;
    if (row.demo || window.IS_DEMO) return true;
    const c = supa();
    if (!c) return false;
    try {
      const { error } = await c.from('client_links').update({ shares }).eq('id', row.id);
      if (error) throw error;
      return true;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'client link: note share');
      return false;
    }
  }

  // The words: short, plain, the link at the end.
  // v240: with ordering on, it says they can order there too.
  function words(client, url, ordersOn) {
    const SR = window.ServiceReminders;
    const hi = SR && SR.greeting ? SR.greeting({}, client) : 'Hi there';
    const biz = bizName();
    return `${hi}, this link has your reports, quotes, invoices and booked visits${biz ? ` with ${biz}` : ''} in one place${ordersOn ? ', and you can order an inspection there too' : ''}: ${url}`;
  }

  // ---------- The card's section ----------
  const make$ = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const button = (text, cls, id) => {
    const b = make$('button', `btn ${cls} full`, text);
    b.type = 'button';
    b.id = id;
    return b;
  };

  let ticket = 0;
  let busy = false;
  let shownClientId = null;

  function openedLine(row) {
    if (row.demo) return 'Demo: no real link is made. The sample shows what your client would see.';
    const seen = Number(row.view_count) > 0 && row.last_seen_at
      ? `Opened ${row.view_count} ${Number(row.view_count) === 1 ? 'time' : 'times'}, last on ${fmtDay(Number(row.last_seen_at))}.`
      : 'Not opened yet.';
    return `Works until ${fmtDay(Number(row.expires_at))}. ${seen}`;
  }
  const VIA = { text: 'by text', email: 'by email', copy: 'copied to send' };
  function sharedLine(row) {
    const list = Array.isArray(row.shares) ? row.shares : [];
    const last = list[list.length - 1];
    if (!last || !last.at) return '';
    return `Last ${last.via === 'copy' ? 'copied to send' : `opened to send ${VIA[last.via] || ''}`.trim()} on ${fmtDay(Number(last.at))}.`;
  }

  // Takes the last client's link off the card the moment another client is
  // opened, so it is never on screen under the next client's name while
  // their card is read.
  function clear() {
    ticket++;
    shownClientId = null;
    const body = document.getElementById('client-page-link');
    if (body) body.remove();
    const wrap = document.getElementById(SECTION_ID);
    if (wrap) wrap.classList.add('hidden');
  }

  // Draws the section on the client's card (clients-ui.js). Hidden for
  // anyone but the owner.
  async function renderClientSection(client, wrap) {
    if (!wrap || !client) return;
    const mine = ++ticket;
    shownClientId = client.id;
    const own = mayUse();
    wrap.classList.toggle('hidden', !own);
    while (wrap.children.length > 1) wrap.lastChild.remove();
    if (!own) return;
    const body = make$('div', 'client-page-link');
    body.id = 'client-page-link';
    body.dataset.clientId = client.id;
    const hint = make$('p', 'business-hint client-page-link-hint', 'Checking…');
    hint.id = 'client-page-link-hint';
    hint.setAttribute('aria-live', 'polite');
    body.appendChild(hint);
    wrap.appendChild(body);

    let row = null;
    let problem = '';
    try {
      if (!window.IS_DEMO && !supa()) problem = 'Sign in to make a client page. It needs signal.';
      else row = await current(client.id);
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'client link: read');
      problem = problemOf(e);
    }
    if (mine !== ticket) return;
    draw(client, body, hint, row, problem);
  }

  function draw(client, body, hint, row, problem) {
    while (body.children.length > 1) body.lastChild.remove();
    const err = make$('p', 'two-step-error client-page-link-error hidden');
    err.id = 'client-page-link-error';
    err.setAttribute('role', 'alert');
    const say = (m) => { err.textContent = m || ''; err.classList.toggle('hidden', !m); };
    // After a tap: drawn where the card shows this client now. The card may
    // have been drawn again meanwhile (a sync, the list), and a read that
    // started before the tap is dropped, so it cannot put back the old state.
    const redraw = (r, p) => {
      if (shownClientId !== client.id) return;
      const live = body.isConnected ? body : document.getElementById('client-page-link');
      if (!live || live.dataset.clientId !== client.id) return;
      ticket++;
      draw(client, live, live.querySelector('.client-page-link-hint') || hint, r, p);
    };

    if (!row) {
      hint.textContent = 'One page where this client sees the visits they have been told about, the quotes and invoices you have emailed them, and each report whose own link they have already opened. '
        + `It works for 12 months and you can turn it off at any time. Making it needs signal.`;
      const mk = button('Make a client page link', 'btn-outline', 'client-page-link-make');
      mk.addEventListener('click', async () => {
        if (busy) { toast('Already making the link.'); return; }
        busy = true;
        mk.disabled = true;
        say('');
        try {
          const made = await make(client);
          toast(made.demo ? 'Demo: a sample client page link is ready. Nothing was sent.' : 'Client page link made');
          redraw(made, '');
        } catch (e) {
          if (window.ErrorLog) window.ErrorLog.note(e, 'client link: make');
          say(e && e.code === 'signed-out' ? 'Sign in to make a client page. It needs signal.' : problemOf(e));
          mk.disabled = false;
        } finally { busy = false; }
      });
      body.append(mk);
      // Demo, just turned off: the sample of what the client sees now.
      if (window.IS_DEMO && demoOff.has(client.id)) {
        const offUrl = demoUrl(true);
        const seeOff = button('See what your client sees now', 'btn-secondary', 'client-page-link-sample-off');
        seeOff.addEventListener('click', () => {
          if (window.IS_TEST) { window.__clientPageLinkOpened = offUrl; return; }
          const w = window.open(offUrl, '_blank');
          if (w) { try { w.opener = null; } catch (e) { /* only a nicety */ } } else toast('Allow pop-ups to open the sample.');
        });
        body.appendChild(seeOff);
      }
      body.appendChild(err);
      if (problem) say(problem);
      return;
    }

    // The demo's sample link is made again at each tap (v241 review
    // R3-241-2: Settings > Online booking changed while this client was
    // open, and the sample went on without, or with, the times).
    const urlNow = () => (row.demo ? demoUrl(false, row.orders_on === true) : urlFor(row.token));
    const url = urlNow();
    const fresh = () => { const u = urlNow(); if (box.value !== u) box.value = u; return u; };
    hint.textContent = openedLine(row);
    const box = make$('input', 'client-page-link-url');
    box.id = 'client-page-link-url';
    box.type = 'text';
    box.readOnly = true;
    box.value = url;
    box.setAttribute('aria-label', 'The client page link');
    const shared = make$('p', 'business-hint client-page-link-shared', sharedLine(row));
    shared.id = 'client-page-link-shared';
    shared.classList.toggle('hidden', !shared.textContent);
    const warn = make$('p', 'business-hint client-page-link-warn', 'It shows the visits they have been told about, the quotes and invoices you have emailed them, and each report whose own link they have already opened. Anyone with this link can see these, so send it to this client only.');

    const actions = make$('div', 'client-page-link-actions');
    const copy = button('Copy link', 'btn-secondary', 'client-page-link-copy');
    const send = button('Send to client', 'btn-primary', 'client-page-link-send');
    const off = button('Turn off client page', 'btn-secondary', 'client-page-link-off');
    copy.addEventListener('click', async () => {
      try {
        if (window.IS_TEST) throw new Error('no clipboard in the suite');
        await navigator.clipboard.writeText(fresh());
        toast('Link copied');
      } catch (e) {
        box.select();
        toast('The link is selected. Copy it with your keyboard.');
      }
    });
    let sending = false;
    send.addEventListener('click', async () => {
      if (sending || busy) return;
      const Q = window.QuickTexts;
      if (!Q || !Q.openComposer) { toast('That could not be opened. Copy the link instead.'); return; }
      sending = true;
      try {
        const SR = window.ServiceReminders;
        const who = SR && SR.contact ? SR.contact({}, client) : { mobile: '', email: '' };
        const biz = bizName();
        const name = (window.Clients && window.Clients.labelFor ? window.Clients.labelFor(client) : client.name) || 'the client';
        const pending = Q.openComposer({
          title: 'Send the client page link',
          name,
          mobile: who.mobile,
          email: who.email,
          text: words(client, fresh(), row.orders_on === true),
          subject: biz ? `Your reports and quotes from ${biz}` : 'Your reports and quotes',
          how: who.mobile || who.email
            ? `Your ${who.mobile ? 'Messages' : 'email'} app opens with this filled in. Nothing is sent until you press send there.`
            : 'There is no mobile or email for this client. Copy the text and send it your own way.',
          onOpened: async (how, text, result) => {
            const viaKey = how === 'email' ? 'email' : (how === 'copy' ? 'copy' : 'text');
            await noteShare(row, viaKey);
            if (how === 'copy') return;
            toast(result === 'demo'
              ? `Demo: your ${how === 'email' ? 'email' : 'Messages'} app would open with this text. Nothing is sent from the demo.`
              : `Press send in ${how === 'email' ? 'your email' : 'Messages'}.`);
          },
        });
        sending = false; // the panel is up: it is under the finger now
        const via = await pending;
        if (via) redraw(row, '');
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'client link: send');
        toast('That could not be opened. Copy the link instead.');
      } finally { sending = false; }
    });
    let asking = false;
    off.addEventListener('click', async () => {
      if (asking || busy) return;
      asking = true;
      try {
        const ask = window.Common && window.Common.askConfirm;
        const yes = ask ? await ask('Your client will not be able to open this page any more. The links you sent for each report and quote still work: turn those off on each job\'s Client link. You can make a new client page link at any time.',
          { title: 'Turn off the client page?', okLabel: 'Turn off', cancelLabel: 'Keep it', danger: true }) : true;
        if (!yes) return;
        busy = true;
        off.disabled = true;
        say('');
        await turnOff(row);
        toast(row.demo ? 'Demo: turned off. A real link would now say it is no longer available. A copied sample still opens, because it is only a sample.' : 'Client page turned off');
        redraw(null, '');
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'client link: turn off');
        say(e && e.code === 'signed-out' ? 'Sign in to turn off the client page. It needs signal.' : problemOf(e));
        off.disabled = false;
      } finally { asking = false; busy = false; }
    });
    actions.append(send, copy);
    if (row.demo) {
      const sample = button('See the sample page', 'btn-secondary', 'client-page-link-sample');
      sample.addEventListener('click', () => {
        const u = fresh();
        if (window.IS_TEST) { window.__clientPageLinkOpened = u; return; }
        const w = window.open(u, '_blank');
        if (w) { try { w.opener = null; } catch (e) { /* only a nicety */ } } else toast('Allow pop-ups to open the sample, or copy the link.');
      });
      actions.appendChild(sample);
    }
    actions.appendChild(off);

    // v240: ordering from the page (client-orders.js, migration 081). Off
    // until ticked. Not offered before the server has the switch.
    let ordersRow = null;
    if (!ordersMissing || row.demo) {
      ordersRow = make$('div', 'client-page-link-orders');
      const lab = make$('label', 'business-toggle client-page-link-orders-toggle');
      const tick = make$('input');
      tick.type = 'checkbox';
      tick.id = 'client-page-link-orders';
      tick.checked = row.orders_on === true;
      lab.append(tick, document.createTextNode(' Let them order inspections from this page'));
      const why = make$('p', 'business-hint client-page-link-orders-hint',
        'For agents and property managers. Orders come to you on Home to book or decline, with the place, the days that suit and how to get in. Nothing is booked or sent until you book it.');
      let saving = false;
      tick.addEventListener('change', async () => {
        if (saving) { tick.checked = row.orders_on === true; return; }
        saving = true;
        const want = tick.checked;
        tick.disabled = true;
        say('');
        try {
          await setOrders(row, want);
          toast(want
            ? (row.demo ? 'Demo: ordering is on. See the sample page to try it. Nothing is sent.' : 'Ordering is on. Their page now has "Order an inspection".')
            : 'Ordering is off. Their page no longer offers it.');
          redraw(row, '');
        } catch (e) {
          if (window.ErrorLog) window.ErrorLog.note(e, 'client link: ordering switch');
          tick.checked = row.orders_on === true;
          say(e && e.code === 'signed-out' ? 'Sign in to change this. It needs signal.' : problemOf(e));
        } finally { saving = false; tick.disabled = false; }
      });
      ordersRow.append(lab, why);
    }
    body.append(box, shared, warn);
    if (ordersRow) body.appendChild(ordersRow);
    body.append(actions, err);
    if (problem) say(problem);
  }

  window.ClientPageLink = { renderClientSection, clear, current, make, turnOff, setOrders, noteShare, words, urlFor, demoUrl, mayUse, problemOf, LIFETIME_DAYS, SECTION_ID };
})();
