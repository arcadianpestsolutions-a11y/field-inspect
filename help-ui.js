// Help, and a first-run welcome (v205, usability audit 1 Dec 2026).
//
// WHY THIS EXISTS. The audit found no help anywhere: no welcome for a new
// business, no help on any screen, nothing to turn to. A new business opened
// an empty app and had to find Settings, Team and its logo on its own, and
// "how do I…" had no answer inside Scope at all. Tal: "make the changes".
//
// TWO THINGS, ONE FILE.
//   Help (More > Help): short plain answers, one topic per main screen. It
//   opens at the topic for the screen you were on, with the rest a tap away.
//   Welcome: a card on the home screen for the business's owner listing the
//   five things that make Scope theirs (details, logo, team mobiles, a first
//   job, a look at a sample report). Each ticks itself off when done, and
//   "Hide this" puts it away for good on this phone.
//
// EXPOSES   window.HelpUI = { open, topicFor, TOPICS, welcomeSteps,
//           renderWelcome, _reset }
// DEPENDS   Common (toast), Org (business details), Sync (signed in, admin),
//           DB (jobs), TeamUI (Team). Works with any of them missing.
(() => {
  'use strict';

  if (window.HelpUI) return;

  // ---------- Help ----------
  // Each answer says what to tap, in the app's own words. Kept short on
  // purpose: a help page that needs scrolling is not read on a job.
  const TOPICS = [
    // Only on a PC, where Scope opens on Home (desk.js, v208).
    { id: 'home', title: 'Home', deskOnly: true, points: [
      'Home shows what needs doing, today\'s jobs and what happened this week. Click any line to open it.',
      'The bar across the top goes to every part of Scope, and is there on every screen.',
      'The search box finds a client, job or invoice by name, address, phone or invoice number.',
      '+ New job is at the top right. Back (or the ← arrow) brings you back to Home.',
    ] },
    { id: 'jobs', title: 'Jobs and Today', points: [
      'Tap New Job. Only the client\'s name is needed; choose the kind of job and add the address if you have it.',
      'Today lists today\'s booked jobs in time order, with Call and Directions on each.',
      'Jobs lists every job; the coloured badge shows where each one is up to.',
      'Tap a job to open it. Start on a termite inspection in Today starts it straight away.',
    ] },
    { id: 'job', title: 'A job', points: [
      'Start inspection opens the walk-through. If the client has not signed the agreement yet, it opens first, with the inspection type picked from the booking.',
      'The 👤 name at the top assigns the job to someone on your team; they get a text or an email.',
      'Booking, the repeat plan and messages to the client are folded into one line on the job screen: tap it to open them.',
      // v219 (Tal: a technician deletes a photo until the report is signed).
      'A wrong photo? Tap it, then 🗑 to delete it. Once the report is signed, only the office can delete it.',
    ] },
    { id: 'walk', title: 'The walk-through', points: [
      'It starts with a photo of the front of the property: that becomes the report cover.',
      // v229 (Option A): the house details on the photo's screen.
      'Under the front photo, the house details are chips, already chosen from last visit or the photo where Scope knows them. Change anything that is different, then tap Looks right.',
      'Each area is one screen. Tap Issue where something is wrong and the camera opens for the photo, then tap Rest are OK: it ticks the rest and moves on to the next area.',
      'Rows under "Only if here" need no tap: leave them blank when the house has none.',
      'Found something first? Take the photo, then tap what it shows.',
      'Leave for now keeps every photo and answer; Start inspection carries on from where you stopped.',
    ] },
    { id: 'report', title: 'Finishing and sending the report', points: [
      // v229 (Option A): one page at the end of a termite inspection.
      'At the end of a termite inspection, Check and sign is one page: what the walk filled in (tap a line to change it), your answers as chips, and Sign. Anything still needed is in red.',
      '"None found" is one tap for live termites, a nest, termite damage, borers and decay. Tap it only when none was found anywhere.',
      'On other reports, Finish and open report lists what is still unanswered. "Answer them one at a time" asks each question on its own screen.',
      'Skip anything you cannot answer yet. Sign and finish appears once the rest are done.',
      'Tick "Keep my signature on this phone" once, and next time signing is one tap.',
      'Once signed, "Send the report to the client" is at the top of the report.',
    ] },
    { id: 'diary', title: 'The diary', points: [
      'The month is at the top and the chosen day below it.',
      'Tap a free half hour to book a job into it.',
      'Block out time marks when someone cannot work. Booking into it asks first.',
      'The Assistant can find free times and suggest bookings, which you confirm.',
    ] },
    { id: 'enquiries', title: 'Enquiries', points: [
      'New enquiries from calls, the web form and texts land here.',
      '"Won — book it as a job" turns an enquiry into a job, with its details filled in.',
    ] },
    { id: 'invoice', title: 'Invoices', points: [
      'Lines come from your price list; you can change any of them.',
      'If a number has to be changed (below zero, or over the limit), the app says why.',
      'Mark as paid asks how it was paid. If Xero is connected, the invoice goes there too.',
    ] },
    { id: 'team', title: 'Team, settings and offline', points: [
      'More > Team: each person\'s name, mobile and licence number. The mobile is where job texts go.',
      'More > Settings: business details, logo and colour, and What you use to hide parts you do not need.',
      'Scope works without signal after the first visit: everything saves on the phone and sends when the signal returns.',
    ] },
  ];

  const VIEW_TOPIC = {
    'view-joblist': 'jobs', 'view-job': 'job', 'view-report': 'report', 'view-report-section': 'report', 'view-check-sign': 'report',
    'view-scheduler': 'diary', 'view-leads': 'enquiries', 'view-invoice': 'invoice', 'view-home': 'home',
  };
  // On a PC there is a mouse, not a finger: "Click", not "Tap" (usability
  // review, v208).
  const onDesk = () => !!(document.body && document.body.classList.contains('desk'));
  const forScreen = (text) => (onDesk() ? text.replace(/\bTap\b/g, 'Click').replace(/\btap\b/g, 'click') : text);
  function topicFor() {
    const modal = document.getElementById('inspection-modal');
    if (modal && !modal.classList.contains('hidden')) return 'walk';
    const open = Array.from(document.querySelectorAll('section.view')).filter((v) => !v.classList.contains('hidden'));
    const id = open.length ? open[open.length - 1].id : '';
    return VIEW_TOPIC[id] || 'jobs';
  }

  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    });
    (children || []).forEach((c) => { if (c) node.appendChild(c); });
    return node;
  }

  function open(topicId) {
    const want = topicId || topicFor();
    const old = document.getElementById('help-panel');
    if (old) old.remove();
    const list = el('div', { class: 'help-list' });
    // The screen's own topic first and open; the rest folded beneath it.
    const ordered = TOPICS.filter((t) => !t.deskOnly || onDesk()).sort((a, b) => (b.id === want) - (a.id === want));
    for (const t of ordered) {
      const d = el('details', { class: 'help-topic', 'data-topic': t.id });
      if (t.id === want) d.open = true;
      d.appendChild(el('summary', { text: t.title }));
      d.appendChild(el('ul', {}, t.points.map((p) => el('li', { text: forScreen(p) }))));
      list.appendChild(d);
    }
    const close = el('button', { type: 'button', class: 'btn btn-secondary full', id: 'help-close', text: 'Close' });
    const card = el('div', { class: 'business-card help-card' }, [
      el('h2', { text: 'Help' }),
      el('p', { class: 'business-hint', text: 'Short answers for the screen you were on, and the rest below.' }),
      list,
      close,
    ]);
    const panel = el('section', { id: 'help-panel', class: 'modal' }, [card]);
    document.body.appendChild(panel);
    close.addEventListener('click', () => panel.remove());
    return panel;
  }

  // ---------- Welcome ----------
  const HIDE_KEY = 'scope-welcome-hidden';
  const DONE_KEY = 'scope-welcome-done'; // steps with nothing to check: team, sample
  const read = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private window: shown again next time */ } };
  const doneMarks = () => { try { return JSON.parse(read(DONE_KEY) || '{}') || {}; } catch (e) { return {}; } };
  const mark = (id) => { const m = doneMarks(); m[id] = true; write(DONE_KEY, JSON.stringify(m)); };

  function eligible() {
    if (window.IS_DEMO) return false;
    if (window.IS_TEST && !window.WELCOME_IN_TEST) return false;
    if (read(HIDE_KEY) === '1') return false;
    if (window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub()) return false;
    if (window.IS_TEST) return true;
    const user = window.Sync && window.Sync.currentUser ? window.Sync.currentUser() : null;
    return !!user && !!(window.Sync.isAdmin && window.Sync.isAdmin());
  }

  async function welcomeSteps() {
    const org = (window.Org && window.Org.get) ? window.Org.get() : {};
    const m = doneMarks();
    let jobs = 0;
    try { jobs = window.DB ? (await window.DB.getJobs()).length : 0; } catch (e) { jobs = 0; }
    const details = !!(org.name && org.abn && org.licenceNumber && org.phone && org.email);
    let mobiles = false;
    try { mobiles = !!(window.TeamUI && window.TeamUI.mobilesDone && await window.TeamUI.mobilesDone()); } catch (e) { mobiles = false; }
    return [
      { id: 'details', label: 'Add your business details (name, ABN, licence, phone, email)', done: details, go: () => clickId('open-settings-btn') },
      { id: 'brand', label: 'Add your logo and colour, so reports and emails look like yours', done: !!(org.logoDataUrl || org.brandColour), go: () => clickId('open-settings-btn') },
      // v218 (30-user test, B31): ticked only when every technician has a
      // mobile (team-ui.js mobilesDone), never just for opening Team. An
      // older page's "opened Team" mark is no longer read.
      { id: 'team', label: 'Add your team\'s mobiles, so job alerts reach them', done: mobiles, go: () => { if (window.TeamUI) window.TeamUI.open(); } },
      { id: 'job', label: 'Book your first job', done: jobs > 0, go: () => clickId('new-job-btn') },
      { id: 'sample', label: 'See a sample report in the demo', done: !!m.sample, go: () => { mark('sample'); window.open('./?demo=1', '_blank'); } },
    ];
  }
  function clickId(id) { const b = document.getElementById(id); if (b) b.click(); }

  let rendering = false;
  async function renderWelcome() {
    if (rendering) return;
    rendering = true;
    try {
      const old = document.getElementById('welcome-card');
      if (!eligible()) { if (old) old.remove(); return; }
      const steps = await welcomeSteps();
      const left = steps.filter((s) => !s.done).length;
      if (!left) { if (old) old.remove(); return; }
      const host = document.querySelector('#view-joblist main.content');
      if (!host) return;
      const card = el('div', { id: 'welcome-card', class: 'card welcome-card' });
      card.appendChild(el('h2', { class: 'welcome-title', text: 'Make Scope yours' }));
      card.appendChild(el('p', { class: 'welcome-hint', text: `${steps.length - left} of ${steps.length} done. Each ticks itself off.` }));
      const list = el('ol', { class: 'welcome-steps' });
      for (const s of steps) {
        const li = el('li', { class: s.done ? 'welcome-done' : '' });
        if (s.done) li.appendChild(el('span', { text: `✓ ${s.label}` }));
        else {
          const b = el('button', { type: 'button', class: 'link-btn welcome-go', 'data-step': s.id, text: s.label });
          b.addEventListener('click', () => { s.go(); setTimeout(renderWelcome, 300); });
          li.appendChild(b);
        }
        list.appendChild(li);
      }
      card.appendChild(list);
      const hide = el('button', { type: 'button', class: 'link-btn welcome-hide', id: 'welcome-hide', text: 'Hide this' });
      hide.addEventListener('click', () => { write(HIDE_KEY, '1'); card.remove(); });
      card.appendChild(hide);
      if (old) old.replaceWith(card); else host.insertBefore(card, host.firstChild);
    } finally {
      rendering = false;
    }
  }

  function wire() {
    const btn = document.getElementById('open-help-btn');
    if (btn) {
      btn.addEventListener('click', () => {
        const sheet = document.getElementById('more-sheet');
        if (sheet) sheet.classList.add('hidden');
        open();
      });
    }
    document.addEventListener('scope-org', () => { renderWelcome(); });
    // v218 (B31): a mobile saved on Team ticks its step off (or not).
    document.addEventListener('scope-team-changed', () => { renderWelcome(); });
    setTimeout(renderWelcome, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();

  window.HelpUI = {
    open, topicFor, TOPICS, welcomeSteps, renderWelcome,
    _reset: () => { try { localStorage.removeItem(HIDE_KEY); localStorage.removeItem(DONE_KEY); } catch (e) { /* ignore */ } },
  };
})();
