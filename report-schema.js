// Report schema — single source of truth for the digital Timber Pest Inspection
// Report, modelled on an AS 3660.2-2017 report template.
//
// Each section has: id, number, title, icon, color, fields[]
// Each field has: id, label, type, options?, showIf?, required?, aiFillable?, default?
// `since: N` (v177) on a field or a section is the SCHEMA_VERSION it arrived
// in. A report signed before then never showed it, so that report's print
// leaves it out when it is blank (report-print.js) instead of printing a
// question nobody was asked with a dash for an answer.
//
// Field types: text | textarea | select | yesno | multiselect | date | time |
//              photos | signature | static | productList (repeatable
//              structured records — see pest-treatment-schema.js's
//              "chemicals" section; rendered/validated generically by
//              report.js just like every other type here)
//
// `showIf: { field: 'otherFieldId', equals: 'Yes' }` — field only renders/counts
// once the condition is met (mirrors the conditional layout in the source PDFs).
// `required: true` — field must have a value for the section to show a green tick.
// `aiFillable: true` — this is a field the AI Draft step is expected to populate
// from photos/narration; everything else is human-only (signatures,
// licence numbers, fixed business info).

const YES_NO = ['Yes', 'No'];

const REPORT_SCHEMA = [
  {
    id: 'summary',
    number: 1,
    title: 'Inspection Summary',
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
    subtitle: 'The Client is the person or entity for whom the inspection is being undertaken.',
    icon: '👤',
    color: '#1f7a4d',
    fields: [
      // A catch-all bucket for anything photographed that doesn't map to a
      // specific checklist item — obstructions, general evidence, whatever
      // else normally has a photo in an inspection report. AI sorts these
      // into the right section/field automatically when the report is
      // generated (sortGeneralPhotos in report.js); the technician never has
      // to know in advance which field a given photo belongs in.
      {
        id: 'generalPhotos',
        label: 'General Site Photos (obstructions, evidence — AI sorts these into the right sections)',
        type: 'photos',
        autoSorts: true,
      },
      { id: 'clientName', label: 'Client Name', type: 'text', required: true },
      { id: 'clientAddress', label: 'Client Address', type: 'text' },
      { id: 'clientPhone', label: 'Client Phone', type: 'text' },
      // v211: says so when it is not an email address (form-render checkEmail).
      { id: 'clientEmail', label: 'Client Email', type: 'text', inputMode: 'email', autocapitalize: 'none', checkEmail: true },
      { id: 'propertyAddress', label: 'Property Inspected Address', type: 'text', required: true },
      { id: 'inspectionDate', label: 'Inspection Date', type: 'date', required: true },
      // v177: required. AS 3660.2 cl 3.4.1 says a report must give the time as
      // well as the date. It is filled in by itself when Start is tapped, so
      // it is only ever asked for on a report typed up afterwards.
      { id: 'inspectionTime', label: 'Inspection Time', type: 'time', required: true },
      // v169: required, and one tap (AS 3660.2 cl 3.4.1 requires it too). It
      // was optional and typed, so it was usually blank unless the weather
      // lookup at Start had a signal. The chips are the usual answers; the
      // lookup's fuller line ("Fine, 24°C, wind 9 km/h") still lands here by
      // itself and still counts.
      {
        id: 'weather', label: 'Weather Conditions at time of inspection', type: 'text', required: true, aiFillable: true,
        // v207 (Formitize comparison): the long spells too, which change how
        // moisture readings and activity are read.
        quickPicks: ['Fine', 'Overcast', 'Light rain', 'Heavy rain', 'Windy', 'Prolonged dry period', 'Prolonged wet period'],
      },
      // v139, from Tal's Formitize Timber Pest Inspection form (AS 4349.3).
      { id: 'peoplePresent', label: 'People present at the time of inspection', type: 'multiselect', options: ['Client', 'Vendor', 'Purchaser', 'Real Estate Agent', 'Tenant'] },
      // v218 (30-user test, B09): no starting answer. It decides which kind
      // of report this is and which Standard it is written to, so it is
      // asked. A "Specialist Visual Timber Pest Inspection" booking used to
      // become a regular AS 3660.2 report without anyone choosing it. The
      // Standard is out of the label too: the label cannot claim one before
      // the answer picks it. A report signed before set 14 prints the label
      // it was signed under (`formerLabel`).
      {
        id: 'inspectionClassification',
        label: 'Inspection Classification',
        formerDefault: { value: 'Regular inspection (recommended at least every 12 months)', before: 14 },
        formerLabel: { label: 'Inspection Classification (AS 3660.2-2017)', before: 14 },
        help: 'Pre-purchase is the report for a buyer. Regular is the yearly check of a home. This decides the Standard the report is written to.',
        type: 'select',
        required: true,
        options: [
          'Pre-purchase / one-off inspection',
          'Regular inspection (recommended at least every 12 months)',
          'Special inspection (elevated risk — up to every 6 months)',
        ],
      },
      // v177, AS 3660.2 cl 3.3.3. A special inspection is a follow-up — checking
      // works, a stage before the next one, or an area that was inaccessible —
      // and it may leave things out that a regular inspection covers. The
      // Standard requires those exclusions to be written in the report.
      // Scope's own wording for this choice ("elevated risk — up to every 6
      // months") had it as a full inspection done more often, which under the
      // Standard is still a regular inspection. The wording cannot change
      // (saved reports hold it), so the last purpose below is there for a
      // report that used it that way, and it answers "Nothing" to exclusions.
      {
        id: 'specialInspectionPurpose', since: 10, label: 'Purpose of this special inspection (AS 3660.2 cl 3.3.3)',
        type: 'select', required: true,
        options: [
          'Checking the effect of termite control or risk reduction works',
          'Checking the first stage of works before the next stage begins',
          'Extending the inspection to areas previously inaccessible',
          'Extending the inspection with radar, thermal imaging or invasive methods',
          'Works in progress',
          'A full inspection, done more often because the property is higher risk',
        ],
        showIf: { field: 'inspectionClassification', equals: 'Special inspection (elevated risk — up to every 6 months)' },
      },
      {
        id: 'specialInspectionExclusions', since: 10,
        label: 'What this special inspection left out, and why (e.g. roof void covered by the regular inspection on …). Write "Nothing" for a full inspection.',
        type: 'textarea', required: true,
        showIf: { field: 'inspectionClassification', equals: 'Special inspection (elevated risk — up to every 6 months)' },
      },
    ],
  },
  {
    id: 'agreement',
    number: 3,
    title: 'About Our Agreement',
    subtitle: 'Purpose, scope and limitations — agreed with the client BEFORE the inspection begins.',
    icon: 'ℹ️',
    color: '#1f7a4d',
    softRequired: true,
    fields: [
      {
        id: 'inspectionType', label: 'Inspection Type Requested', type: 'static',
        // v153: follows the Standard (inspectionStandard below). This is the
        // regular inspection's line; a pre-purchase report prints its own.
        default: 'Termite Inspection in accordance with AS 3660.2-2017',
      },
      { id: 'providerName', label: 'Inspection Provider', type: 'static', orgField: 'providerName' },
      { id: 'providerAddress', label: 'Address', type: 'static', orgField: 'providerAddress' },
      { id: 'providerPhone', label: 'Phone', type: 'static', orgField: 'providerPhone' },
      { id: 'providerEmail', label: 'Email', type: 'static', orgField: 'providerEmail' },
      // The pre-engagement agreement is the strongest document available when
      // a claim is made, because it fixes scope and access limitations BEFORE
      // the inspection rather than describing them afterwards. AS 3660.2 lists
      // it first in its documentation set; the app previously had no equivalent
      // and captured the client's acknowledgement only at the end of the job.
      // v161: "No client agreement" lets the inspection go ahead without one
      // (a client not on site, a repeat customer, a job booked by an agent).
      // The name, date and signature then drop out and stop counting as
      // missing, and the report says plainly that none was signed.
      {
        id: 'agreementStatus', label: 'Client agreement', type: 'select',
        options: ['Signed by the client', 'No client agreement'],
        default: 'Signed by the client',
      },
      {
        id: 'noAgreementReason', label: 'Why there is no signed agreement (optional)', type: 'textarea',
        placeholder: 'e.g. Client not on site; booked by the agent; ongoing customer',
        showIf: { field: 'agreementStatus', equals: 'No client agreement' },
      },
      { id: 'agreementAcceptedBy', label: 'Agreement accepted by (client name)', type: 'text', required: true, showIf: { field: 'agreementStatus', notEquals: 'No client agreement' } },
      { id: 'agreementAcceptedAt', label: 'Date agreed', type: 'date', required: true, showIf: { field: 'agreementStatus', notEquals: 'No client agreement' } },
      {
        id: 'agreedAccessLimitations',
        label: 'Access limitations agreed before the inspection (areas the client knows cannot be accessed)',
        type: 'textarea',
        showIf: { field: 'agreementStatus', notEquals: 'No client agreement' },
      },
      { id: 'agreementSignature', label: 'Client signature — agreement to scope and limitations, and to photos, records and software (terms clause 6)', type: 'signature', required: true, showIf: { field: 'agreementStatus', notEquals: 'No client agreement' } },
    ],
  },
  {
    id: 'property',
    number: 4,
    title: 'About the Property Inspected',
    subtitle: 'Primary details describing and identifying the Property that is to be inspected.',
    icon: '🏠',
    color: '#1c8fc4',
    fields: [
      { id: 'propertyPhotos', label: 'Property Photo', type: 'photos', aiFillable: true },
      {
        id: 'facade', label: 'The front facade of the dwelling faces', type: 'select', aiFillable: true,
        options: ['Approximately North', 'Approximately North East', 'Approximately East', 'Approximately South East',
          'Approximately South', 'Approximately South West', 'Approximately West', 'Approximately North West'],
      },
      {
        id: 'topography', label: 'Site Topography', type: 'select', aiFillable: true,
        // v207 (Formitize comparison): the four in-between falls. Choices are
        // only ever added, never renamed, so saved answers keep their place.
        options: ['Falls to the North', 'Falls to the South', 'Falls to the East', 'Falls to the West',
          'Falls to the North East', 'Falls to the South East', 'Falls to the South West', 'Falls to the North West', 'Relatively Flat'],
      },
      // v226 (bug hunt VET-4): the five building questions below had
      // starting answers ("Detached house, Single Storey, Brick Veneer...")
      // that the one-at-a-time Finish step never asked, so a two-storey
      // weatherboard house printed as a single-storey brick one. From set
      // 15 they start blank and are asked; last visit's answers still come
      // across (CARRIED_PROPERTY_FIELDS in report.js). A report signed
      // before set 15 keeps what it holds and is not asked anything.
      {
        id: 'structureType', label: 'Type of Structure', type: 'select', required: true, aiFillable: true,
        // v207: Villa and Flat, as Tal's Formitize form offered.
        options: ['Detached house', 'Semi-detached house', 'Townhouse', 'Unit/Apartment', 'Duplex', 'Villa', 'Flat', 'Commercial premises'],
        formerDefault: { value: 'Detached house', before: 15 },
      },
      {
        id: 'structureHeight', label: 'Height of Structure', type: 'select', aiFillable: true, required: true, requiredSince: 15,
        // v207: split level, common on sloping blocks.
        options: ['Single Storey', 'Double Storey', 'Triple Storey or more', 'Split Level'],
        formerDefault: { value: 'Single Storey', before: 15 },
      },
      {
        id: 'wallConstruction', label: 'Wall Construction', type: 'select', required: true, aiFillable: true,
        // 'Cladding' and 'Stone' added in v139: Cladding was the second most
        // common answer in Tal's last 60 Formitize inspections (14 of 60).
        options: ['Brick Veneer', 'Full Brick', 'Weatherboard', 'Cladding', 'Fibro/Asbestos Cement', 'Concrete/Block', 'Stone', 'Mixed/Other'],
        formerDefault: { value: 'Brick Veneer', before: 15 },
      },
      {
        id: 'floorType', label: 'Floor Type', type: 'select', required: true, aiFillable: true,
        // v207 (Formitize comparison): infill slab, a construction with a
        // known higher termite risk that Tal could choose in Formitize.
        options: ['Timber Floor', 'Concrete Slab', 'Infill Concrete Slab', 'Suspended Concrete', 'Mixed Timber/Concrete'],
        formerDefault: { value: 'Concrete Slab', before: 15 },
      },
      {
        id: 'roofConstruction', label: 'Roof Frame / Covering', type: 'select', aiFillable: true, required: true, requiredSince: 15,
        options: ['Timber Truss — Cement Tile', 'Timber Truss — Terracotta Tile', 'Timber Truss — Metal/Colorbond',
          'Steel Truss — Metal/Colorbond', 'Timber Frame — Tile', 'Other/Mixed'],
        formerDefault: { value: 'Timber Truss — Cement Tile', before: 15 },
      },
      // v218 (30-user test): no starting answer, and asked (one tap each).
      // Furnished and occupied are how the house was on the day, not a
      // description of the building: they are never carried forward
      // (report.js CARRIED_PROPERTY_FIELDS) for the same reason, and they
      // change what the client is told could not be seen. A report signed
      // before set 14 is not told they are missing.
      {
        id: 'furnishingStatus', label: 'Property Furnishing Status', type: 'select', aiFillable: true,
        options: ['At the time of the inspection the property was fully furnished',
          'At the time of the inspection the property was partly furnished',
          'At the time of the inspection the property was unfurnished'],
        required: true, requiredSince: 14,
        formerDefault: { value: 'At the time of the inspection the property was fully furnished', before: 14 },
      },
      {
        id: 'occupancyStatus', label: 'Property Occupancy Status', type: 'select', aiFillable: true,
        options: ['At the time of inspection the property was occupied', 'At the time of inspection the property was vacant'],
        required: true, requiredSince: 14,
        formerDefault: { value: 'At the time of inspection the property was occupied', before: 14 },
      },
      { id: 'propertyComments', label: 'Additional Comments', type: 'textarea' },
    ],
  },
  {
    id: 'siteSketch',
    number: 5,
    title: 'Site Sketch (Mud Map)',
    subtitle: 'A simple hand-drawn plan of the property — sketch the outline as you walk and drop labels for rooms, moisture readings, damage, or anything worth marking on the map.',
    icon: '🗺️',
    color: '#0d9488',
    fields: [
      { id: 'sketchImage', label: 'Site Sketch', type: 'sketch' },
      // Invisible companion to sketchImage: the markers as data, so a
      // later edit restores real markers instead of a flat picture. Renders
      // nothing, prints nothing — sketchImage is still what the PDF shows.
      { id: 'sketchData', label: 'Sketch marker data', type: 'sketchData' },
    ],
  },
  {
    id: 'access',
    number: 6,
    title: 'Areas We Were Unable to Inspect',
    subtitle: 'Details outlining the limitations and hindrances related to the Inspection, and why.',
    icon: '⊘',
    color: '#2662c9',
    fields: [
      { id: 'accessPhotos', label: 'Photos of Areas Inspected / Obstructions', type: 'photos', triggersAiFill: true },
      { id: 'hinderedObstructions', label: 'Were there any obstructions that may conceal possible termite attack?', type: 'yesno', required: true, aiFillable: true },
      // Option lists widened in v139 to what Tal's Formitize form offered and
      // what he actually typed in as "Other" over 60 inspections. Options are
      // only ever added, never renamed, so saved reports keep their answers.
      { id: 'hinderedAreas', label: 'Hindered Areas', type: 'multiselect', options: ['The Interior', 'The Exterior', 'Subfloor', 'Roof Void', 'Outbuildings', 'The Site', 'Fences', 'Retaining Walls', 'Landscaping Timbers', 'Other'], showIf: { field: 'hinderedObstructions', equals: 'Yes' }, aiFillable: true },
      { id: 'interiorObstructions', label: 'Interior Obstructions', type: 'multiselect', options: ['Furniture', 'Flooring', 'Fixtures', 'Items/belongings stored against wall', 'Items/belongings stored in cupboards', 'Limited access to skirting boards', 'Locked room or storage'], showIf: { field: 'hinderedObstructions', equals: 'Yes' }, aiFillable: true },
      { id: 'exteriorObstructions', label: 'Exterior Obstructions', type: 'multiselect', options: ['Stored Articles', 'Dense Vegetation', 'Paving/Decking', 'Soil / garden beds', 'Stones / gravel', 'Paths against the wall', 'Air conditioning unit', 'Water tanks', 'Storage against garage walls'], showIf: { field: 'hinderedObstructions', equals: 'Yes' }, aiFillable: true },
      { id: 'subfloorObstructions', label: 'Subfloor Obstructions', type: 'multiselect', options: ['Low Clearance', 'Stored Articles', 'Plumbing', 'Ducting', 'Insulation', 'No access to subfloor'], showIf: { field: 'hinderedObstructions', equals: 'Yes' }, aiFillable: true },
      { id: 'roofVoidObstructions', label: 'Roof Void Obstructions', type: 'multiselect', options: ['Insulation', 'Sarking', 'Low Clearance', 'Air conditioning ducting', 'Stored articles', 'Low clearance at the outside edges', 'Height restrictions', 'No manhole / access blocked', 'Skillion roof (no void)'], showIf: { field: 'hinderedObstructions', equals: 'Yes' }, aiFillable: true },
      { id: 'otherHinderedDetails', label: 'Other hindered area details', type: 'textarea', showIf: { field: 'hinderedObstructions', equals: 'Yes' }, aiFillable: true },
      { id: 'obstructionPhotos', label: 'Obstruction Photos', type: 'photos', photoRequired: { anyTicked: ['exteriorObstructions', 'subfloorObstructions', 'roofVoidObstructions'] }, showIf: { field: 'hinderedObstructions', equals: 'Yes' }, aiFillable: true },
      { id: 'restrictedAccess', help: "In plain words: was anywhere you would normally get into blocked or unsafe on the day? For example a roof manhole sealed shut, or a subfloor too low to enter.", label: 'Were there any normally accessible areas that had restricted access?', type: 'yesno', required: true, aiFillable: true },
      // Label widened in v9 (id unchanged, so saved answers keep their place):
      // AS 3660.2 cl 3.3.2.2 requires recommendations for gaining access
      // wherever safe access was not available, not just a description.
      { id: 'restrictedAccessDetails', label: 'Restricted access: details & recommendations for gaining access', type: 'textarea', required: true, showIf: { field: 'restrictedAccess', equals: 'Yes' }, aiFillable: true },
      { id: 'highRiskAreas', help: "In plain words: is there somewhere termites are likely that you could not see properly, and that should be opened up or reached next time? A roof void you could not enter usually is.", label: 'Were there any High Risk Area(s) to which access should be gained or fully gained?', type: 'yesno', required: true, aiFillable: true },
      { id: 'highRiskDetails', label: 'High risk areas: details & recommendations', type: 'textarea', showIf: { field: 'highRiskAreas', equals: 'Yes' }, aiFillable: true },
      { id: 'invasiveRecommended', help: "In plain words: should someone cut, drill or lift something (a wall lining, floorboards, skirting) to look for hidden termites or damage? Usually yes when you found damage you could not see the end of.", label: 'Is an Invasive Inspection recommended to this property?', type: 'yesno', required: true, aiFillable: true },
      { id: 'invasiveComments', label: 'Invasive Inspection Comments', type: 'textarea', showIf: { field: 'invasiveRecommended', equals: 'Yes' }, aiFillable: true },
      // v9, AS 3660.2 cl 3.3.2.2 (e)(v): invasive work damages linings, so the
      // owner's permission SHALL be obtained BEFORE it starts. Recorded here
      // because it is the first thing asked if a client disputes the damage.
      // v218 (B05 family): no starting answer. Whether anything was cut or
      // drilled is what was done on the day, so it is asked, not assumed.
      { id: 'invasivePerformed', since: 10, label: 'Was any invasive inspection carried out (cutting, drilling, removing linings)?', type: 'yesno', required: true, formerDefault: { value: 'No', before: 14 } },
      { id: 'invasivePermission', label: "Owner's (or authorised representative's) permission obtained before any invasive work", type: 'select', required: true, options: ['Yes — written', 'Yes — verbal', 'No'], showIf: { field: 'invasivePerformed', equals: 'Yes' } },
      { id: 'invasivePermissionBy', label: 'Permission given by, and what was agreed about making good', type: 'textarea', required: true, showIf: { field: 'invasivePerformed', equals: 'Yes' } },
      // v9, AS 3660.2 cl 3.3.2.2 and 3.5. The Standard expects visual
      // inspection plus sounding and a moisture meter where they add value,
      // and names the basic and specialist tools. Recording which were used
      // is what shows the inspection was done the way the Standard describes.
      {
        // Not required: cl 3.5.1 says the tools must be carried, and cl 3.4.1's
        // list of what a report contains does not include them. The usual set
        // is ticked to begin with, so the report says so with no taps; the
        // label says "carried, and used where needed" because that is what a
        // list nobody touched can truthfully claim (a ladder on a slab home
        // with no roof void was carried, not used).
        id: 'toolsUsed', since: 10, label: 'Inspection tools carried, and used where needed', type: 'multiselect',
        options: ['Torch', 'Camera', 'Moisture meter', 'Sounding / tapping tool', 'Probe or knife', 'Ladder (3.6 m)',
          'Measuring tape', 'Thermal imaging camera', 'Termite radar', 'Termite detector dog', 'Borescope'],
        default: ['Torch', 'Camera', 'Moisture meter', 'Sounding / tapping tool', 'Probe or knife', 'Ladder (3.6 m)'],
      },
      // Where moisture can't be explained or activity is suspected but not
      // found, the Standard says specialist tools SHOULD be used.
      { id: 'specialistToolsRecommended', since: 10, label: 'Is a specialist inspection recommended (thermal imaging, termite radar, detector dog) — e.g. unexplained high moisture or suspected activity not located?', type: 'yesno', aiFillable: true },
      { id: 'specialistToolsDetails', label: 'Where, and why', type: 'textarea', showIf: { field: 'specialistToolsRecommended', equals: 'Yes' }, aiFillable: true },
    ],
  },
  {
    id: 'findings',
    number: 7,
    title: 'Findings & Observations',
    subtitle: 'Report on the location and details of termite activity detected at the time of the Inspection.',
    icon: '🔍',
    color: '#154a8a',
    fields: [
      { id: 'findingsPhotos', label: 'Findings Photos', type: 'photos', triggersAiFill: true },
      { id: 'liveTermitesFound', label: 'Were live termites found at the time of the inspection?', type: 'yesno', required: true, aiFillable: true, confirmBeforeUse: true },
      // v177, AS 3660.2 cl 3.4.1 and 3.4.3: where termites are active the report
      // must say where they are, what they are as far as that can be told, and
      // how much damage they could do. All three could be left blank.
      { id: 'termiteSpecies', label: 'Termite species (genus/species), if determinable', type: 'text', required: true, placeholder: 'e.g. Coptotermes acinaciformis, or "not determinable"', quickPicks: ['Coptotermes', 'Schedorhinotermes', 'Nasutitermes', 'Heterotermes', 'Microcerotermes', 'Mastotermes', 'Porotermes', 'Not determinable'], showIf: { field: 'liveTermitesFound', equals: 'Yes' }, aiFillable: true },
      { id: 'riskOfAssociatedDamage', label: 'Potential for associated damage arising from this activity', type: 'select', required: true, options: ['Low', 'Moderate', 'High'], showIf: { field: 'liveTermitesFound', equals: 'Yes' }, aiFillable: true },
      { id: 'liveTermitesAreas', label: 'Termites were found but not necessarily limited to the following areas', type: 'multiselect', required: true, options: ['Tree stumps', 'The Interior', 'The Exterior', 'Subfloor', 'Roof Void', 'Outbuildings', 'The Site', 'Fences', 'Retaining Walls', 'Landscaping Timbers'], showIf: { field: 'liveTermitesFound', equals: 'Yes' }, aiFillable: true },
      { id: 'liveTermitesLocation', label: 'Location details', type: 'textarea', showIf: { field: 'liveTermitesFound', equals: 'Yes' }, aiFillable: true },
      { id: 'liveTermitesPhotos', label: 'Live Termite Photos', type: 'photos', photoRequired: true, showIf: { field: 'liveTermitesFound', equals: 'Yes' }, aiFillable: true },
      // v9, AS 3660.2 cl 3.4.3: identifying to genus or species normally needs
      // soldiers or alates, and termites collected SHALL be kept in alcohol.
      { id: 'samplesCollected', since: 10, label: 'Soldier / alate samples collected and preserved in alcohol for identification?', type: 'yesno', showIf: { field: 'liveTermitesFound', equals: 'Yes' } },
      { id: 'nestFound', label: 'Was a termite nest found at the time of Inspection?', type: 'yesno', required: true, aiFillable: true, confirmBeforeUse: true },
      { id: 'nestLocation', label: 'Nest Location(s)', type: 'textarea', showIf: { field: 'nestFound', equals: 'Yes' }, aiFillable: true },
      { id: 'nestPhotos', label: 'Nest Photos', type: 'photos', photoRequired: true, showIf: { field: 'nestFound', equals: 'Yes' }, aiFillable: true },
      { id: 'workingsFound', label: 'Was evidence of termite workings or damage found?', type: 'yesno', required: true, aiFillable: true, confirmBeforeUse: true },
      // v177, cl 3.4.1 and 3.4.2: for evidence of past activity, what it is and
      // where it is. The walk writes both from an Issue and its note.
      { id: 'workingsAreas', label: 'Areas where workings/damage were found', type: 'multiselect', required: true, options: ['The Exterior', 'The Interior', 'The Site', 'Landscaping Timbers', 'Trees', 'Subfloor', 'Roof Void', 'Fences', 'Retaining Walls', 'Outbuildings', 'Monitoring station'], showIf: { field: 'workingsFound', equals: 'Yes' }, aiFillable: true },
      { id: 'evidenceDetails', label: 'Details of the nature of the evidence found', type: 'textarea', required: true, showIf: { field: 'workingsFound', equals: 'Yes' }, aiFillable: true },
      { id: 'damagePhotos', label: 'Damage Photos', type: 'photos', photoRequired: true, showIf: { field: 'workingsFound', equals: 'Yes' }, aiFillable: true },
      { id: 'damageSeverity', label: 'Damage appears to be', type: 'select', options: ['Minor', 'Minor to Moderate', 'Moderate', 'Moderate to Extensive', 'Extensive', 'Extensive to Severe', 'Severe'], showIf: { field: 'workingsFound', equals: 'Yes' }, aiFillable: true },
      // v9, AS 3660.2 cl 3.4.1 (i)(ii): for evidence of prior activity the
      // report SHALL give an indication of the potential for associated
      // damage — what may be hidden, not just what is visible (severity above).
      { id: 'workingsDamagePotential', since: 10, label: 'Potential for associated (possibly concealed) damage from this evidence', type: 'select', required: true, options: ['Low', 'Moderate', 'High'], showIf: { field: 'workingsFound', equals: 'Yes' }, aiFillable: true },
      { id: 'findingsAdditionalComments', label: 'Additional Comments', type: 'textarea', showIf: { field: 'workingsFound', equals: 'Yes' }, aiFillable: true },
      // `askWith` (v169): what else goes on this question's screen in the
      // Finish step (finish-step.js). The comment box belongs with the answer.
      { id: 'treatmentRecommended', label: 'Is a termite treatment recommended?', type: 'yesno', required: true, aiFillable: true, confirmBeforeUse: true, askWith: ['treatmentComments'] },
      // Shown whatever the answer since v139: "Termite management system in
      // place" was one of Tal's commonest comments here, written when NO
      // treatment was recommended.
      { id: 'treatmentComments', label: 'Treatment Comments', type: 'textarea', aiFillable: true },
      { id: 'priorTreatmentEvidence', label: 'Was evidence of a previous treatment located?', type: 'yesno', required: true, aiFillable: true, confirmBeforeUse: true },
      { id: 'priorTreatmentDescription', label: 'Description of the evidence found', type: 'multiselect', options: ['Treatment sticker in meter box', 'Treatment sticker under kitchen sink', 'Drill holes in slab or paving', 'Bait / monitoring stations', 'Physical barrier visible', 'History known from client'], showIf: { field: 'priorTreatmentEvidence', equals: 'Yes' }, aiFillable: true },
      { id: 'priorTreatmentComments', label: 'Previous treatment: comments', type: 'textarea', showIf: { field: 'priorTreatmentEvidence', equals: 'Yes' } },
      // v9, AS 3660.2 cl 3.4.4 (b): report the labelled expected protection
      // period of any termiticide thought to have been applied — the thing a
      // client actually wants to know is whether it has run out.
      { id: 'priorTreatmentProtectionPeriod', since: 10, label: 'Labelled protection period of the termiticide previously applied, and whether it has expired (or "unknown")', type: 'text', showIf: { field: 'priorTreatmentEvidence', equals: 'Yes' } },
      { id: 'existingManagementSystem', label: 'Existing termite management system present, type & condition', type: 'textarea', aiFillable: true },
      // The gate for the action-plan half of this report. Answering "adequate"
      // ends the document here; any other answer opens the proposed-works and
      // warranty sections below, because a system that is absent, inadequate
      // or failed is a recommendation waiting to be written down.
      //
      // Deliberately a separate question from existingManagementSystem above.
      // That field describes what is there; this one is the professional
      // judgement about it, and judgement is what the rest of the document
      // hangs off.
      {
        id: 'managementSystemStatus',
        label: 'Is the existing termite management system adequate for this property?',
        type: 'select', required: true, aiFillable: true, confirmBeforeUse: true,
        askWith: ['existingManagementSystem'],
        options: [
          'Adequate — no further works proposed',
          'None present — management plan proposed',
          'Present but inadequate — management plan proposed',
          'Present but failed or compromised — management plan proposed',
        ],
      },
      { id: 'durableNoticeFound', label: 'Was a durable Notice found at the time of this inspection?', type: 'yesno', required: true, aiFillable: true, confirmBeforeUse: true },
      // A durable notice or treatment sticker (commonly in the meter box or
      // subfloor) is evidence, not just a checkbox — the photo is what a
      // client or a later inspector actually needs to see.
      { id: 'durableNoticePhotos', label: 'Durable Notice Photos', type: 'photos', photoRequired: true, showIf: { field: 'durableNoticeFound', equals: 'Yes' }, aiFillable: true },
      { id: 'durableNoticeDate', label: 'Date of treatment (if known)', type: 'text', showIf: { field: 'durableNoticeFound', equals: 'Yes' } },
      { id: 'durableNoticeDetails', label: 'Durable notice: comments', type: 'textarea', showIf: { field: 'durableNoticeFound', equals: 'Yes' } },
      // AS 4349.3-2010 covers FOUR timber pest categories: subterranean
      // termites, dampwood termites, borers of seasoned timber, and wood
      // decay fungi. Termites and fungal decay had proper fields; borers
      // were reachable only through the free-text note below, which meant a
      // borer inspection could be skipped entirely without the completion
      // gate ever showing the section as incomplete.
      { id: 'borersFound', label: 'Was evidence of borers of seasoned timber found?', type: 'yesno', required: true, aiFillable: true, confirmBeforeUse: true },
      {
        id: 'borerType', label: 'Borer type, if determinable', type: 'select',
        options: ['Lyctid (powderpost) borer', 'Anobium (furniture) borer', 'Queensland pine beetle',
          'Auger beetle', 'Other', 'Not determinable'],
        showIf: { field: 'borersFound', equals: 'Yes' }, aiFillable: true,
      },
      {
        id: 'borerActivity', label: 'Borer activity appears to be', type: 'select',
        options: ['Active', 'Inactive / old damage only', 'Not determinable'],
        showIf: { field: 'borersFound', equals: 'Yes' }, aiFillable: true,
      },
      {
        id: 'borerAreas', label: 'Areas where borer damage was found', type: 'multiselect',
        options: ['The Interior', 'The Exterior', 'Subfloor', 'Roof Void', 'Flooring', 'Joinery', 'Structural Timbers'],
        showIf: { field: 'borersFound', equals: 'Yes' }, aiFillable: true,
      },
      {
        id: 'borerDamageSeverity', label: 'Borer damage appears to be', type: 'select',
        options: ['Minor', 'Minor to Moderate', 'Moderate', 'Moderate to Extensive', 'Extensive'],
        showIf: { field: 'borersFound', equals: 'Yes' }, aiFillable: true,
      },
      { id: 'borerPhotos', label: 'Borer Damage Photos', type: 'photos', photoRequired: true, showIf: { field: 'borersFound', equals: 'Yes' }, aiFillable: true },
      // AS 4349.3 requires a Major Safety Hazard arising from timber pest
      // damage to be reported (Tal's Formitize TPI form asked it for termite
      // damage, borers and fungal decay separately; one question covers all
      // three here, with the details saying which).
      { id: 'majorSafetyHazard', label: 'Does any timber pest damage found present a Major Safety Hazard?', type: 'yesno', aiFillable: true, confirmBeforeUse: true },
      { id: 'majorSafetyHazardDetails', label: 'Details & location of the safety hazard (must be rectified by a licensed builder)', type: 'textarea', showIf: { field: 'majorSafetyHazard', equals: 'Yes' }, aiFillable: true },
      { id: 'otherTimberPestsObserved', label: 'Evidence of other timber pests observed (e.g. drywood termites) — outside the scope of this Standard but noted as a duty to warn', type: 'textarea', aiFillable: true },
      // v207 (Formitize comparison): 1 and 9 months as well. The due date
      // (report.js computeNextDueAt) reads the number, so any interval works.
      // v218 (30-user test): no starting answer, and required, so it is asked
      // with the susceptibility (askWith below). It is the recommendation
      // the client's next visit is booked from. `requiredSince`: a report
      // signed before set 14 is not told it is missing (it held 12 months).
      { id: 'reinspectionInterval', label: 'A full inspection and written report should be conducted at this property every', type: 'select', options: ['1 month', '3 months', '6 months', '9 months', '12 months'], required: true, requiredSince: 14, formerDefault: { value: '12 months', before: 14 } },
      { id: 'susceptibility', help: "In plain words: how likely is this property to be attacked by termites? Think about activity found nearby, moisture, timber against the ground, and gaps in protection. Termite activity found usually means not Low.", label: 'In our opinion, the susceptibility of this property to termites is considered to be', type: 'select', required: true, options: ['LOW', 'MODERATE', 'HIGH'], aiFillable: true, confirmBeforeUse: true, askWith: ['reinspectionInterval'] },
    ],
  },
  {
    id: 'conducive',
    number: 8,
    title: 'Conducive Conditions',
    subtitle: 'Conditions identified that are conducive to Termite activity.',
    icon: '⚠️',
    color: '#123a66',
    fields: [
      { id: 'conducivePhotos', label: 'Conducive Conditions Photos', type: 'photos', triggersAiFill: true },
      // identifiesTrees triggers the "🌳 Identify Tree" button in
      // renderPhotosField (report.js) — species + termite susceptibility per
      // tree, same pattern as pestPhotos' identifiesInsects. Results are
      // added to treeAssessmentNotes with one tap, not written automatically.
      { id: 'treePhotos', label: 'Trees Near the Property', type: 'photos', identifiesTrees: true },
      { id: 'treeAssessmentNotes', label: 'Tree Species & Termite Susceptibility', type: 'textarea', aiFillable: true },
      // v139: the "Details & Recommendations" boxes below are where Tal
      // wrote 80-odd of his 328 Formitize comments (drainage, leaks,
      // ventilation, weepholes...). Scope had the question and nowhere to
      // say what was wrong or what to do about it.
      { id: 'waterLeaksFound', label: 'Were water leaks found at the time of inspection?', type: 'yesno', required: true, aiFillable: true },
      { id: 'waterLeakAreas', label: 'Visible leaks were located in the following areas', type: 'multiselect', options: ['Down Pipes', 'Gutters', 'Air conditioning overflow', 'Taps', 'Hot Water Service relief valve', 'Bathroom', 'Kitchen', 'Laundry', 'Shower', 'Plumbing under floor', 'Garage', 'Roof', 'Damp-proof course / flashing', 'Waterproofing membrane', 'Stormwater / drains'], showIf: { field: 'waterLeaksFound', equals: 'Yes' }, aiFillable: true },
      { id: 'waterLeakDetails', label: 'Water leaks: details & recommendations', type: 'textarea', showIf: { field: 'waterLeaksFound', equals: 'Yes' }, aiFillable: true },
      { id: 'waterLeakPhotos', label: 'Water Leak Photos', type: 'photos', photoRequired: true, showIf: { field: 'waterLeaksFound', equals: 'Yes' }, aiFillable: true },
      { id: 'waterTankPresent', label: 'Was a water tank(s) located at the time of inspection?', type: 'yesno', aiFillable: true },
      { id: 'tankDrainageWorkNeeded', label: 'Is there a need for work to rectify overflow drainage?', type: 'yesno', showIf: { field: 'waterTankPresent', equals: 'Yes' }, aiFillable: true },
      { id: 'tankDetails', label: 'Overflow drainage: details & recommendations', type: 'textarea', showIf: { field: 'tankDrainageWorkNeeded', equals: 'Yes' }, aiFillable: true },
      { id: 'highMoistureFound', label: 'Were high moisture readings found at the time of Inspection?', type: 'yesno', required: true, aiFillable: true },
      { id: 'moistureMeterType', label: 'Moisture meter used', type: 'text', default: '"TRAMEX" encounter moisture meter', showIf: { field: 'highMoistureFound', equals: 'Yes' } },
      { id: 'moistureDetails', label: 'Details & Recommendations', type: 'textarea', showIf: { field: 'highMoistureFound', equals: 'Yes' }, aiFillable: true },
      { id: 'moisturePhotos', label: 'High Moisture Reading Photos', type: 'photos', photoRequired: true, showIf: { field: 'highMoistureFound', equals: 'Yes' }, aiFillable: true },
      { id: 'fungalDecayFound', label: 'Was evidence of Fungal Decay found at the time of the inspection?', type: 'yesno', required: true, aiFillable: true },
      { id: 'fungalDecayAreas', label: 'Visible decay appears to be located in the following areas', type: 'multiselect', options: ['Fence Posts', 'Landscaping Timbers', 'Decorative Timbers', 'Timber Joists', 'Timber Bearers', 'Pergola / Verandah Post(s)', 'Verandah / Deck', 'Retaining Wall', 'Fascia Boards', 'Barge Boards', 'Door Jambs', 'Window frames / sills', 'Wall cladding'], showIf: { field: 'fungalDecayFound', equals: 'Yes' }, aiFillable: true },
      { id: 'fungalDecayLocation', label: 'Fungal decay: location(s)', type: 'textarea', showIf: { field: 'fungalDecayFound', equals: 'Yes' }, aiFillable: true },
      { id: 'fungalDecayComments', label: 'Fungal decay: comments', type: 'textarea', showIf: { field: 'fungalDecayFound', equals: 'Yes' } },
      { id: 'fungalDecayPhotos', label: 'Fungal Decay Photos', type: 'photos', photoRequired: true, showIf: { field: 'fungalDecayFound', equals: 'Yes' }, aiFillable: true },
      { id: 'mouldFound', label: 'Was evidence of mould growth found at the time of inspection?', type: 'yesno', aiFillable: true },
      { id: 'mouldDetails', label: 'Mould: details & recommendations', type: 'textarea', showIf: { field: 'mouldFound', equals: 'Yes' }, aiFillable: true },
      // v207 (Formitize comparison): these five start blank. Their defaults
      // ('Adequate', weep holes 'Yes') were findings nobody made: a slab house
      // with no ant caps was saved as "ant capping adequate". The walk fills
      // each from its ticks (walk-rollup.js), a slab answer makes the subfloor
      // ones "Not applicable" (walk-rollup.js `noSubfloor`), and none of them
      // is required, so the Finish step asks no new question.
      // v207 review: `formerDefault` is the value a report started before
      // this release still holds without anyone having chosen it (`before`:
      // the SCHEMA_VERSION that took the default away). The walk, the slab
      // answer and an AI suggestion may replace it there, as they could the
      // default (ReportSchemaUtils.formerDefaultFor). Never written by itself.
      { id: 'siteDrainage', label: 'Site drainage appears to be generally', type: 'select', options: ['Adequate', 'Inadequate'], aiFillable: true, formerDefault: { value: 'Adequate', before: 11 } },
      { id: 'siteDrainageDetails', label: 'Site drainage: details & recommendations', type: 'textarea', showIf: { field: 'siteDrainage', equals: 'Inadequate' }, aiFillable: true },
      { id: 'subfloorDrainage', label: 'Subfloor drainage appears to be generally', type: 'select', options: ['Adequate', 'Inadequate', 'Not applicable'], aiFillable: true, formerDefault: { value: 'Adequate', before: 11 } },
      { id: 'subfloorDrainageDetails', label: 'Subfloor drainage: details & recommendations', type: 'textarea', showIf: { field: 'subfloorDrainage', equals: 'Inadequate' }, aiFillable: true },
      { id: 'ventilation', label: 'At the time of inspection, ventilation appeared to be', type: 'select', options: ['Adequate', 'Inadequate', 'Not applicable'], aiFillable: true, formerDefault: { value: 'Adequate', before: 11 } },
      { id: 'ventilationDetails', label: 'Ventilation: details & recommendations', type: 'textarea', showIf: { field: 'ventilation', equals: 'Inadequate' }, aiFillable: true },
      { id: 'antCappingCondition', label: 'Termite shields (ant capping) appear to be', type: 'select', options: ['Adequate', 'Inadequate', 'Not present', 'Not applicable'], aiFillable: true, formerDefault: { value: 'Adequate', before: 11 } },
      { id: 'antCappingDetails', label: 'Details & Recommendations', type: 'textarea', showIf: { field: 'antCappingCondition', equals: 'Inadequate' }, aiFillable: true },
      // v207: a choice rather than yes/no, so a house with none can say so
      // (the walk's N/A on Weep Holes writes it). Yes and No keep their values.
      // v207 review: `buttons` keeps it one tap, as the Yes/No buttons were,
      // rather than a drop-down list (form-render.js).
      { id: 'weepHolesClear', label: 'Weep holes are clear and visible', type: 'select', options: ['Yes', 'No', 'No weep holes'], buttons: true, aiFillable: true, formerDefault: { value: 'Yes', before: 11 } },
      { id: 'weepHoleDetails', label: 'Weep holes: details & recommendations', type: 'textarea', showIf: { field: 'weepHolesClear', equals: 'No' }, aiFillable: true },
      { id: 'externalTimbers', label: 'The fitness for purpose of visible structural timber exposed to the weather appears to be', type: 'select', options: ['Adequate', 'Inadequate', 'Not applicable'], aiFillable: true },
      { id: 'externalTimberDetails', label: 'Exposed timbers: details & recommendations', type: 'textarea', showIf: { field: 'externalTimbers', equals: 'Inadequate' }, aiFillable: true },
      // v138. AS 3660.2's slab edge inspection zone: a concealed slab edge is
      // where termites come in unseen. The Formitize form Tal used before
      // Scope asked this on every inspection and Scope never did; 33 of the
      // 189 findings photos in the October trial were of exactly this.
      // v207: "Not applicable - no slab" for a timber floor (the walk writes
      // it for an N/A on Slab Edge, or a subfloor on a timber floor).
      // v207 review: one tap (`buttons`), as the Yes/No buttons were.
      { id: 'slabEdgeComplies', label: 'Does the slab edge inspection zone fully comply (exposed and clear all round)?', type: 'select', options: ['Yes', 'No', 'Not applicable - no slab'], buttons: true, aiFillable: true },
      { id: 'slabEdgeDetails', label: 'Details & Recommendations', type: 'textarea', showIf: { field: 'slabEdgeComplies', equals: 'No' }, aiFillable: true },
      { id: 'slabEdgeComments', label: 'Slab edge: additional comments', type: 'textarea' },
      // ---- v9: conducive conditions AS 3660.2 names, which Scope only ever
      // caught if someone typed them into "other conducive conditions". ----
      //
      // Cl 2.5.1 and 5.4.3: steps, decks, pergolas, hot water, air con and the
      // like that are not part of a termite management system SHALL have a
      // clear 25 mm gap from the building. Without one they are concealed
      // entry points and the building needs inspecting more often.
      { id: 'bridgingFound', since: 10, label: 'Are any attachments or structures bridging the inspection zone (no clear 25 mm gap)?', type: 'yesno', required: true, aiFillable: true },
      {
        id: 'bridgingItems', label: 'Bridging items', type: 'multiselect', aiFillable: true,
        options: ['Steps / landings', 'Verandah / deck', 'Pergola / carport', 'Patio / raised paving', 'Hot water system', 'Air conditioning unit',
          'Downpipes / service pipes', 'Fence attached to building', 'Retaining wall / landscaping timbers', 'Cladding to ground', 'Access ramp', 'Other'],
        showIf: { field: 'bridgingFound', equals: 'Yes' },
      },
      { id: 'bridgingDetails', label: 'Bridging: details & recommendations', type: 'textarea', showIf: { field: 'bridgingFound', equals: 'Yes' }, aiFillable: true },
      // Cl 2.4, 3.4.4 (e) and 5.3.4: garden beds, mulch, raised soil and
      // vegetation against the walls — hide the inspection zone and weep holes,
      // hold moisture, and let termites keep their tubes damp.
      { id: 'gardenBedsAgainstWall', since: 10, label: 'Garden beds, mulch, raised soil or vegetation against the building?', type: 'yesno', required: true, aiFillable: true },
      { id: 'gardenBedsDetails', label: 'Garden beds / vegetation: details & recommendations', type: 'textarea', showIf: { field: 'gardenBedsAgainstWall', equals: 'Yes' }, aiFillable: true },
      // Cl 3.4.4 (f) and 5.4.2: timber or cellulose stored under or against
      // the building is food and cover.
      { id: 'storedTimberFound', since: 10, label: 'Timber, firewood or other goods stored under or against the building?', type: 'yesno', required: true, aiFillable: true },
      { id: 'storedTimberDetails', label: 'Stored materials: details & recommendations', type: 'textarea', showIf: { field: 'storedTimberFound', equals: 'Yes' }, aiFillable: true },
      // Cl 3.4.4 (d) and 5.3.4: within 5 m of the building, stumps, roots over
      // 50 mm, dead wood and timber in ground contact SHALL be removed where
      // practicable; timber in ground or masonry contact is a durability issue.
      { id: 'timberInGroundFound', since: 10, label: 'Stumps, roots over 50 mm, dead wood or timber in ground contact within 5 m of the building?', type: 'yesno', required: true, aiFillable: true },
      { id: 'timberInGroundDetails', label: 'Timber in ground contact: details & recommendations', type: 'textarea', showIf: { field: 'timberInGroundFound', equals: 'Yes' }, aiFillable: true },
      // Tal reported "other conducive conditions" on 52 of his last 60
      // inspections (bushland within 75 m, timber debris, posts in soil...).
      { id: 'otherConduciveFound', label: 'Any other conducive conditions to report on?', type: 'yesno', aiFillable: true },
      { id: 'otherConduciveDetails', label: 'Details of other conducive conditions', type: 'textarea', showIf: { field: 'otherConduciveFound', equals: 'Yes' }, aiFillable: true },
      { id: 'otherConducivePhotos', label: 'Other conducive condition photos', type: 'photos', showIf: { field: 'otherConduciveFound', equals: 'Yes' }, aiFillable: true },
    ],
  },
  // ---------- The action-plan half, shown only when it is needed ----------
  //
  // These two sections carry a section-level showIf, which names a field in
  // ANOTHER section (unlike a field's showIf, which names one of its own
  // siblings). When the technician answers that the existing management
  // system is adequate, they are not on screen at all.
  //
  // Hidden rather than merely optional, on purpose. An empty section sitting
  // in the list reads as work somebody forgot to do, and a timber pest
  // inspection on a property that needs nothing should end cleanly rather
  // than trail a blank proposal behind it.
  {
    id: 'proposedWorks',
    number: 9,
    title: 'Proposed Termite Management',
    subtitle: 'What you propose to do about what the inspection found.',
    icon: '🛠️',
    color: '#b45309',
    showIf: {
      section: 'findings',
      field: 'managementSystemStatus',
      oneOf: [
        'None present — management plan proposed',
        'Present but inadequate — management plan proposed',
        'Present but failed or compromised — management plan proposed',
      ],
    },
    fields: [
      // A different drawing from the Site Sketch in section 5. That one marks
      // what was FOUND; this one marks what is PROPOSED — the treated zone,
      // drill lines, where stations go. Sharing one sketch between the two
      // would mean either losing the findings or drawing the proposal on top
      // of them.
      { id: 'worksSketch', label: 'Proposed works — mark the treated zone, drill lines and station positions', type: 'sketch' },
      { id: 'worksSketchData', label: 'Proposed works marker data', type: 'sketchData' },
      {
        id: 'managementMethod', label: 'Management method proposed', type: 'multiselect', required: true, aiFillable: true,
        options: ['Chemical soil treated zone (AS 3660.2)', 'Reticulation system', 'Termite baiting system',
          'Physical barrier', 'Combination — see notes'],
      },
      {
        id: 'treatmentExtent', label: 'Extent of treatment', type: 'select', required: true, aiFillable: true,
        options: ['Complete perimeter', 'Partial — see limitations below', 'Localised / spot treatment only'],
      },
      {
        id: 'areasToTreat', label: 'Areas to be treated', type: 'multiselect', required: true, aiFillable: true,
        options: ['External perimeter', 'Internal perimeter', 'Subfloor', 'Slab penetrations', 'Garage',
          'Patio / paved areas', 'Landscaping timbers', 'Trees and stumps'],
      },
      { id: 'drillingRequired', label: 'Will drilling of hard surfaces be required?', type: 'yesno', required: true },
      {
        id: 'drillingDetail', label: 'What will be drilled, and how it will be made good',
        type: 'textarea', required: true, showIf: { field: 'drillingRequired', equals: 'Yes' },
      },
      // v207 (Formitize comparison, group C): a proposal, so only the
      // product (and an optional note) is asked, as on the Action Plan.
      // v228 (VET-12, the rest of it): termite baits only once baiting (or a
      // combination) is ticked as the method. A bait already saved still shows.
      {
        id: 'productsProposed', label: 'Products proposed', type: 'productList', required: true, proposed: true, termiteProducts: true,
        baitsOnlyWith: { field: 'managementMethod', anyOf: ['Termite baiting system', 'Combination — see notes'] },
      },
      {
        id: 'untreatableAreas', label: 'Areas that cannot be treated, and why',
        type: 'textarea', aiFillable: true,
      },
      {
        id: 'systemLimitations', label: 'Limitations of the proposed system (what it does not protect against)',
        type: 'textarea', required: true,
      },
      { id: 'estimatedDuration', label: 'Estimated time on site', type: 'text' },
      {
        id: 'occupantRequirements',
        label: 'What the occupants must do on the day (vacating, pets, fish tanks, covering food)',
        type: 'textarea', required: true,
      },
      // NOT HERE, ON PURPOSE (v177). A termite management plan that claims to
      // follow AS 3660.2 needs every heading of cl 4.3: risk assessment, colony
      // control, visits, pre-works, anticipated outcome. Those are in the
      // Action Plan (termite-management-schemas.js), which opens with its
      // basis already filled from this inspection (v171). Asking for them here
      // as well would put eight more required answers, five of them typed, on
      // every inspection of a house with no adequate system, which is most of
      // them. This section stays what the inspection proposes; the plan is
      // the plan. Whether this section should shrink further is Tal's call.
    ],
  },
  {
    id: 'worksWarranty',
    number: 10,
    title: 'Warranty & Ongoing Requirements',
    subtitle: 'What is guaranteed, for how long, and what the client must do to keep it.',
    icon: '📜',
    color: '#166534',
    showIf: {
      section: 'findings',
      field: 'managementSystemStatus',
      oneOf: [
        'None present — management plan proposed',
        'Present but inadequate — management plan proposed',
        'Present but failed or compromised — management plan proposed',
      ],
    },
    fields: [
      {
        id: 'warrantyPeriod', label: 'Warranty period offered', type: 'select', required: true,
        options: ['No warranty offered', '12 months', '2 years', '3 years', '5 years',
          'For the service life of the system, subject to annual inspection'],
      },
      // v218 (30-user test, B28): with no warranty offered there is nothing
      // to keep valid, so the conditions are not asked and print nothing.
      // `showIfSince`: a report signed before set 14 shows and prints them as
      // it was signed.
      {
        id: 'warrantyConditions', label: 'What the client must do to keep the warranty valid',
        type: 'multiselect', required: true,
        options: ['Annual inspection by a licensed technician', 'Do not disturb the treated zone',
          'Keep stations clear of mulch and debris', 'Repair identified moisture problems',
          'Remove timber in contact with soil', 'Notify us of any building works near the treated zone'],
        showIf: { field: 'warrantyPeriod', notEquals: 'No warranty offered' }, showIfSince: 14,
      },
      // v218 (B12, B15): no starting answer, so it is asked; 1 and 9 months
      // as well. The action plan takes this answer as its own interval.
      {
        id: 'reinspectionAfterWorks', label: 'First inspection after the works is due', type: 'select',
        formerDefault: { value: '12 months', before: 14 },
        required: true, options: ['1 month', '3 months', '6 months', '9 months', '12 months'],
      },
      { id: 'worksNotes', label: 'Anything else the client should know', type: 'textarea', aiFillable: true },
    ],
  },
  {
    id: 'terms',
    number: 11,
    title: 'Terms & Conditions',
    subtitle: 'Terms and condition details related to the Inspection undertaken and Report provided.',
    icon: '📖',
    color: '#3d3d8f',
    fixed: true,
    fields: [],
  },
  {
    id: 'inspector',
    number: 12,
    title: 'Inspector Details',
    subtitle: 'Contact details of the Inspection Provider and the Inspector that undertook the Inspection.',
    icon: '🧑‍🔧',
    color: '#6a3d9e',
    fields: [
      { id: 'inspectorName', label: 'Inspector Name', type: 'text', required: true },
      { id: 'inspectorAddress', label: 'Inspector Address', type: 'text' },
      { id: 'inspectorLicence', label: 'Inspector Licence', type: 'text', required: true },
      { id: 'inspectorPhone', label: 'Inspector Phone', type: 'text' },
      { id: 'signedOnBehalfOf', label: 'Signed on behalf of', type: 'static', orgField: 'signedOnBehalfOf' },
      { id: 'inspectorSignature', label: 'Inspector Signature', type: 'signature', required: true, askWith: ['inspectorName', 'inspectorLicence'] },
      { id: 'signatureDate', label: 'Date', type: 'date' },
    ],
  },
  {
    id: 'acknowledgement',
    number: 13,
    title: 'Client Acknowledgement',
    subtitle: 'Acknowledgement and acceptance of the Report to be completed by the Client.',
    icon: '✅',
    color: '#a12a72',
    softRequired: true,
    fields: [
      // v163: the client is often not there at the end (found in the
      // usability test: the report could not be finished honestly without
      // a signature). Same shape as "No client agreement" in section 3.
      {
        id: 'ackStatus', label: 'Client acknowledgement', type: 'select',
        options: ['Signed by the client', 'Client not on site'],
        default: 'Signed by the client',
      },
      {
        id: 'ackNotSignedNote', label: 'Note (optional)', type: 'textarea',
        placeholder: 'e.g. Report emailed to the client; nobody home at the end of the inspection',
        showIf: { field: 'ackStatus', equals: 'Client not on site' },
      },
      { id: 'clientAckName', label: 'Client Name', type: 'text', showIf: { field: 'ackStatus', notEquals: 'Client not on site' } },
      { id: 'clientSignature', label: 'Signature', type: 'signature', required: true, showIf: { field: 'ackStatus', notEquals: 'Client not on site' } },
      { id: 'clientAckDate', label: 'Date', type: 'date', showIf: { field: 'ackStatus', notEquals: 'Client not on site' } },
    ],
  },
];

// "Needs an answer: <label>" reads properly whatever the label is: a
// question ("Were termites found?"), a phrase ending "to be" or a plain name.
function missingMessage(label) {
  const l = String(label || 'This').trim();
  return `Needs an answer: ${l.replace(/[.:]+$/, '')}`;
}

const isBlankAnswer = (v) => v === undefined || v === null || v === ''
  || (Array.isArray(v) && v.length === 0);

// v212 review: a number and nothing else, with one of `unitWords` allowed
// after it ("240 L"). A comma only between thousands ("1,200"; "12,5" is not
// a number). NaN when it is anything more.
function strictNumber(value, unitWords) {
  let s = String(value == null ? '' : value).trim();
  const units = Array.isArray(unitWords) ? unitWords : [];
  const tail = /^(.*?)\s*([A-Za-z]+)$/.exec(s);
  if (tail && units.includes(tail[2].toLowerCase())) s = tail[1];
  if (s.includes(',')) {
    if (!/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return NaN;
    s = s.replace(/,/g, '');
  }
  return /^-?\d+(\.\d+)?$/.test(s) || /^-?\.\d+$/.test(s) ? Number(s) : NaN;
}

// v212: `systems: { section, field, anyOf, known, since }` names the systems
// a question belongs to (the certificate: termite-management-schemas.js). It
// shows while nothing is ticked, while a system that is not one of `known` is
// ticked (one typed in), or once one of `anyOf` is ticked: the union for an
// integrated system. In the section that holds the answer it is read live
// from `values`; elsewhere resolveSection() has put the answer on the field
// (`_chosen`). On a report signed before `since` the rule is off (`_rulesOff`).
// v212 review (button mash): a system typed in under "Add other" beside a
// ticked one ("Chemical" and "Termidor HE") switched every system's
// questions on. Only when nothing but typed-in systems is chosen does
// everything show; with a known one ticked, its questions show.
function systemsAllow(field, values) {
  const sys = field.systems;
  if (!sys || field._rulesOff) return true;
  const chosen = Object.prototype.hasOwnProperty.call(field, '_chosen') ? field._chosen : (values || {})[sys.field];
  if (!Array.isArray(chosen) || !chosen.length) return true;
  const known = Array.isArray(sys.known) ? sys.known : null;
  const ticked = known ? chosen.filter((c) => known.includes(c)) : chosen;
  if (!ticked.length) return true;
  return ticked.some((c) => (sys.anyOf || []).includes(c));
}

function isFieldVisible(field, values) {
  // v212: a question signed before it existed, left blank, is not shown on
  // that report (resolveSection marks it), the same as its print.
  if (field._predates && isBlankAnswer((values || {})[field.id])) return false;
  // v212: `retiredIn: N` is a question given up in question set N. A report
  // that holds an answer to it keeps showing it; a new one is not asked.
  // v212 review: decided by the answer the report held when the section was
  // opened (`_heldRetired`, resolveSection), so clearing the box to retype
  // it does not take the box away mid-edit.
  if (field.retiredIn && !field._rulesOff && !field._heldRetired && isBlankAnswer((values || {})[field.id])) return false;
  if (field.systems && !systemsAllow(field, values)) return false;
  if (!field.showIf) return true;
  // `notEquals` (v161): shown unless the answer is that one. A report saved
  // before the question existed has no answer at all, and keeps showing
  // what it always showed.
  if ('notEquals' in field.showIf) return values[field.showIf.field] !== field.showIf.notEquals;
  // `includes` (v9 schemas): shown once a tick list has that option ticked —
  // e.g. the reticulation pressure line on a certificate appears only when
  // "Reticulation system" is one of the systems installed.
  if ('includes' in field.showIf) {
    const v = values[field.showIf.field];
    return Array.isArray(v) && v.includes(field.showIf.includes);
  }
  return values[field.showIf.field] === field.showIf.equals;
}

// A section is 'green' once every required + currently-visible field has a
// value. Sections with no required fields (terms) are always green.
//
// `softRequired: true` marks a section that still shows yellow until it's
// complete, but does NOT block finalizing the report — used where the client
// has to sign and may not be on site (the pre-inspection agreement and the
// closing acknowledgement). That used to be a hardcoded check for the literal
// section id 'acknowledgement'; it's a schema flag now so a second such
// section doesn't need a second special case in the status logic.
// ---------- Field validation ----------
// Everything here exists because of a specific thing that reached a client's
// document. These are not hypothetical rules.
//
//   "Temperature (degrees Celcius): 222"  — printed on a service report in
//   August. Nothing rejected it, nobody caught it, the client received it.
//   Hence `range`.
//
//   "Quantity Of Concentrate Used" blank on every product row of every report
//   examined, while Total Mix Applied was filled. A diluted product with no
//   concentrate figure is an incomplete pesticide-use record. Hence
//   `requiredWhen` on repeatable rows.
//
//   "Action taken to eliminate any risk: Informed people/children to vacate"
//   with the risks-present list empty — an action against a risk that was
//   never recorded. Hence `requiresCompanion`.
//
// A rule that merely warns gets ignored at 4pm on a Friday. These block
// finalisation, and each one says what it wants and why.

// `photoRequired: true` on a photos field: a photo is needed whenever the
// field is on screen (its showIf is the "Yes" that makes it necessary).
// `photoRequired: { anyTicked: [fieldIds] }`: needed once any of those tick
// lists has something in it. Interior obstructions are deliberately never in
// such a list: clients do not want their belongings photographed.
function photoRequiredNow(field, values) {
  if (!field || field.type !== 'photos' || !field.photoRequired) return false;
  const v = values || {};
  if (!isFieldVisible(field, v)) return false;
  if (field.photoRequired === true) return true;
  const lists = field.photoRequired.anyTicked || [];
  return lists.some((id) => Array.isArray(v[id]) && v[id].length > 0);
}

// Where the reason a photo could not be taken is kept: beside the field, in
// the same section, so it saves, syncs and prints with it.
function noPhotoReasonKey(field) { return field.id + 'NoPhotoReason'; }
function noPhotoReason(field, values) {
  return String((values || {})[noPhotoReasonKey(field)] || '').trim();
}

// v207 (Formitize comparison): `requiredWhenTicked: { field, except }` makes
// a field required once another tick list in its section has something in
// it other than the `except` answers. "What did you do about it?" is needed
// when a risk was ticked, and not when the only answer is "Nothing of
// concern". Nothing ticked yet asks nothing: that list is asked first.
// v212 review: `requiredWhenTicked: { field, anyOf }` is required only once
// one of those answers is ticked: a system's own question (the physical
// system's name, the bait station counts) is required when that system is
// ticked, not when another system or one typed in under "Add other" shows it.
// On a report signed before the rule (`_rulesOff`) it is not required, as it
// was not then.
function requiredByTicks(field, values) {
  const rule = field && field.requiredWhenTicked;
  if (!rule || !rule.field) return false;
  if (field._rulesOff || field._requiredOff) return false;
  const ticked = (values || {})[rule.field];
  const list = Array.isArray(ticked) ? ticked : (ticked ? [ticked] : []);
  if (Array.isArray(rule.anyOf)) return list.some((v) => rule.anyOf.includes(v));
  const except = Array.isArray(rule.except) ? rule.except : (rule.except ? [rule.except] : []);
  return list.some((v) => v !== undefined && v !== null && v !== '' && !except.includes(v));
}

// v207 review: the default a field used to have, on a report started while
// it still had it (`formerDefault: { value, before }` above), or undefined.
// A report with no schema stamp predates versioning, so it had it too. Used
// only to let the walk or an AI suggestion replace that value; nothing ever
// writes it.
function formerDefaultFor(field, report) {
  const fd = field && field.formerDefault;
  if (!fd || fd.value === undefined) return undefined;
  const stamped = report ? report.schemaVersion : null;
  if (stamped != null && Number(stamped) >= Number(fd.before)) return undefined;
  return fd.value;
}

// v215 (Tal, 4 Dec 2026): the client said No to every option on the action
// plan, so its quoted amount is blank: there is nothing to quote
// (plan-options.js declinedAll). Read from the report's own options, handed
// in as `ctx.sections`; without them nothing is excused.
function nothingToQuote(field, ctx) {
  if (!field || !field.quoteFromOptions) return false;
  const PO = typeof window !== 'undefined' ? window.PlanOptions : null;
  const sections = ctx && ctx.sections;
  if (!PO || typeof PO.declinedAll !== 'function' || !sections || !sections.actions) return false;
  return PO.declinedAll(sections.actions.priceOptions);
}

// `ctx` (v215, optional): { sections } - the whole report's answers, for a
// question whose check depends on another page (the plan's quoted amount).
// "2026-11-01" as "1 Nov 2026" (v226).
function isoDayWords(iso) {
  const r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!r) return String(iso || '');
  return new Date(+r[1], +r[2] - 1, +r[3]).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
}

// v226 (APPR-2): the order check on `future` dates began with set 15.
const FUTURE_ORDER_SINCE = 15;

function fieldValidationErrors(field, values, ctx) {
  const errors = [];
  if (!isFieldVisible(field, values)) return errors;
  const value = values[field.id];
  const blank = value === undefined || value === null || value === ''
    || (Array.isArray(value) && value.length === 0);

  // v144, Tal's rule: what was found, a durable notice, and anything outside
  // the living space that blocked the view must each have a photo. The one
  // way round it is to say why a photo could not be taken, and that reason
  // is printed in the report where the photo would have been.
  if (blank && photoRequiredNow(field, values) && !noPhotoReason(field, values)) {
    errors.push({
      fieldId: field.id, label: field.label, kind: 'missingPhoto',
      message: `${field.label}: a photo is required, or the reason one could not be taken.`,
    });
    return errors;
  }

  // v212: `workedOutFrom: '<field id>'` is worked out from those rows while
  // there are any (the refill record's two totals); the rows are checked.
  if (field.workedOutFrom && Array.isArray(values[field.workedOutFrom])
    && values[field.workedOutFrom].some((r) => r && typeof r === 'object')) return errors;
  // v212: `requiredUnless: '<field id>'` is not needed once that other answer
  // is there (the fill point table, on a certificate whose paragraph about
  // the fill points was written before the table existed).
  // v215: a declined plan is a real record, so its blank quoted amount is not
  // a missing answer and never stops it being signed. Only that case.
  const excused = (!!field.requiredUnless && !isBlankAnswer(values[field.requiredUnless]))
    || (blank && nothingToQuote(field, ctx));
  // v214: the action plan's options and prices check themselves
  // (plan-options.js): a line that is there needs what it is and a price.
  // Never required as a whole: a plan with no options keeps its typed quote.
  if (field.type === 'priceOptions') {
    const PO = typeof window !== 'undefined' ? window.PlanOptions : null;
    if (PO && PO.fieldErrors) {
      for (const e of PO.fieldErrors(field, value)) errors.push({ fieldId: field.id, label: field.label, ...e });
    }
    return errors;
  }
  // v212: the fill point rows and the bait station counts check themselves
  // (system-records.js), required or not.
  if (field.type === 'fillPointList' || field.type === 'baitStationCounts') {
    const SR = typeof window !== 'undefined' ? window.SystemRecords : null;
    const needed = (!!field.required || requiredByTicks(field, values)) && !excused;
    if (SR && SR.fieldErrors) {
      for (const e of SR.fieldErrors(field, value, { required: needed })) {
        errors.push({ fieldId: field.id, label: field.label, ...e });
      }
    } else if (needed && blank) {
      errors.push({ fieldId: field.id, label: field.label, kind: 'missing', message: missingMessage(field.label) });
    }
    return errors;
  }

  if ((field.required || requiredByTicks(field, values)) && blank && !excused) {
    errors.push({ fieldId: field.id, label: field.label, kind: 'missing', message: missingMessage(field.label) });
    return errors; // no point range-checking something that isn't there
  }
  if (blank) return errors;

  // v226 (APPR-2): a date ahead by nature (`future`: a follow-up, a next
  // visit due, a quote's valid-until) cannot be before the date of this
  // visit. Last year picked by mistake on the date wheel was accepted,
  // printed, and the job was a year overdue the day it was done. Read from
  // the whole report (`ctx.sections`); not used on a report signed before
  // set 15 (`_noOrderCheck`, resolveSection).
  if (field.type === 'date' && field.future && !field._noOrderCheck && ctx && ctx.sections) {
    const from = String(((ctx.sections.clientDetails || {}).inspectionDate) || '');
    const v = String(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(v) && v < from) {
      errors.push({
        fieldId: field.id, label: field.label, kind: 'beforeVisit',
        message: `${field.label} (${isoDayWords(v)}) is before the date of this visit (${isoDayWords(from)}). Check the year.`,
      });
      return errors;
    }
  }

  // v218 (30-user test, B07): `rowsCheck: { section, field, status, when }`.
  // An answer the rows on another page say is wrong: "No termite activity in
  // any station" while a station row says "Termite activity". It cannot be
  // signed like that. Read from the whole report (`ctx.sections`); without
  // it nothing is checked. Not used on a report signed before the check.
  if (field.rowsCheck && ctx && ctx.sections && value === field.rowsCheck.when) {
    const rc = field.rowsCheck;
    const rows = (ctx.sections[rc.section] || {})[rc.field];
    // v226 (VET-5): a row can hold more than one result, written as
    // "Termite activity, Bait taken"; each one is read.
    let matched = '';
    const hits = (Array.isArray(rows) ? rows : [])
      .map((r, i) => {
        if (!r || !Array.isArray(rc.status)) return null;
        const found = String(r.status || '').split(',').map((v) => v.trim()).find((v) => rc.status.includes(v));
        if (!found) return null;
        if (!matched) matched = found;
        return String(r.stationNumber || '').trim() || String(i + 1);
      })
      .filter((n) => n !== null);
    if (hits.length) {
      const which = hits.length === 1 ? `Station ${hits[0]} is` : `Stations ${hits.slice(0, -1).join(', ')} and ${hits[hits.length - 1]} are`;
      errors.push({
        fieldId: field.id, label: field.label, kind: 'contradicts',
        message: `${which} marked "${matched || rc.status[0]}", so this answer cannot be "${rc.when}". Change this answer, or what was found at the station.`,
      });
      return errors;
    }
  }

  if (field.range && (field.type === 'number' || field.type === 'text')) {
    // v212 review: `range.strict` reads only a number, with its unit after it
    // if the unit is given ("240", "240 L", "1,200 litres"). Every digit
    // used to be kept, so "240L across 12 fill points" was read as 24012 and
    // the message contradicted itself.
    const num = field.range.strict ? strictNumber(value, field.range.unitWords) : Number(String(value).replace(/[^0-9.\-]/g, ''));
    if (!Number.isFinite(num)) {
      errors.push({
        fieldId: field.id, label: field.label, kind: 'notNumber',
        message: field.range.strict
          ? `${field.label} should be just a number${field.range.unit ? ' of ' + field.range.unit : ''}, like ${field.range.example || 240}. It reads "${String(value).slice(0, 60)}".`
          : `${field.label} should be a number.`,
      });
    } else if (num < field.range.min || num > field.range.max) {
      errors.push({
        fieldId: field.id,
        label: field.label,
        kind: 'range',
        message: `${field.label} reads ${value}. Expected between ${field.range.min} and ${field.range.max}${field.range.unit ? ' ' + field.range.unit : ''}.`,
      });
    }
  }

  // "You recorded an action but not the thing it was for", and its mirror.
  if (field.requiresCompanion) {
    const companion = values[field.requiresCompanion.fieldId];
    const companionBlank = companion === undefined || companion === null || companion === ''
      || (Array.isArray(companion) && companion.length === 0);
    if (companionBlank) {
      errors.push({
        fieldId: field.requiresCompanion.fieldId,
        label: field.requiresCompanion.label || field.requiresCompanion.fieldId,
        kind: 'companion',
        message: field.requiresCompanion.message,
      });
    }
  }

  // Repeatable rows: a row that exists must be complete, or it is worse than
  // no row at all — it looks like a record and isn't one.
  if (field.type === 'productList' && Array.isArray(value)) {
    value.forEach((row, i) => {
      const position = `Product ${i + 1}${row.productName ? ` (${row.productName})` : ''}`;
      if (!row.productName) {
        errors.push({ fieldId: field.id, label: field.label, kind: 'rowIncomplete', message: `${position}: no product chosen.` });
        return;
      }
      // v207 (Formitize comparison, group C): a proposed product is for work
      // not done yet. Only the product is needed; asking for the concentrate
      // used and the mix applied meant making figures up to sign a plan.
      if (field.proposed) return;
      const P = window.PestProducts;
      const readyToUse = P && P.isReadyToUse(row.productName);
      // v207 (group C): only a product known to be diluted must give its
      // concentrate. One typed in under "Other product" gives an amount.
      const diluted = P && P.needsConcentrate ? P.needsConcentrate(row.productName) : !readyToUse;
      if (!row.areaApplied || (Array.isArray(row.areaApplied) && !row.areaApplied.length)) {
        errors.push({ fieldId: field.id, label: field.label, kind: 'rowIncomplete', message: `${position}: no area recorded.` });
      }
      if (diluted && !row.concentrateUsed) {
        errors.push({
          fieldId: field.id, label: field.label, kind: 'rowIncomplete',
          message: `${position}: concentrate used is blank. This is a diluted product, so the record needs it.`,
        });
      }
      if (!row.totalMixApplied) {
        errors.push({
          fieldId: field.id, label: field.label, kind: 'rowIncomplete',
          message: `${position}: ${diluted ? 'total mix applied' : 'amount applied'} is blank.`,
        });
      }
    });
  }

  // v207 review (Formitize comparison, group C): a station row is a finding
  // only once something is marked under Found. A register carried from the
  // last visit arrives with every finding blank, and "required" was met by
  // the list alone, so a visit signed without looking at the stations would
  // have printed "8 stations inspected, all clear". Nobody made that finding.
  if (field.type === 'stationList' && Array.isArray(value)) {
    value.forEach((row, i) => {
      if (row && String(row.status || '').trim()) return;
      const number = (row && String(row.stationNumber || '').trim()) || String(i + 1);
      errors.push({
        fieldId: field.id, label: field.label, kind: 'rowIncomplete',
        message: `Station ${number}: nothing marked under Found.`,
      });
    });
  }

  return errors;
}

function sectionValidationErrors(section, values, ctx) {
  if (section.computed || section.fixed) return [];
  const errors = [];
  for (const field of section.fields || []) {
    errors.push(...fieldValidationErrors(field, values, ctx));
  }
  return errors;
}

// A section is green only when it has nothing outstanding — the same signal
// technicians already read, now covering bad values and not just blanks.
function computeSectionStatus(section, values, ctx) {
  if (section.computed || section.fixed) return 'green';
  return sectionValidationErrors(section, values, ctx).length ? 'yellow' : 'green';
}

// Everything standing between this report and a client, across all sections.
function reportValidationErrors(schema, sections) {
  const out = [];
  const ctx = { sections: sections || {} };
  for (const section of schema) {
    const errors = sectionValidationErrors(section, (sections && sections[section.id]) || {}, ctx);
    for (const error of errors) out.push({ ...error, sectionId: section.id, sectionTitle: section.title });
  }
  return out;
}

// `org` supplies the provider block — business name, phone, email, address.
// Those used to be schema defaults with the company name written into them,
// which is why two businesses could not use the same file.
//
// Stamped onto the report at creation, not read live at render. A report is a
// record of what was said on the day: if the office phone changes next year,
// last year's report must keep showing the number that was on it when it was
// signed.
function defaultValuesForSection(section, org) {
  // Both blocks, merged. The provider block is the business; the inspector
  // block is the person signing. A SWMS needs a field from each on the same
  // page, and there is no reason a schema should have to know which of the
  // two an orgField came from — only that it is a fact about who is doing
  // the work, kept in one place so two documents cannot disagree.
  const provider = (org && typeof org.provider === 'function') ? org.provider() : (org || {});
  const inspector = (org && typeof org.inspector === 'function') ? org.inspector() : {};
  const source = { ...provider, ...inspector };
  const values = {};
  for (const field of section.fields) {
    if (field.orgField) {
      values[field.id] = source[field.orgField] || '';
      continue;
    }
    if (field.default !== undefined) values[field.id] = field.default;
  }
  return values;
}

// BUMP THIS whenever a field is added, removed, renamed, or has its options
// or required-ness changed in either schema.
//
// A finalized report is a compliance document, and its meaning depends on the
// questions that were on screen when the technician answered them. Without a
// version stamped on each report, editing this file silently reinterprets
// every report ever written: a renamed field reads as blank, a removed one
// disappears from the PDF, a new required field makes old reports look
// incomplete. Stamping the version doesn't migrate anything — it makes the
// mismatch visible instead of silent, which is the part that matters when
// someone disputes a finding years later.
//
// History:
//   1 — first versioned release (termite + pest treatment schemas as shipped)
//   2 — sections renamed and reordered summary-first, both schemas
//   3 — pest treatment: added jobCategory; equipmentUsed changed from free
//       text to a picklist; ppeUsed options replaced with graded PPE
//   4 — termite: added durableNoticePhotos; pest treatment: targetPests
//       options expanded (German Cockroaches, Bird Lice / Mites, Possum,
//       Birds, Ticks) — both found comparing against Formitize's real forms
//   5 — termite: added treePhotos and treeAssessmentNotes to Conducive
//       Conditions, for the AI tree-species/termite-susceptibility identifier
//   6 — termite: added generalPhotos to Client Details, a catch-all AI
//       sorts into the right section/field on Generate Form
//   7 — termite action plan: added termiteSpecies and standardApplied to the
//       basis, and optionsConsidered, systemLimitations, expectedServiceLife,
//       occupantRequirements and durableNoticeCommitted to proposed works.
//       All AS 3660 expectations the plan recorded nowhere: which termite
//       (the method cannot be justified without it), what else was offered,
//       what the system does NOT protect against, and the service life of
//       the treated zone as a fact separate from the commercial warranty
//   8 — termite inspection: photos made mandatory (photoRequired) for live
//       termites, nest, damage, borers, durable notice, fungal decay, water
//       leaks, high moisture and obstructions outside the living space; new
//       photo fields liveTermitesPhotos, waterLeakPhotos, moisturePhotos and
//       fungalDecayPhotos; "<field>NoPhotoReason" records why one could not
//       be taken
//   9 — termite inspection: weather is required and offers one-tap answers
//       (quickPicks). `askWith` added to four questions: it only says which
//       fields share a screen in the Finish step and changes no answer
//  10 — gap fill against AS 3660.2-2017 (read in full, 23 Nov 2026), all four
//       termite documents. Inspection: time required (cl 3.4.1); special
//       inspection purpose and exclusions (3.3.3); invasive work and the
//       owner's prior permission, tools used, specialist tools recommended
//       (3.3.2.2, 3.5); samples in alcohol (3.4.3); species, potential for
//       damage and where, required when termites or workings are found
//       (3.4.1, 3.4.3); labelled protection period of a past treatment
//       (3.4.4); bridging attachments, garden beds, stored timber and timber
//       in the ground (2.5.1, 3.4.4), answered by the walk; three water leak
//       options. Action plan, certificate and monitoring record: see
//       termite-management-schemas.js. Field visibility gains `includes`
//       for tick lists.
//  11 — general pest treatment (v207, Formitize comparison): "What did you
//       do about it?" (riskActions) is required once a risk other than
//       "Nothing of concern" is ticked (`requiredWhenTicked`). No field
//       added, removed or renamed; the internal notes no longer print.
//  12 — certificate of installation and service record (v212, Formitize
//       comparison). Certificate: the system installed decides which
//       installation, slab and notice questions show (`systems`); a bait
//       install no longer answers the chemical zone's. Added the fill point
//       table (reticFillPointTable; the reticFillPoints paragraph is retired
//       for new certificates, `retiredIn`) and the bait station counts
//       (baitStationCounts); the physical system's name and method is
//       required when a physical system is ticked. Service record: fill point
//       rows on The Refill (refillFillPoints); the total mix is checked as a
//       number of litres. No other document changed (SCHEMA_CHANGED_DOCUMENTS).
//  13 — termite action plan (v214, Formitize comparison): a new page,
//       Options and Prices (`actions`): "What the owner needs to do" and
//       "What we will do" tick lists, and priced option lines with the
//       client's yes or no to each (priceOptions, plan-options.js). The
//       quoted amount is worked out from the options when there are any
//       (`quoteFromOptions`). All of it optional and added only: a plan
//       signed before 13 never shows the page (`hiddenOnOlder`) and is not
//       told its questions changed (SCHEMA_CHANGED_WHEN). No other document
//       changed.
//  14 — every document (v218, the 30-user test). Tal's rule: starting
//       answers are for descriptions only, never findings. Questions whose
//       answer is a finding, a recommendation, the report type, the property
//       type, an interval, a warranty or a "nothing left untreated"
//       statement lost their starting answer, so they are asked (some became
//       required for it, `requiredSince`). Intervals offer 1 and 9 months
//       on the certificate, the plan and the inspection's works page. No
//       warranty hides its conditions (`showIfSince`). The monitoring record
//       checks "no activity in any station" against the station rows
//       (`rowsCheck`) and asks the colony status when there is activity. The
//       plan offers every warranty condition the inspection offers. All of
//       it is gated by the signature, so a report signed before 14 opens,
//       prints and checks as it was signed and is not told its questions
//       changed (SCHEMA_CHANGED_DOCUMENTS[14] is empty). A test walks every schema
//       ("Starting answers ... descriptions only").
//  15 — v226 (bug hunt on v225). Inspection: the five building questions
//       (type, height, walls, floor, roof) lost their starting answers and
//       are asked; height and roof became required for it (`requiredSince`).
//       Action plan: "A durable notice will be installed" lost its starting
//       "Yes". Monitoring record: a station row marked "Bait taken" or "Bait
//       exhausted" also stops "No termite activity in any station"
//       (`rowsCheck.statusSince`), and a station row can hold more than one
//       result ("Termite activity, Bait taken"). All of it is gated by the
//       signature like set 14 (SCHEMA_CHANGED_DOCUMENTS[15] is empty).
//       The product lists on termite documents offer termite products only
//       (`termiteProducts`); a row already holding another keeps it.
//  16 — v243. Certificate of Installation: "Builder's plan, marked up" on
//       the System Diagram page (plan-markup.js), and the diagram itself is
//       not needed once that plan is there (`requiredUnless`). Only added:
//       a certificate signed before 16 never shows or prints it (`since`),
//       so for a signed report no document's questions changed
//       (SCHEMA_CHANGED_DOCUMENTS[16] is empty).
const SCHEMA_VERSION = 16;

// v212: which documents each question set changed, from 12 on. A signed
// report is told its questions changed only when its own document's did, so
// a general pest report signed under 11 is not warned about a change to the
// certificate. A set not listed here (11 and before) counts as changing every
// document, which is what the warning always assumed.
const SCHEMA_CHANGED_DOCUMENTS = {
  12: ['termite_certificate', 'termite_monitoring', 'termite_service_record'],
  13: ['termite_action_plan'],
  // v218: set 14 took starting answers away and added rules that are off
  // on a report signed before it (requiredSince, showIfSince, rowsCheck.since,
  // formerLabel), and only added choices. A signed report's questions read as
  // they did, so for a signed report no document's questions changed.
  14: [],
  // v226: set 15 took starting answers away and widened one check, all off
  // on a report signed before it. Same as 14 for a signed report.
  15: [],
  // v243: set 16 only added the builder's plan to the certificate, never
  // shown on one signed before it.
  16: [],
};
// v212 review: within a document, the records a set changed. Set 12 changed
// the service record's Refill page only, so a station visit (bait stations,
// a chemical zone check) signed under 11 is not told its questions changed.
// Read with the record in hand; without one, the whole document counts.
function refillPageShows(record) {
  const schema = (typeof window !== 'undefined' && window.TERMITE_MONITORING_SCHEMA) || [];
  const page = schema.find((s) => s && s.id === 'reticRefill');
  return page ? isSectionVisible(page, record) : true;
}
// v214: set 13 only ADDED to the plan (a page a plan signed before 13 never
// shows, `hiddenOnOlder`), so a signed plan's own questions did not change
// and it is not told they did.
const SCHEMA_CHANGED_WHEN = {
  12: { termite_monitoring: refillPageShows, termite_service_record: refillPageShows },
  13: { termite_action_plan: () => false },
};
function questionSetChangedFor(documentType, stamped, current, record) {
  const from = Number(stamped);
  const to = Number(current == null ? SCHEMA_VERSION : current);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return false;
  const doc = documentType || 'timber_pest_inspection';
  for (let v = from + 1; v <= to; v++) {
    const changed = SCHEMA_CHANGED_DOCUMENTS[v];
    if (!changed) return true;
    if (!changed.includes(doc)) continue;
    const when = record && SCHEMA_CHANGED_WHEN[v] ? SCHEMA_CHANGED_WHEN[v][doc] : null;
    if (!when || when(record)) return true;
  }
  return false;
}

window.REPORT_SCHEMA = REPORT_SCHEMA;
window.REPORT_SCHEMA_VERSION = SCHEMA_VERSION;
// Section-level visibility.
//
// A FIELD's showIf names a sibling in its own section. A SECTION's names a
// field in a different one, so it carries that section's id too — which is
// the whole point: the action-plan half of a timber pest inspection is
// decided by an answer given back in Findings, and the subfloor page of a
// safety statement by an answer given back in "What This Job Involves".
//
// A condition that names nothing is treated as hidden rather than shown.
// These sections appear because somebody answered a question; appearing by
// default, before it has been answered, would put a blank proposal in front
// of every inspection.
//
// Lives here rather than in report.js because it is schema logic and has no
// idea what a report is — which is what lets a Safe Work Method Statement use
// exactly this instead of a second copy that drifts.
function isSectionVisible(section, record) {
  const cond = section && section.showIf;
  if (!cond) return true;
  const values = (record && record.sections && record.sections[cond.section]) || {};
  const value = values[cond.field];
  if (Array.isArray(cond.oneOf)) return cond.oneOf.includes(value);
  // `unless` (v210 review): shown unless that answer is given, so it is also
  // shown before the question is answered. The service record's station
  // pages show for every system except a reticulation system, and from the
  // start, as they always did.
  if (Object.prototype.hasOwnProperty.call(cond, 'unless')) return value !== cond.unless;
  if (Object.prototype.hasOwnProperty.call(cond, 'equals')) return value === cond.equals;
  if (Object.prototype.hasOwnProperty.call(cond, 'notEquals')) {
    return value !== undefined && value !== '' && value !== cond.notEquals;
  }
  return false;
}

// v212: a section with its questions fitted to one report. A question that
// follows the system installed (`systems`) and sits in a different section
// from that answer gets the answer put on it (`_chosen`), so isFieldVisible
// can decide with only its own section's values in hand. On a report signed
// under an earlier question set, the v212 rules are off for it (`_rulesOff`)
// and a question newer than the signature with no answer is left off
// (`_predates`), the same as its print. Fields are copied, never changed in
// place; a section that needs none of this is handed back as it is.
function resolveSection(section, record) {
  if (!section || !Array.isArray(section.fields) || !record) return section;
  const signedUnder = record.finalizedAt ? (Number(record.schemaVersion) || 0) : Infinity;
  const sections = record.sections || {};
  const mine = sections[section.id] || {};
  let changed = false;
  const fields = section.fields.map((f) => {
    let out = f;
    const copy = () => { if (out === f) { out = { ...f }; changed = true; } return out; };
    const ruleSince = f.systems ? Number(f.systems.since) || 0 : (f.retiredIn ? Number(f.retiredIn) : 0);
    if (ruleSince && signedUnder < ruleSince) copy()._rulesOff = true;
    if (f.systems && f.systems.section && f.systems.section !== section.id && !out._rulesOff) {
      const answer = (sections[f.systems.section] || {})[f.systems.field];
      copy()._chosen = Array.isArray(answer) ? answer.slice() : undefined;
    }
    if (f.since && signedUnder < Number(f.since) && isBlankAnswer(mine[f.id])) copy()._predates = true;
    // v212 review: a check or a label newer than the signature is not used on
    // that report. `rangeSince: N`: the number check began with set N (an old
    // refill record's "About 240 L through all points" went yellow).
    // `formerLabel: { label, before: N }`: the label the question printed
    // under before set N, so an old signed report prints as it was signed.
    if (f.range && f.rangeSince && signedUnder < Number(f.rangeSince)) copy().range = undefined;
    if (f.retiredIn && !isBlankAnswer(mine[f.id])) copy()._heldRetired = true;
    if (f.formerLabel && f.formerLabel.label && signedUnder < Number(f.formerLabel.before)) copy().label = f.formerLabel.label;
    // v218 (30-user test): rules newer than the signature are not used on
    // that report, so a report signed under v217 opens, prints and stays
    // green exactly as it was signed. `requiredSince: N`: required from set
    // N (a question that lost its starting answer). `showIfSince: N`: hidden
    // by its showIf from set N (warranty conditions with no warranty).
    // `rowsCheck.since`: the check against another page's rows began then.
    if (f.requiredSince && signedUnder < Number(f.requiredSince)) { const c = copy(); c.required = false; c._requiredOff = true; }
    if (f.showIfSince && f.showIf && signedUnder < Number(f.showIfSince)) copy().showIf = undefined;
    if (f.rowsCheck && f.rowsCheck.since && signedUnder < Number(f.rowsCheck.since)) copy().rowsCheck = undefined;
    // v226: `rowsCheck.statusSince: { value: N }`: a row result that began
    // counting with set N. Not counted on a report signed before it.
    else if (f.rowsCheck && f.rowsCheck.statusSince && Array.isArray(f.rowsCheck.status)) {
      const keep = f.rowsCheck.status.filter((v) => !(f.rowsCheck.statusSince[v] && signedUnder < Number(f.rowsCheck.statusSince[v])));
      if (keep.length !== f.rowsCheck.status.length) copy().rowsCheck = { ...f.rowsCheck, status: keep };
    }
    // v226 (APPR-2): a future date before the visit's own is refused from
    // set 15; a report signed before it checks as it was signed.
    if (f.future && f.type === 'date' && signedUnder < FUTURE_ORDER_SINCE) copy()._noOrderCheck = true;
    return out;
  });
  return changed ? { ...section, fields } : section;
}

// The schema as the technician actually sees it. Everything that counts
// sections — the list, the finalize check, validation and the PDF — works
// from this, so a hidden section cannot block finalizing or print blank.
// v212: each section's questions fitted to this report (resolveSection).
// v214: `hiddenOnOlder` on a section newer than the report's signature
// (`since`) leaves it off that report while it holds nothing, on screen as
// well as in print: a plan signed before Options and Prices existed reads
// exactly as it was signed.
function predatesBlank(section, record) {
  if (!section || !section.hiddenOnOlder || !section.since || !record || !record.finalizedAt) return false;
  const signedUnder = Number(record.schemaVersion) || 0;
  if (signedUnder >= Number(section.since)) return false;
  const values = (record.sections && record.sections[section.id]) || {};
  return !Object.keys(values).some((k) => !isBlankAnswer(values[k]));
}
function visibleSchema(schema, record) {
  return (schema || []).filter((s) => isSectionVisible(s, record) && !predatesBlank(s, record)).map((s) => resolveSection(s, record));
}

// Which sections an answer to THIS field decides. Derived from the schema's own
// showIf conditions rather than written out by hand beside each field, so the
// warning below cannot drift from what the sections actually do.
function sectionsGatedBy(schema, sectionId, fieldId) {
  return (schema || []).filter((s) => s.showIf
    && s.showIf.section === sectionId && s.showIf.field === fieldId);
}

// One plain sentence saying what answering this question can add, for the
// technician to read BEFORE choosing — or '' when the field decides nothing.
//
// The surprise this exists for happens at the dropdown, not afterwards: one
// answer in Findings opens two more sections (a proposal and a warranty) and
// the first anybody knew was a longer list. Naming it where the choice is made
// is the only point at which it can still change what somebody picks.
//
// Written from the field's own options so it reads "Any answer except
// “Adequate…”" rather than listing three long answers, and falls back to naming
// the answers when that would be misleading.
function describeGate(field, gatedSections) {
  const gated = gatedSections || [];
  if (!field || !gated.length) return '';
  const listOf = (secs) => {
    const t = secs.map((s) => s.title);
    return t.length > 1 ? `${t.slice(0, -1).join(', ')} and ${t[t.length - 1]}` : t[0];
  };
  // v210 review: pages shown `unless` an answer is given are taken away by
  // it (the service record's station pages, for a reticulation system), and
  // the same answer may bring its own page in their place.
  const has = (c, k) => Object.prototype.hasOwnProperty.call(c, k);
  const taken = gated.filter((s) => has(s.showIf, 'unless'));
  if (taken.length) {
    const answer = taken[0].showIf.unless;
    const brought = gated.filter((s) => !has(s.showIf, 'unless') && s.showIf.equals === answer);
    return `Answering “${answer}” takes away: ${listOf(taken)}${brought.length ? `, and adds: ${listOf(brought)}` : ''}.`;
  }
  const named = listOf(gated);

  // All gated sections are decided by the same condition in this schema; the
  // first one describes it.
  const cond = gated[0].showIf;
  const options = Array.isArray(field.options) ? field.options : [];

  if (Array.isArray(cond.oneOf)) {
    const others = options.filter((o) => !cond.oneOf.includes(o));
    // "Any answer except X" is true and short when one or two answers leave the
    // sections out; otherwise name the answers that add them.
    if (options.length && others.length && others.length <= 2) {
      return `Any answer except “${others.join('” or “')}” adds: ${named}.`;
    }
    return `Answering “${cond.oneOf.join('” or “')}” adds: ${named}.`;
  }
  if (Object.prototype.hasOwnProperty.call(cond, 'equals')) {
    return `Answering “${cond.equals}” adds: ${named}.`;
  }
  if (Object.prototype.hasOwnProperty.call(cond, 'notEquals')) {
    return `Any answer except “${cond.notEquals}” adds: ${named}.`;
  }
  return '';
}

// Which Australian Standard an inspection report is written to (v153).
// Tal, 16 Nov 2026: Scope is written to AS 3660.2 (termite management in and
// around existing buildings). A pre-purchase inspection keeps AS 4349.3
// (timber pest inspections), because that is the report a buyer's solicitor
// or lender expects. Decided by the Inspection Classification answer; a
// report with no answer yet is a regular AS 3660.2 inspection.
const INSPECTION_STANDARDS = {
  as3660: {
    code: 'as3660',
    cite: 'AS 3660.2-2017',
    title: 'Termite Inspection Report',
    coverLine: 'In Accordance with AS 3660.2-2017',
    typeLine: 'Termite Inspection in accordance with AS 3660.2-2017',
  },
  as4349: {
    code: 'as4349',
    cite: 'AS 4349.3-2010',
    title: 'Timber Pest Inspection Report',
    coverLine: 'In Accordance with AS 4349.3-2010 and AS 3660.2-2017',
    typeLine: 'Pre-purchase Timber Pest Inspection in accordance with AS 4349.3-2010',
  },
};
function inspectionStandard(report) {
  const sections = (report && report.sections) || {};
  // The question is in Client Details (section 1).
  const answer = String((sections.clientDetails || {}).inspectionClassification || '');
  return /^pre-purchase/i.test(answer) ? INSPECTION_STANDARDS.as4349 : INSPECTION_STANDARDS.as3660;
}

window.ReportSchemaUtils = { inspectionStandard, INSPECTION_STANDARDS,
  sectionsGatedBy, describeGate,
  isFieldVisible, isSectionVisible, visibleSchema,
  computeSectionStatus, defaultValuesForSection, YES_NO,
  fieldValidationErrors, sectionValidationErrors, reportValidationErrors,
  photoRequiredNow, noPhotoReason, noPhotoReasonKey,
  requiredByTicks, formerDefaultFor,
  // v212
  resolveSection, systemsAllow, questionSetChangedFor, SCHEMA_CHANGED_DOCUMENTS,
};
