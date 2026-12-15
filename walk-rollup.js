// What the walk's ticks mean for the report (v145).
//
// The walk (photo-walk.js) ends every spot as OK, Issue or Not here. This
// turns those into the whole-house answers of the report, so the technician
// does not answer the same thing twice: an Issue on the hot water system IS
// "water leaks found: Yes, hot water relief valve".
//
// Rules, agreed with Tal on 15 Nov 2026 ("Scope should do as much as it
// can", confirmed by the technician once at the end):
//
//   - A spot's `rollup` (photo-checklists.js) says which question it answers.
//   - Any Issue among the spots for a question gives the "issue" answer.
//     Every such spot dealt with and none an Issue gives the "ok" answer.
//     Otherwise the question is left alone.
//   - The walk only ever writes a field that is blank, still at the form's
//     default, or holding what the walk itself last wrote. An answer the
//     technician typed or chose in the report is never overwritten.
//     `wrote` (kept in sections.walkthrough) is how it tells the difference.
//   - Timber pests are different. An Issue on timber asks what kind (termite
//     damage, live termites, borers, decay), and that is a "Yes" the
//     technician gave. A "No" to any of them is never inferred here: it is
//     offered once the walk is finished and recorded only when the
//     technician confirms it (report.js, the still-to-do card).
//
// Pure: no DOM, no storage. EXPOSES: window.WalkRollup = { KINDS, compute,
//   photoTargets, kindsFor, AREA_NAMES }

(() => {
  'use strict';

  // What an Issue on timber can be. `found`/`areas`/`photos` are fields of
  // `section`; a test keeps them real.
  const KINDS = [
    // `details` (v177): the box that says what was found. AS 3660.2 cl 3.4.1
    // makes "what the evidence is" required, and the technician has already
    // said it once, in the note on the Issue. It is written there for them,
    // spot by spot, in their words; never over something typed in the report.
    { id: 'workings', label: 'Termite damage or workings', section: 'findings', found: 'workingsFound', areas: 'workingsAreas', photos: 'damagePhotos', details: 'evidenceDetails' },
    { id: 'live', label: 'Live termites', section: 'findings', found: 'liveTermitesFound', areas: 'liveTermitesAreas', photos: 'liveTermitesPhotos', details: 'liveTermitesLocation' },
    { id: 'borers', label: 'Borers', section: 'findings', found: 'borersFound', areas: 'borerAreas', photos: 'borerPhotos' },
    { id: 'decay', label: 'Fungal decay', section: 'conducive', found: 'fungalDecayFound', areas: null, photos: 'fungalDecayPhotos', details: 'fungalDecayLocation' },
  ];

  // The walk's areas, in the words the report's area lists use.
  const AREA_NAMES = { outside: 'The Exterior', subfloor: 'Subfloor', roof: 'Roof Void', inside: 'The Interior' };

  const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
  const blank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

  function kindsFor(item) {
    return item && item.rollup && item.rollup.timber ? KINDS : [];
  }

  // v218 (30-user test, B10): a wet area (bathroom, laundry) is checked for
  // leaks AND with the moisture meter. An Issue there asks which it is. It
  // used to be filed as a leak whatever it was, so a high reading noted in a
  // bathroom printed as "water leak: Yes" and "high moisture: No".
  const WET_KINDS = [
    { id: 'leak', label: 'A leak' },
    { id: 'moisture', label: 'High moisture reading' },
  ];
  const WET_ASK = 'Leak or high moisture reading? Tick any that apply.';
  const MOISTURE_ROLLUP = { set: ['conducive', 'highMoistureFound'], ok: 'No', issue: 'Yes', details: 'moistureDetails', photos: 'moisturePhotos' };
  const isWet = (item) => !!(item && item.rollup && item.rollup.leak && item.rollup.moisture);
  // What the walk asks about an Issue on this spot, and how it asks: timber
  // (what kind of pest) or a wet area (leak or moisture). kindsFor stays
  // timber only: it is what the AI is asked about.
  function askKindsFor(item) {
    if (isWet(item)) return { ask: WET_ASK, kinds: WET_KINDS };
    // v229: a merged row (Slab Edge & Garden Beds...) and the roof void's
    // insulation row ask which, from their own list (photo-checklists.js).
    if (item && Array.isArray(item.issueKinds) && item.issueKinds.length) {
      return { ask: 'Which? Tick any that apply.', kinds: item.issueKinds };
    }
    const kinds = kindsFor(item);
    return { ask: 'What is it? Tick any that apply.', kinds };
  }
  // A wet area's Issue as a leak / as a moisture reading: 'issue', 'open'
  // (not said which, so neither question is answered from it) or null (it
  // says nothing about that question). `legacyWet`: a report started before
  // set 14, whose wet-area Issues were all leaks; it keeps reading them so.
  function wetVerdictFor(item, result, what, legacyWet) {
    const kinds = (result && Array.isArray(result.kinds)) ? result.kinds : [];
    if (kinds.includes(what)) return 'issue';
    if (kinds.includes('leak') || kinds.includes('moisture')) return null;
    if (legacyWet) return what === 'leak' ? 'issue' : null;
    return 'open';
  }

  // v229: what one part of a merged row (photo-checklists.js `parts`) makes
  // of the row's verdict. An Issue counts for a part when one of its kinds
  // was picked; when only other kinds were picked, the technician has said
  // what the Issue was, so this part is OK; with none picked it is the
  // part's `unspecified` ('issue', or 'open': left for the technician).
  // `onlyKindOnTimberFloor`: on a house the walk found has a subfloor and
  // the report calls a timber floor, there is no slab edge, so the part
  // takes the row only when that kind was picked (a slab extension).
  // `notHereOpenOnSlab`: N/A on the row cannot mean "no slab" on a house
  // known to be on a slab, so it leaves the slab question open.
  function partVerdict(part, v, result, answers, facts) {
    if (v === null) return null;
    const kinds = (result && Array.isArray(result.kinds)) ? result.kinds : [];
    const own = Array.isArray(part.kinds) ? part.kinds : [];
    const a = answers || {};
    const f = facts || {};
    if (part.onlyKindOnTimberFloor && f.floorType === 'Timber Floor' && (a.subfloor === 'yes' || a.subfloor === 'blocked')
      && !kinds.includes(part.onlyKindOnTimberFloor)) return null;
    if (v === 'nothere' && part.notHereOpenOnSlab && (a.subfloor === 'no' || /slab/i.test(String(f.floorType || '')))) return 'open';
    // A part with no kinds of its own (the meter box's) takes the row as it is.
    if (v !== 'issue' || !own.length) return v;
    if (!kinds.length) return part.unspecified === 'issue' ? 'issue' : 'open';
    return kinds.some((k) => own.includes(k)) ? 'issue' : 'ok';
  }

  // Where an Issue's photos belong, instead of the spot's general photo field:
  // the field whose photo the rules make mandatory.
  // `opts.legacyWet` (v218): see wetVerdictFor.
  function photoTargets(item, result, opts) {
    const fallback = item.schemaField ? [{ section: item.schemaSection, field: item.schemaField }] : [];
    // v229: a merged row files its Issue photo where each part it counts
    // for wants one (a downpipe leak: the water leak photos), and in the
    // row's own field for a part with no photo of its own.
    if (Array.isArray(item.parts) && result && result.r === 'issue') {
      const out = [];
      const add = (t) => { if (t && !out.some((o) => o.section === t.section && o.field === t.field)) out.push(t); };
      for (const part of item.parts) {
        if (partVerdict(part, 'issue', result, null, null) !== 'issue') continue;
        if (part.leak) add({ section: 'conducive', field: 'waterLeakPhotos' });
        else if (part.photos && part.set) add({ section: part.set[0], field: part.photos });
        else for (const t of fallback) add(t);
      }
      return out.length ? out : fallback;
    }
    const r = item.rollup;
    if (!r || !result || result.r !== 'issue') return fallback;
    if (isWet(item)) {
      const legacy = !!(opts && opts.legacyWet);
      const out = [];
      if (wetVerdictFor(item, result, 'leak', legacy) === 'issue') out.push({ section: 'conducive', field: 'waterLeakPhotos' });
      if (wetVerdictFor(item, result, 'moisture', legacy) === 'issue') out.push({ section: 'conducive', field: 'moisturePhotos' });
      return out.length ? out : fallback;
    }
    if (r.leak) return [{ section: 'conducive', field: 'waterLeakPhotos' }];
    if (r.photos) return [{ section: r.set[0], field: r.photos }];
    if (r.timber) {
      const picked = KINDS.filter((k) => (result.kinds || []).includes(k.id));
      if (picked.length) return picked.map((k) => ({ section: k.section, field: k.photos }));
    }
    return fallback;
  }

  // items: the checklist. activeIds: the spots this house actually has (a
  // slab home has no subfloor spots). state: the walk. sections: the report's
  // sections as they stand. defaults: { 'section.field': default } from the
  // schema. wrote: what the walk wrote last time.
  // formerDefaults (v207 review): { 'section.field': value } for a default
  // the schema has since taken away, on a report started while it was there
  // (ReportSchemaUtils.formerDefaultFor). That report holds the value
  // whether or not anyone looked, so the walk may still replace it, as it
  // could the default; it is never put back.
  // Returns { changes: [{sectionId, fieldId, to}], wrote }.
  // legacyWet (v218): see wetVerdictFor.
  function compute({ items, activeIds, state, sections, defaults, wrote, formerDefaults, legacyWet }) {
    const results = (state && state.results) || {};
    const skipped = new Set((state && state.skipped) || []);
    const answers = (state && state.answers) || {};
    const C = window.PhotoChecklists;
    // What the report says that the walk does not know (v207 review).
    const facts = { floorType: ((sections || {}).property || {}).floorType };
    const optional = (item) => !!(C && C.maybeAbsent && C.maybeAbsent(item, answers));
    const sweptAway = (item) => !!(C && C.sweptAway && C.sweptAway(item, results[item.id], answers, facts));
    const active = new Set(activeIds || []);
    const prev = wrote || {};
    const nextWrote = {};
    const changes = [];
    const cur = (s, f) => ((sections || {})[s] || {})[f];
    const def = (s, f) => (defaults || {})[s + '.' + f];
    const former = (s, f) => (formerDefaults || {})[s + '.' + f];

    // May the walk write this field? Only if nobody else has.
    function mine(s, f) {
      const v = cur(s, f);
      const key = s + '.' + f;
      return blank(v) || same(v, def(s, f)) || (former(s, f) !== undefined && same(v, former(s, f)))
        || (key in prev && same(v, prev[key]));
    }
    function write(s, f, to) {
      const key = s + '.' + f;
      if (!mine(s, f)) return;
      nextWrote[key] = to;
      if (!same(cur(s, f), to)) changes.push({ sectionId: s, fieldId: f, to });
    }
    // The walk no longer has a view: put back the default, if it was the
    // walk's value sitting there. (Only the default the schema has now: a
    // removed one, `formerDefaults`, is never put back. v207 review.)
    function release(s, f) {
      const key = s + '.' + f;
      if (!(key in prev) || !same(cur(s, f), prev[key])) return;
      const d = def(s, f);
      if (!same(cur(s, f), d)) changes.push({ sectionId: s, fieldId: f, to: d });
    }
    // A tick list: the walk adds and removes only its own entries.
    function writeList(s, f, add) {
      const key = s + '.' + f;
      const before = Array.isArray(cur(s, f)) ? cur(s, f) : [];
      const hadMine = Array.isArray(prev[key]) ? prev[key] : [];
      const kept = before.filter((v) => !hadMine.includes(v));
      const mineNow = add.filter((v) => !kept.includes(v));
      const to = [...kept, ...mineNow];
      if (mineNow.length) nextWrote[key] = mineNow;
      if (!same(before, to)) changes.push({ sectionId: s, fieldId: f, to: to.length ? to : undefined });
    }
    // v229: a merged row answers several questions, one `part` each. Each
    // part is walked below as a spot of its own (the row's id, so the row's
    // tick, note and kinds), with the part as its roll-up.
    const spots = [];
    for (const item of items) {
      if (Array.isArray(item.parts) && item.parts.length) {
        for (const part of item.parts) spots.push({ ...item, rollup: part, part });
      } else {
        spots.push(item);
      }
    }
    function verdict(item) {
      const v = rowVerdict(item);
      return item.part ? partVerdict(item.part, v, results[item.id], answers, facts) : v;
    }
    function rowVerdict(item) {
      if (!active.has(item.id)) return null;
      // v207 (Formitize comparison): a spot that may not be at this property
      // (a water tank, a hot water unit) and was not ticked says nothing at
      // all. It used to count as still open, or, after "Rest are OK", as a
      // tank that was there and fine.
      const r = sweptAway(item) ? null : results[item.id];
      if (r && r.r === 'issue') return 'issue';
      if (r && r.r === 'ok') return 'ok';
      if (skipped.has(item.id)) return 'nothere';
      if (!r && optional(item)) return null;
      return 'open'; // not dealt with yet (or could not be photographed)
    }
    const noteLine = (item) => {
      const r = results[item.id];
      return r && r.note ? `${item.label}: ${r.note}` : '';
    };

    // ---- one question per group of spots ----
    const groups = new Map();
    for (const item of spots) {
      const r = item.rollup;
      if (!r || !r.set) continue;
      const key = r.set.join('.');
      if (!groups.has(key)) groups.set(key, { rollup: r, items: [] });
      groups.get(key).items.push(item);
    }
    // v218 (B10): a wet area's Issue marked as a high moisture reading
    // answers the moisture question too (with its note and its photo).
    const wetSpots = spots.filter(isWet);
    if (wetSpots.length) {
      const key = MOISTURE_ROLLUP.set.join('.');
      if (!groups.has(key)) groups.set(key, { rollup: MOISTURE_ROLLUP, items: [] });
      groups.get(key).items.push(...wetSpots);
    }
    // As the moisture question sees a spot: a wet area only through an Issue.
    const groupVerdict = (i) => {
      if (!isWet(i)) return verdict(i);
      const v = verdict(i);
      return v === 'issue' ? wetVerdictFor(i, results[i.id], 'moisture', legacyWet) : null;
    };
    for (const { rollup, items: spots } of groups.values()) {
      const [s, f] = rollup.set;
      const verdicts = spots.map((i) => [i, groupVerdict(i)]).filter(([, v]) => v !== null);
      const issues = verdicts.filter(([, v]) => v === 'issue').map(([i]) => i);
      // `notHereIsOk` (v177): where the question is whether something is
      // there at all (garden beds against the walls), Not here answers it the
      // same way OK does. For the rest, Not here leaves the question open:
      // a house with no weep holes has not been found to have clear ones.
      const anyOk = verdicts.some(([, v]) => v === 'ok' || (rollup.notHereIsOk && v === 'nothere'));
      const anyOpen = verdicts.some(([, v]) => v === 'open');
      // v207 (Formitize comparison): `notHere` is the answer N/A gives
      // ("No weep holes", "Not applicable - no slab"): the technician said it
      // is not there, which is an answer. `noSlabOnTimberFloor`: the walk
      // found a subfloor and the report says timber floor, and the slab edge
      // was not ticked, so there is no slab edge to report on.
      const allNotHere = verdicts.length > 0 && verdicts.every(([, v]) => v === 'nothere');
      const timberNoSlab = !!rollup.noSlabOnTimberFloor && !verdicts.length && facts.floorType === 'Timber Floor'
        && (answers.subfloor === 'yes' || answers.subfloor === 'blocked');
      // v207 review: no subfloor (a slab), and nothing ticked says otherwise:
      // subfloor drainage, ventilation and ant capping are "Not applicable".
      // Written here rather than by the slab answer itself, so it goes
      // through mine(): a ventilation answer the technician chose (a damp
      // bathroom) is kept, an Issue tapped on the vents still says
      // "Inadequate", and a subfloor after all takes back only this N/A.
      const slab = !!rollup.noSubfloor && answers.subfloor === 'no';
      // v229: a part with no `issue` answer (previous treatment from the
      // meter box) says nothing when the row is an Issue ("No notice").
      if (issues.length) { if (rollup.issue !== undefined) write(s, f, rollup.issue); else release(s, f); }
      else if (anyOk && !anyOpen) write(s, f, rollup.ok);
      else if (rollup.notHere && (allNotHere || timberNoSlab)) write(s, f, rollup.notHere);
      else if (slab) write(s, f, rollup.noSubfloor);
      else release(s, f);
      if (rollup.details) {
        const text = issues.map(noteLine).filter(Boolean).join('\n');
        if (text) write(s, rollup.details, text); else release(s, rollup.details);
      }
      // v229: `list` [section, field, entry]: the row's own entry in a tick
      // list (the meter box's "Treatment sticker in meter box"), there while
      // the question holds the row's OK answer, and only this entry taken
      // back. Never added beside an answer the technician gave otherwise.
      if (rollup.list) {
        const [ls, lf, entry] = rollup.list;
        const okNow = !issues.length && anyOk && !anyOpen && same(valueAfter(s, f), rollup.ok);
        writeList(ls, lf, okNow ? [entry] : []);
      }
      // "Is there one at all?" (a water tank): a verdict means yes, Not here no.
      if (rollup.present) {
        const [ps, pf] = rollup.present;
        if (verdicts.some(([, v]) => v === 'ok' || v === 'issue')) write(ps, pf, 'Yes');
        else if (verdicts.length && verdicts.every(([, v]) => v === 'nothere')) write(ps, pf, 'No');
        else release(ps, pf);
      }
    }

    // ---- water leaks: several spots, one question, a list of where ----
    // v218 (B10): a wet area's Issue is a leak only when it says so (or, on a
    // report started before set 14, as it always was).
    const leakVerdict = (i) => {
      const v = verdict(i);
      return isWet(i) && v === 'issue' ? wetVerdictFor(i, results[i.id], 'leak', legacyWet) : v;
    };
    const leakSpots = spots.filter((i) => i.rollup && i.rollup.leak).map((i) => [i, leakVerdict(i)]).filter(([, v]) => v !== null);
    if (leakSpots.length) {
      const leaking = leakSpots.filter(([, v]) => v === 'issue').map(([i]) => i);
      const anyOk = leakSpots.some(([, v]) => v === 'ok');
      const anyOpen = leakSpots.some(([, v]) => v === 'open');
      if (leaking.length) write('conducive', 'waterLeaksFound', 'Yes');
      else if (anyOk && !anyOpen) write('conducive', 'waterLeaksFound', 'No');
      else release('conducive', 'waterLeaksFound');
      writeList('conducive', 'waterLeakAreas', Array.from(new Set(leaking.map((i) => i.rollup.leak))));
      const text = leaking.map(noteLine).filter(Boolean).join('\n');
      if (text) write('conducive', 'waterLeakDetails', text); else release('conducive', 'waterLeakDetails');
    }

    // ---- timber pests: a Yes is the technician's; a No is never inferred ----
    for (const kind of KINDS) {
      const hits = spots.filter((i) => i.rollup && i.rollup.timber && verdict(i) === 'issue'
        && (results[i.id].kinds || []).includes(kind.id));
      if (hits.length) write(kind.section, kind.found, 'Yes');
      else release(kind.section, kind.found);
      if (kind.areas) writeList(kind.section, kind.areas, Array.from(new Set(hits.map((i) => AREA_NAMES[i.area]).filter(Boolean))));
      if (kind.details) {
        const said = hits.map(noteLine).filter(Boolean).join('\n');
        if (said) write(kind.section, kind.details, said); else release(kind.section, kind.details);
      }
    }

    // ---- v229: what the walk itself says, on a walk begun from v229 ----
    // A walk begun before v229 (list 1) is left exactly as it was.
    const set = Math.max(0, ...items.map((i) => Number(i && i.checklistSet) || 0));
    if (set >= 2) {
      // An Issue on what covered the roof timbers is an obstruction of the
      // roof void: it goes into Areas We Were Unable to Inspect (hindered
      // areas, and what it was when picked). "Was there an obstruction?" is
      // Yes then; it is only taken back while nothing else is listed there.
      const obsItems = items.filter((i) => i.obstruction);
      if (obsItems.length) {
        const hit = obsItems.filter((i) => verdict(i) === 'issue');
        writeList('access', 'hinderedAreas', Array.from(new Set(hit.map((i) => i.obstruction.area).filter(Boolean))));
        const lists = new Map();
        for (const i of obsItems) {
          const key = (i.obstruction.list || []).join('.');
          if (!key) continue;
          if (!lists.has(key)) lists.set(key, { list: i.obstruction.list, values: [] });
          if (!hit.includes(i)) continue;
          const picked = (results[i.id].kinds || []);
          for (const k of (i.issueKinds || [])) if (picked.includes(k.id) && k.value) lists.get(key).values.push(k.value);
        }
        for (const { list, values } of lists.values()) writeList(list[0], list[1], Array.from(new Set(values)));
        if (hit.length) write('access', 'hinderedObstructions', 'Yes');
        else if (!othersListed()) release('access', 'hinderedObstructions');
      }
      // Restricted access: No when the subfloor and the roof void were each
      // entered or are not there. Can't get in is a Yes with the area's line,
      // which ReportUI.recordAccessAnswer writes itself (report.js).
      const enteredOrNone = (v) => v === 'yes' || v === 'no';
      if (enteredOrNone(answers.subfloor) && enteredOrNone(answers.roof)) write('access', 'restrictedAccess', 'No');
      else release('access', 'restrictedAccess');
      // The walk is a visual inspection: nothing was cut or drilled, unless
      // the technician says so (it is never written over their answer), or
      // this is a special inspection extended with invasive methods.
      const purpose = String(anyField('specialInspectionPurpose') || '');
      const begun = Object.keys(results).length > 0 || Object.keys(answers).length > 0 || skipped.size > 0 || !!(state && state.notesSaved);
      if (begun && !/invasive/i.test(purpose)) write('access', 'invasivePerformed', 'No');
      else release('access', 'invasivePerformed');
    }

    return { changes, wrote: nextWrote };

    // What a field holds once this run's changes are made.
    function valueAfter(s, f) {
      for (let i = changes.length - 1; i >= 0; i--) {
        if (changes[i].sectionId === s && changes[i].fieldId === f) return changes[i].to;
      }
      return cur(s, f);
    }
    function anyField(id) {
      for (const sec of Object.values(sections || {})) if (sec && typeof sec === 'object' && id in sec) return sec[id];
      return undefined;
    }
    // Something other than the walk's own entries in the obstruction lists.
    function othersListed() {
      return ['hinderedAreas', 'interiorObstructions', 'exteriorObstructions', 'subfloorObstructions', 'roofVoidObstructions'].some((f) => {
        const v = cur('access', f);
        const own = Array.isArray(prev['access.' + f]) ? prev['access.' + f] : [];
        return Array.isArray(v) && v.some((x) => !own.includes(x));
      });
    }
  }

  window.WalkRollup = { KINDS, AREA_NAMES, compute, photoTargets, kindsFor, WET_KINDS, askKindsFor, isWet, partVerdict };
})();
