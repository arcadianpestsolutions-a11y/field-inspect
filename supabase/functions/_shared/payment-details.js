// ---------------------------------------------------------------------------
// payment-details.js - how a business's clients pay it, and when an invoice
// may be called a tax invoice (v246, audit PROD-2). Shared by the
// send-report-email and client-portal Edge Functions and the browser test
// suite. Pure apart from loadPayment: no imports.
//
// WHY       Every business but one sent invoices with no way to pay (the
//           client page said "How to pay is on the invoice we emailed you",
//           and it was not), and a business with no ABN typed could send
//           "Tax Invoices", which the ATO does not allow.
//
// WHAT      The business's payment details (Settings > Business details,
//           migration 085: organisations.pay_bsb, pay_account_name,
//           pay_account_number, pay_note, pay_terms_days) as plain lines,
//           for the invoice email and the client page. The app prints the
//           same lines on the invoice (payment-details.js in the app, kept
//           in step by a suite test).
//
// RULES     A document is a "Tax Invoice" only when GST applies AND the
//           business's ABN is 11 digits that pass the ATO's check. Otherwise
//           it is an "Invoice".
//           Payment details are never written to a log.
// ---------------------------------------------------------------------------

const clean = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();

// The ATO's ABN check: take 1 from the first digit, weight the digits 10, 1,
// 3, 5 ... 19, and the total divides by 89. Spaces allowed. Blank is not an
// ABN. The same rule as the app's Org.abnProblem (org.js).
const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
export function abnOk(text) {
  const raw = clean(text);
  if (!raw || /[^\d ]/.test(raw)) return false;
  const d = raw.replace(/ /g, '');
  if (d.length !== 11 || /^0+$/.test(d)) return false;
  const sum = d.split('').reduce((s, c, i) => s + (Number(c) - (i === 0 ? 1 : 0)) * ABN_WEIGHTS[i], 0);
  return sum % 89 === 0;
}

// Issued: it has its number and has gone to the client, to Xero, or been
// paid. The app's rule (invoicing.js isIssued), on an invoices row.
export function invoiceIssued(row) {
  const r = row || {};
  return !!r.number && (r.status === 'sent' || !!r.emailed_at || !!r.xero_invoice_id || !!r.paid_at
    || String(r.xero_status || '').toUpperCase() === 'PAID');
}

// What the document is called. `gst`: whether the invoice adds GST (false:
// not registered). `abn`: the business's ABN as typed. `row` (v246 review
// R2-2): the invoice's own row, when read: one already issued keeps what it
// was issued as (its gst_registered), whatever the ABN says now, the same
// rule as its PDF (invoicing.js gstAllowed).
export function invoiceWord({ gst, abn, row } = {}) {
  if (row && invoiceIssued(row) && typeof row.gst_registered === 'boolean') return row.gst_registered ? 'Tax Invoice' : 'Invoice';
  return gst !== false && abnOk(abn) ? 'Tax Invoice' : 'Invoice';
}

export const TERMS_DEFAULT = 14;
export const TERMS_MAX = 120;

// A BSB as "062-000", or '' when it is not six digits.
export function cleanBsb(v) {
  const d = clean(v).replace(/[\s-]/g, '');
  return /^\d{6}$/.test(d) ? `${d.slice(0, 3)}-${d.slice(3)}` : '';
}
// An account number as digits only (5 to 10 of them), or ''.
export function cleanAccount(v) {
  const d = clean(v).replace(/[\s-]/g, '');
  return /^\d{5,10}$/.test(d) ? d : '';
}

// The payment details from an organisations row (snake_case) or the app's
// business profile (camelCase). Anything that is not what it should be is
// left out rather than printed.
export function paymentFrom(row) {
  const r = row || {};
  const pick = (a, b) => (r[a] != null ? r[a] : r[b]);
  const bsb = cleanBsb(pick('pay_bsb', 'payBsb'));
  const accountNumber = cleanAccount(pick('pay_account_number', 'payAccountNumber'));
  const both = !!(bsb && accountNumber);
  const days = Number(pick('pay_terms_days', 'payTermsDays'));
  return {
    bsb: both ? bsb : '',
    accountNumber: both ? accountNumber : '',
    accountName: both ? clean(pick('pay_account_name', 'payAccountName')).slice(0, 100) : '',
    note: clean(pick('pay_note', 'payNote')).slice(0, 200),
    termsDays: Number.isInteger(days) && days >= 0 && days <= TERMS_MAX ? days : TERMS_DEFAULT,
  };
}

export const hasPayment = (pay) => !!(pay && ((pay.bsb && pay.accountNumber) || pay.note));

// The lines, in order: [{ label, value }]. A bank account first, then the
// business's own words (PayID, a card over the phone, anything).
export function paymentLines(pay) {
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

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// The "How to pay" part of an invoice email, or '' when there are no
// details. `reference`: the invoice number, to quote with a transfer.
export function paymentHtml(pay, reference) {
  const lines = paymentLines(pay);
  if (!lines.length) return '';
  const rows = lines.map((l) => (l.label ? `${esc(l.label)}: <strong>${esc(l.value)}</strong>` : esc(l.value))).join('<br>');
  const ref = pay.bsb && pay.accountNumber && clean(reference)
    ? `<br>Please use <strong>${esc(clean(reference))}</strong> as the reference.` : '';
  return `<p style="margin:16px 0;padding:12px 14px;border:1px solid #dfe3e6;border-radius:8px"><strong>How to pay</strong><br>${rows}${ref}</p>`;
}

// What the client page is told: the lines and nothing else.
export function paymentView(pay) {
  const lines = paymentLines(pay);
  return lines.length ? { lines: lines.map((l) => ({ label: l.label, value: l.value })) } : null;
}

const PAY_COLUMNS = 'pay_bsb, pay_account_name, pay_account_number, pay_note, pay_terms_days';

// The business's payment details, read with the service key, or null when
// they cannot be read (before migration 085, or no business). Never throws
// and never logs what it read.
export async function loadPayment(admin, orgId) {
  if (!admin || !orgId) return null;
  try {
    const { data, error } = await admin.from('organisations').select(PAY_COLUMNS).eq('id', orgId).maybeSingle();
    if (error || !data) return null;
    return paymentFrom(data);
  } catch (_e) {
    return null;
  }
}
