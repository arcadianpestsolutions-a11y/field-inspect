// Invoice screen — create, edit, total, push to Xero, email, print.
//
// Deliberately usable with Xero disconnected: an invoice can still be built,
// saved, printed and emailed. Xero is one destination for a finished invoice,
// not a prerequisite for having one.
(() => {
  'use strict';

  const I = window.Invoicing;
  if (!I) { console.warn('[invoice-ui] invoicing.js not loaded'); return; }

  const view = document.getElementById('view-invoice');
  if (!view) { console.warn('[invoice-ui] invoice view missing from the page'); return; }

  const { el } = window.Common;
  const backBtn = el('invoice-back-btn');
  const printBtn = el('invoice-print-btn');
  const subtitle = el('invoice-subtitle');
  const clientNameInput = el('invoice-client-name');
  const clientEmailInput = el('invoice-client-email');
  const propertyInput = el('invoice-property');
  const issueDateInput = el('invoice-issue-date');
  const dueDateInput = el('invoice-due-date');
  const linesWrap = el('invoice-lines');
  const addLineBtn = el('invoice-add-line');
  const subtotalEl = el('invoice-subtotal');
  const gstEl = el('invoice-gst');
  const gstRow = el('invoice-gst-row');
  const totalEl = el('invoice-total');
  const gstCheckbox = el('invoice-gst-registered');
  const xeroStateEl = el('invoice-xero-state');
  const saveBtn = el('invoice-save-btn');
  const xeroBtn = el('invoice-xero-btn');
  const emailBtn = el('invoice-email-btn');
  const emailStatusRow = el('invoice-email-status-row');
  const emailStatusText = el('invoice-email-status-text');
  const emailStatusCheckBtn = el('invoice-email-status-check-btn');
  // v121: referral credit and paid. Absent on a stale cached page, so checked before use.
  const referralRow = el('invoice-referral-row');
  const referralText = el('invoice-referral-text');
  const referralBtn = el('invoice-referral-btn');
  const paidRow = el('invoice-paid-row');
  const paidText = el('invoice-paid-text');
  const paidBtn = el('invoice-paid-btn');

  let current = null;   // the invoice being edited
  let returnToJobId = null;

  // Shared helpers (common.js). The in-app confirm matters here: both uses
  // guard something that costs money to get wrong.
  const { toast, askConfirm, escapeHtml } = window.Common;
  const show = (e) => e.classList.remove('hidden');
  const hide = (e) => e.classList.add('hidden');

  // ---------- rendering ----------
  function renderTotals() {
    const totals = I.computeTotals(current);
    subtotalEl.textContent = I.formatMoney(totals.subtotalCents);
    gstEl.textContent = I.formatMoney(totals.gstCents);
    totalEl.textContent = I.formatMoney(totals.totalCents);
    gstRow.classList.toggle('hidden', !totals.gstRegistered);
  }

  function renderLines() {
    linesWrap.innerHTML = '';
    if (!current.lineItems.length) {
      linesWrap.appendChild(Object.assign(document.createElement('p'), {
        className: 'empty-hint',
        textContent: 'No line items yet — tap "+ Add line".',
      }));
    }

    current.lineItems.forEach((line, idx) => {
      const card = document.createElement('div');
      card.className = 'invoice-line';

      const head = document.createElement('div');
      head.className = 'invoice-line-head';
      head.appendChild(Object.assign(document.createElement('span'), { textContent: line.referralId ? `Line ${idx + 1} · referral credit` : `Line ${idx + 1}` }));
      // v199: hold and drag to change the order the lines print in
      // (motion.js), or the arrow keys on the handle.
      if (current.lineItems.length > 1) {
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'reorder-handle';
        handle.textContent = '⠿ Move';
        handle.setAttribute('aria-label', `Move line ${idx + 1}: drag it, or use the up and down arrow keys`);
        head.appendChild(handle);
      }
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'product-card-remove';
      removeBtn.textContent = '✕ Remove';
      removeBtn.addEventListener('click', () => {
        current.lineItems.splice(idx, 1);
        renderLines();
        renderTotals();
      });
      head.appendChild(removeBtn);
      card.appendChild(head);

      const descRow = document.createElement('div');
      descRow.className = 'product-card-field';
      descRow.appendChild(Object.assign(document.createElement('label'), { textContent: 'Description' }));
      const desc = document.createElement('input');
      desc.type = 'text';
      desc.value = line.description || '';
      desc.addEventListener('input', () => { line.description = desc.value; });
      descRow.appendChild(desc);
      card.appendChild(descRow);

      const numRow = document.createElement('div');
      numRow.className = 'row gap';

      const qtyWrap = document.createElement('div');
      qtyWrap.className = 'product-card-field flex1';
      qtyWrap.appendChild(Object.assign(document.createElement('label'), { textContent: 'Qty' }));
      const qty = document.createElement('input');
      qty.type = 'number';
      qty.min = '0';
      qty.max = String(I.MAX_QUANTITY);
      qty.step = '0.01';
      qty.value = line.quantity;
      qty.addEventListener('input', () => {
        const n = Number(qty.value);
        line.quantity = Number.isFinite(n) ? Math.min(I.MAX_QUANTITY, Math.max(0, n)) : 0;
        showLineTotal();
        renderTotals();
      });
      // The box shows what was kept: "-5" was held at 0 while the box still read -5.
      // v201: and says why, so a changed number is never a silent surprise.
      qty.addEventListener('blur', () => {
        if (String(qty.value) === String(line.quantity)) return;
        const typed = Number(qty.value);
        qty.value = line.quantity;
        toast(!Number.isFinite(typed) || qty.value === '' ? 'The quantity has to be a number.'
          : (typed < 0 ? 'A quantity cannot be below 0. For money off, use a negative price.' : `The most a quantity can be is ${I.MAX_QUANTITY}.`));
      });
      qtyWrap.appendChild(qty);
      numRow.appendChild(qtyWrap);

      const amtWrap = document.createElement('div');
      amtWrap.className = 'product-card-field flex1';
      amtWrap.appendChild(Object.assign(document.createElement('label'), { textContent: 'Unit price (ex GST)' }));
      const amt = document.createElement('input');
      amt.type = 'text';
      amt.inputMode = 'decimal';
      amt.placeholder = '0.00';
      amt.value = line.unitAmountCents ? (line.unitAmountCents / 100).toFixed(2) : '';
      // Parse on input so the running total tracks typing, but don't reformat
      // the field mid-keystroke — that fights the cursor. Tidy up on blur.
      amt.addEventListener('input', () => {
        line.unitAmountCents = I.centsFromInput(amt.value);
        showLineTotal();
        renderTotals();
      });
      amt.addEventListener('blur', () => {
        const typed = amt.value.trim();
        const shown = line.unitAmountCents ? (line.unitAmountCents / 100).toFixed(2) : '';
        // v201: a price that could not be read, or was held at the limit,
        // is said in words rather than quietly changed.
        const plain = typed.replace(/[$,\s]/g, '');
        // The same test centsFromInput uses for what a price is.
        const readable = /^-?(\d+\.?\d*|\.\d+)$/.test(plain);
        if (typed && (!readable || Math.round(Number(plain) * 100) !== line.unitAmountCents)) {
          toast(!readable ? `"${typed.slice(0, 20)}" is not a price, so the line is $0.00.`
            : `That price is more than the most a line can be, so it is ${I.formatMoney(line.unitAmountCents)}.`);
        }
        amt.value = shown;
      });
      amtWrap.appendChild(amt);
      numRow.appendChild(amtWrap);
      card.appendChild(numRow);

      const exemptLabel = document.createElement('label');
      exemptLabel.className = 'checkbox-chip';
      const exempt = document.createElement('input');
      exempt.type = 'checkbox';
      exempt.checked = !!line.taxExempt;
      exempt.addEventListener('change', () => { line.taxExempt = exempt.checked; renderTotals(); });
      exemptLabel.appendChild(exempt);
      exemptLabel.appendChild(document.createTextNode('GST-free line'));
      card.appendChild(exemptLabel);

      const lineTotal = document.createElement('div');
      lineTotal.className = 'invoice-line-total';
      // Kept up to date while typing (v157): it used to stay at $0.00 until
      // something else redrew the screen.
      function showLineTotal() { lineTotal.textContent = I.formatMoney(I.lineSubtotalCents(line)); }
      showLineTotal();
      card.appendChild(lineTotal);

      linesWrap.appendChild(card);
    });
    applyLock();
  }

  async function renderXeroState() {
    // The invoice view is reused for every invoice, so the button has to be
    // reset each time: without this it keeps whatever label the previously
    // opened invoice left on it, and a fresh draft reads "Already sent to
    // Xero".
    xeroBtn.textContent = 'Send to Xero as draft';
    xeroBtn.disabled = false;
    xeroBtn.classList.remove('hidden');

    // Whether this invoice reached Xero is a fact about the invoice, not about
    // this device — so it's reported before anything is asked of the local
    // Xero client. Otherwise an invoice that was pushed weeks ago reads
    // "Xero not configured" on a phone that hasn't connected Xero, or offline.
    if (current.xeroInvoiceId) {
      xeroStateEl.innerHTML =
        `<span class="xero-pill xero-on">In Xero: ${escapeHtml(xeroWords(current.xeroStatus))}</span>`;
      xeroBtn.textContent = 'Already sent to Xero';
      xeroBtn.disabled = true;
      return;
    }
    if (!window.Xero) {
      // v198: a business that does not use Xero is not shown a Xero button
      // it can never use. (Not connected yet still shows, with the way in.)
      xeroStateEl.innerHTML = '';
      xeroBtn.disabled = true;
      xeroBtn.classList.add('hidden');
      return;
    }
    xeroBtn.disabled = false;
    xeroBtn.textContent = 'Send to Xero as draft';
    try {
      const s = await window.Xero.status();
      xeroStateEl.innerHTML = s.connected
        ? `<span class="xero-pill xero-on">Xero connected — ${escapeHtml(s.tenantName || 'organisation')}</span>`
        : '<span class="xero-pill xero-off">Xero not connected</span>' +
          // Only an admin is given the link (v154); everyone else is told who can.
          (s.authorizeUrl
            ? `<a class="xero-connect-link" href="${escapeHtml(s.authorizeUrl)}">Connect Xero</a>`
            : '<span class="xero-connect-hint">Ask the business owner to connect Xero.</span>');
    } catch (err) {
      if (window.ErrorLog) window.ErrorLog.note(err, 'invoice: Xero status');
      xeroStateEl.innerHTML = `<span class="xero-pill xero-off">${escapeHtml(err.message || 'Xero unavailable')}</span>`;
    }
  }

  // A draft made with no signal has no number yet (v209): it says so, and
  // takes its number the moment it has one.
  function renderSubtitle() {
    subtitle.textContent = `${I.numberLabel(current)} · ${current.clientName || 'Unnamed client'}`;
    subtitle.classList.toggle('invoice-number-later', !current.number);
  }

  document.addEventListener('scope-invoice-numbered', (e) => {
    const d = e && e.detail;
    if (!current || !d || d.id !== current.id || !d.number) return;
    if (current.number && !d.renumberedFrom) return;
    current.number = d.number;
    renderSubtitle();
  });

  // The number before the invoice goes anywhere. With the business's counter
  // that needs signal; email and Xero need it anyway.
  async function ensureNumberNow() {
    if (!current) return false;
    if (current.number) return true;
    const numbered = await I.numberInvoice(current);
    if (numbered && numbered.number) {
      current.number = numbered.number;
      renderSubtitle();
      return true;
    }
    toast('This invoice gets its number once you are online. Try again when you have signal.');
    return false;
  }

  function renderAll() {
    renderSubtitle();
    clientNameInput.value = current.clientName || '';
    clientEmailInput.value = current.clientEmail || '';
    propertyInput.value = current.propertyAddress || '';
    issueDateInput.value = current.issueDate || '';
    dueDateInput.value = current.dueDate || '';
    gstCheckbox.checked = current.gstRegistered !== false;
    renderLines();
    renderTotals();
    renderXeroState();
    renderEmailStatus();
    renderPaid();
    renderReferral();
    renderSquare();
  }

  // ---------- the Square copy (v209 part B, square.js) ----------
  // A line under "Paid": where the copy is up to, the pay-online link, and
  // "Add to Square". Nothing at all while the business has it switched off.
  function renderSquare() {
    if (!window.SquareCopy || !current) return;
    window.SquareCopy.renderInvoice(current, {
      // The button saves the open invoice first, with anything typed.
      save: async (patch) => { Object.assign(current, patch || {}); await save(); return current; },
      problems: () => invoiceProblems(current, true),
    });
  }

  // The server wrote something about the Square copy (a copy made, a
  // payment, a cancel): the open invoice takes it, keeping what is typed.
  document.addEventListener('scope-square-changed', async (e) => {
    const id = e && e.detail && e.detail.id;
    if (!current || !id || id !== current.id || !window.SquareCopy) return;
    const stored = await DB.getInvoice(id).catch(() => null);
    if (!current || current.id !== id) return;
    if (stored) {
      for (const k of window.SquareCopy.FIELDS) if (Object.prototype.hasOwnProperty.call(stored, k)) current[k] = stored[k];
      if (squarePaid(stored) && !current.paidAt) { current.paidAt = stored.paidAt; current.paidMethod = stored.paidMethod; }
    }
    renderPaid();
    renderSquare();
  });

  // Mirrors report.js's renderEmailStatus/EMAIL_STATUS_LABELS exactly.
  // Still a copy: the two screens show slightly different things beside it,
  // and the small helpers both use now come from common.js.
  const EMAIL_STATUS_LABELS = {
    sent: 'Sent', delivered: 'Delivered ✓', opened: 'Opened by client', clicked: 'Opened by client',
    bounced: '⚠ Bounced — check the address', complained: '⚠ Marked as spam',
    delivery_delayed: 'Delayed — retrying', unknown: 'Status unavailable',
  };

  function renderEmailStatus() {
    if (!emailStatusRow) return;
    if (!current || !current.emailProviderId) { emailStatusRow.classList.add('hidden'); return; }
    emailStatusRow.classList.remove('hidden');
    const when = current.emailedAt ? new Date(current.emailedAt).toLocaleString([], { hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' }) : '';
    const label = EMAIL_STATUS_LABELS[current.emailStatus] || (current.emailStatus || 'Sent');
    emailStatusText.textContent = `📧 ${label}${when ? ' · ' + when : ''}`;
  }

  // ---------- paid (v121) ----------
  // Xero's word first. Marking paid by hand is for money that never went
  // through Xero (cash, a transfer recorded nowhere else), and says so.
  const fmtDay = window.Common.fmtDay;

  // A paid invoice is a record of money taken (break-it run, 28 Nov 2026):
  // every field stayed editable after Mark as paid, so the amount on a paid
  // invoice could be changed with nothing to show it ever said otherwise.
  // Paid locks it; "Undo: not paid" unlocks it, which is a deliberate step.
  const isLocked = (inv) => window.Invoicing.isPaid(inv);

  function applyLock() {
    if (!current) return;
    const locked = isLocked(current);
    const fields = [clientNameInput, clientEmailInput, propertyInput, issueDateInput, dueDateInput, gstCheckbox, addLineBtn]
      .concat(Array.from(linesWrap.querySelectorAll('input, button, select, textarea')));
    for (const f of fields) if (f) f.disabled = locked;
    view.classList.toggle('invoice-locked', locked);
    let note = el('invoice-locked-note');
    if (!note && paidRow && paidRow.parentNode) {
      note = document.createElement('p');
      note.id = 'invoice-locked-note';
      note.className = 'invoice-locked-note';
      paidRow.parentNode.insertBefore(note, paidRow.nextSibling);
    }
    if (note) {
      note.textContent = locked
        ? (String(current.xeroStatus || '').toUpperCase() === 'PAID'
          ? 'Paid, so it is locked. Any change is made in Xero.'
          : squarePaid(current)
            ? 'Paid through Square, so it is locked. Any refund is made in Square.'
            : 'Paid, so it is locked. To change it, tap "Undo: not paid" first.')
        : '';
      note.classList.toggle('hidden', !locked);
    }
  }

  // Square took the money (v209 part B, square-webhook): paid for good. Any
  // money given back is done in Square, so there is no "Undo: not paid".
  const squarePaid = (inv) => !!inv && !!inv.paidAt && String(inv.squareStatus || '').toUpperCase() === 'PAID';
  const methodWords = (m) => (m === 'Card (Square)' ? 'card through Square' : String(m || '').toLowerCase());

  function renderPaid() {
    applyLock();
    if (!paidRow || !paidText || !paidBtn) return;
    const xeroPaid = String(current.xeroStatus || '').toUpperCase() === 'PAID';
    if (xeroPaid) {
      paidText.textContent = `✓ Paid in Xero${current.paidAt ? `, ${fmtDay(current.paidAt)}` : ''}`;
      paidBtn.classList.add('hidden');
    } else if (squarePaid(current)) {
      paidText.textContent = `✓ Paid by ${methodWords(current.paidMethod || 'card')} on ${fmtDay(current.paidAt)}`;
      paidBtn.classList.add('hidden');
    } else if (current.paidAt) {
      // Money given back in Square (v209 review) said so nowhere, and the
      // invoice still read plain "paid by card (square)".
      const st = String(current.squareStatus || '').toUpperCase();
      const back = st === 'REFUNDED' ? ' The money was given back in Square. If the client owes it again, tap "Undo: not paid".'
        : st === 'PARTIALLY_REFUNDED' ? ' Some money was given back in Square.' : '';
      paidText.textContent = `✓ Paid${current.paidMethod ? ' by ' + methodWords(current.paidMethod) : ''} on ${fmtDay(current.paidAt)}${back ? `.${back}` : ''}`;
      paidBtn.textContent = 'Undo: not paid';
      paidBtn.classList.remove('hidden');
    } else if (String(current.squareStatus || '').toUpperCase() === 'PARTIALLY_PAID' && current.squareInvoiceId) {
      paidText.textContent = 'Part paid in Square';
      paidBtn.textContent = 'Mark as paid';
      paidBtn.classList.remove('hidden');
    } else {
      paidText.textContent = 'Not paid yet';
      paidBtn.textContent = 'Mark as paid';
      paidBtn.classList.remove('hidden');
    }
  }

  // Xero's words for an invoice, in plain ones (v164): "AUTHORISED" meant
  // nothing to the office-admin test.
  function xeroWords(status) {
    const s = String(status || 'DRAFT').toUpperCase();
    return ({
      DRAFT: 'draft, not sent',
      SUBMITTED: 'waiting for approval',
      AUTHORISED: 'approved, waiting for payment',
      PAID: 'paid',
      VOIDED: 'cancelled',
      DELETED: 'deleted',
    })[s] || s.toLowerCase();
  }

  function askPaidMethod(inv) {
    return new Promise((resolve) => {
      const totals = I.computeTotals(inv);
      const overlay = document.createElement('div');
      overlay.className = 'tester-feedback paid-method';
      overlay.setAttribute('role', 'dialog');
      const card = document.createElement('div');
      card.className = 'tester-feedback-card';
      const h = document.createElement('h2');
      h.textContent = 'How was it paid?';
      const sub = document.createElement('p');
      sub.className = 'tester-feedback-sub';
      // In Square (v209 review): "Card" here cancelled the Square copy, so a
      // card payment taken in the Square app was recorded twice over.
      const inSquare = !!(window.SquareCopy && window.SquareCopy.live && window.SquareCopy.live(inv));
      sub.textContent = inSquare
        ? `${I.numberLabel(inv)} · ${I.formatMoney(totals.totalCents)}. Paid in the Square app or with the pay-online link? You don't need this: it shows as paid by itself. Only mark it here for cash, a bank transfer or a card taken outside Square.`
        : `${I.numberLabel(inv)} · ${I.formatMoney(totals.totalCents)}. If it was paid through Xero, you do not need this: it shows as paid by itself.`;
      card.append(h, sub);
      const done = (v) => { overlay.remove(); resolve(v); };
      for (const m of ['Cash', 'Card', 'Bank transfer', 'Other']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-secondary full paid-method-choice';
        b.dataset.method = m;
        b.textContent = m === 'Card' && inSquare ? 'Card (not through Square)' : m;
        b.style.marginTop = '8px';
        b.addEventListener('click', () => done(m));
        card.appendChild(b);
      }
      const cancel = document.createElement('button');
      cancel.type = 'button';
      // A plain link (v164): as an outlined button it was the one green,
      // highlighted thing on the sheet, so it read as the answer.
      cancel.className = 'link-btn full';
      cancel.dataset.method = '';
      cancel.dataset.cancel = ''; // what the Back button presses (nav-history.js)
      cancel.textContent = 'Cancel';
      cancel.style.marginTop = '12px';
      cancel.addEventListener('click', () => done(''));
      card.appendChild(cancel);
      overlay.appendChild(card);
      overlay.addEventListener('click', (e) => { if (e.target === overlay) done(''); });
      document.body.appendChild(overlay);
    });
  }

  if (paidBtn) {
    // A full button, not a text link (v163): it is how most jobs get closed off.
    paidBtn.className = 'btn btn-outline';
    paidBtn.addEventListener('click', async () => {
      if (!current) return;
      if (!current.paidAt) {
        const problems = invoiceProblems(current, true);
        if (problems.length) { toast(problems[0]); return; }
        // How it was paid (v163): the usability test found nowhere to say
        // "cash", and a question worded only around Xero.
        const method = await askPaidMethod(current);
        if (!method) return;
        current.paidAt = Date.now();
        current.paidMethod = method;
      } else {
        if (!await askConfirm('It will show as owed again, and its amounts can be changed.',
          { title: 'Mark this invoice not paid?', okLabel: 'Not paid', cancelLabel: 'Keep it paid' })) return;
        current.paidAt = null;
        current.paidMethod = '';
      }
      await save();
      renderPaid();
      // v199: the success tick when it is marked paid (motion.js).
      if (current.paidAt && window.Motion) window.Motion.successTick();
      if (window.ReferralsUI) {
        const { newlyEarned } = await window.ReferralsUI.evaluate();
        if (newlyEarned.length) {
          const reward = window.Referrals && window.Referrals.dollars ? window.Referrals.dollars(newlyEarned[0].amountCents) : '$50';
          toast(`Marked paid. ${newlyEarned[0].referrerName || 'The client who referred them'} has earned a ${reward} referral credit.`);
          return;
        }
      }
      toast(current.paidAt ? 'Marked paid' : 'Marked not paid');
    });
  }

  // ---------- referral credit (v121) ----------
  // Only on an invoice still being written: once it is in Xero, emailed or
  // paid, changing what it says is a job for Xero, not this screen.
  const stillDraft = (inv) => !inv.xeroInvoiceId && !inv.emailedAt && !inv.paidAt;

  async function renderReferral() {
    if (!referralRow || !referralText || !referralBtn || !window.ReferralsUI) return;
    const owed = stillDraft(current) ? await window.ReferralsUI.availableFor(current).catch(() => []) : [];
    referralRow.classList.toggle('hidden', !owed.length);
    if (!owed.length) return;
    const names = owed.map((r) => r.referredName || 'someone').join(', ');
    const total = owed.reduce((s, r) => s + (Number(r.amountCents) || 0), 0);
    referralText.textContent = `This client has ${owed.length === 1 ? 'a referral credit' : `${owed.length} referral credits`} `
      + `owed (for referring ${names}).`;
    referralBtn.textContent = `Take ${I.formatMoney(total)} off this invoice`;
  }

  if (referralBtn) {
    referralBtn.addEventListener('click', async () => {
      if (!current || !window.ReferralsUI) return;
      referralBtn.disabled = true;
      try {
        const applied = await window.ReferralsUI.applyTo(current);
        await save();
        renderLines();
        renderTotals();
        if (applied.length) toast('Referral credit added');
      } finally {
        referralBtn.disabled = false;
        renderReferral();
      }
    });
  }

  if (emailStatusCheckBtn) {
    emailStatusCheckBtn.addEventListener('click', async () => {
      if (!current || !current.emailProviderId) return;
      if (!window.EmailService || !window.EmailService.checkEmailStatus) {
        toast('Sign in and go online to check delivery status.');
        return;
      }
      emailStatusCheckBtn.disabled = true;
      emailStatusCheckBtn.textContent = 'Checking…';
      try {
        const result = await window.EmailService.checkEmailStatus(current.emailProviderId);
        current.emailStatus = result.status || current.emailStatus;
        current = await save();
        renderEmailStatus();
      } catch (err) {
        if (window.ErrorLog) window.ErrorLog.note(err, 'invoice: email status check');
        toast('Could not check status: ' + (err.message || err));
      } finally {
        emailStatusCheckBtn.disabled = false;
        emailStatusCheckBtn.textContent = 'Check status';
      }
    });
  }

  // ---------- field wiring ----------
  clientNameInput.addEventListener('input', () => { current.clientName = clientNameInput.value; });
  clientEmailInput.addEventListener('input', () => { current.clientEmail = clientEmailInput.value; });
  propertyInput.addEventListener('input', () => { current.propertyAddress = propertyInput.value; });
  issueDateInput.addEventListener('input', () => { current.issueDate = issueDateInput.value; });
  dueDateInput.addEventListener('input', () => { current.dueDate = dueDateInput.value; });
  gstCheckbox.addEventListener('change', () => {
    current.gstRegistered = gstCheckbox.checked;
    // A referral credit is $50 off the bill either way, so its line is
    // re-worked for the new GST setting rather than left at the old one.
    if (window.Referrals) {
      for (const line of current.lineItems) {
        if (!line.referralId) continue;
        // v198: the referral's own amount, kept on the line; the business's
        // current reward only for a line made before that was kept.
        const cents = Number.isFinite(Number(line.referralAmountCents)) && line.referralAmountCents != null
          ? Number(line.referralAmountCents)
          : (window.Referrals.amountCents ? window.Referrals.amountCents() : window.Referrals.AMOUNT_CENTS);
        line.unitAmountCents = window.Referrals.creditLine({ id: line.referralId, amountCents: cents },
          { gstRegistered: current.gstRegistered }).unitAmountCents;
      }
      renderLines();
    }
    renderTotals();
  });

  // v199: drag to reorder the lines (motion.js). Not on a paid invoice,
  // which is locked; the handles are disabled there too.
  if (window.Motion) {
    window.Motion.reorderable(linesWrap, {
      item: '.invoice-line',
      handle: '.reorder-handle',
      onMove: (from, to) => {
        if (!current || isLocked(current)) return;
        const [moved] = current.lineItems.splice(from, 1);
        current.lineItems.splice(to, 0, moved);
        renderLines();
        renderTotals();
        const handles = linesWrap.querySelectorAll('.reorder-handle');
        if (handles[to]) handles[to].focus();
      },
    });
  }

  addLineBtn.addEventListener('click', () => {
    current.lineItems.push({ id: DB.uid(), description: '', quantity: 1, unitAmountCents: 0, taxExempt: false });
    renderLines();
    renderTotals();
  });

  // opts.autosave: the screen's own timed save, while typing (v209 review:
  // square.js sends a change to Square on a real save, not on every one).
  async function save(opts) {
    current = await DB.saveInvoice(current, opts && opts.autosave ? { autosave: true } : undefined);
    // A credit line taken off goes back to being owed; see referrals-ui.js.
    if (window.ReferralsUI) await window.ReferralsUI.reconcileInvoice(current).catch((e) => console.warn('[invoice-ui] referral check failed:', e.message || e));
    // Remember what was charged so the next invoice of this kind starts close
    // to done — the second one should be nearly a single tap.
    const job = await DB.getJob(current.jobId);
    // v210 review: per service (I.rateKeyFor), so one service's lines and
    // price never start another service's invoice.
    I.rememberRates(I.rateKeyFor ? I.rateKeyFor(job) : (job && job.jobType), current.lineItems);
    return current;
  }

  // A new invoice is written to the database the moment it's opened (see
  // InvoiceUI.open below), so unlike a report section this is never really
  // "unsaved" in the sense of not existing anywhere — but every line item
  // typed after that point lives only in `current` until Save or Back is
  // tapped, same gap as reports had: a phone lock or a call coming in mid
  // invoice loses whatever was typed since the last tap, with nothing to
  // recover it. Same fix, same cadence.
  let autosaveTimer = null;

  async function autosaveNow() {
    if (!current || view.classList.contains('hidden')) return;
    try { await save({ autosave: true }); } catch (e) {
      console.warn('[invoice-ui] autosave failed:', e.message || e);
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !view.classList.contains('hidden')) autosaveNow();
  });

  function startAutosave() {
    if (autosaveTimer) clearInterval(autosaveTimer);
    autosaveTimer = setInterval(autosaveNow, 20000);
  }

  function stopAutosave() {
    if (autosaveTimer) { clearInterval(autosaveTimer); autosaveTimer = null; }
  }

  // What stops an invoice being called finished (overnight run, 29 Nov 2026:
  // the tester saved one with no name, a 1901 issue date, a due date before
  // it and a -$99,999 line, then marked it paid). A draft with gaps is still
  // kept, it is just not called "saved" as if it were done; paid needs it whole.
  function invoiceProblems(inv, forPaid) {
    const out = [];
    if (!String(inv.clientName || '').trim()) out.push('Enter who the invoice is to.');
    const email = String(inv.clientEmail || '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) out.push('That email address does not look right.');
    const issued = Date.parse(inv.issueDate || '');
    const issuedYear = Number.isFinite(issued) ? new Date(issued).getFullYear() : 0;
    const thisYear = new Date().getFullYear();
    if (issuedYear < 2000 || issuedYear > thisYear + 1) out.push('Check the issue date.');
    else {
      const due = Date.parse(inv.dueDate || '');
      if (inv.dueDate && Number.isFinite(due) && due < issued) out.push('The due date is before the issue date.');
    }
    if ((inv.lineItems || []).some((l) => Number(l.quantity) < 0)) out.push('A quantity cannot be below zero.');
    if (I.computeTotals(inv).totalCents < 0) out.push('The total is below zero: a discount cannot be more than the invoice.');
    if (forPaid && !(inv.lineItems || []).some((l) => Number(l.quantity) > 0 && l.unitAmountCents > 0)) out.push('Add a priced line first.');
    return out;
  }

  saveBtn.addEventListener('click', async () => {
    await save();
    const problems = invoiceProblems(current);
    toast(problems.length ? `Kept as a draft. ${problems[0]}` : 'Invoice saved');
  });

  backBtn.addEventListener('click', async () => {
    await save();
    stopAutosave();
    hide(view);
    if (returnToJobId && window.showJobViewById) window.showJobViewById(returnToJobId);
    else if (window.showJobListView) window.showJobListView();
  });

  // Why a technician's invoice did not go to Xero, from what Sync.pushInvoice
  // answered (v210, v209 check R3). A refusal used to read "try again when
  // you have signal", which no amount of signal fixes.
  function xeroPushWords(pushed) {
    const r = pushed && pushed.result;
    if (r === 'refused' || r === 'skipped') {
      return "Scope's server would not take this invoice from your login, so it cannot go to Xero. "
        + 'Most likely its job is now assigned to someone else. Ask the office to check that job.';
    }
    if (r === 'error' && pushed.jobNotThere) {
      return "This invoice's job has not reached Scope's cloud yet, so the invoice cannot go to Xero. Try again in a minute.";
    }
    if (r === 'waiting') return 'This invoice gets its number once you are online. Try again when you have signal.';
    return "This invoice has to reach Scope's cloud before it can go to Xero. Try again when you have signal.";
  }

  xeroBtn.addEventListener('click', async () => {
    if (!window.Xero) { toast('Xero is not configured.'); return; }
    const totals = I.computeTotals(current);
    if (totals.totalCents <= 0) { toast('Add at least one line with an amount before sending to Xero.'); return; }
    if (!String(current.clientName || '').trim()) { toast('Enter who the invoice is billed to first.'); return; }
    if (!await ensureNumberNow()) return;

    // Pushing into a real accounting system is not undoable from here, so it
    // is always an explicit confirmation naming the amount and the client.
    const ok = await askConfirm(
      `${current.number}\n${current.clientName}\n${I.formatMoney(totals.totalCents)}${totals.gstRegistered ? ' incl GST' : ''}\n\n` +
      `It will not be sent to the client — you review and send it from Xero.`,
      { title: 'Create a DRAFT invoice in Xero?', okLabel: 'Send to Xero' }
    );
    if (!ok) return;

    await save();
    xeroBtn.disabled = true;
    xeroBtn.textContent = 'Sending to Xero…';
    try {
      // A technician's invoice goes to Xero as Scope's cloud holds it (v209
      // review: the server no longer takes the phone's word for the lines),
      // so this version has to be there first.
      const w = I.access ? I.access() : { admin: true };
      if (!w.admin && window.Sync && typeof window.Sync.pushInvoice === 'function') {
        const pushed = await window.Sync.pushInvoice(current);
        const r = pushed && pushed.result;
        if (r === 'renumbered') {
          // Its number changed on the way (sync.js says so): look again first.
          const stored = await DB.getInvoice(current.id).catch(() => null);
          if (stored && stored.number) { current.number = stored.number; renderSubtitle(); }
          return;
        }
        if (r !== 'stored') {
          toast(xeroPushWords(pushed));
          return;
        }
      }
      const result = await window.Xero.createInvoice(current);
      current.xeroInvoiceId = result.xeroInvoiceId;
      current.xeroStatus = result.xeroStatus;
      current.status = 'sent';
      await DB.saveInvoice(current);
      toast(`Draft created in Xero (${result.xeroInvoiceNumber || current.number})`);
    } catch (err) {
      if (window.ErrorLog) window.ErrorLog.note(err, 'invoice: send to Xero');
      toast('Xero: ' + (err.message || err));
    } finally {
      renderXeroState();
    }
  });

  emailBtn.addEventListener('click', async () => {
    // v198: the demo shows the email the client would get, and sends nothing.
    if (window.IS_DEMO && window.DemoSend) {
      try { await window.DemoSend.invoiceEmail({ invoice: current, gstRegistered: current.gstRegistered }); } catch (e) { toast('The sample email could not be shown.'); }
      return;
    }
    if (!window.EmailService) { toast('Email sending is not set up.'); return; }
    const to = (current.clientEmail || '').trim();
    if (!to) { toast('Add the client email address first.'); return; }
    const problems = invoiceProblems(current, true);
    if (problems.length) { toast(problems[0]); return; }
    if (!await ensureNumberNow()) return;
    const totals = I.computeTotals(current);
    if (!await askConfirm(`Email ${current.number} for ${I.formatMoney(totals.totalCents)} to ${to}?`,
      { title: 'Send this invoice?', okLabel: 'Send' })) return;

    await save();
    emailBtn.disabled = true;
    const originalLabel = emailBtn.textContent;
    emailBtn.textContent = 'Sending…';
    try {
      const pdfBlob = await generateInvoicePdfBlob();
      // What else goes with the email (v209 hook: the Square copy's "Pay
      // online" link, part B). Nothing registered: nothing extra.
      // The Square copy is made first when the business copies invoices to
      // Square, so the email can carry its link: up to 20 seconds.
      const extras = await I.emailExtras(current, window.SquareCopy && window.SquareCopy.on() ? 20000 : undefined);
      const sendResult = await window.EmailService.sendReportEmail({
        recipientEmail: to,
        recipientName: current.clientName,
        jobName: `${current.number}`,
        documentKind: 'invoice',
        taxInvoice: totals.gstRegistered,
        pdfBlob,
        extras,
      });
      // Same reasoning as report.js's emailReport: the id Resend hands back
      // is the only way to ever ask "did this arrive" later, via
      // check-email-status.
      if (sendResult && sendResult.id) {
        current.emailProviderId = sendResult.id;
        current.emailedAt = Date.now();
        current.emailStatus = 'sent';
        // Emailed is sent: it is owed from now on (v157). It stayed a draft,
        // so it never showed as outstanding or on the client's page.
        current.status = 'sent';
        current = await save();
        renderEmailStatus();
      }
      toast('Invoice emailed to ' + to);
      // The sent invoice also goes in the client's SharePoint folder
      // (sharepoint.js; silent until SharePoint is set up).
      if (window.SharePoint) window.SharePoint.copyInvoiceQuietly(current, pdfBlob);
    } catch (err) {
      if (window.ErrorLog) window.ErrorLog.note(err, 'invoice: email the invoice');
      toast('Could not email the invoice: ' + (err.message || err));
    } finally {
      emailBtn.disabled = false;
      emailBtn.textContent = originalLabel;
    }
  });

  // ---------- printable / PDF ----------
  const INVOICE_STYLE = `
    body{font-family:Arial,Helvetica,sans-serif;color:#222;margin:0;padding:28px;}
    .brand{font-weight:bold;font-size:20px;color:var(--brand-text,#c0552a);}
    .brand-logo{display:block;max-height:64px;max-width:240px;margin-bottom:8px;}
    .grand{border-top-color:var(--brand,#333) !important;}
    h1{font-size:26px;margin:6px 0 2px;}
    .muted{color:#666;font-size:13px;}
    .meta{display:flex;justify-content:space-between;margin:22px 0;gap:24px;}
    table{width:100%;border-collapse:collapse;margin-top:10px;}
    th{text-align:left;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#666;border-bottom:2px solid #ddd;padding:8px 6px;}
    td{padding:9px 6px;border-bottom:1px solid #eee;font-size:14px;}
    td.num,th.num{text-align:right;}
    .totals{margin-left:auto;margin-top:16px;width:280px;}
    .totals div{display:flex;justify-content:space-between;padding:6px 0;font-size:14px;}
    .totals .grand{border-top:2px solid #333;font-weight:bold;font-size:17px;padding-top:10px;}
    @media print{.no-print{display:none;}}
  `;

  // "2026-11-17" as "17 Nov 2026" on the printed copy.
  const printDay = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? fmtDay(new Date(iso + 'T00:00:00')) : (iso || ''));

  function buildInvoiceHtml() {
    const totals = I.computeTotals(current);
    // A tax invoice has to say who issued it and their ABN (ATO). A business
    // that is not registered for GST must not call it a tax invoice at all.
    const org = (window.Org && window.Org.get()) || {};
    const issuer = [
      org.abn ? 'ABN ' + org.abn : '',
      org.address, org.phone, org.email,
    ].filter(Boolean).map((x) => `<div class="muted">${escapeHtml(x)}</div>`).join('');
    const rows = current.lineItems.map((l) => `
      <tr>
        <td>${escapeHtml(l.description || '')}${l.taxExempt ? ' <span class="muted">(GST-free)</span>' : ''}</td>
        <td class="num">${escapeHtml(String(l.quantity))}</td>
        <td class="num">${I.formatMoney(l.unitAmountCents)}</td>
        <td class="num">${I.formatMoney(I.lineSubtotalCents(l))}</td>
      </tr>`).join('');

    // The business's logo and colour (v196), the same way the reports carry them.
    const logo = window.Org && window.Org.logo && window.HtmlSafe ? window.HtmlSafe.imageSrc(window.Org.logo()) : '';
    const brandVars = window.Org && window.Org.brandVars ? window.Org.brandVars() : '';
    return `<div class="invoice-body" style="${brandVars}">
      ${logo ? `<img class="brand-logo" src="${logo}" alt="">` : ''}
      <div class="brand">${escapeHtml((window.Org && window.Org.businessName()) || "")}</div>
      ${issuer}
      <h1>${totals.gstRegistered ? 'Tax Invoice' : 'Invoice'}</h1>
      <div class="muted">${escapeHtml(I.numberLabel(current))}</div>
      <div class="meta">
        <div>
          <div class="muted">Bill to</div>
          <div><strong>${escapeHtml(current.clientName || '')}</strong></div>
          <div class="muted">${escapeHtml(current.propertyAddress || '')}</div>
          <div class="muted">${escapeHtml(current.clientEmail || '')}</div>
        </div>
        <div>
          <div class="muted">Issued: ${escapeHtml(printDay(current.issueDate))}</div>
          <div class="muted">Due: ${escapeHtml(printDay(current.dueDate))}</div>
        </div>
      </div>
      <table>
        <thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Amount</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="totals">
        <div><span>Subtotal</span><span>${I.formatMoney(totals.subtotalCents)}</span></div>
        ${totals.gstRegistered ? `<div><span>GST (10%)</span><span>${I.formatMoney(totals.gstCents)}</span></div>` : ''}
        <div class="grand"><span>${totals.gstRegistered ? 'Total incl GST' : 'Total'}</span><span>${I.formatMoney(totals.totalCents)}</span></div>
      </div>
    </div>`;
  }

  printBtn.addEventListener('click', () => {
    const w = window.open('', '_blank');
    if (!w) { toast('Allow pop-ups to print the invoice'); return; }
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(current.number || 'Invoice')}</title>
      <style>${INVOICE_STYLE}</style></head><body>
      <p><button type="button" class="no-print" data-print>Print / Save as PDF</button></p>
      ${buildInvoiceHtml()}</body></html>`);
    w.document.close();
    window.Common.wirePrint(w);
  });

  // Same on-screen-overlay approach report.js uses — html2canvas captures from
  // real viewport position, so an off-screen element rasterizes blank.
  async function generateInvoicePdfBlob() {
    await window.Common.ensureHtml2pdf();
    const overlay = window.Common.pdfSheet();
    const container = document.createElement('div');
    container.style.width = '800px';
    container.style.margin = '0 auto';
    const style = document.createElement('style');
    style.textContent = INVOICE_STYLE;
    container.appendChild(style);
    const content = document.createElement('div');
    content.innerHTML = buildInvoiceHtml();
    container.appendChild(content);
    overlay.appendChild(container);
    document.body.appendChild(overlay);
    try {
      await window.Common.settled(container);
      return await window.html2pdf()
        .set({ margin: 10, filename: (current.number || 'Invoice') + '.pdf', html2canvas: { scale: 2 }, jsPDF: { unit: 'pt', format: 'a4' } })
        .from(container)
        .outputPdf('blob');
    } finally {
      document.body.removeChild(overlay);
    }
  }

  // ---------- who may open which (v209) ----------
  // The owner opens every invoice; a technician those of their own jobs; a
  // subcontractor none. The job screen only offers the button to the right
  // people, so this answers a forced open (a search result, a stale link).
  function refusal(job) {
    const w = I.access();
    if (w.sub) return 'Invoices are made by the business you work for.';
    if (w.admin) return '';
    if (!w.invoicing) return 'Invoicing from your login is not switched on yet. Ask the business owner.';
    if (!I.mayInvoiceJob(job, w)) return job ? 'This job is assigned to someone else, so its invoice is theirs.' : 'That invoice is no longer here.';
    return '';
  }

  function showView() {
    renderAll();
    if (window.hideAllAppViews) window.hideAllAppViews();
    else document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    show(view);
    startAutosave();
    // One opened without its number (made with no signal) asks for it now.
    if (current && !current.number) I.numberInvoice(current).catch(() => {});
  }

  // ---------- opening a job's invoice ----------
  const opening = new Set();
  async function openJob(jobId) {
    const job = await DB.getJob(jobId);
    if (!job) return;
    const no = refusal(job);
    if (no) { toast(no); return; }
    returnToJobId = jobId;
    const existing = await DB.getInvoicesForJob(jobId);
    if (existing.length) {
      current = existing[0];
    } else {
      const report = await DB.getReport(jobId);
      current = I.buildDraftInvoice(job, report, await DB.getAllInvoices());
      // Saved first, and the screen shown straight away (v209 review: it
      // waited on the business's counter, and with weak signal nothing
      // happened for as long as that took). Its number comes from the
      // counter just after (showView), or later with no signal; never this
      // device's own count where the counter exists.
      current = await DB.saveInvoice(current);
      // "Credit to their next service": a referral credit this client has
      // earned goes on the first invoice made for them after it was earned.
      if (window.ReferralsUI) {
        try {
          const applied = await window.ReferralsUI.applyTo(current);
          if (applied.length) {
            current = await DB.saveInvoice(current);
            toast(applied.length === 1
              ? `Referral credit added: ${window.Referrals && window.Referrals.dollars ? window.Referrals.dollars(applied[0].amountCents) : '$50'} off for referring ${applied[0].referredName || 'someone'}.`
              : `${applied.length} referral credits added.`);
          }
        } catch (e) {
          if (window.ErrorLog) window.ErrorLog.note(e, 'invoice: referral credit');
        }
      }
    }
    showView();
  }

  // ---------- public entry ----------
  window.InvoiceUI = {
    printableHtml: () => (current ? buildInvoiceHtml() : ''),
    // Opens the newest invoice for a job, or builds a fresh draft.
    async open(jobId) {
      // Once at a time per job (v209 review): a second tap while the first
      // was still asking the counter made a second draft.
      if (!jobId || opening.has(jobId)) return;
      opening.add(jobId);
      try { await openJob(jobId); } finally { opening.delete(jobId); }
    },
    // The invoice on screen, if the invoice screen is showing (square.js
    // leaves that one alone while it is being typed on).
    openId: () => (current && view && !view.classList.contains('hidden') ? current.id : ''),
    // Opens one particular invoice (v208): a search result or a line on the
    // PC home screen names the invoice, and a job can have more than one.
    // Back still returns to its job.
    async openById(invoiceId) {
      const inv = invoiceId ? await DB.getInvoice(invoiceId) : null;
      if (!inv) { toast('That invoice is no longer here.'); return; }
      const job = inv.jobId ? await DB.getJob(inv.jobId) : null;
      const no = refusal(job);
      if (no) { toast(no); return; }
      returnToJobId = inv.jobId || null;
      current = inv;
      showView();
    },
    // Whether the person signed in may delete invoices (v209: the owner only).
    // The screen offers no delete; this is for anything that might.
    mayDelete: () => I.mayDeleteInvoices(),
    // What a technician is told when their invoice could not go to Xero (v210).
    xeroPushWords,
  };
})();
