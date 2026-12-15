// The lead board, and the list of people to ring.
//
// The board is second. What opens first is "these need chasing today",
// because a pipeline is only worth keeping if it tells somebody what to do
// next — a board nobody acts on is a board nobody updates, and an out-of-date
// pipeline is worse than none because it gets believed.
//
// The arithmetic is pipeline.js. The fields are drawn by form-render.js, the
// same renderer the reports and the safety statements use.
(() => {
  'use strict';

  const boardView = document.getElementById('view-leads');
  const leadView = document.getElementById('view-lead');
  if (!boardView || !leadView) return;

  const { el } = window.Common;
  const boardEl = el('leads-board');
  const dueEl = el('leads-due');
  const subtitleEl = el('leads-subtitle');
  const titleEl = el('lead-title');
  const leadSubtitleEl = el('lead-subtitle');
  const fieldsEl = el('lead-fields');
  const stagesEl = el('lead-stages');
  const dueBannerEl = el('lead-due-banner');

  const { escapeHtml, money, toast, askConfirm } = window.Common;

  let current = null;
  let values = {};

  // The enquiry itself, as a schema so the shared renderer draws it. Short on
  // purpose: this is filled in with a phone against one ear.
  const LEAD_SECTION = {
    id: 'lead',
    fields: [
      { id: 'name', label: 'Name', type: 'text', required: true, maxLength: 120, autocapitalize: 'words' },
      { id: 'phone', label: 'Phone', type: 'text', inputMode: 'tel', maxLength: 20 },
      { id: 'email', label: 'Email', type: 'text', inputMode: 'email', maxLength: 120, autocapitalize: 'none' },
      { id: 'address', label: 'Address', type: 'text', maxLength: 200 },
      {
        id: 'jobType', label: 'What they want', type: 'select',
        // Shown in words (v164): the office-admin test saw "pest_treatment".
        options: [{ value: 'termite', label: 'Termite inspection' }, { value: 'pest_treatment', label: 'Pest treatment' }],
      },
      {
        id: 'source', label: 'How they found you', type: 'select',
        // Knowing which of these works is the only way to decide whether to
        // keep paying for it.
        options: ['Google', 'Facebook', 'Referral', 'Repeat client', 'Sign or vehicle', 'Walk-up', 'Other'],
      },
      // Who referred them (v121). A client, so the $50 credit they earn once
      // this person pays has somebody to go to. Options are filled in from the
      // clients each time an enquiry opens; see openLead.
      {
        id: 'referredByClientId', label: 'Who referred them', type: 'select', options: [],
        showIf: { field: 'source', equals: 'Referral' },
      },
      { id: 'quotedText', label: 'Quoted amount', type: 'text', placeholder: 'e.g. 450' },
      { id: 'notes', label: 'Notes', type: 'textarea' },
    ],
  };

  const renderer = window.FormRender.create({ values, container: fieldsEl });

  function show(view) {
    if (window.hideAllAppViews) window.hideAllAppViews();
    view.classList.remove('hidden');
  }

  const stageLabel = (key) => {
    const s = window.Pipeline.STAGES.find((x) => x.key === key);
    return s ? s.label : key;
  };

  // ---------- the board ----------
  async function openBoard() {
    const leads = await DB.getLeads();
    const summary = window.Pipeline.summarise({ leads });

    subtitleEl.textContent = summary.openCount
      ? `${summary.openCount} open · about ${money(summary.forecastCents)} likely to be won`
      : 'Nothing open';

    // The chase list first, and only when there is one.
    dueEl.classList.toggle('hidden', !summary.due.length);
    if (summary.due.length) {
      dueEl.innerHTML = `
        <h2 class="leads-due-title">${summary.due.length === 1 ? '1 to chase' : `${summary.due.length} to chase`}</h2>
        <ul class="leads-due-list">
          ${summary.due.slice(0, 8).map((d) => `
            <li class="leads-due-item${d.urgency === 'high' ? ' leads-due-high' : ''}" data-lead="${escapeHtml(d.lead.id)}">
              <span class="leads-due-name">${escapeHtml(d.lead.name || 'Enquiry')}</span>
              <span class="leads-due-why">${escapeHtml(d.text)}</span>
            </li>`).join('')}
        </ul>`;
      for (const item of dueEl.querySelectorAll('.leads-due-item')) {
        item.addEventListener('click', () => openLead(item.dataset.lead));
      }
    }

    boardEl.innerHTML = '';
    for (const stage of window.Pipeline.STAGES) {
      const bucket = summary.byStage[stage.key];
      // Won and lost only appear once there is something in them — an empty
      // "Lost" column on a new board is a discouraging thing to ship somebody.
      if (!bucket.leads.length && !stage.open) continue;

      const group = document.createElement('div');
      group.className = 'lead-column';
      group.innerHTML = `
        <h2 class="business-heading">${escapeHtml(stage.label)}
          <span class="lead-count">${bucket.leads.length}</span>
          ${bucket.valueCents ? `<span class="lead-value">${escapeHtml(money(bucket.valueCents))}</span>` : ''}
        </h2>`;

      if (!bucket.leads.length) {
        group.insertAdjacentHTML('beforeend', `<p class="empty-hint lead-empty">${escapeHtml(stage.hint)}</p>`);
      }
      for (const lead of bucket.leads) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'lead-card';
        card.innerHTML = `
          <span class="lead-card-name">${escapeHtml(lead.name || 'Enquiry')}</span>
          <span class="lead-card-meta">${escapeHtml([lead.address, lead.source].filter(Boolean).join(' · ') || 'No details yet')}</span>
          ${lead.quotedCents ? `<span class="lead-card-value">${escapeHtml(money(lead.quotedCents))}</span>` : ''}`;
        card.addEventListener('click', () => openLead(lead.id));
        group.appendChild(card);
      }
      boardEl.appendChild(group);
    }

    if (!leads.length) {
      boardEl.innerHTML = '<p class="empty-hint">No enquiries yet. Add one when the phone rings — '
        + 'it is the ones that never get written down that never get called back.</p>';
    }
    show(boardView);
  }

  // ---------- one lead ----------
  async function openLead(id) {
    current = await DB.getLead(id);
    if (!current) { toast('That enquiry is no longer here.'); return openBoard(); }

    values = {
      name: current.name, phone: current.phone, email: current.email,
      address: current.address, jobType: current.jobType, source: current.source,
      quotedText: current.quotedCents != null ? (current.quotedCents / 100).toFixed(2) : '',
      notes: current.notes,
    };
    // v226 (NAV-4): as opened, so Back writes only what was changed here.
    openedFields = leadFields(current);
    openedReferral = '';
    renderer.setValues(values);
    renderer.renderSection(LEAD_SECTION);
    // Drawn first, filled in after: the form must be there to type into the
    // moment it opens, and the client list takes a moment to read.
    fillReferredBy(current.id);

    titleEl.textContent = current.name || 'Enquiry';
    leadSubtitleEl.textContent = stageLabel(current.stage);

    const due = window.Pipeline.followUpFor(current, {});
    dueBannerEl.classList.toggle('hidden', !due);
    if (due) {
      dueBannerEl.className = `card leads-due${due.urgency === 'high' ? ' leads-due-high' : ''}`;
      dueBannerEl.textContent = due.text;
    }

    renderStages();
    el('lead-convert-btn').classList.toggle('hidden', !window.Pipeline.isOpen(current.stage));
    show(leadView);
    // v230: its quotes, and "Make a quote" (quotes-ui.js).
    if (window.QuotesUI && window.QuotesUI.renderLeadRow) window.QuotesUI.renderLeadRow(current);
  }

  // "Who referred them": the clients, and whoever the referral register
  // already says referred this enquiry (v121). The register is the record;
  // the enquiry only shows it.
  async function fillReferredBy(leadId) {
    try {
      const refField = LEAD_SECTION.fields.find((f) => f.id === 'referredByClientId');
      refField.options = (await DB.getClients()).map((c) => ({ value: c.id, label: c.name || c.phone || c.email || 'Unnamed client' }));
      const ref = (await DB.getReferrals()).find((r) => r.referredLeadId === leadId && r.status !== 'void');
      if (!current || current.id !== leadId) return;
      if (!values.referredByClientId && ref && ref.referrerClientId) {
        values.referredByClientId = ref.referrerClientId;
        openedReferral = ref.referrerClientId; // v226 (NAV-4): as found, not a change
      }
      const select = fieldsEl.querySelector('[data-field-row="referredByClientId"] select');
      if (!select) return;
      const keep = values.referredByClientId || '';
      while (select.options.length > 1) select.remove(1);
      for (const o of refField.options) {
        const opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label;
        if (o.value === keep) opt.selected = true;
        select.appendChild(opt);
      }
    } catch (e) { /* no referrals store yet: the field just stays empty */ }
  }

  function renderStages() {
    stagesEl.innerHTML = '';
    for (const stage of window.Pipeline.STAGES) {
      if (stage.key === 'won') continue; // won happens through the convert button
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'stage-btn' + (current.stage === stage.key ? ' active' : '');
      btn.textContent = stage.label;
      btn.addEventListener('click', () => setStage(stage.key));
      stagesEl.appendChild(btn);
    }
  }

  // v211: the quoted amount, strictly. "$1,250", "450" and "99.5" are prices;
  // anything with other words or signs in it is not (null). Above the
  // invoice's own most per line: 'too-big'. Empty: null, with nothing said.
  const MAX_QUOTE_CENTS = (window.Invoicing && window.Invoicing.MAX_UNIT_CENTS) || 100000000;
  // A comma only between thousands (v211 review, R5): "1,5" was kept as $15.
  function quoteCents(text) {
    const bare = String(text || '').replace(/[\s$]/g, '');
    if (bare.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(bare)) return null;
    const s = bare.replace(/,/g, '');
    if (!s || !/^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(s)) return null;
    const cents = Math.round(Number(s) * 100);
    if (!Number.isFinite(cents)) return null;
    return cents > MAX_QUOTE_CENTS ? 'too-big' : cents;
  }

  // Saving the fields and the stage together, because they are edited
  // together and two save buttons on one screen is one too many.
  async function persist(extra) {
    // "-5" was kept as $5.00 with the sign quietly dropped (overnight run,
    // 29 Nov 2026). A quote below zero is a typing slip; it is not kept.
    const clearQuote = () => {
      values.quotedText = '';
      const box = fieldsEl.querySelector('[data-field-row="quotedText"] input');
      if (box) box.value = '';
    };
    if (/-/.test(String(values.quotedText || ''))) {
      toast('A quoted amount cannot be below zero. It was not kept.');
      clearQuote();
    }
    // v211: a price or nothing. Every non-digit used to be dropped, so
    // "450 inc GST, 10% off" was kept as $45,010.00 and "1e3" as $13.
    const typed = String(values.quotedText || '').trim();
    let cents = quoteCents(typed);
    if (typed && cents == null) {
      toast(`"${typed.slice(0, 40)}" is not an amount, so it was not kept. Type a price, like 450${typed.includes(',') ? ', with a full stop for cents, like 12.50' : ''}.`);
      clearQuote();
    } else if (cents === 'too-big') {
      toast(`A quote can be at most ${money(MAX_QUOTE_CENTS)}. It was not kept.`);
      clearQuote();
      cents = null;
    } else if (cents != null && cents !== current.quotedCents) {
      toast(`Quoted ${money(cents)}`);
    }
    // v226 (NAV-4, bug hunt on v225): only what was changed on this screen
    // is written, onto the enquiry as it is stored now. Back on an enquiry
    // only read wrote the whole screen's copy back, so a phone number changed
    // in another tab (or synced from another device) went back to the old
    // one without a word, and it still said "Saved". Nothing changed and
    // nothing else to record: nothing is written at all.
    const onForm = formFields(cents);
    const changed = {};
    for (const k of Object.keys(onForm)) if (onForm[k] !== openedFields[k]) changed[k] = onForm[k];
    const referralNow = values.source === 'Referral' && values.referredByClientId ? values.referredByClientId : '';
    const referralChanged = !!referralNow && referralNow !== openedReferral;
    lastPersistWrote = false;
    if (!Object.keys(changed).length && !Object.keys(extra || {}).length) {
      const stored = await DB.getLead(current.id).catch(() => null);
      if (stored) current = stored;
    } else {
      const stored = await DB.getLead(current.id).catch(() => null);
      current = await DB.saveLead(Object.assign({}, stored || current, changed, extra || {}));
      openedFields = onForm;
      lastPersistWrote = true;
    }
    // Writes nothing when the register already says so (referrals-ui.js).
    if (referralNow && window.ReferralsUI) {
      try { await window.ReferralsUI.recordForLead(current, referralNow); } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'enquiry: record referral');
      }
    }
    if (referralChanged) { openedReferral = referralNow; lastPersistWrote = true; }
    return current;
  }
  // v226 (NAV-4): the screen's fields as they would be stored, and as they
  // were when the enquiry was opened (or this screen last saved them).
  function formFields(cents) {
    return {
      name: values.name || '',
      phone: values.phone || '',
      email: values.email || '',
      address: values.address || '',
      jobType: values.jobType || 'termite',
      source: values.source || '',
      notes: values.notes || '',
      quotedCents: Number.isInteger(cents) ? cents : null,
    };
  }
  function leadFields(lead) {
    const l = lead || {};
    return {
      name: l.name || '',
      phone: l.phone || '',
      email: l.email || '',
      address: l.address || '',
      jobType: l.jobType || 'termite',
      source: l.source || '',
      notes: l.notes || '',
      quotedCents: Number.isInteger(l.quotedCents) ? l.quotedCents : null,
    };
  }
  let openedFields = leadFields(null);
  let openedReferral = '';
  let lastPersistWrote = false;

  async function setStage(stage) {
    if (current.stage === stage) return;
    // An enquiry that became a job is the job's story now: moving it to
    // Lost left a live job behind and opened the way to a second one.
    if (current.convertedJobId && await DB.getJob(current.convertedJobId).catch(() => null)) {
      toast('This enquiry became a job. Change the job instead.');
      return;
    }
    const extra = { stage, stageChangedAt: Date.now() };
    // Moving it forward counts as having done something, which is what the
    // follow-up clock measures. Without this, quoting somebody would leave
    // them reading as "spoken to three weeks ago" forever.
    if (stage === 'contacted') extra.lastContactedAt = Date.now();
    if (stage === 'lost') {
      const why = await (window.Dialog && window.Dialog.prompt
        ? window.Dialog.prompt('Why did this one go?', '', { title: 'Lost', okLabel: 'Save' })
        : Promise.resolve(''));
      if (why === null) return;
      extra.lostReason = why || '';
    }
    await persist(extra);
    renderStages();
    leadSubtitleEl.textContent = stageLabel(current.stage);
    el('lead-convert-btn').classList.toggle('hidden', !window.Pipeline.isOpen(current.stage));
    dueBannerEl.classList.add('hidden');
    toast(`Moved to ${stageLabel(stage)}`);
  }

  // v211: the offered service (not hidden) named like the enquiry's "What
  // they want" choice, or null.
  function serviceForLead(lead) {
    const S = window.Services;
    if (!S || typeof S.list !== 'function') return null;
    const field = LEAD_SECTION.fields.find((f) => f.id === 'jobType');
    const opt = field && field.options.find((o) => o.value === ((lead && lead.jobType) || 'termite'));
    const want = String((opt && opt.label) || '').trim().toLowerCase();
    if (!want) return null;
    return S.list().find((s) => String(s.name || '').trim().toLowerCase() === want) || null;
  }

  async function convert() {
    // The Name field only carries an asterisk; nothing stops an enquiry being saved
    // without one. A job with no name shows up as a blank card, so stop here.
    if (!String(values.name || current.name || '').trim()) {
      toast('Give this enquiry a name before booking it as a job.');
      return;
    }
    // Once is enough (overnight run, 29 Nov 2026): moved to Lost and back,
    // the button made a second job for the same person.
    if (current.convertedJobId) {
      const job = await DB.getJob(current.convertedJobId).catch(() => null);
      if (job) {
        toast('This enquiry is already a job.');
        if (window.showJobViewById) await window.showJobViewById(job.id);
        return;
      }
    }
    // The same phone and email checks as the New Job form, which refused
    // what this button copied across without a word.
    if (window.JobDetails && window.JobDetails.validate) {
      const problem = window.JobDetails.validate({ name: values.name || current.name, phone: values.phone, email: values.email });
      if (problem) { toast(problem); return; }
    }
    const ok = await askConfirm(
      `${String(values.name || current.name || '').trim() || 'This enquiry'} becomes a job, and the enquiry is kept against it.`,
      { title: 'Book it as a job?', okLabel: 'Create the job' }
    );
    if (!ok) return;
    await persist({});
    const draft = window.Pipeline.jobFromLead(current);
    // v211: the service whose name is what the enquiry asked for ("Termite
    // inspection" is the Termite Inspection service), with its form and
    // usual length, as New Job books it. No service of that name: no
    // service, and the job keeps the old label, as before.
    const service = serviceForLead(current);
    if (service) {
      Object.assign(draft, {
        serviceId: service.id,
        serviceName: service.name,
        jobType: window.Services.jobTypeFor ? window.Services.jobTypeFor(service.documentType) : draft.jobType,
        preferredDocumentType: service.documentType,
        scheduledDurationMins: service.lengthMins,
      });
    }
    // On the client list too (v164), not just a job with a name on it.
    try {
      const client = DB.findOrCreateClient ? await DB.findOrCreateClient({
        name: draft.name, phone: draft.clientPhone, email: draft.clientEmail, address: draft.address,
      }) : null;
      if (client) draft.clientId = client.id;
    } catch (e) { /* a job must still be made without a client record */ }
    const job = await DB.addJob(draft);
    await DB.saveLead(Object.assign({}, current, {
      stage: 'won', stageChangedAt: Date.now(), convertedJobId: job.id,
    }));
    if (window.ReferralsUI) await window.ReferralsUI.onLeadConverted(current, job).catch(() => {});
    toast('Job created. Pick a time below to book it in.');
    if (window.showJobViewById) await window.showJobViewById(job.id);
    // v198: the booking opens on the new job, instead of a message pointing
    // somewhere else with the booking folded away.
    if (window.JobLayout && window.JobLayout.unfold) {
      window.JobLayout.unfold(job.id);
      const card = document.getElementById('job-booking-card');
      if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center' });
    }
  }

  // ---------- actions ----------
  // tel: and sms: are the phone's own apps. Marking the lead contacted here
  // is a guess — the app cannot know whether they answered — but a guess that
  // is almost always right beats making somebody tap twice for the same act.
  async function callThem() {
    if (!values.phone) { toast('No phone number on this enquiry.'); return; }
    await persist({ lastContactedAt: Date.now() });
    window.location.href = `tel:${String(values.phone).replace(/[^0-9+]/g, '')}`;
  }

  async function textThem() {
    if (!values.phone) { toast('No phone number on this enquiry.'); return; }
    await persist({
      lastFollowUpAt: Date.now(),
      followUpCount: (current.followUpCount || 0) + 1,
    });
    window.location.href = `sms:${String(values.phone).replace(/[^0-9+]/g, '')}`;
  }

  async function snooze() {
    await persist({ snoozedUntil: Date.now() + 7 * 86400000 });
    toast('Back on the list in a week');
    dueBannerEl.classList.add('hidden');
  }

  // True for an enquiry nobody has typed anything into.
  function isBlankLead(lead) {
    return !!lead && lead.stage === 'new'
      && !String(lead.name || '').trim() && !String(lead.phone || '').trim()
      && !String(lead.email || '').trim() && !String(lead.address || '').trim()
      && !String(lead.notes || '').trim() && lead.quotedCents == null;
  }

  // One at a time: a second tap before the first finishes made a second
  // (blank) enquiry.
  let creatingLead = false;
  async function newLead() {
    if (creatingLead) return;
    creatingLead = true;
    try {
      const lead = await DB.addLead({ name: '' });
      await openLead(lead.id);
    } finally {
      creatingLead = false;
    }
  }

  async function removeLead() {
    if (!(await window.Common.adminOnlyDelete('an enquiry'))) return;
    const ok = await askConfirm(
      `${current.name || 'This enquiry'} will be deleted. If it became a job, the job stays.`,
      { title: 'Delete this enquiry?', okLabel: 'Delete', danger: true }
    );
    if (!ok) return;
    const lead = current;
    current = null;
    // Held back for ten seconds with an Undo (undo-delete.js); nothing is deleted,
    // here or in the cloud, until that window closes.
    await openBoard();
    await window.UndoDelete.start({
      kind: 'lead',
      ids: [lead.id],
      message: `${lead.name || 'Enquiry'} deleted`,
      commit: () => DB.deleteLead(lead.id),
      refresh: async () => { if (!boardView.classList.contains('hidden')) await openBoard(); },
    });
  }

  el('lead-new-btn').addEventListener('click', newLead);
  el('lead-delete-btn').addEventListener('click', removeLead);
  el('lead-convert-btn').addEventListener('click', convert);
  el('lead-call-btn').addEventListener('click', callThem);
  el('lead-text-btn').addEventListener('click', textThem);
  el('lead-snooze-btn').addEventListener('click', snooze);
  el('leads-back-btn').addEventListener('click', () => {
    if (window.showJobListView) window.showJobListView();
  });
  // Back saves. The fields here are a name and a phone number taken down
  // mid-call; losing them to a back button would be indefensible.
  el('lead-back-btn').addEventListener('click', async () => {
    if (current) {
      await persist({});
      // "+ New enquiry" creates the record the moment it is tapped. Backing out
      // without typing anything must not leave a blank enquiry on the board.
      if (isBlankLead(current)) {
        await DB.deleteLead(current.id);
        current = null;
      } else if (lastPersistWrote) {
        // v226 (NAV-4): only when something was saved. Just reading an
        // enquiry and going Back says nothing, because nothing was written.
        // There is no Save button on purpose; say that it saved (v164).
        // A name is cut for the toast: a 300-character one filled the screen.
        const shown = String(current.name || '').trim();
        toast(`Saved ${shown ? (shown.length > 40 ? shown.slice(0, 39).trimEnd() + '…' : shown) : 'the enquiry'}`);
      }
    }
    await openBoard();
  });

  const openBtn = document.getElementById('open-leads-btn');
  if (openBtn) openBtn.addEventListener('click', openBoard);

  // v230: what was typed on the open enquiry is kept before a quote is
  // made from it (quotes-ui.js), as Back keeps it. The enquiry as stored.
  async function saveOpen() {
    if (!current) return null;
    await persist({});
    return current ? DB.getLead(current.id) : null;
  }
  const openId = () => (current && current.id) || null;

  window.LeadsUI = { open: openBoard, openLead, LEAD_SECTION, saveOpen, openId };
})();
