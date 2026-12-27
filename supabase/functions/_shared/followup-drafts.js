// ---------------------------------------------------------------------------
// followup-drafts.js - the rules for AI-written follow-up drafts (v231),
// shared by the app (followup-drafts.js at the top of the app, loaded with
// import()), the followup-drafts Edge Function and the test suite. Pure: no
// imports, no network, no platform calls.
//
// WHY       Tal, 15 Dec 2026, step 2 of his list: "AI follow-up drafts". His
//           to-do list, item 1.3: "AI-written follow-up drafts each night
//           (quiet quotes, due inspections, unpaid invoices), a person
//           approves every one".
//
// A PERSON SENDS EVERY ONE. Nothing here sends anything. The AI writes the
//           words; the app shows them, the person changes them if they like,
//           and their own Messages or email app opens with them filled in.
//
// WHAT THE AI IS TOLD (and all it is told). For each item, from fixed lists
//           and whole numbers only: what kind of follow-up it is, what kind
//           of visit (one of TOPICS, never a name typed by anyone), overdue
//           or coming up, how many days, how many months since the last
//           visit, whether there is a link to put in. Plus the tone. NO
//           names, addresses, phone numbers, emails, amounts, numbers of
//           quotes or invoices, notes, or any other text from Scope's
//           records. cleanRequest() rebuilds every item from those fields
//           alone, so nothing else can reach the AI even if the app sent it.
//
// WHAT COMES BACK. Text with placeholders ({first_name}, {address}, ...),
//           checked by validateDraft(): only the placeholders that item may
//           use; nothing that looks like a web address (any word.word such
//           as bit.ly or example.net, as well as http and www), an email, a
//           phone number however it is written (spaces, dots, dashes,
//           brackets), an amount ($, "dollars", a percentage), a discount or
//           free offer, a date or a day of the week, or a person named as
//           the technician; no markup; short enough. These catch what the AI
//           might make up: it is never given any of them (see above), and a
//           person reads every draft before it goes. They are a net, not a
//           promise: odd wording can still slip past, which is why a person
//           always reads it. Anything that fails is replaced by Scope's own
//           standard wording (fallbackDraft). The app fills the placeholders
//           on the device (fill), as plain text.
//
// THE OPT-OUT LINE (Spam Act). Drafts that ask a client to book again or to
//           leave a review are marketing: they end with Scope's own fixed
//           opt-out line (STOP_SMS, STOP_EMAIL), added by finish(), never
//           written by the AI. Overdue invoices and quote follow-ups are
//           about something the client already asked for: no opt-out line.
// ---------------------------------------------------------------------------

export const MAX_ITEMS = 25;
// The Edge Function asks the AI CHUNK items at a time, side by side: a
// whole batch in one answer took longer than the time allowed (v231 R1-1).
export const CHUNK = 5;
// What the AI may write for a text, before the placeholders are filled in.
// The filled text aims for under SMS_MAX.
export const SMS_AI_MAX = 240;
export const SMS_MAX = 300;
export const SUBJECT_MAX = 100;
export const BODY_MAX = 1200;

export const KINDS = ['due', 'service', 'quote', 'invoice', 'review'];
export const TOPICS = ['termite inspection', 'pest treatment', 'termite monitoring check', 'termite system check', 'reticulation refill', 'service'];
export const TONES = ['friendly', 'professional'];
const MARKETING = new Set(['due', 'service', 'review']);
export const isMarketing = (kind) => MARKETING.has(kind);

export const STOP_SMS = 'Reply STOP to opt out.';
export const STOP_EMAIL = 'If you would rather not get these messages, reply and let us know and we will stop.';

// The placeholders each kind of draft may use. Filled on the device.
const COMMON = ['first_name', 'business', 'sender', 'phone'];
export const PLACEHOLDERS = {
  due: COMMON.concat(['address', 'service', 'due_date']),
  service: COMMON.concat(['address', 'service', 'due_date']),
  quote: COMMON.concat(['address', 'quote_number', 'quote_total', 'link']),
  invoice: COMMON.concat(['address', 'invoice_number', 'amount', 'due_date', 'link']),
  review: COMMON.concat(['link']),
};

const int = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : null);

// ---------- What may be sent ----------
// One item, rebuilt from the allowed fields only. null when it is not one.
export function cleanItem(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = KINDS.includes(raw.kind) ? raw.kind : '';
  if (!kind) return null;
  const id = typeof raw.id === 'string' && /^i\d{1,3}$/.test(raw.id) ? raw.id : `i${(index || 0) + 1}`;
  const out = { id, kind };
  if (kind === 'due' || kind === 'service') {
    out.topic = TOPICS.includes(raw.topic) ? raw.topic : 'service';
    out.state = raw.state === 'overdue' ? 'overdue' : 'due_soon';
    const d = int(raw.days, 3650);
    if (d !== null) out.days = d;
    const m = int(raw.months_since_visit, 600);
    if (m !== null) out.months_since_visit = m;
  } else if (kind === 'quote') {
    out.state = raw.state === 'ended' ? 'ended' : 'no_answer';
    const d = int(raw.days_since_sent, 3650);
    if (d !== null) out.days_since_sent = d;
    out.has_link = raw.has_link === true;
  } else if (kind === 'invoice') {
    const d = int(raw.days_overdue, 3650);
    if (d !== null) out.days_overdue = d;
    out.has_link = raw.has_link === true;
  } else if (kind === 'review') {
    const d = int(raw.days_since_finished, 365);
    if (d !== null) out.days_since_finished = d;
    out.has_link = true;
  }
  return out;
}

// The whole request: { tone, items }, at most MAX_ITEMS, ids unique.
export function cleanRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  const tone = TONES.includes(b.tone) ? b.tone : 'friendly';
  const seen = new Set();
  const items = [];
  const list = Array.isArray(b.items) ? b.items.slice(0, MAX_ITEMS) : [];
  list.forEach((raw, i) => {
    const item = cleanItem(raw, i);
    if (!item || seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  });
  return { tone, items };
}

// ---------- The prompt ----------
const KIND_WORDS = {
  due: 'a customer whose next visit is due or coming up; ask if they would like to book a time',
  service: 'a reminder that a service the customer has is due again; ask if they would like to book',
  quote: 'a quote that was sent and has had no answer; a polite check-in, happy to answer questions',
  invoice: 'an invoice that is past its due date; a polite reminder to pay, and thanks if already paid',
  review: 'a customer whose job finished in the last fortnight; thank them and ask for a quick Google review',
};

export function buildPrompt(request) {
  const { tone, items } = cleanRequest(request);
  const allowed = KINDS.map((k) => `- ${k}: ${KIND_WORDS[k]}. Placeholders allowed: ${PLACEHOLDERS[k].map((p) => `{${p}}`).join(' ')}`).join('\n');
  const system = `You write short follow-up messages for a small Australian pest control business. A person at the business reads every message you write, changes it if they like, and sends it themselves. You never send anything.

For each item, write one text message (sms) and one email (subject and body).

Rules:
- Plain Australian English, short and clear, for customers of all ages. No jargon, no emojis, no exclamation marks in a row.
- Tone: ${tone === 'professional' ? 'professional: courteous and businesslike ("Hello {first_name},")' : 'friendly: warm and relaxed but still professional ("Hi {first_name},")'}.
- You do not know any names, addresses, prices, dates, numbers or links. Where a message needs one, write the placeholder exactly as listed for that kind, in curly brackets, and nothing else. Never invent a name, price, date, day of the week, phone number, web address, discount or offer.
- Money is only ever {amount} or {quote_total}. A quote number is {quote_number}, an invoice number is {invoice_number}. A link is only ever {link}, and only when the item says has_link is true (always for review).
- Aim for a text message of about ${Math.round(SMS_AI_MAX * 0.7)} characters, an email body of about 350 and a subject of about 50. A text message over ${SMS_AI_MAX} characters is thrown away.
- Do not write any "reply STOP", opt-out or unsubscribe line: the business adds its own.
- Do not mention AI, Scope, or that the message was drafted.
- Sign off with {sender} from {business}.
- No HTML, no markdown, no bullet points.

The kinds:
${allowed}

Answer with JSON only, no other text, in exactly this shape:
{"drafts":[{"id":"i1","sms":"...","subject":"...","body":"..."}]}
One entry for every item, using the item's id.`;
  const user = `Write the follow-up messages for these items:\n${JSON.stringify(items)}`;
  return { system, user, items, tone };
}

// ---------- What comes back ----------
// The model's text as an object, or null. A ```json fence is tolerated.
// An answer cut off part way (the AI ran out of room) still gives every
// draft in it that came back whole: { drafts: [...] } of those.
export function parseModelText(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const v = JSON.parse(s.slice(start, end + 1));
      if (v && typeof v === 'object') return v;
    } catch (e) { /* cut off or broken: the whole drafts below */ }
  }
  const whole = wholeDrafts(s);
  return whole.length ? { drafts: whole } : null;
}

// Each complete {...} object inside the "drafts" array, in order, read
// character by character (strings and escapes respected), so a draft cut
// off at the end is left out and the ones before it are kept.
function wholeDrafts(s) {
  const at = s.search(/"drafts"\s*:\s*\[/);
  if (at < 0) return [];
  const out = [];
  let i = s.indexOf('[', at) + 1;
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i])) i++;
    if (s[i] !== '{') break;
    let depth = 0;
    let inString = false;
    let j = i;
    for (; j < s.length; j++) {
      const c = s[j];
      if (inString) {
        if (c === '\\') j++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) break;
    }
    if (j >= s.length) break; // cut off inside this one
    try {
      const v = JSON.parse(s.slice(i, j + 1));
      if (v && typeof v === 'object') out.push(v);
    } catch (e) { /* not one: skipped */ }
    i = j + 1;
  }
  return out;
}

// Any opt-out sentence the AI wrote anyway is taken out: Scope adds its own.
function dropOptOut(text) {
  return text.replace(/[^.!?\n]*\b(reply\s+stop|text\s+stop|opt[\s-]?out|unsubscribe)\b[^.!?\n]*[.!?]?/gi, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ').trim();
}

// What the AI might make up (v231 review R1-2). A web address is any
// word.word with a lower-case ending (bit.ly, example.net, pestsafe.org.nz),
// so "Thanks.See you" is not one; plus http, www and "dot com".
const LINK = /https?:|www\.|\bdot\s+(?:com|net|org|au)\b/i;
const LINK_CASED = /\b[A-Za-z0-9][A-Za-z0-9-]*\.[a-z]{2,24}\b/;
// A phone number however it is written: six or more digits joined by
// spaces, dots, dashes or brackets ("0412.345.678", "(02) 4655 1234",
// "13 12 34").
function phoneLike(text) {
  const runs = String(text).match(/[\d(][\d .\-()]{4,}\d/g) || [];
  return runs.some((r) => (r.match(/\d/g) || []).length >= 6);
}
// Money in words or figures, and percentages.
const AMOUNT = /\$\s?\d|\b\d[\d,.]*\s*(?:dollars?|bucks|cents?|aud)\b|\d\s*%|\bper\s?cent\b/i;
// An offer nobody made.
const OFFER = /\b(?:discount(?:ed)?|special offer|% off|half price|on sale|free (?:of charge|inspection|treatment|check|quote|service|visit|call-?out))\b/i;
// A date or a day: month names, weekdays, "3rd", "3/1". ("May" is left
// out: "you may" is ordinary English.)
const DATE = /\b(?:January|February|March|April|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|tomorrow|next week)\b|\b\d{1,2}(?:st|nd|rd|th)\b|\b\d{1,2}\/\d{1,2}\b/i;
// A person named as who will come or who is writing ("Our technician
// Bruce", "this is Sam", "ring Sam"): the AI knows no names, only {sender}.
const STAFF = /\b(?:[Tt]echnician|[Tt]ech|[Ii]nspector|[Mm]anager|[Mm]y name is|[Tt]his is|I'm|I am|[Rr]ing|[Cc]all|[Aa]sk for)\s+[A-Z][a-z]+\b/;

// Why a piece of text cannot be used, or ''.
function problemWith(text, kind, max, min) {
  if (typeof text !== 'string') return 'not text';
  if (text.length < (min || 1) || text.length > max) return 'length';
  if (/[<>]/.test(text)) return 'markup';
  if (/```|\*\*|^#/m.test(text)) return 'markdown';
  if (LINK.test(text) || LINK_CASED.test(text)) return 'a link';
  if (/@/.test(text)) return 'an email';
  if (phoneLike(text)) return 'a phone number';
  if (AMOUNT.test(text)) return 'an amount';
  if (OFFER.test(text)) return 'an offer';
  if (DATE.test(text)) return 'a date';
  if (STAFF.test(text)) return 'a name';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return 'control characters';
  const allowed = PLACEHOLDERS[kind] || [];
  const braces = text.replace(/\{([a-z_]+)\}/g, (m, name) => (allowed.includes(name) ? '' : '\u0001'));
  if (/[{}\u0001]/.test(braces)) return 'a placeholder it may not use';
  return '';
}

// One draft from the AI, checked: { sms, subject, body } or null.
export function validateDraft(d, item) {
  if (!d || typeof d !== 'object' || !item) return null;
  const sms = typeof d.sms === 'string' ? dropOptOut(d.sms) : null;
  const subject = typeof d.subject === 'string' ? d.subject.trim() : null;
  const body = typeof d.body === 'string' ? dropOptOut(d.body) : null;
  if (sms === null || subject === null || body === null) return null;
  if (problemWith(sms, item.kind, SMS_AI_MAX, 20)) return null;
  if (problemWith(subject, item.kind, SUBJECT_MAX, 3) || /\n/.test(subject)) return null;
  if (problemWith(body, item.kind, BODY_MAX, 20)) return null;
  // A link only where there is one; a review request is nothing without it.
  if (!item.has_link && /\{link\}/.test(sms + body)) return null;
  if (item.kind === 'review' && (!/\{link\}/.test(sms) || !/\{link\}/.test(body))) return null;
  return { sms, subject, body };
}

// The model's answer, checked item by item: { id: draft } for the good ones.
export function validateOutput(parsed, items) {
  const out = {};
  const list = parsed && Array.isArray(parsed.drafts) ? parsed.drafts : [];
  const byId = new Map((items || []).map((i) => [i.id, i]));
  for (const d of list) {
    if (!d || typeof d.id !== 'string' || !byId.has(d.id) || out[d.id]) continue;
    const ok = validateDraft(d, byId.get(d.id));
    if (ok) out[d.id] = ok;
  }
  return out;
}

// ---------- Scope's own wording ----------
// Used whenever the AI is not asked, fails, is slow, or writes something that
// fails the checks. The same words the follow-up lists have always used
// (followups-ui.js, service-reminders.js, quick-texts.js, quotes-ui.js), with
// placeholders.
const SERVICE_MIDDLE = {
  'reticulation refill': 'The termite reticulation system at {address} will need its next refill in the coming months.',
  'termite inspection': 'It\'s nearly time for the next termite inspection at {address}.',
  'termite monitoring check': 'The termite monitoring stations at {address} are due for their next check soon.',
  'termite system check': 'The termite system at {address} is due for its next check soon.',
};
export function fallbackDraft(item, tone) {
  const hi = tone === 'professional' ? 'Hello {first_name}' : 'Hi {first_name}';
  const bye = tone === 'professional' ? 'Kind regards,\n{sender}\n{business}' : 'Thanks,\n{sender}\n{business}';
  const k = item && item.kind;
  if (k === 'due') {
    const when = item.state === 'overdue' ? 'is now due' : 'is coming up';
    const ask = 'Would you like us to book a time? Just reply here or call {phone}.';
    return {
      sms: `${hi}, it's {business}. Your {service} at {address} ${when}. ${ask}`,
      subject: 'Time to book your {service}',
      body: `${hi},\n\nYour {service} at {address} ${when}. Would you like us to book a time? Just reply to this email or call {phone}.\n\n${bye}`,
    };
  }
  if (k === 'service') {
    const middle = SERVICE_MIDDLE[item.topic] || 'Your {service} at {address} is due again soon.';
    return {
      sms: `${hi}, it's {business}. ${middle} Call {phone} to book a time.`,
      subject: '{service}: time to book again',
      body: `${hi},\n\n${middle} Reply to this email or call {phone} to book a time.\n\n${bye}`,
    };
  }
  if (k === 'quote') {
    const ended = item.state === 'ended';
    const link = item.has_link ? ' You can see it here: {link}' : '';
    return {
      sms: ended
        ? `${hi}, it's {business}. Our quote {quote_number} has now ended. If you'd still like the work done, just reply and we'll send a fresh one.`
        : `${hi}, just checking you got our quote {quote_number}. Happy to answer any questions. {sender}, {business}`,
      subject: ended ? 'Your quote {quote_number}' : 'Checking in about quote {quote_number}',
      body: ended
        ? `${hi},\n\nOur quote {quote_number} for {quote_total} has now ended. If you'd still like the work done, just reply and we'll send you a fresh one.\n\n${bye}`
        : `${hi},\n\nJust checking you got our quote {quote_number} for {quote_total}.${link} Happy to answer any questions, or to book it in when you're ready.\n\n${bye}`,
    };
  }
  if (k === 'invoice') {
    const link = item.has_link ? ' You can pay online here: {link}' : '';
    return {
      sms: `${hi}, a reminder from {business} that invoice {invoice_number} for {amount} was due on {due_date}. If you've already paid, thank you.${item.has_link ? ' Pay online: {link}' : ''}`,
      subject: 'Invoice {invoice_number}: payment reminder',
      body: `${hi},\n\nThis is a reminder that invoice {invoice_number} for {amount} was due on {due_date}.${link} If you've already paid, thank you, and please ignore this.\n\nIf you have any questions, just reply or call {phone}.\n\n${bye}`,
    };
  }
  if (k === 'review') {
    return {
      sms: `${hi}, it's {sender} from {business}. Thanks for having us out. If you were happy with the job, would you mind leaving us a quick Google review? {link} Thank you!`,
      subject: 'A quick favour from {business}',
      body: `${hi},\n\nThanks for having us out. If you were happy with the job, would you mind leaving us a quick Google review? It only takes a minute:\n{link}\n\n${bye}`,
    };
  }
  return null;
}

// The demo's drafts: what an AI draft looks like, written by hand, so the
// demo never calls anything.
export function demoDraft(item, tone) {
  const hi = tone === 'professional' ? 'Hello {first_name}' : 'Hi {first_name}';
  const k = item && item.kind;
  const sign = '\n\n{sender}\n{business}';
  if (k === 'due' || k === 'service') {
    return {
      sms: `${hi}, {sender} from {business} here. Your {service} at {address} ${item.state === 'overdue' ? 'is due now' : 'is coming up soon'}. Want me to find you a time? Just reply to this text.`,
      subject: 'Your {service} is due',
      body: `${hi},\n\nA quick note to say your {service} at {address} ${item.state === 'overdue' ? 'is now due' : 'is coming up soon'}. If you reply with a day or two that suit you, we'll get you booked in.${sign}`,
    };
  }
  if (k === 'quote') {
    return {
      sms: `${hi}, {sender} from {business}. Did our quote {quote_number} come through all right? Happy to talk it over or book it in whenever suits.`,
      subject: 'Your quote {quote_number}',
      body: `${hi},\n\nI wanted to check our quote {quote_number} for {quote_total} reached you.${item.has_link ? ' Here it is again: {link}' : ''} If you have any questions, or you'd like to go ahead, just reply.${sign}`,
    };
  }
  if (k === 'invoice') {
    return {
      sms: `${hi}, {sender} from {business}. Just a friendly reminder that invoice {invoice_number} for {amount} is now overdue. If it's already paid, thank you and please ignore this.`,
      subject: 'Reminder: invoice {invoice_number}',
      body: `${hi},\n\nJust a friendly reminder that invoice {invoice_number} for {amount} was due on {due_date}.${item.has_link ? ' You can pay online here: {link}' : ''} If you've already paid, thank you, and please ignore this.${sign}`,
    };
  }
  if (k === 'review') {
    return {
      sms: `${hi}, {sender} from {business}. Thanks again for having us. If you have a minute, a Google review would mean a lot to us: {link}`,
      subject: 'Thanks from {business}',
      body: `${hi},\n\nThanks again for having us out. If you were happy with how it went, a quick Google review would really help a small local business like ours:\n{link}${sign}`,
    };
  }
  return null;
}

// ---------- On the device ----------
// Placeholders filled with the values given, as plain text. A placeholder
// with no value takes its words with it ("at {address}" goes, "or call
// {phone}" goes); {first_name} with none reads "there". Anything else in
// curly brackets is taken out.
export function fill(text, values) {
  const v = values || {};
  const has = (k) => typeof v[k] === 'string' && v[k].trim() !== '';
  let s = String(text || '');
  if (!has('phone')) s = s.replace(/\b(?:Call|Ring) \{phone\} to /g, 'Reply to this message to ');
  if (!has('phone')) s = s.replace(/\s*(?:,\s*)?(?:or\s+)?(?:call|ring|phone)\s+(?:us\s+)?(?:on\s+)?\{phone\}/gi, '');
  if (!has('address')) s = s.replace(/\s+(?:at|for)\s+\{address\}/gi, '');
  if (!has('link')) s = s.replace(/\s*(?:You can (?:see it|pay online) here:|Pay online:|Here it is again:)?\s*\{link\}/gi, '');
  if (!has('due_date')) s = s.replace(/\s+(?:was due|is due|due)\s+on\s+\{due_date\}/gi, ' is overdue');
  if (!has('quote_total')) s = s.replace(/\s+for\s+\{quote_total\}/gi, '');
  if (!has('amount')) s = s.replace(/\s+for\s+\{amount\}/gi, '');
  s = s.replace(/\{([a-z_]+)\}/g, (m, name) => {
    if (has(name)) return String(v[name]).trim();
    if (name === 'first_name') return 'there';
    if (name === 'business') return 'us';
    return '';
  });
  return s.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.!?])/g, '$1').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// The words as the person first sees them: filled in, the business's own
// sign-off line at the end of the email (a text already says who it is
// from), and the opt-out line where the law asks for one.
export function finish(draft, kind, values, signOff) {
  const d = draft || {};
  const extra = String(signOff || '').trim().slice(0, 120);
  const stop = isMarketing(kind);
  let sms = fill(d.sms, values);
  let body = fill(d.body, values);
  if (extra) body = `${body}\n\n${extra}`;
  // A subject that starts with a filled-in service name starts with a
  // capital all the same ("Reticulation system refill: time to book again").
  const flat = fill(d.subject, values).replace(/\s+/g, ' ').slice(0, SUBJECT_MAX);
  const subject = flat.charAt(0).toUpperCase() + flat.slice(1);
  if (stop) {
    sms = `${sms} ${STOP_SMS}`;
    body = `${body}\n\n${STOP_EMAIL}`;
  }
  return { sms, subject, body };
}
