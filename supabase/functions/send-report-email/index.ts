// Emails a finalized inspection report (as a PDF attachment) to a client,
// via Resend. API key stays server-side as an Edge Function secret, same
// as analyze-inspection's Anthropic/OpenAI keys — never in client code.
//
// Required secrets (supabase secrets set ...):
//   RESEND_API_KEY       — from resend.com dashboard
//   RESEND_FROM_ADDRESS  — e.g. "Scope <reports@example.com.au>". v246 (audit PROD-1): only the
//     address is used. The name in front is the sending business's own
//     (business.js fromLine), and replies go to that business's email.
//     Must be on a domain verified with Resend (Domains -> Add Domain, add
//     the DNS records they give you). Resend's default onboarding@resend.dev
//     sender only delivers to the account owner's own email, not real
//     clients — so this step is required before real sends will work, not
//     optional polish.
//
// Every request must carry a valid signed-in user's auth token (checked
// below), same gating as analyze-inspection — this costs real money and
// sends real email per call.
//
// v212 (Formitize comparison: "Email Report To ... also to any extra
// address"): besides the client, up to three more addresses (extraEmails)
// and an office copy (officeCopy: true, to the address in the business's own
// record). Each person gets their own email; the answer lists every address
// with its Resend id or what went wrong (results). A request from an app
// older than v212 carries neither and is answered as it always was, with
// `results` beside the id (which that app does not read). Deploy this BEFORE
// the v212 app: the v211 app keeps working against it unchanged.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { BUSINESS_UNREAD, NO_BUSINESS_EMAIL, escapeHtml, fromLine, loadBusiness, orgIdForUser } from '../_shared/business.js';
// The frame every client email shares (v196): the business's colour bar,
// its name, its contact details.
import { emailShell } from '../_shared/email-shell.js';
// Test mode (v124): only the addresses on the test list. v246 (audit PROD-1):
// each business's own (Settings > Business details); while that is off, the
// old secret EMAIL_ALLOWED_ADDRESSES still applies, as before.
import { emailAllowed, testListsFor } from '../_shared/allow-list.js';
// v246 (audit SEC-8): every send is counted and recorded first, inside the
// daily limits (migration 085 send_log / take_send).
import { sendDone, takeSend } from '../_shared/send-log.js';
// Signed in is not enough (v166): only a business's own people send a client
// their report. A subcontractor hands theirs to the host to review and send.
import { ACCESS_REFUSAL, callerAccess, mayUse } from '../_shared/access.js';
// The subject and the PDF's name carry the property and the service date
// (v207), so twenty of them in an agent's inbox can be told apart.
import { reportAttachmentName, reportEmailSubject } from '../_shared/report-email-names.js';
// v230: a stand-alone quote (migration 075). Its words, its subject and the
// link the client answers it from. Never "Tax invoice": a quote is not one.
import { quoteAttachmentName, quoteEmailBody, quoteEmailSubject, quoteLink } from '../_shared/quote-portal.js';
// v209 part B: an invoice copied into Square gets a "Pay online" button. The
// link is read from the invoice row with the caller's own login (never taken
// from the request), refreshed from Square when the token is set, and only
// ever a Square https address.
import { brandFrom } from '../_shared/brand.js';
import { payButtonHtml, refreshLink, safePayUrl, squareApi } from '../_shared/square-invoice.js';
// v212: one Send to the client, up to three more addresses and the office.
// The rules for that list (split, one of each, checked, at most three, test
// mode) are shared with the app's send sheet and the browser test suite.
import { officeAddressFrom, officeLineFor, planRecipients, planWords, readSendRequest, sendEach } from '../_shared/send-recipients.js';
// v246 (audit PROD-2): "Tax Invoice" only with GST and a real ABN, and how
// to pay (the business's own details, Settings > Business details) in every
// invoice email that is not for a paid invoice. Never logged.
import { invoiceWord as invoiceWordFor, loadPayment, paymentHtml } from '../_shared/payment-details.js';
const TEST_ENV = { EMAIL_ALLOWED_ADDRESSES: Deno.env.get('EMAIL_ALLOWED_ADDRESSES') || '' };

// Who the email is signed as comes from the signed-in user's own business
// record, not from a name typed into this file. These secrets are only a
// fallback for a field the record leaves blank, and (v246) only for the
// earliest business on the project — see _shared/business.js.
const BUSINESS_ENV = {
  BUSINESS_NAME: Deno.env.get('BUSINESS_NAME') || '',
  BUSINESS_REPLY_TO: Deno.env.get('BUSINESS_REPLY_TO') || '',
};
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') || '';
const RESEND_FROM_ADDRESS = Deno.env.get('RESEND_FROM_ADDRESS') || '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
const SQUARE_ACCESS_TOKEN = (Deno.env.get('SQUARE_ACCESS_TOKEN') || '').trim();
const SQUARE_ENVIRONMENT = (Deno.env.get('SQUARE_ENVIRONMENT') || '').trim().toLowerCase() === 'sandbox' ? 'sandbox' : 'production';
const PAYABLE = new Set(['UNPAID', 'SCHEDULED', 'PARTIALLY_PAID']);
// The one business whose Square account SQUARE_ACCESS_TOKEN is (v209 review).
// No button for any other business's invoice, and none until it is set.
const SQUARE_ORG_ID = (Deno.env.get('SQUARE_ORG_ID') || '').trim();

// The "Pay online" button for an invoice email, or ''. extras.invoiceId is
// only which invoice: everything else comes from its row, read as the caller
// (so only an invoice they may see), and from Square. Anything that goes
// wrong costs the button, never the email.
// deno-lint-ignore no-explicit-any
// v234: `carried`, when given, is told which invoice the button was for, so
// the send can stamp pay_link_sent_at once the email has gone (the client
// page shows a pay link only to a client who was sent one).
async function payOnlineHtml(userClient: any, admin: any, extras: unknown, colour: string, carried?: { id: string; orgId: string }): Promise<string> {
  const id = extras && typeof extras === 'object' ? String((extras as Record<string, unknown>).invoiceId || '') : '';
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return '';
  try {
    // paid_method, line_items, gst_registered and square_error too: refreshLink
    // may find the copy PAID and record it, and eventChange needs them to keep
    // the "paid twice" / "a different amount" warnings rather than mark it paid
    // in full and clear them (v209 final check).
    const { data: row, error } = await userClient.from('invoices')
      .select('id, org_id, status, paid_at, paid_method, line_items, gst_registered, square_invoice_id, square_status, square_version, square_public_url, square_error')
      .eq('id', id).maybeSingle();
    if (error || !row || !row.square_invoice_id || row.paid_at) return '';
    if (!SQUARE_ORG_ID || row.org_id !== SQUARE_ORG_ID) return '';
    let url = PAYABLE.has(String(row.square_status || '').toUpperCase()) ? safePayUrl(row.square_public_url) : '';
    if (SQUARE_ACCESS_TOKEN) {
      const fresh = await refreshLink({
        env: { token: SQUARE_ACCESS_TOKEN },
        invoice: row,
        square: squareApi({ token: SQUARE_ACCESS_TOKEN, environment: SQUARE_ENVIRONMENT, fetchFn: fetch }),
        store: {
          save: async (patch: Record<string, unknown>) => {
            if (admin) await admin.from('invoices').update(patch).eq('id', row.id).eq('org_id', row.org_id);
          },
        },
        nowMs: Date.now(),
      });
      if (fresh.status === 200) url = fresh.body.payable ? safePayUrl(fresh.body.url) : '';
    }
    const html = url ? payButtonHtml(url, brandFrom(colour)) : '';
    if (html && carried) { carried.id = String(row.id); carried.orgId = String(row.org_id || ''); }
    return html;
  } catch (_e) {
    return '';
  }
}

// v234 review (SEC-2): which invoice an invoice email is, from the app
// (body.invoiceId; an app before this sent it only inside extras, for the
// Square button). Only its id: everything else is read from its row.
function invoiceIdOf(body: Record<string, unknown>): string {
  const extras = body && typeof body.extras === 'object' && body.extras ? body.extras as Record<string, unknown> : {};
  const id = String((body && body.invoiceId) || extras.invoiceId || '');
  return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : '';
}

// A non-null assertion checks nothing at runtime — it only quiets the
// compiler. Reading these as "string or empty" and naming what is missing
// turns an unset secret from a null dereference deep inside the send into a
// sentence saying which secret to set. RESEND_API_KEY and RESEND_FROM_ADDRESS
// were both unset on this project for months, and this function reported it
// as an opaque failure every time.
function missingSecrets(): string[] {
  return Object.entries({ RESEND_API_KEY, RESEND_FROM_ADDRESS, SUPABASE_URL, SUPABASE_ANON_KEY })
    .filter(([, v]) => !v).map(([k]) => k);
}
// What the person sending is told (v246, audit PROD-15): no setting names.
const EMAIL_NOT_SET_UP = 'Email is not set up on Scope\'s server yet, so nothing was sent. Try again later, or tell Scope support in Help > Report a problem.';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// One email to Resend. Too many at once (429): waits what Resend asks (at
// most 2 seconds) and tries once more, with the same Idempotency-Key so a
// request Resend did take is never sent twice.
// deno-lint-ignore no-explicit-any
async function resendSend(payload: Record<string, unknown>): Promise<any> {
  const key = crypto.randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify(payload),
    });
    if (res.status === 429 && attempt === 0) {
      const seconds = Number(res.headers.get('retry-after')) || 1;
      await new Promise((r) => setTimeout(r, Math.min(2000, Math.max(300, seconds * 1000))));
      continue;
    }
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Resend API error (${res.status}): ${errText}`);
    }
    return await res.json();
  }
  throw new Error('Resend API error (429): too many emails at once. Try again in a minute.');
}

// The office's address, from the caller's own business record (v212): the
// one set in Settings > Business details, or failing that the business's
// email. Never anything the app sent. A database without migration 060 has
// no office_copy_email column: the business's email stands in.
// v212 review: ONLY that row, read by the caller's own business id. It used
// to fall back to the BUSINESS_REPLY_TO secret (through loadBusiness) when
// the row had no email or could not be read, which with more than one
// business on the project would send one business's client report to
// another's mailbox. No row, or no address in it: '' ("No office address is
// set", and nothing goes to the office).
// deno-lint-ignore no-explicit-any
async function officeAddress(admin: any, userClient: any, orgId: string): Promise<string> {
  if (!orgId) return '';
  const read = (cols: string) => (admin || userClient).from('organisations').select(cols).eq('id', orgId).maybeSingle();
  try {
    let { data, error } = await read('office_copy_email, email');
    if (error) ({ data, error } = await read('email'));
    if (error || !data) return '';
    return officeAddressFrom(data, data.email);
  } catch (_e) {
    return '';
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  // v246 (audit PROD-15): which setting is missing goes to the function's
  // own log for whoever runs Scope; the person sending reads plain words.
  const missing = missingSecrets();
  if (missing.length) {
    console.error(`[send-report-email] not set up: ${missing.join(', ')} not set`);
    return json({ error: EMAIL_NOT_SET_UP }, 500);
  }

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const supabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authError } = await supabaseClient.auth.getUser();
    if (authError || !user) return json({ error: 'Not authenticated' }, 401);
    const access = await callerAccess(supabaseClient);
    if (!access) return json({ error: ACCESS_REFUSAL.unknown }, 503);
    if (!mayUse(access, 'business')) return json({ error: ACCESS_REFUSAL.business }, 403);

    // Not part of the required-secrets check on purpose: without the service
    // key this degrades to a neutral sign-off rather than refusing to send a
    // client their report over a missing business name.
    const admin = SERVICE_ROLE_KEY
      ? createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
      : null;
    const orgId = await orgIdForUser(admin, user.id);
    const biz = await loadBusiness(admin, orgId, BUSINESS_ENV);
    const bizHtml = escapeHtml(biz.name);
    // v246 (audit PROD-1): sent as this business and no other. Its own name
    // on the From line, its own email to reply to (none: nothing is sent),
    // its own test mode. A business that could not be read is not sent for.
    if (!biz.readOk) return json({ error: BUSINESS_UNREAD }, 503);
    if (!biz.replyTo) return json({ error: NO_BUSINESS_EMAIL }, 400);
    const from = fromLine(biz, RESEND_FROM_ADDRESS);
    if (!from) {
      console.error('[send-report-email] not set up: RESEND_FROM_ADDRESS is not an email address');
      return json({ error: EMAIL_NOT_SET_UP }, 500);
    }
    const testLists = testListsFor(biz, TEST_ENV);

    const body = await req.json();
    const { recipientEmail, recipientName, jobName, jobType, documentKind, documentTitle, taxInvoice, propertyAddress, serviceDate, pdfBase64 } = body;

    if (!recipientEmail || !EMAIL_PATTERN.test(recipientEmail)) {
      return json({ error: 'A valid recipientEmail is required' }, 400);
    }
    if (!emailAllowed(recipientEmail, testLists.email)) {
      return json({ error: 'Not sent: test mode is on and that address is not on the test list.' }, 403);
    }
    if (!pdfBase64) return json({ error: 'pdfBase64 is required' }, 400);

    // v212: who else gets it. Up to three more addresses typed in the app (an
    // agent, a property manager) and, when asked for, a copy to the office at
    // the address in the business's OWN record (officeAddress below), never
    // one the app sends. Every address is checked, and in test mode every one
    // must be on the list, before anything is sent: one refused address and
    // nobody gets it. An app older than v212 asks for neither and gets exactly
    // what it always got (one email, to the client).
    const wanted = readSendRequest(body);
    const office = wanted.officeWanted ? await officeAddress(admin, supabaseClient, access.orgId || orgId || '') : '';
    const plan = planRecipients({
      client: recipientEmail,
      extras: wanted.extras,
      office,
      officeWanted: wanted.officeWanted,
      allowList: testLists.email,
    });
    if (plan.problems.length) return json({ error: planWords(plan), problems: plan.problems }, 400);
    if (plan.refused.length) return json({ error: planWords(plan), refused: plan.refused }, 403);

    const isInvoice = documentKind === 'invoice';
    // v230: a quote. Its link is read from the quote's own row with the
    // caller's login (so only a quote they may see), never taken from the
    // request; the page address must look exactly like the portal page.
    // No row (migration 075 not run, or not synced yet): no link, and the
    // email says to reply instead.
    const isQuote = documentKind === 'quote';
    let quoteUrl = '';
    if (isQuote) {
      try {
        const qid = String(body.quoteId || '').slice(0, 80);
        if (qid) {
          const { data: qrow } = await supabaseClient.from('quotes').select('id, link_token, removed_at').eq('id', qid).maybeSingle();
          if (qrow && !qrow.removed_at) quoteUrl = quoteLink(String(body.portalBase || ''), String(qrow.link_token || ''));
        }
      } catch (_e) { quoteUrl = ''; }
    }
    const isPestTreatment = jobType === 'pest_treatment';
    // Invoices only: a report email never carries a payment button.
    const payCarried = { id: '', orgId: '' };
    const payHtml = isInvoice ? await payOnlineHtml(supabaseClient, admin, body.extras, biz.colour, payCarried) : '';

    // The title printed on the PDF when the app sends it (v157): a
    // pre-purchase report is a Timber Pest Inspection Report, and the email
    // called it a termite one. Plain words only, and short.
    const givenTitle = typeof documentTitle === 'string'
      ? documentTitle.replace(/[^A-Za-z0-9 &()'.,-]/g, '').trim().slice(0, 80) : '';
    const reportLabel = givenTitle || (isPestTreatment ? 'General Pest Treatment Report' : 'Termite Inspection Report');
    // v246 (PROD-2): how to pay, from the business's own record, for an
    // invoice that is not paid (read as the caller: only one they may see).
    // v246 review (R2-2): the same row says whether it has been sent.
    let howToPay = '';
    let invoiceRow: Record<string, unknown> | null = null;
    if (isInvoice) {
      try {
        const pay = await loadPayment(admin, access.orgId || orgId);
        const id = invoiceIdOf(body);
        let paid = false;
        if (id) {
          const full = await supabaseClient.from('invoices')
            .select('number, status, emailed_at, xero_invoice_id, paid_at, xero_status, gst_registered').eq('id', id).maybeSingle();
          // deno-lint-ignore no-explicit-any
          const paidRow: any = full.error
            ? (await supabaseClient.from('invoices').select('paid_at, xero_status').eq('id', id).maybeSingle()).data
            : full.data;
          invoiceRow = paidRow || null;
          paid = !!(paidRow && (paidRow.paid_at || String(paidRow.xero_status || '').toUpperCase() === 'PAID'));
        }
        howToPay = paid ? '' : paymentHtml(pay, String(jobName || ''));
      } catch (_e) { howToPay = ''; }
    }
    // Not registered for GST: not a tax invoice, and must not be called one.
    // v246 (audit PROD-2): nor without the business's ABN (the ATO's check).
    // v246 review (R2-2): an invoice already sent keeps what it was sent as
    // (its own gst_registered), as its PDF does, so a re-send or a reminder
    // never says "Invoice" over a "Tax Invoice" attachment. The ABN check is
    // for one not sent yet.
    const invoiceWord = invoiceWordFor({ gst: taxInvoice, abn: biz.abn, row: invoiceRow });
    // v207 (Formitize comparison): a report's subject says who, which
    // property and which day: "General Pest Treatment Report - Jo Citizen -
    // 12 Example St Camden - 2 Dec 2026". The PDF name is the title, the
    // property and the day, with the client's name (jobName) standing in when
    // there is no address. An app older than v207 sends neither address nor
    // date, and gets the title and the client.
    const naming = {
      title: reportLabel,
      address: typeof propertyAddress === 'string' ? propertyAddress.slice(0, 200) : '',
      clientName: typeof jobName === 'string' ? jobName.slice(0, 120) : '',
      serviceDate: typeof serviceDate === 'string' ? serviceDate.slice(0, 10) : '',
    };
    const subject = isQuote
      ? quoteEmailSubject(String(jobName || ''), biz.name)
      : isInvoice
      ? `${invoiceWord}${jobName ? ' ' + jobName : ''} — ${biz.name}`
      : reportEmailSubject(naming);
    const quoteUntil = isQuote && typeof body.validUntilText === 'string' ? body.validUntilText.replace(/[^A-Za-z0-9 ,]/g, '').slice(0, 40) : '';
    const quoteBody = (role: string, officeLine = '') => quoteEmailBody({
      role, recipientName: recipientName ? String(recipientName) : '', bizName: biz.name, number: String(jobName || ''),
      link: role === 'extra' ? '' : quoteUrl, validUntilText: quoteUntil, whose: naming.address || naming.clientName, officeLine,
    });

    // The client's words, as they always were. A function of the button so
    // the office copy can have the same words without it (v212).
    const invoiceBodyWith = (payHtml: string) => `
      <p>Hi${recipientName ? ' ' + escapeHtml(String(recipientName)) : ''},</p>
      <p>Please find attached your ${invoiceWord.toLowerCase()} from ${bizHtml}.</p>${payHtml}${howToPay}
      <p>If you have any questions about this invoice, please get in touch.</p>
      <p>Kind regards,<br>${bizHtml}</p>
    `;
    const bodyHtml = isQuote
      ? quoteBody('client')
      : isInvoice
      ? invoiceBodyWith(payHtml)
      : `
      <p>Hi${recipientName ? ' ' + escapeHtml(String(recipientName)) : ''},</p>
      <p>Please find attached your ${escapeHtml(reportLabel.toLowerCase())} from ${bizHtml}.</p>
      <p>If you have any questions about this report, please get in touch.</p>
      <p>Kind regards,<br>${bizHtml}</p>
    `;
    const html = emailShell({ business: biz, bodyHtml });

    // v212: an extra address (an agent, a property manager) is not the
    // client, so is not greeted by the client's name: it is told whose
    // document it is. The words are the demo's too (demo-send.js bodyFor).
    // An invoice keeps its "Pay online" button here: a property manager often
    // pays for the owner.
    const whose = escapeHtml(naming.address || naming.clientName);
    const extraBodyWith = (pay: string) => (isInvoice
      ? `
      <p>Hello,</p>
      <p>${bizHtml} has sent you a copy of ${invoiceWord.toLowerCase()} ${escapeHtml(String(jobName || ''))}. It is attached.</p>${pay}${howToPay}
      <p>If you have any questions about this invoice, please get in touch.</p>
      <p>Kind regards,<br>${bizHtml}</p>
    `
      : `
      <p>Hello,</p>
      <p>${bizHtml} has sent you a copy of the ${escapeHtml(reportLabel.toLowerCase())}${whose ? ' for ' + whose : ''}. It is attached.</p>
      <p>If you have any questions about this report, please get in touch.</p>
      <p>Kind regards,<br>${bizHtml}</p>
    `);
    // The office copy: the client's own email, marked as the office's, with
    // the list of who it went to, and never a "Pay online" button (the
    // office does not pay its own invoice, and a button there invites a test
    // payment). v212 review: written from what actually happened to the
    // others (it goes last), so an address that failed is listed as NOT sent.
    // deno-lint-ignore no-explicit-any
    const officeBodyFor = (done: any[]) => (isQuote ? quoteBody('office', officeLineFor(done, 'quote')) : `
      <p><strong>Office copy.</strong> ${escapeHtml(officeLineFor(done, isInvoice ? 'invoice' : 'report'))}</p>
      <hr>${isInvoice ? invoiceBodyWith('') : bodyHtml}`);
    // deno-lint-ignore no-explicit-any
    const messageFor = (role: string, done: any[]) => {
      if (role === 'extra') return { subject, html: emailShell({ business: biz, bodyHtml: isQuote ? quoteBody('extra') : extraBodyWith(payHtml) }) };
      if (role === 'office') return { subject: `Copy: ${subject}`, html: emailShell({ business: biz, bodyHtml: officeBodyFor(done) }) };
      return { subject, html };
    };

    const attachmentFilename = isQuote
      ? quoteAttachmentName(String(jobName || ''))
      : isInvoice
      ? `${(jobName || 'invoice').replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`
      : reportAttachmentName(naming);

    // One email per person, one after the other (v212). Resend's batch
    // endpoint cannot carry attachments, and every one of these carries the
    // PDF; separate sends also mean nobody sees anyone else's address. The
    // client's goes first, and if it fails nobody else is sent one
    // (_shared/send-recipients.js sendEach). The office copy goes last, once
    // it is known who got theirs (v212 review).
    // deno-lint-ignore no-explicit-any
    const sendTo = (done: any[]) => async (r: { email: string; role: string }) => {
      const m = messageFor(r.role, done);
      return await resendSend({
        from,
        to: [r.email],
        // A client who replies to their report should reach a person. Without
        // this a reply went to the sending address, which on a sandbox sender
        // is a mailbox nobody reads. Omitted entirely when there is none,
        // rather than sent blank.
        ...(biz.replyTo ? { reply_to: biz.replyTo } : {}),
        subject: m.subject,
        html: m.html,
        attachments: [{ filename: attachmentFilename, content: pdfBase64 }],
      });
    };
    // v246 (audit SEC-8): counted and recorded before anything goes, one
    // per person it goes to, inside the day's limits for this person and
    // this business. Refused: nothing is sent, and the sentence says why.
    const took = await takeSend(admin, {
      orgId: access.orgId || orgId, userId: user.id, channel: 'email', count: plan.recipients.length,
      kind: isQuote ? 'quote' : isInvoice ? 'invoice' : 'report',
    });
    if (!took.ok) return json({ error: took.message, limit: took.reason }, took.reason === 'unavailable' ? 503 : 429);
    const people = plan.recipients.filter((r: { role: string }) => r.role !== 'office');
    const officeCopyTo = plan.recipients.filter((r: { role: string }) => r.role === 'office');
    const sent = await sendEach(people, sendTo([]));
    const results: Record<string, string>[] = sent.results.slice();
    if (officeCopyTo.length) {
      if (sent.clientError) {
        for (const r of officeCopyTo) results.push({ email: r.email, role: 'office', error: 'Not sent: the email to the client failed first.' });
      } else {
        const office = await sendEach(officeCopyTo, sendTo(sent.results));
        results.push(...office.results);
      }
    }
    if (plan.officeMissing) {
      results.push({ email: '', role: 'office', error: 'No office address is set. Add one in Settings > Business details.' });
    }
    await sendDone(admin, took.id, sent.clientError ? 'failed' : results.some((r) => !!r.error) ? 'partial' : 'sent');
    // The client's failed: the same answer as before v212 (an error), with
    // what happened to each address beside it.
    if (sent.clientError) return json({ error: sent.clientError, results }, 500);
    // v234 (migration 079): the client page lists an invoice only once the
    // server knows it was emailed TO THE CLIENT. v234 review (SEC-2): the
    // app's own "emailed" mark is set whatever address the send sheet's To
    // box held (an agent's, a property manager's), so it proves nothing.
    // Stamped only now, after the email to `recipientEmail` (the client's
    // line of the send) went, and only when that address is the one on the
    // invoice as the server holds it, read as the caller (so only an invoice
    // they may see). The pay-online stamp goes with it, only when this email
    // carried the button for this same invoice. Best effort: before 079 (no
    // columns), an invoice not synced yet, or any failure, and the email
    // still counts as sent; the client page simply does not list it.
    if (isInvoice && admin) {
      try {
        const invoiceId = invoiceIdOf(body);
        const to = String(recipientEmail || '').trim().toLowerCase();
        if (invoiceId && to) {
          const { data: inv } = await supabaseClient.from('invoices').select('id, org_id, client_email').eq('id', invoiceId).maybeSingle();
          const onInvoice = inv ? String(inv.client_email || '').trim().toLowerCase() : '';
          if (inv && inv.org_id && onInvoice && onInvoice === to) {
            const at = Date.now();
            const stamp: Record<string, unknown> = { client_emailed_to: to, client_emailed_at: at };
            if (payHtml && payCarried.id === String(inv.id) && payCarried.orgId === String(inv.org_id)) stamp.pay_link_sent_at = at;
            const { error: stampError } = await admin.from('invoices').update(stamp)
              .eq('id', String(inv.id)).eq('org_id', String(inv.org_id));
            if (stampError) console.warn('[send-report-email] invoice not stamped as emailed to the client:', stampError.message);
          }
        }
      } catch (_e) { /* the email went; only the stamp is missing */ }
    }
    // Every address is answered for, sent or not: a partial failure is never
    // reported as all sent. `results` is how the app knows this server is
    // v212 or later.
    return json({ success: true, id: sent.clientId, results, partial: results.some((r) => !!r.error), ...(isQuote ? { quoteLink: !!quoteUrl } : {}) });
  } catch (err) {
    console.error(err);
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
