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
//           v212: after the send sheet (send-sheet.js), the panel lists every
//           address it would have gone to and the office copy.
// EXPOSES   window.DemoSend = { reportEmail, invoiceEmail, quoteEmail, bodyFor,
//           extraBodyFor, whoLines }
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
  // v246 (audit PROD-2): howToPay, the "How to pay" part, as the server
  // writes it (_shared/payment-details.js paymentHtml), or ''.
  function bodyFor(kind, { recipientName, label, invoiceWord, bizName, howToPay }) {
    const hi = `<p>Hi${recipientName ? ' ' + esc(recipientName) : ''},</p>`;
    if (kind === 'invoice') {
      return `${hi}<p>Please find attached your ${esc(invoiceWord.toLowerCase())} from ${esc(bizName)}.</p>${howToPay || ''}`
        + '<p>If you have any questions about this invoice, please get in touch.</p>'
        + `<p>Kind regards,<br>${esc(bizName)}</p>`;
    }
    return `${hi}<p>Please find attached your ${esc(String(label).toLowerCase())} from ${esc(bizName)}.</p>`
      + '<p>If you have any questions about this report, please get in touch.</p>'
      + `<p>Kind regards,<br>${esc(bizName)}</p>`;
  }

  // What an extra address (an agent, a property manager) is sent, as
  // send-report-email words it (v212): not greeted by the client's name, told
  // whose document it is.
  function extraBodyFor(kind, { label, where, invoiceWord, number, bizName, howToPay }) {
    if (kind === 'invoice') {
      return `<p>Hello,</p><p>${esc(bizName)} has sent you a copy of ${esc(String(invoiceWord).toLowerCase())} ${esc(number)}. It is attached.</p>${howToPay || ''}`
        + '<p>If you have any questions about this invoice, please get in touch.</p>'
        + `<p>Kind regards,<br>${esc(bizName)}</p>`;
    }
    return `<p>Hello,</p><p>${esc(bizName)} has sent you a copy of the ${esc(String(label).toLowerCase())}${where ? ' for ' + esc(where) : ''}. It is attached.</p>`
      + '<p>If you have any questions about this report, please get in touch.</p>'
      + `<p>Kind regards,<br>${esc(bizName)}</p>`;
  }

  async function frame() {
    const mod = await import('./supabase/functions/_shared/email-shell.js');
    return mod.emailShell;
  }

  // v212: everyone the send sheet named, and the office copy. `who` is what
  // the sheet resolved ({ to, extras, officeCopy, officeAddress }), or
  // nothing for a caller older than the sheet.
  function whoLines(who, fallbackTo, subject) {
    const w = who || {};
    const lines = [`To: ${w.to || fallbackTo || 'the client'}`];
    const extras = Array.isArray(w.extras) ? w.extras : [];
    if (extras.length) lines.push(`Also to: ${extras.join(', ')} (each gets their own email, greeted "Hello," and told whose it is)`);
    if (w.officeCopy) lines.push(`Office copy: ${w.officeAddress || 'the office'} (subject "Copy: ${subject}")`);
    return lines;
  }

  const sample = (html, title) => {
    const view = document.createElement('iframe');
    view.className = 'demo-send-frame';
    view.title = title;
    view.setAttribute('sandbox', '');
    view.srcdoc = `<!doctype html><meta charset="utf-8"><body style="margin:0;padding:10px;background:#f4f6f5">${html}</body>`;
    return view;
  };

  function showPanel({ subject, to, attachment, html, who, extraHtml }) {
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
    const count = 1 + ((who && Array.isArray(who.extras)) ? who.extras.length : 0) + (who && who.officeCopy ? 1 : 0);
    note.textContent = count > 1
      ? `Demo: nothing was sent. Signed in, this goes to ${count === 2 ? 'both' : `all ${count}`} addresses below, each with the PDF attached.`
      : 'Demo: nothing was sent. Signed in, this goes to the client\'s email with the PDF attached.';
    const meta = document.createElement('p');
    meta.className = 'business-hint demo-send-meta';
    meta.textContent = `${whoLines(who, to, subject).join('\n')}\nSubject: ${subject}\nAttached: ${attachment}`;
    const view = sample(html, 'The email the client would get');
    // v212: what an extra address gets, folded away under the client's.
    let others = null;
    if (extraHtml) {
      others = document.createElement('details');
      others.className = 'demo-send-others';
      const sum = document.createElement('summary');
      sum.textContent = 'What the other addresses get';
      others.append(sum, sample(extraHtml, 'The email an extra address would get'));
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.id = 'demo-send-close';
    close.className = 'btn btn-secondary full';
    close.textContent = 'Close';
    close.addEventListener('click', () => panel.remove());
    card.append(h, note, meta, view);
    if (others) card.append(others);
    card.append(close);
    panel.appendChild(card);
    document.body.appendChild(panel);
    return panel;
  }

  async function reportEmail({ job, title, address, serviceDate, who }) {
    const biz = business();
    const label = title || 'Termite Inspection Report';
    const emailShell = await frame();
    const html = emailShell({ business: biz, bodyHtml: bodyFor('report', { recipientName: job && job.name, label, bizName: biz.name }) });
    // v207: the subject and the PDF's name, as send-report-email makes them.
    const names = await import('./supabase/functions/_shared/report-email-names.js');
    const naming = { title: label, address: address || (job && job.address) || '', clientName: (job && job.name) || '', serviceDate: serviceDate || '' };
    const hasExtras = !!(who && Array.isArray(who.extras) && who.extras.length);
    return showPanel({
      subject: names.reportEmailSubject(naming),
      to: job && job.clientEmail,
      attachment: names.reportAttachmentName(naming),
      html,
      who,
      extraHtml: hasExtras ? emailShell({ business: biz, bodyHtml: extraBodyFor('report', { label, where: naming.address || naming.clientName, bizName: biz.name }) }) : '',
    });
  }

  async function invoiceEmail({ invoice, gstRegistered, who, taxInvoice }) {
    const biz = business();
    // v246 (audit PROD-2): a tax invoice only with GST and the ABN, and how
    // to pay from Settings, as the server words them. v246 review (R2-2):
    // the invoice screen says which it is (taxInvoice, the PDF's own rule:
    // a sent invoice keeps what it was sent as), so the email and its
    // attachment never disagree.
    const word = typeof taxInvoice === 'boolean' ? (taxInvoice ? 'Tax Invoice' : 'Invoice')
      : window.PaymentDetails ? window.PaymentDetails.invoiceWord(gstRegistered) : (gstRegistered === false ? 'Invoice' : 'Tax Invoice');
    const emailShell = await frame();
    const inv = invoice || {};
    let howToPay = '';
    try {
      const pd = await import('./supabase/functions/_shared/payment-details.js');
      const paid = !!(inv.paidAt || String(inv.xeroStatus || '').toUpperCase() === 'PAID');
      howToPay = paid ? '' : pd.paymentHtml(pd.paymentFrom((window.Org && window.Org.get) ? window.Org.get() : {}), inv.number || '');
    } catch (e) { howToPay = ''; }
    const html = emailShell({ business: biz, bodyHtml: bodyFor('invoice', { recipientName: inv.clientName, invoiceWord: word, bizName: biz.name, howToPay }) });
    const hasExtras = !!(who && Array.isArray(who.extras) && who.extras.length);
    return showPanel({
      subject: `${word}${inv.number ? ' ' + inv.number : ''} — ${biz.name}`,
      to: inv.clientEmail,
      attachment: `${String(inv.number || 'invoice').replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`,
      html,
      who,
      extraHtml: hasExtras ? emailShell({ business: biz, bodyHtml: extraBodyFor('invoice', { invoiceWord: word, number: inv.number || '', bizName: biz.name, howToPay }) }) : '',
    });
  }

  // v230: a stand-alone quote, as send-report-email words it (the words
  // come from the one shared file, _shared/quote-portal.js). Nothing is
  // sent and the quote is not marked sent.
  async function quoteEmail({ quote, validUntilText, link, who }) {
    const biz = business();
    const q = quote || {};
    const emailShell = await frame();
    const words = await import('./supabase/functions/_shared/quote-portal.js');
    const html = emailShell({ business: biz, bodyHtml: words.quoteEmailBody({ role: 'client', recipientName: q.clientName, bizName: biz.name, number: q.number || '', link: link || '', validUntilText }) });
    const hasExtras = !!(who && Array.isArray(who.extras) && who.extras.length);
    return showPanel({
      subject: words.quoteEmailSubject(q.number || '', biz.name),
      to: q.clientEmail,
      attachment: words.quoteAttachmentName(q.number || ''),
      html,
      who,
      extraHtml: hasExtras ? emailShell({ business: biz, bodyHtml: words.quoteEmailBody({ role: 'extra', bizName: biz.name, number: q.number || '', validUntilText, whose: q.propertyAddress || q.clientName }) }) : '',
    });
  }

  window.DemoSend = { reportEmail, invoiceEmail, quoteEmail, bodyFor, extraBodyFor, whoLines };
})();
