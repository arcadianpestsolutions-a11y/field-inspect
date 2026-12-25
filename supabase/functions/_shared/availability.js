// Availability — the one place that answers "when am I actually free?".
//
// Before this file there were three separate answers to that question and no
// two of them agreed:
//
//   scheduler.js      bookIntoFirstFreeSlot() scanned whole hours from 8am,
//                     ignored travel, and ignored whether the job's own
//                     duration ran into the next booking. The confirm dialog
//                     afterwards was the only thing catching either mistake.
//   schedule-agent.js toolFindFreeSlots() scanned whole hours from 7am with no
//                     lead time at all, so the model was happily told that
//                     7am last Tuesday was free, and no travel check existed.
//   nothing           for a client picking their own slot on a booking page.
//
// All three rounded durations up to whole hours, so a 30-minute treatment
// consumed an hour and half the real gaps in a day were invisible.
//
// This module replaces the arithmetic in all of them. It is deliberately
// pure: no DOM, no DB, no network, no globals read from outside. Jobs come in
// as an argument and slots go out as data, which is what lets the same code
// run in the app, in the booking assistant, and — when the public booking
// page arrives — inside an Edge Function, where the travel-aware calculation
// has to happen server-side because client addresses must never be shipped to
// a stranger's browser just so it can work out a drive time.
//
// TWO POLICIES, ONE ENGINE. The difference between a technician looking at
// their own diary and a member of the public picking a slot is trust, not
// arithmetic:
//
//   'advisory' (internal) — shows everything and stays quiet about what it
//     cannot know. A missing travel estimate is not a reason to hide a slot
//     from the person who owns the diary; they can see the addresses.
//   'strict' (public) — never offers anything that would create a day that
//     cannot physically be worked. Where travel cannot be estimated it
//     ASSUMES a drive rather than assuming none, refuses addresses outside
//     the service area, and honours the daily cap. A slot offered to a client
//     is a promise, so the failure has to land on the side of offering less.
(() => {
  'use strict';

  // A working week. Hour pairs are [firstStartHour, lastEndHour] on the local
  // clock; null means closed. These are the PUBLIC-facing defaults, which is
  // why they are narrower than the scheduler's own 7am–6pm grid: 7am exists in
  // that grid so an early start can be booked deliberately, not so a stranger
  // can be offered one. Callers inside the app pass their own hours.
  const DEFAULT_CONFIG = {
    hours: {
      0: null,      // Sunday
      1: [8, 17],
      2: [8, 17],
      3: [8, 17],
      4: [8, 17],
      5: [8, 17],
      6: [8, 12],   // Saturday mornings
    },
    slotStepMins: 30,
    // A client booking online is not booking for this afternoon. Pest control
    // needs the product, the gear and the drive planned, so the first slot on
    // offer is a day out.
    minLeadMins: 24 * 60,
    horizonDays: 28,
    // The travel estimate already includes gear time at both ends, so this is
    // zero by default rather than double-counting it.
    bufferMins: 0,
    // Used ONLY under the strict policy, and only when a travel estimate is
    // impossible because one end has no coordinates. Coordinates are saved
    // only when an address was picked from the suggestion list, so plenty of
    // real jobs have none — and "no estimate" must never quietly become "no
    // driving required" on a slot being offered to a client.
    assumedTravelMins: 20,
    maxMinutesPerDay: 8 * 60,
    maxJobsPerDay: 6,
    // ISO 'YYYY-MM-DD' strings. Public holidays have to be supplied; see
    // NSW_FIXED_CLOSURES for the date-certain ones.
    closedDates: [],
    // null means no limit — the app itself does not restrict where a job can
    // be. A public booking page must set this, or it will offer slots for
    // Dubbo. Shape: { zones: [{ name, lat, lng, radiusKm }] }.
    serviceArea: null,
    // Same estimate scheduler.js has used since travel time was added: a
    // straight line scaled for the fact roads are not straight, at an average
    // door-to-door speed for suburban Macarthur running, which is well under
    // any speed limit because it includes lights, roundabouts, finding the
    // place and parking.
    roadWindingFactor: 1.3,
    averageSpeedKmh: 40,
    gearMinutes: 10,
  };

  // The NSW public holidays that fall on the same date every year. The moving
  // ones — Easter, the King's Birthday, Labour Day, and any one-off — are not
  // in here and cannot be, so a caller that cares has to add them. Offering a
  // client Good Friday is the kind of mistake that costs a booking, so this is
  // a starting point, not a substitute for a real list.
  const NSW_FIXED_CLOSURES = ['01-01', '01-26', '04-25', '12-25', '12-26'];

  // v255 (audit DATA-4, PROD-10): THE EIGHT STATES AND TERRITORIES. A business
  // keeps its state (organisations.state, migration 089); the clock its
  // clients are told times on, and the public holidays online booking skips,
  // both come from it. One capital-city clock per state: a town that keeps
  // another one (Broken Hill, Eucla) is not catered for.
  const STATES = Object.freeze({
    NSW: { name: 'New South Wales', zone: 'Australia/Sydney', clock: 'Sydney' },
    VIC: { name: 'Victoria', zone: 'Australia/Melbourne', clock: 'Melbourne' },
    QLD: { name: 'Queensland', zone: 'Australia/Brisbane', clock: 'Brisbane' },
    SA: { name: 'South Australia', zone: 'Australia/Adelaide', clock: 'Adelaide' },
    WA: { name: 'Western Australia', zone: 'Australia/Perth', clock: 'Perth' },
    TAS: { name: 'Tasmania', zone: 'Australia/Hobart', clock: 'Hobart' },
    ACT: { name: 'Australian Capital Territory', zone: 'Australia/Sydney', clock: 'Canberra' },
    NT: { name: 'Northern Territory', zone: 'Australia/Darwin', clock: 'Darwin' },
  });
  const cleanState = (v) => {
    const k = String(v == null ? '' : v).trim().toUpperCase();
    return Object.prototype.hasOwnProperty.call(STATES, k) ? k : '';
  };
  // The state at the END of an address ("..., Camden NSW 2570", "..., Perth
  // Western Australia"), else by a postcode at the end, else ''.
  function stateFromAddress(address) {
    const a = String(address == null ? '' : address).replace(/[\s,]*\bAustralia\s*$/i, (m, at, all) => (/(South|Western)\s*,?\s*Australia\s*$/i.test(all) ? m : '')).replace(/[\s,.]+$/, '');
    const word = /(?:^|[\s,])(NSW|VIC|QLD|SA|WA|TAS|NT|ACT|New South Wales|Victoria|Queensland|South Australia|Western Australia|Tasmania|Northern Territory|Australian Capital Territory)\.?[\s,]*(?:\d{4})?$/i.exec(a);
    if (word) {
      const w = word[1].toUpperCase();
      return cleanState(w) || Object.keys(STATES).find((k) => STATES[k].name.toUpperCase() === w) || '';
    }
    const pc = /(?:^|[\s,])(\d{4})$/.exec(a);
    if (!pc) return '';
    const n = Number(pc[1]);
    if ((n >= 2600 && n <= 2618) || (n >= 2900 && n <= 2920) || (n >= 200 && n <= 299)) return 'ACT';
    if (n >= 800 && n <= 999) return 'NT';
    if (n >= 1000 && n <= 2999) return 'NSW';
    if ((n >= 3000 && n <= 3999) || (n >= 8000 && n <= 8999)) return 'VIC';
    if ((n >= 4000 && n <= 4999) || n >= 9000) return 'QLD';
    if (n >= 5000 && n <= 5999) return 'SA';
    if (n >= 6000 && n <= 6999) return 'WA';
    if (n >= 7000 && n <= 7999) return 'TAS';
    return '';
  }
  // A business's state: the one it chose, else its own address's, else NSW
  // (as Scope always was).
  const stateOf = (row) => cleanState(row && row.state) || stateFromAddress(row && row.address) || 'NSW';
  const zoneOf = (state) => STATES[cleanState(state) || 'NSW'].zone;
  const clockOf = (state) => STATES[cleanState(state) || 'NSW'].clock;

  // Every public holiday of a year in a state, as 'YYYY-MM-DD' (closedDates
  // takes these): state-wide and capital-city days, checked against the Fair
  // Work Ombudsman's lists for 2026 and 2027 (the suite holds the two
  // together). NOT in here: days only part of a state keeps (Brisbane's Ekka,
  // Hobart's Regatta and Show days, NT show days), part-days (Christmas Eve),
  // and any one-off a government announces. Two are set by proclamation, so
  // the usual day is used: Victoria's Friday before the AFL Grand Final, and
  // WA's King's Birthday.
  function holidaysFor(state, year) {
    const st = cleanState(state) || 'NSW';
    const y = Math.floor(Number(year));
    if (!Number.isFinite(y)) return [];
    const at = (m, d) => new Date(Date.UTC(y, m - 1, d));
    const key = (m, d) => {
      const t = at(m, d);
      return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
    };
    const dow = (m, d) => at(m, d).getUTCDay();
    // The nth Monday of a month, and the last of a weekday in one.
    const monday = (m, n) => 1 + ((8 - dow(m, 1)) % 7) + 7 * (n - 1);
    const last = (m, wd) => { const end = new Date(Date.UTC(y, m, 0)); return end.getUTCDate() - ((end.getUTCDay() - wd + 7) % 7); };
    const out = new Set(NSW_FIXED_CLOSURES.map((md) => `${y}-${md}`));
    for (const d of [1, 26]) {
      if (dow(1, d) === 6) out.add(key(1, d + 2));
      if (dow(1, d) === 0) out.add(key(1, d + 1));
    }
    let owed = [25, 26].filter((d) => dow(12, d) === 0 || dow(12, d) === 6).length;
    for (let d = 27; owed > 0; d++) {
      if (dow(12, d) !== 0 && dow(12, d) !== 6) { out.add(key(12, d)); owed--; }
    }
    // Anzac Day on a weekend: the Monday, by law in WA (either day) and in
    // the ACT, NT and Queensland (a Sunday); declared for 2026 and 2027 in
    // NSW, and for 2026 in the ACT.
    const anzac = dow(4, 25);
    const anzacMonday = (anzac === 0 && ['WA', 'ACT', 'NT', 'QLD'].includes(st)) || (anzac === 6 && st === 'WA')
      || (st === 'NSW' && (y === 2026 || y === 2027)) || (st === 'ACT' && y === 2026);
    if (anzacMonday) out.add(key(4, anzac === 0 ? 26 : 27));
    // Easter Sunday (the Gregorian rule).
    const a = y % 19;
    const b = Math.floor(y / 100);
    const c = y % 100;
    const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
    const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
    const mm = Math.floor((a + 11 * h + 22 * l) / 451);
    const em = Math.floor((h + l - 7 * mm + 114) / 31);
    const ed = ((h + l - 7 * mm + 114) % 31) + 1;
    // The Saturday is not a public holiday in WA or Tasmania.
    for (const off of (st === 'WA' || st === 'TAS' ? [-2, 0, 1] : [-2, -1, 0, 1])) out.add(key(em, ed + off));
    if (st === 'NSW' || st === 'ACT' || st === 'SA') out.add(key(10, monday(10, 1))); // Labour Day
    if (st === 'QLD') { out.add(key(5, monday(5, 1))); out.add(key(10, monday(10, 1))); } // Labour Day; King's Birthday
    else if (st === 'WA') { out.add(key(3, monday(3, 1))); out.add(key(6, monday(6, 1))); out.add(key(9, last(9, 1))); } // Labour Day; WA Day; King's Birthday
    else out.add(key(6, monday(6, 2))); // King's Birthday
    if (['VIC', 'TAS', 'SA', 'ACT'].includes(st)) out.add(key(3, monday(3, 2))); // Labour / Eight Hours / Adelaide Cup / Canberra Day
    if (st === 'VIC') {
      out.add(key(9, last(9, 6) - 1)); // the Friday before the AFL Grand Final
      out.add(key(11, 1 + ((9 - dow(11, 1)) % 7))); // Melbourne Cup, the first Tuesday
    }
    if (st === 'ACT') out.add(key(5, 27 + ((8 - dow(5, 27)) % 7))); // Reconciliation Day, the Monday on or after 27 May
    if (st === 'NT') { out.add(key(5, monday(5, 1))); out.add(key(8, monday(8, 1))); } // May Day; Picnic Day
    return [...out].sort();
  }
  const nswHolidays = (year) => holidaysFor('NSW', year);

  const REFUSALS = {
    outside_service_area: 'That address is outside the area we cover. Give us a call — we may still be able to help.',
    address_not_located: 'We could not find that address on the map. Check the street number and suburb, then try again.',
    bad_duration: 'That job length does not look right, so no times can be worked out for it.',
    empty_window: 'There are no days to look at between those two dates.',
  };

  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const pad = (n) => String(n).padStart(2, '0');
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // v241: WHICH CLOCK. Every day, opening hour and label below is read off a
  // calendar. In the app that is the device's own clock, exactly as before
  // (LOCAL). On a server it is not: an Edge Function runs on UTC, where
  // "8am" is 7pm in Camden, so the online booking times are worked out with
  // config.timeZone ('Australia/Perth'), which reads the same days and
  // hours whatever clock the machine running it keeps.
  //   parts(ts)            -> { y, m (0-11), d, dow (0 = Sunday), h, min }
  //   at(y, m, d, minutes) -> the time that is, on that calendar. m, d and
  //                           minutes may run over (d + 7 is next week).
  const LOCAL = Object.freeze({
    parts(ts) {
      const x = new Date(ts);
      return { y: x.getFullYear(), m: x.getMonth(), d: x.getDate(), dow: x.getDay(), h: x.getHours(), min: x.getMinutes() };
    },
    at(y, m, d, minutes) { return new Date(y, m, d, 0, minutes || 0, 0, 0).getTime(); },
  });
  const zones = new Map();
  function zoneCalendar(timeZone) {
    if (!timeZone) return LOCAL;
    if (zones.has(timeZone)) return zones.get(timeZone);
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', weekday: 'short',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    const parts = (ts) => {
      const p = {};
      for (const x of fmt.formatToParts(new Date(ts))) p[x.type] = x.value;
      const h = Number(p.hour) % 24;
      return { y: Number(p.year), m: Number(p.month) - 1, d: Number(p.day), dow: DOW.indexOf(p.weekday), h, min: Number(p.minute), s: Number(p.second) };
    };
    // How far the zone's clock is ahead of UTC at that moment, in ms.
    const offset = (ts) => {
      const p = parts(ts);
      return Date.UTC(p.y, p.m, p.d, p.h, p.min, p.s) - Math.floor(ts / 1000) * 1000;
    };
    const cal = Object.freeze({
      parts: (ts) => { const p = parts(ts); return { y: p.y, m: p.m, d: p.d, dow: p.dow, h: p.h, min: p.min }; },
      at(y, m, d, minutes) {
        const wall = Date.UTC(y, m, d, 0, minutes || 0, 0, 0);
        const first = wall - offset(wall);
        const second = wall - offset(first);
        return second;
      },
    });
    zones.set(timeZone, cal);
    return cal;
  }
  const calendarOf = (cfg) => zoneCalendar(cfg && cfg.timeZone);
  const keyOf = (p) => `${p.y}-${pad(p.m + 1)}-${pad(p.d)}`;
  const startOfDay = (ts, cal) => { const p = (cal || LOCAL).parts(ts); return (cal || LOCAL).at(p.y, p.m, p.d, 0); };

  function configFrom(overrides) {
    const cfg = Object.assign({}, DEFAULT_CONFIG, overrides || {});
    // hours is a nested object, so a caller overriding Saturday alone would
    // otherwise wipe out the rest of the week.
    cfg.hours = Object.assign({}, DEFAULT_CONFIG.hours, (overrides && overrides.hours) || {});
    return cfg;
  }

  // Accepts either shape this project stores coordinates in: a job row
  // (addressLat/addressLng) or a plain point ({lat, lng}).
  function coordsOf(x) {
    if (!x) return null;
    const lat = typeof x.lat === 'number' ? x.lat : x.addressLat;
    const lng = typeof x.lng === 'number' ? x.lng : x.addressLng;
    return (typeof lat === 'number' && typeof lng === 'number' && !Number.isNaN(lat) && !Number.isNaN(lng))
      ? { lat, lng } : null;
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const EARTH_RADIUS_KM = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2
      + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  // Null, never zero, when either end has no coordinates — a missing estimate
  // and a zero-minute drive are completely different facts and the callers
  // above treat them differently. Rounded to five minutes so it never reads as
  // more precise than a straight-line guess deserves.
  function travelMinutesBetween(from, to, config) {
    const cfg = config && config.averageSpeedKmh ? config : DEFAULT_CONFIG;
    const a = coordsOf(from);
    const b = coordsOf(to);
    if (!a || !b) return null;
    const km = haversineKm(a.lat, a.lng, b.lat, b.lng);
    const minutes = ((km * cfg.roadWindingFactor) / cfg.averageSpeedKmh) * 60 + cfg.gearMinutes;
    return Math.max(5, Math.round(minutes / 5) * 5);
  }

  // Straight-line distance to the nearest zone centre, which is how a service
  // radius is actually advertised ("we cover 15km around Camden South") even
  // though the driving is longer. Kept consistent with how the radius was
  // quoted rather than silently stricter than the promise.
  function serviceAreaCheck(point, config) {
    const cfg = configFrom(config);
    const p = coordsOf(point);
    if (!cfg.serviceArea || !Array.isArray(cfg.serviceArea.zones) || !cfg.serviceArea.zones.length) {
      return { limited: false, inside: true, km: null, zone: null };
    }
    if (!p) return { limited: true, inside: false, km: null, zone: null, located: false };
    let best = null;
    for (const zone of cfg.serviceArea.zones) {
      const z = coordsOf(zone);
      if (!z) continue;
      const km = haversineKm(p.lat, p.lng, z.lat, z.lng);
      if (!best || km < best.km) best = { km, zone, inside: km <= (zone.radiusKm || 0) };
    }
    if (!best) return { limited: true, inside: true, km: null, zone: null, located: true };
    return {
      limited: true,
      located: true,
      inside: best.inside,
      km: Math.round(best.km * 10) / 10,
      zone: best.zone.name || null,
    };
  }

  // `day` is that day's start on `cal` (LOCAL when not given).
  function dayLabel(day, now, cal) {
    const c = cal || LOCAL;
    const diff = Math.round((startOfDay(day, c) - startOfDay(now, c)) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    const p = c.parts(day);
    return `${DOW[p.dow]} ${p.d} ${MON[p.m]}`;
  }

  const durationOf = (job) => job.scheduledDurationMins || 60;

  // How much room a slot has on either side once the drive is paid for. The
  // scheduler colours slots with this, following the same convention as the
  // rest of the app: green nominal, amber caution.
  function fitLabel(slackBefore, slackAfter) {
    const slack = Math.min(
      slackBefore === null ? Infinity : slackBefore,
      slackAfter === null ? Infinity : slackAfter
    );
    if (slack === Infinity) return 'open';        // nothing either side
    if (slack <= 0) return 'back_to_back';
    if (slack < 30) return 'tight';
    return 'easy';
  }

  function freeSlots(opts) {
    const o = opts || {};
    const cfg = configFrom(o.config);
    const now = typeof o.now === 'number' ? o.now : Date.now();
    const policy = o.policy === 'strict' ? 'strict' : 'advisory';
    const strict = policy === 'strict';
    const limit = typeof o.limit === 'number' ? Math.max(1, o.limit) : 60;
    const at = coordsOf(o.at);

    const excluded = { closed: 0, clash: 0, travel: 0, capacity: 0, outsideWindow: 0, blocked: 0 };
    // Blocked-out time (v200): [{ from, to }] in epoch ms.
    const blocked = Array.isArray(o.blocked) ? o.blocked.filter((b) => b && b.to > b.from) : [];
    const fail = (code, extra) => Object.assign({
      ok: false,
      refusal: { code, message: REFUSALS[code] || 'Those times cannot be worked out.' },
      slots: [], days: [], policy, excluded,
    }, extra || {});

    // Not `o.durationMins || 60`. A caller that works out a duration and
    // arrives at zero means zero, and quietly turning that into an hour would
    // hand back a list of hour-long slots for a job nobody sized — the kind of
    // default that is indistinguishable from a correct answer. Only a missing
    // value takes the default.
    const durationMins = Math.round(o.durationMins == null ? 60 : o.durationMins);
    if (!(durationMins > 0) || durationMins > 12 * 60) return fail('bad_duration');

    // Service area, before any arithmetic. Under the strict policy an address
    // that cannot be placed on a map is a refusal rather than an unchecked
    // booking: the whole point of the radius is that it is enforced, and an
    // ungeocoded address quietly skipping the check would defeat it.
    const area = serviceAreaCheck(o.at, cfg);
    if (strict && area.limited) {
      if (!area.located) return fail('address_not_located');
      if (!area.inside) {
        return fail('outside_service_area', { serviceArea: area });
      }
    }

    // The earliest time on offer. Lead time is enforced here and not left to
    // the caller, because every path that forgot it offered slots in the past.
    const earliest = Math.max(
      typeof o.from === 'number' ? o.from : now,
      now + cfg.minLeadMins * 60000
    );
    // v241: the calendar the days are read on (the device's own, unless
    // config.timeZone says otherwise; see LOCAL above).
    const cal = calendarOf(cfg);
    const latest = typeof o.to === 'number'
      ? o.to
      : startOfDay(earliest, cal) + cfg.horizonDays * 86400000;
    if (latest <= earliest) return fail('empty_window');

    // Only booked jobs matter, and only their time and place.
    const booked = (o.jobs || [])
      .filter((j) => j && j.scheduledAt && j.id !== o.excludeJobId)
      .sort((a, b) => a.scheduledAt - b.scheduledAt);

    const byDay = new Map();
    for (const j of booked) {
      const key = keyOf(cal.parts(j.scheduledAt));
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(j);
    }

    const closed = new Set(cfg.closedDates || []);
    const slots = [];
    const days = [];
    const firstDay = cal.parts(earliest);
    const lastDay = startOfDay(latest, cal);

    // Days are stepped with the calendar, never by adding 86400000.
    // NSW puts its clocks forward on the first Sunday in October, and a
    // millisecond-stepped loop drifts an hour at that point — which would
    // quietly shift every offered time for the rest of the horizon.
    for (let i = 0; ; i++) {
      const dayAt = cal.at(firstDay.y, firstDay.m, firstDay.d + i, 0);
      if (dayAt > lastDay) break;
      if (i > 400) break;   // a stop, not a limit
      if (slots.length >= limit) break;
      const day = cal.parts(dayAt);

      const key = keyOf(day);
      const window = cfg.hours[day.dow];
      if (!window || closed.has(key) || closed.has(key.slice(5))) { excluded.closed++; continue; }

      const dayJobs = (byDay.get(key) || []);
      const bookedMins = dayJobs.reduce((sum, j) => sum + durationOf(j), 0);
      const full = bookedMins >= cfg.maxMinutesPerDay || dayJobs.length >= cfg.maxJobsPerDay;
      if (strict && (full || bookedMins + durationMins > cfg.maxMinutesPerDay)) {
        excluded.capacity++;
        days.push({ date: key, label: dayLabel(dayAt, now, cal), slots: [], bookedMins, bookedJobs: dayJobs.length, full: true });
        continue;
      }

      // v228: in minutes, so a business's own hours can open at 7:30 (the
      // Date constructor drops the half of an hour given as 7.5).
      const dayStart = cal.at(day.y, day.m, day.d, Math.round(window[0] * 60));
      const dayEnd = cal.at(day.y, day.m, day.d, Math.round(window[1] * 60));
      const step = cfg.slotStepMins * 60000;
      const daySlots = [];

      // Slot starts are aligned to the day's own opening time, so a business
      // opening at 8:30 gets 8:30/9:00/9:30 rather than being pulled onto the
      // hour and losing its first half hour.
      let t = dayStart;
      if (earliest > dayStart) t = dayStart + Math.ceil((earliest - dayStart) / step) * step;

      for (; t + durationMins * 60000 <= dayEnd; t += step) {
        if (slots.length >= limit) break;
        const endAt = t + durationMins * 60000;

        let clash = false;
        let prev = null;   // last job that finishes at or before this slot starts
        let next = null;   // first job that starts at or after this slot ends
        for (const j of dayJobs) {
          const jStart = j.scheduledAt;
          const jEnd = jStart + durationOf(j) * 60000;
          if (jStart < endAt && jEnd > t) { clash = true; break; }
          if (jEnd <= t && (!prev || jEnd > prev.scheduledAt + durationOf(prev) * 60000)) prev = j;
          if (jStart >= endAt && (!next || jStart < next.scheduledAt)) next = j;
        }
        if (clash) { excluded.clash++; continue; }
        // v200: time the person (or the business) has blocked out
        // (unavailability.js). Not a job, so it has no travel either side.
        if (blocked.some((b) => b.from < endAt && b.to > t)) { excluded.blocked++; continue; }

        // Travel. A gap on the clock is not a gap in the day if the drive
        // does not fit inside it — two jobs half an hour apart and forty
        // minutes apart on the road is a promise that cannot be kept, and it
        // is discovered on the drive rather than in the diary.
        let travelBeforeMins = null;
        let travelAfterMins = null;
        let assumed = false;

        let needBefore = 0;
        let slackBefore = null;
        if (prev) {
          const prevEnd = prev.scheduledAt + durationOf(prev) * 60000;
          travelBeforeMins = travelMinutesBetween(prev, at, cfg);
          if (travelBeforeMins === null && strict) { needBefore = cfg.assumedTravelMins; assumed = true; }
          else needBefore = travelBeforeMins || 0;
          needBefore += cfg.bufferMins;
          slackBefore = Math.round((t - prevEnd) / 60000) - needBefore;
        }

        let needAfter = 0;
        let slackAfter = null;
        if (next) {
          travelAfterMins = travelMinutesBetween(at, next, cfg);
          if (travelAfterMins === null && strict) { needAfter = cfg.assumedTravelMins; assumed = true; }
          else needAfter = travelAfterMins || 0;
          needAfter += cfg.bufferMins;
          slackAfter = Math.round((next.scheduledAt - endAt) / 60000) - needAfter;
        }

        if ((slackBefore !== null && slackBefore < 0) || (slackAfter !== null && slackAfter < 0)) {
          excluded.travel++;
          continue;
        }

        const slot = {
          startAt: t,
          endAt,
          date: key,
          durationMins,
          travelBeforeMins,
          travelAfterMins,
          slackBeforeMins: slackBefore,
          slackAfterMins: slackAfter,
          fit: fitLabel(slackBefore, slackAfter),
          // True when a drive time had to be assumed because an address has
          // no coordinates. The UI says so rather than presenting a guess as
          // a measurement.
          assumedTravel: assumed,
        };
        daySlots.push(slot);
        slots.push(slot);
      }

      if (daySlots.length || dayJobs.length) {
        days.push({
          date: key,
          label: dayLabel(dayAt, now, cal),
          slots: daySlots,
          bookedMins,
          bookedJobs: dayJobs.length,
          full,
        });
      }
    }

    return {
      ok: true,
      refusal: null,
      slots,
      days,
      policy,
      durationMins,
      searchedFrom: earliest,
      searchedTo: latest,
      serviceArea: area.limited ? area : null,
      // Why slots were dropped, so a caller can tell "the week is booked out"
      // apart from "the week is unreachable" — very different things to say to
      // a client, and indistinguishable from an empty list alone.
      excluded,
    };
  }

  function nextFreeSlot(opts) {
    const result = freeSlots(Object.assign({}, opts, { limit: 1 }));
    return result.ok && result.slots.length ? result.slots[0] : null;
  }

  const API = {
    DEFAULT_CONFIG,
    NSW_FIXED_CLOSURES,
    nswHolidays, holidaysFor, STATES, cleanState, stateFromAddress, stateOf, zoneOf, clockOf,
    REFUSALS,
    configFrom,
    coordsOf,
    haversineKm,
    travelMinutesBetween,
    serviceAreaCheck,
    freeSlots,
    nextFreeSlot,
    // v241: the calendar a time zone keeps (or the device's, given none).
    zoneCalendar,
  };

  // globalThis rather than window, so this same file can be imported by a Deno
  // Edge Function unchanged when the public booking page needs the strict
  // policy computed server-side.
  // v241: it is. supabase/functions/_shared/availability.js is a copy of this
  // file, letter for letter (a function can only load what is under
  // supabase/functions), and the suite fails if the two ever differ. Change
  // this one, then copy it there.
  globalThis.Availability = API;
  if (typeof module === 'object' && module.exports) module.exports = API;
})();
