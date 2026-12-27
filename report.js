// ===========================================================================
// report.js - the report editor, pre-flight checks and AI draft. (The print
// view is report-print.js.)
//
// The biggest file. It turns a job's photos plus a schema (report-schema.js,
// pest-treatment-schema.js, termite-management-schemas.js) into a finished,
// signed, printable document.
//
// WHERE THINGS ARE (search for the "// ---------- name ----------" banners):
//   Document types ............ which schema each document type uses
//   Element refs / State ...... DOM handles and the report being edited
//   Audit trail ............... who changed what (stored on the report)
//   Is the AI any good? ....... accuracy tally of AI suggestions kept/changed
//   Report load / prefill ..... open or create; fill from job + business
//   Public entry point ........ window.ReportUI.open(...)
//   AI Draft .................. calls ai.js and merges suggestions
//   Saved Reports archive ..... list of finalised reports
//   Audit trail + schema UI ... history sheet; schema-version notice
//   Site fields from address .. suburb/postcode/state derivation
//   Pre-flight check .......... "is this report ready to sign?" gate
//   Section editor / autosave . one section at a time; drafts in IndexedDB
//   the form renderer ......... field types -> controls (largest block); the
//                               site sketch pad is report-sketch.js (v128)
//   PDF export (print view) ... a bridge to report-print.js, which builds the
//                               printed document and the emailed PDF (v127)
//
// EXPOSES (window): ReportUI. DEPENDS ON: DB, HtmlSafe, FormRender, Dialog,
//   Sync, Org, AI, Media, EmailService, Backup, QrScan, schemas (the
//   internal architecture notes, not published, have the facts).
// STORAGE: IndexedDB through DB.* (reports, section drafts, captures, jobs).
// SECURITY: all interpolated text goes through HtmlSafe.escape; stored images
//   (signature, sketch) go through HtmlSafe.imageSrc, which only accepts a
//   base64 png/jpeg/webp data URL. The print window uses document.write,
//   confined to that window, which contains only markup built here; its
//   Print button is wired with addEventListener (the window inherits the
//   app's CSP, which refuses an inline onclick).
// TESTS: tests/run-tests.js (report, gate, schema, print groups).
// KNOWN DEBT: still 3,600 lines in one closure. The print view
//   (report-print.js, v127) and the site sketch pad (report-sketch.js, v128)
//   are out; the rest of the form renderer shares the editor's state and
//   would need it passed in (internal audit notes, not published).
// ===========================================================================
(() => {
  'use strict';

  // Every AI failure shown to a technician goes through here. The real
  // translation lives in ai.js (window.AI.humanError) so there is only one
  // copy; this falls back to a plain message when ai.js isn't loaded at all,
  // so a raw server string can't leak through that gap either.
  function aiErrorText(err) {
    if (window.AI && typeof window.AI.humanError === 'function') {
      return window.AI.humanError(err);
    }
    const raw = String((err && err.message) || err || '');
    return /unknown action|draft-report|trace-building/i.test(raw)
      ? 'This AI feature is not switched on yet — tell Scope support in Help > Report a problem.'
      : raw;
  }

  const { isFieldVisible, computeSectionStatus, defaultValuesForSection } = window.ReportSchemaUtils;
  // v215: the whole report's answers, for a check that reads another page
  // (the plan's quoted amount, blank when the client said No to every option).
  const checkContext = () => ({ sections: (currentReport && currentReport.sections) || {} });

  // Two report types share this file: the termite inspection report
  // (window.REPORT_SCHEMA) and the general pest treatment / chemical
  // application report (window.PEST_TREATMENT_SCHEMA, pest-treatment-
  // schema.js) — picked per-job at job creation (job.jobType) and never
  // changed afterwards. Everything below resolves the right schema
  // dynamically instead of capturing one at script-load time, so both
  // report types share this exact same editor/PDF/AI-draft code path.
  // ---------- Document types ----------
  // A job used to imply exactly one document: termite jobs got the termite
  // report, pest jobs got the pest report. That matched about half the real
  // work. The other half — action plans, certificates of installation, service
  // visits — had nowhere to go, so 215 of Arcadian's last 1,400 documents were
  // produced somewhere else entirely.
  //
  // A job now chooses which document it is producing. jobType still decides
  // what is offered (nobody needs a bait-station service record on a general
  // pest call) and still drives invoicing defaults, so nothing downstream of
  // it changes.
  const DOCUMENT_TYPES = {
    timber_pest_inspection: {
      id: 'timber_pest_inspection',
      title: 'Termite Inspection Report',
      short: 'Inspection',
      standard: 'AS 3660.2-2017',
      blurb: 'Termite inspection to AS 3660.2. Pre-purchase: timber pest inspection to AS 4349.3.',
      jobTypes: ['termite'],
      schema: () => window.REPORT_SCHEMA,
    },
    termite_action_plan: {
      id: 'termite_action_plan',
      title: 'Termite Management Action Plan',
      short: 'Action Plan',
      standard: 'AS 3660.2-2017',
      blurb: 'What you propose to do about what the inspection found, and what it costs.',
      jobTypes: ['termite'],
      schema: () => window.TERMITE_ACTION_PLAN_SCHEMA,
    },
    termite_certificate: {
      id: 'termite_certificate',
      title: 'Certificate of Installation',
      short: 'Certificate',
      standard: 'AS 3660.1-2014 / AS 3660.2-2017',
      blurb: 'Issued once a management system is installed. Asked for years later.',
      jobTypes: ['termite'],
      schema: () => window.TERMITE_CERTIFICATE_SCHEMA,
    },
    termite_monitoring: {
      id: 'termite_monitoring',
      title: 'Termite Monitoring Station Report',
      short: 'Monitoring',
      standard: 'AS 3660.2-2017',
      blurb: 'A periodic visit to the stations — what was in each one, what was replenished, '
        + 'and what keeps the warranty alive.',
      jobTypes: ['termite'],
      schema: () => window.TERMITE_MONITORING_SCHEMA,
    },
    general_pest: {
      id: 'general_pest',
      title: 'General Pest Treatment Report',
      short: 'Service Report',
      standard: '',
      blurb: 'Chemical application record for a general pest treatment.',
      jobTypes: ['pest_treatment'],
      schema: () => window.PEST_TREATMENT_SCHEMA,
    },
    // A Safe Work Method Statement is deliberately NOT in here, and the
    // reason is worth writing down so nobody adds it later without meaning
    // to. Everything in this map is an ALTERNATIVE: one visit produces one
    // document, which is why the reports store is keyed by jobId and why a
    // job holds exactly one report. An inspection, an action plan, a
    // certificate and a monitoring visit really are alternatives to each
    // other. A SWMS is not — it accompanies the work rather than recording
    // it, and a builder wants it before anyone turns up, not after.
    //
    // Registering it here would mean switching document type on a job
    // silently replaced a finished inspection report with a safety document.
    // The schema is built and tested (swms-schema.js); what it still needs is
    // a store of its own, which is a separate piece of work.
  };

  // Takes the whole job, not just its type, so the choice made at New Job
  // carries through. A job booked as a monitoring visit should open a
  // monitoring report without anyone having to pick it a second time on the
  // job screen — that picker is for changing your mind, not for stating the
  // obvious twice.
  function defaultDocumentType(job) {
    const jobType = job && typeof job === 'object' ? job.jobType : job;
    const preferred = job && typeof job === 'object' ? job.preferredDocumentType : null;
    if (preferred && DOCUMENT_TYPES[preferred]
      && DOCUMENT_TYPES[preferred].jobTypes.includes(jobType === 'pest_treatment' ? 'pest_treatment' : 'termite')) {
      return preferred;
    }
    return jobType === 'pest_treatment' ? 'general_pest' : 'timber_pest_inspection';
  }

  function documentTypesFor(jobType) {
    const wanted = jobType === 'pest_treatment' ? 'pest_treatment' : 'termite';
    return Object.values(DOCUMENT_TYPES).filter((d) => d.jobTypes.includes(wanted));
  }

  // The document type lives on the report, not the job: one property can need
  // an inspection this year and a service record next, and the job record
  // should not have to be recreated to say so.
  // Document type ids that were renamed. A report stamped with the old id was
  // answered against the same questions and must keep opening — silently
  // falling back to the default would hand somebody a Timber Pest Inspection
  // where they had written a monitoring visit.
  const LEGACY_DOCUMENT_TYPE_IDS = {
    termite_service_record: 'termite_monitoring',
  };

  function documentTypeOf(report, job) {
    const stamped = report && report.documentType;
    const resolved = LEGACY_DOCUMENT_TYPE_IDS[stamped] || stamped;
    if (resolved && DOCUMENT_TYPES[resolved]) return DOCUMENT_TYPES[resolved];
    return DOCUMENT_TYPES[defaultDocumentType(job)];
  }

  function schemaFor(jobType, report) {
    // Reports written before document types existed carry no stamp, and must
    // keep resolving to the schema they were answered against.
    const docType = documentTypeOf(report, { jobType });
    const schema = (docType && docType.schema()) || window.REPORT_SCHEMA;
    // v233: the business's own questions (report-templates.js), from the copy
    // frozen into the report when it was started. A report with no copy, or
    // a subcontractor's phone, gets the very same schema as before.
    const T = window.ReportTemplates;
    return T && docType ? T.applyStamp(schema, report, docType.id) : schema;
  }
  // Convenience for the many call sites that only run once a report is open
  // (currentJob is set in openReview before any of them can be reached).
  function currentSchema() {
    return schemaFor(currentJob && currentJob.jobType, currentReport);
  }

  // Both moved to report-schema.js, where they sit beside isFieldVisible and
  // have no idea what a report is. A Safe Work Method Statement gates its
  // subfloor page on an answer given back in "What This Job Involves" —
  // exactly the same mechanism as an inspection gating its action plan on an
  // answer given back in Findings — and it needs these, not a copy of them.
  const isSectionVisible = window.ReportSchemaUtils.isSectionVisible;
  const visibleSchema = window.ReportSchemaUtils.visibleSchema;

  function currentDocumentType() {
    return documentTypeOf(currentReport, currentJob);
  }

  // Single source of truth for the report's display name — used by the
  // on-screen header, the print window's <title>, and the PDF cover line,
  // so those three can never drift out of sync.
  function reportTitleFor(jobType, report) {
    const docType = documentTypeOf(report, { jobType });
    // v153: the inspection is titled by the Standard it is written to.
    // v218 (30-user test, B09): until the inspection type is chosen it claims
    // no Standard: the question has no starting answer now.
    if (docType && docType.id === 'timber_pest_inspection' && window.ReportSchemaUtils && window.ReportSchemaUtils.inspectionStandard) {
      if (!inspectionTypeChosen(report)) return 'Inspection Report';
      return window.ReportSchemaUtils.inspectionStandard(report).title;
    }
    // v210 review: the service record for a reticulation system is a refill
    // record, not a station report, and is named for what it is.
    if (docType && docType.id === 'termite_monitoring' && isReticRecord(report)) return 'Reticulation System Service Record';
    return docType ? docType.title : 'Inspection Report';
  }
  // A service record whose system is a reticulation system (v210 review).
  function isReticRecord(report) {
    const sys = report && report.sections && report.sections.systemServiced;
    return !!sys && sys.systemType === 'Reticulation system';
  }

  // The Standard a report cites under its title.
  function standardCiteFor(docType, report) {
    if (docType && docType.id === 'timber_pest_inspection' && window.ReportSchemaUtils && window.ReportSchemaUtils.inspectionStandard) {
      if (!inspectionTypeChosen(report)) return 'Inspection type not chosen yet';
      return window.ReportSchemaUtils.inspectionStandard(report).cite;
    }
    return docType ? docType.standard : '';
  }
  // v218 (B09): whether the inspection's type (and so its Standard) has been
  // answered. A report saved before set 14 (or with no set stamped at all)
  // keeps the title it always had: the question had a starting answer then,
  // and a blank one read as the regular inspection (AS 3660.2).
  function inspectionTypeChosen(report) {
    const c = report && report.sections && report.sections.clientDetails;
    if (c && String(c.inspectionClassification || '').trim()) return true;
    // v218 review (P1): a draft not signed yet is asked, whatever set it
    // was started under (an older draft's starting answer is taken off).
    // One with no set stamped at all is from before document types, and
    // keeps the title it always had.
    if (report && !report.finalizedAt && report.schemaVersion != null && report.schemaVersion !== '') return false;
    const v = report ? Number(report.schemaVersion) : NaN;
    return !(v >= 14);
  }
  // v229 (Option A): the inspection type a booking names, or null when it
  // does not say. Pre-purchase when the booking says so anywhere; Regular
  // for the yearly renewal service, a booking named regular, yearly, annual
  // or renewal, and a repeat visit. Specialist, and anything else, is asked
  // as before.
  // v229 fix (R1-3): the plain "Termite Inspection" service is no longer
  // read as Regular. It is the only inspection service a buyer can be
  // booked on, so a pre-purchase job whose booking never used the word
  // ("buyer's inspection before settlement") was filled as Regular and
  // written to AS 3660.2 instead of AS 4349.3. The type sets the Standard,
  // so where the booking does not say, the agreement asks (v218 B09).
  const TYPE_PRE_PURCHASE = 'Pre-purchase / one-off inspection';
  const TYPE_REGULAR = 'Regular inspection (recommended at least every 12 months)';
  function inspectionTypeFromBooking(job) {
    if (!job || job.jobType === 'pest_treatment') return null;
    const said = [job.serviceName, job.name, job.notes].filter((x) => typeof x === 'string').join(' ');
    if (/\bpre[\s-]?purchase\b/i.test(said)) return TYPE_PRE_PURCHASE;
    const service = String(job.serviceName || '');
    if (job.serviceId === 'specialist-timber-pest' || /special/i.test(service)) return null;
    if (job.serviceId === 'termite-renewal') return TYPE_REGULAR;
    const named = [service, job.name].filter((x) => typeof x === 'string').join(' ');
    if (/\b(regular|yearly|annual|renewal)\b/i.test(named)) return TYPE_REGULAR;
    if (job.recurringFromId) return TYPE_REGULAR;
    return null;
  }
  // v218 (B09): the header follows the answers as they are saved, so a
  // change to the inspection type shows at once rather than on reopening.
  function refreshReportHeader() {
    if (!currentReport) return;
    const jobType = currentJob && currentJob.jobType;
    if (reportTitle) reportTitle.textContent = reportTitleFor(jobType, currentReport);
    const docType = currentDocumentType();
    const cite = standardCiteFor(docType, currentReport);
    if (reportSubtitle) reportSubtitle.textContent = (currentJob ? currentJob.name : '') + (cite ? '  ·  ' + cite : '');
  }

  // ---------- Element refs ----------
  const viewReport = document.getElementById('view-report');
  const viewReportSection = document.getElementById('view-report-section');

  const reportBackBtn = document.getElementById('report-back-btn');
  const reportTitle = document.getElementById('report-title');
  const reportSubtitle = document.getElementById('report-subtitle');
  const reportExportBtn = document.getElementById('report-export-btn');
  const aiDraftBtn = document.getElementById('ai-draft-btn');
  const reportSectionList = document.getElementById('report-section-list');
  const finalizeBtn = document.getElementById('finalize-report-btn');
  const finalizeHint = document.getElementById('finalize-hint');
  // A disabled Finalize button ignored a tap altogether, which in the
  // usability test read as broken (v163). It now lets the tap through
  // (pointer-events: none while disabled, styles.css) to this wrapper, which
  // says what is left and takes the technician to it.
  if (finalizeBtn && !finalizeBtn.parentElement.classList.contains('finalize-wrap')) {
    const wrap = document.createElement('div');
    wrap.className = 'finalize-wrap';
    finalizeBtn.parentElement.insertBefore(wrap, finalizeBtn);
    wrap.appendChild(finalizeBtn);
    wrap.addEventListener('click', (e) => {
      if (!finalizeBtn.disabled || e.target !== wrap) return;
      if (currentReport && currentReport.finalizedAt) return;
      const walkCard = document.querySelector('#walk-todo:not(.walk-todo-clear)');
      if (walkCard) {
        toast('Not ready yet: finish the walk-through first. What is left is listed here.');
        walkCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (checkSignApplies(currentReport)) {
        // v229: what is left is on Check and sign.
        toast('Not ready yet: tap "Check and sign". What is still needed is shown there in red.');
        const card = document.getElementById('report-progress');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (window.FinishStep) {
        // v173: what is left is the Finish step's list, at the top.
        const must = finishQuestions().filter((q) => !q.soft).length;
        toast(must
          ? `Not ready yet: ${must} question${must === 1 ? '' : 's'} still to answer. Tap "${must === 1 ? 'Answer it' : 'Answer them one at a time'}".`
          : 'Not ready yet.');
        const card = document.getElementById('report-progress');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      const target = document.querySelector('#preflight-card:not(.hidden):not(.preflight-clear)')
        || document.querySelector('#report-section-list .status-dot-yellow');
      const left = document.querySelectorAll('#preflight-card .preflight-item').length;
      toast(left ? `Not ready yet: ${left} thing${left === 1 ? '' : 's'} to fix. They are listed here.` : 'Not ready yet: finish the sections without a green tick.');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  const finalizePostActions = document.getElementById('finalize-post-actions');
  const emailStatusRow = document.getElementById('email-status-row');
  const emailStatusText = document.getElementById('email-status-text');
  const emailStatusCheckBtn = document.getElementById('email-status-check-btn');
  const reportSendBtn = document.getElementById('report-send-btn');
  const reportSaveBtn = document.getElementById('report-save-btn');

  // These four are newer than some deployed index.html files. GitHub Pages
  // serves assets through a CDN that does not invalidate them together, so a
  // returning device can briefly pair a fresh report.js with a stale cached
  // index.html. Referencing a missing element unguarded throws at module load
  // and takes the whole report screen down with it — which is how "Finish
  // Inspection hangs" once presented itself. Every use below is guarded.
  const preflightCard = document.getElementById("preflight-card");
  const preflightBody = document.getElementById("preflight-body");
  const auditCard = document.getElementById("audit-trail-card");
  const auditToggleBtn = document.getElementById('audit-toggle-btn');
  const auditBody = document.getElementById('audit-trail-body');
  const schemaMismatchNotice = document.getElementById('schema-mismatch-notice');

  const sectionBackBtn = document.getElementById('section-back-btn');
  const sectionTitleEl = document.getElementById('section-title');
  const sectionSubtitleEl = document.getElementById('section-subtitle');
  const sectionFieldsEl = document.getElementById('report-section-fields');
  const sectionSaveBtn = document.getElementById('section-save-btn');
  const SECTION_SAVE_LABEL = sectionSaveBtn ? sectionSaveBtn.textContent : 'Save & Back to Report';

  const viewArchive = document.getElementById('view-archive');
  const archiveBackBtn = document.getElementById('archive-back-btn');
  const archiveList = document.getElementById('archive-list');
  const archiveEmpty = document.getElementById('archive-empty');
  const exportDataBtn = document.getElementById('export-data-btn');
  const aiAccuracyEl = document.getElementById('ai-accuracy');

  // ---------- State ----------
  let currentJobId = null;
  let currentJob = null; // full job record, needed for address coords (aerial mud-map backdrop)
  let currentReport = null; // { jobId, sections: {id: {fieldId: value}}, finalizedAt, updatedAt, aiDraft }
  let currentSectionId = null;
  let pendingSectionValues = {};
  // Basis text for fields filled from the address, keyed by fieldId, so the
  // section editor can explain where a value came from.
  let derivedSiteNotes = {};
  let aiAppliedFieldIds = new Set(); // fields in the currently-open section pre-filled from an AI suggestion, not yet reviewed
  // What the AI actually proposed for each of those fields, kept separately
  // because aiAppliedFieldIds is cleared the moment a field is touched. This
  // survives to save time, which is the only point where it can be known
  // whether a suggestion was kept or corrected — see recordAiReview().
  let aiSuggestedValues = {};
  // Suggestions for confirmBeforeUse fields: offered on screen, deliberately
  // NOT written into pendingSectionValues until the technician accepts one.
  // See applyDraftFieldsToPending for why these fields are treated differently
  // from the rest.
  let aiPendingSuggestions = {};
  // Offers the technician dismissed with "Answer it myself". Kept rather than
  // forgotten so recordAiReview can count them as a rejected suggestion.
  let aiDeclinedFieldIds = new Set();
  let aiDraftInProgress = false;
  let aiDraftProgressText = '';
  // The Finish step (v169, finish-step.js): set while the section editor is
  // showing one question at a time instead of a whole section.
  // { fieldId, history: [{sectionId, fieldId}], skipped: Set(keys), busy }
  let finishRun = null;
  // v205: where a saved section goes next, when it was opened on the way to
  // something else (the client's agreement, asked at Start inspection). Any
  // other way into a section clears it.
  let afterSectionSave = null;
  // Beside the signature pad: whether to keep what is signed on this phone,
  // and what was signed by hand while this section was open. { want, drawn }
  let keepSignature = null;
  // v229: the agreement opened from Start shows the inspection type's
  // choices even once one is picked (from the booking), so the technician
  // and client see it and can change it before signing.
  let offerTypeChoice = false;
  // v229 (Option A): a question or section opened from Check and sign goes
  // back there when it is saved or backed out of, not to the report. The
  // job it was for, so a report opened meanwhile is never shown the page.
  let sectionReturnToCheck = null;
  const objectUrls = [];

  function trackUrl(url) { objectUrls.push(url); return url; }
  function revokeAllUrls() { while (objectUrls.length) URL.revokeObjectURL(objectUrls.pop()); }

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }

  // Shared helpers (common.js). The in-app confirm and prompt matter most
  // here: native ones never render in an installed iOS home-screen app,
  // which once silently took out Finalize Report, sending a report, and the
  // mandatory reason for amending a finalized one.
  const { toast, askConfirm, askPrompt, escapeHtml } = window.Common;

  // v212: with its questions fitted to the open report (resolveSection in
  // report-schema.js): a certificate's questions follow the system ticked,
  // and a signed report keeps the questions it was signed under.
  function findSection(sectionId) {
    const section = currentSchema().find((s) => s.id === sectionId);
    const U = window.ReportSchemaUtils;
    return section && U && U.resolveSection ? U.resolveSection(section, currentReport) : section;
  }

  // ---------- Audit trail ----------
  // A termite report is evidence. If a slab fails two years from now and the
  // owner's insurer asks whether "Live termites found: No" was the answer the
  // technician gave on site, "the file says No" is not an answer — the file
  // can be edited. What settles it is a record of when each answer was given,
  // what it was changed from, by whom, and why.
  //
  // The design follows ODK Collect's form audit log, which solves exactly this
  // problem for field data whose consequences are legal: per-answer change
  // tracking, a recorded identity, and — the part that matters most here — a
  // mandatory reason before an already-finalized document can be amended.
  //
  // Events live on the report itself (report.auditLog) rather than in their
  // own store, so they travel with the report through the existing sync path
  // and can never be separated from the document they describe.

  const AUDIT_TEXT_LIMIT = 140;
  // The longest signing waits for the business's latest terms (v214 review).
  const TERMS_FRESH_MS = 2500;

  // Audit entries must stay small and readable. Values here can be a 200KB
  // sketch data URL or an array of photo blobs, so nothing is ever stored
  // verbatim — what's recorded is enough to see that a change happened and
  // what kind, without turning the report row into a media archive.
  function summariseValue(value) {
    if (value === undefined || value === null || value === '') return '(blank)';
    // v212: fill point rows and bait station counts (system-records.js).
    const sr = window.SystemRecords && window.SystemRecords.summarise(value);
    if (sr) return sr;
    // v214: the action plan's options (plan-options.js).
    const po = window.PlanOptions && window.PlanOptions.summarise(value);
    if (po) return po;
    // v243: the builder's plan and its marks (plan-markup.js).
    const pm = window.PlanMarkup && window.PlanMarkup.summarise(value);
    if (pm) return pm;
    if (Array.isArray(value)) {
      if (!value.length) return '(none)';
      if (value.every((v) => typeof v === 'string')) {
        const joined = value.join(', ');
        return joined.length > AUDIT_TEXT_LIMIT ? joined.slice(0, AUDIT_TEXT_LIMIT) + '…' : joined;
      }
      // Photo lists and product lists are arrays of objects.
      if (value.length && value[0] && value[0].blob !== undefined) {
        return `${value.length} photo${value.length === 1 ? '' : 's'}`;
      }
      if (value.length && value[0] && value[0].productName !== undefined) {
        const names = value.map((p) => p.productName || '(unnamed)').join(', ');
        return `${value.length} product${value.length === 1 ? '' : 's'}: ${names}`.slice(0, AUDIT_TEXT_LIMIT);
      }
      return `${value.length} item${value.length === 1 ? '' : 's'}`;
    }
    const str = String(value);
    if (str.startsWith('data:image/')) return '(image)';
    // Sketch marker data is JSON for the pad, not for a person (History
    // showed the raw text; overnight run, 29 Nov 2026).
    if (str.startsWith('{"markers"')) {
      try { const n = JSON.parse(str).markers.length; return `${n} marker${n === 1 ? '' : 's'}`; } catch (e) { return '(markers)'; }
    }
    return str.length > AUDIT_TEXT_LIMIT ? str.slice(0, AUDIT_TEXT_LIMIT) + '…' : str;
  }

  // Deep-ish equality for the value shapes a section can hold. Photo arrays
  // hold Blobs, which never compare equal through JSON, so they're compared by
  // identity and length — enough to notice an added or removed photo without
  // reporting a spurious change every time a section is opened and saved.
  // v218 (30-user test, B39): "not answered" in every shape a stored report
  // can hold it: missing, null, '', an empty list or an empty row. A report
  // saved before a list question existed has nothing for it, and opening
  // that section gives an empty list: that is no change, so it must neither
  // ask "Discard 1 unsaved change?" nor ask a signed report for an
  // amendment reason.
  function plainRow(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v)
      && Object.prototype.toString.call(v) === '[object Object]' && v.blob === undefined;
  }
  function unansweredValue(v) {
    if (v === undefined || v === null || v === '') return true;
    if (Array.isArray(v)) return v.length === 0;
    if (plainRow(v)) return Object.keys(v).every((k) => unansweredValue(v[k]));
    return false;
  }
  // The same answer written the same way: keys in one order, and nothing
  // kept for what is not answered (a row saved before a column existed has
  // no key for it; the editor gives it ''). A photo is its id.
  function canonicalValue(v) {
    if (Array.isArray(v)) return v.map(canonicalValue);
    if (v && typeof v === 'object' && v.blob !== undefined) return { id: v.id };
    if (plainRow(v)) {
      const out = {};
      for (const k of Object.keys(v).sort()) if (!unansweredValue(v[k])) out[k] = canonicalValue(v[k]);
      return out;
    }
    return v;
  }

  function valuesEqual(a, b) {
    if (a === b) return true;
    if (unansweredValue(a) && unansweredValue(b)) return true;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;
      return a.every((item, i) => {
        const other = b[i];
        if (item && typeof item === 'object' && other && typeof other === 'object') {
          if (item.blob !== undefined || other.blob !== undefined) return item === other || item.id === other.id;
          return JSON.stringify(canonicalValue(item)) === JSON.stringify(canonicalValue(other));
        }
        return item === other;
      });
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      return JSON.stringify(canonicalValue(a)) === JSON.stringify(canonicalValue(b));
    }
    // Treat null/undefined/'' (and an empty list or row, above) as the same
    // "not answered" state, so merely opening a section and saving it
    // doesn't manufacture change events.
    return false;
  }

  function fieldLabel(section, fieldId) {
    const field = (section.fields || []).find((f) => f.id === fieldId);
    return field ? field.label : fieldId;
  }

  // Returns [{ fieldId, label, from, to }] for everything that actually
  // changed between the saved section and what's about to replace it.
  function diffSection(section, before, after) {
    const changes = [];
    const ids = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const fieldId of ids) {
      const from = before ? before[fieldId] : undefined;
      const to = after ? after[fieldId] : undefined;
      if (valuesEqual(from, to)) continue;
      changes.push({
        fieldId,
        label: fieldLabel(section, fieldId),
        from: summariseValue(from),
        to: summariseValue(to),
      });
    }
    return changes;
  }

  // ---------- Is the AI any good? ----------
  // Tuning a prompt without measurement is guesswork, and the only honest
  // measure available here is what the technician did with each suggestion:
  // a value kept through to save was right enough to sign their name under,
  // a value corrected was not. That signal costs the technician nothing —
  // no thumbs up, no extra tap, no judgement call while standing in a
  // subfloor. It is recorded per field so a prompt that is reliable about
  // termite species but hopeless about moisture is visible as exactly that,
  // rather than averaging into one meaningless number.
  //
  // Stored on the report rather than in a new store: it needs no schema
  // change, syncs with the report it describes, and travels in the data
  // export for free. It is NOT part of the audit trail — that record is
  // about what the document says and who changed it, and must not be
  // diluted with telemetry about a tool.
  function recordAiReview() {
    // An offer that was shown and NOT taken is the most useful accuracy signal
    // there is — a technician looking at the photograph and declining the
    // model's answer is a human-graded wrong answer, which is exactly what the
    // trial in ai-trial/ could only approximate. Counting accepted suggestions
    // alone would have recorded the confirmBeforeUse fields as silence, so the
    // fields most likely to be wrong would have been the ones contributing no
    // data at all.
    //
    // Anything still sitting in aiPendingSuggestions at save time was offered
    // and ignored; aiDeclinedFieldIds holds the ones dismissed outright. Both
    // count as not kept.
    const suggestedIds = Object.keys(aiSuggestedValues);
    const rejectedIds = Array.from(new Set([
      ...Object.keys(aiPendingSuggestions),
      ...aiDeclinedFieldIds,
    ]));
    if (!suggestedIds.length && !rejectedIds.length) return;

    const review = currentReport.aiReview || { kept: 0, corrected: 0, fields: {} };
    review.fields = review.fields || {};
    // Which model and prompt these suggestions came from: the latest pass that
    // covered this section. Accuracy is about a model and a prompt, so a
    // change to either is counted as a new thing being measured (v123).
    const runs = ((currentReport.aiDraft && currentReport.aiDraft.runs) || [])
      .filter((r) => !r.sections || !r.sections.length || r.sections.includes(currentSectionId));
    const lastRun = runs[runs.length - 1];
    const versionKey = lastRun ? `${lastRun.model} · ${lastRun.promptVersion}` : 'before v123 (not recorded)';
    review.versions = review.versions || {};
    const perVersion = review.versions[versionKey] || { kept: 0, corrected: 0 };
    const countVersion = (kept) => { if (kept) perVersion.kept += 1; else perVersion.corrected += 1; };
    for (const fieldId of suggestedIds) {
      const finalValue = pendingSectionValues[fieldId];
      const wasKept = valuesEqual(finalValue, aiSuggestedValues[fieldId]);
      const key = `${currentSectionId}.${fieldId}`;
      const perField = review.fields[key] || { kept: 0, corrected: 0 };
      if (wasKept) { review.kept += 1; perField.kept += 1; }
      else { review.corrected += 1; perField.corrected += 1; }
      countVersion(wasKept);
      review.fields[key] = perField;
    }
    for (const fieldId of rejectedIds) {
      if (Object.prototype.hasOwnProperty.call(aiSuggestedValues, fieldId)) continue; // already counted
      const key = `${currentSectionId}.${fieldId}`;
      const perField = review.fields[key] || { kept: 0, corrected: 0 };
      review.corrected += 1;
      perField.corrected += 1;
      review.fields[key] = perField;
      countVersion(false);
    }
    review.versions[versionKey] = perVersion;
    review.updatedAt = Date.now();
    currentReport.aiReview = review;
    // Cleared so re-saving the same section cannot count one suggestion
    // twice — a technician who saves, reopens and saves again has still
    // only been offered that suggestion once.
    aiSuggestedValues = {};
    aiPendingSuggestions = {};
    aiDeclinedFieldIds = new Set();
  }

  // Totals across every report on the device, for the readout in Saved
  // Reports. Reports written before this existed simply have no aiReview
  // and contribute nothing, which is correct — they are not evidence of
  // the AI being right or wrong either way.
  function aiAccuracySummary(reports) {
    let kept = 0;
    let corrected = 0;
    let reportsWithAi = 0;
    const fields = {};
    const versions = {};
    for (const report of reports || []) {
      const review = report && report.aiReview;
      if (!review || (!review.kept && !review.corrected)) continue;
      reportsWithAi += 1;
      kept += review.kept || 0;
      corrected += review.corrected || 0;
      for (const [key, counts] of Object.entries(review.fields || {})) {
        const acc = fields[key] || { kept: 0, corrected: 0 };
        acc.kept += counts.kept || 0;
        acc.corrected += counts.corrected || 0;
        fields[key] = acc;
      }
      for (const [key, counts] of Object.entries(review.versions || {})) {
        const acc = versions[key] || { kept: 0, corrected: 0 };
        acc.kept += counts.kept || 0;
        acc.corrected += counts.corrected || 0;
        versions[key] = acc;
      }
    }
    // By section (v123): "the AI is 80% right" hides that it is reliable about
    // the property and unreliable about damage. A section is only judged once
    // there are enough answers to judge it on.
    const bySection = {};
    for (const [key, counts] of Object.entries(fields)) {
      const sectionId = key.split('.')[0];
      const acc = bySection[sectionId] || { kept: 0, corrected: 0 };
      acc.kept += counts.kept;
      acc.corrected += counts.corrected;
      bySection[sectionId] = acc;
    }
    for (const acc of Object.values(bySection)) {
      acc.total = acc.kept + acc.corrected;
      acc.keptPercent = acc.total ? Math.round((acc.kept / acc.total) * 100) : null;
      acc.enough = acc.total >= AI_MIN_ANSWERS;
      acc.weak = acc.enough && acc.keptPercent < AI_WEAK_PERCENT;
    }
    const total = kept + corrected;
    return {
      kept,
      corrected,
      total,
      reportsWithAi,
      keptPercent: total ? Math.round((kept / total) * 100) : null,
      fields,
      bySection,
      versions,
    };
  }

  // Below this many answers a section's figure says "not enough yet" rather
  // than a percentage that one bad photo can swing by 20 points.
  const AI_MIN_ANSWERS = 5;
  // A section where fewer than this share of suggestions survive is flagged:
  // its suggestions should be checked closely, every time.
  const AI_WEAK_PERCENT = 70;

  function sectionTitleFor(sectionId) {
    const schemas = [window.REPORT_SCHEMA, window.PEST_TREATMENT_SCHEMA, window.TERMITE_ACTION_PLAN_SCHEMA,
      window.TERMITE_CERTIFICATE_SCHEMA, window.TERMITE_MONITORING_SCHEMA];
    for (const schema of schemas) {
      const s = (schema || []).find((x) => x.id === sectionId);
      if (s) return s.title;
    }
    return sectionId;
  }

  function auditActor() {
    const user = window.Sync && window.Sync.currentUser ? window.Sync.currentUser() : null;
    if (user) return { userId: user.id || null, userEmail: user.email || '' };
    // v218 (30-user test, B20): the demo's subcontractor view (&as=sub)
    // records its made-up subcontractor, as live records the real one. It
    // recorded "demo" for everyone, so a report signed and submitted there
    // read as signed by the business, and the review could not be tried.
    if (window.IS_DEMO && isSubUser()) {
      const st = window.Subcontractor && window.Subcontractor.state ? window.Subcontractor.state() : null;
      const email = st && st.me && st.me.email ? String(st.me.email).toLowerCase() : '';
      if (email) return { userId: null, userEmail: email };
    }
    if (window.IS_DEMO) return { userId: null, userEmail: 'demo' };
    return { userId: null, userEmail: '' };
  }

  function appendAudit(report, entry) {
    if (!Array.isArray(report.auditLog)) report.auditLog = [];
    report.auditLog.push({
      at: Date.now(),
      ...auditActor(),
      // Whether the document was already finalized when this happened is the
      // single most important fact in the log: amendments to a signed-off
      // report are what get argued about.
      afterFinalize: !!report.finalizedAt,
      schemaVersion: window.REPORT_SCHEMA_VERSION || null,
      ...entry,
    });
    // v234: an answer changed on a signed report. Its frozen copy is made
    // once the report is saved with it (kept-copies.js).
    if (entry && entry.event === 'field-changed' && report.finalizedAt && window.KeptCopies) window.KeptCopies.noteAmended(report);
    return report.auditLog;
  }

  // ---------- Answers given on the camera screen (photo-walk.js) ----------
  // The technician's own answers, not suggestions, so they are written
  // straight into the report and logged like any edit. `to: undefined` takes
  // a field back to its schema default.
  // v177: each line now ends with how to get access. AS 3660.2 cl 3.3.2.2
  // says that where an area could not be reached safely the report must
  // recommend how to gain access, and these said only that it was not reached.
  const WALK_RESTRICTED_LINES = {
    subfloor: 'Subfloor: could not be accessed at the time of inspection. Provide safe access (an access hatch, or clear what blocks the way in) so it can be inspected.',
    roof: 'Roof void: could not be accessed at the time of inspection. Provide safe access (a manhole, or clear what blocks the way in) so it can be inspected.',
  };
  // The wording until v176. Still the walk's own line wherever it is found,
  // so changing the answer takes it back out like the new one.
  const WALK_RESTRICTED_LINES_OLD = {
    subfloor: 'Subfloor: could not be accessed at the time of inspection.',
    roof: 'Roof void: could not be accessed at the time of inspection.',
  };

  function walkFieldDef(sectionId, fieldId) {
    const section = (window.REPORT_SCHEMA || []).find((s) => s.id === sectionId) || { fields: [] };
    const field = (section.fields || []).find((f) => f.id === fieldId);
    return { sectionTitle: section.title || sectionId, label: field ? field.label : fieldId, options: (field && field.options) || [] };
  }

  function applyWalkChanges(report, changes) {
    let changed = false;
    for (const { sectionId, fieldId, to } of changes) {
      const section = { ...(report.sections[sectionId] || {}) };
      const from = section[fieldId];
      if (JSON.stringify(from === undefined ? null : from) === JSON.stringify(to === undefined ? null : to)) continue;
      const def = walkFieldDef(sectionId, fieldId);
      appendAudit(report, {
        event: 'field-changed',
        sectionId,
        sectionTitle: def.sectionTitle,
        fieldId,
        label: def.label,
        from: summariseValue(from),
        to: summariseValue(to),
        via: 'photo walk',
      });
      if (to === undefined) delete section[fieldId]; else section[fieldId] = to;
      report.sections[sectionId] = section;
      changed = true;
    }
    return changed;
  }

  // ---------- The walk's "still to do" list (v143) ----------
  let walkStateQueue = Promise.resolve();
  // v144: an unfinished walk locks Finalize, the same as a missing answer.
  // Remembered per job so the button does not flicker open between renders.
  let walkBlock = { jobId: null, count: 0 };
  function walkBlocksFinalize() {
    return !!currentReport && !currentReport.finalizedAt && walkBlock.jobId === currentJobId && walkBlock.count > 0;
  }

  // [] when the walk is finished; null when this job has no guided walk, or
  // nobody has started it (a report typed up in the office is not nagged
  // about a walk that never happened).
  async function walkOutstandingFor(jobId, reportIn) {
    if (!window.PhotoWalk || !window.PhotoChecklists || !window.PhotoWalk.outstanding) return null;
    const job = await DB.getJob(jobId);
    if (!job || job.jobType !== 'termite') return null;
    const report = reportIn || await DB.getReport(jobId);
    // v229: the list this report's walk began on (PhotoChecklists.walkSet).
    const items = window.PhotoChecklists.forJob(job, null, report ? report.documentType : null, report)
      .filter((item) => item.id !== 'frontElevation');
    if (!window.PhotoWalk.isGuided(items)) return null;
    const captures = await DB.getCaptures(jobId);
    const done = new Set(captures.filter((c) => c.zone).map((c) => c.zone));
    const saved = report && report.sections ? report.sections.walkthrough : null;
    if (!saved && !done.size) return null;
    return window.PhotoWalk.outstanding(items, saved || {}, done);
  }

  // The checklist of the walk for a job, or null when it has no guided walk.
  function walkItemsFor(job, report) {
    if (!window.PhotoWalk || !window.PhotoChecklists || !job || job.jobType !== 'termite') return null;
    const items = window.PhotoChecklists.forJob(job, null, report ? report.documentType : null, report)
      .filter((item) => item.id !== 'frontElevation');
    return window.PhotoWalk.isGuided(items) ? items : null;
  }

  function walkSchemaDefaults() {
    const out = {};
    for (const section of window.REPORT_SCHEMA || []) {
      for (const field of section.fields || []) {
        if (field.default !== undefined) out[section.id + '.' + field.id] = field.default;
      }
    }
    return out;
  }

  // v207 review: the defaults taken away in v207 ('Adequate', weep holes
  // 'Yes'), on a report started before then, which still holds them. Without
  // this an Issue ticked on the walk could no longer turn them into
  // "Inadequate" / "No", and the finding was lost from the report.
  function walkFormerDefaults(report) {
    const out = {};
    const U = window.ReportSchemaUtils;
    if (!U || !U.formerDefaultFor) return out;
    for (const section of window.REPORT_SCHEMA || []) {
      for (const field of section.fields || []) {
        const v = U.formerDefaultFor(field, report);
        if (v !== undefined) out[section.id + '.' + field.id] = v;
      }
    }
    return out;
  }

  // v218 (30-user test, B10): a report started before set 14 read every
  // Issue in a bathroom or laundry as a leak, and keeps doing so (its saved
  // walk never said which). A newer one asks "Leak or high moisture reading?".
  function legacyWetFor(report) {
    const v = report ? report.schemaVersion : null;
    return v == null || !(Number(v) >= 14);
  }

  // Mutates report.sections (audited); the caller saves. True if it changed.
  async function applyWalkRollup(job, report) {
    const items = walkItemsFor(job, report);
    const walk = report.sections.walkthrough;
    if (!items || !walk || !window.WalkRollup) return false;
    const activeIds = [];
    for (const step of window.PhotoWalk.buildSteps(items, walk)) {
      if (step.kind === 'photo' && !step.blocked) activeIds.push(step.item.id);
      if (step.kind === 'checks') for (const i of step.items) activeIds.push(i.id);
    }
    const { changes, wrote } = window.WalkRollup.compute({
      items, activeIds, state: walk, sections: report.sections, defaults: walkSchemaDefaults(), wrote: walk.wrote || {},
      formerDefaults: walkFormerDefaults(report),
      legacyWet: legacyWetFor(report),
    });
    const changed = applyWalkChanges(report, changes);
    report.sections.walkthrough = { ...report.sections.walkthrough, wrote };
    return changed;
  }

  // The timber-pest questions (and the nest) the walk never answers No to by
  // itself. Once the walk is finished and none was marked, the technician is
  // asked once, and their confirmation is what records it.
  const WALK_NONE_FOUND = [
    ['findings', 'liveTermitesFound', 'live termites'],
    ['findings', 'nestFound', 'a termite nest'],
    ['findings', 'workingsFound', 'termite workings or damage'],
    ['findings', 'borersFound', 'borers'],
    ['conducive', 'fungalDecayFound', 'fungal decay'],
  ];
  function walkNoneFoundOpen(report) {
    return WALK_NONE_FOUND.filter(([sec, f]) => {
      const v = (report.sections[sec] || {})[f];
      return v === undefined || v === null || v === '';
    });
  }
  async function confirmWalkNoneFound(jobId) {
    const report = await loadOrCreateReport(jobId);
    if (report.finalizedAt) return false;
    const open = walkNoneFoundOpen(report);
    if (!open.length) return true;
    applyWalkChanges(report, open.map(([sectionId, fieldId]) => ({ sectionId, fieldId, to: 'No' })));
    report.sections.walkthrough = { ...(report.sections.walkthrough || {}), confirmedNone: { at: Date.now(), fields: open.map(([, f]) => f) } };
    await DB.saveReport(report);
    if (currentJobId === jobId) { currentReport = report; renderSectionList(); }
    return true;
  }

  async function renderWalkTodo() {
    const list = document.getElementById('report-section-list');
    if (!list || !currentReport) return;
    const jobId = currentJobId;
    let todo = null;
    try { todo = await walkOutstandingFor(jobId, currentReport); } catch (e) { todo = null; }
    if (jobId !== currentJobId) return; // another report was opened meanwhile
    // Looked up after the wait, not before it (v178). Two redraws in flight at
    // once each found no card and each made one, so the report could show the
    // walk's card twice. From here to the end nothing waits.
    let card = document.getElementById('walk-todo');
    walkBlock = { jobId, count: todo ? todo.length : 0 };
    const fb = document.getElementById('finalize-report-btn');
    const fh = document.getElementById('finalize-hint');
    if (fb && !currentReport.finalizedAt) {
      if (walkBlocksFinalize()) {
        fb.disabled = true;
        if (fh) { fh.classList.remove('hidden'); fh.textContent = 'Finish the walk-through (listed above) and answer the questions left. Then you can sign.'; }
      } else if (fh) {
        fh.textContent = 'Answer the questions left. Then you can sign.';
        if (fb.dataset.sectionsGreen === '1') { fb.disabled = false; fh.classList.add('hidden'); }
      }
    }
    if (todo === null || currentReport.finalizedAt) { if (card) card.remove(); return; }
    if (!card) {
      card = document.createElement('div');
      card.id = 'walk-todo';
      card.className = 'card walk-todo-card';
    }
    const anchor = document.getElementById('report-progress') || list;
    if (card.nextSibling !== anchor) anchor.parentNode.insertBefore(card, anchor);
    card.classList.toggle('walk-todo-clear', !todo.length);
    card.innerHTML = '';
    // What is left, area by area: one line of the card for each.
    const byArea = new Map();
    for (const t of todo) {
      if (!byArea.has(t.areaTitle)) byArea.set(t.areaTitle, []);
      byArea.get(t.areaTitle).push(t.label);
    }
    const head = document.createElement('strong');
    head.id = 'walk-todo-title';
    // v178: the number is the number of areas listed underneath. It used to
    // count the entries of the list ("7 still to do" over four lines, one of
    // them "8 items"), which nobody could check against anything on screen.
    head.textContent = todo.length
      ? `Walk-through: ${byArea.size} ${byArea.size === 1 ? 'area' : 'areas'} still to do`
      : '✓ Walk-through complete: every spot photographed or ticked';
    card.appendChild(head);
    if (!todo.length) {
      const open = walkNoneFoundOpen(currentReport);
      // v229 (Option A): on a walk begun from v229 "None found" is on Check
      // and sign, with everything else asked at the end; the card at the
      // top opens it. Not asked twice in two places.
      if (open.length && checkSignApplies(currentReport)) return;
      if (open.length) {
        const p = document.createElement('p');
        p.className = 'walk-todo-line';
        p.textContent = 'Nothing on the walk was marked as ' + open.map(([, , words]) => words).join(', ').replace(/, ([^,]*)$/, ' or $1')
          + '. If none was found anywhere on the property, record that now.';
        card.appendChild(p);
        const b = document.createElement('button');
        b.type = 'button';
        b.id = 'walk-confirm-none';
        b.className = 'btn btn-outline full';
        b.textContent = 'Confirm: none found';
        b.addEventListener('click', async () => {
          b.disabled = true;
          // v198: one tap answers several questions, so it says which. It
          // used to answer four with nothing on screen to show it.
          const words = open.map(([, , w]) => w);
          const list = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words.join('');
          try {
            await confirmWalkNoneFound(jobId);
            toast(`Recorded as not found: ${list}. Change any of them in Findings & Observations.`);
          } catch (e) { b.disabled = false; toast(DB.describeSaveFailure(e, 'That answer')); }
        });
        card.appendChild(b);
      }
      return;
    }
    for (const [area, labels] of byArea) {
      const p = document.createElement('p');
      p.className = 'walk-todo-line';
      const b = document.createElement('b');
      b.textContent = area + ': ';
      p.appendChild(b);
      p.appendChild(document.createTextNode(labels.join(', ')));
      card.appendChild(p);
    }
    // v178: one tap back into the walk. The card used to say "go back to the
    // job and tap Start Inspection", and a job in review has no such button,
    // so a report opened before the walk was finished could never be signed.
    const hint = document.createElement('p');
    hint.className = 'walk-todo-hint';
    if (typeof window.resumeInspection === 'function') {
      const go = document.createElement('button');
      go.type = 'button';
      go.id = 'walk-resume-btn';
      go.className = 'btn btn-primary full';
      go.textContent = 'Finish the walk-through';
      go.addEventListener('click', async () => {
        go.disabled = true;
        try { await window.resumeInspection(jobId); } catch (e) { toast('The walk-through did not open: ' + ((e && e.message) || e)); }
        go.disabled = false;
      });
      card.appendChild(go);
      hint.textContent = 'Do this first: it answers some of the questions below.';
    } else {
      hint.textContent = 'Go back to the job and tap Continue inspection to finish these.';
    }
    card.appendChild(hint);
  }

  // ---------- Report load / prefill ----------
  async function loadOrCreateReport(jobId, wantedDocumentType) {
    let report = await DB.getReport(jobId);
    if (report) {
      // v218 (B19): a subcontractor is not given the client's email, and a
      // report started before the hand-over (or edited by the office before
      // a send-back) still had it. Blanked on this phone the moment it is
      // opened; the business's copy keeps it (sync.js saveReportForSub).
      if (isSubUser() && window.SyncSub && window.SyncSub.scrubLocalReportForSub(report)) {
        // v218 review (R7): the demo's two views share one device's data,
        // so there only the copy shown is blanked, never the stored one.
        if (!window.IS_DEMO) await DB.putReportRaw(report).catch(() => {});
      }
      await askAgainFormerDefaults(report);
      return report;
    }

    const job = await DB.getJob(jobId);
    const documentType = (wantedDocumentType && DOCUMENT_TYPES[wantedDocumentType])
      ? wantedDocumentType
      : defaultDocumentType(job);
    const sections = {};
    for (const section of schemaFor(job && job.jobType, { documentType })) {
      sections[section.id] = defaultValuesForSection(section, window.Org);
    }
    sections.clientDetails = {
      ...sections.clientDetails,
      clientName: job ? job.name : '',
      clientAddress: job ? job.address : '',
      clientPhone: job ? job.clientPhone : '',
      // Never a subcontractor's (v218, B19), whatever this phone's job holds.
      clientEmail: job && !isSubUser() ? job.clientEmail : '',
      propertyAddress: job ? job.address : '',
      inspectionDate: job && job.inspectionDate ? job.inspectionDate : todayISO(),
    };
    report = {
      jobId,
      sections,
      finalizedAt: null,
      // Which of the five documents this is. Stamped at creation and never
      // inferred afterwards, because the same property can need an inspection
      // one visit and a service record the next.
      documentType,
      // The question set this report was answered against. Reports outlive
      // schema edits, so without this stamp a later change to report-schema.js
      // silently rewrites what old reports appear to say. See SCHEMA_VERSION
      // in report-schema.js.
      schemaVersion: window.REPORT_SCHEMA_VERSION || null,
      auditLog: [],
    };
    // v210 review: a job booked as a reticulation refill is a record for a
    // reticulation system. Which system is installed describes the property
    // (not a finding), so the service says it, and The Refill page shows.
    const systemFilled = applyServiceSystem(job, report);
    // v207 (Formitize comparison, group C): the next visit date, worked out
    // from the interval and the visit date rather than typed. Editable.
    fillWorkedOutNextDue(report);
    await carryForwardStations(job, report);
    // v212: a refill record's fill points, from the certificate (descriptions only).
    await carryForwardFillPoints(job, report);
    // v218 review (B09, P2): the inspection type line follows the type
    // chosen (inspectionStandard), so it is not stored while nothing is
    // chosen; stored, it said AS 3660.2 on a pre-purchase report.
    if (report.sections.agreement && report.documentType === 'timber_pest_inspection') delete report.sections.agreement.inspectionType;
    // v233: the business's template for this kind of report, copied in now
    // so a later change to it never changes this report (report-templates.js).
    // None (no template, a subcontractor): Scope's form, as before.
    const template = window.ReportTemplates && !isSubUser() ? window.ReportTemplates.stampFor(documentType) : null;
    if (template) report.sections[window.ReportTemplates.STAMP_KEY] = template;
    appendAudit(report, { event: 'created' });
    if (systemFilled) appendAudit(report, systemFilled);
    applyServicePpe(job, report);
    await carryForwardDescriptions(job, report);
    return report;
  }

  // ---------- Starting answers nobody gave, in an older draft (v218 review, P1) ----------
  // Before v218 a new report was filled with starting answers for questions
  // that are findings (the inspection type, furnished, no invasive work, 12
  // months, no stations, ...). v218 asks them instead. A draft started
  // before then (or by a phone not yet updated) still held them, and they
  // read as answers, so the guided step never asked them and the draft
  // could be signed with them. Such an answer is taken off when the draft
  // is opened, so it is asked: only on a report not signed yet, stamped
  // before set 14, still holding exactly the old starting answer, and with
  // nothing in its history saying a person chose it. Each one taken off is
  // written in the history. A signed report is never touched.
  function formerDefaultsToAsk(report, job) {
    if (!report || report.finalizedAt || !report.sections) return [];
    // A report with no set stamped at all is from long before; left as it is.
    const stamped = report.schemaVersion == null || report.schemaVersion === '' ? NaN : Number(report.schemaVersion);
    // v226: set 15 took the building questions' and the plan's durable
    // notice starting answers away too, so a draft stamped before 15 is
    // looked at as well. Only the answers each set took away (`before`).
    if (!(stamped < 15)) return [];
    const log = Array.isArray(report.auditLog) ? report.auditLog : [];
    const carried = (report.sections.carried && Array.isArray(report.sections.carried.fields)) ? report.sections.carried : null;
    const out = [];
    for (const section of schemaFor(job && job.jobType, report)) {
      const values = report.sections[section.id];
      if (!values || typeof values !== 'object') continue;
      for (const field of section.fields || []) {
        const fd = field.formerDefault;
        const before = fd ? Number(fd.before) : NaN;
        if (!fd || !(before === 14 || before === 15) || !(stamped < before) || values[field.id] !== fd.value) continue;
        if (log.some((e) => e && e.fieldId === field.id && (!e.sectionId || e.sectionId === section.id))) continue;
        // Brought across from last visit's signed report: a real answer.
        if (carried && carried.sectionId === section.id && carried.fields.includes(field.id)) continue;
        out.push({ section, field });
      }
    }
    return out;
  }
  async function askAgainFormerDefaults(report) {
    try {
      const job = await DB.getJob(report.jobId).catch(() => null);
      const found = formerDefaultsToAsk(report, job);
      if (!found.length) return;
      for (const { section, field } of found) {
        const was = report.sections[section.id][field.id];
        delete report.sections[section.id][field.id];
        appendAudit(report, {
          event: 'asked-again', sectionId: section.id, sectionTitle: section.title || section.id,
          fieldId: field.id, label: field.label, from: was, to: '(blank)',
        });
      }
      await DB.saveReport(report);
      toast(found.length === 1
        ? `"${found[0].field.label}" had a starting answer nobody chose. It is asked now.`
        : `${found.length} questions had starting answers nobody chose. They are asked now.`);
    } catch (e) {
      console.warn('[report] could not clear old starting answers:', e.message || e);
    }
  }

  // ---------- The system a retic refill is for (v210 review) ----------
  // A service record started for a job booked as a reticulation refill says
  // the system installed is a reticulation system: that is what the job is,
  // and it is a description of the property, never a finding. Only into a
  // blank answer. Returns the audit entry to record, or null.
  function applyServiceSystem(job, report) {
    try {
      if (!job || !report || report.documentType !== 'termite_monitoring' || !job.serviceId) return null;
      const S = window.Services;
      const s = S && S.get ? S.get(job.serviceId) : null;
      const name = (s && s.name) || job.serviceName || '';
      if (!/retic/i.test(`${job.serviceId} ${name}`)) return null;
      const sys = report.sections.systemServiced || {};
      if (sys.systemType) return null;
      report.sections.systemServiced = { ...sys, systemType: 'Reticulation system' };
      return {
        event: 'auto-filled', sectionId: 'systemServiced', sectionTitle: 'The System Being Monitored',
        fieldId: 'systemType', label: 'System installed', from: '(blank)', to: 'Reticulation system',
        basis: `Service: ${name || 'reticulation refill'}`, confident: true,
      };
    } catch (e) {
      console.warn('[report] could not set the system from the service:', e.message || e);
      return null;
    }
  }

  // ---------- The service's PPE, ticked when the report starts (v210) ----------
  // A general pest report starts with the PPE its service names (Settings >
  // Services) already ticked. What was worn describes the visit, it is not a
  // finding, so a default is allowed, and the technician unticks what they
  // did not wear. Only into a blank answer, never over one, and recorded in
  // the audit log like the job category's prefill. A job made before
  // services, or a service with no PPE, starts blank as it always did.
  function applyServicePpe(job, report) {
    try {
      if (!job || !report || report.documentType !== 'general_pest') return;
      const S = window.Services;
      if (!S || typeof S.ppeFor !== 'function') return;
      const ppe = S.ppeFor(job);
      if (!ppe.length) return;
      const safety = report.sections.safety || {};
      const already = safety.ppeUsed;
      if (Array.isArray(already) ? already.length : (already !== undefined && already !== null && already !== '')) return;
      report.sections.safety = { ...safety, ppeUsed: ppe.slice() };
      const name = (S.labelFor && S.labelFor(job)) || job.serviceName || 'the service';
      appendAudit(report, {
        event: 'auto-filled',
        sectionId: 'safety',
        sectionTitle: 'Risk Assessment & Safety',
        fieldId: 'ppeUsed',
        label: 'PPE worn',
        from: '(blank)',
        to: ppe.join(', '),
        basis: `Service: ${name}`,
        confident: true,
      });
    } catch (e) {
      // A report with nothing ticked is the report as it always was.
      console.warn('[report] could not tick the service PPE:', e.message || e);
    }
  }

  // ---------- Carry forward: last visit's description of the property (v171) ----------
  // A re-inspection is of a house that has not changed: still brick veneer on
  // a slab, still facing north. Those answers were chosen again every year.
  // They now come across from the last finalized inspection of the property.
  //
  // DESCRIPTIONS ONLY, NEVER FINDINGS. People rarely change an answer that is
  // already filled in, so nothing that is a finding of the day comes across:
  // not what was found, not the condition of anything, not whether the house
  // was furnished or occupied, and not the sketch (it holds last visit's
  // markers). The report screen says where the details came from until
  // somebody has looked at them.
  const CARRIED_PROPERTY_FIELDS = ['facade', 'topography', 'structureType', 'structureHeight', 'wallConstruction', 'floorType', 'roofConstruction'];

  // v218 review (B06): the street type written out one visit and short the
  // next ("22 Argyle Street" and "22 Argyle St") is the same site, and so is
  // one with the state, postcode or country on the end. Unit and house
  // numbers still have to match.
  const STREET_WORDS = {
    street: 'st', road: 'rd', avenue: 'ave', av: 'ave', drive: 'dr', place: 'pl', court: 'ct',
    crescent: 'cres', cr: 'cres', parade: 'pde', highway: 'hwy', hwy: 'hwy', lane: 'ln', close: 'cl',
    terrace: 'tce', boulevard: 'blvd', boulevarde: 'blvd', circuit: 'cct', grove: 'gr', square: 'sq',
    esplanade: 'esp', parkway: 'pkwy', crossing: 'xing', mount: 'mt',
  };
  function addressKey(s) {
    const words = String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
      .map((w) => STREET_WORDS[w] || w);
    // The end of a full address: country, postcode, state.
    while (words.length > 2 && /^(australia|\d{4}|nsw|vic|qld|act|tas|sa|wa|nt|new|south|wales)$/.test(words[words.length - 1])) words.pop();
    return words.join(' ');
  }
  function sameAddress(a, b) {
    const ka = addressKey(a);
    return !!ka && ka === addressKey(b);
  }

  // The last finalized inspection of this property: the visit this job was
  // rebooked from, or failing that the newest one at the same address.
  async function previousInspectionFor(job) {
    if (!job || job.jobType !== 'termite') return null;
    const usable = (r) => !!r && !!r.finalizedAt && !!r.sections
      && (r.documentType || 'timber_pest_inspection') === 'timber_pest_inspection';
    // v210: an action plan started from an inspection ("Write the action
    // plan", app.js) follows that inspection, whatever else is at the address.
    if (job.planForJobId) {
      const linked = await DB.getReport(job.planForJobId).catch(() => null);
      if (usable(linked)) return linked;
    }
    if (job.recurringFromId) {
      const linked = await DB.getReport(job.recurringFromId).catch(() => null);
      if (usable(linked)) return linked;
    }
    const jobs = await DB.getJobs().catch(() => []);
    let best = null;
    for (const other of jobs) {
      if (other.id === job.id || other.jobType !== 'termite' || !sameAddress(other.address, job.address)) continue;
      // Where both jobs name a client it must be the same one.
      if (job.clientId && other.clientId && job.clientId !== other.clientId) continue;
      const r = await DB.getReport(other.id).catch(() => null);
      if (usable(r) && (!best || r.finalizedAt > best.finalizedAt)) best = r;
    }
    return best;
  }

  // v207 (Formitize comparison, group C): the last signed monitoring report
  // at this address, found the same way as the last inspection above. Its
  // station register (numbers, places and identities, never findings) is
  // what a monitoring visit booked by hand starts from.
  function isMonitoringReport(r) {
    const doc = r && r.documentType;
    return doc === 'termite_monitoring' || doc === 'termite_service_record';
  }
  async function previousMonitoringFor(job) {
    if (!job || job.jobType !== 'termite' || !job.address) return null;
    const jobs = await DB.getJobs().catch(() => []);
    let best = null;
    for (const other of jobs) {
      if (other.id === job.id || other.jobType !== 'termite' || !sameAddress(other.address, job.address)) continue;
      if (job.clientId && other.clientId && job.clientId !== other.clientId) continue;
      const r = await DB.getReport(other.id).catch(() => null);
      if (!r || !r.finalizedAt || !r.sections || !isMonitoringReport(r)) continue;
      if (!best || r.finalizedAt > best.finalizedAt) best = r;
    }
    return best;
  }

  // v218 (B06): a report's rodent station rows, or none.
  function rodentStationsOf(r) {
    const rows = r && r.sections && r.sections.rodentStations ? r.sections.rodentStations.stationRecords : null;
    return Array.isArray(rows) ? rows : [];
  }
  // v218 (B06): the last signed general pest report with rodent stations at
  // this job's address (the same client where both jobs name one), or null.
  async function previousRodentStationsFor(job) {
    if (!job || job.jobType !== 'pest_treatment' || !job.address) return null;
    const jobs = await DB.getJobs().catch(() => []);
    let best = null;
    for (const other of jobs) {
      if (other.id === job.id || other.jobType !== 'pest_treatment' || !sameAddress(other.address, job.address)) continue;
      if (job.clientId && other.clientId && job.clientId !== other.clientId) continue;
      const r = await DB.getReport(other.id).catch(() => null);
      if (!r || !r.finalizedAt || !rodentStationsOf(r).length) continue;
      if (!best || r.finalizedAt > best.finalizedAt) best = r;
    }
    return best;
  }

  async function carryForwardDescriptions(job, report) {
    try {
      if (report.documentType === 'termite_action_plan') { await fillPlanFromInspection(job, report); return; }
      if (report.documentType !== 'timber_pest_inspection') return;
      const previous = await previousInspectionFor(job);
      if (!previous) return;
      const section = (window.REPORT_SCHEMA || []).find((s) => s.id === 'property');
      if (!section) return;
      const from = previous.sections.property || {};
      const mine = { ...(report.sections.property || {}) };
      const labels = [];
      const ids = [];
      for (const id of CARRIED_PROPERTY_FIELDS) {
        const field = section.fields.find((f) => f.id === id);
        const value = from[id];
        if (!field || typeof value !== 'string' || !value) continue;
        // Only an answer the form still offers.
        if (Array.isArray(field.options) && !field.options.includes(value)) continue;
        mine[id] = value;
        labels.push(field.label);
        ids.push(id);
      }
      if (!ids.length) return;
      report.sections.property = mine;
      const inspectionDate = String((previous.sections.clientDetails || {}).inspectionDate || '');
      // Kept under sections, like the walk's record, because sections are
      // what sync: a second phone shows the same note. No schema has a
      // section called this, so nothing prints it.
      report.sections.carried = { sectionId: 'property', fromJobId: previous.jobId, inspectionDate, fields: ids, at: Date.now(), checkedAt: null };
      appendAudit(report, { event: 'carried-forward', sectionId: 'property', to: labels.join(', '), basis: inspectionDate });
    } catch (e) {
      // A report with nothing carried is the report as it always was.
      console.warn('[report] could not carry the property details forward:', e.message || e);
    }
  }

  // ---------- The plan fills from the inspection it follows (v171) ----------
  // A management plan opens with "Basis for This Plan": which inspection it
  // follows and what that inspection found. All of it was typed a second
  // time, from a report the same person had just signed. It is now filled
  // from that report: its date, whether live termites were found and which,
  // the susceptibility given, and a summary of what was found built from the
  // inspection's own answers. These are that signed report's findings
  // restated, not new ones, and the note on the report screen asks for the
  // summary to be read before the plan is signed.
  //
  // The sentence about live termites not being found is protected wording
  // (a test keeps it identical to the one the client report prints).
  const NO_LIVE_TERMITES = 'No live termites were found at the time of inspection.';

  function planBasisSummary(inspection) {
    const s = (id) => (inspection.sections && inspection.sections[id]) || {};
    const f = s('findings');
    const c = s('conducive');
    const text = (v) => String(v || '').trim();
    const where = (v) => (Array.isArray(v) && v.length ? `: ${v.join(', ')}` : '');
    const lines = [];
    const add = (line) => { if (line) lines.push(line); };
    if (f.liveTermitesFound === 'Yes') {
      add(`Live termites were found${where(f.liveTermitesAreas)}.`);
      add(text(f.liveTermitesLocation));
    } else if (f.liveTermitesFound === 'No') {
      add(NO_LIVE_TERMITES);
    }
    if (f.nestFound === 'Yes') add(`A termite nest was found${text(f.nestLocation) ? `: ${text(f.nestLocation)}` : '.'}`);
    if (f.workingsFound === 'Yes') {
      add(`Termite workings or damage were found${where(f.workingsAreas)}.${f.damageSeverity ? ` The damage appears to be ${String(f.damageSeverity).toLowerCase()}.` : ''}`);
      add(text(f.evidenceDetails));
    }
    if (f.borersFound === 'Yes') add(`Evidence of borers of seasoned timber was found${where(f.borerAreas)}.`);
    if (c.fungalDecayFound === 'Yes') add(`Fungal decay was found${where(c.fungalDecayAreas)}.`);
    if (f.managementSystemStatus) add(`Existing termite management system: ${String(f.managementSystemStatus).split(' — ')[0].toLowerCase()}.`);
    add(text(f.existingManagementSystem));
    const conducive = window.ReportClient && window.ReportClient.conduciveFound
      ? window.ReportClient.conduciveFound(inspection).map((x) => x.name).filter(Boolean)
      : [];
    if (conducive.length) add(`Conditions that attract termites were noted: ${conducive.join('; ')}.`);
    return lines.join('\n');
  }

  async function fillPlanFromInspection(job, report) {
    const inspection = await previousInspectionFor(job);
    if (!inspection) return;
    const f = inspection.sections.findings || {};
    const inspectionDate = String((inspection.sections.clientDetails || {}).inspectionDate || '');
    const when = carriedDate(inspectionDate);
    const basis = { ...(report.sections.basis || {}) };
    const blank = (v) => v === undefined || v === null || v === '';
    const filled = [];
    const put = (id, value, label) => {
      if (blank(value) || !blank(basis[id])) return;
      basis[id] = value;
      filled.push([id, label]);
    };
    const U = window.ReportSchemaUtils;
    const title = U && U.inspectionStandard ? U.inspectionStandard(inspection).title : 'Termite Inspection Report';
    put('inspectionReference', when ? `${title} of ${when}` : '', 'Inspection report this follows from');
    put('findingsSummary', planBasisSummary(inspection), 'What was found');
    if (f.liveTermitesFound === 'Yes' || f.liveTermitesFound === 'No') put('termiteActivity', f.liveTermitesFound, 'Live activity present at inspection');
    if (f.liveTermitesFound === 'Yes') put('termiteSpecies', String(f.termiteSpecies || '').trim(), 'Termite species');
    if (['LOW', 'MODERATE', 'HIGH'].includes(f.susceptibility)) put('riskLevel', f.susceptibility, 'Risk of further attack');
    // v207 (Formitize comparison, group C): what the inspection proposed.
    const notCarried = [];
    const proposal = fillPlanProposalFromInspection(inspection, report, notCarried);
    if (!filled.length && !proposal.length) return;
    if (filled.length) report.sections.basis = basis;
    report.sections.carried = {
      sectionId: filled.length ? 'basis' : proposal[0].sectionId,
      fromJobId: inspection.jobId, inspectionDate, fields: filled.map(([id]) => id),
      // The other sections filled, for the note: "So were parts of ...".
      also: proposal.filter((p) => filled.length || p !== proposal[0]).map((p) => ({ sectionId: p.sectionId, fields: p.ids })),
      at: Date.now(), checkedAt: null,
    };
    // v218 (B12): the inspection's answers the plan could not take, listed.
    if (notCarried.length) report.sections.carried.notCarried = notCarried.slice(0, 10);
    if (filled.length) appendAudit(report, { event: 'carried-forward', sectionId: 'basis', to: filled.map(([, label]) => label).join(', '), basis: inspectionDate });
    for (const p of proposal) appendAudit(report, { event: 'carried-forward', sectionId: p.sectionId, to: p.labels.join(', '), basis: inspectionDate });
    if (notCarried.length) appendAudit(report, { event: 'not-carried', sectionId: 'warranty', to: notCarried.join(' | '), basis: inspectionDate });
  }

  // ---------- The plan's proposal fills from the inspection too (v207, group C) ----------
  // Formitize comparison. An inspection of a house with no adequate system
  // already says what is proposed: the method, the extent, the areas, the
  // products, the warranty. The Action Plan asked all of it again. It is now
  // filled from that signed inspection, field by field where both ask the
  // same question (the same field id), only into answers still blank, and
  // only with choices the plan's own question offers. These are proposals,
  // not findings, and the note on the report screen asks for the plan to be
  // read before it is signed. Nothing is taken from a proposal section the
  // inspection did not show (its system was adequate).
  const PLAN_PROPOSAL_FROM = [
    { from: 'proposedWorks', to: 'proposedWorks' },
    { from: 'worksWarranty', to: 'warranty' },
  ];
  // The same choice in the plan's words, where the two forms word it
  // differently.
  // What the report screen's note and the audit trail call them.
  const PLAN_SECTION_NAMES = { proposedWorks: 'Proposed Management', warranty: 'Warranty' };
  const PLAN_CHOICE_SAME_AS = {
    'Patio / paved areas': 'Patio / paving',
    'Trees and stumps': 'Trees / stumps',
    'Do not disturb the treated zone': 'Treated zone must not be disturbed or breached',
  };

  // v218 (30-user test, B12): where the plan's question has a different id
  // from the inspection's. The plan's inspection interval is the
  // inspection's "First inspection after the works": the plan said 12 months
  // (its starting answer) against the inspection's 3.
  const PLAN_FIELD_FROM = { warranty: { reinspectionInterval: 'reinspectionAfterWorks' } };

  // `notCarried` (v218, B12): filled with what the inspection said that the
  // plan's question cannot take, so the note on the report screen lists it
  // rather than it being dropped without a word.
  function fillPlanProposalFromInspection(inspection, report, notCarried) {
    const out = [];
    const U = window.ReportSchemaUtils;
    const inspSchema = window.REPORT_SCHEMA || [];
    const planSchema = window.TERMITE_ACTION_PLAN_SCHEMA || [];
    const blank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
    const missed = Array.isArray(notCarried) ? notCarried : [];
    for (const { from, to } of PLAN_PROPOSAL_FROM) {
      const fromSection = inspSchema.find((s) => s.id === from);
      const toSection = planSchema.find((s) => s.id === to);
      if (!fromSection || !toSection) continue;
      if (U && U.isSectionVisible && !U.isSectionVisible(fromSection, inspection)) continue;
      const theirs = (inspection.sections && inspection.sections[from]) || {};
      const mine = { ...(report.sections[to] || {}) };
      const ids = [];
      const labels = [];
      const aliases = PLAN_FIELD_FROM[to] || {};
      for (const field of toSection.fields) {
        const fromId = aliases[field.id] || field.id;
        const source = fromSection.fields.find((x) => x.id === fromId);
        if (!source || !blank(mine[field.id])) continue;
        if (U && U.isFieldVisible && !U.isFieldVisible(source, theirs)) continue;
        const value = planValueFrom(field, theirs[fromId]);
        // v218 (B12): what the plan could not take is listed, not dropped.
        if (field.type === 'select' && !blank(theirs[fromId]) && blank(value) && theirs[fromId] !== 'No warranty offered') {
          missed.push(`${source.label}: ${theirs[fromId]}`);
        }
        if (field.type === 'multiselect' && Array.isArray(theirs[fromId])) {
          const took = Array.isArray(value) ? value : [];
          const left = theirs[fromId].filter((v) => v && !took.includes(PLAN_CHOICE_SAME_AS[v] || v));
          if (left.length) missed.push(`${source.label}: ${left.join('; ')}`);
        }
        if (blank(value)) continue;
        mine[field.id] = value;
        ids.push(field.id);
        labels.push(field.label);
      }
      // v218 (30-user test): "Warranty offered?" has no starting answer now.
      // An inspection that offered a warranty period says Yes, so the period
      // and conditions brought across above are not then thrown away as
      // answers to a question the plan hides.
      const offeredQ = to === 'warranty' ? toSection.fields.find((f) => f.id === 'warrantyOffered') : null;
      if (offeredQ && blank(mine.warrantyOffered) && !blank(theirs.warrantyPeriod) && theirs.warrantyPeriod !== 'No warranty offered') {
        mine.warrantyOffered = 'Yes';
        ids.push(offeredQ.id);
        labels.push(offeredQ.label);
      }
      // v207 review (group C): "No warranty offered" is not one of the
      // plan's periods, so it never came across, and the plan's "Warranty
      // offered?" stayed at its starting Yes: the plan would offer a
      // warranty the inspection said there was none of. It now says No,
      // while that answer is still the plan's untouched starting one.
      const offered = to === 'warranty' ? toSection.fields.find((f) => f.id === 'warrantyOffered') : null;
      if (offered && theirs.warrantyPeriod === 'No warranty offered'
        && (blank(mine.warrantyOffered) || mine.warrantyOffered === offered.default
          || (U && U.formerDefaultFor && mine.warrantyOffered === U.formerDefaultFor(offered, report))) && mine.warrantyOffered !== 'No') {
        mine.warrantyOffered = 'No';
        ids.push(offered.id);
        labels.push(offered.label);
      }
      // Nothing is left in a question the plan then hides (the period and
      // conditions of a warranty not offered).
      for (let i = ids.length - 1; i >= 0; i--) {
        const f = toSection.fields.find((x) => x.id === ids[i]);
        if (f && U && U.isFieldVisible && !U.isFieldVisible(f, mine)) {
          delete mine[f.id];
          ids.splice(i, 1);
          labels.splice(i, 1);
        }
      }
      if (!ids.length) continue;
      report.sections[to] = mine;
      out.push({ sectionId: to, ids, labels });
    }
    return out;
  }

  // The inspection's answer as the plan's question would take it, or
  // undefined when the plan does not offer it.
  function planValueFrom(field, value) {
    const same = (v) => PLAN_CHOICE_SAME_AS[v] || v;
    if (field.type === 'select') {
      const v = same(value);
      return Array.isArray(field.options) && field.options.includes(v) ? v : undefined;
    }
    if (field.type === 'multiselect') {
      const picked = (Array.isArray(value) ? value : []).map(same);
      return (field.options || []).filter((o) => picked.includes(o));
    }
    if (field.type === 'yesno') return value === 'Yes' || value === 'No' ? value : undefined;
    if (field.type === 'productList') {
      return (Array.isArray(value) ? value : []).filter((row) => row && row.productName).map((row) => {
        const copy = { id: DB.uid(), productName: row.productName, activeConstituent: row.activeConstituent || '' };
        if (row.otherProduct) copy.otherProduct = true;
        if (row.note) copy.note = row.note;
        return copy;
      });
    }
    if (field.type === 'text' || field.type === 'textarea') {
      return typeof value === 'string' && value.trim() ? value : undefined;
    }
    return undefined;
  }

  function carriedDate(iso) {
    const d = iso ? new Date(iso + 'T09:00:00') : null;
    return d && Number.isFinite(d.getTime())
      ? d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })
      : '';
  }

  // "Property details are from the inspection of 12 Nov 2025." Shown until
  // somebody has looked: opening the section and saving it, or saying they
  // are right, clears it and is logged.
  function renderCarriedNote() {
    const old = document.getElementById('carried-note');
    if (old) old.remove();
    const carried = currentReport && currentReport.sections ? currentReport.sections.carried : null;
    if (!carried || carried.checkedAt || currentReport.finalizedAt) return;
    const anchor = document.getElementById('report-progress') || reportSectionList;
    if (!anchor || !anchor.parentNode) return;
    const card = document.createElement('div');
    card.id = 'carried-note';
    card.className = 'card carried-note';
    const text = document.createElement('p');
    text.className = 'carried-note-text';
    const when = carriedDate(carried.inspectionDate);
    const fromWhat = when ? `the inspection of ${when}` : 'the last inspection here';
    // v207 (group C): the plan's proposal and warranty can be filled too.
    const also = (Array.isArray(carried.also) ? carried.also : []).map((a) => PLAN_SECTION_NAMES[a.sectionId]).filter(Boolean);
    const proposalOnly = PLAN_SECTION_NAMES[carried.sectionId];
    const forPlan = carried.sectionId === 'basis' || !!proposalOnly;
    const andList = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]);
    text.textContent = !forPlan
      ? `The property details are from ${fromWhat}. Change anything that is different.`
      : (carried.sectionId === 'basis'
        ? `The basis of this plan was filled from ${fromWhat}.${also.length ? ` So were parts of ${andList(also)}.` : ''}`
        : `Parts of ${andList([proposalOnly, ...also])} were filled from ${fromWhat}.`)
        + ' Read it through before you sign.';
    // v207 review (group C): what is left to read once some of it has been.
    const unread = carriedUnread(carried);
    if (forPlan && Array.isArray(carried.seen) && carried.seen.length && unread.length) {
      const titleOf = (id) => PLAN_SECTION_NAMES[id] || ((findSection(id) || {}).title) || id;
      text.textContent += ` Still to read: ${andList(unread.map(titleOf))}.`;
    }
    // v218 (B12): what the inspection said that this plan could not take.
    if (forPlan && Array.isArray(carried.notCarried) && carried.notCarried.length) {
      text.textContent += ` Not brought across from the inspection (add it here if it still applies): ${carried.notCarried.join('; ')}.`;
    }
    const row = document.createElement('div');
    row.className = 'row gap';
    const check = document.createElement('button');
    check.type = 'button';
    check.id = 'carried-check-btn';
    check.className = 'btn btn-outline flex1';
    check.textContent = forPlan ? 'Read it' : 'Check them';
    // v207 review (group C): the next part not read yet, so each tap of
    // "Read it" walks through what was filled.
    check.addEventListener('click', () => openSectionEditor(unread[0] || carried.sectionId || 'property'));
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.id = 'carried-ok-btn';
    ok.className = 'btn btn-secondary flex1';
    ok.textContent = forPlan ? 'It reads right' : 'They are right';
    ok.addEventListener('click', async () => {
      ok.disabled = true;
      try {
        markCarriedChecked();
        await DB.saveReport(currentReport);
        renderSectionList();
      } catch (e) { ok.disabled = false; toast(DB.describeSaveFailure(e, 'That')); }
    });
    row.append(check, ok);
    card.append(text, row);
    anchor.parentNode.insertBefore(card, anchor);
  }

  function markCarriedChecked() {
    const carried = currentReport && currentReport.sections ? currentReport.sections.carried : null;
    if (!carried || carried.checkedAt) return;
    currentReport.sections.carried = { ...carried, checkedAt: Date.now() };
    appendAudit(currentReport, { event: 'carried-checked', sectionId: carried.sectionId || 'property', basis: carried.inspectionDate || '' });
  }

  // v207 review (group C): every section the carried answers went into, on
  // screen in this report. A plan's note covers its basis, its proposal and
  // its warranty; saving the basis alone used to clear it.
  function carriedSectionIds(carried) {
    if (!carried) return [];
    const ids = [carried.sectionId || 'property', ...(Array.isArray(carried.also) ? carried.also.map((a) => a && a.sectionId) : [])].filter(Boolean);
    const shown = currentReport ? new Set(visibleSchema(currentSchema(), currentReport).map((s) => s.id)) : null;
    return Array.from(new Set(ids)).filter((id) => !shown || shown.has(id));
  }
  // The ones not opened and saved yet, in order.
  function carriedUnread(carried) {
    const seen = carried && Array.isArray(carried.seen) ? carried.seen : [];
    return carriedSectionIds(carried).filter((id) => !seen.includes(id));
  }
  // Saving a section counts as having read it; the note goes once all of
  // them have been read (or "It reads right" is tapped).
  function noteCarriedSectionSaved(sectionId) {
    const carried = currentReport && currentReport.sections ? currentReport.sections.carried : null;
    if (!carried || carried.checkedAt) return;
    const ids = carriedSectionIds(carried);
    if (!ids.includes(sectionId)) return;
    const seen = Array.from(new Set([...(Array.isArray(carried.seen) ? carried.seen : []), sectionId]));
    currentReport.sections.carried = { ...carried, seen };
    if (ids.every((id) => seen.includes(id))) markCarriedChecked();
  }

  // Brings the station register forward from the previous visit.
  //
  // A property on a standing programme has the same stations in the same
  // places for years. Re-entering eight to twenty of them every visit is how
  // a station register turns into "all OK" by station six — which is the
  // failure the chip-based renderer was built to avoid in the first place,
  // arriving from a different direction.
  //
  // Only the stations come across: the number and where it is. Findings are
  // deliberately cleared, because carrying last visit's result forward would
  // mean a technician who skipped a station still produces a report saying
  // what was in it.
  async function carryForwardStations(job, report) {
    if (!job) return;
    try {
      let previous = job.recurringFromId ? await DB.getReport(job.recurringFromId).catch(() => null) : null;
      // v207 (Formitize comparison, group C): a monitoring visit booked by
      // hand (New Job, not "Book next visit") has no link back, so its
      // register started empty and each station got a new identity. It now
      // comes from the last signed monitoring report at the same address.
      // Also when the linked visit was not a monitoring visit (an
      // inspection), which has no register to give.
      const linkedIsMonitoring = !!previous && isMonitoringReport(previous);
      let foundByAddress = false;
      if (report.documentType === 'termite_monitoring' && !linkedIsMonitoring) {
        previous = await previousMonitoringFor(job);
        foundByAddress = !!previous;
      }
      // v218 (30-user test, B06): the same for rodent stations. A general pest
      // visit booked any way but "Book the next visit" (New Job, the diary, a
      // reminder) started with no stations, and the Station register showed
      // the site twice. The last signed general pest report with stations at
      // the same address gives them, when the visit it was booked from has none.
      if (report.documentType === 'general_pest' && !rodentStationsOf(previous).length) {
        const byAddress = await previousRodentStationsFor(job);
        if (byAddress) { previous = byAddress; foundByAddress = true; }
      }
      // v212: no monitoring visit here with termite stations yet. The first
      // one starts from the register a signed bait certificate started
      // (system-records.js). v212 review: also when the visit before was a
      // signed record with no stations (a retic refill, a chemical zone
      // check), whether found by address or booked from it: that visit had
      // no register to give, and the certificate's was never looked at.
      if (report.documentType === 'termite_monitoring' && !termiteStationsOf(previous).length) {
        if (await carryRegisterFromCertificate(job, report)) return;
        if (!previous) return;
      }
      if (!previous || !previous.sections) return;
      // v207 review (group C): which visit the register came from, when it
      // was found by address rather than by the job's link. The Assets
      // screen follows it (assets.js propertyKeyFor), so the stations keep
      // one history instead of starting a second copy of the property. Kept
      // under sections, like `carried`, because sections are what sync; no
      // schema has a section called this, so nothing prints it.
      if (foundByAddress && previous.jobId) report.sections.stationsFrom = { jobId: previous.jobId, at: Date.now() };
      for (const [sectionId, values] of Object.entries(previous.sections)) {
        const stations = values && values.stationRecords;
        if (!Array.isArray(stations) || !stations.length) continue;
        report.sections[sectionId] = {
          ...(report.sections[sectionId] || {}),
          stationRecords: stations.map((s) => ({
            // `id` identifies this VISIT's row and is new every time.
            id: DB.uid(),
            // `assetId` identifies the STATION — the physical thing in the
            // ground — and is the same every visit for the life of it. Until
            // this existed a station had no identity beyond its printed
            // number, so "what has station 7 done over three years" could
            // only be answered by reading three years of reports and trusting
            // that nobody renumbered anything. It is also what a QR sticker
            // on the station cap encodes.
            //
            // Minted here for stations installed before this existed, so an
            // established property gains a register the first time it is
            // serviced rather than needing anything re-entered.
            assetId: s.assetId || DB.uid(),
            stationNumber: s.stationNumber || '',
            // Where it is only changes when somebody moves it, so unlike a
            // finding it comes forward.
            location: s.location || '',
            // v212: so does its kind (in-ground soft, hard, above-ground).
            ...(s.stationType ? { stationType: s.stationType } : {}),
            status: '',
            action: '',
            note: '',
          })),
        };
        // The register lives behind a gate, and carrying the stations without
        // the gate would file them somewhere nobody can see. A property that
        // had stations last visit has them this visit — that is what a
        // standing programme is — so the answer comes across with them.
        if (sectionId === 'rodentStations') {
          report.sections.pestIdentification = {
            ...(report.sections.pestIdentification || {}),
            rodentStationsInUse: 'Yes — serviced this visit',
          };
        }
      }
    } catch (e) {
      // A register that fails to copy is an inconvenience, not a reason to
      // refuse to open the report — the technician adds the stations by hand.
      console.warn('[report] could not carry stations forward:', e.message || e);
    }
  }

  // ---------- v212: what a certificate hands on (system-records.js) ----------
  // Signed certificates of installation for this property, newest first: the
  // one this job was booked from, then any at the same address (the same
  // client where both jobs name one).
  async function signedCertificatesFor(job) {
    if (!job || job.jobType !== 'termite') return [];
    const isCert = (r) => !!r && !!r.finalizedAt && !!r.sections && r.documentType === 'termite_certificate';
    const out = [];
    const seen = new Set();
    if (job.recurringFromId) {
      const linked = await DB.getReport(job.recurringFromId).catch(() => null);
      if (isCert(linked)) { out.push(linked); seen.add(linked.jobId); }
    }
    if (job.address) {
      const byAddress = [];
      for (const other of await DB.getJobs().catch(() => [])) {
        if (other.id === job.id || seen.has(other.id) || other.jobType !== 'termite' || !sameAddress(other.address, job.address)) continue;
        if (job.clientId && other.clientId && job.clientId !== other.clientId) continue;
        const r = await DB.getReport(other.id).catch(() => null);
        if (isCert(r)) byAddress.push(r);
      }
      byAddress.sort((a, b) => b.finalizedAt - a.finalizedAt);
      out.push(...byAddress);
    }
    return out;
  }

  // A description of the system the visit is to, from the certificate: only
  // into a blank answer, only when the certificate names one system the
  // service record offers, and recorded in the audit log.
  function applySystemFromCertificate(report, cert) {
    const sys = report.sections.systemServiced || {};
    const ticked = ((cert.sections.installation || {}).systemType) || [];
    const ONE = { 'Reticulation system': 'Reticulation system', 'Termite baiting system': 'Termite baiting system', 'Chemical soil treated zone': 'Chemical soil treated zone' };
    const next = { ...sys };
    const when = String((cert.sections.installation || {}).installationDate || '');
    let changed = false;
    if (!sys.systemType && Array.isArray(ticked) && ticked.length === 1 && ONE[ticked[0]]) {
      next.systemType = ONE[ticked[0]];
      changed = true;
      appendAudit(report, {
        event: 'auto-filled', sectionId: 'systemServiced', sectionTitle: 'The System Being Monitored',
        fieldId: 'systemType', label: 'System installed', from: '(blank)', to: next.systemType,
        basis: `Certificate of installation${when ? ` of ${carriedDate(when) || when}` : ''}`, confident: true,
      });
    }
    if (!sys.installedDate && /^\d{4}-\d{2}-\d{2}$/.test(when)) {
      next.installedDate = when;
      changed = true;
      // Recorded like the system above (v212 review: it was filled silently).
      appendAudit(report, {
        event: 'auto-filled', sectionId: 'systemServiced', sectionTitle: 'The System Being Monitored',
        fieldId: 'installedDate', label: 'Date system installed', from: '(blank)', to: when,
        basis: 'Certificate of installation', confident: true,
      });
    }
    if (changed) report.sections.systemServiced = next;
  }

  // A report's termite stations (a monitoring visit's register), or [].
  function termiteStationsOf(r) {
    const rows = r && r.sections && r.sections.stations ? r.sections.stations.stationRecords : null;
    return Array.isArray(rows) ? rows : [];
  }

  // The first monitoring visit after a bait install: the register the signed
  // certificate started (numbers, kinds, identities; never a result).
  // Returns true when it carried one.
  async function carryRegisterFromCertificate(job, report) {
    const certs = await signedCertificatesFor(job);
    const cert = certs.find((r) => r.sections.stationRegister && Array.isArray(r.sections.stationRegister.stationRecords)
      && r.sections.stationRegister.stationRecords.length);
    if (!cert) return false;
    const rows = cert.sections.stationRegister.stationRecords;
    report.sections.stations = {
      ...(report.sections.stations || {}),
      stationRecords: rows.map((s) => ({
        id: DB.uid(),
        assetId: s.assetId || DB.uid(),
        stationNumber: s.stationNumber || '',
        location: s.location || '',
        ...(s.stationType ? { stationType: s.stationType } : {}),
        status: '',
        action: '',
        note: '',
      })),
    };
    // The Assets screen follows this to the certificate's job, so the
    // stations keep the one history they started with.
    if (cert.jobId) report.sections.stationsFrom = { jobId: cert.jobId, at: Date.now() };
    applySystemFromCertificate(report, cert);
    appendAudit(report, { event: 'carried-forward', sectionId: 'stations', to: `Station register (${rows.length})`, basis: String((cert.sections.installation || {}).installationDate || '') });
    return true;
  }

  // B4: the refill record's fill points, from the latest certificate for the
  // property, or failing that the last signed refill record. Descriptions
  // only (system-records.js carryRows): this visit's litres, pressure and
  // whether each point took product start blank.
  async function carryForwardFillPoints(job, report) {
    try {
      if (!job || report.documentType !== 'termite_monitoring') return;
      const already = (report.sections.reticRefill || {}).refillFillPoints;
      if (Array.isArray(already) && already.length) return;
      const SR = window.SystemRecords;
      if (!SR) return;
      let source = (await signedCertificatesFor(job)).find((r) => SR.sourceRowsOf(r).length) || null;
      let kind = 'certificate';
      if (!source) {
        kind = 'refill';
        const jobs = await DB.getJobs().catch(() => []);
        for (const other of jobs) {
          if (other.id === job.id || other.jobType !== 'termite' || !sameAddress(other.address, job.address)) continue;
          if (job.clientId && other.clientId && job.clientId !== other.clientId) continue;
          const r = await DB.getReport(other.id).catch(() => null);
          if (!r || !r.finalizedAt || !isMonitoringReport(r) || !SR.sourceRowsOf(r).length) continue;
          if (!source || r.finalizedAt > source.finalizedAt) source = r;
        }
      }
      if (!source) return;
      const rows = SR.carryRows(SR.sourceRowsOf(source));
      if (!rows.length) return;
      report.sections.reticRefill = { ...(report.sections.reticRefill || {}), refillFillPoints: rows };
      const date = kind === 'certificate'
        ? String((source.sections.installation || {}).installationDate || (source.sections.clientDetails || {}).inspectionDate || '')
        : String((source.sections.clientDetails || {}).inspectionDate || '');
      // Kept under sections because sections sync; no schema has a section
      // called this, so nothing prints it. The rows' note on screen reads it.
      report.sections.fillPointsFrom = { jobId: source.jobId, kind, date, at: Date.now() };
      if (kind === 'certificate') applySystemFromCertificate(report, source);
      appendAudit(report, { event: 'carried-forward', sectionId: 'reticRefill', to: `Fill points (${rows.length})`, basis: date, kind });
    } catch (e) {
      // Rows that fail to copy are typed in by hand, as before v212.
      console.warn('[report] could not carry the fill points forward:', e.message || e);
    }
  }

  // "Where each fill point is ... came from the certificate of 3 Mar 2024."
  function systemRecordsMissing() {
    const p = document.createElement('p');
    p.className = 'field-help';
    p.textContent = 'This part needs the latest version of Scope. Close the app and open it again.';
    return p;
  }

  function fillPointsCarriedNote() {
    const from = currentReport && currentReport.sections ? currentReport.sections.fillPointsFrom : null;
    if (!from) return '';
    const when = carriedDate(from.date);
    const what = from.kind === 'certificate' ? 'the certificate of installation' : 'the last refill record';
    return `Where each fill point is and the litres it needs came from ${what}${when ? ` of ${when}` : ''}. This visit's figures start blank.`;
  }

  // B2: does this property already have termite stations on a register?
  // Any other termite report at the address (the same client where both name
  // one) with stations: a monitoring visit's, or another certificate's.
  async function propertyHasStations(job) {
    if (!job || !job.address) return 0;
    let most = 0;
    for (const other of await DB.getJobs().catch(() => [])) {
      if (other.id === job.id || other.jobType !== 'termite' || !sameAddress(other.address, job.address)) continue;
      if (job.clientId && other.clientId && job.clientId !== other.clientId) continue;
      const r = await DB.getReport(other.id).catch(() => null);
      if (!r || !r.sections) continue;
      for (const id of ['stations', 'stationRegister']) {
        const rows = (r.sections[id] || {}).stationRecords;
        if (Array.isArray(rows) && rows.length > most) most = rows.length;
      }
    }
    return most;
  }

  // B2: signing a bait install certificate starts the station register from
  // its counts: stations 1..N with their kinds, every result blank. Only when
  // the property has none; a register already there is left as it is, and
  // that is said once. Returns the words to say, or ''.
  async function startStationRegister(job, report) {
    try {
      if (!report || report.documentType !== 'termite_certificate' || !window.SystemRecords) return '';
      const SR = window.SystemRecords;
      const inst = report.sections.installation || {};
      const ticked = Array.isArray(inst.systemType) ? inst.systemType : [];
      if (!ticked.includes('Termite baiting system')) return '';
      const existing = report.sections.stationRegister;
      if (existing && (existing.startedAt || existing.leftAt)) return '';
      const total = SR.countTotal(inst.baitStationCounts);
      if (!total) return '';
      const already = await propertyHasStations(job);
      if (already) {
        report.sections.stationRegister = { leftAt: Date.now(), existing: already };
        appendAudit(report, { event: 'register-left', sectionId: 'installation', to: `${already} station${already === 1 ? '' : 's'} already on the register` });
        return `This property already has ${already} station${already === 1 ? '' : 's'} on its register, so the register was left as it is.`;
      }
      const rows = SR.registerRows(inst.baitStationCounts, () => DB.uid());
      report.sections.stationRegister = { stationRecords: rows, startedAt: Date.now(), counts: { ...inst.baitStationCounts } };
      appendAudit(report, { event: 'register-started', sectionId: 'installation', to: `Stations 1 to ${rows.length}` });
      return `The station register has started: stations 1 to ${rows.length}. The first monitoring visit lists them.`;
    } catch (e) {
      console.warn('[report] could not start the station register:', e.message || e);
      return '';
    }
  }

  // v212 review: has a monitoring visit used this certificate's register? Any
  // other termite report at the property (signed or not) that took its
  // stations from it, or holds one of its stations.
  async function registerInUse(job, cert) {
    const reg = cert && cert.sections ? cert.sections.stationRegister : null;
    const ids = new Set((reg && Array.isArray(reg.stationRecords) ? reg.stationRecords : []).map((s) => s && s.assetId).filter(Boolean));
    if (!job || !job.address) return false;
    for (const other of await DB.getJobs().catch(() => [])) {
      if (other.id === job.id || other.jobType !== 'termite' || !sameAddress(other.address, job.address)) continue;
      if (job.clientId && other.clientId && job.clientId !== other.clientId) continue;
      const r = await DB.getReport(other.id).catch(() => null);
      if (!r || !r.sections) continue;
      if (r.sections.stationsFrom && r.sections.stationsFrom.jobId === cert.jobId) return true;
      if (termiteStationsOf(r).some((s) => s && ids.has(s.assetId))) return true;
    }
    return false;
  }

  // v212 review (button mash): counts corrected on a signed bait certificate
  // left its register as it was signed: the certificate printed 4 stations,
  // the register held 5, and the first visit would list a station that is not
  // there. While no visit has used the register it follows the new counts
  // (numbers and kinds; a station still there keeps its identity, never a
  // result). Once a visit has used it, it is left alone and the note on the
  // counts says what to do on the next visit. Returns the words to say, or ''.
  async function followRegisterCounts(job, report, reason) {
    try {
      const SR = window.SystemRecords;
      const reg = report && report.sections ? report.sections.stationRegister : null;
      if (!SR || !SR.rebuildRegisterRows || !reg || !reg.startedAt || report.documentType !== 'termite_certificate') return '';
      const counts = (report.sections.installation || {}).baitStationCounts;
      const rows = Array.isArray(reg.stationRecords) ? reg.stationRecords : [];
      const next = SR.rebuildRegisterRows(rows, counts, () => DB.uid());
      const shape = (list) => list.map((s) => `${s.stationNumber}:${s.stationType}`).join('|');
      if (shape(next) === shape(rows)) return '';
      if (await registerInUse(job, report)) {
        report.sections.stationRegister = { ...reg, inUseAt: Date.now() };
        appendAudit(report, { event: 'register-left', sectionId: 'installation', to: `A monitoring visit has used it: still stations 1 to ${rows.length}`, reason });
        return `A monitoring visit has already used the station register, so it still has stations 1 to ${rows.length}. Fix the stations on the next visit.`;
      }
      report.sections.stationRegister = { ...reg, stationRecords: next, counts: { ...(counts || {}) }, rebuiltAt: Date.now(), inUseAt: null };
      appendAudit(report, { event: 'register-rebuilt', sectionId: 'installation', to: next.length ? `Stations 1 to ${next.length}` : 'No stations', reason });
      return next.length ? `The station register now has stations 1 to ${next.length}.` : 'The station register now has no stations.';
    } catch (e) {
      console.warn('[report] could not follow the new station counts:', e.message || e);
      return '';
    }
  }

  // An inspection date is a calendar date where the technician is standing,
  // not a UTC instant. toISOString() converts to UTC first, so in Australia
  // (UTC+10/11) every inspection started before ~10am local was being dated
  // the PREVIOUS DAY on a legal compliance document. Formatting from local
  // components is what makes the date match the day the work happened.
  function todayISO() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // ---------- Public entry point ----------
  // ---------- A photo deleted from the job (v218, 30-user test, B11) ----------
  // The report keeps its own copy of each photo filed into it (captureId +
  // blob), so deleting the photo from the job left it in the report, where
  // a wrong damage photo printed in a report that found no damage. Where a
  // photo is in the report: [{ sectionId, sectionTitle, fieldId, label }].
  function capturePlacesIn(job, report, captureId) {
    const out = [];
    if (!report || !report.sections || !captureId) return out;
    const schema = schemaFor(job && job.jobType, report) || [];
    for (const [sectionId, values] of Object.entries(report.sections)) {
      if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
      const section = schema.find((s) => s.id === sectionId);
      for (const [fieldId, value] of Object.entries(values)) {
        if (!Array.isArray(value) || !value.some((p) => p && typeof p === 'object' && p.captureId === captureId)) continue;
        const field = section && (section.fields || []).find((f) => f.id === fieldId);
        out.push({ sectionId, sectionTitle: section ? section.title : sectionId, fieldId, label: field ? field.label : fieldId });
      }
    }
    return out;
  }
  const photoCount = (n) => `${n} photo${n === 1 ? '' : 's'}`;

  window.ReportUI = {
    // v232 (R3-3): the report's own form, so the records pack names photos
    // from the right questions.
    schemaFor: (jobType, report) => schemaFor(jobType, report),
    // v233: the kinds of report, in order, for Settings > Report templates.
    documentTypes: () => Object.values(DOCUMENT_TYPES).map((d) => ({ id: d.id, title: d.title })),
    // v218 review (R2): the question asked before a subcontractor's unchecked
    // report is sent, read by the suite without tapping the real Send.
    okToSendUnchecked: (job, report) => okToSendUnchecked(job, report),
    // v218 (B20, B39): who a history line is recorded as, and whether two
    // stored answers count as the same; read by the suite.
    auditActor: () => auditActor(),
    // v225: whether a fresh portal copy is due, and what it is compared by.
    portalCopyDecision: (o) => portalCopyDecision(o),
    portalPdfSig: (r) => portalPdfSig(r),
    // v226 (CODEB-2): the copies still due on this device, and the check a
    // sync runs for one of them (runPortalDue), read by the suite.
    portalCopiesDue: () => Object.keys(readMap(PORTAL_DUE_KEY)),
    refreshPortalCopy: (jobId) => refreshPortalCopy(jobId),
    valuesEqual: (a, b) => valuesEqual(a, b),
    // The open section's draft, kept now (v211, button-mash L6): "Update now"
    // waits for it before the page reloads. Nothing when no section is open.
    saveDraftNow: () => (viewReportSection && !viewReportSection.classList.contains('hidden') ? autosaveDraftNow() : Promise.resolve()),
    // v218 (B11): where a job's photo also is in its report, or null.
    // `submitted`: a subcontractor's signed report, which only the business
    // can change (they send it back first).
    async whereCaptureIsInReport(jobId, captureId) {
      if (!jobId || !captureId) return null;
      const report = await DB.getReport(jobId).catch(() => null);
      if (!report) return null;
      const job = await DB.getJob(jobId).catch(() => null);
      const places = capturePlacesIn(job, report, captureId);
      if (!places.length) return null;
      return { signed: !!report.finalizedAt, submitted: !!report.finalizedAt && isSubUser(), places };
    },
    // v218 (B11): takes the photo out of every place in the report, each
    // change in the report's history like any edit. On a signed report it is
    // an amendment: `reason` is required and recorded with it. Resolves to
    // the number of places changed (0 when none, or refused).
    async removeCaptureFromReport(jobId, captureId, reason) {
      if (!jobId || !captureId) return 0;
      const report = await DB.getReport(jobId).catch(() => null);
      if (!report || !report.sections) return 0;
      const why = String(reason || '').trim();
      if (report.finalizedAt && (!why || isSubUser())) return 0;
      const job = await DB.getJob(jobId).catch(() => null);
      const places = capturePlacesIn(job, report, captureId);
      for (const p of places) {
        const values = { ...(report.sections[p.sectionId] || {}) };
        const before = Array.isArray(values[p.fieldId]) ? values[p.fieldId] : [];
        const after = before.filter((x) => !(x && typeof x === 'object' && x.captureId === captureId));
        values[p.fieldId] = after;
        report.sections[p.sectionId] = values;
        appendAudit(report, {
          event: 'field-changed', sectionId: p.sectionId, sectionTitle: p.sectionTitle,
          fieldId: p.fieldId, label: p.label,
          from: photoCount(before.length), to: photoCount(after.length),
          reason: why || 'Photo deleted from the job.', via: 'photo deleted from the job',
        });
      }
      if (!places.length) return 0;
      await DB.saveReport(report);
      if (currentJobId === jobId && currentReport && currentReport.jobId === jobId) {
        currentReport = report;
        if (viewReport && !viewReport.classList.contains('hidden')) renderSectionList();
      }
      return places.length;
    },
    // v238 review (R1-2): a photo coach Retake. In an unsigned report the new
    // photo `fresh` { id, blob } takes the old one's place, at the same spot
    // in every field the old one is in, in one save with a history line per
    // field. Resolves the number of places changed (0: not in the report,
    // or signed, and nothing was changed).
    async swapCaptureInReport(jobId, oldId, fresh) {
      if (!jobId || !oldId || !fresh || !fresh.id || !fresh.blob) return 0;
      const report = await DB.getReport(jobId).catch(() => null);
      if (!report || !report.sections || report.finalizedAt) return 0;
      const job = await DB.getJob(jobId).catch(() => null);
      const places = capturePlacesIn(job, report, oldId);
      for (const p of places) {
        const values = { ...(report.sections[p.sectionId] || {}) };
        const before = Array.isArray(values[p.fieldId]) ? values[p.fieldId] : [];
        const has = (x, id) => x && typeof x === 'object' && x.captureId === id;
        // Already there (the cover, say, set when it was taken): the old one only goes.
        const already = before.some((x) => has(x, fresh.id));
        let put = false;
        const after = [];
        for (const x of before) {
          if (!has(x, oldId)) { after.push(x); continue; }
          if (already || put) continue;
          // v244 fix H1: the old photo's server copy (`path`) is not carried
          // over, or the next sync sends that path again and never uploads
          // the retaken photo: the office, the PDF and the client copy kept
          // the old one.
          const { path: oldPath, ...rest } = x; // eslint-disable-line no-unused-vars
          after.push({ ...rest, id: DB.uid(), captureId: fresh.id, blob: fresh.blob });
          put = true;
        }
        values[p.fieldId] = after;
        report.sections[p.sectionId] = values;
        appendAudit(report, {
          event: 'field-changed', sectionId: p.sectionId, sectionTitle: p.sectionTitle,
          fieldId: p.fieldId, label: p.label,
          from: photoCount(before.length), to: photoCount(after.length),
          reason: 'Photo retaken.', via: 'photo retaken',
        });
      }
      if (!places.length) return 0;
      await DB.saveReport(report);
      if (currentJobId === jobId && currentReport && currentReport.jobId === jobId) {
        currentReport = report;
        if (viewReport && !viewReport.classList.contains('hidden')) renderSectionList();
      }
      return places.length;
    },
    // v219 review: exactly where a photo sits in the report, kept before a
    // technician's or subcontractor's delete, so a delete the server refuses
    // later can put it back: [{ sectionId, fieldId, index, item }].
    async captureReportEntries(jobId, captureId) {
      if (!jobId || !captureId) return [];
      const report = await DB.getReport(jobId).catch(() => null);
      const out = [];
      if (!report || !report.sections) return out;
      for (const [sectionId, values] of Object.entries(report.sections)) {
        if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
        for (const [fieldId, value] of Object.entries(values)) {
          if (!Array.isArray(value)) continue;
          value.forEach((p, index) => {
            if (p && typeof p === 'object' && p.captureId === captureId) out.push({ sectionId, fieldId, index, item: p });
          });
        }
      }
      return out;
    },
    // v219 review: the server refused a delete this phone had already taken
    // out of the report (sent once there was signal, after the report was
    // signed elsewhere). The photo goes back where it was, and the history
    // lines this phone wrote for taking it out (at or after `since`) go,
    // since on the server it never happened. Without this the next sync
    // merged the photo-less copy into the signed report. Stored as the sync
    // layer stores (no push of its own): the sync that follows merges it.
    // Resolves the number of places it went back into.
    async restoreCaptureToReport(jobId, captureId, entries, since) {
      if (!jobId || !captureId || !Array.isArray(entries) || !entries.length) return 0;
      const report = await DB.getReport(jobId).catch(() => null);
      if (!report || !report.sections) return 0;
      const byField = new Map();
      for (const e of entries) {
        if (!e || !e.sectionId || !e.fieldId || !e.item) continue;
        const k = `${e.sectionId}\u0000${e.fieldId}`;
        if (!byField.has(k)) byField.set(k, []);
        byField.get(k).push(e);
      }
      let put = 0;
      const touched = new Set();
      for (const list of byField.values()) {
        const { sectionId, fieldId } = list[0];
        const values = { ...(report.sections[sectionId] || {}) };
        const now = Array.isArray(values[fieldId]) ? values[fieldId].slice() : [];
        if (now.some((p) => p && typeof p === 'object' && p.captureId === captureId)) continue; // still there
        list.sort((a, b) => (a.index || 0) - (b.index || 0));
        for (const e of list) now.splice(Math.min(Math.max(0, e.index || 0), now.length), 0, e.item);
        values[fieldId] = now;
        report.sections[sectionId] = values;
        touched.add(`${sectionId}\u0000${fieldId}`);
        put += list.length;
      }
      if (!put) return 0;
      const from = Number(since) || 0;
      if (Array.isArray(report.auditLog)) {
        report.auditLog = report.auditLog.filter((a) => !(a && a.via === 'photo deleted from the job'
          && (Number(a.at) || 0) >= from && touched.has(`${a.sectionId}\u0000${a.fieldId}`)));
      }
      await DB.putReportRaw(report);
      if (currentJobId === jobId && currentReport && currentReport.jobId === jobId) {
        currentReport = report;
        if (viewReport && !viewReport.classList.contains('hidden')) renderSectionList();
      }
      return put;
    },
    async openReview(jobId, documentType) {
      // No job, no report. A report built without an id could be opened and typed
      // into, and then fail at Save with an error about a key path.
      if (!jobId) { toast('That job is no longer here.'); return; }
      currentJobId = jobId;
      currentReport = await loadOrCreateReport(jobId, documentType);
      const job = await DB.getJob(jobId);
      currentJob = job || null;
      // v215 review: an amount v214 stored on a plan the client said No to in
      // full goes now, so nothing shows or prints it and its Warranty page
      // does not ask to discard a change nobody made.
      if (settleDeclinedQuote(currentReport)) {
        try { await DB.saveReport(currentReport); } catch (e) {
          console.warn('[report] could not clear the quoted amount:', e.message || e);
        }
      }
      // The header is the technician's main cue for which report they're in —
      // it must follow the job type, not stay hardcoded to the termite wording.
      if (reportTitle) reportTitle.textContent = reportTitleFor(job && job.jobType, currentReport);
      const docType = currentDocumentType();
      reportSubtitle.textContent = (job ? job.name : '')
        + (standardCiteFor(docType, currentReport) ? '  ·  ' + standardCiteFor(docType, currentReport) : '');
      renderSectionList();
      renderPhotoFilingBanner();
      updateAiDraftButton();
      // v218 (30-user test, B24): where the report's back arrow goes. Opened
      // from Saved reports, back to Saved reports; from anywhere else, its own
      // job. Opened again from the report itself (a section, the plan's link
      // to its inspection), it keeps where it came from first.
      const from = visibleViewId();
      if (from && from !== 'view-report' && from !== 'view-report-section' && from !== 'view-check-sign') {
        // v239: a certificate opened from the Builds board goes back there.
        reportReturn = from === 'view-archive' ? 'archive' : (from === 'view-builds' ? 'builds' : 'job');
      }
      hideAllAppViews();
      show(viewReport);
      // v259: said on the report too when the job is someone else's (app.js).
      if (window.showOthersJobOnReport) window.showOthersJobOnReport(jobId).catch(() => {});
      // Best-effort and deliberately not awaited: the report must open at once
      // even when the address lookups are slow or the site has no signal.
      autoPopulateSiteFields().catch((err) => console.warn('[report] site auto-fill failed:', err.message || err));
    },
    // Puts the front-elevation shot straight into the report's cover field.
    // The technician photographed it for exactly this purpose, so making them
    // find it again in the gallery and attach it by hand is the kind of step
    // that turns into "the cover was blank again".
    async attachCoverPhoto(jobId, blob, captureId) {
      const report = await loadOrCreateReport(jobId);
      const job = await DB.getJob(jobId);
      const schema = schemaFor(job && job.jobType, report);
      // Termite documents carry it as the property photo, pest reports as the
      // cover — whichever this document actually has.
      const target = schema
        .flatMap((s) => (s.fields || []).map((f) => ({ sectionId: s.id, field: f })))
        .find((x) => x.field.id === 'coverPhoto')
        || schema
          .flatMap((s) => (s.fields || []).map((f) => ({ sectionId: s.id, field: f })))
          .find((x) => x.field.id === 'propertyPhotos');
      if (!target) return;

      if (report.finalizedAt) return; // a signed report keeps the cover it was signed with
      const section = { ...(report.sections[target.sectionId] || {}) };
      const existing = Array.isArray(section[target.field.id]) ? section[target.field.id] : [];
      // v180: the front photo just taken IS the cover. It used to be dropped
      // whenever the field already held a photo (Tal, 24 Nov: "the front of
      // house photo is not saving"): a retake after the portrait warning, a
      // second visit, or a demo job with a sample picture all kept the old
      // cover. Nothing is thrown away: an earlier front photo is replaced,
      // and any other photo is kept, behind the new one (the cover is the first).
      const kept = existing.filter((p) => p && !p.frontPhoto && !(captureId && p.captureId === captureId));
      section[target.field.id] = [{ id: DB.uid(), blob, frontPhoto: true, ...(captureId ? { captureId } : {}) }, ...kept];
      report.sections[target.sectionId] = section;
      await DB.saveReport(report);
      if (currentJobId === jobId) { currentReport = report; renderSectionList(); }
    },
    // Puts a signature the client gave through their own link onto the
    // document itself.
    //
    // THIS IS THE ONLY THING THAT WRITES A REMOTE ACCEPTANCE INTO A REPORT,
    // and it runs here — in the app, as a signed-in user, who gets named in
    // the audit trail — rather than in the public endpoint that collected it.
    // Migration 030 explains at length why the endpoint with no login is not
    // allowed to touch a finalised compliance document. The short version: a
    // finalised report says what it said when it was signed, and the weakest
    // credential in the system must not be the thing that can change that.
    //
    // Refuses rather than overwrites. A signature already in the
    // acknowledgement section was taken in person, and the person standing in
    // the room wins over a link.
    async applyClientAcceptance(jobId, acceptance) {
      if (!acceptance || !acceptance.signature) return { ok: false, reason: 'nothing' };
      const report = await DB.getReport(jobId);
      if (!report) return { ok: false, reason: 'no-report' };

      const section = { ...(report.sections.acknowledgement || {}) };
      if (String(section.clientSignature || '').trim()) {
        return { ok: false, reason: 'already-signed' };
      }

      section.clientAckName = acceptance.name || '';
      section.clientSignature = acceptance.signature;
      // Signed after "Client not on site" was picked (v163): it is signed now.
      section.ackStatus = 'Signed by the client';
      delete section.ackNotSignedNote;
      // The date the CLIENT accepted, not today. The document should say when
      // they agreed, not when somebody got around to filing it.
      //
      // Built from LOCAL date parts, not toISOString(). Sydney runs 10 or 11
      // hours ahead of UTC, so anything accepted before mid-morning converts
      // to the previous day — and this is the one date on the document that
      // somebody might later argue about. The test for this failed on the
      // first run with exactly that one-day slip.
      const at = new Date(acceptance.at || Date.now());
      const { pad2: pad } = window.Common;
      section.clientAckDate = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
      report.sections.acknowledgement = section;

      appendAudit(report, {
        event: 'client-acceptance-applied',
        sectionId: 'acknowledgement',
        fieldId: 'clientSignature',
        from: '(blank)',
        to: `accepted by ${acceptance.name || 'client'}`,
        reason: 'Accepted by the client through their own link, then applied here.',
      });
      await DB.saveReport(report);
      if (currentJobId === jobId) { currentReport = report; renderSectionList(); renderAuditTrail(); }
      return { ok: true };
    },
    // The inspection agreement the client signed through their own link before
    // the visit (client-agreement.js, migration 034), into section 3, About Our
    // Agreement. Usually called by itself after a sync. The report may not
    // exist yet (the visit has not happened), so it is made here.
    //
    // Never over a signature already there: one taken on the day stays, and a
    // second call for the same agreement finds it signed and does nothing. Not
    // on a finalized report either: an agreement made in advance has no
    // business arriving after the report was issued.
    async applyClientAgreement(jobId, agreement) {
      if (!agreement || !agreement.signature) return { ok: false, reason: 'nothing' };
      const job = await DB.getJob(jobId);
      if (!job) return { ok: false, reason: 'no-job' };
      const report = await loadOrCreateReport(jobId);
      if (report.finalizedAt) return { ok: false, reason: 'finalized' };
      const section = { ...(report.sections.agreement || {}) };
      if (String(section.agreementSignature || '').trim()) return { ok: false, reason: 'already-signed' };

      // The client's date, from local parts (see applyClientAcceptance above
      // for the one-day slip toISOString() causes in Sydney).
      const at = new Date(agreement.at || Date.now());
      const { pad2: pad } = window.Common;
      const date = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
      const name = String(agreement.name || '').trim();
      section.agreementAcceptedBy = name;
      section.agreementAcceptedAt = date;
      section.agreementSignature = agreement.signature;
      // v231 review (R3-5): when the client signed, for the Standard check.
      section.agreementSignedAt = Number.isFinite(at.getTime()) ? at.getTime() : Date.now();
      // A signature that arrives after "No client agreement" was picked
      // (v161) makes it signed: otherwise it would be stored and hidden.
      section.agreementStatus = 'Signed by the client';
      delete section.noAgreementReason;
      report.sections.agreement = section;

      appendAudit(report, {
        event: 'client-agreement-applied',
        sectionId: 'agreement',
        fieldId: 'agreementSignature',
        from: '(blank)',
        to: `signed by ${name || 'client'} on ${date}`,
        reason: 'Signed by the client through their own link before the visit, then filed here.',
      });
      await DB.saveReport(report);
      if (currentJobId === jobId) { currentReport = report; renderSectionList(); renderAuditTrail(); }
      return { ok: true };
    },
    // The jobCategory picked on Client Details (pest treatment jobs only) —
    // read by app.js at Start Inspection to pick which photo checklist to
    // show (photo-checklists.js). Returns null for termite jobs and for any
    // pest job where the technician hasn't picked a category yet.
    // Opens one section of a job's report, and runs `then` once it is saved
    // (v205: the client's agreement, asked at Start inspection, carries on
    // into the inspection). Backing out runs nothing.
    async openSectionThen(jobId, sectionId, then, opts) {
      await this.openReview(jobId);
      if (!currentReport || !findSection(sectionId)) return false;
      await openSectionEditor(sectionId, opts && opts.offerType ? { offerType: true } : undefined);
      afterSectionSave = typeof then === 'function' ? then : null;
      // v226 (VET-10): says where Save goes ("Save and start the inspection").
      if (afterSectionSave && opts && opts.saveLabel) sectionSaveBtn.textContent = opts.saveLabel;
      return true;
    },

    // v229 (Option A): the inspection type picked from the booking when the
    // booking says which it is, before the agreement opens at Start. Only
    // into a blank answer on a timber pest inspection not yet signed, never
    // over a choice. "Specialist" and anything unclear are left to be asked
    // (v218, B09: a specialist booking became a regular report unasked).
    // The agreement shows the choices with this one ticked (offerTypeChoice).
    async pickInspectionTypeFromBooking(jobId) {
      const job = await DB.getJob(jobId);
      const value = inspectionTypeFromBooking(job);
      if (!value) return null;
      const report = await loadOrCreateReport(jobId);
      if (report.finalizedAt || (report.documentType && report.documentType !== 'timber_pest_inspection')) return null;
      const cd = report.sections.clientDetails || {};
      if (String(cd.inspectionClassification || '').trim()) return null;
      report.sections.clientDetails = { ...cd, inspectionClassification: value };
      appendAudit(report, {
        event: 'field-changed', sectionId: 'clientDetails', sectionTitle: 'Client Details',
        fieldId: 'inspectionClassification', label: 'Inspection Classification', from: '(blank)', to: value,
        reason: 'Picked from the booking',
      });
      await DB.saveReport(report);
      if (currentJobId === jobId) currentReport = report;
      return value;
    },

    async getJobCategory(jobId) {
      const report = await loadOrCreateReport(jobId);
      return (report.sections.clientDetails || {}).jobCategory || null;
    },
    // Copies each checklist item's captures into the report photo field it
    // names (photo-checklists.js's schemaSection/schemaField), the same way
    // attachCoverPhoto above copies the front-elevation shot into the cover
    // field — called once from finishInspection so a checklist-guided photo
    // lands where the report already expects one, instead of only living in
    // the gallery under a zone name that happens to match.
    async attachChecklistPhotos(jobId) {
      if (!window.PhotoChecklists) return;
      const job = await DB.getJob(jobId);
      const jobCategory = job && job.jobType === 'pest_treatment'
        ? await this.getJobCategory(jobId)
        : null;
      // Loaded once, ahead of the checklist lookup, since which of a
      // termite job's four possible documents is active decides which
      // checklist applies (see photo-checklists.js) — reused below rather
      // than loading it a second time.
      const report = await loadOrCreateReport(jobId);
      const items = window.PhotoChecklists.forJob(job, jobCategory, report.documentType, report).filter((item) => item.schemaField);
      if (!items.length) return;
      const walkResults = (report.sections.walkthrough && report.sections.walkthrough.results) || {};

      const captures = await DB.getCaptures(jobId);
      if (!captures.length) return;

      let changed = false;
      for (const item of items) {
        const matches = captures.filter((c) => c.photoBlob && c.zone === item.label);
        if (!matches.length) continue;
        // v145: the photos of an Issue go where the rules demand a photo
        // (water leak photos, damage photos...), not the general field.
        const targets = window.WalkRollup
          ? window.WalkRollup.photoTargets(item, walkResults[item.id], { legacyWet: legacyWetFor(report) })
          : [{ section: item.schemaSection, field: item.schemaField }];
        // Already filed anywhere in the report: leave it where it is, so a
        // photo is not printed twice when its spot later becomes an Issue.
        const filed = new Set();
        for (const vals of Object.values(report.sections)) {
          for (const v of Object.values(vals || {})) {
            if (Array.isArray(v)) for (const p of v) if (p && p.captureId) filed.add(p.captureId);
          }
        }
        const fresh = matches.filter((c) => !filed.has(c.id));
        if (!fresh.length) continue;
        for (const t of targets) {
          const section = { ...(report.sections[t.section] || {}) };
          const existing = Array.isArray(section[t.field]) ? section[t.field] : [];
          section[t.field] = [...existing, ...fresh.map((c) => ({ id: DB.uid(), captureId: c.id, blob: c.photoBlob }))];
          report.sections[t.section] = section;
        }
        changed = true;
      }
      if (!changed) return;
      await DB.saveReport(report);
      if (currentJobId === jobId) { currentReport = report; renderSectionList(); }
      // AI drafting is a single whole-report pass ("Generate Form" — see
      // finishInspection in app.js), not one call per section here. This
      // only organizes photos into the report fields the checklist names.
    },
    // Sorts every "general" photo into whichever specific field it's
    // actually evidence for — obstructions, findings, conducive conditions,
    // whatever fits. "General" means two things, both fed in together:
    // (1) report-schema.js's generalPhotos catch-all field, for anything
    // added straight into the report editor, and (2) captures taken live
    // during Start Inspection whose zone didn't match a checklist item —
    // the "Other" shots a technician takes of whatever's in front of them
    // without knowing which field it belongs in. Called from Generate Form
    // (finishInspection in app.js) alongside attachChecklistPhotos, so
    // sorting is automatic either way. A photo AI can't confidently place
    // stays exactly where it was — that's a normal outcome, not a failure.
    async sortGeneralPhotos(jobId) {
      if (!window.AI || !window.AI.sortGeneralPhotos) return;
      const job = await DB.getJob(jobId);
      const report = await loadOrCreateReport(jobId);

      const generalPhotos = ((report.sections.clientDetails || {}).generalPhotos || [])
        .map((p) => ({ sourceId: p.id, blob: p.blob }));

      const jobCategory = job && job.jobType === 'pest_treatment' ? await this.getJobCategory(jobId) : null;
      const checklistLabels = new Set(
        (window.PhotoChecklists ? window.PhotoChecklists.forJob(job, jobCategory, report.documentType, report) : []).map((item) => item.label)
      );
      const captures = await DB.getCaptures(jobId);
      const unmatchedCaptures = captures
        .filter((c) => c.photoBlob && c.zone && !c.isFrontElevation && !checklistLabels.has(c.zone))
        .map((c) => ({ sourceId: c.id, blob: c.photoBlob }));

      const pool = [...generalPhotos, ...unmatchedCaptures];
      if (!pool.length) return;

      const schema = schemaFor(job && job.jobType, report);
      const EXCLUDED_FIELD_IDS = new Set(['coverPhoto', 'propertyPhotos', 'generalPhotos', 'treePhotos']);
      const targets = [];
      for (const section of schema) {
        for (const field of section.fields || []) {
          // v233: the business's own questions never go to the AI.
          if (field.type !== 'photos' || EXCLUDED_FIELD_IDS.has(field.id) || field.own) continue;
          targets.push({ sectionId: section.id, fieldId: field.id, label: field.label });
        }
      }
      if (!targets.length) return;

      let result;
      try {
        result = await window.AI.sortGeneralPhotos(pool.map((p) => p.blob), targets);
      } catch (err) {
        console.warn('[report] could not sort general photos:', err.message || err);
        return;
      }
      const assignments = (result && result.assignments) || [];
      if (!assignments.length) return;

      // Proposed, not filed.
      //
      // The blind trial (ai-trial/FINDINGS.md) put a mixed batch through this
      // exact path. It behaved well on the whole — every ant photograph and
      // ten of twelve rot photographs were correctly left alone rather than
      // forced into the nearest-sounding field — but it filed two photographs
      // of rotted timber into termite fields, and one of those into NEST
      // PHOTOS, reasoned as "a visible honeycomb-like nest structure". There
      // is no nest. It is a rotted deck beam.
      //
      // v71 stopped the model asserting findings in the text fields for the
      // same reason. Filing was left applying straight through, which meant
      // the identical misreading still reached a client report through a
      // different door: a photograph of rot sitting under "Nest Photos", with
      // nobody having been asked.
      const proposals = [];
      for (const a of assignments) {
        const photo = pool[a.photoIndex - 1];
        if (!photo) continue;
        const target = targets.find((t) => t.sectionId === a.sectionId && t.fieldId === a.fieldId);
        if (!target) continue;
        const existing = Array.isArray((report.sections[a.sectionId] || {})[a.fieldId])
          ? report.sections[a.sectionId][a.fieldId] : [];
        if (existing.some((p) => p.sourceId === photo.sourceId)) continue;
        proposals.push({
          sourceId: photo.sourceId,
          sectionId: a.sectionId,
          fieldId: a.fieldId,
          label: target.label,
          reason: a.reasoning || a.reason || '',
        });
      }
      if (!proposals.length) return;

      report.pendingPhotoFiling = proposals;
      await DB.saveReport(report);
      if (currentJobId === jobId) { currentReport = report; renderSectionList(); renderPhotoFilingBanner(); }
      const n = proposals.length;
      toast(`AI has suggested where ${n} photo${n === 1 ? '' : 's'} belong${n === 1 ? 's' : ''} — review before ${n === 1 ? 'it goes' : 'they go'} in.`);
    },
    documentTypesFor,
    documentTypeOf,
    defaultDocumentType,
    // v210 review: the title a report prints under (a retic record is named
    // after its system), for the suite.
    reportTitleFor,
    // Exposed so the accuracy figure can be tested, and so it could be read
    // from anywhere else that ever wants it, without re-deriving the rules
    // for what counts as a kept suggestion.
    aiAccuracySummary,
    aiCostSummary,
    async openArchive() {
      await renderArchiveList();
      hideAllAppViews();
      show(viewArchive);
    },
    // Called by app.js once photo analysis comes back — either the
    // background run right after "Finish Inspection", or a manual re-run
    // from the AI Draft button. Never writes into report.sections directly;
    // suggestions only apply when a section is opened (see openSectionEditor).
    async applyAiDraft(jobId, result) {
      const report = await loadOrCreateReport(jobId);
      // Merged by section, not replaced wholesale: attachChecklistPhotos
      // calls this once per section (each analyzed against only its own
      // photos), and the whole-report pass from Finish Inspection or the
      // "Generate AI Draft" button calls it once across every section. Either
      // one running after the other must add to what's there, not erase it.
      const prev = report.aiDraft || { draftFields: {}, fieldReasons: {}, frameNotes: [] };
      const draftFields = { ...prev.draftFields };
      for (const [sectionId, fields] of Object.entries(result.draftFields || {})) {
        draftFields[sectionId] = { ...(draftFields[sectionId] || {}), ...fields };
      }
      const fieldReasons = { ...prev.fieldReasons };
      for (const [sectionId, reasons] of Object.entries(result.fieldReasons || {})) {
        fieldReasons[sectionId] = { ...(fieldReasons[sectionId] || {}), ...reasons };
      }
      report.aiDraft = {
        generatedAt: Date.now(),
        transcript: result.transcript || prev.transcript || '',
        draftFields,
        // Which photograph each suggestion came from. A suggested answer the
        // technician cannot trace back to an image is one they have to
        // re-derive from scratch, which costs more time than a blank field.
        fieldReasons,
        frameNotes: (result.frameNotes && result.frameNotes.length) ? result.frameNotes : prev.frameNotes,
        // Every pass that contributed, with the model and prompt that made it
        // (v123, the `ai` stamp from analyze-inspection). Id'd entries, so two
        // phones' passes merge rather than one replacing the other.
        runs: [...(prev.runs || []), {
          id: DB.uid(),
          at: Date.now(),
          action: (result.ai && result.ai.action) || 'draft-report',
          model: (result.ai && result.ai.model) || 'unknown',
          promptVersion: (result.ai && result.ai.promptVersion) || 'unknown',
          sections: Object.keys(result.draftFields || {}),
          suggestions: Object.values(result.draftFields || {}).reduce((n, f) => n + Object.keys(f || {}).length, 0),
          // What this pass cost (v142): tokens, and hundredths of a US cent.
          inputTokens: (result.ai && result.ai.inputTokens) || 0,
          outputTokens: (result.ai && result.ai.outputTokens) || 0,
          costUsdCentsX100: result.ai && typeof result.ai.costUsdCentsX100 === 'number' ? result.ai.costUsdCentsX100 : null,
        }],
      };
      // On the record of the document too: which AI offered suggestions for it,
      // and when. The suggestions themselves still change nothing until a
      // person accepts them, and each acceptance is its own audit entry.
      const run = report.aiDraft.runs[report.aiDraft.runs.length - 1];
      appendAudit(report, {
        event: 'ai-draft-prepared',
        to: `${run.suggestions} suggestion${run.suggestions === 1 ? '' : 's'} from ${run.model} (${run.promptVersion})`,
      });
      await DB.saveReport(report);
      if (currentJobId === jobId) {
        currentReport = report;
        updateAiDraftButton();
      }
      await applySuggestedZones(jobId, report.aiDraft.frameNotes);
    },
    // Generic "fill this field if it's still empty" helper — used by app.js
    // for things determined at Start Inspection time (the actual clock time,
    // real-time weather) that don't fit the AI-draft or static-default
    // mechanisms. Never overwrites a value that's already there.
    async prefillFieldValue(jobId, sectionId, fieldId, value) {
      if (value === undefined || value === null || value === '') return;
      const report = await loadOrCreateReport(jobId);
      // v207: a signed report is never changed from the camera screen.
      if (report.finalizedAt) return;
      const current = report.sections[sectionId] && report.sections[sectionId][fieldId];
      if (current !== undefined && current !== null && current !== '') return;
      report.sections[sectionId] = { ...(report.sections[sectionId] || {}), [fieldId]: value };
      await DB.saveReport(report);
      if (currentJobId === jobId) currentReport = report;
    },
    // v207 (Formitize comparison): the weather looked up when Start is
    // tapped (Geo.fetchWeatherReading). The sentence goes in "Weather" as
    // before. On a general pest report the wind speed, wind direction and
    // temperature also go in their own fields, each only if still blank, and
    // each can be changed: they used to be typed by hand on every outdoor
    // spray. What was written is kept under sections.weatherLookup (not a
    // section of any schema, so it never prints; sections are what sync), so
    // those rows can say the weather service filled them. One save, so it
    // cannot overwrite another prefill landing at the same moment.
    //
    // v207 review: { sentenceOnly } on a resumed walk (app.js
    // prefillWeatherAtStart): the wind and temperature then would be later
    // weather recorded against the first start time.
    async prefillWeather(jobId, reading, { sentenceOnly } = {}) {
      if (!reading || !reading.text) return false;
      const job = await DB.getJob(jobId);
      if (!job) return false; // deleted while the lookup was out
      const report = await loadOrCreateReport(jobId);
      if (report.finalizedAt) return false;
      const blank = (v) => v === undefined || v === null || v === '';
      const put = (sectionId, fieldId, value) => {
        if (blank(value)) return false;
        const current = report.sections[sectionId] && report.sections[sectionId][fieldId];
        if (!blank(current)) return false;
        report.sections[sectionId] = { ...(report.sections[sectionId] || {}), [fieldId]: value };
        return true;
      };
      let changed = put('clientDetails', 'weather', reading.text);
      // v226 (APPR-3): which sentence the lookup wrote, so an accidental
      // Start can take it back off (undoStartFill) while nobody changed it.
      if (changed) report.sections.weatherLookup = { ...(report.sections.weatherLookup || {}), sentence: reading.text };
      if (job.jobType === 'pest_treatment' && !sentenceOnly) {
        const looked = {
          windSpeed: Number.isFinite(reading.windKmh) ? String(reading.windKmh) : '',
          windDirection: reading.windDirection || '',
          temperature: Number.isFinite(reading.temperatureC) ? String(reading.temperatureC) : '',
        };
        const written = {};
        for (const [fieldId, value] of Object.entries(looked)) if (put('safety', fieldId, value)) written[fieldId] = value;
        if (Object.keys(written).length) {
          // v207 review: added to, not replaced, so a row an earlier lookup
          // filled keeps its note.
          report.sections.weatherLookup = { ...(report.sections.weatherLookup || {}), at: Date.now(), ...written };
          changed = true;
        }
      }
      if (!changed) return false;
      await DB.saveReport(report);
      if (currentJobId === jobId) currentReport = report;
      return true;
    },
    // v226 (bug hunt APPR-3): Start was tapped by mistake. What Start filled
    // in by itself (the start time, and the weather the lookup wrote) is
    // taken back off, but only while it still holds exactly that: anything a
    // person typed over it stays. A signed report is never touched. True if
    // anything was taken off.
    async undoStartFill(jobId, { time } = {}) {
      const report = await DB.getReport(jobId).catch(() => null);
      if (!report || report.finalizedAt || !report.sections) return false;
      const client = { ...(report.sections.clientDetails || {}) };
      const looked = report.sections.weatherLookup || null;
      let changed = false;
      if (time && client.inspectionTime === time) { delete client.inspectionTime; changed = true; }
      if (looked && looked.sentence && client.weather === looked.sentence) { delete client.weather; changed = true; }
      if (looked) {
        const safety = { ...(report.sections.safety || {}) };
        for (const fieldId of ['windSpeed', 'windDirection', 'temperature']) {
          if (looked[fieldId] !== undefined && String(safety[fieldId]) === String(looked[fieldId])) { delete safety[fieldId]; changed = true; }
        }
        if (report.sections.safety) report.sections.safety = safety;
        delete report.sections.weatherLookup;
        changed = true;
      }
      if (!changed) return false;
      report.sections.clientDetails = client;
      await DB.saveReport(report);
      if (currentJobId === jobId) currentReport = report;
      return true;
    },
    // The inside step of the photo walk (photo-walk.js): what blocked the view
    // indoors, ticked by the technician, written into Areas We Were Unable to
    // Inspect. Their own answer, not a suggestion, so it is set directly and
    // logged like any edit. An empty list means nothing blocked the view
    // inside, which takes "The Interior" back out of the hindered areas.
    // Refuses (false) on a finalized report rather than amend it from the
    // camera screen.
    async recordInteriorObstructions(jobId, list) {
      const report = await loadOrCreateReport(jobId);
      if (report.finalizedAt) return false;
      const access = report.sections.access || {};
      const items = Array.from(new Set((list || []).map((s) => String(s).trim()).filter(Boolean)));
      const areas = new Set(Array.isArray(access.hinderedAreas) ? access.hinderedAreas : []);
      if (items.length) areas.add('The Interior'); else areas.delete('The Interior');
      const order = walkFieldDef('access', 'hinderedAreas').options || [];
      const rank = (v) => (order.indexOf(v) === -1 ? order.length : order.indexOf(v));
      const changes = [
        { sectionId: 'access', fieldId: 'hinderedAreas', to: Array.from(areas).sort((a, b) => rank(a) - rank(b)) },
        { sectionId: 'access', fieldId: 'interiorObstructions', to: items },
      ];
      if (items.length) changes.push({ sectionId: 'access', fieldId: 'hinderedObstructions', to: 'Yes' });
      if (applyWalkChanges(report, changes)) {
        await DB.saveReport(report);
        if (currentJobId === jobId) currentReport = report;
      }
      return true;
    },
    // The walk's own record (v143): which spots were marked OK, Issue or Not
    // here, and the two area answers. Kept under `sections.walkthrough`, which
    // is not a section of any schema: nothing renders or prints it yet, but
    // sections are what sync, so the office and a second phone see it. Not
    // audited tap by tap; the answers it leads to are. Calls are queued so two
    // quick taps cannot overwrite each other. Refused on a finalized report.
    // v226 (NAV-1, bug hunt on v225): `base` is what the walk on this tab
    // last wrote. Given, only what changed on this tab since is written, onto
    // the record as stored now: a tick made meanwhile in another tab, or on
    // another phone and synced here, is kept, where the whole record used to
    // be replaced with this tab's copy. Without `base`, the record is
    // replaced as before.
    recordWalkState(jobId, walkState, base) {
      const run = async () => {
        const report = await loadOrCreateReport(jobId);
        if (report.finalizedAt) return false;
        const before = report.sections.walkthrough || {};
        const P = window.PhotoWalk;
        const s = (base !== undefined && P && P.mergeThreeWay)
          ? P.mergeThreeWay(base, walkState, before)
          : (walkState || {});
        // v229: the list the walk began on stays with it (photo-walk.js
        // stamps it; a record begun before v229 has none and keeps list 1).
        const C = window.PhotoChecklists;
        const set = before.set || s.set || (C && C.walkSet ? C.walkSet(before, s) : undefined);
        report.sections.walkthrough = {
          results: s.results || {},
          skipped: Array.isArray(s.skipped) ? s.skipped : [],
          answers: s.answers || {},
          notesSaved: !!s.notesSaved,
          wrote: before.wrote || {},
          confirmedNone: before.confirmedNone || null,
          updatedAt: Date.now(),
        };
        if (set) report.sections.walkthrough.set = set;
        // v145: what the ticks mean for the whole-house answers
        // (walk-rollup.js). Logged like any edit, via the photo walk.
        const job = await DB.getJob(jobId);
        await applyWalkRollup(job, report);
        await DB.saveReport(report);
        if (currentJobId === jobId && currentReport) {
          // The roll-up may have changed answers too, so take the whole report.
          currentReport = report;
          renderSectionList();
        }
        return true;
      };
      walkStateQueue = walkStateQueue.then(run, run);
      return walkStateQueue;
    },
    // What the walk still needs for a job: [] when finished, null when this
    // job has no walk (not a timber pest inspection) or it was never started.
    walkOutstanding: (jobId) => walkOutstandingFor(jobId),
    // When a finalized report makes the property due again (v207: read by
    // the tests, which check every interval on the form gives a date).
    nextDueFor: (job, report) => computeNextDueAt(job, report),
    confirmWalkNoneFound: (jobId) => confirmWalkNoneFound(jobId),
    // v229 (Option A): the one page at the end of a walk begun from v229
    // (app.js finishInspection opens it when the walk ends itself), and the
    // house details on the front photo's screen (app.js, after the photo).
    openCheckAndSign: (jobId) => openCheckSign(jobId),
    checkSignApplies: (report) => checkSignApplies(report),
    openHouseScreen: (jobId, opts) => openHouseScreen(jobId, opts),
    closeHouseScreen: () => closeHouseScreen(),
    // The Finish step (v169): what is left on the open report, and the way in.
    planBasisSummary: (inspection) => planBasisSummary(inspection),
    // v207 (group C): the plan's proposal filled from an inspection, on a
    // copy of a report (read by the tests).
    planProposalFrom: (inspection, report, notCarried) => fillPlanProposalFromInspection(inspection, report, notCarried),
    finishQuestions: () => finishQuestions(),
    startFinish: () => startFinish(),
    // The subfloor and roof void questions of the photo walk. Each has three
    // answers, because "no" meant two different things a report must keep
    // apart: there is none (a slab, a flat roof), or there is one and it could
    // not be entered, which is a limitation the client has to be told about.
    //
    //   subfloor yes      floor type Timber Floor (if it was blank or slab)
    //   subfloor blocked  the same, plus a restricted-access line
    //   subfloor no       floor type Concrete Slab; subfloor drainage,
    //                     ventilation and ant capping N/A (v207, by the
    //                     walk's roll-up: see below)
    //   roof blocked      a restricted-access line
    //   roof yes / no     no restricted-access line
    //
    // The restricted-access lines are fixed sentences, so changing the answer
    // takes back exactly the line this wrote and nothing a technician typed.
    // Same rules as the inside notes: logged, refused on a finalized report.
    // v207 review: queued with the walk's own saves (recordWalkState), since
    // both now write the walk's record and its answers.
    recordAccessAnswer(jobId, area, answer) {
      if (!['subfloor', 'roof'].includes(area) || !['yes', 'blocked', 'no'].includes(answer)) return Promise.resolve(false);
      const run = () => recordAccessAnswerNow(jobId, area, answer);
      walkStateQueue = walkStateQueue.then(run, run);
      return walkStateQueue;
    },
    // v232: one history entry as the History card shows it (HTML, escaped),
    // for the records pack's history page (records-pack.js).
    auditEntryHtml: (entry) => auditEntryLine(entry || {}),
    // Generates a real PDF Blob for a job's report (for emailing — see
    // email.js) — jobId defaults to whichever report is currently open.
    async generatePdfBlob(jobId) {
      const targetJobId = jobId || currentJobId;
      const job = await DB.getJob(targetJobId);
      const report = await loadOrCreateReport(targetJobId);
      return generateReportPdfBlob(job, report);
    },
  };

  // ReportUI.recordAccessAnswer, run in its turn on the walk's queue.
  async function recordAccessAnswerNow(jobId, area, answer) {
    const report = await loadOrCreateReport(jobId);
    if (report.finalizedAt) return false;
    const property = report.sections.property || {};
    const conducive = report.sections.conducive || {};
    const access = report.sections.access || {};
    const changes = [];
    // v207 (Formitize comparison): a slab has no subfloor ventilation and no
    // piers to cap either, so those two are "Not applicable" as well as the
    // drainage (they used to keep the form's "Adequate").
    // v207 review: those three are now written by the walk's roll-up
    // (walk-rollup.js `noSubfloor`), run below with this answer, instead of
    // here regardless of what they held: a ventilation answer the technician
    // chose stays, an Issue tapped on the vents can still say "Inadequate",
    // and "yes" takes back only the N/A the walk wrote.
    if (area === 'subfloor') {
      if (answer === 'no') {
        // An infill slab chosen by the technician is a slab too: kept.
        if (property.floorType !== 'Infill Concrete Slab') changes.push({ sectionId: 'property', fieldId: 'floorType', to: 'Concrete Slab' });
      } else {
        if (!property.floorType || property.floorType === 'Concrete Slab') {
          changes.push({ sectionId: 'property', fieldId: 'floorType', to: 'Timber Floor' });
        }
        // A report started before v207 may hold the subfloor drainage N/A
        // the slab answer wrote then, which nothing kept track of. It is
        // taken back as it was then.
        const wroteBefore = ((report.sections.walkthrough || {}).wrote || {})['conducive.subfloorDrainage'];
        if (conducive.subfloorDrainage === 'Not applicable' && wroteBefore !== 'Not applicable'
          && walkFormerDefaults(report)['conducive.subfloorDrainage'] !== undefined) {
          changes.push({ sectionId: 'conducive', fieldId: 'subfloorDrainage', to: undefined });
        }
      }
    }
    const line = WALK_RESTRICTED_LINES[area];
    const walkLines = [line, WALK_RESTRICTED_LINES_OLD[area]];
    const lines = String(access.restrictedAccessDetails || '').split('\n').filter((l) => l.trim() && !walkLines.includes(l.trim()));
    if (answer === 'blocked') lines.push(line);
    const details = lines.join('\n');
    if (details !== String(access.restrictedAccessDetails || '')) {
      changes.push({ sectionId: 'access', fieldId: 'restrictedAccessDetails', to: details || undefined });
    }
    // v198: a roof void or subfloor that could not be entered is a place
    // termites could be that nobody saw, so "high risk areas needing access"
    // is pre-answered Yes when nobody has answered it yet. It is an answer
    // the technician can change; it was simply never carried over.
    const walk = report.sections.walkthrough || {};
    if (answer === 'blocked' && (access.highRiskAreas === undefined || access.highRiskAreas === null || access.highRiskAreas === '')) {
      changes.push({ sectionId: 'access', fieldId: 'highRiskAreas', to: 'Yes' });
      report.sections.walkthrough = { ...walk, highRiskFromWalk: true };
    } else if (answer !== 'blocked' && walk.highRiskFromWalk && !details && access.highRiskAreas === 'Yes' && !String(access.highRiskDetails || '').trim()) {
      // Taken back only if it was the walk's own answer and nothing else is
      // still blocked or written about it.
      changes.push({ sectionId: 'access', fieldId: 'highRiskAreas', to: undefined });
      report.sections.walkthrough = { ...walk, highRiskFromWalk: false };
    }
    if (answer === 'blocked') {
      changes.push({ sectionId: 'access', fieldId: 'restrictedAccess', to: 'Yes' });
    } else if (!details && access.restrictedAccess === 'Yes'
      && String(access.restrictedAccessDetails || '').split('\n').some((l) => walkLines.includes(l.trim()))) {
      // The only restriction recorded was the one this walk wrote.
      changes.push({ sectionId: 'access', fieldId: 'restrictedAccess', to: undefined });
    }
    let changed = applyWalkChanges(report, changes);
    // v207 review: the subfloor answer goes into the walk's record and the
    // roll-up runs with it, which is what makes the subfloor answers "Not
    // applicable" on a slab (and takes its own N/A back on "yes"). The walk
    // saves the same answer straight after (recordWalkState); this way the
    // report is right as soon as the answer is given.
    if (area === 'subfloor') {
      const job = await DB.getJob(jobId);
      if (walkItemsFor(job, report)) {
        const w = report.sections.walkthrough || {};
        // v229: stamped before the answer goes in. An answer alone would
        // read as a walk begun before v229 (PhotoChecklists.walkSet).
        const C = window.PhotoChecklists;
        const set = w.set || (C && C.walkSet ? C.walkSet(w) : undefined);
        report.sections.walkthrough = {
          results: {}, skipped: [], ...w,
          answers: { ...(w.answers || {}), subfloor: answer },
          wrote: w.wrote || {},
        };
        if (set) report.sections.walkthrough.set = set;
        await applyWalkRollup(job, report);
        changed = true;
      }
    }
    if (changed) {
      await DB.saveReport(report);
      if (currentJobId === jobId) currentReport = report;
    }
    return true;
  }

  // Puts the finalised report PDF in the same private bucket the photographs
  // go to, at a path the client-portal function knows how to sign.
  //
  // One file per job, overwritten. An amended report replaces the copy the
  // portal serves, which is the right answer: a client following their link
  // should see the document as it stands, not the version that happened to
  // be current the day the link was made.
  async function uploadReportPdf(jobId, opts) {
    if (!jobId || !window.Media || !window.supabaseClient) return null;
    // v218 (B18): not from a subcontractor's phone. Their signed report is
    // not the client's copy until the business has checked it: the business
    // puts it there when it marks the report reviewed or sends it.
    if (isSubUser()) return null;
    const job = await DB.getJob(jobId);
    const report = await DB.getReport(jobId);
    if (!job || !report || !report.finalizedAt) return null;
    // v226 (CODEB-2, bug hunt on v225): never a copy with photos left out.
    // One made before a synced photo had come down replaced the client's
    // copy without it, and noted as made it was never made again. It is
    // kept as due instead, and made after a later sync brings the photo.
    if (photosNotHere(job, report).length) { markPortalDue(jobId, true); return null; }
    portalUploading.add(jobId);
    try {
      // v234: the frozen copy of this same version, when this device still
      // holds it, is the client's copy too (one drawing, the same file).
      let blob = null;
      if (window.KeptCopies) {
        await window.KeptCopies.idle(jobId);
        blob = await window.KeptCopies.blobFor(jobId, report);
      }
      if (!blob) blob = await generateReportPdfBlob(job, report, opts);
      if (!blob) return null;
      const path = await window.Media.uploadBlob(`${jobId}/report/report.pdf`, blob);
      if (path) notePortalCopy(jobId, portalPdfSig(report));
      return path;
    } finally {
      portalUploading.delete(jobId);
    }
  }

  // ---------- v225: the portal copy follows the report ----------
  // Before, the copy on the client portal was made when the report was
  // signed (and when a subcontractor's was checked), and never again: a
  // report the office amended afterwards, and emailed, still showed the
  // client the old version on their link. Now a save of a signed report on
  // this device (DB.saveReport says so with 'scope:report-saved') is
  // followed, a few seconds after the last one, by a fresh copy, when what
  // the PDF shows has changed since this device last put one there: its
  // answers, photos, signing and printed amendments. Sending the report
  // does the same at once.
  //   - Made quietly: drawn on an invisible, click-through sheet, so it never
  //     covers what anyone is doing (Common.pdfSheet quiet).
  //   - Never with photos missing: a copy without them would replace the
  //     client's complete one. It waits until they are on this device.
  //   - Not from a phone the server will refuse: since migration 070 only
  //     the office replaces the copy of a report that is kept (sent, or
  //     signed a day ago). A technician's change to a kept report reaches
  //     the office by sync, and the office device makes the copy then.
  //   - Remembered: a copy still due (no signal, photos still coming, the
  //     app closed) is kept on this device and made at the next sync.
  const PORTAL_PDF_KEY = 'scope-portal-pdf-v1';
  const PORTAL_DUE_KEY = 'scope-portal-due-v1';
  // Jobs whose copy is being made now (a slow phone takes seconds): a
  // check that comes meanwhile waits for it, then compares again.
  const portalUploading = new Set();
  const PORTAL_PDF_WAIT_MS = 8000;
  const DAY_MS = 86400000;
  function sigHash(text) {
    let h = 5381;
    for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
    return `${text.length}:${h.toString(36)}`;
  }
  // What the client's PDF shows that can change after signing.
  function portalPdfSig(report) {
    const r = report || {};
    const sections = JSON.stringify(r.sections || {}, (k, v) => (k === 'blob' ? undefined : v));
    const amendments = (Array.isArray(r.auditLog) ? r.auditLog : [])
      .filter((e) => e && e.afterFinalize && e.event === 'field-changed')
      .map((e) => `${e.at}|${e.fieldId || ''}`).join(',');
    return sigHash(`${r.finalizedAt || ''}|${r.documentType || ''}|${sections}|${amendments}`);
  }
  function readMap(key) {
    try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { return {}; }
  }
  function writeMap(key, all) {
    // Only the last 500 jobs: one short line each.
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete all[k];
    try { localStorage.setItem(key, JSON.stringify(all)); } catch (e) { /* asked again at the next save */ }
  }
  function portalCopies() { return readMap(PORTAL_PDF_KEY); }
  function notePortalCopy(jobId, sig) {
    const all = portalCopies();
    all[jobId] = sig;
    writeMap(PORTAL_PDF_KEY, all);
  }
  function markPortalDue(jobId, due) {
    const all = readMap(PORTAL_DUE_KEY);
    if (due) all[jobId] = Date.now(); else delete all[jobId];
    writeMap(PORTAL_DUE_KEY, all);
  }
  // The server's rule (migration 050 report_is_kept_row): signed, and sent
  // or signed a day ago.
  function reportKept(report, now) {
    return !!(report && report.finalizedAt && (report.emailedAt || (now - report.finalizedAt) >= DAY_MS));
  }
  // Pure, so the suite reads the decision: 'make' a fresh copy of this
  // report for the client's page now, 'wait' and try again later, or
  // 'none' (nothing to do from this device).
  function portalCopyDecision({ report, subPhone, subsJob, reviewed, lastSig, admin, now, photosMissing, online }) {
    if (subPhone || !report || !report.finalizedAt) return 'none';
    // A subcontractor's report is the client's copy once the business has
    // checked it (v218, B18), or signed it itself; not before.
    if (subsJob && !reviewed) return 'none';
    if (portalPdfSig(report) === (lastSig || '')) return 'none';
    if (!admin && reportKept(report, now || Date.now())) return 'none';
    if (photosMissing) return 'wait';
    if (online === false) return 'wait';
    return 'make';
  }
  async function refreshPortalCopy(jobId) {
    if (!jobId || !window.Media || !window.supabaseClient) return null;
    if (portalUploading.has(jobId)) { portalCopySoon(jobId); return null; }
    const [job, report] = await Promise.all([DB.getJob(jobId), DB.getReport(jobId)]);
    if (!job || !report) { markPortalDue(jobId, false); return null; }
    const S = window.Subcontractor;
    const subsJob = jobIsSubcontractors(job);
    const reviewed = !subsJob || !!(S && ((S.reviewState && S.reviewState(report).state === 'reviewed')
      || (S.signedByHost && S.signedByHost(report, job.assignedTo))));
    const admin = !window.Sync || typeof window.Sync.isAdmin !== 'function' || window.Sync.isAdmin();
    const decision = portalCopyDecision({
      report, subPhone: isSubUser(), subsJob, reviewed, lastSig: portalCopies()[jobId], admin,
      now: Date.now(), photosMissing: photosNotHere(job, report).length > 0, online: navigator.onLine,
    });
    if (decision !== 'make') { markPortalDue(jobId, decision === 'wait'); return null; }
    markPortalDue(jobId, true);
    const path = await uploadReportPdf(jobId, { quiet: true });
    if (!path) return null;
    markPortalDue(jobId, false);
    // The client's SharePoint folder reads that same file (sharepoint.js).
    if (window.SharePoint && window.SharePoint.copyJobQuietly) window.SharePoint.copyJobQuietly(jobId);
    return path;
  }
  const portalTimers = new Map();
  function portalCopySoon(jobId) {
    if (!jobId) return;
    markPortalDue(jobId, true);
    clearTimeout(portalTimers.get(jobId));
    portalTimers.set(jobId, setTimeout(() => {
      portalTimers.delete(jobId);
      refreshPortalCopy(jobId).catch((err) => console.warn('[report] could not refresh the portal copy:', err.message || err));
    }, PORTAL_PDF_WAIT_MS));
  }
  window.addEventListener('scope:report-saved', (e) => {
    const d = (e && e.detail) || {};
    if (d.finalized) portalCopySoon(d.jobId);
  });
  // A signed report changed on another device and brought here by sync
  // (sync.js says so with 'scope:report-pulled', only on an office device):
  // a technician cannot replace the copy of a kept report, so the office does.
  window.addEventListener('scope:report-pulled', (e) => {
    const d = (e && e.detail) || {};
    if (d.before && d.after && d.after.finalizedAt && portalPdfSig(d.before) !== portalPdfSig(d.after)) portalCopySoon(d.after.jobId);
  });
  // Copies still due, tried again after each sync (photos may have come
  // down, signal may be back) and when signal returns.
  let portalDueRunning = false;
  async function runPortalDue() {
    if (portalDueRunning || window.IS_TEST || window.IS_DEMO) return;
    portalDueRunning = true;
    try {
      for (const jobId of Object.keys(readMap(PORTAL_DUE_KEY))) {
        if (portalTimers.has(jobId)) continue;
        await refreshPortalCopy(jobId).catch((err) => console.warn('[report] could not refresh the portal copy:', err.message || err));
      }
    } finally {
      portalDueRunning = false;
    }
  }
  if (window.Sync && typeof window.Sync.onStatusChange === 'function') {
    window.Sync.onStatusChange((status) => { if (status && status.state === 'synced') runPortalDue(); });
  }
  window.addEventListener('online', () => { setTimeout(runPortalDue, 5000); });

  // Matches untagged captures to a frameNotes time range (relative seconds
  // into the inspection recording) and persists a suggestedZone onto the
  // capture — a suggestion only, never writing over an existing zone tag
  // and never applied as the real zone until the technician taps to accept
  // it (see the gallery badge / detail-modal affordance in app.js).
  async function applySuggestedZones(jobId, frameNotes) {
    if (!frameNotes || !frameNotes.length) return;
    const job = await DB.getJob(jobId);
    if (!job || !job.inspectionStartedAt) return;

    const captures = await DB.getCaptures(jobId);
    for (const capture of captures) {
      if (capture.zone) continue; // already tagged, real or accepted-suggestion — leave it alone
      const elapsedSeconds = (capture.createdAt - job.inspectionStartedAt) / 1000;
      const match = frameNotes.find((n) => elapsedSeconds >= n.startSeconds && elapsedSeconds <= n.endSeconds);
      if (match && match.zone && capture.suggestedZone !== match.zone) {
        await DB.updateCapture(capture.id, { suggestedZone: match.zone });
      }
    }
  }

  // ---------- AI Draft ----------
  function updateAiDraftButton() {
    // No AI on this device (the demo, or a business with no server): the
    // whole card goes, rather than a dead button on every report (v172).
    const aiCard = aiDraftBtn.closest('.ai-draft-card');
    if (aiCard) aiCard.classList.toggle('hidden', !window.AI);
    if (!window.AI) {
      aiDraftBtn.disabled = true;
      return;
    }
    aiDraftBtn.disabled = aiDraftInProgress;
    if (aiDraftInProgress) { aiDraftBtn.textContent = aiDraftProgressText || '🤖 Reading your photos…'; return; }
    aiDraftBtn.textContent = currentReport && currentReport.aiDraft
      ? '🤖 Read my photos again'
      : '🤖 Read my photos and fill the report';
  }

  // Every photograph attached to a section, gathered for the one analysis
  // run the technician asks for.
  //
  // This used to happen on its own: adding a photo to a Findings or
  // Conducive Conditions field fired an AI call immediately. That was wrong
  // on a real job. It spends data on a phone with one bar, it analyses a
  // section that is half photographed and draws conclusions from an
  // incomplete picture, and it does all of it while somebody is still
  // kneeling in a subfloor taking the next shot. Photographs are now taken
  // first and read once, when the button is pressed.
  function sectionPhotoFieldsWithPhotos() {
    const out = [];
    if (!currentReport || !currentReport.sections) return out;
    for (const section of currentSchema()) {
      const values = currentReport.sections[section.id];
      if (!values) continue;
      for (const field of section.fields) {
        if (field.type !== 'photos' || !field.triggersAiFill) continue;
        const photos = values[field.id];
        if (Array.isArray(photos) && photos.some((p) => p && p.blob)) {
          out.push({ sectionId: section.id, fieldId: field.id, photos: photos.filter((p) => p && p.blob) });
        }
      }
    }
    return out;
  }

  aiDraftBtn.addEventListener('click', async () => {
    if (!window.AI || aiDraftInProgress) return;
    // Reads the job's photographs. It used to look for a recorded video and
    // refuse if there wasn't one, which stopped making sense the moment the
    // app became camera-and-photos only — and photographs were always the
    // better input anyway: considered, framed shots with a zone attached,
    // rather than motion-blurred stills pulled out of a walkthrough.
    const captures = (await DB.getCaptures(currentJobId)).filter((c) => c.photoBlob);
    const sectionPhotos = sectionPhotoFieldsWithPhotos();

    if (!captures.length && !sectionPhotos.length) {
      toast('No photos on this job yet — take some first, then press this.');
      return;
    }

    // Said plainly before anything is sent, because this is the moment
    // photographs of the inside of somebody's house leave the phone, and it
    // should be a decision rather than a side effect of taking them.
    const total = captures.length + sectionPhotos.reduce((n, f) => n + f.photos.length, 0);
    const ok = await askConfirm(
      `${total} photo${total === 1 ? '' : 's'} will be sent to the AI to draft this report. `
      + 'It suggests answers for you to accept or reject — it never fills the report on its own.',
      { title: 'Read these photos?', okLabel: 'Go ahead' }
    );
    if (!ok) return;

    aiDraftInProgress = true;
    let done = 0;
    const steps = (captures.length ? 1 : 0) + sectionPhotos.length;
    const step = (what) => {
      done++;
      aiDraftProgressText = `🤖 ${what} (${done} of ${steps})…`;
      updateAiDraftButton();
    };

    aiDraftProgressText = '🤖 Reading your photos…';
    updateAiDraftButton();
    let failures = 0;
    try {
      if (captures.length) {
        step('Reading the inspection photos');
        const result = await window.AI.analyzeInspectionPhotos(captures, currentJob && currentJob.jobType);
        await ReportUI.applyAiDraft(currentJobId, result);
      }

      // Each section's own photographs, one call per section. One failing
      // must not lose the ones that worked — a technician who waited for
      // this should not be told to start again because one section timed out.
      for (const fieldPhotos of sectionPhotos) {
        step('Reading section photos');
        try {
          const result = await window.AI.analyzeSectionPhotos(
            fieldPhotos.photos.map((p) => p.blob),
            fieldPhotos.sectionId,
            currentJob && currentJob.jobType
          );
          await applySectionPhotoAiResults(
            fieldPhotos.sectionId,
            (result.draftFields && result.draftFields[fieldPhotos.sectionId]) || {}
          );
        } catch (err) {
          failures++;
          console.warn('[ai draft] section photos failed:', fieldPhotos.sectionId, err.message || err);
        }
      }

      toast(failures
        ? `Draft ready, but ${failures} section${failures === 1 ? '' : 's'} could not be read — press again to retry those.`
        : 'Draft ready — suggested answers appear when you open each section, for you to accept or reject.');
    } catch (err) {
      console.error('[ai draft]', err);
      toast('Could not read the photos: ' + aiErrorText(err));
    } finally {
      aiDraftInProgress = false;
      aiDraftProgressText = '';
      updateAiDraftButton();
    }
  });

  // Hides every full-screen view rather than a hardcoded list. The list
  // version silently rotted: the scheduler and invoice screens were added
  // later and never got added here, so opening a report or the archive while
  // the scheduler was up left the scheduler on screen underneath.
  function hideAllAppViews() {
    if (window.hideAllAppViews) { window.hideAllAppViews(); return; }
    document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  }

  // What the AI has cost (v142), from the stamp on each drafting pass. Passes
  // from before v142 carry no cost and are left out rather than guessed at.
  function aiCostSummary(reports) {
    let cents100 = 0;
    let passes = 0;
    let reportsCosted = 0;
    for (const report of reports || []) {
      const runs = ((report && report.aiDraft && report.aiDraft.runs) || []).filter((r) => typeof r.costUsdCentsX100 === 'number');
      if (!runs.length) continue;
      reportsCosted += 1;
      passes += runs.length;
      for (const r of runs) cents100 += r.costUsdCentsX100;
    }
    const usd = (c100) => `US$${(c100 / 10000).toFixed(2)}`;
    return {
      passes,
      reports: reportsCosted,
      totalUsd: usd(cents100),
      perReportUsd: reportsCosted ? usd(cents100 / reportsCosted) : null,
      totalCentsX100: cents100,
    };
  }

  // Stays hidden until the AI has actually been used, so a business that
  // never turns it on is not shown an empty statistic about it — and so the
  // number, when it appears, is always about real work.
  function renderAiAccuracy(reports) {
    if (!aiAccuracyEl) return;
    const summary = aiAccuracySummary(reports);
    const cost = aiCostSummary(reports);
    const costLine = cost.reports
      ? `<span class="ai-cost">AI cost: about ${escapeHtml(cost.perReportUsd)} a report (${escapeHtml(cost.totalUsd)} over ${cost.reports} report${cost.reports === 1 ? '' : 's'}), report drafting only.</span>`
      : '';
    if (!summary.total) {
      if (costLine) { aiAccuracyEl.innerHTML = costLine; aiAccuracyEl.classList.remove('hidden'); } else aiAccuracyEl.classList.add('hidden');
      return;
    }
    const reportWord = summary.reportsWithAi === 1 ? 'report' : 'reports';
    const head = `AI suggestions: ${summary.kept} of ${summary.total} kept as written (${summary.keptPercent}%) `
      + `across ${summary.reportsWithAi} ${reportWord}. `
      + `${summary.corrected} needed correcting.`;
    // Worst first, so the section to be careful with is the one read first.
    const sections = Object.entries(summary.bySection).filter(([, s]) => s.total > 0)
      .sort(([, a], [, b]) => (a.enough === b.enough ? (a.keptPercent - b.keptPercent) : (a.enough ? -1 : 1)));
    const rows = sections.map(([id, s]) => {
      const figure = s.enough
        ? `${s.kept} of ${s.total} kept (${s.keptPercent}%)`
        : `${s.total} so far, not enough to judge yet`;
      return `<li class="${s.weak ? 'ai-weak' : ''}"><span class="ai-sec">${escapeHtml(sectionTitleFor(id))}</span>`
        + `<span class="ai-fig">${escapeHtml(figure)}${s.weak ? ' · check these closely' : ''}</span></li>`;
    }).join('');
    const versions = Object.keys(summary.versions || {}).filter((v) => !/before v123/.test(v));
    aiAccuracyEl.innerHTML = `<span class="ai-head">${escapeHtml(head)}</span>`
      + (rows ? `<ul class="ai-sections">${rows}</ul>` : '')
      + (versions.length ? `<span class="ai-versions">Measured on: ${escapeHtml(versions.join('; '))}</span>` : '')
      + costLine;
    aiAccuracyEl.classList.remove('hidden');
  }

  // ---------- Saved Reports archive ----------
  async function renderArchiveList() {
    const reports = await DB.getAllReports();
    archiveList.innerHTML = '';
    archiveEmpty.classList.toggle('hidden', reports.length > 0);
    renderAiAccuracy(reports);
    // One tap hands over every job, report and invoice in the business, so
    // it is admin-only (migration 016). Demo and test mode have no session
    // and nothing real to hand over, so they keep it.
    if (exportDataBtn) {
      const isAdmin = window.IS_DEMO
        || !window.Sync || typeof window.Sync.isAdmin !== 'function'
        || window.Sync.isAdmin();
      exportDataBtn.classList.toggle('hidden', !isAdmin);
      const blurb = exportDataBtn.nextElementSibling;
      if (blurb) blurb.classList.toggle('hidden', !isAdmin);
    }

    for (const report of reports) {
      const job = await DB.getJob(report.jobId);
      const clientDetails = report.sections && report.sections.clientDetails ? report.sections.clientDetails : {};
      const clientName = (job && job.name) || clientDetails.clientName || 'Unknown client';
      const address = (job && job.address) || clientDetails.propertyAddress || '';
      const finalized = !!report.finalizedAt;
      const dateLabel = fmtDate(finalized ? report.finalizedAt : report.updatedAt);

      const li = document.createElement('li');
      li.className = 'report-section-item archive-item';
      li.innerHTML = `
        <span class="section-icon" style="background:${finalized ? '#1f7a4d' : '#8a7a2a'}">${finalized ? '✓' : '✎'}</span>
        <span class="section-info">
          <span class="section-name">${escapeHtml(clientName)}</span>
          <span class="archive-meta">${escapeHtml(address ? address + ' · ' : '')}${finalized ? 'Submitted' : 'Draft'} ${escapeHtml(dateLabel)}</span>
        </span>
        <span class="section-status archive-chevron">›</span>
      `;
      li.addEventListener('click', () => ReportUI.openReview(report.jobId));
      archiveList.appendChild(li);
    }
  }

  archiveBackBtn.addEventListener('click', () => {
    hide(viewArchive);
    if (window.showJobListView) window.showJobListView();
    else show(document.getElementById('view-joblist'));
  });

  // A file the business holds itself, so a Supabase-side incident is not the
  // only copy of a client's jobs, reports and invoices. Browser download
  // rather than anything server-side — this has to work even if the cloud
  // that would otherwise host a backup is exactly what's unavailable.
  if (exportDataBtn) {
    exportDataBtn.addEventListener('click', async () => {
      const originalLabel = exportDataBtn.textContent;
      exportDataBtn.disabled = true;
      exportDataBtn.textContent = 'Preparing export…';
      try {
        // The export, its delivery (the share sheet on an iPhone, a download
        // elsewhere) and the "last backup" record all live in backup.js.
        const result = await window.Backup.exportNow();
        if (result.cancelled) {
          // Said plainly: closing the share sheet without choosing anywhere is
          // not a backup, and a toast saying "Exported" here would be a lie.
          toast('Not saved: the share sheet was closed, so no backup was made.');
        } else {
          const c = result.data.counts;
          toast(`Backed up ${c.jobs} jobs, ${c.reports} reports, ${c.invoices} invoices, ${c.clients} clients.`);
        }
      } catch (err) {
        if (window.ErrorLog) window.ErrorLog.note(err, 'backup export');
        toast('Could not prepare the export — try again. ' + (err && err.message ? err.message : ''));
      } finally {
        exportDataBtn.disabled = false;
        exportDataBtn.textContent = originalLabel;
      }
    });
  }

  // ---------- Audit trail + schema version UI ----------
  // Every element used here can be absent on a device pairing this script with
  // a stale cached index.html, so each function bails rather than throwing.

  function fmtAuditTime(ts) {
    const d = new Date(ts);
    const { pad2: pad } = window.Common;
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function auditEntryLine(entry) {
    const who = entry.userEmail ? escapeHtml(entry.userEmail) : 'unknown user';
    const when = fmtAuditTime(entry.at);
    if (entry.event === 'created') return `<strong>Report created</strong> — ${when} by ${who}`;
    if (entry.event === 'finalized') return `<strong>Report finalized</strong> — ${when} by ${who}`;
    if (entry.event === 'signed-off') return `<strong>Technician sign-off ticked</strong> — ${when} by ${who}: "${escapeHtml(entry.statement || '')}"`;
    // A subcontractor's report (v166): sent back by the business, or checked.
    if (entry.event === 'returned') {
      return `<strong>Sent back to the subcontractor</strong> — ${when} by ${who}`
        + (entry.note ? `<br><span class="audit-reason">Reason: ${escapeHtml(entry.note)}</span>` : '');
    }
    if (entry.event === 'reviewed') return `<strong>Reviewed by the business</strong> — ${when} by ${who}`;
    // v234: a frozen copy of the report kept (kept-copies.js). Not an
    // amendment: the report itself did not change.
    if (entry.event === 'copy-kept' && window.KeptCopies) {
      const K = window.KeptCopies;
      return `<strong>${escapeHtml(K.label(entry))} kept</strong> — ${escapeHtml(K.whenWords(entry))}<br>`
        // v234 review (R3-3): only what is true wherever it is now. Uploaded,
        // nobody using Scope can change or delete it; until then it is on
        // the device that made it (keptExtra says so on that device).
        + `<span class="audit-meta">Kept by ${who}, ${when}. A PDF of the report exactly as it was then. Once it has uploaded, nobody using Scope can change or delete it.</span>`;
    }
    if (entry.event === 'emailed-copy' && window.KeptCopies) {
      const K = window.KeptCopies;
      const from = entry.version
        ? `The PDF emailed was drawn from the report as kept in ${escapeHtml(K.label(entry))}${entry.sameFile ? ' and is that same file' : ', drawn again for the email, so it is not the same file'}.`
        : 'The PDF emailed was drawn from the report as it stood then. No kept copy matches it.';
      return `<strong>Report emailed</strong> — ${when} by ${who}<br>`
        + `<span class="audit-meta">${from} Its SHA-256: <span class="kept-sha">${escapeHtml(String(entry.sha256 || ''))}</span></span>`;
    }
    // v223: a photo taken before signing whose upload had failed, sent later
    // by sync. Not an amendment: only the cloud copy of the picture is new.
    if (entry.event === 'photo-backed-up') {
      const n = Number(entry.count) || 1;
      return `<strong>${n === 1 ? 'Photo' : `${n} photos`} backed up after signing</strong> — ${when}, from the phone of ${who}<br>`
        + `<span class="audit-meta">Taken before the report was signed. The upload had failed on weak signal; only the uploaded copy is new.</span>`;
    }
    // v212: a certificate's fill points or station register, brought to a
    // service record (descriptions only), and the register a bait
    // certificate started, or left alone, when it was signed.
    if (entry.event === 'carried-forward' && (entry.sectionId === 'reticRefill' || entry.sectionId === 'stations')) {
      const of = carriedDate(entry.basis);
      const fromWhat = entry.kind === 'refill' ? 'the last refill record' : 'the certificate of installation';
      const head = entry.sectionId === 'reticRefill' ? 'Fill points carried forward' : 'Station register carried forward';
      const meta = entry.sectionId === 'reticRefill'
        ? 'Where each fill point is and the litres it needs only. This visit\'s figures start blank.'
        : 'Station numbers and kinds only. Every result starts blank.';
      return `<strong>${head}</strong> from ${fromWhat}${of ? ` of ${escapeHtml(of)}` : ''}<br>`
        + `<span class="audit-change">${escapeHtml(entry.to || '')}</span><br>`
        + `<span class="audit-meta">${when}. ${meta}</span>`;
    }
    if (entry.event === 'register-started' || entry.event === 'register-left') {
      return `<strong>${entry.event === 'register-started' ? 'Station register started' : 'Station register left as it was'}</strong><br>`
        + `<span class="audit-change">${escapeHtml(entry.to || '')}</span><br>`
        + `<span class="audit-meta">${when}, ${entry.afterFinalize ? 'when the counts were changed' : 'when the certificate was signed'}</span>`;
    }
    // v212 review: the counts corrected on a signed certificate.
    if (entry.event === 'register-rebuilt') {
      return '<strong>Station register updated to the new counts</strong><br>'
        + `<span class="audit-change">${escapeHtml(entry.to || '')}</span><br>`
        + `<span class="audit-meta">${when}, before any monitoring visit had used it</span>`;
    }
    // v171: the description of the property, brought from the last inspection.
    if (entry.event === 'carried-forward') {
      const of = carriedDate(entry.basis);
      const plan = entry.sectionId === 'basis';
      const sketch = entry.sectionId === 'siteSketch';
      // v207 (group C): the plan's proposal, filled from what the inspection proposed.
      const proposal = PLAN_SECTION_NAMES[entry.sectionId];
      const head = plan ? 'Basis of the plan filled' : (proposal ? `${proposal} filled` : (sketch ? 'Started from last visit\'s sketch' : 'Property details carried forward'));
      const meta = plan ? 'The findings of that signed report, restated.'
        : (proposal ? 'What that signed report proposed, to be read before signing.'
          : (sketch ? 'Taken by a tap on the sketch pad, with that visit\'s markers, to be drawn over.' : 'Descriptions only: no finding is carried.'));
      return `<strong>${head}</strong>${of ? ` from the inspection of ${escapeHtml(of)}` : ''}<br>`
        + `<span class="audit-change">${escapeHtml(entry.to || '')}</span><br>`
        + `<span class="audit-meta">${when}. ${meta}</span>`;
    }
    // v229: an answer Check and sign said disagreed, kept by the technician.
    if (entry.event === 'answer-kept') {
      return '<strong>Kept as it is on Check and sign</strong><br>'
        + `<span class="audit-change">${escapeHtml(entry.note || '')}</span><br>`
        + `<span class="audit-meta">${when} by ${who}</span>`;
    }
    if (entry.event === 'carried-checked') {
      return `<strong>${entry.sectionId === 'basis' ? 'Basis of the plan read and confirmed' : 'Carried-forward property details checked'}</strong> — ${when} by ${who}`;
    }
    // v218 (B12): answers of the inspection the plan's questions could not take.
    if (entry.event === 'not-carried') {
      const of = carriedDate(entry.basis);
      return `<strong>Not brought across to the plan</strong>${of ? ` from the inspection of ${escapeHtml(of)}` : ''}<br>`
        + `<span class="audit-change">${escapeHtml(entry.to || '')}</span><br>`
        + `<span class="audit-meta">${when}. The plan's questions do not offer these; add them if they still apply.</span>`;
    }
    if (entry.event === 'ai-draft-prepared') {
      return `<strong>AI suggestions prepared</strong><br>`
        + `<span class="audit-change">${escapeHtml(entry.to || '')}</span><br>`
        + `<span class="audit-meta">${when} by ${who}. Nothing changes until a person accepts it.</span>`;
    }
    if (entry.event === 'client-agreement-applied' || entry.event === 'client-acceptance-applied') {
      const what = entry.event === 'client-agreement-applied' ? 'Inspection agreement signed by the client' : 'Quote accepted by the client';
      return `<strong>${what}</strong><br>`
        + `<span class="audit-change">${escapeHtml(entry.to || '')}</span><br>`
        + `<span class="audit-meta">filed ${when} by ${who}</span>`;
    }
    // v218 review (P1): a starting answer nobody chose, taken off an older draft.
    if (entry.event === 'asked-again') {
      const where = entry.sectionTitle ? escapeHtml(entry.sectionTitle) : escapeHtml(entry.sectionId || '');
      return `<strong>${escapeHtml(entry.label || entry.fieldId || 'Question')}</strong> `
        + `<span class="audit-where">(${where})</span><br>`
        + `<span class="audit-change">Starting answer "${escapeHtml(entry.from)}" taken off. Nobody chose it, so it is asked.</span><br>`
        + `<span class="audit-meta">${when}</span>`;
    }
    if (entry.event === 'field-changed') {
      const where = entry.sectionTitle ? escapeHtml(entry.sectionTitle) : escapeHtml(entry.sectionId || '');
      // v218 (B19): the client's email is blanked for a subcontractor, so
      // the line says that rather than "→" between two blanks.
      const hidden = entry.fieldId === 'clientEmail' && isSubUser();
      return `<strong>${escapeHtml(entry.label || entry.fieldId || 'Field')}</strong> `
        + `<span class="audit-where">(${where})</span><br>`
        + (hidden
          ? '<span class="audit-change">Changed. The client’s email is not shown to subcontractors.</span><br>'
          : `<span class="audit-change">${escapeHtml(entry.from)} → ${escapeHtml(entry.to)}</span><br>`)
        + `<span class="audit-meta">${when} by ${who}</span>`
        + (entry.reason ? `<br><span class="audit-reason">Reason: ${escapeHtml(entry.reason)}</span>` : '');
    }
    return `<strong>${escapeHtml(entry.event || 'event')}</strong> — ${when} by ${who}`;
  }

  function renderAuditTrail() {
    if (!auditCard || !auditBody) return;
    const log = (currentReport && currentReport.auditLog) || [];
    if (!log.length) { auditCard.classList.add('hidden'); return; }
    auditCard.classList.remove('hidden');

    const amendments = log.filter((e) => e.afterFinalize).length;
    if (auditToggleBtn) {
      const events = `${log.length} event${log.length === 1 ? '' : 's'}`;
      auditToggleBtn.textContent = amendments
        ? `🕓 History — ${events}, ${amendments} after signing`
        : `🕓 History — ${events}`;
    }

    // Newest first: when something is disputed, the most recent change is
    // almost always the one being asked about.
    // v234: each kept copy can be opened by the owner; one still on this
    // device says so. A signed report with none says that plainly.
    const K = window.KeptCopies;
    const owner = !!(K && K.mayOpen());
    // v234 review (R2-2): why there is no copy, only the reason that is true.
    const noneWords = (code) => (code === 'before'
      ? 'No copy of this report as signed is kept. Scope keeps one for each report signed from December 2026 (Scope v234) on. Every change since signing is listed below.'
      : code === 'sub'
        ? 'No copy of this report is kept yet. A subcontractor\'s report is kept when you mark it reviewed or send it to the client. Every change since signing is listed below.'
        : 'No copy of this report as signed has reached this device yet. It is made on the device the report was signed on and uploads when that device has signal; a report signed on a version of Scope older than v234 has none. Every change since signing is listed below.');
    const keptExtra = (entry) => {
      if (!K || entry.event !== 'copy-kept') return '';
      const sha = escapeHtml(String(entry.sha256 || ''));
      // v234 review (SEC-3): its name in the cloud is held by a different
      // file. v234 review (R3-7): the button saves the file (Downloads, or
      // the share sheet on an iPhone), so it says Save, not Open.
      return (K.isWaiting(entry.sha256) ? '<br><span class="audit-meta kept-waiting">On this device, waiting to upload.</span>' : '')
        + (K.isConflict && K.isConflict(entry.sha256) ? '<br><span class="audit-meta kept-waiting kept-conflict">On this device only: a different file with the same name is already online, so it was not uploaded. Keep this device until the owner has saved a copy.</span>' : '')
        + (owner ? `<br><button type="button" class="btn btn-outline kept-copy-open" data-kept-open="${sha}">Save ${escapeHtml(K.label(entry))}</button>` : '');
    };
    const rows = [...log].sort((a, b) => b.at - a.at).map((entry) => (
      `<li class="audit-entry${entry.afterFinalize ? ' audit-amendment' : ''}${entry.event === 'copy-kept' ? ' audit-kept' : ''}">`
      + (entry.afterFinalize ? '<span class="audit-flag">CHANGED AFTER SIGNING</span>' : '')
      + auditEntryLine(entry)
      + keptExtra(entry)
      + '</li>'
    )).join('');
    let none = '';
    if (K && currentReport.finalizedAt && !log.some((e) => e && e.event === 'copy-kept')) {
      const st = K.statusFor(currentReport.jobId);
      none = `<p class="kept-none" id="kept-none">${st === 'drawing'
        ? 'Keeping a copy of the report as signed. It takes a few seconds.'
        : st === 'due'
          ? 'A copy of the report as signed will be kept once all its photos are on this device (after the next sync).'
          : noneWords(K.noneReason(currentReport, currentJob))}</p>`;
    }

    auditBody.innerHTML = `${none}<ul class="audit-list">${rows}</ul>`;
  }

  if (auditToggleBtn && auditBody) {
    auditToggleBtn.addEventListener('click', () => {
      auditBody.classList.toggle('hidden');
    });
    // v234: Open a kept copy (the owner). One at a time (KeptCopies.open).
    auditBody.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-kept-open]') : null;
      if (!btn || !currentReport || !window.KeptCopies) return;
      window.KeptCopies.open(currentReport.jobId, btn.getAttribute('data-kept-open'));
    });
  }
  // v234: a copy kept a moment after signing (or a change) goes onto the
  // report this screen holds too, so a save from here never drops its line.
  window.addEventListener('scope:copy-kept', (e) => {
    const d = (e && e.detail) || {};
    if (!d.entry || !currentReport || currentReport.jobId !== d.jobId) return;
    if (!Array.isArray(currentReport.auditLog)) currentReport.auditLog = [];
    if (!currentReport.auditLog.some((x) => x && x.event === 'copy-kept' && x.sha256 === d.entry.sha256)) {
      currentReport.auditLog.push(d.entry);
      currentReport.auditLog.sort((a, b) => (Number(a && a.at) || 0) - (Number(b && b.at) || 0));
    }
    renderAuditTrail();
  });
  window.addEventListener('scope:kept-copies-changed', () => { if (currentReport && currentReport.finalizedAt) renderAuditTrail(); });

  // "Did they actually receive it?" — the row stays hidden until the report
  // has actually been emailed once (emailProviderId set in emailReport
  // above); status is only ever refreshed when the technician taps Check
  // status, not automatically, matching check-email-status's pull-not-push
  // design (see that function's own header for why).
  const EMAIL_STATUS_LABELS = {
    sent: 'Sent',
    delivered: 'Delivered ✓',
    opened: 'Opened by client',
    clicked: 'Opened by client',
    bounced: '⚠ Bounced — check the address',
    complained: '⚠ Marked as spam',
    delivery_delayed: 'Delayed — retrying',
    unknown: 'Status unavailable',
  };

  function renderEmailStatus() {
    if (!emailStatusRow || !currentReport) return;
    if (!currentReport.emailProviderId) { emailStatusRow.classList.add('hidden'); return; }
    emailStatusRow.classList.remove('hidden');
    const when = currentReport.emailedAt ? fmtAuditTime(currentReport.emailedAt) : '';
    // v212 review: with more than one address the headline is the client's
    // and says so, with any problem an other address had (send-sheet.js).
    const label = window.SendSheet && window.SendSheet.statusHeadline
      ? window.SendSheet.statusHeadline(currentReport, EMAIL_STATUS_LABELS)
      : (EMAIL_STATUS_LABELS[currentReport.emailStatus] || (currentReport.emailStatus || 'Sent'));
    emailStatusText.textContent = `📧 ${label}${when ? ' · ' + when : ''}`;
    // v212: sent to more than the client, one line per address underneath
    // (send-sheet.js), while that list is about the latest send.
    if (window.SendSheet) window.SendSheet.drawSends(emailStatusRow, window.SendSheet.currentSends ? window.SendSheet.currentSends(currentReport) : currentReport.emailSends, EMAIL_STATUS_LABELS);
  }

  if (emailStatusCheckBtn) {
    emailStatusCheckBtn.addEventListener('click', async () => {
      if (!currentReport || !currentReport.emailProviderId) return;
      if (!window.EmailService || !window.EmailService.checkEmailStatus) {
        toast('Sign in and go online to check delivery status.');
        return;
      }
      // v226 (CODEB-1): the report asked about, held; the answer is written
      // onto a fresh copy of it, never onto a report opened meanwhile.
      const report = currentReport;
      const jobId = report.jobId;
      const providerId = report.emailProviderId;
      emailStatusCheckBtn.disabled = true;
      emailStatusCheckBtn.textContent = 'Checking…';
      try {
        // v212: every address it went to, when it went to more than one, and
        // that list is about the latest send (v212 review: otherwise the
        // client's own email below is checked, as before).
        const sends = window.SendSheet && window.SendSheet.currentSends ? window.SendSheet.currentSends(report) : [];
        if (sends.length > 1 && window.SendSheet) {
          const checked = await window.SendSheet.checkSends(sends, (id) => window.EmailService.checkEmailStatus(id));
          const mine = checked.find((s) => s.id === providerId);
          const stamped = await stampReport(jobId, (r) => {
            // Only while it is still about the same send.
            if (r.emailProviderId !== providerId) return;
            r.emailSends = checked;
            if (mine && mine.status) r.emailStatus = mine.status;
          });
          if (stamped && stamped.shown) renderEmailStatus();
          return;
        }
        const result = await window.EmailService.checkEmailStatus(providerId);
        const stamped = await stampReport(jobId, (r) => {
          if (r.emailProviderId !== providerId) return;
          r.emailStatus = result.status || r.emailStatus;
        });
        if (stamped && stamped.shown) renderEmailStatus();
      } catch (err) {
        if (window.ErrorLog) window.ErrorLog.note(err, 'report: email status check');
        toast('Could not check status: ' + aiErrorText(err));
      } finally {
        emailStatusCheckBtn.disabled = false;
        emailStatusCheckBtn.textContent = 'Check status';
      }
    });
  }

  function renderSchemaNotice() {
    if (!schemaMismatchNotice) return;
    const current = window.REPORT_SCHEMA_VERSION || null;
    const stamped = currentReport ? currentReport.schemaVersion : null;
    // Reports written before versioning existed have no stamp. That is not a
    // mismatch to shout about — it is simply unknown, and saying so would be
    // noise on every legacy report.
    // Nor is it a mismatch while the report is still being written (v169):
    // it is being finished against the questions on screen now, and is
    // stamped with them when it is signed (see the finalize handler). The
    // warning is for a signed document read under a later question set.
    // v212: nor when the change was to other documents only (a general pest
    // report is not warned about the certificate's new questions).
    const U = window.ReportSchemaUtils;
    const ownChanged = !U || !U.questionSetChangedFor
      || U.questionSetChangedFor(currentReport && currentReport.documentType, stamped, current, currentReport);
    if (stamped == null || current == null || stamped === current || !currentReport.finalizedAt || !ownChanged) {
      schemaMismatchNotice.classList.add('hidden');
      return;
    }
    schemaMismatchNotice.classList.remove('hidden');
    schemaMismatchNotice.innerHTML =
      `<strong>Question set has changed since this report was written.</strong>`
      + `<p class="empty-hint">This report was answered against version ${escapeHtml(String(stamped))}; `
      + `the app is now on version ${escapeHtml(String(current))}. Some questions may have been added, `
      + `renamed or removed since. Read the answers as they were recorded — do not assume a blank field `
      + `means the technician left it empty.</p>`;
  }

  // ---------- Site fields derived from the address ----------
  // Two questions in "About the Property Inspected" have answers that can be
  // worked out from where the property is, before anyone opens the section:
  // which way the frontage faces, and which way the land falls. Both are
  // tedious to judge on site and easy to get wrong from memory.
  //
  // The rule everywhere else in this app is that AI suggests and never
  // commits. These are treated differently on purpose: they are derived from
  // public survey data rather than inferred from imagery, so they are filled
  // in — but the fill is recorded in the audit trail as machine-derived, and
  // only ever lands on a field the technician has not answered. A value they
  // changed is never overwritten, on this visit or any later one.
  const DERIVED_SITE_FIELDS = ['facade', 'topography'];

  function isUnanswered(section, values, fieldId) {
    const current = values ? values[fieldId] : undefined;
    if (current === undefined || current === null || current === '') return true;
    // Still sitting on the schema default counts as unanswered — nobody has
    // made a decision about it yet.
    const field = (section.fields || []).find((f) => f.id === fieldId);
    return !!(field && field.default !== undefined && current === field.default);
  }

  async function autoPopulateSiteFields() {
    if (!(window.Geo && currentJob && currentReport)) return;
    const schema = currentSchema();
    const property = schema.find((s) => s.id === 'property');
    if (!property) return;

    const values = currentReport.sections.property || {};
    const wanted = DERIVED_SITE_FIELDS.filter((id) => isUnanswered(property, values, id));
    if (!wanted.length) return;
    // Which report this lookup is FOR. It takes seconds, and by the time it
    // answers a different report may be on screen (see below).
    const lookupJobId = currentReport.jobId;

    let coords;
    try {
      coords = await window.Geo.ensureJobCoords(currentJob);
    } catch (err) {
      console.warn('[report] could not resolve job coordinates:', err.message || err);
      return;
    }
    if (!coords) return;

    const [facade, topo] = await Promise.all([
      wanted.includes('facade')
        ? window.Geo.fetchFacadeOrientation(coords.lat, coords.lng).catch(() => null)
        : Promise.resolve(null),
      wanted.includes('topography')
        ? window.Geo.fetchSiteTopography(coords.lat, coords.lng).catch(() => null)
        : Promise.resolve(null),
    ]);

    const filled = [];
    if (facade && facade.facade && wanted.includes('facade')) {
      filled.push({
        fieldId: 'facade',
        value: facade.facade,
        label: 'The front facade of the dwelling faces',
        basis: facade.street
          ? `frontage to ${facade.street}, ${facade.metres}m away`
          : `nearest street ${facade.metres}m away`,
        confident: facade.confident,
      });
    }
    if (topo && topo.topography && wanted.includes('topography')) {
      filled.push({
        fieldId: 'topography',
        value: topo.topography,
        label: 'Site Topography',
        basis: `${Math.round(topo.drop)}m of fall across the surrounding 240m`,
        confident: topo.confident,
      });
    }
    if (!filled.length) return;

    // v171. Two things could go wrong while the lookups were out, and both
    // wrote wrong answers into a report without a word:
    //   - another report was opened: this house's facade went into THAT one;
    //   - this section was saved in the meantime: the answers just saved were
    //     put back to what they were when the lookup began.
    // So: still the same report, the section as it stands now, and only the
    // fields nobody has answered since.
    if (!currentReport || currentReport.jobId !== lookupJobId) return;
    const latest = currentReport.sections.property || {};
    const stillOpen = filled.filter((item) => isUnanswered(property, latest, item.fieldId));
    if (!stillOpen.length) return;
    filled.length = 0;
    filled.push(...stillOpen);

    currentReport.sections.property = { ...latest };
    for (const item of filled) {
      currentReport.sections.property[item.fieldId] = item.value;
      appendAudit(currentReport, {
        event: 'auto-filled',
        sectionId: 'property',
        sectionTitle: property.title,
        fieldId: item.fieldId,
        label: item.label,
        from: '(blank)',
        to: item.value,
        basis: item.basis,
        confident: !!item.confident,
      });
    }
    // Remember what was derived so the section editor can show its basis and
    // invite the technician to correct it.
    derivedSiteNotes = filled.reduce((acc, item) => {
      acc[item.fieldId] = item;
      return acc;
    }, derivedSiteNotes || {});

    await DB.saveReport(currentReport);
    renderSectionList();
    const names = filled.map((f) => f.label).join(' and ');
    toast(`Filled ${names} from the address — check before you sign.`);
  }

  // Picking a Job Category on Client Details prefills PPE (safety section)
  // and Application Equipment (treatment section) with what that kind of
  // job typically needs. Same rule as everywhere else in this app: it only
  // ever lands on a field nobody has answered yet, and it's a starting
  // point to correct, not a recorded fact — the technician still has to
  // open each section and confirm it against what they actually used.
  function applyJobCategoryPrefill(categoryLabel) {
    if (!(window.PEST_JOB_CATEGORIES && currentReport)) return;
    const cat = window.PEST_JOB_CATEGORIES.find((c) => c.label === categoryLabel);
    if (!cat) return;
    const schema = currentSchema();
    const safetySection = schema.find((s) => s.id === 'safety');
    const treatmentSection = schema.find((s) => s.id === 'treatmentDetails');
    if (!safetySection || !treatmentSection) return;

    const filled = [];
    if (isUnanswered(safetySection, currentReport.sections.safety || {}, 'ppeUsed')) {
      filled.push({ sectionId: 'safety', sectionTitle: safetySection.title, fieldId: 'ppeUsed', label: 'PPE worn', value: cat.ppe });
    }
    if (isUnanswered(treatmentSection, currentReport.sections.treatmentDetails || {}, 'equipmentUsed')) {
      filled.push({ sectionId: 'treatmentDetails', sectionTitle: treatmentSection.title, fieldId: 'equipmentUsed', label: 'Application equipment', value: cat.equipment });
    }
    if (!filled.length) return;

    for (const item of filled) {
      currentReport.sections[item.sectionId] = { ...(currentReport.sections[item.sectionId] || {}), [item.fieldId]: item.value };
      appendAudit(currentReport, {
        event: 'auto-filled',
        sectionId: item.sectionId,
        sectionTitle: item.sectionTitle,
        fieldId: item.fieldId,
        label: item.label,
        from: '(blank)',
        to: item.value.join(', '),
        basis: `Job Category: ${categoryLabel}`,
        confident: true,
      });
    }

    DB.saveReport(currentReport).catch((err) => console.warn('[report] job category prefill failed to save:', err.message || err));
    renderSectionList();
    const names = filled.map((f) => f.label).join(' and ');
    toast(`${names} pre-filled for ${categoryLabel} — check before you sign.`);
  }

  // ---------- Pre-flight check ----------
  // The last thing between a report and a client.
  //
  // Section ticks already show what is outstanding, but they show it on a
  // screen the technician has usually stopped looking at by the time they hit
  // Finalize. Every problem found in past reports — a missing cover photo, a
  // blank concentrate quantity, a temperature of 222 — was visible somewhere
  // if you went looking. Nobody goes looking at 4pm.
  //
  // So this collects everything outstanding into one screen, says why each
  // one matters in the technician's own terms rather than "field required",
  // and takes them straight to it. Compliance items are listed first because
  // those are the ones that cost money later.
  const COMPLIANCE_FIELDS = new Set([
    'windSpeed', 'windDirection', 'temperature', 'inspectionTime', 'applicationFinishTime',
    'products', 'ppeUsed', 'safeToCommence', 'reEntryPeriod', 'inspectorLicence',
    'inspectorSignature', 'clientSignature', 'agreementSignature',
  ]);

  const inNswBusiness = () => !(window.Org && window.Org.state) || window.Org.state() === 'NSW';
  const WHY_IT_MATTERS = {
    coverPhoto: 'The report cover prints a blank band without it.',
    // v256: the NSW Regulation is named only to a NSW business.
    get windSpeed() { return inNswBusiness() ? 'Required by the NSW Pesticides Regulation for outdoor spraying.' : 'Part of the pesticide record for outdoor spraying.'; },
    get windDirection() { return this.windSpeed; },
    temperature: 'Recorded with the pesticide application.',
    get inspectionTime() { return inNswBusiness() ? 'The NSW Pesticides Regulation requires both a start and a finish time.' : 'Part of the pesticide record: when you started and finished.'; },
    get applicationFinishTime() { return this.inspectionTime; },
    products: 'The pesticide-use record is incomplete without it.',
    ppeUsed: 'Part of the safety record for a chemical application.',
    clientPhone: 'Needed to reach the client about the follow-up.',
    inspectorLicence: 'A pest report without a licence number is not much of a document.',
  };

  // Business details that print on this document but are not filled in.
  //
  // These are `static` fields fed from the business record, so they are never
  // "required" in the schema sense and no validation error fires — the field
  // simply renders empty and the report goes out with a blank where the ABN
  // should be. The only person who notices is whoever receives it.
  //
  // Read off the document's OWN schema rather than a fixed list, so it flags
  // what actually appears on the thing being sent: the SWMS carries an ABN,
  // the inspection report carries an address, and neither should be warned
  // about a field it does not print.
  function missingBusinessDetails() {
    if (!window.Org || typeof window.Org.provider !== 'function') return [];
    const provider = window.Org.provider();
    const seen = new Set();
    const out = [];
    for (const section of visibleSchema(currentSchema(), currentReport)) {
      for (const field of section.fields) {
        if (!field.orgField || seen.has(field.orgField)) continue;
        seen.add(field.orgField);
        const value = String(provider[field.orgField] || '').trim();
        if (value) continue;
        out.push({
          sectionId: section.id,
          sectionTitle: 'Business details',
          fieldId: field.orgField,
          message: `${field.label} is blank, and it prints on this report`,
          why: 'Filled in once in Settings, then it appears on every document.',
          // Sending somebody to the Findings section to fix their own ABN
          // would be useless — this one opens the business record instead.
          opensBusinessDetails: true,
          compliance: true,
        });
      }
    }
    return out;
  }

  function preflightItems() {
    const schema = currentSchema();
    const utils = window.ReportSchemaUtils;
    if (!utils || !utils.reportValidationErrors) return [];
    const errors = utils.reportValidationErrors(visibleSchema(schema, currentReport), currentReport.sections || {});
    return errors
      .map((error) => ({
        ...error,
        compliance: COMPLIANCE_FIELDS.has(error.fieldId),
        why: WHY_IT_MATTERS[error.fieldId] || '',
      }))
      .concat(missingBusinessDetails())
      .sort((a, b) => (b.compliance ? 1 : 0) - (a.compliance ? 1 : 0));
  }

  function renderPreflight() {
    if (!preflightCard || !preflightBody) return [];
    // v173. What is missing from the report is the Finish step's list now:
    // the card at the top counts it and asks it. This card used to repeat
    // every one of those lines (2,300 pixels of them on a new report). It
    // keeps the one thing the Finish step cannot ask: details of the business
    // that print on this document and are blank, which are fixed in Settings.
    const finishStep = !!window.FinishStep;
    const items = finishStep ? preflightItems().filter((i) => i.opensBusinessDetails) : preflightItems();

    if (!items.length && finishStep) {
      preflightCard.classList.add('hidden');
      preflightCard.classList.remove('preflight-clear');
      preflightBody.innerHTML = '';
      return items;
    }
    if (!items.length) {
      preflightCard.classList.remove('hidden');
      preflightCard.classList.add('preflight-clear');
      preflightBody.innerHTML =
        '<p class="preflight-ok">✓ Nothing outstanding. Every required answer is in and every answer looks right.</p>';
      return items;
    }

    preflightCard.classList.remove('hidden');
    preflightCard.classList.remove('preflight-clear');
    const complianceCount = items.filter((i) => i.compliance).length;
    const heading = finishStep
      ? `${items.length} of your business details ${items.length === 1 ? 'is' : 'are'} blank, and print${items.length === 1 ? 's' : ''} on this report`
      : (complianceCount
        ? `${items.length} to fix before sending — ${complianceCount} needed for your legal records`
        : `${items.length} to fix before sending`);

    const rows = items.map((item, i) => `
      <li class="preflight-item${item.compliance ? ' preflight-compliance' : ''}" data-section="${escapeHtml(item.sectionId)}" data-index="${i}"${item.opensBusinessDetails ? ' data-opens-business="1"' : ''}>
        <span class="preflight-where">${escapeHtml(item.sectionTitle)}</span>
        <span class="preflight-what">${escapeHtml(item.message)}</span>
        ${item.why ? `<span class="preflight-why">${escapeHtml(item.why)}</span>` : ''}
      </li>`).join('');

    preflightBody.innerHTML = `<p class="preflight-heading">${escapeHtml(heading)}</p><ul class="preflight-list">${rows}</ul>`;

    // Tap an item to land in the section that owns it, rather than making the
    // technician find it again.
    preflightBody.querySelectorAll('.preflight-item').forEach((el) => {
      el.addEventListener('click', () => {
        if (el.getAttribute('data-opens-business') && window.openBusinessDetails) {
          window.openBusinessDetails();
          return;
        }
        const sectionId = el.getAttribute('data-section');
        if (sectionId) openSectionEditor(sectionId);
      });
    });
    return items;
  }

  // Resolves a proposal's sourceId back to its actual image. The proposal
  // stores only the id, never the blob — duplicating photo bytes into the
  // report for something that may well be declined is exactly the kind of
  // waste that fills a phone up on a long day.
  async function photoFilingPool(jobId, report) {
    const pool = new Map();
    for (const p of ((report.sections.clientDetails || {}).generalPhotos || [])) {
      if (p.id && p.blob) pool.set(p.id, p.blob);
    }
    const captures = await DB.getCaptures(jobId).catch(() => []);
    for (const c of captures) if (c.photoBlob) pool.set(c.id, c.photoBlob);
    return pool;
  }

  // A banner on the report view when the AI has proposed filings nobody has
  // looked at. Built here rather than in index.html for the reason
  // renderJobPermissions gives: a stale cached shell must not be able to hide
  // the one control that stops a wrong photograph reaching a client.
  function renderPhotoFilingBanner() {
    const existing = document.getElementById('photo-filing-banner');
    if (existing) existing.remove();
    const pending = (currentReport && currentReport.pendingPhotoFiling) || [];
    if (!pending.length) return;

    const bar = document.createElement('div');
    bar.id = 'photo-filing-banner';
    bar.className = 'photo-filing-banner';

    const text = document.createElement('span');
    const n = pending.length;
    text.className = 'photo-filing-text';
    text.textContent = `${n} photo${n === 1 ? '' : 's'} waiting to be filed — the AI has suggested where `
      + `${n === 1 ? 'it belongs' : 'they belong'}.`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary';
    btn.textContent = 'Review';
    btn.addEventListener('click', () => openPhotoFilingReview());

    bar.append(text, btn);
    reportSectionList.parentNode.insertBefore(bar, reportSectionList);
  }

  // One row per proposal: the photograph, where it would go, and why. Nothing
  // is filed until somebody says so, and declining leaves the photo exactly
  // where it already is rather than moving it somewhere else.
  async function openPhotoFilingReview() {
    const pending = (currentReport && currentReport.pendingPhotoFiling) || [];
    if (!pending.length) return;
    const pool = await photoFilingPool(currentReport.jobId, currentReport);

    const rows = pending.map((p) => {
      const blob = pool.get(p.sourceId);
      return {
        proposal: p,
        thumb: blob ? trackUrl(URL.createObjectURL(blob)) : null,
      };
    });

    const accepted = await window.Dialog.photoFiling(rows);
    if (!accepted) return;   // dismissed entirely — proposals stay for next time

    const keep = new Set(accepted);
    let filed = 0;
    for (const p of pending) {
      if (!keep.has(p.sourceId)) continue;
      const blob = pool.get(p.sourceId);
      if (!blob) continue;
      const section = { ...(currentReport.sections[p.sectionId] || {}) };
      const existing = Array.isArray(section[p.fieldId]) ? section[p.fieldId] : [];
      if (existing.some((x) => x.sourceId === p.sourceId)) continue;
      section[p.fieldId] = [...existing, { id: DB.uid(), sourceId: p.sourceId, blob }];
      currentReport.sections[p.sectionId] = section;
      filed++;
    }
    // Every proposal has now been decided one way or the other, so none of
    // them should come back and ask again.
    delete currentReport.pendingPhotoFiling;
    await DB.saveReport(currentReport);
    renderSectionList();
    renderPhotoFilingBanner();
    const skipped = pending.length - filed;
    toast(filed
      ? `Filed ${filed} photo${filed === 1 ? '' : 's'}${skipped ? `, left ${skipped} where ${skipped === 1 ? 'it was' : 'they were'}` : ''}.`
      : 'Nothing filed — the photos are still where they were.');
  }

  // "5 of 11 done", a bar, and one button that goes to the next section still
  // needing attention. The list alone made a technician scan every row to find
  // where they were. Built here rather than in index.html so a stale cached page
  // paired with this script cannot leave it missing.
  function renderReportProgress(done, total, firstOpen) {
    let card = document.getElementById('report-progress');
    if (!card) {
      card = document.createElement('div');
      card.id = 'report-progress';
      card.className = 'card report-progress';
      card.innerHTML = '<div class="report-progress-top"><strong id="report-progress-text"></strong><span id="report-progress-pct"></span></div>'
        + '<div class="progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><span id="report-progress-fill"></span></div>'
        + '<p id="report-progress-note" class="report-progress-note hidden"></p>'
        + '<button type="button" id="report-next-btn" class="btn btn-primary full"></button>';
      reportSectionList.parentNode.insertBefore(card, reportSectionList);
      card.querySelector('#report-next-btn').addEventListener('click', () => {
        if (card.dataset.send === '1') { emailReport(currentJobId); return; }
        if (card.dataset.checkSign === '1') { openCheckSign(currentJobId); return; }
        if (card.dataset.finish === '1') { startFinish(); return; }
        const target = card.dataset.nextSection;
        if (target) openSectionEditor(target);
      });
    }
    const pct = total ? Math.round((done / total) * 100) : 0;
    const finalized = !!(currentReport && currentReport.finalizedAt);
    const text = card.querySelector('#report-progress-text');
    const next = card.querySelector('#report-next-btn');
    const note = card.querySelector('#report-progress-note');
    card.querySelector('#report-progress-pct').textContent = `${pct}%`;
    card.querySelector('#report-progress-fill').style.width = `${pct}%`;
    card.querySelector('.progress-bar').setAttribute('aria-valuenow', String(pct));
    delete card.dataset.nextSection;
    delete card.dataset.finish;
    delete card.dataset.send;
    delete card.dataset.checkSign;
    next.className = 'btn btn-primary full hidden';
    if (note) note.classList.add('hidden');
    // v232: "Records pack" on a signed report, for the owner (records-pack.js).
    if (window.RecordsPackUI) window.RecordsPackUI.renderReportButton(card, finalized ? currentReport : null);

    // v179: a signed report reads as finished. It was complete against the
    // questions of the day it was signed, so it is not measured against today's.
    if (finalized) {
      const when = new Date(currentReport.finalizedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
      text.textContent = `✓ Signed ${when}`;
      card.querySelector('#report-progress-pct').textContent = '';
      card.querySelector('#report-progress-fill').style.width = '100%';
      card.querySelector('.progress-bar').setAttribute('aria-valuenow', '100');
      // v198: what comes next, at the top. Send was below all eleven
      // sections, so a technician who had just signed had to hunt for it.
      // Not for a subcontractor: the business reviews and sends theirs.
      if (!isSubUser() && reportSendBtn) {
        card.dataset.send = '1';
        next.textContent = currentReport.emailedAt ? '📧 Send the report again' : '📧 Send the report to the client';
        next.classList.remove('hidden');
      }
      return;
    }

    // An older page paired with this script has no finish-step.js: the card
    // as it was, sections counted and one button to the next open one.
    if (!window.FinishStep) {
      text.textContent = `${done} of ${total} section${total === 1 ? '' : 's'} done`;
      if (firstOpen) {
        card.dataset.nextSection = firstOpen.section.id;
        next.textContent = `Continue: ${firstOpen.number}. ${firstOpen.section.title}`;
        next.classList.remove('hidden');
      }
      return;
    }

    // v229 (Option A): a walk begun from v229 ends on one page, Check and
    // sign, instead of the questions one at a time. The card says what is
    // left and opens it; signing is done there.
    if (checkSignApplies(currentReport)) {
      const left = checkSignLeft();
      card.querySelector('#report-progress-pct').textContent = `${done} of ${total} sections`;
      text.textContent = left ? `${left} thing${left === 1 ? '' : 's'} left to answer` : 'Ready to check and sign';
      card.dataset.checkSign = '1';
      next.textContent = 'Check and sign';
      next.classList.remove('hidden');
      return;
    }

    // v169: what is left as questions, and one button that asks them one at
    // a time. Questions that do not stop the report being finalized (the
    // client's signatures) are named, and offered second.
    const questions = finishQuestions();
    const must = questions.filter((q) => !q.soft).length;
    const n = questions.length;
    // v198: the bar measures sections, so it says so. A bare "45%" beside
    // "14 questions left" read as broken when the questions went down and
    // the percentage did not.
    card.querySelector('#report-progress-pct').textContent = `${done} of ${total} sections`;
    if (!n) { text.textContent = 'Every question is answered'; return; }
    card.dataset.finish = '1';
    next.classList.remove('hidden');
    if (must) {
      // The number that stops signing (break-it run, 28 Nov 2026): the card
      // said "24 questions left" while Sign said "22 still to answer", because
      // the card also counted the client's signatures. Both numbers now: the
      // walk-through counts down all of them, Sign quotes the second.
      text.textContent = `${n} question${n === 1 ? '' : 's'} left`
        + (must < n ? `, ${must} before you can sign` : '');
      next.textContent = n === 1 ? 'Answer it' : 'Answer them one at a time';
      return;
    }
    text.textContent = 'Ready to sign';
    next.className = 'btn btn-outline full';
    next.textContent = n === 1 ? 'Answer it first' : `Answer those ${n} first`;
    if (note) {
      note.textContent = `Not needed before you sign, and still open: ${questions.map((q) => q.label).join('; ')}.`;
      note.classList.remove('hidden');
    }
  }

  function renderSectionList() {
    refreshReportHeader();
    renderPreflight();
    renderAuditTrail();
    renderSchemaNotice();
    renderEmailStatus();
    reportSectionList.innerHTML = '';
    let allRequiredGreen = true;

    // Numbered by position among the sections actually on screen, not by the
    // static number in the schema. With the action-plan sections hidden those
    // numbers skip, and a list reading 1-8 then 11 looks like three sections
    // went missing rather than three that were never needed.
    let doneCount = 0;
    let firstOpen = null;
    let displayNumber = 0;
    for (const section of visibleSchema(currentSchema(), currentReport)) {
      displayNumber++;
      const values = currentReport.sections[section.id] || {};
      const status = computeSectionStatus(section, values, checkContext());
      if (status === 'green') doneCount++;
      else if (!section.softRequired && (!firstOpen || firstOpen.soft)) firstOpen = { section, number: displayNumber, soft: false };
      else if (!firstOpen) firstOpen = { section, number: displayNumber, soft: true }; // only if nothing required is left
      if (status !== 'green' && !section.softRequired) allRequiredGreen = false;

      const li = document.createElement('li');
      li.className = 'report-section-item';
      // A section that is only here because of an answer says so, permanently.
      // The toast at the moment it appeared explains it once; this answers the
      // same question an hour later, which is when it actually gets asked.
      const why = reasonSectionIsShown(section);
      li.innerHTML = `
        <span class="section-icon" style="background:${section.color}">${section.icon}</span>
        <span class="section-info">
          <span class="section-name">${displayNumber}. ${escapeHtml(section.title)}</span>
          ${why ? `<span class="section-why">${escapeHtml(why)}</span>` : ''}
        </span>
        <span class="section-status ${status === 'green' ? 'status-dot-green' : 'status-dot-yellow'}">
          ${status === 'green' ? '✓' : '✎'}
        </span>
      `;
      window.Common.opens(li, () => openSectionEditor(section.id));
      reportSectionList.appendChild(li);
    }

    renderReportProgress(doneCount, displayNumber, firstOpen);
    // v231: under it, the Standard check.
    renderStandardCard();
    // v238: and the photos the photo coach flagged, if any.
    renderCoachCard('report');
    renderSectionsToggle(doneCount, displayNumber);
    renderCarriedNote();
    renderWalkTodo();
    finalizeBtn.dataset.sectionsGreen = allRequiredGreen ? '1' : '0';
    finalizeBtn.disabled = !allRequiredGreen || !!currentReport.finalizedAt || walkBlocksFinalize();
    // v172: "Sign and finish", because this is the moment of signing.
    finalizeBtn.textContent = currentReport.finalizedAt ? '✓ Report signed' : 'Sign and finish';
    // The button stays on screen while the report is being written (the
    // wrapper is what sticks: styles.css). Once signed it is a plain line.
    const finalizeWrap = finalizeBtn.closest('.finalize-wrap');
    if (finalizeWrap) finalizeWrap.classList.toggle('finalize-wrap-done', !!currentReport.finalizedAt);
    // A subcontractor does not finalise and send: they sign, and it goes to
    // the business they work for to review and send (v166).
    if (isSubUser()) {
      const host = window.Subcontractor.hostName();
      finalizeBtn.textContent = currentReport.finalizedAt ? `✓ Submitted to ${host}` : `Sign and submit to ${host}`;
    }
    renderReviewStrip();
    finalizeHint.classList.toggle('hidden', !!currentReport.finalizedAt || (allRequiredGreen && !walkBlocksFinalize()));
    // Send/Save only make sense once the report is actually finalized —
    // stays visible on reopen too, so a technician can come back and send
    // it later without having to re-finalize.
    // v205 (usability audit, 1 Dec 2026): a second Send and a "Save Report"
    // that only said "Report saved" (every answer saves as it is made) sat
    // under the top card's own Send. They stay only where that card offers
    // no Send: a subcontractor's submitted report.
    const topSend = !!currentReport.finalizedAt && !isSubUser() && !!reportSendBtn; // the same test the top card uses
    if (finalizePostActions) finalizePostActions.classList.toggle('hidden', !currentReport.finalizedAt || topSend);
    // The new client layout, offered beside the current print (report-client.js,
    // v167). A preview: nothing is sent in it yet.
    if (window.ReportClient && window.ReportClient.renderPreviewButton) {
      window.ReportClient.renderPreviewButton({ job: currentJob, report: currentReport, anchor: finalizePostActions || finalizeHint });
    }
  }

  // ---------- The whole document, one tap away (v173) ----------
  // With the Finish step asking what is left, the list of every section is
  // for reading a report through or changing an answer already given. It
  // sits behind one line, and the choice is remembered on this phone.
  // The demo and the tests keep their own, so neither changes how the real
  // app was left on this computer.
  const SECTIONS_OPEN_KEY = 'scope-report-sections-open' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  function sectionsOpen() {
    try { return localStorage.getItem(SECTIONS_OPEN_KEY) === '1'; } catch (e) { return false; }
  }
  function renderSectionsToggle(done, total) {
    let toggle = document.getElementById('report-sections-toggle');
    // An older page paired with this script has no Finish step: the list
    // stays as it was, always showing.
    if (!window.FinishStep) {
      if (toggle) toggle.remove();
      reportSectionList.classList.remove('hidden');
      return;
    }
    if (!toggle) {
      toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.id = 'report-sections-toggle';
      toggle.className = 'report-sections-toggle';
      toggle.addEventListener('click', () => {
        const opening = reportSectionList.classList.contains('hidden');
        try { localStorage.setItem(SECTIONS_OPEN_KEY, opening ? '1' : '0'); } catch (e) { /* the choice just is not remembered */ }
        renderSectionsToggle(Number(toggle.dataset.done), Number(toggle.dataset.total));
        // v199: it opens with an ease-out, 350 ms (motion.js).
        if (opening && window.Motion) window.Motion.expand(reportSectionList);
      });
      reportSectionList.parentNode.insertBefore(toggle, reportSectionList);
    }
    const open = sectionsOpen();
    toggle.dataset.done = String(done);
    toggle.dataset.total = String(total);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    const signed = !!(currentReport && currentReport.finalizedAt);
    toggle.textContent = signed
      ? `${open ? 'Hide' : 'Show'} the whole document (${total} section${total === 1 ? '' : 's'})`
      : `${open ? 'Hide' : 'Show'} the whole document (${done} of ${total} section${total === 1 ? '' : 's'} done)`;
    reportSectionList.classList.toggle('hidden', !open);
  }

  // v218 (30-user test, B21, W22, B24): the back arrow draws the screen it
  // goes to afresh. It used to uncover whatever job screen was underneath as
  // it was left: straight after a visit that said "No photos yet" and
  // "Booking details have not been sent", and without the subcontractor's
  // "Submitted" line; opened from Saved reports it showed another client's
  // job, or a blank Job screen.
  let reportReturn = 'job';
  function visibleViewId() {
    const open = Array.from(document.querySelectorAll('section.view')).filter((v) => !v.classList.contains('hidden'));
    return open.length ? open[open.length - 1].id : '';
  }
  reportBackBtn.addEventListener('click', async () => {
    const jobId = currentJobId;
    // The screen changes at once and is then drawn: a second Back pressed
    // straight after must find the screen it goes back from, not the report
    // again (nav-history.js).
    if (reportReturn === 'archive') {
      hideAllAppViews();
      show(viewArchive);
      // Its list drawn again where it stands, never shown a second time: a
      // quick tap on its own Back meanwhile must not be undone.
      await renderArchiveList();
      return;
    }
    if (reportReturn === 'builds' && window.BuildsUI && window.BuildsUI.reopen) {
      await window.BuildsUI.reopen();
      return;
    }
    if (window.showJobViewById && jobId) {
      hide(viewReport);
      show(document.getElementById('view-job'));
      await window.showJobViewById(jobId);
      return;
    }
    hide(viewReport);
    show(document.getElementById('view-job'));
    if (window.refreshJobViewStatus) await window.refreshJobViewStatus(jobId);
  });

  // ---------- A subcontractor's report: submitted, sent back, reviewed ----------
  // Whether the person signed in is a subcontractor (subcontractor.js).
  function isSubUser() {
    return !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());
  }
  // Whether this job belongs to one of the business's subcontractors, as seen
  // by the business.
  function jobIsSubcontractors(job) {
    return !!(job && job.assignedTo && window.Org && window.Org.isSubcontractorEmail
      && window.Org.isSubcontractorEmail(job.assignedTo));
  }

  // The strip above the finalize button. For the subcontractor it says where
  // their report is up to. For the business it says whose report this is and
  // offers the two things a reviewer does: send it back with a reason, or
  // mark it checked. Sending it to the client also counts as checked.
  // Built here rather than in index.html, for the reason renderPreflight gives.
  function renderReviewStrip() {
    const old = document.getElementById('review-strip');
    if (old) old.remove();
    if (!currentReport || !window.Subcontractor || !finalizeBtn || !finalizeBtn.parentNode) return;
    const asSub = isSubUser();
    const forHost = !asSub && jobIsSubcontractors(currentJob);
    if (!asSub && !forHost) return;
    const rs = window.Subcontractor.reviewState(currentReport);
    if (rs.state === 'none') return;
    // Signed by the business itself: nothing is waiting for review, and
    // there is nothing to send back to the subcontractor.
    if (forHost && window.Subcontractor.signedByHost
      && window.Subcontractor.signedByHost(currentReport, currentJob.assignedTo)) return;

    const strip = document.createElement('div');
    strip.id = 'review-strip';
    strip.className = `card review-strip review-${rs.state}`;
    const text = document.createElement('p');
    text.className = 'review-strip-text';
    strip.appendChild(text);

    if (asSub) {
      text.textContent = window.Subcontractor.reviewLine(currentReport);
    } else {
      const name = window.technicianDisplayName ? window.technicianDisplayName(currentJob.assignedTo) : currentJob.assignedTo;
      if (rs.state === 'waiting') {
        text.textContent = `Signed and submitted by ${name} (subcontractor) on ${fmtDate(rs.at)}. `
          + 'Check it, then send it to the client. If something needs changing you can correct it yourself, or send it back.';
        const back = document.createElement('button');
        back.type = 'button';
        back.id = 'review-return-btn';
        back.className = 'btn btn-outline full';
        back.textContent = `Send back to ${name}`;
        back.addEventListener('click', () => returnToSubcontractor(name));
        const ok = document.createElement('button');
        ok.type = 'button';
        ok.id = 'review-ok-btn';
        ok.className = 'btn btn-secondary full';
        ok.textContent = 'Mark as reviewed';
        ok.addEventListener('click', async () => {
          // v226 (CODEB-1): the job this was tapped on, held across the save.
          const reviewedJobId = currentJobId;
          // Names the submission it is for, so it still counts if this
          // phone's clock is behind the subcontractor's (subcontractor.js).
          appendAudit(currentReport, { event: 'reviewed', of: currentReport.finalizedAt });
          await DB.saveReport(currentReport);
          // v234 review (R2-2): the subcontractor's phone keeps no copy; the
          // business keeps one now, as reviewed (kept-copies.js).
          if (window.KeptCopies) window.KeptCopies.keepSoon(reviewedJobId, 'reviewed');
          toast('Marked as reviewed');
          if (currentJobId === reviewedJobId) renderSectionList();
          // v218 (B18): checked, so it is now the client's copy. The
          // subcontractor's phone no longer puts one on the client page.
          // v226 (CODEB-2): through the same check as every other copy, so
          // one is never made while a photo is still to come down to this
          // device (it waits, and is made after a later sync).
          refreshPortalCopy(reviewedJobId).catch((err) => console.warn('[report] could not back up the report PDF:', err.message || err));
        });
        strip.append(back, ok);
      } else if (rs.state === 'returned') {
        text.textContent = `Sent back to ${name} on ${fmtDate(rs.at)}${rs.note ? `: ${rs.note}` : '.'} It will come back here when they sign it again.`;
      } else {
        text.textContent = `Written by ${name} (subcontractor). Reviewed ${fmtDate(rs.at)}.`;
      }
    }
    // v218 (F12): first on the screen, above the top card and its "Send the
    // report to the client", so whose report it is and whether anyone has
    // checked it is read before the Send. It sat at the foot, under every
    // section, and the green Send was the first thing on the screen.
    const progress = document.getElementById('report-progress');
    const stripBefore = (progress && progress.parentNode) ? progress : (finalizeBtn.closest('.finalize-wrap') || finalizeBtn);
    stripBefore.parentNode.insertBefore(strip, stripBefore);
  }

  // v218 (F12): sending a subcontractor's report the business has not
  // marked reviewed asks first. Sending still counts as reviewed, as before;
  // this makes sure it was a choice. Not asked for one the business signed
  // itself, or one already reviewed or sent.
  async function okToSendUnchecked(job, report) {
    if (!job || !report || !report.finalizedAt || !jobIsSubcontractors(job) || !window.Subcontractor) return true;
    if (window.Subcontractor.signedByHost && window.Subcontractor.signedByHost(report, job.assignedTo)) return true;
    if (window.Subcontractor.reviewState(report).state !== 'waiting') return true;
    const name = window.technicianDisplayName ? window.technicianDisplayName(job.assignedTo) : job.assignedTo;
    return !!(await askConfirm(
      `${name} (subcontractor) wrote this report and nobody has marked it reviewed. It goes out under your business's name. Read it through first, then tap "Mark as reviewed".`,
      // v218 review (F12): starts on Not yet, so a reflex Enter sends nothing.
      { title: 'Not checked yet. Send anyway?', okLabel: 'Send anyway', cancelLabel: 'Not yet', startOnCancel: true }
    ));
  }

  // The business hands a submitted report back for changes. That un-finalises
  // it, which is what lets the subcontractor edit and sign it again: the
  // server refuses a subcontractor's save to a finalised report (migration 048).
  async function returnToSubcontractor(name) {
    const jobId = currentJobId;
    const note = (await askPrompt(
      `Tell ${name} what needs changing. They will see this on the job.`,
      '',
      { title: `Send back to ${name}`, okLabel: 'Send back', multiline: true, placeholder: 'e.g. Add a photo of the subfloor access hatch' }
    ) || '').trim();
    if (!note) { toast('Not sent back: say what needs changing.'); return; }
    if (!currentReport || currentJobId !== jobId) return;
    appendAudit(currentReport, { event: 'returned', note: note.slice(0, 500), of: currentReport.finalizedAt });
    currentReport.finalizedAt = null;
    await DB.saveReport(currentReport);
    await DB.updateJob(jobId, { status: 'review' });
    toast(`Sent back to ${name}`);
    renderSectionList();
    if (window.refreshJobViewStatus) await window.refreshJobViewStatus(jobId);
  }

  finalizeBtn.addEventListener('click', async () => {
    if (finalizeBtn.disabled) return;
    await signReport();
  });

  // Signs the open report. `fromCheckSign` (v229): Check and sign has
  // already shown what the dialog below shows (the answers that disagree,
  // in red) and had the "I personally inspected" tick given on the page, so
  // the dialog is not asked a second time. True once signed.
  async function signReport({ fromCheckSign } = {}) {
    const signJobAtTap = currentJobId; // v226 (CODEB-1): see below
    const asSub = isSubUser();
    const subHost = asSub ? window.Subcontractor.hostName() : '';
    if (asSub) {
      // A lapsed licence or insurance stops a report being submitted.
      const why = window.Subcontractor.blockReason();
      if (why) { toast(why); return false; }
    }
    // Asked again at the moment of signing, not trusted from the last render.
    const walkLeft = await walkOutstandingFor(currentJobId, currentReport).catch(() => null);
    if (walkLeft && walkLeft.length) {
      toast('The walk-through is not finished. Finish it before you sign.');
      renderWalkTodo();
      return false;
    }
    // v183: the technician ticks that they inspected it and checked every
    // finding before it can be signed. Kept on the report and in the audit
    // log as the business's record of its process; never printed or shown
    // to the client (report-assurance.js).
    const statement = window.ReportAssurance
      ? window.ReportAssurance.signOffStatement(currentReport, currentJob) : '';
    // v198: answers that contradict each other are listed in the same
    // dialog, above the tick, so they are read before signing. Never a
    // block: each is a judgement the technician may stand by.
    const clashes = ((window.ReportAssurance && window.ReportAssurance.disagreements)
      ? window.ReportAssurance.disagreements(currentReport, currentJob) : [])
      // v229: and what the walk itself contradicts (report-assurance.js).
      .concat((window.ReportAssurance && window.ReportAssurance.contradictions)
        ? window.ReportAssurance.contradictions(currentReport, currentJob).map((c) => c.text) : []);
    // v231: the Standard check's count, when anything is missing, after
    // the answers that disagree. Never a block (Check and sign says the same
    // on its page instead).
    const std = fromCheckSign ? null : standardCheckFor();
    let stdFirst = '';
    if (std && std.missingCount) {
      const left = std.items.filter((i) => !i.done).map((i) => i.words);
      stdFirst = `${standardSignWords(std)}\nStill needed: ${left.slice(0, 3).join('; ')}${left.length > 3 ? `; and ${left.length - 3} more` : ''}.\n\n`;
    }
    const checkFirst = (clashes.length
      ? `Check these answers first. They seem to disagree:\n• ${clashes.join('\n• ')}\nTap Cancel to change them, or sign if they are right.\n\n`
      : '') + stdFirst;
    if (!fromCheckSign && !await askConfirm(
      checkFirst + (asSub
        ? `This signs the report as yours and gives it to ${subHost} to review and send to the client. You will not be able to change it after this unless they send it back to you.`
        : 'You can still correct it afterwards. Each change needs a reason, and is kept in the report\'s history.'),
      asSub
        ? { title: `Sign and submit to ${subHost}?`, okLabel: 'Sign and submit', requireTick: statement || undefined }
        : { title: 'Sign and finish this report?', okLabel: 'Sign and finish', requireTick: statement || undefined })) return false;
    // v215 review: never signed with an amount for a plan the client said No
    // to in full (one stored by v214, or synced in since it was opened).
    settleDeclinedQuote(currentReport);
    if (statement) {
      const insp = (currentReport.sections && currentReport.sections.inspector) || {};
      currentReport.signOff = {
        statement,
        name: insp.inspectorName || '',
        licence: insp.inspectorLicence || '',
        at: Date.now(),
        ...auditActor(),
      };
      appendAudit(currentReport, { event: 'signed-off', statement });
    }
    // Recorded before finalizedAt is set, so the event itself is correctly
    // stamped afterFinalize: false — this is the moment of sign-off, not an
    // amendment to an already-signed document.
    appendAudit(currentReport, { event: 'finalized' });
    // Signed against the questions as they are today, whichever set it was
    // started under: this is the set the pre-flight check just passed.
    if (window.REPORT_SCHEMA_VERSION) currentReport.schemaVersion = window.REPORT_SCHEMA_VERSION;
    // v212: a bait install starts the property's station register (B2).
    const registerNote = await startStationRegister(currentJob, currentReport);
    // v214 (E8): the terms are frozen into the report as it is signed, so a
    // later change in Settings never changes what this client signed under.
    // v214 review: read fresh from Scope's cloud first when there is signal
    // (2.5 seconds at most), so a phone left open since the morning does not
    // sign with the terms it loaded then. No signal: the ones it has.
    if (window.ReportTerms && currentReport.sections && !window.IS_DEMO && window.supabaseClient
      && window.Org && typeof window.Org.refresh === 'function'
      && !(typeof navigator !== 'undefined' && navigator.onLine === false)) {
      finalizeBtn.disabled = true;
      try {
        await Promise.race([window.Org.refresh().catch(() => null), new Promise((r) => setTimeout(r, TERMS_FRESH_MS))]);
      } finally { finalizeBtn.disabled = false; }
    }
    if (window.ReportTerms && currentReport.sections) {
      try { currentReport.sections.signedTerms = window.ReportTerms.snapshot(currentReport, currentJob); } catch (e) {
        console.warn('[report] could not keep the terms with the report:', e.message || e);
      }
    }
    // v226 (bug hunt OWN-7): and the name, logo and colour it goes out
    // under, so a reprint after the business changes them in Settings shows
    // what was signed (ReportPrint.issuedBy). Kept under sections, like the
    // terms, so it syncs; no schema has a section called this, so nothing
    // prints it as a page. A very large logo is left out (the print then
    // shows today's), to keep the report small enough to sync.
    if (window.Org && currentReport.sections) {
      try {
        const logo = typeof window.Org.logo === 'function' ? String(window.Org.logo() || '') : '';
        const got = typeof window.Org.get === 'function' ? window.Org.get() : {};
        currentReport.sections.issuedBy = {
          name: typeof window.Org.businessName === 'function' ? window.Org.businessName() || '' : '',
          colour: (got && got.brandColour) || '',
          ...(logo.length <= 200000 ? { logo } : {}),
          at: Date.now(),
        };
      } catch (e) {
        console.warn('[report] could not keep the business details with the report:', e.message || e);
      }
    }
    // v226 (CODEB-1, bug hunt on v225): signed is the report this was
    // tapped on. Up to 2.5 seconds pass above (the terms read fresh), and
    // Back and another report could be opened meanwhile: that report would
    // have been signed, and its job marked done. Not signed then; and from
    // the save on, every step below uses the report and job signed, never
    // whichever is open by then.
    if (currentJobId !== signJobAtTap) {
      toast('Not signed: another report was opened. Open this one and sign it again.');
      return false;
    }
    const signedReport = currentReport;
    const signedJobId = currentJobId;
    const signedJob = currentJob;
    // v231: the Standard check as it stands at signing, kept on the report
    // (under sections, like the terms, so it syncs; no schema has a section
    // called this, so nothing prints it as a page). The printout's line comes
    // from this alone, so a later change to the list never changes a signed
    // report. A document with no list keeps nothing.
    if (window.StandardCheck && signedReport.sections) {
      try {
        const kept = window.StandardCheck.stamp(standardCheckFor());
        if (kept) signedReport.sections.standardCheck = kept;
        else delete signedReport.sections.standardCheck;
      } catch (e) {
        console.warn('[report] could not keep the Standard check with the report:', e.message || e);
      }
    }
    signedReport.finalizedAt = Date.now();
    await DB.saveReport(signedReport);
    // v234: the frozen copy as signed, drawn quietly on this device a moment
    // from now and kept here until it reaches the cloud. Never waited for:
    // signing is done (kept-copies.js; none from a subcontractor's phone).
    if (window.KeptCopies) window.KeptCopies.keepSoon(signedJobId, 'signing');
    let { dueAt, intervalMonths } = computeNextDueAt(signedJob, signedReport);
    // v207 review (group C): the same property's earlier visits that are
    // still waiting on a due date. See supersedeOlderDueDates.
    const olderDue = dueAt ? await olderDueVisits(signedJobId, signedReport).catch(() => []) : [];
    // A plan (a quote) does not replace a due date already standing for the
    // property: that earlier visit's date and reminder stay in charge, and
    // the property shows once in Follow-ups, not twice.
    if (olderDue.length && signedReport.documentType === 'termite_action_plan') { dueAt = null; intervalMonths = null; }
    // A recommended re-inspection interval IS a standing plan — the property
    // needs seeing again every N months whether or not anyone remembers to
    // rebook it. Adopting it here means the series continues by itself from
    // now on, without changing anything for a job that already has a plan.
    // v220: not a general pest service's yearly date. It is there for the
    // reminder emails, not to book the client every year by themselves.
    const planUpdate = (!signedJob.recurrenceMonths && intervalMonths && signedJob.jobType !== 'pest_treatment')
      ? { recurrenceMonths: intervalMonths }
      : {};
    await DB.updateJob(signedJobId, {
      status: 'completed',
      nextDueAt: dueAt,
      reinspectionIntervalMonths: intervalMonths,
      ...planUpdate,
    });
    // Not from a subcontractor's phone: the other visits are the business's
    // records, and the business signs the report off from its own.
    if (dueAt && olderDue.length && !asSub) {
      try { await supersedeOlderDueDates(signedJobId, olderDue); } catch (e) {
        console.warn('[report] could not clear the earlier due date:', e.message || e);
      }
    }
    // v210: the client reminder the job's service asks for ("remind after
    // N months"), put into Follow-ups for a person to send. It sends nothing,
    // and it is not added when this visit's own due date already covers it
    // (service-reminders.js). The business's, not a subcontractor's.
    if (!asSub && window.ServiceReminders) await window.ServiceReminders.onFinished(signedJobId, signedReport);
    // Nothing else happens here on purpose. A finalized report already sets
    // the due date and the existing backlog and rebook flow take it from
    // there — that works, and raising a second job now would show the same
    // property twice. The plan recorded above only matters for the case that
    // flow cannot cover: a visit that completes with no report at all.
    toast(asSub ? `Submitted to ${subHost}` : 'Report signed');
    // v199: circle, then tick (motion.js). The toast above is the message.
    if (window.Motion) window.Motion.successTick();
    // v212: what signing did to the station register, said this once.
    if (registerNote) toast(`${asSub ? `Submitted to ${subHost}` : 'Report signed'}. ${registerNote}`);
    // A business trialling Scope is asked what it thought of this report
    // (tester.js). Not awaited: nothing about the report waits on it.
    if (window.Tester && window.Tester.active()) {
      const docType = signedReport.documentType || 'timber_pest_inspection';
      window.Tester.event('report_finalized', { jobId: signedJobId, documentType: docType });
      window.Tester.askAfterReport({ jobId: signedJobId, documentType: docType, title: reportTitleFor(signedJob && signedJob.jobType, signedReport) });
    }
    // The PDF goes to storage so the client portal has something to serve.
    // The server has never held one: it is rendered here in the browser and
    // posted to send-report-email as base64, so without this upload a portal
    // link would open on a report that exists nowhere but this phone.
    //
    // Deliberately not awaited and deliberately unable to fail loudly. A
    // technician standing in a driveway with one bar has finalized their
    // report; whether a copy reached a bucket is not their problem, and the
    // next finalize or amendment will try again.
    // v226 (CODEB-2): through the portal copy's own check, as every other
    // copy is: drawn quietly (nothing covers the screen just signed), never
    // with a photo that has not come down to this device (it waits, and is
    // made after a later sync), and kept as due with no signal. It also puts
    // the copy in the client's SharePoint folder, which reads that PDF from
    // storage (sharepoint.js; silent until SharePoint is set up). Never from
    // a subcontractor's phone (portalCopyDecision).
    const finalisedJobId = signedJobId;
    refreshPortalCopy(finalisedJobId)
      .catch((err) => console.warn('[report] could not back up the report PDF:', err.message || err));
    if (currentJobId === signedJobId) renderSectionList();
    if (window.refreshJobViewStatus) await window.refreshJobViewStatus(signedJobId);
    offerForemanFollowUpTask(signedJobId);
    return true;
  }

  // When is this property next due? Termite reports carry a recommended
  // re-inspection interval (AS 3660.2 recommends no more than 12 months, and
  // shorter on high-risk sites); pest treatments carry an explicit follow-up
  // date. Returns { dueAt, intervalMonths }, both null when the report gives
  // us nothing to go on — better to show no due date than to invent one.
  //
  // intervalMonths is kept alongside the date, not just derived from it,
  // because the re-inspection reminder needs to know WHICH cycle produced this
  // date — the 9-month email / 12-month phone-call escalation only applies
  // to a standard 12-month termite cycle, not a 3- or 6-month one flagged
  // for a higher-risk property, and not a pest-treatment follow-up at all.
  function computeNextDueAt(job, report) {
    const sections = (report && report.sections) || {};
    if (job && job.jobType === 'pest_treatment') {
      const recs = sections.recommendations || {};
      // A follow-up treatment, when one is set, is the next visit.
      if (recs.followUpRequired === 'Yes' && recs.followUpDate) {
        const due = Date.parse(recs.followUpDate + 'T09:00:00');
        return { dueAt: Number.isFinite(due) ? due : null, intervalMonths: null };
      }
      // v220 (Tal): otherwise the yearly treatment, 12 calendar months after
      // the service date, on a 12-month cycle, so the client gets the
      // reminder emails at 9 and 11 months (send-client-message). It starts
      // no repeat plan (see planUpdate at sign-off): a spray client is not
      // booked every year by themselves.
      // v220 review: a job already on a repeat plan (a monthly or quarterly
      // contract) keeps the plan in charge, as before: a due date here would
      // stop the plan raising its next visit, and email the client about a
      // yearly treatment they are not on.
      if (Number(job.recurrenceMonths) > 0) return { dueAt: null, intervalMonths: null };
      const client = sections.clientDetails || {};
      const base = client.inspectionDate ? new Date(client.inspectionDate + 'T09:00:00') : new Date();
      if (!Number.isFinite(base.getTime())) return { dueAt: null, intervalMonths: null };
      return { dueAt: addMonthsKeepingDay(base, 12).getTime(), intervalMonths: 12 };
    }

    // v207 (Formitize comparison, group C): a monitoring visit, a certificate
    // and an action plan each say when the property is next due, in their
    // own fields. Only the inspection's interval used to be read, so signing
    // any of the other three set no due date and the property never came
    // back in Follow-ups. The date typed (or worked out) on the document
    // wins; failing that, its interval counted from the visit date.
    const docId = documentTypeOf(report, { jobType: job && job.jobType }).id;
    const own = nextDueFieldsFor(report, docId);
    if (own) {
      const values = sections[own.section] || {};
      const span = intervalSpanOf(values[own.interval]);
      // v207 review (group C): an action plan is a proposal. Its interval
      // still brings the property back in Follow-ups, but it starts no
      // repeat plan and no yearly reminder email counted from a quote,
      // before any work is done. The certificate signed after the work owns
      // the cycle (and clears the plan's date: supersedeOlderDueDates).
      const months = own.startsPlan !== false && span && span.months ? span.months : null;
      const typed = own.date && values[own.date] ? Date.parse(values[own.date] + 'T09:00:00') : NaN;
      if (Number.isFinite(typed)) return { dueAt: typed, intervalMonths: months };
      const dueIso = span ? dueDateAfter(baseDateFor(report, own), span) : '';
      if (!dueIso) return { dueAt: null, intervalMonths: null };
      return { dueAt: Date.parse(dueIso + 'T09:00:00'), intervalMonths: months };
    }

    // v207 (Formitize comparison): any "N month(s)" is read, not only 3, 6
    // and 12, so the 1 and 9 month intervals give a due date too.
    const months = intervalMonthsOf((sections.findings || {}).reinspectionInterval);
    if (!months) return { dueAt: null, intervalMonths: null };
    // Count forward from the inspection date rather than today, so finalizing
    // a report late doesn't quietly push the whole schedule out.
    const client = sections.clientDetails || {};
    const base = client.inspectionDate ? new Date(client.inspectionDate + 'T09:00:00') : new Date();
    if (!Number.isFinite(base.getTime())) return { dueAt: null, intervalMonths: null };
    // v207: the same day of the month, or that month's last day when it has
    // fewer (31 August + 6 months is 28 February, not 3 March).
    const due = addMonthsKeepingDay(base, months);
    return { dueAt: due.getTime(), intervalMonths: months };
  }

  // v207: the same day of the month, or that month's last day when it has
  // fewer (31 August + 6 months is 28 February, not 3 March).
  function addMonthsKeepingDay(base, months) {
    const due = new Date(base.getFullYear(), base.getMonth() + months, 1, base.getHours(), base.getMinutes());
    const lastDay = new Date(due.getFullYear(), due.getMonth() + 1, 0).getDate();
    due.setDate(Math.min(base.getDate(), lastDay));
    return due;
  }

  // ---------- A newer visit's due date replaces the older one (v207 review, group C) ----------
  // Only "Book next visit" cleared the due date of the visit it followed. A
  // visit booked through New Job left the last one's date standing, so once
  // monitoring visits set a due date (v207), each 3-monthly visit left an
  // overdue copy of the property in Follow-ups, and a certificate left the
  // plan's and the inspection's dates beside its own. Signing a visit that
  // sets a due date now clears the date on the same property's earlier
  // visits of the same kind: same address, same client where both are
  // named, and not a later visit that happened to be signed first.
  //
  // Which documents share one cycle: a monitoring visit follows the last
  // monitoring visit; an inspection, a plan and a certificate all lead to the
  // next inspection.
  // v220: a general pest service follows the last general pest service at
  // the same property, now that it carries a yearly due date (and the
  // reminder emails that come with it).
  function dueFamilyOf(documentType) {
    const doc = documentType || 'timber_pest_inspection';
    if (doc === 'general_pest') return 'pest';
    if (doc === 'termite_monitoring' || doc === 'termite_service_record') return 'monitoring';
    if (doc === 'timber_pest_inspection' || doc === 'termite_certificate' || doc === 'termite_action_plan') return 'inspection';
    return '';
  }

  // The earlier signed visits to this property, of the same kind, whose due
  // date is still standing. Newest signed first.
  async function olderDueVisits(jobId, report) {
    const job = await DB.getJob(jobId);
    // v220: a general pest job's report is read as general pest even when it
    // is old enough to carry no documentType.
    const familyOf = (r, j) => dueFamilyOf((r && r.documentType) || (j && j.jobType === 'pest_treatment' ? 'general_pest' : ''));
    const family = familyOf(report, job);
    const kind = family === 'pest' ? 'pest_treatment' : 'termite';
    if (!job || job.jobType !== kind || !job.address || !family) return [];
    const myDate = String(((report.sections || {}).clientDetails || {}).inspectionDate || '');
    const out = [];
    for (const other of await DB.getJobs()) {
      if (other.id === job.id || other.jobType !== kind || other.status !== 'completed' || !other.nextDueAt) continue;
      if (!sameAddress(other.address, job.address)) continue;
      if (job.clientId && other.clientId && job.clientId !== other.clientId) continue;
      const r = await DB.getReport(other.id).catch(() => null);
      if (!r || !r.finalizedAt || familyOf(r, other) !== family) continue;
      // A later visit signed before this one keeps its own date.
      const theirDate = String(((r.sections || {}).clientDetails || {}).inspectionDate || '');
      if (myDate && theirDate && theirDate > myDate) continue;
      out.push({ job: other, finalizedAt: r.finalizedAt });
    }
    return out.sort((a, b) => b.finalizedAt - a.finalizedAt);
  }

  // Clears those dates. A visit booked by hand is linked back to the one it
  // follows (recurringFromId, as "Book next visit" does), so the station
  // history, "Next visit booked" and the repeat plan all see one series. A
  // visit on a repeat plan with nothing after it is never cleared: with no
  // date and no next visit the plan would raise a second one by itself
  // (DB.catchUpRecurringPlans).
  async function supersedeOlderDueDates(jobId, older) {
    const job = await DB.getJob(jobId);
    if (!job || !older.length) return [];
    const jobs = await DB.getJobs();
    let linkedTo = job.recurringFromId || null;
    const followed = (id) => linkedTo === id || jobs.some((j) => j.id !== job.id && j.recurringFromId === id);
    if (!linkedTo) {
      const target = older.find((o) => o.job.recurrenceMonths && !followed(o.job.id)) || older[0];
      linkedTo = target.job.id;
      await DB.updateJob(job.id, { recurringFromId: linkedTo });
    }
    const cleared = [];
    for (const { job: other } of older) {
      if (other.recurrenceMonths && !followed(other.id)) continue;
      await DB.updateJob(other.id, { nextDueAt: null });
      cleared.push(other.id);
    }
    return cleared;
  }

  // ---------- When the other termite documents are next due (v207, group C) ----------
  // Where each document keeps its next date and interval. The interval
  // counts from the report's own date (Client & Property), as the
  // inspection's does.
  const NEXT_DUE_FIELDS = {
    termite_monitoring: { section: 'recommendations', date: 'nextServiceDue', interval: 'monitoringInterval' },
    termite_certificate: { section: 'warranty', date: 'nextInspectionDue', interval: 'reinspectionInterval' },
    termite_action_plan: { section: 'warranty', date: null, interval: 'reinspectionInterval', startsPlan: false },
  };
  // v210 review: a reticulation system's record keeps its next date on The
  // Refill page (the station interval is hidden for it, and its 3-monthly
  // default gave a refill a station visit 3 months on).
  const RETIC_NEXT_DUE = { section: 'reticRefill', date: 'nextRefillDue', interval: 'refillInterval' };
  function nextDueFieldsFor(report, docId) {
    const id = docId || (report && report.documentType);
    if ((id === 'termite_monitoring' || id === 'termite_service_record') && isReticRecord(report)) return RETIC_NEXT_DUE;
    return NEXT_DUE_FIELDS[id];
  }

  // "Every 6 weeks" -> { days: 42 }; "Monthly — termites feeding" -> { months: 1 };
  // "Every 3 months (the maximum)" or "12 months" -> { months: n }. null for
  // anything else: better no date than an invented one.
  function intervalSpanOf(interval) {
    const text = String(interval == null ? '' : interval);
    const weeks = /(\d{1,3})\s*weeks?\b/i.exec(text);
    if (weeks && Number(weeks[1]) > 0) return { days: Number(weeks[1]) * 7 };
    const months = /(\d{1,3})\s*months?\b/i.exec(text);
    if (months && Number(months[1]) > 0) return { months: Number(months[1]) };
    if (/\bmonthly\b/i.test(text)) return { months: 1 };
    return null;
  }

  // The report date a document's interval counts from, as YYYY-MM-DD, or ''.
  function baseDateFor(report) {
    const sections = (report && report.sections) || {};
    return String((sections.clientDetails || {}).inspectionDate || '');
  }

  // YYYY-MM-DD plus a span, as YYYY-MM-DD; '' when either is missing.
  function dueDateAfter(baseIso, span) {
    if (!baseIso || !span) return '';
    const base = new Date(baseIso + 'T09:00:00');
    if (!Number.isFinite(base.getTime())) return '';
    let due;
    if (span.days) { due = new Date(base); due.setDate(due.getDate() + span.days); } else due = addMonthsKeepingDay(base, span.months);
    const m = String(due.getMonth() + 1).padStart(2, '0');
    const d = String(due.getDate()).padStart(2, '0');
    return `${due.getFullYear()}-${m}-${d}`;
  }

  // The next date a monitoring visit or certificate shows, worked out from
  // its interval and its date, or '' when there is nothing to go on.
  function workedOutNextDue(report) {
    const own = nextDueFieldsFor(report);
    if (!own || !own.date) return '';
    const values = ((report.sections || {})[own.section]) || {};
    return dueDateAfter(baseDateFor(report, own), intervalSpanOf(values[own.interval]));
  }

  // v207 (Formitize comparison, group C): the next visit date is worked out
  // rather than typed. A new monitoring report or certificate starts with it
  // filled from its interval and date (loadOrCreateReport), and picking a
  // different interval moves it, until somebody types a date of their own.
  function fillWorkedOutNextDue(report) {
    const own = nextDueFieldsFor(report);
    if (!own || !own.date) return;
    const values = report.sections[own.section] || {};
    if (values[own.date]) return;
    const iso = workedOutNextDue(report);
    if (iso) report.sections[own.section] = { ...values, [own.date]: iso };
  }

  // The interval the date on screen was worked out from, noted when the
  // section opens, so a change of interval can tell a worked-out date (moved)
  // from one somebody typed (left alone).
  let nextDueIntervalAtOpen = null;
  function currentNextDueField() {
    const own = currentReport ? nextDueFieldsFor(currentReport) : null;
    return own && own.date && own.section === currentSectionId ? own : null;
  }
  function noteNextDueInterval() {
    const own = currentNextDueField();
    nextDueIntervalAtOpen = own ? pendingSectionValues[own.interval] : null;
  }
  function followIntervalChange(field, value) {
    const own = currentNextDueField();
    if (!own || field.id !== own.interval || currentReport.finalizedAt) return;
    const base = baseDateFor(currentReport, own);
    const before = dueDateAfter(base, intervalSpanOf(nextDueIntervalAtOpen));
    nextDueIntervalAtOpen = value;
    const shown = pendingSectionValues[own.date];
    if (shown && shown !== before) return;
    const iso = dueDateAfter(base, intervalSpanOf(value));
    if (!iso) return;
    fillShown(own.date, iso);
    // v218 (30-user test, B08/B15): the interval has no starting answer now,
    // so the date is usually first worked out here rather than on opening.
    // Its row says where it came from, the same line it gets on opening.
    const row = sectionFieldsEl ? sectionFieldsEl.querySelector(`[data-field-row="${CSS.escape(own.date)}"]`) : null;
    if (row && !row.querySelector('.field-from-note')) {
      const note = document.createElement('span');
      note.className = 'field-from-note';
      note.textContent = 'Worked out from the interval and this report\'s date. Change it if needed.';
      row.appendChild(note);
      const input = row.querySelector('input');
      if (input) {
        input.addEventListener('input', () => note.remove(), { once: true });
        input.addEventListener('change', () => note.remove(), { once: true });
      }
    }
  }
  // v207 review (group C): the report's own date (Client & Property) is what
  // the next visit date counts from. When it changes, a next date that is
  // still the worked-out one moves with it, and the change is in the audit
  // trail like any other. A date somebody typed is left alone, and so is a
  // signed report: an amendment changes only what it says it changes.
  function followReportDateChange(before, after) {
    if (currentSectionId !== 'clientDetails' || !currentReport || currentReport.finalizedAt) return;
    const own = nextDueFieldsFor(currentReport);
    if (!own || !own.date) return;
    const oldIso = String((before || {}).inspectionDate || '');
    const newIso = String((after || {}).inspectionDate || '');
    if (!oldIso || !newIso || oldIso === newIso) return;
    const values = currentReport.sections[own.section] || {};
    const span = intervalSpanOf(values[own.interval]);
    const shown = values[own.date];
    if (!span || !shown || shown !== dueDateAfter(oldIso, span)) return;
    const moved = dueDateAfter(newIso, span);
    if (!moved || moved === shown) return;
    currentReport.sections[own.section] = { ...values, [own.date]: moved };
    const section = findSection(own.section);
    const field = section && (section.fields || []).find((f) => f.id === own.date);
    appendAudit(currentReport, {
      event: 'field-changed',
      sectionId: own.section,
      sectionTitle: section ? section.title : own.section,
      fieldId: own.date,
      label: field ? field.label : own.date,
      from: shown,
      to: moved,
      reason: 'Worked out again from the new report date.',
    });
  }

  function nextDueNote(field) {
    const own = currentNextDueField();
    if (!own || field.id !== own.date || currentReport.finalizedAt) return '';
    const shown = pendingSectionValues[own.date];
    const iso = dueDateAfter(baseDateFor(currentReport, own), intervalSpanOf(pendingSectionValues[own.interval]));
    if (!shown || shown !== iso) return '';
    return 'Worked out from the interval and this report\'s date. Change it if needed.';
  }

  // '9 months' -> 9, '1 month' -> 1. null for anything else (blank, a typed
  // "as required"): better no due date than an invented one.
  function intervalMonthsOf(interval) {
    const m = /^\s*(\d{1,3})\s*months?\s*$/i.exec(String(interval == null ? '' : interval));
    const n = m ? Number(m[1]) : 0;
    return n > 0 ? n : null;
  }

  // The technician decides when to actually send, via the "Send Report"
  // button that appears once finalized (renderSectionList) — nothing emails
  // automatically just because the report was finalized.
  // Guarded: a GitHub Pages deploy can take a minute or two to fully
  // propagate through its CDN, so a page loaded mid-propagation can end up
  // with a mismatched index.html (missing these buttons) paired with a
  // newer report.js that expects them. Without this guard, a null element
  // here throws at script-load time and aborts everything below it in this
  // file — which previously masqueraded as "Finish Inspection hangs", since
  // openReview() depends on code defined later in this same script.
  if (reportSendBtn) reportSendBtn.addEventListener('click', () => emailReport(currentJobId));

  // "Save Report" is a no-op beyond what's already true: the report is
  // saved continuously as it's edited. This just lets the technician
  // confirm they're done without being forced through the send flow.
  if (reportSaveBtn) reportSaveBtn.addEventListener('click', () => toast('Report saved'));

  // Who it goes to (v212, send-sheet.js): the client's email filled in as
  // before, up to three more addresses, and a copy to the office. Cancel,
  // Back or Esc sends nothing. A page that somehow has no send sheet (a stale
  // cached copy) falls back to the one-address question it always asked.
  async function askWhoToSend(job, title, address) {
    if (window.SendSheet) {
      const jobs = await DB.getJobs().catch(() => []);
      const extras = Array.isArray(job.extraEmails) ? job.extraEmails : [];
      return window.SendSheet.open({
        kind: 'report',
        title: 'Send the report',
        summary: [title, address].filter(Boolean).join(' · '),
        to: job.clientEmail || '',
        extras,
        remembered: window.SendSheet.rememberedFor(job, jobs, [job.clientEmail, ...extras]),
      });
    }
    const typed = await askPrompt('Enter their email address, or Cancel to skip.', job.clientEmail || '',
      { title: 'Send the report to the client', okLabel: 'Send', inputType: 'email', placeholder: 'client@example.com' });
    return typed && typed.trim() ? { to: typed.trim(), extras: [], officeCopy: false, officeAddress: '' } : null;
  }

  // v222: the photos the client's PDF would show that this device does not
  // hold: taken on another phone, their pictures not downloaded here yet
  // (sync.js pullMissingMedia fetches them in the background), or not even
  // uploaded from that phone yet (no path). The PDF can only draw the ones it
  // holds (report-print.js, report-client.js), so before v222 a report sent
  // from the office straight after a sync could go to the client without
  // them. Counted by the PDF's own builder, so a photo in a hidden question
  // or one the layout never prints is not.
  function photosNotHere(job, report) {
    if (window.ReportPrint && typeof window.ReportPrint.photosLeftOut === 'function') {
      try { return window.ReportPrint.photosLeftOut(job, report); } catch (e) { console.warn('[report] could not count the photos:', e.message || e); }
    }
    const out = [];
    for (const values of Object.values((report && report.sections) || {})) {
      if (!values || typeof values !== 'object') continue;
      for (const val of Object.values(values)) {
        if (!Array.isArray(val)) continue;
        for (const p of val) if (p && typeof p === 'object' && !p.blob && typeof p.path === 'string' && p.path) out.push(p);
      }
    }
    return out;
  }
  const hasPath = (p) => typeof p.path === 'string' && !!p.path;
  // Fetches the ones that can be (up to 30 seconds in all, saying how far it
  // has got), keeps what came down on this device, and asks before sending
  // without any still missing. Starts on Wait, so a reflex Enter sends nothing.
  async function okToSendWithoutPhotos(jobId, job, report) {
    let missing = photosNotHere(job, report);
    if (!missing.length) return true;
    // v222 review: the background download (sync.js) saves pictures to this
    // device without telling the open report, which was read when it was
    // opened. What it has saved since is taken from the stored copy first,
    // so those are neither downloaded again nor called missing, and the PDF
    // (drawn from the open report) has them.
    try {
      const stored = await DB.getReport(jobId);
      const held = new Map();
      for (const values of Object.values((stored && stored.sections) || {})) {
        for (const val of Object.values(values || {})) {
          if (!Array.isArray(val)) continue;
          for (const e of val) {
            if (!e || typeof e !== 'object' || !e.blob) continue;
            if (e.path) held.set(`path:${e.path}`, e.blob);
            if (e.id) held.set(`id:${e.id}`, e.blob);
          }
        }
      }
      for (const p of missing) {
        const blob = (p.path && held.get(`path:${p.path}`)) || (p.id && held.get(`id:${p.id}`));
        if (blob) p.blob = blob;
      }
    } catch (e) { console.warn('[report] could not read the stored photos:', e.message || e); }
    missing = photosNotHere(job, report);
    if (!missing.length) return true;
    const fetchable = missing.filter(hasPath);
    if (fetchable.length && window.Media && typeof window.Media.downloadBlob === 'function' && navigator.onLine !== false) {
      const total = fetchable.length;
      const until = Date.now() + 30000;
      const got = new Map();
      let done = 0;
      const say = () => toast(total === 1 ? 'Downloading a photo for the report…' : `Downloading photos for the report: ${done} of ${total}…`);
      say();
      // The toast hides after a couple of seconds; this keeps it up.
      const keepUp = setInterval(say, 2000);
      try {
        for (const p of fetchable) {
          const left = until - Date.now();
          if (left <= 0) break;
          let timer = null;
          const blob = await Promise.race([
            Promise.resolve().then(() => window.Media.downloadBlob(p.path)).catch(() => null),
            new Promise((resolve) => { timer = setTimeout(() => resolve(null), left); }),
          ]);
          clearTimeout(timer);
          done++;
          if (blob) { p.blob = blob; got.set(p.path, blob); }
        }
      } finally {
        clearInterval(keepUp);
      }
      if (got.size) {
        // Kept on this device, on the stored copy as it is now: the same as
        // the background download would have done (no edit, no re-upload).
        try {
          const stored = await DB.getReport(jobId);
          if (stored && stored.sections) {
            for (const values of Object.values(stored.sections)) {
              for (const val of Object.values(values || {})) {
                if (!Array.isArray(val)) continue;
                for (const e of val) if (e && typeof e === 'object' && !e.blob && got.has(e.path)) e.blob = got.get(e.path);
              }
            }
            await DB.putReportRaw(stored);
          }
        } catch (e) { console.warn('[report] could not keep the downloaded photos:', e.message || e); }
      }
      missing = photosNotHere(job, report);
      if (!missing.length) return true;
    }
    const n = missing.length;
    const notUp = missing.filter((p) => !hasPath(p)).length;
    const them = n === 1 ? 'it' : 'them';
    const count = n === 1 ? '1 photo' : `${n} photos`;
    const why = !notUp
      ? `${n === 1 ? 'has' : 'have'} not downloaded to this device yet`
      : notUp === n
        ? `${n === 1 ? 'has' : 'have'} not been uploaded yet from the phone ${n === 1 ? 'it was' : 'they were'} taken on`
        : `${n === 1 ? 'is' : 'are'} not on this device yet (${n - notUp} still downloading, ${notUp} not uploaded yet from the phone ${notUp === 1 ? 'it was' : 'they were'} taken on)`;
    const todo = notUp
      ? 'The technician\'s phone sends them once it has signal and Scope is open. Wait and tap Send again later'
      : 'Check you have signal, wait a minute and tap Send again';
    // A question already on screen (one opened during the download) means
    // this one cannot be shown: say so rather than stop without a word.
    if (document.querySelector('body > .app-dialog')) {
      toast(`Not sent: ${count} ${n === 1 ? 'is' : 'are'} not on this device yet. Close the open question and tap Send again.`);
      return false;
    }
    return !!(await askConfirm(
      `${count} on this report ${why}, so the PDF would go to the client without ${them}. ${todo}, or send it without ${them}.`,
      { title: `${count} ${notUp === n ? 'not uploaded yet' : 'still downloading'}`, okLabel: `Send without ${them}`, cancelLabel: 'Wait', startOnCancel: true }
    ));
  }

  // Emails the finalized report's PDF to the client, prefilled with the
  // job's saved clientEmail if there is one. Cancelling (or leaving it
  // blank) skips sending entirely — this is a real message to a real
  // client, so it's always an explicit per-report confirmation, never
  // silent/automatic.
  let reportSending = false;
  // v222: one Send at a time from the first tap until the send sheet opens.
  // The checks before it wait (the subcontractor question, downloading
  // photos), and a second tap in that time ran them all again: two downloads,
  // two questions. Cleared as the sheet opens (emailReportNow).
  // v226 (CODEB-1, bug hunt on v225): what comes back after a wait (an email
  // sent, a delivery checked) is written onto a fresh copy of THAT job's
  // report as stored now, never onto whichever report is open by then, and
  // never over what was saved meanwhile. If it is still the one open, the
  // screen takes the saved copy, so a later save there keeps the stamp.
  // Resolves { saved, shown } (shown: still open here), or null when the
  // report is gone.
  async function stampReport(jobId, change) {
    const fresh = await DB.getReport(jobId);
    if (!fresh) return null;
    change(fresh);
    const saved = await DB.saveReport(fresh);
    const shown = currentJobId === jobId && !!currentReport && currentReport.jobId === jobId;
    if (shown) currentReport = saved;
    return { saved, shown };
  }

  let reportSendBusy = false;
  async function emailReport(jobId) {
    if (reportSending) { toast('Already sending the report…'); return; }
    if (reportSendBusy) { toast('Getting the report ready to send…'); return; }
    reportSendBusy = true;
    try { return await emailReportNow(jobId); } finally { reportSendBusy = false; }
  }
  async function emailReportNow(jobId) {
    // v218 (F12): a subcontractor's report nobody has checked asks first.
    if (!await okToSendUnchecked(await DB.getJob(jobId).catch(() => null), currentReport)) return;
    // v198: the demo shows the email the client would get, and sends nothing.
    // v212: after the same send sheet, listing everyone it would have gone to.
    if (window.IS_DEMO && window.DemoSend) {
      try {
        const job = await DB.getJob(jobId);
        const cd = (currentReport && currentReport.sections && currentReport.sections.clientDetails) || {};
        const title = reportTitleFor(job.jobType, currentReport);
        const address = cd.propertyAddress || job.address;
        reportSendBusy = false; // the sheet keeps itself to one (send-sheet.js)
        const who = window.SendSheet ? await askWhoToSend(job, title, address) : { to: job.clientEmail || '', extras: [], officeCopy: false };
        if (!who) return;
        if (window.SendSheet) await window.SendSheet.rememberOnJob(job, who).catch(() => null);
        await window.DemoSend.reportEmail({ job, title, address, serviceDate: cd.inspectionDate, who });
      } catch (e) { toast('The sample email could not be shown.'); }
      return;
    }
    if (!window.EmailService) { toast('Email sending is not set up.'); return; }
    // v222: photos that have not come down to this device yet are fetched
    // now; any still missing are named before the send sheet, not left out
    // of the client's PDF without a word. The download leaves the screen in
    // use: a report closed or another opened meanwhile is not sent (the job
    // is read by id, the report is whichever is open, so the two would not
    // match: one report's PDF to another job's client).
    const reportAtTap = currentReport;
    const jobAtTap = await DB.getJob(jobId).catch(() => null);
    if (!jobAtTap) { toast('Could not find this job.'); return; }
    if (!await okToSendWithoutPhotos(jobId, jobAtTap, reportAtTap)) return;
    if (currentJobId !== jobId || currentReport !== reportAtTap || (viewReport && viewReport.classList.contains('hidden'))) {
      toast('Not sent: the report was closed before it was ready. Open it and tap Send again.');
      return;
    }
    // v226 (CODEB-1, bug hunt on v225): the report being sent is the one open
    // NOW, held from here on. Everything after this waits (the sheet, the
    // PDF, the email server), and meanwhile Back and another report could be
    // opened: report B was stamped as emailed with A's client address on it,
    // and A stayed unsent. Every later step reads `report`, never whichever
    // report is open by then.
    let report = currentReport;
    try {
      const job = await DB.getJob(jobId);
      const cdNow = (report && report.sections && report.sections.clientDetails) || {};
      // The checks are done: from here the send sheet keeps itself to one,
      // and a Send tapped again just after it is put away opens it again.
      reportSendBusy = false;
      const who = await askWhoToSend(job, reportTitleFor(job.jobType, report), cdNow.propertyAddress || job.address || '');
      if (!who || !who.to) return;
      if (currentJobId !== jobId) {
        toast('Not sent: another report was opened. Open this one and tap Send again.');
        return;
      }
      // The same report, as this screen holds it now (a photo filed or a
      // sync while the sheet was up hands the screen a newer copy of it).
      if (currentReport && currentReport.jobId === jobId) report = currentReport;
      const recipientEmail = who.to;
      reportSending = true;

      // toast() auto-hides after ~2.2s, but PDF generation + uploading a
      // multi-MB attachment over a real mobile connection can genuinely take
      // much longer than that — re-toast on an interval so the message
      // doesn't vanish while it's still working and get mistaken for a hang.
      toast('Generating PDF and sending…');
      let waitedSeconds = 0;
      const keepAlive = setInterval(() => {
        waitedSeconds += 3;
        toast('Still sending the report… (' + waitedSeconds + 's)');
      }, 3000);
      let sendResult;
      // v234: what the email carried (kept-copies.js emailNote), for its history line.
      let emailedNote = null;
      try {
        // v234 review (R2-1, R2-2): a copy still being drawn for this report
        // is waited for, so the email names it; a subcontractor's report
        // with no copy yet gets its copy as reviewed first (their phone
        // keeps none, and sending it is the business reviewing it).
        if (window.KeptCopies && window.KeptCopies.enabled()) {
          try {
            if (jobIsSubcontractors(job)) await window.KeptCopies.keepNow(jobId, 'reviewed');
            await window.KeptCopies.idle(jobId);
          } catch (e) { console.warn('[report] kept copy before the email:', (e && e.message) || e); }
        }
        const pdfBlob = await generateReportPdfBlob(job, report);
        if (window.KeptCopies) emailedNote = await window.KeptCopies.emailNote(report, pdfBlob);
        const clientDetails = report.sections.clientDetails || {};
        sendResult = await window.EmailService.sendReportEmail({
          recipientEmail: recipientEmail.trim(),
          recipientName: clientDetails.clientName || job.name,
          jobName: job.name,
          jobType: job.jobType,
          documentTitle: reportTitleFor(job.jobType, report),
          // v207 (Formitize comparison): the property and the service date
          // go in the subject and the PDF's name, so an agent with twenty of
          // these can tell them apart (supabase/functions/_shared/report-email-names.js).
          propertyAddress: clientDetails.propertyAddress || job.address || '',
          serviceDate: clientDetails.inspectionDate || '',
          pdfBlob,
          // v212: the others, and whether the office gets a copy. Only sent
          // when there are some (email.js), so a send to the client alone is
          // the request it always was.
          extraEmails: who.extras || [],
          officeCopy: who.officeCopy === true,
        });
      } finally {
        clearInterval(keepAlive);
      }
      // What happened to each address (v212). A server older than v212 sent
      // to the client only: said so, never that the others went.
      const out = window.SendSheet
        ? window.SendSheet.outcome(sendResult, who)
        : { clientId: (sendResult && sendResult.id) || '', sends: [], failed: [] };
      // The id Resend hands back is the only way to ever ask "did this
      // arrive" later — see check-email-status. Saved on the report itself
      // (not the job) since a job can be re-emailed as its report changes,
      // and each send overwrites the last. emailProviderId stays the
      // client's (what every older screen and sync reads); emailSends (v212)
      // is one line per address it went to.
      if (out.clientId) {
        // v226 (CODEB-1): stamped on a fresh copy of the report that was
        // sent (by its job), and drawn again only if it is still the one open.
        const stamped = await stampReport(jobId, (r) => {
          r.emailProviderId = out.clientId;
          r.emailedAt = Date.now();
          r.emailStatus = 'sent';
          r.emailSends = out.sends.map((s) => ({ ...s, status: 'sent' }));
          // Sending a subcontractor's report to the client is the business
          // having reviewed it (v166).
          const subReviewedNow = jobIsSubcontractors(job) && !!r.finalizedAt;
          if (subReviewedNow) {
            appendAudit(r, { event: 'reviewed', of: r.finalizedAt, via: 'sent to the client' });
          }
          // v234: which kept copy the email's PDF was drawn from, and the
          // SHA-256 of the file it carried. Not an amendment.
          if (emailedNote && r.finalizedAt) appendAudit(r, { ...emailedNote, afterFinalize: false });
        });
        // v218 (B18): the business's copy for the client page, now it is
        // sent. v225: for every job, not only a subcontractor's: the client
        // just received this version, so their link shows it too.
        refreshPortalCopy(jobId).catch((err) => console.warn('[report] could not back up the report PDF:', err.message || err));
        if (stamped && stamped.shown) renderSectionList();
      }
      // Kept on the job for the next send of it, or its invoice (v212).
      if (window.SendSheet) await window.SendSheet.rememberOnJob(job, who).catch(() => null);
      if (window.SendSheet) await window.SendSheet.tell('report', out);
      else toast('Report emailed to ' + recipientEmail.trim());
    } catch (err) {
      console.error('[report] email send failed:', err);
      toast('Could not email the report: ' + (err.message || err));
    } finally {
      reportSending = false;
    }
  }

  // DELIBERATE, KEEP: Foreman is a companion app Tal is building; this hook
  // is the join between them, not leftover scaffolding. It looks dormant
  // because it no-ops unless the technician has a Foreman workspace.
  //
  // Cross-app hook (optional, non-blocking): Foreman and Scope now
  // share one Supabase project (own `foreman` schema, same login) — see the
  // plan's "shared login + cross-app talk" addendum. If this technician
  // also has a Foreman workspace, offer to drop a follow-up task there.
  // Wrapped so any failure (not signed in, offline, Foreman schema not set
  // up yet) never affects report finalization, which already succeeded above.
  async function offerForemanFollowUpTask(jobId) {
    try {
      if (!window.supabaseClient || !window.Sync || !window.Sync.currentUserId()) return;
      const uid = window.Sync.currentUserId();
      const { data: membership } = await window.supabaseClient
        .schema('foreman').from('memberships').select('org_id').eq('user_id', uid).limit(1).maybeSingle();
      if (!membership) return;

      const job = await DB.getJob(jobId);
      const who = job.clientEmail || job.clientPhone || job.name;
      if (!await askConfirm(`Also add a Foreman task to send this report to ${who}?`,
        { title: 'Add a Foreman task?', okLabel: 'Add task' })) return;

      await window.supabaseClient.schema('foreman').from('tasks').insert({
        org_id: membership.org_id,
        title: `Send signed report to ${who}`,
        description: `Job: ${job.name}${job.address ? ` (${job.address})` : ''}`,
        status: 'todo',
        source: 'manual',
        created_by: uid,
      });
      toast('Added to Foreman');
    } catch (e) {
      console.warn('[report] Foreman follow-up task skipped:', e.message || e);
    }
  }

  reportExportBtn.addEventListener('click', (e) => exportPdf(e));

  // ---------- Section editor ----------
  // Inspector Details defaults used to be a table in this file, keyed by
  // email address, with one technician in it. Adding a second meant editing
  // source and deploying. They live on the person's own record now — see
  // org.js and migration 022.

  // Turns a job's assignedTo email into a name worth showing on a job list or
  // a scheduler slot. Never blank: an unrecognised login shows as its email,
  // because "someone" is always more use than nothing on a shared list.
  window.technicianDisplayName = function technicianDisplayName(email) {
    if (!email) return '';
    return window.Org ? window.Org.nameFor(email) : email;
  };

  // Merges AI-suggested values into pendingSectionValues, same rule
  // everywhere: only replaces a field that's still empty or still sitting
  // at its untouched schema default, flagging it in aiAppliedFieldIds so
  // renderField can mark it. Shared by report-level AI Draft suggestions
  // (openSectionEditor) and single-section photo-triggered suggestions
  // (applySectionPhotoAiResults below).
  //
  // v207 (Formitize comparison): `onlyIds` limits it to the fields on the
  // screen. In the one-at-a-time Finish step the screen shows one question,
  // and Next saves the whole section: a suggestion for a question that was
  // never shown (the PPE, the wind) was saved with it, and that question
  // then stopped being asked. A field marked `technicianOnly` is never
  // filled from a draft, including one saved before it was taken off the
  // AI's list.
  function applyDraftFieldsToPending(section, draftFieldsForSection, onlyIds) {
    for (const [fieldId, suggestedValue] of Object.entries(draftFieldsForSection || {})) {
      if (onlyIds && !onlyIds.has(fieldId)) continue;
      const current = pendingSectionValues[fieldId];
      const fieldDef = section.fields.find((f) => f.id === fieldId);
      if (fieldDef && fieldDef.technicianOnly) continue;
      const isEmpty = current === undefined || current === null || current === '' ||
        (Array.isArray(current) && current.length === 0);
      // v207 review: or a default since taken away, on a report started while
      // it was there (ReportSchemaUtils.formerDefaultFor): nobody chose it.
      const former = fieldDef && window.ReportSchemaUtils.formerDefaultFor
        ? window.ReportSchemaUtils.formerDefaultFor(fieldDef, currentReport) : undefined;
      const isUntouchedDefault = fieldDef && ((fieldDef.default !== undefined && current === fieldDef.default)
        || (former !== undefined && current === former));
      if ((isEmpty || isUntouchedDefault) && suggestedValue !== undefined && suggestedValue !== null && suggestedValue !== '') {
        // confirmBeforeUse fields are OFFERED, never filled in.
        //
        // A blind trial of 110 reference photographs (see ai-trial/FINDINGS.md)
        // found the model excellent at naming an insect — 29 of 29, and it
        // never once wrongly said live termites were found — and unreliable at
        // reading damage: on photographs of fungal and brown rot it answered
        // "yes" to evidence of termite workings roughly a quarter of the time,
        // then went on to assign a damage severity, a HIGH susceptibility and
        // a recommendation to treat, with fluent and entirely wrong reasoning
        // attached.
        //
        // A pre-filled answer that nobody touches is indistinguishable, in the
        // finished report, from one the technician decided. So for the fields
        // that assert something about the property, the suggestion is shown
        // and the value is left unset. Two things then follow for free: every
        // dependent field stays hidden behind its showIf until the question is
        // actually answered, and because these fields are all required,
        // finalizing is already blocked until a human answers them.
        if (fieldDef && fieldDef.confirmBeforeUse) {
          aiPendingSuggestions[fieldId] = suggestedValue;
          continue;
        }
        pendingSectionValues[fieldId] = suggestedValue;
        aiAppliedFieldIds.add(fieldId);
        aiSuggestedValues[fieldId] = suggestedValue;
      }
    }
  }

  // The fields on the Finish step's screen, or null when the whole section
  // is open (v207): what may be filled in for the technician to check.
  function finishScreenIds(section) {
    if (!finishRun || !window.FinishStep || !section) return null;
    return new Set(window.FinishStep.screenFields(section, finishRun.fieldId).map((f) => f.id));
  }

  // The wind and temperature looked up when Start was tapped (v207), while
  // they still read what the weather service said.
  const WEATHER_FIELDS = { windSpeed: 'windSpeed', windDirection: 'windDirection', temperature: 'temperature' };
  // v210 review: an answer the booked service filled when the report
  // started (the PPE it names, the system a retic refill is for). Said on the
  // row, no tap, so it reads as the service's answer to check and not as the
  // technician's own. Gone once the answer is changed.
  function serviceFillNote(field) {
    if (!field || !currentReport || currentReport.finalizedAt) return '';
    const log = Array.isArray(currentReport.auditLog) ? currentReport.auditLog : [];
    const entry = log.find((e) => e && e.event === 'auto-filled' && e.sectionId === currentSectionId
      && e.fieldId === field.id && /^Service: /.test(String(e.basis || '')));
    if (!entry) return '';
    const now = pendingSectionValues[field.id];
    const shown = Array.isArray(now) ? now.join(', ') : String(now == null ? '' : now);
    if (!shown || shown !== String(entry.to || '')) return '';
    const name = String(entry.basis).replace(/^Service: /, '');
    return field.id === 'ppeUsed'
      ? `Ticked from the ${name} settings. Untick anything you did not wear.`
      : `Filled from the service booked (${name}). Change it if it is different.`;
  }

  function weatherLookupNote(field) {
    const looked = currentReport && currentReport.sections && currentReport.sections.weatherLookup;
    const key = field && WEATHER_FIELDS[field.id];
    if (!looked || !key || currentSectionId !== 'safety') return '';
    const now = pendingSectionValues[field.id];
    if (now === undefined || now === null || now === '' || String(now) !== String(looked[key])) return '';
    return 'From the weather service when Start was tapped. Change it if it was different on site.';
  }

  // ---------- Answers today's product rows already give (v207) ----------
  // Formitize comparison. On a general pest report the methods and areas
  // were ticked again after being ticked on every product, and "applied
  // outdoors with spray?" asked when a concentrate had gone External. They
  // are now ticked from TODAY'S product rows (PestProducts.
  // treatmentFromProducts), only where still blank, and shown marked for
  // the technician to check and change, like an AI suggestion. Never carried
  // from another visit. Nothing is written to the report until it is saved.
  // Emptied when a section opens (openSectionEditor); a field leaves it the
  // moment the technician touches it.
  let productDerivedFieldIds = new Set();
  // What the note on a derived row says, when it is not today's products.
  let derivedWords = {};
  function applyProductDerivedAnswers(section, onlyIds) {
    if (!section || !currentJob || currentJob.jobType !== 'pest_treatment' || !currentReport) return;
    if (currentReport.finalizedAt || !window.PestProducts || !window.PestProducts.treatmentFromProducts) return;
    const rows = ((currentReport.sections || {}).chemicals || {}).products;
    const derived = window.PestProducts.treatmentFromProducts(rows);
    const offer = (fieldId, value) => {
      if (onlyIds && !onlyIds.has(fieldId)) return;
      const field = section.fields.find((f) => f.id === fieldId);
      if (!field) return;
      const current = pendingSectionValues[fieldId];
      const blank = current === undefined || current === null || current === '' || (Array.isArray(current) && !current.length);
      if (!blank) return;
      // In the order the question lists them, so it reads like a hand tick.
      const ordered = Array.isArray(value) && Array.isArray(field.options)
        ? field.options.filter((o) => value.includes(o)) : value;
      if (Array.isArray(ordered) ? !ordered.length : !ordered) return;
      pendingSectionValues[fieldId] = ordered;
      productDerivedFieldIds.add(fieldId);
    };
    if (section.id === 'treatmentDetails') {
      offer('treatmentMethods', derived.treatmentMethods);
      offer('areasTreated', derived.areasTreated);
    }
    // Only ever a Yes: a report with no outdoor concentrate says nothing
    // about whether something else was sprayed outside.
    if (section.id === 'safety' && derived.sprayedOutdoors) offer('appliedOutdoorsWithSpray', 'Yes');
  }

  // v207 review: a tick from today's products that nobody has touched is not
  // yet the technician's answer. Back and the unsaved-work net look at the
  // section without it, so just opening Treatment Details no longer asks
  // "Discard 2 unsaved changes?", and a restored draft never brings ticks
  // back without the line saying where they came from.
  // v226 (bug hunt TAP-7): the name, licence and phone Scope fills into
  // Inspector Details by itself are not the technician's changes while they
  // are still as filled. Back asked "Discard 3 unsaved changes?" on a page
  // nobody touched. Save still keeps them.
  let inspectorPrefill = null; // { fieldId: value } filled when the page opened
  function withoutUntouchedInspectorFill(values) {
    if (!inspectorPrefill || currentSectionId !== 'inspector') return values;
    const committed = (currentReport && currentReport.sections && currentReport.sections.inspector) || {};
    const out = { ...values };
    for (const [id, v] of Object.entries(inspectorPrefill)) {
      if (out[id] !== v) continue; // changed by hand: a change
      if (Object.prototype.hasOwnProperty.call(committed, id)) out[id] = committed[id]; else delete out[id];
    }
    return out;
  }

  function withoutUntouchedTicks(values) {
    if (!productDerivedFieldIds.size) return values;
    const committed = (currentReport && currentReport.sections[currentSectionId]) || {};
    const out = { ...values };
    for (const id of productDerivedFieldIds) {
      if (Object.prototype.hasOwnProperty.call(committed, id)) out[id] = committed[id];
      else delete out[id];
    }
    return out;
  }

  // v207 review: Skip, and the Finish step's back arrow, are not answers. A
  // tick from today's products or an AI suggestion still untouched on the
  // screen is taken back out before the save, so the question stays blank
  // and is asked again. Anything the technician tapped or typed is kept.
  function dropUncheckedFills() {
    const committed = (currentReport && currentReport.sections[currentSectionId]) || {};
    for (const id of new Set([...productDerivedFieldIds, ...aiAppliedFieldIds])) {
      if (Object.prototype.hasOwnProperty.call(committed, id)) pendingSectionValues[id] = committed[id];
      else delete pendingSectionValues[id];
      // Not kept and not corrected either: it was never looked at.
      delete aiSuggestedValues[id];
    }
    productDerivedFieldIds = new Set();
    aiAppliedFieldIds = new Set();
  }

  // Re-renders the currently-open section's fields from the current
  // pendingSectionValues, without resetting it from the saved report (unlike
  // openSectionEditor, which would discard any in-progress unsaved edits —
  // needed so photo-triggered AI suggestions can refresh the visible fields
  // while the technician is still mid-edit on this section).
  function renderCurrentSectionFields() {
    const section = findSection(currentSectionId);
    revokeAllUrls();
    sectionFieldsEl.innerHTML = '';
    if (section.id === 'summary') {
      if (currentJob && currentJob.jobType === 'pest_treatment') renderPestTreatmentSummary();
      else renderSummary();
    } else if (section.id === 'terms') {
      renderFixedTerms();
    } else if (finishRun && window.FinishStep) {
      // One question: the answer that owns this screen and whatever it shows.
      const only = new Set(window.FinishStep.screenFields(section, finishRun.fieldId).map((f) => f.id));
      const where = document.createElement('p');
      where.className = 'finish-where';
      where.textContent = section.title;
      sectionFieldsEl.appendChild(where);
      for (const field of section.fields) {
        if (only.has(field.id)) renderField(field);
      }
      // v214 review: the walk asked for the plan's quoted amount as a typed
      // box and never showed Options and Prices (nothing there is required).
      // With no options yet, one tap goes there; what is typed here is kept.
      const quoteField = section.fields.find((f) => only.has(f.id) && f.quoteFromOptions);
      const P = window.PlanOptions;
      if (quoteField && P && P.isPlan(currentReport) && !P.optionsOfReport(currentReport).length
        && visibleSchema(currentSchema(), currentReport).some((s) => s.id === 'actions')) {
        const fromOptions = document.createElement('button');
        fromOptions.type = 'button';
        fromOptions.id = 'finish-options-btn';
        fromOptions.className = 'btn btn-outline full finish-options';
        fromOptions.textContent = 'Work it out from Options and Prices';
        fromOptions.addEventListener('click', async () => {
          if (!finishRun || finishRun.busy) return;
          finishRun.busy = true;
          let saved = null;
          try { saved = await commitSection(); } catch (e) { toast(DB.describeSaveFailure(e, 'That answer')); }
          if (!saved) { if (finishRun) finishStepEnds(); return; }
          finishRun = null;
          applyFinishChrome();
          if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
          await openSectionEditor('actions');
        });
        sectionFieldsEl.appendChild(fromOptions);
      }
      const whole = document.createElement('button');
      whole.type = 'button';
      whole.id = 'finish-whole-btn';
      whole.className = 'link-btn finish-whole';
      whole.textContent = 'Open the whole section';
      whole.addEventListener('click', () => {
        // The same answers, every question of the section, the usual Save.
        // v207 review: the ticks from today's products and the AI suggestions
        // for the questions that were NOT on this screen were held back while
        // one question showed; the whole section offers them, as it did
        // before. The question that was on screen is left as the technician
        // left it (unticking everything there must not tick it again).
        const rest = new Set(section.fields.map((f) => f.id).filter((id) => !only.has(id)));
        finishRun = null;
        applyProductDerivedAnswers(section, rest);
        const draftFields = (currentReport.aiDraft && currentReport.aiDraft.draftFields
          && currentReport.aiDraft.draftFields[section.id]) || {};
        applyDraftFieldsToPending(section, draftFields, rest);
        applyFinishChrome();
        renderSectionHeader(section);
        renderCurrentSectionFields();
      });
      sectionFieldsEl.appendChild(whole);
    } else {
      for (const field of section.fields) {
        renderField(field);
      }
    }
    sectionFieldsEl.classList.toggle('finish-fields', !!finishRun);
    // v212: the refill record's two totals follow its fill point rows.
    if (section.id === 'reticRefill' && window.SystemRecords) window.SystemRecords.syncWorkedOut(sectionFieldsEl, pendingSectionValues);
    // v214: the plan's quoted amount follows its options, when it has any.
    if (section.id === 'warranty' && window.PlanOptions && window.PlanOptions.isPlan(currentReport)) {
      window.PlanOptions.syncQuoteBox(sectionFieldsEl, pendingSectionValues, currentReport);
    }
  }

  // Called after a triggersAiFill photos field's background analysis
  // completes. Only applies if the technician is still looking at that same
  // section (otherwise it'd be a surprising change to a screen they've
  // already left) — the result isn't lost, it's still sitting in
  // currentReport.aiDraft for next time that section opens.
  async function applySectionPhotoAiResults(sectionId, draftFieldsForSection) {
    if (currentSectionId !== sectionId) return;
    const section = findSection(sectionId);
    applyDraftFieldsToPending(section, draftFieldsForSection, finishScreenIds(section));
    renderCurrentSectionFields();
    toast('AI suggestions added below from your photos — review and adjust as needed');
  }

  // Takes a working copy of a section's saved values, deep enough that
  // editing it can't reach back into currentReport. A plain spread only
  // copies the top level, so arrays of objects (productList entries, photo
  // lists) stayed shared by reference — editing one then pressing Back to
  // discard still mutated the saved report, and the change got written out
  // by the next unrelated section save. Photo entries hold Blobs, which
  // structuredClone/JSON would either duplicate wastefully or destroy, so
  // arrays are cloned one level down and their non-photo objects copied.
  function cloneSectionValues(values) {
    const out = {};
    for (const [fieldId, value] of Object.entries(values || {})) {
      if (Array.isArray(value)) {
        out[fieldId] = value.map((entry) => (
          entry && typeof entry === 'object' && !('blob' in entry) ? { ...entry } : entry
        ));
      } else {
        out[fieldId] = value;
      }
    }
    return out;
  }

  // ---------- Section autosave ----------
  // Save/discard is a deliberate model — pendingSectionValues is a scratch
  // copy, and nothing touches the report until the technician chooses to
  // commit it. That is the right model for "did I mean to change this
  // answer", but it did nothing for the much more common way work actually
  // gets lost in the field: the phone locks, a call comes in and the OS
  // reclaims a backgrounded tab, the battery dies — none of which go through
  // the back arrow at all, so the discard-confirm never gets a chance to
  // fire. This autosaves the scratch copy to its own local-only store, and
  // offers it back the next time the section is opened.
  //
  // Photo/image values are deliberately excluded. They're either already
  // durable elsewhere (a capture is written to IndexedDB the instant the
  // shutter fires, independent of this section entirely) or captured in one
  // fast, atomic gesture (a signature, a flattened sketch) with nowhere near
  // the multi-minute exposure a typed paragraph has — so re-writing a
  // multi-megabyte blob or data URL into a draft every few seconds would be
  // pure cost for a risk that barely exists.
  function draftableValues(values) {
    const out = {};
    for (const [fieldId, value] of Object.entries(values || {})) {
      if (Array.isArray(value) && value.some((v) => v && typeof v === 'object' && 'blob' in v)) continue;
      if (typeof value === 'string' && value.startsWith('data:image/')) continue;
      // v243 review (R1-2): the builder's plan's marks go with its pictures,
      // which a draft never keeps: a restored draft would print one picture
      // with another's lengths. Kept together, or not at all.
      if (typeof value === 'string' && value.startsWith('{"plan":1')) continue;
      out[fieldId] = value;
    }
    return out;
  }

  let autosaveTimer = null;
  const AUTOSAVE_INTERVAL_MS = 20000;
  // v226 (OFF-2): unsaved work found when the section opened, and neither
  // restored nor discarded (Back, Esc or a tap outside the question): kept
  // on the phone until the person decides. { jobId, sectionId, values }.
  let heldDraft = null;
  const heldDraftHere = () => (heldDraft && currentReport && heldDraft.jobId === currentReport.jobId
    && heldDraft.sectionId === currentSectionId ? heldDraft : null);
  // Leaving the section (saved, or Back): unsaved work kept for later stays
  // on the phone for the next time, while it still differs from what is
  // saved; otherwise there is nothing left to keep.
  // v226 review (R1, NEW-1, RM226-1): `savedFieldIds` are the boxes the
  // person changed and saved just now. Those are final: the old words kept
  // for later are dropped for them, so Restore can never put them back over
  // what was saved. Only boxes that still differ from what is saved stay,
  // and they keep the time they were typed (it was "now" after every save,
  // so old work read as "unsaved work from just now").
  function leaveDraftBehind(jobId, sectionId, savedFieldIds) {
    const held = heldDraft && heldDraft.jobId === jobId && heldDraft.sectionId === sectionId ? heldDraft : null;
    heldDraft = null;
    const section = findSection(sectionId);
    const committed = currentReport && currentReport.jobId === jobId ? currentReport.sections[sectionId] : null;
    if (held && section) {
      const saved = new Set(savedFieldIds || []);
      const rest = {};
      for (const [fieldId, value] of Object.entries(held.values || {})) if (!saved.has(fieldId)) rest[fieldId] = value;
      const still = {};
      for (const c of diffSection(section, committed, { ...committed, ...rest })) {
        if (c.fieldId in rest) still[c.fieldId] = rest[c.fieldId];
      }
      if (Object.keys(still).length) {
        return DB.saveSectionDraft(jobId, sectionId, still, held.savedAt).catch(() => {});
      }
    }
    return DB.deleteSectionDraft(jobId, sectionId).catch(() => {});
  }

  async function autosaveDraftNow() {
    if (!currentReport || !currentSectionId) return;
    // v207 review: untouched ticks from today's products are not unsaved work,
    // nor is a client name or date filled in for signing.
    const draft = draftableValues(withoutUntouchedInspectorFill(withoutUnsignedPrefill(withoutUntouchedTicks(pendingSectionValues), { forDraft: true })));
    if (!Object.keys(draft).length) return;
    // Nothing unsaved means nothing to preserve. Writing a draft identical to
    // what is already committed is not just wasted work: it is how a draft the
    // technician explicitly declined to restore comes back, because declining
    // deletes the draft and then this timer writes the same values straight
    // back under the same key. "Discarded for good" has to survive the next
    // tick of the clock to mean anything.
    const section = findSection(currentSectionId);
    if (section && !draftDiffersFromCommitted(section, currentReport.sections[currentSectionId], draft)) return;
    // v226 (OFF-2): unsaved work kept for later (see openSectionEditor) is
    // kept under what is typed now: only the boxes changed now replace it.
    let toKeep = draft;
    const held = heldDraftHere();
    if (held && section) {
      toKeep = { ...held.values };
      for (const c of diffSection(section, currentReport.sections[currentSectionId], { ...currentReport.sections[currentSectionId], ...draft })) {
        if (c.fieldId in draft) toKeep[c.fieldId] = draft[c.fieldId];
      }
    }
    try {
      await DB.saveSectionDraft(currentReport.jobId, currentSectionId, toKeep);
    } catch (e) {
      // A failed autosave must never surface as an error interrupting an
      // inspection — it's a safety net under the real save flow, not a
      // replacement for it. Silently trying again on the next tick is the
      // right failure mode.
      console.warn('[report] section autosave failed:', e.message || e);
    }
  }

  function startAutosave() {
    stopAutosave();
    autosaveTimer = setInterval(autosaveDraftNow, AUTOSAVE_INTERVAL_MS);
  }

  function stopAutosave() {
    if (autosaveTimer) { clearInterval(autosaveTimer); autosaveTimer = null; }
    clearTimeout(typedDraftTimer);
    typedDraftTimer = null;
  }

  // Also a second after typing stops (v211, button-mash L6): a reload or
  // "Update now" within the 20 seconds lost what was just typed. Only this
  // phone's draft store, never the report itself.
  let typedDraftTimer = null;
  if (viewReportSection) {
    const typedSoon = () => {
      if (!autosaveTimer) return; // no section open for editing
      clearTimeout(typedDraftTimer);
      typedDraftTimer = setTimeout(() => { typedDraftTimer = null; if (autosaveTimer) autosaveDraftNow(); }, 1000);
    };
    viewReportSection.addEventListener('input', typedSoon);
    viewReportSection.addEventListener('change', typedSoon);
  }

  // Covers the case a timer never gets a chance to: the tab is backgrounded
  // (app switched away from, phone locked) a few seconds after a technician
  // finishes typing but before the next tick — exactly the moment a mobile
  // OS is most likely to decide to reclaim the page.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !viewReportSection.classList.contains('hidden')) autosaveDraftNow();
  });

  // A draft that merely repeats what's already committed isn't work to
  // recover — it's noise from a section that was opened, looked at, and
  // left alone. Only a real difference is worth interrupting for.
  function draftDiffersFromCommitted(section, committed, draftValues) {
    return diffSection(section, committed, { ...committed, ...draftValues }).length > 0;
  }

  async function openSectionEditor(sectionId, opts) {
    const cameFrom = visibleViewId();
    // Every way in except the Finish step itself is the whole section.
    if (!(opts && opts.finish)) finishRun = null;
    // v229: set again by Check and sign once it has opened this.
    sectionReturnToCheck = null;
    afterSectionSave = null;
    sectionSaveBtn.textContent = SECTION_SAVE_LABEL;
    keepSignature = null;
    offerTypeChoice = !!(opts && opts.offerType);
    currentSectionId = sectionId;
    const section = findSection(sectionId);
    pendingSectionValues = cloneSectionValues(currentReport.sections[sectionId]);
    bindSectionValues();

    heldDraft = null;
    const draft = await DB.getSectionDraft(currentReport.jobId, sectionId).catch(() => null);
    // Put off once in this Finish step: the next question of the same
    // section does not ask again (it is still offered the next time the
    // section is opened on its own).
    const putOff = draft && finishRun && finishRun.deferredDraft === `${currentReport.jobId}::${sectionId}::${draft.savedAt}`;
    if (putOff && draft.values && draftDiffersFromCommitted(section, currentReport.sections[sectionId], draft.values)) {
      heldDraft = { jobId: currentReport.jobId, sectionId, values: draft.values, savedAt: draft.savedAt };
    } else if (draft && draft.values && draftDiffersFromCommitted(section, currentReport.sections[sectionId], draft.values)) {
      const when = new Date(draft.savedAt).toLocaleString([], { hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' });
      // v226 (OFF-2, bug hunt on v225): only "Discard it" throws the work
      // away. Back, Esc or a tap outside the question used to count as
      // Cancel, and deleted it for good; now they mean "decide later": the
      // work is kept, and offered again the next time this section opens.
      const choice = await askConfirm(
        `This section has unsaved work from ${when} that was never saved — the app closed or was interrupted before you finished. `
        + 'Restore it and pick up where you left off?',
        { title: 'Unsaved work found', okLabel: 'Restore it', cancelLabel: 'Discard it', dismissValue: null }
      );
      if (choice === true) {
        pendingSectionValues = { ...pendingSectionValues, ...draft.values };
        bindSectionValues();
      } else if (choice === false) {
        await DB.deleteSectionDraft(currentReport.jobId, sectionId).catch(() => {});
      } else {
        heldDraft = { jobId: currentReport.jobId, sectionId, values: draft.values, savedAt: draft.savedAt };
        if (finishRun) finishRun.deferredDraft = `${currentReport.jobId}::${sectionId}::${draft.savedAt}`;
        toast('Your unsaved work is kept. It will be offered again next time you open this section.');
      }
    }
    startAutosave();

    inspectorPrefill = null;
    if (sectionId === 'inspector') {
      // From the signed-in technician's own profile, not a lookup table in
      // this file. Adding a second technician used to mean a deploy.
      const defaults = window.Org ? window.Org.inspector() : null;
      if (defaults) {
        for (const [fieldId, value] of Object.entries(defaults)) {
          if (!value) continue;
          const current = pendingSectionValues[fieldId];
          const isEmpty = current === undefined || current === null || current === '';
          if (isEmpty) {
            pendingSectionValues[fieldId] = value;
            // v226 (TAP-7): remembered, so Back does not call it a change.
            (inspectorPrefill || (inspectorPrefill = {}))[fieldId] = value;
          }
        }
      }
    }
    // v207: the client's name (and on the agreement, today's date) ready for
    // the client to sign. Not saved unless they do (withoutUnsignedPrefill).
    prefillBeforeSigning(section);
    // v207 (group C): which interval the next visit date was worked out from.
    noteNextDueInterval();

    // Pre-fill any AI-suggested value for fields the technician hasn't
    // genuinely answered yet — either still empty, or still sitting at the
    // schema's generic typical default (see defaultValuesForSection in
    // report-schema.js). A real human edit away from the default is never
    // overwritten; only untouched fields get the AI's evidence-based value,
    // flagged via aiAppliedFieldIds so renderField can mark them, cleared
    // the moment the technician actually touches that field.
    aiAppliedFieldIds = new Set();
    aiSuggestedValues = {};
    aiPendingSuggestions = {};
    aiDeclinedFieldIds = new Set();
    productDerivedFieldIds = new Set();
    derivedWords = {};
    // Today's product rows first (v207): they are the technician's own
    // record, so a photo guess never gets in ahead of them.
    applyProductDerivedAnswers(section, finishScreenIds(section));
    // v214 review: "What we will do" starts ticked from Proposed Management
    // (plan-options.js ticksFromProposal), the first time it is opened. Held
    // like the ticks from today's products: said on the row, and Back with
    // nothing touched does not ask about unsaved changes.
    if (sectionId === 'actions' && !currentReport.finalizedAt && pendingSectionValues.ourActions === undefined
      && window.PlanOptions && typeof window.PlanOptions.ticksFromProposal === 'function') {
      const ticks = window.PlanOptions.ticksFromProposal(currentReport.sections.proposedWorks);
      if (ticks.length) {
        pendingSectionValues.ourActions = ticks;
        productDerivedFieldIds.add('ourActions');
        derivedWords.ourActions = 'Ticked from Proposed Management. Check it and change it if needed.';
      }
    }
    const aiFieldsForSection = (currentReport.aiDraft && currentReport.aiDraft.draftFields && currentReport.aiDraft.draftFields[sectionId]) || {};
    applyDraftFieldsToPending(section, aiFieldsForSection, finishScreenIds(section));

    renderSectionHeader(section);
    applyFinishChrome();
    renderCurrentSectionFields();

    // v260: the section takes a moment to open. If the person went somewhere
    // else meanwhile (Back, another screen), they stay there: it used to open
    // on top of that screen, both showing at once.
    const now = visibleViewId();
    if (cameFrom && now && now !== cameFrom && !['view-report', 'view-report-section'].includes(now)) return;
    hide(viewReport);
    if (viewCheckSign) hide(viewCheckSign);
    show(viewReportSection);
  }

  // The editor's title. In the Finish step it counts what is left instead of
  // naming a section, because the question is the thing on screen.
  function renderSectionHeader(section) {
    if (finishRun && finishRun.only) {
      sectionTitleEl.textContent = 'Check and sign';
      sectionSubtitleEl.textContent = 'Answer it, then Save. The arrow goes back without changing it.';
      return;
    }
    if (finishRun) {
      const open = finishQuestions().filter((q) => !finishRun.skipped.has(q.key));
      const left = open.length;
      // "Last question" only when this screen is the one that is left: Back
      // can show a question that is already answered.
      const hereIsOpen = open.some((q) => q.sectionId === section.id && q.fieldId === finishRun.fieldId);
      sectionTitleEl.textContent = !left ? 'All answered'
        : (left === 1 && hereIsOpen ? 'Last question' : `${left} question${left === 1 ? '' : 's'} left`);
      // v198: a skipped question drops out of this count, so the line under
      // it says so. Without it, Skip looked like it had answered something.
      const skippedOpen = finishQuestions().filter((q) => finishRun.skipped.has(q.key)).length;
      sectionSubtitleEl.textContent = skippedOpen
        ? `One at a time. ${skippedOpen} skipped: ${skippedOpen === 1 ? 'it stays' : 'they stay'} on the report's list to answer later.`
        : 'One at a time. Skip any you cannot answer yet.';
      return;
    }
    // The same number the list shows (v163): the list counts the sections on
    // screen, and the header used the schema's fixed number, so "11. Client
    // Acknowledgement" opened as "13. Client Acknowledgement".
    const shownSections = visibleSchema(currentSchema(), currentReport);
    const shownAt = shownSections.findIndex((s) => s.id === section.id);
    sectionTitleEl.textContent = `${shownAt >= 0 ? shownAt + 1 : section.number}. ${section.title}`;
    sectionSubtitleEl.textContent = section.subtitle || '';
  }

  // ---------- The Finish step (v169) ----------
  // After the walk: only what is still unanswered, one question per screen,
  // each answer saved as it is given. It is the section editor showing one
  // question instead of a section, so everything the editor does (the audit
  // trail, AI offers, required photos, common comments, the unsaved-work net)
  // works the same here. The grouping into questions is finish-step.js.
  function finishQuestions() {
    if (!window.FinishStep || !currentReport) return [];
    return window.FinishStep.questions(currentSchema(), currentReport);
  }

  // Skip and Next replace "Save & Back to Report" while the step is open.
  // Built here rather than in index.html, for the reason renderPreflight gives.
  function applyFinishChrome() {
    const on = !!finishRun;
    let bar = document.getElementById('finish-bar');
    if (!bar && sectionSaveBtn && sectionSaveBtn.parentNode) {
      bar = document.createElement('div');
      bar.id = 'finish-bar';
      bar.className = 'finish-bar hidden';
      const skip = document.createElement('button');
      skip.type = 'button';
      skip.id = 'finish-skip-btn';
      skip.className = 'btn btn-secondary';
      skip.textContent = 'Skip';
      // v226 review (NEW-2): while one step is still being saved and the
      // next question drawn, Next, Skip and the arrow do nothing. The second
      // tap of a double tap on Next ran Next again on the question just
      // drawn, and said "Still needed" about it before it was read.
      skip.addEventListener('click', () => { if (finishBusy()) return; noteFinishTap(); finishNext({ skip: true }); });
      const next = document.createElement('button');
      next.type = 'button';
      next.id = 'finish-next-btn';
      next.className = 'btn btn-primary';
      next.textContent = 'Next';
      next.addEventListener('click', () => { if (finishBusy()) return; noteFinishTap(); finishNext(); });
      bar.append(skip, next);
      sectionSaveBtn.parentNode.appendChild(bar);
    }
    if (bar) bar.classList.toggle('hidden', !on);
    // v229: one question opened from Check and sign is saved and goes back
    // there. No Skip: Back is the way out without an answer.
    const only = !!(finishRun && finishRun.only);
    const skipBtn = document.getElementById('finish-skip-btn');
    const nextBtn = document.getElementById('finish-next-btn');
    if (skipBtn) skipBtn.classList.toggle('hidden', only);
    if (nextBtn) nextBtn.textContent = only ? 'Save' : 'Next';
    if (sectionSaveBtn) sectionSaveBtn.classList.toggle('hidden', on);
    viewReportSection.classList.toggle('finish-mode', on);
    sectionBackBtn.setAttribute('aria-label', on ? 'Previous question' : 'Back');
  }

  async function startFinish() {
    if (!currentReport || currentReport.finalizedAt || !window.FinishStep) return;
    finishRun = { fieldId: null, history: [], skipped: new Set(), busy: false };
    await finishGo(-1);
  }

  // The next question after `after` (a FinishStep.position) that has not been
  // skipped; failing that, an earlier one an answer has just added.
  async function finishGo(after) {
    if (!finishRun) return;
    // v229: one question, from Check and sign: answered, so back there.
    if (finishRun.only && finishRun.history.length) { leaveFinish(true); return; }
    const open = finishQuestions().filter((q) => !finishRun.skipped.has(q.key));
    const schema = currentSchema();
    const next = open.find((q) => window.FinishStep.position(schema, q.sectionId, q.fieldId) > after) || open[0];
    if (!next) { leaveFinish(true); return; }
    await finishShow(next.sectionId, next.fieldId);
  }

  // "Needs an answer: ... Or tap Skip." is about the screen it was said on
  // (break-it run, 28 Nov 2026): it stayed up for its few seconds after Next,
  // so it read as a complaint about the new question nobody had touched yet,
  // and after the answer was given it still said it was missing.
  const FINISH_WARNING_TAG = 'finish-needs-answer';
  // v205: the rows still needing an answer are marked, as well as named.
  function markMissing(fieldIds) {
    if (!viewReportSection) return;
    for (const id of fieldIds || []) {
      const row = viewReportSection.querySelector(`[data-field-row="${CSS.escape(String(id))}"]`);
      if (row) row.classList.add('field-missing');
    }
  }
  function clearFinishWarning() {
    if (window.hideToast) window.hideToast(FINISH_WARNING_TAG);
    if (viewReportSection) viewReportSection.querySelectorAll('.field-missing').forEach((r) => r.classList.remove('field-missing'));
  }
  if (viewReportSection) {
    // An answer clears the message, and the mark on the row it was given in;
    // the other rows stay marked until they are answered too.
    const onAnswer = (ev) => {
      if (!finishRun) return;
      if (window.hideToast) window.hideToast(FINISH_WARNING_TAG);
      const row = ev && ev.target && ev.target.closest ? ev.target.closest('[data-field-row]') : null;
      if (row) row.classList.remove('field-missing');
    };
    viewReportSection.addEventListener('input', onAnswer);
    viewReportSection.addEventListener('change', onAnswer);
  }

  // When the tap that moves the step on was made (an answer, Next, Skip or
  // the arrow back), for the guard below.
  function noteFinishTap() { if (finishRun) finishRun.tapAt = Date.now(); }
  // v226 review (NEW-2): a step (save, then draw the next question) is under
  // way. Never for long: cleared once the question is drawn, or the step
  // stops; and a step that somehow never ends is not waited on for ever.
  const FINISH_BUSY_MAX_MS = 8000;
  function finishBusy() {
    if (!finishRun || !finishRun.busy) return false;
    if (!finishRun.busyAt) finishRun.busyAt = Date.now();
    return Date.now() - finishRun.busyAt < FINISH_BUSY_MAX_MS;
  }
  function finishStepStarts() {
    if (!finishRun) return;
    finishRun.busy = true;
    finishRun.busyAt = Date.now();
  }
  function finishStepEnds(run) {
    const r = run || finishRun;
    if (r) { r.busy = false; r.busyAt = 0; }
  }

  async function finishShow(sectionId, fieldId) {
    if (!finishRun) return;
    clearFinishWarning();
    const tapAt = finishRun.tapAt || 0;
    finishRun.tapAt = 0;
    finishRun.fieldId = fieldId;
    finishStepStarts();
    // Guarded from the tap as the new question starts to be drawn, as well
    // as once it is (below): it appears part-way through.
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(tapAt ? { since: tapAt } : undefined);
    const run = finishRun;
    try {
      await openSectionEditor(sectionId, { finish: true });
    } finally {
      finishStepEnds(run);
    }
    // v211 (button-mash run): the next Yes / No is drawn where the last one
    // was, so the second tap of a slow double tap on "No" answered the next
    // question "No" unseen ("Was a termite nest found?"). Armed as it is drawn,
    // and counted from the tap (v211 review, F1): drawing takes about 300 ms,
    // and counted from then a deliberate answer 600 ms after the last was
    // dropped too.
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(tapAt ? { since: tapAt } : undefined);
    const main = viewReportSection.querySelector('main');
    if (main) main.scrollTop = 0;
    window.scrollTo(0, 0);
  }

  // Next saves what is on screen and moves on. With something still missing
  // it says what, and stays: Skip is the way past a question that cannot be
  // answered yet (the client is not here to sign).
  async function finishNext({ skip } = {}) {
    if (!finishRun || !window.FinishStep) return;
    // (The taps check finishBusy before this; a one-tap answer marks the
    // step busy itself and calls this a moment later.)
    finishStepStarts();
    try {
      await finishNextStep({ skip });
    } finally {
      // Whatever way the step ended (a missing answer, a failed save, the
      // next question drawn, the step left), it is not under way any more.
      if (finishRun) finishStepEnds();
    }
  }
  async function finishNextStep({ skip } = {}) {
    const section = findSection(currentSectionId);
    const here = { sectionId: currentSectionId, fieldId: finishRun.fieldId };
    // v207 review: Skip saved the ticks from today's products (and any AI
    // suggestion) as if they had been checked, and the question was never
    // marked skipped. Untouched ones come out first (dropUncheckedFills).
    if (skip) dropUncheckedFills();
    const errors = window.FinishStep.screenErrors(section, pendingSectionValues, here.fieldId, checkContext());
    if (errors.length && !skip) {
      finishStepEnds();
      // v198: a question already ends in "?", so no full stop after it
      // ("…this property?. Or tap Skip.").
      // v205 (usability audit): every missing answer is named, not "and 2
      // more", and each is marked on the screen so the eye finds it.
      const names = [...new Set(errors.map((er) => {
        // v210 review (seen along the way): a product or station row names
        // the row and what is missing ("Product 2 (Termidor): no area
        // recorded"), not "Products Used" once per gap.
        if (er.kind === 'rowIncomplete' && er.message) return String(er.message).split('. ')[0].replace(/[.\s]+$/, '');
        const f = (section.fields || []).find((x) => x.id === er.fieldId);
        // The label up to any " — " explanation: "Client signature", not the
        // whole clause it agrees to.
        return String((f && f.label) || er.message || '').split(' — ')[0].replace(/\s*\*\s*$/, '').replace(/[.\s]+$/, '');
      }).filter(Boolean))];
      const said = names.length > 1
        ? `Still needed on this screen: ${names.slice(0, -1).join('; ')} and ${names[names.length - 1]}`
        : String(errors[0].message).replace(/[.\s]+$/, '');
      markMissing(errors.map((er) => er.fieldId));
      // v229: one question from Check and sign has no Skip (the arrow goes back).
      const way = finishRun && finishRun.only ? ' Or tap the arrow to leave it.' : ' Or tap Skip.';
      toast(said + (/[?!]$/.test(said) ? way : '.' + way), { tag: FINISH_WARNING_TAG });
      return;
    }
    let saved = null;
    try { saved = await commitSection(); } catch (e) { toast(DB.describeSaveFailure(e, 'That answer')); }
    if (!saved || !finishRun) {
      if (finishRun) finishStepEnds();
      // The screen shows what is now held, if Skip took a tick back out.
      if (skip && finishRun) renderCurrentSectionFields();
      return;
    }
    announceSectionChanges(saved.sectionsBefore, saved.section);
    // v218 review (P7): Skip always counts as skipped. A screen filled by
    // itself (the plan's 'Accepted by' name) had no errors, so it was never
    // marked, and Skip on the last question showed it again and again.
    if (errors.length || skip) finishRun.skipped.add(`${here.sectionId}.${here.fieldId}`);
    finishRun.history.push(here);
    await finishGo(window.FinishStep.position(currentSchema(), here.sectionId, here.fieldId));
  }

  // The header arrow in the Finish step: the question before this one, with
  // what was typed here kept. From the first question it leaves the step.
  async function finishBack() {
    if (!finishRun) return;
    if (finishBusy()) return;
    finishStepStarts();
    try {
      await finishBackStep();
    } finally {
      if (finishRun) finishStepEnds();
    }
  }
  async function finishBackStep() {
    // v207 review: going back is not an answer either (see finishNext).
    if (finishRun) dropUncheckedFills();
    let saved = null;
    try { saved = await commitSection(); } catch (e) { toast(DB.describeSaveFailure(e, 'That answer')); }
    if (!saved || !finishRun) { if (finishRun) renderCurrentSectionFields(); return; }
    const prev = finishRun.history.pop();
    if (prev) await finishShow(prev.sectionId, prev.fieldId);
    else leaveFinish(false);
  }

  function leaveFinish(finished) {
    const skipped = finishRun ? finishRun.skipped.size : 0;
    const only = !!(finishRun && finishRun.only);
    finishRun = null;
    stopAutosave();
    applyFinishChrome();
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    hide(viewReportSection);
    // v229: back to Check and sign, which it was opened from.
    if (only && backToCheckSign()) return;
    renderSectionList();
    show(viewReport);
    const main = viewReport.querySelector('main');
    if (main) main.scrollTop = 0;
    window.scrollTo(0, 0);
    if (!finished) return;
    toast(skipped
      ? `${skipped} question${skipped === 1 ? '' : 's'} skipped. ${skipped === 1 ? 'It is' : 'They are'} still listed here.`
      : 'Every question is answered. Check the report, then sign and finish.');
  }

  // One tap on an answer moves straight on when that answer is all there is
  // on the screen and nothing more is needed. A screen with a comment box, a
  // photo or a follow-up waits for Next.
  function finishTapped(field) {
    if (!finishRun || finishRun.busy || !window.FinishStep) return;
    const section = findSection(currentSectionId);
    if (!section) return;
    const showing = window.FinishStep.screenFields(section, finishRun.fieldId)
      .filter((f) => isFieldVisible(f, pendingSectionValues));
    if (showing.length !== 1 || showing[0].id !== field.id) return;
    if (window.FinishStep.screenErrors(section, pendingSectionValues, finishRun.fieldId, checkContext()).length) return;
    finishRun.busy = true;
    noteFinishTap();
    // Long enough to see the answer light up, short enough not to wait for.
    setTimeout(() => { if (finishRun && finishRun.busy) finishNext(); }, 220);
  }

  // ---------- Check and sign (v229, Option A) ----------
  // Tal, 15 Dec 2026: "go with option A". After the walk, one page in place
  // of the questions one at a time and the report's "Confirm: none found":
  //   1. What the walk filled in: read-only lines, each with why, one tap to
  //      change (the question opens on its own and comes back here).
  //   2. Your answers: chips, one tap each. "None found" for live termites,
  //      a nest, workings, borers and decay is one tap, and that tap is the
  //      technician's confirmation; nothing about timber pests becomes "No"
  //      without it. Anything else still needed (the species when live
  //      termites were found, the owner's permission when something was cut)
  //      is listed under them, exactly when it is needed.
  //   3. Sign: the client (optional), the "I personally inspected" tick, and
  //      Sign and finish with the signature kept on this phone.
  // Anything missing is red on the page, and the first scrolls into view.
  // Answers the walk contradicts (report-assurance.js) are shown at the top
  // in red, each with a one-tap fix. What goes on the page is worked out in
  // finish-step.js (FinishStep.checkSign); this draws it and writes the
  // answers.
  //
  // Only on a walk begun from v229 (its record is stamped `set: 2`): a
  // report whose walk began before keeps the Finish step it began with, as
  // its rows and printout are kept (PhotoChecklists.walkSet). A report typed
  // up with no walk keeps it too.
  function checkSignApplies(report) {
    if (!report || report.finalizedAt || !window.FinishStep || !window.FinishStep.checkSign) return false;
    if ((report.documentType || 'timber_pest_inspection') !== 'timber_pest_inspection') return false;
    const walk = report.sections && report.sections.walkthrough;
    return !!walk && Number(walk.set) >= 2;
  }

  // { jobId, ticked, client: 'now' | 'away' | null, busy, tried } while the
  // page is in use for a job; the tick is never kept from one visit to the
  // page to another job's.
  let checkSign = null;
  let viewCheckSign = null;

  function checkSignModel() {
    const FS = window.FinishStep;
    const mine = window.Org && typeof window.Org.inspector === 'function' ? (window.Org.inspector() || {}) : {};
    return FS.checkSign(currentSchema(), currentReport, {
      today: todayISO(), keptSignature: !!FS.Signature.get(), inspector: mine,
    });
  }

  // "Kept as it is" for an answer that disagrees: in the report's history,
  // so it is not asked again, and the record says who decided.
  function keptClashes(report) {
    const log = (report && Array.isArray(report.auditLog)) ? report.auditLog : [];
    return new Set(log.filter((e) => e && e.event === 'answer-kept').map((e) => e.note));
  }
  function checkSignClashes() {
    const RA = window.ReportAssurance;
    if (!RA || !currentReport) return [];
    const kept = keptClashes(currentReport);
    const found = (RA.contradictions ? RA.contradictions(currentReport, currentJob) : [])
      .concat((RA.disagreements ? RA.disagreements(currentReport, currentJob) : []).map((text) => ({ id: 'judgement', text, fixes: null })));
    return found.filter((c) => !kept.has(c.text));
  }
  // What the report card at the top counts.
  function checkSignLeft() {
    try { return checkSignModel().missingCount + checkSignClashes().length; } catch (e) { return 0; }
  }

  function ensureCheckSignView() {
    if (viewCheckSign && document.body.contains(viewCheckSign)) return viewCheckSign;
    const v = document.createElement('section');
    v.id = 'view-check-sign';
    v.className = 'view hidden check-sign-view';
    v.innerHTML = '<header class="topbar">'
      + '<button id="check-sign-back-btn" class="icon-btn" aria-label="Back to the report">←</button>'
      + '<div class="topbar-title"><h1 id="check-sign-title">Check and sign</h1><span id="check-sign-subtitle" class="subtitle"></span></div>'
      + '<button type="button" class="icon-btn help-q" aria-label="Help">?</button>'
      + '</header><main class="content" id="check-sign-body"></main>';
    // Built here, not in index.html, for the reason renderPreflight gives.
    viewReport.parentNode.insertBefore(v, viewReport.nextSibling);
    v.querySelector('#check-sign-back-btn').addEventListener('click', () => {
      if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
      hide(v);
      if (currentReport) renderSectionList();
      show(viewReport);
      const main = viewReport.querySelector('main');
      if (main) main.scrollTop = 0;
    });
    viewCheckSign = v;
    return v;
  }

  // Opens the page for a job: the report is opened first (it is what Back
  // goes to). A report it does not apply to stays open as the report.
  async function openCheckSign(jobId) {
    if (!jobId) return false;
    await window.ReportUI.openReview(jobId);
    if (currentJobId !== jobId || !checkSignApplies(currentReport)) return false;
    showCheckSignView();
    return true;
  }

  function showCheckSignView() {
    const v = ensureCheckSignView();
    if (!checkSign || checkSign.jobId !== currentJobId) {
      checkSign = { jobId: currentJobId, ticked: false, client: null, busy: false, tried: false };
    }
    hideAllAppViews();
    renderCheckSign();
    show(v);
    const main = v.querySelector('main');
    if (main) main.scrollTop = 0;
    window.scrollTo(0, 0);
  }

  // A question or section opened from the page, saved or backed out of.
  function backToCheckSign() {
    const jobId = sectionReturnToCheck;
    sectionReturnToCheck = null;
    if (!jobId || jobId !== currentJobId || !checkSignApplies(currentReport)) return false;
    showCheckSignView();
    return true;
  }

  // Answers given on the page, written into the report as it is stored now,
  // in turn with the walk's own saves (two saves at once can lose one), and
  // logged like any edit. `also(report)` may change more and say so.
  function checkSignWrite(jobId, changes, reason, also) {
    const run = async () => {
      const report = await loadOrCreateReport(jobId);
      if (report.finalizedAt) return false;
      let changed = applyAnswerChanges(report, changes || [], reason);
      if (typeof also === 'function' && also(report)) changed = true;
      if (changed) await DB.saveReport(report);
      if (currentJobId === jobId) currentReport = report;
      return changed;
    };
    walkStateQueue = walkStateQueue.then(run, run);
    return walkStateQueue;
  }

  // Like applyWalkChanges, for an answer a person gave: logged with where.
  function applyAnswerChanges(report, changes, reason) {
    let changed = false;
    for (const { sectionId, fieldId, to } of changes) {
      const section = { ...(report.sections[sectionId] || {}) };
      const from = section[fieldId];
      if (JSON.stringify(from === undefined ? null : from) === JSON.stringify(to === undefined ? null : to)) continue;
      const def = walkFieldDef(sectionId, fieldId);
      appendAudit(report, {
        event: 'field-changed', sectionId, sectionTitle: def.sectionTitle, fieldId, label: def.label,
        from: summariseValue(from), to: summariseValue(to), reason: reason || '',
      });
      if (to === undefined) delete section[fieldId]; else section[fieldId] = to;
      report.sections[sectionId] = section;
      changed = true;
    }
    return changed;
  }

  // One question, on its own screen, then back to the page. `preset` puts an
  // answer on that screen first, not saved until Save ("I cut or drilled
  // something" opens the invasive question at Yes, to ask the permission).
  // v260: Check and sign stays on screen, but takes no taps, until the question
  // is drawn. It used to go first, and left nothing on screen for a moment.
  async function fromCheck(open) {
    const page = viewCheckSign;
    if (page) page.inert = true;
    try { await open(); } finally { if (page) page.inert = false; }
  }
  async function askOne(sectionId, fieldId, preset) {
    if (!currentReport || currentReport.finalizedAt || !findSection(sectionId)) return;
    const jobId = currentJobId;
    finishRun = { fieldId: null, history: [], skipped: new Set(), busy: false, only: true };
    await fromCheck(() => finishShow(sectionId, fieldId));
    if (currentJobId !== jobId || !finishRun) return;
    sectionReturnToCheck = jobId;
    if (preset) {
      Object.assign(pendingSectionValues, preset);
      renderCurrentSectionFields();
    }
  }
  // A whole section (the conducive conditions), then back to the page.
  async function openSectionFromCheck(sectionId) {
    if (!currentReport || !findSection(sectionId)) return;
    const jobId = currentJobId;
    await fromCheck(() => openSectionEditor(sectionId));
    if (currentJobId === jobId) sectionReturnToCheck = jobId;
  }

  // Drawn again after every answer: the focus goes back to the control that
  // was tapped (or its row), so a keyboard is not sent back to the top.
  function redrawCheckSign() {
    if (!viewCheckSign || viewCheckSign.classList.contains('hidden')) return;
    const active = document.activeElement;
    const key = active && active.dataset ? active.dataset.csKey : '';
    renderCheckSign();
    if (key) {
      const again = viewCheckSign.querySelector(`[data-cs-key="${CSS.escape(key)}"]`);
      if (again && typeof again.focus === 'function') again.focus({ preventScroll: true });
    }
    // Rows move under the finger as answers change what is shown: the second
    // tap of a double tap must not answer the row that lands there.
    if (window.Dialog && window.Dialog.armForNewScreen) window.Dialog.armForNewScreen();
  }

  function csEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }
  function csButton(className, text, key, onClick) {
    const b = csEl('button', className, text);
    b.type = 'button';
    if (key) b.dataset.csKey = key;
    b.addEventListener('click', onClick);
    return b;
  }
  // A row of chips for one answer. Tapping the chosen one again leaves it.
  function csChips(row, onPick) {
    const wrap = csEl('div', 'quick-picks cs-chips');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', row.label);
    for (const chip of row.chips) {
      const on = row.value === chip.value;
      const b = csButton('quick-pick' + (on ? ' active' : ''), chip.label, `${row.sectionId}.${row.fieldId}=${chip.value}`, () => onPick(chip.value));
      b.dataset.value = chip.value;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (chip.label !== chip.value) b.setAttribute('aria-label', `${row.label}: ${chip.value}`);
      wrap.appendChild(b);
    }
    return wrap;
  }
  function csMissingTag(row) {
    row.classList.add('cs-missing');
    const tag = csEl('span', 'cs-needed', 'Needed');
    return tag;
  }

  async function csAnswer(sectionId, fieldId, value) {
    if (!checkSign || checkSign.busy || !currentReport) return;
    const cur = (currentReport.sections[sectionId] || {})[fieldId];
    if (cur === value) return;
    const jobId = currentJobId;
    try {
      await checkSignWrite(jobId, [{ sectionId, fieldId, to: value }], 'Answered on Check and sign');
    } catch (e) { toast(DB.describeSaveFailure(e, 'That answer')); return; }
    if (currentJobId === jobId) redrawCheckSign();
  }

  function renderCheckSign() {
    const v = ensureCheckSignView();
    const body = v.querySelector('#check-sign-body');
    if (!body || !currentReport || !checkSign || !window.FinishStep) return;
    const m = checkSignModel();
    const clashes = checkSignClashes();
    if (checkSign.client == null) checkSign.client = m.sign.client;
    v.querySelector('#check-sign-subtitle').textContent = currentJob ? (currentJob.name || '') : '';
    body.innerHTML = '';
    const left = m.missingCount + clashes.length;
    const lead = csEl('p', 'cs-lead' + (left ? ' cs-lead-left' : ''), left
      ? `${left} thing${left === 1 ? '' : 's'} still to answer or check, marked in red.`
      : 'Everything is answered. Read it through, tick, and sign.');
    lead.id = 'cs-lead';
    lead.setAttribute('role', 'status');
    body.appendChild(lead);

    // ---- Answers that disagree ----
    if (clashes.length) {
      const card = csEl('section', 'card cs-card cs-clashes');
      card.id = 'cs-clashes';
      card.appendChild(csEl('h2', 'cs-card-title', 'These disagree'));
      clashes.forEach((c, i) => {
        const row = csEl('div', 'cs-row cs-clash');
        row.dataset.clash = c.id;
        row.appendChild(csMissingTag(row));
        row.appendChild(csEl('p', 'cs-clash-text', c.text));
        const actions = csEl('div', 'cs-actions');
        if (c.fixes) {
          actions.appendChild(csButton('btn btn-primary cs-fix', c.fixLabel, `fix-${c.id}`, async () => {
            if (!checkSign || checkSign.busy) return;
            const jobId = currentJobId;
            try { await checkSignWrite(jobId, c.fixes, `Fixed on Check and sign: ${c.text}`); } catch (e) { toast(DB.describeSaveFailure(e, 'That answer')); return; }
            toast('Changed. It is in the report\'s history.');
            if (currentJobId === jobId) redrawCheckSign();
          }));
        }
        actions.appendChild(csButton('btn btn-secondary cs-keep', 'It is right as it is', `keep-${i}`, async () => {
          if (!checkSign || checkSign.busy) return;
          const jobId = currentJobId;
          try {
            await checkSignWrite(jobId, [], '', (report) => { appendAudit(report, { event: 'answer-kept', note: c.text }); return true; });
          } catch (e) { toast(DB.describeSaveFailure(e, 'That')); return; }
          if (currentJobId === jobId) redrawCheckSign();
        }));
        row.appendChild(actions);
        card.appendChild(row);
      });
      body.appendChild(card);
    }

    // ---- 1. What the walk filled in ----
    const walkCard = csEl('section', 'card cs-card');
    walkCard.id = 'cs-walk';
    walkCard.appendChild(csEl('h2', 'cs-card-title', 'What the walk filled in'));
    walkCard.appendChild(csEl('p', 'cs-card-hint', 'Tap a line to change it.'));
    for (const line of m.walkLines) {
      const b = csButton('cs-line', null, `line-${line.sectionId}.${line.fieldId}`, () => {
        if (line.section) openSectionFromCheck(line.sectionId); else askOne(line.sectionId, line.fieldId);
      });
      b.dataset.line = line.fieldId || line.sectionId;
      const what = csEl('span', 'cs-line-what');
      what.appendChild(csEl('span', 'cs-line-label', `${line.label}: `));
      what.appendChild(csEl('strong', 'cs-line-value', line.value));
      b.append(what, csEl('span', 'cs-line-why', line.why));
      walkCard.appendChild(b);
    }
    if (!m.walkLines.length) walkCard.appendChild(csEl('p', 'cs-card-hint', 'Nothing yet.'));
    const invasive = (currentReport.sections.access || {}).invasivePerformed;
    if (invasive !== 'Yes' && findSection('access')) {
      walkCard.appendChild(csButton('link-btn cs-cut', 'I cut or drilled something', 'cut-drilled',
        () => askOne('access', 'invasivePerformed', { invasivePerformed: 'Yes' })));
    }
    body.appendChild(walkCard);

    // ---- 2. Your answers ----
    const answers = csEl('section', 'card cs-card');
    answers.id = 'cs-answers';
    answers.appendChild(csEl('h2', 'cs-card-title', 'Your answers'));
    const nf = m.noneFound;
    const nfRow = csEl('div', 'cs-row cs-none');
    nfRow.dataset.row = 'none-found';
    const nfHead = csEl('p', 'cs-row-label', 'Live termites, nest, termite damage, borers, decay');
    if (nf.missing) nfHead.appendChild(csMissingTag(nfRow));
    nfRow.appendChild(nfHead);
    const found = nf.items.filter((i) => i.value === 'Yes');
    if (found.length) nfRow.appendChild(csEl('p', 'cs-found', `Found: ${found.map((i) => i.words).join(', ')}.`));
    if (nf.open.length) {
      const live = nf.open.some((i) => i.fieldId === 'liveTermitesFound');
      const none = csButton('btn btn-primary cs-none-btn', found.length ? 'None of the others found' : 'None found', 'none-found', async () => {
        if (!checkSign || checkSign.busy || !currentReport) return;
        const jobId = currentJobId;
        const open = window.FinishStep.checkSign(currentSchema(), currentReport, { today: todayISO() }).noneFound.open;
        if (!open.length) return;
        try {
          await checkSignWrite(jobId, open.map((i) => ({ sectionId: i.sectionId, fieldId: i.fieldId, to: 'No' })),
            'None found, confirmed on Check and sign',
            (report) => {
              report.sections.walkthrough = { ...(report.sections.walkthrough || {}), confirmedNone: { at: Date.now(), fields: open.map((i) => i.fieldId) } };
              return true;
            });
        } catch (e) { toast(DB.describeSaveFailure(e, 'That answer')); return; }
        const list = open.map((i) => i.words);
        toast(`Recorded as not found: ${list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0]}.`);
        if (currentJobId === jobId) redrawCheckSign();
      });
      none.id = 'cs-none-found';
      nfRow.appendChild(none);
      const words = nf.open.map((i) => i.words);
      nfRow.appendChild(csEl('p', 'cs-row-note', `Records "No" for ${words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words[0]}.`
        + (live ? ` The report will say: "${nf.sentence}"` : '')));
    } else if ((currentReport.sections.findings || {}).liveTermitesFound === 'No') {
      nfRow.appendChild(csEl('p', 'cs-row-note', `✓ The report says: "${nf.sentence}"`));
    }
    // Each one, to answer or change on its own (a find the walk missed).
    const each = csEl('div', 'cs-each');
    for (const i of nf.items) {
      const word = i.words.charAt(0).toUpperCase() + i.words.slice(1);
      const b = csButton('link-btn cs-each-btn', `${word}: ${i.value === 'Yes' ? 'found' : i.value === 'No' ? 'none' : 'not answered'}`, `each-${i.fieldId}`,
        () => askOne(i.sectionId, i.fieldId));
      b.dataset.field = i.fieldId;
      each.appendChild(b);
    }
    nfRow.appendChild(each);
    answers.appendChild(nfRow);

    for (const row of m.rows) {
      const r = csEl('div', 'cs-row');
      r.dataset.field = row.fieldId;
      const label = csEl('p', 'cs-row-label', row.label);
      if (row.missing) label.appendChild(csMissingTag(r));
      r.appendChild(label);
      r.appendChild(csChips(row, (value) => csAnswer(row.sectionId, row.fieldId, value)));
      if (row.with) {
        const sub = csEl('div', 'cs-sub');
        sub.dataset.field = row.with.fieldId;
        const subLabel = csEl('p', 'cs-row-label cs-sub-label', row.with.label + (/every$/.test(row.with.label) ? ' (months)' : ''));
        if (row.with.missing) subLabel.appendChild(csMissingTag(r));
        sub.appendChild(subLabel);
        sub.appendChild(csChips(row.with, (value) => csAnswer(row.with.sectionId, row.with.fieldId, value)));
        r.appendChild(sub);
      }
      if (row.more && row.value) {
        r.appendChild(csButton('link-btn cs-more', 'Add details', `more-${row.fieldId}`, () => askOne(row.sectionId, row.fieldId)));
      }
      answers.appendChild(r);
    }
    if (m.also.length) {
      answers.appendChild(csEl('h3', 'cs-also-title', 'Also needed'));
      for (const q of m.also) {
        const r = csEl('div', 'cs-row cs-also');
        r.dataset.also = q.key;
        const label = csEl('p', 'cs-row-label', q.label);
        label.appendChild(csMissingTag(r));
        r.appendChild(label);
        if (q.needs.length) r.appendChild(csEl('p', 'cs-row-note', `Still to give: ${q.needs.join('; ')}.`));
        if (q.chips) {
          r.appendChild(csChips({ sectionId: q.sectionId, fieldId: q.fieldId, label: q.label, chips: q.chips, value: '' },
            (value) => csAnswer(q.sectionId, q.fieldId, value)));
        } else {
          r.appendChild(csButton('btn btn-outline cs-answer', 'Answer', `also-${q.key}`, () => askOne(q.sectionId, q.fieldId)));
        }
        answers.appendChild(r);
      }
    }
    body.appendChild(answers);

    // ---- v231: the Standard check, before Sign. Advisory: nothing in it is
    // red, and what is already Needed above is not listed again. ----
    const std = checkSignStandard(m);
    if (std) {
      body.appendChild(standardCardEl(std, {
        id: 'cs-standard',
        elsewhereWords: (n) => `${n} more ${n === 1 ? 'is' : 'are'} marked Needed above.`,
        onGo: (where) => standardAskOne(where),
      }));
    }
    // v238: the photos the photo coach flagged (drawn above Sign once found).
    renderCoachCard('check-sign');

    // ---- 3. Sign ----
    const signCard = csEl('section', 'card cs-card');
    signCard.id = 'cs-sign';
    signCard.appendChild(csEl('h2', 'cs-card-title', 'Sign'));
    if (findSection('acknowledgement')) {
      const client = csEl('div', 'cs-row');
      client.dataset.row = 'client';
      client.appendChild(csEl('p', 'cs-row-label', 'Client acknowledgement (optional)'));
      const clientRow = { sectionId: 'acknowledgement', fieldId: 'client', label: 'Client acknowledgement',
        chips: [{ value: 'now', label: 'Signs now' }, { value: 'away', label: 'Not on site' }], value: checkSign.client };
      client.appendChild(csChips(clientRow, async (value) => {
        if (!checkSign || checkSign.busy) return;
        checkSign.client = value;
        // Signs now is written at once (it opens the client's signature);
        // Not on site is written as the report is signed.
        if (value === 'now' && (currentReport.sections.acknowledgement || {}).ackStatus === 'Client not on site') {
          const jobId = currentJobId;
          try { await checkSignWrite(jobId, [{ sectionId: 'acknowledgement', fieldId: 'ackStatus', to: 'Signed by the client' }], 'Answered on Check and sign'); }
          catch (e) { toast(DB.describeSaveFailure(e, 'That answer')); return; }
        }
        redrawCheckSign();
      }));
      if (checkSign.client === 'now') {
        if (m.sign.clientSigned) {
          client.appendChild(csEl('p', 'cs-row-note', `✓ Signed${m.sign.clientName ? ` by ${m.sign.clientName}` : ''}.`));
        } else {
          client.appendChild(csButton('btn btn-outline cs-client-sign', 'The client signs here', 'client-sign',
            () => askOne('acknowledgement', 'ackStatus', { ackStatus: 'Signed by the client' })));
        }
      }
      signCard.appendChild(client);
    }
    const me = csEl('div', 'cs-row');
    me.dataset.row = 'inspector';
    const who = [m.sign.name, m.sign.licence ? `licence ${m.sign.licence}` : ''].filter(Boolean).join(', ');
    if (m.sign.signedAlready) {
      me.appendChild(csEl('p', 'cs-row-note', `✓ Signed${who ? ` as ${who}` : ''}.`));
    } else if (m.sign.oneTap) {
      me.appendChild(csEl('p', 'cs-row-note', `Signs as ${who}, with the signature kept on this phone.`));
    } else {
      const label = csEl('p', 'cs-row-label', 'Your signature');
      label.appendChild(csMissingTag(me));
      me.appendChild(label);
      me.appendChild(csButton('btn btn-outline cs-inspector-sign', 'Sign', 'inspector-sign', () => askOne('inspector', 'inspectorSignature')));
    }
    signCard.appendChild(me);
    const statement = window.ReportAssurance ? window.ReportAssurance.signOffStatement(currentReport, currentJob) : '';
    if (statement) {
      const tickRow = csEl('label', 'cs-tick');
      tickRow.dataset.row = 'tick';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = 'cs-tick';
      box.checked = !!checkSign.ticked;
      box.dataset.csKey = 'tick';
      box.addEventListener('change', () => {
        if (!checkSign) return;
        checkSign.ticked = box.checked;
        if (box.checked) {
          tickRow.classList.remove('cs-missing');
          const tag = tickRow.querySelector('.cs-needed');
          if (tag) tag.remove();
        }
      });
      const tickText = csEl('span', 'cs-tick-text', statement);
      tickRow.append(box, tickText);
      // Red and the word "Needed", like every other row, once Sign was tried.
      if (checkSign.tried && !checkSign.ticked) tickText.prepend(csMissingTag(tickRow), ' ');
      signCard.appendChild(tickRow);
    }
    const asSub = isSubUser();
    // v231: what the sign dialog says on other reports, said here: this page
    // has no dialog.
    if (std && std.result.missingCount) {
      const note = csEl('p', 'cs-std-note', standardSignWords(std.result));
      note.id = 'cs-std-note';
      signCard.appendChild(note);
    }
    const signBtn = csButton('btn btn-primary full cs-sign-btn',
      asSub ? `Sign and submit to ${window.Subcontractor.hostName()}` : 'Sign and finish', 'sign', () => checkSignSign(signBtn));
    signBtn.id = 'cs-sign-btn';
    signCard.appendChild(signBtn);
    body.appendChild(signCard);
  }

  async function checkSignSign(btn) {
    if (!checkSign || checkSign.busy || !currentReport) return;
    const jobId = currentJobId;
    checkSign.busy = true;
    if (btn) btn.disabled = true;
    try {
      checkSign.tried = true;
      const m = checkSignModel();
      const clashes = checkSignClashes();
      const statement = window.ReportAssurance ? window.ReportAssurance.signOffStatement(currentReport, currentJob) : '';
      if (m.missingCount || clashes.length || (statement && !checkSign.ticked)) {
        renderCheckSign();
        const first = viewCheckSign.querySelector('.cs-missing');
        if (first) {
          first.scrollIntoView({ block: 'center' });
          const focusable = first.matches('button, input') ? first : first.querySelector('button, input');
          if (focusable) focusable.focus({ preventScroll: true });
        }
        const n = m.missingCount + clashes.length;
        toast(n
          ? `Not signed yet: ${n} thing${n === 1 ? '' : 's'} still to answer or check, marked in red.`
          : 'Not signed yet: tick "I personally inspected" first.');
        return;
      }
      // The client, and this phone's signature, go on the report now.
      const changes = [];
      const ack = currentReport.sections.acknowledgement || {};
      if (findSection('acknowledgement') && checkSign.client === 'away' && !ack.clientSignature && ack.ackStatus !== 'Client not on site') {
        changes.push({ sectionId: 'acknowledgement', fieldId: 'ackStatus', to: 'Client not on site' });
      }
      const insp = currentReport.sections.inspector || {};
      if (!insp.inspectorSignature) {
        const kept = window.FinishStep.Signature.get();
        if (kept && m.sign.oneTap) {
          changes.push({ sectionId: 'inspector', fieldId: 'inspectorSignature', to: kept });
          if (!insp.signatureDate) changes.push({ sectionId: 'inspector', fieldId: 'signatureDate', to: todayISO() });
          if (!String(insp.inspectorName || '').trim()) changes.push({ sectionId: 'inspector', fieldId: 'inspectorName', to: m.sign.name });
          if (!String(insp.inspectorLicence || '').trim()) changes.push({ sectionId: 'inspector', fieldId: 'inspectorLicence', to: m.sign.licence });
        }
      }
      if (changes.length) {
        try { await checkSignWrite(jobId, changes, 'Signed on Check and sign'); } catch (e) { toast(DB.describeSaveFailure(e, 'The signature')); return; }
      }
      if (currentJobId !== jobId) return;
      // Everything the report needs is in (checked against the form itself,
      // not only this page's list).
      const stillOpen = finishQuestions().filter((q) => !q.soft);
      if (stillOpen.length) {
        renderCheckSign();
        toast(`Not signed yet: still needed: ${stillOpen.map((q) => q.label).join('; ')}.`);
        return;
      }
      const signed = await signReport({ fromCheckSign: true });
      if (signed && currentJobId === jobId) {
        checkSign = null;
        if (viewCheckSign) hide(viewCheckSign);
        renderSectionList();
        show(viewReport);
        const main = viewReport.querySelector('main');
        if (main) main.scrollTop = 0;
        window.scrollTo(0, 0);
      } else if (checkSign && viewCheckSign && !viewCheckSign.classList.contains('hidden')) {
        renderCheckSign();
      }
    } finally {
      if (checkSign) checkSign.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  // ---------- The Standard check (v231) ----------
  // Tal's to-do list 2.1: before signing, every item the Standard asks the
  // report to hold that is still missing, each one tap to its place, and a
  // green tick when there are none (standard-check.js decides what the items
  // are). Advisory: signing still waits only on what the form requires. It is
  // shown on Check and sign (above Sign), on the report screen for a report
  // that has no Check and sign (an older walk, a report typed up, a treatment
  // record, a certificate), and counted in the sign dialog. What it found is
  // kept on the report at signing (sections.standardCheck): the printout's
  // one line comes from that, never from the list as it is later.
  function standardCheckFor(filled) {
    const SC = window.StandardCheck;
    if (!SC || !currentReport) return null;
    try {
      return SC.check(currentReport, currentJob, { schema: currentSchema(), filled: filled || [] });
    } catch (e) {
      console.warn('[report] the Standard check could not be worked out:', e.message || e);
      return null;
    }
  }
  // What the form itself still needs (not the client's signatures), as keys.
  function formNeededKeys() {
    const out = new Set();
    for (const q of finishQuestions()) {
      if (q.soft) continue;
      for (const e of q.missing) out.add(`${q.sectionId}.${e.fieldId}`);
    }
    return out;
  }
  // On Check and sign: everything the page marks Needed is not listed again,
  // and the inspector's signature, name and licence count as given: the Sign
  // card below asks for them (or puts on the ones kept on this phone), and
  // nothing is signed without them.
  function checkSignStandard(m) {
    const SC = window.StandardCheck;
    if (!SC) return null;
    const needed = formNeededKeys();
    const add = (s, f) => { if (s && f) needed.add(`${s}.${f}`); };
    for (const r of m.rows) {
      if (r.missing) add(r.sectionId, r.fieldId);
      if (r.with && r.with.missing) add(r.with.sectionId, r.with.fieldId);
    }
    for (const a of m.also) add(a.sectionId, a.fieldId);
    for (const i of m.noneFound.open) add(i.sectionId, i.fieldId);
    for (const l of m.walkLines) if (l.missing) add(l.sectionId, l.fieldId);
    const result = standardCheckFor(['inspector.inspectorSignature', 'inspector.inspectorName', 'inspector.inspectorLicence']);
    return result ? { result, ...SC.split(result, needed) } : null;
  }
  // "You can still sign" in words for the document (the Regulation is not a
  // Standard).
  function standardSignWords(result) {
    const n = result.missingCount;
    return `${result.doc.title}: ${n} of ${result.total} still needed. You can still sign. `
      + (result.doc.guide ? 'The report names no regulation for a property outside NSW.'
        : `The report will not say it was checked against ${result.doc.cite === 'NSW Pesticides Regulation' ? 'the Regulation' : result.doc.cite}.`);
  }

  // The card. `view`: { result, listed, elsewhere }; opts: { id, onGo(where),
  // elsewhereWords(n) }.
  function standardCardEl(view, opts) {
    const r = view.result;
    const card = csEl('section', 'card sc-card' + (r.missingCount ? '' : ' sc-complete'));
    card.id = opts.id;
    card.dataset.doc = r.doc.id;
    const title = csEl('h2', 'sc-title', r.missingCount ? `${r.doc.title}: ${r.missingCount} of ${r.total} still needed` : r.doc.title);
    title.id = `${opts.id}-title`;
    card.appendChild(title);
    // v231 review (R2-7): "Checking" while items are missing (it has not
    // passed yet), and "the NSW Pesticides Regulation".
    const cite = r.doc.citeThe || r.doc.cite;
    card.appendChild(csEl('p', 'sc-against', r.missingCount ? `Checking against ${cite}, for ${r.doc.what}.` : `Checked against ${cite}, for ${r.doc.what}.`));
    if (!r.missingCount) {
      const done = csEl('p', 'sc-done', `✓ ${r.doc.doneWords}`);
      done.id = `${opts.id}-done`;
      card.appendChild(done);
      if (r.complete) card.appendChild(csEl('p', 'sc-note', `When it is signed, the report will say: "${r.line || r.doc.line}"`));
      else if (r.noLine) card.appendChild(csEl('p', 'sc-note', r.noLine));
      return card;
    }
    if (view.listed.length) {
      const list = csEl('ul', 'sc-list');
      for (const item of view.listed) {
        const li = document.createElement('li');
        // One that cannot be put right from here (an agreement signed after
        // the inspection began, the areas the walk records) is words, not a
        // button (v231 review R2-4, R3-2).
        if (item.noGo) {
          const row = csEl('div', 'sc-item sc-item-fixed');
          row.dataset.scItem = item.id;
          row.appendChild(csEl('span', 'sc-item-words', item.words));
          li.appendChild(row);
        } else {
          const b = csButton('sc-item', null, `sc-${item.id}`, () => opts.onGo(item.where));
          b.dataset.scItem = item.id;
          b.append(csEl('span', 'sc-item-words', item.words), csEl('span', 'sc-item-go', '›'));
          b.querySelector('.sc-item-go').setAttribute('aria-hidden', 'true');
          li.appendChild(b);
        }
        if (item.note) {
          const note = csEl('p', 'sc-item-note', item.note);
          note.dataset.scNote = item.id;
          li.appendChild(note);
        }
        list.appendChild(li);
      }
      card.appendChild(list);
    }
    if (view.elsewhere) {
      const more = csEl('p', 'sc-note', opts.elsewhereWords(view.elsewhere));
      more.dataset.scElsewhere = String(view.elsewhere);
      card.appendChild(more);
    }
    card.appendChild(csEl('p', 'sc-hint', 'Not needed to sign. Only a report with nothing missing says it was checked.'));
    return card;
  }

  // The time the agreement signature was drawn (ms), onto the values being
  // saved: now for a new signature, the one kept for the same signature,
  // none without one.
  function keepAgreementSignedAt(before, values) {
    const was = String((before && before.agreementSignature) || '').trim();
    const now = String((values && values.agreementSignature) || '').trim();
    if (!now) { delete values.agreementSignedAt; return; }
    if (now !== was) { values.agreementSignedAt = Date.now(); return; }
    if (before && typeof before.agreementSignedAt === 'number') values.agreementSignedAt = before.agreementSignedAt;
  }
  // After an amendment saved on a signed report (in commitSection): the
  // kept check, taken down when the change left an item missing, with an
  // audit line saying so.
  function standardAfterAmendment(sectionId, reason) {
    const SC = window.StandardCheck;
    const kept = currentReport && currentReport.sections && currentReport.sections.standardCheck;
    if (!SC || !SC.afterAmendment || !kept || kept.complete !== true) return;
    const next = SC.afterAmendment(kept, standardCheckFor(), sectionId);
    if (!next) return;
    currentReport.sections.standardCheck = next;
    appendAudit(currentReport, {
      event: 'standard-check-changed', sectionId: 'standardCheck', fieldId: 'complete',
      from: 'complete', to: `not complete: ${next.missing.map((m) => m.words).join('; ')}`.slice(0, 300),
      reason: `Standard check no longer complete after amendment${reason ? `: ${reason}` : ''}`,
    });
  }

  // One tap from Check and sign: the question that owns the field, on its
  // own, then back.
  function standardAskOne(where) {
    const section = findSection(where.sectionId);
    if (!section || !window.FinishStep) return;
    const owner = window.FinishStep.ownerOf(section, where.fieldId);
    askOne(where.sectionId, owner ? owner.id : where.fieldId);
  }
  // One tap from the report screen: the section, scrolled to the field.
  async function standardGoTo(where) {
    if (!currentReport || !findSection(where.sectionId)) return;
    await openSectionEditor(where.sectionId);
    const row = sectionFieldsEl ? sectionFieldsEl.querySelector(`[data-field-row="${CSS.escape(where.fieldId)}"]`) : null;
    if (!row) return;
    row.classList.add('field-missing');
    row.scrollIntoView({ block: 'center' });
    const focusable = row.querySelector('input, select, textarea, button');
    if (focusable) focusable.focus({ preventScroll: true });
  }

  // The card on the report screen. Not signed: the live check (not on a
  // report whose Check and sign shows it). Signed from v231: what was kept
  // at signing. Signed before: nothing, as before.
  function renderStandardCard() {
    const old = document.getElementById('report-standard');
    const progress = document.getElementById('report-progress');
    if (!currentReport || !window.StandardCheck || !progress || !progress.parentNode) { if (old) old.remove(); return; }
    let card = null;
    if (currentReport.finalizedAt) {
      const sc = currentReport.sections && currentReport.sections.standardCheck;
      if (sc && typeof sc === 'object' && sc.v) {
        const doc = Object.values(window.StandardCheck.DOCS).find((d) => d.id === sc.doc) || { title: 'Standard check', cite: sc.cite || 'the Standard' };
        card = csEl('section', 'card sc-card sc-signed' + (sc.complete ? ' sc-complete' : ''));
        card.appendChild(csEl('h2', 'sc-title', doc.title));
        const missing = Array.isArray(sc.missing) ? sc.missing : [];
        const cite = doc.citeThe || sc.cite;
        if (sc.complete) {
          card.appendChild(csEl('p', 'sc-done', `✓ Checked against ${cite} when it was signed. The report says so beside the signature.`));
        } else if (sc.amendedAt) {
          // v231 review (R3-4): an amendment opened a gap; the line is off.
          card.appendChild(csEl('p', 'sc-against', `Changed after signing: ${missing.length} item${missing.length === 1 ? '' : 's'} ${cite} asks for ${missing.length === 1 ? 'is' : 'are'} no longer recorded, so the report no longer says it was checked:`));
          const ul = csEl('ul', 'sc-signed-list');
          for (const m of missing) ul.appendChild(csEl('li', '', String(m.words || m.id || '')));
          card.appendChild(ul);
        } else {
          card.appendChild(csEl('p', 'sc-against', `Signed with ${missing.length} item${missing.length === 1 ? '' : 's'} ${cite} asks for not recorded:`));
          const ul = csEl('ul', 'sc-signed-list');
          for (const m of missing) ul.appendChild(csEl('li', '', String(m.words || m.id || '')));
          card.appendChild(ul);
        }
      }
    } else if (!checkSignApplies(currentReport)) {
      const result = standardCheckFor();
      if (result) {
        const view = { result, ...window.StandardCheck.split(result, formNeededKeys()) };
        card = standardCardEl(view, {
          id: 'report-standard',
          elsewhereWords: (n) => `${n} more ${n === 1 ? 'is' : 'are'} among the questions left to answer.`,
          onGo: (where) => standardGoTo(where),
        });
      }
    }
    if (!card) { if (old) old.remove(); return; }
    if (!card.id) card.id = 'report-standard';
    if (old) old.replaceWith(card); else progress.parentNode.insertBefore(card, progress.nextSibling);
  }

  // ---------- Photos to look at (v238, photo-coach.js) ----------
  // Before signing: the photos the photo coach flagged on this job that
  // nobody answered, each a tap to look at (the photo, large) or Retake (the
  // inspection screen with that photo and its Retake line). Advice only:
  // signing never waits for it, a signed report never shows it, and nothing
  // of it is in the report or its PDF. On Check and sign (above Sign), and
  // on the report screen for a report that has no Check and sign.
  const coachCardSeq = { report: 0, 'check-sign': 0 };
  async function renderCoachCard(where) {
    const seq = ++coachCardSeq[where];
    const id = where === 'check-sign' ? 'cs-photo-coach' : 'report-photo-coach';
    const PC = window.PhotoCoach;
    const drop = () => { if (PC) PC.dropCard(document.getElementById(id)); else { const o = document.getElementById(id); if (o) o.remove(); } };
    const jobId = currentJobId;
    const report = currentReport;
    if (!PC || !jobId || !report || report.finalizedAt || (where === 'report' && checkSignApplies(report))) { drop(); return; }
    // v238 review (R3-238-4): a photo deleted since the card was drawn (from
    // the viewer this card opens, say) is taken off it, and said so, rather
    // than a tap that does nothing or blames the photo screen.
    const gone = async (captureId) => {
      const caps = await DB.getCaptures(jobId).catch(() => null);
      const there = caps && caps.some((c) => c.id === captureId)
        && !(window.UndoDelete && window.UndoDelete.hides && window.UndoDelete.hides('capture', captureId));
      if (there || !caps) return false;
      toast('That photo was deleted.');
      renderCoachCard(where);
      return true;
    };
    const node = await PC.card(jobId, {
      id,
      onLook: async (captureId) => {
        if (await gone(captureId)) return;
        if (window.photoCoachShowPhoto) window.photoCoachShowPhoto(captureId);
      },
      onRetake: window.photoCoachRetakeFrom ? async (captureId) => {
        if (await gone(captureId)) return;
        const ok = await window.photoCoachRetakeFrom(jobId, captureId).catch(() => false);
        if (!ok) toast('The photo screen did not open. Open the job and take the photo again from there.');
      } : null,
      onDone: () => toast('Thanks. Those photos stay as they are.'),
    }).catch(() => null);
    // A newer draw, another job, or the report signed meanwhile.
    if (seq !== coachCardSeq[where] || currentJobId !== jobId || !currentReport || currentReport.finalizedAt) { if (node) PC.dropCard(node); return; }
    drop();
    if (!node) return;
    if (where === 'check-sign') {
      const sign = document.getElementById('cs-sign');
      if (!sign || !sign.parentNode) { PC.dropCard(node); return; }
      sign.parentNode.insertBefore(node, sign);
      return;
    }
    const after = document.getElementById('report-standard') || document.getElementById('report-progress');
    if (!after || !after.parentNode) { PC.dropCard(node); return; }
    after.parentNode.insertBefore(node, after.nextSibling);
  }
  // A photo deleted, put back or replaced (app.js): a card on screen for that
  // job is drawn again, so it never lists a photo that has gone.
  document.addEventListener('scope:captures-changed', (e) => {
    const jobId = e && e.detail && e.detail.jobId;
    if (jobId && jobId !== currentJobId) return;
    if (document.getElementById('cs-photo-coach')) renderCoachCard('check-sign');
    if (document.getElementById('report-photo-coach')) renderCoachCard('report');
  });

  // ---------- The house (v229, Option A) ----------
  // Straight after the front photo, on the same screen as it: the building's
  // details as rows of chips (type, storeys, walls, floor, roof, furnished,
  // occupied, weather), each already chosen where last visit, the AI's read
  // of the photo or the weather lookup knows it. Nothing is a dropdown;
  // "Other..." shows the long list. "Looks right" writes them, and each one
  // that came from somewhere else is logged as confirmed there (the AI's are
  // also counted as kept or corrected, as a section save counts them). A
  // suggestion is never in the report until "Looks right" is tapped.
  // Resolves 'done' (Looks right), 'retake' or 'closed'.
  let houseScreen = null; // { close(result) }
  // What was tapped before Retake, kept for the screen that follows the new photo.
  let houseKept = null; // { jobId, chosen, touched: Set }
  function closeHouseScreen() {
    if (houseScreen) houseScreen.close('closed');
  }

  async function openHouseScreen(jobId, opts) {
    const o = opts || {};
    if (!jobId || !window.FinishStep || !window.FinishStep.houseRows) return 'none';
    const report = await loadOrCreateReport(jobId);
    if (report.finalizedAt || (report.documentType || 'timber_pest_inspection') !== 'timber_pest_inspection') return 'none';
    closeHouseScreen();
    const job = await DB.getJob(jobId);
    const schema = schemaFor(job && job.jobType, report);
    const suggestedOf = (r) => {
      const d = (r && r.aiDraft && r.aiDraft.draftFields) || {};
      const out = {};
      for (const [sec, fields] of Object.entries(d)) for (const [f, value] of Object.entries(fields || {})) out[`${sec}.${f}`] = value;
      return out;
    };
    let rows = window.FinishStep.houseRows(schema, report, suggestedOf(report));
    const chosen = {};
    const source = {};
    const suggestion = {};
    const touched = new Set();
    const opened = new Set();
    const key = (row) => `${row.sectionId}.${row.fieldId}`;
    for (const row of rows) {
      chosen[key(row)] = row.value;
      source[key(row)] = row.source;
      if (row.source === 'ai') suggestion[key(row)] = row.value;
    }
    if (houseKept && houseKept.jobId === jobId) {
      for (const k of houseKept.touched) { chosen[k] = houseKept.chosen[k]; touched.add(k); }
    }
    houseKept = null;
    const carried = report.sections.carried && report.sections.carried.sectionId === 'property' ? report.sections.carried : null;

    const host = o.container || document.body;
    const screen = document.createElement('div');
    screen.id = 'house-screen';
    screen.className = 'house-screen';
    screen.setAttribute('role', 'dialog');
    screen.setAttribute('aria-modal', 'true');
    screen.setAttribute('aria-labelledby', 'house-title');
    host.appendChild(screen);
    let photoUrl = '';
    let coachWhy = null; // v238 review: what the photo coach said about this photo
    if (o.photoBlob) { try { photoUrl = URL.createObjectURL(o.photoBlob); } catch (e) { photoUrl = ''; } }

    return new Promise((resolve) => {
      let busy = false;
      let poll = null;
      const close = (result) => {
        if (!houseScreen || houseScreen.screen !== screen) return;
        houseScreen = null;
        if (poll) clearInterval(poll);
        screen.remove();
        if (photoUrl) URL.revokeObjectURL(photoUrl);
        // What was behind is under the finger again.
        if (window.Dialog && window.Dialog.armForNewScreen) window.Dialog.armForNewScreen();
        resolve(result);
      };
      houseScreen = { screen, close };

      const draw = () => {
        const active = document.activeElement;
        const activeKey = active && screen.contains(active) && active.dataset ? active.dataset.houseKey : '';
        screen.innerHTML = '';
        const inner = csEl('div', 'house-inner');
        const title = csEl('h2', 'house-title', 'The house');
        title.id = 'house-title';
        title.tabIndex = -1;
        inner.appendChild(title);
        const photoRow = csEl('div', 'house-photo-row');
        if (photoUrl) {
          const img = document.createElement('img');
          img.className = 'house-photo';
          img.alt = 'The front photo just taken';
          img.src = photoUrl;
          photoRow.appendChild(img);
        }
        const retake = csButton('btn btn-secondary house-retake', 'Retake', '', () => {
          if (busy) return;
          houseKept = { jobId, chosen: { ...chosen }, touched: new Set(touched) };
          close('retake');
        });
        retake.dataset.action = 'house-retake';
        retake.dataset.houseKey = 'retake';
        photoRow.appendChild(retake);
        inner.appendChild(photoRow);
        // v238 review (R3-238-3): the photo coach's word on this photo, here
        // beside Retake rather than in a line hidden under this screen.
        if (coachWhy && window.PhotoCoach) {
          const say = csEl('p', 'house-coach', `This photo ${window.PhotoCoach.words(coachWhy)}. Retake replaces it.`);
          say.id = 'house-coach';
          say.setAttribute('role', 'status');
          say.dataset.coach = coachWhy;
          inner.appendChild(say);
        }
        // Where the chosen answers came from, said once.
        const from = [];
        if (carried && rows.some((r) => source[key(r)] === 'carried' && !touched.has(key(r)))) {
          const when = carriedDate(carried.inspectionDate);
          from.push(when ? `From last visit, ${when}.` : 'From last visit.');
        }
        if (rows.some((r) => source[key(r)] === 'ai' && !touched.has(key(r)))) from.push('Marked ✨: suggested from the front photo.');
        if (rows.some((r) => source[key(r)] === 'lookup' && !touched.has(key(r)))) from.push('Weather from the lookup.');
        inner.appendChild(csEl('p', 'house-source', from.length ? `${from.join(' ')} Change anything that is different.` : 'Tap what this house is.'));
        for (const row of rows) {
          const k = key(row);
          const r = csEl('div', 'house-row');
          r.dataset.field = row.fieldId;
          r.appendChild(csEl('p', 'house-row-label', row.label));
          const wrap = csEl('div', 'quick-picks house-chips');
          wrap.setAttribute('role', 'group');
          wrap.setAttribute('aria-label', row.label);
          const showAll = opened.has(k);
          for (const chip of row.chips) {
            if (!showAll && !chip.top && chosen[k] !== chip.value) continue;
            const on = chosen[k] === chip.value;
            const fromAi = on && source[k] === 'ai' && !touched.has(k);
            const b = csButton('quick-pick' + (on ? ' active' : '') + (fromAi ? ' house-suggested' : ''), (fromAi ? '✨ ' : '') + chip.label, '', () => {
              if (busy) return;
              chosen[k] = chip.value;
              touched.add(k);
              draw();
            });
            b.dataset.value = chip.value;
            b.dataset.houseKey = `${k}=${chip.value}`;
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            if (chip.label !== chip.value) b.setAttribute('aria-label', `${row.label}: ${chip.value}`);
            b.title = chip.value;
            wrap.appendChild(b);
          }
          if (!showAll && row.chips.some((c) => !c.top && chosen[k] !== c.value)) {
            const more = csButton('quick-pick house-other', 'Other…', '', () => { opened.add(k); draw(); });
            more.dataset.action = 'house-other';
            more.dataset.houseKey = `${k}:other`;
            wrap.appendChild(more);
          }
          r.appendChild(wrap);
          inner.appendChild(r);
        }
        const ok = csButton('btn btn-primary full house-ok', 'Looks right ›', '', () => confirm());
        ok.id = 'house-ok-btn';
        ok.dataset.houseKey = 'ok';
        inner.appendChild(ok);
        screen.appendChild(inner);
        if (activeKey) {
          const again = screen.querySelector(`[data-house-key="${CSS.escape(activeKey)}"]`);
          if (again) again.focus({ preventScroll: true });
        }
      };

      // The photo coach's look at the photo (app.js) comes as the screen opens.
      if (o.coachWhy && typeof o.coachWhy.then === 'function') {
        o.coachWhy.then((why) => {
          if (!why || !houseScreen || houseScreen.screen !== screen) return;
          coachWhy = why;
          draw();
        }, () => {});
      }

      // The AI's read of the photo, and the weather lookup, arrive after the
      // screen is up: an answer nobody has chosen yet takes them as they come.
      poll = setInterval(async () => {
        if (busy || !houseScreen || houseScreen.screen !== screen) return;
        const fresh = await DB.getReport(jobId).catch(() => null);
        if (!fresh || !houseScreen || houseScreen.screen !== screen) return;
        const next = window.FinishStep.houseRows(schema, fresh, suggestedOf(fresh));
        let changed = false;
        for (const row of next) {
          const k = key(row);
          if (touched.has(k) || chosen[k] || !row.value) continue;
          chosen[k] = row.value;
          source[k] = row.source;
          if (row.source === 'ai') suggestion[k] = row.value;
          changed = true;
        }
        if (changed) { rows = next; draw(); }
      }, 1500);

      const confirm = async () => {
        if (busy) return;
        busy = true;
        const reasons = {
          ai: 'Suggested by the AI from the front photo; confirmed on The house screen',
          lookup: 'From the weather lookup; confirmed on The house screen',
          carried: 'From last visit; confirmed on The house screen',
          answer: 'Confirmed on The house screen',
          '': 'Chosen on The house screen',
        };
        try {
          await new Promise((done, fail) => {
            const run = async () => {
              const r = await loadOrCreateReport(jobId);
              if (r.finalizedAt) return false;
              let changed = false;
              for (const row of rows) {
                const k = key(row);
                const v = chosen[k];
                if (!v) continue;
                const why = touched.has(k) ? reasons[''] : reasons[source[k] || ''];
                if (applyAnswerChanges(r, [{ sectionId: row.sectionId, fieldId: row.fieldId, to: v }], why)) changed = true;
                // The AI's suggestion kept or corrected, counted as a
                // section save counts it (recordAiReview).
                if (Object.prototype.hasOwnProperty.call(suggestion, k)) {
                  const review = r.aiReview || { kept: 0, corrected: 0, fields: {} };
                  review.fields = review.fields || {};
                  const per = review.fields[k] || { kept: 0, corrected: 0 };
                  if (v === suggestion[k]) { review.kept += 1; per.kept += 1; } else { review.corrected += 1; per.corrected += 1; }
                  review.fields[k] = per;
                  review.updatedAt = Date.now();
                  r.aiReview = review;
                  changed = true;
                }
              }
              // Last visit's details looked at and kept (or changed): the
              // report's note about them is done with.
              const c = r.sections.carried;
              if (c && c.sectionId === 'property' && !c.checkedAt) {
                r.sections.carried = { ...c, checkedAt: Date.now() };
                appendAudit(r, { event: 'carried-checked', sectionId: 'property', basis: c.inspectionDate || '' });
                changed = true;
              }
              if (changed) await DB.saveReport(r);
              if (currentJobId === jobId) currentReport = r;
              return changed;
            };
            walkStateQueue = walkStateQueue.then(run, run).then(done, fail);
          });
        } catch (e) {
          busy = false;
          toast(DB.describeSaveFailure(e, 'The house details'));
          return;
        }
        close('done');
      };

      draw();
      if (window.Dialog && window.Dialog.armForNewScreen) window.Dialog.armForNewScreen();
      // Keyboard and screen reader start at the heading.
      const heading = screen.querySelector('#house-title');
      if (heading) heading.focus({ preventScroll: true });
    });
  }

  // ---------- Dates and names filled in at signing (v207) ----------
  // Formitize comparison: the inspector's signature date was never filled
  // in, so the "Signed" block of the client's PDF had no date; and on the day
  // the technician typed the client's name and picked today's date for the
  // agreement. Now, with no extra taps:
  //   - a signature fills its section's date with today, and the client's
  //     name where the section asks for one, when they are blank;
  //   - the agreement opens with the client's name and today's date, and the
  //     acknowledgement with the client's name, ready for the client to sign.
  // All stay editable. A name or date filled in this way is never saved
  // without the signature it was for (withoutUnsignedPrefill): a date with
  // no signature would read as an agreement made on a day nobody signed.
  const SIGNING_STAMPS = {
    agreementSignature: { name: 'agreementAcceptedBy', date: 'agreementAcceptedAt', prefill: ['name', 'date'], off: ['agreementStatus', 'No client agreement'] },
    clientSignature: { name: 'clientAckName', date: 'clientAckDate', prefill: ['name'], off: ['ackStatus', 'Client not on site'] },
    inspectorSignature: { date: 'signatureDate' },
  };
  let signPrefill = null; // { sectionId, signatureId, values: { fieldId: value } }
  const blankValue = (v) => v === undefined || v === null || String(v).trim() === '';
  const sectionHas = (section, id) => !!id && ((section && section.fields) || []).some((f) => f.id === id);

  // v207 review: the client's name starts as the job's name, and a job is
  // sometimes named by its address. An address is not a name to sign under,
  // so then nothing is filled in and the client types their own.
  function reportClientName() {
    const s = (currentReport && currentReport.sections) || {};
    const cd = s.clientDetails || {};
    const addresses = [cd.propertyAddress, cd.clientAddress, currentJob && currentJob.address];
    const usable = (v) => !blankValue(v) && !addresses.some((a) => sameAddress(v, a));
    if (!blankValue(cd.clientName)) return usable(cd.clientName) ? String(cd.clientName).trim() : '';
    for (const v of Object.values(s)) if (v && typeof v === 'object' && usable(v.clientName)) return String(v.clientName).trim();
    return '';
  }

  function rememberFill(sectionId, signatureId, fieldId, value) {
    if (!signPrefill || signPrefill.sectionId !== sectionId) signPrefill = { sectionId, signatureId, values: {} };
    signPrefill.values[fieldId] = value;
  }

  // Into the section being edited, and into its box if it is on screen.
  function fillShown(fieldId, value) {
    pendingSectionValues[fieldId] = value;
    const input = sectionFieldsEl ? sectionFieldsEl.querySelector(`[data-field-row="${CSS.escape(fieldId)}"] input`) : null;
    if (input) input.value = value;
  }

  // When a section opens: the agreement and the acknowledgement, unsigned.
  function prefillBeforeSigning(section) {
    signPrefill = null;
    if (!section || !currentReport || currentReport.finalizedAt) return;
    const sigField = (section.fields || []).find((f) => f.type === 'signature' && SIGNING_STAMPS[f.id] && SIGNING_STAMPS[f.id].prefill);
    if (!sigField || !blankValue(pendingSectionValues[sigField.id])) return;
    const stamp = SIGNING_STAMPS[sigField.id];
    if (stamp.off && pendingSectionValues[stamp.off[0]] === stamp.off[1]) return;
    const name = reportClientName();
    if (stamp.prefill.includes('name') && name && sectionHas(section, stamp.name) && blankValue(pendingSectionValues[stamp.name])) {
      pendingSectionValues[stamp.name] = name;
      rememberFill(section.id, sigField.id, stamp.name, name);
    }
    if (stamp.prefill.includes('date') && sectionHas(section, stamp.date) && blankValue(pendingSectionValues[stamp.date])) {
      const today = todayISO();
      pendingSectionValues[stamp.date] = today;
      rememberFill(section.id, sigField.id, stamp.date, today);
    }
  }

  // When a signature is given (drawn, or "Sign as").
  function stampOnSigning(field, value) {
    const stamp = SIGNING_STAMPS[field.id];
    if (!stamp || blankValue(value)) return;
    const section = findSection(currentSectionId);
    if (!sectionHas(section, field.id)) return;
    if (sectionHas(section, stamp.date) && blankValue(pendingSectionValues[stamp.date])) {
      const today = todayISO();
      fillShown(stamp.date, today);
      rememberFill(section.id, field.id, stamp.date, today);
    }
    const name = reportClientName();
    if (name && sectionHas(section, stamp.name) && blankValue(pendingSectionValues[stamp.name])) {
      fillShown(stamp.name, name);
      rememberFill(section.id, field.id, stamp.name, name);
    }
  }

  // `values` without what was filled in above, while it is still unsigned
  // (or set to "no agreement" / "not on site") and still as it was filled.
  // v207 review: `{ forDraft: true }` (the unsaved-work net) leaves it out
  // even when signed: a draft never keeps the signature (draftableValues), so
  // a restored draft would bring back the name and date without it.
  function withoutUnsignedPrefill(values, { forDraft } = {}) {
    if (!signPrefill || signPrefill.sectionId !== currentSectionId) return values;
    const stamp = SIGNING_STAMPS[signPrefill.signatureId] || {};
    const unsigned = forDraft || blankValue(values[signPrefill.signatureId]) || (stamp.off && values[stamp.off[0]] === stamp.off[1]);
    if (!unsigned) return values;
    const committed = (currentReport && currentReport.sections[currentSectionId]) || {};
    const out = { ...values };
    for (const [id, v] of Object.entries(signPrefill.values)) {
      if (out[id] !== v) continue; // changed by hand: kept
      if (Object.prototype.hasOwnProperty.call(committed, id)) out[id] = committed[id]; else delete out[id];
    }
    return out;
  }

  // ---------- The signature kept on this phone (v169) ----------
  // Above the inspector's signature pad. With one kept: "Sign as <name>,
  // licence <n>", which puts it on this report when tapped and not before.
  // Without: a tick box to keep what is about to be signed.
  const OWN_SIGNATURE_FIELDS = new Set(['inspectorSignature']);

  function signatureToolsFor(field, pad) {
    if (!OWN_SIGNATURE_FIELDS.has(field.id) || !window.FinishStep) return null;
    const store = window.FinishStep.Signature;
    const box = document.createElement('div');
    box.className = 'saved-signature';
    // Only a signature made by hand on this screen can be kept. One that was
    // already on the report is somebody's earlier signature, and whoever has
    // the section open now may not be that person.
    pad.onDrawn((signed) => { if (keepSignature) keepSignature.drawn = signed; });
    const draw = () => {
      box.innerHTML = '';
      const kept = store.get();
      if (kept) {
        keepSignature = null;
        const who = String(pendingSectionValues.inspectorName || '').trim();
        const licence = String(pendingSectionValues.inspectorLicence || '').trim();
        const use = document.createElement('button');
        use.type = 'button';
        use.className = 'btn btn-primary full saved-signature-use';
        use.dataset.action = 'use-kept-signature';
        use.textContent = `Sign as ${who || 'me'}${licence ? `, licence ${licence}` : ''}`;
        use.addEventListener('click', () => {
          pad.use(kept);
          // v205 (usability audit): "Sign as" fills the name, licence and
          // signature, so in the one-at-a-time step it moves on by itself
          // when that completes the screen, as a one-tap answer does. It
          // used to need a Next as well.
          if (!finishRun || finishRun.busy || !window.FinishStep) return;
          setTimeout(() => {
            if (!finishRun || finishRun.busy) return;
            const section = findSection(currentSectionId);
            if (!section || window.FinishStep.screenErrors(section, pendingSectionValues, finishRun.fieldId, checkContext()).length) return;
            finishRun.busy = true;
            noteFinishTap();
            setTimeout(() => { if (finishRun && finishRun.busy) finishNext(); }, 220);
          }, 60);
        });
        const forget = document.createElement('button');
        forget.type = 'button';
        forget.className = 'link-btn saved-signature-forget';
        forget.dataset.action = 'forget-kept-signature';
        forget.textContent = 'Forget the signature kept on this phone';
        forget.addEventListener('click', () => { store.clear(); draw(); toast('Forgotten. Sign below as usual.'); });
        const or = document.createElement('p');
        or.className = 'saved-signature-note';
        or.textContent = 'Uses the signature kept on this phone. Or sign below.';
        box.append(use, or, forget);
        return;
      }
      // v198: not ticked until the technician ticks it. On a phone that is
      // shared, or borrowed for a day, a signature kept by default is
      // somebody else's one tap away. Once kept it is never asked again, so
      // on your own phone this is one tick, once.
      const mine = { want: false, drawn: '' };
      keepSignature = mine;
      const label = document.createElement('label');
      label.className = 'keep-signature';
      const tick = document.createElement('input');
      tick.type = 'checkbox';
      tick.checked = false;
      tick.dataset.action = 'keep-signature';
      tick.addEventListener('change', () => { mine.want = tick.checked; });
      label.append(tick, document.createTextNode('Keep my signature on this phone, so next time is one tap'));
      box.appendChild(label);
    };
    draw();
    return box;
  }

  // Called once the section is saved: the signature is only kept when the
  // answer it was given for was kept.
  function keepSignatureIfAsked() {
    const asked = keepSignature;
    keepSignature = null;
    if (!asked || !asked.want || !asked.drawn || !window.FinishStep) return;
    for (const id of OWN_SIGNATURE_FIELDS) {
      if (pendingSectionValues[id] !== asked.drawn) continue;
      if (window.FinishStep.Signature.save(asked.drawn)) toast('Signature kept on this phone for next time.');
      return;
    }
  }

  // ---------- the form renderer ----------
  // The controls themselves live in form-render.js now. What stays here is
  // everything that is about inspections rather than about forms: the field
  // types only a report has, and the AI offer UI that hangs off a row.
  //
  // The split exists because a Safe Work Method Statement needs exactly these
  // text boxes, date pickers, yes/no toggles and signature pads, and while
  // they were defined inside this file the only way to get them was to be a
  // report — which a safety statement is not.
  const formRenderer = window.FormRender.create({
    values: pendingSectionValues,
    container: sectionFieldsEl,
    // v226 (APPR-2): a follow-up or next-visit date starts from this visit's
    // date, and one before it is said under the box (report-schema.js
    // refuses it at signing).
    dateFloor: () => {
      const cd = currentReport && currentReport.sections ? currentReport.sections.clientDetails : null;
      return cd && cd.inspectionDate ? String(cd.inspectionDate) : '';
    },

    // A static line whose wording depends on another answer (v153): the
    // inspection type follows the Standard the report is written to.
    staticDefault: (field) => {
      if (field.id !== 'inspectionType' || !currentJob || currentJob.jobType === 'pest_treatment') return undefined;
      const U = window.ReportSchemaUtils;
      return U && U.inspectionStandard ? U.inspectionStandard(currentReport).typeLine : undefined;
    },
    // v218 review (B09, P2): on a timber inspection not signed yet the type
    // line follows the type chosen, whatever an older draft stored (every
    // report used to store the regular inspection's line when it was made),
    // and names no Standard until a type is chosen. A report signed before
    // set 14 shows the line it was signed with.
    staticOverride: (field, stored) => {
      if (field.id !== 'inspectionType' || !currentReport || !currentJob || currentJob.jobType === 'pest_treatment') return undefined;
      if ((currentDocumentType() || {}).id !== 'timber_pest_inspection') return undefined;
      const U = window.ReportSchemaUtils;
      if (!U || !U.inspectionStandard) return undefined;
      const signedBefore14 = !!currentReport.finalizedAt && (Number(currentReport.schemaVersion) || 0) < 14;
      if (signedBefore14) return undefined;
      if (!inspectionTypeChosen(currentReport)) return 'Not chosen yet';
      const regular = U.INSPECTION_STANDARDS && U.INSPECTION_STANDARDS.as3660 ? U.INSPECTION_STANDARDS.as3660.typeLine : '';
      const blank = stored === undefined || stored === null || stored === '';
      return (blank || stored === regular) ? U.inspectionStandard(currentReport).typeLine : undefined;
    },

    // The field types that are about pest control rather than about forms.
    // The shared renderer has no idea what a bait station or a mud map is,
    // and should not.
    customFields: {
      photos: (field) => renderPhotosField(field),
      sketch: (field) => renderSketchField(field),
      // v243 (plan-markup.js): the builder's plan, marked up, on the
      // certificate's System Diagram page.
      planMarkup: (field) => (window.PlanMarkup ? renderPlanField(field) : systemRecordsMissing()),
      productList: (field) => renderProductListField(field),
      stationList: (field) => renderStationListField(field),
      // v212 (system-records.js): fill point rows and bait station counts.
      // A device holding an older cached copy without system-records.js gets
      // a line saying so instead of a broken page.
      fillPointList: (field) => (window.SystemRecords
        ? window.SystemRecords.renderFillPoints(field, pendingSectionValues, {
          container: sectionFieldsEl,
          carriedNote: field.mode === 'refill' ? fillPointsCarriedNote() : '',
          onChange: () => window.SystemRecords.syncWorkedOut(sectionFieldsEl, pendingSectionValues),
        })
        : systemRecordsMissing()),
      baitStationCounts: (field) => (window.SystemRecords
        ? window.SystemRecords.renderStationCounts(field, pendingSectionValues, {
          register: currentReport && currentReport.sections ? currentReport.sections.stationRegister : null,
        })
        : systemRecordsMissing()),
      // v214 (plan-options.js): the action plan's options and prices.
      priceOptions: (field) => (window.PlanOptions
        ? window.PlanOptions.renderOptions(field, pendingSectionValues, { report: () => currentReport })
        : systemRecordsMissing()),
    },

    // Everything the AI draft puts on a row. A report gets this; a safety
    // statement passes no decorator and gets a plain row.
    decorateRow: (row, field) => decorateRowWithAi(row, field),

    // Ready-made wording from Tal's own past reports (comment-templates.js).
    // v142: the business can also add its own, and hide built-ins it never uses.
    commentTemplates: window.CommentTemplates ? {
      list: (field) => window.CommentTemplates.forField(field.id),
      add: (field, label, text) => window.CommentTemplates.add(field.id, label, text),
      remove: (field, item) => window.CommentTemplates.remove(field.id, item),
      restoreHidden: (field) => window.CommentTemplates.restoreHidden(field.id),
      hiddenCount: (field) => window.CommentTemplates.hiddenCount(field.id),
    } : null,

    onFieldChange: (field, value, how) => {
      if (field.id === 'jobCategory') applyJobCategoryPrefill(value);
      // v207 (Formitize comparison): the date (and client name) of a signature.
      if (field.type === 'signature') stampOnSigning(field, value);
      // v207 (group C): a new interval moves a worked-out next visit date.
      followIntervalChange(field, value);
      // v214: a "What we will do" tick offers "+ Add a price" under it.
      if (field.id === 'ourActions' && window.PlanOptions) window.PlanOptions.refreshOffers(sectionFieldsEl);
      // v228 (VET-12): ticking or unticking baiting changes which products
      // a proposal's list offers.
      redrawProductListsFor(field.id);
      if (how === 'tap') finishTapped(field);
    },

    // The Finish step shows one question per screen, so a short list is
    // large buttons there. In the section editor it stays a dropdown.
    selectAsButtons: (field) => !!finishRun && !!window.FinishStep && window.FinishStep.tapAnswers(field),

    // "Sign as ..." with the signature kept on this phone (v169).
    signatureTools: (field, pad) => signatureToolsFor(field, pad),
  });

  function renderField(field) {
    formRenderer.setSection(findSection(currentSectionId));
    return formRenderer.renderField(field);
  }

  // v228 (VET-12): product lists whose offer depends on this field.
  function redrawProductListsFor(fieldId) {
    if (!fieldId || !sectionFieldsEl) return;
    for (const list of sectionFieldsEl.querySelectorAll('.product-list-field')) {
      if (list.dataset.baitsOnlyWith === fieldId && typeof list.__redrawProducts === 'function') list.__redrawProducts();
    }
  }

  function refreshVisibility() {
    formRenderer.setSection(findSection(currentSectionId));
    formRenderer.refreshVisibility();
  }

  // pendingSectionValues is REPLACED rather than mutated when a section
  // opens, so the renderer has to be re-pointed at the new object or it goes
  // on writing into the previous section's values — which would look like
  // edits vanishing on save.
  function bindSectionValues() {
    formRenderer.setValues(pendingSectionValues);
  }

  // The AI offer UI, lifted out of the old fieldRowWrapper unchanged. It is
  // report-specific in every line: it reads currentReport.aiDraft, it scores
  // declines for the accuracy summary, and it re-renders the section. None of
  // that belongs in a generic form renderer, so it arrives through the
  // decorateRow hook instead.
  // v218 review (P2): the inspection's type, asked at the top of the
  // agreement while it is not chosen. A "Specialist" booking opened the
  // agreement at Start before the type was asked, so the client was shown
  // the regular inspection's Standard and terms, and the report later said
  // they agreed to the pre-purchase ones.
  // v229: also on the agreement opened from Start once a type is picked
  // (from the booking, or tapped), with that one shown as chosen, so it can
  // still be changed there (`chosen`).
  function inspectionTypeToChoose() {
    if (!currentReport || currentReport.finalizedAt || !currentJob || currentJob.jobType === 'pest_treatment') return null;
    if ((currentDocumentType() || {}).id !== 'timber_pest_inspection') return null;
    const chosen = inspectionTypeChosen(currentReport);
    if (chosen && !(offerTypeChoice && currentSectionId === 'agreement')) return null;
    const cd = currentSchema().find((s) => s.id === 'clientDetails');
    const q = cd && (cd.fields || []).find((f) => f.id === 'inspectionClassification');
    const now = chosen ? String(((currentReport.sections || {}).clientDetails || {}).inspectionClassification || '') : '';
    return q ? { section: cd, field: q, chosen: now } : null;
  }
  function renderInspectionTypeChoice(row) {
    const ask = inspectionTypeToChoose();
    if (!ask) return;
    const box = document.createElement('div');
    box.className = 'agreement-type-choice';
    box.id = 'agreement-type-choice';
    const p = document.createElement('p');
    p.className = 'field-help';
    p.textContent = ask.chosen
      ? 'Is this the right inspection? Tap another if not. The type line and the terms the client agrees to depend on it.'
      : 'Which inspection is this? The type line and the terms the client agrees to depend on it.';
    box.appendChild(p);
    let busy = false;
    for (const opt of ask.field.options || []) {
      const b = document.createElement('button');
      b.type = 'button';
      const picked = ask.chosen === opt;
      b.className = 'btn full agreement-type-btn ' + (picked ? 'btn-primary agreement-type-chosen' : 'btn-outline');
      b.setAttribute('aria-pressed', String(picked));
      b.textContent = (picked ? '✓ ' : '') + opt;
      b.addEventListener('click', async () => {
        const now = inspectionTypeToChoose();
        if (busy || !currentReport || !now || now.chosen === opt) return;
        // v229: the client signs to the terms of the type shown. Once they
        // have signed on this screen, the type is not changed under them.
        if (now.chosen && pendingSectionValues && pendingSectionValues.agreementSignature) {
          toast('The client has signed for this type. Clear their signature first to change it.');
          return;
        }
        busy = true;
        try {
          const cd = currentReport.sections.clientDetails || {};
          currentReport.sections.clientDetails = { ...cd, inspectionClassification: opt };
          appendAudit(currentReport, {
            event: 'field-changed', sectionId: 'clientDetails', sectionTitle: ask.section.title || 'Client Details',
            fieldId: 'inspectionClassification', label: ask.field.label, from: now.chosen || '(blank)', to: opt,
          });
          await DB.saveReport(currentReport);
          refreshReportHeader();
          renderCurrentSectionFields();
        } catch (err) {
          toast(DB.describeSaveFailure ? DB.describeSaveFailure(err, 'The inspection type') : 'Could not save. Please try again.');
        } finally {
          busy = false;
        }
      });
      box.appendChild(b);
    }
    // Under the line itself, which the renderer adds after this hook.
    queueMicrotask(() => row.appendChild(box));
  }

  function decorateRowWithAi(row, field) {
    if (field.id === 'inspectionType') renderInspectionTypeChoice(row);
    // v198: the client signs to the scope, the limitations and clause 6
    // (photos, records, software), and the screen gave them nothing to read.
    // The terms, the same text the report prints, are one tap away beside
    // the pad.
    if (field.id === 'agreementSignature' && window.ReportPrint) {
      const show = document.createElement('button');
      show.type = 'button';
      show.className = 'link-btn agreement-terms-toggle';
      show.dataset.action = 'show-agreement-terms';
      show.textContent = 'Show the client the terms they are agreeing to';
      const terms = document.createElement('div');
      terms.className = 'terms-text agreement-terms hidden';
      show.addEventListener('click', () => {
        // v218 review (P2): no terms before the type is chosen: the terms
        // differ between a pre-purchase and a regular inspection. Built each
        // time, so a type chosen meanwhile shows its own terms.
        const toChoose = inspectionTypeToChoose();
        if (toChoose && !toChoose.chosen) {
          terms.textContent = 'Choose the inspection type at the top of this page first. The terms depend on it.';
        } else {
          // v214: the business's own terms when it has them (report-terms.js).
          // v218 (B16): the client reads this on site, so it is the client's
          // copy, without Scope's note to the business about legal advice.
          terms.innerHTML = window.ReportPrint.clientTermsFor
            ? window.ReportPrint.clientTermsFor(currentReport, currentJob)
            : window.ReportPrint.termsFor
            ? window.ReportPrint.termsFor(currentReport, currentJob)
            : ((currentJob && currentJob.jobType === 'pest_treatment')
              ? window.ReportPrint.FIXED_TERMS_HTML_PEST : window.ReportPrint.termsHtmlFor(currentReport));
        }
        const opening = terms.classList.contains('hidden');
        terms.classList.toggle('hidden', !opening);
        show.textContent = opening ? 'Hide the terms' : 'Show the client the terms they are agreeing to';
      });
      row.append(show, terms);
    }
    // What this answer can add to the report, said where the choice is made.
    // See describeGate in report-schema.js for why it has to be here and not
    // only afterwards.
    const utils = window.ReportSchemaUtils;
    if (utils && utils.sectionsGatedBy) {
      const gateText = utils.describeGate(field, utils.sectionsGatedBy(currentSchema(), currentSectionId, field.id));
      if (gateText) {
        const gate = document.createElement('span');
        gate.className = 'field-gate-note';
        gate.textContent = gateText;
        row.appendChild(gate);
      }
    }

    if (aiAppliedFieldIds.has(field.id)) {
      row.classList.add('ai-suggested-value');
      const note = document.createElement('span');
      note.className = 'ai-suggested-note';
      // Naming the photograph the answer came from turns "the computer said
      // so" into something the technician can check in two seconds.
      const reasons = (currentReport.aiDraft && currentReport.aiDraft.fieldReasons
        && currentReport.aiDraft.fieldReasons[currentSectionId]) || {};
      const why = reasons[field.id];
      note.textContent = why
        ? `✨ AI suggested — ${why}`
        : '✨ AI suggested — review and edit if needed';
      row.appendChild(note);

      // A single delegated listener covers every field type (text inputs,
      // selects, yesno buttons, multiselect checkboxes) without needing to
      // touch each renderer's own event handler — once the technician
      // interacts with it at all, it's no longer just a suggestion.
      const clearMark = () => {
        aiAppliedFieldIds.delete(field.id);
        row.classList.remove('ai-suggested-value');
        note.remove();
      };
      row.addEventListener('input', clearMark, { once: true });
      row.addEventListener('change', clearMark, { once: true });
      row.addEventListener('click', (e) => { if (e.target.closest('button, input[type="checkbox"]')) clearMark(); });
    }

    // v207 (Formitize comparison): ticked from today's product rows, or
    // filled from the weather service at Start. Said on the row, so it is
    // checked rather than taken as the technician's own answer.
    const fromWhere = productDerivedFieldIds.has(field.id)
      ? (derivedWords[field.id] || 'Ticked from today\'s products. Check it and change it if needed.')
      : (weatherLookupNote(field) || nextDueNote(field) || serviceFillNote(field));
    if (fromWhere) {
      const note = document.createElement('span');
      note.className = 'field-from-note';
      note.textContent = fromWhere;
      row.appendChild(note);
      const clearNote = () => { productDerivedFieldIds.delete(field.id); note.remove(); };
      row.addEventListener('input', clearNote, { once: true });
      row.addEventListener('change', clearNote, { once: true });
      row.addEventListener('click', (e) => { if (e.target.closest('button, input[type="checkbox"]')) clearNote(); });
    }

    // An offered-but-unapplied suggestion, for the fields that assert
    // something about the property. Shown as what the AI would answer and why,
    // with the answer still blank until somebody agrees with it. Declining
    // leaves the field empty rather than filling in the opposite — the AI
    // being wrong about "yes" is not evidence for "no".
    if (Object.prototype.hasOwnProperty.call(aiPendingSuggestions, field.id)) {
      const suggested = aiPendingSuggestions[field.id];
      const offer = document.createElement('div');
      offer.className = 'ai-offer';
      offer.setAttribute('data-field', field.id);

      const reasons = (currentReport.aiDraft && currentReport.aiDraft.fieldReasons
        && currentReport.aiDraft.fieldReasons[currentSectionId]) || {};
      const why = reasons[field.id];

      // Multiselects (Target Pests) arrive as an array. String() on one gives
      // "Ants,Spiders" with no space, which reads like a typo on the screen
      // and, worse, on the button the technician is being asked to press.
      const shown = Array.isArray(suggested) ? suggested.join(', ') : String(suggested);

      const text = document.createElement('p');
      text.className = 'ai-offer-text';
      text.innerHTML = `✨ AI would answer <strong>${escapeHtml(shown)}</strong>`
        + (why ? ` — ${escapeHtml(why)}` : '');
      offer.appendChild(text);

      const actions = document.createElement('div');
      actions.className = 'ai-offer-actions';

      const accept = document.createElement('button');
      accept.type = 'button';
      accept.className = 'btn btn-secondary ai-offer-accept';
      // Long multiselect answers would make a button wider than a phone, so
      // the label falls back to a plain "Use this" once it stops being a
      // short, readable answer a technician can agree with at a glance.
      accept.textContent = shown.length <= 32 ? `Use "${shown}"` : 'Use this answer';
      accept.addEventListener('click', () => {
        pendingSectionValues[field.id] = suggested;
        aiSuggestedValues[field.id] = suggested;   // so recordAiReview still scores it
        delete aiPendingSuggestions[field.id];
        renderCurrentSectionFields();
      });

      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.className = 'link-btn';
      dismiss.textContent = 'Answer it myself';
      dismiss.addEventListener('click', () => {
        delete aiPendingSuggestions[field.id];
        // Remembered, not just dropped. Somebody looked at the photograph and
        // at the model's answer and chose their own — that is a graded wrong
        // answer and the most informative thing this app can collect about
        // whether the AI is any good on real work.
        aiDeclinedFieldIds.add(field.id);
        renderCurrentSectionFields();
      });

      actions.append(accept, dismiss);
      offer.appendChild(actions);
      row.appendChild(offer);
    }
  }

  // Per-station records for a termite baiting system service.
  //
  // Deliberately not the chemical product list wearing a different label: a
  // station has a number, a physical condition and a bait status, and none of
  // that is a product. Sharing the renderer would have meant asking for a
  // dilution rate on a bait station.
  //
  // The whole row is chips rather than typing. A service visit is 8 to 20
  // stations, and anything that takes typing per station gets abbreviated to
  // "all OK" by station six — which is how a service record stops being a
  // record. Adding a station is one tap; a status is one tap.
  // Default wording is termite baiting. A field can override both lists —
  // rodent stations are the same shape of record but a different vocabulary,
  // and asking a technician whether a rodent station shows 'Termite activity'
  // is how a chip row stops being read and starts being tapped through.
  // v207 (Formitize comparison, group C): 'Inaccessible', for a station that
  // could not be reached (a car parked over it, a locked gate).
  const STATION_STATUS = ['No activity', 'Termite activity', 'Bait taken', 'Bait exhausted', 'Damaged', 'Missing', 'Buried', 'Inaccessible'];
  // v226 (bug hunt VET-5): "Found" held one value, so tapping "Bait taken"
  // after "Termite activity" quietly dropped the activity. On termite
  // stations a row now holds every result that applies, written as
  // "Termite activity, Bait taken". "No activity", "Missing" and
  // "Inaccessible" stand alone; taken and exhausted are one or the other.
  // Rodent stations (a field's own statusOptions) keep one value.
  const STATION_ALONE = ['No activity', 'Missing', 'Inaccessible'];
  const STATION_ONE_OF = [['Bait taken', 'Bait exhausted']];
  function stationResults(status) {
    return String(status || '').split(',').map((v) => v.trim()).filter(Boolean);
  }
  function pickStationResult(status, option, order) {
    let list = stationResults(status);
    if (list.includes(option)) list = list.filter((v) => v !== option);
    else if (STATION_ALONE.includes(option)) list = [option];
    else {
      const group = STATION_ONE_OF.find((g) => g.includes(option)) || [];
      list = list.filter((v) => !STATION_ALONE.includes(v) && !group.includes(v));
      list.push(option);
    }
    const rank = (v) => (order.indexOf(v) === -1 ? order.length : order.indexOf(v));
    return list.sort((a, b) => rank(a) - rank(b)).join(', ');
  }
  const STATION_ACTION = ['Nothing required', 'Bait replenished', 'Bait replaced', 'Station repaired', 'Station replaced', 'Station relocated', 'Cleared of debris'];
  // v207 (group C): one-tap places for the station's location box.
  const STATION_PLACES = ['Front', 'Rear', 'Left side', 'Right side', 'Garage'];

  function renderStationListField(field) {
    const wrap = document.createElement('div');
    wrap.className = 'station-list-field';
    const cardsWrap = document.createElement('div');
    cardsWrap.className = 'station-list-cards';

    const stations = pendingSectionValues[field.id] || [];
    pendingSectionValues[field.id] = stations;
    // The first choice of each list is the clean result: 'No activity' and
    // 'Nothing required' for termite stations, 'Untouched' for rodent ones.
    const statusOptions = field.statusOptions || STATION_STATUS;
    const actionOptions = field.actionOptions || STATION_ACTION;
    const clearStatus = statusOptions[0];
    const nothingDone = actionOptions[0];

    const manyResults = !field.statusOptions;
    function chipRow(labelText, options, current, onPick, many) {
      const row = document.createElement('div');
      row.className = 'station-chip-row';
      row.appendChild(Object.assign(document.createElement('span'), {
        className: 'station-chip-label', textContent: labelText,
      }));
      const chips = document.createElement('div');
      chips.className = 'station-chips';
      for (const option of options) {
        const chip = document.createElement('button');
        chip.type = 'button';
        const on = many ? stationResults(current).includes(option) : current === option;
        chip.className = 'station-chip' + (on ? ' active' : '');
        if (many) chip.setAttribute('aria-pressed', on ? 'true' : 'false');
        chip.textContent = option;
        chip.addEventListener('click', () => onPick(option));
        chips.appendChild(chip);
      }
      row.appendChild(chips);
      return row;
    }

    function redraw() {
      cardsWrap.innerHTML = '';
      if (!stations.length) {
        cardsWrap.appendChild(Object.assign(document.createElement('p'), {
          className: 'empty-hint',
          textContent: 'No stations recorded yet — tap "+ Add Station" for each one you checked.',
        }));
      }

      stations.forEach((station, idx) => {
        const card = document.createElement('div');
        // Anything that isn't a clean "no activity" is worth seeing at a
        // glance when scrolling back through twenty stations.
        const notable = station.status && station.status !== clearStatus;
        card.className = 'station-card' + (notable ? ' station-notable' : '');

        const header = document.createElement('div');
        header.className = 'station-card-header';
        const numberInput = document.createElement('input');
        numberInput.type = 'text';
        numberInput.className = 'station-number';
        numberInput.value = station.stationNumber || String(idx + 1);
        numberInput.setAttribute('aria-label', 'Station number');
        numberInput.addEventListener('input', () => { station.stationNumber = numberInput.value; });
        const label = document.createElement('span');
        label.className = 'station-card-title';
        label.textContent = 'Station';
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'product-card-remove';
        removeBtn.textContent = '✕';
        // v212 review (button mash): the next card's ✕ moves up under the
        // finger; the second tap of a double tap must not remove it too.
        removeBtn.addEventListener('click', () => { stations.splice(idx, 1); redraw(); if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(); });
        header.appendChild(label);
        header.appendChild(numberInput);
        // v212: its kind, from the certificate that started the register.
        // Short on the card ("In-ground, soft") so it fits beside the number
        // on a 360 px phone; the full kind is its title and what prints.
        if (station.stationType) {
          const kind = String(station.stationType);
          const badge = Object.assign(document.createElement('span'), {
            className: 'station-type', textContent: kind.replace(/^In-ground \((soft|hard) ground\)$/, 'In-ground, $1'), title: kind,
          });
          badge.setAttribute('aria-label', `Kind: ${kind}`);
          header.appendChild(badge);
        }
        header.appendChild(removeBtn);
        card.appendChild(header);

        // v207 (Formitize comparison, group C): where the station is, so the
        // client and the next technician can find it. A short box with the
        // usual places one tap away; it comes forward with the station
        // (carryForwardStations) and prints as its own column.
        const whereRow = document.createElement('div');
        whereRow.className = 'product-card-field station-location';
        whereRow.appendChild(Object.assign(document.createElement('label'), { textContent: 'Where' }));
        const where = document.createElement('input');
        where.type = 'text';
        where.className = 'station-location-input';
        where.maxLength = 80;
        where.placeholder = 'e.g. Rear fence, by the tap';
        where.setAttribute('aria-label', `Where station ${station.stationNumber || idx + 1} is`);
        where.value = station.location || '';
        const places = document.createElement('div');
        places.className = 'station-chips station-places';
        // v207 review (group C): the quick picks show only while the box is
        // empty. Five chips on every card wrap to two lines on a phone, and a
        // twenty-station register became a long scroll. Clearing the box
        // brings them back.
        const markPlaces = () => {
          places.classList.toggle('hidden', !!where.value.trim());
          places.querySelectorAll('.station-chip')
            .forEach((b) => b.classList.toggle('active', b.dataset.pick === where.value));
        };
        for (const place of STATION_PLACES) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'station-chip station-place';
          chip.dataset.pick = place;
          chip.textContent = place;
          chip.addEventListener('click', () => { where.value = place; station.location = place; markPlaces(); });
          places.appendChild(chip);
        }
        where.addEventListener('input', () => { station.location = where.value; markPlaces(); });
        markPlaces();
        whereRow.append(where, places);
        card.appendChild(whereRow);

        card.appendChild(chipRow(manyResults ? 'Found (tap all that apply)' : 'Found', statusOptions, station.status, (v) => {
          station.status = manyResults ? pickStationResult(station.status, v, statusOptions) : v;
          redraw();
        }, manyResults));
        card.appendChild(chipRow('Did', actionOptions, station.action, (v) => {
          station.action = v;
          redraw();
        }));

        // Only ask for detail where something actually happened — a note box
        // on every one of twenty stations is a note box nobody fills in.
        if (notable) {
          const noteRow = document.createElement('div');
          noteRow.className = 'product-card-field';
          noteRow.appendChild(Object.assign(document.createElement('label'), { textContent: 'What you saw' }));
          const note = document.createElement('input');
          note.type = 'text';
          note.placeholder = 'e.g. live workings in the bait matrix';
          note.value = station.note || '';
          note.addEventListener('input', () => { station.note = note.value; });
          noteRow.appendChild(note);
          card.appendChild(noteRow);
        }

        cardsWrap.appendChild(card);
      });
    }
    redraw();

    const controls = document.createElement('div');
    controls.className = 'row gap';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-outline flex1';
    addBtn.textContent = '+ Add Station';
    addBtn.addEventListener('click', () => {
      stations.push({ id: DB.uid(), assetId: DB.uid(), stationNumber: String(stations.length + 1) });
      redraw();
    });

    // Scanning the sticker inside the cap, rather than finding the row by
    // eye. A monitoring system is eight to thirty stations around one house,
    // and hunting for station 17 in a list while kneeling in a garden bed is
    // how a finding ends up recorded against station 19 — which on the
    // document the warranty rests on is not a typo, it is a false record.
    //
    // A code that belongs to a station not on this register is not an error:
    // it is a station that was installed before the register was, so it is
    // added rather than refused.
    const scanBtn = document.createElement('button');
    scanBtn.type = 'button';
    scanBtn.className = 'btn btn-secondary flex1';
    scanBtn.textContent = '📷 Scan station';
    scanBtn.addEventListener('click', async () => {
      if (!window.QrScan) { toast('The scanner is not available on this device.'); return; }
      const assetId = await window.QrScan.scanStation();
      if (!assetId) return;

      let index = stations.findIndex((s) => s.assetId === assetId);
      if (index === -1) {
        stations.push({ id: DB.uid(), assetId, stationNumber: String(stations.length + 1) });
        index = stations.length - 1;
        redraw();
        toast(`New station added as ${stations[index].stationNumber}`);
      } else {
        toast(`Station ${stations[index].stationNumber || index + 1}`);
      }
      // Bring it to where the technician is looking, and mark it, because a
      // scan that silently scrolls a list is a scan nobody trusts.
      const card = cardsWrap.children[index];
      if (card) {
        card.scrollIntoView({ block: 'center', behavior: 'smooth' });
        card.classList.add('station-scanned');
        setTimeout(() => card.classList.remove('station-scanned'), 2200);
      }
    });

    // Most visits are "all of them, all clear". Doing that in one tap and then
    // correcting the two that weren't is far faster than twenty additions, and
    // it produces a complete record rather than a partial one.
    const allClearBtn = document.createElement('button');
    allClearBtn.type = 'button';
    allClearBtn.className = 'btn btn-secondary flex1';
    allClearBtn.textContent = 'All checked, no activity';
    allClearBtn.addEventListener('click', async () => {
      // v207 (Formitize comparison, group C): with stations already listed
      // (carried from the last visit, or added), one tap marks each of them
      // clear and keeps its number, place and identity. It used to offer to
      // "Replace them" with a fresh list under new identities, which broke
      // each station's history and lost where it was. A station already
      // marked with something else (Missing, Termite activity) is kept as it
      // was marked: the tap is about the ones not yet looked at.
      if (stations.length) {
        const kept = [];
        stations.forEach((s, i) => {
          if (s.status && s.status !== clearStatus) { kept.push(s.stationNumber || String(i + 1)); return; }
          s.status = clearStatus;
          if (!s.action) s.action = nothingDone;
        });
        redraw();
        const marked = stations.length - kept.length;
        toast(kept.length
          ? `${marked} marked "${clearStatus}". Station${kept.length === 1 ? '' : 's'} ${kept.join(', ')} kept as you marked ${kept.length === 1 ? 'it' : 'them'}.`
          : `All ${stations.length} station${stations.length === 1 ? '' : 's'} marked "${clearStatus}".`);
        return;
      }
      const raw = await askPrompt('How many stations are on this property?', '8',
        { title: 'All checked, no activity', okLabel: 'Add stations', inputType: 'number' });
      if (raw === null) return;
      const count = Number(raw);
      if (!Number.isFinite(count) || count < 1 || count > 100) { toast('Enter how many stations there are, from 1 to 100.'); return; }
      stations.length = 0;
      for (let i = 1; i <= count; i++) {
        stations.push({ id: DB.uid(), assetId: DB.uid(), stationNumber: String(i), status: clearStatus, action: nothingDone });
      }
      redraw();
    });

    controls.appendChild(addBtn);
    controls.appendChild(allClearBtn);
    controls.appendChild(scanBtn);
    wrap.appendChild(cardsWrap);
    wrap.appendChild(controls);
    return wrap;
  }

  // Renders a repeatable list of structured chemical-product records.
  //
  // The product itself is picked from the shelf list in pest-products.js
  // rather than typed, and choosing it fills the active constituent in — the
  // constituent and its concentration are a legal particular of a
  // pesticide-use record, and asking someone to retype "Beta-cyfluthrin
  // 25 g/L, Imidacloprid 50 g/L" on a phone at a job is asking for a
  // transcription error on a document that has to hold up years later.
  //
  // The concentrate field only appears for products that are actually
  // diluted. Every past report examined had it blank on every row, which is
  // unsurprising when it was also being shown for gels and baits, where the
  // honest answer is "not applicable" — a field that can't be answered
  // truthfully teaches people to skip the ones next to it too.
  // v207 (group C): the picker's "Other product (type it in)" choice.
  const OTHER_PRODUCT = '__other__';

  // ---------- Label dilution rates (v220) ----------
  // Tal: read the label of every product, "default is the maximum mix rate",
  // the technician can change it, and the concentrate is worked out from the
  // total mix. The rate is still saved as the same text (dilutionRate), so
  // print, the chemical register and older reports are unchanged. Only a
  // technician's own pick or typing fills anything: opening a saved report
  // changes nothing.
  const OTHER_RATE = '__other_rate__';
  // Rows where "Other rate (type it in)" was chosen, so the box stays open
  // across redraws even while what is typed happens to match a label rate.
  // Kept off the row itself so nothing new is saved.
  const rateTypedRows = new WeakSet();
  // Rows whose concentrate the technician typed this session (until they
  // clear it). A saved row reopened is judged by its figures instead.
  const concentrateTypedRows = new WeakSet();

  // 'termite' on a termite document, 'pest' otherwise: which of the label's
  // uses the default comes from.
  function productRateKind() {
    const docType = documentTypeOf(currentReport, currentJob);
    return docType && String(docType.id).startsWith('termite') ? 'termite' : 'pest';
  }

  // v220 review: the retic refill's "Product used" never defaults to a
  // reduced-water soil strength (pest-products.js `reducedWater`).
  function productRateOpts(field) {
    return { retic: !!field && field.id === 'refillProducts' };
  }

  // v256: a termite rate is not filled in, or called the label's highest,
  // north of the Tropic: the ones on file are for the south.
  const NORTH_RATE_NOTE = 'This property is north of the Tropic of Capricorn. The termite rates here are the labels\' rates for the south, and some labels ask for a stronger mix up here. Check the label, then choose or type the rate.';
  function northRates() {
    const P = window.PestProducts;
    if (!P || !P.northOfTropic) return false;
    const details = (currentReport && currentReport.sections && currentReport.sections.clientDetails) || {};
    return P.northOfTropic((currentJob && currentJob.address) || details.propertyAddress || '', currentJob && currentJob.addressLat);
  }

  function sameRateText(a, b) {
    const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
    return !!norm(a) && norm(a) === norm(b);
  }

  // mL per litre for a row's saved rate text: a label rate of its product,
  // else whatever the typed text says ("8 mL / L"), else null.
  function rowRateMlPerL(productName, rateText) {
    const P = window.PestProducts;
    if (!P || !P.ratesFor) return null;
    const hit = P.ratesFor(productName).find((r) => sameRateText(r.label, rateText));
    return hit ? hit.mlPerL : P.mlPerLFrom(rateText);
  }

  // What the concentrate box would say for this mix and rate, or ''.
  function autoConcentrate(productName, mixText, rateText) {
    const P = window.PestProducts;
    const ml = rowRateMlPerL(productName, rateText);
    return ml && P ? P.concentrateFor(mixText, ml) : '';
  }

  // The concentrate is the app's to change only while it is blank or still
  // says what the app worked out; once typed over, it is the technician's.
  function concentrateIsAuto(product, expected) {
    const typed = String(product.concentrateUsed || '').trim();
    if (!typed) return true;
    return !concentrateTypedRows.has(product) && !!expected && typed === expected;
  }

  // A product was just picked: start it on the label's highest rate for the
  // job, and work out the concentrate if the total mix is already there.
  function applyLabelRateOnPick(product, previousName, field) {
    const P = window.PestProducts;
    if (!P || !P.ratesFor) return;
    const before = autoConcentrate(previousName, product.totalMixApplied, product.dilutionRate);
    const concentrateOurs = concentrateIsAuto(product, before);
    rateTypedRows.delete(product);
    const best = P.defaultRate(product.productName, productRateKind(), productRateOpts(field));
    const rate = best && best.use === 'termite' && northRates() ? null : best;
    if (rate) {
      product.dilutionRate = rate.label;
      const worked = P.concentrateFor(product.totalMixApplied, rate.mlPerL);
      if (concentrateOurs && worked) product.concentrateUsed = worked;
    } else {
      takeBackLabelRate(product, previousName);
    }
  }

  // Moving away from a product with label rates, to one with none on file, a
  // ready-to-use product or "Other product": take back only what the app
  // filled for the last one (its label rate, and the concentrate worked out
  // from it). Otherwise a gel or a typed-in product would keep a hidden rate
  // that prints in the chemical register. A rate the technician typed stays.
  function takeBackLabelRate(product, previousName) {
    const P = window.PestProducts;
    if (!P || !P.ratesFor || !previousName) return;
    const oldRates = P.ratesFor(previousName);
    if (!oldRates.length) return;
    const before = autoConcentrate(previousName, product.totalMixApplied, product.dilutionRate);
    const concentrateOurs = concentrateIsAuto(product, before);
    if (oldRates.some((r) => sameRateText(r.label, product.dilutionRate))) delete product.dilutionRate;
    if (before && concentrateOurs && String(product.concentrateUsed || '').trim()) product.concentrateUsed = '';
    rateTypedRows.delete(product);
  }

  function renderProductListField(field) {
    const wrap = document.createElement('div');
    wrap.className = 'product-list-field';
    const cardsWrap = document.createElement('div');
    cardsWrap.className = 'product-list-cards';

    const products = pendingSectionValues[field.id] || [];
    pendingSectionValues[field.id] = products;

    const AREAS = ['Internal', 'External', 'Roof Void', 'Subfloor', 'Garden / Landscape', 'Bin area'];

    // v228 (VET-12, the rest of it): on a proposal, termite baits are offered
    // only when the method ticked in the same section is baiting
    // (`baitsOnlyWith` on the field). Read each time the list is drawn, and
    // the list is drawn again when the method changes (onFieldChange).
    const baitRule = field.baitsOnlyWith && field.baitsOnlyWith.field ? field.baitsOnlyWith : null;
    function baitsAllowed() {
      if (!baitRule) return true;
      const v = pendingSectionValues[baitRule.field];
      const ticked = Array.isArray(v) ? v : (v ? [v] : []);
      return ticked.some((m) => (baitRule.anyOf || []).includes(m));
    }
    const baitHint = document.createElement('p');
    baitHint.className = 'field-help product-bait-hint';
    if (baitRule) {
      baitHint.textContent = 'Termite baits are offered once "' + ((baitRule.anyOf || [])[0] || 'baiting') + '" is ticked above.';
    }

    function redraw() {
      // Only beside a product pick, where it explains what is missing.
      baitHint.hidden = !baitRule || !products.length || baitsAllowed();
      cardsWrap.innerHTML = '';
      if (!products.length) {
        cardsWrap.appendChild(Object.assign(document.createElement('p'), {
          className: 'empty-hint',
          textContent: 'No products recorded yet — tap "+ Add Product" for each one.',
        }));
      }

      products.forEach((product, idx) => {
        const P = window.PestProducts;
        const readyToUse = P && P.isReadyToUse(product.productName);
        // v207 (Formitize comparison, group C): a product not on the list is
        // typed in under "Other product", with its active constituent.
        const listed = !!(P && P.isListed && P.isListed(product.productName));
        const other = !!product.otherProduct || (!!product.productName && !listed);
        const card = document.createElement('div');
        card.className = 'product-card';

        const header = document.createElement('div');
        header.className = 'product-card-header';
        const title = document.createElement('span');
        title.textContent = product.productName || 'Product ' + (idx + 1);
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'product-card-remove';
        removeBtn.textContent = '✕ Remove';
        removeBtn.addEventListener('click', () => { products.splice(idx, 1); redraw(); if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(); });
        header.appendChild(title);
        header.appendChild(removeBtn);
        card.appendChild(header);

        // --- product picker ---
        const pickRow = document.createElement('div');
        pickRow.className = 'product-card-field';
        pickRow.appendChild(Object.assign(document.createElement('label'), { textContent: 'Product *' }));
        const select = document.createElement('select');
        select.appendChild(Object.assign(document.createElement('option'), { value: '', textContent: 'Choose a product…' }));
        // v226 (VET-12): a termite document's list offers termite products
        // only (`termiteProducts` on the field), plus whatever this row
        // already holds, so a record made before still shows its product.
        const PP = window.PestProducts;
        const baitsOk = baitsAllowed();
        const catalogue = (window.PEST_PRODUCTS || []).filter((p) => p.name === product.productName
          || ((!field.termiteProducts || !PP || !PP.isTermiteProduct || PP.isTermiteProduct(p))
            && (baitsOk || p.form !== 'bait')));
        for (const p of catalogue) {
          const opt = document.createElement('option');
          opt.value = p.name;
          opt.textContent = window.PestProducts.productLabel(p);
          if (!other && product.productName === p.name) opt.selected = true;
          select.appendChild(opt);
        }
        const otherOpt = document.createElement('option');
        otherOpt.value = OTHER_PRODUCT;
        otherOpt.textContent = 'Other product (type it in)';
        if (other) otherOpt.selected = true;
        select.appendChild(otherOpt);
        select.addEventListener('change', () => {
          if (select.value === OTHER_PRODUCT) {
            // v220 review: the last product's label rate does not come along.
            if (!product.otherProduct) takeBackLabelRate(product, product.productName);
            // Typed in below, name and active constituent both.
            product.otherProduct = true;
            product.productName = '';
            product.activeConstituent = '';
            redraw();
            return;
          }
          const previousName = product.otherProduct ? '' : product.productName;
          delete product.otherProduct;
          product.productName = select.value;
          // The chemistry travels with the product — never typed.
          product.activeConstituent = window.PestProducts.activeFor(select.value);
          if (window.PestProducts.isReadyToUse(select.value)) {
            // v220 review: nor does a label rate the app filled for the last one.
            takeBackLabelRate(product, previousName);
            delete product.concentrateUsed;
          }
          // v220: the label's rate comes with it too (still changeable).
          else if (!field.proposed) applyLabelRateOnPick(product, previousName, field);
          redraw();
        });
        pickRow.appendChild(select);
        card.appendChild(pickRow);

        // v207 (group C): typed from the label where the list does not carry
        // it: a product typed in, or a listed one whose active constituent
        // has not been confirmed (pest-products.js `labelUnchecked`).
        const activeOnFile = listed ? P.activeFor(product.productName) : '';
        if (other) textRow('Product name *', 'productName', 'as it is on the label');
        if (other || (listed && !activeOnFile)) {
          textRow('Active constituent', 'activeConstituent', 'from the label, e.g. Fipronil 100 g/L');
        } else if (product.activeConstituent) {
          const active = document.createElement('p');
          active.className = 'product-active';
          active.textContent = 'Active constituent: ' + product.activeConstituent;
          card.appendChild(active);
        }

        // v230: the product's safety data sheet, when the owner saved one,
        // and what is on hand for the office (stock-ui.js). Only read.
        if (product.productName && window.StockUI && window.StockUI.productNote) {
          const note = window.StockUI.productNote(product.productName);
          if (note) card.appendChild(note);
        }

        // v207 (Formitize comparison, group C): a proposed product is for
        // work not done yet, so only an optional note goes with it.
        if (field.proposed) {
          textRow('Note (optional)', 'note', 'e.g. around the whole perimeter');
          cardsWrap.appendChild(card);
          return;
        }

        // --- areas applied (multi) ---
        const areaRow = document.createElement('div');
        areaRow.className = 'product-card-field';
        areaRow.appendChild(Object.assign(document.createElement('label'), { textContent: 'Applied to *' }));
        const areaWrap = document.createElement('div');
        areaWrap.className = 'product-area-chips';
        product.areaApplied = Array.isArray(product.areaApplied) ? product.areaApplied : [];
        for (const area of AREAS) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'product-area-chip' + (product.areaApplied.includes(area) ? ' active' : '');
          chip.textContent = area;
          chip.addEventListener('click', () => {
            const at = product.areaApplied.indexOf(area);
            if (at >= 0) product.areaApplied.splice(at, 1); else product.areaApplied.push(area);
            redraw();
          });
          areaWrap.appendChild(chip);
        }
        areaRow.appendChild(areaWrap);
        card.appendChild(areaRow);

        // --- quantities ---
        function textRow(labelText, key, placeholder) {
          const row = document.createElement('div');
          row.className = 'product-card-field';
          row.appendChild(Object.assign(document.createElement('label'), { textContent: labelText }));
          const input = document.createElement('input');
          input.type = 'text';
          input.placeholder = placeholder || '';
          input.value = product[key] || '';
          input.addEventListener('input', () => { product[key] = input.value; });
          row.appendChild(input);
          card.appendChild(row);
          return input;
        }

        // v220: the label's rates as a pick, the job's default marked, plus
        // "Other rate (type it in)" with the old text box. A saved rate that
        // matches none of them opens as Other with its own text. A change to
        // the total mix or the rate works the concentrate out again, in
        // place (no redraw, so the keyboard stays where it is), unless the
        // technician has typed their own figure over it.
        function labelRateRow(rates, concentrateInput, mixInput) {
          const kind = productRateKind();
          const north = northRates() && rates.some((r) => r.use === 'termite');
          const highest = P.defaultRate(product.productName, kind, productRateOpts(field));
          const best = north && highest && highest.use === 'termite' ? null : highest;
          const row = document.createElement('div');
          row.className = 'product-card-field';
          row.appendChild(Object.assign(document.createElement('label'), { textContent: 'Dilution rate' }));
          const pick = document.createElement('select');
          pick.className = 'product-rate-select';
          pick.appendChild(Object.assign(document.createElement('option'), { value: '', textContent: 'Choose a rate…' }));
          // This job's kind of work first, strongest first; the label's
          // other uses after.
          const ordered = rates.map((r, i) => ({ r, i }))
            .sort((a, b) => ((b.r.use === kind) - (a.r.use === kind)) || (b.r.mlPerL - a.r.mlPerL) || (a.i - b.i));
          for (const { r, i } of ordered) {
            pick.appendChild(Object.assign(document.createElement('option'), {
              value: String(i),
              // The mark goes straight after the strength, where a phone's
              // closed pick still shows it.
              textContent: `${r.label}${r === best ? ' (label maximum)' : ''} - ${r.what}`,
            }));
          }
          pick.appendChild(Object.assign(document.createElement('option'), { value: OTHER_RATE, textContent: 'Other rate (type it in)' }));
          const typedBox = document.createElement('input');
          typedBox.type = 'text';
          typedBox.className = 'product-rate-other';
          typedBox.placeholder = 'e.g. 8 mL / L';
          typedBox.value = product.dilutionRate || '';

          const saved = product.dilutionRate;
          const match = rateTypedRows.has(product) ? null
            : (ordered.find(({ r }) => r.use === kind && sameRateText(r.label, saved))
              || ordered.find(({ r }) => sameRateText(r.label, saved)));
          const typedMode = rateTypedRows.has(product) || (!match && !!String(saved || '').trim());
          pick.value = match ? String(match.i) : (typedMode ? OTHER_RATE : '');
          typedBox.classList.toggle('hidden', !typedMode);

          // What the mix and rate were when the concentrate was last worked
          // out, to tell the app's figure from one the technician typed.
          let shown = { mix: product.totalMixApplied, rate: product.dilutionRate };
          function refill() {
            const before = autoConcentrate(product.productName, shown.mix, shown.rate);
            shown = { mix: product.totalMixApplied, rate: product.dilutionRate };
            if (!concentrateIsAuto(product, before)) return;
            const worked = autoConcentrate(product.productName, product.totalMixApplied, product.dilutionRate);
            if (worked === String(product.concentrateUsed || '').trim()) return;
            if (!worked && !before) return;
            product.concentrateUsed = worked;
            concentrateInput.value = worked;
          }
          mixInput.addEventListener('input', refill);
          concentrateInput.addEventListener('input', () => {
            if (concentrateInput.value.trim()) concentrateTypedRows.add(product);
            else concentrateTypedRows.delete(product);
          });
          pick.addEventListener('change', () => {
            if (pick.value === OTHER_RATE) {
              rateTypedRows.add(product);
              product.dilutionRate = '';
              typedBox.value = '';
              typedBox.classList.remove('hidden');
              typedBox.focus();
            } else {
              rateTypedRows.delete(product);
              product.dilutionRate = pick.value === '' ? '' : rates[Number(pick.value)].label;
              typedBox.classList.add('hidden');
            }
            refill();
          });
          // v226 (BREAK-4): a typed strength that can't be right, or is above
          // the label's highest rate, is said under the box. It stays as
          // typed (it is the record), but an impossible one fills nothing in.
          const rateNote = document.createElement('p');
          rateNote.className = 'field-note field-note-warn product-rate-warn hidden';
          const checkRate = () => {
            const w = !typedBox.classList.contains('hidden') && P.rateWarning ? P.rateWarning(typedBox.value, north ? [] : rates) : (north ? NORTH_RATE_NOTE : '');
            rateNote.textContent = w;
            rateNote.classList.toggle('hidden', !w);
          };
          typedBox.addEventListener('input', () => { product.dilutionRate = typedBox.value; refill(); checkRate(); });
          pick.addEventListener('change', checkRate);
          row.appendChild(pick);
          row.appendChild(typedBox);
          row.appendChild(rateNote);
          checkRate();
          card.appendChild(row);
        }

        // v207 (group C): a product typed in, or one whose formulation is not
        // known, gives an amount, and its concentrate only if it was diluted.
        const diluted = P && P.needsConcentrate ? P.needsConcentrate(product.productName) : !readyToUse;
        if (diluted || (!readyToUse && !other && !product.productName)) {
          const concentrateInput = textRow('Concentrate used *', 'concentrateUsed', 'e.g. 60 mL');
          const mixInput = textRow('Total mix applied *', 'totalMixApplied', 'e.g. 8 L');
          const labelRates = !other && P && P.ratesFor ? P.ratesFor(product.productName) : [];
          if (labelRates.length) labelRateRow(labelRates, concentrateInput, mixInput);
          else textRow('Dilution rate', 'dilutionRate', 'e.g. 8 mL / L');
        } else if (readyToUse) {
          textRow('Amount applied *', 'totalMixApplied', 'e.g. 35 g, 14 stations');
        } else {
          textRow('Amount applied *', 'totalMixApplied', 'e.g. 8 L of mix, 35 g, 14 stations');
          textRow('Concentrate used (if diluted)', 'concentrateUsed', 'e.g. 60 mL');
        }
        textRow('Batch / lot number', 'batchNumber', 'from the label');

        cardsWrap.appendChild(card);
      });
    }
    redraw();

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-outline';
    addBtn.textContent = '+ Add Product';
    addBtn.addEventListener('click', () => {
      products.push({ id: DB.uid(), areaApplied: [] });
      redraw();
    });

    wrap.appendChild(cardsWrap);
    wrap.appendChild(baitHint);
    wrap.appendChild(addBtn);
    // v228 (VET-12): the method above changed, so the picks are drawn again.
    wrap.__redrawProducts = redraw;
    wrap.dataset.baitsOnlyWith = baitRule ? baitRule.field : '';
    return wrap;
  }

  function renderPhotosField(field) {
    const wrap = document.createElement('div');
    wrap.className = 'photo-field';
    const grid = document.createElement('div');
    grid.className = 'photo-field-grid';

    const photos = pendingSectionValues[field.id] || [];
    // v238, the photo coach (photo-coach.js): a photo added here that looks
    // blurry, too dark or washed out gets a line under the photos, Retake
    // or Keep it. Kept for this box only, never in the report. Retake
    // replaces that photo once the new one is in; closing the camera
    // without a shot changes nothing.
    const coachFlags = new Map(); // photo id -> why, until answered
    let coachFor = null;          // the photo the line is about
    let coachReplaces = null;     // the photo the next camera shot replaces
    const coachSlot = document.createElement('div');
    coachSlot.className = 'photo-coach-slot';

    // v238 review (R3-238-6): the line says which photo it is about when the
    // box has more than one (that tile is marked too), and once it is
    // answered it moves on to the next flagged photo here, so none is left
    // with an orange edge and nothing to answer. The next line waits until
    // the answered one has gone (photo-coach.js HOLD_MS), so a double tap
    // does not answer it too (R3-238-1).
    let coachRestUntil = 0;
    function coachTarget() {
      const p = coachFor && photos.find((x) => x.id === coachFor && coachFlags.has(x.id));
      if (p) return p;
      for (let i = photos.length - 1; i >= 0; i--) if (coachFlags.has(photos[i].id)) return photos[i];
      return null;
    }
    function coachRest() {
      const hold = (window.PhotoCoach && window.PhotoCoach.HOLD_MS) || 700;
      coachRestUntil = Date.now() + hold;
      setTimeout(() => { if (wrap.isConnected) redrawGrid(); }, hold + 30);
    }
    function drawCoach() {
      // A line just answered keeps its place until it goes by itself.
      Array.from(coachSlot.children).forEach((n) => { if (!n.classList.contains('photo-coach-done')) n.remove(); });
      const p = Date.now() < coachRestUntil ? null : coachTarget();
      if (!p || !window.PhotoCoach) return;
      coachFor = p.id;
      coachSlot.innerHTML = '';
      const at = photos.indexOf(p);
      coachSlot.appendChild(window.PhotoCoach.strip({
        why: coachFlags.get(p.id), id: p.id,
        label: photos.length > 1 ? `Photo ${at + 1}` : '',
        onRetake: () => { coachReplaces = p.id; coachFor = null; coachRest(); cameraInput.click(); },
        onKeep: () => { coachFlags.delete(p.id); coachFor = null; coachRest(); redrawGrid(); },
      }));
    }

    function redrawGrid() {
      grid.innerHTML = '';
      const about = Date.now() < coachRestUntil ? null : coachTarget();
      photos.forEach((p, idx) => {
        const tile = document.createElement('div');
        tile.className = 'photo-field-tile' + (coachFlags.has(p.id) ? ' photo-coach-flagged' : '')
          + (about && about.id === p.id && photos.length > 1 ? ' photo-coach-current' : '');
        const url = trackUrl(URL.createObjectURL(p.blob));
        const img = document.createElement('img');
        img.src = url;
        tile.appendChild(img);
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'photo-field-remove';
        del.textContent = '✕';
        del.addEventListener('click', () => {
          photos.splice(idx, 1);
          pendingSectionValues[field.id] = photos;
          redrawGrid();
        });
        tile.appendChild(del);
        grid.appendChild(tile);
      });
      drawCoach();
      // v198: the "a photo is required" line goes once there is one, and
      // comes back if it is removed. It used to stay beside the photo, so it
      // read as though the photo had not taken.
      if (wrap.__syncRequired) wrap.__syncRequired();
    }
    redrawGrid();
    // The AI status used to live here, because analysis started the moment a
    // photo was added. It is on the report screen's own button now — one
    // place, pressed once, when the technician has finished photographing.


    // Two inputs, because one cannot do both jobs. `capture` tells a phone to
    // open the camera and skip the gallery entirely — which is right when you
    // are standing in front of the thing, and wrong when the photograph is
    // already on the phone, taken earlier or sent by the client. Without a
    // second input there was no way to attach one.
    // Each photo is made a sensible size first (photo-prep.js): a phone camera
    // photo straight from the camera app is several megabytes, too big to
    // store, sync and have the AI read. That takes a moment, so the section
    // these are for is noted first and they are only added if it is still
    // the one open.
    async function addFiles(list, fromCamera) {
      const files = Array.from(list || []).filter(Boolean);
      const replaces = fromCamera ? coachReplaces : null;
      coachReplaces = null;
      if (!files.length) return;
      const sectionValues = pendingSectionValues;
      const prepared = [];
      // v226 (bug hunt TAP-2): a file Scope cannot read as a photo (a text
      // file, a HEIC picture on a Windows PC) is not kept. It was, as a
      // broken picture that counted as the required photo and printed in
      // the PDF as the evidence. The inspection screen has refused these
      // since v211.
      let refused = 0;
      for (const file of files) {
        const checked = window.PhotoPrep && window.PhotoPrep.prepareChecked
          ? await window.PhotoPrep.prepareChecked(file)
          : { blob: window.PhotoPrep ? await window.PhotoPrep.prepare(file) : file, readable: true };
        if (!checked.readable) { refused += 1; continue; }
        prepared.push(checked.blob);
      }
      if (sectionValues !== pendingSectionValues) {
        toast('Those photos were not added: the section was closed while they were being prepared. Add them again.');
        return;
      }
      if (refused && window.PhotoPrep && window.PhotoPrep.refusedMessage) toast(window.PhotoPrep.refusedMessage(refused, files.length));
      if (!prepared.length) return;
      const added = prepared.map((blob) => ({ id: DB.uid(), blob }));
      const at = replaces ? photos.findIndex((x) => x.id === replaces) : -1;
      if (at !== -1) {
        // The person tapped Retake: the new photo takes the old one's place.
        photos.splice(at, 1, added[0]);
        coachFlags.delete(replaces);
        for (const p of added.slice(1)) photos.push(p);
      } else {
        for (const p of added) photos.push(p);
      }
      pendingSectionValues[field.id] = photos;
      redrawGrid();
      // The coach looks at each new photo on the phone (nothing is sent).
      if (window.PhotoCoach) {
        for (const p of added) {
          window.PhotoCoach.check(p.blob).then((res) => {
            if (!res || sectionValues !== pendingSectionValues || !photos.includes(p)) return;
            coachFlags.set(p.id, res.why);
            coachFor = p.id;
            redrawGrid();
          }, () => {});
        }
      }
      // Nothing is sent anywhere here, deliberately. See the note on the
      // AI button below: analysis happens once, when the technician says so.
    }

    const cameraInput = document.createElement('input');
    cameraInput.type = 'file';
    cameraInput.accept = 'image/*';
    // setAttribute, not the property. `capture` is what tells a phone to open
    // the camera rather than the gallery, and assigning the property does not
    // reliably reflect to the attribute — which is how this ends up opening
    // the photo library on the one device nobody tested.
    cameraInput.setAttribute('capture', 'environment');
    cameraInput.className = 'hidden';
    cameraInput.addEventListener('change', () => { addFiles(cameraInput.files, true); cameraInput.value = ''; });

    const importInput = document.createElement('input');
    importInput.type = 'file';
    importInput.accept = 'image/*';
    // No `capture`, so this opens the gallery or the file picker. Multiple,
    // because importing is usually a batch — a set of shots taken before the
    // report was started, or a handful the client emailed through.
    importInput.multiple = true;
    importInput.className = 'hidden';
    importInput.addEventListener('change', () => { addFiles(importInput.files); importInput.value = ''; });

    const buttonRow = document.createElement('div');
    buttonRow.className = 'row gap photo-field-buttons';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-outline flex1';
    addBtn.textContent = '📷 Take Photo';
    addBtn.addEventListener('click', () => { coachReplaces = null; cameraInput.click(); });

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'btn btn-secondary flex1';
    importBtn.textContent = '🖼 Import';
    importBtn.addEventListener('click', () => importInput.click());

    buttonRow.append(addBtn, importBtn);

    wrap.appendChild(grid);
    wrap.appendChild(coachSlot);
    wrap.appendChild(buttonRow);
    wrap.appendChild(cameraInput);
    wrap.appendChild(importInput);

    // v144: a photo that must be taken says so, and has one way out: the
    // reason it could not be, which prints where the photo would have been.
    if (field.photoRequired) {
      const utils = window.ReportSchemaUtils;
      const key = utils.noPhotoReasonKey(field);
      const must = document.createElement('div');
      must.className = 'photo-required';
      const note = document.createElement('p');
      note.className = 'photo-required-note';
      note.textContent = field.photoRequired === true
        ? 'A photo is required here before the report can be signed.'
        : 'A photo is required if anything outside the living space blocked the view. One photo can show several.';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'btn-link photo-required-toggle';
      toggle.textContent = 'Could not photograph it?';
      const reason = document.createElement('input');
      reason.type = 'text';
      reason.maxLength = 200;
      reason.className = 'photo-required-reason';
      reason.placeholder = 'Why not? e.g. client asked for no photos, unsafe to reach';
      reason.setAttribute('aria-label', 'Reason no photo could be taken: ' + field.label);
      reason.value = pendingSectionValues[key] || '';
      reason.classList.toggle('hidden', !reason.value);
      toggle.addEventListener('click', () => { reason.classList.remove('hidden'); reason.focus(); });
      reason.addEventListener('input', () => {
        const v = reason.value.trim();
        if (v) pendingSectionValues[key] = v; else delete pendingSectionValues[key];
      });
      must.append(note, toggle, reason);
      wrap.appendChild(must);
      wrap.__syncRequired = () => {
        const has = photos.length > 0;
        note.classList.toggle('hidden', has);
        // The "could not photograph it" way out is for a missing photo.
        toggle.classList.toggle('hidden', has);
        if (has && !reason.value) reason.classList.add('hidden');
      };
      wrap.__syncRequired();
    }

    // A focused species-level read of one field's photos, separate from
    // triggersAiFill's whole-section drafting above — see identifiesInsects
    // in pest-treatment-schema.js and handleIdentifyPest in the Edge
    // Function. Suggestion only: applying a match is a deliberate tap, never
    // automatic.
    if (field.identifiesInsects) {
      const identifyBtn = document.createElement('button');
      identifyBtn.type = 'button';
      identifyBtn.className = 'btn btn-outline';
      identifyBtn.textContent = '🔍 Identify Pest';

      const resultsEl = document.createElement('div');
      resultsEl.className = 'identify-pest-results hidden';

      function renderResults(identifications, options) {
        resultsEl.innerHTML = '';
        if (!identifications.length) {
          const empty = document.createElement('p');
          empty.className = 'identify-pest-empty';
          // Two different things produce an empty answer and they need
          // different responses from the technician. A poor photo should be
          // retaken. A good photo of damage, workings or a mud tube should
          // NOT be — this tool identifies insects, and since the prompt was
          // tightened it deliberately declines to read a cause from damage
          // alone, because mud tubes are built by ants too and rotted timber
          // looks like eaten timber. Telling someone to retake a sharp,
          // correct photograph sends them back to a wall for nothing.
          empty.textContent = 'No insect identified. If this photo shows damage, '
            + 'workings or a mud tube rather than the insect itself, that is expected — '
            + 'finish the inspection and those are read into the report instead. '
            + 'If you did photograph an insect, try a closer or sharper shot.';
          resultsEl.appendChild(empty);
          resultsEl.classList.remove('hidden');
          return;
        }
        for (const id of identifications) {
          const card = document.createElement('div');
          card.className = 'identify-pest-card';
          card.innerHTML = `
            <div class="identify-pest-name">${escapeHtml(id.commonName)}${id.scientificName ? ` <span class="identify-pest-sci">(${escapeHtml(id.scientificName)})</span>` : ''}</div>
            <div class="identify-pest-confidence identify-pest-confidence-${escapeHtml(id.confidence)}">${escapeHtml(id.confidence)} confidence</div>
            <div class="identify-pest-reasoning">${escapeHtml(id.reasoning)}</div>
          `;
          if (id.matchedCategory && options.includes(id.matchedCategory)) {
            const applyBtn = document.createElement('button');
            applyBtn.type = 'button';
            applyBtn.className = 'btn btn-secondary identify-pest-apply';
            applyBtn.textContent = `+ Apply "${id.matchedCategory}" to Target Pest(s)`;
            applyBtn.addEventListener('click', () => {
              const current = new Set(pendingSectionValues.targetPests || []);
              current.add(id.matchedCategory);
              pendingSectionValues.targetPests = Array.from(current);
              renderCurrentSectionFields();
              toast(`Added "${id.matchedCategory}" to Target Pest(s)`);
            });
            card.appendChild(applyBtn);
          }
          resultsEl.appendChild(card);
        }
        resultsEl.classList.remove('hidden');
      }

      identifyBtn.addEventListener('click', async () => {
        if (!photos.length) { toast('Add a photo first.'); return; }
        if (!window.AI || !window.AI.identifyPest) { toast('AI features need you signed in and online — they are off in demo mode. Your photos are still saved.'); return; }
        identifyBtn.disabled = true;
        identifyBtn.textContent = '🔍 Identifying…';
        try {
          const section = findSection(currentSectionId);
          const targetField = section && (section.fields || []).find((f) => f.id === 'targetPests');
          const options = (targetField && targetField.options) || [];
          const result = await window.AI.identifyPest(photos.map((p) => p.blob), options);
          renderResults(result.identifications || [], options);
        } catch (err) {
          console.warn('[report] pest identification failed:', err.message || err);
          toast('Could not identify the pest: ' + aiErrorText(err));
        } finally {
          identifyBtn.disabled = false;
          identifyBtn.textContent = '🔍 Identify Pest';
        }
      });

      wrap.appendChild(identifyBtn);
      wrap.appendChild(resultsEl);
    }

    // Species + termite susceptibility per tree photographed — feeds
    // treeAssessmentNotes in the same section (Conducive Conditions), one
    // tap at a time. See identifiesTrees in report-schema.js and
    // handleIdentifyTree in the Edge Function.
    if (field.identifiesTrees) {
      const identifyTreeBtn = document.createElement('button');
      identifyTreeBtn.type = 'button';
      identifyTreeBtn.className = 'btn btn-outline';
      identifyTreeBtn.textContent = '🌳 Identify Tree';

      const treeResultsEl = document.createElement('div');
      treeResultsEl.className = 'identify-pest-results hidden';

      function renderTreeResults(trees) {
        treeResultsEl.innerHTML = '';
        if (!trees.length) {
          const empty = document.createElement('p');
          empty.className = 'identify-pest-empty';
          empty.textContent = 'No tree clearly identifiable in these photos — try a closer, clearer shot.';
          treeResultsEl.appendChild(empty);
          treeResultsEl.classList.remove('hidden');
          return;
        }
        for (const tree of trees) {
          const card = document.createElement('div');
          card.className = 'identify-pest-card';
          // Proximity is often the whole decision — a susceptible tree ten
          // metres away matters far less than a moderate one against the
          // slab — so it goes on the card, not buried in the reasoning.
          const where = { overhanging: 'Overhangs the building', adjacent: 'Right beside the building', nearby: 'Near the building', distant: 'Well away from the building' }[tree.proximityToStructure];
          const roots = tree.rootRisk && tree.proximityToStructure !== 'distant';
          const prox = where
            ? `<div class="identify-pest-meta">${where}${roots ? ' · roots may lift paving or slab edges' : ''}</div>`
            : '';
          card.innerHTML = `
            <div class="identify-pest-name">${escapeHtml(tree.species)}</div>
            <div class="identify-pest-confidence identify-pest-confidence-${escapeHtml(tree.susceptibility)}">${escapeHtml(tree.susceptibility)} termite susceptibility</div>
            ${prox}
            <div class="identify-pest-reasoning">${escapeHtml(tree.reasoning)}</div>
            ${tree.recommendDrilling ? '<div class="identify-pest-flag">⚠ Worth drilling / further inspection</div>' : ''}
          `;
          const applyBtn = document.createElement('button');
          applyBtn.type = 'button';
          applyBtn.className = 'btn btn-secondary identify-pest-apply';
          applyBtn.textContent = '+ Add to Tree Notes';
          applyBtn.addEventListener('click', () => {
            // reportNote is written for the client to read. reasoning is the
            // AI explaining itself to the technician — bark texture, why it
            // called the species — which has no business in a client's
            // report. Older responses have no reportNote, so fall back.
            const line = tree.reportNote
              || `${tree.species} — ${tree.susceptibility} termite susceptibility. ${tree.reasoning}`
                 + (tree.recommendDrilling ? ' Recommend drilling/further inspection.' : '');
            const existing = pendingSectionValues.treeAssessmentNotes || '';
            pendingSectionValues.treeAssessmentNotes = existing ? `${existing}\n${line}` : line;
            renderCurrentSectionFields();
            toast('Added to Tree Species & Termite Susceptibility notes');
          });
          card.appendChild(applyBtn);
          treeResultsEl.appendChild(card);
        }
        treeResultsEl.classList.remove('hidden');
      }

      identifyTreeBtn.addEventListener('click', async () => {
        if (!photos.length) { toast('Add a photo first.'); return; }
        if (!window.AI || !window.AI.identifyTree) { toast('AI features need you signed in and online — they are off in demo mode. Your photos are still saved.'); return; }
        identifyTreeBtn.disabled = true;
        identifyTreeBtn.textContent = '🌳 Identifying…';
        try {
          const result = await window.AI.identifyTree(photos.map((p) => p.blob));
          renderTreeResults(result.trees || []);
        } catch (err) {
          console.warn('[report] tree identification failed:', err.message || err);
          toast('Could not identify the tree: ' + aiErrorText(err));
        } finally {
          identifyTreeBtn.disabled = false;
          identifyTreeBtn.textContent = '🌳 Identify Tree';
        }
      });

      wrap.appendChild(identifyTreeBtn);
      wrap.appendChild(treeResultsEl);
    }

    // General Site Photos sorts itself automatically on Generate Form (see
    // sortGeneralPhotos in report.js), but a technician working the report
    // straight from the editor — no live inspection involved — needs a way
    // to trigger it without leaving the section. Saves the section first, so
    // a photo just added here is actually there to sort.
    if (field.autoSorts) {
      const sortBtn = document.createElement('button');
      sortBtn.type = 'button';
      sortBtn.className = 'btn btn-outline';
      sortBtn.textContent = '🤖 Sort These Photos Now';
      sortBtn.addEventListener('click', async () => {
        if (!photos.length) { toast('Add a photo first.'); return; }
        if (!window.ReportUI || !window.ReportUI.sortGeneralPhotos) { toast('AI features need you signed in and online — they are off in demo mode. Your photos are still saved.'); return; }
        sortBtn.disabled = true;
        sortBtn.textContent = '🤖 Sorting…';
        try {
          currentReport.sections[currentSectionId] = pendingSectionValues;
          await DB.saveReport(currentReport);
          await window.ReportUI.sortGeneralPhotos(currentJobId);
          renderCurrentSectionFields();
        } catch (err) {
          console.warn('[report] could not sort general photos:', err.message || err);
          toast('Could not sort those photos: ' + aiErrorText(err));
        } finally {
          sortBtn.disabled = false;
          sortBtn.textContent = '🤖 Sort These Photos Now';
        }
      });
      wrap.appendChild(sortBtn);
    }

    return wrap;
  }


  // The site sketch (mud map) pad lives in report-sketch.js since v128. It
  // asks for the job and the section's answers through these two, so it
  // always reads the current ones.
  function renderSketchField(field) {
    return window.ReportSketch.render(field, {
      job: () => currentJob,
      values: () => pendingSectionValues,
      // Last visit's sketch of this property, for the inspection's own site
      // sketch only. The pad offers it behind an explicit tap (overnight run,
      // 28 Nov 2026), never carries it by itself: the picture holds that
      // visit's markers.
      previousSketch: async () => {
        if (field.id !== 'sketchImage' || !currentReport) return null;
        if ((currentReport.documentType || 'timber_pest_inspection') !== 'timber_pest_inspection') return null;
        const previous = await previousInspectionFor(currentJob);
        const from = previous && previous.sections && previous.sections.siteSketch;
        if (!from || !String(from.sketchImage || '').startsWith('data:image/')) return null;
        return {
          image: from.sketchImage,
          data: from.sketchData || '',
          inspectionDate: String((previous.sections.clientDetails || {}).inspectionDate || ''),
          fromJobId: previous.jobId,
        };
      },
      carried: (prev) => {
        if (!currentReport) return;
        appendAudit(currentReport, { event: 'carried-forward', sectionId: 'siteSketch', to: 'Site Sketch', basis: prev.inspectionDate || '' });
      },
    });
  }

  // v243: the builder's plan, marked up (plan-markup.js). It writes the plan
  // and its marked-up copy into the open page's answers, like the sketch, so
  // the page's own Save keeps it, and on a signed certificate asks for the
  // amendment's reason. "Marked up by" is the person doing it, by name: a
  // team member's name, a subcontractor's own name, else the technician
  // named on the certificate. Never an email address on the plan.
  function planMarkerName() {
    const named = (email) => {
      const e = String(email || '').toLowerCase();
      if (!e.includes('@') || !window.Team || !window.Team.nameFor) return '';
      const n = String(window.Team.nameFor(e) || '').trim();
      return n && !n.includes('@') ? n : '';
    };
    if (isSubUser()) {
      const st = window.Subcontractor && window.Subcontractor.state ? window.Subcontractor.state() : null;
      const own = st && st.me && st.me.fullName ? String(st.me.fullName).trim() : '';
      if (own) return own;
    }
    const me = named(auditActor().userEmail)
      || named(window.Unavailability && window.Unavailability.currentEmail ? window.Unavailability.currentEmail() : '');
    if (me) return me;
    const insp = currentReport && currentReport.sections && currentReport.sections.inspector;
    const typed = insp && insp.inspectorName ? String(insp.inspectorName).trim() : '';
    return typed && !typed.includes('@') ? typed : '';
  }
  function renderPlanField(field) {
    return window.PlanMarkup.render(field, {
      job: () => currentJob,
      values: () => pendingSectionValues,
      signed: () => !!(currentReport && currentReport.finalizedAt),
      markerName: planMarkerName,
      // The diagram above is not needed once a plan is marked up
      // (requiredUnless), so its star follows.
      changed: () => { if (formRenderer && formRenderer.refreshVisibility) formRenderer.refreshVisibility(); },
    });
  }

  function renderSummary() {
    const s = (id) => currentReport.sections[id] || {};
    const access = s('access');
    const findings = s('findings');
    const conducive = s('conducive');

    const rows = [
      ['Are there any areas that were hindered and access should be gained?', access.hinderedObstructions, 'access'],
      ['Are there any areas that were restricted and access should be gained?', access.restrictedAccess, 'access'],
      ['Are there any areas that are High Risk and access should be gained?', access.highRiskAreas, 'access'],
      ['Were active termites found?', findings.liveTermitesFound, 'findings'],
      ['Was a termite nest located?', findings.nestFound, 'findings'],
      ['Was visible evidence of termite workings or damage found?', findings.workingsFound, 'findings'],
      ['Was evidence of borers of seasoned timber found?', findings.borersFound, 'findings'],
      ['Was visible evidence of damage caused by fungal decay?', conducive.fungalDecayFound, 'conducive'],
      ['Is a termite treatment recommended?', findings.treatmentRecommended, 'findings'],
      ['Susceptibility of this property to termites', findings.susceptibility, 'findings'],
    ];

    const wrap = document.createElement('div');
    wrap.className = 'summary-list';
    for (const [label, value, srcSection] of rows) {
      const flagged = value === 'Yes' || value === 'HIGH' || value === 'MODERATE';
      const row = document.createElement('div');
      row.className = 'summary-row';
      row.innerHTML = `
        <span class="summary-flag ${flagged ? 'flag-red' : 'flag-green'}"></span>
        <span class="summary-label">${escapeHtml(label)}</span>
        <span class="summary-value">${value ? escapeHtml(value) : '—'}</span>
      `;
      row.addEventListener('click', () => openSectionEditor(srcSection));
      wrap.appendChild(row);
    }
    wrap.appendChild(Object.assign(document.createElement('p'), {
      className: 'empty-hint',
      textContent: 'This summary updates automatically from your answers in Findings & Observations, Areas We Were Unable to Inspect and Conducive Conditions — tap any row to jump there.',
    }));
    sectionFieldsEl.appendChild(wrap);
  }

  function renderPestTreatmentSummary() {
    const s = (id) => currentReport.sections[id] || {};
    const client = s('clientDetails');
    const pest = s('pestIdentification');
    const treatment = s('treatmentDetails');
    const chemicals = s('chemicals');
    const safety = s('safety');
    const recs = s('recommendations');

    const products = chemicals.products || [];
    const productsSummary = products.map((p) => p.productName).filter(Boolean).join(', ');

    const rows = [
      ['Job category', client.jobCategory, 'clientDetails'],
      ['Target pest(s)', (pest.targetPests || []).join(', '), 'pestIdentification'],
      ['Infestation level', pest.infestationLevel, 'pestIdentification'],
      ['Treatment method(s)', (treatment.treatmentMethods || []).join(', '), 'treatmentDetails'],
      ['Products used', productsSummary, 'chemicals'],
      ['Re-entry period', safety.reEntryPeriod, 'safety'],
      ['Follow-up treatment required?', recs.followUpRequired, 'recommendations'],
    ];

    const wrap = document.createElement('div');
    wrap.className = 'summary-list';
    for (const [label, value, srcSection] of rows) {
      const flagged = value === 'Yes' || value === 'High';
      const row = document.createElement('div');
      row.className = 'summary-row';
      row.innerHTML = `
        <span class="summary-flag ${flagged ? 'flag-red' : 'flag-green'}"></span>
        <span class="summary-label">${escapeHtml(label)}</span>
        <span class="summary-value">${value ? escapeHtml(value) : '—'}</span>
      `;
      row.addEventListener('click', () => openSectionEditor(srcSection));
      wrap.appendChild(row);
    }
    wrap.appendChild(Object.assign(document.createElement('p'), {
      className: 'empty-hint',
      textContent: 'This summary updates automatically from your answers in Client Details, Pest Identification, Treatment Details, Chemicals / Products Used and Recommendations & Follow-Up — tap any row to jump there.',
    }));
    sectionFieldsEl.appendChild(wrap);
  }

  function renderFixedTerms() {
    const wrap = document.createElement('div');
    wrap.className = 'terms-text';
    // v214: the business's own terms when it has them, or the terms frozen
    // when the report was signed (report-terms.js).
    wrap.innerHTML = window.ReportPrint.termsFor
      ? window.ReportPrint.termsFor(currentReport, currentJob)
      : ((currentJob && currentJob.jobType === 'pest_treatment') ? window.ReportPrint.FIXED_TERMS_HTML_PEST : window.ReportPrint.termsHtmlFor(currentReport));
    sectionFieldsEl.appendChild(wrap);
  }

  // Writes the open section's answers into the report: each change audited,
  // the report saved, the unsaved-work draft cleared. Resolves to what it did,
  // or to null when nothing was saved (an amendment with no reason given, or
  // a subcontractor's report that has already been submitted). Shared by
  // "Save & Back to Report" and the Finish step (v169).
  // Audit lines written on this screen since the last save and not stored yet
  // go onto the stored copy that is about to be saved (v211 review, R1): "Start
  // from last visit's sketch" writes its carried-forward line here, and the
  // re-read below threw it away whenever the report was already stored. The
  // trail stays in time order.
  function keepAuditLinesHeldHere(held, stored) {
    const mine = held && Array.isArray(held.auditLog) ? held.auditLog : [];
    if (!mine.length) return;
    const key = (a) => (a ? [a.at, a.event, a.sectionId || '', a.fieldId || '', a.userEmail || ''].join('|') : '');
    const theirs = Array.isArray(stored.auditLog) ? stored.auditLog : [];
    const have = new Set(theirs.map(key));
    const extra = mine.filter((a) => a && !have.has(key(a)));
    if (!extra.length) return;
    stored.auditLog = theirs.concat(extra).map((a, i) => ({ a, i }))
      .sort((x, y) => ((Number(x.a && x.a.at) || 0) - (Number(y.a && y.a.at) || 0)) || (x.i - y.i))
      .map((x) => x.a);
  }

  // v215 review: a plan the client said No to in full has nothing to quote,
  // but an amount v214 worked out (or a phone still on v214 saved) can still
  // be stored on it. It was signed with that amount, which the screen said
  // was not there, and the client page then offered it to accept. Cleared
  // here, audited like any other change to it, when the plan is opened and
  // again at the moment it is signed. Never on a signed plan (quoteBoxFor
  // keeps the amount a plan signed before v215 was signed with).
  // Returns true when it changed the report (the caller saves it).
  function settleDeclinedQuote(report) {
    const PO = window.PlanOptions;
    if (!report || report.finalizedAt || !report.sections || !PO || typeof PO.declinedAll !== 'function' || !PO.isPlan(report)) return false;
    if (!PO.declinedAll(PO.optionsOfReport(report))) return false;
    const q = PO.applyQuote(report);
    if (!q.changed) return false;
    const warrantySection = findSection('warranty');
    appendAudit(report, {
      event: 'field-changed', sectionId: 'warranty',
      sectionTitle: warrantySection ? warrantySection.title : 'Warranty',
      fieldId: 'quotedAmount', label: warrantySection ? fieldLabel(warrantySection, 'quotedAmount') : 'Quoted amount (inc GST)',
      from: summariseValue(q.from), to: summariseValue(q.to), reason: '',
    });
    return true;
  }

  async function commitSection() {
    // Text left in an "Add other…" box is added, as if "+ Add" were tapped
    // (v211, button-mash M3): Save, Next, Skip and Back all come through here.
    formRenderer.commitPending();
    // Two copies of one report (v211, button-mash M17): the stored report is
    // read again first, and only what this screen changes goes onto it (this
    // section, its audit lines, the carried note). Before, the copy read when
    // the report was opened was saved whole, so Client Details saved in one
    // tab was wiped when another tab saved Inspector Details. A report not
    // stored yet (just started) is kept as it is.
    if (currentReport && currentReport.jobId) {
      const latest = await DB.getReport(currentReport.jobId).catch(() => null);
      if (latest && currentReport && latest.jobId === currentReport.jobId) {
        if (!latest.sections || typeof latest.sections !== 'object') latest.sections = {};
        keepAuditLinesHeldHere(currentReport, latest);
        currentReport = latest;
      }
    }
    const section = findSection(currentSectionId);
    // v212: the refill record's totals, worked out from its fill point rows.
    if (currentSectionId === 'reticRefill' && window.SystemRecords) window.SystemRecords.applyWorkedOut(pendingSectionValues);
    // v214: the plan's options as they were before this save, and its quoted
    // amount worked out from them when the warranty page itself is saved.
    const planOptionsBefore = currentReport.sections.actions ? currentReport.sections.actions.priceOptions : undefined;
    if (currentSectionId === 'warranty' && window.PlanOptions && window.PlanOptions.isPlan(currentReport)) {
      const PO = window.PlanOptions;
      // v215: No to every option leaves it blank (nothing to quote); a plan
      // signed before v215 keeps the amount it was signed with (quoteBoxFor).
      if (typeof PO.quoteBoxFor === 'function') {
        const stored = currentReport.sections.warranty ? currentReport.sections.warranty.quotedAmount : undefined;
        const box = PO.quoteBoxFor(currentReport, stored);
        if (box.mode === 'worked') pendingSectionValues.quotedAmount = box.amount;
        else if (box.mode === 'declined') delete pendingSectionValues.quotedAmount;
      } else {
        const worked = PO.quoteFor(PO.optionsOfReport(currentReport));
        if (worked) pendingSectionValues.quotedAmount = worked;
      }
    }
    // v207: a name or date filled in for a signature nobody gave is not saved.
    const signedOnly = withoutUnsignedPrefill(pendingSectionValues);
    if (signedOnly !== pendingSectionValues) {
      for (const id of Object.keys(pendingSectionValues)) if (!(id in signedOnly)) delete pendingSectionValues[id];
      Object.assign(pendingSectionValues, signedOnly);
    }
    const changes = diffSection(section, currentReport.sections[currentSectionId], pendingSectionValues);
    // v231 review (R2-4, R3-5): when the client's agreement signature was
    // drawn, kept beside it, so the Standard check can tell one signed
    // before the inspection began from one signed after. Not on the form,
    // never printed.
    if (currentSectionId === 'agreement') keepAgreementSignedAt(currentReport.sections.agreement, pendingSectionValues);

    // Signed and submitted: it is with the business now (v166). The server
    // would refuse the save, so say so here rather than let it look saved.
    if (currentReport.finalizedAt && changes.length && isSubUser()) {
      toast(`This report has been submitted. Ask ${window.Subcontractor.hostName()} to send it back if it needs a change.`);
      return null;
    }

    // Amending a finalized report is allowed — corrections are a normal part
    // of the job — but it must be deliberate and explained. This mirrors ODK's
    // track-changes-reasons=on-form-edit: the document can change, but not
    // quietly. An unexplained amendment to a signed-off compliance report is
    // exactly what an insurer will ask about.
    let reason = '';
    // v226 (bug hunt OWN-1): an amendment corrects an answer; it cannot take
    // one away. Clearing the signature and giving a reason left a report that
    // still said "Signed and finalized", offered Send, and printed with no
    // signature. A signature, or any answer the report needs, can be
    // replaced but not emptied.
    if (currentReport.finalizedAt && changes.length && section) {
      const blank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
      const before = currentReport.sections[currentSectionId] || {};
      const emptied = changes.map((c) => section.fields.find((f) => f.id === c.fieldId)).filter((f) => f
        && !blank(before[f.id]) && blank(pendingSectionValues[f.id])
        && (f.type === 'signature' || (f.required && isFieldVisible(f, pendingSectionValues))));
      if (emptied.length) {
        const sig = emptied.find((f) => f.type === 'signature');
        toast(sig
          ? 'A signed report keeps its signature. Draw the new signature before saving.'
          : `A signed report can't have "${emptied[0].label}" left empty. Put the right answer in before saving.`);
        return null;
      }
    }
    // v243 review (R3-6): an answer's own data (the builder's plan's marks,
    // `dataField`) is part of that answer, not a second change to name.
    const named = changes.filter((c) => !(section && section.fields.some((f) => f.dataField === c.fieldId
      && changes.some((o) => o.fieldId === f.id))));
    if (currentReport.finalizedAt && changes.length) {
      const summary = named.slice(0, 3).map((c) => c.label).join(', ');
      reason = (await askPrompt(
        `This report was signed on ${fmtDate(currentReport.finalizedAt)}.\n\n`
        + `You are changing: ${summary}${named.length > 3 ? ` and ${named.length - 3} more` : ''}.\n\n`
        + 'Say why in a few words. It is kept in the report\'s history:',
        '',
        { title: 'Why the change?', okLabel: 'Save the change', multiline: true,
          placeholder: 'e.g. Corrected unit number after the client called' }
      ) || '').trim();
      if (!reason) {
        toast('Not changed. A reason is needed to change a signed report.');
        return null;
      }
    }

    for (const change of changes) {
      appendAudit(currentReport, {
        event: 'field-changed',
        sectionId: currentSectionId,
        sectionTitle: section ? section.title : currentSectionId,
        fieldId: change.fieldId,
        label: change.label,
        from: change.from,
        to: change.to,
        reason,
      });
    }

    recordAiReview();

    // Which sections are on screen BEFORE this save, so a change in that list
    // can be explained rather than just happening.
    //
    // Answering "Is the existing termite management system adequate?" with
    // anything other than "Adequate" adds two whole sections — a proposed
    // works page and a warranty page. That is correct behaviour and it is
    // also how a technician ends up back at the report asking what triggered
    // the action plan, because the answer that caused it was three fields up
    // in a different section and may well have been an AI suggestion they
    // tapped. The cause and the effect were never shown together.
    const sectionsBefore = new Set(visibleSchema(currentSchema(), currentReport).map((s) => s.id));

    // v207 review (group C): a new report date moves a worked-out next visit
    // date with it (one somebody typed is left alone).
    followReportDateChange(currentReport.sections[currentSectionId], pendingSectionValues);
    currentReport.sections[currentSectionId] = pendingSectionValues;
    // v214: options changed, so the quoted amount the client page shows
    // follows (plan-options.js), audited with this save's reason.
    if (currentSectionId !== 'warranty' && window.PlanOptions && window.PlanOptions.isPlan(currentReport)) {
      const q = window.PlanOptions.applyQuote(currentReport, planOptionsBefore);
      if (q.changed) {
        const warrantySection = findSection('warranty');
        appendAudit(currentReport, {
          event: 'field-changed', sectionId: 'warranty',
          sectionTitle: warrantySection ? warrantySection.title : 'Warranty',
          fieldId: 'quotedAmount', label: warrantySection ? fieldLabel(warrantySection, 'quotedAmount') : 'Quoted amount (inc GST)',
          from: summariseValue(q.from), to: summariseValue(q.to), reason,
        });
      }
    }
    // Saving the section the carried answers are in counts as having looked.
    // v207 review (group C): every one of them, when they went into several.
    if (currentReport.sections.carried) noteCarriedSectionSaved(currentSectionId);
    // v212 review: bait station counts corrected on a signed certificate.
    let registerWords = '';
    if (currentReport.finalizedAt && currentSectionId === 'installation' && changes.some((c) => c.fieldId === 'baitStationCounts')) {
      registerWords = await followRegisterCounts(currentJob, currentReport, reason);
    }
    // v231 review (R3-4): an amendment that opens a gap in the Standard
    // check takes its line off a signed report (never puts one on).
    if (currentReport.finalizedAt && changes.length) standardAfterAmendment(currentSectionId, reason);
    await DB.saveReport(currentReport);
    stopAutosave();
    // v226 (OFF-2): unsaved work kept for later stays, while it still differs,
    // except in the boxes just changed and saved (review R1, NEW-1).
    await leaveDraftBehind(currentReport.jobId, currentSectionId, changes.map((c) => c.fieldId));
    keepSignatureIfAsked();
    await carryContactToJob(pendingSectionValues);
    return { section, changes, named, reason, sectionsBefore, registerWords };
  }

  // v218 (30-user test, B27): a phone number or email typed into the report
  // for a job that had none goes onto the job, and onto its client, so Call,
  // Text, the booking email and reminders work. Only into a blank: a job's
  // or client's own phone or email is never replaced from a report (a
  // report can name a tenant or an agent on purpose). Never on a
  // subcontractor's phone: the job and the client are the business's.
  // Best effort: a report must never fail to save because of this.
  async function carryContactToJob(values) {
    try {
      if (!values || isSubUser() || !currentReport || !currentReport.jobId) return;
      const phone = String(values.clientPhone || '').trim();
      const email = String(values.clientEmail || '').trim();
      if (!phone && !email) return;
      const job = await DB.getJob(currentReport.jobId);
      if (!job || job.deletedAt) return;
      const patch = {};
      if (phone && !String(job.clientPhone || '').trim()) patch.clientPhone = phone;
      if (email && !String(job.clientEmail || '').trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) patch.clientEmail = email;
      if (!Object.keys(patch).length) return;
      // The client: the job's own, filled where it is blank; or the one with
      // this phone or email; or a new one, as New Job makes.
      let clientId = job.clientId || null;
      const details = { phone: patch.clientPhone || job.clientPhone || '', email: patch.clientEmail || job.clientEmail || '' };
      if (clientId) {
        const client = await DB.getClient(clientId).catch(() => null);
        if (client) {
          const fill = {};
          if (patch.clientPhone && !String(client.phone || '').trim()) fill.phone = patch.clientPhone;
          if (patch.clientEmail && !String(client.email || '').trim()) fill.email = patch.clientEmail;
          if (Object.keys(fill).length) await DB.saveClient(Object.assign({}, client, fill));
        }
      } else if (window.Clients && DB.getClients && DB.addClient) {
        const existing = window.Clients.matchClient(await DB.getClients(), details);
        clientId = existing ? existing.id
          : (await DB.addClient({ name: job.name || String(values.clientName || '').trim(), phone: details.phone, email: details.email })).id;
        patch.clientId = clientId;
      }
      await DB.updateJob(job.id, patch);
      if (currentJob && currentJob.id === job.id) Object.assign(currentJob, patch);
    } catch (e) {
      console.warn('[report] could not copy the client\'s contact to the job:', e.message || e);
    }
  }

  sectionSaveBtn.addEventListener('click', async () => {
    const saved = await commitSection();
    if (!saved) return;
    // Opened on the way to something (v205): carry on there, not to the list.
    if (afterSectionSave) {
      const then = afterSectionSave;
      afterSectionSave = null;
      sectionSaveBtn.textContent = SECTION_SAVE_LABEL;
      // v226 (VET-10): the job screen and the camera take the button's place
      // under the finger, as the list does below.
      if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
      hide(viewReportSection);
      try { await then(); } catch (e) { if (window.ErrorLog) window.ErrorLog.note(e, 'after a section save'); }
      return;
    }
    // The list takes the button's place under the finger: a second tap of
    // a double-tap must not open whichever row lands there (explorer 2).
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    hide(viewReportSection);
    // v229: opened from Check and sign, so back there.
    if (backToCheckSign()) { announceSectionChanges(saved.sectionsBefore, saved.section); return; }
    renderSectionList();
    show(viewReport);
    const namedCount = (saved.named || saved.changes).length;
    if (saved.reason) toast(`Change saved in the history (${namedCount} answer${namedCount === 1 ? '' : 's'}).${saved.registerWords ? ` ${saved.registerWords}` : ''}`);

    announceSectionChanges(saved.sectionsBefore, saved.section);
  });

  // Why a gated section is on screen, in the words of the answer that put it
  // there. Returns '' for a section that is always shown, which is most of
  // them — a note against every row would just be noise.
  function reasonSectionIsShown(section) {
    const cond = section && section.showIf;
    if (!cond || !currentReport || !currentReport.sections) return '';
    // A page shown unless an answer is given (v210 review: the station pages)
    // is one that was always there; a note on it would be noise.
    if (Object.prototype.hasOwnProperty.call(cond, 'unless')) return '';
    const sourceSection = currentSchema().find((s) => s.id === cond.section);
    const field = sourceSection && sourceSection.fields.find((f) => f.id === cond.field);
    const answer = (currentReport.sections[cond.section] || {})[cond.field];
    if (!field || !answer) return '';
    // Names the QUESTION as well as the answer. "Because you answered 'Present
    // but inadequate'" is a mystery to somebody who does not remember which of
    // forty questions that was the answer to.
    return `Because you answered “${answer}” to “${field.label}”`;
  }

  // Says which sections just appeared or disappeared, and because of what.
  //
  // Named at the moment it happens, while the answer that caused it is still
  // the last thing the technician did. A section quietly appearing in a list
  // of eleven is not noticed until later, and then it is a mystery.
  function announceSectionChanges(beforeIds, savedSection) {
    const after = visibleSchema(currentSchema(), currentReport);
    const afterIds = new Set(after.map((s) => s.id));

    const added = after.filter((s) => !beforeIds.has(s.id));
    const removed = Array.from(beforeIds).filter((id) => !afterIds.has(id));
    if (!added.length && !removed.length) return;

    // The field in the section just saved whose answer did it. There is only
    // ever one gate per section in this schema, so naming the first is
    // naming the cause.
    const trigger = added.concat(
      // A removed section's own showIf still tells us what controlled it.
      removed.map((id) => (currentSchema().find((s) => s.id === id))).filter(Boolean)
    ).map((s) => s.showIf).find((c) => c && c.section === (savedSection && savedSection.id));

    let because = '';
    if (trigger && savedSection) {
      const field = savedSection.fields.find((f) => f.id === trigger.field);
      const answer = pendingSectionValues[trigger.field];
      if (field && answer) {
        because = ` — you answered “${String(answer)}” to “${field.label}”`;
      }
    }

    if (added.length) {
      const names = added.map((s) => s.title).join(' and ');
      toast(`${names} ${added.length === 1 ? 'has' : 'have'} been added to this report${because}.`);
    } else {
      const names = removed
        .map((id) => (currentSchema().find((s) => s.id === id) || {}).title || id)
        .join(' and ');
      toast(`${names} ${removed.length === 1 ? 'is' : 'are'} no longer needed${because}.`);
    }
  }

  // The header arrow is the most instinctive "go back" affordance there is —
  // and until this, tapping it silently threw away anything typed or
  // photographed in the section, with no warning at all. A technician who
  // just took photos and tapped ← (a completely natural thing to do) lost
  // them with no sign anything had gone wrong. Now it only discards after
  // confirming there's actually something to lose, and lets them cancel
  // back into the editor rather than lose work to a habitual tap.
  sectionBackBtn.addEventListener('click', async () => {
    // In the Finish step the arrow is "the question before", and nothing
    // typed is thrown away by it.
    // v229: except one question opened from Check and sign. There the arrow
    // is "leave it as it was" (asked first, as for a section), and it goes
    // back to that page.
    if (finishRun && !finishRun.only) { noteFinishTap(); await finishBack(); return; }
    // Text left in an "Add other…" box counts as a change (v211, M3).
    formRenderer.commitPending();
    const section = findSection(currentSectionId);
    // v207 review: ticks from today's products nobody touched are not
    // changes to discard (withoutUntouchedTicks).
    // v207: nor is a client name or date filled in for a signature not given.
    const changes = diffSection(section, currentReport.sections[currentSectionId], withoutUntouchedInspectorFill(withoutUnsignedPrefill(withoutUntouchedTicks(pendingSectionValues))));
    // v231 review (R2-10): one question opened from Check and sign has
    // only "Save", so the words name that.
    const keepWith = finishRun && finishRun.only ? 'Tap Cancel, then Save.' : 'Tap Cancel to go back and use "Save & Back to Report" instead.';
    if (changes.length && !await askConfirm(
      `Discard ${changes.length} unsaved change${changes.length === 1 ? '' : 's'} to this section? `
      + keepWith,
      { title: 'Discard unsaved work?', okLabel: 'Discard', danger: true }
    )) {
      return;
    }
    // A confirmed discard means the technician chose to throw this away —
    // the autosafety-net draft should go with it, not reappear as a
    // "restore your unsaved work?" prompt the next time this section opens.
    stopAutosave();
    // v226 (OFF-2): the changes just discarded go; unsaved work kept for
    // later from an earlier visit (the question answered with Back) stays.
    leaveDraftBehind(currentReport.jobId, currentSectionId);
    if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    afterSectionSave = null; // backed out: nothing to carry on to
    sectionSaveBtn.textContent = SECTION_SAVE_LABEL;
    if (finishRun && finishRun.only) { finishRun = null; applyFinishChrome(); }
    hide(viewReportSection);
    if (backToCheckSign()) return;
    show(viewReport);
  });

  // ---------- PDF export (print view) ----------
  // Lives in report-print.js since v127: it builds the printed document and
  // the emailed PDF from a job and its report, and needs only these few
  // things from here. The fixed terms text moved with it (the section editor
  // shows the same words; see renderFixedTerms).
  window.ReportPrint.init({ reportTitleFor, schemaFor, visibleSchema, isFieldVisible, trackUrl, fmtAuditTime });
  const generateReportPdfBlob = (job, report, opts) => window.ReportPrint.generatePdfBlob(job, report, opts);
  // v234: the frozen copy of each signed version (kept-copies.js) is drawn
  // from the same content the client's copy follows, never with a photo left
  // out, and its history line names who kept it.
  if (window.KeptCopies) {
    window.KeptCopies.init({
      sig: (report) => portalPdfSig(report),
      actor: () => auditActor(),
      photosMissing: (job, report) => photosNotHere(job, report).length,
    });
  }
  // v226 (APPR-4): a double-click on ⤓ opened two print windows. One per
  // moment: a second real press within 1.5 s of the first does nothing (a
  // script's click, the tests', is never held back).
  let exportedAt = 0;
  async function exportPdf(e) {
    if (e && e.isTrusted) {
      if (Date.now() - exportedAt < 1500) return;
      exportedAt = Date.now();
    }
    // v218 (B18): a subcontractor never makes the client's copy. It comes
    // from the business once they have checked the report. The button is
    // hidden for them (styles.css); this is for any other way in.
    if (isSubUser()) { toast(window.ReportPrint.subRefusal()); return; }
    // v226 (CODEB-1): the report tapped on, held across the job lookup, so
    // the two printed together are always the same job's.
    const report = currentReport;
    const job = await DB.getJob(currentJobId);
    if (!report || !job || report.jobId !== job.id) return;
    window.ReportPrint.openPrintWindow(job, report);
  }
})();
