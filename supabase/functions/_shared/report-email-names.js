// What a report email is called, and what its PDF is called (v207).
//
// Formitize comparison: every PDF went out named the same
// ("general-pest-treatment-report.pdf"), and the subject named only the
// client. A real-estate agent who gets twenty of these could not tell them
// apart. Now both carry the property and the service date:
//
//   Subject:  General Pest Treatment Report - Jo Citizen - 12 Example St Camden - 2 Dec 2026
//   PDF:      General Pest Treatment Report - 12 Example St Camden - 2026-12-02.pdf
//
// In the PDF name the client's name stands in when there is no address. The
// date in the file name is year first, so a folder of them sorts by date.
//
// Shared between the send-report-email Edge Function, the demo's sample email
// (demo-send.js) and the browser test suite. Pure: no network, no Deno, no DOM.

import { clean, shortAddress } from './sharepoint-names.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// '2026-12-02' only. Anything else (a hand-typed date, nothing) is left out
// rather than guessed at.
function isoDay(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value == null ? '' : value).trim());
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { iso: `${m[1]}-${m[2]}-${m[3]}`, words: `${day} ${MONTHS[month - 1]} ${m[1]}` };
}

// Where: the property's street and suburb, or failing that the client.
function whereOf({ address, clientName }) {
  return shortAddress(address) || clean(clientName, 60);
}

function titleOf(title) {
  return clean(title, 80) || 'Report';
}

// v207 review: the subject keeps the client's name (it used to be the
// title and the client), so Tal can still find a client's reports in his
// sent mail. The PDF name stays title, place and date.
export function reportEmailSubject({ title, address, clientName, serviceDate }) {
  const day = isoDay(serviceDate);
  const who = clean(clientName, 60);
  const where = shortAddress(address);
  return [titleOf(title), who, where && where.toLowerCase() !== who.toLowerCase() ? where : '', day ? day.words : '']
    .filter(Boolean).join(' - ');
}

export function reportAttachmentName({ title, address, clientName, serviceDate }) {
  const day = isoDay(serviceDate);
  const name = [titleOf(title), whereOf({ address, clientName }), day ? day.iso : '']
    .filter(Boolean).join(' - ');
  return `${clean(name, 150) || 'Report'}.pdf`;
}
