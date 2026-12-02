// ---------------------------------------------------------------------------
// demo-send.js - what "Send" shows in the demo (v198).
//
// PURPOSE   The demo has no account and sends nothing, so Send Report and
//           Email invoice used to stop at "Email sending is not set up": a
//           business trying Scope never saw the one thing a client receives.
//           In the demo they now open the email the client would get, drawn
//           by the same frame the real emails use (supabase/functions/
//           _shared/email-shell.js) in the business's own colour, with the
//           same words as send-report-email. Nothing is sent.
// EXPOSES   window.DemoSend = { reportEmail, invoiceEmail, bodyFor }
// DEPENDS   Org (who is sending), the shared email frame (imported).
// TESTS     tests/run-tests.js - "Demo send" test.
//
// The words in bodyFor() are the ones send-report-email writes. Change one,
// change both: a suite test reads the function's source for them.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function business() {
    const o = (window.Org && window.Org.get) ? window.Org.get() : {};
    return {
      name: (window.Org && window.Org.businessName && window.Org.businessName()) || o.name || 'Your business',
      abn: o.abn || '', phone: o.phone || '', email: o.email || '', address: o.address || '',
      colour: o.brandColour || '',
    };
  }

  // The message, as send-report-email words it.
  function bodyFor(kind, { recipientName, label, invoiceWord, bizName }) {
    const hi = `<p>Hi${recipientName ? ' ' + esc(recipientName) : ''},</p>`;
    if (kind === 'invoice') {
      return `${hi}<p>Please find attached your ${esc(invoiceWord.toLowerCase())} from ${esc(bizName)}.</p>`
        + '<p>If you have any questions about this invoice, please get in touch.</p>'
        + `<p>Kind regards,<br>${esc(bizName)}</p>`;
    }
    return `${hi}<p>Please find attached your ${esc(String(label).toLowerCase())} from ${esc(bizName)}.</p>`
      + '<p>If you have any questions about this report, please get in touch.</p>'
      + `<p>Kind regards,<br>${esc(bizName)}</p>`;
  }

  async function frame() {
    const mod = await import('./supabase/functions/_shared/email-shell.js');
    return mod.emailShell;
  }

  function showPanel({ subject, to, attachment, html }) {
    const old = document.getElementById('demo-send-panel');
    if (old) old.remove();
    const panel = document.createElement('section');
    panel.id = 'demo-send-panel';
    panel.className = 'modal';
    const card = document.createElement('div');
    card.className = 'business-card demo-send-card';
    const h = document.createElement('h2');
    h.textContent = 'What the client would get';
    const note = document.createElement('p');
    note.className = 'job-readonly-notice';
    note.textContent = 'Demo: nothing was sent. Signed in, this goes to the client\'s email with the PDF attached.';
    const meta = document.createElement('p');
    meta.className = 'business-hint demo-send-meta';
    meta.textContent = `To: ${to || 'the client'}\nSubject: ${subject}\nAttached: ${attachment}`;
    const view = document.createElement('iframe');
    view.className = 'demo-send-frame';
    view.title = 'The email the client would get';
    view.setAttribute('sandbox', '');
    view.srcdoc = `<!doctype html><meta charset="utf-8"><body style="margin:0;padding:10px;background:#f4f6f5">${html}</body>`;
    const close = document.createElement('button');
    close.type = 'button';
    close.id = 'demo-send-close';
    close.className = 'btn btn-secondary full';
    close.textContent = 'Close';
    close.addEventListener('click', () => panel.remove());
    card.append(h, note, meta, view, close);
    panel.appendChild(card);
    document.body.appendChild(panel);
    return panel;
  }

  async function reportEmail({ job, title, address, serviceDate }) {
    const biz = business();
    const label = title || 'Termite Inspection Report';
    const emailShell = await frame();
    const html = emailShell({ business: biz, bodyHtml: bodyFor('report', { recipientName: job && job.name, label, bizName: biz.name }) });
    // v207: the subject and the PDF's name, as send-report-email makes them.
    const names = await import('./supabase/functions/_shared/report-email-names.js');
    const naming = { title: label, address: address || (job && job.address) || '', clientName: (job && job.name) || '', serviceDate: serviceDate || '' };
    return showPanel({
      subject: names.reportEmailSubject(naming),
      to: job && job.clientEmail,
      attachment: names.reportAttachmentName(naming),
      html,
    });
  }

  async function invoiceEmail({ invoice, gstRegistered }) {
    const biz = business();
    const word = gstRegistered === false ? 'Invoice' : 'Tax Invoice';
    const emailShell = await frame();
    const inv = invoice || {};
    const html = emailShell({ business: biz, bodyHtml: bodyFor('invoice', { recipientName: inv.clientName, invoiceWord: word, bizName: biz.name }) });
    return showPanel({
      subject: `${word}${inv.number ? ' ' + inv.number : ''} — ${biz.name}`,
      to: inv.clientEmail,
      attachment: `${String(inv.number || 'invoice').replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`,
      html,
    });
  }

  window.DemoSend = { reportEmail, invoiceEmail, bodyFor };
})();
