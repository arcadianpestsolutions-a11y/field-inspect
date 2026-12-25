// When an annual re-inspection reminder is due, and when it is not.
//
// Shared between the send-client-message Edge Function (which runs under Deno)
// and the browser test suite, same arrangement as _shared/reminder-sms.js and
// _shared/acceptance.js. These rules decide whether a real email goes to a
// real client unprompted, so they are worth a test, and a rule that only
// exists inside a Deno handler cannot have one.
//
// ---------------------------------------------------------------------------
// WHY THIS FILE EXISTS AT ALL.
//
// There were two functions doing this job. send-due-reminders had the timing
// rules and no org filter — any signed-in technician could make it read and
// email every business's client list. send-client-message had the org filter,
// the opt-out check and the send log, and NO timing rules: its due_reminder
// sweep selected every job with a due date set and would have emailed a client
// whose inspection is eleven months away.
//
// Each had the half the other was missing. The timing rules moved here, into
// the function that was already scoped correctly, and send-due-reminders was
// retired rather than fixed — two functions that email the same clients is a
// standing invitation to fix a rule in one of them.

// Three months before the due date: the "remind at 9 months of a 12-month
// cycle" rule, phrased as a countdown FROM the due date rather than a count-up
// from the inspection, because the due date is what is actually stored
// (next_due_at) and what everything else is computed from.
export const MONTHS_BEFORE_DUE = 3;

// Only a standard annual cycle. A 3- or 6-month interval exists because a
// technician judged a specific property higher-risk, and a fixed
// "remind 3 months early" rule grafted onto a 3-month cycle would fire before
// the previous visit had finished being written up.
export const ANNUAL_INTERVAL_MONTHS = 12;

// Real calendar-month arithmetic, not a fixed day count, because the due date
// itself is computed in calendar months (see computeNextDueAt in report.js).
// "90 days before" drifts against it as soon as months of different lengths
// are involved.
//
// setMonth alone overflows: three months before 31 May is 31 February, which
// becomes 3 March. Clamped to the last day of the target month instead, which
// is what a person means by it.
export function monthsBefore(epochMs, months) {
  const d = new Date(epochMs);
  const targetMonth = d.getMonth() - months;
  const clamped = new Date(d.getFullYear(), targetMonth + 1, 0).getDate();
  return new Date(
    d.getFullYear(), targetMonth, Math.min(d.getDate(), clamped),
    d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(),
  ).getTime();
}

// Returns a reason the reminder must NOT go out, or null when it may.
//
// Reasons are codes rather than sentences because they are shown back in the
// dry run next to a job, and whoever reads that list is deciding who to ring.
export function dueReminderTiming(job, now) {
  const due = job && job.next_due_at;
  if (due == null) return 'no-due-date';

  // A null interval is an older job from before migration 012 added the
  // column. Treated as not-annual rather than assumed annual: guessing wrong
  // here sends an unsolicited email about a cycle nobody chose.
  const months = job.reinspection_interval_months;
  if (months !== ANNUAL_INTERVAL_MONTHS) return 'not-an-annual-cycle';

  if (now < monthsBefore(due, MONTHS_BEFORE_DUE)) return 'too-early';
  return null;
}

// Already reminded for this exact due date, and the date has now passed with
// nothing rebooked. Nothing further is emailed — chasing somebody who ignored
// the reminder is a phone call, not a second email — so these are reported so
// a person can work through them.
//
// Rebooking clears next_due_at (see rebookJob in app.js), so a job that has
// been rebooked drops out of here on the next run without anything to undo.
export function needsAPhoneCall(job, now) {
  if (!job || job.next_due_at == null) return false;
  if (job.reminder_sent_for_due_at !== job.next_due_at) return false;
  return now >= job.next_due_at;
}

// ---------------------------------------------------------------------------
// v220: TWO EMAILS, AT 9 AND 11 MONTHS (Tal, 9 Dec 2026).
//
// "general pests and termite inspections should be automatically sent client
// reminder emails 9 months after service and then again at 11 months after
// service if not rebooked." The due date stays the anchor (12 months after
// the visit, see computeNextDueAt in report.js), so 9 months after the visit
// is 3 months before the due date (MONTHS_BEFORE_DUE, above) and 11 months is
// 1 month before it.
//
// Both emails stop at the due date. A client who is past due gets no email
// at all: they are the phone-call list in Follow-ups, as before. That bound
// is also what stops a first run emailing every client from years back.
export const SECOND_MONTHS_BEFORE_DUE = 1;

// The second email never lands within three weeks of the first. Without
// this, switching the emails on for a client who is already past 11 months
// would send both inside a week (one today, one tomorrow).
export const MIN_GAP_DAYS = 21;

const DAY_MS = 86400000;

// Which email (if any) is due for this job right now. Returns { step: 1 } or
// { step: 2 } when one may go, else { reason } with a code:
//   'no-due-date', 'not-an-annual-cycle', 'too-early'  (from dueReminderTiming)
//   'past-due'             the due date has come: a phone call, not an email
//   'already-sent'         both emails have gone for this due date
//   'too-early-for-second' the first has gone; 11 months is not here yet
//   'too-soon-after-first' 11 months is here, but the first went < 21 days ago
//
// A second email is never the first one a client gets: step 2 needs the
// first email's stamp for this same due date. The stamps hold the due date
// they were sent for, so a new due date (a later visit) starts again at 1.
// reminder_last_sent_at null with the first stamp set means the first went
// before the column existed (migration 069): nothing to measure, so allowed.
export function dueReminderStep(job, now, opts) {
  const o = opts || {};
  const early = dueReminderTiming(job, now);
  if (early) return { reason: early };
  const due = job.next_due_at;
  if (now >= due) return { reason: 'past-due' };
  if (job.reminder_sent_for_due_at !== due) return { step: 1 };
  if (job.reminder2_sent_for_due_at === due) return { reason: 'already-sent' };
  const secondMonths = Number.isFinite(o.secondMonthsBefore) ? o.secondMonthsBefore : SECOND_MONTHS_BEFORE_DUE;
  if (now < monthsBefore(due, secondMonths)) return { reason: 'too-early-for-second' };
  const gapDays = Number.isFinite(o.minGapDays) ? o.minGapDays : MIN_GAP_DAYS;
  const last = job.reminder_last_sent_at;
  if (typeof last === 'number' && Number.isFinite(last) && now - last < gapDays * DAY_MS) {
    return { reason: 'too-soon-after-first' };
  }
  return { step: 2 };
}

// Which jobs get these emails at all: a general pest service or a termite
// inspection, read from the job's own report (document_type), falling back
// to the job when the report says nothing (an older report, or none). Not a
// certificate, an action plan, a monitoring visit or a retic refill, even on
// a 12-month cycle. Returns 'general_pest', 'timber_pest_inspection' or ''.
export const REMINDED_DOCUMENTS = ['general_pest', 'timber_pest_inspection'];
export function remindedDocument(job, reportDocumentType) {
  const fromReport = String(reportDocumentType || '');
  if (fromReport) return REMINDED_DOCUMENTS.includes(fromReport) ? fromReport : '';
  if (job && job.job_type === 'pest_treatment') return 'general_pest';
  const preferred = String((job && job.preferred_document_type) || '');
  if (!preferred || preferred === 'timber_pest_inspection') return job && job.job_type === 'termite' ? 'timber_pest_inspection' : '';
  return '';
}

// "12 Smith St" and "12 Smith Street" are one place. The same rule as
// placeKey in followups.js (and clients.js), so the server and Follow-ups
// agree on who has already rebooked.
export function placeKey(addr) {
  return String(addr || '').toLowerCase()
    .replace(/\b(st|street|rd|road|ave|avenue|cres|crescent|pl|place|dr|drive)\b\.?/g, '')
    .replace(/[^a-z0-9]/g, '');
}

// Has this client rebooked? Another job of the business, for the same client
// or the same place, made or visited after this one was done: booked, still
// open, or done since. Or a job that follows this one (recurring_from_id),
// which is what "Book the next visit" and a repeat plan make. Mirrors
// alreadyInHand in followups.js, plus the link and work done since. There is
// no cancelled status on a job: a cancelled booking is deleted, and then it
// is not in the list.
export function rebookedBy(job, jobs) {
  if (!job) return null;
  const key = placeKey(job.address);
  const doneAt = Number(job.inspection_ended_at || job.scheduled_at || job.created_at || 0);
  for (const j of jobs || []) {
    if (!j || j.id === job.id) continue;
    if (j.recurring_from_id && j.recurring_from_id === job.id) return j;
    const samePlace = !!key && placeKey(j.address) === key;
    const sameClient = !!job.client_id && j.client_id === job.client_id;
    if (!samePlace && !sameClient) continue;
    const later = Number(j.created_at || 0) > doneAt
      || Number(j.scheduled_at || 0) > doneAt
      || Number(j.inspection_ended_at || 0) > doneAt;
    if (later) return j;
  }
  return null;
}

// v220 review: did this client ask not to be emailed, on this job or any
// other? jobs.comms_opt_out is kept per job, and a job made through New Job
// starts false, so a client turned off on last year's job would otherwise get
// this year's reminder. The same client (client_id), the same email (either
// the job's or one in `emails`, e.g. the client record's), or the same mobile
// (its last 9 digits), as the app's rule (service-reminders.js optedOut). A
// tick the app put there itself when the customer was offboarded
// (follow_up.mutedByOffboard, see carriesOptOut in db.js) is not the client
// asking, and does not follow them to a new booking.
export function clientOptedOut(job, jobs, emails) {
  if (!job) return false;
  const mail = (e) => String(e || '').trim().toLowerCase();
  const tail = (p) => String(p || '').replace(/\D/g, '').slice(-9);
  const myEmails = new Set([mail(job.client_email), ...(emails || []).map(mail)].filter(Boolean));
  const myTail = tail(job.client_phone);
  for (const j of jobs || []) {
    if (!j || !j.comms_opt_out) continue;
    if (j.id !== job.id && j.follow_up && j.follow_up.mutedByOffboard) continue;
    if (j.id === job.id) return true;
    if (job.client_id && j.client_id === job.client_id) return true;
    if (myEmails.size && myEmails.has(mail(j.client_email))) return true;
    if (myTail.length === 9 && tail(j.client_phone) === myTail) return true;
  }
  return false;
}

// The start of today in Sydney, as epoch ms: the "once a day" for the daily
// send (organisations.due_reminders_last_run). A run claims the day only when
// the last run was before this. Works in Deno and the browser (Intl).
// v255: `timeZone` is the business's own clock.
export function sydneyDayStart(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone: timeZone || 'Australia/Sydney', hourCycle: 'h23',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(now));
  const get = (type) => Number((parts.find((p) => p.type === type) || {}).value || 0);
  const msIntoDay = ((get('hour') * 60 + get('minute')) * 60 + get('second')) * 1000 + (now % 1000);
  return now - msIntoDay;
}
