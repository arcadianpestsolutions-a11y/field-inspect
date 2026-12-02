// Emails a finalized inspection report (as a PDF attachment) to a client,
// via Resend. API key stays server-side as an Edge Function secret, same
// as analyze-inspection's Anthropic/OpenAI keys — never in client code.
//
// Required secrets (supabase secrets set ...):
//   RESEND_API_KEY       — from resend.com dashboard
//   RESEND_FROM_ADDRESS  — e.g. "Arcadian Pest Solutions <reports@arcadianpestsolutions.com.au>"
//     Must be on a domain verified with Resend (Domains -> Add Domain, add
//     the DNS records they give you). Resend's default onboarding@resend.dev
//     sender only delivers to the account owner's own email, not real
//     clients — so this step is required before real sends will work, not
//     optional polish.
//
// Every request must carry a valid signed-in user's auth token (checked
// below), same gating as analyze-inspection — this costs real money and
// sends real email per call.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { escapeHtml, loadBusiness, orgIdForUser } from '../_shared/business.js';
// The frame every client email shares (v196): the business's colour bar,
// its name, its contact details.
import { emailShell } from '../_shared/email-shell.js';
// Test mode (v124): when EMAIL_ALLOWED_ADDRESSES is set, only those addresses.
import { emailAllowed, parseEmailList } from '../_shared/allow-list.js';
// Signed in is not enough (v166): only a business's own people send a client
// their report. A subcontractor hands theirs to the host to review and send.
import { ACCESS_REFUSAL, callerAccess, mayUse } from '../_shared/access.js';
// The subject and the PDF's name carry the property and the service date
// (v207), so twenty of them in an agent's inbox can be told apart.
import { reportAttachmentName, reportEmailSubject } from '../_shared/report-email-names.js';
const EMAIL_ALLOWED = parseEmailList(Deno.env.get('EMAIL_ALLOWED_ADDRESSES'));

// Who the email is signed as comes from the signed-in user's own business
// record, not from a name typed into this file. These secrets are only a
// fallback for a field the record leaves blank — see _shared/business.js.
const BUSINESS_ENV = {
  BUSINESS_NAME: Deno.env.get('BUSINESS_NAME') || '',
  BUSINESS_REPLY_TO: Deno.env.get('BUSINESS_REPLY_TO') || '',
};
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') || '';
const RESEND_FROM_ADDRESS = Deno.env.get('RESEND_FROM_ADDRESS') || '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';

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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const missing = missingSecrets();
  if (missing.length) {
    return json({ error: `Not configured — these secrets are not set: ${missing.join(', ')}` }, 500);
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
    const biz = await loadBusiness(admin, await orgIdForUser(admin, user.id), BUSINESS_ENV);
    const bizHtml = escapeHtml(biz.name);

    const body = await req.json();
    const { recipientEmail, recipientName, jobName, jobType, documentKind, documentTitle, taxInvoice, propertyAddress, serviceDate, pdfBase64 } = body;

    if (!recipientEmail || !EMAIL_PATTERN.test(recipientEmail)) {
      return json({ error: 'A valid recipientEmail is required' }, 400);
    }
    if (!emailAllowed(recipientEmail, EMAIL_ALLOWED)) {
      return json({ error: 'Not sent: test mode is on (EMAIL_ALLOWED_ADDRESSES) and that address is not on the test list.' }, 403);
    }
    if (!pdfBase64) return json({ error: 'pdfBase64 is required' }, 400);

    const isInvoice = documentKind === 'invoice';
    const isPestTreatment = jobType === 'pest_treatment';

    // The title printed on the PDF when the app sends it (v157): a
    // pre-purchase report is a Timber Pest Inspection Report, and the email
    // called it a termite one. Plain words only, and short.
    const givenTitle = typeof documentTitle === 'string'
      ? documentTitle.replace(/[^A-Za-z0-9 &()'.,-]/g, '').trim().slice(0, 80) : '';
    const reportLabel = givenTitle || (isPestTreatment ? 'General Pest Treatment Report' : 'Termite Inspection Report');
    // Not registered for GST: not a tax invoice, and must not be called one.
    const invoiceWord = taxInvoice === false ? 'Invoice' : 'Tax Invoice';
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
    const subject = isInvoice
      ? `${invoiceWord}${jobName ? ' ' + jobName : ''} — ${biz.name}`
      : reportEmailSubject(naming);

    const bodyHtml = isInvoice
      ? `
      <p>Hi${recipientName ? ' ' + escapeHtml(String(recipientName)) : ''},</p>
      <p>Please find attached your ${invoiceWord.toLowerCase()} from ${bizHtml}.</p>
      <p>If you have any questions about this invoice, please get in touch.</p>
      <p>Kind regards,<br>${bizHtml}</p>
    `
      : `
      <p>Hi${recipientName ? ' ' + escapeHtml(String(recipientName)) : ''},</p>
      <p>Please find attached your ${escapeHtml(reportLabel.toLowerCase())} from ${bizHtml}.</p>
      <p>If you have any questions about this report, please get in touch.</p>
      <p>Kind regards,<br>${bizHtml}</p>
    `;
    const html = emailShell({ business: biz, bodyHtml });

    const attachmentFilename = isInvoice
      ? `${(jobName || 'invoice').replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`
      : reportAttachmentName(naming);

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: RESEND_FROM_ADDRESS,
        to: [recipientEmail],
        // A client who replies to their report should reach a person. Without
        // this a reply went to the sending address, which on a sandbox sender
        // is a mailbox nobody reads. Omitted entirely when there is none,
        // rather than sent blank.
        ...(biz.replyTo ? { reply_to: biz.replyTo } : {}),
        subject,
        html,
        attachments: [{ filename: attachmentFilename, content: pdfBase64 }],
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Resend API error (${res.status}): ${errText}`);
    }

    const result = await res.json();
    return json({ success: true, id: result.id });
  } catch (err) {
    console.error(err);
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
