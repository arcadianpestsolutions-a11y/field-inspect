// ===========================================================================
// report-templates.js - the business's own report templates (v233).
//
// WHY. Tal, 15 Dec 2026, step 4 of his list: "templates". His to-do list
// (item 1.1): "Owner-editable report templates: copy a standard report, add
// your own questions, reorder, rename (the Standard's required items stay
// locked)". AVRO, the nearest rival, has editable templates.
//
// WHAT THE OWNER CAN DO (Settings > Report templates; owner only):
//   - add their own questions to a part of a report: Yes / No, Pick one,
//     Pick several, Short answer, Long answer, Number (with a unit) or
//     Photos, each with optional help, "Must be answered before signing"
//     (off by default) and "Print on the client's report" (on by default;
//     off keeps the answer with the office copy only);
//   - put their own questions in order (Move up, Move down);
//   - hide or rename one of Scope's questions that Scope does not need.
// What Scope needs is LOCKED and can never be hidden, renamed or moved:
// lockOf() below says which and why. Scope's own questions keep Scope's
// order; the business's questions come after them in each part.
// No "copy a whole report into a new kind": adding questions to the five
// kinds covers what was asked, and a new kind would need its own Standard
// check, print and terms (Tal can ask for it later).
//
// FROZEN INTO THE REPORT. When a report is started (report.js
// loadOrCreateReport) the business's changes for its kind are copied into
// the report (sections.reportTemplate: { v, documentType, version, body,
// at }). Every screen, the printout, the client's copy and the records
// pack read the report's own copy (report.js schemaFor -> applyStamp), so a
// later change here never changes a report already started, signed,
// amended or printed again. A report with no copy (every report before
// v233, and every report of a business that never made a template) uses
// Scope's form exactly as before: applyStamp hands back the very same
// schema object.
//
// KEPT WHERE. public.report_templates (migration 077), one row per business
// and kind. Read by everyone in the business at each sync and kept on the
// phone (localStorage, with the business's id), so filling in works with no
// signal from the last copy. Saving needs signal and is the owner's. In
// test and demo mode nothing leaves the page: changes live in memory, and
// the demo has one sample (General pest treatment).
//
// NEVER TO THE AI. The business's questions are marked `own: true`; the AI
// photo sorting leaves them out (report.js sortGeneralPhotos) and the AI's
// own field list is built from Scope's form alone (ai.js). A subcontractor
// uses Scope's standard form (they cannot read the business's templates,
// migration 048/077), whatever a report holds.
//
// EXPOSES: window.ReportTemplates
// TESTS: tests/run-tests.js "(v233 templates ...)".
// ===========================================================================
(() => {
  'use strict';

  const CACHE_KEY = 'scope.reportTemplates.v1' + (window.IS_TEST ? ':test' : '');
  const MAX_BODY_BYTES = 24 * 1024;
  const MAX_OWN_PER_SECTION = 20;
  const MAX_LABEL = 150;
  const MAX_HELP = 300;
  const MAX_OPTION = 80;
  const MAX_OPTIONS = 20;
  const MAX_UNIT = 20;
  const STAMP_KEY = 'reportTemplate';

  const KINDS = [
    { id: 'yesno', label: 'Yes / No' },
    { id: 'pickOne', label: 'Pick one' },
    { id: 'pickMany', label: 'Pick several' },
    { id: 'short', label: 'Short answer' },
    { id: 'long', label: 'Long answer' },
    { id: 'number', label: 'Number' },
    { id: 'photos', label: 'Photos' },
  ];
  const KIND_IDS = new Set(KINDS.map((k) => k.id));
  const kindLabel = (id) => (KINDS.find((k) => k.id === id) || {}).label || '';
  const PICKS = new Set(['pickOne', 'pickMany']);

  const TYPE_IDS = ['timber_pest_inspection', 'termite_action_plan', 'termite_certificate', 'termite_monitoring', 'general_pest'];
  const TYPE_SET = new Set(TYPE_IDS);

  // ---------- What is locked ----------
  // Parts of a report that are Scope's: the summary, the terms, the
  // agreement, the signatures, the chemicals and the plan's prices. Every
  // question in them is locked and none takes the business's questions.
  const CLOSED_SECTIONS = new Set(['summary', 'terms', 'agreement', 'inspector', 'acknowledgement', 'chemicals', 'actions']);
  // Answers that are not a plain answer: signatures, sketches, product and
  // station tables, the plan's options, fixed lines.
  const SPECIAL_TYPES = new Set(['signature', 'productList', 'sketch', 'sketchData', 'static', 'priceOptions',
    'stationList', 'fillPointList', 'baitStationCounts', 'choiceCards', 'planMarkup']);
  // Questions Scope's code reads by name outside the form (the client's
  // copy, the summary, the walk, the chemical register, the records pack,
  // sending and signing), which the rules below do not already lock. Worked
  // out by searching the code on 16 Dec 2026; the suite searches it again
  // on every run ("(v233 templates 1)") and fails if an unlocked question
  // is read anywhere, so this list cannot quietly fall behind.
  const READ_BY_CODE = new Set([
    'generalPhotos', 'clientAddress', 'clientPhone', 'clientEmail', 'peoplePresent', 'occupierDetails',
    'propertyComments', 'priorTreatmentComments', 'priorTreatmentProtectionPeriod', 'durableNoticeDate',
    'durableNoticeDetails', 'treePhotos', 'fungalDecayComments', 'slabEdgeComments', 'estimatedDuration',
    'ackNotSignedNote', 'clientAckName', 'clientAckDate', 'ourActions', 'quoteValidUntil',
    'subfloorDrainage', 'subfloorVentilation', 'warrantyConditions', 'installedDate', 'refillNotes',
    'temperature', 'windChanges',
  ]);
  // Keys in a form that name another question (showIf, askWith and the
  // like): a question another one depends on is locked.
  const REF_KEYS = new Set(['field', 'fieldId', 'requiredUnless', 'askWith', 'workedOutFrom']);

  let stdKeys = null;
  function standardKeys() {
    if (stdKeys) return stdKeys;
    const out = new Set();
    const SC = window.StandardCheck;
    if (SC && SC.DOCS && typeof SC.itemsFor === 'function') {
      for (const doc of Object.values(SC.DOCS)) {
        for (const item of SC.itemsFor(doc) || []) {
          for (const key of (item.fields || []).flat()) if (typeof key === 'string') out.add(key);
        }
      }
    }
    if (out.size) stdKeys = out;
    return out;
  }

  function refsIn(schema) {
    const out = new Set();
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 8) return;
      for (const [k, v] of Object.entries(o)) {
        if (k === 'options' || k === 'label' || k === 'help') continue;
        if (REF_KEYS.has(k)) {
          for (const x of (Array.isArray(v) ? v : [v])) if (typeof x === 'string') out.add(x);
        }
        if (v && typeof v === 'object') walk(v, depth + 1);
      }
    };
    for (const section of schema || []) walk(section, 0);
    return out;
  }

  // 'standard' (Needed for the Standard), 'scope' (Needed by Scope) or ''
  // (the business may hide or rename it).
  function lockOf(section, field, refs) {
    if (!section || !field) return 'scope';
    // Without the Standard check's list, nothing can be known to be free.
    if (!standardKeys().size) return 'scope';
    if (standardKeys().has(`${section.id}.${field.id}`)) return 'standard';
    if (CLOSED_SECTIONS.has(section.id) || section.fixed || section.computed) return 'scope';
    if (SPECIAL_TYPES.has(field.type)) return 'scope';
    if (field.required || field.requiredUnless || field.requiredWhenTicked || field.requiredSince
      || field.softRequired || field.photoRequired || section.softRequired) return 'scope';
    // The AI fills it in, or reads its photos.
    if (field.aiFillable || field.triggersAiFill || field.identifiesInsects || field.identifiesTrees || field.autoSorts) return 'scope';
    // Another question, or a part of the report, depends on it.
    if (refs && refs.has(field.id)) return 'scope';
    // A starting answer, a line from the business's details, or worked out.
    if (field.default !== undefined || field.formerDefault !== undefined || field.orgField || field.workedOutFrom
      || field.quoteFromOptions || field.printAsList) return 'scope';
    if (READ_BY_CODE.has(field.id)) return 'scope';
    // v233 review (R1-1, R2-1): an office-only question ("Internal notes (not
    // shown to the client)") says so only in its words. Renamed to "Notes for
    // the client", advice typed there would silently never print.
    if (field.internal) return 'scope';
    return '';
  }
  const LOCK_WORDS = { standard: 'Needed for the Standard', scope: 'Needed by Scope' };

  // The business's questions go into a part with at least one plain answer.
  function takesOwn(section) {
    if (!section || CLOSED_SECTIONS.has(section.id) || section.fixed || section.computed) return false;
    return (section.fields || []).some((f) => !SPECIAL_TYPES.has(f.type));
  }

  // ---------- The kinds of report ----------
  const TYPE_SCHEMA = {
    timber_pest_inspection: () => window.REPORT_SCHEMA,
    termite_action_plan: () => window.TERMITE_ACTION_PLAN_SCHEMA,
    termite_certificate: () => window.TERMITE_CERTIFICATE_SCHEMA,
    termite_monitoring: () => window.TERMITE_MONITORING_SCHEMA,
    general_pest: () => window.PEST_TREATMENT_SCHEMA,
  };
  // [{ id, title }] in report.js's order (DOCUMENT_TYPES).
  function documentTypes() {
    const R = window.ReportUI;
    const listed = R && typeof R.documentTypes === 'function' ? R.documentTypes() : null;
    if (Array.isArray(listed) && listed.length) return listed.filter((d) => TYPE_SET.has(d.id)).map((d) => ({ id: d.id, title: d.title }));
    return TYPE_IDS.map((id) => ({ id, title: id }));
  }
  const baseSchema = (typeId) => (TYPE_SCHEMA[typeId] ? TYPE_SCHEMA[typeId]() || [] : []);

  // { 'section.field': 'standard' | 'scope' } for every locked question of a kind.
  function locksFor(typeId) {
    const schema = baseSchema(typeId);
    const refs = refsIn(schema);
    const out = {};
    for (const section of schema) {
      for (const field of section.fields || []) {
        const why = lockOf(section, field, refs);
        if (why) out[`${section.id}.${field.id}`] = why;
      }
    }
    return out;
  }

  // ---------- A body made safe ----------
  const str = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
  const OWN_ID = /^own_[a-z0-9]{4,16}$/;
  const newId = () => `own_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 8)}`;

  function cleanQuestion(q) {
    if (!q || typeof q !== 'object') return null;
    const id = typeof q.id === 'string' && OWN_ID.test(q.id) ? q.id : null;
    const label = str(q.label, MAX_LABEL);
    const kind = KIND_IDS.has(q.kind) ? q.kind : null;
    if (!id || !label || !kind) return null;
    const out = { id, kind, label };
    const help = str(q.help, MAX_HELP);
    if (help) out.help = help;
    if (PICKS.has(kind)) {
      const seen = new Set();
      const options = (Array.isArray(q.options) ? q.options : [])
        .map((o) => str(o, MAX_OPTION)).filter((o) => o && !seen.has(o.toLowerCase()) && seen.add(o.toLowerCase()))
        .slice(0, MAX_OPTIONS);
      if (options.length < 2) return null;
      out.options = options;
    }
    if (kind === 'number') {
      const unit = str(q.unit, MAX_UNIT);
      if (unit) out.unit = unit;
    }
    out.required = q.required === true;
    out.print = q.print !== false;
    return out;
  }

  // Are these words another question's in the part (Scope's words, or a
  // new name already given)? Case and spaces aside.
  const wordsKey = (w) => str(w, MAX_LABEL).toLowerCase();
  function sameWords(section, id, words, renamed) {
    const k = wordsKey(words);
    return (section.fields || []).some((f) => f.id !== id
      && (wordsKey(f.label) === k || (renamed && renamed[f.id] && wordsKey(renamed[f.id]) === k)));
  }

  // The body kept for a kind: only parts of its form, only questions the
  // business may change, only well-formed questions of its own.
  function clean(typeId, body) {
    const schema = baseSchema(typeId);
    const src = body && typeof body === 'object' && body.sections && typeof body.sections === 'object' ? body.sections : null;
    if (!schema.length || !src) return {};
    const refs = refsIn(schema);
    const sections = {};
    const usedIds = new Set();
    for (const section of schema) {
      const ch = src[section.id];
      if (!ch || typeof ch !== 'object') continue;
      const ids = new Set((section.fields || []).map((f) => f.id));
      const open = (id) => ids.has(id) && !lockOf(section, (section.fields || []).find((f) => f.id === id), refs);
      const hide = Array.from(new Set((Array.isArray(ch.hide) ? ch.hide : []).filter((id) => typeof id === 'string' && open(id))));
      const rename = {};
      if (ch.rename && typeof ch.rename === 'object') {
        for (const [id, words] of Object.entries(ch.rename)) {
          const w = str(words, MAX_LABEL);
          const field = (section.fields || []).find((f) => f.id === id);
          // v233 review (R2-1): never the same words as another question in
          // the part, so two rows can never look alike.
          if (w && open(id) && field && w !== field.label && !hide.includes(id) && !sameWords(section, id, w, rename)) rename[id] = w;
        }
      }
      const add = [];
      if (takesOwn(section)) {
        for (const q of Array.isArray(ch.add) ? ch.add : []) {
          const c = cleanQuestion(q);
          if (!c || usedIds.has(c.id) || ids.has(c.id)) continue;
          usedIds.add(c.id);
          add.push(c);
          if (add.length >= MAX_OWN_PER_SECTION) break;
        }
      }
      const part = {};
      if (add.length) part.add = add;
      if (hide.length) part.hide = hide;
      if (Object.keys(rename).length) part.rename = rename;
      if (Object.keys(part).length) sections[section.id] = part;
    }
    return Object.keys(sections).length ? { v: 1, sections } : {};
  }
  const isEmpty = (body) => !body || !body.sections || !Object.keys(body.sections).length;
  const bytesOf = (x) => {
    const text = JSON.stringify(x);
    try { return new TextEncoder().encode(text).length; } catch (e) { return text.length * 3; }
  };

  // ---------- A form with the business's changes ----------
  const OFFICE_ONLY = 'Office only: not printed on the client\'s report.';
  // One of the business's questions as a form question.
  function asField(q) {
    const f = { id: q.id, label: q.label, own: true, ownKind: q.kind };
    if (q.kind === 'yesno') { f.type = 'yesno'; f.options = ['Yes', 'No']; }
    else if (q.kind === 'pickOne') { f.type = 'select'; f.options = q.options.slice(); }
    else if (q.kind === 'pickMany') { f.type = 'multiselect'; f.options = q.options.slice(); }
    else if (q.kind === 'short') f.type = 'text';
    else if (q.kind === 'long') f.type = 'textarea';
    else if (q.kind === 'number') {
      f.type = 'text';
      f.inputMode = 'decimal';
      if (q.unit) f.label = `${q.label} (${q.unit})`;
      // v233 review (R1-3): a number and nothing else (its unit may follow),
      // checked the way Scope's own numbers are (report-schema.js `range`).
      f.range = { min: -1e9, max: 1e9, strict: true, unitWords: q.unit ? [q.unit.toLowerCase()] : [], example: 10 };
      if (q.unit) f.range.unit = q.unit;
    } else if (q.kind === 'photos') f.type = 'photos';
    if (q.help) f.help = q.help;
    if (q.required) f.required = true;
    // Office only: kept with the report, never printed (report-print.js
    // leaves `internal` questions off the client's copy). v233 review
    // (R1-2): the technician is told so under the question.
    if (!q.print) {
      f.internal = true;
      f.help = q.help ? `${OFFICE_ONLY} ${q.help}` : OFFICE_ONLY;
    }
    return f;
  }

  // The schema with a body applied. Locks are checked again here, so a body
  // can never hide or rename what Scope needs, whatever it holds.
  function apply(schema, body, typeId) {
    if (!Array.isArray(schema) || isEmpty(body)) return schema;
    const kept = clean(typeId, body);
    if (isEmpty(kept)) return schema;
    return schema.map((section) => {
      const ch = kept.sections[section.id];
      if (!ch) return section;
      const hide = new Set(ch.hide || []);
      const rename = ch.rename || {};
      const fields = (section.fields || []).filter((f) => !hide.has(f.id)).map((f) => {
        if (!rename[f.id]) return f;
        const out = { ...f, label: rename[f.id], renamedFrom: f.label };
        if (f.printLabel) out.printLabel = rename[f.id];
        return out;
      }).concat((ch.add || []).map(asField));
      return { ...section, fields };
    });
  }

  // The same applied schema object for the same form and copy, so screens
  // that look a part up twice get the same part.
  const cache = new Map();
  function applyCached(schema, stamp, typeId) {
    const key = `${typeId}|${JSON.stringify(stamp.body)}`;
    const hit = cache.get(key);
    if (hit && hit.schema === schema) return hit.out;
    const out = apply(schema, stamp.body, typeId);
    if (cache.size > 40) cache.clear();
    cache.set(key, { schema, out });
    return out;
  }

  // The report's own copy, when it has one for its kind.
  function stampOf(report) {
    const s = report && report.sections && report.sections[STAMP_KEY];
    return s && typeof s === 'object' && TYPE_SET.has(s.documentType) && s.body && typeof s.body === 'object' ? s : null;
  }
  // What every screen and the printout use (report.js schemaFor). No copy,
  // another kind's copy, or a subcontractor: the very same schema.
  function applyStamp(schema, report, typeId) {
    const stamp = stampOf(report);
    if (!stamp || stamp.documentType !== typeId || isSub()) return schema;
    return applyCached(schema, stamp, typeId);
  }

  // ---------- What the business has ----------
  // rows: { typeId: { body, version, updatedAt } }. In test and demo mode
  // they live in memory only.
  let rows = {};
  let rowsOrg = null;
  let supportedFlag = null;
  let testClient = null;
  const memoryOnly = () => !testClient && (!!window.IS_TEST || !!window.IS_DEMO || !window.supabaseClient);
  const client = () => testClient || window.supabaseClient || null;
  const orgId = () => {
    try { return String(((window.Org && window.Org.get && window.Org.get()) || {}).id || ''); } catch (e) { return ''; }
  };
  function isSub() {
    return !!(window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub());
  }
  const emit = () => { try { document.dispatchEvent(new Event('scope-report-templates')); } catch (e) { /* nothing listening */ } };

  function keep() {
    if (memoryOnly()) return;
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ org: rowsOrg, rows })); } catch (e) { /* full: the copy in memory stands */ }
  }
  // The rows for the business signed in now. Another business's copy on
  // this phone is never used.
  function current() {
    if (memoryOnly()) return rows;
    const org = orgId();
    if (!org) return {};
    if (rowsOrg === org) return rows;
    rows = {};
    rowsOrg = org;
    try {
      const v = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (v && v.org === org && v.rows && typeof v.rows === 'object') {
        for (const t of TYPE_IDS) {
          const r = v.rows[t];
          if (r && typeof r === 'object') rows[t] = { body: clean(t, r.body), version: Number(r.version) || 1, updatedAt: Number(r.updatedAt) || 0 };
        }
      }
    } catch (e) { rows = {}; }
    return rows;
  }
  function rowFor(typeId) {
    const r = current()[typeId];
    return r && !isEmpty(r.body) ? r : null;
  }

  // What a report started now copies in, or null (Scope's form).
  function stampFor(typeId) {
    if (!TYPE_SET.has(typeId) || isSub()) return null;
    const r = rowFor(typeId);
    if (!r) return null;
    return { v: 1, documentType: typeId, version: r.version, body: JSON.parse(JSON.stringify(r.body)), at: Date.now() };
  }

  function isMissingTable(error) {
    const code = String((error && error.code) || '');
    const msg = String((error && error.message) || '');
    return code === '42P01' || code === 'PGRST205' || /relation .* does not exist|could not find the table|schema cache/i.test(msg);
  }
  const NEEDS_SIGNAL = 'Saving needs signal. Your changes are still here: try again when you have signal.';
  const NOT_YET = 'Your templates cannot be saved until Scope\'s server has its next update. Until then every report uses Scope\'s standard form.';
  const COLUMNS = 'document_type, body, version, updated_at';

  // Reads the business's templates (each sync, and when Settings opens).
  async function refresh() {
    if (memoryOnly() || isSub()) return current();
    const c = client();
    if (!c) return current();
    const org = orgId();
    try {
      const { data, error } = await c.from('report_templates').select(COLUMNS);
      if (error) {
        if (isMissingTable(error)) supportedFlag = false;
        return current();
      }
      supportedFlag = true;
      const next = {};
      for (const row of Array.isArray(data) ? data : []) {
        if (!row || !TYPE_SET.has(row.document_type)) continue;
        next[row.document_type] = { body: clean(row.document_type, row.body), version: Number(row.version) || 1, updatedAt: Number(row.updated_at) || 0 };
      }
      if (org) {
        rows = next;
        rowsOrg = org;
        keep();
        emit();
      }
    } catch (e) { /* no signal: the copy on this phone stands */ }
    return current();
  }

  function supported() {
    if (memoryOnly()) return true;
    return supportedFlag !== false;
  }

  // The owner, as the database says (only admins may write, migration 077).
  function canEdit() {
    if (isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (S && typeof S.isAdmin === 'function') return !!S.isAdmin();
    return true;
  }

  // v233 review (R3-1): two owners editing the same kind at once, or a
  // screen opened on an old copy, must never quietly wipe out the other's
  // work. A save names the version it started from (`startedFrom`; 0 when
  // there was none) and only changes the row while it is still that version
  // (migration 077 adds one to it on every save).
  const SOMEONE_ELSE = 'Someone else changed this report\'s template while you had it open, so yours was not saved. Close this screen and open it again to see their changes, then make yours.';
  function conflict() {
    const e = new Error(SOMEONE_ELSE);
    e.code = 'template-changed';
    return e;
  }

  async function save(typeId, body, startedFrom) {
    if (!canEdit()) throw new Error('Only the business owner can change report templates.');
    if (!TYPE_SET.has(typeId)) throw new Error('That kind of report is not known.');
    const kept = clean(typeId, body);
    if (bytesOf(kept) > MAX_BODY_BYTES) throw new Error('This template is too big to save. Take out some questions or shorten them, and try again.');
    // Not named: the version this phone has now.
    const from = Number.isFinite(Number(startedFrom)) && startedFrom !== null && startedFrom !== undefined
      ? Number(startedFrom) : ((current()[typeId] || {}).version || 0);
    if (memoryOnly()) {
      const before = rows[typeId];
      if (((before && before.version) || 0) !== from) throw conflict();
      rows[typeId] = { body: kept, version: before ? before.version + 1 : 1, updatedAt: Date.now() };
      keepDemo();
      emit();
      return rows[typeId];
    }
    if (!supported()) throw new Error(NOT_YET);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error(NEEDS_SIGNAL);
    const c = client();
    if (!c) throw new Error(NEEDS_SIGNAL);
    let data;
    let error;
    try {
      // Only while the row is still the version this screen started from.
      // Postgres checks the version again under the row's lock, so of two
      // saves at once only one can match.
      ({ data, error } = await c.from('report_templates').update({ body: kept }).eq('document_type', typeId).eq('version', from).select(COLUMNS));
      if (!error && (!Array.isArray(data) || !data.length)) {
        // No row of that version. With none at all, this is the first.
        ({ data, error } = await c.from('report_templates').insert({ document_type: typeId, body: kept }).select(COLUMNS));
        // There is one: someone else saved since (or got there first).
        if (error && String(error.code) === '23505') {
          refresh().catch(() => {});
          throw conflict();
        }
      }
    } catch (e) {
      if (e && e.code === 'template-changed') throw e;
      throw new Error(NEEDS_SIGNAL);
    }
    if (error) {
      if (isMissingTable(error)) { supportedFlag = false; throw new Error(NOT_YET); }
      if (/failed to fetch|network|load failed/i.test(String(error.message || ''))) throw new Error(NEEDS_SIGNAL);
      if (String(error.code) === '42501') throw new Error('Only the business owner can change report templates.');
      throw new Error(String(error.message || 'Could not save the template.'));
    }
    const row = Array.isArray(data) ? data[0] : null;
    current();
    rows[typeId] = { body: kept, version: row ? Number(row.version) || 1 : ((rows[typeId] || {}).version || 0) + 1, updatedAt: row ? Number(row.updated_at) || Date.now() : Date.now() };
    supportedFlag = true;
    keep();
    emit();
    return rows[typeId];
  }

  // ---------- The demo's sample ----------
  // A prospect sees what a template does on the demo's General pest
  // treatment: one question printed on the client's copy, one office only.
  const DEMO_SAMPLE = {
    v: 1,
    sections: {
      treatmentDetails: {
        add: [
          { id: 'own_demopets1', kind: 'yesno', label: 'Pets kept inside during treatment?', required: false, print: true },
          { id: 'own_demogate1', kind: 'short', label: 'Gate code', help: 'For the next visit.', required: false, print: false },
        ],
      },
    },
  };
  // v233 review (R2-4): the demo's jobs and reports last through a reload
  // (IndexedDB), so its templates do too: kept on this device only, under
  // the demo's own key, and cleared by Reset demo (demo.js).
  const DEMO_KEY = 'scope.reportTemplates.demo.v1';
  const demoKeeps = () => !!window.IS_DEMO && !window.IS_TEST && !testClient;
  function keepDemo() {
    if (!demoKeeps()) return;
    try { localStorage.setItem(DEMO_KEY, JSON.stringify(rows)); } catch (e) { /* full: the copy in memory stands */ }
  }
  function seedDemo(force) {
    if (!force && (!window.IS_DEMO || window.IS_TEST)) return;
    if (!force) {
      try {
        const v = JSON.parse(localStorage.getItem(DEMO_KEY) || 'null');
        if (v && typeof v === 'object') {
          for (const t of TYPE_IDS) {
            const r = v[t];
            if (r && typeof r === 'object') rows[t] = { body: clean(t, r.body), version: Number(r.version) || 1, updatedAt: Number(r.updatedAt) || 0 };
          }
        }
      } catch (e) { /* a broken copy: the sample */ }
    }
    if (!rows.general_pest) rows.general_pest = { body: clean('general_pest', DEMO_SAMPLE), version: 1, updatedAt: Date.now() };
  }
  function clearDemo() {
    try { localStorage.removeItem(DEMO_KEY); } catch (e) { /* none */ }
  }

  // ---------- The business's answers, for a printout that is not by part ----------
  // The client's copy of the termite inspection (report-client.js) is set
  // out by finding, not by part. The business's questions that print go
  // there in one block, in the form's order: [{ label, value, photos }].
  function ownAnswersForPrint(schema, report) {
    const U = window.ReportSchemaUtils;
    if (!Array.isArray(schema) || !report || !stampOf(report)) return [];
    const out = [];
    const shown = U && U.visibleSchema ? U.visibleSchema(schema, report) : schema;
    for (const section of shown) {
      const values = (report.sections || {})[section.id] || {};
      for (const f of section.fields || []) {
        if (!f.own || f.internal) continue;
        if (U && U.isFieldVisible && !U.isFieldVisible(f, values)) continue;
        const v = values[f.id];
        if (f.type === 'photos') {
          if (Array.isArray(v) && v.length) out.push({ label: f.label, photos: v });
          continue;
        }
        const text = Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : (v == null ? '' : String(v).trim());
        if (Array.isArray(text) ? text.length : text) out.push({ label: f.label, value: text });
      }
    }
    return out;
  }

  // ---------- Settings > Report templates (the owner) ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(cls, text, id) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (id) b.id = id;
    return b;
  }
  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  const ask = (msg, opts) => (window.Common && window.Common.askConfirm ? window.Common.askConfirm(msg, opts) : Promise.resolve(window.confirm(msg)));
  const armGuard = () => { if (window.Dialog && typeof window.Dialog.armTapGuard === 'function') window.Dialog.armTapGuard(); };
  const clone = (x) => JSON.parse(JSON.stringify(x || {}));

  // What a kind's changes come to, in words.
  function describe(body) {
    if (isEmpty(body)) return 'Scope\'s standard form.';
    let own = 0;
    let hidden = 0;
    let renamed = 0;
    for (const part of Object.values(body.sections)) {
      own += (part.add || []).length;
      hidden += (part.hide || []).length;
      renamed += Object.keys(part.rename || {}).length;
    }
    const bits = [];
    if (own) bits.push(`${own} question${own === 1 ? '' : 's'} of your own`);
    if (hidden) bits.push(`${hidden} hidden`);
    if (renamed) bits.push(`${renamed} renamed`);
    return `Your changes: ${bits.join(', ')}.`;
  }

  let opening = false;
  async function openEditor(startType) {
    if (!canEdit()) { toast('Only the business owner can change report templates.'); return null; }
    if (opening || document.getElementById('rt-panel')) return document.getElementById('rt-panel');
    opening = true;
    try {
      // The latest from the server when there is signal; never waits long.
      if (!memoryOnly()) await Promise.race([refresh(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
    } finally { opening = false; }
    if (document.getElementById('rt-panel')) return document.getElementById('rt-panel');
    const types = documentTypes();
    const working = {};
    const startedAs = {};
    // v233 review (R3-1): the version each kind was opened at; a save only
    // lands while the server still has that version.
    const startedVersion = {};
    for (const t of types) {
      const r = current()[t.id];
      working[t.id] = clean(t.id, r && r.body);
      startedAs[t.id] = JSON.stringify(working[t.id]);
      startedVersion[t.id] = (r && Number(r.version)) || 0;
    }
    const editable = supported();
    let typeId = types.some((t) => t.id === startType) ? startType : types[0].id;
    const openParts = new Set();
    let formFor = null; // { sectionId, questionId|null } while the question form is open
    let renaming = null; // 'section.field' while its words are being changed
    // v233 review (R2-2): what is typed in the open question form or rename
    // box, kept through a redraw. `start` is how it opened, so a change can
    // be told apart from a form only looked at.
    let draft = null; // { key, label, help, kind, options, unit, required, print, start }
    let renameDraft = null; // { key, value, start }
    const draftValues = (d) => JSON.stringify([d.label.trim(), d.help.trim(), d.kind, d.options.trim(), d.unit.trim(), d.required, d.print]);
    const innerDirty = () => !!((formFor && draft && draftValues(draft) !== draft.start)
      || (renaming && renameDraft && renameDraft.key === renaming && renameDraft.value.trim() !== renameDraft.start.trim()));
    const closeInner = () => { formFor = null; renaming = null; draft = null; renameDraft = null; };
    // Every button here redraws the list, so the second tap of a double tap
    // lands on whatever is drawn under the finger now (the row that moved
    // into its place, Show again where Hide was). Taps within 300 ms of the
    // last change are let go.
    let lastActAt = 0;
    const act = () => {
      const now = Date.now();
      if (now - lastActAt < 300) return false;
      lastActAt = now;
      return true;
    };

    const panel = el('section', 'modal rt-panel');
    panel.id = 'rt-panel';
    const card = el('div', 'business-card rt-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'rt-title');
    const h = el('h2', '', 'Report templates');
    h.id = 'rt-title';
    h.tabIndex = -1;
    card.appendChild(h);
    card.appendChild(el('p', 'business-hint',
      'Add your own questions to a report, and hide or rename Scope\'s optional ones. Questions Scope needs are locked. '
      + 'A report keeps the form it was started with, so a change here only changes reports started from now on.'));
    const signal = el('p', 'business-hint rt-signal',
      'Saving needs signal. Technicians fill in your questions with or without signal, from the last copy their phone has.');
    signal.id = 'rt-signal';
    card.appendChild(signal);
    if (!editable) {
      const note = el('p', 'business-hint services-locked', 'You can look, but your changes cannot be saved until Scope\'s server has its next update. Until then every report uses Scope\'s standard form.');
      note.id = 'rt-locked';
      card.appendChild(note);
    }

    const pickWrap = el('label', 'business-field');
    pickWrap.appendChild(el('span', 'business-label', 'Which report'));
    const pick = document.createElement('select');
    pick.id = 'rt-type';
    for (const t of types) {
      const o = document.createElement('option');
      o.value = t.id;
      o.textContent = t.title;
      pick.appendChild(o);
    }
    pickWrap.appendChild(pick);
    card.appendChild(pickWrap);

    const state = el('p', 'rt-state');
    state.id = 'rt-state';
    state.setAttribute('aria-live', 'polite');
    card.appendChild(state);

    const tools = el('div', 'rt-tools');
    const previewBtn = button('btn btn-outline', 'Preview', 'rt-preview-btn');
    const resetBtn = button('btn btn-outline', 'Back to standard', 'rt-reset');
    tools.append(previewBtn);
    if (editable) tools.append(resetBtn);
    card.appendChild(tools);

    const list = el('div', 'rt-parts');
    list.id = 'rt-parts';
    card.appendChild(list);

    const partOf = (sectionId) => {
      const b = working[typeId];
      if (!b.sections) b.v = 1;
      b.sections = b.sections || {};
      b.sections[sectionId] = b.sections[sectionId] || {};
      return b.sections[sectionId];
    };
    const tidy = () => { working[typeId] = clean(typeId, working[typeId]); };

    function drawState() {
      pick.value = typeId;
      state.textContent = describe(working[typeId]);
      resetBtn.disabled = isEmpty(working[typeId]);
    }

    function questionForm(section, q) {
      const key = `${section.id}|${q ? q.id : ''}`;
      if (!draft || draft.key !== key) {
        draft = {
          key, label: q ? q.label : '', help: q && q.help ? q.help : '', kind: q ? q.kind : 'yesno',
          options: q && q.options ? q.options.join('\n') : '', unit: q && q.unit ? q.unit : '',
          required: !!(q && q.required), print: q ? q.print !== false : true,
        };
        draft.start = draftValues(draft);
      }
      const d = draft;
      const wrap = el('div', 'rt-qform');
      wrap.id = 'rt-qform';
      wrap.appendChild(el('p', 'rt-qform-title', q ? 'Change your question' : `A question of your own in ${section.title}`));
      const field = (label, control) => {
        const l = el('label', 'business-field');
        l.appendChild(el('span', 'business-label', label));
        l.appendChild(control);
        wrap.appendChild(l);
        return l;
      };
      const label = document.createElement('input');
      label.type = 'text';
      label.id = 'rt-q-label';
      label.maxLength = MAX_LABEL;
      label.value = d.label;
      field('Question', label);
      const help = document.createElement('input');
      help.type = 'text';
      help.id = 'rt-q-help';
      help.maxLength = MAX_HELP;
      help.value = d.help;
      field('Help for the technician (optional)', help);
      const kind = document.createElement('select');
      kind.id = 'rt-q-kind';
      for (const k of KINDS) {
        const o = document.createElement('option');
        o.value = k.id;
        o.textContent = k.label;
        kind.appendChild(o);
      }
      kind.value = d.kind;
      field('Kind of answer', kind);
      const options = document.createElement('textarea');
      options.id = 'rt-q-options';
      options.rows = 4;
      options.value = d.options;
      const optionsRow = field('Choices, one on each line', options);
      const unit = document.createElement('input');
      unit.type = 'text';
      unit.id = 'rt-q-unit';
      unit.maxLength = MAX_UNIT;
      unit.value = d.unit;
      const unitRow = field('Unit (optional), like m or mL', unit);
      const tick = (id, words, on) => {
        const l = el('label', 'business-toggle rt-tick');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.id = id;
        box.checked = on;
        l.append(box, document.createTextNode(` ${words}`));
        wrap.appendChild(l);
        return box;
      };
      const required = tick('rt-q-required', 'Must be answered before signing', d.required);
      const print = tick('rt-q-print', 'Print on the client\'s report', d.print);
      const officeNote = el('p', 'business-hint rt-office', 'Office only: kept with the report and its history, not printed for the client.');
      officeNote.id = 'rt-q-office';
      wrap.appendChild(officeNote);
      const err = el('p', 'two-step-error hidden');
      err.id = 'rt-q-error';
      err.setAttribute('role', 'alert');
      wrap.appendChild(err);
      const drawKind = () => {
        optionsRow.classList.toggle('hidden', !PICKS.has(kind.value));
        unitRow.classList.toggle('hidden', kind.value !== 'number');
        officeNote.classList.toggle('hidden', print.checked);
      };
      kind.addEventListener('change', drawKind);
      print.addEventListener('change', drawKind);
      drawKind();
      // Every key and tick goes into the draft, so a redraw keeps it.
      const note = () => {
        if (draft !== d) return;
        d.label = label.value; d.help = help.value; d.kind = kind.value; d.options = options.value;
        d.unit = unit.value; d.required = required.checked; d.print = print.checked;
      };
      for (const c of [label, help, kind, options, unit, required, print]) { c.addEventListener('input', note); c.addEventListener('change', note); }
      const row = el('div', 'row gap rt-qform-actions');
      const cancel = button('btn btn-secondary flex1', 'Cancel', 'rt-q-cancel');
      const ok = button('btn btn-primary flex1', q ? 'Save question' : 'Add question', 'rt-q-ok');
      cancel.addEventListener('click', () => { if (!wrap.isConnected || !act()) return; closeInner(); draw(); });
      ok.addEventListener('click', () => {
        if (!wrap.isConnected || !act()) return;
        const words = str(label.value, MAX_LABEL);
        const choices = options.value.split('\n').map((o) => str(o, MAX_OPTION)).filter(Boolean);
        let why = '';
        if (!words) why = 'Write the question.';
        else if (PICKS.has(kind.value) && new Set(choices.map((c) => c.toLowerCase())).size < 2) why = 'Give at least two choices, one on each line.';
        err.textContent = why;
        err.classList.toggle('hidden', !why);
        if (why) return;
        const part = partOf(section.id);
        part.add = part.add || [];
        if (!q && part.add.length >= MAX_OWN_PER_SECTION) {
          err.textContent = `A part can take up to ${MAX_OWN_PER_SECTION} questions of your own.`;
          err.classList.remove('hidden');
          return;
        }
        const next = cleanQuestion({
          id: q ? q.id : newId(), kind: kind.value, label: words, help: help.value,
          options: choices, unit: unit.value, required: required.checked, print: print.checked,
        });
        if (!next) return;
        if (q) part.add = part.add.map((x) => (x.id === q.id ? next : x));
        else part.add.push(next);
        tidy();
        closeInner();
        draw();
        const row2 = list.querySelector(`[data-own="${next.id}"]`);
        if (row2 && row2.scrollIntoView) row2.scrollIntoView({ block: 'nearest' });
      });
      row.append(cancel, ok);
      wrap.appendChild(row);
      return { wrap, focus: label };
    }

    function stdRow(section, field, why, part) {
      const hidden = (part.hide || []).includes(field.id);
      const words = (part.rename || {})[field.id];
      const li = el('li', `rt-q rt-std${hidden ? ' rt-hidden' : ''}${why ? ' rt-locked' : ''}`);
      li.dataset.field = field.id;
      const text = el('div', 'rt-q-text');
      text.appendChild(el('span', 'rt-q-label', words || field.label));
      if (words) text.appendChild(el('span', 'rt-q-sub', `Scope's words: ${field.label}`));
      if (hidden) text.appendChild(el('span', 'rt-q-sub rt-q-hidden-note', 'Hidden: not asked and not printed.'));
      li.appendChild(text);
      if (why) {
        const lock = el('p', 'rt-lock', `🔒 ${LOCK_WORDS[why]}`);
        lock.dataset.lock = why;
        li.appendChild(lock);
        return li;
      }
      if (!editable) return li;
      const key = `${section.id}.${field.id}`;
      if (renaming === key) {
        const box = document.createElement('input');
        box.type = 'text';
        box.className = 'rt-rename-input';
        box.id = 'rt-rename-input';
        box.maxLength = MAX_LABEL;
        if (!renameDraft || renameDraft.key !== key) renameDraft = { key, value: words || field.label, start: words || field.label };
        const rd = renameDraft;
        box.value = rd.value;
        box.addEventListener('input', () => { if (renameDraft === rd) rd.value = box.value; });
        box.setAttribute('aria-label', `New words for "${field.label}"`);
        const err = el('p', 'two-step-error hidden rt-rename-error');
        err.id = 'rt-rename-error';
        err.setAttribute('role', 'alert');
        const acts = el('div', 'rt-q-actions');
        const cancel = button('btn btn-secondary', 'Cancel', 'rt-rename-cancel');
        const back = button('btn btn-outline', 'Scope\'s words', 'rt-rename-scope');
        const use = button('btn btn-primary', 'Use these words', 'rt-rename-ok');
        cancel.addEventListener('click', () => { if (!act()) return; closeInner(); draw(); });
        back.addEventListener('click', () => {
          if (!act()) return;
          const p = partOf(section.id);
          if (p.rename) delete p.rename[field.id];
          closeInner(); tidy(); draw();
        });
        use.addEventListener('click', () => {
          if (!act()) return;
          const w = str(box.value, MAX_LABEL);
          const p = partOf(section.id);
          // v233 review (R2-1): two questions in a part never share words.
          if (w && w !== field.label && (sameWords(section, field.id, w, p.rename)
            || (p.add || []).some((x) => wordsKey(x.label) === wordsKey(w)))) {
            err.textContent = 'Another question in this part already has those words. Choose different words.';
            err.classList.remove('hidden');
            return;
          }
          p.rename = p.rename || {};
          if (!w || w === field.label) delete p.rename[field.id];
          else p.rename[field.id] = w;
          closeInner(); tidy(); draw();
        });
        acts.append(cancel, back, use);
        li.append(box, err, acts);
        setTimeout(() => { try { box.focus(); } catch (e) { /* gone */ } }, 0);
        return li;
      }
      const acts = el('div', 'rt-q-actions');
      if (hidden) {
        const show = button('btn btn-outline rt-show', 'Show again');
        show.addEventListener('click', () => {
          if (!act()) return;
          const p = partOf(section.id);
          p.hide = (p.hide || []).filter((id) => id !== field.id);
          tidy(); draw();
        });
        acts.appendChild(show);
      } else {
        const rename = button('btn btn-outline rt-rename', 'Rename');
        rename.addEventListener('click', () => { if (!act()) return; closeInner(); renaming = key; draw(); });
        const hide = button('btn btn-outline rt-hide', 'Hide');
        hide.addEventListener('click', () => {
          if (!act()) return;
          const p = partOf(section.id);
          p.hide = Array.from(new Set((p.hide || []).concat(field.id)));
          if (p.rename) delete p.rename[field.id];
          tidy(); draw();
        });
        acts.append(rename, hide);
      }
      li.appendChild(acts);
      return li;
    }

    function ownRow(section, q, i, n, part) {
      const li = el('li', 'rt-q rt-own');
      li.dataset.own = q.id;
      const text = el('div', 'rt-q-text');
      text.appendChild(el('span', 'rt-q-label', q.kind === 'number' && q.unit ? `${q.label} (${q.unit})` : q.label));
      const tags = ['Your question', kindLabel(q.kind)];
      if (q.required) tags.push('must be answered');
      tags.push(q.print ? 'printed' : 'office only');
      text.appendChild(el('span', 'rt-q-sub', tags.join(' · ')));
      if (q.help) text.appendChild(el('span', 'rt-q-sub rt-q-help', q.help));
      li.appendChild(text);
      if (!editable) return li;
      const acts = el('div', 'rt-q-actions');
      const up = button('btn btn-outline rt-up', 'Move up');
      up.disabled = i === 0;
      up.setAttribute('aria-label', `Move "${q.label}" up`);
      const down = button('btn btn-outline rt-down', 'Move down');
      down.disabled = i === n - 1;
      down.setAttribute('aria-label', `Move "${q.label}" down`);
      const change = button('btn btn-outline rt-change', 'Change');
      const remove = button('btn btn-outline rt-remove', 'Remove');
      const move = (by) => {
        if (!act()) return;
        part = partOf(section.id);
        part.add = part.add || [];
        const at = part.add.findIndex((x) => x.id === q.id);
        const to = at + by;
        if (at < 0 || to < 0 || to >= part.add.length) return;
        const [x] = part.add.splice(at, 1);
        part.add.splice(to, 0, x);
        tidy(); draw();
        const moved = list.querySelector(`[data-own="${q.id}"] ${by < 0 ? '.rt-up' : '.rt-down'}`);
        if (moved && !moved.disabled) moved.focus();
      };
      up.addEventListener('click', () => move(-1));
      down.addEventListener('click', () => move(1));
      change.addEventListener('click', () => { if (!act()) return; closeInner(); formFor = { sectionId: section.id, questionId: q.id }; draw(); });
      let asking = false;
      remove.addEventListener('click', async () => {
        if (asking || !act()) return;
        asking = true;
        let yes = false;
        try {
          yes = await ask(`"${q.label}" will be taken off ${section.title}. Reports already started keep it.`,
            { title: 'Remove this question?', okLabel: 'Remove', cancelLabel: 'Keep it', danger: true });
        } finally { asking = false; }
        if (!yes || !document.body.contains(panel)) return;
        const p = partOf(section.id);
        p.add = (p.add || []).filter((x) => x.id !== q.id);
        tidy(); draw();
      });
      acts.append(up, down, change, remove);
      li.appendChild(acts);
      return li;
    }

    function draw() {
      drawState();
      const schema = baseSchema(typeId);
      const refs = refsIn(schema);
      const body = working[typeId];
      list.innerHTML = '';
      let focus = null;
      for (const section of schema) {
        if (section.computed && !(section.fields || []).length) continue;
        const part = (body.sections && body.sections[section.id]) || {};
        const own = part.add || [];
        const hiddenN = (part.hide || []).length;
        const asked = (section.fields || []).filter((f) => f.type !== 'sketchData').length - hiddenN + own.length;
        const box = el('div', 'rt-part');
        box.dataset.section = section.id;
        const head = button('rt-part-head', null);
        head.setAttribute('aria-expanded', openParts.has(section.id) ? 'true' : 'false');
        head.appendChild(el('span', 'rt-part-title', section.title));
        // A part with no questions (the terms) is Scope's wording.
        const meta = [asked ? `${asked} question${asked === 1 ? '' : 's'}` : 'Scope\'s wording'];
        if (own.length) meta.push(`${own.length} yours`);
        if (hiddenN) meta.push(`${hiddenN} hidden`);
        head.appendChild(el('span', 'rt-part-meta', meta.join(' · ')));
        head.addEventListener('click', () => {
          if (!act()) return;
          if (openParts.has(section.id)) openParts.delete(section.id); else openParts.add(section.id);
          draw();
        });
        box.appendChild(head);
        if (openParts.has(section.id)) {
          const bodyEl = el('div', 'rt-part-body');
          const ul = el('ul', 'rt-list');
          for (const field of section.fields || []) {
            if (field.type === 'sketchData') continue;
            ul.appendChild(stdRow(section, field, lockOf(section, field, refs), part));
          }
          own.forEach((q, i) => {
            if (formFor && formFor.questionId === q.id) {
              const f = questionForm(section, q);
              const li = el('li', 'rt-q rt-own rt-editing');
              li.appendChild(f.wrap);
              ul.appendChild(li);
              focus = f.focus;
            } else {
              ul.appendChild(ownRow(section, q, i, own.length, partOf(section.id)));
            }
          });
          bodyEl.appendChild(ul);
          if (!takesOwn(section)) {
            bodyEl.appendChild(el('p', 'business-hint rt-closed', 'This part is Scope\'s. Your own questions go in the other parts.'));
          } else if (editable && formFor && formFor.sectionId === section.id && !formFor.questionId) {
            const f = questionForm(section, null);
            bodyEl.appendChild(f.wrap);
            focus = f.focus;
          } else if (editable) {
            const add = button('btn btn-outline full rt-add', 'Add a question');
            add.setAttribute('aria-label', `Add a question to ${section.title}`);
            add.addEventListener('click', () => { if (!act()) return; closeInner(); formFor = { sectionId: section.id, questionId: null }; draw(); });
            bodyEl.appendChild(add);
          }
          box.appendChild(bodyEl);
        }
        // Parts still empty of own questions are tidied out of the body.
        list.appendChild(box);
      }
      if (focus) setTimeout(() => { try { focus.focus(); } catch (e) { /* gone */ } }, 0);
    }

    pick.addEventListener('change', () => {
      typeId = types.some((t) => t.id === pick.value) ? pick.value : types[0].id;
      openParts.clear();
      closeInner();
      draw();
    });

    let resetAsking = false;
    resetBtn.addEventListener('click', async () => {
      if (resetAsking || isEmpty(working[typeId])) return;
      resetAsking = true;
      let yes = false;
      try {
        yes = await ask('Every change to this report (your questions, hidden and renamed ones) is taken off. Reports already started keep theirs.',
          { title: 'Back to Scope\'s standard form?', okLabel: 'Back to standard', cancelLabel: 'Keep my changes', danger: true });
      } finally { resetAsking = false; }
      if (!yes || !document.body.contains(panel)) return;
      working[typeId] = {};
      closeInner();
      draw();
      // v233 review (R2-3): Save stays in view at the bottom (styles.css).
      toast('Scope\'s standard form is back for this report. Tap Save at the bottom to keep it.');
    });

    // v214 review lesson: a second tap within 400 ms is let go.
    let previewAt = 0;
    previewBtn.addEventListener('click', () => {
      const now = Date.now();
      if (now - previewAt < 400 || document.getElementById('rt-preview-panel')) return;
      previewAt = now;
      openPreview(typeId, working[typeId]);
    });

    const close = () => { armGuard(); panel.remove(); };
    const dirty = () => types.some((t) => JSON.stringify(clean(t.id, working[t.id])) !== startedAs[t.id]);
    const actions = el('div', 'row gap rt-actions');
    const cancel = button('btn btn-secondary flex1', editable ? 'Cancel' : 'Close', 'rt-cancel');
    let asking = false;
    cancel.addEventListener('click', async () => {
      if (asking) return;
      // v233 review (R2-2): words typed in a question not yet added, or new
      // words not yet used, count as changes too.
      if (editable && (dirty() || innerDirty())) {
        asking = true;
        let go = false;
        try {
          go = await ask('Your changes to the report templates will be lost.',
            { title: 'Leave without saving?', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true });
        } finally { asking = false; }
        if (!go) return;
      }
      close();
    });
    actions.appendChild(cancel);
    // v233 review (R2-2): the phone's Back (and Esc) puts away what is on
    // top first: the open question form or rename box, asking when
    // something was typed in it. Only then the screen (nav-history.js).
    panel.__back = async () => {
      if (asking) return;
      if (!(formFor || renaming)) { cancel.click(); return; }
      if (innerDirty()) {
        asking = true;
        let go = false;
        try {
          go = await ask(formFor ? 'What you typed in this question will be lost.' : 'The new words will be lost.',
            { title: formFor ? 'Leave this question?' : 'Leave these words?', okLabel: 'Leave it', cancelLabel: 'Keep typing', danger: true });
        } finally { asking = false; }
        if (!go || !document.body.contains(panel)) return;
      }
      closeInner();
      draw();
    };
    if (editable) {
      const saveBtn = button('btn btn-primary flex1', 'Save', 'rt-save');
      let busy = false;
      saveBtn.addEventListener('click', async () => {
        if (busy) return;
        // A question typed but not added (or words not used) is never
        // dropped by Save without a word: it says what to tap first.
        if (innerDirty()) {
          toast(formFor ? 'Finish your question first: tap Add question (or Save question), or Cancel.' : 'Finish the new words first: tap Use these words, or Cancel.');
          const open = document.getElementById(formFor ? 'rt-qform' : 'rt-rename-input');
          if (open && open.scrollIntoView) open.scrollIntoView({ block: 'center' });
          return;
        }
        busy = true;
        saveBtn.disabled = true;
        try {
          const changed = types.filter((t) => JSON.stringify(clean(t.id, working[t.id])) !== startedAs[t.id]);
          for (const t of changed) {
            const done = await save(t.id, working[t.id], startedVersion[t.id]);
            startedAs[t.id] = JSON.stringify(clean(t.id, working[t.id]));
            startedVersion[t.id] = (done && Number(done.version)) || startedVersion[t.id] + 1;
          }
          // v233 review (R2-3): going back to the standard form says so.
          const allStandard = changed.length && changed.every((t) => isEmpty(clean(t.id, working[t.id])));
          toast(!changed.length ? 'Nothing has changed.'
            : allStandard ? 'Saved. New reports use Scope\'s standard form.'
              : 'Templates saved. Reports started from now on use them.');
          close();
        } catch (e) {
          toast((e && e.message) || 'Could not save the templates.');
        } finally {
          busy = false;
          saveBtn.disabled = false;
        }
      });
      actions.appendChild(saveBtn);
    }
    card.appendChild(actions);
    panel.appendChild(card);
    document.body.appendChild(panel);
    draw();
    h.focus();
    return panel;
  }

  // ---------- Preview: the report screen as a technician will see it ----------
  function openPreview(typeId, body) {
    const old = document.getElementById('rt-preview-panel');
    if (old) old.remove();
    const panel = el('section', 'modal rt-preview-panel');
    panel.id = 'rt-preview-panel';
    const card = el('div', 'business-card rt-preview-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'rt-preview-title');
    const t = documentTypes().find((d) => d.id === typeId);
    const h = el('h2', '', `Preview: ${t ? t.title : 'report'}`);
    h.id = 'rt-preview-title';
    h.tabIndex = -1;
    card.appendChild(h);
    card.appendChild(el('p', 'business-hint', 'What a technician sees on a new report. Nothing typed here is kept.'));
    const close = () => { armGuard(); panel.remove(); };
    const top = button('btn btn-secondary full rt-preview-close', 'Close the preview', 'rt-preview-close');
    top.addEventListener('click', close);
    card.appendChild(top);
    const schema = apply(baseSchema(typeId), body, typeId);
    const placeholder = (field) => el('p', 'business-hint rt-preview-later',
      field.type === 'signature' ? 'Signed on the phone.' : 'Filled in on the report.');
    const custom = {};
    for (const type of SPECIAL_TYPES) if (type !== 'static' && type !== 'choiceCards') custom[type] = placeholder;
    const U = window.ReportSchemaUtils;
    const shown = U && U.visibleSchema ? U.visibleSchema(schema, { sections: {} }) : schema;
    for (const section of shown) {
      if (section.computed || section.fixed) continue;
      const part = el('div', 'rt-preview-part');
      part.dataset.section = section.id;
      part.appendChild(el('h3', 'rt-preview-head', section.title));
      const fields = el('div', 'rt-preview-fields');
      part.appendChild(fields);
      card.appendChild(part);
      if (window.FormRender && typeof window.FormRender.create === 'function') {
        try {
          const r = window.FormRender.create({ container: fields, values: {}, customFields: custom });
          r.renderSection(section);
        } catch (e) {
          fields.appendChild(el('p', 'business-hint', (section.fields || []).map((f) => f.label).join(' · ')));
        }
      }
      // Each of the business's questions is marked, so the owner finds them.
      for (const f of section.fields || []) {
        if (!f.own) continue;
        const row = fields.querySelector(`[data-field-row="${f.id}"]`);
        if (row) row.classList.add('rt-preview-own');
      }
    }
    const bottom = button('btn btn-secondary full rt-preview-close', 'Close the preview', 'rt-preview-close-2');
    bottom.addEventListener('click', close);
    card.appendChild(bottom);
    panel.appendChild(card);
    document.body.appendChild(panel);
    h.focus();
    return panel;
  }

  // ---------- The part of Settings that opens it ----------
  function settingsSection() {
    const node = el('div', 'rt-settings');
    const head = el('h3', 'business-subhead', 'Report templates');
    const about = el('p', 'business-hint');
    about.id = 'business-templates-state';
    const open = button('btn btn-outline full', 'Change report templates', 'business-templates-open');
    const draw = () => {
      const made = TYPE_IDS.filter((t) => rowFor(t)).length;
      about.textContent = made
        ? `${made} kind${made === 1 ? '' : 's'} of report ${made === 1 ? 'has' : 'have'} your own changes. The rest use Scope's standard form.`
        : 'Every report uses Scope\'s standard form. You can add your own questions to each kind of report.';
    };
    draw();
    about.__redraw = draw;
    if (!window.__templatesSummaryListener) {
      window.__templatesSummaryListener = true;
      document.addEventListener('scope-report-templates', () => {
        const host = document.getElementById('business-templates-state');
        if (host && host.__redraw) host.__redraw();
      });
    }
    open.addEventListener('click', () => { openEditor(); });
    node.append(head, about, open);
    return { node };
  }

  seedDemo();
  // The business's templates, a little after the app opens (each sync reads
  // them again: sync.js).
  if (!memoryOnly()) setTimeout(() => { refresh().catch(() => {}); }, 5000);

  window.ReportTemplates = {
    KINDS, STAMP_KEY, MAX_BODY_BYTES, LOCK_WORDS, READ_BY_CODE, CLOSED_SECTIONS, SPECIAL_TYPES,
    documentTypes, locksFor, lockOf, refsIn, takesOwn, clean, isEmpty, apply, applyStamp, stampOf, stampFor,
    current: (typeId) => (typeId ? rowFor(typeId) : current()), refresh, supported, canEdit, save,
    ownAnswersForPrint, describe, openEditor, openPreview, settingsSection, clearDemo, DEMO_KEY,
    // The suite only: start clean, or talk to a stand-in server.
    _reset() { rows = {}; rowsOrg = null; supportedFlag = null; cache.clear(); },
    _useClient(c) { testClient = c || null; rows = {}; rowsOrg = null; supportedFlag = null; cache.clear(); },
    // As a phone that has just opened: what is kept on it, nothing in memory.
    _forgetMemory() { rows = {}; rowsOrg = null; supportedFlag = null; },
    _forgetDevice() { try { localStorage.removeItem(CACHE_KEY); } catch (e) { /* none */ } },
    _seedDemo() { seedDemo(true); },
    // As the demo does when the page opens: what it kept, or the sample.
    _reopenDemo() { rows = {}; cache.clear(); seedDemo(false); },
    DEMO_SAMPLE,
  };
})();
