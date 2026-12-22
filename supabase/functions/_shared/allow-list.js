// Test mode for client messages (v124): an optional list of the only phone
// numbers and email addresses automated messages may go to.
//
//   SMS_ALLOWED_NUMBERS      e.g. "0400 111 222, +61400333444"
//   EMAIL_ALLOWED_ADDRESSES  e.g. "me@example.com, office@example.com"
//
// Not set (or blank): normal running, nothing is filtered. Set: a message to
// anybody NOT on the list is refused before it is built, and the job is not
// marked as sent, so it goes out normally once the list is removed. A list
// that is set but has nothing valid in it blocks everything, which is the
// safe way round for a typo.
//
// The point is a test period: the owner sets the list to their own phone and
// email, books test jobs against real-looking data, and no real client can be
// texted or emailed by accident. v246: each business has its own (Settings >
// Business details, testListsFor below); the secrets above still hold every
// business whose own test mode is off, as before (review R1-5).
//
// Shared with the browser test suite, which covers it.

import { normaliseAuMobile } from './reminder-sms.js';

function split(raw) {
  return String(raw == null ? '' : raw).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
}

// null = no list (everything allowed). A Set = only these.
export function parseNumberList(raw) {
  if (!String(raw == null ? '' : raw).trim()) return null;
  const out = new Set();
  for (const item of split(raw)) {
    const n = normaliseAuMobile(item);
    if (n.ok) out.add(n.e164);
  }
  return out;
}

export function parseEmailList(raw) {
  if (!String(raw == null ? '' : raw).trim()) return null;
  return new Set(split(raw).map((s) => s.toLowerCase()).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)));
}

export function numberAllowed(rawPhone, list) {
  if (list === null || list === undefined) return true;
  const n = normaliseAuMobile(rawPhone);
  return !!(n.ok && list.has(n.e164));
}

export function emailAllowed(rawEmail, list) {
  if (list === null || list === undefined) return true;
  return list.has(String(rawEmail == null ? '' : rawEmail).trim().toLowerCase());
}

// v246 (audit PROD-1): test mode is each business's own (Settings > Business
// details, migration 085), not one shared set of secrets. `biz` is what
// business.js loadBusiness gives (testModeOn, testEmails, testNumbers,
// first, readOk); `env` holds the old secrets EMAIL_ALLOWED_ADDRESSES and
// SMS_ALLOWED_NUMBERS.
//   - The business's own test mode on: only its own lists. A list left empty
//     lets nothing through that way, the safe way round.
//   - Off: the old secrets, exactly as before, for EVERY business (review
//     R1-5). They were set as a safety net for the whole server, and v245
//     held every business to them. Applying them only to the earliest
//     business would have let another business's held-back texts reach its
//     real clients the moment this was deployed, and would have tied
//     the first business's protection to which row is the earliest (review R1-1).
//     Once each business uses its own switch, the two secrets can be
//     deleted and every business is on its own.
//   - The business could not be read: nothing goes (an empty list each).
// { on, own, email, sms } where email and sms are what emailAllowed and
// numberAllowed take (null = anyone).
export function testListsFor(biz, env) {
  const b = biz || {};
  const e = env || {};
  if (b.readOk === false) return { on: true, own: false, email: new Set(), sms: new Set() };
  if (b.testModeOn === true) {
    return { on: true, own: true, email: parseEmailList(b.testEmails) || new Set(), sms: parseNumberList(b.testNumbers) || new Set() };
  }
  const email = parseEmailList(e.EMAIL_ALLOWED_ADDRESSES);
  const sms = parseNumberList(e.SMS_ALLOWED_NUMBERS);
  return { on: !!(email || sms), own: false, email, sms };
}
