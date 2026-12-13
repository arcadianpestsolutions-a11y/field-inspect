// ---------------------------------------------------------------------------
// unavailability.js - blocked-out time (v200, migration 054).
//
// PURPOSE   Tal: "It should be very easy to block out unavailability so
//           things are not scheduled when a person can't commit to the job."
//           A block is a stretch of time one person, or the whole business,
//           cannot take work: all day, a morning, an afternoon, set hours, or
//           the same time every week. The diary shows them, the free-slot
//           finder and the booking assistant skip them, and booking a job
//           into one asks first (Scheduler.confirmNoOverlap).
// EXPOSES   window.Unavailability = { refresh, all, add, remove, occurrences,
//           conflictsFor, forDay, describe, whoLabel, currentEmail, canEdit,
//           personFor, blockedIntervals, open, jobsInTheWay, REASONS, PRESETS }
//           Blocking out someone over a job already booked for them asks
//           first (v211), and the diary marks that job.
// DEPENDS   supabaseClient (public.unavailability), Org (names, admin), Sync
//           (who is signed in), Common. Works offline: a block is kept on the
//           phone first and sent when there is signal.
// TESTS     tests/run-tests.js - "Unavailability" group.
//
// WHOSE TIME A JOB NEEDS. The person it is assigned to. A job given to
// nobody is done by whoever is booking it in a one-person business, so it is
// checked against the signed-in person's own blocks. Blocks for the whole
// business (person '') apply to every job.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const DAY = 86400000;
  const KEY = 'scope.unavailability.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  const REASONS = ['Leave', 'Sick', 'Appointment', 'Training', 'Day off', 'Other'];
  // Morning and afternoon as a tradie means them.
  const PRESETS = { allDay: null, morning: [7 * 60, 12 * 60], afternoon: [12 * 60, 17 * 60] };

  const lower = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const toast = (m) => (window.Common ? window.Common.toast(m) : null);

  // ---------- the phone's copy ----------
  function load() {
    try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function save(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { /* private window: held in memory below */ }
    memory = list;
  }
  let memory = null;
  const blocks = () => (memory || (memory = load()));

  const asSub = () => !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());
  function currentEmail() {
    const u = window.Sync && window.Sync.currentUser ? window.Sync.currentUser() : null;
    if (u && u.email) return lower(u.email);
    if (window.IS_DEMO) {
      // The demo seen as a subcontractor is Jordan, not Sam (v202).
      const st = asSub() && window.Subcontractor.state ? window.Subcontractor.state() : null;
      return lower((st && st.me && st.me.email) || 'sam@samplepest.example');
    }
    return '';
  }
  const isAdmin = () => {
    // A subcontractor blocks out their own time only, the demo included: the
    // demo let one block out somebody else's (twenty-tester run, v202).
    if (asSub()) return false;
    if (window.IS_DEMO || window.IS_TEST) return true;
    return !!(window.Sync && window.Sync.isAdmin && window.Sync.isAdmin());
  };
  // Your own time, or anyone's if you run the business. The server says the
  // same (migration 054); this only decides what to offer.
  const canEdit = (b) => isAdmin() || (!!b && lower(b.personEmail) === currentEmail() && !!currentEmail());

  function whoLabel(email) {
    const e = lower(email);
    if (!e) return 'Everyone';
    if (e === currentEmail()) return 'You';
    if (window.Org && window.Org.nameFor) return window.Org.nameFor(e);
    return e;
  }

  const fmtTime = (ts) => new Date(ts).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(' ', '');
  const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
  const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

  // "Leave · Thu 4 Dec to Fri 5 Dec", "Every Saturday · all day",
  // "Appointment · Tue 2 Dec, 1pm to 3pm".
  function describe(b) {
    if (!b) return '';
    const reason = b.reason ? `${b.reason} · ` : '';
    const s = b.startsAt;
    const lastDay = b.allDay ? b.endsAt - 1 : b.endsAt;
    if (b.repeatWeekly) {
      return `${reason}every ${WEEKDAYS[new Date(s).getDay()].replace(/s$/, '')}, ${b.allDay ? 'all day' : `${fmtTime(s)} to ${fmtTime(b.endsAt)}`}`;
    }
    const oneDay = new Date(s).toDateString() === new Date(lastDay).toDateString();
    if (b.allDay) return `${reason}${oneDay ? `${fmtDay(s)}, all day` : `${fmtDay(s)} to ${fmtDay(lastDay)}`}`;
    return `${reason}${fmtDay(s)}, ${fmtTime(s)} to ${oneDay ? fmtTime(b.endsAt) : `${fmtDay(b.endsAt)} ${fmtTime(b.endsAt)}`}`;
  }

  // ---------- the arithmetic (pure: tests call these directly) ----------
  // Every time a block covers between from and to, as { block, from, to }.
  // A weekly block repeats on its weekday from its first week on, stepped
  // with the calendar so the clocks changing does not move it an hour.
  function occurrences(list, from, to) {
    const out = [];
    for (const b of list || []) {
      if (!b || b.deletedAt) continue;
      if (!b.repeatWeekly) {
        if (b.startsAt < to && b.endsAt > from) out.push({ block: b, from: b.startsAt, to: b.endsAt });
        continue;
      }
      const s0 = new Date(b.startsAt);
      const len = b.endsAt - b.startsAt;
      // First week that could reach `from`.
      let k = Math.max(0, Math.floor((from - b.endsAt) / (7 * DAY)));
      for (let guard = 0; guard < 600; guard++, k++) {
        const s = new Date(s0.getFullYear(), s0.getMonth(), s0.getDate() + 7 * k, s0.getHours(), s0.getMinutes()).getTime();
        if (s >= to) break;
        const e = s + len;
        if (e > from) out.push({ block: b, from: s, to: e });
      }
    }
    return out.sort((x, y) => x.from - y.from);
  }

  // The blocks that stop `email` working between start and end: theirs and
  // the whole business's.
  function conflictsFor(email, start, end, list) {
    const e = lower(email);
    return occurrences(list || blocks(), start, end).filter((o) => !o.block.personEmail || (e && lower(o.block.personEmail) === e));
  }

  // Whose time a job needs (see the top of this file).
  function personFor(job) {
    return lower(job && job.assignedTo) || currentEmail();
  }

  // [{from, to}] for the free-slot finder: the business's blocks and this
  // person's own.
  function blockedIntervals(email, from, to, list) {
    return conflictsFor(email, from, to, list).map((o) => ({ from: o.from, to: o.to }));
  }

  // Everyone's blocks touching a day, for the diary.
  function forDay(date, list) {
    const d = new Date(date);
    const from = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const to = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    return occurrences(list || blocks(), from, to);
  }

  // ---------- server ----------
  const client = () => (window.IS_DEMO || window.IS_TEST ? null : (window.supabaseClient || null));
  const toRow = (b) => ({
    id: b.id, person_email: lower(b.personEmail), starts_at: b.startsAt, ends_at: b.endsAt,
    all_day: !!b.allDay, repeat_weekly: !!b.repeatWeekly, reason: String(b.reason || '').slice(0, 120),
    created_by_email: lower(b.createdByEmail), created_at: b.createdAt, updated_at: b.updatedAt, deleted_at: b.deletedAt || null,
  });
  const fromRow = (r) => ({
    id: r.id, personEmail: lower(r.person_email), startsAt: Number(r.starts_at), endsAt: Number(r.ends_at),
    allDay: !!r.all_day, repeatWeekly: !!r.repeat_weekly, reason: r.reason || '', createdByEmail: r.created_by_email || '',
    createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), deletedAt: r.deleted_at ? Number(r.deleted_at) : null,
  });

  async function push(b) {
    const c = client();
    if (!c) return false;
    const { error } = await c.from('unavailability').upsert(toRow(b), { onConflict: 'id' });
    if (error) {
      // A database without migration 054: keep it on the phone, say nothing.
      if (!/does not exist|schema cache|could not find/i.test(error.message || '') && window.ErrorLog) window.ErrorLog.note(error, 'unavailability: save');
      return false;
    }
    return true;
  }

  // What the server has, plus anything made here that has not reached it.
  async function refresh() {
    const c = client();
    if (!c) return blocks();
    // Signed out, the server answers with nothing (row-level security), and
    // that must not wipe the phone's copy.
    if (!(window.Sync && window.Sync.currentUser && window.Sync.currentUser())) return blocks();
    const pending = blocks().filter((b) => b.pending);
    for (const b of pending) if (await push(b)) b.pending = false;
    const since = Date.now() - 60 * DAY;
    const { data, error } = await c.from('unavailability').select('*').is('deleted_at', null)
      .or(`ends_at.gte.${since},repeat_weekly.eq.true`).order('starts_at');
    if (error) { save(blocks()); return blocks(); }
    const server = (data || []).map(fromRow);
    const ids = new Set(server.map((b) => b.id));
    const stillPending = pending.filter((b) => b.pending && !ids.has(b.id));
    save(server.concat(stillPending));
    document.dispatchEvent(new Event('scope-unavailability'));
    return blocks();
  }

  function uid() {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    return 'un_' + Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
  }

  async function add({ personEmail, startsAt, endsAt, allDay, repeatWeekly, reason }) {
    if (!(endsAt > startsAt)) throw new Error('The end has to be after the start.');
    if (repeatWeekly && endsAt - startsAt > DAY) throw new Error('A weekly block can be one day at most.');
    if (endsAt - startsAt > 400 * DAY) throw new Error('That is more than a year. Block it out in shorter stretches.');
    const now = Date.now();
    const b = {
      id: uid(), personEmail: lower(personEmail), startsAt, endsAt, allDay: !!allDay, repeatWeekly: !!repeatWeekly,
      reason: String(reason || '').trim().slice(0, 120), createdByEmail: currentEmail(), createdAt: now, updatedAt: now,
      deletedAt: null, pending: true,
    };
    if (!canEdit(b)) throw new Error('Only the business owner can block out time for someone else.');
    save(blocks().concat(b));
    if (await push(b)) { b.pending = false; save(blocks()); }
    document.dispatchEvent(new Event('scope-unavailability'));
    return b;
  }

  async function remove(id) {
    const b = blocks().find((x) => x.id === id);
    if (!b) return false;
    if (!canEdit(b)) throw new Error('Only the business owner can change someone else\'s time.');
    b.deletedAt = Date.now();
    b.updatedAt = b.deletedAt;
    b.pending = true;
    save(blocks());
    if (await push(b)) { save(blocks().filter((x) => x.id !== id)); }
    document.dispatchEvent(new Event('scope-unavailability'));
    return true;
  }

  // ---------- the demo ----------
  // One sample block, so the diary shows what a blocked day looks like.
  if (window.IS_DEMO && !blocks().length) {
    try {
      if (!localStorage.getItem(KEY + ':seeded')) {
        const t = new Date();
        const s = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 3).getTime();
        save([{ id: 'un_demo_leave_0001', personEmail: 'alex@samplepest.example', startsAt: s, endsAt: s + 2 * DAY,
          allDay: true, repeatWeekly: false, reason: 'Leave', createdByEmail: 'sam@samplepest.example', createdAt: Date.now(), updatedAt: Date.now(), deletedAt: null }]);
        localStorage.setItem(KEY + ':seeded', '1');
      }
    } catch (e) { /* the demo just has no sample */ }
  }

  // The jobs a new block would land on: booked, not yet done, and needing
  // this person (or any job at all, when the whole business is closed).
  // Booking a job into a block already asks first (Scheduler.confirmNoOverlap);
  // this is the same question the other way round.
  async function jobsInTheWay(newBlocks, personEmail) {
    if (!window.DB || !window.DB.getJobs) return [];
    const who = lower(personEmail);
    const all = await window.DB.getJobs().catch(() => []);
    return all.filter((j) => {
      if (!j || !j.scheduledAt || j.status === 'completed') return false;
      if (who && personFor(j) !== who) return false;
      const end = j.scheduledAt + (Number(j.scheduledDurationMins) || 60) * 60000;
      return occurrences(newBlocks, j.scheduledAt, end).length > 0;
    }).sort((a, b) => a.scheduledAt - b.scheduledAt);
  }

  // "Alex has 1 job then: St George's Parish Hall, Sat 5 Dec 8am."
  function inTheWayText(jobs, personEmail) {
    const name = whoLabel(personEmail);
    const n = jobs.length;
    const count = `${n} job${n === 1 ? '' : 's'}`;
    const lead = name === 'Everyone' ? `There ${n === 1 ? 'is' : 'are'} ${count} booked then`
      : (name === 'You' ? `You have ${count} then` : `${name} has ${count} then`);
    const listed = jobs.slice(0, 3).map((j) => `${j.name || 'A job'}, ${fmtDay(j.scheduledAt)} ${fmtTime(j.scheduledAt)}`);
    const more = n > 3 ? `; and ${n - 3} more` : '';
    return `${lead}: ${listed.join('; ')}${more}. The ${n === 1 ? 'job stays' : 'jobs stay'} booked, so move ${n === 1 ? 'it' : 'them'} or give ${n === 1 ? 'it' : 'them'} to someone else. Block out anyway?`;
  }

  // ---------- the sheet: "Block out time" ----------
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
  const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const parseDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const parseTime = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return m ? (+m[1]) * 60 + (+m[2]) : null; };

  // Everyone this person may block time for.
  function peopleOptions() {
    const me = currentEmail();
    const out = [{ value: me, label: 'Me' }];
    if (!isAdmin()) return out;
    const team = (window.Org && window.Org.team) ? window.Org.team() : [];
    for (const p of team) if (p.email && p.email !== me) out.push({ value: p.email, label: p.name || p.email });
    const subs = (window.Org && window.Org.subcontractors) ? window.Org.subcontractors() : [];
    for (const s of subs) if (s.email && !out.some((o) => o.value === s.email)) out.push({ value: s.email, label: `${s.name || s.email} (subcontractor)` });
    out.push({ value: '', label: 'Everyone (the business is closed)' });
    return out;
  }

  // Works out the times from the sheet's answers. Pure, so the suite can
  // check every combination without drawing anything.
  // v226 (BREAK-9): a year typed wrong (1901, 2062) is refused, with the
  // same range a booking has (booking-edit.js checkWhen: a year back to
  // three ahead). It blocked out the wrong year, and the real day stayed
  // open for bookings.
  function yearLooksWrong(d, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const BE = window.BookingEdit;
    if (BE && typeof BE.checkWhen === 'function') {
      const c = BE.checkWhen(d.getTime(), now);
      return c && c.refuse ? c.refuse : '';
    }
    const soonest = new Date(now); soonest.setFullYear(soonest.getFullYear() - 1);
    const latest = new Date(now); latest.setFullYear(latest.getFullYear() + 3);
    return d < soonest || d > latest ? `${d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })} does not look right. Check the year.` : '';
  }
  function timesFrom({ fromDate, toDate, part, startTime, endTime, repeatWeekly, now }) {
    const d1 = parseDate(fromDate);
    const d2 = parseDate(toDate || fromDate) || d1;
    if (!d1) return { error: 'Choose the day.' };
    const wrongYear = yearLooksWrong(d1, now) || yearLooksWrong(d2, now);
    if (wrongYear) return { error: wrongYear };
    if (d2 < d1) return { error: 'The last day is before the first.' };
    if (repeatWeekly && isoDate(d2) !== isoDate(d1)) return { error: 'A weekly block is one day: choose the same first and last day.' };
    const day = (d, mins) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, mins).getTime();
    if (part === 'allDay') {
      return { startsAt: day(d1, 0), endsAt: new Date(d2.getFullYear(), d2.getMonth(), d2.getDate() + 1).getTime(), allDay: true };
    }
    let range = PRESETS[part];
    if (part === 'custom') {
      const a = parseTime(startTime);
      const b = parseTime(endTime);
      if (a === null || b === null) return { error: 'Choose a start and finish time.' };
      if (b <= a) return { error: 'The finish time is before the start.' };
      range = [a, b];
    }
    if (!range) return { error: 'Choose all day, morning, afternoon or set hours.' };
    if (isoDate(d2) !== isoDate(d1)) {
      // Part of each day, several days: one block per day.
      const list = [];
      for (let d = new Date(d1); d <= d2; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
        list.push({ startsAt: day(d, range[0]), endsAt: day(d, range[1]), allDay: false });
      }
      return { many: list };
    }
    return { startsAt: day(d1, range[0]), endsAt: day(d1, range[1]), allDay: false };
  }

  function open(opts) {
    const o = opts || {};
    const old = document.getElementById('unavailability-panel');
    if (old) old.remove();
    const start = o.date ? new Date(o.date) : new Date();
    const card = el('div', { class: 'business-card unavailability-card' });
    const panel = el('section', { id: 'unavailability-panel', class: 'modal' }, [card]);
    card.appendChild(el('h2', { text: 'Block out time' }));
    card.appendChild(el('p', { class: 'business-hint', text: 'Jobs will not be offered in this time, and booking one into it asks first.' }));
    const msg = el('p', { class: 'business-hint unavailability-message hidden', id: 'unavailability-message', role: 'status' });
    card.appendChild(msg);
    const say = (t) => { msg.textContent = t || ''; msg.classList.toggle('hidden', !t); };
    // v226 (OFF-3): a message about the last try goes once anything is
    // changed ("The last day is before the first." stayed after the dates
    // were put right).
    const clearSay = () => { if (msg.textContent) say(''); };
    card.addEventListener('input', clearSay);
    card.addEventListener('change', clearSay);

    // Who
    const people = peopleOptions();
    const who = el('select', { id: 'unavailability-who', 'aria-label': 'Whose time' });
    for (const p of people) { const op = el('option', { value: p.value, text: p.label }); who.appendChild(op); }
    if (o.personEmail !== undefined && people.some((p) => p.value === lower(o.personEmail))) who.value = lower(o.personEmail);
    if (people.length > 1) card.appendChild(el('label', { class: 'business-field' }, [el('span', { class: 'business-label', text: 'Who' }), who]));

    // When: quick days
    const fromInput = el('input', { type: 'date', id: 'unavailability-from', 'aria-label': 'First day' });
    const toInput = el('input', { type: 'date', id: 'unavailability-to', 'aria-label': 'Last day' });
    fromInput.value = isoDate(start);
    toInput.value = isoDate(start);
    fromInput.addEventListener('change', () => { if (!toInput.value || toInput.value < fromInput.value) toInput.value = fromInput.value; });
    const quick = el('div', { class: 'unavailability-quick' });
    const setDays = (a, b) => { fromInput.value = isoDate(a); toInput.value = isoDate(b); clearSay(); };
    const t = new Date();
    const mk = (label, fn, id) => { const b = el('button', { type: 'button', class: 'btn btn-outline unavailability-chip', text: label, id }); b.addEventListener('click', fn); return b; };
    quick.append(
      mk('Today', () => setDays(t, t), 'unavailability-today'),
      mk('Tomorrow', () => { const d = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1); setDays(d, d); }, 'unavailability-tomorrow'),
      mk('This week', () => { const end = new Date(t.getFullYear(), t.getMonth(), t.getDate() + ((7 - t.getDay()) % 7)); setDays(t, end); }, 'unavailability-week'),
    );
    card.appendChild(quick);
    card.appendChild(el('div', { class: 'unavailability-dates' }, [
      el('label', { class: 'business-field' }, [el('span', { class: 'business-label', text: 'From' }), fromInput]),
      el('label', { class: 'business-field' }, [el('span', { class: 'business-label', text: 'To' }), toInput]),
    ]));

    // Part of the day
    let part = 'allDay';
    const parts = el('div', { class: 'unavailability-parts', role: 'radiogroup', 'aria-label': 'Part of the day' });
    const custom = el('div', { class: 'unavailability-custom hidden' });
    const startT = el('input', { type: 'time', id: 'unavailability-start', value: '09:00', 'aria-label': 'Start time' });
    const endT = el('input', { type: 'time', id: 'unavailability-end', value: '12:00', 'aria-label': 'Finish time' });
    custom.append(startT, el('span', { text: 'to' }), endT);
    const partBtns = [['allDay', 'All day'], ['morning', 'Morning'], ['afternoon', 'Afternoon'], ['custom', 'Set hours']].map(([v, label]) => {
      const b = el('button', { type: 'button', class: 'choice-button unavailability-part', 'data-part': v, role: 'radio', 'aria-checked': v === part ? 'true' : 'false', text: label });
      b.addEventListener('click', () => {
        clearSay();
        part = v;
        partBtns.forEach((x) => { x.classList.toggle('active', x.dataset.part === v); x.setAttribute('aria-checked', x.dataset.part === v ? 'true' : 'false'); });
        custom.classList.toggle('hidden', v !== 'custom');
      });
      if (v === part) b.classList.add('active');
      parts.appendChild(b);
      return b;
    });
    card.appendChild(parts);
    card.appendChild(custom);

    // Repeat and reason
    const repeat = el('input', { type: 'checkbox', id: 'unavailability-repeat' });
    card.appendChild(el('label', { class: 'business-toggle' }, [repeat, document.createTextNode(' Every week, at the same time')]));
    const reason = el('select', { id: 'unavailability-reason', 'aria-label': 'Reason' });
    reason.appendChild(el('option', { value: '', text: 'No reason given' }));
    for (const r of REASONS) reason.appendChild(el('option', { value: r, text: r }));
    card.appendChild(el('label', { class: 'business-field' }, [el('span', { class: 'business-label', text: 'Reason (shown in the diary)' }), reason]));

    const saveBtn = el('button', { type: 'button', id: 'unavailability-save', class: 'btn btn-primary full', text: 'Block it out' });
    saveBtn.addEventListener('click', async () => {
      const times = timesFrom({ fromDate: fromInput.value, toDate: toInput.value, part, startTime: startT.value, endTime: endT.value, repeatWeekly: repeat.checked });
      if (times.error) { say(times.error); return; }
      saveBtn.disabled = true;
      try {
        const base = { personEmail: who.value, repeatWeekly: repeat.checked, reason: reason.value };
        // A job already booked for them then: ask first, Cancel to the fore.
        const planned = (times.many || [times]).map((t2) => ({ ...base, ...t2, id: 'planned' }));
        const inTheWay = await jobsInTheWay(planned, who.value);
        if (inTheWay.length) {
          const ask = window.Common && window.Common.askConfirm
            ? window.Common.askConfirm : (m) => Promise.resolve(window.confirm(m));
          const yes = await ask(inTheWayText(inTheWay, who.value),
            { title: inTheWay.length === 1 ? 'A job is booked then' : 'Jobs are booked then', okLabel: 'Block out anyway', danger: true });
          if (!yes) { saveBtn.disabled = false; return; }
        }
        for (const t2 of times.many || [times]) await add({ ...base, ...t2 });
        const name = whoLabel(who.value);
        toast(name === 'You' ? 'Your time is blocked out.' : (name === 'Everyone' ? 'Blocked out for the whole business.' : `${name}’s time is blocked out.`));
        panel.remove();
        if (typeof o.onDone === 'function') o.onDone();
      } catch (e) {
        say(e.message || 'That did not save. Try again.');
        saveBtn.disabled = false;
      }
    });
    card.appendChild(saveBtn);

    // Upcoming blocks, to take one back
    const upcoming = occurrences(blocks(), Date.now(), Date.now() + 120 * DAY)
      .filter((x, i, arr) => arr.findIndex((y) => y.block.id === x.block.id) === i).slice(0, 20);
    if (upcoming.length) {
      card.appendChild(el('h3', { class: 'business-subhead', text: 'Coming up' }));
      const list = el('ul', { class: 'unavailability-list', id: 'unavailability-list' });
      for (const { block } of upcoming) {
        const li = el('li', { class: 'unavailability-item', 'data-id': block.id }, [
          el('span', { text: `${whoLabel(block.personEmail)}: ${describe(block)}${block.pending ? ' (not synced yet)' : ''}` }),
        ]);
        if (canEdit(block)) {
          const x = el('button', { type: 'button', class: 'link-btn unavailability-remove', text: 'Remove', 'aria-label': `Remove: ${describe(block)}` });
          x.addEventListener('click', async () => {
            try { await remove(block.id); li.remove(); toast('Removed. That time can be booked again.'); if (typeof o.onDone === 'function') o.onDone(); } catch (e) { say(e.message); }
          });
          li.appendChild(x);
        }
        list.appendChild(li);
      }
      card.appendChild(list);
    }

    const close = el('button', { type: 'button', id: 'unavailability-close', class: 'btn btn-secondary full', text: 'Close' });
    close.addEventListener('click', () => panel.remove());
    card.appendChild(close);
    document.body.appendChild(panel);
    return panel;
  }

  // Signal back, or a new sign-in: pick up what others have blocked.
  window.addEventListener('online', () => { refresh().catch(() => {}); });
  if (window.Sync && typeof window.Sync.onAuthChange === 'function') {
    window.Sync.onAuthChange((session) => { if (session) refresh().catch(() => {}); });
  }
  // A session restored on opening the app does not fire onAuthChange.
  if (!window.IS_TEST && !window.IS_DEMO) setTimeout(() => { refresh().catch(() => {}); }, 4000);

  window.Unavailability = {
    refresh, all: () => blocks().filter((b) => !b.deletedAt), add, remove, occurrences, conflictsFor, forDay, describe, whoLabel,
    currentEmail, canEdit, personFor, blockedIntervals, open, timesFrom, peopleOptions, jobsInTheWay, REASONS, PRESETS,
    _reset: () => save([]),
  };
})();
