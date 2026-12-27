// ---------------------------------------------------------------------------
// quotes-ui.js - the Quotes screens (v230), over quotes.js.
//
// WHERE IT SHOWS
//   - More > Quotes (phone and PC): every quote, open ones first, and
//     "+ New quote".
//   - A quote: who and where, the lines (services at their price, products,
//     anything typed), GST worked out exactly as on an invoice, valid until,
//     notes and terms. Send (the same send sheet as reports and invoices; a
//     person presses Send), print or save as PDF, record an answer taken by
//     phone, copy, book the job once accepted.
//   - "Make a quote" on an enquiry, "+ New quote" on a client, "Quote extra
//     work" on a job, and "Make a quote instead" on New Job.
//   - "Quote accepted - book it" and quiet quotes: in Follow-ups (Quotes),
//     on the job list, and under Needs attention on a PC's Home.
// Nothing here sends anything by itself. The client's answer comes in from
// their own page (portal.html?q=, the client-portal function).
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const Q = () => window.Quotes;
  const I = () => window.Invoicing;
  const toast = (m) => window.Common.toast(m);
  const askConfirm = (m, o) => window.Common.askConfirm(m, o);
  const lower = (s) => String(s || '').trim().toLowerCase();
  const MEMO = '📝';
  const MAIL = '📧';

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
  // One tap at a time: a second tap while the first is still working does
  // nothing (a double-tap made two of everything).
  function once(fn) {
    let busy = false;
    return async function guarded(...args) {
      if (busy) return undefined;
      busy = true;
      const b = this && this.tagName === 'BUTTON' ? this : null;
      if (b) b.disabled = true;
      try { return await fn.apply(this, args); } finally { busy = false; if (b && b.isConnected) b.disabled = false; }
    };
  }
  const money = (c) => I().formatMoney(c);
  const shortDay = (iso) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return '';
    const d = new Date(`${iso}T00:00:00`);
    const same = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString('en-AU', same ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const whenDay = (ms) => (ms ? shortDay(I().toLocalISODate(new Date(ms))) : '');
  const isSub = () => !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());

  // ---------- What each quote says about itself ----------
  function totalOf(q) {
    const c = Q().lastSent(q);
    return Q().totals(c && !Q().changedSinceSent(q) ? { ...c, lineItems: c.lineItems || [] } : q).totalCents;
  }
  function stateLine(q) {
    const s = Q().statusOf(q);
    const c = Q().lastSent(q);
    const r = Q().responseOf(q);
    if (s === 'draft') return 'Not sent yet';
    if (s === 'booked') return `Booked${q.bookedAt ? ` ${whenDay(q.bookedAt)}` : ''}`;
    if (s === 'accepted') return `Accepted${r && r.name ? ` by ${r.name}` : ''}${r && r.at ? ` ${whenDay(r.at)}` : ''}`;
    if (s === 'declined') return `Declined${r && r.at ? ` ${whenDay(r.at)}` : ''}${r && r.reason ? `: ${r.reason}` : ''}`;
    if (s === 'expired') return `Ended ${shortDay(c && c.validUntil)} with no answer`;
    return `Sent ${whenDay(c && c.at)}${c && c.validUntil ? ` · valid until ${shortDay(c.validUntil)}` : ''}`;
  }

  // ---------- Counts (Home, Follow-ups, the job list) ----------
  let counted = { accepted: [], quiet: [] };
  async function visibleQuotes() {
    const [quotes, jobs] = await Promise.all([Q().all(), window.DB.getJobs().catch(() => [])]);
    return { quotes: Q().visible(quotes, jobs), jobs };
  }
  // Only the quotes this person may change (v230 review R1-1): booking one
  // marks it booked, and chasing one notes the chase, and the server takes
  // neither from someone else. A technician's view of the office's quote on
  // their job says the office books it.
  async function followUpItems(now) {
    if (isSub() || !Q()) return { accepted: [], quiet: [] };
    const { quotes } = await visibleQuotes();
    const w = Q().access();
    return Q().followUps(quotes.filter((q) => Q().mayEdit(q, w)), { now: Number.isFinite(now) ? now : Date.now() });
  }
  let countTicket = 0;
  let countRun = null;
  // A count overtaken by a newer one waits for the newer one's answer
  // rather than handing back the old figures (seen on GitHub's slower
  // browser, v231).
  function refreshCounts() {
    const ticket = ++countTicket;
    const run = (async () => {
      try {
        const got = await followUpItems();
        if (ticket !== countTicket) return countRun;
        counted = got;
        drawBanner();
        drawMoreBadge();
        document.dispatchEvent(new CustomEvent('scope-quotes-counts', { detail: counts() }));
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'quotes: counts');
      }
      return counted;
    })();
    countRun = run;
    return run;
  }
  const counts = () => ({ accepted: counted.accepted.length, quiet: counted.quiet.length });

  function drawMoreBadge() {
    const b = document.getElementById('quotes-more-badge');
    if (!b) return;
    const n = counted.accepted.length;
    b.textContent = String(n);
    b.classList.toggle('hidden', !n);
  }
  // On the job list (a phone's first screen): accepted quotes waiting to be
  // booked. Gone once each is booked.
  function drawBanner() {
    const host = document.querySelector('#view-joblist main.content');
    if (!host) return;
    let bar = document.getElementById('quotes-banner');
    const n = counted.accepted.length;
    if (!n || isSub()) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = make('div', 'card quotes-banner');
      bar.id = 'quotes-banner';
      bar.setAttribute('role', 'status');
      const text = make('div', 'quotes-banner-text');
      text.id = 'quotes-banner-text';
      const go = button('btn btn-primary', 'Book it', 'quotes-banner-btn');
      go.addEventListener('click', () => {
        if (counted.accepted.length === 1) openQuote(counted.accepted[0].quote.id);
        else if (window.FollowUpsUI) window.FollowUpsUI.open('quotes');
      });
      bar.append(text, go);
      const fu = document.getElementById('followups-banner');
      if (fu && fu.parentNode === host) fu.insertAdjacentElement('afterend', bar);
      else host.insertBefore(bar, host.firstChild);
    }
    document.getElementById('quotes-banner-text').textContent = n === 1
      ? `${MEMO} Quote accepted - book it: ${counted.accepted[0].quote.clientName || counted.accepted[0].quote.number}`
      : `${MEMO} ${n} quotes accepted - book them`;
  }

  // ---------- The list ----------
  const listView = () => document.getElementById('view-quotes');
  let filter = 'open';
  const FILTERS = [['open', 'Open'], ['draft', 'Drafts'], ['sent', 'Sent'], ['accepted', 'Accepted'], ['closed', 'Done']];
  const inFilter = (q, f) => {
    const s = Q().statusOf(q);
    if (f === 'open') return s === 'draft' || s === 'sent' || s === 'accepted' || s === 'expired';
    if (f === 'sent') return s === 'sent' || s === 'expired';
    if (f === 'closed') return s === 'booked' || s === 'declined';
    return s === f;
  };

  async function open(which) {
    const v = listView();
    if (!v) return;
    if (which) filter = which;
    if (!await leaveEditor()) return;
    current = null;
    if (window.hideAllAppViews) window.hideAllAppViews();
    v.classList.remove('hidden');
    window.scrollTo(0, 0);
    await renderList();
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  }

  async function renderList() {
    const host = document.getElementById('quotes-body');
    if (!host || !Q()) return;
    const { quotes } = await visibleQuotes();
    const w = Q().access();
    host.textContent = '';
    if (w.sub) {
      host.appendChild(make('p', 'business-note', Q().WHY_NOT.sub));
      return;
    }
    if (w.make) {
      const add = button('btn btn-primary full', '+ New quote', 'quotes-new-btn');
      add.addEventListener('click', once(() => newQuote({})));
      host.appendChild(add);
    } else {
      host.appendChild(make('p', 'business-note', Q().WHY_NOT.off));
    }
    if (window.Sync && window.Sync.quotesReady && window.Sync.quotesReady() === false) {
      host.appendChild(make('p', 'business-note quotes-device-note', 'Kept on this device until Scope’s server has its next update. Until then the client’s email asks them to reply, rather than tap Accept.'));
    }
    const chips = make('div', 'followups-tabs quotes-filters');
    chips.setAttribute('role', 'tablist');
    chips.id = 'quotes-filters';
    for (const [key, label] of FILTERS) {
      const n = quotes.filter((q) => inFilter(q, key)).length;
      const b = button(`status-filter-chip${filter === key ? ' active' : ''}`, `${label} (${n})`);
      b.dataset.filter = key;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(filter === key));
      b.addEventListener('click', () => { filter = key; renderList(); });
      chips.appendChild(b);
    }
    host.appendChild(chips);
    const shown = quotes.filter((q) => inFilter(q, filter));
    const order = { accepted: 0, expired: 1, sent: 2, draft: 3, booked: 4, declined: 5 };
    shown.sort((a, b) => (order[Q().statusOf(a)] - order[Q().statusOf(b)]) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
    if (!shown.length) {
      host.appendChild(make('p', 'empty-hint', {
        open: 'No open quotes. Tap "+ New quote", or make one from an enquiry, a client or a job.',
        draft: 'No drafts.',
        sent: 'Nothing sent and waiting for an answer.',
        accepted: 'Nothing accepted and waiting to be booked.',
        closed: 'No booked or declined quotes yet.',
      }[filter] || 'No quotes.'));
      return;
    }
    const ul = make('ul', 'quotes-list');
    ul.id = 'quotes-list';
    for (const q of shown) { const li = make('li'); li.appendChild(quoteRow(q)); ul.appendChild(li); }
    host.appendChild(ul);
  }

  function quoteRow(q, opts) {
    const s = Q().statusOf(q);
    const b = button(`quote-row quote-row-${s}`);
    b.dataset.quoteId = q.id;
    b.append(
      make('span', 'quote-row-name', `${q.clientName || 'No client yet'}`),
      make('span', 'quote-row-total', money(totalOf(q))),
      make('span', `quote-pill quote-pill-${s}`, Q().STATUS_WORDS[s]),
      make('span', 'quote-row-meta', [Q().numberLabel(q), q.propertyAddress, stateLine(q)].filter(Boolean).join(' · ')),
    );
    b.addEventListener('click', () => openQuote(q.id, opts && opts.back));
    return b;
  }

  // ---------- One quote ----------
  const editView = () => document.getElementById('view-quote');
  let current = null;        // the quote on screen (a copy, kept on Save / Back)
  let openedText = '';       // what it was when opened or last saved
  let isNew = false;         // not kept yet
  let backTo = null;         // where Back goes
  let readOnly = false;

  const snapshotOf = (q) => JSON.stringify({ ...q, updatedAt: 0 });
  const changed = () => !!current && !readOnly && snapshotOf(current) !== openedText;
  // Not kept yet, and nothing typed: empty, or just as it opened (filled in
  // from a job, a client or an enquiry, and left). Back keeps nothing and
  // takes no number (v230 review R2-3).
  const blankNew = () => isNew && (snapshotOf(current) === openedText || (!String(current.clientName || '').trim() && !String(current.clientEmail || '').trim()
    && !String(current.propertyAddress || '').trim() && !(current.lineItems || []).length && !String(current.notes || '').trim()));

  // Starts a quote. Not kept until Save, Send, or Back with something in it.
  async function newQuote(fields, opts) {
    const w = Q().access();
    const no = Q().whyNot(w);
    if (no) { toast(no); return null; }
    if (!await leaveEditor()) return null;
    current = Q().blank(fields || {});
    isNew = true;
    readOnly = false;
    openedText = snapshotOf(current);
    backTo = (opts && opts.back) || null;
    showEditor();
    return current;
  }
  // From the open enquiry: who, where, and the service they asked about.
  async function newFromLead(lead) {
    if (!lead) return null;
    const L = window.LeadsUI;
    const fresh = (L && L.saveOpen && L.openId && L.openId() === lead.id ? await L.saveOpen() : null) || lead;
    const C = window.Clients;
    const client = C && C.matchClient && window.DB.getClients ? C.matchClient(await window.DB.getClients(), { phone: fresh.phone, email: fresh.email }) : null;
    const lines = [];
    const service = serviceNamed(fresh.jobType);
    if (service) lines.push(Q().serviceLine(service));
    return newQuote({
      leadId: fresh.id, clientId: client ? client.id : null,
      clientName: fresh.name, clientEmail: fresh.email, clientPhone: fresh.phone,
      propertyAddress: fresh.address, lineItems: lines,
    }, { back: () => window.LeadsUI && window.LeadsUI.openLead(fresh.id) });
  }
  // An enquiry says what they want as a job type (or a service's name, or
  // id): its usual service, when the business still offers it.
  function serviceNamed(label) {
    const S = window.Services;
    const want = lower(label);
    if (!S || !want) return null;
    const list = S.list();
    const byName = list.find((s) => lower(s.name) === want || s.id === want);
    if (byName) return byName;
    const form = want === 'pest_treatment' ? 'general_pest' : want === 'termite' ? 'timber_pest_inspection' : '';
    const id = form && S.defaultIdFor ? S.defaultIdFor(form) : '';
    return (id && list.find((s) => s.id === id)) || null;
  }
  async function newForClient(client) {
    if (!client) return null;
    return newQuote({
      clientId: client.id, clientName: client.name, clientEmail: client.email, clientPhone: client.phone,
      propertyAddress: (!client.contactType || client.contactType === 'owner') ? client.address : '',
    }, { back: () => window.ClientsUI && window.ClientsUI.openClient(client.id) });
  }
  async function newForJob(job) {
    if (!job) return null;
    const client = job.clientId ? await window.DB.getClient(job.clientId).catch(() => null) : null;
    return newQuote({
      fromJobId: job.id, clientId: client ? client.id : (job.clientId || null),
      clientName: job.name || (client && client.name), clientEmail: job.clientEmail || (client && client.email),
      clientPhone: job.clientPhone || (client && client.phone), propertyAddress: job.address,
    }, { back: () => window.showJobViewById && window.showJobViewById(job.id) });
  }

  async function openQuote(id, back) {
    const q = await Q().get(id);
    if (!q || q.removedAt) { toast('That quote is no longer here.'); return null; }
    const w = Q().access();
    const jobs = await window.DB.getJobs().catch(() => []);
    if (!Q().visible([q], jobs, w).length) { toast(w.sub ? Q().WHY_NOT.sub : 'That quote is someone else’s.'); return null; }
    if (!await leaveEditor()) return null;
    current = JSON.parse(JSON.stringify(q));
    isNew = false;
    readOnly = !Q().mayEdit(q, w) || Q().isLocked(q);
    openedText = snapshotOf(current);
    backTo = back || null;
    showEditor();
    return current;
  }
  // Back from a job opened from here (app.js JOB_RETURNS).
  async function reopen() {
    if (current && current.id && !isNew) return openQuote(current.id, backTo);
    return open();
  }

  function showEditor() {
    const v = editView();
    if (!v) return;
    if (window.hideAllAppViews) window.hideAllAppViews();
    v.classList.remove('hidden');
    window.scrollTo(0, 0);
    renderEditor();
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  }

  // Keeps what was changed (Back, opening something else). False when the
  // person chose to stay.
  async function leaveEditor() {
    const v = editView();
    if (!current || !v || v.classList.contains('hidden')) return true;
    if (blankNew()) { current = null; return true; }
    if (changed() || (isNew && !readOnly)) {
      const problem = savingProblem(current);
      if (problem) {
        const leave = await askConfirm(`${problem} What you typed will be lost.`, { title: 'Leave without saving?', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true });
        return !!leave;
      }
      await store();
      toast(`Quote ${current.number || ''} saved`.replace('  ', ' '));
    }
    return true;
  }

  function savingProblem(q) {
    for (const l of q.lineItems || []) {
      if (!String(l.description || '').trim()) return 'A line has no description.';
    }
    if (q.validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(q.validUntil)) return 'The valid-until date is not a date.';
    return '';
  }

  // Kept, numbered when it can be, and the screen told.
  async function store() {
    if (!current) return null;
    const stored = isNew ? null : await Q().get(current.id);
    // What came in meanwhile (the client's answer, a copy sent from another
    // phone, a booking, a chase) is the stored copy's, never the screen's.
    const base = stored ? {
      ...current,
      clientResponse: stored.clientResponse, officeResponse: stored.officeResponse, sentCopies: stored.sentCopies,
      bookedJobId: stored.bookedJobId, bookedAt: stored.bookedAt, chase: stored.chase,
      linkToken: stored.linkToken || current.linkToken, linkExpiresAt: stored.linkExpiresAt || current.linkExpiresAt,
      number: stored.number || current.number,
    } : current;
    let saved = await Q().save(base);
    isNew = false;
    if (!saved.number) {
      try { saved = await Q().numberQuote(saved); } catch (e) { /* numbered when it is sent */ }
    }
    current = JSON.parse(JSON.stringify(saved));
    openedText = snapshotOf(current);
    refreshCounts();
    return saved;
  }

  async function back() {
    if (!await leaveEditor()) return;
    const go = backTo;
    current = null;
    backTo = null;
    if (go) await go(); else await open();
  }

  // ---------- Drawing the quote ----------
  function renderEditor() {
    const host = document.getElementById('quote-body');
    if (!host || !current) return;
    const q = current;
    const s = Q().statusOf(q);
    document.getElementById('quote-subtitle').textContent = `${Q().numberLabel(q)} · ${Q().STATUS_WORDS[s]}`;
    host.textContent = '';
    host.appendChild(statusCard(q, s));
    host.appendChild(clientCard(q));
    host.appendChild(make('h2', 'invoice-section-heading', 'What it is for'));
    const lines = make('div', 'invoice-lines');
    lines.id = 'quote-lines';
    host.appendChild(lines);
    drawLines();
    if (!readOnly) {
      const adds = make('div', 'quote-add-row');
      const addService = button('btn btn-outline', '+ Add a service', 'quote-add-service');
      addService.addEventListener('click', () => { if (roomForLine()) pickService(); });
      const addProduct = button('btn btn-outline', '+ Add a product', 'quote-add-product');
      addProduct.addEventListener('click', () => { if (roomForLine()) pickProduct(); });
      const addLine = button('btn btn-outline', '+ Add line', 'quote-add-line');
      addLine.addEventListener('click', () => {
        if (!roomForLine()) return;
        current.lineItems.push(Q().cleanLine({ description: '', quantity: 1, unitAmountCents: 0 }));
        drawLines();
        drawTotals();
        const boxes = document.querySelectorAll('#quote-lines .quote-desc');
        if (boxes.length) boxes[boxes.length - 1].focus();
      });
      adds.append(addService, addProduct, addLine);
      host.appendChild(adds);
    }
    host.appendChild(totalsCard(q));
    host.appendChild(termsCard(q));
    host.appendChild(actionsBlock(q, s));
    drawTotals();
  }

  // A quote holds up to Quotes.MAX_LINES lines, the same everywhere (v230
  // review R3-2: a copy used to drop the ones past it without a word).
  function roomForLine() {
    if (!current) return false;
    if ((current.lineItems || []).length < Q().MAX_LINES) return true;
    toast(`A quote holds up to ${Q().MAX_LINES} lines. Put more on one line, or make a second quote.`);
    return false;
  }

  function statusCard(q, s) {
    const card = make('div', `card quote-status quote-status-${s}`);
    card.id = 'quote-status';
    card.appendChild(make('p', 'quote-status-line', isNew ? 'New quote, not kept yet' : stateLine(q)));
    const r = Q().responseOf(q);
    if (r && r.source === 'office' && r.byEmail) card.appendChild(make('p', 'quote-status-sub', `Recorded by ${window.Org && window.Org.nameFor ? window.Org.nameFor(r.byEmail) : r.byEmail}, from a phone call or message.`));
    if (r && r.source === 'client') card.appendChild(make('p', 'quote-status-sub', r.kind === 'accepted' ? `${r.name || 'The client'} typed their name to accept it, on the link in their email.` : 'Answered on the link in their email.'));
    if (Q().changedSinceSent(q) && s !== 'draft') {
      const c = Q().lastSent(q);
      card.appendChild(make('p', 'quote-status-warn', `Changed since you sent it. The client still sees the copy sent ${whenDay(c && c.at)}. Send it again to send the changes.`));
    }
    if (Q().revisionOf(q) > 1) card.appendChild(make('p', 'quote-status-sub', `Sent ${Q().revisionOf(q)} times; the client sees the latest.`));
    if (readOnly && (s === 'accepted' || s === 'booked')) card.appendChild(make('p', 'quote-status-sub', 'An accepted quote can’t be changed. Copy it to make a new one.'));
    else if (readOnly) card.appendChild(make('p', 'quote-status-sub', Q().whyNot() || 'Only the person who made it, or the owner, can change it.'));
    const row = make('div', 'quote-status-actions');
    if (s === 'accepted' && Q().mayEdit(q) && !isSub()) {
      const b = button('btn btn-primary', 'Book the job', 'quote-book-btn');
      b.addEventListener('click', once(() => book(q.id)));
      row.appendChild(b);
    } else if (s === 'accepted') {
      card.appendChild(make('p', 'quote-status-sub', 'The office books the job from it.'));
    }
    if (s === 'booked') {
      const b = button('btn btn-primary', 'Open the job', 'quote-open-job-btn');
      b.addEventListener('click', () => { if (window.showJobViewById) window.showJobViewById(q.bookedJobId); });
      row.appendChild(b);
    }
    // A draft too (v230 review R2-2): a quote handed over printed, as a PDF
    // or read out on the phone is answered the same way.
    if ((s === 'sent' || s === 'expired' || (s === 'draft' && !isNew)) && Q().mayEdit(q)) {
      const b = button('btn btn-outline', 'Record an answer', 'quote-answer-btn');
      b.addEventListener('click', () => recordAnswer());
      row.appendChild(b);
      if (s === 'draft') card.appendChild(make('p', 'quote-status-sub', 'Gave it to them another way (printed, a PDF, by phone)? Record their answer.'));
    }
    if (row.children.length) card.appendChild(row);
    return card;
  }

  function field(card, label, input, hint) {
    const wrap = make('label', 'field-row');
    wrap.appendChild(make('span', 'field-label', label));
    wrap.appendChild(input);
    if (hint) wrap.appendChild(make('span', 'quote-hint', hint));
    card.appendChild(wrap);
    return wrap;
  }
  function textBox(id, value, type, onInput, attrs) {
    const i = make('input');
    i.id = id;
    i.type = type || 'text';
    i.value = value || '';
    i.autocomplete = 'off';
    for (const [k, v] of Object.entries(attrs || {})) i.setAttribute(k, v);
    i.disabled = readOnly;
    i.addEventListener('input', () => { if (!readOnly && current) onInput(i.value); });
    return i;
  }

  function clientCard(q) {
    const card = make('div', 'card invoice-meta quote-client');
    const pickRow = make('div', 'quote-client-top');
    pickRow.appendChild(make('h2', 'quote-card-h', 'Quote for'));
    if (!readOnly) {
      const pick = button('btn btn-secondary quote-pick-client', q.clientId ? 'Change client' : 'Choose a client', 'quote-pick-client');
      pick.addEventListener('click', () => pickClient());
      pickRow.appendChild(pick);
    }
    card.appendChild(pickRow);
    field(card, 'Name', textBox('quote-client-name', q.clientName, 'text', (v) => { current.clientName = v.slice(0, 200); }, { maxlength: '200' }));
    field(card, 'Email', textBox('quote-client-email', q.clientEmail, 'email', (v) => { current.clientEmail = v.trim().slice(0, 320); }, { inputmode: 'email', autocapitalize: 'none', maxlength: '320' }));
    field(card, 'Phone', textBox('quote-client-phone', q.clientPhone, 'tel', (v) => { current.clientPhone = v.slice(0, 40); }, { inputmode: 'tel', maxlength: '40' }));
    const sites = make('div', 'quote-sites');
    sites.id = 'quote-sites';
    card.appendChild(sites);
    field(card, 'Property', textBox('quote-address', q.propertyAddress, 'text', (v) => { current.propertyAddress = v.slice(0, 300); current.siteId = ''; markSites(); }, { maxlength: '300' }));
    drawSites(sites);
    return card;
  }
  // v227 locations: the client's places, one tap each.
  async function drawSites(box) {
    const q = current;
    if (readOnly || !q || !q.clientId || !window.Clients || !window.Clients.sitesOf) return;
    const client = await window.DB.getClient(q.clientId).catch(() => null);
    if (!client || current !== q || !box.isConnected) return;
    box.textContent = '';
    const places = [];
    if (client.address) places.push({ id: '', address: client.address, label: 'Main address' });
    for (const s of window.Clients.sitesOf(client) || []) places.push({ id: s.id, address: s.address, label: s.label || s.address });
    if (places.length < 2) return;
    box.appendChild(make('span', 'field-label', 'Which place'));
    const row = make('div', 'quote-site-chips');
    for (const p of places) {
      const b = button('status-filter-chip quote-site-chip', p.label);
      b.dataset.siteId = p.id;
      b.dataset.address = p.address;
      b.title = p.address;
      b.addEventListener('click', () => {
        current.siteId = p.id;
        current.propertyAddress = p.address;
        const input = document.getElementById('quote-address');
        if (input) input.value = p.address;
        markSites();
      });
      row.appendChild(b);
    }
    box.appendChild(row);
    markSites();
  }
  function markSites() {
    document.querySelectorAll('#quote-sites .quote-site-chip').forEach((b) => {
      const on = !!current && lower(b.dataset.address) === lower(current.propertyAddress);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function parseQty(text) {
    let t = String(text == null ? '' : text).trim();
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
    else if (/^-?\d*,\d+$/.test(t)) t = t.replace(',', '.');
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }

  function drawLines() {
    const wrap = document.getElementById('quote-lines');
    if (!wrap || !current) return;
    wrap.textContent = '';
    if (!current.lineItems.length) wrap.appendChild(make('p', 'empty-hint', 'Nothing on it yet. Add a service, a product or a line.'));
    current.lineItems.forEach((line, idx) => {
      const card = make('div', `invoice-line quote-line quote-line-${line.kind || 'line'}`);
      const head = make('div', 'invoice-line-head');
      head.appendChild(make('span', '', line.kind === 'service' ? `Line ${idx + 1} · service` : line.kind === 'product' ? `Line ${idx + 1} · product` : `Line ${idx + 1}`));
      if (!readOnly) {
        const rm = button('product-card-remove', '✕ Remove');
        rm.setAttribute('aria-label', `Remove line ${idx + 1}`);
        rm.addEventListener('click', () => {
          current.lineItems.splice(idx, 1);
          drawLines();
          drawTotals();
          // The next line slides up under the finger: the second tap of a
          // double tap must not take it too (v230 review R2-1).
          if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        });
        head.appendChild(rm);
      }
      card.appendChild(head);
      const descRow = make('label', 'product-card-field');
      descRow.appendChild(make('span', '', 'Description'));
      const desc = make('input', 'quote-desc');
      desc.type = 'text';
      desc.maxLength = 300;
      desc.value = line.description || '';
      desc.disabled = readOnly;
      desc.addEventListener('input', () => { if (!readOnly) line.description = desc.value; });
      descRow.appendChild(desc);
      card.appendChild(descRow);
      const nums = make('div', 'row gap');
      const qtyWrap = make('label', 'product-card-field flex1');
      qtyWrap.appendChild(make('span', '', 'Qty'));
      const qty = make('input', 'invoice-qty quote-qty');
      qty.type = 'text';
      qty.inputMode = 'decimal';
      qty.value = String(line.quantity);
      qty.disabled = readOnly;
      let before = line.quantity;
      qty.addEventListener('focus', () => { before = line.quantity; });
      qty.addEventListener('input', () => {
        if (readOnly) return;
        const n = parseQty(qty.value);
        line.quantity = n === null ? before : Math.min(I().MAX_QUANTITY, Math.max(0, n));
        showTotal();
        drawTotals();
      });
      qty.addEventListener('blur', () => {
        if (readOnly) return;
        const n = parseQty(qty.value.trim());
        if (n === null) { line.quantity = before; toast(`The quantity has to be a number, so it is back to ${before}.`); }
        else if (n < 0) toast('A quantity cannot be below 0. For money off, use a negative price.');
        qty.value = String(line.quantity);
        showTotal();
        drawTotals();
      });
      qtyWrap.appendChild(qty);
      const amtWrap = make('label', 'product-card-field flex1');
      amtWrap.appendChild(make('span', '', 'Unit price (ex GST)'));
      const amt = make('input', 'quote-price');
      amt.type = 'text';
      amt.inputMode = 'decimal';
      amt.placeholder = '0.00';
      amt.value = line.unitAmountCents ? (line.unitAmountCents / 100).toFixed(2) : '';
      amt.disabled = readOnly;
      amt.addEventListener('input', () => { if (readOnly) return; line.unitAmountCents = I().centsFromInput(amt.value); showTotal(); drawTotals(); });
      amt.addEventListener('blur', () => {
        if (readOnly) return;
        const typed = amt.value.trim();
        const plain = I().plainMoney ? I().plainMoney(typed) : typed.replace(/[$,\s]/g, '');
        const readable = plain != null && /^-?(\d+\.?\d*|\.\d+)$/.test(plain);
        if (typed && !readable) toast(`"${typed.slice(0, 20)}" is not a price, so the line is $0.00.${typed.includes(',') ? ' Use a full stop for cents, like 12.50.' : ''}`);
        amt.value = line.unitAmountCents ? (line.unitAmountCents / 100).toFixed(2) : '';
      });
      amtWrap.appendChild(amt);
      nums.append(qtyWrap, amtWrap);
      card.appendChild(nums);
      const ex = make('label', 'checkbox-chip');
      const exBox = make('input');
      exBox.type = 'checkbox';
      exBox.className = 'quote-gst-free';
      exBox.checked = !!line.taxExempt;
      exBox.disabled = readOnly;
      exBox.addEventListener('change', () => { if (readOnly) { exBox.checked = !!line.taxExempt; return; } line.taxExempt = exBox.checked; drawTotals(); });
      ex.append(exBox, document.createTextNode('GST-free line'));
      card.appendChild(ex);
      if (line.kind === 'product') card.appendChild(make('p', 'invoice-plan-note', 'For the client to read. Stock only changes when a product is used on a job.'));
      const total = make('div', 'invoice-line-total');
      function showTotal() { total.textContent = money(I().lineSubtotalCents(line)); }
      showTotal();
      card.appendChild(total);
      wrap.appendChild(card);
    });
  }

  function totalsCard(q) {
    const card = make('div', 'card invoice-totals quote-totals');
    const row = (label, id, cls) => {
      const r = make('div', `invoice-total-row${cls ? ` ${cls}` : ''}`);
      const v = make('span', '', '$0.00');
      v.id = id;
      r.append(make('span', '', label), v);
      card.appendChild(r);
      return r;
    };
    row('Subtotal', 'quote-subtotal');
    const gstRow = row('GST (10%)', 'quote-gst-amount');
    gstRow.id = 'quote-gst-row';
    row('Total', 'quote-total', 'invoice-grand');
    const chip = make('label', 'checkbox-chip');
    const box = make('input');
    box.type = 'checkbox';
    box.id = 'quote-gst';
    box.checked = q.gstRegistered !== false;
    box.disabled = readOnly;
    box.addEventListener('change', () => {
      if (readOnly) { box.checked = current.gstRegistered !== false; return; }
      current.gstRegistered = box.checked;
      // The usual terms follow (they say GST is added); typed terms stay.
      if (Q().isDefaultTerms(current.terms)) {
        current.terms = Q().termsFor(box.checked);
        const t = document.getElementById('quote-terms');
        if (t) t.value = current.terms;
      }
      drawTotals();
    });
    chip.append(box, document.createTextNode('Add GST (registered for GST)'));
    card.appendChild(chip);
    return card;
  }
  function drawTotals() {
    if (!current) return;
    const t = Q().totals(current);
    const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
    set('quote-subtotal', money(t.subtotalCents));
    set('quote-gst-amount', money(t.gstCents));
    set('quote-total', money(t.totalCents));
    const g = document.getElementById('quote-gst-row');
    if (g) g.classList.toggle('hidden', !t.gstRegistered);
  }

  function termsCard(q) {
    const card = make('div', 'card quote-terms');
    const until = textBox('quote-valid-until', q.validUntil, 'date', (v) => { current.validUntil = v; });
    field(card, 'Valid until', until, `${Q().VALID_DAYS} days from the day it is made, to start. After that the client can’t accept it on the link.`);
    const area = (id, value, label, hint, set) => {
      const t = make('textarea', 'quote-textarea');
      t.id = id;
      t.rows = 3;
      t.maxLength = 4000;
      t.value = value || '';
      t.disabled = readOnly;
      t.addEventListener('input', () => { if (!readOnly && current) set(t.value); });
      const wrap = make('label', 'field-row');
      wrap.append(make('span', 'field-label', label), t);
      if (hint) wrap.appendChild(make('span', 'quote-hint', hint));
      card.appendChild(wrap);
    };
    area('quote-notes', q.notes, 'Notes for the client', 'What you found, and what the work covers.', (v) => { current.notes = v; });
    area('quote-terms', q.terms, 'Terms', '', (v) => { current.terms = v; });
    return card;
  }

  function actionsBlock(q, s) {
    const box = make('div', 'quote-actions');
    if (!readOnly) {
      const save = button('btn btn-secondary full', 'Save quote', 'quote-save-btn');
      save.addEventListener('click', once(async () => {
        const problem = savingProblem(current);
        if (problem) { toast(problem); return; }
        await store();
        toast(`Quote ${current.number || ''} saved`.replace('  ', ' '));
        renderEditor();
      }));
      box.appendChild(save);
      if (Q().access().make) {
        const resend = s !== 'draft';
        const send = button('btn btn-primary full', resend ? (Q().changedSinceSent(q) ? `${MAIL} Send the changes to the client` : `${MAIL} Send it again`) : `${MAIL} Send quote to client`, 'quote-send-btn');
        send.addEventListener('click', once(sendQuote));
        box.appendChild(send);
      }
    }
    const print = button('btn btn-outline full', 'Print or save as PDF', 'quote-print-btn2');
    print.addEventListener('click', () => printQuote());
    box.appendChild(print);
    if (!isNew && Q().access().make) {
      const copy = button('btn btn-outline full', 'Copy to a new quote', 'quote-copy-btn');
      copy.addEventListener('click', once(copyQuote));
      box.appendChild(copy);
    }
    if (!readOnly && !isNew && s === 'draft') {
      const rm = button('btn btn-secondary full quote-remove', 'Throw away this draft', 'quote-remove-btn');
      rm.addEventListener('click', once(removeDraft));
      box.appendChild(rm);
    }
    if (q.leadId && window.LeadsUI) {
      const lead = button('link-btn quote-lead-link', 'Open the enquiry', 'quote-open-lead');
      lead.addEventListener('click', once(async () => {
        if (!await leaveEditor()) return;
        current = null;
        window.LeadsUI.openLead(q.leadId);
      }));
      box.appendChild(lead);
    }
    return box;
  }

  // ---------- Sheets ----------
  function sheet(id, title) {
    const old = document.getElementById(id);
    if (old) old.remove();
    const panel = make('section', 'modal quote-panel');
    panel.id = id;
    const card = make('div', 'business-card quote-sheet');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    const h = make('h2', 'quote-sheet-title', title);
    h.id = `${id}-title`;
    h.tabIndex = -1;
    card.setAttribute('aria-labelledby', h.id);
    card.appendChild(h);
    panel.appendChild(card);
    panel.addEventListener('click', (e) => { if (e.target === panel) panel.remove(); });
    return { panel, card };
  }
  function shown(panel) {
    document.body.appendChild(panel);
    if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(panel);
    const h = panel.querySelector('h2');
    if (h) h.focus();
    return panel;
  }
  function closeRow(card, panel, id) {
    const c = button('btn btn-secondary full', 'Close', id);
    c.addEventListener('click', () => panel.remove());
    card.appendChild(c);
  }

  function pickList(card, items, onPick, emptyText) {
    const search = make('input', 'quote-search');
    search.type = 'search';
    search.placeholder = 'Search';
    search.setAttribute('aria-label', 'Search');
    const ul = make('ul', 'quote-pick-list');
    let picked = false;
    const draw = () => {
      ul.textContent = '';
      const t = lower(search.value);
      const hits = items.filter((i) => !t || lower(`${i.title} ${i.sub || ''}`).includes(t)).slice(0, 60);
      if (!hits.length) { ul.appendChild(make('li', 'empty-hint', emptyText)); return; }
      for (const i of hits) {
        const li = make('li');
        const b = button('quote-pick-row');
        b.dataset.key = i.key;
        b.append(make('span', 'quote-pick-title', i.title));
        if (i.right) b.append(make('span', 'quote-pick-right', i.right));
        if (i.sub) b.append(make('span', 'quote-pick-sub', i.sub));
        b.addEventListener('click', () => { if (picked) return; picked = true; onPick(i); });
        li.appendChild(b);
        ul.appendChild(li);
      }
    };
    search.addEventListener('input', draw);
    if (items.length > 8) card.appendChild(search);
    card.appendChild(ul);
    draw();
  }

  function pickService() {
    const S = window.Services;
    const list = S ? S.list() : [];
    const { panel, card } = sheet('quote-service-panel', 'Add a service');
    card.appendChild(make('p', 'business-hint', 'At the price set in Settings > Services. You can change it on the quote.'));
    pickList(card, list.map((s) => ({ key: s.id, title: s.name, right: Number.isInteger(s.priceCents) ? `${money(s.priceCents)} ex GST` : 'No price set', s })), (i) => {
      current.lineItems.push(Q().serviceLine(i.s));
      panel.remove();
      drawLines();
      drawTotals();
    }, 'No services match.');
    closeRow(card, panel, 'quote-service-close');
    shown(panel);
  }

  function pickProduct() {
    const St = window.Stock;
    const list = St && St.listForPicker ? St.listForPicker() : (window.PEST_PRODUCTS || []).map((p) => ({ key: lower(p.name), name: p.name, active: p.active || '' }));
    const { panel, card } = sheet('quote-product-panel', 'Add a product');
    card.appendChild(make('p', 'business-hint', 'So the client can see what will be used. Adding it here does not change your stock.'));
    pickList(card, list.map((p) => ({ key: p.key, title: p.name, sub: p.active || '', right: p.tracked && p.onHandText ? `${p.onHandText} on hand` : '', p })), (i) => {
      current.lineItems.push(Q().productLine(i.p));
      panel.remove();
      drawLines();
      drawTotals();
    }, 'No products match. Use "+ Add line" to type one.');
    closeRow(card, panel, 'quote-product-close');
    shown(panel);
  }

  async function pickClient() {
    const clients = (await window.DB.getClients().catch(() => [])).filter((c) => !c.archivedAt);
    const { panel, card } = sheet('quote-client-panel', 'Choose a client');
    pickList(card, clients.map((c) => ({ key: c.id, title: c.name || c.phone || c.email || 'Unnamed client', sub: [c.address, c.phone, c.email].filter(Boolean).join(' · '), c })), (i) => {
      const c = i.c;
      Object.assign(current, {
        clientId: c.id, clientName: c.name || '', clientEmail: c.email || '', clientPhone: c.phone || '',
        propertyAddress: (!c.contactType || c.contactType === 'owner') ? (c.address || current.propertyAddress) : current.propertyAddress,
        siteId: '',
      });
      panel.remove();
      renderEditor();
    }, clients.length ? 'No clients match.' : 'No clients yet. Type their details on the quote.');
    closeRow(card, panel, 'quote-client-close');
    shown(panel);
  }

  // An answer taken by phone or text: accepted, or declined with why. On a
  // draft (handed over printed, as a PDF, or read out by phone; v230 review
  // R2-2) a copy of the quote as it is now is kept with the answer, so what
  // was agreed is on record exactly as a sent quote's is.
  function recordAnswer() {
    if (!current) return;
    const draft = !Q().isSent(current);
    const { panel, card } = sheet('quote-answer-panel', 'What did they say?');
    card.appendChild(make('p', 'business-hint', draft
      ? 'For a quote you gave them another way: printed, a PDF, or by phone. A copy of the quote as it is now is kept with their answer.'
      : 'For an answer by phone, text or email. A client who taps Accept or Decline on their link is recorded by itself.'));
    let kind = '';
    const chips = make('div', 'quote-answer-chips');
    const name = make('input');
    name.id = 'quote-answer-name';
    name.type = 'text';
    name.maxLength = 120;
    name.value = current.clientName || '';
    const startName = name.value;
    const reason = make('input');
    reason.id = 'quote-answer-reason';
    reason.type = 'text';
    reason.maxLength = 500;
    reason.placeholder = 'Optional, like "too dear" or "went with someone else"';
    const reasonRow = make('label', 'field-row hidden');
    reasonRow.append(make('span', 'field-label', 'Why (optional)'), reason);
    for (const [k, label] of [['accepted', 'Accepted'], ['declined', 'Declined']]) {
      const b = button('status-filter-chip quote-answer-chip', label, `quote-answer-${k}`);
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => {
        kind = k;
        chips.querySelectorAll('button').forEach((x) => { const on = x === b; x.classList.toggle('active', on); x.setAttribute('aria-pressed', String(on)); });
        reasonRow.classList.toggle('hidden', k !== 'declined');
      });
      chips.appendChild(b);
    }
    card.appendChild(chips);
    const nameRow = make('label', 'field-row');
    nameRow.append(make('span', 'field-label', 'Who said so'), name);
    card.append(nameRow, reasonRow);
    const err = make('p', 'two-step-error hidden');
    err.id = 'quote-answer-error';
    err.setAttribute('role', 'alert');
    card.appendChild(err);
    const row = make('div', 'row gap quote-sheet-actions');
    const cancel = button('btn btn-secondary flex1', 'Cancel', 'quote-answer-cancel');
    // Back, Esc, Cancel and a tap beside the sheet ask first once something
    // was chosen or typed, as the stock sheets do (v230 review R2-7).
    const touched = () => !!kind || !!reason.value.trim() || name.value.trim() !== startName.trim();
    let asking = false;
    const leave = async () => {
      if (asking || !panel.isConnected) return;
      if (touched()) {
        asking = true;
        let ok = false;
        try {
          ok = await askConfirm('What you chose and typed will be lost.', { title: 'Leave without saving?', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true });
        } finally { asking = false; }
        if (!ok) return;
      }
      panel.remove();
    };
    cancel.addEventListener('click', leave);
    panel.addEventListener('click', (e) => { if (e.target === panel) { e.stopImmediatePropagation(); leave(); } }, true);
    const save = button('btn btn-primary flex1', 'Save', 'quote-answer-save');
    save.addEventListener('click', once(async () => {
      if (!kind) { err.textContent = 'Choose Accepted or Declined.'; err.classList.remove('hidden'); return; }
      if (draft) {
        // What is on screen is what they were given: kept first.
        const problem = savingProblem(current) || (!(current.lineItems || []).length ? 'Add what the quote is for first.' : '')
          || (Q().totals(current).totalCents <= 0 ? 'The total is $0.00 or less. Check the lines.' : '');
        if (problem) { err.textContent = problem; err.classList.remove('hidden'); return; }
        if (changed()) await store();
      }
      let stored = await Q().get(current.id);
      if (!stored) return;
      if (Q().responseOf(stored)) { panel.remove(); toast('It was answered meanwhile.'); current = null; await openQuote(stored.id, backTo); return; }
      if (!Q().isSent(stored)) {
        if (!stored.number) stored = await Q().numberQuote(stored).catch(() => stored);
        stored = Q().withSentCopy(stored, { to: [] });
      }
      const next = Q().withOfficeResponse(stored, { kind, name: name.value, reason: reason.value });
      const saved = await Q().save(next);
      await Q().applyToLead(saved).catch(() => null);
      panel.remove();
      toast(kind === 'accepted' ? 'Marked accepted. Book the job when you are ready.' : 'Marked declined.');
      current = null;
      await openQuote(saved.id, backTo);
      refreshCounts();
    }));
    row.append(cancel, save);
    card.appendChild(row);
    shown(panel);
  }

  // ---------- Copy, throw away, book ----------
  async function copyQuote() {
    if (!current) return;
    if (!await leaveEditor()) return;
    const source = (await Q().get(current.id)) || current;
    const goBack = backTo;
    current = Q().copyFrom(source);
    isNew = true;
    readOnly = false;
    openedText = snapshotOf(current);
    backTo = goBack;
    showEditor();
    toast(`Copied from ${source.number || 'the quote'}. A new quote, not sent yet.`);
  }

  async function removeDraft() {
    if (!current || Q().isSent(current)) return;
    const ok = await askConfirm('It is kept as thrown away and no longer shown. Nothing was sent to the client.', { title: 'Throw away this draft?', okLabel: 'Throw it away', danger: true });
    if (!ok || !current) return;
    if (!isNew) await Q().remove(current);
    current = null;
    isNew = false;
    toast('Draft thrown away.');
    const go = backTo;
    backTo = null;
    if (go) await go(); else await open();
    refreshCounts();
  }

  // Accepted: New Job, filled in from the quote (app.js openNewJobForQuote).
  // Booked already: its job.
  async function book(id) {
    const q = await Q().get(id);
    if (!q) return null;
    if (q.bookedJobId) {
      const job = await window.DB.getJob(q.bookedJobId).catch(() => null);
      if (job && window.showJobViewById) { toast(`Already booked from ${q.number || 'this quote'}.`); return window.showJobViewById(job.id); }
    }
    if (Q().statusOf(q) !== 'accepted') { toast('Only an accepted quote is booked.'); return null; }
    if (isSub()) return null;
    // Booking marks the quote booked, which only someone who may change it
    // can do: otherwise the office would be told to book it again (R1-1).
    if (!Q().mayEdit(q)) { toast('The office books the job from this quote.'); return null; }
    if (current && current.id === id && !await leaveEditor()) return null;
    current = null;
    if (window.openNewJobForQuote) return window.openNewJobForQuote(q);
    return null;
  }

  // ---------- Sending ----------
  function sendProblem(q) {
    if (!String(q.clientName || '').trim()) return 'Add who the quote is for first.';
    if (!String(q.clientEmail || '').trim()) return 'Add the client’s email first.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(q.clientEmail).trim())) return 'That email address does not look right.';
    if (!(q.lineItems || []).length) return 'Add what the quote is for first.';
    const p = savingProblem(q);
    if (!p && Q().totals(q).totalCents <= 0) return 'The total is $0.00 or less. Check the lines.';
    if (p) return p;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(q.validUntil || '')) return 'Set the day the quote is valid until.';
    if (q.validUntil < Q().todayISO()) return 'The valid-until day has passed. Set a later day first.';
    return '';
  }

  async function sendQuote() {
    if (!current) return;
    const w = Q().access();
    const no = Q().whyNot(w);
    if (no) { toast(no); return; }
    const problem = sendProblem(current);
    if (problem) { toast(problem); return; }
    let q = await store();
    if (!q.number) {
      q = await Q().numberQuote(q).catch(() => q);
      if (!q.number) { toast('A new quote needs signal to get its number. Try again when you have some.'); return; }
      current = JSON.parse(JSON.stringify(q));
      openedText = snapshotOf(current);
    }
    const total = Q().totals(q).totalCents;
    const validText = Q().dayWords(q.validUntil);
    let who = null;
    if (window.SendSheet) {
      who = await window.SendSheet.open({ kind: 'quote', title: 'Send the quote', summary: `${q.number} · ${money(total)}`, to: q.clientEmail, extras: [], remembered: [] });
      if (!who || !who.to) return;
    } else {
      const ok = await askConfirm(`Email ${q.number} for ${money(total)} to ${q.clientEmail}?`, { title: 'Send this quote?', okLabel: 'Send' });
      if (!ok) return;
      who = { to: q.clientEmail, extras: [], officeCopy: false, officeAddress: '' };
    }
    // The demo shows the email and sends nothing. The quote is marked sent
    // on this device only (the demo has no server), so a trial can go on to
    // record an answer and book the job (v230 review R2-2). The link opens
    // the page's own sample quote: nothing is stored online.
    if (window.IS_DEMO && window.DemoSend && window.DemoSend.quoteEmail) {
      await window.DemoSend.quoteEmail({ quote: q, validUntilText: validText, link: `${Q().portalBase()}?demo=1&kind=quote`, who });
      await keepSent(q, who);
      return;
    }
    if (!window.EmailService) { toast('Email sending is not set up.'); return; }
    // The client's link must show what the email says the moment it lands
    // (v230 review R1-5, R3-3): the quote goes up WITH the copy being sent,
    // its link and its revision, before the email goes. Sent again, the
    // client's open link shows the new copy at once and an old page can't
    // accept the old one (the client-portal function checks the revision).
    const fresh = (await Q().get(q.id)) || q;
    const kept = await Q().save(Q().withSentCopy(fresh, { to: [who.to, ...(who.extras || [])] }));
    const pushed = window.Sync && window.Sync.pushQuote ? await window.Sync.pushQuote(kept) : 'offline';
    if (pushed === 'refused' || pushed === 'failed' || pushed === 'offline') {
      // Nothing went: the copy is taken back off this device (the server
      // never had it), and the quote is as it was.
      await Q().save({ ...kept, sentCopies: Q().sentCopies(fresh), linkToken: kept.linkToken, linkExpiresAt: kept.linkExpiresAt });
      if (current && current.id === kept.id) { await reloadCurrent(); }
      toast(pushed === 'refused' ? Q().WHY_NOT.off : 'Could not connect to Scope, so nothing was sent. Try again with signal.');
      return;
    }
    const sendBtn = document.getElementById('quote-send-btn');
    const label = sendBtn ? sendBtn.textContent : '';
    if (sendBtn) sendBtn.textContent = 'Sending…';
    let emailed = false;
    try {
      const copy = Q().lastSent(kept);
      const pdfBlob = await pdfOf({ ...kept, ...copy, lineItems: copy.lineItems });
      const result = await window.EmailService.sendReportEmail({
        recipientEmail: who.to,
        recipientName: kept.clientName,
        jobName: kept.number,
        documentKind: 'quote',
        documentTitle: 'Quote',
        propertyAddress: kept.propertyAddress,
        pdfBlob,
        extraEmails: who.extras || [],
        officeCopy: who.officeCopy === true,
        quoteId: kept.id,
        portalBase: Q().portalBase(),
        validUntilText: validText,
      });
      const out = window.SendSheet ? window.SendSheet.outcome(result, who) : { clientId: (result && result.id) || '', sends: [], failed: [] };
      if (out.clientId) {
        emailed = true;
        const latest = (await Q().get(kept.id)) || kept;
        const stamped = {
          ...latest,
          emailProviderId: out.clientId,
          emailedAt: Date.now(),
          emailSends: out.sends.map((x) => ({ ...x, status: 'sent' })),
        };
        const saved = await Q().save(stamped);
        await Q().applyToLead(saved).catch(() => null);
        refreshCounts();
      }
      if (window.SendSheet) await window.SendSheet.tell('quote', out);
      else toast(`Quote emailed to ${who.to}`);
      if (out.clientId && (pushed === 'missing' || (result && result.quoteLink === false))) {
        const words = 'Sent. Online accept is not switched on yet, so the email asks the client to reply. Record their answer here when they do.';
        if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(words, { title: 'They answer by reply' });
        else toast(words);
      }
    } catch (err) {
      if (window.ErrorLog) window.ErrorLog.note(err, 'quotes: send');
      toast('Could not email the quote: ' + (err.message || err));
    } finally {
      const b = document.getElementById('quote-send-btn');
      if (b && label && b.textContent === 'Sending…') b.textContent = label;
      // The copy is on Scope's server already: what the client's link shows.
      // Not emailed, it stays kept (a sent copy is never taken back), and
      // the person is told to press Send again.
      if (current && current.id === kept.id) await reloadCurrent();
      if (!emailed) {
        const words = 'The email did not go, so the client was not emailed. Their link (if they have one) already shows this copy. Press Send again to email it.';
        if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(words, { title: 'Not emailed' });
      }
    }
  }

  // The quote on screen, read again from the store (after a send).
  async function reloadCurrent() {
    if (!current) return;
    const saved = await Q().get(current.id);
    if (!saved) return;
    current = JSON.parse(JSON.stringify(saved));
    isNew = false;
    readOnly = !Q().mayEdit(saved) || Q().isLocked(saved);
    openedText = snapshotOf(current);
    if (!editView() || editView().classList.contains('hidden')) return;
    renderEditor();
  }

  // The demo's send: the copy kept on this device only.
  async function keepSent(q, who) {
    const latest = (await Q().get(q.id)) || q;
    const saved = await Q().save(Q().withSentCopy(latest, { to: [who.to, ...(who.extras || [])] }));
    await Q().applyToLead(saved).catch(() => null);
    if (current && current.id === saved.id) await reloadCurrent();
    refreshCounts();
    return saved;
  }

  // ---------- Printed copy ----------
  const STYLE = `
    body{font-family:Arial,Helvetica,sans-serif;color:#222;margin:0;padding:28px;}
    .brand{font-weight:bold;font-size:20px;color:var(--brand-text,#c0552a);}
    .brand-logo{display:block;max-height:64px;max-width:240px;margin-bottom:8px;}
    h1{font-size:26px;margin:6px 0 2px;}
    .muted{color:#666;font-size:13px;}
    .meta{display:flex;justify-content:space-between;margin:22px 0;gap:24px;}
    .meta>div{min-width:0;overflow-wrap:anywhere;}
    table{width:100%;border-collapse:collapse;margin-top:10px;table-layout:fixed;}
    th{text-align:left;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#666;border-bottom:2px solid #ddd;padding:8px 6px;}
    td{padding:9px 6px;border-bottom:1px solid #eee;font-size:14px;overflow-wrap:anywhere;word-break:break-word;}
    td.num,th.num{text-align:right;}
    th.num{width:17%;} th.num.qty{width:10%;}
    .totals{margin-left:auto;margin-top:16px;width:280px;}
    .totals div{display:flex;justify-content:space-between;padding:6px 0;font-size:14px;}
    .totals .grand{border-top:2px solid var(--brand,#333);font-weight:bold;font-size:17px;padding-top:10px;}
    .notes{margin-top:22px;font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere;}
    .notes h2{font-size:14px;margin:0 0 4px;}
    .accept{margin-top:22px;padding:12px;border:1px solid #ddd;border-radius:6px;font-size:13px;}
    @media print{.no-print{display:none;}}
  `;
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  // Never "Tax invoice": a quote is not one, and has no invoice number.
  function quoteHtml(q) {
    const t = Q().totals(q);
    const org = (window.Org && window.Org.get && window.Org.get()) || {};
    const issuer = [org.abn ? `ABN ${org.abn}` : '', org.address, org.phone, org.email].filter(Boolean).map((x) => `<div class="muted">${esc(x)}</div>`).join('');
    const logo = window.Org && window.Org.logo && window.HtmlSafe ? window.HtmlSafe.imageSrc(window.Org.logo()) : '';
    const brandVars = window.Org && window.Org.brandVars ? window.Org.brandVars() : '';
    const rows = (q.lineItems || []).map((l) => `<tr>
        <td>${esc(l.description || '')}${l.taxExempt ? ' <span class="muted">(GST-free)</span>' : ''}</td>
        <td class="num">${esc(String(l.quantity))}</td>
        <td class="num">${money(l.unitAmountCents)}</td>
        <td class="num">${money(I().lineSubtotalCents(l))}</td></tr>`).join('');
    const phone = org.phone ? ` or call us on ${esc(org.phone)}` : '';
    return `<div class="quote-doc" style="${brandVars}">
      ${logo ? `<img class="brand-logo" src="${logo}" alt="">` : ''}
      <div class="brand">${esc((window.Org && window.Org.businessName && window.Org.businessName()) || '')}</div>
      ${issuer}
      <h1>Quote</h1>
      <div class="muted">${esc(Q().numberLabel(q))}${Number(q.revision) > 1 ? ` (revision ${Number(q.revision)})` : ''}</div>
      <div class="meta">
        <div>
          <div class="muted">For</div>
          <div><strong>${esc(q.clientName || '')}</strong></div>
          <div class="muted">${esc(q.propertyAddress || '')}</div>
        </div>
        <div>
          <div class="muted">Date: ${esc(Q().dayWords(q.issueDate))}</div>
          <div class="muted">Valid until: ${esc(Q().dayWords(q.validUntil))}</div>
        </div>
      </div>
      <table>
        <thead><tr><th>Description</th><th class="num qty">Qty</th><th class="num">Unit</th><th class="num">Amount</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="totals">
        <div><span>Subtotal</span><span>${money(t.subtotalCents)}</span></div>
        ${t.gstRegistered ? `<div><span>GST (10%)</span><span>${money(t.gstCents)}</span></div>` : ''}
        <div class="grand"><span>${t.gstRegistered ? 'Total incl GST' : 'Total'}</span><span>${money(t.totalCents)}</span></div>
      </div>
      ${String(q.notes || '').trim() ? `<div class="notes"><h2>Notes</h2>${esc(q.notes)}</div>` : ''}
      ${String(q.terms || '').trim() ? `<div class="notes"><h2>Terms</h2>${esc(q.terms)}</div>` : ''}
      <div class="accept">This is a quote, not a bill. To go ahead, tap Accept on the link in the email it came with${phone}.</div>
    </div>`;
  }

  async function pdfOf(q) {
    await window.Common.ensureHtml2pdf();
    const overlay = window.Common.pdfSheet();
    const container = document.createElement('div');
    container.style.width = '800px';
    container.style.margin = '0 auto';
    const style = document.createElement('style');
    style.textContent = STYLE;
    container.appendChild(style);
    const content = document.createElement('div');
    content.innerHTML = quoteHtml(q);
    container.appendChild(content);
    overlay.appendChild(container);
    document.body.appendChild(overlay);
    try {
      await window.Common.settled(container);
      return await window.html2pdf()
        .set({ margin: 10, filename: `${q.number || 'Quote'}.pdf`, html2canvas: { scale: 2 }, jsPDF: { unit: 'pt', format: 'a4' } })
        .from(container)
        .outputPdf('blob');
    } finally {
      overlay.remove();
    }
  }

  let printedAt = 0;
  function printQuote() {
    if (!current) return;
    if (Date.now() - printedAt < 1500) return;
    printedAt = Date.now();
    const w = window.open('', '_blank');
    if (!w) { toast('Allow pop-ups to print the quote'); return; }
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(current.number || 'Quote')}</title>
      <style>${STYLE}</style></head><body>
      <p><button type="button" class="no-print" data-print>Print / Save as PDF</button></p>
      ${quoteHtml(current)}</body></html>`);
    w.document.close();
    if (window.Common.wirePrint) window.Common.wirePrint(w);
  }

  // ---------- On other screens ----------
  // The client's record: their quotes, and "+ New quote".
  async function renderClientSection(client, wrap) {
    if (!wrap || !client) return;
    const w = Q().access();
    wrap.classList.toggle('hidden', w.sub);
    if (w.sub) return;
    const { quotes } = await visibleQuotes();
    const theirs = quotes.filter((q) => q.clientId === client.id);
    while (wrap.children.length > 1) wrap.lastChild.remove();
    if (!theirs.length) wrap.appendChild(make('p', 'empty-hint', 'No quotes for this client yet.'));
    else {
      const ul = make('ul', 'quotes-list');
      ul.id = 'client-quotes';
      theirs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      for (const q of theirs) { const li = make('li'); li.appendChild(quoteRow(q, { back: () => window.ClientsUI.openClient(client.id) })); ul.appendChild(li); }
      wrap.appendChild(ul);
    }
    if (w.make) {
      const b = button('btn btn-outline full', '+ New quote', 'client-new-quote-btn');
      b.addEventListener('click', once(() => newForClient(client)));
      wrap.appendChild(b);
    }
  }

  // An enquiry: its quotes, and "Make a quote".
  async function renderLeadRow(lead) {
    const anchor = document.getElementById('lead-convert-btn');
    if (!anchor || !lead) return;
    let box = document.getElementById('lead-quotes');
    const w = Q().access();
    if (w.sub) { if (box) box.remove(); return; }
    if (!box) {
      box = make('div', 'lead-quotes');
      box.id = 'lead-quotes';
      anchor.insertAdjacentElement('beforebegin', box);
    }
    const theirs = await Q().forLead(lead.id);
    if (!document.getElementById('lead-quotes')) return;
    box.textContent = '';
    if (theirs.length) {
      const ul = make('ul', 'quotes-list');
      for (const q of theirs) { const li = make('li'); li.appendChild(quoteRow(q, { back: () => window.LeadsUI.openLead(lead.id) })); ul.appendChild(li); }
      box.appendChild(ul);
    }
    if (w.make) {
      const b = button(`btn ${theirs.length ? 'btn-outline' : 'btn-primary'} full`, theirs.length ? `${MEMO} Make another quote` : `${MEMO} Make a quote`, 'lead-quote-btn');
      b.addEventListener('click', once(async () => {
        const fresh = await window.DB.getLead(lead.id).catch(() => null);
        return newFromLead(fresh || lead);
      }));
      box.appendChild(b);
    }
  }

  // A job: "Quote extra work", and the quotes made from it or booked as it.
  let jobTicket = 0;
  async function renderJobRow(job, opts) {
    const ticket = ++jobTicket;
    const host = document.querySelector('#view-job .content');
    const drop = () => { const old = document.getElementById('job-quotes'); if (old) old.remove(); };
    if (!host || !job || (opts && opts.sub) || isSub() || !Q()) { drop(); return null; }
    const w = Q().access();
    const { quotes, jobs } = await visibleQuotes();
    if (ticket !== jobTicket) return null;
    const about = Q().visible(quotes.filter((q) => q.fromJobId === job.id || q.bookedJobId === job.id), jobs, w);
    if (!about.length && !w.make) { drop(); return null; }
    const card = make('div', 'card job-quotes');
    card.id = 'job-quotes';
    const booked = about.find((q) => q.bookedJobId === job.id);
    if (booked) card.appendChild(make('p', 'quote-job-from', `Booked from quote ${booked.number || ''}. Its invoice starts from the quote’s lines.`));
    if (about.length) {
      const ul = make('ul', 'quotes-list');
      for (const q of about) { const li = make('li'); li.appendChild(quoteRow(q, { back: () => window.showJobViewById(job.id) })); ul.appendChild(li); }
      card.appendChild(ul);
    }
    if (w.make) {
      const b = button('btn btn-outline quote-extra-btn', `${MEMO} Quote extra work`, 'job-quote-btn');
      b.addEventListener('click', once(() => newForJob(job)));
      card.appendChild(b);
    }
    const old = document.getElementById('job-quotes');
    if (old) old.replaceWith(card);
    else host.appendChild(card);
    if (window.JobLayout) window.JobLayout.arrange();
    return card;
  }

  // Follow-ups > Quotes: accepted (book it) first, then the quiet ones.
  function followUpCard(item, after) {
    const q = item.quote;
    const c = make('div', `followup-card followup-quote followup-quote-${item.kind}`);
    c.dataset.quoteId = q.id;
    const head = make('div', 'followup-head');
    head.append(
      make('span', 'followup-name', q.clientName || q.number),
      make('span', `followup-when${item.kind === 'accepted' ? ' followup-when-soon' : ''}`, item.kind === 'accepted' ? 'accepted' : (item.expired ? 'ended' : 'no answer')),
    );
    c.appendChild(head);
    if (q.propertyAddress) c.appendChild(make('div', 'followup-address', q.propertyAddress));
    c.appendChild(make('div', 'followup-what', `${q.number} · ${money(totalOf(q))} · ${item.text}`));
    const chase = q.chase || {};
    if (item.kind === 'quiet') c.appendChild(make('div', 'followup-chase', chase.count ? `Chased ${chase.count} time${chase.count === 1 ? '' : 's'} · last ${whenDay(chase.lastAt)}` : 'Not chased yet'));
    const row = make('div', 'followup-actions');
    if (item.kind === 'accepted') {
      const b = button('btn btn-primary', 'Book it');
      b.dataset.action = 'quote-book';
      b.addEventListener('click', once(() => book(q.id)));
      row.appendChild(b);
    } else {
      const phone = String(q.clientPhone || '').replace(/[^0-9+]/g, '');
      if (phone) {
        const call = make('a', 'btn btn-primary', 'Call');
        call.href = `tel:${phone}`;
        call.dataset.action = 'quote-call';
        call.addEventListener('click', () => chased(q.id, after));
        const text = make('a', 'btn btn-secondary', 'Text');
        const biz = (window.Org && window.Org.businessName && window.Org.businessName()) || 'us';
        text.href = `sms:${phone}?&body=${encodeURIComponent(`Hi ${String(q.clientName || '').split(/\s+/)[0] || 'there'}, just checking you got our quote ${q.number}. Happy to answer any questions. ${biz}`)}`;
        text.dataset.action = 'quote-text';
        text.addEventListener('click', () => chased(q.id, after));
        row.append(call, text);
      } else {
        row.appendChild(make('span', 'followup-nophone', 'No phone number on the quote'));
      }
    }
    const openB = button('btn btn-outline', 'Open quote');
    openB.dataset.action = 'quote-open';
    openB.addEventListener('click', () => openQuote(q.id, () => window.FollowUpsUI && window.FollowUpsUI.open('quotes')));
    row.appendChild(openB);
    c.appendChild(row);
    if (item.kind === 'quiet') {
      const row2 = make('div', 'followup-actions followup-actions-small');
      const snooze = button('btn btn-secondary', 'Snooze a week');
      snooze.dataset.action = 'quote-snooze';
      snooze.addEventListener('click', once(async () => {
        const fresh = await Q().get(q.id);
        if (fresh) await Q().save(Q().withSnooze(fresh, 7));
        toast('Snoozed for a week.');
        await refreshCounts();
        if (after) await after();
      }));
      row2.appendChild(snooze);
      c.appendChild(row2);
    }
    return c;
  }
  // A call or text opened from a quiet quote counts as a chase (the
  // pipeline's rule for when to chase again).
  async function chased(id, after) {
    const fresh = await Q().get(id);
    if (!fresh) return;
    await Q().save(Q().withChase(fresh));
    await refreshCounts();
    if (after) setTimeout(after, 400);
  }

  // "+ New Job": for work that is not booked yet, a quote instead, with what
  // was typed carried across.
  function offerOnNewJob(form) {
    if (!form || !Q()) return;
    let b = document.getElementById('job-form-quote-instead');
    const booking = !!(window.newJobQuoteId && window.newJobQuoteId());
    if (isSub() || booking || !Q().access().make) { if (b) b.remove(); return; }
    if (!b) {
      b = button('link-btn job-form-quote-instead', `${MEMO} Not booking yet? Make a quote instead`, 'job-form-quote-instead');
      b.addEventListener('click', once(async () => {
        const val = (id) => { const e = document.getElementById(id); return e ? String(e.value || '').trim() : ''; };
        const fields = { clientName: val('job-name'), clientPhone: val('job-phone'), clientEmail: val('job-email'), propertyAddress: val('job-address'), notes: val('job-notes') };
        const clientId = window.newJobClientId ? window.newJobClientId() : null;
        if (clientId) fields.clientId = clientId;
        if (window.closeNewJobFormQuietly) window.closeNewJobFormQuietly();
        return newQuote(fields, { back: () => window.showJobListView && window.showJobListView() });
      }));
      form.appendChild(b);
    }
  }

  // ---------- Wiring ----------
  function addMoreItem() {
    if (document.getElementById('open-quotes-btn')) return;
    const panel = document.querySelector('#more-sheet .more-sheet-panel');
    if (!panel) return;
    const after = document.getElementById('open-clients-btn');
    const b = make('button', 'more-item');
    b.id = 'open-quotes-btn';
    b.type = 'button';
    const icon = make('span', '', MEMO);
    const badge = make('span', 'followups-badge hidden');
    badge.id = 'quotes-more-badge';
    b.append(icon, document.createTextNode(' Quotes '), badge);
    b.addEventListener('click', () => open('open'));
    if (after && after.parentNode === panel) after.insertAdjacentElement('afterend', b);
    else panel.insertBefore(b, panel.firstChild);
  }
  function applyAccess() {
    const b = document.getElementById('open-quotes-btn');
    if (b) b.classList.toggle('hidden', isSub());
  }

  function start() {
    addMoreItem();
    applyAccess();
    const backBtn = document.getElementById('quotes-back-btn');
    if (backBtn) backBtn.addEventListener('click', () => { if (window.showJobListView) window.showJobListView(); });
    const qBack = document.getElementById('quote-back-btn');
    if (qBack) qBack.addEventListener('click', once(back));
    const qPrint = document.getElementById('quote-print-btn');
    if (qPrint) qPrint.addEventListener('click', () => printQuote());
    refreshCounts();
  }
  // Answers that came in, and changes from another device: the lists and
  // the counts, and the open quote when nothing on it is being typed.
  let redrawQueued = false;
  function onChange(e) {
    const pulledId = e && e.detail && e.detail.pulled ? e.detail.id : null;
    if (redrawQueued && !pulledId) return;
    redrawQueued = true;
    setTimeout(async () => {
      redrawQueued = false;
      await refreshCounts();
      const lv = listView();
      if (lv && !lv.classList.contains('hidden')) renderList();
      const ev = editView();
      if (pulledId && current && !isNew && current.id === pulledId && ev && !ev.classList.contains('hidden') && !changed()) {
        const fresh = await Q().get(current.id);
        if (fresh && current && current.id === fresh.id && !changed()) {
          current = JSON.parse(JSON.stringify(fresh));
          readOnly = !Q().mayEdit(fresh) || Q().isLocked(fresh);
          openedText = snapshotOf(current);
          renderEditor();
        }
      }
    }, 150);
  }
  document.addEventListener('scope-quotes', onChange);
  document.addEventListener('scope-quotes-synced', onChange);
  document.addEventListener('scope-sync-state', () => applyAccess());
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  window.QuotesUI = {
    open, reopen, openQuote, newQuote, newFromLead, newForClient, newForJob, book,
    renderClientSection, renderLeadRow, renderJobRow, followUpItems, followUpCard, offerOnNewJob,
    refreshCounts, counts, quoteHtml, sendQuote, back, renderList,
    // v232: the quote page's style, for the records pack's copy (records-pack.js).
    STYLE,
    current: () => (current ? JSON.parse(JSON.stringify(current)) : null),
    isNew: () => isNew,
    isReadOnly: () => readOnly,
  };
})();
