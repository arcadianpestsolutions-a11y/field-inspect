// Follow-ups screen: who is due, who is overdue, what happened last time they
// were rung, and who to let go. Plus the line on the home screen that says
// how many are waiting, and offboarding (also used by the client record).
//
// Built here rather than in index.html, like every late addition, so a stale
// cached page paired with this script degrades to "no follow-ups button"
// rather than an error. All client text goes in with textContent.
//
// Nothing here sends anything. Call and Text open the phone's own dialler and
// messages app with the number (and a suggested message) filled in; the
// technician presses send.
//
// EXPOSES: window.FollowUpsUI = { open, refreshBanner, offboardClient, bringBack, counts }
(() => {
  'use strict';

  const F = window.FollowUps;
  if (!F) { console.warn('[followups-ui] followups.js not loaded'); return; }
  const { toast, askConfirm } = window.Common;
  const DAY = 86400000;

  let tab = 'overdue';
  let view = null;
  // v214 review: cards drawn a page at a time.
  const PAGE = 50;
  let pageShown = PAGE;
  let drawnTab = '';

  const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  const fmtShort = (ts) => new Date(ts).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  // v214 review: thousands written as 1,992, not 1992.
  const n = (x) => Number(x || 0).toLocaleString('en-AU');
  const plural = (k, one, many) => `${n(k)} ${k === 1 ? one : (many || one + 's')}`;
  // v210 review: 'stop_messages' is logged from a service reminder's card.
  // v231: 'message' is a text or email opened from Drafts (followup-drafts.js).
  const outcomeLabel = (key) => (F.outcome(key) || (key === 'stop_messages' ? { label: 'Asked us to stop messages' } : key === 'message' ? { label: 'Message opened' } : { label: key })).label;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function btn(text, cls, onClick, id) {
    const b = el('button', `btn ${cls || 'btn-secondary'}`, text);
    b.type = 'button';
    if (id) b.dataset.action = id;
    b.addEventListener('click', onClick);
    return b;
  }

  // ---------- the screen ----------
  function build() {
    if (view) return view;
    view = document.getElementById('view-followups');
    if (view) return view;
    view = el('section', 'view hidden');
    view.id = 'view-followups';
    const top = el('header', 'topbar');
    const back = el('button', 'icon-btn', '←');
    back.id = 'followups-back-btn';
    back.setAttribute('aria-label', 'Back');
    back.addEventListener('click', () => { if (window.showJobListView) window.showJobListView(); });
    const title = el('div', 'topbar-title');
    title.append(el('h1', '', 'Follow-ups'), Object.assign(el('span', 'subtitle'), { id: 'followups-subtitle' }));
    top.append(back, title);
    const main = el('main', 'content');
    const tabs = el('div', 'followups-tabs');
    tabs.id = 'followups-tabs';
    tabs.setAttribute('role', 'tablist');
    const list = el('div', 'followups-list');
    list.id = 'followups-list';
    main.append(tabs, list);
    view.append(top, main);
    document.body.appendChild(view);
    return view;
  }

  async function load() {
    const [jobs, clients] = await Promise.all([DB.getJobs(), DB.getClients()]);
    return { jobs, clients };
  }

  async function open(which) {
    build();
    if (which) tab = which;
    await render();
    // v231: today's drafts are written the first time Follow-ups opens each
    // day (followup-drafts.js), in the background: the lists never wait.
    const FD = window.FollowUpDrafts;
    if (FD && FD.mayDraft() && (!window.IS_TEST || FD.autoInTest)) FD.ensureToday();
    if (window.hideAllAppViews) window.hideAllAppViews();
    view.classList.remove('hidden');
    window.scrollTo(0, 0);
    showActiveTab();
  }

  // F214: on a phone the tab row scrolls sideways; the open tab ("Old
  // system", opened from the import) is brought into view, so the list
  // never sits under a tab that cannot be seen. Nothing to do while hidden.
  function showActiveTab() {
    const tabsEl = document.getElementById('followups-tabs');
    const active = tabsEl && tabsEl.querySelector('.status-filter-chip.active');
    if (!active || tabsEl.scrollWidth <= tabsEl.clientWidth) return;
    const a = active.getBoundingClientRect();
    const box = tabsEl.getBoundingClientRect();
    if (a.right > box.right || a.left < box.left) tabsEl.scrollLeft += a.left - box.left - 16;
  }

  async function render() {
    const { jobs, clients } = await load();
    const now = Date.now();
    const all = F.dueItems(jobs, clients, now);
    // v214 review: clients due from a contact import have their own tab
    // ("Old system"), so an old system's thousands of lapsed dates do not
    // bury the customers Scope itself is chasing.
    const items = all.filter((i) => i.kind !== 'client');
    const suggest = F.offboardSuggestions(jobs, clients, now);
    // v228: review requests (quick-texts.js), only once the owner has turned
    // them on. The reports and invoices are read only then.
    const RR = window.ReviewRequests;
    const reviewsOn = !!(RR && RR.isOn());
    let reviewItems = [];
    if (reviewsOn) {
      const [reports, invoices] = await Promise.all([
        DB.getAllReports ? DB.getAllReports().catch(() => []) : [],
        DB.getAllInvoices ? DB.getAllInvoices().catch(() => []) : [],
      ]);
      reviewItems = RR.items(jobs, clients, reports, invoices, now);
    } else if (tab === 'reviews') {
      tab = 'overdue';
    }
    // v230: quotes accepted and waiting to be booked, and quotes sent with
    // no answer past the pipeline's days (quotes.js, quotes-ui.js).
    const QUI = window.QuotesUI;
    let quoteItems = [];
    if (QUI && QUI.followUpItems) {
      try {
        const got = await QUI.followUpItems(now);
        quoteItems = got.accepted.concat(got.quiet);
      } catch (e) { quoteItems = []; }
    }
    // v231: today's drafts (followup-drafts.js), while they are on.
    const FD = window.FollowUpDrafts;
    const draftsOn = !!(FD && FD.mayDraft());
    let draftItems = [];
    if (draftsOn) {
      try { draftItems = await FD.pending(now); } catch (e) { draftItems = []; }
    } else if (tab === 'drafts') {
      tab = 'overdue';
    }
    const groups = {
      drafts: draftItems,
      overdue: items.filter((i) => i.level === 'overdue'),
      soon: items.filter((i) => i.level === 'soon'),
      // v210: client reminders set for later (service-reminders.js).
      later: F.upcomingReminders ? F.upcomingReminders(jobs, clients, now) : [],
      snoozed: items.filter((i) => i.level === 'snoozed'),
      imported: all.filter((i) => i.kind === 'client'),
      reviews: reviewItems,
      quotes: quoteItems,
      cleanup: suggest,
    };
    if (tab !== drawnTab) { drawnTab = tab; pageShown = PAGE; }
    // "Reminders" only when there is something in it (or it is the tab open),
    // so a business with no reminders set sees the four chips it always had.
    // "Old system" the same way.
    // v228: "Review requests" the same way, and only while they are on.
    const TABS = [
      ['overdue', 'Overdue'], ['drafts', 'Drafts'], ['soon', 'Due in 30 days'], ['quotes', 'Quotes'], ['later', 'Reminders'], ['reviews', 'Review requests'], ['snoozed', 'Snoozed'], ['imported', 'Old system'], ['cleanup', 'Clean up'],
    ].filter(([key]) => (key !== 'later' || groups.later.length || tab === 'later') && (key !== 'imported' || groups.imported.length || tab === 'imported')
      && (key !== 'reviews' || (reviewsOn && (groups.reviews.length || tab === 'reviews')))
      // v231: "Drafts" while drafts are on.
      && (key !== 'drafts' || draftsOn)
      // v230: "Quotes" only when there is one to book or chase (or it is open).
      && (key !== 'quotes' || groups.quotes.length || tab === 'quotes'));
    const sub = document.getElementById('followups-subtitle');
    // v210 review: a reminder waiting to be sent is not a customer overdue.
    const lateVisits = groups.overdue.filter((i) => i.kind !== 'service').length;
    const toSend = groups.overdue.filter((i) => i.kind === 'service' && !i.optedOut).length;
    const oldLate = groups.imported.filter((i) => i.level === 'overdue').length;
    if (sub) {
      const bits = [];
      if (lateVisits) bits.push(`${plural(lateVisits, 'client')} overdue`);
      if (toSend) bits.push(`${plural(toSend, 'reminder')} to send`);
      if (oldLate) bits.push(`${n(oldLate)} due from your old system`);
      sub.textContent = bits.length ? bits.join(' · ') : 'Nobody overdue';
    }

    const tabsEl = document.getElementById('followups-tabs');
    tabsEl.textContent = '';
    for (const [key, label] of TABS) {
      const b = el('button', `status-filter-chip${tab === key ? ' active' : ''}${key === 'overdue' && lateVisits ? ' followups-chip-bad' : ''}`, `${label} (${n(groups[key].length)})`);
      b.type = 'button';
      b.dataset.tab = key;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(tab === key));
      b.addEventListener('click', () => { tab = key; render(); });
      tabsEl.appendChild(b);
    }
    showActiveTab();

    const list = document.getElementById('followups-list');
    // v231 review (R2-3): someone typing in a draft when the list is drawn
    // again (drafts arriving from Scope's AI) is put back where they were.
    const typing = tab === 'drafts' && FD && FD.focusOf ? FD.focusOf(list) : null;
    list.textContent = '';
    // v226 (sweep for the ghost second tap): a card that is snoozed, logged
    // or offboarded goes, and the next one moves up under the finger (its
    // Call or Book); only after a tap just now, never on a sync's redraw.
    if (window.Dialog && window.Dialog.armForNewScreen) window.Dialog.armForNewScreen();
    const shown = groups[tab] || [];
    // v231: the Drafts tab draws itself, empty or not (its "Done today" too).
    if (tab === 'drafts') {
      await FD.renderTab(list, shown, afterChange, typing);
      return;
    }
    if (!shown.length) {
      list.appendChild(el('p', 'empty-hint', {
        overdue: 'Nobody is overdue. Clients appear here the day their next service falls due.',
        soon: 'Nobody falls due in the next 30 days.',
        later: 'No client reminders are set beyond the next 30 days, and none were sent lately.',
        snoozed: 'Nobody is snoozed.',
        imported: 'No clients from your old system are due.',
        reviews: 'Nobody to ask just now. Clients show here for 14 days after their report is sent or their invoice is paid.',
        quotes: 'No quotes to book or chase. Accepted quotes show here, and sent ones with no answer after a few days.',
        cleanup: 'Nobody looks inactive. Clients show here after "not interested", "moved away", months of no reply, or two years with no work.',
      }[tab]));
      return;
    }
    if (tab === 'imported') {
      list.appendChild(el('p', 'followups-hint', 'Clients whose next service date came from your old system, with no job in Scope yet: overdue first, then due in the next 30 days, then snoozed. Call or text them when you choose; nothing is sent from here. Once you book a job for one, the job takes over.'));
    }
    if (tab === 'reviews') {
      list.appendChild(el('p', 'followups-hint', 'Clients whose job finished in the last 14 days (report sent or invoice paid). "Ask for a review" opens your own Messages or email with your link filled in, and takes them off this list. Nothing is sent until you press send there.'));
      for (const r of shown) list.appendChild(reviewCard(r));
      return;
    }
    if (tab === 'quotes') {
      list.appendChild(el('p', 'followups-hint', 'Accepted quotes to book, then quotes with no answer yet. Call or Text opens your own phone, with a suggested message; nothing is sent until you send it there.'));
      for (const item of shown) list.appendChild(QUI.followUpCard(item, afterChange));
      return;
    }
    if (tab === 'cleanup') {
      list.appendChild(el('p', 'followups-hint', 'These clients look finished with. Moving them to past clients hides them from your client list and follow-ups and stops their reminders. Their jobs and reports are kept, and you can bring them back any time.'));
      for (const s of shown) list.appendChild(cleanupCard(s));
      return;
    }
    if (tab === 'later') {
      list.appendChild(el('p', 'followups-hint', 'Reminders your services set for clients, and the ones sent in the last 60 days. Each comes into "Due in 30 days" a month before its date. Nothing is sent until you send it.'));
    }
    // v214 review: drawn 50 at a time ("Show more"), not thousands of cards
    // with six buttons each at once (2 seconds on a phone, again on every
    // Snooze).
    const order = tab === 'imported'
      ? ['overdue', 'soon', 'snoozed'].flatMap((lv) => shown.filter((i) => i.level === lv))
      : shown;
    for (const item of order.slice(0, pageShown)) list.appendChild(item.kind === 'service' ? serviceCard(item) : item.kind === 'client' ? clientCard(item) : card(item));
    if (order.length > pageShown) {
      const left = order.length - pageShown;
      const more = btn(`Show ${n(Math.min(PAGE, left))} more (${n(left)} left)`, 'btn-secondary full', () => { pageShown += PAGE; render(); }, 'followups-more');
      more.id = 'followups-more';
      list.appendChild(more);
    }
  }

  function nameOf(item) {
    const job = item.job || {};
    return (item.client && window.Clients ? window.Clients.labelFor(item.client) : '') || job.name || job.address || 'Client';
  }
  const phoneOf = (item) => String((item.client && item.client.phone) || (item.job && item.job.clientPhone) || '').trim();

  // ---------- a client due from a contact import (v214) ----------
  // No job in Scope yet: Call and Text open the phone's own apps, Book opens
  // New Job filled in for them (the job then takes over), and a call or a
  // snooze is kept on the client. Nothing is sent from here.
  function clientCard(item) {
    const { client } = item;
    const c = el('div', `followup-card followup-${item.level} followup-client`);
    c.dataset.clientId = client.id;
    const head = el('div', 'followup-head');
    head.append(el('span', 'followup-name', nameOf(item)));
    const when = item.level === 'overdue'
      ? (item.daysOverdue === 0 ? 'due today' : `${plural(item.daysOverdue, 'day')} overdue`)
      : item.level === 'soon' ? (item.daysUntil === 0 ? 'due today' : `due in ${plural(item.daysUntil, 'day')}`)
        : `snoozed until ${fmtShort(item.snoozedUntil)}`;
    head.append(el('span', `followup-when followup-when-${item.level}`, when));
    c.appendChild(head);
    if (client.address) c.appendChild(el('div', 'followup-address', client.address));
    c.appendChild(el('div', 'followup-what', `Next service due ${fmtDay(item.dueAt)} (from your old system)`
      + (client.lastServiceAt ? ` · last service ${fmtDay(client.lastServiceAt)}` : '')));
    c.appendChild(el('div', 'followup-chase', item.last
      ? `${plural(item.attempts, 'try', 'tries')} · last ${fmtShort(item.last.at)}: ${outcomeLabel(item.last.outcome)}${item.last.note ? ' (' + item.last.note + ')' : ''}`
      : 'Not contacted yet'));

    const row1 = el('div', 'followup-actions');
    const phone = phoneOf(item);
    const tel = window.JobDetails && window.JobDetails.telHref ? window.JobDetails.telHref(phone) : (phone ? `tel:${phone.replace(/[^0-9+]/g, '')}` : '');
    if (tel) {
      const a = el('a', 'btn btn-primary', 'Call');
      a.href = tel;
      a.dataset.action = 'followup-call';
      row1.appendChild(a);
      const t = el('a', 'btn btn-secondary', 'Text');
      t.href = `sms:${phone.replace(/[^0-9+]/g, '')}?&body=${encodeURIComponent(suggestedText(item))}`;
      t.dataset.action = 'followup-text';
      row1.appendChild(t);
    } else {
      row1.appendChild(el('span', 'followup-nophone', 'No phone number on file'));
    }
    row1.appendChild(btn('Book', 'btn-outline', () => bookClient(item), 'followup-book'));
    c.appendChild(row1);

    const row2 = el('div', 'followup-actions followup-actions-small');
    row2.appendChild(btn('Log a call', 'btn-secondary', () => logClientCall(item, c), 'followup-log'));
    if (item.level === 'snoozed') row2.appendChild(btn('Unsnooze', 'btn-secondary', () => saveClientFollowUp(item, (f) => { delete f.snoozedUntil; return f; }), 'followup-unsnooze'));
    else row2.appendChild(btn('Snooze', 'btn-secondary', () => snoozeClient(item, c), 'followup-snooze'));
    row2.appendChild(btn('Open client', 'btn-secondary', () => { if (window.ClientsUI) window.ClientsUI.openClient(client.id); }, 'followup-open-client'));
    row2.appendChild(btn('Move to past clients', 'btn-secondary followup-offboard', () => offboardClient(client.id), 'followup-offboard'));
    c.appendChild(row2);
    return c;
  }

  // The client's follow-up record changed and saved; the list drawn again.
  async function saveClientFollowUp(item, change, words) {
    const fresh = await DB.getClient(item.client.id);
    if (!fresh) return;
    const f = change(Object.assign({}, fresh.followUp && typeof fresh.followUp === 'object' ? fresh.followUp : {}));
    await DB.saveClient(Object.assign({}, fresh, { followUp: f }));
    if (words) toast(words);
    await render();
    refreshBanner();
  }

  function logClientCall(item, cardEl) {
    const opts = F.OUTCOMES.map((o, i) => Object.assign({}, o, { withNote: i === 0 }));
    chooser(cardEl, 'How did it go?', opts, async (o, note) => {
      if (o.key === 'booked') {
        await saveClientFollowUp(item, (f) => F.logged({ followUp: f }, 'booked', note));
        await bookClient(item);
        return;
      }
      await saveClientFollowUp(item, (f) => F.logged({ followUp: f }, o.key, note),
        o.offboard ? '' : (o.snoozeDays ? `Logged. It comes back in ${plural(o.snoozeDays, 'day')}.` : 'Logged.'));
      if (o.offboard) await offboardClient(item.client.id, o.label);
    });
  }

  function snoozeClient(item, cardEl) {
    chooser(cardEl, 'Put it off for', [
      { key: 'snooze-7', label: '1 week', days: 7 },
      { key: 'snooze-14', label: '2 weeks', days: 14 },
      { key: 'snooze-30', label: '1 month', days: 30 },
      { key: 'snooze-90', label: '3 months', days: 90 },
    ], (o) => saveClientFollowUp(item, (f) => F.snoozed({ followUp: f }, o.days), `Snoozed until ${fmtShort(Date.now() + o.days * DAY)}.`));
  }

  // New Job, filled in for this client. Booking it makes their first job in
  // Scope, which takes over from the imported date.
  async function bookClient(item) {
    if (window.openNewJobForClient) window.openNewJobForClient(item.client);
    else if (window.ClientsUI) window.ClientsUI.openClient(item.client.id);
  }

  function card(item) {
    const { job } = item;
    const c = el('div', `followup-card followup-${item.level}`);
    const head = el('div', 'followup-head');
    head.append(el('span', 'followup-name', nameOf(item)));
    const when = item.level === 'overdue'
      ? (item.daysOverdue === 0 ? 'due today' : `${plural(item.daysOverdue, 'day')} overdue`)
      : item.level === 'soon' ? (item.daysUntil === 0 ? 'due today' : `due in ${plural(item.daysUntil, 'day')}`)
        : `snoozed until ${fmtShort(item.snoozedUntil)}`;
    head.append(el('span', `followup-when followup-when-${item.level}`, when));
    c.appendChild(head);
    if (job.address) c.appendChild(el('div', 'followup-address', job.address));
    c.appendChild(el('div', 'followup-what', `${item.what} · due ${fmtDay(item.dueAt)}`));

    const chase = item.last
      ? `${plural(item.attempts, 'try', 'tries')} · last ${fmtShort(item.last.at)}: ${outcomeLabel(item.last.outcome)}${item.last.note ? ' (' + item.last.note + ')' : ''}`
      : 'Not contacted yet';
    c.appendChild(el('div', 'followup-chase', chase));
    if (item.reminderEmailed) c.appendChild(el('div', 'followup-tag', 'Reminder email already sent'));
    // v220: beside it, once the 11-month email has gone as well.
    if (item.reminder2Emailed) {
      const second = el('div', 'followup-tag followup-tag-second', '2nd reminder sent');
      second.style.marginLeft = '6px';
      c.appendChild(second);
    }

    const row1 = el('div', 'followup-actions');
    const phone = phoneOf(item);
    const tel = window.JobDetails && window.JobDetails.telHref ? window.JobDetails.telHref(phone) : (phone ? `tel:${phone.replace(/[^0-9+]/g, '')}` : '');
    if (tel) {
      const a = el('a', 'btn btn-primary', 'Call');
      a.href = tel;
      a.dataset.action = 'followup-call';
      row1.appendChild(a);
      const t = el('a', 'btn btn-secondary', 'Text');
      t.href = `sms:${phone.replace(/[^0-9+]/g, '')}?&body=${encodeURIComponent(suggestedText(item))}`;
      t.dataset.action = 'followup-text';
      row1.appendChild(t);
    } else {
      row1.appendChild(el('span', 'followup-nophone', 'No phone number on file'));
    }
    row1.appendChild(btn('Book', 'btn-outline', () => book(item), 'followup-book'));
    c.appendChild(row1);

    const row2 = el('div', 'followup-actions followup-actions-small');
    row2.appendChild(btn('Log a call', 'btn-secondary', () => logCall(item, c), 'followup-log'));
    if (item.level === 'snoozed') row2.appendChild(btn('Unsnooze', 'btn-secondary', () => unsnooze(item), 'followup-unsnooze'));
    else row2.appendChild(btn('Snooze', 'btn-secondary', () => snooze(item, c), 'followup-snooze'));
    row2.appendChild(btn('Move to past clients', 'btn-secondary followup-offboard', () => offboardFromItem(item), 'followup-offboard'));
    c.appendChild(row2);
    return c;
  }

  function suggestedText(item) {
    const org = window.Org ? window.Org.get() : {};
    const biz = (window.Org && window.Org.businessName()) || 'us';
    const first = String(nameOf(item)).split(/\s+/)[0];
    const what = item.what.toLowerCase();
    // v214: a client from an import has no job yet: their own address.
    const where = (item.job && item.job.address) || (item.kind === 'client' && item.client ? item.client.address : '') || '';
    return `Hi ${first}, it's ${biz}. Your ${what}${where ? ' at ' + where : ''} is ${item.level === 'overdue' ? 'now due' : 'coming up'}. `
      + `Would you like us to book a time? Just reply here${org.phone ? ' or call ' + org.phone : ''}.`;
  }

  // ---------- a review request (v228, quick-texts.js) ----------
  // Who, where, and when it finished. "Ask for a review" opens the words in
  // the person's own Messages or email; "Not this one" takes them off the
  // list without a message. Either way they leave the list.
  function reviewCard(item) {
    const RR = window.ReviewRequests;
    const { job } = item;
    const c = el('div', 'followup-card followup-soon followup-review');
    c.dataset.jobId = job.id;
    const head = el('div', 'followup-head');
    head.append(el('span', 'followup-name', nameOf(item)));
    head.append(el('span', 'followup-when followup-when-soon', item.how === 'report' ? `report sent ${fmtShort(item.finishedAt)}` : `paid ${fmtShort(item.finishedAt)}`));
    c.appendChild(head);
    if (job.address) c.appendChild(el('div', 'followup-address', job.address));
    const what = window.Home && window.Home.jobTypeLabel ? window.Home.jobTypeLabel(job) : '';
    if (what) c.appendChild(el('div', 'followup-what', what));
    const after = async () => { await render(); refreshBanner(); };
    const row = el('div', 'followup-actions');
    row.appendChild(btn('Ask for a review', 'btn-primary', async () => { if (await RR.compose(job.id)) await after(); }, 'review-ask'));
    row.appendChild(btn('Not this one', 'btn-secondary', async () => { if (await RR.skip(job.id)) await after(); }, 'review-skip'));
    row.appendChild(btn('Open job', 'btn-secondary', () => { if (window.showJobViewById) window.showJobViewById(job.id); }, 'review-open'));
    c.appendChild(row);
    return c;
  }

  // ---------- a service's client reminder (v210, service-reminders.js) ----------
  // The words it would send, word for word, and the date it falls due. Text
  // (or Email) asks first and then opens the phone's own app with the words
  // filled in: Scope sends nothing itself. Change date and Remove until it
  // has gone.
  // On a PC an sms: link often opens nothing, so email comes first there
  // when there is one, and the words can be copied for a text (v210 review).
  const onPc = () => !!(window.matchMedia && window.matchMedia('(min-width: 900px) and (pointer: fine)').matches);

  function serviceCard(item) {
    const SR = window.ServiceReminders;
    const { job } = item;
    // A reminder to send is not a customer let down: amber, not red.
    const shade = item.level === 'overdue' ? 'soon' : item.level;
    const c = el('div', `followup-card followup-${shade} followup-service`);
    c.dataset.jobId = job.id;
    const head = el('div', 'followup-head');
    head.append(el('span', 'followup-name', nameOf(item)));
    // Nothing to send to a client who asked for no messages: a call to make.
    const due = item.optedOut ? 'call to book' : 'reminder to send';
    const when = item.level === 'sent' ? `sent ${fmtShort(item.sentAt)} · waiting to hear`
      : item.level === 'overdue'
        ? (item.daysOverdue === 0 ? `${due} today` : `${due} (due ${fmtShort(item.dueAt)})`)
        : item.level === 'soon' ? (item.daysUntil === 0 ? 'reminder due today' : `reminder due in ${plural(item.daysUntil, 'day')}`)
          : item.level === 'snoozed' ? `snoozed until ${fmtShort(item.snoozedUntil)}`
            : `reminder ${fmtDay(item.dueAt)}`;
    head.append(el('span', `followup-when followup-when-${shade}`, when));
    c.appendChild(head);
    if (job.address) c.appendChild(el('div', 'followup-address', job.address));
    c.appendChild(el('div', 'followup-what', `${item.serviceName} · reminder due ${fmtDay(item.dueAt)}`));
    const words = SR ? SR.message(job, { client: item.client }).text : '';
    if (item.optedOut) {
      c.appendChild(el('div', 'followup-tag followup-optout', 'Asked not to get messages. Ring them if it suits.'));
    } else if (words) {
      c.appendChild(el('p', 'followup-message', words));
    }
    if (item.sentAt) {
      c.appendChild(el('div', 'followup-tag', `Reminder sent by ${item.sentBy === 'email' ? 'email' : 'text'} on ${fmtDay(item.sentAt)}`));
    } else if (item.last) {
      c.appendChild(el('div', 'followup-chase', `${plural(item.attempts, 'try', 'tries')} · last ${fmtShort(item.last.at)}: ${outcomeLabel(item.last.outcome)}`));
    }
    const after = async () => { await render(); refreshBanner(); };
    const who = SR ? SR.contact(job, item.client) : { phone: '', mobile: '', email: '' };
    const tel = who.phone && window.JobDetails && window.JobDetails.telHref ? window.JobDetails.telHref(who.phone) : (who.phone ? `tel:${who.phone.replace(/[^0-9+]/g, '')}` : '');
    const callLink = (cls) => {
      const a = el('a', `btn ${cls}`, 'Call');
      a.href = tel;
      a.dataset.action = 'followup-call';
      return a;
    };

    if (item.level === 'later') {
      const row = el('div', 'followup-actions followup-actions-small');
      row.appendChild(btn('Change date', 'btn-secondary', async () => { if (await SR.changeDate(job.id)) await after(); }, 'svc-reminder-change'));
      row.appendChild(btn('Remove', 'btn-secondary', async () => { if (await SR.remove(job.id)) await after(); }, 'svc-reminder-remove'));
      row.appendChild(btn('Open job', 'btn-secondary', () => { if (window.showJobViewById) window.showJobViewById(job.id); }, 'svc-reminder-open'));
      c.appendChild(row);
      return c;
    }

    // Sent: waiting to hear. No "text again" (the client has it); a call,
    // a booking, or clear it once they have answered.
    if (item.level === 'sent') {
      const row = el('div', 'followup-actions');
      if (tel) row.appendChild(callLink('btn-secondary'));
      row.appendChild(btn('Book', 'btn-outline', () => book(item), 'followup-book'));
      row.appendChild(btn('Clear', 'btn-secondary', async () => { if (await SR.remove(job.id)) await after(); }, 'svc-reminder-remove'));
      c.appendChild(row);
      const row2 = el('div', 'followup-actions followup-actions-small');
      row2.appendChild(btn('Log a call', 'btn-secondary', () => logCall(item, c), 'followup-log'));
      row2.appendChild(btn('Open job', 'btn-secondary', () => { if (window.showJobViewById) window.showJobViewById(job.id); }, 'svc-reminder-open'));
      c.appendChild(row2);
      return c;
    }

    const row1 = el('div', 'followup-actions');
    const via = item.optedOut ? '' : (onPc() && who.email) ? 'email' : (who.mobile ? 'text' : (who.email ? 'email' : ''));
    if (via) {
      row1.appendChild(btn(via === 'email' ? 'Email reminder' : 'Text reminder', 'btn-primary', async () => { if (await SR.sendFromItem(job.id, via)) await after(); }, 'svc-reminder-send'));
    } else if (!item.optedOut) {
      row1.appendChild(el('span', 'followup-nophone', 'No mobile or email on file: ring them'));
    }
    if (tel) row1.appendChild(callLink(via ? 'btn-secondary' : 'btn-primary'));
    row1.appendChild(btn('Book', 'btn-outline', () => book(item), 'followup-book'));
    c.appendChild(row1);

    const row2 = el('div', 'followup-actions followup-actions-small');
    // The words for a text, copied: on a PC, or wherever a link opens nothing.
    if (!item.optedOut && who.mobile && words) {
      row2.appendChild(btn('Copy words', 'btn-secondary', () => { SR.copyWords(words); }, 'svc-reminder-copy'));
    }
    row2.appendChild(btn('Change date', 'btn-secondary', async () => { if (await SR.changeDate(job.id)) await after(); }, 'svc-reminder-change'));
    row2.appendChild(btn('Remove', 'btn-secondary', async () => { if (await SR.remove(job.id)) await after(); }, 'svc-reminder-remove'));
    row2.appendChild(btn('Log a call', 'btn-secondary', () => logCall(item, c), 'followup-log'));
    row2.appendChild(btn('Move to past clients', 'btn-secondary followup-offboard', () => offboardFromItem(item), 'followup-offboard'));
    c.appendChild(row2);
    return c;
  }

  // A service reminder's Book books that service (the refill it was about,
  // not the check in between), and booking ends the reminder (v210 review).
  async function book(item) {
    if (!window.rebookJob) { if (window.showJobViewById) window.showJobViewById(item.job.id); return; }
    const svcId = item.kind === 'service' && item.reminder ? item.reminder.serviceId : '';
    // Logged only once it is really booked: a clash can be cancelled.
    const next = await window.rebookJob(item.job.id, svcId ? { serviceId: svcId } : undefined);
    if (!next) return;
    const fresh = await DB.getJob(item.job.id);
    if (fresh) {
      const f = F.logged(fresh, 'booked', '');
      const closed = item.kind === 'service' && window.ServiceReminders ? window.ServiceReminders.closeFor({ ...fresh, followUp: f }, 'booked') : null;
      await DB.updateJob(fresh.id, { followUp: closed || f });
    }
    refreshBanner();
  }

  // v214 review: the second tap of a double tap on "Log a call" or "Snooze"
  // shut the chooser it had just opened. A tap within 400 ms of it opening
  // leaves it open.
  const TOGGLE_GRACE_MS = 400;
  function chooser(cardEl, title, options, onPick) {
    const old = cardEl.querySelector('.followup-chooser');
    if (old) {
      if (Date.now() - (Number(old.dataset.openedAt) || 0) < TOGGLE_GRACE_MS) return;
      old.remove();
      return;
    }
    const box = el('div', 'followup-chooser');
    box.dataset.openedAt = String(Date.now());
    box.appendChild(el('p', 'followup-chooser-title', title));
    const note = el('input', 'followup-note');
    note.type = 'text';
    note.maxLength = 300;
    note.placeholder = 'Note (optional)';
    if (options[0] && options[0].withNote) box.appendChild(note);
    for (const o of options) {
      const b = btn(o.label, 'btn-secondary', () => { box.remove(); onPick(o, note.value.trim()); }, o.key);
      box.appendChild(b);
    }
    box.appendChild(btn('Cancel', 'btn-secondary followup-cancel', () => box.remove(), 'followup-cancel'));
    cardEl.appendChild(box);
  }

  // v210 review: on a service's client reminder, a call that ends the chase
  // ends the reminder too, and "Asked us to stop messages" turns messages
  // off for the job (the reminder's words tell them to reply STOP).
  const STOP_OUTCOME = { key: 'stop_messages', label: 'Asked us to stop messages' };
  const ENDS_REMINDER = { booked: 'booked', not_interested: 'not interested', moved: 'moved', stop_messages: 'asked to stop' };
  function closingReminder(item, job, f, key) {
    const SR = window.ServiceReminders;
    if (item.kind !== 'service' || !SR || !ENDS_REMINDER[key]) return f;
    return SR.closeFor({ ...job, followUp: f }, ENDS_REMINDER[key]) || f;
  }

  function logCall(item, cardEl) {
    const base = item.kind === 'service' ? F.OUTCOMES.concat([STOP_OUTCOME]) : F.OUTCOMES;
    const opts = base.map((o, i) => Object.assign({}, o, { withNote: i === 0 }));
    chooser(cardEl, 'How did it go?', opts, async (o, note) => {
      const fresh = await DB.getJob(item.job.id);
      if (!fresh) return;
      // "Booked in" asks for the time first (v164). If they back out, the call
      // and its note are still kept, as a call that did not end in a booking.
      if (o.key === 'booked') {
        const svcId = item.kind === 'service' && item.reminder ? item.reminder.serviceId : '';
        const next = window.rebookJob ? await window.rebookJob(fresh.id, svcId ? { serviceId: svcId } : undefined) : null;
        const after = (await DB.getJob(fresh.id)) || fresh;
        const f = F.logged(after, next ? 'booked' : 'no_answer', next ? note : ['Spoke to them, not booked yet', note].filter(Boolean).join(': '));
        await DB.updateJob(fresh.id, { followUp: next ? closingReminder(item, after, f, 'booked') : f });
        if (!next) await render();
        refreshBanner();
        return;
      }
      if (o.key === STOP_OUTCOME.key) {
        const f = F.logged(fresh, o.key, note);
        await DB.updateJob(fresh.id, { followUp: closingReminder(item, fresh, f, o.key), commsOptOut: true });
        toast('Logged. Messages are off for this client\'s job, and the reminder is closed.');
        await render();
        refreshBanner();
        return;
      }
      await DB.updateJob(fresh.id, { followUp: closingReminder(item, fresh, F.logged(fresh, o.key, note), o.key) });
      if (o.offboard) {
        await render();
        await offboardFromItem(Object.assign({}, item, { job: await DB.getJob(fresh.id) }), o.label);
        return;
      }
      toast(o.snoozeDays ? `Logged. It comes back in ${plural(o.snoozeDays, 'day')}.` : 'Logged.');
      await render();
      refreshBanner();
    });
  }

  function snooze(item, cardEl) {
    chooser(cardEl, 'Put it off for', [
      { key: 'snooze-7', label: '1 week', days: 7 },
      { key: 'snooze-14', label: '2 weeks', days: 14 },
      { key: 'snooze-30', label: '1 month', days: 30 },
      { key: 'snooze-90', label: '3 months', days: 90 },
    ], async (o) => {
      const fresh = await DB.getJob(item.job.id);
      await DB.updateJob(fresh.id, { followUp: F.snoozed(fresh, o.days) });
      toast(`Snoozed until ${fmtShort(Date.now() + o.days * DAY)}.`);
      await render();
      refreshBanner();
    });
  }

  async function unsnooze(item) {
    const fresh = await DB.getJob(item.job.id);
    const f = Object.assign({}, fresh.followUp || {});
    delete f.snoozedUntil;
    await DB.updateJob(fresh.id, { followUp: f });
    await render();
    refreshBanner();
  }

  // ---------- offboarding ----------
  async function offboardFromItem(item, reason) {
    if (item.client) return offboardClient(item.client.id, reason);
    // A job with no client record: only this property's chase stops.
    const ok = await askConfirm(
      `${nameOf(item)} will stop showing in Follow-ups and will not be sent due reminders. The job and its report are kept. `
      + 'You can start chasing again from the job.',
      { title: 'Stop following up?', okLabel: 'Stop following up' });
    if (!ok) return;
    const fresh = await DB.getJob(item.job.id);
    const mute = MUTE_REASONS.includes(reason) && !fresh.commsOptOut;
    await DB.updateJob(fresh.id, mute
      ? { followUp: Object.assign(F.stopped(fresh, reason), { mutedByOffboard: true }), commsOptOut: true }
      : { followUp: F.stopped(fresh, reason || 'Stopped by hand') });
    toast(mute ? 'No longer followed up, and automated messages are off.' : 'No longer followed up.');
    await afterChange();
  }

  async function offboardClient(clientId, reason) {
    const client = await DB.getClient(clientId);
    if (!client) return false;
    const label = window.Clients ? window.Clients.labelFor(client) : (client.name || 'This client');
    const why = reason || await pickReason(label);
    if (!why) return false;
    const ok = reason ? await askConfirm(
      `${label} will be hidden from your client list and Follow-ups, and will not be sent due reminders. `
      + 'Their jobs and reports are kept, and you can bring them back from Clients any time.',
      { title: `Move ${label} to past clients?`, okLabel: 'Move' }) : true;
    if (!ok) return false;
    const now = Date.now();
    await DB.saveClient(Object.assign({}, client, { archivedAt: now, archivedReason: why }));
    // Someone who sold up or said no also stops getting automated messages
    // (v164): the office-admin test recorded "we've moved, stop contacting
    // us" and the job still said "Automated messages on". Marked, so bringing
    // them back turns on only what this turned off.
    const mute = MUTE_REASONS.includes(why);
    for (const job of await DB.getJobsForClient(clientId)) {
      const patch = {};
      let f = job.followUp || null;
      // A client reminder a service set (v210) stops with them too.
      const reminderSet = !!(window.ServiceReminders && window.ServiceReminders.isActive(window.ServiceReminders.recordOf(job)));
      if ((job.nextDueAt || reminderSet) && !(f && f.stoppedAt)) f = F.stopped(job, 'Customer offboarded', now);
      if (mute && !job.commsOptOut) {
        patch.commsOptOut = true;
        f = Object.assign({}, f || {}, { mutedByOffboard: true });
      }
      if (f !== (job.followUp || null)) patch.followUp = f;
      if (Object.keys(patch).length) await DB.updateJob(job.id, patch);
    }
    toast(mute ? `${label} is now a past client. Automated messages are off for them.` : `${label} is now a past client.`);
    await afterChange();
    return true;
  }

  // The reason, asked as a short list with "Other" for anything else.
  const MUTE_REASONS = ['Not interested', 'Sold or moved away'];

  function pickReason(label) {
    return new Promise((resolve) => {
      const overlay = el('div', 'tester-feedback');
      overlay.setAttribute('role', 'dialog');
      const box = el('div', 'tester-feedback-card');
      box.appendChild(el('h2', '', `Move ${label} to past clients?`));
      box.appendChild(el('p', 'tester-feedback-sub', 'They are hidden from your client list and Follow-ups and are not sent due reminders. Their jobs and reports are kept, and you can bring them back from Clients any time.'));
      box.appendChild(el('p', 'tester-feedback-label', 'Why?'));
      const done = (v) => { overlay.remove(); resolve(v); };
      for (const r of ['Not interested', 'Sold or moved away', 'No reply for months', 'Went with another company', 'Other']) {
        const b = btn(r, 'btn-secondary full followup-reason', () => done(r), 'offboard-reason');
        box.appendChild(b);
      }
      box.appendChild(btn('Cancel', 'btn-secondary full followup-cancel', () => done(''), 'offboard-cancel'));
      overlay.appendChild(box);
      document.body.appendChild(overlay);
    });
  }

  async function bringBack(clientId) {
    const client = await DB.getClient(clientId);
    if (!client) return false;
    const next = Object.assign({}, client);
    next.archivedAt = null;
    next.archivedReason = '';
    await DB.saveClient(next);
    for (const job of await DB.getJobsForClient(clientId)) {
      const f = job.followUp || {};
      const patch = {};
      if (f.stoppedReason === 'Customer offboarded') patch.followUp = F.resumed(job);
      if (f.mutedByOffboard) {
        patch.commsOptOut = false;
        const g = Object.assign({}, patch.followUp || f);
        delete g.mutedByOffboard;
        patch.followUp = g;
      }
      if (Object.keys(patch).length) await DB.updateJob(job.id, patch);
    }
    toast(`${window.Clients ? window.Clients.labelFor(next) : 'Client'} is back on your books.`);
    await afterChange();
    return true;
  }

  function cleanupCard(s) {
    const c = el('div', 'followup-card followup-cleanup');
    const head = el('div', 'followup-head');
    head.append(el('span', 'followup-name', window.Clients ? window.Clients.labelFor(s.client) : (s.client.name || 'Client')));
    head.append(el('span', 'followup-when', plural(s.jobs, 'job')));
    c.appendChild(head);
    c.appendChild(el('div', 'followup-chase', s.reason));
    const row = el('div', 'followup-actions');
    row.appendChild(btn('Move to past clients', 'btn-primary', () => offboardClient(s.client.id), 'cleanup-offboard'));
    row.appendChild(btn('Open client', 'btn-secondary', () => { if (window.ClientsUI) window.ClientsUI.openClient(s.client.id); }, 'cleanup-open'));
    c.appendChild(row);
    return c;
  }

  async function afterChange() {
    if (view && !view.classList.contains('hidden')) await render();
    refreshBanner();
  }

  // ---------- More menu + home screen line ----------
  function addMoreItem() {
    if (document.getElementById('open-followups-btn')) return;
    const panel = document.querySelector('#more-sheet .more-sheet-panel');
    if (!panel) return;
    const b = el('button', 'more-item');
    b.id = 'open-followups-btn';
    b.innerHTML = '<span>📞</span> Follow-ups <span class="followups-badge hidden" id="followups-more-badge"></span>';
    b.addEventListener('click', () => open('overdue'));
    panel.insertBefore(b, panel.firstChild);
  }

  async function counts() {
    const { jobs, clients } = await load();
    return F.counts(jobs, clients, Date.now());
  }

  async function refreshBanner() {
    try {
      const host = document.querySelector('#view-joblist main.content');
      if (!host || !window.DB) return;
      // v214 review: clients due from a contact import are not in these
      // counts (FollowUps.counts: `imported`); they wait under "Old system".
      const c = await counts();
      const badge = document.getElementById('followups-more-badge');
      const waiting = c.overdue + (c.reminders || 0);
      if (badge) { badge.textContent = n(waiting); badge.classList.toggle('hidden', !waiting); }
      let bar = document.getElementById('followups-banner');
      if (!waiting && !c.soon) { if (bar) bar.remove(); return; }
      if (!bar) {
        bar = el('div', 'card followups-banner');
        bar.id = 'followups-banner';
        bar.setAttribute('role', 'status');
        const text = el('div', 'followups-banner-text');
        text.id = 'followups-banner-text';
        const go = btn('Follow up', 'btn-primary', () => open(bar.dataset.tab || 'overdue'), 'followups-banner-open');
        go.id = 'followups-banner-btn';
        bar.append(text, go);
        host.insertBefore(bar, host.firstChild);
      }
      bar.dataset.tab = waiting ? 'overdue' : 'soon';
      // Red only for customers overdue; a reminder to send is not one (v210 review).
      bar.classList.toggle('followups-banner-bad', c.overdue > 0);
      const parts = [];
      if (c.overdue) parts.push(`${plural(c.overdue, 'client')} overdue for their service`);
      if (c.reminders) parts.push(`${plural(c.reminders, 'reminder')} to send`);
      if (c.soon) parts.push(`${n(c.soon)} due in the next 30 days`);
      document.getElementById('followups-banner-text').textContent = `📞 ${parts.join(' · ')}`;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'follow-ups banner');
    }
  }

  function start() {
    build();
    addMoreItem();
    const list = document.getElementById('view-joblist');
    if (list) {
      let queued = false;
      new MutationObserver(() => {
        if (queued || list.classList.contains('hidden')) return;
        queued = true;
        setTimeout(() => { queued = false; refreshBanner(); }, 300);
      }).observe(list, { attributes: true, attributeFilter: ['class'] });
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshBanner(); });
    // v231: drafts written (or their settings changed): Follow-ups, if open,
    // shows them.
    document.addEventListener('scope-followup-drafts', () => {
      if (view && !view.classList.contains('hidden')) render();
    });
    setTimeout(refreshBanner, 1500);
  }

  window.FollowUpsUI = { open, render, refreshBanner, offboardClient, bringBack, counts };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
