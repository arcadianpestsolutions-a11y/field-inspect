// Clients — who the work is for, as a record rather than four fields retyped
// onto every job.
//
// THE DISTINCTION THAT MAKES THIS WORK: A CLIENT IS NOT A PROPERTY.
// A client is who you talk to and who pays. A property is where the work
// happens. One client can have four properties, and one property can change
// hands and belong to a different client next year. So the job keeps the
// property address and the client keeps the contact details, and neither
// tries to be the other.
//
// THE JOB KEEPS ITS OWN COPY OF THE CLIENT'S DETAILS. THIS IS DELIBERATE.
// The tempting design is for a job to read the client's name and phone live
// from the client record, so one edit fixes everything. That would be wrong
// here: a finalised report is a compliance document, and the client details
// printed on it are part of what was signed. Reading them live means changing
// a phone number silently rewrites the client block on every report ever
// issued — the same failure report.js already documents for `static` fields
// rendering a schema default instead of the stored value.
//
// So `clientId` is a POINTER, used for finding, grouping and prefilling a new
// job. It never rewrites a job that already exists. Edit a client and
// yesterday's report still says what it said yesterday.
//
// Pure: records in, decisions out. No DOM, no database.
(() => {
  'use strict';

  // "0412 345 678", "0412345678" and "(04) 1234 5678" are one number. Digits
  // only is the sole reliable comparison. Mirrors DB._normalizePhone, and the
  // same expression is used by the SQL backfill in migration 029 so the app
  // and the database agree about who is the same person.
  // "+61 412 345 678" is the same number again (v157): the country code
  // becomes the 0 it stands for. Only ever widens a match, so the one-off
  // backfill in migration 029 is unaffected.
  const normalisePhone = (phone) => {
    const d = String(phone || '').replace(/\D/g, '');
    return /^61\d{9}$/.test(d) ? '0' + d.slice(2) : d;
  };
  const normaliseEmail = (email) => String(email || '').trim().toLowerCase();

  // Same person if EITHER the phone or the email matches. A returning client
  // often gives a different phone — a new number, or a partner booking this
  // time — while keeping the same email, or the other way round. Requiring
  // both to match would split one client into several.
  function isSameClient(a, b) {
    if (!a || !b) return false;
    const pa = normalisePhone(a.phone || a.clientPhone);
    const pb = normalisePhone(b.phone || b.clientPhone);
    const ea = normaliseEmail(a.email || a.clientEmail);
    const eb = normaliseEmail(b.email || b.clientEmail);
    if (pa && pb && pa === pb) return true;
    if (ea && eb && ea === eb) return true;
    return false;
  }

  // What to call them in a list. Falls back through what is actually known
  // rather than showing a blank row — an unnamed client with a phone number
  // is still findable by that number.
  function labelFor(client) {
    if (!client) return 'Client';
    const name = String(client.name || '').trim();
    if (name) return name;
    if (client.phone) return client.phone;
    if (client.email) return client.email;
    return 'Unnamed client';
  }

  // Which existing client a set of contact details belongs to, if any.
  // Returns null rather than guessing when nothing matches.
  function matchClient(clients, details) {
    if (!details) return null;
    const phone = normalisePhone(details.phone || details.clientPhone);
    const email = normaliseEmail(details.email || details.clientEmail);
    if (!phone && !email) return null;
    return (clients || []).find((c) => isSameClient(c, { phone, email })) || null;
  }

  // Everything known about one client, assembled from their jobs. The client
  // record holds contact details; the history is derived, the same way the
  // station register is derived from reports rather than kept in step by hand.
  function summarise(client, jobs) {
    const theirs = (jobs || []).filter((j) => j.clientId === client.id);
    // A client's properties are the distinct addresses across their jobs.
    // Deduplicated loosely, because "12 Smith St" and "12 Smith Street" are
    // one place and a list that shows both looks broken.
    const seen = new Map();
    // v218 (30-user test, B36): a booking still to come is not a visit. The
    // client card called a job booked for next Thursday the "last" visit, so
    // the office would tell a caller we were there on a day not yet come.
    // Each property now counts visits (done, or booked for a time already
    // gone) apart from bookings still to come, with the last of the one and
    // the next of the other.
    const now = Date.now();
    for (const job of theirs) {
      const addr = String(job.address || '').trim();
      if (!addr) continue;
      const key = addressKey(addr);
      if (!seen.has(key)) seen.set(key, { address: addr, jobs: 0, lastAt: 0, visits: 0, lastVisitAt: 0, bookings: 0, nextAt: 0, waiting: 0 });
      const entry = seen.get(key);
      entry.jobs++;
      const at = job.inspectionEndedAt || job.scheduledAt || job.createdAt || 0;
      if (at > entry.lastAt) { entry.lastAt = at; entry.address = addr; }
      const done = job.status === 'completed' || job.status === 'review' || !!job.inspectionEndedAt;
      if (!done && job.scheduledAt && job.scheduledAt > now) {
        entry.bookings++;
        if (!entry.nextAt || job.scheduledAt < entry.nextAt) entry.nextAt = job.scheduledAt;
      } else if (!done && !(typeof job.scheduledAt === 'number' && job.scheduledAt > 0)) {
        // v226 (CODEA-2): a job only added, never booked or done, is not a
        // visit. It was counted as one, dated the day it was added, so the
        // card said "1 visit · last 12 Dec" for a visit that never happened.
        entry.waiting++;
      } else {
        entry.visits++;
        if (at > entry.lastVisitAt) entry.lastVisitAt = at;
      }
    }
    const properties = Array.from(seen.values()).sort((a, b) => b.lastAt - a.lastAt);

    const dueNext = theirs
      .filter((j) => j.nextDueAt)
      .sort((a, b) => a.nextDueAt - b.nextDueAt)[0] || null;

    return {
      client,
      jobs: theirs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
      jobCount: theirs.length,
      properties,
      lastJobAt: theirs.reduce((max, j) => Math.max(max, j.inspectionEndedAt || j.createdAt || 0), 0),
      nextDueAt: dueNext ? dueNext.nextDueAt : null,
    };
  }

  // The fields a new job inherits when a client is chosen. Only the contact
  // details: the property address is the job's own, because this client may
  // have four of them and the one being booked is not knowable from here.
  function jobDefaultsFrom(client) {
    return {
      name: client.name || '',
      clientPhone: client.phone || '',
      clientEmail: client.email || '',
      clientId: client.id,
    };
  }

  // v214: what sort of contact a client is (migration 061, contact_type).
  // Set by hand on the client, or from a contact import. Blank is "not set".
  const CONTACT_TYPES = [
    { key: 'owner', label: 'Owner' },
    { key: 'agent', label: 'Agent / property manager' },
    { key: 'builder', label: 'Builder' },
    { key: 'strata', label: 'Strata' },
    { key: 'business', label: 'Business' },
    { key: 'other', label: 'Other' },
  ];
  const contactTypeLabel = (key) => ((CONTACT_TYPES.find((t) => t.key === key) || {}).label || '');

  // v214: jobs grouped by client once, for a list of thousands of clients:
  // summarise() above looks through every job for each client.
  function jobsByClient(jobs) {
    const by = new Map();
    for (const j of jobs || []) {
      if (!j || !j.clientId) continue;
      const list = by.get(j.clientId);
      if (list) list.push(j); else by.set(j.clientId, [j]);
    }
    return by;
  }

  // ---------- Locations (v227, migration 072) ----------
  // Tal, 13 Dec 2026: "make sure that each client has a allowance for
  // multiple locations". client.address stays the main / postal address;
  // client.sites is the list of other places saved for the client (an
  // agent's rentals, a strata manager's buildings), each
  // { id, address, label, notes, addedAt, importBatch }. A job still keeps
  // its own address: a location is something to pick from, never a pointer
  // a job reads live (the same reason a job copies the client's details).

  // The loose address key summarise() has always used, so "12 Smith St" and
  // "12 Smith Street" are one place everywhere. An address that is only a
  // street word ("St") keeps its letters rather than becoming "" and so
  // matching every other such address.
  //
  // v227 (review R1-3, R2-4): the key now decides whether a location is
  // saved, not only how visits are grouped, so it must never make two real
  // places one. It used to delete the street type and every separator, so
  // "12 Smith St" was "12 Smith Rd" and "1/23 King St" was "12/3 King St".
  // Street types are now written one way (street -> st) and kept, the words
  // are kept apart, and the state and country are left out (techs often
  // type "Campbelltown 2560" with no NSW), the same rule the contact import
  // has used since v214. Letters of every alphabet count (v226 BREAK-1).
  const STREET_WORDS = {
    street: 'st', road: 'rd', avenue: 'ave', av: 'ave', crescent: 'cres', cr: 'cres', place: 'pl', drive: 'dr',
    court: 'ct', close: 'cl', parade: 'pde', highway: 'hwy', lane: 'ln', terrace: 'tce', boulevard: 'bvd', blvd: 'bvd',
    circuit: 'cct', way: 'wy', grove: 'gr', square: 'sq', esplanade: 'esp', parkway: 'pwy',
  };
  const STATE_WORDS = /\b(nsw|vic|qld|sa|wa|tas|act|nt|new south wales|victoria|queensland|australia)\b/g;
  const noMarks = (s) => { try { return s.normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC'); } catch (e) { return s; } };
  function addressKey(address) {
    const lower = noMarks(String(address || '').trim().toLowerCase());
    if (!lower) return '';
    const key = lower.replace(STATE_WORDS, ' ').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean)
      .map((w) => STREET_WORDS[w] || w).join(' ');
    return key || lower.replace(/\s+/g, ' ');
  }
  const sameAddress = (a, b) => { const ka = addressKey(a); return !!ka && ka === addressKey(b); };

  // v227: the caps, said once. 500 a client is far past any real agent's
  // book and keeps one client's row well inside the database's check (072).
  const SITE_LIMITS = { max: 500, address: 300, label: 80, notes: 500 };
  const clip = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  // Notes keep their line breaks (access notes are often a short list).
  const clipNotes = (v, n) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim().slice(0, n);
  let siteSeq = 0;
  const newSiteId = () => `site-${Date.now().toString(36)}-${(siteSeq++).toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  // One saved location, tidied. null when it has no address: a location is
  // a place, and a label with nowhere attached is nothing to pick.
  function cleanSite(s) {
    if (!s || typeof s !== 'object') return null;
    const address = clip(s.address, SITE_LIMITS.address);
    if (!address) return null;
    const out = {
      // One with no id (written by hand) gets one made from its address, so
      // the same location has the same id every time it is read.
      id: clip(s.id, 80) || `site-a-${addressKey(address).replace(/\s+/g, '-').slice(0, 60)}`,
      address,
      label: clip(s.label, SITE_LIMITS.label),
      notes: clipNotes(s.notes, SITE_LIMITS.notes),
      addedAt: typeof s.addedAt === 'number' && Number.isFinite(s.addedAt) ? Math.round(s.addedAt) : 0,
    };
    if (s.importBatch) out.importBatch = clip(s.importBatch, 60);
    // v227 (review R1-1): the file row this location came from (an import's
    // own id, or its row fingerprint), so the same file chosen again knows
    // the row is already this client and adds nobody twice. Kept when the
    // location is edited: it says where it came from, not who may undo it.
    if (s.importRef) out.importRef = clip(s.importRef, 130);
    return out;
  }

  // A client's saved locations, tidied: no blanks, one of each address (the
  // first kept), no more than the cap. Never throws on a hand-edited value.
  function cleanSites(list) {
    const out = [];
    const keys = new Set();
    for (const s of Array.isArray(list) ? list : []) {
      const c = cleanSite(s);
      if (!c) continue;
      const k = addressKey(c.address);
      if (keys.has(k)) continue;
      keys.add(k);
      out.push(c);
      if (out.length >= SITE_LIMITS.max) break;
    }
    return out;
  }
  const sitesOf = (client) => cleanSites(client && client.sites);

  // Whether this address is already one of the client's: the main address
  // or a saved location (job-only addresses are not "saved").
  function hasLocation(client, address) {
    if (!client || !addressKey(address)) return false;
    if (sameAddress(client.address, address)) return true;
    return sitesOf(client).some((s) => sameAddress(s.address, address));
  }

  // Add a location. Pure: returns { client, site, added, reason } with a NEW
  // client object (the caller saves it); the one passed in is not changed.
  // reason when nothing was added: 'empty' (no address), 'main' (it is the
  // main address), 'duplicate' (already saved; site is that one), 'full'.
  // opts: { now, id } for the suite.
  function addSite(client, details, opts) {
    const o = opts || {};
    const d = details || {};
    const base = client || {};
    const sites = sitesOf(base);
    const address = clip(d.address, SITE_LIMITS.address);
    if (!address) return { client: base, site: null, added: false, reason: 'empty' };
    if (sameAddress(base.address, address)) return { client: base, site: null, added: false, reason: 'main' };
    const already = sites.find((s) => sameAddress(s.address, address));
    if (already) return { client: base, site: already, added: false, reason: 'duplicate' };
    if (sites.length >= SITE_LIMITS.max) return { client: base, site: null, added: false, reason: 'full' };
    const site = cleanSite({
      id: o.id || newSiteId(),
      address,
      label: d.label,
      notes: d.notes,
      addedAt: typeof o.now === 'number' ? o.now : Date.now(),
      importBatch: d.importBatch,
      importRef: d.importRef,
    });
    return { client: { ...base, sites: sites.concat([site]) }, site, added: true, reason: '' };
  }

  // Change a saved location's address, label or notes. Pure, as addSite.
  // reason: 'missing' (no such location), 'empty', 'main', 'duplicate'
  // (another saved location has that address).
  function updateSite(client, id, patch) {
    const base = client || {};
    const sites = sitesOf(base);
    const i = sites.findIndex((s) => s.id === id);
    if (i < 0) return { client: base, site: null, ok: false, reason: 'missing' };
    const p = patch || {};
    const address = p.address !== undefined ? clip(p.address, SITE_LIMITS.address) : sites[i].address;
    if (!address) return { client: base, site: sites[i], ok: false, reason: 'empty' };
    if (sameAddress(base.address, address)) return { client: base, site: sites[i], ok: false, reason: 'main' };
    if (sites.some((s, j) => j !== i && sameAddress(s.address, address))) {
      return { client: base, site: sites[i], ok: false, reason: 'duplicate' };
    }
    const site = cleanSite({
      ...sites[i],
      address,
      label: p.label !== undefined ? p.label : sites[i].label,
      notes: p.notes !== undefined ? p.notes : sites[i].notes,
    });
    // v227 (review R1-6, R2-3): a location the office has changed by hand
    // is theirs now, not the import's. "Undo this import" took an edited
    // one away with its gate code and key-holder notes; dropping the import
    // tag on a real change keeps it.
    if (site.importBatch && (site.address !== sites[i].address || site.label !== sites[i].label || site.notes !== sites[i].notes)) {
      delete site.importBatch;
    }
    const next = sites.slice();
    next[i] = site;
    return { client: { ...base, sites: next }, site, ok: true, reason: '' };
  }

  // Take a location off the saved list. Jobs at that address are not
  // touched (they keep their own address), so it still shows as a place
  // visited. Pure: { client, removed }.
  function removeSite(client, id) {
    const base = client || {};
    const sites = sitesOf(base);
    const next = sites.filter((s) => s.id !== id);
    if (next.length === sites.length) return { client: base, removed: null };
    return { client: { ...base, sites: next }, removed: sites.find((s) => s.id === id) };
  }

  // "Undo this import": the locations that import added, and nothing else.
  // Pure: { client, removed: [sites] }.
  function removeSitesFromBatch(client, batch) {
    const base = client || {};
    const sites = sitesOf(base);
    if (!batch) return { client: base, removed: [] };
    const removed = sites.filter((s) => s.importBatch === batch);
    if (!removed.length) return { client: base, removed };
    return { client: { ...base, sites: sites.filter((s) => s.importBatch !== batch) }, removed };
  }

  // Every place known for a client, once each: the main address first, then
  // the saved locations in the order they were added, then addresses only
  // seen on jobs (latest first). Each carries where it came from (source:
  // 'main' | 'site' | 'job'), whether it is saved, and the visit counts
  // summarise() works out, so the card and a booking picker read one list.
  // v228: `properties` is summarise()'s list when the caller has it already
  // (the client list, drawing thousands of rows), so the jobs are not gone
  // through twice.
  function locationsOf(client, jobs, properties) {
    if (!client) return [];
    const props = Array.isArray(properties) ? properties : summarise(client, jobs || []).properties;
    const byKey = new Map(props.map((p) => [addressKey(p.address), p]));
    const used = new Set();
    const counts = (key) => {
      const p = byKey.get(key);
      if (p) used.add(key);
      return {
        jobs: p ? p.jobs : 0,
        visits: p ? p.visits : 0,
        lastVisitAt: p ? p.lastVisitAt : 0,
        bookings: p ? p.bookings : 0,
        nextAt: p ? p.nextAt : 0,
        waiting: p ? p.waiting : 0,
        lastAt: p ? p.lastAt : 0,
      };
    };
    const out = [];
    const seen = new Set();
    const main = clip(client.address, SITE_LIMITS.address);
    if (main) {
      const key = addressKey(main);
      seen.add(key);
      out.push({ key, address: main, label: '', notes: '', siteId: '', source: 'main', isMain: true, saved: true, ...counts(key) });
    }
    for (const s of sitesOf(client)) {
      const key = addressKey(s.address);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key, address: s.address, label: s.label, notes: s.notes, siteId: s.id, importBatch: s.importBatch || '',
        source: 'site', isMain: false, saved: true, ...counts(key),
      });
    }
    for (const p of props) {
      const key = addressKey(p.address);
      if (seen.has(key) || used.has(key)) continue;
      seen.add(key);
      out.push({ key, address: p.address, label: '', notes: '', siteId: '', source: 'job', isMain: false, saved: false, ...counts(key) });
    }
    return out;
  }

  window.Clients = {
    normalisePhone,
    normaliseEmail,
    isSameClient,
    labelFor,
    matchClient,
    summarise,
    jobDefaultsFrom,
    CONTACT_TYPES,
    contactTypeLabel,
    jobsByClient,
    // v227: locations.
    SITE_LIMITS,
    addressKey,
    sameAddress,
    cleanSite,
    cleanSites,
    sitesOf,
    hasLocation,
    addSite,
    updateSite,
    removeSite,
    removeSitesFromBatch,
    locationsOf,
  };
})();
