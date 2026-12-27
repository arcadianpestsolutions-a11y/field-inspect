// Safe Work Method Statement screens — the register, one statement, one
// section being filled in.
//
// This file is short, and that is the point of the three versions that came
// before it. The schema is swms-schema.js, the store is DB.createSwms and
// friends, the section gating is ReportSchemaUtils.visibleSchema, and every
// control on screen is drawn by form-render.js. None of that is written
// twice: what is here is the flow between three screens and nothing else.
//
// It deliberately mirrors the report flow a technician already knows — a list
// of sections with a tick or a pencil against each, tap one, fill it, save
// and come back. A safety document that works differently from the
// inspection screen is a safety document that gets filled in wrong.
(() => {
  'use strict';

  const listView = document.getElementById('view-swms-list');
  const docView = document.getElementById('view-swms');
  const sectionView = document.getElementById('view-swms-section');
  if (!listView || !docView || !sectionView) return; // markup not present

  const { el } = window.Common;
  const listEl = el('swms-list');
  const newBtn = el('swms-new-btn');
  const listBackBtn = el('swms-list-back-btn');
  const titleEl = el('swms-title');
  const subtitleEl = el('swms-subtitle');
  const gateHintEl = el('swms-gate-hint');
  const sectionListEl = el('swms-section-list');
  const jobSelect = document.getElementById('swms-job-select'); // v261; not in an older page
  const backBtn = el('swms-back-btn');
  const deleteBtn = el('swms-delete-btn');
  const sectionTitleEl = el('swms-section-title');
  const sectionSubtitleEl = el('swms-section-subtitle');
  const sectionFieldsEl = el('swms-section-fields');
  const sectionBackBtn = el('swms-section-back-btn');
  const sectionSaveBtn = el('swms-section-save-btn');

  const { toast, askConfirm, escapeHtml } = window.Common;
  const utils = () => window.ReportSchemaUtils;
  const schema = () => window.SWMS_SCHEMA || [];

  let current = null;            // the statement being edited
  let currentSectionId = null;
  let pendingValues = {};        // scratch copy, same model as the report editor

  // One renderer for the whole screen, re-pointed at each section's values as
  // it opens. No decorateRow and no custom field types: a safety statement
  // has no AI draft to offer and no bait stations to register, which is
  // exactly why the split in v85 was worth doing.
  const renderer = window.FormRender.create({
    values: pendingValues,
    container: sectionFieldsEl,
  });

  function show(view) {
    if (window.hideAllAppViews) window.hideAllAppViews();
    view.classList.remove('hidden');
  }

  function findSection(id) {
    return schema().find((s) => s.id === id);
  }

  function statementLabel(s) {
    if (s.siteAddress) return s.siteAddress;
    if (s.title && s.title !== 'Safe Work Method Statement') return s.title;
    return 'Untitled statement';
  }

  function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // ---------- the register ----------
  async function renderList() {
    const all = await DB.getAllSwms();
    listEl.innerHTML = '';

    if (!all.length) {
      listEl.appendChild(Object.assign(document.createElement('p'), {
        className: 'empty-hint',
        textContent: 'No statements yet. Write one for a job, or once for an activity and reuse it.',
      }));
      return;
    }

    for (const s of all) {
      const li = document.createElement('li');
      li.className = 'report-section-item';
      const done = completedCount(s);
      // A statement nobody has signed is a draft, whatever else is filled in.
      // Saying so on the register is the difference between handing a builder
      // a document and handing them an empty form.
      const state = s.signedAt
        ? `Signed ${fmtDate(s.signedAt)}`
        : `${done.green} of ${done.total} sections done`;
      li.innerHTML = `
        <span class="section-icon" style="background:${s.signedAt ? '#0f766e' : '#b45309'}">${s.signedAt ? '✅' : '🦺'}</span>
        <span class="section-info">
          <span class="section-name">${escapeHtml(statementLabel(s))}</span>
          <span class="section-sub">${escapeHtml(state)}</span>
        </span>
        <span class="section-status ${s.signedAt ? 'status-dot-green' : 'status-dot-yellow'}">
          ${s.signedAt ? '✓' : '✎'}
        </span>
      `;
      window.Common.opens(li, () => openStatement(s.id));
      listEl.appendChild(li);
    }
  }

  // Something written in a section: a tick, a word, a date (v211, button-mash
  // L17). A section with nothing required used to count as done with
  // nothing in it, so a statement just started read "1 of 5 sections done".
  const isAnswer = (v) => !(v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length));
  const hasAnswer = (values) => !!values && Object.values(values).some(isAnswer);

  // One rule for "done", used by the count, the tick against each section
  // and signing (v211 review, E3: an empty Emergency page had a tick while
  // the count said it was not done).
  function sectionDone(section, values) {
    return hasAnswer(values) && utils().computeSectionStatus(section, values) === 'green';
  }

  function completedCount(statement) {
    const visible = utils().visibleSchema(schema(), statement);
    let green = 0;
    const missing = [];
    for (const section of visible) {
      const values = (statement.sections && statement.sections[section.id]) || {};
      if (sectionDone(section, values)) green++;
      else missing.push(section);
    }
    return { green, total: visible.length, missing };
  }

  // "+ New statement" then straight back out (v211, L17): a statement made
  // in this visit, unsigned, with nothing written in any section, is not
  // kept. Nothing else is ever removed this way. Only where deleting is
  // allowed (an admin, the demo, or not signed in): the server keeps the
  // rest, so a technician's one would only come back.
  let madeThisVisit = null;
  async function dropIfLeftEmpty() {
    const id = madeThisVisit;
    madeThisVisit = null;
    if (!id || !current || current.id !== id) return false;
    const S = window.Sync;
    const mayDelete = window.IS_DEMO || !S || typeof S.isAdmin !== 'function'
      || (typeof S.currentUser === 'function' && !S.currentUser()) || S.isAdmin();
    if (!mayDelete) return false;
    const stored = await DB.getSwms(id).catch(() => null);
    if (!stored || stored.signedAt || Object.values(stored.sections || {}).some(hasAnswer)) return false;
    await DB.deleteSwms(id);
    current = null;
    toast('Nothing was written in it, so the new statement was not kept.');
    return true;
  }

  // ---------- one statement ----------
  async function openStatement(id) {
    if (madeThisVisit && madeThisVisit !== id) madeThisVisit = null;
    current = await DB.getSwms(id);
    if (!current) { toast('That statement is no longer here.'); return openList(); }
    await renderJobPicker();
    if (!current) return undefined; // left while the jobs were read
    renderSectionList();
    show(docView);
  }

  // ---------- which job it is for (v261) ----------
  const jobLabel = (j) => [j.name, j.address].filter(Boolean).join(', ') || 'A job with no name';
  async function renderJobPicker() {
    if (!jobSelect) return;
    const jobs = (await DB.getJobs().catch(() => [])).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (!current) return;
    jobSelect.innerHTML = '';
    const add = (value, text) => jobSelect.appendChild(Object.assign(document.createElement('option'), { value, textContent: text }));
    add('', 'No job, or used for many jobs');
    if (current.jobId && !jobs.some((j) => j.id === current.jobId)) add(current.jobId, 'A job that is not on this phone');
    jobs.forEach((j) => add(j.id, jobLabel(j)));
    jobSelect.value = current.jobId || '';
  }
  if (jobSelect) {
    jobSelect.addEventListener('change', async () => {
      if (!current) return;
      const job = jobSelect.value ? await DB.getJob(jobSelect.value).catch(() => null) : null;
      if (!current) return;
      const next = { ...current, jobId: jobSelect.value || null };
      // The address follows the job until someone has written one, and never
      // changes on a signed statement.
      const written = ((current.sections || {}).swmsDetails || {}).siteAddress;
      if (!written && !current.signedAt) next.siteAddress = (job && job.address) || '';
      current = await DB.saveSwms(next);
      renderSectionList();
      toast(job ? `For ${job.name || 'that job'}` : 'Not linked to a job');
    });
  }

  function renderSectionList() {
    titleEl.textContent = statementLabel(current);
    const done = completedCount(current);
    subtitleEl.textContent = current.signedAt
      ? `Signed ${fmtDate(current.signedAt)}`
      : `${done.green} of ${done.total} sections done`;

    const visible = utils().visibleSchema(schema(), current);
    // The hint only earns its place while the gate questions are unanswered.
    const activities = (current.sections && current.sections.swmsActivities) || {};
    gateHintEl.classList.toggle('hidden', Object.keys(activities).length > 0);

    sectionListEl.innerHTML = '';
    // Numbered by position among the sections actually on screen, not by the
    // static number in the schema — with the subfloor and roof void pages
    // hidden, a list reading 1-3 then 6 looks like pages went missing rather
    // than pages that were never needed.
    let displayNumber = 0;
    for (const section of visible) {
      displayNumber++;
      const values = (current.sections && current.sections[section.id]) || {};
      const status = sectionDone(section, values) ? 'green' : 'yellow';
      const li = document.createElement('li');
      li.className = 'report-section-item';
      li.dataset.sectionId = section.id;
      li.innerHTML = `
        <span class="section-icon" style="background:${section.color}">${section.icon}</span>
        <span class="section-info">
          <span class="section-name">${displayNumber}. ${escapeHtml(section.title)}</span>
        </span>
        <span class="section-status ${status === 'green' ? 'status-dot-green' : 'status-dot-yellow'}">
          ${status === 'green' ? '✓' : '✎'}
        </span>
      `;
      window.Common.opens(li, () => openSection(section.id));
      sectionListEl.appendChild(li);
    }
  }

  // ---------- one section ----------
  // What the section held when it was opened, to tell whether Back would
  // throw anything away.
  let openedAs = '';

  // A copy to edit, so Back can throw the changes away. A photo itself is kept
  // as it is: v260, a copy made through JSON turned it into an empty object, and
  // a section with a photo in it could never be opened again.
  function copyValues(v) {
    if (v instanceof Blob) return v;
    if (Array.isArray(v)) return v.map(copyValues);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copyValues(x)]));
    return v;
  }

  function openSection(sectionId) {
    const section = findSection(sectionId);
    if (!section) return;
    currentSectionId = sectionId;

    const saved = (current.sections && current.sections[sectionId]) || null;
    // Defaults only fill a section that has never been opened. Doing it every
    // time would overwrite an answer with the schema's suggestion each time
    // the technician came back to check something.
    pendingValues = saved
      ? copyValues(saved)
      : utils().defaultValuesForSection(section, window.Org);

    // v261: the job's address is offered, not asked for again.
    if (sectionId === 'swmsDetails' && !pendingValues.siteAddress && current.siteAddress) pendingValues.siteAddress = current.siteAddress;

    sectionTitleEl.textContent = section.title;
    sectionSubtitleEl.textContent = section.subtitle || '';

    // Re-point the renderer at this section's values. Not re-created: the
    // same trap report.js hit in v85 — a renderer still holding the previous
    // section's object goes on writing into it, which looks like edits
    // vanishing on save.
    renderer.setValues(pendingValues);
    renderer.renderSection(section);
    openedAs = JSON.stringify(pendingValues);
    show(sectionView);
  }

  async function saveSection() {
    if (!current || !currentSectionId) return;
    renderer.commitPending(); // text left in an "Add other…" box (v211)
    current.sections = current.sections || {};
    current.sections[currentSectionId] = pendingValues;

    // The signature is what turns a form into a statement, so the record
    // carries the date rather than making the register go digging for it.
    // But only a finished one (v211 review, E2): a signature drawn with
    // sections still to do, or the sign-off's own date blank, showed "Signed"
    // on the register. The drawing is kept either way; it counts once every
    // section is done.
    const signoff = (current.sections.swmsSignoff) || {};
    const done = completedCount(current);
    const finished = done.green === done.total;
    current.signedAt = signoff.technicianSignature && finished ? (current.signedAt || Date.now()) : null;
    const notYet = signoff.technicianSignature && !finished ? stillToDo(current, done.missing) : '';
    if (signoff.reviewDate) {
      const parsed = Date.parse(signoff.reviewDate);
      current.reviewDueAt = Number.isNaN(parsed) ? null : parsed;
    }
    const details = (current.sections.swmsDetails) || {};
    if (details.siteAddress) current.siteAddress = details.siteAddress;

    current = await DB.saveSwms(current);
    currentSectionId = null;
    renderSectionList();
    show(docView);
    if (notYet) toast(`Signature kept, but it is not signed off until every section is done. Still to do: ${notYet}.`);
  }

  // The sections still to do, by name, and for one that was started, the
  // answers it still needs: "Before Starting; Review and Sign-off (Date)".
  function stillToDo(statement, missing) {
    return (missing || []).map((section) => {
      const values = (statement.sections && statement.sections[section.id]) || {};
      const errors = hasAnswer(values) ? (utils().sectionValidationErrors(section, values) || []) : [];
      const labels = [...new Set(errors.map((er) => {
        const f = (section.fields || []).find((x) => x.id === er.fieldId);
        return String((f && f.label) || '').replace(/\s*\*\s*$/, '').trim();
      }).filter(Boolean))];
      return labels.length ? `${section.title} (${labels.slice(0, 3).join(', ')}${labels.length > 3 ? ' and more' : ''})` : section.title;
    }).join('; ');
  }

  // ---------- create and delete ----------
  // One at a time: a second tap before the first finished made a second statement.
  let creatingStatement = false;
  async function createStatement() {
    if (creatingStatement) return;
    creatingStatement = true;
    try {
      await createStatementNow();
    } finally {
      creatingStatement = false;
    }
  }

  async function createStatementNow() {
    // Offered against the job on screen when there is one, because that is
    // where the address and the client already are. A statement with no job
    // is equally valid — see the store — so this is a default, not a rule.
    const job = window.currentJobForSwms ? await window.currentJobForSwms() : null;
    const created = await DB.createSwms({
      jobId: job ? job.id : null,
      siteAddress: job ? (job.address || '') : '',
    });
    madeThisVisit = created.id;
    await openStatement(created.id);
    toast('Statement started — answer “What This Job Involves” first');
  }

  async function deleteStatement() {
    if (!current) return;
    if (!(await window.Common.adminOnlyDelete('a safety statement'))) return;
    const ok = await askConfirm(
      `${statementLabel(current)} will be deleted. If it was handed to a builder or a site, `
      + 'they keep their copy — this only removes yours.',
      { title: 'Delete this statement?', okLabel: 'Delete', danger: true }
    );
    if (!ok) return;
    const statement = current;
    current = null;
    // Held back for ten seconds with an Undo (undo-delete.js).
    await openList();
    await window.UndoDelete.start({
      kind: 'swms',
      ids: [statement.id],
      message: `${statementLabel(statement)} deleted`,
      commit: () => DB.deleteSwms(statement.id),
      refresh: async () => { if (!listView.classList.contains('hidden')) await openList(); },
    });
  }

  async function openList() {
    await renderList();
    show(listView);
  }

  newBtn.addEventListener('click', createStatement);
  deleteBtn.addEventListener('click', deleteStatement);
  sectionSaveBtn.addEventListener('click', saveSection);
  sectionBackBtn.addEventListener('click', async () => {
    // Back discards, like the report's section editor, and like it (v157)
    // asks first when something was changed. It used to throw away a
    // half-written hazard list without a word.
    renderer.commitPending(); // text left in an "Add other…" box counts (v211)
    if (JSON.stringify(pendingValues) !== openedAs && !await window.Common.askConfirm(
      'What you changed in this section has not been saved. Tap Cancel to go back and use Save instead.',
      { title: 'Discard unsaved work?', okLabel: 'Discard', danger: true }
    )) return;
    currentSectionId = null;
    renderSectionList();
    show(docView);
  });
  backBtn.addEventListener('click', async () => {
    try { await dropIfLeftEmpty(); } catch (e) { if (window.ErrorLog) window.ErrorLog.note(e, 'safety statement: drop an empty one'); }
    await openList();
  });
  listBackBtn.addEventListener('click', () => {
    if (window.showJobListView) window.showJobListView();
  });

  const openBtn = document.getElementById('open-swms-btn');
  if (openBtn) openBtn.addEventListener('click', openList);

  window.SwmsUI = {
    open: openList,
    openStatement,
    // Exposed for the suite, same reasoning as the other modules here: the
    // wording and the state a technician actually sees is worth asserting on.
    renderSectionList,
    completedCount,
    statementLabel,
  };
})();
