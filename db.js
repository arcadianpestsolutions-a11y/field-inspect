// Minimal IndexedDB wrapper — no dependencies.
// Stores:
//   jobs      (id, name, address, notes, clientPhone, clientEmail, status,
//              inspectionDate, inspectionTime, weather, createdAt, updatedAt)
//   captures  (id, jobId, zone, type: 'photo'|'memo', photoBlob?, audioBlob?, createdAt)
//   reports   (jobId [key], sections: {sectionId: {fieldId: value}}, sectionStatus,
//              aiDraft, finalizedAt, updatedAt)
//   sectionDrafts (id [key: `${jobId}::${sectionId}`], jobId, sectionId, values,
//              savedAt) — see report.js's autosave. Local-only, never synced,
//              never audited: a draft is unconfirmed work-in-progress, not an
//              answer. It exists purely so a phone lock, a low battery, or the
//              OS killing a backgrounded tab doesn't erase ten minutes of
//              typed findings that were never near the Save button.

// A page loaded with ?test=1 gets its own IndexedDB so the automated test
// suite (tests/run-tests.html) never touches real job data.
// ?test=1 gets an isolated DB for the automated suite; ?demo=1 gets another
// for handing the app to someone to try. Neither can touch real job data.
const __params = new URLSearchParams(location.search);
window.IS_DEMO = __params.get('demo') === '1';
// Test mode is local-only, exactly like demo mode. Without this, running the
// suite on a browser that happens to hold a live session pulls production
// records into the test database AND pushes every test fixture up to the real
// one — which is precisely what happened.
//
// tests/run-tests.html itself (not just the app-under-test iframe it loads
// via ?test=1) also calls DB.addJob directly for its own DB-layer tests —
// and its OWN address bar has never carried ?test=1, only a cache-busting
// query the operator remembers to add or doesn't. Found by checking a real
// device's job list and finding 32 copies of "Test Job A", "Older", "Newer"
// and "Filter Status Job" sitting in it: the query-string check alone had
// been silently writing test fixtures into the same local database the real
// app reads from, on every single run of the suite. A page loaded from
// /tests/ is unconditionally test mode regardless of its own query string —
// this is not something a forgotten "?test=1" should be able to defeat.
window.IS_TEST = !!__params.get('test') || location.pathname.includes('/tests/');
const DB_NAME = window.IS_TEST ? 'field-inspect-db-test'
  : window.IS_DEMO ? 'field-inspect-db-demo'
  : 'field-inspect-db';
// v5 adds the `deletions` store — see recordDeletion below for why a delete
// has to leave something behind. onupgradeneeded below is written so each
// store is created only if missing, which means an existing device upgrades
// in place without losing any job data.
// v10 adds `syncBase`: for each synced record, the last version this phone and the
// cloud agreed on. It is what lets sync tell "I changed this field" from "they
// did" and merge two people's offline edits instead of keeping only the later one
// (see sync-merge.js). Local only; never synced.
// v11 adds `referrals`: the referral register (referrals.js, migration 035).
// v12 adds `sops`: the SOP library (sop-rules.js, migration 036).
// v13 adds `stock`: chemical stock (v230, stock.js, migration 074). The
// products the owner tracks and their deliveries and counts, one store.
// v14 adds `quotes`: stand-alone quotes (v230, quotes.js, migration 075).
const DB_VERSION = 14;

// Whether a value can be used to look something up BY KEY.
//
// This exists because an IndexedDB index asked for `undefined` does not return
// nothing: getAll(undefined) and getAllKeys(undefined) return EVERY record. So
// DB.getCaptures(undefined) is every photo in the database, and
// DB.deleteJob(undefined) used to read that as "this job's photos", delete
// them, and write a deletion record for each one so that sync would erase them
// from the cloud and from every other phone as well. Found by a monkey test
// that double-tapped Delete: a handler read currentJobId after a confirmation
// dialog, by which time the screen had been left and it was null. Photos went
// 26 -> 0 and invoices 7 -> 0 in a run that deleted two jobs.
//
// A missing id must mean "no job", never "all of them".
const hasKey = (k) => k !== undefined && k !== null && k !== '';

// Something the technician has just deleted but can still undo (see undo-delete.js).
// It is hidden from the three reads below, which every screen goes through, so the
// job or photo is gone everywhere at once; nothing is actually deleted until the
// undo window closes, so closing the app mid-window loses nothing.
const pendingDelete = (kind, id) => !!(window.UndoDelete && window.UndoDelete.hides(kind, id));

// Tells the sync indicator that what is waiting to upload may have changed.
const capturesChanged = () => { try { window.dispatchEvent(new Event('scope-captures-changed')); } catch (e) { /* not a browser page */ } };

let dbPromise = null;
// v247 (audit PROD-3): set once this phone is deleting the business's work
// (team-leave.js). Nothing opens the database again on this page after
// that, so nothing can write a record back into it; the page reloads.
let closedForWipe = false;

function openDB() {
  if (closedForWipe) return Promise.reject(new Error('Scope is removing this business\'s work from this phone.'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = req.result;
      if (!db.objectStoreNames.contains('jobs')) {
        db.createObjectStore('jobs', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('captures')) {
        const store = db.createObjectStore('captures', { keyPath: 'id' });
        store.createIndex('jobId', 'jobId', { unique: false });
      }
      // DB v6 removes 'footage'. The app records no video at all any more —
      // the camera is a viewfinder for photographs and nothing else — so the
      // store has nothing left to hold. Dropped rather than left dormant
      // because an empty store that nothing writes to is a trap for whoever
      // reads this next and reasonably assumes it is still in use.
      if (db.objectStoreNames.contains('footage')) {
        db.deleteObjectStore('footage');
      }
      if (!db.objectStoreNames.contains('reports')) {
        db.createObjectStore('reports', { keyPath: 'jobId' });
      }
      // DB v7 adds 'swms'. Keyed by its own id rather than by jobId, which
      // is the whole reason it is a separate store: 'reports' is keyed by
      // jobId, so a job holds exactly one report, and a Safe Work Method
      // Statement has to be able to sit alongside an inspection rather than
      // instead of it. jobId is an index here, not the key — and it is
      // nullable, because a SWMS written once for an activity and reused
      // across jobs is the way the document is actually used.
      if (!db.objectStoreNames.contains('swms')) {
        const store = db.createObjectStore('swms', { keyPath: 'id' });
        store.createIndex('jobId', 'jobId', { unique: false });
      }
      // DB v8 adds 'leads'. Separate from jobs on purpose: a job is work that
      // exists and a lead is work that might, and putting maybes in the diary
      // is how a diary stops being trusted. A lead that is won becomes a job
      // and keeps a pointer back, so the enquiry it came from is not lost the
      // moment it turns into real work.
      if (!db.objectStoreNames.contains('leads')) {
        const store = db.createObjectStore('leads', { keyPath: 'id' });
        store.createIndex('stage', 'stage', { unique: false });
      }
      // DB v9 adds 'clients'. A client is who you talk to and who pays; the
      // property is where the work happens, and stays on the job. Jobs gain a
      // `clientId` POINTER and keep their own copy of the contact details —
      // see the note on backfillClients below for why that is not redundant.
      if (!db.objectStoreNames.contains('clients')) {
        db.createObjectStore('clients', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('invoices')) {
        const store = db.createObjectStore('invoices', { keyPath: 'id' });
        store.createIndex('jobId', 'jobId', { unique: false });
      }
      if (!db.objectStoreNames.contains('sectionDrafts')) {
        const store = db.createObjectStore('sectionDrafts', { keyPath: 'id' });
        store.createIndex('jobId', 'jobId', { unique: false });
      }
      if (!db.objectStoreNames.contains('syncBase')) {
        db.createObjectStore('syncBase', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('referrals')) {
        db.createObjectStore('referrals', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('sops')) {
        db.createObjectStore('sops', { keyPath: 'id' });
      }
      // DB v13 (v230): chemical stock. Product settings, deliveries and
      // counts, told apart by `kind`. Nothing is ever deleted from it: a
      // record taken back is marked removed (stock.js).
      if (!db.objectStoreNames.contains('stock')) {
        db.createObjectStore('stock', { keyPath: 'id' });
      }
      // DB v14 (v230): stand-alone quotes (quotes.js). Never deleted: a
      // draft thrown away is marked removed.
      if (!db.objectStoreNames.contains('quotes')) {
        db.createObjectStore('quotes', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('deletions')) {
        // What was deleted, so the next sync can say so out loud. Keyed
        // "table:id" because a job and its report share an id.
        const store = db.createObjectStore('deletions', { keyPath: 'key' });
        store.createIndex('syncedAt', 'syncedAt', { unique: false });
      }
    };
    // Another tab still has the older database open, so the upgrade has to wait.
    // Say so, rather than sitting on a blank screen.
    req.onblocked = () => {
      console.warn('[db] waiting for another Scope tab to close before updating');
      setTimeout(() => {
        if (window.appToast) window.appToast('Scope was updated. Close any other Scope tabs or windows to finish.');
      }, 500);
    };
    req.onsuccess = () => {
      const db = req.result;
      // A newer version opened in another tab and needs to upgrade the database.
      // This copy steps aside and reloads into the new version, instead of
      // holding the upgrade up (and then failing on the next write).
      // v248 (audit DATA-9): what is being typed is saved first, as "Update
      // now" does (app.js saveOpenWork, three seconds at most). Not when the
      // database is being deleted (newVersion null): nothing is written then.
      db.onversionchange = async (e) => {
        if (e && e.newVersion !== null && typeof window.saveOpenWork === 'function') {
          try { await window.saveOpenWork(); } catch (err) { /* the reload still happens */ }
        }
        db.close();
        dbPromise = null;
        if (!window.IS_TEST) { try { window.location.reload(); } catch (e) { /* nothing more to do */ } }
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

// Writes per store, counted as each write starts (v208). The PC home screen
// and its search box keep what they read and read a kind of record again only
// when its count has moved, instead of reading years of reports every time
// Home is opened. Counting at the start is enough: IndexedDB runs a read
// opened after a write on the same store only once that write has finished,
// so a read that saw the new count also sees the new records, and one that
// did not is read again next time.
const storeWrites = Object.create(null);
function noteWrite(names) {
  for (const n of [].concat(names)) storeWrites[n] = (storeWrites[n] || 0) + 1;
}

function tx(storeName, mode) {
  return openDB().then((db) => {
    const t = db.transaction(storeName, mode);
    if (mode === 'readwrite') noteWrite(storeName);
    return t.objectStore(storeName);
  });
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function uid() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
}

const JOB_STATUSES = ['new', 'in_progress', 'review', 'completed'];
const JOB_STATUS_LABELS = {
  new: 'New',
  in_progress: 'Inspection In Progress',
  review: 'Report to finish',
  completed: 'Completed',
};
// v226 (review RM226-2): a started spray job is a treatment, as its Leave
// question and its "Add more photos" button already say; a termite job is
// an inspection, as before.
function jobStatusLabel(job) {
  const status = job && job.status;
  if (status === 'in_progress' && job.jobType === 'pest_treatment') return 'Treatment In Progress';
  return JOB_STATUS_LABELS[status] || 'New';
}

// v218 (B32): how long a new job is when nobody said: its service's usual
// length (services.js), or an hour for a job with no service, or on a page
// without the services list.
function defaultLengthFor(serviceId) {
  try {
    const svc = serviceId && typeof window !== 'undefined' && window.Services && window.Services.get ? window.Services.get(serviceId) : null;
    const mins = svc ? Number(svc.lengthMins) : NaN;
    return Number.isFinite(mins) && mins > 0 ? mins : 60;
  } catch (e) { return 60; }
}

// v218 review (R7): a report saved from the demo's subcontractor view, with
// the client's email and its history lines as the stored copy has them
// wherever that view blanked them.
function keepHiddenFromSub(toSave, stored) {
  const out = { ...toSave };
  const was = stored.sections && stored.sections.clientDetails && stored.sections.clientDetails.clientEmail;
  const cd = out.sections && out.sections.clientDetails;
  if (was && cd && typeof cd === 'object' && !cd.clientEmail) {
    out.sections = { ...out.sections, clientDetails: { ...cd, clientEmail: was } };
  }
  if (Array.isArray(out.auditLog) && Array.isArray(stored.auditLog)) {
    out.auditLog = out.auditLog.map((e) => {
      if (!e || e.fieldId !== 'clientEmail' || e.from || e.to) return e;
      const same = stored.auditLog.find((s) => s && s.fieldId === 'clientEmail' && s.at === e.at && s.sectionId === e.sectionId);
      return same || e;
    });
  }
  return out;
}

const DB = {
  uid,
  JOB_STATUSES,
  JOB_STATUS_LABELS,
  jobStatusLabel,
  // How many writes a store has had on this page (see storeWrites). Only its
  // moving matters, never its value.
  writeCount: (store) => storeWrites[store] || 0,
  noteWrite,

  // ---------- Jobs ----------
  async addJob({ name, address, addressLat, addressLng, notes, clientPhone, clientEmail, clientId, jobType, preferredDocumentType, recurringFromId, scheduledAt, scheduledDurationMins, recurrenceMonths, serviceId, serviceName, commsOptOut }) {
    const store = await tx('jobs', 'readwrite');
    const now = Date.now();
    const job = {
      id: uid(),
      name,
      // 'termite' (AS 3660.2 inspection) or 'pest_treatment' (general pest
      // treatment / chemical application) — picked at job creation, drives
      // which report schema report.js uses for this job. Never changed
      // after creation, so it's safe for report.js to treat it as fixed.
      jobType: jobType === 'pest_treatment' ? 'pest_treatment' : 'termite',
      // Which document this job was booked to produce, chosen at New Job.
      // Termite work is several different documents off the same job type —
      // an inspection and a monitoring visit are both 'termite' — so this is
      // what lets the report open as the right one without being picked a
      // second time. A preference, not a lock: the document picker on the job
      // screen still changes it.
      preferredDocumentType: preferredDocumentType || '',
      address: address || '',
      // Geocoded once at address-selection time (see app.js's Nominatim
      // suggestion handler) so the aerial mud-map backdrop never needs a
      // second network round-trip. Null if the technician typed a free-text
      // address without picking a suggestion.
      addressLat: typeof addressLat === 'number' ? addressLat : null,
      addressLng: typeof addressLng === 'number' ? addressLng : null,
      notes: notes || '',
      clientPhone: clientPhone || '',
      clientEmail: clientEmail || '',
      // Client has asked not to receive automated email. False is the right
      // starting state for a client who just booked a job. The server checks
      // this too, and the server's copy is the one that decides — this is
      // here so the app can show the state and let a technician set it.
      // v210 review: a job made FROM another (the next visit, an action
      // plan) is handed that job's answer, so a client who said stop is not
      // asked again on the next one.
      commsOptOut: commsOptOut === true,
      status: 'new',
      inspectionDate: null,
      inspectionTime: null,
      weather: '',
      inspectionStartedAt: null,
      inspectionEndedAt: null,
      // Set when a report is finalized — see ReportUI's finalize handler.
      // Drives the "Due" filter on the job list.
      nextDueAt: null,
      // When the job is actually booked in the diary. Null is a meaningful
      // state, not missing data — it is the unscheduled backlog.
      scheduledAt: typeof scheduledAt === 'number' ? scheduledAt : null,
      // v218 (30-user test, B32): a job made as a service with no length
      // given is as long as that service usually takes, not an hour. The
      // diary now books a waiting job for its own length first, so the
      // length has to be right from the start.
      scheduledDurationMins: typeof scheduledDurationMins === 'number' ? scheduledDurationMins : defaultLengthFor(serviceId),
      // The job this one was raised from, so a property's inspection history
      // can be walked backwards.
      // A POINTER to the client record, not a replacement for the three
      // fields above. Those stay, because a finalised report is a compliance
      // document and the client block printed on it is part of what was
      // signed - reading it live would mean correcting a phone number
      // silently rewrote every report ever issued.
      clientId: clientId || null,
      recurringFromId: recurringFromId || null,
      // The property is on a standing plan: re-inspect every N months, and
      // the next visit is raised automatically when this one is completed.
      //
      // Deliberately separate from nextDueAt and reinspectionIntervalMonths,
      // which are both consequences of finalizing a REPORT. That was the
      // weak link at any scale: no report finalized meant no due date, and
      // the property silently fell out of the schedule with nothing anywhere
      // showing it had. A plan lives on the job and survives a visit where
      // the paperwork never got finished.
      recurrenceMonths: typeof recurrenceMonths === 'number' && recurrenceMonths > 0 ? recurrenceMonths : null,
      // Whoever is logged in when the job is created owns it by default —
      // right now that's always the same one technician, so this costs
      // nothing today, but the moment a second person logs in, every job
      // they create is already correctly theirs with no extra step. See
      // scheduler.js's technician filter and app.js's reassign action for
      // where this actually gets read and changed.
      assignedTo: (window.Sync && window.Sync.currentUser && window.Sync.currentUser() && window.Sync.currentUser().email) || '',
      createdAt: now,
      updatedAt: now,
    };
    // Which of the business's services it was booked as (v210, services.js),
    // and that service's name at the time. Left off a job with none, so a job
    // made the old way looks exactly as it always did.
    if (serviceId) {
      job.serviceId = String(serviceId).slice(0, 60);
      if (serviceName) job.serviceName = String(serviceName).slice(0, 120);
    }
    await reqToPromise(store.add(job));
    if (window.Sync) window.Sync.pushJob(job);
    return job;
  },


  // ---------- Deletions (tombstones) ----------
  // A delete has to leave something behind, or it does not survive contact
  // with a second device.
  //
  // sync.js pushes any local record the cloud does not have. That rule
  // cannot tell "this was deleted" from "the cloud has not seen this yet" —
  // both are simply absent — so it re-uploaded deleted rows, and a job
  // deleted on the phone came back from the laptop on the next sync. A
  // tombstone is the missing half of the information: it says the absence
  // was deliberate.
  //
  // Kept forever rather than pruned. They are a few dozen bytes each, and
  // the failure mode of pruning too early is the bug coming back — a device
  // that was offline longer than the retention window resurrects everything
  // it still holds.
  // `extra` (v219): { jobId } for a photo, so a delete made with no signal
  // can still name its job when it is sent later; { reportEntries } where
  // it sat in the report, dropped once the server has the delete
  // (markDeletionSynced), so a refusal can put it back.
  async recordDeletion(table, recordId, extra) {
    const store = await tx('deletions', 'readwrite');
    await reqToPromise(store.put({
      key: `${table}:${recordId}`,
      table,
      recordId,
      deletedAt: Date.now(),
      // Null until sync.js has told the server. Anything still null is a
      // delete this device made while it had no signal.
      syncedAt: null,
      ...(extra && extra.jobId ? { jobId: extra.jobId } : {}),
      ...(extra && Array.isArray(extra.reportEntries) && extra.reportEntries.length ? { reportEntries: extra.reportEntries } : {}),
    }));
  },

  // v219: a delete the server refused is not a delete. The marker goes, so
  // this phone neither keeps telling other devices to remove the record nor
  // hides the server's copy from itself.
  async forgetDeletion(table, recordId) {
    const store = await tx('deletions', 'readwrite');
    await reqToPromise(store.delete(`${table}:${recordId}`));
  },

  async getDeletions() {
    const store = await tx('deletions', 'readonly');
    return reqToPromise(store.getAll());
  },

  async getUnsyncedDeletions() {
    return (await this.getDeletions()).filter((d) => !d.syncedAt);
  },

  async markDeletionSynced(key) {
    // Two separate transactions on purpose. tx() hands back a store from
    // a NEW transaction each call, and an IndexedDB transaction commits
    // as soon as control leaves the event loop with nothing pending — so
    // a get and a put with an await between them run against a
    // transaction that has already closed, and the write is silently
    // lost. The tests caught exactly that.
    const readStore = await tx('deletions', 'readonly');
    const existing = await reqToPromise(readStore.get(key));
    if (!existing) return;
    existing.syncedAt = Date.now();
    // v219 review: the server has the delete, so where a photo sat in the
    // report (kept in case it was refused) is not needed, and markers are
    // kept for ever.
    delete existing.reportEntries;
    const writeStore = await tx('deletions', 'readwrite');
    await reqToPromise(writeStore.put(existing));
  },

  // Used by the pull side: a tombstone that arrived from another device.
  // Already-synced by definition — it came from the server.
  async recordRemoteDeletion(table, recordId, deletedAt) {
    const store = await tx('deletions', 'readwrite');
    await reqToPromise(store.put({
      key: `${table}:${recordId}`,
      table,
      recordId,
      deletedAt: deletedAt || Date.now(),
      syncedAt: Date.now(),
    }));
  },


  // The tombstone itself, not just whether one exists — sync.js needs
  // deletedAt to decide whether a record that reappeared on the server is a
  // stale resurrection or genuinely newer work.
  async getDeletionRecord(table, recordId) {
    const store = await tx('deletions', 'readonly');
    return reqToPromise(store.get(`${table}:${recordId}`)) || null;
  },
  // ---------- Sync bases (see DB_VERSION 10 above) ----------
  // Stored without photo bytes: the base is only ever compared, and a copy of
  // every photo would double the space the app takes on the phone.
  async getSyncBase(table, recordId) {
    if (!hasKey(recordId)) return null;
    const store = await tx('syncBase', 'readonly');
    const row = await reqToPromise(store.get(`${table}:${recordId}`));
    return row ? row.record : null;
  },
  async setSyncBase(table, recordId, record) {
    if (!hasKey(recordId) || !record) return;
    const clean = JSON.parse(JSON.stringify(record, (k, v) => (
      (typeof Blob !== 'undefined' && v instanceof Blob) ? undefined : v)));
    const store = await tx('syncBase', 'readwrite');
    await reqToPromise(store.put({ key: `${table}:${recordId}`, record: clean, at: Date.now() }));
  },

  async isDeleted(table, recordId) {
    const store = await tx('deletions', 'readonly');
    return !!(await reqToPromise(store.get(`${table}:${recordId}`)));
  },

  // ---------- Local-only deletes ----------
  // Used when applying a tombstone that arrived from another device. The
  // record is already gone from the server and already has a tombstone, so
  // these must NOT call back into Sync or record a second one — that would
  // be a device echoing a deletion back at the network that told it.
  async deleteJobLocalOnly(id) {
    for (const c of await this.getCaptures(id)) {
      const s = await tx('captures', 'readwrite');
      await reqToPromise(s.delete(c.id));
    }
    for (const i of await this.getInvoicesForJob(id)) {
      const s = await tx('invoices', 'readwrite');
      await reqToPromise(s.delete(i.id));
    }
    const rstore = await tx('reports', 'readwrite');
    await reqToPromise(rstore.delete(id)).catch(() => {});
    await this.deleteAllSectionDraftsForJob(id).catch(() => {});
    const jstore = await tx('jobs', 'readwrite');
    await reqToPromise(jstore.delete(id));
  },

  // v248 (audit DATA-5): is there work on this job the server never had?
  // Photos or recordings not uploaded, a report or invoice it has not taken,
  // or a section half typed. waiting(table, id): sync.js's list of records
  // still to send. The job's own details alone do not count.
  async unsentWork(id, waiting) {
    if (!hasKey(id)) return false;
    const owed = (table, recordId) => !!(waiting && waiting(table, recordId));
    if ((await this.getCaptures(id)).some((c) => (c.photoBlob && !c.photoPath) || (c.audioBlob && !c.audioPath))) return true;
    const report = await this.getReport(id).catch(() => null);
    if (report) {
      for (const values of Object.values(report.sections || {})) {
        for (const v of Object.values(values || {})) {
          if (Array.isArray(v) && v.some((p) => p && typeof p === 'object' && p.blob && !p.path)) return true;
        }
      }
      if (owed('reports', id)) return true;
    }
    for (const i of await this.getInvoicesForJob(id)) if (owed('invoices', i.id)) return true;
    const drafts = await tx('sectionDrafts', 'readonly');
    return (await reqToPromise(drafts.getAll())).some((d) => d.jobId === id);
  },

  // Moves everything this phone holds for a job deleted elsewhere into a new
  // job, in one step, and returns it. New ids, because the server deletes
  // anything carrying a deleted id again. Files are uploaded afresh: the old
  // ones went with the job. The booking is left behind, so the client is not
  // reminded of a visit the office took out of the diary. Invoices the
  // server already had are not copied (their deletion is the office's).
  async keepWorkFromDeletedJob(id, waiting) {
    if (!hasKey(id)) return null;
    const invoices = [];
    for (const i of await this.getInvoicesForJob(id)) {
      if (waiting && waiting('invoices', i.id)) invoices.push(i.id);
    }
    const db = await openDB();
    const newId = uid();
    const now = Date.now();
    return new Promise((resolve, reject) => {
      const t = db.transaction(['jobs', 'captures', 'reports', 'invoices', 'sectionDrafts'], 'readwrite');
      noteWrite(['jobs', 'captures', 'reports', 'invoices', 'sectionDrafts']);
      let kept = null;
      t.oncomplete = () => { capturesChanged(); resolve(kept); };
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('could not keep the work'));
      const all = (name, then) => { t.objectStore(name).getAll().onsuccess = (e) => then(e.target.result); };
      t.objectStore('jobs').get(id).onsuccess = (e) => {
        const job = e.target.result;
        if (!job) return;
        kept = {
          ...job, id: newId, name: `${String(job.name || 'Job').slice(0, 160)} (kept from a deleted job)`,
          scheduledAt: null, scheduledDurationMins: null, recurrenceMonths: null, recurringFromId: null, nextDueAt: null,
          followUp: null, importBatch: '', importRef: '', updatedAt: now,
        };
        t.objectStore('jobs').put(kept);
        t.objectStore('jobs').delete(id);
        all('captures', (captures) => {
          const ids = new Map([[id, newId]]);
          const mine = captures.filter((c) => c.jobId === id);
          for (const c of mine) ids.set(c.id, uid());
          // Every mention of an old id, wherever a report keeps it; photos
          // whose only copy went with the job are left out.
          const move = (v) => {
            if (typeof v === 'string') return ids.get(v) || v;
            if (!v || typeof v !== 'object' || v instanceof Blob || v instanceof Date || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return v;
            if (Array.isArray(v)) return v.filter((p) => !(p && typeof p === 'object' && typeof p.path === 'string' && p.path.includes('/') && !p.blob)).map(move);
            const out = {};
            for (const [k, x] of Object.entries(v)) out[k] = move(x);
            if (out.blob && out.path) delete out.path;
            return out;
          };
          for (const c of mine) {
            t.objectStore('captures').delete(c.id);
            if (!c.photoBlob && !c.audioBlob) continue;
            const copy = { ...move(c), updatedAt: now };
            delete copy.photoPath;
            delete copy.audioPath;
            t.objectStore('captures').put(copy);
          }
          t.objectStore('reports').get(id).onsuccess = (e2) => {
            const report = e2.target.result;
            if (!report) return;
            t.objectStore('reports').put({ ...move(report), jobId: newId, updatedAt: now });
            t.objectStore('reports').delete(id);
          };
          all('sectionDrafts', (drafts) => {
            for (const d of drafts.filter((x) => x.jobId === id)) {
              t.objectStore('sectionDrafts').put({ ...d, id: `${newId}::${d.sectionId}`, jobId: newId, values: move(d.values) });
              t.objectStore('sectionDrafts').delete(d.id);
            }
          });
          all('invoices', (rows) => {
            for (const i of rows.filter((x) => x.jobId === id)) {
              if (invoices.includes(i.id)) t.objectStore('invoices').put({ ...i, jobId: newId, updatedAt: now });
              else t.objectStore('invoices').delete(i.id);
            }
          });
        });
      };
    });
  },

  async deleteReportLocalOnly(jobId) {
    const store = await tx('reports', 'readwrite');
    await reqToPromise(store.delete(jobId));
  },

  async deleteCaptureLocalOnly(id) {
    const store = await tx('captures', 'readwrite');
    await reqToPromise(store.delete(id));
  },

  // v261: deleted on another phone. These two were never taken off this one.
  async deleteSwmsLocalOnly(id) {
    const store = await tx('swms', 'readwrite');
    await reqToPromise(store.delete(id));
  },
  async deleteLeadLocalOnly(id) {
    const store = await tx('leads', 'readwrite');
    await reqToPromise(store.delete(id));
  },
  async deleteInvoiceLocalOnly(id) {
    const store = await tx('invoices', 'readwrite');
    await reqToPromise(store.delete(id));
  },
  // ---------- Recurring service plans ----------
  // Raises the next visit for a property on a standing plan. Idempotent on
  // purpose: it is safe to call on every completion, and safe to call again
  // as a sweep (see catchUpRecurringPlans) for a series that stopped because
  // something went wrong months ago. A plan that quietly stops is the whole
  // failure this exists to prevent, so the repair has to be re-runnable
  // rather than a one-shot at exactly the right moment.
  // The next visit for a finished job whose property is due again (v162).
  // A new job, carrying the client and the plan across, linked back to the
  // one it follows; the old job's due date is cleared so the property stops
  // showing as due. Used by Book next visit, the diary and Follow-ups, so a
  // finished job's own record (when it was done) is never overwritten by a
  // booking for the next one, which is what booking it in the diary did.
  // v207 (Formitize comparison): which document the next visit is for. A
  // monitoring property used to come back as a Timber Pest Inspection, so the
  // technician got the full inspection walk and the front photo locked the
  // job as an inspection. The finished visit's own report says what it was
  // (the job screen can change it after booking); failing that, what the job
  // was booked as. A plan or a certificate is followed by an inspection, not
  // by another plan or certificate, so those give the usual default ('').
  // v212 review: a bait install's certificate is followed by the first
  // monitoring visit (its stations are checked, and the register it started
  // lists them), not by an inspection. "Book the next visit" after signing a
  // bait certificate opened a timber pest inspection.
  async nextVisitDocumentType(previous) {
    if (!previous) return '';
    let doc = '';
    let report = null;
    try {
      report = await this.getReport(previous.id);
      doc = (report && report.documentType) || '';
    } catch (e) { doc = ''; }
    if (doc === 'termite_service_record') doc = 'termite_monitoring';
    doc = doc || previous.preferredDocumentType || '';
    if (doc === 'termite_certificate') {
      const sections = (report && report.sections) || {};
      const ticked = (sections.installation || {}).systemType;
      const register = sections.stationRegister;
      const baited = (Array.isArray(ticked) && ticked.includes('Termite baiting system'))
        || !!(register && Array.isArray(register.stationRecords) && register.stationRecords.length);
      return baited ? 'termite_monitoring' : '';
    }
    if (doc === 'termite_action_plan') return '';
    return doc;
  },

  // v210: the next visit is booked as the same service when it is the same
  // kind of visit (a yearly inspection, a retic refill, monthly stations). A
  // proposal or an installation is followed by an inspection, which is not
  // the same service, so the next visit is left to its form's usual one.
  //
  // v210 review: a service that reminds the client after N months (a retic
  // refill every few years) is not what a SHORTER cycle at the same property
  // is. The service record's station check defaults to every 3 months, so a
  // refill signed with that date raised a "Reticulation System Refill" three
  // months on, priced and booked as one, and that newer "refill" then ended
  // the 32-month reminder. A visit on a shorter cycle than the reminder is
  // booked as its form's usual service instead (the monitoring check).
  // cycleMonths: how far apart the visits are, when known.
  nextVisitService(previous, nextDoc, cycleMonths) {
    if (!previous || !previous.serviceId) return {};
    const usual = (doc, jobType) => doc || (jobType === 'pest_treatment' ? 'general_pest' : 'timber_pest_inspection');
    const want = usual(nextDoc, previous.jobType);
    const S = window.Services;
    const svc = S && S.get ? S.get(previous.serviceId) : null;
    const was = svc ? svc.documentType : usual(previous.preferredDocumentType, previous.jobType);
    if (was !== want) return {};
    const cycle = Number(cycleMonths) || 0;
    if (svc && svc.remindMonths && cycle > 0 && cycle < svc.remindMonths - 1 && S.defaultIdFor) {
      const plain = S.get(S.defaultIdFor(want));
      if (plain && plain.id !== previous.serviceId) return { serviceId: plain.id, serviceName: plain.name };
    }
    return { serviceId: previous.serviceId, serviceName: (svc && svc.name) || previous.serviceName || '' };
  },

  // v211: what the visit after `previous` is booked as, and for how long.
  // The same service keeps the last visit's length (v207). A different
  // service takes its own usual length: a retic refill (90 min) is followed
  // by a Monitoring Station Inspection, which is 60, not the refill's 90.
  // serviceId: a service asked for (Follow-ups, from a service reminder).
  async nextVisitPlan(previous, serviceId) {
    const S = window.Services;
    const asked = serviceId && S && S.get ? S.get(serviceId) : null;
    const nextDoc = asked ? asked.documentType : await this.nextVisitDocumentType(previous);
    const service = asked
      ? { serviceId: asked.id, serviceName: asked.name }
      : this.nextVisitService(previous, nextDoc, this.visitCycleMonths(previous));
    const nextSvc = service.serviceId && S && S.get ? S.get(service.serviceId) : null;
    const changed = !!(nextSvc && nextSvc.id !== previous.serviceId);
    const lengthMins = (asked && asked.lengthMins)
      || (changed && nextSvc.lengthMins)
      || previous.scheduledDurationMins || 0;
    return { asked, nextDoc, service, nextSvc, lengthMins };
  },

  // How many months apart this property's visits are: its plan, else its
  // report's interval, else the gap between the visit and its next due date.
  visitCycleMonths(job) {
    if (!job) return 0;
    if (Number(job.recurrenceMonths) > 0) return Number(job.recurrenceMonths);
    if (Number(job.reinspectionIntervalMonths) > 0) return Number(job.reinspectionIntervalMonths);
    const from = job.inspectionEndedAt || job.scheduledAt || job.createdAt || 0;
    if (job.nextDueAt && from && job.nextDueAt > from) return Math.round((job.nextDueAt - from) / (30.44 * 86400000));
    return 0;
  },

  // v210 review: whether a job made from this one starts with messages off.
  // A client who asked not to get messages is not asked again on the next
  // visit. One muted only because the customer was offboarded is left to
  // "bring back", which turns on only what offboarding turned off.
  carriesOptOut(job) {
    return !!(job && job.commsOptOut && !(job.followUp && job.followUp.mutedByOffboard));
  },

  // opts.serviceId (v210 review): book this service rather than the next
  // visit's usual one, as Follow-ups does from a service's client reminder
  // (the refill the reminder was about, not the station check in between).
  async raiseNextVisit(previousId, { scheduledAt = null, scheduledDurationMins = null, serviceId = '' } = {}) {
    const previous = await this.getJob(previousId);
    if (!previous) return null;
    // The customer's CURRENT phone and email (v164), not the ones typed on
    // the old job: the office-admin test changed a number in Clients and the
    // next visit (and its booking email) would still have used the old one.
    let client = null;
    try { client = previous.clientId ? await this.getClient(previous.clientId) : null; } catch (e) { client = null; }
    const plan = await this.nextVisitPlan(previous, serviceId);
    const asked = plan.asked;
    const nextDoc = plan.nextDoc;
    const next = await this.addJob({
      name: previous.name,
      address: previous.address,
      addressLat: previous.addressLat,
      addressLng: previous.addressLng,
      notes: previous.notes,
      clientPhone: (client && client.phone) || previous.clientPhone,
      clientEmail: (client && client.email) || previous.clientEmail,
      clientId: previous.clientId || null,
      jobType: asked ? asked.jobType : previous.jobType,
      // v207 (Formitize comparison): the same kind of visit, booked for as
      // long as the last one, unless the booking said otherwise.
      preferredDocumentType: nextDoc,
      recurringFromId: previous.id,
      scheduledAt: scheduledAt || null,
      commsOptOut: this.carriesOptOut(previous),
      ...plan.service,
    });
    const extra = {};
    const mins = scheduledDurationMins || plan.lengthMins;
    if (mins) extra.scheduledDurationMins = mins;
    if (previous.recurrenceMonths) extra.recurrenceMonths = previous.recurrenceMonths;
    if (previous.assignedTo) extra.assignedTo = previous.assignedTo;
    if (Object.keys(extra).length) await this.updateJob(next.id, extra);
    await this.updateJob(previous.id, { nextDueAt: null });
    return this.getJob(next.id);
  },

  async ensureNextOccurrence(job) {
    if (!job || !job.recurrenceMonths) return null;

    // A SAFETY NET, not a replacement. When a report is finalized normally it
    // sets next_due_at, the property shows in the backlog, and the existing
    // rebook flow handles it — that all still works untouched, and this does
    // nothing. This only fires for the case that used to lose a client
    // entirely: a visit that completed without paperwork, so no due date was
    // ever set and nothing anywhere remembered the property existed.
    if (job.nextDueAt) return null;

    // Already raised. Matching on lineage rather than a flag means a series
    // cannot double up even if two devices complete the same job offline
    // and sync later.
    const all = await this.getJobs();
    const existing = all.find((j) => j.recurringFromId === job.id);
    if (existing) return existing;

    const from = job.inspectionEndedAt || job.scheduledAt || Date.now();
    // v207 review: the same day of the month, or that month's last day when
    // it has fewer, as the report's due date does (report.js
    // computeNextDueAt): 31 August + 6 months is 28 February, not 3 March.
    const base = new Date(from);
    const due = new Date(base.getFullYear(), base.getMonth() + Number(job.recurrenceMonths), 1,
      base.getHours(), base.getMinutes(), base.getSeconds(), base.getMilliseconds());
    const lastDay = new Date(due.getFullYear(), due.getMonth() + 1, 0).getDate();
    due.setDate(Math.min(base.getDate(), lastDay));

    const nextDoc = await this.nextVisitDocumentType(job);
    const svcNext = this.nextVisitService(job, nextDoc, job.recurrenceMonths);
    // v211: a different service is booked for its own usual length.
    const S = window.Services;
    const nextSvc = svcNext.serviceId && svcNext.serviceId !== job.serviceId && S && S.get ? S.get(svcNext.serviceId) : null;
    const next = await this.addJob({
      name: job.name,
      address: job.address,
      addressLat: job.addressLat,
      addressLng: job.addressLng,
      notes: job.notes,
      clientPhone: job.clientPhone,
      clientEmail: job.clientEmail,
      jobType: job.jobType,
      // v207 (Formitize comparison): the same kind of visit, for as long.
      preferredDocumentType: nextDoc,
      scheduledDurationMins: nextSvc && nextSvc.lengthMins ? nextSvc.lengthMins
        : (typeof job.scheduledDurationMins === 'number' ? job.scheduledDurationMins : undefined),
      recurringFromId: job.id,
      // The plan travels with the series, or it would last exactly one hop.
      recurrenceMonths: job.recurrenceMonths,
      commsOptOut: this.carriesOptOut(job),
      // v210: and so does the service, for the same kind of visit.
      ...svcNext,
    });

    // Due, not booked. The visit is committed; which morning it happens on
    // is a decision for the week it falls in, so it lands in the backlog
    // rather than inventing a booking a year out that nobody agreed to.
    // Returning addJob's snapshot would hand back a job whose nextDueAt is
    // still null, because it was set by the update below.
    await this.updateJob(next.id, {
      nextDueAt: due.getTime(),
      assignedTo: job.assignedTo || '',
    });
    return this.getJob(next.id);
  },

  // Repairs any series that stopped. Cheap enough to run on load: it only
  // acts on completed jobs that carry a plan and have no successor, which in
  // a healthy database is none of them.
  async catchUpRecurringPlans() {
    const all = await this.getJobs();
    const raised = [];
    for (const job of all) {
      if (job.status !== 'completed' || !job.recurrenceMonths) continue;
      if (all.some((j) => j.recurringFromId === job.id)) continue;
      const next = await this.ensureNextOccurrence(job);
      if (next) raised.push(next);
    }
    return raised;
  },

  // Low-level put used only by the sync layer to write a record pulled from
  // the cloud without re-stamping updatedAt or triggering another push.
  async putJobRaw(job) {
    const store = await tx('jobs', 'readwrite');
    await reqToPromise(store.put(job));
    return job;
  },

  async getJobs() {
    const store = await tx('jobs', 'readonly');
    const jobs = (await reqToPromise(store.getAll())).filter((j) => !pendingDelete('job', j.id));
    return jobs.sort((a, b) => b.createdAt - a.createdAt);
  },

  // ---------- Client history ----------
  // There is no `clients` table — a customer's contact details live on each
  // job record, same as they always have. Building a real client entity
  // means migrating every existing job for a business already using this
  // app daily, which is a much bigger and riskier change than "tell the
  // technician this is a repeat customer." This gets the actual value —
  // recognising a returning client — by matching on the data that already
  // exists, with nothing to migrate and nothing that can go wrong with old
  // records.
  //
  // Phone numbers get typed as "0412 345 678", "0412-345-678", "(04) 1234
  // 5678" — digits-only comparison is the only reliable match. Email is
  // compared case-insensitively, since "Jane@x.com" and "jane@x.com" are
  // the same inbox.
  // "+61 412 345 678" and "0412 345 678" are one number too (v157): the
  // country code is swapped for the 0 it replaces, or a client who wrote it
  // the international way once became two people.
  _normalizePhone(phone) {
    const d = String(phone || '').replace(/\D/g, '');
    return /^61\d{9}$/.test(d) ? '0' + d.slice(2) : d;
  },
  _normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
  },

  // Whether this device holds any work at all (v160). Used before letting a
  // different account sign in here: see Sync's device owner.
  async hasAnyLocalData() {
    for (const name of ['jobs', 'reports', 'captures', 'clients', 'leads', 'invoices', 'swms', 'sops', 'referrals', 'sectionDrafts']) {
      try {
        const store = await tx(name, 'readonly');
        if ((await reqToPromise(store.count())) > 0) return true;
      } catch (e) { /* a store an older device never made is an empty one */ }
    }
    return false;
  },

  // The emails this device's jobs were made by or given to (v160): who the
  // work here belongs to, for a device that has not recorded an owner yet.
  async localJobEmails() {
    const out = new Set();
    for (const j of await this.getJobs().catch(() => [])) {
      for (const e of [j.assignedTo, j.createdBy]) if (e && String(e).includes('@')) out.add(String(e).toLowerCase());
    }
    return out;
  },

  // Returns past jobs for the same client, newest first, excluding the job
  // being looked up from (a job matches itself trivially otherwise). A
  // client is the same person if EITHER their phone or their email matches
  // — a returning customer often gives a different phone (new number, a
  // partner booking this time) but keeps the same email, or vice versa.
  async findClientHistory({ phone, email, excludeJobId } = {}) {
    const normPhone = this._normalizePhone(phone);
    const normEmail = this._normalizeEmail(email);
    if (!normPhone && !normEmail) return [];
    const all = await this.getJobs();
    return all.filter((j) => {
      if (j.id === excludeJobId) return false;
      const phoneMatch = normPhone && this._normalizePhone(j.clientPhone) === normPhone;
      const emailMatch = normEmail && this._normalizeEmail(j.clientEmail) === normEmail;
      return phoneMatch || emailMatch;
    });
  },

  async getJob(id) {
    if (!hasKey(id)) return undefined; // an undefined key makes IndexedDB throw; there is simply no such job
    const store = await tx('jobs', 'readonly');
    const job = await reqToPromise(store.get(id));
    return pendingDelete('job', id) ? undefined : job;
  },

  async updateJob(id, changes) {
    if (!hasKey(id)) return null;
    const store = await tx('jobs', 'readwrite');
    const existing = await reqToPromise(store.get(id));
    if (!existing) return null;
    const updated = { ...existing, ...changes, updatedAt: Date.now() };
    await reqToPromise(store.put(updated));
    if (window.Sync) window.Sync.pushJob(updated);
    return updated;
  },

  // A tap-to-book flow only ever checks the hour the technician tapped — if
  // that hour is free but the chosen duration runs into the hour after,
  // nothing catches it, because nothing else in the app looks at durations
  // together. Same gap in the auto-rebook flow: a recurring inspection is
  // booked straight onto its due date with no visibility into what else that
  // day already holds. This is the one place that check lives, so every
  // booking path — the day grid, the backlog's one-tap book, the AI
  // scheduling assistant, and auto-rebook — asks the same question the same
  // way instead of five different half-checks drifting apart over time.
  async getOverlappingJobs(scheduledAt, durationMins, excludeJobId) {
    if (!scheduledAt) return [];
    const start = scheduledAt;
    const end = scheduledAt + (durationMins || 60) * 60000;
    const all = await this.getJobs();
    return all.filter((j) => {
      if (j.id === excludeJobId || !j.scheduledAt) return false;
      const jStart = j.scheduledAt;
      const jEnd = jStart + (j.scheduledDurationMins || 60) * 60000;
      return start < jEnd && jStart < end;
    });
  },

  async deleteJob(id) {
    // Before anything else, and loud rather than quiet: a caller that arrives
    // here without a job is a bug, and carrying on is how every photo went.
    if (!hasKey(id)) throw new Error('deleteJob needs a job id — refusing to guess which job is meant.');
    const captures = await this.getCaptures(id);
    const cstore = await tx('captures', 'readwrite');
    await Promise.all(captures.map((c) => reqToPromise(cstore.delete(c.id))));

    const invoices = await this.getInvoicesForJob(id);
    // v218 (B23): their numbers are never handed out again on this device.
    if (window.Invoicing && window.Invoicing.retireNumbers) window.Invoicing.retireNumbers(invoices.map((i) => i.number));
    const istore = await tx('invoices', 'readwrite');
    await Promise.all(invoices.map((i) => reqToPromise(istore.delete(i.id))));

    const rstore = await tx('reports', 'readwrite');
    await reqToPromise(rstore.delete(id)).catch(() => {});

    await this.deleteAllSectionDraftsForJob(id).catch(() => {});

    // A tombstone for the job AND for everything that went with it. The
    // cloud cascades children off the job row, but other devices hold their
    // own copies and would otherwise push the orphans straight back.
    // v224: the photo and invoice markers name their job, so a delete the
    // server refuses can forget them with the job's (sync.js
    // restoreRefusedJobDelete) and the next sync brings everything back.
    await this.recordDeletion('jobs', id);
    await this.recordDeletion('reports', id);
    for (const c of captures) await this.recordDeletion('captures', c.id, { jobId: id });
    for (const i of invoices) await this.recordDeletion('invoices', i.id, { jobId: id });

    const jstore = await tx('jobs', 'readwrite');
    await reqToPromise(jstore.delete(id));

    // v224: the photo files are not touched here any more. The server is
    // asked first, and they are removed from storage only once it has
    // deleted the job (Sync.deleteJobRemote): before, they went at once, and
    // a job the server kept (its report signed and sent on another phone)
    // lost its photos.
    if (window.Sync) window.Sync.deleteJobRemote(id);
  },

  // ---------- Photo / voice captures ----------
  async addCapture({ jobId, zone, type, photoBlob, audioBlob }) {
    await this.assertJobAlive(jobId);
    const store = await tx('captures', 'readwrite');
    const now = Date.now();
    const capture = {
      id: uid(),
      jobId,
      zone: zone || '',
      type,
      photoBlob: photoBlob || null,
      audioBlob: audioBlob || null,
      createdAt: now,
      // updatedAt drives last-write-wins in sync.js, same as jobs/reports.
      updatedAt: now,
    };
    await reqToPromise(store.add(capture));
    if (window.Sync) window.Sync.pushCapture(capture);
    capturesChanged();
    return capture;
  },

  async updateCapture(id, changes) {
    const store = await tx('captures', 'readwrite');
    const existing = await reqToPromise(store.get(id));
    if (!existing) return null;
    const updated = { ...existing, ...changes, updatedAt: Date.now() };
    await reqToPromise(store.put(updated));
    if (window.Sync) window.Sync.pushCapture(updated);
    capturesChanged();
    return updated;
  },

  // Low-level put used only by the sync layer — never re-triggers a push.
  async putCaptureRaw(capture) {
    const store = await tx('captures', 'readwrite');
    await reqToPromise(store.put(capture));
    capturesChanged();
    return capture;
  },

  async getAllCaptures() {
    const store = await tx('captures', 'readonly');
    return reqToPromise(store.getAll());
  },

  // v219: the server's answer is listened for. A delete the server refuses
  // (a technician's report signed on another phone, or a server without
  // migration 068) used to leave the photo gone from this phone and still on
  // the server, until a sync quietly brought it back. Now the photo is put
  // back here at once, its marker forgotten, and 'scope:photo-delete-refused'
  // tells the screen to say so. Not awaited by the caller's delete: resolves
  // { remote } where remote is a promise of Sync's { status }.
  // `opts` (v219 review): { reportEntries } where the photo sat in the
  // report (ReportUI.captureReportEntries), kept with the marker so a delete
  // the server refuses later (sent when there was signal again) puts it back
  // in the report too; { quiet } (read when the answer comes) when the
  // caller says the refusal itself.
  async deleteCapture(id, opts) {
    const o = opts || {};
    const readStore = await tx('captures', 'readonly');
    const before = await reqToPromise(readStore.get(id)).catch(() => null);
    const store = await tx('captures', 'readwrite');
    await reqToPromise(store.delete(id));
    await this.recordDeletion('captures', id, { jobId: before ? before.jobId : null, reportEntries: o.reportEntries });
    capturesChanged();
    if (!window.Sync || typeof window.Sync.deleteCaptureRemote !== 'function') return { remote: Promise.resolve({ status: 'local' }) };
    const remote = Promise.resolve()
      .then(() => window.Sync.deleteCaptureRemote(id, { jobId: before ? before.jobId : null }))
      .then(async (r) => {
        if (r && r.status === 'refused') await this.undoRefusedCaptureDelete(id, before, { quiet: !!o.quiet });
        return r || { status: 'unknown' };
      })
      .catch((e) => ({ status: 'unknown', error: e }));
    return { remote };
  },

  // v219: the server kept a photo this phone deleted. Back it comes, with
  // its bytes when this phone still had them (otherwise the next sync
  // downloads it), and the screen is told (unless opts.quiet: the caller
  // says it). v219 review: if it had already come out of the report here,
  // it goes back in (the marker kept where it was), before any sync can
  // merge the photo-less report into one signed elsewhere.
  async undoRefusedCaptureDelete(id, before, opts) {
    const o = opts || {};
    const marker = await this.getDeletionRecord('captures', id).catch(() => null);
    await this.forgetDeletion('captures', id).catch(() => {});
    if (before) await this.putCaptureRaw(before);
    const jobId = (before && before.jobId) || (marker && marker.jobId) || null;
    const entries = marker && Array.isArray(marker.reportEntries) ? marker.reportEntries : [];
    if (jobId && entries.length && window.ReportUI && typeof window.ReportUI.restoreCaptureToReport === 'function') {
      try { await window.ReportUI.restoreCaptureToReport(jobId, id, entries, marker.deletedAt); } catch (e) {
        console.warn('[db] could not put a photo back in its report:', e.message || e);
      }
    }
    if (o.quiet) return { id, jobId, restored: !!before };
    try {
      window.dispatchEvent(new CustomEvent('scope:photo-delete-refused', { detail: { id, jobId, restored: !!before } }));
    } catch (e) { /* nothing on screen to tell */ }
    return { id, jobId, restored: !!before };
  },

  async getCaptures(jobId) {
    if (!hasKey(jobId)) return []; // see hasKey: undefined would return every photo
    const store = await tx('captures', 'readonly');
    const idx = store.index('jobId');
    const all = (await reqToPromise(idx.getAll(jobId))).filter((c) => !pendingDelete('capture', c.id));
    return all.sort((a, b) => a.createdAt - b.createdAt);
  },

  async getCaptureCount(jobId) {
    return (await this.getCaptureCounts([jobId])).get(jobId) || 0;
  },
  // v250 (audit OPS-2): counted by the index, without loading a photo, all in
  // one go. A photo whose delete is waiting on its Undo is not counted, as in
  // getCaptures.
  async getCaptureCounts(jobIds) {
    const ids = Array.from(new Set((jobIds || []).filter(hasKey)));
    const out = new Map();
    if (!ids.length) return out;
    const index = (await tx('captures', 'readonly')).index('jobId');
    await Promise.all(ids.map(async (id) => {
      const keys = await reqToPromise(index.getAllKeys(id));
      out.set(id, keys.filter((k) => !pendingDelete('capture', k)).length);
    }));
    return out;
  },

  // ---------- Reports ----------
  async getReport(jobId) {
    if (!hasKey(jobId)) return undefined;
    const store = await tx('reports', 'readonly');
    return reqToPromise(store.get(jobId));
  },

  // Writes that belong to a job refuse to run once that job has been deleted.
  // Without this, an autosave, a late camera frame, or a stale open screen
  // recreates a report/invoice/photo for a job that no longer exists, and sync
  // then pushes the orphan to a server that has no job for it, every time.
  // What to tell the technician when a save to this phone fails. Plain words, says
  // whether anything was kept, and what to do next. Unit-tested.
  // v246 (audit PROD-5): every save this phone refused is also put on the
  // problem log (kind "save"), so it reaches the server and support can see
  // it. Not a deleted job's: that refusal is the rule working.
  describeSaveFailure(err, what) {
    const label = what || 'That';
    if (err && err.code === 'JOB_DELETED') return err.message;
    try { if (window.ErrorLog) window.ErrorLog.note(err, `save on this phone: ${label}`, 'save'); } catch (e) { /* the words still come */ }
    const name = err && err.name;
    const text = String((err && err.message) || err || '');
    if (name === 'QuotaExceededError' || /quota/i.test(text)) {
      return `${label} was NOT saved. This phone is out of storage. Free up some space, then take it again.`;
    }
    return `${label} was NOT saved (${text || 'unknown problem'}). Please try again.`;
  },

  async assertJobAlive(jobId) {
    if (hasKey(jobId) && await this.isDeleted('jobs', jobId)) {
      const err = new Error('This job was deleted, so that change was not saved.');
      err.code = 'JOB_DELETED';
      throw err;
    }
  },

  async saveReport(report) {
    if (!hasKey(report && report.jobId)) throw new Error('A report needs a job id to be saved against.');
    await this.assertJobAlive(report && report.jobId);
    let toSave = { ...report, updatedAt: Date.now() };
    // v218 review (R7): the demo's subcontractor view shares this device's
    // demo data with the business view, and is shown the report with the
    // client's email blanked (report.js loadOrCreateReport). A save there
    // keeps the email and its history lines as stored, the way the server
    // does for a real subcontractor (sync.js subPushRow), so looking in the
    // subcontractor view never blanks the business view's copy.
    if (window.IS_DEMO && window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub()) {
      const stored = await this.getReport(report.jobId).catch(() => null);
      if (stored) toSave = keepHiddenFromSub(toSave, stored);
    }
    const store = await tx('reports', 'readwrite');
    await reqToPromise(store.put(toSave));
    if (window.Sync) window.Sync.pushReport(toSave);
    // v225: a signed report saved here may need a fresh copy on the client
    // portal (report.js portalCopySoon). Sync's own writes (putReportRaw)
    // do not say this: the device that made the change makes the copy.
    try {
      window.dispatchEvent(new CustomEvent('scope:report-saved', { detail: { jobId: toSave.jobId, finalized: !!toSave.finalizedAt } }));
    } catch (e) { /* nothing listening */ }
    return toSave;
  },

  // Low-level put used only by the sync layer.
  async putReportRaw(report) {
    const store = await tx('reports', 'readwrite');
    await reqToPromise(store.put(report));
    return report;
  },

  async deleteReport(jobId) {
    const store = await tx('reports', 'readwrite');
    await reqToPromise(store.delete(jobId));
    await this.recordDeletion('reports', jobId);
  },

  // ---------- Invoices ----------
  // opts.autosave (v209 review): the invoice screen's timed save while
  // someone is still typing. Kept and synced as ever; the Square copy waits
  // for a real save (Save, Back, Email) rather than being made afresh every
  // twenty seconds.
  async saveInvoice(invoice, opts) {
    await this.assertJobAlive(invoice && invoice.jobId);
    let before = null;
    try { before = invoice && hasKey(invoice.id) ? await this.getInvoice(invoice.id) : null; } catch (e) { before = null; }
    const toSave = { ...invoice, updatedAt: Date.now() };
    // A number, once given, is never taken away (v209). A draft made with no
    // signal gets its number later (Invoicing.numberInvoice), while the
    // invoice screen may still hold the copy it opened without one; saving
    // that copy must not blank the number.
    if (!toSave.number && before && before.number) toSave.number = before.number;
    // The Square copy (v209 part B) is the server's to write, and arrives on
    // the stored record (sync, or square.js after a copy) while the invoice
    // screen may hold an older copy of the invoice. Saving that copy keeps
    // what is stored; and once Square has taken the money, paid stays paid.
    if (before) {
      const fields = (window.SyncInvoices && window.SyncInvoices.SQUARE_FIELDS) || [];
      for (const key of fields) if (Object.prototype.hasOwnProperty.call(before, key)) toSave[key] = before[key];
      if (String(before.squareStatus || '').toUpperCase() === 'PAID' && before.paidAt && !toSave.paidAt) {
        toSave.paidAt = before.paidAt;
        toSave.paidMethod = before.paidMethod || '';
      }
      // Paid or not is changed on purpose, never by an old copy (v211,
      // button-mash H5): a copy older than the stored one (a screen left
      // open, a list read before a wait) keeps the stored paid, unless the
      // caller says paid was changed (the invoice screen's paid / not paid
      // buttons pass opts.paidChanged).
      const older = (Number(invoice.updatedAt) || 0) < (Number(before.updatedAt) || 0);
      if (older && !(opts && opts.paidChanged)
        && ((before.paidAt || null) !== (toSave.paidAt || null) || (before.paidMethod || '') !== (toSave.paidMethod || ''))) {
        toSave.paidAt = before.paidAt || null;
        toSave.paidMethod = before.paidMethod || '';
      }
    }
    // v218 (B02): the notes of changes made after it was sent are never
    // lost to an older copy (a screen left open, another device's save).
    if (before && (Array.isArray(before.sentChanges) || Array.isArray(toSave.sentChanges)) && window.Invoicing && window.Invoicing.mergeSentChanges) {
      toSave.sentChanges = window.Invoicing.mergeSentChanges(before.sentChanges, toSave.sentChanges);
    }
    const store = await tx('invoices', 'readwrite');
    await reqToPromise(store.put(toSave));
    if (window.Sync && typeof window.Sync.pushInvoice === 'function') window.Sync.pushInvoice(toSave);
    // For what happens to an invoice beyond this device (the Square copy,
    // v209 part B): every save, with what it was before.
    try { document.dispatchEvent(new CustomEvent('scope-invoice-saved', { detail: { invoice: toSave, before, autosave: !!(opts && opts.autosave) } })); } catch (e) { /* nothing listening */ }
    return toSave;
  },

  // Low-level put used only by the sync layer — never re-triggers a push.
  async putInvoiceRaw(invoice) {
    const store = await tx('invoices', 'readwrite');
    await reqToPromise(store.put(invoice));
    return invoice;
  },

  async getInvoice(id) {
    const store = await tx('invoices', 'readonly');
    return reqToPromise(store.get(id));
  },

  async getInvoicesForJob(jobId) {
    if (!hasKey(jobId)) return []; // see hasKey: undefined would return every invoice
    const store = await tx('invoices', 'readonly');
    const idx = store.index('jobId');
    const all = await reqToPromise(idx.getAll(jobId));
    return all.sort((a, b) => b.createdAt - a.createdAt);
  },

  async getAllInvoices() {
    const store = await tx('invoices', 'readonly');
    const all = await reqToPromise(store.getAll());
    return all.sort((a, b) => b.createdAt - a.createdAt);
  },

  async deleteInvoice(id) {
    // v218 (B23): its number is never handed out again on this device.
    try {
      const gone = hasKey(id) ? await this.getInvoice(id) : null;
      if (gone && gone.number && window.Invoicing && window.Invoicing.retireNumbers) window.Invoicing.retireNumbers([gone.number]);
    } catch (e) { /* deleted all the same */ }
    const store = await tx('invoices', 'readwrite');
    await reqToPromise(store.delete(id));
    await this.recordDeletion('invoices', id);
    if (window.Sync) window.Sync.deleteInvoiceRemote(id);
  },

  // v251 (audit OPS-3): job id -> updatedAt, one report in memory at a time.
  async getReportStamps() {
    const store = await tx('reports', 'readonly');
    return new Promise((resolve, reject) => {
      const out = new Map();
      const req = store.openCursor();
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const c = req.result;
        if (!c) { resolve(out); return; }
        out.set(c.value.jobId, c.value.updatedAt);
        c.continue();
      };
    });
  },

  async getAllReports() {
    const store = await tx('reports', 'readonly');
    const all = await reqToPromise(store.getAll());
    return all.sort((a, b) => (b.finalizedAt || b.updatedAt || 0) - (a.finalizedAt || a.updatedAt || 0));
  },

  // ---------- Clients ----------
  async addClient({ name, phone, email, address, notes, sites }) {
    const store = await tx('clients', 'readwrite');
    const now = Date.now();
    const record = {
      id: uid(),
      name: name || '',
      phone: phone || '',
      email: email || '',
      // The billing or postal address, which is NOT where the work happens.
      // A strata manager in the city has properties all over Macarthur.
      address: address || '',
      notes: notes || '',
      // v227 (072): the other places this client has work done, as
      // window.Clients keeps them (addSite / cleanSites). Starts empty.
      sites: window.Clients && Array.isArray(sites) ? window.Clients.cleanSites(sites) : [],
      createdAt: now,
      updatedAt: now,
    };
    await reqToPromise(store.put(record));
    if (window.Sync) window.Sync.pushClient(record);
    return record;
  },

  async saveClient(client) {
    const store = await tx('clients', 'readwrite');
    const toSave = { ...client, updatedAt: Date.now() };
    await reqToPromise(store.put(toSave));
    if (window.Sync) window.Sync.pushClient(toSave);
    return toSave;
  },

  // Low-level put used only by the sync layer — never re-triggers a push.
  async putClientRaw(client) {
    const store = await tx('clients', 'readwrite');
    await reqToPromise(store.put(client));
    return client;
  },

  async getClient(id) {
    if (!id) return undefined;
    const store = await tx('clients', 'readonly');
    const client = await reqToPromise(store.get(id));
    return pendingDelete('client', id) ? undefined : client;
  },

  async getClients() {
    const store = await tx('clients', 'readonly');
    const all = (await reqToPromise(store.getAll())).filter((c) => !pendingDelete('client', c.id));
    return all.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  },

  // Deleting a client does NOT delete their work, and the jobs keep their own
  // copy of who it was for — they simply stop pointing at a record that has
  // gone. Mirrors ON DELETE SET NULL in migration 029.
  async deleteClient(id) {
    const store = await tx('clients', 'readwrite');
    await reqToPromise(store.delete(id));
    const jobs = await this.getJobs();
    for (const job of jobs) {
      if (job.clientId === id) await this.updateJob(job.id, { clientId: null });
    }
    await this.recordDeletion('clients', id);
    if (window.Sync) window.Sync.deleteClientRemote(id);
  },

  // v214: many clients at once (the contact import, contacts-import-ui.js).
  // One transaction per call, so a batch is saved whole or not at all, then
  // handed to sync as one request instead of one per client. Returns the
  // saved records and `pushed`, the promise of the cloud copy (the import
  // waits for it, so its progress is honest and it never floods the line).
  // v214 review: { push: false } saves on this device only (the import's
  // fills go up as those fields alone, Sync.pushClientFills).
  async saveClientsBatch(clients, opts) {
    const list = (clients || []).filter((c) => c && c.id);
    if (!list.length) return { saved: [], pushed: Promise.resolve({ ok: true, none: true }) };
    const store = await tx('clients', 'readwrite');
    const now = Date.now();
    const saved = list.map((c) => ({ ...c, updatedAt: Math.max(now, Number(c.updatedAt) || 0) }));
    await new Promise((resolve, reject) => {
      const t = store.transaction;
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('The clients were not saved.'));
      for (const c of saved) store.put(c);
    });
    let pushed = Promise.resolve({ ok: false, offline: true });
    const S = window.Sync;
    if (opts && opts.push === false) return { saved, pushed: Promise.resolve({ ok: true, none: true }) };
    if (S && typeof S.pushClients === 'function') pushed = Promise.resolve(S.pushClients(saved)).catch((e) => ({ ok: false, error: e }));
    else if (S && typeof S.pushClient === 'function') pushed = Promise.all(saved.map((c) => S.pushClient(c))).then(() => ({ ok: true }));
    return { saved, pushed };
  },

  // v242: many jobs at once (the calendar import, calendar-import-ui.js),
  // made whole by the caller in the shape addJob makes. One transaction per
  // call, then each handed to sync as a job typed by hand is (pushJob).
  // Returns the saved jobs and `pushed`, the promise of the cloud copies.
  // Nothing here sends anything to anyone.
  async saveJobsBatch(jobs) {
    const list = (jobs || []).filter((j) => j && j.id);
    if (!list.length) return { saved: [], pushed: Promise.resolve({ ok: true, none: true }) };
    const store = await tx('jobs', 'readwrite');
    await new Promise((resolve, reject) => {
      const t = store.transaction;
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('The jobs were not saved.'));
      for (const j of list) store.put(j);
    });
    const S = window.Sync;
    const pushed = S && typeof S.pushJob === 'function'
      ? Promise.all(list.map((j) => Promise.resolve(S.pushJob(j)).catch(() => null))).then(() => ({ ok: true }))
      : Promise.resolve({ ok: false, offline: true });
    return { saved: list, pushed };
  },

  // v214: "Undo this import" removes that import's clients that have no
  // jobs, in one go. Each leaves a tombstone, as deleteClient does, so no
  // other device brings it back. v214 review: the server part is the
  // caller's, done FIRST (contacts-import-ui.js undo): only clients already
  // gone from the server are removed here, and the tombstones then go up
  // in batches (Sync.pushTombstones). { remote: true } keeps the old
  // behaviour of handing the ids to sync afterwards.
  async deleteClientsBatch(ids, opts) {
    const list = Array.from(new Set((ids || []).filter(Boolean)));
    if (!list.length) return 0;
    const store = await tx('clients', 'readwrite');
    await new Promise((resolve, reject) => {
      const t = store.transaction;
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('The clients were not removed.'));
      for (const id of list) store.delete(id);
    });
    const gone = new Set(list);
    for (const job of await this.getJobs()) {
      if (job.clientId && gone.has(job.clientId)) await this.updateJob(job.id, { clientId: null });
    }
    const dels = await tx('deletions', 'readwrite');
    const at = Date.now();
    await new Promise((resolve, reject) => {
      const t = dels.transaction;
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      for (const id of list) dels.put({ key: `clients:${id}`, table: 'clients', recordId: id, deletedAt: at, syncedAt: null });
    });
    const S = window.Sync;
    if (opts && opts.remote) {
      if (S && typeof S.deleteClientsRemote === 'function') S.deleteClientsRemote(list);
      else if (S && typeof S.deleteClientRemote === 'function') list.forEach((id) => S.deleteClientRemote(id));
    }
    return list.length;
  },

  // v214 review: a client removed on another device (its tombstone arrived
  // in a sync). The client goes from this device, and its jobs stop
  // pointing at it, as the server's ON DELETE SET NULL did there. Local
  // only: nothing is sent back.
  async deleteClientLocalOnly(id) {
    if (!id) return;
    const store = await tx('clients', 'readwrite');
    await reqToPromise(store.delete(id));
    for (const job of await this.getJobs()) {
      if (job.clientId === id) await this.putJobRaw({ ...job, clientId: null });
    }
  },

  // v214 review: many tombstones marked as told to the server, in one
  // transaction (an undone import's thousands).
  async markDeletionsSynced(keys) {
    const list = (keys || []).filter(Boolean);
    if (!list.length) return;
    const store = await tx('deletions', 'readwrite');
    const at = Date.now();
    await new Promise((resolve, reject) => {
      const t = store.transaction;
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('not marked'));
      for (const key of list) {
        const req = store.get(key);
        req.onsuccess = () => { const row = req.result; if (row) { row.syncedAt = at; store.put(row); } };
      }
    });
  },

  async getJobsForClient(clientId) {
    if (!clientId) return [];
    const all = await this.getJobs();
    return all.filter((j) => j.clientId === clientId)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  },

  // Groups the jobs that already exist into clients, using the same rule the
  // app and migration 029 use: same person if EITHER the digits of the phone
  // match OR the lowercased email matches.
  //
  // Only ever touches jobs whose clientId is still unset, so running it twice
  // creates nothing the second time. Jobs with neither a phone nor an email
  // are left unlinked rather than merged into a guess.
  //
  // v244 fix H2 (mash243 CODE-1, CODE-2): never a job a calendar import
  // brought in (importBatch). The owner already said who each one is for:
  // "Not them" to a possible client, or no new client (the box unticked).
  // Joining it at the next start undid that answer (its emails then went to
  // the other client) and made Undo think somebody had changed the job.
  async backfillClients() {
    const jobs = (await this.getJobs())
      .filter((j) => !j.clientId && !j.importBatch && (j.clientPhone || j.clientEmail))
      // Newest first, so where details changed over the years the client
      // record ends up holding the most recent version of them.
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!jobs.length) return { created: 0, linked: 0 };

    const clients = await this.getClients();
    let created = 0;
    let linked = 0;

    for (const job of jobs) {
      const details = { phone: job.clientPhone, email: job.clientEmail };
      let match = window.Clients ? window.Clients.matchClient(clients, details) : null;
      if (!match) {
        match = await this.addClient({
          name: job.name || '',
          phone: job.clientPhone || '',
          email: job.clientEmail || '',
        });
        clients.push(match);
        created++;
      }
      await this.updateJob(job.id, { clientId: match.id });
      linked++;
    }
    return { created, linked };
  },

  // ---------- Referrals (v11, migration 035) ----------
  // Never deleted: a referral is money owed to somebody, so it is voided with
  // a reason instead (see referrals.js).
  async addReferral({ referrerClientId, referrerName, referredClientId, referredLeadId, referredJobId, referredName, notes }) {
    const store = await tx('referrals', 'readwrite');
    const now = Date.now();
    const record = {
      id: uid(),
      referrerClientId: referrerClientId || null,
      referrerName: referrerName || '',
      referredClientId: referredClientId || null,
      referredLeadId: referredLeadId || null,
      referredJobId: referredJobId || null,
      referredName: referredName || '',
      status: 'pending',
      amountCents: window.Referrals ? (window.Referrals.amountCents ? window.Referrals.amountCents() : window.Referrals.AMOUNT_CENTS) : 5000,
      earnedAt: null,
      earnedInvoiceId: null,
      creditedInvoiceId: null,
      creditedAt: null,
      voidReason: '',
      notes: notes || '',
      createdAt: now,
      updatedAt: now,
    };
    await reqToPromise(store.put(record));
    if (window.Sync && window.Sync.pushReferral) window.Sync.pushReferral(record);
    return record;
  },

  async saveReferral(referral) {
    const store = await tx('referrals', 'readwrite');
    const toSave = { ...referral, updatedAt: Date.now() };
    await reqToPromise(store.put(toSave));
    if (window.Sync && window.Sync.pushReferral) window.Sync.pushReferral(toSave);
    return toSave;
  },

  // Low-level put used only by the sync layer and restore; never pushes.
  async putReferralRaw(referral) {
    const store = await tx('referrals', 'readwrite');
    await reqToPromise(store.put(referral));
    return referral;
  },

  async getReferral(id) {
    if (!hasKey(id)) return undefined;
    const store = await tx('referrals', 'readonly');
    return reqToPromise(store.get(id));
  },

  async getReferrals() {
    const store = await tx('referrals', 'readonly');
    const all = await reqToPromise(store.getAll());
    return all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  },

  // ---------- SOP library (v12, migration 036) ----------
  // Controlled documents: retired, never deleted (see sop-rules.js).
  async saveSop(sop) {
    const store = await tx('sops', 'readwrite');
    const toSave = { ...sop, updatedAt: Date.now() };
    await reqToPromise(store.put(toSave));
    if (window.Sync && window.Sync.pushSop) window.Sync.pushSop(toSave);
    return toSave;
  },

  async putSopRaw(sop) {
    const store = await tx('sops', 'readwrite');
    await reqToPromise(store.put(sop));
    return sop;
  },

  async getSop(id) {
    if (!hasKey(id)) return undefined;
    const store = await tx('sops', 'readonly');
    return reqToPromise(store.get(id));
  },

  async getSops() {
    const store = await tx('sops', 'readonly');
    const all = await reqToPromise(store.getAll());
    return all.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
  },

  // ---------- Leads ----------
  async addLead({ name, phone, email, address, addressLat, addressLng, jobType, source, notes, quotedCents }) {
    const store = await tx('leads', 'readwrite');
    const now = Date.now();
    const record = {
      id: uid(),
      name: name || '',
      phone: phone || '',
      email: email || '',
      address: address || '',
      addressLat: typeof addressLat === 'number' ? addressLat : null,
      addressLng: typeof addressLng === 'number' ? addressLng : null,
      jobType: jobType === 'pest_treatment' ? 'pest_treatment' : 'termite',
      // Where it came from, because knowing which advertising works is the
      // only way to decide whether to keep paying for it.
      source: source || '',
      notes: notes || '',
      stage: 'new',
      // Separate from createdAt so "how long has it sat in THIS stage" is
      // answerable — a lead that arrived last month but was quoted yesterday
      // is not stale.
      stageChangedAt: now,
      lastContactedAt: null,
      lastFollowUpAt: null,
      followUpCount: 0,
      snoozedUntil: null,
      quotedCents: typeof quotedCents === 'number' ? quotedCents : null,
      lostReason: '',
      // Set when the lead is won, so the enquiry is not lost the moment it
      // becomes real work.
      convertedJobId: null,
      createdAt: now,
      updatedAt: now,
    };
    await reqToPromise(store.put(record));
    if (window.Sync) window.Sync.pushLead(record);
    return record;
  },

  async saveLead(lead) {
    const store = await tx('leads', 'readwrite');
    const toSave = { ...lead, updatedAt: Date.now() };
    await reqToPromise(store.put(toSave));
    if (window.Sync) window.Sync.pushLead(toSave);
    return toSave;
  },

  // Low-level put used only by the sync layer — never re-triggers a push.
  async putLeadRaw(lead) {
    const store = await tx('leads', 'readwrite');
    await reqToPromise(store.put(lead));
    return lead;
  },

  async getLead(id) {
    if (!hasKey(id)) return undefined;
    const store = await tx('leads', 'readonly');
    const lead = await reqToPromise(store.get(id));
    return pendingDelete('lead', id) ? undefined : lead;
  },

  async getLeads() {
    const store = await tx('leads', 'readonly');
    const all = (await reqToPromise(store.getAll())).filter((l) => !pendingDelete('lead', l.id));
    return all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  },

  async deleteLead(id) {
    const store = await tx('leads', 'readwrite');
    await reqToPromise(store.delete(id));
    await this.recordDeletion('leads', id);
    if (window.Sync) window.Sync.deleteLeadRemote(id);
  },

  // ---------- Chemical stock (v230, stock.js, migration 074) ----------
  // Every row the store holds, removed ones included: what is on hand is
  // worked out from them (stock.js), so none is ever deleted. A phone that
  // opened an older database has no store yet, which reads as none.
  async getStock() {
    try {
      const store = await tx('stock', 'readonly');
      return await reqToPromise(store.getAll());
    } catch (e) {
      return [];
    }
  },

  // Saved here and sent (sync.js pushStock). The stamp always moves on, so a
  // change made twice in one millisecond still reads as newer.
  async saveStock(record) {
    const store = await tx('stock', 'readwrite');
    const toSave = { ...record, updatedAt: Math.max(Date.now(), (Number(record.updatedAt) || 0) + 1) };
    await reqToPromise(store.put(toSave));
    if (window.Sync && window.Sync.pushStock) window.Sync.pushStock(toSave);
    return toSave;
  },

  // Low-level put used only by the sync layer: never re-triggers a push.
  async putStockRaw(record) {
    const store = await tx('stock', 'readwrite');
    await reqToPromise(store.put(record));
    return record;
  },

  // ---------- Stand-alone quotes (v230, quotes.js, migration 075) ----------
  // Every quote, removed ones included (a removed draft is kept, marked).
  // A phone that opened an older database has no store yet: none.
  async getQuotes() {
    try {
      const store = await tx('quotes', 'readonly');
      return await reqToPromise(store.getAll());
    } catch (e) {
      return [];
    }
  },

  async getQuote(id) {
    if (!hasKey(id)) return null;
    try {
      const store = await tx('quotes', 'readonly');
      return (await reqToPromise(store.get(id))) || null;
    } catch (e) {
      return null;
    }
  },

  // Saved here and sent (sync.js pushQuote). The stamp always moves on.
  async saveQuote(quote) {
    const store = await tx('quotes', 'readwrite');
    const toSave = { ...quote, updatedAt: Math.max(Date.now(), (Number(quote.updatedAt) || 0) + 1) };
    await reqToPromise(store.put(toSave));
    if (window.Sync && window.Sync.pushQuote) window.Sync.pushQuote(toSave);
    try { document.dispatchEvent(new CustomEvent('scope-quotes', { detail: { id: toSave.id } })); } catch (e) { /* not a page */ }
    return toSave;
  },

  // Low-level put used only by the sync layer: never re-triggers a push.
  async putQuoteRaw(quote) {
    const store = await tx('quotes', 'readwrite');
    await reqToPromise(store.put(quote));
    try { document.dispatchEvent(new CustomEvent('scope-quotes', { detail: { id: quote.id, pulled: true } })); } catch (e) { /* not a page */ }
    return quote;
  },

  // ---------- Safe Work Method Statements ----------
  // Its own store, not a document type on a report. `reports` is keyed by
  // jobId, so a job holds exactly one — and a SWMS accompanies the work
  // rather than recording it, so it has to be able to exist alongside an
  // inspection instead of replacing it. See DOCUMENT_TYPES in report.js,
  // which says the same thing from the other end.
  async createSwms({ jobId, title, siteAddress }) {
    const store = await tx('swms', 'readwrite');
    const now = Date.now();
    const record = {
      id: uid(),
      // Nullable on purpose. A SWMS written once for subfloor work and
      // reused across a season is how the document is actually used; tying
      // every one to a single job would make the common case the awkward one.
      jobId: jobId || null,
      title: title || 'Safe Work Method Statement',
      siteAddress: siteAddress || '',
      sections: {},
      signedAt: null,
      reviewDueAt: null,
      schemaVersion: window.SWMS_SCHEMA_VERSION || 1,
      createdAt: now,
      updatedAt: now,
    };
    await reqToPromise(store.put(record));
    if (window.Sync) window.Sync.pushSwms(record);
    return record;
  },

  async saveSwms(swms) {
    const store = await tx('swms', 'readwrite');
    const toSave = { ...swms, updatedAt: Date.now() };
    await reqToPromise(store.put(toSave));
    if (window.Sync) window.Sync.pushSwms(toSave);
    return toSave;
  },

  // Low-level put used only by the sync layer — never re-triggers a push.
  async putSwmsRaw(swms) {
    const store = await tx('swms', 'readwrite');
    await reqToPromise(store.put(swms));
    return swms;
  },

  async getSwms(id) {
    if (!hasKey(id)) return undefined;
    const store = await tx('swms', 'readonly');
    const statement = await reqToPromise(store.get(id));
    return pendingDelete('swms', id) ? undefined : statement;
  },

  async getSwmsForJob(jobId) {
    if (!hasKey(jobId)) return []; // see hasKey
    const store = await tx('swms', 'readonly');
    const idx = store.index('jobId');
    const all = (await reqToPromise(idx.getAll(jobId))).filter((s) => !pendingDelete('swms', s.id));
    return all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  },

  async getAllSwms() {
    const store = await tx('swms', 'readonly');
    const all = (await reqToPromise(store.getAll())).filter((s) => !pendingDelete('swms', s.id));
    return all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  },

  async deleteSwms(id) {
    const store = await tx('swms', 'readwrite');
    await reqToPromise(store.delete(id));
    await this.recordDeletion('swms', id);
    if (window.Sync) window.Sync.deleteSwmsRemote(id);
  },

  // ---------- Self-service backup ----------
  // Jobs, reports (with their full audit trails) and invoices — every record
  // that only lives in Postgres otherwise, so the business is not one
  // Supabase incident from losing them. Deliberately excludes captures:
  // those are photo blobs that would make this megabytes-to-gigabytes and slow to generate on a phone, and they already have their
  // own backup path once media.js syncs them to Supabase Storage. This export
  // is a belt to that path's suspenders, not a replacement for it.
  async exportAllData() {
    // Everything that is text and small. Clients, enquiries and safety statements
    // were added after this was written and were silently left out, so a "backup"
    // restored from it would have had every job and none of the people they were
    // for. Photos are deliberately still not here (see the test beside this).
    const [jobs, reports, invoices, clients, leads, swms, referrals, sops, stock, quotes] = await Promise.all([
      this.getJobs(),
      this.getAllReports(),
      this.getAllInvoices(),
      this.getClients(),
      this.getLeads(),
      this.getAllSwms(),
      this.getReferrals(),
      this.getSops(),
      this.getStock(),
      this.getQuotes(),
    ]);
    return {
      // Which shape of file this is, so whatever reads it later can tell a file
      // written before clients and enquiries existed from one written after.
      format: 3,
      exportedAt: new Date().toISOString(),
      appVersion: window.APP_VERSION || null,
      counts: {
        jobs: jobs.length, reports: reports.length, invoices: invoices.length,
        clients: clients.length, leads: leads.length, swms: swms.length,
        referrals: referrals.length,
        sops: sops.length, stock: stock.length, quotes: quotes.length,
      },
      jobs,
      reports,
      invoices,
      clients,
      leads,
      swms,
      // v121. A file written before has none, which restore reads as none.
      referrals,
      // v122, the SOP library with every approved version and signature.
      sops,
      // v253 (format 3, audit DATA-8): removed ones included, as they are kept.
      stock,
      quotes,
    };
  },

  // ---------- Section drafts ----------
  // Local-only safety net for a section still being edited — see the note at
  // the top of this file. Never synced (window.Sync has no idea this store
  // exists), never audited, and deliberately separate from `reports` so an
  // autosave tick can never be the thing that writes to the document a
  // signed-off report's audit trail is supposed to be watching.
  // `savedAt` (v226 review R1): work put aside keeps the time it was typed.
  async saveSectionDraft(jobId, sectionId, values, savedAt) {
    const store = await tx('sectionDrafts', 'readwrite');
    const at = Number(savedAt) > 0 ? Number(savedAt) : Date.now();
    await reqToPromise(store.put({ id: `${jobId}::${sectionId}`, jobId, sectionId, values, savedAt: at }));
  },

  async getSectionDraft(jobId, sectionId) {
    const store = await tx('sectionDrafts', 'readonly');
    return reqToPromise(store.get(`${jobId}::${sectionId}`));
  },

  async deleteSectionDraft(jobId, sectionId) {
    const store = await tx('sectionDrafts', 'readwrite');
    await reqToPromise(store.delete(`${jobId}::${sectionId}`));
  },

  // Called once a report is finalized or a job is deleted — drafts for
  // sections that no longer have anything to draft toward should not
  // linger in the store forever.
  async deleteAllSectionDraftsForJob(jobId) {
    // getAllKeys(undefined) is every draft for every job: somebody's half-written
    // section, wiped, because a different job was deleted with no id.
    if (!hasKey(jobId)) return;
    const store = await tx('sectionDrafts', 'readwrite');
    const index = store.index('jobId');
    const keys = await reqToPromise(index.getAllKeys(jobId));
    await Promise.all(keys.map((k) => reqToPromise(store.delete(k))));
  },

  // The customer for these details: the existing client with the same phone or
  // email, or a new one (v164). Returns the client, or null when there is
  // nothing to match on. Used when an enquiry becomes a job: Peter Nguyen got
  // a job but never appeared in Clients, so his history had no home.
  async findOrCreateClient({ name, phone, email, address } = {}) {
    if (!phone && !email) return null;
    const existing = window.Clients ? window.Clients.matchClient(await this.getClients(), { phone, email }) : null;
    if (existing) return existing;
    return this.addClient({ name: name || '', phone: phone || '', email: email || '', address: address || '' });
  },

  // Demo only: empties every store, so "Reset demo" really starts again
  // (v164). It used to delete jobs and invoices only, and clients, enquiries
  // and referrals from earlier poking survived every reset.
  async clearDemoData() {
    if (!window.IS_DEMO || DB_NAME !== 'field-inspect-db-demo') throw new Error('clearDemoData is demo-only');
    const db = await openDB();
    const names = Array.from(db.objectStoreNames);
    await new Promise((resolve, reject) => {
      const t = db.transaction(names, 'readwrite');
      noteWrite(names);
      for (const n of names) t.objectStore(n).clear();
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  },

  // v247 (audit PROD-3): closes this page's connection for good, so the
  // database can be deleted (team-leave.js). Only the real app's database
  // is ever deleted that way; this only closes.
  async closeForWipe() {
    closedForWipe = true;
    if (dbPromise) {
      try { (await dbPromise).close(); } catch (e) { /* it never opened */ }
    }
    dbPromise = null;
  },
  // The name of the database this page uses (the demo's and the suite's are
  // their own).
  name: DB_NAME,

  // Test-only: closes the open connection so the test suite can safely
  // delete-and-recreate the isolated test database between runs. Never
  // called from production code paths.
  async __resetConnection() {
    if (dbPromise) {
      const db = await dbPromise;
      db.close();
    }
    dbPromise = null;
  },
};

// `const DB` alone stays out of window's property list (a top-level const/let
// in a classic script doesn't attach to the global object), so code in this
// document sees it fine via lexical scope, but frame.contentWindow.DB from
// outside an iframe would come back undefined without this explicit export.
window.DB = DB;
