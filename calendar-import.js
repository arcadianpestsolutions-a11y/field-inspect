// Calendar import (v242, Tal's list item 1.11: "Import bookings from Google
// Calendar (for businesses switching over)"). Reads a calendar file (.ics,
// or the .zip Google Calendar's Export gives) and works out, before anything
// is saved, which bookings would become Scope jobs.
//
// AN IMPORT SENDS NOTHING. It makes jobs (and, only where the owner ticks
// it, clients) through the same store a job typed by hand goes into, and
// nothing else: no booking confirmation, no technician alert, no reminder.
// A job given to someone here is given in the record itself, never through
// Team.assignJob (which queues an alert).
//
// THE FILE IS READ ON THE DEVICE. Picked by the person inside Scope, read
// here, never uploaded. Only the jobs (and clients) the owner brings in
// leave the device, and they sync like any other.
//
// NOTHING IS GUESSED. A time is worked out from what the file says (a time
// zone such as Australia/Sydney, a UTC "Z" time, or a "floating" time read
// as this device's own), across daylight saving changes. All-day entries,
// repeating rules Scope does not read, unknown time zones and broken lines
// are left out with a reason, never filled in. A booking that MIGHT be a
// client already in Scope is asked, never assumed (contacts-import.js v227).
//
// RE-IMPORTING MAKES NO DOUBLES. Each job keeps where it came from
// (jobs.import_ref, migration 083): the event's UID, and for one visit of a
// repeating booking the time that visit was first set for. The same file
// again finds them and leaves them. Each job also keeps its import
// (jobs.import_batch), so "Undo this import" removes only that import's
// jobs nobody has touched since (and none the client was sent anything
// about). v242 review: a booking moved, cancelled or deleted in the
// calendar since it was brought in is listed with Scope's time and left
// as it is; a repeating booking whose times changed is asked about once,
// never brought in twice.
//
// Pure: text and records in, decisions out. No DOM, no database.
// EXPOSES: window.CalendarImport
(() => {
  'use strict';

  const MAX_BYTES = 15 * 1024 * 1024;
  const MAX_EVENTS = 20000;
  const MAX_ZIP_FILES = 60;
  const DAY = 86400000;
  // Repeating bookings are brought in for the next 12 months at most.
  const AHEAD_DAYS = 365;
  // A booking longer than a day is not a visit Scope can hold.
  const MAX_MINS = 24 * 60;
  // v242 review (R2-242-1): what working out repeating bookings may cost.
  // Steps one repeating rule may take, steps the whole file may take, visits
  // one booking may make and visits the whole file may make. Past them the
  // booking is listed as left out with its reason, never half read.
  const MAX_STEPS = 20000;
  const FILE_STEPS = 300000;
  const MAX_VISITS = 400;
  const FILE_VISITS = 10000;
  // Extra or taken-out dates one booking may list.
  const MAX_DATES = 1000;
  // v242 review (R2-242-2): calendars nest three or four deep; a file that
  // nests deeper is broken (and would make every END line slow to find).
  const MAX_DEPTH = 16;
  // v242 review (R2-242-3): how much of a booking's words are searched for a
  // phone or email (more than is ever kept).
  const SEARCH = { title: 300, location: 300, description: 4000 };
  const CAP = { name: 120, notes: 2000, address: 200, phone: 40, email: 200, title: 300 };

  // ---------- Reading the bytes ----------
  // Long lines are folded (a line break, then a space or tab). Joined here on
  // the BYTES, before decoding: a fold can fall in the middle of a letter
  // written in more than one byte (an e with an accent, an emoji).
  function unfoldBytes(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    const out = new Uint8Array(b.length);
    let n = 0;
    for (let i = 0; i < b.length; i++) {
      const c = b[i];
      if (c === 0x0D && b[i + 1] === 0x0A && (b[i + 2] === 0x20 || b[i + 2] === 0x09)) { i += 2; continue; }
      if ((c === 0x0A || c === 0x0D) && (b[i + 1] === 0x20 || b[i + 1] === 0x09)) { i += 1; continue; }
      out[n++] = c;
    }
    return out.subarray(0, n);
  }
  function decode(input) {
    const b = unfoldBytes(input);
    const dec = (label, bytes, fatal) => new TextDecoder(label, fatal ? { fatal: true } : undefined).decode(bytes);
    if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return dec('utf-8', b.subarray(3));
    if (b[0] === 0xFF && b[1] === 0xFE) return dec('utf-16le', b.subarray(2));
    if (b[0] === 0xFE && b[1] === 0xFF) return dec('utf-16be', b.subarray(2));
    try { return dec('utf-8', b, true); } catch (e) { /* not UTF-8 */ }
    return dec('windows-1252', b);
  }
  const isZip = (b) => !!b && b[0] === 0x50 && b[1] === 0x4B && b[2] === 0x03 && b[3] === 0x04;

  // A file that is not a calendar, said in words.
  function notCalendar(fileName, firstBytes) {
    const n = String(fileName || '').toLowerCase();
    const b = firstBytes instanceof Uint8Array ? firstBytes : new Uint8Array(firstBytes || []);
    // By its name first: a spreadsheet or a Word file is a zip inside too.
    const no = 'Scope reads a calendar file (.ics), or the .zip Google Calendar gives you. This file is not one.';
    if (/\.(csv|xlsx?|pdf|docx?|pptx?|jpe?g|png|gif|webp|heic|vcf|txt)$/.test(n)) return no;
    if (isZip(b) || /\.zip$/.test(n)) return '';
    // A photo or a PDF with a calendar's name.
    if ((b[0] === 0xFF && b[1] === 0xD8) || (b[0] === 0x89 && b[1] === 0x50) || (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46)) return no;
    return '';
  }

  // ---------- A zip (Google Calendar's Export) ----------
  // Only what Google, Outlook and Apple write: files "stored" or "deflated",
  // no passwords, no zip64. Each .ics inside is read; nothing else is
  // opened. Inflated by the browser itself (DecompressionStream), with a cap
  // on what comes out, so a broken or hostile zip cannot fill the phone.
  async function inflateRaw(bytes, limit) {
    if (typeof DecompressionStream !== 'function') throw new Error('unzip');
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(bytes).catch(() => {});
    writer.close().catch(() => {});
    const reader = ds.readable.getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) { try { await reader.cancel(); } catch (e) { /* stopped */ } throw new Error('big'); }
      parts.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }
  // { files: [{ name, bytes }], skipped: [{ name, why }], problem }
  async function readZip(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out = { files: [], skipped: [], problem: '' };
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) { out.problem = 'This zip file is damaged, so Scope cannot open it. Unzip it on a computer and choose the .ics file inside.'; return out; }
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    if (count === 0xFFFF || p === 0xFFFFFFFF) { out.problem = 'This zip file is too big for Scope to open. Unzip it and choose the .ics file inside.'; return out; }
    let budget = MAX_BYTES;
    for (let k = 0; k < count; k++) {
      if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) { out.problem = 'This zip file is damaged, so Scope cannot open all of it.'; break; }
      const flags = dv.getUint16(p + 8, true);
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const usize = dv.getUint32(p + 24, true);
      const nlen = dv.getUint16(p + 28, true);
      const xlen = dv.getUint16(p + 30, true);
      const clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = new TextDecoder('utf-8').decode(b.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      const base = name.split('/').pop();
      if (!base || /\/$/.test(name) || /^__MACOSX\//.test(name) || base.startsWith('.')) continue;
      if (!/\.ics$/i.test(base)) { out.skipped.push({ name: base, why: 'not a calendar file' }); continue; }
      if (out.files.length >= MAX_ZIP_FILES) { out.skipped.push({ name: base, why: 'too many calendars in one zip' }); continue; }
      if (flags & 1) { out.skipped.push({ name: base, why: 'locked with a password' }); continue; }
      if (local + 30 > b.length || dv.getUint32(local, true) !== 0x04034b50) { out.skipped.push({ name: base, why: 'damaged' }); continue; }
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      if (start + csize > b.length) { out.skipped.push({ name: base, why: 'damaged' }); continue; }
      const raw = b.subarray(start, start + csize);
      try {
        let bytes;
        if (method === 0) bytes = raw;
        else if (method === 8) bytes = await inflateRaw(raw, Math.min(budget, Math.max(usize, 1) * 2 + 1024));
        else { out.skipped.push({ name: base, why: 'packed in a way Scope cannot open' }); continue; }
        budget -= bytes.length;
        if (budget < 0) { out.skipped.push({ name: base, why: 'too big' }); break; }
        out.files.push({ name: base, bytes });
      } catch (e) {
        out.skipped.push({ name: base, why: e && e.message === 'unzip' ? 'this browser cannot unzip' : (e && e.message === 'big' ? 'too big' : 'damaged') });
      }
    }
    return out;
  }

  // ---------- Reading the calendar ----------
  // One content line: NAME;PARAM=VALUE;PARAM="VALUE":value. Null when it is
  // not one (a broken line).
  function parseLine(line) {
    const n = line.length;
    let i = 0;
    while (i < n) {
      const c = line.charCodeAt(i);
      // A-Z a-z 0-9 -
      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45) i++; else break;
    }
    const name = line.slice(0, i).toUpperCase();
    if (!name) return null;
    const params = {};
    while (i < n && line[i] === ';') {
      i++;
      const ps = i;
      while (i < n && line[i] !== '=' && line[i] !== ';' && line[i] !== ':') i++;
      const pname = line.slice(ps, i).toUpperCase();
      if (line[i] !== '=' || !pname) return null;
      i++;
      const vals = [];
      for (;;) {
        let v = '';
        if (line[i] === '"') {
          const close = line.indexOf('"', i + 1);
          if (close < 0) return null;
          v = line.slice(i + 1, close);
          i = close + 1;
        } else {
          const s = i;
          while (i < n && line[i] !== ',' && line[i] !== ';' && line[i] !== ':') i++;
          v = line.slice(s, i);
        }
        vals.push(v);
        if (line[i] === ',') { i++; continue; }
        break;
      }
      params[pname] = vals.join(',');
    }
    if (line[i] !== ':') return null;
    return { name, params, value: line.slice(i + 1) };
  }
  // Text values: \\ \; \, and \n (or \N) are a backslash, a semicolon, a
  // comma and a new line. Nothing else is read into the text: markup in it
  // stays as written, and the screens show it as text.
  const unescapeText = (v) => String(v || '').replace(/\\([\\;,nN])/g, (all, c) => (c === 'n' || c === 'N' ? '\n' : c));

  // { events, broken, calendars, calName, zones }. Every VEVENT, with its
  // own properties only (an alarm's DESCRIPTION is the alarm's).
  function parseIcs(text) {
    const lines = String(text || '').replace(/^﻿/, '').split(/\r\n|\n|\r/);
    const out = { events: [], broken: 0, calendars: 0, calName: '', zones: {}, tooMany: false };
    const stack = [];
    let ev = null;
    let tz = null;
    let logical = '';
    let logicalLine = 0;
    const flush = () => {
      const t = logical;
      const at = logicalLine;
      logical = '';
      if (!t.trim()) return;
      const p = parseLine(t);
      const top = stack[stack.length - 1];
      if (!p) {
        if (ev && top === 'VEVENT') ev.broken = ev.broken || 'line';
        else out.broken++;
        return;
      }
      if (p.name === 'BEGIN') {
        const c = p.value.trim().toUpperCase();
        if (stack.length >= MAX_DEPTH) {
          out.broken++;
          out.deep = true;
          if (ev) ev.broken = ev.broken || 'line';
          return;
        }
        stack.push(c);
        if (c === 'VCALENDAR') out.calendars++;
        else if (c === 'VEVENT') {
          if (out.events.length >= MAX_EVENTS) { out.tooMany = true; ev = null; } else ev = newEvent(at);
        } else if (c === 'VTIMEZONE') tz = { tzid: '', parts: [] };
        else if ((c === 'STANDARD' || c === 'DAYLIGHT') && tz) tz.parts.push({ kind: c, offsetTo: '' });
        return;
      }
      if (p.name === 'END') {
        const c = p.value.trim().toUpperCase();
        const idx = stack.lastIndexOf(c);
        if (idx < 0) { out.broken++; return; }
        // Something opened inside it and never closed: that event is broken.
        if (idx < stack.length - 1 && ev && stack.slice(idx + 1).includes('VEVENT')) ev.broken = ev.broken || 'line';
        stack.length = idx;
        if (c === 'VEVENT' && ev) { out.events.push(ev); ev = null; }
        if (c === 'VTIMEZONE' && tz) { if (tz.tzid) out.zones[tz.tzid] = tz; tz = null; }
        return;
      }
      if (top === 'VCALENDAR') {
        if (p.name === 'X-WR-CALNAME') out.calName = unescapeText(p.value).slice(0, 120);
      } else if (top === 'VEVENT' && ev) {
        takeProp(ev, p);
      } else if (top === 'VTIMEZONE' && tz && p.name === 'TZID') {
        tz.tzid = p.value.trim();
      } else if ((top === 'STANDARD' || top === 'DAYLIGHT') && tz && p.name === 'TZOFFSETTO' && tz.parts.length) {
        tz.parts[tz.parts.length - 1].offsetTo = p.value.trim();
      }
    };
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      if ((raw[0] === ' ' || raw[0] === '\t') && (logical || logicalLine)) { logical += raw.slice(1); continue; }
      flush();
      logical = raw;
      logicalLine = i + 1;
    }
    flush();
    if (ev) { ev.broken = 'unclosed'; out.events.push(ev); }
    return out;
  }
  // v242 review (R1-8, R3-242-1): every calendar in the file (Google's zip
  // holds one per calendar the person owns) as one list, each booking
  // knowing which calendar it is from, so the owner can leave one out.
  // files: [{ name, text }]. Returns parseIcs's shape plus cals: [{ idx,
  // name, file, events }].
  function combine(files) {
    const all = { events: [], broken: 0, calendars: 0, calName: '', zones: {}, tooMany: false, cals: [] };
    (files || []).forEach((f, idx) => {
      const p = parseIcs(f.text);
      for (const e of p.events) e.cal = idx;
      all.events.push(...p.events);
      all.broken += p.broken;
      all.calendars += p.calendars;
      all.tooMany = all.tooMany || p.tooMany || all.events.length > MAX_EVENTS;
      Object.assign(all.zones, p.zones);
      if (!all.calName) all.calName = p.calName;
      const file = String(f.name || '').slice(0, 120);
      // Google names each file "<calendar name>_<code>@group.calendar.google.com.ics"
      // (the main one is the person's email): the calendar's own name first.
      const fromFile = file.replace(/\.ics$/i, '').replace(/_[a-z0-9]{10,}@group\.calendar\.google\.com$/i, '');
      all.cals.push({ idx, name: (p.calName || fromFile || `Calendar ${idx + 1}`).slice(0, 120), file, events: p.events.length });
    });
    return all;
  }
  function newEvent(line) {
    return {
      line, uid: '', summary: '', description: '', location: '', dtstart: null, dtend: null, duration: '',
      rrule: [], rdate: [], exdate: [], recurrenceId: null, status: '', attendees: [], organizer: '', broken: '', starts: 0,
    };
  }
  const mailOf = (v) => String(v || '').replace(/^mailto:/i, '').trim().toLowerCase();
  function takeProp(ev, p) {
    const v = p.value;
    switch (p.name) {
      case 'UID': ev.uid = v.trim(); break;
      case 'SUMMARY': ev.summary = unescapeText(v); break;
      case 'DESCRIPTION': ev.description = unescapeText(v); break;
      case 'LOCATION': ev.location = unescapeText(v); break;
      case 'DTSTART': ev.starts++; ev.dtstart = { value: v.trim(), params: p.params }; break;
      case 'DTEND': ev.dtend = { value: v.trim(), params: p.params }; break;
      case 'DURATION': ev.duration = v.trim(); break;
      case 'RRULE': ev.rrule.push(v.trim()); break;
      case 'RDATE': ev.rdate.push({ value: v.trim(), params: p.params }); break;
      case 'EXDATE': ev.exdate.push({ value: v.trim(), params: p.params }); break;
      case 'RECURRENCE-ID': ev.recurrenceId = { value: v.trim(), params: p.params }; break;
      case 'STATUS': ev.status = v.trim().toUpperCase(); break;
      case 'ATTENDEE': ev.attendees.push({ email: mailOf(v), cn: unescapeText(p.params.CN || '').trim() }); break;
      case 'ORGANIZER': ev.organizer = mailOf(v); break;
      default: break;
    }
  }

  // ---------- Time zones ----------
  // Outlook writes Windows' names for zones; these are the ones an
  // Australian business meets, and a few others. Anything else not known to
  // the browser is said, never guessed.
  const WINDOWS_ZONES = {
    'aus eastern standard time': 'Australia/Sydney', 'e. australia standard time': 'Australia/Brisbane',
    'cen. australia standard time': 'Australia/Adelaide', 'aus central standard time': 'Australia/Darwin',
    'w. australia standard time': 'Australia/Perth', 'tasmania standard time': 'Australia/Hobart',
    'aus central w. standard time': 'Australia/Eucla', 'lord howe standard time': 'Australia/Lord_Howe',
    'new zealand standard time': 'Pacific/Auckland', 'utc': 'UTC', 'coordinated universal time': 'UTC',
    'gmt standard time': 'Europe/London', 'singapore standard time': 'Asia/Singapore', 'china standard time': 'Asia/Shanghai',
    'tokyo standard time': 'Asia/Tokyo', 'india standard time': 'Asia/Kolkata', 'w. europe standard time': 'Europe/Berlin',
    'romance standard time': 'Europe/Paris', 'pacific standard time': 'America/Los_Angeles', 'mountain standard time': 'America/Denver',
    'central standard time': 'America/Chicago', 'eastern standard time': 'America/New_York',
  };
  const fmtCache = new Map();
  function formatterFor(name) {
    if (fmtCache.has(name)) return fmtCache.get(name);
    let f = null;
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: name, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
      });
    } catch (e) { f = null; }
    fmtCache.set(name, f);
    return f;
  }
  // A zone the file names, as { kind: 'iana', name } or { kind: 'fixed',
  // mins }, or null when Scope cannot be sure of it.
  function resolveZone(tzid, zones) {
    const raw = String(tzid || '').trim().replace(/^"|"$/g, '');
    if (!raw) return null;
    if (/^(utc|gmt|z|etc\/utc|etc\/gmt)$/i.test(raw)) return { kind: 'utc' };
    const tries = [raw];
    // "/mozilla.org/20050126_1/Australia/Sydney" and the like.
    const segs = raw.split('/').filter(Boolean);
    if (segs.length > 2) tries.push(segs.slice(-2).join('/'), segs.slice(-3).join('/'));
    const win = WINDOWS_ZONES[raw.toLowerCase()];
    if (win) tries.push(win);
    for (const t of tries) {
      if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+){0,2}$/.test(t)) continue;
      const f = formatterFor(t);
      if (f) return t === 'UTC' ? { kind: 'utc' } : { kind: 'iana', name: f.resolvedOptions().timeZone || t };
    }
    // A zone written out in the file with one offset and no daylight saving.
    const own = zones && zones[raw];
    if (own && own.parts.length && own.parts.every((x) => x.kind === 'STANDARD')) {
      const offs = new Set(own.parts.map((x) => x.offsetTo));
      const r = offs.size === 1 ? /^([+-])(\d{2})(\d{2})$/.exec(Array.from(offs)[0]) : null;
      if (r) return { kind: 'fixed', mins: (r[1] === '-' ? -1 : 1) * (Number(r[2]) * 60 + Number(r[3])) };
    }
    return null;
  }
  const LOCAL = { kind: 'local' };
  const UTC = { kind: 'utc' };
  // The wall clock at `t` in `zone`: { y, m, d, h, mi, s }.
  function wallAt(t, zone) {
    if (zone.kind === 'utc' || zone.kind === 'fixed') {
      const d = new Date(t + (zone.kind === 'fixed' ? zone.mins * 60000 : 0));
      return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() };
    }
    if (zone.kind === 'local') {
      const d = new Date(t);
      return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() };
    }
    const parts = {};
    for (const p of formatterFor(zone.name).formatToParts(new Date(t))) parts[p.type] = p.value;
    return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day), h: Number(parts.hour) % 24, mi: Number(parts.minute), s: Number(parts.second) };
  }
  const sameWall = (a, b) => a.y === b.y && a.m === b.m && a.d === b.d && a.h === b.h && a.mi === b.mi && a.s === b.s;
  // The moment a wall clock time is reached in `zone`. A time that happens
  // twice (the hour the clocks go back) is the first of them; a time that
  // never happens (the hour they go forward) is read with the offset before
  // the change, so 2:30am becomes 3:30am (RFC 5545 3.3.5).
  function instantOf(w, zone) {
    const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);
    if (zone.kind === 'utc') return asUtc;
    if (zone.kind === 'fixed') return asUtc - zone.mins * 60000;
    if (zone.kind === 'local') return new Date(w.y, w.m - 1, w.d, w.h, w.mi, w.s).getTime();
    const offAt = (t) => { const x = wallAt(t, zone); return Date.UTC(x.y, x.m - 1, x.d, x.h, x.mi, x.s) - t; };
    const before = asUtc - offAt(asUtc - DAY);
    const after = asUtc - offAt(asUtc + DAY);
    const okBefore = sameWall(wallAt(before, zone), w);
    const okAfter = sameWall(wallAt(after, zone), w);
    if (okBefore && okAfter) return Math.min(before, after);
    if (okBefore) return before;
    if (okAfter) return after;
    return before;
  }

  // ---------- Dates and times in the file ----------
  const validDate = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m) && y >= 1900 && y <= 2200;
  const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  // { allDay: true, y, m, d } | { y, m, d, h, mi, s, zone } | { error }
  function parseWhen(prop, ctx) {
    if (!prop || !prop.value) return { error: 'missing' };
    const v = prop.value.split(',')[0].trim();
    const type = String(prop.params.VALUE || '').toUpperCase();
    let r = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (r) {
      const y = +r[1]; const m = +r[2]; const d = +r[3];
      return validDate(y, m, d) ? { allDay: true, y, m, d } : { error: 'bad' };
    }
    if (type === 'DATE') return { error: 'bad' };
    r = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i.exec(v);
    if (!r) return { error: 'bad' };
    const w = { y: +r[1], m: +r[2], d: +r[3], h: +r[4], mi: +r[5], s: Math.min(59, +r[6]) };
    if (!validDate(w.y, w.m, w.d) || w.h > 23 || w.mi > 59 || +r[6] > 60) return { error: 'bad' };
    if (r[7]) return { ...w, zone: UTC };
    if (prop.params.TZID) {
      const zone = resolveZone(prop.params.TZID, ctx && ctx.zones);
      if (!zone) return { error: 'zone', tzid: String(prop.params.TZID).slice(0, 60) };
      return { ...w, zone };
    }
    return { ...w, zone: LOCAL };
  }
  // Every value of an EXDATE or RDATE line (they may hold several).
  function eachWhen(prop, ctx) {
    return String(prop.value || '').split(',').map((v) => v.trim()).filter(Boolean).map((v) => parseWhen({ value: v, params: prop.params }, ctx));
  }
  // "PT1H30M", "P1D", "PT90M" in minutes; null when it is not one.
  function durationMins(v) {
    const r = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(String(v || '').trim());
    if (!r || String(v).trim().toUpperCase() === 'P' || /T$/i.test(String(v).trim())) return null;
    return (+(r[1] || 0)) * 7 * 1440 + (+(r[2] || 0)) * 1440 + (+(r[3] || 0)) * 60 + (+(r[4] || 0)) + Math.round((+(r[5] || 0)) / 60);
  }

  // ---------- Repeating bookings ----------
  const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const dayNum = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / DAY);
  function fromDayNum(n) {
    const dt = new Date(n * DAY);
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), wd: dt.getUTCDay() };
  }
  // Why a rule is not read, in words a person knows.
  const RULE_WORDS = {
    freq: 'it repeats more than once a day',
    BYSETPOS: 'it picks one day from a set (like "the last weekday")',
    BYWEEKNO: 'it goes by week number',
    BYYEARDAY: 'it goes by day of the year',
    BYHOUR: 'it repeats more than once a day', BYMINUTE: 'it repeats more than once a day', BYSECOND: 'it repeats more than once a day',
    both: 'its rule has both an end date and a number of times',
    many: 'it has more than one repeating rule',
    mix: 'its rule mixes days in a way Scope does not read',
    bad: 'its repeating rule could not be read',
    rdate: 'it has extra dates written in a way Scope does not read',
    range: 'it changes this and every later visit in one go',
  };
  // The rule as { freq, interval, count, until, byday, bymonthday, bymonth,
  // wkst } or { unsupported: reason key }.
  function parseRule(text, ctx, startZone) {
    const parts = {};
    for (const bit of String(text || '').split(';')) {
      if (!bit.trim()) continue;
      const eq = bit.indexOf('=');
      if (eq < 1) return { unsupported: 'bad' };
      const k = bit.slice(0, eq).trim().toUpperCase();
      if (k in parts) return { unsupported: 'bad' };
      parts[k] = bit.slice(eq + 1).trim().toUpperCase();
    }
    const known = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'WKST']);
    for (const k of Object.keys(parts)) {
      if (!known.has(k)) return { unsupported: RULE_WORDS[k] ? k : 'bad' };
    }
    const freq = parts.FREQ;
    if (['SECONDLY', 'MINUTELY', 'HOURLY'].includes(freq)) return { unsupported: 'freq' };
    if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return { unsupported: 'bad' };
    const rule = { freq, interval: 1, count: 0, until: null, byday: null, bymonthday: null, bymonth: null, wkst: 1 };
    if (parts.INTERVAL != null) {
      if (!/^\d{1,4}$/.test(parts.INTERVAL) || +parts.INTERVAL < 1) return { unsupported: 'bad' };
      rule.interval = +parts.INTERVAL;
    }
    if (parts.COUNT != null) {
      if (!/^\d{1,6}$/.test(parts.COUNT) || +parts.COUNT < 1) return { unsupported: 'bad' };
      rule.count = +parts.COUNT;
    }
    if (parts.UNTIL != null) {
      if (parts.COUNT != null) return { unsupported: 'both' };
      // A floating UNTIL is read in the booking's own zone.
      const u = parseWhen({ value: parts.UNTIL, params: {} }, ctx);
      if (u.error) return { unsupported: 'bad' };
      rule.until = u.allDay ? { day: dayNum(u.y, u.m, u.d) } : { at: instantOf(u, u.zone === LOCAL ? startZone : u.zone) };
    }
    if (parts.WKST != null) {
      const w = DAYS.indexOf(parts.WKST);
      if (w < 0) return { unsupported: 'bad' };
      rule.wkst = w;
    }
    if (parts.BYDAY != null) {
      rule.byday = [];
      for (const item of parts.BYDAY.split(',')) {
        const r = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(item.trim());
        if (!r) return { unsupported: 'bad' };
        const ord = r[1] ? Number(r[1]) : 0;
        if (ord && (Math.abs(ord) > 5)) return { unsupported: 'bad' };
        rule.byday.push({ ord, wd: DAYS.indexOf(r[2]) });
      }
    }
    if (parts.BYMONTHDAY != null) {
      rule.bymonthday = [];
      for (const item of parts.BYMONTHDAY.split(',')) {
        if (!/^[+-]?\d{1,2}$/.test(item.trim())) return { unsupported: 'bad' };
        const n = Number(item);
        if (!n || Math.abs(n) > 31) return { unsupported: 'bad' };
        rule.bymonthday.push(n);
      }
    }
    if (parts.BYMONTH != null) {
      rule.bymonth = [];
      for (const item of parts.BYMONTH.split(',')) {
        if (!/^\d{1,2}$/.test(item.trim()) || +item < 1 || +item > 12) return { unsupported: 'bad' };
        rule.bymonth.push(+item);
      }
    }
    const ordinals = rule.byday && rule.byday.some((x) => x.ord);
    // What each kind of repeat reads; anything else is said, not guessed.
    if ((freq === 'DAILY' || freq === 'WEEKLY') && ordinals) return { unsupported: 'mix' };
    if (freq === 'WEEKLY' && rule.bymonthday) return { unsupported: 'mix' };
    if (freq === 'MONTHLY' && rule.byday && rule.bymonthday) return { unsupported: 'mix' };
    if (freq === 'YEARLY' && !rule.bymonth && (rule.byday || rule.bymonthday)) return { unsupported: 'mix' };
    if (freq === 'YEARLY' && rule.byday && rule.bymonthday) return { unsupported: 'mix' };
    return rule;
  }
  // The days of month m of year y the rule picks (day numbers, in order).
  function monthDays(y, m, rule, dflt) {
    const dim = daysIn(y, m);
    const first = dayNum(y, m, 1);
    const out = new Set();
    if (rule.bymonthday) {
      for (const md of rule.bymonthday) {
        const d = md > 0 ? md : dim + md + 1;
        if (d >= 1 && d <= dim) out.add(first + d - 1);
      }
    } else if (rule.byday) {
      const wdFirst = fromDayNum(first).wd;
      for (const { ord, wd } of rule.byday) {
        const firstOf = 1 + ((wd - wdFirst + 7) % 7);
        const all = [];
        for (let d = firstOf; d <= dim; d += 7) all.push(d);
        if (!ord) all.forEach((d) => out.add(first + d - 1));
        else {
          const d = ord > 0 ? all[ord - 1] : all[all.length + ord];
          if (d) out.add(first + d - 1);
        }
      }
    } else if (dflt <= dim) out.add(first + dflt - 1);
    return Array.from(out).sort((a, b) => a - b);
  }
  // The days a rule makes, from the first booking's day, in order, as
  // long as keep(day, made) says so. { made, steps } or { tooMany, steps }.
  // v242 review (R2-242-1): opts.fromDay starts at the period holding that
  // day instead of walking every period since the first booking (only for a
  // rule with no COUNT, where the past changes nothing), and opts.maxSteps
  // is the most periods it may look at.
  function ruleDays(start, rule, keep, opts) {
    const o = opts || {};
    const maxSteps = Math.min(MAX_STEPS, o.maxSteps == null ? MAX_STEPS : o.maxSteps);
    const d0 = dayNum(start.y, start.m, start.d);
    const s0 = fromDayNum(d0);
    let made = 0;
    let steps = 0;
    const byday = rule.byday && rule.byday.length ? new Set(rule.byday.map((x) => x.wd)) : null;
    const month = (n) => !rule.bymonth || rule.bymonth.includes(fromDayNum(n).m);
    const take = (n) => {
      if (n < d0) return true;
      if (!keep(n, made)) return false;
      made++;
      return true;
    };
    let k0 = 0;
    if (!rule.count && o.fromDay != null && o.fromDay > d0) {
      const f = fromDayNum(o.fromDay);
      if (rule.freq === 'DAILY') k0 = Math.floor((o.fromDay - d0) / rule.interval);
      else if (rule.freq === 'WEEKLY') k0 = Math.floor((o.fromDay - (d0 - ((s0.wd - rule.wkst + 7) % 7))) / (7 * rule.interval));
      else if (rule.freq === 'MONTHLY') k0 = Math.floor(((f.y * 12 + f.m - 1) - (s0.y * 12 + s0.m - 1)) / rule.interval);
      else k0 = Math.floor((f.y - s0.y) / rule.interval);
      k0 = Math.max(0, k0 - 1);
    }
    for (let k = k0; ; k++) {
      if (++steps > maxSteps) return { tooMany: true, steps };
      let list = [];
      let periodStart;
      if (rule.freq === 'DAILY') {
        periodStart = d0 + k * rule.interval;
        const x = fromDayNum(periodStart);
        const okDay = !byday || byday.has(x.wd);
        const okMd = !rule.bymonthday || rule.bymonthday.some((md) => (md > 0 ? md : daysIn(x.y, x.m) + md + 1) === x.d);
        if (okDay && okMd && month(periodStart)) list = [periodStart];
      } else if (rule.freq === 'WEEKLY') {
        const ws0 = d0 - ((s0.wd - rule.wkst + 7) % 7);
        periodStart = ws0 + 7 * rule.interval * k;
        const wds = byday ? Array.from(byday) : [s0.wd];
        list = wds.map((wd) => periodStart + ((wd - rule.wkst + 7) % 7)).sort((a, b) => a - b).filter(month);
      } else if (rule.freq === 'MONTHLY') {
        const ym = s0.y * 12 + (s0.m - 1) + rule.interval * k;
        const y = Math.floor(ym / 12);
        const m = (ym % 12) + 1;
        periodStart = dayNum(y, m, 1);
        if (!rule.bymonth || rule.bymonth.includes(m)) list = monthDays(y, m, rule, s0.d);
      } else {
        const y = s0.y + rule.interval * k;
        periodStart = dayNum(y, 1, 1);
        const months = rule.bymonth ? rule.bymonth.slice().sort((a, b) => a - b) : [s0.m];
        for (const m of months) {
          const r = rule.bymonth ? rule : { ...rule, byday: null, bymonthday: null };
          list.push(...monthDays(y, m, r, s0.d));
        }
      }
      // The period itself is past where anything is wanted: stop.
      if (!keep(Math.max(periodStart, d0), made, true)) return { made, steps };
      for (const n of list) if (!take(n)) return { made, steps };
    }
  }

  // ---------- Every visit in the file ----------
  // A short, steady fingerprint (two FNV-1a passes), so a long UID (Outlook
  // writes 112 characters) fits the job's 140-character import_ref.
  function hash(text) {
    const s = String(text || '');
    let a = 0x811c9dc5;
    let b = 0x01000193 ^ s.length;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a ^= c; a = Math.imul(a, 0x01000193) >>> 0;
      b ^= c + i; b = Math.imul(b, 0x5bd1e995) >>> 0; b ^= b >>> 15;
    }
    return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
  }
  const stamp = (t) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  // The ref a job keeps: one booking is its UID; one visit of a repeating
  // booking is its UID and the time that visit was first set for.
  const refFor = (uid, firstAt) => (firstAt == null ? `cal:${hash(uid)}` : `cal:${hash(uid)}:${stamp(firstAt)}`);
  // Scope's own calendar link (calendar-feed): UID "<job id>@field-inspect...",
  // or (v246, audit PROD-13: jobs made from 1 Jan 2027) "<job id>@scope-bookings.calendar".
  const SCOPE_UID = /@(field-inspect\.arcadianpestsolutions|scope-bookings\.calendar)$/i;

  const PHONE_RE = /(?:\+?61[\s-]?|\(?0)\(?[2-478]\)?(?:[\s-]?\d){8}\b/g;
  const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  // v242 review (R2-242-3): the emails in some words, found from each "@"
  // outwards, so a long run of letters with no "@" costs nothing (the
  // pattern above, run over it, took seconds).
  function emailsIn(text) {
    const s = String(text || '');
    const found = [];
    let i = s.indexOf('@');
    for (let tries = 0; i >= 0 && tries < 50; tries++) {
      const left = /[A-Za-z0-9._%+'-]+$/.exec(s.slice(Math.max(0, i - 64), i));
      const right = /^[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(s.slice(i + 1, i + 256));
      if (left && right) found.push(`${left[0]}@${right[0]}`);
      i = s.indexOf('@', i + 1);
    }
    return found;
  }
  // Australian numbers as one string of digits ("+61 412 345 678" and
  // "0412 345 678" are one).
  function phoneKey(phone) {
    let d = String(phone || '').replace(/\D/g, '');
    if (/^610\d{9}$/.test(d)) d = '0' + d.slice(3);
    else if (/^61\d{9}$/.test(d)) d = '0' + d.slice(2);
    return d.length >= 8 ? d : '';
  }
  const clip = (v, n) => { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n).trim() : s; };
  const clipNotes = (v, n) => { const s = String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); return s.length > n ? s.slice(0, n).trim() : s; };
  // A place as Google writes it ("..., Australia") without the country.
  const tidyPlace = (v) => clip(String(v || '').replace(/\n+/g, ', ').replace(/,?\s*Australia\s*$/i, ''), CAP.address);
  // v242 review (R3-242-8): Google keeps a description as web markup. Its
  // line breaks become line breaks, its tags are taken out and the common
  // entities (&amp; &nbsp; ...) read, so the job's notes are plain words. It
  // is never drawn as markup: this only ever makes text. A link keeps where
  // it goes when its words do not already say it.
  const ENTITIES = { amp: '&', nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
  // v244 fix L12 (mash243 TECH-4): only real web tags are taken out,
  // so "Side gate <code 4471>" or "<left of door>" written in a plain
  // calendar stays in the notes. A tag is a known name, then nothing, or
  // settings written name="value" ("<a few words>" is words).
  const TAG_NAMES = 'a|b|i|u|s|br|p|div|span|li|ul|ol|dl|dt|dd|font|strong|em|h[1-6]|script|style|img|table|thead|tbody|tfoot|tr|td|th|caption|col|colgroup'
    + '|hr|blockquote|pre|sup|sub|small|big|center|strike|del|ins|mark|tt|nobr|wbr|html|head|body|meta|title|link|section|article|header|footer|label|o:p';
  const TAG_RE = new RegExp(`<\\/?(?:${TAG_NAMES})(?:\\s*\\/?|\\s+[^<>]*=[^<>]*)>`, 'gi');
  const TAG_TEST = new RegExp(`<\\/?(?:${TAG_NAMES})(?:\\s*\\/?|\\s+[^<>]*=[^<>]*)>`, 'i');
  function tidyDescription(v) {
    let s = String(v || '').slice(0, SEARCH.description * 2);
    if (!TAG_TEST.test(s) && !/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/i.test(s)) return s;
    s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6])>\s*/gi, '\n')
      .replace(/<(script|style)\b[^<>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<a\b[^<>]*href\s*=\s*"([^"]*)"[^<>]*>([\s\S]*?)<\/a\s*>/gi, (all, href, words) => {
        const w = words.replace(TAG_RE, '').trim();
        const to = href.replace(/^(mailto|tel):/i, '').trim();
        if (!to || /^javascript:/i.test(href) || w.replace(/\s/g, '').includes(to.replace(/\s/g, ''))) return w;
        return w ? `${w} (${to})` : to;
      })
      .replace(TAG_RE, '');
    s = s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (all, name) => {
      const k = name.toLowerCase();
      if (ENTITIES[k] != null) return ENTITIES[k];
      if (k[0] === '#') {
        const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        if (code > 31 && code < 0x110000 && code !== 127) { try { return String.fromCodePoint(code); } catch (e) { return all; } }
      }
      return all;
    });
    return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // The business's own email addresses, from what the screen knows (the
  // team, the person signed in) and the booking's organiser: never taken as
  // a client's. v242 review (R1-3, R3-242-2): Google lists every guest on a
  // booking, the technician invited so it shows on their phone included.
  // A guest on the organiser's own domain is the business's too, unless
  // that domain is a mail service anyone can sign up to. (A team member's
  // domain is not used: one on their internet provider's mail would hide
  // every client with the same provider.)
  const OPEN_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'outlook.com.au', 'hotmail.com', 'hotmail.com.au', 'live.com', 'live.com.au',
    'msn.com', 'yahoo.com', 'yahoo.com.au', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'bigpond.com', 'bigpond.net.au', 'telstra.com',
    'optusnet.com.au', 'iinet.net.au', 'internode.on.net', 'tpg.com.au', 'westnet.com.au', 'dodo.com.au', 'aussiebb.com.au', 'exetel.com.au',
    'adam.com.au', 'ozemail.com.au', 'people.net.au', 'activ8.net.au', 'skymesh.com.au', 'harboursat.com.au', 'aol.com', 'proton.me', 'protonmail.com',
    'gmx.com', 'zoho.com', 'mail.com', 'fastmail.com', 'yandex.com', 'hey.com']);
  const domainOf = (e) => String(e || '').split('@')[1] || '';
  function ownOf(list) {
    const emails = new Set();
    for (const e of list || []) {
      const k = String(e || '').trim().toLowerCase();
      if (/@/.test(k)) emails.add(k);
    }
    return { emails };
  }

  // Every visit the file holds, each with its time worked out, or the
  // reason it is left out. opts: { now, aheadDays, own: [emails] }.
  // [{ ref, series, uid, cal, title, description, location, start, mins,
  //    lengthGiven, repeating, status: 'ok' | 'past' | 'allday' |
  //    'cancelled' | 'rule' | 'broken' | 'zone' | 'long' | 'scope', why,
  //    line, emails, phones, names, guests: [{ email, cn }], textEmails }]
  function occurrences(parsed, opts) {
    const o = opts || {};
    const now = typeof o.now === 'number' ? o.now : Date.now();
    const until = now + (o.aheadDays || AHEAD_DAYS) * DAY;
    // In day numbers, with a day each side for any time zone.
    const nowDay = Math.floor(now / DAY) - 1;
    const untilDay = Math.floor(until / DAY) + 1;
    const own = ownOf(o.own);
    const ctx = { zones: parsed.zones || {} };
    const out = [];
    const masters = [];
    // A changed visit of a repeating booking: uid -> Set(the time it was first set for).
    const overrides = new Map();
    // Repeating bookings one of whose changed visits cannot be read: the
    // visits cannot be sure, so the booking is left out whole.
    const unsure = new Map();
    const cancelledSeries = new Set();
    // Each booking's words searched once, however many visits it has
    // (v242 review, R2-242-3).
    const bases = new Map();
    const isOwn = (email, ev, guest) => {
      const e = String(email || '').toLowerCase();
      if (!e) return false;
      if (e === ev.organizer || own.emails.has(e)) return true;
      const od = domainOf(ev.organizer);
      return !!guest && !!od && domainOf(e) === od && !OPEN_MAIL.has(od);
    };
    const base = (ev) => {
      if (bases.has(ev)) return bases.get(ev);
      const title = clip(ev.summary, CAP.title);
      const description = tidyDescription(ev.description);
      const text = `${String(ev.summary || '').slice(0, SEARCH.title)}\n${description.slice(0, SEARCH.description)}\n${String(ev.location || '').slice(0, SEARCH.location)}`;
      const guests = [];
      for (const a of ev.attendees.slice(0, 50)) {
        if (!a.email || !/@/.test(a.email) || isOwn(a.email, ev, true) || guests.some((g) => g.email === a.email)) continue;
        guests.push({ email: a.email.slice(0, CAP.email), cn: /@/.test(a.cn) ? '' : clip(a.cn, CAP.name) });
      }
      const textEmails = [];
      for (const m of emailsIn(text)) { const k = m.toLowerCase(); if (!isOwn(k, ev) && !textEmails.includes(k) && !guests.some((g) => g.email === k)) textEmails.push(k); }
      const phones = [];
      for (const m of text.match(PHONE_RE) || []) { const k = phoneKey(m); if (k && phones.length < 10 && !phones.some((p) => phoneKey(p) === k)) phones.push(clip(m, CAP.phone)); }
      const b = {
        uid: ev.uid, cal: ev.cal || 0, title, description, location: tidyPlace(ev.location), line: ev.line,
        emails: guests.map((g) => g.email).concat(textEmails), textEmails, guests, phones,
        names: guests.map((g) => g.cn).filter(Boolean), repeating: false,
      };
      bases.set(ev, b);
      return b;
    };
    const series = (ev) => refFor(ev.uid, null);
    const left = (ev, status, why, extra) => out.push({ ...base(ev), ref: series(ev), series: series(ev), start: null, mins: 0, lengthGiven: false, status, why: why || '', ...(extra || {}) });
    // The zone each repeating booking is in, for a changed visit written
    // with a "floating" time.
    const masterZone = new Map();
    for (const ev of parsed.events || []) {
      if (!ev.uid) ev.uid = `nouid:${hash(`${ev.summary}|${ev.dtstart && ev.dtstart.value}|${ev.location}|${ev.line}`)}`;
      if (ev.recurrenceId || !(ev.rrule.length || ev.rdate.length)) continue;
      const st = parseWhen(ev.dtstart, ctx);
      if (!st.error && !st.allDay) masterZone.set(ev.uid, st.zone);
    }
    for (const ev of parsed.events || []) {
      // v242 review (R1-4): a changed visit says first which visit it
      // replaces, so the repeat never also brings that visit in at its old
      // time, whatever becomes of this one (cancelled, all day, unreadable).
      let rid = null;
      if (ev.recurrenceId) {
        if (ev.recurrenceId.params && /THISANDFUTURE/i.test(ev.recurrenceId.params.RANGE || '')) {
          unsure.set(ev.uid, RULE_WORDS.range);
          left(ev, 'rule', `Repeats in a way Scope does not bring in: ${RULE_WORDS.range}. Add these by hand.`, { repeating: true });
          continue;
        }
        const w = parseWhen(ev.recurrenceId, ctx);
        if (w.error || w.allDay) {
          unsure.set(ev.uid, 'one of its visits was changed in a way Scope could not read');
          left(ev, 'broken', 'Which visit it changes could not be read.', { repeating: true });
          continue;
        }
        rid = instantOf(w, w.zone === LOCAL ? (masterZone.get(ev.uid) || LOCAL) : w.zone);
        if (!overrides.has(ev.uid)) overrides.set(ev.uid, new Set());
        overrides.get(ev.uid).add(rid);
      }
      const mine = rid == null ? {} : { ref: refFor(ev.uid, rid), repeating: true, changesVisit: rid };
      if (ev.broken) { left(ev, 'broken', ev.broken === 'unclosed' ? 'The file ends part way through this booking.' : 'Part of this booking could not be read.', mine); continue; }
      if (ev.starts !== 1) { left(ev, 'broken', ev.starts ? 'It has two start times.' : 'It has no start time.', mine); continue; }
      if (SCOPE_UID.test(ev.uid)) { left(ev, 'scope', 'One of Scope\'s own bookings (from Scope\'s calendar link).', mine); continue; }
      const st = parseWhen(ev.dtstart, ctx);
      if (st.error === 'zone') { left(ev, 'zone', `Its time zone ("${st.tzid}") is not one Scope knows, so its time could be wrong.`, mine); continue; }
      if (st.error) { left(ev, 'broken', 'Its start time could not be read.', mine); continue; }
      if (ev.status === 'CANCELLED') {
        const whole = rid == null && (ev.rrule.length || ev.rdate.length);
        if (whole) cancelledSeries.add(ev.uid);
        left(ev, 'cancelled', 'Cancelled in the calendar.', whole ? { repeating: true } : mine);
        continue;
      }
      if (st.allDay) { left(ev, 'allday', 'All day, with no time (holidays and reminders usually are).', mine); continue; }
      const startAt = instantOf(st, st.zone);
      // How long: DTEND, or DURATION, or not said.
      let mins = 0;
      if (ev.dtend) {
        const en = parseWhen(ev.dtend, ctx);
        if (en.error === 'zone') { left(ev, 'zone', `Its time zone ("${en.tzid}") is not one Scope knows, so its time could be wrong.`, mine); continue; }
        if (en.error || en.allDay) { left(ev, 'broken', 'Its end time could not be read.', mine); continue; }
        mins = Math.round((instantOf(en, en.zone) - startAt) / 60000);
      } else if (ev.duration) {
        const d = durationMins(ev.duration);
        if (d == null) { left(ev, 'broken', 'How long it takes could not be read.', mine); continue; }
        mins = d;
      }
      if (mins < 0) { left(ev, 'broken', 'It ends before it starts.', mine); continue; }
      if (mins > MAX_MINS) { left(ev, 'long', 'Longer than a day, so not a single visit.', mine); continue; }
      if (rid != null) {
        // One visit of a repeating booking, changed on its own.
        out.push({ ...base(ev), ref: refFor(ev.uid, rid), series: series(ev), changesVisit: rid, start: startAt, mins, lengthGiven: mins > 0, repeating: true, status: startAt < now ? 'past' : 'ok', why: startAt < now ? 'Already happened.' : '' });
        continue;
      }
      if (ev.rrule.length || ev.rdate.length) { masters.push({ ev, st, startAt, mins }); continue; }
      out.push({ ...base(ev), ref: series(ev), series: series(ev), start: startAt, mins, lengthGiven: mins > 0, status: startAt < now ? 'past' : 'ok', why: startAt < now ? 'Already happened.' : '' });
    }
    // The visits of each repeating booking, in the next 12 months.
    let fileSteps = 0;
    let fileVisits = 0;
    const TOO_MANY_IN_FILE = 'This file has more repeating visits than Scope brings in at once. Add these by hand, or import a shorter stretch of time.';
    for (const { ev, st, mins } of masters) {
      if (unsure.has(ev.uid)) { left(ev, 'rule', `Repeats in a way Scope does not bring in: ${unsure.get(ev.uid)}. Add these by hand.`, { repeating: true }); continue; }
      if (ev.rrule.length > 1) { left(ev, 'rule', `Repeats in a way Scope does not bring in: ${RULE_WORDS.many}. Add these by hand.`, { repeating: true }); continue; }
      const rule = ev.rrule.length ? parseRule(ev.rrule[0], ctx, st.zone) : null;
      if (rule && rule.unsupported) { left(ev, 'rule', `Repeats in a way Scope does not bring in: ${RULE_WORDS[rule.unsupported] || RULE_WORDS.bad}. Add these by hand.`, { repeating: true }); continue; }
      const datesListed = (list) => list.reduce((s, p) => s + String(p.value || '').split(',').length, 0);
      if (datesListed(ev.exdate) > MAX_DATES || datesListed(ev.rdate) > MAX_DATES) { left(ev, 'rule', 'It lists too many dates to read safely. Add these by hand.', { repeating: true }); continue; }
      if (fileSteps >= FILE_STEPS || fileVisits >= FILE_VISITS) { left(ev, 'rule', TOO_MANY_IN_FILE, { repeating: true }); continue; }
      const exAt = new Set();
      const exDay = new Set();
      let bad = '';
      for (const ex of ev.exdate) {
        for (const w of eachWhen(ex, ctx)) {
          if (w.error === 'zone') { bad = 'zone'; break; }
          if (w.error) { bad = 'ex'; break; }
          if (w.allDay) exDay.add(dayNum(w.y, w.m, w.d));
          else exAt.add(instantOf(w, w.zone === LOCAL ? st.zone : w.zone));
        }
      }
      const extra = [];
      for (const rd of ev.rdate) {
        if (/PERIOD/i.test(rd.params.VALUE || '')) { bad = 'rdate'; break; }
        for (const w of eachWhen(rd, ctx)) {
          if (w.error === 'zone') { bad = 'zone'; break; }
          if (w.error) { bad = 'rdate'; break; }
          extra.push(w.allDay ? instantOf({ y: w.y, m: w.m, d: w.d, h: st.h, mi: st.mi, s: st.s }, st.zone) : instantOf(w, w.zone === LOCAL ? st.zone : w.zone));
        }
      }
      if (bad === 'zone') { left(ev, 'zone', 'A date it leaves out or adds has a time zone Scope does not know, so its visits could be wrong.', { repeating: true }); continue; }
      if (bad === 'ex') { left(ev, 'broken', 'A date it leaves out could not be read.', { repeating: true }); continue; }
      if (bad === 'rdate') { left(ev, 'rule', `Repeats in a way Scope does not bring in: ${RULE_WORDS.rdate}. Add these by hand.`, { repeating: true }); continue; }
      const firstAt = instantOf(st, st.zone);
      const d0 = dayNum(st.y, st.m, st.d);
      const times = [];
      const seenAt = new Set();
      let over = '';
      if (rule) {
        // v242 review (R1-10a): the first booking always counts as the
        // first of a COUNT, even on a day the rule does not pick.
        let extraFirst = 0;
        if (rule.count) {
          // The first day the rule picks: is it the booking's own?
          let firstDay = null;
          const first = ruleDays(st, rule, (n, made, periodOnly) => {
            if (made) return false;
            if (!periodOnly) firstDay = n;
            return true;
          }, { maxSteps: Math.max(0, Math.min(MAX_STEPS, FILE_STEPS - fileSteps)) });
          fileSteps += first.steps || 0;
          extraFirst = firstDay === d0 ? 0 : 1;
        }
        const room = Math.max(0, Math.min(MAX_STEPS, FILE_STEPS - fileSteps));
        const got = ruleDays(st, rule, (n, made, periodOnly) => {
          if (rule.count && made + extraFirst >= rule.count) return false;
          if (rule.until && rule.until.day != null && n > rule.until.day) return false;
          if (rule.until && rule.until.at != null && n > Math.floor(rule.until.at / DAY) + 1) return false;
          if (n > untilDay) return false;
          // Long gone: counted (for a COUNT), no time worked out.
          if (n < nowDay) return true;
          const x = fromDayNum(n);
          const at = instantOf({ y: x.y, m: x.m, d: x.d, h: st.h, mi: st.mi, s: st.s }, st.zone);
          if (rule.until && rule.until.at != null && at > rule.until.at) return false;
          if (at > until) return false;
          if (!periodOnly && !seenAt.has(at)) {
            if (times.length >= MAX_VISITS) { over = 'booking'; return false; }
            if (fileVisits + times.length >= FILE_VISITS) { over = 'file'; return false; }
            seenAt.add(at);
            times.push({ at, n });
          }
          return true;
        }, { fromDay: nowDay - 1, maxSteps: room });
        fileSteps += got.steps || 0;
        if (got.tooMany) over = room < MAX_STEPS ? 'file' : 'booking';
      }
      if (over) { left(ev, 'rule', over === 'file' ? TOO_MANY_IN_FILE : 'Repeats too often to read safely. Add these by hand.', { repeating: true }); continue; }
      // The first booking is always a visit, even when the rule does not pick its day.
      if (!seenAt.has(firstAt)) { seenAt.add(firstAt); times.unshift({ at: firstAt, n: d0 }); }
      for (const at of extra) {
        if (at > until || seenAt.has(at)) continue;
        seenAt.add(at);
        const w = wallAt(at, st.zone);
        times.push({ at, n: dayNum(w.y, w.m, w.d) });
      }
      const moved = overrides.get(ev.uid) || new Set();
      let future = 0;
      for (const t of times) {
        if (exAt.has(t.at) || exDay.has(t.n) || moved.has(t.at)) continue;
        if (t.at < now) continue;
        if (future >= MAX_VISITS) break;
        future++;
        out.push({ ...base(ev), ref: refFor(ev.uid, t.at), series: series(ev), start: t.at, mins, lengthGiven: mins > 0, repeating: true, status: 'ok', why: '' });
      }
      fileVisits += future;
      if (!future) left(ev, 'past', 'A repeating booking with no visits still to come.', { repeating: true });
    }
    // v242 review (R1-10b): a repeating booking cancelled whole takes its
    // changed visits with it; one that cannot be read, likewise.
    for (const x of out) {
      if (x.changesVisit == null || (x.status !== 'ok' && x.status !== 'past')) continue;
      if (cancelledSeries.has(x.uid)) { x.status = 'cancelled'; x.why = 'Cancelled in the calendar (the whole repeating booking).'; } else if (unsure.has(x.uid)) { x.status = 'rule'; x.why = `Repeats in a way Scope does not bring in: ${unsure.get(x.uid)}. Add these by hand.`; }
    }
    // In date order (a moved visit among the rest), the ones with no time last.
    return out.map((x, i) => [x, i]).sort((x, y) => ((x[0].start == null) - (y[0].start == null)) || ((x[0].start || 0) - (y[0].start || 0)) || (x[1] - y[1])).map((x) => x[0]);
  }

  // ---------- Matching ----------
  const noMarks = (s) => { try { return s.normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC'); } catch (e) { return s; } };
  const NAME_NOISE = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'the', 'and', 'pty', 'ltd', 'co', 'inc']);
  const wordsOf = (s) => noMarks(String(s || '').toLowerCase()).split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w && !NAME_NOISE.has(w));
  const emailKey = (e) => String(e || '').trim().toLowerCase();
  const addrKey = (a) => {
    const C = window.Clients;
    if (C && typeof C.addressKey === 'function') return C.addressKey(a);
    return noMarks(String(a || '').toLowerCase()).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).join(' ');
  };
  const sitesOf = (c) => {
    const C = window.Clients;
    if (C && typeof C.sitesOf === 'function') return C.sitesOf(c);
    return Array.isArray(c && c.sites) ? c.sites : [];
  };
  // An address is worth matching on only with a number and a street in it:
  // "Camden" alone is half the town.
  const placeWorthIt = (a) => /\d/.test(a) && wordsOf(a).filter((w) => /\p{L}/u.test(w)).length >= 2;
  // v244 fix M5 (mash243 OFF-1): the same place written shorter ("15
  // Carlisle Street" and "15 Carlisle Street, Ingleburn NSW 2565").
  const placeLike = (a, b) => {
    const x = addrKey(a).split(' ').filter(Boolean);
    const y = addrKey(b).split(' ').filter(Boolean);
    const [short, long] = x.length <= y.length ? [x, y] : [y, x];
    return short.length > 0 && placeWorthIt(short.join(' ')) && short.every((w, i) => long[i] === w);
  };
  // jobs (v244 fix M5): most clients have their address only on their jobs
  // (New Job and the start-up grouping make a client without one), so a
  // live client is known by the address of each of their jobs too.
  function clientIndex(clients, jobs) {
    const ix = { email: new Map(), phone: new Map(), place: new Map(), last: new Map(), places: new Map(), all: clients || [] };
    const push = (map, k, c) => { if (!k) return; const at = map.get(k); if (at) { if (!at.includes(c)) at.push(c); } else map.set(k, [c]); };
    // v244 review (R1-M5-b): each client's places kept once, by key, with
    // the key worked out once a place (an agency's hundreds of rentals made
    // every tap in the preview slow).
    const placeKeys = new Map();
    const addPlace = (a, c) => {
      if (!a || !placeWorthIt(a)) return;
      const k = addrKey(a);
      push(ix.place, k, c);
      let keys = placeKeys.get(c);
      if (!keys) { keys = new Set(); placeKeys.set(c, keys); ix.places.set(c, []); }
      if (keys.has(k)) return;
      keys.add(k);
      ix.places.get(c).push(clip(a, CAP.address));
    };
    const byId = new Map();
    for (const c of clients || []) {
      if (!c) continue;
      // v242 review (R1-9): an offboarded client is still known by their
      // email and phone, as New Job knows them (app.js), and comes back on
      // the books; never by an address or a name.
      push(ix.email, emailKey(c.email), c);
      push(ix.phone, phoneKey(c.phone), c);
      if (c.archivedAt) continue;
      if (c.id) byId.set(c.id, c);
      for (const a of [c.address].concat(sitesOf(c).map((s) => s && s.address))) addPlace(a, c);
      const w = wordsOf(c.name).filter((x) => x.length > 1);
      if (w.length >= 2) push(ix.last, w[w.length - 1], c);
    }
    for (const j of jobs || []) {
      const c = j && !j.deletedAt && j.clientId ? byId.get(j.clientId) : null;
      if (c) addPlace(j.address, c);
    }
    // Where an active client and an offboarded one share a detail, the
    // active one is meant.
    for (const map of [ix.email, ix.phone]) {
      for (const [k, list] of map) { const live = list.filter((c) => !c.archivedAt); if (live.length && live.length < list.length) map.set(k, live); }
    }
    return ix;
  }
  // The client a booking is for: { client, how, sure, others, differs, otherName }, or null.
  // Sure: its email or phone is one client's, or its place is one client's
  // and the booking has no phone or email of its own that says otherwise,
  // nor names someone else.
  // Maybe (asked): the place is several clients', the place is one client's
  // but the booking's phone and email are someone else's (a new owner, a
  // tenant, a buyer: v242 review R1-6), or a client's full name is in the
  // title with nothing else in common.
  // v244 fix M5: with { place } too, the client's address the card shows
  // (the one like the booking's, else their first), and { near } when the
  // booking's place is like one of theirs, written shorter or longer.
  function matchClient(ix, occ) {
    const m = matchBare(ix, occ);
    if (!m || !m.client || !ix || !ix.places) return m;
    const ps = ix.places.get(m.client) || [];
    const near = occ && occ.location ? ps.find((p) => placeLike(p, occ.location)) : '';
    if (near) m.near = true;
    m.place = near || ps[0] || '';
    return m;
  }
  function matchBare(ix, occ) {
    const one = (list) => (list && list.length === 1 ? list[0] : null);
    // v242 (main-session check): the same email or phone, but the booking
    // names someone else ("Termite inspection - Noah Patel" on Lena
    // Fischer's number): asked, never joined without a word.
    const namesOther = (c) => {
      const nm = personName(occ, null);
      if (!nm) return '';
      const mine = new Set(wordsOf(c.name).filter((w) => w.length > 1));
      return wordsOf(nm).filter((w) => w.length > 1).some((w) => mine.has(w)) ? '' : nm;
    };
    const byContact = (c, how) => {
      const other = namesOther(c);
      return other ? { client: c, how, sure: false, otherName: other, archived: !!c.archivedAt }
        : { client: c, how, sure: true, archived: !!c.archivedAt };
    };
    for (const e of occ.emails) { const c = one(ix.email.get(emailKey(e))); if (c) return byContact(c, 'email'); }
    for (const p of occ.phones) { const c = one(ix.phone.get(phoneKey(p))); if (c) return byContact(c, 'phone'); }
    const named = (list) => (list || []).find((c) => wordsOf(c.name).every((w) => wordsOf(`${occ.title} ${occ.names.join(' ')}`).includes(w)));
    for (const e of occ.emails) { const l = ix.email.get(emailKey(e)); if (l && l.length > 1) return { client: named(l) || l[0], how: 'email', sure: false, others: l.length }; }
    for (const p of occ.phones) { const l = ix.phone.get(phoneKey(p)); if (l && l.length > 1) return { client: named(l) || l[0], how: 'phone', sure: false, others: l.length }; }
    if (occ.location && placeWorthIt(occ.location)) {
      const l = ix.place.get(addrKey(occ.location));
      if (l && l.length === 1) {
        const c = l[0];
        // The booking's own contact details are not this client's.
        const theirs = occ.emails.length || occ.phones.length;
        const agree = occ.emails.some((e) => emailKey(e) === emailKey(c.email)) || occ.phones.some((p) => phoneKey(p) && phoneKey(p) === phoneKey(c.phone));
        if (theirs && !agree) return { client: c, how: 'place', sure: false, differs: true };
        // v244 review (R1-M5-a): the booking names someone else ("Termite
        // inspection - Noah Patel" at a house Rachel Tanner sold): asked,
        // never joined to the old client without a word.
        const other = namesOther(c);
        if (other) return { client: c, how: 'place', sure: false, otherName: other };
        return { client: c, how: 'place', sure: true };
      }
      if (l && l.length > 1) return { client: named(l) || l[0], how: 'place', sure: false, others: l.length };
    }
    const words = wordsOf(`${occ.title} ${occ.names.join(' ')}`);
    const have = new Set(words);
    for (const w of words) {
      for (const c of ix.last.get(w) || []) {
        const cw = wordsOf(c.name).filter((x) => x.length > 1);
        if (cw.length >= 2 && cw.every((x) => have.has(x))) return { client: c, how: 'name', sure: false };
      }
    }
    return null;
  }
  const MATCH_WORDS = { email: 'same email', phone: 'same phone number', place: 'same address', name: 'name in the title' };

  // ---------- Which service ----------
  const SERVICE_STOP = new Set(['and', 'the', 'for', 'with', 'set', 'per', 'plus', 'yearly']);
  // v244 fix M6 (mash243 CODE-4): everyday words in a service's name. One of
  // them alone never picks the service ("New client - Jones" is not a
  // Certificate of Installation; "end of day" is not an End of Lease Flea
  // Treatment). They still count with a word that says the service
  // ("Termite inspection"), or two of them together ("New construction").
  const SERVICE_WEAK = new Set(['new', 'end', 'lease', 'construction', 'system', 'systems', 'inspection', 'inspections', 'station', 'stations',
    'check', 'checks', 'visit', 'visits', 'client', 'clients', 'commercial', 'residential', 'treatment', 'treatments', 'refill', 'renewal',
    'specialist', 'visual', 'management', 'proposal', 'service', 'services', 'job']);
  // The service whose name the title says best, or null when none, or two
  // equally (left for the owner).
  function guessService(title, services) {
    const tw = wordsOf(title);
    if (!tw.length) return null;
    let best = null;
    let tie = false;
    for (const s of services || []) {
      if (!s || !s.id || s.hidden) continue;
      const kw = Array.from(new Set(wordsOf(s.name).filter((w) => w.length >= 3 && !SERVICE_STOP.has(w))));
      if (!kw.length) continue;
      const hits = kw.filter((k) => tw.some((t) => t === k || (t.length >= 4 && k.startsWith(t)) || (k.length >= 4 && t.startsWith(k))));
      const hit = hits.length;
      if (!hit || (hit < 2 && hits.every((k) => SERVICE_WEAK.has(k)))) continue;
      const score = hit * 1000 + Math.round((hit / kw.length) * 999);
      if (!best || score > best.score) { best = { s, score }; tie = false; } else if (score === best.score) tie = true;
    }
    return best && !tie ? best.s : null;
  }

  // ---------- What importing would do ----------
  // The owner's answers, kept by key while the file is the same:
  //   client:<series>:<client id>  'same' | 'not' | 'skip'  a possible client
  //       match; one answer for every visit of a booking (v242 review R3-242-3)
  //   booked:<ref>     'skip' | 'bring'   Scope already has a job then
  //   moved:<series>   'skip' | 'bring'   brought in before, and its visits
  //       changed in the calendar since (v242 review R1-2)
  //   leave:<series>   'leave'            the owner left this booking out
  // (<series> is the booking's key without a visit's time: every visit of a
  // repeating booking shares it.)
  const CLIENT_CHOICES = ['not', 'same', 'skip'];
  const BOOKED_CHOICES = ['skip', 'bring'];
  // The booking a key belongs to, without a visit's time.
  const seriesOf = (ref) => String(ref || '').split('#')[0].split(':').slice(0, 2).join(':');
  // Google splits a repeating booking changed "this and following" into a
  // new one whose UID is the old one's with "_R<date>" added.
  const splitFrom = (uid) => { const m = /^(.*)_R\d{8}T\d{6}Z?(@.*)?$/.exec(String(uid || '')); return m ? `${m[1]}${m[2] || ''}` : ''; };
  const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

  // Words that are never a person's name, though written with a capital
  // ("Termite Inspection", "Pest Spray"): v242 review R3-242-5.
  const NOT_NAMES = new Set(('termite termites inspection inspections pest pests spray spraying treatment treatments general rodent rodents rat rats '
    + 'mice mouse cockroach cockroaches roach roaches german flea fleas spider spiders ant ants bee bees wasp wasps bird birds possum possums '
    + 'bait baiting station stations check checks quote quotes follow up pre purchase prepurchase timber borer silverfish bed bug bugs bedbug '
    + 'bedbugs service services visit job booking appointment call meeting renewal install installation system retic reticulation refill '
    + 'monitoring report certificate end lease commercial residential annual yearly monthly weekly retreat barrier perimeter fumigation '
    + 'mosquito mosquitoes fly flies treat new old the and at for with to of on in office home house unit units shop cafe st street rd road '
    + 'ave avenue lane drive dr court ct place pl crescent cres close way parade highway hwy nsw vic qld wa sa tas act nt').split(' '));
  const isNameWord = (y) => /^\p{Lu}[\p{L}'’.-]*$/u.test(y) && !NOT_NAMES.has(noMarks(y.toLowerCase()).replace(/[.'’-]/g, ''));
  const looksLikeName = (x) => { const w = String(x || '').split(' ').filter(Boolean); return w.length >= 2 && w.length <= 4 && w.every(isNameWord); };
  // "new customer Tom Nguyen", "Tenant: Sarah Ng".
  const NAME_CUE = /(?:^|[^\p{L}])(?:[Cc]ustomer|[Cc]lient|[Nn]ame|[Cc]ontact|[Tt]enant|[Oo]wner|[Bb]uyer|[Oo]ccupant|[Rr]esident)\s*(?:is|:|-)?\s+(\p{Lu}[\p{L}'’-]+(?:\s+\p{Lu}[\p{L}'’-]+){1,2})/u;
  // A new client's name from the booking: its guest's name, else the part
  // of the title that reads as a name (two to four words, each with a
  // capital, none of them a service or a street word), else a name the
  // description gives after "customer", "tenant" and the like. '' when
  // there is none: a name is never made up from a service ("Spider").
  function personName(occ, service) {
    if (occ.names && occ.names.length) return clip(occ.names[0], CAP.name);
    let t = String(occ.title || '').replace(PHONE_RE, ' ');
    for (const e of emailsIn(t)) t = t.split(e).join(' ');
    if (service) {
      for (const w of wordsOf(service.name).filter((x) => x.length >= 3)) t = t.replace(new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\w*\\b`, 'gi'), ' ');
    }
    // "Flea treatment - Priya Sharma": the part that reads as a name, the last one if several.
    const parts = t.split(/\s[-–—|:/]\s|[|:]|\s[-–—]|[-–—]\s|[,()]/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const named = parts.filter(looksLikeName);
    if (named.length) return clip(named[named.length - 1], CAP.name);
    const m = NAME_CUE.exec(String(occ.description || '').slice(0, 2000));
    if (m && looksLikeName(m[1])) return clip(m[1], CAP.name);
    return '';
  }
  // opts: { clients, jobs, services, now, choices, aheadDays, own, leaveCals, occ }
  //   own: the business's own email addresses (never a client's)
  //   leaveCals: the calendars (their idx) the owner left out
  //   occ: occurrences() already worked out for this file (a choice tap
  //        then only matches again: v242 review R2-242-1)
  // Returns { items, counts, people } where each item is an occurrence and:
  //   state: 'bring' | 'already' | 'changed' | 'booked' | 'moved' | 'repeat' | 'left' | 'asked-skip'
  //   match: { client, how, sure, others, differs, archived } | null
  //   service: the guessed service or null
  //   clientChoice / bookedChoice, clientKey / bookedKey
  //   person: the new client it would make (key into people), when no client
  //   changed: { kind: 'time' | 'cancelled' | 'gone', jobs } for a booking
  //            brought in before that the calendar now has differently
  //   guests: guests on it not taken as the client (on other bookings too)
  function plan(parsed, opts) {
    const o = opts || {};
    const now = typeof o.now === 'number' ? o.now : Date.now();
    const choices = o.choices || {};
    const pick = (k) => (choices instanceof Map ? choices.get(k) : choices[k]);
    const leaveCals = new Set((o.leaveCals || []).map(Number));
    const all = o.occ || occurrences(parsed, { now, aheadDays: o.aheadDays, own: o.own });
    const occ = leaveCals.size ? all.filter((x) => !leaveCals.has(Number(x.cal || 0))) : all;
    const jobs = (o.jobs || []).filter((j) => j && !j.deletedAt);
    const ix = clientIndex(o.clients || [], jobs);
    // Jobs brought in before, by the booking (and the visit) they came from.
    const byRef = new Map();
    const bySeries = new Map();
    for (const j of jobs) {
      if (!j.importRef) continue;
      const r = refOf(j.importRef);
      if (!byRef.has(r)) byRef.set(r, j);
      const s = seriesOf(r);
      if (!bySeries.has(s)) bySeries.set(s, []);
      bySeries.get(s).push(j);
    }
    const byStart = new Map();
    for (const j of jobs) {
      if (!j.scheduledAt) continue;
      const at = byStart.get(j.scheduledAt);
      if (at) at.push(j); else byStart.set(j.scheduledAt, [j]);
    }
    // v242 review (R1-3): a guest on bookings at different places is not
    // the client of any of them (a technician invited so the booking shows
    // on their phone, a colleague), unless they are a client in Scope. A
    // phone or email written in bookings at different places is kept on
    // each job, but never makes one new client of them all.
    const placeOf = (x) => (x.location && placeWorthIt(x.location) ? `a:${addrKey(x.location)}` : `t:${wordsOf(x.title).join(' ')}`);
    const guestPlaces = new Map();
    const contactPlaces = new Map();
    const note = (map, k, p) => { if (!k) return; if (!map.has(k)) map.set(k, new Set()); map.get(k).add(p); };
    for (const x of occ) {
      if (x.status !== 'ok') continue;
      for (const g of x.guests || []) note(guestPlaces, emailKey(g.email), placeOf(x));
      if (x.location && placeWorthIt(x.location)) {
        for (const e of x.textEmails || []) note(contactPlaces, `e:${emailKey(e)}`, placeOf(x));
        for (const ph of x.phones || []) note(contactPlaces, `p:${phoneKey(ph)}`, placeOf(x));
      }
    }
    const sharedGuest = (e) => (guestPlaces.get(emailKey(e)) || new Set()).size > 1 && !ix.email.has(emailKey(e));
    const sharedContact = (k) => (contactPlaces.get(k) || new Set()).size > 1;
    // What the file holds, all calendars (a calendar left out is not
    // "no longer in the calendar").
    const fileSeries = new Set(all.map((x) => x.series));
    const produced = new Set(all.map((x) => x.ref).filter(Boolean));
    const expanded = new Set(all.filter((x) => x.status === 'ok' || x.status === 'past').map((x) => x.series));
    const movedSeries = new Set();
    const told = new Set();
    const seen = new Set();
    const asked = new Map();
    const counts = {
      events: (parsed.events || []).filter((e) => !leaveCals.has(Number(e.cal || 0))).length,
      bring: 0, already: 0, changed: 0, changedNotCalendar: 0, changedInScope: 0, booked: 0, bookedBring: 0, moved: 0, movedBring: 0, repeat: 0, left: 0, leftByYou: 0,
      possible: 0, possibleVisits: 0, possibleSame: 0, possibleNot: 0, possibleSkip: 0, skippedVisits: 0,
      newClients: 0, sure: 0, noLength: 0, guessed: 0, repeating: occ.some((x) => x.repeating), why: {},
    };
    const people = new Map();
    const items = [];
    const future = (list) => (list || []).filter((j) => j && j.scheduledAt > now);
    for (const x of occ) {
      const guests = (x.guests || []).filter((g) => sharedGuest(g.email));
      const out = new Set(guests.map((g) => g.email));
      const it = {
        ...x, emails: (x.emails || []).filter((e) => !out.has(e)), names: (x.guests || []).filter((g) => !out.has(g.email) && g.cn).map((g) => g.cn), guests,
        state: '', match: null, service: null, client: null, clientKey: '', clientChoice: '', bookedKey: '', bookedChoice: '', bookedWith: null, person: '', changed: null,
      };
      items.push(it);
      if (x.status !== 'ok') {
        // v242 review (R1-7): cancelled in the calendar, still booked in Scope.
        if (x.status === 'cancelled') {
          const hits = future(x.changesVisit == null && x.repeating ? bySeries.get(x.series) : [byRef.get(x.ref)]);
          if (hits.length) { it.state = 'changed'; it.changed = { kind: 'cancelled', jobs: hits }; hits.forEach((j) => told.add(j.id)); counts.changed++; continue; }
        }
        it.state = 'left';
        counts.left++;
        counts.why[x.status] = (counts.why[x.status] || 0) + 1;
        continue;
      }
      if (seen.has(x.ref)) { it.state = 'repeat'; counts.repeat++; continue; }
      seen.add(x.ref);
      if (pick(`leave:${x.series}`) === 'leave') { it.state = 'asked-skip'; it.leftByYou = true; counts.leftByYou++; continue; }
      const before = byRef.get(x.ref);
      if (before) {
        // v242 review (R1-7, R3-242-4): moved in the calendar since.
        if (before.scheduledAt !== x.start) {
          // v244 fix L11 (mash243 OFF-4): which side moved, from what the job
          // looked like when it came in (its fingerprint): 'calendar' (the
          // job is as it came in), 'scope' (the job came in at the
          // calendar's time and was moved in Scope since), '' (cannot say).
          const ref = String(before.importRef || '');
          const fp = ref.lastIndexOf('#') > 0 ? ref.slice(ref.lastIndexOf('#') + 1) : '';
          const by = !fp ? '' : fingerprint(before) === fp ? 'calendar' : fingerprint({ ...before, scheduledAt: x.start }) === fp ? 'scope' : '';
          it.state = 'changed'; it.changed = { kind: 'time', jobs: [before], by }; told.add(before.id); counts.changed++;
          if (by !== 'calendar') counts.changedNotCalendar++;
          if (by === 'scope') counts.changedInScope++;
          continue;
        }
        it.state = 'already';
        counts.already++;
        continue;
      }
      // v242 review (R1-2): a visit of a repeating booking brought in before
      // whose visits have changed in the calendar since (all moved an hour,
      // or split "this and following"): asked, never brought in twice.
      if (x.repeating) {
        const was = bySeries.get(x.series) || bySeries.get(refFor(splitFrom(x.uid), null)) || [];
        if (was.length) {
          const sameDay = was.find((j) => j.scheduledAt && localDay(j.scheduledAt) === localDay(x.start));
          const last = Math.max(...was.map((j) => Number(j.scheduledAt) || 0));
          if (sameDay || x.start <= last) {
            movedSeries.add(seriesOf(refOf(was[0].importRef)));
            movedSeries.add(x.series);
            it.bookedKey = `moved:${x.series}`;
            it.bookedWith = sameDay || was.slice().sort((a, b) => Math.abs(a.scheduledAt - x.start) - Math.abs(b.scheduledAt - x.start))[0];
            const v = pick(it.bookedKey);
            it.bookedChoice = BOOKED_CHOICES.includes(v) ? v : 'skip';
            counts.moved++;
            if (it.bookedChoice === 'skip') { it.state = 'moved'; continue; }
            counts.movedBring++;
          }
        }
      }
      it.service = guessService(x.title, o.services);
      if (it.service) counts.guessed++;
      if (!x.lengthGiven) counts.noLength++;
      it.match = matchClient(ix, it);
      let client = null;
      if (it.match && it.match.sure) { client = it.match.client; counts.sure++; }
      else if (it.match) {
        it.clientKey = `client:${x.series}:${it.match.client.id}`;
        const v = pick(it.clientKey);
        it.clientChoice = CLIENT_CHOICES.includes(v) ? v : 'not';
        counts.possibleVisits++;
        if (!asked.has(it.clientKey)) {
          asked.set(it.clientKey, it);
          counts.possible++;
          if (it.clientChoice === 'same') counts.possibleSame++;
          else if (it.clientChoice === 'skip') counts.possibleSkip++;
          else counts.possibleNot++;
        }
        it.askedVisits = 0;
        asked.get(it.clientKey).askedVisits = (asked.get(it.clientKey).askedVisits || 0) + 1;
        if (it.clientChoice === 'same') client = it.match.client;
        else if (it.clientChoice === 'skip') { it.state = 'asked-skip'; counts.skippedVisits++; continue; }
      }
      // Scope already has a job at this very time for this client or place.
      const same = (byStart.get(x.start) || []).find((j) => (client && j.clientId === client.id)
        || (x.location && j.address && placeWorthIt(x.location) && addrKey(j.address) === addrKey(x.location))
        || (wordsOf(j.name).length >= 2 && wordsOf(j.name).every((w) => wordsOf(x.title).includes(w))));
      if (same && !it.bookedKey) {
        it.bookedWith = same;
        it.bookedKey = `booked:${x.ref}`;
        const v = pick(it.bookedKey);
        it.bookedChoice = BOOKED_CHOICES.includes(v) ? v : 'skip';
        counts.booked++;
        if (it.bookedChoice === 'skip') { it.state = 'booked'; continue; }
        counts.bookedBring++;
      }
      it.state = 'bring';
      it.client = client;
      counts.bring++;
    }
    // v242 review (R1-7, R3-242-4): jobs an earlier import of this calendar
    // brought in whose booking is no longer in it. Only for an import that
    // shares bookings with this file (the same calendar), only for jobs
    // still to come, and never for a booking this file holds but could not
    // read. Listed, never changed.
    const sameCalendar = new Set(jobs.filter((j) => j.importRef && isCalendarBatch(j.importBatch) && fileSeries.has(seriesOf(refOf(j.importRef)))).map((j) => j.importBatch));
    for (const j of jobs) {
      if (!j.importRef || !sameCalendar.has(j.importBatch) || !(j.scheduledAt > now) || told.has(j.id)) continue;
      const r = refOf(j.importRef);
      const s = seriesOf(r);
      if (produced.has(r) || movedSeries.has(s) || (fileSeries.has(s) && !expanded.has(s))) continue;
      items.push({
        uid: '', cal: -1, ref: r, series: s, title: j.name || '', description: '', location: j.address || '', line: 0, emails: [], textEmails: [], phones: [], names: [], guests: [],
        start: j.scheduledAt, mins: Number(j.scheduledDurationMins) || 0, lengthGiven: true, repeating: false, status: 'gone', why: '',
        state: 'changed', changed: { kind: 'gone', jobs: [j] }, match: null, service: null, client: null, clientKey: '', clientChoice: '', bookedKey: '', bookedChoice: '', bookedWith: null, person: '',
      });
      counts.changed++;
    }
    // A new client, offered only (the owner ticks it), for a booking with no
    // client and a phone or email to know them by. v242 review (R1-9): one
    // person however their details are spread over their bookings (an email
    // on one, only the phone on the next).
    const parent = new Map();
    const root = (k) => { let r = k; while (parent.get(r) !== r) r = parent.get(r); parent.set(k, r); return r; };
    const join = (a, b) => { const ra = root(a); const rb = root(b); if (ra !== rb) parent.set(rb, ra); };
    const wants = items.filter((it) => it.state === 'bring' && !it.client);
    const keysOf = new Map();
    for (const it of wants) {
      const ks = it.emails.map((e) => `e:${emailKey(e)}`).concat(it.phones.map((p) => `p:${phoneKey(p)}`)).filter((k) => k.length > 2 && !sharedContact(k));
      keysOf.set(it, ks);
      for (const k of ks) if (!parent.has(k)) parent.set(k, k);
      for (let i = 1; i < ks.length; i++) join(ks[0], ks[i]);
    }
    for (const it of wants) {
      const ks = keysOf.get(it);
      if (!ks.length) continue;
      const key = root(ks[0]);
      const email = (ks.find((k) => k.startsWith('e:')) || '').slice(2);
      const phone = it.phones.find((p) => ks.includes(`p:${phoneKey(p)}`)) || '';
      if (!people.has(key)) people.set(key, { key, name: '', email: '', phone: '', address: '', count: 0 });
      const p = people.get(key);
      if (!p.name) p.name = personName(it, it.service);
      if (!p.email && email) p.email = email;
      if (!p.phone && phone) p.phone = phone;
      if (!p.address && it.location) p.address = it.location;
      p.count++;
      it.person = key;
    }
    for (const p of people.values()) {
      p.named = !!p.name;
      if (!p.name) p.name = clip(`Client from your calendar (${p.phone || p.email})`, CAP.name);
    }
    counts.newClients = people.size;
    return { items, counts, people, calName: parsed.calName || '' };
  }

  // ---------- Saving ----------
  const pad = (n) => String(n).padStart(2, '0');
  function newBatchId(now) {
    const d = new Date(typeof now === 'number' ? now : Date.now());
    const rand = Math.random().toString(36).slice(2, 6);
    return `cal-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}-${rand}`;
  }
  const isCalendarBatch = (id) => /^cal-/.test(String(id || ''));
  function batchTime(id) {
    const r = /^cal-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})-/.exec(String(id || ''));
    return r ? new Date(+r[1], +r[2] - 1, +r[3], +r[4], +r[5]).getTime() : null;
  }
  const defaultLength = (service) => (service && Number(service.lengthMins) > 0 ? Number(service.lengthMins) : 60);
  const jobTypeFor = (doc) => (doc === 'general_pest' ? 'pest_treatment' : 'termite');
  // The job a visit becomes, shaped as DB.addJob makes one by hand. opts:
  // { batchId, id, now, client, newClient, service, assignTo, told, me }.
  function jobFor(item, opts) {
    const o = opts || {};
    const t = typeof o.now === 'number' ? o.now : Date.now();
    const client = o.client || null;
    const service = o.service || null;
    const name = clip((client && client.name) || (o.newClient && o.newClient.name) || item.title || 'Booking from your calendar', CAP.name);
    const noteLines = [];
    if (item.title && item.title !== name) noteLines.push(`From your calendar: ${item.title}`);
    else noteLines.push('From your calendar.');
    if (item.description && item.description.trim()) noteLines.push(item.description);
    const job = {
      id: o.id,
      name,
      jobType: service ? jobTypeFor(service.documentType) : 'termite',
      preferredDocumentType: service ? String(service.documentType || '') : '',
      address: item.location || '',
      addressLat: null,
      addressLng: null,
      notes: clipNotes(noteLines.join('\n'), CAP.notes),
      // v242 review (R1-6): the booking's own phone and email first (a new
      // owner, a tenant), the client's when it has none.
      clientPhone: clip(item.phones[0] || (client && client.phone) || (o.newClient && o.newClient.phone) || '', CAP.phone),
      clientEmail: clip(item.emails[0] || (client && client.email) || (o.newClient && o.newClient.email) || '', CAP.email),
      commsOptOut: false,
      status: 'new',
      inspectionDate: null,
      inspectionTime: null,
      weather: '',
      inspectionStartedAt: null,
      inspectionEndedAt: null,
      nextDueAt: null,
      scheduledAt: item.start,
      scheduledDurationMins: item.lengthGiven ? item.mins : defaultLength(service),
      clientId: (client && client.id) || (o.newClient && o.newClient.id) || null,
      recurringFromId: null,
      recurrenceMonths: null,
      assignedTo: String(o.assignTo || ''),
      importBatch: o.batchId,
      importRef: item.ref,
      createdAt: t,
      updatedAt: t,
    };
    if (service) {
      job.serviceId = String(service.id).slice(0, 60);
      job.serviceName = String(service.name || '').slice(0, 120);
    }
    // Only when the owner says the clients already know their times
    // (booking-notice.js v234: told for THAT time; nothing is sent).
    if (o.told) {
      job.followUp = {
        clientToldForAt: item.start,
        ownMessages: [{ kind: 'booking_told', via: 'import', at: t, by: String(o.me || ''), forAt: item.start }],
      };
    }
    // The booking's key, then what the job looked like when it came in (Undo
    // compares the two: see touched).
    job.importRef = `${item.ref}#${fingerprint(job)}`;
    return job;
  }
  // The new client a person becomes (only when the owner ticks it).
  function clientFor(person, opts) {
    const o = opts || {};
    const t = typeof o.now === 'number' ? o.now : Date.now();
    return {
      id: o.id,
      name: clip(person.name, 200),
      phone: clip(person.phone, CAP.phone),
      email: clip(person.email, CAP.email),
      address: clip(person.address, 300),
      notes: 'Added from a calendar import.',
      sites: [],
      importBatch: o.batchId,
      importRef: '',
      createdAt: t,
      updatedAt: t,
    };
  }

  // ---------- Undo ----------
  // Every calendar import in these jobs, newest first: { id, count, at }.
  function batches(jobs) {
    const by = new Map();
    for (const j of jobs || []) {
      if (!j || !isCalendarBatch(j.importBatch)) continue;
      const b = by.get(j.importBatch) || { id: j.importBatch, count: 0, at: batchTime(j.importBatch) || j.createdAt || 0 };
      b.count++;
      by.set(j.importBatch, b);
    }
    return Array.from(by.values()).sort((a, b) => b.at - a.at);
  }
  // The booking's key without the fingerprint after it.
  const refOf = (importRef) => String(importRef || '').split('#')[0];
  // What a person can change on a job, as one short code. Saved in the
  // job's import_ref when it comes in, so Undo can tell a job somebody moved,
  // renamed, gave to someone else or wrote on from one Scope only touched
  // itself (the map filling in its location saves the job too, and that is
  // not somebody working on it). v242 review (R1-1): with the copies to an
  // agent, the repeat, the "do not contact" switch and the visit's own
  // dates too. Written so a trip through Scope's cloud reads the same
  // (nothing and empty are one; a list in any order).
  function fingerprint(job) {
    const j = job || {};
    const f = j.followUp || {};
    const list = (v) => (Array.isArray(v) ? v.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean).sort().join(',') : '');
    return hash([
      j.name, j.address, j.notes, j.scheduledAt, j.scheduledDurationMins, j.assignedTo, j.clientId, j.serviceId,
      j.status, j.clientPhone, j.clientEmail, j.jobType, j.preferredDocumentType, f.clientToldForAt,
      list(j.extraEmails), j.recurrenceMonths, j.commsOptOut ? '1' : '', j.reinspectionIntervalMonths, j.nextDueAt, j.recurringFromId,
      j.inspectionDate, j.inspectionTime, j.inspectionStartedAt, j.inspectionEndedAt,
    ].map((v) => (v == null || v === false ? '' : String(v))).join('\u0001')).slice(0, 10);
  }
  // Whether anyone has done anything with an imported job since: started,
  // moved, edited, a report, photos or an invoice, or the client sent
  // anything about it (v242 review R1-1, R2-242-4: a booking confirmation,
  // a day-before reminder, a text sent by hand). Such a job is kept: the
  // client has been told a time, and only a person may take it back.
  // A job saved with its fingerprint is compared field by field; one without
  // (saved some other way) by any save after the import's own.
  const TOUCH_GAP = 5000;
  function touched(job, extra) {
    const e = extra || {};
    if (!job) return 'gone';
    if (job.status && job.status !== 'new') return 'started';
    if (e.reports && e.reports.has(job.id)) return 'report';
    if (e.captures && e.captures.has(job.id)) return 'photos';
    if (e.invoices && e.invoices.has(job.id)) return 'invoice';
    if (job.confirmationSentForAt || job.dayBeforeSentForAt || job.reminderSentForDueAt || job.reminder2SentForDueAt || job.reminderLastSentAt) return 'told';
    const f = job.followUp && typeof job.followUp === 'object' ? job.followUp : {};
    const own = Array.isArray(f.ownMessages) ? f.ownMessages : [];
    if (own.some((m) => !(m && m.via === 'import' && m.kind === 'booking_told'))) return 'told';
    // Anything else written in its follow-up (a chase, a reminder) is someone's work.
    if (Object.keys(f).some((k) => k !== 'clientToldForAt' && k !== 'ownMessages' && f[k] != null && f[k] !== '' && f[k] !== false && !(Array.isArray(f[k]) && !f[k].length))) return 'changed';
    const ref = String(job.importRef || '');
    const at = ref.lastIndexOf('#');
    if (at > 0) return ref.slice(at + 1) === fingerprint(job) ? '' : 'changed';
    if ((Number(job.updatedAt) || 0) > (Number(job.createdAt) || 0) + TOUCH_GAP) return 'changed';
    return '';
  }
  // { remove, keep: [{ job, why }] } for this import's jobs.
  function undoPlan(jobs, batchId, extra) {
    const remove = [];
    const keep = [];
    for (const j of jobs || []) {
      if (!j || !batchId || j.importBatch !== batchId) continue;
      const why = touched(j, extra);
      if (why) keep.push({ job: j, why }); else remove.push(j);
    }
    return { remove, keep };
  }

  // ---------- A made-up calendar to try it on (the demo) ----------
  // Made-up people at example.com, 0491 570 phones, the demo's own clients.
  // Every case: a client by email, by phone, by address, a name only (asked),
  // a new person, a monthly booking with a visit taken out and one moved,
  // an all-day day, a cancelled booking, a rule Scope does not read, one
  // already gone, markup in a note, and (when the diary has one to copy) a
  // booking Scope already holds at that time.
  function sampleIcs(now, opts) {
    const o = opts || {};
    const t = typeof now === 'number' ? now : Date.now();
    const zone = { kind: 'iana', name: 'Australia/Sydney' };
    const dayOf = (k) => { const w = wallAt(t + k * DAY, formatterFor('Australia/Sydney') ? zone : LOCAL); return `${w.y}${pad(w.m)}${pad(w.d)}`; };
    const tz = (k, hhmm) => `;TZID=Australia/Sydney:${dayOf(k)}T${hhmm}00`;
    const z = (k, h) => {
      const w = wallAt(t + k * DAY, zone);
      return `:${stamp(instantOf({ y: w.y, m: w.m, d: w.d, h, mi: 0, s: 0 }, zone))}`;
    };
    // The first Tuesday of next month, and of the months after it.
    const tue = (n) => {
      const w = wallAt(t, zone);
      const ym = w.y * 12 + (w.m - 1) + 1 + n;
      const x = fromDayNum(monthDays(Math.floor(ym / 12), (ym % 12) + 1, { byday: [{ ord: 1, wd: 2 }] }, 1)[0]);
      return `${x.y}${pad(x.m)}${pad(x.d)}`;
    };
    const L = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Scope demo//Sample calendar//EN', 'X-WR-CALNAME:Sample Pest Co bookings', 'X-WR-TIMEZONE:Australia/Sydney',
      'BEGIN:VEVENT', 'UID:sample-1@calendar.example', `DTSTART${tz(2, '0900')}`, `DTEND${tz(2, '1100')}`,
      'SUMMARY:Termite inspection - Ada Okafor', 'LOCATION:7 Banksia Crescent\\, Leumeah NSW 2560\\, Australia',
      'ATTENDEE;CN=Ada Okafor:mailto:a.okafor@example.com', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-2@calendar.example', `DTSTART${z(4, 8)}`, 'DURATION:PT1H',
      'SUMMARY:General pest spray', 'DESCRIPTION:Call Jess on 0412 334 561 when close.', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-3@calendar.example', `DTSTART${tz(5, '1330')}`, `DTEND${tz(5, '1415')}`,
      'SUMMARY:Rodent treatment', 'LOCATION:9 Macarthur Road\\, Camden NSW 2570', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-4@calendar.example', `DTSTART${tz(6, '1000')}`, `DTEND${tz(6, '1100')}`,
      'SUMMARY:Daniel Whitfield - follow up', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-5@calendar.example', `DTSTART${tz(8, '0800')}`, `DTEND${tz(8, '0845')}`,
      'SUMMARY:Flea treatment - Priya Sharma', 'LOCATION:5 Waratah Street\\, Mount Annan NSW 2567',
      'DESCRIPTION:Mob 0491 570 177\\, priya.sharma@example.com\\nTenant moving out Friday.', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-6@calendar.example', `DTSTART;TZID=Australia/Sydney:${tue(0)}T070000`, `DTEND;TZID=Australia/Sydney:${tue(0)}T080000`,
      'RRULE:FREQ=MONTHLY;BYDAY=1TU;COUNT=6', `EXDATE;TZID=Australia/Sydney:${tue(1)}T070000`,
      'SUMMARY:German cockroach treatment - Minto Marketplace Cafe', 'DESCRIPTION:cafe@example.com - before they open', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-6@calendar.example', `RECURRENCE-ID;TZID=Australia/Sydney:${tue(2)}T070000`,
      `DTSTART;TZID=Australia/Sydney:${tue(2)}T140000`, `DTEND;TZID=Australia/Sydney:${tue(2)}T150000`,
      'SUMMARY:German cockroach treatment - Minto Marketplace Cafe (moved to the afternoon)', 'DESCRIPTION:cafe@example.com', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-7@calendar.example', `DTSTART;VALUE=DATE:${dayOf(9)}`, `DTEND;VALUE=DATE:${dayOf(10)}`,
      'SUMMARY:Office closed', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-8@calendar.example', `DTSTART${tz(3, '1500')}`, `DTEND${tz(3, '1600')}`,
      'SUMMARY:Quote - 12 Hilltop Road', 'STATUS:CANCELLED', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-9@calendar.example', `DTSTART${tz(1, '1600')}`, `DTEND${tz(1, '1630')}`,
      'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', 'SUMMARY:Stock check', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-10@calendar.example', `DTSTART${tz(-10, '0900')}`, `DTEND${tz(-10, '1000')}`,
      'SUMMARY:Pest spray - Callum Ferris', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:sample-11@calendar.example', `DTSTART${tz(7, '1100')}`, `DTEND${tz(7, '1200')}`,
      'SUMMARY:Pest spray - <b>Harbour View</b> units', 'LOCATION:40 Lomandra Drive\\, Campbelltown NSW 2560',
      'DESCRIPTION:<b>Gate code</b> 4321<br>Dog in the yard <script>alert(1)</script>', 'END:VEVENT',
    ];
    const b = o.booked;
    if (b && b.scheduledAt && b.scheduledAt > t) {
      L.push('BEGIN:VEVENT', 'UID:sample-12@calendar.example', `DTSTART:${stamp(b.scheduledAt)}`, `DURATION:PT${Number(b.scheduledDurationMins) || 60}M`,
        `SUMMARY:${String(b.name || 'Booking').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, ' ')}`,
        `LOCATION:${String(b.address || '').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, ' ')}`, 'END:VEVENT');
    }
    L.push('END:VCALENDAR');
    // Folded at 75 characters, as a real file is.
    const fold = (line) => { const parts = []; let s = line; while (s.length > 75) { parts.push(s.slice(0, 75)); s = ` ${s.slice(75)}`; } parts.push(s); return parts.join('\r\n'); };
    return L.map(fold).join('\r\n') + '\r\n';
  }

  window.CalendarImport = {
    MAX_BYTES, MAX_EVENTS, AHEAD_DAYS, MAX_MINS, MAX_VISITS, FILE_VISITS, MATCH_WORDS, CLIENT_CHOICES, BOOKED_CHOICES,
    unfoldBytes, decode, isZip, notCalendar, readZip,
    parseLine, unescapeText, parseIcs, combine, resolveZone, instantOf, wallAt, parseWhen, durationMins, parseRule,
    occurrences, refFor, refOf, seriesOf, tidyDescription, emailsIn, fingerprint, hash, phoneKey, clientIndex, matchClient, guessService, personName,
    plan, newBatchId, isCalendarBatch, batchTime, jobFor, clientFor, batches, touched, undoPlan, sampleIcs,
  };
})();
