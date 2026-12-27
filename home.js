// ---------------------------------------------------------------------------
// home.js - the numbers behind the PC home screen (v208), and the one search
// box in the bar across the top.
//
// PURPOSE   On a PC, Scope opens on a home screen: today's jobs, what needs
//           doing, and what happened this week. This works all of that out
//           from the records already on the device.
// HOW       One pass over each kind of record. A business with years of work
//           has thousands of jobs, and the screen must still draw at once, so
//           nothing here looks a record up inside a loop over another kind of
//           record (follow-ups.js does, which is fine for its own screen but
//           not for a screen that opens every morning).
// EXPOSES   window.Home = { build, searchIndex, search, jobTypeLabel, dayLabel,
//           followUpsDue, ownsJob, ACTIVITY_DAYS, ACTIVITY_MAX, UNSENT_DAYS }
// DEPENDS   Pipeline (pipeline.js) for which enquiries need chasing,
//           Invoicing (invoicing.js) for "paid". Both optional.
// TESTS     tests/run-tests.js - "PC home (v208)" group.
//
// Pure: records in, a plain object out. No DOM, no database, the clock is
// passed in.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const DAY = 86400000;
  // How far back "Recent activity" looks, counting today.
  const ACTIVITY_DAYS = 7;
  // A busy week can hold hundreds of events; the screen shows the newest.
  const ACTIVITY_MAX = 40;
  // A signed report not emailed is only nagged about for a month. Older ones
  // were most likely handed over another way (printed, or a client link), and
  // a list that never empties stops being read.
  const UNSENT_DAYS = 30;

  const startOfDay = (ts) => {
    const d = new Date(ts);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const addDays = (ts, n) => {
    const d = new Date(ts);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
  };
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

  // "12 Smith St" and "12 Smith Street" are one place: the same rule as
  // followups.js and clients.js.
  const placeKey = (addr) => String(addr || '').toLowerCase()
    .replace(/\b(st|street|rd|road|ave|avenue|cres|crescent|pl|place|dr|drive)\b\.?/g, '')
    .replace(/[^a-z0-9]/g, '');

  // An ISO date ('2026-09-30') as a local midnight, never through Date.parse
  // (which reads a bare date as UTC and moves a Sydney morning to yesterday).
  function isoToLocalMs(iso) {
    if (!iso || typeof iso !== 'string') return null;
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d).getTime();
  }

  const isPaid = (inv) => (window.Invoicing && window.Invoicing.isPaid
    ? window.Invoicing.isPaid(inv)
    : !!inv && (!!inv.paidAt || String(inv.xeroStatus || '').toUpperCase() === 'PAID'));
  // The same rules as reporting.js, so the home screen and Business figures
  // never disagree about what is sent, unpaid or overdue.
  const isSent = (inv) => inv.status === 'sent' || !!inv.emailedAt || !!inv.xeroInvoiceId;
  const isVoided = (inv) => String(inv.xeroStatus || '').toUpperCase() === 'VOIDED';
  const upper = (s) => String(s || '').toUpperCase();
  // A Square copy that can still be paid (square.js has the same rule).
  const SQUARE_ENDED = new Set(['CANCELED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'PAID']);
  const squareLive = (inv) => !!inv.squareInvoiceId && !SQUARE_ENDED.has(upper(inv.squareStatus));
  const isBooked = (job) => typeof job.scheduledAt === 'number' && job.scheduledAt > 0 && job.status !== 'completed';

  function jobTypeLabel(job) {
    if (!job) return '';
    // v210: the service it was booked as (services.js); a job made before
    // services keeps the words it always had.
    const named = window.Services && window.Services.labelFor ? window.Services.labelFor(job) : '';
    if (named) return named;
    if (job.jobType === 'pest_treatment') return 'Pest treatment';
    if (job.preferredDocumentType === 'termite_monitoring') return 'Monitoring visit';
    return 'Termite inspection';
  }

  // "Today", "Yesterday", or "Monday 30 November".
  function dayLabel(ts, now) {
    const d = startOfDay(ts);
    const today = startOfDay(now);
    if (d === today) return 'Today';
    if (d === addDays(today, -1)) return 'Yesterday';
    return new Date(ts).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
  }

  // Follow-ups overdue now: the same answer as FollowUps.counts(...).overdue,
  // worked out with an index instead of a scan of every job for every due one.
  // `open` holds the jobs not yet finished, by place and by client; `due` the
  // jobs whose next service date has passed and that nothing is booked for.
  function followUpsDue(due, open, clientsById, now) {
    const out = [];
    for (const job of due) {
      const f = job.followUp && typeof job.followUp === 'object' ? job.followUp : {};
      if (f.stoppedAt) continue;
      if (typeof f.snoozedUntil === 'number' && f.snoozedUntil > now) continue;
      const client = job.clientId ? clientsById.get(job.clientId) : null;
      if (client && client.archivedAt) continue;
      // v211: a retic refill's stale station date: its refill reminder is
      // counted instead (service-reminders.js staleDue).
      if (window.ServiceReminders && typeof window.ServiceReminders.staleDue === 'function' && window.ServiceReminders.staleDue(job)) continue;
      // Already in hand: newer work for this place or customer, still open.
      const doneAt = job.inspectionEndedAt || job.scheduledAt || job.createdAt || 0;
      const newer = (list) => !!list && list.some((j) => j.id !== job.id && (j.createdAt || 0) > doneAt);
      const key = placeKey(job.address);
      if ((key && newer(open.byPlace.get(key))) || (job.clientId && newer(open.byClient.get(job.clientId)))) continue;
      out.push(job);
    }
    return out;
  }

  // A job that is this person's to invoice: public.owns_job, the database's
  // own rule (assigned to them, or to nobody yet), through invoicing.js.
  function ownsJob(job, email) {
    if (window.Invoicing && typeof window.Invoicing.ownsJob === 'function') return window.Invoicing.ownsJob(job, email);
    const a = String((job && job.assignedTo) || '').trim().toLowerCase();
    return !a || (!!email && a === String(email).trim().toLowerCase());
  }

  // data: { jobs, reports, invoices, clients, leads }
  // opts: { followups, invoices, enquiries, clients, reminders (booleans:
  //         which parts this person sees), hours (working hours for enquiries),
  //         mine (a technician's email, v209: the invoice counts and lines
  //         are only for their own jobs and those jobs' invoices),
  //         mineUnassigned (v216: false leaves out the jobs nobody is
  //         assigned to from `mine`; left out means they count),
  //         todayFor (v213, a team: whose jobs "today" lists and counts: an
  //         email, '' for the ones nobody has yet; left out for everyone's) }
  function build(data, now, opts) {
    const o = opts || {};
    const d = data || {};
    const jobs = Array.isArray(d.jobs) ? d.jobs : [];
    const todayFor = typeof o.todayFor === 'string' ? o.todayFor.trim().toLowerCase() : null;
    const todayHas = (j) => todayFor === null || String(j.assignedTo || '').trim().toLowerCase() === todayFor;
    const reports = Array.isArray(d.reports) ? d.reports : [];
    // A technician's own jobs (v209), for everything to do with invoices.
    // v216: without the jobs nobody is assigned to when the owner set them
    // to invoice only jobs given to them (mineUnassigned: false).
    const mineHas = (j) => ownsJob(j, o.mine) && (o.mineUnassigned !== false || !!String(j.assignedTo || '').trim());
    const ownIds = o.mine ? new Set(jobs.filter((j) => j && j.id && mineHas(j)).map((j) => j.id)) : null;
    const invoices = (Array.isArray(d.invoices) ? d.invoices : []).filter((inv) => !ownIds || (inv && ownIds.has(inv.jobId)));
    const clients = Array.isArray(d.clients) ? d.clients : [];
    const leads = Array.isArray(d.leads) ? d.leads : [];
    const t = typeof now === 'number' ? now : Date.now();

    const dayStart = startOfDay(t);
    const tomorrow = addDays(dayStart, 1);
    const since = addDays(dayStart, -(ACTIVITY_DAYS - 1));
    const unsentSince = t - UNSENT_DAYS * DAY;
    const recent = (ts) => num(ts) >= since && num(ts) <= t + 60000;
    const events = [];

    // ---- reports: by job, and what was signed or sent this week ----
    const reportByJob = new Map();
    const unsent = [];
    for (const r of reports) {
      if (!r || !r.jobId) continue;
      reportByJob.set(r.jobId, r);
      if (recent(r.finalizedAt)) events.push({ kind: 'report_signed', at: r.finalizedAt, jobId: r.jobId });
      if (recent(r.emailedAt)) events.push({ kind: 'report_sent', at: r.emailedAt, jobId: r.jobId });
      if (r.finalizedAt && r.finalizedAt >= unsentSince && !r.emailedAt) unsent.push(r);
    }

    // ---- invoices: which jobs have one, and what is owed ----
    const invoiced = new Set();
    const unpaid = [];
    const drafts = [];
    const notInSquare = [];
    const squareWarnings = [];
    let overdueCount = 0;
    const todayMs = dayStart;
    for (const inv of invoices) {
      if (!inv) continue;
      // A draft is "started"; one the client has been asked to pay is "sent"
      // (usability review, v208: opening an invoice made a draft that Recent
      // activity called "raised", though nothing had gone anywhere).
      if (o.invoices && !isVoided(inv)) {
        if (isSent(inv)) {
          const sentAt = num(inv.emailedAt) || num(inv.sentAt) || num(inv.createdAt);
          if (recent(sentAt)) events.push({ kind: 'invoice_sent', at: sentAt, invoice: inv });
        } else if (recent(inv.createdAt)) {
          events.push({ kind: 'invoice_started', at: inv.createdAt, invoice: inv });
        }
      }
      if (o.invoices && recent(inv.paidAt)) events.push({ kind: 'invoice_paid', at: inv.paidAt, invoice: inv });
      // A voided invoice counts for nothing, as in reporting.js: its job is
      // still not invoiced, and it is not owed.
      if (isVoided(inv)) continue;
      if (inv.jobId) invoiced.add(inv.jobId);
      // The Money screen's "Still drafts": not sent, not paid.
      if (!isSent(inv) && !isPaid(inv)) drafts.push(inv);
      if (isSent(inv) && !isPaid(inv)) {
        const due = isoToLocalMs(inv.dueDate);
        const overdue = due !== null && due < todayMs;
        if (overdue) overdueCount++;
        unpaid.push({ invoice: inv, overdue, dueMs: due });
        // Square (v209 review): the owner sees which owed invoices are not
        // in Square, so one that failed or waited is not missed.
        if (o.square && !squareLive(inv) && upper(inv.squareStatus) !== 'PAID') notInSquare.push(inv);
      }
      // Square took money that does not match, or took it as well as cash.
      if (o.square && upper(inv.squareStatus) === 'PAID' && inv.squareError) squareWarnings.push(inv);
    }

    // ---- clients ----
    const clientsById = new Map();
    // v214: a contact import is one thing that happened, however long it took.
    const imports = new Map();
    for (const c of clients) {
      if (!c || !c.id) continue;
      clientsById.set(c.id, c);
      if (o.clients === false || !recent(c.createdAt)) continue;
      if (c.importBatch) {
        const b = imports.get(c.importBatch) || { kind: 'client_import', at: c.createdAt, count: 0 };
        b.count++;
        b.at = Math.min(b.at, c.createdAt);
        imports.set(c.importBatch, b);
      } else events.push({ kind: 'client_new', at: c.createdAt, client: c });
    }
    for (const b of imports.values()) events.push(b);

    // ---- enquiries ----
    let leadsToChase = 0;
    if (o.enquiries) {
      for (const l of leads) if (l && recent(l.createdAt)) events.push({ kind: 'lead_new', at: l.createdAt, lead: l });
      if (window.Pipeline && window.Pipeline.dueList) {
        try { leadsToChase = window.Pipeline.dueList({ leads, now: t, hours: o.hours }).length; } catch (e) { leadsToChase = 0; }
      }
    }

    // ---- jobs: the one pass ----
    const jobsById = new Map();
    const today = [];
    const notInvoiced = [];
    const open = { byPlace: new Map(), byClient: new Map() };
    const dueCandidates = [];
    const push = (map, key, job) => { const list = map.get(key); if (list) list.push(job); else map.set(key, [job]); };
    for (const j of jobs) {
      if (!j || !j.id) continue;
      jobsById.set(j.id, j);
      const at = j.scheduledAt;
      if (typeof at === 'number' && at >= dayStart && at < tomorrow && todayHas(j)) today.push(j);
      const ended = num(j.inspectionEndedAt);
      if (recent(ended)) events.push({ kind: 'job_done', at: ended, job: j });
      if (o.invoices && (!ownIds || ownIds.has(j.id))) {
        const rep = reportByJob.get(j.id);
        // v258: a report started and not signed is not finished work yet
        // (it shows under the reports to finish). Same rule as reporting.js.
        const doneAt = rep && !rep.finalizedAt ? 0 : (ended || num(rep && rep.finalizedAt));
        if (doneAt && !invoiced.has(j.id)) notInvoiced.push({ job: j, doneAt });
      }
      if (o.followups) {
        if (j.status !== 'completed') {
          const key = placeKey(j.address);
          if (key) push(open.byPlace, key, j);
          if (j.clientId) push(open.byClient, j.clientId, j);
        }
        if (j.nextDueAt && j.nextDueAt <= t && !isBooked(j)) dueCandidates.push(j);
      }
    }
    today.sort((a, b) => (a.scheduledAt - b.scheduledAt) || String(a.name || '').localeCompare(String(b.name || '')));
    notInvoiced.sort((a, b) => b.doneAt - a.doneAt);
    drafts.sort((a, b) => num(b.createdAt) - num(a.createdAt));
    // Tomorrow's clients with no reminder yet: the job list's own nudge
    // (reminder-nudge.js), by its own rules, from mid-afternoon.
    let reminders = [];
    const RN = window.ReminderNudge;
    if (o.reminders && RN && typeof RN.dueTomorrow === 'function' && (!RN.isTimeToNudge || RN.isTimeToNudge(new Date(t)))) {
      try { reminders = RN.dueTomorrow(jobs, new Date(t)); } catch (e) { reminders = []; }
    }
    unpaid.sort((a, b) => (b.overdue - a.overdue) || ((a.dueMs || 0) - (b.dueMs || 0)));
    const followups = o.followups ? followUpsDue(dueCandidates, open, clientsById, t) : [];
    // v214 review: a client whose next due date came from a contact import
    // is not counted here, as FollowUps.counts() does not count them in the
    // overdue figure: an old system's thousands of lapsed dates said "2073
    // follow-ups due". They wait in Follow-ups under "Old system".
    // v210: a service's client reminder that has fallen due is a follow-up
    // too (service-reminders.js), counted the way the Follow-ups screen does.
    const SR = window.ServiceReminders;
    if (o.followups && SR && typeof SR.items === 'function') {
      try {
        // Not one already sent, nor one for a client who asked not to get
        // messages (v210 review): FollowUps.counts().reminders.
        for (const item of SR.items(jobs, clients, t)) if (item.level === 'overdue' && !item.optedOut) followups.push(item.job);
      } catch (e) { /* the count without them */ }
    }
    const unsentReports = unsent
      .filter((r) => jobsById.has(r.jobId))
      .sort((a, b) => b.finalizedAt - a.finalizedAt);

    // ---- recent activity, newest first, in days ----
    const nameOfJob = (job) => (job && (job.name || job.address)) || 'a job';
    const lines = [];
    for (const e of events) {
      let text = '';
      let ref = null;
      if (e.kind === 'job_done') {
        text = `Job finished for ${nameOfJob(e.job)}`;
        ref = { type: 'job', id: e.job.id };
      } else if (e.kind === 'report_signed' || e.kind === 'report_sent') {
        const job = jobsById.get(e.jobId);
        if (!job) continue; // a report for a job no longer on this device
        const rep = reportByJob.get(e.jobId);
        const cd = (rep && rep.sections && rep.sections.clientDetails) || {};
        const who = cd.clientName || nameOfJob(job);
        text = e.kind === 'report_signed' ? `Report signed for ${who}` : `Report sent to ${who}`;
        ref = { type: 'report', id: e.jobId };
      } else if (e.kind === 'invoice_started' || e.kind === 'invoice_sent' || e.kind === 'invoice_paid') {
        const inv = e.invoice;
        const who = inv.clientName || inv.propertyAddress || 'a client';
        const no = inv.number ? `Invoice ${inv.number}` : 'An invoice';
        text = e.kind === 'invoice_started' ? `${no} started for ${who}, not sent yet`
          : e.kind === 'invoice_sent' ? `${no} sent to ${who}`
          : `${no} paid by ${who}`;
        ref = { type: 'invoice', id: inv.id, jobId: inv.jobId || null };
      } else if (e.kind === 'client_new') {
        text = `New client: ${String(e.client.name || '').trim() || e.client.phone || e.client.email || 'no name yet'}`;
        ref = { type: 'client', id: e.client.id };
      } else if (e.kind === 'lead_new') {
        text = `New enquiry from ${String(e.lead.name || '').trim() || e.lead.phone || 'someone'}`;
        ref = { type: 'lead', id: e.lead.id };
      } else if (e.kind === 'client_import') {
        text = `${e.count.toLocaleString('en-AU')} ${e.count === 1 ? 'client' : 'clients'} imported`;
        ref = { type: 'clients' };
      }
      lines.push({ kind: e.kind, at: e.at, text, ref });
    }
    lines.sort((a, b) => b.at - a.at);

    // Many clients or enquiries added in the same minute is one thing that
    // happened (an import, or old jobs grouped into clients), not twenty.
    const grouped = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.kind === 'client_new' || line.kind === 'lead_new') {
        const minute = Math.floor(line.at / 60000);
        let k = i;
        while (k + 1 < lines.length && lines[k + 1].kind === line.kind && Math.floor(lines[k + 1].at / 60000) === minute) k++;
        const n = k - i + 1;
        if (n >= 3) {
          grouped.push({
            kind: line.kind, at: line.at, count: n,
            text: line.kind === 'client_new' ? `${n} new clients added` : `${n} new enquiries`,
            ref: { type: line.kind === 'client_new' ? 'clients' : 'leads' },
          });
          i = k;
          continue;
        }
      }
      grouped.push(line);
    }
    const shown = grouped.slice(0, ACTIVITY_MAX);
    const activity = [];
    for (const line of shown) {
      const label = dayLabel(line.at, t);
      const last = activity[activity.length - 1];
      if (last && last.label === label) last.items.push(line);
      else activity.push({ label, day: startOfDay(line.at), items: [line] });
    }

    return {
      now: t,
      dayStart,
      today,
      counts: {
        jobsToday: today.length,
        doneToday: today.filter((j) => j.status === 'completed').length,
        followupsDue: followups.length,
        notInvoiced: notInvoiced.length,
        unpaid: unpaid.length,
        overdue: overdueCount,
        unsentReports: unsentReports.length,
        leadsToChase,
        drafts: drafts.length,
        reminders: reminders.length,
        notInSquare: notInSquare.length,
        squareWarnings: squareWarnings.length,
      },
      lists: { followups, notInvoiced, unpaid, unsentReports, drafts, reminders, notInSquare, squareWarnings },
      jobsById,
      activity,
      activityMore: Math.max(0, grouped.length - shown.length),
    };
  }

  // ---------- The search box ----------
  // Built once from what is on the device and searched on every key press, so
  // a key press never waits on the database.
  const digitsOf = (s) => {
    const d = String(s || '').replace(/\D/g, '');
    return /^61\d{9}$/.test(d) ? '0' + d.slice(2) : d; // +61 4.. is 04..
  };
  const lower = (s) => String(s || '').toLowerCase();

  // What is searched, written the way people type it (usability review,
  // v208): punctuation and apostrophes do not count ("st georges" finds
  // "St George's", "INV1046" finds "INV-1046"), and a street word matches its
  // short form both ways ("88 Raby Rd" finds "88 Raby Road").
  const STREET = {
    road: 'rd', street: 'st', avenue: 'ave', crescent: 'cres', place: 'pl', drive: 'dr', highway: 'hwy',
    parade: 'pde', court: 'ct', terrace: 'tce', lane: 'ln', boulevard: 'bvd', circuit: 'cct', close: 'cl',
  };
  const STREET_ALT = Object.create(null);
  for (const [long, short] of Object.entries(STREET)) { STREET_ALT[long] = short; STREET_ALT[short] = long; }
  const APOS = /['‘’`]/g;
  const NOT_WORD = /[^\p{L}\p{N}]+/gu;
  const HAS_PUNCT = /[^\p{L}\p{N}]/u;
  const words = (s) => lower(s).replace(APOS, '').replace(NOT_WORD, ' ').trim();
  function hayOf(parts) {
    const raw = lower(parts.filter(Boolean).join(' ')).replace(APOS, '');
    const plain = raw.replace(NOT_WORD, ' ').trim();
    const extra = [];
    for (const w of plain.split(' ')) if (STREET_ALT[w]) extra.push(STREET_ALT[w]);
    // "inv-1046" is also "inv1046".
    for (const tok of raw.split(/\s+/)) {
      if (!HAS_PUNCT.test(tok)) continue;
      const joined = tok.replace(NOT_WORD, '');
      if (joined) extra.push(joined);
    }
    return extra.length ? `${plain} ${extra.join(' ')}` : plain;
  }

  // opts: { clients, invoices } - whether this person searches those at all.
  function searchIndex(data, opts) {
    const o = opts || {};
    const d = data || {};
    const rows = [];
    const add = (row) => { row.key = words(row.name); rows.push(row); };
    if (o.clients !== false) {
      for (const c of d.clients || []) {
        if (!c || !c.id || c.archivedAt) continue;
        add({
          type: 'client', id: c.id, at: c.updatedAt || c.createdAt || 0,
          name: String(c.name || '').trim() || c.phone || c.email || 'Unnamed client',
          meta: [c.phone, c.address || c.email].filter(Boolean).join(' · '),
          hay: hayOf([c.name, c.address, c.email, c.phone]),
          digits: digitsOf(c.phone),
        });
      }
    }
    for (const j of d.jobs || []) {
      if (!j || !j.id) continue;
      add({
        type: 'job', id: j.id, at: j.scheduledAt || j.createdAt || 0,
        name: j.name || j.address || 'Unnamed job',
        meta: [j.address, jobTypeLabel(j)].filter(Boolean).join(' · '),
        job: j,
        // v210: "flea" finds the flea treatments. Only a booked service's
        // name: the old labels would make "pest" match every job.
        hay: hayOf([j.name, j.address, j.clientPhone, window.Services && window.Services.labelFor ? window.Services.labelFor(j) : '']),
        digits: digitsOf(j.clientPhone),
      });
    }
    if (o.invoices) {
      for (const inv of d.invoices || []) {
        if (!inv || !inv.id) continue;
        add({
          type: 'invoice', id: inv.id, jobId: inv.jobId || null, at: inv.createdAt || 0,
          name: `${inv.number || 'Invoice'}${inv.clientName ? ' · ' + inv.clientName : ''}`,
          meta: isVoided(inv) ? 'Voided' : isPaid(inv) ? 'Paid' : isSent(inv) ? 'Sent, not paid' : 'Draft',
          invoice: inv,
          hay: hayOf([inv.number, inv.clientName]),
          digits: '',
        });
      }
    }
    return { rows, builtAt: Date.now() };
  }

  // Groups of up to `limit` matches each: { client: [], job: [], invoice: [] }.
  // Every word typed must be found. A number with four or more digits is also
  // matched against phone numbers however they were written.
  function search(index, query, limit) {
    const max = limit || 8;
    const out = { client: [], job: [], invoice: [], total: 0 };
    const raw = lower(query).trim();
    const q = words(raw);
    if (!index || !q) return out;
    const typed = q.split(' ');
    const qDigits = digitsOf(raw);
    const phoneLike = /^[\d\s()+-]+$/.test(raw) && qDigits.length >= 4;
    const scored = { client: [], job: [], invoice: [] };
    for (const row of index.rows) {
      let hit = phoneLike && row.digits && row.digits.includes(qDigits);
      if (!hit) hit = typed.every((w) => row.hay.includes(w));
      if (!hit) continue;
      const name = row.key || words(row.name);
      const score = name.startsWith(q) ? 0 : (` ${name}`).includes(` ${typed[0]}`) ? 1 : 2;
      scored[row.type].push({ row, score });
    }
    for (const type of ['client', 'job', 'invoice']) {
      const list = scored[type].sort((a, b) => (a.score - b.score) || (b.row.at - a.row.at) || a.row.name.localeCompare(b.row.name));
      out[type] = list.slice(0, max).map((s) => s.row);
      out.total += out[type].length;
    }
    return out;
  }

  window.Home = { build, searchIndex, search, jobTypeLabel, dayLabel, followUpsDue, placeKey, ownsJob, ACTIVITY_DAYS, ACTIVITY_MAX, UNSENT_DAYS };
})();
