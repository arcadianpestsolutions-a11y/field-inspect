// Import contacts (v214): the screens that bring a spreadsheet of clients
// into Scope. The owner's alone (More > Clients, and Clients on a PC).
//
// The steps: choose a CSV file (or, in the demo, a made-up sample), check
// which column is which, see what will happen to every row, import with a
// progress bar and a Stop, and undo an import later if it went wrong.
//
// NOTHING HERE SENDS ANYTHING. An import makes client records through the
// client store (DB.saveClientsBatch) and nothing else: no email, text,
// booking notice, reminder or job. The file is read in the browser and is
// never uploaded. Rules for matching and the file reading are in
// contacts-import.js.
//
// EXPOSES: window.ContactsImportUI = { open, canImport, state }
(() => {
  'use strict';

  const CI = window.ContactsImport;
  if (!CI) { console.warn('[contacts-import-ui] contacts-import.js not loaded'); return; }
  const { toast, askConfirm } = window.Common;
  const BATCH = 100;
  const MEMORY_KEY = 'scope.contact-imports.v1';
  const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  const fmtWhen = (ts) => new Date(ts).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const n = (x) => Number(x || 0).toLocaleString('en-AU');
  const plural = (k, one, many) => `${n(k)} ${k === 1 ? one : (many || one + 's')}`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- who ----------
  function canImport() {
    if (window.ClientsUI && typeof window.ClientsUI.isOwner === 'function') return window.ClientsUI.isOwner();
    if (window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    return !(S && typeof S.isAdmin === 'function') || !!S.isAdmin();
  }

  // ---------- what this device remembers about its imports ----------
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
  // Everything about the import being worked on.
  const st = {
    step: 'pick', fileName: '', encoding: '', separator: ',', table: null, mapping: [], plan: null,
    running: false, stop: false, result: null, extras: null, error: '',
    // v214 review: which next-due dates come in (contacts-import.js
    // keptDue), which preview list is open, the file being read (a second
    // file picked meanwhile wins), when the screen was left, and the
    // "Stop the import?" question while it is open.
    dueChoice: 'recent', listing: '', listShown: 0, reading: 0, readingName: '', leftAt: 0, stopAsk: null,
    // v227: the owner's answer for each possible duplicate, by
    // ContactsImport.possibleKey (kept while the file is the same), and how
    // many of them are shown.
    choices: {}, possibleShown: 0,
  };

  const planOpts = () => ({ dueChoice: st.dueChoice, choices: st.choices });
  // v227 (review R1-2): the clients a possible-duplicate tap plans against
  // (see choose); forgotten whenever the screen moves on.
  let choiceClients = null;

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
    view = document.getElementById('view-contacts-import');
    if (!view) {
      view = el('section', 'view hidden');
      view.id = 'view-contacts-import';
      const top = el('header', 'topbar');
      const back = el('button', 'icon-btn', '←');
      back.id = 'contacts-import-back-btn';
      back.type = 'button';
      back.setAttribute('aria-label', 'Back');
      back.addEventListener('click', goBack);
      const title = el('div', 'topbar-title');
      subtitle = el('span', 'subtitle');
      subtitle.id = 'contacts-import-subtitle';
      title.append(el('h1', '', 'Import contacts'), subtitle);
      top.append(back, title);
      body = el('main', 'content contacts-import');
      body.id = 'contacts-import-body';
      view.append(top, body);
      document.body.appendChild(view);
    } else {
      body = document.getElementById('contacts-import-body');
      subtitle = document.getElementById('contacts-import-subtitle');
    }
    return view;
  }

  // v214 review: left part way (the PC bar, Back to the client list) and
  // opened again within half an hour, the file and the column choices are
  // still there; the preview is worked out again against the list as it is.
  const RESUME_MS = 30 * 60000;
  // opts.fresh: always from step 1 (the tests; nothing on screen asks it).
  async function open(opts) {
    if (!canImport()) { toast('Only the business owner can import contacts.'); return false; }
    build();
    const resume = !(opts && opts.fresh) && !st.running && st.table && (st.step === 'columns' || st.step === 'preview')
      && st.leftAt && Date.now() - st.leftAt < RESUME_MS;
    if (resume && st.step === 'preview') st.plan = CI.plan(st.table, st.mapping, await DB.getClients(), planOpts());
    else if (!st.running && !resume) reset();
    st.leftAt = 0;
    await draw();
    if (window.hideAllAppViews) window.hideAllAppViews();
    view.classList.remove('hidden');
    window.scrollTo(0, 0);
    guard();
    watchLeaving();
    return true;
  }

  function reset() {
    Object.assign(st, {
      step: 'pick', fileName: '', encoding: '', separator: ',', table: null, mapping: [], plan: null, stop: false, result: null, error: '',
      dueChoice: 'recent', listing: '', listShown: 0, leftAt: 0, choices: {}, possibleShown: 0,
    });
  }

  // When the screen is hidden by another (the PC bar, a panel), the time is
  // noted, so coming back soon resumes where it was.
  let leaveWatch = null;
  function watchLeaving() {
    if (leaveWatch || !view || typeof MutationObserver !== 'function') return;
    leaveWatch = new MutationObserver(() => {
      if (view.classList.contains('hidden') && !st.leftAt) st.leftAt = Date.now();
    });
    leaveWatch.observe(view, { attributes: true, attributeFilter: ['class'] });
  }

  // The next screen's buttons can sit where the last tap was: a double tap
  // must not press them (dialog.js, v211).
  function guard() {
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  }

  async function goTo(step) {
    st.step = step;
    choiceClients = null;
    await draw();
    window.scrollTo(0, 0);
    if (body) body.scrollTop = 0;
    guard();
  }

  async function goBack() {
    if (st.running) {
      const asked = askConfirm('The clients saved so far are kept. Choose the same file again later to bring in the rest: nobody is added twice.',
        { title: 'Stop the import?', okLabel: 'Stop', cancelLabel: 'Keep going' });
      // v214 review: the question is closed if the import finishes under it
      // (answering it then did nothing).
      st.stopAsk = document.querySelector('body > .app-dialog:last-of-type') || null;
      const ok = await asked;
      st.stopAsk = null;
      if (ok && st.running) st.stop = true;
      return;
    }
    if (st.step === 'columns') return goTo('pick');
    if (st.step === 'preview') return goTo('columns');
    reset();
    if (window.ClientsUI) await window.ClientsUI.open();
  }

  async function draw() {
    body.textContent = '';
    const steps = { pick: drawPick, columns: drawColumns, preview: drawPreview, progress: drawProgress, done: drawDone };
    subtitle.textContent = {
      pick: 'Step 1 of 3: choose the file', columns: 'Step 2 of 3: check the columns', preview: 'Step 3 of 3: check, then import',
      progress: 'Saving', done: st.result && st.result.stopped ? 'Stopped' : 'Finished',
    }[st.step] || '';
    await (steps[st.step] || drawPick)();
  }

  const safeLine = () => el('p', 'import-safe', 'Importing sends nothing to anyone: no emails, texts, booking notices or reminders, and it makes no jobs.');

  // What the server cannot keep yet (before migration 061), said plainly.
  async function extrasNote() {
    const S = window.Sync;
    if (!S || typeof S.checkClientExtras !== 'function') return null;
    if (st.extras === null || st.extras === undefined) st.extras = await S.checkClientExtras().catch(() => null);
    if (st.extras !== false) return null;
    return el('p', 'import-warn', 'Scope\'s server needs its next update before contact types, service dates and the import\'s own label '
      + 'reach your other phones and computers. Names, phones, emails and addresses are saved for everyone now. Until the update, '
      + '"Undo this import" is offered only on this device; once it is done, this device sends what it kept.');
  }

  // ---------- step 1: the file ----------
  async function drawPick() {
    body.appendChild(el('p', 'import-lead', 'Bring your clients across from a spreadsheet saved as CSV. '
      + 'You will see what happens to every row before anything is saved.'));
    body.appendChild(safeLine());
    const pick = el('label', 'btn btn-primary full import-pick');
    pick.id = 'contacts-import-pick';
    pick.textContent = st.reading ? 'Reading the file…' : 'Choose a CSV file';
    const input = el('input', 'import-file-input');
    input.type = 'file';
    input.id = 'contacts-import-file';
    input.accept = '.csv,text/csv,text/plain,.txt';
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (file) await readFile(file);
    });
    pick.appendChild(input);
    body.appendChild(pick);
    if (st.reading) {
      const busy = el('p', 'import-hint import-reading', `Reading ${st.readingName || 'the file'}…`);
      busy.id = 'contacts-import-reading';
      busy.setAttribute('role', 'status');
      body.appendChild(busy);
    }
    if (window.IS_DEMO) {
      body.appendChild(button('Try a sample file', 'btn-secondary full import-sample', () => {
        const file = new File([CI.sampleCsv()], 'sample-contacts.csv', { type: 'text/csv' });
        readFile(file);
      }, 'contacts-import-sample'));
      body.appendChild(el('p', 'import-hint', 'The sample is made up: eleven rows with a quote, a comma and a line break inside a cell, a client already in the demo, a repeated row, a row with no name and an empty line.'));
    }
    if (st.error) {
      const err = el('p', 'import-error', st.error);
      err.id = 'contacts-import-error';
      err.setAttribute('role', 'alert');
      body.appendChild(err);
    }
    body.appendChild(el('p', 'import-hint', 'From Excel: File, Save As, then "CSV UTF-8". From your old system: export the contacts list as CSV. '
      + 'Columns are matched by their headings, and you can change any guess on the next screen.'));
    const note = await extrasNote();
    if (note) body.appendChild(note);
    await drawPast();
  }

  async function drawPast() {
    const clients = await DB.getClients();
    const list = CI.batches(clients);
    if (!list.length) return;
    const memory = readMemory();
    const box = el('section', 'import-past');
    box.id = 'contacts-import-past';
    box.appendChild(el('h2', 'business-heading', 'Imports done'));
    for (const b of list) {
      const m = memory[b.id] || {};
      const row = el('div', 'import-past-row');
      row.dataset.batch = b.id;
      const words = el('div', 'import-past-words');
      words.appendChild(el('div', 'import-past-title', `${b.at ? fmtWhen(b.at) : 'An import'}${m.fileName ? ` · ${m.fileName}` : ''}`));
      // v227: and the locations it added to clients already in Scope.
      const subBits = [];
      if (b.count) subBits.push(`${plural(b.count, 'client')} from this import in your list`);
      if (b.sites) subBits.push(`${plural(b.sites, 'location')} it added to clients already in Scope`);
      words.appendChild(el('div', 'import-past-sub', subBits.join('; ')));
      row.appendChild(words);
      row.appendChild(button('Undo this import', 'btn-secondary import-undo-btn', () => undo(b.id), ''));
      box.appendChild(row);
    }
    body.appendChild(box);
  }

  // v214 review: each file read has a ticket. A second file picked while a
  // big one is still being read wins: the first one's result is dropped
  // when it arrives (it used to replace the second file's columns, and an
  // Excel file's refusal was never shown).
  let readSeq = 0;
  async function readFile(file) {
    const ticket = ++readSeq;
    st.reading = ticket;
    st.readingName = String((file && file.name) || '').slice(0, 120);
    st.error = '';
    if (st.step === 'pick') await draw();
    const stale = () => ticket !== st.reading;
    try {
      if (file.size > CI.MAX_BYTES) throw new Error('This file is too big for one import (over 15 MB). Split it into smaller files and import each.');
      const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
      const why = CI.notCsv(file.name, head);
      if (why) throw new Error(why);
      const buf = new Uint8Array(await file.arrayBuffer());
      if (stale()) return;
      const { text, encoding } = CI.decode(buf);
      const tbl = CI.table(text);
      if (stale()) return;
      if (!tbl.headers.length || !tbl.rows.length) throw new Error('This file has no rows under its headings. Check it is the contacts list, saved as CSV.');
      if (tbl.tooMany) throw new Error(`This file has more than ${n(CI.MAX_ROWS)} rows. Split it into smaller files and import each.`);
      st.reading = 0;
      Object.assign(st, { fileName: String(file.name || 'contacts.csv').slice(0, 120), encoding, separator: tbl.separator, table: tbl, mapping: CI.guessColumns(tbl.headers), plan: null, listing: '', listShown: 0, choices: {}, possibleShown: 0 });
      await goTo('columns');
    } catch (e) {
      if (stale()) return;
      st.reading = 0;
      st.error = (e && e.message) || 'Scope could not read this file.';
      st.step = 'pick';
      await draw();
    }
  }

  // ---------- step 2: the columns ----------
  const SEP_WORDS = { ',': 'commas', ';': 'semicolons', '\t': 'tabs' };
  const hasName = (mapping) => mapping.some((k) => k === 'name' || k === 'firstName' || k === 'lastName' || k === 'company');

  function sampleOf(i) {
    for (const row of st.table.rows.slice(0, 30)) {
      const v = String(row[i] || '').replace(/\s+/g, ' ').trim();
      if (v) return v.length > 60 ? v.slice(0, 60) + '...' : v;
    }
    return '';
  }

  function drawColumns() {
    const t = st.table;
    body.appendChild(el('p', 'import-file-line', `${st.fileName} · ${plural(t.rows.length, 'row')} · read as ${st.encoding} · columns separated by ${SEP_WORDS[st.separator] || 'commas'}`));
    if (t.unclosedAt) {
      // v214 review: said, not left to a row count that quietly dropped.
      const w = el('p', 'import-warn', `A quote mark in row ${n(t.unclosedAt)} is never closed, so everything after it may have been read as one cell. `
        + 'Check that row in the spreadsheet, save it as CSV again and choose it here.');
      w.id = 'contacts-import-unclosed';
      w.setAttribute('role', 'alert');
      body.appendChild(w);
    }
    body.appendChild(el('p', 'import-lead', 'Scope has guessed what each column holds. Change any guess that is wrong, or set it to "Ignore this column".'));
    const list = el('div', 'import-cols');
    list.id = 'contacts-import-cols';
    t.headers.forEach((h, i) => {
      const row = el('div', 'import-col');
      const id = `contacts-import-col-${i}`;
      const lab = el('label', 'import-col-head');
      lab.htmlFor = id;
      lab.appendChild(el('span', 'import-col-name', h));
      const sample = sampleOf(i);
      lab.appendChild(el('span', 'import-col-sample', sample ? `e.g. ${sample}` : '(empty in the first rows)'));
      const sel = el('select', 'import-col-select');
      sel.id = id;
      sel.dataset.col = String(i);
      for (const f of CI.FIELDS) {
        const o = el('option', '', f.label);
        o.value = f.key;
        if ((st.mapping[i] || '') === f.key) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        st.mapping[i] = sel.value;
        row.classList.toggle('import-col-ignored', !sel.value);
        drawNameWarning();
      });
      row.classList.toggle('import-col-ignored', !st.mapping[i]);
      row.append(lab, sel);
      list.appendChild(row);
    });
    body.appendChild(list);
    const warn = el('p', 'import-error hidden');
    warn.id = 'contacts-import-name-warning';
    warn.setAttribute('role', 'alert');
    body.appendChild(warn);
    const bar = el('div', 'import-actions');
    bar.appendChild(button('Check what will happen', 'btn-primary full', checkPlan, 'contacts-import-check'));
    bar.appendChild(button('Choose another file', 'btn-secondary full', () => { reset(); goTo('pick'); }, 'contacts-import-another'));
    body.appendChild(bar);
    drawNameWarning();
  }

  function drawNameWarning() {
    const warn = document.getElementById('contacts-import-name-warning');
    if (!warn) return;
    const missing = !hasName(st.mapping);
    warn.textContent = missing ? 'Choose the column with the client\'s name (or first and last name, or the business name).' : '';
    warn.classList.toggle('hidden', !missing);
  }

  async function checkPlan() {
    if (!hasName(st.mapping)) { drawNameWarning(); return; }
    st.plan = CI.plan(st.table, st.mapping, await DB.getClients(), planOpts());
    st.listing = '';
    st.listShown = 0;
    await goTo('preview');
  }

  // ---------- step 3: the preview ----------
  const STATUS_WORDS = {
    new: 'New', match: 'Already in Scope', repeat: 'Repeated in the file', noname: 'No name: left out', skipped: 'Empty: left out',
    // v227
    possible: 'Possible duplicate', site: 'Another location',
  };
  const whoIs = (c) => (window.Clients && c && c.id ? window.Clients.labelFor(c) : (c && c.name) || 'them');
  // v227: who a row goes into, said plainly: a client already in Scope, or
  // the new client an earlier row of the file becomes.
  function intoWords(item) {
    if (!item.into) return '';
    if (item.into.client) return whoIs(item.into.client);
    const root = st.plan && st.plan.items.find((i) => i.line === item.into.line);
    return root ? `${root.client.name || 'the client'} (row ${root.line})` : `row ${item.into.line}`;
  }
  const locWords = (k) => (k === 1 ? 'Adds 1 location' : `Adds ${n(k)} locations`);
  const typeLabel = (k) => (window.Clients && window.Clients.contactTypeLabel ? window.Clients.contactTypeLabel(k) : k);

  // v227 (review R2-7): why two rows are one client, in words the owner
  // knows. A file with no "number in the old system" column is matched by
  // Scope's own fingerprint of the row, so it never says "number in the old
  // system" for that.
  function sameWhat(item, how) {
    if (how === 'ref' && /^row:/.test(String((item.client && item.client.importRef) || ''))) {
      return item.status === 'match' ? 'imported before from this row' : 'the same details';
    }
    return `same ${CI.MATCH_WORDS[how] || 'details'}`;
  }
  function itemCard(item) {
    const c = item.client;
    const card = el('div', `import-row import-row-${item.status}`);
    const head = el('div', 'import-row-head');
    head.appendChild(el('span', 'import-row-name', c.name || '(no name)'));
    head.appendChild(el('span', `import-badge import-badge-${item.status}`, STATUS_WORDS[item.status]));
    card.appendChild(head);
    card.appendChild(el('div', 'import-row-line', `Row ${item.line}`));
    const bits = [c.phone, c.email, c.address].filter(Boolean);
    if (bits.length) card.appendChild(el('div', 'import-row-line', bits.join(' · ')));
    const more = [c.contactType ? typeLabel(c.contactType) : '', c.lastServiceAt ? `last service ${fmtDay(c.lastServiceAt)}` : '', c.nextDueAt ? `next due ${fmtDay(c.nextDueAt)}` : ''].filter(Boolean);
    if (more.length) card.appendChild(el('div', 'import-row-line', more.join(' · ')));
    if (c.notes) card.appendChild(el('div', 'import-row-notes', c.notes.length > 140 ? c.notes.slice(0, 140) + '...' : c.notes));
    if (item.status === 'match') {
      const who = whoIs(item.match);
      const loc = item.site ? ` ${locWords(1)}: ${item.site}.` : '';
      const el1 = el('div', 'import-row-match', item.fills.length
        ? `Matches ${who} (${sameWhat(item, item.how)}). Adds their empty ${item.fills.map((k) => CI.FILL_WORDS[k]).join(', ')}.${loc} Nothing they have is changed.`
        : item.site
          ? `Matches ${who} (${sameWhat(item, item.how)}).${loc} Nothing they have is changed.`
          : `Matches ${who} (${sameWhat(item, item.how)}). Nothing new to add, so they are left as they are.`);
      card.appendChild(el1);
    } else if (item.status === 'repeat') {
      card.appendChild(el('div', 'import-row-match', item.placeKnown
        ? `Same client as row ${item.repeatOf} (${sameWhat(item, item.how)}). That address is already one of their locations, so nothing is added.`
        : `Same client as row ${item.repeatOf} (${sameWhat(item, item.how)}). Only row ${item.repeatOf} is used.`));
    } else if (item.status === 'site') {
      // v227: the same person at another address (an agent's list exported
      // once per property): the address is another location, not dropped.
      card.appendChild(el('div', 'import-row-match import-row-site', item.into && item.site
        ? `Same client as row ${item.siteOf} (${sameWhat(item, item.how)}), at another address. ${locWords(1)} to ${intoWords(item)}: ${item.site}.`
        : `Same client as row ${item.siteOf}, which is skipped, so this row is left out too.`));
    } else if (item.status === 'possible') {
      card.appendChild(el('div', 'import-row-match import-row-shares', possibleWords(item)));
    }
    return card;
  }

  // v227: why a row might be someone already here, and what happens with
  // the answer chosen.
  function possibleWhy(item) {
    const p = item.possible;
    const who = p.line ? `row ${p.line} of this file` : whoIs(p.with);
    if (p.how === 'name') return `Same name as ${who}, but no phone or email in common.`;
    return `Same ${p.how === 'ref' ? 'details' : (CI.MATCH_WORDS[p.how] || 'details')} as ${who}, with ${namesDiffer(item) ? 'a different name' : 'the same name'}.`;
  }
  const namesDiffer = (item) => !CI.namesAgree(item.client.name, item.possible.with.name);
  function possibleWords(item) {
    const why = possibleWhy(item);
    if (item.choice === 'skip') return `${why} You chose to skip this row.`;
    if (item.choice === 'same') {
      if (!item.into) return `${why} You chose the same client, but that row is skipped, so this one is too.`;
      const adds = [];
      if (item.fills.length) adds.push(`their empty ${item.fills.map((k) => CI.FILL_WORDS[k]).join(', ')}`);
      if (item.site) adds.push(`the address as a location`);
      // v228 (v227 gap): nothing to add, but the choice is kept.
      if (!adds.length && item.keepRef) {
        return `${why} You chose the same client. Nothing new to add to ${intoWords(item)}; Scope remembers this row is them, so this file will not ask again.`;
      }
      return `${why} You chose the same client: adds ${adds.length ? adds.join(' and ') : 'nothing new'} to ${intoWords(item)}. Nothing they have is changed.`;
    }
    return `${why} Added as a new client unless you choose otherwise. Nothing of theirs is changed.`;
  }

  // v214 review: each count opens the list of its rows, 50 at a time, so
  // every row left out or matched can be seen before anything is saved.
  const LIST_WORDS = {
    new: 'New clients', match: 'Already in Scope', shares: 'Same phone or email as another client', repeat: 'Repeated in the file',
    noname: 'With no name (left out)', skipped: 'Empty rows (left out)', due: 'Next due date already passed',
    // v227
    possible: 'Possible duplicates', site: 'Another location of a client in this file',
  };
  const PAGE = 50;
  function itemsFor(key) {
    const items = st.plan ? st.plan.items : [];
    if (key === 'shares') return items.filter((i) => i.status === 'possible' && i.shares);
    if (key === 'due') {
      const now = Date.now();
      return items.filter((i) => (i.status === 'new' || i.status === 'match' || i.status === 'possible') && rawDueOf(i) != null && rawDueOf(i) < now);
    }
    return items.filter((i) => i.status === key);
  }
  // The due date the file had, before the choice of which to bring.
  const rawDueOf = (item) => (item && typeof item.rawDue === 'number' ? item.rawDue : null);

  // v214 review: next-due dates that have already passed are chosen before
  // they come in. Thousands of long-lapsed dates from an old system made
  // Follow-ups and the Today banner say "1,992 customers overdue".
  const DUE_WORDS = {
    recent: 'Only the last 12 months and later (older ones left off)',
    all: 'All of them',
    none: 'None (the last service dates still come)',
  };
  function dueChoiceBox(k) {
    const box = el('div', 'import-due');
    box.id = 'contacts-import-due';
    box.appendChild(el('p', 'import-lead', `${plural(k.pastDue, 'client')} in this file ${k.pastDue === 1 ? 'has' : 'have'} a next due date that has already passed`
      + `${k.oldDue ? `, ${n(k.oldDue)} of them more than a year ago` : ''}. Imported clients with a due date are listed in Follow-ups under "Old system", `
      + 'for you to call when you choose. Nothing is sent to them.'));
    const lab = el('label', 'business-field import-due-field');
    lab.htmlFor = 'contacts-import-due-choice';
    lab.appendChild(el('span', 'business-label', 'Which next due dates to bring'));
    const sel = el('select', 'import-due-select');
    sel.id = 'contacts-import-due-choice';
    for (const key of CI.DUE_CHOICES) {
      const o = el('option', '', DUE_WORDS[key]);
      o.value = key;
      if (st.dueChoice === key) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', async () => {
      st.dueChoice = CI.DUE_CHOICES.includes(sel.value) ? sel.value : 'recent';
      st.plan = CI.plan(st.table, st.mapping, await DB.getClients(), planOpts());
      const y = window.scrollY;
      await draw();
      window.scrollTo(0, y);
    });
    lab.appendChild(sel);
    box.appendChild(lab);
    const kept = st.plan ? st.plan.counts.dueDropped : 0;
    if (kept) box.appendChild(el('p', 'import-hint', `${plural(kept, 'due date')} will be left off.`));
    return box;
  }
  function drawListing(box) {
    box.textContent = '';
    const key = st.listing;
    if (!key) return;
    const all = itemsFor(key);
    box.appendChild(el('h2', 'business-heading', `${LIST_WORDS[key]} (${n(all.length)})`));
    if (!all.length) { box.appendChild(el('p', 'import-hint', 'None.')); return; }
    const shown = Math.max(PAGE, st.listShown || 0);
    all.slice(0, shown).forEach((item) => box.appendChild(itemCard(item)));
    if (all.length > shown) {
      box.appendChild(button(`Show ${n(Math.min(PAGE, all.length - shown))} more (${n(all.length - shown)} left)`, 'btn-secondary full', () => {
        st.listShown = shown + PAGE;
        drawListing(box);
      }, 'contacts-import-list-more'));
    }
  }

  // v227: possible duplicates, each shown beside the client (or earlier
  // row) it might be, with the owner's choice. Tal, 13 Dec 2026: "show the
  // user that there is a duplicate or possible duplicate". The default is
  // "Different client": nothing is merged unless the owner chooses.
  const CHOICE_WORDS = {
    same: (who) => `Same client: add to ${who}`,
    new: () => 'Different client: add as new',
    skip: () => 'Skip this row',
  };
  function sideOf(title, c) {
    const side = el('div', 'import-possible-side');
    side.appendChild(el('div', 'import-possible-side-title', title));
    side.appendChild(el('div', 'import-possible-name', (c && c.name) || '(no name)'));
    for (const [label, v] of [['Phone', c && c.phone], ['Email', c && c.email], ['Address', c && c.address]]) {
      side.appendChild(el('div', 'import-row-line', `${label}: ${v ? String(v) : '(none)'}`));
    }
    return side;
  }
  function possibleCard(item, idx) {
    const p = item.possible;
    const card = el('div', 'import-row import-row-possible import-possible');
    card.dataset.key = item.choiceKey;
    card.dataset.line = String(item.line);
    const sides = el('div', 'import-possible-sides');
    sides.appendChild(sideOf(`In the file (row ${item.line})`, item.client));
    sides.appendChild(sideOf(p.line ? `Row ${p.line} of the file` : 'Already in Scope', p.with));
    card.appendChild(sides);
    const what = el('div', 'import-row-match import-possible-what', possibleWords(item));
    what.setAttribute('aria-live', 'polite');
    card.appendChild(what);
    const group = el('div', 'import-possible-choices');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', `What to do with row ${item.line}`);
    const who = p.line ? `${p.with.name || 'that row'} (row ${p.line})` : whoIs(p.with);
    for (const key of ['same', 'new', 'skip']) {
      const id = `contacts-import-possible-${idx}-${key}`;
      const lab = el('label', `import-possible-choice${item.choice === key ? ' active' : ''}`);
      lab.htmlFor = id;
      const radio = el('input');
      radio.type = 'radio';
      radio.id = id;
      radio.name = `contacts-import-possible-${idx}`;
      radio.value = key;
      radio.checked = item.choice === key;
      radio.dataset.choice = key;
      radio.addEventListener('change', () => { if (radio.checked) choose([item], key, id); });
      lab.append(radio, el('span', '', CHOICE_WORDS[key](who)));
      group.appendChild(lab);
    }
    card.appendChild(group);
    return card;
  }
  // The answer kept at once, then the preview worked out again (a row that
  // is "the same client" can change what later rows of the file do), and
  // the screen put back where it was with the same choice focused. A quick
  // second tap while that runs is kept too: it is never dropped, and the
  // preview is worked out once more after it.
  let redrawing = false;
  let redrawAgain = false;
  let focusAfter = '';
  async function choose(items, key, focusId) {
    if (st.running || st.step !== 'preview') return;
    for (const it of items) if (it && it.choiceKey) st.choices[it.choiceKey] = key;
    focusAfter = focusId || '';
    if (redrawing) { redrawAgain = true; return; }
    redrawing = true;
    try {
      // v227 (review R1-2): a burst of taps (or a bulk button after a tap)
      // is worked out once, and the client list read for the preview is
      // reused for half a minute rather than read again on every tap. The
      // import itself still reads the clients fresh (importNow).
      await sleep(120);
      do {
        redrawAgain = false;
        if (!choiceClients || Date.now() - choiceClients.at > 30000) {
          // eslint-disable-next-line no-await-in-loop
          choiceClients = { at: Date.now(), list: await DB.getClients() };
        }
        st.plan = CI.plan(st.table, st.mapping, choiceClients.list, planOpts());
        if (st.step !== 'preview') return;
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
  function possibleBox(p) {
    const all = p.items.filter((i) => i.status === 'possible');
    const box = el('section', 'import-possibles');
    box.id = 'contacts-import-possibles';
    box.appendChild(el('h2', 'business-heading', `Possible duplicates: you decide (${n(all.length)})`));
    box.appendChild(el('p', 'import-lead', 'These rows might be someone already in Scope, or an earlier row of this file. '
      + 'Scope cannot be sure, so it asks. Each is added as a new client unless you choose "Same client". '
      + 'Same client only fills their empty details and adds the address as a location: nothing they have is changed.'));
    const k = p.counts;
    box.appendChild(el('p', 'import-hint', `Same client: ${n(k.possibleSame)} · Different: ${n(k.possibleNew)} · Skipped: ${n(k.possibleSkip)}`));
    const bulk = el('div', 'import-possible-bulk');
    bulk.appendChild(button('All same client', 'btn-secondary', () => choose(all, 'same', 'contacts-import-possible-all-same'), 'contacts-import-possible-all-same'));
    bulk.appendChild(button('All different', 'btn-secondary', () => choose(all, 'new', 'contacts-import-possible-all-new'), 'contacts-import-possible-all-new'));
    box.appendChild(bulk);
    const list = el('div', 'import-rows');
    list.id = 'contacts-import-possible-list';
    const shown = Math.max(PAGE, st.possibleShown || 0);
    all.slice(0, shown).forEach((item, i) => list.appendChild(possibleCard(item, i)));
    box.appendChild(list);
    if (all.length > shown) {
      box.appendChild(button(`Show ${n(Math.min(PAGE, all.length - shown))} more (${n(all.length - shown)} left)`, 'btn-secondary full', async () => {
        st.possibleShown = shown + PAGE;
        const y = window.scrollY;
        await draw();
        window.scrollTo(0, y);
      }, 'contacts-import-possible-more'));
    }
    return box;
  }

  async function drawPreview() {
    const p = st.plan;
    const k = p.counts;
    body.appendChild(el('p', 'import-file-line', `${st.fileName} · ${plural(k.rows, 'row')}`));
    const grid = el('div', 'import-counts');
    grid.id = 'contacts-import-counts';
    const listing = el('div', 'import-rows import-listing');
    listing.id = 'contacts-import-list';
    const tile = (key, num, label) => {
      // A button: tapping it lists its rows (v214 review).
      const t = el('button', `import-count import-count-${key}${st.listing === key ? ' active' : ''}`);
      t.type = 'button';
      t.dataset.count = key;
      t.setAttribute('aria-pressed', String(st.listing === key));
      t.setAttribute('aria-controls', 'contacts-import-list');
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
    tile('new', k.new, k.new === 1 ? 'new client' : 'new clients');
    // v227: and how many of them gain a location.
    const matchSites = p.items.filter((i) => i.status === 'match' && i.site).length;
    const matchBits = [];
    if (k.fill) matchBits.push(`${n(k.fill)} ${k.fill === 1 ? 'gets' : 'get'} empty details filled`);
    if (matchSites) matchBits.push(`${n(matchSites)} ${matchSites === 1 ? 'gets' : 'get'} a new location`);
    tile('match', k.match, matchBits.length ? `already in Scope (${matchBits.join(', ')})` : 'already in Scope');
    // v227: rows that might be someone already here: the owner decides.
    if (k.possible) tile('possible', k.possible, `possible ${k.possible === 1 ? 'duplicate' : 'duplicates'} (you decide)`);
    if (k.site) tile('site', k.site, `${k.site === 1 ? 'is another location' : 'are other locations'} of a client in this file`);
    tile('repeat', k.repeat, 'repeated in the file');
    tile('noname', k.noname, 'with no name (left out)');
    tile('skipped', k.skipped, k.skipped === 1 ? 'empty row (left out)' : 'empty rows (left out)');
    if (k.pastDue) tile('due', k.pastDue, `${k.pastDue === 1 ? 'has' : 'have'} a next due date already passed`);
    body.appendChild(grid);
    body.appendChild(el('p', 'import-hint', 'Tap a count to see its rows.'));
    body.appendChild(safeLine());
    if (k.pastDue) body.appendChild(dueChoiceBox(k));
    const probs = [];
    if (k.refClash) probs.push(`${plural(k.refClash, 'row has', 'rows have')} the same number in the old system as a row with a different name, so that column may not be each client's own number. Those rows are added as their own clients. Check the column chosen as "Their number in the old system".`);
    if (p.problems.phone) probs.push(`${plural(p.problems.phone, 'row has a phone number', 'rows have phone numbers')} Excel turned into a number like 4.1E+08. Those numbers are left out: the last digits are lost.`);
    if (p.problems.date) probs.push(`${plural(p.problems.date, 'date')} could not be read and ${p.problems.date === 1 ? 'is' : 'are'} left out.`);
    if (p.problems.email) probs.push(`${plural(p.problems.email, 'row has an email', 'rows have emails')} that ${p.problems.email === 1 ? 'does' : 'do'} not look like one. It is kept in the notes instead.`);
    for (const t of probs) body.appendChild(el('p', 'import-warn', t));
    const note = await extrasNote();
    if (note) body.appendChild(note);

    if (k.possible) body.appendChild(possibleBox(p));

    body.appendChild(el('h2', 'business-heading', 'The first rows, as they will be saved'));
    const first = el('div', 'import-rows');
    first.id = 'contacts-import-rows';
    p.items.slice(0, 8).forEach((item) => first.appendChild(itemCard(item)));
    body.appendChild(first);
    const matched = p.items.filter((i) => i.status === 'match');
    if (matched.length) {
      body.appendChild(el('h2', 'business-heading', 'Already in Scope'));
      const box = el('div', 'import-rows');
      box.id = 'contacts-import-matches';
      matched.slice(0, 20).forEach((item) => box.appendChild(itemCard(item)));
      if (matched.length > 20) box.appendChild(el('p', 'import-hint', `And ${plural(matched.length - 20, 'more')}: tap "already in Scope" above to see them all.`));
      body.appendChild(box);
    }
    body.appendChild(listing);
    drawListing(listing);
    const bar = el('div', 'import-actions');
    // v227: new clients include possible duplicates the owner leaves as
    // "Different client"; work on clients already here includes locations.
    const touch = k.existingWork;
    let label = 'Nothing to import';
    if (k.makes) label = `Import ${plural(k.makes, 'client')}`;
    else if (touch && k.sitesExisting) label = `Add the new details to ${plural(touch, 'client')}`;
    else if (touch) label = `Add the missing details to ${plural(touch, 'client')}`;
    // v228 (v227 gap): "Same client" rows with nothing new still need saving,
    // or the same file chosen again asks about them again.
    else if (k.refOnly) label = `Remember ${plural(k.refOnly, 'row')} as the same client`;
    const go = button(label, 'btn-primary full', runImport, 'contacts-import-go');
    go.disabled = !k.makes && !touch && !k.refOnly;
    bar.appendChild(go);
    bar.appendChild(button('Back to the columns', 'btn-secondary full', () => goTo('columns'), 'contacts-import-back-cols'));
    body.appendChild(bar);
  }

  // ---------- saving ----------
  function drawProgress() {
    const r = st.result || { done: 0, total: 0 };
    body.appendChild(el('p', 'import-lead', 'Saving your clients. Keep Scope open until it finishes.'));
    const bar = el('div', 'import-bar');
    bar.id = 'contacts-import-bar';
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(r.total || 0));
    bar.setAttribute('aria-valuenow', String(r.done || 0));
    const fill = el('span', 'import-bar-fill');
    fill.style.width = `${r.total ? Math.round((r.done / r.total) * 100) : 0}%`;
    bar.appendChild(fill);
    body.appendChild(bar);
    const words = el('p', 'import-progress-words', `${n(r.done)} of ${n(r.total)} saved`);
    words.id = 'contacts-import-progress-words';
    words.setAttribute('aria-live', 'polite');
    body.appendChild(words);
    body.appendChild(safeLine());
    body.appendChild(button('Stop', 'btn-secondary full', () => { st.stop = true; const b = document.getElementById('contacts-import-stop'); if (b) { b.disabled = true; b.textContent = 'Stopping after this batch…'; } }, 'contacts-import-stop'));
  }

  function showProgress() {
    const r = st.result;
    const bar = document.getElementById('contacts-import-bar');
    const words = document.getElementById('contacts-import-progress-words');
    if (bar) {
      bar.setAttribute('aria-valuemax', String(r.total));
      bar.setAttribute('aria-valuenow', String(r.done));
      bar.firstChild.style.width = `${r.total ? Math.round((r.done / r.total) * 100) : 0}%`;
    }
    if (words) words.textContent = `${n(r.done)} of ${n(r.total)} saved`;
  }

  // v214 review: one import at a time in this browser, across its tabs and
  // windows (two tabs importing the same file at once made thousands of
  // doubles). Older browsers without locks still have the re-check before
  // every batch below.
  async function runImport() {
    if (st.running) return;
    if (!canImport()) { toast('Only the business owner can import contacts.'); return; }
    st.running = true;
    const locks = typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function' ? navigator.locks : null;
    if (!locks) { await importNow(); return; }
    let ran = false;
    try {
      await locks.request('scope-contact-import', { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        ran = true;
        await importNow();
      });
    } catch (e) {
      if (!ran) { await importNow(); return; }
    }
    if (!ran) {
      st.running = false;
      toast('An import is already running in another Scope tab or window. Let it finish, then choose the file again here: nobody is added twice.');
    }
  }

  // v214 review: a stopped import of the same file carries on as the same
  // import, so one "Undo this import" undoes all of it.
  function continuingBatch(rows) {
    const memory = readMemory();
    let best = null;
    for (const [id, m] of Object.entries(memory)) {
      if (!m || !m.stopped || m.undoneAt || m.fileName !== st.fileName || m.rows !== rows) continue;
      if (!CI.batchTime(id) || Date.now() - (m.at || 0) > 7 * 86400000) continue;
      if (!best || (m.at || 0) > (best.at || 0)) best = { id, at: m.at || 0 };
    }
    return best ? best.id : '';
  }

  // What happened to each batch's trip to the cloud, so nothing is lost
  // without a word (v214 review: refused and slow ones were dropped).
  function tally(sent, count) {
    const r = st.result;
    if (!sent || !count) return;
    if (sent.offline) r.offline = true;
    else if (sent.slow) r.slow += count;
    else if (typeof sent.failed === 'number' && sent.failed > 0) r.notSent += sent.failed;
    else if (sent.error) r.notSent += count;
  }

  async function importNow() {
    st.running = true;
    st.stop = false;
    try {
      // Worked out again against the list as it is now, so a second tap, or
      // a sync since the preview, can never add a client twice.
      const fresh = CI.plan(st.table, st.mapping, await DB.getClients(), planOpts());
      st.plan = fresh;
      // v227: new clients include possible duplicates left as "Different
      // client"; work on clients already in Scope includes the locations a
      // row adds and the rows the owner said are the same client.
      const newOnes = fresh.items.filter((i) => i.into && i.into.line === i.line);
      // v228 (v227 gap): and a "Same client" row that only leaves its ref on
      // the client (`keepRef`), so the same file again is a sure match.
      const filling = fresh.items.filter((i) => i.into && i.into.client && (i.fills.length || i.site || i.keepRef));
      const extras = CI.extrasForNew(fresh);
      const carried = continuingBatch(fresh.counts.rows);
      const batchId = carried || CI.newBatchId();
      const startedAt = carried ? (readMemory()[carried].at || Date.now()) : Date.now();
      const before = carried ? (readMemory()[carried] || {}) : {};
      st.result = {
        batchId, total: newOnes.length + filling.length, done: 0, made: 0, filled: 0, stopped: false, offline: false, startedAt,
        slow: 0, notSent: 0, addedMeanwhile: 0, carried: !!carried, sitesAdded: 0, sitesNew: 0, refsKept: 0,
      };
      const memo = () => ({
        fileName: st.fileName, at: startedAt, rows: fresh.counts.rows,
        made: (before.made || 0) + st.result.made, filled: (before.filled || 0) + st.result.filled,
        sitesAdded: (before.sitesAdded || 0) + st.result.sitesAdded,
        // v226 (CODEA-1): when this import last saved its clients; a change
        // after this is the office's, and Undo keeps that client.
        savedUntil: Date.now(),
      });
      await goTo('progress');
      const S = window.Sync;
      const fieldsOnly = !!(S && typeof S.pushClientFills === 'function');

      // Empty details filled on clients already here first (only what is
      // empty, read fresh, never a field that has a value).
      for (let i = 0; i < filling.length && !st.stop; i += BATCH) {
        const chunk = filling.slice(i, i + BATCH);
        // Two rows can match the same client (one by email, one by phone):
        // the second builds on the first's fills, never on the old copy.
        // v227: and on its locations, so an address is added once, tagged
        // with this import so Undo can take it off again.
        const byId = new Map();
        for (const item of chunk) {
          const cid = item.into.client.id;
          const had = byId.get(cid);
          // eslint-disable-next-line no-await-in-loop
          const now = had ? had.record : await DB.getClient(cid);
          if (!now) continue;
          const got = CI.applyRow(now, item, batchId);
          if (!got.fields.length) continue;
          byId.set(now.id, { record: got.client, fields: Array.from(new Set([...(had ? had.fields : []), ...got.fields])), sites: (had ? had.sites : 0) + got.sites });
        }
        const list = Array.from(byId.values());
        // v214 review: the filled fields alone go to the cloud, never this
        // device's whole copy (another device's newer notes were overwritten).
        // eslint-disable-next-line no-await-in-loop
        const { saved, pushed } = await DB.saveClientsBatch(list.map((x) => x.record), { push: !fieldsOnly });
        const savedById = new Map(saved.map((c) => [c.id, c]));
        const going = fieldsOnly
          ? Promise.resolve(S.pushClientFills(list.map((x) => ({ client: savedById.get(x.record.id) || x.record, fields: x.fields, sitesBatch: batchId })))).catch((e) => ({ ok: false, error: e }))
          : pushed;
        // eslint-disable-next-line no-await-in-loop
        const sent = await Promise.race([going, sleep(15000).then(() => ({ ok: false, slow: true }))]);
        tally(sent, list.length);
        // v228: a kept ref is bookkeeping, not a detail filled.
        st.result.filled += list.filter((x) => x.fields.some((f) => f !== 'sites' && f !== 'importRef')).length;
        st.result.refsKept += list.filter((x) => x.fields.includes('importRef')).length;
        st.result.sitesAdded += list.reduce((t, x) => t + x.sites, 0);
        st.result.done += chunk.length;
        showProgress();
        // eslint-disable-next-line no-await-in-loop
        await sleep(0);
      }
      for (let i = 0; i < newOnes.length && !st.stop; i += BATCH) {
        const chunk = newOnes.slice(i, i + BATCH);
        // v214 review: checked again against the clients as they are now:
        // another tab, window or device may have added some meanwhile.
        // eslint-disable-next-line no-await-in-loop
        const idx = CI.scopeIndex(await DB.getClients());
        const still = chunk.filter((item) => !CI.nowInScope(idx, item.client));
        st.result.addedMeanwhile += chunk.length - still.length;
        // v227: each new client with the other addresses of the same person
        // in the file as its locations, and what a row the owner said is
        // the same client brings.
        const records = still.map((item) => {
          let rec = CI.newClient(item, batchId, DB.uid(), startedAt);
          for (const extra of extras.get(item.line) || []) {
            const got = CI.applyRow(rec, extra, batchId);
            rec = got.client;
            st.result.sitesNew += got.sites;
          }
          return rec;
        });
        // eslint-disable-next-line no-await-in-loop
        const { saved, pushed } = await DB.saveClientsBatch(records);
        // eslint-disable-next-line no-await-in-loop
        const sent = records.length ? await Promise.race([pushed, sleep(15000).then(() => ({ ok: false, slow: true }))]) : null;
        tally(sent, saved.length);
        st.result.made += saved.length;
        st.result.done += chunk.length;
        if (st.result.made) remember(batchId, { ...memo(), stopped: true });
        showProgress();
        // eslint-disable-next-line no-await-in-loop
        await sleep(0);
      }
      st.result.stopped = st.stop && st.result.done < st.result.total;
      if (st.result.made || st.result.filled || st.result.sitesAdded || carried) remember(batchId, { ...memo(), stopped: st.result.stopped });
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'contact import');
      st.result = Object.assign(st.result || {}, { failed: (e && e.message) || 'The import did not finish.' });
    } finally {
      st.running = false;
      // v214 review: "Stop the import?" still open over a finished import
      // did nothing when answered: it is closed.
      const q = st.stopAsk;
      st.stopAsk = null;
      if (q && q.parentNode && typeof q.__dismiss === 'function') { try { q.__dismiss(); } catch (e) { /* already gone */ } }
    }
    await goTo('done');
  }

  function drawDone() {
    const r = st.result || {};
    const h = el('h2', 'import-done-title', r.failed ? 'The import did not finish' : r.stopped ? 'Import stopped' : 'Import finished');
    h.id = 'contacts-import-done-title';
    body.appendChild(h);
    const lines = [];
    lines.push(`${plural(r.made || 0, 'new client')} added.`);
    if (r.filled) lines.push(`${plural(r.filled, 'client')} already in Scope had empty details filled. Nothing they had was changed.`);
    // v227
    if (r.sitesAdded) lines.push(`${plural(r.sitesAdded, 'location')} added to clients already in Scope.`);
    if (r.sitesNew) lines.push(`${plural(r.sitesNew, 'more location')} saved with the new clients (the same person at another address).`);
    // v228 (v227 gap)
    if (r.refsKept) lines.push(`Your "Same client" choice${r.refsKept === 1 ? ' is' : 's are'} saved for ${plural(r.refsKept, 'client')} already in Scope, so choosing this file again will not ask again.`);
    if (r.stopped) lines.push(`Stopped after ${n(r.done)} of ${n(r.total)}. Choose the same file again to bring in the rest: nobody is added twice.`);
    if (r.failed) lines.push(`${r.failed} What was saved is kept. Choose the same file again to carry on: nobody is added twice.`);
    if (r.carried) lines.push('This carried on the import of the same file that was stopped, so it counts as one import.');
    if (r.addedMeanwhile) lines.push(`${plural(r.addedMeanwhile, 'client was', 'clients were')} added meanwhile (in another tab or on another device), so ${r.addedMeanwhile === 1 ? 'it was' : 'they were'} not added again.`);
    lines.push('Nothing was sent to anyone, and no jobs or reminders were made.');
    if (r.offline) {
      lines.push(window.IS_DEMO ? 'This is the demo, so they stay on this device.'
        : 'Saved on this device. They go to Scope\'s cloud the next time it syncs.');
    }
    // v214 review: said, not dropped.
    if (r.slow) lines.push(`${plural(r.slow, 'client')} took too long to reach Scope's cloud. ${r.slow === 1 ? 'It is' : 'They are'} saved on this device and ${r.slow === 1 ? 'goes' : 'go'} up at the next sync.`);
    if (r.notSent) lines.push(`Scope's cloud did not take ${plural(r.notSent, 'client')} just now. ${r.notSent === 1 ? 'It is' : 'They are'} saved on this device, and Scope tries again at the next sync.`);
    const p = el('div', 'import-done-words');
    p.id = 'contacts-import-done-words';
    for (const t of lines) p.appendChild(el('p', '', t));
    body.appendChild(p);
    const bar = el('div', 'import-actions');
    bar.appendChild(button('Open Clients', 'btn-primary full', async () => { reset(); if (window.ClientsUI) await window.ClientsUI.open(); }, 'contacts-import-open-clients'));
    if (r.made || r.sitesAdded) bar.appendChild(button('Undo this import', 'btn-secondary full', () => undo(r.batchId), 'contacts-import-undo'));
    body.appendChild(bar);
  }

  // ---------- undo ----------
  // v214 review: with Scope's cloud, Undo needs signal and asks the cloud
  // first which of the import's clients have a job (booked on another
  // phone and maybe not on this device yet): those are kept. The cloud's
  // copies are removed BEFORE this device's, and only the clients really
  // gone there are removed here, so an undo can never be half done without
  // a word, or come back at the next sync. Their tombstones then go up in
  // batches, so every other device removes them too.
  const NEEDS_SIGNAL = 'Undo needs signal: it checks Scope\'s cloud first, so a client someone has booked a job for since is never removed. Try again when you are online.';
  let undoing = false;
  async function undo(batchId) {
    if (!canImport()) { toast('Only the business owner can undo an import.'); return false; }
    if (undoing) return false;
    undoing = true;
    try {
      const S = window.Sync;
      const cloud = !window.IS_DEMO && !!S && typeof S.deleteClientsRemote === 'function';
      if (cloud && typeof S.canReachServer === 'function' && !S.canReachServer()) { toast(NEEDS_SIGNAL); return false; }
      const [clients, jobs] = await Promise.all([DB.getClients(), DB.getJobs()]);
      let withJobsThere = [];
      if (cloud && typeof S.clientsWithJobsOnServer === 'function') {
        const mine = clients.filter((c) => c && c.importBatch === batchId).map((c) => c.id);
        const r = await S.clientsWithJobsOnServer(mine);
        if (r.offline) { toast(NEEDS_SIGNAL); return false; }
        if (!r.ok) { toast('Scope\'s cloud could not be checked just now, so nothing was removed. Try again in a moment.'); return false; }
        withJobsThere = Array.from(r.ids || []);
      }
      const u = CI.undoPlan(clients, jobs, batchId, withJobsThere, { savedUntil: Number((readMemory()[batchId] || {}).savedUntil) || 0 });
      const keepJobs = u.keepJobs || u.keep;
      const keepWorked = u.keepWorked || [];
      // v227: the locations this import added to clients already in Scope.
      const siteFixes = u.sites || [];
      const siteCount = siteFixes.reduce((t, x) => t + x.removed.length, 0);
      if (!u.remove.length && !siteCount) {
        toast(u.keep.length ? 'Every client from this import has a job, a call or a change since, so they are kept.' : 'Nothing from this import is left to remove.');
        return false;
      }
      // v226 (CODEA-1): clients worked on since (a call, a snooze, a change)
      // are kept, and the question says how many.
      let kept = keepJobs.length ? ` ${plural(keepJobs.length, 'client has', 'clients have')} a job since and ${keepJobs.length === 1 ? 'is' : 'are'} kept.` : '';
      if (keepWorked.length) kept += ` ${plural(keepWorked.length, 'client has', 'clients have')} a call, a snooze or a change since and ${keepWorked.length === 1 ? 'is' : 'are'} kept.`;
      const what = [];
      if (u.remove.length) what.push(`the ${plural(u.remove.length, 'client')} this import added that have no jobs`);
      if (siteCount) what.push(`the ${plural(siteCount, 'location')} it added to clients already in Scope`);
      const ok = await askConfirm(
        `Removes ${what.join(', and ')}.${kept} ${siteCount ? 'Their jobs are not touched, and the empty details it filled on them stay.' : 'Details it added to clients already in Scope stay.'} Nothing is sent to anyone.`,
        { title: 'Undo this import?', okLabel: u.remove.length ? `Remove ${plural(u.remove.length, 'client')}` : `Remove ${plural(siteCount, 'location')}`, danger: true },
      );
      if (!ok) return false;
      let ids = u.remove.map((c) => c.id);
      let notRemoved = 0;
      if (cloud && ids.length) {
        const r = await S.deleteClientsRemote(ids);
        if (r.offline) { toast(NEEDS_SIGNAL); return false; }
        ids = r.removed || [];
        notRemoved = (r.kept || []).length;
      }
      const gone = ids.length ? await DB.deleteClientsBatch(ids) : 0;
      if (cloud && ids.length && typeof S.pushTombstones === 'function') await S.pushTombstones('clients', ids);
      // v227: this import's locations come off clients already in Scope,
      // read fresh (a location added by hand since is kept), and only the
      // list of locations goes to the cloud.
      let sitesGone = 0;
      if (siteFixes.length) {
        const changed = [];
        for (const f of siteFixes) {
          const now = await DB.getClient(f.client.id);
          if (!now || !Array.isArray(now.sites)) continue;
          const left = now.sites.filter((x) => !(x && x.importBatch === batchId));
          if (left.length === now.sites.length) continue;
          sitesGone += now.sites.length - left.length;
          changed.push({ ...now, sites: left });
        }
        const fieldsOnly = !!(S && typeof S.pushClientFills === 'function');
        const { saved } = await DB.saveClientsBatch(changed, { push: !fieldsOnly });
        if (fieldsOnly && saved.length && !window.IS_DEMO) {
          await Promise.resolve(S.pushClientFills(saved.map((c) => ({ client: c, fields: ['sites'], sitesBatch: batchId, sitesUndo: true })))).catch(() => null);
        }
      }
      remember(batchId, { undoneAt: Date.now(), removed: gone, notRemoved, sitesRemoved: sitesGone });
      const sitesSaid = sitesGone ? ` ${plural(sitesGone, 'location')} taken off clients already in Scope.` : '';
      toast(notRemoved
        ? `${plural(gone, 'client')} removed.${sitesSaid} ${plural(notRemoved, 'client')} could not be removed from Scope's cloud just now and ${notRemoved === 1 ? 'is' : 'are'} kept. Try Undo again later.`
        : (!gone && sitesGone ? `${plural(sitesGone, 'location')} taken off clients already in Scope.` : `${plural(gone, 'client')} removed.${sitesSaid}`));
      reset();
      await draw();
      return true;
    } finally {
      undoing = false;
    }
  }

  // The screen is made as the app loads, as Follow-ups' is, so the PC bar
  // and the Back button see it like any other screen.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();

  window.ContactsImportUI = { open, canImport, undo, state: () => ({ step: st.step, running: st.running, plan: st.plan, result: st.result, mapping: st.mapping.slice(), fileName: st.fileName }) };
})();
