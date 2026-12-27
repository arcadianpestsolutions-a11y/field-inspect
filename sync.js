// Cloud sync layer — talks to Supabase so job details, report data, photos
// and invoices are available from any signed-in device.
//
// The header used to say "photos and video stay local-only, by design". That
// stopped being true at migration 004, which added the captures
// tables and the inspection-media storage bucket: metadata rows go to
// Postgres and the bytes go to storage. Left uncorrected, that one stale
// sentence is the difference between believing your photos are backed up and
// knowing they are.
//
// Every push is best-effort: if it fails (offline, etc.) it's silently
// skipped and reconciled by the next pullAll(), which does a full two-way
// sync using "most recently updated wins". A collection that cannot sync at
// all no longer aborts the ones after it — see fullSync.
(() => {
  'use strict';

  // ---------- What the technician reads when sync goes wrong ----------
  // Deliberately above the test/demo and configuration guards below:
  // these are pure text, they depend on nothing, and the suite has to be
  // able to assert on the exact wording without a live Supabase session.
  // The whole-sync failure case: jobs or reports themselves would not load.
  // Those two are the spine — a capture references a job, a report belongs to
  // one — so unlike the collections below, there is no sensible way to carry
  // on without them.
  function fatalSyncText(err) {
    const msg = (err && (err.message || err.details)) || String(err || '');
    if (err && err.code === '42501') {
      return 'Signed in, but this account cannot reach your business\'s records yet. '
        + 'Everything you do is saved on this device in the meantime. '
        + `Tell Scope support in Help > Report a problem (${msg}).`;
    }
    if (/fetch|network|Failed to fetch|NetworkError/i.test(msg)) {
      return 'Could not connect to Scope. Your work is saved on this device '
        + 'and will back up on its own once you have signal.';
    }
    if (/JWT|token|session|expired/i.test(msg)) {
      return 'Your login has expired. Log out and back in to start backing up '
        + 'again — nothing on this device is lost in the meantime.';
    }
    return 'Backup did not run this time. Your work is saved on this device '
      + 'and the app will try again shortly.';
  }

  // What a technician sees when a table refuses to sync. The raw Postgres
  // string ("permission denied for table captures") tells them nothing they
  // can act on, and worse, it reads like the photos are gone — the one thing
  // that is never true here, because every capture is already written to
  // IndexedDB on the device before sync is even attempted.
  // Plural throughout: the sentence is always "Your X are saved on this
  // device", and "your video are saved" is the kind of thing a client would
  // notice if it ever made it onto a report.
  const TABLE_NAMES = { captures: 'photos', invoices: 'invoices' };

  function syncFailureText(failed) {
    const names = failed.map((f) => TABLE_NAMES[f.table] || f.table);
    const what = names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    // 42501 is Postgres for "no privilege on this table". It is a setup
    // problem on the server, not something a retry or a reinstall fixes, so
    // say so plainly and name the tables for whoever has to fix it.
    const denied = failed.filter((f) => f.error && f.error.code === '42501');
    if (denied.length === failed.length) {
      return `Your ${what} are saved on this device but aren't backing up yet — `
        + `this login doesn't have permission to upload them. Nothing is lost. `
        + `Tell Scope support in Help > Report a problem (${denied.map((f) => f.table).join(', ')}: 42501).`;
    }
    const offline = failed.some((f) => /fetch|network|Failed to fetch/i.test(
      (f.error && (f.error.message || f.error.details)) || ''));
    if (offline) {
      return `Your ${what} are saved on this device. Scope couldn't connect, `
        + `so they'll upload next time you have signal.`;
    }
    return `Your ${what} are saved on this device but didn't back up this time. `
      + `The app will try again automatically.`;
  }

  window.SyncMessages = { syncFailureText, fatalSyncText };

  // ---------- Reading a whole table ----------
  // Above the test/demo guard below, for the same reason the message builders
  // are: this is the one piece of sync that can be tested without a live
  // Supabase session, and an off-by-one in a page window is exactly the kind
  // of bug that hides for months and then loses records.
  //
  // PostgREST answers a plain select('*') with at most max-rows rows — 1000 on
  // a default Supabase project — and says nothing at all about having
  // truncated the answer. No error, no flag, no header this client reads. You
  // simply get fewer rows than exist.
  //
  // On a two-way sync that silence is not merely incomplete, it is
  // destructive, in three separate ways:
  //
  //   1. Every row past the cap looks ABSENT FROM THE SERVER to the push-back
  //      branches in pullAll, so this device re-uploads all of them, forever,
  //      on every single sync.
  //   2. A tombstone past the cap is never read, so the record it condemns is
  //      never deleted locally and gets pushed straight back up — the exact
  //      resurrection bug tombstones were built to stop.
  //   3. enforceTombstones only ever sees the truncated page, so it cannot
  //      re-delete a resurrected row it was never shown.
  //
  // So nothing here asks for "everything" in one request. Paging needs a
  // deterministic order or pages silently overlap and skip rows, and
  // updated_at is not unique, so each table is paged by its primary key.
  //
  // A row another device inserts WHILE this is paging can still shift a later
  // page by one and skip a row. That is accepted and self-healing: the next
  // sync picks it up. Truncation was neither.
  const PAGE_ROWS = 1000;
  // A stop, not a limit. If a server ever ignored .range() every page would
  // come back full and the loop would never end; 100k rows is far past
  // anything this business will hold, so hitting it means something is wrong.
  const MAX_PAGES = 100;

  const TABLE_KEYS = {
    jobs: ['id'],
    reports: ['job_id'],
    captures: ['id'],
    invoices: ['id'],
    swms: ['id'],
    leads: ['id'],
    clients: ['id'],
    deletions: ['table_name', 'record_id'], // composite — neither half is unique alone
  };

  // Takes the client rather than closing over it, so the suite can hand it a
  // double. Throws on error instead of returning one: a half-read table must
  // not be mistaken for a complete one by the caller.
  async function fetchAllRows(client, table, opts) {
    const keys = TABLE_KEYS[table] || ['id'];
    const rows = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      // A subcontractor's jobs come from a function, not the table (v166): it
      // hands over only the jobs assigned to them, with the client's email
      // blanked. Paged and ordered exactly like a table.
      let query = (opts && opts.rpc) ? client.rpc(opts.rpc).select('*')
        : client.from(table).select((opts && opts.columns) || '*');
      for (const key of keys) query = query.order(key, { ascending: true });
      const from = page * PAGE_ROWS;
      const { data, error } = await query.range(from, from + PAGE_ROWS - 1);
      if (error) throw error;
      const batch = data || [];
      for (const row of batch) rows.push(row);
      // A short page is the end of the table. A full one might not be.
      if (batch.length < PAGE_ROWS) return rows;
    }
    console.warn(`[sync] stopped reading ${table} at ${rows.length} rows after ${MAX_PAGES} pages.`);
    return rows;
  }

  // v251 (audit OPS-3): full rows for these ids only, a few at a time, each
  // lot handed on and let go before the next is read: a cheap phone never
  // holds every report at once.
  const ROWS_AT_ONCE = 40;
  async function eachRowOf(client, table, ids, use, size) {
    const key = (TABLE_KEYS[table] || ['id'])[0];
    const n = size || ROWS_AT_ONCE;
    for (let i = 0; i < ids.length; i += n) {
      const { data, error } = await client.from(table).select('*').in(key, ids.slice(i, i + n));
      if (error) throw error;
      await use(data || []);
    }
  }
  // Which reports to download. `seen` holds, for each one this phone and the
  // server agreed on, the server's stamp then and this phone's own
  // (changed_at, migration 088; updatedAt). Skipped only when neither has
  // moved and nothing of it waits to be sent: anything unknown is read.
  function reportsToRead({ index, here, seen, dead, waiting }) {
    return index.filter((r) => {
      if (dead && dead.has(r.job_id)) return false;
      const s = seen[r.job_id];
      return !(s && r.changed_at && s[0] === r.changed_at && here.has(r.job_id) && s[1] === here.get(r.job_id)
        && !(waiting && waiting(r.job_id)));
    }).map((r) => r.job_id);
  }

  window.SyncPaging = { fetchAllRows, eachRowOf, reportsToRead, PAGE_ROWS, MAX_PAGES, TABLE_KEYS };

  // ---------- Subcontractors (v166, migration 048) ----------
  // Pure, and above the test/demo guard so the suite can reach it.
  //
  // A subcontractor has one membership row per host business. This picks the
  // one that decides what the app shows: a business that has approved them
  // comes first, then one still deciding, then whichever answered last.
  function pickHost(hosts) {
    const list = (Array.isArray(hosts) ? hosts : []).filter((h) => h && h.orgId && h.status);
    if (!list.length) return null;
    const by = (status) => list.find((h) => h.status === status);
    const h = by('active') || by('pending') || list[list.length - 1];
    return {
      subId: h.subId || '',
      orgId: h.orgId,
      status: h.status,
      business: h.business || {},
      me: h.me || {},
      agreementVersion: h.agreementVersion || 0,
      agreementAcceptedAt: h.agreementAcceptedAt || null,
    };
  }

  // v237 review (R2-1): who last saved a job (created_by: every save sends
  // it) and who booked it. booked_by (migration 080) is set by the server
  // when the row is made and never changes. Without 080 yet, created_by is
  // the booker only while the job has not been saved again since it was
  // made; otherwise who booked it is not known (and nothing is announced).
  function whoBookedJob(r) {
    const by = r && r.created_by ? String(r.created_by) : '';
    let bookedBy = '';
    if (r && Object.prototype.hasOwnProperty.call(r, 'booked_by')) bookedBy = r.booked_by ? String(r.booked_by) : '';
    else if (by && Number(r.updated_at) > 0 && Number(r.updated_at) === Number(r.created_at)) bookedBy = by;
    return { by, bookedBy };
  }

  // Which jobs leave a subcontractor's phone: ones the server no longer lists
  // for them (reassigned, or their access ended) that this phone had already
  // synced. A job made here and not yet uploaded has no agreed copy and stays.
  function jobsNoLongerMine(localJobs, remoteJobs, hasBase) {
    const remoteIds = new Set((remoteJobs || []).map((r) => r.id));
    return (localJobs || []).filter((j) => !remoteIds.has(j.id) && hasBase(j.id)).map((j) => j.id);
  }

  // ---------- What a subcontractor is not given in a report (v218, B19) ----------
  // A subcontractor is never given the client's email (sub_my_jobs blanks it
  // on the job). It also sits in the report: in Client Details, and in the
  // history line of any change made to it. A report started before the job
  // was handed over, or edited by the office before a send-back, carries it.
  // So it is blanked here whenever a subcontractor's phone takes a report in,
  // and never sent back up blank over the business's copy.
  //
  // Migration 066 does the same on the server (sub_my_reports and
  // sub_save_report). Until it is applied the table still hands the row over
  // whole, so the phone blanks it before storing anything, and when saving
  // puts back the business's own value from the server first: a blank from a
  // subcontractor must never wipe the address the business holds.
  //
  // Blanked to '' on both sides, the same as the server does, so a history
  // line blanked here and one blanked there are the same line.
  const SUB_HIDDEN_FIELD = 'clientEmail';
  function scrubEntry(e) {
    if (!e || typeof e !== 'object' || e.fieldId !== SUB_HIDDEN_FIELD) return e;
    return { ...e, from: '', to: '' };
  }
  // A report row from the server (snake_case), as a subcontractor may hold it.
  function scrubReportRowForSub(row) {
    if (!row || typeof row !== 'object') return row;
    const out = { ...row };
    const cd = out.sections && out.sections.clientDetails;
    if (cd && typeof cd === 'object' && cd[SUB_HIDDEN_FIELD] !== undefined) {
      out.sections = { ...out.sections, clientDetails: { ...cd, [SUB_HIDDEN_FIELD]: '' } };
    }
    if (Array.isArray(out.audit_log)) out.audit_log = out.audit_log.map(scrubEntry);
    return out;
  }
  // The same for a report on this phone (camelCase). Returns true when it changed.
  function scrubLocalReportForSub(report) {
    if (!report || typeof report !== 'object') return false;
    let changed = false;
    const cd = report.sections && report.sections.clientDetails;
    if (cd && typeof cd === 'object' && cd[SUB_HIDDEN_FIELD]) {
      report.sections.clientDetails = { ...cd, [SUB_HIDDEN_FIELD]: '' };
      changed = true;
    }
    if (Array.isArray(report.auditLog)) {
      report.auditLog = report.auditLog.map((e) => {
        const s = scrubEntry(e);
        if (s !== e && (e.from || e.to)) changed = true;
        return s;
      });
    }
    return changed;
  }
  // The row a subcontractor's phone sends, before migration 066: the
  // business's client email (read from the server's copy) put back, and the
  // blanked history lines left out. The server keeps every history line it
  // already has (migration 050 merges them back), so the business's own
  // lines, with the address, stay exactly as they were.
  function subPushRow(row, storedEmail) {
    const out = { ...row };
    if (storedEmail && out.sections && typeof out.sections === 'object') {
      const cd = (out.sections.clientDetails && typeof out.sections.clientDetails === 'object') ? out.sections.clientDetails : {};
      out.sections = { ...out.sections, clientDetails: { ...cd, [SUB_HIDDEN_FIELD]: storedEmail } };
    }
    if (Array.isArray(out.audit_log)) out.audit_log = out.audit_log.filter((e) => !(e && e.fieldId === SUB_HIDDEN_FIELD));
    // Not a subcontractor's to set: when it was emailed is the business's.
    delete out.email_provider_id;
    delete out.emailed_at;
    delete out.email_status;
    return out;
  }
  // A database without migration 066 has neither function.
  function isMissingFunction(error) {
    if (!error) return false;
    const code = String(error.code || '');
    const msg = String(error.message || '');
    return code === 'PGRST202' || code === '42883' || /could not find the function|function .* does not exist/i.test(msg);
  }
  let subReportFnsMissing = false;
  // Every report a subcontractor's phone takes in, blanked. Handed its client
  // so the suite can drive it with a stand-in.
  async function fetchReportsForSub(client) {
    if (!subReportFnsMissing) {
      try {
        return (await fetchAllRows(client, 'reports', { rpc: 'sub_my_reports' })).map(scrubReportRowForSub);
      } catch (e) {
        if (!isMissingFunction(e)) throw e;
        subReportFnsMissing = true;
      }
    }
    return (await fetchAllRows(client, 'reports')).map(scrubReportRowForSub);
  }
  // Saves one report row from a subcontractor's phone. Answers like an
  // upsert with .select('job_id'): { data: [{ job_id }] } when stored, an
  // empty list when the server would not take it, or { error }.
  async function saveReportForSub(client, row) {
    if (!subReportFnsMissing) {
      const { data, error } = await client.rpc('sub_save_report', { p: row });
      if (!error) return { data: data ? [{ job_id: data }] : [], error: null };
      if (!isMissingFunction(error)) return { data: null, error };
      subReportFnsMissing = true;
    }
    const { data: stored, error: readError } = await client.from('reports')
      .select('email:sections->clientDetails->>clientEmail').eq('job_id', row.job_id).maybeSingle();
    if (readError) return { data: null, error: readError };
    const storedEmail = stored && typeof stored.email === 'string' ? stored.email : '';
    return client.from('reports').upsert(subPushRow(row, storedEmail)).select('job_id');
  }

  window.SyncSub = {
    pickHost, jobsNoLongerMine, whoBookedJob,
    scrubReportRowForSub, scrubLocalReportForSub, subPushRow, fetchReportsForSub, saveReportForSub,
    // For the suite: start each test as a phone that has not yet asked.
    resetSubReportCheck: () => { subReportFnsMissing = false; },
  };

  // ---------- What has not reached the server (v245, audit DATA-2) ----------
  // The sync bar said "All backed up" when a job, report, invoice or client
  // had not reached the server: what a push answered was thrown away, and a
  // refusal the server gives at every sync was covered by the "synced" set
  // at the end of it. Now every push of these four is noted here before it
  // goes (so one cut off by the app closing still counts after a restart)
  // and settled by its answer: taken clears it, anything else leaves it
  // waiting. A pull that finds this phone and the server agree on the record
  // clears it too. That is "newer than what the server is known to hold":
  // the sync base plus what the server has since taken.
  // Kept on this device (localStorage), table, id, stamp and why only (and,
  // for a refused invoice, the sentence that says what to do, which names
  // only its invoice number): no names, addresses or contents. Counting
  // reads it; nothing here sends anything or tries again, so it cannot start
  // a retry storm. A record is tried again only by the next sync, once, as
  // before.
  // One list per database, as db.js chooses (review R2-2): the demo and the
  // suite count their own records, and opening the demo in the same browser
  // used to drop every real entry (none of them is in the demo's database).
  const WAITING_KEY = window.IS_TEST ? 'scope.waiting.v1.test'
    : window.IS_DEMO ? 'scope.waiting.v1.demo'
    : 'scope.waiting.v1';
  const WAITING_TABLES = ['jobs', 'reports', 'invoices', 'clients'];
  const WAITING_GETTERS = { jobs: 'getJob', reports: 'getReport', invoices: 'getInvoice', clients: 'getClient' };
  let waitingMap = null;
  let waitingSaveTimer = null;
  // This page's pushes still on their way (key -> how many): not counted,
  // they are the "Syncing" the bar already says. A mark left by a page that
  // closed mid-push is not in here, so it counts.
  const waitingInFlight = new Map();
  // The newest stamp the server took per record, this session: an older
  // push answering late never marks a record the server already holds newer.
  const waitingTaken = new Map();
  const waitingKey = (table, id) => `${table}|${id}`;
  function waitingAll() {
    if (!waitingMap) {
      try { waitingMap = JSON.parse(localStorage.getItem(WAITING_KEY) || '{}'); } catch (e) { waitingMap = {}; }
      if (!waitingMap || typeof waitingMap !== 'object' || Array.isArray(waitingMap)) waitingMap = {};
    }
    return waitingMap;
  }
  function saveWaitingNow() {
    if (waitingSaveTimer) { clearTimeout(waitingSaveTimer); waitingSaveTimer = null; }
    try { localStorage.setItem(WAITING_KEY, JSON.stringify(waitingAll())); } catch (e) { /* private window: kept for this session */ }
  }
  // A burst of pushes (a calendar import sends thousands) is written once.
  function saveWaitingSoon() {
    if (!waitingSaveTimer) waitingSaveTimer = setTimeout(saveWaitingNow, 250);
  }
  try { window.addEventListener('pagehide', saveWaitingNow); } catch (e) { /* no window events */ }
  function tellWaiting() {
    try { if (window.SyncState && typeof window.SyncState.refreshRecords === 'function') window.SyncState.refreshRecords(); } catch (e) { /* nothing listening */ }
  }
  // why: 'sending' (written before a push goes), 'failed' (no signal, a
  // server fault), 'refused' (the server's rules said no) or 'offline'.
  function noteWaiting(table, id, stamp, why) {
    if (!id || !WAITING_TABLES.includes(table)) return;
    const m = waitingAll();
    const k = waitingKey(table, id);
    const was = m[k];
    const why2 = why || 'failed';
    m[k] = { at: Math.max(Number(stamp) || 0, was ? Number(was.at) || 0 : 0), why: why2 };
    // A refusal's own sentence stays while the record is still refused (or
    // on its way again): review R2-3.
    if (was && was.words && (why2 === 'refused' || why2 === 'sending')) m[k].words = was.words;
    saveWaitingSoon();
  }
  // The sentence a refusal said (an invoice's: "... Ask the office to check
  // that job."), kept with its record so every later sync, and the next
  // start, can still say what to do, not only "would not take a change"
  // (review R2-3). Only onto a record already waiting.
  function noteWaitingWords(table, id, words) {
    if (!id || !WAITING_TABLES.includes(table) || !words) return;
    const m = waitingAll();
    const k = waitingKey(table, id);
    if (!m[k]) return;
    m[k].words = String(words).slice(0, 400);
    saveWaitingSoon();
  }
  // Cleared when the server holds this version or a later one. A change
  // made here while this one was on its way still waits.
  function clearWaiting(table, id, stamp) {
    const m = waitingAll();
    const k = waitingKey(table, id);
    const was = m[k];
    if (!was) return false;
    if (stamp != null && (Number(was.at) || 0) > (Number(stamp) || 0)) return false;
    delete m[k];
    saveWaitingSoon();
    return true;
  }
  // A push's answer as one word: 'ok' and 'skip' (not this phone's to send,
  // e.g. a subcontractor's submitted report) clear; the rest wait.
  function waitingKind(answer) {
    if (answer === 'ok' || answer === true) return 'ok';
    if (answer === 'closed' || answer === 'skip') return 'skip';
    if (answer === 'refused') return 'refused';
    if (answer === 'offline' || answer === undefined) return 'offline';
    return 'failed';
  }
  // Runs one push and settles its record by the answer. send() is called
  // once; kindOf(answer) may say what the answer means for this table.
  async function trackPush(table, id, stamp, send, kindOf) {
    if (!id || !WAITING_TABLES.includes(table)) return send();
    const k = waitingKey(table, id);
    const at = Number(stamp) || 0;
    const counted = !!waitingAll()[k] && !waitingInFlight.has(k);
    noteWaiting(table, id, at, 'sending');
    waitingInFlight.set(k, (waitingInFlight.get(k) || 0) + 1);
    let kind = 'failed';
    try {
      const answer = await send();
      try { kind = kindOf ? await kindOf(answer) : waitingKind(answer); } catch (e) { kind = 'failed'; }
      return answer;
    } finally {
      const left = (waitingInFlight.get(k) || 1) - 1;
      if (left > 0) waitingInFlight.set(k, left); else waitingInFlight.delete(k);
      if (kind === 'ok' || kind === 'skip') {
        if (kind === 'ok') waitingTaken.set(k, Math.max(waitingTaken.get(k) || 0, at));
        clearWaiting(table, id, at);
      } else if ((waitingTaken.get(k) || 0) >= at && at) {
        // The server already took this version or a later one.
        clearWaiting(table, id, at);
      } else {
        noteWaiting(table, id, at, kind);
      }
      if (counted || waitingAll()[k]) tellWaiting();
    }
  }
  // A pull settled the record: this phone and the server now agree on it
  // (taken from the server, or the same on both).
  function settleWaiting(table, id, stamp) {
    if (!WAITING_TABLES.includes(table)) return;
    if (clearWaiting(table, id, stamp)) tellWaiting();
  }
  // What waits, by table, for the sync bar. A record no longer on this
  // phone (deleted, or taken off a subcontractor's phone) is dropped.
  async function waitingRecords() {
    const m = waitingAll();
    const out = { jobs: 0, reports: 0, invoices: 0, clients: 0, refused: 0, total: 0, words: '' };
    const DBx = window.DB;
    let dropped = false;
    let wordsAt = -1;
    for (const k of Object.keys(m)) {
      const cut = k.indexOf('|');
      const table = k.slice(0, cut);
      const id = k.slice(cut + 1);
      if (!WAITING_TABLES.includes(table) || !id) { delete m[k]; dropped = true; continue; }
      if (waitingInFlight.has(k)) continue;
      let here = true;
      try {
        const get = WAITING_GETTERS[table];
        if (DBx && typeof DBx[get] === 'function') here = !!(await DBx[get](id));
        if (here && DBx && typeof DBx.isDeleted === 'function' && await DBx.isDeleted(table, id)) here = false;
      } catch (e) { here = true; }
      if (!m[k]) continue;
      if (!here) { delete m[k]; dropped = true; continue; }
      out[table] += 1;
      out.total += 1;
      if (m[k].why === 'refused') {
        out.refused += 1;
        // The newest refusal's own sentence, if it said one.
        if (m[k].words && (Number(m[k].at) || 0) > wordsAt) { out.words = m[k].words; wordsAt = Number(m[k].at) || 0; }
      }
    }
    if (dropped) saveWaitingSoon();
    return out;
  }
  const REFUSED_WORDS = 'A change made on this phone was refused. It is still saved here.';
  // What a finished sync says. A table that did not sync at all, or a record
  // the server refused, leaves it "partial" with the reason; a record that
  // only failed to send is counted by the bar ("1 job still to upload"), as
  // photos are. Never "synced" with nothing said while a record waits.
  async function finishedSyncStatus({ failedTables, refusalNote, now }) {
    const at = now || Date.now();
    if (failedTables && failedTables.length) return { state: 'partial', lastSyncedAt: at, error: syncFailureText(failedTables) };
    const w = await waitingRecords();
    if (w.refused) return { state: 'partial', lastSyncedAt: at, error: refusalNote || w.words || REFUSED_WORDS };
    return { state: 'synced', lastSyncedAt: at, error: null };
  }
  window.SyncWaiting = {
    track: trackPush,
    note: noteWaiting,
    clear: clearWaiting,
    words: noteWaitingWords,
    key: WAITING_KEY,
    settle: settleWaiting,
    has: (table, id) => !!waitingAll()[`${table}|${id}`],
    records: waitingRecords,
    finishedStatus: finishedSyncStatus,
    kind: waitingKind,
    // For the suite: what is kept, and a clean start.
    saved: () => { saveWaitingNow(); try { return JSON.parse(localStorage.getItem(WAITING_KEY) || '{}'); } catch (e) { return {}; } },
    reset: () => { waitingMap = {}; waitingInFlight.clear(); waitingTaken.clear(); saveWaitingNow(); tellWaiting(); },
    REFUSED_WORDS,
  };

  // ---------- Reconciling a table, record by record (sync-merge.js) ----------
  // Replaces "whichever whole record was saved last wins". For every record on
  // both sides it asks SyncMerge what changed since the version both last agreed
  // on (the base): one side changed -> take it; both changed -> merge field by
  // field, and report any field both changed differently as a clash. A record
  // this device has never seen in agreement before falls back to the old rule.
  // Captures (photos) keep the old rule: their content is bytes, not fields.
  let syncConflicts = [];
  // adopt(local, remoteLocal) (v209, invoices only): fields only the server
  // writes (the Square copy, and Square's "paid") are taken from the cloud
  // before anything is compared, so no copy on this phone, however new its
  // stamp, can send an older value of them back. Returns the record to use
  // (written here first if it changed), or the same object when nothing did.
  async function reconcileTable({ table, remoteRows, localRows, remoteId, localId, toLocal, putRaw, push, dead, label, adopt }) {
    const merge = window.SyncMerge;
    const remoteById = new Map(remoteRows.map((r) => [remoteId(r), r]));
    const localById = new Map(localRows.map((l) => [localId(l), l]));
    for (const [id, r] of remoteById) {
      if (dead && dead.has(id)) continue;
      let local = localById.get(id);
      const remoteLocal = toLocal(r, local);
      if (local && adopt) {
        const adopted = adopt(local, remoteLocal);
        if (adopted && adopted !== local) { await putRaw(adopted); local = adopted; }
      }
      if (!local) {
        await putRaw(remoteLocal);
        await DB.setSyncBase(table, id, remoteLocal).catch(() => {});
        continue;
      }
      if (!merge) {
        // A half-updated page without sync-merge.js: the old rule, exactly.
        if ((r.updated_at || 0) > (local.updatedAt || 0)) await putRaw(remoteLocal);
        else if ((local.updatedAt || 0) > (r.updated_at || 0) && !(await DB.isDeleted(table, id))) await push(local);
        continue;
      }
      const base = await DB.getSyncBase(table, id).catch(() => null);
      const d = merge.reconcile({ local, remote: remoteLocal, base });
      if (d.action === 'pull') {
        await putRaw(remoteLocal);
        await DB.setSyncBase(table, id, remoteLocal).catch(() => {});
        // v245 (DATA-2): the server's copy is the one here now.
        settleWaiting(table, id, local.updatedAt);
      } else if (d.action === 'push') {
        if (await DB.isDeleted(table, id)) continue;
        // Only this phone changed it, but the cloud's copy may carry a later stamp
        // (saved there without changing anything that matters). Send it stamped
        // later than the cloud's, so a device still on "later wins" takes it too.
        const rt = Number(r.updated_at) || 0;
        if ((Number(local.updatedAt) || 0) <= rt) {
          const restamped = { ...local, updatedAt: rt + 1 };
          await putRaw(restamped);
          await push(restamped);
        } else {
          await push(local);
        }
      } else if (d.action === 'merge') {
        await putRaw(d.merged);
        await push(d.merged);
        const name = label ? label(d.merged) : '';
        d.conflicts.forEach((c) => syncConflicts.push({ table, id, label: name, at: Date.now(), ...c }));
      } else {
        if (!base || !merge.sameValue(base, remoteLocal)) {
          // Both sides agree: this is the new base.
          await DB.setSyncBase(table, id, remoteLocal).catch(() => {});
        }
        // v245 (DATA-2): nothing of this phone's copy is missing there.
        settleWaiting(table, id, local.updatedAt);
      }
    }
    // Records only this device has: new here, or deleted there (the tombstone says which).
    for (const [id, l] of localById) {
      if (remoteById.has(id)) continue;
      if (await DB.isDeleted(table, id)) continue;
      await push(l);
    }
  }

  // Exposed so the merge can be tested with a fake table, no cloud needed.
  window.SyncReconcile = {
    reconcileTable,
    conflicts: () => syncConflicts.slice(),
    reset: () => { syncConflicts = []; },
  };

  // ---------- A save, against what the server holds now (v249, DATA-1) ----------
  // A save used to send this phone's whole copy, so a phone that had not
  // synced for an hour put back everything someone else had changed since,
  // with no clash shown. Now the server's copy is read first and the two are
  // merged field by field, as a sync does, from the version both last agreed
  // on. Only the server gets the merged copy: what is on this phone may be
  // open on screen, so it changes at the next sync, as before. So the base
  // kept afterwards is this phone's OWN copy as sent: against it, the next
  // sync sees "only the server changed" and takes the merged one, and the
  // next save sees only what was typed since.
  // One save of a record at a time, in the order they were made.
  //   fetchRow() -> the server's row, null (not there yet), or throws
  //   toLocal(row, local), toRow(local), adopt as for reconcileTable
  //   send(record) -> { ok, answer, sent }
  // Returns send's answer, or `failed` when the server could not be read:
  // sending blind is what this stops, and the next sync sends it.
  const freshQueue = new Map();
  function inTurn(key, run) {
    const before = freshQueue.get(key) || Promise.resolve();
    const mine = before.catch(() => {}).then(run);
    freshQueue.set(key, mine);
    const done = () => { if (freshQueue.get(key) === mine) freshQueue.delete(key); };
    mine.then(done, done);
    return mine;
  }
  // What to send for `record`: { record, row, conflicts }, record null when
  // the server's copy already has everything.
  async function freshCopy({ table, id, record, fetchRow, toLocal, adopt }) {
    const row = await fetchRow();
    const merge = window.SyncMerge;
    if (!row || !merge) return { record, row, conflicts: [] };
    const remote = toLocal(row, record);
    const local = adopt ? adopt(record, remote) : record;
    const base = await DB.getSyncBase(table, id).catch(() => null);
    const d = merge.reconcile({ local, remote, base });
    if (d.action === 'pull') return { record: null, row, conflicts: [] };
    if (d.action === 'merge') return { record: d.merged, row, conflicts: d.conflicts };
    const rt = Number(row.updated_at) || 0;
    return { record: (Number(local.updatedAt) || 0) <= rt ? { ...local, updatedAt: rt + 1 } : local, row, conflicts: [] };
  }
  async function noteSent({ table, id, own, row, conflicts, label, toLocal, toRow }) {
    await DB.setSyncBase(table, id, toLocal({ ...(row || {}), ...toRow(own) }, own)).catch(() => {});
    if (conflicts && conflicts.length && window.SyncConflicts) {
      window.SyncConflicts.record(conflicts.map((c) => ({ table, id, label: label ? label(own) : '', at: Date.now(), ...c })));
    }
  }
  function freshSave(o) {
    return inTurn(`${o.table}:${o.id}`, async () => {
      let f;
      try { f = await freshCopy(o); } catch (e) {
        console.warn('[sync] could not read the server\'s copy first, will retry on next sync:', (e && e.message) || e);
        return o.failed;
      }
      if (!f.record) return o.same;
      const res = await o.send(f.record);
      // An invoice may be given its number on the way.
      if (res.ok) await noteSent({ ...o, ...f, own: f.record === o.record && res.sent ? res.sent : o.record });
      return res.answer;
    });
  }
  window.SyncFresh = { freshSave, freshCopy, noteSent, inTurn };

  // ---------- Pushing one invoice (v209) ----------
  // Above the test/demo guard, and handed its client, so the suite can drive
  // it with a stand-in. Since v209 a technician stores the invoices of their
  // own jobs (migration 057), and the server refuses the rest: an invoice
  // whose job has since gone to someone else, or any invoice from a business
  // whose database does not have 057 yet. A refusal is not a failure to
  // retry: asked again it says the same thing, every sync, for ever. So it is
  // remembered against that version of the invoice and not sent again until
  // the invoice is changed. The invoice itself stays on the device, untouched.
  //
  // Which columns the database has (migrations 014, 035, 047): found out from
  // the first refusal and left off from then on.
  const invoiceColumns = { extraMissing: false, paidMissing: false, paidMethodMissing: false, sentChangesMissing: false, unpaidMissing: false };
  const INVOICE_REFUSED_KEY = 'scope.invoice-refused.v1';
  const readRefused = () => { try { return JSON.parse(localStorage.getItem(INVOICE_REFUSED_KEY) || '{}') || {}; } catch (e) { return {}; } };
  const writeRefused = (m) => { try { localStorage.setItem(INVOICE_REFUSED_KEY, JSON.stringify(m)); } catch (e) { /* private window: asked again next sync */ } };
  const invoiceStamp = (inv) => Number((inv && (inv.updatedAt || inv.createdAt)) || 0);
  // Kept per login (v209 review): another person signing in on this phone is
  // asked afresh. v216: and per context, what the refusal hung on (who the
  // job is assigned to, and whether the owner lets this technician invoice
  // jobs nobody is assigned to): once the job is given to them, or the owner
  // switches that back on, it is sent again by itself, unchanged.
  const refusedFor = (inv, userId, context) => (context
    ? `${invoiceStamp(inv)}|${userId || ''}|${context}`
    : `${invoiceStamp(inv)}|${userId || ''}`);
  function refusedBefore(inv, userId, context) {
    const m = readRefused();
    return Object.prototype.hasOwnProperty.call(m, inv.id) && String(m[inv.id]) === refusedFor(inv, userId, context);
  }
  function rememberRefused(inv, userId, context) { const m = readRefused(); m[inv.id] = refusedFor(inv, userId, context); writeRefused(m); }
  // The context for a technician's invoice on `job` (v216): '' for the owner,
  // whose refusals hang on nothing a switch changes. The owner's switch is
  // part of it only for a job nobody is assigned to (v216 review: on a job
  // given to someone else it changes nothing, and flipping it sent such an
  // invoice again and said the same thing again).
  function refusalContext(job, who) {
    if (!who || who.admin) return '';
    const assigned = String((job && job.assignedTo) || '').trim().toLowerCase();
    return assigned || `-|${who.unassigned === false ? 0 : 1}`;
  }
  // Said once per invoice for what it hangs on (v216 review), not once per
  // saved version: an invoice screen saves a second after each pause in
  // typing, and every one of those versions was refused and said again.
  // Asked afresh once it is stored, or its context changes.
  const INVOICE_TOLD_KEY = 'scope.invoice-refusal-told.v1';
  const readTold = () => { try { return JSON.parse(localStorage.getItem(INVOICE_TOLD_KEY) || '{}') || {}; } catch (e) { return {}; } };
  const writeTold = (m) => { try { localStorage.setItem(INVOICE_TOLD_KEY, JSON.stringify(m)); } catch (e) { /* private window: said again */ } };
  const toldFor = (userId, context) => `${userId || ''}|${context || ''}`;
  function toldBefore(id, userId, context) {
    const m = readTold();
    return Object.prototype.hasOwnProperty.call(m, id) && String(m[id]) === toldFor(userId, context);
  }
  function rememberTold(id, userId, context) { const m = readTold(); m[id] = toldFor(userId, context); writeTold(m); }
  function forgetTold(id) { const m = readTold(); if (Object.prototype.hasOwnProperty.call(m, id)) { delete m[id]; writeTold(m); } }
  // What this phone knows the server has of an invoice (v216 review): the
  // version both last agreed on (the sync base), or the last version this
  // phone stored there itself. A sync base is only written by a pull, so an
  // invoice that went straight up and was then hidden from this login (the
  // owner switched invoicing jobs nobody has off before the next pull) was
  // called "kept on this phone" when the server had it all along.
  const STORED_TABLE = 'invoices-stored';
  async function noteStored(inv) {
    if (!inv || !inv.id || !window.DB || typeof window.DB.setSyncBase !== 'function') return;
    try { await window.DB.setSyncBase(STORED_TABLE, inv.id, { stamp: invoiceStamp(inv) }); } catch (e) { /* known again at the next pull */ }
  }
  async function serverHas(inv) {
    if (!inv || !inv.id || !window.DB || typeof window.DB.getSyncBase !== 'function') return false;
    const stamp = invoiceStamp(inv);
    const base = await window.DB.getSyncBase('invoices', inv.id).catch(() => null);
    if (base && stamp <= invoiceStamp(base)) return true;
    const stored = await window.DB.getSyncBase(STORED_TABLE, inv.id).catch(() => null);
    return !!stored && stamp <= (Number(stored.stamp) || 0);
  }
  // What the person is told when the server would not take an invoice.
  // why.unassignedOff (v216): its job is nobody's and the owner set them to
  // invoice only jobs given to them.
  function refusalWords(inv, why) {
    if (why && why.unassignedOff) {
      const words = (window.Invoicing && window.Invoicing.UNASSIGNED_OFF_WORDS)
        || 'Nobody is assigned to this job, and you\'re set to invoice only jobs given to you. Ask the owner to give you this job.';
      return `Invoice ${(inv && inv.number) || ''} is kept on this phone for now. ${words} It then sends by itself.`.replace(/\s{2,}/g, ' ');
    }
    return `Invoice ${(inv && inv.number) || ''} is saved on this device only. Scope would not accept it from your login, `
      + 'most likely because its job is now assigned to someone else. Ask the owner to check that job.';
  }
  // v216 review: a technician's invoice on a job nobody is assigned to was
  // refused while this phone thought the owner allowed it, most likely
  // because the switch went off since the phone last asked (at most once a
  // minute). askNow() asks again and resolves the permissions now known.
  // When the switch is off after all, the refusal is remembered against that
  // (refusalContext), so it is said once, for the right reason, and not sent
  // and said again at the next sync. Resolves true when it is off.
  async function recheckUnassignedRefusal(inv, job, userId, askNow) {
    let perms = null;
    try { perms = await askNow(); } catch (e) { return false; }
    const P = window.TeamPermissions;
    const off = !!P && typeof P.resolve === 'function' && P.resolve(perms, 'invoiceUnassigned') === false;
    if (off && inv && inv.id) {
      const context = refusalContext(job, { admin: false, unassigned: false });
      rememberRefused(inv, userId, context);
      rememberTold(inv.id, userId, context);
    }
    return off;
  }
  function forgetRefused(id) { const m = readRefused(); if (Object.prototype.hasOwnProperty.call(m, id)) { delete m[id]; writeRefused(m); } forgetJobWait(id); forgetTold(id); }
  // A refusal while the invoice's job is not on the server (yet) is tried
  // again for a while: the job's own push is usually seconds behind. After
  // JOB_WAIT_MS it is a refusal like any other (a job given to someone else
  // is not on the server as far as this login can see, and asking every
  // sync for ever is what the memory above is for).
  const JOB_WAIT_KEY = 'scope.invoice-job-wait.v1';
  const JOB_WAIT_MS = 15 * 60000;
  const readJobWait = () => { try { return JSON.parse(localStorage.getItem(JOB_WAIT_KEY) || '{}') || {}; } catch (e) { return {}; } };
  const writeJobWait = (m) => { try { localStorage.setItem(JOB_WAIT_KEY, JSON.stringify(m)); } catch (e) { /* private window: a refusal then */ } };
  function forgetJobWait(id) { const m = readJobWait(); if (Object.prototype.hasOwnProperty.call(m, id)) { delete m[id]; writeJobWait(m); } }
  const isRowRefusal = (error) => !!error && (error.code === '42501' || /row-level security|permission denied/i.test(String(error.message || '')));
  // invoices_org_number_unique (057): another invoice of the business has it.
  const isNumberClash = (error) => !!error && error.code === '23505' && /number/i.test(`${error.message || ''} ${error.details || ''}`);
  const missingColumn = (error) => !!error && (error.code === 'PGRST204' || /audit_log|schema_version|document_type/.test(String(error.message || '')));

  // deps: { toRow(invoice, columns), numberInvoice(invoice), renumber(invoice),
  //         onRefused(invoice, { quiet, repeat }), onRenumbered(oldNumber, invoice),
  //         userId (who is signed in), jobOnServer(jobId) -> true / false /
  //         null (could not tell), context (v216, refusalContext's text),
  //         quiet(invoice) -> true when a refusal needs no word (v216: it
  //         reached the server before and has not changed since, so the
  //         server has it and simply no longer shows it to this login),
  //         onStored(invoice) (v216 review: the server took this version) }
  // repeat (v216 review): this invoice was already refused, and said, for
  // the same context; an earlier version of it.
  // Resolves { result, invoice }: 'stored', 'renumbered', 'refused' (the
  // server said no), 'skipped' (said no to this same version before) or
  // 'waiting' (no number yet). Throws on anything else (no signal, a server
  // fault), which the next sync retries.
  async function pushInvoiceWith(client, invoice, deps) {
    const d = deps || {};
    let inv = invoice;
    if (!inv || !inv.id) return { result: 'skipped', invoice };
    // Never uploaded without its number: the number is given once, by the
    // device that made the invoice, so two devices can never give it two.
    if (!inv.number) {
      inv = d.numberInvoice ? await d.numberInvoice(inv) : inv;
      if (!inv || !inv.number) return { result: 'waiting', invoice: inv || invoice };
    }
    const context = typeof d.context === 'string' ? d.context : '';
    if (refusedBefore(inv, d.userId, context)) return { result: 'skipped', invoice: inv };
    const send = () => client.from('invoices').upsert(d.toRow(inv, invoiceColumns)).select('id');
    let { data, error } = await send();
    // v218 (B02): before 065 the change notes stay on this device (and come
    // back with every pull: remoteInvoiceToLocal keeps them). First, so the
    // general missing-column check below does not take it for 014's.
    if (error && !invoiceColumns.sentChangesMissing && /sent_changes/.test(String(error.message || ''))) {
      invoiceColumns.sentChangesMissing = true;
      console.warn('[sync] invoices.sent_changes not in the database yet: run supabase-migration-065-sent-invoice-changes.sql. The notes of changes to sent invoices stay on this device until then.');
      ({ data, error } = await send());
    }
    // v245 (audit DATA-7, migration 084): "Mark not paid" is stamped. Before
    // the paid_at check below, whose pattern "paid_at" this name contains.
    if (error && !invoiceColumns.unpaidMissing && /unpaid_at/.test(String(error.message || ''))) {
      invoiceColumns.unpaidMissing = true;
      console.warn('[sync] invoices.unpaid_at not in the database yet: run supabase-migration-084-business-walls-2.sql. Marking an invoice not paid still syncs, without the server keeping paid.');
      ({ data, error } = await send());
    }
    if (error && !invoiceColumns.paidMethodMissing && /paid_method/.test(String(error.message || ''))) {
      invoiceColumns.paidMethodMissing = true;
      console.warn('[sync] invoices.paid_method not in the database yet — run supabase-migration-047-paid-method.sql.');
      ({ data, error } = await send());
    }
    if (error && !invoiceColumns.paidMissing && missingColumn(error) && /paid_at/.test(String(error.message || ''))) {
      invoiceColumns.paidMissing = true;
      console.warn('[sync] invoices.paid_at not in the database yet — run supabase-migration-035-referrals.sql. Invoice sync continues without it.');
      ({ data, error } = await send());
    }
    if (error && !invoiceColumns.extraMissing && missingColumn(error)) {
      invoiceColumns.extraMissing = true;
      console.warn('[sync] invoices.email_provider_id / emailed_at / email_status not in the database yet — run supabase-migration-014-email-delivery-tracking.sql. Invoice sync continues without them.');
      ({ data, error } = await send());
    }
    if (error && isNumberClash(error) && d.renumber) {
      const old = inv.number;
      const again = await d.renumber(inv);
      if (again && again.number && again.number !== old) {
        inv = again;
        ({ data, error } = await send());
        if (!error && !(Array.isArray(data) && data.length === 0)) {
          forgetRefused(inv.id);
          if (d.onStored) { try { await d.onStored(inv); } catch (e) { /* known again at the next pull */ } }
          if (d.onRenumbered) d.onRenumbered(old, inv);
          return { result: 'renumbered', invoice: inv };
        }
      }
    }
    // A refused UPDATE can also come back as success with no rows.
    if (isRowRefusal(error) || (!error && Array.isArray(data) && data.length === 0)) {
      // A technician's new invoice is refused while its job has not reached
      // the server yet (the job's own push is still on its way), which says
      // nothing about whether it will be taken. That is tried again next
      // sync, not remembered (v209 review: it was never sent again).
      if (d.jobOnServer && inv.jobId) {
        let there = null;
        try { there = await d.jobOnServer(inv.jobId); } catch (e) { there = null; }
        if (there !== true) {
          const waits = readJobWait();
          const now = typeof d.now === 'function' ? d.now() : Date.now();
          const first = Number(waits[inv.id]) || 0;
          if (!first || now - first < JOB_WAIT_MS) {
            if (!first) { waits[inv.id] = now; writeJobWait(waits); }
            const wait = new Error(there === false ? 'its job is not on the server yet' : 'could not tell whether its job is on the server');
            wait.jobNotThere = true;
            throw wait;
          }
        }
      }
      forgetJobWait(inv.id);
      rememberRefused(inv, d.userId, context);
      let quiet = false;
      if (d.quiet) { try { quiet = !!(await d.quiet(inv)); } catch (e) { quiet = false; } }
      // v216 review: already said for this invoice and what it hangs on (an
      // earlier version): not said again.
      const repeat = !quiet && toldBefore(inv.id, d.userId, context);
      if (!quiet) rememberTold(inv.id, d.userId, context);
      if (d.onRefused) d.onRefused(inv, { quiet, repeat });
      return { result: 'refused', invoice: inv, quiet, repeat };
    }
    if (error) throw error;
    forgetRefused(inv.id);
    if (d.onStored) { try { await d.onStored(inv); } catch (e) { /* known again at the next pull */ } }
    return { result: 'stored', invoice: inv };
  }

  // What the person is told when a clash gave an invoice a new number. One
  // that already went to the client (or Xero) went out under the old number,
  // so they are told to send it again (v209 review).
  function renumberedWords(oldNumber, inv) {
    const out = inv && (inv.emailedAt || inv.xeroInvoiceId || inv.status === 'sent');
    return `Invoice number ${oldNumber} was already used by another invoice, so this one is now ${inv.number}.`
      + (out ? ` It already went out as ${oldNumber}: send the client the new copy.` : '');
  }

  // ---------- The Square copy of an invoice (v209 part B, migration 058) ----------
  // Written only by the server (the square-invoice and square-webhook Edge
  // Functions): a phone never sends these columns, and the database keeps
  // them if an older app ever does (invoices_guard_square). So they come down
  // with the invoice and are never pushed back up. A database without 058
  // has no such columns, and the invoice then carries none of these fields.
  const SQUARE_COLUMNS = [
    ['square_invoice_id', 'squareInvoiceId'], ['square_order_id', 'squareOrderId'], ['square_customer_id', 'squareCustomerId'],
    ['square_version', 'squareVersion'], ['square_status', 'squareStatus'], ['square_public_url', 'squarePublicUrl'],
    ['square_number', 'squareNumber'], ['square_synced_at', 'squareSyncedAt'], ['square_error', 'squareError'],
    // What the copy was made from (v209 review): a phone works out the same
    // fingerprint, so any device holding the invoice knows when it changed.
    ['square_fingerprint', 'squareFingerprint'],
  ];
  const SQUARE_FIELDS = SQUARE_COLUMNS.map(([, key]) => key);
  function squareFieldsFromRow(ri) {
    const out = {};
    if (!ri || !Object.prototype.hasOwnProperty.call(ri, 'square_invoice_id')) return out;
    for (const [col, key] of SQUARE_COLUMNS) out[key] = ri[col] === undefined ? null : ri[col];
    return out;
  }
  const squarePaid = (inv) => !!inv && String(inv.squareStatus || '').toUpperCase() === 'PAID' && !!inv.paidAt;
  // What this phone holds, with the server's own fields taken from the
  // cloud's copy: the Square copy always, and paid when Square took the
  // money. Pure: returns the same object when nothing needed changing.
  function adoptServerInvoiceFields(local, remote) {
    if (!local || !remote) return local;
    let out = local;
    const take = (key, value) => {
      if (window.SyncMerge ? window.SyncMerge.sameValue(out[key], value) : out[key] === value) return;
      if (out === local) out = { ...local };
      out[key] = value;
    };
    for (const key of SQUARE_FIELDS) if (Object.prototype.hasOwnProperty.call(remote, key)) take(key, remote[key]);
    if (squarePaid(remote)) {
      take('paidAt', remote.paidAt);
      take('paidMethod', remote.paidMethod || '');
    }
    return out;
  }

  // v212 review: a report's or invoice's list of who its email went to
  // (emailSends, kept on the device that sent it) is kept by a pull only
  // while it is about the latest send: one of its lines is the client email
  // the record now names (emailProviderId). Sent again from another device,
  // the phone showed the old agent's line under the new send, and "Check
  // status" asked about the old emails and never the new one.
  function sendsStillCurrent(existingLocal, providerId) {
    const list = existingLocal && Array.isArray(existingLocal.emailSends) ? existingLocal.emailSends : null;
    if (!list || !providerId || !list.some((s) => s && s.id && s.id === providerId)) return {};
    return { emailSends: list };
  }

  // v218 (B02): an invoice's change notes, from the row and this device's
  // copy. Nothing on either side: no field at all, as before.
  function sentChangesOf(ri, existingLocal) {
    const remote = Array.isArray(ri && ri.sent_changes) ? ri.sent_changes : [];
    const local = existingLocal && Array.isArray(existingLocal.sentChanges) ? existingLocal.sentChanges : [];
    if (!remote.length && !local.length) return {};
    const I = window.Invoicing;
    return { sentChanges: I && I.mergeSentChanges ? I.mergeSentChanges(remote, local) : (remote.length ? remote : local) };
  }

  // v245 (audit DATA-7): the later of the server's and this device's "Mark
  // not paid" stamp. None on either side: no field at all, as before.
  function unpaidOf(ri, existingLocal) {
    const at = Math.max(Number(ri && ri.unpaid_at) || 0, Number(existingLocal && existingLocal.unpaidAt) || 0);
    return at ? { unpaidAt: at } : {};
  }

  // An invoice row from the cloud, as this device keeps it.
  // Paid (v211, button-mash H6): a null paid_at or paid_method in the row
  // means not paid. Only a database without the column at all (before
  // migrations 035 / 047) keeps what this device had. Before, "Undo: not
  // paid" on the PC never reached the phone, and the phone's next save sent
  // paid back up.
  function remoteInvoiceToLocal(ri, existingLocal) {
    const has = (col) => Object.prototype.hasOwnProperty.call(ri, col);
    const emailProviderId = ri.email_provider_id || (existingLocal ? existingLocal.emailProviderId : null);
    return {
      id: ri.id,
      jobId: ri.job_id,
      number: ri.number,
      issueDate: ri.issue_date,
      dueDate: ri.due_date,
      clientName: ri.client_name || '',
      clientEmail: ri.client_email || '',
      propertyAddress: ri.property_address || '',
      reference: ri.reference || '',
      lineItems: ri.line_items || [],
      gstRegistered: ri.gst_registered !== false,
      status: ri.status || 'draft',
      xeroInvoiceId: ri.xero_invoice_id || null,
      xeroStatus: ri.xero_status || null,
      emailProviderId,
      emailedAt: ri.emailed_at || (existingLocal ? existingLocal.emailedAt : null),
      emailStatus: ri.email_status || (existingLocal ? existingLocal.emailStatus : null),
      // v212: one line per address, kept on the device that sent it, while
      // it is still the latest send (v212 review: sent again from another
      // device, the old list described an email that is no longer the one).
      ...sendsStillCurrent(existingLocal, emailProviderId),
      paidAt: has('paid_at') ? (ri.paid_at || null) : (existingLocal ? existingLocal.paidAt || null : null),
      paidMethod: has('paid_method') ? (ri.paid_method || '') : (existingLocal ? existingLocal.paidMethod || '' : ''),
      // v245: the later of the server's and this device's "Mark not paid".
      ...unpaidOf(ri, existingLocal),
      // The Square copy (v209, migration 058): read only, never pushed.
      ...squareFieldsFromRow(ri),
      // v218 (B02, migration 065): notes of changes made after it was sent,
      // the server's and this device's together, so none is ever dropped.
      ...sentChangesOf(ri, existingLocal),
      createdAt: ri.created_at,
      updatedAt: ri.updated_at,
    };
  }

  window.SyncInvoices = {
    pushInvoiceWith, invoiceColumns, refusedBefore, forgetRefused, renumberedWords, REFUSED_KEY: INVOICE_REFUSED_KEY, JOB_WAIT_KEY, JOB_WAIT_MS,
    SQUARE_COLUMNS, SQUARE_FIELDS, squareFieldsFromRow, adoptServerInvoiceFields, remoteInvoiceToLocal,
    refusalWords, refusalContext,
    // v216 review: said once per invoice and context; what the server has.
    TOLD_KEY: INVOICE_TOLD_KEY, toldBefore, noteStored, serverHas, STORED_TABLE, recheckUnassignedRefusal,
  };

  // ---------- Who is signed in: role and permissions (v209 review, v216) ----------
  // Above the test/demo guard, and handed its client, so the suite can drive
  // the read with a stand-in.
  //
  // The role this device last read for a login (v209 review). With no signal
  // the lookup fails, and the owner opening Scope offline was drawn a
  // technician's screens: no invoicing at all, and told to "ask the business
  // owner". Only ever the same login's own last answer; the server's rules
  // hold whatever this says. v216: the login's permissions (permissions.js,
  // migration 062) are kept with it, so a technician with no signal goes by
  // the last ones read, and by the defaults (allowed) when none ever were.
  const ROLE_KEY = 'scope.role.v1';
  const cleanPermissions = (p) => {
    if (window.TeamPermissions && typeof window.TeamPermissions.clean === 'function') return window.TeamPermissions.clean(p);
    return p && typeof p === 'object' && !Array.isArray(p) ? { ...p } : {};
  };
  const cachedRoleEntry = (uid) => {
    try {
      const c = JSON.parse(localStorage.getItem(ROLE_KEY) || 'null');
      return c && uid && c.userId === uid ? c : null;
    } catch (e) { return null; }
  };
  const cachedRoleFor = (uid) => {
    const c = cachedRoleEntry(uid);
    return c && (c.role === 'admin' || c.role === 'technician') ? c.role : '';
  };
  const cachedPermissionsFor = (uid) => { const c = cachedRoleEntry(uid); return cleanPermissions(c && c.permissions); };
  const writeRole = (uid, r, perms) => {
    try { localStorage.setItem(ROLE_KEY, JSON.stringify({ userId: uid, role: r, permissions: cleanPermissions(perms), at: Date.now() })); } catch (e) { /* asked again next start */ }
  };
  const permissionsColumnMissing = (error) => (window.TeamPermissions && typeof window.TeamPermissions.columnMissing === 'function'
    ? window.TeamPermissions.columnMissing(error)
    : !!error && (error.code === '42703' || /permissions/i.test(String(error.message || ''))));
  // A project that has not run migration 016 yet has no user_roles table.
  const roleTableMissing = (error) => /relation .* does not exist|could not find the table|schema cache/i.test(String((error && error.message) || ''));

  // Reads the signed-in person's own row: { failed: false, row ({ role,
  // permissions } or null), permissionsKnown } or { failed: true,
  // tableMissing, error }. Never throws. v216: role and permissions in one
  // read; a server without the permissions column (migration 062 not run)
  // is asked again for the role alone, and its permissions are the defaults.
  // A failed permissions read can never change the role it would have read.
  async function readRoleRow(client, uid) {
    const ask = (cols) => client.from('user_roles').select(cols).eq('user_id', uid).maybeSingle();
    let res;
    try { res = await ask('role, permissions'); } catch (e) { return { failed: true, tableMissing: false, error: e }; }
    let { data, error } = res || {};
    let permissionsKnown = true;
    if (error && permissionsColumnMissing(error)) {
      permissionsKnown = false;
      try { res = await ask('role'); } catch (e) { return { failed: true, tableMissing: false, error: e }; }
      ({ data, error } = res || {});
    }
    if (error) return { failed: true, tableMissing: roleTableMissing(error), error };
    const row = data ? { role: data.role, permissions: permissionsKnown ? cleanPermissions(data.permissions) : {} } : null;
    return { failed: false, row, permissionsKnown };
  }

  window.SyncRole = { ROLE_KEY, readRoleRow, cachedRoleFor, cachedPermissionsFor, writeRole, roleTableMissing };


  // ---------- v212 review: a job's extra addresses and migration 060 ----------
  // Before 060 the server has no extra_emails column: a pull hands this
  // device's list back (remoteJobToLocal), so the last agreed copy (the sync
  // base) holds it. Once 060 is applied, every job reads '{}', and that was
  // taken as "cleared on another device": the first sync wiped every list.
  // A list typed while a push failed raised a false clash the same way, or
  // was lost when the office had changed the job meanwhile.
  //
  // So '{}' from the server only means "cleared" when this device knows the
  // server held a list for that job (it pulled one, or pushed one that was
  // taken). Otherwise the server has not been told yet: the row is handled
  // as if it had no column (this device's list stands) and the job is pushed
  // once, so the server gets it. Pure, so the suite can check it: the rows to
  // reconcile, the jobs to push, the jobs whose list the server now holds,
  // and whether the rows show the column (true, false, or null for no rows).
  const EXTRA_HELD_TABLE = 'jobs-extra-held';
  const EXTRA_COLUMN_KEY = 'scope.jobs.extra-emails-column.v1';
  const extraListOf = (v) => (Array.isArray(v) ? v.filter((e) => typeof e === 'string' && e.trim()) : []);
  function settleExtraEmailRows(remoteRows, localById, held) {
    const rows = [];
    const pushIds = [];
    const heldNow = [];
    let column = (remoteRows || []).length ? false : null;
    for (const r of remoteRows || []) {
      if (!r || !Object.prototype.hasOwnProperty.call(r, 'extra_emails')) { rows.push(r); continue; }
      column = true;
      if (extraListOf(r.extra_emails).length) { heldNow.push(r.id); rows.push(r); continue; }
      const l = localById ? localById.get(r.id) : null;
      if (l && extraListOf(l.extraEmails).length && !(held && held.has(r.id))) {
        const copy = { ...r };
        delete copy.extra_emails;
        rows.push(copy);
        pushIds.push(r.id);
        continue;
      }
      rows.push(r);
    }
    return { rows, pushIds, heldNow, column };
  }
  // Whether this business's database has the column, as last seen: 'yes',
  // 'no', or '' (not known yet). Edit details asks before offering its box.
  function extraEmailsColumn() {
    try { return localStorage.getItem(EXTRA_COLUMN_KEY) || ''; } catch (e) { return ''; }
  }
  function noteExtraEmailsColumn(has) {
    try { localStorage.setItem(EXTRA_COLUMN_KEY, has ? 'yes' : 'no'); } catch (e) { /* asked again next pull */ }
  }
  window.SyncJobExtras = { settleExtraEmailRows, column: extraEmailsColumn, noteColumn: noteExtraEmailsColumn, HELD_TABLE: EXTRA_HELD_TABLE };

  // ---------- v219: deleting a photo on the server, honestly ----------
  // A row-level policy that refuses a DELETE raises no error: Postgres
  // deletes nothing and supabase-js hands back { error: null }. So the
  // deleted row is asked for back (.select()), and when none comes back the
  // row is looked for: still there means refused (a technician's report was
  // signed, or the server has not had migration 068 yet); not there means it
  // never reached the server, or is already gone. Pure apart from the client
  // it is given, so the suite can hand it a stand-in.
  // Resolves { status }: 'deleted' | 'gone' | 'refused' | 'offline' | 'unknown'.
  const looksOffline = (err) => /fetch|network|timed? ?out|load failed/i.test((err && (err.message || err.details)) || String(err || ''));
  async function deleteCaptureOnServer(client, id) {
    let res;
    try { res = await client.from('captures').delete().eq('id', id).select('id'); }
    catch (e) { return { status: looksOffline(e) ? 'offline' : 'unknown', error: e }; }
    const { data, error } = res || {};
    if (error && looksOffline(error)) return { status: 'offline', error };
    if (!error && Array.isArray(data) && data.length) return { status: 'deleted' };
    let still;
    try { still = await client.from('captures').select('id').eq('id', id).limit(1); }
    catch (e) { return { status: looksOffline(e) ? 'offline' : 'unknown', error: e }; }
    if (!still || still.error) return { status: (still && looksOffline(still.error)) ? 'offline' : 'unknown', error: (still && still.error) || error };
    if (Array.isArray(still.data) && still.data.length) return { status: 'refused', error };
    return error ? { status: 'unknown', error } : { status: 'gone' };
  }

  // What follows the server's answer (v219; above the guard since the v219
  // review so the suite runs the real decision with stand-ins).
  //   refused: no deletion marker is sent, or every other device would
  //     remove its copy (and the owner's phone would delete the row) of a
  //     photo the server kept; the caller puts it back here and says so.
  //   offline / unknown: the marker waits, unsynced; the next sync tries
  //     the row again (flushCaptureDeletesWith).
  //   deleted / gone: the marker is sent. A subcontractor has no team row,
  //     so theirs goes through migration 068's sub_mark_capture_deleted.
  // deps: { client, role, pushTombstone(table, id), markSub(id, jobId), warn? }.
  async function deleteCaptureRemoteWith(deps, id, opts) {
    const warn = deps.warn || ((...a) => console.warn(...a));
    const r = await deleteCaptureOnServer(deps.client, id);
    if (r.status === 'refused') {
      warn(`[sync] the server would not delete photo ${id}; it stays.`);
      return r;
    }
    if (r.status === 'offline' || r.status === 'unknown') {
      warn('[sync] delete capture remote failed, will retry:', (r.error && (r.error.message || r.error)) || r.status);
      return r;
    }
    if (deps.role === 'subcontractor') await deps.markSub(id, opts && opts.jobId);
    else await deps.pushTombstone('captures', id);
    return r;
  }

  // Photos deleted with no signal (v219). Before, only their markers were
  // sent later, so the row stayed on the server and the next pull put the
  // photo straight back on this phone with no word. Now the row is deleted
  // first (deleteRemote sends the marker after). Refused: undoRefused puts
  // it back (and into the report, if it came out of it here) and forgets
  // the marker. Resolves the refused markers, so the caller can say so once
  // the same sync has brought the photo back.
  // deps: { deleteRemote(id, { jobId }), undoRefused(marker) }.
  async function flushCaptureDeletesWith(deps, pending) {
    const refused = [];
    for (const t of pending || []) {
      if (!t || t.table !== 'captures') continue;
      const r = await deps.deleteRemote(t.recordId, { jobId: t.jobId || null });
      if (r && r.status === 'refused') {
        try { await deps.undoRefused(t); } catch (e) { /* the marker stays; tried again next sync */ }
        refused.push({ id: t.recordId, jobId: t.jobId || null });
      }
    }
    return refused;
  }
  window.SyncCaptureDelete = { deleteCaptureOnServer, deleteCaptureRemoteWith, flushCaptureDeletesWith };

  // ---------- v224: deleting a job on the server, honestly ----------
  // Before, the phone deleted the job here, deleted its photo files from
  // storage, and only then asked the server, which could refuse (a report
  // signed and sent on another phone, a paid invoice): the server kept the
  // job and its report, but the photos were gone, and this phone never saw
  // the job again. Now the server is asked first, and the files go only once
  // it has deleted the job (migration 070 lets only an admin delete them,
  // never under a kept report). Refused: the job's markers are forgotten,
  // so the next sync brings it all back here, and the caller says why.
  // The kept-report and paid-invoice guards raise (P0001, with words meant
  // for a person); a row-level refusal deletes nothing and says nothing,
  // so the job is looked for, as for a photo.
  // deps: { client, restore(id, reason), markDeleted(table, id), removeFiles(id) }.
  // Resolves { status }: 'deleted' | 'gone' | 'refused' | 'offline' | 'unknown'.
  const JOB_DELETE_NOT_ADMIN = 'Only the owner can delete a job.';
  function jobDeleteRefusal(err) {
    if (!err) return null;
    const code = String(err.code || '');
    if (code === 'P0001') {
      const words = String(err.message || '').trim();
      return words && words.length <= 300 ? words : 'Scope has to keep this job.';
    }
    if (code === '42501' || /row-level security|permission denied/i.test(String(err.message || ''))) return JOB_DELETE_NOT_ADMIN;
    return null;
  }
  async function deleteJobOnServer(client, id) {
    let res;
    try { res = await client.from('jobs').delete().eq('id', id).select('id'); }
    catch (e) { return { status: looksOffline(e) ? 'offline' : 'unknown', error: e }; }
    const { data, error } = res || {};
    if (error) {
      const reason = jobDeleteRefusal(error);
      if (reason) return { status: 'refused', reason, error };
      return { status: looksOffline(error) ? 'offline' : 'unknown', error };
    }
    if (Array.isArray(data) && data.length) return { status: 'deleted' };
    let still;
    try { still = await client.from('jobs').select('id').eq('id', id).limit(1); }
    catch (e) { return { status: looksOffline(e) ? 'offline' : 'unknown', error: e }; }
    if (!still || still.error) return { status: (still && looksOffline(still.error)) ? 'offline' : 'unknown', error: still && still.error };
    if (Array.isArray(still.data) && still.data.length) return { status: 'refused', reason: JOB_DELETE_NOT_ADMIN };
    return { status: 'gone' };
  }
  async function deleteJobRemoteWith(deps, id) {
    if (!id) return { status: 'unknown' };
    const r = await deleteJobOnServer(deps.client, id);
    if (r.status === 'refused') {
      await deps.restore(id, r.reason);
      return r;
    }
    if (r.status !== 'deleted' && r.status !== 'gone') return r;
    // The server wrote the job's own marker with the delete (070); these
    // mark it synced here and cover a server without 070 yet.
    await deps.markDeleted('jobs', id);
    await deps.markDeleted('reports', id);
    try { await deps.removeFiles(id); } catch (e) { /* left in storage; harmless, and only an admin can reach it */ }
    return r;
  }
  // Which of this device's waiting markers belong to a job whose delete has
  // not been settled with the server: they wait with it. Sending a photo's
  // marker first would delete the photo row on the server, and a job the
  // server then keeps would come back without it.
  function heldByJobDelete(marker, unsettled) {
    if (!marker || !unsettled || !unsettled.size) return false;
    if (marker.table === 'reports' && unsettled.has(marker.recordId)) return true;
    return (marker.table === 'captures' || marker.table === 'invoices') && !!marker.jobId && unsettled.has(marker.jobId);
  }
  window.SyncJobDelete = { deleteJobOnServer, deleteJobRemoteWith, heldByJobDelete, jobDeleteRefusal };

  // ---------- Photos whose upload failed (v223) ----------
  // A photo taken on weak signal can fail to upload while its record still
  // reaches the server: pushCapture and sectionsForPush carry on without a
  // path, so the words of a report are not held back by one photo. Nothing
  // used to send that photo again. The record was in step with the server,
  // so later syncs had no reason to push it, and the photo stayed on the one
  // phone while the sync bar said "still to upload".
  // Every full sync now looks for them after the records are in step,
  // uploads them, and sends the record again with the new path, stamped
  // later than any copy so every other device takes it and downloads the
  // photo. The path is kept on this phone only once the server has taken the
  // record, so a refused record leaves the photo counted as not uploaded.
  // Each file has its own wait, kept across app opens (v223 review): a
  // failure waits longer each time (1 minute doubling to an hour); a file
  // the bucket refuses outright (too big, a type it does not take) or a
  // record the server's rules refuse waits a day, so a phone does not spend
  // its data on it every sync. The waits are this pass's alone: a normal
  // save (pushCapture, sectionsForPush) still tries every photo, as before,
  // and its failure starts the wait, so one sync makes one try per file.
  // The signal coming back (the 'online' event, Sync now, or any upload in
  // the pass going through) ends every wait but a refusal's. Three network
  // failures in a row end the pass, so a sync on one bar still finishes.
  const UPLOAD_RETRY_FIRST_MS = 60 * 1000;
  const UPLOAD_RETRY_MAX_MS = 60 * 60 * 1000;
  const UPLOAD_REFUSED_MS = 24 * 60 * 60 * 1000;
  const UPLOAD_NOTE_AFTER = 3;
  const UPLOAD_STOP_IN_A_ROW = 3;
  const UPLOAD_RETRY_KEY = 'scope-upload-retry-v1';
  const UPLOAD_RETRY_FORGET_MS = 30 * 24 * 60 * 60 * 1000;

  // Too big, or a type the bucket does not take (055). No signal, a timeout
  // or a server hiccup is not.
  // A storage-rules refusal (403) is not one: it is also the answer for a
  // job that has not reached the server yet (042 checks the jobs table), and
  // that clears as soon as the job is sent (v223 review).
  function uploadRefused(err) {
    if (!err) return false;
    const codes = [err.status, err.statusCode].map((c) => Number(c) || 0);
    if (codes.some((c) => c === 413 || c === 415)) return true;
    return /exceeded the maximum|too large|payload too|mime type|invalid_mime/i.test(String(err.message || ''));
  }

  // A 4xx answer (but a timeout or "slow down") came from the server, so the
  // phone has signal. No status at all, or a 5xx, may be the signal.
  function serverAnswered(err) {
    if (!err) return false;
    return [err.status, err.statusCode].map((c) => Number(c) || 0).some((c) => c >= 400 && c < 500 && c !== 408 && c !== 429);
  }

  function loadUploadRetryState() {
    const m = new Map();
    try {
      const raw = JSON.parse(window.localStorage.getItem(UPLOAD_RETRY_KEY) || '{}') || {};
      const cutoff = Date.now() - UPLOAD_RETRY_FORGET_MS;
      for (const [k, v] of Object.entries(raw)) {
        if (!v || (Number(v.at) || 0) < cutoff) continue;
        m.set(k, { fails: Number(v.fails) || 0, next: Number(v.next) || 0, at: Number(v.at) || 0, refused: !!v.refused });
      }
    } catch (e) { /* storage blocked: waits last for this page only */ }
    return m;
  }
  function saveUploadRetryState(m) {
    try { window.localStorage.setItem(UPLOAD_RETRY_KEY, JSON.stringify(Object.fromEntries(m))); } catch (e) { /* storage blocked */ }
  }

  // { due, failed, done, wake } over one wait table.
  function uploadWaits({ state, now, note, save }) {
    const said = (s, what, err, refused) => {
      if (!note) return;
      if ((refused && s.fails === 1) || (!refused && s.fails === UPLOAD_NOTE_AFTER)) {
        note(new Error(`${what} has not uploaded after ${s.fails} ${s.fails === 1 ? 'try' : 'tries'}: ${(err && err.message) || 'no answer from Scope'}`), 'sync: photo upload');
      }
    };
    return {
      // live: the signal is back, so only a refusal still waits.
      due(key, live) {
        const s = state.get(key);
        if (!s || s.next <= now()) return true;
        return !!live && !s.refused;
      },
      // Resolves whether it now waits as refused. force: refused whatever the error.
      failed(key, what, err, force) {
        const refused = !!force || uploadRefused(err);
        const s = state.get(key) || { fails: 0, next: 0, at: 0, refused: false };
        s.fails += 1;
        s.at = now();
        s.refused = refused;
        s.next = now() + (refused ? UPLOAD_REFUSED_MS : Math.min(UPLOAD_RETRY_MAX_MS, UPLOAD_RETRY_FIRST_MS * (2 ** (s.fails - 1))));
        state.set(key, s);
        said(s, what, err, refused);
        if (save) save(state);
        return refused;
      },
      done(key) { if (state.delete(key) && save) save(state); },
      // Signal back: every wait but a refusal's ends now.
      wake() {
        let changed = false;
        for (const s of state.values()) if (!s.refused && s.next > now()) { s.next = now(); changed = true; }
        if (changed && save) save(state);
      },
    };
  }

  // The photos in a report's (or a safety statement's) sections that have
  // bytes on this device and no stored path.
  function pendingSectionPhotos(sections) {
    const out = [];
    for (const sectionId of Object.keys(sections || {})) {
      const values = sections[sectionId] || {};
      for (const fieldId of Object.keys(values)) {
        const val = values[fieldId];
        if (!Array.isArray(val)) continue;
        for (const entry of val) {
          if (entry && typeof entry === 'object' && entry.id && entry.blob && !entry.path) out.push({ sectionId, fieldId, entry });
        }
      }
    }
    return out;
  }

  // d: { now, state, save, getAllCaptures, getCaptures, putCaptureRaw, pushCapture,
  //      getAllReports, getReport, putReportRaw, pushReport, reportClosed, actor,
  //      getAllSwms, getSwms, putSwmsRaw, pushSwms (the three optional),
  //      isDeleted, upload (-> { path, error }), pathFor, note }
  // The push functions must send the record as given without uploading
  // anything (the wrapper passes noUpload); the optional *Again ones are the
  // normal pushes, for a copy edited while the first push ran, so photos
  // added meanwhile go too. They resolve 'ok', 'refused',
  // 'failed' or anything else for "not sent, nothing to say".
  // Resolves { uploaded, failed, records, stopped }.
  // v261 (migration 090): a safety statement's photos are stored under the
  // statement, not its job: most have none, and one that has outlives it.
  const swmsFolder = (id) => `swms/${id}`;
  async function retryPendingUploadsWith(d) {
    const now = typeof d.now === 'function' ? d.now : () => Date.now();
    const state = d.state || new Map();
    const waits = uploadWaits({ state, now, note: d.note, save: d.save });
    const out = { uploaded: 0, failed: 0, records: 0, stopped: false };
    let inARow = 0;
    let live = false;
    const dead = async (table, id, jobId) => (await d.isDeleted(table, id)) || (!!jobId && await d.isDeleted('jobs', jobId));
    const later = (rec) => Math.max(now(), (Number(rec && rec.updatedAt) || 0) + 1);
    // One file. Resolves its path, or null.
    const send = async (key, path, blob, what) => {
      if (out.stopped || !waits.due(key, live)) return null;
      const r = (await d.upload(path, blob)) || {};
      if (r.path) { inARow = 0; live = true; return r.path; }
      out.failed += 1;
      waits.failed(key, what, r.error);
      // The server answered (a 4xx such as a rules refusal): the signal is
      // fine, so this neither ends the pass nor holds the others back.
      if (serverAnswered(r.error)) { inARow = 0; live = true; return null; }
      inARow += 1;
      if (inARow >= UPLOAD_STOP_IN_A_ROW) out.stopped = true;
      return null;
    };
    // The record was not taken: the files wait as a refused (or failed) file would.
    // The file is stored either way; a later normal save sends it again
    // (upsert) with its path.
    const notTaken = (keys, answer, what) => {
      if (answer === 'refused') keys.forEach((k) => waits.failed(k, what, { message: 'the record was refused' }, true));
      else if (answer === 'failed') keys.forEach((k) => waits.failed(k, what, null));
    };

    // Photos and voice notes.
    for (const c of await d.getAllCaptures()) {
      if (out.stopped) break;
      const needPhoto = !!(c && c.photoBlob && !c.photoPath);
      const needAudio = !!(c && c.audioBlob && !c.audioPath);
      if (!needPhoto && !needAudio) continue;
      const kPhoto = `captures:${c.id}:photo`;
      const kAudio = `captures:${c.id}:audio`;
      if (!(needPhoto && waits.due(kPhoto, live)) && !(needAudio && waits.due(kAudio, live))) continue;
      if (await dead('captures', c.id, c.jobId)) continue;
      const photoPath = needPhoto ? await send(kPhoto, d.pathFor(c.jobId, 'capture', c.id, c.photoBlob), c.photoBlob, 'A photo') : null;
      const audioPath = needAudio ? await send(kAudio, d.pathFor(c.jobId, 'memo', c.id, c.audioBlob), c.audioBlob, 'A voice note') : null;
      if (!photoPath && !audioPath) continue;
      // Read again: it may have been edited, or deleted, while uploading.
      const fresh = ((await d.getCaptures(c.jobId)) || []).find((x) => x && x.id === c.id);
      if (!fresh || await dead('captures', c.id, c.jobId)) continue;
      const next = {
        ...fresh,
        photoPath: fresh.photoPath || photoPath || null,
        audioPath: fresh.audioPath || audioPath || null,
        updatedAt: later(fresh),
      };
      const keys = [photoPath ? kPhoto : null, audioPath ? kAudio : null].filter(Boolean);
      const answer = await d.pushCapture(next);
      if (answer !== 'ok') { notTaken(keys, answer, 'A photo'); continue; }
      // Taken. The paths go onto this phone's copy as it is now, never the
      // snapshot sent: it may have been edited while the push ran. Edited
      // meanwhile, it is sent again, later still, so the server holds both.
      const now2 = ((await d.getCaptures(c.jobId)) || []).find((x) => x && x.id === c.id);
      if (now2 && !(await d.isDeleted('captures', c.id))) {
        const moved = (Number(now2.updatedAt) || 0) !== (Number(fresh.updatedAt) || 0);
        const kept = {
          ...now2,
          photoPath: now2.photoPath || next.photoPath,
          audioPath: now2.audioPath || next.audioPath,
          updatedAt: moved ? later({ updatedAt: Math.max(Number(now2.updatedAt) || 0, next.updatedAt) }) : next.updatedAt,
        };
        await d.putCaptureRaw(kept);
        if (moved) await (d.pushCaptureAgain || d.pushCapture)(kept);
      }
      keys.forEach((k) => waits.done(k));
      out.uploaded += keys.length;
      out.records += 1;
    }

    // Photos inside a report or a safety statement. The same storage paths
    // sectionsForPush uses, so a later push finds them already there.
    const sectioned = async ({ table, all, idOf, folderOf, get, putRaw, push, pushAgain, closed, onApplied }) => {
      for (const rec of await all()) {
        if (out.stopped) break;
        const pending = pendingSectionPhotos(rec && rec.sections);
        if (!pending.length) continue;
        const id = idOf(rec);
        const folder = folderOf(rec);
        if (!folder) continue;
        const keyOf = (e) => `${table}:${id}:${e.id}`;
        if (!pending.some((p) => waits.due(keyOf(p.entry), live))) continue;
        if (await dead(table, id, rec.jobId)) continue;
        if (closed && await closed(rec)) {
          // Said once: the photos are on this phone only until the business
          // sends the report back (migration 048 takes nothing more before).
          const k = `noted:${table}:${id}`;
          if (!state.has(k)) {
            state.set(k, { fails: 0, next: 0, at: now() });
            if (d.save) d.save(state);
            if (d.note) d.note(new Error(`${pending.length} photo(s) of a submitted report are still only on this phone; the business must send the report back for them to upload`), 'sync: photo upload');
          }
          continue;
        }
        const got = [];
        for (const { sectionId, fieldId, entry } of pending) {
          const path = await send(keyOf(entry), d.pathFor(folder, 'report', `${sectionId}-${fieldId}-${entry.id}`, entry.blob), entry.blob, 'A report photo');
          if (path) got.push({ sectionId, fieldId, photoId: entry.id, path });
        }
        if (!got.length) continue;
        const fresh = await get(id);
        if (!fresh || await dead(table, id, rec.jobId)) continue;
        const applied = [];
        for (const g of got) {
          const arr = fresh.sections && fresh.sections[g.sectionId] && fresh.sections[g.sectionId][g.fieldId];
          const entry = Array.isArray(arr) ? arr.find((p) => p && p.id === g.photoId) : null;
          // Removed while uploading: the file is left for the server's tidy-up.
          if (!entry || entry.path) continue;
          entry.path = g.path;
          applied.push(g);
        }
        if (!applied.length) continue;
        let next = { ...fresh, updatedAt: later(fresh) };
        if (onApplied) next = onApplied(next, applied);
        const keys = applied.map((g) => `${table}:${id}:${g.photoId}`);
        const answer = await push(next);
        if (answer !== 'ok') { notTaken(keys, answer, 'A report photo'); continue; }
        // As for a photo above: the paths (and the history line) go onto the
        // copy as it is now, and a copy edited meanwhile is sent again.
        const now2 = await get(id);
        if (now2 && !(await dead(table, id, rec.jobId))) {
          const moved = (Number(now2.updatedAt) || 0) !== (Number(fresh.updatedAt) || 0);
          for (const g of applied) {
            const arr = now2.sections && now2.sections[g.sectionId] && now2.sections[g.sectionId][g.fieldId];
            const entry = Array.isArray(arr) ? arr.find((p) => p && p.id === g.photoId) : null;
            if (entry && !entry.path) entry.path = g.path;
          }
          let kept = { ...now2, updatedAt: moved ? later({ updatedAt: Math.max(Number(now2.updatedAt) || 0, next.updatedAt) }) : next.updatedAt };
          if (Array.isArray(next.auditLog) && next.auditLog.length > (Array.isArray(fresh.auditLog) ? fresh.auditLog.length : 0)) {
            const added = next.auditLog.slice(Array.isArray(fresh.auditLog) ? fresh.auditLog.length : 0);
            kept = { ...kept, auditLog: (Array.isArray(now2.auditLog) ? now2.auditLog : []).concat(added) };
          }
          await putRaw(kept);
          if (moved) await (pushAgain || push)(kept);
        }
        keys.forEach((k) => waits.done(k));
        out.uploaded += applied.length;
        out.records += 1;
      }
    };
    await sectioned({
      table: 'reports', all: d.getAllReports, idOf: (r) => r.jobId, folderOf: (r) => r.jobId,
      get: d.getReport, putRaw: d.putReportRaw, push: d.pushReport, pushAgain: d.pushReportAgain, closed: d.reportClosed,
      // A signed report says why it changed (v223 review): the server's kept
      // record logs "changed after signing" for the new path, and this entry
      // is the reason next to it. Not an amendment: the photo was taken and
      // signed for before; only its copy in the cloud is new.
      onApplied: (next, applied) => {
        if (!next.finalizedAt) return next;
        const log = Array.isArray(next.auditLog) ? next.auditLog.slice() : [];
        log.push({
          at: now(),
          ...((d.actor && d.actor()) || { userId: null, userEmail: '' }),
          afterFinalize: false,
          schemaVersion: (typeof window !== 'undefined' && window.REPORT_SCHEMA_VERSION) || null,
          event: 'photo-backed-up',
          of: next.finalizedAt,
          count: applied.length,
        });
        return { ...next, auditLog: log };
      },
    });
    if (d.getAllSwms) {
      await sectioned({
        // v261: under the statement itself, job or no job (migration 090).
        table: 'swms', all: d.getAllSwms, idOf: (s) => s.id, folderOf: (s) => swmsFolder(s.id),
        get: d.getSwms, putRaw: d.putSwmsRaw, push: d.pushSwms, pushAgain: d.pushSwmsAgain,
      });
    }
    return out;
  }
  const uploadRetryState = loadUploadRetryState();
  // For pushCapture and sectionsForPush below the guard: the same waits.
  const pushUploadWaits = uploadWaits({
    state: uploadRetryState,
    now: () => Date.now(),
    note: (err, where) => { if (window.ErrorLog) window.ErrorLog.note(err, where); },
    save: saveUploadRetryState,
  });
  // The signal back (v223 review): every wait but a refusal's ends, so the
  // sync it starts sends the photos instead of leaving them for an hour.
  try { window.addEventListener('online', () => pushUploadWaits.wake()); } catch (e) { /* no window events */ }
  // Hoisted from below the guard, so the suite tests the real ones.
  // v244 (H1): pushFor is what a report push would send for these sections
  // and uploads (with no key, so no upload waits are touched): for the suite,
  // which runs with sync off (sectionsForPush is hoisted, so it is here).
  window.SyncSections = { isMediaArray, mergeRemoteSections, pushFor: (jobId, sections) => sectionsForPush(jobId, sections, null, false) };
  window.SyncUploadRetry = { retryPendingUploadsWith, pendingSectionPhotos, uploadRefused, serverAnswered, uploadWaits, wake: () => pushUploadWaits.wake(), state: uploadRetryState };

  // ---------- Chemical stock (v230, stock.js, migration 074) ----------
  // The products the owner tracks, and their deliveries and counts. Synced
  // like the enquiries, with two differences:
  //  - nothing is ever deleted. A record taken back is marked removed
  //    (removed_at) and stays, so there is no deletion marker to send and no
  //    record another phone can bring back. Migration 070's list of tables
  //    that take markers is untouched.
  //  - only the owner (an admin) writes, as the server's rule says. A
  //    technician's phone reads.
  // Until migration 074 is applied the table is not there: what the owner
  // records stays on this phone (the push fails quietly) and goes up by
  // itself at the first sync once it is (reconcileTable sends every record
  // the server does not have). The sync bar says nothing about it: it is a
  // setup step, not a fault, and the stock screen says where it is kept.
  // Above the test/demo guard, so the suite can drive it with a stand-in.
  // known: null until a sync has asked; true once the server has the table.
  const stockState = { known: null, said: false };
  function sayStockTableMissing() {
    stockState.known = false;
    if (stockState.said) return;
    stockState.said = true;
    console.warn('[sync] the chemical_stock table is not in the database yet: run supabase-migration-074-chemical-stock.sql. Stock records stay on this device until then.');
  }
  function localStockToRemote(s) {
    const amount = typeof s.amount === 'number' && Number.isFinite(s.amount) ? s.amount : null;
    return {
      id: s.id,
      kind: s.kind,
      product_key: s.productKey || '',
      product_name: s.productName || '',
      amount,
      unit: s.unit || '',
      on_date: /^\d{4}-\d{2}-\d{2}$/.test(String(s.onDate || '')) ? s.onDate : null,
      details: s.details && typeof s.details === 'object' && !Array.isArray(s.details) ? s.details : {},
      created_by_email: s.createdByEmail || '',
      created_at: s.createdAt,
      updated_at: s.updatedAt,
      removed_at: s.removedAt || null,
      removed_by_email: s.removedByEmail || '',
    };
  }
  function remoteStockToLocal(r) {
    const amount = r.amount == null ? null : Number(r.amount);
    return {
      id: r.id,
      kind: r.kind,
      productKey: r.product_key || '',
      productName: r.product_name || '',
      amount: Number.isFinite(amount) ? amount : null,
      unit: r.unit || '',
      onDate: r.on_date ? String(r.on_date).slice(0, 10) : '',
      details: r.details && typeof r.details === 'object' && !Array.isArray(r.details) ? r.details : {},
      createdByEmail: r.created_by_email || '',
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
      removedAt: r.removed_at ? Number(r.removed_at) : null,
      removedByEmail: r.removed_by_email || '',
    };
  }
  // One record through `client`: 'ok', 'missing' (no table yet: kept on
  // the phone), 'refused' (not the owner) or 'failed' (tried again next sync).
  async function pushStockWith(client, rec) {
    try {
      const { data, error } = await client.from('chemical_stock').upsert(localStockToRemote(rec)).select('id');
      if (error) throw error;
      stockState.known = true;
      if (Array.isArray(data) && data.length === 0) {
        console.warn(`[sync] stock record ${rec.id} was not stored: the server only takes stock records from the owner.`);
        return 'refused';
      }
      return 'ok';
    } catch (e) {
      if (isMissingTableError(e)) { sayStockTableMissing(); return 'missing'; }
      console.warn('[sync] push stock record failed, will retry on next sync:', (e && e.message) || e);
      return 'failed';
    }
  }
  window.SyncStock = {
    toRemote: localStockToRemote,
    toLocal: remoteStockToLocal,
    pushWith: pushStockWith,
    missing: sayStockTableMissing,
    found: () => { stockState.known = true; },
    ready: () => stockState.known,
  };

  // ---------- Stand-alone quotes (v230, quotes.js, migration 075) ----------
  // Synced like chemical stock above, with these rules:
  //  - nothing is ever deleted. A draft thrown away is marked removed
  //    (removed_at) and stays, so there is no deletion marker to send and no
  //    quote another phone can bring back. Migration 070's list of tables
  //    that take markers is untouched.
  //  - client_response (the client's answer from their page) is written
  //    only by the client-portal function. It is never sent from here, and
  //    the server's copy is always taken (adoptServerQuoteFields), so no copy
  //    on a phone can send an older answer back.
  //  - a number the server already holds on another quote (two phones that
  //    numbered their own before 075) is replaced from the counter.
  // Until migration 075 is applied the table is not there: quotes stay on
  // the phone they were made on (the push fails quietly) and go up by
  // themselves at the first sync once it is.
  // known: null until a sync has asked; true once the server has the table.
  const quoteState = { known: null, said: false };
  function sayQuoteTableMissing() {
    quoteState.known = false;
    if (quoteState.said) return;
    quoteState.said = true;
    console.warn('[sync] the quotes table is not in the database yet: run supabase-migration-075-quotes.sql. Quotes stay on this device until then.');
  }
  const qDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '').slice(0, 10)) ? String(v).slice(0, 10) : null);
  const qObj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  function localQuoteToRemote(q) {
    return {
      id: q.id,
      number: q.number || '',
      client_id: q.clientId || null,
      client_name: q.clientName || '',
      client_email: q.clientEmail || '',
      client_phone: q.clientPhone || '',
      site_id: q.siteId || '',
      property_address: q.propertyAddress || '',
      lead_id: q.leadId || null,
      from_job_id: q.fromJobId || null,
      booked_job_id: q.bookedJobId || null,
      booked_at: q.bookedAt || null,
      line_items: Array.isArray(q.lineItems) ? q.lineItems : [],
      gst_registered: q.gstRegistered !== false,
      issue_date: qDay(q.issueDate),
      valid_until: qDay(q.validUntil),
      notes: q.notes || '',
      terms: q.terms || '',
      sent_copies: Array.isArray(q.sentCopies) ? q.sentCopies : [],
      link_token: /^[a-f0-9]{64}$/.test(String(q.linkToken || '')) ? q.linkToken : null,
      link_expires_at: q.linkExpiresAt || null,
      // client_response: never sent from a phone (the portal function's).
      office_response: qObj(q.officeResponse),
      chase: qObj(q.chase) || {},
      email_provider_id: q.emailProviderId || null,
      emailed_at: q.emailedAt || null,
      created_by_email: q.createdByEmail || '',
      created_at: q.createdAt,
      updated_at: q.updatedAt,
      removed_at: q.removedAt || null,
      removed_by_email: q.removedByEmail || '',
    };
  }
  function remoteQuoteToLocal(r, existingLocal) {
    return {
      id: r.id,
      number: r.number || '',
      clientId: r.client_id || null,
      clientName: r.client_name || '',
      clientEmail: r.client_email || '',
      clientPhone: r.client_phone || '',
      siteId: r.site_id || '',
      propertyAddress: r.property_address || '',
      leadId: r.lead_id || null,
      fromJobId: r.from_job_id || null,
      bookedJobId: r.booked_job_id || null,
      bookedAt: r.booked_at ? Number(r.booked_at) : null,
      lineItems: Array.isArray(r.line_items) ? r.line_items : [],
      gstRegistered: r.gst_registered !== false,
      issueDate: qDay(r.issue_date) || '',
      validUntil: qDay(r.valid_until) || '',
      notes: r.notes || '',
      terms: r.terms || '',
      sentCopies: Array.isArray(r.sent_copies) ? r.sent_copies : [],
      linkToken: r.link_token || '',
      linkExpiresAt: r.link_expires_at ? Number(r.link_expires_at) : null,
      clientResponse: qObj(r.client_response),
      officeResponse: qObj(r.office_response),
      chase: qObj(r.chase) || {},
      emailProviderId: r.email_provider_id || (existingLocal ? existingLocal.emailProviderId || null : null),
      emailedAt: r.emailed_at ? Number(r.emailed_at) : (existingLocal ? existingLocal.emailedAt || null : null),
      // One line per address, kept on the device that sent it.
      ...(existingLocal && Array.isArray(existingLocal.emailSends) ? { emailSends: existingLocal.emailSends } : {}),
      createdByEmail: r.created_by_email || '',
      createdAt: Number(r.created_at) || 0,
      updatedAt: Number(r.updated_at) || 0,
      removedAt: r.removed_at ? Number(r.removed_at) : null,
      removedByEmail: r.removed_by_email || '',
    };
  }
  // The client's answer is the server's: taken from the cloud's copy before
  // anything is compared. Pure: the same object when nothing changed.
  // v230 review (R1-4): a booking or an answer taken by phone on another
  // device is taken too when this phone has none (the server keeps both,
  // migration 075's quotes_keep), so an older copy here never reads
  // "accepted - book it" again or sends them back as empty.
  function adoptServerQuoteFields(local, remote) {
    if (!local || !remote) return local;
    const same = window.SyncMerge ? window.SyncMerge.sameValue(local.clientResponse || null, remote.clientResponse || null)
      : JSON.stringify(local.clientResponse || null) === JSON.stringify(remote.clientResponse || null);
    let out = same ? local : { ...local, clientResponse: remote.clientResponse || null };
    if (!local.bookedJobId && remote.bookedJobId) out = { ...out, bookedJobId: remote.bookedJobId, bookedAt: remote.bookedAt || null };
    if (!local.officeResponse && remote.officeResponse) out = { ...out, officeResponse: remote.officeResponse };
    return out;
  }
  const quoteNumberClash = (e) => !!e && e.code === '23505' && /number/i.test(`${e.message || ''} ${e.details || ''}`);
  // One quote through `client`: 'ok', 'missing' (no table yet: kept on the
  // phone), 'refused' (not theirs, or quotes switched off for them) or
  // 'failed' (tried again next sync).
  async function pushQuoteWith(client, quote) {
    try {
      let { data, error } = await client.from('quotes').upsert(localQuoteToRemote(quote)).select('id');
      if (error && quoteNumberClash(error) && window.Quotes && window.Quotes.renumber) {
        const renumbered = await window.Quotes.renumber(quote);
        if (renumbered && renumbered.number !== quote.number) {
          ({ data, error } = await client.from('quotes').upsert(localQuoteToRemote(renumbered)).select('id'));
        }
      }
      if (error) throw error;
      quoteState.known = true;
      if (Array.isArray(data) && data.length === 0) {
        console.warn(`[sync] quote ${quote.id} was not stored: the server only takes a technician's own quotes, while quotes are switched on for them.`);
        return 'refused';
      }
      return 'ok';
    } catch (e) {
      if (isMissingTableError(e)) { sayQuoteTableMissing(); return 'missing'; }
      // The access rules said no (a technician with quotes switched off, or
      // someone else's quote): retrying will not change that.
      if (e && (e.code === '42501' || /row-level security/i.test(String(e.message || '')))) {
        quoteState.known = true;
        console.warn(`[sync] quote ${quote.id} was refused by the access rules.`);
        return 'refused';
      }
      console.warn('[sync] push quote failed, will retry on next sync:', (e && e.message) || e);
      return 'failed';
    }
  }
  window.SyncQuotes = {
    toRemote: localQuoteToRemote,
    toLocal: remoteQuoteToLocal,
    adopt: adoptServerQuoteFields,
    pushWith: pushQuoteWith,
    missing: sayQuoteTableMissing,
    found: () => { quoteState.known = true; },
    ready: () => quoteState.known,
  };

  // Test and demo modes never touch the cloud. Syncing from a browser that
  // holds a real session would pull production records into the sandbox and
  // push every fixture back up to the live database.
  if (window.IS_TEST || window.IS_DEMO) {
    console.warn('[sync] test/demo mode — cloud sync disabled.');
    return;
  }
  if (!window.supabase || !window.SUPABASE_URL || !window.SUPABASE_PUBLISHABLE_KEY) {
    console.warn('[sync] Supabase not configured — running local-only.');
    return;
  }

  const supabaseClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_PUBLISHABLE_KEY);
  // Exposed so other modules (ai.js) reuse this same client instead of
  // creating their own — a second client on the same auth storage key
  // triggers Supabase's "multiple GoTrueClient instances" warning and risks
  // undefined behavior on token refresh.
  window.supabaseClient = supabaseClient;

  let currentSession = null;
  let authListeners = [];
  let statusListeners = [];
  let syncStatus = { state: 'idle', lastSyncedAt: null, error: null };

  function onAuthChange(fn) { authListeners.push(fn); }
  function onStatusChange(fn) { statusListeners.push(fn); }

  // v245 (DATA-2): what a refusal during this sync said, kept for the end
  // of it (finishedSyncStatus), which no longer covers it with "synced".
  let syncRefusalNote = null;
  function setStatus(patch) {
    if (patch && patch.state === 'partial' && patch.error && syncStatus.state === 'syncing') syncRefusalNote = patch.error;
    syncStatus = { ...syncStatus, ...patch };
    statusListeners.forEach((fn) => { try { fn(syncStatus); } catch (e) { /* ignore listener errors */ } });
  }

  function isOnline() { return typeof navigator === 'undefined' || navigator.onLine !== false; }
  // ---------- Whose device this is (v160) ----------
  // Everything Scope keeps on a phone (jobs, reports, photos, invoices, the
  // business profile) belongs to the account that put it there. Nothing used
  // to stop a second account signing in on the same phone or browser: it was
  // shown the first account's jobs, and sync would have uploaded them into
  // the second account's business. Now the device remembers its owner, and a
  // different account is signed straight back out while the owner's work is
  // here. Nothing is ever wiped to make room: there is no reliable way to know
  // that all of it reached the server.
  const OWNER_KEY = 'scope.device-owner.v1';
  // v228 review (R1-2): the review link and switch, and the working hours,
  // kept on the device before the server had their columns, go too.
  const PROFILE_KEYS = ['scope.org.v1', 'scope.me.v1', 'scope.roster.v1', 'scope.roster-ids.v1', 'field-inspect-last-rates', 'scope.sub.v1',
    'scope.reviews.v1', 'scope.workingHours.v1'];
  const readOwner = () => { try { return localStorage.getItem(OWNER_KEY) || ''; } catch (e) { return ''; } };
  const writeOwner = (id) => { try { localStorage.setItem(OWNER_KEY, id); } catch (e) { /* private window: checked again next time */ } };
  let verifiedFor = null;   // the user id this device has been checked for
  let blockedNotice = '';   // said on the sign-in screen after a refusal

  // { foreign, hasData }. Someone on the same team (in the cached roster of
  // the business whose work is here) is not foreign: it is their business's
  // work too.
  async function deviceStateFor(user) {
    const owner = readOwner();
    if (owner === user.id) return { foreign: false, hasData: true };
    const hasData = window.DB && window.DB.hasAnyLocalData ? await window.DB.hasAnyLocalData() : false;
    if (!hasData) return { foreign: false, hasData: false };
    const email = String(user.email || '').toLowerCase();
    let team = [];
    try { team = Object.keys(JSON.parse(localStorage.getItem('scope.roster.v1') || '{}')).map((e) => e.toLowerCase()); } catch (e) { /* none cached */ }
    if (email && team.includes(email)) return { foreign: false, hasData: true };
    if (owner) return { foreign: true, hasData: true };
    // No owner recorded yet (every device before v160): the work here says
    // whose it is, through the emails on its jobs and the cached team list.
    const known = window.DB && window.DB.localJobEmails ? await window.DB.localJobEmails() : new Set();
    team.forEach((e) => known.add(e));
    return { foreign: known.size > 0 && !known.has(email), hasData: true };
  }

  // 'ok' or 'blocked'. Never throws: a check that fails lets the owner in
  // (their own data) and keeps everyone else out.
  async function verifyDevice(session) {
    const user = session && session.user;
    if (!user || !user.id) { verifiedFor = null; return 'ok'; }
    if (window.IS_TEST || window.IS_DEMO) { verifiedFor = user.id; return 'ok'; }
    let state;
    try { state = await deviceStateFor(user); } catch (e) { state = { foreign: readOwner() !== '' && readOwner() !== user.id, hasData: true }; }
    if (state.foreign) {
      verifiedFor = null;
      blockedNotice = 'This phone or browser has another Scope account\u2019s work on it, so a different account '
        + 'cannot be used here. Use your own phone, or a private (incognito) window.';
      return 'blocked';
    }
    if (readOwner() !== user.id) {
      // A new owner on an empty device: the last business's name, ABN, team
      // and prices must not carry over onto this account's documents.
      if (!state.hasData) PROFILE_KEYS.forEach((k) => { try { localStorage.removeItem(k); } catch (e) { /* fine */ } });
      writeOwner(user.id);
    }
    verifiedFor = user.id;
    return 'ok';
  }

  function takeBlockedNotice() { const n = blockedNotice; blockedNotice = ''; return n; }

  // Nothing is pushed or pulled until the device is confirmed as this
  // account's: the gap between signing in and the check is otherwise a gap
  // in which someone else's jobs could be uploaded.
  function isReady() {
    // v228: nor while the sign-in waits for its two-step code, or is one
    // that still needs it (a phone opened with no signal keeps working, but
    // sends and fetches nothing until the code is given: twoStepWaiting).
    return !!currentSession && isOnline() && !twoStepHold && !twoStepWaiting()
      && !!currentSession.user && verifiedFor === currentSession.user.id
      && codeOwedFor !== currentSession.user.id;
  }
  function currentUserId() { return currentSession && currentSession.user ? currentSession.user.id : null; }

  // Synchronous identity accessor, unlike getSession() which awaits a round
  // trip. The report audit log stamps who made a change while it is already
  // mid-write, and cannot await anything without racing the save it belongs to.
  function currentUser() {
    const user = currentSession && currentSession.user;
    return user ? { id: user.id || null, email: user.email || '' } : null;
  }

  // ---------- Role ----------
  // Mirrors public.user_roles (migration 016). The server is what actually
  // enforces this — every policy checks is_admin() in Postgres, and nothing
  // here can grant a permission the database will not honour. This copy
  // exists only so the app can avoid offering a technician buttons that
  // would fail: a greyed-out Invoice button is a courtesy, not a lock.
  //
  // Defaults to 'technician', the restricted role, so a failed lookup or a
  // missing row never hands out admin rights by accident.
  let currentRole = 'technician';

  // ---------- Subcontractor (v166, migration 048) ----------
  // A subcontractor has no row in user_roles. They have a row in
  // public.subcontractors for the business they work under, and the server
  // gives them only the jobs assigned to them. subState is that row, as
  // sub_my_hosts() reports it: { subId, orgId, status, business, me }.
  //
  // Cached, because the app has to open as a subcontractor's app with no
  // signal too. Without the cache an offline start would not know what this
  // login is, and would draw a technician's screens over their jobs.
  const SUB_KEY = 'scope.sub.v1';
  let subState = null;
  const readSub = () => { try { const raw = localStorage.getItem(SUB_KEY); return raw ? JSON.parse(raw) : null; } catch (e) { return null; } };
  const writeSub = (v) => { try { if (v) localStorage.setItem(SUB_KEY, JSON.stringify(v)); else localStorage.removeItem(SUB_KEY); } catch (e) { /* private window */ } };
  // What this device last knew about this same login, or null.
  const cachedSubFor = (uid) => { const c = readSub(); return (c && uid && c.userId === uid) ? c : null; };

  async function refreshSubState() {
    const uid = currentUserId();
    try {
      const { data, error } = await supabaseClient.rpc('sub_my_hosts');
      if (error) {
        // A database without migration 048 has no subcontractors at all.
        if (/could not find the function|does not exist|schema cache/i.test(error.message || '')) {
          subState = null; writeSub(null); return;
        }
        throw error;
      }
      const picked = pickHost(data);
      subState = picked ? { ...picked, userId: uid, checkedAt: Date.now() } : null;
      writeSub(subState);
    } catch (e) {
      // No signal: go by what was true last time this login was checked.
      subState = cachedSubFor(uid);
    }
  }

  // What the owner allows this login (v216, permissions.js): the last read,
  // kept with the role (ROLE_KEY, above the guard). {} means the defaults.
  let myPermissions = {};

  function announceAccess() {
    try { document.dispatchEvent(new CustomEvent('scope-access-changed')); } catch (e) { /* nothing listening */ }
  }

  // The login the server says still owes its two-step code (v247).
  let codeOwedFor = '';

  async function refreshRole() {
    const uid = currentUserId();
    if (!uid) { currentRole = 'technician'; subState = null; myPermissions = {}; return currentRole; }
    try {
      const got = await readRoleRow(supabaseClient, uid);
      // A project that has not run migration 016 yet has no user_roles table
      // at all. Everyone there is still effectively an admin, and treating
      // them as a technician would hide invoicing from a solo operator who
      // has done nothing wrong — so an absent table means admin.
      if (got.failed) {
        currentRole = got.tableMissing ? 'admin' : (cachedRoleFor(uid) || 'technician');
        // No answer (usually no signal): what this login was last allowed.
        myPermissions = cachedPermissionsFor(uid);
        // The lookup failed (usually no signal). A login this device already
        // knows to be a subcontractor stays one.
        subState = currentRole === 'admin' ? null : cachedSubFor(uid);
        if (subState) currentRole = 'subcontractor';
        return currentRole;
      }
      const data = got.row;
      // v247 (audit SEC-4): since migration 086 the server shows nothing to a
      // sign-in that still owes its two-step code. This phone may not know
      // yet that the code was turned on from another one. That is not "off
      // the team": keep what was known, send and fetch nothing, and refresh
      // the sign-in, which brings the code box or the sign-in screen.
      if (!data && window.TwoStep && window.TwoStep.serverWantsCode && await window.TwoStep.serverWantsCode(supabaseClient)) {
        codeOwedFor = uid;
        currentRole = cachedRoleFor(uid) || 'technician';
        myPermissions = cachedPermissionsFor(uid);
        subState = currentRole === 'admin' ? null : cachedSubFor(uid);
        if (subState) currentRole = 'subcontractor';
        setTimeout(() => { supabaseClient.auth.refreshSession().catch(() => {}); }, 0);
        return currentRole;
      }
      codeOwedFor = '';
      currentRole = (data && data.role === 'admin') ? 'admin' : 'technician';
      // v216: a server without migration 062 has no permissions: the defaults.
      myPermissions = data ? cleanPermissions(data.permissions) : {};
      if (data) writeRole(uid, currentRole, myPermissions);
      else { try { localStorage.removeItem(ROLE_KEY); } catch (e) { /* private window */ } }
      if (data) {
        subState = null;
        writeSub(null);
        // Not waited for: the cached answer serves until it comes (v209).
        if (currentRole === 'technician') refreshTechInvoicing();
      } else {
        // No row in user_roles: not linked to a business, or a subcontractor.
        await refreshSubState();
        if (subState) currentRole = 'subcontractor';
      }
      // v247 (audit PROD-3): a phone of someone on a team registers itself;
      // a DEFINITE "no team row" (this read answered, with no row) asks the
      // server whether the owner removed them (team-leave.js). A failed read
      // never gets here.
      if (window.TeamLeave && typeof window.TeamLeave.afterRole === 'function') {
        window.TeamLeave.afterRole({ userId: uid, member: !!data, client: supabaseClient }).catch(() => {});
      }
    } catch (e) {
      currentRole = cachedRoleFor(uid) || 'technician';
      myPermissions = cachedPermissionsFor(uid);
      subState = currentRole === 'admin' ? null : cachedSubFor(uid);
      if (subState) currentRole = 'subcontractor';
    }
    return currentRole;
  }

  // v216: a technician's permissions, read again at every sync, so a switch
  // the owner changes on the Team screen reaches their phone next time it
  // syncs (the role itself is read at sign-in and start, as before). A
  // server without migration 062 is not asked again for ten minutes.
  let permissionsMissingUntil = 0;
  let permissionsAskedAt = 0;
  async function refreshPermissions() {
    const uid = currentUserId();
    if (!uid || currentRole !== 'technician' || !isOnline() || Date.now() < permissionsMissingUntil) return;
    permissionsAskedAt = Date.now();
    let res;
    try { res = await supabaseClient.from('user_roles').select('permissions').eq('user_id', uid).maybeSingle(); } catch (e) { return; }
    const { data, error } = res || {};
    let next;
    if (error) {
      if (!permissionsColumnMissing(error)) return; // no answer this time: keep what was known
      permissionsMissingUntil = Date.now() + 10 * 60000;
      next = {};
    } else if (!data) {
      return;
    } else {
      next = cleanPermissions(data.permissions);
    }
    if (currentRole !== 'technician' || uid !== currentUserId()) return;
    const changed = JSON.stringify(next) !== JSON.stringify(myPermissions);
    myPermissions = next;
    writeRole(uid, currentRole, myPermissions);
    if (changed) announceAccess();
  }

  // v216 review: asked again just before a technician invoices a job nobody
  // is assigned to (the invoice screen opening, the invoice going up), at
  // most once a minute. Scope syncs only on start, sign-in, signal back and
  // a pull, so a phone could go hours on a switch the owner had since
  // turned off: it offered the invoice, and every save was refused with the
  // wrong reason.
  // opts.now: asked straight away (a refusal that says the phone may be
  // behind), still one request at a time.
  const PERMISSIONS_FRESH_MS = 60000;
  let permissionsAsking = null;
  function refreshPermissionsSoon(opts) {
    if (permissionsAsking) return permissionsAsking;
    const now = !!(opts && opts.now);
    if (currentRole !== 'technician' || (!now && Date.now() - permissionsAskedAt < PERMISSIONS_FRESH_MS)) return Promise.resolve();
    permissionsAsking = refreshPermissions().catch(() => {}).finally(() => { permissionsAsking = null; });
    return permissionsAsking;
  }

  // A copy of what the owner allows this login ({} = the defaults), and one
  // permission's answer for it (permissions.js resolve; the owner is never
  // limited there).
  function permissions() { return { ...myPermissions }; }
  function permission(key) {
    if (window.TeamPermissions && typeof window.TeamPermissions.mine === 'function') return window.TeamPermissions.mine(key);
    return true;
  }

  function role() { return currentRole; }
  function isAdmin() { return currentRole === 'admin'; }
  function isSubcontractor() { return currentRole === 'subcontractor'; }
  // Approved by the host and able to work. False while an application is
  // waiting, and after access has ended.
  function isActiveSubcontractor() { return currentRole === 'subcontractor' && !!subState && subState.status === 'active'; }
  function subcontractor() { return subState ? JSON.parse(JSON.stringify(subState)) : null; }

  // Arriving from a "reset your password" email. Supabase signs the person in
  // from the link, and until v135 that was all: they were in, with no way to
  // choose the password they had come to set, so the next sign-in failed the
  // same way. Asked twice, typed by the person, sent straight to Supabase.
  async function askForNewPassword(intro) {
    const ask = (msg) => window.Common.askPrompt(msg, '', { title: 'Choose a new password', okLabel: 'Save password', inputType: 'password' });
    for (let attempt = 0; attempt < 3; attempt++) {
      const first = await ask(intro || 'You came here from a password reset email. Type the new password you want (at least 8 characters).');
      if (first == null) { window.Common.toast('Password not changed.'); return; }
      if (String(first).length < 8) { window.Common.toast('That is shorter than 8 characters. Try again.'); continue; }
      const second = await ask('Type the same password again, to be sure.');
      if (second == null) return;
      if (second !== first) { window.Common.toast('Those two did not match. Try again.'); continue; }
      const { error } = await supabaseClient.auth.updateUser({ password: first });
      if (error) {
        // v228 review (R1-3): a sign-in still waiting for its two-step code
        // is told so in plain words (two-step.js), not Supabase's.
        const plain = window.TwoStep && typeof window.TwoStep.passwordWords === 'function' ? window.TwoStep.passwordWords(error) : '';
        window.Common.toast(plain || `Password not saved: ${error.message}`);
        return;
      }
      window.Common.toast('New password saved. Use it next time you sign in.');
      return;
    }
  }

  // ---------- Two-step login (v228, two-step.js) ----------
  // After the password, an account with two-step login on still needs its
  // 6-digit code before the app opens and before anything syncs. Held here
  // (twoStepHold) and app.js draws the code box (onTwoStepNeeded). Asked:
  //   - at a real sign-in (the password was typed on this device just now);
  //   - when the app is opened with signal on a sign-in that has not had
  //     its code yet;
  //   - always, once a code was asked for on this device and not given
  //     (TwoStep.isPending), even with no signal.
  // Not asked: a phone already signed in and opened with no signal (a code
  // cannot be checked offline, and the work on the phone must go on), or a
  // token refreshed mid-visit. Synchronous: no call back into the client
  // from inside onAuthStateChange (TwoStep.needsCodeFor reads the session).
  let twoStepHold = false;
  let signInStartedAt = 0;
  const twoStepListeners = [];
  function twoStepGate(session, event) {
    const T = window.TwoStep;
    if (!session || !session.user || !T || typeof T.needsCodeFor !== 'function') { twoStepHold = false; return false; }
    if (!T.needsCodeFor(session)) {
      twoStepHold = false;
      T.clearPending();
      return false;
    }
    // v228 review (R1-1): two-step.js decides (a code box on screen holds
    // too), so the suite can check it.
    const hold = T.holdFor(session, event, { sinceSignIn: Date.now() - signInStartedAt, online: isOnline() });
    if (hold) { twoStepHold = true; T.markPending(session.user.id); }
    return hold;
  }
  function onTwoStepNeeded(fn) { twoStepListeners.push(fn); }
  // A sign-in that still needs its code but was let open (no signal when the
  // app opened, or the code was turned on from another phone since). Nothing
  // syncs; "Sync now" asks for the code (app.js), never on its own in the
  // middle of someone's work.
  function twoStepWaiting() {
    return !!currentSession && !!window.TwoStep && typeof window.TwoStep.needsCodeFor === 'function'
      && window.TwoStep.needsCodeFor(currentSession);
  }

  supabaseClient.auth.onAuthStateChange((_event, session) => {
    currentSession = session;
    // v228 review (R1-3): a reset link on an account with two-step login
    // asks for the new password after the code, not before (two-step.js).
    const T = window.TwoStep;
    const recovery = T && typeof T.recoveryStep === 'function'
      ? T.recoveryStep(_event, session)
      : (_event === 'PASSWORD_RECOVERY' ? 'ask' : '');
    if (recovery === 'ask' && window.Common) setTimeout(() => { askForNewPassword().catch(() => {}); }, 800);
    if (recovery === 'after-code' && window.Common) {
      setTimeout(() => { askForNewPassword('Your code is right. Now type the new password you want (at least 8 characters).').catch(() => {}); }, 800);
    }
    // v228: the code first. Nothing below (device, role, the app opening)
    // happens for a sign-in still waiting for it.
    if (twoStepGate(session, _event)) {
      twoStepListeners.forEach((fn) => { try { fn(session); } catch (e) { /* ignore listener errors */ } });
      return;
    }
    // Device first (v160): a session that belongs on another phone is signed
    // out before anything is drawn for it, and the listeners only ever hear
    // about the sign-out. Then role, then listeners: app.js rebuilds its UI
    // from these, and doing it the other way round renders the wrong buttons
    // for a moment.
    verifyDevice(session).then((verdict) => {
      if (verdict === 'blocked') { signOut().catch(() => {}); return; }
      refreshRole().finally(() => {
        authListeners.forEach((fn) => { try { fn(session); } catch (e) { /* ignore listener errors */ } });
      });
    });
  });

  // ---------- Field <-> column mapping ----------
  function localJobToRemote(job) {
    const row = {
      id: job.id,
      name: job.name,
      job_type: job.jobType || 'termite',
      address: job.address || '',
      address_lat: typeof job.addressLat === 'number' ? job.addressLat : null,
      address_lng: typeof job.addressLng === 'number' ? job.addressLng : null,
      notes: job.notes || '',
      client_phone: job.clientPhone || '',
      client_email: job.clientEmail || '',
      status: job.status || 'new',
      inspection_date: job.inspectionDate || null,
      inspection_time: job.inspectionTime || null,
      weather: job.weather || '',
      inspection_started_at: job.inspectionStartedAt || null,
      inspection_ended_at: job.inspectionEndedAt || null,
      next_due_at: job.nextDueAt || null,
      scheduled_at: job.scheduledAt || null,
      scheduled_duration_mins: job.scheduledDurationMins || null,
      recurring_from_id: job.recurringFromId || null,
      client_id: job.clientId || null,
      created_by: currentUserId(),
      created_at: job.createdAt,
      updated_at: job.updatedAt,
    };
    if (!jobExtraColumnsMissing) {
      // Newer columns (migrations 011-013) a project may not have run yet —
      // see pushJob's retry-without-these fallback, same pattern pushReport
      // already uses for audit_log/schema_version/document_type.
      row.reinspection_interval_months = job.reinspectionIntervalMonths || null;
      // v220: the reminder email stamps (reminder_sent_for_due_at,
      // reminder2_sent_for_due_at, reminder_last_sent_at) are written only by
      // send-client-message and are never pushed from here, only pulled
      // (remoteJobFields). This one used to be pushed: a phone holding an old
      // blank cleared it, and once the emails go by themselves the same
      // email would have gone again the next day. Migration 069 also keeps
      // them as they were whatever an older build sends.
      row.assigned_to = job.assignedTo || '';
      row.recurrence_months = job.recurrenceMonths || null;
      // Migration 019. Pushed because a technician ticks it in the app; the
      // two "sent" stamps beside it in Postgres are written only by the
      // Edge Function and are deliberately never pushed from here, or a
      // stale device could clear one and cause a second email.
      row.comms_opt_out = !!job.commsOptOut;
      // Migration 021.
      row.preferred_document_type = job.preferredDocumentType || '';
    }
    // Migration 046: the chase on a due property.
    if (!jobFollowUpMissing) row.follow_up = job.followUp || null;
    // Migration 059 (v210): which service the job was booked as. Sent only
    // when this device knows it (v210 review): a phone that pulled the job
    // before 059 has no service, and sending '' would blank the one the
    // office booked. Left out, an update leaves the column alone and a new
    // row gets its default ''.
    if (!jobServiceMissing && job.serviceId) {
      row.service_id = String(job.serviceId).slice(0, 60);
      row.service_name = String(job.serviceName || '').slice(0, 120);
    }
    // Migration 083 (v242): the calendar import that made the job and the
    // booking it came from. Sent only for an imported job, so every other
    // job is pushed exactly as before (and a database without 083 is never
    // sent the columns for them). Switched off for the session (a mark on
    // this function, set by pushJob) when the database has no 083 yet.
    if (!localJobToRemote.importOff && job.importBatch) {
      row.import_batch = String(job.importBatch).slice(0, 60);
      row.import_ref = String(job.importRef || '').slice(0, 140);
    }
    return row;
  }

  // Handed this device's copy too (v210): a database without migration 059
  // sends no service columns, and the service this device knows is kept
  // rather than wiped by every sync. Only set when there is one, so a job
  // made before services compares equal on both sides.
  // v210 review: the server's value only when it says something. Once 059 is
  // applied every job made before it has service_id '' (the column's
  // default), and taking that as the truth wiped the service from the phone
  // that booked it on the first sync after 059 (the merge saw the server
  // "change" it). A service is never cleared on purpose, so '' means "not
  // told yet", and this device's copy stands until the server has one.
  function remoteJobToLocal(rj, local) {
    const remoteId = String(rj.service_id || '');
    const serviceId = remoteId || String((local && local.serviceId) || '');
    const localName = String((local && local.serviceName) || '');
    const serviceName = remoteId
      ? (String(rj.service_name || '') || (local && local.serviceId === remoteId ? localName : ''))
      : localName;
    const out = remoteJobFields(rj);
    if (serviceId) out.serviceId = serviceId;
    if (serviceId && serviceName) out.serviceName = serviceName;
    // v210: the inspection an action plan was written for (app.js
    // writeActionPlan). Kept on this device only, so a pull keeps it; another
    // device finds the plan by its client and property instead.
    if (local && local.planForJobId) out.planForJobId = String(local.planForJobId);
    // v242 (migration 083): the calendar import that made it. The server's
    // when the database has the column and holds one; else this device's
    // (a database without 083 sends no column, and the label stays here).
    // Only when there is one, so a job never imported compares as before.
    const importBatch = String(rj.import_batch || '') || String((local && local.importBatch) || '');
    if (importBatch) {
      out.importBatch = importBatch;
      out.importRef = String(rj.import_batch ? (rj.import_ref || '') : ((local && local.importRef) || ''));
    }
    // v212 (migration 060): who else the report goes to. The server's list
    // when the database has the column. An empty one comes down as nothing
    // for a phone that never had a list (so the two compare equal), and as
    // an empty list for one that did (cleared on another device: cleared
    // here). A database without 060 sends no column, and this phone's list
    // stays.
    if (Object.prototype.hasOwnProperty.call(rj, 'extra_emails')) {
      const list = (Array.isArray(rj.extra_emails) ? rj.extra_emails : [])
        .filter((e) => typeof e === 'string' && e.trim()).map((e) => e.trim()).slice(0, 3);
      if (list.length) out.extraEmails = list;
      else if (local && Array.isArray(local.extraEmails)) out.extraEmails = [];
    } else if (local && Array.isArray(local.extraEmails)) {
      out.extraEmails = local.extraEmails.slice(0, 3);
    }
    return out;
  }

  // The job row as it is pushed: localJobToRemote, plus (v212, migration 060)
  // the extra addresses. Sent only by a phone that has a list (an empty one
  // is a list cleared on purpose); a phone that never had one leaves the
  // server's alone, so it can never blank one the office typed in.
  function jobRowForPush(job) {
    const row = localJobToRemote(job);
    if (!jobExtraEmailsMissing && job && Array.isArray(job.extraEmails)) {
      row.extra_emails = job.extraEmails.filter((e) => typeof e === 'string' && e.trim())
        .map((e) => e.trim().slice(0, 254)).slice(0, 3);
    }
    return row;
  }

  // v210 review: jobs booked as a service before migration 059 reached the
  // server without it. Once the server has the column, it holds '' for them;
  // the device that knows the service (the one that booked it) sends it once,
  // so the others get it on their next pull. Pure, so the suite can check it:
  // the jobs this device should push, given what the server sent.
  function jobsMissingService(remoteRows, localById, dead) {
    const out = [];
    for (const r of remoteRows || []) {
      if (!r || !Object.prototype.hasOwnProperty.call(r, 'service_id') || r.service_id) continue;
      if (dead && dead.has(r.id)) continue;
      const l = localById.get(r.id);
      if (l && l.serviceId) out.push(l);
    }
    return out;
  }
  // Only jobs this login may write (a technician's own; everything for the
  // owner), so a refused upsert is never retried every sync.
  async function sendMissingServices(remoteRows, dead) {
    try {
      if (currentRole === 'subcontractor' || jobServiceMissing) return;
      const me = String((currentSession && currentSession.user && currentSession.user.email) || '').toLowerCase();
      const local = new Map((await DB.getJobs()).map((j) => [j.id, j]));
      for (const job of jobsMissingService(remoteRows, local, dead)) {
        if (currentRole !== 'admin' && String(job.assignedTo || '').toLowerCase() !== me) continue;
        if (await DB.isDeleted('jobs', job.id)) continue;
        await trackedPushJob(job);
      }
    } catch (e) {
      console.warn('[sync] could not send job services:', e.message || e);
    }
  }

  function remoteJobFields(rj) {
    return {
      id: rj.id,
      name: rj.name,
      jobType: rj.job_type === 'pest_treatment' ? 'pest_treatment' : 'termite',
      address: rj.address || '',
      addressLat: typeof rj.address_lat === 'number' ? rj.address_lat : null,
      addressLng: typeof rj.address_lng === 'number' ? rj.address_lng : null,
      notes: rj.notes || '',
      clientPhone: rj.client_phone || '',
      clientEmail: rj.client_email || '',
      status: rj.status || 'new',
      inspectionDate: rj.inspection_date || null,
      inspectionTime: rj.inspection_time || null,
      weather: rj.weather || '',
      inspectionStartedAt: rj.inspection_started_at || null,
      inspectionEndedAt: rj.inspection_ended_at || null,
      nextDueAt: rj.next_due_at || null,
      reinspectionIntervalMonths: rj.reinspection_interval_months || null,
      recurrenceMonths: rj.recurrence_months || null,
      commsOptOut: !!rj.comms_opt_out,
      preferredDocumentType: rj.preferred_document_type || '',
      followUp: rj.follow_up && typeof rj.follow_up === 'object' ? rj.follow_up : null,
      // Only ever written server-side, by send-client-message — the app
      // itself never sets this locally, it only reads it back to decide
      // whether an overdue job in the backlog has already had its email
      // and should now read as "needs a call" rather than plain overdue.
      reminderSentForDueAt: rj.reminder_sent_for_due_at || null,
      // v220 (migration 069): the second reminder email (11 months), and when
      // the last one went. Server-only too, pulled for Follow-ups. Only when
      // set, so a job never emailed compares the same as before v220 and the
      // first sync after the update does not re-read every job.
      ...(rj.reminder2_sent_for_due_at ? { reminder2SentForDueAt: rj.reminder2_sent_for_due_at } : {}),
      ...(rj.reminder_last_sent_at ? { reminderLastSentAt: rj.reminder_last_sent_at } : {}),
      // Also written only server-side, by send-client-message, and pulled
      // down read-only for the same kind of reason: they are the closest
      // thing the app has to proof that a client was actually told a time.
      // routing.js needs that before it offers to move somebody — a day
      // reshuffled to save half an hour of driving is not a saving if three
      // clients were already sitting at home waiting at the old time.
      confirmationSentForAt: rj.confirmation_sent_for_at || null,
      dayBeforeSentForAt: rj.day_before_sent_for_at || null,
      scheduledAt: rj.scheduled_at || null,
      scheduledDurationMins: rj.scheduled_duration_mins || 60,
      recurringFromId: rj.recurring_from_id || null,
      clientId: rj.client_id || null,
      assignedTo: rj.assigned_to || '',
      createdAt: rj.created_at,
      updatedAt: rj.updated_at,
    };
  }

  // A report "photos" field holds [{id, blob}] locally. Blobs can't go into a
  // JSONB column, so each one is uploaded to storage and the record keeps
  // {id, path} instead. Product-list entries are also arrays of objects, so
  // the test is the presence of a blob/path key rather than "is an array".
  // v223 review: any entry, not just the first. A photo whose upload failed
  // is stored as {id} (no blob, no path), and when it was the first photo
  // of a field the whole field stopped counting as photos: the next pull
  // wrote the server's copy over this phone's without carrying the blobs
  // across, losing the only copy of that photo, and the photos after it
  // were never downloaded on other devices.
  function isMediaArray(val) {
    return Array.isArray(val) && val.some((e) => e && typeof e === 'object' && ('blob' in e || 'path' in e));
  }

  // Uploads any not-yet-uploaded photo and returns the sections object with
  // {id, path} in place of {id, blob}. Also reports back which entries gained
  // a path, so the caller can record them locally and skip re-uploading the
  // same bytes on every single save.
  // One file for a normal push (v223): always tried, as before; a success
  // ends its wait in the retry pass and a failure starts (or lengthens) it,
  // so the pass does not send the same file again in the same sync. The
  // path is null when it did not go.
  async function uploadOne(key, what, path, blob) {
    if (window.Media.uploadWithReason) {
      const r = await window.Media.uploadWithReason(path, blob);
      // A record the rules refused keeps its day's wait (v223 review): its
      // file going up again says nothing about the record being taken.
      if (key) {
        const w = uploadRetryState.get(key);
        if (r.path) { if (!(w && w.refused)) pushUploadWaits.done(key); } else pushUploadWaits.failed(key, what, r.error);
      }
      return r.path || null;
    }
    return window.Media.uploadBlob(path, blob);
  }

  // keyBase (v223): 'reports:<jobId>' or 'swms:<id>', for the retry pass's
  // waits (SyncUploadRetry). noUpload: send what has a path and nothing
  // else (the retry pass has done the uploading).
  async function sectionsForPush(jobId, sections, keyBase, noUpload) {
    const out = {};
    const newPaths = []; // {sectionId, fieldId, photoId, path}
    for (const sectionId of Object.keys(sections || {})) {
      const values = sections[sectionId] || {};
      const cleanVals = {};
      for (const fieldId of Object.keys(values)) {
        const val = values[fieldId];
        if (!isMediaArray(val)) { cleanVals[fieldId] = val; continue; }
        cleanVals[fieldId] = [];
        for (const entry of val) {
          if (entry.path) { cleanVals[fieldId].push({ id: entry.id, path: entry.path }); continue; }
          if (!entry.blob || !window.Media) { cleanVals[fieldId].push({ id: entry.id }); continue; }
          if (noUpload) { cleanVals[fieldId].push({ id: entry.id }); continue; }
          const key = keyBase ? `${keyBase}:${entry.id}` : null;
          const path = await uploadOne(key, 'A report photo',
            window.Media.pathFor(jobId, 'report', `${sectionId}-${fieldId}-${entry.id}`, entry.blob),
            entry.blob
          );
          if (path) newPaths.push({ sectionId, fieldId, photoId: entry.id, path });
          cleanVals[fieldId].push(path ? { id: entry.id, path } : { id: entry.id });
        }
      }
      out[sectionId] = cleanVals;
    }
    return { sections: out, newPaths };
  }

  // Remote carries {id, path}; this device may or may not hold the bytes.
  // Keep the local blob when we have it (no reason to re-download), and carry
  // the path forward either way so a device without the blob can fetch it.
  function mergeRemoteSections(remoteSections, localSections) {
    const merged = {};
    const ids = new Set([...Object.keys(remoteSections || {}), ...Object.keys(localSections || {})]);
    for (const sectionId of ids) {
      const remoteVals = (remoteSections && remoteSections[sectionId]) || {};
      const localVals = (localSections && localSections[sectionId]) || {};
      const mergedVals = { ...remoteVals };
      for (const fieldId of Object.keys(mergedVals)) {
        const val = mergedVals[fieldId];
        // Legacy placeholder from before media backup existed — the bytes were
        // never uploaded, so this device's copy is the only one there is.
        if (val && typeof val === 'object' && !Array.isArray(val) && '__localPhotoCount' in val) {
          mergedVals[fieldId] = localVals[fieldId] !== undefined ? localVals[fieldId] : [];
          continue;
        }
        // The server's copy may be all {id} (every upload failed); this
        // phone's copy, with the blobs, still says it is photos.
        if (!isMediaArray(val) && !(Array.isArray(val) && isMediaArray(localVals[fieldId]))) continue;
        const localById = new Map((localVals[fieldId] || []).filter((p) => p && typeof p === 'object').map((p) => [p.id, p]));
        mergedVals[fieldId] = val.map((remoteEntry) => {
          const local = remoteEntry && typeof remoteEntry === 'object' ? localById.get(remoteEntry.id) : null;
          return local && local.blob
            ? { ...remoteEntry, blob: local.blob }
            : { ...remoteEntry };
        });
      }
      merged[sectionId] = mergedVals;
    }
    return merged;
  }

  // Flipped the first time the server rejects one of these newer report
  // columns because its migration hasn't been run against this project
  // yet: audit_log/schema_version (008), document_type (015). Without this,
  // every report push would fail outright the moment this build ships,
  // until someone runs the migration — losing ordinary report sync to
  // protect a column nobody's asked for yet. Everything still exists
  // locally and pushes as soon as the column does.
  let reportAuditColumnsMissing = false;
  // Same idea, for jobs' own newer columns: assigned_to (013),
  // reinspection_interval_months (012), reminder_sent_for_due_at (011).
  let jobExtraColumnsMissing = false;

  function localReportToRemote(report, pushedSections) {
    const row = {
      job_id: report.jobId,
      sections: pushedSections,
      // aiDraft is text-only (transcript + suggested field values) — no
      // blobs involved, so unlike sections it needs no sanitizing before push.
      ai_draft: report.aiDraft || null,
      finalized_at: report.finalizedAt || null,
      updated_by: currentUserId(),
      updated_at: report.updatedAt || Date.now(),
    };
    if (!reportAuditColumnsMissing) {
      row.audit_log = Array.isArray(report.auditLog) ? report.auditLog : [];
      row.schema_version = report.schemaVersion || null;
      // Which of a termite job's four possible documents this report
      // actually is (see DOCUMENT_TYPES in report.js). Never synced before
      // migration 015 — a report pulled down on a second device, or after
      // this device's own local DB was rebuilt, silently reverted to
      // undefined, which is exactly the kind of thing that makes a
      // certificate quietly start rendering as a standard inspection. Kept
      // behind the same flag as the other two: if this migration hasn't
      // run either, it needs to drop out of the retry the same way.
      row.document_type = report.documentType || null;
      // Set once EmailService.sendReportEmail succeeds (see report.js's
      // emailReport) — check-email-status reads emailProviderId back from
      // Resend on demand. Migration 014.
      row.email_provider_id = report.emailProviderId || null;
      row.emailed_at = report.emailedAt || null;
      row.email_status = report.emailStatus || null;
    }
    return row;
  }

  // PostgREST answers an unknown column with PGRST204 — the generic code
  // covers any column name, which is why nothing here needs to list them.
  function isMissingColumnError(error) {
    if (!error) return false;
    const code = error.code || '';
    const msg = String(error.message || '');
    return code === 'PGRST204' || /audit_log|schema_version|document_type/.test(msg);
  }

  // A table that is not there yet, because its migration has not been run.
  // Worth telling apart from every other failure: it is not a bug, it is a
  // setup step, and the fix is a sentence rather than an investigation.
  // Postgres says 42P01; PostgREST reports the same thing as PGRST205 and
  // also as a schema-cache miss, so all three count.
  function isMissingTableError(error) {
    if (!error) return false;
    const code = error.code || '';
    const msg = String(error.message || '');
    return code === '42P01' || code === 'PGRST205'
      || /relation .* does not exist|could not find the table|schema cache/i.test(msg);
  }

  function remoteReportToLocal(rr, existingLocal) {
    return {
      jobId: rr.job_id,
      sections: mergeRemoteSections(rr.sections, existingLocal ? existingLocal.sections : {}),
      aiDraft: rr.ai_draft || (existingLocal ? existingLocal.aiDraft : null),
      finalizedAt: rr.finalized_at || null,
      // Falls back to whatever this device already had if an older row
      // (synced before migration 014, or a remote still missing the
      // column) doesn't carry it — never to undefined, which is the
      // silent-revert-to-inspection bug this column exists to close.
      documentType: rr.document_type || (existingLocal ? existingLocal.documentType : null),
      emailProviderId: rr.email_provider_id || (existingLocal ? existingLocal.emailProviderId : null),
      emailedAt: rr.emailed_at || (existingLocal ? existingLocal.emailedAt : null),
      emailStatus: rr.email_status || (existingLocal ? existingLocal.emailStatus : null),
      // v212: one line per address it went to, kept on the device that sent
      // it (the client's line above is what the server keeps), while it is
      // still the latest send (v212 review).
      ...sendsStillCurrent(existingLocal, rr.email_provider_id || (existingLocal ? existingLocal.emailProviderId : null)),
      // The audit log only ever grows, and each device may hold events the
      // other has never seen — a plain last-write-wins overwrite here would
      // erase exactly the history the log exists to preserve. Union by
      // timestamp+event+field instead, so no device can destroy another's
      // record of a change.
      auditLog: mergeAuditLogs(rr.audit_log, existingLocal ? existingLocal.auditLog : null),
      schemaVersion: rr.schema_version || (existingLocal ? existingLocal.schemaVersion : null),
      updatedAt: rr.updated_at,
    };
  }

  function mergeAuditLogs(remote, local) {
    const all = [...(Array.isArray(remote) ? remote : []), ...(Array.isArray(local) ? local : [])];
    const seen = new Set();
    const merged = [];
    for (const entry of all) {
      if (!entry || typeof entry !== 'object') continue;
      // v234 review (SEC-1): a kept copy's line and an email's line are
      // told apart by what they record too (the server's merge, migration
      // 078, does the same), so a line written with the same time can never
      // stand in for one already kept.
      const kept = entry.event === 'copy-kept' || entry.event === 'emailed-copy';
      const key = kept
        ? `${entry.at}|${entry.event}|${[entry.sha256, entry.path, entry.version, entry.kind, entry.of, entry.size, entry.keptSha256, entry.userId, entry.userEmail].map((v) => (v == null ? '' : String(v))).join('|')}`
        : `${entry.at}|${entry.event}|${entry.sectionId || ''}|${entry.fieldId || ''}|${entry.to || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
    return merged.sort((a, b) => (a.at || 0) - (b.at || 0));
  }

  // ---------- Tombstones ----------
  // The other half of a delete. Without one, pullAll's push-back branch sees
  // a local record the cloud lacks and helpfully re-uploads it, so deleting
  // anything only lasts until the next device syncs. See migration 018.
  let deletionsTableMissing = false;

  async function pushTombstone(table, recordId) {
    if (!isReady() || deletionsTableMissing) return false;
    // A subcontractor deletes nothing on the server (migration 048).
    if (currentRole === 'subcontractor') return false;
    try {
      const { error } = await supabaseClient.from('deletions').upsert({
        table_name: table,
        record_id: recordId,
        deleted_at: Date.now(),
        deleted_by: currentUserId(),
      });
      if (error) {
        // Refused by the server (migration 050): only an admin marks jobs,
        // reports and invoices deleted, and never a signed report that is
        // being kept. Retrying would never succeed, so stop asking.
        // v224: and a refused delete is not a delete. The marker is
        // forgotten, so the next sync brings the server's copy back here
        // instead of this device alone going without it for good.
        if (error.code === '42501' || /row-level security/i.test(error.message || '')) {
          console.warn(`[sync] the server would not record the deletion of ${table} ${recordId}; it is coming back.`);
          await DB.forgetDeletion(table, recordId).catch(() => {});
          try { window.dispatchEvent(new CustomEvent('scope:delete-refused', { detail: { table, id: recordId } })); } catch (e) { /* nothing on screen to tell */ }
          return false;
        }
        if (/relation .* does not exist|could not find the table|schema cache/i.test(error.message || '')) {
          deletionsTableMissing = true;
          console.warn('[sync] deletions table not in the database yet — run supabase-migration-018-deletions.sql. '
            + 'Until then a delete will not stick across devices.');
          return false;
        }
        throw error;
      }
      await DB.markDeletionSynced(`${table}:${recordId}`);
      return true;
    } catch (e) {
      // Left unsynced on purpose — flushPendingTombstones retries it.
      console.warn('[sync] could not record deletion, will retry:', e.message || e);
      return false;
    }
  }

  // Deletes made while offline never reached the server. Without this they
  // stay local-only, and the next pull cheerfully downloads the record again
  // — a delete that undoes itself as soon as you have signal.
  async function flushPendingTombstones() {
    if (!isReady() || deletionsTableMissing) return;
    let pending = await DB.getUnsyncedDeletions().catch(() => []);
    // v224: jobs first, each asked of the server (deleteJobRemote). Its
    // report, photo and invoice markers wait while the job's answer is not
    // in; a refusal has forgotten them, so they are read again.
    const jobIds = pending.filter((t) => t.table === 'jobs').map((t) => t.recordId);
    const unsettled = new Set();
    for (const id of jobIds) {
      const r = await deleteJobRemote(id);
      if (!r || (r.status !== 'deleted' && r.status !== 'gone' && r.status !== 'refused')) unsettled.add(id);
    }
    if (jobIds.length) pending = await DB.getUnsyncedDeletions().catch(() => []);
    pending = pending.filter((t) => t.table !== 'jobs' && !heldByJobDelete(t, unsettled));
    // v214 review: an undone contact import leaves thousands of client
    // tombstones; they go 200 to a request, not one request each.
    const clientIds = pending.filter((t) => t.table === 'clients').map((t) => t.recordId);
    if (clientIds.length > 1) await pushTombstones('clients', clientIds);
    for (const t of pending) {
      if (t.table === 'clients' && clientIds.length > 1) continue;
      if (t.table === 'captures') continue; // below
      if (t.table === 'swms') { await deleteSwmsRemote(t.recordId); continue; } // v261: with its photos
      await pushTombstone(t.table, t.recordId);
    }
    await flushPendingCaptureDeletes(pending);
  }

  // v219: a photo deleted with no signal (flushCaptureDeletesWith above).
  // Also run for a subcontractor, whose phone skips the other markers.
  // v219 review: the refusals are said at the end of pullAll, once its
  // captures pass has brought the photos back, not before.
  let refusedPhotoNotices = [];
  async function flushPendingCaptureDeletes(given) {
    if (!isReady()) return;
    const pending = given || await DB.getUnsyncedDeletions().catch(() => []);
    const refused = await flushCaptureDeletesWith({
      deleteRemote: (id, o) => deleteCaptureRemote(id, o),
      undoRefused: (t) => DB.undoRefusedCaptureDelete(t.recordId, null, { quiet: true }),
    }, pending);
    refusedPhotoNotices = refusedPhotoNotices.concat(refused);
  }
  function tellRefusedPhotoDeletes() {
    const list = refusedPhotoNotices;
    refusedPhotoNotices = [];
    for (const n of list) {
      try {
        window.dispatchEvent(new CustomEvent('scope:photo-delete-refused', { detail: { id: n.id, jobId: n.jobId, restored: false, late: true } }));
      } catch (e) { /* nothing on screen to tell */ }
    }
  }

  // v214 review: many tombstones of one table in a few requests (an undone
  // contact import). A refusal or a fault leaves the rest unsynced, and
  // flushPendingTombstones tries again next sync. Returns { ok, sent }.
  async function pushTombstones(table, ids) {
    const list = Array.from(new Set((ids || []).filter(Boolean)));
    if (!list.length) return { ok: true, sent: 0 };
    if (!isReady() || deletionsTableMissing || currentRole === 'subcontractor') return { ok: false, sent: 0 };
    let sent = 0;
    for (let i = 0; i < list.length; i += 200) {
      const chunk = list.slice(i, i + 200);
      try {
        const at = Date.now();
        const by = currentUserId();
        const { error } = await supabaseClient.from('deletions')
          .upsert(chunk.map((id) => ({ table_name: table, record_id: id, deleted_at: at, deleted_by: by })));
        if (error) {
          if (/relation .* does not exist|could not find the table|schema cache/i.test(error.message || '')) { deletionsTableMissing = true; return { ok: false, sent }; }
          throw error;
        }
        await DB.markDeletionsSynced(chunk.map((id) => `${table}:${id}`));
        sent += chunk.length;
      } catch (e) {
        console.warn('[sync] could not record those deletions, will retry:', e.message || e);
        return { ok: false, sent };
      }
    }
    return { ok: true, sent };
  }

  // Applies tombstones from other devices: anything deleted elsewhere is
  // removed here too, and recorded locally so the push-back branch below
  // knows not to re-upload it.
  // v214 review: clients too. An undone contact import was only stopped
  // from coming back; every other device kept the clients it removed.
  const LOCAL_DELETERS = {
    jobs: (id) => DB.deleteJobLocalOnly(id),
    reports: (id) => DB.deleteReportLocalOnly(id),
    captures: (id) => DB.deleteCaptureLocalOnly(id),
    invoices: (id) => DB.deleteInvoiceLocalOnly(id),
    clients: (id) => (DB.deleteClientLocalOnly ? DB.deleteClientLocalOnly(id) : Promise.resolve()),
    swms: (id) => (DB.deleteSwmsLocalOnly ? DB.deleteSwmsLocalOnly(id) : Promise.resolve()), // v261
    leads: (id) => (DB.deleteLeadLocalOnly ? DB.deleteLeadLocalOnly(id) : Promise.resolve()), // v261
  };

  // A tombstone is only a defence if every device honours it. An older
  // client that has not been updated yet does not know about them, so it
  // still pushes its local copies up — and the pull branch would then
  // happily download the resurrected rows again on every other device.
  //
  // So a tombstone also ENFORCES: if a record is back on the server but a
  // tombstone says it was deleted, and nothing has touched it since, it is
  // deleted from the server again. That is what makes a deletion stick
  // permanently rather than only until the next stale device wakes up.
  //
  // updated_at NEWER than the tombstone is left alone, deliberately. That is
  // not a resurrection — somebody deliberately created or edited a record
  // with that id after the deletion, and their work outranks an old delete.
  async function enforceTombstones(table, remoteRows) {
    if (!isReady() || deletionsTableMissing) return new Set();
    const suppressed = new Set();
    for (const row of remoteRows || []) {
      const id = table === 'reports' ? row.job_id : row.id;
      const tomb = await DB.getDeletionRecord(table, id);
      if (!tomb) continue;
      if ((row.updated_at || 0) > (tomb.deletedAt || 0)) continue; // genuinely newer
      suppressed.add(id);
      // v224 review: a job delete this device made that the server has not
      // answered yet is left to deleteJobRemote (flushPendingTombstones),
      // which asks honestly and puts the job back if refused. Deleting the
      // row here would skip that. It stays off this phone meanwhile.
      if ((table === 'jobs' || table === 'reports') && !tomb.syncedAt) continue;
      try {
        const column = table === 'reports' ? 'job_id' : 'id';
        await supabaseClient.from(table).delete().eq(column, id);
        console.info(`[sync] re-deleted ${table} ${id} — a stale device had pushed it back`);
      } catch (e) {
        console.warn('[sync] could not enforce deletion:', e.message || e);
      }
    }
    return suppressed;
  }

  // v214 review: the same rule for a table that can hold thousands of
  // tombstones (clients, after an undone import): the tombstones are read
  // once, and the rows put back are deleted 200 to a request.
  async function enforceTombstonesBatched(table, remoteRows) {
    if (!isReady() || deletionsTableMissing) return new Set();
    const all = await DB.getDeletions().catch(() => []);
    const tombs = new Map();
    for (const d of all) if (d && d.table === table) tombs.set(d.recordId, d);
    if (!tombs.size) return new Set();
    const dead = [];
    for (const row of remoteRows || []) {
      const tomb = tombs.get(row.id);
      if (!tomb) continue;
      if ((row.updated_at || 0) > (tomb.deletedAt || 0)) continue; // genuinely newer
      dead.push(row.id);
    }
    for (let i = 0; i < dead.length; i += 200) {
      const chunk = dead.slice(i, i + 200);
      try {
        const { error } = await supabaseClient.from(table).delete().in('id', chunk);
        if (error) throw error;
        console.info(`[sync] re-deleted ${chunk.length} ${table} a stale device had pushed back`);
      } catch (e) {
        console.warn('[sync] could not enforce deletion:', e.message || e);
      }
    }
    return new Set(dead);
  }

  async function isKeptLocally(jobId) {
    try {
      const RA = window.ReportAssurance;
      if (!RA || typeof RA.retention !== 'function') return false;
      const report = await DB.getReport(jobId);
      if (!report || !report.finalizedAt) return false;
      const job = await DB.getJob(jobId).catch(() => null);
      const keep = RA.retention(report, job);
      return !!(keep && !keep.grace);
    } catch (e) { return false; }
  }

  const isWaiting = (table, id) => !!(window.SyncWaiting && window.SyncWaiting.has && window.SyncWaiting.has(table, id));
  // true: nothing unsent, or it is safe in its new job.
  async function keepUnsentWork(jobId) {
    try {
      if (!(await DB.getJob(jobId))) return true;
      if (window.saveOpenWork) await window.saveOpenWork();
      if (!(await DB.unsentWork(jobId, isWaiting))) return true;
      const kept = await DB.keepWorkFromDeletedJob(jobId, isWaiting);
      if (kept) window.dispatchEvent(new CustomEvent('scope:kept-from-deleted', { detail: { oldId: jobId, newId: kept.id, name: kept.name } }));
      return true;
    } catch (e) {
      console.warn('[sync] could not keep the work on a deleted job yet:', e.message || e);
      return false;
    }
  }

  async function applyRemoteTombstones() {
    if (!isReady() || deletionsTableMissing) return 0;
    try {
      // Paged, not select('*') — see fetchAllRows. A tombstone this device
      // never reads is a record it will push straight back up.
      const rows = await fetchAllRows(supabaseClient, 'deletions');
      // Jobs first (v248), so a job with unsent work is moved whole, before
      // the markers of its own photos are applied one by one.
      rows.sort((a, b) => (a.table_name === 'jobs' ? 0 : 1) - (b.table_name === 'jobs' ? 0 : 1));
      let applied = 0;
      for (const row of rows) {
        // Before anything is recorded: a signed report being kept (3 years) is not removed from this
        // phone by a marker, whoever wrote it. The server refuses such
        // markers since migration 050; this covers any written before.
        const known = await DB.isDeleted(row.table_name, row.record_id);
        // A marker already applied here has nothing left to protect, so the
        // (two-read) retention check runs only for new ones: tombstones are
        // never pruned, and every sync reads them all.
        if (!known && (row.table_name === 'jobs' || row.table_name === 'reports') && await isKeptLocally(row.record_id)) continue;
        // v261: a statement or enquiry changed here after it was deleted
        // there is newer work, and stays (as enforceTombstones has it).
        if (!known && (row.table_name === 'swms' || row.table_name === 'leads')) {
          const mine = await (row.table_name === 'swms' ? DB.getSwms(row.record_id) : DB.getLead(row.record_id)).catch(() => null);
          if (mine && (mine.updatedAt || 0) > (row.deleted_at || 0)) continue;
        }
        // v248 (audit DATA-5): work the server never had is moved to a job of
        // its own before anything is removed. If it cannot be, the job stays
        // as it is and the next sync tries again.
        if (!known && row.table_name === 'jobs' && !(await keepUnsentWork(row.record_id))) continue;
        await DB.recordRemoteDeletion(row.table_name, row.record_id, row.deleted_at);
        if (known) continue;
        const remove = LOCAL_DELETERS[row.table_name];
        if (remove) { await remove(row.record_id).catch(() => {}); applied++; }
      }
      return applied;
    } catch (e) {
      // fetchAllRows throws rather than handing back an error object, so the
      // "migration 018 has not been run yet" case is recognised here now.
      if (/relation .* does not exist|could not find the table|schema cache/i.test(e.message || '')) {
        deletionsTableMissing = true;
        return 0;
      }
      console.warn('[sync] could not read deletions:', e.message || e);
      return 0;
    }
  }

  // ---------- Push (best effort, called from db.js after every local write) ----------

  // A row-level policy that refuses an UPDATE does not raise an error.
  // Postgres updates zero rows, PostgREST reports success, and supabase-js
  // hands back { error: null }. On an offline-first app that is the worst
  // shape a failure can take: the edit is already saved locally, the screen
  // says saved, and it never reaches the cloud — the exact silent loss the
  // rest of this file exists to prevent. Asking for the written rows back
  // (.select()) is the only way to tell "stored" from "silently refused",
  // which since migration 016 is what a technician editing somebody else's
  // job actually gets.
  function refusedByPolicy(data) {
    return Array.isArray(data) && data.length === 0;
  }

  // v213 review: said once per record and version, not on every sync. The
  // sync line keeps saying it until it is sorted out.
  const refusalsSaid = new Set();
  function reportPolicyRefusal(table, id, stamp) {
    const message = 'Not uploaded: this job belongs to another technician. '
      + 'It is still on this device. Ask whoever it is assigned to, or have it reassigned to you.';
    console.warn(`[sync] ${table} ${id} refused by a row-level policy — not backed up.`);
    setStatus({ state: 'partial', lastSyncedAt: syncStatus.lastSyncedAt, error: message });
    const key = `${table}|${id}|${stamp || ''}`;
    if (refusalsSaid.has(key)) return;
    refusalsSaid.add(key);
    if (window.appToast) window.appToast(message);
  }

  // v213 review (team diary): an upsert the server's rules refuse is not
  // zero rows, it is an ERROR: the row is there, and it is no longer this
  // login's to change ("new row violates row-level security policy (USING
  // expression)", 42501). Two technicians tapping "Take it" on the same job,
  // or the office giving a job to someone else while a phone is offline,
  // both end here. It used to be a console line and a retry every sync for
  // ever, while the phone went on saying the job was theirs. A grant that
  // is missing ("permission denied for table") is a setup fault, not this.
  function isPolicyRefusal(error) {
    if (!error) return false;
    const msg = String(error.message || '');
    return /row-level security/i.test(msg) || (error.code === '42501' && !/permission denied/i.test(msg));
  }

  // The server said no to this phone's copy of a job. Who has it there now
  // is read and taken, so this phone stops saying the job is this person's,
  // and it is said in plain words. Whatever else this phone changed on it
  // stays here (the usual "Not saved to the cloud").
  async function jobRefusedByServer(job, error) {
    let row = null;
    try {
      const { data } = await supabaseClient.from('jobs').select('id, assigned_to').eq('id', job.id).maybeSingle();
      row = data || null;
    } catch (e) { row = null; }
    const lowerOf = (s) => String(s == null ? '' : s).trim().toLowerCase();
    const theirs = row ? lowerOf(row.assigned_to) : '';
    const local = await DB.getJob(job.id).catch(() => null);
    // v217 (migration 063): a job nobody has, taken on a phone that had not
    // heard the owner switch "Can take jobs nobody is assigned to" off. It
    // is nobody's again here, said in plain words, and the switch is read
    // again so the phone offers "Ask for it" from now on.
    const takeRefused = !!error && (/scope:take-refused/.test(String(error.hint || ''))
      || /ask the owner for jobs nobody is assigned to/i.test(String(error.message || '')));
    if (takeRefused && row && !theirs && local && lowerOf(local.assignedTo)) {
      await DB.putJobRaw({ ...local, assignedTo: '' });
      const what = local.name ? `the ${local.name} job` : 'that job';
      const message = `You're set to ask the owner for jobs nobody is assigned to, so ${what} was not taken. Ask for it instead.`;
      console.warn(`[sync] job ${job.id} refused: taking a job nobody has is switched off for this login.`);
      setStatus({ state: 'partial', lastSyncedAt: syncStatus.lastSyncedAt, error: message });
      if (window.appToast) window.appToast(message);
      try { document.dispatchEvent(new CustomEvent('scope-job-refused', { detail: { jobId: job.id, assignedTo: '' } })); } catch (e) { /* nothing listening */ }
      if (typeof refreshPermissionsSoon === 'function') refreshPermissionsSoon({ now: true }).catch(() => {});
      return;
    }
    if (row && theirs && local && lowerOf(local.assignedTo) !== theirs) {
      await DB.putJobRaw({ ...local, assignedTo: theirs });
      const name = window.Team && window.Team.shortName ? window.Team.shortName(theirs)
        : (window.Org && window.Org.nameFor ? window.Org.nameFor(theirs) : theirs);
      const what = local.name || local.address || 'A job';
      const message = `${what} is ${name}'s job now: it was changed on another phone first. Your change to it was not uploaded.`;
      console.warn(`[sync] job ${job.id} refused: it is ${theirs}'s on the server now.`);
      setStatus({ state: 'partial', lastSyncedAt: syncStatus.lastSyncedAt, error: message });
      if (window.appToast) window.appToast(message);
      try { document.dispatchEvent(new CustomEvent('scope-job-refused', { detail: { jobId: job.id, assignedTo: theirs } })); } catch (e) { /* nothing listening */ }
      return;
    }
    reportPolicyRefusal('job', job.id, job.updatedAt);
  }

  // A subcontractor's job goes through sub_save_job (migration 048). It stores
  // only what is theirs to change (the inspection itself, not the client's
  // details or the booking, unless they made the job) and answers null when
  // the job is not theirs: reassigned, or their access has ended.
  // v245 (DATA-2): resolves 'ok', 'refused', 'failed' or 'offline', as pushJob.
  async function pushJobAsSubcontractor(job) {
    if (!subState) return 'offline';
    if (subState.status !== 'active') return 'refused';
    try {
      const row = localJobToRemote(job);
      row.org_id = subState.orgId;
      const { data, error } = await supabaseClient.rpc('sub_save_job', { p: row });
      if (error) throw error;
      if (!data) {
        console.warn(`[sync] job ${job.id} was not stored: it is not assigned to this login.`);
        return 'refused';
      }
      return 'ok';
    } catch (e) {
      console.warn('[sync] push job failed, will retry on next sync:', e.message || e);
      return 'failed';
    }
  }

  // The screens a subcontractor cannot reach still have code that saves
  // (a client record made from a job, for one). None of it is theirs to
  // store, and the server would refuse it on every sync for ever.
  const hostOnly = () => currentRole === 'subcontractor';

  let jobFollowUpMissing = false;
  // Migration 059 (v210): jobs.service_id / service_name.
  let jobServiceMissing = false;
  // Migration 060 (v212): jobs.extra_emails.
  let jobExtraEmailsMissing = false;
  // v245 (audit DATA-2): every push of a job is noted until the server
  // takes it (trackPush, above the test/demo guard), so the sync bar never
  // says "All backed up" while one waits. Every caller goes through this
  // (window.Sync.pushJob is this one); pushJob below does the sending.
  function trackedPushJob(job) {
    return trackPush('jobs', job && job.id, job && job.updatedAt, () => pushJob(job));
  }
  // Resolves 'ok', 'refused' (the server's rules said no), 'failed' (no
  // signal, a server fault: the next sync tries again) or 'offline'.
  async function pushJob(job) {
    if (!isReady()) return 'offline';
    if (currentRole === 'subcontractor') return pushJobAsSubcontractor(job);
    try {
      let { data, error } = await supabaseClient.from('jobs').upsert(jobRowForPush(job)).select('id');
      // v242: checked first, like the columns below, so the catch-all never
      // reads it as "no 011-013". The job goes without its import label,
      // which stays on this device (remoteJobToLocal keeps it).
      // (Migration 083: jobs.import_batch / import_ref.)
      if (error && /import_batch|import_ref/.test(String(error.message || '')) && !localJobToRemote.importOff) {
        localJobToRemote.importOff = true;
        console.warn('[sync] jobs.import_batch / import_ref not in the database yet — run supabase-migration-083-calendar-import.sql. Job sync continues without them.');
        ({ data, error } = await supabaseClient.from('jobs').upsert(jobRowForPush(job)).select('id'));
      }
      let extrasSent = !jobExtraEmailsMissing && extraListOf(job && job.extraEmails).length > 0;
      // v212: checked before everything else, for the same reason as the
      // service columns below: the catch-all would drop assigned_to with it.
      if (error && !jobExtraEmailsMissing && /extra_emails/.test(String(error.message || ''))) {
        // v212 review: only a column that is not there turns the list off
        // for the session. Its own check refusing a list (23514) is about
        // this job's list alone: the job is sent once more without it.
        const absent = error.code === 'PGRST204' || error.code === '42703'
          || (!error.code && /could not find|does not exist/i.test(String(error.message || '')));
        extrasSent = false;
        if (absent) {
          jobExtraEmailsMissing = true;
          noteExtraEmailsColumn(false);
          console.warn('[sync] jobs.extra_emails not in the database yet — run supabase-migration-060-send-copies.sql. Job sync continues without it; the addresses stay on this device.');
          ({ data, error } = await supabaseClient.from('jobs').upsert(jobRowForPush(job)).select('id'));
        } else {
          console.warn('[sync] the database refused this job\'s extra addresses; the job is sent without them:', error.message || error);
          ({ data, error } = await supabaseClient.from('jobs').upsert(jobRowForPush({ ...job, extraEmails: undefined })).select('id'));
        }
      }
      // Checked first (v210): PostgREST names an unknown column with the
      // generic PGRST204, which the catch-all below would read as "no 011-013"
      // and drop assigned_to and the rest along with it.
      if (error && !jobServiceMissing && /service_id|service_name/.test(String(error.message || ''))) {
        jobServiceMissing = true;
        console.warn('[sync] jobs.service_id / service_name not in the database yet — run supabase-migration-059-services.sql. Job sync continues without them.');
        ({ data, error } = await supabaseClient.from('jobs').upsert(jobRowForPush(job)).select('id'));
      }
      if (error && !jobFollowUpMissing && /follow_up/.test(String(error.message || ''))) {
        jobFollowUpMissing = true;
        console.warn('[sync] jobs.follow_up not in the database yet — run supabase-migration-046-follow-ups.sql. Job sync continues without it.');
        ({ data, error } = await supabaseClient.from('jobs').upsert(jobRowForPush(job)).select('id'));
      }
      if (error && !jobExtraColumnsMissing && isMissingColumnError(error)) {
        jobExtraColumnsMissing = true;
        console.warn('[sync] jobs.assigned_to / reinspection_interval_months / reminder_sent_for_due_at not in the database yet — run migrations 011-013. Job sync continues without them.');
        ({ data, error } = await supabaseClient.from('jobs').upsert(jobRowForPush(job)).select('id'));
      }
      // v214 review: the job's client was removed on the server (an import
      // undone, or a client deleted, while this phone was offline). The
      // job keeps its own copy of who it is for (migration 029: ON DELETE
      // SET NULL), so it goes without the link instead of failing every
      // sync for ever, with its report held back behind it.
      if (error && error.code === '23503' && /client/i.test(`${error.message || ''} ${error.details || ''}`) && job.clientId) {
        console.warn('[sync] this job\'s client is no longer on the server; the job is sent without the link.');
        job = { ...job, clientId: null };
        await DB.putJobRaw(job).catch(() => {});
        ({ data, error } = await supabaseClient.from('jobs').upsert(jobRowForPush(job)).select('id'));
      }
      if (error && isPolicyRefusal(error)) { await jobRefusedByServer(job, error); return 'refused'; }
      if (error) throw error;
      if (refusedByPolicy(data)) { reportPolicyRefusal('job', job.id); return 'refused'; }
      // v212 review: the server holds this job's list now, so a '{}' from it
      // later means the list was cleared on another device.
      if (extrasSent && !jobExtraEmailsMissing) await DB.setSyncBase(EXTRA_HELD_TABLE, job.id, { held: true }).catch(() => {});
      return 'ok';
    } catch (e) {
      console.warn('[sync] push job failed, will retry on next sync:', e.message || e);
      return 'failed';
    }
  }

  // v212 review: before the jobs are matched up, the rows whose '{}' only
  // means "not told yet" (settleExtraEmailRows above). Reads which jobs this
  // device knows the server held a list for, and remembers the ones it holds
  // now. A pull that shows the column also ends "no column" for the session
  // (migration 060 applied while the app was open).
  async function settleJobExtraEmails(remoteJobs, localJobs) {
    const localById = new Map((localJobs || []).map((j) => [j.id, j]));
    const held = new Set();
    for (const r of remoteJobs || []) {
      if (!r || !Object.prototype.hasOwnProperty.call(r, 'extra_emails') || extraListOf(r.extra_emails).length) continue;
      const l = localById.get(r.id);
      if (!l || !extraListOf(l.extraEmails).length) continue;
      if (await DB.getSyncBase(EXTRA_HELD_TABLE, r.id).catch(() => null)) held.add(r.id);
    }
    const out = settleExtraEmailRows(remoteJobs, localById, held);
    for (const id of out.heldNow) {
      if (!(await DB.getSyncBase(EXTRA_HELD_TABLE, id).catch(() => null))) await DB.setSyncBase(EXTRA_HELD_TABLE, id, { held: true }).catch(() => {});
    }
    if (out.column !== null) noteExtraEmailsColumn(out.column);
    if (out.column) jobExtraEmailsMissing = false;
    return out;
  }
  // The jobs whose list the server has not been told, sent once. Only jobs
  // this login may write, as for the services above.
  async function sendHeldExtraEmails(ids, dead) {
    try {
      if (!ids || !ids.length || currentRole === 'subcontractor' || jobExtraEmailsMissing) return;
      const me = String((currentSession && currentSession.user && currentSession.user.email) || '').toLowerCase();
      for (const id of ids) {
        if (dead && dead.has(id)) continue;
        const job = await DB.getJob(id).catch(() => null);
        if (!job || !extraListOf(job.extraEmails).length) continue;
        if (currentRole !== 'admin' && String(job.assignedTo || '').toLowerCase() !== me) continue;
        if (await DB.isDeleted('jobs', job.id)) continue;
        await trackedPushJob(job);
      }
    } catch (e) {
      console.warn('[sync] could not send the jobs\' extra addresses:', e.message || e);
    }
  }

  // Resolves 'ok' when the server took it, 'refused' by its rules, 'failed'
  // (no signal, an error) or 'closed'/'offline' when nothing was sent (v223:
  // the photo retry keeps a path only once its record is taken).
  // v245 (audit DATA-2): noted until the server takes it, as trackedPushJob.
  function trackedPushReport(report, opts) {
    return trackPush('reports', report && report.jobId, report && report.updatedAt, () => pushReport(report, opts));
  }
  async function pushReport(report, opts) {
    if (!isReady()) return 'offline';
    if (currentRole === 'subcontractor') {
      // Signed and submitted: the server takes no further copy from a
      // subcontractor until the host sends the report back (migration 048),
      // so there is no point uploading for a save that will be refused.
      const base = await DB.getSyncBase('reports', report.jobId).catch(() => null);
      if (base && base.finalizedAt) return 'closed';
    }
    try {
      const pushed = await sectionsForPush(report.jobId, report.sections, `reports:${report.jobId}`, !!(opts && opts.noUpload));
      const { newPaths } = pushed;
      let { sections } = pushed;
      // v249 (DATA-1): against the server's copy, read once the photos are
      // up, however long they took. `row` is what goes; `report` stays this
      // phone's own.
      let row = report;
      let fresh = null;
      if (opts && opts.fresh) {
        const own = { ...report, sections };
        fresh = await window.SyncFresh.freshCopy({ ...opts.fresh, record: own });
        if (!fresh.record) return 'ok';
        row = fresh.record;
        sections = row.sections;
      }
      // v218 (B19): a subcontractor's copy goes through sub_save_report, or
      // with the business's client email put back (saveReportForSub).
      const send = () => (currentRole === 'subcontractor'
        ? saveReportForSub(supabaseClient, localReportToRemote(row, sections))
        : supabaseClient.from('reports').upsert(localReportToRemote(row, sections)).select('job_id'));
      let { data, error } = await send();
      if (error && !reportAuditColumnsMissing && isMissingColumnError(error)) {
        reportAuditColumnsMissing = true;
        console.warn('[sync] reports.audit_log / schema_version not in the database yet — run supabase-migration-008-audit-trail.sql. Report sync continues without them.');
        ({ data, error } = await send());
      }
      // v213 review: refused by the server's rules is said, not retried in
      // silence for ever (see jobRefusedByServer).
      if (error && isPolicyRefusal(error)) { reportPolicyRefusal('report', report.jobId, report.updatedAt); return 'refused'; }
      if (error) throw error;
      // v223: a copy the rules took no row of is not "backed up", so the
      // photo paths are not kept here either.
      if (refusedByPolicy(data)) { reportPolicyRefusal('report', report.jobId); return 'refused'; }
      if (fresh) await window.SyncFresh.noteSent({ ...opts.fresh, ...fresh, own: { ...report, sections: pushed.sections } });
      // Record the storage paths locally so the next save doesn't re-upload
      // bytes that are already backed up. putReportRaw deliberately does NOT
      // re-trigger a push, which would otherwise loop forever.
      if (newPaths.length) {
        const local = await DB.getReport(report.jobId);
        if (local) {
          for (const { sectionId, fieldId, photoId, path } of newPaths) {
            const arr = local.sections && local.sections[sectionId] && local.sections[sectionId][fieldId];
            if (!Array.isArray(arr)) continue;
            const entry = arr.find((p) => p.id === photoId);
            if (entry) entry.path = path;
          }
          await DB.putReportRaw(local);
        }
      }
      return 'ok';
    } catch (e) {
      console.warn('[sync] push report failed, will retry on next sync:', e.message || e);
      return 'failed';
    }
  }

  // ---------- Captures ----------
  // Metadata goes to Postgres, bytes go to storage. The upload happens first
  // so the row is never written claiming a path that doesn't exist yet.
  // Resolves 'ok', 'refused', 'failed', 'deleted' or 'offline' (see pushReport).
  async function pushCapture(capture, opts) {
    if (!isReady()) return 'offline';
    try {
      let photoPath = capture.photoPath || null;
      let audioPath = capture.audioPath || null;
      if (window.Media && !(opts && opts.noUpload)) {
        // v223: the retry pass's waits are told how this went.
        const kPhoto = `captures:${capture.id}:photo`;
        const kAudio = `captures:${capture.id}:audio`;
        if (!photoPath && capture.photoBlob) {
          photoPath = await uploadOne(kPhoto, 'A photo',
            window.Media.pathFor(capture.jobId, 'capture', capture.id, capture.photoBlob), capture.photoBlob);
        }
        if (!audioPath && capture.audioBlob) {
          audioPath = await uploadOne(kAudio, 'A voice note',
            window.Media.pathFor(capture.jobId, 'memo', capture.id, capture.audioBlob), capture.audioBlob);
        }
      }
      const { error } = await supabaseClient.from('captures').upsert({
        id: capture.id,
        job_id: capture.jobId,
        zone: capture.zone || '',
        type: capture.type || 'photo',
        note: capture.note || '',
        suggested_zone: capture.suggestedZone || '',
        photo_path: photoPath,
        audio_path: audioPath,
        created_at: capture.createdAt,
        updated_at: capture.updatedAt || capture.createdAt,
        created_by: currentUserId(),
      });
      if (error && isPolicyRefusal(error)) { reportPolicyRefusal('photo', capture.jobId, capture.updatedAt || capture.createdAt); return 'refused'; }
      if (error) throw error;
      // v219 review: deleted on this phone while it was uploading (a wrong
      // photo deleted straight away, on weak signal). The delete may have
      // found no row and sent its marker; this upsert then put the row back.
      // So the row comes off again, and the photo is not written back here.
      if (await DB.isDeleted('captures', capture.id).catch(() => false)) {
        const r = await deleteCaptureRemote(capture.id, { jobId: capture.jobId });
        if (r && r.status === 'refused') await DB.undoRefusedCaptureDelete(capture.id, { ...capture, photoPath, audioPath });
        return 'deleted';
      }
      // Remember the paths so the next edit doesn't re-upload the same bytes.
      if (photoPath !== (capture.photoPath || null) || audioPath !== (capture.audioPath || null)) {
        await DB.putCaptureRaw({ ...capture, photoPath, audioPath });
      }
      return 'ok';
    } catch (e) {
      console.warn('[sync] push capture failed, will retry on next sync:', e.message || e);
      return 'failed';
    }
  }


  function remoteCaptureToLocal(rc, existingLocal) {
    return {
      id: rc.id,
      jobId: rc.job_id,
      zone: rc.zone || '',
      type: rc.type || 'photo',
      note: rc.note || '',
      suggestedZone: rc.suggested_zone || '',
      photoPath: rc.photo_path || null,
      audioPath: rc.audio_path || null,
      // Bytes are fetched separately by pullMissingMedia — keep whatever this
      // device already holds rather than dropping it or re-downloading.
      photoBlob: existingLocal ? existingLocal.photoBlob || null : null,
      audioBlob: existingLocal ? existingLocal.audioBlob || null : null,
      createdAt: rc.created_at,
      updatedAt: rc.updated_at,
    };
  }

  // v219: the server's answer decides what happens next (deleteCaptureOnServer
  // above). Refused: no deletion marker is sent, or every other device would
  // remove its copy (and the owner's phone would delete the row) of a photo
  // the server kept; db.js puts it back here and says so. No signal: the
  // marker waits, and flushPendingTombstones tries the row again. Resolves
  // { status }.
  async function deleteCaptureRemote(id, opts) {
    if (!isReady()) return { status: 'offline' };
    return deleteCaptureRemoteWith({
      client: supabaseClient,
      role: currentRole,
      pushTombstone: (table, rid) => pushTombstone(table, rid),
      markSub: (rid, jobId) => markSubCaptureDeleted(rid, jobId),
    }, id, opts);
  }

  // v219: a subcontractor has no team row, so the deletions table's own
  // rules (050) do not let them write a marker. Without one the business's
  // phones, which still hold the photo, would send it straight back up.
  // Migration 068's sub_mark_capture_deleted writes it for them, in their
  // job's business, once the photo is gone from the server. Before 068 the
  // delete itself is refused, so this is never reached.
  async function markSubCaptureDeleted(id, jobId) {
    if (!jobId || deletionsTableMissing) return false;
    try {
      const { data, error } = await supabaseClient.rpc('sub_mark_capture_deleted', { p_capture_id: id, p_job_id: jobId });
      if (error) throw error;
      if (data === true) await DB.markDeletionSynced(`captures:${id}`);
      return data === true;
    } catch (e) {
      console.warn('[sync] could not record the deletion of photo', id, e.message || e);
      return false;
    }
  }

  // Same reasoning as reportAuditColumnsMissing/jobExtraColumnsMissing —
  // migration 014's email_provider_id/emailed_at/email_status columns may
  // not exist on this project yet. The flags live in invoiceColumns (above
  // the guard, with pushInvoiceWith).
  function localInvoiceToRemote(invoice, columns) {
    const cols = columns || invoiceColumns;
    const row = {
      id: invoice.id,
      job_id: invoice.jobId,
      number: invoice.number,
      issue_date: invoice.issueDate,
      due_date: invoice.dueDate,
      client_name: invoice.clientName || '',
      client_email: invoice.clientEmail || '',
      property_address: invoice.propertyAddress || '',
      reference: invoice.reference || '',
      line_items: invoice.lineItems || [],
      gst_registered: invoice.gstRegistered !== false,
      status: invoice.status || 'draft',
      xero_invoice_id: invoice.xeroInvoiceId || null,
      xero_status: invoice.xeroStatus || null,
      created_at: invoice.createdAt,
      updated_at: invoice.updatedAt || invoice.createdAt,
      created_by: currentUserId(),
    };
    if (!cols.extraMissing) {
      row.email_provider_id = invoice.emailProviderId || null;
      row.emailed_at = invoice.emailedAt || null;
      row.email_status = invoice.emailStatus || null;
    }
    // Migration 035. Left off until it exists, like the columns above.
    if (!cols.paidMissing) row.paid_at = invoice.paidAt || null;
    // Migration 047: cash, card or bank transfer.
    if (!cols.paidMethodMissing) row.paid_method = invoice.paidMethod || null;
    // v245 (audit DATA-7, migration 084): when someone last tapped "Mark not
    // paid". The server clears paid only for a save carrying a new one, so a
    // copy that never saw the payment cannot set it back to unpaid. Sent only
    // when there is one.
    if (!cols.unpaidMissing && invoice.unpaidAt) row.unpaid_at = invoice.unpaidAt;
    // v218 (B02, migration 065): the notes of changes made after it was
    // sent. Sent only when there are some, so an invoice never changed after
    // sending is stored exactly as before, with or without 065.
    if (!cols.sentChangesMissing && Array.isArray(invoice.sentChanges) && invoice.sentChanges.length) row.sent_changes = invoice.sentChanges;
    return row;
  }

  // Said once for each version of an invoice the server refused (v209).
  // v216: in the words of what it hung on (a job nobody is assigned to, with
  // the owner's switch off), and not at all for one the server already has
  // and simply no longer shows this login (info.quiet): that is not lost
  // work, and saying it for every such invoice at once was noise.
  function reportInvoiceRefusal(inv, info) {
    if (info && info.quiet) {
      console.info(`[sync] invoice ${inv.id} is no longer shown to this login; the server keeps it. Kept on this device too.`);
      return;
    }
    // v216 review: said already for this invoice (an earlier version, the
    // same reason); kept on this device, and not said for every save.
    if (info && info.repeat) {
      console.info(`[sync] invoice ${inv.id} refused again for the same reason; kept on this device, already said.`);
      return;
    }
    const message = refusalWords(inv, info);
    // Kept with the waiting invoice, so the bar still says what to do at
    // every later sync and after a restart (review R2-3).
    noteWaitingWords('invoices', inv && inv.id, message);
    console.warn(`[sync] invoice ${inv.id} refused by a row-level policy, kept on this device and not sent again until it or its job changes.`);
    setStatus({ state: 'partial', lastSyncedAt: syncStatus.lastSyncedAt, error: message });
    if (window.appToast) window.appToast(message);
  }

  // Resolves pushInvoiceWith's { result, invoice }, or { result: 'offline' }
  // (not signed in, or a subcontractor's phone) or { result: 'error' } (no
  // signal, a server fault: the next sync retries). Since v209 the Square
  // copy waits for 'stored' before it asks the server to copy the invoice.
  // v245 (audit DATA-2): noted until the server holds it, as trackedPushJob. A
  // refusal of a version the server already holds (quiet), or one skipped
  // because it was refused before, is told apart by serverHas.
  function trackedPushInvoice(invoice, how) {
    return trackPush('invoices', invoice && invoice.id, invoiceStamp(invoice), how || (() => pushInvoice(invoice)), async (res) => {
      const r = res && res.result;
      if (r === 'stored' || r === 'renumbered') return 'ok';
      if (r === 'refused') return res.quiet ? 'ok' : 'refused';
      if (r === 'skipped') return (await serverHas((res && res.invoice) || invoice)) ? 'ok' : 'refused';
      if (r === 'offline') return hostOnly() ? 'skip' : 'offline';
      return 'failed';
    });
  }
  async function pushInvoice(invoice) {
    if (!isReady() || hostOnly()) return { result: 'offline', invoice };
    const I = window.Invoicing;
    try {
      // v216: what a refusal would hang on, for a technician: who the job is
      // assigned to, and whether the owner lets them invoice jobs nobody is.
      const job = invoice && invoice.jobId ? await DB.getJob(invoice.jobId).catch(() => null) : null;
      // v216 review: on a job nobody is assigned to, what the owner allows is
      // asked again first (at most once a minute), so the refusal says the
      // right thing and a switch turned back on lets it through.
      if (currentRole === 'technician' && job && !String(job.assignedTo || '').trim()) await refreshPermissionsSoon();
      const who = currentRole === 'admin'
        ? { admin: true }
        : { admin: false, unassigned: !window.TeamPermissions || window.TeamPermissions.resolve(myPermissions, 'invoiceUnassigned') };
      const nobodyJob = !!job && !String(job.assignedTo || '').trim();
      const unassignedOff = !who.admin && nobodyJob && who.unassigned === false;
      const userId = currentUserId();
      return await pushInvoiceWith(supabaseClient, invoice, {
        toRow: localInvoiceToRemote,
        numberInvoice: I && I.numberInvoice ? (inv) => I.numberInvoice(inv) : null,
        renumber: I && I.renumberInvoice ? (inv) => I.renumberInvoice(inv) : null,
        context: refusalContext(job, who),
        // Reached the server before and not changed since: the server has it
        // (a pull agreed on it, or this phone stored it there, v216 review).
        quiet: serverHas,
        onStored: noteStored,
        onRefused: (inv, info) => {
          const said = { ...(info || {}), unassignedOff };
          // v216 review: refused on a job nobody has while this phone thought
          // the owner allowed it (it asks at most once a minute): asked again
          // straight away, so it is said for the right reason, once.
          if (!said.quiet && !said.repeat && nobodyJob && !who.admin && who.unassigned !== false) {
            recheckUnassignedRefusal(inv, job, userId, async () => { await refreshPermissionsSoon({ now: true }); return myPermissions; })
              .catch(() => false)
              .then((off) => reportInvoiceRefusal(inv, { ...said, unassignedOff: off }));
            return;
          }
          reportInvoiceRefusal(inv, said);
        },
        onRenumbered: (old, inv) => {
          if (window.appToast) window.appToast(renumberedWords(old, inv));
        },
        userId,
        // Asked only after a refusal: is the invoice's job in the cloud yet?
        jobOnServer: async (jobId) => {
          const { data, error } = await supabaseClient.from('jobs').select('id').eq('id', jobId).maybeSingle();
          if (error) return null;
          return !!data;
        },
      });
    } catch (e) {
      console.warn('[sync] push invoice failed, will retry on next sync:', e.message || e);
      return { result: 'error', invoice, error: (e && e.message) || String(e), jobNotThere: !!(e && e.jobNotThere) };
    }
  }

  // ---------- The business's invoice counter (v209, migration 057) ----------
  // Every number comes from one counter per business, so the PC and a
  // technician's phone never hand out the same one. With no signal there is
  // no number yet; a database without 057 answers "missing", and the device
  // keeps its own count (invoicing.js) until it has one. That answer is
  // trusted for ten minutes, so the counter is found soon after 057 is run.
  let counterMissingUntil = 0;
  async function nextSharedInvoiceNumber(opts) {
    if (!isReady()) return { offline: true };
    if (currentRole === 'subcontractor') return { failed: true };
    if (Date.now() < counterMissingUntil) return { missing: true };
    const I = window.Invoicing;
    const year = opts && Number.isInteger(opts.year) ? opts.year : new Date().getFullYear();
    let res;
    try { res = await supabaseClient.rpc('next_invoice_number', { p_year: year }); }
    catch (e) { return { offline: true }; }
    const answer = I && I.readCounterAnswer ? I.readCounterAnswer(res) : { failed: true };
    if (answer.missing) {
      counterMissingUntil = Date.now() + 10 * 60000;
      console.warn('[sync] no invoice counter in the database yet — run supabase-migration-057-technician-invoices.sql. Invoices are numbered on this device until then.');
    }
    return answer;
  }
  if (window.Invoicing && typeof window.Invoicing.setNumberSource === 'function') {
    window.Invoicing.setNumberSource(nextSharedInvoiceNumber);
  }

  // ---------- Technicians' invoices: does the server take them? (v209) ----------
  // A technician's invoices are stored only once the business's database has
  // migration 057. Until this phone has seen that, it offers a technician no
  // invoicing, so nothing they make is left stranded on it (and the office
  // does not invoice the same job again). Asked with a question that changes
  // nothing (tech_may_invoice_job), and remembered for offline starts.
  const TECH_INVOICING_KEY = 'scope.tech-invoicing.v1';
  const readTechInvoicing = () => { try { return JSON.parse(localStorage.getItem(TECH_INVOICING_KEY) || 'null'); } catch (e) { return null; } };
  function techInvoicingReady() {
    if (currentRole === 'admin') return true;
    if (currentRole !== 'technician') return false;
    const c = readTechInvoicing();
    const uid = currentUserId();
    return !!(c && uid && c.userId === uid && c.ready === true);
  }
  async function refreshTechInvoicing() {
    const uid = currentUserId();
    if (!uid || currentRole !== 'technician' || !isOnline()) return;
    try {
      const { error } = await supabaseClient.rpc('tech_may_invoice_job', { p_job_id: '' });
      let ready;
      if (!error) ready = true;
      else if (window.Invoicing && window.Invoicing.readCounterAnswer({ error }).missing) ready = false;
      else return; // no answer this time: keep what was known
      const before = techInvoicingReady();
      try { localStorage.setItem(TECH_INVOICING_KEY, JSON.stringify({ userId: uid, ready, at: Date.now() })); } catch (e) { /* asked again next start */ }
      // The first start after 057 (v209 review): the screens already drawn
      // without the Invoice button are told, so it appears without waiting
      // for the next redraw.
      if (techInvoicingReady() !== before) announceAccess();
    } catch (e) { /* no signal: keep what was known */ }
  }

  // remoteInvoiceToLocal lives above, beside window.SyncInvoices (v211), so
  // the tests can reach it.

  // ---------- Referrals (migration 035) ----------
  function localReferralToRemote(r) {
    return {
      id: r.id,
      referrer_client_id: r.referrerClientId || null,
      referrer_name: r.referrerName || '',
      referred_client_id: r.referredClientId || null,
      referred_lead_id: r.referredLeadId || null,
      referred_job_id: r.referredJobId || null,
      referred_name: r.referredName || '',
      status: r.status || 'pending',
      amount_cents: Number.isFinite(Number(r.amountCents)) ? Math.round(Number(r.amountCents)) : 5000,
      earned_at: r.earnedAt || null,
      earned_invoice_id: r.earnedInvoiceId || null,
      credited_invoice_id: r.creditedInvoiceId || null,
      credited_at: r.creditedAt || null,
      void_reason: r.voidReason || '',
      notes: r.notes || '',
      created_by: currentUserId(),
      created_at: r.createdAt,
      updated_at: r.updatedAt || r.createdAt,
    };
  }

  function remoteReferralToLocal(rr) {
    return {
      id: rr.id,
      referrerClientId: rr.referrer_client_id || null,
      referrerName: rr.referrer_name || '',
      referredClientId: rr.referred_client_id || null,
      referredLeadId: rr.referred_lead_id || null,
      referredJobId: rr.referred_job_id || null,
      referredName: rr.referred_name || '',
      status: rr.status || 'pending',
      amountCents: Number.isFinite(Number(rr.amount_cents)) ? Number(rr.amount_cents) : 5000,
      earnedAt: rr.earned_at || null,
      earnedInvoiceId: rr.earned_invoice_id || null,
      creditedInvoiceId: rr.credited_invoice_id || null,
      creditedAt: rr.credited_at || null,
      voidReason: rr.void_reason || '',
      notes: rr.notes || '',
      createdAt: rr.created_at,
      updatedAt: rr.updated_at,
    };
  }

  async function pushReferral(referral) {
    if (!isReady() || hostOnly()) return;
    try {
      const { data, error } = await supabaseClient
        .from('referrals').upsert(localReferralToRemote(referral)).select('id');
      if (error) throw error;
      if (refusedByPolicy(data)) reportPolicyRefusal('referral', referral.id);
    } catch (e) {
      if (isMissingTableError(e)) {
        console.warn('[sync] the referrals table is not in the database yet — run supabase-migration-035-referrals.sql. Referrals stay on this device until then.');
        return;
      }
      console.warn('[sync] push referral failed, will retry on next sync:', e.message || e);
    }
  }

  // ---------- SOP library (migration 036) ----------
  function localSopToRemote(s) {
    return {
      id: s.id,
      code: s.code || '',
      title: s.title || '',
      category: s.category || '',
      owner: s.owner || '',
      status: s.status || 'draft',
      version: Number(s.version) || 0,
      body: s.body || '',
      change_note: s.changeNote || '',
      review_interval_months: Number(s.reviewIntervalMonths) || 12,
      approved_at: s.approvedAt || null,
      approved_by: s.approvedBy || '',
      last_reviewed_at: s.lastReviewedAt || null,
      last_reviewed_by: s.lastReviewedBy || '',
      next_review_at: s.nextReviewAt || null,
      draft: s.draft || null,
      history: Array.isArray(s.history) ? s.history : [],
      acknowledgements: Array.isArray(s.acknowledgements) ? s.acknowledgements : [],
      retired_at: s.retiredAt || null,
      retired_reason: s.retiredReason || '',
      template_key: s.templateKey || '',
      created_by: currentUserId(),
      created_at: s.createdAt,
      updated_at: s.updatedAt || s.createdAt,
    };
  }

  function remoteSopToLocal(rs) {
    return {
      id: rs.id,
      code: rs.code || '',
      title: rs.title || '',
      category: rs.category || '',
      owner: rs.owner || '',
      status: rs.status || 'draft',
      version: Number(rs.version) || 0,
      body: rs.body || '',
      changeNote: rs.change_note || '',
      reviewIntervalMonths: Number(rs.review_interval_months) || 12,
      approvedAt: rs.approved_at || null,
      approvedBy: rs.approved_by || '',
      lastReviewedAt: rs.last_reviewed_at || null,
      lastReviewedBy: rs.last_reviewed_by || '',
      nextReviewAt: rs.next_review_at || null,
      draft: rs.draft || null,
      history: Array.isArray(rs.history) ? rs.history : [],
      acknowledgements: Array.isArray(rs.acknowledgements) ? rs.acknowledgements : [],
      retiredAt: rs.retired_at || null,
      retiredReason: rs.retired_reason || '',
      templateKey: rs.template_key || '',
      createdAt: rs.created_at,
      updatedAt: rs.updated_at,
    };
  }

  async function pushSop(sop) {
    if (!isReady() || hostOnly()) return;
    try {
      const { data, error } = await supabaseClient.from('sops').upsert(localSopToRemote(sop)).select('id');
      if (error) throw error;
      if (refusedByPolicy(data)) reportPolicyRefusal('SOP', sop.id);
    } catch (e) {
      if (isMissingTableError(e)) {
        console.warn('[sync] the sops table is not in the database yet — run supabase-migration-036-sop-library.sql. SOPs stay on this device until then.');
        return;
      }
      console.warn('[sync] push SOP failed, will retry on next sync:', e.message || e);
    }
  }

  // ---------- Clients ----------
  function localClientToRemote(client) {
    return {
      id: client.id,
      name: client.name || '',
      phone: client.phone || '',
      email: client.email || '',
      address: client.address || '',
      notes: client.notes || '',
      created_by: currentUserId(),
      created_at: client.createdAt,
      updated_at: client.updatedAt,
      // Migration 046: an offboarded customer.
      ...(clientArchiveMissing ? {} : { archived_at: client.archivedAt || null, archived_reason: client.archivedReason || null }),
      // Migration 061 (v214): contact type, the dates a contact import
      // brought (history only: nothing on the server reads them), which
      // import made the client, and the calls logged for a client with no
      // job yet. Left off until the database has them.
      ...(clientExtrasMissing ? {} : clientExtrasOf(client)),
      // Migration 072 (v227): the client's saved locations. Left off until
      // the database has the column, so a server without it still takes
      // the name, phone and the rest.
      ...(clientSitesMissing ? {} : { sites: clientSitesOf(client) }),
    };
  }

  // ---------- A client's locations (v227, migration 072) ----------
  // The same "missing column: left off, held, sent later" pattern as the
  // 061 extras below, kept apart from them: a server can have 061 and not
  // 072, and one missing must never cost the other.
  let clientSitesMissing = false;
  let clientSitesKnown = null;
  // "clients_sites_shape" (the check) does not match: \b needs a non-word
  // character before "sites", and "_" is a word character.
  const CLIENT_SITES_RE = /\bsites\b/;
  // Tidied the same way the app tidies them (clients.js), so a hand-edited
  // value on this device cannot fail the database's check and hold back the
  // client's name and phone with it.
  function clientSitesOf(client) {
    const C = typeof window !== 'undefined' ? window.Clients : null;
    const list = Array.isArray(client && client.sites) ? client.sites : [];
    return C && typeof C.cleanSites === 'function' ? C.cleanSites(list) : list.slice(0, 500);
  }
  const HELD_SITES_KEY = 'scope.client-sites-held.v1';
  let heldSites = null;
  let heldSitesToSend = [];
  function heldSitesSet() {
    if (!heldSites) {
      try { const a = JSON.parse(localStorage.getItem(HELD_SITES_KEY) || '[]'); heldSites = new Set(Array.isArray(a) ? a : []); } catch (e) { heldSites = new Set(); }
    }
    return heldSites;
  }
  function saveHeldSites() { try { localStorage.setItem(HELD_SITES_KEY, JSON.stringify(Array.from(heldSitesSet()))); } catch (e) { /* asked again next pull */ } }
  const hasClientSites = (c) => !!c && Array.isArray(c.sites) && c.sites.length > 0;
  // A client sent while the server had no column, with locations on this
  // device: remembered, so they are sent once the column exists instead of
  // being wiped by the empty list the new column starts with.
  function holdClientSites(c) {
    if (!c || !c.id || !hasClientSites(c) || heldSitesSet().has(c.id)) return;
    heldSitesSet().add(c.id);
    saveHeldSites();
  }
  function unholdClientSites(id) {
    if (!id || !heldSitesSet().has(id)) return;
    heldSitesSet().delete(id);
    saveHeldSites();
  }
  function noteClientSites(missing) {
    clientSitesKnown = !missing;
    if (missing && !clientSitesMissing) {
      clientSitesMissing = true;
      console.warn('[sync] the clients table has no locations column yet: run supabase-migration-072-client-sites.sql. '
        + 'Until then a client\'s saved locations stay on the device that added them.');
    }
  }
  // After a client went up: held or not, as the server stood.
  function afterClientSent(c) {
    if (!c) return;
    if (clientExtrasMissing) holdClientExtras(c); else unholdClientExtras(c.id);
    if (clientSitesMissing) holdClientSites(c); else unholdClientSites(c.id);
  }
  // A refusal that names a column this database does not have yet: that
  // column is left off from now on and the caller sends again. One column
  // at a time, as PostgREST reports them; false when it is anything else.
  function clientColumnFallback(error) {
    const msg = String((error && error.message) || '');
    if (!msg) return false;
    if (!clientExtrasMissing && CLIENT_EXTRA_RE.test(msg)) { noteClientExtras(true); return true; }
    if (!clientArchiveMissing && /archived_/.test(msg)) {
      clientArchiveMissing = true;
      console.warn('[sync] clients.archived_at not in the database yet — run supabase-migration-046-follow-ups.sql.');
      return true;
    }
    if (!clientSitesMissing && CLIENT_SITES_RE.test(msg)) { noteClientSites(true); return true; }
    return false;
  }
  let clientArchiveMissing = false;
  // v214: whether the database has migration 061's client columns. null
  // until something has told us; false is said plainly by the import.
  let clientExtrasMissing = false;
  let clientExtrasKnown = null;
  const CLIENT_EXTRA_COLUMNS = ['contact_type', 'last_service_at', 'next_due_at', 'import_batch', 'import_ref', 'follow_up'];
  const CLIENT_EXTRA_RE = /contact_type|last_service_at|next_due_at|import_batch|import_ref|follow_up/;
  const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
  function clientExtrasOf(client) {
    const f = client.followUp && typeof client.followUp === 'object' ? client.followUp : null;
    return {
      contact_type: String(client.contactType || ''),
      last_service_at: numOrNull(client.lastServiceAt),
      next_due_at: numOrNull(client.nextDueAt),
      import_batch: client.importBatch ? String(client.importBatch).slice(0, 60) : null,
      import_ref: client.importRef ? String(client.importRef).slice(0, 140) : null,
      follow_up: f,
    };
  }
  // v214 review: contact types, dates, import labels and client calls this
  // device kept while the server had no columns for them (before migration
  // 061). Remembered by client id, so that once the columns exist the
  // device's values are sent, instead of being wiped by the empty ones the
  // server's new columns start with (a pull read those as "changed in the
  // cloud", and "Undo this import" then could not find the import).
  const HELD_EXTRAS_KEY = 'scope.client-extras-held.v1';
  let heldExtras = null;
  let heldToSend = [];
  function heldSet() {
    if (!heldExtras) {
      try { const a = JSON.parse(localStorage.getItem(HELD_EXTRAS_KEY) || '[]'); heldExtras = new Set(Array.isArray(a) ? a : []); } catch (e) { heldExtras = new Set(); }
    }
    return heldExtras;
  }
  function saveHeld() { try { localStorage.setItem(HELD_EXTRAS_KEY, JSON.stringify(Array.from(heldSet()))); } catch (e) { /* asked again next pull */ } }
  const followUpSet = (f) => !!(f && typeof f === 'object' && Object.keys(f).length);
  const hasClientExtras = (c) => !!c && (!!c.contactType || numOrNull(c.lastServiceAt) !== null || numOrNull(c.nextDueAt) !== null
    || !!c.importBatch || !!c.importRef || followUpSet(c.followUp));
  const remoteExtrasEmpty = (rc) => !rc.contact_type && rc.last_service_at == null && rc.next_due_at == null
    && !rc.import_batch && !rc.import_ref && !followUpSet(rc.follow_up);
  function holdClientExtras(c) {
    if (!c || !c.id || !hasClientExtras(c) || heldSet().has(c.id)) return;
    heldSet().add(c.id);
    saveHeld();
  }
  function unholdClientExtras(id) {
    if (!id || !heldSet().has(id)) return;
    heldSet().delete(id);
    saveHeld();
  }
  function noteClientExtras(missing) {
    clientExtrasKnown = !missing;
    if (missing && !clientExtrasMissing) {
      clientExtrasMissing = true;
      console.warn('[sync] the clients table has no contact type, import or due-date columns yet: run supabase-migration-061-office-records.sql. '
        + 'Until then those stay on the device that set them.');
    }
  }

  // A row from the cloud, as this device keeps it. Before migration 061 the
  // row has no contact type, dates or import label: whatever this device
  // holds for those is kept, so a pull never wipes them and the next sync
  // does not send them again and again.
  function remoteClientToLocal(rc, local) {
    let has = Object.prototype.hasOwnProperty.call(rc, 'contact_type');
    // The row has the columns: migration 061 is on the server now, even if
    // this session learned otherwise earlier (applied while Scope was open),
    // so what was held goes up after this pull.
    if (has) { clientExtrasKnown = true; clientExtrasMissing = false; }
    const l = local || {};
    if (!has && local) holdClientExtras(local);
    // v214 review: the columns are there now, still empty, and this device
    // holds values it kept before they were: the device's are kept and sent
    // once (sendHeldClientExtras), not wiped by the empty new columns.
    if (has && local && heldSet().has(rc.id)) {
      if (hasClientExtras(local) && remoteExtrasEmpty(rc)) { has = false; heldToSend.push(rc.id); } else unholdClientExtras(rc.id);
    }
    // v227 (072): the client's locations, on the same rule. A row with no
    // sites column, or a value that is not a list, never wipes what this
    // device holds. The column there but still empty, for a client this
    // device sent while it was missing, keeps the device's and sends them
    // once. Otherwise the server's list is the one kept (an empty list then
    // is a real "no locations": another phone removed the last one).
    let hasSites = Object.prototype.hasOwnProperty.call(rc, 'sites') && Array.isArray(rc.sites);
    if (hasSites) { clientSitesKnown = true; clientSitesMissing = false; }
    if (!hasSites && local) holdClientSites(local);
    if (hasSites && local && heldSitesSet().has(rc.id)) {
      if (hasClientSites(local) && rc.sites.length === 0) { hasSites = false; heldSitesToSend.push(rc.id); } else unholdClientSites(rc.id);
    }
    const sites = hasSites ? clientSitesOf({ sites: rc.sites }) : (Array.isArray(l.sites) ? l.sites : []);
    return {
      id: rc.id,
      name: rc.name || '',
      phone: rc.phone || '',
      email: rc.email || '',
      address: rc.address || '',
      notes: rc.notes || '',
      archivedAt: rc.archived_at || null,
      archivedReason: rc.archived_reason || '',
      contactType: has ? (rc.contact_type || '') : (l.contactType || ''),
      lastServiceAt: has ? numOrNull(rc.last_service_at) : numOrNull(l.lastServiceAt),
      nextDueAt: has ? numOrNull(rc.next_due_at) : numOrNull(l.nextDueAt),
      importBatch: has ? (rc.import_batch || '') : (l.importBatch || ''),
      importRef: has ? (rc.import_ref || '') : (l.importRef || ''),
      followUp: has ? (rc.follow_up && typeof rc.follow_up === 'object' ? rc.follow_up : null) : (l.followUp || null),
      sites,
      createdAt: rc.created_at,
      updatedAt: rc.updated_at,
    };
  }

  // v245 (audit DATA-2): the contact import's clients each wait until all
  // of them are taken. Which ones a partly refused import got through is not
  // known here, so they all stay counted until the next sync settles them.
  // v245: the same for a contact import's fills (fields only, on clients
  // already in Scope): each waits until all of them are taken.
  async function trackedPushClientFills(fills) {
    const clients = (fills || []).map((x) => x && x.client).filter((c) => c && c.id);
    if (hostOnly()) return pushClientFills(fills);
    clients.forEach((c) => noteWaiting('clients', c.id, c.updatedAt, isReady() ? 'failed' : 'offline'));
    tellWaiting();
    const res = await pushClientFills(fills);
    if (res && res.ok) {
      clients.forEach((c) => clearWaiting('clients', c.id, c.updatedAt));
      tellWaiting();
    }
    return res;
  }
  async function trackedPushClients(list) {
    const all = (list || []).filter((c) => c && c.id);
    if (hostOnly()) return pushClients(list);
    all.forEach((c) => noteWaiting('clients', c.id, c.updatedAt, isReady() ? 'failed' : 'offline'));
    tellWaiting();
    const res = await pushClients(list);
    if (res && res.ok) {
      all.forEach((c) => clearWaiting('clients', c.id, c.updatedAt));
      tellWaiting();
    }
    return res;
  }

  // v214: many clients in one request each 200 (the contact import). A
  // refusal of one batch is retried client by client, so one bad row does
  // not hold back the rest. Returns { ok, sent, failed }.
  async function pushClients(list) {
    const all = (list || []).filter(Boolean);
    if (!all.length) return { ok: true, sent: 0, failed: 0 };
    if (!isReady() || hostOnly()) return { ok: false, offline: true, sent: 0, failed: 0 };
    let sent = 0;
    let failed = 0;
    for (let i = 0; i < all.length; i += 200) {
      const chunk = all.slice(i, i + 200);
      try {
        let { error } = await supabaseClient.from('clients').upsert(chunk.map(localClientToRemote));
        // v227: each column the database lacks (061's, 046's, 072's) is
        // left off in turn and the batch sent again, so a server missing
        // two of them still takes the clients.
        for (let n = 0; error && n < 3 && clientColumnFallback(error); n++) {
          ({ error } = await supabaseClient.from('clients').upsert(chunk.map(localClientToRemote)));
        }
        if (error) throw error;
        if (!clientExtrasMissing) clientExtrasKnown = true;
        if (!clientSitesMissing) clientSitesKnown = true;
        // What went up without its contact type and dates (or locations) is
        // remembered, so they are sent once the server has the columns
        // (v214 review; v227).
        chunk.forEach(afterClientSent);
        sent += chunk.length;
      } catch (e) {
        if (isMissingTableError(e)) return { ok: false, sent, failed: all.length - sent };
        console.warn('[sync] a batch of clients was refused, sending them one at a time:', e.message || e);
        for (const c of chunk) {
          // eslint-disable-next-line no-await-in-loop
          const ok = await pushClient(c);
          if (ok === false) failed++; else sent++;
        }
      }
    }
    return { ok: failed === 0, sent, failed };
  }

  // v214: whether the database has migration 061's client columns. Asked
  // once (a select of one column, no rows read); the import says plainly
  // what is kept only on this device until it has.
  async function checkClientExtras() {
    if (clientExtrasKnown !== null) return clientExtrasKnown;
    if (!isReady()) return null;
    try {
      const { error } = await supabaseClient.from('clients').select('contact_type').limit(1);
      if (error && (error.code === '42703' || error.code === 'PGRST204' || CLIENT_EXTRA_RE.test(String(error.message || '')))) {
        noteClientExtras(true);
        return false;
      }
      if (error) return null;
      clientExtrasKnown = true;
      return true;
    } catch (e) {
      return null;
    }
  }

  // v245 (audit DATA-2): noted until the server takes it, as trackedPushJob.
  // Answers as pushClient: true (stored), false (not stored), undefined (not
  // sent: no signal or sign-in, or a subcontractor's phone).
  function trackedPushClient(client) {
    return trackPush('clients', client && client.id, client && client.updatedAt, () => pushClient(client),
      (ok) => (ok === true ? 'ok' : ok === false ? 'failed' : (hostOnly() ? 'skip' : 'offline')));
  }
  async function pushClient(client) {
    if (!isReady() || hostOnly()) return;
    try {
      let { data, error } = await supabaseClient
        .from('clients').upsert(localClientToRemote(client)).select('id');
      // v227: one missing column at a time, as pushClients above.
      for (let n = 0; error && n < 3 && clientColumnFallback(error); n++) {
        ({ data, error } = await supabaseClient.from('clients').upsert(localClientToRemote(client)).select('id'));
      }
      if (error) throw error;
      if (!clientExtrasMissing) clientExtrasKnown = true;
      if (!clientSitesMissing) clientSitesKnown = true;
      if (refusedByPolicy(data)) { reportPolicyRefusal('client', client.id); return false; }
      afterClientSent(client);
      return true;
    } catch (e) {
      if (isMissingTableError(e)) {
        console.warn('[sync] the clients table is not in the database yet — run supabase-migration-029-clients.sql. Clients stay on this device until then.');
        return false;
      }
      console.warn('[sync] push client failed, will retry on next sync:', e.message || e);
      return false;
    }
  }

  // v214: "Undo this import": its clients removed 200 to a request. The
  // server lets an admin delete any client of the business (migration 050).
  // v214 review: supabase-js hands an error back rather than throwing, and
  // a delete the server refuses removes nothing without an error at all, so
  // what is still on the server afterwards is read back: only the clients
  // that are gone there (or were never there) are removed from this device,
  // and the rest are kept and said. Returns { ok, offline, removed, kept }.
  // The tombstones are written by the caller, for the removed ones only.
  async function deleteClientsRemote(ids) {
    const list = Array.from(new Set((ids || []).filter(Boolean)));
    if (!list.length) return { ok: true, removed: [], kept: [] };
    if (!isReady()) return { ok: false, offline: true, removed: [], kept: list };
    const removed = [];
    const kept = [];
    for (let i = 0; i < list.length; i += 200) {
      const chunk = list.slice(i, i + 200);
      try {
        const { error } = await supabaseClient.from('clients').delete().in('id', chunk);
        if (error) throw error;
        const { data: left, error: readError } = await supabaseClient.from('clients').select('id').in('id', chunk);
        if (readError) throw readError;
        const still = new Set((left || []).map((r) => r.id));
        for (const id of chunk) (still.has(id) ? kept : removed).push(id);
      } catch (e) {
        console.warn('[sync] removing imported clients failed:', e.message || e);
        kept.push(...chunk);
      }
    }
    return { ok: kept.length === 0, removed, kept };
  }

  // v214 review: which of these clients have a job on the server (made on
  // another phone and maybe not on this device yet). "Undo this import"
  // keeps them: removing one strands that job's link. Read by client id in
  // small chunks; no names, phones or emails go in the request.
  // Returns { ok, offline, ids: Set }.
  async function clientsWithJobsOnServer(ids) {
    const list = Array.from(new Set((ids || []).filter(Boolean)));
    const found = new Set();
    if (!list.length) return { ok: true, ids: found };
    if (!isReady()) return { ok: false, offline: true, ids: found };
    try {
      for (let i = 0; i < list.length; i += 50) {
        const chunk = list.slice(i, i + 50);
        const { data, error } = await supabaseClient.from('jobs').select('client_id').in('client_id', chunk);
        if (error) throw error;
        for (const r of data || []) if (r && r.client_id) found.add(r.client_id);
      }
      return { ok: true, ids: found };
    } catch (e) {
      console.warn('[sync] could not check which clients have jobs:', e.message || e);
      return { ok: false, ids: found };
    }
  }

  // v214 review: details a contact import filled on clients already in
  // Scope go up as those fields only (an update, never the device's whole
  // copy), so a change made to another field on another device and not
  // pulled here yet is never overwritten. fills: [{ client, fields: [...] }].
  // Returns { ok, offline, sent, failed }.
  // v227 (review R1-4): a client's saved locations as the server holds
  // them, with this fill's change made to them. `fill.sitesBatch` names the
  // import: its locations are added (those the server lacks, by id or
  // address), or with `fill.sitesUndo` taken off, and nothing else changes.
  // Without a batch, this device's locations the server lacks are added;
  // a fill never removes one it was not asked to.
  // { sites, updatedAt } | { none } (no such row) | { missing } (no column) | { error }.
  async function sitesAgainstServer(client, fill) {
    const { data, error } = await supabaseClient.from('clients').select('sites, updated_at').eq('id', client.id);
    if (error) {
      if (CLIENT_SITES_RE.test(String(error.message || ''))) { noteClientSites(true); return { missing: true }; }
      return { error };
    }
    const r = Array.isArray(data) ? data[0] : data;
    if (!r) return { none: true };
    const server = clientSitesOf({ sites: Array.isArray(r.sites) ? r.sites : [] });
    const batch = fill && fill.sitesBatch;
    if (fill && fill.sitesUndo) {
      return { sites: batch ? server.filter((s) => s.importBatch !== batch) : server, updatedAt: r.updated_at };
    }
    const C = typeof window !== 'undefined' ? window.Clients : null;
    const same = (a, b) => a.id === b.id || (C && typeof C.sameAddress === 'function' ? C.sameAddress(a.address, b.address) : a.address === b.address);
    const out = server.slice();
    for (const s of clientSitesOf(client)) {
      if (batch && s.importBatch !== batch) continue;
      if (!out.some((x) => same(x, s))) out.push(s);
    }
    return { sites: clientSitesOf({ sites: out }), updatedAt: r.updated_at };
  }
  // After a fill went up: the device's copy of the client keeps the list as
  // the server now has it. Written raw: it is the server's, no push again.
  async function keepServerSites(id, sites) {
    try {
      if (!DB || typeof DB.getClient !== 'function' || typeof DB.putClientRaw !== 'function') return;
      const now = await DB.getClient(id);
      if (!now || JSON.stringify(clientSitesOf(now)) === JSON.stringify(sites)) return;
      await DB.putClientRaw({ ...now, sites });
    } catch (e) { /* the next pull brings it */ }
  }

  async function pushClientFills(fills) {
    const list = (fills || []).filter((f) => f && f.client && f.client.id && Array.isArray(f.fields) && f.fields.length);
    if (!list.length) return { ok: true, sent: 0, failed: 0 };
    if (!isReady() || hostOnly()) return { ok: false, offline: true, sent: 0, failed: 0 };
    const COLS = { name: 'name', phone: 'phone', email: 'email', address: 'address', notes: 'notes' };
    let sent = 0;
    let failed = 0;
    for (const fill of list) {
      const { client, fields } = fill;
      const row = { updated_at: client.updatedAt };
      const extras = clientExtrasOf(client);
      for (const f of fields) {
        if (COLS[f]) row[COLS[f]] = client[f] || '';
        else if (!clientExtrasMissing && f === 'contactType') row.contact_type = extras.contact_type;
        else if (!clientExtrasMissing && f === 'lastServiceAt') row.last_service_at = extras.last_service_at;
        else if (!clientExtrasMissing && f === 'nextDueAt') row.next_due_at = extras.next_due_at;
        // v228 (contacts-import.js withRef): a "Same client" row's ref kept.
        else if (!clientExtrasMissing && f === 'importRef') row.import_ref = extras.import_ref;
        // v227: locations a contact import added to a client already in
        // Scope go up as the list alone, like the fields it filled.
        else if (!clientSitesMissing && f === 'sites') row.sites = clientSitesOf(client);
      }
      try {
        // v227 (review R1-4): the list is changed against what the server
        // holds NOW, never replaced by this device's copy. Replacing it
        // dropped a location another device had added and this one had
        // not pulled yet, and the next sync then took it off everywhere.
        let guard = null;
        if ('sites' in row) {
          const got = await sitesAgainstServer(client, fill);
          if (got.missing) delete row.sites;
          else if (got.none) {
            const ok = await pushClient(client);
            if (ok === false) failed++; else sent++;
            continue;
          } else if (got.error) throw got.error;
          else { row.sites = got.sites; guard = got.updatedAt; }
        }
        const send = () => {
          let q = supabaseClient.from('clients').update(row).eq('id', client.id);
          if (guard != null && 'sites' in row) q = q.eq('updated_at', guard);
          return q.select('id');
        };
        let { data, error } = await send();
        // Changed on the server between the read and the write: read and
        // merge again (twice), then write without the guard.
        for (let tries = 0; !error && guard != null && 'sites' in row && refusedByPolicy(data) && tries < 2; tries++) {
          const again = await sitesAgainstServer(client, fill);
          if (again.error || again.none || again.missing) break;
          row.sites = again.sites;
          guard = again.updatedAt;
          ({ data, error } = await send());
        }
        if (!error && guard != null && 'sites' in row && refusedByPolicy(data)) {
          guard = null;
          ({ data, error } = await send());
        }
        if (error && !clientExtrasMissing && CLIENT_EXTRA_RE.test(String(error.message || ''))) {
          noteClientExtras(true);
          delete row.contact_type; delete row.last_service_at; delete row.next_due_at; delete row.import_ref;
          ({ data, error } = await supabaseClient.from('clients').update(row).eq('id', client.id).select('id'));
        }
        if (error && 'sites' in row && !clientSitesMissing && CLIENT_SITES_RE.test(String(error.message || ''))) {
          noteClientSites(true);
          delete row.sites;
          ({ data, error } = await supabaseClient.from('clients').update(row).eq('id', client.id).select('id'));
        }
        if (error) throw error;
        if (refusedByPolicy(data)) {
          // Not on the server yet (made here while offline): the whole
          // record goes, as any new client does.
          const ok = await pushClient(client);
          if (ok === false) failed++; else sent++;
          continue;
        }
        if (clientExtrasMissing) holdClientExtras(client);
        if (clientSitesMissing) holdClientSites(client);
        // The device keeps the list the server now has (another device's
        // location included), so the next sync finds the two the same.
        if (Array.isArray(row.sites)) await keepServerSites(client.id, row.sites);
        sent++;
      } catch (e) {
        console.warn('[sync] a filled client did not go up, will retry on next sync:', e.message || e);
        failed++;
      }
    }
    return { ok: failed === 0, sent, failed };
  }

  // v214 review: after a pull that found the columns, the clients whose
  // contact type, dates and import label were kept on this device before
  // migration 061 are sent once (remoteClientToLocal lists them).
  async function sendHeldClientExtras() {
    // v227: and the locations kept on this device before migration 072.
    const extraIds = clientExtrasMissing ? [] : heldToSend;
    const siteIds = clientSitesMissing ? [] : heldSitesToSend;
    heldToSend = [];
    heldSitesToSend = [];
    const ids = Array.from(new Set(extraIds.concat(siteIds)));
    if (!ids.length || hostOnly()) return;
    const list = [];
    for (const id of ids) {
      const c = await DB.getClient(id).catch(() => null);
      if (c) list.push(c);
    }
    if (list.length) await pushClients(list);
  }

  async function deleteClientRemote(id) {
    if (!isReady()) return;
    try { await supabaseClient.from('clients').delete().eq('id', id); }
    catch (e) { console.warn('[sync] delete client failed:', e.message || e); }
    await pushTombstone('clients', id);
  }

  // ---------- Leads ----------
  function localLeadToRemote(lead) {
    return {
      id: lead.id,
      name: lead.name || '',
      phone: lead.phone || '',
      email: lead.email || '',
      address: lead.address || '',
      address_lat: typeof lead.addressLat === 'number' ? lead.addressLat : null,
      address_lng: typeof lead.addressLng === 'number' ? lead.addressLng : null,
      job_type: lead.jobType || 'termite',
      source: lead.source || '',
      notes: lead.notes || '',
      stage: lead.stage || 'new',
      stage_changed_at: lead.stageChangedAt || null,
      last_contacted_at: lead.lastContactedAt || null,
      last_follow_up_at: lead.lastFollowUpAt || null,
      follow_up_count: lead.followUpCount || 0,
      snoozed_until: lead.snoozedUntil || null,
      quoted_cents: typeof lead.quotedCents === 'number' ? lead.quotedCents : null,
      lost_reason: lead.lostReason || '',
      converted_job_id: lead.convertedJobId || null,
      created_by: currentUserId(),
      created_at: lead.createdAt,
      updated_at: lead.updatedAt,
    };
  }

  function remoteLeadToLocal(rl) {
    return {
      id: rl.id,
      name: rl.name || '',
      phone: rl.phone || '',
      email: rl.email || '',
      address: rl.address || '',
      addressLat: typeof rl.address_lat === 'number' ? rl.address_lat : null,
      addressLng: typeof rl.address_lng === 'number' ? rl.address_lng : null,
      jobType: rl.job_type === 'pest_treatment' ? 'pest_treatment' : 'termite',
      source: rl.source || '',
      notes: rl.notes || '',
      stage: rl.stage || 'new',
      stageChangedAt: rl.stage_changed_at || null,
      lastContactedAt: rl.last_contacted_at || null,
      lastFollowUpAt: rl.last_follow_up_at || null,
      followUpCount: rl.follow_up_count || 0,
      snoozedUntil: rl.snoozed_until || null,
      quotedCents: typeof rl.quoted_cents === 'number' ? rl.quoted_cents : null,
      lostReason: rl.lost_reason || '',
      convertedJobId: rl.converted_job_id || null,
      createdAt: rl.created_at,
      updatedAt: rl.updated_at,
    };
  }

  async function pushLead(lead) {
    if (!isReady() || hostOnly()) return;
    try {
      const { data, error } = await supabaseClient
        .from('leads').upsert(localLeadToRemote(lead)).select('id');
      if (error) throw error;
      if (refusedByPolicy(data)) reportPolicyRefusal('lead', lead.id);
    } catch (e) {
      if (isMissingTableError(e)) {
        console.warn('[sync] the leads table is not in the database yet — run supabase-migration-026-leads.sql. Leads stay on this device until then.');
        return;
      }
      console.warn('[sync] push lead failed, will retry on next sync:', e.message || e);
    }
  }

  async function deleteLeadRemote(id) {
    if (!isReady()) return;
    try { await supabaseClient.from('leads').delete().eq('id', id); }
    catch (e) { console.warn('[sync] delete lead failed:', e.message || e); }
    await pushTombstone('leads', id);
  }

  // ---------- Chemical stock (v230) ----------
  // Mapping and the push itself are above the test/demo guard (SyncStock),
  // so the suite drives them with a stand-in server. This is the signed-in
  // phone's own: the owner's alone (migration 074); a technician only reads.
  async function pushStock(rec) {
    if (!isReady() || hostOnly() || !isAdmin() || !rec || !rec.id) return;
    await pushStockWith(supabaseClient, rec);
  }

  // ---------- Stand-alone quotes (v230) ----------
  // Mapping and the push itself are above the test/demo guard (SyncQuotes).
  // Returns what happened, so the send can tell whether the client's link
  // works yet: 'ok', 'missing', 'refused', 'failed', or 'offline'.
  async function pushQuote(quote) {
    if (!isReady() || hostOnly() || !quote || !quote.id) return 'offline';
    return pushQuoteWith(supabaseClient, quote);
  }

  // The business's quote counter (migration 075): Q-0001 onwards, never the
  // invoice counter. Missing (no 075 yet): this device's own count, asked
  // again ten minutes later.
  let quoteCounterMissingUntil = 0;
  async function nextSharedQuoteNumber() {
    if (!isReady()) return { offline: true };
    if (currentRole === 'subcontractor') return { failed: true };
    if (Date.now() < quoteCounterMissingUntil) return { missing: true };
    let res;
    try { res = await supabaseClient.rpc('next_quote_number'); }
    catch (e) { return { offline: true }; }
    const Q = window.Quotes;
    const answer = Q && Q.readCounterAnswer ? Q.readCounterAnswer(res) : { failed: true };
    if (answer.missing) quoteCounterMissingUntil = Date.now() + 10 * 60000;
    return answer;
  }
  // quotes.js loads after this file: it picks this up from Sync
  // (nextQuoteNumber) as it starts; a later load is plugged in here.
  if (window.Quotes && typeof window.Quotes.setNumberSource === 'function') {
    window.Quotes.setNumberSource(nextSharedQuoteNumber);
  }

  // ---------- Safe Work Method Statements ----------
  function localSwmsToRemote(swms, pushedSections) {
    return {
      id: swms.id,
      job_id: swms.jobId || null,
      title: swms.title || '',
      site_address: swms.siteAddress || '',
      sections: pushedSections,
      signed_at: swms.signedAt || null,
      review_due_at: swms.reviewDueAt || null,
      schema_version: swms.schemaVersion || null,
      created_by: currentUserId(),
      created_at: swms.createdAt,
      updated_at: swms.updatedAt,
    };
  }

  // v260: the photos this device holds stay on it, as for a report above. The
  // server's copy has only where they are kept.
  function remoteSwmsToLocal(rs, existingLocal) {
    return {
      id: rs.id,
      jobId: rs.job_id || null,
      title: rs.title || 'Safe Work Method Statement',
      siteAddress: rs.site_address || '',
      sections: Object.fromEntries(Object.entries(mergeRemoteSections(rs.sections || {}, existingLocal ? existingLocal.sections || {} : {}))
        .filter(([id]) => rs.sections && rs.sections[id])),
      signedAt: rs.signed_at || null,
      reviewDueAt: rs.review_due_at || null,
      schemaVersion: rs.schema_version || null,
      createdAt: rs.created_at,
      updatedAt: rs.updated_at,
    };
  }

  // Resolves 'ok', 'refused', 'failed' or 'offline' (see pushReport).
  async function pushSwms(swms, opts) {
    if (!isReady() || hostOnly()) return 'offline';
    try {
      const send = async (sections, at) => {
        const row = { ...localSwmsToRemote(swms, sections), updated_at: at };
        const res = await supabaseClient.from('swms').upsert(row).select('id');
        // v261: its job was deleted. The statement stays, without it (the
        // server does the same). A job still on this phone only waits.
        if (res.error && String(res.error.code) === '23503' && row.job_id && !(await DB.getJob(row.job_id).catch(() => true))) {
          return supabaseClient.from('swms').upsert({ ...row, job_id: null }).select('id');
        }
        return res;
      };
      const noUpload = !!(opts && opts.noUpload);
      // v261: storage takes a statement's photo only once the server has the
      // statement, so it goes first, stamped a moment earlier: a phone that
      // reads it in between still takes the full one after.
      if (!noUpload && pendingSectionPhotos(swms.sections).length) {
        const first = await send((await sectionsForPush(swmsFolder(swms.id), swms.sections, null, true)).sections, (Number(swms.updatedAt) || 1) - 1);
        if (first.error) throw first.error;
        if (refusedByPolicy(first.data)) { reportPolicyRefusal('safe work method statement', swms.id); return 'refused'; }
      }
      const { sections, newPaths } = await sectionsForPush(swmsFolder(swms.id), swms.sections, `swms:${swms.id}`, noUpload);
      const { data, error } = await send(sections, swms.updatedAt);
      if (error) throw error;
      if (refusedByPolicy(data)) { reportPolicyRefusal('safe work method statement', swms.id); return 'refused'; }
      if (newPaths.length) {
        const local = await DB.getSwms(swms.id);
        if (local) {
          for (const { sectionId, fieldId, photoId, path } of newPaths) {
            const arr = local.sections && local.sections[sectionId] && local.sections[sectionId][fieldId];
            if (!Array.isArray(arr)) continue;
            const entry = arr.find((p) => p.id === photoId);
            if (entry) entry.path = path;
          }
          await DB.putSwmsRaw(local);
        }
      }
      return 'ok';
    } catch (e) {
      // 42P01 until migration 025 has been run. Said once, plainly, rather
      // than as a recurring error nobody can act on.
      if (isMissingTableError(e)) {
        console.warn('[sync] the swms table is not in the database yet — run supabase-migration-025-swms.sql. Safety statements stay on this device until then.');
        return 'failed';
      }
      console.warn('[sync] push SWMS failed, will retry on next sync:', e.message || e);
      return 'failed';
    }
  }

  async function deleteSwmsRemote(id) {
    if (!isReady()) return;
    // v261: its photos first, while the server can still tell whose they are.
    try {
      if (window.Media) await window.Media.removeBlobs(await window.Media.listJobPaths(swmsFolder(id)));
    } catch (e) { console.warn('[sync] a deleted statement\'s photos were not removed:', e.message || e); }
    try { await supabaseClient.from('swms').delete().eq('id', id); }
    catch (e) { console.warn('[sync] delete SWMS failed:', e.message || e); }
    await pushTombstone('swms', id);
  }

  async function deleteInvoiceRemote(id) {
    if (!isReady()) return;
    try { await supabaseClient.from('invoices').delete().eq('id', id); }
    catch (e) { console.warn('[sync] delete invoice remote failed:', e.message || e); }
    await pushTombstone('invoices', id);
  }

  // v224: the server decides (deleteJobRemoteWith above the guard). Its
  // markers wait, unsynced, until it has answered; flushPendingTombstones
  // asks again at the next sync.
  async function deleteJobRemote(id) {
    if (!isReady() || currentRole === 'subcontractor') return { status: 'offline' };
    const r = await deleteJobRemoteWith({
      client: supabaseClient,
      restore: (jobId, reason) => restoreRefusedJobDelete(jobId, reason),
      // The job cascades server-side, but other devices hold their own
      // copies of the children and would push them back as orphans.
      markDeleted: (table, recordId) => pushTombstone(table, recordId),
      removeFiles: async (jobId) => {
        if (!window.Media) return;
        const paths = await window.Media.listJobPaths(jobId);
        await window.Media.removeBlobs(paths);
      },
    }, id);
    if (r.status === 'offline' || r.status === 'unknown') {
      console.warn('[sync] delete job remote failed, will retry:', (r.error && (r.error.message || r.error)) || r.status);
    }
    return r;
  }

  // A job delete the server refused is not a delete. Its markers (and those
  // of its photos and invoices, still waiting) are forgotten, so the next
  // sync brings the job back from the server with its report, photos and
  // invoices; 'scope:job-delete-refused' says why.
  async function restoreRefusedJobDelete(jobId, reason) {
    const all = await DB.getDeletions().catch(() => []);
    for (const t of all) {
      if (!t) continue;
      const own = (t.table === 'jobs' || t.table === 'reports') && t.recordId === jobId;
      const child = (t.table === 'captures' || t.table === 'invoices') && t.jobId === jobId && !t.syncedAt;
      if (own || child) await DB.forgetDeletion(t.table, t.recordId).catch(() => {});
    }
    console.warn(`[sync] the server would not delete job ${jobId}; it is coming back.`);
    try { window.dispatchEvent(new CustomEvent('scope:job-delete-refused', { detail: { jobId, reason: reason || '' } })); } catch (e) { /* nothing on screen to tell */ }
    // Brought back by a sync that starts after this: now, or (one already
    // under way may be past its jobs pass) as soon as that one ends.
    if (pulling) pullAgain = true;
    else setTimeout(() => { pullAll().catch(() => {}); }, 0);
  }

  // Generic last-write-wins reconcile for the id-keyed collections. Jobs and
  // reports predate this and keep their own bespoke passes; captures and
  // invoices share this one so they cannot drift apart.
  // v251 (audit OPS-3): the list of reports and when the server last changed
  // each, then only the ones that are not as this phone last saw them.
  // What was seen is forgotten with every new version of Scope (which may
  // keep something of a report the last one did not) and with another login.
  async function syncReports(reconcileReports) {
    let index;
    try { index = await fetchAllRows(supabaseClient, 'reports', { columns: 'job_id,updated_at,changed_at' }); } catch (e) {
      if (!/changed_at/.test(String((e && e.message) || ''))) throw e;
      // Before migration 088: every report is read, still a few at a time.
      index = await fetchAllRows(supabaseClient, 'reports', { columns: 'job_id,updated_at' });
    }
    const dead = await enforceTombstones('reports', index);
    const mark = { version: window.APP_VERSION || '', user: currentUserId() || '' };
    const kept = await DB.getSyncBase('seen', 'reports').catch(() => null);
    const old = kept && kept.version === mark.version && kept.user === mark.user && kept.ids ? kept.ids : {};
    const here = await DB.getReportStamps();
    const there = new Set(index.map((r) => r.job_id));
    const read = reportsToRead({ index, here, seen: old, dead, waiting: (id) => isWaiting('reports', id) });
    const reading = new Set(read);
    const seen = {};
    for (const r of index) if (old[r.job_id] && !reading.has(r.job_id) && !dead.has(r.job_id)) seen[r.job_id] = old[r.job_id];
    try {
      await eachRowOf(supabaseClient, 'reports', read, async (rows) => {
        const locals = [];
        for (const r of rows) { const l = await DB.getReport(r.job_id); if (l) locals.push(l); }
        await reconcileReports(rows, locals, dead);
        for (const r of rows) {
          // Seen only once the two agree: one just sent is read once more.
          const l = await DB.getReport(r.job_id);
          if (!l || !r.changed_at || !window.SyncMerge) continue;
          const d = window.SyncMerge.reconcile({ local: l, remote: remoteReportToLocal(r, l), base: await DB.getSyncBase('reports', r.job_id).catch(() => null) });
          if (d.action === 'none') seen[r.job_id] = [r.changed_at, l.updatedAt];
        }
      });
    } finally {
      // Kept even if the signal drops part way: the next sync carries on.
      await DB.setSyncBase('seen', 'reports', { ...mark, ids: seen }).catch(() => {});
    }
    // Only on this phone: new here, or deleted there.
    for (const id of here.keys()) {
      if (there.has(id)) continue;
      const l = await DB.getReport(id);
      if (l) await reconcileReports([], [l], dead);
    }
  }

  async function syncCollection({ table, localAll, toLocal, putRaw, push, label, adopt, enforce, after }) {
    // v251 (audit OPS-3): photos are compared by their time alone, so only
    // that is read for all of them, and the rest for the newer ones.
    const remote = await fetchAllRows(supabaseClient, table, table === 'captures' ? { columns: 'id,updated_at' } : null);
    // Everything but photos is merged field by field; photos keep "later wins".
    if (table !== 'captures') {
      // v214 review (clients): a row a tombstone condemns is removed from
      // the server again and not brought back here. Without it an import
      // undone where the server delete did not happen came straight back
      // at the next sync, on the device that undid it.
      const dead = enforce ? await enforceTombstonesBatched(table, remote) : null;
      const rows = dead && dead.size ? remote.filter((r) => !dead.has(r.id)) : remote;
      await reconcileTable({
        table, remoteRows: rows, localRows: localAll, remoteId: (r) => r.id, localId: (l) => l.id,
        toLocal, putRaw, push, label, adopt, dead,
      });
      if (after) await after(rows);
      return undefined;
    }
    const remoteById = new Map(remote.map((r) => [r.id, r]));
    const localById = new Map(localAll.map((l) => [l.id, l]));

    const newer = remote.filter((r) => {
      const local = localById.get(r.id);
      return !local || (r.updated_at || 0) > (local.updatedAt || 0);
    }).map((r) => r.id);
    await eachRowOf(supabaseClient, table, newer, async (rows) => {
      for (const r of rows) await putRaw(toLocal(r, localById.get(r.id)));
    }, 200);
    for (const l of localAll) {
      // A record the server does not have is either new here, or
      // deleted there. Only a tombstone can tell the two apart —
      // without this check the push below resurrects it.
      if (await DB.isDeleted(table, l.id)) continue;
      const r = remoteById.get(l.id);
      if (!r || (l.updatedAt || 0) > (r.updated_at || 0)) {
        await push(l);
      }
    }
  }

  async function retryPendingUploads(asSub) {
    if (!isReady() || !window.Media || !window.Media.uploadBlob) return null;
    try {
      const res = await retryPendingUploadsWith({
        state: uploadRetryState,
        save: saveUploadRetryState,
        getAllCaptures: () => DB.getAllCaptures(),
        getCaptures: (jobId) => DB.getCaptures(jobId),
        putCaptureRaw: (rec) => DB.putCaptureRaw(rec),
        pushCapture: (rec) => pushCapture(rec, { noUpload: true }),
        pushCaptureAgain: (rec) => pushCapture(rec),
        getAllReports: () => DB.getAllReports(),
        getReport: (jobId) => DB.getReport(jobId),
        putReportRaw: (rec) => DB.putReportRaw(rec),
        pushReport: (rec) => trackedPushReport(rec, { noUpload: true }),
        pushReportAgain: (rec) => trackedPushReport(rec),
        // A subcontractor's submitted report takes nothing more from them
        // until the host sends it back (048): submitted here (it is pushed
        // before this runs), or known to the server as submitted.
        reportClosed: asSub
          ? async (r) => {
            if (r && r.finalizedAt) return true;
            const base = await DB.getSyncBase('reports', r.jobId).catch(() => null);
            return !!(base && base.finalizedAt);
          }
          : null,
        actor: () => ({ userId: currentUserId(), userEmail: String((currentSession && currentSession.user && currentSession.user.email) || '') }),
        // Safety statements are the host's alone (hostOnly in pushSwms).
        getAllSwms: asSub || hostOnly() ? null : () => DB.getAllSwms(),
        getSwms: (id) => DB.getSwms(id),
        putSwmsRaw: (rec) => DB.putSwmsRaw(rec),
        pushSwms: (rec) => pushSwms(rec, { noUpload: true }),
        pushSwmsAgain: (rec) => pushSwms(rec),
        isDeleted: (table, id) => DB.isDeleted(table, id).catch(() => false),
        upload: (path, blob) => (window.Media.uploadWithReason
          ? window.Media.uploadWithReason(path, blob)
          : window.Media.uploadBlob(path, blob).then((p) => ({ path: p, error: null }))),
        pathFor: (...a) => window.Media.pathFor(...a),
        note: (err, where) => { if (window.ErrorLog) window.ErrorLog.note(err, where); },
      });
      if (res && res.uploaded) {
        console.info(`[sync] ${res.uploaded} photo(s) that had not uploaded are now backed up.`);
        if (window.SyncState && window.SyncState.refreshPending) window.SyncState.refreshPending();
      }
      return res;
    } catch (e) {
      console.warn('[sync] photos still to upload were not tried again:', e.message || e);
      return null;
    }
  }

  // Downloads any bytes this device is missing but the server has. This is
  // what makes a replacement phone — or a second technician's phone — able to
  // actually see the evidence, rather than just a list of records describing
  // photos it doesn't hold.
  async function pullMissingMedia() {
    if (!window.Media) return;
    try {
      for (const capture of await DB.getAllCaptures()) {
        let changed = false;
        const next = { ...capture };
        if (!next.photoBlob && next.photoPath) {
          const blob = await window.Media.downloadBlob(next.photoPath);
          if (blob) { next.photoBlob = blob; changed = true; }
        }
        if (!next.audioBlob && next.audioPath) {
          const blob = await window.Media.downloadBlob(next.audioPath);
          if (blob) { next.audioBlob = blob; changed = true; }
        }
        if (changed) await DB.putCaptureRaw(next);
      }


      const holders = (await DB.getAllReports()).map((r) => ({
        rec: r, again: () => DB.getReport(r.jobId), put: (x) => DB.putReportRaw(x),
      }));
      // v260: and a SWMS's photos, which never came down to a second phone.
      for (const s of await DB.getAllSwms()) {
        holders.push({ rec: s, again: () => DB.getSwms(s.id), put: (x) => DB.putSwmsRaw(x) });
      }
      for (const { rec: report, again, put } of holders) {
        const got = new Map();
        for (const sectionId of Object.keys(report.sections || {})) {
          const values = report.sections[sectionId] || {};
          for (const fieldId of Object.keys(values)) {
            const val = values[fieldId];
            if (!isMediaArray(val)) continue;
            for (const entry of val) {
              if (entry.blob || !entry.path) continue;
              const blob = await window.Media.downloadBlob(entry.path);
              if (blob) got.set(entry.path, blob);
            }
          }
        }
        if (!got.size) continue;
        // v222 review: the downloads take a while, and the report may have
        // been saved meanwhile (an edit, or the send's own "sent" marks). The
        // pictures go onto the copy as it is now, not the one read before
        // they started, which put that older copy back over the newer save.
        const fresh = await again().catch(() => null);
        if (!fresh || !fresh.sections) continue;
        for (const values of Object.values(fresh.sections)) {
          for (const val of Object.values(values || {})) {
            if (!Array.isArray(val)) continue;
            for (const entry of val) if (entry && typeof entry === 'object' && !entry.blob && got.has(entry.path)) entry.blob = got.get(entry.path);
          }
        }
        await put(fresh);
      }
    } catch (e) {
      console.warn('[sync] media download pass failed:', e.message || e);
    }
  }

  // ---------- Full two-way sync ----------
  let pulling = false;
  let pullAgain = false;
  // v237: a record brought down is shown to "What's new" (whats-new.js),
  // which decides whether it is news. Never fails or holds up a sync.
  function tellWhatsNew(table, before, after, extra) {
    try {
      if (window.WhatsNew && typeof window.WhatsNew.pulled === 'function') window.WhatsNew.pulled(table, before, after, extra);
    } catch (e) { /* not news, then */ }
  }
  async function pullAll() {
    // v228: said in the sync bar, so "not synced" has a reason and a way out.
    if (!pulling && !twoStepHold && isOnline() && twoStepWaiting()) {
      setStatus({ state: 'error', error: 'Waiting for your two-step login code. Tap Sync now to type it.' });
      return { ok: false, reason: 'two-step' };
    }
    if (!isReady() || pulling) return { ok: false, reason: 'not-ready' };
    pulling = true;
    syncRefusalNote = null;
    setStatus({ state: 'syncing' });
    // A subcontractor's phone (v166): their jobs come from sub_my_jobs, they
    // delete nothing on the server, and only jobs, reports and photos sync.
    const asSub = currentRole === 'subcontractor';
    // v216: what the owner allows a technician, before their invoices go up.
    try { await refreshPermissions(); } catch (e) { /* kept what was known */ }
    try {
      // Before anything else: send deletions this device made while
      // offline, then apply deletions made elsewhere. Doing this first
      // means the push-back branches below already know what is gone,
      // instead of dutifully re-uploading it.
      if (!asSub) {
        await flushPendingTombstones();
        await applyRemoteTombstones();
      } else {
        // v219: photos they deleted with no signal (migration 068).
        await flushPendingCaptureDeletes();
      }
    } catch (e) { console.warn('[sync] tombstone pass failed:', e.message || e); }
    try {
      const [remoteJobs, allLocalJobs] = await Promise.all([
        fetchAllRows(supabaseClient, 'jobs', asSub ? { rpc: 'sub_my_jobs' } : null),
        DB.getJobs(),
      ]);
      // Anything the server still holds but a tombstone condemns is
      // re-deleted there and skipped here, so a stale device pushing its
      // old copy back cannot spread it to everyone else.
      const deadJobs = asSub ? new Set() : await enforceTombstones('jobs', remoteJobs);
      syncConflicts = [];

      // A job the host has given to someone else, or every job once their
      // access has ended, comes off a subcontractor's phone with its report
      // and photos. Nothing is deleted on the server.
      let localJobs = allLocalJobs;
      if (asSub) {
        const synced = new Set();
        for (const j of allLocalJobs) {
          if (await DB.getSyncBase('jobs', j.id).catch(() => null)) synced.add(j.id);
        }
        const gone = new Set(jobsNoLongerMine(allLocalJobs, remoteJobs, (id) => synced.has(id)));
        // v248 (audit DATA-5): not while it holds work that never uploaded.
        for (const id of [...gone]) if (await DB.unsentWork(id, isWaiting).catch(() => true)) gone.delete(id);
        for (const id of gone) await DB.deleteJobLocalOnly(id).catch(() => {});
        if (gone.size) localJobs = allLocalJobs.filter((j) => !gone.has(j.id));
      }

      // v212 review: a '{}' list the server was never told is not a clear.
      const extras = asSub ? null : await settleJobExtraEmails(remoteJobs, localJobs);
      // v237: a job new here that someone else made, or moved to this
      // technician, is told to "What's new" (whats-new.js), with who booked
      // it and who last saved it (whoBookedJob above), so it knows it was
      // not this person.
      const jobsHere = new Map(localJobs.map((j) => [j.id, j]));
      const savedBy = new Map(remoteJobs.map((r) => [r.id, whoBookedJob(r)]));
      const putPulledJob = async (rec) => {
        await DB.putJobRaw(rec);
        if (!asSub) tellWhatsNew('jobs', jobsHere.get(rec.id) || null, rec, savedBy.get(rec.id) || { by: '', bookedBy: '' });
      };
      await reconcileTable({
        table: 'jobs', remoteRows: extras ? extras.rows : remoteJobs, localRows: localJobs,
        remoteId: (r) => r.id, localId: (l) => l.id,
        toLocal: (r, local) => remoteJobToLocal(r, local), putRaw: putPulledJob, push: trackedPushJob,
        dead: deadJobs, label: (j) => j.name || j.address || 'A job',
      });
      await sendMissingServices(remoteJobs, deadJobs);
      if (extras) await sendHeldExtraEmails(extras.pushIds, deadJobs);

      const jobNames = new Map((await DB.getJobs()).map((j) => [j.id, j.name || j.address || 'A job']));

      // v225: on an office device, a signed report that changed elsewhere
      // (a technician's amendment to a kept report, whose portal copy only
      // the office may replace) is announced, and report.js makes the copy.
      const putPulledReport = async (rec) => {
        const before = rec ? await DB.getReport(rec.jobId) : null;
        await DB.putReportRaw(rec);
        if (!asSub && isAdmin() && before && before.finalizedAt && rec.finalizedAt) {
          try { window.dispatchEvent(new CustomEvent('scope:report-pulled', { detail: { before, after: rec } })); } catch (e) { /* nothing listening */ }
        }
      };
      const reconcileReports = (remoteRows, localRows, dead) => reconcileTable({
        table: 'reports', remoteRows, localRows,
        remoteId: (r) => r.job_id, localId: (l) => l.jobId,
        toLocal: (r, local) => remoteReportToLocal(r, local), putRaw: putPulledReport, push: trackedPushReport,
        dead, label: (rep) => `Report for ${jobNames.get(rep.jobId) || 'a job'}`,
      });
      // v218 (B19): blanked of the client's email for a subcontractor.
      if (asSub) await reconcileReports(await fetchReportsForSub(supabaseClient), await DB.getAllReports(), new Set());
      else await syncReports(reconcileReports);

      // Each collection is reconciled independently. Before, one failing
      // table threw straight out of fullSync, so a permission problem on
      // captures also silently skipped invoices and the media
      // backup below it — the sync looked like one broken thing when four
      // were being missed. A failure here is recorded and the rest continues.
      const failed = [];
      let invoicesHere = new Map();
      const collections = [
        {
          table: 'captures',
          localAll: () => DB.getAllCaptures(),
          toLocal: remoteCaptureToLocal,
          putRaw: (rec) => DB.putCaptureRaw(rec),
          push: pushCapture,
        },
        {
          table: 'invoices',
          // v237: what this device held, so an invoice that comes down paid
          // (Square, or marked paid elsewhere) is told to "What's new".
          localAll: async () => { const all = await DB.getAllInvoices(); invoicesHere = new Map(all.map((i) => [i.id, i])); return all; },
          toLocal: remoteInvoiceToLocal,
          putRaw: async (rec) => {
            await DB.putInvoiceRaw(rec);
            tellWhatsNew('invoices', invoicesHere.get(rec.id) || null, rec, null);
          },
          push: trackedPushInvoice,
          label: (i) => `Invoice ${i.number || ''}`.trim(),
          // The Square copy and Square's "paid" are the server's (v209).
          adopt: adoptServerInvoiceFields,
        },
        {
          table: 'swms',
          localAll: () => DB.getAllSwms(),
          toLocal: remoteSwmsToLocal,
          putRaw: (rec) => DB.putSwmsRaw(rec),
          push: pushSwms,
          label: (s) => s.title || s.siteAddress || 'A safety statement',
        },
        {
          // Pulled BEFORE jobs below would need them: a job carries a
          // client_id, and a client that has not arrived yet makes that
          // pointer dangle until the next sync.
          table: 'clients',
          localAll: () => DB.getClients(),
          toLocal: remoteClientToLocal,
          putRaw: (rec) => DB.putClientRaw(rec),
          push: trackedPushClient,
          label: (c) => c.name || 'A client',
          // v214 review: an undone import's clients stay gone everywhere.
          enforce: true,
          // v214 review: contact types, dates and import labels kept on this
          // device before migration 061 are sent once the server has it.
          after: sendHeldClientExtras,
        },
        {
          table: 'leads',
          localAll: () => DB.getLeads(),
          toLocal: remoteLeadToLocal,
          putRaw: (rec) => DB.putLeadRaw(rec),
          push: pushLead,
          label: (l) => l.name || 'An enquiry',
        },
        {
          // After clients and leads, which it points at.
          table: 'referrals',
          localAll: () => DB.getReferrals(),
          toLocal: remoteReferralToLocal,
          putRaw: (rec) => DB.putReferralRaw(rec),
          push: pushReferral,
          label: (r) => `Referral of ${r.referredName || 'someone'}`,
        },
        {
          table: 'sops',
          localAll: () => DB.getSops(),
          toLocal: remoteSopToLocal,
          putRaw: (rec) => DB.putSopRaw(rec),
          push: pushSop,
          label: (s) => `${s.code || 'SOP'} ${s.title || (s.draft && s.draft.title) || ''}`.trim(),
        },
        {
          // v230: chemical stock (stock.js). A server without migration 074
          // is not a failed sync: the records wait on this phone.
          table: 'chemical_stock',
          localAll: () => (DB.getStock ? DB.getStock() : []),
          toLocal: remoteStockToLocal,
          putRaw: (rec) => DB.putStockRaw(rec),
          push: pushStock,
          label: (s) => `Stock: ${s.productName || 'a product'}`,
          quietIfMissing: sayStockTableMissing,
          after: async () => {
            stockState.known = true;
            try { document.dispatchEvent(new Event('scope-stock-synced')); } catch (e) { /* nothing listening */ }
          },
        },
        {
          // v230: stand-alone quotes (quotes.js). After clients and leads,
          // which they point at. A server without migration 075 is not a
          // failed sync: the quotes wait on this phone. The client's answer
          // is the server's (adopt).
          table: 'quotes',
          localAll: () => (DB.getQuotes ? DB.getQuotes() : []),
          toLocal: remoteQuoteToLocal,
          putRaw: (rec) => DB.putQuoteRaw(rec),
          push: pushQuote,
          label: (q) => `Quote ${q.number || ''}`.trim(),
          adopt: adoptServerQuoteFields,
          quietIfMissing: sayQuoteTableMissing,
          after: async () => {
            quoteState.known = true;
            // An answer that came in moves its enquiry on (quotes.js).
            if (window.Quotes && window.Quotes.applyToLead) {
              for (const q of await DB.getQuotes()) { if (q.leadId) await window.Quotes.applyToLead(q, { answersOnly: true }).catch(() => null); }
            }
            try { document.dispatchEvent(new Event('scope-quotes-synced')); } catch (e) { /* nothing listening */ }
          },
        },
      ];

      for (const c of collections) {
        // Invoices, clients, enquiries and the rest are the host's alone.
        if (asSub && c.table !== 'captures') continue;
        try {
          await syncCollection({ ...c, localAll: await c.localAll() });
        } catch (e) {
          // v230: a table whose migration has not been run yet, where the
          // records are kept on the phone meanwhile (chemical stock).
          if (c.quietIfMissing && isMissingTableError(e)) { c.quietIfMissing(); continue; }
          console.warn(`[sync] ${c.table} did not sync:`, e.message || e);
          failed.push({ table: c.table, error: e });
        }
      }

      // v217: requests to the owner to move a job (job-requests.js). After
      // the jobs, so the owner's are checked against the jobs as they are
      // now. Sends what waited for signal, reads them back and tells a
      // requester the answer. Never fails or holds up the rest.
      // v233: the business's report templates (report-templates.js), kept
      // on the phone so reports started with no signal use them. Never
      // fails or holds up the rest; a subcontractor reads none.
      if (!asSub && window.ReportTemplates && typeof window.ReportTemplates.refresh === 'function') {
        try { await window.ReportTemplates.refresh(); } catch (e) { console.warn('[sync] report templates did not sync:', e.message || e); }
      }

      if (!asSub && window.JobRequests && typeof window.JobRequests.sync === 'function') {
        try { await window.JobRequests.sync(); } catch (e) { console.warn('[sync] job requests did not sync:', e.message || e); }
      }

      // v240: inspections agents ordered from their client page
      // (client-orders.js), the owner's only. After the jobs, so a job booked
      // from an order with no signal is on the server before the order is
      // marked booked with it. Never fails or holds up the rest.
      if (!asSub && window.ClientOrders && typeof window.ClientOrders.sync === 'function') {
        try { await window.ClientOrders.sync(); } catch (e) { console.warn('[sync] client orders did not sync:', e.message || e); }
      }

      // v223: photos whose upload failed before are sent now the records are
      // in step, so the push carries this phone's latest copy.
      await retryPendingUploads(asSub);

      // Records are cheap and now consistent; bytes are expensive, so they're
      // fetched last and failures here don't fail the sync.
      await pullMissingMedia();

      // Edits that clashed with another device's: kept where a person can see them.
      if (syncConflicts.length && window.SyncConflicts) window.SyncConflicts.record(syncConflicts);

      // Inspection agreements clients signed since the last look, filed into
      // their reports (client-agreement.js). Never holds up or fails a sync.
      if (!asSub && window.ClientAgreement && window.ClientAgreement.applyPending) {
        window.ClientAgreement.applyPending().catch((e) => console.warn('[sync] agreements not filed:', e.message || e));
      }

      // v237: "What's new" (whats-new.js) counts what comes down from now
      // on, and asks which client links were opened. Never holds up a sync.
      if (!asSub && window.WhatsNew && window.WhatsNew.afterSync) {
        window.WhatsNew.afterSync().catch((e) => console.warn('[sync] what\'s new not checked:', e.message || e));
      }

      // Which invoices have been paid in Xero since, and so which referrals
      // that earns (referrals-ui.js). Same rule: never holds up a sync.
      if (!asSub && window.ReferralsUI && window.ReferralsUI.afterSync) {
        window.ReferralsUI.afterSync().catch((e) => console.warn('[sync] referrals not checked:', e.message || e));
      }

      // v245 (audit DATA-2): "synced" only when nothing was refused; a
      // record that waits is counted by the bar (SyncWaiting above).
      const finished = await finishedSyncStatus({ failedTables: failed, refusalNote: syncRefusalNote, now: Date.now() });
      setStatus(finished);
      if (failed.length) return { ok: false, partial: true, failed: failed.map((f) => f.table) };
      // Every table came down: the pull itself is whole (the calendar
      // import's undo relies on that). What still waits is said with it.
      const waiting = await waitingRecords();
      return { ok: true, waiting: waiting.total, refused: waiting.refused };
    } catch (e) {
      console.warn('[sync] full sync failed:', e.message || e);
      // The raw message stays in the console for whoever is debugging; the
      // technician gets something that answers the only question they have,
      // which is whether their work is safe.
      setStatus({ state: 'error', error: fatalSyncText(e) });
      return { ok: false, error: e };
    } finally {
      pulling = false;
      // v219 review: after the captures pass, so a refused photo is back
      // (and redrawn) when the message says it is.
      tellRefusedPhotoDeletes();
      // v224 review: a job delete refused while this sync was already past
      // its jobs pass comes back with the next one, started now.
      if (pullAgain) { pullAgain = false; setTimeout(() => { pullAll().catch(() => {}); }, 0); }
    }
  }

  // ---------- Auth ----------
  async function getSession() {
    const { data } = await supabaseClient.auth.getSession();
    currentSession = data.session;
    // v228: a sign-in still waiting for its two-step code opens nothing:
    // app.js asks twoStepHeld() and draws the code box instead.
    if (currentSession && twoStepGate(currentSession, 'RESTORE')) return currentSession;
    // A restored session skips onAuthStateChange, so without this the app
    // boots showing a technician every admin button until something else
    // happens to refresh it.
    if (currentSession && (await verifyDevice(currentSession)) === 'blocked') {
      await signOut().catch(() => {});
      return null;
    }
    if (currentSession) await refreshRole();
    return currentSession;
  }

  async function signIn(email, password) {
    // v228: the SIGNED_IN that follows is a real sign-in, which asks for the
    // two-step code (twoStepGate).
    signInStartedAt = Date.now();
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) throw error;
    currentSession = data.session;
    return currentSession;
  }

  // "Forgot password?" on the sign-in screen (v137). The link in the email
  // comes back to this same copy of Scope, which then asks for the new
  // password (PASSWORD_RECOVERY above). Supabase answers the same way whether
  // or not the address has an account, so this cannot be used to find out.
  async function sendPasswordReset(email) {
    const redirectTo = `${location.origin}${location.pathname}`;
    const { error } = await supabaseClient.auth.resetPasswordForEmail(String(email || '').trim(), { redirectTo });
    if (error) throw error;
  }

  async function signOut() {
    // v228: a code asked for and never given is forgotten with the sign-in.
    if (window.TwoStep) window.TwoStep.clearPending();
    twoStepHold = false;
    await supabaseClient.auth.signOut();
    currentSession = null;
  }

  window.addEventListener('online', () => { pullAll(); });
  // v249 (DATA-1): back to the app after a while (the office PC left open
  // all day): look for what others changed. Only from a list: a record open
  // on screen is left alone, and its save is merged anyway.
  const RETURN_PULL_MS = 5 * 60000;
  const LIST_SCREENS = ['view-joblist', 'view-clients', 'view-leads', 'view-quotes', 'view-scheduler'];
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !isReady()) return;
    if (Date.now() - (syncStatus.lastSyncedAt || 0) < RETURN_PULL_MS) return;
    const onList = LIST_SCREENS.some((id) => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden'); });
    if (onList) pullAll().catch(() => {});
  });

  // v249 (DATA-1): what a save on this phone calls. A sync has just read the
  // server's copy itself, so it calls the tracked pushes directly.
  const readRow = (table, key, id) => async () => {
    const { data, error } = await supabaseClient.from(table).select('*').eq(key, id).maybeSingle();
    if (error) throw error;
    return data || null;
  };
  // Not signed in, or a subcontractor (their rows come and go through their
  // own functions): as before.
  const canRead = (rec, id) => !!(rec && id && isReady() && !hostOnly());
  function saveJob(job) {
    if (!canRead(job, job && job.id)) return trackedPushJob(job);
    return trackPush('jobs', job.id, job.updatedAt, () => window.SyncFresh.freshSave({
      table: 'jobs', id: job.id, record: job, fetchRow: readRow('jobs', 'id', job.id),
      toLocal: remoteJobToLocal, toRow: jobRowForPush, label: (j) => j.name || j.address || 'A job',
      send: async (rec) => { const answer = await pushJob(rec); return { ok: answer === 'ok', answer }; },
      same: 'ok', failed: 'failed',
    }));
  }
  function saveClient(client) {
    if (!canRead(client, client && client.id)) return trackedPushClient(client);
    return trackPush('clients', client.id, client.updatedAt, () => window.SyncFresh.freshSave({
      table: 'clients', id: client.id, record: client, fetchRow: readRow('clients', 'id', client.id),
      toLocal: remoteClientToLocal, toRow: localClientToRemote, label: (c) => c.name || 'A client',
      send: async (rec) => { const answer = await pushClient(rec); return { ok: answer === true, answer }; },
      same: true, failed: false,
    }), (ok) => (ok === true ? 'ok' : 'failed'));
  }
  function saveInvoice(invoice) {
    if (!canRead(invoice, invoice && invoice.id)) return trackedPushInvoice(invoice);
    return trackedPushInvoice(invoice, () => window.SyncFresh.freshSave({
      table: 'invoices', id: invoice.id, record: invoice, fetchRow: readRow('invoices', 'id', invoice.id),
      toLocal: remoteInvoiceToLocal, toRow: (i) => localInvoiceToRemote(i, invoiceColumns), adopt: adoptServerInvoiceFields,
      label: (i) => `Invoice ${i.number || ''}`.trim(),
      send: async (rec) => {
        const res = await pushInvoice(rec);
        const r = res && res.result;
        // The screen that asked keeps its own copy, not the merged one.
        const answer = rec === invoice || r === 'renumbered' ? res : { ...res, invoice };
        return { ok: r === 'stored' || r === 'renumbered', answer, sent: res && res.invoice };
      },
      same: { result: 'stored', invoice }, failed: { result: 'error', invoice },
    }));
  }
  function saveReport(report, opts) {
    if (!canRead(report, report && report.jobId)) return trackedPushReport(report, opts);
    const id = report.jobId;
    const fresh = {
      table: 'reports', id, fetchRow: readRow('reports', 'job_id', id), toLocal: remoteReportToLocal,
      toRow: (r) => localReportToRemote(r, r.sections), label: () => 'A report',
    };
    return trackPush('reports', id, report.updatedAt,
      () => window.SyncFresh.inTurn(`reports:${id}`, () => pushReport(report, { ...(opts || {}), fresh })));
  }

  window.Sync = {
    getSession,
    takeBlockedNotice,
    _deviceStateFor: (user) => deviceStateFor(user), // for the suite
    verifyDevice,
    currentUser,
    signIn,
    signOut,
    sendPasswordReset,
    // v228: two-step login. Whether the sign-in waits for its code, and who
    // to tell when it does (app.js draws the code box).
    twoStepHeld: () => twoStepHold,
    twoStepWaiting,
    currentSessionForTwoStep: () => currentSession,
    onTwoStepNeeded,
    // The Password button in the sync bar (v136).
    changePassword: () => askForNewPassword('Type the new password you want (at least 8 characters).'),
    onAuthChange,
    onStatusChange,
    pullAll,
    // v245 (audit DATA-2): each noted until the server takes it.
    pushJob: saveJob,
    pushReport: saveReport,
    pushCapture,
    pushInvoice: saveInvoice,
    pushSwms,
    pushLead,
    pushClient: saveClient,
    // v214: the contact import (contacts-import-ui.js).
    pushClients: trackedPushClients,
    // v214 review: fills sent as those fields only; undo checked against
    // the server; tombstones in batches; whether the server can be reached.
    pushClientFills: trackedPushClientFills,
    clientsWithJobsOnServer,
    pushTombstones,
    canReachServer: () => isReady(),
    checkClientExtras,
    clientExtrasReady: () => clientExtrasKnown,
    // v227: whether the database has a client's locations column (072):
    // null until something has said, false while it is missing.
    clientSitesReady: () => clientSitesKnown,
    pushReferral,
    pushSop,
    // v230: chemical stock (stock.js, migration 074). stockReady: null until
    // a sync has asked, false while the server has no table yet.
    pushStock,
    stockReady: () => stockState.known,
    // v230: stand-alone quotes (quotes.js, migration 075). quotesReady: null
    // until a sync has asked, false while the server has no table yet.
    pushQuote,
    nextQuoteNumber: nextSharedQuoteNumber,
    quotesReady: () => quoteState.known,
    deleteJobRemote,
    deleteCaptureRemote,
    deleteInvoiceRemote,
    deleteSwmsRemote,
    deleteLeadRemote,
    deleteClientRemote,
    deleteClientsRemote,
    currentUserId,
    isOnline,
    getStatus: () => syncStatus,
    // Role is enforced by Postgres policies (migration 016); these only let
    // the app avoid offering buttons the database would refuse.
    role,
    isAdmin,
    refreshRole,
    // What the owner allows this login (v216, migration 062, permissions.js).
    permissions,
    permission,
    refreshPermissions,
    refreshPermissionsSoon,
    // Technicians' invoices (v209, migration 057).
    techInvoicingReady,
    // Subcontractors (v166, migration 048).
    isSubcontractor,
    isActiveSubcontractor,
    subcontractor,
    // Exposed so the suite can assert on the wording a technician actually
    // reads, rather than on the Postgres codes behind it.
    syncFailureText,
    fatalSyncText,
  };
})();
