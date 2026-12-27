// ===========================================================================
// app.js - the shell: login, job list, one job's screen, photos.
//
// This is the last application script to load (only nav-history.js follows).
// It owns the top-level screens and wires every other module together.
//
// WHERE THINGS ARE (search for the "// ---------- name ----------" banners):
//   Element refs ............ getElementById handles for index.html
//   State ................... current job / filters / selection (module scope)
//   Utils ................... toast, formatting, small helpers
//   Haptic + shutter-sound .. vibration and Web Audio feedback
//   View routing ............ showJobListView / showJobView / hideAllAppViews
//   Auth / sync UI .......... login form, sign-out, sync status text
//   Recurring service plan .. "repeat every N months" on a job
//   Job list ................ filters, search, rendering the list
//   Address autocomplete .... OpenStreetMap Nominatim (AU/NZ only)
//   Gallery / captures ...... the photo grid for the current job
//   Multi-select + bulk ..... select several photos, move / tag / delete
//   Start / Finish Inspection continuous capture with live preview
//   Business details ........ opens business-ui.js
//   Which document .......... inspection vs termite certificate etc.
//   View Report ............. hands over to report.js (window.ReportUI)
//   Capture detail .......... full-screen photo, annotate, play an old voice note
//   Pinch-zoom / pan / swipe  gestures on the detail photo
//   Init .................... boot order; demo-mode shortcut
//
// EXPOSES (window): appToast, toastDurationFor, showJobListView, showJobViewById,
//   showLoginView, renderJobListPublic, hideAllAppViews, refreshJobViewStatus,
//   currentJobForSwms, technicianDisplayName.
// DEPENDS ON: DB, HtmlSafe, Dialog, Sync, Org, ReportUI, InvoiceUI, PhotoPrep,
//   Clients, CommsService, Geo, AI, Scheduler (all optional-guarded).
// STORAGE: IndexedDB via DB.* only (never opens IndexedDB itself).
// NETWORK: Nominatim address lookup (one fetch); everything else goes through
//   sync.js / ai.js / comms.js / email.js.
// SECURITY: untrusted text goes into markup only via HtmlSafe.escape, which is
//   aliased to escapeHtml in this file. Use textContent where possible.
// TESTS: tests/run-tests.js exercises this through the iframe (?test=1).
// KNOWN DEBT: 2,500 lines in one closure; toast/askConfirm/el/pad helpers are
//   duplicated across UI files (the internal audit notes, not published).
// ===========================================================================
(() => {
  'use strict';

  // ---------- Element refs ----------
  const viewLogin = document.getElementById('view-login');
  const viewJobList = document.getElementById('view-joblist');
  const viewJob = document.getElementById('view-job');

  const loginEmailInput = document.getElementById('login-email');
  const loginPasswordInput = document.getElementById('login-password');
  const loginBtn = document.getElementById('login-btn');
  const loginErrorEl = document.getElementById('login-error');

  const syncBar = document.getElementById('sync-bar');
  const syncStatusText = document.getElementById('sync-status-text');
  const syncDetailEl = document.getElementById('sync-detail');
  const syncNowBtn = document.getElementById('sync-now-btn');
  const logoutBtn = document.getElementById('logout-btn');

  const jobForm = document.getElementById('job-form');
  const jobTypePicker = document.getElementById('job-type-picker');
  const jobNameInput = document.getElementById('job-name');
  const jobAddressInput = document.getElementById('job-address');
  const jobAddressSuggestions = document.getElementById('job-address-suggestions');
  const jobPhoneInput = document.getElementById('job-phone');
  const jobEmailInput = document.getElementById('job-email');
  const returningClientPanel = document.getElementById('returning-client-panel');
  const jobNotesInput = document.getElementById('job-notes');
  // v228: speak the New Job notes instead of typing them (voice-typing.js).
  // The box then sits in a small wrapper with the microphone, so anything
  // placed beside the box goes beside the wrapper (jobNotesAnchor).
  if (window.VoiceTyping && jobNotesInput) window.VoiceTyping.attach(jobNotesInput);
  const jobNotesAnchor = () => (jobNotesInput && jobNotesInput.closest('.voice-wrap')) || jobNotesInput;
  const newJobBtn = document.getElementById('new-job-btn');
  const openArchiveBtn = document.getElementById('open-archive-btn');
  const jobFormCancel = document.getElementById('job-form-cancel');
  const jobFormSave = document.getElementById('job-form-save');
  const jobListEl = document.getElementById('job-list');
  const jobEmptyEl = document.getElementById('job-empty');
  const jobSearchInput = document.getElementById('job-search-input');
  const jobStatusFilters = document.getElementById('job-status-filters');
  const jobTechnicianFilters = document.getElementById('job-technician-filters');

  const backBtn = document.getElementById('back-btn');
  const deleteJobBtn = document.getElementById('delete-job-btn');
  const jobTitleEl = document.getElementById('job-title');
  const jobSubtitleEl = document.getElementById('job-subtitle');
  const assignedToBtn = document.getElementById('assigned-to-btn');
  const zoneSuggestions = document.getElementById('zone-suggestions');
  const zoneChipRow = document.getElementById('zone-chip-row');
  const galleryEl = document.getElementById('gallery');
  const galleryEmptyEl = document.getElementById('gallery-empty');
  const galleryCountEl = document.getElementById('gallery-count');
  const gallerySelectToggle = document.getElementById('gallery-select-toggle');

  const selectionBar = document.getElementById('selection-bar');
  const selectionCancelBtn = document.getElementById('selection-cancel-btn');
  const selectionCountEl = document.getElementById('selection-count');
  const selectionZoneBtn = document.getElementById('selection-zone-btn');
  const selectionDeleteBtn = document.getElementById('selection-delete-btn');
  const selectionSaveBtn = document.getElementById('selection-save-btn');

  const bulkZoneModal = document.getElementById('bulk-zone-modal');
  const bulkZoneHint = document.getElementById('bulk-zone-hint');
  const bulkZoneInput = document.getElementById('bulk-zone-input');
  const bulkZoneCancel = document.getElementById('bulk-zone-cancel');
  const bulkZoneSave = document.getElementById('bulk-zone-save');

  const jobStatusBadge = document.getElementById('job-status-badge');
  const inspectionTimerEl = document.getElementById('inspection-timer');
  const startInspectionBtn = document.getElementById('start-inspection-btn');
  const finishInspectionBtn = document.getElementById('finish-inspection-btn');
  const viewReportBtn = document.getElementById('view-report-btn');
  // Newer than some deployed index.html files, so guarded at every use — the
  // same CDN-skew hazard the audit refs carry.
  const docTypeRow = document.getElementById('doc-type-row');
  const inspectionPrompt = document.getElementById('inspection-prompt');
  const viewInvoiceBtn = document.getElementById('view-invoice-btn');


  const inspectionModal = document.getElementById('inspection-modal');
  // v129: the phone's own camera app, through these two file inputs, instead
  // of a viewfinder. The last photo taken shows where the viewfinder was.
  const inspectionCameraInput = document.getElementById('inspection-camera-input');
  const inspectionGalleryInput = document.getElementById('inspection-gallery-input');
  const inspectionGalleryBtn = document.getElementById('inspection-gallery-btn');
  const inspectionLastPhoto = document.getElementById('inspection-last-photo');
  const inspectionStageHint = document.getElementById('inspection-stage-hint');
  const inspectionZonePill = document.getElementById('inspection-zone-pill');
  const inspectionZoneInput = document.getElementById('inspection-zone-input');
  const inspectionChecklistRow = document.getElementById('inspection-checklist-row');
  const inspectionWalkEl = document.getElementById('inspection-walk');
  const inspectionFlashEl = document.getElementById('inspection-flash');
  const inspectionStillBtn = document.getElementById('inspection-still-btn');
  const inspectionFinishBtn = document.getElementById('inspection-finish-btn');


  const detailModal = document.getElementById('detail-modal');
  const detailClose = document.getElementById('detail-close');
  const detailZoneEl = document.getElementById('detail-zone');
  const detailPhoto = document.getElementById('detail-photo');
  const detailAudioWrap = document.getElementById('detail-audio-wrap');
  const detailAudio = document.getElementById('detail-audio');
  const detailApplySuggestedZoneBtn = document.getElementById('detail-apply-suggested-zone');
  const detailSaveBtn = document.getElementById('detail-save-btn');
  const detailDeleteBtn = document.getElementById('detail-delete');
  const detailBody = document.getElementById('detail-body');
  const detailPhotoZoomWrap = document.getElementById('detail-photo-zoom-wrap');
  const detailPrevBtn = document.getElementById('detail-prev');
  const detailNextBtn = document.getElementById('detail-next');

  const toastEl = document.getElementById('toast');

  // ---------- State ----------
  let currentJobId = null;
  let currentCaptures = [];
  const objectUrls = [];

  let facingMode = 'environment';

  let currentDetailCaptureId = null;
  let currentDetailIndex = -1;

  let jobsCache = [];
  let jobSearchQuery = '';
  let jobStatusFilter = 'all';
  let jobTechnicianFilter = 'all';

  let activeZoneFilter = null;
  let selectMode = false;
  const selectedCaptureIds = new Set();


  // Which job has the inspection screen open right now. This is what tells the
  // UI a photo session is live: it drives whether Finish is shown.
  let inspectionActiveJobId = null;
  // The typical-photos checklist for whatever job is currently open in the
  // camera — see photo-checklists.js. inspectionChecklistDone tracks zone
  // labels already covered by a saved capture (not counting Front Elevation,
  // which has its own dedicated prompt), so a re-opened camera picks up
  // where the technician left off instead of forgetting progress.
  let inspectionChecklistItems = [];
  let inspectionChecklistDone = new Set();
  // The step-by-step walk (photo-walk.js) for a checklist that has one; null
  // for the rest, which keep the chips alone.
  let photoWalk = null;

  // v170: with a guided walk the checklist IS the screen. The zone pill, the
  // chip row and the zone box were how a photo was filed before the walk
  // existed. The walk files every photo itself, so they are hidden while it
  // runs (styles.css, .walk-mode), the list gets the full height, and the
  // last photo taken sits beside the Take photo button instead of behind it.
  function setWalkMode(on) {
    if (!inspectionModal) return;
    inspectionModal.classList.toggle('walk-mode', !!on);
    if (!inspectionLastPhoto) return;
    const controls = inspectionStillBtn ? inspectionStillBtn.parentNode : null;
    const stage = inspectionModal.querySelector('.inspection-stage');
    if (on && controls && inspectionLastPhoto.parentNode !== controls) controls.insertBefore(inspectionLastPhoto, inspectionStillBtn);
    if (!on && stage && inspectionLastPhoto.parentNode !== stage) stage.insertBefore(inspectionLastPhoto, stage.firstChild);
  }

  function endPhotoWalk() {
    if (photoWalk) photoWalk.destroy();
    photoWalk = null;
    if (inspectionFinishBtn) inspectionFinishBtn.classList.remove('finish-early');
    frontRetake = false;
    if (inspectionWalkEl) inspectionWalkEl.classList.add('hidden');
    setWalkMode(false);
  }

  function renderInspectionChecklist() {
    // Tick items (the inside rooms) are checks, not shots: no chip.
    const chips = inspectionChecklistItems.filter((item) => !item.hidden && !item.tick);
    if (!chips.length) { hide(inspectionChecklistRow); return; }
    const currentZone = inspectionZoneInput.value.trim();
    inspectionChecklistRow.innerHTML = '';
    for (const item of chips) {
      const chip = document.createElement('button');
      chip.type = 'button';
      const done = inspectionChecklistDone.has(item.label);
      chip.className = 'inspection-checklist-chip' + (done ? ' done' : '') + (currentZone === item.label ? ' active' : '');
      chip.textContent = (done ? '✓ ' : '') + item.label;
      chip.addEventListener('click', () => {
        inspectionZoneInput.value = item.label;
        inspectionZoneInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      inspectionChecklistRow.appendChild(chip);
    }
    show(inspectionChecklistRow);
  }
  let inspectionTimerInterval = null;
  let inspectionStartedAt = 0;
  let loggedInEmail = '';

  // ---------- Utils ----------
  function trackUrl(url) {
    objectUrls.push(url);
    return url;
  }

  function revokeAllUrls() {
    while (objectUrls.length) {
      URL.revokeObjectURL(objectUrls.pop());
    }
  }

  // How long a message stays up, by how much there is to read. A flat 2.2
  // seconds suits "Link copied" and is unreadable for the sentence that explains
  // why two new sections just appeared in a report — about 200 characters,
  // gone before anyone finished the first line, which is how a section arriving
  // "from nowhere" stayed a mystery even though the explanation had been shown.
  // Roughly 55ms a character, floored at the old 2.2s and capped at 9s so a
  // long message cannot sit on the screen over somebody's work.
  const toastMs = (msg) => Math.min(9000, Math.max(2200, String(msg || '').length * 55));
  window.toastDurationFor = toastMs;

  function toast(msg, opts) {
    // A polite live region, so a screen reader reads "Report saved" too
    // (audit, 28 Nov). Set here as well as in index.html, for a device
    // still holding an older cached page. Shown before the text changes:
    // a change inside something hidden is not announced.
    if (!toastEl.hasAttribute('aria-live')) {
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
    }
    toastEl.classList.remove('hidden');
    toastEl.textContent = msg;
    // A tag names the message, so the screen it was about can take it down
    // (hideToast) without matching its words.
    toastEl.dataset.tag = (opts && opts.tag) || '';
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.add('hidden'), toastMs(msg));
  }
  window.appToast = toast;
  window.hideToast = (tag) => {
    if (tag && toastEl.dataset.tag === tag) toastEl.classList.add('hidden');
  };

  // dialog.js replaces the native dialogs, which on an installed iOS
  // home-screen app return instantly with nothing on screen — taking every
  // flow behind one of them (deleting a job, reassigning it) silently
  // nowhere. The native call is kept only as the fallback for dialog.js
  // itself being absent, which a stale cached index.html could cause.
  // Demo and test mode have no session and no server enforcing anything, so
  // they show the whole app — a restriction simulated there would be theatre.
  // Everywhere else this mirrors public.user_roles (migration 016). It is a
  // courtesy, not a lock: the policies in Postgres are what actually stop a
  // technician invoicing or deleting, and they hold whatever this returns.
  // No session means no server enforcing anything, so there is nothing to
  // mirror and the full app shows: demo mode, and any local-only build where
  // Supabase was never configured. Deliberately NOT special-cased on
  // IS_TEST — a flag that forces admin makes the whole rule untestable, and
  // test mode already reaches the same answer honestly by having no Sync.
  function isAdminUser() {
    if (window.IS_DEMO) return true;
    if (!window.Sync || typeof window.Sync.isAdmin !== 'function') return true;
    return window.Sync.isAdmin();
  }

  // A technician may edit their own jobs and unassigned ones; everything else
  // is theirs to read. Matches public.owns_job() in migration 016 — if these
  // two ever disagree, the database wins and the app looks broken, so they
  // are deliberately the same rule written the same way.
  function canEditJob(job) {
    if (isAdminUser()) return true;
    const assigned = (job && job.assignedTo) || '';
    if (!assigned) return true;
    const me = (window.Sync && window.Sync.currentUser && window.Sync.currentUser()) || null;
    return !!me && assigned.toLowerCase() === (me.email || '').toLowerCase();
  }

  // v259 (confused-technician test, 27 Dec 2026): a job that is someone
  // else's, for a person who is known to be someone else. Not when nobody is
  // known to be signed in: that is no reason to stop someone on their own job.
  function isOthersJob(job) {
    const me = (window.Sync && window.Sync.currentUser && window.Sync.currentUser()) || null;
    return !!job && !!(me && me.email) && !isSubUser() && !canEditJob(job);
  }
  const whoseJob = (job) => (window.technicianDisplayName ? window.technicianDisplayName(job.assignedTo) : job.assignedTo);
  // Their own login, when the owner can be asked to give them this job.
  function askableFor(job) {
    const T = window.Team;
    const me = T && T.me ? T.me() : '';
    return me && window.JobRequests && T.canAsk && T.canAsk(job, me) ? me : '';
  }
  // Jobs they chose to start anyway, so the question is asked once.
  const othersJobOk = new Set();

  // A whole inspection could be done on someone else's job with nothing on
  // the screen to say it would never upload. Resolves true to go on.
  function askOthersJob(job) {
    return new Promise((resolve) => {
      const old = document.getElementById('others-job-panel');
      if (old) old.remove();
      const who = whoseJob(job);
      const me = askableFor(job);
      const asked = !!(window.JobRequests && window.JobRequests.mineFor && window.JobRequests.mineFor(job.id));
      const panel = document.createElement('section');
      panel.id = 'others-job-panel';
      panel.className = 'modal';
      const card = document.createElement('div');
      card.className = 'business-card';
      const h = document.createElement('h2');
      h.textContent = `This is ${who}'s job`;
      const p = document.createElement('p');
      p.textContent = 'Work you do here stays on this phone. It cannot upload unless the owner gives you the job. '
        + (me ? (asked ? 'You have asked the owner for a change to this job. Wait for their answer before you start.' : 'Ask for it before you start.')
          : 'Ring the owner before you go on.');
      card.append(h, p);
      const finish = (v) => { panel.remove(); resolve(v); };
      const button = (id, text, kind, fn) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.id = id;
        b.className = `btn ${kind} full`;
        b.style.marginTop = '10px';
        b.textContent = text;
        b.addEventListener('click', fn);
        card.appendChild(b);
      };
      if (me && !asked) {
        button('others-job-ask', 'Ask the owner', 'btn-primary', () => {
          finish(false);
          window.JobRequests.ask(job, me).then(async () => {
            if (currentJobId === job.id) window.JobRequests.renderJobLine(await DB.getJob(job.id));
          }).catch((err) => console.warn('[job] could not ask the owner:', err.message || err));
        });
      }
      button('others-job-go', 'Carry on anyway', 'btn-outline', () => { othersJobOk.add(job.id); finish(true); });
      button('others-job-cancel', 'Cancel', 'btn-secondary', () => finish(false));
      panel.appendChild(card);
      document.body.appendChild(panel);
      if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    });
  }

  // The same thing said at the top of the job and of its report.
  function othersJobNote(job, id) {
    const old = document.getElementById(id);
    if (old) old.remove();
    if (canEditJob(job)) return null;
    const note = document.createElement('p');
    note.id = id;
    note.className = 'job-readonly-notice';
    note.textContent = `This is ${whoseJob(job)}'s job. You can look, but changes you make will not upload unless the owner gives you the job.`;
    return note;
  }
  window.showOthersJobOnReport = async function (jobId) {
    const job = await DB.getJob(jobId);
    const main = document.querySelector('#view-report main');
    if (!job || !main) return;
    const note = othersJobNote(job, 'report-readonly-notice');
    if (note) main.insertBefore(note, main.firstChild);
  };

  // A subcontractor of the business signed in (subcontractor.js, v166). Like
  // isAdminUser this is a courtesy: migration 048 is what actually limits them
  // to the jobs they were given.
  function isSubUser() {
    return !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());
  }

  // ---------- Who may delete a photo (v219) ----------
  // Tal, 9 Dec 2026: "The technician should be able to delete a photo unless
  // he has submitted his report." Submitted means signed. So:
  //   the owner (admin): any photo, any time (a signed report asks why);
  //   a technician: photos on a job they may edit (canEditJob, their own or
  //     nobody's) while its report is not signed. No report yet is not signed;
  //   a subcontractor: photos on their own jobs until they sign and submit.
  // Migration 068 is the same rule on the server (captures delete policies
  // and can_mark_deleted). As with canEditJob, the server is the lock and
  // this is the courtesy: if the two ever disagree the server refuses and
  // the photo stays (DB.deleteCapture puts it back and says so).
  // Resolves { ok, why, signed, job }: why is 'not-yours' | 'signed' |
  // 'submitted' when ok is false.
  async function photoDeleteRule(jobId) {
    const job = jobId ? await DB.getJob(jobId).catch(() => null) : null;
    const report = jobId ? await DB.getReport(jobId).catch(() => null) : null;
    const signed = !!(report && report.finalizedAt);
    if (isSubUser()) {
      if (!job || !canEditJob(job)) return { ok: false, why: 'not-yours', signed, job };
      return signed ? { ok: false, why: 'submitted', signed, job } : { ok: true, signed, job };
    }
    if (isAdminUser()) return { ok: true, signed, job };
    if (!job || !canEditJob(job)) return { ok: false, why: 'not-yours', signed, job };
    return signed ? { ok: false, why: 'signed', signed, job } : { ok: true, signed, job };
  }

  // Whether Delete shows at all. On someone else's job a technician changes
  // nothing (the read-only notice says so), so it is not offered. On their
  // own job it shows even once the report is signed: the tap says why not,
  // rather than a button that quietly went missing.
  function photoDeleteOffered(job) {
    return isAdminUser() || canEditJob(job);
  }

  const officeOrHost = () => (isSubUser()
    ? (window.Subcontractor && window.Subcontractor.hostName ? window.Subcontractor.hostName() : 'the business')
    : 'the owner');

  // Why a photo can't be deleted, said plainly. `count` > 1 for several.
  // `late`: the report was signed after Delete was tapped, while the Undo
  // bar was up, so nothing was deleted after all.
  function photoDeleteRefusalText(rule, count, late) {
    const many = count > 1;
    const it = many ? 'them' : 'it';
    if (rule.why === 'not-yours') {
      const who = rule.job && rule.job.assignedTo
        ? (window.technicianDisplayName ? window.technicianDisplayName(rule.job.assignedTo) : rule.job.assignedTo)
        : 'someone else';
      return { title: 'Not your job', text: `This job is assigned to ${who}, so you can't delete its photos.` };
    }
    if (rule.why === 'submitted') {
      return late
        ? { title: many ? 'Photos not deleted' : 'Photo not deleted', text: `The report was submitted before the delete went through, so the ${many ? 'photos stay' : 'photo stays'} on the job. Ask ${officeOrHost()} to send the report back first.` }
        : { title: 'Report already submitted', text: `You've submitted this report, so its photos can't be deleted now. Ask ${officeOrHost()} to send the report back first.` };
    }
    return late
      ? { title: many ? 'Photos not deleted' : 'Photo not deleted', text: `The report was signed before the delete went through, so the ${many ? 'photos stay' : 'photo stays'} on the job. Ask ${officeOrHost()} to delete ${it}.` }
      : { title: 'Report is signed', text: `This report is signed, so photos can't be deleted from your phone. Ask ${officeOrHost()} to delete ${it}.` };
  }

  async function sayPhotoDeleteRefused(rule, count, late) {
    const { title, text } = photoDeleteRefusalText(rule, count, late);
    if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(text, { title });
    else toast(text);
  }

  // The server kept a photo this phone tried to delete (the report was
  // signed on another phone, say). v219 review: no "office copy" (that is
  // the emailed copy) and no "server" for anyone. `jobName` when it is said
  // later, from a sync, when another job may be on screen.
  function photoServerRefusedText(count, jobName) {
    const many = count > 1;
    const subject = jobName
      ? (many ? `${count} photos on ${jobName}` : `A photo on ${jobName}`)
      : (many ? 'Those photos' : 'That photo');
    const back = `so ${many ? "they're" : "it's"} back on the job.`;
    const text = (isAdminUser() && !isSubUser())
      ? `${subject} couldn't be deleted, ${back}`
      : `${subject} couldn't be deleted from this phone, ${back} Ask ${officeOrHost()} to delete ${many ? 'them' : 'it'}.`;
    return { title: many ? 'Photos not deleted' : 'Photo not deleted', text };
  }
  async function sayPhotoServerRefused(count, jobName) {
    const { title, text } = photoServerRefusedText(count, jobName);
    if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(text, { title });
    else toast(text);
  }

  // One photo off the job, and out of the report where it is filed (v219
  // review). The owner: as v218, out of the report first, then off the job;
  // a refusal is said by the 'scope:photo-delete-refused' listener. A
  // technician or subcontractor: the server is asked first and the report is
  // changed only once it has agreed, or given no answer (no signal: the
  // delete waits, and where the photo sat is kept with it, so a later no
  // puts it back in the report too). Before, a refused delete left this
  // phone's report without the photo, and the next sync merged that into a
  // report signed on another phone. Refused: nothing changes here and the
  // caller says so. Resolves 'deleted' | 'refused'.
  const PHOTO_DELETE_WAIT_MS = 8000;
  // A job's photos changed (deleted, put back by Undo, replaced): said once
  // for whatever lists them outside the gallery, such as the photo coach's
  // "Photos to look at" card on the report (v238 review R3-238-4).
  function capturesChanged(jobId) {
    try { document.dispatchEvent(new CustomEvent('scope:captures-changed', { detail: { jobId: jobId || null } })); } catch (e) { /* old browser */ }
  }

  // `replaceWith` { id, blob } (v238 review R1-2): a photo coach Retake. In
  // an unsigned report the new photo takes the old one's place, in the same
  // spot of every field it is in, rather than leaving the field short until
  // the next Finish files it again.
  async function deletePhotoFromJob(jobId, captureId, inReport, reason, replaceWith) {
    const fromReport = async () => {
      if (!inReport || !window.ReportUI) return;
      if (replaceWith && window.ReportUI.swapCaptureInReport
        && await window.ReportUI.swapCaptureInReport(jobId, captureId, replaceWith).catch(() => 0)) return;
      if (window.ReportUI.removeCaptureFromReport) await window.ReportUI.removeCaptureFromReport(jobId, captureId, reason);
    };
    if (isAdminUser() && !isSubUser()) {
      await fromReport();
      await DB.deleteCapture(captureId);
      return 'deleted';
    }
    const entries = inReport && window.ReportUI && window.ReportUI.captureReportEntries
      ? await window.ReportUI.captureReportEntries(jobId, captureId).catch(() => []) : [];
    // `quiet` is read when the answer comes: the caller says a prompt no; a
    // no after the wait is said by the listener.
    const opts = { reportEntries: entries, quiet: true };
    const res = await DB.deleteCapture(captureId, opts);
    let timer = null;
    const r = await Promise.race([
      (res && res.remote) || Promise.resolve({ status: 'local' }),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 'waiting' }), PHOTO_DELETE_WAIT_MS); }),
    ]);
    clearTimeout(timer);
    if (r && r.status === 'refused') return 'refused';
    if (r && r.status === 'waiting') opts.quiet = false;
    await fromReport();
    return 'deleted';
  }

  // Who may invoice this job (v209, Tal: "Alex raises invoices on site"): the
  // owner any job, a technician their own (the canEditJob rule, which is the
  // database's), a subcontractor none. invoicing.js holds the one rule; the
  // fallback is only for a stale cached invoicing.js without it.
  function canInvoiceJob(job) {
    if (window.Invoicing && typeof window.Invoicing.mayInvoiceJob === 'function') return window.Invoicing.mayInvoiceJob(job);
    return isAdminUser() && !isSubUser();
  }

  const { askConfirm, askPrompt } = window.Common;

  function fmtDate(ts) {
    const d = new Date(ts);
    // Australian order everywhere (v165): a browser set to US English showed
    // "Nov 20, 2026" beside "Fri, 20 Nov" on the next screen.
    return d.toLocaleDateString('en-AU', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // "Booked Tue, 13 Oct, 8am" or "Added 9 Oct 2026". Never just the creation date on
  // its own, which looks like the appointment (see Today.dateLine).
  // Guarded on the function itself, not just the module: a stale cached today.js
  // paired with this app.js has Today but not dateLine, and the whole list must
  // still draw.
  const whenLine = (job) => (window.Today && typeof window.Today.dateLine === 'function'
    ? window.Today.dateLine(job)
    : fmtDate(job.createdAt));
  const addressAndWhen = (job) => (job.address ? `${job.address} · ${whenLine(job)}` : whenLine(job));
  // v210 review: the job screen names the service it was booked as, where
  // Alex is about to start. A job made before services reads as before.
  const jobSubtitleText = (job) => {
    const named = window.Services && window.Services.labelFor ? window.Services.labelFor(job) : '';
    return named ? `${named} · ${addressAndWhen(job)}` : addressAndWhen(job);
  };

  function fmtTimer(ms) {
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem.toString().padStart(2, '0')}`;
  }

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }

  // ---------- Haptic feedback ----------
  function haptic(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) { /* unsupported, ignore */ }
  }

  // ---------- View routing ----------
  // v218 (B21): a job screen still being drawn when the job list is asked
  // for (Back pressed twice quickly, from the report) is not shown after it.
  let jobViewTicket = 0;
  function showJobListView() {
    jobViewTicket += 1;
    // Hides every view rather than a hardcoded list. The list version was the
    // same trap report.js fell into: the scheduler and invoice screens were
    // added later and never appeared here, so returning to the job list from
    // either of them left the old screen showing underneath.
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    show(viewJobList);
    currentJobId = null;
    renderJobList();
  }
  window.showJobListView = showJobListView;
  // Where Scope opens after signing in: the job list on a phone, the home
  // screen on a PC (home-ui.js, desk.js, v208). Guarded, so a stale cached
  // page without Home still opens on the job list.
  function showStartView() {
    if (window.HomeUI && typeof window.HomeUI.isStart === 'function' && window.HomeUI.isStart()) {
      window.HomeUI.open();
      return;
    }
    showJobListView();
  }
  window.showStartView = showStartView;
  // Used by invoice-ui.js to return to the job it was opened from.
  window.showJobViewById = showJobView;
  // Which job is on screen, if any. swms-ui.js uses it to start a safety
  // statement already carrying the site address, rather than making somebody
  // retype an address the app is currently displaying. Returns null rather
  // than guessing when no job is open — a statement with no job is valid.
  // Read from the database rather than from jobsCache. That cache holds
  // {job, count} wrappers and is only filled when the job LIST renders, so a
  // job opened straight from a link — or one created moments ago — is not in
  // it. Async for the same reason: correctness here is worth a round trip to
  // IndexedDB that nobody is waiting on.
  window.currentJobForSwms = async () => (currentJobId ? (await DB.getJob(currentJobId)) || null : null);
  // Real sign-out only fires this through Sync.onAuthChange, which test/demo
  // mode never wires up (sync.js bails out before it exists) — exposed so
  // the "logging out doesn't leave another screen showing underneath" case
  // can be tested directly, the same reason the two exports above exist.
  window.showLoginView = showLoginView;
  // demo.js seeds jobs after load and needs the list redrawn.
  window.renderJobListPublic = () => renderJobList();

  // v199: pull the job list down to sync (motion.js). The list moves 35% of
  // the way the finger does. Signed in, it fetches from the server; the demo
  // has no server, so it just redraws.
  if (window.Motion) {
    window.Motion.pullToRefresh(document.querySelector('#view-joblist .content'), async () => {
      if (!window.IS_DEMO && window.Sync && typeof window.Sync.pullAll === 'function' && navigator.onLine !== false) {
        await window.Sync.pullAll();
      }
      await renderJobList();
    });
  }
  // Every full-screen view, so a new one can be shown without each module
  // having to know the complete list.
  window.hideAllAppViews = function () {
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    // The More sheet is not a .view — it floats over one — so it has to be
    // closed explicitly or it stays on top of whatever was just opened.
    const sheet = document.getElementById('more-sheet');
    if (sheet) sheet.classList.add('hidden');
  };

  // The screens opened weekly rather than daily live behind More. Each one
  // wires its own open button; this only shows and hides the sheet.
  const moreSheet = document.getElementById('more-sheet');
  const moreBtn = document.getElementById('open-more-btn');
  if (moreSheet && moreBtn) {
    let moreOpenedAt = 0;
    moreBtn.addEventListener('click', () => {
      // Business figures are the owner's (v209): a technician now holds the
      // invoices of their own jobs, and must not be shown money totals.
      const figures = document.getElementById('open-business-btn');
      if (figures) figures.classList.toggle('hidden', !isAdminUser() || isSubUser());
      moreSheet.classList.remove('hidden');
      // v226 (TAP-6): the sheet opens under the finger. The second tap of a
      // double tap on More opened Help on a phone, and on a PC the second
      // click landed on the dimmed area and shut it again at once.
      moreOpenedAt = Date.now();
      if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(moreSheet);
    });
    const closeMore = () => {
      moreSheet.classList.add('hidden');
      // The screen behind is under the finger again (a double tap on Close
      // opened the Diary).
      if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    };
    const closeBtn = document.getElementById('more-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', closeMore);
    // Tapping the dimmed area behind it closes it, which is what everyone
    // expects of a sheet and costs one line. Not in the first moment after
    // it opened (v226): that is the second click of the one that opened it.
    moreSheet.addEventListener('click', (e) => { if (e.target === moreSheet && !(e.isTrusted && Date.now() - moreOpenedAt < 400)) closeMore(); });
  }

  // ---------- Auth / sync UI ----------
  function showLoginView() {
    // Every view, not the hand-picked list this used to be — that list
    // predated the scheduler and invoice screens, so logging out (or a
    // session expiring) while on either of them left it showing underneath
    // the login form: the exact "stacked views" trap showJobListView's own
    // comment already describes fixing once, but here it also means a
    // client's job or invoice details stay visible on a device that just
    // logged out.
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    hide(syncBar);
    show(viewLogin);
    loginPasswordInput.value = '';
    hide(loginErrorEl);
    // v228: the email and password again, not a code box left from before.
    if (window.TwoStep) window.TwoStep.hideSignInStep();
  }

  // v228: two-step login. The password was right and the account has
  // two-step login on: the sign-in screen asks for the 6-digit code, and
  // nothing else is shown until it is given (sync.js twoStepGate). "Use a
  // different account" signs out, which brings the email and password back.
  function showTwoStepView(session) {
    if (!window.TwoStep) return;
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    hide(syncBar);
    show(viewLogin);
    hide(loginErrorEl);
    if (window.TwoStep.signInStepShowing()) return;
    window.TwoStep.showSignInStep({
      email: session && session.user ? session.user.email : '',
      onOtherAccount: async () => { if (window.Sync) await window.Sync.signOut().catch(() => {}); },
    });
  }
  window.showTwoStepView = showTwoStepView;

  function showLoggedInUI(session) {
    loggedInEmail = session && session.user ? session.user.email : '';
    hide(viewLogin);
    if (window.TwoStep) window.TwoStep.hideSignInStep();
    show(syncBar);
    updateSyncBarText();
  }

  function showLoginError(msg) {
    loginErrorEl.textContent = msg;
    show(loginErrorEl);
  }

  function updateSyncBarText() {
    if (!syncBar) return;
    // One place decides what the bar says (sync-state.js): a coloured dot, one honest
    // sentence, a count of photos still only on this phone, and a working "Sync now".
    // The older wording below is only the fallback for a half-updated page.
    if (window.SyncState && typeof window.SyncState.update === 'function') {
      window.SyncState.update();
      if (loggedInEmail) syncBar.title = 'Signed in as ' + loggedInEmail;
      return;
    }
    const status = window.Sync ? window.Sync.getStatus() : { state: 'idle' };
    let statusPart;
    if (!navigator.onLine) statusPart = 'Offline — saved locally';
    else if (status.state === 'syncing') statusPart = 'Syncing…';
    else if (status.state === 'synced' && status.lastSyncedAt) {
      statusPart = 'Synced ' + new Date(status.lastSyncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    } else if (status.state === 'partial') {
      // A partial sync has genuinely saved some things and not others.
      // Reading 'Synced' here would be a lie a technician acts on, so the
      // bar says which half failed and the detail line explains it.
      statusPart = 'Some items not backed up';
    } else if (status.state === 'error') statusPart = 'Could not sync, will try again';
    else statusPart = 'Not synced yet';
    syncStatusText.textContent = (loggedInEmail ? 'Signed in as ' + loggedInEmail : '') + (statusPart ? ' · ' + statusPart : '');

    // Null-guarded on purpose: a stale cached index.html served alongside
    // fresh JS would otherwise take the whole sync bar down with it.
    if (syncDetailEl) {
      const detail = (status.state === 'partial' || status.state === 'error') ? (status.error || '') : '';
      syncDetailEl.textContent = detail;
      syncDetailEl.classList.toggle('hidden', !detail);
    }
  }

  loginBtn.addEventListener('click', async () => {
    const email = loginEmailInput.value.trim();
    const password = loginPasswordInput.value;
    if (!email || !password) { showLoginError('Enter your email and password'); return; }
    hide(loginErrorEl);
    loginBtn.disabled = true;
    loginBtn.textContent = 'Signing in…';
    try {
      await Sync.signIn(email, password);
      // Sync.onAuthChange listener (registered in initAuth) handles showing the app.
    } catch (err) {
      showLoginError(err.message || 'Could not sign in — check your email and password.');
    } finally {
      loginBtn.disabled = false;
      loginBtn.textContent = 'Log In';
    }
  });

  loginPasswordInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') loginBtn.click();
  });

  logoutBtn.addEventListener('click', async () => {
    // v247 (audit PROD-3): Log out asks whether to keep this business's work
    // on the phone or remove it, and says what has not uploaded yet
    // (team-leave.js). A page without it logs out as before.
    if (window.TeamLeave && typeof window.TeamLeave.offerSignOut === 'function') {
      await window.TeamLeave.offerSignOut();
      return;
    }
    if (window.Sync) await Sync.signOut();
  });

  const loginForgotBtn = document.getElementById('login-forgot');
  if (loginForgotBtn) {
    loginForgotBtn.addEventListener('click', async () => {
      const email = loginEmailInput.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        loginErrorEl.textContent = 'Type your email address above first, then tap Forgot password.';
        show(loginErrorEl);
        loginEmailInput.focus();
        return;
      }
      if (!window.Sync || !window.Sync.sendPasswordReset) return;
      loginForgotBtn.disabled = true;
      try {
        await window.Sync.sendPasswordReset(email);
        loginErrorEl.textContent = `If ${email} has an account, a reset email is on its way. Open the link on this device; Scope will ask for your new password.`;
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'sign in: password reset');
        loginErrorEl.textContent = `Could not send the reset email: ${e.message || 'try again shortly'}.`;
      }
      show(loginErrorEl);
      loginForgotBtn.disabled = false;
    });
  }

  // Change your own password while signed in (v136). There was no way to at
  // all, so a forgotten password meant a reset email every time.
  const passwordBtn = document.getElementById('password-btn');
  if (passwordBtn) {
    passwordBtn.addEventListener('click', () => {
      if (window.Sync && window.Sync.changePassword) window.Sync.changePassword().catch(() => {});
    });
  }

  syncNowBtn.addEventListener('click', async () => {
    if (!window.Sync) return;
    // v228: a sign-in still waiting for its two-step code syncs nothing
    // (sync.js twoStepWaiting). Sync now is where the person asks, so the
    // code box opens here, and only here: never in the middle of their work.
    if (Sync.twoStepWaiting && Sync.twoStepWaiting() && navigator.onLine !== false) {
      const waiting = Sync.currentSessionForTwoStep ? Sync.currentSessionForTwoStep() : null;
      // v228 review (R1-1): asked now, so remembered as asked. A trip to the
      // authenticator app and back must find the code box still there.
      if (window.TwoStep && waiting && waiting.user && waiting.user.id) window.TwoStep.markPending(waiting.user.id);
      showTwoStepView(waiting);
      return;
    }
    // v223: tapping Sync now means "try now": photos waiting after a failed
    // upload are sent in this sync, not after their wait.
    if (window.SyncUploadRetry && window.SyncUploadRetry.wake) window.SyncUploadRetry.wake();
    const result = await Sync.pullAll();
    await renderJobList();
    if (currentJobId) await renderGallery();
    // Reporting success on a sync that did not upload is how a technician
    // ends up believing a job is backed up when it is not. The detail bar
    // carries the explanation; the toast just stops short of claiming a win.
    // v245 (audit DATA-2): nor while a job, report, invoice or client waits.
    if (result && result.ok && !result.waiting) toast('Sync complete');
    else if (result && (result.partial || result.waiting)) toast('Synced, but some items stayed on this device');
    else toast('Could not back up — your work is safe on this device');
  });

  window.addEventListener('online', updateSyncBarText);
  window.addEventListener('offline', updateSyncBarText);

  // Where Back on a job goes (v165). It always went to the job list, so a job
  // opened from Enquiries, the Diary, Follow-ups or a customer's history lost
  // your place. Remembered only when arriving from one of those screens: a
  // job reopened from its own report or invoice keeps where it came from.
  let jobReturn = null;
  // A spray is not an inspection (v165): the office-admin test was told to
  // "Start Inspection" on a general pest booking.
  let currentJobType = 'termite';
  // v210 review: by the form the job starts, not only its job type. An
  // installation, plan, certificate, retic refill or monitoring visit is not
  // an inspection either.
  let currentJobForm = 'timber_pest_inspection';
  const formOfJob = (job) => {
    if (!job) return 'timber_pest_inspection';
    if (window.ReportUI && typeof window.ReportUI.defaultDocumentType === 'function') return window.ReportUI.defaultDocumentType(job);
    return job.jobType === 'pest_treatment' ? 'general_pest' : 'timber_pest_inspection';
  };
  const startLabel = (type, form) => {
    if (type === 'pest_treatment') return '▶ Start treatment';
    return !form || form === 'timber_pest_inspection' ? '▶ Start inspection' : '▶ Start the job';
  };

  // On a finished job whose next visit has been booked: say so, with a way to
  // it (v165). Booking from the diary or Follow-ups makes a NEW job, and the
  // old one showed nothing, so it looked as if the booking had not saved.
  async function renderNextVisitLink(job) {
    const old = document.getElementById('job-next-visit');
    if (old) old.remove();
    if (!job || job.status !== 'completed') return;
    const next = (await DB.getJobs())
      .filter((j) => j.recurringFromId === job.id && j.status !== 'completed')
      .sort((a, b) => (a.scheduledAt || Infinity) - (b.scheduledAt || Infinity))[0];
    if (!next || currentJobId !== job.id || document.getElementById('job-next-visit')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'job-next-visit';
    b.className = 'card job-next-visit';
    b.textContent = next.scheduledAt
      ? `📅 Next visit booked: ${new Date(next.scheduledAt).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} ›`
      : '📅 Next visit added, no time booked yet ›';
    b.addEventListener('click', () => showJobView(next.id));
    const host = viewJob.querySelector('.content') || viewJob;
    host.insertBefore(b, host.firstChild);
  }
  const JOB_RETURNS = {
    'view-leads': () => window.LeadsUI && window.LeadsUI.open(),
    'view-lead': () => window.LeadsUI && window.LeadsUI.open(),
    'view-followups': () => window.FollowUpsUI && window.FollowUpsUI.open(),
    'view-scheduler': () => window.Scheduler && (window.Scheduler.reopen || window.Scheduler.open)(),
    'view-clients': () => window.ClientsUI && window.ClientsUI.open(),
    'view-business': () => window.BusinessUI && window.BusinessUI.open(),
    'view-chem-register': () => window.ChemRegisterUI && window.ChemRegisterUI.open(),
    // v230: a job opened from Chemical stock goes back there.
    'view-chem-stock': () => window.StockUI && window.StockUI.open(),
    // v230: a job opened from Quotes, or from a quote, goes back there.
    'view-quotes': () => window.QuotesUI && window.QuotesUI.open(),
    'view-quote': () => window.QuotesUI && window.QuotesUI.reopen(),
    // The PC home screen (v208).
    'view-home': () => window.HomeUI && window.HomeUI.open(),
    // v239: a job opened from the Builds board goes back there.
    'view-builds': () => window.BuildsUI && window.BuildsUI.reopen(),
  };
  function noteJobReturn(jobId) {
    const open = Array.from(document.querySelectorAll('section.view')).filter((v) => !v.classList.contains('hidden'));
    const from = open.length ? open[open.length - 1].id : '';
    if (from === 'view-joblist') { jobReturn = null; return; }
    // v218 (B21): back from this same job's report (report.js shows the job
    // screen at once, then draws it afresh), or the same job drawn again: the
    // job's own Back still goes where it went before.
    if ((from === 'view-report' || from === 'view-job') && jobId && jobId === currentJobId) return;
    if (from === 'view-client' && window.ClientsUI && window.ClientsUI.currentId) {
      const id = window.ClientsUI.currentId();
      jobReturn = id ? () => window.ClientsUI.openClient(id) : null;
      return;
    }
    // Only a known origin is remembered. Anything else (the report, no view
    // at all) used to leave the LAST origin in place, so a job opened later
    // from the list went Back to an enquiries board it had never come from
    // (overnight run, 29 Nov 2026).
    jobReturn = JOB_RETURNS[from] || null;
  }
  async function leaveJob() {
    // Edit details open with changes (v211, button-mash M6): kept, or asked.
    // Nothing to keep gives a plain true, and Back goes at once as before (an
    // await here put Back a step behind the Back button's history entry).
    const may = window.JobDetails && typeof window.JobDetails.leave === 'function' ? window.JobDetails.leave() : true;
    if (may !== true && !(await may)) return;
    const go = jobReturn;
    jobReturn = null;
    if (go) {
      try { await go(); return; } catch (e) { /* fall back to the list */ }
    }
    showJobListView();
  }

  async function showJobView(jobId) {
    const ticket = jobViewTicket;
    noteJobReturn(jobId);
    currentJobId = jobId;
    // Booking, repeat plan and messages start folded away on each job (v173).
    if (window.JobLayout && window.JobLayout.fold) window.JobLayout.fold(jobId);
    const job = await DB.getJob(jobId);
    if (!job) { showJobListView(); return; }
    currentJobType = job.jobType || 'termite';
    currentJobForm = formOfJob(job);
    if (startInspectionBtn && !startInspectionBtn.disabled) startInspectionBtn.textContent = startLabel(currentJobType, currentJobForm);
    renderNextVisitLink(job);
    jobTitleEl.textContent = job.name;
    jobSubtitleEl.textContent = jobSubtitleText(job);
    await renderAssignedToButton(job);
    renderJobPermissions(job);
    // v217: a request to move this job: the owner's to decide, or the
    // technician's own one waiting (job-requests.js).
    if (window.JobRequests && window.JobRequests.renderJobLine) window.JobRequests.renderJobLine(job);
    // Messages to the client, the booking and the repeat plan are the
    // business's to manage, not a subcontractor's (v166).
    const asSub = isSubUser();
    if (!asSub) {
      renderCommsRow(job);
      renderBookingNotice(job);
      renderPlanRow(job);
    } else {
      // Drawn for an earlier job on this screen, perhaps. Not theirs.
      for (const id of ['job-comms-row', 'booking-notice-row', 'job-booking-card']) {
        const stale = document.getElementById(id);
        if (stale) stale.remove();
      }
    }
    // Booked when, and Change time, without dragging (v163, booking-edit.js).
    // Drawn before the details card so it sits above it.
    if (!asSub && window.BookingEdit && canEditJob(job)) {
      window.BookingEdit.render(job, { onSaved: async (saved) => { if (currentJobId === saved.id) await showJobView(saved.id); } });
    }
    if (window.Subcontractor && window.Subcontractor.renderJobNote) window.Subcontractor.renderJobNote(job);
    if (window.JobDetails) {
      window.JobDetails.render(job, {
        // A subcontractor reads the client's name, address and phone. The
        // email is not given to them, and the details are the business's.
        hideEmail: asSub,
        canEdit: !asSub && canEditJob(job),
        onSaved: (saved) => {
          jobTitleEl.textContent = saved.name;
          jobSubtitleEl.textContent = jobSubtitleText(saved);
          renderCommsRow(saved);
          renderBookingNotice(saved);
          // v228: a new mobile can bring "On my way" (quick-texts.js).
          if (window.QuickTexts) window.QuickTexts.renderJobRow(saved, { canEdit: !asSub && canEditJob(saved) });
          toast('Details saved');
        },
      });
    }
    // v228: "On my way" for a job booked today, "Ask for a review" once it
    // is finished (quick-texts.js). Each opens the person's own Messages or
    // email; nothing is sent from Scope. Never for a subcontractor.
    if (window.QuickTexts) window.QuickTexts.renderJobRow(job, { canEdit: !asSub && canEditJob(job) });
    // v230: "Quote extra work", and the quote this job was booked from
    // (quotes-ui.js). Never for a subcontractor.
    if (window.QuotesUI && window.QuotesUI.renderJobRow) window.QuotesUI.renderJobRow(job, { sub: asSub });
    // v232: "Records pack" once the report is signed, for the owner only
    // (records-pack.js): one .zip of the job's records, made on the device.
    if (window.RecordsPackUI) window.RecordsPackUI.renderJobRow(job, { sub: asSub });
    // Cards in the order a technician needs them (next step first, settings last).
    if (window.JobLayout) window.JobLayout.arrange();
    activeZoneFilter = null;
    selectMode = false;
    selectedCaptureIds.clear();
    gallerySelectToggle.textContent = 'Select';
    hide(selectionBar);
    // Every view, not just viewJobList — this is reached directly from the
    // scheduler's day view and from invoice-ui.js's "back to job", neither of
    // which is the job list, and leaving either showing underneath was the
    // same trap showJobListView's own comment already describes fixing once.
    if (ticket !== jobViewTicket) return;
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    show(viewJob);
    renderInspectionControls(job);
    await renderGallery();
  }

  // Same "invisible until it matters" rule as the job list's technician tag
  // and filter — no button, no name, nothing, until a second technician's
  // email has actually shown up in the data.
  // Says plainly that a job belongs to someone else, rather than letting a
  // technician fill in a report that the database will refuse to store. The
  // notice is built here rather than in index.html for the same reason
  // dialog.js builds its own: a stale cached index.html paired with a fresh
  // script would otherwise silently drop the one warning that explains why
  // nothing is saving.
  function renderJobPermissions(job) {
    if (deleteJobBtn) deleteJobBtn.classList.toggle('hidden', !isAdminUser());
    const notice = othersJobNote(job, 'job-readonly-notice');
    if (!notice) return;
    const jobMain = viewJob.querySelector('.content') || viewJob;
    jobMain.insertBefore(notice, jobMain.firstChild);
  }

  // Whether this client gets automated email, and a way to turn it off in one
  // tap when they ask. Invisible until it matters, the same rule the
  // technician tag follows: a job with no email address on it has nothing to
  // opt out of, so it says nothing at all.
  //
  // Built here rather than in index.html for the reason renderJobPermissions
  // gives — a stale cached shell must not be able to hide the one control
  // that stops a client being emailed after they asked you to stop.
  //
  // This toggle is a convenience, not the enforcement. The server checks
  // comms_opt_out itself before every send, so an old build that has never
  // heard of this control still cannot email someone who opted out.
  // The last nine digits, so "0412 345 678", "+61412345678" and "(04) 1234 5678"
  // are one person. Nine is the whole national number of an Australian mobile.
  const phoneTail = (raw) => String(raw || '').replace(/\D/g, '').slice(-9);

  // Whether this client has texted STOP. Looked up by NUMBER, because the
  // per-job flag below belongs to one job and a new job starts it back at
  // false — so a client who texted STOP would be texted again after their
  // next booking. Returns null when there is nothing to show, and never throws:
  // this is a lookup that decorates a control, and a missing table or no signal
  // must leave the ordinary control exactly as it was.
  async function numberOptOutFor(job) {
    try {
      if (window.IS_TEST || window.IS_DEMO || !window.supabaseClient || !job || !job.clientPhone) return null;
      const tail = phoneTail(job.clientPhone);
      if (tail.length < 9) return null;
      const { data, error } = await window.supabaseClient
        .from('comms_opt_outs').select('id, phone_e164, created_at, message');
      if (error) return null;
      return (data || []).find((r) => phoneTail(r.phone_e164) === tail) || null;
    } catch (e) { return null; }
  }
  // v210 review: a service's client reminder checks the STOP list before
  // anything opens (service-reminders.js sendFromItem).
  window.numberOptOutFor = numberOptOutFor;

  // "Booking details have not been sent to the client" (booking-notice.js,
  // v149): on the job until the confirmation has gone for the time booked.
  function renderBookingNotice(job) {
    if (!window.BookingNotice) return;
    window.BookingNotice.renderReminder(job, {
      canEdit: canEditJob(job),
      anchor: document.getElementById('job-comms-row') || jobSubtitleEl,
      after: async () => {
        const fresh = await DB.getJob(job.id);
        if (fresh && currentJobId === job.id) renderBookingNotice(fresh);
      },
    });
  }

  function renderCommsRow(job) {
    const existing = document.getElementById('job-comms-row');
    if (existing) existing.remove();
    // A client reachable by email OR by text has something to opt out of. It
    // used to need an email, which left a client who is only ever texted with
    // no control at all.
    if (!job || (!job.clientEmail && !job.clientPhone)) return;

    const row = document.createElement('div');
    row.id = 'job-comms-row';
    row.className = job.commsOptOut ? 'comms-row opted-out' : 'comms-row';

    const label = document.createElement('span');
    label.className = 'comms-state';
    // Says WHICH messages (v165): "Automated messages on" did not say what
    // would be sent, when, or how to see it.
    label.textContent = job.commsOptOut
      ? 'Automated messages off for this client'
      : 'Automated messages on: a reminder the day before a booking (see 🔔 in the Diary) and when a re-inspection is due';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'comms-toggle';
    btn.textContent = job.commsOptOut ? 'Turn back on' : 'Turn off';
    btn.disabled = !canEditJob(job);
    btn.addEventListener('click', async () => {
      // They texted STOP: the suppression is on their NUMBER, and turning it
      // back on means removing that, not flipping this one job.
      if (row.dataset.optOutId) {
        const ok = await askConfirm(
          'This client texted STOP. Only turn messages back on if they have asked you to.',
          { title: 'They asked us to stop', okLabel: 'Turn back on', cancelLabel: 'Leave it off' },
        );
        if (!ok) return;
        // .select(): a refused delete is not an error, it is zero rows. Only
        // an admin may remove a STOP (migration 050).
        const { data: removed, error } = await window.supabaseClient
          .from('comms_opt_outs').delete().eq('id', row.dataset.optOutId).select('id');
        if (error) { toast('Could not turn it back on — check your connection.'); return; }
        if (!removed || !removed.length) {
          await window.Dialog.alert('Only the owner can turn messages back on for someone who texted STOP.', { title: 'Ask the owner' });
          return;
        }
        // Every job this person has, not just this one: the endpoint flagged
        // them all, and leaving any flagged would keep them silent.
        const tail = phoneTail(job.clientPhone);
        for (const other of await DB.getJobs()) {
          if (other.commsOptOut && phoneTail(other.clientPhone) === tail) {
            await DB.updateJob(other.id, { commsOptOut: false });
          }
        }
        toast('Automated messages turned back on');
        showJobView(job.id);
        return;
      }
      const turningOff = !job.commsOptOut;
      if (turningOff) {
        const ok = await askConfirm(
          'Stop sending this client automated messages? They will still get '
          + 'anything you send them yourself, and you can turn this back on '
          + 'at any time.',
          { title: 'Turn off automated messages', okLabel: 'Turn off', cancelLabel: 'Keep them on' },
        );
        if (!ok) return;
      }
      await DB.updateJob(job.id, { commsOptOut: turningOff });
      toast(turningOff
        ? 'Automated messages turned off for this client'
        : 'Automated messages turned back on');
      showJobView(job.id);
    });

    row.append(label, btn);
    const jobMain = viewJob.querySelector('.content') || viewJob;
    jobMain.insertBefore(row, jobMain.firstChild);

    // Decorates the row once the lookup comes back. Not awaited: the job screen
    // must open at once, and a client who has texted STOP is the exception.
    numberOptOutFor(job).then((hit) => {
      if (!hit || !row.isConnected) return;
      row.dataset.optOutId = hit.id;
      row.className = 'comms-row opted-out';
      label.textContent = `Texted STOP on ${new Date(hit.created_at).toLocaleDateString('en-AU', {
        day: 'numeric', month: 'short',
      })}. No automated messages are sent to them.`;
      btn.textContent = 'Turn back on';
    });
  }

  // Everyone a job can be given to: whoever already has a job, and the
  // business's approved subcontractors (v166), who may not have one yet.
  function assignablePeople(allJobs) {
    const people = Array.from(new Set(allJobs.map((j) => j.assignedTo).filter(Boolean))).sort();
    // v200: the whole team too, not only people who already have a job.
    const team = (window.Org && window.Org.team) ? window.Org.team() : [];
    for (const t of team) {
      if (t.email && !people.some((p) => String(p).toLowerCase() === t.email)) people.push(t.email);
    }
    const subs = (window.Org && window.Org.subcontractors) ? window.Org.subcontractors() : [];
    for (const s of subs) {
      if (s.email && !people.some((p) => String(p).toLowerCase() === s.email)) people.push(s.email);
    }
    return people;
  }
  // v218 (B33): is this address someone a job alert can reach: a person on
  // the team (user_roles, read by Org.refresh) or an approved subcontractor?
  // With no team list on this device yet (never signed in with signal) it
  // cannot be told, so nothing is said rather than a warning about everyone.
  function onTeamOrSub(email) {
    const e = String(email || '').trim().toLowerCase();
    if (!e) return true;
    const O = window.Org;
    if (!O) return true;
    if (O.isSubcontractorEmail && O.isSubcontractorEmail(e)) return true;
    const team = O.team ? O.team() : [];
    if (!team.length) return true;
    return team.some((t) => String(t.email || '').toLowerCase() === e);
  }
  window.onTeamOrSub = onTeamOrSub;

  function personLabel(email) {
    const name = window.technicianDisplayName ? window.technicianDisplayName(email) : email;
    const isSub = window.Org && window.Org.isSubcontractorEmail && window.Org.isSubcontractorEmail(email);
    return isSub ? `${name} (subcontractor)` : name;
  }

  async function renderAssignedToButton(job) {
    if (!assignedToBtn) return;
    if (isSubUser()) { hide(assignedToBtn); return; }
    const allJobs = await DB.getJobs();
    const technicians = assignablePeople(allJobs);
    if (technicians.length < 2) { hide(assignedToBtn); return; }
    const name = job.assignedTo ? personLabel(job.assignedTo) : 'Unassigned';
    assignedToBtn.textContent = `👤 ${name}`;
    show(assignedToBtn);
  }

  assignedToBtn.addEventListener('click', async () => {
    // The job this tap was for; the question below can outlast the screen.
    const jobId = currentJobId;
    if (!jobId) return;
    const job = await DB.getJob(jobId);
    if (!job) return;
    const allJobs = await DB.getJobs();
    let technicians = assignablePeople(allJobs);
    // v213: only what the server will keep (team.js). A technician can take
    // a job that is nobody's, or give their own back; someone else's job,
    // or giving one to someone else, is the owner's to do. Offered before,
    // it was saved on the phone and refused by the server without a word.
    const T = window.Team;
    const owner = !T || T.amAdmin();
    // v217: the people this technician can only ask the owner for (team.js
    // canAsk): Tal, "or it opens a request to put it on someone else".
    let askFor = [];
    if (!owner) {
      const mine = T.me();
      const direct = technicians.filter((e) => T.canReassign(job, e));
      // Themselves, even before they have a job of their own to be listed by.
      if (mine && T.canReassign(job, mine) && !direct.some((e) => String(e).toLowerCase() === mine)) direct.unshift(mine);
      if (T.canAsk) {
        const team = [mine].concat(T.technicians(allJobs, { onTeamOnly: true }).map((t) => t.email));
        askFor = Array.from(new Set(team.filter(Boolean).map((e) => String(e).toLowerCase())))
          .filter((e) => !direct.includes(e) && T.canAsk(job, e));
      }
      if (!direct.length && !askFor.length && !T.canReassign(job, '')) { toast(T.refusal(job, '')); return; }
      // v218 (30-user test, B29): never a picker with nobody in it and only
      // Cancel. With nobody to choose and nobody on the job to take off,
      // there is nothing to pick: say why instead.
      if (!direct.length && !askFor.length && !String(job.assignedTo || '').trim()) {
        toast(T.isFinished && T.isFinished(job)
          ? 'This job is finished, so only the business owner can put a name on it.'
          : T.refusal(job, mine || ''));
        return;
      }
      technicians = direct;
    }
    // v200: a list to tap instead of a number to type, saying who is blocked
    // out at the job's time. The person given the job is told by email (and
    // text) through TechAlert.
    const email = await pickAssignee(job, technicians, {
      allowOther: owner, ask: askFor, allowNobody: owner || T.canReassign(job, ''),
    });
    if (email === null) return;
    // v217: someone this technician cannot give the job to: asked of the
    // owner instead (job-requests.js), with an optional note.
    if (askFor.includes(email) && window.JobRequests) {
      await window.JobRequests.ask(job, email);
      if (currentJobId === jobId) {
        const fresh = await DB.getJob(jobId);
        await renderAssignedToButton(fresh);
        window.JobRequests.renderJobLine(fresh);
      }
      return;
    }
    // v213: the one path for giving a job to someone (team.js), shared with
    // a drag between the diary's columns: the same question about blocked
    // out time, the same save, the same alert queued.
    if (T && T.assignJob) {
      await T.assignJob(jobId, email);
      if (currentJobId === jobId) await renderAssignedToButton(await DB.getJob(jobId));
      return;
    }
    const U = window.Unavailability;
    if (email && U && job.scheduledAt) {
      const hits = U.conflictsFor(email, job.scheduledAt, job.scheduledAt + (job.scheduledDurationMins || 60) * 60000);
      if (hits.length && !(await askConfirm(
        `${personLabel(email)} is blocked out then: ${U.describe(hits[0].block)}.\n\nGive them the job anyway?`,
        { title: 'Unavailable at that time', okLabel: 'Assign anyway' }))) return;
    }
    const before = String(job.assignedTo || '').toLowerCase();
    await DB.updateJob(jobId, { assignedTo: email });
    toast(email ? `Assigned to ${personLabel(email)}` : 'Nobody is assigned now');
    if (email && email.toLowerCase() !== before && window.TechAlert) window.TechAlert.queue(jobId, email);
    if (currentJobId === jobId) await renderAssignedToButton(await DB.getJob(jobId));
  });

  // The picker: resolves the chosen email, '' for nobody, or null for no change.
  function pickAssignee(job, people, opts) {
    return new Promise((resolve) => {
      const old = document.getElementById('assign-panel');
      if (old) old.remove();
      const U = window.Unavailability;
      const start = job.scheduledAt;
      const end = start ? start + (job.scheduledDurationMins || 60) * 60000 : 0;
      const me = U ? U.currentEmail() : '';
      const panel = document.createElement('section');
      panel.id = 'assign-panel';
      panel.className = 'modal';
      const card = document.createElement('div');
      card.className = 'business-card assign-card';
      panel.appendChild(card);
      const finish = (v) => { panel.remove(); resolve(v); };
      const h = document.createElement('h2');
      h.textContent = 'Who is doing this job?';
      const hint = document.createElement('p');
      hint.className = 'business-hint';
      // v213 review (U16, P7): a technician can only take the job or give it
      // back, and nobody is emailed about their own job, so the email line
      // is for the owner only.
      const tells = !(opts && opts.allowOther === false);
      // v217: people marked "Ask the owner" are asked for, not given the job.
      const askFor = (opts && Array.isArray(opts.ask)) ? opts.ask.map((e) => String(e).toLowerCase()) : [];
      const askLine = askFor.length ? ' Anyone marked "Ask the owner" needs the owner\'s OK first.' : '';
      // v218 (B33): only people on the team in Scope are told; an address
      // typed below that is not on it is asked about before it is used.
      hint.textContent = start
        ? `${job.name}.${tells ? ' Anyone else you choose is sent an email (and a text, once texting is set up) about it, if they are on your team in Scope.' : askLine}`
        : `${job.name}. It is not booked yet.${tells ? ' Anyone else you choose is sent an email (and a text, once texting is set up), if they are on your team in Scope.' : askLine}`;
      card.append(h, hint);
      const list = document.createElement('div');
      list.className = 'assign-list';
      const current = String(job.assignedTo || '').toLowerCase();
      const everyone = people.map((e) => String(e).toLowerCase());
      for (const e of askFor) if (!everyone.includes(e)) everyone.push(e);
      for (const email of everyone) {
        const e = String(email).toLowerCase();
        const asking = askFor.includes(e);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'choice-button assign-person' + (e === current ? ' active' : '') + (asking ? ' assign-ask' : '');
        b.dataset.email = e;
        if (asking) b.dataset.ask = '1';
        const name = document.createElement('span');
        name.className = 'assign-name';
        name.textContent = personLabel(e) + (e === me ? ' (you)' : '');
        b.appendChild(name);
        if (asking) {
          const ask = document.createElement('span');
          ask.className = 'assign-ask-hint';
          ask.textContent = e === me ? 'Ask the owner for it' : 'Ask the owner';
          b.appendChild(ask);
        }
        const hits = U && start ? U.conflictsFor(e, start, end) : [];
        if (hits.length) {
          const off = document.createElement('span');
          off.className = 'assign-off';
          off.textContent = `Blocked out then · ${hits[0].block.reason || U.describe(hits[0].block)}`;
          b.appendChild(off);
          b.classList.add('assign-unavailable');
        }
        b.addEventListener('click', () => finish(e));
        list.appendChild(b);
      }
      card.appendChild(list);
      // Someone not on the list yet.
      const other = document.createElement('input');
      other.type = 'email';
      other.id = 'assign-other';
      other.placeholder = 'Someone else: their email';
      other.setAttribute('aria-label', 'Someone else: their email');
      const otherBtn = document.createElement('button');
      otherBtn.type = 'button';
      otherBtn.id = 'assign-other-btn';
      otherBtn.className = 'btn btn-secondary';
      otherBtn.textContent = 'Assign';
      otherBtn.addEventListener('click', async () => {
        const v = other.value.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { toast('Type their email address.'); return; }
        // v218 (30-user test, B33): an address that is not on the team (a
        // partner business's office, say) is asked about BEFORE the job is
        // given to it: nobody there is told, and nobody there can see the
        // job in Scope. Live used to say so only after saving, once online,
        // and the demo claimed an email would go.
        if (!onTeamOrSub(v)) {
          otherBtn.disabled = true;
          let go = false;
          try {
            go = await askConfirm(
              `${v} is not on your team in Scope. Nobody will be told about this job, and nobody at that address can see it in Scope. `
              + 'The job will show as theirs, so check someone is really going.',
              { title: 'Not on your team', okLabel: 'Give it to them anyway', cancelLabel: 'Go back', startOnCancel: true },
            );
          } finally { otherBtn.disabled = false; }
          if (!go) { other.focus(); return; }
        }
        finish(v);
      });
      const row = document.createElement('div');
      row.className = 'calendar-feed-url-row';
      row.append(other, otherBtn);
      // v213: someone new is the owner's to add (the server keeps nothing
      // else from a technician).
      if (!opts || opts.allowOther !== false) card.appendChild(row);
      const actions = document.createElement('div');
      actions.className = 'row gap';
      // v217: not for someone else's job a technician can only ask about.
      if (current && !(opts && opts.allowNobody === false)) {
        const none = document.createElement('button');
        none.type = 'button';
        none.id = 'assign-nobody';
        none.className = 'btn btn-outline flex1';
        none.textContent = 'Nobody';
        none.addEventListener('click', () => finish(''));
        actions.appendChild(none);
      }
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.id = 'assign-cancel';
      cancel.className = 'btn btn-secondary flex1';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => finish(null));
      actions.appendChild(cancel);
      card.appendChild(actions);
      document.body.appendChild(panel);
    });
  }

  // ---------- "Book the next visit": ongoing termite baiting only (v220) ----------
  // Tal: "the book next visit is only for ongoing termite baiting jobs that
  // require 2-3 weekly visits". Every other job (general pest, inspections,
  // retic refills, 6-weekly to 3-monthly station checks) is still rebooked
  // from Follow-ups and the diary; only the job screen's prompt is limited.
  // The document type lives on the report (the job screen's picker never
  // changes job.preferredDocumentType), so the report is read first.
  function jobDocumentId(job, report) {
    if (report && window.ReportUI && window.ReportUI.documentTypeOf) return window.ReportUI.documentTypeOf(report, job).id;
    if (job && job.preferredDocumentType === 'termite_service_record') return 'termite_monitoring';
    return formOfJob(job);
  }
  // A baiting visit while termites are feeding is 2, 3 or 4 weeks on; a
  // routine station check is 6 weeks to 3 months. 35 days sits between.
  const BAITING_GAP_MS = 35 * 24 * 60 * 60 * 1000;
  // A certificate for a bait install is followed by the first station check
  // (the same test as DB.nextVisitDocumentType), offered for 60 days.
  const BAIT_INSTALL_OFFER_MS = 60 * 24 * 60 * 60 * 1000;
  function baitedCertificate(report) {
    const sections = (report && report.sections) || {};
    const ticked = (sections.installation || {}).systemType;
    const register = sections.stationRegister;
    return (Array.isArray(ticked) && ticked.includes('Termite baiting system'))
      || !!(register && Array.isArray(register.stationRecords) && register.stationRecords.length);
  }
  // The visit's own date: the report's date, else when it was done or booked.
  function visitDateOf(job, report) {
    const iso = report && report.sections && report.sections.clientDetails ? report.sections.clientDetails.inspectionDate : '';
    const fromReport = iso ? Date.parse(`${iso}T09:00:00`) : NaN;
    return Number.isFinite(fromReport) ? fromReport : (job.inspectionEndedAt || job.scheduledAt || 0);
  }
  // 'visit' for a baiting visit due within 35 days of the last one, 'install'
  // for a bait install's certificate, '' for everything else.
  function activeBaitingKind(job, report) {
    if (!job || job.jobType === 'pest_treatment') return '';
    const doc = jobDocumentId(job, report);
    if (doc === 'termite_certificate') return report && baitedCertificate(report) ? 'install' : '';
    if (doc !== 'termite_monitoring') return '';
    const system = report && report.sections && report.sections.systemServiced ? report.sections.systemServiced.systemType : '';
    if (system === 'Reticulation system') return '';
    if (!report && job.serviceId === 'retic-refill') return '';
    const visit = visitDateOf(job, report);
    if (!job.nextDueAt || !visit) return '';
    return job.nextDueAt - visit <= BAITING_GAP_MS ? 'visit' : '';
  }
  function isActiveBaiting(job, report) { return !!activeBaitingKind(job, report); }
  window.isActiveBaiting = isActiveBaiting;

  // Shows the rebooking prompt on a finished baiting job — turning "this job
  // is finished" into "this client needs booking". Async (it reads the
  // report), so it checks the same job is still on screen before drawing.
  async function renderDueCallout(job) {
    const el = document.getElementById('due-callout');
    if (!el || !job) return;
    // Drawn for another job: away at once, not after the report is read.
    if (el.dataset.jobId !== job.id) el.classList.add('hidden');
    el.dataset.jobId = job.id;
    // Set once this job's answer is drawn (shown or hidden), for the suite.
    delete el.dataset.drawnFor;
    const report = await DB.getReport(job.id).catch(() => null);
    const kind = activeBaitingKind(job, report);
    let title = '';
    if (kind === 'visit') {
      const due = dueInfo(job);
      if (due) {
        const when = due.level === 'later' ? `due in ${due.days}d` : due.label.toLowerCase();
        title = `Next baiting visit ${when}`;
      }
    } else if (kind === 'install' && job.status === 'completed' && !(job.followUp && job.followUp.stoppedAt)) {
      const visit = visitDateOf(job, report);
      const followed = (await DB.getJobs()).some((j) => j.recurringFromId === job.id);
      if (!followed && visit && Date.now() - visit <= BAIT_INSTALL_OFFER_MS) title = 'First baiting visit not booked yet';
    }
    if (currentJobId !== job.id || el.dataset.jobId !== job.id) return;
    el.dataset.drawnFor = job.id;
    if (!title) { el.classList.add('hidden'); return; }
    document.getElementById('due-callout-title').textContent = title;
    document.getElementById('due-callout-sub').textContent =
      `${job.name}${job.address ? ' · ' + job.address : ''} was last done ${fmtDate(job.inspectionEndedAt || job.scheduledAt || job.createdAt)}.`;
    el.classList.remove('hidden');
  }

  // Raises the follow-up job with the client's details carried across, links
  // it back to the job it came from, and clears the old due date so the same
  // property doesn't keep nagging once it's been booked.
  // Normalises a timestamp to 9am on the same local calendar day.
  function atNineAm(ts) {
    const d = new Date(ts);
    d.setHours(9, 0, 0, 0);
    return d.getTime();
  }

  // opts.serviceId (v210 review): Follow-ups booking from a service's client
  // reminder books that service, for its usual length.
  async function rebookJob(jobId, opts) {
    const previous = await DB.getJob(jobId);
    if (!previous) return null;
    const asked = opts && opts.serviceId && window.Services ? window.Services.get(opts.serviceId) : null;
    // Put it straight in the diary on the day it fell due, at 9am. The date
    // is a starting point the technician can drag around in the scheduler —
    // but a re-inspection that lands unscheduled is one that gets forgotten.
    // An overdue one goes on tomorrow instead (v162): its due date has been,
    // and a booking in the past is no booking.
    const tomorrowNine = (() => { const d = new Date(); d.setDate(d.getDate() + 1); return atNineAm(d.getTime()); })();
    const autoWhen = previous.nextDueAt ? Math.max(atNineAm(previous.nextDueAt), tomorrowNine) : null;
    // This is the one booking path with no calendar in view when it fires —
    // it's tapped from the job screen, not the scheduler — so a clash here
    // is the one a technician is least likely to spot on their own.
    // v164: ASK for the day and time, starting from that suggestion. It used
    // to book it straight in, so "book me in next Tuesday" meant booking
    // tomorrow 9am, hitting a clash, and starting again in the diary.
    let when = autoWhen;
    // v211: the length of the service the next visit really is (a retic
    // refill is followed by a 60-minute station check, not another 90).
    let mins = (asked && asked.lengthMins) || previous.scheduledDurationMins || 60;
    try {
      if (DB.nextVisitPlan) mins = (await DB.nextVisitPlan(previous, asked ? asked.id : '')).lengthMins || 60;
    } catch (e) { /* keep the last visit's length */ }
    // v213 review (C1): whose visit it will be (DB.raiseNextVisit gives it to
    // whoever had the last one, else to whoever books it), so a team's clash
    // check is about that person's day.
    const nextPerson = window.Team ? (String(previous.assignedTo || '').trim().toLowerCase() || window.Team.me() || undefined) : undefined;
    if (window.BookingEdit && window.BookingEdit.pickTime) {
      const picked = await window.BookingEdit.pickTime({
        title: asked ? `Book the ${asked.name}` : 'Book the next visit',
        sub: previous.name || '',
        when: autoWhen || tomorrowNine,
        mins,
        person: nextPerson,
      });
      if (!picked) { toast('Not booked.'); return null; }
      when = picked.when;
      mins = picked.mins;
    } else if (autoWhen && window.Scheduler && window.Scheduler.confirmNoOverlap) {
      const clear = await window.Scheduler.confirmNoOverlap(null, autoWhen, 60, nextPerson !== undefined ? { person: nextPerson } : undefined);
      if (!clear) { toast('Rebooking cancelled — pick a time in the scheduler instead.'); return null; }
    }
    const next = await DB.raiseNextVisit(previous.id, { scheduledAt: when, scheduledDurationMins: mins, serviceId: asked ? asked.id : '' });
    if (!next) return null;
    toast(`Next visit booked for ${next.name}${when ? ', ' + new Date(when).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''}`);
    await renderJobList();
    showJobView(next.id);
    // Same question as every other booking, "Not yet" first.
    if (when && window.BookingNotice) await window.BookingNotice.offer(await DB.getJob(next.id));
    return next;
  }
  // Follow-ups books from its own screen (followups-ui.js).
  window.rebookJob = rebookJob;

  const rebookJobBtn = document.getElementById('rebook-job-btn');
  if (rebookJobBtn) rebookJobBtn.addEventListener('click', () => rebookJob(currentJobId));

  // ---------- Recurring service plan ----------
  const planRow = document.getElementById('plan-row');
  const planText = document.getElementById('plan-text');
  const planBtn = document.getElementById('plan-btn');
  // v210: monthly stations, two-monthly and four-monthly commercial work and a
  // three-yearly retic refill, as well as the 3, 6 and 12 there were.
  const PLAN_INTERVALS = [1, 2, 3, 4, 6, 12, 36];
  // "every month", "every 2 months", "every 3 years".
  // v226 (APPR-5): the job's way back into its visit, one wording for the
  // button, the Leave question and its toast.
  const continueLabel = (job) => (job && job.jobType === 'pest_treatment' ? '📷 Add more photos' : '▶ Continue inspection');
  const planWords = (n) => (n === 1 ? 'every month' : n % 12 === 0 && n > 12 ? `every ${n / 12} years` : `every ${n} months`);
  // v210 review: no brackets, so "Every 3 years" fits one line at 360.
  const planChoiceLabel = (n) => (n === 12 ? 'Every year' : n === 36 ? 'Every 3 years'
    : n === 1 ? 'Every month' : `Every ${n} months`);

  // A sheet of buttons, one per interval: a tap, not a number to type.
  // Resolves the months chosen, or null.
  function choosePlanInterval() {
    return new Promise((resolve) => {
      const old = document.getElementById('plan-interval-sheet');
      if (old) { if (old.__dismiss) old.__dismiss(); else old.remove(); }
      const overlay = document.createElement('div');
      overlay.className = 'modal app-dialog';
      overlay.id = 'plan-interval-sheet';
      const card = document.createElement('div');
      card.className = 'app-dialog-card';
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
      card.setAttribute('aria-labelledby', 'plan-interval-title');
      const h = document.createElement('h2');
      h.id = 'plan-interval-title';
      h.textContent = 'Set up a repeat plan';
      const p = document.createElement('p');
      p.className = 'app-dialog-message';
      p.textContent = 'How often should this property be visited? Each time a visit is finished, the next one is added for you to book.';
      const grid = document.createElement('div');
      grid.className = 'plan-interval-grid';
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        resolve(value);
      };
      overlay.__dismiss = () => finish(null); // Back (nav-history.js), as Cancel
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(null); } };
      for (const m of PLAN_INTERVALS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-outline plan-interval';
        b.dataset.months = String(m);
        b.textContent = planChoiceLabel(m);
        b.addEventListener('click', () => finish(m));
        grid.appendChild(b);
      }
      const row = document.createElement('div');
      row.className = 'row gap app-dialog-actions';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn btn-secondary flex1';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => finish(null));
      row.appendChild(cancel);
      card.append(h, p, grid, row);
      overlay.appendChild(card);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(null); });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(overlay);
      // v211: a double tap on "Set up a plan" picked an interval unseen.
      if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(overlay);
      const first = grid.querySelector('button');
      if (first) first.focus();
    });
  }

  function renderPlanRow(job) {
    if (!planRow) return;
    show(planRow);
    if (job.recurrenceMonths) {
      // v207 review: in plain words for any interval ("every month", "every
      // 9 months"); "1-monthly" and "9-monthly" read oddly.
      const n = Number(job.recurrenceMonths);
      // v226 (APPR-1): only says "raised" when it is. A finished job whose
      // report set a due date comes back through Follow-ups instead.
      planText.textContent = (job.status === 'completed' && job.nextDueAt)
        ? `🔁 On a plan: ${planWords(n)}. Next due ${fmtDate(job.nextDueAt)}: it will show in Follow-ups to book.`
        : `🔁 On a plan: ${planWords(n)}. The next visit is added when this one is finished.`;
      planBtn.textContent = 'Stop plan';
    } else {
      // Says what the due date (if any) will do, so it does not read as the
      // opposite of "Re-inspection due in 11d" just above it (v165).
      const base = job.nextDueAt
        ? 'No repeat plan. It is due again from its report, so it will show in Follow-ups when due.'
        : 'No repeat plan. This property comes back only if someone books it again.';
      planText.textContent = base;
      planBtn.textContent = 'Set up a plan';
      // v220: general pest and termite inspection clients are emailed instead
      // of offered "Book the next visit". Read after the report, so only if
      // this job's text is still the one just drawn.
      reminderLineFor(job).then((line) => {
        if (line && currentJobId === job.id && planText.textContent === base) planText.textContent = `${base} ${line}`;
      }).catch(() => { /* the line is a note; the plan row stands without it */ });
    }
  }

  // v220: the reminder emails 9 and 11 months after a general pest service or
  // a termite inspection (Tal). The office's switch is Org.remindersOn (when
  // this build has it); off or missing, the line says so.
  const REMINDER_LINE = 'Reminder emails go to the client 9 and 11 months after this visit, unless it\'s rebooked.';
  // v220 review: only where an email can actually come, by the server's own
  // rule: a yearly (12-month) due date, a client who has not asked not to be
  // emailed, and an email to send to. A follow-up treatment date, a 3- or
  // 6-month inspection, or a pest job signed before v220 (no due date) keep
  // today's words.
  async function reminderLineFor(job) {
    if (!job || !job.nextDueAt || Number(job.reinspectionIntervalMonths) !== 12) return '';
    if (job.recurrenceMonths || job.commsOptOut) return '';
    if (!String(job.clientEmail || '').trim() && !job.clientId) return '';
    let doc = 'general_pest';
    if (job.jobType !== 'pest_treatment') doc = jobDocumentId(job, await DB.getReport(job.id).catch(() => null));
    if (doc !== 'general_pest' && doc !== 'timber_pest_inspection') return '';
    let on = false;
    try { on = !!(window.Org && typeof window.Org.remindersOn === 'function' && await window.Org.remindersOn()); } catch (e) { on = false; }
    if (on) return REMINDER_LINE;
    // Only the owner can turn them on, and never in the demo.
    let owner = false;
    try {
      owner = !window.IS_DEMO && !!(window.Sync && typeof window.Sync.isAdmin === 'function' && window.Sync.isAdmin())
        && !(window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub());
    } catch (e) { owner = false; }
    return `${REMINDER_LINE} ${owner ? 'Reminder emails are off (Settings).' : 'Reminder emails are off just now.'}`;
  }

  // One plan question at a time (v211): a second tap while the first was
  // still reading the job opened a second sheet over the first.
  let planBusy = false;
  if (planBtn) {
    planBtn.addEventListener('click', async () => {
      if (planBusy) return;
      planBusy = true;
      try { await changePlan(); } finally { planBusy = false; }
    });
  }
  async function changePlan() {
    // The job this tap was for. The questions below can sit open for a while, and
    // the person may leave the job meanwhile; every write uses this id, and the
    // screen is only redrawn if they are still on that job.
    const jobId = currentJobId;
    if (!jobId) return;
    const job = await DB.getJob(jobId);
    if (!job) return;

    if (job.recurrenceMonths) {
      if (!await askConfirm(
        'No more visits will be added for this property. Visits already added stay where they are.',
        { title: 'Stop the recurring plan?', okLabel: 'Stop plan', danger: true })) return;
      await DB.updateJob(jobId, { recurrenceMonths: null });
      toast('Plan stopped');
    } else {
      const months = await choosePlanInterval();
      if (!months || !PLAN_INTERVALS.includes(months)) return;
      // v226 (bug hunt APPR-1): on a finished job the plan takes over from
      // the due date its report set (the yearly date, or the report's own
      // interval), as a job signed while on a plan has none (report.js
      // computeNextDueAt). That date stopped the next visit being raised, so
      // "Every 3 months" left the client off the books until the yearly
      // date. A follow-up treatment date is kept: it is the next visit.
      const before = await DB.getJob(jobId);
      const planTakesOver = before && before.status === 'completed' && before.nextDueAt && before.reinspectionIntervalMonths;
      await DB.updateJob(jobId, planTakesOver
        ? { recurrenceMonths: months, nextDueAt: null, reinspectionIntervalMonths: null }
        : { recurrenceMonths: months });
      const words = planWords(months);
      // A job already finished gets its next visit straight away; one still
      // in progress raises it when it completes.
      const updated = await DB.getJob(jobId);
      let raised = null;
      if (updated && updated.status === 'completed') raised = await DB.ensureNextOccurrence(updated);
      toast(raised && raised.nextDueAt
        ? `${words.charAt(0).toUpperCase()}${words.slice(1)} from now on. Next visit due ${fmtDate(raised.nextDueAt)}.`
        : `${words.charAt(0).toUpperCase()}${words.slice(1)} from now on`);
    }
    if (currentJobId === jobId) await showJobView(jobId);
  }

  // v178: the way back into an inspection whose report is already open.
  //
  // There was none. "Finish and open report" moves the job to review, and
  // from then on this screen offered only the report. A walk left unfinished
  // locks Sign and finish (v144), and the report said to "go back to the job
  // and tap Start Inspection", a button that is hidden on a job in review. So
  // a report opened one area too early could never be signed.
  //
  // Made here rather than in index.html, so it cannot be missing from a page
  // cached before the script that needs it.
  let resumeInspectionBtn = null;
  // v211: jobs whose walk was left with "Leave for now" on this device, so
  // the job screen can tell that apart from an inspection cut off by a crash
  // or a reload (which still offers "Recover"). Kept on this device only.
  const LEFT_KEY = `scope.walk.left.v1${window.IS_DEMO ? '.demo' : ''}`;
  function leftMap() {
    try { const m = JSON.parse(localStorage.getItem(LEFT_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch (e) { return {}; }
  }
  function leftOnPurpose(jobId) { return !!jobId && !!leftMap()[jobId]; }
  function markLeftOnPurpose(jobId, on) {
    if (!jobId) return;
    try {
      const m = leftMap();
      if (on) m[jobId] = Date.now(); else delete m[jobId];
      localStorage.setItem(LEFT_KEY, JSON.stringify(m));
    } catch (e) { /* storage blocked: the job says Recover, as before */ }
  }

  // v226 (bug hunt APPR-3): whether anything has been recorded on a job's
  // visit yet: a photo, a tick or answer on the walk, or an answer a person
  // gave in the report. Start fills the start time and the weather by
  // itself; those are not counted. Unsure (a read fails) counts as recorded.
  async function somethingRecorded(jobId, captures) {
    try {
      const caps = captures || await DB.getCaptures(jobId);
      if (caps.length) return true;
      const report = await DB.getReport(jobId);
      if (!report) return false;
      if (report.finalizedAt) return true;
      const walk = (report.sections && report.sections.walkthrough) || {};
      const has = (o) => !!o && typeof o === 'object' && Object.keys(o).length > 0;
      if (has(walk.results) || has(walk.answers) || (Array.isArray(walk.skipped) && walk.skipped.length) || walk.notesSaved) return true;
      return (report.auditLog || []).some((e) => e && e.event === 'field-changed');
    } catch (e) {
      return true;
    }
  }

  // v226 (bug hunt APPR-3): the way back from a Start tapped by mistake.
  // Offered only while nothing has been recorded: the job goes back to not
  // started, and what Start filled in by itself comes off the report.
  let notStartedBtn = null;
  function notStartedButton() {
    if (notStartedBtn) return notStartedBtn;
    const resume = resumeInspectionButton();
    if (!resume || !resume.parentNode) return null;
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'not-started-btn';
    b.className = 'btn btn-outline full hidden';
    b.textContent = 'Not started after all';
    b.addEventListener('click', () => undoAccidentalStart());
    resume.parentNode.insertBefore(b, resume.nextSibling);
    notStartedBtn = b;
    return b;
  }
  let undoingStart = false;
  async function undoAccidentalStart() {
    const jobId = currentJobId;
    if (!jobId || undoingStart) return;
    undoingStart = true;
    try {
      const job = await DB.getJob(jobId);
      if (!job || job.status !== 'in_progress' || inspectionActiveJobId === jobId) return;
      if (await somethingRecorded(jobId)) {
        toast('Something has been recorded on this visit, so it stays started.');
        return;
      }
      const ok = await askConfirm('Nothing has been recorded on this visit yet. It goes back to not started, and the start time comes off.',
        { title: 'Put the job back to not started?', okLabel: 'Not started', cancelLabel: 'Keep it started' });
      if (!ok || currentJobId !== jobId) return;
      // Read again: a photo may have come in from another phone meanwhile.
      if (await somethingRecorded(jobId)) {
        toast('Something has been recorded on this visit, so it stays started.');
        return;
      }
      if (window.ReportUI && window.ReportUI.undoStartFill && job.inspectionStartedAt) {
        await window.ReportUI.undoStartFill(jobId, { time: new Date(job.inspectionStartedAt).toTimeString().slice(0, 5) });
      }
      await DB.updateJob(jobId, { status: 'new', inspectionStartedAt: null });
      markLeftOnPurpose(jobId, false);
      try { localStorage.removeItem('scope-photo-walk:' + jobId); } catch (e) { /* the walk simply starts where it was */ }
      if (currentJobId === jobId) await showJobView(jobId);
      toast('Back to not started.');
    } catch (err) {
      if (window.ErrorLog) window.ErrorLog.note(err, 'job: not started after all');
      toast(DB.describeSaveFailure(err, 'The job'));
    } finally {
      undoingStart = false;
    }
  }

  function resumeInspectionButton() {
    if (resumeInspectionBtn) return resumeInspectionBtn;
    const anchor = docTypeRow || viewReportBtn;
    if (!anchor || !anchor.parentNode) return null;
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'resume-inspection-btn';
    b.className = 'btn btn-outline full hidden';
    b.addEventListener('click', () => startInspection());
    anchor.parentNode.insertBefore(b, anchor.nextSibling);
    resumeInspectionBtn = b;
    return b;
  }

  // ---------- v210: "Write the action plan" on a finished inspection ----------
  // One tap from a signed termite inspection to the action plan for the same
  // client and property. The new job carries the client and the address
  // (not the job notes, v210 review), and never a finding: the
  // plan's own report is filled the way any action plan at this property is
  // (report.js fillPlanFromInspection, which quotes the signed inspection and
  // asks for it to be checked). The plan links back to the inspection, and a
  // second tap opens the plan already started rather than making another.
  let writePlanBtn = null;
  let writingPlan = false;
  function writePlanButton() {
    if (writePlanBtn) return writePlanBtn;
    const anchor = docTypeRow || viewReportBtn;
    if (!anchor || !anchor.parentNode) return null;
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'write-action-plan-btn';
    b.className = 'btn btn-outline full hidden';
    b.textContent = '📝 Write the action plan';
    b.addEventListener('click', () => { if (currentJobId) writeActionPlan(currentJobId); });
    anchor.parentNode.insertBefore(b, anchor.nextSibling);
    writePlanBtn = b;
    return b;
  }

  const sameProperty = (a, b) => {
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return !!norm(a) && norm(a) === norm(b);
  };
  const isPlanJob = (j) => !!j && j.jobType === 'termite' && j.preferredDocumentType === 'termite_action_plan';

  // The plan written for this inspection: the one that says so, else (on a
  // phone the link has not reached) the plan for the same client and
  // property made after the inspection was done.
  async function planForInspection(inspection) {
    const jobs = await DB.getJobs();
    const linked = jobs.find((j) => j.planForJobId === inspection.id);
    if (linked) return linked;
    const doneAt = inspection.inspectionEndedAt || inspection.createdAt || 0;
    return jobs
      .filter((j) => j.id !== inspection.id && isPlanJob(j) && !j.planForJobId && (j.createdAt || 0) >= doneAt
        && sameProperty(j.address, inspection.address)
        && !(inspection.clientId && j.clientId && inspection.clientId !== j.clientId))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0] || null;
  }

  async function writeActionPlan(inspectionId) {
    if (writingPlan) return null;
    writingPlan = true;
    // The plan's review screen is drawn under the finger: the second tap of
    // a double tap opened or closed its "Show the whole document" (v211
    // review, E5). Guarded from the tap, and again once it is drawn.
    const guard = () => { if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(); };
    guard();
    try {
      const inspection = await DB.getJob(inspectionId);
      if (!inspection) return null;
      const existing = await planForInspection(inspection);
      if (existing) { await ReportUI.openReview(existing.id, 'termite_action_plan'); guard(); return existing; }
      const S = window.Services;
      const service = S ? (S.list().find((s) => s.documentType === 'termite_action_plan')
        || S.all().find((s) => s.documentType === 'termite_action_plan') || null) : null;
      let client = null;
      try { client = inspection.clientId ? await DB.getClient(inspection.clientId) : null; } catch (e) { client = null; }
      // v210 review: no job notes. They are free text and can hold what was
      // seen on the day; the plan carries the client and the property only.
      // A client who asked not to get messages stays that way.
      const job = await DB.addJob({
        name: inspection.name,
        address: inspection.address,
        addressLat: inspection.addressLat,
        addressLng: inspection.addressLng,
        clientPhone: (client && client.phone) || inspection.clientPhone,
        clientEmail: (client && client.email) || inspection.clientEmail,
        clientId: inspection.clientId || null,
        jobType: 'termite',
        preferredDocumentType: 'termite_action_plan',
        scheduledDurationMins: service ? service.lengthMins : undefined,
        serviceId: service ? service.id : undefined,
        serviceName: service ? service.name : undefined,
        commsOptOut: DB.carriesOptOut ? DB.carriesOptOut(inspection) : false,
      });
      await DB.updateJob(job.id, { planForJobId: inspection.id });
      // Back on the inspection, the button says what it does now (v210
      // review: it still said "Write" until the job was opened again).
      if (writePlanBtn) writePlanBtn.textContent = '📝 Open the action plan';
      toast(`Action plan started for ${inspection.name || 'this client'}`);
      await ReportUI.openReview(job.id, 'termite_action_plan');
      guard();
      return job;
    } finally {
      writingPlan = false;
    }
  }
  window.writeActionPlan = writeActionPlan;

  // The button on a signed inspection, and on a plan the way back to the
  // inspection it was written for.
  async function renderPlanLinks(job) {
    const b = writePlanButton();
    if (b) b.classList.add('hidden');
    const oldBack = document.getElementById('plan-for-inspection-link');
    if (oldBack) oldBack.remove();
    if (!job || job.jobType !== 'termite' || isSubUser()) return;
    const report = await DB.getReport(job.id).catch(() => null);
    if (currentJobId !== job.id) return;
    const doc = report && window.ReportUI && window.ReportUI.documentTypeOf
      ? window.ReportUI.documentTypeOf(report, job).id : (job.preferredDocumentType || 'timber_pest_inspection');
    if (b && job.status === 'completed' && report && report.finalizedAt && doc === 'timber_pest_inspection') {
      const plan = await planForInspection(job);
      if (currentJobId !== job.id) return;
      b.textContent = plan ? '📝 Open the action plan' : '📝 Write the action plan';
      b.classList.remove('hidden');
    }
    // The link this device made, else the inspection the plan's report was
    // filled from (that note travels with the report to every device).
    const carried = report && report.sections && report.sections.carried;
    const forId = job.planForJobId || (carried && carried.fromJobId) || '';
    if (doc === 'termite_action_plan' && forId) {
      const inspection = await DB.getJob(forId);
      const its = inspection ? await DB.getReport(inspection.id).catch(() => null) : null;
      if (!inspection || currentJobId !== job.id || document.getElementById('plan-for-inspection-link')) return;
      const iso = its && its.sections && its.sections.clientDetails ? its.sections.clientDetails.inspectionDate : '';
      const when = iso ? fmtDate(Date.parse(`${iso}T09:00:00`)) : fmtDate(inspection.inspectionEndedAt || inspection.createdAt);
      const back = document.createElement('button');
      back.type = 'button';
      back.id = 'plan-for-inspection-link';
      back.className = 'link-btn plan-from-inspection-link';
      back.textContent = `Written for the termite inspection of ${when}. Open that report ›`;
      back.addEventListener('click', () => ReportUI.openReview(inspection.id));
      const anchor = (b && b.parentNode) ? b : (docTypeRow || viewReportBtn);
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(back, anchor.nextSibling);
    }
  }

  function renderInspectionControls(job) {
    renderDueCallout(job).catch((err) => console.warn('[app] next visit prompt:', err && err.message ? err.message : err));
    jobStatusBadge.textContent = DB.jobStatusLabel(job);
    jobStatusBadge.className = 'status-badge status-' + (job.status || 'new');

    const isRecording = !!inspectionActiveJobId && inspectionActiveJobId === job.id;

    const leftHere = job.status === 'in_progress' && !isRecording && leftOnPurpose(job.id);
    finishInspectionBtn.classList.toggle('btn-primary', !leftHere);
    finishInspectionBtn.classList.toggle('btn-outline', leftHere);
    if (isRecording) {
      hide(startInspectionBtn);
      show(finishInspectionBtn);
      show(inspectionTimerEl);
      finishInspectionBtn.textContent = 'Finish and open report';
    } else if (job.status === 'new') {
      show(startInspectionBtn);
      hide(finishInspectionBtn);
      hide(inspectionTimerEl);
    } else if (job.status === 'in_progress') {
      // Status says in_progress but this device/session has no live recorder
      // for it — e.g. the tab was backgrounded/reloaded and the in-memory
      // recording state was lost. Without this branch the job was a dead
      // end: no Start button (not "new"), no Finish button (isRecording is
      // false), nothing to tap at all. finishInspection() below handles the
      // no-recorder case by recovering gracefully instead of no-op'ing.
      hide(startInspectionBtn);
      show(finishInspectionBtn);
      hide(inspectionTimerEl);
      // v211: "Leave for now" on this phone is not a crash. Then Continue
      // inspection is the main button and this one is a quiet way to finish.
      finishInspectionBtn.textContent = leftHere ? 'Finish and open report' : '⚠ Recover: finish and open report';
    } else {
      hide(startInspectionBtn);
      hide(finishInspectionBtn);
      hide(inspectionTimerEl);
    }

    // Offered until the report is signed (a signed job is "completed"). The
    // report is still the next step, so this one is the quieter button.
    const resume = resumeInspectionButton();
    if (resume) {
      // In progress with no live inspection on this device is where "Leave
      // for now" lands (overnight run, 29 Nov 2026): the way back on is
      // offered here too, beside Recover.
      const canResume = !isRecording && (job.status === 'review' || job.status === 'in_progress');
      resume.classList.toggle('hidden', !canResume);
      resume.classList.toggle('btn-primary', canResume && leftHere);
      resume.classList.toggle('btn-outline', !(canResume && leftHere));
      if (canResume) resume.textContent = continueLabel(job);
    }
    // v226 (APPR-3): "Not started after all", while nothing is recorded.
    const notStarted = notStartedButton();
    if (notStarted) {
      notStarted.classList.add('hidden');
      if (!isRecording && job.status === 'in_progress') {
        somethingRecorded(job.id).then((recorded) => {
          if (!recorded && currentJobId === job.id && !isRecording) notStarted.classList.remove('hidden');
        });
      }
    }

    if (job.status === 'review' || job.status === 'completed') {
      show(viewReportBtn);
      viewReportBtn.textContent = job.status === 'completed' ? '✓ View signed report' : '📄 Open Report';
      // In review, the report IS the next step, so it looks like one. Once the
      // report is finalized it is just a place to look, and goes quiet.
      const reportIsNext = job.status === 'review';
      viewReportBtn.classList.toggle('btn-primary', reportIsNext);
      viewReportBtn.classList.toggle('btn-outline', !reportIsNext);
      renderDocumentTypePicker(job).catch((err) => console.warn('[job] document picker failed:', err.message || err));
    } else {
      hide(viewReportBtn);
      if (docTypeRow) docTypeRow.classList.add('hidden');
    }
    // v210: the action plan from a signed inspection, and the plan's way back.
    renderPlanLinks(job).catch((err) => console.warn('[job] action plan link failed:', err.message || err));
    // v210: when this client will be reminded, if the job's service asked for
    // it (service-reminders.js). The business's, not a subcontractor's.
    if (window.ServiceReminders) {
      const card = viewReportBtn ? viewReportBtn.closest('.inspection-card') : null;
      if (isSubUser()) { const stale = document.getElementById('svc-reminder-row'); if (stale) stale.remove(); }
      else window.ServiceReminders.renderJobRow(job, card, () => window.refreshJobViewStatus(job.id));
    }

    // Invoicing only makes sense once there's work to bill for, so it appears
    // at the same point the report does. Since v209 a technician has it on
    // their own jobs too (canInvoiceJob; migration 057 lets them store those
    // invoices); a subcontractor never does.
    // The client link appears at the same point, for the same reason: there
    // is nothing worth sending a client until the work is done, and an empty
    // portal is a worse thing to hand somebody than no portal. It stays the
    // owner's. The panel is closed whenever the job changes, so a link for one
    // client can never be left on screen while another job is open.
    const clientLinkBtn = document.getElementById('client-link-btn');
    const clientLinkPanel = document.getElementById('client-link-panel');
    if (clientLinkPanel) clientLinkPanel.classList.add('hidden');
    if (clientLinkBtn) {
      const shareable = (job.status === 'review' || job.status === 'completed') && isAdminUser();
      clientLinkBtn.classList.toggle('hidden', !shareable);
    }

    if (viewInvoiceBtn) {
      const billable = (job.status === 'review' || job.status === 'completed') && canInvoiceJob(job);
      viewInvoiceBtn.classList.toggle('hidden', !billable);
      renderUnassignedInvoiceNote(job, billable).catch(() => {});
      if (billable) {
        DB.getInvoicesForJob(job.id).then((invoices) => {
          const invoice = invoices[0];
          // Paid first, then sent, then draft (v163): a paid invoice read
          // "draft" here because only the Xero link was looked at.
          const paid = invoice && (invoice.paidAt || String(invoice.xeroStatus || '').toUpperCase() === 'PAID');
          viewInvoiceBtn.textContent = !invoice
            ? '💰 Create Invoice'
            : paid ? '💰 Invoice — paid ✓'
              : invoice.xeroInvoiceId ? '💰 Invoice — in Xero'
                : (invoice.emailedAt || invoice.status === 'sent') ? '💰 Invoice — sent, not paid'
                  : '💰 Invoice — draft';
        }).catch(() => { viewInvoiceBtn.textContent = '💰 Invoice'; });
      }
    }
  }

  // v216: a technician the owner set to invoice only jobs given to them is
  // told, under where the Invoice button would be, why a finished job nobody
  // is assigned to has none (Tal: "put it on a permissions base"). Made
  // here, not in index.html, so a page from an older build never misses it.
  let unassignedNoteTicket = 0;
  async function renderUnassignedInvoiceNote(job, billable) {
    const ticket = ++unassignedNoteTicket;
    const I = window.Invoicing;
    let note = document.getElementById('invoice-unassigned-note');
    const done = job && (job.status === 'review' || job.status === 'completed');
    const partOn = !window.Parts || typeof window.Parts.isOn !== 'function' || window.Parts.isOn('invoices');
    const words = (!billable && done && partOn && I && typeof I.whyNot === 'function' && I.UNASSIGNED_OFF_WORDS
      && I.whyNot(job) === I.UNASSIGNED_OFF_WORDS) ? I.UNASSIGNED_OFF_WORDS : '';
    if (!words) { if (note) note.classList.add('hidden'); return; }
    if (!note) {
      note = document.createElement('p');
      note.id = 'invoice-unassigned-note';
      note.className = 'invoice-unassigned-note';
      note.setAttribute('role', 'note');
      viewInvoiceBtn.parentNode.insertBefore(note, viewInvoiceBtn.nextSibling);
    }
    // An invoice already made for it (before the switch went off) is never
    // lost: it stays on this phone (sync.js, v216).
    let kept = false;
    try { kept = (await DB.getInvoicesForJob(job.id)).length > 0; } catch (e) { kept = false; }
    if (ticket !== unassignedNoteTicket || job.id !== currentJobId) return;
    note.textContent = kept ? `${words} The invoice already made for it is kept on this phone.` : words;
    // v218 (30-user test, B29): the note says to ask the owner, so the way
    // to ask is right under it (job-requests.js), while no request of
    // theirs is already waiting on this job.
    const T = window.Team;
    const R = window.JobRequests;
    const mine = T && T.me ? T.me() : '';
    if (T && R && T.canAsk && mine && T.canAsk(job, mine) && !(R.mineFor && R.mineFor(job.id))) {
      const ask = document.createElement('button');
      ask.type = 'button';
      ask.id = 'invoice-ask-owner';
      ask.className = 'btn btn-secondary invoice-ask-owner';
      ask.textContent = 'Ask the owner for this job';
      ask.addEventListener('click', async () => {
        ask.disabled = true;
        try {
          const fresh = await DB.getJob(job.id);
          if (fresh) await R.ask(fresh, mine);
        } finally {
          ask.disabled = false;
          if (currentJobId === job.id) {
            const now = await DB.getJob(job.id);
            if (now) {
              if (R.renderJobLine) R.renderJobLine(now);
              await renderUnassignedInvoiceNote(now, false);
            }
          }
        }
      });
      note.appendChild(document.createTextNode(' '));
      note.appendChild(ask);
    }
    note.classList.remove('hidden');
  }

  window.refreshJobViewStatus = async function (jobId) {
    if (jobId !== currentJobId) return;
    const job = await DB.getJob(jobId);
    if (job) renderInspectionControls(job);
  };

  // What this login may do changed after the screens were drawn (sync.js,
  // v209 review: a technician's first start after migration 057 kept the
  // Invoice button hidden until something else redrew the job).
  document.addEventListener('scope-access-changed', () => {
    if (currentJobId) window.refreshJobViewStatus(currentJobId).catch(() => {});
    if (window.Desk && typeof window.Desk.update === 'function') { try { window.Desk.update(); } catch (e) { /* drawn next time */ } }
    if (window.HomeUI && typeof window.HomeUI.refresh === 'function') { try { window.HomeUI.refresh(); } catch (e) { /* drawn next time */ } }
  });

  // ---------- Job list ----------
  // Runs once per session, not on every list render — repairing a series is
  // cheap but not free, and nothing about it needs to happen twice.
  let plansSwept = false;

  async function renderJobList() {
    // Any property on a plan whose next visit never got raised gets it now.
    // A series that stops silently is the failure the whole plan mechanism
    // exists to prevent, so it self-heals rather than relying on every
    // completion having gone perfectly months ago.
    if (!plansSwept && DB.catchUpRecurringPlans) {
      plansSwept = true;
      try {
        const raised = await DB.catchUpRecurringPlans();
        // Logged, not toasted. This is a repair of something that should
        // have happened by itself; the visits appear in the backlog where
        // they belong, and an announcement on load would both interrupt
        // whatever the technician opened the app to do and talk over
        // whatever the screen was already trying to say.
        if (raised.length) console.info(`[plans] raised ${raised.length} missed recurring visit(s)`);
      } catch (e) {
        console.warn('[plans] catch-up failed:', e.message || e);
      }
    }
    const jobs = await DB.getJobs();
    // The counts already known stay on the cards while they are read again.
    const known = new Map(jobsCache.map((x) => [x.job.id, x.count]));
    jobsCache = jobs.map((job) => ({ job, count: known.has(job.id) ? known.get(job.id) : null }));
    applyJobListFilters();
    const onScreen = new Set(Array.from(jobListEl.querySelectorAll('.job-item'), (li) => li.dataset.job));
    await fillPhotoCounts(jobsCache.filter((x) => onScreen.has(x.job.id))).catch(() => {});
    if (window.TodayUI) window.TodayUI.render(jobs);
    // v217: the owner's Requests card at the top of Home (job-requests.js).
    if (window.JobRequests && window.JobRequests.renderHome) window.JobRequests.renderHome().catch(() => {});
    // v240: the owner's orders from clients, under it (client-orders.js).
    if (window.ClientOrders && window.ClientOrders.renderHome) window.ClientOrders.renderHome();
  }

  // "Due" isn't a job status — it's a completed job whose property has come
  // back around for its next inspection. Treated as a filter rather than a
  // status so a job's own lifecycle stays new -> in_progress -> review ->
  // completed and doesn't need a fifth state that means something different.
  const DUE_SOON_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
  function dueInfo(job) {
    if (!job.nextDueAt) return null;
    // Not followed up any more (offboarded, sold, said no): no "Due in 11d"
    // and no "Book the next inspection" (v164).
    if (job.followUp && job.followUp.stoppedAt) return null;
    const days = Math.round((job.nextDueAt - Date.now()) / (24 * 60 * 60 * 1000));
    if (days < 0) return { level: 'overdue', label: `Overdue ${Math.abs(days)}d`, days };
    if (days === 0) return { level: 'overdue', label: 'Due today', days };
    if (job.nextDueAt - Date.now() <= DUE_SOON_WINDOW_MS) return { level: 'soon', label: `Due in ${days}d`, days };
    return { level: 'later', label: `Due ${fmtDate(job.nextDueAt)}`, days };
  }

  // Nothing renders and nothing is even asked of the technician filter row
  // until a second technician's email actually shows up in the data — a
  // solo business must see literally zero trace of a multi-technician
  // feature it has no use for yet.
  // v213 (D9): with a team (team.js) and someone signed in, "Mine" comes
  // straight after Everyone: your own jobs in one tap. Your own name's chip
  // would say the same thing, so it gives way to Mine.
  function mineChipFor() {
    const T = window.Team;
    if (!T || isSubUser()) return '';
    const mine = T.me();
    if (!mine) return '';
    return T.isTeamMode(jobsCache.map(({ job }) => job)) ? mine : '';
  }
  function renderTechnicianFilters(technicians) {
    const mine = mineChipFor();
    if (technicians.length < 2 && !mine) {
      jobTechnicianFilters.classList.add('hidden');
      jobTechnicianFilters.innerHTML = '';
      if (jobTechnicianFilter !== 'all') jobTechnicianFilter = 'all';
      return;
    }
    if (jobTechnicianFilter === 'mine' && !mine) jobTechnicianFilter = 'all';
    const others = mine ? technicians.filter((email) => String(email).toLowerCase() !== mine) : technicians;
    jobTechnicianFilters.classList.remove('hidden');
    jobTechnicianFilters.innerHTML = `<button class="status-filter-chip${jobTechnicianFilter === 'all' ? ' active' : ''}" data-technician="all">Everyone</button>`
      + (mine ? `<button class="status-filter-chip${jobTechnicianFilter === 'mine' ? ' active' : ''}" data-technician="mine" aria-label="Mine: the jobs you are doing">Mine</button>` : '')
      + others.map((email) => `<button class="status-filter-chip${jobTechnicianFilter === email ? ' active' : ''}" data-technician="${escapeHtml(email)}">${escapeHtml(window.technicianDisplayName ? window.technicianDisplayName(email) : email)}</button>`).join('');
  }

  // v250 (audit OPS-2): a year of jobs (about 3,000) froze this screen for
  // seconds. The first 50 are drawn and the rest are a tap away; search and
  // the filters still look through every job. Photos are counted for the
  // cards on screen only.
  const JOBS_AT_ONCE = 50;
  let jobsShown = JOBS_AT_ONCE;
  let jobsShownFor = '';
  const photosText = (n) => (n === null ? '' : `${n} photo${n === 1 ? '' : 's'}`);
  async function fillPhotoCounts(items) {
    if (!items.length) return;
    const counts = await DB.getCaptureCounts(items.map((x) => x.job.id));
    for (const x of items) x.count = counts.get(x.job.id) || 0;
    const byId = new Map(items.map((x) => [x.job.id, x.count]));
    for (const li of jobListEl.querySelectorAll('.job-item')) {
      if (byId.has(li.dataset.job)) li.querySelector('.job-item-photos').textContent = photosText(byId.get(li.dataset.job));
    }
  }

  function applyJobListFilters(opts) {
    // A new search or filter starts from the top again; a redraw does not.
    const asked = JSON.stringify([jobSearchQuery, jobStatusFilter, jobTechnicianFilter]);
    if (asked !== jobsShownFor && !(opts && opts.keep)) jobsShown = JOBS_AT_ONCE;
    jobsShownFor = asked;
    const knownTechnicians = Array.from(new Set(jobsCache.map(({ job }) => job.assignedTo).filter(Boolean))).sort();
    renderTechnicianFilters(knownTechnicians);
    const showTechnicianTags = knownTechnicians.length >= 2;
    const mineEmail = jobTechnicianFilter === 'mine' ? mineChipFor() : '';
    const q = jobSearchQuery.trim().toLowerCase();
    let filtered = jobsCache.filter(({ job }) => {
      if (jobStatusFilter === 'due') {
        const info = dueInfo(job);
        if (!info || info.level === 'later') return false;
      } else if (jobStatusFilter !== 'all' && (job.status || 'new') !== jobStatusFilter) {
        return false;
      }
      if (jobTechnicianFilter === 'mine') {
        if (String(job.assignedTo || '').toLowerCase() !== mineEmail) return false;
      } else if (jobTechnicianFilter !== 'all' && job.assignedTo !== jobTechnicianFilter) return false;
      if (!q) return true;
      // Name, address, or phone: "who was the one at 0412...?" is how jobs are
      // remembered. Digits are compared without spaces so 0412345678 matches 0412 345 678.
      const digits = q.replace(/\D/g, '');
      // v210 review: and the service it was booked as ("flea").
      const service = window.Services ? window.Services.labelFor(job) : '';
      return String(job.name || '').toLowerCase().includes(q)
        || (job.address || '').toLowerCase().includes(q)
        || (!!service && service.toLowerCase().includes(q))
        || (digits.length >= 3 && (job.clientPhone || '').replace(/\D/g, '').includes(digits));
    });
    // Most overdue first — the list should answer "what am I behind on?".
    if (jobStatusFilter === 'due') {
      filtered = filtered.slice().sort((a, b) => (a.job.nextDueAt || 0) - (b.job.nextDueAt || 0));
    }

    jobListEl.innerHTML = '';
    if (jobsCache.length === 0) {
      // First sync still fetching and nothing here yet: the jobs are on their way, so
      // show placeholders rather than telling someone with a full diary they have none.
      if (window.SyncState && window.SyncState.isFirstSync()) {
        jobListEl.appendChild(window.SyncState.skeletonCards(3));
        hide(jobEmptyEl);
      } else {
        jobEmptyEl.textContent = 'No jobs yet. Tap "+ New Job" to start your first inspection.';
        show(jobEmptyEl);
      }
    } else if (filtered.length === 0) {
      jobEmptyEl.textContent = 'No jobs match your search or filter. ';
      // A leftover search or filter that hides every job looks exactly like lost
      // jobs, so the way out is on the screen rather than something to remember.
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.id = 'job-filters-clear';
      clearBtn.className = 'link-btn';
      clearBtn.textContent = 'Show all jobs';
      clearBtn.addEventListener('click', () => {
        jobSearchQuery = '';
        jobSearchInput.value = '';
        jobStatusFilter = 'all';
        jobTechnicianFilter = 'all';
        jobStatusFilters.querySelectorAll('.status-filter-chip').forEach((chip) => chip.classList.toggle('active', chip.dataset.status === 'all'));
        applyJobListFilters();
      });
      jobEmptyEl.appendChild(clearBtn);
      show(jobEmptyEl);
    } else {
      hide(jobEmptyEl);
    }

    const drawn = filtered.slice(0, jobsShown);
    for (const { job, count } of drawn) {
      const li = document.createElement('li');
      li.className = 'job-item';
      li.dataset.job = job.id;
      li.innerHTML = `
        <span class="job-item-top">
          <span class="job-item-name"></span>
          <span class="status-badge status-${HtmlSafe.token(job.status, 'new')} small"></span>
        </span>
        <span class="job-item-meta">
          <span class="job-item-type"></span>
          <span class="job-item-date"></span>
          <span class="job-item-photos">${photosText(count)}</span>
        </span>
      `;
      // A job with no name (an old import, or a synced row) must still be tappable.
      li.querySelector('.job-item-name').textContent = job.name || job.address || 'Unnamed job';
      li.querySelector('.status-badge').textContent = DB.jobStatusLabel(job);
      // v210: the service it was booked as, with its diary colour. A job made
      // before services keeps the label it always had.
      const serviceName = window.Services ? window.Services.labelFor(job) : '';
      const typeEl = li.querySelector('.job-item-type');
      if (serviceName) {
        const dot = document.createElement('span');
        dot.className = 'svc-dot';
        dot.setAttribute('aria-hidden', 'true');
        dot.style.setProperty('--svc', window.Services.colourVar(job));
        typeEl.append(dot, document.createTextNode(serviceName));
        typeEl.classList.add('job-item-service');
      } else {
        typeEl.textContent = job.jobType === 'pest_treatment' ? '🧪 Pest Treatment'
          : (job.preferredDocumentType === 'termite_monitoring' ? '📍 Monitoring' : '🐜 Termite');
      }
      // A booked job already says when, in the badge on the right, so only the
      // address goes here. An unbooked one says when it was added, which is the
      // only date it has.
      const booked = typeof job.scheduledAt === 'number' && job.scheduledAt > 0;
      li.querySelector('.job-item-date').textContent = booked ? (job.address || '') : addressAndWhen(job);

      if (showTechnicianTags) {
        const tag = document.createElement('span');
        tag.className = 'job-item-technician';
        tag.textContent = job.assignedTo ? (window.technicianDisplayName ? window.technicianDisplayName(job.assignedTo) : job.assignedTo) : 'Unassigned';
        li.querySelector('.job-item-top').appendChild(tag);
      }

      // A booking is more actionable than a due date, so it wins the badge
      // slot while the job is still outstanding. Once the job is finished the
      // booking is just history: the technician turned up and did the work, so
      // a past appointment must never be labelled "Missed", and the useful
      // thing to surface instead is when the property is next due.
      const finished = job.status === 'completed';
      const due = dueInfo(job);

      if (job.scheduledAt && !(finished && due)) {
        const when = new Date(job.scheduledAt);
        // Calendar days, not hours rounded (v208): at 11:26pm a job at 9am
        // tomorrow is 9.5 hours away, which rounded to 0 and said "Today".
        const nowDate = new Date();
        const days = Math.round((new Date(when.getFullYear(), when.getMonth(), when.getDate())
          - new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate())) / 86400000);
        const late = days < 0 && !finished && (job.status || 'new') === 'new';
        const badge = document.createElement('span');
        badge.className = 'due-badge ' + (late ? 'due-overdue' : days < 0 ? 'due-later' : days <= 7 ? 'due-soon' : 'due-later');
        const h = when.getHours();
        const time = `${h % 12 === 0 ? 12 : h % 12}${when.getMinutes() ? ':' + String(when.getMinutes()).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
        badge.textContent = days === 0 ? `Today ${time}`
          : days === 1 ? `Tomorrow ${time}`
          : late ? `Missed ${fmtDate(job.scheduledAt)}`
          : days < 0 ? fmtDate(job.scheduledAt)
          : `${fmtDate(job.scheduledAt)} ${time}`;
        li.querySelector('.job-item-top').appendChild(badge);
      }

      if (due && (finished || !job.scheduledAt)) {
        const badge = document.createElement('span');
        badge.className = `due-badge due-${due.level}`;
        badge.textContent = due.label;
        li.querySelector('.job-item-top').appendChild(badge);
      }
      // Where a subcontractor's report is up to: submitted, sent back or
      // reviewed. Not awaited; it adds a line when it has something to say.
      if (window.Subcontractor && window.Subcontractor.decorateJobItem) window.Subcontractor.decorateJobItem(li, job);
      window.Common.opens(li, () => showJobView(job.id));
      jobListEl.appendChild(li);
    }
    if (filtered.length > jobsShown) {
      const more = document.createElement('li');
      more.className = 'job-list-more';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'job-list-more';
      btn.className = 'btn full';
      const left = filtered.length - jobsShown;
      btn.textContent = `Show ${Math.min(JOBS_AT_ONCE, left)} more (${left} not shown)`;
      btn.addEventListener('click', () => {
        const at = jobsShown;
        jobsShown += JOBS_AT_ONCE;
        applyJobListFilters({ keep: true });
        const next = jobListEl.querySelectorAll('.job-item')[at];
        if (next) next.focus({ preventScroll: true });
      });
      more.appendChild(btn);
      jobListEl.appendChild(more);
    }
    fillPhotoCounts(drawn.filter((x) => x.count === null)).catch(() => {});
  }

  // When a sync starts or finishes, an empty list may need to swap its
  // placeholders for the jobs that just arrived (or the other way round).
  document.addEventListener('scope-sync-state', () => {
    if (!viewJobList.classList.contains('hidden') && jobsCache.length === 0) renderJobList();
  });
  // v213 review (C2): the server kept someone else's change to a job (sync.js
  // put their name back on this phone): the list and an open job show it.
  document.addEventListener('scope-job-refused', async (e) => {
    const id = e && e.detail ? e.detail.jobId : null;
    try {
      if (!viewJobList.classList.contains('hidden')) await renderJobList();
      if (id && currentJobId === id) await renderAssignedToButton(await DB.getJob(id));
    } catch (err) { /* drawn next time */ }
  });

  jobSearchInput.addEventListener('input', () => {
    jobSearchQuery = jobSearchInput.value;
    applyJobListFilters();
  });

  jobStatusFilters.addEventListener('click', (e) => {
    const btn = e.target.closest('.status-filter-chip');
    if (!btn) return;
    jobStatusFilter = btn.dataset.status;
    jobStatusFilters.querySelectorAll('.status-filter-chip').forEach((el) => el.classList.toggle('active', el === btn));
    applyJobListFilters();
  });

  // Delegated the same way, but the chips themselves are rebuilt by
  // renderTechnicianFilters on every render (the list of technicians can
  // change), so this listens on the container rather than on buttons that
  // may no longer exist by the time someone taps one.
  jobTechnicianFilters.addEventListener('click', (e) => {
    const btn = e.target.closest('.status-filter-chip');
    if (!btn) return;
    jobTechnicianFilter = btn.dataset.technician;
    applyJobListFilters();
  });

  openArchiveBtn.addEventListener('click', () => ReportUI.openArchive());

  const openSchedulerBtn = document.getElementById('open-scheduler-btn');
  if (openSchedulerBtn) {
    openSchedulerBtn.addEventListener('click', () => {
      if (window.Scheduler) window.Scheduler.open();
      else toast('Scheduler is still loading — try again in a moment.');
    });
  }

  // v213 (D6): New Job opened from a free slot in the diary carries that
  // slot: { scheduledAt, person, from: 'diary' }. person is undefined when
  // the diary was not showing whose column it was, '' for the Unassigned
  // column. Cleared every time New Job opens or closes, so nothing from one
  // slot is left on the next job.
  let newJobFrom = null;
  // v214: New Job opened for one client (Follow-ups' Book on a client whose
  // next due date came from a contact import): the job is linked to that
  // client even when it has no phone or email to match by. Cleared every
  // time New Job opens.
  let newJobClientId = null;
  const pad2 = (n) => String(n).padStart(2, '0');
  function showNewJobFor() {
    let line = document.getElementById('job-form-for');
    const person = newJobFrom ? newJobFrom.person : undefined;
    const T = window.Team;
    // v213 (D7): with "Who is doing it?" on the form, its chips say whose
    // it is; this line would say it twice.
    const say = person !== undefined && T && newJobFrom.team && !document.getElementById('job-form-who');
    if (!say) { if (line) line.remove(); return; }
    if (!line) {
      line = document.createElement('p');
      line.id = 'job-form-for';
      line.className = 'job-form-for';
      const anchor = document.getElementById('job-scheduled-date');
      const row = anchor ? anchor.closest('.row') : null;
      if (row && row.parentNode === jobForm) jobForm.insertBefore(line, row.nextSibling);
      else jobForm.appendChild(line);
    }
    line.textContent = person ? `👤 For ${T.label(person)}` : '👤 Not assigned to anyone yet';
  }

  // v213 review (U13): made from a free slot in the diary, the form says so
  // at its top, where it is seen first. On a PC the day, the time and the
  // person it filled in were below the fold, under the services.
  function showNewJobFrom() {
    let line = document.getElementById('job-form-from');
    if (!newJobFrom || newJobFrom.from !== 'diary' || !newJobFrom.scheduledAt) { if (line) line.remove(); return; }
    if (!line) {
      line = document.createElement('p');
      line.id = 'job-form-from';
      line.className = 'job-form-from';
      jobForm.insertBefore(line, jobForm.firstChild);
    }
    const d = new Date(newJobFrom.scheduledAt);
    const day = d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
    const h = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12;
    const time = `${h}${d.getMinutes() ? `:${pad2(d.getMinutes())}` : ''}${d.getHours() < 12 ? 'am' : 'pm'}`;
    const T = window.Team;
    const p = lowerEmail(newJobFrom.person);
    const who = newJobFrom.team && newJobFrom.person !== undefined && T
      ? (p ? (p === T.me() ? 'You' : (T.chipName ? T.chipName(p) : T.shortName(p))) : 'Unassigned') : '';
    line.textContent = `📅 From the diary: ${day}, ${time}${who ? ` · ${who}` : ''}`;
  }

  // v213 (D7): "Who is doing it?" on New Job, with a team (team.js): one row
  // of chips, a technician each and Unassigned. A technician is offered
  // themselves and Unassigned, the only two the server keeps from them
  // (team.js canReassign), and starts on themselves: no extra tap. The owner
  // starts on the person of the diary column they came from, else whoever
  // they picked last on this device. Hidden for a subcontractor and for a
  // business with one technician (v212's form).
  // v213 review (P4, U17): with neither, the owner starts on "You", as v212
  // made every new job its maker's (db.js addJob), not on Unassigned: a job
  // nobody has can be changed, taken and invoiced by any technician, and
  // the owner's own jobs dropped off "Mine". The last pick is kept only
  // when a chip was tapped and the job made (a chip tapped and Cancelled is
  // not a choice), and picking someone else says they will be emailed (P2).
  const NEW_JOB_WHO_KEY = 'scope.newjob.who.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  const lowerEmail = (s) => String(s == null ? '' : s).trim().toLowerCase();
  // The chips' choice: an email, '' for Unassigned, or undefined with no
  // chips (the job is whoever made it, as before).
  let newJobWho;
  // A chip was tapped on this form (its pick is kept for next time on Create).
  let newJobWhoTapped = false;
  function newJobWhoOptions() {
    const T = window.Team;
    if (!T || isSubUser()) return null;
    // The list not drawn yet (New Job straight from a PC's Home): the team
    // team.js last saw.
    const jobs = jobsCache.length ? jobsCache.map((x) => x.job) : undefined;
    if (!T.isTeamMode(jobs)) return null;
    const mine = T.me();
    // You first, then the others by name, then Unassigned. v213 review (N5):
    // the owner is offered the team, not everyone who ever had a job.
    const people = T.amAdmin() ? T.technicians(jobs, { onTeamOnly: true }).map((t) => t.email) : (mine ? [mine] : []);
    people.sort((a, b) => (b === mine) - (a === mine));
    // v213 review (U2): from the column of someone who is not a technician
    // (a subcontractor), that person too, so the job is theirs as the
    // column said, not quietly nobody's.
    const slot = newJobFrom && newJobFrom.team ? lowerEmail(newJobFrom.person) : '';
    if (slot && T.amAdmin() && !people.includes(slot)) people.push(slot);
    // v217: a new job is made, not taken: never limited by "Can take jobs
    // nobody is assigned to" (team.js canGiveNew).
    const may = T.canGiveNew || ((p) => T.canReassign({ assignedTo: '' }, p));
    return people.concat(['']).filter((p) => may(p));
  }
  function newJobWhoDefault(options) {
    const T = window.Team;
    // A free slot in someone's column: theirs (or nobody's, from Unassigned).
    if (newJobFrom && newJobFrom.team && newJobFrom.person !== undefined && options.includes(lowerEmail(newJobFrom.person))) return lowerEmail(newJobFrom.person);
    if (!T.amAdmin()) return options.includes(T.me()) ? T.me() : '';
    let last = null;
    try { last = localStorage.getItem(NEW_JOB_WHO_KEY); } catch (e) { last = null; }
    if (last !== null) {
      const v = last === 'none' ? '' : last;
      if (options.includes(v)) return v;
    }
    const mine = T.me();
    return mine && options.includes(mine) ? mine : '';
  }
  // Under the chips: who will be told about the job (v213 review, P2).
  function sayNewJobWhoTold(row) {
    const T = window.Team;
    let note = row.querySelector('#job-form-who-told');
    const words = T && T.tellWords ? T.tellWords(newJobWho) : '';
    if (!words) { if (note) note.remove(); return; }
    if (!note) {
      note = document.createElement('p');
      note.id = 'job-form-who-told';
      note.className = 'job-form-who-told';
      note.setAttribute('role', 'status');
      row.appendChild(note);
    }
    note.textContent = words.replace(/ about it\.$/, ' about this job.');
  }
  function renderNewJobWho() {
    let row = document.getElementById('job-form-who');
    const options = newJobWhoOptions();
    if (!options || options.length < 2) {
      newJobWho = undefined;
      if (row) row.remove();
      return;
    }
    const T = window.Team;
    newJobWho = newJobWhoDefault(options);
    newJobWhoTapped = false;
    if (!row) {
      row = document.createElement('div');
      row.id = 'job-form-who';
      row.className = 'job-form-who';
      const anchor = document.getElementById('job-scheduled-date');
      const dateRow = anchor ? anchor.closest('.row') : null;
      if (dateRow && dateRow.parentNode === jobForm) jobForm.insertBefore(row, dateRow.nextSibling);
      else { const notes = jobNotesAnchor(); jobForm.insertBefore(row, notes && notes.parentNode === jobForm ? notes : null); }
    }
    row.textContent = '';
    const label = document.createElement('div');
    label.className = 'field-label';
    label.id = 'job-form-who-label';
    label.textContent = 'Who is doing it?';
    const chips = document.createElement('div');
    chips.className = 'team-chips job-form-who-chips';
    chips.setAttribute('role', 'radiogroup');
    chips.setAttribute('aria-labelledby', 'job-form-who-label');
    const mine = T.me();
    for (const person of options) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'team-chip' + (person === newJobWho ? ' active' : '');
      b.dataset.person = person;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(person === newJobWho));
      const dot = document.createElement('span');
      dot.className = `team-dot${person ? '' : ' team-dot-none'}`;
      dot.setAttribute('aria-hidden', 'true');
      if (person) { dot.textContent = T.initialsFor(person); dot.style.setProperty('--person', T.colourFor(person)); }
      const words = document.createElement('span');
      words.className = 'team-chip-name';
      words.textContent = !person ? 'Unassigned' : (person === mine ? 'You' : (T.chipName ? T.chipName(person) : T.shortName(person)));
      b.setAttribute('aria-label', !person ? 'Unassigned: nobody yet' : (person === mine ? `You (${T.label(person)})` : T.label(person)));
      b.append(dot, words);
      b.addEventListener('click', () => {
        newJobWho = person;
        newJobWhoTapped = true;
        chips.querySelectorAll('.team-chip').forEach((c) => {
          const on = c.dataset.person === person;
          c.classList.toggle('active', on);
          c.setAttribute('aria-checked', String(on));
        });
        sayNewJobWhoTold(row);
      });
      chips.appendChild(b);
    }
    row.append(label, chips);
    sayNewJobWhoTold(row);
  }
  // The owner's pick, kept for next time on this device: only a chip tapped
  // on a job that was made (v213 review, U17).
  function keepNewJobWho(chosen) {
    const T = window.Team;
    if (!newJobWhoTapped || chosen === undefined || !T || !T.amAdmin()) return;
    try { localStorage.setItem(NEW_JOB_WHO_KEY, chosen || 'none'); } catch (e) { /* this visit only */ }
  }
  // For the suite: what the chips would give the job.
  window.newJobWho = () => newJobWho;

  // v218 (G38): once the business has subcontractors, the notes box says
  // that one given this job reads them word for word (job-details.js).
  function renderNewJobNotesHint() {
    let hint = document.getElementById('job-notes-sub-hint');
    const text = window.JobDetails && window.JobDetails.subNotesLine ? window.JobDetails.subNotesLine(null) : '';
    if (!text) { if (hint) hint.remove(); return; }
    if (!hint) {
      hint = document.createElement('p');
      hint.id = 'job-notes-sub-hint';
      hint.className = 'calendar-feed-hint job-notes-sub-note';
      jobNotesAnchor().insertAdjacentElement('afterend', hint);
    }
    hint.textContent = text;
  }

  function openNewJobForm(prefill) {
    newJobFrom = prefill && prefill.scheduledAt ? { ...prefill } : null;
    newJobClientId = null;
    newJobQuoteId = null;
    newJobBuild = null;
    forgetNewJobOrder();
    showNewJobQuote(null);
    showNewJobOrder(null);
    fitNewJobNotes(0);
    jobNameInput.value = '';
    jobAddressInput.value = '';
    jobPhoneInput.value = '';
    jobEmailInput.value = '';
    jobNotesInput.value = '';
    if (returningClientPanel) { returningClientPanel.classList.add('hidden'); returningClientPanel.innerHTML = ''; }
    resetNewJobLocations();
    const schedDate = document.getElementById('job-scheduled-date');
    const schedTime = document.getElementById('job-scheduled-time');
    if (schedDate) schedDate.value = '';
    if (schedTime) schedTime.value = '09:00';
    if (newJobFrom) {
      const d = new Date(newJobFrom.scheduledAt);
      if (schedDate) schedDate.value = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      if (schedTime) schedTime.value = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
    renderNewJobWho();
    renderNewJobNotesHint();
    showNewJobFor();
    showNewJobFrom();
    selectedAddressCoords = null;
    selectedJobType = 'termite';
    selectedDocType = 'timber_pest_inspection';
    selectedServiceId = '';
    // v210: the business's services (services.js), the last one picked on
    // this device first and selected. A page without services.js keeps the
    // three chips in index.html, exactly as before.
    const service = window.Services && jobTypePicker ? window.Services.renderPicker(jobTypePicker) : null;
    if (service) {
      useService(service);
    } else if (jobTypePicker) {
      jobTypePicker.querySelectorAll('.job-type-chip').forEach((chip) => {
        chip.classList.toggle('active', chip.dataset.docType === selectedDocType);
      });
    }
    const agreeBox = document.getElementById('job-agreement');
    if (agreeBox) agreeBox.checked = true;
    syncAgreementRow();
    hideAddressSuggestions();
    show(jobForm);
    markNewJobFormStart();
    jobNameInput.focus();
    // v230: "Make a quote instead" (quotes-ui.js), for work not booked yet.
    if (window.QuotesUI && window.QuotesUI.offerOnNewJob) window.QuotesUI.offerOnNewJob(jobForm);
  }
  newJobBtn.addEventListener('click', () => openNewJobForm(null));

  // v218 (30-user test, B04): what the form held when it opened, so Cancel,
  // Esc and the phone's Back can tell whether anything was typed since. A
  // half-typed booking was thrown away without a word, with a caller waiting.
  let newJobFormStart = null;
  function newJobFormValues() {
    const d = document.getElementById('job-scheduled-date');
    const t = document.getElementById('job-scheduled-time');
    return [jobNameInput, jobAddressInput, jobPhoneInput, jobEmailInput, jobNotesInput, d, t]
      .map((el) => (el ? String(el.value || '').trim() : '')).join('\u0001');
  }
  function markNewJobFormStart() { newJobFormStart = newJobFormValues(); }
  function newJobFormTyped() {
    return !jobForm.classList.contains('hidden') && newJobFormStart !== null && newJobFormValues() !== newJobFormStart;
  }
  // The client's details: what "+ New job here" keeps (F02).
  function newJobFormHasClient() {
    return [jobNameInput, jobAddressInput, jobPhoneInput, jobEmailInput, jobNotesInput]
      .some((el) => el && String(el.value || '').trim());
  }
  window.newJobFormTyped = newJobFormTyped;

  // v213 (D6): "+ New job here" from a free slot in the diary. The form is
  // on the job list, so it opens there with the day, the time and (with a
  // team) whose column it was filled in. Cancel, or the phone's Back,
  // returns to the diary with nothing made.
  // F02: the diary slot's day, time and person on the form as it stands.
  function useNewJobSlot(prefill) {
    newJobFrom = { ...prefill };
    const d = new Date(newJobFrom.scheduledAt);
    const schedDate = document.getElementById('job-scheduled-date');
    const schedTime = document.getElementById('job-scheduled-time');
    if (schedDate) schedDate.value = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    if (schedTime) schedTime.value = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    renderNewJobWho();
    showNewJobFor();
    showNewJobFrom();
    syncAgreementRow();
    show(jobForm);
  }
  window.openNewJobAt = function openNewJobAt(prefill) {
    if (!prefill || !prefill.scheduledAt) return;
    // v218 (30-user test, F02): a booking already half typed (the caller's
    // name, phone, address) keeps it all: the slot changes only the day, the
    // time and the person. It used to empty the form.
    const keep = !jobForm.classList.contains('hidden') && newJobFormHasClient();
    showJobListView();
    if (keep) useNewJobSlot({ ...prefill, from: prefill.from || 'diary' });
    else openNewJobForm({ ...prefill, from: prefill.from || 'diary' });
    // The form itself at the top of the screen, not the list's reminders.
    if (jobForm && jobForm.scrollIntoView) jobForm.scrollIntoView({ block: 'start' });
    // The form opens where the finger was: the second tap of a double tap
    // must not land on it (dialog.js, v211).
    if (window.Dialog && window.Dialog.armTapGuard) {
      window.Dialog.armTapGuard();
      // v213 review (M6): nor take the cursor out of the client name. The
      // guard drops the second tap's click, but its press had already moved
      // the cursor to whatever was under it (a service, "More services").
      const keepCursor = (e) => { if (window.Dialog.swallowsTap && window.Dialog.swallowsTap(e)) e.preventDefault(); };
      document.addEventListener('mousedown', keepCursor, true);
      setTimeout(() => document.removeEventListener('mousedown', keepCursor, true), 1200);
    }
  };
  // v214: New Job filled in for one client (Follow-ups' Book on a client
  // with no job yet). The billing address is used as the property only for
  // an owner or a client whose type is not set: an agent's or strata
  // manager's address is not where the work is. The job is linked to the
  // client as it is saved. Nothing is sent by opening it.
  window.openNewJobForClient = function openNewJobForClient(client) {
    if (!client || !client.id) return;
    showJobListView();
    openNewJobForm(null);
    newJobClientId = client.id;
    jobNameInput.value = client.name || '';
    jobPhoneInput.value = client.phone || '';
    jobEmailInput.value = client.email || '';
    if (!client.contactType || client.contactType === 'owner') jobAddressInput.value = client.address || '';
    // Filled in for them, not typed: Cancel asks only about what is typed next.
    markNewJobFormStart();
    // v227: their locations, one tap each.
    refreshNewJobLocations();
    if (jobForm && jobForm.scrollIntoView) jobForm.scrollIntoView({ block: 'start' });
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  };
  window.newJobClientId = () => newJobClientId;

  // v230: New Job for a quote the client accepted (quotes-ui.js "Book it"):
  // their name, phone, email and the place, the service of the quote's
  // first line, and the quote's number in the notes. Saving the job marks
  // the quote Booked (quotes.js bookedAs), and the job's invoice starts from
  // the quote's lines (invoice-ui.js).
  let newJobQuoteId = null;
  window.openNewJobForQuote = async function openNewJobForQuote(quote) {
    if (!quote || !quote.id) return;
    const client = quote.clientId ? await DB.getClient(quote.clientId).catch(() => null) : null;
    showJobListView();
    openNewJobForm(null);
    newJobQuoteId = quote.id;
    newJobClientId = client ? client.id : null;
    jobNameInput.value = quote.clientName || (client && client.name) || '';
    jobPhoneInput.value = quote.clientPhone || (client && client.phone) || '';
    jobEmailInput.value = quote.clientEmail || (client && client.email) || '';
    jobAddressInput.value = quote.propertyAddress || '';
    const first = (quote.lineItems || []).find((l) => l && l.serviceId && window.Services && window.Services.get(l.serviceId));
    const service = first ? window.Services.get(first.serviceId) : null;
    if (service) {
      useService(service);
      if (jobTypePicker) {
        jobTypePicker.querySelectorAll('.job-type-chip').forEach((chip) => {
          const on = chip.dataset.serviceId === service.id;
          chip.classList.toggle('active', on);
          if (chip.hasAttribute('role')) chip.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      }
      syncAgreementRow();
    }
    const what = (quote.lineItems || []).map((l) => String((l && l.description) || '').trim()).filter(Boolean).slice(0, 4).join('; ');
    jobNotesInput.value = `Quote ${quote.number || ''} accepted.${what ? ` ${what}` : ''}`.replace('  ', ' ').slice(0, 1000);
    showNewJobQuote(quote);
    if (window.QuotesUI && window.QuotesUI.offerOnNewJob) window.QuotesUI.offerOnNewJob(jobForm);
    // Filled in for them, not typed: Cancel asks only about what is typed next.
    markNewJobFormStart();
    refreshNewJobLocations();
    if (jobForm && jobForm.scrollIntoView) jobForm.scrollIntoView({ block: 'start' });
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  };
  window.newJobQuoteId = () => newJobQuoteId;

  // v239: New Job for one stage of a new build (builds-ui.js "Book
  // post-slab"): the builder (not for the inspection, which the owner who
  // moved in books), the place, the service, and a note saying which stage
  // ("New build: post-slab (Part B). Lot 112."), which is how the board
  // knows the job is that stage. Cancel goes back to the board; once saved,
  // the job's Back does. Nothing is sent by opening it.
  let newJobBuild = null;
  window.openNewJobForBuild = async function openNewJobForBuild(plan) {
    if (!plan || !plan.address) return;
    // v239 review (R3-3): a booking half typed and left (the phone rang,
    // Diary was tapped) is not wiped by coming back the way it was made.
    // The same stage of the same build: shown again as it was left.
    // Another booking half typed: asked first, as Cancel asks.
    if (newJobFormTyped()) {
      const same = !!newJobBuild && newJobBuild.stage === plan.stage && newJobBuild.buildKey === (plan.buildKey || '');
      let keep = same;
      if (!same) {
        keep = !(await window.Dialog.confirm('What you have typed for this booking will be lost.', {
          title: 'Discard this booking?', okLabel: 'Discard', cancelLabel: 'Keep editing', danger: true,
        }));
      }
      if (keep) {
        showJobListView();
        show(jobForm);
        if (jobForm && jobForm.scrollIntoView) jobForm.scrollIntoView({ block: 'start' });
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        return;
      }
    }
    const client = plan.clientId ? await DB.getClient(plan.clientId).catch(() => null) : null;
    showJobListView();
    openNewJobForm(null);
    newJobBuild = { stage: plan.stage, buildKey: plan.buildKey || '' };
    newJobClientId = client ? client.id : null;
    jobNameInput.value = plan.name || (client && client.name) || '';
    jobPhoneInput.value = plan.phone || (client && client.phone) || '';
    jobEmailInput.value = plan.email || (client && client.email) || '';
    jobAddressInput.value = plan.address;
    jobNotesInput.value = String(plan.notes || '').slice(0, 1000);
    const service = plan.serviceId && window.Services ? window.Services.get(plan.serviceId) : null;
    if (service) {
      useService(service);
      if (jobTypePicker) {
        jobTypePicker.querySelectorAll('.job-type-chip').forEach((chip) => {
          const on = chip.dataset.serviceId === service.id;
          chip.classList.toggle('active', on);
          // Shown even when it is one of the phone's "More services".
          if (on) chip.classList.remove('hidden');
          if (chip.hasAttribute('role')) chip.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      }
    } else {
      selectedServiceId = '';
      selectedJobType = plan.jobType === 'pest_treatment' ? 'pest_treatment' : 'termite';
      selectedDocType = plan.documentType || 'termite_certificate';
      if (jobTypePicker) {
        jobTypePicker.querySelectorAll('.job-type-chip').forEach((chip) => {
          const on = !chip.dataset.serviceId && chip.dataset.docType === selectedDocType;
          chip.classList.toggle('active', on);
          if (chip.hasAttribute('role')) chip.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      }
    }
    syncAgreementRow();
    // Filled in for them, not typed: Cancel asks only about what is typed next.
    markNewJobFormStart();
    refreshNewJobLocations();
    if (jobForm && jobForm.scrollIntoView) jobForm.scrollIntoView({ block: 'start' });
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  };
  window.newJobBuild = () => (newJobBuild ? { ...newJobBuild } : null);

  // v240: New Job for an inspection an agent ordered from their client page
  // (client-orders.js "Book it"): the agent as the client (their name,
  // phone and email from their record), the address, the service ordered,
  // and in the notes who ordered it, the days that suit and how to get in.
  // No time is filled in: the office picks it. Saving the job marks the
  // order booked (ClientOrders.bookedAs); Cancel leaves it waiting. A new
  // address is offered as one of their locations by New Job itself (v227).
  // Nothing is sent by opening it.
  // v241: a time the agent asked for is filled in (with whoever was free
  // then on "Who is doing it?", for a team), and the line at the top says
  // so, or that it has been taken since (ClientOrders.takenWhy). Saving
  // asks about a clash as for any booking.
  let newJobOrderId = null;
  // v240 review R1-2: the Orders card shows Decline again once New Job is
  // no longer open for the order (it is hidden while it is).
  function forgetNewJobOrder() {
    const was = newJobOrderId;
    newJobOrderId = null;
    if (was) document.dispatchEvent(new CustomEvent('scope-client-orders'));
  }
  // v240 review R3-4: the order's lines (who ordered, the days, how to get
  // in, their notes) all show without scrolling inside the box; back to its
  // usual 2 rows for anything else. v240 verifier: 6 rows was too few at
  // 390 px for an order with a few lines of notes; it grows to fit, up to
  // NOTES_ORDER_ROWS (only the longest notes scroll inside it then).
  const NOTES_ORDER_ROWS = 12;
  function fitNewJobNotes(max) {
    if (!jobNotesInput) return;
    jobNotesInput.rows = 2;
    if (!max) return;
    for (let r = 3; r <= max && jobNotesInput.scrollHeight > jobNotesInput.clientHeight + 1; r++) jobNotesInput.rows = r;
  }
  window.openNewJobForOrder = async function openNewJobForOrder(order) {
    if (!order || !order.id || !order.address) return;
    // A booking half typed and left: the same order is shown again as it
    // was left; another booking half typed is asked about first (as v239).
    if (newJobFormTyped()) {
      let keep = newJobOrderId === order.id;
      if (!keep) {
        keep = !(await window.Dialog.confirm('What you have typed for this booking will be lost.', {
          title: 'Discard this booking?', okLabel: 'Discard', cancelLabel: 'Keep editing', danger: true,
        }));
      }
      if (keep) {
        showJobListView();
        show(jobForm);
        if (jobForm && jobForm.scrollIntoView) jobForm.scrollIntoView({ block: 'start' });
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        return;
      }
    }
    const client = order.clientId ? await DB.getClient(order.clientId).catch(() => null) : null;
    const asked = Number(order.requestedAt) > 0 ? Number(order.requestedAt) : null;
    let taken = '';
    if (asked && window.ClientOrders && window.ClientOrders.takenWhy) {
      try { taken = await window.ClientOrders.takenWhy(order); } catch (e) { taken = ''; }
    }
    showJobListView();
    // v241: the time asked for, as a free slot in the diary fills it in
    // (from: 'order', so Cancel does not go back to the diary).
    // Who was free then goes on "Who is doing it?" only where this phone
    // runs a team diary too.
    let who = lowerEmail(order.requestedTech);
    try { if (who && !(window.Team && window.Team.isTeamMode && window.Team.isTeamMode(await DB.getJobs()))) who = ''; } catch (e) { who = ''; }
    openNewJobForm(asked ? { scheduledAt: asked, from: 'order', team: !!who, person: who || undefined } : null);
    newJobOrderId = order.id;
    newJobClientId = client ? client.id : null;
    jobNameInput.value = (client && client.name) || order.clientName || '';
    jobPhoneInput.value = (client && client.phone) || '';
    jobEmailInput.value = (client && client.email) || '';
    jobAddressInput.value = String(order.unit ? `${order.unit}, ${order.address}` : order.address).slice(0, 300);
    jobNotesInput.value = window.ClientOrders && window.ClientOrders.notesFor ? window.ClientOrders.notesFor(order) : '';
    const service = order.serviceId && window.Services ? window.Services.get(order.serviceId) : null;
    if (service) {
      useService(service);
      if (jobTypePicker) {
        jobTypePicker.querySelectorAll('.job-type-chip').forEach((chip) => {
          const on = chip.dataset.serviceId === service.id;
          chip.classList.toggle('active', on);
          // Shown even when it is one of the phone's "More services".
          if (on) chip.classList.remove('hidden');
          if (chip.hasAttribute('role')) chip.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      }
    }
    showNewJobOrder(order, client, taken);
    syncAgreementRow();
    fitNewJobNotes(NOTES_ORDER_ROWS);
    // Filled in for them, not typed: Cancel asks only about what is typed next.
    markNewJobFormStart();
    refreshNewJobLocations();
    if (jobForm && jobForm.scrollIntoView) jobForm.scrollIntoView({ block: 'start' });
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
  };
  window.newJobOrderId = () => newJobOrderId;
  function showNewJobOrder(order, client, taken) {
    let line = document.getElementById('job-form-order');
    if (!order) { if (line) line.remove(); return; }
    if (!line) {
      line = document.createElement('p');
      line.id = 'job-form-order';
      line.className = 'job-form-from';
      jobForm.insertBefore(line, jobForm.firstChild);
    }
    const who = (client && client.name) || order.clientName || '';
    // v241: the time they asked for, filled in below, or that it has gone.
    const O = window.ClientOrders;
    const asked = Number(order.requestedAt) > 0 && O && O.whenWords ? O.whenWords(order.requestedAt) : '';
    const what = `📥 Booking an order${who ? ` from ${who}` : ''}: ${order.serviceName || 'inspection'}.`;
    if (!asked) {
      line.textContent = `${what} Pick a time; saving marks the order booked.`;
      line.classList.remove('job-form-taken');
      return;
    }
    const gone = taken && O.TAKEN_WORDS ? O.TAKEN_WORDS[taken] || '' : '';
    line.textContent = gone
      ? `${what} They asked for ${asked}. ${gone} Saving marks the order booked.`
      : `${what} They asked for ${asked}, filled in below. Saving marks the order booked.`;
    line.classList.toggle('job-form-taken', !!gone);
  }
  function showNewJobQuote(quote) {
    let line = document.getElementById('job-form-quote');
    if (!quote) { if (line) line.remove(); return; }
    if (!line) {
      line = document.createElement('p');
      line.id = 'job-form-quote';
      line.className = 'job-form-from';
      jobForm.insertBefore(line, jobForm.firstChild);
    }
    line.textContent = `📝 Booking quote ${quote.number || ''}${quote.clientName ? ` for ${quote.clientName}` : ''}`;
  }
  // What New Job was opened from, for the suite and the team chips.
  window.newJobPrefill = () => (newJobFrom ? { ...newJobFrom } : null);

  function closeNewJobForm() {
    hide(jobForm);
    hideAddressSuggestions();
    newJobFormStart = null;
    const from = newJobFrom;
    newJobFrom = null;
    newJobClientId = null;
    newJobQuoteId = null;
    newJobBuild = null;
    forgetNewJobOrder();
    showNewJobQuote(null);
    showNewJobOrder(null);
    fitNewJobNotes(0);
    resetNewJobLocations();
    showNewJobFor();
    showNewJobFrom();
    // For desk.js: back to the PC screen New Job was opened from.
    document.dispatchEvent(new CustomEvent('scope:newjob-cancelled'));
    if (from && from.from === 'diary' && window.Scheduler && window.Scheduler.reopen) window.Scheduler.reopen();
  }
  // v230: closed without a question, for "Make a quote instead" (what was
  // typed goes onto the quote).
  window.closeNewJobFormQuietly = closeNewJobForm;
  // v218 (30-user test, B04): Cancel, Esc and the phone's Back (both press
  // this button, nav-history.js) ask before throwing a half-typed booking
  // away, starting on "Keep editing". Nothing typed: it just closes.
  let newJobDiscardAsking = false;
  jobFormCancel.addEventListener('click', async () => {
    if (newJobFormTyped()) {
      if (newJobDiscardAsking) return;
      newJobDiscardAsking = true;
      let discard = false;
      try {
        discard = await window.Dialog.confirm('What you have typed for this booking will be lost.', {
          title: 'Discard this booking?', okLabel: 'Discard', cancelLabel: 'Keep editing', danger: true,
        });
      } finally {
        newJobDiscardAsking = false;
      }
      if (!discard || jobForm.classList.contains('hidden')) return;
    }
    // v239: opened from the Builds board: back to it.
    const fromBuild = newJobBuild;
    closeNewJobForm();
    if (fromBuild && window.BuildsUI && window.BuildsUI.reopen) await window.BuildsUI.reopen();
  });

  // Recognising a returning customer without a client database: match the
  // phone/email being typed against every existing job's own contact
  // fields. Debounced the same way address autocomplete is — this runs on
  // every keystroke otherwise, and a 344-job business doesn't need that.
  let clientHistoryDebounceTimer = null;
  function scheduleClientHistoryCheck() {
    clearTimeout(clientHistoryDebounceTimer);
    clientHistoryDebounceTimer = setTimeout(() => {
      checkClientHistory();
      // v227: the client the phone or email belongs to, and their locations.
      refreshNewJobLocations();
    }, 400);
  }

  // ---------- v227: the client's locations on New Job ----------
  // Tal, 13 Dec 2026: "make sure that each client has a allowance for
  // multiple locations". Booking for a client already in Scope (opened for
  // them, or their phone or email typed), their locations are one tap each
  // and fill the property address; typing still works. An address they do
  // not have yet is offered (ticked, never forced) as a new location for
  // them, saved with the job. The client is found by the same rule the save
  // uses (createJobFromForm), so the location goes to the client the job is
  // linked to. Nothing is sent to anyone.
  const NEW_JOB_LOC_SHOWN = 6;
  let newJobLocClient = null;
  let newJobLocList = [];
  let newJobLocToken = 0;
  let newJobLocAll = false;
  let newJobLocTick = true;
  function resetNewJobLocations() {
    newJobLocToken++;
    newJobLocClient = null;
    newJobLocList = [];
    newJobLocAll = false;
    newJobLocTick = true;
    drawNewJobLocations();
  }
  async function refreshNewJobLocations() {
    const token = ++newJobLocToken;
    const C = window.Clients;
    let client = null;
    let list = [];
    try {
      if (!isSubUser() && C && C.locationsOf && !jobForm.classList.contains('hidden')) {
        if (newJobClientId) {
          client = await DB.getClient(newJobClientId);
        } else {
          const phone = jobPhoneInput.value.trim();
          const email = jobEmailInput.value.trim();
          if (phone || email) client = C.matchClient(await DB.getClients(), { phone, email });
        }
        if (client) list = C.locationsOf(client, await DB.getJobsForClient(client.id));
      }
    } catch (err) {
      client = null;
      list = [];
    }
    if (token !== newJobLocToken) return;
    if (!client || !newJobLocClient || newJobLocClient.id !== client.id) newJobLocAll = false;
    newJobLocClient = client || null;
    newJobLocList = list;
    drawNewJobLocations();
  }
  window.refreshNewJobLocations = refreshNewJobLocations;
  // Whether the typed address is a place this client has never had.
  function newJobAddressIsNew() {
    const C = window.Clients;
    const typed = jobAddressInput.value.trim();
    if (!newJobLocClient || !typed || !C || !C.addressKey) return false;
    const k = C.addressKey(typed);
    return !newJobLocList.some((l) => l.key === k) && !C.hasLocation(newJobLocClient, typed);
  }
  // v227 (review R2-6): the list is drawn while the phone or email is
  // being typed, between the address and the phone box, so the box being
  // typed in jumped down the screen (below a phone's keyboard). A box that
  // has the cursor is brought back into view after the list is drawn.
  function drawNewJobLocations() {
    const focused = document.activeElement;
    const watch = focused && focused !== document.body && jobForm.contains(focused)
      && !(focused.closest && focused.closest('#job-form-locations')) ? focused : null;
    const before = watch ? watch.getBoundingClientRect().top : 0;
    drawNewJobLocationsNow();
    if (!watch || !watch.isConnected) return;
    const after = watch.getBoundingClientRect().top;
    if (Math.abs(after - before) < 4) return;
    try { watch.scrollIntoView({ block: 'center' }); } catch (e) { /* old browser */ }
  }
  function drawNewJobLocationsNow() {
    let box = document.getElementById('job-form-locations');
    const C = window.Clients;
    const client = newJobLocClient;
    const offerSave = newJobAddressIsNew();
    if (!client || (!newJobLocList.length && !offerSave)) { if (box) box.remove(); return; }
    if (!box) {
      box = document.createElement('div');
      box.id = 'job-form-locations';
      box.className = 'job-form-locations';
      const field = jobAddressInput.closest('.address-field');
      if (field && field.parentNode === jobForm) jobForm.insertBefore(box, field.nextSibling);
      else jobForm.insertBefore(box, jobAddressInput.nextSibling);
    }
    box.textContent = '';
    const who = C.labelFor(client);
    if (newJobLocList.length) {
      const title = document.createElement('div');
      title.className = 'job-locations-title';
      title.id = 'job-locations-title';
      title.textContent = `Locations for ${who}: tap one to use it`;
      box.appendChild(title);
      const row = document.createElement('div');
      row.className = 'job-locations-chips';
      row.setAttribute('role', 'group');
      row.setAttribute('aria-labelledby', 'job-locations-title');
      const typedKey = C.addressKey(jobAddressInput.value);
      const shown = newJobLocAll ? newJobLocList : newJobLocList.slice(0, NEW_JOB_LOC_SHOWN);
      for (const loc of shown) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'job-location-chip';
        chip.dataset.locationKey = loc.key;
        const on = !!typedKey && typedKey === loc.key;
        chip.classList.toggle('active', on);
        chip.setAttribute('aria-pressed', on ? 'true' : 'false');
        const addr = document.createElement('span');
        addr.className = 'job-location-chip-address';
        addr.textContent = loc.address;
        const tag = document.createElement('span');
        tag.className = 'job-location-chip-tag';
        tag.textContent = loc.isMain ? 'Main address' : (loc.label || (loc.saved ? 'Saved location' : 'Visited before'));
        chip.append(addr, tag);
        chip.addEventListener('click', () => {
          jobAddressInput.value = loc.address;
          selectedAddressCoords = null;
          clearTimeout(addressDebounceTimer);
          hideAddressSuggestions();
          drawNewJobLocations();
        });
        row.appendChild(chip);
      }
      if (newJobLocList.length > NEW_JOB_LOC_SHOWN) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'link-btn job-locations-more';
        more.textContent = newJobLocAll ? 'Show fewer' : `Show all ${newJobLocList.length}`;
        more.addEventListener('click', () => { newJobLocAll = !newJobLocAll; drawNewJobLocations(); });
        row.appendChild(more);
      }
      box.appendChild(row);
    }
    if (offerSave) {
      const label = document.createElement('label');
      label.className = 'job-location-save-row';
      label.id = 'job-location-save-row';
      const tick = document.createElement('input');
      tick.type = 'checkbox';
      tick.id = 'job-location-save';
      tick.checked = newJobLocTick;
      tick.addEventListener('change', () => { newJobLocTick = tick.checked; });
      const words = document.createElement('span');
      words.textContent = `Save as a location for ${who}`;
      label.append(tick, words);
      box.appendChild(label);
    }
  }
  // What to save with the job, read before the form is reset: the client
  // and the new address, or null.
  function newJobLocationToSave() {
    if (!newJobLocClient || !newJobLocTick || !newJobAddressIsNew()) return null;
    if (!document.getElementById('job-location-save')) return null;
    return { clientId: newJobLocClient.id, address: jobAddressInput.value.trim() };
  }

  async function checkClientHistory() {
    if (!returningClientPanel) return;
    const phone = jobPhoneInput.value.trim();
    const email = jobEmailInput.value.trim();
    if (!phone && !email) {
      returningClientPanel.classList.add('hidden');
      returningClientPanel.innerHTML = '';
      return;
    }
    const history = await DB.findClientHistory({ phone, email });
    if (!history.length) {
      returningClientPanel.classList.add('hidden');
      returningClientPanel.innerHTML = '';
      return;
    }
    const rows = history.slice(0, 5).map((j) => {
      const date = new Date(j.createdAt).toLocaleDateString('en-AU', { month: 'short', year: 'numeric' });
      const type = (window.Services && window.Services.labelFor(j)) || (j.jobType === 'pest_treatment' ? 'Pest Treatment' : 'Termite');
      // Escaped (v210 review): a service name is typed by people and synced.
      return `<li>${escapeHtml(j.name)} — ${escapeHtml(type)} · ${escapeHtml(j.address || 'no address')} · ${date}</li>`;
    }).join('');
    returningClientPanel.innerHTML = `
      <div class="returning-client-title">↩ Returning client — ${history.length} previous job${history.length === 1 ? '' : 's'}</div>
      <ul class="returning-client-list">${rows}</ul>
      ${history.length > 5 ? `<div class="returning-client-more">+ ${history.length - 5} more</div>` : ''}
    `;
    returningClientPanel.classList.remove('hidden');
  }

  jobPhoneInput.addEventListener('input', scheduleClientHistoryCheck);
  jobEmailInput.addEventListener('input', scheduleClientHistoryCheck);

  // A second tap while the first is still writing used to make a second job AND a
  // second client record (the second tap looked for the client before the first had
  // saved it). One save at a time.
  let jobFormSaving = false;
  async function createJobFromForm() {
    const name = jobNameInput.value.trim();
    if (!name) { toast('Enter a job name'); jobNameInput.focus(); return; }
    // The same phone and email check as Edit details (break-it run, 28 Nov
    // 2026): this form saved "not-an-email" without a word, and Edit details
    // then refused it.
    if (window.JobDetails && window.JobDetails.validateField) {
      const problem = window.JobDetails.validateField({
        name, phone: jobPhoneInput.value, email: isSubUser() ? '' : jobEmailInput.value,
      });
      if (problem) {
        toast(problem.message);
        ({ name: jobNameInput, email: jobEmailInput, phone: jobPhoneInput })[problem.field].focus();
        return;
      }
    }
    const newScheduledAt = readScheduledAtFromForm();
    // How long, from the form (v163); an hour if the page has no such box.
    const newLength = window.BookingEdit ? window.BookingEdit.readNewJobLength() : 60;
    // The day's sanity (v186) and the clash question, for every booking path
    // in one place (scheduler.js confirmNoOverlap).
    // v213: the person of the diary column it came from, so the clash and
    // blocked-out questions are about their day, not the whole team's.
    const slotFrom = newJobFrom;
    const slotPerson = slotFrom && slotFrom.team ? slotFrom.person : undefined;
    // v213 (D7): "Who is doing it?" decides, when the form shows it (it
    // starts on the slot's person). undefined: whoever makes it, as before.
    const whoRow = document.getElementById('job-form-who');
    const chosen = whoRow && jobForm.contains(whoRow) && newJobWho !== undefined ? newJobWho
      : (slotPerson !== undefined ? lowerEmail(slotPerson) : undefined);
    if (newScheduledAt && window.Scheduler && window.Scheduler.confirmNoOverlap) {
      const clear = await window.Scheduler.confirmNoOverlap(null, newScheduledAt, newLength,
        chosen !== undefined ? { person: chosen } : undefined);
      if (!clear) return;
    }
    // A subcontractor starting a job for the business (v166): no client email
    // (the box is hidden, and the server would not keep one), no client
    // record, and nothing is sent to the client. The business sees the job
    // straight away and does all three.
    const asSub = isSubUser();
    const phone = jobPhoneInput.value.trim();
    const email = asSub ? '' : jobEmailInput.value.trim();

    // Find or create the client, so grouping happens without anybody having
    // to think about it. The returning-client panel on this form has already
    // matched them by phone or email; this is the same rule, writing the
    // result down instead of only showing it.
    //
    // Best effort: a job must never fail to save because a client record
    // could not be made. An unlinked job is a tidiness problem, a lost job is
    // not.
    // v227: a new address to keep as one of the client's locations.
    const keepLocation = asSub ? null : newJobLocationToSave();
    let clientId = null;
    try {
      // v214: opened for one client (window.openNewJobForClient).
      const forClient = !asSub && newJobClientId ? await DB.getClient(newJobClientId) : null;
      if (forClient) {
        clientId = forClient.id;
      } else if (!asSub && (phone || email)) {
        const existing = window.Clients
          ? window.Clients.matchClient(await DB.getClients(), { phone, email })
          : null;
        clientId = existing
          ? existing.id
          : (await DB.addClient({ name, phone, email })).id;
        // An offboarded customer booking again is a customer again (v162).
        if (existing && existing.archivedAt && window.FollowUpsUI) {
          await DB.saveClient(Object.assign({}, existing, { archivedAt: null, archivedReason: '' }));
          toast(`${existing.name || 'This client'} was a past client, and is back on your books.`);
        }
      }
    } catch (err) {
      console.warn('[app] could not link a client to this job:', err.message || err);
    }

    // Read before the form is hidden and reset.
    const agreeInput = document.getElementById('job-agreement');
    const wantsAgreement = !asSub && selectedDocType === 'timber_pest_inspection' && !!(agreeInput && agreeInput.checked);
    // v210: the service it was booked as, with its name at the time.
    const pickedService = selectedServiceId && window.Services ? window.Services.get(selectedServiceId) : null;

    const job = await DB.addJob({
      name,
      jobType: selectedJobType,
      preferredDocumentType: selectedDocType,
      address: jobAddressInput.value.trim(),
      addressLat: selectedAddressCoords ? selectedAddressCoords.lat : null,
      addressLng: selectedAddressCoords ? selectedAddressCoords.lng : null,
      notes: jobNotesInput.value.trim(),
      clientPhone: phone,
      clientEmail: email,
      clientId,
      scheduledAt: newScheduledAt,
      scheduledDurationMins: newLength,
      serviceId: pickedService ? pickedService.id : '',
      serviceName: pickedService ? pickedService.name : '',
    });
    // v227: saved for the client the job was linked to, and only that one.
    // Best effort, like the client link: the job is already saved.
    if (keepLocation && clientId && keepLocation.clientId === clientId && window.Clients && window.Clients.addSite) {
      try {
        const fresh = await DB.getClient(clientId);
        const added = fresh ? window.Clients.addSite(fresh, { address: keepLocation.address }) : null;
        if (added && added.added) await DB.saveClient(added.client);
      } catch (err) {
        console.warn('[app] could not save the location for this client:', err.message || err);
      }
    }
    resetNewJobLocations();
    // First next time on this device.
    if (pickedService) window.Services.rememberPick(pickedService.id);
    if (window.BookingEdit) window.BookingEdit.resetNewJobLength();
    // v213 (D6, D7): the person chosen (or the diary column it came from)
    // is given the job through the same path as the job's own "who" picker
    // (team.js): the same save, the same alert queued for someone else. The
    // blocked-out question was asked above with the clash check. Yourself
    // or nobody needs no "Assigned to" toast.
    newJobFrom = null;
    newJobClientId = null;
    // v230: booked from a quote: the quote reads Booked, with this job.
    const fromQuote = newJobQuoteId;
    newJobQuoteId = null;
    // v239: booked from the Builds board: the job's Back goes back there.
    const fromBuild = newJobBuild;
    newJobBuild = null;
    // v240: booked from an agent's order: the order reads Booked, with this job.
    const fromOrder = newJobOrderId;
    newJobOrderId = null;
    showNewJobQuote(null);
    showNewJobOrder(null);
    if (fromOrder && window.ClientOrders && window.ClientOrders.bookedAs) {
      // Marked here at once and sent in the background (v240 review R1-5).
      let marked = false;
      try { marked = await window.ClientOrders.bookedAs(fromOrder, job); } catch (err) {
        console.warn('[app] could not mark the order booked:', err.message || err);
      }
      // v240 review R1-2: said, so the same place is not booked twice.
      if (!marked) toast('The job is saved, but the order it came from is no longer on this device. Check it has not been booked twice.');
    }
    if (fromQuote && window.Quotes && window.Quotes.bookedAs) {
      try { await window.Quotes.bookedAs(fromQuote, job); } catch (err) {
        console.warn('[app] could not mark the quote booked:', err.message || err);
        // v230 review R1-1: said, so the same work is not booked twice.
        if (err && err.message) toast(err.message);
      }
    }
    showNewJobFor();
    showNewJobFrom();
    keepNewJobWho(chosen);
    if (chosen !== undefined && window.Team && lowerEmail(job.assignedTo) !== chosen) {
      // The clash question was asked above, about the chosen person's day.
      await window.Team.assignJob(job.id, chosen, { skipBlockedCheck: true, skipClashCheck: true, quiet: !chosen || chosen === window.Team.me() });
    }
    hide(jobForm);
    fitNewJobNotes(0);
    // v211 (button-mash run): the second tap of a double tap on Create Job
    // landed on the new job's Directions link and left the app. A tap on that
    // spot as the screens change under it is dropped (dialog.js).
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    await renderJobList();
    await showJobView(job.id);
    if (fromBuild && window.BuildsUI && currentJobId === job.id) jobReturn = () => window.BuildsUI.reopen();
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    // Asked, never sent on its own (v149): part of the job may be wrong.
    if (!asSub && job.scheduledAt && window.BookingNotice) {
      window.BookingNotice.offer(job, { agreement: wantsAgreement })
        .then(async () => {
          const fresh = await DB.getJob(job.id);
          if (fresh && currentJobId === job.id) renderBookingNotice(fresh);
        })
        .catch((err) => { if (window.ErrorLog) window.ErrorLog.note(err, 'booking: ask to send'); });
    }
  }

  jobFormSave.addEventListener('click', async () => {
    if (jobFormSaving) return;
    jobFormSaving = true;
    jobFormSave.disabled = true;
    try {
      await createJobFromForm();
    } finally {
      jobFormSaving = false;
      jobFormSave.disabled = false;
    }
  });

  // Emails the client that their appointment is booked. Deliberately fired
  // after the screen has already moved on, and never awaited by the save:
  // an email problem must not be able to fail, delay or undo saving a job.
  //
  // The job is pushed first because the Edge Function reads the client's
  // address out of the job row itself rather than trusting anything sent to
  // it, so the row has to exist in the cloud before there is anything to
  // read. A job that never gets there is reported as such rather than
  // silently doing nothing.
  //
  // For a timber pest inspection the client's link is made first, asking for
  // the inspection agreement, because the email reads that link to include it
  // (client-agreement.js). If the link cannot be made, the confirmation still
  // goes, just without it, and the technician is told.
  async function confirmBookingByEmail(job, { agreement = false } = {}) {
    if (!job || !job.scheduledAt || !job.clientEmail) return false;
    if (!window.CommsService) { toast('Not sent: this copy of Scope does not send email (demo or test).'); return false; }
    try {
      if (window.Sync && window.Sync.pushJob) await window.Sync.pushJob(job);
    } catch (e) { /* reported below as job-not-found */ }
    let agreementLinked = false;
    if (agreement && window.ClientAgreement && window.ClientAgreement.needsAgreement(job, null)) {
      try {
        const made = await window.ClientAgreement.requestFor(job.id);
        agreementLinked = !!(made && made.ok);
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'booking: agreement link');
      }
    }
    const result = await window.CommsService.sendBookingConfirmation(job.id);
    if (result.sent) {
      toast(agreementLinked
        ? 'Booking confirmation emailed, with the inspection agreement to sign'
        : 'Booking confirmation emailed to the client'
          + (agreement ? '. The agreement link could not be made: send it from Client link.' : ''));
      // The server has stamped the job with the time it wrote about; this
      // copy is stamped the same so the reminder goes away without a sync.
      try { await DB.updateJob(job.id, { confirmationSentForAt: job.scheduledAt }); } catch (e) { /* the next sync brings it */ }
      return true;
    }
    if (result.message) toast(result.message);
    return false;
  }
  window.confirmBookingByEmail = confirmBookingByEmail;

  // The agreement option only means something for a timber pest inspection.
  function syncAgreementRow() {
    const row = document.getElementById('job-agreement-row');
    if (row) row.classList.toggle('hidden', selectedDocType !== 'timber_pest_inspection');
  }

  // Combines the two form inputs into an epoch ms. Built from local calendar
  // parts rather than Date.parse on a string, so the booking lands at the
  // time the technician typed regardless of timezone.
  function readScheduledAtFromForm() {
    const dateEl = document.getElementById('job-scheduled-date');
    const timeEl = document.getElementById('job-scheduled-time');
    if (!dateEl || !dateEl.value) return null;
    const [y, m, d] = dateEl.value.split('-').map(Number);
    const [hh, mm] = ((timeEl && timeEl.value) || '09:00').split(':').map(Number);
    const when = new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0);
    return Number.isFinite(when.getTime()) ? when.getTime() : null;
  }

  // ---------- Address autocomplete (AU/NZ, via OpenStreetMap Nominatim) ----------
  // Free, no API key required. Nominatim's usage policy caps public-server
  // traffic at ~1 request/sec, so this debounces keystrokes and aborts any
  // in-flight lookup before firing the next one.
  let addressDebounceTimer = null;
  let addressAbortController = null;
  let addressSuggestionItems = [];
  let addressActiveIndex = -1;
  // Coordinates of the currently-selected suggestion, if any — captured here
  // (rather than re-geocoding later) so the aerial mud-map backdrop doesn't
  // need a second network round-trip. Cleared whenever the address text is
  // edited without picking a fresh suggestion, since it'd no longer be trustworthy.
  let selectedAddressCoords = null;

  // Which job type the New Job form will create — 'termite' (AS 3660.2
  // inspection) or 'pest_treatment' (general pest treatment / chemical
  // application). Defaults to termite (matches the chip marked "active" in
  // the HTML) and resets to that default each time the form is opened.
  let selectedJobType = 'termite';
  // Which document the job is being booked to produce. Two chips are both
  // termite jobs — an inspection and a monitoring visit — so the chip's
  // document type, not its job type, is what identifies it.
  let selectedDocType = 'timber_pest_inspection';
  // v210: which of the business's services (services.js), when New Job shows
  // them. '' on a page still showing the three old chips.
  let selectedServiceId = '';
  // A service decides the job type, the document and how long it is booked
  // for. The length can still be changed on the form afterwards.
  function useService(service) {
    if (!service) return;
    selectedServiceId = service.id;
    selectedJobType = service.jobType;
    selectedDocType = service.documentType;
    if (window.BookingEdit && window.BookingEdit.setNewJobLength) window.BookingEdit.setNewJobLength(service.lengthMins);
  }
  if (jobTypePicker) {
    jobTypePicker.addEventListener('click', (e) => {
      const btn = e.target.closest('.job-type-chip');
      if (!btn) return;
      selectedJobType = btn.dataset.jobType;
      selectedDocType = btn.dataset.docType || '';
      selectedServiceId = btn.dataset.serviceId || '';
      const service = selectedServiceId && window.Services ? window.Services.get(selectedServiceId) : null;
      if (service) useService(service);
      jobTypePicker.querySelectorAll('.job-type-chip').forEach((chip) => {
        chip.classList.toggle('active', chip === btn);
        if (chip.hasAttribute('role')) chip.setAttribute('aria-checked', chip === btn ? 'true' : 'false');
      });
      syncAgreementRow();
    });
  }

  function hideAddressSuggestions() {
    hide(jobAddressSuggestions);
    jobAddressSuggestions.innerHTML = '';
    addressSuggestionItems = [];
    addressActiveIndex = -1;
  }

  // v218 (30-user test, B01): an address typed in full that is one of the
  // suggestions needs no list. The list stayed open over Phone and Email, and
  // the next tap picked a different address or lost the phone number.
  const sameAddress = (a, b) => {
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return !!norm(a) && norm(a) === norm(b);
  };
  function useAddressSuggestion(item) {
    jobAddressInput.value = item.display_name;
    const lat = parseFloat(item.lat);
    const lng = parseFloat(item.lon);
    selectedAddressCoords = (Number.isFinite(lat) && Number.isFinite(lng)) ? { lat, lng } : null;
    hideAddressSuggestions();
  }

  function renderAddressSuggestions(items) {
    // Answers that arrive after the technician has moved on to the next box
    // are dropped (v163): the late list covered the phone field and ate the
    // number being typed into it.
    if (document.activeElement !== jobAddressInput) { hideAddressSuggestions(); return; }
    const typed = jobAddressInput.value;
    const same = (items || []).find((item) => sameAddress(item.display_name, typed));
    if (same) {
      // Its map position is kept, the typed words are not changed.
      const lat = parseFloat(same.lat);
      const lng = parseFloat(same.lon);
      selectedAddressCoords = (Number.isFinite(lat) && Number.isFinite(lng)) ? { lat, lng } : null;
      hideAddressSuggestions();
      return;
    }
    addressSuggestionItems = items;
    addressActiveIndex = -1;
    jobAddressSuggestions.innerHTML = '';
    // "No matches found" has nothing to pick, so taps go straight through it
    // (break-it run, 28 Nov 2026): it hung over the phone box, the first tap
    // there landed on the message instead, and the number typed next was lost.
    jobAddressSuggestions.classList.toggle('is-empty', items.length === 0);

    // v198: the demo never sends a typed address anywhere and suggests its
    // own sample addresses instead, which looked like a search gone wrong.
    if (window.IS_DEMO) {
      const note = document.createElement('li');
      note.className = 'address-suggestion-empty address-suggestion-demo';
      note.textContent = 'Demo: these are the sample jobs’ addresses. Nothing you type is looked up. Keep typing to use your own.';
      jobAddressSuggestions.appendChild(note);
    }

    if (items.length === 0) {
      const li = document.createElement('li');
      li.className = 'address-suggestion-empty';
      li.textContent = 'No matches found';
      jobAddressSuggestions.appendChild(li);
      show(jobAddressSuggestions);
      return;
    }

    items.forEach((item, i) => {
      const li = document.createElement('li');
      li.className = 'address-suggestion-item';
      li.textContent = item.display_name;
      // v218 (B01): picked by a whole tap (click), not on the press. A press
      // that was the start of a scroll, or a finger aimed at the box below,
      // picked an address. The list's own mousedown keeps the cursor in the
      // address box while the tap finishes (below).
      li.addEventListener('click', (e) => {
        e.preventDefault();
        useAddressSuggestion(item);
      });
      jobAddressSuggestions.appendChild(li);
    });
    show(jobAddressSuggestions);
  }

  async function searchAddress(query) {
    if (addressAbortController) addressAbortController.abort();
    addressAbortController = new AbortController();
    try {
      // Nominatim first, with a fallback to NSW's own property register for
      // addresses whose house number OSM doesn't have — see
      // Geo.searchAddressCandidates in geo.js for why.
      const results = window.Geo
        ? await window.Geo.searchAddressCandidates(query, { signal: addressAbortController.signal })
        : await fetch('https://nominatim.openstreetmap.org/search?format=json&addressdetails=0&countrycodes=au,nz&limit=6&q=' + encodeURIComponent(query),
            { signal: addressAbortController.signal, headers: { Accept: 'application/json' } }).then((r) => r.json());
      renderAddressSuggestions(results);
    } catch (err) {
      if (err.name !== 'AbortError') hideAddressSuggestions();
    }
  }

  jobAddressInput.addEventListener('input', () => {
    // v227: which location is picked, and whether to offer saving a new one.
    if (newJobLocClient) drawNewJobLocations();
    selectedAddressCoords = null;
    const query = jobAddressInput.value.trim();
    clearTimeout(addressDebounceTimer);
    if (query.length < 4) { hideAddressSuggestions(); return; }
    addressDebounceTimer = setTimeout(() => searchAddress(query), 450);
  });

  jobAddressInput.addEventListener('keydown', (e) => {
    if (jobAddressSuggestions.classList.contains('hidden') || !addressSuggestionItems.length) return;
    const items = jobAddressSuggestions.querySelectorAll('.address-suggestion-item');
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      addressActiveIndex = Math.min(addressActiveIndex + 1, items.length - 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      addressActiveIndex = Math.max(addressActiveIndex - 1, 0);
    } else if (e.key === 'Enter' && addressActiveIndex >= 0) {
      e.preventDefault();
      useAddressSuggestion(addressSuggestionItems[addressActiveIndex]);
      return;
    } else if (e.key === 'Escape') {
      // Handled: the same Esc must not also close the New Job form (v202,
      // nav-history.js closes what is on top on Esc).
      e.preventDefault();
      e.stopPropagation();
      hideAddressSuggestions();
      return;
    } else {
      return;
    }
    items.forEach((el, i) => el.classList.toggle('active', i === addressActiveIndex));
  });

  // v218 (B01): a press on the list (a suggestion, the demo's note, the gap
  // between rows) keeps the cursor in the address box, so the box does not
  // lose focus and close the list before the tap finishes and picks.
  jobAddressSuggestions.addEventListener('mousedown', (e) => e.preventDefault());

  // v218 (B01): the list is part of the form now (styles.css), so Phone and
  // Email sit below it, never under it. It closes once the tap that took the
  // cursor somewhere else is over: closed on the press, everything under the
  // finger moved up before the tap landed.
  let addressPointerDown = false;
  document.addEventListener('pointerdown', () => { addressPointerDown = true; }, true);
  const addressPointerUp = () => { addressPointerDown = false; };
  document.addEventListener('pointerup', addressPointerUp, true);
  document.addEventListener('pointercancel', addressPointerUp, true);
  function hideAddressSuggestionsAfterTap() {
    if (!addressPointerDown) { setTimeout(hideAddressSuggestions, 0); return; }
    const done = () => {
      document.removeEventListener('pointerup', done, true);
      document.removeEventListener('pointercancel', done, true);
      clearTimeout(fallback);
      setTimeout(hideAddressSuggestions, 0);
    };
    // A pointer that never comes up (the window lost it): closed anyway.
    const fallback = setTimeout(done, 1500);
    document.addEventListener('pointerup', done, true);
    document.addEventListener('pointercancel', done, true);
  }
  jobAddressInput.addEventListener('blur', () => {
    if (jobAddressSuggestions.classList.contains('hidden')) return;
    hideAddressSuggestionsAfterTap();
  });
  // Any tap outside the list and the address box closes it without picking,
  // even one on something that takes no cursor (a phone does not always move
  // the cursor off the box for that).
  document.addEventListener('click', (e) => {
    if (jobAddressSuggestions.classList.contains('hidden')) return;
    const t = e.target;
    if (t && (jobAddressSuggestions.contains(t) || t === jobAddressInput)) return;
    setTimeout(hideAddressSuggestions, 0);
  }, true);

  backBtn.addEventListener('click', leaveJob);

  // v218 (30-user test, B17): whether the termite system a certificate
  // records is still serviced: another termite job at the same address that
  // is a monitoring or refill visit, and is still to happen or has its next
  // visit due. Returns a short line saying which, or null.
  async function systemStillServiced(certJob) {
    if (!certJob || !certJob.address) return null;
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const here = norm(certJob.address);
    if (!here) return null;
    const now = Date.now();
    // The document the job was booked for, or failing that the one its
    // report was started as.
    const docOf = async (j) => {
      if (j.preferredDocumentType) return j.preferredDocumentType;
      const r = await DB.getReport(j.id).catch(() => null);
      return (r && r.documentType) || '';
    };
    const fmt = (ms) => new Date(ms).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
    for (const j of await DB.getJobs()) {
      if (!j || j.id === certJob.id || j.jobType !== 'termite' || norm(j.address) !== here) continue;
      const doc = await docOf(j);
      if (doc !== 'termite_monitoring' && doc !== 'termite_service_record') continue;
      if (j.status !== 'completed') return `a service visit is booked${j.scheduledAt ? ` (${fmt(j.scheduledAt)})` : ''}`;
      if (j.nextDueAt && j.nextDueAt > now) return `the next service visit is due ${fmt(j.nextDueAt)}`;
      if (j.recurrenceMonths) return 'the property is on a repeat service plan';
    }
    return null;
  }

  deleteJobBtn.addEventListener('click', async () => {
    // Read ONCE, before the question. It used to be read again after, by which
    // time the screen could have been left and currentJobId cleared — and the
    // delete then ran with no id. See hasKey in db.js for what that cost.
    const jobId = currentJobId;
    if (!jobId) return;
    // A signed report is a record the business has promised to keep for 3
    // years, and one with chemicals on it is the pesticide-use record the law
    // says to keep (ReportAssurance.retention, chem-register.js). Deleting
    // the job would delete it, here and in the cloud.
    let keep = null;
    let held = null;
    let heldJob = null;
    if (window.ReportAssurance && window.ReportAssurance.retention) {
      [held, heldJob] = await Promise.all([DB.getReport(jobId), DB.getJob(jobId)]);
      keep = window.ReportAssurance.retention(held, heldJob);
    }
    const alertKept = async (msg, title) => {
      if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(msg, { title });
      else toast(msg);
    };
    if (keep && !keep.grace) {
      const until = new Date(keep.until).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
      // v218 (30-user test, B17): a certificate says so in its own words.
      const msg = keep.certificate
        ? `This job can't be deleted until ${until}. Its Certificate of Installation is signed, and its terms promise a copy is kept for ${keep.years} years. The system it records is still at the property.`
        : keep.chemical
          ? `This job can't be deleted until ${until}. Its signed report records chemicals applied, and ${window.ChemRegister.keepWords(held, heldJob)}.`
          : `This job can't be deleted until ${until}. Its report is signed, and signed reports are kept for ${window.ReportAssurance.KEEP_YEARS} years: the terms on every report and the agreement clients sign both say so.`;
      const title = keep.certificate ? 'Certificates are kept' : (keep.chemical ? 'Kept for the chemical register' : 'Signed reports are kept');
      await alertKept(msg, title);
      return;
    }
    // v218 (B17): a signed certificate is kept while the system it records
    // is still serviced (a refill or monitoring visit booked or due at the
    // property), however old it is.
    const certificateSigned = !!(held && held.finalizedAt && held.documentType === 'termite_certificate');
    if (certificateSigned && !(keep && keep.grace)) {
      const serviced = await systemStillServiced(heldJob).catch(() => null);
      if (serviced) {
        await alertKept(`This job can't be deleted. Its signed Certificate of Installation is kept while the system is still serviced: ${serviced}.`, 'Certificates are kept');
        return;
      }
    }
    // v218 (30-user test, B17): a paid invoice is never deleted with a job.
    // It is money received, and the books need it whatever happens to the job
    // (break-it run, 28 Nov 2026, only named it in the question).
    try {
      const invs = DB.getInvoicesForJob ? await DB.getInvoicesForJob(jobId) : [];
      const paid = invs.filter((i) => window.Invoicing.isPaid(i));
      if (paid.length) {
        const which = paid.map((i) => i.number).filter(Boolean).join(', ');
        await alertKept(`This job can't be deleted. It has ${paid.length === 1 ? 'a paid invoice' : `${paid.length} paid invoices`}${which ? ` (${which})` : ''}, and paid invoices are kept for your records.`, 'Paid invoices are kept');
        return;
      }
    } catch (e) { /* the question still goes ahead without it */ }
    // v218 (30-user test, B23): deleting a job deleted its numbered unpaid
    // invoice without a word, and on the device's own count the next invoice
    // took the same number. Now:
    //  - an invoice that has gone out (emailed, or in Xero) and is not paid
    //    is kept, so the job is not deleted: the client holds that number,
    //    and the server deletes a job's invoices with it (invoices.job_id
    //    cascades), so keeping the invoice means keeping the job. One Xero
    //    has cancelled (voided or deleted) is Xero's record and may go;
    //  - every other numbered invoice is named in the question, with its
    //    amount, and its number is never handed out again (DB.deleteJob,
    //    Invoicing.retireNumbers).
    let invoiceWords = '';
    try {
      const invs = DB.getInvoicesForJob ? await DB.getInvoicesForJob(jobId) : [];
      const I = window.Invoicing;
      const xeroGone = (i) => /^(VOIDED|DELETED)$/.test(String(i.xeroStatus || '').toUpperCase());
      const wentOut = (i) => i.status === 'sent' || !!i.emailedAt || !!i.xeroInvoiceId;
      const amount = (i) => { try { return I.formatMoney(I.computeTotals(i).totalCents); } catch (e) { return ''; } };
      const sentKept = invs.filter((i) => !I.isPaid(i) && wentOut(i) && !xeroGone(i));
      if (sentKept.length) {
        const which = sentKept.map((i) => `${i.number || 'an invoice not numbered yet'}${amount(i) ? ` (${amount(i)})` : ''}`).join(', ');
        const inXero = sentKept.some((i) => i.xeroInvoiceId);
        await alertKept(`This job can't be deleted. ${sentKept.length === 1 ? 'Its invoice' : 'Its invoices'} ${which} ${sentKept.length === 1 ? 'has' : 'have'} gone to `
          + `${inXero ? 'Xero or the client' : 'the client'} and ${sentKept.length === 1 ? 'is' : 'are'} not paid. A sent invoice is kept with its job, so your invoice numbers have no gaps. `
          + `${inXero ? 'If it is not owed, cancel it in Xero and tell the client; once Xero has cancelled it, the job can be deleted.' : 'If it is not owed, tell the client, and keep the job as the record.'}`,
        'Sent invoices are kept');
        return;
      }
      const named = invs.filter((i) => i.number);
      const unnumbered = invs.length - named.length;
      const parts = named.map((i) => `${i.number}${amount(i) ? ` (${amount(i)}${xeroGone(i) ? ', cancelled in Xero' : ', never sent'})` : ''}`);
      if (named.length) {
        invoiceWords = ` ${named.length === 1 ? 'Its invoice' : 'Its invoices'} ${parts.join(', ')} ${named.length === 1 ? 'is' : 'are'} deleted too, and `
          + `${named.length === 1 ? 'that number is' : 'those numbers are'} never used again, so ${named.length === 1 ? 'it' : 'they'} will be missing from your run of invoice numbers.`;
      }
      if (unnumbered) invoiceWords += ` ${unnumbered === 1 ? 'A draft invoice not numbered yet is' : `${unnumbered} draft invoices not numbered yet are`} deleted too.`;
    } catch (e) { /* the question still goes ahead without it */ }
    // v218 (B17): the question names what goes with the job.
    const signedName = held && held.finalizedAt
      ? (held.documentType === 'termite_certificate' ? 'its signed Certificate of Installation' : 'its signed report')
      : '';
    const question = (keep && keep.grace
      ? `This job has ${held && held.documentType === 'termite_certificate' ? 'a Certificate of Installation' : 'a report'} signed in the last day that has not been sent. Delete it only if it was signed by mistake: after a day, or once it is sent, a signed ${held && held.documentType === 'termite_certificate' ? `certificate is kept for ${window.ReportAssurance.CERTIFICATE_KEEP_YEARS} years` : 'report is kept for 3 years'}.`
      : (signedName ? `Delete this job, ${signedName}, and all its photos and voice memos?` : 'Delete this job and all its photos and voice memos?'))
      + invoiceWords;
    if (!await askConfirm(question,
      { title: keep && keep.grace ? 'Delete a signed report?' : 'Delete job', okLabel: 'Delete', danger: true })) return;
    const doomed = await DB.getJob(jobId);
    const label = (doomed && (doomed.name || doomed.address)) || 'Job';
    // Held back for a few seconds with an Undo (undo-delete.js): nothing is really
    // deleted, here or in the cloud, until that window closes.
    window.UndoDelete.start({
      kind: 'job',
      ids: [jobId],
      message: `${label} deleted`,
      commit: () => DB.deleteJob(jobId),
      refresh: async () => { if (!currentJobId) await renderJobList(); },
    });
    showJobListView();
  });

  // ---------- Gallery / captures ----------
  // Whether this job's photos offer Delete (photoDeleteOffered, v219). Kept
  // here because the Select bar is drawn without waiting on the database.
  let photoDeleteShown = true;
  async function renderGallery() {
    const galleryJob = currentJobId ? await DB.getJob(currentJobId).catch(() => null) : null;
    photoDeleteShown = photoDeleteOffered(galleryJob);
    currentCaptures = await DB.getCaptures(currentJobId);
    revokeAllUrls();
    renderZoneChips();
    renderGalleryTiles();
    populateZoneSuggestions();
  }

  // What a photo with no area set is called (v172: was "Untagged"; "zone"
  // is "area" everywhere a person reads it, the word a client would use).
  const NO_AREA = 'No area';

  function computeZoneCounts() {
    const counts = new Map();
    for (const c of currentCaptures) {
      const z = c.zone || NO_AREA;
      counts.set(z, (counts.get(z) || 0) + 1);
    }
    return counts;
  }

  function renderZoneChips() {
    const counts = computeZoneCounts();
    const zones = Array.from(counts.keys()).sort((a, b) => a.localeCompare(b));
    zoneChipRow.innerHTML = '';

    if (zones.length < 2) { hide(zoneChipRow); return; }

    const allChip = document.createElement('button');
    allChip.className = 'zone-chip' + (activeZoneFilter === null ? ' active' : '');
    allChip.innerHTML = `<span>All</span><span class="zone-chip-count">${currentCaptures.length}</span>`;
    allChip.addEventListener('click', () => {
      activeZoneFilter = null;
      renderZoneChips();
      renderGalleryTiles();
    });
    zoneChipRow.appendChild(allChip);

    for (const zone of zones) {
      const chip = document.createElement('button');
      chip.className = 'zone-chip' + (activeZoneFilter === zone ? ' active' : '');
      chip.innerHTML = `<span>${escapeHtml(zone)}</span><span class="zone-chip-count">${counts.get(zone)}</span>`;
      chip.addEventListener('click', () => {
        activeZoneFilter = activeZoneFilter === zone ? null : zone;
        renderZoneChips();
        renderGalleryTiles();
      });
      zoneChipRow.appendChild(chip);
    }
    show(zoneChipRow);
  }

  function getVisibleCaptures() {
    return activeZoneFilter === null
      ? currentCaptures
      : currentCaptures.filter((c) => (c.zone || NO_AREA) === activeZoneFilter);
  }

  function renderGalleryTiles() {
    galleryEl.innerHTML = '';
    const visible = getVisibleCaptures();

    if (currentCaptures.length === 0) {
      // Stale copy from before Start/Finish Inspection replaced standalone
      // "take a photo" / "record a zone note" buttons on this screen —
      // there is nothing "below" any more, so the message stopped matching
      // the actual UI. index.html's own default text for this element is
      // already correct; this used to override it with the wrong one.
      // v259: once the visit is over there is no Start button to point at.
      const waysBack = Array.from(viewJob.querySelectorAll('button')).filter((b) => !b.classList.contains('hidden'));
      const back = waysBack.map((b) => (/(Add more photos|Continue inspection)$/.exec(b.textContent.trim()) || [])[1]).find(Boolean);
      if (startInspectionBtn && !startInspectionBtn.classList.contains('hidden')) {
        galleryEmptyEl.textContent = 'No photos yet for this job. Photos and notes are taken during the visit (the green Start button).';
      } else {
        galleryEmptyEl.textContent = back ? `No photos yet for this job. Tap ${back} above to take some.` : 'No photos on this job.';
      }
      show(galleryEmptyEl);
    } else if (visible.length === 0) {
      galleryEmptyEl.textContent = 'No photos in this area yet.';
      show(galleryEmptyEl);
    } else {
      hide(galleryEmptyEl);
    }

    // Signed in, the honest answer to "is it safe?" is how many have left the phone.
    const signedIn = !!(window.Sync && window.Sync.currentUserId && window.Sync.currentUserId());
    const notUploaded = (c) => (c.photoBlob && !c.photoPath) || (c.audioBlob && !c.audioPath);
    const waiting = signedIn ? currentCaptures.filter(notUploaded).length : 0;
    const safety = !signedIn ? 'saved on this device' : (waiting ? `saved on this device · ${waiting} not uploaded yet` : 'saved on this device and backed up');
    galleryCountEl.textContent = currentCaptures.length
      ? `${visible.length === currentCaptures.length ? currentCaptures.length : visible.length + ' of ' + currentCaptures.length} ${currentCaptures.length === 1 ? 'photo or note' : 'photos and notes'} · ${safety}`
      : '';

    if (currentCaptures.length > 0) show(gallerySelectToggle);
    else { hide(gallerySelectToggle); if (selectMode) exitSelectMode(); }

    for (const capture of visible) {
      const tile = document.createElement('div');
      tile.className = 'capture-tile'
        + (capture.type === 'memo' ? ' memo-only' : '')
        + (selectMode ? ' selectable' : '')
        + (selectedCaptureIds.has(capture.id) ? ' selected' : '');
      tile.dataset.id = capture.id;

      const mark = document.createElement('span');
      mark.className = 'capture-tile-select-mark';
      mark.textContent = '✓';
      tile.appendChild(mark);
      if (signedIn && notUploaded(capture)) {
        const up = document.createElement('span');
        up.className = 'capture-tile-pending';
        up.textContent = '↑';
        up.title = 'Not uploaded yet. Saved on this phone.';
        up.setAttribute('aria-label', 'Not uploaded yet');
        tile.appendChild(up);
      }

      if (capture.photoBlob) {
        const url = trackUrl(URL.createObjectURL(capture.photoBlob));
        const img = document.createElement('img');
        img.src = url;
        img.alt = capture.zone || 'Photo';
        tile.appendChild(img);
        if (capture.audioBlob) {
          const badge = document.createElement('span');
          badge.className = 'capture-tile-audio-badge';
          badge.textContent = '🎙️';
          tile.appendChild(badge);
        }
      } else {
        const icon = document.createElement('span');
        icon.className = 'capture-tile-icon';
        icon.textContent = '🎙️';
        tile.appendChild(icon);
      }

      if (!capture.zone && capture.suggestedZone) {
        const suggestBadge = document.createElement('span');
        suggestBadge.className = 'capture-tile-suggest-badge';
        suggestBadge.textContent = '✨';
        suggestBadge.title = `AI suggests: ${capture.suggestedZone}`;
        tile.appendChild(suggestBadge);
      }

      const zoneLabel = document.createElement('span');
      zoneLabel.className = 'capture-tile-zone';
      zoneLabel.textContent = capture.zone || (capture.suggestedZone ? `No area — ✨ ${capture.suggestedZone}?` : NO_AREA);
      tile.appendChild(zoneLabel);

      tile.addEventListener('click', () => {
        if (selectMode) toggleCaptureSelection(capture.id, tile);
        else openDetail(capture.id);
      });

      let pressTimer = null;
      tile.addEventListener('touchstart', () => {
        pressTimer = setTimeout(() => {
          enterSelectMode();
          toggleCaptureSelection(capture.id, galleryEl.querySelector(`[data-id="${capture.id}"]`));
          haptic(20);
        }, 500);
      }, { passive: true });
      tile.addEventListener('touchend', () => clearTimeout(pressTimer));
      tile.addEventListener('touchmove', () => clearTimeout(pressTimer));

      galleryEl.appendChild(tile);
    }
  }

  // ---------- Gallery multi-select + bulk actions ----------
  function enterSelectMode() {
    if (selectMode) return;
    selectMode = true;
    gallerySelectToggle.textContent = 'Cancel';
    show(selectionBar);
    // Nothing is chosen yet, so nothing in the bar may act. Without this the
    // buttons kept whatever state the last selection left them in.
    updateSelectionCount();
    renderGalleryTiles();
  }

  function exitSelectMode() {
    selectMode = false;
    selectedCaptureIds.clear();
    gallerySelectToggle.textContent = 'Select';
    hide(selectionBar);
    updateSelectionCount();
    renderGalleryTiles();
  }

  function toggleCaptureSelection(id, tileEl) {
    if (selectedCaptureIds.has(id)) {
      selectedCaptureIds.delete(id);
      if (tileEl) tileEl.classList.remove('selected');
    } else {
      selectedCaptureIds.add(id);
      if (tileEl) tileEl.classList.add('selected');
    }
    updateSelectionCount();
  }

  function updateSelectionCount() {
    selectionCountEl.textContent = `${selectedCaptureIds.size} selected`;
    selectionZoneBtn.disabled = selectedCaptureIds.size === 0;
    if (selectionSaveBtn) {
      selectionSaveBtn.classList.toggle('hidden', !window.SaveToPhone);
      selectionSaveBtn.disabled = selectedCaptureIds.size === 0;
    }
    // v219: the owner, or whoever may edit this job (photoDeleteRule says
    // whether its report still allows it, and why not). Hidden only on
    // someone else's job, where nothing can be changed.
    selectionDeleteBtn.classList.toggle('hidden', !photoDeleteShown);
    selectionDeleteBtn.disabled = selectedCaptureIds.size === 0;
  }

  gallerySelectToggle.addEventListener('click', () => {
    if (selectMode) exitSelectMode(); else enterSelectMode();
  });

  selectionCancelBtn.addEventListener('click', exitSelectMode);

  selectionZoneBtn.addEventListener('click', () => {
    if (!selectedCaptureIds.size) return;
    bulkZoneHint.textContent = `Set the area for ${selectedCaptureIds.size} selected item${selectedCaptureIds.size === 1 ? '' : 's'}.`;
    bulkZoneInput.value = '';
    show(bulkZoneModal);
    bulkZoneInput.focus();
  });

  bulkZoneCancel.addEventListener('click', () => hide(bulkZoneModal));

  // ---------- Save to phone (save-to-phone.js) ----------
  // Uses the photos already in memory, never a database read first: the
  // iPhone share sheet only opens straight from the tap.
  async function savePhotosToPhone(captures) {
    const photos = captures.filter((c) => c && c.photoBlob)
      .map((c) => ({ blob: c.photoBlob, zone: c.zone, createdAt: c.createdAt }));
    if (!photos.length) { toast('There is no photo to save.'); return null; }
    const how = await window.SaveToPhone.save(photos, { jobLabel: jobTitleEl.textContent });
    const n = photos.length;
    // After the share sheet the phone has said what happened; after a
    // download nothing on screen has, so this does.
    if (how === 'downloaded') {
      toast(`${n === 1 ? 'Photo' : `${n} photos`} saved to Downloads on this phone. ${n === 1 ? 'It shows' : 'They show'} in your Gallery or Photos app.`);
    }
    return how;
  }

  if (selectionSaveBtn) {
    selectionSaveBtn.addEventListener('click', async () => {
      if (!selectedCaptureIds.size || !window.SaveToPhone) return;
      const chosen = currentCaptures.filter((c) => selectedCaptureIds.has(c.id));
      const how = await savePhotosToPhone(chosen);
      if (how && how !== 'cancelled') exitSelectMode();
    });
  }

  if (detailSaveBtn) {
    detailSaveBtn.addEventListener('click', () => {
      if (!currentDetailCaptureId || !window.SaveToPhone) return;
      savePhotosToPhone([currentCaptures.find((c) => c.id === currentDetailCaptureId)]);
    });
  }

  bulkZoneSave.addEventListener('click', async () => {
    const zone = bulkZoneInput.value.trim();
    const count = selectedCaptureIds.size;
    for (const id of selectedCaptureIds) {
      await DB.updateCapture(id, { zone });
    }
    hide(bulkZoneModal);
    toast(`Area updated for ${count} item${count === 1 ? '' : 's'}`);
    exitSelectMode();
    await renderGallery();
  });

  selectionDeleteBtn.addEventListener('click', async () => {
    const n = selectedCaptureIds.size;
    if (!n) return;
    const ids = Array.from(selectedCaptureIds);
    const jobAtDelete = currentJobId;
    // v219: a technician's report signed, or not their job: said plainly,
    // nothing deleted. A subcontractor's submitted report is said below, by
    // the v218 words when a chosen photo is in it.
    const rule = await photoDeleteRule(jobAtDelete);
    if (!rule.ok && rule.why !== 'submitted') { await sayPhotoDeleteRefused(rule, n, false); return; }
    // v218 (30-user test, B11): as for one photo (detailDeleteBtn below), a
    // photo that is also in the report comes out of the report too.
    const inReport = [];
    if (window.ReportUI && window.ReportUI.whereCaptureIsInReport) {
      for (const id of ids) {
        const at = await window.ReportUI.whereCaptureIsInReport(jobAtDelete, id).catch(() => null);
        if (at) inReport.push({ id, at });
      }
    }
    const signed = inReport.length && inReport[0].at.signed;
    const submitted = inReport.length && inReport[0].at.submitted;
    let reason = '';
    if (submitted) {
      const msg = `${inReport.length === 1 ? 'One of these photos is' : `${inReport.length} of these photos are`} in the report you submitted. Ask ${window.Subcontractor && window.Subcontractor.hostName ? window.Subcontractor.hostName() : 'the business'} to send the report back before deleting ${inReport.length === 1 ? 'it' : 'them'}.`;
      if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(msg, { title: 'Photos are in a submitted report' });
      else toast(msg);
      return;
    }
    if (!rule.ok) { await sayPhotoDeleteRefused(rule, n, false); return; }
    const inReportLine = inReport.length
      ? ` ${inReport.length === 1 ? 'One of them is' : `${inReport.length} of them are`} also in the ${signed ? 'signed ' : ''}report and will be taken out of it too.`
      : '';
    if (signed) {
      reason = (await askPrompt(
        `Delete ${n} selected item${n === 1 ? '' : 's'}?${inReportLine} The report's history will show it.\n\nGive a reason (recorded with the change):`,
        '',
        { title: 'Delete photos from a signed report', okLabel: 'Delete', multiline: true, placeholder: 'e.g. Wrong photos: taken at the house next door' },
      ) || '').trim();
      if (!reason) { toast('Not deleted. A reason is needed to change a signed report.'); return; }
    } else if (!await askConfirm(`Delete ${n} selected item${n === 1 ? '' : 's'}?${inReportLine}`,
      { title: 'Delete photos and notes', okLabel: 'Delete', danger: true })) return;
    exitSelectMode();
    await window.UndoDelete.start({
      kind: 'capture',
      ids,
      message: `${n} item${n === 1 ? '' : 's'} deleted`,
      commit: async () => {
        // v219: asked again now. The delete waited out the Undo bar, and the
        // report may have been signed meanwhile (here, or on another phone).
        const still = await photoDeleteRule(jobAtDelete);
        // Not awaited, here and below: the photo is shown again (the Undo
        // bar's hold ends with this commit) while the message is up.
        if (!still.ok) { sayPhotoDeleteRefused(still, n, true).catch(() => {}); return; }
        // v219 review: photo by photo (deletePhotoFromJob), and any the
        // server keeps are said once, after the rest.
        const filed = new Set(inReport.map((x) => x.id));
        let refused = 0;
        for (const id of ids) {
          if (await deletePhotoFromJob(jobAtDelete, id, filed.has(id), reason) === 'refused') refused += 1;
        }
        if (refused) sayPhotoServerRefused(refused).catch(() => {});
      },
      refresh: async () => { capturesChanged(jobAtDelete); if (currentJobId && currentJobId === jobAtDelete) await renderGallery(); },
    });
  });

  function populateZoneSuggestions() {
    const zones = Array.from(new Set(currentCaptures.map((c) => c.zone).filter(Boolean))).sort();
    zoneSuggestions.innerHTML = zones.map((z) => `<option value="${escapeHtml(z)}"></option>`).join('');
  }

  // One shared implementation (html-safe.js). Escapes quotes too, so it is
  // safe inside attribute values as well as between tags.
  const { escapeHtml } = window.Common;

  // ---------- Start / Finish Inspection (photos through the phone's camera app) ----------
  // Mirrors the defensive treatment finishInspection already has. Every exit
  // path below must either open the inspection or say plainly why it couldn't:
  // a tap that does nothing AND says nothing is indistinguishable from a dead
  // button, which is exactly how this was once reported from the field.
  let startInspectionInProgress = false;
  // Set while an inspection that was come back to is open (v178): which job,
  // and how many photos it already had, so finishing again with nothing new
  // does not send every photo to the AI a second time.
  let resumedFrom = null;

  // ---------- The first shot of the job ----------
  // Starting a job opens straight onto one instruction: photograph the front
  // of the property. Previously it opened a live camera with a timer running,
  // which read as "you are now recording" and left the technician to work out
  // what to do with it.
  //
  // That first photograph earns its place twice over. It is the report cover —
  // the difference between a document that opens on a picture of the client's
  // house and one that opens on an empty band. And it is the best single
  // input the draft gets: a front elevation shows wall construction, roof
  // type, storeys and the general condition of the place, which is most of
  // the property section answered before anyone has walked around the back.
  let frontPhotoPending = false;
  // v180: the cover came out portrait and the technician was asked to take it
  // again. The next photo with no item open is that retake, and replaces it.
  let frontRetake = false;

  function showFrontPhotoPrompt(on) {
    if (!inspectionPrompt) return;
    frontPhotoPending = on;
    // The front photo has the screen to itself, walk or no walk.
    if (inspectionModal) inspectionModal.classList.toggle('front-pending', !!on);
    inspectionPrompt.classList.toggle('hidden', !on);
    if (inspectionZoneInput) inspectionZoneInput.classList.toggle('hidden', on);
    if (photoWalk) photoWalk.setVisible(!on);
    if (inspectionStillBtn) {
      inspectionStillBtn.classList.toggle('prompting', on);
      inspectionStillBtn.setAttribute('aria-label', on ? 'Take the front-of-property photo' : 'Take photo');
    }
  }

  // Reads what it can off the front elevation and offers it as a draft. Never
  // written straight into the report — same rule as every other AI suggestion
  // here: it appears when the technician opens the section, marked as a
  // suggestion, and they confirm or change it.
  async function draftPropertyFromFrontPhoto(jobId, blob) {
    if (!(window.AI && window.AI.analyzeSectionPhotos && window.ReportUI)) return;
    try {
      const job = await DB.getJob(jobId);
      const sectionId = (job && job.jobType === 'pest_treatment') ? 'clientDetails' : 'property';
      const result = await window.AI.analyzeSectionPhotos([blob], sectionId, job && job.jobType);
      await window.ReportUI.applyAiDraft(jobId, result);
      toast('Front photo read — suggested property details are waiting in the report.');
    } catch (err) {
      // Worth saying out loud: silently doing nothing here is exactly what
      // made the old AI draft feel like it did nothing at all.
      console.warn('[inspection] could not draft from the front photo:', err.message || err);
      toast('Photo saved, but reading it for property details failed.');
    }
  }

  // A timber pest inspection whose client agreement is neither signed nor
  // marked "No client agreement" (v205). Not when coming back to a walk
  // already started, and not for the other termite documents.
  const agreementWaived = new Set(); // "Start anyway", this session
  async function agreementStillToSign(jobId) {
    // The suite starts inspections in dozens of places; only the tests that
    // are about this question switch it on.
    if (window.IS_TEST && !window.AGREEMENT_PROMPT_IN_TEST) return false;
    if (agreementWaived.has(jobId)) return false;
    try {
      const caps = await DB.getCaptures(jobId).catch(() => []);
      if (caps && caps.length) return false; // the walk has begun: asked then, or not needed
      const job = await DB.getJob(jobId);
      if (!job || job.jobType !== 'termite' || job.status === 'review' || job.status === 'completed') return false;
      const report = await DB.getReport(jobId).catch(() => null);
      if (report && report.finalizedAt) return false;
      // The form it was booked for when there is no report yet (v210 review:
      // a new proposal, installation or refill job was asked for the
      // inspection agreement, and "Sign it now" led nowhere).
      const type = (report && report.documentType)
        || (window.ReportUI && window.ReportUI.defaultDocumentType ? window.ReportUI.defaultDocumentType(job) : (job.preferredDocumentType || 'timber_pest_inspection'));
      if (type !== 'timber_pest_inspection') return false;
      const a = (report && report.sections && report.sections.agreement) || {};
      if (a.agreementStatus === 'No client agreement') return false;
      return !a.agreementSignature;
    } catch (e) { return false; }
  }

  async function startInspection() {
    // The job this tap was FOR; everything below acts on this job or on nothing.
    const startJobId = currentJobId;
    if (startInspectionInProgress) return;
    // v259: someone else's job is asked about first (askOthersJob).
    if (startJobId && !othersJobOk.has(startJobId)) {
      const theJob = await DB.getJob(startJobId).catch(() => null);
      if (isOthersJob(theJob) && !(await askOthersJob(theJob))) return;
      if (startInspectionInProgress || currentJobId !== startJobId) return;
    }
    startInspectionInProgress = true;
    // Coming back to an inspection whose report is already open (v178).
    let resuming = false;
    // v226 (APPR-3): or one left in progress with something recorded on it.
    let keepStart = false;

    const originalLabel = startLabel(currentJobType, currentJobForm);
    const resetButton = () => {
      startInspectionInProgress = false;
      startInspectionBtn.disabled = false;
      startInspectionBtn.textContent = originalLabel;
    };
    if (!startJobId) { resetButton(); return; }

    // A subcontractor whose licence or insurance has lapsed cannot start a
    // report for the business until the date on record is up to date (v166).
    const blocked = window.Subcontractor && window.Subcontractor.blockReason ? window.Subcontractor.blockReason() : '';
    if (blocked) { toast(blocked); resetButton(); return; }

    // v205 (usability audit, 1 Dec 2026): the client's agreement before the
    // walk, not after it. Scope and access limits are agreed BEFORE a timber
    // pest inspection starts (AS 3660.2; AS 4349.3), and at the end of the
    // walk the client may well have gone. Asked once, with a way past: a
    // client not on site is recorded on the agreement screen itself.
    //
    // v229 (Option A, Tal 15 Dec 2026: "go with option A"): no "Before you
    // start" box in between. The agreement opens by itself, with the
    // inspection type already picked from the booking where the booking
    // says it (shown on the sheet, one tap to change). A client who is not
    // there is recorded on the sheet ("No client agreement"). Saving it goes
    // on into the walk, signed or not, as "Start anyway" did: the sheet has
    // been put in front of the technician, and the report still asks for a
    // missing signature before it is signed. Back leaves the job as it was,
    // and Start opens the sheet again.
    if (await agreementStillToSign(startJobId) && window.ReportUI && window.ReportUI.openSectionThen) {
      if (currentJobId !== startJobId) { resetButton(); return; }
      if (window.ReportUI.pickInspectionTypeFromBooking) {
        await window.ReportUI.pickInspectionTypeFromBooking(startJobId)
          .catch((err) => console.warn('[inspection] could not pick the inspection type:', err.message || err));
      }
      // v226 (VET-10): the button says where it goes. "Save & Back to
      // Report" opened the camera.
      const goesTo = originalLabel.replace(/^▶\s*/, '').replace(/^Start (inspection|treatment)$/, (m, what) => `Start the ${what}`);
      await window.ReportUI.openSectionThen(startJobId, 'agreement', async () => {
        agreementWaived.add(startJobId);
        await showJobView(startJobId);
        if (currentJobId === startJobId) await startInspection();
      }, { saveLabel: 'Save and ' + goesTo.charAt(0).toLowerCase() + goesTo.slice(1), offerType: true })
        .catch((err) => { console.warn('[inspection] could not open the agreement:', err.message || err); toast('Could not open the agreement. Try Start again.'); });
      // Held until the sheet is up, so a second tap of Start cannot open it twice.
      resetButton();
      return;
    }

    // An inspection is a series of deliberate photographs, not a recording.
    // Each one is taken with the phone's OWN camera app (v129): Take photo
    // opens it, the technician shoots with proper focus, flash and zoom, taps
    // the tick, and the photo comes back here tagged with the step it was for.
    // Scope used to run its own viewfinder, which had none of that and was
    // worst exactly where it mattered (a dark subfloor, a roof void). So
    // nothing here asks for camera permission and no camera stream is ever
    // held open; the phone's camera app handles all of it.
    try {
      showLastPhoto(null);
      inspectionZoneInput.value = '';
      inspectionZonePill.textContent = NO_AREA;
      show(inspectionModal);
      inspectionActiveJobId = startJobId;
      markLeftOnPurpose(startJobId, false);
      endPhotoWalk();
      // Open on the one instruction that matters, not on an idle camera.
      // Skipped if this job already has its front shot — a second visit
      // should not ask for the cover photo again.
      const already = await DB.getCaptures(startJobId);
      showFrontPhotoPrompt(!already.some((c) => c.isFrontElevation));

      inspectionChecklistDone = new Set(already.filter((c) => c.zone).map((c) => c.zone));
      const jobForChecklist = await DB.getJob(startJobId);
      resuming = !!jobForChecklist && jobForChecklist.status === 'review';
      // v226 (bug hunt APPR-3): an inspection left with "Leave for now" and
      // carried on later keeps the time it was first started, as one in
      // review does, once anything was recorded on it. With nothing recorded
      // the first Start was a slip: this is the real start, and what that
      // tap filled in by itself (its start time, its weather) is taken off
      // so it is filled again now. Before, the report printed the slip's
      // time and the job a later one.
      if (!resuming && jobForChecklist && jobForChecklist.status === 'in_progress') {
        if (await somethingRecorded(startJobId, already)) {
          keepStart = true;
        } else if (window.ReportUI && window.ReportUI.undoStartFill && jobForChecklist.inspectionStartedAt) {
          await window.ReportUI.undoStartFill(startJobId, { time: new Date(jobForChecklist.inspectionStartedAt).toTimeString().slice(0, 5) })
            .catch((err) => console.warn('[inspection] could not clear the earlier start:', err.message || err));
        }
      }
      resumedFrom = resuming ? { jobId: startJobId, photos: already.filter((c) => c.photoBlob).length } : null;
      const jobCategoryForChecklist = window.ReportUI && window.ReportUI.getJobCategory
        ? await window.ReportUI.getJobCategory(startJobId).catch(() => null)
        : null;
      // A termite job's report can be any one of four document types (see
      // photo-checklists.js) — without reading it, every termite job got
      // the same inspection checklist even mid-visit for a certificate or
      // service record. No report yet (a brand new job) means forJob's own
      // default (the standard inspection) applies, same as always.
      const existingReport = await DB.getReport(startJobId).catch(() => null);
      // v207 (Formitize comparison): with no report yet, the document the
      // job was booked for. A Monitoring Station Visit used to get the full
      // inspection walk here.
      const bookedDocumentType = (jobForChecklist && window.ReportUI && window.ReportUI.documentTypeOf)
        ? (window.ReportUI.documentTypeOf(null, jobForChecklist) || {}).id || null
        : null;
      const documentTypeForChecklist = existingReport ? existingReport.documentType : bookedDocumentType;
      // v229: a walk keeps the list it began on, whether that is on this
      // phone or in the report (PhotoChecklists.walkSet).
      const walkSetForChecklist = window.PhotoChecklists && window.PhotoChecklists.walkSet
        ? window.PhotoChecklists.walkSet(window.PhotoWalk ? window.PhotoWalk.loadState(startJobId) : null, existingReport)
        : undefined;
      inspectionChecklistItems = (window.PhotoChecklists ? window.PhotoChecklists.forJob(jobForChecklist, jobCategoryForChecklist, documentTypeForChecklist, walkSetForChecklist) : [])
        .filter((item) => item.id !== 'frontElevation');
      renderInspectionChecklist();
      if (inspectionWalkEl && window.PhotoWalk && window.PhotoWalk.isGuided(inspectionChecklistItems)) {
        photoWalk = window.PhotoWalk.mount({
          container: inspectionWalkEl,
          jobId: startJobId,
          items: inspectionChecklistItems,
          done: () => inspectionChecklistDone,
          visible: !frontPhotoPending,
          // v178: Finish and open report is the quiet button until the walk
          // has nothing left, so the brightest thing on the screen is never
          // the way out of a walk that is one area in.
          onProgress: (left) => { if (inspectionFinishBtn) inspectionFinishBtn.classList.toggle('finish-early', left > 0); },
          // v229 (Option A): Inside's Save, with nothing else left to do,
          // goes straight on, as "Finish and open report" does, but to
          // check and sign (finishInspection's `checkAndSign`).
          finish: () => {
            if (inspectionActiveJobId !== startJobId || currentJobId !== startJobId) return;
            return finishInspection({ checkAndSign: true });
          },
          // The report's copy of the walk (v143): another phone's ticks, or
          // this one's after its storage was cleared.
          remote: existingReport && existingReport.sections ? existingReport.sections.walkthrough : null,
          // v226 (NAV-1): with what this tab last wrote, so another tab's
          // ticks made meanwhile are kept (ReportUI.recordWalkState).
          saveResults: async (walkState, base) => {
            if (!(window.ReportUI && window.ReportUI.recordWalkState)) return;
            try { await window.ReportUI.recordWalkState(startJobId, walkState, base); }
            catch (err) { if (window.ErrorLog) window.ErrorLog.note(err, 'photo walk: results'); }
          },
          // A photo taken before Issue was tapped, moved onto the item it
          // shows (v151). Its zone is what files it into the report.
          refile: async (captureId, label) => {
            const moved = await DB.updateCapture(captureId, { zone: label });
            if (!moved) return false;
            inspectionChecklistDone.add(label);
            renderInspectionChecklist();
            return true;
          },
          // The AI's suggestion for one shot (v148). Off the air, in the
          // demo, or on any failure there is simply no suggestion.
          suggest: (blob, item) => {
            if (!(window.AI && window.AI.checkShot) || navigator.onLine === false) return null;
            if (window.IS_TEST || window.IS_DEMO || !window.supabaseClient) return null;
            const kinds = window.WalkRollup ? window.WalkRollup.kindsFor(item) : [];
            return window.AI.checkShot(blob, item, kinds);
          },
          setZone: (label) => {
            inspectionZoneInput.value = label;
            inspectionZoneInput.dispatchEvent(new Event('input', { bubbles: true }));
          },
          // An Issue needs a photo, so tapping Issue opens the phone's camera
          // (v170). The zone is already the item's, set by the walk.
          takePhoto: () => {
            if (!inspectionActiveJobId || !inspectionCameraInput) return;
            pendingShot = shotForNow();
            inspectionCameraInput.click();
          },
          saveNotes: async (list) => {
            if (!(window.ReportUI && window.ReportUI.recordInteriorObstructions)) return false;
            try {
              const saved = await window.ReportUI.recordInteriorObstructions(startJobId, list);
              if (!saved) { toast('This report is signed, so the inside notes were not changed.'); return true; }
              toast(list.length ? 'Inside notes added to the report.' : 'Saved: nothing blocked the view inside.');
              return true;
            } catch (err) {
              if (window.ErrorLog) window.ErrorLog.note(err, 'photo walk: inside notes');
              toast(DB.describeSaveFailure(err, 'The inside notes'));
              return false;
            }
          },
          saveAnswer: async (area, value) => {
            if (!(window.ReportUI && window.ReportUI.recordAccessAnswer)) return true;
            try {
              const saved = await window.ReportUI.recordAccessAnswer(startJobId, area, value);
              if (!saved) { toast('This report is signed, so that answer was not written into it.'); return true; }
              toast('Saved to the report.');
              return true;
            } catch (err) {
              if (window.ErrorLog) window.ErrorLog.note(err, 'photo walk: ' + area + ' answer');
              toast(DB.describeSaveFailure(err, 'That answer'));
              return false;
            }
          },
        });
        photoWalk.start();
        setWalkMode(true);
      }
    } catch (err) {
      console.error('[inspection] the inspection screen failed to open:', err);
      endPhotoWalk();
      hide(inspectionModal);
      inspectionActiveJobId = null;
      toast('Could not open the inspection: ' + ((err && err.message) || err));
      resetButton();
      return;
    }

    // The inspection screen is open. renderInspectionControls hides this
    // button below, but the same element is reused for the next job, so its
    // label has to go back.
    resetButton();
    inspectionStartedAt = Date.now();
    inspectionTimerInterval = setInterval(() => {
      inspectionTimerEl.textContent = fmtTimer(Date.now() - inspectionStartedAt);
    }, 500);

    const jobIdForStart = startJobId;
    // A job that is being come back to stays in review, and keeps the time it
    // was first started: its photos are timed against that. Nothing to recover
    // either, if the app is closed half way: the walk saves as it goes.
    if (!resuming && !keepStart) await DB.updateJob(jobIdForStart, { status: 'in_progress', inspectionStartedAt });
    const job = await DB.getJob(jobIdForStart);
    renderInspectionControls(job);
    if (photoWalk) {
      toast(frontPhotoPending
        ? 'Front photo first, then follow the steps on screen.'
        : 'Carry on from the step on screen. Tap Finish and open report when you\'re done.');
    } else {
      toast('Photograph each area, setting the area as you go. Tap Finish and open report when you\'re done.');
    }

    // Both are best-effort, fire-and-forget: neither should delay the
    // inspection screen opening, and both only fill an empty field (never
    // overwrite something the technician already entered).
    let startTimeIn = Promise.resolve();
    if (window.ReportUI) {
      const hhmm = new Date(((resuming || keepStart) && job && job.inspectionStartedAt) || inspectionStartedAt).toTimeString().slice(0, 5);
      startTimeIn = window.ReportUI.prefillFieldValue(jobIdForStart, 'clientDetails', 'inspectionTime', hhmm)
        .catch((err) => console.warn('[inspection] could not prefill inspection time:', err.message || err));
    }
    // After the start time is in (v207): both can be the save that creates
    // the report, and two of those at once keep only one.
    startTimeIn.then(() => prefillWeatherAtStart(job, jobIdForStart, { resuming: resuming || keepStart }))
      .catch((err) => console.warn('[inspection] could not prefill weather:', err.message || err));
  }

  // v207 (Formitize comparison): the weather at Start. The sentence goes in
  // Weather as before; on a general pest report the wind speed, wind
  // direction and temperature go in their own fields too (ReportUI.
  // prefillWeather), each only if blank. A job typed without picking an
  // address suggestion has no coordinates, and used to get no weather at
  // all: the address itself is looked up now (Geo.ensureJobCoords). The
  // phone's own location is never asked for.
  //
  // v207 review: coming back to a job already in review keeps its first
  // start time, so a lookup now is not the weather "at start of
  // application". A resume fills the Weather sentence only, as it always
  // did; the wind and temperature are left for the technician.
  //
  // Tests never reach the real address or weather services: a lookup landing
  // part way through a test wrote into the report under it. The weather
  // test turns this on (Geo.lookupAtStartInTests) with both stubbed.
  async function prefillWeatherAtStart(job, jobId, { resuming } = {}) {
    if (!job || !window.Geo || !window.ReportUI || !window.ReportUI.prefillWeather) return;
    if (window.IS_TEST && !window.Geo.lookupAtStartInTests) return;
    let coords = (typeof job.addressLat === 'number' && typeof job.addressLng === 'number')
      ? { lat: job.addressLat, lng: job.addressLng } : null;
    if (!coords && job.address && window.Geo.ensureJobCoords) coords = await window.Geo.ensureJobCoords(job);
    if (!coords) return;
    const reading = window.Geo.fetchWeatherReading
      ? await window.Geo.fetchWeatherReading(coords.lat, coords.lng)
      : null;
    if (reading) await window.ReportUI.prefillWeather(jobId, reading, { sentenceOnly: !!resuming });
  }

  inspectionZoneInput.addEventListener('input', () => {
    inspectionZonePill.textContent = inspectionZoneInput.value.trim() || NO_AREA;
    renderInspectionChecklist();
    if (photoWalk) photoWalk.zoneChanged(inspectionZoneInput.value.trim());
  });

  // A photo has landed: a white flash over the screen and a short buzz where
  // the phone has one, so it is plain the shot was kept.
  function shutterFeedback() {
    if (inspectionFlashEl) {
      inspectionFlashEl.classList.remove('flash');
      void inspectionFlashEl.offsetWidth; // restart the animation
      inspectionFlashEl.classList.add('flash');
    }
    try { if (navigator.vibrate) navigator.vibrate(30); } catch (e) { /* not supported */ }
  }

  // Where the viewfinder used to be: the last photo taken, so the technician
  // can see it came out (and is the right way up) before moving on.
  let lastPhotoUrl = null;
  function showLastPhoto(blob) {
    if (lastPhotoUrl) { URL.revokeObjectURL(lastPhotoUrl); lastPhotoUrl = null; }
    if (!inspectionLastPhoto) return;
    if (!blob) {
      hideCoach();
      inspectionLastPhoto.removeAttribute('src');
      inspectionLastPhoto.classList.add('hidden');
      if (inspectionStageHint) inspectionStageHint.classList.remove('hidden');
      return;
    }
    lastPhotoUrl = URL.createObjectURL(blob);
    inspectionLastPhoto.src = lastPhotoUrl;
    inspectionLastPhoto.classList.remove('hidden');
    if (inspectionStageHint) inspectionStageHint.classList.add('hidden');
  }

  // ---------- Taking a photo: the phone's own camera app (v129) ----------
  // What the photo is FOR is fixed at the moment of the tap: the job, whether
  // it is the cover shot, and the step or zone on screen. The camera app can
  // be open for a while, and the photo must land where the technician was
  // standing when they reached for it, not wherever the screen is later.
  let pendingShot = null;

  function shotForNow() {
    return {
      jobId: currentJobId,
      isFront: frontPhotoPending || (frontRetake && !inspectionZoneInput.value.trim()),
      zone: (frontPhotoPending || (frontRetake && !inspectionZoneInput.value.trim())) ? 'Front Elevation' : inspectionZoneInput.value.trim(),
    };
  }

  inspectionStillBtn.addEventListener('click', () => {
    if (!inspectionActiveJobId) return;
    pendingShot = shotForNow();
    if (inspectionCameraInput) inspectionCameraInput.click();
  });

  if (inspectionGalleryBtn) {
    inspectionGalleryBtn.addEventListener('click', () => {
      if (!inspectionActiveJobId) return;
      pendingShot = shotForNow();
      if (inspectionGalleryInput) inspectionGalleryInput.click();
    });
  }

  async function takeFiles(input) {
    const files = Array.from(input.files || []);
    input.value = '';
    const shot = pendingShot || shotForNow();
    pendingShot = null;
    if (!files.length || !shot.jobId) return; // the camera was closed without a shot
    let refused = 0;
    let frontDone = false;
    // v238: a Retake from the photo coach. Only the first photo that lands
    // replaces the one it was tapped on.
    let replaces = shot.replaces || null;
    for (let i = 0; i < files.length; i++) {
      // Made a sensible size (photo-prep.js); the original is kept if that fails.
      // A file that is not a photo Scope can read (an empty file, a PDF, a
      // picture this phone cannot open) is not kept at all (v211, button-mash
      // M15): it was saved as the front photo and broke the report's cover.
      const checked = window.PhotoPrep && window.PhotoPrep.prepareChecked
        ? await window.PhotoPrep.prepareChecked(files[i])
        : { blob: window.PhotoPrep ? await window.PhotoPrep.prepare(files[i]) : files[i], readable: true };
      if (!checked.readable) { refused += 1; continue; }
      // From the gallery, several at once: only the first can be the cover.
      // A photo coach Retake of the front photo carries its own mark (the
      // shot's `replaces`): it never leaves the screen waiting for a cover,
      // so a camera closed without a shot changes nothing (v238 review R1-1).
      const isFront = shot.isFront && !frontDone && (frontPhotoPending || frontRetake || !!shot.replaces);
      if (shot.isFront) frontDone = true;
      const zone = isFront ? 'Front Elevation' : (shot.isFront ? inspectionZoneInput.value.trim() : shot.zone);
      await saveInspectionPhoto(checked.blob, { jobId: shot.jobId, isFront, zone, replaces });
      replaces = null;
    }
    if (refused) {
      toast(refused === files.length
        ? (files.length === 1 ? 'That file is not a photo Scope can read, so it was not kept. Take the photo again.'
          : 'Those files are not photos Scope can read, so none was kept. Take the photo again.')
        : `${refused} of those files ${refused === 1 ? 'is not a photo' : 'are not photos'} Scope can read, so ${refused === 1 ? 'it was' : 'they were'} not kept.`);
    }
  }

  if (inspectionCameraInput) inspectionCameraInput.addEventListener('change', () => takeFiles(inspectionCameraInput));
  if (inspectionGalleryInput) inspectionGalleryInput.addEventListener('change', () => takeFiles(inspectionGalleryInput));

  // v238: every photo saved here is then looked at by the photo coach
  // (photo-coach.js), and a Retake replaces the photo it was tapped on.
  async function saveInspectionPhoto(blob, opts) {
    const capture = await saveInspectionPhotoNow(blob, opts);
    if (capture) await coachAfterSave(blob, capture, opts);
  }

  async function saveInspectionPhotoNow(blob, { jobId, isFront, zone, replaces }) {
    let capture;
    hideCoach();
    try {
      capture = await DB.addCapture({ jobId, zone, type: 'photo', photoBlob: blob });
    } catch (err) {
      // Never silent: a technician moves on the moment they have taken the
      // shot. Say the photo is NOT kept. The cover prompt is still up, so the
      // front photo can simply be taken again.
      if (window.ErrorLog) window.ErrorLog.note(err, 'camera: save photo');
      toast(DB.describeSaveFailure(err, 'That photo'));
      return null;
    }
    shutterFeedback();
    showLastPhoto(blob);
    lastPhotoCaptureId = capture.id;
    frontRetake = false;

    if (!isFront) {
      if (zone && inspectionChecklistItems.some((item) => item.label === zone)) {
        inspectionChecklistDone.add(zone);
        renderInspectionChecklist();
      }
      // A retake of a photo already filed under an item is filed the same
      // way (by its zone): the walk is not asked "What's in this photo?".
      const filedRetake = !!replaces && !!zone && inspectionChecklistItems.some((item) => item.label === zone);
      if (photoWalk && !filedRetake) photoWalk.photoSaved(blob, capture.id);
      toast('Photo saved');
      return capture;
    }

    showFrontPhotoPrompt(false);
    // The cover is a wide block on an A4 page. A portrait shot gets
    // letterboxed into it with the house small in the middle, and a house is
    // wider than it is tall anyway, so this is checked rather than only asked
    // for. It warns and keeps the photo: a usable-but-tall cover beats none.
    let portrait = false;
    try {
      const bitmap = await createImageBitmap(blob);
      portrait = bitmap.height > bitmap.width;
      bitmap.close();
      if (portrait) frontRetake = true;
    } catch (e) { /* some browsers refuse createImageBitmap on a fresh blob; not worth a message */ }

    // Marked so a later visit does not ask for the cover shot again, and put
    // straight into the report's cover field.
    await DB.updateCapture(capture.id, { isFrontElevation: true });
    if (window.ReportUI && window.ReportUI.attachCoverPhoto) {
      await window.ReportUI.attachCoverPhoto(jobId, blob, capture.id)
        .catch((err) => console.warn('[inspection] could not set the cover photo:', err.message || err));
    }
    // The portrait warning is the message left on screen (v180): it was
    // shown first and covered at once by "Front photo saved".
    const nextName = photoWalk ? photoWalk.frontSaved() : '';
    const house = houseScreenWanted(jobId);
    if (portrait) toast(`Front photo saved, but it is portrait. Turn the phone sideways and tap ${house ? 'Retake' : 'Take photo again'}: the next photo replaces it.`);
    else if (house) toast('Front photo saved. Check the house details under it, then Looks right.');
    else if (photoWalk) toast('Front photo saved. Next: ' + nextName + '.');
    else toast('Front photo saved. Now work through the property.');
    // Reading it is best-effort and must not hold up the walkthrough.
    draftPropertyFromFrontPhoto(jobId, blob);
    if (house) showHouseScreen(jobId, blob, nextName, capture.id);
    return capture;
  }

  // ---------- The photo coach (v238, photo-coach.js) ----------
  // Tal's to-do list 2.7: "this photo is blurry / too dark" before you
  // leave. The photo just saved is looked at on the phone; only one that
  // looks blurry, too dark or washed out gets a line above the buttons:
  // Retake or Keep it. It advises: nothing waits for an answer, and the
  // next photo taken simply takes the line away (the photo is listed again
  // before signing, report.js). Retake opens the camera for the same spot;
  // the photo it was tapped on is replaced only once the new one has
  // landed, by the same delete a person makes (deletePhotoFromJob, with
  // its rules), so a camera closed without a shot changes nothing.
  let lastPhotoCaptureId = null;
  let coachShowing = null; // { jobId, captureId, el }

  function hideCoach() {
    if (coachShowing && coachShowing.el) coachShowing.el.remove();
    coachShowing = null;
    // And one just answered, still holding its place: the screen has moved on.
    if (inspectionModal) inspectionModal.querySelectorAll('.photo-coach.photo-coach-done').forEach((n) => n.remove());
  }

  function coachLabel(capture) {
    if (!capture) return '';
    if (capture.isFrontElevation) return 'Front photo';
    const z = String(capture.zone || '').trim();
    return z.length > 40 ? z.slice(0, 39) + '…' : z;
  }

  function showCoach({ jobId, captureId, why, label, isFront, zone }) {
    hideCoach();
    if (!window.PhotoCoach || !inspectionModal || inspectionActiveJobId !== jobId) return;
    const controls = inspectionStillBtn ? inspectionStillBtn.parentNode : null;
    if (!controls || controls.parentNode !== inspectionModal) return;
    const el = window.PhotoCoach.strip({
      why, label, id: captureId,
      onRetake: () => coachRetake({ jobId, captureId, isFront, zone }),
      onKeep: () => {
        window.PhotoCoach.answer(jobId, captureId, 'kept');
        coachShowing = null;
      },
    });
    el.id = 'photo-coach-strip';
    // A line just answered, still holding its place (photo-coach.js), goes now.
    inspectionModal.querySelectorAll('.photo-coach').forEach((n) => n.remove());
    inspectionModal.insertBefore(el, controls);
    coachShowing = { jobId, captureId, el };
  }

  // Straight from the tap: the camera has to be opened inside it.
  function coachRetake({ jobId, captureId, isFront, zone }) {
    coachShowing = null;
    if (inspectionActiveJobId !== jobId || !inspectionCameraInput) return;
    // Nothing shared is set here (v238 review R1-1): the shot itself says it
    // is the front photo, so closing the camera leaves the next photo as it was.
    const shot = { jobId, isFront: !!isFront, zone: isFront ? 'Front Elevation' : (zone || ''), replaces: captureId };
    pendingShot = shot;
    inspectionCameraInput.click();
    // Filed under an item since it was taken ("What's in this photo?"):
    // the new one goes where the old one is now.
    if (!isFront) {
      DB.getCaptures(jobId).then((list) => {
        const old = list.find((c) => c.id === captureId);
        if (old && old.zone) shot.zone = old.zone;
      }).catch(() => {});
    }
  }

  async function coachAfterSave(blob, capture, { jobId, isFront, zone, replaces }) {
    if (replaces && replaces !== capture.id) {
      // Not awaited: a technician's delete can wait on the server, and the
      // new photo is looked at now.
      replaceRetaken(jobId, replaces, { id: capture.id, blob }).catch((err) => { if (window.ErrorLog) window.ErrorLog.note(err, 'photo coach: replace'); });
    }
    // The front photo's "The house" screen is up over it (v238 review
    // R3-238-3): the words go on that screen, beside its own Retake, and no
    // line follows once Looks right is tapped.
    const house = houseCoach && houseCoach.captureId === capture.id ? houseCoach : null;
    if (!window.PhotoCoach) { if (house) house.resolve(null); return; }
    let res = null;
    try { res = await window.PhotoCoach.check(blob); } catch (e) { res = null; }
    // Which photo was looked at last (read by the tests).
    if (inspectionModal) inspectionModal.dataset.coachLooked = capture.id;
    if (res) window.PhotoCoach.note(jobId, capture.id, res.why);
    if (house) { house.resolve(res ? res.why : null); return; }
    if (!res) return;
    // A newer photo has landed meanwhile, or the screen was closed.
    if (inspectionActiveJobId !== jobId || lastPhotoCaptureId !== capture.id) return;
    showCoach({ jobId, captureId: capture.id, why: res.why, label: isFront ? 'Front photo' : coachLabel({ zone }), isFront, zone });
  }

  // The person tapped Retake and the new photo is in: the first one goes,
  // by the same rules as Delete. Signed or not theirs: both stay, said so.
  // `fresh` { id, blob }: the new photo, which takes the first one's place
  // in the report (v238 review R1-2).
  async function replaceRetaken(jobId, oldId, fresh) {
    const rule = await photoDeleteRule(jobId);
    if (!rule.ok) {
      if (window.PhotoCoach) window.PhotoCoach.answer(jobId, oldId, 'kept');
      toast('New photo saved. The first one stays on the job: ' + photoDeleteRefusalText(rule, 1, false).text);
      return;
    }
    let inReport = null;
    try {
      if (window.ReportUI && window.ReportUI.whereCaptureIsInReport) inReport = await window.ReportUI.whereCaptureIsInReport(jobId, oldId);
    } catch (e) { inReport = null; }
    if (inReport && (inReport.signed || inReport.submitted)) {
      if (window.PhotoCoach) window.PhotoCoach.answer(jobId, oldId, 'kept');
      toast('New photo saved. The first one is in the signed report, so it stays.');
      return;
    }
    const r = await deletePhotoFromJob(jobId, oldId, !!inReport, '', fresh || null);
    if (window.PhotoCoach) window.PhotoCoach.forget(jobId, oldId);
    capturesChanged(jobId);
    if (r !== 'refused' && photoWalk && photoWalk.photoGone && inspectionActiveJobId === jobId) photoWalk.photoGone(oldId);
    toast(r === 'refused'
      ? 'New photo saved. The first one could not be removed, so both are on the job.'
      : 'Retaken: the new photo replaces the first one.');
  }

  // From the report (report.js, "Photos to look at"): the photo, large.
  window.photoCoachShowPhoto = (captureId) => openDetail(captureId);
  // ...and Retake: back on the inspection screen with that photo and its
  // line, so the camera opens from a tap there.
  window.photoCoachRetakeFrom = async (jobId, captureId) => {
    if (!jobId || !captureId || typeof window.resumeInspection !== 'function') return false;
    const capture = (await DB.getCaptures(jobId).catch(() => [])).find((c) => c.id === captureId);
    if (!capture) return false;
    if (!await window.resumeInspection(jobId) || inspectionActiveJobId !== jobId) return false;
    showLastPhoto(capture.photoBlob || null);
    lastPhotoCaptureId = captureId;
    const why = (window.PhotoCoach && window.PhotoCoach.flagged(jobId, captureId)) || 'blurry';
    showCoach({ jobId, captureId, why, label: coachLabel(capture), isFront: !!capture.isFrontElevation, zone: capture.zone || '' });
    return true;
  };

  // ---------- The house (v229, Option A) ----------
  // Tal, 15 Dec 2026: "go with option A". The front photo's screen goes on
  // to the house details as chips under the photo (ReportUI.openHouseScreen),
  // chosen already from last visit or the AI's read of this photo, so they
  // are not asked one at a time after the walk. Only on a timber pest
  // inspection walked on the v229 list: a walk begun before keeps its own
  // way. The suite starts inspections in dozens of places; only the tests
  // about this screen switch it on.
  function houseScreenWanted(jobId) {
    if (window.IS_TEST && !window.HOUSE_SCREEN_IN_TEST) return false;
    if (!photoWalk || !window.ReportUI || !window.ReportUI.openHouseScreen || inspectionActiveJobId !== jobId) return false;
    return inspectionChecklistItems.some((item) => Number(item.checklistSet) >= 2);
  }
  // v238 review (R3-238-3): the photo coach's words about the front photo
  // are said on this screen, under the photo and beside its Retake, which
  // then replaces the photo as the coach's own Retake does.
  let houseCoach = null; // { captureId, resolve(why | null) }
  async function showHouseScreen(jobId, blob, nextName, captureId) {
    let result = 'none';
    let resolveWhy = () => {};
    const coachWhy = new Promise((resolve) => { resolveWhy = resolve; });
    const mine = captureId ? { captureId, resolve: resolveWhy } : null;
    houseCoach = mine;
    if (!mine) resolveWhy(null);
    try {
      result = await window.ReportUI.openHouseScreen(jobId, { container: inspectionModal, photoBlob: blob, coachWhy });
    } catch (err) {
      console.warn('[inspection] the house details did not open:', err.message || err);
      return;
    } finally {
      if (houseCoach === mine) houseCoach = null;
      resolveWhy(null);
    }
    if (inspectionActiveJobId !== jobId) return;
    if (result === 'retake') {
      // The next photo replaces the cover, and the house screen comes back with it.
      showFrontPhotoPrompt(true);
      pendingShot = shotForNow();
      // Flagged by the coach: the new photo replaces this one (as Retake on
      // the coach's line does), rather than leaving a blurry spare on the job.
      if (captureId && window.PhotoCoach && window.PhotoCoach.flagged(jobId, captureId)) pendingShot.replaces = captureId;
      if (inspectionCameraInput) inspectionCameraInput.click();
    } else if (result === 'done') {
      toast('House details saved. Next: ' + (nextName || 'the walk') + '.');
    }
  }

  let finishInspectionInProgress = false;

  // { checkAndSign } (v229): the walk ended itself (Inside's Save with
  // nothing left to do). HOOK for the one-page "Check and sign" (Option A):
  // when ReportUI.openCheckAndSign exists it opens that; until then the
  // report opens, as "Finish and open report" does.
  async function finishInspection(opts) {
    const checkAndSign = !!(opts && opts.checkAndSign === true);
    // Guard against double-taps and make sure a tap is NEVER silently
    // swallowed — "I tapped Finish and nothing happened" is what this
    // function's whole shape exists to prevent.
    if (finishInspectionInProgress) return;
    finishInspectionInProgress = true;
    finishInspectionBtn.disabled = true;
    inspectionFinishBtn.disabled = true;
    const jobIdAtStart = currentJobId;

    // Outer safety net covering the whole function: if anything below hangs,
    // put the button back into a usable state and say plainly what it was
    // doing, rather than leaving it stuck disabled. Photo sessions finish far
    // faster than the old video ones — there is no multi-hundred-megabyte
    // write any more — but a slow device writing a dozen full-resolution
    // photographs still deserves headroom.
    let watchdogFired = false;
    let finishStage = 'closing the camera';
    const setStage = (s) => { finishStage = s; };

    const progressTimer = setInterval(() => {
      if (!watchdogFired) toast('Opening your report: ' + finishStage + '…');
    }, 4000);

    const watchdog = setTimeout(() => {
      watchdogFired = true;
      console.warn('[inspection] finishInspection watchdog fired after 45s while ' + finishStage);
      toast('Still stuck while ' + finishStage + '. Your photos are saved on this device — reopen the job and tap Finish and open report again.');
      finishInspectionInProgress = false;
      finishInspectionBtn.disabled = false;
      inspectionFinishBtn.disabled = false;
    }, 45000);

    try {
      closeInspectionModal();
      // v211 (button-mash run): "Finish and open report" and the report's
      // "Sign and finish" sit on the same spot, and a double tap fired both.
      // Armed as the walk closes and again as the report is drawn.
      if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();

      setStage('updating the job');
      let endedJob = null;
      try {
        endedJob = await DB.updateJob(jobIdAtStart, { status: 'review', inspectionEndedAt: Date.now() });
      } catch (err) {
        console.error('[inspection] updateJob failed:', err);
        if (!watchdogFired) toast('Could not update the job status: ' + (err.message || err));
        return;
      }

      // v207 (Formitize comparison): the finish time of a general pest
      // treatment is the moment Finish was tapped, as the start time is the
      // moment Start was. Only if blank, and it can be changed. The "Now"
      // chip gave the time the paperwork was done, which is wrong whenever
      // it is done later. Awaited: the photo filing below saves the same
      // report, and two saves at once can lose one.
      if (endedJob && endedJob.jobType === 'pest_treatment' && endedJob.inspectionEndedAt && window.ReportUI) {
        const finishedAt = new Date(endedJob.inspectionEndedAt).toTimeString().slice(0, 5);
        await window.ReportUI.prefillFieldValue(jobIdAtStart, 'clientDetails', 'applicationFinishTime', finishedAt)
          .catch((err) => console.warn('[inspection] could not prefill the finish time:', err.message || err));
      }

      // Files each checklist photo into the report field it belongs to
      // (photo-checklists.js's schemaSection/schemaField) — organizing, not
      // AI. The AI pass below reads across every section in one go, so it
      // isn't duplicated here per section.
      setStage('filing checklist photos');
      if (window.ReportUI && window.ReportUI.attachChecklistPhotos) {
        await window.ReportUI.attachChecklistPhotos(jobIdAtStart)
          .catch((err) => console.warn('[inspection] could not file checklist photos:', err.message || err));
      }

      // Anything photographed without a checklist match — an "Other" shot,
      // or something added straight into the report editor — gets sorted
      // into the right field automatically, same as the checklist photos
      // just filed above.
      setStage('sorting general photos');
      if (window.ReportUI && window.ReportUI.sortGeneralPhotos) {
        await window.ReportUI.sortGeneralPhotos(jobIdAtStart)
          .catch((err) => console.warn('[inspection] could not sort general photos:', err.message || err));
      }

      // This is the whole point of "Generate Form": read every photo taken
      // and draft the whole report from what's in them. Fire-and-forget
      // because the technician should reach the report immediately rather
      // than waiting on it — jobIdAtStart is captured since they may
      // navigate away before it resolves.
      setStage('reading the photos');
      let photoCount = 0;
      try {
        const captures = await DB.getCaptures(jobIdAtStart);
        const photos = captures.filter((c) => c.photoBlob);
        photoCount = photos.length;
        // v178: back from finishing the walk with no new photograph. There
        // is nothing new for the AI to read, so it is not asked a second time.
        const nothingNew = !!resumedFrom && resumedFrom.jobId === jobIdAtStart && photos.length <= resumedFrom.photos;
        resumedFrom = null;

        if (photos.length && window.AI && window.ReportUI && !nothingNew) {
          const jobForAi = await DB.getJob(jobIdAtStart);
          window.AI.analyzeInspectionPhotos(photos, jobForAi && jobForAi.jobType)
            .then((result) => window.ReportUI.applyAiDraft(jobIdAtStart, result))
            .then(() => toast('Your photos have been read. Review the AI-suggested answers in the report.'))
            .catch((err) => {
              // Only logging this would make a failure indistinguishable from
              // "Generate Form does nothing", which is how it once looked.
              // The reason matters too: "retry" is wrong advice when the
              // cause is a server that hasn't been deployed, and the
              // technician would sit there retrying forever.
              console.warn('[ai draft] photo analysis failed:', err.message || err);
              const why = (window.AI && window.AI.humanError) ? window.AI.humanError(err) : (err.message || err);
              toast('The AI could not read your photos: ' + why);
            });
        }
      } catch (err) {
        console.warn('[inspection] could not start photo analysis:', err.message || err);
      }

      toast(photoCount
        ? `Opening the report with your ${photoCount} photo${photoCount === 1 ? '' : 's'}.`
        : 'Opening the report. No photos were taken.');

      try {
        if (checkAndSign && typeof ReportUI.openCheckAndSign === 'function') await ReportUI.openCheckAndSign(jobIdAtStart);
        else await ReportUI.openReview(jobIdAtStart);
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
      } catch (err) {
        console.error('[inspection] openReview failed:', err);
        if (!watchdogFired) toast('Photos saved, but the report view failed to open — open it from the job screen instead.');
      }
    } finally {
      clearInterval(progressTimer);
      clearTimeout(watchdog);
      // If the watchdog already fired and reset everything, don't stomp on
      // state a second time — a fresh tap may already have set it back.
      if (!watchdogFired) {
        finishInspectionInProgress = false;
        finishInspectionBtn.disabled = false;
        inspectionFinishBtn.disabled = false;
      }
    }
  }

  startInspectionBtn.addEventListener('click', () => startInspection());
  // "Finish the walk-through" on the report (report.js, v178): the job's
  // screen, then the inspection over it, opened at the first thing still to
  // do. Finish and open report then lands back on the report.
  window.resumeInspection = async function (jobId) {
    if (!jobId) return false;
    await showJobView(jobId);
    if (currentJobId !== jobId) return false;
    await startInspection();
    return true;
  };
  // v229 (Option A): Start on Today's card for a timber pest inspection
  // starts it, with no second "Start inspection" on the job's screen. The
  // job's screen is opened first (it is where the inspection closes back
  // to), and only a job whose screen offers Start inspection right now is
  // started: anything else (a spray, a certificate, a job this person may
  // not start) stays on the job's screen, as before.
  window.startInspectionFor = async function (jobId) {
    if (!jobId) return false;
    await showJobView(jobId);
    if (currentJobId !== jobId) return false;
    const job = await DB.getJob(jobId);
    if (!job || job.status !== 'new' || currentJobType === 'pest_treatment' || currentJobForm !== 'timber_pest_inspection') return false;
    if (!startInspectionBtn || startInspectionBtn.disabled || startInspectionBtn.classList.contains('hidden') || !startInspectionBtn.getClientRects().length) return false;
    await startInspection();
    return true;
  };
  // Not passed the click itself: finishInspection's argument is its options.
  finishInspectionBtn.addEventListener('click', () => finishInspection());
  // v259: with nothing taken yet, Finish is most likely a slip, so it asks.
  let askingToFinish = false;
  inspectionFinishBtn.addEventListener('click', async () => {
    if (askingToFinish || finishInspectionInProgress) return;
    askingToFinish = true;
    try {
      const jobId = currentJobId;
      const taken = await DB.getCaptures(jobId).catch(() => null);
      if (taken && !taken.length) {
        const ok = await askConfirm('You have not taken any photos on this job. You can still add some later from the job.',
          { title: 'Finish with no photos?', okLabel: 'Finish anyway', cancelLabel: 'Go back' });
        if (!ok || currentJobId !== jobId || inspectionModal.classList.contains('hidden')) return;
      }
    } finally {
      askingToFinish = false;
    }
    finishInspection();
  });

  // A way out that is not "Finish" (v186). The break-it test found the front-
  // photo step had only Take photo, Gallery and Finish: Back said "finish or
  // cancel first" with nothing to cancel, so the only exit moved an empty job
  // to Report review. Leaving keeps every photo and answer (the walk saves as
  // it goes); Start inspection on the job carries on from the same step.
  // Built here, not in index.html, so a stale cached page still gets it.
  let inspectionLeaveBtn = null;
  if (inspectionModal) {
    inspectionLeaveBtn = document.createElement('button');
    inspectionLeaveBtn.id = 'inspection-leave-btn';
    inspectionLeaveBtn.type = 'button';
    inspectionLeaveBtn.className = 'btn btn-secondary inspection-leave-btn';
    inspectionLeaveBtn.textContent = 'Leave for now';
    inspectionModal.appendChild(inspectionLeaveBtn);
  }
  let leavingInspection = false;
  async function leaveInspection() {
    if (leavingInspection || !inspectionModal || inspectionModal.classList.contains('hidden')) return false;
    leavingInspection = true;
    try {
      // v226 (bug hunt APPR-5): in the words of the button the job shows
      // (continueLabel). A spray job has "Add more photos", not "Continue
      // inspection".
      const leavingJob = await DB.getJob(inspectionActiveJobId || currentJobId).catch(() => null);
      const what = leavingJob && leavingJob.jobType === 'pest_treatment' ? 'treatment' : 'inspection';
      const button = continueLabel(leavingJob || {}).replace(/^\S+\s+/, '');
      const ok = await askConfirm(
        `The photos and answers so far are kept. Tap ${button} on the job to carry on from this step.`,
        { title: `Leave the ${what} for now?`, okLabel: 'Leave for now', cancelLabel: 'Stay' },
      );
      if (!ok || inspectionModal.classList.contains('hidden')) return false;
      const jobId = inspectionActiveJobId || currentJobId;
      closeInspectionModal();
      // v211: left on purpose, so the job offers Continue, not "Recover".
      if (jobId) markLeftOnPurpose(jobId, true);
      if (jobId) await showJobView(jobId);
      toast(`${what.charAt(0).toUpperCase()}${what.slice(1)} left for now. Your photos are kept.`);
      return true;
    } finally {
      leavingInspection = false;
    }
  }
  // Both ways out of the inspection screen (Finish, Leave for now) clear
  // the same things; one place, so the next piece of state is cleared on both.
  function closeInspectionModal() {
    // v229: the house details, if still open, go with the inspection.
    if (window.ReportUI && window.ReportUI.closeHouseScreen) window.ReportUI.closeHouseScreen();
    clearInterval(inspectionTimerInterval);
    inspectionActiveJobId = null;
    pendingShot = null;
    hideCoach();
    lastPhotoCaptureId = null;
    showLastPhoto(null);
    endPhotoWalk();
    hide(inspectionModal);
  }
  window.leaveInspection = leaveInspection;
  if (inspectionLeaveBtn) inspectionLeaveBtn.addEventListener('click', () => leaveInspection());

  // ---------- Business details ----------
  // The name, licence number and phone that go on every document. These used
  // to be constants in three schema files and two renderers; editing them
  // meant a deploy, which is not a thing a person can do from a driveway.
  //
  // Built in JS rather than index.html for the reason renderJobPermissions
  // gives: a stale cached shell must not be able to hide the screen that
  // fixes a wrong licence number on outgoing reports.
  const businessDetailsBtn = document.getElementById('business-details-btn');
  // Also in More (v165): the office-admin test looked there for settings and
  // business details, and the top-bar link was called "Business", the same
  // word as "Business figures".
  const openSettingsBtn = document.getElementById('open-settings-btn');
  if (openSettingsBtn) {
    openSettingsBtn.addEventListener('click', () => {
      const sheet = document.getElementById('more-sheet');
      if (sheet) sheet.classList.add('hidden');
      openBusinessDetails();
    });
  }

  const BUSINESS_FIELDS = [
    { key: 'name', label: 'Registered business name' },
    { key: 'tradingName', label: 'Trading name (what clients see)' },
    { key: 'abn', label: 'ABN' },
    { key: 'licenceNumber', label: 'Pest management licence number' },
    { key: 'phone', label: 'Phone' },
    { key: 'email', label: 'Email' },
    { key: 'address', label: 'Address' },
    { key: 'website', label: 'Website' },
  ];

  // opts.focus: the key of the box to start in (v246 review R2-7: the
  // invoice's "Add the ABN" opens straight at the ABN).
  async function openBusinessDetails(opts) {
    // A subcontractor has no business details to edit here: the business is
    // their host's. The same button opens their own details instead (v166).
    if (isSubUser()) { window.Subcontractor.openMyDetails(); return; }
    if (!window.Org) {
      toast(window.IS_DEMO
        ? 'Business details, the team and message settings are set up in the real app once you sign in. The demo has none.'
        : 'Business details are not available in this mode.');
      return;
    }
    // Refreshed first so two devices cannot quietly overwrite each other with
    // whatever each happened to have cached.
    await window.Org.refresh().catch(() => {});
    const current = window.Org.get();

    const existing = document.getElementById('business-panel');
    if (existing) existing.remove();

    const panel = document.createElement('section');
    panel.id = 'business-panel';
    panel.className = 'modal';

    const card = document.createElement('div');
    card.className = 'business-card';

    const h = document.createElement('h2');
    h.textContent = 'Settings';
    card.appendChild(h);
    // One Settings screen (v173): it was "Settings" in one place and
    // "Business details and team" in another. Business details is its first part.
    const sub = document.createElement('h3');
    sub.className = 'business-subhead';
    sub.textContent = 'Business details';
    card.appendChild(sub);

    const hint = document.createElement('p');
    hint.className = 'business-hint';
    hint.textContent = 'These appear on every report and invoice you issue. '
      + 'Changing them here changes what new documents say — reports already '
      + 'signed keep the details they had then. (The name, logo and '
      + 'colour at the top of a report are kept for reports signed from this update on.)';
    card.appendChild(hint);

    const inputs = {};
    for (const f of BUSINESS_FIELDS) {
      const wrap = document.createElement('label');
      wrap.className = 'business-field';
      wrap.appendChild(Object.assign(document.createElement('span'), {
        className: 'business-label', textContent: f.label,
      }));
      const input = document.createElement('input');
      input.type = 'text';
      input.id = `business-${f.key}`;
      input.value = current[f.key] || '';
      inputs[f.key] = input;
      wrap.appendChild(input);
      card.appendChild(wrap);
    }
    // v255 (migration 089): the state or territory. The owner's, once the
    // server has the column.
    let stateSelect = null;
    if (window.Availability && isAdminUser() && !isSubUser() && (current.stateSupported || window.IS_DEMO)) {
      const wrap = document.createElement('label');
      wrap.className = 'business-field';
      wrap.appendChild(Object.assign(document.createElement('span'), { className: 'business-label', textContent: 'State or territory' }));
      stateSelect = document.createElement('select');
      stateSelect.id = 'business-state';
      for (const [k, s] of Object.entries(window.Availability.STATES)) {
        stateSelect.appendChild(Object.assign(document.createElement('option'), { value: k, textContent: s.name }));
      }
      stateSelect.value = window.Org.state();
      const why = document.createElement('p');
      why.className = 'business-hint';
      why.id = 'business-state-hint';
      const drawWhy = () => {
        const s = window.Availability.STATES[stateSelect.value];
        why.textContent = `Clients are told times in ${s.clock} time, and online booking skips ${s.name}'s public holidays. `
          + 'Local show days are not included: use Block out time for those.';
      };
      stateSelect.addEventListener('change', drawWhy);
      drawWhy();
      wrap.appendChild(stateSelect);
      card.appendChild(wrap);
      card.appendChild(why);
    }
    // v246 review (R2-3): with no business email nothing can be emailed for
    // the business (reports, invoices, reminders, the new-order alert: the
    // server refuses or skips them). Said under the box while it is blank.
    if (inputs.email) {
      const none = document.createElement('p');
      none.className = 'business-hint field-note-warn';
      none.id = 'business-email-none';
      none.textContent = 'Without a business email, Scope cannot email your reports, invoices or order alerts.';
      const drawNone = () => none.classList.toggle('hidden', !!inputs.email.value.trim());
      inputs.email.addEventListener('input', drawNone);
      drawNone();
      inputs.email.closest('label').after(none);
    }

    // v246 (migration 085, audit PROD-2, payment-details.js): registered for
    // GST or not (what new invoices and quotes start with), and how clients
    // pay: printed on invoices, in the invoice email and on the client page.
    // The owner's alone, once the server has the columns. Right under the
    // ABN, which a tax invoice needs.
    let paymentSection = null;
    if (window.PaymentDetails && isAdminUser() && !isSubUser() && (current.paymentSupported || window.IS_DEMO)) {
      paymentSection = window.PaymentDetails.settingsSection(current, () => (inputs.abn ? inputs.abn.value : current.abn));
      if (inputs.abn) inputs.abn.addEventListener('input', paymentSection.redraw);
      card.appendChild(paymentSection.node);
    }

    // The logo that heads every report (v166, migration 048). Only offered
    // once the server has somewhere to keep it.
    let logoValue = current.logoDataUrl || '';
    if (current.logoSupported) {
      const head = document.createElement('h3');
      head.className = 'business-subhead';
      head.textContent = 'Logo';
      const about = document.createElement('p');
      about.className = 'business-hint';
      about.textContent = 'Printed at the top of every report. Choose a PNG or JPG picture; it is made smaller for you.';
      const preview = document.createElement('img');
      preview.id = 'business-logo-preview';
      preview.className = 'business-logo-preview';
      preview.alt = 'Your logo';
      const file = document.createElement('input');
      file.type = 'file';
      file.accept = 'image/png,image/jpeg,image/webp';
      file.className = 'hidden';
      file.id = 'business-logo-file';
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'btn btn-outline full';
      pick.id = 'business-logo-pick';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'link-btn';
      remove.id = 'business-logo-remove';
      remove.textContent = 'Remove the logo';
      const drawLogo = () => {
        const safe = window.HtmlSafe ? window.HtmlSafe.imageSrc(logoValue) : '';
        if (safe) preview.src = safe; else preview.removeAttribute('src');
        preview.classList.toggle('hidden', !safe);
        remove.classList.toggle('hidden', !safe);
        pick.textContent = safe ? 'Choose a different logo' : 'Choose a logo';
      };
      pick.addEventListener('click', () => file.click());
      file.addEventListener('change', async () => {
        const chosen = file.files && file.files[0];
        file.value = '';
        if (!chosen) return;
        try {
          logoValue = await window.Org.prepareLogo(chosen);
          drawLogo();
          toast('Logo ready. Tap Save to keep it.');
        } catch (e) {
          toast(e.message || 'That picture could not be used.');
        }
      });
      remove.addEventListener('click', () => { logoValue = ''; drawLogo(); toast('Logo removed. Tap Save to keep the change.'); });
      card.append(head, about, preview, file, pick, remove);
      drawLogo();
    }

    // The brand colour (v196, migration 051). One colour; the reports, the
    // invoice, the client page and the emails all take it. Shown next to
    // how it will read as a heading and as a button, since a pale brand is
    // darkened for text (brand.js) and the owner should see that here.
    let colourValue = current.brandColour || '';
    if (current.colourSupported && window.Brand) {
      const head = document.createElement('h3');
      head.className = 'business-subhead';
      head.textContent = 'Brand colour';
      const about = document.createElement('p');
      about.className = 'business-hint';
      about.textContent = 'Used on your reports, invoices, the client page and your emails. Leave it to use Scope’s green.';
      const row = document.createElement('div');
      row.className = 'brand-colour-row';
      const picker = document.createElement('input');
      picker.type = 'color';
      picker.id = 'business-brand-colour';
      picker.setAttribute('aria-label', 'Brand colour');
      const sample = document.createElement('div');
      sample.className = 'brand-sample';
      sample.id = 'business-brand-sample';
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'link-btn';
      reset.id = 'business-brand-reset';
      reset.textContent = 'Use Scope’s green';
      const drawColour = () => {
        const b = window.Brand.brandFrom(colourValue);
        picker.value = b.colour;
        sample.innerHTML = '';
        const heading = document.createElement('span');
        heading.className = 'brand-sample-heading';
        heading.style.color = b.text;
        heading.textContent = (inputs.tradingName && inputs.tradingName.value.trim()) || (inputs.name && inputs.name.value.trim()) || 'Your business';
        const button = document.createElement('span');
        button.className = 'brand-sample-button';
        button.style.background = b.colour;
        button.style.color = b.ink;
        button.textContent = 'Open the report';
        sample.append(heading, button);
        reset.classList.toggle('hidden', !b.chosen);
      };
      picker.addEventListener('input', () => { colourValue = window.Brand.normalise(picker.value); drawColour(); });
      reset.addEventListener('click', () => { colourValue = ''; drawColour(); toast('Back to Scope’s green. Tap Save to keep the change.'); });
      row.append(picker, sample);
      card.append(head, about, row, reset);
      drawColour();
    }

    // Settings > Services (v210, services.js): what New Job offers. The
    // owner's alone (the database lets only admins write the business row);
    // technicians use the list on New Job and have nothing to change here.
    // Its own screen with its own Save, so a list of a dozen services is not
    // squeezed into this form.
    if (window.Services && isAdminUser() && !isSubUser()) {
      const head = document.createElement('h3');
      head.className = 'business-subhead';
      head.textContent = 'Services';
      const about = document.createElement('p');
      about.className = 'business-hint';
      about.id = 'business-services-count';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn btn-outline full';
      open.id = 'business-services-open';
      // v210 review: counted again when the list is saved (it said "14" after
      // one was hidden), and before the server has 059 the button says what
      // it does: the list can be looked at, not changed.
      const drawServicesCount = () => {
        const shown = window.Services.list().length;
        about.textContent = `${shown} service${shown === 1 ? '' : 's'} on New Job. Each sets the form, how long it is booked for, the starting price, its diary colour and when the client is reminded.`;
        const canChange = window.IS_DEMO || !!(window.Org && window.Org.get && (window.Org.get() || {}).servicesSupported);
        open.textContent = canChange ? 'Change services' : 'See services';
      };
      drawServicesCount();
      if (!window.__servicesCountListener) {
        window.__servicesCountListener = true;
        document.addEventListener('scope-services', () => {
          const host = document.getElementById('business-services-count');
          if (host && host.__redraw) host.__redraw();
        });
      }
      about.__redraw = drawServicesCount;
      open.addEventListener('click', () => { window.Services.openEditor(); });
      card.append(head, about, open);
    }

    // v228: Settings > Working hours (working-hours.js): the days and times
    // the business takes bookings. The owner's alone, like Services, with
    // its own screen and its own Save.
    if (window.WorkingHours && isAdminUser() && !isSubUser()) {
      card.appendChild(window.WorkingHours.settingsSection().node);
    }
    // v241: Settings > Online booking (client-orders.js): whether a client
    // ordering from their client page may pick one of the free times. The
    // owner's alone, off until ticked. Saved with the rest of Settings.
    let bookingSection = null;
    if (window.ClientOrders && window.ClientOrders.timesSettingsSection && isAdminUser() && !isSubUser()) {
      bookingSection = window.ClientOrders.timesSettingsSection();
      card.appendChild(bookingSection.node);
    }

    // Settings > Terms on your reports (v214, report-terms.js): the owner's
    // alone, like Services, with its own screen and its own Save. A
    // technician sees nothing here: the terms are the business's.
    if (window.ReportTerms && isAdminUser() && !isSubUser()) {
      const head = document.createElement('h3');
      head.className = 'business-subhead';
      head.textContent = 'Terms on your reports';
      const about = document.createElement('p');
      about.className = 'business-hint';
      about.id = 'business-terms-state';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn btn-outline full';
      open.id = 'business-terms-open';
      const drawTerms = () => {
        const own = window.ReportTerms.ownCount();
        const kinds = window.ReportTerms.KINDS.length;
        about.textContent = own
          ? `${own} of ${kinds} kinds of report print your own terms. The rest print Scope’s wording.`
          : 'Every report prints Scope’s wording. You can write your own for each kind of report.';
        open.textContent = window.ReportTerms.supported() ? 'Change the terms' : 'See the terms';
      };
      drawTerms();
      if (!window.__termsCountListener) {
        window.__termsCountListener = true;
        document.addEventListener('scope-terms', () => {
          const host = document.getElementById('business-terms-state');
          if (host && host.__redraw) host.__redraw();
        });
      }
      about.__redraw = drawTerms;
      open.addEventListener('click', () => { window.ReportTerms.openEditor(); });
      card.append(head, about, open);
    }

    // v233: Settings > Report templates (report-templates.js): the business's
    // own questions on its reports. The owner's alone, like the terms; a
    // technician or a subcontractor sees nothing here.
    if (window.ReportTemplates && isAdminUser() && !isSubUser()) {
      card.appendChild(window.ReportTemplates.settingsSection().node);
    }

    // The referral reward (v198, migration 053). It was a fixed $50 in the
    // code, right for one business and wrong for the next.
    let referralInput = null;
    if (current.referralSupported) {
      const head = document.createElement('h3');
      head.className = 'business-subhead';
      head.textContent = 'Referral reward';
      const about = document.createElement('p');
      about.className = 'business-hint';
      about.textContent = 'Taken off a client’s next invoice when someone they referred has paid. Referrals already recorded keep the amount they were recorded with.';
      const wrap = document.createElement('label');
      wrap.className = 'business-field';
      wrap.appendChild(Object.assign(document.createElement('span'), { className: 'business-label', textContent: 'Dollars off, including GST' }));
      referralInput = document.createElement('input');
      referralInput.type = 'number';
      referralInput.id = 'business-referral-credit';
      referralInput.min = '0';
      referralInput.max = '1000';
      referralInput.step = '0.01';
      referralInput.inputMode = 'decimal';
      const cents = Number.isInteger(current.referralCreditCents) ? current.referralCreditCents : 5000;
      referralInput.value = cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100);
      wrap.appendChild(referralInput);
      card.append(head, about, wrap);
    }

    // Office copies (v212, migration 060, send-sheet.js): the office gets a
    // copy of every report and invoice emailed, at this address. The owner's
    // alone, and only offered once the server has somewhere to keep it.
    let officeSection = null;
    if (window.SendSheet && isAdminUser() && !isSubUser() && (current.officeCopySupported || window.IS_DEMO)) {
      // v212 review: blank means the business email as it is on this form.
      const emailBox = inputs.email || null;
      officeSection = window.SendSheet.settingsSection(current, () => (emailBox ? emailBox.value : current.email));
      if (emailBox && officeSection.redraw) emailBox.addEventListener('input', officeSection.redraw);
      card.appendChild(officeSection.node);
    }
    // v246 (migration 085, audit PROD-1 and OPS-7, send-sheet.js): the name
    // texts come from, the new-order alert to the office, and the business's
    // own test mode. The owner's alone, once the server has the columns.
    let sendingSection = null;
    if (window.SendSheet && window.SendSheet.sendingSection && isAdminUser() && !isSubUser() && (current.sendingSupported || window.IS_DEMO)) {
      // v246 review (R2-3): where the new-order alert would go as the form
      // stands (the office copy address, else the business email).
      const alertTo = () => {
        const office = officeSection ? officeSection.value().officeCopyEmail : String(current.officeCopyEmail || '');
        return String(office || (inputs.email ? inputs.email.value : current.email) || '').trim();
      };
      sendingSection = window.SendSheet.sendingSection(current, alertTo);
      if (sendingSection.redraw) {
        if (inputs.email) inputs.email.addEventListener('input', sendingSection.redraw);
        const officeBox = officeSection ? officeSection.node.querySelector('#business-officeCopyEmail') : null;
        if (officeBox) officeBox.addEventListener('input', sendingSection.redraw);
      }
      card.appendChild(sendingSection.node);
    }

    // The client page assistant (migration 037, portal-chat). Only offered
    // once the server has somewhere to keep the setting.
    let assistantToggle = null;
    let assistantNotes = null;
    if (current.assistantSupported) {
      const head = document.createElement('h3');
      head.className = 'business-subhead';
      head.textContent = 'Client page assistant';
      card.appendChild(head);
      const about = document.createElement('p');
      about.className = 'business-hint';
      about.textContent = 'Lets clients ask questions on the page their report link opens, and get an answer straight away. '
        + 'It only knows what that page shows them (visit dates, whether the report and invoice are done) plus what you write below. '
        + 'It never describes report findings and never books anything: call backs, bookings and referrals come to you to action, '
        + 'under the 🔔 in the Diary. Each message costs a small amount of AI usage.';
      card.appendChild(about);
      const toggleWrap = document.createElement('label');
      toggleWrap.className = 'business-toggle';
      assistantToggle = document.createElement('input');
      assistantToggle.type = 'checkbox';
      assistantToggle.id = 'business-assistantEnabled';
      assistantToggle.checked = !!current.assistantEnabled;
      toggleWrap.append(assistantToggle, document.createTextNode(' Answer client questions on their client page'));
      card.appendChild(toggleWrap);
      const notesWrap = document.createElement('label');
      notesWrap.className = 'business-field';
      notesWrap.appendChild(Object.assign(document.createElement('span'), {
        className: 'business-label',
        textContent: 'What the assistant may tell clients (hours, service area, what to expect, anything you are happy to quote)',
      }));
      assistantNotes = document.createElement('textarea');
      assistantNotes.id = 'business-assistantNotes';
      assistantNotes.rows = 5;
      assistantNotes.maxLength = 3000;
      assistantNotes.value = current.assistantNotes || '';
      notesWrap.appendChild(assistantNotes);
      card.appendChild(notesWrap);
    }

    // Which optional parts the business uses (v174, parts.js). Only offered
    // once the server has somewhere to keep the choice (migration 049).
    let partsSection = null;
    if (current.partsSupported && window.Parts) {
      partsSection = window.Parts.settingsSection();
      card.appendChild(partsSection.node);
    }
    // v225: "Help improve Scope's AI", an opt-out with its own column
    // (migration 071, parts.js). The owner's choice for the business: shown
    // to an admin (the database lets only admins write the business row),
    // and only once the server has the column. The demo keeps it here.
    let aiLearningSection = null;
    if ((current.aiLearningSupported || window.IS_DEMO) && window.Parts && window.Parts.aiLearningSection && isAdminUser() && !isSubUser()) {
      aiLearningSection = window.Parts.aiLearningSection();
      card.appendChild(aiLearningSection.node);
    }
    // v238: the photo coach (photo-coach.js), on unless the owner switches
    // it off. Kept in the parts list as 'photoCoach' (no new column).
    let coachSection = null;
    if ((current.partsSupported || window.IS_DEMO) && window.PhotoCoach && isAdminUser() && !isSubUser()) {
      coachSection = window.PhotoCoach.settingsSection();
      card.appendChild(coachSection.node);
    }

    // Square (v209 part B, square.js): copy issued invoices into Square. The
    // owner's alone: the switch, whether the keys are in, and the webhook
    // address. Not in the demo, which has no server to copy from.
    let squareSection = null;
    if (window.SquareCopy && isAdminUser() && !isSubUser() && !window.IS_DEMO) {
      squareSection = window.SquareCopy.settingsSection(current);
      card.appendChild(squareSection.node);
    }

    // Reminder emails (v220, migration 069, comms.js ReminderEmails): the
    // 9 and 11 month emails. The owner's switch, off until they turn it on,
    // and "Check who would get one". Not in the demo, which sends nothing.
    let remindersSection = null;
    if (window.ReminderEmails && isAdminUser() && !isSubUser() && !window.IS_DEMO) {
      remindersSection = window.ReminderEmails.settingsSection(current);
      card.appendChild(remindersSection.node);
    }

    // SharePoint copies (sharepoint.js). Says plainly whether it is set up,
    // and offers one button to copy every finalised job's files.
    if (window.SharePoint && window.supabaseClient && !window.IS_DEMO && !window.IS_TEST) {
      const head = document.createElement('h3');
      head.className = 'business-subhead';
      head.textContent = 'SharePoint client folders';
      const state = document.createElement('p');
      state.className = 'business-hint';
      state.id = 'business-sharepoint-state';
      state.textContent = 'Checking…';
      const copyAllBtn = document.createElement('button');
      copyAllBtn.type = 'button';
      copyAllBtn.className = 'btn btn-outline full hidden';
      copyAllBtn.id = 'business-sharepoint-copy-all';
      copyAllBtn.textContent = 'Copy all signed jobs to SharePoint';
      copyAllBtn.addEventListener('click', async () => {
        copyAllBtn.disabled = true;
        try {
          const r = await window.SharePoint.copyAll((done, total, files) => {
            copyAllBtn.textContent = `Copying… ${done} of ${total} jobs (${files} files)`;
          });
          toast(r.configured
            ? `Done: ${r.copied} file${r.copied === 1 ? '' : 's'} copied from ${r.jobs} jobs${r.failed ? `, ${r.failed} jobs failed (see the error log)` : ''}.`
            : 'SharePoint is not set up yet.');
        } catch (e) {
          toast(`Copy stopped: ${e.message || e}`);
        }
        copyAllBtn.textContent = 'Copy all signed jobs to SharePoint';
        copyAllBtn.disabled = false;
      });
      card.append(head, state, copyAllBtn);
      window.SharePoint.status({ fresh: true }).then((s) => {
        if (s.configured && !s.error) {
          state.textContent = 'Connected. Signed reports, sent invoices and job photos are copied into each client\'s folder automatically.';
          copyAllBtn.classList.remove('hidden');
        } else if (s.error) {
          state.textContent = `Not working yet: ${s.error}`;
        } else {
          // v246 (audit PROD-15): no server settings named.
          state.textContent = 'Not set up yet. Once Scope support connects your SharePoint, files are copied automatically.';
        }
      });
    }

    // v228: Review requests (quick-texts.js): the owner's switch, off until
    // turned on, and the business's Google review link. Saved with the rest
    // of Settings. Each request is sent by a person from their own phone.
    let reviewSection = null;
    if (window.ReviewRequests && isAdminUser() && !isSubUser()) {
      reviewSection = window.ReviewRequests.settingsSection();
      card.appendChild(reviewSection.node);
    }

    // v231: Follow-up drafts (followup-drafts.js): on or off, the tone and a
    // sign-off line. Kept on this device; nothing is ever sent by itself.
    let draftsSection = null;
    if (window.FollowUpDrafts && isAdminUser() && !isSubUser()) {
      draftsSection = window.FollowUpDrafts.settingsSection();
      card.appendChild(draftsSection.node);
    }

    // v228: Two-step login (two-step.js). Everyone's own choice for their
    // own sign-in, owner or technician; recommended to the owner. Its own
    // screen, which saves as it goes, so nothing here waits for Save.
    if (window.TwoStep) {
      card.appendChild(window.TwoStep.settingsSection({ owner: isAdminUser() }).node);
    }

    const actions = document.createElement('div');
    actions.className = 'row gap';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn-secondary flex1';
    cancel.textContent = 'Cancel';
    // v211 (button-mash run): Esc on a PC (nav-history.js presses Cancel),
    // Back and Cancel threw away whatever had been typed here, without a word.
    // With changes they ask first, starting on "Keep editing".
    let asking = false;
    cancel.addEventListener('click', async () => {
      if (asking) return;
      if (settingsNow() !== settingsAtOpen) {
        asking = true;
        let discard = false;
        try {
          discard = await askConfirm('What you changed in Settings has not been saved.',
            { title: 'Discard your changes?', okLabel: 'Discard', cancelLabel: 'Keep editing', danger: true });
        } finally { asking = false; }
        if (!discard) return;
      }
      panel.remove();
    });

    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'btn btn-primary flex1';
    save.textContent = 'Save';
    save.addEventListener('click', async () => {
      save.disabled = true;
      const changes = {};
      for (const f of BUSINESS_FIELDS) changes[f.key] = inputs[f.key].value.trim();
      if (assistantToggle) {
        changes.assistantEnabled = assistantToggle.checked;
        changes.assistantNotes = assistantNotes.value.trim();
      }
      if (stateSelect) changes.state = stateSelect.value;
      if (current.logoSupported) changes.logoDataUrl = logoValue;
      if (current.colourSupported) changes.brandColour = colourValue;
      if (referralInput) {
        const dollars = Number(String(referralInput.value).replace(/[^0-9.]/g, ''));
        if (!Number.isFinite(dollars) || dollars < 0 || dollars > 1000) { toast('The referral reward must be between $0 and $1,000.'); save.disabled = false; return; }
        changes.referralCreditCents = Math.round(dollars * 100);
      }
      if (partsSection) changes.partsOff = partsSection.value();
      if (coachSection) changes.partsOff = window.PhotoCoach.partsOffWith(partsSection ? changes.partsOff : current.partsOff, coachSection.value());
      if (aiLearningSection) changes.aiLearningOff = !aiLearningSection.value();
      if (squareSection && current.squareSupported) changes.squareOn = squareSection.value();
      if (remindersSection && current.remindersSupported) changes.remindersOn = remindersSection.value();
      if (bookingSection && bookingSection.supported) changes.orderTimesOn = bookingSection.value();
      if (officeSection) {
        const officeProblem = officeSection.problem();
        if (officeProblem) { toast(officeProblem); save.disabled = false; return; }
        Object.assign(changes, officeSection.value());
      }
      // v246 (PROD-2): GST and how clients pay (payment-details.js).
      if (paymentSection) {
        const payProblem = paymentSection.problem();
        if (payProblem) { toast(payProblem); save.disabled = false; return; }
        Object.assign(changes, paymentSection.value());
      }
      // v246: the sending settings (send-sheet.js sendingSection).
      if (sendingSection) {
        const sendingProblem = sendingSection.problem();
        if (sendingProblem) { toast(sendingProblem); save.disabled = false; return; }
        Object.assign(changes, sendingSection.value());
      }
      if (reviewSection) {
        const reviewProblem = reviewSection.problem();
        if (reviewProblem) { toast(reviewProblem); save.disabled = false; const box = document.getElementById('business-review-link'); if (box) box.focus(); return; }
        Object.assign(changes, reviewSection.value());
      }
      if (!changes.name) { toast('A registered business name is required.'); save.disabled = false; return; }
      // v226 (BREAK-7): an ABN that can't be right is questioned before it
      // goes on every tax invoice. "Fix it" is the safe answer.
      const abnWrong = changes.abn !== String(current.abn || '').trim() && window.Org.abnProblem
        ? window.Org.abnProblem(changes.abn) : '';
      if (abnWrong) {
        const keep = await window.Common.askConfirm(`${abnWrong} It prints on every report and tax invoice. Save it anyway?`,
          { title: 'Check the ABN', okLabel: 'Save anyway', cancelLabel: 'Fix it', danger: true });
        if (!keep) { save.disabled = false; inputs.abn.focus(); return; }
      }
      try {
        await window.Org.save(changes);
        // v228: kept on this device too while the server has no columns.
        if (reviewSection) reviewSection.afterSave();
        if (draftsSection) draftsSection.afterSave();
        toast('Settings saved');
        panel.remove();
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'business details: save');
        toast(e.message || 'Could not save the business details.');
        save.disabled = false;
      }
    });

    actions.append(cancel, save);
    card.appendChild(actions);
    panel.appendChild(card);
    // What the form holds, to tell whether anything was changed: every box
    // that can be typed in or ticked (not the read-only ones Square fills in
    // later), and the logo and colour, which are not boxes.
    function settingsNow() {
      const boxes = Array.from(card.querySelectorAll('input, textarea, select'))
        .filter((i) => i.type !== 'file' && !i.readOnly && i.id !== 'settings-jump')
        .map((i) => (i.type === 'checkbox' || i.type === 'radio' ? i.checked : i.value));
      return JSON.stringify([boxes, logoValue, colourValue]);
    }
    const settingsAtOpen = settingsNow();
    // v258: Settings is one long page. This goes straight to a part of it; it
    // only scrolls, so nothing typed is lost.
    const parts = Array.from(card.querySelectorAll('.business-subhead'));
    const jumpWrap = document.createElement('label');
    jumpWrap.className = 'business-field';
    jumpWrap.appendChild(Object.assign(document.createElement('span'), { className: 'business-label', textContent: 'Go to' }));
    const jump = document.createElement('select');
    jump.id = 'settings-jump';
    jump.appendChild(new Option('Choose a part of Settings', ''));
    parts.forEach((p, i) => jump.appendChild(new Option(p.textContent, String(i))));
    jump.addEventListener('change', () => {
      const to = jump.value === '' ? null : parts[Number(jump.value)];
      jump.value = '';
      if (!to) return;
      to.tabIndex = -1;
      to.scrollIntoView({ block: 'start' });
      to.focus({ preventScroll: true });
    });
    jumpWrap.appendChild(jump);
    h.insertAdjacentElement('afterend', jumpWrap);
    document.body.appendChild(panel);
    const start = opts && typeof opts.focus === 'string' && inputs[opts.focus] ? inputs[opts.focus] : inputs.name;
    start.focus();
    if (start !== inputs.name) start.scrollIntoView({ block: 'center' });
  }

  if (businessDetailsBtn) businessDetailsBtn.addEventListener('click', openBusinessDetails);
  // Exposed so the report's pre-send checks can send somebody straight here.
  // The ABN and the business address print on every report, and a blank one
  // is only noticed by whoever receives the document.
  window.openBusinessDetails = openBusinessDetails;

  // ---------- Which document is this job producing? ----------
  // Termite work is five different documents, not one. The job screen offers
  // whichever apply, with the one already started shown as current — a
  // property can carry an inspection this year and a service record the next,
  // and neither should require making a new job.
  async function renderDocumentTypePicker(job) {
    if (!docTypeRow || !window.ReportUI || !window.ReportUI.documentTypesFor) return;
    const types = window.ReportUI.documentTypesFor(job.jobType);

    // Nothing to choose between on a general pest job — one document, and the
    // Open Report button already covers it.
    if (types.length < 2) { docTypeRow.classList.add('hidden'); return; }

    const existing = await DB.getReport(job.id);
    // documentTypeOf(), not existing.documentType directly: a report saved
    // before this stamp existed has no documentType field at all, and without
    // this fallback it read as falsy here — which skipped the "already has a
    // different document" guard below and let every card silently reopen the
    // same existing report with no explanation.
    const currentId = existing ? window.ReportUI.documentTypeOf(existing, job).id : null;
    docTypeRow.classList.remove('hidden');
    docTypeRow.innerHTML = '';

    // The job already knows which document it is (the report that exists, or the
    // one it was booked for), so the screen says so in one line. The full list of
    // choices used to take half the screen on every visit; it now opens only when
    // somebody taps Change.
    const shownId = currentId
      || (window.ReportUI.defaultDocumentType ? window.ReportUI.defaultDocumentType(job) : 'timber_pest_inspection');
    const shownType = types.find((t) => t.id === shownId) || types[0];

    const summary = document.createElement('div');
    summary.className = 'doc-type-summary';
    const summaryText = document.createElement('span');
    summaryText.className = 'doc-type-current';
    summaryText.textContent = `Document: ${shownType.title}`;
    const changeBtn = document.createElement('button');
    changeBtn.type = 'button';
    changeBtn.id = 'doc-type-change';
    changeBtn.className = 'link-btn';
    changeBtn.textContent = 'Change';
    changeBtn.setAttribute('aria-expanded', 'false');
    summary.append(summaryText, changeBtn);
    docTypeRow.appendChild(summary);

    const choices = document.createElement('div');
    choices.className = 'doc-type-choices hidden';
    changeBtn.addEventListener('click', () => {
      const opening = choices.classList.contains('hidden');
      choices.classList.toggle('hidden', !opening);
      changeBtn.textContent = opening ? 'Done' : 'Change';
      changeBtn.setAttribute('aria-expanded', String(opening));
    });
    docTypeRow.appendChild(choices);

    const heading = document.createElement('p');
    heading.className = 'doc-type-heading';
    heading.textContent = existing ? 'This job’s document' : 'What are you producing for this job?';
    choices.appendChild(heading);

    for (const type of types) {
      const isCurrent = type.id === shownType.id;
      const card = document.createElement('button');
      card.type = 'button';
      // A document this job can no longer become is shown as such, with the
      // reason, rather than offered and then refused on the tap (overnight
      // run, 29 Nov 2026). The tap still answers, for anyone who tries.
      const unavailable = !!(existing && currentId && currentId !== type.id);
      card.className = 'doc-type-card' + (isCurrent ? ' active' : '') + (unavailable ? ' doc-type-unavailable' : '');
      if (unavailable) card.setAttribute('aria-disabled', 'true');
      card.innerHTML =
        `<span class="doc-type-title">${escapeHtml(type.title)}</span>`
        + (type.standard ? `<span class="doc-type-standard">${escapeHtml(type.standard)}</span>` : '')
        + `<span class="doc-type-blurb">${escapeHtml(type.blurb)}</span>`
        + (unavailable ? `<span class="doc-type-blurb doc-type-why">Needs a separate job: this one already has its ${escapeHtml(window.ReportUI.documentTypeOf(existing, job).short)}.</span>` : '');

      card.addEventListener('click', async () => {
        // A report already exists and it is a different document — switching
        // would mean answering a different question set, so it is a decision
        // rather than a toggle.
        if (existing && currentId && currentId !== type.id) {
          const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');
          const existingShort = window.ReportUI.documentTypeOf(existing, job).short;
          toast(`This job already has ${article(existingShort)} ${existingShort}. Create a separate job for the ${type.short}.`);
          return;
        }
        await ReportUI.openReview(job.id, type.id);
      });
      choices.appendChild(card);
    }
  }

  // ---------- View Report ----------
  viewReportBtn.addEventListener('click', () => ReportUI.openReview(currentJobId));
  if (viewInvoiceBtn) {
    viewInvoiceBtn.addEventListener('click', () => {
      if (window.InvoiceUI) window.InvoiceUI.open(currentJobId);
      else toast('Invoicing is still loading — try again in a moment.');
    });
  }

  // ---------- Capture detail ----------
  async function openDetail(captureId) {
    const capture = currentCaptures.find((c) => c.id === captureId) || await findCaptureById(captureId);
    if (!capture) return;
    currentDetailCaptureId = captureId;
    // v219: offered to whoever may edit the job (photoDeleteOffered).
    const detailJob = await DB.getJob(capture.jobId || currentJobId).catch(() => null);
    if (currentDetailCaptureId !== captureId) return; // another photo was opened meanwhile
    if (detailDeleteBtn) detailDeleteBtn.classList.toggle('hidden', !photoDeleteOffered(detailJob));

    const list = getVisibleCaptures();
    currentDetailIndex = list.findIndex((c) => c.id === captureId);

    const zoneText = capture.zone || NO_AREA;
    detailZoneEl.textContent = list.length > 1
      ? `${zoneText} · ${currentDetailIndex + 1} of ${list.length}`
      : zoneText;

    detailPrevBtn.disabled = currentDetailIndex <= 0;
    detailNextBtn.disabled = currentDetailIndex < 0 || currentDetailIndex >= list.length - 1;

    resetZoom(false);

    if (capture.photoBlob) {
      const url = trackUrl(URL.createObjectURL(capture.photoBlob));
      detailPhoto.src = url;
      show(detailPhoto);
    } else {
      hide(detailPhoto);
    }
    detailSaveBtn.classList.toggle('hidden', !(capture.photoBlob && window.SaveToPhone));

    // Voice notes can no longer be recorded (removed in v131), but ones made
    // before then are part of the job's record, so they still play here.
    if (capture.audioBlob) {
      const url = trackUrl(URL.createObjectURL(capture.audioBlob));
      detailAudio.src = url;
      show(detailAudioWrap);
    } else {
      detailAudio.removeAttribute('src');
      hide(detailAudioWrap);
    }

    if (!capture.zone && capture.suggestedZone) {
      detailApplySuggestedZoneBtn.textContent = `✨ Use the suggested area: ${capture.suggestedZone}`;
      show(detailApplySuggestedZoneBtn);
    } else {
      hide(detailApplySuggestedZoneBtn);
    }

    show(detailModal);
  }

  detailApplySuggestedZoneBtn.addEventListener('click', async () => {
    if (!currentDetailCaptureId) return;
    const capture = currentCaptures.find((c) => c.id === currentDetailCaptureId) || await findCaptureById(currentDetailCaptureId);
    if (!capture || !capture.suggestedZone) return;
    await DB.updateCapture(currentDetailCaptureId, { zone: capture.suggestedZone });
    toast(`Area set to ${capture.suggestedZone}`);
    await renderGallery();
    await openDetail(currentDetailCaptureId);
  });

  function navigateDetail(delta) {
    const list = getVisibleCaptures();
    const newIndex = currentDetailIndex + delta;
    if (newIndex < 0 || newIndex >= list.length) return;
    haptic(10);
    openDetail(list[newIndex].id);
  }

  detailPrevBtn.addEventListener('click', () => navigateDetail(-1));
  detailNextBtn.addEventListener('click', () => navigateDetail(1));

  // ---------- Pinch-zoom / pan / swipe-to-navigate on the detail photo ----------
  let zoomScale = 1;
  let panX = 0;
  let panY = 0;
  let touchMode = null; // 'pinch' | 'pan' | 'swipe'
  let pinchStartDist = null;
  let pinchStartScale = 1;
  let panStartX = 0, panStartY = 0, panOriginX = 0, panOriginY = 0;
  let swipeStartX = 0, swipeStartY = 0;
  let lastTapTime = 0;

  function distanceBetween(t1, t2) {
    const dx = t1.clientX - t2.clientX;
    const dy = t1.clientY - t2.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function applyZoomTransform(animate) {
    detailPhoto.style.transition = animate ? 'transform 0.2s ease' : 'none';
    detailPhoto.style.transform = `translate(${panX}px, ${panY}px) scale(${zoomScale})`;
  }

  function resetZoom(animate) {
    zoomScale = 1;
    panX = 0;
    panY = 0;
    applyZoomTransform(animate);
  }

  detailPhotoZoomWrap.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      touchMode = 'pinch';
      pinchStartDist = distanceBetween(e.touches[0], e.touches[1]);
      pinchStartScale = zoomScale;
      return;
    }
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const now = Date.now();
    if (now - lastTapTime < 300) {
      lastTapTime = 0;
      if (zoomScale > 1) {
        resetZoom(true);
      } else {
        zoomScale = 2.5;
        panX = 0;
        panY = 0;
        applyZoomTransform(true);
      }
      touchMode = null;
      return;
    }
    lastTapTime = now;
    if (zoomScale > 1.02) {
      touchMode = 'pan';
      panStartX = t.clientX;
      panStartY = t.clientY;
      panOriginX = panX;
      panOriginY = panY;
    } else {
      touchMode = 'swipe';
      swipeStartX = t.clientX;
      swipeStartY = t.clientY;
    }
  }, { passive: true });

  detailPhotoZoomWrap.addEventListener('touchmove', (e) => {
    if (touchMode === 'pinch' && e.touches.length === 2) {
      e.preventDefault();
      const dist = distanceBetween(e.touches[0], e.touches[1]);
      zoomScale = Math.min(4, Math.max(1, pinchStartScale * (dist / pinchStartDist)));
      applyZoomTransform(false);
    } else if (touchMode === 'pan' && e.touches.length === 1) {
      e.preventDefault();
      const t = e.touches[0];
      panX = panOriginX + (t.clientX - panStartX);
      panY = panOriginY + (t.clientY - panStartY);
      applyZoomTransform(false);
    }
  }, { passive: false });

  detailPhotoZoomWrap.addEventListener('touchend', (e) => {
    if (touchMode === 'pinch') {
      if (zoomScale <= 1.02) resetZoom(true);
      pinchStartDist = null;
    } else if (touchMode === 'swipe') {
      const t = e.changedTouches[0];
      const dx = t.clientX - swipeStartX;
      const dy = t.clientY - swipeStartY;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
        if (dx > 0) navigateDetail(-1); else navigateDetail(1);
      }
    }
    touchMode = null;
  });

  async function findCaptureById(id) {
    currentCaptures = await DB.getCaptures(currentJobId);
    return currentCaptures.find((c) => c.id === id);
  }

  detailClose.addEventListener('click', () => {
    hide(detailModal);
    currentDetailCaptureId = null;
  });

  detailDeleteBtn.addEventListener('click', async () => {
    const captureId = currentDetailCaptureId; // read once, before the question
    if (!captureId) return;
    const jobAtDelete = currentJobId;
    // v219: a technician's report signed, or not their job: said plainly,
    // nothing deleted. A subcontractor's submitted report is said below, by
    // the v218 words when the photo is in it.
    const rule = await photoDeleteRule(jobAtDelete);
    if (!rule.ok && rule.why !== 'submitted') { await sayPhotoDeleteRefused(rule, 1, false); return; }
    // v218 (30-user test, B11): the report keeps its own copy of a photo
    // filed into it, so deleting it here left it in the report (a wrong
    // damage photo printed in a report that found none). It now comes out of
    // the report too, and the question says where it is. A signed report
    // asks for a reason, as any amendment does.
    let inReport = null;
    try {
      if (window.ReportUI && window.ReportUI.whereCaptureIsInReport) inReport = await window.ReportUI.whereCaptureIsInReport(jobAtDelete, captureId);
    } catch (e) { inReport = null; }
    const where = inReport ? inReport.places.map((p) => `${p.label} (${p.sectionTitle})`).join(', ') : '';
    let reason = '';
    if (inReport && inReport.submitted) {
      const msg = `This photo is in the report you submitted, under ${where}. Ask ${window.Subcontractor && window.Subcontractor.hostName ? window.Subcontractor.hostName() : 'the business'} to send the report back before deleting it.`;
      if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(msg, { title: 'Photo is in a submitted report' });
      else toast(msg);
      return;
    }
    if (!rule.ok) { await sayPhotoDeleteRefused(rule, 1, false); return; }
    if (inReport && inReport.signed) {
      reason = (await askPrompt(
        `This photo is also in the signed report, under ${where}. Deleting it takes it out of the report too, and the report's history will show it.\n\nGive a reason (recorded with the change):`,
        '',
        { title: 'Delete a photo from a signed report', okLabel: 'Delete', multiline: true, placeholder: 'e.g. Wrong photo: taken at the house next door' },
      ) || '').trim();
      if (!reason) { toast('Not deleted. A reason is needed to change a signed report.'); return; }
    } else {
      const question = inReport
        ? `Delete this photo? It is also in the report, under ${where}, and will be taken out of the report too.`
        : 'Delete this photo or note?';
      if (!await askConfirm(question, { title: inReport ? 'Delete photo' : 'Delete it?', okLabel: 'Delete', danger: true })) return;
    }
    hide(detailModal);
    currentDetailCaptureId = null;
    await window.UndoDelete.start({
      kind: 'capture',
      ids: [captureId],
      message: inReport ? 'Photo deleted, and taken out of the report' : 'Deleted',
      // The owner: out of the report first; if that fails, the photo is
      // still on the job. Anyone else: see deletePhotoFromJob.
      commit: async () => {
        // v219: asked again now (see the Select bar's Delete above).
        const still = await photoDeleteRule(jobAtDelete);
        if (!still.ok) { sayPhotoDeleteRefused(still, 1, true).catch(() => {}); return; }
        if (await deletePhotoFromJob(jobAtDelete, captureId, !!inReport, reason) === 'refused') sayPhotoServerRefused(1).catch(() => {});
      },
      refresh: async () => { capturesChanged(jobAtDelete); if (currentJobId && currentJobId === jobAtDelete) await renderGallery(); },
    });
  });

  // ---------- The server would not delete a photo (v219) ----------
  // db.js has put it back on this phone (and back in the report, if it had
  // come out of it); this says so, so a photo never quietly vanishes here
  // while it stays on the server, nor comes back with no word. Most likely
  // the report was signed on another phone, or the server has not had
  // migration 068 yet. A technician's delete answered while they wait is
  // said by the delete itself (deletePhotoFromJob); this hears the rest: the
  // owner's, an answer that came after the wait, and a delete made with no
  // signal and refused at a later sync (sent once that sync has brought the
  // photo back, naming the job). Several close together are said once.
  let refusedPhotos = [];
  let refusedTimer = null;
  window.addEventListener('scope:photo-delete-refused', async (e) => {
    const d = (e && e.detail) || {};
    refusedPhotos.push(d);
    try {
      if (currentJobId && (!d.jobId || d.jobId === currentJobId)) await renderGallery();
    } catch (err) { /* the next redraw catches up */ }
    clearTimeout(refusedTimer);
    refusedTimer = setTimeout(async () => {
      const list = refusedPhotos;
      refusedPhotos = [];
      const jobs = new Set(list.map((x) => x.jobId || ''));
      const oneJob = jobs.size === 1 ? Array.from(jobs)[0] : '';
      // Named when it is said later, or when another job is on screen.
      let jobName = '';
      if (oneJob && (list.some((x) => x.late) || oneJob !== currentJobId)) {
        const job = await DB.getJob(oneJob).catch(() => null);
        jobName = job ? (job.name || job.address || '') : '';
      }
      await sayPhotoServerRefused(list.length, jobName);
    }, 300);
  });

  // v224: a job delete the server refused (sync.js restoreRefusedJobDelete):
  // the job comes back with the sync that follows, and this says why. The
  // list is drawn again once that sync is done, so it is seen coming back.
  // Until when the job list is redrawn after each sync (the job may come
  // back with the sync after the one under way, sync.js pullAgain).
  let jobsComingBackUntil = 0;
  function jobDeleteRefusedText(reason) {
    const why = String(reason || '').trim();
    return {
      title: 'Not deleted',
      text: `Not deleted: Scope has to keep this job.${why ? ` ${why}` : ''} It is back in your job list.`,
    };
  }
  window.addEventListener('scope:job-delete-refused', async (e) => {
    const d = (e && e.detail) || {};
    jobsComingBackUntil = Date.now() + 3 * 60000;
    const { title, text } = jobDeleteRefusedText(d.reason);
    if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(text, { title });
    else toast(text);
  });
  // Another delete the server would not record (a report or an invoice it
  // keeps): it comes back with the next sync.
  window.addEventListener('scope:delete-refused', (e) => {
    const d = (e && e.detail) || {};
    const what = { reports: 'report', invoices: 'invoice', clients: 'client', leads: 'lead', swms: 'safety statement' }[d.table] || 'record';
    jobsComingBackUntil = Date.now() + 3 * 60000;
    toast(`Not deleted: Scope has to keep this ${what}. It is back on this device.`);
  });
  // v248 (audit DATA-5): a job was deleted elsewhere while this phone still
  // held work the server never had. It is now a job of its own.
  function keptWorkText(name) {
    return {
      title: 'Your work was kept',
      text: `This job was deleted on another device, but this phone had work on it that had not uploaded. Nothing was lost: it is now in your job list as "${name}".`,
    };
  }
  window.addEventListener('scope:kept-from-deleted', async (e) => {
    const d = (e && e.detail) || {};
    if (d.oldId && currentJobId === d.oldId) await showJobView(d.newId);
    else if (!currentJobId) renderJobList().catch(() => {});
    const { title, text } = keptWorkText(d.name || 'Kept job');
    if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(text, { title });
    else toast(text);
  });
  window.KeptWork = { text: keptWorkText };
  function redrawAfterRefusedDelete(status) {
    if (Date.now() > jobsComingBackUntil || !status || status.state !== 'synced') return;
    if (!currentJobId) renderJobList().catch(() => {});
  }
  window.JobDeleteRefusal = { text: jobDeleteRefusedText };

  // ---------- Signed in, or the session refreshed ----------
  // Sync tells this about every session it hears of. supabase-js says
  // SIGNED_IN each time the tab comes back into view (after a call, the
  // camera, messages), and TOKEN_REFRESHED about hourly, as well as on a real
  // sign-in. Only a real sign-in goes to the start screen (v211, button-mash
  // M1): arriving from the sign-in screen, the first screen of all, or a
  // different person's session. Before, a phone went to the job list every
  // time, closing the open invoice, report or inspection walk.
  let authUserId = '';
  function authSessionChanged(session) {
    // v228 review (R1-1): this runs after sync.js's device and role checks,
    // so it can land after the code box was drawn for a later event. A
    // sign-in still waiting for its code keeps the code box.
    const T = window.TwoStep;
    if (session && T && ((window.Sync && Sync.twoStepHeld && Sync.twoStepHeld())
      || (T.signInStepShowing() && T.needsCodeFor(session)))) {
      showTwoStepView(session);
      return;
    }
    if (session) {
      const uid = (session.user && session.user.id) || '';
      const fromSignIn = !viewLogin.classList.contains('hidden') || !document.querySelector('section.view:not(.hidden)');
      const someoneElse = !!authUserId && !!uid && uid !== authUserId;
      if (uid) authUserId = uid;
      showLoggedInUI(session);
      if (fromSignIn || someoneElse) showStartView();
      // Business details and the team roster, before the job list draws —
      // they decide what a report header says and whose name appears on a
      // job. Not awaited: a cached profile is already on hand, and the app
      // must not wait on the network to show the diary.
      if (window.Org) window.Org.refresh().then(() => {
        // v220: the reminder emails' once-a-day send, once the switch is known.
        runReminderEmails();
        // A business on trial gets its feedback button and first-day note.
        if (window.Tester) window.Tester.check();
        // The business's own notices: applications and reports waiting (v166).
        if (window.SubcontractorsUI) window.SubcontractorsUI.refreshNotice(); if (window.PartnersUI) window.PartnersUI.refreshMenu();
        renderJobList();
      });
      if (window.Sync && typeof window.Sync.pullAll === 'function') window.Sync.pullAll().then(() => {
        renderJobList();
        if (window.SubcontractorsUI) window.SubcontractorsUI.refreshNotice(); if (window.PartnersUI) window.PartnersUI.refreshMenu();
      });
      // Xero sends the technician back here with ?code= after they grant
      // access. It can only be redeemed while signed in, since the exchange
      // goes through an auth-gated Edge Function.
      if (window.Xero && !isSubUser()) {
        window.Xero.captureAuthCodeFromUrl().then((result) => {
          if (!result) return;
          toast(result.ok
            ? `Xero connected — ${result.tenantName || 'organisation'}`
            : 'Could not connect Xero: ' + result.error);
        });
      }
    } else {
      loggedInEmail = '';
      authUserId = '';
      showLoginView();
      // Signed out because this device holds another account's work (v160).
      const why = window.Sync && window.Sync.takeBlockedNotice ? window.Sync.takeBlockedNotice() : '';
      if (why) showLoginError(why);
    }
  }
  // Test mode has no Sync to call it (sync.js stops first), so the suite
  // calls it directly, as it does showLoginView.
  window.authSessionChanged = authSessionChanged;

  // ---------- Reminder emails: the once-a-day send (v220) ----------
  // The 9 and 11 month emails go when an owner (not a technician, not a
  // subcontractor, never the demo) has Scope open and online, at most once
  // a day per business. comms.js ReminderEmails.runDaily keeps the day on
  // this device and only asks the server; the server checks the switch and
  // claims the day itself, so several devices open at once run it once.
  // Called after the business details load, on coming back online, and on
  // coming back to the app (a phone left open overnight).
  function runReminderEmails() {
    if (!window.ReminderEmails || window.IS_DEMO || window.IS_TEST || !isAdminUser() || isSubUser()) return;
    window.ReminderEmails.runDaily().catch((e) => { if (window.ErrorLog) window.ErrorLog.note(e, 'reminder emails: daily send'); });
  }
  window.addEventListener('online', runReminderEmails);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') runReminderEmails(); });

  // ---------- Init ----------
  async function initAuth() {
    // Demo mode never authenticates. That is the whole point: every RLS
    // policy here is `using (true)`, so any real login would expose every
    // real client's details to whoever is holding the phone.
    if (window.IS_DEMO) {
      showStartView();
      return;
    }
    // Ask the browser not to evict this app's data when the phone runs low on
    // space. Until a photo has synced, this phone holds the only copy, so being
    // evicted is the same as losing it. Best effort: browsers decide for
    // themselves, and a refusal changes nothing visible.
    if (!window.IS_TEST && navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
    if (!window.Sync) {
      // Supabase not configured — fall back to fully local-only mode.
      showStartView();
      return;
    }

    Sync.onStatusChange(updateSyncBarText);
    Sync.onStatusChange(redrawAfterRefusedDelete);

    Sync.onAuthChange(authSessionChanged);
    // v247 (audit PROD-3): a phone whose person the owner removed from the
    // team deletes the business's work, on the server's definite word only
    // (team-leave.js). Asked with signal, with or without a sign-in.
    if (window.TeamLeave && typeof window.TeamLeave.checkNow === 'function') window.TeamLeave.checkNow({ force: true }).catch(() => {});
    // v228: two-step login. A sign-in waiting for its code shows the code
    // box, at a real sign-in or when the app opens on one.
    if (Sync.onTwoStepNeeded) Sync.onTwoStepNeeded(showTwoStepView);

    const session = await Sync.getSession();
    if (session && Sync.twoStepHeld && Sync.twoStepHeld()) {
      showTwoStepView(session);
    } else if (session) {
      authUserId = (session.user && session.user.id) || '';
      showLoggedInUI(session);
      showStartView();
      // A restored session does not go through onAuthChange, so the
      // subcontractor screens are set from here (v166).
      if (window.Subcontractor) window.Subcontractor.apply();
      if (window.Org) window.Org.refresh().then(() => {
        if (window.Subcontractor) window.Subcontractor.apply();
        if (window.SubcontractorsUI) window.SubcontractorsUI.refreshNotice(); if (window.PartnersUI) window.PartnersUI.refreshMenu();
        // v220: the reminder emails' once-a-day send, once the switch is known.
        runReminderEmails();
      });
      Sync.pullAll().then(() => {
        renderJobList();
        if (window.SubcontractorsUI) window.SubcontractorsUI.refreshNotice(); if (window.PartnersUI) window.PartnersUI.refreshMenu();
      });
    } else {
      showLoginView();
      // v247: after this phone removed a business's work, the one sentence
      // that says so.
      const left = window.TeamLeave && window.TeamLeave.takeNotice ? window.TeamLeave.takeNotice() : '';
      const why = (Sync.takeBlockedNotice ? Sync.takeBlockedNotice() : '') || left;
      if (why) showLoginError(why);
    }
  }

  initAuth();

  // Groups jobs that pre-date client records into clients, once. Idempotent —
  // it only touches jobs with no clientId, so after the first run it finds
  // nothing and costs a single read. Deliberately not awaited and unable to
  // fail loudly: tidying history is never a reason for the app not to open.
  if (window.Clients) {
    DB.backfillClients()
      .then((r) => { if (r && r.created) console.info(`[clients] grouped ${r.linked} jobs into ${r.created} clients`); })
      .catch((err) => console.warn('[clients] backfill skipped:', err.message || err));
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });

    // TELLING SOMEBODY A NEW VERSION IS READY.
    //
    // Without this, a device can run an old build for days and nothing says
    // so. The service worker downloads the new one and activates it, but the
    // page already open keeps running the code it started with — so the next
    // deploy only reaches the technician when they happen to close the app
    // and reopen it.
    //
    // That is not theoretical. A browser was found running v80 while its own
    // cache and the network both held v92, and bug reports were being written
    // against a build twelve versions old.
    //
    // It does NOT reload on its own. An automatic refresh in the middle of an
    // inspection would throw away whatever is half typed into a section, so
    // the choice stays with the person holding the phone.
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // On a first-ever load the controller arrives for the first time, which
      // is not an update — there is no older version to be stuck on.
      if (!hadController) { hadController = true; return; }
      showUpdateBanner();
    });
  }

  // Keeps what is being typed: the open invoice, the open section's draft.
  // Three seconds at most. Also used by db.js when another tab updates the
  // database, and by sync.js before it moves work off a deleted job (v248).
  async function saveOpenWork() {
    const saves = [];
    try { if (window.InvoiceUI && window.InvoiceUI.saveNow) saves.push(window.InvoiceUI.saveNow()); } catch (e) { /* carry on */ }
    try { if (window.ReportUI && window.ReportUI.saveDraftNow) saves.push(window.ReportUI.saveDraftNow()); } catch (e) { /* carry on */ }
    await Promise.race([Promise.allSettled(saves), new Promise((r) => setTimeout(r, 3000))]);
  }
  window.saveOpenWork = saveOpenWork;

  function showUpdateBanner() {
    if (document.getElementById('update-banner')) return;
    const bar = document.createElement('div');
    bar.id = 'update-banner';
    bar.className = 'update-banner';
    bar.innerHTML = '<span>A newer version of Scope is ready.</span>';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.textContent = 'Update now';
    // What is open is kept first (v211, button-mash L6): the invoice, or the
    // section's draft. A reload straight away lost up to 20 seconds of
    // typing. Never held up for long: three seconds at most.
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      await saveOpenWork();
      window.location.reload();
    });
    const later = document.createElement('button');
    later.type = 'button';
    later.className = 'link-btn';
    later.textContent = 'Not now';
    later.addEventListener('click', () => bar.remove());
    bar.append(btn, later);
    document.body.appendChild(bar);
  }

  // Exposed so the suite can assert on it without a real service worker.
  window.showUpdateBanner = showUpdateBanner;
})();
