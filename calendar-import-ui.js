// Import bookings from a calendar (v242, Tal's list item 1.11). The owner's
// alone: Diary > Calendar, and Clients beside Import contacts.
//
// The steps: choose the calendar file (or, in the demo, a made-up sample),
// see every booking and what would happen to it, decide the ones Scope
// cannot be sure of, bring them in with a progress bar, and undo an import
// later if it went wrong.
//
// NOTHING HERE SENDS ANYTHING. Jobs are saved through DB.saveJobsBatch (and
// new clients, only when ticked, through DB.saveClientsBatch) and sync like
// jobs typed by hand. No booking confirmation is offered or sent, no
// technician is alerted (a job is given to someone in its own record, never
// through Team.assignJob), and no reminder is made. The file is read on the
// device and never uploaded. Rules for reading and matching are in
// calendar-import.js.
//
// EXPOSES: window.CalendarImportUI = { open, canImport, undo, state }
(() => {
  'use strict';

  const CI = window.CalendarImport;
  if (!CI) { console.warn('[calendar-import-ui] calendar-import.js not loaded'); return; }
  const { toast, askConfirm } = window.Common;
  const BATCH = 100;
  const PAGE = 50;
  const MEMORY_KEY = 'scope.calendar-imports.v1';
  const n = (x) => Number(x || 0).toLocaleString('en-AU');
  const plural = (k, one, many) => `${n(k)} ${k === 1 ? one : (many || one + 's')}`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmtWhen = (ts) => new Date(ts).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const fmtTime = (ts) => new Date(ts).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  function fmtLength(mins) {
    if (!mins) return '';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (!h) return `${m} min`;
    if (!m) return h === 1 ? '1 hour' : `${h} hours`;
    return `${h} h ${m} min`;
  }

  // ---------- who ----------
  function canImport() {
    if (window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub()) return false;
    if (window.ClientsUI && typeof window.ClientsUI.isOwner === 'function') return window.ClientsUI.isOwner();
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    return !(S && typeof S.isAdmin === 'function') || !!S.isAdmin();
  }
  function me() {
    if (window.Team && typeof window.Team.me === 'function') return window.Team.me();
    const u = window.Sync && window.Sync.currentUser ? window.Sync.currentUser() : null;
    return u && u.email ? String(u.email).toLowerCase() : '';
  }

  // ---------- what this device remembers ----------
  const readMemory = () => { try { return JSON.parse(localStorage.getItem(MEMORY_KEY) || '{}') || {}; } catch (e) { return {}; } };
  function remember(id, info) {
    try {
      const all = readMemory();
      all[id] = { ...(all[id] || {}), ...info };
      localStorage.setItem(MEMORY_KEY, JSON.stringify(all));
    } catch (e) { /* this visit only */ }
  }

  // ---------- the screen ----------
  let view = null;
  let body = null;
  let subtitle = null;
  const st = {
    step: 'pick', fileName: '', fileKey: '', parsed: null, occ: null, zipNote: '', plan: null, error: '', reading: 0, from: '',
    choices: {}, serviceId: '', assignTo: null, makeClients: false, told: false, cals: [], leaveCals: [], calAssign: {},
    listing: '', listShown: 0, bringShown: 0, running: false, stop: false, result: null,
  };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function button(text, cls, onClick, id) {
    const b = el('button', `btn ${cls || 'btn-secondary'}`, text);
    b.type = 'button';
    if (id) b.id = id;
    b.addEventListener('click', onClick);
    return b;
  }

  function build() {
    if (view) return view;
    view = document.getElementById('view-calendar-import');
    if (!view) {
      view = el('section', 'view hidden');
      view.id = 'view-calendar-import';
      const top = el('header', 'topbar');
      const back = el('button', 'icon-btn', '←');
      back.id = 'calendar-import-back-btn';
      back.type = 'button';
      back.setAttribute('aria-label', 'Back');
      back.addEventListener('click', goBack);
      const title = el('div', 'topbar-title');
      subtitle = el('span', 'subtitle');
      subtitle.id = 'calendar-import-subtitle';
      title.append(el('h1', '', 'Import bookings'), subtitle);
      top.append(back, title);
      body = el('main', 'content contacts-import calendar-import');
      body.id = 'calendar-import-body';
      view.append(top, body);
      document.body.appendChild(view);
    } else {
      body = document.getElementById('calendar-import-body');
      subtitle = document.getElementById('calendar-import-subtitle');
    }
    return view;
  }

  function guard() {
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  }

  // Everything the owner decided on the preview, together (v242 review
  // R3-242-7: Back and a new file never leave half of it behind).
  function resetAnswers() {
    Object.assign(st, { choices: {}, serviceId: '', assignTo: null, makeClients: false, told: false, leaveCals: [], calAssign: {} });
  }
  function reset() {
    Object.assign(st, {
      step: 'pick', fileName: '', fileKey: '', parsed: null, occ: null, zipNote: '', plan: null, error: '', cals: [],
      listing: '', listShown: 0, bringShown: 0, stop: false, result: null,
    });
    resetAnswers();
  }

  // opts.from: where it was opened ('diary', 'clients'), so Back goes there.
  async function open(opts) {
    if (!canImport()) { toast('Only the business owner can import bookings.'); return false; }
    build();
    if (!st.running) reset();
    st.from = (opts && opts.from) || st.from || '';
    await draw();
    if (window.hideAllAppViews) window.hideAllAppViews();
    view.classList.remove('hidden');
    window.scrollTo(0, 0);
    guard();
    return true;
  }

  async function goTo(step) {
    st.step = step;
    await draw();
    window.scrollTo(0, 0);
    if (body) body.scrollTop = 0;
    guard();
  }

  async function leave() {
    reset();
    if (st.from === 'clients' && window.ClientsUI) { await window.ClientsUI.open(); return; }
    if (st.from === 'diary' && window.Scheduler) { await window.Scheduler.open(); return; }
    if (typeof window.showJobListView === 'function') window.showJobListView();
    else if (window.hideAllAppViews) window.hideAllAppViews();
  }

  let stopAsk = null;
  function closeStopAsk() {
    const o = stopAsk;
    stopAsk = null;
    if (o && o.parentNode && typeof o.__dismiss === 'function') o.__dismiss();
  }
  async function goBack() {
    if (st.running) {
      // v244 fix L13 (mash243 OFF-3): the question is kept by the screen, so
      // an import that finishes while it is open closes it ("Keep going").
      const open = () => document.querySelector('body > .app-dialog');
      const before = open();
      const asking = askConfirm('The bookings saved so far are kept. Choose the same file again later to bring in the rest: nothing is brought in twice.',
        { title: 'Stop bringing them in?', okLabel: 'Stop', cancelLabel: 'Keep going' });
      const shown = open();
      const mine = shown && shown !== before ? shown : null;
      if (mine) stopAsk = mine;
      const ok = await asking;
      if (stopAsk === mine) stopAsk = null;
      if (ok && st.running) st.stop = true;
      else if (ok) toast('It had already finished: nothing was stopped.');
      return;
    }
    // v242 review (R3-242-7): the answers are kept with the file they were
    // given for; choosing that file again finds them as they were, and any
    // other file starts afresh.
    if (st.step === 'preview') { st.parsed = null; st.occ = null; st.plan = null; return goTo('pick'); }
    await leave();
  }

  async function draw() {
    body.textContent = '';
    const steps = { pick: drawPick, preview: drawPreview, progress: drawProgress, done: drawDone };
    subtitle.textContent = {
      pick: 'Step 1 of 2: choose the file', preview: 'Step 2 of 2: check, then bring them in', progress: 'Saving',
      done: st.result && st.result.stopped ? 'Stopped' : 'Finished',
    }[st.step] || '';
    await (steps[st.step] || drawPick)();
  }

  const safeLine = () => el('p', 'import-safe', 'Bringing bookings in sends nothing to anyone: no booking details, reminders or job alerts. Only the bookings you choose are saved, as jobs.');

  // ---------- step 1: the file ----------
  async function drawPick() {
    body.appendChild(el('p', 'import-lead', 'Bring your bookings across from Google Calendar, Outlook or Apple Calendar. You see every booking before anything is saved.'));
    body.appendChild(safeLine());
    const how = el('ol', 'cal-import-howto');
    how.id = 'calendar-import-howto';
    for (const t of [
      'Google Calendar, on a computer: Settings (the cog), then Import & export, then Export. It saves a .zip with every calendar you own in it; you choose which ones on the next step.',
      'Outlook: File, then Save Calendar (or Export). It saves an .ics file.',
      'Apple Calendar, on a Mac: File, then Export. It saves an .ics file.',
      'Then choose that file here. It is read on this device and not sent anywhere.',
    ]) how.appendChild(el('li', '', t));
    body.appendChild(how);
    const pick = el('label', 'btn btn-primary full import-pick');
    pick.id = 'calendar-import-pick';
    pick.textContent = st.reading ? 'Reading the file…' : 'Choose the calendar file';
    const input = el('input', 'import-file-input');
    input.type = 'file';
    input.id = 'calendar-import-file';
    input.accept = '.ics,.zip,.ical,.ifb,text/calendar,application/zip';
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (file) await readFile(file);
    });
    pick.appendChild(input);
    body.appendChild(pick);
    if (window.IS_DEMO) {
      body.appendChild(button('Try a sample calendar', 'btn-secondary full import-sample', async () => {
        const jobs = await DB.getJobs();
        const booked = jobs.filter((j) => j.scheduledAt && j.scheduledAt > Date.now() + 3600000 && j.address && !j.importBatch)
          .sort((a, b) => a.scheduledAt - b.scheduledAt)[0];
        const file = new File([CI.sampleIcs(Date.now(), { booked })], 'sample-calendar.ics', { type: 'text/calendar' });
        await readFile(file, 'sample');
      }, 'calendar-import-sample'));
      body.appendChild(el('p', 'import-hint', 'The sample is made up: bookings for clients already in the demo (by email, phone and address), a name only, someone new, a monthly booking with one visit taken out and one moved, a day off, a cancelled booking, a rule Scope does not read and one that has already happened.'));
    }
    if (st.error) {
      const err = el('p', 'import-error', st.error);
      err.id = 'calendar-import-error';
      err.setAttribute('role', 'alert');
      body.appendChild(err);
    }
    await drawPast();
  }

  async function drawPast() {
    const list = CI.batches(await DB.getJobs());
    if (!list.length) return;
    const memory = readMemory();
    const box = el('section', 'import-past');
    box.id = 'calendar-import-past';
    box.appendChild(el('h2', 'business-heading', 'Imports done'));
    for (const b of list) {
      const m = memory[b.id] || {};
      const row = el('div', 'import-past-row');
      row.dataset.batch = b.id;
      const words = el('div', 'import-past-words');
      words.appendChild(el('div', 'import-past-title', `${b.at ? fmtWhen(b.at) : 'An import'}${m.fileName ? ` · ${m.fileName}` : ''}`));
      words.appendChild(el('div', 'import-past-sub', `${plural(b.count, 'job')} from this import in Scope`));
      row.appendChild(words);
      row.appendChild(button('Undo this import', 'btn-secondary import-undo-btn', () => undo(b.id), ''));
      box.appendChild(row);
    }
    body.appendChild(box);
  }

  let readSeq = 0;
  async function readFile(file, key) {
    const ticket = ++readSeq;
    st.reading = ticket;
    st.error = '';
    if (st.step === 'pick') await draw();
    const stale = () => ticket !== st.reading;
    try {
      if (file.size > CI.MAX_BYTES) throw new Error('This file is too big for one import (over 15 MB). Export one calendar at a time and import each.');
      const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      const why = CI.notCalendar(file.name, head);
      if (why) throw new Error(why);
      const buf = new Uint8Array(await file.arrayBuffer());
      if (stale()) return;
      let files = [];
      let zipNote = '';
      if (CI.isZip(buf)) {
        const z = await CI.readZip(buf);
        if (stale()) return;
        if (z.problem && !z.files.length) throw new Error(z.problem);
        if (!z.files.length) throw new Error('There is no calendar (.ics) file in this zip. Choose the zip Google Calendar\'s Export gave you, or an .ics file.');
        files = z.files.map((f) => ({ name: f.name, text: CI.decode(f.bytes) }));
        if (z.skipped.length) zipNote += `Not read from the zip: ${z.skipped.map((s) => `${s.name} (${s.why})`).join(', ')}.`;
        if (z.problem) zipNote += ` ${z.problem}`;
      } else {
        files = [{ name: file.name, text: CI.decode(buf) }];
      }
      // Every calendar in the file (or the zip) as one list, each booking
      // knowing its calendar (v242 review R1-8).
      const parsed = CI.combine(files);
      if (!parsed.calendars) throw new Error('This is not a calendar file. Choose the .ics file (or the zip) your calendar exported.');
      if (!parsed.events.length) throw new Error('This calendar has no bookings in it.');
      if (parsed.events.length > CI.MAX_EVENTS || parsed.tooMany) throw new Error(`This calendar has more than ${n(CI.MAX_EVENTS)} bookings. Export a shorter time and import each part.`);
      st.reading = 0;
      // The same file again keeps the answers given for it (v242 review
      // R3-242-7); another file starts afresh, all of them together.
      const fileKey = key || `${file.name}|${file.size}|${file.lastModified || 0}`;
      if (fileKey !== st.fileKey) {
        resetAnswers();
        // v242 review (R1-8, R3-242-1): Google's zip holds every calendar
        // the person owns, their own appointments too. With more than one,
        // none is brought in until the owner ticks the ones with bookings.
        st.leaveCals = parsed.cals.length > 1 ? parsed.cals.map((c) => c.idx) : [];
      }
      Object.assign(st, { fileName: String(file.name || 'calendar.ics').slice(0, 120), fileKey, parsed, occ: null, cals: parsed.cals, zipNote, listing: '', listShown: 0, bringShown: 0 });
      if (!(await replan())) return;
      await goTo('preview');
    } catch (e) {
      if (stale()) return;
      st.reading = 0;
      st.error = (e && e.message) || 'Scope could not read this file.';
      st.step = 'pick';
      await draw();
    }
  }

  // ---------- step 2: the preview ----------
  const services = () => (window.Services && typeof window.Services.list === 'function' ? window.Services.list() : []);
  // The business's own email addresses: never a client's (v242 review
  // R1-3, R3-242-2: a technician invited to a booking is not its client).
  function ownEmails() {
    const out = new Set();
    const add = (e) => { const k = String(e || '').trim().toLowerCase(); if (/@/.test(k)) out.add(k); };
    add(me());
    try { if (window.Org && typeof window.Org.team === 'function') window.Org.team().forEach((t) => add(t && t.email)); } catch (e) { /* no team list */ }
    try { if (window.Org && typeof window.Org.get === 'function') add(window.Org.get().email); } catch (e) { /* no business details */ }
    try { if (window.Team && typeof window.Team.technicians === 'function') window.Team.technicians().forEach((t) => add(t && t.email)); } catch (e) { /* no team */ }
    return Array.from(out);
  }
  // fresh: work the file's visits out again (the import itself does, so
  // nothing that went past while the preview was open comes in). A choice
  // tap only matches again (v242 review R2-242-1).
  async function planNow(fresh) {
    const [jobs, clients] = await Promise.all([DB.getJobs(), DB.getClients()]);
    const own = ownEmails();
    // v260: Back was tapped while the diary was being read, and the file
    // has been put away. There is nothing left to match.
    if (!st.parsed) return null;
    if (fresh || !st.occ) st.occ = CI.occurrences(st.parsed, { now: Date.now(), own });
    return { plan: CI.plan(st.parsed, { jobs, clients, services: services(), choices: st.choices, own, leaveCals: st.leaveCals, occ: st.occ }), jobs };
  }
  async function replan(fresh) {
    const got = await planNow(fresh);
    if (!got) return false;
    const { plan, jobs } = got;
    st.plan = plan;
    st.team = teamChoices(jobs);
    if (st.assignTo === null) st.assignTo = me();
    return true;
  }
  function teamChoices(jobs) {
    const T = window.Team;
    if (!T || typeof T.isTeamMode !== 'function' || !T.isTeamMode(jobs)) return null;
    return T.technicians(jobs, { onTeamOnly: true });
  }
  // Who a booking goes to: its calendar's person when the file holds more
  // than one calendar (v242 review R1-8), else the one chosen for all. With
  // no team, the owner.
  function assigneeFor(item) {
    if (!st.team) return me();
    const c = st.calAssign[item.cal];
    if (st.cals.length > 1 && c !== undefined) return c || '';
    return st.assignTo || '';
  }
  // The person a calendar is plainly for ("Alex's jobs", "alex@..."), else
  // the one chosen for all.
  function guessWho(cal) {
    const name = String(cal.name || '').toLowerCase();
    const t = (st.team || []).find((x) => {
      if (name === x.email || name.includes(x.email)) return true;
      const first = String(x.name || '').includes('@') ? '' : String(x.name || '').split(' ')[0].toLowerCase().replace(/[^a-z]/g, '');
      return first.length >= 2 && new RegExp(`(^|[^a-z])${first}([^a-z]|$)`).test(name);
    });
    return t ? t.email : (st.assignTo || '');
  }

  const LEFT_WORDS = {
    past: 'Already happened', allday: 'All day, no time', cancelled: 'Cancelled', rule: 'Repeats in a way Scope does not read',
    broken: 'Could not be read', zone: 'Time zone not known', long: 'Longer than a day', scope: 'Scope\'s own bookings',
  };
  const LIST_WORDS = {
    bring: 'To bring in', already: 'Brought in before (left as they are)', changed: 'Changed in your calendar since they were brought in',
    booked: 'Already booked in Scope', left: 'Left out', repeat: 'In the file twice',
  };
  const serviceKey = (item) => `service:${item.series}`;
  // v242 review (R1-5): every booking comes in as a service, as New Job
  // books one: the job's report follows from it and is not changed later.
  function serviceFor(item) {
    const S = window.Services;
    const own = st.choices[serviceKey(item)];
    if (own && S) { const s = S.get(own); if (s) return s; }
    if (item.service) return item.service;
    return st.serviceId && S ? S.get(st.serviceId) : null;
  }
  const lengthOf = (item) => (item.lengthGiven ? item.mins : (serviceFor(item) ? (Number(serviceFor(item).lengthMins) || 60) : 60));
  function whenLine(item) {
    const len = item.lengthGiven ? fmtLength(item.mins) : `${fmtLength(lengthOf(item))} (no length in the calendar)`;
    return `${fmtDay(item.start)}, ${fmtTime(item.start)} · ${len}`;
  }
  const whoIs = (c) => (window.Clients && c && c.id ? window.Clients.labelFor(c) : (c && c.name) || 'them');
  function clientLine(item) {
    if (item.client) {
      const back = item.client.archivedAt ? '. They were a past client and come back on your books' : '';
      return `Client: ${whoIs(item.client)} (${CI.MATCH_WORDS[item.match.how] || 'matched'})${back}`;
    }
    if (item.person) {
      const p = st.plan.people.get(item.person);
      return st.makeClients ? `New client: ${p.name}` : 'No client in Scope (tick "Add new clients" below to add one)';
    }
    return 'No client in Scope';
  }
  const visitsOf = (key) => (st.plan ? st.plan.items.filter((i) => i.bookedKey === key).length : 0);
  function serviceSelect(item, idx) {
    const lab = el('label', 'business-field cal-import-svc');
    const id = `calendar-import-svc-${idx}`;
    lab.htmlFor = id;
    lab.appendChild(el('span', 'business-label', item.repeating ? 'Service (every visit)' : 'Service'));
    const sel = el('select', 'import-due-select');
    sel.id = id;
    const first = el('option', '', item.service ? `${item.service.name} (from the title)` : (st.serviceId ? 'As chosen above' : 'Choose a service'));
    first.value = '';
    sel.appendChild(first);
    for (const s of services()) {
      const o = el('option', '', s.name);
      o.value = s.id;
      if (s.id === st.choices[serviceKey(item)]) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', async () => {
      if (sel.value) st.choices[serviceKey(item)] = sel.value; else delete st.choices[serviceKey(item)];
      await redrawKeep(id);
    });
    lab.appendChild(sel);
    return lab;
  }
  function itemCard(item, idx) {
    const card = el('div', `import-row cal-import-row cal-import-${item.state}`);
    const head = el('div', 'import-row-head');
    head.appendChild(el('span', 'import-row-name', item.title || '(no title)'));
    card.appendChild(head);
    if (item.start && item.state !== 'changed') card.appendChild(el('div', 'import-row-line cal-import-when', whenLine(item)));
    if (item.location) card.appendChild(el('div', 'import-row-line', item.location));
    if (item.state === 'bring') {
      card.appendChild(el('div', 'import-row-line', clientLine(item)));
      if (item.guests && item.guests.length) card.appendChild(el('div', 'import-row-line', `Guest, not taken as the client (on other bookings too): ${item.guests.map((g) => g.email).join(', ')}`));
      if (item.repeating) card.appendChild(el('div', 'import-row-line', 'One visit of a repeating booking'));
      if (idx != null && services().length) card.appendChild(serviceSelect(item, idx));
      else {
        const svc = serviceFor(item);
        card.appendChild(el('div', 'import-row-line', svc ? `Service: ${svc.name}` : 'Service: not chosen yet'));
      }
    } else if (item.state === 'already') {
      card.appendChild(el('div', 'import-row-match', 'Brought in before, at this time. The job in Scope is left as it is.'));
    } else if (item.state === 'changed') {
      const jobs = item.changed.jobs || [];
      const j = jobs[0];
      const scopeAt = j ? `${fmtDay(j.scheduledAt)}, ${fmtTime(j.scheduledAt)}` : '';
      const more = jobs.length > 1 ? ` (and ${plural(jobs.length - 1, 'more visit')})` : '';
      const calAt = item.start ? `${fmtDay(item.start)}, ${fmtTime(item.start)}` : '';
      // v244 fix L11 (mash243 OFF-4): never "changed in your calendar" for
      // a job the office moved in Scope on purpose.
      const by = item.changed.kind === 'time' ? item.changed.by : 'calendar';
      const words = {
        time: by === 'calendar' ? `Your calendar now: ${calAt}. Scope still has it at ${scopeAt}.`
          : by === 'scope' ? `Moved in Scope since it was brought in: ${scopeAt}. Your calendar has it at ${calAt}.`
            : `Your calendar: ${calAt}. Scope: ${scopeAt}.`,
        cancelled: `Cancelled in your calendar. Scope still has it booked for ${scopeAt}${more}.`,
        gone: `No longer in your calendar. Scope still has it booked for ${scopeAt}.`,
      }[item.changed.kind] || '';
      card.appendChild(el('div', 'import-row-line cal-import-when', words));
      card.appendChild(el('div', 'import-row-match', by === 'scope' ? 'The job in Scope is left as it is.'
        : 'The job in Scope is left as it is. Move or cancel it in the Diary if your calendar is right.'));
    } else if (item.state === 'repeat') {
      card.appendChild(el('div', 'import-row-match', 'In the file twice: only the first is used.'));
    } else if (item.state === 'left') {
      card.appendChild(el('div', 'import-row-match', item.why));
    } else if (item.state === 'asked-skip') {
      card.appendChild(el('div', 'import-row-match', item.leftByYou ? 'You left this booking out.' : 'You chose to skip this booking.'));
      if (item.leftByYou && idx != null) {
        card.appendChild(button(item.repeating ? 'Bring it back in (every visit)' : 'Bring it back in', 'btn-secondary full cal-import-leave',
          () => choose(`leave:${item.series}`, '', ''), `calendar-import-back-in-${idx}`));
      }
    }
    if (item.description && item.state === 'bring') {
      const d = item.description.trim();
      if (d) card.appendChild(el('div', 'import-row-notes', d.length > 140 ? `${d.slice(0, 140)}...` : d));
    }
    // v242 review (R1-8): a booking that is not work (a dentist, golf) is
    // left out by itself, every visit of it.
    if (item.state === 'bring' && idx != null) {
      card.appendChild(button(item.repeating ? 'Leave this booking out (every visit)' : 'Leave this booking out', 'btn-secondary full cal-import-leave',
        () => choose(`leave:${item.series}`, 'leave', ''), `calendar-import-leave-${idx}`));
    }
    return card;
  }
  // v244 fix L11 (mash243 OFF-4): "changed in your calendar" only when
  // every one of them did; a job moved in Scope is said to be.
  function changedWords() {
    const k = (st.plan && st.plan.counts) || {};
    const total = k.changed || 0;
    const notCal = k.changedNotCalendar || 0;
    const inScope = k.changedInScope || 0;
    if (!notCal) {
      return {
        tile: 'changed in your calendar since (Scope left as it is)',
        list: LIST_WORDS.changed,
        warn: `${plural(total, 'booking')} brought in before ${total === 1 ? 'is' : 'are'} not the same in your calendar now (another time, cancelled or gone). Scope's jobs are left as they are: tap the count to see them.`,
      };
    }
    if (inScope === total) {
      return {
        tile: 'moved in Scope since (left as it is)',
        list: 'Moved in Scope since they were brought in',
        warn: `${plural(total, 'booking')} brought in before ${total === 1 ? 'was' : 'were'} moved in Scope since, so ${total === 1 ? 'it is' : 'they are'} not at the time in your calendar. Scope's jobs are left as they are: tap the count to see them.`,
      };
    }
    return {
      tile: 'not the same in your calendar and Scope (Scope left as it is)',
      list: 'Not the same in your calendar and Scope',
      warn: `${plural(total, 'booking')} brought in before ${total === 1 ? 'is' : 'are'} not the same in your calendar and Scope now (moved in one of them, cancelled or gone). Scope's jobs are left as they are: tap the count to see them.`,
    };
  }
  function itemsFor(key) {
    const items = st.plan ? st.plan.items : [];
    if (key === 'left') return items.filter((i) => i.state === 'left' || i.state === 'repeat' || i.state === 'asked-skip');
    if (key === 'booked') return items.filter((i) => i.state === 'booked' || i.state === 'moved');
    return items.filter((i) => i.state === key);
  }
  function drawListing(box) {
    box.textContent = '';
    const key = st.listing;
    if (!key) return;
    const all = itemsFor(key);
    box.appendChild(el('h2', 'business-heading', `${key === 'changed' ? changedWords().list : LIST_WORDS[key]} (${n(all.length)})`));
    if (!all.length) { box.appendChild(el('p', 'import-hint', 'None.')); return; }
    const shown = Math.max(PAGE, st.listShown || 0);
    all.slice(0, shown).forEach((item, i) => box.appendChild(itemCard(item, key === 'left' ? `l${i}` : null)));
    if (all.length > shown) {
      box.appendChild(button(`Show ${n(Math.min(PAGE, all.length - shown))} more (${n(all.length - shown)} left)`, 'btn-secondary full', () => {
        st.listShown = shown + PAGE;
        drawListing(box);
      }, 'calendar-import-list-more'));
    }
  }

  // A question with its answers as big radio rows (contacts-import-ui v227).
  function choiceGroup(idx, kind, item, options, current) {
    const group = el('div', 'import-possible-choices');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', `What to do with ${item.title || 'this booking'}`);
    for (const [key, words] of options) {
      const id = `calendar-import-${kind}-${idx}-${key}`;
      const lab = el('label', `import-possible-choice${current === key ? ' active' : ''}`);
      lab.htmlFor = id;
      const radio = el('input');
      radio.type = 'radio';
      radio.id = id;
      radio.name = `calendar-import-${kind}-${idx}`;
      radio.value = key;
      radio.checked = current === key;
      radio.dataset.choice = key;
      radio.addEventListener('change', () => { if (radio.checked) choose(kind === 'client' ? item.clientKey : item.bookedKey, key, id); });
      lab.append(radio, el('span', '', words));
      group.appendChild(lab);
    }
    return group;
  }
  function sideOf(title, lines) {
    const side = el('div', 'import-possible-side');
    side.appendChild(el('div', 'import-possible-side-title', title));
    lines.forEach(([cls, text], i) => side.appendChild(el('div', i === 0 ? 'import-possible-name' : 'import-row-line', text)));
    return side;
  }
  // One card for a booking, however many visits it has (v242 review R3-242-3).
  function possibleCard(item, idx) {
    const c = item.match.client;
    const card = el('div', 'import-row import-row-possible import-possible');
    card.dataset.key = item.clientKey;
    const sides = el('div', 'import-possible-sides');
    const visits = item.askedVisits || 1;
    sides.appendChild(sideOf('In the calendar', [
      ['', item.title || '(no title)'], ['', visits > 1 ? `${whenLine(item)}, and ${plural(visits - 1, 'more visit')}` : whenLine(item)], ['', `Place: ${item.location || '(none)'}`],
      ['', `Phone: ${item.phones.join(', ') || '(none)'}`], ['', `Email: ${item.emails.join(', ') || '(none)'}`],
    ]));
    sides.appendChild(sideOf('Already in Scope', [
      ['', c.name || '(no name)'], ['', `Phone: ${c.phone || '(none)'}`], ['', `Email: ${c.email || '(none)'}`],
      // v244 fix M5 (mash243 OFF-1): most clients have their address only on their jobs.
      ['', `Address: ${(item.match.near && item.match.place) || c.address || item.match.place || '(none)'}`],
    ]));
    card.appendChild(sides);
    const what = item.match.how === 'place' ? 'address' : item.match.how;
    const why = item.match.how === 'name' ? (item.match.near ? 'Their name is in the booking, and its address is like one of theirs.' : 'Their name is in the booking, but nothing else is the same.')
      : item.match.otherName ? `Same ${what === 'phone' ? 'phone number' : what}, but the booking names ${item.match.otherName}, not ${c.name || 'this client'}.`
      : item.match.differs ? 'Same address, but the booking\'s phone or email is not theirs (a new owner or a tenant?).'
        : `${item.match.others ? `${n(item.match.others)} clients have the ${what}` : `Same ${what}`} in this booking.`;
    card.appendChild(el('div', 'import-row-match', `${why} Scope cannot be sure, so it asks.${visits > 1 ? ` Your answer is for all ${n(visits)} visits.` : ''}`));
    card.appendChild(choiceGroup(idx, 'client', item, [
      ['same', `Same client: ${whoIs(c)}`], ['not', 'Not them'], ['skip', visits > 1 ? 'Skip this booking (every visit)' : 'Skip this booking'],
    ], item.clientChoice));
    return card;
  }
  function bookedCard(item, idx) {
    const j = item.bookedWith;
    const card = el('div', 'import-row import-row-possible import-possible cal-import-booked');
    card.dataset.key = item.bookedKey;
    card.appendChild(el('div', 'import-row-name', item.title || '(no title)'));
    if (/^moved:/.test(item.bookedKey)) {
      // v242 review (R1-2): brought in before; its visits have changed in the calendar since.
      const visits = visitsOf(item.bookedKey);
      card.appendChild(el('div', 'import-row-line', `Your calendar now: ${whenLine(item)}${visits > 1 ? `, and ${plural(visits - 1, 'more visit')}` : ''}`));
      card.appendChild(el('div', 'import-row-match', `Brought in before${j ? `: Scope has a visit ${fmtDay(j.scheduledAt)}, ${fmtTime(j.scheduledAt)}` : ''}. Its times have changed in your calendar since. Scope's jobs are left as they are; move them in the Diary.`));
      card.appendChild(choiceGroup(idx, 'booked', item, [['skip', 'Leave Scope as it is'], ['bring', visits > 1 ? `Bring these ${n(visits)} in as well` : 'Bring it in as well']], item.bookedChoice));
      return card;
    }
    card.appendChild(el('div', 'import-row-line', whenLine(item)));
    card.appendChild(el('div', 'import-row-match', `Scope already has ${j.name || 'a job'}${j.address ? ` at ${j.address}` : ''} at this time. It is probably the same booking.`));
    card.appendChild(choiceGroup(idx, 'booked', item, [['skip', 'Skip it (already booked)'], ['bring', 'Bring it in as well']], item.bookedChoice));
    return card;
  }
  // The answer kept, the preview worked out again, the screen put back where
  // it was. A quick second tap is kept too (contacts-import-ui v227).
  let redrawing = false;
  let redrawAgain = false;
  let focusAfter = '';
  async function choose(key, value, focusId) {
    if (st.running || st.step !== 'preview' || !key) return;
    if (value) st.choices[key] = value; else delete st.choices[key];
    await rework(focusId);
  }
  async function rework(focusId) {
    if (st.running || st.step !== 'preview') return;
    focusAfter = focusId || '';
    if (redrawing) { redrawAgain = true; return; }
    redrawing = true;
    try {
      await sleep(60);
      do {
        redrawAgain = false;
        // eslint-disable-next-line no-await-in-loop
        if (!(await replan()) || st.step !== 'preview') return;
        const y = window.scrollY;
        // eslint-disable-next-line no-await-in-loop
        await draw();
        window.scrollTo(0, y);
      } while (redrawAgain);
      const f = focusAfter && document.getElementById(focusAfter);
      if (f) { try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); } }
    } finally {
      redrawing = false;
    }
  }
  async function redrawKeep(focusId) {
    const y = window.scrollY;
    await draw();
    window.scrollTo(0, y);
    const f = focusId && document.getElementById(focusId);
    if (f) { try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); } }
  }

  // A "Who does them" list.
  function assignSelect(id, label, current, onChange) {
    const who = el('label', 'business-field');
    who.htmlFor = id;
    who.appendChild(el('span', 'business-label', label));
    const ws = el('select', 'import-due-select');
    ws.id = id;
    for (const t of st.team) {
      const o = el('option', '', t.isMe ? `${t.name} (you)` : t.name);
      o.value = t.email;
      if (t.email === current) o.selected = true;
      ws.appendChild(o);
    }
    const nobody = el('option', '', 'Nobody yet (give them out in the Diary)');
    nobody.value = '';
    if (current === '') nobody.selected = true;
    ws.appendChild(nobody);
    ws.addEventListener('change', () => onChange(ws.value));
    who.appendChild(ws);
    return who;
  }
  // v242 review (R3-242-6): bookings that fall in someone's blocked-out
  // time (block-outs, v200), said before they come in. [{ who, count, reason }]
  function blockedOut(bring) {
    const U = window.Unavailability;
    if (!U || typeof U.conflictsFor !== 'function') return [];
    const by = new Map();
    for (const it of bring) {
      const person = assigneeFor(it) || me();
      let hits = [];
      try { hits = U.conflictsFor(person, it.start, it.start + lengthOf(it) * 60000); } catch (e) { hits = []; }
      if (!hits.length) continue;
      const k = hits.some((h) => !h.block.personEmail) ? '' : person;
      const row = by.get(k) || { who: k, count: 0, reason: hits[0].block.reason || '' };
      row.count++;
      by.set(k, row);
    }
    return Array.from(by.values());
  }
  function blockedWords(rows) {
    return rows.map((r) => {
      const label = window.Unavailability.whoLabel(r.who);
      const who = r.who === '' ? 'the business is' : (label === 'You' ? 'you are' : `${label} is`);
      return `${plural(r.count, 'booking')} ${r.count === 1 ? 'falls' : 'fall'} while ${who} blocked out${r.reason ? ` (${r.reason})` : ''}.`;
    }).join(' ');
  }

  // v242 review (R1-8, R3-242-1): which calendars of the file come in.
  function calendarsBox() {
    const box = el('section', 'cal-import-options cal-import-cals');
    box.id = 'calendar-import-cals';
    box.appendChild(el('h2', 'business-heading', 'Which calendars hold your bookings?'));
    box.appendChild(el('p', 'import-hint', `This file has ${n(st.cals.length)} calendars: Google puts every calendar you own in its zip, your own appointments too. Tick only the ones with work bookings.`));
    for (const c of st.cals) {
      const on = !st.leaveCals.includes(c.idx);
      box.appendChild(tick(`calendar-import-cal-${c.idx}`, `${c.name} (${plural(c.events, 'entry', 'entries')})`, on, async (v) => {
        st.leaveCals = v ? st.leaveCals.filter((x) => x !== c.idx) : st.leaveCals.concat([c.idx]);
        await rework(`calendar-import-cal-${c.idx}`);
      }));
      if (on && st.team && st.team.length) {
        if (st.calAssign[c.idx] === undefined) st.calAssign[c.idx] = guessWho(c);
        box.appendChild(assignSelect(`calendar-import-assign-${c.idx}`, `Who does the bookings in ${c.name}`, st.calAssign[c.idx], async (v) => {
          st.calAssign[c.idx] = v;
          await redrawKeep(`calendar-import-assign-${c.idx}`);
        }));
      }
    }
    if (st.team && st.team.length) box.appendChild(el('p', 'import-hint', 'Nobody is sent an alert about these jobs.'));
    return box;
  }

  function optionsBox(p) {
    const k = p.counts;
    const box = el('section', 'cal-import-options');
    box.id = 'calendar-import-options';
    const bring = p.items.filter((i) => i.state === 'bring');
    // The service for bookings whose title did not say one (v242 review
    // R3-242-9: only when there are some).
    const unguessed = bring.filter((i) => !i.service).length;
    if (unguessed && services().length) {
      const lab = el('label', 'business-field');
      lab.htmlFor = 'calendar-import-service';
      lab.appendChild(el('span', 'business-label', `Service for bookings with none guessed (${n(unguessed)})`));
      const sel = el('select', 'import-due-select');
      sel.id = 'calendar-import-service';
      const none = el('option', '', 'Choose a service');
      none.value = '';
      sel.appendChild(none);
      for (const s of services()) {
        const o = el('option', '', s.name);
        o.value = s.id;
        if (s.id === st.serviceId) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener('change', async () => { st.serviceId = sel.value; await redrawKeep('calendar-import-service'); });
      lab.appendChild(sel);
      box.appendChild(lab);
      box.appendChild(el('p', 'import-hint', 'The service decides the report the job opens. Change it on any booking below.'));
    }
    if (k.guessed) box.appendChild(el('p', 'import-hint', `${plural(k.guessed, 'booking')} got a service from ${k.guessed === 1 ? 'its' : 'their'} title.`));
    // Who does them, when there is a team (each calendar's own, above, when there are several).
    if (st.team && st.team.length && st.cals.length <= 1) {
      box.appendChild(assignSelect('calendar-import-assign', 'Who does them', st.assignTo, async (v) => { st.assignTo = v; await redrawKeep('calendar-import-assign'); }));
      box.appendChild(el('p', 'import-hint', 'Nobody is sent an alert about these jobs.'));
    }
    const blocked = blockedOut(bring);
    if (blocked.length) {
      const w = el('p', 'import-warn', `${blockedWords(blocked)} They still come in; the Diary marks them.`);
      w.id = 'calendar-import-blocked';
      box.appendChild(w);
    }
    // New clients, only when ticked.
    if (k.newClients) {
      box.appendChild(tick('calendar-import-make-clients', `Add ${plural(k.newClients, 'new client')} from bookings with a phone or email and no client in Scope`, st.makeClients, async (v) => { st.makeClients = v; await redrawKeep('calendar-import-make-clients'); }));
      const names = Array.from(p.people.values()).map((x) => x.name);
      box.appendChild(el('p', 'import-hint', `${names.slice(0, 5).join(', ')}${names.length > 5 ? `, and ${n(names.length - 5)} more` : ''}. Left unticked, the jobs keep the phone and email, with no client.`));
    }
    box.appendChild(tick('calendar-import-told', 'The clients already know these times (they were booked before Scope)', st.told, (v) => { st.told = v; }));
    box.appendChild(el('p', 'import-hint', 'Left unticked, each job reminds you to send the client their booking details or mark them as told. Nothing is sent either way.'));
    return box;
  }
  function tick(id, words, checked, onChange) {
    const lab = el('label', 'business-toggle cal-import-tick');
    lab.htmlFor = id;
    const box = el('input');
    box.type = 'checkbox';
    box.id = id;
    box.checked = !!checked;
    box.addEventListener('change', () => onChange(box.checked));
    lab.append(box, el('span', '', words));
    return lab;
  }
  // Bookings still without a service (none guessed, none chosen).
  const missingService = () => (services().length ? st.plan.items.filter((i) => i.state === 'bring' && !serviceFor(i)).length : 0);

  async function drawPreview() {
    const p = st.plan;
    const k = p.counts;
    body.appendChild(el('p', 'import-file-line', `${st.fileName}${p.calName && st.cals.length <= 1 ? ` · ${p.calName}` : ''} · ${plural(k.events, 'calendar entry', 'calendar entries')} read${k.repeating ? ' (a repeating booking counts once)' : ''}`));
    if (st.zipNote) body.appendChild(el('p', 'import-hint', st.zipNote));
    if (st.parsed && st.parsed.broken) {
      const w = el('p', 'import-warn', `${plural(st.parsed.broken, 'line')} of the file could not be read and ${st.parsed.broken === 1 ? 'was' : 'were'} passed over. Every booking that could be read is below.`);
      w.id = 'calendar-import-broken';
      body.appendChild(w);
    }
    if (st.cals.length > 1) body.appendChild(calendarsBox());
    const grid = el('div', 'import-counts');
    grid.id = 'calendar-import-counts';
    const listing = el('div', 'import-rows import-listing');
    listing.id = 'calendar-import-list';
    const tile = (key, num, label, cls) => {
      const t = el('button', `import-count import-count-${cls || key}${st.listing === key ? ' active' : ''}`);
      t.type = 'button';
      t.dataset.count = key;
      t.setAttribute('aria-pressed', String(st.listing === key));
      t.setAttribute('aria-controls', 'calendar-import-list');
      t.append(el('span', 'import-count-num', n(num)), el('span', 'import-count-label', label));
      t.addEventListener('click', () => {
        st.listing = st.listing === key ? '' : key;
        st.listShown = 0;
        grid.querySelectorAll('.import-count').forEach((x) => {
          const on = x.dataset.count === st.listing;
          x.classList.toggle('active', on);
          x.setAttribute('aria-pressed', String(on));
        });
        drawListing(listing);
        if (st.listing) { try { listing.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { /* older browser */ } }
      });
      grid.appendChild(t);
    };
    tile('bring', k.bring, k.bring === 1 ? 'booking to bring in' : 'bookings to bring in', 'new');
    if (k.changed) tile('changed', k.changed, changedWords().tile, 'possible');
    if (k.already) tile('already', k.already, 'brought in before (left as they are)', 'match');
    const bookedLeft = (k.booked - k.bookedBring) + (k.moved - k.movedBring);
    if (bookedLeft) tile('booked', bookedLeft, 'already booked in Scope (skipped)', 'possible');
    // v242 review (R3-242-9): no "0 left out" tile.
    const leftCount = k.left + k.repeat + k.skippedVisits + k.leftByYou;
    if (leftCount) tile('left', leftCount, 'left out (tap to see why)', 'skipped');
    body.appendChild(grid);
    body.appendChild(el('p', 'import-hint', 'Tap a count to see its bookings.'));
    if (st.cals.length > 1 && st.leaveCals.length === st.cals.length) {
      const w = el('p', 'import-warn', 'Tick a calendar above to see its bookings.');
      w.id = 'calendar-import-none-ticked';
      body.appendChild(w);
    }
    // Why bookings are left out, said up front.
    const reasons = Object.entries(k.why).filter(([, c]) => c).map(([key, c]) => `${LEFT_WORDS[key] || key}: ${n(c)}`);
    if (k.repeat) reasons.push(`In the file twice: ${n(k.repeat)}`);
    if (k.leftByYou) reasons.push(`Left out by you: ${n(k.leftByYou)}`);
    if (reasons.length) {
      const why = el('p', 'import-hint cal-import-why', `Left out: ${reasons.join(' · ')}. Only visits from now on are brought in; a repeating booking for the next 12 months.`);
      why.id = 'calendar-import-why';
      body.appendChild(why);
    }
    if (k.changed) {
      const w = el('p', 'import-warn', changedWords().warn);
      w.id = 'calendar-import-changed';
      body.appendChild(w);
    }
    if (k.why.allday) body.appendChild(el('p', 'import-hint', 'All-day entries are left out. If one is a day off, add it in the Diary with "Block out time".'));
    body.appendChild(safeLine());

    if (k.possible) {
      const box = el('section', 'import-possibles');
      box.id = 'calendar-import-possibles';
      box.appendChild(el('h2', 'business-heading', `Might be a client already in Scope: you decide (${n(k.possible)})`));
      box.appendChild(el('p', 'import-hint', `Same client: ${n(k.possibleSame)} · Not them: ${n(k.possibleNot)} · Skipped: ${n(k.possibleSkip)}`));
      const list = el('div', 'import-rows');
      const shownKeys = new Set();
      p.items.filter((i) => i.clientKey && !shownKeys.has(i.clientKey) && shownKeys.add(i.clientKey)).slice(0, PAGE * 4).forEach((item, i) => list.appendChild(possibleCard(item, i)));
      box.appendChild(list);
      body.appendChild(box);
    }
    if (k.booked || k.moved) {
      const box = el('section', 'import-possibles');
      box.id = 'calendar-import-booked';
      const shownKeys = new Set();
      const cards = p.items.filter((i) => i.bookedKey && !shownKeys.has(i.bookedKey) && shownKeys.add(i.bookedKey));
      box.appendChild(el('h2', 'business-heading', `Already in Scope: you decide (${n(cards.length)})`));
      const list = el('div', 'import-rows');
      cards.slice(0, PAGE * 4).forEach((item, i) => list.appendChild(bookedCard(item, i)));
      box.appendChild(list);
      body.appendChild(box);
    }
    if (k.bring) body.appendChild(optionsBox(p));

    const bring = p.items.filter((i) => i.state === 'bring');
    if (bring.length) {
      body.appendChild(el('h2', 'business-heading', 'The bookings, as they will be saved'));
      const first = el('div', 'import-rows');
      first.id = 'calendar-import-rows';
      const shown = Math.max(PAGE, st.bringShown || 0);
      bring.slice(0, shown).forEach((item, i) => first.appendChild(itemCard(item, i)));
      body.appendChild(first);
      if (bring.length > shown) {
        body.appendChild(button(`Show ${n(Math.min(PAGE, bring.length - shown))} more (${n(bring.length - shown)} left)`, 'btn-secondary full', async () => {
          st.bringShown = shown + PAGE;
          await redrawKeep();
        }, 'calendar-import-rows-more'));
      }
    }
    body.appendChild(listing);
    drawListing(listing);
    const bar = el('div', 'import-actions');
    const missing = k.bring ? missingService() : 0;
    const go = button(!k.bring ? 'Nothing to bring in' : (missing ? `Choose a service for ${plural(missing, 'booking')} first` : `Bring in ${plural(k.bring, 'booking')}`), 'btn-primary full', runImport, 'calendar-import-go');
    go.disabled = !k.bring || !!missing;
    bar.appendChild(go);
    bar.appendChild(button('Choose another file', 'btn-secondary full', () => { reset(); goTo('pick'); }, 'calendar-import-another'));
    body.appendChild(bar);
  }

  // ---------- saving ----------
  function drawProgress() {
    const r = st.result || { done: 0, total: 0 };
    body.appendChild(el('p', 'import-lead', 'Saving the bookings. Keep Scope open until it finishes.'));
    const bar = el('div', 'import-bar');
    bar.id = 'calendar-import-bar';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(r.total || 0));
    bar.setAttribute('aria-valuenow', String(r.done || 0));
    const fill = el('span', 'import-bar-fill');
    fill.style.width = `${r.total ? Math.round((r.done / r.total) * 100) : 0}%`;
    bar.appendChild(fill);
    body.appendChild(bar);
    const words = el('p', 'import-progress-words', `${n(r.done)} of ${n(r.total)} saved`);
    words.id = 'calendar-import-progress-words';
    words.setAttribute('aria-live', 'polite');
    body.appendChild(words);
    body.appendChild(safeLine());
    body.appendChild(button('Stop', 'btn-secondary full', () => { st.stop = true; const b = document.getElementById('calendar-import-stop'); if (b) { b.disabled = true; b.textContent = 'Stopping in a moment…'; } }, 'calendar-import-stop'));
  }
  function showProgress() {
    const r = st.result;
    const bar = document.getElementById('calendar-import-bar');
    const words = document.getElementById('calendar-import-progress-words');
    if (bar) {
      bar.setAttribute('aria-valuemax', String(r.total));
      bar.setAttribute('aria-valuenow', String(r.done));
      bar.firstChild.style.width = `${r.total ? Math.round((r.done / r.total) * 100) : 0}%`;
    }
    if (words) words.textContent = `${n(r.done)} of ${n(r.total)} saved`;
  }

  // One import at a time in this browser, across its tabs (contacts-import-ui).
  async function runImport() {
    if (st.running) return;
    if (!canImport()) { toast('Only the business owner can import bookings.'); return; }
    st.running = true;
    const locks = typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function' ? navigator.locks : null;
    if (!locks) { await importNow(); return; }
    let ran = false;
    try {
      await locks.request('scope-calendar-import', { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        ran = true;
        await importNow();
      });
    } catch (e) {
      if (!ran) { await importNow(); return; }
    }
    if (!ran) {
      st.running = false;
      closeStopAsk();
      toast('An import is already running in another Scope tab or window. Let it finish, then choose the file again here: nothing is brought in twice.');
    }
  }

  async function importNow() {
    st.running = true;
    st.stop = false;
    try {
      // Worked out again against Scope as it is now: a second tap, a sync
      // or another tab since the preview never brings anything in twice.
      await replan(true);
      const fresh = st.plan;
      const bring = fresh.items.filter((i) => i.state === 'bring');
      // v242 review (R1-5): never a job with no service (it would open the
      // wrong report, for good).
      if (missingService()) {
        st.running = false;
        await goTo('preview');
        toast('Choose a service for every booking first.');
        return;
      }
      const batchId = CI.newBatchId();
      const startedAt = Date.now();
      const blocked = blockedOut(bring).reduce((s2, r) => s2 + r.count, 0);
      st.result = { batchId, total: bring.length, done: 0, made: 0, clients: 0, back: 0, blocked, stopped: false, slow: 0, offline: false };
      await goTo('progress');
      // v242 review (R1-9): an offboarded client booked again comes back on
      // the books, as New Job brings them back (app.js). Undo puts them back
      // as they were if none of their jobs is left.
      const back = [];
      for (const c of new Map(bring.filter((i) => i.client && i.client.archivedAt).map((i) => [i.client.id, i.client])).values()) {
        // eslint-disable-next-line no-await-in-loop
        const now = await DB.getClient(c.id).catch(() => null);
        if (!now || !now.archivedAt) continue;
        // eslint-disable-next-line no-await-in-loop
        await DB.saveClient({ ...now, archivedAt: null, archivedReason: '' });
        back.push({ id: now.id, archivedAt: now.archivedAt, archivedReason: now.archivedReason || '' });
      }
      st.result.back = back.length;
      // New clients first (only when ticked), so each job can point at its own.
      const madeFor = new Map();
      if (st.makeClients && fresh.people.size) {
        const used = new Set(bring.map((i) => i.person).filter(Boolean));
        const records = [];
        for (const [key, person] of fresh.people) {
          if (!used.has(key)) continue;
          const rec = CI.clientFor(person, { id: DB.uid(), batchId, now: startedAt });
          records.push({ ...rec, contactType: '', lastServiceAt: null, nextDueAt: null });
          madeFor.set(key, rec);
        }
        if (records.length) {
          const { saved, pushed } = await DB.saveClientsBatch(records);
          const sent = await Promise.race([pushed, sleep(15000).then(() => ({ ok: false, slow: true }))]);
          if (sent && sent.slow) st.result.slow += saved.length;
          if (sent && sent.offline) st.result.offline = true;
          st.result.clients = saved.length;
        }
      }
      remember(batchId, { fileName: st.fileName, at: startedAt, savedUntil: Date.now(), clients: st.result.clients, back });
      for (let i = 0; i < bring.length && !st.stop; i += BATCH) {
        const chunk = bring.slice(i, i + BATCH);
        const records = chunk.map((item) => CI.jobFor(item, {
          id: DB.uid(), batchId, now: Date.now(), client: item.client || null, newClient: item.person ? madeFor.get(item.person) || null : null,
          service: serviceFor(item), assignTo: assigneeFor(item), told: st.told, me: me(),
        }));
        // eslint-disable-next-line no-await-in-loop
        const { saved, pushed } = await DB.saveJobsBatch(records);
        // eslint-disable-next-line no-await-in-loop
        const sent = await Promise.race([pushed, sleep(15000).then(() => ({ ok: false, slow: true }))]);
        if (sent && sent.slow) st.result.slow += saved.length;
        if (sent && sent.offline) st.result.offline = true;
        st.result.made += saved.length;
        st.result.done += chunk.length;
        remember(batchId, { made: st.result.made, savedUntil: Date.now() });
        showProgress();
        // eslint-disable-next-line no-await-in-loop
        await sleep(0);
      }
      st.result.stopped = st.stop && st.result.done < st.result.total;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'calendar import');
      st.result = Object.assign(st.result || {}, { failed: 'The import did not finish.' });
    } finally {
      st.running = false;
      closeStopAsk();
    }
    try { document.dispatchEvent(new CustomEvent('scope-jobs-changed', { detail: { source: 'calendar-import' } })); } catch (e) { /* nothing listening */ }
    await goTo('done');
  }

  function drawDone() {
    const r = st.result || {};
    const h = el('h2', 'import-done-title', r.failed ? 'The import did not finish' : r.stopped ? 'Import stopped' : 'Import finished');
    h.id = 'calendar-import-done-title';
    body.appendChild(h);
    const lines = [];
    lines.push(`${plural(r.made || 0, 'booking')} brought in as ${r.made === 1 ? 'a job' : 'jobs'}.`);
    if (r.clients) lines.push(`${plural(r.clients, 'new client')} added.`);
    if (r.back) lines.push(`${plural(r.back, 'past client is', 'past clients are')} back on your books.`);
    if (r.blocked && r.made) lines.push(`${plural(r.blocked, 'booking')} ${r.blocked === 1 ? 'falls' : 'fall'} in blocked-out time. The Diary marks ${r.blocked === 1 ? 'it' : 'them'}.`);
    if (r.stopped) lines.push(`Stopped after ${n(r.done)} of ${n(r.total)}. Choose the same file again to bring in the rest: nothing is brought in twice.`);
    if (r.failed) lines.push(`${r.failed} What was saved is kept. Choose the same file again to carry on: nothing is brought in twice.`);
    lines.push('Nothing was sent to anyone: no booking details, reminders or job alerts.');
    if (window.IS_DEMO || r.offline) lines.push(window.IS_DEMO ? 'This is the demo, so they stay on this device.' : 'Saved on this device. They upload the next time Scope syncs.');
    if (r.slow) lines.push(`${plural(r.slow, 'record')} took too long to upload. They are saved on this device and upload at the next sync.`);
    const p = el('div', 'import-done-words');
    p.id = 'calendar-import-done-words';
    for (const t of lines) p.appendChild(el('p', '', t));
    body.appendChild(p);
    const bar = el('div', 'import-actions');
    bar.appendChild(button('Open the Diary', 'btn-primary full', async () => { reset(); if (window.Scheduler) await window.Scheduler.open(); }, 'calendar-import-open-diary'));
    if (r.made) bar.appendChild(button('Undo this import', 'btn-secondary full', () => undo(r.batchId), 'calendar-import-undo'));
    body.appendChild(bar);
  }

  // ---------- undo ----------
  // With Scope's cloud, Undo needs signal: it syncs first, so a job someone
  // has started, moved or changed on another phone is seen and kept. Each
  // job goes the way a job deleted by hand goes (DB.deleteJob: the server
  // decides, and refuses one with a signed report). A client this import
  // added goes too once it has no job left and nobody has worked on it.
  const NEEDS_SIGNAL = 'Undo needs signal: it checks Scope online first, so a job someone has started or moved since is never removed. Try again when you are online.';
  const KEEP_WORDS = { started: 'started', report: 'has a report', photos: 'has photos', invoice: 'has an invoice', changed: 'moved or changed', told: 'client sent details' };
  let undoing = false;
  async function undo(batchId) {
    if (!canImport()) { toast('Only the business owner can undo an import.'); return false; }
    if (undoing || st.running) return false;
    undoing = true;
    try {
      const S = window.Sync;
      const cloud = !window.IS_DEMO && !!S && typeof S.pullAll === 'function' && typeof S.canReachServer === 'function';
      if (cloud) {
        if (!S.canReachServer() || (typeof S.isOnline === 'function' && !S.isOnline())) { toast(NEEDS_SIGNAL); return false; }
        const pulled = await S.pullAll().catch(() => ({ ok: false }));
        if (pulled && pulled.ok === false) { toast(NEEDS_SIGNAL); return false; }
      }
      const [jobs, reports, captures, invoices] = await Promise.all([
        DB.getJobs(), DB.getAllReports().catch(() => []), DB.getAllCaptures().catch(() => []), DB.getAllInvoices().catch(() => []),
      ]);
      const ids = (list, key) => new Set((list || []).map((x) => x && x[key]).filter(Boolean));
      const u = CI.undoPlan(jobs, batchId, { reports: ids(reports, 'jobId'), captures: ids(captures, 'jobId'), invoices: ids(invoices, 'jobId') });
      // The clients it added that will have no job left.
      const left = new Set(jobs.filter((j) => !u.remove.includes(j)).map((j) => j.clientId).filter(Boolean));
      const clients = (await DB.getClients()).filter((c) => c && c.importBatch === batchId);
      const memory = readMemory()[batchId] || {};
      const CIc = window.ContactsImport;
      const clientPlan = CIc && typeof CIc.undoPlan === 'function'
        ? CIc.undoPlan(clients, jobs.filter((j) => !u.remove.includes(j)), batchId, Array.from(left), { savedUntil: Number(memory.savedUntil) || 0 })
        : { remove: [], keep: clients };
      if (!u.remove.length && !clientPlan.remove.length) {
        toast(u.keep.length ? 'Every job from this import has been worked on, changed or told to the client since, so they are kept.' : 'Nothing from this import is left to remove.');
        return false;
      }
      const why = {};
      for (const k of u.keep) why[k.why] = (why[k.why] || 0) + 1;
      const keptWords = Object.entries(why).map(([key, c]) => `${n(c)} ${KEEP_WORDS[key] || key}`).join(', ');
      const kept = u.keep.length ? ` ${plural(u.keep.length, 'job is', 'jobs are')} kept because ${u.keep.length === 1 ? 'it' : 'they'} ${u.keep.length === 1 ? 'was' : 'were'} worked on, or the client told, since (${keptWords}).` : '';
      const what = [];
      if (u.remove.length) what.push(`the ${plural(u.remove.length, 'job')} this import brought in that nobody has touched since`);
      if (clientPlan.remove.length) what.push(`the ${plural(clientPlan.remove.length, 'client')} it added`);
      const ok = await askConfirm(`Removes ${what.join(' and ')}.${kept} Nothing is sent to anyone.`,
        { title: 'Undo this import?', okLabel: u.remove.length ? `Remove ${plural(u.remove.length, 'job')}` : `Remove ${plural(clientPlan.remove.length, 'client')}`, danger: true });
      if (!ok) return false;
      let gone = 0;
      for (const j of u.remove) {
        // Read again: a change made while the question was open keeps it.
        // eslint-disable-next-line no-await-in-loop
        const now = await DB.getJob(j.id);
        if (!now || CI.touched(now, {})) continue;
        // eslint-disable-next-line no-await-in-loop
        await DB.deleteJob(j.id);
        gone++;
      }
      // Its clients with no job left (and nobody's call or change since).
      let clientsGone = 0;
      let cids = clientPlan.remove.map((c) => c.id);
      if (cids.length) {
        const after = await DB.getJobs();
        const still = new Set(after.map((j) => j.clientId).filter(Boolean));
        cids = cids.filter((id) => !still.has(id));
        if (cloud && cids.length && typeof S.clientsWithJobsOnServer === 'function') {
          const r = await S.clientsWithJobsOnServer(cids);
          if (r && r.ok) { const has = new Set(r.ids || []); cids = cids.filter((id) => !has.has(id)); } else cids = [];
        }
        if (cloud && cids.length && typeof S.deleteClientsRemote === 'function') {
          const r = await S.deleteClientsRemote(cids);
          cids = r && !r.offline ? (r.removed || []) : [];
        }
        clientsGone = cids.length ? await DB.deleteClientsBatch(cids) : 0;
        if (cloud && cids.length && typeof S.pushTombstones === 'function') await S.pushTombstones('clients', cids);
      }
      // Offboarded clients the import brought back, offboarded again when
      // none of their jobs is left and nobody has changed them since.
      for (const b of Array.isArray(memory.back) ? memory.back : []) {
        const still = (await DB.getJobs()).some((j) => j.clientId === b.id);
        const c = still ? null : await DB.getClient(b.id).catch(() => null);
        if (c && !c.archivedAt) await DB.saveClient({ ...c, archivedAt: b.archivedAt, archivedReason: b.archivedReason || '' });
      }
      remember(batchId, { undoneAt: Date.now(), removed: gone, clientsRemoved: clientsGone });
      toast(`${plural(gone, 'job')} removed.${clientsGone ? ` ${plural(clientsGone, 'client')} removed.` : ''} Nothing was sent to anyone.`);
      try { document.dispatchEvent(new CustomEvent('scope-jobs-changed', { detail: { source: 'calendar-import' } })); } catch (e) { /* nothing listening */ }
      reset();
      if (view && !view.classList.contains('hidden')) await draw();
      return true;
    } finally {
      undoing = false;
    }
  }

  // ---------- the ways in ----------
  // Diary > Calendar (the calendar link panel): a button for the owner.
  function wireDiary() {
    const panel = document.getElementById('calendar-feed-panel');
    const openBtn = document.getElementById('calendar-feed-open');
    let b = document.getElementById('calendar-import-open');
    if (!panel) return;
    if (!b) {
      b = el('button', 'btn btn-outline full cal-import-open', 'Bring in bookings from another calendar');
      b.type = 'button';
      b.id = 'calendar-import-open';
      panel.appendChild(b);
    }
    b.addEventListener('click', () => { panel.classList.add('hidden'); open({ from: 'diary' }); });
    const show = () => b.classList.toggle('hidden', !canImport());
    show();
    if (openBtn) openBtn.addEventListener('click', show);
  }

  function init() {
    build();
    wireDiary();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  window.CalendarImportUI = {
    open, canImport, undo,
    state: () => ({ step: st.step, running: st.running, plan: st.plan, result: st.result, fileName: st.fileName, choices: { ...st.choices }, makeClients: st.makeClients, told: st.told, assignTo: st.assignTo, serviceId: st.serviceId }),
  };
})();
