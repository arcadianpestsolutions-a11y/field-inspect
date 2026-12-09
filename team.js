// ---------------------------------------------------------------------------
// team.js - who does the jobs (v213, "diary for a team").
//
// PURPOSE   One place that answers "who are this business's technicians?"
//           for the diary's columns, its person chips and its clash checks,
//           and one path for giving a job to someone, so the job's own
//           "who is doing it" picker and a drag between diary columns do
//           exactly the same thing (the same question, the same save, the
//           same alert queued, v200 / v211).
// EXPOSES   window.Team = { technicians, isTeamMode, find, nameFor, label,
//           shortName, chipName, initialsFor, colourFor, me, amAdmin,
//           personOf, canChange, canReassign, mayMoveTo, isFinished,
//           tellWords, refusal, assignJob, PALETTE, mayTake, canGiveNew,
//           canAsk (v217) }
// DEPENDS   Org (the team from user_roles, names, subcontractors), Sync (who
//           is signed in, admin or not), Unavailability (the demo's "me",
//           blocked-out time), TechAlert (telling the person), Common.
// TESTS     tests/run-tests.js - "Team diary (v213)" group.
//
// WHO IS A TECHNICIAN. Everyone on the team (user_roles, kept by org.js),
// the owner included because the owner does jobs too, plus anyone who has a
// job still open or booked lately (a phone that has not loaded the team yet
// still knows who the jobs belong to), minus the business's subcontractors.
// "Team mode" is two or more of them. With one, every screen is exactly as
// it was before v213.
//
// WHAT A TECHNICIAN MAY CHANGE. The server's rule on jobs (row-level
// security, "org own or admin can update jobs"): the owner (admin) can
// change any job; anyone else only a job that is theirs or nobody's, and
// the job must still be theirs or nobody's afterwards. So a technician can
// take an unassigned job, or give their own back, but cannot hand a job to
// someone else or move someone else's. The app offers only what the server
// will keep: a change the server refuses would sit on the phone and never
// reach anyone, without a word.
//
// v217, ASKING INSTEAD. Tal: "as default alex should be able to assign
// himself jobs or switch them around, or it opens a request to put it on
// someone else." Taking a job nobody has is now a permission
// (permissions.js takeUnassigned, on by default; the server refuses it when
// off, migration 063). Anything a technician cannot do themselves that puts
// a job on a person (their job to Bob, Bob's job to them, a job nobody has
// to Bob, or to them with the switch off) is offered as asking the owner
// (canAsk; job-requests.js keeps the request). A new job is not "taking":
// a technician can still make one for themselves (canGiveNew).
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.Team) return;

  const lower = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const toast = (m) => (window.Common && window.Common.toast ? window.Common.toast(m) : null);
  const ask = (msg, opts) => (window.Common && window.Common.askConfirm ? window.Common.askConfirm(msg, opts) : Promise.resolve(true));

  // Colours that carry white initials in light and dark alike, none of them
  // the app's green (done, saved) or red (a clash, a problem).
  const PALETTE = ['#1d4ed8', '#b45309', '#7c3aed', '#0e7490', '#be185d', '#4d7c0f', '#c2410c', '#475569'];

  const isSub = () => !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());
  const isSubEmail = (email) => !!(window.Org && window.Org.isSubcontractorEmail && window.Org.isSubcontractorEmail(email));

  // Who is signed in: their email, lower case, or '' when nobody is.
  function me() {
    const u = window.Sync && window.Sync.currentUser ? window.Sync.currentUser() : null;
    if (u && u.email) return lower(u.email);
    if (window.Unavailability && window.Unavailability.currentEmail) return lower(window.Unavailability.currentEmail());
    return '';
  }

  // The same rule as app.js isAdminUser: the demo and a page with no sign-in
  // code see everything; otherwise the signed-in person's role. The server
  // holds the real line.
  function amAdmin() {
    if (isSub()) return false;
    if (window.IS_DEMO) return true;
    if (!window.Sync || typeof window.Sync.isAdmin !== 'function') return true;
    return !!window.Sync.isAdmin();
  }

  const personOf = (job) => lower(job && job.assignedTo);

  // public.owns_job(): nobody's, or mine.
  function owns(assigned) {
    const a = lower(assigned);
    if (!a) return true;
    const mine = me();
    return !!mine && a === mine;
  }

  // May this person change this job at all (its time, its length)?
  function canChange(job) {
    if (!job || isSub()) return false;
    return amAdmin() || owns(job.assignedTo);
  }

  // v217: may this person take a job nobody is assigned to? The owner
  // always; a technician while the owner allows it (permissions.js), and a
  // page without the list goes by the default (allowed), as the server does.
  // v217 review (R217 P5a): an older permissions.js (v216, still cached next
  // to this file) does not know the key, and its mine() says false for any
  // key it does not know: that is "not known", so the default, not "off".
  function mayTake() {
    if (amAdmin()) return true;
    const P = window.TeamPermissions;
    if (!P || typeof P.mine !== 'function') return true;
    if (typeof P.known !== 'function' || !P.known('takeUnassigned')) return true;
    return P.mine('takeUnassigned') !== false;
  }

  // May this person give this job to `to` ('' for nobody)? Before and after
  // must both pass the server's rule. v217: and a job nobody has becomes
  // theirs only while they may take it (migration 063's guard on jobs).
  function canReassign(job, to) {
    if (!job || isSub()) return false;
    if (amAdmin()) return true;
    if (!(owns(job.assignedTo) && owns(to))) return false;
    if (!personOf(job) && lower(to) && !mayTake()) return false;
    return true;
  }

  // v217: who a NEW job may be given to (New Job's chips, + New job here in
  // the diary). Making a job is not taking one: the server never limits an
  // insert, so a technician can still make a job for themselves or nobody.
  function canGiveNew(to) {
    if (isSub()) return false;
    if (amAdmin()) return true;
    return owns(to);
  }

  // v218 (B29): a finished job with nobody on it, asked for by the person
  // asking (never for someone else: that would name who did the work).
  function askForFinishedOk(job, to) {
    return !!job && isFinished(job) && !personOf(job) && !!me() && lower(to) === me();
  }

  // v217: may this person ASK the owner to give this job to `to`? A
  // technician, about a job of the business, for a change they cannot make
  // themselves that puts the job on a person (never "nobody": taking a job
  // off someone is the owner's to do). Needs job-requests.js.
  function canAsk(job, to) {
    const t = lower(to);
    if (!job || job.deletedAt || isSub() || amAdmin() || !t || t === personOf(job)) return false;
    // A finished job is a record of who did it (v213 review, P3).
    // v218 (30-user test, B29): except a finished job NOBODY is on, asked
    // for by the technician himself. It has no record of who did it to
    // keep, and a technician set to invoice only his own jobs was told "Ask
    // the owner to give you this job" with no way to ask (migration 067
    // lets the server take that one request).
    if (isFinished(job) && !askForFinishedOk(job, t)) return false;
    // Someone on the team: a subcontractor has no place on it (048), and the
    // server takes a request only for a person on the team (063).
    if (isSubEmail(t) || !window.JobRequests || !me()) return false;
    return !canReassign(job, t);
  }

  function nameFor(email) {
    const e = lower(email);
    if (!e) return 'Unassigned';
    return (window.Org && window.Org.nameFor ? window.Org.nameFor(e) : e) || e;
  }
  // A name for a list: a subcontractor says so.
  const label = (email) => (isSubEmail(email) ? `${nameFor(email)} (subcontractor)` : nameFor(email));
  // "Alex" for a chip: the first word of a name, or the part of an email
  // before the @.
  function shortName(email) {
    const n = nameFor(email);
    if (!lower(email)) return n;
    if (n.includes('@')) return n.split('@')[0];
    return n.split(/\s+/)[0];
  }
  function initialsFor(email) {
    const e = lower(email);
    if (!e) return '?';
    const n = nameFor(e);
    if (n.includes('@')) return n.slice(0, 2).toUpperCase();
    const words = n.split(/\s+/).filter(Boolean);
    const first = (words[0] || '')[0] || '';
    const second = (words.length > 1 ? words[words.length - 1][0] : (words[0] || '')[1]) || '';
    return (first + second).toUpperCase();
  }

  // A job counts toward who is on the team while it is open, or was booked
  // in the last 60 days: someone who left a year ago is not a column.
  // v213 review (N5): once the team list is known, someone NOT on it (they
  // left, a subcontractor whose access ended, an email typed once) counts
  // only for a job booked lately or coming up, or made lately: an old job
  // nobody finished does not keep them as a column for ever.
  const RECENT_MS = 60 * 86400000;
  function activeJob(j, onTeam) {
    if (!j || j.deletedAt) return false;
    const recent = !!j.scheduledAt && j.scheduledAt > Date.now() - RECENT_MS;
    if (j.status === 'completed') return recent;
    if (onTeam) return true;
    return recent || (!j.scheduledAt && Number(j.createdAt || 0) > Date.now() - RECENT_MS);
  }

  // A colour each, kept as people come and go: from the email itself, and
  // the next free one when two would share.
  // v213 review (N3): and remembered on this device, so someone joining the
  // team never moves the colours of the people already on it.
  const COLOUR_KEY = 'scope.team.colours.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  function keptColours() {
    try { const v = JSON.parse(localStorage.getItem(COLOUR_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
  }
  function hashOf(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
  // current: the people on screen now; stale: people seen earlier this visit,
  // who keep their colour only while nobody on screen needs it.
  function colourMap(current, stale) {
    const kept = keptColours();
    const out = new Map();
    const used = new Set();
    const take = (e, i) => { used.add(i); out.set(e, PALETTE[i]); };
    const sorted = current.slice().sort();
    // Whoever already has a colour here keeps it.
    for (const e of sorted) {
      const i = PALETTE.indexOf(kept[e] || lastColours.get(e));
      if (i >= 0 && !used.has(i)) take(e, i);
    }
    for (const e of sorted) {
      if (out.has(e)) continue;
      let i = hashOf(e) % PALETTE.length;
      for (let k = 0; k < PALETTE.length && used.has(i); k++) i = (i + 1) % PALETTE.length;
      take(e, i);
    }
    for (const e of stale || []) {
      const i = PALETTE.indexOf(lastColours.get(e));
      if (i >= 0 && !used.has(i)) take(e, i);
    }
    let changed = false;
    for (const [e, c] of out) if (kept[e] !== c) { kept[e] = c; changed = true; }
    if (changed) { try { localStorage.setItem(COLOUR_KEY, JSON.stringify(kept)); } catch (e) { /* this visit only */ } }
    return out;
  }
  let lastColours = new Map();
  function colourFor(email) {
    const e = lower(email);
    if (!e) return '';
    if (lastColours.has(e)) return lastColours.get(e);
    const kept = keptColours()[e];
    if (PALETTE.includes(kept)) return kept;
    return PALETTE[hashOf(e) % PALETTE.length];
  }

  // Assignees seen on the last list of jobs given, so a caller without the
  // jobs to hand still gets the same team.
  let lastAssignees = new Set();

  // [{ email, name, short, initials, colour, isMe }]: you first, then by name
  // (v213 review: the same order on every screen, as New Job and Home had).
  // opts.onTeamOnly: only people on the team list, once it is known (New
  // Job's chips: someone not on the team is not offered a new job).
  function technicians(jobs, opts) {
    const people = new Map();
    const team = window.Org && window.Org.team ? window.Org.team() : [];
    const onTeam = new Set();
    for (const t of team) {
      const e = lower(t.email);
      if (e && !isSubEmail(e)) { people.set(e, true); onTeam.add(e); }
    }
    const known = onTeam.size > 0;
    if (Array.isArray(jobs)) {
      lastAssignees = new Set(jobs.filter((j) => activeJob(j, !known || onTeam.has(personOf(j)))).map(personOf).filter(Boolean));
    }
    for (const e of lastAssignees) if (!isSubEmail(e)) people.set(e, true);
    const emails = Array.from(people.keys());
    lastColours = colourMap(emails, Array.from(lastColours.keys()).filter((e) => !people.has(e)));
    const mine = me();
    return emails.filter((e) => !(opts && opts.onTeamOnly && known) || onTeam.has(e) || e === mine).map((e) => ({
      email: e, name: nameFor(e), short: shortName(e), initials: initialsFor(e), colour: colourFor(e), isMe: e === mine,
    })).sort((a, b) => (Number(b.isMe) - Number(a.isMe)) || (a.name.includes('@') - b.name.includes('@')) || a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
  }

  // A name for a chip: "Alex", and "Jordan (sub)" for a subcontractor, so a
  // chip never passes a subcontractor off as one of the team.
  const chipName = (email) => (lower(email) && isSubEmail(email) ? `${shortName(email)} (sub)` : shortName(email));

  const isTeamMode = (jobs) => technicians(jobs).length >= 2;

  function find(email, jobs) {
    const e = lower(email);
    return technicians(jobs).find((t) => t.email === e) || (e ? {
      email: e, name: nameFor(e), short: shortName(e), initials: initialsFor(e), colour: colourFor(e), isMe: e === me(),
    } : null);
  }

  // Why not, in words, for the toast.
  function refusal(job, to) {
    if (isSub()) return 'Only the business can change who does a job.';
    const from = personOf(job);
    if (from && !owns(from)) return `This is ${shortName(from)}'s job. Only the business owner can change it.`;
    if (lower(to) && !owns(to)) return `Only the business owner can give a job to ${shortName(to)}.`;
    // v217: the owner has them ask for jobs nobody has, not take them.
    if (!from && lower(to) && !mayTake()) return 'You\'re set to ask the owner for jobs nobody is assigned to. Ask for this one instead.';
    return 'Only the business owner can change who does this job.';
  }

  // v213 review (P3): a job that is finished (or waiting on its report) is a
  // record of who did it. The diary does not hand it to someone else with a
  // drag: that would change who did a signed job, who may invoice it, and
  // email the new person about work that is done.
  const isFinished = (job) => !!job && (job.status === 'completed' || job.status === 'review');
  // May this job be moved into `to`'s column ('' for Unassigned)?
  function mayMoveTo(job, to) {
    const t = lower(to);
    if (t === personOf(job)) return canChange(job);
    return canReassign(job, t) && !isFinished(job);
  }

  // v213 review (P5): what giving a job to `to` sets off, in words for the
  // question or the toast: "Ben will be sent an email about it." ('' when
  // nobody is told: nobody, or yourself).
  function tellWords(to) {
    const t = lower(to);
    if (!t || t === me() || !window.TechAlert) return '';
    return `${shortName(t)} will be sent an email about it.`;
  }

  const timeWords = (ts) => {
    const d = new Date(ts);
    const h = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12;
    const m = d.getMinutes();
    return `${h}${m ? `:${String(m).padStart(2, '0')}` : ''}${d.getHours() < 12 ? 'am' : 'pm'}`;
  };

  // THE path for giving a job to someone ('' for nobody): the job's "who"
  // picker uses it, and so does a drag into another column of the diary.
  // Resolves true when it was saved.
  //   opts.skipBlockedCheck  the caller already asked about blocked-out time
  //   opts.skipClashCheck    the caller already checked that person's day
  //   opts.also              more fields saved in the same write (a new time)
  //   opts.quiet             no "Assigned to" toast (the caller says more)
  //   opts.beforeSave        v217: async, run after the questions and just
  //                          before the save; false stops it (nothing saved,
  //                          nobody told). Approving a request (job-requests.js)
  //                          looks at the job and the request again there.
  async function assignJob(jobId, email, opts) {
    const o = opts || {};
    const job = window.DB ? await window.DB.getJob(jobId) : null;
    if (!job) return false;
    const to = lower(email);
    if (!canReassign(job, to)) { toast(refusal(job, to)); return false; }
    const U = window.Unavailability;
    const at = (o.also && o.also.scheduledAt) || job.scheduledAt;
    const mins = (o.also && o.also.scheduledDurationMins) || job.scheduledDurationMins || 60;
    if (!o.skipBlockedCheck && to && U && at) {
      const hits = U.conflictsFor(to, at, at + mins * 60000);
      if (hits.length && !(await ask(
        `${label(to)} is blocked out then: ${U.describe(hits[0].block)}.\n\nGive them the job anyway?`,
        { title: 'Unavailable at that time', okLabel: 'Assign anyway' }))) return false;
    }
    const before = personOf(job);
    // v213 review (M4): with a team, a booked job given to someone is checked
    // against that person's day, as a drag into their column is: "Take it"
    // on Today, and the job's own "who" picker, put a second job on top of
    // one they already had without a word.
    if (!o.skipClashCheck && to && to !== before && at && !isFinished(job) && window.DB.getOverlappingJobs) {
      const all = await window.DB.getJobs();
      if (isTeamMode(all)) {
        const theirs = (await window.DB.getOverlappingJobs(at, mins, jobId)).filter((j) => personOf(j) === to && !j.deletedAt);
        if (theirs.length && !(await ask(
          `${to === me() ? 'You already have' : `${label(to)} already has`} ${theirs.map((j) => `${j.name || 'a job'} at ${timeWords(j.scheduledAt)}`).join(', ')} then.\n\n${to === me() ? 'Take this job as well?' : 'Give them this job as well?'}`,
          { title: 'Already booked at that time', okLabel: to === me() ? 'Take it anyway' : 'Give it anyway', startOnCancel: true }))) return false;
      }
    }
    if (typeof o.beforeSave === 'function' && !(await o.beforeSave())) return false;
    await window.DB.updateJob(jobId, Object.assign({ assignedTo: to }, o.also || {}));
    if (!o.quiet) toast(to ? `Assigned to ${label(to)}` : 'Nobody is assigned now');
    // Told only when it is someone new, exactly as v200 does (TechAlert
    // itself never tells you about your own job). v213 review (P6): who had
    // it before goes too, so a job handed straight back tells nobody.
    if (to && to !== before && window.TechAlert) window.TechAlert.queue(jobId, to, { from: before });
    // v218 (30-user test, B30): the owner moving a job himself settles any
    // open request about it (job-requests.js): done when it went where it
    // was asked, closed when it went elsewhere. Approving a request is the
    // request's own answer (opts.fromRequest), so it is left to that.
    if (to !== before && amAdmin() && !o.fromRequest && window.JobRequests && window.JobRequests.recheckJob) {
      try { await window.JobRequests.recheckJob(jobId); } catch (e) { /* the next sync settles it */ }
    }
    return true;
  }

  window.Team = {
    technicians, isTeamMode, find, nameFor, label, shortName, chipName, initialsFor, colourFor,
    me, amAdmin, personOf, canChange, canReassign, mayMoveTo, isFinished, tellWords, refusal, assignJob, PALETTE,
    // v217
    mayTake, canGiveNew, canAsk,
    // v218
    askForFinishedOk,
  };
})();
