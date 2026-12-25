// What a client sees of a stand-alone quote (v230, migration 075), whether
// they may still answer it, and whether what came back is an answer at all.
// Plus the email words that go with a quote.
//
// Shared between the client-portal and send-report-email Edge Functions
// (Deno), the app's demo (demo-send.js) and the browser test suite, which is
// why it is a plain ES module with no imports and no platform calls. Same
// arrangement as _shared/acceptance.js, which does this job for the Action
// Plan's quote and is NOT used or changed here.
//
// NOTHING IS SPREAD FROM A ROW. The quote row holds the business's notes on
// chasing it, who made it, the lead it came from and the job it was booked
// as. The only things that leave are the fields written out in quoteView().

export const MAX_NAME_CHARS = 120;
export const MAX_REASON_CHARS = 500;
export const GST_RATE = 0.10;

export const str = (v) => (v == null ? '' : String(v)).trim();

const clampNum = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const MAX_QUANTITY = 100000;
const MAX_UNIT_CENTS = 100000000;

// The same money as invoicing.js: whole cents, GST per line, none on a
// GST-free line, half a cent away from zero. A test holds the two together.
export function lineSubtotalCents(line) {
  const qty = Number(line && line.quantity);
  const unit = Number(line && line.unitAmountCents);
  if (!Number.isFinite(qty) || !Number.isFinite(unit)) return 0;
  return Math.round(clampNum(qty, -MAX_QUANTITY, MAX_QUANTITY) * clampNum(unit, -MAX_UNIT_CENTS, MAX_UNIT_CENTS));
}
export function lineGstCents(line, gstRegistered) {
  if (!gstRegistered || (line && line.taxExempt)) return 0;
  const raw = lineSubtotalCents(line) * GST_RATE;
  return Math.sign(raw) * Math.round(Math.abs(raw));
}
export function totalsOf(lines, gstRegistered) {
  const gst = gstRegistered !== false;
  let subtotal = 0;
  let tax = 0;
  for (const l of Array.isArray(lines) ? lines : []) {
    subtotal += lineSubtotalCents(l);
    tax += lineGstCents(l, gst);
  }
  return { subtotalCents: subtotal, gstCents: tax, totalCents: subtotal + tax, gstRegistered: gst };
}

// A calendar date as YYYY-MM-DD, in Sydney: the business's own day. The
// Edge Function runs in UTC, and before 10 or 11am Sydney time UTC is still
// yesterday, so a quote valid "until today" would have read as expired
// overnight. v255: `timeZone` is the business's own clock; Sydney's when a
// caller names none.
export function sydneyDay(ms, timeZone) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
    const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
    const out = `${get('year')}-${get('month')}-${get('day')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(out)) return out;
  } catch (_e) { /* no Intl time zones: UTC below */ }
  return d.toISOString().slice(0, 10);
}

const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(str(s));

// The copies sent, oldest first, as stored (sent_copies).
export function sentCopiesOf(row) {
  const list = row && Array.isArray(row.sent_copies) ? row.sent_copies : (row && Array.isArray(row.sentCopies) ? row.sentCopies : []);
  return list.filter((c) => c && typeof c === 'object');
}
export const lastSent = (row) => { const l = sentCopiesOf(row); return l.length ? l[l.length - 1] : null; };
export const revisionOf = (row) => { const c = lastSent(row); return c ? (Number(c.revision) || sentCopiesOf(row).length) : 0; };

// Ended: the last copy sent says it held until a day before today.
export function isExpired(row, nowMs, timeZone) {
  const c = lastSent(row);
  const until = c ? str(c.validUntil) : '';
  return !!(isDay(until) && until < sydneyDay(nowMs, timeZone));
}

// The answer that counts: the newest of the client's and the office's for
// the revision the client was last sent.
export function responseOf(row) {
  const rev = revisionOf(row);
  const pick = [row && (row.client_response || row.clientResponse), row && (row.office_response || row.officeResponse)]
    .filter((r) => r && typeof r === 'object' && (r.kind === 'accepted' || r.kind === 'declined') && (Number(r.revision) || 0) === rev);
  pick.sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
  return pick.length ? pick[pick.length - 1] : null;
}

// One line of a sent copy, as the client reads it. Named fields only: a
// line's service id, product key and stock figures stay behind.
function lineView(l) {
  const sub = lineSubtotalCents(l);
  return {
    description: str(l.description).slice(0, 300),
    quantity: Number.isFinite(Number(l.quantity)) ? Number(l.quantity) : 0,
    unitAmountCents: Number.isFinite(Number(l.unitAmountCents)) ? Math.round(Number(l.unitAmountCents)) : 0,
    amountCents: sub,
    gstFree: !!l.taxExempt,
  };
}

// What the page is told about a quote: the last copy sent and nothing else.
// null when nothing has been sent yet (a link handed out early).
export function quoteView(row, nowMs, timeZone) {
  if (!row || row.removed_at || row.removedAt) return null;
  const copy = lastSent(row);
  if (!copy) return null;
  const lines = Array.isArray(copy.lineItems) ? copy.lineItems : [];
  const t = totalsOf(lines, copy.gstRegistered !== false);
  const answer = responseOf(row);
  const booked = !!(row.booked_job_id || row.bookedJobId);
  return {
    number: str(copy.number || row.number).slice(0, 20),
    revision: revisionOf(row),
    sentAt: Number(copy.at) || null,
    validUntil: isDay(copy.validUntil) ? str(copy.validUntil) : null,
    clientName: str(copy.clientName).slice(0, 200),
    address: str(copy.propertyAddress).slice(0, 300),
    lines: lines.map(lineView),
    subtotalCents: t.subtotalCents,
    gstCents: t.gstCents,
    totalCents: t.totalCents,
    gstRegistered: t.gstRegistered,
    notes: str(copy.notes).slice(0, 4000),
    terms: str(copy.terms).slice(0, 4000),
    expired: !answer && !booked && isExpired(row, nowMs, timeZone),
    answer: answer ? { kind: answer.kind, name: str(answer.name).slice(0, MAX_NAME_CHARS), at: Number(answer.at) || null } : null,
    booked,
  };
}

// Whether an answer from the page can be taken, and why not. '' means yes.
// `revision` is the copy the client's page showed them (review R1-2): an
// answer is only ever taken for the copy the client read. Sent again since
// the page was opened (a new price): 'changed', and the page shows the new
// copy to be read first.
export function checkAnswer({ row, action, name, nowMs, revision, timeZone }) {
  if (action !== 'accept' && action !== 'decline') return 'bad-request';
  if (!row || row.removed_at || row.removedAt || !lastSent(row)) return 'not-ready';
  if (row.booked_job_id || row.bookedJobId) return 'already-answered';
  if (responseOf(row)) return 'already-answered';
  if (isExpired(row, nowMs, timeZone)) return 'expired';
  const seen = Math.floor(Number(revision));
  if (!Number.isFinite(seen) || seen !== revisionOf(row)) return 'changed';
  if (action === 'accept' && str(name).length < 2) return 'need-name';
  return '';
}

// The row written for an answer: who, when, and the revision they saw
// (checkAnswer has made sure it is the one last sent).
export function answerFrom({ row, action, name, reason, nowMs, revision }) {
  const seen = Math.floor(Number(revision));
  return {
    kind: action === 'accept' ? 'accepted' : 'declined',
    name: str(name).slice(0, MAX_NAME_CHARS),
    reason: action === 'decline' ? str(reason).slice(0, MAX_REASON_CHARS) : '',
    at: Number.isFinite(nowMs) ? nowMs : Date.now(),
    revision: Number.isFinite(seen) && seen > 0 ? seen : revisionOf(row),
    source: 'client',
  };
}

// The sentence for each refusal, in the client's words.
export function refusalWords(code, business) {
  const who = str(business && business.name) || 'us';
  const phone = str(business && business.phone);
  const call = phone ? `${who} on ${phone}` : who;
  switch (code) {
    case 'expired': return `This quote has ended. Please contact ${call} for a new one.`;
    case 'already-answered': return 'This quote has already been answered. There is nothing more to do.';
    case 'need-name': return 'Please type your full name.';
    case 'not-ready': return `This quote is not ready yet. Please contact ${call}.`;
    case 'changed': return 'This quote was updated after you opened it. Please read it again, then answer.';
    default: return 'Could not read that. Please try again.';
  }
}

// What the page says before migration 075 is in the database.
export const NOT_YET = {
  error: 'not-available-yet',
  message: 'Online quotes are not switched on yet. To accept or ask about this quote, reply to the email it came with.',
};

// The portal link for a quote's token. `base` must look exactly like the
// portal page on https (send-client-message's rule), so a tampered request
// cannot point a client anywhere else. '' when either is not right.
export const PORTAL_PATTERN = /^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._~-]+)*\/portal\.html$/;
export function quoteLink(base, token) {
  const b = str(base);
  const t = str(token);
  if (!PORTAL_PATTERN.test(b) || !/^[a-f0-9]{64}$/.test(t)) return '';
  return `${b}?q=${t}`;
}

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// The email a quote goes with. Never "Tax invoice": a quote is not one.
// role 'client' greets the client; 'extra' tells another address whose it
// is; 'office' is the client's email marked as the office's copy.
export function quoteEmailSubject(number, bizName) {
  return `Quote${str(number) ? ' ' + str(number) : ''} — ${str(bizName)}`;
}
export function quoteEmailBody({ role, recipientName, bizName, number, link, validUntilText, whose, officeLine }) {
  const biz = esc(bizName);
  const answer = link
    ? `<p>To accept or decline it, open this link: <a href="${esc(link)}">${esc(link)}</a></p>`
    : '<p>To accept it or ask about it, just reply to this email.</p>';
  const until = validUntilText ? `<p>The price holds until ${esc(validUntilText)}.</p>` : '';
  if (role === 'extra') {
    return `<p>Hello,</p><p>${biz} has sent you a copy of quote ${esc(number)}${whose ? ' for ' + esc(whose) : ''}. It is attached.</p>${until}`
      + '<p>If you have any questions about this quote, please get in touch.</p>'
      + `<p>Kind regards,<br>${biz}</p>`;
  }
  const client = `<p>Hi${recipientName ? ' ' + esc(recipientName) : ''},</p>`
    + `<p>Please find attached your quote ${esc(number)} from ${biz}.</p>${until}${answer}`
    + '<p>If you have any questions about this quote, please get in touch.</p>'
    + `<p>Kind regards,<br>${biz}</p>`;
  if (role === 'office') return `<p><strong>Office copy.</strong> ${esc(officeLine || '')}</p><hr>${client}`;
  return client;
}
export function quoteAttachmentName(number) {
  return `${(str(number) || 'quote').replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`;
}
