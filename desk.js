// ---------------------------------------------------------------------------
// desk.js - Scope on a PC, laptop or large tablet (v208): the bar of labelled
// icons across the top, the one search box, and Home as the place to start.
//
// PURPOSE   Tal: "log in on the PC and select where you want to go." On a wide
//           screen the bottom tab bar (a phone's thumb reach) gives way to a
//           bar across the top that is always there, naming every place he
//           can go, with a search box that finds a client, job or invoice.
// WHEN      The window is at least 900px wide: body gets class "desk", and
//           every desk-only style is keyed on it. Below 900px nothing changes
//           at all. Followed live as the window is resized. Under the test
//           suite (IS_TEST) it stays off unless window.DESK_IN_TEST is true
//           (or the frame was opened with &desk=1), so the existing tests,
//           which run in a phone-sized frame, see exactly the phone app.
// EXPOSES   window.Desk = { isOn, apply, who, update, currentItem, press,
//           newJob, navigate, leaveScreen, ITEMS, TOP_VIEWS, ensureIndex,
//           runSearch, closeResults, markStale }
// DEPENDS   Home (home.js) for the search; HomeUI (home-ui.js); TabBar and
//           TodayUI for Today / Jobs; the More sheet's opener buttons, which
//           are still the code that opens each screen: the bar presses them,
//           exactly as tabbar.js does, rather than repeating what they do.
//           The last item, More, opens that same sheet for what the bar does
//           not name (Referrals, SOPs, safety statements, the chemical
//           register, subcontractors, a partner, light or dark).
// TESTS     tests/run-tests.js - "PC home (v208)" group.
//
// Built here rather than in index.html, so a stale cached page paired with
// this fresh script cannot show a half-built bar.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.Desk) return;

  // 900 px wide AND 500 px tall: a big phone on its side is 915 to 932 px
  // wide but 440 px or less tall, and must stay the phone app (code review,
  // v208: the tab bar went and a two-row bar left 180 px for the job).
  // Tablets and laptops are well over 500 px tall.
  const WIDE = '(min-width: 900px) and (min-height: 500px)';
  const mq = window.matchMedia ? window.matchMedia(WIDE) : null;
  // Between these widths the search box shares one row with the items and is
  // too short for the full hint, so it just says "Search".
  const TIGHT = '(min-width: 1150px) and (max-width: 1219px)';
  const mqTight = window.matchMedia ? window.matchMedia(TIGHT) : null;
  // A frame opened with &desk=1 under the suite starts in desk mode, so a test
  // can check what the app opens on.
  if (window.IS_TEST && /[?&]desk=1(&|$)/.test(window.location.search || '')) window.DESK_IN_TEST = true;

  const allowed = () => !window.IS_TEST || window.DESK_IN_TEST === true;
  const wide = () => (mq ? mq.matches : (window.innerWidth || 0) >= 900 && (window.innerHeight || 0) >= 500);
  let on = false;
  const isOn = () => on;

  const $ = (id) => document.getElementById(id);
  const press = (id) => { const b = $(id); if (b) b.click(); return !!b; };

  // Who is signed in, and which parts of Scope the business uses. The same
  // rules the phone app follows: admin as app.js isAdminUser (demo and a
  // phone with no sign-in show everything; the server holds the real line),
  // a subcontractor as subcontractor.js, parts as parts.js.
  // invoicing (v209): may invoice at all (the owner, or a technician once the
  // server takes their invoices); email: who a technician is, so their
  // invoice counts and searches are only their own jobs' (invoicing.js).
  function who() {
    const sub = !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());
    let admin;
    if (sub) admin = false;
    else if (window.IS_DEMO) admin = true;
    else if (!window.Sync || typeof window.Sync.isAdmin !== 'function') admin = true;
    else admin = !!window.Sync.isAdmin();
    const part = (id) => !window.Parts || typeof window.Parts.isOn !== 'function' || window.Parts.isOn(id);
    const acc = window.Invoicing && typeof window.Invoicing.access === 'function' ? window.Invoicing.access() : null;
    return {
      sub, admin,
      invoicing: !sub && (acc ? !!acc.invoicing : admin),
      email: acc ? acc.email : '',
      // v216: jobs nobody is assigned to count as theirs to invoice, unless
      // the owner switched that off for them (invoicing.js access).
      unassigned: acc ? acc.unassigned !== false : true,
      parts: { enquiries: part('enquiries'), followups: part('followups'), figures: part('figures'), stations: part('stations'), invoices: part('invoices') },
    };
  }

  function currentView() {
    const open = Array.from(document.querySelectorAll('section.view')).filter((v) => !v.classList.contains('hidden'));
    return open.length ? open[open.length - 1].id : '';
  }

  function goTab(tab) {
    if (window.TabBar && window.TabBar.go) { window.TabBar.go(tab); return; }
    if (window.TodayUI) window.TodayUI.setTab(tab === 'jobs' ? 'all' : 'today');
    if (window.showJobListView) window.showJobListView();
  }

  // ---------- Leaving a screen its own way ----------
  // The phone's tab bar is hidden on the screens you drill into (a job, a
  // client, an invoice, a report section), so the only way off them is their
  // own Back, which saves what was typed or asks first. The bar here is on
  // every screen, so before it goes anywhere it presses that same Back, as
  // many times as it takes to reach a top-level screen, and goes nowhere if
  // a question comes up and the answer is to stay (code review, v208: a
  // changed phone number, a typed enquiry and twenty seconds of invoice
  // edits were lost to a click on the bar).
  const TOP_VIEWS = new Set([
    'view-home', 'view-joblist', 'view-login', 'view-scheduler', 'view-leads', 'view-clients', 'view-followups',
    'view-business', 'view-assets', 'view-archive', 'view-referrals', 'view-sops', 'view-swms-list', 'view-chem-register',
    'view-chem-stock', 'view-quotes', 'view-builds',
  ]);
  const visible = (b) => !!b && b.getBoundingClientRect().width > 1 && !b.closest('.hidden');
  const dialogUp = () => !!document.querySelector('body > .app-dialog');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SETTLE_MS = 2500;
  const AFTER_QUESTION_MS = 800;

  // Waits for the screen to change. False when it will not: the question was
  // answered "stay", or nothing happened.
  async function settled(from) {
    const started = Date.now();
    let askedAt = 0;
    for (;;) {
      await sleep(25);
      const v = currentView();
      if (v && v !== from) return true;
      if (dialogUp()) { askedAt = Date.now(); continue; }
      if (askedAt && Date.now() - askedAt > AFTER_QUESTION_MS) return false;
      if (!askedAt && Date.now() - started > SETTLE_MS) return false;
    }
  }

  // v226 (BREAK-2): screens the bar leaves straight away, without pressing
  // their Back. Import contacts' Back steps back one step at a time on the
  // same screen (so the bar waited, timed out, and took three clicks), and
  // its last Back threw the file away. Left directly, the screen notes the
  // time and opening it again within half an hour carries on where it was.
  // While an import is saving, its Back is still pressed: it asks first.
  function leavesDirectly(v) {
    // v242: and Import bookings (calendar-import-ui.js), the same way.
    if (v !== 'view-contacts-import' && v !== 'view-calendar-import') return false;
    const ui = v === 'view-calendar-import' ? window.CalendarImportUI : window.ContactsImportUI;
    const s = ui && typeof ui.state === 'function' ? ui.state() : null;
    return !(s && s.running);
  }

  async function leaveScreen() {
    for (let i = 0; i < 8; i++) {
      const v = currentView();
      if (!v || TOP_VIEWS.has(v)) return true;
      if (leavesDirectly(v)) return true;
      const back = Array.from(document.querySelectorAll(`#${v} button[id$="back-btn"]`)).find(visible);
      if (!back) return true;
      back.click();
      if (!await settled(v)) return false;
    }
    return true;
  }

  // Runs `fn` once the screen on show has been left (when `leave`). A second
  // click while that is under way replaces the first.
  let leaving = null;
  let nextGo = null;
  async function navigate(fn, leave) {
    closeResults();
    if (leave && on) {
      nextGo = fn;
      if (leaving) return false;
      leaving = leaveScreen();
      let ok = false;
      try { ok = await leaving; } catch (e) { ok = false; } finally { leaving = null; }
      const go = nextGo;
      nextGo = null;
      if (!ok) { update(); return false; }
      fn = go || fn;
    }
    try { await fn(); } finally { update(); }
    return true;
  }

  // + New job: the job list's own form, opened by its own button. Cancel
  // puts you back where you pressed it (usability review, v208: from Home,
  // Cancel left Tal on Today).
  let newJobFrom = '';
  function newJob() {
    return navigate(() => {
      newJobFrom = currentItem();
      if (currentView() !== 'view-joblist' && window.showJobListView) window.showJobListView();
      press('new-job-btn');
    }, true);
  }
  // v218 (B04): once the form has actually closed. Cancel on a half-typed
  // booking asks first now, and "Keep editing" must leave you on the form.
  document.addEventListener('scope:newjob-cancelled', () => {
    if (!on) return;
    const from = newJobFrom;
    newJobFrom = '';
    if (!from || from === 'today' || from === 'jobs') return;
    const item = ITEMS.find((x) => x.id === from);
    if (item) setTimeout(() => { if (on && currentView() === 'view-joblist') { item.go(); update(); } }, 0);
  }, true);

  // ---------- The bar ----------
  // Line icons drawn for Scope (24 x 24, stroked). Today, Jobs, Diary and
  // Enquiries are the bottom tab bar's own, so the two bars read as one app.
  const TAB_ICON = (id) => {
    const t = window.TabBar && window.TabBar.TABS ? window.TabBar.TABS.find((x) => x.id === id) : null;
    return t ? t.icon : '';
  };
  const ICON = {
    home: 'M3.5 11 12 4l8.5 7M5.5 9.5V19a1 1 0 0 0 1 1H10v-5.5h4V20h3.5a1 1 0 0 0 1-1V9.5',
    clients: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5c1.8.8 3 2.9 3 5.5',
    followups: 'M5 4h3l1.5 4-2 1.5a11 11 0 0 0 5 5l1.5-2 4 1.5v3a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z',
    money: 'M12 3v18M16.5 7.5c0-1.9-2-3-4.5-3s-4.5 1.2-4.5 3 1.6 2.6 4.5 3.3 4.5 1.6 4.5 3.5-2 3.2-4.5 3.2-4.5-1.3-4.5-3.2',
    stations: 'M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    reports: 'M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5M9 13h6M9 17h6',
    team: 'M4 6h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM9 12.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 16.5c.5-1.5 1.6-2.3 3-2.3s2.5.8 3 2.3M14 10h4M14 13.5h4',
    help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
    settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
    more: 'M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z',
    search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  };

  // ---------- More ----------
  // The rest of the phone's More sheet: Referrals, the SOP library, safety
  // statements, the chemical register, subcontractors, a partner business,
  // and the light / dark choice. On a phone the sheet opens over the job list
  // it lives in; here it opens over whatever screen is up, so it is lifted
  // onto the page while the bar is in use, and put back for a phone. The
  // places the bar already names are left out of it (styles.css).
  let sheetHome = null;
  function liftSheet() {
    const sheet = $('more-sheet');
    if (!sheet || !document.body || sheet.parentNode === document.body) return sheet;
    sheetHome = { parent: sheet.parentNode, next: sheet.nextSibling };
    document.body.appendChild(sheet);
    return sheet;
  }
  function putSheetBack() {
    const sheet = $('more-sheet');
    if (!sheet || !sheetHome) return;
    sheet.classList.add('hidden');
    const { parent, next } = sheetHome;
    sheetHome = null;
    if (!parent || !parent.isConnected) return;
    parent.insertBefore(sheet, next && next.parentNode === parent ? next : null);
  }
  function openMore() {
    // Not over an open panel or photo (v211, button-mash run: Enter on More
    // opened the More sheet over a photo that was open).
    const over = Array.from(document.querySelectorAll('body > .modal, body > .tester-feedback'))
      .some((m) => !m.classList.contains('hidden') && m.getClientRects().length > 0);
    if (over) return;
    const sheet = liftSheet();
    if (!sheet) return;
    // Its own button, so the sheet does exactly what it does on a phone.
    if (!press('open-more-btn')) sheet.classList.remove('hidden');
  }

  // Every place the bar can take you. `show` mirrors who can open that door
  // on a phone today (the More sheet, is-sub in styles.css, parts.js); Money
  // and Team are for an admin only. `go` presses the button that has always
  // opened the screen. `leave`: the screen on show is left its own way first
  // (see leaveScreen); not for Team, Help and Settings, which open over it
  // (Help answers for the screen you are on).
  const ITEMS = [
    { id: 'home', label: 'Home', icon: ICON.home, leave: true, show: () => true, go: () => { if (window.HomeUI) return window.HomeUI.open(); return null; } },
    { id: 'today', label: 'Today', icon: TAB_ICON('today'), leave: true, show: () => true, go: () => goTab('today') },
    { id: 'jobs', label: 'Jobs', icon: TAB_ICON('jobs'), leave: true, show: () => true, go: () => goTab('jobs') },
    { id: 'diary', label: 'Diary', icon: TAB_ICON('diary'), leave: true, show: (w) => !w.sub, go: () => press('open-scheduler-btn') },
    { id: 'leads', label: 'Enquiries', icon: TAB_ICON('leads'), leave: true, show: (w) => !w.sub && w.parts.enquiries, go: () => press('open-leads-btn') },
    { id: 'clients', label: 'Clients', icon: ICON.clients, leave: true, show: (w) => !w.sub, go: () => press('open-clients-btn') },
    { id: 'followups', label: 'Follow-ups', icon: ICON.followups, leave: true, show: (w) => !w.sub && w.parts.followups, go: () => press('open-followups-btn') },
    { id: 'money', label: 'Figures', icon: ICON.money, leave: true, show: (w) => w.admin && w.parts.figures, go: () => press('open-business-btn') },
    { id: 'stations', label: 'Stations', icon: ICON.stations, leave: true, show: (w) => !w.sub && w.parts.stations, go: () => press('open-assets-btn') },
    { id: 'reports', label: 'Reports', icon: ICON.reports, leave: true, show: (w) => !w.sub, go: () => press('open-archive-btn') },
    { id: 'team', label: 'Team', icon: ICON.team, show: (w) => w.admin, go: () => press('open-team-btn') },
    { id: 'help', label: 'Help', icon: ICON.help, show: (w) => !w.sub, go: () => press('open-help-btn') },
    // A subcontractor's Settings is their own details (app.js openBusinessDetails).
    { id: 'settings', label: (w) => (w.sub ? 'My details' : 'Settings'), icon: ICON.settings, show: () => true, go: () => press('open-settings-btn') },
    // Everything else the phone keeps behind More, which a subcontractor's
    // phone does not show them either. Its items open screens, so the screen
    // on show is left first, as for the rest of the bar.
    { id: 'more', label: 'More', icon: ICON.more, leave: true, show: (w) => !w.sub, go: openMore },
  ];

  // Which item is lit for each screen. A screen you drill into lights the
  // place it belongs to.
  const VIEW_ITEM = {
    'view-home': 'home',
    'view-scheduler': 'diary',
    'view-leads': 'leads', 'view-lead': 'leads',
    'view-clients': 'clients', 'view-client': 'clients', 'view-contacts-import': 'clients',
    // v242: Import bookings lights the Diary (it is opened from there, and Clients).
    'view-calendar-import': 'diary',
    'view-followups': 'followups',
    'view-business': 'money',
    'view-assets': 'stations', 'view-asset-property': 'stations', 'view-asset-stickers': 'stations',
    'view-archive': 'reports',
    'view-job': 'jobs', 'view-report': 'jobs', 'view-report-section': 'jobs', 'view-check-sign': 'jobs', 'view-invoice': 'jobs',
    'view-referrals': 'more', 'view-sops': 'more', 'view-sop': 'more', 'view-sop-edit': 'more',
    'view-swms-list': 'more', 'view-swms': 'more', 'view-swms-section': 'more', 'view-chem-register': 'more',
    'view-chem-stock': 'more',
    // v230: quotes (quotes-ui.js).
    'view-quotes': 'more', 'view-quote': 'more',
    // v239: the Builds board (builds-ui.js).
    'view-builds': 'more',
  };
  // Help, Team and Settings open as panels over the screen; while one is
  // open, it is where you are.
  const PANEL_ITEM = {
    'help-panel': 'help', 'team-panel': 'team', 'business-panel': 'settings', 'sub-details-panel': 'settings',
    'subs-panel': 'more', 'partners-panel': 'more',
  };

  function currentItem() {
    const sheet = $('more-sheet');
    if (sheet && !sheet.classList.contains('hidden') && sheet.parentNode === document.body) return 'more';
    for (const [id, item] of Object.entries(PANEL_ITEM)) {
      const p = $(id);
      if (p && p.parentNode === document.body && !p.classList.contains('hidden')) return item;
    }
    const v = currentView();
    if (v === 'view-joblist') return window.TodayUI && window.TodayUI.getTab() === 'all' ? 'jobs' : 'today';
    return VIEW_ITEM[v] || '';
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svg(d, cls) {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', cls);
    s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    s.appendChild(p);
    return s;
  }

  let bar = null;
  let input = null;
  let results = null;

  function build() {
    if (bar || !document.body) return;
    bar = document.createElement('nav');
    bar.id = 'desk-bar';
    bar.className = 'desk-bar';
    bar.setAttribute('aria-label', 'Main');
    const nav = document.createElement('div');
    nav.className = 'desk-nav';
    for (const item of ITEMS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.id = `desk-${item.id}`;
      b.className = 'desk-item';
      b.dataset.desk = item.id;
      b.appendChild(svg(item.icon, 'desk-icon'));
      const label = document.createElement('span');
      label.className = 'desk-item-label';
      label.textContent = typeof item.label === 'function' ? item.label(who()) : item.label;
      b.appendChild(label);
      b.addEventListener('click', () => { navigate(item.go, !!item.leave); });
      nav.appendChild(b);
    }

    const actions = document.createElement('div');
    actions.className = 'desk-actions';
    const add = document.createElement('button');
    add.type = 'button';
    add.id = 'desk-new-job';
    add.className = 'btn btn-primary desk-new';
    add.textContent = '+ New job';
    add.addEventListener('click', () => { newJob(); });

    const search = document.createElement('div');
    search.className = 'desk-search';
    search.id = 'desk-search';
    search.appendChild(svg(ICON.search, 'desk-search-icon'));
    input = document.createElement('input');
    input.type = 'search';
    input.id = 'desk-search-input';
    input.className = 'desk-search-input';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', 'desk-search-results');
    input.setAttribute('aria-label', 'Search');
    results = document.createElement('div');
    results.id = 'desk-search-results';
    results.className = 'desk-results hidden';
    results.setAttribute('role', 'listbox');
    results.setAttribute('aria-label', 'Search results');
    search.appendChild(input);
    search.appendChild(results);
    actions.appendChild(add);
    actions.appendChild(search);

    bar.appendChild(nav);
    bar.appendChild(actions);
    placeBar();
    wireSearch();
  }

  // At the top of the page, under the demo banner when there is one: desk
  // mode can start after the banner is up (a window widened, a tablet
  // turned), and the bar went above it (code review, v208).
  function placeBar() {
    if (!bar || !document.body) return;
    const banner = document.querySelector('body > .demo-banner');
    if (banner) { if (banner.nextElementSibling !== bar) banner.after(bar); }
    else if (document.body.firstElementChild !== bar) document.body.insertBefore(bar, document.body.firstChild);
  }

  function update() {
    if (!bar) return;
    const w = who();
    const lit = currentItem();
    for (const item of ITEMS) {
      const b = $(`desk-${item.id}`);
      if (!b) continue;
      const visible = !!item.show(w);
      b.classList.toggle('hidden', !visible);
      const label = typeof item.label === 'function' ? item.label(w) : item.label;
      const span = b.querySelector('.desk-item-label');
      if (span && span.textContent !== label) span.textContent = label;
      const active = visible && item.id === lit;
      b.classList.toggle('active', active);
      if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    }
    if (input) {
      const tight = !!(mqTight && mqTight.matches);
      const what = w.sub ? 'Search jobs' : (tight ? 'Search' : (w.invoicing && w.parts.invoices ? 'Search clients, jobs, invoices' : 'Search clients and jobs'));
      if (input.placeholder !== what) input.placeholder = what;
    }
    // Nothing to go to before signing in.
    bar.classList.toggle('desk-bar-off', currentView() === 'view-login');
  }

  // ---------- One search box ----------
  // Built once and kept until a job, client or invoice is written (DB counts
  // each write), or who is signed in or what the business uses changes. So a
  // client added a moment ago is found, and a search never waits on reading
  // thousands of records that have not changed.
  let index = null;
  let indexing = null;
  let indexSig = '';
  const markStale = () => { indexSig = ''; };
  function signature() {
    const w = who();
    const count = (s) => (window.DB && typeof window.DB.writeCount === 'function' ? window.DB.writeCount(s) : `${Date.now()}.${Math.random()}`);
    return [w.sub ? 1 : 0, w.admin ? 1 : 0, w.invoicing ? 1 : 0, w.email || '', w.parts.invoices ? 1 : 0, count('jobs'), count('clients'), count('invoices')].join('|');
  }

  async function ensureIndex(force) {
    if (indexing) await indexing.catch(() => null);
    const sig = signature(); // before reading: a write during the read moves it on
    if (index && !force && sig === indexSig) return index;
    indexing = (async () => {
      const w = who();
      // A technician finds the invoices of their own jobs (v209).
      const withInvoices = w.invoicing && w.parts.invoices;
      const stores = ['jobs'];
      if (!w.sub) stores.push('clients');
      if (withInvoices) stores.push('invoices');
      let got;
      if (window.HomeUI && typeof window.HomeUI.records === 'function') got = await window.HomeUI.records(stores);
      else {
        const [jobs, clients, invoices] = await Promise.all([
          window.DB.getJobs(), w.sub ? [] : window.DB.getClients(), withInvoices ? window.DB.getAllInvoices() : [],
        ]);
        got = { jobs, clients, invoices };
      }
      let invoices = got.invoices || [];
      if (withInvoices && !w.admin && window.Invoicing && window.Invoicing.visibleInvoices) {
        invoices = window.Invoicing.visibleInvoices(invoices, got.jobs || []);
      }
      index = window.Home.searchIndex({ jobs: got.jobs || [], clients: got.clients || [], invoices }, { clients: !w.sub, invoices: withInvoices });
      indexSig = sig;
      return index;
    })();
    try { return await indexing; } finally { indexing = null; }
  }

  let options = [];
  let active = -1;
  let timer = null;
  let lastQuery = '';
  // The words the list on show was drawn for. Enter opens from it only when
  // they are still what is in the box (code review, v208: typing on while the
  // list was rebuilt let Enter open the old list's top result).
  let drawnQuery = '';
  const DEBOUNCE_MS = 150;

  function closeResults() {
    if (!results) return;
    results.classList.add('hidden');
    results.textContent = '';
    options = [];
    active = -1;
    drawnQuery = '';
    if (input) { input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  }

  function highlight(i) {
    if (!options.length) return;
    active = Math.max(0, Math.min(options.length - 1, i));
    options.forEach((o, k) => {
      o.el.classList.toggle('active', k === active);
      o.el.setAttribute('aria-selected', String(k === active));
    });
    const cur = options[active].el;
    if (input) input.setAttribute('aria-activedescendant', cur.id);
    if (cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  }

  // The screen on show is left its own way first, as for the bar.
  async function openRow(row) {
    closeResults();
    if (input) { input.value = ''; input.blur(); }
    lastQuery = '';
    drawnQuery = '';
    await navigate(async () => {
      try {
        if (row.type === 'client' && window.ClientsUI) await window.ClientsUI.openClient(row.id);
        else if (row.type === 'job' && window.showJobViewById) await window.showJobViewById(row.id);
        else if (row.type === 'invoice' && window.InvoiceUI) {
          if (window.InvoiceUI.openById) await window.InvoiceUI.openById(row.id);
          else if (row.jobId) await window.InvoiceUI.open(row.jobId);
        }
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'search: opening a result');
      }
    }, true);
  }

  const GROUPS = [['client', 'Clients'], ['job', 'Jobs'], ['invoice', 'Invoices']];
  function draw(found, q) {
    results.textContent = '';
    options = [];
    active = -1;
    if (!found.total) {
      const none = document.createElement('p');
      none.className = 'desk-results-empty';
      none.textContent = `Nothing found for “${q}”`;
      results.appendChild(none);
    }
    for (const [type, title] of GROUPS) {
      const rows = found[type];
      if (!rows || !rows.length) continue;
      const group = document.createElement('div');
      group.className = 'desk-results-group';
      group.setAttribute('role', 'group');
      const head = document.createElement('h3');
      head.className = 'desk-results-head';
      head.textContent = title;
      group.setAttribute('aria-label', title);
      group.appendChild(head);
      for (const row of rows) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'desk-result';
        b.id = `desk-result-${options.length}`;
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', 'false');
        b.tabIndex = -1;
        b.dataset.type = row.type;
        b.dataset.id = row.id;
        const name = document.createElement('span');
        name.className = 'desk-result-name';
        name.textContent = row.name;
        b.appendChild(name);
        let meta = row.meta || '';
        // v210 review: the service too, so a search for "flea" shows why each
        // job matched.
        if (row.type === 'job' && window.Today && window.Today.dateLine) {
          const service = window.Services && window.Services.labelFor ? window.Services.labelFor(row.job) : '';
          meta = [service, row.job.address, window.Today.dateLine(row.job)].filter(Boolean).join(' · ');
        }
        if (row.type === 'invoice') {
          try { meta = [window.Common.money(window.Invoicing.computeTotals(row.invoice).totalCents), row.meta].join(' · '); } catch (e) { /* the state alone */ }
        }
        if (meta) {
          const m = document.createElement('span');
          m.className = 'desk-result-meta';
          m.textContent = meta;
          b.appendChild(m);
        }
        // Keeps the box focused, so the list does not close under the pointer.
        b.addEventListener('mousedown', (e) => e.preventDefault());
        b.addEventListener('click', () => openRow(row));
        group.appendChild(b);
        options.push({ el: b, row });
      }
      results.appendChild(group);
    }
    results.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
    drawnQuery = q;
    if (options.length) highlight(0);
  }

  async function runSearch() {
    if (!input) return null;
    const q = input.value.trim();
    lastQuery = q;
    if (q.length < 2) { closeResults(); return null; }
    await ensureIndex();
    if (input.value.trim() !== q) return null; // typed on while the list was built
    const found = window.Home.search(index, q, 8);
    draw(found, q);
    return found;
  }

  function wireSearch() {
    // Ready before the first key: read only if something was written since.
    input.addEventListener('focus', () => { ensureIndex().catch(() => {}); });
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { runSearch().catch((e) => { if (window.ErrorLog) window.ErrorLog.note(e, 'search'); }); }, DEBOUNCE_MS);
    });
    // Tab (or a click) away from the box puts the list away (code review,
    // v208). A press on the list itself keeps the box focused.
    const box = $('desk-search');
    if (box) {
      box.addEventListener('focusout', (e) => {
        const to = e.relatedTarget;
        if (!to || !box.contains(to)) closeResults();
      });
    }
    results.addEventListener('mousedown', (e) => e.preventDefault());
    input.addEventListener('keydown', (e) => {
      const open = !results.classList.contains('hidden');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (open) highlight(active + 1); else runSearch();
      } else if (e.key === 'ArrowUp') {
        if (open) { e.preventDefault(); highlight(active - 1); }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        // A result list still to come (typed and pressed Enter at once), or
        // one drawn for words since changed: search now, and open from it
        // only if the box still says what it was drawn for.
        if (!open || input.value.trim() !== drawnQuery) {
          clearTimeout(timer);
          runSearch().then((found) => {
            if (found && options.length && input.value.trim() === drawnQuery) openRow(options[Math.max(0, active)].row);
          }).catch(() => {});
          return;
        }
        if (options[active]) openRow(options[active].row);
      } else if (e.key === 'Escape' || e.key === 'Esc') {
        // Handled here, so nav-history.js does not also close a panel.
        e.preventDefault();
        e.stopPropagation();
        if (open) closeResults();
        else if (input.value) input.value = '';
        else input.blur();
      }
    });
    // A click anywhere else puts the list away.
    document.addEventListener('pointerdown', (e) => {
      const box = $('desk-search');
      if (box && !box.contains(e.target)) closeResults();
    });
    // What the business uses (parts) may change what there is to find.
    document.addEventListener('scope-org', markStale);
  }

  // ---------- Back on a PC ----------
  // On a phone the job list is the hub every screen goes back to. On a PC Home
  // is, so a Back that lands on the job list lands on Home instead when Home
  // is where you last were (the last of the two hubs you stood on). Back from
  // the job list itself goes Home too (nav-history.js).
  //
  // A client, an enquiry or an invoice opened from Home (a tile, a line, a
  // search) comes back to Home too (usability review, v208). Their own Back
  // goes to the Clients list, the Enquiries board or the invoice's job, which
  // is right when you came from there; from Home, the place it lands is
  // swapped for Home, the same way as for the job list.
  const RECORD_PARENT = { 'view-client': 'view-clients', 'view-lead': 'view-leads', 'view-invoice': 'view-job' };
  let lastHub = '';
  let backAt = 0;
  let prevView = '';
  let homeRecord = '';
  document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest ? e.target.closest('button[id$="back-btn"]') : null;
    if (b && on) backAt = Date.now();
  }, true);

  function onScreenChange() {
    if (!on) return;
    const v = currentView();
    // Between one screen hiding and the next showing there may be none.
    if (!v) { update(); return; }
    const from = prevView;
    prevView = v;
    const backed = !!backAt && Date.now() - backAt < 4000;
    if (backed && homeRecord && from === homeRecord && v === RECORD_PARENT[homeRecord] && window.HomeUI) {
      backAt = 0;
      homeRecord = '';
      window.HomeUI.open();
      return;
    }
    if (v === 'view-joblist' && backed && lastHub === 'view-home' && window.HomeUI) {
      backAt = 0;
      window.HomeUI.open();
      return;
    }
    backAt = 0;
    if (v !== from) {
      if (from === 'view-home' && RECORD_PARENT[v]) homeRecord = v;
      else if (TOP_VIEWS.has(v)) homeRecord = '';
    }
    if (v === 'view-home' || v === 'view-joblist') lastHub = v;
    update();
  }

  // Class changes on the screens (and panels coming and going on the body)
  // are how every route in this app shows itself.
  let observer = null;
  const watched = new WeakSet();
  function watchViews() {
    if (!observer) {
      let queued = false;
      observer = new MutationObserver((records) => {
        if (records.some((r) => r.type === 'childList')) attach();
        if (queued) return;
        queued = true;
        Promise.resolve().then(() => { queued = false; try { onScreenChange(); } catch (e) { /* never break the page */ } });
      });
      observer.observe(document.body, { childList: true });
    }
    attach();
  }
  function attach() {
    const sheet = $('more-sheet');
    const list = Array.from(document.querySelectorAll('body > section.view'));
    if (sheet) list.push(sheet);
    list.forEach((v) => {
      if (watched.has(v)) return;
      watched.add(v);
      observer.observe(v, { attributes: true, attributeFilter: ['class'] });
    });
  }

  // ---------- On and off ----------
  function apply() {
    if (!document.body) return on;
    const next = wide() && allowed();
    const was = on;
    on = next;
    document.body.classList.toggle('desk', on);
    if (on) {
      build();
      placeBar();
      watchViews();
      lastHub = lastHub || currentView();
      prevView = currentView();
      update();
    } else {
      closeResults();
      putSheetBack();
      // Narrowed to a phone's width while on Home: phones start on the job list.
      if (currentView() === 'view-home' && window.showJobListView) window.showJobListView();
    }
    if (was !== on) document.dispatchEvent(new Event('scope-desk'));
    return on;
  }

  if (mq) {
    if (mq.addEventListener) mq.addEventListener('change', apply);
    else if (mq.addListener) mq.addListener(apply);
  }
  if (mqTight) {
    const hint = () => { if (on) update(); };
    if (mqTight.addEventListener) mqTight.addEventListener('change', hint);
    else if (mqTight.addListener) mqTight.addListener(hint);
  }
  document.addEventListener('scope-org', () => { if (on) update(); });
  document.addEventListener('scope-hometab', () => { if (on) update(); });
  if (window.Sync && typeof window.Sync.onAuthChange === 'function') {
    window.Sync.onAuthChange(() => {
      markStale();
      if (window.HomeUI && window.HomeUI.forget) window.HomeUI.forget();
      if (on) update();
    });
  }

  window.Desk = { isOn, apply, who, update, currentItem, press, newJob, navigate, leaveScreen, ITEMS, TOP_VIEWS, ensureIndex, runSearch, closeResults, markStale };
  // Now, not on DOMContentLoaded: app.js picks the start screen as it loads.
  apply();
})();
