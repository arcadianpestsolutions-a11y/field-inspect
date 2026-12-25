// One link per client (v232, migration 076): portal.html?c=<token>.
//
// What the client-portal function hands back for a client's link, worked out
// from rows it has already read. Shared between that function (Deno) and the
// browser test suite, which is why it is a plain ES module with no platform
// calls. Its one import is quote-portal.js, for the quote as the client
// already sees it on its own page.
//
// THE RULE: the page shows only what was ALREADY shared with this client,
// plus their booked visits and the business's own details. Every list below
// is filtered again here by the link's business AND client, even though the
// function's queries already are: the function runs as service_role, past
// every row rule, so this is the wall.
//   jobs    only those with a live per-job link (027 client_access: the same
//           business, not turned off, not expired) that has ALREADY REACHED
//           the client: it has been opened at least once (view_count or
//           last_seen_at). A row alone proves nothing: one is made before the
//           booking email that carries it (which can fail), or when anyone
//           taps Create on the job's Client link panel without sending it.
//           Each opens its own page (?t=), which decides what that page
//           shows, as before.
//   quotes  only those sent with a live link (075: a copy sent, not thrown
//           away, link not expired). Each opens its own page (?q=).
//   visits  booked, not started, still to come, AND (v234) the client has
//           been told about it FOR THAT TIME (toldOfVisit below): a booking
//           confirmation or day-before reminder the server sent successfully
//           for that start (jobs.confirmation_sent_for_at /
//           day_before_sent_for_at, migration 019, stamped by
//           send-client-message only after the send went), the client's own
//           acceptance of the inspection agreement for that start
//           (client_acceptances, kind 'agreement', presented.scheduledAt), or
//           the office's "Client has been told" on the booking for that start
//           (jobs.follow_up.clientToldForAt, booking-notice.js). A visit
//           moved after the notice stays off until the new time is told.
//           Shown: the start, the end and the service's name, plus the
//           street address ONLY when the visits to come are at more than one
//           address (an agent or strata telling them apart; it is the
//           client's own property). Nothing else: no technician, no notes,
//           no price.
//   invoices (v234) only those already emailed TO THIS CLIENT from Scope:
//           the server's own stamp (client_emailed_to / client_emailed_at,
//           migration 079, written by send-report-email only after the email
//           went, and only when it went to the address on the invoice). Not
//           the app's emailed_at: the send sheet's To box can be changed to
//           an agent's address (v234 review, SEC-2). That address must also
//           be the invoice's and the job's client email (an email match
//           only: never a name alone, never an invoice with no address). Not
//           one that bounced, not cancelled in Xero, and not changed since it
//           was emailed (a change the client has not been sent waits for the
//           new copy). Never a draft, one only saved, or one only pushed to
//           Xero.
//           Shown: its number, its date, its total including GST, Paid / Due
//           / Overdue and, only when that email carried one (pay_link_sent_at,
//           migration 079) and it is still owing, Square's pay-online link.
//           v235: the per-job link (?t=) and its assistant use this same
//           rule for the one invoice they show (jobInvoice below).
// NOTHING IS SPREAD FROM A ROW. Every field that leaves is written out below.

import { quoteView } from './quote-portal.js';
import { sydneyDay } from './quote-portal.js';
import { safePayUrl } from './square-invoice.js';

export const TOKEN_RE = /^[a-f0-9]{64}$/;
export const LIFETIME_DAYS = 365;
export const MAX_DAYS = 400;
export const MAX_JOBS = 50;
export const MAX_QUOTES = 30;
export const MAX_VISITS = 12;
export const MAX_INVOICES = 30;
// A visit with no length set still shows until an hour after it starts.
const DEFAULT_VISIT_MINS = 60;
// Visits further out than this are not listed.
const VISIT_HORIZON_DAYS = 400;
const DAY = 86400000;

export const str = (v) => (v == null ? '' : String(v)).trim();
const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(str(s));

// Whether a link row may be used at all. Anything odd is no.
export function linkUsable(link, nowMs) {
  if (!link || typeof link !== 'object') return false;
  if (!TOKEN_RE.test(str(link.token))) return false;
  if (!str(link.org_id) || !str(link.client_id)) return false;
  if (link.revoked_at != null) return false;
  const until = num(link.expires_at);
  const now = num(nowMs);
  if (until === null || now === null) return false;
  return until > now;
}

// The row belongs to this link's business and client: both, exactly.
function ofThisClient(row, link) {
  return !!row && typeof row === 'object'
    && str(row.org_id) !== '' && str(row.org_id) === str(link.org_id)
    && str(row.client_id) !== '' && str(row.client_id) === str(link.client_id);
}

// The service's name as the business calls it, else the kind of job.
export function serviceLabel(job) {
  const named = str(job && job.service_name).slice(0, 80);
  if (named) return named;
  return job && job.job_type === 'pest_treatment' ? 'Pest treatment' : 'Termite inspection';
}

// Jobs already shared: a live per-job link for a job of this client.
export function sharedJobs({ link, jobs, access, reports, agreements, nowMs }) {
  const mine = new Map();
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (ofThisClient(j, link) && str(j.id)) mine.set(str(j.id), j);
  }
  // The newest live link of each job.
  const best = new Map();
  for (const a of Array.isArray(access) ? access : []) {
    if (!a || typeof a !== 'object') continue;
    if (str(a.org_id) !== str(link.org_id)) continue;
    const jobId = str(a.job_id);
    if (!mine.has(jobId)) continue;
    if (a.revoked_at != null) continue;
    const until = num(a.expires_at);
    if (until === null || until <= nowMs) continue;
    if (!TOKEN_RE.test(str(a.token))) continue;
    // Already reached the client: opened at least once. Never on the row
    // alone (see THE RULE above).
    if (!((num(a.view_count) || 0) > 0 || num(a.last_seen_at) !== null)) continue;
    const prev = best.get(jobId);
    if (!prev || (num(a.created_at) || 0) > (num(prev.created_at) || 0)) best.set(jobId, a);
  }
  const ready = new Set((Array.isArray(reports) ? reports : [])
    .filter((r) => r && r.finalized_at != null && mine.has(str(r.job_id)))
    .map((r) => str(r.job_id)));
  const out = [];
  for (const [jobId, a] of best) {
    const j = mine.get(jobId);
    // v236 review (C2): the booked start stands in for the date only once
    // the client has been told it, as in "Coming up". A moved booking does
    // not show its new day here first.
    const told = toldOfVisit(j, agreedStarts(link, agreements));
    const date = num(j.inspection_ended_at) || (isDay(j.inspection_date) ? str(j.inspection_date) : null) || (told ? num(j.scheduled_at) : null) || null;
    out.push({
      token: str(a.token),
      service: serviceLabel(j),
      address: str(j.address).slice(0, 300),
      date,
      reportReady: ready.has(jobId),
    });
  }
  const when = (x) => (typeof x.date === 'number' ? x.date : (x.date ? Date.parse(`${x.date}T00:00:00Z`) || 0 : 0));
  out.sort((a, b) => when(b) - when(a));
  return out.slice(0, MAX_JOBS);
}

// Quotes already sent with a live link.
export function sharedQuotes({ link, quotes, nowMs, timeZone }) {
  const out = [];
  for (const q of Array.isArray(quotes) ? quotes : []) {
    if (!ofThisClient(q, link)) continue;
    if (q.removed_at != null) continue;
    const token = str(q.link_token);
    if (!TOKEN_RE.test(token)) continue;
    const until = num(q.link_expires_at);
    if (until !== null && until < nowMs) continue;
    const v = quoteView(q, nowMs, timeZone);
    if (!v) continue; // never sent: nothing to show
    let state = 'open';
    if (v.booked) state = 'booked';
    else if (v.answer && v.answer.kind === 'accepted') state = 'accepted';
    else if (v.answer && v.answer.kind === 'declined') state = 'declined';
    else if (v.expired) state = 'ended';
    out.push({
      token,
      number: v.number,
      sentAt: v.sentAt,
      address: v.address,
      totalCents: v.totalCents,
      gstRegistered: v.gstRegistered,
      validUntil: v.validUntil,
      state,
    });
  }
  out.sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0));
  return out.slice(0, MAX_QUOTES);
}

// v234: the starts each job's client accepted the inspection agreement for,
// from their live acceptances of this business: jobId -> Set of starts.
function agreedStarts(link, agreements) {
  const out = new Map();
  for (const a of Array.isArray(agreements) ? agreements : []) {
    if (!a || typeof a !== 'object') continue;
    if (str(a.org_id) === '' || str(a.org_id) !== str(link.org_id)) continue;
    if (a.kind != null && str(a.kind) !== 'agreement') continue;
    if (a.superseded_at != null) continue;
    const at = num(a.agreed_for);
    if (at === null) continue;
    const id = str(a.job_id);
    if (!out.has(id)) out.set(id, new Set());
    out.get(id).add(at);
  }
  return out;
}

// v234: whether the client has been told about this visit AT THIS TIME.
// Each proof names the start it was about, so a visit moved after the notice
// is not told until the new time is.
export function toldOfVisit(job, agreed) {
  const start = num(job && job.scheduled_at);
  if (start === null) return false;
  if (num(job.confirmation_sent_for_at) === start) return true;
  if (num(job.day_before_sent_for_at) === start) return true;
  if (num(job.client_told_for_at) === start) return true;
  const set = agreed && agreed.get(str(job.id));
  return !!(set && set.has(start));
}

// Booked visits still to come that the client has been told about (v234):
// the start, the end (when the length is set), the service's name and, only
// when they are at more than one address, the address. Four fields, on
// purpose. (Jobs have no archive: no archived_at.)
export function upcomingVisits({ link, jobs, agreements, nowMs }) {
  const out = [];
  const agreed = agreedStarts(link, agreements);
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (!ofThisClient(j, link)) continue;
    if (str(j.status || 'new') !== 'new') continue;
    const start = num(j.scheduled_at);
    if (start === null) continue;
    if (!toldOfVisit(j, agreed)) continue;
    const mins = num(j.scheduled_duration_mins);
    const len = mins !== null && mins > 0 && mins <= 24 * 60 ? mins : null;
    if (start + (len || DEFAULT_VISIT_MINS) * 60000 <= nowMs) continue;
    if (start > nowMs + VISIT_HORIZON_DAYS * DAY) continue;
    out.push({ startAt: start, endAt: len ? start + len * 60000 : null, service: serviceLabel(j), address: str(j.address).slice(0, 300) });
  }
  out.sort((a, b) => a.startAt - b.startAt);
  const shown = out.slice(0, MAX_VISITS);
  const places = new Set(shown.map((v) => v.address.toLowerCase().replace(/\s+/g, ' ')).filter(Boolean));
  if (places.size < 2) for (const v of shown) v.address = '';
  return shown;
}

// v236 (Tal, 17 Dec 2026: "yes do it"): the per-job link's (?t=) "Next
// appointment" (and its agreement card's "Booked for", and what its assistant
// is told), by the client page's rule above, less the 400-day list limit (one
// job's own page, not a list): the booked start, only while
// the job is booked and not started, not yet over, and the client has been
// told about it FOR THAT TIME (toldOfVisit). Otherwise null, and the page
// shows no line. Before v236 it showed the booked time whenever there was
// one: a time nobody had told the client, a time since moved, or a visit
// already done. `agreements` are the job's live acceptances of the inspection
// agreement (agreed_for = the start each was for); only this job's, of this
// job's business, count.
export function jobNextVisit({ job, agreements, nowMs }) {
  if (!job || typeof job !== 'object') return null;
  if (str(job.status || 'new') !== 'new') return null;
  const start = num(job.scheduled_at);
  if (start === null) return null;
  const now = num(nowMs);
  if (now === null) return null;
  const mins = num(job.scheduled_duration_mins);
  const len = mins !== null && mins > 0 && mins <= 24 * 60 ? mins : DEFAULT_VISIT_MINS;
  if (start + len * 60000 <= now) return null;
  const mine = (Array.isArray(agreements) ? agreements : []).filter((a) => a && typeof a === 'object' && str(a.job_id) === str(job.id));
  const agreed = agreedStarts({ org_id: job.org_id }, mine);
  return toldOfVisit(job, agreed) ? start : null;
}

// v234: an invoice's total exactly as the app works it out (invoicing.js
// computeTotals, and client-portal's ?t= path): GST per line, none on a
// GST-free line, half a cent away from zero.
export function invoiceTotalCents(lines, gstRegistered) {
  let cents = 0;
  for (const line of Array.isArray(lines) ? lines : []) {
    if (!line || typeof line !== 'object') continue;
    const sub = Math.round((Number(line.quantity) || 0) * (Number(line.unitAmountCents) || 0));
    const raw = gstRegistered && !line.taxExempt ? sub * 0.1 : 0;
    cents += sub + Math.sign(raw) * Math.round(Math.abs(raw));
  }
  return cents;
}

// The email never reached them: not sent as far as this page is concerned.
const UNDELIVERED = new Set(['bounced', 'failed']);
// Xero's words for an invoice that is no more.
const CANCELLED = new Set(['VOIDED', 'DELETED']);
// Square's words for a copy that can still be paid online.
const PAYABLE = new Set(['UNPAID', 'SCHEDULED', 'PARTIALLY_PAID']);
const upper = (v) => str(v).toUpperCase();
const emailKey = (v) => str(v).toLowerCase();

// v235: ONE invoice judged by THE RULE above (invoices), against the job it
// belongs to: what the client may see of it, or null. The one rule for both
// links: the client page (?c=, sentInvoices below) and the per-job link (?t=,
// jobInvoice below, and that page's assistant, portal-chat). Before v235 the
// per-job link listed an invoice once it was marked sent, which pushing it
// to Xero also does (Tal, 17 Dec 2026: "yes to 16").
export function emailedInvoiceView(i, job, nowMs, timeZone) {
  if (!i || typeof i !== 'object' || !job || typeof job !== 'object') return null;
  // Of this job, of this job's business. Both, exactly.
  if (str(i.org_id) === '' || str(i.org_id) !== str(job.org_id)) return null;
  if (str(i.job_id) === '' || str(i.job_id) !== str(job.id)) return null;
  // v234 review (SEC-2): emailed by the server to this client's address,
  // which is the address on the invoice and on the job. Nothing else.
  const to = emailKey(i.client_emailed_to);
  if (!to || to !== emailKey(i.client_email) || to !== emailKey(job.client_email)) return null;
  const emailedAt = num(i.client_emailed_at);
  if (emailedAt === null) return null;
  if (UNDELIVERED.has(str(i.email_status).toLowerCase())) return null;
  const number = str(i.number).slice(0, 40);
  if (!number) return null;
  if (CANCELLED.has(upper(i.xero_status))) return null;
  // Changed after it was emailed: the client has not been sent the
  // figures as they now stand, so it waits for the new copy.
  const changes = Array.isArray(i.sent_changes) ? i.sent_changes : [];
  if (changes.some((c) => c && num(c.at) !== null && num(c.at) > emailedAt)) return null;
  const gst = i.gst_registered !== false;
  const totalCents = invoiceTotalCents(i.line_items, gst);
  const paid = !!num(i.paid_at) || upper(i.xero_status) === 'PAID' || upper(i.square_status) === 'PAID';
  const dueDate = isDay(i.due_date) ? str(i.due_date) : '';
  let state = 'due';
  if (paid) state = 'paid';
  else if (totalCents <= 0) state = 'nothing';
  else if (dueDate && dueDate < sydneyDay(nowMs, timeZone)) state = 'overdue';
  const payUrl = state !== 'paid' && state !== 'nothing' && num(i.pay_link_sent_at) !== null && PAYABLE.has(upper(i.square_status))
    ? safePayUrl(i.square_public_url) : '';
  return {
    number,
    date: isDay(i.issue_date) ? str(i.issue_date) : sydneyDay(emailedAt, timeZone),
    totalCents,
    gstRegistered: gst,
    state,
    dueDate,
    payUrl,
    address: str(i.property_address || job.address).slice(0, 300),
    sortAt: emailedAt,
  };
}

// Newest first: by its date, then by when it was emailed.
const newestFirst = (a, b) => (a.date === b.date ? b.sortAt - a.sortAt : (a.date < b.date ? 1 : -1));

// v234: the invoices already emailed to this client (see THE RULE above),
// newest first. Eight fields each; the address only when they are for more
// than one place, as the visits.
export function sentInvoices({ link, jobs, invoices, nowMs, timeZone }) {
  const mine = new Map();
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (ofThisClient(j, link) && str(j.id)) mine.set(str(j.id), j);
  }
  const out = [];
  for (const i of Array.isArray(invoices) ? invoices : []) {
    if (!i || typeof i !== 'object') continue;
    if (str(i.org_id) === '' || str(i.org_id) !== str(link.org_id)) continue;
    const job = mine.get(str(i.job_id));
    if (!job) continue;
    const v = emailedInvoiceView(i, job, nowMs, timeZone);
    if (v) out.push(v);
  }
  out.sort(newestFirst);
  const shown = out.slice(0, MAX_INVOICES);
  const places = new Set(shown.map((v) => v.address.toLowerCase().replace(/\s+/g, ' ')).filter(Boolean));
  for (const v of shown) {
    if (places.size < 2) v.address = '';
    delete v.sortAt;
  }
  return shown;
}

// v235: the per-job link (portal.html?t=, and its assistant): the newest
// invoice of THAT job the client has been emailed, by the same rule, or
// null. Six fields: what the page and the assistant always had (number,
// total, paid, due date), the state the client page shows (due, overdue,
// nothing to pay or paid; v235 review R2-3, so both pages word it alike)
// and, only when that email carried one and it can still be paid, Square's
// pay-online link.
export function jobInvoice({ job, invoices, nowMs, timeZone }) {
  const now = num(nowMs);
  if (now === null || !job || typeof job !== 'object') return null;
  const out = [];
  for (const i of Array.isArray(invoices) ? invoices : []) {
    const v = emailedInvoiceView(i, job, now, timeZone);
    if (v) out.push(v);
  }
  out.sort(newestFirst);
  const v = out[0];
  if (!v) return null;
  return {
    number: v.number,
    totalCents: v.totalCents,
    paid: v.state === 'paid',
    state: v.state,
    dueDate: v.dueDate || null,
    payUrl: v.payUrl,
  };
}

// The business, by name: five fields, as the other portal paths.
export function businessView(b) {
  const x = b || {};
  return {
    name: str(x.name).slice(0, 200),
    phone: str(x.phone).slice(0, 40),
    email: str(x.email).slice(0, 320),
    logo: typeof x.logo === 'string' ? x.logo : '',
    colour: /^#[0-9a-f]{6}$/i.test(str(x.colour)) ? str(x.colour) : '',
  };
}

// Everything the page is told, or null when the link may not be used.
// v234: `agreements` (the client's live inspection-agreement acceptances,
// job_id, org_id, kind, superseded_at, agreed_for) and `invoices` (rows of
// the business's invoices for the client's jobs) are optional: missing, no
// visit is told by an agreement and no invoice is listed.
export function clientView({ link, business, jobs, access, reports, quotes, agreements, invoices, nowMs }) {
  const now = num(nowMs);
  if (now === null || !linkUsable(link, now)) return null;
  // v255: the business's own clock.
  const timeZone = (business && business.timeZone) || undefined;
  return {
    business: businessView(business),
    jobs: sharedJobs({ link, jobs, access, reports, agreements, nowMs: now }),
    quotes: sharedQuotes({ link, quotes, nowMs: now, timeZone }),
    visits: upcomingVisits({ link, jobs, agreements, nowMs: now }),
    invoices: sentInvoices({ link, jobs, invoices, nowMs: now, timeZone }),
    expiresAt: num(link.expires_at),
  };
}
