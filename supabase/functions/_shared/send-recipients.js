// Who a report or invoice email goes to (v212).
//
// Formitize emails the report to the client "and also to any extra address".
// Scope sent one email to one address. Now one Send can go to the client, up
// to three more addresses (a real-estate agent, a property manager) and a
// copy to the office. Every person gets their OWN email: nobody sees anyone
// else's address.
//
// The rules for that list live here, once, and are used by the
// send-report-email Edge Function, the app's send sheet (send-sheet.js) and
// the browser test suite:
//   - one box may hold several addresses pasted together
//     ("a@x.com; b@y.com", or "Jo <jo@x.com>, Bo <bo@y.com>"): split apart
//   - every address must look like an email address; a bad one is named
//   - the same address twice is sent once (capitals do not matter)
//   - at most three addresses besides the client's
//   - test mode (EMAIL_ALLOWED_ADDRESSES): if ANY address is not on the list,
//     nothing is sent and the refused ones are named
//
// The office's address is never taken from the app. The server reads it from
// the caller's own business record (officeAddressFrom below); the app only
// asks for an office copy (officeCopy: true).
//
// Pure: no network, no Deno, no DOM.

export const MAX_EXTRA = 3;
export const MAX_LENGTH = 254;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Characters nobody can see that come along with a copy from a web page or a
// PDF (zero-width spaces and joiners, a soft hyphen, a byte-order mark). A
// paste has them taken out; an address that still holds one is refused, as
// the email service would refuse it (v212 review).
const INVISIBLE = /[\u00ad\u200b-\u200f\u2028\u2029\u2060-\u2064\ufeff]/g;
// Characters that never belong in an address someone means to send to. A
// stray one is a paste gone wrong, and is named rather than guessed at.
const JUNK = /[<>"(),;:[\]\\\u0000-\u001f\u007f\u00ad\u200b-\u200f\u2028\u2029\u2060-\u2064\ufeff]/;

const str = (v) => (v == null ? '' : String(v));

// The comparison key: "Jo@Example.com " and "jo@example.com" are one address.
export function emailKey(email) {
  return str(email).replace(INVISIBLE, '').trim().toLowerCase();
}

// An address the email service can take. Besides the shape, the parts the
// service refuses anyway are refused here, by name, before anything is sent
// (v212 review: "agent@re..example", ".agent@re.example", an emoji or a
// letter with an accent, a 200-character name before the @): plain letters,
// numbers and signs only; at most 64 characters before the @; no dot first,
// last or twice in a row; each part of the domain letters, numbers and
// hyphens, ending in a real ending (au, com, an xn-- one).
export function isEmail(email) {
  const e = str(email).trim();
  if (!e || e.length > MAX_LENGTH || !EMAIL_PATTERN.test(e) || JUNK.test(e)) return false;
  if (!/^[\x21-\x7e]+$/.test(e)) return false;
  const at = e.lastIndexOf('@');
  const local = e.slice(0, at);
  const labels = e.slice(at + 1).split('.');
  if (local.length > 64 || local.split('.').some((p) => !p)) return false;
  if (labels.some((p) => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(p))) return false;
  const end = labels[labels.length - 1];
  return /^[a-z]{2,}$/i.test(end) || /^xn--[a-z0-9-]+$/i.test(end);
}

// One piece of a paste: "Jo Smith <jo@x.com>" -> "jo@x.com", "mailto:jo@x.com"
// -> "jo@x.com", "(jo@x.com)" -> "jo@x.com". Anything else is left as typed,
// so a bad address can be shown back to the person exactly as they typed it.
function onePiece(piece) {
  let p = str(piece).replace(INVISIBLE, '').trim();
  const angled = /<([^<>\s]+@[^<>\s]+)>/.exec(p);
  if (angled) p = angled[1];
  p = p.replace(/^mailto:/i, '').replace(/^[\s'"([<]+|[\s'")\]>.]+$/g, '');
  return p.trim();
}

// Everything typed or pasted, as separate addresses, in order. Splits on
// commas, semicolons, new lines and spaces (an address never has a space in
// it). A display name in front of <address> is dropped. Accepts a string or a
// list of strings.
// v212 review: a paste with names and only spaces between the people ("Jo
// Agent <jo@a.test> Bo Manager <bo@pm.test>", or "Jo <jo@x.test>
// extra@y.test") kept the first address and silently lost the rest. Every
// <...> is now an address of its own, and so is every word outside the
// brackets with an @ in it; the other words are the names, and are dropped.
export function splitAddresses(raw) {
  const items = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const item of items) {
    for (const chunk of str(item).replace(INVISIBLE, '').split(/[,;\n\r\t]+/)) {
      if (!chunk.trim()) continue;
      const angled = /<[^<>\s]+@[^<>\s]+>/.test(chunk);
      const pieces = [];
      if (angled) {
        const tokens = /<([^<>]*)>|([^\s<>]+)/g;
        let m;
        while ((m = tokens.exec(chunk))) {
          if (m[1] !== undefined) { if (m[1].trim()) pieces.push(m[1]); } else if (m[2].includes('@')) pieces.push(m[2]);
        }
      } else {
        pieces.push(...chunk.trim().split(/\s+/));
      }
      for (const piece of pieces) {
        const one = onePiece(piece);
        if (one) out.push(one);
      }
    }
  }
  return out;
}

// A list fit to keep on a job: valid, one of each, at most MAX_EXTRA, never
// the client's own address. Bad entries are dropped (the screens that write
// the list check first and say what is wrong; this is the last line).
export function cleanList(raw, clientEmail) {
  const seen = new Set();
  const ck = emailKey(clientEmail);
  if (ck) seen.add(ck);
  const out = [];
  for (const e of splitAddresses(raw == null ? [] : raw)) {
    const k = emailKey(e);
    if (!isEmail(e) || seen.has(k)) continue;
    seen.add(k);
    out.push(e.trim());
    if (out.length >= MAX_EXTRA) break;
  }
  return out;
}

// The office's address: the one set in Settings > Business details, or the
// business's own email when none is set. '' when neither is a usable address.
// `row` is the business record as the server reads it (office_copy_email) or
// as the app holds it (officeCopyEmail).
export function officeAddressFrom(row, businessEmail) {
  const r = row || {};
  const set = str(r.office_copy_email != null ? r.office_copy_email : r.officeCopyEmail).trim();
  if (isEmail(set)) return set;
  const biz = str(businessEmail).trim();
  return isEmail(biz) ? biz : '';
}

const quote = (e) => `"${str(e).length > 60 ? str(e).slice(0, 57) + '...' : str(e)}"`;
function list(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// The whole list for one Send, checked. Nothing is sent unless `ok`.
//   client     the client's address (the "To" box)
//   extras     the "Also send to" boxes: a string or a list of strings
//   office     the office's address, or '' / null for no office copy. On the
//              server this is what officeAddressFrom found, never the app's.
//   officeWanted  true when an office copy was asked for (so a missing
//              office address can be reported rather than silently skipped)
//   allowList  test mode: a Set of the only addresses allowed, or null
// Returns { ok, recipients: [{ email, role }], problems: [{ email, role,
// reason, words }], refused: [{ email, role }], duplicates: [email],
// officeMissing }. role is 'client', 'extra' or 'office'. A repeated address
// keeps the first role it had (client, then extra, then office), except that
// the office's own address typed as an extra while an office copy is asked
// for is the office copy (v212 review: it got the plain extra email, without
// "Copy:" or the list of who it went to, and the office copy was dropped).
export function planRecipients({ client, extras, office, officeWanted, allowList } = {}) {
  const recipients = [];
  const problems = [];
  const duplicates = [];
  const seen = new Set();
  const add = (email, role) => {
    const k = emailKey(email);
    if (seen.has(k)) { duplicates.push(email); return; }
    seen.add(k);
    recipients.push({ email: str(email).trim(), role });
  };

  const to = str(client).trim();
  if (!to) {
    problems.push({ email: '', role: 'client', reason: 'missing', words: 'Type the email address to send it to.' });
  } else if (!isEmail(to)) {
    problems.push({ email: to, role: 'client', reason: 'bad', words: `${quote(to)} is not a complete email address. Check it, or fix it.` });
  } else {
    add(to, 'client');
  }

  const officeKey = (officeWanted || office) && isEmail(office) ? emailKey(office) : '';
  let extraCount = 0;
  for (const e of splitAddresses(extras == null ? [] : extras)) {
    if (!isEmail(e)) {
      problems.push({ email: e, role: 'extra', reason: 'bad', words: `${quote(e)} is not a complete email address. Check it, or remove it.` });
      continue;
    }
    if (officeKey && emailKey(e) === officeKey && !seen.has(officeKey)) { duplicates.push(e); continue; }
    const before = recipients.length;
    add(e, 'extra');
    if (recipients.length > before) extraCount += 1;
  }
  if (extraCount > MAX_EXTRA) {
    problems.push({ email: '', role: 'extra', reason: 'too-many', words: `Only ${MAX_EXTRA} extra addresses can be added. Remove ${extraCount - MAX_EXTRA === 1 ? 'one' : extraCount - MAX_EXTRA}.` });
  }

  let officeMissing = false;
  if (officeWanted || office) {
    if (isEmail(office)) add(office, 'office');
    else officeMissing = !!officeWanted;
  }

  const refused = allowList ? recipients.filter((r) => !allowList.has(emailKey(r.email))) : [];
  return { ok: !problems.length && !refused.length, recipients, problems, refused, duplicates, officeMissing };
}

// What send-report-email takes from the request about WHO, and nothing more:
// the extra addresses (a list of strings, kept short) and whether an office
// copy was asked for (true and only true). An office ADDRESS in the request,
// under any name, is never read: the server finds the office's address in
// the business record itself. `asked` is false for an app older than v212,
// which sends neither, and is answered exactly as before.
export function readSendRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  const raw = Array.isArray(b.extraEmails) ? b.extraEmails : (typeof b.extraEmails === 'string' ? [b.extraEmails] : []);
  const extras = raw.filter((x) => typeof x === 'string').slice(0, 10).map((x) => x.slice(0, 600));
  const officeWanted = b.officeCopy === true;
  return { extras, officeWanted, asked: extras.some((x) => x.trim()) || officeWanted };
}

// Sends to each person in turn with sendOne(recipient) -> { id }, and says
// what happened to every address: [{ email, role, id }] or [{ email, role,
// error }]. The client's email goes first; if it fails, nobody else is sent
// one (an agent must not get a report the client never received), and each
// of them is listed as not sent. One failure after the client's is that
// address's alone: the others still go, and the answer says which did not.
export async function sendEach(recipients, sendOne) {
  const results = [];
  let stopped = '';
  for (const r of recipients || []) {
    if (stopped) { results.push({ email: r.email, role: r.role, error: stopped }); continue; }
    try {
      const out = await sendOne(r);
      results.push({ email: r.email, role: r.role, id: str(out && out.id) });
    } catch (e) {
      results.push({ email: r.email, role: r.role, error: str((e && e.message) || e) || 'Not sent.' });
      if (r.role === 'client') stopped = 'Not sent: the email to the client failed first.';
    }
  }
  const client = results.find((x) => x.role === 'client');
  return {
    results,
    clientId: (client && client.id) || '',
    clientError: (client && client.error) || '',
    partial: results.some((x) => x.error),
  };
}

// The office copy's first line, from what actually happened to everyone
// else (v212 review: it was written from the plan before anything was sent,
// so an agent whose email failed was listed as "sent to"). The office copy
// therefore goes last, after the others. Plain text: the caller escapes it.
export function officeLineFor(results, kind) {
  const others = (results || []).filter((r) => r && r.role !== 'office');
  const sent = others.filter((r) => r.id).map((r) => str(r.email));
  const failed = others.filter((r) => !r.id).map((r) => str(r.email));
  const what = kind === 'invoice' ? 'invoice' : kind === 'quote' ? 'quote' : 'report';
  let line = `This ${what} was sent to: ${sent.length ? sent.join(', ') : 'nobody'}.`;
  if (failed.length) line += ` NOT sent to: ${failed.join(', ')} (the email service would not take ${failed.length === 1 ? 'it' : 'them'}).`;
  return line;
}

// The one sentence to show for a plan that is not ok.
export function planWords(plan) {
  if (!plan) return '';
  if (plan.problems && plan.problems.length) return plan.problems[0].words;
  if (plan.refused && plan.refused.length) {
    const names = plan.refused.map((r) => (r.role === 'office' ? `${r.email} (the office copy)` : r.email));
    return `Nothing was sent: test mode is on (EMAIL_ALLOWED_ADDRESSES) and ${list(names)} ${names.length === 1 ? 'is' : 'are'} not on the test list.`;
  }
  return '';
}
