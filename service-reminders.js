// ---------------------------------------------------------------------------
// service-reminders.js - the client reminder a service asks for (v210).
//
// PURPOSE   A service can say "remind the client after N months" (services.js,
//           Settings > Services). When a job of that service is finished, a
//           reminder for that client and property is put into Follow-ups,
//           N months after the visit: the reticulation refill at 32 months is
//           the one Tal uses today. It shows the date it falls due, the words
//           it would say, and it can be moved or removed until it is sent.
//
// NOTHING IS SENT BY ITSELF. Scope's rule stands: a person asks for every
//           message. "Text reminder" shows the exact words first, and only
//           then opens the phone's own messages app with them filled in; the
//           person presses send there. This file makes no network call of
//           any kind, and the server never reads what it stores:
//             - it is kept in the job's follow_up record (migration 046,
//               already live), as followUp.serviceReminder;
//             - it never sets next_due_at, reinspection_interval_months or
//               reminder_sent_for_due_at, the three columns the server's
//               yearly reminder email (send-client-message, due_reminder)
//               reads. The only part of follow_up the server reads is
//               stoppedAt, and removing a reminder never sets it.
//
// NOT A SECOND REMINDER FOR THE SAME VISIT. A job that is already due again
//           (its report gave a next date, or a repeat plan will raise one)
//           within 45 days of the reminder date, either side, is already in
//           Follow-ups for that visit, and a yearly inspection may also get
//           the server's email. So a termite inspection whose report says
//           "12 months" gets no extra reminder. A reticulation refill due
//           again at 36 months still gets its heads-up at 32. When that same
//           visit's own due card is in Follow-ups (due within 30 days, or
//           overdue), the card takes over and the reminder steps aside, so
//           the property shows once; a due card for a DIFFERENT visit (a
//           3-monthly station check) does not hide it (v210 review). Newer
//           work of the same service at the same property, done or booked
//           near the reminder date, ends the reminder for good.
//
// ASKED NOT TO GET MESSAGES (v210 review). A client whose job, or any of
//           whose jobs or phone number, says "no messages" is never offered
//           a text or email: the card says so and offers Call and Book. The
//           words end with how to stop them.
//
// SENT      Scope cannot see the person press send, so it asks "Did it go?"
//           after the app opens, and marks it sent only on a yes. A sent
//           reminder leaves Overdue and the counts, and waits under
//           Reminders for 60 days (it can be removed there), then drops off.
//
// STORED    followUp.serviceReminder = { dueAt, months, serviceId,
//           serviceName, setAt, changedAt?, removedAt?, removedReason?,
//           sentAt?, sentBy? }
//           Nothing is ever deleted: a removed reminder keeps removedAt.
//
// EXPOSES   window.ServiceReminders = { SAME_VISIT_DAYS, SOON_DAYS, recordOf,
//           isActive, plan, onFinished, items, message, contact, isMobile,
//           changedDate, removed, sent, addMonthsKeepingDay, visitDateOf,
//           nextVisitDates, renderJobRow, sendFromItem, changeDate, remove,
//           openLink, opened, linkFor, optedOut, catchUp, copyWords,
//           closeFor, SENT_SHOWN_DAYS, CATCH_UP_FROM, staleDue (v211) }
// DEPENDS   Services (services.js), FollowUps.placeKey (followups.js, read at
//           call time), DB, Org, Clients, Common.
// TESTS     tests/run-tests.js - "Service reminders (v210)" group.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.ServiceReminders) return;

  const DAY = 86400000;
  const SOON_DAYS = 30;
  // A next visit already due within this many days of the reminder date,
  // either side, is the same visit, and Follow-ups already has it.
  const SAME_VISIT_DAYS = 45;
  // How long a sent reminder stays under Reminders, waiting to hear back.
  const SENT_SHOWN_DAYS = 60;
  // Same-service work booked this long before the reminder date, or later,
  // is the client booking it again; earlier work is not (v210 review).
  const NEAR_DAYS = 183;
  // Reminders a business device sets for jobs finished elsewhere (catchUp)
  // are only for work finished since reminders arrived in v210.
  const CATCH_UP_FROM = Date.parse('2026-12-01T00:00:00');

  const fu = (job) => (job && job.followUp && typeof job.followUp === 'object' ? job.followUp : {});
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  function recordOf(job) {
    const r = fu(job).serviceReminder;
    if (!r || typeof r !== 'object' || num(r.dueAt) == null) return null;
    return r;
  }
  const isActive = (r) => !!r && !r.removedAt;
  const calDays = (a, b) => (window.Common && window.Common.calendarDays
    ? window.Common.calendarDays(a, b)
    : Math.floor((b - a) / DAY));

  // 9am on the same day of the month N months on, or that month's last day
  // when it is shorter (31 August + 6 months is 28 February), as the
  // report's own due dates are worked out (report.js computeNextDueAt).
  function addMonthsKeepingDay(ts, months) {
    const base = new Date(ts);
    const due = new Date(base.getFullYear(), base.getMonth() + Number(months), 1, 9, 0, 0, 0);
    const lastDay = new Date(due.getFullYear(), due.getMonth() + 1, 0).getDate();
    due.setDate(Math.min(base.getDate(), lastDay));
    return due.getTime();
  }

  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const fromIso = (iso) => (ISO.test(String(iso || '')) ? Date.parse(`${iso}T09:00:00`) : NaN);

  // The day of the visit: the report's own date, else the job's, else when it
  // ended. A report signed a few days late does not push the reminder out.
  function visitDateOf(job, report, now) {
    const fromReport = fromIso(report && report.sections && report.sections.clientDetails && report.sections.clientDetails.inspectionDate);
    if (Number.isFinite(fromReport)) return fromReport;
    const fromJob = fromIso(job && job.inspectionDate);
    if (Number.isFinite(fromJob)) return fromJob;
    return num(job && job.inspectionEndedAt) || num(job && job.scheduledAt) || now;
  }

  // When this property's next visit is already due or booked: the job's own
  // due date, the date its repeat plan will raise one for, and any visit
  // already raised from it.
  function nextVisitDates(job, jobs) {
    const out = [];
    if (num(job.nextDueAt)) out.push(job.nextDueAt);
    else if (Number(job.recurrenceMonths) > 0) {
      out.push(addMonthsKeepingDay(job.inspectionEndedAt || job.scheduledAt || job.createdAt || Date.now(), job.recurrenceMonths));
    }
    for (const j of jobs || []) {
      if (!j || j.id === job.id || j.recurringFromId !== job.id) continue;
      const d = num(j.scheduledAt) || num(j.nextDueAt);
      if (d) out.push(d);
    }
    return out;
  }

  // Pure. What a finished job's reminder would be, or why there is none.
  // ctx: { months, serviceId, serviceName, report, jobs, now }
  function plan(job, ctx) {
    const c = ctx || {};
    const now = num(c.now) || Date.now();
    if (!job) return { skip: 'no-job' };
    if (job.status !== 'completed') return { skip: 'not-finished' };
    const months = Number(c.months);
    if (!(months >= 1)) return { skip: 'no-reminder' };
    if (recordOf(job)) return { skip: 'already' };
    if (fu(job).stoppedAt) return { skip: 'stopped' };
    const dueAt = addMonthsKeepingDay(visitDateOf(job, c.report, now), months);
    if (nextVisitDates(job, c.jobs).some((d) => Math.abs(d - dueAt) <= SAME_VISIT_DAYS * DAY)) return { skip: 'same-visit', dueAt };
    return {
      dueAt,
      record: {
        dueAt,
        months: Math.round(months),
        serviceId: String(c.serviceId || '').slice(0, 60),
        serviceName: String(c.serviceName || '').slice(0, 120),
        setAt: now,
      },
    };
  }

  // Called when a job is finished (report.js, after the report is signed).
  // Puts the reminder on the job when its service asks for one. Never sends
  // anything, never throws into the caller.
  async function onFinished(jobId, report) {
    try {
      if (!window.DB || !window.Services) return null;
      const job = await DB.getJob(jobId);
      if (!job || !job.serviceId) return null;
      const service = window.Services.get(job.serviceId);
      const months = window.Services.remindMonthsFor(job);
      if (!months) return null;
      const jobs = await DB.getJobs();
      const out = plan(job, {
        months, report, jobs, now: Date.now(),
        serviceId: job.serviceId, serviceName: (service && service.name) || job.serviceName || '',
      });
      if (!out.record) return null;
      await DB.updateJob(job.id, { followUp: { ...fu(job), serviceReminder: out.record } });
      return out.record;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'service reminder');
      return null;
    }
  }

  // v210 review: signing is the only place a reminder was set, and a
  // subcontractor's phone (or one still on v209) does not set it. The
  // business's own device, the owner's, sets any that are missing once the
  // finished job has reached it. Only for work signed since reminders came
  // in (CATCH_UP_FROM), so old jobs are not suddenly reminded. plan() says
  // 'already' for one set before (even if removed), so this never doubles.
  async function catchUp() {
    try {
      if (!window.DB || !window.Services) return [];
      if (window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub()) return [];
      const S = window.Sync;
      if (S && typeof S.isAdmin === 'function' && !S.isAdmin()) return [];
      const jobs = await DB.getJobs();
      const set = [];
      for (const job of jobs) {
        if (!job || job.status !== 'completed' || !job.serviceId || recordOf(job) || fu(job).stoppedAt) continue;
        const months = window.Services.remindMonthsFor(job);
        if (!months) continue;
        if ((num(job.inspectionEndedAt) || num(job.updatedAt) || 0) < CATCH_UP_FROM) continue;
        // Cheap first look, without the report: a yearly inspection whose
        // due date is that same visit is skipped before anything is read.
        if (!plan(job, { months, jobs }).record) continue;
        const report = await DB.getReport(job.id).catch(() => null);
        if (!report || !report.finalizedAt || report.finalizedAt < CATCH_UP_FROM) continue;
        if (await onFinished(job.id, report)) set.push(job.id);
      }
      return set;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'service reminder catch-up');
      return [];
    }
  }

  // ---------- Who it goes to, and what it says ----------
  const placeKey = (addr) => (window.FollowUps && window.FollowUps.placeKey
    ? window.FollowUps.placeKey(addr)
    : String(addr || '').toLowerCase().replace(/[^a-z0-9]/g, ''));

  const digits = (phone) => String(phone || '').replace(/[^\d+]/g, '');
  const isMobile = (phone) => /^(?:\+?614|04)\d{8}$/.test(digits(phone));
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // v210 review: the client asked not to get messages. Every other message a
  // person is asked to send (booking details, day-before reminders) skips a
  // job marked that way; this one asks the client to book, so it skips them
  // too: this job, any job of the same client, or any job with the same
  // mobile (its last 9 digits) that says so. The server's STOP list is
  // checked as well before anything opens (sendFromItem).
  const tailOf = (phone) => String(phone || '').replace(/\D/g, '').slice(-9);
  function optedOut(job, jobs, client) {
    if (!job) return false;
    if (job.commsOptOut) return true;
    const tails = new Set([tailOf(job.clientPhone), tailOf(client && client.phone)].filter((t) => t.length === 9));
    return (jobs || []).some((j) => j && j.commsOptOut && j.id !== job.id
      && ((job.clientId && j.clientId === job.clientId) || (tails.size && tails.has(tailOf(j.clientPhone)))));
  }

  // The client's current details (the client record wins, as v164 did for
  // the next visit), else the job's.
  function contact(job, client) {
    const phone = String((client && client.phone) || job.clientPhone || '').trim();
    const email = String((client && client.email) || job.clientEmail || '').trim();
    return { phone, mobile: isMobile(phone) ? phone : '', email: EMAIL.test(email) ? email : '' };
  }

  // A first name only when the name looks like a person's: "Hi Raby" to a
  // warehouse reads as a mistake.
  const NOT_A_PERSON = /\b(pty|ltd|limited|inc|co|company|group|services|warehouse|supplies|hall|parish|church|school|centre|center|learning|units|strata|body corporate|cafe|restaurant|hotel|motel|club|council|trust|marketplace|store|shop|clinic|office|estate|agency|realty|real estate)\b/i;
  function greeting(job, client) {
    const name = String((client && client.name) || job.name || '').trim();
    const words = name.split(/\s+/).filter(Boolean);
    if (!words.length || words.length > 3 || /\d/.test(name) || NOT_A_PERSON.test(name)) return 'Hi there';
    return `Hi ${words[0]}`;
  }

  function serviceOf(job, rec) {
    const S = window.Services;
    const s = S && rec && rec.serviceId ? S.get(rec.serviceId) : (S ? S.forJob(job) : null);
    return s || null;
  }

  // Our own words, short enough for one or two text messages. What the visit
  // is decides the middle sentence. Plain facts, no claims (v210 review), and
  // the last line says how to stop them: it asks the client to book, so it
  // is a commercial message and needs a way out.
  const STOP_LINE = 'Reply STOP if you\'d rather not get these reminders.';
  function message(job, opts) {
    const o = opts || {};
    const rec = recordOf(job) || {};
    const org = (window.Org && window.Org.get) ? window.Org.get() : {};
    const biz = (window.Org && window.Org.businessName && window.Org.businessName()) || 'us';
    const phone = String(org.phone || '').trim();
    const service = serviceOf(job, rec);
    const name = (service && service.name) || rec.serviceName || job.serviceName || 'service';
    const doc = (service && service.documentType) || '';
    const at = job.address ? ` at ${job.address}` : '';
    let middle;
    if (/retic/i.test(`${rec.serviceId || ''} ${name}`)) {
      middle = `The termite reticulation system${at} will need its next refill in the coming months.`;
    } else if (doc === 'timber_pest_inspection') {
      middle = `It's nearly time for the next termite inspection${at}.`;
    } else if (doc === 'termite_monitoring') {
      middle = `The termite monitoring stations${at} are due for their next check soon.`;
    } else if (doc === 'termite_certificate') {
      middle = `The termite system${at} is due for its next check soon.`;
    } else {
      middle = `Your ${name.toLowerCase()}${at} is due again soon.`;
    }
    const close = phone ? `Call ${phone} to book a time.` : 'Reply to this message to book a time.';
    const text = `${greeting(job, o.client)}, it's ${biz}. ${middle} ${close} ${STOP_LINE}`;
    return { text, subject: `${name}: time to book again`, serviceName: name };
  }

  // ---------- Changes, returned for the caller to save ----------
  // Each keeps the rest of the follow-up record exactly as it was.
  function withRec(job, patch) {
    const f = { ...fu(job) };
    f.serviceReminder = { ...(recordOf(job) || {}), ...patch };
    return f;
  }
  const changedDate = (job, dueAt, now) => withRec(job, { dueAt, changedAt: num(now) || Date.now() });
  // reason: '' (removed by hand), 'booked', 'not interested', 'moved', 'asked to stop'.
  const removed = (job, now, reason) => withRec(job, { removedAt: num(now) || Date.now(), ...(reason ? { removedReason: String(reason).slice(0, 40) } : {}) });
  const sent = (job, via, now) => withRec(job, { sentAt: num(now) || Date.now(), sentBy: via === 'email' ? 'email' : 'text' });

  // ---------- The list ----------
  // Newer work of the same service at the same property: the client booked
  // it again, so the reminder has done its job. A visit a repeat plan raised
  // and nobody has booked yet does not count (it is the due date the
  // reminder is a heads-up for).
  function formOfService(job, rec) {
    const s = serviceOf(job, rec);
    if (s) return s.documentType;
    return window.Services ? window.Services.formOf(job) : '';
  }
  function sameService(other, job, rec) {
    if (other.serviceId) return other.serviceId === (rec.serviceId || job.serviceId);
    return !!window.Services && window.Services.formOf(other) === formOfService(job, rec);
  }
  function superseded(job, rec, all) {
    const key = placeKey(job.address);
    const doneAt = num(job.inspectionEndedAt) || num(rec.setAt) || num(job.createdAt) || 0;
    const nearFrom = rec.dueAt - NEAR_DAYS * DAY;
    return all.some((j) => {
      if (!j || j.id === job.id || (num(j.createdAt) || 0) <= doneAt) return false;
      const here = key ? placeKey(j.address) === key : !!(job.clientId && j.clientId === job.clientId);
      if (!here || !sameService(j, job, rec)) return false;
      const placeholder = j.recurringFromId === job.id && !num(j.scheduledAt) && j.status === 'new';
      if (placeholder) return false;
      // v210 review: the same service done again (it sets its own reminder),
      // or booked near the reminder date or after it. A visit of that
      // service booked long before the date is not the client answering it.
      if (j.status === 'completed') return true;
      return (num(j.scheduledAt) || num(j.createdAt) || 0) >= nearFrom;
    });
  }

  // Every reminder still to do. level: 'overdue', 'soon' (within 30 days),
  // 'snoozed' (a call said ring back later), 'later' (further out), 'sent'
  // (sent in the last 60 days, waiting to hear back). optedOut: the client
  // asked not to get messages, so there is nothing to send, only a call.
  function items(jobs, clients, now) {
    const t = num(now) || Date.now();
    const all = jobs || [];
    const byId = new Map((clients || []).map((c) => [c.id, c]));
    const out = [];
    for (const job of all) {
      const rec = recordOf(job);
      if (!isActive(rec)) continue;
      const f = fu(job);
      if (f.stoppedAt) continue;
      const client = job.clientId ? byId.get(job.clientId) || null : null;
      if (client && client.archivedAt) continue;
      if (superseded(job, rec, all)) continue;
      const sentAt = num(rec.sentAt);
      if (sentAt && t - sentAt > SENT_SHOWN_DAYS * DAY) continue;
      // The same visit's own due card is in Follow-ups (due within 30 days,
      // or overdue): it takes over, so the property shows once. A due card
      // for another visit (a 3-monthly station check) does not.
      const due = num(job.nextDueAt);
      if (!sentAt && due && due - t <= SOON_DAYS * DAY && Math.abs(due - rec.dueAt) <= SAME_VISIT_DAYS * DAY) continue;
      const snoozed = typeof f.snoozedUntil === 'number' && f.snoozedUntil > t;
      let level;
      if (sentAt) level = 'sent';
      else if (rec.dueAt - t > SOON_DAYS * DAY) level = 'later';
      else if (snoozed) level = 'snoozed';
      else if (rec.dueAt <= t) level = 'overdue';
      else level = 'soon';
      // Only calls made about this reminder: the job's due card shares the
      // record, and a "Not interested" from months before is not this one.
      const setAt = num(rec.setAt) || 0;
      const log = (Array.isArray(f.log) ? f.log : []).filter((e) => e && (num(e.at) || 0) >= setAt);
      const words = message(job, { client });
      out.push({
        kind: 'service',
        job, client, level,
        reminder: rec,
        dueAt: rec.dueAt,
        // v211: calendar days, as the due cards beside it count them.
        daysOverdue: Math.max(0, calDays(rec.dueAt, t)),
        daysUntil: Math.max(0, calDays(t, rec.dueAt)),
        what: `${words.serviceName} reminder`,
        serviceName: words.serviceName,
        attempts: log.length,
        last: log.length ? log[log.length - 1] : null,
        snoozedUntil: snoozed ? f.snoozedUntil : null,
        sentAt,
        sentBy: rec.sentBy || '',
        optedOut: optedOut(job, all, client),
        reminderEmailed: false,
      });
    }
    return out.sort((a, b) => a.dueAt - b.dueAt);
  }

  // ---------- On screen ----------
  const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  const isoOf = (ts) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  const ask = (m, o) => (window.Common && window.Common.askConfirm ? window.Common.askConfirm(m, o) : Promise.resolve(false));
  const askFor = (m, d, o) => (window.Common && window.Common.askPrompt ? window.Common.askPrompt(m, d, o) : Promise.resolve(null));

  // The one way a reminder leaves the phone: the person's own messages or
  // email app, opened with the words filled in, after they said yes. The
  // suite records the link instead, and the demo opens nothing.
  const opened = [];
  function openLink(href) {
    if (window.IS_TEST) { opened.push(href); return 'recorded'; }
    if (window.IS_DEMO) return 'demo';
    window.location.href = href;
    return 'opened';
  }

  function linkFor(via, to, words) {
    if (via === 'email') return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(words.subject)}&body=${encodeURIComponent(words.text)}`;
    return `sms:${digits(to)}?&body=${encodeURIComponent(words.text)}`;
  }

  // Asks first, word for word, then opens the phone's app, then asks whether
  // it went: Scope cannot see the send button, and on a PC an sms: link
  // often opens nothing (v210 review). Marked sent only on that yes.
  // Resolves true when it was marked sent.
  async function sendFromItem(jobId, via) {
    const job = await DB.getJob(jobId);
    if (!job || !isActive(recordOf(job))) return false;
    const client = job.clientId && DB.getClient ? await DB.getClient(job.clientId).catch(() => null) : null;
    // The client asked not to get messages: never offered, and refused here
    // too, including a number on the server's STOP list (app.js).
    const jobs = await DB.getJobs().catch(() => []);
    let stop = optedOut(job, jobs, client);
    if (!stop && typeof window.numberOptOutFor === 'function') {
      stop = !!(await window.numberOptOutFor({ ...job, clientPhone: (client && client.phone) || job.clientPhone }).catch(() => null));
    }
    if (stop) { toast('This client asked not to get messages. Ring them instead.'); return false; }
    const who = contact(job, client);
    const how = via === 'email' ? 'email' : 'text';
    const to = how === 'email' ? who.email : who.mobile;
    if (!to) { toast(how === 'email' ? 'There is no email address for this client.' : 'There is no mobile number for this client.'); return false; }
    const words = message(job, { client });
    const app = how === 'email' ? 'email' : 'messages';
    const ok = await ask(
      `To ${(client && client.name) || job.name || 'the client'}, ${to}:\n\n"${words.text}"\n\n`
      + `Your ${app} app opens with this filled in. Nothing is sent until you press send there.`,
      { title: how === 'email' ? 'Email this reminder?' : 'Text this reminder?', okLabel: how === 'email' ? 'Open email' : 'Open messages' });
    if (!ok) return false;
    const result = openLink(linkFor(how, to, words));
    if (result !== 'demo') {
      const went = await ask(
        `Did the reminder go to ${(client && client.name) || job.name || 'the client'}? Scope only marks it sent when you say so.`,
        { title: 'Did you send it?', okLabel: 'Yes, it went', cancelLabel: 'Not yet' });
      if (!went) { toast('Not marked as sent. It stays in Follow-ups.'); return false; }
    }
    const fresh = await DB.getJob(jobId);
    if (!fresh) return false;
    await DB.updateJob(fresh.id, { followUp: sent(fresh, how) });
    toast(result === 'demo'
      ? `Demo: your ${app} app would open with these words. Nothing is sent from the demo.`
      : 'Marked as sent.');
    return true;
  }

  // For a PC, where a text link may open nothing: the words, copied, to
  // paste into whatever sends the text. Called straight from the tap.
  async function copyWords(text) {
    const words = String(text || '');
    try {
      if (window.IS_TEST) { opened.push(`copy:${words}`); toast('Words copied. Paste them into your message.'); return true; }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(words);
        toast('Words copied. Paste them into your message.');
        return true;
      }
    } catch (e) { /* shown to copy by hand below */ }
    if (window.Dialog && window.Dialog.copyText) await window.Dialog.copyText('Copy these words into your message.', words, { title: 'The reminder words' });
    return false;
  }

  // A call that ended the chase ends the reminder too (v210 review): booked,
  // not interested, moved away, or asked to stop. Returns the follow-up
  // record to save, or null when there is no reminder to end.
  function closeFor(job, reason, now) {
    if (!isActive(recordOf(job))) return null;
    return removed(job, now, reason);
  }

  async function changeDate(jobId) {
    const job = await DB.getJob(jobId);
    const rec = recordOf(job);
    if (!isActive(rec) || rec.sentAt) return false;
    const picked = await askFor('When should the client be reminded?', isoOf(rec.dueAt),
      { title: 'Change the reminder date', inputType: 'date', okLabel: 'Save' });
    if (picked == null) return false;
    const at = fromIso(String(picked).trim());
    if (!Number.isFinite(at)) { toast('Pick a date for the reminder.'); return false; }
    const fresh = await DB.getJob(jobId);
    await DB.updateJob(fresh.id, { followUp: changedDate(fresh, at) });
    toast(`Reminder moved to ${fmtDay(at)}.`);
    return true;
  }

  // Also once sent (v210 review): a sent reminder waiting to hear back can
  // be cleared when the client has answered.
  async function remove(jobId) {
    const job = await DB.getJob(jobId);
    const rec = recordOf(job);
    if (!isActive(rec)) return false;
    const ok = await ask(rec.sentAt
      ? `The reminder to ${job.name || 'this client'} about their ${rec.serviceName || 'service'} comes off Follow-ups. The job and its report stay as they are.`
      : `${job.name || 'This client'} will not be reminded about their ${rec.serviceName || 'service'}. The job and its report stay as they are.`,
    { title: rec.sentAt ? 'Clear this reminder?' : 'Remove this reminder?', okLabel: rec.sentAt ? 'Clear' : 'Remove', danger: !rec.sentAt });
    if (!ok) return false;
    const fresh = await DB.getJob(jobId);
    await DB.updateJob(fresh.id, { followUp: removed(fresh, Date.now(), rec.sentAt ? 'cleared after sending' : '') });
    toast(rec.sentAt ? 'Reminder cleared.' : 'Reminder removed.');
    return true;
  }

  // The line on a finished job's screen: when the client will be reminded,
  // with Change and Remove until it is sent. `host` is where it goes;
  // `after` redraws the screen after a change.
  function renderJobRow(job, host, after) {
    const old = document.getElementById('svc-reminder-row');
    if (old) old.remove();
    const rec = recordOf(job);
    if (!host || !isActive(rec)) return null;
    const row = el('div', 'svc-reminder-row');
    row.id = 'svc-reminder-row';
    const name = rec.serviceName || (window.Services && window.Services.labelFor(job)) || 'service';
    const text = el('span', 'svc-reminder-text', rec.sentAt
      ? `Client reminder sent by ${rec.sentBy === 'email' ? 'email' : 'text'} on ${fmtDay(rec.sentAt)}.`
      : job.commsOptOut
        ? `Client reminder for the ${name.toLowerCase()}: due ${fmtDay(rec.dueAt)}. The client asked not to get messages, so it shows in Follow-ups as a call.`
        : `Client reminder for the ${name.toLowerCase()}: due ${fmtDay(rec.dueAt)}. Nothing is sent until you send it from Follow-ups.`);
    row.appendChild(text);
    if (!rec.sentAt) {
      const actions = el('span', 'svc-reminder-actions');
      const change = el('button', 'link-btn', 'Change date');
      change.type = 'button';
      change.dataset.action = 'svc-reminder-change';
      change.addEventListener('click', async () => { if (await changeDate(job.id) && after) await after(); });
      const drop = el('button', 'link-btn', 'Remove');
      drop.type = 'button';
      drop.dataset.action = 'svc-reminder-remove';
      drop.addEventListener('click', async () => { if (await remove(job.id) && after) await after(); });
      actions.append(change, drop);
      row.appendChild(actions);
    }
    host.appendChild(row);
    return row;
  }

  // v211: a retic refill signed the old way, on the station pages, took the
  // 3-monthly station check as its next due date. Its service also reminds
  // the client about the next refill (32 months), so Follow-ups showed two
  // cards for one property: a stale "due" card and the refill reminder.
  // The reminder is the one shown. Nothing is deleted: the due date stays on
  // the job, and comes back as a card if the reminder is removed. Only for a
  // service-record service that reminds (the refill), and only for a due
  // date well before the reminder's: a re-inspection in 3 months on a
  // yearly inspection is a real visit and still shows.
  function staleDue(job) {
    if (!job || num(job.nextDueAt) == null || !job.serviceId || !window.Services || !window.Services.get) return false;
    const rec = recordOf(job);
    if (!isActive(rec)) return false;
    const s = window.Services.get(job.serviceId);
    if (!s || !s.remindMonths || s.documentType !== 'termite_monitoring') return false;
    return job.nextDueAt < rec.dueAt - SAME_VISIT_DAYS * DAY;
  }

  window.ServiceReminders = {
    SAME_VISIT_DAYS, SOON_DAYS, SENT_SHOWN_DAYS, CATCH_UP_FROM, STOP_LINE,
    recordOf, isActive, plan, onFinished, items, message, contact, isMobile,
    changedDate, removed, sent, addMonthsKeepingDay, visitDateOf, nextVisitDates,
    renderJobRow, sendFromItem, changeDate, remove, openLink, opened, linkFor,
    optedOut, catchUp, copyWords, closeFor, staleDue,
    // v228: the same "Hi Jane" / "Hi there" for the On my way and review
    // texts (quick-texts.js).
    greeting,
  };

  // A finished job that reached this device from elsewhere (a subcontractor's
  // phone, a phone on an older Scope) gets its reminder here: once the app
  // has loaded, and after each sync settles. Never under the suite, which
  // calls catchUp itself.
  if (!window.IS_TEST) {
    let timer = null;
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => { catchUp(); }, 2500); };
    window.addEventListener('load', soon);
    document.addEventListener('scope-sync-state', soon);
  }
})();
