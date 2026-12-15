// What a report owes the client about how it was made, and what the
// technician owes the business before it goes (v183, Tal 27 Nov 2026).
//
//   limitationsNotice  The box near the top of an inspection report: what a
//                      visual inspection cannot see, in plain words, then the
//                      areas THIS job actually recorded as blocked or out of
//                      reach. The same layout Tal's Formitize report used (a
//                      summary line pointing at the blocked areas, full terms
//                      later), written in Scope's own words: nothing here is
//                      taken from the Standard or from anyone's report.
//   aiAssisted /       Whether software read the photos or suggested wording
//   aiDisclosure       on this report, and the line that says so beside the
//                      signature. Only printed when it is true, and only
//                      honest because of the sign-off below.
//   signOffStatement   The tick a technician must give before a report can be
//                      signed: they inspected it themselves and checked every
//                      finding. Recorded on the report and in its audit log;
//                      never printed and never shown to the client.
//
// EXPOSES: window.ReportAssurance = { limitationsNotice, aiAssisted,
//   aiDisclosure, signOffStatement, isInspection, LIMITS_GENERAL, retention,
//   KEEP_YEARS, CERTIFICATE_KEEP_YEARS, disagreements, contradictions (v229) }   retention: how long a signed
//   report holds its job back from deletion (3 years, a certificate 10;
//   see the function).
(() => {
  'use strict';

  const str = (v) => (v == null ? '' : Array.isArray(v) ? v.filter(Boolean).join(', ') : String(v)).trim();
  const list = (v) => (Array.isArray(v) ? v.filter((x) => str(x)) : (str(v) ? [str(v)] : []));

  function isInspection(report, job) {
    if (job && job.jobType === 'pest_treatment') return false;
    const doc = (report && report.documentType) || '';
    return doc === '' || doc === 'timber_pest_inspection';
  }

  const LIMITS_GENERAL = 'This was a visual inspection. We looked at everything we could see and safely reach on the day, '
    + 'and tapped and moisture-tested timber where it helped. Nothing was cut into, lifted or moved. That means we could not see '
    + 'inside wall cavities or behind wall and ceiling linings, under carpet, tiles or floating floors, behind furniture, '
    + 'built-in cupboards or stored belongings, or into any space we could not get into safely. Termites, or damage they have '
    + 'done, can be hidden in those places and not be found.';

  // Turns the access answers into short lines a client can read.
  function limitationsNotice(report, job) {
    if (!isInspection(report, job)) return null;
    const s = (report && report.sections) || {};
    const acc = s.access || {};
    const agr = s.agreement || {};
    const areas = [];
    if (acc.hinderedObstructions === 'Yes') {
      const parts = [
        ['Inside', acc.interiorObstructions],
        ['Outside', acc.exteriorObstructions],
        ['Subfloor', acc.subfloorObstructions],
        ['Roof void', acc.roofVoidObstructions],
      ];
      for (const [where, what] of parts) {
        const items = list(what);
        if (items.length) areas.push(`${where}: ${items.join(', ').toLowerCase()}.`);
      }
      // Areas ticked with no detail beside them still say where.
      const named = new Set(parts.filter(([, w]) => list(w).length).map(([w]) => w.toLowerCase()));
      const loose = list(acc.hinderedAreas).filter((a) => a !== 'Other'
        && !named.has(a.replace(/^The /, '').toLowerCase().replace('interior', 'inside').replace('exterior', 'outside')));
      if (loose.length) areas.push(`Partly blocked: ${loose.join(', ').toLowerCase()}.`);
      if (str(acc.otherHinderedDetails)) areas.push(str(acc.otherHinderedDetails));
    }
    if (acc.restrictedAccess === 'Yes' && str(acc.restrictedAccessDetails)) {
      for (const line of str(acc.restrictedAccessDetails).split(/\n+/)) if (line.trim()) areas.push(line.trim());
    }
    if (str(agr.agreedAccessLimitations)) areas.push('Agreed before the inspection: ' + str(agr.agreedAccessLimitations));
    // One mention each, in the order found.
    const seen = new Set();
    const unique = areas.filter((a) => { const k = a.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
    return {
      general: LIMITS_GENERAL,
      areas: unique,
      none: unique.length ? '' : 'Nothing at this property was recorded as blocked or out of reach, but the limits above still apply.',
    };
  }

  // Software read a photo or suggested an answer on this report.
  function aiAssisted(report) {
    if (!report) return false;
    const d = report.aiDraft;
    if (d && ((Array.isArray(d.runs) && d.runs.length) || (d.draftFields && Object.keys(d.draftFields).length))) return true;
    const r = report.aiReview;
    if (r && ((r.kept || 0) + (r.corrected || 0) > 0)) return true;
    const walk = report.sections && report.sections.walkthrough;
    if (walk && walk.results && Object.values(walk.results).some((x) => x && x.ai)) return true;
    return false;
  }

  function aiDisclosure(report) {
    if (!aiAssisted(report)) return '';
    const insp = (report.sections && report.sections.inspector) || {};
    const who = [str(insp.inspectorName), str(insp.inspectorLicence) ? 'licence ' + str(insp.inspectorLicence) : '']
      .filter(Boolean).join(', ');
    return 'This report was prepared with the help of software that read the inspection photos and suggested wording. '
      + `Every finding in it was checked and approved on site by ${who || 'the licensed technician named above'}, who is responsible for it.`;
  }

  // What the technician ticks before signing. Worded for the document: an
  // inspection is looked at, a treatment or an installation is carried out.
  function signOffStatement(report, job) {
    if (isInspection(report, job)) {
      return 'I personally inspected the areas recorded in this report, and I checked every finding against what I saw on site. '
        + 'Anything the software suggested, I confirmed or corrected.';
    }
    return 'I personally carried out (or directly supervised) the work in this report, and I checked every entry in it. '
      + 'Anything the software suggested, I confirmed or corrected.';
  }

  // How long a signed report must be kept before its job can be deleted
  // (Tal, 27 Nov 2026). Every report's terms and the agreement the client
  // signs promise the records are kept for at least three years, so a signed
  // report is held for three years from signing. One with chemicals on it is
  // held by the chemical register's own rule (chem-register.js), with no
  // exceptions.
  //
  // The way out for a report signed by mistake: within a day of signing, and
  // only while it has not been emailed to anyone, it can still be deleted
  // (after a plain warning). After that nobody has relied on it yet.
  //
  // Returns null when nothing holds the report, otherwise
  //   { until, chemical, grace }   grace = deletable now, with the warning.
  //
  // v218 (30-user test, B17): a signed Certificate of Installation is kept
  // for 10 years. Its own terms say a copy is kept by the provider for at
  // least ten years, the system it records is still in the ground, and a
  // conveyancer asks for it years later. A 2021 certificate could be deleted
  // with its job in 2024. (`certificate: true` on what this returns.) While
  // the system is still serviced it is kept longer than that: that check
  // needs the other jobs at the address, so the delete question does it
  // (app.js systemStillServiced).
  const KEEP_YEARS = 3;
  const CERTIFICATE_KEEP_YEARS = 10;
  const GRACE_MS = 24 * 60 * 60 * 1000;
  const isCertificate = (report) => !!report && report.documentType === 'termite_certificate';
  function retention(report, job, nowMs) {
    if (!report || !report.finalizedAt) return null;
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const CR = window.ChemRegister;
    const certificate = isCertificate(report);
    const d = new Date(report.finalizedAt);
    const years = certificate ? CERTIFICATE_KEEP_YEARS : KEEP_YEARS;
    const until = new Date(d.getFullYear() + years, d.getMonth(), d.getDate()).getTime();
    if (CR && CR.isRetained(report, job, now)) {
      const chemUntil = CR.retainedUntil(report, job);
      // Whichever keeps it longer: a certificate's ten years, or the register's.
      if (!(certificate && until > chemUntil)) return { until: chemUntil, chemical: true, grace: false };
    }
    if (now >= until) return null;
    const grace = !report.emailedAt && now - report.finalizedAt < GRACE_MS;
    return certificate ? { until, chemical: false, grace, certificate: true, years } : { until, chemical: false, grace };
  }

  // Answers that contradict each other (v198, ten-user walkthrough). A
  // report was signable that recommended a treatment while saying the
  // termite protection was adequate with no further works, and rated the
  // risk Low with moderate damage logged. Each is a judgement the
  // technician may stand by, so this never blocks: the lines are shown in
  // the sign dialog, to be checked before the tick. Technician-facing only.
  function disagreements(report, job) {
    if (!isInspection(report, job)) return [];
    const s = (report && report.sections) || {};
    const val = (id) => {
      for (const sec of Object.values(s)) if (sec && typeof sec === 'object' && id in sec) return sec[id];
      return undefined;
    };
    const out = [];
    const treat = val('treatmentRecommended');
    const status = str(val('managementSystemStatus'));
    const live = val('liveTermitesFound');
    const damage = val('workingsFound');
    const risk = str(val('susceptibility')).toUpperCase();
    if (treat === 'Yes' && /^Adequate/.test(status)) {
      out.push('A termite treatment is recommended, but the termite management system is marked adequate with no further works proposed.');
    }
    if (live === 'Yes' && treat === 'No') {
      out.push('Live termites were found, but no termite treatment is recommended.');
    }
    if ((live === 'Yes' || damage === 'Yes') && risk === 'LOW') {
      out.push(`${live === 'Yes' ? 'Live termites were' : 'Termite workings or damage was'} found, but the susceptibility to termites is marked Low.`);
    }
    if (live === 'Yes' && /^Adequate/.test(status)) {
      out.push('Live termites were found, but the termite management system is marked adequate.');
    }
    return out;
  }

  // Answers the walk itself contradicts (v229, Option A). Unlike
  // `disagreements` these are not judgements: the walk recorded something
  // the answer says is not there. The study found each of them printing in
  // signed reports ("slab edge clear" beside "mulch over the slab edge").
  // The walk's roll-up no longer writes them (walk-rollup.js), but an answer
  // chosen by hand, or a report begun before v229, can still hold one. Shown
  // on Check and sign in red, each with one tap that puts it right: `fixes`
  // are the changes that tap makes, to fixed answers of the form only.
  // Technician-facing only; never printed.
  function contradictions(report, job) {
    if (!isInspection(report, job)) return [];
    const s = (report && report.sections) || {};
    const c = s.conducive || {};
    const a = s.access || {};
    const f = s.findings || {};
    const results = (s.walkthrough && s.walkthrough.results) || {};
    const issue = (id) => !!results[id] && results[id].r === 'issue';
    const kinds = (id) => (results[id] && Array.isArray(results[id].kinds) ? results[id].kinds : []);
    const has = (v, x) => Array.isArray(v) && v.includes(x);
    const withAdded = (v, x) => (has(v, x) ? v : [...(Array.isArray(v) ? v : []), x]);
    const out = [];

    // 1. The slab edge marked clear, with a slab edge or garden bed Issue.
    // On a timber floor a garden bed alone says nothing about a slab edge.
    if (c.slabEdgeComplies === 'Yes') {
      const timber = ((s.property || {}).floorType) === 'Timber Floor';
      const merged = issue('slabEdgeBeds') && (!timber || kinds('slabEdgeBeds').includes('slab') || !kinds('slabEdgeBeds').length);
      const slabIssue = issue('slabEdge') || merged;
      const beds = !timber && (c.gardenBedsAgainstWall === 'Yes' || issue('gardenBeds'));
      if (slabIssue || beds) {
        out.push({
          id: 'slab-edge',
          text: slabIssue
            ? 'The slab edge is marked clear all round, but an Issue was marked on the slab edge on the walk.'
            : 'The slab edge is marked clear all round, but garden beds or mulch are recorded against the walls.',
          fixLabel: 'Change the slab edge to "No"',
          fixes: [{ sectionId: 'conducive', fieldId: 'slabEdgeComplies', to: 'No' }],
        });
      }
    }

    // 2. "No obstructions", with insulation (or anything else) recorded as one.
    if (a.hinderedObstructions === 'No') {
      const roof = issue('roofObstructions');
      const listed = ['interiorObstructions', 'exteriorObstructions', 'subfloorObstructions', 'roofVoidObstructions']
        .some((id) => Array.isArray(a[id]) && a[id].length);
      if (roof || listed) {
        const fixes = [{ sectionId: 'access', fieldId: 'hinderedObstructions', to: 'Yes' }];
        if (roof) {
          const named = { insulation: 'Insulation', sarking: 'Sarking', ducting: 'Air conditioning ducting' };
          const picked = kinds('roofObstructions').map((k) => named[k]).filter(Boolean);
          let list = a.roofVoidObstructions;
          for (const x of (picked.length ? picked : ['Insulation'])) list = withAdded(list, x);
          fixes.push({ sectionId: 'access', fieldId: 'hinderedAreas', to: withAdded(a.hinderedAreas, 'Roof Void') });
          fixes.push({ sectionId: 'access', fieldId: 'roofVoidObstructions', to: list });
        }
        out.push({
          id: 'obstructions',
          text: roof
            ? 'The report says nothing obstructed the inspection, but insulation, sarking or ducting was marked as an Issue in the roof void.'
            : 'The report says nothing obstructed the inspection, but obstructions are listed.',
          fixLabel: 'Change obstructions to "Yes"',
          fixes,
        });
      }
    }

    // 3. "No previous treatment", with a durable notice found.
    if (f.priorTreatmentEvidence === 'No' && (f.durableNoticeFound === 'Yes' || (results.meterBox && results.meterBox.r === 'ok'))) {
      const fixes = [{ sectionId: 'findings', fieldId: 'priorTreatmentEvidence', to: 'Yes' }];
      if (results.meterBox && results.meterBox.r === 'ok') {
        fixes.push({ sectionId: 'findings', fieldId: 'priorTreatmentDescription', to: withAdded(f.priorTreatmentDescription, 'Treatment sticker in meter box') });
      }
      out.push({
        id: 'prior-treatment',
        text: 'A durable notice was found, but the report says there was no evidence of a previous treatment.',
        fixLabel: 'Change previous treatment to "Yes"',
        fixes,
      });
    }

    // 4. v229 fix (R1-4, R2-3): a timber spot marked Issue on the walk, while
    // live termites, termite damage, borers and decay are all "No". An Issue
    // left with no kind picked answers none of them, and "None found" then
    // recorded No for all, so the signed report printed "Timber pest
    // activity, damage or decay was seen in the fences" beside "No visible
    // evidence of termite workings or damage". Trees are left out: their
    // Issue says only "a concern was noted". The tap takes back those "No"
    // answers, so Check and sign asks each again (the one that was found is
    // answered Yes there); "It is right as it is" keeps them, logged.
    const TIMBER_FOUND = [['findings', 'liveTermitesFound'], ['findings', 'workingsFound'], ['findings', 'borersFound'], ['conducive', 'fungalDecayFound']];
    const allNo = TIMBER_FOUND.every(([sec, fid]) => ((s[sec] || {})[fid]) === 'No');
    const C = window.PhotoChecklists;
    if (allNo && C && C.forJob && job) {
      let items = [];
      try { items = C.forJob(job, null, report.documentType, report) || []; } catch (e) { items = []; }
      const rows = items.filter((i) => i && i.rollup && i.rollup.timber && i.id !== 'trees' && issue(i.id));
      if (rows.length) {
        const names = rows.map((i) => i.label);
        const named = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
        out.push({
          id: 'timber-issue',
          text: `An Issue was marked on ${named} on the walk, but the report says no live termites, termite damage, borers or decay were found.`,
          fixLabel: 'Take back "None found" and answer each',
          fixes: TIMBER_FOUND.map(([sec, fid]) => ({ sectionId: sec, fieldId: fid, to: undefined })),
        });
      }
    }
    return out;
  }

  window.ReportAssurance = {
    limitationsNotice, aiAssisted, aiDisclosure, signOffStatement, isInspection, LIMITS_GENERAL,
    retention, KEEP_YEARS, CERTIFICATE_KEEP_YEARS, disagreements, contradictions,
  };
})();
