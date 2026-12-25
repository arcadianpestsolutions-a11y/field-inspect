// An agent orders an inspection from their client page (v240, migration 081).
//
// Tal's list, item 2.5: "Agent / property manager ordering page: an agent
// orders a pre-purchase inspection for any of their locations". Builds on the
// client page (v232, portal.html?c=<token>) and a client's saved locations
// (v227, clients.sites).
//
// Shared between the client-portal function (Deno) and the browser test
// suite, which is why it is a plain ES module with no platform calls. Its one
// import is quote-portal.js, for the business's own day (Sydney).
//
// THE RULES.
//   1. Only on a link the owner has switched ordering on for
//      (client_links.orders_on, off by default), and only while the link
//      itself works (not turned off, not ended).
//   2. The agent picks one of THEIR OWN saved locations (by its id: the
//      address comes from their client record, never from the request) or
//      types a new address; one of the business's services marked orderable
//      (by default its timber pest inspections); a preferred day range; how
//      to get in; their name.
//   3. Nothing is booked and nothing is sent. An order lands in the office
//      as "waiting"; a person books it as a normal job (or declines it, with
//      a reason the agent sees). No time is ever chosen here.
//   4. Every field is capped and tidied (no control characters). Markup is
//      kept as typed and only ever drawn as text (portal.html esc(), the app
//      textContent).
//   5. One order per tap: the page makes a key when the form opens and sends
//      it with every try, and the database keeps one order per link and key
//      (client_orders_once). A double tap or a retry hands back the order
//      already made.
//      The same key with a different place or service (a send whose answer
//      was lost, then the form changed) is refused in words (409,
//      'key-used'), never handed the earlier order as if it were this one.
//   6. A link may make RATE.perHour orders an hour and RATE.perDay a day,
//      and a client may have RATE.waiting waiting at once. More is refused
//      in words, with the business's phone. Checked here first, and again by
//      the database in the same step as the insert (081's client_orders_keep,
//      under a lock per client), so a burst of taps sent at once cannot get
//      past it (v240 review R2-1): store.insert says { tooMany }.
//   7. A booked order whose job is gone (deleted in the office) reads as
//      not booked, with words to call (v240 review R1-4): the function marks
//      such a row job_gone.
//   8. v241 (migration 082, _shared/client-booking.js): where the owner has
//      switched time-picking on, the agent may pick one of the free times
//      offered (`at`). It is a request: kept on the order (requested_at, and
//      who was free then, requested_tech, for the office only), never a
//      booking and never held. takeOrder checks it again through `times`
//      and refuses a time no longer free (or made up) in words, with the
//      times as they are now. With a time, the preferred days are not kept
//      (the time says the day).
// NOTHING IS SPREAD FROM A ROW. What the page is told is written out below.

import { sydneyDay } from './quote-portal.js';

export const KEY_RE = /^[a-f0-9]{32}$/;
export const LIMITS = Object.freeze({
  address: 200, unit: 40, name: 80, phone: 30, notes: 500, tenantName: 80, reason: 300, body: 8192,
});
export const RATE = Object.freeze({ perHour: 5, perDay: 15, waiting: 20 });
export const MAX_SERVICES = 10;
export const MAX_PLACES = 100;
export const MAX_SHOWN = 20;
// Days ahead a preferred day may be.
export const MAX_DAYS_AHEAD = 365;
// v241: how far ahead a requested time may be (client-booking.js offers
// three weeks; a little room for a page left open).
export const MAX_TIME_AHEAD_DAYS = 40;
// A decided order stays on the agent's page this long.
const SHOWN_DAYS = 180;
const DAY = 86400000;

// How the agent says we get in. The office's words are with the app
// (client-orders.js ACCESS_WORDS); these are the agent's.
export const ACCESS = Object.freeze([
  Object.freeze({ key: 'keys', label: 'Pick up keys from our office' }),
  Object.freeze({ key: 'tenant', label: 'The tenant will let you in' }),
  Object.freeze({ key: 'vacant', label: 'It is vacant (keys from our office)' }),
]);
const ACCESS_KEYS = new Set(ACCESS.map((a) => a.key));

// The starting list's inspections (services.js STARTING, documentType
// 'timber_pest_inspection'), for a business that has never saved its own list
// (organisations.services is null). A test holds the two together.
// v240 review R3-5: not the yearly renewal (it means nothing to an agent
// ordering an inspection); the owner can tick it in Settings > Services.
export const STARTING_ORDERABLE = Object.freeze([
  Object.freeze({ id: 'termite-inspection', name: 'Termite Inspection' }),
  Object.freeze({ id: 'specialist-timber-pest', name: 'Specialist Visual Timber Pest Inspection' }),
]);
// Timber pest services that are not offered until the owner ticks them
// (services.js NOT_ORDERABLE_BY_DEFAULT says the same).
export const NOT_ORDERABLE_BY_DEFAULT = Object.freeze(['termite-renewal']);

export const str = (v) => (v == null ? '' : String(v)).trim();
const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
// One line: control characters out, runs of space made one, capped.
export function line(v, n) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
}
// Notes keep their line breaks (no more than two in a row).
export function lines(v, n) {
  return String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
}
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const dayPlus = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// Whether a service may be ordered: the owner's tick when they set one
// (services.js, `orderable`), else its form: a timber pest inspection (not
// the yearly renewal).
export function isOrderable(s) {
  if (!s || typeof s !== 'object') return false;
  if (s.orderable === true) return true;
  if (s.orderable === false) return false;
  return s.documentType === 'timber_pest_inspection' && !NOT_ORDERABLE_BY_DEFAULT.includes(str(s.id));
}

// The services an agent may order: [{ id, name }], in the business's order,
// none hidden. `services` is organisations.services (null: the starting list).
export function orderableServices(services) {
  if (services == null) return STARTING_ORDERABLE.map((s) => ({ id: s.id, name: s.name }));
  if (!Array.isArray(services)) return [];
  const out = [];
  const seen = new Set();
  for (const s of services) {
    if (!s || typeof s !== 'object' || s.hidden === true || !isOrderable(s)) continue;
    const id = line(s.id, 60);
    const name = line(s.name, 80);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
    if (out.length >= MAX_SERVICES) break;
  }
  return out;
}

// The client's saved locations, as the agent may see them: { id, address }.
// Never the label or the notes (the office's own words about the place).
export function savedPlaces(sites) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(sites) ? sites : []) {
    if (!s || typeof s !== 'object') continue;
    const id = line(s.id, 80);
    const address = line(s.address, 300);
    if (!id || !address || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, address });
    if (out.length >= MAX_PLACES) break;
  }
  return out;
}

// What the page is told about ordering, or null when it is off. `on` is the
// link's switch; `client` the client's row (id, org_id, sites), checked
// against the link; `services` the business's list.
export function orderingView({ link, on, client, services }) {
  if (on !== true || !link || typeof link !== 'object') return null;
  const mine = !!client && typeof client === 'object'
    && str(client.id) !== '' && str(client.id) === str(link.client_id)
    && str(client.org_id) !== '' && str(client.org_id) === str(link.org_id);
  const list = orderableServices(services);
  if (!list.length) return null;
  return {
    services: list,
    places: mine ? savedPlaces(client.sites) : [],
    access: ACCESS.map((a) => ({ key: a.key, label: a.label })),
  };
}

// A phone number as typed: digits, spaces, + ( ) -; 8 to 15 digits. '' is
// fine where the phone is optional.
export function phoneOk(p) {
  if (!p) return true;
  if (!/^[0-9 +()\-]+$/.test(p)) return false;
  const digits = p.replace(/\D/g, '').length;
  return digits >= 8 && digits <= 15;
}

// The order as typed, checked: { order } or { problem }. Problems: bad-request,
// need-place, need-address, need-service, bad-days, need-name, bad-phone,
// need-tenant-phone, bad-time (v241: a requested time that is not a time
// on the minute within the next MAX_TIME_AHEAD_DAYS days).
export function checkOrder({ body, ordering, nowMs, timeZone }) {
  const b = body && typeof body === 'object' ? body : null;
  if (!b || str(b.action) !== 'order' || !KEY_RE.test(str(b.key))) return { problem: 'bad-request' };
  if (!ordering) return { problem: 'off' };
  let address = '';
  let unit = '';
  let siteId = '';
  const placeId = str(b.placeId);
  if (placeId) {
    const p = (ordering.places || []).find((x) => x.id === placeId);
    if (!p) return { problem: 'need-place' };
    siteId = p.id;
    address = line(p.address, 300);
  } else {
    address = line(b.address, LIMITS.address);
    unit = line(b.unit, LIMITS.unit);
    if (address.length < 5 || !/[a-z]/i.test(address)) return { problem: 'need-address' };
  }
  const service = (ordering.services || []).find((s) => s.id === str(b.serviceId));
  if (!service) return { problem: 'need-service' };
  const today = sydneyDay(num(nowMs) || Date.now(), timeZone);
  const fromDay = str(b.fromDay);
  const toDay = str(b.toDay);
  if ((fromDay && !isDay(fromDay)) || (toDay && !isDay(toDay))) return { problem: 'bad-days' };
  if (fromDay && fromDay < today) return { problem: 'bad-days' };
  if (toDay && (toDay < (fromDay || today))) return { problem: 'bad-days' };
  const last = dayPlus(today, MAX_DAYS_AHEAD);
  if ((fromDay && fromDay > last) || (toDay && toDay > last)) return { problem: 'bad-days' };
  const access = ACCESS_KEYS.has(str(b.access)) ? str(b.access) : '';
  const tenantName = access === 'tenant' ? line(b.tenantName, LIMITS.tenantName) : '';
  const tenantPhone = access === 'tenant' ? line(b.tenantPhone, LIMITS.phone) : '';
  if (access === 'tenant' && !tenantPhone) return { problem: 'need-tenant-phone' };
  const name = line(b.name, LIMITS.name);
  if (name.length < 2) return { problem: 'need-name' };
  const phone = line(b.phone, LIMITS.phone);
  if (!phoneOk(phone) || !phoneOk(tenantPhone)) return { problem: 'bad-phone' };
  // v241: a requested time, or none.
  let requestedAt = null;
  if (b.at != null && b.at !== '') {
    const at = typeof b.at === 'number' ? b.at : NaN;
    const now = num(nowMs) || Date.now();
    if (!Number.isSafeInteger(at) || at % 60000 !== 0 || at <= now || at > now + MAX_TIME_AHEAD_DAYS * DAY) return { problem: 'bad-time' };
    requestedAt = at;
  }
  return {
    order: {
      key: str(b.key),
      siteId,
      address,
      unit,
      newAddress: !siteId,
      serviceId: service.id,
      serviceName: service.name,
      fromDay: requestedAt ? '' : fromDay,
      toDay: requestedAt ? '' : toDay,
      requestedAt,
      access,
      tenantName,
      tenantPhone,
      notes: lines(b.notes, LIMITS.notes),
      name,
      phone,
    },
  };
}

// The row the function writes for a checked order. Every column named.
// v241: `person` is who was free at the requested time (client-booking.js
// checkTime), for the office only.
export function orderRow({ link, order, id, nowMs, person }) {
  return {
    id,
    org_id: str(link.org_id),
    client_id: str(link.client_id),
    link_id: str(link.id),
    request_key: order.key,
    site_id: order.siteId,
    address: order.address,
    unit: order.unit,
    new_address: !!order.newAddress,
    service_id: order.serviceId,
    service_name: order.serviceName,
    from_day: order.fromDay,
    to_day: order.toDay,
    access: order.access,
    tenant_name: order.tenantName,
    tenant_phone: order.tenantPhone,
    notes: order.notes,
    ordered_by: order.name,
    ordered_phone: order.phone,
    created_at: num(nowMs),
    status: 'waiting',
    requested_at: order.requestedAt || null,
    requested_tech: order.requestedAt ? line(person, 320).toLowerCase() : '',
  };
}

// Said for a booked order whose job the office has since deleted.
export const JOB_GONE_WORDS = 'This booking was cancelled. Please call us if you still need it.';

// One order as the agent sees it: where, what, when they sent it, where it
// is up to, and (declined) why. Never who in the office, never the job.
// A booked order whose job is gone (r.job_gone, set by the function) reads
// as not booked, with JOB_GONE_WORDS.
export function orderView(r) {
  if (!r || typeof r !== 'object') return null;
  let state = ['waiting', 'booked', 'declined'].includes(str(r.status)) ? str(r.status) : 'waiting';
  const gone = state === 'booked' && r.job_gone === true;
  if (gone) state = 'declined';
  const unit = line(r.unit, LIMITS.unit);
  const address = line(r.address, 300);
  if (!address) return null;
  return {
    address: unit ? `${unit}, ${address}` : address,
    service: line(r.service_name, 80),
    at: num(r.created_at),
    fromDay: isDay(str(r.from_day)) ? str(r.from_day) : '',
    toDay: isDay(str(r.to_day)) ? str(r.to_day) : '',
    // v241: the time they asked for, if any (never who in the office).
    requestedAt: num(r.requested_at) > 0 ? num(r.requested_at) : null,
    state,
    reason: gone ? JOB_GONE_WORDS : (state === 'declined' ? lines(r.decline_reason, LIMITS.reason) : ''),
  };
}

// The booked orders among `rows` whose job ids should be looked for, so the
// function can mark those whose job is gone (markJobsGone).
export function bookedJobIds(rows) {
  const out = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r && str(r.status) === 'booked' && str(r.booked_job_id)) out.add(str(r.booked_job_id));
  }
  return [...out];
}
// Marks (a copy of) each booked row whose job is not among `found` (the ids
// still there). `found` null (could not look): nothing is marked.
export function markJobsGone(rows, found) {
  if (!Array.isArray(rows)) return [];
  if (!found) return rows.slice();
  const have = new Set([...found].map((x) => str(x)));
  return rows.map((r) => (r && str(r.status) === 'booked' && str(r.booked_job_id) && !have.has(str(r.booked_job_id)) ? { ...r, job_gone: true } : r));
}

// Whether a stored order is the one now asked for (same place, same
// service, v241: same requested time or none), for a key seen before.
export function sameOrder(row, order) {
  if (!row || !order) return false;
  return str(row.site_id) === order.siteId && line(row.address, 300) === order.address
    && line(row.unit, LIMITS.unit) === order.unit && str(row.service_id) === order.serviceId
    && (num(row.requested_at) || null) === (order.requestedAt || null);
}

// This client's orders, of this link's business and client only, newest
// first: waiting ones always, decided ones for SHOWN_DAYS.
export function ordersView({ link, rows, nowMs }) {
  if (!link || typeof link !== 'object') return [];
  const now = num(nowMs) || Date.now();
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== 'object') continue;
    if (str(r.org_id) === '' || str(r.org_id) !== str(link.org_id)) continue;
    if (str(r.client_id) === '' || str(r.client_id) !== str(link.client_id)) continue;
    const v = orderView(r);
    if (!v) continue;
    if (v.state !== 'waiting' && (v.at || 0) < now - SHOWN_DAYS * DAY) continue;
    out.push(v);
  }
  out.sort((a, b) => (b.at || 0) - (a.at || 0));
  return out.slice(0, MAX_SHOWN);
}

// The words for each refusal. `biz` { name, phone } for who to call.
export function refusalWords(problem, biz) {
  const who = str(biz && biz.name) || 'us';
  const phone = str(biz && biz.phone);
  const call = phone ? `Please call ${who} on ${phone}.` : `Please get in touch with ${who}.`;
  switch (problem) {
    case 'off': return `Ordering from this page is switched off. ${call}`;
    case 'need-place': return 'That place is no longer on your list. Pick another, or type the address.';
    case 'need-address': return 'Type the address of the property.';
    case 'need-service': return 'Pick what you would like done.';
    case 'bad-days': return 'Check the days: from today on, the second day not before the first, and within a year.';
    case 'need-name': return 'Type your name, so we know who to talk to.';
    case 'bad-phone': return 'Check the phone number: digits only, like 0412 345 678.';
    case 'need-tenant-phone': return 'Add the tenant\'s phone number, so we can arrange a time with them.';
    case 'too-many': return `That is a lot of orders in a short time, so this one was not sent. ${call}`;
    case 'bad-time': return 'That time could not be read. Pick one of the times shown, or send it without a time.';
    case 'time-gone': return 'Sorry, that time has just gone. Pick another, or send it without a time and we will call you.';
    case 'times-off': return 'Picking a time here is switched off now. Send it without a time and we will call you to arrange one.';
    // v241 review R1-2: the diary could not be read just now (not switched off).
    case 'times-unchecked': return 'The times could not be checked just now. Try again in a minute, or send it without a time and we will call you.';
    case 'busy': return 'Something went wrong. Please try again shortly.';
    default: return 'Could not read that. Please try again.';
  }
}

// Takes one order. The database is reached only through `store`, so the
// suite runs exactly this code with a stand-in:
//   store.findByKey(linkId, key)      -> row | null
//   store.countSince(linkId, sinceMs) -> number
//   store.countWaiting(orgId, clientId) -> number
//   store.insert(row)                 -> { ok } | { duplicate } | { tooMany } | { error }
//   store.list(orgId, clientId)       -> rows (newest first)
// v241: and, where time-picking is on, `times`:
//   times.check(at, serviceId)        -> { ok, person } | { ok: false, times }
//                                        | { off: true } (switched off)
//                                        | { unreadable: true } (the diary
//                                          could not be read just now)
// (client-booking.js checkTime against the diary as it is now; `times` the
// times to offer now, client-booking.js timesView). No `times`: a requested
// time is refused ('times-off').
// Returns { status, body }. The link must already have been read by its token
// and found usable (linkUsable); `ordering` is orderingView() for it.
export async function takeOrder({ link, body, ordering, biz, store, nowMs, newId, times }) {
  const now = num(nowMs) || Date.now();
  const say = (status, problem) => ({ status, body: { error: problem, message: refusalWords(problem, biz) } });
  if (!ordering) return say(403, 'off');
  const checked = checkOrder({ body, ordering, nowMs: now, timeZone: biz && biz.timeZone });
  if (checked.problem) return say(checked.problem === 'off' ? 403 : 400, checked.problem);
  const order = checked.order;
  const done = async (row, again) => ({
    status: 200,
    body: {
      ordered: orderView(row),
      again: !!again,
      orders: ordersView({ link, rows: await store.list(str(link.org_id), str(link.client_id)), nowMs: now }),
    },
  });
  // A retry or a second tap: the order already made, as it is now. The same
  // key for another place or service (the form changed after a send whose
  // answer was lost): said, never handed back as if it were this one.
  const keyUsed = async (row) => {
    const v = orderView(row);
    const what = v ? `${v.address}${v.service ? ` (${v.service})` : ''}` : 'another place';
    return {
      status: 409,
      body: {
        error: 'key-used',
        message: `Your earlier order for ${what} was sent. To order this one too, tap Send order again.`,
        orders: ordersView({ link, rows: await store.list(str(link.org_id), str(link.client_id)), nowMs: now }),
      },
    };
  };
  const before = await store.findByKey(str(link.id), order.key);
  if (before) return sameOrder(before, order) ? done(before, true) : keyUsed(before);
  if (await store.countSince(str(link.id), now - 3600000) >= RATE.perHour) return say(429, 'too-many');
  if (await store.countSince(str(link.id), now - DAY) >= RATE.perDay) return say(429, 'too-many');
  if (await store.countWaiting(str(link.org_id), str(link.client_id)) >= RATE.waiting) return say(429, 'too-many');
  // v241: a requested time must still be free, checked against the diary
  // as it is now. Not free (or made up): said, with the times now free.
  let person = '';
  if (order.requestedAt) {
    if (!times || typeof times.check !== 'function') return { status: 409, body: { error: 'times-off', message: refusalWords('times-off', biz), times: null } };
    const got = await times.check(order.requestedAt, order.serviceId);
    // Switched off since the page was opened.
    if (got && got.off === true) return { status: 409, body: { error: 'times-off', message: refusalWords('times-off', biz), times: null } };
    // v241 review R1-2: the diary could not be read just now. Said as that,
    // never as switched off; the page keeps its times.
    if (got && got.unreadable === true) return { status: 409, body: { error: 'times-unchecked', message: refusalWords('times-unchecked', biz) } };
    if (!got || got.ok !== true) {
      return { status: 409, body: { error: 'time-gone', message: refusalWords('time-gone', biz), times: got && got.times && typeof got.times === 'object' ? got.times : null } };
    }
    person = str(got.person);
  }
  const row = orderRow({ link, order, id: newId(), nowMs: now, person });
  const put = await store.insert(row);
  // The database's own count, under its lock: a burst sent at once.
  if (put && put.tooMany) return say(429, 'too-many');
  if (put && put.duplicate) {
    // Two taps that both got this far: the one the database kept.
    const kept = await store.findByKey(str(link.id), order.key);
    if (kept) return sameOrder(kept, order) ? done(kept, true) : keyUsed(kept);
    return say(500, 'busy');
  }
  if (!put || !put.ok) return say(500, 'busy');
  return done(row, false);
}
