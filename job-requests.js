// ---------------------------------------------------------------------------
// job-requests.js - asking the owner to move a job (v217, migration 063).
//
// WHY THIS EXISTS. After v216 Tal was told a technician with "Can invoice
// jobs nobody is assigned to" switched off could still give such a job to
// himself and then invoice it. He said: "as default alex should be able to
// assign himself jobs or switch them around, or it opens a request to put
// it on someone else."
//
// WHAT A REQUEST IS. A technician asks the owner to give a job to a person:
// their own job to Bob, Bob's job to them, a job nobody has to Bob, or to
// themselves when the owner has switched "Can take jobs nobody is assigned
// to" off (permissions.js). Anything they can do themselves (team.js
// canReassign) is still done straight away, as before. A request always
// names who should get the job: taking a job off someone, to leave it with
// nobody, is the owner's to do.
//
// ONE OPEN REQUEST PER JOB. Asking again about the same job replaces your
// own earlier request. If someone else has already asked about that job the
// server says no (one open request per job, migration 063) and the phone
// says so in plain words.
//
// THE OWNER DECIDES. Open requests show as a "Requests" card at the top of
// Home (phone and PC), on the job, and as a mark in the diary. Approve goes
// through Team.assignJob, so the blocked-out and clash questions and the
// "job given to you" alert to the new person are exactly as before. Just
// before the job is saved, the server is asked to record "approved" (claim):
// a request taken back meanwhile, or already answered on another of the
// owner's devices, moves nothing and is said (v217 review). With no signal
// the answer is kept and sent later, as before. Say no records "declined".
// A request whose job has changed since it was asked (someone else has it
// now, it was finished or deleted) closes itself and is never applied; a
// job this phone has not got yet, or only an older copy of, waits for the
// next sync instead. Nobody is emailed or texted about a request: it lives
// in the app only.
//
// OFFLINE. A request is kept on the phone first (localStorage, per login)
// and sent when there is signal: "Waiting to send" until then. Every send
// carries the request's own id, and the server hands back the same row for
// an id it already has, so a retry never makes two. A server without
// migration 063 says "the server needs one more update" once and the
// request stays on the phone. Sync (sync.js, after the jobs) sends what is
// waiting, reads the requests back (the owner: the business's open ones
// and recent answers; a technician: their own), closes the owner's ones
// that no longer apply, and tells a requester the answer with one line.
// Only sync sends when signal comes back, so a request about a job made
// with no signal goes after its job; one that still gets there first (the
// server says the job is missing) waits and is tried again.
//
// EXPOSES   window.JobRequests = { all, openList, openFor, mineFor, ask,
//           cancel, approve, decline, sync, flush, stillApplies, card,
//           renderHome, renderJobLine, diaryMark, MAX_NOTE, TABLE,
//           _reset, _useClient, _seedDemo, _resetMissing }
// DEPENDS   Team (who is who, canAsk, assignJob), TeamPermissions (missing
//           function words), DB (the job), Common (toast, askPrompt), Sync
//           (who is signed in), supabaseClient. The demo and the test page
//           have no cloud: requests are kept in memory on the page.
// TESTS     tests/run-tests.js - "Job requests (v217)" group.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.JobRequests) return;

  const TABLE = 'job_requests';
  const MAX_NOTE = 200;
  const KEEP_MS = 30 * 86400000;
  const MISSING_WAIT_MS = 10 * 60000;
  const CHANGED_RETRY_MS = 86400000;
  const STATUSES = ['open', 'approved', 'declined', 'cancelled', 'closed'];
  const COLS = 'id, org_id, job_id, requested_by, requested_by_email, from_assignee, to_assignee, note, status, created_at, updated_at, decided_at, decided_by, decided_by_email';
  const KEY_BASE = 'scope.job-requests.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));

  const lower = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const toast = (m) => (window.Common && window.Common.toast ? window.Common.toast(m) : null);
  const T = () => window.Team || null;
  const isSub = () => !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());

  // ---------- who ----------
  let testClient = null;
  // The demo and the test page keep requests on the page only, unless the
  // suite hands in a stand-in for the cloud.
  const memoryMode = () => !testClient && !!(window.IS_DEMO || window.IS_TEST);
  const client = () => testClient || (memoryMode() ? null : (window.supabaseClient || null));
  function uid() {
    try { return (window.Sync && window.Sync.currentUserId && window.Sync.currentUserId()) || ''; } catch (e) { return ''; }
  }
  const me = () => (T() ? T().me() : '');
  const isOwner = () => !isSub() && !!T() && T().amAdmin();
  const isMine = (r) => !!r && ((!!r.requestedBy && r.requestedBy === uid()) || (!!r.requestedByEmail && r.requestedByEmail === me()));

  // ---------- the phone's copy ----------
  // Per login, so two people sharing a phone never see each other's. The
  // demo and the test page share one list (there is no server to pass a
  // request from the technician to the owner).
  const storeKey = () => `${KEY_BASE}:${memoryMode() ? 'local' : (uid() || 'none')}`;
  let memo = { key: null, list: [] };
  function load(key) {
    try { const v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v.filter((r) => r && r.id) : []; } catch (e) { return []; }
  }
  function list() {
    const k = storeKey();
    if (memo.key !== k) memo = { key: k, list: load(k) };
    return memo.list;
  }
  function save(arr) {
    const k = storeKey();
    memo = { key: k, list: arr };
    try { localStorage.setItem(k, JSON.stringify(arr)); } catch (e) { /* kept for this visit */ }
  }
  const touch = () => save(list());
  function emit() {
    try { document.dispatchEvent(new CustomEvent('scope-job-requests')); } catch (e) { /* nothing listening */ }
  }
  const find = (id) => list().find((r) => r.id === id) || null;

  function newId() {
    const a = new Uint8Array(12);
    try { crypto.getRandomValues(a); } catch (e) { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); }
    return 'jr_' + Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
  }

  // Everything this phone holds, newest first.
  const all = () => list().slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  // Every open request this phone holds, oldest first. An answer given here
  // is no longer open (decide), even before it reaches the server.
  const openList = () => list().filter((r) => r.status === 'open')
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  // What the owner has to decide: open and already with the server (or, in
  // the demo and on the test page, kept on the page).
  const toDecide = () => openList().filter((r) => r.pending !== 'make');
  const openFor = (jobId) => toDecide().find((r) => r.jobId === jobId) || null;
  // My own request about this job that is still waiting, if any.
  const mineFor = (jobId) => list().find((r) => r.jobId === jobId && r.status === 'open' && isMine(r)) || null;

  // ---------- words ----------
  const nameOf = (email) => (T() ? T().label(email) : email);
  const shortOf = (email) => (T() ? T().shortName(email) : email);
  const theJob = (job) => (job && job.name ? `the ${job.name} job` : 'the job');
  function whenWords(ts) {
    if (!ts) return 'Not booked yet';
    const d = new Date(ts);
    const day = d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
    const h = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12;
    const m = d.getMinutes();
    return `${day}, ${h}${m ? `:${String(m).padStart(2, '0')}` : ''}${d.getHours() < 12 ? 'am' : 'pm'}`;
  }
  // "give this job to Bob Test" / "give you this job", for the person asking.
  const askWords = (to) => (lower(to) === me() ? 'give you this job' : `give this job to ${nameOf(to)}`);
  // What the owner reads: who asks for what.
  function ownerWords(r) {
    const who = nameOf(r.requestedByEmail);
    const to = lower(r.toAssignee);
    if (to === lower(r.requestedByEmail)) return `${who} asks for this job.`;
    if (to === me()) return `${who} asks to give this job to you.`;
    return `${who} asks to give this job to ${nameOf(to)}.`;
  }
  // v218 (B30): who has the job NOW (the job as this phone holds it), not
  // who had it when the request was made: the card named Alex after the
  // owner had dragged the job to Sam.
  function nowWords(r, job) {
    const Tm = T();
    const from = job && Tm ? Tm.personOf(job) : lower(r.fromAssignee);
    if (!from) return 'Nobody has it now.';
    if (from === me()) return 'You have it now.';
    return `${nameOf(from)} has it now.`;
  }
  // The answer, for the person who asked: one plain line.
  function outcomeLine(r, job) {
    const owner = r.decidedByEmail ? shortOf(r.decidedByEmail) : 'The owner';
    const toMe = lower(r.toAssignee) === lower(r.requestedByEmail);
    const to = shortOf(r.toAssignee);
    if (r.status === 'approved') return toMe ? `${owner} gave you ${theJob(job)}.` : `${owner} gave ${theJob(job)} to ${to}.`;
    if (r.status === 'declined') return toMe ? `${owner} said no to giving you ${theJob(job)}.` : `${owner} said no to moving ${theJob(job)} to ${to}.`;
    if (r.status === 'closed') {
      const j = theJob(job);
      const J = `${j.charAt(0).toUpperCase()}${j.slice(1)}`;
      // v218 (30-user test, B30): what happened to the job, in words. A
      // request closed because the job went just where it was asked (an
      // older phone of the owner's closes those) is good news, not a refusal.
      const Tm = T();
      if (job && !job.deletedAt && Tm) {
        const holder = Tm.personOf(job);
        if (holder && holder === lower(r.toAssignee)) {
          return toMe ? `You have ${theJob(job)} now, as you asked.` : `${to} has ${theJob(job)} now, as you asked.`;
        }
        if (Tm.isFinished(job)) return `${J} was finished before the owner decided, so your request was closed.`;
        if (holder && holder !== lower(r.fromAssignee)) return `${J} is with ${holder === lower(r.requestedByEmail) ? 'you' : shortOf(holder)} now, so your request was closed.`;
        if (!holder && lower(r.fromAssignee)) return `${J} was taken off ${lower(r.fromAssignee) === lower(r.requestedByEmail) ? 'you' : shortOf(r.fromAssignee)} and nobody has it now, so your request was closed.`;
      }
      return `${J} changed before the owner decided, so your request was closed.`;
    }
    return '';
  }

  // Lines waiting to be said (a send that failed, an answer that came).
  let lines = [];
  const say = (line) => { if (line) lines.push(line); };
  function sayLines() {
    if (!lines.length) return;
    const out = lines.join(' ');
    lines = [];
    toast(out);
  }

  // ---------- the server ----------
  const errWords = (e) => `${(e && e.message) || ''} ${(e && e.details) || ''} ${(e && e.hint) || ''}`;
  function functionMissing(e) {
    const P = window.TeamPermissions;
    if (P && typeof P.functionMissing === 'function' && P.functionMissing(e)) return true;
    return !!e && (e.code === 'PGRST202' || e.code === '42883');
  }
  function tableMissing(e) {
    if (!e) return false;
    if (e.code === '42P01' || e.code === 'PGRST205') return true;
    return /job_requests/.test(errWords(e)) && /does not exist|could not find|schema cache/i.test(errWords(e));
  }
  function kindOf(e) {
    if (!e) return '';
    if (functionMissing(e) || tableMissing(e)) return 'missing';
    const hint = String(e.hint || '');
    if (/scope:job-changed/.test(hint)) return 'changed';
    // v217 review (R217 P6): the job is not on the server (yet): made on
    // this phone with no signal, and its own sync has not got there.
    if (/scope:job-missing/.test(hint) || /that job is not in your business/i.test(String(e.message || ''))) return 'nojob';
    if (/scope:already-asked/.test(hint) || e.code === '23505') return 'taken';
    if (/fetch|network|timed? ?out|load failed/i.test(errWords(e)) && !e.code) return 'offline';
    if (['42501', '28000', '22023', '23514', 'P0001'].includes(e.code)) return 'refused';
    return 'offline';
  }

  const fromRow = (row) => ({
    id: String(row.id),
    jobId: String(row.job_id || ''),
    requestedBy: row.requested_by ? String(row.requested_by) : '',
    requestedByEmail: lower(row.requested_by_email),
    fromAssignee: lower(row.from_assignee),
    toAssignee: lower(row.to_assignee),
    note: String(row.note || '').slice(0, MAX_NOTE),
    status: STATUSES.includes(row.status) ? row.status : 'open',
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    decidedAt: row.decided_at == null ? null : Number(row.decided_at),
    decidedByEmail: lower(row.decided_by_email),
    pending: null,
    sent: true,
  });

  // A row the server sent back for a request of ours: it is the truth now.
  function adopt(r, row) {
    if (!row || typeof row !== 'object' || !row.id) return;
    const next = fromRow(row);
    const told = r.told;
    Object.assign(r, next, { told });
    delete r.waitFor;
  }

  // Why a request is still on the phone, in words: "It goes to the owner
  // ...". r.waitFor is what the last try ran into (sendOne).
  function waitWords(r) {
    if (r && r.waitFor === 'job') return 'It goes to the owner once this job has synced.';
    if ((r && r.waitFor === 'update') || Date.now() < missingUntil) return 'It goes to the owner once the server has its update.';
    return 'It goes to the owner when you have signal.';
  }

  let missingUntil = 0;
  let saidMissing = false;
  function noteMissing() {
    missingUntil = Date.now() + MISSING_WAIT_MS;
    if (saidMissing) return;
    saidMissing = true;
    say(isOwner()
      ? 'Your answer is kept on this phone. The server needs one more update before requests can be answered there.'
      : 'Your request is saved on this phone. The server needs one more update before it can reach the owner.');
  }

  // Sends one waiting change. 'stop': no signal or no server yet, so the
  // rest wait too; 'done' otherwise.
  async function sendOne(c, r) {
    let name;
    let args;
    if (r.pending === 'make') {
      // Changed here before it went (the job is someone else's now):
      // never sent, and said.
      const job = window.DB ? await window.DB.getJob(r.jobId).catch(() => null) : null;
      if (!job || job.deletedAt || lower(job.assignedTo) !== r.fromAssignee) {
        r.status = 'closed'; r.pending = null; r.told = true; r.updatedAt = Date.now();
        say(`${cap(theJob(job))} changed before your request got through, so it was not sent.`);
        touch();
        return 'done';
      }
      name = 'job_request_make';
      args = { p_id: r.id, p_job_id: r.jobId, p_from: r.fromAssignee, p_to: r.toAssignee, p_note: r.note || '', p_created_at: r.createdAt };
      r.tried = true;
      touch();
    } else if (r.pending === 'cancel') {
      name = 'job_request_cancel';
      args = { p_id: r.id };
    } else if (r.pending === 'approved' || r.pending === 'declined' || r.pending === 'closed') {
      name = 'job_request_decide';
      args = { p_id: r.id, p_status: r.pending };
    } else {
      r.pending = null;
      touch();
      return 'done';
    }
    const sent = r.pending;
    const waitFor = (why) => { if (r.waitFor !== why) { r.waitFor = why; touch(); } };
    let res;
    try { res = await c.rpc(name, args); } catch (e) { waitFor('signal'); return 'stop'; }
    const { data, error } = res || {};
    if (error) {
      const kind = kindOf(error);
      if (kind === 'missing') { waitFor('update'); noteMissing(); return 'stop'; }
      if (kind === 'offline') { waitFor('signal'); return 'stop'; }
      const job = window.DB ? await window.DB.getJob(r.jobId).catch(() => null) : null;
      if (r.pending === 'make') {
        if (kind === 'changed' || kind === 'nojob') {
          // The job's own change, or the job itself (made here with no
          // signal), may not have reached the server yet: sync sends the
          // jobs first, but a send can still go before them (asked a moment
          // after the job was made). Kept, and tried again for a day, while
          // the job is still here as it was when asked (v217 review, R217
          // P6: it was closed for good, and the request lost).
          if (job && !job.deletedAt && lower(job.assignedTo) === r.fromAssignee && Date.now() - (r.createdAt || 0) < CHANGED_RETRY_MS) {
            waitFor('job');
            return 'done';
          }
          r.status = 'closed';
          say(kind === 'nojob' && job && !job.deletedAt && lower(job.assignedTo) === r.fromAssignee
            ? `${cap(theJob(job))} never reached the server, so your request about it was not sent.`
            : `${cap(theJob(job))} changed before your request got through, so it was not sent.`);
        } else if (kind === 'taken') {
          r.status = 'closed';
          say(`Someone else has already asked about ${theJob(job)}. The owner will answer that first.`);
        } else if (job && T() && T().isFinished(job) && !T().personOf(job) && /finished/i.test(String(error.message || ''))) {
          // v218 (B29): a server without migration 067 takes no request
          // about a finished job. Said plainly, with what to do instead.
          r.status = 'closed';
          say(`Your request about ${theJob(job)} was not sent: the server needs one more update before it takes requests for finished jobs. Ring the owner and ask them to give you the job.`);
        } else {
          r.status = 'closed';
          say(`Your request about ${theJob(job)} was not sent: ${error.message || 'the server said no.'}`);
        }
        r.pending = null; r.told = true; r.updatedAt = Date.now();
        touch();
        return 'done';
      }
      // A cancel or an answer the server will not take: said, and dropped.
      say(error.message || 'That was not saved. Try again.');
      r.pending = null;
      touch();
      return 'done';
    }
    if (data && typeof data === 'object' && data.id) adopt(r, data);
    else { r.pending = null; r.sent = true; }
    r.pending = null;
    if (data && typeof data === 'object' && data.id) {
      // v217 review (R217 P3-D): a cancel that met the owner's answer. The
      // answer stands, so the person who asked is told it (now by cancel(),
      // or at the next sync), never "Request cancelled.".
      if (sent === 'cancel' && (r.status === 'approved' || r.status === 'declined' || r.status === 'closed')) r.told = false;
      // v217 review (R217 P3-B/C): the owner's answer, given with no signal,
      // met a request already taken back or answered on another device.
      if ((sent === 'approved' || sent === 'declined') && r.status !== sent && isOwner()) {
        const job = window.DB ? await window.DB.getJob(r.jobId).catch(() => null) : null;
        const kept = sent === 'approved' ? ' The job stays as you left it.' : '';
        say(r.status === 'cancelled'
          ? `${shortOf(r.requestedByEmail)} had already taken back the request about ${theJob(job)}.${kept}`
          : `The request about ${theJob(job)} was already answered on another device.${kept}`);
      }
    }
    touch();
    return 'done';
  }
  const cap = (s) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

  // Settles what is waiting with no server (the demo and the test page).
  function settleLocally() {
    for (const r of list()) {
      if (!r.pending) continue;
      if (r.pending === 'make') r.sent = true;
      r.pending = null;
    }
    touch();
  }

  async function flushOnce() {
    if (!list().some((r) => r.pending)) return;
    const c = client();
    if (!c) { if (memoryMode()) settleLocally(); return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (Date.now() < missingUntil) return;
    const waiting = list().filter((r) => r.pending).sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    for (const r of waiting) {
      if (!r.pending) continue;
      if ((await sendOne(c, r)) === 'stop') break;
    }
  }
  // One send pass at a time: a second asks to run after the first.
  let chain = Promise.resolve();
  function flush() {
    const run = chain.then(flushOnce, flushOnce).then(() => emit());
    chain = run.catch(() => {});
    return run;
  }

  // What the server has, read back. Never throws.
  async function pull(c) {
    const since = Date.now() - KEEP_MS;
    let res;
    try {
      res = await c.from(TABLE).select(COLS).or(`status.eq.open,updated_at.gte.${since}`).order('updated_at', { ascending: true });
    } catch (e) { return false; }
    const { data, error } = res || {};
    if (error) {
      if (kindOf(error) === 'missing') missingUntil = Date.now() + MISSING_WAIT_MS;
      return false;
    }
    const rows = Array.isArray(data) ? data : [];
    const byId = new Map(list().map((r) => [r.id, r]));
    const out = [];
    const seen = new Set();
    for (const row of rows) {
      if (!row || !row.id) continue;
      const id = String(row.id);
      if (seen.has(id)) continue;
      seen.add(id);
      const local = byId.get(id);
      // Ours to send first: the server hears it before this phone listens.
      if (local && local.pending) { out.push(local); continue; }
      const next = fromRow(row);
      // An answer first seen here has nothing to tell; one seen open here
      // and answered since is told once.
      next.told = local ? !!local.told : next.status !== 'open';
      out.push(next);
    }
    const now = Date.now();
    for (const r of list()) {
      if (seen.has(r.id)) continue;
      if (r.pending) { out.push(r); continue; }
      // Gone from the server while open (removed by hand): gone here too.
      if (r.status === 'open') continue;
      if (now - (r.updatedAt || 0) < KEEP_MS) out.push(r);
    }
    save(out);
    return true;
  }

  // ---------- does a request still apply? ----------
  // The job is still there, not finished, and still with the person it was
  // with when asked (never applied to a job that changed since).
  function stillApplies(r, job) {
    const Tm = T();
    if (!r || !job || job.deletedAt || !Tm) return false;
    // v218 (B29): a finished job nobody is on, asked for by the person who
    // asked, still applies (migration 067): nobody did it on record.
    if (Tm.isFinished(job) && !(lower(r.toAssignee) === lower(r.requestedByEmail) && !Tm.personOf(job) && !lower(r.fromAssignee))) return false;
    const now = Tm.personOf(job);
    return now === lower(r.fromAssignee) && now !== lower(r.toAssignee);
  }

  // v218 (30-user test, B30): a request that no longer applies because the
  // job is now with the very person asked for (the owner moved it himself,
  // by a drag or the job's own picker) was done, not refused: it is
  // recorded as approved, and the person who asked is told they got it.
  function doneAlready(r, job) {
    const Tm = T();
    if (!r || !job || job.deletedAt || !Tm) return false;
    return Tm.personOf(job) === lower(r.toAssignee);
  }

  // v217 review (S217 / R217 P3-G): may this phone simply be behind the
  // server? The server checked the request against the job as it was then
  // (063), so a job not here at all (made or changed a moment ago, or a jobs
  // read that failed this time), or a copy older than the request, says
  // nothing about the job now: the next sync brings it. Deleted here (a
  // tombstone), or finished, is final.
  async function behind(r, job) {
    if (!job) {
      const D = window.DB;
      const gone = D && typeof D.isDeleted === 'function' ? await D.isDeleted('jobs', r.jobId).catch(() => false) : false;
      return !gone;
    }
    if (job.deletedAt || (T() && T().isFinished(job))) return false;
    return (Number(job.updatedAt) || 0) < (Number(r.createdAt) || 0);
  }

  // v218 (B30): closed as done (approved) when the job is now with the
  // person asked for, otherwise closed as no longer needed. jobId: only the
  // requests about that job (a job the owner just moved).
  async function closeStale(jobId) {
    if (!isOwner() || !window.DB) return 0;
    let n = 0;
    for (const r of list()) {
      if (r.status !== 'open' || r.pending) continue;
      if (jobId && r.jobId !== jobId) continue;
      const job = await window.DB.getJob(r.jobId).catch(() => null);
      if (stillApplies(r, job)) continue;
      if (await behind(r, job)) continue;
      const status = doneAlready(r, job) ? 'approved' : 'closed';
      r.status = status; r.pending = status; r.decidedAt = Date.now(); r.decidedByEmail = me(); r.updatedAt = Date.now();
      n++;
    }
    if (n) touch();
    return n;
  }

  // v218 (30-user test, B30): the owner just changed who has a job himself
  // (Team.assignJob: a drag in the diary, the job's own picker, New Job).
  // Its open request is settled at once, in the demo too: done when the job
  // went where it was asked, closed when it went somewhere else. Before,
  // the Requests card stayed open naming the wrong person, and Approve then
  // told the technician his request was "closed" though he got the job.
  async function recheckJob(jobId) {
    if (!jobId || !isOwner()) return 0;
    const n = await closeStale(jobId);
    if (n) await flush();
    return n;
  }

  // A requester learns each answer once.
  async function tellOutcomes() {
    const due = list().filter((r) => isMine(r) && !r.told && (r.status === 'approved' || r.status === 'declined' || r.status === 'closed'));
    for (const r of due) {
      const job = window.DB ? await window.DB.getJob(r.jobId).catch(() => null) : null;
      say(outcomeLine(r, job));
      r.told = true;
    }
    if (due.length) touch();
    return due.length;
  }

  // Sync (sync.js, after the jobs): send, read back, close what no longer
  // applies, tell the answers. Never throws.
  let syncing = null;
  async function syncOnce() {
    if (isSub()) return;
    const c = client();
    if (c && !(memoryMode()) && !(window.Sync && window.Sync.currentUser && window.Sync.currentUser()) && !testClient) return;
    await flush();
    if (c && Date.now() >= missingUntil && !(typeof navigator !== 'undefined' && navigator.onLine === false)) {
      if (await pull(c)) {
        if (await closeStale()) await flush();
      }
    }
    await tellOutcomes();
    sayLines();
    emit();
  }
  function sync() {
    if (syncing) return syncing;
    syncing = syncOnce().catch((e) => { if (window.ErrorLog) window.ErrorLog.note(e, 'job requests: sync'); })
      .finally(() => { syncing = null; });
    return syncing;
  }

  // ---------- the technician asks ----------
  // Resolves the request kept, or null when nothing was asked.
  // opts.extra: one more line for the question (the diary: "the time stays").
  async function ask(job, to, opts) {
    const Tm = T();
    const t = lower(to);
    if (!Tm || !job) return null;
    if (!Tm.canAsk(job, t)) {
      toast(isOwner() ? 'You run the business: give the job to them yourself.' : Tm.refusal(job, t));
      return null;
    }
    const earlier = mineFor(job.id);
    const ask = window.Common && window.Common.askPrompt;
    const parts = [`Ask the owner to ${askWords(t)}?`];
    if (earlier) parts.push(`This replaces what you asked before (${lower(earlier.toAssignee) === me() ? 'to give it to you' : `to give it to ${shortOf(earlier.toAssignee)}`}).`);
    if (opts && opts.extra) parts.push(String(opts.extra));
    parts.push(`You can add a short note for them (up to ${MAX_NOTE} letters).`);
    const note = ask
      ? await ask(parts.join('\n\n'), '', { title: 'Ask the owner', okLabel: 'Ask the owner', placeholder: 'A short note (optional)', multiline: true, maxLength: MAX_NOTE })
      : '';
    if (note === null || note === undefined) return null;
    const cleanNote = String(note).replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
    // The job as it is now: the question can outlast a change.
    const fresh = window.DB ? await window.DB.getJob(job.id).catch(() => null) : job;
    if (!fresh || fresh.deletedAt || Tm.personOf(fresh) !== Tm.personOf(job)) {
      toast(`${cap(theJob(job))} was just changed. Have another look.`);
      return null;
    }
    const now = Date.now();
    if (earlier) {
      earlier.status = 'cancelled';
      earlier.told = true;
      earlier.updatedAt = now;
      // Never reached the server: nothing to take back there.
      earlier.pending = earlier.pending === 'make' && !earlier.tried ? null : 'cancel';
    }
    const r = {
      id: newId(), jobId: job.id, requestedBy: uid(), requestedByEmail: me(),
      fromAssignee: Tm.personOf(fresh), toAssignee: t, note: cleanNote, status: 'open',
      createdAt: now, updatedAt: now + 1, decidedAt: null, decidedByEmail: '', pending: 'make', told: false, sent: false,
    };
    save(list().concat(r));
    emit();
    await flush();
    const kept = find(r.id);
    if (kept && kept.status === 'open') {
      if (!kept.pending) say(`Asked the owner to ${lower(t) === me() ? 'give you this job' : `give this job to ${shortOf(t)}`}. You'll see their answer here.`);
      else if (!lines.length) say(`Saved on this phone. ${waitWords(kept)}`);
    }
    sayLines();
    return kept;
  }

  async function cancel(id) {
    const r = find(id);
    if (!r || r.status !== 'open' || !isMine(r)) return false;
    r.status = 'cancelled';
    r.told = true;
    r.updatedAt = Date.now();
    r.pending = r.pending === 'make' && !r.tried ? null : 'cancel';
    touch();
    emit();
    await flush();
    // v217 review (R217 P3-D): the owner may have answered first. Then that
    // answer stands and is what is said; "Request cancelled." only when it
    // was (or, with no signal, will be) taken back.
    const now = find(id) || r;
    if (now.status === 'cancelled') say('Request cancelled.');
    else if (!now.told) {
      const job = window.DB ? await window.DB.getJob(now.jobId).catch(() => null) : null;
      say(outcomeLine(now, job));
      now.told = true;
      touch();
    }
    sayLines();
    emit();
    return now.status === 'cancelled';
  }

  // ---------- the owner decides ----------
  // By id: a sync can swap the phone's copy of a request for a fresh one
  // while a question is open, and the answer must land on the one kept.
  async function decide(id, status) {
    const r = find(id);
    if (!r) return null;
    r.status = status;
    r.pending = status;
    r.decidedAt = Date.now();
    r.decidedByEmail = me();
    r.updatedAt = Date.now();
    touch();
    emit();
    await flush();
    return find(id);
  }

  // What the owner reads when the server already has another answer.
  function answeredWords(r) {
    if (r.status === 'cancelled') return `${shortOf(r.requestedByEmail)} took this request back, so nothing was moved.`;
    if (r.status === 'approved') return 'This request was already approved on another device, so nothing more was moved here.';
    if (r.status === 'declined') return 'This request was already answered on another device (said no), so nothing was moved.';
    return 'This request was already closed, so nothing was moved.';
  }
  function behindWords(job) {
    return job
      ? `This phone doesn't have the latest copy of ${theJob(job)} yet, so nothing was moved. Let it sync, then try again.`
      : 'That job isn\'t on this phone yet, so nothing was moved. Let it sync, then try again.';
  }

  // v217 review (R217 P3-B/C, S217 race): the owner's Approve is recorded
  // on the server BEFORE the job is moved, and only moves it if the server
  // took it: a request taken back meanwhile, or answered on another of the
  // owner's devices, is never applied. The server locks the row (063), so
  // two answers at once cannot both win. 'approved' (the server took it),
  // 'later' (no signal, no server yet, or the demo: kept here and sent
  // later, as before), 'answered' (another answer stands) or 'refused'.
  async function claim(id) {
    const c = client();
    if (!c || (typeof navigator !== 'undefined' && navigator.onLine === false) || Date.now() < missingUntil) return 'later';
    let res;
    try { res = await c.rpc('job_request_decide', { p_id: id, p_status: 'approved' }); } catch (e) { return 'later'; }
    const { data, error } = res || {};
    if (error) {
      const kind = kindOf(error);
      if (kind === 'missing') { noteMissing(); return 'later'; }
      if (kind === 'offline') return 'later';
      say(error.message || 'That was not saved. Try again.');
      return 'refused';
    }
    const r = find(id);
    if (!r || !data || typeof data !== 'object' || !data.id) return 'later';
    adopt(r, data);
    touch();
    return r.status === 'approved' ? 'approved' : 'answered';
  }

  // Resolves true when the job was given to them.
  async function approve(id) {
    const r = find(id);
    const Tm = T();
    if (!r || r.status !== 'open' || !isOwner() || !Tm) return false;
    const job = window.DB ? await window.DB.getJob(r.jobId).catch(() => null) : null;
    const askedBy = shortOf(r.requestedByEmail);
    // v218 (B30): who has it now, in the words.
    const changedWords = (j) => {
      const Tj = T();
      const holder = j && !j.deletedAt && Tj ? Tj.personOf(j) : '';
      const where = !j || j.deletedAt ? ''
        : (Tj && Tj.isFinished(j)) ? ' It is finished now.'
          : holder ? ` ${holder === me() ? 'You have' : `${shortOf(holder)} has`} it now.` : ' Nobody has it now.';
      return `${cap(theJob(j))} has changed since ${askedBy} asked, so nothing was moved.${where} The request is closed.`;
    };
    const doneWords = (j) => {
      const to = lower(r.toAssignee);
      return `${to === me() ? 'You already have' : `${shortOf(to)} already has`} ${theJob(j)}, as ${askedBy} asked, so nothing needed moving. The request is marked done.`;
    };
    if (!stillApplies(r, job)) {
      if (await behind(r, job)) { say(behindWords(job)); sayLines(); return false; }
      // v218 (B30): already where it was asked for: done, not closed, so
      // the technician is told he got what he asked for.
      if (doneAlready(r, job)) {
        await decide(id, 'approved');
        say(doneWords(job));
        sayLines();
        return true;
      }
      await decide(id, 'closed');
      say(changedWords(job));
      sayLines();
      return false;
    }
    // The one path for giving a job to someone (team.js): the same questions
    // about blocked-out time and that person's day, the same save, the same
    // alert queued to the new person. Just before the save (after the
    // questions, which can take a while) the job and the request are looked
    // at again, and the server asked (claim).
    let claimed = false;
    const ok = await Tm.assignJob(r.jobId, r.toAssignee, {
      quiet: true,
      // v218 (B30): this request is answered here, not settled by the move.
      fromRequest: id,
      beforeSave: async () => {
        const cur = find(id);
        if (!cur) return false;
        if (cur.status !== 'open') { say(answeredWords(cur)); return false; }
        const now = window.DB ? await window.DB.getJob(cur.jobId).catch(() => null) : null;
        if (!stillApplies(cur, now)) {
          if (await behind(cur, now)) { say(behindWords(now)); return false; }
          if (doneAlready(cur, now)) {
            await decide(id, 'approved');
            say(doneWords(now));
            return false;
          }
          await decide(id, 'closed');
          say(changedWords(now));
          return false;
        }
        const got = await claim(id);
        if (got === 'answered') { say(answeredWords(find(id) || cur)); return false; }
        if (got === 'refused') return false;
        claimed = got === 'approved';
        return true;
      },
    });
    if (!ok) { sayLines(); emit(); return false; }
    if (!claimed) await decide(id, 'approved');
    else emit();
    const to = lower(r.toAssignee);
    const tell = Tm.tellWords ? Tm.tellWords(to) : '';
    say(`Approved. ${cap(theJob(job))} is ${to === me() ? 'yours' : `${shortOf(to)}'s`} now.${tell ? ` ${tell}` : ''}`);
    sayLines();
    return true;
  }

  async function decline(id) {
    const r = find(id);
    if (!r || r.status !== 'open' || !isOwner()) return false;
    const who = shortOf(r.requestedByEmail);
    const now = await decide(id, 'declined');
    // An answer that met another one on the server is said by sendOne.
    const said = !!now && now.status === 'declined';
    if (said) say(`Said no. ${who} will see it next time their phone syncs.`);
    sayLines();
    return said;
  }

  // ---------- drawing ----------
  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    });
    (children || []).forEach((c) => { if (c) node.appendChild(c); });
    return node;
  }

  function jobLine(job) {
    if (!job) return 'This job is not on this device.';
    return [job.name || 'Unnamed job', job.address, whenWords(job.scheduledAt)].filter(Boolean).join(' · ');
  }

  let busy = false;
  async function guarded(fn) {
    if (busy) return;
    busy = true;
    try { await fn(); } finally { busy = false; emit(); }
  }

  // One request, for the owner: who asks, the job, who has it, the note,
  // and Approve / Say no. opts.openJob: a tap on the job line opens it.
  function ownerItem(r, job, opts) {
    const item = el('li', { class: 'requests-item', 'data-request': r.id, 'data-job': r.jobId });
    item.appendChild(el('p', { class: 'requests-what', text: ownerWords(r) }));
    if (opts && opts.openJob && job && typeof window.showJobViewById === 'function') {
      const b = el('button', { type: 'button', class: 'requests-job requests-job-link', text: jobLine(job), 'aria-label': `Open ${job.name || 'the job'}` });
      b.addEventListener('click', () => window.showJobViewById(job.id));
      item.appendChild(b);
    } else {
      item.appendChild(el('p', { class: 'requests-job', text: jobLine(job) }));
    }
    item.appendChild(el('p', { class: 'requests-now', text: nowWords(r, job) }));
    if (r.note) item.appendChild(el('p', { class: 'requests-note', text: `“${r.note}”` }));
    const yes = el('button', { type: 'button', class: 'btn btn-primary requests-approve', 'data-approve': r.id, text: 'Approve' });
    const no = el('button', { type: 'button', class: 'btn btn-secondary requests-decline', 'data-decline': r.id, text: 'Say no' });
    yes.addEventListener('click', () => guarded(() => approve(r.id)));
    no.addEventListener('click', () => guarded(() => decline(r.id)));
    item.appendChild(el('div', { class: 'requests-actions' }, [yes, no]));
    return item;
  }

  // The owner's "Requests" card, or null when there is nothing to decide.
  // jobsById: Map of id -> job (what this screen already read).
  function card(jobsById, opts) {
    if (!isOwner()) return null;
    const open = toDecide();
    if (!open.length) return null;
    const box = el('div', { class: 'card requests-card', id: (opts && opts.id) || 'job-requests-card', role: 'region', 'aria-label': 'Requests' });
    if (!(opts && opts.noHeading)) {
      box.appendChild(el('h2', { class: 'requests-head', text: open.length === 1 ? 'Requests' : `Requests (${open.length})` }));
    }
    const ul = el('ul', { class: 'requests-list' });
    for (const r of open) ul.appendChild(ownerItem(r, jobsById ? jobsById.get(r.jobId) : null, { openJob: true }));
    box.appendChild(ul);
    return box;
  }

  // The card at the top of a phone's Home (the job list's Today / All jobs).
  async function renderHome() {
    const view = document.getElementById('view-joblist');
    const content = view ? view.querySelector('.content') : null;
    if (!content) return;
    let host = document.getElementById('job-requests-home');
    const open = isOwner() ? toDecide() : [];
    if (!open.length) { if (host) host.remove(); return; }
    const jobs = new Map();
    for (const r of open) {
      const j = window.DB ? await window.DB.getJob(r.jobId).catch(() => null) : null;
      if (j) jobs.set(j.id, j);
    }
    const node = card(jobs, { id: 'job-requests-card' });
    host = document.getElementById('job-requests-home');
    if (!node) { if (host) host.remove(); return; }
    if (!host) {
      host = el('div', { id: 'job-requests-home', class: 'requests-home' });
      const tabs = content.querySelector('#home-tabs');
      if (tabs && tabs.nextSibling) content.insertBefore(host, tabs.nextSibling);
      else if (tabs) content.appendChild(host);
      else content.insertBefore(host, content.firstChild);
    }
    host.textContent = '';
    host.appendChild(node);
  }

  // The line at the top of a job: the owner's request to decide, or the
  // requester's own one waiting (with Cancel).
  let lineJobId = null;
  function renderJobLine(job) {
    const view = document.getElementById('view-job');
    const content = view ? view.querySelector('.content') : null;
    const old = document.getElementById('job-request-line');
    if (old) old.remove();
    lineJobId = job ? job.id : null;
    if (!job || !content || isSub()) return null;
    let node = null;
    if (isOwner()) {
      const r = openFor(job.id);
      if (r) {
        node = el('div', { class: 'card requests-card requests-on-job', id: 'job-request-line', role: 'region', 'aria-label': 'Request' });
        const ul = el('ul', { class: 'requests-list' }, [ownerItem(r, job, { openJob: false })]);
        node.appendChild(ul);
      }
    } else {
      const r = mineFor(job.id);
      if (r) {
        const to = lower(r.toAssignee) === me() ? 'give it to you' : `give to ${shortOf(r.toAssignee)}`;
        const waiting = r.pending === 'make';
        const words = waiting
          ? `Waiting to send: ${to}. ${waitWords(r)}`
          : `Waiting for the owner: ${to}.`;
        const cancelBtn = el('button', { type: 'button', class: 'btn btn-secondary requests-cancel', 'data-cancel': r.id, text: 'Cancel' });
        cancelBtn.addEventListener('click', () => guarded(() => cancel(r.id)));
        node = el('div', { class: `requests-waiting${waiting ? ' requests-unsent' : ''}`, id: 'job-request-line', role: 'status' }, [
          el('span', { class: 'requests-waiting-text', text: words }),
          cancelBtn,
        ]);
        if (r.note) node.insertBefore(el('span', { class: 'requests-waiting-note', text: `“${r.note}”` }), cancelBtn);
      }
    }
    if (!node) return null;
    const notice = document.getElementById('job-readonly-notice');
    if (notice && notice.parentNode === content) content.insertBefore(node, notice.nextSibling);
    else content.insertBefore(node, content.firstChild);
    return node;
  }

  // A few words for a job's block in the diary, or ''.
  function diaryMark(job) {
    if (!job || isSub()) return '';
    if (isOwner()) {
      const r = openFor(job.id);
      if (!r) return '';
      const to = lower(r.toAssignee) === lower(r.requestedByEmail) ? 'for this job' : `to give it to ${shortOf(r.toAssignee)}`;
      return `🙋 ${shortOf(r.requestedByEmail)} asks ${to}`;
    }
    const r = mineFor(job.id);
    if (!r) return '';
    return `🙋 Asked: ${lower(r.toAssignee) === me() ? 'give it to you' : `give to ${shortOf(r.toAssignee)}`}`;
  }

  // Redrawn wherever it shows when the requests change.
  document.addEventListener('scope-job-requests', () => {
    renderHome().catch(() => {});
    const v = document.getElementById('view-job');
    if (lineJobId && v && !v.classList.contains('hidden') && window.DB) {
      const id = lineJobId;
      window.DB.getJob(id).then((j) => { if (lineJobId === id) renderJobLine(j); }).catch(() => {});
    }
  });
  // A change of who is signed in (or the role being read) changes whose list.
  document.addEventListener('scope-access-changed', () => emit());
  // No send of its own when signal comes back (v217 review, R217 P6): sync.js
  // runs a sync then, and it sends requests AFTER the jobs, so a request
  // about a job made with no signal never reaches the server before its job.

  // ---------- the demo ----------
  // One sample request from Alex (the made-up technician) to the owner, so
  // the card can be seen. demo.js calls this with the job it made.
  function seedDemo(jobId, opts) {
    if (!window.IS_DEMO || !jobId) return;
    const o = opts || {};
    const now = Date.now();
    const rest = list().filter((r) => r.id !== 'jr_demo_0001');
    rest.push({
      id: 'jr_demo_0001', jobId, requestedBy: 'demo-alex', requestedByEmail: o.from || 'alex@samplepest.example',
      fromAssignee: o.from || 'alex@samplepest.example', toAssignee: o.to || 'sam@samplepest.example',
      note: o.note || '', status: 'open', createdAt: now - 20 * 60000, updatedAt: now - 20 * 60000,
      decidedAt: null, decidedByEmail: '', pending: null, told: true, sent: true,
    });
    save(rest);
    emit();
  }

  window.JobRequests = {
    all, openList, openFor, mineFor, ask, cancel, approve, decline, sync, flush, stillApplies, recheckJob,
    card, renderHome, renderJobLine, diaryMark, outcomeLine, MAX_NOTE, TABLE,
    // The suite only.
    _reset: () => { save([]); memo = { key: null, list: [] }; try { localStorage.removeItem(storeKey()); } catch (e) { /* none */ } lines = []; saidMissing = false; missingUntil = 0; },
    _resetMissing: () => { saidMissing = false; missingUntil = 0; },
    _useClient: (c) => { testClient = c || null; memo = { key: null, list: [] }; },
    _seedDemo: seedDemo,
  };
})();
