// ---------------------------------------------------------------------------
// payment-details.js - GST and how clients pay (v246, audit PROD-2).
//
// WHY       New invoices and quotes added 10% GST and printed as a "Tax
//           Invoice" for every business, registered for GST or not, with or
//           without an ABN; and no invoice said how to pay it.
//
// WHAT      Settings > Business details > "GST and how clients pay you": is
//           the business registered for GST (the starting setting for new
//           invoices and quotes), its bank details or a payment line of its
//           own (PayID, card over the phone), and how many days clients get
//           to pay. Kept on the business row (migration 085). The invoice
//           prints them (invoice-ui.js), and the server puts the same lines
//           in the invoice email and on the client page
//           (supabase/functions/_shared/payment-details.js; a suite test
//           keeps the two the same).
//
// RULE      A document is a "Tax Invoice" only when GST applies and the
//           business's ABN is a real one (the ATO's check). Otherwise it is
//           an "Invoice" with no GST line, and the invoice screen says to add
//           the ABN. The demo's made-up 00 000 000 000 counts, in the demo only.
//
// PRIVACY   Payment details are never written to a log or an error report.
//
// EXPOSES   window.PaymentDetails = { fromOrg, lines, has, abnOk, taxOk,
//           invoiceWord, printHtml, settingsSection, keepForDemo, TERMS_DEFAULT }
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const TERMS_DEFAULT = 14;
  const TERMS_MAX = 120;
  const clean = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  // The ATO's check, as org.js abnProblem and the server's abnOk. Blank or
  // all zeros is not an ABN here.
  const W = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  function abnOk(text) {
    const raw = clean(text);
    if (!raw || /[^\d ]/.test(raw)) return false;
    const d = raw.replace(/ /g, '');
    if (d.length !== 11 || /^0+$/.test(d)) return false;
    return d.split('').reduce((s, c, i) => s + (Number(c) - (i === 0 ? 1 : 0)) * W[i], 0) % 89 === 0;
  }
  // Whether this business may issue a tax invoice: a real ABN (the demo's
  // made-up one too, in the demo).
  function taxOk(org) {
    const o = org || (window.Org && window.Org.get ? window.Org.get() : {}) || {};
    if (window.IS_DEMO && /^0{11}$/.test(clean(o.abn).replace(/ /g, ''))) return true;
    return abnOk(o.abn);
  }
  const invoiceWord = (gst, org) => (gst !== false && taxOk(org) ? 'Tax Invoice' : 'Invoice');

  const cleanBsb = (v) => { const d = clean(v).replace(/[\s-]/g, ''); return /^\d{6}$/.test(d) ? `${d.slice(0, 3)}-${d.slice(3)}` : ''; };
  const cleanAccount = (v) => { const d = clean(v).replace(/[\s-]/g, ''); return /^\d{5,10}$/.test(d) ? d : ''; };

  // The business profile's payment details, tidied: a bank account only
  // when both the BSB and the number are good.
  function fromOrg(org) {
    const o = org || (window.Org && window.Org.get ? window.Org.get() : {}) || {};
    const bsb = cleanBsb(o.payBsb);
    const accountNumber = cleanAccount(o.payAccountNumber);
    const both = !!(bsb && accountNumber);
    const days = Number(o.payTermsDays);
    return {
      bsb: both ? bsb : '',
      accountNumber: both ? accountNumber : '',
      accountName: both ? clean(o.payAccountName).slice(0, 100) : '',
      note: clean(o.payNote).slice(0, 200),
      termsDays: Number.isInteger(days) && days >= 0 && days <= TERMS_MAX ? days : TERMS_DEFAULT,
    };
  }
  const has = (pay) => !!(pay && ((pay.bsb && pay.accountNumber) || pay.note));
  function lines(pay) {
    const p = pay || {};
    const out = [];
    if (p.bsb && p.accountNumber) {
      if (p.accountName) out.push({ label: 'Account name', value: p.accountName });
      out.push({ label: 'BSB', value: p.bsb });
      out.push({ label: 'Account number', value: p.accountNumber });
    }
    if (p.note) out.push({ label: '', value: p.note });
    return out;
  }

  // The "How to pay" box on a printed invoice, or ''.
  function printHtml(pay, reference) {
    const list = lines(pay);
    if (!list.length) return '';
    const rows = list.map((l) => `<div>${l.label ? `<span class="muted">${esc(l.label)}:</span> <strong>${esc(l.value)}</strong>` : esc(l.value)}</div>`).join('');
    const ref = pay.bsb && pay.accountNumber && clean(reference)
      ? `<div class="muted">Please use <strong>${esc(clean(reference))}</strong> as the reference.</div>` : '';
    return `<div class="how-to-pay"><div class="how-to-pay-title">How to pay</div>${rows}${ref}</div>`;
  }

  // ---------- Settings > Business details ----------
  function el(tag, attrs, kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else n.setAttribute(k, v);
    }
    for (const kid of kids || []) n.appendChild(kid);
    return n;
  }
  // current: the business profile. abnNow: what the ABN box on the form says now.
  function settingsSection(current, abnNow) {
    const c = current || {};
    const node = el('div', { class: 'payment-settings', id: 'business-payment' });
    node.appendChild(el('h3', { class: 'business-subhead', text: 'GST and how clients pay you' }));

    const gstTick = el('input', { type: 'checkbox', id: 'business-gstRegistered' });
    gstTick.checked = c.gstRegistered !== false;
    const gstToggle = el('label', { class: 'business-toggle', for: 'business-gstRegistered' }, [gstTick]);
    gstToggle.appendChild(document.createTextNode(' Registered for GST'));
    node.appendChild(gstToggle);
    const gstHint = el('p', { class: 'business-hint', id: 'business-gst-hint' });
    node.appendChild(gstHint);
    const drawGst = () => {
      const abn = typeof abnNow === 'function' ? abnNow() : c.abn;
      if (!gstTick.checked) gstHint.textContent = 'New invoices and quotes have no GST, and print as an Invoice.';
      else if (taxOk({ abn })) gstHint.textContent = 'New invoices and quotes add 10% GST, and invoices print as a Tax Invoice.';
      else gstHint.textContent = 'New invoices and quotes add 10% GST, but an invoice is only a Tax Invoice once your ABN above is filled in and correct. Until then it prints as an Invoice with no GST.';
    };
    gstTick.addEventListener('change', drawGst);

    node.appendChild(el('p', {
      class: 'business-hint',
      text: 'Printed on your invoices, in the invoice email and on the client page. Fill in a bank account, your own words (a PayID, or "Call the office to pay by card"), or both.',
    }));
    const field = (id, label, value, attrs) => {
      const wrap = el('label', { class: 'business-field', for: id });
      wrap.appendChild(el('span', { class: 'business-label', text: label }));
      const box = el('input', { type: 'text', id, autocomplete: 'off', ...(attrs || {}) });
      box.value = value == null ? '' : String(value);
      wrap.appendChild(box);
      node.appendChild(wrap);
      return box;
    };
    const nameBox = field('business-payAccountName', 'Account name', c.payAccountName, { maxlength: '100' });
    const bsbBox = field('business-payBsb', 'BSB', c.payBsb, { inputmode: 'numeric', maxlength: '7', placeholder: '062-000' });
    const numberBox = field('business-payAccountNumber', 'Account number', c.payAccountNumber, { inputmode: 'numeric', maxlength: '12' });
    const noteBox = field('business-payNote', 'Other ways to pay (optional)', c.payNote, { maxlength: '200', placeholder: 'PayID: accounts@yourbusiness.com.au' });
    const days = Number(c.payTermsDays);
    const daysBox = field('business-payTermsDays', 'Days clients have to pay', Number.isInteger(days) ? days : TERMS_DEFAULT,
      { type: 'number', inputmode: 'numeric', min: '0', max: String(TERMS_MAX), step: '1' });
    daysBox.type = 'number';
    node.appendChild(el('p', { class: 'business-hint', text: 'Sets the due date on new invoices. 0 means due on the day.' }));
    drawGst();

    return {
      node,
      redraw: drawGst,
      value: () => ({
        gstRegistered: gstTick.checked,
        payAccountName: clean(nameBox.value).slice(0, 100),
        payBsb: cleanBsb(bsbBox.value),
        payAccountNumber: cleanAccount(numberBox.value),
        payNote: clean(noteBox.value).slice(0, 200),
        payTermsDays: Number(daysBox.value),
      }),
      // A sentence when it cannot be saved as it is, or ''. Never repeats
      // what was typed: these are bank details.
      problem: () => {
        const bsb = clean(bsbBox.value);
        const acct = clean(numberBox.value);
        if (bsb && !cleanBsb(bsb)) return 'A BSB is 6 numbers, like 062-000.';
        if (acct && !cleanAccount(acct)) return 'An account number is 5 to 10 numbers.';
        if (!!bsb !== !!acct) return 'Fill in both the BSB and the account number, or neither.';
        if (clean(nameBox.value) && !bsb) return 'Add the BSB and account number for that account name, or clear the account name.';
        const d = String(daysBox.value).trim();
        if (!/^\d{1,3}$/.test(d) || Number(d) > TERMS_MAX) return `Days clients have to pay must be a whole number from 0 to ${TERMS_MAX}.`;
        return '';
      },
    };
  }

  // v246 review (R2-4): the demo's sample client pages (portal.html?demo=1)
  // show the demo business's own payment lines, as set in its Settings,
  // not a made-up bank account under its name. Handed over on this device
  // only (never in the link), and only in the demo.
  const DEMO_PAY_KEY = 'scope.demo.pay.v1';
  function keepForDemo() {
    if (!window.IS_DEMO) return false;
    try {
      localStorage.setItem(DEMO_PAY_KEY, JSON.stringify({ lines: lines(fromOrg()) }));
      return true;
    } catch (e) { return false; }
  }

  window.PaymentDetails = {
    TERMS_DEFAULT, TERMS_MAX, DEMO_PAY_KEY,
    abnOk, taxOk, invoiceWord, cleanBsb, cleanAccount, fromOrg, has, lines, printHtml, settingsSection, keepForDemo,
  };
})();
