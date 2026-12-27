// Booking assistant — client half of the tool-use loop.
//
// The Edge Function runs the model; this file executes whatever tools the
// model asks for, against the local IndexedDB that the scheduler itself reads.
// That is deliberate: the phone is the offline source of truth, so the
// assistant sees exactly what the technician sees, including work that has not
// synced yet.
//
// book_job is the one tool that would change something. It is never executed
// straight away — it renders a confirmation card, and the technician's answer
// is what goes back to the model as the tool result. The assistant proposes;
// a human commits.
(() => {
  'use strict';

  // The client is resolved at call time rather than at load. Bailing out here
  // meant the whole panel ceased to exist whenever Supabase was unavailable —
  // including test and demo modes, where sync is deliberately switched off —
  // so a missing client turned into a missing feature with no explanation.
  // Now the panel loads, the local tools work, and only the model call needs
  // a client, which it can say plainly.
  const getClient = () => window.supabaseClient;

  const DAY_START_HOUR = 7;
  const DAY_END_HOUR = 18;
  const MAX_TOOL_ROUNDS = 8; // a stuck model must not loop forever on someone's data plan

  // The internal view of a working day, same as the scheduler's own grid:
  // half-hour steps, no lead time. availability.js ships narrower
  // public-facing defaults, which is why these are stated here rather than
  // relied on. v228: the days and hours are the business's own
  // (working-hours.js, Settings > Working hours), every day 7am–6pm until
  // the owner chooses; read each time, so a change reaches the next answer.
  const AVAIL_CONFIG = {
    get hours() {
      if (window.WorkingHours) return window.WorkingHours.availHours();
      return [0, 1, 2, 3, 4, 5, 6].reduce((acc, d) => { acc[d] = [DAY_START_HOUR, DAY_END_HOUR]; return acc; }, {});
    },
    slotStepMins: 30,
    minLeadMins: 0,
  };
  // v228: what the model is told about a day's hours: "8am–5pm", or
  // "closed" for a day the business does not work.
  function hoursWords(day) {
    if (window.WorkingHours) {
      const w = window.WorkingHours.forDay(day);
      return w ? `${window.WorkingHours.fmt(w[0])}-${window.WorkingHours.fmt(w[1])}` : 'closed';
    }
    return `${DAY_START_HOUR > 12 ? DAY_START_HOUR - 12 : DAY_START_HOUR}am-${DAY_END_HOUR - 12}pm`;
  }

  const { el } = window.Common;
  const panel = el('agent-panel');
  const logEl = el('agent-log');
  const inputEl = el('agent-input');
  const sendBtn = el('agent-send');
  const openBtn = el('agent-open');
  const closeBtn = el('agent-close');

  if (!panel) { console.warn('[schedule-agent] panel missing from the page'); return; }

  let history = [];   // the Anthropic messages array
  let busy = false;

  // ---------- local date helpers (local calendar days, never UTC) ----------
  const { pad2: pad } = window.Common;
  const toLocalDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseLocalDate = (s) => {
    const [y, m, d] = String(s).split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  };
  const parseLocalDateTime = (s) => {
    const [datePart, timePart = '09:00'] = String(s).split('T');
    const [y, m, d] = datePart.split('-').map(Number);
    const [hh, mm] = timePart.split(':').map(Number);
    return new Date(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0, 0);
  };
  const durationOf = (job) => job.scheduledDurationMins || 60;
  const fmtTime = (ts) => {
    const d = new Date(ts);
    const h = d.getHours();
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const mm = d.getMinutes();
    return `${h12}${mm ? ':' + pad(mm) : ''}${h < 12 ? 'am' : 'pm'}`;
  };

  // ---------- tool implementations ----------
  async function toolGetSchedule({ fromDate, toDate }) {
    const from = parseLocalDate(fromDate).getTime();
    const to = parseLocalDate(toDate).setHours(23, 59, 59, 999);
    const jobs = (await DB.getJobs())
      .filter((j) => j.scheduledAt && j.scheduledAt >= from && j.scheduledAt <= to)
      .sort((a, b) => a.scheduledAt - b.scheduledAt);
    return {
      bookings: jobs.map((j) => ({
        jobId: j.id,
        name: j.name,
        address: j.address || '',
        jobType: j.jobType,
        date: toLocalDate(new Date(j.scheduledAt)),
        time: fmtTime(j.scheduledAt),
        durationMins: durationOf(j),
        status: j.status,
      })),
      // Totals let the model answer "how full is Thursday" without re-adding.
      dailyTotals: Object.entries(jobs.reduce((acc, j) => {
        const k = toLocalDate(new Date(j.scheduledAt));
        acc[k] = (acc[k] || 0) + durationOf(j);
        return acc;
      }, {})).map(([date, mins]) => ({ date, jobs: jobs.filter((j) => toLocalDate(new Date(j.scheduledAt)) === date).length, hours: mins / 60 })),
    };
  }

  // The arithmetic lives in availability.js now. What this tool used to do was
  // round every duration up to a whole hour — so a 30-minute treatment ate an
  // hour and half the day's real gaps were never mentioned — and it had no idea
  // what time it was, so it reported 7am on a day already gone as free and the
  // model passed that on with a straight face.
  async function toolFindFreeSlots({ date, durationMins }) {
    const day = parseLocalDate(date);
    const dayStart = new Date(day).setHours(0, 0, 0, 0);
    const dayEnd = new Date(day).setHours(23, 59, 59, 999);
    const all = await DB.getJobs();
    const onDay = all.filter((j) =>
      j.scheduledAt && toLocalDate(new Date(j.scheduledAt)) === toLocalDate(day));
    const bookedMins = onDay.reduce((sum, j) => sum + durationOf(j), 0);

    // A stale cache can leave this file running against an older shell that
    // never fetched availability.js. Saying so is better than a crash the
    // technician sees as the assistant being broken.
    if (!window.Availability) {
      return { date, error: 'The scheduling engine has not loaded. Close and reopen the app, then try again.' };
    }

    // Asking about a day that has already been is a question about history, so
    // the clock is read as that morning and the day's real gaps get described.
    // Asking about today is a question about what is left, so hours already
    // gone are not offered.
    const dayIsPast = dayEnd < Date.now();
    const result = window.Availability.freeSlots({
      jobs: all,
      durationMins: durationMins || 60,
      from: dayStart,
      to: dayEnd,
      now: dayIsPast ? dayStart : Date.now(),
      policy: 'advisory',
      config: AVAIL_CONFIG,
      limit: 40,
      // v200: not into time the person (or the business) has blocked out.
      blocked: window.Unavailability ? window.Unavailability.blockedIntervals(window.Unavailability.currentEmail(), dayStart, dayEnd) : [],
    });
    const offToday = window.Unavailability
      ? window.Unavailability.conflictsFor(window.Unavailability.currentEmail(), dayStart, dayEnd)
        .map((o) => `${window.Unavailability.whoLabel(o.block.personEmail)}: ${window.Unavailability.describe(o.block)}`) : [];

    return {
      date,
      // So the model can say why a day has no room.
      blockedOut: offToday,
      workingHours: hoursWords(day),
      freeStartTimes: result.slots.map((s) => fmtTime(s.startAt)),
      alreadyBookedJobs: onDay.length,
      alreadyBookedHours: bookedMins / 60,
      dayIsFull: bookedMins >= 8 * 60,
      // So the model can say "that day has already been" rather than offering
      // to book into it.
      dayIsPast,
      // Slots dropped because the drive between two jobs does not fit the gap.
      // Without this the model cannot tell a booked-out day from an
      // unreachable one, and both look like an empty list.
      slotsRuledOutByTravel: result.excluded.travel,
    };
  }

  async function toolListUnbooked() {
    const soon = Date.now() + 30 * 24 * 60 * 60 * 1000;
    const jobs = (await DB.getJobs()).filter((j) => {
      if (j.scheduledAt) return false;
      if (j.status === 'completed' && !j.nextDueAt) return false;
      if (j.nextDueAt) return j.nextDueAt <= soon;
      return j.status !== 'completed';
    });
    return {
      unbooked: jobs.map((j) => ({
        jobId: j.id,
        name: j.name,
        address: j.address || '',
        jobType: j.jobType,
        dueDate: j.nextDueAt ? toLocalDate(new Date(j.nextDueAt)) : null,
        overdue: j.nextDueAt ? j.nextDueAt < Date.now() : false,
      })),
    };
  }

  async function toolSearchJobs({ query }) {
    const q = String(query || '').toLowerCase();
    const jobs = (await DB.getJobs()).filter((j) =>
      j.name.toLowerCase().includes(q) || (j.address || '').toLowerCase().includes(q));
    return {
      matches: jobs.slice(0, 10).map((j) => ({
        jobId: j.id,
        name: j.name,
        address: j.address || '',
        jobType: j.jobType,
        status: j.status,
        booked: j.scheduledAt ? `${toLocalDate(new Date(j.scheduledAt))} ${fmtTime(j.scheduledAt)}` : null,
      })),
    };
  }

  // The write path. Renders a confirm card and resolves with whatever the
  // technician chose — the model is told plainly if they declined.
  function toolBookJob({ jobId, dateTime, durationMins, why }) {
    return new Promise(async (resolve) => {
      const job = await DB.getJob(jobId);
      if (!job) { resolve({ booked: false, reason: 'No job with that id.' }); return; }
      const when = parseLocalDateTime(dateTime);
      if (!Number.isFinite(when.getTime())) { resolve({ booked: false, reason: 'Could not read that date/time.' }); return; }
      const mins = durationMins || 60;

      const card = document.createElement('div');
      card.className = 'agent-confirm';
      const text = document.createElement('div');
      text.className = 'agent-confirm-text';
      const dayLabel = when.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
      text.innerHTML = '';
      const t1 = document.createElement('strong');
      t1.textContent = job.name;
      text.appendChild(t1);
      const t2 = document.createElement('span');
      t2.textContent = `${dayLabel} at ${fmtTime(when.getTime())} · ${mins} min`;
      text.appendChild(t2);
      if (job.address) {
        const t3 = document.createElement('span');
        t3.className = 'agent-confirm-addr';
        t3.textContent = job.address;
        text.appendChild(t3);
      }
      // v260: why this time, on the card itself.
      if (typeof why === 'string' && why.trim()) {
        const t4 = document.createElement('span');
        t4.className = 'agent-confirm-why';
        t4.textContent = why.trim().slice(0, 200);
        text.appendChild(t4);
      }
      card.appendChild(text);

      const row = document.createElement('div');
      row.className = 'row gap';
      const yes = document.createElement('button');
      yes.className = 'btn btn-primary flex1';
      yes.textContent = 'Book it';
      const no = document.createElement('button');
      no.className = 'btn btn-secondary flex1';
      no.textContent = 'No';
      row.appendChild(no);
      row.appendChild(yes);
      card.appendChild(row);
      logEl.appendChild(card);
      logEl.scrollTop = logEl.scrollHeight;

      const settle = (result, label) => {
        row.remove();
        const outcome = document.createElement('span');
        outcome.className = 'agent-confirm-outcome';
        outcome.textContent = label;
        card.appendChild(outcome);
        resolve(result);
      };

      yes.addEventListener('click', async () => {
        // The assistant checks the diary before proposing a time, but that
        // check happened whenever it ran the tool — seconds or minutes
        // before this tap. If something else got booked into the same slot
        // in between (another device, the scheduler screen), this is the
        // last chance to catch it before two jobs land in one slot.
        if (window.Scheduler && window.Scheduler.confirmNoOverlap) {
          const clear = await window.Scheduler.confirmNoOverlap(jobId, when.getTime(), mins);
          if (!clear) { settle({ booked: false, reason: 'The technician cancelled — that slot was no longer free.' }, 'Cancelled'); return; }
        }
        await DB.updateJob(jobId, { scheduledAt: when.getTime(), scheduledDurationMins: mins });
        if (window.Scheduler) await window.Scheduler.refresh();
        settle({ booked: true, jobName: job.name, at: `${toLocalDate(when)} ${fmtTime(when.getTime())}`, durationMins: mins }, '✓ Booked');
      });
      no.addEventListener('click', () => {
        settle({ booked: false, reason: 'The technician declined this time. Offer an alternative or ask what suits.' }, 'Declined');
      });
    });
  }

  const TOOL_IMPLS = {
    get_schedule: toolGetSchedule,
    find_free_slots: toolFindFreeSlots,
    list_unbooked_jobs: toolListUnbooked,
    search_jobs: toolSearchJobs,
    book_job: toolBookJob,
  };

  // ---------- transport ----------
  async function callAgent(messages) {
    const client = getClient();
    if (!client) throw new Error('Sign in to use the booking assistant.');
    const now = new Date();
    const { data, error } = await client.functions.invoke('schedule-agent', {
      body: {
        messages,
        today: toLocalDate(now),
        dayName: now.toLocaleDateString('en-AU', { weekday: 'long' }),
      },
    });
    if (error) {
      let detail = '';
      try {
        if (error.context && typeof error.context.json === 'function') {
          const parsed = await error.context.json();
          detail = parsed && parsed.error ? parsed.error : '';
        }
      } catch (e) { /* fall through */ }
      throw new Error(detail || error.message || 'Assistant unavailable');
    }
    if (data && data.error) throw new Error(data.error);
    return data;
  }

  // ---------- chat rendering ----------
  function addBubble(who, text) {
    const b = document.createElement('div');
    b.className = `agent-bubble agent-${who}`;
    b.textContent = text;
    logEl.appendChild(b);
    logEl.scrollTop = logEl.scrollHeight;
    return b;
  }

  function addThinking(label) {
    const b = document.createElement('div');
    b.className = 'agent-bubble agent-thinking';
    b.textContent = label;
    logEl.appendChild(b);
    logEl.scrollTop = logEl.scrollHeight;
    return b;
  }

  const TOOL_LABELS = {
    get_schedule: 'Checking the diary…',
    find_free_slots: 'Looking for gaps…',
    list_unbooked_jobs: 'Checking what needs booking…',
    search_jobs: 'Finding that job…',
    book_job: 'Proposing a booking…',
  };

  // ---------- the demo's answers (v198) ----------
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  function demoDay(text, now) {
    const t = String(text || '').toLowerCase();
    const d = new Date(now || Date.now());
    d.setHours(0, 0, 0, 0);
    if (/\btomorrow\b/.test(t)) { d.setDate(d.getDate() + 1); return d; }
    if (/\btoday\b/.test(t)) return d;
    const named = WEEKDAYS.findIndex((w) => new RegExp(`\\b${w}\\b`).test(t));
    if (named !== -1) {
      let ahead = (named - d.getDay() + 7) % 7;
      if (/\bnext week\b/.test(t)) ahead += 7;
      d.setDate(d.getDate() + ahead);
    } else if (/\bnext week\b/.test(t)) {
      d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
    }
    return d;
  }
  async function demoAnswer(text) {
    const t = String(text || '').toLowerCase();
    const day = demoDay(t);
    const date = toLocalDate(day);
    const label = day.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
    const lead = 'Demo: answered from the sample diary.\n';
    if (/\bbook\b/.test(t)) {
      return lead + 'Here the assistant can show a day and find free times, but it does not book by message. Tap a free slot in the diary to book, or sign in to Scope for the full assistant.';
    }
    if (/\b(free|available|gap|fit|room|space)\b/.test(t)) {
      const m = /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/.exec(t);
      const mins = m ? Math.round(parseFloat(m[1]) * 60) : 60;
      const r = await toolFindFreeSlots({ date, durationMins: mins });
      if (r.error) return lead + r.error;
      if (r.dayIsPast) return lead + `${label} has already been.`;
      const len = mins % 60 ? `${mins} minute` : `${mins / 60} hour`;
      return lead + (r.freeStartTimes.length
        ? `${label}: a ${len} job fits at ${r.freeStartTimes.slice(0, 8).join(', ')}.`
        : `${label} has no room for a ${len} job.`);
    }
    const s = await toolGetSchedule({ fromDate: date, toDate: date });
    if (!s.bookings.length) return lead + `${label}: nothing booked.`;
    return lead + `${label}: ${s.bookings.length} job${s.bookings.length === 1 ? '' : 's'}.\n`
      + s.bookings.map((b) => `${b.time} ${b.name} (${b.durationMins} min)${b.address ? `, ${b.address}` : ''}`).join('\n');
  }

  async function send() {
    const text = inputEl.value.trim();
    if (!text || busy) return;
    inputEl.value = '';
    addBubble('user', text);
    history.push({ role: 'user', content: text });

    busy = true;
    sendBtn.disabled = true;
    let status = addThinking('Thinking…');

    try {
      // v198: the demo has no account to call the assistant with, so it used
      // to answer every question with "Sign in". It now answers the two
      // everyday questions from the sample diary, with the same tools the
      // real assistant uses, and says what it cannot do here.
      if (window.IS_DEMO) {
        const answer = await demoAnswer(text);
        if (status) status.remove();
        status = null;
        addBubble('assistant', answer);
        return;
      }
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const reply = await callAgent(history);
        const blocks = reply.content || [];
        history.push({ role: 'assistant', content: blocks });

        // v260: a longer note before a tool call comes back as a thinking
        // block with words in it. Empty ones are the AI's own working.
        const textOut = blocks.map((b) => (b.type === 'text' ? b.text : b.type === 'thinking' ? b.thinking : '')).filter(Boolean).join('\n').trim();
        const toolUses = blocks.filter((b) => b.type === 'tool_use');

        if (textOut) { status.remove(); addBubble('assistant', textOut); status = null; }

        if (reply.stopReason !== 'tool_use' || !toolUses.length) break;

        if (!status) status = addThinking(TOOL_LABELS[toolUses[0].name] || 'Working…');
        else status.textContent = TOOL_LABELS[toolUses[0].name] || 'Working…';

        const results = [];
        for (const use of toolUses) {
          const impl = TOOL_IMPLS[use.name];
          let result;
          try {
            result = impl ? await impl(use.input || {}) : { error: `Unknown tool ${use.name}` };
          } catch (err) {
            result = { error: err.message || String(err) };
          }
          results.push({ type: 'tool_result', tool_use_id: use.id, content: JSON.stringify(result) });
        }
        history.push({ role: 'user', content: results });
      }
      if (status) status.remove();
    } catch (err) {
      if (status) status.remove();
      addBubble('error', err.message || String(err));
    } finally {
      busy = false;
      sendBtn.disabled = false;
      inputEl.focus();
    }
  }

  sendBtn.addEventListener('click', send);
  inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  openBtn.addEventListener('click', () => {
    // Same fix as calendar-feed.js's own open handler, for the same reason:
    // these panels share the scheduler screen and used to be able to end up
    // open at once. Three of them now, so it is a list rather than a line.
    for (const id of ['calendar-feed-panel', 'reminders-panel']) {
      const other = document.getElementById(id);
      if (other) other.classList.add('hidden');
    }
    panel.classList.remove('hidden');
    if (!logEl.children.length) {
      addBubble('assistant', 'Ask me things like "what does Thursday look like", "when am I free for a 2 hour job next week", or "book the Nguyen re-inspection Tuesday morning".');
    }
    inputEl.focus();
  });
  closeBtn.addEventListener('click', () => panel.classList.add('hidden'));

  window.ScheduleAgent = {
    open: () => openBtn.click(),
    reset: () => { history = []; logEl.innerHTML = ''; },
    demoDay,
    demoAnswer,
    // v228: the suite reads what the assistant is told about a day's hours.
    findFreeSlots: toolFindFreeSlots,
  };
})();
