// An agent picks a time when they order an inspection (v241, migration 082).
//
// Tal's list, item 2.3: "Online booking for clients: pick a free slot from
// the real diary (with drive time), office confirms" (why: "AVRO's portal
// cannot book"). Built ON the v240 order (_shared/client-orders.js): a time
// picked here is a REQUEST that rides on the order. Nothing is booked, held
// or sent by it: the office books the order as a normal job, at that time or
// another, and any confirmation to the client is one a person sends.
//
// Shared between the client-portal function (Deno) and the browser test
// suite. It reads nothing and writes nothing: the function hands it the
// business's diary and it hands back start times.
//
// WHAT IS WORKED OUT, AND HOW (availability.js 'strict', the policy written
// for a member of the public picking a slot):
//   - From tomorrow (on the business's own clock, v255) for TIMES.horizonDays days, and never sooner
//     than availability.js's own lead time (a day).
//   - Inside the business's working hours (organisations.working_hours,
//     v228); a business that never set them gets availability.js's public
//     hours (Mon-Fri 8am-5pm, Sat 8am-12pm), not the diary's 7am-6pm. Never
//     on a public holiday of the business's state (v255; v241 review
//     R3-241-1: availability.js holidaysFor, with the Monday after a weekend one, Easter, the King's
//     Birthday and Labour Day; it was the fixed dates only).
//   - Never over a booked job, nor time blocked out (v200, unavailability)
//     for the business or that person.
//   - With a drive either side: the place's own location is not known (a
//     saved place has no map position, and nothing here looks one up), so
//     availability.js ASSUMES a drive to and from any job either side.
//   - Never on a day already at the daily cap (availability.js: 6 jobs or 8
//     hours), and the job's own length is the service's (Settings >
//     Services).
//   - WHO. A business with two or more people doing jobs (people on the team
//     with a job of their own in the last TIMES.lookBackDays days or the
//     weeks ahead) offers a time when ANY of them is free. Each person's day
//     is their own jobs, the jobs nobody is given yet (counted against
//     everyone, so they can go to anyone), the business's blocked-out time
//     and their own. Otherwise there is one diary: every job. The first
//     person free (by email) is kept on the order for the office, never
//     shown to the client. Who does jobs is read from the weeks before
//     (diary.recent) as well as the window (v241 review R1-1).
//   - Then a few to pick from: the first morning time and the first
//     afternoon time of each day, at most TIMES.max, so the list is a short
//     choice across the days rather than every half hour of tomorrow.
//
// WHAT GOES OUT: start times (epoch ms) per service, and nothing else. Never
// a job, a name, an address, a person or why a time is not there.
//
// A PICKED TIME IS CHECKED AGAIN when the order is sent: it must be one of
// the times the page was offered AND still be free under exactly these rules
// (timesChecker, checkTime), else the order is refused with the times as
// they are now. v241 review R2-241-1/2: any other time (made up, or a probe
// of the diary between the times offered) is refused from the times already
// shown, without reading the diary again, so the order cannot be used to
// map the business's diary and cannot make the function read it over and
// over.

import './availability.js';

const A = globalThis.Availability;
// The clock when a caller names none. v255: the business's own is passed in
// (diary.state, or a timeZone).
export const TZ = 'Australia/Sydney';
export const TIMES = Object.freeze({
  horizonDays: 21,
  stepMins: 30,
  max: 8,
  middayMins: 12 * 60,
  lookBackDays: 60,
  // A diary bigger than this is not read whole, so no times are offered
  // rather than offering some that clash with the jobs not read. (v241
  // review R1-1: read a page at a time, readPaged: the server hands back at
  // most PAGE_ROWS rows a request, so a single read of 3000 never got more
  // than 1000 and this was never reached.)
  maxJobsRead: 3000,
  maxBlocksRead: 2000,
  // Who did jobs in the weeks before: what is read is used (fewer people
  // only ever offers fewer times).
  maxRecentRead: 5000,
  maxPeople: 50,
});
// The most rows the server (PostgREST, supabase/config.toml max_rows) hands
// back for one request. The suite holds the two together.
export const PAGE_ROWS = 1000;
const DAY = 86400000;
const MIN = 60000;

const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// The lengths of the starting list's inspections (services.js STARTING),
// for a business that never saved its own list. A test holds them together.
export const STARTING_LENGTHS = Object.freeze({
  'termite-inspection': 120,
  'specialist-timber-pest': 150,
  'termite-renewal': 120,
});

// How long a service is booked for, in minutes: the business's own length
// (15 minutes to 12 hours, in quarter hours, as services.js keeps it), else
// an hour. `services` is organisations.services (null: the starting list).
export function lengthFor(services, serviceId) {
  const id = String(serviceId == null ? '' : serviceId).trim();
  if (services == null) return STARTING_LENGTHS[id] || 60;
  const s = Array.isArray(services) ? services.find((x) => x && String(x.id == null ? '' : x.id).trim() === id) : null;
  const n = num(s && s.lengthMins);
  if (!(n > 0)) return 60;
  return Math.min(12 * 60, Math.max(15, Math.round(n / 15) * 15));
}

// The business's working hours as availability.js takes them, or null for
// its public hours. The same reading as working-hours.js clean().
export function hoursOf(workingHours) {
  const src = workingHours && typeof workingHours === 'object' && workingHours.days && typeof workingHours.days === 'object'
    ? workingHours.days : null;
  if (!src) return null;
  const ok = (n) => Number.isFinite(Number(n)) && Number(n) >= 0 && Number(n) <= 24;
  const half = (n) => Math.round(Number(n) * 2) / 2;
  const out = {};
  let any = false;
  for (let d = 0; d < 7; d++) {
    const w = src[d] !== undefined ? src[d] : src[String(d)];
    if (Array.isArray(w) && w.length === 2 && ok(w[0]) && ok(w[1]) && half(w[1]) > half(w[0])) {
      out[d] = [half(w[0]), half(w[1])];
      any = true;
    } else {
      out[d] = null;
    }
  }
  return any ? out : null;
}

// Job rows (id, scheduled_at, scheduled_duration_mins, assigned_to) as the
// arithmetic takes them. Only when and who: nothing else is read.
export function jobsFrom(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const at = num(r && r.scheduled_at);
    if (!r || !(at > 0)) continue;
    const len = num(r.scheduled_duration_mins);
    out.push({ id: String(r.id == null ? '' : r.id), scheduledAt: at, scheduledDurationMins: len > 0 ? len : 60, person: lower(r.assigned_to) });
  }
  return out;
}

// Blocked-out time (unavailability rows: person_email, starts_at, ends_at,
// repeat_weekly, deleted_at) between from and to, as [{ person, from, to }].
// A weekly block repeats on its weekday at the same time of day, stepped by
// the calendar so the clocks changing does not move it (as
// unavailability.js occurrences does on a phone).
export function blocksFrom(rows, from, to, timeZone) {
  const cal = A.zoneCalendar(timeZone || TZ);
  const out = [];
  for (const b of Array.isArray(rows) ? rows : []) {
    if (!b || b.deleted_at != null) continue;
    const s = num(b.starts_at);
    const e = num(b.ends_at);
    if (!(s > 0) || !(e > s)) continue;
    const person = lower(b.person_email);
    if (b.repeat_weekly !== true) {
      if (s < to && e > from) out.push({ person, from: s, to: e });
      continue;
    }
    const p = cal.parts(s);
    const len = e - s;
    let k = Math.max(0, Math.floor((from - e) / (7 * DAY)));
    for (let guard = 0; guard < 600; guard++, k++) {
      const start = cal.at(p.y, p.m, p.d + 7 * k, p.h * 60 + p.min);
      if (start >= to) break;
      if (start + len > from) out.push({ person, from: start, to: start + len });
    }
  }
  return out.sort((x, y) => x.from - y.from);
}

// Who does jobs: people on the team (user_roles emails) with a job of their
// own among `jobs`, or among `recent` (the emails jobs were given to in the
// weeks before the window), by email.
export function peopleOf({ team, jobs, recent }) {
  const members = new Set((Array.isArray(team) ? team : []).map(lower).filter(Boolean));
  const doers = new Set();
  for (const j of Array.isArray(jobs) ? jobs : []) if (j && j.person && members.has(j.person)) doers.add(j.person);
  for (const r of Array.isArray(recent) ? recent : []) { const p = lower(r); if (p && members.has(p)) doers.add(p); }
  return [...doers].sort().slice(0, TIMES.maxPeople);
}

// The diaries a time is looked for in. Two or more people doing jobs: one
// each (their jobs and the jobs nobody has; the business's blocked-out time
// and theirs). One: one diary of every job, with the business's blocked-out
// time and theirs. Nobody yet (every job nobody's): every job and every
// block, the strictest reading.
export function diariesOf({ team, jobs, blocks, recent }) {
  const all = Array.isArray(jobs) ? jobs : [];
  const out = Array.isArray(blocks) ? blocks : [];
  const people = peopleOf({ team, jobs: all, recent });
  if (people.length >= 2) {
    return people.map((p) => ({ person: p, jobs: all.filter((j) => j.person === p || !j.person), blocked: out.filter((b) => !b.person || b.person === p) }));
  }
  if (people.length === 1) {
    const p = people[0];
    // One diary: nobody to choose between, so nobody is named.
    return [{ person: '', jobs: all, blocked: out.filter((b) => !b.person || b.person === p) }];
  }
  return [{ person: '', jobs: all, blocked: out }];
}

// The window looked at: tomorrow (the business's) to TIMES.horizonDays later.
export function windowOf(nowMs, timeZone) {
  const cal = A.zoneCalendar(timeZone || TZ);
  const t = cal.parts(num(nowMs) || Date.now());
  return { from: cal.at(t.y, t.m, t.d + 1, 0), to: cal.at(t.y, t.m, t.d + 1 + TIMES.horizonDays, 0) };
}
// What the diary is read over for windowOf: the jobs a day either side (for
// the drive), and, read apart (v241 review R1-1: only who, so the weeks
// before never crowd out the bookings), who jobs were given to in the
// TIMES.lookBackDays before.
export function readWindowOf(nowMs, timeZone) {
  const w = windowOf(nowMs, timeZone);
  const now = num(nowMs) || Date.now();
  const jobsFrom = w.from - DAY;
  return { jobsFrom, jobsTo: w.to + DAY, recentFrom: Math.min(jobsFrom, now - TIMES.lookBackDays * DAY), blocksFrom: w.from - DAY, blocksTo: w.to + DAY };
}

// v241 review (R1-1): every row a query gives, a page at a time.
// `page(from, to)` is one request for rows from..to (inclusive, in a fixed
// order); it answers { data, error }. A short page is the end. Answers
// { rows } when read whole; { error } (the error's own message only) when a
// request failed; { tooMany: true, rows } past `max` rows (the rows read so
// far, for a caller that can use part).
export async function readPaged(page, max) {
  const rows = [];
  const cap = Math.max(1, num(max) || PAGE_ROWS);
  for (let from = 0; ; from += PAGE_ROWS) {
    const got = await page(from, from + PAGE_ROWS - 1);
    if (!got || got.error) return { error: { message: String((got && got.error && got.error.message) || 'not read') } };
    const batch = Array.isArray(got.data) ? got.data : [];
    for (const r of batch) rows.push(r);
    if (rows.length > cap) return { tooMany: true, rows: rows.slice(0, cap) };
    if (batch.length < PAGE_ROWS) return { rows };
  }
}

// The days no time is offered on between two moments: every public holiday,
// in the business's state (NSW when none is named), of the years they span
// (availability.js holidaysFor).
export function closedDatesFor(fromMs, toMs, state) {
  const cal = A.zoneCalendar(A.zoneOf(state));
  const out = [];
  for (let y = cal.parts(fromMs).y; y <= cal.parts(toMs).y; y++) out.push(...A.holidaysFor(state, y));
  return out;
}

// Every free start for a job of `durationMins`, as [{ at, person }], earliest
// first. `diary` is { jobs (jobsFrom), blocks (blocksFrom), team (emails),
// hours (hoursOf), state (v255: its clock and public holidays) }.
export function freeTimes({ diary, durationMins, nowMs }) {
  const now = num(nowMs) || Date.now();
  const d = diary && typeof diary === 'object' ? diary : {};
  const jobs = Array.isArray(d.jobs) ? d.jobs : [];
  const blocks = Array.isArray(d.blocks) ? d.blocks : [];
  const timeZone = A.zoneOf(d.state);
  const { from, to } = windowOf(now, timeZone);
  const config = {
    slotStepMins: TIMES.stepMins,
    timeZone,
    closedDates: closedDatesFor(from, to, d.state),
  };
  if (d.hours) config.hours = d.hours;
  const byStart = new Map();
  for (const one of diariesOf({ team: d.team, jobs, blocks, recent: d.recent })) {
    const r = A.freeSlots({
      // freeSlots counts the day `to` falls in; windowOf's `to` is the end.
      jobs: one.jobs, durationMins, from, to: to - 1, now, policy: 'strict', config,
      blocked: one.blocked.map((b) => ({ from: b.from, to: b.to })), limit: 2000,
    });
    if (!r.ok) continue;
    for (const s of r.slots) if (!byStart.has(s.startAt)) byStart.set(s.startAt, { at: s.startAt, person: one.person });
  }
  return [...byStart.values()].sort((a, b) => a.at - b.at);
}

// A short choice from every free start: each day's first morning time and
// first afternoon time, earliest days first, at most TIMES.max.
export function pickTimes(all, timeZone) {
  const cal = A.zoneCalendar(timeZone || TZ);
  const days = new Map();
  for (const s of Array.isArray(all) ? all : []) {
    const p = cal.parts(s.at);
    const key = `${p.y}-${p.m}-${p.d}`;
    const pair = days.get(key) || [null, null];
    const half = p.h * 60 + p.min < TIMES.middayMins ? 0 : 1;
    if (pair[half] == null) pair[half] = s.at;
    days.set(key, pair);
  }
  const out = [];
  for (const pair of days.values()) {
    for (const at of pair) {
      if (at == null) continue;
      out.push(at);
      if (out.length >= TIMES.max) return out.sort((a, b) => a - b);
    }
  }
  return out.sort((a, b) => a - b);
}

// What the page is told: { [serviceId]: [start, ...] } for each service the
// agent may order, numbers only. `services` the orderable list ({ id }),
// `allServices` organisations.services for the lengths.
export function timesView({ diary, services, allServices, nowMs }) {
  const out = {};
  const byLength = new Map();
  for (const s of Array.isArray(services) ? services : []) {
    const id = String(s && s.id != null ? s.id : '').trim();
    if (!id) continue;
    const len = lengthFor(allServices, id);
    if (!byLength.has(len)) byLength.set(len, pickTimes(freeTimes({ diary, durationMins: len, nowMs }), A.zoneOf(diary && diary.state)));
    out[id] = byLength.get(len).slice();
  }
  return out;
}

// A picked time, checked again as the order is sent: { ok, person } when it
// is still a free start for that service under the rules above AND it is a
// time that was offered (`shown`, the times this link was shown for that
// service, or one of the times offered now), else { ok: false }. A time not
// on the minute, in the past, made up or never offered is refused the same
// way (v241 review R2-241-1: any free start was taken, so the order told
// free from busy for every half hour).
export function checkTime({ at, serviceId, diary, allServices, nowMs, shown }) {
  const t = num(at);
  if (t == null || !Number.isSafeInteger(t) || t % MIN !== 0) return { ok: false };
  const free = freeTimes({ diary, durationMins: lengthFor(allServices, serviceId), nowMs });
  const hit = free.find((s) => s.at === t);
  if (!hit) return { ok: false };
  const offered = (Array.isArray(shown) && shown.includes(t)) || pickTimes(free, A.zoneOf(diary && diary.state)).includes(t);
  return offered ? { ok: true, person: hit.person } : { ok: false };
}

// v241 review (R1-2, R2-241-1, R2-241-2): the order's check of a picked time,
// as takeOrder (_shared/client-orders.js) calls it: times.check(at, id).
//   shown()  -> what this link was last shown (kept a while; read when
//               old): { off: true } (switched off, or before 082),
//               { unreadable: true } (the diary could not be read whole), or
//               { times } (timesView), with `read` ({ diary, services }) when
//               it was read just now.
//   fresh()  -> the same, read now.
//   allow()  -> false when this link has had its fill of fresh reads lately.
// Answers { ok, person } | { ok: false, times } (not free, or never
// offered: the times to show now) | { off: true } | { unreadable: true }.
// A time that was not among those shown is refused from them, with no read.
export function timesChecker({ shown, fresh, allow, nowMs }) {
  return {
    async check(at, serviceId) {
      const s = await shown();
      if (!s || s.off === true) return { off: true };
      if (!s.times || typeof s.times !== 'object') return { unreadable: true };
      const offered = Array.isArray(s.times[serviceId]) ? s.times[serviceId] : [];
      if (!offered.includes(at)) return { ok: false, times: s.times };
      let now = s.read ? s : null;
      if (!now) {
        if (typeof allow === 'function' && !allow()) return { unreadable: true };
        now = await fresh();
      }
      if (!now || now.off === true) return { off: true };
      if (!now.read || !now.times) return { unreadable: true };
      const got = checkTime({ at, serviceId, diary: now.read.diary, allServices: now.read.services, nowMs, shown: offered });
      return got.ok ? { ok: true, person: got.person } : { ok: false, times: now.times };
    },
  };
}
