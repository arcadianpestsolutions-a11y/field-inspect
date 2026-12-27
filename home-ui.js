// ---------------------------------------------------------------------------
// home-ui.js - the home screen on a PC, laptop or large tablet (v208).
//
// PURPOSE   Tal: "I like the homepage when you log in on the PC, and you select
//           where you want to go." On a wide screen Scope opens here: a
//           greeting, big shortcuts, what needs doing, today's jobs, and what
//           happened this week. Phones never see it; they open on the job list
//           exactly as before.
// EXPOSES   window.HomeUI = { open, refresh, render, build, isStart, pick,
//           records, lastRenderMs, ... }
// DEPENDS   Home (home.js) for every number; Desk (desk.js) for who is signed
//           in and the shared openers; DB; Org (names); Today (time labels);
//           SyncState (the sync line, and the placeholders while the first
//           sync runs). The screens it opens are the existing ones, through
//           their own openers: showJobViewById, ReportUI, InvoiceUI, ClientsUI,
//           LeadsUI, FollowUpsUI, Unavailability, ReminderNudge.
// TOUCHES   Reads jobs, reports, invoices, clients and enquiries, and keeps
//           what it read: a kind of record is read again only when DB says it
//           has been written to (DB.writeCount), so going Home does not read
//           years of reports each time. Writes nothing.
// TESTS     tests/run-tests.js - "PC home (v208)" group.
//
// Built here rather than in index.html, like every late screen, so a stale
// cached page paired with this script cannot leave half a screen. All text
// goes in with textContent.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Plain line icons, drawn for Scope (24 x 24, stroked).
  const ICON = {
    newJob: 'M9 3.5h6v3H9zM8.5 5H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5M12 11v6M9 14h6',
    newClient: 'M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM4 20c0-3.3 2.7-6 6-6 1.5 0 2.8.5 3.8 1.4M18 14v6M15 17h6',
    book: 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM12 12v6M9 15h6',
    invoice: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3',
    enquiry: 'M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4V6a1 1 0 0 1 1-1zM12 8v6M9 11h6',
    blockOut: 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9.5 12.5l5 5M14.5 12.5l-5 5',
    followups: 'M5 4h3l1.5 4-2 1.5a11 11 0 0 0 5 5l1.5-2 4 1.5v3a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z',
  };

  function icon(d, cls) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', cls || 'home-icon');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
    return svg;
  }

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

  const plural = (n, one, many) => (n === 1 ? one : (many || one + 's'));
  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  const desk = () => window.Desk || null;
  const who = () => (desk() ? desk().who() : { sub: false, admin: true, invoicing: true, email: '', parts: { enquiries: true, followups: true, figures: true, stations: true, invoices: true } });
  // Invoices on Home (v209): the owner's, or a technician's own jobs' ones.
  const invoicesOn = (w) => !w.sub && (w.invoicing === undefined ? w.admin : w.invoicing) && w.parts.invoices;
  const squareOn = (w) => !!(w.admin && !w.sub && invoicesOn(w) && window.SquareCopy && window.SquareCopy.on());
  // v216: may this technician invoice jobs nobody is assigned to (permissions.js)?
  const unassignedOn = (w) => !!w.admin || w.unassigned !== false;
  const press = (id) => { const b = document.getElementById(id); if (b) b.click(); return !!b; };
  const timeLabel = (ts) => (window.Today ? window.Today.timeLabel(ts) : new Date(ts).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }));
  const firstSync = () => !!(window.SyncState && typeof window.SyncState.isFirstSync === 'function' && window.SyncState.isFirstSync());

  let view = null;
  let lastModel = null;

  // ---------- v213 (D8): the office's view of a team's day ----------
  // With two or more technicians (team.js), today's jobs list everyone's
  // with their names, and a row of chips narrows it to one person or to the
  // jobs nobody has yet. The choice is kept on this computer, and the count
  // at the top says whose jobs it is counting. With one technician Home is
  // exactly v208's.
  const WHO_KEY = 'scope.home.who.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  const NOBODY = 'none'; // the stored word for "Unassigned"
  function readWho() { try { return localStorage.getItem(WHO_KEY) || 'all'; } catch (e) { return 'all'; } }
  function writeWho(v) { try { localStorage.setItem(WHO_KEY, v); } catch (e) { /* this visit only */ } }
  const lowerEmail = (s) => String(s == null ? '' : s).trim().toLowerCase();
  // { on, pick, people, todayFor }: pick is 'all', an email, or NOBODY.
  function teamDay(data, w, now) {
    const T = window.Team;
    const jobs = (data && Array.isArray(data.jobs)) ? data.jobs : [];
    if (!T || w.sub || !T.isTeamMode(jobs)) return { on: false, pick: 'all', people: [], todayFor: undefined };
    const people = T.technicians(jobs);
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
    const todays = jobs.filter((j) => j && typeof j.scheduledAt === 'number' && j.scheduledAt >= start.getTime() && j.scheduledAt < end);
    // Someone with a job today who is not on the team list (a subcontractor,
    // or someone the team list has not caught up with) still gets a chip.
    for (const j of todays) {
      const p = lowerEmail(j.assignedTo);
      if (p && !people.some((x) => x.email === p)) people.push(T.find(p, jobs));
    }
    // You first, as on New Job; everyone else keeps the team's order.
    const mine = T.me();
    if (mine) people.sort((a, b) => Number(b.email === mine) - Number(a.email === mine));
    const nobody = todays.some((j) => !lowerEmail(j.assignedTo));
    let pick = readWho();
    const valid = pick === 'all' || (pick === NOBODY && nobody) || people.some((p) => p.email === pick);
    if (!valid) pick = 'all';
    const count = (p) => todays.filter((j) => (p === NOBODY ? !lowerEmail(j.assignedTo) : lowerEmail(j.assignedTo) === p)).length;
    return {
      on: true, pick, people, nobody, count, total: todays.length,
      todayFor: pick === 'all' ? undefined : (pick === NOBODY ? '' : pick),
    };
  }
  // "for Alex", "for you", "not assigned yet", "across the team".
  function whoseWords(team) {
    const T = window.Team;
    if (!team || !team.on) return '';
    if (team.pick === 'all') return 'across the team';
    if (team.pick === NOBODY) return 'not assigned yet';
    return team.pick === T.me() ? 'for you' : `for ${T.shortName(team.pick)}`;
  }

  // ---------- The screen, built once ----------
  function build() {
    if (view && view.isConnected) return view;
    view = document.getElementById('view-home');
    if (view) return view;
    if (!document.body) return null;
    view = el('section', { id: 'view-home', class: 'view hidden', 'aria-label': 'Home' }, [
      el('main', { class: 'content home-content', id: 'home-content' }),
    ]);
    document.body.appendChild(view);
    return view;
  }

  // ---------- Opening the existing screens ----------
  async function openRef(ref) {
    if (!ref) return;
    try {
      if (ref.type === 'job') { if (window.showJobViewById) await window.showJobViewById(ref.id); return; }
      if (ref.type === 'report') {
        // The job first, so Back from the report lands on the job, as it does
        // from Today (today-ui.js).
        if (window.showJobViewById) await window.showJobViewById(ref.id);
        if (window.ReportUI && window.ReportUI.openReview) await window.ReportUI.openReview(ref.id);
        return;
      }
      if (ref.type === 'invoice' && window.InvoiceUI) {
        if (window.InvoiceUI.openById) await window.InvoiceUI.openById(ref.id);
        else if (ref.jobId) await window.InvoiceUI.open(ref.jobId);
        return;
      }
      if (ref.type === 'client' && window.ClientsUI) { await window.ClientsUI.openClient(ref.id); return; }
      if (ref.type === 'clients' && window.ClientsUI) { await window.ClientsUI.open(); return; }
      if (ref.type === 'lead' && window.LeadsUI) { await window.LeadsUI.openLead(ref.id); return; }
      if (ref.type === 'leads' && window.LeadsUI) { await window.LeadsUI.open(); return; }
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'home: opening ' + ref.type);
    }
  }

  // A new client or enquiry opens ready to type the name, as + New job does
  // (usability review, v208).
  function focusName(viewId, fieldsId) {
    let tries = 0;
    const look = () => {
      const v = document.getElementById(viewId);
      const box = document.getElementById(fieldsId);
      if (v && !v.classList.contains('hidden') && box) {
        const input = box.querySelector('[data-field-row="name"] input') || box.querySelector('input[type="text"], input:not([type])');
        if (input) { input.focus(); return; }
      }
      if (++tries < 40) setTimeout(look, 50);
    };
    setTimeout(look, 0);
  }

  // ---------- A short list to choose from ----------
  // "Which job?" for Invoice a job, and the lists behind the counts under
  // Needs attention. A panel over Home with its own Close, so Back and Esc
  // put it away (nav-history.js closes any panel by its -close button).
  const PICK_MAX = 50;
  function pick(title, hint, rows) {
    const old = document.getElementById('home-pick-panel');
    if (old) old.remove();
    const list = el('ul', { class: 'home-pick-list', id: 'home-pick-list' });
    const panel = el('section', { id: 'home-pick-panel', class: 'modal home-pick', role: 'dialog', 'aria-label': title });
    rows.slice(0, PICK_MAX).forEach((r) => {
      const b = el('button', { type: 'button', class: 'home-pick-row' }, [
        el('span', { class: 'home-pick-name', text: r.name }),
        r.meta ? el('span', { class: 'home-pick-meta', text: r.meta }) : null,
      ]);
      b.addEventListener('click', () => { panel.remove(); r.go(); });
      list.appendChild(el('li', {}, [b]));
    });
    const close = el('button', { type: 'button', class: 'btn btn-secondary full', id: 'home-pick-close', text: 'Close' });
    close.addEventListener('click', () => panel.remove());
    const card = el('div', { class: 'business-card home-pick-card' }, [
      el('h2', { text: title }),
      hint ? el('p', { class: 'business-hint', text: hint }) : null,
      list,
      rows.length > PICK_MAX ? el('p', { class: 'business-hint home-pick-more', text: `and ${rows.length - PICK_MAX} more` }) : null,
      close,
    ]);
    panel.appendChild(card);
    panel.addEventListener('click', (e) => { if (e.target === panel) panel.remove(); });
    document.body.appendChild(panel);
    const first = list.querySelector('button');
    if (first) first.focus();
    return panel;
  }

  // v211: the one calendar-day count (Common.daysAgoLabel), shared with
  // Money, so the two screens never disagree about "yesterday".
  const daysAgo = (ts) => {
    const at = lastModel ? lastModel.dayStart : Date.now();
    if (window.Common && window.Common.daysAgoLabel) return window.Common.daysAgoLabel(ts, at);
    const n = Math.max(0, Math.floor((at + 86400000 - ts) / 86400000));
    return n === 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`;
  };
  // v211: "Due 15 Dec" (the year only when it is not this one), as dates
  // read elsewhere on Home, not "Due 15/12/2026".
  const shortDue = (iso) => {
    const d = new Date(`${iso}T00:00:00`);
    if (Number.isNaN(d.getTime())) return iso;
    const sameYear = d.getFullYear() === new Date(lastModel ? lastModel.dayStart : Date.now()).getFullYear();
    return d.toLocaleDateString('en-AU', sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const clickWord = () => (document.body && document.body.classList.contains('desk') ? 'click' : 'tap');
  const money = (inv) => {
    try { return window.Common.money(window.Invoicing.computeTotals(inv).totalCents); } catch (e) { return ''; }
  };
  const openInvoice = (inv) => openRef({ type: 'invoice', id: inv.id, jobId: inv.jobId });

  function pickNotInvoiced() {
    const list = lastModel ? lastModel.lists.notInvoiced : [];
    if (!list.length) { toast('Every finished job has an invoice.'); return; }
    pick('Invoice a finished job', 'Finished jobs with no invoice yet, newest first. Pick one to start its invoice.',
      list.map(({ job, doneAt }) => ({
        name: job.name || job.address || 'Unnamed job',
        meta: [job.address, `finished ${daysAgo(doneAt)}`].filter(Boolean).join(' · '),
        go: () => { if (window.InvoiceUI) window.InvoiceUI.open(job.id); },
      })));
  }
  function pickDrafts() {
    const list = lastModel ? lastModel.lists.drafts : [];
    pick('Invoices not sent yet', 'Started and not sent to the client, newest first.',
      list.map((inv) => ({
        name: `${inv.number || 'Invoice'} · ${inv.clientName || inv.propertyAddress || 'no name'}`,
        meta: [money(inv), inv.createdAt ? `started ${daysAgo(inv.createdAt)}` : ''].filter(Boolean).join(' · '),
        go: () => openInvoice(inv),
      })));
  }
  // "In Square" or "Not in Square" beside an owed invoice, for the owner
  // while Square is on (v209 review).
  const squareMeta = (inv) => {
    if (!squareOn(who())) return '';
    return window.SquareCopy.live(inv) ? 'In Square' : 'Not in Square';
  };
  function pickUnpaid() {
    const list = lastModel ? lastModel.lists.unpaid : [];
    pick('Invoices not paid', 'Sent and not paid yet, overdue first.',
      list.map(({ invoice, overdue }) => ({
        name: `${invoice.number || 'Invoice'} · ${invoice.clientName || invoice.propertyAddress || 'no name'}`,
        meta: [money(invoice), overdue ? 'Overdue' : (invoice.dueDate ? 'Due ' + shortDue(invoice.dueDate) : ''), squareMeta(invoice)].filter(Boolean).join(' · '),
        go: () => openInvoice(invoice),
      })));
  }
  function pickNotInSquare() {
    const list = lastModel ? lastModel.lists.notInSquare || [] : [];
    pick('Invoices not in Square', `Sent and owed, but the client cannot pay them through Square yet. Open one to see why, or ${clickWord()} "Add to Square".`,
      list.map((inv) => ({
        name: `${inv.number || 'Invoice'} · ${inv.clientName || inv.propertyAddress || 'no name'}`,
        meta: [money(inv), inv.squareError ? String(inv.squareError) : ''].filter(Boolean).join(' · '),
        go: () => openInvoice(inv),
      })));
  }
  function pickSquareWarnings() {
    const list = lastModel ? lastModel.lists.squareWarnings || [] : [];
    pick('Square payments to check', 'Square took money for these, but something does not match. Open one to see what.',
      list.map((inv) => ({
        name: `${inv.number || 'Invoice'} · ${inv.clientName || inv.propertyAddress || 'no name'}`,
        meta: String(inv.squareError || ''),
        go: () => openInvoice(inv),
      })));
  }
  function pickUnsent() {
    const list = lastModel ? lastModel.lists.unsentReports : [];
    pick('Signed reports not sent', 'Signed in the last 30 days and not emailed to the client yet.',
      list.map((r) => {
        const job = lastModel.jobsById.get(r.jobId) || {};
        return {
          name: job.name || job.address || 'Report',
          meta: [job.address, `signed ${daysAgo(r.finalizedAt)}`].filter(Boolean).join(' · '),
          go: () => openRef({ type: 'report', id: r.jobId }),
        };
      }));
  }
  // v231: signed with Standard items missing, last 30 days (standard-check.js).
  function standardGaps() {
    const data = lastArgs ? lastArgs[0] : null;
    if (!window.StandardCheck || !data) return [];
    return window.StandardCheck.signedWithGaps(data.reports || [], typeof lastArgs[1] === 'number' ? lastArgs[1] : Date.now());
  }
  function pickStandardGaps() {
    const list = standardGaps();
    pick('Signed with Standard items missing', `Signed in the last ${window.StandardCheck.WINDOW_DAYS} days with items the Standard asks for not recorded. Open one to see which.`,
      list.map((r) => {
        const job = (lastModel && lastModel.jobsById.get(r.jobId)) || {};
        const n = r.sections.standardCheck.missing.length;
        return {
          name: job.name || job.address || 'Report',
          meta: [`${n} item${n === 1 ? '' : 's'} missing`, `signed ${daysAgo(r.finalizedAt)}`].join(' · '),
          go: () => openRef({ type: 'report', id: r.jobId }),
        };
      }));
  }
  function openReminders() {
    if (window.ReminderNudge && window.ReminderNudge.openReminders) window.ReminderNudge.openReminders();
    else press('open-scheduler-btn');
  }

  function blockOut() {
    if (window.Unavailability && window.Unavailability.open) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      window.Unavailability.open({ date: d.getTime(), onDone: () => refresh() });
    } else {
      press('open-scheduler-btn');
    }
  }

  // Each opens the screen or flow that already does the job.
  const TILES = [
    { id: 'new-job', label: 'New job', icon: ICON.newJob, show: () => true, go: () => (desk() ? desk().newJob() : press('new-job-btn')) },
    { id: 'new-client', label: 'New client', icon: ICON.newClient, show: (w) => !w.sub, go: () => { if (press('client-new-btn')) focusName('view-client', 'client-fields'); } },
    { id: 'book', label: 'Book in the diary', icon: ICON.book, show: (w) => !w.sub, go: () => press('open-scheduler-btn') },
    { id: 'invoice', label: 'Invoice a job', icon: ICON.invoice, show: (w) => invoicesOn(w), go: pickNotInvoiced },
    { id: 'new-enquiry', label: 'New enquiry', icon: ICON.enquiry, show: (w) => !w.sub && w.parts.enquiries, go: () => { if (press('lead-new-btn')) focusName('view-lead', 'lead-fields'); } },
    { id: 'block-out', label: 'Block out time', icon: ICON.blockOut, show: (w) => !w.sub, go: blockOut },
    { id: 'followups', label: 'Follow-ups', icon: ICON.followups, show: (w) => !w.sub && w.parts.followups, go: () => { if (window.FollowUpsUI) window.FollowUpsUI.open('overdue'); else press('open-followups-btn'); } },
  ];

  // ---------- Drawing ----------
  function firstName() {
    let name = '';
    try { name = (window.Org && window.Org.me && window.Org.me().displayName) || ''; } catch (e) { name = ''; }
    if (!name && window.Sync && typeof window.Sync.currentUser === 'function' && window.Org && window.Org.nameFor) {
      const u = window.Sync.currentUser();
      const n = u && u.email ? window.Org.nameFor(u.email) : '';
      if (n && !n.includes('@')) name = n;
    }
    return String(name).trim().split(/\s+/)[0] || '';
  }

  function greeting(now) {
    const h = new Date(now).getHours();
    const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    const name = firstName();
    return name ? `${part}, ${name}` : part;
  }

  function summary(model, w, loading, team) {
    if (loading) return 'Getting your jobs. The first time on a computer takes a moment.';
    const c = model.counts;
    const parts = [];
    // v213: with a team, whose jobs these are.
    const whose = whoseWords(team);
    if (c.jobsToday) parts.push(`${c.jobsToday} ${plural(c.jobsToday, 'job')} today${whose ? ` ${whose}` : ''}${c.doneToday ? ` (${c.doneToday} done)` : ''}`);
    else if (team && team.on && team.pick === NOBODY) parts.push('Every job today has someone on it');
    else parts.push(`No jobs booked today${whose && team.pick !== 'all' ? ` ${whose}` : ''}`);
    if (!w.sub && w.parts.followups && c.followupsDue) parts.push(`${c.followupsDue} ${plural(c.followupsDue, 'follow-up')} due`);
    if (!w.sub && w.parts.enquiries && c.leadsToChase) parts.push(`${c.leadsToChase} ${plural(c.leadsToChase, 'enquiry', 'enquiries')} to chase`);
    return parts.join(', ');
  }

  // The job list's sync line, here too (code review, v208): on a PC Home is
  // the first screen, and "Some items not backed up" belongs on it. Only when
  // signed in, as on the job list.
  function syncBlock() {
    const bar = document.getElementById('sync-bar');
    const S = window.SyncState;
    if (!bar || bar.classList.contains('hidden') || !S || typeof S.describe !== 'function' || typeof S.input !== 'function') return null;
    const v = S.describe(S.input());
    const line = el('p', { class: `home-sync home-sync-${v.level}`, id: 'home-sync', role: 'status' }, [
      el('span', { class: `sync-dot sync-dot-${v.level}`, 'aria-hidden': 'true' }),
      el('span', { class: 'home-sync-text', id: 'home-sync-text', text: v.text }),
    ]);
    const now = document.getElementById('sync-now-btn');
    if (now && v.level !== 'working') {
      const b = el('button', { type: 'button', class: 'link-btn home-sync-now', id: 'home-sync-now', text: 'Sync now' });
      b.addEventListener('click', () => { const n = document.getElementById('sync-now-btn'); if (n && !n.disabled) n.click(); });
      line.appendChild(b);
    }
    return el('div', { class: 'home-sync-wrap' }, [
      line,
      v.detail ? el('p', { class: 'home-sync-detail', id: 'home-sync-detail', text: v.detail }) : null,
    ]);
  }

  // A subcontractor's licence or insurance running out (subcontractor.js):
  // said on the job list, and so on Home too.
  function subNotice() {
    const src = document.getElementById('sub-banner');
    if (!src) return null;
    const text = src.querySelector('.sub-banner-text');
    const b = el('button', { type: 'button', class: 'link-btn', id: 'home-sub-notice-btn', text: 'Update my details' });
    b.addEventListener('click', () => press('sub-banner-btn'));
    return el('div', { class: `${src.className} home-notice`, id: 'home-sub-notice', role: 'status' }, [
      el('span', { class: 'sub-banner-text', text: text ? text.textContent : src.textContent }),
      b,
    ]);
  }

  function section(id, title, body, extra) {
    const head = el('div', { class: 'home-section-head' }, [el('h2', { class: 'home-section-title', id: `${id}-title`, text: title }), extra || null]);
    return el('section', { class: 'home-section', id, 'aria-labelledby': `${id}-title` }, [head, body]);
  }

  const placeholders = (n) => {
    const box = el('div', { class: 'home-loading', 'aria-hidden': 'true' });
    if (window.SyncState && window.SyncState.skeletonCards) box.appendChild(window.SyncState.skeletonCards(n));
    return box;
  };

  // Always a full grid (usability review, v208): as many columns as fill
  // two rows evenly, and New job, the one used most, takes the spare slot.
  function tilesBlock(w) {
    const shown = TILES.filter((t) => t.show(w));
    const n = shown.length;
    const cols = n <= 4 ? Math.max(1, n) : Math.ceil(n / 2);
    const spare = cols * Math.ceil(n / cols) - n;
    const grid = el('div', { class: `home-tiles home-tiles-c${cols}`, id: 'home-tiles' });
    shown.forEach((t, i) => {
      const b = el('button', { type: 'button', class: `home-tile${i === 0 && spare ? ` home-tile-span${spare + 1}` : ''}`, id: `home-tile-${t.id}` }, [
        icon(t.icon, 'home-tile-icon'),
        el('span', { class: 'home-tile-label', text: t.label }),
      ]);
      b.addEventListener('click', () => t.go());
      grid.appendChild(b);
    });
    return section('home-shortcuts', 'Shortcuts', grid);
  }

  const TODAY_SHOWN = 6;
  // The same words the Today screen uses for a job that has been started.
  const STATUS_FLAG = { in_progress: 'In progress', review: 'Report to finish', completed: 'Done' };
  // v213: a person's initials on their colour, beside their name.
  function personDot(person) {
    const T = window.Team;
    const dot = el('span', { class: `team-dot team-dot-small${person ? '' : ' team-dot-none'}`, 'aria-hidden': 'true', text: person && T ? T.initialsFor(person) : '' });
    if (person && T) dot.style.setProperty('--person', T.colourFor(person));
    return dot;
  }
  // v213: Everyone, each person, Unassigned (when a job today has nobody).
  function whoChips(team) {
    const T = window.Team;
    const row = el('div', { class: 'team-chips home-who', id: 'home-today-who', role: 'group', 'aria-label': 'Whose jobs to show' });
    const chips = [{ key: 'all', words: 'Everyone', name: 'Everyone', n: team.total }]
      .concat(team.people.map((p) => ({ key: p.email, words: p.email === T.me() ? 'You' : p.short, name: p.name, n: team.count(p.email), person: p.email })))
      .concat(team.nobody ? [{ key: NOBODY, words: 'Unassigned', name: 'Unassigned', n: team.count(NOBODY), person: '' }] : []);
    for (const c of chips) {
      const on = c.key === team.pick;
      const b = el('button', { type: 'button', class: `team-chip${on ? ' active' : ''}`, 'data-person': c.key, 'data-key': `who:${c.key}`, 'aria-pressed': String(on), 'aria-label': `${c.name}, ${c.n} ${plural(c.n, 'job')} today` }, [
        c.key === 'all' ? null : personDot(c.person),
        el('span', { class: 'team-chip-name', text: c.words }),
        c.n ? el('span', { class: 'team-chip-count', text: String(c.n) }) : null,
      ]);
      b.addEventListener('click', () => {
        // v213 review (M5): the list keeps its height while chips are
        // flipped, so what is below it does not jump up under the finger,
        // and the second tap of a double tap is dropped (dialog.js).
        const was = document.getElementById('home-today');
        const h = was ? Math.round(was.getBoundingClientRect().height) : 0;
        if (h > holdTodayHeight) holdTodayHeight = h;
        writeWho(c.key);
        redraw();
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
      });
      row.appendChild(b);
    }
    return row;
  }
  // The height the list is held at while chips are flipped (M5); let go
  // when Home is drawn from new data.
  let holdTodayHeight = 0;

  function todayBlock(model, w, loading, team) {
    const box = el('div', { class: 'card home-list', id: 'home-today' });
    if (holdTodayHeight && team && team.on) box.style.minHeight = `${holdTodayHeight}px`;
    // v213: with a team everyone's names show (the office view), whoever
    // is looking; with one technician, as v208.
    const teamOn = !!(team && team.on);
    const showWho = teamOn || (w.admin && !w.sub);
    const rows = model.today.slice(0, TODAY_SHOWN);
    // With a status label on any row, every row keeps a place for one, so the
    // job type and who is doing it line up down the list.
    const anyFlag = rows.some((j) => STATUS_FLAG[j.status]);
    if (anyFlag) box.classList.add('home-list-flags');
    rows.forEach((job) => {
      const done = job.status === 'completed';
      const flag = STATUS_FLAG[job.status] || '';
      const side = el('span', { class: 'home-job-side' }, [
        el('span', { class: 'home-job-type', text: window.Home.jobTypeLabel(job) }),
        showWho && !teamOn ? el('span', { class: 'home-job-who', text: job.assignedTo ? (window.Org ? window.Org.nameFor(job.assignedTo) : job.assignedTo) : 'Unassigned' }) : null,
        teamOn ? el('span', { class: 'home-job-who home-job-who-team', 'data-person': lowerEmail(job.assignedTo) }, [
          personDot(lowerEmail(job.assignedTo)),
          el('span', { class: 'home-job-who-name', text: job.assignedTo ? window.Team.label(job.assignedTo) : 'Unassigned' }),
        ]) : null,
      ]);
      const b = el('button', { type: 'button', class: `home-job${done ? ' home-job-done' : ''}`, 'data-job': job.id, 'data-key': `job:${job.id}` }, [
        el('span', { class: 'home-job-time', text: timeLabel(job.scheduledAt) }),
        el('span', { class: 'home-job-main' }, [
          el('span', { class: 'home-job-name', text: job.name || job.address || 'Unnamed job' }),
          job.address && job.name ? el('span', { class: 'home-job-addr', text: job.address }) : null,
        ]),
        side,
        anyFlag ? el('span', { class: 'home-job-flag-cell' }, [
          flag ? el('span', { class: `home-job-flag${done ? '' : ' home-job-flag-open'}`, text: flag }) : null,
        ]) : null,
      ]);
      b.addEventListener('click', () => openRef({ type: 'job', id: job.id }));
      box.appendChild(b);
    });
    if (!model.today.length) {
      if (loading) box.appendChild(placeholders(2));
      else {
        const filtered = teamOn && team.pick !== 'all';
        const words = !filtered ? 'Nothing booked today.'
          : (team.pick === NOBODY ? 'Every job today has someone on it.' : `Nothing booked today ${whoseWords(team)}.`);
        const p = el('div', { class: 'home-empty' }, [el('span', { text: words })]);
        if (!w.sub) {
          const diary = el('button', { type: 'button', class: 'link-btn home-empty-link', id: 'home-today-diary', text: 'Open the diary' });
          diary.addEventListener('click', () => press('open-scheduler-btn'));
          p.appendChild(diary);
        }
        box.appendChild(p);
      }
    } else if (model.today.length > TODAY_SHOWN) {
      const more = el('button', { type: 'button', class: 'link-btn home-more-link', id: 'home-today-more', text: `${model.today.length - TODAY_SHOWN} more today. Open Today` });
      more.addEventListener('click', () => goToday());
      box.appendChild(more);
    }
    const all = el('button', { type: 'button', class: 'link-btn home-head-link', id: 'home-open-today', text: 'Open Today' });
    all.addEventListener('click', () => goToday());
    const body = teamOn ? el('div', { class: 'home-today-team' }, [whoChips(team), box]) : box;
    return section('home-today-section', "Today's jobs", body, model.today.length ? all : null);
  }

  function goToday() {
    if (window.TabBar && window.TabBar.go) window.TabBar.go('today');
    else { if (window.TodayUI) window.TodayUI.setTab('today'); if (window.showJobListView) window.showJobListView(); }
  }

  // v217: the owner's open requests to move a job (job-requests.js), at the
  // top: a technician is waiting on the answer. Nothing when there are none.
  function requestsBlock(data, w) {
    const R = window.JobRequests;
    if (!R || !R.card || w.sub || !w.admin) return null;
    const jobs = new Map(((data && data.jobs) || []).map((j) => [j.id, j]));
    const body = R.card(jobs, { id: 'home-requests', noHeading: true });
    if (!body) return null;
    const n = body.querySelectorAll('.requests-item').length;
    return section('home-requests-section', n === 1 ? 'Requests' : `Requests (${n})`, body);
  }

  // v240: inspections agents ordered from their client page
  // (client-orders.js), for the owner to book or decline. Nothing when none
  // are waiting.
  function ordersBlock(w) {
    const O = window.ClientOrders;
    if (!O || !O.card || w.sub || !w.admin) return null;
    const body = O.card({ id: 'home-orders', noHeading: true });
    if (!body) return null;
    const n = O.waiting().length;
    return section('home-orders-section', n === 1 ? 'Order from a client' : (n ? `Orders from clients (${n})` : 'Orders from clients'), body);
  }

  // The rows under Needs attention, in the order they are shown.
  function attentionRows(model, w) {
    const c = model.counts;
    const rows = [];
    if (!w.sub && w.parts.followups) {
      rows.push({ id: 'followups', count: c.followupsDue, text: `${plural(c.followupsDue, 'follow-up')} due`, go: () => { if (window.FollowUpsUI) window.FollowUpsUI.open('overdue'); } });
    }
    if (!w.sub) {
      rows.push({ id: 'reminders', count: c.reminders || 0, text: c.reminders === 1 ? 'client booked tomorrow has not had a reminder' : 'clients booked tomorrow have not had a reminder', go: openReminders });
    }
    // A technician's are counted from their own jobs only (render: mine).
    if (invoicesOn(w)) {
      rows.push({ id: 'not-invoiced', count: c.notInvoiced, text: `finished ${plural(c.notInvoiced, 'job')} not invoiced`, go: pickNotInvoiced });
      rows.push({ id: 'drafts', count: c.drafts || 0, text: `${plural(c.drafts, 'invoice')} not sent yet`, go: pickDrafts });
      rows.push({
        id: 'unpaid', count: c.unpaid, bad: c.overdue > 0,
        text: `${plural(c.unpaid, 'invoice')} not paid${c.overdue ? `, ${c.overdue} overdue` : ''}`,
        go: pickUnpaid,
      });
    }
    if (squareOn(w)) {
      rows.push({ id: 'square-warn', count: c.squareWarnings || 0, bad: true, text: `Square ${plural(c.squareWarnings || 0, 'payment')} to check`, go: pickSquareWarnings });
      rows.push({ id: 'not-in-square', count: c.notInSquare || 0, text: `${plural(c.notInSquare || 0, 'invoice')} not in Square`, go: pickNotInSquare });
    }
    if (!w.sub) {
      rows.push({ id: 'unsent', count: c.unsentReports, text: `signed ${plural(c.unsentReports, 'report')} not sent to the client`, go: pickUnsent });
    }
    // v231: reports signed in the last 30 days with items the Standard asks
    // for not recorded (standard-check.js), for the owner to follow up.
    if (!w.sub && w.admin && window.StandardCheck) {
      const n = standardGaps().length;
      rows.push({ id: 'standard-gaps', count: n, text: `signed ${plural(n, 'report')} with Standard items missing`, go: pickStandardGaps });
    }
    // v230: tracked chemicals at or below their low-stock level (stock.js),
    // for the office. Worked out apart from Home's own counts.
    if (!w.sub && w.admin && window.Stock && window.Stock.lowCount) {
      const n = window.Stock.lowCount();
      rows.push({ id: 'low-stock', count: n, text: `${plural(n, 'chemical')} running low`, go: () => { if (window.StockUI) window.StockUI.open('low'); } });
    }
    // v230: quotes the client accepted, waiting to be booked, and quotes
    // with no answer (quotes-ui.js keeps the counts).
    if (!w.sub && window.QuotesUI && window.QuotesUI.counts) {
      const qc = window.QuotesUI.counts();
      rows.push({ id: 'quotes-accepted', count: qc.accepted, text: `${plural(qc.accepted, 'quote')} accepted - book ${qc.accepted === 1 ? 'it' : 'them'}`, go: () => { if (window.FollowUpsUI) window.FollowUpsUI.open('quotes'); } });
      rows.push({ id: 'quotes-quiet', count: qc.quiet, text: `${plural(qc.quiet, 'quote')} with no answer yet`, go: () => { if (window.FollowUpsUI) window.FollowUpsUI.open('quotes'); } });
    }
    if (!w.sub && w.parts.enquiries) {
      rows.push({ id: 'leads', count: c.leadsToChase, text: `${plural(c.leadsToChase, 'enquiry', 'enquiries')} to chase`, go: () => { if (window.LeadsUI) window.LeadsUI.open(); } });
    }
    return rows;
  }

  function attentionBlock(model, w, loading) {
    const box = el('div', { class: 'card home-list', id: 'home-attention' });
    const rows = attentionRows(model, w).filter((r) => r.count > 0);
    for (const r of rows) {
      const b = el('button', { type: 'button', class: `home-attn${r.bad ? ' home-attn-bad' : ''}`, 'data-attn': r.id, 'data-key': `attn:${r.id}` }, [
        el('span', { class: 'home-attn-count', text: String(r.count) }),
        el('span', { class: 'home-attn-text', text: r.text }),
        el('span', { class: 'home-chevron', 'aria-hidden': 'true', text: '›' }),
      ]);
      b.addEventListener('click', () => r.go());
      box.appendChild(b);
    }
    if (!rows.length) {
      // "Nothing waiting" while the first sync is still bringing the work in
      // would be a promise nobody can keep (code review, v208).
      if (loading) box.appendChild(placeholders(1));
      else box.appendChild(el('p', { class: 'home-empty home-all-clear', id: 'home-nothing-waiting', text: 'Nothing waiting' }));
    }
    return section('home-attention-section', 'Needs attention', box);
  }

  // A week can hold forty lines, twice the height of the other column, so
  // the first ten show and the rest wait behind "Show all" (usability review,
  // v208: a long blank space down the left).
  const ACTIVITY_SHOWN = 10;
  let activityAll = false;
  function activityBlock(model, loading) {
    const box = el('div', { class: 'card home-list home-activity', id: 'home-activity' });
    const total = model.activity.reduce((n, d) => n + d.items.length, 0);
    let left = activityAll ? Infinity : ACTIVITY_SHOWN;
    for (const day of model.activity) {
      if (left <= 0) break;
      const group = el('div', { class: 'home-day', 'data-day': String(day.day) }, [el('h3', { class: 'home-day-label', text: day.label })]);
      for (const line of day.items) {
        if (left-- <= 0) break;
        const key = `act:${line.kind}:${line.ref ? `${line.ref.type}:${line.ref.id || ''}` : ''}:${line.at}`;
        const b = el('button', { type: 'button', class: `home-act home-act-${line.kind}`, 'data-kind': line.kind, 'data-at': String(line.at), 'data-key': key }, [
          el('span', { class: 'home-act-time', text: timeLabel(line.at) }),
          el('span', { class: 'home-act-dot', 'aria-hidden': 'true' }),
          el('span', { class: 'home-act-text', text: line.text }),
        ]);
        if (line.ref) b.dataset.ref = `${line.ref.type}:${line.ref.id || ''}`;
        b.addEventListener('click', () => openRef(line.ref));
        group.appendChild(b);
      }
      box.appendChild(group);
    }
    if (!model.activity.length) {
      if (loading) box.appendChild(placeholders(3));
      else box.appendChild(el('p', { class: 'home-empty', text: `Nothing in the last ${window.Home.ACTIVITY_DAYS} days yet.` }));
    }
    if (total > ACTIVITY_SHOWN) {
      const t = el('button', { type: 'button', class: 'link-btn home-more-link', id: 'home-activity-toggle', text: activityAll ? 'Show fewer' : `Show all ${total}` });
      t.addEventListener('click', () => { activityAll = !activityAll; redraw(); });
      box.appendChild(t);
    }
    if (activityAll && model.activityMore) box.appendChild(el('p', { class: 'home-more', text: `and ${model.activityMore} older this week` }));
    return section('home-activity-section', 'Recent activity', box);
  }

  // Which control had the keyboard, so a redraw can hand it back (code
  // review, v208: the minute redraw dropped focus to the page).
  function focusKey(host) {
    const a = document.activeElement;
    if (!a || a === host || !host.contains(a)) return '';
    if (a.id) return `#${CSS.escape(a.id)}`;
    if (a.dataset && a.dataset.key) return `[data-key="${CSS.escape(a.dataset.key)}"]`;
    return '';
  }

  // Draws the screen from records already loaded. Synchronous, so the suite
  // can time it, and so a redraw never shows half a screen.
  let lastArgs = null;
  function render(data, now) {
    const started = (window.performance && performance.now) ? performance.now() : Date.now();
    build();
    const host = document.getElementById('home-content');
    if (!host || !window.Home) return 0;
    if (!lastArgs || lastArgs[0] !== data) holdTodayHeight = 0;
    lastArgs = [data, now];
    const t = typeof now === 'number' ? now : Date.now();
    const w = who();
    const team = teamDay(data, w, t);
    let remindersOn = !w.sub;
    try { if (remindersOn && window.ReminderNudge && window.ReminderNudge.dismissedFor && window.ReminderNudge.dismissedFor(new Date(t))) remindersOn = false; } catch (e) { /* shown */ }
    const model = window.Home.build(data, t, {
      followups: !w.sub && w.parts.followups,
      invoices: invoicesOn(w),
      // A technician's invoice counts are their own jobs' (v209).
      mine: w.admin ? '' : (w.email || '\u0000'),
      // v216: and not the jobs nobody is assigned to, if the owner said so.
      mineUnassigned: unassignedOn(w),
      enquiries: !w.sub && w.parts.enquiries,
      clients: !w.sub,
      reminders: remindersOn,
      // Square (v209 review): the owner only, and only while it is on.
      square: squareOn(w),
      // v213: whose jobs today lists and counts, with a team.
      todayFor: team.todayFor,
    });
    lastModel = model;
    const loading = firstSync() && !(data && data.jobs && data.jobs.length);

    const biz = window.Org && window.Org.businessName ? window.Org.businessName() : '';
    const head = el('header', { class: 'home-head' }, [
      el('div', { class: 'home-head-main' }, [
        biz ? el('p', { class: 'home-biz', text: biz }) : null,
        el('h1', { class: 'home-greeting', id: 'home-greeting', text: greeting(t) }),
        el('p', { class: 'home-date' }, [
          el('span', { id: 'home-date', text: new Date(t).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) }),
          el('span', { class: 'home-dot', 'aria-hidden': 'true', text: ' · ' }),
          el('span', { id: 'home-summary', class: 'home-summary', text: summary(model, w, loading, team) }),
        ]),
      ]),
      syncBlock(),
    ]);
    const cols = el('div', { class: 'home-cols' }, [
      el('div', { class: 'home-main' }, [requestsBlock(data, w), ordersBlock(w), tilesBlock(w), attentionBlock(model, w, loading), todayBlock(model, w, loading, team)]),
      el('div', { class: 'home-side' }, [activityBlock(model, loading)]),
    ]);
    const frag = document.createDocumentFragment();
    frag.append(head);
    const notice = subNotice();
    if (notice) frag.append(notice);
    frag.append(cols);
    const keep = focusKey(host);
    const scroll = host.scrollTop;
    host.textContent = '';
    host.appendChild(frag);
    host.scrollTop = scroll;
    if (keep) {
      const back = host.querySelector(keep);
      if (back) { try { back.focus({ preventScroll: true }); } catch (e) { back.focus(); } }
    }
    const ms = ((window.performance && performance.now) ? performance.now() : Date.now()) - started;
    window.HomeUI.lastRenderMs = ms;
    return ms;
  }
  const redraw = () => { if (lastArgs) render(lastArgs[0], lastArgs[1]); };

  // ---------- What was read, kept ----------
  // Each kind of record with the DB write count it was read at. A kind is
  // read again only when its count has moved (code review, v208: every visit
  // to Home read every report again, 160 ms with two thousand of them).
  // Reports are kept as the few fields Home uses, not whole reports.
  const cache = Object.create(null);
  let fullAt = 0;
  const FULL_MS = 15 * 60000; // and all of it now and then: another window may have written
  const countOf = (store) => (window.DB && typeof window.DB.writeCount === 'function' ? window.DB.writeCount(store) : NaN);
  const slimReport = (r) => ({
    jobId: r.jobId, finalizedAt: r.finalizedAt || null, emailedAt: r.emailedAt || null,
    sections: {
      clientDetails: { clientName: (r.sections && r.sections.clientDetails && r.sections.clientDetails.clientName) || '' },
      // v231: what the Standard check found at signing (standard-check.js).
      ...(r.sections && r.sections.standardCheck ? { standardCheck: r.sections.standardCheck } : {}),
    },
  });
  const READERS = {
    jobs: () => window.DB.getJobs(),
    reports: () => window.DB.getAllReports(),
    invoices: () => window.DB.getAllInvoices(),
    clients: () => window.DB.getClients(),
    leads: () => (window.DB.getLeads ? window.DB.getLeads() : []),
  };
  async function readStore(store) {
    const count = countOf(store); // before the read: a write during it moves it on
    const hit = cache[store];
    if (hit && hit.count === count) return hit.rows;
    const rows = await READERS[store]();
    const kept = store === 'reports' ? (rows || []).map(slimReport) : (rows || []);
    cache[store] = { count, rows: kept };
    return kept;
  }
  const isDirty = (store) => !cache[store] || cache[store].count !== countOf(store);
  // The stores asked for, as { jobs: [...], ... }. desk.js builds its search
  // list from the same copies.
  async function records(stores) {
    if (Date.now() - fullAt > FULL_MS) {
      for (const k of Object.keys(cache)) delete cache[k];
      fullAt = Date.now();
    }
    const out = {};
    await Promise.all(stores.map(async (s) => { out[s] = await readStore(s); }));
    return out;
  }
  function forget() { for (const k of Object.keys(cache)) delete cache[k]; }

  async function load() {
    const w = who();
    const want = ['jobs', 'reports'];
    if (invoicesOn(w)) want.push('invoices');
    if (!w.sub) want.push('clients');
    if (!w.sub && w.parts.enquiries && window.DB.getLeads) want.push('leads');
    const got = await records(want);
    return { jobs: got.jobs || [], reports: got.reports || [], invoices: got.invoices || [], clients: got.clients || [], leads: got.leads || [] };
  }

  // A call that arrives mid-draw is not dropped: it runs as soon as this one ends.
  let drawing = false;
  let again = false;
  let lastData = null;
  async function refresh() {
    if (drawing) { again = true; return; }
    drawing = true;
    try {
      lastData = await load();
      render(lastData);
    } catch (err) {
      if (window.ErrorLog) window.ErrorLog.note(err, 'home: render');
      const host = document.getElementById('home-content');
      if (host) {
        host.textContent = '';
        host.appendChild(el('p', { class: 'home-empty card', text: 'Could not draw the home screen. Your work is safe: open Jobs from the bar above.' }));
      }
    } finally {
      drawing = false;
      if (again) { again = false; refresh(); }
    }
  }

  // Home is where Scope starts on a PC, and only on a PC.
  const isStart = () => !!(desk() && desk().isOn());
  const shown = () => !!(view && !view.classList.contains('hidden') && view.isConnected);

  // Shown at once and brought up to date, so going Home never waits on the
  // database: with something changed since the last visit, the last drawing
  // shows first. Only on a PC: a window narrowed to a phone's width (or a
  // tablet turned) while a job opened from Home was up comes back to the
  // job list, where a phone belongs (code review, v208: a bare, unstyled
  // Home with no way out).
  async function open() {
    if (!isStart()) {
      if (window.showJobListView) window.showJobListView();
      return;
    }
    if (!build()) return;
    if (window.hideAllAppViews) window.hideAllAppViews();
    else document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    view.classList.remove('hidden');
    const host = document.getElementById('home-content');
    if (host) host.scrollTop = 0;
    activityAll = false;
    if (lastData && ['jobs', 'reports', 'invoices', 'clients', 'leads'].some(isDirty)) {
      try { render(lastData); } catch (e) { /* refresh below draws it */ }
    }
    await refresh();
  }

  // Keep it current while it is on screen: read again when a sync finishes,
  // the business's settings change, or the window comes back into view.
  // (`paused` is for the suite, which draws Home from records of its own.)
  const live = () => shown() && !window.HomeUI.paused;
  document.addEventListener('scope-sync-state', () => { if (live()) refresh(); });
  // v245 (review R2-1): the sync line's words changed at the same level (a
  // second record waiting, or a different one): only that line is drawn
  // again, from what the job list's bar says now.
  document.addEventListener('scope-sync-line', () => { if (shown()) redrawSyncLine(); });
  function redrawSyncLine() {
    const head = document.querySelector('#home-content .home-head');
    if (!head) return;
    const old = head.querySelector('.home-sync-wrap');
    const next = syncBlock();
    if (!next) { if (old) old.remove(); return; }
    if (old) {
      const same = (sel) => ((old.querySelector(sel) || {}).textContent || '') === ((next.querySelector(sel) || {}).textContent || '');
      const oldLine = old.querySelector('#home-sync');
      const nextLine = next.querySelector('#home-sync');
      if (same('#home-sync-text') && same('#home-sync-detail') && !!old.querySelector('#home-sync-now') === !!next.querySelector('#home-sync-now')
        && oldLine && nextLine && oldLine.className === nextLine.className) return;
      old.replaceWith(next);
    } else {
      head.appendChild(next);
    }
  }
  document.addEventListener('scope-org', () => { if (live()) refresh(); });
  // v230: what is running low was worked out again (stock.js).
  document.addEventListener('scope-stock', () => { if (live()) redraw(); });
  // v230: quotes accepted or gone quiet (quotes-ui.js counts).
  document.addEventListener('scope-quotes-counts', () => { if (live()) redraw(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && live()) refresh(); });
  // v217: a request asked, answered or closed: the Requests card, from what
  // was already read (an approve also saves the job, which refresh reads).
  document.addEventListener('scope-job-requests', () => { if (shown()) { if (live()) refresh(); else redraw(); } });
  // v240: an order read, booked or declined (client-orders.js).
  document.addEventListener('scope-client-orders', () => { if (shown()) redraw(); });
  // Each minute the greeting, "today", the times and the sync line move on.
  // Nothing is read again unless it was written to.
  setInterval(() => {
    if (!live() || document.hidden || drawing) return;
    refresh();
  }, 60000);

  window.HomeUI = {
    open, refresh, render, build, isStart, pick, attentionRows, records, forget,
    lastRenderMs: 0, paused: false, TILES, ACTIVITY_SHOWN, model: () => lastModel,
  };
})();
