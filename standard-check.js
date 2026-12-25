// ===========================================================================
// standard-check.js - the Standard check (v231, Tal's to-do list 2.1:
// '"Standard check" before signing: a list of every AS 4349.3 / AS 3660 item
// still missing, with a green tick when complete, printed as a small
// "checked against the Standard" line').
//
// WHAT IT IS
// For a report and its job: which document it is checked against, and the
// items that document asks a report like it to hold, each answered or not.
//   - A timber pest inspection: AS 4349.3 for a pre-purchase inspection,
//     AS 3660.2 for every other (the same choice report-schema.js
//     inspectionStandard makes for the title).
//   - A certificate of installation: the part of AS 3660 it says it was
//     installed to (AS 3660.1 or AS 3660.2).
//   - A general pest treatment: the record the NSW Pesticides Regulation
//     asks for when a pesticide is applied.
//   - An action plan or a monitoring visit: none yet (left for Tal).
// The items come from the table in the termite flow spec ("What has to stay
// whatever we choose") and the clauses the schemas already cite beside their
// questions. Every item is described in Scope's own plain words: nothing here
// is copied from a Standard. Where it was not clear that a Standard asks for
// something, it is left out, not guessed.
//
// IT IS ADVISORY
// It never stops a report being signed: the form's own required answers do
// that, as before. It says what is still missing, and once nothing is, the
// report signed then carries one small line beside the signature. The line is
// worked out AT SIGNING and kept on the report (sections.standardCheck), so a
// later change to this list never changes a signed report, and a report
// signed before v231 (no stamp) prints exactly as it did.
//
// Pure: no DOM, no storage. report.js draws it (Check and sign, the report
// screen, the sign dialog); report-print.js and report-client.js print the
// kept line; home-ui.js and business-ui.js list signed reports with gaps.
// EXPOSES: window.StandardCheck = { DOCS, documentFor, itemsFor, check, split,
//   stamp, afterAmendment, printedLine, signedWithGaps, inNsw, WINDOW_DAYS }
// DEPENDS ON: ReportSchemaUtils (visibleSchema, isFieldVisible), the schemas
//   on window, PestProducts (which products are diluted).
// TESTS: tests/run-tests.js "(v231 standard ...)".
// ===========================================================================
(() => {
  'use strict';

  // ---------- The documents ----------
  // `line` is what prints when everything is recorded; `title` heads the
  // card; `doneWords` is the green tick.
  const DOCS = {
    as4349: {
      id: 'as4349', cite: 'AS 4349.3', title: 'Standard check', what: 'a timber pest inspection (pre-purchase)',
      line: 'Checked in Scope against the items AS 4349.3 asks an inspection report to cover.',
      doneWords: 'Everything the Standard asks for is recorded.',
    },
    as3660_2: {
      id: 'as3660_2', cite: 'AS 3660.2', title: 'Standard check', what: 'a termite inspection',
      line: 'Checked in Scope against the items AS 3660.2 asks an inspection report to cover.',
      doneWords: 'Everything the Standard asks for is recorded.',
    },
    // v231 review (R3-6): the certificate list follows the AS 3660.2
    // clauses the schema cites. Until Tal confirms AS 3660.1 asks for the
    // same, the card shows but nothing prints for an AS 3660.1 certificate.
    as3660_1_cert: {
      id: 'as3660_1_cert', cite: 'AS 3660.1', title: 'Standard check', what: 'a certificate of installation',
      line: '',
      doneWords: 'Everything on Scope\'s list for a certificate is recorded.',
    },
    as3660_2_cert: {
      id: 'as3660_2_cert', cite: 'AS 3660.2', title: 'Standard check', what: 'a certificate of installation',
      line: 'Checked in Scope against the items AS 3660.2 asks a certificate of installation to record.',
      doneWords: 'Everything the Standard asks for is recorded.',
    },
    // Until "Standard applied" is answered the certificate names no part.
    as3660_cert: {
      id: 'as3660_cert', cite: 'AS 3660', title: 'Standard check', what: 'a certificate of installation',
      line: '', doneWords: 'Everything the Standard asks for is recorded.',
    },
    // v231 review (R3-1): "the main details". Scope has no box for the
    // order products were mixed in, or for every weather condition a label
    // may name, so the line never claims the whole record. It prints only
    // for a property in NSW (R3-6, nswLineFor).
    nsw_pesticides: {
      id: 'nsw_pesticides', cite: 'NSW Pesticides Regulation', citeThe: 'the NSW Pesticides Regulation', title: 'Pesticide record check', what: 'a pesticide application record',
      line: 'Checked in Scope against the main details the NSW Pesticides Regulation asks a pesticide application record to hold.',
      doneWords: 'The main details the Regulation asks for are recorded.',
    },
  };

  const str = (v) => (v == null ? '' : String(v)).trim();
  function blank(v) {
    if (v === undefined || v === null) return true;
    if (typeof v === 'string') return !v.trim();
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === 'object') return !Object.keys(v).some((k) => !blank(v[k]));
    return false;
  }

  function docTypeOf(report, job) {
    const stamped = report && report.documentType;
    if (stamped) return stamped === 'termite_service_record' ? 'termite_monitoring' : stamped;
    return job && job.jobType === 'pest_treatment' ? 'general_pest' : 'timber_pest_inspection';
  }

  // Which document a report is checked against, or null when Scope has no
  // list for it yet.
  function documentFor(report, job) {
    const type = docTypeOf(report, job);
    const s = (report && report.sections) || {};
    if (type === 'timber_pest_inspection') {
      if (job && job.jobType === 'pest_treatment') return DOCS.nsw_pesticides;
      const answer = str((s.clientDetails || {}).inspectionClassification);
      return /^pre-purchase/i.test(answer) ? DOCS.as4349 : DOCS.as3660_2;
    }
    if (type === 'termite_certificate') {
      const std = str((s.installation || {}).standardApplied);
      if (/^AS 3660\.1/.test(std)) return DOCS.as3660_1_cert;
      if (/^AS 3660\.2/.test(std)) return DOCS.as3660_2_cert;
      return DOCS.as3660_cert;
    }
    if (type === 'general_pest') return DOCS.nsw_pesticides;
    return null;
  }

  // A property in NSW: "NSW" or "New South Wales" in its address, or a NSW
  // postcode at the end (not the ACT's 2600-2618 and 2900-2920). Anything
  // else, or no address: not known to be NSW.
  function inNsw(address) {
    const a = str(address);
    if (!a) return false;
    if (/\b(?:ACT|VIC|QLD|SA|WA|TAS|NT|Victoria|Queensland|Tasmania)\b/i.test(a)) return false;
    if (/\bNSW\b|New South Wales/i.test(a)) return true;
    const m = /\b(\d{4})\s*$/.exec(a);
    if (!m) return false;
    const pc = Number(m[1]);
    return pc >= 2000 && pc <= 2999 && !(pc >= 2600 && pc <= 2618) && !(pc >= 2900 && pc <= 2920);
  }

  function schemaFor(report, job) {
    const type = docTypeOf(report, job);
    if (type === 'termite_certificate') return window.TERMITE_CERTIFICATE_SCHEMA;
    if (type === 'general_pest' || (type === 'timber_pest_inspection' && job && job.jobType === 'pest_treatment')) return window.PEST_TREATMENT_SCHEMA;
    if (type === 'timber_pest_inspection') return window.REPORT_SCHEMA;
    return null;
  }

  // ---------- The items ----------
  // Each: { id, words, fields }. `fields` are 'section.field'; an array in
  // the list is "any one of these" (a reticulation's fill points as a table,
  // or the paragraph an older certificate has). A field counts only where it
  // is on the form for this report (its showIf, the systems ticked, the
  // section shown), exactly as the form decides, so "where" is never a
  // question that is not there. An item with none of its fields on the form
  // does not apply. `custom(ctx)` decides one the fields cannot (the product
  // rows, the agreement); `when(ctx)` limits one to some reports.
  const DAMAGE = [['findings', 'liveTermitesFound'], ['findings', 'workingsFound'], ['findings', 'borersFound'], ['conducive', 'fungalDecayFound']];

  // When the inspection began: the job's start (ms), or null.
  const startedAt = (ctx) => {
    const t = ctx.job && ctx.job.inspectionStartedAt;
    return typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : null;
  };
  // Signed after the inspection began (v231 review R2-4, R3-5): by the
  // time the signature was drawn (agreementSignedAt, kept from v231 when it
  // is saved) against the job's start, or else by the dates (agreed on a
  // later day than the inspection).
  function signedLate(a, ctx) {
    const signed = typeof a.agreementSignedAt === 'number' ? a.agreementSignedAt : null;
    const start = startedAt(ctx);
    if (signed && start) return signed > start;
    const agreed = str(a.agreementAcceptedAt);
    const visit = str(ctx.values('clientDetails').inspectionDate);
    return /^\d{4}-\d{2}-\d{2}$/.test(agreed) && /^\d{4}-\d{2}-\d{2}$/.test(visit) && agreed > visit;
  }
  const AGREEMENT_LATE = 'It was signed after the inspection began, so it cannot count. This cannot be put right now.';
  const AGREEMENT_GONE = 'The inspection has begun, so an agreement signed now cannot count. This cannot be put right now.';

  const INSPECTION_ITEMS = [
    { id: 'agreement', words: 'A client agreement on what the inspection covers, signed before it began',
      fields: ['agreement.agreementStatus', 'agreement.agreementAcceptedBy', 'agreement.agreementAcceptedAt', 'agreement.agreementSignature'],
      custom: (ctx) => {
        const a = ctx.values('agreement');
        // Once the inspection has begun, signing now would be after it:
        // the item says so and opens nothing (R2-4).
        const begun = !!startedAt(ctx);
        if (a.agreementStatus === 'No client agreement') {
          return { done: false, missing: ['agreement.agreementStatus'], ...(begun ? { note: AGREEMENT_GONE, noGo: true } : {}) };
        }
        const missing = ['agreementAcceptedBy', 'agreementAcceptedAt', 'agreementSignature'].filter((f) => blank(a[f])).map((f) => `agreement.${f}`);
        if (missing.length) return { done: false, missing, ...(begun ? { note: AGREEMENT_GONE, noGo: true } : {}) };
        if (signedLate(a, ctx)) return { done: false, missing: ['agreement.agreementAcceptedAt'], note: AGREEMENT_LATE, noGo: true };
        return { done: true, missing: [] };
      } },
    // Which areas were inspected (R3-2). Only the walk-through records it:
    // a report with no finished walk area has nothing saying what was
    // inspected, so it stays missing (and no line prints). Nothing to tap:
    // the walk is done on the job, with the camera.
    { id: 'areas', words: 'Which areas were inspected', fields: [], always: true,
      custom: (ctx) => {
        const results = (ctx.values('walkthrough').results) || {};
        const any = Object.keys(results).some((k) => !!(results[k] && results[k].r));
        return any ? { done: true, missing: [] }
          : { done: false, missing: ['walkthrough.results'], note: 'Recorded by the walk-through. With no walk, the report does not say which areas were inspected.', noGo: true };
      } },
    { id: 'when', words: 'The date and time of the inspection', fields: ['clientDetails.inspectionDate', 'clientDetails.inspectionTime'] },
    { id: 'weather', words: 'The weather at the time', fields: ['clientDetails.weather'] },
    { id: 'address', words: 'The address of the property inspected', fields: ['clientDetails.propertyAddress'] },
    { id: 'special', words: 'What this special inspection was for, and what it left out',
      fields: ['clientDetails.specialInspectionPurpose', 'clientDetails.specialInspectionExclusions'] },
    { id: 'building', words: 'The building described: type, storeys, walls, floor and roof',
      fields: ['property.structureType', 'property.structureHeight', 'property.wallConstruction', 'property.floorType', 'property.roofConstruction'] },
    { id: 'obstructions', words: 'Whether anything blocked the view, and where',
      fields: ['access.hinderedObstructions', ['access.hinderedAreas', 'access.interiorObstructions', 'access.exteriorObstructions',
        'access.subfloorObstructions', 'access.roofVoidObstructions', 'access.otherHinderedDetails']] },
    { id: 'restricted', words: 'Areas that could not be reached, and how to get in next time',
      fields: ['access.restrictedAccess', 'access.restrictedAccessDetails'] },
    { id: 'highRisk', words: 'High-risk areas that should be opened up or reached, and where',
      fields: ['access.highRiskAreas', 'access.highRiskDetails'] },
    { id: 'invasive', words: 'Whether an invasive inspection is recommended', fields: ['access.invasiveRecommended'] },
    { id: 'cut', words: "Whether anything was cut or drilled, and the owner's permission if it was",
      fields: ['access.invasivePerformed', 'access.invasivePermission', 'access.invasivePermissionBy'] },
    { id: 'termites', words: 'Live termites: found or not, where, and the risk of more damage',
      fields: ['findings.liveTermitesFound', 'findings.liveTermitesAreas', 'findings.riskOfAssociatedDamage'] },
    { id: 'species', words: 'Live termites: the species, and whether samples were kept',
      fields: ['findings.termiteSpecies', 'findings.samplesCollected'] },
    { id: 'nest', words: 'A termite nest: found or not, and where', fields: ['findings.nestFound', 'findings.nestLocation'] },
    { id: 'workings', words: 'Termite workings or damage: found or not, where, and the risk of hidden damage',
      fields: ['findings.workingsFound', 'findings.workingsAreas', 'findings.workingsDamagePotential'] },
    // Borers and the safety hazard question are AS 4349.3's (a timber pest
    // report): AS 3660.2 is about subterranean termites (R3-3).
    { id: 'borers', words: 'Borers: found or not, and where', fields: ['findings.borersFound', 'findings.borerAreas'],
      when: (ctx) => ctx.doc.id === 'as4349' },
    { id: 'decay', words: 'Fungal decay: found or not, and where',
      fields: ['conducive.fungalDecayFound', ['conducive.fungalDecayAreas', 'conducive.fungalDecayLocation']] },
    // Asked once any timber pest damage is found, as Check and sign asks it
    // (finish-step.js hazardOwed).
    { id: 'hazard', words: 'Whether the damage found is a major safety hazard',
      fields: ['findings.majorSafetyHazard', 'findings.majorSafetyHazardDetails'],
      when: (ctx) => ctx.doc.id === 'as4349' && DAMAGE.some(([sec, f]) => ctx.values(sec)[f] === 'Yes') },
    { id: 'moisture', words: 'Water leaks and high moisture readings: found or not',
      fields: ['conducive.waterLeaksFound', 'conducive.highMoistureFound'] },
    { id: 'drainage', words: 'How well the site and the subfloor drain', fields: ['conducive.siteDrainage', 'conducive.subfloorDrainage'] },
    { id: 'ventilation', words: 'Subfloor ventilation', fields: ['conducive.ventilation'] },
    { id: 'bridging', words: 'Anything bridging the inspection zone', fields: ['conducive.bridgingFound'] },
    { id: 'gardenBeds', words: 'Garden beds, mulch or soil against the building', fields: ['conducive.gardenBedsAgainstWall'] },
    { id: 'timberInGround', words: 'Timber touching the ground near the building', fields: ['conducive.timberInGroundFound'] },
    { id: 'storedTimber', words: 'Timber or goods stored under or against the building', fields: ['conducive.storedTimberFound'] },
    { id: 'system', words: 'Any termite management system already in place, and how it stands',
      fields: ['findings.managementSystemStatus'] },
    { id: 'previous', words: 'Signs of an earlier termite treatment, and any durable notice',
      fields: ['findings.priorTreatmentEvidence', 'findings.durableNoticeFound'] },
    { id: 'susceptibility', words: 'How likely the property is to be attacked by termites', fields: ['findings.susceptibility'] },
    { id: 'interval', words: 'How often it should be inspected', fields: ['findings.reinspectionInterval'] },
    { id: 'inspector', words: "The inspector's name, licence and signature",
      fields: ['inspector.inspectorName', 'inspector.inspectorLicence', 'inspector.inspectorSignature'] },
  ];

  // The clauses the certificate schema cites beside each question
  // (termite-management-schemas.js): cl 5.9 (a)-(l) and 5.10 (e)-(g).
  const CERTIFICATE_ITEMS = [
    { id: 'property', words: "The property's address and the owner's name", fields: ['clientDetails.propertyAddress', 'clientDetails.clientName'] },
    { id: 'standard', words: 'Which part of AS 3660 it was installed to', fields: ['installation.standardApplied'] },
    { id: 'system', words: 'The system installed, and whether it is one system or several together',
      fields: ['installation.systemType', 'installation.singleOrIntegrated'] },
    { id: 'date', words: 'The date the installation was finished', fields: ['installation.installationDate'] },
    { id: 'areas', words: 'Where the system covers', fields: ['installation.areasTreated'] },
    { id: 'products', words: 'The products installed', fields: ['installation.productsUsed'] },
    { id: 'serviceLife', words: 'The service life on the product label', fields: ['installation.labelServiceLife'] },
    { id: 'quantities', words: 'The area treated (m²) and the length treated (m)',
      fields: ['installation.areaTreatedM2', 'installation.linearMetresTreated'] },
    { id: 'retic', words: 'Reticulation: the top refill pressure, and the mix each fill point needs',
      fields: ['installation.reticMaxPressure', ['installation.reticFillPointTable', 'installation.reticFillPoints']] },
    { id: 'physical', words: 'A physical barrier: its name and how it was put in', fields: ['installation.physicalSystemName'] },
    { id: 'underSlab', words: "Drilling under the whole slab: the builder's or engineer's advice", fields: ['installation.underSlabApproval'] },
    { id: 'limitations', words: 'What the system does not cover, and why',
      fields: ['installation.installationLimitations', 'installation.partialInstallation', 'installation.partialDetail'] },
    // v243: the builder's plan, marked up, is that diagram too.
    { id: 'diagram', words: 'A diagram showing where the system is', fields: [['systemDiagram.systemSketch', 'systemDiagram.builderPlan']] },
    { id: 'floor', words: 'The floor: slab or suspended, and the details that apply',
      fields: ['construction.floorConstruction', 'construction.slabType', 'construction.slabConformance', 'construction.subfloorClearance'] },
    { id: 'notice', words: 'A durable notice fixed, and where (or why not)',
      fields: ['durableNotice.noticeInstalled', 'durableNotice.noticeLocation', 'durableNotice.noticeOmittedReason'] },
    { id: 'reapply', words: 'Whether chemical will need putting on again, with what and how much',
      fields: ['durableNotice.reapplicationExpected', 'durableNotice.reapplicationProduct', 'durableNotice.reapplicationVolumes'] },
    { id: 'nextInspection', words: 'How often it must be inspected, and what each inspection covers',
      fields: ['warranty.reinspectionInterval', 'warranty.nextInspectionDue', 'warranty.futureInspectionScope'] },
    { id: 'maintenance', words: 'Advice on looking after the system', fields: ['warranty.maintenanceAdvice'] },
    { id: 'installer', words: "The installer's name, licence and signature",
      fields: ['inspector.inspectorName', 'inspector.inspectorLicence', 'inspector.inspectorSignature'] },
  ];

  // The product rows (chemicals.products) as the Regulation's record reads
  // them. A product is "diluted" when Scope's list knows it is a concentrate
  // (PestProducts.needsConcentrate), as the form's own row check decides.
  function productRows(ctx) {
    const rows = ctx.values('chemicals').products;
    return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  }
  const diluted = (row) => {
    const P = window.PestProducts;
    return !!(P && P.needsConcentrate && P.needsConcentrate(row.productName));
  };
  const PRODUCTS_KEY = 'chemicals.products';
  const rowsResult = (ok) => ({ done: ok, missing: ok ? [] : [PRODUCTS_KEY] });

  // An amount as { n, kind, base } ("60 mL" -> 60 mL; "1.5 L" -> 1500 mL;
  // "20 g"), or null. A rate's "per" side may have no number ("6 mL / L").
  function amountOf(text, bare) {
    const m = /(\d+(?:\.\d+)?)?\s*(mL|ml|L|l|litres?|liters?|g|kg)\b/.exec(str(text));
    if (!m || (!m[1] && !bare)) return null;
    const n = m[1] ? Number(m[1]) : 1;
    const u = m[2].toLowerCase();
    if (u === 'ml') return { kind: 'v', base: n };
    if (u.startsWith('l')) return { kind: 'v', base: n * 1000 };
    if (u === 'g') return { kind: 'm', base: n };
    return { kind: 'm', base: n * 1000 };
  }
  // A rate the amounts disagree with (v231 review R2-11: "60 mL / 5 L" on a
  // row of 60 mL in a 10 L mix). Only when all three read clearly; within
  // 15%, for rounding.
  function rateDisagrees(row) {
    const parts = str(row.dilutionRate).split(/\s*(?:\/|\bper\b)\s*/i);
    if (parts.length < 2) return false;
    const top = amountOf(parts[0]);
    const per = amountOf(parts[1], true);
    const conc = amountOf(row.concentrateUsed);
    const mix = amountOf(row.totalMixApplied);
    if (!top || !per || !conc || !mix || top.kind !== conc.kind || per.kind !== 'v' || mix.kind !== 'v' || !per.base || !mix.base) return false;
    const want = top.base / per.base;
    const got = conc.base / mix.base;
    return Math.abs(got - want) > 0.15 * want;
  }

  const PEST_ITEMS = [
    { id: 'when', words: 'The date, and the start and finish times',
      fields: ['clientDetails.inspectionDate', 'clientDetails.inspectionTime', 'clientDetails.applicationFinishTime'] },
    { id: 'address', words: 'The address where it was applied', fields: ['clientDetails.propertyAddress'] },
    { id: 'applicator', words: 'Who applied it, and their licence number', fields: ['inspector.inspectorName', 'inspector.inspectorLicence'] },
    // R3-1: the applicator's address: their own, or the business's, which
    // every record prints at the top.
    { id: 'applicatorAddress', words: "The applicator's address (theirs or the business's)", fields: ['inspector.inspectorAddress'],
      custom: (ctx) => {
        const own = !blank(ctx.values('inspector').inspectorAddress);
        const O = window.Org && typeof window.Org.get === 'function' ? window.Org.get() || {} : {};
        const biz = !blank(O.address) || !blank(O.businessAddress);
        return own || biz ? { done: true, missing: [] } : { done: false, missing: ['inspector.inspectorAddress'] };
      } },
    { id: 'equipment', words: 'The equipment used to apply it', fields: ['treatmentDetails.equipmentUsed'] },
    { id: 'products', words: 'Each product used, by name', fields: [PRODUCTS_KEY],
      custom: (ctx) => { const rows = productRows(ctx); return rowsResult(rows.length > 0 && rows.every((r) => !blank(r.productName))); } },
    { id: 'rate', words: 'The mix rate of each product that was diluted', fields: [PRODUCTS_KEY],
      when: (ctx) => productRows(ctx).some(diluted),
      custom: (ctx) => {
        const rows = productRows(ctx).filter(diluted);
        const ok = rows.every((r) => !blank(r.dilutionRate) || (!blank(r.concentrateUsed) && !blank(r.totalMixApplied)));
        if (!ok) return rowsResult(false);
        // A rate that does not match the amounts used is not a record of
        // the rate (R2-11): the label maximum filled in by itself, say.
        if (rows.some(rateDisagrees)) return { done: false, missing: [PRODUCTS_KEY], note: 'The mix rate does not match the concentrate and the mix amounts. Check the rate.' };
        return rowsResult(true);
      } },
    { id: 'amount', words: 'How much of each product was used', fields: [PRODUCTS_KEY],
      custom: (ctx) => { const rows = productRows(ctx); return rowsResult(rows.length > 0 && rows.every((r) => !blank(r.totalMixApplied) && (!diluted(r) || !blank(r.concentrateUsed)))); } },
    { id: 'area', words: 'Where each product was applied', fields: [PRODUCTS_KEY, 'treatmentDetails.areasTreated'],
      custom: (ctx) => {
        const rows = productRows(ctx);
        const rowsOk = rows.length > 0 && rows.every((r) => !blank(r.areaApplied));
        const missing = [];
        if (!rowsOk) missing.push(PRODUCTS_KEY);
        if (ctx.shown('treatmentDetails.areasTreated') && blank(ctx.values('treatmentDetails').areasTreated)) missing.push('treatmentDetails.areasTreated');
        return { done: !missing.length, missing };
      } },
    { id: 'wind', words: 'Wind speed and direction, if sprayed outdoors',
      fields: ['safety.appliedOutdoorsWithSpray', 'safety.windSpeed', 'safety.windDirection'] },
  ];

  function itemsFor(doc) {
    if (!doc) return [];
    if (doc.id === 'nsw_pesticides') return PEST_ITEMS;
    if (/_cert$/.test(doc.id)) return CERTIFICATE_ITEMS;
    return INSPECTION_ITEMS;
  }

  // ---------- Checking a report ----------
  // opts.filled: keys ('section.field') to count as answered, for what
  // signing puts on the report itself (the signature kept on the phone).
  function check(report, job, opts) {
    const doc = documentFor(report, job);
    const schema = (opts && opts.schema) || schemaFor(report, job);
    const U = window.ReportSchemaUtils;
    if (!doc || !schema || !U || !report) return null;
    const filled = new Set((opts && opts.filled) || []);
    const sections = report.sections || {};
    const shownSections = new Map(U.visibleSchema(schema, report).map((s) => [s.id, s]));
    const values = (sec) => sections[sec] || {};
    function shown(key) {
      const [sec, fid] = key.split('.');
      const section = shownSections.get(sec);
      const field = section && (section.fields || []).find((f) => f.id === fid);
      return !!field && U.isFieldVisible(field, values(sec));
    }
    function fieldOf(key) {
      const [sec, fid] = key.split('.');
      const section = shownSections.get(sec);
      return section && (section.fields || []).find((f) => f.id === fid);
    }
    function answered(key) {
      if (filled.has(key)) return true;
      const [sec, fid] = key.split('.');
      const v = values(sec)[fid];
      if (!blank(v)) return true;
      // A photo that could not be taken, with the reason, counts as given.
      const field = fieldOf(key);
      return !!field && field.type === 'photos' && !!U.noPhotoReason && !!U.noPhotoReason(field, values(sec));
    }
    const ctx = { values, shown, answered, job: job || null, doc };
    const items = [];
    for (const def of itemsFor(doc)) {
      if (def.when && !def.when(ctx)) continue;
      // The fields of this item on the form for this report.
      const groups = def.fields.map((f) => (Array.isArray(f) ? f : [f]).filter(shown)).filter((g) => g.length);
      if (!def.always) {
        if (!groups.length && !def.custom) continue;
        if (!groups.length && def.custom && !def.fields.flat().some(shown)) continue;
      }
      let done;
      let missing;
      let note = '';
      let noGo = false;
      if (def.custom) {
        const r = def.custom(ctx);
        missing = r.missing.filter((k) => !filled.has(k));
        done = r.done || !missing.length;
        if (!done) { note = r.note || ''; noGo = !!r.noGo; }
      } else {
        missing = groups.filter((g) => !g.some(answered)).map((g) => g[0]);
        done = !missing.length;
      }
      const at = missing[0] || (groups[0] && groups[0][0]) || def.fields.flat()[0] || '.';
      const [sectionId, fieldId] = at.split('.');
      const item = { id: def.id, words: def.words, done, missingKeys: done ? [] : missing, where: { sectionId, fieldId } };
      if (note) item.note = note;
      if (noGo) item.noGo = true;
      items.push(item);
    }
    const left = items.filter((i) => !i.done);
    // The line for this report: the NSW Regulation's only for a property
    // in NSW (R3-6).
    let line = doc.line;
    let named = doc;
    let noLine = '';
    if (doc.id === 'nsw_pesticides' && line) {
      const address = str((sections.clientDetails || {}).propertyAddress) || str(job && job.address);
      if (!inNsw(address)) { line = ''; noLine = 'The property is not shown as in NSW, so the report will not name the NSW Regulation.'; }
      // v256: known to be in another state (its address, else the business's):
      // the same list, not called the NSW Regulation's.
      const A = window.Availability;
      const state = (A && A.stateFromAddress && A.stateFromAddress(address)) || (window.Org && window.Org.state ? window.Org.state() : 'NSW');
      if (!line && state !== 'NSW') {
        named = { ...doc, guide: true, cite: 'pesticide record', citeThe: 'the main details of a pesticide record (your state may ask for more)', what: 'this treatment', doneWords: 'The main details of a pesticide record are recorded.' };
      }
    } else if (!line && doc.id === 'as3660_1_cert') {
      noLine = 'Scope\'s list follows AS 3660.2. Until it is checked against AS 3660.1, the report does not name a Standard.';
    }
    return { doc: named, items, total: items.length, missingCount: left.length, line, noLine, complete: items.length > 0 && !left.length && !!line };
  }

  // What to list, apart from the items already marked "Needed" where it is
  // shown (Check and sign, or the questions left): an item is listed unless
  // everything it is missing is already needed there. `needed` holds keys.
  // An item with a note (it cannot be put right, or why it does not count)
  // is always listed, so the note is seen.
  function split(result, needed) {
    const have = needed instanceof Set ? needed : new Set(needed || []);
    const listed = [];
    let elsewhere = 0;
    for (const item of (result && result.items) || []) {
      if (item.done) continue;
      if (!item.note && item.missingKeys.length && item.missingKeys.every((k) => have.has(k))) elsewhere++;
      else listed.push(item);
    }
    return { listed, elsewhere };
  }

  // What is kept on the report at signing. Only the words, never a rule:
  // the printout reads `line` and nothing else.
  function stamp(result, at) {
    if (!result) return null;
    return {
      v: 1,
      doc: result.doc.id,
      cite: result.doc.cite,
      complete: !!result.complete,
      total: result.total,
      missing: result.items.filter((i) => !i.done).map((i) => ({ id: i.id, words: i.words })),
      line: result.complete ? (result.line != null ? result.line : result.doc.line) : '',
      at: typeof at === 'number' ? at : Date.now(),
    };
  }

  // After an amendment to a signed report (v231 review R3-4): the kept
  // check, made no longer complete when the change opened a gap in the
  // section changed. Never made complete: a stamp is only ever taken down.
  // Returns the new stamp, or null when nothing changes.
  function afterAmendment(kept, result, sectionId, at) {
    if (!kept || kept.complete !== true || !result) return null;
    const opened = result.items.filter((i) => !i.done && i.missingKeys.some((k) => k.split('.')[0] === sectionId));
    if (!opened.length) return null;
    return {
      ...kept,
      complete: false,
      line: '',
      missing: opened.map((i) => ({ id: i.id, words: i.words })),
      amendedAt: typeof at === 'number' ? at : Date.now(),
    };
  }

  // The line a signed report prints: only what was kept when it was signed,
  // and only when everything was recorded then.
  function printedLine(report) {
    const sc = report && report.finalizedAt && report.sections && report.sections.standardCheck;
    if (!sc || sc.complete !== true || typeof sc.line !== 'string') return '';
    return sc.line.trim();
  }

  // Signed in the last WINDOW_DAYS with items missing, newest first, for the
  // owner to follow up. Only reports signed from v231 (they carry a stamp).
  const WINDOW_DAYS = 30;
  function signedWithGaps(reports, now, days) {
    const t = typeof now === 'number' ? now : Date.now();
    const from = t - (days || WINDOW_DAYS) * 86400000;
    return (reports || []).filter((r) => {
      const sc = r && r.finalizedAt && r.sections && r.sections.standardCheck;
      return !!sc && sc.complete === false && Array.isArray(sc.missing) && sc.missing.length > 0
        && r.finalizedAt >= from && r.finalizedAt <= t + 60000;
    }).sort((a, b) => b.finalizedAt - a.finalizedAt);
  }

  window.StandardCheck = { DOCS, documentFor, itemsFor, check, split, stamp, afterAmendment, printedLine, signedWithGaps, inNsw, WINDOW_DAYS };
})();
