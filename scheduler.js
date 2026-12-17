// Scheduler — a month diary that shows how loaded each day is, expanding into
// an hour-by-hour timeslot grid for the day you tap.
//
// Two things it has to answer without being read carefully:
//   1. Looking at the month: how busy is each day? Not "are there jobs" but
//      "how many, and how many hours", because three 30-minute treatments and
//      three 4-hour inspections are very different days.
//   2. Looking at a day: where are the actual gaps? A list of bookings does
//      not show you free time; a slot grid does.
//
// The distinction underneath all of it: a job can be DUE (nextDueAt, set when
// a report is finalised) without being BOOKED (scheduledAt, set here). Work
// that is due but unbooked is the stuff that gets forgotten, so it sits in a
// backlog on the same screen rather than in a separate view.
(() => {
  'use strict';

  const view = document.getElementById('view-scheduler');
  // Where the diary was scrolled when a job was opened from it, so Back
  // (Scheduler.reopen) lands in the same place (v165).
  let lastScroll = null;
  function openJob(id) {
    const scroller = view.querySelector('main.content') || document.scrollingElement;
    lastScroll = scroller.scrollTop;
    if (window.showJobViewById) window.showJobViewById(id);
  }
  if (!view) { console.warn('[scheduler] view missing from the page'); return; }

  // A pest-control working day. Slots are hourly because that is how jobs are
  // actually quoted and booked; CAPACITY is the point past which a day is
  // called full, used only to colour the load bar.
  // v228: the grid's first and last hour follow the business's working hours
  // (working-hours.js, Settings > Working hours): 7am to 6pm until the owner
  // chooses, and never narrower, so an early start can still be booked on
  // purpose. Closed time inside it is shaded (freeSlot), and booking into it
  // asks first (confirmNoOverlap).
  const dayStartHour = () => (window.WorkingHours ? window.WorkingHours.gridHours()[0] : 7);
  const dayEndHour = () => (window.WorkingHours ? window.WorkingHours.gridHours()[1] : 18);
  const CAPACITY_MINS = 8 * 60;
  // The grid starts at 7am so an early start can be booked deliberately, but
  // one-tap Book should not put a client at 7am just because the day is
  // empty — it searches from a civilised first appointment instead.
  const BOOK_DEFAULT_START_HOUR = 8;
  const DURATION_OPTIONS = [30, 60, 90, 120, 180, 240];

  const { el } = window.Common;
  const backBtn = el('scheduler-back-btn');
  const titleEl = el('scheduler-month-label');
  const prevBtn = el('scheduler-prev');
  const nextBtn = el('scheduler-next');
  const todayBtn = el('scheduler-today');
  const gridEl = el('scheduler-grid');
  const dayTitleEl = el('scheduler-day-title');
  const dayLoadEl = el('scheduler-day-load');
  const slotsEl = el('scheduler-slots');
  const backlogEl = el('scheduler-backlog');
  const backlogCountEl = el('scheduler-backlog-count');
  const pickerModal = el('slot-picker-modal');
  const pickerTitle = el('slot-picker-title');
  const pickerList = el('slot-picker-list');
  const pickerDuration = el('slot-picker-duration');
  const pickerCancel = el('slot-picker-cancel');
  // v210: whether the length was chosen in the picker (bookInto).
  // v210 review: the box starts at "Each job's usual length" (the service's
  // length, or an hour for a job made before services). Any length picked
  // from it is the length booked, 1 hour included: picking 1 hour when the
  // box already showed it used to book a 90-minute retic refill at 90.

  // Shared helpers (common.js). The in-app confirm matters here: it is the
  // only thing standing between a technician and a double-booking they never saw.
  const { toast, askConfirm } = window.Common;

  // All calendar maths is on local calendar days. Going through UTC here would
  // shift every booking by the timezone offset.
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
  const sameDay = (a, b) => dayKey(a) === dayKey(b);

  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const DOW = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];

  let cursor = startOfDay(new Date());
  let selected = startOfDay(new Date());
  let jobs = [];
  let pendingSlotHour = null; // which slot the picker is booking into
  // v213: whose column the picker is booking into. undefined when the diary
  // is not showing columns (one technician, or "Everyone" on a phone), so
  // the job keeps whoever it already has; '' for the Unassigned column.
  let pendingPerson;

  const durationOf = (job) => job.scheduledDurationMins || 60;

  // ---------- v213: a diary for a team (team.js) ----------
  // With two or more technicians the day has a column each (side by side on
  // a PC, one at a time on a phone with a chip for each person), clashes are
  // checked per person, and a job dragged into another column changes who
  // does it. With one technician none of this shows: the diary is v212's.
  // Day / Week / Month is for everyone, and starts on Month (v212's view).
  const PREF_SUFFIX = window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : '');
  const VIEW_KEY = 'scope.diary.view.v1' + PREF_SUFFIX;
  const WHO_KEY = 'scope.diary.who.v1' + PREF_SUFFIX;
  const VIEWS = ['day', 'week', 'month'];
  function readPref(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function writePref(key, value) {
    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch (e) { /* a private window: this visit only */ }
  }
  let viewMode = VIEWS.includes(readPref(VIEW_KEY)) ? readPref(VIEW_KEY) : 'month';
  // The person chip picked on a phone (and the week's filter): 'all', an
  // email, or '' for Unassigned. null until picked: then a technician sees
  // their own day and the owner whoever they looked at last.
  let whoPick = null;
  const lowerEmail = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const personKey = (job) => lowerEmail(job && job.assignedTo);
  const TeamApi = () => window.Team || null;
  const teamOn = () => { const T = TeamApi(); return !!T && T.isTeamMode(jobs); };
  const isPC = () => !!(window.Desk && window.Desk.isOn && window.Desk.isOn());
  // What the server lets this person change (team.js): the owner anything,
  // a technician their own jobs and nobody's.
  const canChange = (job) => { const T = TeamApi(); return !T || T.canChange(job); };
  // May this person book a job into this person's column? undefined: no
  // column, the job keeps its own person.
  function mayBookFor(person) {
    const T = TeamApi();
    if (!T || person === undefined) return true;
    // v217: a new job is made, not taken (team.js canGiveNew); a job that is
    // waiting is offered only where it may go (openPicker).
    if (T.canGiveNew) return T.canGiveNew(person);
    return T.canReassign({ assignedTo: '' }, person);
  }
  // v217: may this technician pick up this job on a PC's columns only to ask
  // the owner to move it (someone else's, or one nobody has while they are
  // set to ask)? Never a finished job; never on a phone.
  function mayAskAbout(job) {
    const T = TeamApi();
    if (!T || !T.canAsk || T.amAdmin() || !window.JobRequests || (T.isFinished && T.isFinished(job))) return false;
    if (!slotsEl.classList.contains('slot-list-team')) return false;
    return T.technicians(jobs).some((t) => T.canAsk(job, t.email));
  }

  // ---------- Travel between jobs ----------
  // The scheduler has always known WHEN jobs are and nothing about WHERE,
  // so booking 9am at Camden and 10am at Oakdale looked perfectly fine. The
  // driving between them is the cost that never appeared anywhere: unpaid,
  // every day, and invisible until the second client is rung to say you are
  // running late.
  //
  // This is an estimate and is presented as one. Straight-line distance
  // scaled for the fact roads do not go in straight lines, at an average
  // door-to-door speed for suburban Macarthur running — which is well below
  // any speed limit because it includes lights, roundabouts, finding the
  // place, and parking. Rounded to five minutes so it never reads as more
  // precise than it is.
  //
  // A real routing API would be more accurate and would also mean another
  // key, another bill, another thing that fails with no signal in a subfloor.
  // Worth doing only if these estimates turn out to be wrong in practice.
  // The estimate itself now lives in availability.js, so the diary, the
  // booking assistant and (later) a client picking their own slot all work
  // from the same numbers instead of three copies that drifted apart.
  //
  // This is the internal view of the working day: the full 7am–6pm grid, no
  // lead time, and hourly steps because that is what the grid draws. The
  // public-facing defaults in availability.js are deliberately narrower.
  // v228: the business's own hours (working-hours.js), closed days as null;
  // every day 7am-6pm until the owner chooses. Read each time, so a change
  // in Settings reaches the next booking without a reload.
  const AVAIL_HOURS_DEFAULT = { 0: [7, 18], 1: [7, 18], 2: [7, 18], 3: [7, 18], 4: [7, 18], 5: [7, 18], 6: [7, 18] };
  const availHours = () => (window.WorkingHours ? window.WorkingHours.availHours() : AVAIL_HOURS_DEFAULT);
  const AVAIL_CONFIG = { get hours() { return availHours(); }, slotStepMins: 60, minLeadMins: 0 };

  function hasCoords(job) {
    return !!job && typeof job.addressLat === 'number' && typeof job.addressLng === 'number';
  }

  function travelMinutesBetween(fromJob, toJob) {
    if (!window.Availability) return null;
    return window.Availability.travelMinutesBetween(fromJob, toJob, window.Availability.configFrom(AVAIL_CONFIG));
  }

  // The job immediately before this one on the same day, by start time.
  function previousJobBefore(dayJobs, job) {
    return dayJobs
      .filter((j) => j.id !== job.id && j.scheduledAt < job.scheduledAt)
      .sort((a, b) => b.scheduledAt - a.scheduledAt)[0] || null;
  }

  function fmtTravel(minutes) {
    if (minutes < 60) return `${minutes} min`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h}h ${m}min` : `${h}h`;
  }

  function fmtHour(h) {
    const ampm = h < 12 ? 'am' : 'pm';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}${ampm}`;
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    const m = d.getMinutes();
    return m === 0 ? fmtHour(d.getHours())
      : `${d.getHours() % 12 === 0 ? 12 : d.getHours() % 12}:${String(m).padStart(2, '0')}${d.getHours() < 12 ? 'am' : 'pm'}`;
  }

  // "4.5 hrs" reads faster than "270 min" when you are sizing up a day.
  function fmtHours(mins) {
    const h = mins / 60;
    return `${Number.isInteger(h) ? h : h.toFixed(1)} hr${h === 1 ? '' : 's'}`;
  }

  function fmtDayLabel(d) {
    const diff = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    if (diff === -1) return 'Yesterday';
    return `${DOW[(d.getDay() + 6) % 7]} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
  }

  const typeIcon = (job) => (job.jobType === 'pest_treatment' ? '🧪' : (job.preferredDocumentType === 'termite_monitoring' ? '📍' : '🐜'));

  // v210 (services.js): the service's colour down the job's left edge, and
  // its name, for a job booked as one. A job made before services is drawn
  // in its form's usual service colour and says nothing new.
  const serviceName = (job) => (window.Services && window.Services.labelFor ? window.Services.labelFor(job) : '');
  function paintService(node, job) {
    const colour = window.Services && window.Services.colourVar ? window.Services.colourVar(job) : '';
    if (!colour) return;
    node.style.setProperty('--svc', colour);
    node.classList.add('svc-striped');
  }

  function jobsOn(date) {
    return jobs
      .filter((j) => j.scheduledAt && sameDay(new Date(j.scheduledAt), date))
      .sort((a, b) => a.scheduledAt - b.scheduledAt);
  }

  // Jobs that began on an earlier day and run on into this one (v211): an
  // 11pm job for two hours is still going at 1am. Each with the minutes it
  // spends on this day.
  // Local midnights, so a day the clocks change is 23 or 25 hours long.
  const dayEndOf = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
  function carriedInto(date) {
    const dayStart = startOfDay(date).getTime();
    const dayEnd = dayEndOf(date);
    return jobs
      .filter((j) => j.scheduledAt && j.scheduledAt < dayStart
        && j.scheduledAt + durationOf(j) * 60000 > dayStart)
      .map((j) => ({ job: j, minutes: Math.round((Math.min(dayEnd, j.scheduledAt + durationOf(j) * 60000) - dayStart) / 60000) }))
      .sort((a, b) => a.job.scheduledAt - b.job.scheduledAt);
  }

  // A day's own jobs, plus the time on it of any job carried in from the day
  // before. A job past midnight counts on both days, each for its own hours.
  function loadFor(date) {
    const list = jobsOn(date);
    const dayEnd = dayEndOf(date);
    const carried = carriedInto(date);
    const own = list.reduce((sum, j) => sum + Math.round(Math.min(durationOf(j) * 60000, dayEnd - j.scheduledAt) / 60000), 0);
    return { count: list.length + carried.length, minutes: own + carried.reduce((s, c) => s + c.minutes, 0) };
  }

  // The person a job needs is blocked out over it (v211). '' when not.
  function blockedNote(job) {
    const U = window.Unavailability;
    if (!U || !job || !job.scheduledAt || job.status === 'completed') return '';
    // v213: with a team, a job nobody has yet is nobody's time: only the
    // whole business being closed counts against it.
    const person = teamOn() ? personKey(job) : U.personFor(job);
    const hit = U.conflictsFor(person, job.scheduledAt, job.scheduledAt + durationOf(job) * 60000, U.all());
    if (!hit.length) return '';
    if (hit.some((o) => !o.block.personEmail)) return '🚫 The business is closed then';
    const who = U.whoLabel(person);
    return who === 'You' ? '🚫 You are blocked out' : `🚫 ${who} is blocked out`;
  }

  // ---------- month grid ----------
  // A day mark in two forms (v205): the words, and a short form for a narrow
  // phone. Text only, never markup: a name can come from anyone's account.
  function twoForms(node, long, short) {
    const l = document.createElement('span');
    l.className = 'cal-long';
    l.textContent = long;
    const s = document.createElement('span');
    s.className = 'cal-short';
    s.textContent = short;
    s.setAttribute('aria-hidden', 'true');
    node.replaceChildren(l, s);
  }

  function renderGrid() {
    titleEl.textContent = `${MONTHS[cursor.getMonth()]} ${cursor.getFullYear()}`;
    gridEl.innerHTML = '';

    for (const d of DOW) {
      const h = document.createElement('div');
      h.className = 'cal-dow';
      h.textContent = d;
      gridEl.appendChild(h);
    }

    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const leading = (first.getDay() + 6) % 7; // Monday-first, how a work diary reads
    const daysInMonth = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate();

    for (let i = 0; i < leading; i++) {
      const blank = document.createElement('div');
      blank.className = 'cal-cell cal-blank';
      gridEl.appendChild(blank);
    }

    const today = startOfDay(new Date());
    // v213: a team's day is full at a full day each, not at one person's.
    const T = TeamApi();
    const people = T && teamOn() ? T.technicians(jobs).length : 1;
    const capacity = CAPACITY_MINS * Math.max(1, people);
    for (let day = 1; day <= daysInMonth; day++) {
      const date = new Date(cursor.getFullYear(), cursor.getMonth(), day);
      const { count, minutes } = loadFor(date);

      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'cal-cell';
      if (sameDay(date, today)) cell.classList.add('cal-today');
      if (sameDay(date, selected)) cell.classList.add('cal-selected');
      if (count) cell.setAttribute('aria-label',
        `${day} ${MONTHS[cursor.getMonth()]}: ${count} job${count === 1 ? '' : 's'}, ${fmtHours(minutes)}`);

      const num = document.createElement('span');
      num.className = 'cal-daynum';
      num.textContent = day;
      cell.appendChild(num);

      if (count) {
        const load = document.createElement('span');
        load.className = 'cal-load';
        // Words, not "2·2.5h" (v165); the hours are in the cell's label.
        // v205: a long and a short form; under 420px only the short one
        // shows, because 12px words no longer fit a 320px phone's day.
        twoForms(load, `${count} job${count === 1 ? '' : 's'}`, String(count));
        cell.appendChild(load);

        // The bar is the at-a-glance signal: length is how full, colour is
        // whether the day is comfortable, tight, or overbooked.
        const bar = document.createElement('span');
        bar.className = 'cal-bar';
        const fill = document.createElement('span');
        const pct = Math.min(100, Math.round((minutes / capacity) * 100));
        fill.style.width = pct + '%';
        fill.className = 'cal-bar-fill' +
          (minutes > capacity ? ' cal-bar-over' : minutes >= capacity * 0.75 ? ' cal-bar-tight' : '');
        bar.appendChild(fill);
        cell.appendChild(bar);

        // v210 review: the month showed no service colour at all. One small
        // dot per job (up to four), in its service's colour. A mark only:
        // the cell's label already says how many jobs.
        const colours = window.Services && window.Services.colourVar
          ? jobsOn(date).map((j) => window.Services.colourVar(j)).filter(Boolean) : [];
        if (colours.length) {
          const dots = document.createElement('span');
          dots.className = 'cal-svc-dots';
          dots.setAttribute('aria-hidden', 'true');
          for (const c of colours.slice(0, 4)) {
            const d = document.createElement('span');
            d.className = 'svc-dot cal-svc-dot';
            d.style.setProperty('--svc', c);
            dots.appendChild(d);
          }
          cell.appendChild(dots);
        }
      }

      // v200: someone (or the business) has time blocked out that day.
      const off = window.Unavailability ? window.Unavailability.forDay(date) : [];
      if (off.length) {
        cell.classList.add('cal-off');
        const mark = document.createElement('span');
        mark.className = 'cal-off-mark';
        const whole = off.some((o) => !o.block.personEmail);
        twoForms(mark, whole ? 'Closed' : (off.length === 1 ? `${window.Unavailability.whoLabel(off[0].block.personEmail).split(' ')[0]} off` : `${off.length} off`), 'Off');
        cell.appendChild(mark);
        cell.setAttribute('aria-label', `${cell.getAttribute('aria-label') || `${day} ${MONTHS[cursor.getMonth()]}`}. Blocked out: `
          + off.map((o) => `${window.Unavailability.whoLabel(o.block.personEmail)}, ${o.block.reason || 'unavailable'}`).join('; '));
      }

      cell.addEventListener('click', () => { selected = date; renderGrid(); renderDay(); renderTidyButton(); });
      gridEl.appendChild(cell);
    }
  }

  // ---------- day timeslot grid ----------
  // Half-hour rows (v150). A slot is named by its minutes from midnight:
  // 9:30am is 570.
  const SLOT_MINS = 30;
  const minsOfDay = (ts) => { const d = new Date(ts); return d.getHours() * 60 + d.getMinutes(); };
  const slotFloor = (mins) => Math.floor(mins / SLOT_MINS) * SLOT_MINS;
  const fmtSlot = (mins) => fmtTime(new Date(selected).setHours(0, mins, 0, 0));

  // The load of a set of jobs on a day: their own minutes on it, and the
  // minutes of any carried in from the day before (loadFor, for one column).
  function loadOf(list, carried, date) {
    const dayEnd = dayEndOf(date);
    const own = list.reduce((sum, j) => sum + Math.round(Math.min(durationOf(j) * 60000, dayEnd - j.scheduledAt) / 60000), 0);
    return { count: list.length + carried.length, minutes: own + carried.reduce((s, c) => s + c.minutes, 0) };
  }

  function renderDay() {
    const team = teamOn();
    const pc = team && isPC();
    const cols = team ? columnsFor(selected) : null;
    // On a phone a team's day is one person at a time (or everyone).
    const who = team && !pc ? phoneWho(cols) : 'all';
    const keep = (j) => who === 'all' || personKey(j) === who;
    const list = jobsOn(selected).filter(keep);
    const carried = carriedInto(selected).filter((c) => keep(c.job));
    const { count, minutes } = team ? loadOf(list, carried, selected) : loadFor(selected);
    // One person's day is full at eight hours; everyone's together at eight
    // hours each (as the month counts it).
    const people = team && who === 'all' ? Math.max(1, TeamApi().technicians(jobs).length) : 1;
    const capacity = CAPACITY_MINS * people;

    dayTitleEl.textContent = fmtDayLabel(selected);
    // v213 review (U11): "6 hrs of 16 hrs" read as a 16-hour day; whose
    // hours they are is said.
    // v228 review (R2-3): a closed day offers no hours to fill ("1 hr of 16
    // hrs" said there was room): what is booked, then "Closed".
    const shut = closedDay(selected);
    if (shut) {
      dayLoadEl.textContent = (count ? `${count} job${count === 1 ? '' : 's'} · ${fmtHours(minutes)} · ` : '') + 'Closed';
      dayLoadEl.className = 'day-load';
    } else {
      dayLoadEl.textContent = count
        ? `${count} job${count === 1 ? '' : 's'} · ${fmtHours(minutes)} of ${fmtHours(capacity)}${people > 1 ? ` (${people} people)` : ''}`
        : 'Nothing booked';
      dayLoadEl.className = 'day-load'
        + (minutes > capacity ? ' day-load-over' : minutes >= capacity * 0.75 ? ' day-load-tight' : '');
    }
    if (viewMode === 'day') titleEl.textContent = fmtLongDay(selected);

    slotsEl.innerHTML = '';
    // v213 review (M3): a drag left half done by a redraw never left the day
    // in "dragging" (no text selection, a grab cursor) once it is redrawn.
    if (!dragLive) slotsEl.classList.remove('slot-dragging');
    slotsEl.classList.toggle('slot-list-team', pc);
    if (pc) slotsEl.style.setProperty('--team-cols', String(cols.length));
    else slotsEl.style.removeProperty('--team-cols');

    // v213: a chip for each person, on a phone.
    if (team && !pc) {
      slotsEl.appendChild(whoChips(cols, who, 'scheduler-who', (p) => jobsOn(selected).filter((j) => p === 'all' || personKey(j) === p).length));
      // v213 review (U4): someone else's day that this person cannot book
      // into says so, rather than showing empty half hours that do nothing.
      if (who !== 'all' && !mayBookFor(who)) {
        const note = document.createElement('p');
        note.className = 'team-day-note';
        note.id = 'scheduler-who-note';
        const short = TeamApi().shortName(who);
        note.textContent = `${short}'s day. Only the business owner can book jobs for ${short}.`;
        slotsEl.appendChild(note);
      }
    }
    renderDayOff();
    if (pc) { renderTeamColumns(cols); return; }
    const state = columnState(list, carried, team && who !== 'all' ? who : undefined, !team ? 'single' : (who === 'all' ? 'everyone' : 'person'));
    for (const row of columnRows(state)) slotsEl.appendChild(row);
  }

  function renderDayOff() {
    // v200: who is blocked out today, above the day's slots, each with a way
    // to take it back. The half hours blocked for the person using the diary
    // (or the whole business) are marked in the grid below as well.
    const U = window.Unavailability;
    const offToday = U ? U.forDay(selected) : [];
    if (offToday.length) {
      const box = document.createElement('div');
      box.className = 'day-off';
      box.id = 'scheduler-day-off';
      for (const o of offToday) {
        const line = document.createElement('div');
        line.className = 'day-off-line';
        const text = document.createElement('span');
        text.textContent = `🚫 ${U.whoLabel(o.block.personEmail)}: ${U.describe(o.block)}`;
        line.appendChild(text);
        if (U.canEdit(o.block)) {
          const rm = document.createElement('button');
          rm.type = 'button';
          rm.className = 'link-btn day-off-remove';
          rm.textContent = 'Remove';
          rm.addEventListener('click', async () => {
            if (!(await askConfirm(`${U.whoLabel(o.block.personEmail)}: ${U.describe(o.block)}.${o.block.repeatWeekly ? ' This removes every week of it.' : ''}`,
              { title: 'Remove this block?', okLabel: 'Remove' }))) return;
            try { await U.remove(o.block.id); toast('Removed. That time can be booked again.'); } catch (e) { toast(e.message); }
            renderAll();
          });
          line.appendChild(rm);
        }
        box.appendChild(line);
      }
      slotsEl.appendChild(box);
    }
  }

  // ---------- v213: columns ----------
  // The columns of a team's day: every technician, anyone else with a job
  // that day (a subcontractor, someone typed in by email: their jobs are
  // never hidden), and Unassigned when a job that day is nobody's yet (on a
  // PC always, as the place to put a job back).
  function columnFor(person) {
    const T = TeamApi();
    if (!person) return { person: '', name: 'Unassigned', short: 'Unassigned', initials: '', colour: '', isMe: false };
    const t = T.find(person, jobs);
    // v213 review (U14): a subcontractor's chip says so ("Jordan (sub)").
    return { person: t.email, name: T.label(t.email), short: T.chipName ? T.chipName(t.email) : t.short, initials: t.initials, colour: t.colour, isMe: t.isMe };
  }
  function columnsFor(date) {
    const T = TeamApi();
    const cols = T.technicians(jobs).map((t) => columnFor(t.email));
    const dayJobs = jobsOn(date).concat(carriedInto(date).map((c) => c.job));
    for (const j of dayJobs) {
      const p = personKey(j);
      if (p && !cols.some((c) => c.person === p)) cols.push(columnFor(p));
    }
    if (isPC() || dayJobs.some((j) => !personKey(j))) cols.push(columnFor(''));
    return cols;
  }

  // Whose day a phone shows: the chip picked; else a technician's own, and
  // the owner whoever they looked at last on this device (or everyone).
  function phoneWho(cols) {
    const has = (p) => p === 'all' || cols.some((c) => c.person === p);
    if (whoPick !== null && has(whoPick)) return whoPick;
    const T = TeamApi();
    if (T && !T.amAdmin()) { const mine = T.me(); return has(mine) ? mine : 'all'; }
    const saved = readPref(WHO_KEY);
    if (saved !== null && has(saved)) return saved;
    return 'all';
  }

  // A round mark in the person's colour with their initials. Decoration: the
  // name is said in words beside it.
  function personDot(person, cls) {
    const T = TeamApi();
    const dot = document.createElement('span');
    dot.className = `team-dot${cls ? ' ' + cls : ''}${person ? '' : ' team-dot-none'}`;
    dot.setAttribute('aria-hidden', 'true');
    if (person && T) {
      dot.textContent = T.initialsFor(person);
      dot.style.setProperty('--person', T.colourFor(person));
    }
    return dot;
  }

  // The row of person chips: Everyone, each person, Unassigned.
  // v213 review (U6): on a phone one row that scrolls sideways inside
  // itself (the page never does), not two or three rows over the day.
  function whoChips(cols, who, id, countFor) {
    const row = document.createElement('div');
    row.className = 'team-chips' + (isPC() ? '' : ' team-chips-scroll');
    row.id = id;
    requestAnimationFrame(() => {
      const on = row.querySelector('.team-chip.active');
      if (!on || !row.isConnected || row.scrollWidth <= row.clientWidth) return;
      const r = on.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      if (r.left < box.left || r.right > box.right) row.scrollLeft += r.left - box.left - 8;
    });
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Whose jobs to show');
    const all = [{ person: 'all', short: 'Everyone' }].concat(cols);
    for (const c of all) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'team-chip' + (c.person === who ? ' active' : '');
      b.dataset.person = c.person;
      b.setAttribute('aria-pressed', c.person === who ? 'true' : 'false');
      if (c.person !== 'all') b.appendChild(personDot(c.person));
      const words = document.createElement('span');
      words.className = 'team-chip-name';
      // "You", not "Sam (you)": five chips have to fit a phone.
      words.textContent = c.isMe ? 'You' : c.short;
      b.appendChild(words);
      const n = countFor ? countFor(c.person) : 0;
      if (n) {
        const count = document.createElement('span');
        count.className = 'team-chip-count';
        count.textContent = String(n);
        b.appendChild(count);
      }
      b.setAttribute('aria-label', `${c.person === 'all' ? 'Everyone' : c.name}${n ? `, ${n} job${n === 1 ? '' : 's'}` : ''}`);
      b.addEventListener('click', () => {
        whoPick = c.person;
        // The owner's choice is kept for next time on this device; a
        // technician always starts on their own day.
        const T = TeamApi();
        if (T && T.amAdmin()) writePref(WHO_KEY, c.person);
        renderAll();
      });
      row.appendChild(b);
    }
    return row;
  }

  // The jobs of one column (one person, or everyone) laid out on the half
  // hours. mode: 'single' (one technician: v212 exactly), 'everyone' (a
  // team's jobs together on a phone) or 'person' (one person's column).
  function columnState(list, carried, person, mode) {
    // Which half hours a job occupies, so a 2-hour job fills the rows after
    // it instead of looking like that time is free.
    const occupiedBy = new Map();
    // v213: the same, one person at a time ('everyone' only), so a clash is
    // two jobs of the same person, whoever's job happens to be drawn first.
    const ownKey = (job, m) => `${mode === 'everyone' ? personKey(job) : ''}|${m}`;
    const ownOccupied = new Map();
    for (const job of list) {
      const start = minsOfDay(job.scheduledAt);
      const first = slotFloor(start);
      const spans = Math.max(1, Math.ceil((start - first + durationOf(job)) / SLOT_MINS));
      for (let i = 0; i < spans; i++) {
        const m = first + i * SLOT_MINS;
        if (!occupiedBy.has(m)) occupiedBy.set(m, { job, isStart: i === 0 });
        if (!ownOccupied.has(ownKey(job, m))) ownOccupied.set(ownKey(job, m), job);
      }
    }
    // Jobs that start in a half hour another job already holds (v163). The
    // grid drew one job per half hour, so a clashing booking simply was not
    // there: the day said "3 jobs" and showed two. They are drawn beside the
    // job they clash with, outlined in red. v213: on a team's "Everyone"
    // list, two people at the same time is drawn too, but it is not a clash.
    // v213 review (C5): nor are two jobs nobody has yet (the Unassigned
    // column, or the Unassigned chip): nobody is doing either of them.
    const nobodysColumn = mode === 'person' && person === '';
    // v235 review (R2-1): a clash is two of the same person's jobs whose
    // times really overlap. Sharing a half hour is not one: route planning
    // books 2:20pm after a job ending 2:10pm, and the diary called that a
    // clash. Such a job is still drawn beside, as an ordinary job.
    const endOf = (j) => j.scheduledAt + durationOf(j) * 60000;
    const overlapsOwn = (job) => list.some((k) => k.id !== job.id
      && (mode !== 'everyone' || personKey(k) === personKey(job))
      && k.scheduledAt < endOf(job) && job.scheduledAt < endOf(k));
    const clashesAt = new Map();
    for (const job of list) {
      const first = slotFloor(minsOfDay(job.scheduledAt));
      const holder = occupiedBy.get(first);
      if (holder && holder.job.id !== job.id) {
        if (!clashesAt.has(first)) clashesAt.set(first, []);
        const own = ownOccupied.get(ownKey(job, first));
        const beside = nobodysColumn || (mode === 'everyone' && (!personKey(job) || !own || own.id === job.id));
        clashesAt.get(first).push({ job, beside, near: !beside && !overlapsOwn(job) });
      }
    }
    // Anything booked outside working hours still has to be visible.
    const outOfHours = list.filter((j) => {
      const h = new Date(j.scheduledAt).getHours();
      return h < dayStartHour() || h >= dayEndHour();
    });
    return { list, carried, person, mode, occupiedBy, clashesAt, outOfHours };
  }

  // The half hours blocked out for a column: the person's (the one using the
  // diary, when it is not one person's column) and the whole business's.
  function blockedFor(state, slot) {
    const U = window.Unavailability;
    if (!U) return null;
    const who = state.mode === 'person' ? state.person : U.currentEmail();
    const at = new Date(selected).setHours(0, slot, 0, 0);
    const hit = U.conflictsFor(who, at, at + SLOT_MINS * 60000, U.all());
    return hit.length ? hit[0].block : null;
  }

  function carriedBlock(job, minutes) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'slot-job slot-job-carried';
    btn.dataset.job = job.id;
    const name = document.createElement('span');
    name.className = 'slot-job-name';
    name.textContent = `${typeIcon(job)} ${job.name}`;
    const meta = document.createElement('span');
    meta.className = 'slot-job-meta';
    const began = new Date(job.scheduledAt);
    const until = job.scheduledAt + durationOf(job) * 60000;
    meta.textContent = [`Continues from ${DOW[(began.getDay() + 6) % 7]} ${fmtTime(job.scheduledAt)}`,
      until < dayEndOf(selected) ? `until ${fmtTime(until)}` : 'all day', `${minutes} min today`, blockedNote(job)]
      .filter(Boolean).join(' · ');
    paintService(btn, job);
    btn.append(name, meta);
    btn.addEventListener('click', () => openJob(job.id));
    return btn;
  }

  function outOfHoursBlock(job) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'slot-job';
    btn.dataset.job = job.id;
    const name = document.createElement('span');
    name.className = 'slot-job-name';
    name.textContent = `${typeIcon(job)} ${job.name}`;
    btn.appendChild(name);
    const meta = document.createElement('span');
    meta.className = 'slot-job-meta';
    meta.textContent = [`Outside working hours · ${durationOf(job)} min`, serviceName(job), blockedNote(job)].filter(Boolean).join(' · ');
    if (blockedNote(job)) btn.classList.add('slot-job-blocked');
    paintService(btn, job);
    btn.appendChild(meta);
    btn.addEventListener('click', () => openJob(job.id));
    return btn;
  }

  // The name of whoever does a job, for a line that lists more than one
  // person's jobs. Same rule as the job list: only once there is more than
  // one technician to tell apart.
  function whoWords(job) {
    if (!job.assignedTo) return null;
    const T = TeamApi();
    if (T && teamOn()) return T.label(job.assignedTo);
    const technicians = new Set(jobs.map((j) => j.assignedTo).filter(Boolean));
    return technicians.size >= 2
      ? (window.technicianDisplayName ? window.technicianDisplayName(job.assignedTo) : job.assignedTo)
      : null;
  }

  function clashBlock(job, beside) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = beside ? 'slot-job slot-job-beside' : 'slot-job slot-job-clash';
    b.dataset.job = job.id;
    const n = document.createElement('span');
    n.className = 'slot-job-name';
    if (beside) n.appendChild(personDot(personKey(job), 'team-dot-small'));
    n.appendChild(document.createTextNode(`${typeIcon(job)} ${job.name}`));
    const m = document.createElement('span');
    m.className = 'slot-job-meta';
    // v235 review (R2-1): the "client not told yet" mark, as on every job.
    const unsent = window.BookingNotice && window.BookingNotice.needsSending(job) ? '✉ client not told yet' : null;
    m.textContent = (beside
      ? [`${fmtTime(job.scheduledAt)} · ${durationOf(job)} min`, unsent, whoWords(job) || 'Unassigned', blockedNote(job)]
      : [`⚠ Clash · ${fmtTime(job.scheduledAt)} · ${durationOf(job)} min`, unsent, blockedNote(job)]).filter(Boolean).join(' · ');
    if (blockedNote(job)) b.classList.add('slot-job-blocked');
    b.append(n, m);
    b.addEventListener('click', () => {
      if (suppressClickUntil > Date.now()) return;
      openJob(job.id);
    });
    if (canChange(job)) makeMovable(b, job);
    else if (mayAskAbout(job)) makeMovable(b, job, { askOnly: true });
    return b;
  }

  function jobBlock(state, job) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'slot-job';
    btn.dataset.job = job.id;
    const name = document.createElement('span');
    name.className = 'slot-job-name';
    // v213: on a team's "Everyone" list, whose job it is at a glance.
    if (state.mode === 'everyone') name.appendChild(personDot(personKey(job), 'team-dot-small'));
    name.appendChild(document.createTextNode(`${typeIcon(job)} ${job.name}`));
    btn.appendChild(name);
    const meta = document.createElement('span');
    meta.className = 'slot-job-meta';
    // In one person's column the column already says whose it is.
    const who = state.mode === 'person' ? null : whoWords(job);
    // "Not sent": the client has not been told about this time yet
    // (booking-notice.js). Read here so a day shows who still needs it.
    const unsent = window.BookingNotice && window.BookingNotice.needsSending(job) ? '✉ client not told yet' : null;
    paintService(btn, job);
    const off = blockedNote(job);
    meta.textContent = [fmtTime(job.scheduledAt), `${durationOf(job)} min`, serviceName(job), unsent, job.address, who]
      .filter(Boolean).join(' · ');
    btn.appendChild(meta);
    if (off) {
      // On its own line, so it is not lost at the end of the address.
      btn.classList.add('slot-job-blocked');
      const warn = document.createElement('span');
      warn.className = 'slot-job-meta slot-job-off';
      warn.textContent = off;
      btn.appendChild(warn);
    }
    btn.addEventListener('click', () => {
      // The click that ends a drag is not a tap on the job.
      if (suppressClickUntil > Date.now()) return;
      openJob(job.id);
    });
    // v213: only a job this person may change can be dragged (team.js).
    if (canChange(job)) makeMovable(btn, job);
    // v217: someone else's job (or one nobody has, while this technician is
    // set to ask) can be picked up on a PC's columns, only to ask the owner.
    else if (mayAskAbout(job)) { makeMovable(btn, job, { askOnly: true }); btn.classList.add('slot-job-askable'); }
    else btn.classList.add('slot-job-fixed');
    // v217: a request to move it, waiting for the owner (job-requests.js).
    const asked = window.JobRequests && window.JobRequests.diaryMark ? window.JobRequests.diaryMark(job) : '';
    if (asked) {
      btn.classList.add('slot-job-asked');
      const mark = document.createElement('span');
      mark.className = 'slot-job-meta slot-job-request';
      mark.textContent = asked;
      btn.appendChild(mark);
    }

    // The drive to get here from the previous job, and whether the day
    // actually allows for it. Shown on the arriving job rather than the
    // leaving one because that is the appointment that gets missed.
    // v213: from the same person's previous job. v213 review (C5): a job
    // nobody has yet has no drive: nobody is driving to it.
    const sameDriver = state.mode === 'everyone' ? state.list.filter((j) => personKey(j) === personKey(job)) : state.list;
    const previous = state.mode !== 'single' && !personKey(job) ? null : previousJobBefore(sameDriver, job);
    const travel = travelMinutesBetween(previous, job);
    if (travel !== null) {
      const gap = Math.round(
        (job.scheduledAt - (previous.scheduledAt + durationOf(previous) * 60000)) / 60000
      );
      const tooTight = gap < travel;
      const note = document.createElement('span');
      note.className = 'slot-travel' + (tooTight ? ' slot-travel-tight' : '');
      // v210 review (seen along the way): "only 0 min between them" read
      // oddly when one job starts as the other ends, or they overlap.
      const gapWords = gap < 0 ? 'the two bookings overlap'
        : gap === 0 ? 'no time between them' : `only ${fmtTravel(gap)} between them`;
      note.textContent = tooTight
        ? `⚠ ~${fmtTravel(travel)} drive from ${previous.name}, but ${gapWords}`
        : `🚗 ~${fmtTravel(travel)} drive from ${previous.name}`;
      // Inside the job block, not beside it: .slot-row is a flex row, so
      // a sibling would sit alongside the job and squeeze it. .slot-job
      // is already a column, so this stacks under the address where it
      // reads as belonging to this arrival.
      btn.appendChild(note);
    }
    return btn;
  }

  function freeSlot(state, slot, onHour) {
    // v213: a technician cannot book into someone else's column (the server
    // would not keep it). v213 review (U4): a tap there says why, rather
    // than doing nothing at all.
    if (!mayBookFor(state.person)) {
      const gap = document.createElement('button');
      gap.type = 'button';
      gap.className = 'slot-free-other';
      const short = TeamApi().shortName(state.person);
      gap.setAttribute('aria-label', `${fmtSlot(slot)}: ${short}'s time. Only the business owner can book jobs for ${short}.`);
      gap.addEventListener('click', () => toast(`This is ${short}'s day. Only the business owner can book jobs for ${short}.`));
      return gap;
    }
    const free = document.createElement('button');
    free.type = 'button';
    const block = blockedFor(state, slot);
    // v228: outside the business's working hours (working-hours.js), once
    // the owner has chosen them. Shaded, still tappable: booking there asks
    // first (confirmNoOverlap).
    const closed = !block && window.WorkingHours && window.WorkingHours.closedAt(selected, slot);
    if (closed) {
      free.className = 'slot-free slot-closed';
      free.textContent = onHour ? 'Closed' : '';
      free.setAttribute('aria-label', `${fmtSlot(slot)}: outside working hours. Booking here asks first.`);
    } else if (block) {
      // Still tappable: booking into it asks first (confirmNoOverlap).
      free.className = 'slot-free slot-blocked';
      free.textContent = onHour ? `Blocked out${block.reason ? ` · ${block.reason}` : ''}` : '';
      free.setAttribute('aria-label', `${fmtSlot(slot)}: blocked out${block.reason ? `, ${block.reason}` : ''}`);
    } else {
      free.className = 'slot-free';
      free.textContent = onHour ? '+ Book this slot' : `+ ${fmtSlot(slot)}`;
    }
    free.addEventListener('click', () => openPicker(slot, state.person));
    return free;
  }

  // What one half hour of one column holds, in the order v212 drew it: the
  // job starting here (and its top edge), or the job carrying on, or a free
  // slot; then any job starting here beside it; then the bottom edge of a
  // job ending here.
  function cellNodes(state, slot) {
    const out = [];
    const onHour = slot % 60 === 0;
    const entry = state.occupiedBy.get(slot);
    const next = state.occupiedBy.get(slot + SLOT_MINS);
    // The job's last half hour on the grid: its bottom edge can be dragged.
    const isLastRow = entry && (!next || next.job.id !== entry.job.id || next.isStart);
    if (entry && entry.isStart) {
      out.push(jobBlock(state, entry.job));
      if (canChange(entry.job)) out.push(edgeHandle(entry.job, 'start'));
    } else if (entry) {
      const cont = document.createElement('span');
      cont.className = 'slot-continued';
      cont.dataset.job = entry.job.id;
      // Said once an hour: a long job is not a column of the same sentence.
      cont.textContent = onHour ? `↳ ${entry.job.name} continues` : '';
      out.push(cont);
    } else {
      out.push(freeSlot(state, slot, onHour));
    }
    const mainWho = entry ? personKey(entry.job) : null;
    for (const c of state.clashesAt.get(slot) || []) {
      // Another person's job, on "Everyone": a row of its own (besideRows).
      if (state.mode === 'everyone' && personKey(c.job) !== mainWho) continue;
      // v235 review (R2-1): only sharing the half hour: an ordinary job.
      out.push(c.near ? jobBlock(state, c.job) : clashBlock(c.job, c.beside));
    }
    if (isLastRow && canChange(entry.job)) out.push(edgeHandle(entry.job, 'end'));
    return out;
  }

  // v213 review (U1): on a phone's "Everyone" day, another person's job at
  // the same time has a row of its own under it, full width with all its
  // details and their mark. Squeezed in beside, half a row cut a name to
  // "Lena Fi…" and dropped the service and address, and with a team that
  // is most of the day. A real clash (the same person twice) is still drawn
  // beside that person's job, in red.
  function besideRows(state, slot) {
    const entry = state.occupiedBy.get(slot);
    const mainWho = entry ? personKey(entry.job) : null;
    const groups = new Map();
    for (const c of state.clashesAt.get(slot) || []) {
      const p = personKey(c.job);
      if (p === mainWho) continue;
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push(c);
    }
    const rows = [];
    for (const list of groups.values()) {
      const row = document.createElement('div');
      row.className = 'slot-row slot-row-beside';
      row.dataset.slot = String(slot);
      row.appendChild(hourLabel('', 'slot-hour-half'));
      list.forEach((c, i) => row.appendChild((i === 0 && c.beside) || c.near ? jobBlock(state, c.job) : clashBlock(c.job, c.beside)));
      rows.push(row);
    }
    return rows;
  }

  function hourLabel(text, cls) {
    const label = document.createElement('span');
    label.className = 'slot-hour' + (cls ? ' ' + cls : '');
    label.textContent = text;
    return label;
  }

  // One column as rows: the jobs carried in from the night before, the
  // half hours from 7am to 6pm, and anything outside working hours.
  function columnRows(state) {
    const rows = [];
    // Jobs still going from the day before, at the top where the night is.
    for (const { job, minutes } of state.carried) {
      const row = document.createElement('div');
      row.className = 'slot-row slot-row-carried';
      row.append(hourLabel(fmtHour(0), 'slot-hour-odd'), carriedBlock(job, minutes));
      rows.push(row);
    }
    for (let slot = dayStartHour() * 60; slot < dayEndHour() * 60; slot += SLOT_MINS) {
      const onHour = slot % 60 === 0;
      const row = document.createElement('div');
      row.className = 'slot-row' + (onHour ? '' : ' slot-row-half');
      row.dataset.slot = String(slot);
      row.appendChild(hourLabel(onHour ? fmtHour(slot / 60) : ':30', onHour ? '' : 'slot-hour-half'));
      row.append(...cellNodes(state, slot));
      rows.push(row);
      if (state.mode === 'everyone') rows.push(...besideRows(state, slot));
    }
    for (const job of state.outOfHours) {
      const row = document.createElement('div');
      row.className = 'slot-row';
      row.append(hourLabel(fmtTime(job.scheduledAt), 'slot-hour-odd'), outOfHoursBlock(job));
      rows.push(row);
    }
    return rows;
  }

  // A team's day on a PC: a column each, side by side, on one time grid.
  function renderTeamColumns(cols) {
    const states = cols.map((c) => columnState(
      jobsOn(selected).filter((j) => personKey(j) === c.person),
      carriedInto(selected).filter((x) => personKey(x.job) === c.person),
      c.person, 'person'));
    const U = window.Unavailability;
    const cellOf = (c, nodes) => {
      const cell = document.createElement('div');
      cell.className = 'slot-cell';
      cell.dataset.person = c.person;
      cell.append(...nodes);
      return cell;
    };
    // The names along the top, each with its day's load and whether they
    // are off.
    const head = document.createElement('div');
    head.className = 'slot-row-team team-head-row';
    head.appendChild(hourLabel(''));
    cols.forEach((c, i) => {
      const h = document.createElement('div');
      h.className = 'team-head' + (c.person ? '' : ' team-head-none');
      h.dataset.person = c.person;
      h.appendChild(personDot(c.person));
      const words = document.createElement('span');
      words.className = 'team-head-words';
      const nm = document.createElement('span');
      nm.className = 'team-head-name';
      nm.textContent = c.isMe ? `${c.name} (you)` : c.name;
      const load = document.createElement('span');
      load.className = 'team-head-load';
      const l = loadOf(states[i].list, states[i].carried, selected);
      const off = U && c.person
        ? U.conflictsFor(c.person, startOfDay(selected).getTime(), dayEndOf(selected)).filter((o) => o.block.personEmail)
        : [];
      load.textContent = [l.count ? `${l.count} job${l.count === 1 ? '' : 's'} · ${fmtHours(l.minutes)}` : 'Nothing booked', off.length ? '🚫 off' : '']
        .filter(Boolean).join(' · ');
      words.append(nm, load);
      h.appendChild(words);
      head.appendChild(h);
    });
    slotsEl.appendChild(head);
    if (states.some((s) => s.carried.length)) {
      const row = document.createElement('div');
      row.className = 'slot-row slot-row-team slot-row-carried';
      row.appendChild(hourLabel(fmtHour(0), 'slot-hour-odd'));
      cols.forEach((c, i) => row.appendChild(cellOf(c, states[i].carried.map((x) => carriedBlock(x.job, x.minutes)))));
      slotsEl.appendChild(row);
    }
    for (let slot = dayStartHour() * 60; slot < dayEndHour() * 60; slot += SLOT_MINS) {
      const onHour = slot % 60 === 0;
      const row = document.createElement('div');
      row.className = 'slot-row slot-row-team' + (onHour ? '' : ' slot-row-half');
      row.dataset.slot = String(slot);
      row.appendChild(hourLabel(onHour ? fmtHour(slot / 60) : ':30', onHour ? '' : 'slot-hour-half'));
      cols.forEach((c, i) => row.appendChild(cellOf(c, cellNodes(states[i], slot))));
      slotsEl.appendChild(row);
    }
    if (states.some((s) => s.outOfHours.length)) {
      const row = document.createElement('div');
      row.className = 'slot-row slot-row-team';
      row.appendChild(hourLabel('Other times', 'slot-hour-odd'));
      cols.forEach((c, i) => row.appendChild(cellOf(c, states[i].outOfHours.map(outOfHoursBlock))));
      slotsEl.appendChild(row);
    }
  }

  // ---------- dragging a job (v149, v150) ----------
  // Three drags, all in half-hour steps:
  //   the bar along the bottom edge   later or earlier finish
  //   the bar along the top edge      earlier or later start, same finish
  //   press and hold the job itself   move it to another time, same length
  // Each one ends in reschedule(), which asks before landing on another job.
  let suppressClickUntil = 0;
  // v213 review (M3): while a job is being dragged the day is not redrawn
  // under it. A redraw (a save's refresh fetching block-outs, a window
  // narrowed past the PC width) took the job being held off the page: its
  // release never arrived, the move was dropped without a word and the day
  // stayed in "dragging". It is redrawn when the drag ends.
  let dragLive = false;
  let redrawPending = false;
  // The last drop's save (for the suite: what a drop ended up doing).
  let lastDrop = Promise.resolve(null);
  // Esc puts back a drag in progress (v213 review, M7).
  let cancelLiveDrag = null;

  // v213: before taking a job off the person who has it. v213 review: said
  // the right way round for the person asking (N1, U7), with "has started
  // it" for a job under way (P3), the time they are blocked out in the same
  // question rather than a second one after it (U5), and who will be
  // emailed (P5). Resolves { ok, askedBlocked }.
  async function confirmTakeOff(job, to, at, mins) {
    const T = TeamApi();
    const from = personKey(job);
    if (!T || !from || from === to) return { ok: true, askedBlocked: false };
    const mine = T.me();
    const U = window.Unavailability;
    const hits = to && U && at ? U.conflictsFor(to, at, at + (mins || 60) * 60000) : [];
    const blocked = hits.length ? `${to === mine ? 'You are' : `${T.label(to)} is`} blocked out then: ${U.describe(hits[0].block)}.` : '';
    const started = job.status === 'in_progress' ? `${from === mine ? 'You have' : `${T.shortName(from)} has`} started this job.` : '';
    const anyway = blocked ? ' anyway' : '';
    let title;
    let lead;
    let okLabel;
    if (!to) {
      title = from === mine ? 'Give this job back?' : 'Take it off them?';
      lead = from === mine
        ? `${job.name} is your job. Give it back? It will be nobody's job until someone is given it.`
        : `${job.name} is ${T.label(from)}'s job. Take it off them? It will be nobody's job until someone is given it.`;
      okLabel = from === mine ? 'Give it back' : 'Take it off';
    } else if (to === mine) {
      title = 'Take it yourself?';
      lead = `${job.name} is ${T.label(from)}'s job. Take it yourself?`;
      okLabel = `Take it${anyway}`;
    } else {
      title = `Give it to ${T.shortName(to)}?`;
      lead = `${job.name} is ${from === mine ? 'your' : `${T.label(from)}'s`} job. Give it to ${T.label(to)} instead?`;
      okLabel = `Give it to ${T.shortName(to)}${anyway}`;
    }
    const words = [started, lead, blocked, T.tellWords ? T.tellWords(to) : ''].filter(Boolean).join('\n\n');
    const ok = await askConfirm(words, { title, okLabel, startOnCancel: true });
    return { ok, askedBlocked: !!blocked };
  }

  // v213 review (M1): the job as it is saved now, not as it was when the day
  // was drawn. A diary left open while a phone gave the job to someone (or
  // another tab moved it) took it off them without asking. Changed since:
  // said, and the day drawn again.
  async function stillAsDrawn(job, booking) {
    const fresh = await DB.getJob(job.id).catch(() => null);
    const same = !!fresh && personKey(fresh) === personKey(job)
      && (booking ? (!fresh.scheduledAt || fresh.status === 'completed') === (!job.scheduledAt || job.status === 'completed')
        : (fresh.scheduledAt === job.scheduledAt && durationOf(fresh) === durationOf(job)));
    if (same) return true;
    toast(`${job.name || 'This job'} was just changed somewhere else. Have another look.`);
    await refresh();
    return false;
  }

  // The job now runs from startMins to endMins (minutes from midnight) on the
  // day it is already on. Returns what was saved, or null if nothing changed.
  // v213: toPerson, when given and not who has it now, also gives the job to
  // them ('' for nobody): dropped into another person's column.
  async function reschedule(job, startMins, endMins, toPerson) {
    const T = TeamApi();
    const changePerson = toPerson !== undefined && !!T && lowerEmail(toPerson) !== personKey(job);
    const to = changePerson ? lowerEmail(toPerson) : undefined;
    // v217: a move this technician can only ask the owner for: a request
    // (job-requests.js), with the job left exactly as it is meanwhile.
    if (changePerson && !T.canReassign(job, to) && T.canAsk && T.canAsk(job, to) && window.JobRequests
      && !(T.isFinished && T.isFinished(job))) {
      if (!(await stillAsDrawn(job))) return null;
      const timeMoved = startMins !== minsOfDay(job.scheduledAt) || endMins - startMins !== durationOf(job);
      await window.JobRequests.ask(job, to, timeMoved ? { extra: 'Only who does it is asked about. The time stays as it is.' } : undefined);
      await refresh();
      return null;
    }
    // What the server keeps (team.js): said now, not refused in silence later.
    if (!canChange(job)) { toast(T.refusal(job, '')); return null; }
    if (changePerson && !T.canReassign(job, to)) { toast(T.refusal(job, to)); return null; }
    // v213 review (P3): a finished job is a record of who did it.
    if (changePerson && T.isFinished && T.isFinished(job)) {
      toast(`${job.name} is finished, so the diary will not hand it to someone else. To change who did it, open the job.`);
      return null;
    }
    const open = dayStartHour() * 60;
    const close = dayEndHour() * 60;
    const oldStart = minsOfDay(job.scheduledAt);
    const oldEnd = oldStart + durationOf(job);
    // Inside working hours, unless the job already ran outside them.
    let from = Math.max(Math.min(open, oldStart), startMins);
    let until = Math.min(Math.max(close, oldEnd), endMins);
    // Never shorter than one half hour: the edge that was dragged gives way.
    if (until - from < SLOT_MINS) { if (from !== oldStart) from = until - SLOT_MINS; else until = from + SLOT_MINS; }
    const mins = until - from;
    const moved = from !== oldStart;
    if (!moved && mins === durationOf(job) && !changePerson) return null;
    const when = new Date(job.scheduledAt);
    when.setHours(0, from, 0, 0);
    const scheduledAt = when.getTime();
    // v213 review (M1): only if it is still as the day showed it.
    if (!(await stillAsDrawn(job))) return null;
    // Asked first: taking a job off the person who has it (v213), with the
    // time they are blocked out in the same question (v213 review, U5).
    const takeOff = changePerson ? await confirmTakeOff(job, to, scheduledAt, mins) : { ok: true, askedBlocked: false };
    if (!takeOff.ok) return null;
    // Shorter and in the same place cannot land on anything new. Another
    // person's column is checked against that person's day.
    if ((moved || mins > durationOf(job) || changePerson)
      && !(await confirmNoOverlap(job.id, scheduledAt, mins, changePerson ? { person: to, skipAvailable: takeOff.askedBlocked } : undefined))) return null;
    if (changePerson) {
      // The same path as the job's own "who" picker (team.js): the same save
      // and the same alert queued. Blocked-out time and that person's day
      // were checked just above.
      const saved = await T.assignJob(job.id, to, { skipBlockedCheck: true, skipClashCheck: true, quiet: true, also: { scheduledAt, scheduledDurationMins: mins } });
      if (!saved) return null;
      // v213 review (P5): and who is emailed about it, said.
      toast([`${job.name}: ${to ? T.label(to) : 'nobody'}, ${fmtTime(scheduledAt)} to ${fmtSlot(until)}.`, T.tellWords ? T.tellWords(to) : ''].filter(Boolean).join(' '));
    } else {
      await DB.updateJob(job.id, { scheduledAt, scheduledDurationMins: mins });
      toast(`${job.name}: ${fmtTime(scheduledAt)} to ${fmtSlot(until)} (${fmtHours(mins)})`);
    }
    await refresh();
    // A new start time is news for the client; a new length is not.
    if (moved) offerBookingNotice(job.id);
    return { scheduledAt, mins };
  }

  // Kept for v149 callers: the job now ends at endHour o'clock.
  async function resizeJob(job, endHour) {
    const saved = await reschedule(job, minsOfDay(job.scheduledAt), endHour * 60);
    return saved ? saved.mins : null;
  }

  function slotUnder(x, y) {
    const under = document.elementFromPoint(x, y);
    const row = under && under.closest ? under.closest('.slot-row[data-slot]') : null;
    return row ? Number(row.dataset.slot) : null;
  }

  // v213: whose column is under the pointer on a PC ('' for Unassigned), or
  // null when it is not over a column.
  function personUnder(x, y) {
    const under = document.elementFromPoint(x, y);
    const cell = under && under.closest ? under.closest('.slot-cell[data-person], .team-head[data-person]') : null;
    return cell ? cell.dataset.person : null;
  }

  // person: on a PC's columns, the column the job would land in; the rows'
  // other columns are left as they are.
  function paintPreview(from, to, person) {
    const mark = (n, on, m) => {
      n.classList.toggle('slot-drag-preview', on);
      n.classList.toggle('slot-drag-first', on && m === slotFloor(from));
      n.classList.toggle('slot-drag-last', on && m + SLOT_MINS >= to);
    };
    slotsEl.querySelectorAll('.slot-row[data-slot]').forEach((r) => {
      const m = Number(r.dataset.slot);
      const on = from !== null && m >= slotFloor(from) && m < to;
      if (person === undefined) { mark(r, on, m); return; }
      mark(r, false, m);
      r.querySelectorAll('.slot-cell').forEach((c) => mark(c, on && c.dataset.person === person, m));
    });
  }

  // One drag in progress: where the job would run if dropped now.
  function beginDrag(job, mode, grabSlot, opts) {
    const s0 = minsOfDay(job.scheduledAt);
    const e0 = s0 + durationOf(job);
    const grabOffset = mode === 'move' && grabSlot !== null ? grabSlot - slotFloor(s0) : 0;
    // v213: on a PC's columns a job can be moved into another person's.
    const columns = slotsEl.classList.contains('slot-list-team');
    const drag = { from: s0, to: e0, person: columns ? personKey(job) : undefined };
    const T = TeamApi();
    dragLive = true;
    slotsEl.classList.add('slot-dragging');
    paintPreview(drag.from, drag.to, drag.person);
    return {
      move(x, y) {
        if (columns && mode === 'move') {
          const p = personUnder(x, y);
          // v213 review (U3): the preview goes only where the job may land:
          // a technician's job is not shown dropping into someone else's
          // column only to be refused on letting go, nor a finished one.
          // v217: or where it may be asked for (team.js canAsk), and always
          // back into its own column (no change at all).
          const askable = p !== null && !!T && !!T.canAsk && T.canAsk(job, p) && !(T.isFinished && T.isFinished(job));
          if (p !== null && (!T || !T.mayMoveTo || T.mayMoveTo(job, p) || askable || p === personKey(job))) drag.person = p;
        }
        // v217: picked up only to ask about it: its time stays as it is.
        if (opts && opts.askOnly) { paintPreview(drag.from, drag.to, drag.person); return; }
        const slot = slotUnder(x, y);
        if (slot === null) { paintPreview(drag.from, drag.to, drag.person); return; }
        if (mode === 'end') { drag.from = s0; drag.to = Math.max(slotFloor(s0) + SLOT_MINS, slot + SLOT_MINS); }
        else if (mode === 'start') { drag.to = e0; drag.from = Math.min(e0 - SLOT_MINS, slot); }
        else {
          const len = e0 - s0;
          const first = Math.max(dayStartHour() * 60, Math.min(dayEndHour() * 60 - len, slot - grabOffset));
          drag.from = first; drag.to = first + len;
        }
        paintPreview(drag.from, drag.to, drag.person);
      },
      async end(commit) {
        dragLive = false;
        cancelLiveDrag = null;
        slotsEl.classList.remove('slot-dragging');
        paintPreview(null, 0, drag.person);
        const pending = redrawPending;
        redrawPending = false;
        // v217: picked up only to ask, and let go in its own column: nothing
        // to ask, and nothing of theirs to change.
        if (opts && opts.askOnly && drag.person === personKey(job)) commit = false;
        lastDrop = commit ? reschedule(job, drag.from, drag.to, drag.person) : Promise.resolve(null);
        const saved = await lastDrop;
        // A redraw asked for while it was held: now (a save redraws anyway).
        if (!saved && pending) renderAll();
        return saved;
      },
    };
  }

  // v213 review (M7): let go outside the day, the drag is put back, not
  // dropped on the last half hour it passed over. What is under the pointer
  // decides (the day's own box runs on under the bar at the top once it is
  // scrolled): a half hour, or a column, of this day.
  function overDay(x, y) {
    const under = document.elementFromPoint(x, y);
    if (!under || !slotsEl.contains(under)) return false;
    return slotUnder(x, y) !== null || personUnder(x, y) !== null;
  }
  // Esc while a job is held puts it back. The click that follows the
  // release is not a tap on the job.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !cancelLiveDrag) return;
    e.preventDefault();
    e.stopPropagation();
    const cancel = cancelLiveDrag;
    cancelLiveDrag = null;
    cancel();
    // Held until the button or finger is let go, and a moment after.
    suppressClickUntil = Number.MAX_SAFE_INTEGER;
    const release = () => { suppressClickUntil = Date.now() + 400; };
    window.addEventListener('pointerup', release, { capture: true, once: true });
    setTimeout(() => { window.removeEventListener('pointerup', release, true); if (suppressClickUntil === Number.MAX_SAFE_INTEGER) suppressClickUntil = 0; }, 30000);
  }, true);

  // The bar along the top ('start') or bottom ('end') edge of a job.
  function edgeHandle(job, edge) {
    const handle = document.createElement('div');
    handle.className = 'slot-resize slot-resize-' + edge;
    handle.dataset.resize = job.id;
    handle.dataset.edge = edge;
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', edge === 'end'
      ? `Drag to change when ${job.name} finishes`
      : `Drag to change when ${job.name} starts`);
    handle.title = edge === 'end' ? 'Drag to finish later or earlier' : 'Drag to start earlier or later';
    let drag = null;
    const finish = (commit) => { const d = drag; drag = null; if (d) d.end(commit); };
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* older browsers still get the events */ }
      drag = beginDrag(job, edge, null);
      cancelLiveDrag = () => finish(false);
    });
    handle.addEventListener('pointermove', (e) => { if (drag) drag.move(e.clientX, e.clientY); });
    // Where it was let go counts, even if no move event arrived on the way;
    // let go outside the day, it is put back (v213 review, M7).
    handle.addEventListener('pointerup', (e) => {
      if (!drag) return;
      const inside = overDay(e.clientX, e.clientY);
      if (inside) drag.move(e.clientX, e.clientY);
      finish(inside);
    });
    handle.addEventListener('pointercancel', () => finish(false));
    // The handle sits on the job: a drag must not also open the job.
    handle.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
    return handle;
  }

  // Press and hold the job, then drag it to another time. A mouse starts as
  // soon as it moves; a finger has to rest first (HOLD_MS), so that a swipe
  // still scrolls the day.
  const HOLD_MS = 350;
  const SLOP_PX = 6;
  function makeMovable(btn, job, opts) {
    let press = null;
    let drag = null;
    const start = () => {
      if (!press) return;
      press.active = true;
      try { btn.setPointerCapture(press.id); } catch (err) { /* still works without capture */ }
      btn.classList.add('slot-job-lifted');
      if (navigator.vibrate) { try { navigator.vibrate(15); } catch (err) { /* a nicety */ } }
      drag = beginDrag(job, 'move', slotUnder(press.x, press.y), opts);
      cancelLiveDrag = () => clear(false);
    };
    const clear = (commit) => {
      if (press && press.timer) clearTimeout(press.timer);
      const d = drag;
      const wasActive = press && press.active;
      press = null;
      drag = null;
      btn.classList.remove('slot-job-lifted');
      if (wasActive) suppressClickUntil = Date.now() + 400;
      if (d) d.end(commit);
    };
    btn.addEventListener('pointerdown', (e) => {
      if (e.button) return; // left button or a finger only
      if (e.target.closest && e.target.closest('.slot-resize')) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, active: false, timer: null };
      // A mouse that moves fast is off the job before its first move event:
      // keep the events coming here from the moment it is pressed.
      if (e.pointerType === 'mouse') { try { btn.setPointerCapture(e.pointerId); } catch (err) { /* still works for a slow drag */ } }
      if (e.pointerType !== 'mouse') press.timer = setTimeout(start, HOLD_MS);
    });
    btn.addEventListener('pointermove', (e) => {
      if (!press) return;
      if (!press.active) {
        const far = Math.abs(e.clientX - press.x) > SLOP_PX || Math.abs(e.clientY - press.y) > SLOP_PX;
        if (!far) return;
        if (e.pointerType === 'mouse') start(); else { clear(false); return; } // a swipe: let it scroll
      }
      if (drag) drag.move(e.clientX, e.clientY);
    });
    btn.addEventListener('pointerup', (e) => {
      // A mouse let go somewhere else without a move event in between.
      if (press && !press.active && e.pointerType === 'mouse'
        && (Math.abs(e.clientX - press.x) > SLOP_PX || Math.abs(e.clientY - press.y) > SLOP_PX)) start();
      // Let go outside the day: put back, not dropped (v213 review, M7).
      const inside = !drag || overDay(e.clientX, e.clientY);
      if (drag && inside) drag.move(e.clientX, e.clientY);
      clear(inside);
    });
    btn.addEventListener('pointercancel', () => clear(false));
    // Once a finger has lifted the job, the page must not scroll under it.
    btn.addEventListener('touchmove', (e) => { if (press && press.active) e.preventDefault(); }, { passive: false });
    btn.addEventListener('contextmenu', (e) => { if (press) e.preventDefault(); });
  }

  // Ask whether the client should be told (booking-notice.js). Never awaited
  // by the booking itself: the job is booked whatever is answered.
  function offerBookingNotice(jobId) {
    if (!window.BookingNotice) return;
    DB.getJob(jobId).then((fresh) => {
      if (!fresh) return null;
      return window.BookingNotice.offer(fresh).then(() => refresh());
    }).catch((err) => { if (window.ErrorLog) window.ErrorLog.note(err, 'diary: ask to send booking'); });
  }

  // ---------- booking into a specific slot ----------
  function unbookedJobs() {
    // Same rule as Business figures' "Waiting to book" (v165).
    if (window.Reporting && window.Reporting.waitingToBook) {
      return window.Reporting.waitingToBook(jobs).sort((a, b) => (a.nextDueAt || a.createdAt) - (b.nextDueAt || b.createdAt));
    }
    const soon = Date.now() + 30 * 24 * 60 * 60 * 1000;
    return jobs.filter((j) => {
      // A finished job's booking time is history, not a booking (v162).
      if (j.scheduledAt && j.status !== 'completed') return false;
      if (window.FollowUps && !window.FollowUps.isBooked(j) && j.followUp && j.followUp.stoppedAt) return false;
      if (j.status === 'completed' && !j.nextDueAt) return false;
      if (j.nextDueAt) return j.nextDueAt <= soon;
      return j.status !== 'completed';
    }).sort((a, b) => (a.nextDueAt || a.createdAt) - (b.nextDueAt || b.createdAt));
  }

  // v213 (D6): "+ New job here", at the top of the picker. Made here when a
  // cached page has no such button, so a new script never meets an old page
  // without it.
  function pickerNewButton() {
    let b = document.getElementById('slot-picker-new');
    if (b || !pickerModal) return b;
    const card = pickerModal.querySelector('.slot-picker-card');
    if (!card) return null;
    b = document.createElement('button');
    b.type = 'button';
    b.id = 'slot-picker-new';
    b.className = 'btn btn-primary full slot-picker-new';
    b.textContent = '+ New job here';
    if (pickerTitle && pickerTitle.parentNode === card) card.insertBefore(b, pickerTitle.nextSibling);
    else card.insertBefore(b, card.firstChild);
    const hint = card.querySelector('.slot-picker-hint');
    if (hint) hint.textContent = 'Or put a job that is waiting to be booked here:';
    b.addEventListener('click', () => {
      const slot = pendingSlotHour;
      if (slot === null) return;
      const person = pendingPerson;
      const at = new Date(selected).setHours(0, slot, 0, 0);
      closePicker();
      if (window.openNewJobAt) window.openNewJobAt({ scheduledAt: at, person, team: teamOn(), from: 'diary' });
      else toast('Reload the app to make a job from the diary.');
    });
    return b;
  }

  function openPicker(slot, person) {
    const T = TeamApi();
    const team = teamOn();
    pendingSlotHour = slot;
    pendingPerson = team ? person : undefined;
    const forWho = team && pendingPerson !== undefined ? ` · ${pendingPerson ? T.shortName(pendingPerson) : 'Unassigned'}` : '';
    pickerTitle.textContent = `Book ${fmtSlot(slot)}, ${fmtDayLabel(selected)}${forWho}`;
    pickerDuration.value = 'usual';
    pickerList.innerHTML = '';
    pickerNewButton();

    let candidates = unbookedJobs();
    // v213: a technician is offered only jobs the server lets them book here.
    if (T && !T.amAdmin()) candidates = candidates.filter((j) => T.canChange(j) && (pendingPerson === undefined || T.canReassign(j, pendingPerson)));
    if (!candidates.length) {
      pickerList.appendChild(Object.assign(document.createElement('p'), {
        className: 'empty-hint',
        textContent: 'No jobs are waiting to be booked.',
      }));
    }
    for (const job of candidates) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'picker-row';
      const name = document.createElement('span');
      name.className = 'agenda-name';
      name.textContent = `${typeIcon(job)} ${job.name}`;
      btn.appendChild(name);
      const meta = document.createElement('span');
      meta.className = 'agenda-meta';
      // v213: whose it is now, when that is not the column's person.
      const owner = team && personKey(job) && personKey(job) !== pendingPerson ? T.shortName(personKey(job)) : '';
      meta.textContent = [serviceName(job), job.address || (job.nextDueAt ? 'Due for re-inspection' : 'Not booked yet'), owner].filter(Boolean).join(' · ');
      btn.appendChild(meta);
      paintService(btn, job);
      btn.addEventListener('click', () => bookInto(job, slot, pendingPerson));
      pickerList.appendChild(btn);
    }
    pickerModal.classList.remove('hidden');
    // It opens under the finger: the second tap of a double tap must not
    // pick a job or "+ New job here" (dialog.js, v211).
    if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(pickerModal);
  }

  function closePicker() {
    pickerModal.classList.add('hidden');
    pendingSlotHour = null;
    pendingPerson = undefined;
  }

  // Books a job at a time. A finished job in the backlog is a property due
  // again: its next visit is raised and booked, and the finished job keeps
  // its own record (v162). Returns the job that was booked.
  // How long a job from the waiting list is booked for, by either route
  // (a slot in the diary with "Each job's usual length", or one-tap Book).
  // v218 (30-user test, B32): the same waiting job got 2 hours from a slot
  // (its service's usual length) and 1.5 hours from one-tap Book (its own
  // length), and the 2 hours set off a false travel warning. Now both use:
  //   - a job still to do: its own length, then its service's, then 1 hour;
  //   - a finished job (the backlog books its NEXT visit, v211): that next
  //     visit's service's usual length, then 1 hour. The finished visit's
  //     own length says nothing about the next one.
  async function usualLengthFor(job) {
    if (!job) return 60;
    if (job.status === 'completed') {
      let next = null;
      if (DB.nextVisitPlan) {
        try { next = (await DB.nextVisitPlan(job)).nextSvc; } catch (e) { next = null; }
      }
      if (!next && job.serviceId && window.Services) next = window.Services.get(job.serviceId);
      return (next && next.lengthMins) || 60;
    }
    const own = Number(job.scheduledDurationMins);
    if (Number.isFinite(own) && own > 0) return own;
    const service = job.serviceId && window.Services ? window.Services.get(job.serviceId) : null;
    return (service && service.lengthMins) || 60;
  }

  async function bookJobAt(job, scheduledAt, mins) {
    if (job.status === 'completed') {
      return DB.raiseNextVisit(job.id, { scheduledAt, scheduledDurationMins: mins });
    }
    await DB.updateJob(job.id, { scheduledAt, scheduledDurationMins: mins });
    return DB.getJob(job.id);
  }

  async function bookInto(job, slot, person) {
    const when = new Date(selected);
    when.setHours(0, slot, 0, 0);
    // v210: a job booked as a service takes that service's usual length,
    // unless a length was picked here first.
    // v211: a finished job in the backlog books its NEXT visit, which may be
    // a different service (a retic refill is followed by a station check):
    // that visit's own usual length, not the finished one's.
    // v218 (30-user test, B32): a waiting job's own length first, the same
    // as one-tap Book (usualLengthFor).
    const mins = pickerDuration.value === 'usual'
      ? await usualLengthFor(job)
      : (parseInt(pickerDuration.value, 10) || 60);
    // The grid only ever shows the tapped hour as free — it says nothing
    // about whether the chosen duration runs into the hour after, which is
    // exactly how a 2pm slot with a 3-hour job silently landed on top of a
    // 3pm booking before this existed.
    // v213: booked into a person's column, it is theirs: asked first when it
    // was someone else's, checked against their day, and given to them
    // through the same path as the job's own "who" picker.
    const T = TeamApi();
    const changePerson = person !== undefined && !!T && lowerEmail(person) !== personKey(job);
    const to = changePerson ? lowerEmail(person) : undefined;
    if (changePerson && !T.canReassign(job, to)) { toast(T.refusal(job, to)); return; }
    // v213 review (M1): the job as it is now, not as it was when the picker
    // was drawn (another phone may have booked it, or given it to someone).
    if (!(await stillAsDrawn(job, true))) { closePicker(); return; }
    const takeOff = changePerson ? await confirmTakeOff(job, to, when.getTime(), mins) : { ok: true, askedBlocked: false };
    if (!takeOff.ok) return;
    if (!(await confirmNoOverlap(job.id, when.getTime(), mins, changePerson ? { person: to, skipAvailable: takeOff.askedBlocked } : undefined))) return;
    const booked = await bookJobAt(job, when.getTime(), mins);
    if (changePerson) await T.assignJob((booked || job).id, to, { skipBlockedCheck: true, skipClashCheck: true, quiet: true });
    closePicker();
    // "4 hrs", the way the diary says it, not "(240 min)".
    const length = window.BookingEdit && window.BookingEdit.lengthLabel ? window.BookingEdit.lengthLabel(mins) : `${mins} min`;
    // v213 review (P5): who is emailed about it, said.
    const told = changePerson && T.tellWords ? T.tellWords(to) : '';
    toast(`${job.name} booked ${fmtDayLabel(selected)} at ${fmtSlot(slot)} (${length})${changePerson ? `, ${to ? `for ${T.shortName(to)}` : 'not assigned'}` : ''}${told ? `. ${told}` : ''}`);
    await refresh();
    offerBookingNotice((booked || job).id);
  }

  // ---------- backlog ----------
  function renderBacklog() {
    backlogEl.innerHTML = '';
    const items = unbookedJobs();
    const now = Date.now();

    backlogCountEl.textContent = items.length ? String(items.length) : '';
    backlogCountEl.classList.toggle('hidden', !items.length);

    if (!items.length) {
      backlogEl.appendChild(Object.assign(document.createElement('p'), {
        className: 'empty-hint',
        textContent: 'Nothing waiting to be booked.',
      }));
      return;
    }

    for (const job of items) {
      const row = document.createElement('div');
      row.className = 'backlog-row';
      paintService(row, job);

      const body = document.createElement('span');
      body.className = 'agenda-body';
      const name = document.createElement('span');
      name.className = 'agenda-name';
      name.textContent = `${typeIcon(job)} ${job.name}`;
      body.appendChild(name);
      const meta = document.createElement('span');
      meta.className = 'agenda-meta';
      if (job.nextDueAt) {
        // v211: calendar days (Common.calendarDays), as Follow-ups counts them.
        const days = window.Common && window.Common.calendarDays
          ? window.Common.calendarDays(now, job.nextDueAt)
          : Math.round((job.nextDueAt - now) / 86400000);
        // A 12-month termite job that already got its 9-month reminder
        // email and is now past its due date anyway has had the automatic
        // path exhausted — this is what send-client-message's due_reminder
        // sweep reports back as `stillDue`: the email didn't get it
        // rebooked, so it stops being a due-date line and becomes a task
        // for a human to chase directly, which reads differently to a
        // technician than "just" overdue.
        const emailedForThisDueDate = job.reminderSentForDueAt === job.nextDueAt;
        if (days <= 0 && emailedForThisDueDate) {
          meta.textContent = `📞 Overdue by ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} — call to rebook`;
          meta.classList.add('backlog-overdue', 'backlog-needs-call');
        } else {
          const dayWord = (n) => `${n} day${n === 1 ? '' : 's'}`;
          meta.textContent = days < 0 ? `Overdue by ${dayWord(Math.abs(days))}`
            : days === 0 ? 'Due today' : `Due in ${dayWord(days)}`;
          if (days <= 0) meta.classList.add('backlog-overdue');
        }
      } else {
        meta.textContent = job.address || 'Not booked yet';
      }
      body.appendChild(meta);
      row.appendChild(body);

      const bookBtn = document.createElement('button');
      bookBtn.type = 'button';
      bookBtn.className = 'btn btn-outline backlog-book';
      bookBtn.textContent = 'Book';
      // Drops it into the first free slot on the selected day, so the common
      // case is one tap; a specific time is chosen from the slot grid instead.
      bookBtn.addEventListener('click', () => bookIntoFirstFreeSlot(job));
      row.appendChild(bookBtn);

      backlogEl.appendChild(row);
    }
  }

  // One-tap Book. This used to walk whole hours from 8am looking for one that
  // was not the START of another job — which meant a job long enough to run
  // into a later booking sailed through the search, and a drive across the
  // region was not considered at all. Both mistakes were then caught (or
  // waved through) by the confirm dialog afterwards, which is the wrong place
  // to discover them: the tap is supposed to pick a time that works.
  //
  // Now it asks availability.js for the first slot that genuinely fits — the
  // job's real duration, the day's existing bookings, and the drive to and
  // from its neighbours. The confirm below stays as the safety net, and on a
  // day with nothing workable it says so instead of booking a bad time.
  async function bookIntoFirstFreeSlot(job) {
    const dayStart = new Date(selected).setHours(0, 0, 0, 0);
    const dayEnd = new Date(selected).setHours(23, 59, 59, 999);
    // v218 (B32): the same length a slot in the diary books it for.
    const mins = await usualLengthFor(job);
    // v213: what the server keeps (team.js).
    if (!canChange(job)) { toast(TeamApi().refusal(job, '')); return; }
    // v213: with a team, the first time free in this job's person's day.
    const team = teamOn();

    let slot = null;
    if (window.Availability) {
      slot = window.Availability.nextFreeSlot({
        jobs: team ? jobs.filter((j) => personKey(j) === personKey(job)) : jobs,
        durationMins: mins,
        at: job,
        excludeJobId: job.id,
        from: dayStart,
        to: dayEnd,
        // v200: never into time the person has blocked out.
        blocked: window.Unavailability ? window.Unavailability.blockedIntervals(team ? personKey(job) : window.Unavailability.personFor(job), dayStart, dayEnd) : [],
        // The technician picked this day by tapping it. If the day has already
        // been, they are back-filling work that is done, so the clock is read
        // as that morning rather than every hour being refused for having
        // passed. On today, the clock is now, so gone hours are not offered.
        now: dayEnd < Date.now() ? dayStart : Date.now(),
        policy: 'advisory',
        config: Object.assign({}, AVAIL_CONFIG, {
          // The grid opens at 7 so an early start can be chosen deliberately;
          // one tap should not put a client in at 7 just because it is empty.
          // v228: inside the business's own hours, and never on a day it is
          // closed (working-hours.js).
          hours: (() => {
            const open = availHours();
            const acc = {};
            for (let k = 0; k < 7; k++) {
              const w = open[k];
              acc[k] = w ? [Math.min(Math.max(BOOK_DEFAULT_START_HOUR, w[0]), Math.max(w[0], w[1] - 0.5)), w[1]] : null;
            }
            return acc;
          })(),
        }),
      });
    }

    // v228: a day the business is closed says so, and how to book it anyway.
    if (!slot && window.WorkingHours && window.WorkingHours.isSet() && !window.WorkingHours.forDay(selected)) {
      toast(`The business is closed on ${window.WorkingHours.DAY_NAMES[new Date(selected).getDay()]}s (Settings > Working hours). To book it anyway, tap a time in the grid.`);
      return;
    }
    if (!slot) {
      toast(`No room on ${fmtDayLabel(selected)} for a ${fmtHours(mins)} job — pick a time from the grid or try another day`);
      return;
    }

    if (!(await confirmNoOverlap(job.id, slot.startAt, mins))) return;
    const booked = await bookJobAt(job, slot.startAt, mins);
    toast(`${job.name} booked ${fmtDayLabel(selected)} at ${fmtTime(slot.startAt)}`);
    await refresh();
    offerBookingNotice((booked || job).id);
  }

  // Shared by every booking path in this file. Returns true if it's clear to
  // book, or if the technician confirmed the clash anyway — a hard block
  // would be wrong here, since a genuine double-up (two technicians, or a
  // quick 10-minute drop-in alongside a long job) is a real thing that
  // happens; the point is that nobody books over another job without seeing
  // it first.
  //
  // v213: with a team, a clash is the same person doing two jobs at once.
  // Two people at 10am is a normal morning. opts.person says whose day it
  // is when that is not the job's own person (dropped into another column,
  // or a new job, or the next visit, made for someone).
  // v213 review (C5): a job nobody has yet is nobody's time: it clashes with
  // nothing and has no drive (only the business being closed is asked).
  // v213 review (C1): a job that does not exist yet with nobody named (the
  // assistant, an old caller) is checked against everyone's day, as v212
  // did, never only the signed-in person's.
  //   opts.skipAvailable  the caller already asked about blocked-out time
  async function confirmNoOverlap(jobId, scheduledAt, durationMins, opts) {
    // First the day itself: a year typed as 1901, or a day already gone
    // (booking-edit.js checkWhen, v186). Here, so every path that books a
    // time gets it: the new-job form, the booking sheet, a drag in the
    // diary, the assistant's proposal. It was on two of the seven.
    if (window.BookingEdit && window.BookingEdit.confirmWhen && !(await window.BookingEdit.confirmWhen(scheduledAt))) return false;
    // v228: outside the business's working hours (working-hours.js), once the
    // owner has chosen them. Asked, never refused: an emergency at 7pm is
    // real work. Starts on Cancel, like the other "Book anyway" questions.
    const outside = window.WorkingHours ? window.WorkingHours.outsideWords(scheduledAt, durationMins) : '';
    if (outside && !(await askConfirm(`${outside}\n\nBook it anyway?`,
      { title: 'Outside working hours', okLabel: 'Book anyway', startOnCancel: true }))) return false;
    const all = await DB.getJobs();
    const team = !!window.Team && window.Team.isTeamMode(all);
    let person;
    if (team) {
      if (opts && opts.person !== undefined) person = lowerEmail(opts.person);
      else if (jobId) person = personKey(all.find((j) => j.id === jobId));
    }
    // v200: time the person doing it has blocked out (unavailability.js).
    // Asked, not refused: a block can be wrong, and an emergency is real.
    if (!(opts && opts.skipAvailable) && !(await confirmAvailable(jobId, scheduledAt, durationMins, team ? person : undefined))) return false;
    if (team && person === '') return true;
    let clashes = await DB.getOverlappingJobs(scheduledAt, durationMins, jobId);
    if (team && person !== undefined) clashes = clashes.filter((j) => personKey(j) === person);
    if (clashes.length) {
      const names = clashes.map((j) => `${j.name} at ${fmtTime(j.scheduledAt)}`).join(', ');
      // The three "Book anyway" questions start on Cancel (v211 review, E10):
      // one Enter, or the second of a double Enter, booked over the clash.
      return askConfirm(
        `This clashes with ${clashes.length === 1 ? 'a job already booked' : `${clashes.length} jobs already booked`}: `
        + `${names}.\n\nBook it anyway?`,
        { title: 'Already booked at that time', okLabel: 'Book anyway', startOnCancel: true }
      );
    }
    // Nothing overlaps, but the day still has to be physically possible.
    // Two jobs half an hour apart on the clock and forty minutes apart on
    // the road is not a clash by any check this file had before — it is
    // simply a promise that cannot be kept, discovered on the drive.
    // v213: the drive from that person's own jobs.
    return confirmEnoughTravelTime(jobId, scheduledAt, durationMins, team && person !== undefined ? person : undefined);
  }

  // Whose time the job needs (the assignee, or the person booking it when it
  // is nobody's yet) and whether any of it is blocked out.
  async function confirmAvailable(jobId, scheduledAt, durationMins, personEmail) {
    const U = window.Unavailability;
    if (!U || !scheduledAt) return true;
    let person = personEmail;
    if (person === undefined) {
      let job = null;
      try { job = jobId ? await DB.getJob(jobId) : null; } catch (e) { job = null; }
      person = U.personFor(job);
    }
    const hits = U.conflictsFor(person, scheduledAt, scheduledAt + (durationMins || 60) * 60000);
    if (!hits.length) return true;
    const seen = new Set();
    const lines = hits.filter((h) => !seen.has(h.block.id) && seen.add(h.block.id))
      .map((h) => `${U.whoLabel(h.block.personEmail)}: ${U.describe(h.block)}`);
    const who = U.whoLabel(person);
    return askConfirm(
      `${hits.some((h) => !h.block.personEmail) ? 'The business is' : `${who === 'You' ? 'You are' : `${who} is`}`} blocked out then.\n• ${lines.join('\n• ')}\n\nBook it anyway?`,
      { title: 'Unavailable at that time', okLabel: 'Book anyway', startOnCancel: true }
    );
  }

  async function confirmEnoughTravelTime(jobId, scheduledAt, durationMins, person) {
    // Every path out of here that is not a genuine warning returns true.
    // This is an advisory built on an estimate; it must never be the reason
    // a real booking cannot be made. The rebooking flow calls in with a null
    // jobId because the follow-up job does not exist yet, and an unguarded
    // DB.getJob(null) throwing here took the whole rebooking down with it.
    if (!jobId) return true;
    let candidate = null;
    try {
      candidate = await DB.getJob(jobId);
    } catch (e) {
      return true;
    }
    if (!hasCoords(candidate)) return true; // no coordinates, nothing to estimate

    const sameDayJobs = (await DB.getJobs()).filter((j) =>
      j.id !== jobId && j.scheduledAt && sameDay(j.scheduledAt, scheduledAt)
      && (person === undefined || personKey(j) === person));

    const endsAt = scheduledAt + durationMins * 60000;
    const problems = [];
    for (const other of sameDayJobs) {
      const travel = travelMinutesBetween(other, candidate);
      if (travel === null) continue;
      const otherEnds = other.scheduledAt + durationOf(other) * 60000;
      // Whichever side of the candidate this job sits, the gap between them
      // has to cover the drive.
      const gapMins = other.scheduledAt >= endsAt
        ? Math.round((other.scheduledAt - endsAt) / 60000)
        : Math.round((scheduledAt - otherEnds) / 60000);
      if (gapMins >= 0 && gapMins < travel) {
        problems.push(`${other.name} at ${fmtTime(other.scheduledAt)} — about ${fmtTravel(travel)} away, `
          + `with ${fmtTravel(Math.max(0, gapMins))} between them`);
      }
    }
    if (!problems.length) return true;

    return askConfirm(
      `${problems.join('\n')}\n\nThese are estimates from the addresses, not live traffic.`,
      { title: 'Not enough time to get there', okLabel: 'Book anyway', startOnCancel: true }
    );
  }

  // ---------- a better order for the day ----------
  // Shows up only when there is genuinely something to save, because a button
  // that says "this is already the best order" every day is a button nobody
  // reads. routing.js does the arithmetic; everything here is about making
  // the trade-off visible before anything moves.
  const tidyBtn = el('scheduler-tidy');

  // v213: with a team, a better order is for one person's day (each drives
  // their own): the person shown on a phone, or on a PC the first whose day
  // would save the driving. Only a day this person may change.
  let tidyJobs = null;
  function tidyCandidates() {
    if (!teamOn()) return [{ person: undefined, list: jobsOn(selected) }];
    const of = (p) => ({ person: p, list: jobsOn(selected).filter((j) => personKey(j) === p) });
    const who = isPC() ? 'all' : phoneWho(columnsFor(selected));
    if (who !== 'all') return [of(who)];
    // Everyone: each person's own day, the jobs nobody has yet as one (as
    // v212 did for the whole day), the first that is worth it.
    return Array.from(new Set(jobsOn(selected).map(personKey))).map(of);
  }

  function renderTidyButton() {
    if (!tidyBtn) return;
    tidyJobs = null;
    if (!window.Routing || viewMode === 'week') { tidyBtn.classList.add('hidden'); return; }
    for (const c of tidyCandidates()) {
      if (!c.list.every(canChange)) continue;
      const result = window.Routing.optimiseDay({ jobs: c.list, config: AVAIL_CONFIG });
      if (!(result.ok && !result.sameOrder && result.savingMins >= 10)) continue;
      tidyJobs = c.list;
      const T = TeamApi();
      const whose = c.person === undefined ? 'this day' : (c.person ? `${T.shortName(c.person)}'s day` : 'the unassigned jobs');
      tidyBtn.textContent = `Better order for ${whose} — saves ${fmtTravel(result.savingMins)} driving`;
      tidyBtn.classList.remove('hidden');
      return;
    }
    tidyBtn.classList.add('hidden');
  }

  async function proposeTidy() {
    const result = window.Routing.optimiseDay({ jobs: tidyJobs || jobsOn(selected), config: AVAIL_CONFIG });
    if (!result.ok) {
      toast(window.Routing.REASONS[result.reason] || 'This day cannot be reordered.');
      return;
    }

    const lines = result.moves.map((m) =>
      `${m.toldClient ? '📞 ' : ''}${m.name}: ${fmtTime(m.fromAt)} → ${fmtTime(m.toAt)}`);

    // The phone calls are the cost of the saving, so they are stated as
    // plainly as the saving is. A technician who moves three clients without
    // noticing they had all been sent a time has been failed by this dialog,
    // not helped by it.
    let body = `${lines.join('\n')}\n\n`
      + `${fmtTravel(result.savingMins)} less driving. `
      + `Finishes ${fmtTravel(result.finishesEarlierMins)} earlier.`;
    // v228: past the business's closing time (working-hours.js), said.
    if (result.pastClosing && window.WorkingHours && window.WorkingHours.isSet()) {
      body += `\n\nThe last job still finishes at ${fmtTime(result.after.finishesAt)}, after closing time (${window.WorkingHours.fmt((new Date(result.closesAt).getHours() * 60 + new Date(result.closesAt).getMinutes()) / 60)}).`;
    }
    if (result.alreadyToldCount) {
      body += `\n\n📞 ${result.alreadyToldCount === 1
        ? 'One of these clients has already been told their time'
        : `${result.alreadyToldCount} of these clients have already been told their time`}`
        + ' — you will need to ring them.';
    }

    const ok = await askConfirm(body, {
      title: 'Move these jobs?',
      okLabel: result.alreadyToldCount ? 'Move them anyway' : 'Use this order',
      danger: !!result.alreadyToldCount,
    });
    if (!ok) return;

    for (const m of result.moves) {
      await DB.updateJob(m.jobId, { scheduledAt: m.toAt });
    }
    toast(`Day reordered — ${fmtTravel(result.savingMins)} less driving`);
    await refresh();
  }

  if (tidyBtn) tidyBtn.addEventListener('click', proposeTidy);

  // ---------- v213: Day / Week / Month (D5) ----------
  // Month is v212's screen: the month, and the chosen day under it. Day is
  // the chosen day on its own, with arrows a day at a time. Week is seven
  // days from Monday (an Australian week): on a PC a column a day on the
  // time grid, on a phone a list of the days, each opening its day. The
  // last one chosen is kept on this device.
  const navEl = view.querySelector('.cal-nav');
  const dayHeaderEl = view.querySelector('.day-header');
  let viewsEl = document.getElementById('scheduler-views');
  if (!viewsEl && navEl) {
    viewsEl = document.createElement('div');
    viewsEl.id = 'scheduler-views';
    viewsEl.className = 'diary-views';
    viewsEl.setAttribute('role', 'group');
    viewsEl.setAttribute('aria-label', 'Show the diary by');
    for (const [v, words] of [['day', 'Day'], ['week', 'Week'], ['month', 'Month']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'diary-view';
      b.dataset.view = v;
      b.textContent = words;
      viewsEl.appendChild(b);
    }
    navEl.parentNode.insertBefore(viewsEl, navEl);
  }
  let weekEl = document.getElementById('scheduler-week');
  if (!weekEl) {
    weekEl = document.createElement('div');
    weekEl.id = 'scheduler-week';
    weekEl.className = 'diary-week hidden';
    gridEl.parentNode.insertBefore(weekEl, gridEl.nextSibling);
  }

  // Calendar days, never 24-hour steps: the week the clocks change has a
  // 23-hour Sunday (first Sunday in October) or a 25-hour one (April).
  const weekStartOf = (d) => { const s = startOfDay(d); return new Date(s.getFullYear(), s.getMonth(), s.getDate() - ((s.getDay() + 6) % 7)); };
  function weekDays(d) {
    const s = weekStartOf(d);
    return Array.from({ length: 7 }, (_, i) => new Date(s.getFullYear(), s.getMonth(), s.getDate() + i));
  }
  const MON3 = (d) => MONTHS[d.getMonth()].slice(0, 3);
  // "2 – 8 Nov 2026", "30 Nov – 6 Dec 2026", "28 Dec 2026 – 3 Jan 2027".
  function fmtWeek(days) {
    const a = days[0];
    const b = days[6];
    if (a.getMonth() === b.getMonth()) return `${a.getDate()} – ${b.getDate()} ${MON3(b)} ${b.getFullYear()}`;
    return `${a.getDate()} ${MON3(a)}${a.getFullYear() === b.getFullYear() ? '' : ` ${a.getFullYear()}`} – ${b.getDate()} ${MON3(b)} ${b.getFullYear()}`;
  }
  function fmtLongDay(d) {
    return `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
  }
  const dayId = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  // "Camden" from "14 Argyle Street, Camden NSW 2570".
  function suburbOf(address) {
    const parts = String(address || '').split(',').map((s) => s.trim()).filter((s) => s && !/^australia$/i.test(s));
    if (parts.length < 2) return '';
    return parts[parts.length - 1].replace(/\s+(NSW|VIC|QLD|SA|WA|TAS|ACT|NT)\b.*$/i, '').replace(/\s*\d{4}$/, '').trim();
  }

  function weekColumns(days) {
    const T = TeamApi();
    const cols = T.technicians(jobs).map((t) => columnFor(t.email));
    const weekJobs = days.flatMap((d) => jobsOn(d));
    for (const j of weekJobs) {
      const p = personKey(j);
      if (p && !cols.some((c) => c.person === p)) cols.push(columnFor(p));
    }
    if (weekJobs.some((j) => !personKey(j))) cols.push(columnFor(''));
    return cols;
  }

  // v228: a day outside the business's working hours (working-hours.js).
  function closedDay(d) { return !!(window.WorkingHours && window.WorkingHours.isSet() && !window.WorkingHours.forDay(d)); }
  function offWords(d) {
    // v228 review (R2-3): closed is said first, and on its own. "Alex off"
    // on a day the business is shut read as if the others were working.
    if (closedDay(d)) return 'Closed';
    const U = window.Unavailability;
    const off = U ? U.forDay(d) : [];
    if (!off.length) return '';
    if (off.some((o) => !o.block.personEmail)) return '🚫 Closed';
    return off.length === 1 ? `🚫 ${U.whoLabel(off[0].block.personEmail).split(' ')[0]} off` : `🚫 ${off.length} off`;
  }

  function renderWeek() {
    const days = weekDays(selected);
    titleEl.textContent = fmtWeek(days);
    weekEl.innerHTML = '';
    const team = teamOn();
    let who = 'all';
    if (team) {
      const cols = weekColumns(days);
      who = phoneWho(cols);
      weekEl.appendChild(whoChips(cols, who, 'scheduler-week-who',
        (p) => days.reduce((n, d) => n + jobsOn(d).filter((j) => p === 'all' || personKey(j) === p).length, 0)));
    }
    const keep = (j) => who === 'all' || personKey(j) === who;
    // v213 review (U8): with one person picked every row would repeat the
    // same name, so only "Everyone" names whose each job is.
    weekEl.appendChild(isPC() ? weekGrid(days, keep, team && who === 'all', who) : weekList(days, keep, team && who === 'all'));
  }

  // "You", a first name, "Jordan (sub)" or "Unassigned", for a week row.
  function weekWho(person) {
    const T = TeamApi();
    if (!person) return 'Unassigned';
    if (person === T.me()) return 'You';
    return T.chipName ? T.chipName(person) : T.shortName(person);
  }

  // A job carried past midnight into this day (v211), for the week: it is
  // still work on that day (v213 review, N4).
  function carriedLine(c) {
    const line = document.createElement('span');
    line.className = 'week-job week-job-carried';
    paintService(line, c.job);
    const time = document.createElement('span');
    time.className = 'week-job-time';
    time.textContent = 'cont.';
    const name = document.createElement('span');
    name.className = 'week-job-name';
    name.textContent = `${c.job.name} (${c.minutes} min, from the night before)`;
    line.append(time, name);
    return line;
  }

  // A phone's week: the seven days, each with its jobs; a day opens its day.
  function weekList(days, keep, team) {
    const box = document.createElement('div');
    box.className = 'week-list';
    box.id = 'scheduler-week-list';
    const today = startOfDay(new Date());
    for (const d of days) {
      const list = jobsOn(d).filter(keep);
      const carried = carriedInto(d).filter((c) => keep(c.job));
      const { count, minutes } = loadOf(list, carried, d);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'week-day' + (sameDay(d, today) ? ' week-today' : '');
      btn.dataset.day = dayId(d);
      const head = document.createElement('span');
      head.className = 'week-day-head';
      const nm = document.createElement('span');
      nm.className = 'week-day-name';
      nm.textContent = `${DOW[(d.getDay() + 6) % 7]} ${d.getDate()} ${MON3(d)}${sameDay(d, today) ? ' · Today' : ''}`;
      const ld = document.createElement('span');
      ld.className = 'week-day-load';
      ld.textContent = [count ? `${count} job${count === 1 ? '' : 's'} · ${fmtHours(minutes)}` : 'Nothing booked', offWords(d)].filter(Boolean).join(' · ');
      head.append(nm, ld);
      btn.appendChild(head);
      for (const c of carried) btn.appendChild(carriedLine(c));
      for (const j of list) {
        const line = document.createElement('span');
        line.className = 'week-job';
        paintService(line, j);
        const time = document.createElement('span');
        time.className = 'week-job-time';
        time.textContent = fmtTime(j.scheduledAt);
        const name = document.createElement('span');
        name.className = 'week-job-name';
        name.textContent = j.name;
        line.append(time, name);
        const where = suburbOf(j.address);
        if (where) {
          const w = document.createElement('span');
          w.className = 'week-job-where';
          w.textContent = where;
          line.appendChild(w);
        }
        if (team) {
          const p = document.createElement('span');
          p.className = 'week-job-who';
          p.append(personDot(personKey(j), 'team-dot-small'), document.createTextNode(weekWho(personKey(j))));
          line.appendChild(p);
        }
        btn.appendChild(line);
      }
      btn.setAttribute('aria-label', `${fmtLongDay(d)}: ${count ? `${count} job${count === 1 ? '' : 's'}` : 'nothing booked'}. Opens the day.`);
      btn.addEventListener('click', () => openDayUnderFinger(d));
      box.appendChild(btn);
    }
    return box;
  }

  // A PC's week: a column a day on the half-hour grid.
  function weekGrid(days, keep, team, who) {
    const grid = document.createElement('div');
    grid.className = 'week-grid';
    grid.id = 'scheduler-week-grid';
    const today = startOfDay(new Date());
    grid.appendChild(Object.assign(document.createElement('span'), { className: 'week-corner' }));
    const perDay = days.map((d) => {
      const list = jobsOn(d).filter(keep);
      // v213 review (N4): a job carried in from the night before counts too.
      const carried = carriedInto(d).filter((c) => keep(c.job));
      const starts = new Map();
      const busy = new Set();
      for (const j of list) {
        const s = minsOfDay(j.scheduledAt);
        const first = slotFloor(s);
        if (!starts.has(first)) starts.set(first, []);
        starts.get(first).push(j);
        const spans = Math.max(1, Math.ceil((s - first + durationOf(j)) / SLOT_MINS));
        for (let i = 1; i < spans; i++) busy.add(first + i * SLOT_MINS);
      }
      // Still going past 7am: those half hours are taken.
      for (const c of carried) for (let m = dayStartHour() * 60; m < c.minutes; m += SLOT_MINS) busy.add(m);
      const outOfHours = list.filter((j) => { const h = new Date(j.scheduledAt).getHours(); return h < dayStartHour() || h >= dayEndHour(); });
      return { d, list, carried, starts, busy, outOfHours };
    });
    for (const { d, list, carried } of perDay) {
      const h = document.createElement('button');
      h.type = 'button';
      h.className = 'week-head' + (sameDay(d, today) ? ' week-today' : '');
      h.dataset.day = dayId(d);
      const { count, minutes } = loadOf(list, carried, d);
      const a = document.createElement('span');
      a.className = 'week-head-day';
      a.textContent = `${DOW[(d.getDay() + 6) % 7]} ${d.getDate()}`;
      const b = document.createElement('span');
      b.className = 'week-head-load';
      b.textContent = [count ? `${count} job${count === 1 ? '' : 's'} · ${fmtHours(minutes)}` : 'Free', offWords(d)].filter(Boolean).join(' · ');
      h.append(a, b);
      h.setAttribute('aria-label', `${fmtLongDay(d)}: ${count ? `${count} job${count === 1 ? '' : 's'}` : 'nothing booked'}. Opens the day.`);
      h.addEventListener('click', () => openDayUnderFinger(d));
      grid.appendChild(h);
    }
    const person = who === 'all' ? undefined : who;
    const block = (j, carriedMins) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'week-block' + (carriedMins ? ' week-block-carried' : '');
      b.dataset.job = j.id;
      paintService(b, j);
      const top = document.createElement('span');
      top.className = 'week-block-top';
      if (team) top.appendChild(personDot(personKey(j), 'team-dot-small'));
      top.appendChild(document.createTextNode(carriedMins ? `cont. ${carriedMins} min` : fmtTime(j.scheduledAt)));
      const nm = document.createElement('span');
      nm.className = 'week-block-name';
      nm.textContent = j.name;
      b.append(top, nm);
      b.title = [j.name, carriedMins ? `from the night before, ${carriedMins} min this day` : fmtTime(j.scheduledAt), `${durationOf(j)} min`, suburbOf(j.address), team ? weekWho(personKey(j)) : ''].filter(Boolean).join(' · ');
      b.addEventListener('click', () => openJob(j.id));
      return b;
    };
    for (let slot = dayStartHour() * 60; slot < dayEndHour() * 60; slot += SLOT_MINS) {
      const onHour = slot % 60 === 0;
      grid.appendChild(Object.assign(document.createElement('span'), { className: 'week-hour', textContent: onHour ? fmtHour(slot / 60) : '' }));
      for (const day of perDay) {
        const cell = document.createElement('div');
        cell.className = 'week-cell' + (onHour ? '' : ' week-cell-half');
        cell.dataset.day = dayId(day.d);
        cell.dataset.slot = String(slot);
        // v228: outside the business's working hours, shaded.
        if (window.WorkingHours && window.WorkingHours.closedAt(day.d, slot)) cell.classList.add('week-cell-closed');
        const starting = day.starts.get(slot) || [];
        if (starting.length) {
          starting.forEach((j) => cell.appendChild(block(j)));
        } else if (day.busy.has(slot)) {
          cell.classList.add('week-cell-busy');
        } else if (mayBookFor(person)) {
          const free = document.createElement('button');
          free.type = 'button';
          free.className = 'week-free';
          free.setAttribute('aria-label', `Book ${fmtDayLabel(day.d)} at ${fmtTime(new Date(day.d).setHours(0, slot, 0, 0))}${cell.classList.contains('week-cell-closed') ? ' (outside working hours)' : ''}`);
          free.addEventListener('click', () => {
            selected = startOfDay(day.d);
            openPicker(slot, person);
          });
          cell.appendChild(free);
        }
        grid.appendChild(cell);
      }
    }
    if (perDay.some((x) => x.outOfHours.length || x.carried.length)) {
      grid.appendChild(Object.assign(document.createElement('span'), { className: 'week-hour', textContent: 'Other' }));
      for (const day of perDay) {
        const cell = document.createElement('div');
        cell.className = 'week-cell';
        day.carried.forEach((c) => cell.appendChild(block(c.job, c.minutes)));
        day.outOfHours.forEach((j) => cell.appendChild(block(j)));
        grid.appendChild(cell);
      }
    }
    return grid;
  }

  function applyViewMode() {
    const week = viewMode === 'week';
    gridEl.classList.toggle('hidden', viewMode !== 'month');
    weekEl.classList.toggle('hidden', !week);
    if (dayHeaderEl) dayHeaderEl.classList.toggle('hidden', week);
    slotsEl.classList.toggle('hidden', week);
    // A PC's day and week use the width of the screen; the month keeps its
    // reading column (its days are square).
    view.classList.toggle('diary-wide', isPC() && viewMode !== 'month');
    view.dataset.diaryView = viewMode;
    prevBtn.setAttribute('aria-label', `Previous ${viewMode}`);
    nextBtn.setAttribute('aria-label', `Next ${viewMode}`);
    if (viewsEl) {
      viewsEl.querySelectorAll('[data-view]').forEach((b) => {
        b.classList.toggle('active', b.dataset.view === viewMode);
        b.setAttribute('aria-pressed', b.dataset.view === viewMode ? 'true' : 'false');
      });
    }
  }

  function renderAll() {
    // v213 review (M3): never under a job being dragged; once it is let go.
    if (dragLive) { redrawPending = true; return; }
    applyViewMode();
    if (viewMode === 'month') renderGrid();
    if (viewMode === 'week') renderWeek();
    else renderDay();
    renderTidyButton();
  }

  function setView(mode) {
    if (!VIEWS.includes(mode)) return;
    viewMode = mode;
    writePref(VIEW_KEY, mode);
    cursor = new Date(selected.getFullYear(), selected.getMonth(), 1);
    renderAll();
  }
  function openDay(d) {
    selected = startOfDay(d);
    setView('day');
  }
  // v213 review (C3, M2): a day tapped in the week opens under the finger,
  // where a free half hour or a job now sits: the second tap of a double
  // tap must not open the slot picker or that job (dialog.js, v211).
  function openDayUnderFinger(d) {
    openDay(d);
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  }
  if (viewsEl) {
    viewsEl.addEventListener('click', (e) => {
      const b = e.target.closest ? e.target.closest('[data-view]') : null;
      if (b) setView(b.dataset.view);
    });
  }

  async function refresh() {
    jobs = await DB.getJobs();
    // v200: fetch the team's blocked-out time in the background; the
    // 'scope-unavailability' event redraws when it arrives.
    if (window.Unavailability) window.Unavailability.refresh().catch(() => {});
    renderAll();
    renderBacklog();
  }

  // The arrows: a month (as before), a week or a day at a time.
  function step(dir) {
    if (viewMode === 'month') {
      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + dir, 1);
      renderGrid();
      return;
    }
    const n = viewMode === 'week' ? 7 : 1;
    selected = new Date(selected.getFullYear(), selected.getMonth(), selected.getDate() + dir * n);
    cursor = new Date(selected.getFullYear(), selected.getMonth(), 1);
    renderAll();
  }
  prevBtn.addEventListener('click', () => step(-1));
  nextBtn.addEventListener('click', () => step(1));
  todayBtn.addEventListener('click', () => {
    cursor = startOfDay(new Date());
    selected = startOfDay(new Date());
    renderAll();
  });
  backBtn.addEventListener('click', () => {
    view.classList.add('hidden');
    if (window.showJobListView) window.showJobListView();
  });
  pickerCancel.addEventListener('click', closePicker);
  pickerModal.addEventListener('click', (e) => { if (e.target === pickerModal) closePicker(); });

  // v200: Block out time, for the day being looked at (unavailability.js).
  const blockOutBtn = document.getElementById('scheduler-block-out');
  if (blockOutBtn) {
    blockOutBtn.addEventListener('click', () => {
      if (!window.Unavailability) { toast('Reload the app to block out time.'); return; }
      // v213 review (U12): for the person whose day is being looked at (a
      // person's chip on a phone, or the week's filter), not always "Me".
      let personEmail;
      if (teamOn() && (viewMode === 'week' || !isPC())) {
        const who = phoneWho(viewMode === 'week' ? weekColumns(weekDays(selected)) : columnsFor(selected));
        if (who && who !== 'all') personEmail = who;
      }
      window.Unavailability.open({ date: selected, personEmail, onDone: () => renderAll() });
    });
  }
  // Someone else's block arriving, or one made elsewhere: redraw if open.
  document.addEventListener('scope-unavailability', () => {
    if (!view.classList.contains('hidden')) renderAll();
  });
  // v228: the working hours changed (Settings, or another phone's choice
  // arriving with the business details): the shading moves with them.
  document.addEventListener('scope-hours', () => {
    if (!view.classList.contains('hidden')) renderAll();
  });
  // The window widened to a PC or narrowed to a phone (desk.js): columns
  // side by side, or one at a time.
  document.addEventListener('scope-desk', () => {
    if (!view.classList.contains('hidden')) renderAll();
  });
  // v213 review (M1): jobs changed by a sync (another phone gave a job to
  // someone, or booked it) are drawn while the diary is open, so it is not
  // left showing who had what an hour ago. Only when something changed, and
  // never under a drag (renderAll waits for it).
  const jobsStamp = (list) => list.map((j) => `${j.id}:${j.updatedAt || 0}:${j.assignedTo || ''}:${j.scheduledAt || 0}`).sort().join('|');
  async function redrawIfChanged() {
    if (view.classList.contains('hidden')) return;
    const fresh = await DB.getJobs().catch(() => null);
    if (!fresh || jobsStamp(fresh) === jobsStamp(jobs)) return;
    jobs = fresh;
    renderAll();
    renderBacklog();
  }
  document.addEventListener('scope-sync-state', () => { redrawIfChanged(); });
  document.addEventListener('scope-job-refused', () => { redrawIfChanged(); });
  // v217: a request made, answered or cancelled: its mark on the job.
  document.addEventListener('scope-job-requests', () => {
    if (!view.classList.contains('hidden')) renderAll();
  });

  window.Scheduler = {
    async open() {
      cursor = startOfDay(new Date());
      selected = startOfDay(new Date());
      // A technician starts on their own day; the owner on whoever they
      // looked at last (phoneWho).
      whoPick = null;
      await refresh();
      if (window.hideAllAppViews) window.hideAllAppViews();
      view.classList.remove('hidden');
    },
    // Back from a job opened in the diary (v165): the same day, scrolled to
    // where it was, not today scrolled to the middle of the day.
    async reopen() {
      const scroller = view.querySelector('main.content') || document.scrollingElement;
      await refresh();
      if (window.hideAllAppViews) window.hideAllAppViews();
      view.classList.remove('hidden');
      if (typeof lastScroll === 'number') scroller.scrollTop = lastScroll;
    },
    refresh,
    // Exposed so every other booking path (the AI assistant, auto-rebook)
    // asks the same question with the same wording, instead of each writing
    // its own half of a conflict check.
    confirmNoOverlap,
    // Exposed for the suite: what the three drags end up doing.
    resizeJob,
    reschedule,
    // Exposed so the estimate itself can be tested against known distances,
    // rather than only through the booking flow that consumes it.
    travelMinutesBetween,
    // v213: Day / Week / Month, and a day opened on its own.
    setView,
    view: () => viewMode,
    openDay: (d) => { openDay(d); },
    // The seven days of the week a date is in, Monday first (for the suite).
    weekDays,
    // What the last drop of a dragged job ended up doing (for the suite):
    // resolves what was saved, or null.
    dropSettled: () => lastDrop,
  };
})();
