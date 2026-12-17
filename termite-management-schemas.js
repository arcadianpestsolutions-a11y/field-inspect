// The termite management lifecycle — the three documents that follow an
// inspection when termites are found or a barrier is installed.
//
// WHY THESE EXIST
// The app has always had one termite report, which conflated two different
// standards and covered only the inspection. The real-world record shows
// the inspection is less than half the termite work:
//
//   Termite Inspection Report (AS 3660.2)          116 submissions
//   Timber Pest Inspection (AS 4349.3)             112
//   Termite Management Plan Service Record (TM 3)  104   <- no equivalent
//   Termite Management Action Plan (TM 1)           72   <- no equivalent
//   Certificate of Installation (TM 5 / TM 4)       39   <- no equivalent
//
// 215 of those had nowhere to go. They are also the consequential ones: an
// action plan is a quote the client accepts, a certificate is a legal record
// a conveyancer will ask for years later, and a service record is what keeps
// a warranty alive.
//
// The three form one chain: propose the works (TM 1), certify them once
// installed (TM 4/TM 5), then service the system periodically (TM 3).

(() => {
  'use strict';

  // Sections shared with the inspection reports keep their ids on purpose —
  // report.js keys several behaviours off literal ids (inspector defaults,
  // the finalize gate's acknowledgement exemption, seeding from the job), and
  // matching them inherits all of that instead of needing a parallel branch.
  function clientSection(number, title, subtitle) {
    return {
      id: 'clientDetails', number, title, subtitle, icon: '👤', color: '#7c3f00',
      fields: [
        { id: 'clientName', label: 'Client Name', type: 'text', required: true },
        { id: 'clientPhone', label: 'Client Phone', type: 'text', required: true },
        { id: 'clientEmail', label: 'Client Email', type: 'text' },
        { id: 'propertyAddress', label: 'Property Address', type: 'text', required: true },
        { id: 'inspectionDate', label: 'Date', type: 'date', required: true },
      ],
    };
  }

  function inspectorSection(number) {
    return {
      id: 'inspector', number, title: 'Technician Details',
      subtitle: 'Who carried out this work.',
      icon: '🧑‍🔧', color: '#334155',
      fields: [
        { id: 'inspectorName', label: 'Technician Name', type: 'text', required: true },
        { id: 'inspectorLicence', label: 'Pest Management Licence Number', type: 'text', required: true },
        { id: 'inspectorPhone', label: 'Technician Phone', type: 'text' },
        { id: 'signedOnBehalfOf', label: 'Signed on behalf of', type: 'static', orgField: 'signedOnBehalfOf' },
        { id: 'inspectorSignature', label: 'Technician Signature', type: 'signature', required: true, askWith: ['inspectorName', 'inspectorLicence'] },
        { id: 'signatureDate', label: 'Date', type: 'date' },
      ],
    };
  }

  // ---------- TM 1 — Termite Management Action Plan (AS 3660.2-2017) ----------
  // What is proposed, why, and what the client is agreeing to. This is the
  // document that turns a finding into work, so the money and the warranty
  // terms have to be on it and unambiguous.
  const TERMITE_ACTION_PLAN_SCHEMA = [
    clientSection(1, 'Client & Property', 'Who this plan is for and where the works will be carried out.'),
    {
      id: 'basis', number: 2, title: 'Basis for This Plan',
      subtitle: 'The inspection that led here — a management plan should never appear out of nowhere.',
      icon: '🔍', color: '#b45309',
      fields: [
        { id: 'inspectionReference', label: 'Inspection report this follows from (date / reference)', type: 'text', required: true },
        {
          id: 'findingsSummary', label: 'What was found', type: 'textarea', required: true,
          aiFillable: true,
        },
        {
          id: 'termiteActivity', label: 'Live activity present at inspection?', type: 'yesno',
          required: true, aiFillable: true,
        },
        // Which termite it is decides what will work. Coptotermes,
        // Schedorhinotermes and Nasutitermes do not respond the same way to
        // the same system, so a plan that names a method without naming the
        // species cannot show why that method was the right one. Carried
        // here rather than left back in the inspection because this is the
        // document the client and any later assessor actually reads.
        {
          id: 'termiteSpecies', label: 'Termite species (genus/species, or "not determinable")',
          type: 'text', required: true, aiFillable: true,
          quickPicks: ['Coptotermes', 'Schedorhinotermes', 'Nasutitermes', 'Heterotermes', 'Not determinable'],
          showIf: { field: 'termiteActivity', equals: 'Yes' },
        },
        // v9, AS 3660.2 cl 5.2.1 and 5.5.1: where termites are active, killing
        // the colony comes FIRST, before a treated zone or any other risk
        // reduction. A plan that goes straight to a barrier while termites are
        // working inside the building has the order wrong.
        {
          id: 'colonyControl', since: 10, label: 'Colony control — first step while termites are active (AS 3660.2 cl 5.5.1)',
          type: 'select', required: true, aiFillable: true,
          options: ['Termiticidal dust into active workings', 'Liquid / foamed termiticide into galleries',
            'Baiting to colony elimination', 'Physical removal / destruction of the nest', 'Combination — see notes'],
          showIf: { field: 'termiteActivity', equals: 'Yes' },
        },
        {
          id: 'colonyControlNotes', since: 10, label: 'Colony control: where, how, and the follow-up check (dust/foam: leave undisturbed for the label period, then re-check)',
          type: 'textarea', aiFillable: true,
          showIf: { field: 'termiteActivity', equals: 'Yes' },
        },
        {
          id: 'riskLevel', label: 'Risk of further attack', type: 'select', required: true,
          options: ['LOW', 'MODERATE', 'HIGH'], aiFillable: true,
        },
        // v218 (30-user test): no starting answer. It decides the Standard
        // the plan and its terms are written to, so it is asked (one tap).
        {
          id: 'standardApplied', label: 'Part of AS 3660 this plan is written under',
          formerDefault: { value: 'AS 3660.2 — in and around existing buildings', before: 14 },
          type: 'select', required: true,
          options: ['AS 3660.2 — in and around existing buildings', 'AS 3660.1 — new building work'],
        },
      ],
    },
    // v9, AS 3660.2 cl 4.3.4. A required heading of the plan, and the one
    // that was missing entirely: what this termite can do, what happens if
    // nothing is done, and every risk the works themselves carry — including
    // the chemical and anything else it could reach.
    {
      id: 'riskAssessment', since: 10, number: 3, title: 'Risk Assessment',
      subtitle: 'What this termite can do, what happens if nothing is done, and the risks of the works themselves.',
      icon: '⚖️', color: '#9a3412',
      fields: [
        {
          id: 'termiteCapability', label: 'Known capabilities of this termite (how it attacks, how fast, how hard it is to control)',
          type: 'textarea', required: true, aiFillable: true,
        },
        {
          id: 'consequencesOfInaction', label: 'Likely consequences of doing nothing',
          type: 'textarea', required: true, aiFillable: true,
        },
        {
          id: 'treatmentRisks', label: 'Risks of the proposed works (chemical, occupants, pets, drains and waterways, slab or membrane damage from drilling)',
          type: 'textarea', required: true, aiFillable: true,
        },
        // Cl 5.4.4: management actions shall not remove predatory native ants,
        // birds and lizards. Cl 5.5.2.2: no chemical where it could reach a drain.
        {
          id: 'offTargetRisk', label: 'Risk to off-target organisms (predatory ants, birds, lizards, fish, bees) and how it is managed',
          type: 'textarea', required: true, aiFillable: true,
        },
      ],
    },
    {
      id: 'proposedWorks', number: 4, title: 'Proposed Management',
      subtitle: 'The method, its extent, and anything that cannot be treated.',
      icon: '🛠️', color: '#0369a1',
      fields: [
        {
          id: 'managementMethod', label: 'Management method proposed', type: 'multiselect', required: true,
          options: ['Chemical soil treated zone (AS 3660.2)', 'Reticulation system', 'Termite baiting system',
            'Physical barrier', 'Dusting / foaming of active workings', 'Removal of conducive conditions'],
        },
        {
          id: 'treatmentExtent', label: 'Extent of treatment', type: 'select', required: true,
          options: ['Complete perimeter', 'Partial — see limitations below', 'Localised / spot treatment only'],
        },
        {
          id: 'areasToTreat', label: 'Areas to be treated', type: 'multiselect', required: true,
          options: ['External perimeter', 'Internal perimeter', 'Subfloor', 'Slab penetrations', 'Garage',
            'Patio / paving', 'Retaining walls', 'Fencing', 'Trees / stumps', 'Bait station ring'],
        },
        {
          id: 'drillingRequired', label: 'Will drilling of hard surfaces be required?', type: 'yesno', required: true,
        },
        {
          id: 'drillingDetail', label: 'What will be drilled, and how it will be made good',
          type: 'textarea', required: true, showIf: { field: 'drillingRequired', equals: 'Yes' },
        },
        {
          id: 'untreatableAreas',
          label: 'Areas that cannot be treated, and why',
          type: 'textarea',
          // A management plan that quietly omits what it cannot cover is the
          // one that gets argued about later. This is the field that protects
          // the technician, so it is required rather than optional.
          required: true,
        },
        // v207 (Formitize comparison, group C): `proposed` rows ask only for
        // the product and an optional note. The concentrate used and the mix
        // applied are not known for work that has not been done.
        // v228 (VET-12, the rest of it): termite baits are offered only once
        // "Termite baiting system" is ticked above, so a mis-tap cannot put a
        // bait on a chemical plan. A bait already on a plan still shows.
        {
          id: 'productsProposed', label: 'Products proposed', type: 'productList', required: true, proposed: true, termiteProducts: true,
          baitsOnlyWith: { field: 'managementMethod', anyOf: ['Termite baiting system'] },
        },
        { id: 'estimatedDuration', label: 'Estimated time on site', type: 'text', required: true, quickPicks: ['Half a day', '1 day', '2 days'] },
        // v9, AS 3660.2 cl 4.3.5: the plan SHALL give the expected time on
        // site, the number of visits, and any works or changes required
        // before termite management can begin (commonly clearing debris and
        // obstructions). Time on site was optional; the other two were absent.
        { id: 'numberOfVisits', since: 10, label: 'Number of visits expected', type: 'text', required: true, quickPicks: ['1', '2', '3'] },
        {
          id: 'preWorksRequired', since: 10, label: 'Works or changes needed before termite management can begin (clear debris, remove obstructions, fix leaks)',
          type: 'textarea', required: true, aiFillable: true,
        },
        // AS 3660 expects the client to be told what else was possible, not
        // just what is being sold to them. It is also the technician's best
        // protection when someone asks later why baiting was not used.
        {
          id: 'optionsConsidered', label: 'Other management options considered, and why this one was chosen',
          type: 'textarea', required: true,
        },
        // Distinct from untreatableAreas above, which is about places. This
        // is about the system itself: what it does not do even where it is
        // installed correctly. A treated zone deters concealed entry, it does
        // not stop termites crossing an exposed surface in the open; baiting
        // depends on foraging termites finding the stations. Neither is a
        // guarantee against future attack, and saying so here is what stops
        // the plan being read as one.
        {
          id: 'systemLimitations', label: 'Limitations of the proposed system (what it does not protect against)',
          type: 'textarea', required: true,
        },
        // Not the same thing as the commercial warranty in the next section,
        // and conflating the two is a real compliance error: the expected
        // service life of a treated zone is a property of the chemical and
        // the soil it goes into, not of what the business chooses to
        // guarantee. Both belong in the document, separately.
        {
          id: 'expectedServiceLife', label: 'Expected service life of the treated zone / system',
          type: 'select',
          options: ['Not applicable — no treated zone proposed', 'Up to 3 years', 'Up to 5 years',
            'Up to 8 years', 'Up to 10 years', 'Per product label — stated in the attached label'],
          required: true,
        },
        // Chemical goes into someone's home. Who has to be out, for how
        // long, and what has to be covered or moved is part of the proposal,
        // not a conversation on the day.
        {
          id: 'occupantRequirements', label: 'What the occupants must do on the day (vacating, pets, fish tanks, covering food)',
          type: 'textarea', required: true,
        },
        // AS 3660 requires a durable notice recording what was installed to
        // be fixed at the property. Promising it in the plan is what makes it
        // happen; the Certificate of Installation then records where it went.
        {
          id: 'durableNoticeCommitted', label: 'A durable notice will be installed on completion',
          // v226 (OFF-7): no starting "Yes". It printed as the business's
          // promise when nobody had said so; now it is asked. A plan signed
          // before set 15 keeps its "Yes".
          type: 'yesno', required: true, formerDefault: { value: 'Yes', before: 15 },
        },
      ],
    },
    // v9, AS 3660.2 cl 4.3.6: the plan SHALL conclude with the expected
    // outcome, the ongoing risk-management requirements, the expected
    // duration of works, and how success or failure will be judged.
    {
      id: 'outcome', since: 10, number: 5, title: 'Anticipated Outcome',
      subtitle: 'What the client should expect, for how long, and how you will both know it worked.',
      icon: '🎯', color: '#0f766e',
      fields: [
        { id: 'expectedOutcome', label: 'Expected outcome', type: 'textarea', required: true, aiFillable: true },
        {
          id: 'programDuration', label: 'Expected duration of the works program (e.g. baiting typically several months)',
          type: 'text', required: true, quickPicks: ['1 day', '1 week', '1 to 3 months', '3 to 6 months'],
        },
        {
          id: 'successCriteria', label: 'How success or failure will be measured (e.g. no activity at the follow-up inspection; colony collapse observed in stations)',
          type: 'textarea', required: true,
        },
        {
          id: 'ongoingRiskManagement', label: 'Ongoing risk-management requirements after the works',
          type: 'textarea', required: true, aiFillable: true,
        },
      ],
    },
    // v214 (Formitize comparison, question set 13): who does what, and the
    // price of each part, with the client's yes or no to each line
    // (plan-options.js). Nothing here is required: a plan with no options
    // keeps its typed quoted amount, as before. The tick lists are proposals
    // in Scope's own words, never findings. `hiddenOnOlder`: a plan signed
    // before set 13 never had this page, so it is not shown (or printed) on
    // one, and that plan reads exactly as it was signed.
    {
      id: 'actions', since: 13, hiddenOnOlder: true, number: 6, title: 'Options and Prices',
      subtitle: 'What the owner needs to do, what we will do, and the price of each part. The client says yes or no to each line.',
      icon: '💲', color: '#1d4ed8',
      fields: [
        {
          id: 'ownerActions', since: 13, label: 'What the owner needs to do', type: 'multiselect',
          options: (window.PlanOptions && window.PlanOptions.OWNER_ACTIONS) || [], printAsList: true,
        },
        {
          id: 'ourActions', since: 13, label: 'What we will do', type: 'multiselect',
          options: (window.PlanOptions && window.PlanOptions.OUR_ACTIONS) || [], printAsList: true,
          help: 'Tick what you will do. Each ticked item can be given a price below.',
        },
        { id: 'priceOptions', since: 13, label: 'Options and prices', type: 'priceOptions' },
      ],
    },
    {
      id: 'warranty', number: 7, title: 'Warranty & Ongoing Requirements',
      // "What we guarantee" is a commercial promise and is not the same as
      // how long the chemical is expected to last, which is recorded up in
      // Proposed Management. A client reading a 12-month warranty against an
      // 8-year treated zone should be seeing two different facts, not one
      // contradictory one.
      subtitle: 'What is guaranteed, for how long, and what the client must do to keep it. '
        + 'Separate from the expected service life of the system itself.',
      icon: '📜', color: '#166534',
      fields: [
        // v218 (30-user test): no starting answer. Whether a warranty is
        // offered is the business's promise on this job, so it is asked (or
        // taken from the inspection the plan follows, report.js). A plan
        // started before set 14 holds the old starting Yes (formerDefault).
        { id: 'warrantyOffered', label: 'Warranty offered?', type: 'yesno', required: true, formerDefault: { value: 'Yes', before: 14 } },
        {
          id: 'warrantyPeriod', label: 'Warranty period', type: 'select',
          options: ['12 months', '2 years', '3 years', '5 years', '8 years'],
          required: true, showIf: { field: 'warrantyOffered', equals: 'Yes' },
        },
        // v218 (B12): the inspection's own conditions are offered too (added
        // at the end; nothing renamed), so every condition chosen on the
        // inspection carries across to the plan.
        {
          id: 'warrantyConditions', label: 'Conditions the client must meet',
          type: 'multiselect', required: true, showIf: { field: 'warrantyOffered', equals: 'Yes' },
          options: ['Annual inspection by us',
            'Six-monthly inspection where risk is high',
            'Treated zone must not be disturbed or breached',
            'Conducive conditions listed in the report to be rectified',
            'Notify us immediately of any suspected activity',
            'Annual inspection by a licensed technician',
            'Keep stations clear of mulch and debris',
            'Repair identified moisture problems',
            'Remove timber in contact with soil',
            'Notify us of any building works near the treated zone'],
        },
        // v218 (B12, B15): no starting answer. It is asked, or taken from the
        // inspection's "First inspection after the works" (report.js), so the
        // two documents cannot disagree without anyone choosing it. 1 and 9
        // months as well.
        {
          id: 'reinspectionInterval', label: 'Required inspection interval', type: 'select', required: true,
          formerDefault: { value: '12 months', before: 14 },
          options: ['1 month', '3 months', '6 months', '9 months', '12 months'],
        },
        // v214: `quoteFromOptions`: with lines under Options and Prices this
        // is worked out from them and shown read-only (plan-options.js); with
        // none it is typed, as before. Kept here either way, where the client
        // page's online acceptance reads it (_shared/acceptance.js).
        { id: 'quotedAmount', label: 'Quoted amount (inc GST)', type: 'text', required: true, quoteFromOptions: true },
        { id: 'quoteValidUntil', label: 'Quote valid until', type: 'date', future: true },
      ],
    },
    {
      id: 'terms', number: 8, title: 'Terms & Conditions',
      subtitle: 'Terms applying to the proposed works.', icon: '📖', color: '#475569', fixed: true, fields: [],
    },
    inspectorSection(9),
    {
      id: 'acknowledgement', number: 10, title: 'Client Acceptance',
      subtitle: 'The client accepts the proposed management plan and its cost.',
      icon: '✅', color: '#166534',
      fields: [
        { id: 'clientAckName', label: 'Accepted by (name)', type: 'text', required: true },
        { id: 'clientSignature', label: 'Client Signature', type: 'signature', required: true },
        { id: 'clientAckDate', label: 'Date accepted', type: 'date', required: true },
      ],
    },
  ];

  // ---------- v212: the system installed decides the questions ----------
  // Formitize comparison ("System type decides which sections show"). Until
  // v212 only the reticulation lines followed the System installed ticks, so
  // a bait install still answered the chemical treated zone's questions
  // (label service life, linear metres, drains, reapplication). Each question
  // below that belongs to some systems only says which (`systems`), and
  // report-schema.js shows it when one of those is ticked: the union for an
  // integrated system, and everything, as before, until the question is
  // answered or when a system is typed in that is not one of these six.
  // Questions with no `systems` are for every system. A certificate signed
  // before question set 12 keeps its questions as they were (`since`).
  //
  // Why each one is where it is, in the code's own clause references:
  //   chemical (soil treated zone, reticulation): cl 5.9 (a)(i) service life
  //     on the label, area in m², linear metres; cl 5.5.2.2 drains and
  //     under-slab drilling; cl 5.10 (e)-(g) reapplication on the notice.
  //   reticulation: cl 5.9 (a)(i) maximum pressure and the volume per fill
  //     point (the fill point table).
  //   physical (sheet, granular, collars): cl 5.9 (a)(ii) its name and how it
  //     was installed.
  //   baiting: the station counts, which start the station register.
  //   every system: the slab and subfloor details (cl 5.9 (i)-(l)), the
  //     diagram (d), single or integrated (c), limitations (f), the notice.
  const SYS_CHEMICAL = 'Chemical soil treated zone';
  const SYS_RETIC = 'Reticulation system';
  const SYS_BAIT = 'Termite baiting system';
  const SYS_SHEET = 'Physical barrier — sheet';
  const SYS_GRANULAR = 'Physical barrier — granular';
  const SYS_COLLAR = 'Collar / penetration seal';
  const ALL_SYSTEMS = [SYS_CHEMICAL, SYS_RETIC, SYS_BAIT, SYS_SHEET, SYS_GRANULAR, SYS_COLLAR];
  const forSystems = (...names) => ({ section: 'installation', field: 'systemType', anyOf: names, known: ALL_SYSTEMS, since: 12 });
  const CHEMICAL_ONLY = () => forSystems(SYS_CHEMICAL, SYS_RETIC);
  const NOT_BAITING = () => forSystems(SYS_CHEMICAL, SYS_RETIC, SYS_SHEET, SYS_GRANULAR, SYS_COLLAR);

  // ---------- TM 4 / TM 5 — Certificate of Installation ----------
  // Issued once a termite management system is in. This is the document a
  // conveyancer or a builder's certifier asks for years later, so it records
  // exactly what went in, where, and what keeps it valid.
  const TERMITE_CERTIFICATE_SCHEMA = [
    clientSection(1, 'Property & Owner', 'The property the system protects, and who owns it.'),
    {
      id: 'installation', number: 2, title: 'System Installed',
      subtitle: 'What was installed, under which standard.',
      icon: '🧱', color: '#0369a1',
      fields: [
        {
          id: 'standardApplied', label: 'Standard applied', type: 'select', required: true,
          options: ['AS 3660.1-2014 — new construction', 'AS 3660.2-2017 — existing structure'],
        },
        {
          id: 'systemType', label: 'System installed', type: 'multiselect', required: true,
          options: ALL_SYSTEMS,
          // v212: said on screen only (the label is what prints).
          help: 'The questions below change with what you tick here.',
        },
        { id: 'installationDate', label: 'Date installation completed', type: 'date', required: true },
        {
          id: 'areasTreated', label: 'Areas covered by the system', type: 'multiselect', required: true,
          options: ['External perimeter', 'Internal perimeter', 'Subfloor', 'Slab penetrations',
            'Garage', 'Patio / paving', 'Construction joints', 'Full under-slab'],
        },
        // v9, AS 3660.2 cl 5.9 (c): whether one system or an integrated
        // combination was applied.
        {
          id: 'singleOrIntegrated', since: 10, label: 'Single system or integrated system?', type: 'select', required: true,
          options: ['Single system', 'Integrated system (more than one component)'],
        },
        { id: 'productsUsed', label: 'Products installed', type: 'productList', required: true, termiteProducts: true },
        // v9, cl 5.9 (a)(i) and 5.10 (c): the service life on the product
        // label, the area treated in m² and the perimeter / linear runs in m.
        // The product rows record dilution and total volume; these are the
        // quantities the certificate must show about the zone as a whole.
        {
          id: 'labelServiceLife', since: 10, label: 'Service life stated on the product label (e.g. "up to 8 years")',
          type: 'text', required: true, quickPicks: ['Up to 3 years', 'Up to 5 years', 'Up to 8 years', 'Up to 10 years'],
          systems: CHEMICAL_ONLY(),
        },
        { id: 'areaTreatedM2', since: 10, label: 'Area of chemical application (m²) and where', type: 'text', systems: CHEMICAL_ONLY() },
        {
          id: 'linearMetresTreated', since: 10, label: 'Perimeter / linear treatment (m) — internal and external, and where',
          type: 'text', required: true, systems: CHEMICAL_ONLY(),
        },
        // Cl 5.9 (a)(i): for reticulation, the maximum replenishing pressure
        // SHALL be shown prominently, with the termiticide volume per fill point.
        {
          id: 'reticMaxPressure', since: 10, label: 'Reticulation: maximum pressure for replenishing (per the manufacturer)',
          type: 'text', required: true, showIf: { field: 'systemType', includes: 'Reticulation system' },
        },
        // v212: the paragraph gave way to the fill point table below on new
        // certificates (`retiredIn`). A certificate that has it written keeps
        // showing and printing it, as signed; a new one is not asked it.
        {
          id: 'reticFillPoints', since: 10, label: 'Reticulation: volume of termiticide required at each fill point',
          type: 'textarea', required: true, showIf: { field: 'systemType', includes: 'Reticulation system' },
          retiredIn: 12,
        },
        // v212 (Formitize comparison): one row per fill point, with where it
        // is, its pipe length and the litres of mix it needs, and the totals
        // worked out. These rows are what the next refill record starts from
        // (descriptions only). Not needed where the paragraph above was
        // written (a certificate started before the table).
        {
          id: 'reticFillPointTable', since: 12, label: 'Reticulation: fill points (where each is, pipe length and litres of mix it needs)',
          type: 'fillPointList', mode: 'certificate', required: true, requiredUnless: 'reticFillPoints',
          showIf: { field: 'systemType', includes: 'Reticulation system' },
        },
        // Cl 5.9 (a)(ii): for a physical system, its name and how it was installed.
        // v212: asked for the physical systems only, so now required for them.
        // v212 review: required when a physical system is TICKED
        // (requiredWhenTicked), not when a system typed under "Add other"
        // shows it, and not on a certificate signed before set 12, which did
        // not require it (every old signed certificate showed it unfinished).
        {
          id: 'physicalSystemName', since: 10, label: 'Physical system: name and method of installation (physical barriers only)',
          type: 'textarea', systems: forSystems(SYS_SHEET, SYS_GRANULAR, SYS_COLLAR),
          requiredWhenTicked: { field: 'systemType', anyOf: [SYS_SHEET, SYS_GRANULAR, SYS_COLLAR] },
        },
        // v212 (Formitize comparison): how many bait stations went in, of each
        // kind, with the total worked out. Signing the certificate starts the
        // property's station register from these (numbers and kinds only, no
        // results), unless the property already has stations.
        // v212 review: required when the baiting system is ticked, the same way.
        {
          id: 'baitStationCounts', since: 12, label: 'Bait stations installed',
          type: 'baitStationCounts', systems: forSystems(SYS_BAIT),
          requiredWhenTicked: { field: 'systemType', anyOf: [SYS_BAIT] },
        },
        // Cl 5.5.2.2 (b)(iii): drilling to treat under the entire slab only
        // with a builder's or engineer's approval, and that advice goes in the
        // documentation given to the client.
        {
          id: 'underSlabApproval', since: 10, label: 'Builder / engineer harm-minimisation advice for under-slab drilling (who, date, what they approved)',
          type: 'textarea', required: true, showIf: { field: 'areasTreated', includes: 'Full under-slab' },
          systems: CHEMICAL_ONLY(),
        },
        // Cl 5.5.2.2: no chemical where there is a risk of it entering a drain,
        // or before weather that could wash it in.
        {
          id: 'drainRiskChecked', since: 10, label: 'Chemical kept clear of drains (rubble / agricultural drains) and no rain expected to wash it in',
          type: 'yesno', required: true, systems: CHEMICAL_ONLY(),
        },
        {
          id: 'installationPhotos', label: 'Photos of the installed system', type: 'photos',
          required: true, triggersAiFill: true,
        },
        // v212 review: "left untreated" is the treated zone's and a barrier's
        // question; a bait install alone has no perimeter to treat. Where its
        // stations went is the counts and the diagram; anything it could not
        // cover is under the limitations below.
        // v218 (30-user test, B14): no starting answer. A certificate said no
        // part of the perimeter was left untreated though the client had
        // declined drilling, because "No" was assumed and never asked.
        {
          id: 'partialInstallation', label: 'Any part of the perimeter left untreated?', type: 'yesno',
          formerDefault: { value: 'No', before: 14 },
          required: true, systems: NOT_BAITING(),
        },
        {
          id: 'partialDetail', label: 'Which parts, and why', type: 'textarea', required: true,
          showIf: { field: 'partialInstallation', equals: 'Yes' }, systems: NOT_BAITING(),
        },
        // v9, cl 5.9 (f) and 5.2.2.2: limitations caused by the building's
        // design or construction, or by what the client asked for, and the
        // increased inspection frequency recommended because of them.
        {
          id: 'installationLimitations', since: 10,
          label: 'Limitations of the installation or of inspecting / maintaining it (building design, construction, client requirements) — or "None"',
          type: 'textarea', required: true,
        },
      ],
    },
    // v9, cl 5.9 (d): a diagram showing where the system components are.
    // Required — it is how anyone finds the treated zone years later.
    {
      id: 'systemDiagram', since: 10, number: 3, title: 'System Diagram',
      subtitle: 'Mark where the system components are — treated zone, drill lines, stations, reticulation fill points.',
      icon: '🗺️', color: '#0d9488',
      fields: [
        // v243 (plan-markup.js), question set 16: on a new build, the
        // builder's plan with the barrier marked on it. The plan as added is
        // kept unchanged; the marked-up copy is what prints. A certificate
        // signed before set 16 never had it (`since`), so it is not shown or
        // printed there.
        // v243 review (R3-7): first on the page, above the sketch pad, so a
        // technician on a new build sees it before starting to draw.
        {
          id: 'builderPlan', since: 16, label: 'Builder\'s plan, marked up', type: 'planMarkup', dataField: 'builderPlanData',
          help: 'New build? Add the builder\'s plan (a PDF, or a photo of the paper plan) and mark where the barrier is. It counts as the diagram, so the drawing below is then not needed.',
        },
        { id: 'builderPlanData', since: 16, label: 'Builder\'s plan marks', type: 'sketchData' },
        // v243: not needed when the builder's plan above is marked up: that
        // plan is the diagram (requiredUnless).
        { id: 'systemSketch', label: 'Diagram of the system components', type: 'sketch', required: true, requiredUnless: 'builderPlan' },
        { id: 'sketchData', label: 'Diagram marker data', type: 'sketchData' },
      ],
    },
    // v9, cl 5.9 (i)–(l): slab and suspended-floor details. Only the parts
    // that apply are asked.
    {
      id: 'construction', since: 10, number: 4, title: 'Slab & Subfloor Details',
      subtitle: 'The floor construction the system works with, and what was done to it.',
      icon: '🏗️', color: '#57534e',
      fields: [
        {
          id: 'floorConstruction', label: 'Floor construction', type: 'multiselect', required: true,
          options: ['Concrete slab', 'Suspended floor'],
        },
        {
          id: 'slabType', label: 'Slab type', type: 'select', required: true,
          options: ['Raft', 'Infill', 'Formed-void (waffle)', 'Tied', 'Not determinable'],
          showIf: { field: 'floorConstruction', includes: 'Concrete slab' },
        },
        {
          id: 'slabConformance', label: 'Slab conforms to AS 2870 or AS 3600?', type: 'select', required: true,
          options: ['Yes', 'No — noted', 'Not determinable'],
          showIf: { field: 'floorConstruction', includes: 'Concrete slab' },
        },
        {
          id: 'slabInclusions', label: 'Slab inclusions (heater wires, pipes, sub-slab water storage in m) — or "None known"',
          type: 'text', showIf: { field: 'floorConstruction', includes: 'Concrete slab' },
        },
        {
          id: 'slabWorks', label: 'Slab works: number of penetrations treated; number and total length (m) of joints treated; works to slab edges or discontinuities',
          type: 'textarea', showIf: { field: 'floorConstruction', includes: 'Concrete slab' },
          // v212: nothing is done to the slab for bait stations alone.
          systems: NOT_BAITING(),
        },
        {
          id: 'subfloorClearance', label: 'Minimum clearance under the floor (mm), and under fixtures (mm)',
          type: 'text', required: true, showIf: { field: 'floorConstruction', includes: 'Suspended floor' },
        },
        {
          id: 'subfloorDrainage', label: 'Grading and drainage to prevent ponding', type: 'textarea',
          showIf: { field: 'floorConstruction', includes: 'Suspended floor' },
        },
        {
          id: 'subfloorVentilation', label: 'Subfloor ventilation to the NCC present?', type: 'select',
          options: ['Yes', 'No — see limitations', 'Not determinable'],
          showIf: { field: 'floorConstruction', includes: 'Suspended floor' },
        },
        {
          id: 'pierTreatment', label: 'Treatment applied to piers / stumps / pillars', type: 'textarea',
          showIf: { field: 'floorConstruction', includes: 'Suspended floor' },
          systems: NOT_BAITING(),
        },
      ],
    },
    {
      id: 'durableNotice', number: 5, title: 'Durable Notice',
      subtitle: 'AS 3660 requires a durable notice fixed in a visible position recording the system installed.',
      icon: '🏷️', color: '#b45309',
      fields: [
        { id: 'noticeInstalled', label: 'Durable notice fixed?', type: 'yesno', required: true, default: 'Yes' },
        {
          id: 'noticeLocation', label: 'Where the notice was fixed', type: 'select',
          required: true, showIf: { field: 'noticeInstalled', equals: 'Yes' },
          options: ['Meter box', 'Inside kitchen sink cupboard', 'Subfloor access', 'Garage wall',
            'Hot water service', 'Other — see notes'],
        },
        {
          id: 'noticePhoto', label: 'Photo of the notice in place', type: 'photos',
          required: true, showIf: { field: 'noticeInstalled', equals: 'Yes' },
        },
        {
          id: 'noticeOmittedReason', label: 'Why no notice was fixed', type: 'textarea',
          required: true, showIf: { field: 'noticeInstalled', equals: 'No' },
        },
        // v9, cl 5.10 (e)–(g): the notice states whether chemical will need to
        // be reapplied, the product recommended for it, and the volume and
        // method at each location (including reticulation volume and pressure).
        // Recorded here so the certificate and the notice say the same thing.
        // v212: chemical systems only. The two under it carry the same
        // systems, so a Yes left from an earlier tick cannot bring them back.
        {
          id: 'reapplicationExpected', since: 10, label: 'Is reapplication of chemical expected (spray, injection or reticulation)?',
          type: 'yesno', required: true, systems: CHEMICAL_ONLY(),
        },
        {
          id: 'reapplicationProduct', label: 'Product recommended for reapplication', type: 'text', required: true,
          showIf: { field: 'reapplicationExpected', equals: 'Yes' }, systems: CHEMICAL_ONLY(),
        },
        {
          id: 'reapplicationVolumes', label: 'Volume of diluted product and method at each location (and pressure at any reticulation point)',
          type: 'textarea', required: true, showIf: { field: 'reapplicationExpected', equals: 'Yes' }, systems: CHEMICAL_ONLY(),
        },
      ],
    },
    {
      id: 'warranty', number: 6, title: 'Warranty & Next Inspection',
      subtitle: 'What is covered and when the property must next be inspected.',
      icon: '📜', color: '#166534',
      fields: [
        { id: 'warrantyPeriod', label: 'Warranty period', type: 'select', required: true,
          options: ['12 months', '2 years', '3 years', '5 years', '8 years'] },
        { id: 'warrantyStart', label: 'Warranty commences', type: 'date', required: true },
        // v218 (30-user test, B15): no starting answer, so it is asked; 1 and
        // 9 months as well. 12 months and its next date were set quietly.
        {
          id: 'reinspectionInterval', label: 'Inspection interval required to maintain the warranty',
          formerDefault: { value: '12 months', before: 14 },
          type: 'select', required: true, options: ['1 month', '3 months', '6 months', '9 months', '12 months'],
        },
        // `future: true` (v192): a date that is ahead by nature gets no "Today" chip.
        { id: 'nextInspectionDue', label: 'Next inspection due', type: 'date', required: true, future: true },
        // v9, cl 5.9 (e) and (g): the scope of future inspections (not only
        // how often), and advice for maintaining the system.
        {
          id: 'futureInspectionScope', since: 10, label: 'Scope of future inspections (what each inspection must cover)',
          type: 'textarea', required: true,
          default: 'A full inspection to AS 3660.2 of the building, the treated zone and the inspection zones, at not more than the interval above.',
        },
        {
          id: 'maintenanceAdvice', since: 10, label: 'Advice for maintaining the system (keep treated zone undisturbed, no soil or mulch over it, tell us before works near it…)',
          type: 'textarea', required: true, aiFillable: true,
        },
        { id: 'warrantyConditions', label: 'Conditions and exclusions', type: 'textarea' },
      ],
    },
    {
      id: 'terms', number: 7, title: 'Terms & Conditions',
      subtitle: 'Terms applying to this certificate.', icon: '📖', color: '#475569', fixed: true, fields: [],
    },
    inspectorSection(8),
    {
      id: 'acknowledgement', number: 9, title: 'Client Acknowledgement',
      subtitle: 'The owner acknowledges the system and their obligation to maintain inspections.',
      icon: '✅', color: '#166534',
      fields: [
        { id: 'clientAckName', label: 'Acknowledged by (name)', type: 'text' },
        { id: 'clientSignature', label: 'Client Signature', type: 'signature' },
        { id: 'clientAckDate', label: 'Date', type: 'date' },
      ],
    },
  ];

  // ---------- TM 3 — Termite Management Plan Service Record ----------
  // The periodic visit to an installed system. Highest volume of the three
  // (104 submissions), and the one that keeps a warranty alive — a missed
  // service is what voids it.
  const TERMITE_MONITORING_SCHEMA = [
    clientSection(1, 'Client & Property', 'The property and the monitoring system installed on it.'),
    {
      id: 'systemServiced', number: 2, title: 'The System Being Monitored',
      subtitle: 'What is installed here and when it went in.',
      icon: '🧱', color: '#0369a1',
      fields: [
        {
          id: 'systemType', label: 'System installed', type: 'select', required: true,
          options: ['Termite baiting system', 'Chemical soil treated zone', 'Reticulation system',
            'Physical barrier', 'Combination — see notes'],
        },
        { id: 'installedDate', label: 'Date system installed', type: 'date' },
        { id: 'serviceNumber', label: 'Which monitoring visit is this? (e.g. 4th)', type: 'text' },
        { id: 'lastServiceDate', label: 'Date of previous visit', type: 'date' },
      ],
    },
    // v210 review: a reticulation system has no stations. Its visit is a
    // refill, and the station pages (records, activity in a station, bait,
    // the 3-monthly station interval) could not be honestly answered for
    // one. This page takes their place when the system is a reticulation
    // system; for every other system, and before the question is answered,
    // the station pages show as they always did (`unless`).
    {
      id: 'reticRefill', number: 3, title: 'The Refill',
      subtitle: 'What was pumped into the reticulation system this visit, and when it is next due.',
      icon: '💧', color: '#0369a1',
      showIf: { section: 'systemServiced', field: 'systemType', equals: 'Reticulation system' },
      fields: [
        { id: 'refillPhotos', label: 'Photos from this visit', type: 'photos' },
        // v212 (Formitize comparison): one row per fill point. Where each is
        // and the litres it needs come from the property's certificate (or
        // the last refill record): descriptions only. What went in this
        // visit, the pressure and whether it took product always start blank.
        // With rows, the two lines under it are worked out from them.
        {
          id: 'refillFillPoints', since: 12, label: 'Fill points this visit',
          type: 'fillPointList', mode: 'refill',
        },
        // v212: `workedOutFrom`: with fill point rows this line is worked out
        // from them (system-records.js), and the rows are what get checked.
        // v212 review: the example is a hint on screen, not part of the label
        // (it printed beside a worked-out "3 of 4"). A record signed before
        // set 12 prints the label it was signed under (formerLabel).
        {
          id: 'refillPointsDone', label: 'Fill points refilled', type: 'text', required: true,
          help: 'For example: 12 of 12.', formerLabel: { label: 'Fill points refilled (for example: 12 of 12)', before: 12 },
          workedOutFrom: 'refillFillPoints',
        },
        { id: 'refillProducts', label: 'Product used', type: 'productList', required: true, termiteProducts: true },
        // v212: a number of litres (worked out from the rows when there are
        // rows; typed when there are none). An answer that was words still
        // shows and prints as written.
        // v212 review: read as a number and nothing else (strict; "240 L" is
        // fine), and not checked at all on a record signed before set 12.
        {
          id: 'refillTotalMix', label: 'Total mix pumped into the system (litres)', type: 'text', required: true,
          inputMode: 'decimal', workedOutFrom: 'refillFillPoints', rangeSince: 12,
          range: { min: 0, max: 20000, unit: 'litres', strict: true, unitWords: ['l', 'litre', 'litres', 'liter', 'liters'], example: 240 },
        },
        {
          id: 'refillCondition', label: 'Condition of the system', type: 'select', required: true,
          options: ['Every fill point took product', 'Some fill points would not take product — see notes',
            'Damage found — repair needed'],
        },
        { id: 'refillStructureFindings', label: 'Anything found on the structure', type: 'textarea' },
        { id: 'refillNotes', label: 'Notes (fill points that would not take product, repairs, access)', type: 'textarea' },
        {
          id: 'refillWarrantyStatus', label: 'Warranty status', type: 'select',
          options: ['Current — maintained by this service', 'At risk — client actions outstanding',
            'Lapsed — refill overdue'],
        },
        {
          id: 'refillInterval', label: 'Next refill due in', type: 'select', required: true,
          options: ['12 months', '24 months', '36 months', '48 months', '60 months'],
        },
        { id: 'nextRefillDue', label: 'Next refill due', type: 'date', required: true, future: true },
      ],
    },
    {
      id: 'stations', number: 3, title: 'The Stations',
      subtitle: 'Every station checked this visit, and what was in it. This is the report.',
      icon: '📍', color: '#7c2d12',
      showIf: { section: 'systemServiced', field: 'systemType', unless: 'Reticulation system' },
      fields: [
        // The repeatable station record is the heart of this document — a
        // service record without a per-station result is just an assertion
        // that someone attended.
        { id: 'stationRecords', label: 'Station inspection records', type: 'stationList', required: true },
        {
          id: 'systemCondition', label: 'Overall system condition', type: 'select', required: true,
          options: ['Intact and functioning', 'Minor damage — repaired this visit',
            'Damage requiring follow-up', 'Partially compromised — see notes'],
        },
        // v218 (30-user test): no starting answer. It is a finding of the visit.
        {
          id: 'stationsDamaged', label: 'Any stations damaged, buried or missing?', type: 'yesno',
          formerDefault: { value: 'No', before: 14 },
          required: true,
        },
        {
          id: 'damageDetail', label: 'Which stations, and what was done', type: 'textarea',
          required: true, showIf: { field: 'stationsDamaged', equals: 'Yes' },
        },
      ],
    },
    {
      id: 'findings', number: 4, title: 'Activity Found',
      subtitle: 'What the stations and the structure turned up this visit.',
      icon: '🔍', color: '#b45309',
      showIf: { section: 'systemServiced', field: 'systemType', unless: 'Reticulation system' },
      fields: [
        { id: 'servicePhotos', label: 'Photos from this visit', type: 'photos', triggersAiFill: true },
        // v218 (30-user test, B07): "No" cannot be signed while a station row
        // on The Stations says "Termite activity" (report-schema.js rowsCheck).
        {
          id: 'activityFound', label: 'Termite activity found in any station?', type: 'yesno',
          required: true, aiFillable: true,
          // v226 (VET-5): bait taken or eaten out is termites feeding, so those
          // rows stop "No" too, on a record started from set 15.
          rowsCheck: {
            section: 'stations', field: 'stationRecords', status: ['Termite activity', 'Bait taken', 'Bait exhausted'], when: 'No', since: 14,
            statusSince: { 'Bait taken': 15, 'Bait exhausted': 15 },
          },
        },
        {
          id: 'activityDetail', label: 'Which stations, and what was observed', type: 'textarea',
          required: true, showIf: { field: 'activityFound', equals: 'Yes' }, aiFillable: true,
        },
        // v9, cl 5.5.1.4: no single test proves a colony is dead, and absence
        // at a station is NOT proof. Signs of impending collapse are an
        // overabundance of soldiers, sluggish or deformed termites, and white
        // deposits; a follow-up inspection about three months after presumed
        // collapse checks for further activity.
        {
          id: 'colonyStatus', since: 10, label: 'Colony status (absence from a station alone is not proof of colony death)', type: 'select',
          options: ['Not baiting — monitoring only', 'Feeding on bait', 'Signs of impending collapse (soldier overabundance, sluggish, white deposits)',
            'Presumed collapsed — follow-up inspection due in about 3 months', 'Activity moved away — colony status unknown'],
          aiFillable: true,
          // v218 (B07): asked whenever activity was found (it was skipped).
          requiredWhenTicked: { field: 'activityFound', anyOf: ['Yes'] }, requiredSince: 14,
        },
        {
          id: 'baitReplenished', label: 'Bait replenished or replaced?', type: 'yesno', required: true,
        },
        { id: 'productsUsed', label: 'Product used this visit', type: 'productList', termiteProducts: true },
        // v218: no starting answer. Whether it was done is the technician's to say.
        {
          id: 'structureChecked', label: 'Structure visually checked for new activity?', type: 'yesno',
          formerDefault: { value: 'Yes', before: 14 },
          required: true,
        },
        {
          id: 'structureFindings', label: 'Anything found on the structure', type: 'textarea',
          aiFillable: true,
        },
      ],
    },
    {
      id: 'recommendations', number: 5, title: 'Recommendations & Next Visit',
      subtitle: 'What the client should do, and when you are next due.',
      icon: '📝', color: '#166534',
      showIf: { section: 'systemServiced', field: 'systemType', unless: 'Reticulation system' },
      fields: [
        {
          id: 'clientActions', label: 'Client actions required', type: 'multiselect', aiFillable: true,
          options: ['No action needed', 'Keep stations clear of mulch and debris',
            'Do not disturb or move stations', 'Repair identified moisture problem',
            'Remove timber in contact with soil', 'Trim vegetation clear of the building',
            'Arrange full inspection — activity found'],
        },
        // v218 (30-user test): no starting answer. The warranty's state is a
        // finding of the visit, so it is asked.
        {
          id: 'warrantyStatus', label: 'Warranty status', type: 'select', required: true,
          formerDefault: { value: 'Current — maintained by this service', before: 14 },
          options: ['Current — maintained by this service', 'At risk — client actions outstanding',
            'Lapsed — monitoring overdue'],
        },
        // v9, AS 3660.2 cl 5.2.2 and 5.5.1.3.3: baits and lures SHALL be
        // inspected at intervals not exceeding three months; monthly is
        // recommended while termites are feeding.
        // v218 (30-user test, B08): no starting answer, so it is asked. It
        // stayed "every 3 months" while termites were feeding, under a label
        // that said monthly while feeding. The label prints, so it now says
        // only what it is; the advice is a hint on screen. A record signed
        // before set 14 prints the label it was signed under.
        {
          id: 'monitoringInterval', since: 10, label: 'Station inspection interval',
          formerDefault: { value: 'Every 3 months (the maximum)', before: 14 },
          formerLabel: { label: 'Station inspection interval (AS 3660.2: no more than 3 months; monthly while feeding)', before: 14 },
          // v220: Tal's ongoing baiting jobs are visited every 2 or 3 weeks
          // while termites are feeding. Only these short choices (and monthly)
          // offer "Book the next visit" on the job screen (app.js
          // isActiveBaiting); each one gives a due date 14 or 21 days on.
          help: 'No more than 3 months apart. Every 2 to 4 weeks suits termites feeding on the bait.',
          type: 'select', required: true,
          options: ['Every 2 weeks — termites feeding', 'Every 3 weeks — termites feeding', 'Monthly — termites feeding', 'Every 6 weeks', 'Every 2 months', 'Every 3 months (the maximum)'],
        },
        { id: 'nextServiceDue', label: 'Next monitoring visit due', type: 'date', required: true, future: true },
        { id: 'serviceNotes', label: 'Notes', type: 'textarea', aiFillable: true },
      ],
    },
    {
      id: 'terms', number: 6, title: 'Terms & Conditions',
      subtitle: 'Terms applying to this monitoring visit.', icon: '📖', color: '#475569', fixed: true, fields: [],
    },
    inspectorSection(7),
    {
      id: 'acknowledgement', number: 8, title: 'Client Acknowledgement',
      subtitle: 'Signed on site where the client is present.',
      icon: '✅', color: '#166534',
      fields: [
        { id: 'clientAckName', label: 'Client Name', type: 'text' },
        { id: 'clientSignature', label: 'Signature', type: 'signature' },
        { id: 'clientAckDate', label: 'Date', type: 'date' },
      ],
    },
  ];

  window.TERMITE_ACTION_PLAN_SCHEMA = TERMITE_ACTION_PLAN_SCHEMA;
  window.TERMITE_CERTIFICATE_SCHEMA = TERMITE_CERTIFICATE_SCHEMA;
  // v212: the six systems a certificate can tick, in the form's order.
  window.TERMITE_SYSTEM_TYPES = ALL_SYSTEMS.slice();
  window.TERMITE_MONITORING_SCHEMA = TERMITE_MONITORING_SCHEMA;
  // Old name kept pointing at the same schema: a report stamped
  // 'termite_service_record' resolves to the monitoring type now, and this
  // stops anything else that reached for the old global getting undefined.
  window.TERMITE_SERVICE_RECORD_SCHEMA = TERMITE_MONITORING_SCHEMA;
})();
