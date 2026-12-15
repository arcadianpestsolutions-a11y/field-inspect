// ===========================================================================
// finish-step.js - the Finish step (v169): what is still to answer on a
// report, grouped into the questions a person would actually be asked, and
// the signature a technician keeps on their own phone.
//
// WHY IT EXISTS
// After the walk a clean house has about 14 answers missing, spread through
// six sections of an eleven-section document. The report screen listed them;
// finding each one meant opening a section and scrolling past thirty fields
// that were already answered. The Finish step asks them one at a time.
//
// WHAT A "QUESTION" IS
// report-schema.js already knows what is missing (sectionValidationErrors).
// Left as a list of fields that is 14 lines. Here each missing answer is
// handed to the question that owns it:
//   - a field shown only because of another answer belongs to that answer
//     ("Client agreement" owns the name, date and signature under it);
//   - a field named in another's `askWith` is asked on that field's screen
//     (the inspector's name and licence with their signature, the comment box
//     that goes with "Is a termite treatment recommended?").
// So fourteen missing fields are nine or ten screens, most of them one tap.
//
// Pure apart from the signature (localStorage, this phone only, never synced).
// EXPOSES: window.FinishStep = { ownerOf, screenFields, screenErrors,
//   questions, position, tapAnswers, Signature }
// DEPENDS ON: ReportSchemaUtils (report-schema.js).
// TESTS: tests/run-tests.js ("Finish step:" group).
// ===========================================================================
(() => {
  'use strict';

  // How many choices still read as buttons. Past this a list is a dropdown.
  const MAX_TAP_CHOICES = 7;

  function fieldsOf(section) { return (section && section.fields) || []; }

  // The question a field is asked under: up its showIf chain, and across an
  // `askWith`, until there is nowhere further to go.
  function ownerOf(section, fieldId) {
    const fields = fieldsOf(section);
    const byId = new Map(fields.map((f) => [f.id, f]));
    const askedWith = new Map();
    for (const f of fields) for (const id of (f.askWith || [])) if (!askedWith.has(id)) askedWith.set(id, f.id);

    let field = byId.get(fieldId) || null;
    const seen = new Set();
    while (field && !seen.has(field.id)) {
      seen.add(field.id);
      const gate = field.showIf && byId.get(field.showIf.field);
      if (gate && gate.id !== field.id) { field = gate; continue; }
      const host = byId.get(askedWith.get(field.id));
      if (host && host.id !== field.id) { field = host; continue; }
      break;
    }
    return field;
  }

  // Everything on a question's screen, in the order of the form. Whether each
  // one is showing right now is the renderer's business (its showIf).
  function screenFields(section, ownerId) {
    return fieldsOf(section).filter((f) => {
      if (f.type === 'sketchData') return false; // a data slot, never a row
      const owner = ownerOf(section, f.id);
      return !!owner && owner.id === ownerId;
    });
  }

  // What is still wrong on one screen. `ctx` (v215): { sections }, the whole
  // report's answers, for a check that reads another page.
  function screenErrors(section, values, ownerId, ctx) {
    const utils = window.ReportSchemaUtils;
    if (!utils || !section) return [];
    return utils.sectionValidationErrors(section, values || {}, ctx).filter((e) => {
      const owner = ownerOf(section, e.fieldId);
      return !!owner && owner.id === ownerId;
    });
  }

  // Where a question sits in the form, as one number, so "the next one after
  // this" still means something after answers have changed the list.
  // v207 (Formitize comparison): a section with `askAfter: '<section id>'` is
  // asked straight after that section instead of in its own place. The pest
  // treatment details come after the products, so the methods and areas can
  // be ticked from the product rows for a check. The form's order is unchanged.
  function position(schema, sectionId, fieldId) {
    const list = schema || [];
    const s = list.findIndex((x) => x.id === sectionId);
    if (s === -1) return -1;
    const f = fieldsOf(list[s]).findIndex((x) => x.id === fieldId);
    const after = list[s].askAfter ? list.findIndex((x) => x.id === list[s].askAfter) : -1;
    return (after > -1 ? after * 1000 + 500 : s * 1000) + Math.max(0, f);
  }

  // The questions still to answer, in the order of the form.
  // Each: { key, sectionId, sectionTitle, fieldId, label, soft, missing[] }.
  // `soft` is a question that does not stop the report being finalized (the
  // client's two signatures: they are often not there to give them).
  function questions(schema, report) {
    const utils = window.ReportSchemaUtils;
    if (!utils || !report) return [];
    const sections = report.sections || {};
    const out = [];
    for (const section of utils.visibleSchema(schema || [], report)) {
      if (section.computed || section.fixed) continue;
      // v207 (Formitize comparison): `inFinishStep: false` keeps a section
      // out of the one-at-a-time questions (the general pest client
      // signature). It is still on the report, and opened from there.
      if (section.inFinishStep === false) continue;
      const mine = new Map();
      for (const err of utils.sectionValidationErrors(section, sections[section.id] || {}, { sections })) {
        const owner = ownerOf(section, err.fieldId);
        if (!owner) continue;
        let q = mine.get(owner.id);
        if (!q) {
          q = {
            key: `${section.id}.${owner.id}`,
            sectionId: section.id,
            sectionTitle: section.title,
            fieldId: owner.id,
            label: owner.label,
            soft: !!section.softRequired,
            missing: [],
          };
          mine.set(owner.id, q);
        }
        q.missing.push(err);
      }
      const order = fieldsOf(section).map((f) => f.id);
      out.push(...Array.from(mine.values()).sort((a, b) => order.indexOf(a.fieldId) - order.indexOf(b.fieldId)));
    }
    // In the order they are asked (position), which is the form's order
    // except where a section is asked after another (askAfter, v207).
    return out.sort((a, b) => position(schema, a.sectionId, a.fieldId) - position(schema, b.sectionId, b.fieldId));
  }

  // Answered with one tap on a large button: yes or no, or a short list.
  // v207: a field can allow more with `maxTapChoices` (the eight wind
  // directions on a pest treatment report).
  function tapAnswers(field) {
    if (!field) return false;
    if (field.type === 'yesno') return true;
    const max = Number(field.maxTapChoices) > 0 ? Number(field.maxTapChoices) : MAX_TAP_CHOICES;
    return field.type === 'select' && Array.isArray(field.options)
      && field.options.length > 0 && field.options.length <= max
      && field.options.every((o) => typeof o === 'string');
  }

  // ---------- The signature kept on this phone ----------
  // Asked for once, then offered as "Sign as ..." on later reports. It is
  // never put on a report by itself: each use is a tap by the person signing.
  // Kept in this browser only, under the signed-in person's own id, so a
  // second login on a shared phone is never offered someone else's.
  const SIG_PREFIX = 'scope.signature.v1:';
  const SIG_MAX = 400000;

  function sigKey() {
    if (window.IS_TEST) return SIG_PREFIX + 'test';
    if (window.IS_DEMO) return SIG_PREFIX + 'demo';
    const uid = window.Sync && window.Sync.currentUserId && window.Sync.currentUserId();
    return uid ? SIG_PREFIX + uid : null; // nobody signed in: nothing is kept
  }
  function isSignatureImage(s) {
    return typeof s === 'string' && s.length < SIG_MAX
      && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s);
  }

  const Signature = {
    get() {
      try {
        const key = sigKey();
        const stored = key ? localStorage.getItem(key) : '';
        return isSignatureImage(stored) ? stored : '';
      } catch (e) { return ''; } // private window, storage blocked: there is none
    },
    save(dataUrl) {
      const key = sigKey();
      if (!key || !isSignatureImage(dataUrl)) return false;
      try { localStorage.setItem(key, dataUrl); return true; } catch (e) { return false; }
    },
    clear() {
      try { const key = sigKey(); if (key) localStorage.removeItem(key); } catch (e) { /* nothing to clear */ }
    },
  };

  // ======================================================================
  // v229 (Option A, Tal 15 Dec 2026: "go with option A")
  // ======================================================================
  // Two screens replace most of what came after the walk:
  //   - "The house": the front photo, and under it the building's details as
  //     rows of chips, chosen already where last visit or the AI knows them.
  //   - "Check and sign": one page in place of the one-question-per-screen
  //     Finish step and the report's separate "Confirm: none found".
  // What is on them is worked out here, with no DOM, so it can be tested
  // on its own; report.js draws it. A report whose walk began before v229
  // keeps the Finish step (report.js checkSignApplies).

  // The house screen's rows. `top` are the chips shown; "Other..." shows the
  // rest. `short` is what a chip says (the full answer is what is saved and
  // printed, and is the chip's accessible name).
  const HOUSE_ROWS = [
    { sectionId: 'property', fieldId: 'structureType', label: 'Type',
      top: ['Detached house', 'Semi-detached house', 'Townhouse', 'Unit/Apartment'],
      short: { 'Detached house': 'House', 'Semi-detached house': 'Semi', 'Unit/Apartment': 'Unit' } },
    { sectionId: 'property', fieldId: 'structureHeight', label: 'Storeys',
      short: { 'Single Storey': 'Single', 'Double Storey': 'Two', 'Triple Storey or more': 'Three +', 'Split Level': 'Split' } },
    { sectionId: 'property', fieldId: 'wallConstruction', label: 'Walls',
      top: ['Brick Veneer', 'Full Brick', 'Weatherboard', 'Cladding'] },
    { sectionId: 'property', fieldId: 'floorType', label: 'Floor',
      top: ['Concrete Slab', 'Timber Floor', 'Mixed Timber/Concrete'],
      short: { 'Concrete Slab': 'Slab', 'Timber Floor': 'Timber', 'Mixed Timber/Concrete': 'Mixed', 'Infill Concrete Slab': 'Infill slab', 'Suspended Concrete': 'Suspended concrete' } },
    { sectionId: 'property', fieldId: 'roofConstruction', label: 'Roof',
      top: ['Timber Truss — Cement Tile', 'Timber Truss — Terracotta Tile', 'Timber Truss — Metal/Colorbond'],
      short: { 'Timber Truss — Cement Tile': 'Truss, cement tile', 'Timber Truss — Terracotta Tile': 'Truss, terracotta tile',
        'Timber Truss — Metal/Colorbond': 'Truss, metal', 'Steel Truss — Metal/Colorbond': 'Steel truss, metal',
        'Timber Frame — Tile': 'Frame, tile', 'Other/Mixed': 'Other / mixed' } },
    { sectionId: 'property', fieldId: 'furnishingStatus', label: 'Furnished',
      short: { 'At the time of the inspection the property was fully furnished': 'Yes',
        'At the time of the inspection the property was partly furnished': 'Partly',
        'At the time of the inspection the property was unfurnished': 'Empty' } },
    { sectionId: 'property', fieldId: 'occupancyStatus', label: 'Occupied',
      short: { 'At the time of inspection the property was occupied': 'Yes', 'At the time of inspection the property was vacant': 'No (vacant)' } },
    { sectionId: 'clientDetails', fieldId: 'weather', label: 'Weather',
      top: ['Fine', 'Overcast', 'Light rain', 'Heavy rain', 'Windy'] },
  ];

  function fieldIn(schema, sectionId, fieldId) {
    const section = (schema || []).find((s) => s.id === sectionId);
    return section ? (section.fields || []).find((f) => f.id === fieldId) || null : null;
  }
  // Where a field lives, for one named only by its id.
  function locate(schema, fieldId) {
    for (const section of schema || []) {
      const field = (section.fields || []).find((f) => f.id === fieldId);
      if (field) return { section, field };
    }
    return null;
  }
  const blankValue = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
  const words = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : (list[0] || ''));

  // The house screen as it should be drawn. `values` are what the report
  // holds; `suggested` { 'section.field': value } the AI's suggestions (only
  // for a blank answer); `carried` the report's carried-forward record.
  // Each row: { sectionId, fieldId, label, chips: [{ value, label, top }],
  //   value, source: 'carried' | 'ai' | 'lookup' | 'answer' | '' }.
  function houseRows(schema, report, suggested) {
    const sections = (report && report.sections) || {};
    const carried = sections.carried && Array.isArray(sections.carried.fields) && sections.carried.sectionId === 'property'
      ? sections.carried : null;
    const lookup = sections.weatherLookup && sections.weatherLookup.sentence ? String(sections.weatherLookup.sentence) : '';
    const out = [];
    for (const row of HOUSE_ROWS) {
      const field = fieldIn(schema, row.sectionId, row.fieldId);
      if (!field) continue;
      const options = Array.isArray(field.options) ? field.options.slice()
        : (Array.isArray(field.quickPicks) ? field.quickPicks.slice() : []);
      const held = (sections[row.sectionId] || {})[row.fieldId];
      const ai = (suggested || {})[`${row.sectionId}.${row.fieldId}`];
      let value = '';
      let source = '';
      if (!blankValue(held)) {
        value = String(held);
        if (carried && carried.fields.includes(row.fieldId)) source = 'carried';
        else if (row.fieldId === 'weather' && lookup && value === lookup) source = 'lookup';
        else source = 'answer';
      } else if (!blankValue(ai) && (!Array.isArray(field.options) || field.options.includes(ai))) {
        value = String(ai);
        source = 'ai';
      }
      // A weather line from the lookup ("Fine, 24°C, wind 9 km/h") is a chip
      // of its own, first, so it can be kept with one tap.
      if (value && !options.includes(value)) options.unshift(value);
      const top = new Set(row.top || options);
      if (value) top.add(value);
      const short = row.short || {};
      out.push({
        sectionId: row.sectionId, fieldId: row.fieldId, label: row.label,
        chips: options.map((o) => ({ value: o, label: short[o] || o, top: top.has(o) })),
        value, source,
      });
    }
    return out;
  }

  // Check and sign: the timber-pest questions the walk never answers No to.
  // None found is one tap, and that tap is the technician's confirmation.
  const NONE_FOUND = [
    ['findings', 'liveTermitesFound', 'live termites'],
    ['findings', 'nestFound', 'a termite nest'],
    ['findings', 'workingsFound', 'termite workings or damage'],
    ['findings', 'borersFound', 'borers'],
    ['conducive', 'fungalDecayFound', 'fungal decay'],
  ];
  // A find that is timber pest damage, so the safety hazard is asked (R2-4).
  const TIMBER_DAMAGE = [
    ['findings', 'liveTermitesFound'], ['findings', 'workingsFound'], ['findings', 'borersFound'], ['conducive', 'fungalDecayFound'],
  ];
  // The protected sentence (report.js NO_LIVE_TERMITES, report-print.js): a
  // test keeps all three identical.
  const NO_LIVE_TERMITES = 'No live termites were found at the time of inspection.';

  // Card 2's rows, in the order of the study. `with` is a second row of
  // chips under the first (the interval under the susceptibility).
  const ANSWER_ROWS = [
    { fieldId: 'workingsDamagePotential', label: 'Damage potential of the old workings' },
    { fieldId: 'treatmentRecommended', label: 'Termite treatment recommended' },
    { fieldId: 'managementSystemStatus', label: 'Existing termite management system',
      short: { 'Adequate — no further works proposed': 'Adequate', 'None present — management plan proposed': 'None present',
        'Present but inadequate — management plan proposed': 'Not adequate',
        'Present but failed or compromised — management plan proposed': 'Failed or compromised' } },
    { fieldId: 'highRiskAreas', label: 'High-risk areas to gain access to' },
    { fieldId: 'invasiveRecommended', label: 'Invasive inspection recommended' },
    { fieldId: 'majorSafetyHazard', label: 'Major safety hazard from timber pest damage' },
    { fieldId: 'susceptibility', label: 'Susceptibility to termites', short: { LOW: 'Low', MODERATE: 'Moderate', HIGH: 'High' },
      with: { fieldId: 'reinspectionInterval', label: 'Inspect again every',
        short: { '1 month': '1 month', '3 months': '3', '6 months': '6', '9 months': '9', '12 months': '12 months' } } },
  ];

  // Card 1: what the walk answered, each with why. `why` is the reason the
  // walk gave it, when the walk wrote it (sections.walkthrough.wrote).
  const WALK_LINES = [
    { sectionId: 'access', fieldId: 'restrictedAccess', label: 'Restricted access',
      why: { No: 'You got into the subfloor and the roof void, or there is none.' } },
    { sectionId: 'access', fieldId: 'invasivePerformed', label: 'Invasive inspection carried out',
      why: { No: 'A visual inspection: nothing was cut, drilled or lifted.' } },
    { sectionId: 'findings', fieldId: 'durableNoticeFound', label: 'Durable notice',
      why: { Yes: 'Found in the meter box.', No: 'None in the meter box.' } },
    { sectionId: 'findings', fieldId: 'priorTreatmentEvidence', label: 'Previous treatment',
      why: { Yes: 'The durable notice in the meter box.' } },
    { sectionId: 'access', fieldId: 'hinderedObstructions', label: 'Obstructions',
      why: { Yes: 'Marked on the walk.' } },
  ];
  const CONDUCIVE_FOUND = {
    waterLeaksFound: ['Yes', 'water leaks'], highMoistureFound: ['Yes', 'high moisture'],
    slabEdgeComplies: ['No', 'slab edge not clear'], weepHolesClear: ['No', 'weep holes covered'],
    bridgingFound: ['Yes', 'bridging'], gardenBedsAgainstWall: ['Yes', 'garden beds'],
    storedTimberFound: ['Yes', 'stored goods'], timberInGroundFound: ['Yes', 'timber in the ground'],
    siteDrainage: ['Inadequate', 'site drainage'], subfloorDrainage: ['Inadequate', 'subfloor drainage'],
    ventilation: ['Inadequate', 'ventilation'], antCappingCondition: ['Inadequate', 'ant capping'],
    externalTimbers: ['Inadequate', 'exposed timbers'], mouldFound: ['Yes', 'mould'],
  };

  // Which client choice Card 3 starts on (decision 15 Dec 2026): "Signs now"
  // only when the client signed the agreement on site on this visit, as
  // they are then still there; otherwise "Not on site". A choice already on
  // the report wins: a client signature, or "Client not on site" chosen.
  function clientDefault(report, today) {
    const s = (report && report.sections) || {};
    const ack = s.acknowledgement || {};
    if (!blankValue(ack.clientSignature)) return 'now';
    if (ack.ackStatus === 'Client not on site') return 'away';
    const a = s.agreement || {};
    if (blankValue(a.agreementSignature) || a.agreementStatus === 'No client agreement') return 'away';
    // Signed through the client's own link before the visit: not on site.
    const log = Array.isArray(report.auditLog) ? report.auditLog : [];
    if (log.some((e) => e && e.event === 'client-agreement-applied')) return 'away';
    const visit = String((s.clientDetails || {}).inspectionDate || '');
    const signedOn = String(a.agreementAcceptedAt || '');
    return signedOn && (signedOn === today || signedOn === visit) ? 'now' : 'away';
  }

  // Everything Check and sign shows, worked out from the report.
  // opts: { today, keptSignature (bool), inspector: { inspectorName,
  //   inspectorLicence } (the signed-in person's own), labelFor(value) }.
  function checkSign(schema, report, opts) {
    const o = opts || {};
    const sections = (report && report.sections) || {};
    const val = (s, f) => (sections[s] || {})[f];
    const utils = window.ReportSchemaUtils;
    const asked = questions(schema, report);
    const missing = new Set();
    for (const q of asked) for (const e of q.missing) missing.add(`${q.sectionId}.${e.fieldId}`);
    const covered = new Set();
    const cover = (s, f) => covered.add(`${s}.${f}`);

    // ---- Card 1: what the walk filled in ----
    const walk = sections.walkthrough || {};
    const wrote = walk.wrote || {};
    const walkLines = [];
    for (const line of WALK_LINES) {
      const v = val(line.sectionId, line.fieldId);
      if (blankValue(v) || !fieldIn(schema, line.sectionId, line.fieldId)) continue;
      const fromWalk = `${line.sectionId}.${line.fieldId}` in wrote && JSON.stringify(wrote[`${line.sectionId}.${line.fieldId}`]) === JSON.stringify(v);
      let value = String(v);
      let why = fromWalk ? (line.why[value] || 'From the walk.') : 'Your answer.';
      if (line.fieldId === 'restrictedAccess' && value === 'Yes') {
        // The walk's own lines (report.js WALK_RESTRICTED_LINES) start
        // "Subfloor:" or "Roof void:".
        const places = String(val('access', 'restrictedAccessDetails') || '').split('\n')
          .filter((l) => /^(Subfloor|Roof void):/.test(l.trim())).map((l) => (/^Subfloor/.test(l.trim()) ? 'the subfloor' : 'the roof void'));
        if (places.length) why = `You could not get into ${words(Array.from(new Set(places)))}.`;
      }
      if (line.fieldId === 'invasivePerformed' && value === 'Yes') {
        why = val('access', 'invasivePermission') ? `Owner's permission: ${val('access', 'invasivePermission')}.` : "The owner's permission is still to be recorded.";
      }
      if (line.fieldId === 'priorTreatmentEvidence' && value === 'Yes') {
        const desc = val('findings', 'priorTreatmentDescription');
        const list = Array.isArray(desc) ? desc : [];
        why = list.includes('Treatment sticker in meter box') ? line.why.Yes : (list.length ? list.join(', ') + '.' : why);
      }
      if (line.fieldId === 'hinderedObstructions' && value === 'Yes') {
        const parts = [['Roof void', 'roofVoidObstructions'], ['Subfloor', 'subfloorObstructions'], ['Inside', 'interiorObstructions'], ['Outside', 'exteriorObstructions']]
          .map(([where, f]) => [where, val('access', f)]).filter(([, l]) => Array.isArray(l) && l.length)
          .map(([where, l]) => `${where}: ${l.join(', ').toLowerCase()}`);
        if (parts.length) value = parts.join('; ');
        else {
          const areas = val('access', 'hinderedAreas');
          if (Array.isArray(areas) && areas.length) value = areas.join(', ');
        }
      }
      walkLines.push({ sectionId: line.sectionId, fieldId: line.fieldId, label: line.label, value, why, fromWalk,
        missing: missing.has(`${line.sectionId}.${line.fieldId}`) });
    }
    // The conducive conditions, in one line: what was found, and that the
    // rest were not. Only once the walk or the technician answered some.
    const cond = sections.conducive || {};
    const condAnswered = Object.keys(CONDUCIVE_FOUND).filter((f) => !blankValue(cond[f]));
    if (condAnswered.length) {
      const found = condAnswered.filter((f) => cond[f] === CONDUCIVE_FOUND[f][0]).map((f) => CONDUCIVE_FOUND[f][1]);
      walkLines.push({ sectionId: 'conducive', fieldId: '', label: 'Conducive conditions',
        value: found.length ? `Found: ${words(found)}` : 'None found',
        why: found.length ? 'The rest were not found.' : 'Every spot for them was marked OK.', section: true, fromWalk: true });
    }

    // ---- Card 2: live termites, nest, workings, borers, decay ----
    const noneFound = { items: [], open: [] };
    for (const [s, f, w] of NONE_FOUND) {
      cover(s, f);
      const v = val(s, f);
      const item = { sectionId: s, fieldId: f, words: w, value: blankValue(v) ? '' : String(v) };
      noneFound.items.push(item);
      if (!item.value) noneFound.open.push(item);
    }
    noneFound.sentence = NO_LIVE_TERMITES;
    noneFound.missing = noneFound.open.length > 0;

    // ---- Card 2: the answer rows ----
    const rows = [];
    const chipsFor = (field, short) => {
      const opts2 = field.type === 'yesno' ? ['Yes', 'No'] : (Array.isArray(field.options) ? field.options : []);
      return opts2.map((v) => ({ value: v, label: (short && short[v]) || v }));
    };
    const visible = (sectionId, field) => !utils || !utils.isFieldVisible || utils.isFieldVisible(field, sections[sectionId] || {});
    for (const row of ANSWER_ROWS) {
      const at = locate(schema, row.fieldId);
      if (!at) continue;
      const sectionId = at.section.id;
      cover(sectionId, row.fieldId);
      if (!visible(sectionId, at.field)) continue;
      const v = val(sectionId, row.fieldId);
      // Somewhere to say more: a box shown by this answer, or asked with it.
      const more = (at.section.fields || []).some((f) => (f.showIf && f.showIf.field === row.fieldId) || (at.field.askWith || []).includes(f.id));
      // v229 fix (R2-4): the safety hazard question is not required by the
      // form, so it printed "—" on reports that found termite damage or live
      // termites. Once any timber pest damage is found it is Needed here.
      const hazardOwed = row.fieldId === 'majorSafetyHazard' && blankValue(v) && TIMBER_DAMAGE.some(([s, f]) => val(s, f) === 'Yes');
      const out = { sectionId, fieldId: row.fieldId, label: row.label, chips: chipsFor(at.field, row.short),
        value: blankValue(v) ? '' : String(v), missing: missing.has(`${sectionId}.${row.fieldId}`) || hazardOwed, more };
      if (row.with) {
        const w = locate(schema, row.with.fieldId);
        if (w) {
          cover(w.section.id, row.with.fieldId);
          const wv = val(w.section.id, row.with.fieldId);
          out.with = { sectionId: w.section.id, fieldId: row.with.fieldId, label: row.with.label, chips: chipsFor(w.field, row.with.short),
            value: blankValue(wv) ? '' : String(wv), missing: missing.has(`${w.section.id}.${row.with.fieldId}`) };
        }
      }
      rows.push(out);
    }

    // ---- Card 3: the signatures ----
    const insp = sections.inspector || {};
    const mine = o.inspector || {};
    for (const f of ['inspectorSignature', 'inspectorName', 'inspectorLicence']) cover('inspector', f);
    const name = String(insp.inspectorName || mine.inspectorName || '').trim();
    const licence = String(insp.inspectorLicence || mine.inspectorLicence || '').trim();
    const signedAlready = !blankValue(insp.inspectorSignature);
    const sign = {
      name, licence, signedAlready,
      // One tap: the signature kept on this phone, with the name and licence
      // it signs under. Otherwise the signature screen is asked first.
      oneTap: !!o.keptSignature && !!name && !!licence,
      client: clientDefault(report, o.today || ''),
      clientSigned: !blankValue((sections.acknowledgement || {}).clientSignature),
      clientName: String((sections.acknowledgement || {}).clientAckName || '').trim(),
    };
    sign.missing = !signedAlready && !sign.oneTap;

    // ---- Everything else still needed (follow-ups of a finding, a
    // conducive question the walk left, a house detail not chosen) ----
    const also = [];
    for (const q of asked) {
      if (q.soft) continue; // the client's acknowledgement: Card 3
      const left = q.missing.filter((e) => !covered.has(`${q.sectionId}.${e.fieldId}`));
      if (!left.length) continue;
      const section = (schema || []).find((s) => s.id === q.sectionId);
      const owner = section && (section.fields || []).find((f) => f.id === q.fieldId);
      const only = left.length === 1 && left[0].fieldId === q.fieldId && tapAnswers(owner);
      const labelOf = (id) => {
        const f = section && (section.fields || []).find((x) => x.id === id);
        return String((f && f.label) || id).split(' — ')[0].replace(/[?:.\s]+$/, '');
      };
      const needs = Array.from(new Set(left.map((e) => e.fieldId))).filter((id) => id !== q.fieldId).map(labelOf);
      also.push({ key: q.key, sectionId: q.sectionId, fieldId: q.fieldId, label: String(q.label || '').split(' — ')[0],
        needs, chips: only ? chipsFor(owner) : null });
    }
    // v229 fix (R1-2): a merged walk row marked Issue with nothing picked
    // under "Which?" leaves open the questions it could mean (photo-checklists
    // `unspecified: 'open'`). Most are asked anyway (garden beds, stored
    // goods); site drainage is not one the form insists on, so it would have
    // been left blank. It is asked here, one tap, while it is blank.
    const PC = window.PhotoChecklists;
    const walkResults = walk.results || {};
    if (Number(walk.set) >= 2 && PC && PC.forJob) {
      let items = [];
      try { items = PC.forJob({ jobType: 'termite' }, null, report.documentType, report) || []; } catch (e) { items = []; }
      for (const item of items) {
        const r = walkResults[item.id];
        if (!Array.isArray(item.parts) || !r || r.r !== 'issue' || (Array.isArray(r.kinds) && r.kinds.length)) continue;
        for (const part of item.parts) {
          if (part.unspecified !== 'open' || !Array.isArray(part.set)) continue;
          const [s, f] = part.set;
          const field = fieldIn(schema, s, f);
          if (!field || !blankValue(val(s, f)) || covered.has(`${s}.${f}`)) continue;
          if (also.some((a) => a.sectionId === s && a.fieldId === f)) continue;
          if (!visible(s, field)) continue;
          also.push({ key: `walk-open:${s}.${f}`, sectionId: s, fieldId: f, label: String(field.label || f).split(' — ')[0],
            needs: [], chips: chipsFor(field) });
        }
      }
    }

    const missingCount = (noneFound.missing ? 1 : 0) + rows.filter((r) => r.missing || (r.with && r.with.missing)).length
      + also.length + walkLines.filter((l) => l.missing).length + (sign.missing ? 1 : 0);
    return { walkLines, noneFound, rows, also, sign, missingCount };
  }

  window.FinishStep = { ownerOf, screenFields, screenErrors, questions, position, tapAnswers, Signature, MAX_TAP_CHOICES,
    HOUSE_ROWS, houseRows, NONE_FOUND, ANSWER_ROWS, WALK_LINES, clientDefault, checkSign, NO_LIVE_TERMITES };
})();
