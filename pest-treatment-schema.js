// Report schema — General Pest Treatment / Chemical Application report,
// for residential, commercial, or industrial pest control jobs (as opposed
// to report-schema.js's AS 3660.2 termite inspection report). Same shape
// and field-type conventions as report-schema.js (see the header comment
// there) — reuses window.ReportSchemaUtils rather than duplicating it,
// since isFieldVisible/computeSectionStatus/defaultValuesForSection are
// already generic over any section/field, not termite-specific.
//
// Deliberately reuses the same section ids as the termite schema for
// clientDetails / agreement / summary / terms / inspector / acknowledgement
// — report.js has a handful of behaviors keyed to those literal ids
// (per-login inspector defaults, the Finalize-gating exemption for
// acknowledgement, the seed-from-job logic in loadOrCreateReport) that this
// schema gets for free by matching them, instead of needing a parallel
// branch for every one of those ids.

// Job categories for general pest work. Picking one on Client Details
// prefills PPE (safety section) and Application Equipment (treatment
// section) with what that kind of job typically needs — a starting point
// the technician confirms or edits, never a silent answer. See jobCategory
// below and applyJobCategoryPrefill() in report.js, which only ever writes
// into a field that's still blank.
const PEST_JOB_CATEGORIES = [
  {
    id: 'exteriorOnly',
    label: 'Exterior Only',
    blurb: 'Perimeter and exterior-only treatment — no interior access required.',
    ppe: ['Nitrile Gloves', 'Eye Protection (Safety Glasses/Goggles)', 'Respirator/Mask', 'Enclosed Footwear', 'Long Sleeves/Pants'],
    equipment: ['Power Rig / Vehicle-Mounted Sprayer', 'Backpack Sprayer', 'Hand Compression Sprayer'],
  },
  {
    id: 'endOfLeaseFlea',
    label: 'End of Lease (Flea Treatment)',
    blurb: 'Flea treatment for a vacating tenancy — full interior coverage.',
    ppe: ['Nitrile Gloves', 'Eye Protection (Safety Glasses/Goggles)', 'Half-Face Respirator (A1P2 Filter)', 'Disposable Coveralls', 'Shoe Covers'],
    equipment: ['Hand Compression Sprayer', 'Backpack Sprayer', 'Indoor Aerosol/ULV Fogger (if applicable)'],
  },
  {
    id: 'fullGeneralPest',
    label: 'Full General Pest',
    blurb: 'Standard internal and external general pest treatment.',
    ppe: ['Chemical-Resistant Nitrile Gloves', 'Eye Protection (Safety Glasses/Goggles)', 'Respirator/Mask', 'Enclosed Footwear'],
    equipment: ['Hand Compression Sprayer', 'Dust Applicator / Hand Duster', 'Gel Bait Gun'],
  },
  {
    id: 'rodentServices',
    label: 'Rodent Services',
    blurb: 'Rodent baiting and monitoring — stations, not spray.',
    ppe: ['Heavy-Duty Rubber/Nitrile Gloves', 'Dust Mask / P2 Respirator', 'Eye Protection (Safety Glasses/Goggles)'],
    equipment: ['Lockable Rodent Bait Stations', 'Bait Key', 'Flashlight/Headlamp', 'Tracking Powder Applicator'],
  },
];
window.PEST_JOB_CATEGORIES = PEST_JOB_CATEGORIES;

const PEST_TREATMENT_SCHEMA = [
  {
    id: 'summary',
    number: 1,
    title: 'Treatment Summary',
    subtitle: 'Auto-generated from your answers below — read together with the full report.',
    icon: '📋',
    color: '#0f9e8e',
    computed: true,
    fields: [],
  },
  {
    id: 'clientDetails',
    number: 2,
    title: 'Client Details',
    subtitle: 'The Client is the person or entity for whom this pest treatment service is being carried out.',
    icon: '👤',
    color: '#b45309',
    fields: [
      // The report's cover image. Required, because it is the first thing the
      // client sees and the report is visibly unfinished without it — the
      // cover renders a large empty band where the photo should be, which is
      // what a service report looked like when this was optional.
      {
        id: 'coverPhoto',
        label: 'Front of property — this becomes the report cover',
        // v221: what the client's copy calls it. The label above tells the
        // technician what the photo is for; it printed on the client's PDF.
        printLabel: 'Front of property',
        type: 'photos', required: true, aiFillable: true,
      },
      {
        id: 'jobCategory',
        label: 'Job Category',
        type: 'choiceCards',
        categories: PEST_JOB_CATEGORIES,
      },
      { id: 'clientName', label: 'Client Name', type: 'text', required: true },
      { id: 'clientAddress', label: 'Client Address', type: 'text' },
      { id: 'clientPhone', label: 'Client Phone', type: 'text', required: true },
      { id: 'clientEmail', label: 'Client Email', type: 'text' },
      { id: 'propertyAddress', label: 'Treated Property Address', type: 'text', required: true },
      // v218 (30-user test, B05): no starting answer, so it is asked. A
      // bakery's station record printed as "Residential" because nobody was.
      {
        id: 'propertyType', label: 'Property Type', type: 'select', required: true,
        formerDefault: { value: 'Residential', before: 14 },
        options: ['Residential', 'Commercial', 'Industrial'],
      },
      { id: 'inspectionDate', label: 'Service Date', type: 'date', required: true },
      // Start AND finish time are both required by the NSW Pesticides
      // Regulation 2017 cl 36 — "time of application including start and
      // finish time". inspectionTime keeps its id (auto-filled when the
      // technician taps Start Inspection) and is relabelled as the start.
      // `askWith` (finish-step.js): the finish time is asked on the same screen.
      { id: 'inspectionTime', label: 'Application Start Time', type: 'time', required: true, askWith: ['applicationFinishTime'] },
      { id: 'applicationFinishTime', label: 'Application Finish Time', type: 'time', required: true },
      { id: 'weather', label: 'Weather Conditions at time of treatment', type: 'text', aiFillable: true },
      {
        id: 'occupierDetails',
        label: 'Property owner / occupier — name and contact (if different from the client above)',
        type: 'text',
      },
    ],
  },
  {
    id: 'agreement',
    number: 3,
    title: 'About Our Agreement',
    subtitle: 'Defining the Purpose, Scope and Limitations of this Service.',
    icon: 'ℹ️',
    color: '#b45309',
    fixed: true,
    fields: [
      {
        id: 'inspectionType', label: 'Service Requested', type: 'static',
        default: 'General Pest Treatment / Chemical Application Service',
      },
      { id: 'providerName', label: 'Service Provider', type: 'static', orgField: 'providerName' },
      { id: 'providerAddress', label: 'Address', type: 'static', orgField: 'providerAddress' },
      { id: 'providerPhone', label: 'Phone', type: 'static', orgField: 'providerPhone' },
      { id: 'providerEmail', label: 'Email', type: 'static', orgField: 'providerEmail' },
    ],
  },
  {
    id: 'pestIdentification',
    number: 4,
    title: 'Pest Identification',
    subtitle: 'The pest(s) targeted by this treatment and evidence observed on site.',
    icon: '🐜',
    color: '#92400e',
    fields: [
      // identifiesInsects triggers the "🔍 Identify Pest" button in
      // renderPhotosField (report.js) — a focused species-level ID, separate
      // from triggersAiFill's whole-section drafting.
      { id: 'pestPhotos', label: 'Photos of Pest Activity / Evidence', type: 'photos', triggersAiFill: true, identifiesInsects: true },
      {
        id: 'targetPests', label: 'Target Pest(s)', type: 'multiselect', required: true, aiFillable: true, confirmBeforeUse: true,
        options: ['German Cockroaches', 'Cockroaches', 'Ants', 'Spiders', 'Rodents (Rats/Mice)', 'Wasps/Bees',
          'Silverfish', 'Fleas', 'Stored Product Pests', 'Flies', 'Bed Bugs', 'Bird Lice / Mites',
          'Possum', 'Birds', 'Ticks', 'General Pest Treatment', 'Other'],
      },
      { id: 'pestEvidence', label: 'Evidence Observed (droppings, nests, damage, sightings, etc.)', type: 'textarea', aiFillable: true },
      { id: 'affectedAreas', label: 'Areas Affected', type: 'textarea', aiFillable: true },
      { id: 'infestationLevel', label: 'Infestation Level', type: 'select', options: ['Low', 'Moderate', 'High'], aiFillable: true, confirmBeforeUse: true },
      // Gate for the rodent station section below. Asked outright rather than
      // inferred from targetPests including rodents: a general pest job can
      // target rodents by other means entirely, and a property can be on a
      // standing station programme in a visit where rodents were not the
      // reason for attending.
      // v218 (30-user test, B05): no starting answer. "No" was assumed, so a
      // station job signed off with no station section at all.
      {
        id: 'rodentStationsInUse',
        formerDefault: { value: 'No', before: 14 },
        label: 'Are rodent bait stations in use at this property?',
        type: 'select', required: true,
        options: ['No', 'Yes — serviced this visit', 'Yes — installed this visit'],
      },
    ],
  },
  // ---------- Rodent stations, shown only where there are some ----------
  //
  // Section-level showIf, the same mechanism the termite action plan uses.
  // Most general pest jobs have no stations at all and should not carry an
  // empty station register through the report.
  //
  // Stations carry forward between visits. A property on a standing programme
  // has the same stations in the same places for years, and re-entering them
  // every visit is how a station register turns into "all OK". The register
  // is copied from the previous visit with its findings cleared, so each
  // visit records its own result against a list that is already right.
  {
    id: 'rodentStations',
    number: 5,
    title: 'Rodent Bait Stations',
    subtitle: 'Every station checked this visit, and what was in it.',
    icon: '🐀',
    color: '#7c2d12',
    showIf: {
      section: 'pestIdentification',
      field: 'rodentStationsInUse',
      oneOf: ['Yes — serviced this visit', 'Yes — installed this visit'],
    },
    fields: [
      {
        id: 'stationRecords', label: 'Station records', type: 'stationList', required: true,
        statusOptions: ['Untouched', 'Bait partly taken', 'Bait fully taken', 'Droppings present',
          'Carcass found', 'Non-target activity', 'Damaged', 'Missing', 'Inaccessible'],
        actionOptions: ['Nothing required', 'Bait replenished', 'Bait replaced', 'Carcass removed',
          'Station cleaned', 'Station repaired', 'Station replaced', 'Station relocated'],
      },
      {
        id: 'stationBaitProduct', label: 'Bait used in the stations', type: 'productList',
      },
      // v218: no starting answer. It is what was done at the stations on the
      // day, printed for the client, so it is asked.
      {
        id: 'stationsSecured', label: 'All stations locked and secured before leaving?',
        formerDefault: { value: 'Yes', before: 14 },
        type: 'yesno', required: true,
      },
      {
        id: 'stationsUnsecuredDetail', label: 'Which were not, and why',
        type: 'textarea', required: true, showIf: { field: 'stationsSecured', equals: 'No' },
      },
      {
        id: 'rodentPressure', label: 'Overall rodent pressure at this property', type: 'select',
        options: ['None evident', 'Low', 'Moderate', 'High'],
        aiFillable: true, confirmBeforeUse: true,
      },
      { id: 'stationPhotos', label: 'Station photos', type: 'photos', aiFillable: true },
      { id: 'stationNotes', label: 'Notes on the station programme', type: 'textarea', aiFillable: true },
    ],
  },
  {
    id: 'treatmentDetails',
    number: 6,
    title: 'Treatment Details',
    subtitle: 'The method and areas of treatment carried out.',
    icon: '🧪',
    color: '#0369a1',
    // v207 (Formitize comparison): in the one-at-a-time Finish step these
    // are asked AFTER the products (finish-step.js position()). The methods
    // and areas are then ticked from today's product rows for a check
    // (report.js productDerivedAnswers), instead of asked from scratch.
    // The printed order of the sections does not change.
    askAfter: 'chemicals',
    fields: [
      { id: 'treatmentPhotos', label: 'Photos of Treatment Areas', type: 'photos', triggersAiFill: true },
      {
        id: 'treatmentMethods', label: 'Treatment Method(s)', type: 'multiselect', required: true, aiFillable: true,
        options: ['Spray', 'Dust', 'Bait Stations', 'Gel Bait', 'Fumigation', 'Misting/ULV',
          'Physical/Mechanical Removal', 'Exclusion Works', 'Other'],
      },
      {
        id: 'areasTreated', label: 'Areas Treated', type: 'multiselect', required: true, aiFillable: true,
        options: ['Interior', 'Exterior Perimeter', 'Roof Void', 'Subfloor', 'Garden/Landscape',
          'Kitchen', 'Bathroom', 'Roof/Eaves', 'Drainage/Stormwater', 'Other'],
      },
      // v207 (Formitize comparison): not offered to the AI. A photo cannot
      // show which sprayer was used; it is the technician's own record.
      // `technicianOnly` also stops an AI draft saved before v207 filling it.
      {
        id: 'equipmentUsed', label: 'Application Equipment', type: 'multiselect', technicianOnly: true,
        options: ['Power Rig / Vehicle-Mounted Sprayer', 'Backpack Sprayer', 'Hand Compression Sprayer',
          'Indoor Aerosol/ULV Fogger (if applicable)', 'Dust Applicator / Hand Duster', 'Gel Bait Gun',
          'Lockable Rodent Bait Stations', 'Bait Key', 'Flashlight/Headlamp', 'Tracking Powder Applicator', 'Other'],
      },
      { id: 'treatmentNotes', label: 'Additional Treatment Notes', type: 'textarea', aiFillable: true },
    ],
  },
  {
    id: 'chemicals',
    number: 7,
    title: 'Chemicals / Products Used',
    subtitle: 'Record of every chemical product applied during this treatment, as required for pesticide use record-keeping. Add one entry per product — most spray jobs use two or three.',
    icon: '🧴',
    color: '#7c2d12',
    fields: [
      { id: 'products', label: 'Products Used', type: 'productList', required: true },
    ],
  },
  {
    id: 'safety',
    number: 8,
    title: 'Risk Assessment & Safety',
    subtitle: 'What was around the treatment area, what you did about it, and the pesticide-use record the law requires.',
    icon: '⚠️',
    color: '#b91c1c',
    fields: [
      // A pesticide job in an occupied home is a risk assessment whether or
      // not anyone writes one down. Recording what was present makes the
      // action taken mean something — a report saying "moved animals to an
      // unaffected part of the property" with no animals recorded reads as
      // boilerplate, and that is exactly how it has been going out.
      {
        id: 'risksPresent',
        label: 'What was present on or near the treatment area?',
        type: 'multiselect', required: true,
        options: ['People / children', 'Dog(s)', 'Cat(s)', 'Caged bird(s)', 'Fish / aquarium',
          'Other animals', 'Vegetable garden', "Child's play area", 'Clothes line', 'Pool',
          'Waterways / stormwater', 'A/C unit', 'Food preparation area', 'Nothing of concern'],
        aiFillable: true,
        // v207 (Formitize comparison): what was done about it is asked on the
        // same Finish screen. It used to be left out of the guided steps, so
        // most guided reports went out with no action recorded.
        askWith: ['riskActions'],
      },
      {
        id: 'riskActions',
        label: 'What did you do about it?',
        type: 'multiselect',
        options: ['Informed people/children to vacate the area', 'Moved animals to an unaffected part of the property',
          'Covered or removed caged birds', 'Covered fish tank / turned off pump', 'Used low-toxicity product internally',
          'All rodent bait placed in tamper-proof stations', 'Treated after hours', 'Removed obstacles from the area',
          'Covered food preparation surfaces', 'Kept product clear of the pool and stormwater'],
        // v207 (Formitize comparison): needed once anything is ticked above,
        // except when the only thing ticked is "Nothing of concern"
        // (report-schema.js fieldValidationErrors). Not offered to the AI:
        // a photo cannot show what the technician did.
        requiredWhenTicked: { field: 'risksPresent', except: ['Nothing of concern'] },
        help: 'Tick at least one, unless the only thing present was "Nothing of concern".',
        technicianOnly: true,
        // Reversed dependency, deliberately: the action is the field the
        // technician reaches for, so the prompt fires there rather than on a
        // field they have already skipped past.
        requiresCompanion: {
          fieldId: 'risksPresent',
          label: 'What was present on or near the treatment area?',
          message: 'You recorded an action taken to manage a risk, but nothing in the risks list. Tick what was actually there — or "Nothing of concern" if the action was precautionary.',
        },
      },
      { id: 'additionalRiskAction', label: 'Anything else you did to make the site safe', type: 'textarea' },

      { id: 'spillKitAvailable', label: 'Spill kit on the vehicle?', type: 'yesno', default: 'Yes' },
      { id: 'sdsOnSite', label: 'Safety Data Sheets on site?', type: 'yesno', default: 'Yes' },
      { id: 'ppeUsed', label: 'PPE worn', type: 'multiselect', required: true,
        options: ['Nitrile Gloves', 'Chemical-Resistant Nitrile Gloves', 'Heavy-Duty Rubber/Nitrile Gloves',
          'Eye Protection (Safety Glasses/Goggles)', 'Respirator/Mask', 'Half-Face Respirator (A1P2 Filter)',
          'Dust Mask / P2 Respirator', 'Enclosed Footwear', 'Long Sleeves/Pants', 'Disposable Coveralls',
          'Shoe Covers', 'Other'],
        // v207 (Formitize comparison): not offered to the AI. The person
        // taking the photos is the one wearing the PPE.
        technicianOnly: true },
      { id: 'firstAidOnSite', label: 'First aid kit on site?', type: 'yesno', default: 'Yes' },
      {
        id: 'safeToCommence', label: 'Was it safe to commence work?', type: 'yesno',
        required: true, default: 'Yes',
      },
      {
        id: 'unsafeReason', label: 'Why was it not safe, and what happened instead?',
        type: 'textarea', required: true,
        showIf: { field: 'safeToCommence', equals: 'No' },
      },

      // Wind speed and direction must be recorded whenever a pesticide is
      // applied OUTDOORS with spray equipment (NSW Pesticides Regulation 2017
      // cl 36), at the start of application and on any significant change.
      // Only shown once the technician says the job included outdoor
      // spraying, so indoor-only jobs aren't cluttered with it.
      {
        id: 'appliedOutdoorsWithSpray',
        label: 'Was any pesticide applied outdoors using spray equipment?',
        type: 'yesno', required: true,
      },
      // v207 (Formitize comparison): the wind and the temperature are filled
      // from the weather service when Start is tapped (app.js, geo.js
      // fetchWeatherReading), only if blank, and can be changed. They are
      // no longer offered to the AI: a photo cannot show the wind.
      {
        id: 'windSpeed', label: 'Wind speed at start of application (km/h)', type: 'text',
        showIf: { field: 'appliedOutdoorsWithSpray', equals: 'Yes' }, required: true,
        // The range exists for the times it is typed by hand.
        range: { min: 0, max: 90, unit: 'km/h' },
        technicianOnly: true,
      },
      {
        id: 'windDirection', label: 'Wind direction at start of application', type: 'select',
        options: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'],
        showIf: { field: 'appliedOutdoorsWithSpray', equals: 'Yes' }, required: true,
        // v207: all eight directions are one-tap buttons in the Finish step
        // (finish-step.js allows 7 unless a field says otherwise).
        maxTapChoices: 8,
        technicianOnly: true,
      },
      {
        id: 'temperature', label: 'Temperature (°C)', type: 'text',
        showIf: { field: 'appliedOutdoorsWithSpray', equals: 'Yes' },
        // A service report went to a client reading "Temperature: 222". The
        // range is what stops the next one.
        range: { min: -10, max: 55, unit: '°C' },
        technicianOnly: true,
      },
      {
        id: 'windChanges', label: 'Significant wind change during application (time + new speed/direction)',
        type: 'textarea', showIf: { field: 'appliedOutdoorsWithSpray', equals: 'Yes' },
      },

      { id: 'signagePlaced', label: 'Warning signage / tape placed?', type: 'yesno' },
      { id: 'occupantsNotified', label: 'Occupants notified before treatment?', type: 'yesno' },
      { id: 'reEntryPeriod', label: 'Re-entry period', type: 'text', required: true,
        default: 'Once surfaces are dry (approximately 2 hours)' },
      { id: 'withholdingPeriod', label: 'Withholding period', type: 'text', default: 'Not applicable' },
      { id: 'sdsAvailable', label: 'Safety Data Sheet available on request?', type: 'yesno', default: 'Yes' },
    ],
  },
  {
    id: 'recommendations',
    number: 9,
    title: 'Recommendations & Follow-Up',
    subtitle: 'Advice for the client and any follow-up treatment required.',
    icon: '📝',
    color: '#166534',
    fields: [
      // These four were free-text boxes and were blank on every report
      // examined — a blank box at the end of a long form is the easiest thing
      // in the world to skip. As pickable options they take one tap each, and
      // they are the part of the report a client actually acts on.
      {
        id: 'housekeepingRecs', label: 'Housekeeping & cleaning', type: 'multiselect', aiFillable: true,
        options: ['No action needed', 'Clean behind and under appliances', 'Store food in sealed containers',
          'Clear crumbs and spills promptly', 'Empty bins more frequently', 'Reduce clutter in storage areas',
          'Clean pet feeding area daily'],
      },
      {
        id: 'rubbishRecs', label: 'Rubbish & waste', type: 'multiselect', aiFillable: true,
        options: ['No action needed', 'Move bins away from the building line', 'Keep bin lids closed',
          'Remove green waste piles', 'Clear stored cardboard and packaging', 'Remove timber stacked against the house'],
      },
      {
        id: 'moistureRecs', label: 'Water & moisture', type: 'multiselect', aiFillable: true,
        options: ['No action needed', 'Repair leaking tap or pipe', 'Clear blocked gutters',
          'Improve drainage away from the building', 'Fix pooling water near the slab',
          'Improve subfloor ventilation', 'Reduce over-watering of garden beds'],
      },
      {
        id: 'proofingRecs', label: 'Building maintenance & proofing', type: 'multiselect', aiFillable: true,
        options: ['No action needed', 'Seal gaps around pipe penetrations', 'Fit door seals / brush strips',
          'Repair damaged flyscreens', 'Seal cracks in external walls', 'Trim vegetation back from the building',
          'Screen weep holes', 'Repair damaged roof tiles or eaves'],
      },
      { id: 'followUpRequired', label: 'Follow-up treatment required?', type: 'yesno', required: true },
      { id: 'followUpDate', label: 'Recommended Follow-up Date', type: 'date', required: true, future: true, showIf: { field: 'followUpRequired', equals: 'Yes' } },
      { id: 'treatmentLimitations', label: 'Treatment limitations / warranty conditions', type: 'textarea' },
      { id: 'generalRecommendations', label: 'Anything else the client should know', type: 'textarea', aiFillable: true },
      // v207 (Formitize comparison): `internal` keeps it off the client's
      // copy. It said "not shown to the client" and printed on the PDF.
      // report-print.js leaves out every field marked internal.
      { id: 'additionalNotes', label: 'Internal notes (not shown to the client)', type: 'textarea', internal: true },
    ],
  },
  {
    id: 'terms',
    number: 10,
    title: 'Terms & Conditions',
    subtitle: 'Terms and conditions related to this pest treatment service.',
    icon: '📖',
    color: '#3d3d8f',
    fixed: true,
    fields: [],
  },
  {
    id: 'inspector',
    number: 11,
    title: 'Technician Details',
    subtitle: 'Contact details of the Service Provider and the Technician who carried out the treatment.',
    icon: '🧑‍🔧',
    color: '#6a3d9e',
    fields: [
      { id: 'inspectorName', label: 'Technician Name', type: 'text', required: true },
      { id: 'inspectorAddress', label: 'Technician Address', type: 'text' },
      { id: 'inspectorLicence', label: 'Pest Control Licence Number', type: 'text', required: true },
      { id: 'inspectorPhone', label: 'Technician Phone', type: 'text' },
      { id: 'signedOnBehalfOf', label: 'Signed on behalf of', type: 'static', orgField: 'signedOnBehalfOf' },
      { id: 'inspectorSignature', label: 'Technician Signature', type: 'signature', required: true, askWith: ['inspectorName', 'inspectorLicence'] },
      { id: 'signatureDate', label: 'Date', type: 'date' },
    ],
  },
  {
    id: 'acknowledgement',
    number: 12,
    title: 'Client Acknowledgement',
    subtitle: 'Acknowledgement and acceptance of the service to be completed by the Client.',
    icon: '✅',
    color: '#a12a72',
    // Yellow until signed, but never blocks finalizing — the occupier is often
    // not on site when a treatment finishes. See computeSectionStatus.
    softRequired: true,
    // v207 (Formitize comparison): not one of the one-at-a-time Finish
    // questions. Formitize's service report had no client signature, and
    // Alex tapped Skip on every spray where nobody was home. Open the
    // section from the report to get a signature.
    inFinishStep: false,
    fields: [
      { id: 'clientAckName', label: 'Client Name', type: 'text' },
      { id: 'clientSignature', label: 'Signature', type: 'signature', required: true },
      { id: 'clientAckDate', label: 'Date', type: 'date' },
    ],
  },
];

window.PEST_TREATMENT_SCHEMA = PEST_TREATMENT_SCHEMA;
