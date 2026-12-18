// ---------------------------------------------------------------------------
// builds-ui.js - the Builds board (v239), over builds.js.
//
// WHERE IT SHOWS
//   - More > Builds, phone and PC, for the owner and the office: every
//     builder's open builds, one card each, its stages in order (done with
//     the job that did it, booked with the day, or what to book next), and
//     the builds handed over, folded away under "Handed over".
//   - A builder's client card: "See their builds", the same board for that
//     builder only. Back goes back to the card.
// WHAT A TAP DOES
//   - A stage that has a job: opens that job (Back comes back here).
//   - A signed certificate: opens it (Back comes back here).
//   - "Book pre-slab", "Book post-slab", "Book the inspection": New Job,
//     filled in for that stage (app.js openNewJobForBuild). Nothing is
//     booked or sent until the person saves it.
//   - "+ Add a build": a builder, an address and the lot, saved as one of
//     the builder's locations (the same list as on their client card).
// A technician and a subcontractor have no Builds (More hides it, and the
// screen will not open for them). Nothing here sends anything to anyone.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const view = document.getElementById('view-builds');
  const B = () => window.Builds;
  const toast = (m) => (window.Common ? window.Common.toast(m) : null);

  function make(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(cls, text, id) {
    const b = make('button', cls, text);
    b.type = 'button';
    if (id) b.id = id;
    return b;
  }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;

  // The owner and the office: not a subcontractor; an admin when signed in;
  // the demo and a phone with no cloud are the whole app (clients-ui.js
  // isOwner, the same rule).
  function canUse() {
    if (window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (S && typeof S.isAdmin === 'function') return !!S.isAdmin();
    return true;
  }

  // "3 Dec" (the year when it is not this one); with a time for a booking.
  function fmtDay(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const same = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString('en-AU', same ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function fmtWhen(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const t = d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, '').toLowerCase().replace(':00', '');
    return `${d.toLocaleDateString('en-AU', { weekday: 'short' })} ${fmtDay(ms)}, ${t}`;
  }

  // ---------- The screen ----------
  let builderId = '';
  let backTo = null;
  let showHanded = false;
  let drawTicket = 0;
  let lastBuilds = [];
  let busy = false;
  const body = () => document.getElementById('builds-body');
  const shown = () => !!view && !view.classList.contains('hidden');

  // opts: { builderId, from: 'client' }.
  async function open(opts) {
    if (!view || !B()) return;
    if (!canUse()) { toast('The builds board is for the office.'); return; }
    const o = opts || {};
    builderId = o.builderId || '';
    backTo = o.from === 'client' && o.builderId && window.ClientsUI ? (() => window.ClientsUI.openClient(o.builderId)) : null;
    showHanded = false;
    if (window.hideAllAppViews) window.hideAllAppViews();
    view.classList.remove('hidden');
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    await render();
  }
  // Back here from a job, a certificate or New Job: as it was left.
  async function reopen() {
    if (!view || !B() || !canUse()) { if (window.showJobListView) window.showJobListView(); return; }
    if (window.hideAllAppViews) window.hideAllAppViews();
    view.classList.remove('hidden');
    await render();
  }

  async function render() {
    const host = body();
    if (!host || !B()) return;
    const ticket = ++drawTicket;
    const [clients, jobs] = await Promise.all([DB.getClients(), DB.getJobs()]);
    const reports = new Map();
    for (const id of B().jobsToRead(clients, jobs, { builderId })) {
      try {
        const r = await DB.getReport(id);
        if (r) reports.set(id, r);
      } catch (e) { /* drawn without it */ }
    }
    if (ticket !== drawTicket) return;
    const builds = B().list(clients, jobs, reports, { now: Date.now(), builderId });
    lastBuilds = builds;
    draw(host, builds, clients);
  }

  function draw(host, builds, clients) {
    host.textContent = '';
    const builders = clients.filter((c) => B().isBuilder(c));
    const one = builderId ? builders.find((c) => c.id === builderId) : null;
    const sub = document.getElementById('builds-subtitle');
    if (sub) sub.textContent = one ? `${one.name || 'Builder'}: new builds, stage by stage` : 'New builds, stage by stage';

    host.appendChild(make('p', 'builds-hint', 'Worked out from the jobs at each address. Nothing is sent to the builder.'));
    const tools = make('div', 'builds-tools');
    if (builders.length) {
      const add = button('btn btn-outline builds-add', '+ Add a build', 'builds-add-btn');
      add.addEventListener('click', () => openAdd());
      tools.appendChild(add);
    }
    if (builderId) {
      const all = button('btn btn-secondary builds-all', 'All builders', 'builds-all-btn');
      all.addEventListener('click', () => { builderId = ''; backTo = null; render(); });
      tools.appendChild(all);
    }
    if (tools.childNodes.length) host.appendChild(tools);

    if (!builders.length) {
      host.appendChild(make('p', 'empty-hint builds-empty', 'No builders yet. In Clients, open a builder and set Contact type to Builder. Their new builds show here.'));
      return;
    }
    // v239 review (R3-2): a handed-over build that needs something (its
    // inspection overdue, or booked and not done) stays in the open list,
    // not folded away where the owner would never see it.
    const folded = (b) => b.finished && !b.needsAction;
    // (R3-5) Within each builder, the builds that need something first
    // (list() keeps the builders in name order).
    const firstSeen = new Map();
    builds.forEach((b, i) => { if (!firstSeen.has(b.builderId)) firstSeen.set(b.builderId, i); });
    const open = builds.filter((b) => !folded(b)).map((b, i) => ({ b, i }))
      .sort((x, y) => (firstSeen.get(x.b.builderId) - firstSeen.get(y.b.builderId)) || ((y.b.needsAction ? 1 : 0) - (x.b.needsAction ? 1 : 0)) || (x.i - y.i))
      .map((x) => x.b);
    const handed = builds.filter(folded);
    if (!builds.length) {
      host.appendChild(make('p', 'empty-hint builds-empty', 'No builds yet. Add one with + Add a build, or book an installation for a builder.'));
      return;
    }
    if (!open.length) host.appendChild(make('p', 'empty-hint builds-empty', 'Nothing open. Every build here is handed over.'));
    // Grouped by builder, in name order (list() keeps that order).
    let lastBuilder = null;
    const list = make('div', 'builds-list');
    list.id = 'builds-open';
    for (const b of open) {
      if (!builderId && b.builderId !== lastBuilder) {
        list.appendChild(make('h2', 'builds-builder', b.builderName));
        lastBuilder = b.builderId;
      }
      list.appendChild(card(b));
    }
    host.appendChild(list);

    if (handed.length) {
      const toggle = button('btn btn-secondary builds-handed-toggle', '', 'builds-handed-btn');
      const say = () => {
        toggle.textContent = `${showHanded ? 'Hide' : 'Show'} handed over (${handed.length})`;
        toggle.setAttribute('aria-expanded', showHanded ? 'true' : 'false');
      };
      say();
      const wrap = make('div', 'builds-list builds-handed');
      wrap.id = 'builds-handed';
      wrap.hidden = !showHanded;
      for (const b of handed) wrap.appendChild(card(b));
      toggle.addEventListener('click', () => {
        showHanded = !showHanded;
        wrap.hidden = !showHanded;
        say();
      });
      host.append(toggle, wrap);
    }
  }

  function title(b) {
    if (b.label) return b.label;
    return String(b.address || '').split(',')[0] || 'Build';
  }

  // One line for the card: where it is up to.
  function summary(b) {
    const s = b.stages;
    if (b.finished) {
      if (s.inspect.state === 'booked') return `Handed over. Inspection booked ${fmtDay(s.inspect.at)}`;
      if (s.inspect.dueAt) return `Handed over. Next inspection due ${fmtDay(s.inspect.dueAt)}${s.inspect.overdue ? ' (overdue)' : ''}`;
      return 'Handed over';
    }
    if (s.pre.state === 'next') return 'Next: book pre-slab';
    if (s.post.state === 'next') return 'Next: book post-slab';
    // v239 review (R3-1): a started job's time is when it was started, not
    // the day it is booked for.
    if (s.pre.state === 'booked' && !s.post.job) return s.pre.started ? 'Pre-slab started' : `Pre-slab booked ${fmtDay(s.pre.at)}`;
    if (s.post.state === 'booked') return s.post.started ? 'Post-slab started' : `Post-slab booked ${fmtDay(s.post.at)}`;
    if (s.cert.state === 'todo') return 'Next: sign the certificate';
    if (s.notice.state === 'todo') return 'Durable notice not recorded as fixed';
    return '';
  }

  function stateText(st) {
    const key = st.key;
    if (key === 'pre' || key === 'post') {
      // v239 review (R3-4): the pre-slab's own certificate (Part A) is not
      // the Certificate row below, so it is not said here.
      if (st.state === 'done') return `Done ${fmtDay(st.at)}${st.signed && key === 'post' ? ' · certificate signed' : ''}`;
      if (st.state === 'booked') {
        if (st.started) return 'Started';
        return st.late ? `Booked ${fmtDay(st.at)}, not done yet` : `Booked ${fmtWhen(st.at)}`;
      }
      if (st.state === 'waiting') return 'Job made, no time booked';
      if (st.state === 'next') return 'Next';
      // The post-slab before the pre-slab is done: it can be booked ahead.
      return key === 'pre' ? 'No pre-slab job with us' : 'Not booked yet';
    }
    if (key === 'cert') {
      if (st.state === 'done') return `Signed ${fmtDay(st.at)}`;
      if (st.state === 'todo') return 'Not signed yet';
      return 'After post-slab';
    }
    if (key === 'notice') {
      if (st.state === 'done') return st.where ? `Fixed: ${st.where}` : 'Fixed';
      if (st.state === 'todo') return 'Not recorded as fixed';
      return 'After the certificate';
    }
    // The inspection.
    if (st.state === 'booked') return st.late ? `Booked ${fmtDay(st.at)}, not done yet` : `Booked ${fmtWhen(st.at)}`;
    if (st.state === 'waiting') return 'Job made, no time booked';
    if (st.state === 'due') return `Due ${fmtDay(st.dueAt)}${st.overdue ? ' (overdue)' : ''}`;
    // v239 review (R1-4): the due date met by an inspection done since.
    if (st.state === 'none') return st.lastAt ? `Last done ${fmtDay(st.lastAt)}. No next date set` : 'No date set';
    return 'After the certificate';
  }

  const MARK = { done: '✓', booked: '📅', waiting: '•', next: '→', todo: '!', due: '⏰', none: '○', later: '○' };

  function card(b) {
    const c = make('article', `card build-card${b.needsAction ? ' build-card-act' : ''}${b.finished ? ' build-card-done' : ''}`);
    c.dataset.buildKey = b.key;
    const h = make('h3', 'build-title', title(b));
    c.appendChild(h);
    if (b.label) c.appendChild(make('p', 'build-address', b.address));
    if (builderId === '' && b.finished) c.appendChild(make('p', 'build-builder', b.builderName));
    const line = summary(b);
    if (line) c.appendChild(make('p', `build-summary${b.needsAction ? ' build-summary-act' : ''}`, line));
    const ol = make('ol', 'build-stages');
    // v239 review (R3-5): the stages not reached yet are one quiet line
    // ("Then: certificate, durable notice, next inspection"), so the
    // builds that need something are not pushed off the screen.
    const later = [];
    for (const meta of B().STAGES) {
      const st = b.stages[meta.key];
      if (st.state === 'later') later.push(meta);
      else ol.appendChild(stageRow(b, st, meta));
    }
    if (later.length) {
      const li = make('li', 'build-stage build-stage-later build-stage-then');
      li.dataset.stage = 'then';
      li.dataset.state = 'later';
      li.dataset.stages = later.map((m) => m.key).join(' ');
      const row = make('div', 'build-stage-row');
      const mark = make('span', 'build-stage-mark', MARK.later);
      mark.setAttribute('aria-hidden', 'true');
      const words = make('span', 'build-stage-words');
      words.appendChild(make('span', 'build-stage-state', `Then: ${later.map((m) => m.label.toLowerCase()).join(', ')}`));
      row.append(mark, words);
      li.appendChild(row);
      ol.appendChild(li);
    }
    c.appendChild(ol);
    return c;
  }

  function stageRow(b, st, meta) {
    const li = make('li', `build-stage build-stage-${st.state}${st.late || st.overdue ? ' build-stage-late' : ''}`);
    li.dataset.stage = meta.key;
    li.dataset.state = st.state;
    const parts = () => {
      const mark = make('span', 'build-stage-mark', MARK[st.state] || '○');
      mark.setAttribute('aria-hidden', 'true');
      const words = make('span', 'build-stage-words');
      words.append(make('span', 'build-stage-name', meta.label), make('span', 'build-stage-state', stateText(st)));
      return [mark, words];
    };
    // A signed certificate opens the certificate; a stage with a job opens
    // the job; the rest is a line.
    let go = null;
    let goLabel = '';
    if ((meta.key === 'cert' || meta.key === 'notice') && st.state === 'done' && st.job) {
      go = () => openCertificate(st.job.id);
      goLabel = 'Open the certificate';
    } else if (st.job) {
      go = () => openJob(st.job.id);
      goLabel = 'Open the job';
    }
    if (go) {
      const btn = button('build-stage-btn');
      btn.dataset.action = meta.key === 'cert' && st.state === 'done' ? 'open-cert' : 'open-job';
      btn.append(...parts());
      const arrow = make('span', 'build-stage-go', '›');
      arrow.setAttribute('aria-hidden', 'true');
      btn.appendChild(arrow);
      btn.setAttribute('aria-label', `${meta.label}: ${stateText(st)}. ${goLabel}.`);
      btn.addEventListener('click', go);
      li.appendChild(btn);
    } else {
      const row = make('div', 'build-stage-row');
      row.append(...parts());
      li.appendChild(row);
    }
    // Book: a work stage with no job, and the inspection once due or with
    // no date.
    const bookable = ((meta.key === 'pre' || meta.key === 'post') && (st.state === 'next' || st.state === 'none'))
      || (meta.key === 'inspect' && (st.state === 'due' || st.state === 'none'));
    if (bookable && meta.book) {
      const strong = st.state === 'next' || (meta.key === 'inspect' && st.overdue);
      const book = button(`btn ${strong ? 'btn-primary' : 'btn-outline'} build-book`, meta.book);
      book.dataset.stage = meta.key;
      book.addEventListener('click', () => bookStage(b, meta.key));
      li.appendChild(book);
    }
    return li;
  }

  // One at a time: the second tap of a double tap, while the first is
  // still opening its screen, does nothing more. Once that screen is up the
  // board is under it, and the tap guard (dialog.js) has the finger.
  async function once(fn) {
    if (busy) return;
    busy = true;
    try { await fn(); } finally { busy = false; }
  }
  function openJob(id) {
    return once(async () => { if (window.showJobViewById) await window.showJobViewById(id); });
  }
  function openCertificate(id) {
    return once(async () => { if (window.ReportUI && window.ReportUI.openReview) await window.ReportUI.openReview(id); });
  }
  function bookStage(b, stageKey) {
    return once(async () => {
      const client = b.builderId ? await DB.getClient(b.builderId).catch(() => null) : null;
      const plan = B().bookingFor(b, stageKey, client);
      if (!plan) return;
      if (window.openNewJobForBuild) await window.openNewJobForBuild(plan);
    });
  }

  // ---------- + Add a build ----------
  // A builder, an address and the lot: one of the builder's locations.
  let addOpening = false;
  async function openAdd() {
    // One sheet for a double tap: the second comes while the first is
    // still reading the builders.
    if (busy || addOpening || document.getElementById('build-add-panel')) return;
    addOpening = true;
    try {
      const builders = (await DB.getClients()).filter((c) => B().isBuilder(c));
      if (builders.length) drawAdd(builders);
    } finally {
      addOpening = false;
    }
  }
  // v239 review (R1-3): saved here, and the builder's locations go up
  // merged with the server's (sync.js pushClientFills, as the v227 import
  // does): never this device's whole list over another device's, which
  // took away a build added on the office PC and the phone at once. With
  // no way to merge (an older sync), the whole record, as before.
  async function saveLocations(client) {
    const S = window.Sync;
    if (!S || typeof S.pushClientFills !== 'function' || typeof DB.saveClientsBatch !== 'function') return DB.saveClient(client);
    const { saved } = await DB.saveClientsBatch([client], { push: false });
    const kept = saved[0];
    Promise.resolve(S.pushClientFills([{ client: kept, fields: ['sites'] }])).catch(() => null);
    return kept;
  }
  function drawAdd(builders) {
    const panel = make('section', 'modal build-add-panel');
    panel.id = 'build-add-panel';
    const cardEl = make('div', 'business-card build-add-card');
    cardEl.setAttribute('role', 'dialog');
    cardEl.setAttribute('aria-modal', 'true');
    const h = make('h2', 'build-add-title', 'Add a build');
    h.id = 'build-add-title';
    h.tabIndex = -1;
    cardEl.setAttribute('aria-labelledby', h.id);
    cardEl.appendChild(h);
    cardEl.appendChild(make('p', 'builds-hint', 'Saved as one of the builder\'s locations. The stages come from the jobs booked there.'));
    const field = (labelText, input) => {
      const wrap = make('label', 'business-field build-add-field');
      wrap.appendChild(make('span', 'business-label', labelText));
      wrap.appendChild(input);
      cardEl.appendChild(wrap);
    };
    const who = make('select', 'build-add-input');
    who.id = 'build-add-builder';
    for (const c of builders) {
      const o = make('option', '', c.name || c.phone || 'Builder');
      o.value = c.id;
      who.appendChild(o);
    }
    who.value = builders.some((c) => c.id === builderId) ? builderId : builders[0].id;
    field('Builder', who);
    const L = (window.Clients && window.Clients.SITE_LIMITS) || { address: 300, label: 80 };
    const address = make('input', 'build-add-input');
    address.id = 'build-add-address';
    address.type = 'text';
    address.autocomplete = 'off';
    address.maxLength = L.address;
    address.placeholder = 'Street, suburb';
    field('Address', address);
    const lot = make('input', 'build-add-input');
    lot.id = 'build-add-lot';
    lot.type = 'text';
    lot.autocomplete = 'off';
    lot.maxLength = L.label;
    lot.placeholder = 'For example: Lot 112';
    field('Lot (optional)', lot);
    const err = make('p', 'two-step-error hidden build-add-error');
    err.id = 'build-add-error';
    err.setAttribute('role', 'alert');
    cardEl.appendChild(err);
    const say = (t) => { err.textContent = t || ''; err.classList.toggle('hidden', !t); };
    const row = make('div', 'row gap build-add-actions');
    const cancel = button('btn btn-secondary flex1', 'Cancel', 'build-add-cancel');
    const save = button('btn btn-primary flex1', 'Save build', 'build-add-save');
    row.append(cancel, save);
    cardEl.appendChild(row);
    panel.appendChild(cardEl);
    const close = () => { panel.remove(); if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(); };
    // v239 review (R3-6): Cancel, Esc, the phone's Back (it presses Cancel)
    // and a tap outside ask before throwing away an address or lot typed,
    // starting on "Keep editing", as New Job does.
    let asking = false;
    const leave = async () => {
      if (address.value.trim() || lot.value.trim()) {
        if (asking || !window.Dialog || !window.Dialog.confirm) return;
        asking = true;
        let discard = false;
        try {
          discard = await window.Dialog.confirm('The address and lot you typed will be lost.', {
            title: 'Discard this build?', okLabel: 'Discard', cancelLabel: 'Keep editing', danger: true,
          });
        } finally {
          asking = false;
        }
        if (!discard || !panel.isConnected) return;
      }
      close();
    };
    cancel.addEventListener('click', leave);
    panel.addEventListener('click', (e) => { if (e.target === panel) leave(); });
    panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' && e.key !== 'Esc') return;
      e.preventDefault();
      e.stopPropagation();
      leave();
    });
    let saving = false;
    const REASON = {
      empty: 'Type the address.',
      main: 'That is the builder\'s main address. Type the address of the build.',
      duplicate: 'That address is already saved for this builder.',
      full: 'This builder already has the most locations Scope keeps (500).',
    };
    save.addEventListener('click', async () => {
      if (saving) return;
      saving = true;
      save.disabled = true;
      say('');
      try {
        const fresh = await DB.getClient(who.value);
        if (!fresh) { say('That builder is no longer here.'); return; }
        // v244 (L6): a lot typed as just its number ("7", "7a") is saved as
        // "Lot 7", so the board, the toast and the booking's notes say what
        // it is, and it counts as a lot when two lots share a street number.
        const lotLabel = /^\s*\d+[a-z]?\s*$/i.test(lot.value) ? `Lot ${lot.value.trim()}` : lot.value;
        let r = window.Clients.addSite(fresh, { address: address.value, label: lotLabel });
        // v239 review (R1-2): a second lot at a street number already saved
        // for another lot (a duplex, a split block) is its own build: the
        // lot goes at the start of its address ("Lot 2, 5 Smith St").
        const typedLot = B().lotOf('', /^\s*\d/.test(lotLabel) ? `Lot ${lotLabel}` : lotLabel);
        if (!r.added && r.reason === 'duplicate' && r.site && typedLot && !B().lotOf(address.value, '')) {
          const theirs = B().lotOf(r.site.address, r.site.label);
          if (theirs && theirs !== typedLot) {
            r = window.Clients.addSite(fresh, { address: `Lot ${typedLot.toUpperCase()}, ${address.value.trim()}`, label: lotLabel });
          }
        }
        if (!r.added) { say(REASON[r.reason] || 'Could not save it.'); return; }
        await saveLocations(r.client);
        close();
        toast(`Build added: ${r.site.label || r.site.address}.`);
        await render();
      } catch (e) {
        say('Could not save it. Try again.');
        if (window.ErrorLog) window.ErrorLog.note(e, 'builds: add');
      } finally {
        saving = false;
        save.disabled = false;
      }
    });
    document.body.appendChild(panel);
    if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(panel);
    try { address.focus(); } catch (e) { /* not focusable yet */ }
  }

  // ---------- More ----------
  // The owner's and the office's: hidden for anyone else each time More opens.
  function drawMoreItem() {
    const item = document.getElementById('open-builds-btn');
    if (item) item.classList.toggle('hidden', !canUse());
  }
  const moreBtn = document.getElementById('open-more-btn');
  if (moreBtn) moreBtn.addEventListener('click', drawMoreItem);
  drawMoreItem();
  const openBtn = document.getElementById('open-builds-btn');
  if (openBtn) openBtn.addEventListener('click', () => open());
  const backBtn = document.getElementById('builds-back-btn');
  if (backBtn) {
    backBtn.addEventListener('click', async () => {
      const go = backTo;
      backTo = null;
      if (go) {
        try { await go(); return; } catch (e) { /* the job list */ }
      }
      if (window.showJobListView) window.showJobListView();
    });
  }

  window.BuildsUI = { open, reopen, render, canUse, shown, openAdd, builds: () => lastBuilds.slice() };
})();
