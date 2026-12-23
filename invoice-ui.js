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
  // v211: where Back goes when the invoice was opened from Money (Business
  // figures): back to Money, on the list it came from, not to the job.
  let returnTo = null;
  // v214: opened from a client's record (its Invoices list): Back returns there.
  // v237 review (R3-4): opened from "What's new" on the job list: Back goes
  // straight back there (opts.back), not to the invoice's job.
  const returnFrom = (opts) => (opts && opts.from === 'business' ? { kind: 'business', list: String(opts.list || '') }
    : opts && opts.from === 'client' && opts.clientId ? { kind: 'client', clientId: String(opts.clientId) }
      : opts && typeof opts.back === 'function' ? { kind: 'back', fn: opts.back } : null);
  // The copy this screen last read from or wrote to the database (v211,
  // button-mash H5). A field of `current` that still matches it was not
  // changed on this screen, so a newer stored value (marked paid on Alex's
  // phone, a sync pull, Square) is taken rather than written back over.
  // Before, an invoice left open on the PC wrote its old unpaid copy back
  // within 20 seconds, and the money showed as owed again.
  let base = null;
  const sameValue = (a, b) => (window.SyncMerge && window.SyncMerge.sameValue
    ? window.SyncMerge.sameValue(a, b) : JSON.stringify(a) === JSON.stringify(b));
  const copyOf = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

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
        if (isLocked(current)) return;
        current.lineItems.splice(idx, 1);
        renderLines();
        renderTotals();
        // v230 review (R2-1): the next line slides up under the finger, and
        // the second tap of a double tap took it too.
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
      });
      head.appendChild(removeBtn);
      card.appendChild(head);

      const descRow = document.createElement('div');
      descRow.className = 'product-card-field';
      descRow.appendChild(Object.assign(document.createElement('label'), { textContent: 'Description' }));
      const desc = document.createElement('input');
      desc.type = 'text';
      desc.value = line.description || '';
      desc.addEventListener('input', () => { if (!isLocked(current)) line.description = desc.value; });
      descRow.appendChild(desc);
      card.appendChild(descRow);

      const numRow = document.createElement('div');
      numRow.className = 'row gap';

      const qtyWrap = document.createElement('div');
      qtyWrap.className = 'product-card-field flex1';
      qtyWrap.appendChild(Object.assign(document.createElement('label'), { textContent: 'Qty' }));
      // v211: a text box like the price, not type=number. The browser
      // dropped the comma from "1,5" (15 times the price, without a word)
      // and handed an empty string for ".5" or "1e3" part way through.
      const qty = document.createElement('input');
      qty.type = 'text';
      qty.inputMode = 'decimal';
      qty.className = 'invoice-qty';
      qty.max = String(I.MAX_QUANTITY);
      qty.value = line.quantity;
      // The quantity the box held before this edit: an emptied box, or one
      // that is not a number, goes back to it.
      let qtyBefore = line.quantity;
      qty.addEventListener('focus', () => { qtyBefore = line.quantity; });
      qty.addEventListener('input', () => {
        if (isLocked(current)) return;
        const n = parseQty(qty.value);
        line.quantity = n === null ? qtyBefore : Math.min(I.MAX_QUANTITY, Math.max(0, n));
        showLineTotal();
        renderTotals();
      });
      // The box shows what was kept: "-5" was held at 0 while the box still read -5.
      // v201: and says why, so a changed number is never a silent surprise.
      qty.addEventListener('blur', () => {
        const typed = qty.value.trim();
        const n = parseQty(typed);
        if (n === null) {
          line.quantity = qtyBefore;
          qty.value = String(qtyBefore);
          showLineTotal();
          renderTotals();
          toast(`The quantity has to be a number, so it is back to ${qtyBefore}.`);
          return;
        }
        qty.value = String(line.quantity);
        if (n < 0) toast('A quantity cannot be below 0. For money off, use a negative price.');
        else if (n > I.MAX_QUANTITY) toast(`The most a quantity can be is ${I.MAX_QUANTITY}.`);
        qtyBefore = line.quantity;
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
        if (isLocked(current)) return;
        line.unitAmountCents = I.centsFromInput(amt.value);
        showLineTotal();
        renderTotals();
      });
      amt.addEventListener('blur', () => {
        const typed = amt.value.trim();
        const shown = line.unitAmountCents ? (line.unitAmountCents / 100).toFixed(2) : '';
        // v201: a price that could not be read, or was held at the limit,
        // is said in words rather than quietly changed.
        // The same test centsFromInput uses for what a price is. A comma
        // only between thousands (v211 review): "1,5" is not $15.
        const plain = I.plainMoney ? I.plainMoney(typed) : typed.replace(/[$,\s]/g, '');
        const readable = plain != null && /^-?(\d+\.?\d*|\.\d+)$/.test(plain);
        if (typed && (!readable || Math.round(Number(plain) * 100) !== line.unitAmountCents)) {
          const comma = !readable && typed.includes(',') ? ' Use a full stop for cents, like 12.50.' : '';
          toast(!readable ? `"${typed.slice(0, 20)}" is not a price, so the line is $0.00.${comma}`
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
      exempt.addEventListener('change', () => { if (isLocked(current)) { exempt.checked = !!line.taxExempt; return; } line.taxExempt = exempt.checked; renderTotals(); });
      exemptLabel.appendChild(exempt);
      exemptLabel.appendChild(document.createTextNode('GST-free line'));
      card.appendChild(exemptLabel);

      // v214 review: a plan line shows the ex-GST amount, which is not the
      // price agreed with the client, so the agreed price is said under it.
      if (line.planLineId && Number.isInteger(line.planPriceCents) && current.gstRegistered !== false) {
        card.appendChild(Object.assign(document.createElement('p'), {
          className: 'invoice-plan-note',
          textContent: `Agreed on the action plan at ${I.formatMoney(line.planPriceCents)} including GST.`,
        }));
      } else if (line.planRounding) {
        card.appendChild(Object.assign(document.createElement('p'), {
          className: 'invoice-plan-note',
          textContent: 'So the invoice comes to the agreed price to the cent.',
        }));
      }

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
    // v226 (NAV-3): a new one not kept yet is kept first, so a number taken
    // from the counter always belongs to an invoice that exists.
    if (isUnsavedNew()) await save();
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

  // ---------- another copy saved meanwhile (v211, button-mash H5) ----------
  // Takes into `current` what was saved somewhere else since this screen read
  // the invoice: each field this screen has not changed takes the stored
  // value; a field changed here keeps what was typed or tapped. Returns the
  // names of the fields taken.
  const TYPED_FIELDS = ['clientName', 'clientEmail', 'propertyAddress', 'issueDate', 'dueDate', 'gstRegistered', 'lineItems'];
  let writes = 0; // this screen's own writes, counted: a read that crossed one is stale
  async function takeStored() {
    if (!current || !current.id || !base) return [];
    const id = current.id;
    const seen = writes;
    const stored = await DB.getInvoice(id).catch(() => null);
    if (!stored || !current || current.id !== id || !base || seen !== writes) return [];
    if (sameValue(stored, base)) return [];
    const taken = [];
    const keys = new Set([...Object.keys(stored), ...Object.keys(base), ...Object.keys(current)]);
    for (const k of keys) {
      if (k === 'id' || !sameValue(current[k], base[k])) continue;
      if (sameValue(current[k], stored[k])) continue;
      if (Object.prototype.hasOwnProperty.call(stored, k)) current[k] = copyOf(stored[k]);
      else delete current[k];
      if (k !== 'updatedAt') taken.push(k);
    }
    base = copyOf(stored);
    return taken;
  }

  // The screen shows what was taken. Lines and boxes are only redrawn when
  // one of them changed, so a box being typed in is left alone otherwise.
  function showTaken(taken, wasPaid) {
    if (!taken.length || !current) return;
    if (taken.some((k) => TYPED_FIELDS.includes(k))) renderAll();
    else { renderSubtitle(); renderPaid(); renderEmailStatus(); renderXeroState(); renderSquare(); }
    if (wasPaid !== !!current.paidAt) {
      toast(current.paidAt ? 'This invoice has just been marked paid somewhere else.' : 'This invoice has just been marked not paid somewhere else.');
    }
  }

  let refreshing = null;
  function refreshFromStored() {
    if (!current || view.classList.contains('hidden')) return Promise.resolve([]);
    if (refreshing) return refreshing;
    const wasPaid = !!current.paidAt;
    refreshing = takeStored()
      .then((taken) => { showTaken(taken, wasPaid); return taken; })
      .catch(() => [])
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  // When it is looked at again, after a sync, and when something else on
  // this device saves it (a save from this screen is not "something else").
  let ownSaves = 0;
  document.addEventListener('scope-invoice-saved', (e) => {
    const inv = e && e.detail && e.detail.invoice;
    if (ownSaves || !inv || !current || inv.id !== current.id) return;
    refreshFromStored();
  });
  document.addEventListener('scope-sync-state', () => { refreshFromStored(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshFromStored(); });
  window.addEventListener('focus', () => { refreshFromStored(); });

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
    // v212 review: with more than one address the headline is the client's.
    const label = window.SendSheet && window.SendSheet.statusHeadline
      ? window.SendSheet.statusHeadline(current, EMAIL_STATUS_LABELS)
      : (EMAIL_STATUS_LABELS[current.emailStatus] || (current.emailStatus || 'Sent'));
    emailStatusText.textContent = `📧 ${label}${when ? ' · ' + when : ''}`;
    // v212: one line per address, when it went to more than the client and
    // that list is about the latest send.
    if (window.SendSheet) window.SendSheet.drawSends(emailStatusRow, window.SendSheet.currentSends ? window.SendSheet.currentSends(current) : current.emailSends, EMAIL_STATUS_LABELS);
  }

  // ---------- paid (v121) ----------
  // Xero's word first. Marking paid by hand is for money that never went
  // through Xero (cash, a transfer recorded nowhere else), and says so.
  const fmtDay = window.Common.fmtDay;

  // A paid invoice is a record of money taken (break-it run, 28 Nov 2026):
  // every field stayed editable after Mark as paid, so the amount on a paid
  // invoice could be changed with nothing to show it ever said otherwise.
  // Paid locks it; "Undo: not paid" unlocks it, which is a deliberate step.
  // v218 (30-user test, B02): a SENT invoice is locked too. One already
  // emailed and in Xero was changed with no warning and saved itself (a
  // slipped zero took $489.50 to $4,251.50), so Scope, Xero and the client's
  // copy had three amounts under one number. Changing one now takes a
  // deliberate step ("Change a sent invoice") with a reason, and the reason
  // and the old and new totals are kept on the invoice (sentChanges).
  // A copy in Square the client can pay counts as sent too.
  const inSquare = (inv) => !!inv && !!inv.squareInvoiceId && !!(window.SquareCopy && window.SquareCopy.live && window.SquareCopy.live(inv));
  const isSentInvoice = (inv) => !!inv && (inv.status === 'sent' || !!inv.emailedAt || !!inv.xeroInvoiceId || inSquare(inv));
  // The change being made to a sent invoice, once its reason is given:
  // { id, reason, at, oldTotalCents, start } (start: its typed fields then).
  let changing = null;
  const changingThis = (inv) => !!changing && !!inv && changing.id === inv.id;
  const sentLocked = (inv) => isSentInvoice(inv) && !window.Invoicing.isPaid(inv) && !changingThis(inv);
  const isLocked = (inv) => window.Invoicing.isPaid(inv) || sentLocked(inv);
  // Where a sent invoice went, in words: "the client and Xero".
  const wentTo = (inv) => {
    const xero = !!inv.xeroInvoiceId;
    const square = inSquare(inv);
    const client = !!inv.emailedAt || (!xero && !square && inv.status === 'sent');
    const places = [client ? 'the client' : '', xero ? 'Xero' : '', square ? 'Square' : ''].filter(Boolean);
    if (!places.length) return 'the client';
    return places.length === 1 ? places[0] : `${places.slice(0, -1).join(', ')} and ${places[places.length - 1]}`;
  };
  // What will not change by itself, and what to do about it.
  const notByItself = (inv) => {
    const xero = !!inv.xeroInvoiceId;
    const square = !!(window.SquareCopy && window.SquareCopy.live && window.SquareCopy.live(inv));
    return `${xero ? 'Xero and the client\'s copy will not change by themselves: change it in Xero too, and send the client the new copy.'
      : 'The client\'s copy will not change by itself: send the client the new copy.'}`
      + (square ? ' The Square copy and its pay-online link are updated when you save.' : '');
  };

  // The typed fields of an invoice, as one value to compare.
  const typedOf = (inv) => JSON.stringify(TYPED_FIELDS.map((k) => (inv ? inv[k] : undefined)));
  const whatChanged = (before, after) => {
    const names = { clientName: 'who it is to', clientEmail: 'email', propertyAddress: 'property', issueDate: 'issue date',
      dueDate: 'due date', gstRegistered: 'GST', lineItems: 'lines' };
    return TYPED_FIELDS.filter((k) => JSON.stringify(before ? before[k] : undefined) !== JSON.stringify(after ? after[k] : undefined))
      .map((k) => names[k] || k);
  };

  function sentChangeButton() {
    let btn = el('invoice-change-sent-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'invoice-change-sent-btn';
      btn.className = 'btn btn-outline full invoice-change-sent-btn';
      btn.textContent = 'Change a sent invoice';
      btn.addEventListener('click', () => { startSentChange(); });
    }
    return btn;
  }

  // The changes made after it was sent, newest last, on the screen only
  // (never on the client's copy).
  function renderSentChanges(anchor) {
    let box = el('invoice-sent-changes');
    if (!box && anchor && anchor.parentNode) {
      box = document.createElement('div');
      box.id = 'invoice-sent-changes';
      box.className = 'invoice-sent-changes';
      anchor.parentNode.insertBefore(box, anchor.nextSibling);
    }
    if (!box) return;
    const list = current && Array.isArray(current.sentChanges) ? current.sentChanges : [];
    box.classList.toggle('hidden', !list.length);
    box.innerHTML = list.length
      ? `<strong>Changed after it was sent</strong><ul>${list.map((c) => `<li>${escapeHtml(
        `${c.at ? new Date(c.at).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}: `
        + `${I.formatMoney(c.oldTotalCents)} to ${I.formatMoney(c.newTotalCents)}`
        + `${Array.isArray(c.what) && c.what.length ? ` (${c.what.join(', ')})` : ''}. Reason: ${c.reason || ''}`
        + `${c.by ? `. By ${c.by}` : ''}.`)}</li>`).join('')}</ul>`
      : '';
  }

  function applyLock() {
    if (!current) return;
    const locked = isLocked(current);
    const fields = [clientNameInput, clientEmailInput, propertyInput, issueDateInput, dueDateInput, gstCheckbox, addLineBtn]
      .concat(Array.from(linesWrap.querySelectorAll('input, button, select, textarea')));
    for (const f of fields) if (f) f.disabled = locked;
    view.classList.toggle('invoice-locked', locked);
    drawGstRule();
    let note = el('invoice-locked-note');
    if (!note && paidRow && paidRow.parentNode) {
      note = document.createElement('p');
      note.id = 'invoice-locked-note';
      note.className = 'invoice-locked-note';
      paidRow.parentNode.insertBefore(note, paidRow.nextSibling);
    }
    const sentOnly = sentLocked(current);
    const midChange = changingThis(current) && !window.Invoicing.isPaid(current);
    if (note) {
      note.textContent = locked
        ? (String(current.xeroStatus || '').toUpperCase() === 'PAID'
          ? 'Paid, so it is locked. Any change is made in Xero.'
          : squarePaid(current)
            ? 'Paid through Square, so it is locked. Any refund is made in Square.'
            : sentOnly
              ? `Sent to ${wentTo(current)}, so it is locked. To change it, tap "Change a sent invoice".`
              : 'Paid, so it is locked. To change it, tap "Undo: not paid" first.')
        : midChange
          ? `Changing a sent invoice. It is saved, with your reason and the old and new totals, when you tap Save or Back. ${notByItself(current)}`
          : '';
      note.classList.toggle('hidden', !locked && !midChange);
      note.classList.toggle('invoice-changing-note', midChange);
    }
    const anchor = note || paidRow;
    if (anchor && anchor.parentNode) {
      const btn = sentChangeButton();
      if (btn.previousSibling !== anchor) anchor.parentNode.insertBefore(btn, anchor.nextSibling);
      btn.classList.toggle('hidden', !sentOnly);
      renderSentChanges(btn);
    }
  }

  // The deliberate step: a reason first, then the invoice can be changed.
  async function startSentChange() {
    if (!current || !sentLocked(current)) return;
    const id = current.id;
    const reason = await window.Common.askPrompt(
      `This invoice has gone to ${wentTo(current)}. Say why it needs changing. Your reason, and the old and new totals, `
      + `are noted on the invoice. ${notByItself(current)}`,
      '', { title: 'Change a sent invoice', okLabel: 'Change it', multiline: true, placeholder: 'For example: the second visit was left off' });
    if (!current || current.id !== id) return;
    if (reason === null || reason === undefined) return;
    const why = String(reason).trim();
    if (!why) { toast('Say why it needs changing first. Nothing was unlocked.'); return; }
    changing = {
      id, reason: why.slice(0, 500), at: Date.now(),
      oldTotalCents: I.computeTotals(current).totalCents,
      start: copyOf(TYPED_FIELDS.reduce((o, k) => { o[k] = current[k]; return o; }, {})),
    };
    applyLock();
    renderLines();
    toast('You can change it now. It is saved when you tap Save or Back.');
  }

  // Before a save in the middle of a change: what changed is noted on the
  // invoice (one note per change, kept up to date if it is saved again).
  // Returns true when a note was written.
  function noteSentChange() {
    // (Marked paid in the middle of a change: the change is still noted.)
    if (!changingThis(current)) return false;
    // Changed back to how it was: nothing to note, unless an earlier save of
    // this change was noted (a pause in typing), which then says so. Notes
    // are only ever added to (DB.saveInvoice joins copies), never taken off.
    const back = typedOf(current) === typedOf(changing.start);
    if (back && !changing.entryId) return false;
    const list = Array.isArray(current.sentChanges) ? current.sentChanges.slice() : [];
    const who = I.access ? I.access() : null;
    const entry = {
      id: changing.entryId || DB.uid(),
      at: Date.now(),
      by: (who && who.email) || '',
      reason: changing.reason,
      oldTotalCents: changing.oldTotalCents,
      newTotalCents: I.computeTotals(current).totalCents,
      what: back ? ['changed back'] : whatChanged(changing.start, current),
    };
    changing.entryId = entry.id;
    const at = list.findIndex((c) => c && c.id === entry.id);
    if (at >= 0) list[at] = entry; else list.push(entry);
    current.sentChanges = list;
    return back ? 'back' : true;
  }

  // Back to locked once a change is saved, or the invoice is left.
  function endSentChange() {
    if (!changing) return false;
    const was = changingThis(current);
    changing = null;
    if (was) { applyLock(); renderLines(); }
    return was;
  }

  // Square took the money (v209 part B, square-webhook): paid for good. Any
  // money given back is done in Square, so there is no "Undo: not paid".
  const squarePaid = (inv) => !!inv && !!inv.paidAt && String(inv.squareStatus || '').toUpperCase() === 'PAID';
  // v211: a quantity as typed: "2", "1.5", ".5", "1,5" (a decimal comma)
  // or "1,000" (thousands). null for anything else, "1e3" included.
  function parseQty(text) {
    let t = String(text == null ? '' : text).trim();
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
    else if (/^-?\d*,\d+$/.test(t)) t = t.replace(',', '.');
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }
  const methodWords = (m) => (m === 'Card (Square)' ? 'card through Square' : String(m || '').toLowerCase());

  function renderPaid() {
    applyLock();
    // v214: the plan's agreed lines are offered only while it is unpaid and unsent.
    renderPlanOffer();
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
      // v218 (30-user test, B22): marked paid here, on an invoice that is in
      // Xero, never reaches Xero (Scope sends Xero no payments). The screen
      // read "Paid" beside "In Xero: approved, waiting for payment".
      const toXero = current.xeroInvoiceId ? ' Record this payment in Xero too: Scope does not send payments to Xero.' : '';
      paidText.textContent = `✓ Paid${current.paidMethod ? ' by ' + methodWords(current.paidMethod) : ''} on ${fmtDay(current.paidAt)}${back ? `.${back}` : ''}${toXero ? `.${toXero}` : ''}`;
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
        : `${I.numberLabel(inv)} · ${I.formatMoney(totals.totalCents)}. If it was paid through Xero, you do not need this: it shows as paid by itself.`
          // v218 (B22): one in Xero is not marked paid there by this.
          + (inv.xeroInvoiceId ? ' Marked paid here, it is not marked paid in Xero: record the payment in Xero too.' : '');
      card.append(h, sub);
      const opener = document.activeElement;
      let answered = false;
      const done = (v) => {
        if (answered) return;
        answered = true;
        overlay.remove();
        // The invoice is under the finger now (dialog.js).
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        try { if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus(); } catch (e) { /* gone */ }
        resolve(v);
      };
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
      // v211 (button-mash run): on a phone the second tap of a double tap on
      // "Mark as paid" landed on "Bank transfer" and locked the invoice as
      // paid that way. A tap there straight after it opens is dropped, and the
      // keyboard starts on the first answer instead of behind the sheet
      // (Esc cancels it: nav-history.js presses its Cancel).
      if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(overlay);
      const first = card.querySelector('.paid-method-choice');
      if (first) { try { first.focus({ preventScroll: true }); } catch (e) { /* a nicety */ } }
    });
  }

  if (paidBtn) {
    // A full button, not a text link (v163): it is how most jobs get closed off.
    paidBtn.className = 'btn btn-outline';
    // One paid question at a time (v211, button-mash run): a double Enter on
    // a PC opened two sheets, and the second answer overwrote the first.
    let paidBusy = false;
    paidBtn.addEventListener('click', async () => {
      if (!current || paidBusy) return;
      paidBusy = true;
      let done = null;
      try { done = await markPaidOrNot(); } finally { paidBusy = false; }
      // v253: after the button is free again. It already says "Undo: not
      // paid" here, and a tap while the referrals were read did nothing.
      if (done) await afterPaid(done);
    });
  }
  async function markPaidOrNot() {
    // Marked paid (or not) somewhere else since this screen opened (v211,
    // H5): the screen now shows that and says so, rather than asking the
    // opposite of what was tapped.
    const id = current.id;
    const wasPaid = !!current.paidAt;
    await refreshFromStored();
    if (!current || current.id !== id || !!current.paidAt !== wasPaid) return;
    if (!current.paidAt) {
      const problems = invoiceProblems(current, true);
      if (problems.length) { toast(problems[0]); return; }
      // How it was paid (v163): the usability test found nowhere to say
      // "cash", and a question worded only around Xero.
      const method = await askPaidMethod(current);
      if (!method) return;
      // Marked paid meanwhile, somewhere else: that answer stands.
      if (!current || current.id !== id || current.paidAt) return;
      current.paidAt = Date.now();
      current.paidMethod = method;
    } else {
      // v218 (B02): a sent invoice stays locked once it is owed again.
      if (!await askConfirm(isSentInvoice(current)
        ? 'It will show as owed again. It has been sent, so changing it still takes "Change a sent invoice".'
        : 'It will show as owed again, and its amounts can be changed.',
        { title: 'Mark this invoice not paid?', okLabel: 'Not paid', cancelLabel: 'Keep it paid' })) return;
      if (!current || current.id !== id || !current.paidAt) return;
      // v245 (audit DATA-7): stamped, so the server knows this one is on
      // purpose. It keeps paid against any save without a new stamp (a phone
      // that never saw the payment), migration 084 invoices_keep_paid.
      current.unpaidAt = Math.max(Date.now(), Number(current.paidAt) + 1);
      current.paidAt = null;
      current.paidMethod = '';
    }
    // The one place paid is changed on purpose (db.js keeps the stored paid
    // otherwise, when this copy is older than the stored one).
    await save({ paidChanged: true });
    // v218 (B02): marked paid in the middle of a change to a sent invoice:
    // the change was noted by that save, and paid locks it from here.
    if (current.paidAt && changingThis(current)) endSentChange();
    renderPaid();
    // v199: the success tick when it is marked paid (motion.js).
    if (current.paidAt && window.Motion) window.Motion.successTick();
    return { paid: !!current.paidAt, inXero: !!current.xeroInvoiceId && String(current.xeroStatus || '').toUpperCase() !== 'PAID' };
  }
  async function afterPaid(done) {
    if (window.ReferralsUI) {
      const { newlyEarned } = await window.ReferralsUI.evaluate();
      if (newlyEarned.length) {
        const reward = window.Referrals && window.Referrals.dollars ? window.Referrals.dollars(newlyEarned[0].amountCents) : '$50';
        toast(`Marked paid. ${newlyEarned[0].referrerName || 'The client who referred them'} has earned a ${reward} referral credit.`);
        return;
      }
    }
    // v218 (B22): said again where it matters, as the toast.
    toast(done.paid
      ? (done.inXero ? 'Marked paid. Record this payment in Xero too.' : 'Marked paid')
      : 'Marked not paid');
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

  // ---------- the action plan's agreed lines (v214, E5) ----------
  // When the client agreed to lines on a Termite Management Action Plan, one
  // tap puts them on the invoice: the plan's own job, or a later job for the
  // same client at the same address within 12 months (plan-options.js
  // planOfferFor). Never done by itself, and never twice: each line keeps
  // the plan line it came from (planLineId), and a line already on any
  // invoice is not offered again. Only on an invoice still being written,
  // as with the referral credit. Built here, not in index.html, so a stale
  // cached page simply goes without it.
  const planRow = document.createElement('div');
  planRow.id = 'invoice-plan-row';
  planRow.className = 'invoice-referral-row invoice-plan-row hidden';
  const planText = document.createElement('p');
  planText.id = 'invoice-plan-text';
  const planBtn = document.createElement('button');
  planBtn.type = 'button';
  planBtn.id = 'invoice-plan-btn';
  planBtn.className = 'btn btn-outline full';
  planRow.append(planText, planBtn);
  if (addLineBtn && addLineBtn.parentNode) addLineBtn.parentNode.insertBefore(planRow, addLineBtn.nextSibling);
  // v214 review: lines from the plan that are also on another invoice (two
  // devices or two tabs adding them at once) are said, here and at Send.
  const planDouble = document.createElement('p');
  planDouble.id = 'invoice-plan-double';
  planDouble.className = 'invoice-plan-double hidden';
  planDouble.setAttribute('role', 'status');
  if (planRow.parentNode) planRow.parentNode.insertBefore(planDouble, planRow);

  const planDay = (ms) => (ms ? new Date(ms).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  async function planOffer() {
    const P = window.PlanOptions;
    if (!P || !current || !current.jobId || !stillDraft(current) || isLocked(current)) return null;
    const job = await DB.getJob(current.jobId);
    if (!job) return null;
    const [jobs, reports, invoices] = await Promise.all([
      DB.getJobs().catch(() => []), DB.getAllReports().catch(() => []), DB.getAllInvoices().catch(() => []),
    ]);
    // v214 review: a technician's phone holds only the invoices on their own
    // jobs, so lines billed on someone else's job looked new there.
    const who = I.access ? I.access() : null;
    const canSee = who && I.mayInvoiceJob ? (j) => I.mayInvoiceJob(j, who) : null;
    return P.planOfferFor({ invoice: current, job, jobs, reports, invoices, canSee });
  }
  // The other invoices that carry a plan line this one carries.
  async function planDoubles() {
    const P = window.PlanOptions;
    if (!P || !P.planLinesAlsoOn || !current) return [];
    if (!(current.lineItems || []).some((l) => l && l.planLineId)) return [];
    const invoices = await DB.getAllInvoices().catch(() => []);
    return P.planLinesAlsoOn(current, invoices);
  }
  const doubleWords = (list) => {
    const numbered = list.filter((d) => d.number).map((d) => d.number);
    const others = list.length - numbered.length;
    const parts = [];
    if (numbered.length) parts.push(`invoice${numbered.length === 1 ? '' : 's'} ${numbered.join(', ')}`);
    if (others) parts.push(others === 1 ? 'another invoice not numbered yet' : `${others} other invoices not numbered yet`);
    return `Some lines from the action plan are also on ${parts.join(' and ')}. Check the client is not billed twice.`;
  };
  // Asked before an invoice with doubled plan lines is sent anywhere.
  async function okDespiteDoubles(what) {
    let list = [];
    try { list = await planDoubles(); } catch (e) { list = []; }
    if (!list.length) return true;
    return askConfirm(doubleWords(list), { title: `${what} anyway?`, okLabel: what });
  }
  async function renderPlanDouble(ticket) {
    let list = [];
    try { list = await planDoubles(); } catch (e) { list = []; }
    if (ticket !== planDrawn) return;
    planDouble.textContent = list.length ? doubleWords(list) : '';
    planDouble.classList.toggle('hidden', !list.length);
  }
  let planDrawn = 0;
  async function renderPlanOffer() {
    const ticket = ++planDrawn;
    renderPlanDouble(ticket);
    let offer = null;
    try { offer = await planOffer(); } catch (e) { offer = null; }
    if (ticket !== planDrawn) return;
    if (!offer || (!offer.fresh.length && !offer.onOther) || offer.allOnThis) { planRow.classList.add('hidden'); return; }
    const when = planDay(offer.date);
    planRow.classList.remove('hidden');
    if (offer.unsure && offer.fresh.length) {
      planText.textContent = `The client agreed to lines on the action plan (${when}), but they may already be on an invoice `
        + 'on another job that this phone does not hold. Check with the office before adding them.';
      planBtn.classList.add('hidden');
      return;
    }
    if (!offer.fresh.length) {
      planText.textContent = `The agreed lines from the action plan (${when}) are already on another invoice.`;
      planBtn.classList.add('hidden');
      return;
    }
    const total = offer.fresh.reduce((s, l) => s + l.priceCents, 0);
    const n = offer.fresh.length;
    planText.textContent = `The client agreed to ${n} line${n === 1 ? '' : 's'} on the action plan`
      + `${offer.own ? '' : ' for this property'}, ${I.formatMoney(total)} including GST.`;
    planBtn.textContent = `Add the agreed lines from the action plan (${when})`;
    planBtn.classList.remove('hidden');
  }

  planBtn.addEventListener('click', async () => {
    if (!current || planBtn.disabled) return;
    if (!stillDraft(current) || isLocked(current)) { toast('This invoice is already sent or paid, so lines are not added to it.'); return; }
    planBtn.disabled = true;
    try {
      // Asked again at the tap, so a second tap (or another screen) cannot add them twice.
      const offer = await planOffer();
      if (!offer || !offer.fresh.length) { toast('Those lines are already on an invoice.'); return; }
      if (offer.unsure) { toast('Check with the office first: those lines may already be on another invoice.'); return; }
      const freshIds = new Set(offer.fresh.map((l) => l.id));
      const lines = window.PlanOptions.agreedInvoiceLines(
        offer.report.sections.actions.priceOptions,
        {
          gstRegistered: current.gstRegistered !== false,
          skipIds: offer.agreed.filter((l) => !freshIds.has(l.id)).map((l) => l.id),
          planJobId: offer.planJob.id,
        });
      if (!lines.length) { toast('Those lines are already on an invoice.'); return; }
      // An empty line (no words, no amount), or the $0 line a new invoice
      // starts with for an unpriced service (invoicing.js buildDraftInvoice),
      // is replaced rather than left above them.
      const job = await DB.getJob(current.jobId);
      const placeholder = String((job && job.serviceName) || '').trim().toLowerCase();
      const others = current.lineItems.filter((l) => {
        if (Number(l.unitAmountCents) || l.referralId || l.planLineId || l.planRounding) return true;
        const words = String(l.description || '').trim().toLowerCase();
        return !!words && words !== placeholder;
      });
      // v218 (30-user test, B13): the service line already on the invoice
      // (the install's own price) plus the agreed lines charged for the work
      // twice ($2,948 + $2,920 = $5,868), with only a passing message. Asked
      // now: Replace, Keep both, or (Esc, Back) nothing added at all.
      const priced = others.filter((l) => Number(l.unitAmountCents) && !l.referralId && !l.planLineId && !l.planRounding);
      let kept = others;
      let replaced = [];
      if (priced.length) {
        const id = current.id;
        const one = priced.length === 1;
        const names = priced.map((l) => `"${String(l.description || '').trim() || 'a line with no words'}"`).join(', ');
        const pricedTotal = I.computeTotals({ ...current, lineItems: priced }).totalCents;
        const agreedTotal = offer.fresh.reduce((s, l) => s + l.priceCents, 0);
        const answer = await askConfirm(
          `This invoice already has ${one ? 'the line' : 'the lines'} ${names}, ${I.formatMoney(pricedTotal)}`
          + `${current.gstRegistered !== false ? ' including GST' : ''}. The agreed lines from the action plan come to `
          + `${I.formatMoney(agreedTotal)} including GST. Keeping both charges for the work twice, unless ${one ? 'that line is' : 'those lines are'} for something else.`,
          { title: one ? 'Replace the service line with the agreed lines?' : 'Replace those lines with the agreed lines?',
            okLabel: 'Replace', cancelLabel: 'Keep both', dismissValue: null });
        if (answer === null || answer === undefined) return;
        if (!current || current.id !== id || !stillDraft(current) || isLocked(current)) return;
        if (answer === true) {
          const gone = new Set(priced);
          kept = others.filter((l) => !gone.has(l));
          replaced = priced;
        }
      }
      // One rounding line per plan, however many times its lines are added.
      const gstOn = current.gstRegistered !== false;
      current.lineItems = window.PlanOptions.reworkPlanLines
        ? window.PlanOptions.reworkPlanLines(kept.concat(lines), gstOn, gstOn)
        : kept.concat(lines);
      await save();
      renderLines();
      renderTotals();
      const added = lines.filter((l) => l.planLineId).length;
      toast(`Added ${added} line${added === 1 ? '' : 's'} from the action plan`
        + (replaced.length ? `, in place of ${replaced.length === 1 ? 'the service line' : `${replaced.length} lines`}.`
          : priced.length ? '. The lines already on it are kept too: check the client is not charged twice.' : '.'));
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'invoice: add plan lines');
      toast('The lines could not be added. Try again.');
    } finally {
      planBtn.disabled = false;
      renderPlanOffer();
    }
  });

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
        // v212: every address it went to, when it went to more than one, and
        // that list is about the latest send (v212 review).
        const sends = window.SendSheet && window.SendSheet.currentSends ? window.SendSheet.currentSends(current) : [];
        if (sends.length > 1 && window.SendSheet) {
          current.emailSends = await window.SendSheet.checkSends(sends, (id) => window.EmailService.checkEmailStatus(id));
          const mine = current.emailSends.find((s) => s.id === current.emailProviderId);
          if (mine && mine.status) current.emailStatus = mine.status;
          current = await save();
          renderEmailStatus();
          return;
        }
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
  // v218 (B02): a locked invoice (paid, or sent and not being changed) takes
  // nothing typed, even from a script or an input the browser let through.
  const open = () => !!current && !isLocked(current);
  clientNameInput.addEventListener('input', () => { if (open()) current.clientName = clientNameInput.value; });
  clientEmailInput.addEventListener('input', () => { if (open()) current.clientEmail = clientEmailInput.value; });
  propertyInput.addEventListener('input', () => { if (open()) current.propertyAddress = propertyInput.value; });
  issueDateInput.addEventListener('input', () => { if (open()) current.issueDate = issueDateInput.value; });
  dueDateInput.addEventListener('input', () => { if (open()) current.dueDate = dueDateInput.value; });
  gstCheckbox.addEventListener('change', () => {
    if (!open()) { gstCheckbox.checked = current ? current.gstRegistered !== false : gstCheckbox.checked; return; }
    // v246 (audit PROD-2): no GST on a draft until the business's ABN is in.
    if (gstCheckbox.checked && I.gstAllowed && !I.gstAllowed(current)) {
      gstCheckbox.checked = false;
      drawGstRule();
      return;
    }
    gstHeld = false;
    applyGst(gstCheckbox.checked);
  });
  function applyGst(on) {
    const gstBefore = current.gstRegistered !== false;
    current.gstRegistered = on;
    gstCheckbox.checked = on;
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
    // v214: a line from the action plan is the agreed price including GST
    // either way, so it is worked out again for the new setting too.
    // v214 review: only a line still at the plan's price; one changed by
    // hand stays as typed. The rounding line follows (plan-options.js).
    if (window.PlanOptions && window.PlanOptions.reworkPlanLines
      && current.lineItems.some((l) => l && (l.planLineId || l.planRounding))) {
      current.lineItems = window.PlanOptions.reworkPlanLines(current.lineItems, gstBefore, current.gstRegistered !== false);
      renderLines();
    }
    renderTotals();
  }

  // ---------- a tax invoice needs the ABN (v246, audit PROD-2) ----------
  // A draft of a business registered for GST, with no ABN or one that fails
  // the ATO's check, is an Invoice with no GST line: the tick is held off
  // and the screen says why and what to do. Once the ABN is in, the tick
  // comes back on by itself. A sent invoice keeps what it was sent with.
  let gstHeld = false;
  function abnNote() {
    let note = el('invoice-abn-note');
    const anchor = gstCheckbox.closest('label');
    if (!note && anchor && anchor.parentNode) {
      note = document.createElement('div');
      note.id = 'invoice-abn-note';
      note.className = 'invoice-abn-note hidden';
      note.setAttribute('role', 'status');
      anchor.parentNode.insertBefore(note, anchor.nextSibling);
    }
    return note;
  }
  const registered = () => !window.Org || typeof window.Org.gstDefault !== 'function' || window.Org.gstDefault();
  let drawingGst = false;
  function drawGstRule() {
    if (!current || drawingGst) return;
    drawingGst = true;
    try {
      const allowed = !I.gstAllowed || I.gstAllowed(current);
      if (!allowed && current.gstRegistered !== false && !isLocked(current)) {
        applyGst(false);
        gstHeld = true;
      } else if (allowed && gstHeld && !isLocked(current)) {
        gstHeld = false;
        if (current.gstRegistered === false && registered()) applyGst(true);
      }
      gstCheckbox.checked = current.gstRegistered !== false;
      if (!allowed) gstCheckbox.disabled = true;
      const note = abnNote();
      if (!note) return;
      const show = !allowed && !isLocked(current) && (gstHeld || registered());
      note.classList.toggle('hidden', !show);
      note.innerHTML = '';
      if (!show) return;
      gstHeld = true; // ticked again by itself once the ABN is in
      const owner = !I.access || I.access().admin;
      const words = document.createElement('span');
      words.textContent = owner
        ? 'This is an Invoice with no GST. A Tax Invoice needs your ABN, and it is not filled in yet (or one number is wrong).'
        : 'This is an Invoice with no GST. A Tax Invoice needs the business\'s ABN: ask the owner to add it in Settings > Business details.';
      note.appendChild(words);
      if (owner && typeof window.openBusinessDetails === 'function') {
        const go = document.createElement('button');
        go.type = 'button';
        go.className = 'btn btn-outline';
        go.id = 'invoice-abn-go';
        go.textContent = 'Add the ABN';
        // v246 review (R2-7): straight to the ABN box.
        go.addEventListener('click', () => { window.openBusinessDetails({ focus: 'abn' }); });
        note.appendChild(go);
      }
    } finally {
      drawingGst = false;
    }
  }
  // The ABN saved in Settings while an invoice is open: the rule is drawn again.
  document.addEventListener('scope-org', () => {
    if (current && !view.classList.contains('hidden')) drawGstRule();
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
    if (!current || isLocked(current)) return;
    current.lineItems.push({ id: DB.uid(), description: '', quantity: 1, unitAmountCents: 0, taxExempt: false });
    renderLines();
    renderTotals();
  });

  // opts.autosave: the screen's own timed save, while typing (v209 review:
  // square.js sends a change to Square on a real save, not on every one).
  // opts.paidChanged (v211): only the paid / not paid buttons pass it.
  let lastNoted = false; // whether the last save noted a change to a sent invoice (v218, B02)
  async function save(opts) {
    lastNoted = noteSentChange();
    await store({ autosave: !!(opts && opts.autosave), paidChanged: !!(opts && opts.paidChanged) });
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

  // Every write of the open invoice goes through here (v211, H5): first what
  // was saved somewhere else meanwhile, then this screen's copy.
  async function store(opts) {
    const wasPaid = !!(current && current.paidAt);
    const firstKeep = isUnsavedNew();
    showTaken(await takeStored(), wasPaid);
    ownSaves += 1;
    try { current = await DB.saveInvoice(current, opts); } finally { ownSaves -= 1; }
    base = copyOf(current);
    writes += 1;
    // v226 (NAV-3): kept now, so it takes its number now (with the shared
    // counter; on the device's own count it already has one).
    if (firstKeep) {
      unsavedNewId = null;
      if (!current.number) I.numberInvoice(current).catch(() => {});
    }
    return current;
  }

  // v226 (NAV-3, bug hunt on v225): a new invoice is NOT written the moment
  // its screen opens any more. Opening "tap to invoice" or Create Invoice
  // just to look, then Back, kept a numbered draft: it used a number and
  // raised the Money totals. It is kept (and numbered) the first time
  // something is changed, saved, printed, emailed or marked paid; left
  // untouched, nothing is left behind.
  let unsavedNewId = null;
  const isUnsavedNew = () => !!unsavedNewId && !!current && current.id === unsavedNewId;
  const untouchedNew = () => isUnsavedNew() && !!base && sameValue(current, base);

  // Every line item typed lives only in `current` until Save or Back is
  // tapped, same gap as reports had: a phone lock or a call coming in mid
  // invoice loses whatever was typed since the last tap, with nothing to
  // recover it. Same fix, same cadence.
  let autosaveTimer = null;

  async function autosaveNow() {
    if (!current || view.classList.contains('hidden')) return;
    // What was saved somewhere else first, shown; then a write only if
    // something was changed on this screen since its last save (v211, H5:
    // an idle screen rewrote its whole copy every 20 seconds).
    try { await refreshFromStored(); } catch (e) {
      console.warn('[invoice-ui] autosave could not re-read the invoice:', e.message || e);
    }
    if (!current || view.classList.contains('hidden') || (base && sameValue(current, base))) return;
    // A sent invoice with a problem waits for Save or Back (L12).
    if (sentWithProblem()) return;
    // v218 (30-user test, B02): nor is a sent invoice saved by itself. Only
    // once "Change a sent invoice" has been tapped and a reason given, and
    // then every save (this one too, so a phone that locks or a call coming
    // in loses nothing) notes the reason and the old and new totals.
    if (isSentInvoice(current) && !window.Invoicing.isPaid(current) && !changingThis(current)) return;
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
    clearTimeout(typedTimer);
    typedTimer = null;
  }

  // Also a second after typing stops (v211, button-mash L6): "Update now",
  // or a reload, within the 20 seconds lost the line just typed.
  let typedTimer = null;
  view.addEventListener('input', () => {
    clearTimeout(typedTimer);
    typedTimer = setTimeout(() => { typedTimer = null; autosaveNow(); }, 1000);
  });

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

  // Gone to the client or to Xero (v211, button-mash L12): a problem on one
  // of those is not "kept as a draft", because it is not one. It is not
  // saved at all. A due date before the issue date said "Kept as a draft"
  // and was saved onto the sent invoice anyway.
  const alreadySent = (inv) => !!inv && (inv.status === 'sent' || !!inv.emailedAt || !!inv.xeroInvoiceId);
  const notSaved = (problem) => `Not saved: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`;
  const sentWithProblem = () => (alreadySent(current) ? invoiceProblems(current)[0] || '' : '');

  // Changed on screen though it is sent and locked (it cannot be, short of
  // a script): never saved that way.
  const lockedButChanged = () => sentLocked(current) && !!base && typedOf(current) !== typedOf(base);
  const LOCKED_SENT = 'Not saved: this invoice has been sent. Tap "Change a sent invoice" first.';
  // After a change to a sent invoice is saved: locked again, and said.
  function sentChangeSaved() {
    const noted = lastNoted;
    endSentChange();
    toast(noted === true ? `Change saved and noted on the invoice. ${notByItself(current)}`
      : noted === 'back' ? 'Changed back to how it was sent, and noted. It is locked again.'
        : 'Nothing was changed, so it is locked again.');
  }

  saveBtn.addEventListener('click', async () => {
    const refused = sentWithProblem();
    if (refused) { toast(notSaved(refused)); return; }
    if (lockedButChanged()) { toast(LOCKED_SENT); return; }
    const wasChanging = changingThis(current);
    await save();
    if (wasChanging) { sentChangeSaved(); return; }
    const problems = invoiceProblems(current);
    toast(problems.length ? `Kept as a draft. ${problems[0]}` : 'Invoice saved');
  });

  backBtn.addEventListener('click', async () => {
    const refused = sentWithProblem();
    if (refused) {
      // Changed here and cannot be saved: asked, starting on Keep editing.
      if (base && !sameValue(current, base) && !await askConfirm(
        `${refused} This invoice has already gone out, so it is not saved like this.`,
        { title: 'Not saved', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true })) return;
      changing = null;
    } else if (lockedButChanged()) {
      toast(LOCKED_SENT);
    } else if (untouchedNew()) {
      // v226 (NAV-3): only looked at. Nothing is kept, no number is used.
    } else {
      const wasChanging = changingThis(current);
      await save();
      if (wasChanging) sentChangeSaved();
    }
    unsavedNewId = null;
    changing = null;
    stopAutosave();
    hide(view);
    const back = returnTo;
    returnTo = null;
    if (back && back.kind === 'business' && window.BusinessUI) window.BusinessUI.open({ list: back.list });
    else if (back && back.kind === 'client' && window.ClientsUI) window.ClientsUI.openClient(back.clientId);
    else if (back && back.kind === 'back') { try { await back.fn(); } catch (e) { if (window.showJobListView) window.showJobListView(); } }
    else if (returnToJobId && window.showJobViewById) window.showJobViewById(returnToJobId);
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
    if (!await okDespiteDoubles('Send to Xero')) return;

    // Pushing into a real accounting system is not undoable from here, so it
    // is always an explicit confirmation naming the amount and the client.
    const ok = await askConfirm(
      `${current.number}\n${current.clientName}\n${I.formatMoney(totals.totalCents)}${totals.gstRegistered ? ' incl GST' : ''}\n\n` +
      `It will not be sent to the client — you review and send it from Xero.`,
      { title: 'Create a DRAFT invoice in Xero?', okLabel: 'Send to Xero' }
    );
    if (!ok) return;

    await save();
    // v226 (CODEB-1): the invoice being sent to Xero, held across the waits
    // below; one opened meanwhile is never the one marked as sent.
    const inv = current;
    const stillOpen = () => !!current && current.id === inv.id;
    xeroBtn.disabled = true;
    xeroBtn.textContent = 'Sending to Xero…';
    try {
      // A technician's invoice goes to Xero as Scope's cloud holds it (v209
      // review: the server no longer takes the phone's word for the lines),
      // so this version has to be there first.
      const w = I.access ? I.access() : { admin: true };
      if (!w.admin && window.Sync && typeof window.Sync.pushInvoice === 'function') {
        const pushed = await window.Sync.pushInvoice(inv);
        const r = pushed && pushed.result;
        if (r === 'renumbered') {
          // Its number changed on the way (sync.js says so): look again first.
          const stored = await DB.getInvoice(inv.id).catch(() => null);
          if (stored && stored.number && stillOpen()) { current.number = stored.number; renderSubtitle(); }
          return;
        }
        if (r !== 'stored') {
          toast(xeroPushWords(pushed));
          return;
        }
      }
      const result = await window.Xero.createInvoice(inv);
      const stampXero = (target) => {
        target.xeroInvoiceId = result.xeroInvoiceId;
        target.xeroStatus = result.xeroStatus;
        target.status = 'sent';
      };
      if (stillOpen()) {
        stampXero(current);
        await store();
        renderPaid(); // v218 (B02): sent, so it locks now
      } else {
        const fresh = await DB.getInvoice(inv.id).catch(() => null);
        stampXero(fresh || inv);
        await DB.saveInvoice(fresh || inv);
      }
      toast(`Draft created in Xero (${result.xeroInvoiceNumber || inv.number})`);
    } catch (err) {
      if (window.ErrorLog) window.ErrorLog.note(err, 'invoice: send to Xero');
      toast('Xero: ' + (err.message || err));
    } finally {
      renderXeroState();
    }
  });

  // Who it goes to (v212, send-sheet.js): the invoice's client email, the
  // addresses kept on its job (job.extraEmails), and the office copy. Its
  // client's other jobs' addresses are offered, never filled in. Resolves
  // null for Cancel, Back or Esc. A page with no send sheet (a stale cached
  // copy) asks the one question it always asked.
  async function askWhoToSendInvoice(to, totals) {
    const summary = `${current.number || 'Invoice'} · ${I.formatMoney(totals.totalCents)}`;
    const job = current.jobId ? await DB.getJob(current.jobId).catch(() => null) : null;
    if (window.SendSheet) {
      const jobs = job ? await DB.getJobs().catch(() => []) : [];
      const extras = job && Array.isArray(job.extraEmails) ? job.extraEmails : [];
      const who = await window.SendSheet.open({
        kind: 'invoice',
        title: 'Send the invoice',
        summary,
        to,
        extras,
        remembered: job ? window.SendSheet.rememberedFor(job, jobs, [to, job.clientEmail, ...extras]) : [],
      });
      return who ? { ...who, job } : null;
    }
    const yes = await askConfirm(`Email ${current.number} for ${I.formatMoney(totals.totalCents)} to ${to}?`,
      { title: 'Send this invoice?', okLabel: 'Send' });
    return yes ? { to, extras: [], officeCopy: false, officeAddress: '', job } : null;
  }

  // v246 review (R2-2): whether this invoice is a tax invoice, decided once
  // and used for the PDF, the email's own words and what the server is
  // told: GST on it, and the ABN check for one not sent yet (a sent one
  // keeps what it was sent as, I.gstAllowed).
  const isTaxInvoice = (inv, totals) => !!(totals && totals.gstRegistered) && (!I.gstAllowed || I.gstAllowed(inv));
  let invoiceSending = false;
  emailBtn.addEventListener('click', async () => {
    if (invoiceSending) return;
    // v198: the demo shows the email the client would get, and sends nothing.
    // v212: after the same send sheet, listing everyone it would have gone to.
    if (!await okDespiteDoubles('Send')) return;
    if (window.IS_DEMO && window.DemoSend) {
      try {
        let who = null;
        if (window.SendSheet) {
          who = await askWhoToSendInvoice((current.clientEmail || '').trim(), I.computeTotals(current));
          if (!who) return;
          if (who.job) await window.SendSheet.rememberOnJob(who.job, who).catch(() => null);
        }
        await window.DemoSend.invoiceEmail({ invoice: current, gstRegistered: current.gstRegistered, who, taxInvoice: isTaxInvoice(current, I.computeTotals(current)) });
      } catch (e) { toast('The sample email could not be shown.'); }
      return;
    }
    if (!window.EmailService) { toast('Email sending is not set up.'); return; }
    const toOnInvoice = (current.clientEmail || '').trim();
    if (!toOnInvoice) { toast('Add the client email address first.'); return; }
    const problems = invoiceProblems(current, true);
    if (problems.length) { toast(problems[0]); return; }
    if (!await ensureNumberNow()) return;
    const totals = I.computeTotals(current);
    const who = await askWhoToSendInvoice(toOnInvoice, totals);
    if (!who || !who.to) return;
    const to = who.to;

    await save();
    // v226 (CODEB-1, bug hunt on v225): the invoice being sent, held from
    // here. The PDF, the Square link (up to 20 seconds) and the email server
    // all take a while, and meanwhile another invoice could be opened: it
    // would have been the one marked as emailed. Every step below reads
    // `inv`, never whichever invoice is open by then.
    const inv = current;
    invoiceSending = true;
    emailBtn.disabled = true;
    const originalLabel = emailBtn.textContent;
    emailBtn.textContent = 'Sending…';
    try {
      const pdfBlob = await generateInvoicePdfBlob(inv);
      // What else goes with the email (v209 hook: the Square copy's "Pay
      // online" link, part B). Nothing registered: nothing extra.
      // The Square copy is made first when the business copies invoices to
      // Square, so the email can carry its link: up to 20 seconds.
      const extras = await I.emailExtras(inv, window.SquareCopy && window.SquareCopy.on() ? 20000 : undefined);
      // v234 review (SEC-2): the server notes an invoice as emailed to the
      // client only from its own copy of the invoice, so this one is sent
      // up first (up to 8 seconds; the email goes either way).
      if (window.Sync && typeof window.Sync.pushInvoice === 'function') {
        let t = null;
        await Promise.race([
          Promise.resolve().then(() => window.Sync.pushInvoice(inv)).catch(() => null),
          new Promise((r) => { t = setTimeout(r, 8000); }),
        ]);
        clearTimeout(t);
      }
      const sendResult = await window.EmailService.sendReportEmail({
        recipientEmail: to,
        recipientName: inv.clientName,
        jobName: `${inv.number}`,
        documentKind: 'invoice',
        invoiceId: inv.id,
        taxInvoice: isTaxInvoice(inv, totals),
        pdfBlob,
        extras,
        // v212: the others, and the office copy (to the address the server
        // reads from the business record, never one sent from here).
        extraEmails: who.extras || [],
        officeCopy: who.officeCopy === true,
      });
      // What happened to each address (v212); an older server sent to the
      // client only, and that is said plainly.
      const out = window.SendSheet
        ? window.SendSheet.outcome(sendResult, who)
        : { clientId: (sendResult && sendResult.id) || '', sends: [], failed: [] };
      // Same reasoning as report.js's emailReport: the id Resend hands back
      // is the only way to ever ask "did this arrive" later, via
      // check-email-status. emailProviderId stays the client's.
      let sentCopy = inv;
      if (out.clientId) {
        const stamp = (target) => {
          target.emailProviderId = out.clientId;
          target.emailedAt = Date.now();
          target.emailStatus = 'sent';
          target.emailSends = out.sends.map((s) => ({ ...s, status: 'sent' }));
          // Emailed is sent: it is owed from now on (v157). It stayed a draft,
          // so it never showed as outstanding or on the client's page.
          target.status = 'sent';
        };
        if (current && current.id === inv.id) {
          // Still the one open: as before, through the screen's own save
          // (which takes in anything saved elsewhere meanwhile first).
          stamp(current);
          current = await save();
          sentCopy = current;
          renderEmailStatus();
          renderPaid(); // v218 (B02): sent, so it locks now
        } else {
          // v226 (CODEB-1): another invoice is open now. The one sent is
          // stamped on a fresh copy of it as stored, and the open one is
          // left alone.
          const fresh = await DB.getInvoice(inv.id).catch(() => null);
          stamp(fresh || inv);
          sentCopy = await DB.saveInvoice(fresh || inv);
        }
      }
      if (window.SendSheet && who.job) await window.SendSheet.rememberOnJob(who.job, who).catch(() => null);
      // The sent invoice also goes in the client's SharePoint folder
      // (sharepoint.js; silent until SharePoint is set up).
      if (window.SharePoint) window.SharePoint.copyInvoiceQuietly(sentCopy, pdfBlob);
      if (window.SendSheet) await window.SendSheet.tell('invoice', out);
      else toast('Invoice emailed to ' + to);
    } catch (err) {
      if (window.ErrorLog) window.ErrorLog.note(err, 'invoice: email the invoice');
      toast('Could not email the invoice: ' + (err.message || err));
    } finally {
      invoiceSending = false;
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
    .paid-stamp{display:inline-block;margin:10px 0 2px;padding:4px 14px;border:3px solid #1e7a3c;color:#1e7a3c;font-weight:bold;font-size:22px;letter-spacing:.12em;border-radius:6px;transform:rotate(-4deg);}
    .paid-line{color:#1e7a3c;font-size:14px;font-weight:bold;}
    .totals .balance{font-weight:bold;font-size:15px;}
    .how-to-pay{margin-top:22px;padding:12px 14px;border:1px solid #ddd;border-radius:8px;font-size:14px;line-height:1.6;max-width:420px;}
    .how-to-pay-title{font-weight:bold;margin-bottom:4px;}
    .invoice-body table{table-layout:fixed;}
    .invoice-body th.num{width:17%;}
    .invoice-body th.num.qty{width:10%;}
    .invoice-body td,.invoice-body .meta>div{overflow-wrap:anywhere;word-break:break-word;min-width:0;}
    @media print{.no-print{display:none;}}
  `;
  // v226 (BREAK-8): the line table has set column widths and long words
  // wrap. A pasted link or a long product code in a line widened the table
  // until the amounts fell off the printed page.

  // "2026-11-17" as "17 Nov 2026" on the printed copy.
  const printDay = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? fmtDay(new Date(iso + 'T00:00:00')) : (iso || ''));

  // v226 (CODEB-1): of a given invoice (the one being sent), or the open one.
  function buildInvoiceHtml(inv) { return buildInvoiceHtmlFor(inv || current); }
  function buildInvoiceHtmlFor(current) {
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

    // v211: a paid invoice prints as paid: a PAID mark, when and how, "Paid:"
    // where the due date was, and a balance of $0.00. It printed like a bill
    // (the due date and the full total), and a client handed it could pay
    // twice. Money given back in full in Square prints as it did before.
    const xeroPaid = String(current.xeroStatus || '').toUpperCase() === 'PAID';
    const refunded = String(current.squareStatus || '').toUpperCase() === 'REFUNDED';
    const paid = (!!current.paidAt || xeroPaid) && !refunded;
    const paidOn = current.paidAt ? fmtDay(current.paidAt) : '';
    const paidLine = !paid ? '' : xeroPaid && !current.paidMethod
      ? `Paid in Xero${paidOn ? ' on ' + paidOn : ''}`
      : `Paid${paidOn ? ' on ' + paidOn : ''}${current.paidMethod ? ' by ' + methodWords(current.paidMethod) : ''}`;

    // The business's logo and colour (v196), the same way the reports carry them.
    const logo = window.Org && window.Org.logo && window.HtmlSafe ? window.HtmlSafe.imageSrc(window.Org.logo()) : '';
    const brandVars = window.Org && window.Org.brandVars ? window.Org.brandVars() : '';
    // v246 (audit PROD-2): "Tax Invoice" only with GST and the business's
    // real ABN (a sent one keeps what it was sent as); how to pay, from
    // Settings > Business details, on one not paid yet.
    const P = window.PaymentDetails;
    const taxWord = isTaxInvoice(current, totals);
    const howToPay = !paid && P ? P.printHtml(P.fromOrg(), current.number || '') : '';
    return `<div class="invoice-body" style="${brandVars}">
      ${logo ? `<img class="brand-logo" src="${logo}" alt="">` : ''}
      <div class="brand">${escapeHtml((window.Org && window.Org.businessName()) || "")}</div>
      ${issuer}
      <h1>${taxWord ? 'Tax Invoice' : 'Invoice'}</h1>
      <div class="muted">${escapeHtml(I.numberLabel(current))}</div>
      ${paid ? `<div class="paid-stamp">PAID</div><div class="paid-line">${escapeHtml(paidLine)}</div>` : ''}
      <div class="meta">
        <div>
          <div class="muted">Bill to</div>
          <div><strong>${escapeHtml(current.clientName || '')}</strong></div>
          <div class="muted">${escapeHtml(current.propertyAddress || '')}</div>
          <div class="muted">${escapeHtml(current.clientEmail || '')}</div>
        </div>
        <div>
          <div class="muted">Issued: ${escapeHtml(printDay(current.issueDate))}</div>
          ${paid
            ? `<div class="muted">Paid: ${escapeHtml(paidOn || 'in full')}</div>`
            : `<div class="muted">Due: ${escapeHtml(printDay(current.dueDate))}</div>`}
        </div>
      </div>
      <table>
        <thead><tr><th>Description</th><th class="num qty">Qty</th><th class="num">Unit</th><th class="num">Amount</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="totals">
        <div><span>Subtotal</span><span>${I.formatMoney(totals.subtotalCents)}</span></div>
        ${totals.gstRegistered ? `<div><span>GST (10%)</span><span>${I.formatMoney(totals.gstCents)}</span></div>` : ''}
        <div class="grand"><span>${totals.gstRegistered ? 'Total incl GST' : 'Total'}</span><span>${I.formatMoney(totals.totalCents)}</span></div>
        ${paid ? `<div><span>Amount paid</span><span>${I.formatMoney(totals.totalCents)}</span></div>
        <div class="balance"><span>Balance due</span><span>${I.formatMoney(0)}</span></div>` : ''}
      </div>
      ${howToPay}
    </div>`;
  }

  // v226 (APPR-4): a double-click opened two print windows. One per moment
  // (a real click; a script's, the tests', is never held back).
  let printedAt = 0;
  printBtn.addEventListener('click', async (e) => {
    if (e && e.isTrusted) {
      if (Date.now() - printedAt < 1500) return;
      printedAt = Date.now();
    }
    const w = window.open('', '_blank');
    if (!w) { toast('Allow pop-ups to print the invoice'); return; }
    // v226 (NAV-3): a new invoice not kept yet is kept, with its number,
    // before it is printed: a printed number must be one Scope has used.
    if (isUnsavedNew()) {
      try {
        await save();
        if (!current.number) {
          const numbered = await I.numberInvoice(current).catch(() => null);
          if (numbered && numbered.number) { current.number = numbered.number; renderSubtitle(); }
        }
      } catch (err) {
        if (window.ErrorLog) window.ErrorLog.note(err, 'invoice: keep before printing');
      }
    }
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(current.number || 'Invoice')}</title>
      <style>${INVOICE_STYLE}</style></head><body>
      <p><button type="button" class="no-print" data-print>Print / Save as PDF</button></p>
      ${buildInvoiceHtml()}</body></html>`);
    w.document.close();
    window.Common.wirePrint(w);
  });

  // Same on-screen-overlay approach report.js uses — html2canvas captures from
  // real viewport position, so an off-screen element rasterizes blank.
  // v226 (CODEB-1): `inv`, the invoice being sent, held by the caller; the
  // open invoice when none is given.
  async function generateInvoicePdfBlob(inv) {
    const invoice = inv || current;
    await window.Common.ensureHtml2pdf();
    const overlay = window.Common.pdfSheet();
    const container = document.createElement('div');
    container.style.width = '800px';
    container.style.margin = '0 auto';
    const style = document.createElement('style');
    style.textContent = INVOICE_STYLE;
    container.appendChild(style);
    const content = document.createElement('div');
    content.innerHTML = buildInvoiceHtml(invoice);
    container.appendChild(content);
    overlay.appendChild(container);
    document.body.appendChild(overlay);
    try {
      await window.Common.settled(container);
      return await window.html2pdf()
        .set({ margin: 10, filename: (invoice.number || 'Invoice') + '.pdf', html2canvas: { scale: 2 }, jsPDF: { unit: 'pt', format: 'a4' } })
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
  // v216: a job nobody is assigned to, for a technician the owner set to
  // invoice only jobs given to them, says so (invoicing.js whyNot).
  function refusal(job) {
    const w = I.access();
    if (typeof I.whyNot === 'function') return I.whyNot(job, w);
    if (w.sub) return 'Invoices are made by the business you work for.';
    if (w.admin) return '';
    if (!w.invoicing) return 'Invoicing from your login is not switched on yet. Ask the business owner.';
    if (!I.mayInvoiceJob(job, w)) return job ? 'This job is assigned to someone else, so its invoice is theirs.' : 'That invoice is no longer here.';
    return '';
  }

  // v216 review: a technician about to invoice a job nobody is assigned to
  // asks the server first whether the owner still allows it (sync.js, at
  // most once a minute, and waited on for a moment only). Scope syncs only
  // now and then, so a phone that had not heard the switch go off made the
  // invoice anyway, and every save of it was refused.
  async function askAllowedFirst(job) {
    const S = window.Sync;
    if (!job || !S || typeof S.refreshPermissionsSoon !== 'function') return;
    const w = I.access();
    if (w.admin || w.sub || !w.invoicing || typeof I.unassignedJob !== 'function' || !I.unassignedJob(job)) return;
    let timer = null;
    try {
      await Promise.race([
        Promise.resolve().then(() => S.refreshPermissionsSoon()).catch(() => {}),
        new Promise((r) => { timer = setTimeout(r, 1500); }),
      ]);
    } finally { clearTimeout(timer); }
  }

  // What this login may do changed while an invoice is open (v216 review):
  // the phone has just heard the owner switch off invoicing jobs nobody is
  // assigned to. What is typed is saved and kept on this phone, and the
  // screen closes saying why, as opening it now would.
  document.addEventListener('scope-access-changed', async () => {
    if (!current || view.classList.contains('hidden')) return;
    const id = current.id;
    const job = current.jobId ? await DB.getJob(current.jobId).catch(() => null) : null;
    if (!current || current.id !== id || view.classList.contains('hidden')) return;
    const no = refusal(job);
    if (!no) return;
    try {
      if (!(base && sameValue(current, base)) && !sentWithProblem()) await save({ autosave: true });
    } catch (e) {
      console.warn('[invoice-ui] could not save before closing:', e.message || e);
    }
    if (!current || current.id !== id || view.classList.contains('hidden')) return;
    stopAutosave();
    hide(view);
    returnTo = null;
    toast(untouchedNew() ? no : `${no} This invoice is kept on this phone.`);
    unsavedNewId = null;
    if (returnToJobId && window.showJobViewById) window.showJobViewById(returnToJobId);
    else if (window.showJobListView) window.showJobListView();
  });

  function showView() {
    changing = null; // v218 (B02): a change to a sent invoice is for the one it was started on
    base = copyOf(current); // what was read, for takeStored (v211)
    gstHeld = false; // v246: the ABN rule starts again for this invoice
    renderAll();
    if (window.hideAllAppViews) window.hideAllAppViews();
    else document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
    show(view);
    startAutosave();
    // One opened without its number (made with no signal) asks for it now.
    // v226 (NAV-3): not a new one only being looked at: it takes its number
    // when it is first kept (store).
    if (current && !current.number && !isUnsavedNew()) I.numberInvoice(current).catch(() => {});
  }

  // ---------- opening a job's invoice ----------
  const opening = new Set();
  async function openJob(jobId) {
    const job = await DB.getJob(jobId);
    if (!job) return;
    await askAllowedFirst(job);
    const no = refusal(job);
    if (no) { toast(no); return; }
    returnToJobId = jobId;
    base = null; // another invoice from here on; showView reads it afresh
    unsavedNewId = null;
    const existing = await DB.getInvoicesForJob(jobId);
    if (existing.length) {
      current = existing[0];
    } else {
      const report = await DB.getReport(jobId);
      // v218 (B23): with the numbers of deleted invoices, so none is used twice.
      const all = await DB.getAllInvoices();
      current = I.buildDraftInvoice(job, report, I.withRetired ? I.withRetired(all) : all);
      // v230: a job booked from a quote the client accepted starts its
      // invoice with the quote's lines, as agreed (quotes.js). The quote
      // itself is never an invoice and takes no invoice number.
      if (window.Quotes && window.Quotes.forJob) {
        try {
          const quote = await window.Quotes.forJob(jobId);
          const lines = quote ? window.Quotes.invoiceLinesFrom(quote) : [];
          if (lines.length) {
            current.lineItems = lines;
            current.gstRegistered = window.Quotes.agreedGst(quote);
            toast(`Started from quote ${quote.number || ''}, as the client accepted it.`.replace('  ', ' '));
          }
        } catch (e) {
          if (window.ErrorLog) window.ErrorLog.note(e, 'invoice: lines from the quote');
        }
      }
      // v226 (NAV-3): shown straight away and NOT kept yet: it is written
      // (and numbered from the business's counter, never this device's own
      // count where the counter exists) the first time it is changed or
      // saved (store). Only looked at, nothing is left behind.
      unsavedNewId = current.id;
      // "Credit to their next service": a referral credit this client has
      // earned goes on the first invoice made for them after it was earned.
      // Shown on it now; the credit is marked used when the invoice is kept
      // (save: ReferralsUI.reconcileInvoice), so a look uses nothing up.
      if (window.ReferralsUI && window.ReferralsUI.availableFor && window.Referrals && window.Referrals.creditLine) {
        try {
          const applied = await window.ReferralsUI.availableFor(current);
          const gstRegistered = current.gstRegistered !== false;
          for (const ref of applied) current.lineItems.push(window.Referrals.creditLine(ref, { gstRegistered, uid: DB.uid }));
          if (applied.length) {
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
    // v232: any invoice as printed, and its page style, for the records
    // pack's copy of each invoice (records-pack.js). Reads only.
    htmlFor: (inv) => buildInvoiceHtmlFor(inv),
    STYLE: INVOICE_STYLE,
    // Opens the newest invoice for a job, or builds a fresh draft.
    // opts.from 'business' (v211): Back returns to Money, on opts.list.
    async open(jobId, opts) {
      // Once at a time per job (v209 review): a second tap while the first
      // was still asking the counter made a second draft.
      if (!jobId || opening.has(jobId)) return;
      opening.add(jobId);
      returnTo = returnFrom(opts);
      try { await openJob(jobId); } finally { opening.delete(jobId); }
    },
    // The invoice on screen, if the invoice screen is showing (square.js
    // leaves that one alone while it is being typed on).
    openId: () => (current && view && !view.classList.contains('hidden') ? current.id : ''),
    // Opens one particular invoice (v208): a search result or a line on the
    // PC home screen names the invoice, and a job can have more than one.
    // Back still returns to its job.
    async openById(invoiceId, opts) {
      const inv = invoiceId ? await DB.getInvoice(invoiceId) : null;
      if (!inv) { toast('That invoice is no longer here.'); return; }
      const job = inv.jobId ? await DB.getJob(inv.jobId) : null;
      const no = refusal(job);
      if (no) { toast(no); return; }
      returnTo = returnFrom(opts);
      returnToJobId = inv.jobId || null;
      base = null;
      unsavedNewId = null;
      current = inv;
      showView();
    },
    // Whether the person signed in may delete invoices (v209: the owner only).
    // The screen offers no delete; this is for anything that might.
    mayDelete: () => I.mayDeleteInvoices(),
    // What a technician is told when their invoice could not go to Xero (v210).
    xeroPushWords,
    // The open invoice's own autosave, now (v211, L6): "Update now" waits
    // for it before the page reloads.
    saveNow: () => autosaveNow(),
  };
})();
