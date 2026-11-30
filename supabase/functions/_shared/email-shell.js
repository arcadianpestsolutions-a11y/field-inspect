// The frame around every email a business sends a client (v196).
//
// A bar in the business's brand colour with its name, the message, and a
// footer with its contact details. send-report-email and send-client-message
// both build their words and hand them here, so the two cannot drift apart
// and a business that picks a colour in Settings sees it on everything.
//
// No logo in the email body on purpose: the logo is kept as a data: URL, and
// Gmail (among others) strips data: images from mail, so it would show for
// some clients and leave a broken picture for the rest. The name on the
// colour bar is the brand here; the PDF attached carries the logo.
//
// Plain ES module, no imports beyond brand.js, shared with the test suite.

import { brandFrom } from './brand.js';

const clean = (v) => (v == null ? '' : String(v)).trim();
const esc = (s) => clean(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// business: what _shared/business.js builds (name, phone, email, address,
// abn, colour). bodyHtml: the message, already escaped by its builder.
// footerHtml: anything that goes under the contact line (an unsubscribe).
export function emailShell({ business, bodyHtml, footerHtml }) {
  const b = business || {};
  const brand = brandFrom(b.colour);
  const bits = [esc(b.name)];
  if (b.abn) bits.push(`ABN ${esc(b.abn)}`);
  if (b.address) bits.push(esc(b.address));
  if (b.phone) bits.push(esc(b.phone));
  if (b.email) bits.push(esc(b.email));
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.6;color:#10161a;max-width:600px;margin:0 auto">
    <div style="background:${brand.colour};color:${brand.ink};padding:14px 20px;font-weight:700;font-size:18px;border-radius:8px 8px 0 0">${esc(b.name)}</div>
    <div style="padding:18px 20px 6px;border:1px solid #e3e8e5;border-top:0;border-radius:0 0 8px 8px">
      ${bodyHtml || ''}
      <hr style="border:none;border-top:1px solid #d8dde0;margin:22px 0 12px">
      <p style="font-size:12px;color:#6b767e;line-height:1.5;margin:0 0 12px">${bits.join(' &middot; ')}</p>
      ${footerHtml || ''}
    </div>
  </div>`;
}
