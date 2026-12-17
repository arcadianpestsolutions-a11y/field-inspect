// ---------------------------------------------------------------------------
// builds.js - a builder's new builds, stage by stage (v239).
//
// WHY. Tal's list, item 2.6: "Builder jobs board: each new build's stages
// (pre-slab, post-slab, certificate, renewals)". Builder work comes back
// again and again: every house a builder puts up needs a pre-slab treatment
// (AS 3660.1 Part A) before the pour, a post-slab one (Part B, the
// perimeter) once it is built, the Certificate of Installation, the durable
// notice, and then its inspections. The office needs to see, for each
// build, what is done, what is booked and what to book next.
//
// NO NEW DATA. A build is not a new kind of record. It is worked out from
// what Scope already keeps, so nothing is typed twice and there is no
// second client or job system:
//   - a builder is a client whose Contact type is Builder (v214, 061);
//   - a build is one of that builder's saved locations (v227, clients.sites,
//     072), its label the lot ("Lot 112"), or an address where one of the
//     builder's jobs is an installation (a Certificate of Installation job);
//   - each stage is read from the jobs at that address (any client: the
//     owner who moves in books the inspections) and their reports.
//     v239 review (R1-1): only the jobs of THIS build. A knock-down rebuild
//     is the same address as the old house, whose installation and signed
//     certificate made a brand-new build "Handed over". A job counts once
//     it is no older than a year before the build began (the location was
//     saved, or the builder's first installation job there); an
//     installation for someone else, saying no stage, done before the
//     builder's first, never fills a stage.
//   - (R1-2) two lots at one street number (a duplex, a split block) are
//     two builds: the lot is part of the place ("Lot 1, 5 Smith St", or the
//     location's label). A job typed without its lot goes to the one build
//     there, or, when there are two, to the lot its notes name (booking
//     from the board writes it there); otherwise to neither.
//   - (R1-5) a place two builders both have saved is one build, under the
//     builder whose installation job there is the latest (booking the next
//     stage fills in that builder).
// Nothing is stored here and nothing here reaches the server, so the walls
// the jobs, reports and clients already have are the only walls: one
// business never sees another's, because this device only holds its own.
//
// HOW EACH STAGE IS WORKED OUT, at one address (the loose address key
// clients.js uses, so "Cres" and "Crescent" are one place; a leading
// "Lot 12" is left out when a street number follows it, and so is the
// postcode):
//   Pre-slab / Post-slab  the installation jobs there (form: Certificate of
//       Installation). Which stage a job is for: its service name or its
//       notes ("New build: pre-slab (Part A)" is written there when it is
//       booked from the board), else what its signed certificate covered
//       (under the slab, or the external perimeter), else the order they
//       were done in. Done (finished, or signed), booked (a time), or made
//       with no time (a cancelled booking keeps the job). A deleted job is
//       simply gone.
//   Certificate  the post-slab job's certificate, signed.
//   Durable notice  "Durable notice fixed? Yes" on a signed certificate
//       there, with where it was fixed.
//   Next inspection  once the certificate is signed: an inspection booked
//       there since, else the date it is due (the job's next-due date the
//       reminders already use, else the certificate's own). (R1-4) A due
//       date an inspection done since has met (up to six weeks early) is
//       not overdue: "Last done ..., no next date set".
//
// WHO. The owner and the office (admin). A technician is not shown the
// board (they see their own jobs, as today); list() given `me` keeps only
// that person's jobs, as a second wall. A subcontractor: nothing.
//
// NOTHING IS SENT. Booking a stage opens New Job filled in; the person
// saves it, and any booking message is the one New Job already asks about.
//
// EXPOSES  window.Builds = { STAGES, buildKey, isBuilder, docOf, stageHint,
//          jobState, list, jobsToRead, bookingFor, stageNote, places, lotOf }
// DEPENDS  Clients (clients.js); Services (services.js) for bookingFor.
// TESTS    tests/run-tests.js "(v239 builder board ...)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const DAY = 86400000;
  const CERT = 'termite_certificate';

  const STAGES = Object.freeze([
    Object.freeze({ key: 'pre', label: 'Pre-slab (Part A)', short: 'pre-slab', book: 'Book pre-slab' }),
    Object.freeze({ key: 'post', label: 'Post-slab (Part B)', short: 'post-slab', book: 'Book post-slab' }),
    Object.freeze({ key: 'cert', label: 'Certificate' }),
    Object.freeze({ key: 'notice', label: 'Durable notice' }),
    Object.freeze({ key: 'inspect', label: 'Next inspection', book: 'Book the inspection' }),
  ]);

  const lower = (s) => String(s || '').trim().toLowerCase();
  const C = () => window.Clients;

  // The address key for a build: clients.js's, with a leading "Lot 112"
  // left out when a street number follows it ("Lot 112, 5 Banksia Cres" is
  // "5 Banksia Cres"). Kept when no street number follows: "Lot 112 Banksia
  // Cres" and "Lot 113 Banksia Cres" are two places.
  // The postcode at the end is left out too: a job typed on site often has
  // none ("7 Grevillea St, Oran Park"), and the number, street and suburb
  // already say which place it is.
  function buildKey(address) {
    const key = C() && C().addressKey ? C().addressKey(address) : lower(address).replace(/\s+/g, ' ');
    if (!key) return '';
    let words = key.split(' ');
    if (words[0] === 'lot' && words.length > 3 && /^\d/.test(words[2])) words = words.slice(2);
    if (words.length > 3 && /^\d{4}$/.test(words[words.length - 1])) words = words.slice(0, -1);
    return words.join(' ');
  }

  // v239 review (R1-2): the lot a place is, "112" or "7a". A saved
  // location's: at the start of its address, else in its label. A job's:
  // at the start of its address (its notes are read only to tell two lots
  // at one street number apart).
  const LOT_AT_START = /^\s*lot\s*(\d+[a-z]?)\b/i;
  const LOT_ANY = /\blot\s*(\d+[a-z]?)\b/i;
  const lotFrom = (re, text) => { const m = re.exec(String(text || '')); return m ? m[1].toLowerCase() : ''; };
  const lotOf = (address, label) => lotFrom(LOT_AT_START, address) || lotFrom(LOT_ANY, label);

  // When a job was made or booked (the earliest), and the last thing that
  // happened to it.
  const pos = (n) => (typeof n === 'number' && n > 0 ? n : 0);
  function firstAt(job) {
    const t = [job.createdAt, job.scheduledAt].map(pos).filter(Boolean);
    return t.length ? Math.min(...t) : 0;
  }
  function lastAt(job, report) {
    return Math.max(pos(job.createdAt), pos(job.scheduledAt), pos(job.inspectionStartedAt), pos(job.inspectionEndedAt), pos(report && report.finalizedAt));
  }
  // R1-1: how long before the build began a job there still counts (the
  // office often saves the build after the pre-slab is booked).
  const BEFORE = 365 * DAY;
  // R1-4: how early an inspection may be done and still meet its due date.
  const EARLY = 42 * DAY;

  const isBuilder = (client) => !!client && client.contactType === 'builder' && !client.archivedAt;

  // The form a job is for: its report's, else what it was booked as.
  function docOf(job, report) {
    let d = (report && report.documentType) || (job && job.preferredDocumentType) || '';
    if (d === 'termite_service_record') d = 'termite_monitoring';
    if (!d) d = job && job.jobType === 'pest_treatment' ? 'general_pest' : 'timber_pest_inspection';
    return d;
  }
  const signedCert = (report) => !!(report && report.finalizedAt && report.documentType === CERT);

  // Which stage a job says it is for. Both or neither: '' (not said).
  const PRE = /\bpre[\s-]?slab\b|\bpart\s*a\b/i;
  const POST = /\bpost[\s-]?slab\b|\bpart\s*b\b/i;
  function hintIn(text) {
    const t = String(text || '');
    const pre = PRE.test(t);
    const post = POST.test(t);
    if (pre && !post) return 'pre';
    if (post && !pre) return 'post';
    return '';
  }
  // What a signed (or filled in) certificate says it covered.
  function hintFromCertificate(report) {
    const inst = report && report.sections && report.sections.installation;
    const areas = inst && Array.isArray(inst.areasTreated) ? inst.areasTreated : [];
    const under = areas.some((a) => a === 'Full under-slab' || a === 'Slab penetrations' || a === 'Construction joints');
    const perimeter = areas.includes('External perimeter');
    if (under && !perimeter) return 'pre';
    if (perimeter && !under) return 'post';
    return '';
  }
  function stageHint(job, report) {
    if (!job) return '';
    return hintIn(job.serviceName) || hintIn(job.notes) || hintFromCertificate(report);
  }

  // The note New Job is filled in with when a stage is booked from the
  // board. It is what tells the board (and the technician) which stage the
  // job is for.
  function stageNote(stageKey, label) {
    const lot = String(label || '').trim();
    const end = lot ? ` ${lot.replace(/[.\s]+$/, '')}.` : '';
    if (stageKey === 'pre') return `New build: pre-slab (Part A).${end}`;
    if (stageKey === 'post') return `New build: post-slab (Part B).${end}`;
    return `New build, handed over: next inspection.${end}`;
  }

  function startOfDay(ms) {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  // Done, booked (or started), or made with no time.
  function jobState(job, report, now) {
    const at = (n) => (typeof n === 'number' && n > 0 ? n : 0);
    const done = job.status === 'completed' || job.status === 'review' || !!at(job.inspectionEndedAt) || !!(report && report.finalizedAt);
    if (done) {
      return { state: 'done', at: at(job.inspectionEndedAt) || at(report && report.finalizedAt) || at(job.scheduledAt) || at(job.createdAt), signed: signedCert(report) };
    }
    if (at(job.inspectionStartedAt)) return { state: 'booked', at: at(job.inspectionStartedAt), started: true };
    if (at(job.scheduledAt)) {
      return { state: 'booked', at: job.scheduledAt, late: job.scheduledAt < startOfDay(now || Date.now()) };
    }
    return { state: 'waiting', at: at(job.createdAt) };
  }

  const RANK = { done: 3, booked: 2, waiting: 1 };
  // The one job that stands for a stage: done (signed first, then the
  // latest), else booked (the soonest), else made with no time (the latest).
  function pick(list) {
    if (!list.length) return null;
    return list.slice().sort((a, b) => {
      const r = (RANK[b.state] + (b.signed ? 0.5 : 0)) - (RANK[a.state] + (a.signed ? 0.5 : 0));
      if (r) return r;
      if (a.state === 'booked') return a.at - b.at;
      return b.at - a.at;
    })[0];
  }

  // A date the reports keep as "2027-03-14", as a time on that day.
  function dayMs(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return 0;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 9, 0, 0, 0);
    return Number.isFinite(d.getTime()) ? d.getTime() : 0;
  }

  // One build: its stages, from the jobs at its address.
  function buildFrom(place, jobsHere, reports, now) {
    const rep = (j) => (reports && reports.get ? reports.get(j.id) : null) || null;
    const all = jobsHere.map((job) => {
      const report = rep(job);
      return { job, report, doc: docOf(job, report), ...jobState(job, report, now) };
    });
    const installs = all.filter((x) => x.doc === CERT)
      .map((x) => ({ ...x, hint: stageHint(x.job, x.report) }))
      .sort((a, b) => (a.state === 'waiting' ? a.job.createdAt || 0 : a.at) - (b.state === 'waiting' ? b.job.createdAt || 0 : b.at));
    const slots = { pre: [], post: [] };
    for (const x of installs) if (x.hint) slots[x.hint].push(x);
    const active = (list) => list.some((x) => x.state !== 'waiting');
    // Not said which: the first done or booked one is the pre-slab, the
    // next the post-slab. One made with no time goes to the first stage
    // not done yet.
    for (const x of installs) {
      if (x.hint || x.state === 'waiting') continue;
      (active(slots.pre) ? slots.post : slots.pre).push(x);
    }
    for (const x of installs) {
      if (x.hint || x.state !== 'waiting') continue;
      (slots.pre.some((y) => y.state === 'done') ? slots.post : slots.pre).push(x);
    }
    const work = (key) => {
      const p = pick(slots[key]);
      if (!p) return { key, state: 'none', job: null };
      return { key, state: p.state, job: p.job, at: p.at, late: !!p.late, started: !!p.started, signed: !!p.signed, report: p.report };
    };
    const pre = work('pre');
    const post = work('post');
    if (pre.state === 'none' && post.state === 'none') pre.state = 'next';
    else if (post.state === 'none' && pre.state === 'done') post.state = 'next';

    // The certificate: the post-slab job's, signed.
    let cert;
    if (post.job && post.signed) cert = { key: 'cert', state: 'done', job: post.job, at: post.report.finalizedAt };
    else if (post.job && post.state === 'done') cert = { key: 'cert', state: 'todo', job: post.job };
    else cert = { key: 'cert', state: 'later', job: null };

    // The durable notice: fixed, on any certificate signed there.
    const signed = all.filter((x) => signedCert(x.report)).sort((a, b) => b.report.finalizedAt - a.report.finalizedAt);
    const fixed = signed.find((x) => ((x.report.sections || {}).durableNotice || {}).noticeInstalled === 'Yes');
    let notice;
    if (fixed) {
      const where = String(((fixed.report.sections || {}).durableNotice || {}).noticeLocation || '').trim();
      notice = { key: 'notice', state: 'done', job: fixed.job, at: fixed.report.finalizedAt, where };
    } else if (cert.state === 'done') {
      notice = { key: 'notice', state: 'todo', job: post.job };
    } else {
      notice = { key: 'notice', state: 'later', job: null };
    }

    // The inspections, once the certificate is signed.
    let inspect = { key: 'inspect', state: 'later', job: null };
    if (cert.state === 'done') {
      const since = cert.at - DAY;
      const visits = all.filter((x) => (x.doc === 'timber_pest_inspection' || x.doc === 'termite_monitoring')
        && ((x.job.createdAt || 0) >= since || (x.job.scheduledAt || 0) >= since));
      const booked = pick(visits.filter((x) => x.state === 'booked'));
      const waiting = pick(visits.filter((x) => x.state === 'waiting'));
      const lastDone = pick(visits.filter((x) => x.state === 'done'));
      // The due date the reminders use: the latest finished job's there.
      const holders = all.filter((x) => typeof x.job.nextDueAt === 'number' && x.job.nextDueAt > 0)
        .sort((a, b) => (b.state === 'done' ? b.at : 0) - (a.state === 'done' ? a.at : 0));
      let dueAt = holders.length ? holders[0].job.nextDueAt : 0;
      if (!dueAt) {
        const warranty = ((post.report || {}).sections || {}).warranty || {};
        dueAt = dayMs(warranty.nextInspectionDue);
      }
      // R1-4: an inspection done since has met it (finished with no new
      // date on its job): not overdue, no date set.
      if (dueAt && lastDone && lastDone.at >= dueAt - EARLY) dueAt = 0;
      if (booked) inspect = { key: 'inspect', state: 'booked', job: booked.job, at: booked.at, late: !!booked.late, started: !!booked.started };
      else if (waiting) inspect = { key: 'inspect', state: 'waiting', job: waiting.job, at: waiting.at, dueAt };
      else inspect = { key: 'inspect', state: dueAt ? 'due' : 'none', job: null, dueAt, overdue: !!dueAt && dueAt < startOfDay(now) };
      if (lastDone) { inspect.lastJob = lastDone.job; inspect.lastAt = lastDone.at; }
    }

    const finished = cert.state === 'done' && notice.state === 'done';
    const needsAction = pre.state === 'next' || post.state === 'next' || pre.late || post.late
      || cert.state === 'todo' || notice.state === 'todo' || !!inspect.overdue || !!inspect.late;
    return {
      key: place.key,
      builderId: place.builderId,
      builderName: place.builderName,
      address: place.address,
      label: place.label || '',
      lot: place.lot || '',
      siteId: place.siteId || '',
      source: place.source,
      stages: { pre, post, cert, notice, inspect },
      jobCount: jobsHere.length,
      finished,
      needsAction,
    };
  }

  // The places that are builds: each builder's saved locations, and the
  // addresses of the builder's own jobs (kept only where one of the jobs
  // there is an installation). Each once, by its address and lot.
  // v239 review: worked out together with which jobs are at which place
  // (R1-2: two lots at one street number), and whose place it is (R1-5).
  // Returns { places, at: Map(place -> jobs there) }.
  function resolve(clients, jobs, reports) {
    const rep = (j) => (reports && reports.get ? reports.get(j.id) : null) || null;
    const builders = (clients || []).filter(isBuilder)
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const order = new Map(builders.map((c, i) => [c.id, i]));
    const names = new Map(builders.map((c) => [c.id, (C() && C().labelFor ? C().labelFor(c) : c.name) || 'Builder']));
    const all = [];
    const byBase = new Map();
    const add = (p) => {
      all.push(p);
      if (byBase.has(p.base)) byBase.get(p.base).push(p); else byBase.set(p.base, [p]);
      return p;
    };
    const claim = (p, id) => { if (!p.builderIds.includes(id)) p.builderIds.push(id); };
    // Saved locations: one place for each address and lot, whoever saved it.
    for (const c of builders) {
      for (const s of (C() && C().sitesOf ? C().sitesOf(c) : [])) {
        const base = buildKey(s.address);
        if (!base) continue;
        const lot = lotOf(s.address, s.label);
        let p = (byBase.get(base) || []).find((x) => x.lot === lot);
        if (!p) p = add({ base, lot, sites: [], builderIds: [], job: null, source: 'site' });
        p.sites.push({ builderId: c.id, site: s });
        claim(p, c.id);
      }
    }
    // The place a job is at: the one there; with two lots there, the lot
    // its address (or else its notes) names; none when it cannot be told.
    const match = (job) => {
      const base = buildKey(job.address);
      const here = base ? byBase.get(base) : null;
      if (!here) return null;
      const own = lotFrom(LOT_AT_START, job.address);
      const lotless = here.filter((p) => !p.lot);
      if (own) return here.find((p) => p.lot === own) || (lotless.length === 1 ? lotless[0] : null);
      if (here.length === 1) return here[0];
      const said = lotFrom(LOT_ANY, job.notes);
      return said ? here.find((p) => p.lot === said) || null : null;
    };
    // The addresses of the builders' own jobs that are no saved place.
    const sorted = (jobs || []).filter((j) => j && j.id && j.address)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    for (const c of builders) {
      for (const j of sorted) {
        if (j.clientId !== c.id) continue;
        let p = match(j);
        if (!p) {
          const base = buildKey(j.address);
          const lot = lotFrom(LOT_AT_START, j.address);
          // At a street number with two lots, a job naming neither is not
          // a third place: it is left out, not guessed.
          if (!base || (byBase.has(base) && !lot)) continue;
          p = add({ base, lot, sites: [], builderIds: [], job: j, source: 'job' });
        }
        claim(p, c.id);
      }
    }
    const at = new Map(all.map((p) => [p, []]));
    for (const j of sorted) {
      const p = match(j);
      if (p) at.get(p).push(j);
    }
    const out = [];
    for (const p of all) {
      // Whose: the builder whose installation job there is the latest,
      // else the first by name.
      p.builderIds.sort((a, b) => order.get(a) - order.get(b));
      let owner = p.builderIds[0];
      let best = -1;
      for (const j of at.get(p)) {
        if (!p.builderIds.includes(j.clientId) || docOf(j, rep(j)) !== CERT) continue;
        const t = lastAt(j, rep(j));
        if (t > best) { best = t; owner = j.clientId; }
      }
      // Its key: the address, with the lot when another lot shares it.
      const shared = byBase.get(p.base).length > 1;
      const key = shared && p.lot && !p.base.startsWith('lot ') ? `lot ${p.lot} ${p.base}` : p.base;
      const mine = p.sites.find((s) => s.builderId === owner) || p.sites[0];
      const added = p.sites.map((s) => pos(s.site.addedAt)).filter(Boolean);
      out.push({
        key,
        lot: p.lot,
        builderId: owner,
        builderIds: p.builderIds.slice(),
        builderName: names.get(owner) || 'Builder',
        address: mine ? mine.site.address : String(p.job.address).trim(),
        label: mine ? mine.site.label : '',
        siteId: mine ? mine.site.id : '',
        addedAt: added.length ? Math.min(...added) : 0,
        source: p.source,
        jobs: at.get(p),
      });
    }
    // Grouped by builder, in name order; saved places before job ones.
    out.sort((a, b) => (order.get(a.builderId) - order.get(b.builderId)) || ((a.source === 'site' ? 0 : 1) - (b.source === 'site' ? 0 : 1)));
    return out;
  }
  function places(clients, jobs, opts) {
    const o = opts || {};
    return resolve(clients, jobs, o.reports).filter((p) => !o.builderId || p.builderId === o.builderId)
      .map((p) => { const { jobs: _j, ...rest } = p; return rest; });
  }

  // The jobs whose reports list() needs: every job at an address where a
  // builder has a place (every builder's: whose place it is depends on
  // the installation jobs there).
  function jobsToRead(clients, jobs) {
    const bases = new Set();
    for (const c of (clients || []).filter(isBuilder)) {
      for (const s of (C() && C().sitesOf ? C().sitesOf(c) : [])) bases.add(buildKey(s.address));
      for (const j of jobs || []) if (j && j.clientId === c.id) bases.add(buildKey(j.address));
    }
    bases.delete('');
    return (jobs || []).filter((j) => j && j.id && bases.has(buildKey(j.address))).map((j) => j.id);
  }

  // R1-1: the jobs at a place that belong to this build, not to an older
  // house at the same address.
  function sinceBegan(place, here, reports) {
    const rep = (j) => (reports && reports.get ? reports.get(j.id) : null) || null;
    const ours = here.filter((j) => place.builderIds.includes(j.clientId) && docOf(j, rep(j)) === CERT)
      .map(firstAt).filter(Boolean);
    const firstOurs = ours.length ? Math.min(...ours) : 0;
    const began = [place.addedAt, firstOurs].filter(Boolean);
    if (!began.length) return here;
    const start = Math.min(...began) - BEFORE;
    return here.filter((j) => {
      const r = rep(j);
      if (lastAt(j, r) < start) return false;
      // Someone else's installation saying no stage, done before the
      // builder's first there: the old house's, not a stage of this build.
      if (firstOurs && !place.builderIds.includes(j.clientId) && docOf(j, r) === CERT
        && !stageHint(j, r) && lastAt(j, r) < firstOurs) return false;
      return true;
    });
  }

  // Every build, open ones first. reports: a Map of jobId -> report (only
  // the jobs jobsToRead() names are needed). opts: { now, builderId, me }.
  // `me` (a technician's email): only their jobs count, and only builds
  // with one of their jobs are listed.
  function list(clients, jobs, reports, opts) {
    const o = opts || {};
    const now = typeof o.now === 'number' ? o.now : Date.now();
    const me = lower(o.me);
    const mine = (j) => !me || lower(j.assignedTo) === me;
    const out = [];
    for (const place of resolve(clients, jobs, reports)) {
      if (o.builderId && place.builderId !== o.builderId) continue;
      let here = place.jobs.filter(mine);
      if (me && !here.length) continue;
      // An address of the builder's with no installation job is not a build
      // (their office, a pest spray at their display home).
      if (place.source === 'job' && !here.some((j) => docOf(j, reports && reports.get ? reports.get(j.id) : null) === CERT)) continue;
      here = sinceBegan(place, here, reports);
      if (me && !here.length) continue;
      out.push(buildFrom(place, here, reports, now));
    }
    return out;
  }

  // What New Job is filled in with to book a stage: the builder, the place,
  // the service, and the note that says which stage. For the inspection,
  // the place only: the owner who has moved in books it, not the builder.
  function bookingFor(build, stageKey, client) {
    if (!build || !['pre', 'post', 'inspect'].includes(stageKey)) return null;
    const S = window.Services;
    const pickService = (ids, doc) => {
      if (!S || !S.get) return null;
      for (const id of ids) {
        const s = S.get(id);
        if (s && !s.hidden && s.documentType === doc) return s;
      }
      const any = S.list ? S.list().find((s) => s.documentType === doc) : null;
      return any || null;
    };
    const inspect = stageKey === 'inspect';
    const doc = inspect ? 'timber_pest_inspection' : CERT;
    const service = inspect
      ? pickService(['termite-renewal', 'termite-inspection'], doc)
      : pickService(['new-construction-certificate', 'termite-installation'], doc);
    return {
      stage: stageKey,
      buildKey: build.key,
      address: build.address,
      name: inspect ? '' : ((client && client.name) || build.builderName || ''),
      phone: inspect ? '' : ((client && client.phone) || ''),
      email: inspect ? '' : ((client && client.email) || ''),
      clientId: inspect ? null : (build.builderId || null),
      serviceId: service ? service.id : '',
      jobType: 'termite',
      documentType: doc,
      notes: stageNote(stageKey, build.label),
    };
  }

  window.Builds = { STAGES, buildKey, isBuilder, docOf, stageHint, jobState, list, jobsToRead, bookingFor, stageNote, places, lotOf };
})();
