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
//   v246 (audit PROD-7, PROD-2): two more for a new business. Which parts of
//   Scope are on (a new business starts with Invoices, Enquiries and
//   Follow-ups) and where to switch on the others; and GST and how clients
//   pay. Each opens Settings at its part. A business that has already chosen
//   its parts, or set how clients pay, has them ticked off already.
//
//   v246 (audit PROD-5): Help ends with "Report a problem": the person's
//   words and what the app can say about the phone (version, device,
//   signal, what waits, the last sync; never client details) go to Scope
//   support through ErrorLog.support, queued with no signal.
// EXPOSES   window.HelpUI = { open, topicFor, TOPICS, welcomeSteps,
//           renderWelcome, supportDiagnostics, gatherDiagnostics,
//           deviceWords, SUPPORT_WORDS, supportEmail, _setSupportEmail,
//           _reset }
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
      // v247 (audit PROD-3): what inviting and removing do.
      'Owners: Invite someone (on Team) makes a link you send them yourself. It works once, for 7 days.',
      'Remove from team signs the person out on every phone and computer, gives their open jobs to whoever you choose, and deletes the business\'s work from their phone when it next has signal. Their reports stay.',
      'Log out asks whether to keep the business\'s work on this phone or remove it, and says if anything has not uploaded yet.',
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
    // v246 (audit PROD-5): somewhere to say something is wrong. Not for a
    // subcontractor, who has no business of their own to file it under.
    const report = isSub() ? null
      : el('button', { type: 'button', class: 'btn btn-outline full', id: 'help-report', text: 'Report a problem' });
    const card = el('div', { class: 'business-card help-card' }, [
      el('h2', { text: 'Help' }),
      el('p', { class: 'business-hint', text: 'Short answers for the screen you were on, and the rest below.' }),
      list,
      report,
      close,
    ]);
    const panel = el('section', { id: 'help-panel', class: 'modal' }, [card]);
    document.body.appendChild(panel);
    close.addEventListener('click', () => panel.remove());
    if (report) report.addEventListener('click', () => { card.replaceWith(supportCard(panel, want)); });
    return panel;
  }

  // ---------- Report a problem (v246, audit PROD-5) ----------
  // The person's words, with what the app can say about this phone, go to
  // Scope support (client_errors, kind "support", through ErrorLog: queued
  // with no signal). Never client details: the form asks for none, and the
  // words are scrubbed of emails, phone numbers and street addresses.
  // Scope support's email address, shown on the form when it is set.
  const SUPPORT_EMAIL = '';
  let supportEmailForTest = null;
  const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
  const supportEmail = () => {
    const a = String(supportEmailForTest !== null ? supportEmailForTest : SUPPORT_EMAIL).trim();
    return EMAIL_RE.test(a) ? a : '';
  };
  const isSub = () => {
    try { return !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub()); } catch (e) { return false; }
  };
  const SUPPORT_WORDS = {
    title: 'Report a problem',
    hint: 'Say what you were doing and what went wrong. Leave out client names, addresses and phone numbers.',
    label: 'What went wrong?',
    sentWith: 'Sent with it: the app version, the kind of phone or computer, whether it had signal, what is still waiting to send and how the last sync went. No client details.',
    empty: 'Write what went wrong first.',
    demo: 'This is the demo, so nothing was sent.',
    sent: 'Sent to Scope support. Thank you.',
    queued: 'Saved on this phone. It goes to Scope support once this phone has signal and you are signed in.',
    failed: 'Could not save it. Try again.',
  };

  // "Android, Chrome, installed app, screen 412 x 915". Pure.
  function deviceWords(ua, o) {
    const u = String(ua || '');
    const opt = o || {};
    const os = /iPhone/.test(u) ? 'iPhone'
      : (/iPad/.test(u) || (/Macintosh/.test(u) && opt.touch)) ? 'iPad'
        : /Android/.test(u) ? 'Android'
          : /Windows/.test(u) ? 'Windows'
            : /Mac OS X|Macintosh/.test(u) ? 'Mac'
              : /CrOS/.test(u) ? 'Chromebook'
                : /Linux/.test(u) ? 'Linux' : 'unknown system';
    const browser = /Edg(?:e|A|iOS)?\//.test(u) ? 'Edge'
      : /SamsungBrowser/.test(u) ? 'Samsung Internet'
        : /CriOS|Chrome\//.test(u) ? 'Chrome'
          : /FxiOS|Firefox\//.test(u) ? 'Firefox'
            : /Safari\//.test(u) ? 'Safari' : 'unknown browser';
    const size = opt.width && opt.height ? `, screen ${Math.round(opt.width)} x ${Math.round(opt.height)}` : '';
    return `${os}, ${browser}${opt.installed ? ', installed app' : ''}${size}`;
  }

  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;
  // What goes with the words, as lines of text. Pure. Counts and states
  // only: never a client's name, the sync bar's own sentence (it can name a
  // client), or anything typed.
  function supportDiagnostics(s) {
    const i = s || {};
    const rec = i.records || {};
    const status = i.status || {};
    const ago = i.agoLabel || ((t) => new Date(t).toISOString());
    const waiting = [
      plural(Number(i.pending) || 0, 'photo'),
      plural(Number(i.copies) || 0, 'signed copy', 'signed copies'),
      plural(Number(rec.jobs) || 0, 'job'),
      plural(Number(rec.reports) || 0, 'report'),
      plural(Number(rec.invoices) || 0, 'invoice'),
      plural(Number(rec.clients) || 0, 'client'),
    ].join(', ') + (Number(rec.refused) ? ` (${plural(Number(rec.refused), 'refused by the server', 'refused by the server')})` : '');
    const when = status.lastSyncedAt ? ago(status.lastSyncedAt, i.now || Date.now()) : '';
    const STATES = { synced: 'finished', partial: 'finished with a problem shown on the sync bar', syncing: 'running now', error: 'failed', idle: 'not run yet' };
    const state = STATES[status.state] || String(status.state || 'not run yet').replace(/[^a-z -]/gi, '').slice(0, 30);
    return [
      `App version: ${i.version || 'unknown'}`,
      `Device: ${i.device || 'unknown'}`,
      `Signal: ${i.online === false ? 'none (offline)' : 'online'}`,
      `Signed in as: ${i.role || 'unknown'}`,
      `Waiting to send: ${waiting}`,
      `Last sync: ${state}${when ? ` (last finished ${when})` : ''}`,
    ].join('\n');
  }

  // The live values for supportDiagnostics.
  async function gatherDiagnostics() {
    const SS = window.SyncState;
    try { if (SS && typeof SS.refreshPending === 'function') await Promise.race([SS.refreshPending(), new Promise((r) => setTimeout(r, 1500))]); } catch (e) { /* the last counts stand */ }
    let input = {};
    try { input = SS && typeof SS.input === 'function' ? (SS.input() || {}) : {}; } catch (e) { input = {}; }
    const S = window.Sync;
    let role = 'unknown';
    try {
      if (isSub()) role = 'subcontractor';
      else if (window.IS_DEMO) role = 'demo';
      else if (S && typeof S.currentUser === 'function' && !S.currentUser()) role = 'not signed in';
      else if (S && typeof S.isAdmin === 'function') role = S.isAdmin() ? 'owner' : 'staff';
    } catch (e) { role = 'unknown'; }
    let installed = false;
    try { installed = !!((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone); } catch (e) { installed = false; }
    return supportDiagnostics({
      version: window.APP_VERSION || '',
      device: deviceWords(navigator.userAgent, { installed, touch: (navigator.maxTouchPoints || 0) > 1, width: window.innerWidth, height: window.innerHeight }),
      online: navigator.onLine !== false,
      role,
      pending: input.pending,
      copies: input.copies,
      records: input.records,
      status: input.status,
      now: Date.now(),
      agoLabel: SS && SS.agoLabel,
    });
  }

  function supportCard(panel, want) {
    const W = SUPPORT_WORDS;
    const words = el('textarea', { id: 'support-words', class: 'support-words', rows: '5', maxlength: String((window.ErrorLog && window.ErrorLog.MAX_SUPPORT) || 1000) });
    const label = el('label', { class: 'support-label', for: 'support-words', text: W.label });
    const result = el('p', { id: 'support-result', class: 'support-result', role: 'status', 'aria-live': 'polite' });
    const send = el('button', { type: 'button', class: 'btn btn-primary full', id: 'support-send', text: 'Send' });
    const back = el('button', { type: 'button', class: 'btn btn-secondary full', id: 'support-back', text: 'Back to Help' });
    const mail = supportEmail();
    let mailLine = null;
    if (mail) {
      const a = el('a', { id: 'support-email', href: `mailto:${mail}?subject=${encodeURIComponent('Scope: a problem')}`, text: mail });
      mailLine = el('p', { class: 'business-hint support-email-line' }, [document.createTextNode('You can also email Scope support: '), a]);
    }
    const card = el('div', { class: 'business-card help-card support-card', id: 'support-card' }, [
      el('h2', { text: W.title }),
      el('p', { class: 'business-hint', text: W.hint }),
      label,
      words,
      el('p', { class: 'business-hint', id: 'support-sent-with', text: W.sentWith }),
      mailLine,
      result,
      send,
      back,
    ]);
    let busy = false;
    send.addEventListener('click', async () => {
      if (busy) return;
      const text = words.value.trim();
      if (!text) { result.textContent = W.empty; words.focus(); return; }
      busy = true;
      send.disabled = true;
      send.textContent = 'Sending…';
      let r = { ok: false };
      try {
        r = window.ErrorLog && typeof window.ErrorLog.support === 'function'
          ? await window.ErrorLog.support(text, await gatherDiagnostics()) : { ok: false };
      } catch (e) { r = { ok: false }; }
      busy = false;
      send.disabled = false;
      send.textContent = 'Send';
      if (!r.ok) { result.textContent = W.failed; return; }
      result.textContent = r.demo ? W.demo : (r.sent ? W.sent : W.queued);
      if (!r.demo) words.value = '';
    });
    back.addEventListener('click', () => { if (panel.isConnected) { panel.remove(); open(want); } });
    setTimeout(() => { try { words.focus(); } catch (e) { /* not drawn */ } }, 0);
    return card;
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
    // v246 (PROD-7): the parts switched on, by name, while the business still
    // has what a new one starts with. (PROD-2): GST and how clients pay.
    const P = window.Parts;
    const parts = org.partsSupported && P && P.onNames ? {
      id: 'parts',
      label: `Choose the parts of Scope you use. On now: ${listWords(P.onNames())}. Switch others on in Settings > What you use.`,
      done: !!m.parts || !P.isNewBusinessChoice(),
      go: () => { mark('parts'); openSettingsAt('.parts-settings'); },
    } : null;
    const PD = window.PaymentDetails;
    const pay = org.paymentSupported && PD ? {
      id: 'pay',
      label: 'Say whether you are registered for GST, and how clients pay you',
      done: !!m.pay || PD.has(PD.fromOrg(org)) || org.squareOn === true,
      go: () => { mark('pay'); openSettingsAt('#business-payment'); },
    } : null;
    let mobiles = false;
    try { mobiles = !!(window.TeamUI && window.TeamUI.mobilesDone && await window.TeamUI.mobilesDone()); } catch (e) { mobiles = false; }
    return [
      { id: 'details', label: 'Add your business details (name, ABN, licence, phone, email)', done: details, go: () => clickId('open-settings-btn') },
      ...(pay ? [pay] : []),
      ...(parts ? [parts] : []),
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
  // "Invoices and Xero, Enquiries and Follow-ups".
  function listWords(names) {
    const n = (names || []).filter(Boolean);
    if (!n.length) return 'none';
    return n.length === 1 ? n[0] : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
  }
  // v246: Settings, scrolled to one of its parts once it is drawn.
  function openSettingsAt(selector) {
    clickId('open-settings-btn');
    let tries = 0;
    const look = () => {
      const panel = document.getElementById('business-panel');
      const target = panel && panel.querySelector(selector);
      if (target) { target.scrollIntoView({ block: 'start' }); return; }
      if (++tries < 30) setTimeout(look, 100);
    };
    setTimeout(look, 50);
  }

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
    // v246 (audit PROD-5): Report a problem.
    supportDiagnostics, gatherDiagnostics, deviceWords, SUPPORT_WORDS,
    supportEmail, _setSupportEmail: (v) => { supportEmailForTest = v == null ? null : String(v); },
    _reset: () => { try { localStorage.removeItem(HIDE_KEY); localStorage.removeItem(DONE_KEY); } catch (e) { /* ignore */ } },
  };
})();
