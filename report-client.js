// ===========================================================================
// report-client.js - the client's report (v167). A PREVIEW.
//
// The same inspection report-print.js prints, laid out for the person who paid
// for it: a cover that answers "what did you find, and what do I do now",
// then each finding with its photographs, then what was and was not
// inspected, then the detail, the agreement and the terms.
//
// NOTHING SENDS THIS YET. Export, email and the client page still use
// report-print.js. This is offered beside them on the report screen (a
// preview, and the PDF exactly as it would be emailed) so the two can be
// compared on a real report before one replaces the other. Everything is
// wired (v188): setting LIVE to true below switches all three over for the
// documents supports() names, once Tal has approved the wording.
//
// WORDING. Every sentence about a finding is written out in full below, taken
// from the question on the form, and keeps the "found at the time of
// inspection" framing the terms rely on. Nothing is generated. An answer
// nobody gave prints nothing: this layout never states a "No" that was not
// recorded, and never prints a dash for a question that was left alone.
//
// It only READS a report. Text goes through escapeHtml; stored images
// (logo, signature, sketch) through HtmlSafe.imageSrc.
//
// EXPOSES: window.ReportClient = { supports, glance, actions, cleared,
//   conduciveFound, buildHtml, open, renderPreviewButton, fmtDate, fmtTime,
//   dueBy, SAID, STYLE }
// TESTS: tests/run-tests.js - "Client report" group.
// ===========================================================================
(() => {
  'use strict';

  const { escapeHtml, toast } = window.Common;

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

  // '2026-11-12' -> '12 Nov 2026'. Anything else is returned as it was, never
  // guessed at: a date typed by hand on an old report must not be mangled.
  function fmtDate(iso) {
    const m = DATE.exec(String(iso == null ? '' : iso));
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return String(iso == null ? '' : iso);
    return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  }

  // v231: the line kept at signing (StandardCheck.printedLine), read from the
  // report itself so it prints even if standard-check.js did not load.
  function standardLine(report) {
    const sc = report && report.finalizedAt && report.sections && report.sections.standardCheck;
    return sc && sc.complete === true && typeof sc.line === 'string' ? sc.line.trim() : '';
  }

  // '08:00' -> '8:00 am', '13:30' -> '1:30 pm'. '' when it is not a time.
  function fmtTime(hhmm) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm == null ? '' : hhmm));
    if (!m || Number(m[1]) > 23) return '';
    const h = Number(m[1]);
    return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? 'am' : 'pm'}`;
  }

  // 'November 2027' for an inspection on 2026-11-12 with '12 months'. ''
  // when either half is missing.
  function dueBy(iso, interval) {
    const m = DATE.exec(String(iso == null ? '' : iso));
    const months = parseInt(String(interval == null ? '' : interval), 10);
    if (!m || !Number.isFinite(months) || months <= 0) return '';
    const total = (Number(m[1]) * 12) + (Number(m[2]) - 1) + months;
    return `${LONG_MONTHS[total % 12]} ${Math.floor(total / 12)}`;
  }

  const str = (v) => String(v == null ? '' : v).trim();
  const list = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
  const lower = (s) => str(s).toLowerCase();
  const joinAnd = (arr) => (arr.length <= 1 ? arr.join('') : `${arr.slice(0, -1).join(', ')} and ${arr[arr.length - 1]}`);
  // The areas named in "Restricted access" (v198). The walk writes a fixed
  // line per area ("Roof void: could not be accessed…"); anything typed by
  // hand that names no area still counts, as "areas with restricted access".
  function restrictedNames(a) {
    if (!a || a.restrictedAccess !== 'Yes') return [];
    const out = [];
    for (const line of str(a.restrictedAccessDetails).split('\n')) {
      const m = /^\s*(roof void|roof space|subfloor|sub-floor)\b/i.exec(line);
      if (m) out.push(/^roof/i.test(m[1]) ? 'the roof void' : 'the subfloor');
    }
    return out.length ? [...new Set(out)] : ['areas with restricted access'];
  }
  const sec = (report, id) => ((report && report.sections && report.sections[id]) || {});
  const where = (v) => { const l = list(v).map(lower); return l.length ? ` Where: ${joinAnd(l)}.` : ''; };

  // ---------- The sentences ----------
  // One statement for each Yes and each No, from the question the technician
  // answered. Changing any of these changes what a client is told: treat
  // them as wording, not as code.
  //
  // v205: approved by Tal on 1 Dec 2026 ("the wording should be based on
  // Australian Standards and other pest control industry standard advice",
  // then "make the changes"). Every sentence rests on AS 3660.2-2017,
  // AS 4349.3-2010 or state government advice (QBCC "Termite management
  // systems", April 2024; WA Building and Energy "Termites and your home",
  // October 2025); the basis for each is in the Claude doc "Client report
  // wording for approval". A "No" says "visible", because both Standards
  // describe a visual inspection. The live-termite "No" is the protected
  // sentence and is never changed. Mould has no "No": it is outside the
  // scope of a timber pest inspection, so its absence is not reported.
  const SAID = {
    live: {
      yes: 'Live termites were found at the time of inspection.',
      no: 'No live termites were found at the time of inspection.',
    },
    nest: {
      yes: 'A termite nest was found at the time of inspection.',
      no: 'No termite nest was found at the time of inspection.',
    },
    workings: {
      yes: 'Evidence of termite workings or damage was found at the time of inspection. Damage may extend beyond what can be seen.',
      no: 'No visible evidence of termite workings or damage was found at the time of inspection.',
    },
    borers: {
      yes: 'Evidence of borers of seasoned timber was found at the time of inspection. Damage may extend beyond what can be seen.',
      no: 'No visible evidence of borers of seasoned timber was found at the time of inspection.',
    },
    decay: {
      yes: 'Evidence of fungal decay (wood rot) was found at the time of inspection.',
      no: 'No visible evidence of fungal decay was found at the time of inspection.',
    },
    leaks: {
      yes: 'Water leaks were found at the time of inspection. Damp conditions attract termites, so leaks should be repaired promptly.',
      no: 'No visible water leaks were found at the time of inspection.',
    },
    moisture: {
      yes: 'High moisture readings were found at the time of inspection. Excess moisture attracts termites and fungal decay; its cause should be found and fixed.',
      no: 'No high moisture readings were recorded where tested at the time of inspection.',
    },
    mould: {
      yes: 'Mould was seen at the time of inspection. Mould is outside the scope of a timber pest inspection; it is noted because it points to excess moisture, which attracts termites.',
      no: '',
    },
    priorTreatment: {
      yes: 'Evidence of a previous termite treatment was found. Chemical treatments have a limited life: the durable notice or the installer\'s records give the expected life and when to inspect next.',
      no: 'No visible evidence of a previous termite treatment was found.',
    },
    notice: {
      yes: 'A durable notice was found at the time of this inspection. It records the termite management system installed, when it was installed, and how often it should be inspected.',
      no: 'No durable notice was found at the time of this inspection. If a termite management system has been installed, ask the owner or installer for its details.',
    },
    hazard: {
      yes: 'Timber pest damage was found that may make part of the building unsafe. Keep people away from the affected area and have it assessed by a licensed builder or structural engineer.',
      no: 'No visible timber pest damage presenting a major safety hazard was found at the time of inspection.',
    },
  };
  const said = (key, answer) => (answer === 'Yes' ? SAID[key].yes : answer === 'No' ? SAID[key].no : '');

  // The conditions that make termite attack more likely, as found. Each is
  // { id, name, said, details, photos }: `said` is the form's own question
  // turned into a statement, `details` is what the inspector wrote.
  function conduciveFound(report) {
    const c = sec(report, 'conducive');
    const out = [];
    const add = (when, id, name, saidText, details, photos) => {
      if (when) out.push({ id, name, said: saidText, details: str(details), photos: photos || '' });
    };
    const leakAreas = list(c.waterLeakAreas).map(lower);
    add(c.waterLeaksFound === 'Yes', 'leaks', 'Water leaks', SAID.leaks.yes,
      [leakAreas.length ? `Where: ${joinAnd(leakAreas)}.` : '', str(c.waterLeakDetails)].filter(Boolean).join(' '), 'waterLeakPhotos');
    add(c.tankDrainageWorkNeeded === 'Yes', 'tank', 'Water tank overflow drainage',
      'The water tank overflow drains against or near the building. Pipe it away from the walls: damp soil attracts termites.', c.tankDetails);
    add(c.highMoistureFound === 'Yes', 'moisture', 'High moisture readings', SAID.moisture.yes,
      [str(c.moistureDetails), str(c.moistureMeterType) ? `Meter used: ${str(c.moistureMeterType)}.` : ''].filter(Boolean).join(' '), 'moisturePhotos');
    const decayAreas = list(c.fungalDecayAreas).map(lower);
    add(c.fungalDecayFound === 'Yes', 'decay', 'Fungal decay', SAID.decay.yes,
      [decayAreas.length ? `Where: ${joinAnd(decayAreas)}.` : '', str(c.fungalDecayLocation), str(c.fungalDecayComments)].filter(Boolean).join(' '), 'fungalDecayPhotos');
    add(c.mouldFound === 'Yes', 'mould', 'Mould', SAID.mould.yes, c.mouldDetails);
    // v205: each condition says why it matters and what to do, from AS 3660.2
    // cl 3.4.4 and 2.5.1, the QBCC advisory notes (75 mm below weep holes,
    // 75 mm of slab edge, 25 mm gaps, what shields do) and WA Building and
    // Energy's homeowner checklist. Approved by Tal, 1 Dec 2026.
    add(c.siteDrainage === 'Inadequate', 'siteDrainage', 'Site drainage',
      'Site drainage appears to be generally inadequate. Water pooling against the building attracts termites; drainage should carry it away.', c.siteDrainageDetails);
    add(c.subfloorDrainage === 'Inadequate', 'subfloorDrainage', 'Subfloor drainage',
      'Subfloor drainage appears to be generally inadequate. A damp subfloor attracts termites and fungal decay.', c.subfloorDrainageDetails);
    add(c.ventilation === 'Inadequate', 'ventilation', 'Subfloor ventilation',
      'At the time of inspection, subfloor ventilation appeared to be inadequate. Poor airflow keeps the subfloor damp, which attracts termites and fungal decay: keep vents clear and unblocked.', c.ventilationDetails);
    add(c.antCappingCondition === 'Inadequate', 'antCapping', 'Termite shields (ant capping)',
      'Termite shields (ant capping) appear to be inadequate. Shields do not stop termites; they make them build out in the open where an inspection can see them, so gaps, rust or damage defeat them.', c.antCappingDetails);
    add(c.weepHolesClear === 'No', 'weepHoles', 'Weep holes',
      'Weep holes are not clear and visible. Keep at least 75 mm between the bottom of the weep holes and any garden bed, soil or paving, so termite entry can be seen.', c.weepHoleDetails);
    add(c.externalTimbers === 'Inadequate', 'externalTimbers', 'Structural timber exposed to the weather',
      'The fitness for purpose of visible structural timber exposed to the weather appears to be inadequate. Weathered, damp timber is open to fungal decay and termite attack.', c.externalTimberDetails);
    add(c.slabEdgeComplies === 'No', 'slabEdge', 'Slab edge inspection zone',
      'The slab edge inspection zone does not fully comply: it is not exposed and clear all round. Keep at least 75 mm of the slab edge visible and clear of soil, paving, plants and render, so termite entry can be seen.',
      [str(c.slabEdgeDetails), str(c.slabEdgeComments)].filter(Boolean).join(' '));
    // v177: the conditions AS 3660.2 cl 3.4.4 and 2.5.1 name.
    add(c.bridgingFound === 'Yes', 'bridging', 'Structures built against the building',
      'A structure or fitting is built against the building with no clear gap, which can hide a way in for termites. Leave a gap of at least 25 mm; where that cannot be done, the area needs inspecting more often, as the inspector advises.',
      [list(c.bridgingItems).length ? `What: ${joinAnd(list(c.bridgingItems).map(lower))}.` : '', str(c.bridgingDetails)].filter(Boolean).join(' '));
    add(c.gardenBedsAgainstWall === 'Yes', 'gardenBeds', 'Garden beds against the walls',
      'Garden beds, mulch, raised soil or plants are built up against the building. Keep them clear of the walls and below the weep holes and vents, so termite entry can be seen.', c.gardenBedsDetails);
    add(c.storedTimberFound === 'Yes', 'storedTimber', 'Timber and goods stored against the building',
      'Timber, firewood or other goods are stored under or against the building. Keep goods away from the walls, and store firewood and timber off the ground, covered and away from the building.', c.storedTimberDetails);
    add(c.timberInGroundFound === 'Yes', 'timberInGround', 'Timber in the ground',
      'Stumps, dead wood or timber in contact with the ground is close to the building. These feed termites: remove dead trees and stumps, and use treated timber or metal stirrups for posts in the ground.', c.timberInGroundDetails);
    add(c.otherConduciveFound === 'Yes', 'other', 'Other conditions',
      'Other conducive conditions were found.', c.otherConduciveDetails, 'otherConducivePhotos');
    return out;
  }

  // ---------- At a glance ----------
  // [{ id, tone: 'good' | 'warn' | 'bad', title, text }], in the order a
  // client asks them. A question nobody answered is left out.
  function glance(report) {
    const f = sec(report, 'findings');
    const c = sec(report, 'conducive');
    const a = sec(report, 'access');
    const out = [];

    if (f.liveTermitesFound === 'Yes') out.push({ id: 'live', tone: 'bad', title: 'Live termites', text: SAID.live.yes + where(f.liveTermitesAreas) });
    else if (f.liveTermitesFound === 'No') out.push({ id: 'live', tone: 'good', title: 'Live termites', text: SAID.live.no });

    if (f.nestFound === 'Yes') out.push({ id: 'nest', tone: 'bad', title: 'Termite nest', text: SAID.nest.yes });

    if (f.workingsFound === 'Yes') {
      const sev = str(f.damageSeverity);
      out.push({ id: 'workings', tone: 'bad', title: 'Termite workings or damage',
        text: SAID.workings.yes + where(f.workingsAreas) + (sev ? ` The damage appears to be ${lower(sev)}.` : '') });
    } else if (f.workingsFound === 'No') {
      out.push({ id: 'workings', tone: 'good', title: 'Termite workings or damage', text: SAID.workings.no });
    }

    if (f.majorSafetyHazard === 'Yes') out.push({ id: 'hazard', tone: 'bad', title: 'Safety hazard', text: SAID.hazard.yes });
    if (f.borersFound === 'Yes') out.push({ id: 'borers', tone: 'warn', title: 'Borers', text: SAID.borers.yes + where(f.borerAreas) });

    const conds = conduciveFound(report);
    if (conds.length) {
      out.push({ id: 'conducive', tone: 'warn', title: 'Conditions that attract termites',
        text: `${conds.length} found: ${joinAnd(conds.map((x) => lower(x.name)))}.` });
    } else if (c.waterLeaksFound === 'No' && c.highMoistureFound === 'No' && c.fungalDecayFound === 'No') {
      out.push({ id: 'conducive', tone: 'good', title: 'Conditions that attract termites',
        text: 'No water leaks, high moisture readings or fungal decay were found in the areas inspected.' });
    }

    if (a.hinderedObstructions === 'Yes' || a.restrictedAccess === 'Yes') {
      // v198: an area that could not be entered at all (the walk's roof void
      // or subfloor line) is named here too. It used to list only the
      // "hindered" areas, so a sealed roof void was missing from the one
      // line a client reads while furniture inside was named.
      const areas = [...new Set([...list(a.hinderedAreas).map(lower), ...restrictedNames(a)])];
      out.push({ id: 'access', tone: 'warn', title: 'Areas we could not inspect',
        text: `Parts of the property could not be fully inspected${areas.length ? `: ${joinAnd(areas)}` : ''}. Timber pests may be present in areas that could not be inspected.` });
    } else if (a.hinderedObstructions === 'No' && a.restrictedAccess === 'No') {
      out.push({ id: 'access', tone: 'good', title: 'Areas we could not inspect', text: 'No obstructions or restricted areas were recorded at the time of inspection.' });
    }

    const status = str(f.managementSystemStatus);
    if (status) {
      out.push({ id: 'protection', tone: /^Adequate/.test(status) ? 'good' : 'warn', title: 'Termite protection in place',
        text: `${status}.${said('notice', f.durableNoticeFound) ? ` ${said('notice', f.durableNoticeFound)}` : ''}` });
    }

    const risk = str(f.susceptibility).toUpperCase();
    if (risk) {
      out.push({ id: 'risk', tone: risk === 'LOW' ? 'good' : risk === 'HIGH' ? 'bad' : 'warn', title: 'Risk of termite attack',
        text: `In our opinion, the susceptibility of this property to termite attack is ${risk.charAt(0)}${risk.slice(1).toLowerCase()}.` });
    }
    return out;
  }

  // ---------- What to do now ----------
  // Only what the inspector recorded, most urgent first. Their own comment
  // follows the fixed sentence, in their words.
  function actions(report) {
    const f = sec(report, 'findings');
    const a = sec(report, 'access');
    const c = sec(report, 'clientDetails');
    const out = [];
    const withNote = (sentence, note) => (str(note) ? `${sentence} ${str(note)}` : sentence);
    // v205 wording, approved 1 Dec 2026 (basis in the wording doc).
    if (f.majorSafetyHazard === 'Yes') out.push(withNote('Keep people away from the affected area and have it assessed by a licensed builder or structural engineer.', f.majorSafetyHazardDetails));
    // WA Building and Energy: no household sprays, no removing infested timber.
    if (f.liveTermitesFound === 'Yes') out.push('Leave the termites and their workings undisturbed: no household sprays and no removing timber, so they can be treated where they are.');
    if (f.treatmentRecommended === 'Yes') out.push(withNote('A termite treatment carried out to AS 3660.2 is recommended. Ask for a written termite management proposal before any work starts.', f.treatmentComments));
    if (/management plan proposed/.test(str(f.managementSystemStatus))) out.push('A termite management plan is proposed. See "Proposed termite management" in this report.');
    // AS 3660.2 cl 3.3.2.2 (e)(v): the owner's permission first.
    if (a.invasiveRecommended === 'Yes') out.push(withNote('An invasive inspection is recommended. It means cutting, drilling or removing parts of the building to see inside, and needs the owner\'s written permission first.', a.invasiveComments));
    if (a.highRiskAreas === 'Yes') out.push(withNote('Arrange safe access to the high-risk areas that could not be inspected, and have them inspected: timber pests can be present there unseen.', a.highRiskDetails));
    const conds = conduciveFound(report);
    if (conds.length) out.push(`Attend to the ${conds.length === 1 ? 'condition' : `${conds.length} conditions`} listed under "Conditions that attract termites". Fixing them lowers the risk of termite attack.`);
    const every = str(f.reinspectionInterval);
    if (every) {
      const by = dueBy(c.inspectionDate, every);
      // AS 3660.2 cl 3.3.2.2: at least every 12 months.
      out.push(`AS 3660.2 calls for an inspection at least every 12 months, and more often where the risk is high. We recommend a full inspection and written report every ${every}.${by ? ` The next is due by ${by}.` : ''}`);
    }
    return out;
  }

  // What was looked for and not found: the "No" answers, as sentences.
  function cleared(report) {
    const f = sec(report, 'findings');
    const c = sec(report, 'conducive');
    return [
      said('live', f.liveTermitesFound === 'No' ? 'No' : ''),
      said('nest', f.nestFound === 'No' ? 'No' : ''),
      said('workings', f.workingsFound === 'No' ? 'No' : ''),
      said('borers', f.borersFound === 'No' ? 'No' : ''),
      said('hazard', f.majorSafetyHazard === 'No' ? 'No' : ''),
      said('priorTreatment', f.priorTreatmentEvidence === 'No' ? 'No' : ''),
      said('notice', f.durableNoticeFound === 'No' ? 'No' : ''),
      said('leaks', c.waterLeaksFound === 'No' ? 'No' : ''),
      said('moisture', c.highMoistureFound === 'No' ? 'No' : ''),
      said('decay', c.fungalDecayFound === 'No' ? 'No' : ''),
      // No mould line (v205): mould is outside the scope of a timber pest
      // inspection (AS 4349.3), so its absence is not reported.
    ].filter(Boolean);
  }

  // Which reports this layout knows how to set out. The other documents
  // (treatment record, plan, certificate, monitoring) keep the current print
  // until they are done the same way.
  function supports(job, report) {
    if (!job || job.jobType !== 'termite' || !report) return false;
    const type = report.documentType || 'timber_pest_inspection';
    return type === 'timber_pest_inspection';
  }

  // ---------- The document ----------
  // Every rule is under .cr-root (v188), because the emailed PDF is drawn
  // inside the app's own page: unscoped, "body" and "h2" here restyled the
  // app behind it for as long as the PDF took to make.
  const STYLE = `
    .cr-root,.cr-root *{box-sizing:border-box;}
    .cr-root{color:#1c2a23;font-family:-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:14.5px;line-height:1.5;text-align:left;}
    .cr-root .sheet{max-width:820px;margin:0 auto;background:#fff;padding:28px 32px 40px;}
    .cr-root.cr-pdf .sheet{max-width:none;padding:0;}
    .cr-root .bar{max-width:820px;margin:0 auto;padding:10px 32px;background:#fff8e1;border-bottom:1px solid #e6d9a8;font-size:13px;display:flex;gap:12px;align-items:center;justify-content:space-between;}
    .cr-root .bar button{font:inherit;font-weight:600;padding:8px 14px;border-radius:8px;border:1px solid #b9c2bc;background:#fff;cursor:pointer;}
    .cr-root .cr-head{display:flex;align-items:center;gap:14px;padding-bottom:12px;border-bottom:3px solid var(--brand,#0a6b37);}
    .cr-root .cr-logo{max-height:64px;max-width:200px;}
    .cr-root .cr-biz{font-weight:700;font-size:18px;line-height:1.2;color:var(--brand-text,inherit);}
    .cr-root .cr-kind{color:#5d6d63;font-size:13px;}
    .cr-root .cr-cover{display:block;width:100%;max-height:300px;object-fit:cover;border-radius:8px;margin:16px 0 4px;}
    .cr-root h1{font-size:24px;line-height:1.25;margin:14px 0 2px;color:inherit;}
    .cr-root .cr-when{color:#5d6d63;margin:0 0 2px;}
    .cr-root h2{font-size:17px;margin:26px 0 8px;padding-bottom:4px;border-bottom:1px solid #dfe4e0;page-break-after:avoid;color:inherit;}
    .cr-root h3{font-size:15px;margin:0 0 4px;color:inherit;}
    .cr-root p{margin:0 0 8px;}
    .cr-root .glance{list-style:none;margin:0;padding:0;}
    .cr-root .glance li{display:flex;gap:10px;padding:8px 0;border-bottom:1px solid #eef1ee;page-break-inside:avoid;}
    .cr-root .glance strong{display:block;}
    .cr-root .dot{flex:none;width:12px;height:12px;border-radius:50%;margin-top:5px;}
    .cr-root .dot-good{background:#1f8a4c;} .cr-root .dot-warn{background:#d98a00;} .cr-root .dot-bad{background:#c0392b;}
    .cr-root .todo{margin:0;padding-left:22px;} .cr-root .todo li{margin:0 0 6px;}
    .cr-root .note{color:#5d6d63;font-size:12.5px;}
    .cr-root .finding{border:1px solid #dfe4e0;border-left:4px solid #c0392b;border-radius:8px;padding:12px 14px;margin:0 0 12px;}
    .cr-root .finding.warn{border-left-color:#d98a00;} .cr-root .finding.info{border-left-color:#8a968f;}
    .cr-root .conds{list-style:none;margin:0;padding:0;}
    .cr-root .conds li{padding:6px 0;border-bottom:1px solid #eef1ee;page-break-inside:avoid;}
    .cr-root .conds li:last-child{border-bottom:none;padding-bottom:0;}
    .cr-root .conds strong{display:block;}
    .cr-root .said{white-space:pre-wrap;overflow-wrap:anywhere;}
    .cr-root .photos{margin-top:10px;}
    .cr-root .photo-row{display:flex;gap:10px;margin-bottom:10px;page-break-inside:avoid;}
    .cr-root .photo-row:last-child{margin-bottom:0;}
    .cr-root .photos figure{margin:0;flex:0 0 calc(50% - 5px);min-width:0;}
    .cr-root.cr-pdf .cr-cover{max-height:230px;}
    .cr-root .photos img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:6px;border:1px solid #dfe4e0;}
    /* v222: html2canvas, which draws the PDF, does not know object-fit: it
       stretched every photo to the 4:3 box, so a portrait one came out
       squashed. In the PDF each photo is drawn whole at its own shape, as
       wide as its half of the row allows and no taller than a 4:3 one. */
    .cr-root.cr-pdf .photo-row{align-items:flex-start;}
    .cr-root.cr-pdf .photos img{width:auto;height:auto;max-width:100%;max-height:248px;aspect-ratio:auto;margin:0;}
    .cr-root figcaption{font-size:12px;color:#5d6d63;margin-top:3px;}
    .cr-root .clear{margin:0;padding-left:22px;} .cr-root .clear li{margin:0 0 3px;}
    .cr-root .facts{width:100%;border-collapse:collapse;font-size:13.5px;}
    .cr-root .facts th{width:38%;text-align:left;font-weight:600;color:#5d6d63;vertical-align:top;padding:5px 10px 5px 0;}
    .cr-root .facts td{padding:5px 0;white-space:pre-wrap;overflow-wrap:anywhere;}
    .cr-root .facts tr{border-bottom:1px solid #eef1ee;page-break-inside:avoid;}
    .cr-root .sig{display:block;max-width:260px;border:1px solid #dfe4e0;margin-top:6px;}
    .cr-root .sig-label{font-size:12px;color:#5d6d63;margin:8px 0 0;}
    .cr-root .sketch{display:block;max-width:100%;border:1px solid #dfe4e0;border-radius:6px;}
    .cr-root .terms{font-size:12px;color:#33413a;}
    .cr-root .terms .empty-hint{display:none;}
    .cr-root .break{page-break-before:always;}
    /* Sections that come from report-print.js (the walk, the amendments). */
    /* v221: the older layout's bars carry the brand ink inline now (white on a
       dark brand colour). Here the bar has no background, so the heading
       keeps the page's own text colour, or it printed white on white. */
    .cr-root .section{margin:0 0 12px;} .cr-root .section-head{background:none !important;padding:0;color:inherit !important;}
    .cr-root .section-head h2{color:inherit;}
    .cr-root .field{padding:6px 0;} .cr-root .field-label{font-weight:600;font-size:13px;color:#5d6d63;} .cr-root .field-value{font-size:13.5px;}
    .cr-root .product-pdf-table,.cr-root .amendments-table{width:100%;border-collapse:collapse;font-size:12.5px;margin-top:6px;}
    .cr-root .product-pdf-table th,.cr-root .product-pdf-table td,.cr-root .amendments-table th,.cr-root .amendments-table td{border:1px solid #dfe4e0;padding:5px 7px;text-align:left;vertical-align:top;}
    .cr-root .product-pdf-table th,.cr-root .amendments-table th{background:#f4f6f4;}
  `;
  // Only in the report's own window, never inside the app.
  const PAGE_STYLE = `
    body{margin:0;background:#eef1ee;}
    @media print{body{background:#fff;} .cr-root .sheet{max-width:none;padding:0;} .no-print{display:none !important;}}
  `;

  // The words printed at the foot of every page, where the browser can do it.
  function pageRule(address, when) {
    const css = (s) => str(s).replace(/[\\"\n\r]/g, ' ');
    return `@page{size:A4;margin:14mm 14mm 18mm;`
      + `@bottom-left{content:"${css(address)}${when ? ` \\00B7  ${css(when)}` : ''}";font-size:9pt;color:#5d6d63;}`
      + `@bottom-right{content:"Page " counter(page) " of " counter(pages);font-size:9pt;color:#5d6d63;}}`;
  }

  function buildHtml(job, report, opts) {
    const o = opts || {};
    const captions = o.captions || new Map();
    const urls = Array.isArray(o.trackedUrls) ? o.trackedUrls : [];
    // v222: each photo this layout would print that has no picture on this
    // device yet (ReportPrint.photosLeftOut, asked before a send).
    const miss = Array.isArray(o.missing) ? o.missing : null;
    const noPicture = (photos) => { if (miss && Array.isArray(photos)) miss.push(...photos.filter((p) => p && typeof p === 'object' && !p.blob)); };
    const U = window.ReportSchemaUtils;
    const P = window.ReportPrint;
    const std = (U && U.inspectionStandard) ? U.inspectionStandard(report) : null;
    // v226 (OWN-7): a signed report's own name and logo (ReportPrint.issuedBy).
    const issued = P && P.issuedBy ? P.issuedBy(report) : null;
    const org = { ...(window.Org ? window.Org.provider() : {}), ...(issued && report.finalizedAt && issued.name ? { providerName: issued.name } : {}) };
    const logo = issued ? (issued.logo ? window.HtmlSafe.imageSrc(issued.logo) : '')
      : (window.Org && window.Org.logo ? window.HtmlSafe.imageSrc(window.Org.logo()) : '');
    const client = sec(report, 'clientDetails');
    const prop = sec(report, 'property');
    const f = sec(report, 'findings');
    const c = sec(report, 'conducive');
    const a = sec(report, 'access');
    const insp = sec(report, 'inspector');
    const agr = sec(report, 'agreement');
    const ack = sec(report, 'acknowledgement');
    const e = escapeHtml;

    const figures = (photos, fallback) => {
      const usable = (Array.isArray(photos) ? photos : []).filter((p) => p && p.blob);
      noPicture(photos);
      if (!usable.length) return '';
      const one = (p) => {
        const url = URL.createObjectURL(p.blob);
        urls.push(url);
        const cap = captions.get(p.sourceId) || captions.get(p.id) || fallback || '';
        return `<figure><img src="${url}" alt="">${cap ? `<figcaption>${e(cap)}</figcaption>` : ''}</figure>`;
      };
      // In pairs (v188): a pair is what the PDF keeps together on a page. One
      // photograph kept whole inside a grid left a hole beside it.
      let rows = '';
      for (let i = 0; i < usable.length; i += 2) rows += `<div class="photo-row">${usable.slice(i, i + 2).map(one).join('')}</div>`;
      return `<div class="photos">${rows}</div>`;
    };
    const para = (text) => (str(text) ? `<p class="said">${e(str(text))}</p>` : '');
    const facts = (rows) => {
      const kept = rows.filter(([, v]) => (Array.isArray(v) ? v.length : str(v)));
      if (!kept.length) return '';
      return `<table class="facts">${kept.map(([k, v]) => `<tr><th>${e(k)}</th><td>${e(Array.isArray(v) ? v.join(', ') : str(v))}</td></tr>`).join('')}</table>`;
    };
    const image = (cls, dataUrl, label) => {
      const src = window.HtmlSafe.imageSrc(dataUrl);
      if (!src) return '';
      // Label and picture are one unit, so a page never ends between them.
      return `<div class="cr-keep">${label ? `<p class="sig-label">${e(label)}</p>` : ''}<img class="${cls}" src="${src}" alt="${e(label || '')}"></div>`;
    };

    const address = str(client.propertyAddress) || str(job && job.address);
    const when = [fmtDate(client.inspectionDate), fmtTime(client.inspectionTime)].filter(Boolean);
    const title = std ? std.title : 'Termite Inspection Report';

    // ---- cover ----
    const coverPhoto = (Array.isArray(prop.propertyPhotos) ? prop.propertyPhotos : []).find((p) => p && p.blob);
    // The cover is the first property photo: missing when that one has no picture.
    const firstCover = (Array.isArray(prop.propertyPhotos) ? prop.propertyPhotos : []).find((p) => p && typeof p === 'object');
    if (firstCover) noPicture([firstCover]);
    let coverImg = '';
    if (coverPhoto) { const url = URL.createObjectURL(coverPhoto.blob); urls.push(url); coverImg = `<img class="cr-cover" src="${url}" alt="The property">`; }

    let html = `<div class="cr-head">${logo ? `<img class="cr-logo" src="${logo}" alt="">` : ''}`
      + `<div><div class="cr-biz">${e(org.providerName || '')}</div><div class="cr-kind">${e(title)}</div></div></div>`;
    html += coverImg;
    html += `<h1>${e(address || (job && job.name) || '')}</h1>`;
    html += `<p class="cr-when">${when.length ? `Inspected ${e(when.join(' at '))}. ` : ''}${e(std ? std.coverLine : '')}${std ? '.' : ''}</p>`;
    if (str(client.clientName)) html += `<p class="cr-when">Prepared for ${e(str(client.clientName))}.</p>`;

    const lines = glance(report);
    if (lines.length) {
      html += `<div class="cr-keep"><h2>At a glance</h2><ul class="glance">${lines.map((l) => `<li><span class="dot dot-${l.tone}"></span><span><strong>${e(l.title)}</strong>${e(l.text)}</span></li>`).join('')}</ul></div>`;
    }
    const todo = actions(report);
    if (todo.length) html += `<div class="cr-keep"><h2>What to do now</h2><ol class="todo">${todo.map((t) => `<li class="said">${e(t)}</li>`).join('')}</ol></div>`;
    html += `<p class="note" style="margin-top:14px">This page is a summary. The full report follows, with its terms and conditions, and should be read with it.</p>`;
    // v205: the limit of a visual inspection (AS 3660.2 cl 3.3.2.2; AS 4349.3).
    html += `<p class="note">This was a visual inspection of the areas that could be safely reached on the day. It cannot see inside walls, floors or other hidden spaces.</p>`;
    if (str(insp.inspectorName)) {
      html += `<p class="note">Inspector: ${e(str(insp.inspectorName))}${str(insp.inspectorLicence) ? `, licence ${e(str(insp.inspectorLicence))}` : ''}${org.providerName ? `, for ${e(org.providerName)}` : ''}.</p>`;
    }

    // ---- what we found ----
    let found = '';
    // A finding with no photographs is kept whole on one page (v188); one
    // with photographs breaks between its pairs of pictures.
    const findingBox = (tone, heading, body) => {
      const keep = body.includes('class="photos"') ? '' : ' cr-keep';
      return `<div class="finding${tone === 'bad' ? '' : ` ${tone}`}${keep}"><h3>${e(heading)}</h3>${body}</div>`;
    };
    const block = (tone, heading, body) => { found += findingBox(tone, heading, body); };
    // v207 (Formitize comparison): every AS 3660.2 answer Scope asks for is
    // printed where it belongs, once answered: samples beside the live
    // termites, the potential for hidden damage beside the workings, the
    // protection period beside the previous treatment, and the rest in the
    // inspection details and the "could not inspect" part below. They were
    // asked (several are required) and left out of the client's copy.
    if (f.liveTermitesFound === 'Yes') {
      block('bad', 'Live termites', `<p>${e(SAID.live.yes + where(f.liveTermitesAreas))}</p>`
        + facts([['Species', f.termiteSpecies], ['Potential for associated damage', f.riskOfAssociatedDamage],
          ['Samples collected for identification', f.samplesCollected]])
        + para(f.liveTermitesLocation) + figures(f.liveTermitesPhotos, 'Live termites'));
    }
    if (f.nestFound === 'Yes') block('bad', 'Termite nest', `<p>${e(SAID.nest.yes)}</p>${para(f.nestLocation)}${figures(f.nestPhotos, 'Termite nest')}`);
    if (f.workingsFound === 'Yes') {
      block('bad', 'Termite workings or damage', `<p>${e(SAID.workings.yes + where(f.workingsAreas))}</p>`
        + para(f.evidenceDetails) + facts([['Damage appears to be', f.damageSeverity], ['Potential for hidden damage', f.workingsDamagePotential]])
        + para(f.findingsAdditionalComments) + figures(f.damagePhotos, 'Termite workings or damage'));
    }
    if (f.majorSafetyHazard === 'Yes') block('bad', 'Safety hazard', `<p>${e(SAID.hazard.yes)}</p>${para(f.majorSafetyHazardDetails)}`);
    if (f.borersFound === 'Yes') {
      block('warn', 'Borers of seasoned timber', `<p>${e(SAID.borers.yes + where(f.borerAreas))}</p>`
        + facts([['Borer type', f.borerType], ['Activity appears to be', f.borerActivity], ['Damage appears to be', f.borerDamageSeverity]])
        + figures(f.borerPhotos, 'Borer damage'));
    }
    if (f.priorTreatmentEvidence === 'Yes') {
      block('info', 'Previous termite treatment', `<p>${e(SAID.priorTreatment.yes)}</p>`
        + facts([['Evidence found', list(f.priorTreatmentDescription)], ['Protection period of the past treatment', f.priorTreatmentProtectionPeriod]])
        + para(f.priorTreatmentComments));
    }
    if (f.durableNoticeFound === 'Yes') {
      block('info', 'Durable notice', `<p>${e(SAID.notice.yes)}</p>`
        + facts([['Date of treatment', f.durableNoticeDate]]) + para(f.durableNoticeDetails) + figures(f.durableNoticePhotos, 'Durable notice'));
    }
    if (str(f.existingManagementSystem) || str(f.managementSystemStatus)) {
      block('info', 'Termite management system', para(f.existingManagementSystem) + facts([['Assessment', f.managementSystemStatus]]));
    }
    if (str(f.treatmentComments) && f.treatmentRecommended !== 'Yes') block('info', 'Treatment', para(f.treatmentComments));
    if (str(f.otherTimberPestsObserved)) {
      block('info', 'Other timber pests observed', `<p class="note">Outside the scope of the Standard, noted as a duty to warn.</p>${para(f.otherTimberPestsObserved)}`);
    }
    const general = figures(f.findingsPhotos, '');
    const none = cleared(report);
    html += `<h2 class="break cr-found">What we found</h2>${found || '<p>No findings were recorded that need your attention.</p>'}${general}`;
    if (none.length) html += `<h3 style="margin-top:14px">Looked for and not found</h3><ul class="clear">${none.map((s) => `<li>${e(s)}</li>`).join('')}</ul>`;

    // ---- conditions ----
    const conds = conduciveFound(report);
    html += `<h2>Conditions that attract termites</h2>`;
    if (conds.length) {
      // One with photographs or the inspector's own words gets a box of its
      // own; the rest, a single sentence each, share one list (v188: ten
      // one-line boxes filled two pages).
      const hasPhotos = (x) => x.photos && Array.isArray(c[x.photos]) && c[x.photos].some((p) => p && p.blob);
      const full = conds.filter((x) => str(x.details) || hasPhotos(x));
      const brief = conds.filter((x) => !full.includes(x));
      // A condition whose photos have none of their pictures here yet is
      // listed in a line; its photos would be printed once they come down.
      for (const x of brief) if (x.photos) noPicture(c[x.photos]);
      html += full.map((x) => findingBox('warn', x.name, `<p>${e(x.said)}</p>${para(x.details)}${x.photos ? figures(c[x.photos], x.name) : ''}`)).join('');
      if (brief.length) {
        html += `<div class="finding warn cr-keep">${full.length ? `<h3>${brief.length === 1 ? 'Also found' : `Also found (${brief.length})`}</h3>` : ''}`
          + `<ul class="conds">${brief.map((x) => `<li><strong>${e(x.name)}</strong>${e(x.said)}</li>`).join('')}</ul></div>`;
      }
    } else {
      html += `<p>None were recorded.</p>`;
    }
    const treeFigures = figures(c.treePhotos, 'Trees near the property');
    if (str(c.treeAssessmentNotes) || treeFigures) {
      html += findingBox('info', 'Trees near the property', `${para(c.treeAssessmentNotes)}${treeFigures}`);
    }
    html += figures(c.conducivePhotos, '');

    // ---- inspected, and not ----
    if (P && P.buildWalkHtml) html += P.buildWalkHtml(job, report);
    html += `<h2>What we could not inspect</h2>`;
    const blocked = facts([
      ['Areas hindered', list(a.hinderedAreas)],
      ['Inside', list(a.interiorObstructions)],
      ['Outside', list(a.exteriorObstructions)],
      ['Subfloor', list(a.subfloorObstructions)],
      ['Roof void', list(a.roofVoidObstructions)],
      ['Other', a.otherHinderedDetails],
      ['Restricted access', a.restrictedAccess === 'Yes' ? (str(a.restrictedAccessDetails) || 'Yes') : ''],
      ['High risk areas needing access', a.highRiskAreas === 'Yes' ? (str(a.highRiskDetails) || 'Yes') : ''],
      ['Invasive inspection', a.invasiveRecommended === 'Yes' ? `Recommended. ${str(a.invasiveComments)}`.trim() : ''],
    ]);
    html += blocked
      ? `<p>Timber pests and damage may be present in areas that could not be inspected.</p>${blocked}`
      : `<p>No obstructions or restricted areas were recorded.</p>`;
    // v207: the specialist inspection answer (thermal camera, radar, dog).
    html += facts([
      ['Specialist inspection recommended (thermal camera, termite radar or detector dog)', a.specialistToolsRecommended === 'Yes'
        ? `Yes. ${str(a.specialistToolsDetails)}`.trim() : a.specialistToolsRecommended],
    ]);
    html += figures(a.obstructionPhotos, 'Obstruction') + figures(a.accessPhotos, '');

    // ---- sketch ----
    const sketch = image('sketch', sec(report, 'siteSketch').sketchImage);
    if (sketch) html += `<h2>Site sketch</h2>${sketch}`;

    // ---- proposed works, when the form raised them ----
    const works = sec(report, 'proposedWorks');
    const warranty = sec(report, 'worksWarranty');
    // v218 (30-user test, B28): with no warranty offered nothing prints under
    // "To keep the warranty valid" (an answer left from before the period was
    // changed included). A report signed before set 14 prints as signed.
    const signedUnder = report && report.finalizedAt ? (Number(report.schemaVersion) || 0) : Infinity;
    const noWarranty = warranty.warrantyPeriod === 'No warranty offered' && signedUnder >= 14;
    const worksFacts = facts([
      ['Management method proposed', list(works.managementMethod)],
      ['Extent of treatment', works.treatmentExtent],
      ['Areas to be treated', list(works.areasToTreat)],
      ['Drilling of hard surfaces', works.drillingRequired === 'Yes' ? (str(works.drillingDetail) || 'Yes') : works.drillingRequired],
      ['Products proposed', (Array.isArray(works.productsProposed) ? works.productsProposed : []).map((p) => str(p && p.productName)).filter(Boolean)],
      ['Areas that cannot be treated', works.untreatableAreas],
      ['Limitations of the proposed system', works.systemLimitations],
      ['Estimated time on site', works.estimatedDuration],
      ['What the occupants must do on the day', works.occupantRequirements],
      ['Warranty period offered', warranty.warrantyPeriod],
      ['To keep the warranty valid', noWarranty ? [] : list(warranty.warrantyConditions)],
      ['First inspection after the works', warranty.reinspectionAfterWorks],
      ['Anything else', warranty.worksNotes],
    ]);
    if (worksFacts && /management plan proposed/.test(str(f.managementSystemStatus))) {
      html += `<h2>Proposed termite management</h2>${worksFacts}${image('sketch', works.worksSketch)}`;
    }

    // ---- the detail ----
    // v207: a special inspection's purpose and what it left out (asked only
    // for one), invasive work only when some was done (with the owner's
    // permission), and the tools.
    const special = /^Special inspection/.test(str(client.inspectionClassification));
    const invasive = a.invasivePerformed === 'Yes';
    html += `<h2 class="break">The property and this inspection</h2>` + facts([
      ['Client', client.clientName],
      ['Property inspected', address],
      ['Inspection date', fmtDate(client.inspectionDate)],
      ['Inspection time', fmtTime(client.inspectionTime)],
      ['Weather', client.weather],
      ['People present', list(client.peoplePresent)],
      ['Inspection type', client.inspectionClassification],
      ['Purpose of this special inspection', special ? client.specialInspectionPurpose : ''],
      ['What this special inspection left out', special ? client.specialInspectionExclusions : ''],
      ['Invasive inspection carried out', invasive ? 'Yes' : ''],
      ["Owner's permission for the invasive work", invasive ? a.invasivePermission : ''],
      ['Permission given by, and making good', invasive ? a.invasivePermissionBy : ''],
      ['Inspection tools carried, and used where needed', list(a.toolsUsed)],
      ['The front of the dwelling faces', prop.facade],
      ['Site topography', prop.topography],
      ['Type of structure', prop.structureType],
      ['Height', prop.structureHeight],
      ['Wall construction', prop.wallConstruction],
      ['Floor type', prop.floorType],
      ['Roof frame and covering', prop.roofConstruction],
      ['Furnishing', prop.furnishingStatus],
      ['Occupancy', prop.occupancyStatus],
      ['Comments', prop.propertyComments],
    ]);

    // v233: the business's own questions that print (report-templates.js),
    // from the form frozen into the report when it was started. A report
    // started without one has none, and prints exactly as before.
    const RT = window.ReportTemplates;
    const RU = window.ReportUI;
    const own = RT && RT.ownAnswersForPrint && RT.stampOf && RT.stampOf(report) && RU && RU.schemaFor
      ? RT.ownAnswersForPrint(RU.schemaFor(job && job.jobType, report), report) : [];
    if (own.length) {
      const ownFacts = facts(own.filter((r) => !r.photos).map((r) => [r.label, r.value]));
      const ownPhotos = own.filter((r) => r.photos).map((r) => figures(r.photos, r.label)).join('');
      if (ownFacts || ownPhotos) html += `<h2>More from this inspection</h2>${ownFacts}${ownPhotos}`;
    }

    html += `<h2>Our agreement</h2>` + facts([
      ['Inspection provider', org.providerName],
      ['ABN', org.providerAbn],
      ['Licence', org.providerLicence],
      ['Address', org.providerAddress],
      ['Phone', org.providerPhone],
      ['Email', org.providerEmail],
      ['Inspection requested', std ? std.typeLine : ''],
      ['Client agreement', agr.agreementStatus],
      ['Reason there is no signed agreement', agr.agreementStatus === 'No client agreement' ? agr.noAgreementReason : ''],
      ['Accepted by', agr.agreementAcceptedBy],
      ['Date agreed', fmtDate(agr.agreementAcceptedAt)],
      ['Access limitations agreed beforehand', agr.agreedAccessLimitations],
    ]) + image('sig', agr.agreementSignature, "Client's signature on the agreement");

    // v214: the business's own terms, or those frozen at signing (report-terms.js).
    // v218 (B16): the client's copy: Scope's note to the business is taken
    // out of the HTML (it was only hidden here by a style).
    if (P && (P.termsFor || P.termsHtmlFor)) {
      const terms = P.clientTermsFor ? P.clientTermsFor(report, job) : (P.termsFor ? P.termsFor(report, job) : P.termsHtmlFor(report));
      html += `<h2>Terms and conditions</h2><div class="terms">${terms}</div>`;
    }

    html += `<h2>Signed</h2>` + facts([
      ['Inspector', insp.inspectorName],
      ['Licence', insp.inspectorLicence],
      ['Phone', insp.inspectorPhone],
      ['Signed on behalf of', org.signedOnBehalfOf],
      ['Date', fmtDate(insp.signatureDate)],
    ]) + image('sig', insp.inspectorSignature, "Inspector's signature");
    // v231: the Standard check's line, only as it was kept when the report
    // was signed with nothing missing (standard-check.js). Styled inline, so
    // a report signed before v231 prints byte for byte as it did.
    const checked = standardLine(report);
    if (checked) html += `<p class="cr-std-checked" style="margin:8px 0 0;font-size:12px;color:#4a5a52;">${escapeHtml(checked)}</p>`;
    const ackFacts = facts([
      ['Client acknowledgement', ack.ackStatus],
      ['Note', ack.ackStatus === 'Client not on site' ? ack.ackNotSignedNote : ''],
      ['Client', ack.clientAckName],
      ['Date', fmtDate(ack.clientAckDate)],
    ]);
    if (ackFacts) html += ackFacts + image('sig', ack.clientSignature, "Client's signature");

    // v207: with the job, so a change to an office-only field is left out.
    if (P && P.buildAmendmentsAppendixHtml) html += P.buildAmendmentsAppendixHtml(report, job);
    return html;
  }

  // Where each filed photo was taken, by the photo it came from: the walk
  // files an Issue's photo under its spot ("Hot Water System").
  async function captionsFor(jobId) {
    const map = new Map();
    try {
      for (const cap of await window.DB.getCaptures(jobId)) {
        if (cap && cap.id && str(cap.zone)) map.set(cap.id, str(cap.zone));
      }
    } catch (err) { /* captions are a nicety; the report still prints */ }
    return map;
  }

  // ---------- Switched on? ----------
  // ON since v205 (1 Dec 2026): Tal approved the fixed sentences above
  // ("make the changes", after rebasing them on the Standards). Export, the
  // emailed PDF and the copy on the client's page now use this layout for
  // the timber pest inspection; the other documents keep report-print.js
  // (supports()). Setting this back to false is the whole way back:
  // report-print.js asks isLive() before printing anything.
  const LIVE = true;
  function isLive(job, report) { return LIVE && supports(job, report); }

  const titleFor = (report) => {
    const U = window.ReportSchemaUtils;
    return (U && U.inspectionStandard) ? U.inspectionStandard(report).title : 'Termite Inspection Report';
  };
  const addressFor = (job, report) => str(sec(report, 'clientDetails').propertyAddress) || str(job && job.address);

  // The whole document for its own window. `preview` adds the yellow bar
  // saying it is not what clients get yet.
  // v226 (OWN-7): a signed report in the colour it was signed in.
  function brandVarsFor(report) {
    const P = window.ReportPrint;
    if (P && P.issuedBy) return P.issuedBy(report).vars;
    return window.Org && window.Org.brandVars ? window.Org.brandVars() : '';
  }

  function pageHtml(job, report, o) {
    const opts = o || {};
    const client = sec(report, 'clientDetails');
    const bar = `<div class="bar no-print">${opts.preview ? '<span>Preview of the new client layout. Reports are still sent in the current layout.</span>' : '<span></span>'}`
      + `<button type="button" data-print>Print / Save as PDF</button></div>`;
    return `<!DOCTYPE html><html lang="en-AU"><head><meta charset="utf-8">`
      + `<meta name="viewport" content="width=device-width, initial-scale=1">`
      + `<title>${escapeHtml(titleFor(report))}</title><style>${STYLE}${PAGE_STYLE}${pageRule(addressFor(job, report), fmtDate(client.inspectionDate))}</style></head><body>`
      + `<div class="cr-root" style="${brandVarsFor(report)}">${bar}<div class="sheet">${buildHtml(job, report, { captions: opts.captions })}</div></div></body></html>`;
  }

  // Opens the report in its own window, the way Export does. Opened first,
  // filled second: a window opened after an await is treated as a pop-up.
  // v218 (B18): never for a subcontractor (report-print.js says why).
  const subSignedIn = () => !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());
  const subNo = () => (window.ReportPrint && window.ReportPrint.subRefusal ? window.ReportPrint.subRefusal() : 'The business makes the client\'s PDF.');

  async function open(job, report, o) {
    const opts = o || {};
    if (subSignedIn()) { toast(subNo()); return null; }
    const win = window.open('', '_blank');
    if (!win) { toast(opts.preview ? 'Allow pop-ups to see the preview' : 'Allow pop-ups to export the PDF'); return null; }
    const captions = await captionsFor(job.id);
    win.document.write(pageHtml(job, report, { captions, preview: opts.preview }));
    win.document.close();
    window.Common.wirePrint(win);
    return win;
  }

  // The PDF that is emailed and put on the client's page: the same document,
  // drawn inside the app (html2pdf needs it on screen; see report-print.js
  // generateReportPdfBlob for why) and numbered at the foot of every page
  // with the address and the date, which html2pdf cannot do from CSS.
  // The page is drawn at this width. html2pdf copies it into a box as wide as
  // A4 inside the margins (186 mm, about 703 px) and anything wider is cut
  // off, so it must stay under that.
  const PDF_WIDTH = 700;

  // v222: the cover photo is a banner, cropped to fit (object-fit: cover) on
  // screen. html2canvas does not know object-fit and squashed the whole photo
  // into the banner instead, so the PDF's copy is cut to the banner here: the
  // same middle part the screen shows, drawn at the PDF's own scale.
  async function cropCoverForPdf(root) {
    for (const img of root.querySelectorAll('img.cr-cover')) {
      try {
        const r = img.getBoundingClientRect();
        const nw = img.naturalWidth;
        const nh = img.naturalHeight;
        if (!nw || !nh || !r.width || !r.height) continue;
        const box = r.width / r.height;
        const own = nw / nh;
        if (Math.abs(box - own) < 0.01) continue;
        let sx = 0; let sy = 0; let sw = nw; let sh = nh;
        if (own > box) { sw = nh * box; sx = (nw - sw) / 2; } else { sh = nw / box; sy = (nh - sh) / 2; }
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(Math.min(sw, r.width * 2));
        canvas.height = Math.round(canvas.width / box);
        canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        img.src = canvas.toDataURL('image/jpeg', 0.92);
        if (img.decode) await img.decode().catch(() => null);
      } catch (e) {
        console.warn('[report-client] cover photo not cropped:', e.message || e);
      }
    }
  }

  async function generatePdfBlob(job, report, opts) {
    if (subSignedIn()) throw new Error(subNo());
    await window.Common.ensureHtml2pdf();
    const trackedUrls = [];
    const captions = await captionsFor(job.id);
    const overlay = window.Common.pdfSheet(opts);
    const style = document.createElement('style');
    style.textContent = STYLE;
    const root = document.createElement('div');
    root.className = 'cr-root cr-pdf';
    root.style.cssText = `width:${PDF_WIDTH}px;margin:0;background:#fff;${brandVarsFor(report)}`;
    root.innerHTML = `<div class="sheet">${buildHtml(job, report, { captions, trackedUrls })}</div>`;
    overlay.append(style, root);
    document.body.appendChild(overlay);
    try {
      await window.Common.settled(root);
      await cropCoverForPdf(root);
      // The summary has a page to itself only when it fits on one: one that
      // ran onto page 2 left the rest of page 2 empty before "What we found".
      const pagePx = PDF_WIDTH * ((297 - 12 - 16) / (210 - 12 - 12));
      const foundHead = root.querySelector('.cr-found');
      if (foundHead && foundHead.getBoundingClientRect().top - root.getBoundingClientRect().top > pagePx) foundHead.classList.remove('break');
      const footLeft = [addressFor(job, report), fmtDate(sec(report, 'clientDetails').inspectionDate)].filter(Boolean).join('  ·  ');
      const worker = window.html2pdf().set({
        margin: [12, 12, 16, 12],
        filename: 'report.pdf',
        image: { type: 'jpeg', quality: 0.92 },
        html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
        pagebreak: { mode: ['css', 'legacy'], avoid: ['.cr-keep', '.photo-row', '.glance li', '.conds li', '.facts tr', '.sig', '.sig-label', 'h2', 'h3'] },
      }).from(root).toPdf();
      const pdf = await worker.get('pdf');
      const pages = pdf.internal.getNumberOfPages();
      const w = pdf.internal.pageSize.getWidth();
      const h = pdf.internal.pageSize.getHeight();
      for (let i = 1; i <= pages; i++) {
        pdf.setPage(i);
        pdf.setFontSize(8);
        pdf.setTextColor(93, 109, 99);
        // jsPDF's built-in fonts cannot draw every character a name can hold;
        // the address is kept to plain text so the footer never comes out garbled.
        pdf.text(footLeft.replace(/[^\x20-\x7E·]/g, '').slice(0, 110), 12, h - 8);
        pdf.text(`Page ${i} of ${pages}`, w - 12, h - 8, { align: 'right' });
      }
      return pdf.output('blob');
    } finally {
      overlay.remove();
      trackedUrls.forEach((url) => URL.revokeObjectURL(url));
    }
  }

  // The button on the report screen. Built here, not in index.html, so a
  // stale cached page cannot leave half of this behind. Not offered to a
  // subcontractor: what the client receives is the business's to judge.
  function renderPreviewButton({ job, report, anchor }) {
    const old = document.getElementById('client-preview-btn');
    if (old) old.remove();
    const oldPdf = document.getElementById('client-preview-pdf-btn');
    if (oldPdf) oldPdf.remove();
    // Live (v205): Export and the emailed PDF already are this layout, so a
    // "preview" beside them would only be a second way to the same page
    // (usability audit, 1 Dec 2026: ten buttons on a signed report).
    if (LIVE) return;
    if (!anchor || !anchor.parentNode || !supports(job, report)) return;
    if (window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub()) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'client-preview-btn';
    btn.className = 'btn btn-outline full';
    btn.textContent = 'Preview the new report layout (not sent to clients yet)';
    btn.addEventListener('click', () => { open(job, report, { preview: true }).catch((err) => { if (window.ErrorLog) window.ErrorLog.note(err, 'client report: preview'); toast('The preview could not be opened.'); }); });
    anchor.parentNode.insertBefore(btn, anchor.nextSibling);

    // The PDF exactly as it would be emailed (v188), to compare with the one
    // clients get today before switching over.
    const oldSave = document.getElementById('client-preview-pdf-btn');
    if (oldSave) oldSave.remove();
    const save = document.createElement('button');
    save.type = 'button';
    save.id = 'client-preview-pdf-btn';
    save.className = 'link-btn full';
    save.textContent = 'Save the new layout as a PDF, to compare';
    save.addEventListener('click', async () => {
      if (save.disabled) return;
      save.disabled = true;
      const label = save.textContent;
      save.textContent = 'Making the PDF…';
      try {
        const blob = await generatePdfBlob(job, report);
        const name = `${(addressFor(job, report) || 'Report').replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)} - new layout.pdf`;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        toast('PDF saved (new layout)');
      } catch (err) {
        if (window.ErrorLog) window.ErrorLog.note(err, 'client report: save PDF');
        toast('The PDF could not be made: ' + (err.message || err));
      } finally {
        save.disabled = false;
        save.textContent = label;
      }
    });
    btn.parentNode.insertBefore(save, btn.nextSibling);
  }

  window.ReportClient = {
    supports, isLive, LIVE, glance, actions, cleared, conduciveFound, buildHtml, pageHtml, open, generatePdfBlob,
    renderPreviewButton, fmtDate, fmtTime, dueBy, SAID, STYLE,
  };
})();
