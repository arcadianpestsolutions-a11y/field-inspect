// The client list and one client's record.
//
// What a client screen is actually for is answering "what have we done for
// these people" without reading the whole job list. So the record itself is
// four fields and the rest of the screen is derived: their properties, their
// jobs, and when they are next due.
//
// Editing a client here does NOT rewrite their old jobs, and that is the
// point rather than a limitation — see clients.js and migration 029. A
// finalised report is a compliance document; correcting a phone number must
// not change what was signed last year.
(() => {
  'use strict';

  const listView = document.getElementById('view-clients');
  const clientView = document.getElementById('view-client');
  if (!listView || !clientView) return;

  const { el } = window.Common;
  const listEl = el('clients-list');
  const searchEl = el('clients-search');
  const subtitleEl = el('clients-subtitle');
  const titleEl = el('client-title');
  const clientSubtitleEl = el('client-subtitle');
  const fieldsEl = el('client-fields');
  const propsEl = el('client-properties');
  const jobsEl = el('client-jobs');

  const { escapeHtml, toast, askConfirm } = window.Common;

  let current = null;
  let values = {};
  let allClients = [];
  // Offboarded customers (v162) are kept but out of the way: hidden unless asked for.
  let showOffboarded = false;
  const offboarded = (c) => !!(c && c.archivedAt);

  // v214: contact type (migration 061), set by hand or by a contact import.
  const TYPE_OPTIONS = ((window.Clients && window.Clients.CONTACT_TYPES) || []).map((t) => ({ value: t.key, label: t.label }));
  const typeLabel = (key) => (window.Clients && window.Clients.contactTypeLabel ? window.Clients.contactTypeLabel(key) : '');

  const CLIENT_SECTION = {
    id: 'client',
    fields: [
      { id: 'name', label: 'Name', type: 'text', required: true },
      { id: 'phone', label: 'Phone', type: 'text' },
      { id: 'email', label: 'Email', type: 'text' },
      { id: 'contactType', label: 'Contact type', type: 'select', options: TYPE_OPTIONS },
      {
        id: 'address', label: 'Billing address', type: 'text',
        // Said in the label, because the obvious assumption is that this is
        // where the work happens — and for a strata manager with properties
        // all over Macarthur it emphatically is not.
        placeholder: 'Where to send the invoice — not the job site',
      },
      { id: 'notes', label: 'Notes', type: 'textarea' },
    ],
  };

  // v214: the business owner (who may import contacts and undo an import):
  // not a subcontractor; an admin when signed in; the demo and a phone with
  // no cloud are the whole app, as elsewhere (invoicing.js access()).
  // v214 review: signed out with Scope's cloud set up is not the owner (it
  // fails closed, as the terms editor and invoicing do; app.js isAdminUser).
  function isOwner() {
    if (window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (S && typeof S.isAdmin === 'function') return !!S.isAdmin();
    return true;
  }

  const renderer = window.FormRender.create({ values, container: fieldsEl });

  function show(view) {
    if (window.hideAllAppViews) window.hideAllAppViews();
    view.classList.remove('hidden');
  }

  const { fmtDay: fmtDate } = window.Common;

  // ---------- the list ----------
  // v214: built for thousands of clients (a contact import brings ~3,500).
  // The jobs are read and grouped by client once when the list opens, not
  // for every client on every keystroke; each client's search text is made
  // once; the search runs when typing pauses; and only the first screenful
  // of rows is drawn, then more as the list is scrolled. On a PC the rows
  // are columns: name, phone, email, address, last job, next due.
  const SEARCH_PAUSE_MS = 120;
  const CHUNK = 120;
  let jobsBy = new Map();
  const summaries = new Map();
  const searchText = new Map();
  let shownList = [];
  let drawnCount = 0;
  let headedOffboarded = false;
  let moreObserver = null;
  let lastRenderMs = 0;
  let renderCount = 0;

  async function openList() {
    const [clients, jobs] = await Promise.all([DB.getClients(), DB.getJobs()]);
    allClients = clients;
    // v227: an add / change location form is not left open for next time.
    locForm = null;
    jobsBy = window.Clients.jobsByClient ? window.Clients.jobsByClient(jobs) : new Map();
    summaries.clear();
    searchText.clear();
    renderImportTools();
    renderList();
    show(listView);
  }

  function summaryOf(client) {
    let s = summaries.get(client.id);
    if (!s) {
      const theirs = jobsBy.get(client.id) || [];
      // The last visit actually done (a booked one still to come is not a
      // "last job").
      const now = Date.now();
      const lastDoneAt = theirs.reduce((max, j) => {
        const at = j.inspectionEndedAt || (j.status === 'completed' ? j.scheduledAt || 0 : 0);
        return at && at <= now ? Math.max(max, at) : max;
      }, 0);
      s = { ...window.Clients.summarise(client, theirs), lastDoneAt };
      // v228 (v227 gap): the list counts what the card counts, the main
      // address and saved locations as well as job addresses. It said
      // "2 properties" for a client whose card listed four. Worked out only
      // for rows drawn, from the summary just made.
      s.places = window.Clients.locationsOf
        ? window.Clients.locationsOf(client, theirs, s.properties).map((l) => l.address)
        : s.properties.map((p) => p.address);
      summaries.set(client.id, s);
    }
    return s;
  }

  const phoneDigits = (v) => String(v || '').replace(/\D/g, '').replace(/^61(?=\d{9}$)/, '0');
  function textOf(client) {
    let t = searchText.get(client.id);
    if (!t) {
      t = {
        words: [client.name, client.phone, client.email, client.address, typeLabel(client.contactType)]
          .map((v) => String(v || '').toLowerCase()).join('\n'),
        digits: phoneDigits(client.phone),
      };
      searchText.set(client.id, t);
    }
    return t;
  }

  function matches(client, query) {
    if (!query) return true;
    const t = textOf(client);
    if (t.words.includes(query.toLowerCase())) return true;
    // v211: a phone number typed with or without its spaces ("0433887210"
    // finds "0433 887 210"), and +61 for the leading 0. Only for a search
    // that is a phone number of 3 digits or more.
    if (!/^[\d\s+()-]+$/.test(query)) return false;
    const qd = phoneDigits(query);
    return qd.length >= 3 && t.digits.includes(qd);
  }

  // The last service is the later of the last visit done in Scope and the
  // one the old system remembered. The client's own next-due date counts
  // only while Scope has no job for them (followups.js clientDueItems): then
  // the job's take over.
  const lastAtOf = (client, s) => Math.max(s.lastDoneAt || 0, typeof client.lastServiceAt === 'number' ? client.lastServiceAt : 0);
  const dueAtOf = (client, s) => s.nextDueAt || (s.jobCount ? null : client.nextDueAt || null);

  function rowHtml(client) {
    const s = summaryOf(client);
    const places = s.places || [];
    const where = places.length === 1 ? places[0] : `${places.length} properties`;
    const type = typeLabel(client.contactType);
    const due = dueAtOf(client, s);
    const late = !!due && due < Date.now();
    const sub = [
      type,
      s.jobCount ? `${s.jobCount} ${s.jobCount === 1 ? 'job' : 'jobs'}` : 'no jobs yet',
      // On a phone the due column is hidden: an overdue one is said here.
      late && !offboarded(client) ? `overdue since ${fmtDate(due)}` : '',
      places.length ? where : (client.address || ''),
      offboarded(client) ? `Offboarded${client.archivedReason ? ': ' + client.archivedReason : ''}` : '',
    ].filter(Boolean).join(' · ');
    const last = lastAtOf(client, s);
    const col = (cls, text, title) => `<span class="client-col ${cls}"${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(text || '')}</span>`;
    return `<li class="report-section-item client-row${offboarded(client) ? ' client-offboarded' : ''}" data-client-id="${escapeHtml(client.id)}" tabindex="0" role="button">`
      + '<span class="section-icon" style="background:#1f7a4d">👤</span>'
      + '<span class="section-info">'
      + `<span class="section-name">${escapeHtml(window.Clients.labelFor(client))}</span>`
      + (type ? `<span class="client-type-badge">${escapeHtml(type)}</span>` : '')
      + `<span class="section-sub">${escapeHtml(sub)}</span>`
      + '</span>'
      + col('client-col-phone', client.phone)
      + col('client-col-email', client.email, client.email)
      + col('client-col-address', places.length ? where : client.address, places.length ? where : client.address)
      + col('client-col-last', last ? fmtDate(last) : '')
      + `<span class="client-col client-col-due${late ? ' client-due-late' : ''}">${escapeHtml(due ? fmtDate(due) : '')}</span>`
      + `<span class="section-status ${late ? 'status-dot-yellow' : 'status-dot-green'}">›</span>`
      + '</li>';
  }

  // Draws the next rows of the filtered list, before the "more" marker.
  function drawMore() {
    const more = document.getElementById('clients-more');
    const next = shownList.slice(drawnCount, drawnCount + CHUNK);
    if (!next.length) { if (more) more.remove(); return; }
    let html = '';
    for (const client of next) {
      if (offboarded(client) && !headedOffboarded) {
        headedOffboarded = true;
        html += '<li class="clients-offboarded-heading">Offboarded customers</li>';
      }
      html += rowHtml(client);
    }
    drawnCount += next.length;
    if (more) more.insertAdjacentHTML('beforebegin', html);
    if (more) {
      const left = shownList.length - drawnCount;
      if (left <= 0) more.remove();
      else more.querySelector('button').textContent = `Show more (${left.toLocaleString('en-AU')} left)`;
    }
  }

  function renderList() {
    const t0 = performance.now();
    renderCount++;
    const query = (searchEl.value || '').trim();
    const active = allClients.filter((c) => !offboarded(c));
    const gone = allClients.length - active.length;
    // Offboarded ones, when shown, sit together at the bottom under their own
    // heading, right where the toggle is (v163: they were mixed in by name,
    // far from the button that revealed them).
    shownList = active.filter((c) => matches(c, query))
      .concat(showOffboarded ? allClients.filter((c) => offboarded(c) && matches(c, query)) : []);
    drawnCount = 0;
    headedOffboarded = false;
    if (moreObserver) { moreObserver.disconnect(); moreObserver = null; }

    subtitleEl.textContent = allClients.length
      ? `${active.length.toLocaleString('en-AU')} ${active.length === 1 ? 'client' : 'clients'}${gone ? ` · ${gone} offboarded` : ''}`
      : '';

    listEl.innerHTML = '';
    if (!allClients.length) {
      listEl.innerHTML = '<p class="empty-hint">No clients yet. One is created automatically when you '
        + `book a job for somebody new, or add one here${isOwner() ? ', or bring them in from a spreadsheet with Import contacts' : ''}.</p>`;
      lastRenderMs = performance.now() - t0;
      return;
    }
    const toggle = () => {
      if (!gone) return;
      const t = document.createElement('button');
      t.type = 'button';
      t.id = 'clients-offboarded-toggle';
      t.className = 'link-btn clients-offboarded-toggle';
      t.textContent = showOffboarded ? 'Hide offboarded customers' : `Show offboarded customers (${gone})`;
      t.addEventListener('click', () => { showOffboarded = !showOffboarded; renderList(); });
      listEl.appendChild(t);
    };
    if (!shownList.length) {
      listEl.innerHTML = `<p class="empty-hint">Nothing matching “${escapeHtml(query)}”.</p>`;
      toggle();
      lastRenderMs = performance.now() - t0;
      return;
    }
    // The column names, seen on a PC only.
    listEl.insertAdjacentHTML('beforeend', '<li class="clients-head" aria-hidden="true">'
      + '<span class="client-col client-col-name">Name</span><span class="client-col client-col-phone">Phone</span>'
      + '<span class="client-col client-col-email">Email</span><span class="client-col client-col-address">Address</span>'
      + '<span class="client-col client-col-last">Last job</span><span class="client-col client-col-due">Next due</span></li>');
    const more = document.createElement('li');
    more.id = 'clients-more';
    more.className = 'clients-more';
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'btn btn-secondary full';
    moreBtn.addEventListener('click', drawMore);
    more.appendChild(moreBtn);
    listEl.appendChild(more);
    drawMore();
    toggle();
    // More rows as the list is scrolled towards its end.
    if (document.getElementById('clients-more') && typeof IntersectionObserver === 'function') {
      moreObserver = new IntersectionObserver((entries, obs) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        drawMore();
        // Looked at again: still in sight after a short chunk, draw again.
        const still = document.getElementById('clients-more');
        obs.unobserve(more);
        if (still) obs.observe(still);
      }, { root: listEl.closest('.content') || null, rootMargin: '600px 0px' });
      moreObserver.observe(more);
    }
    lastRenderMs = performance.now() - t0;
  }

  // One listener for every row (rows are drawn as text, thousands at a time).
  listEl.addEventListener('click', (e) => {
    const li = e.target && e.target.closest ? e.target.closest('li[data-client-id]') : null;
    if (li && listEl.contains(li)) openClient(li.dataset.clientId);
  });
  listEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const li = e.target && e.target.closest ? e.target.closest('li[data-client-id]') : null;
    if (!li) return;
    e.preventDefault();
    openClient(li.dataset.clientId);
  });

  // "Import contacts" and the imports that can be undone (v214), for the
  // owner only: a technician sees the list exactly as before.
  function renderImportTools() {
    let bar = document.getElementById('clients-tools');
    const owner = isOwner() && !!window.ContactsImportUI;
    if (!owner) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'clients-tools';
      bar.className = 'clients-tools';
      const b = document.createElement('button');
      b.type = 'button';
      b.id = 'clients-import-btn';
      b.className = 'btn btn-secondary clients-import-btn';
      b.textContent = 'Import contacts';
      b.addEventListener('click', () => window.ContactsImportUI.open());
      bar.appendChild(b);
      searchEl.parentNode.insertBefore(bar, searchEl);
    }
    // v242: and bookings from a calendar (calendar-import-ui.js), beside it.
    if (window.CalendarImportUI && !document.getElementById('clients-import-bookings-btn')) {
      const c = document.createElement('button');
      c.type = 'button';
      c.id = 'clients-import-bookings-btn';
      c.className = 'btn btn-secondary clients-import-btn';
      c.textContent = 'Import bookings';
      c.addEventListener('click', () => window.CalendarImportUI.open({ from: 'clients' }));
      bar.appendChild(c);
    }
  }

  // Offboard / Bring back on the client record (v162). Built here so a stale
  // cached page without the button still opens the record.
  function renderOffboardControls() {
    const bar = clientView.querySelector('.action-bar');
    if (!bar || !current) return;
    let b = document.getElementById('client-offboard-btn');
    if (!b) {
      b = document.createElement('button');
      b.id = 'client-offboard-btn';
      b.type = 'button';
      b.className = 'btn btn-secondary full client-offboard-btn';
      bar.appendChild(b);
      b.addEventListener('click', async () => {
        if (!current || !window.FollowUpsUI) return;
        const id = current.id;
        const done = offboarded(current) ? await window.FollowUpsUI.bringBack(id) : await window.FollowUpsUI.offboardClient(id);
        if (done) await openClient(id);
      });
    }
    b.textContent = offboarded(current) ? 'Bring back as a customer' : 'Offboard customer';
    // A client just made with + New client has nothing in it yet: nobody to
    // offboard (usability review, v208). It shows once a detail is saved.
    const blank = !['name', 'phone', 'email', 'address'].some((k) => String(current[k] || '').trim());
    b.classList.toggle('hidden', blank && !offboarded(current));
    let note = document.getElementById('client-offboarded-note');
    if (offboarded(current)) {
      if (!note) {
        note = document.createElement('p');
        note.id = 'client-offboarded-note';
        note.className = 'client-offboarded-note';
        fieldsEl.parentNode.insertBefore(note, fieldsEl);
      }
      note.textContent = `Offboarded ${fmtDate(current.archivedAt)}${current.archivedReason ? ' — ' + current.archivedReason : ''}. `
        + 'Hidden from your client list and Follow-ups, and not sent due reminders.';
    } else if (note) {
      note.remove();
    }
  }

  // v218 (30-user test, B36): a property's line on the client card. Visits
  // that have happened say "last"; a booking still to come says "next", and
  // is never called a visit: "1 visit · last 3 Nov 2026 · next 10 Dec 2026",
  // or "1 booking · next 10 Dec 2026" for a property not yet visited.
  function propertyLine(p) {
    const visits = typeof p.visits === 'number' ? p.visits : p.jobs;
    const lastAt = typeof p.visits === 'number' ? p.lastVisitAt : p.lastAt;
    const parts = [];
    if (visits) parts.push(`${visits} ${visits === 1 ? 'visit' : 'visits'}`, `last ${fmtDate(lastAt)}`);
    if (p.bookings) {
      if (!visits) parts.push(`${p.bookings} ${p.bookings === 1 ? 'booking' : 'bookings'}`);
      parts.push(`next ${fmtDate(p.nextAt)}`);
    }
    // v226 (CODEA-2): jobs added but not booked yet are said as such.
    if (p.waiting) parts.push(`${p.waiting} ${p.waiting === 1 ? 'job' : 'jobs'} waiting to be booked`);
    return parts.length ? parts.join(' · ') : 'No visits yet';
  }

  // ---------- v227: a client's locations ----------
  // Tal, 13 Dec 2026: "make sure that each client has a allowance for
  // multiple locations". An agent or strata manager has work done at many
  // places, so they are saved on the client and offered when a job is
  // booked (app.js). The helpers are in clients.js; this draws them, and
  // adds, changes and removes saved ones. Removing one only takes it off
  // the saved list: jobs keep their own address and are never touched.
  // Built with DOM nodes (addresses are typed by people and synced).
  let locForm = null; // { mode: 'add' | 'edit', siteId }
  let locClientId = '';
  let locJobs = [];
  let locBusy = false;

  const LOC_REASON = {
    empty: 'Type the address.',
    main: 'That is already their main address.',
    duplicate: 'That location is already saved for this client.',
    full: 'This client already has the most locations Scope keeps (500).',
    missing: 'That location is no longer saved. It may have been removed on another device.',
  };

  function locButton(text, cls, onClick) {
    const b = textEl('button', `btn btn-secondary client-location-btn ${cls}`, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function renderLocations() {
    const C = window.Clients;
    // The heading said "Properties" before v227; a cached page may still.
    const heading = propsEl.previousElementSibling;
    if (heading && heading.tagName === 'H2' && heading.textContent !== 'Locations') heading.textContent = 'Locations';
    propsEl.textContent = '';
    if (!current) return;
    const readOnly = offboarded(current);
    // A page with an older clients.js: the places from the jobs, as before.
    const list = C && C.locationsOf
      ? C.locationsOf(current, locJobs)
      : C.summarise(current, locJobs).properties.map((p) => ({ ...p, key: p.address, source: 'job', saved: false, label: '', notes: '', siteId: '' }));
    const canSave = !readOnly && !!(C && C.addSite);
    for (const loc of list) {
      if (locForm && locForm.mode === 'edit' && loc.siteId && locForm.siteId === loc.siteId && !readOnly) {
        propsEl.appendChild(locationForm(loc));
        continue;
      }
      const li = textEl('li', `report-section-item client-location client-location-${loc.source}`);
      li.dataset.locationKey = loc.key || '';
      if (loc.siteId) li.dataset.siteId = loc.siteId;
      const icon = textEl('span', 'section-icon', loc.isMain ? '📮' : '🏠');
      icon.style.background = '#7c3aed';
      icon.setAttribute('aria-hidden', 'true');
      const info = textEl('span', 'section-info');
      info.append(textEl('span', 'section-name', loc.address), textEl('span', 'section-sub', propertyLine(loc)));
      const tag = loc.isMain ? 'Main address' : (loc.source === 'job' ? 'Only on their jobs, not saved' : (loc.label || 'Saved location'));
      info.appendChild(textEl('span', `client-location-tag client-location-tag-${loc.source}`, tag));
      if (loc.notes) info.appendChild(textEl('span', 'client-location-notes', `Access: ${loc.notes}`));
      li.append(icon, info);
      if (canSave && (loc.source === 'site' || loc.source === 'job')) {
        const actions = textEl('span', 'client-location-actions');
        if (loc.source === 'site') {
          actions.append(
            locButton('Edit', 'client-location-edit', () => openLocationForm('edit', loc.siteId)),
            locButton('Remove', 'client-location-remove', () => removeLocation(loc)),
          );
        } else {
          actions.append(locButton('Save as a location', 'client-location-keep', () => keepJobLocation(loc)));
        }
        li.appendChild(actions);
      }
      propsEl.appendChild(li);
    }
    if (!list.length && !(locForm && locForm.mode === 'add')) {
      propsEl.appendChild(textEl('p', 'empty-hint', readOnly
        ? 'No locations.'
        : 'No locations yet. Add one, or they appear as jobs are booked.'));
    }
    if (!canSave) return;
    // v227 (review R2-5): a job is booked from the client, with their
    // locations one tap each on New Job. Before, the only way to the
    // locations was typing the client's exact phone or email there.
    if (typeof window.openNewJobForClient === 'function' && !(locForm && locForm.mode === 'add')) {
      const bookRow = textEl('li', 'client-location-add-row client-location-book-row');
      const book = locButton('Book a job for this client', 'client-location-book', () => bookForClient());
      book.id = 'client-book-job-btn';
      bookRow.appendChild(book);
      propsEl.appendChild(bookRow);
    }
    // v239: a builder's new builds, stage by stage (builds-ui.js), for the
    // owner and the office.
    if (current.contactType === 'builder' && window.BuildsUI && window.BuildsUI.canUse() && !(locForm && locForm.mode === 'add')) {
      const buildsRow = textEl('li', 'client-location-add-row client-location-builds-row');
      const see = locButton('See their builds, stage by stage', 'client-location-builds', () => openBuildsForClient());
      see.id = 'client-builds-btn';
      buildsRow.appendChild(see);
      propsEl.appendChild(buildsRow);
    }
    if (locForm && locForm.mode === 'add') {
      propsEl.appendChild(locationForm(null));
    } else {
      const row = textEl('li', 'client-location-add-row');
      const add = locButton('+ Add a location', 'client-location-add', () => openLocationForm('add', ''));
      add.id = 'client-location-add-btn';
      row.appendChild(add);
      propsEl.appendChild(row);
    }
  }

  function openLocationForm(mode, siteId) {
    if (locBusy || !current || offboarded(current)) return;
    locForm = { mode, siteId: siteId || '' };
    renderLocations();
    const box = document.getElementById('client-location-address');
    if (box) { try { box.focus(); } catch (e) { /* not focusable yet */ } }
  }

  function closeLocationForm() {
    locForm = null;
    renderLocations();
    const add = document.getElementById('client-location-add-btn');
    if (add) { try { add.focus({ preventScroll: true }); } catch (e) { /* gone */ } }
  }

  // The add / change form, in the list where it is used. Not a pop-up: it
  // has three boxes, and a phone's keyboard covers half a pop-up.
  function locationForm(loc) {
    const L = (window.Clients && window.Clients.SITE_LIMITS) || { address: 300, label: 80, notes: 500 };
    const li = textEl('li', 'client-location-form-row');
    const form = document.createElement('form');
    form.id = 'client-location-form';
    form.className = 'client-location-form';
    form.noValidate = true;
    form.appendChild(textEl('div', 'client-location-form-title', loc ? 'Change this location' : 'Add a location'));
    const box = (id, label, tag, value, max, placeholder) => {
      const wrap = textEl('label', 'client-location-field');
      wrap.setAttribute('for', id);
      wrap.appendChild(textEl('span', 'client-location-field-label', label));
      const input = document.createElement(tag);
      input.id = id;
      if (tag === 'input') { input.type = 'text'; input.autocomplete = 'off'; } else { input.rows = 2; }
      input.maxLength = max;
      input.placeholder = placeholder;
      input.value = value || '';
      form.appendChild(wrap);
      form.appendChild(input);
      return input;
    };
    const address = box('client-location-address', 'Address', 'input', loc ? loc.address : '', L.address, 'Street, suburb');
    const label = box('client-location-label', 'Label (optional)', 'input', loc ? loc.label : '', L.label, 'For example: Rental, Unit 3');
    const notes = box('client-location-notes', 'Access notes (optional)', 'textarea', loc ? loc.notes : '', L.notes, 'Keys, gate code, who to call first');
    const err = textEl('p', 'client-location-error hidden');
    err.id = 'client-location-error';
    err.setAttribute('role', 'alert');
    form.appendChild(err);
    const row = textEl('div', 'row gap client-location-form-actions');
    const cancel = textEl('button', 'btn btn-secondary flex1', 'Cancel');
    cancel.type = 'button';
    cancel.id = 'client-location-cancel';
    cancel.addEventListener('click', () => { if (!locBusy) closeLocationForm(); });
    const save = textEl('button', 'btn btn-primary flex1', loc ? 'Save changes' : 'Save location');
    save.type = 'submit';
    save.id = 'client-location-save';
    row.append(cancel, save);
    form.appendChild(row);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      saveLocationForm({ address: address.value, label: label.value, notes: notes.value }, save, err);
    });
    // Esc closes the form, not the client (nav-history.js skips a handled one).
    form.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' && e.key !== 'Esc') return;
      e.preventDefault();
      if (!locBusy) closeLocationForm();
    });
    li.appendChild(form);
    return li;
  }

  // Read the client fresh, change its saved list, save it. One at a time:
  // a double tap on Save must not add the same place twice.
  async function changeSites(change) {
    if (locBusy || !current) return null;
    locBusy = true;
    try {
      const fresh = await DB.getClient(current.id);
      if (!fresh) { toast('That client is no longer here.'); return null; }
      const r = change(fresh);
      if (!r || !r.ok) return r;
      const saved = await DB.saveClient(r.client);
      // Only the saved list changes here: anything typed in the boxes above
      // and not saved yet stays typed (Save or Back keeps it, as before).
      current = { ...current, sites: saved.sites, updatedAt: saved.updatedAt };
      return r;
    } finally {
      locBusy = false;
    }
  }

  async function saveLocationForm(input, saveBtn, errEl, quiet) {
    if (locBusy || !locForm) return false;
    const C = window.Clients;
    const mode = locForm.mode;
    const siteId = locForm.siteId;
    if (saveBtn) saveBtn.disabled = true;
    let r = null;
    try {
      r = await changeSites((fresh) => {
        if (mode === 'edit') return C.updateSite(fresh, siteId, input);
        const a = C.addSite(fresh, input);
        return { ...a, ok: a.added };
      });
    } catch (e) {
      r = { ok: false, reason: 'error' };
    }
    if (r && r.ok) {
      if (!quiet) toast(mode === 'edit' ? 'Location saved' : 'Location added');
      closeLocationForm();
      if (window.Dialog && window.Dialog.armForNewScreen) window.Dialog.armForNewScreen();
      return true;
    }
    if (saveBtn) saveBtn.disabled = false;
    if (!r) return false;
    if (errEl) {
      errEl.textContent = LOC_REASON[r.reason] || 'That location could not be saved. Try again.';
      errEl.classList.remove('hidden');
    }
    return false;
  }

  // v227 (review R2-2): a location typed in the form and not saved yet is
  // saved by the card's big Save bar and by Back too. It used to be dropped
  // while the toast said "Client saved". 'none' (nothing typed, or nothing
  // changed), 'saved', or 'blocked' (it cannot be saved: the form says why
  // and the card stays open).
  async function savePendingLocation() {
    if (!locForm || !current || offboarded(current)) return 'none';
    if (locBusy) return 'blocked';
    const C = window.Clients;
    const val = (id) => { const x = document.getElementById(id); return x ? String(x.value || '') : ''; };
    const input = { address: val('client-location-address'), label: val('client-location-label'), notes: val('client-location-notes') };
    const tidy = (v) => String(v || '').replace(/\s+/g, ' ').trim();
    if (locForm.mode === 'add') {
      if (!tidy(input.address) && !tidy(input.label) && !tidy(input.notes)) { locForm = null; return 'none'; }
    } else {
      const site = C.sitesOf(current).find((x) => x.id === locForm.siteId);
      if (!site) { locForm = null; return 'none'; }
      if (tidy(input.address) === tidy(site.address) && tidy(input.label) === tidy(site.label) && tidy(input.notes) === tidy(site.notes)) {
        locForm = null;
        return 'none';
      }
    }
    const ok = await saveLocationForm(input, document.getElementById('client-location-save'), document.getElementById('client-location-error'), true);
    if (ok) return 'saved';
    const box = document.getElementById('client-location-address');
    if (box) {
      try { box.scrollIntoView({ block: 'center' }); } catch (e) { /* old browser */ }
      try { box.focus({ preventScroll: true }); } catch (e) { box.focus(); }
    }
    return 'blocked';
  }

  async function removeLocation(loc) {
    if (locBusy || !current || !loc.siteId) return;
    const who = window.Clients.labelFor(current);
    const jobs = loc.jobs || 0;
    const ok = await askConfirm(
      `${loc.address} comes off ${who}'s saved locations.`
        + (jobs ? ` Its ${jobs === 1 ? 'job is' : `${jobs} jobs are`} not changed, and it still shows here as a place on their jobs.` : ''),
      { title: 'Remove this location?', okLabel: 'Remove', danger: true },
    );
    if (!ok) return;
    const r = await changeSites((fresh) => {
      const x = window.Clients.removeSite(fresh, loc.siteId);
      return { ...x, ok: !!x.removed };
    });
    if (r && r.ok) toast('Location removed');
    else if (r) toast('That location was already removed.');
    if (locForm && locForm.siteId === loc.siteId) locForm = null;
    renderLocations();
    if (window.Dialog && window.Dialog.armForNewScreen) window.Dialog.armForNewScreen();
  }

  // A place only seen on their jobs, saved in one tap.
  async function keepJobLocation(loc) {
    const r = await changeSites((fresh) => {
      const a = window.Clients.addSite(fresh, { address: loc.address });
      return { ...a, ok: a.added || a.reason === 'duplicate' };
    });
    if (r && r.ok) toast('Saved as a location');
    else if (r) toast(LOC_REASON[r.reason] || 'That location could not be saved.');
    renderLocations();
    if (window.Dialog && window.Dialog.armForNewScreen) window.Dialog.armForNewScreen();
  }

  // ---------- one client ----------
  // v214: a search still waiting for typing to pause is dropped.
  async function openClient(id) {
    clearTimeout(searchTimer);
    // v214 review: the record's fields (the contact type picker, Email,
    // Notes) are drawn where the row was tapped; the second tap of a
    // double tap must not land in them (dialog.js, v211).
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    // v232: the last client's link never shows under this one's name.
    if (window.ClientPageLink && window.ClientPageLink.clear) window.ClientPageLink.clear();
    current = await DB.getClient(id);
    if (!current) { toast('That client is no longer here.'); return openList(); }
    openedWith = { phone: current.phone || '', email: current.email || '', name: current.name || '' };

    values = {
      name: current.name, phone: current.phone, email: current.email,
      address: current.address, notes: current.notes, contactType: current.contactType || '',
    };
    renderer.setValues(values);
    renderer.renderSection(CLIENT_SECTION);

    const jobs = await DB.getJobs();
    const summary = window.Clients.summarise(current, jobs);

    titleEl.textContent = window.Clients.labelFor(current);
    clientSubtitleEl.textContent = summary.jobCount
      ? `${summary.jobCount} ${summary.jobCount === 1 ? 'job' : 'jobs'}`
        + (summary.nextDueAt ? ` · next due ${fmtDate(summary.nextDueAt)}` : '')
      : 'No jobs yet';

    // v227: "Locations": the main address, the places saved for the client,
    // and the places only seen on their jobs (clients.js locationsOf). The
    // visit counts are still derived from the jobs, as the old "Properties"
    // list was. A form left open on another client is not carried over.
    if (locClientId !== current.id) locForm = null;
    locClientId = current.id;
    locJobs = jobs;
    renderLocations();

    jobsEl.innerHTML = '';
    if (!summary.jobs.length) {
      jobsEl.innerHTML = '<p class="empty-hint">No jobs for this client yet.</p>';
    }
    for (const job of summary.jobs) {
      const li = document.createElement('li');
      li.className = 'report-section-item';
      li.innerHTML = `
        <span class="section-icon" style="background:${job.jobType === 'pest_treatment' ? '#166534' : '#b45309'}">${job.jobType === 'pest_treatment' ? '🧪' : '🐜'}</span>
        <span class="section-info">
          <span class="section-name">${escapeHtml(job.address || job.name || 'Job')}</span>
          <span class="section-sub">${escapeHtml(historyLine(job))}</span>
        </span>
        <span class="section-status status-dot-green">›</span>`;
      li.addEventListener('click', () => {
        if (window.showJobViewById) window.showJobViewById(job.id);
      });
      jobsEl.appendChild(li);
    }

    renderOffboardControls();
    renderOfficeRecords(current, jobs);
    show(clientView);
    // Armed again once it is drawn: reading the record can take longer than
    // the guard lasts on a phone with thousands of clients.
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  }

  // ---------- v214: the office side of a client's record ----------
  // Their dates from the old system (a contact import), their invoices, and
  // the messages and calls they have had, newest first. Read-only: nothing
  // here sends anything. Built here, so a stale cached page still opens.
  function section(id, title) {
    let wrap = document.getElementById(id);
    if (!wrap) {
      wrap = document.createElement('section');
      wrap.id = id;
      wrap.className = 'client-office-section';
      const h = document.createElement('h2');
      h.className = 'business-heading';
      h.textContent = title;
      wrap.appendChild(h);
      jobsEl.parentNode.appendChild(wrap);
    }
    while (wrap.children.length > 1) wrap.lastChild.remove();
    return wrap;
  }
  const textEl = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  let officeToken = 0;
  async function renderOfficeRecords(client, jobs) {
    const token = ++officeToken;
    const H = window.ClientHistory;
    renderOldSystem(client, jobs);
    if (!H) return;
    const [invoices, reports] = await Promise.all([
      DB.getAllInvoices ? DB.getAllInvoices() : [],
      DB.getAllReports ? DB.getAllReports() : [],
    ]);
    if (token !== officeToken) return;
    const I = window.Invoicing;
    const who = I && I.access ? I.access() : null;
    const rows = H.invoicesFor(client, jobs, invoices, who);

    // Invoices: hidden altogether for someone who sees none (a subcontractor,
    // or a technician before the server takes their invoices).
    const showInvoices = !!(who && who.invoicing && !who.sub);
    const inv = section('client-invoices-section', 'Invoices');
    inv.classList.toggle('hidden', !showInvoices);
    if (showInvoices) {
      if (!rows.length) {
        inv.appendChild(textEl('p', 'empty-hint', who.admin ? 'No invoices for this client yet.' : 'No invoices on your jobs for this client.'));
      } else {
        const ul = textEl('ul', 'report-section-list client-invoices');
        ul.id = 'client-invoices';
        for (const r of rows) {
          const li = textEl('li', `report-section-item client-invoice client-invoice-${r.state}`);
          li.dataset.invoiceId = r.id;
          li.tabIndex = 0;
          li.setAttribute('role', 'button');
          const info = textEl('span', 'section-info');
          info.append(
            textEl('span', 'section-name', r.number || 'No number yet'),
            textEl('span', 'section-sub', `${r.date ? fmtDate(r.date) : ''} · ${I.formatMoney(r.totalCents)} inc GST`),
          );
          li.append(info, textEl('span', `client-invoice-state state-${r.state}`, r.label), textEl('span', 'section-status status-dot-green', '›'));
          const open = () => { if (window.InvoiceUI && window.InvoiceUI.openById) window.InvoiceUI.openById(r.id, { from: 'client', clientId: client.id }); };
          li.addEventListener('click', open);
          li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
          ul.appendChild(li);
        }
        inv.appendChild(ul);
      }
    }

    // v230: their quotes, and "+ New quote" (quotes-ui.js).
    if (window.QuotesUI && window.QuotesUI.renderClientSection) {
      window.QuotesUI.renderClientSection(client, section('client-quotes-section', 'Quotes')).catch(() => null);
    }

    // v232: one link for this client to everything already shared with
    // them (client-page-link.js). The owner's only; hidden for anyone else.
    if (window.ClientPageLink && window.ClientPageLink.renderClientSection) {
      window.ClientPageLink.renderClientSection(client, section(window.ClientPageLink.SECTION_ID, 'Client page')).catch(() => null);
    }

    // Messages and calls: what this device knows now, the server's records
    // added when they arrive.
    const local = H.localEntries(client, jobs, reports, rows, invoices);
    drawMessages(local, null);
    const theirJobs = jobs.filter((j) => j.clientId === client.id).map((j) => j.id);
    const got = await H.fetchServer(theirJobs);
    if (token !== officeToken) return;
    drawMessages(local.concat(got.ok ? H.serverEntries(got.rows, got.sms, jobs) : []), got);
  }

  function drawMessages(entries, got) {
    const H = window.ClientHistory;
    const wrap = section('client-messages-section', 'Messages and calls');
    const list = H.newestFirst(entries);
    if (!list.length) {
      wrap.appendChild(textEl('p', 'empty-hint', got ? 'Nothing sent to this client yet, and no calls logged.' : 'Looking…'));
    } else {
      const ul = textEl('ul', 'client-messages');
      ul.id = 'client-messages';
      const cap = 40;
      list.slice(0, cap).forEach((m) => {
        const li = textEl('li', `client-message client-message-${m.kind}`);
        const top = textEl('div', 'client-message-top');
        top.append(textEl('span', 'client-message-title', m.title), textEl('span', 'client-message-when', fmtDate(m.at)));
        li.appendChild(top);
        if (m.detail) li.appendChild(textEl('div', 'client-message-detail', m.detail));
        if (m.status) li.appendChild(textEl('div', 'client-message-status', m.status));
        ul.appendChild(li);
      });
      wrap.appendChild(ul);
      if (list.length > cap) wrap.appendChild(textEl('p', 'client-messages-note', `The newest ${cap} of ${list.length} are shown.`));
    }
    const missing = got ? H.missingWords(got) : '';
    if (missing) wrap.appendChild(textEl('p', 'client-messages-note client-messages-missing', missing));
    if (got && got.ok && got.smsOk === false) wrap.appendChild(textEl('p', 'client-messages-note', 'Text replies could not be loaded.'));
  }

  // The dates a contact import brought, while they still mean something.
  function renderOldSystem(client, jobs) {
    let box = document.getElementById('client-old-system');
    const has = !!(client.lastServiceAt || client.nextDueAt);
    if (!has) { if (box) box.remove(); return; }
    if (!box) {
      box = textEl('div', 'client-old-system');
      box.id = 'client-old-system';
      fieldsEl.parentNode.insertBefore(box, propsEl.previousElementSibling || propsEl);
    }
    box.textContent = '';
    const theirs = jobs.some((j) => j.clientId === client.id);
    box.appendChild(textEl('div', 'client-old-system-title', 'From your old system'));
    const bits = [];
    if (client.lastServiceAt) bits.push(`Last service ${fmtDate(client.lastServiceAt)}`);
    if (client.nextDueAt) bits.push(`Next due ${fmtDate(client.nextDueAt)}`);
    box.appendChild(textEl('div', 'client-old-system-dates', bits.join(' · ')));
    box.appendChild(textEl('p', 'client-old-system-note', theirs
      ? 'Scope has a job for this client now, so its dates are the ones used.'
      : 'Shown in Follow-ups when it falls due, until Scope has a job for them. Nothing is sent by itself.'));
    if (client.nextDueAt) {
      const b = textEl('button', 'btn btn-secondary client-clear-due', 'Clear the due date');
      b.type = 'button';
      b.id = 'client-clear-due-btn';
      b.addEventListener('click', async () => {
        const ok = await askConfirm('They stop showing in Follow-ups as due. Their last service date is kept.', { title: 'Clear the due date?', okLabel: 'Clear it' });
        if (!ok || !current) return;
        const fresh = await DB.getClient(current.id);
        if (!fresh) return;
        current = await DB.saveClient(Object.assign({}, fresh, typed(), { nextDueAt: null }));
        toast('Due date cleared.');
        await openClient(current.id);
      });
      box.appendChild(b);
    }
  }

  const FIELDS = ['name', 'phone', 'email', 'contactType', 'address', 'notes'];
  const typed = () => Object.fromEntries(FIELDS.map((k) => [k, (values && values[k]) || '']));
  const changed = () => FIELDS.some((k) => String((values && values[k]) || '') !== String(current[k] || ''));

  // What a history row says (v163): what the job was, where it stands, and
  // the date that matters for it. It used to repeat the address and show the
  // day the job was typed in, so a job booked for today read "17 Nov".
  function historyLine(job) {
    // v210: the service it was booked as, when it was (services.js).
    const what = (window.Services && window.Services.labelFor(job))
      || (job.jobType === 'pest_treatment' ? 'Pest treatment' : 'Termite inspection');
    // v226 (review RM226-2): a started spray job reads "Treatment In Progress".
    const status = (DB.JOB_STATUS_LABELS && DB.JOB_STATUS_LABELS[job.status] ? DB.jobStatusLabel(job) : '') || job.status || '';
    let when = '';
    if (job.inspectionEndedAt) when = `done ${fmtDate(job.inspectionEndedAt)}`;
    else if (job.scheduledAt && job.status !== 'completed') when = `booked ${fmtDate(job.scheduledAt)}`;
    else if (job.scheduledAt) when = fmtDate(job.scheduledAt);
    else if (job.createdAt) when = `added ${fmtDate(job.createdAt)}`;
    return [what, status, when].filter(Boolean).join(' · ');
  }

  async function save() {
    // The form marks the name required; it was saved blank and the list then
    // showed the phone number as the name (overnight run, 29 Nov 2026).
    if (!String(typed().name || '').trim()) { toast('Enter the client\'s name.'); return; }
    if (await stopForDuplicate()) return;
    const loc = await savePendingLocation();
    if (loc === 'blocked') return;
    const before = Object.assign({}, current);
    current = await DB.saveClient(await withFreshSites(current, typed()));
    const updated = await carryContactToOpenJobs(before, current);
    const what = loc === 'saved' ? 'Client and location saved' : 'Client saved';
    toast(updated ? `${what}, and ${updated} upcoming ${updated === 1 ? 'job' : 'jobs'} updated` : what);
    await openList();
  }

  // v227 (review R1-5): the client as saved now, with what was typed on top.
  // The card's copy was read when it opened; a location that arrived by
  // sync (or an import) since was wiped by the next Save, and the removal
  // then went to every device. The saved list is never a box on this form,
  // so it is always taken from the record as it is now.
  async function withFreshSites(base, fields) {
    const fresh = base && base.id ? await DB.getClient(base.id).catch(() => null) : null;
    return Object.assign({}, fresh || base, fields);
  }

  // A new phone or email reaches the jobs still to come (v164). The office-
  // admin test changed a number here and the booked job kept the old one, so
  // the booking email and reminders would have gone to the old contact.
  // Finished jobs are left alone on purpose (see clients.js: a report that
  // went out keeps saying what it said). Asks first, because a job can have
  // a different contact on purpose (a tenant, a property manager).
  async function carryContactToOpenJobs(before, after) {
    const phoneChanged = String(before.phone || '') !== String(after.phone || '') && after.phone;
    const emailChanged = String(before.email || '') !== String(after.email || '') && after.email;
    if (!phoneChanged && !emailChanged) return 0;
    const open = (await DB.getJobsForClient(after.id)).filter((j) => j.status !== 'completed'
      && ((phoneChanged && j.clientPhone !== after.phone) || (emailChanged && j.clientEmail !== after.email)));
    if (!open.length) return 0;
    const what = [phoneChanged && 'phone number', emailChanged && 'email'].filter(Boolean).join(' and ');
    const ok = await askConfirm(
      `${open.length === 1 ? 'Their upcoming job still has' : `${open.length} upcoming jobs still have`} the old ${what}. `
      + 'Booking details and reminders go to the contact on the job. Finished jobs and sent reports are not changed.',
      { title: `Use the new ${what} on upcoming jobs?`, okLabel: 'Update them', cancelLabel: 'Leave them' },
    );
    if (!ok) return 0;
    for (const j of open) {
      const patch = {};
      if (phoneChanged) patch.clientPhone = after.phone;
      if (emailChanged) patch.clientEmail = after.email;
      await DB.updateJob(j.id, patch);
    }
    return open.length;
  }

  async function removeClient() {
    if (!(await window.Common.adminOnlyDelete('a client'))) return;
    const jobs = await DB.getJobsForClient(current.id);
    const ok = await askConfirm(
      jobs.length
        ? `${window.Clients.labelFor(current)} has ${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'}. `
          + 'The jobs and their reports are kept — they simply stop being grouped under this client.'
        : 'This client has no jobs.',
      { title: 'Delete this client?', okLabel: 'Delete', danger: true }
    );
    if (!ok) return;
    const client = current;
    current = null;
    // Held back for ten seconds with an Undo (undo-delete.js). The jobs are only
    // unlinked from this client when the delete really happens.
    await openList();
    await window.UndoDelete.start({
      kind: 'client',
      ids: [client.id],
      message: `${window.Clients ? window.Clients.labelFor(client) : (client.name || 'Client')} deleted`,
      commit: () => DB.deleteClient(client.id),
      refresh: async () => { if (!listView.classList.contains('hidden')) await openList(); },
    });
  }

  // v211: a phone number or email that another client already has. The
  // same client could be saved again and again ("+ New client" with Ada
  // Okafor's mobile made a second Ada). Asks first: open the client already
  // here, or save this one as a new client anyway. Back, Esc or a tap outside
  // keeps editing. Only for a phone or email changed on this screen.
  // Returns true when the save should not go ahead.
  // v227 (Tal, 13 Dec 2026: "show the user that there is a duplicate or
  // possible duplicate"): the same name counts too, and the question shows
  // who is already here (name, phone, address) so the person can tell.
  // The name is compared whole, letters and numbers only ("ada okafor" is
  // "Ada Okafor"), never loosely: "John" alone is not every John.
  let openedWith = { phone: '', email: '', name: '' };
  let madeHere = '';
  const nameKeyOf = (name) => {
    const I = window.ContactsImport;
    if (I && I.nameKey) return I.nameKey(name);
    return String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  };
  async function stopForDuplicate() {
    const C = window.Clients;
    if (!current || !C || !C.matchClient) return false;
    const t = typed();
    const phone = String(t.phone || '').trim();
    const email = String(t.email || '').trim();
    const phoneNew = !!phone && C.normalisePhone(phone) !== C.normalisePhone(openedWith.phone);
    const emailNew = !!email && C.normaliseEmail(email) !== C.normaliseEmail(openedWith.email);
    const nk = nameKeyOf(t.name);
    const nameNew = !!nk && nk !== nameKeyOf(openedWith.name);
    if (!phoneNew && !emailNew && !nameNew) return false;
    const others = (await DB.getClients()).filter((c) => c && c.id !== current.id);
    let match = phoneNew || emailNew ? C.matchClient(others, { phone: phoneNew ? phone : '', email: emailNew ? email : '' }) : null;
    let what = '';
    if (match) {
      what = phoneNew && C.normalisePhone(match.phone) === C.normalisePhone(phone) ? 'already has this phone number' : 'already has this email';
    } else if (nameNew) {
      match = others.find((c) => nameKeyOf(c.name) === nk) || null;
      what = 'has the same name';
    }
    if (!match) return false;
    const who = C.labelFor(match);
    const seen = [String(match.name || '').trim() || who, match.phone, match.address]
      .map((v) => String(v || '').trim()).filter(Boolean).join(', ');
    const adding = !!madeHere && current.id === madeHere;
    const answer = await askConfirm(
      `Possible duplicate: ${seen}. ${who} ${what}${match.archivedAt ? ' (offboarded)' : ''}. `
        + `Open that client, or ${adding ? 'add this one anyway' : 'save this one anyway'}?`,
      { title: 'Possible duplicate', okLabel: 'Open that client', cancelLabel: adding ? 'Add anyway' : 'Save anyway', dismissValue: null },
    );
    if (answer === null) return true;
    if (!answer) return false;
    // The client made just now on "+ New client", with no jobs, is not kept.
    const made = current;
    current = null;
    if (made && made.id === madeHere && !(await DB.getJobsForClient(made.id)).length) await DB.deleteClient(made.id);
    madeHere = '';
    await openClient(match.id);
    return true;
  }

  // One at a time: a second tap before the first finishes made a second blank client.
  let creatingClient = false;
  async function newClient() {
    if (creatingClient) return;
    creatingClient = true;
    try {
      const created = await DB.addClient({ name: '' });
      madeHere = created.id;
      await openClient(created.id);
    } finally {
      creatingClient = false;
    }
  }

  // "+ New client" creates the record at once. Backing out with nothing typed
  // (and no jobs hanging off it) must not leave a blank client in the list.
  // v214 review (seen in the chaos run, there since v213): a double Back on
  // a blank new client ran this twice; the second read `current` after the
  // first had set it to null. One leave at a time, on its own copy.
  let leaving = false;
  async function leaveClient() {
    if (leaving) return;
    leaving = true;
    try {
      if (!(await keepWhatWasTyped())) return;
      await openList();
    } finally {
      leaving = false;
    }
  }
  // What Back (and "Book a job") keep before leaving the card: what was
  // typed, and (v227, review R2-2) a location typed and not saved yet.
  // False when the card must stay open (a possible duplicate, or a location
  // that cannot be saved).
  async function keepWhatWasTyped() {
    const here = current;
    if (!here) return true;
    // A blank "+ New client" left with nothing typed is not kept, even with
    // a location half-typed: a place with no client to belong to.
    const empty = !['name', 'phone', 'email', 'address', 'notes']
      .some((k) => String((values && values[k]) || '').trim() || String(here[k] || '').trim())
      && !(window.Clients.sitesOf(here).length);
    if (empty && !(await DB.getJobsForClient(here.id)).length) {
      locForm = null;
      await DB.deleteClient(here.id);
      if (current === here) current = null;
      return true;
    }
    const loc = await savePendingLocation();
    if (loc === 'blocked') return false;
    const now = current && current.id === here.id ? current : here;
    if (changed()) {
      if (await stopForDuplicate()) return false;
      // Back keeps what was typed (v157), the way the invoice screen does.
      // It used to drop a corrected phone number without a word.
      current = await DB.saveClient(await withFreshSites(now, typed()));
      toast(loc === 'saved' ? 'Client and location saved' : 'Client saved');
    } else if (loc === 'saved') {
      toast('Location saved');
    }
    return true;
  }

  // v227 (review R2-5): New Job for this client, their locations offered.
  async function bookForClient() {
    if (leaving || locBusy || !current) return;
    leaving = true;
    try {
      const id = current.id;
      if (!String(typed().name || '').trim() && !String(current.name || '').trim()) { toast('Enter the client\'s name.'); return; }
      if (!(await keepWhatWasTyped())) return;
      const client = await DB.getClient(id);
      if (!client) return;
      current = null;
      window.openNewJobForClient(client);
    } finally {
      leaving = false;
    }
  }

  // v239: the Builds board for this builder. What was typed is kept first,
  // as Back keeps it; Back on the board comes back to this card.
  async function openBuildsForClient() {
    if (leaving || locBusy || !current || !window.BuildsUI) return;
    leaving = true;
    try {
      const id = current.id;
      if (!(await keepWhatWasTyped())) return;
      current = null;
      await window.BuildsUI.open({ builderId: id, from: 'client' });
    } finally {
      leaving = false;
    }
  }

  // v214: searched when typing pauses, not on every key (thousands of clients).
  let searchTimer = null;
  searchEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderList, SEARCH_PAUSE_MS);
  });
  el('client-save-btn').addEventListener('click', save);
  el('client-delete-btn').addEventListener('click', removeClient);
  el('client-new-btn').addEventListener('click', newClient);
  el('client-back-btn').addEventListener('click', leaveClient);
  el('clients-back-btn').addEventListener('click', () => {
    if (window.showJobListView) window.showJobListView();
  });

  const openBtn = document.getElementById('open-clients-btn');
  if (openBtn) openBtn.addEventListener('click', openList);

  window.ClientsUI = {
    open: openList, openClient, currentId: () => (current && current.id) || null, CLIENT_SECTION,
    // v214: for the suite and the import screen.
    isOwner,
    lastRenderMs: () => lastRenderMs,
    renders: () => renderCount,
    drawnRows: () => drawnCount,
    shownCount: () => shownList.length,
    SEARCH_PAUSE_MS,
  };
})();
