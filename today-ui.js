// ---------------------------------------------------------------------------
// today-ui.js - the Today screen: today's jobs in order, what is next, where to
// drive, and what is still owed from earlier days.
//
// PURPOSE   Screen 1 for a technician in the field. The "All jobs" list answers
//           "what jobs exist?"; this answers "where do I need to be, and when?"
// EXPOSES   window.TodayUI = { render, setTab, getTab, tab names, remaining,
//           remainingWho, getWho, setWho, shownModel, WHO, WHO_KEY }
// DEPENDS   Today (today.js), DB, JobDetails (Call / Directions links, optional),
//           window.showJobViewById, window.Availability (travel, optional).
// TOUCHES   Reads jobs through DB.getJobs. Writes nothing except two
//           localStorage keys: which tab was last open, and (v213, with a
//           team) Mine or Everyone. "Take it" on a job nobody has gives it
//           to you through Team.assignJob, the one path for that.
// TESTS     tests/run-tests.js - "Today" group.
//
// The panel and the Today / All jobs switch are built here rather than in
// index.html, so a stale cached page paired with this fresh script cannot leave
// the screen half-built. All text goes in with textContent.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const TAB_KEY = 'scope-home-tab';
  const TABS = { TODAY: 'today', ALL: 'all' };

  // The test suite's existing list tests look for job rows on the job list, so
  // under ?test=1 the list opens on All jobs unless a test asks for Today.
  const defaultTab = () => (window.IS_TEST ? TABS.ALL : TABS.TODAY);

  function getTab() {
    try {
      const saved = localStorage.getItem(TAB_KEY);
      if (saved === TABS.TODAY || saved === TABS.ALL) return saved;
    } catch (e) { /* storage blocked: fall through to the default */ }
    return defaultTab();
  }

  function setTab(tab) {
    const next = tab === TABS.ALL ? TABS.ALL : TABS.TODAY;
    try { localStorage.setItem(TAB_KEY, next); } catch (e) { /* not essential */ }
    apply();
    if (next === TABS.TODAY) render();
  }

  // ---------- v213 (D8): my day, or everyone's ----------
  // With a team (two or more technicians, team.js) each person's Today is
  // their own jobs, with a small "Mine / Everyone" switch kept on this
  // device. Today's jobs that nobody has yet are listed under "Not assigned
  // yet", to open and, where the server lets this person, to take. With one
  // technician, or nobody signed in, Today is exactly v212's.
  const WHO_KEY = 'scope.today.who.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  const WHO = { MINE: 'mine', ALL: 'all' };
  const WAITING_SHOWN = 5;
  function getWho() {
    try { if (localStorage.getItem(WHO_KEY) === WHO.ALL) return WHO.ALL; } catch (e) { /* storage blocked: mine */ }
    return WHO.MINE;
  }
  function setWho(who) {
    try { localStorage.setItem(WHO_KEY, who === WHO.ALL ? WHO.ALL : WHO.MINE); } catch (e) { /* this visit only */ }
    render();
  }
  const isSubUser = () => !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());
  // { on, me, who }. on: a team, and someone signed in for "mine" to mean.
  function teamView(jobs) {
    const T = window.Team;
    const me = T ? T.me() : '';
    const on = !!T && !!me && !isSubUser() && T.isTeamMode(jobs);
    return { on, me, who: on ? getWho() : WHO.ALL };
  }
  // What Today shows, worked out once for the screen and the badge alike:
  // { view, model, waiting } (waiting: today's jobs nobody has, for Mine).
  function shownModel(jobs, now) {
    const list = Array.isArray(jobs) ? jobs.filter(Boolean) : [];
    const view = teamView(list);
    const D = window.Today;
    if (!view.on) return { view, model: D.build(list, now), waiting: [] };
    const T = window.Team;
    if (view.who === WHO.ALL) return { view, model: D.build(list, now, { personOf: T.personOf }), waiting: [] };
    const start = D.startOfDay(now);
    const end = D.addDays(start, 1);
    const waiting = list.filter((j) => !T.personOf(j) && typeof j.scheduledAt === 'number' && j.scheduledAt >= start && j.scheduledAt < end && j.status !== 'completed')
      .sort((a, b) => (a.scheduledAt - b.scheduledAt) || String(a.name || '').localeCompare(String(b.name || '')));
    return { view, model: D.build(list.filter((j) => T.personOf(j) === view.me), now), waiting };
  }

  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    });
    (children || []).forEach((c) => c && node.appendChild(c));
    return node;
  }

  function view() { return document.getElementById('view-joblist'); }

  // ---------- Structure: the switch and the panel, built once ----------
  function install() {
    const v = view();
    if (!v) return false;
    if (document.getElementById('today-panel')) return true;
    const content = v.querySelector('.content');
    if (!content) return false;

    const tabs = el('div', { id: 'home-tabs', class: 'home-tabs', role: 'tablist', 'aria-label': 'Home screen' }, [
      el('button', { type: 'button', id: 'home-tab-today', class: 'home-tab', role: 'tab', text: 'Today' }),
      el('button', { type: 'button', id: 'home-tab-all', class: 'home-tab', role: 'tab', text: 'All jobs' }),
    ]);
    tabs.querySelector('#home-tab-today').addEventListener('click', () => setTab(TABS.TODAY));
    tabs.querySelector('#home-tab-all').addEventListener('click', () => setTab(TABS.ALL));

    const panel = el('div', { id: 'today-panel', class: 'today-panel' });
    content.insertBefore(tabs, content.firstChild);
    const form = content.querySelector('#job-form');
    if (form && form.nextSibling) content.insertBefore(panel, form.nextSibling); else content.appendChild(panel);
    apply();
    return true;
  }

  function apply() {
    const v = view();
    if (!v) return;
    const tab = getTab();
    v.classList.toggle('home-today', tab === TABS.TODAY);
    const t = document.getElementById('home-tab-today');
    const a = document.getElementById('home-tab-all');
    if (t && a) {
      t.classList.toggle('active', tab === TABS.TODAY);
      a.classList.toggle('active', tab === TABS.ALL);
      t.setAttribute('aria-selected', String(tab === TABS.TODAY));
      a.setAttribute('aria-selected', String(tab === TABS.ALL));
    }
    // Tells the bottom tab bar which of its two list tabs to light.
    document.dispatchEvent(new Event('scope-hometab'));
  }

  // ---------- Rendering ----------
  const STATUS_WORD = { new: 'New', in_progress: 'In progress', review: 'Report to finish', completed: 'Done' };

  function openJob(job) {
    if (window.showJobViewById) window.showJobViewById(job.id);
  }

  // v229: one Start at a time from the cards (a double tap opened the
  // inspection's agreement twice).
  let startingFromCard = false;

  function actionLabel(job) {
    switch (job.status) {
      case 'in_progress': return 'Continue';
      case 'review': return 'Report';
      case 'completed': return 'View';
      default: return 'Start';
    }
  }

  function linkButton(text, href, label) {
    const a = el('a', { class: 'today-btn', href, text, 'aria-label': label });
    if (/^https?:/.test(href)) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
    return a;
  }

  // v213: who is doing it, on Everyone's day: their initials on their
  // colour and their name ("Not assigned yet" for nobody).
  function whoTag(job) {
    const T = window.Team;
    const person = T.personOf(job);
    const dot = el('span', { class: `team-dot team-dot-small${person ? '' : ' team-dot-none'}`, 'aria-hidden': 'true', text: person ? T.initialsFor(person) : '' });
    if (person) dot.style.setProperty('--person', T.colourFor(person));
    const mine = person && person === T.me();
    return el('span', { class: 'today-who', 'data-person': person }, [dot, document.createTextNode(person ? (mine ? 'You' : T.label(person)) : 'Not assigned yet')]);
  }

  function jobCard(item, isNext, view) {
    const { job } = item;
    const T = window.Today;
    const card = el('div', { class: `today-item${isNext ? ' today-next' : ''}${item.done ? ' today-done' : ''}`, 'data-job': job.id || '' });
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.addEventListener('click', () => openJob(job));
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openJob(job); } });

    const timeCol = el('div', { class: 'today-time' }, [
      el('span', { class: 'today-start', text: T.timeLabel(item.startAt) }),
      el('span', { class: 'today-len', text: T.durationLabel(item.durationMins) }),
    ]);

    const head = el('div', { class: 'today-head' }, [
      el('span', { class: 'today-name', text: job.name || job.address || 'Unnamed job' }),
      el('span', { class: `status-badge small status-${window.HtmlSafe ? window.HtmlSafe.token(job.status, 'new') : 'new'}`, text: STATUS_WORD[job.status] || 'New' }),
    ]);
    const body = el('div', { class: 'today-body' }, [head]);
    if (isNext) body.insertBefore(el('span', { class: 'today-flag', text: item.active ? 'In progress now' : 'Next up' }), head);
    // v210: what the job is, in the service's colour (services.js). The same
    // words as Home, so an old job reads as it does there.
    const what = window.Home && window.Home.jobTypeLabel ? window.Home.jobTypeLabel(job) : '';
    if (what) {
      const dot = el('span', { class: 'svc-dot', 'aria-hidden': 'true' });
      const colour = window.Services && window.Services.colourVar ? window.Services.colourVar(job) : '';
      if (colour) dot.style.setProperty('--svc', colour);
      body.appendChild(el('span', { class: 'today-service' }, [dot, document.createTextNode(what)]));
    }
    if (job.address) body.appendChild(el('span', { class: 'today-address', text: job.address }));
    if (view && view.on && view.who === WHO.ALL) body.appendChild(whoTag(job));

    // What the day looks like around this job, in plain words.
    const notes = [];
    if (item.overlaps) notes.push({ text: `Clashes with the job before it (${T.durationLabel(-item.gapMins)} overlap)`, level: 'warn' });
    else if (item.tight) notes.push({ text: `Tight: ${T.durationLabel(item.travelMins)} drive, only ${T.durationLabel(item.gapMins)} between jobs`, level: 'warn' });
    else if (item.travelMins !== null) notes.push({ text: `${T.durationLabel(item.travelMins)} drive from the job before`, level: '' });
    if (item.lateByMins) notes.push({ text: `Not started, ${T.durationLabel(item.lateByMins)} past its time`, level: 'late' });
    // v228: "On my way" was opened for it today (quick-texts.js).
    const omwSent = window.OnMyWay ? window.OnMyWay.lastToday(job, Date.now()) : null;
    if (omwSent) notes.push({ text: `"On my way" ${omwSent.via === 'copy' ? 'copied' : 'opened'} at ${T.timeLabel(omwSent.at)}${omwSent.etaAt ? `, saying about ${T.timeLabel(omwSent.etaAt)}` : ''}`, level: '' });
    notes.forEach((n) => body.appendChild(el('span', { class: `today-note${n.level ? ' today-note-' + n.level : ''}`, text: n.text })));

    const actions = el('div', { class: 'today-actions' });
    const open = el('button', { type: 'button', class: 'today-btn today-btn-primary', text: actionLabel(job) });
    open.addEventListener('click', async (e) => {
      e.stopPropagation();
      // "Report" opens the report, not the job under it (overnight run, 29 Nov 2026).
      if (job.status === 'review' && window.ReportUI && window.ReportUI.openReview) {
        if (window.showJobViewById) await window.showJobViewById(job.id);
        window.ReportUI.openReview(job.id);
        return;
      }
      // v229 (Option A): "Start" on a timber pest inspection starts it,
      // with no second "Start inspection" on the job's screen (app.js
      // startInspectionFor decides; anything it does not start is left on
      // the job's screen, as before).
      if (job.status !== 'in_progress' && job.status !== 'completed' && window.startInspectionFor) {
        if (startingFromCard) return;
        startingFromCard = true;
        try { await window.startInspectionFor(job.id); } catch (err) { if (window.ErrorLog) window.ErrorLog.note(err, 'Today: Start'); } finally { startingFromCard = false; }
        return;
      }
      openJob(job);
    });
    actions.appendChild(open);
    if (window.JobDetails) {
      const tel = window.JobDetails.telHref(job.clientPhone);
      if (tel) actions.appendChild(linkButton('Call', tel, `Call ${job.name || 'the client'}`));
      const dir = window.JobDetails.directionsUrl(job);
      if (dir) actions.appendChild(linkButton('Directions', dir, `Directions to ${job.address || job.name || 'the job'}`));
    }
    // v228: "On my way" for a job not started yet with a mobile on file
    // (quick-texts.js): the text opens in the phone's own Messages; the
    // person presses send. Never for a subcontractor.
    if (window.OnMyWay && window.OnMyWay.canOffer(job, Date.now())) {
      const omw = el('button', { type: 'button', class: 'today-btn today-omw', 'data-omw': job.id || '', text: 'On my way', 'aria-label': `On my way: text ${job.name || 'the client'} when you will get there` });
      omw.addEventListener('click', (e) => { e.stopPropagation(); window.OnMyWay.open(job.id); });
      // Enter on it is for it, not for the card around it (which opens the job).
      omw.addEventListener('keydown', (e) => e.stopPropagation());
      actions.appendChild(omw);
    }
    if (window.JobDetails) {
      // A link inside a tappable card must not also open the job.
      actions.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => e.stopPropagation()));
    }
    body.appendChild(actions);

    card.appendChild(timeCol);
    card.appendChild(body);
    return card;
  }

  function dayLabel(ts) {
    return new Date(ts).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
  }

  function summaryText(model, view) {
    const s = model.summary;
    // v213: whose day it is, with a team.
    const mine = view && view.on && view.who === WHO.MINE;
    const all = view && view.on && view.who === WHO.ALL;
    if (!s.count) return mine ? 'Nothing booked for you today' : 'Nothing booked today';
    const lead = mine ? 'Your day: ' : (all ? 'Everyone: ' : '');
    return lead + summaryParts(model);
  }

  function summaryParts(model) {
    const T = window.Today;
    const s = model.summary;
    const parts = [`${s.count} job${s.count === 1 ? '' : 's'}`];
    if (s.doneCount) parts.push(`${s.doneCount} done`);
    // A day that runs past midnight says so: "8am to 12:59am Fri", not a
    // finish that reads as before the start.
    const endsOtherDay = new Date(s.lastEndAt).toDateString() !== new Date(s.firstAt).toDateString();
    const endDay = endsOtherDay ? ` ${new Date(s.lastEndAt).toLocaleDateString('en-AU', { weekday: 'short' })}` : '';
    parts.push(`${T.timeLabel(s.firstAt)} to ${T.timeLabel(s.lastEndAt)}${endDay}`);
    if (s.travelMins) parts.push(`about ${T.durationLabel(s.travelMins)} driving`);
    return parts.join(' · ');
  }

  function section(title) {
    return el('h2', { class: 'today-section-title', text: title });
  }

  function overdueRow(job) {
    const when = new Date(job.scheduledAt);
    const label = `${when.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}, ${window.Today.timeLabel(job.scheduledAt)}`;
    const row = el('div', { class: 'today-owed' }, [
      el('span', { class: 'today-owed-name', text: job.name || job.address || 'Unnamed job' }),
      el('span', { class: 'today-owed-when', text: `Was ${label} · ${STATUS_WORD[job.status] || 'New'}` }),
    ]);
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.addEventListener('click', () => openJob(job));
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openJob(job); } });
    return row;
  }

  function goAll(statusFilter) {
    setTab(TABS.ALL);
    const chip = document.querySelector(`.status-filter-chip[data-status="${statusFilter || 'all'}"]`);
    if (chip) chip.click();
  }

  // v213: "Mine / Everyone", beside the date.
  function whoSwitch(view) {
    const box = el('div', { class: 'today-who-switch', id: 'today-who', role: 'group', 'aria-label': 'Whose jobs to show' });
    [[WHO.MINE, 'Mine'], [WHO.ALL, 'Everyone']].forEach(([who, label]) => {
      const on = view.who === who;
      const b = el('button', { type: 'button', class: `today-who-btn${on ? ' active' : ''}`, 'data-who': who, 'aria-pressed': String(on), text: label });
      b.addEventListener('click', () => { if (getWho() !== who) setWho(who); });
      box.appendChild(b);
    });
    return box;
  }

  // v213: today's jobs nobody has yet, under Mine. A row opens the job;
  // "Take it" makes it this person's, through the one path for giving a
  // job to someone (team.js), and only where the server lets them.
  async function take(job, button) {
    const T = window.Team;
    if (!T || !T.assignJob) return;
    button.disabled = true;
    let ok = false;
    try {
      ok = await T.assignJob(job.id, T.me(), { quiet: true });
    } finally {
      button.disabled = false;
    }
    if (!ok) return;
    if (window.Common && window.Common.toast) window.Common.toast(`${job.name || 'The job'} is yours now.`);
    // The job moves up into your list, under the finger: the second tap of a
    // double tap must not open it (dialog.js, v211). Armed now, and again
    // each time the day is drawn again in the next moment (render, below).
    guardDrawsUntil = Date.now() + 1500;
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    if (window.renderJobListPublic) await window.renderJobListPublic();
    else await render();
  }
  let guardDrawsUntil = 0;
  function waitingRow(job) {
    const T = window.Team;
    const where = String(job.address || '').split(',').slice(-1)[0].replace(/\b(NSW|VIC|QLD|SA|WA|TAS|ACT|NT)\b\s*\d{4}\s*$/i, '').trim();
    const row = el('div', { class: 'today-owed today-waiting', 'data-job': job.id }, [
      el('span', { class: 'today-waiting-words' }, [
        el('span', { class: 'today-owed-name', text: job.name || job.address || 'Unnamed job' }),
        el('span', { class: 'today-owed-when', text: [window.Today.timeLabel(job.scheduledAt), where].filter(Boolean).join(' · ') }),
      ]),
    ]);
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.addEventListener('click', () => openJob(job));
    row.addEventListener('keydown', (e) => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openJob(job); } });
    if (T.canReassign(job, T.me())) {
      const b = el('button', { type: 'button', class: 'today-btn today-take', 'data-take': job.id, text: 'Take it', 'aria-label': `Take ${job.name || 'this job'}: make it your job` });
      b.addEventListener('click', (e) => { e.stopPropagation(); take(job, b); });
      row.appendChild(b);
    } else if (T.canAsk && T.canAsk(job, T.me()) && window.JobRequests) {
      // v217: the owner has this technician ask for jobs nobody has
      // (permissions.js takeUnassigned off): a request, not a take.
      if (window.JobRequests.mineFor(job.id)) {
        row.appendChild(el('span', { class: 'today-asked', 'data-asked': job.id, text: 'Asked the owner' }));
      } else {
        const b = el('button', { type: 'button', class: 'today-btn today-take today-ask', 'data-ask': job.id, text: 'Ask for it', 'aria-label': `Ask the owner for ${job.name || 'this job'}` });
        b.addEventListener('click', async (e) => {
          e.stopPropagation();
          b.disabled = true;
          try { await window.JobRequests.ask(job, T.me()); } finally { b.disabled = false; }
          await render();
        });
        row.appendChild(b);
      }
    }
    return row;
  }

  function buildPanel(shown, now) {
    const { model, view, waiting } = shown;
    const T = window.Today;
    const frag = document.createDocumentFragment();
    const mine = view.on && view.who === WHO.MINE;

    const dateLine = el('h2', { class: 'today-date', text: dayLabel(now) });
    frag.appendChild(el('div', { class: 'today-header' }, [
      view.on ? el('div', { class: 'today-header-top' }, [dateLine, whoSwitch(view)]) : dateLine,
      el('p', { class: 'today-summary', id: 'today-summary', text: summaryText(model, view) }),
    ]));

    if (model.items.length) {
      // v213 review (U10): under Everyone, "Next up" is yours, not whoever's
      // job comes first: a flag on Sam's 8am read as "you are next at Sam's".
      let next = model.next;
      if (view.on && view.who === WHO.ALL && window.Team) {
        const ownNow = (it) => window.Team.personOf(it.job) === view.me;
        next = model.items.find((it) => it.active && ownNow(it))
          || model.items.find((it) => !it.done && it.endAt > now && ownNow(it))
          || null;
      }
      model.items.forEach((item) => frag.appendChild(jobCard(item, next === item, view)));
    } else if (window.SyncState && window.SyncState.isFirstSync() && !model.overdue.length) {
      // The first sync is still fetching: the day is on its way, not empty.
      frag.appendChild(window.SyncState.skeletonCards(2));
    } else {
      const empty = el('div', { class: 'today-empty card' }, [
        el('p', { text: mine ? 'Nothing is booked for you today.' : 'Nothing is booked for today.' }),
      ]);
      const row = el('div', { class: 'row gap' });
      const add = el('button', { type: 'button', id: 'today-new-job', class: 'btn btn-primary flex1', text: '+ New job' });
      add.addEventListener('click', () => { const b = document.getElementById('new-job-btn'); if (b) b.click(); });
      const sched = el('button', { type: 'button', id: 'today-open-scheduler', class: 'btn btn-secondary flex1', text: 'Open diary' });
      sched.addEventListener('click', () => { const b = document.getElementById('open-scheduler-btn'); if (b) b.click(); });
      row.appendChild(add); row.appendChild(sched);
      empty.appendChild(row);
      frag.appendChild(empty);
    }

    if (waiting.length) {
      frag.appendChild(section('Not assigned yet'));
      const box = el('div', { class: 'today-waiting-list', id: 'today-waiting' });
      waiting.slice(0, WAITING_SHOWN).forEach((job) => box.appendChild(waitingRow(job)));
      frag.appendChild(box);
      if (waiting.length > WAITING_SHOWN) frag.appendChild(el('p', { class: 'today-more', text: `and ${waiting.length - WAITING_SHOWN} more under Everyone` }));
    }

    if (model.overdue.length) {
      frag.appendChild(section('Still owed from earlier days'));
      model.overdue.forEach((job) => frag.appendChild(overdueRow(job)));
      if (model.overdueMore) frag.appendChild(el('p', { class: 'today-more', text: `and ${model.overdueMore} more in All jobs` }));
    }

    // Tomorrow, in one line, because that is when the reminders are for.
    const tm = model.tomorrow;
    const tomorrowLine = el('div', { class: 'today-tomorrow' });
    tomorrowLine.appendChild(el('span', {
      class: 'today-tomorrow-text',
      text: mine
        ? (tm.length ? `Tomorrow: you have ${tm.length} job${tm.length === 1 ? '' : 's'}, first at ${T.timeLabel(tm[0].scheduledAt)}` : 'Nothing booked for you tomorrow')
        : (tm.length ? `Tomorrow: ${tm.length} job${tm.length === 1 ? '' : 's'}, first at ${T.timeLabel(tm[0].scheduledAt)}` : 'Nothing booked for tomorrow'),
    }));
    const diary = el('button', { type: 'button', id: 'today-tomorrow-diary', class: 'link-btn', text: 'Diary' });
    diary.addEventListener('click', () => { const b = document.getElementById('open-scheduler-btn'); if (b) b.click(); });
    tomorrowLine.appendChild(diary);
    frag.appendChild(tomorrowLine);

    if (model.unbooked) {
      const n = model.unbooked;
      const u = el('button', {
        type: 'button', id: 'today-unbooked', class: 'link-btn today-unbooked',
        text: mine
          ? `${n} of your new jobs ${n === 1 ? 'has' : 'have'} no time booked yet`
          : `${n} new job${n === 1 ? ' has' : 's have'} no time booked yet`,
      });
      u.addEventListener('click', () => {
        // v213 review (M10): All jobs opens under the finger; the second tap
        // of a double tap must not open the job card drawn there (dialog.js).
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        goAll('new');
        // Yours (D9's "Mine" on the job list), as counted here.
        if (mine) { const chip = document.querySelector('#job-technician-filters .status-filter-chip[data-technician="mine"]'); if (chip) chip.click(); }
      });
      frag.appendChild(u);
    }
    return frag;
  }

  // The badge's count, and whose it is (v213), for the tab bar.
  function setRemaining(shown) {
    const left = shown.model.items.filter((it) => !it.done).length;
    const whose = shown.view.on ? shown.view.who : '';
    const changed = left !== window.TodayUI.remaining || whose !== window.TodayUI.remainingWho;
    window.TodayUI.remaining = left;
    window.TodayUI.remainingWho = whose;
    return changed;
  }

  let rendering = false;
  let again = false;
  let pendingJobs;
  // v211: the badge on the Today tab counts what is left today whichever list
  // is showing. It was only worked out while Today was the list on screen, so
  // a phone left on All jobs showed no badge (0) with a job booked today.
  async function countRemaining(jobsOverride) {
    try {
      const jobs = Array.isArray(jobsOverride) ? jobsOverride : await window.DB.getJobs();
      // v213: what Today would show (yours, with a team), not every job.
      if (setRemaining(shownModel(jobs, Date.now()))) document.dispatchEvent(new Event('scope-today-updated'));
    } catch (e) { /* the badge keeps its last count */ }
  }

  async function render(jobsOverride) {
    if (!install()) return;
    apply();
    if (getTab() !== TABS.TODAY) { await countRemaining(jobsOverride); return; }
    // A call that arrives mid-render is not dropped: the latest one wins and runs
    // as soon as the current one finishes.
    if (rendering) { again = true; pendingJobs = jobsOverride; return; }
    rendering = true;
    try {
      const jobs = Array.isArray(jobsOverride) ? jobsOverride : await window.DB.getJobs();
      const now = Date.now();
      const shown = shownModel(jobs, now);
      // Jobs left to do today, for the badge on the Today tab: the ones
      // shown (v213: yours, with a team, unless Everyone is picked).
      setRemaining(shown);
      document.dispatchEvent(new Event('scope-today-updated'));
      const panel = document.getElementById('today-panel');
      if (!panel) return;
      panel.textContent = '';
      panel.appendChild(buildPanel(shown, now));
      if (Date.now() < guardDrawsUntil) {
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
      }
    } catch (err) {
      if (window.ErrorLog) window.ErrorLog.note(err, 'today: render');
      const panel = document.getElementById('today-panel');
      if (panel) {
        panel.textContent = '';
        panel.appendChild(el('p', { class: 'today-empty card', text: 'Could not build today. Your jobs are safe; open All jobs.' }));
      }
    } finally {
      rendering = false;
      if (again) { again = false; const next = pendingJobs; pendingJobs = undefined; render(next); }
    }
  }

  // A sync starting or finishing can change what belongs here (placeholders -> jobs).
  document.addEventListener('scope-sync-state', () => {
    const panel = document.getElementById('today-panel');
    if (panel && panel.offsetParent !== null) render();
  });
  // v217: "Ask for it" becomes "Asked the owner", and back after a Cancel.
  // v226 (APPR-7, bug hunt on v225): drawn again whenever Today is showing,
  // not only while its "waiting" list is. A request approved after that list
  // had gone (the job given to you) did not show in "Your day" until you
  // changed tabs.
  document.addEventListener('scope-job-requests', () => {
    const panel = document.getElementById('today-panel');
    if (panel && panel.offsetParent !== null) render();
  });
  // v228: "On my way" was opened: the card says when.
  document.addEventListener('scope-quick-texts', () => {
    const panel = document.getElementById('today-panel');
    if (panel && panel.offsetParent !== null) render();
  });

  // While the screen is open, keep "next up" and "past its time" current.
  setInterval(() => {
    const panel = document.getElementById('today-panel');
    if (panel && panel.offsetParent !== null && !document.hidden) render();
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    const panel = document.getElementById('today-panel');
    if (!document.hidden && panel && panel.offsetParent !== null) render();
  });

  window.TodayUI = {
    render, setTab, getTab, install, TABS, remaining: 0,
    // v213 (D8): whose the count is ('mine', 'all', or '' with no team),
    // and the Mine / Everyone choice.
    remainingWho: '', getWho, setWho, shownModel, WHO, WHO_KEY,
  };
})();
