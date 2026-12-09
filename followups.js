// Follow-ups: the customers who are due for their next spray or inspection,
// who has been chased and how, and who has gone quiet for good.
//
// WHAT IS DUE. A property is due when a job carries nextDueAt (set when its
// report is finalised, or by a standing plan) and nothing is booked for it
// yet. A finished job keeps the time it was booked for as history, so
// "booked" means a booking on a job that is not finished — before v162 the
// diary and the Business screen read any booking time as booked, and every
// property booked through the diary dropped off the due lists for good.
//
// v210: a finished job whose service asks for a client reminder is due on
// that reminder's date too (service-reminders.js). Those items carry
// kind: 'service'; the ones above carry kind: 'due'.
//
// WHAT IS RECORDED (job.followUp, migration 046):
//   { log: [{ at, outcome, note }], snoozedUntil, stoppedAt, stoppedReason,
//     serviceReminder (v210, service-reminders.js) }
// and on a client, archivedAt / archivedReason for an offboarded customer.
//
// Pure: jobs and clients in, lists out. No DOM, no database, injectable clock.
// EXPOSES: window.FollowUps
(() => {
  'use strict';

  const DAY = 86400000;
  const SOON_DAYS = 30;

  // What a call can end in. `snoozeDays` puts the next try off; `offboard`
  // suggests letting the customer go.
  const OUTCOMES = [
    { key: 'no_answer', label: 'No answer / left a message' },
    { key: 'call_back', label: 'Call back next week', snoozeDays: 7 },
    { key: 'thinking', label: 'Thinking about it', snoozeDays: 14 },
    { key: 'booked', label: 'Booked in' },
    { key: 'not_interested', label: 'Not interested', offboard: true },
    { key: 'moved', label: 'Sold or moved away', offboard: true },
  ];
  const outcome = (key) => OUTCOMES.find((o) => o.key === key) || null;
  // v211: whole calendar days from `a` to `b` (common.js), or the hours
  // divided by 24 where Common is not loaded.
  const calDays = (a, b) => (window.Common && window.Common.calendarDays
    ? window.Common.calendarDays(a, b)
    : Math.floor((b - a) / DAY));

  const isBooked = (job) => typeof job.scheduledAt === 'number' && job.scheduledAt > 0 && job.status !== 'completed';
  const archived = (client) => !!(client && client.archivedAt);
  const fu = (job) => (job && job.followUp && typeof job.followUp === 'object' ? job.followUp : {});
  const lastActivity = (job) => Math.max(job.inspectionEndedAt || 0, job.scheduledAt || 0, job.createdAt || 0);
  // v210: a client reminder a service set is something still due.
  const reminding = (job) => {
    const SR = window.ServiceReminders;
    return !!(SR && typeof SR.recordOf === 'function' && SR.isActive(SR.recordOf(job)));
  };

  // "12 Smith St" and "12 Smith Street" are one place (same rule as clients.js).
  const placeKey = (addr) => String(addr || '').toLowerCase()
    .replace(/\b(st|street|rd|road|ave|avenue|cres|crescent|pl|place|dr|drive)\b\.?/g, '')
    .replace(/[^a-z0-9]/g, '');

  // Is there already newer work for this property or customer: a job that is
  // booked or still open, made after this one was done? Then the due date on
  // this one is already being dealt with, even though nobody cleared it (a
  // job made by hand rather than through Book next visit).
  function alreadyInHand(job, jobs) {
    const key = placeKey(job.address);
    const doneAt = job.inspectionEndedAt || job.scheduledAt || job.createdAt || 0;
    return jobs.some((j) => j.id !== job.id && j.status !== 'completed' && (j.createdAt || 0) > doneAt
      && ((key && placeKey(j.address) === key) || (job.clientId && j.clientId === job.clientId)));
  }

  // One entry per property that is due: what, when, and how the chase is going.
  function dueItems(jobs, clients, now) {
    const t = typeof now === 'number' ? now : Date.now();
    const byId = new Map((clients || []).map((c) => [c.id, c]));
    const all = jobs || [];
    const out = [];
    for (const job of all) {
      if (!job.nextDueAt || isBooked(job)) continue;
      const client = job.clientId ? byId.get(job.clientId) || null : null;
      const f = fu(job);
      if (f.stoppedAt || archived(client)) continue;
      if (alreadyInHand(job, all)) continue;
      // v211: a retic refill's stale station date, beside its refill
      // reminder: the reminder is the one card (service-reminders.js).
      if (window.ServiceReminders && typeof window.ServiceReminders.staleDue === 'function' && window.ServiceReminders.staleDue(job)) continue;
      // v211: calendar days (Common.calendarDays), as the diary counts them:
      // floor here and round there called one customer 8 and 9 days overdue.
      const days = calDays(job.nextDueAt, t);
      const log = Array.isArray(f.log) ? f.log : [];
      const last = log.length ? log[log.length - 1] : null;
      const snoozed = typeof f.snoozedUntil === 'number' && f.snoozedUntil > t;
      let level;
      if (snoozed) level = 'snoozed';
      else if (job.nextDueAt <= t) level = 'overdue';
      else if (job.nextDueAt - t <= SOON_DAYS * DAY) level = 'soon';
      else continue;
      out.push({
        job, client, level,
        dueAt: job.nextDueAt,
        daysOverdue: Math.max(0, days),
        daysUntil: Math.max(0, -days),
        what: job.jobType === 'pest_treatment' ? 'Pest treatment' : 'Termite inspection',
        attempts: log.length,
        last,
        snoozedUntil: snoozed ? f.snoozedUntil : null,
        reminderEmailed: job.reminderSentForDueAt === job.nextDueAt,
        // v220: the second reminder email (11 months) went too.
        reminder2Emailed: job.reminderSentForDueAt === job.nextDueAt && job.reminder2SentForDueAt === job.nextDueAt,
        kind: 'due',
      });
    }
    // v214: clients whose next service date came with them from a contact
    // import, while Scope has no job for them yet (kind 'client').
    for (const item of clientDueItems(all, clients, t)) out.push(item);
    // v210: the client reminders services ask for (service-reminders.js),
    // once they are within 30 days. Each says it is one (kind 'service').
    // One already sent waits under Reminders instead (v210 review).
    const SR = window.ServiceReminders;
    if (SR && typeof SR.items === 'function') {
      for (const item of SR.items(all, clients, t)) if (item.level !== 'later' && item.level !== 'sent') out.push(item);
    }
    // Most overdue first; then soonest due.
    return out.sort((a, b) => a.dueAt - b.dueAt);
  }

  // v214: a client's own next due date, brought by a contact import
  // (contacts-import.js, migration 061 next_due_at). Listed like any due
  // customer until Scope has a job for them: from then on the job is the
  // record and its own dates take over. Calls and snoozes for these are kept
  // on the client (client.followUp, the same shape as a job's). Nothing is
  // ever sent from here, as for every follow-up.
  const cfu = (client) => (client && client.followUp && typeof client.followUp === 'object' ? client.followUp : {});
  function clientDueItems(jobs, clients, now) {
    const t = typeof now === 'number' ? now : Date.now();
    const withJobs = new Set((jobs || []).map((j) => j && j.clientId).filter(Boolean));
    const out = [];
    for (const client of clients || []) {
      if (!client || typeof client.nextDueAt !== 'number' || !client.nextDueAt) continue;
      if (archived(client) || withJobs.has(client.id)) continue;
      const f = cfu(client);
      if (f.stoppedAt) continue;
      const days = calDays(client.nextDueAt, t);
      const log = Array.isArray(f.log) ? f.log : [];
      const last = log.length ? log[log.length - 1] : null;
      const snoozed = typeof f.snoozedUntil === 'number' && f.snoozedUntil > t;
      let level;
      if (snoozed) level = 'snoozed';
      else if (client.nextDueAt <= t) level = 'overdue';
      else if (client.nextDueAt - t <= SOON_DAYS * DAY) level = 'soon';
      else continue;
      out.push({
        job: null, client, level,
        dueAt: client.nextDueAt,
        daysOverdue: Math.max(0, days),
        daysUntil: Math.max(0, -days),
        what: 'Next service',
        attempts: log.length,
        last,
        snoozedUntil: snoozed ? f.snoozedUntil : null,
        reminderEmailed: false,
        kind: 'client',
      });
    }
    return out;
  }

  // v210: client reminders set for later than the next 30 days, soonest
  // first, then the ones sent in the last 60 days, waiting to hear back.
  // Shown under "Reminders", where they can be moved or removed.
  function upcomingReminders(jobs, clients, now) {
    const SR = window.ServiceReminders;
    if (!SR || typeof SR.items !== 'function') return [];
    const t = typeof now === 'number' ? now : Date.now();
    const all = SR.items(jobs || [], clients || [], t);
    return all.filter((i) => i.level === 'later')
      .concat(all.filter((i) => i.level === 'sent').sort((a, b) => b.sentAt - a.sentAt));
  }

  // Customers worth letting go, each with the reason in plain words. Never
  // acted on by itself: it is a list to look at.
  function offboardSuggestions(jobs, clients, now) {
    const t = typeof now === 'number' ? now : Date.now();
    const out = [];
    const items = dueItems(jobs, clients, t);
    for (const client of clients || []) {
      if (archived(client)) continue;
      const theirs = (jobs || []).filter((j) => j.clientId === client.id);
      let reason = '';
      const said = theirs.map((j) => fu(j).log || []).flat().sort((a, b) => (a.at || 0) - (b.at || 0)).pop();
      if (said && outcome(said.outcome) && outcome(said.outcome).offboard) {
        reason = `Last call: ${outcome(said.outcome).label.toLowerCase()}`;
      } else {
        const item = items.find((i) => i.client && i.client.id === client.id && i.level === 'overdue');
        if (item && item.daysOverdue >= 180 && item.attempts >= 3) {
          reason = `${Math.round(item.daysOverdue / 30)} months overdue, ${item.attempts} tries with no booking`;
        } else if (theirs.length && !theirs.some((j) => isBooked(j) || j.status !== 'completed' || ((j.nextDueAt || reminding(j)) && !fu(j).stoppedAt))) {
          const latest = Math.max(...theirs.map(lastActivity));
          if (latest && t - latest >= 730 * DAY) reason = `No work in ${Math.floor((t - latest) / (365 * DAY))} years and nothing due`;
        }
      }
      if (reason) out.push({ client, reason, jobs: theirs.length });
    }
    return out;
  }

  // The headline for the home screen. v210 review: a client reminder waiting
  // to be sent is not a customer overdue for their service, so it is counted
  // apart (`reminders`), and one for a client who asked not to get messages
  // has nothing to send (it stays on the list, as a call).
  // v214 review: clients due from a contact import (kind 'client') are
  // counted apart (`imported`): an old system's thousands of lapsed dates
  // made the Today banner, shown to everyone, say "1992 customers overdue".
  // They have their own place in Follow-ups ("Old system").
  function counts(jobs, clients, now) {
    const all = dueItems(jobs, clients, now);
    const items = all.filter((i) => i.kind !== 'client');
    const visits = items.filter((i) => i.kind !== 'service');
    return {
      overdue: visits.filter((i) => i.level === 'overdue').length,
      soon: items.filter((i) => i.level === 'soon').length,
      snoozed: items.filter((i) => i.level === 'snoozed').length,
      reminders: items.filter((i) => i.kind === 'service' && i.level === 'overdue' && !i.optedOut).length,
      imported: all.filter((i) => i.kind === 'client').length,
    };
  }

  // ---- changes, returned for the caller to save ----
  function logged(job, key, note, now) {
    const t = typeof now === 'number' ? now : Date.now();
    const f = { ...fu(job) };
    const o = outcome(key);
    f.log = (Array.isArray(f.log) ? f.log : []).concat([{ at: t, outcome: key, note: String(note || '').slice(0, 300) || undefined }]).slice(-50);
    if (o && o.snoozeDays) f.snoozedUntil = t + o.snoozeDays * DAY;
    else delete f.snoozedUntil;
    return f;
  }
  function snoozed(job, days, now) {
    const t = typeof now === 'number' ? now : Date.now();
    return { ...fu(job), snoozedUntil: t + days * DAY };
  }
  function stopped(job, reason, now) {
    return { ...fu(job), stoppedAt: typeof now === 'number' ? now : Date.now(), stoppedReason: String(reason || '').slice(0, 200) };
  }
  function resumed(job) {
    const f = { ...fu(job) };
    delete f.stoppedAt; delete f.stoppedReason; delete f.snoozedUntil;
    return f;
  }

  window.FollowUps = {
    OUTCOMES, outcome, isBooked, dueItems, clientDueItems, upcomingReminders, offboardSuggestions, counts,
    logged, snoozed, stopped, resumed, placeKey,
  };
})();
