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
//   visits  booked, not started, still to come: the start, the end and the
//           service's name, plus the street address ONLY when the visits to
//           come are at more than one address (an agent or strata telling
//           them apart; it is the client's own property). Nothing else: no
//           technician, no notes, no price.
// NOTHING IS SPREAD FROM A ROW. Every field that leaves is written out below.

import { quoteView } from './quote-portal.js';

export const TOKEN_RE = /^[a-f0-9]{64}$/;
export const LIFETIME_DAYS = 365;
export const MAX_DAYS = 400;
export const MAX_JOBS = 50;
export const MAX_QUOTES = 30;
export const MAX_VISITS = 12;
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
export function sharedJobs({ link, jobs, access, reports, nowMs }) {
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
    const date = num(j.inspection_ended_at) || (isDay(j.inspection_date) ? str(j.inspection_date) : null) || num(j.scheduled_at) || null;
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
export function sharedQuotes({ link, quotes, nowMs }) {
  const out = [];
  for (const q of Array.isArray(quotes) ? quotes : []) {
    if (!ofThisClient(q, link)) continue;
    if (q.removed_at != null) continue;
    const token = str(q.link_token);
    if (!TOKEN_RE.test(token)) continue;
    const until = num(q.link_expires_at);
    if (until !== null && until < nowMs) continue;
    const v = quoteView(q, nowMs);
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

// Booked visits still to come: the start, the end (when the length is set),
// the service's name and, only when they are at more than one address, the
// address. Four fields, on purpose. (Jobs have no archive: no archived_at.)
export function upcomingVisits({ link, jobs, nowMs }) {
  const out = [];
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (!ofThisClient(j, link)) continue;
    if (str(j.status || 'new') !== 'new') continue;
    const start = num(j.scheduled_at);
    if (start === null) continue;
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
export function clientView({ link, business, jobs, access, reports, quotes, nowMs }) {
  const now = num(nowMs);
  if (now === null || !linkUsable(link, now)) return null;
  return {
    business: businessView(business),
    jobs: sharedJobs({ link, jobs, access, reports, nowMs: now }),
    quotes: sharedQuotes({ link, quotes, nowMs: now }),
    visits: upcomingVisits({ link, jobs, nowMs: now }),
    expiresAt: num(link.expires_at),
  };
}
