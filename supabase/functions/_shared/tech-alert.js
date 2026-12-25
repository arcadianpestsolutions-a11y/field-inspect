// What a technician is sent when a job is given to them (v200).
//
// Tal: "there should be an email or a text sent to the phone of the assigned
// technician when a new job is added to his list."
//
// Shared between the notify-technician Edge Function (Deno) and the browser
// test suite, which is why it is a plain ES module whose only import is
// reminder-sms.js: the wording, the length of the text and who it may go to
// are covered by the suite.
//
// WHAT IT SAYS: the client or site, the suburb, and when, plus a link to open
// Scope. Not the client's phone, email or notes: the technician has those in
// the app, and a text message is not where a client's details should travel.
//
// THE TEXT STAYS IN THE 7-BIT ALPHABET (see reminder-sms.js): one curly
// apostrophe in a client's name would double what it costs to send.

import { smsSegments, normaliseAuMobile, MAX_SEGMENTS } from './reminder-sms.js';

const clean = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
const esc = (s) => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Anything outside GSM-7, in a name or an address, made plain.
export function gsm7(text) {
  return String(text == null ? '' : text)
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/[^\n\r !"#$%&'()*+,\-./0-9:;<=>?@A-Z_a-z£¥èéùìòÇØøÅåÆæßÉÄÖÑÜ§¿äöñüà]/g, '');
}

// "Tue 2 Dec, 9am" on the business's clock (v255; Sydney's when none), or '' for no time.
export function whenText(ms, timeZone) {
  if (!ms) return '';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '';
  // Built from parts: engines disagree on whether "Wed, 2 Dec" has a comma.
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-AU', {
    weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: timeZone || 'Australia/Sydney',
  }).formatToParts(d)) parts[p.type] = p.value;
  const mins = parts.minute && parts.minute !== '00' ? `:${parts.minute}` : '';
  const ampm = String(parts.dayPeriod || '').replace(/\./g, '').toLowerCase();
  return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}${mins}${ampm}`;
}

// The suburb out of "12 Argyle Street, Camden NSW 2570": the part after the
// first comma, without the state and postcode. The whole address if there is
// no comma, cut short.
export function suburbOf(address) {
  const a = clean(address);
  if (!a) return '';
  const parts = a.split(',').map((s) => s.trim()).filter(Boolean);
  const tail = parts.length > 1 ? parts[1] : parts[0];
  return tail.replace(/\s+(NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\b.*$/i, '').slice(0, 40);
}

const SERVICE = { pest_treatment: 'Pest treatment', termite: 'Termite inspection' };

// The app's address, only if it looks like one (the request supplies it, so
// it is checked: a link in a text to anywhere else would be a gift to a
// phisher).
export function safeAppUrl(url) {
  const u = clean(url);
  return /^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._~-]+)*\/?$/i.test(u) ? u : '';
}

// job: { name, address, scheduled_at, job_type }
export function composeTechAlert({ job, businessName, smsName, recipientName, assignedBy, appUrl, timeZone }) {
  const j = job || {};
  const who = clean(j.name) || 'a client';
  const suburb = suburbOf(j.address);
  const when = whenText(j.scheduled_at, timeZone);
  const service = SERVICE[j.job_type] || 'Job';
  const link = safeAppUrl(appUrl);
  const first = clean(recipientName).split(' ')[0];
  const by = clean(assignedBy);

  const subject = `New job for you: ${who}${when ? `, ${when}` : ''}`;
  const rows = [
    ['Client', who],
    ['Address', clean(j.address) || 'Not given'],
    ['When', when || 'Not booked yet. It is in your list to book.'],
    ['Type', service],
  ];
  const html = `<p>Hi${first ? ` ${esc(first)}` : ''},</p>
    <p>${by ? esc(by) : 'The office'} has given you a job in Scope.</p>
    <table style="border-collapse:collapse;margin:0 0 14px">${rows.map(([k, v]) => `<tr><td style="padding:4px 14px 4px 0;color:#6b767e">${esc(k)}</td><td style="padding:4px 0"><strong>${esc(v)}</strong></td></tr>`).join('')}</table>
    ${link ? `<p><a href="${esc(link)}">Open Scope</a> to see the job.</p>` : '<p>Open Scope to see the job.</p>'}`;

  // The text: the name, the suburb, the time. Shortened, never split past
  // two parts: the address goes first if it has to, then the name is cut.
  const head = gsm7(clean(smsName || businessName) || 'Scope');
  const build = (name, place) => gsm7(`${head}: new job for you - ${name}${place ? `, ${place}` : ''}, ${when || 'not booked yet'}. Open Scope to see it.${link ? ` ${link}` : ''}`);
  let sms = build(who, suburb);
  if (smsSegments(sms).segments > MAX_SEGMENTS) sms = build(who, '');
  if (smsSegments(sms).segments > MAX_SEGMENTS) sms = build(who.slice(0, 30), '');
  const metrics = smsSegments(sms);
  return { subject, html, sms, segments: metrics.segments, encoding: metrics.encoding };
}

// Where it may go: an Australian mobile, or nothing.
export function mobileFor(phone) {
  const n = normaliseAuMobile(phone);
  return n.ok ? n.e164 : '';
}
