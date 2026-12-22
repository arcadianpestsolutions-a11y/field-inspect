// Scope invoices copied into Square (v209), and Square's "paid" coming back.
//
// Tal: Square stays the business's payment app, but every invoice Scope
// issues is copied into it already filled in (client, lines, GST, total and
// Scope's own number), so a technician can charge it in the Square app or the
// client can pay online from the "Pay online" button in Scope's own invoice
// email. A Square payment marks the Scope invoice paid by itself. Cash or a
// transfer marked paid in Scope cancels the Square copy, so it cannot be paid
// twice. Changing an invoice after it went to Square makes a fresh copy with
// a new number (Scope's number and "-2"), because Square never lets the
// amount of an invoice change once it is linked to an order.
//
// EVERYTHING THAT DECIDES SOMETHING IS IN THIS FILE: every request body sent
// to Square, the money in cents, the GST, the phone number, the idempotency
// keys, the total check, the webhook signature and what a webhook means for
// the Scope invoice. The two Edge Functions (square-invoice, square-webhook)
// only read secrets, talk to the database and hand this file a fetch. The
// browser test suite imports this file and runs all of it against a stubbed
// fetch, so none of it needs Square, a network or a login to be tested.
//
// Plain JavaScript that runs in Deno and in a browser: no imports, no Deno.*,
// Web Crypto for the hashing.

export const SQUARE_VERSION = '2026-11-18';
export const SQUARE_BASE = {
  production: 'https://connect.squareup.com/v2',
  sandbox: 'https://connect.squareupsandbox.com/v2',
};
export const DEFAULT_WEBHOOK_URL = 'https://aleadvxqoqmfxtqpiikd.supabase.co/functions/v1/square-webhook';
// What a Square payment is recorded as in Scope (invoices.paid_method).
export const PAID_METHOD = 'Card (Square)';
// The webhook events Square should send (Settings lists them for Tal).
export const WEBHOOK_EVENTS = ['invoice.payment_made', 'invoice.updated', 'invoice.canceled'];
const HANDLED_EVENTS = new Set(['invoice.payment_made', 'invoice.updated', 'invoice.canceled', 'invoice.published', 'invoice.refunded']);

// The words people read. Plain, short, Australian English.
export const WORDS = {
  notSetUp: "Square isn't set up yet.",
  switchedOff: 'Copying invoices to Square is switched off in Settings.',
  needsContact: 'This client needs an email or mobile for Square.',
  notFound: "This invoice isn't in Scope's cloud yet, or it isn't yours to copy. Let it sync and try again.",
  noNumber: 'This invoice gets its number once you are online. Try again when you have signal.',
  draft: 'Only a sent invoice goes to Square. Email it, or tap "Add to Square" to send it there.',
  nothingToPay: 'There is nothing to pay on this invoice, so it was not copied to Square.',
  paidElsewhere: 'This invoice is already marked paid, so it was not copied to Square.',
  moneyTaken: 'Square has already taken money for this invoice, so it cannot be copied again. Sort it out in Square.',
  notCopied: 'This invoice has not been copied to Square.',
  unreachable: 'Could not reach Square. Try again shortly.',
  busy: 'Square is busy. Try again in a minute.',
  // v246 (audit PROD-15): plain words, no setting or update named.
  badToken: "Square would not accept Scope's access to your Square account. Ask Scope support to connect it again.",
  scopes: "Square's access token is missing a permission Scope needs (customers, orders and invoices).",
  needsUpdate: "Square is not ready on Scope's server yet. Try again later, or ask Scope support.",
  // v209 review: one Square account, one business (SQUARE_ORG_ID).
  notThisBusiness: "Square isn't set up for this business.",
  // Square took the money for a copy, but Scope's invoice already says paid
  // by hand (cash, a transfer, a card outside Square).
  alsoPaidHere: 'Square took a card payment too. If it was not the same payment, give one back in Square.',
};

// Square took one amount and Scope's invoice now says another: the copy was
// made before the invoice changed. Not marked paid; said plainly instead.
export const amountDiffers = (squareCents, scopeCents) =>
  `Square took ${formatMoney(squareCents)}, but the invoice now says ${formatMoney(scopeCents)}. Check it, then mark it paid here.`;

// Which business the one Square account belongs to (v209 review). Scope's
// database holds more than one business, and there is one Square token: only
// the business named in SQUARE_ORG_ID may use it. 'ok', 'not-set' (nobody
// may, until it is set) or 'other' (another business: nothing about Square at
// all).
export function squareOrgState(squareOrgId, callerOrgId) {
  const want = String(squareOrgId == null ? '' : squareOrgId).trim();
  if (!want) return 'not-set';
  return String(callerOrgId == null ? '' : callerOrgId).trim() === want ? 'ok' : 'other';
}

// ---------- money, the same rules as invoicing.js ----------
// Whole cents. GST is worked out per line and rounded half away from zero,
// exactly as invoicing.js does, so the total Square is asked for is the
// total on Scope's own invoice to the cent. The suite checks this copy
// against invoicing.js on many random invoices.
const GST_RATE = 0.10;
const MAX_QUANTITY = 100000;
const MAX_UNIT_CENTS = 100000000;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function lineSubtotalCents(line) {
  const qty = Number(line && line.quantity);
  const unit = Number(line && line.unitAmountCents);
  if (!Number.isFinite(qty) || !Number.isFinite(unit)) return 0;
  return Math.round(clamp(qty, -MAX_QUANTITY, MAX_QUANTITY) * clamp(unit, -MAX_UNIT_CENTS, MAX_UNIT_CENTS));
}

function gstOnCents(cents, taxed) {
  if (!taxed) return 0;
  const raw = cents * GST_RATE;
  return Math.sign(raw) * Math.round(Math.abs(raw));
}

const linesOf = (inv) => {
  const l = inv ? (inv.line_items !== undefined ? inv.line_items : inv.lineItems) : null;
  return Array.isArray(l) ? l.filter((x) => x && typeof x === 'object') : [];
};
const gstRegisteredOf = (inv) => {
  const g = inv ? (inv.gst_registered !== undefined ? inv.gst_registered : inv.gstRegistered) : true;
  return g !== false;
};

// A Scope invoice (database row or the app's own shape) in cents, line by line.
export function scopeTotals(inv) {
  const registered = gstRegisteredOf(inv);
  let subtotal = 0;
  let gst = 0;
  const lines = linesOf(inv).map((line) => {
    const sub = lineSubtotalCents(line);
    const taxed = registered && !line.taxExempt;
    const g = gstOnCents(sub, taxed);
    subtotal += sub;
    gst += g;
    return { line, sub, gst: g, inc: sub + g, taxed };
  });
  return { subtotalCents: subtotal, gstCents: gst, totalCents: subtotal + gst, gstRegistered: registered, lines };
}

export function formatMoney(cents) {
  const n = Math.round(Number(cents) || 0);
  const abs = Math.abs(n);
  const dollars = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${n < 0 ? '-' : ''}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

// ---------- the client ----------
// An Australian phone number as Square wants it (E.164): "0412 345 678" ->
// "+61412345678". Mobiles and landlines; anything else is ''.
export function toE164AU(raw) {
  let digits = String(raw == null ? '' : raw).trim().replace(/[\s()\-.]/g, '');
  if (!digits) return '';
  const plus = digits.startsWith('+');
  digits = digits.replace(/\D/g, '');
  if (!plus && digits.startsWith('0011')) digits = digits.slice(4);
  let national;
  if (digits.startsWith('61') && (plus || digits.length === 11)) national = digits.slice(2);
  else if (digits.startsWith('0')) national = digits.slice(1);
  else if (plus) return '';
  else national = digits;
  if (national.startsWith('0')) national = national.slice(1);
  return /^[23478]\d{8}$/.test(national) ? `+61${national}` : '';
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 500);

// Who the Square copy is for. Square will only publish an invoice whose
// customer has an email or a phone number. key is how Scope remembers the
// Square customer for this person; '' means there is no way to reach them.
export function contactFor(inv, job) {
  const name = clean(inv && (inv.client_name !== undefined ? inv.client_name : inv.clientName), 300);
  const rawEmail = clean(inv && (inv.client_email !== undefined ? inv.client_email : inv.clientEmail), 254).toLowerCase();
  const email = EMAIL.test(rawEmail) ? rawEmail : '';
  const phone = toE164AU(job && (job.client_phone !== undefined ? job.client_phone : job.clientPhone));
  const key = email ? `e:${email}` : (phone ? `p:${phone}` : '');
  return { name, email, phone, key };
}

// ---------- numbers and keys ----------
// The first copy carries Scope's number; a fresh copy after a change carries
// "-2", "-3", because Square keeps an invoice number used once it is issued.
export function squareNumber(scopeNumber, copyNo) {
  const n = clean(scopeNumber, 180);
  const c = Number(copyNo) || 1;
  return c <= 1 ? n : `${n}-${c}`;
}

const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text))));
}

// The same request always carries the same key (Scope's invoice id, which
// copy it is, and what the copy says), so a retry after a dropped
// connection, or two devices asking at once, never makes a second Square
// customer, order or invoice. 38 characters: under every limit Square sets.
export async function idempotencyKey(purpose, ...parts) {
  return `scope-${(await sha256Hex([purpose, ...parts].map((p) => String(p == null ? '' : p)).join('|'))).slice(0, 32)}`;
}

// What a Square copy depends on. Kept on the invoice row (square_fingerprint),
// so a push of an unchanged invoice does nothing and a changed one makes a
// fresh copy.
export async function fingerprint(inv, contact) {
  const c = contact || contactFor(inv, null);
  const lines = linesOf(inv).map((l) => [clean(l.description, 500), Number(l.quantity) || 0, Number(l.unitAmountCents) || 0, !!l.taxExempt]);
  return sha256Hex(JSON.stringify({
    v: 1,
    n: clean(inv && inv.number, 180),
    d: clean(inv && (inv.due_date !== undefined ? inv.due_date : inv.dueDate), 10),
    g: gstRegisteredOf(inv),
    l: lines,
    c: [c.name, c.email, c.phone],
  }));
}

// ---------- request bodies ----------
const money = (cents) => ({ amount: Math.round(cents), currency: 'AUD' });
const isIntQty = (q) => Number.isInteger(q) && q >= 1 && q <= MAX_QUANTITY;

// The order behind a Square invoice. Every line goes in at its GST-inclusive
// amount with GST marked as INCLUDED, so the order total Square works out is
// the sum of Scope's own line totals, whatever way Square rounds the tax
// inside them. A GST-free line, or a business not registered for GST, has
// no tax at all. A line that takes money off (a referral credit) cannot be a
// negative price in Square, so it goes in as a fixed discount of the same
// amount. A whole quantity stays a quantity when it multiplies out exactly;
// anything else (2.5 hours) is one line at its total, with the quantity in
// its name. Lines worth nothing are left out.
export function buildOrder({ invoice, locationId, customerId, referenceId }) {
  const totals = scopeTotals(invoice);
  const lineItems = [];
  const discounts = [];
  let taxed = false;
  totals.lines.forEach((t, i) => {
    if (!t.inc) return;
    const name = clean(t.line.description, 480) || 'Item';
    if (t.inc < 0) {
      discounts.push({ uid: `d${i + 1}`, name, type: 'FIXED_AMOUNT', amount_money: money(-t.inc), scope: 'ORDER' });
      return;
    }
    const qty = Number(t.line.quantity);
    const unit = Math.round(Number(t.line.unitAmountCents) || 0);
    const unitInc = unit + gstOnCents(unit, t.taxed);
    const whole = isIntQty(qty) && unit > 0 && unitInc * qty === t.inc && unit * qty === t.sub;
    const item = {
      uid: `l${i + 1}`,
      name: whole || qty === 1 ? name : `${name} (qty ${Number.isFinite(qty) ? qty : 1})`.slice(0, 500),
      quantity: whole ? String(qty) : '1',
      base_price_money: money(whole ? unitInc : t.inc),
    };
    if (t.taxed) { item.applied_taxes = [{ uid: `l${i + 1}-gst`, tax_uid: 'gst' }]; taxed = true; }
    lineItems.push(item);
  });
  const order = { location_id: locationId, reference_id: clean(referenceId, 40), line_items: lineItems };
  if (customerId) order.customer_id = customerId;
  if (taxed) order.taxes = [{ uid: 'gst', name: 'GST', percentage: '10', type: 'INCLUSIVE', scope: 'LINE_ITEM' }];
  if (discounts.length) order.discounts = discounts;
  return { order, totalCents: totals.totalCents };
}

// Square's total against Scope's. Anything but an exact match in dollars
// stops the copy, and the message gives both amounts.
export function totalsMatch(order, scopeCents) {
  const t = order && order.total_money;
  const squareCents = t && Number.isFinite(Number(t.amount)) ? Number(t.amount) : NaN;
  const ok = !!t && t.currency === 'AUD' && squareCents === scopeCents;
  return {
    ok,
    squareCents,
    scopeCents,
    message: ok ? '' : `Square worked out ${Number.isFinite(squareCents) ? formatMoney(squareCents) : 'no total'}${t && t.currency && t.currency !== 'AUD' ? ` (${t.currency})` : ''} but the invoice says ${formatMoney(scopeCents)}, so it was not copied to Square.`,
  };
}

export function customerSearches(contact) {
  const out = [];
  if (contact.email) out.push({ query: { filter: { email_address: { exact: contact.email } } }, limit: 1 });
  if (contact.phone) out.push({ query: { filter: { phone_number: { exact: contact.phone } } }, limit: 1 });
  return out;
}

export function buildCustomerCreate(contact, idempotency_key, referenceId) {
  const parts = contact.name ? contact.name.split(' ') : [];
  const body = { idempotency_key };
  if (parts.length > 1) { body.given_name = parts[0].slice(0, 300); body.family_name = parts.slice(1).join(' ').slice(0, 300); } else if (parts.length === 1) body.given_name = parts[0].slice(0, 300);
  if (contact.email) body.email_address = contact.email;
  if (contact.phone) body.phone_number = contact.phone;
  if (referenceId) body.reference_id = clean(referenceId, 255);
  body.note = 'Added by Scope';
  return body;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
// Square will not publish an invoice due in the past: an overdue one copied
// again is due today.
export function dueDateFor(dueDate, today) {
  const d = ISO_DAY.test(String(dueDate || '')) ? String(dueDate) : '';
  return d && d >= today ? d : today;
}

export function buildInvoiceBody({ locationId, orderId, customerId, number, dueDate, today, propertyAddress, idempotency_key }) {
  const invoice = {
    location_id: locationId,
    order_id: orderId,
    primary_recipient: { customer_id: customerId },
    payment_requests: [{ request_type: 'BALANCE', due_date: dueDateFor(dueDate, today) }],
    // Square sends the client nothing: Scope's own email carries the link.
    delivery_method: 'SHARE_MANUALLY',
    accepted_payment_methods: { card: true, square_gift_card: false, bank_account: false, buy_now_pay_later: false, cash_app_pay: false },
    invoice_number: clean(number, 191),
  };
  const where = clean(propertyAddress, 400);
  if (where) invoice.description = `Property: ${where}`;
  return { idempotency_key, invoice };
}

// "Today" where the business is, as YYYY-MM-DD.
export function sydneyToday(nowMs) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
  } catch (_e) {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}

// ---------- the pay-online link ----------
// Only ever a Square payment page: https, on squareup.com or
// squareupsandbox.com (or a sub-domain of them). Anything else is ''.
export function safePayUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch (_e) { return ''; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
  const host = u.hostname.toLowerCase();
  const ok = ['squareup.com', 'squareupsandbox.com'].some((d) => host === d || host.endsWith(`.${d}`));
  return ok ? u.href : '';
}

const escHtml = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// The button in the invoice email. colour/ink from brand.js brandFrom.
export function payButtonHtml(url, brand) {
  const safe = safePayUrl(url);
  if (!safe) return '';
  const b = brand || {};
  const bg = /^#[0-9a-f]{6}$/i.test(String(b.colour || '')) ? b.colour : '#0a6b37';
  const ink = /^#[0-9a-f]{6}$/i.test(String(b.ink || '')) ? b.ink : '#ffffff';
  return `<p style="margin:18px 0"><a href="${escHtml(safe)}" style="display:inline-block;background:${bg};color:${ink};padding:12px 22px;border-radius:6px;font-weight:700;text-decoration:none">Pay online</a></p>`
    + '<p style="font-size:13px;color:#6b767e">Card payments are taken securely by Square.</p>';
}

// ---------- the webhook signature ----------
function base64(bytes) {
  let s = '';
  const b = new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}

const isBytes = (v) => !!v && typeof v === 'object' && ArrayBuffer.isView(v);
const asBytes = (v) => (isBytes(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new TextEncoder().encode(String(v == null ? '' : v)));

// message: text, or the raw bytes exactly as they arrived.
export async function hmacBase64(key, message) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(String(key)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return base64(await crypto.subtle.sign('HMAC', k, asBytes(message)));
}

// The request body, read no further than max bytes (v209 review: it was read
// whole before its size was looked at). declared is the Content-Length
// header, refused before anything is read when it is already too big.
// Returns { bytes } or { tooLarge: true }.
export async function readBodyCapped(stream, max, declared) {
  const d = declared == null || declared === '' ? NaN : Number(declared);
  if (Number.isFinite(d) && d > max) return { tooLarge: true };
  if (!stream || typeof stream.getReader !== 'function') return { bytes: new Uint8Array(0) };
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = asBytes(value);
    total += chunk.byteLength;
    if (total > max) {
      try { await reader.cancel(); } catch (_e) { /* already closed */ }
      return { tooLarge: true };
    }
    chunks.push(chunk);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return { bytes: out };
}

// Compares every byte whatever the first difference, so how long it takes
// says nothing about how much of a forged signature was right.
export function sameText(a, b) {
  const x = new TextEncoder().encode(String(a == null ? '' : a));
  const y = new TextEncoder().encode(String(b == null ? '' : b));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] | 0) ^ (y[i] | 0);
  return diff === 0;
}

// Square signs the notification URL it was given followed by the exact body
// it sent, with the subscription's signature key. body is the raw bytes as
// they arrived (the webhook), or text (the suite's own cases).
export async function verifySignature({ signature, url, body, key }) {
  if (!signature || !key || (typeof body !== 'string' && !isBytes(body))) return false;
  const head = new TextEncoder().encode(String(url == null ? '' : url));
  const rest = asBytes(body);
  const message = new Uint8Array(head.byteLength + rest.byteLength);
  message.set(head, 0);
  message.set(rest, head.byteLength);
  const expected = await hmacBase64(key, message);
  return sameText(expected, String(signature).trim());
}

// ---------- what a webhook means for the Scope invoice ----------
const upper = (s) => String(s || '').toUpperCase();
const SETTLED = new Set(['PAID', 'REFUNDED', 'PARTIALLY_REFUNDED']);

// What Square asked the client for, in cents: the payment requests' own
// computed amounts (the copy's order total), or null when Square did not say.
export function requestedCents(squareInvoice) {
  const reqs = squareInvoice && Array.isArray(squareInvoice.payment_requests) ? squareInvoice.payment_requests : [];
  let total = 0;
  let any = false;
  for (const r of reqs) {
    const m = r && r.computed_amount_money;
    if (m && Number.isFinite(Number(m.amount))) { total += Number(m.amount); any = true; }
  }
  return any ? total : null;
}

// event: Square's notification. row: the invoices row whose
// square_invoice_id is the event's invoice. Returns { action, reason, patch }:
// 'update' with the columns to change, or 'ignore'. Paid is final: a PAID
// event marks the invoice paid by card through Square, whatever order the
// events arrive in, but only when it is safe to (v209 review):
//   - already marked paid by hand here: the payment is kept as it is, and
//     square_error says Square took money too (the client may have paid twice);
//   - Square's copy was for a different amount from what the invoice says now
//     (the invoice changed after it was copied): not marked paid, and
//     square_error says both amounts.
// Anything else only records Square's status, and never news older than what
// is held.
export function eventChange(event, row, nowMs) {
  const inv = event && event.data && event.data.object && event.data.object.invoice;
  if (!inv || !inv.id || !row || row.square_invoice_id !== inv.id) return { action: 'ignore', reason: 'not this copy' };
  const status = upper(inv.status);
  const version = Number.isInteger(Number(inv.version)) ? Number(inv.version) : null;
  const held = Number.isInteger(Number(row.square_version)) && row.square_version !== null ? Number(row.square_version) : null;
  const older = version !== null && held !== null && version < held;
  const now = Number(nowMs) || Date.now();
  if (status === 'PAID') {
    const heldPaid = upper(row.square_status) === 'PAID';
    if (heldPaid && row.paid_at) return { action: 'ignore', reason: 'already paid' };
    if (heldPaid && row.square_error) return { action: 'ignore', reason: 'already recorded' };
    const patch = { square_status: 'PAID', square_public_url: null, square_error: null, square_synced_at: now, updated_at: now };
    if (!older && version !== null) patch.square_version = version;
    if (row.paid_at) {
      if (row.paid_method !== PAID_METHOD) patch.square_error = WORDS.alsoPaidHere;
      return { action: 'update', reason: row.paid_method === PAID_METHOD ? 'paid' : 'paid twice', patch };
    }
    const asked = requestedCents(inv);
    const scope = Array.isArray(row.line_items) ? scopeTotals(row).totalCents : null;
    if (asked !== null && scope !== null && asked !== scope) {
      patch.square_error = amountDiffers(asked, scope);
      return { action: 'update', reason: 'amount differs', patch };
    }
    const at = Date.parse(String(event.created_at || ''));
    patch.paid_at = Number.isFinite(at) && at > 0 && at <= now + 300000 ? at : now;
    patch.paid_method = PAID_METHOD;
    if (!row.status || row.status === 'draft') patch.status = 'sent';
    return { action: 'update', reason: 'paid', patch };
  }
  if (older) return { action: 'ignore', reason: 'older news' };
  if (upper(row.square_status) === 'PAID' && !SETTLED.has(status)) return { action: 'ignore', reason: 'already paid' };
  if (!status) return { action: 'ignore', reason: 'no status' };
  const patch = { square_status: status, square_synced_at: now, updated_at: now };
  if (version !== null) patch.square_version = version;
  if (status === 'CANCELED' || status === 'FAILED' || SETTLED.has(status)) patch.square_public_url = null;
  else if (safePayUrl(inv.public_url)) patch.square_public_url = safePayUrl(inv.public_url);
  const urlChanged = 'square_public_url' in patch && (patch.square_public_url || null) !== (row.square_public_url || null);
  if (upper(row.square_status) === status && held === version && !urlChanged) return { action: 'ignore', reason: 'nothing new' };
  return { action: 'update', reason: status.toLowerCase(), patch };
}

// store: { claim(eventId, type) -> true when new, release(eventId),
//          findBySquareId(squareInvoiceId) -> row | null, update(row, patch) }
// Returns { status, body } for the HTTP reply. The signature is checked
// against the raw body (its bytes, as they arrived) BEFORE anything is
// parsed, and a refusal says nothing about why beyond "not signed".
export async function handleWebhook({ rawBody, signature, url, key, store, nowMs }) {
  if (!key) return { status: 503, body: { error: 'Not set up.' } };
  if (!signature || !(await verifySignature({ signature, url, body: rawBody, key }))) {
    return { status: 401, body: { error: 'Not signed.' } };
  }
  let event;
  try {
    const text = isBytes(rawBody) ? new TextDecoder().decode(rawBody) : String(rawBody);
    event = JSON.parse(text);
  } catch (_e) { return { status: 400, body: { error: 'Not JSON.' } }; }
  const type = String((event && event.type) || '');
  if (!HANDLED_EVENTS.has(type)) return { status: 200, body: { ignored: true } };
  const inv = event.data && event.data.object && event.data.object.invoice;
  const eventId = String(event.event_id || '').slice(0, 200);
  if (!inv || !inv.id || !eventId) return { status: 200, body: { ignored: true } };
  if (!(await store.claim(eventId, type))) return { status: 200, body: { duplicate: true } };
  try {
    const row = await store.findBySquareId(String(inv.id));
    if (!row) return { status: 200, body: { ignored: true } };
    const change = eventChange(event, row, nowMs);
    if (change.action === 'update') await store.update(row, change.patch);
    return { status: 200, body: { ok: true, action: change.action, reason: change.reason } };
  } catch (_e) {
    // Not recorded: let Square send it again.
    try { await store.release(eventId); } catch (_e2) { /* it will be a duplicate then; the next event catches up */ }
    return { status: 500, body: { error: 'Could not record it.' } };
  }
}

// ---------- talking to Square ----------
export function readSquareError(data, status) {
  const errs = (data && Array.isArray(data.errors)) ? data.errors : [];
  const codes = errs.map((e) => String((e && e.code) || ''));
  if (status === 401 || codes.some((c) => /UNAUTHORIZED|ACCESS_TOKEN_(EXPIRED|REVOKED)|INVALID_ACCESS_TOKEN/.test(c))) return WORDS.badToken;
  if (codes.includes('INSUFFICIENT_SCOPES') || status === 403) return WORDS.scopes;
  if (status === 429 || codes.includes('RATE_LIMITED')) return WORDS.busy;
  const detail = errs.map((e) => String((e && (e.detail || e.code)) || '')).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (status >= 500) return WORDS.unreachable;
  return detail ? `Square said: ${detail.slice(0, 220)}` : `Square refused it (${status}).`;
}

// request(method, path, body) -> { ok, status, data, message, retry }
export function squareApi({ token, environment, fetchFn }) {
  const base = environment === 'sandbox' ? SQUARE_BASE.sandbox : SQUARE_BASE.production;
  const f = fetchFn || ((...a) => fetch(...a));
  return async function request(method, path, body) {
    let res;
    try {
      res = await f(base + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Square-Version': SQUARE_VERSION,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (_e) {
      return { ok: false, status: 0, data: {}, message: WORDS.unreachable, retry: true };
    }
    let data = {};
    try { data = await res.json(); } catch (_e) { data = {}; }
    const ok = !!res.ok;
    const message = ok ? '' : readSquareError(data, res.status);
    // setup: the token or its permissions, not this invoice. Said to the
    // owner in Settings, never stored on an invoice.
    return {
      ok, status: res.status, data: data || {}, message,
      retry: !ok && (res.status === 429 || res.status >= 500),
      setup: !ok && (message === WORDS.badToken || message === WORDS.scopes),
    };
  };
}

const enc = (s) => encodeURIComponent(String(s));

// The one location Scope's copies go to: SQUARE_LOCATION_ID if set, or the
// only active one. It must take Australian dollars.
export async function findLocation(square, wanted) {
  const r = await square('GET', '/locations');
  if (!r.ok) return { error: r.message, retry: r.retry, setup: !r.retry, state: 'error' };
  const active = (r.data.locations || []).filter((l) => l && l.id && upper(l.status) === 'ACTIVE');
  let loc = null;
  if (wanted) {
    loc = active.find((l) => l.id === wanted) || null;
    // v246 (audit PROD-15): plain words; the state says which setting it is.
    if (!loc) return { error: 'The Square location Scope was set to use was not found, or is not active. Ask Scope support to check it.', state: 'not-found' };
  } else if (active.length === 1) loc = active[0];
  else if (!active.length) return { error: 'Square has no active location.', state: 'none' };
  else return { error: 'Square has more than one location, and Scope has not been told which one to use. Ask Scope support to choose it.', state: 'several' };
  if (loc.currency && loc.currency !== 'AUD') return { error: 'That Square location does not take Australian dollars.', state: 'currency' };
  return { id: loc.id, state: 'found' };
}

// The Square customer for this person: the one Scope remembered, else one
// Square already has with that email or phone, else a new one. Remembered,
// because Square's customer search can take a while to see a new customer.
// The key that makes a new one names the business and, when the one Scope
// remembered has since been deleted or merged in Square, that dead customer
// too (v209 review): the same key again would hand back the dead customer.
export async function customerFor(square, store, contact, referenceId, orgId) {
  const hasContact = (c) => !!(c && (c.email_address || c.phone_number));
  const remembered = store && store.getCustomer ? await store.getCustomer(contact.key) : '';
  let dead = '';
  if (remembered) {
    const g = await square('GET', `/customers/${enc(remembered)}`);
    if (g.ok && hasContact(g.data.customer)) return { id: remembered };
    if (!g.ok && g.status !== 404) return { error: g.message, retry: g.retry, setup: g.setup };
    dead = remembered;
  }
  for (const body of customerSearches(contact)) {
    const s = await square('POST', '/customers/search', body);
    if (!s.ok) return { error: s.message, retry: s.retry, setup: s.setup };
    const found = (s.data.customers || []).find((c) => c && c.id && c.id !== dead && hasContact(c));
    if (found) {
      if (store && store.saveCustomer) await store.saveCustomer(contact.key, found.id);
      return { id: found.id };
    }
  }
  const key = await idempotencyKey('customer', orgId || '', contact.key, dead);
  const created = await square('POST', '/customers', buildCustomerCreate(contact, key, referenceId));
  if (!created.ok || !created.data.customer || !created.data.customer.id) return { error: created.message || WORDS.unreachable, retry: created.retry, setup: created.setup };
  if (store && store.saveCustomer) await store.saveCustomer(contact.key, created.data.customer.id);
  return { id: created.data.customer.id };
}

// ---------- what the app is told ----------
// square_fingerprint comes down too (v209 review): a phone that holds an
// invoice with a live copy works out the same fingerprint, and so knows when
// the invoice has changed since the copy was made, whichever device made it.
const FIELD_MAP = [
  ['square_invoice_id', 'squareInvoiceId'], ['square_order_id', 'squareOrderId'], ['square_customer_id', 'squareCustomerId'],
  ['square_version', 'squareVersion'], ['square_status', 'squareStatus'], ['square_public_url', 'squarePublicUrl'],
  ['square_number', 'squareNumber'], ['square_synced_at', 'squareSyncedAt'], ['square_error', 'squareError'],
  ['square_fingerprint', 'squareFingerprint'],
];
export function appFields(row) {
  const out = {};
  for (const [col, key] of FIELD_MAP) if (row && col in row) out[key] = row[col] === undefined ? null : row[col];
  if (row && 'paid_at' in row) out.paidAt = row.paid_at;
  if (row && 'paid_method' in row) out.paidMethod = row.paid_method;
  if (row && 'updated_at' in row) out.updatedAt = row.updated_at;
  return out;
}

const answer = (status, body) => ({ status, body });
const refusal = (status, error, code, more) => answer(status, { error, code, ...(more || {}) });
const isIssuedRow = (r) => !!r && (r.status === 'sent' || !!r.emailed_at || !!r.xero_invoice_id);
const PAYABLE = new Set(['UNPAID', 'SCHEDULED', 'PARTIALLY_PAID']);
const ENDED = new Set(['CANCELED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED']);
// A copy in Square that can still be paid (or published and then paid).
const liveRow = (r) => !!r && !!r.square_invoice_id && !ENDED.has(upper(r.square_status)) && upper(r.square_status) !== 'PAID';

// ---------- push: copy (or copy again) one invoice ----------
// ctx: { env: { token, locationId }, invoice (the row, read with the
// caller's own login), job ({ client_phone, client_id } or null), switchOn,
// issuing (the app is sending it right now), square (squareApi request),
// store: { save(patch), getCustomer(key), saveCustomer(key, id) }, nowMs }
//
// Retries (v209 review). Every request carries an idempotency key, so a
// retry after a dropped reply, or two devices asking at once, makes nothing
// twice. A failure Square may get over (busy, down, no reply) is left exactly
// as it was: the order stays open and the next try sends the same keys and
// carries on with the same order. A failure that will not get better by
// itself cancels the order it made and writes that order's id down
// (square_order_id), and the order key includes it, so the next try makes a
// fresh order instead of being handed the cancelled one again.
export async function pushCopy(ctx) {
  const { env, invoice: row, square, store } = ctx;
  if (!env || !env.token || !square) return refusal(503, WORDS.notSetUp, 'not-set-up', { setup: true });
  if (!row) return refusal(404, WORDS.notFound, 'not-found');
  if (!ctx.switchOn) return refusal(409, WORDS.switchedOff, 'switched-off');
  if (!row.number) return refusal(409, WORDS.noNumber, 'no-number');
  const now = Number(ctx.nowMs) || Date.now();
  let held = { ...row };
  const save = async (patch) => {
    const full = { ...patch, square_synced_at: now, updated_at: now };
    await store.save(full);
    held = { ...held, ...full };
    return full;
  };
  // opts: { retry, setup, patch, more }. A retry saves nothing. A set-up
  // problem (the token, the location) is not this invoice's, so it is not
  // written on it: Settings says it to the owner.
  const fail = async (status, message, code, opts) => {
    const o = opts || {};
    const patch = { ...(o.patch || {}) };
    if (!o.retry && !o.setup) patch.square_error = message;
    let saved = false;
    if (Object.keys(patch).length) saved = await save(patch).then(() => true).catch(() => false);
    return refusal(status, message, code, {
      retry: !!o.retry, ...(o.setup ? { setup: true } : {}), ...(saved ? { square: appFields(held) } : {}), ...(o.more || {}),
    });
  };
  const squareFail = (r, code, status) => fail(status || (r.retry ? 502 : 409), r.message || WORDS.unreachable, r.setup ? 'token' : code, { retry: r.retry, setup: r.setup });

  if (upper(row.square_status) === 'PAID') return answer(200, { ok: true, nothing: true, square: appFields(row) });
  if (row.paid_at) return refusal(409, WORDS.paidElsewhere, 'paid');
  // A draft goes when the app is sending it now; a draft whose copy is
  // already in Square (its email failed after the copy was made) is kept in
  // step with it, like any other copy.
  if (!isIssuedRow(row) && ctx.issuing !== true && !liveRow(row)) return refusal(409, WORDS.draft, 'draft');
  const totals = scopeTotals(row);
  if (totals.totalCents <= 0) return fail(422, WORDS.nothingToPay, 'nothing-to-pay');
  const contact = contactFor(row, ctx.job);
  if (!contact.key) return fail(422, WORDS.needsContact, 'needs-contact');
  const fp = await fingerprint(row, contact);

  const loc = await findLocation(square, env.locationId);
  if (loc.error) return fail(loc.retry ? 502 : 409, loc.error, 'location', { retry: loc.retry, setup: !loc.retry });
  const locationId = loc.id;

  let copyNo = Number(row.square_copy) || 0;
  if (row.square_invoice_id) {
    const got = await square('GET', `/invoices/${enc(row.square_invoice_id)}`);
    if (!got.ok && got.status !== 404) return squareFail(got, 'square', 502);
    const cur = got.ok ? got.data.invoice || {} : null;
    const st = cur ? upper(cur.status) : 'GONE';
    if (st === 'PAID') {
      const change = eventChange({ data: { object: { invoice: { ...cur, id: row.square_invoice_id } } }, created_at: '' }, row, now);
      if (change.action === 'update') await store.save(change.patch);
      return answer(200, { ok: true, paid: !!(change.patch && change.patch.paid_at), square: appFields({ ...row, ...(change.patch || {}) }) });
    }
    if (row.square_fingerprint === fp && cur && st !== 'CANCELED' && st !== 'FAILED' && st !== 'GONE' && st !== 'REFUNDED') {
      if (st === 'DRAFT') {
        // Made last time but never published: publish it now.
        const pub = await square('POST', `/invoices/${enc(row.square_invoice_id)}/publish`, { version: cur.version, idempotency_key: await idempotencyKey('publish', row.id, copyNo, fp, row.square_invoice_id) });
        if (!pub.ok) return fail(502, `Square made the invoice but would not send it out: ${pub.message}`, pub.setup ? 'token' : 'publish', { retry: pub.retry, setup: pub.setup });
        const p = pub.data.invoice || {};
        await save({ square_version: p.version, square_status: upper(p.status) || 'UNPAID', square_public_url: safePayUrl(p.public_url) || null, square_error: null });
        return answer(200, { ok: true, copied: true, square: appFields(held) });
      }
      // Nothing about it has changed: just bring what Scope holds up to date.
      await save({ square_version: cur.version, square_status: st, square_public_url: PAYABLE.has(st) ? (safePayUrl(cur.public_url) || row.square_public_url || null) : null, square_error: null });
      return answer(200, { ok: true, nothing: true, square: appFields(held) });
    }
    // It changed, or the old copy is gone: retire the old one, then copy afresh.
    if (st === 'PARTIALLY_PAID' || st === 'PAYMENT_PENDING' || st === 'PARTIALLY_REFUNDED') {
      // Kept on the invoice, so the screen says why Scope's total and
      // Square's differ (v209 review: it was only ever a toast).
      return fail(409, WORDS.moneyTaken, 'money-taken', { patch: { square_status: st, square_version: cur.version } });
    }
    if (st === 'DRAFT') {
      const del = await square('DELETE', `/invoices/${enc(row.square_invoice_id)}?version=${enc(cur.version)}`);
      if (!del.ok && del.status !== 404) return squareFail(del, 'square', 502);
      await cancelOrder(square, row.square_order_id || cur.order_id, locationId);
      // Written down at once (v209 review): if anything below fails, Scope
      // must not go on saying the old copy is waiting for payment.
      await save({ square_status: 'CANCELED', square_public_url: null }).catch(() => {});
    } else if (PAYABLE.has(st)) {
      const can = await square('POST', `/invoices/${enc(row.square_invoice_id)}/cancel`, { version: cur.version });
      if (!can.ok) return squareFail(can, 'square', 502);
      const after = (can.data && can.data.invoice) || {};
      await save({ square_status: 'CANCELED', square_public_url: null, square_version: Number.isInteger(after.version) ? after.version : cur.version }).catch(() => {});
    }
    copyNo = Math.max(copyNo, 1) + 1;
  } else {
    copyNo = Math.max(copyNo, 0) + 1;
  }

  const number = squareNumber(row.number, copyNo);
  const cust = await customerFor(square, store, contact, (ctx.job && ctx.job.client_id) || `scope-invoice-${row.id}`, row.org_id);
  if (cust.error) return fail(cust.retry ? 502 : 409, cust.error, cust.setup ? 'token' : 'customer', { retry: cust.retry, setup: cust.setup });

  const built = buildOrder({ invoice: row, locationId, customerId: cust.id, referenceId: number });
  const calc = await square('POST', '/orders/calculate', { order: built.order });
  if (!calc.ok) return squareFail(calc, 'order');
  const check = totalsMatch(calc.data.order, totals.totalCents);
  if (!check.ok) return fail(409, check.message, 'total-mismatch', { more: { squareCents: check.squareCents, scopeCents: check.scopeCents } });

  // The order key names everything the order is made from, and the last
  // order a failed try cancelled (row.square_order_id), so a cancelled order
  // is never handed back for a new try.
  const orderKey = await idempotencyKey('order', row.id, copyNo, fp, locationId, cust.id, row.square_order_id || '');
  const made = await square('POST', '/orders', { order: built.order, idempotency_key: orderKey });
  if (!made.ok || !made.data.order) return squareFail(made, 'order');
  const order = made.data.order;
  if (order.state && upper(order.state) !== 'OPEN') {
    // Square handed back an order that is no longer open: written down so
    // the next try uses a fresh key, and tried again.
    await save({ square_order_id: order.id || null }).catch(() => {});
    return fail(502, WORDS.busy, 'order', { retry: true });
  }
  const check2 = totalsMatch(order, totals.totalCents);
  if (!check2.ok) {
    await cancelOrder(square, order.id, locationId, order.version);
    return fail(409, check2.message, 'total-mismatch', { patch: { square_order_id: order.id }, more: { squareCents: check2.squareCents, scopeCents: check2.scopeCents } });
  }

  // The due date actually sent is in the invoice key: a try on a later day
  // sends a different date, so it must not reuse the earlier day's key.
  const dueSent = dueDateFor(row.due_date, sydneyToday(now));
  const created = await square('POST', '/invoices', buildInvoiceBody({
    locationId, orderId: order.id, customerId: cust.id, number,
    dueDate: dueSent, today: sydneyToday(now), propertyAddress: row.property_address,
    idempotency_key: await idempotencyKey('invoice', row.id, copyNo, fp, order.id, cust.id, dueSent),
  }));
  if (!created.ok || !created.data.invoice) {
    // Square busy or not answering: the order stays open, and the next try
    // sends the same keys, so it carries on with this same order.
    if (created.retry) return squareFail(created, 'invoice');
    await cancelOrder(square, order.id, locationId, order.version);
    return fail(409, created.message || WORDS.unreachable, created.setup ? 'token' : 'invoice', { setup: created.setup, patch: { square_order_id: order.id } });
  }
  const draft = created.data.invoice;
  // Written down before publishing, so a publish that fails is finished next
  // time rather than made twice.
  await save({
    square_invoice_id: draft.id, square_order_id: order.id, square_customer_id: cust.id,
    square_version: draft.version, square_status: upper(draft.status) || 'DRAFT', square_public_url: null,
    square_number: number, square_fingerprint: fp, square_copy: copyNo, square_error: null,
  });
  const pub = await square('POST', `/invoices/${enc(draft.id)}/publish`, { version: draft.version, idempotency_key: await idempotencyKey('publish', row.id, copyNo, fp, draft.id) });
  if (!pub.ok || !pub.data.invoice) return fail(502, `Square made the invoice but would not send it out: ${pub.message || WORDS.unreachable}`, pub.setup ? 'token' : 'publish', { retry: pub.retry, setup: pub.setup });
  const p = pub.data.invoice;
  await save({ square_version: p.version, square_status: upper(p.status) || 'UNPAID', square_public_url: safePayUrl(p.public_url) || null, square_error: null });
  return answer(200, { ok: true, copied: true, square: appFields(held) });
}

// An order with no invoice on it, cancelled. Its version and location are
// asked of Square when not known. Best effort: an open order with no invoice
// is untidy, not harmful, and nothing can charge it.
async function cancelOrder(square, orderId, locationId, version) {
  if (!orderId) return;
  try {
    let v = version;
    let loc = locationId;
    if (!Number.isInteger(v) || !loc) {
      const g = await square('GET', `/orders/${enc(orderId)}`);
      const o = g.ok && g.data.order ? g.data.order : null;
      if (!o || (o.state && upper(o.state) !== 'OPEN')) return;
      if (!Number.isInteger(v)) v = o.version;
      if (!loc) loc = o.location_id;
    }
    if (!Number.isInteger(v) || !loc) return;
    await square('PUT', `/orders/${enc(orderId)}`, {
      order: { location_id: loc, version: v, state: 'CANCELED' },
      idempotency_key: await idempotencyKey('cancel-order', orderId, v),
    });
  } catch (_e) { /* untidy, not harmful */ }
}

// ---------- cancel: paid by cash or transfer in Scope ----------
// Works with the switch off too: a copy already in Square must never be
// payable twice.
export async function cancelCopy(ctx) {
  const { env, invoice: row, square, store } = ctx;
  if (!env || !env.token || !square) return refusal(503, WORDS.notSetUp, 'not-set-up', { setup: true });
  if (!row) return refusal(404, WORDS.notFound, 'not-found');
  if (!row.square_invoice_id) return answer(200, { ok: true, nothing: true, square: appFields(row) });
  const now = Number(ctx.nowMs) || Date.now();
  const save = async (patch) => { const full = { ...patch, square_synced_at: now, updated_at: now }; await store.save(full); return full; };
  const got = await square('GET', `/invoices/${enc(row.square_invoice_id)}`);
  if (!got.ok && got.status !== 404) return refusal(502, got.message, got.setup ? 'token' : 'square', { retry: !!got.retry, ...(got.setup ? { setup: true } : {}) });
  if (!got.ok) {
    const saved = await save({ square_status: 'CANCELED', square_public_url: null });
    return answer(200, { ok: true, cancelled: true, square: appFields({ ...row, ...saved }) });
  }
  const cur = got.data.invoice || {};
  const st = upper(cur.status);
  if (st === 'PAID') {
    // Square has the money as well: recorded, with the warning when the
    // invoice says it was paid some other way (eventChange).
    const change = eventChange({ data: { object: { invoice: { ...cur, id: row.square_invoice_id } } }, created_at: '' }, row, now);
    const patch = change.action === 'update' ? change.patch : {};
    if (change.action === 'update') await store.save(patch);
    return refusal(409, 'Square says this invoice was already paid there, so its copy was not cancelled. Check Square before giving any money back.', 'paid-in-square',
      { squareStatus: st, square: appFields({ ...row, ...patch }) });
  }
  if (st === 'PARTIALLY_PAID' || st === 'PAYMENT_PENDING' || SETTLED.has(st)) {
    const saved = await save({ square_status: st, square_version: cur.version, square_public_url: null });
    return refusal(409, st === 'PAYMENT_PENDING'
      ? 'Square has a payment on the way for this invoice, so its copy was not cancelled. Check Square.'
      : 'Square already has part of the money for this invoice, so its copy was not cancelled. Sort it out in Square.',
    'paid-in-square', { squareStatus: st, square: appFields({ ...row, ...saved }) });
  }
  if (st === 'CANCELED' || st === 'FAILED') {
    const saved = await save({ square_status: st, square_version: cur.version, square_public_url: null });
    return answer(200, { ok: true, cancelled: true, square: appFields({ ...row, ...saved }) });
  }
  let res;
  if (st === 'DRAFT') res = await square('DELETE', `/invoices/${enc(row.square_invoice_id)}?version=${enc(cur.version)}`);
  else res = await square('POST', `/invoices/${enc(row.square_invoice_id)}/cancel`, { version: cur.version });
  if (!res.ok && !(st === 'DRAFT' && res.status === 404)) return refusal(502, res.message, res.setup ? 'token' : 'square', { retry: !!res.retry, ...(res.setup ? { setup: true } : {}) });
  // A deleted draft leaves its order behind (cancelling a published invoice
  // cancels its order by itself).
  if (st === 'DRAFT') await cancelOrder(square, row.square_order_id || cur.order_id, cur.location_id);
  const after = res.data && res.data.invoice ? res.data.invoice : {};
  const saved = await save({ square_status: 'CANCELED', square_version: Number.isInteger(after.version) ? after.version : cur.version, square_public_url: null });
  return answer(200, { ok: true, cancelled: true, square: appFields({ ...row, ...saved }) });
}

// ---------- a fresh pay-online link ----------
// Square's payment-page link can expire; GetInvoice hands out a current one.
export async function refreshLink(ctx) {
  const { env, invoice: row, square, store } = ctx;
  if (!env || !env.token || !square) return refusal(503, WORDS.notSetUp, 'not-set-up', { setup: true });
  if (!row) return refusal(404, WORDS.notFound, 'not-found');
  if (!row.square_invoice_id) return refusal(404, WORDS.notCopied, 'not-copied');
  const now = Number(ctx.nowMs) || Date.now();
  const got = await square('GET', `/invoices/${enc(row.square_invoice_id)}`);
  if (!got.ok) return refusal(got.status === 404 ? 404 : 502, got.status === 404 ? WORDS.notCopied : got.message, got.setup ? 'token' : 'square', { retry: !!got.retry, ...(got.setup ? { setup: true } : {}) });
  const cur = got.data.invoice || {};
  const st = upper(cur.status);
  // A paid invoice offers no link to pay it again.
  const url = PAYABLE.has(st) && !row.paid_at ? safePayUrl(cur.public_url) : '';
  if (st === 'PAID' && !row.paid_at) {
    const change = eventChange({ data: { object: { invoice: { ...cur, id: row.square_invoice_id } } } }, row, now);
    if (change.action === 'update') await store.save(change.patch);
    return answer(200, { ok: true, payable: false, square: appFields({ ...row, ...(change.patch || {}) }) });
  }
  const patch = { square_status: st || row.square_status, square_version: cur.version, square_public_url: url || null, square_synced_at: now, updated_at: now };
  await store.save(patch);
  return answer(200, { ok: true, payable: !!url, url, square: appFields({ ...row, ...patch }) });
}

// ---------- status: booleans for Settings, never a secret ----------
export async function statusReport({ env, square }) {
  const out = {
    tokenSet: !!(env && env.token),
    webhookKeySet: !!(env && env.webhookKeySet),
    sandbox: !!(env && env.environment === 'sandbox'),
    locationFound: false,
    location: 'unknown',
    webhookUrl: (env && env.webhookUrl) || DEFAULT_WEBHOOK_URL,
    problem: '',
  };
  if (!out.tokenSet || !square) { out.problem = WORDS.notSetUp; return out; }
  const loc = await findLocation(square, env.locationId);
  out.location = loc.state || (loc.id ? 'found' : 'error');
  out.locationFound = !!loc.id;
  out.problem = loc.error || (out.webhookKeySet ? '' : 'Square payments will not come back to Scope until Scope support finishes setting it up.');
  return out;
}

// ---------- copies left behind ----------
// Two ways a live Square copy is left with nothing in Scope to cancel it:
// the invoice was deleted (deleting a job deletes its invoices in the
// cloud), or it was marked paid by hand on a device that did not know about
// the copy (v209 review). Migration 058 writes either down
// (square_cancel_queue) as it happens; this cancels them. A copy Square has
// already taken money for is left alone (and taken off the list): that is
// for the owner to sort out in Square.
// queue: { list() -> [{ square_invoice_id }], remove(id), cancelled?(id) }
export async function sweepQueued({ env, square, queue, limit }) {
  if (!env || !env.token || !square || !queue) return { done: 0 };
  const rows = (await queue.list()).slice(0, limit || 5);
  let done = 0;
  for (const q of rows) {
    const id = q && q.square_invoice_id;
    if (!id) continue;
    const got = await square('GET', `/invoices/${enc(id)}`);
    if (!got.ok && got.status !== 404) continue; // try again next time
    const cur = got.ok ? got.data.invoice || {} : {};
    const st = upper(cur.status);
    let res = { ok: true };
    let cancelledNow = false;
    if (got.ok && st === 'DRAFT') {
      res = await square('DELETE', `/invoices/${enc(id)}?version=${enc(cur.version)}`);
      if (res.ok || res.status === 404) { await cancelOrder(square, cur.order_id, cur.location_id); cancelledNow = true; }
    } else if (got.ok && (st === 'UNPAID' || st === 'SCHEDULED')) {
      res = await square('POST', `/invoices/${enc(id)}/cancel`, { version: cur.version });
      cancelledNow = !!res.ok;
    }
    if (res.ok || res.status === 404) {
      if (cancelledNow && queue.cancelled) { try { await queue.cancelled(id); } catch (_e) { /* the webhook says so too */ } }
      await queue.remove(id);
      done++;
    }
  }
  return { done };
}
