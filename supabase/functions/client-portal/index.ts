// Serves one client their own report, and takes their acceptance of a quote.
//
// DELIBERATELY NOT BEHIND SUPABASE AUTH, for the same reason calendar-feed is
// not: the person opening this has no account and never will. The token in
// the query string IS the credential.
//
//   THIS FUNCTION MUST HAVE "Enforce JWT Verification" TURNED OFF in its
//   Settings tab after deploying. Every other function in this project except
//   calendar-feed needs that switch ON. Left on, every client's link bounces
//   with 401 before this code runs and the portal simply looks broken.
//
// IT RUNS ON service_role AND THEREFORE BYPASSES ROW-LEVEL SECURITY. Nothing
// in Postgres is protecting this data; the filtering below is. That is why
// every query here is keyed on the token's own job_id, why the response is
// assembled field by field rather than by spreading a row, and why there is a
// test above each query saying what must never come back.
//
// WHAT IT RETURNS: the client's own name and address, the visit date, the
// next due date, a short-lived signed URL for the finalised report, the
// invoice total and status (v235: only an invoice the server emailed to the
// client, with Square's pay link only when that email carried it), and —
// when the link was issued asking for it —
// the quote figures and whether it has been accepted.
//
// WHAT IT MUST NEVER RETURN: technician notes, the audit trail, photographs,
// other jobs at that address, the org id, internal ids beyond the ones needed
// to render, or anything at all belonging to another client. If a field is
// not in the response literal below, it does not go out.
//
// ---------------------------------------------------------------------------
// THE ONE THING THIS FUNCTION WRITES, AND THE ONE THING IT WILL NOT.
//
// POST ?t=<token> {action:'accept'} INSERTS a row into client_acceptances.
// POST ?t=<token> {action:'agree'} does the same for the inspection
// agreement signed before the visit (kind 'agreement', migration 034).
// That is the only write of consequence here, and it is an insert: migration
// 030 grants this role SELECT and INSERT on that table and nothing else.
//
// IT DOES NOT TOUCH public.reports. The tempting version of this feature
// drops the client's signature straight into reports.sections.acknowledgement
// so the PDF comes out signed — which would make an endpoint with no login
// the thing that can rewrite a finalised compliance document. The signature
// reaches the document only when the business puts it there from inside the
// app, where there is a user to attribute it to. Migration 030 says this at
// greater length and the grant enforces it.
//
// Required secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { fromLine, loadBusiness } from '../_shared/business.js';
// v246 (audit OPS-7): a new online order emails the business's own office.
import { GAP_MINUTES as ORDER_ALERT_GAP, orderAlertPlan, orderAlertWords } from '../_shared/order-alert.js';
import { testListsFor } from '../_shared/allow-list.js';
import { sendDone, takeSend } from '../_shared/send-log.js';
import { emailShell } from '../_shared/email-shell.js';
// v246 (audit PROD-2): how to pay, the business's own words (Settings >
// Business details), shown beside an invoice that is due. Never logged.
import { loadPayment, paymentView } from '../_shared/payment-details.js';
// Shared with the browser test suite, which is where the rules below are
// actually covered — see _shared/acceptance.js.
import {
  checkAcceptance, MAX_NAME_CHARS, quoteFrom, signedOnSite, str,
} from '../_shared/acceptance.js';
// The inspection agreement signed before the visit (migration 034). Same
// rules as a quote acceptance: insert only, never the report.
import {
  agreementFrom, agreementSignedOnSite, needsAgreement, AGREEMENT_VERSION,
} from '../_shared/agreement.js';
// v230: a stand-alone quote (migration 075), opened as portal.html?q=<token>.
// Its own token, its own table and its own handlers below: the ?t= path
// (a job's report, its plan quote and agreement) is not changed by it.
import {
  answerFrom, checkAnswer, NOT_YET, quoteView, refusalWords, str as qstr,
} from '../_shared/quote-portal.js';
// v232: one link per client (migration 076), opened as portal.html?c=<token>.
// Read-only, its own handler below; the ?t= and ?q= paths are not changed.
// v235: and the per-job link's invoice (jobInvoice), by the same rule as ?c=.
// The total is worked out there exactly as the app does (invoicing.js
// computeTotals: GST per line, none on a GST-free line, half a cent away from
// zero).
import {
  clientView, jobInvoice, jobNextVisit, linkUsable, TOKEN_RE as CLIENT_TOKEN_RE,
} from '../_shared/client-links.js';
// v240: an agent orders an inspection from their client page (migration
// 081). The rules, and the whole of taking an order, are there (the suite
// runs them); this file only reads and writes.
import {
  LIMITS as ORDER_LIMITS, orderingView, ordersView, takeOrder, bookedJobIds, markJobsGone,
} from '../_shared/client-orders.js';
// v241: where the owner switched it on, the agent may pick one of the
// business's free times with an order (migration 082). Worked out there
// (availability.js 'strict', the suite runs it); this file only reads the
// diary for the link's own business and hands back start times.
import {
  blocksFrom, hoursOf, jobsFrom, readPaged, readWindowOf, timesChecker, timesView, TIMES as BOOKING,
} from '../_shared/client-booking.js';
import '../_shared/availability.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
// Who the client is dealing with comes from the business's own record, read for
// THIS job's business by _shared/business.js. These secrets are only a fallback
// for a field the record leaves blank. They used to be the only source, and
// were never set — so the portal's contact line was empty for every client.
const BUSINESS_ENV = {
  BUSINESS_NAME: Deno.env.get('BUSINESS_NAME') || '',
  BUSINESS_PHONE: Deno.env.get('BUSINESS_PHONE') || '',
  BUSINESS_REPLY_TO: Deno.env.get('BUSINESS_REPLY_TO') || '',
};
// v246 (audit OPS-7): the new-order alert to the office. The mail service,
// and the old test list (every business whose own test mode is off, testListsFor).
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') || '';
const RESEND_FROM_ADDRESS = Deno.env.get('RESEND_FROM_ADDRESS') || '';
const TEST_ENV = { EMAIL_ALLOWED_ADDRESSES: Deno.env.get('EMAIL_ALLOWED_ADDRESSES') || '' };

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
      // Never cached anywhere in between. A report sitting in a proxy is a
      // report that outlives the link's expiry.
      'Cache-Control': 'no-store, private',
    },
  });
}

// One refusal for every reason a link does not work. An expired link and a
// revoked link and a made-up link all get the same sentence on purpose: a
// portal that distinguishes them is a portal that confirms which tokens exist
// to somebody guessing.
const REFUSAL = {
  error: 'not-available',
  message: 'This link is no longer available. Ask us for a new one.',
};

// The number of minutes a report URL stays good once handed out. Short, because
// the URL itself carries no further check — anybody holding it can fetch the
// file until it expires.
const SIGNED_URL_MINUTES = 10;

// Rows come back from PostgREST untyped, and every read of one in this file is
// narrowed by hand immediately below the comment saying what it may contain.
type Row = Record<string, any>;
// v255: a business's state, clock and public holidays (availability.js).
// deno-lint-ignore no-explicit-any
const Places = (globalThis as any).Availability;

// The client's own IP, as the platform saw it. Behind a proxy the header is a
// list and the first entry is the client; the rest are hops.
function callerIp(req: Request) {
  const fwd = req.headers.get('x-forwarded-for') || '';
  return (fwd.split(',')[0] || '').trim().slice(0, 64);
}

// v245 (audit SEC-2): only an acceptance filed under the job's own business.
async function liveAcceptanceFor(jobId: string, orgId: string, kind = 'quote') {
  const { data, error } = await admin
    .from('client_acceptances')
    .select('accepted_name, accepted_at')
    .eq('job_id', jobId)
    .eq('org_id', orgId)
    .eq('kind', kind)
    .is('superseded_at', null)
    .maybeSingle();
  if (error) console.error('[client-portal] could not read acceptance:', error.message);
  // The signature image is not selected. The page has no use for it and a
  // picture of somebody's signature is not something to hand back out to
  // whoever holds the link next.
  return data ? { name: str(data.accepted_name), at: data.accepted_at } : null;
}

// Everything both verbs need: the token row and its job.
type Gate = {
  fail?: Response;
  token: string;
  access: Row;
  job: Row;
  report: Row | null;
};

// `fail` carries the Response when the request is going no further, so every
// caller starts with the same two lines and cannot forget the check.
const refuse = (res: Response): Gate =>
  ({ fail: res, token: '', access: {}, job: {}, report: null });

async function gate(req: Request): Promise<Gate> {
  const url = new URL(req.url);
  const token = (url.searchParams.get('t') || '').trim();
  // Checked for shape before it is ever used in a query. Tokens are 64 hex
  // characters; anything else is not a token that was ever issued.
  if (!/^[a-f0-9]{64}$/i.test(token)) return refuse(json(REFUSAL, 404));

  const { data: access, error: accessError } = await admin
    .from('client_access')
    .select('token, job_id, org_id, expires_at, revoked_at, view_count, acceptance_requested_at, agreement_requested_at')
    .eq('token', token)
    .maybeSingle();

  if (accessError) {
    console.error('[client-portal]', accessError);
    return refuse(json({ error: 'unavailable', message: 'Something went wrong. Try again shortly.' }, 500));
  }
  if (!access) return refuse(json(REFUSAL, 404));
  // A link that was really issued and has since expired or been revoked
  // (v198): the same refusal, plus who to call. A client holding an old link
  // was told "Ask us" with no name or number. Only the business's name and
  // phone are added, never anything about the job; and saying that a
  // 64-character random token once existed tells a guesser nothing useful.
  // A made-up token still gets the bare refusal above.
  if (access.revoked_at || !access.expires_at || access.expires_at < Date.now()) {
    let who: { name: string; phone: string } | null = null;
    try {
      const { data: owner } = await admin.from('jobs').select('org_id').eq('id', access.job_id).eq('org_id', access.org_id).maybeSingle();
      if (owner && owner.org_id) {
        const b = await loadBusiness(admin, owner.org_id, BUSINESS_ENV);
        if (b && b.fromRecord) who = { name: b.name, phone: b.phone || '' };
      }
    } catch (_e) { who = null; }
    return refuse(json(who ? { ...REFUSAL, business: who } : REFUSAL, 404));
  }

  // Keyed on the token's own job. There is no path here where a job id comes
  // from the request.
  const { data: job, error: jobError } = await admin
    .from('jobs')
    // Named columns, not *. A select * here would ship technician notes and
    // every column added to this table in future straight to the client.
    //
    // org_id is read and NEVER returned. It is here because an acceptance row
    // has to be written into the right business: the column's default is
    // public.my_org_id(), which reads auth.uid(), and this function has no
    // signed-in user — so an insert that leaves org_id to the default lands
    // with a null and belongs to nobody. Migration 029's backfill learned
    // this the expensive way.
    //
    // client_email likewise (v218, G03): read only to tell which invoices
    // are billed to this client, and never returned.
    //
    // v236: status, the length and the three "told" stamps (the client
    // page's, CLIENT_JOB_COLUMNS) only so jobNextVisit() can decide whether
    // "Next appointment" shows. None of them is returned.
    .select('id, name, address, job_type, preferred_document_type, inspection_date, inspection_ended_at, next_due_at, scheduled_at, org_id, client_email, status, scheduled_duration_mins, confirmation_sent_for_at, day_before_sent_for_at, client_told_for_at:follow_up->clientToldForAt')
    .eq('id', access.job_id)
    .maybeSingle();

  if (jobError || !job) {
    console.error('[client-portal] job missing for a live token', access.job_id);
    return refuse(json(REFUSAL, 404));
  }

  // v245 (audit SEC-1): a link opens only a job of the business that made it.
  // Before migration 084 any business's staff could make a link naming another
  // business's job id; this refuses such a link whatever the database allowed.
  if (!access.org_id || String(access.org_id) !== String(job.org_id)) {
    console.error('[client-portal] refused a link made by a business that does not own its job');
    return refuse(json(REFUSAL, 404));
  }

  // Selected together with the report because both verbs need it: GET to show
  // what is being accepted, POST to refuse accepting twice. `sections` goes
  // no further than quoteFrom() and signedOnSite() in this file.
  const { data: report, error: reportError } = await admin
    .from('reports')
    .select('job_id, document_type, finalized_at, sections')
    .eq('job_id', access.job_id)
    .eq('org_id', job.org_id)
    .maybeSingle();
  if (reportError) console.error('[client-portal] could not read report:', reportError.message);

  return { token, access: access as Row, job: job as Row, report: (report || null) as Row | null };
}

async function handleGet(req: Request) {
  const g = await gate(req);
  if (g.fail) return g.fail;
  const { token, access, job, report } = g;
  const now = Date.now();
  // Read for the job's own business, never for "the" business — there is no
  // such thing once there is a second one.
  const biz = await loadBusiness(admin, job.org_id, BUSINESS_ENV);

  // A short-lived signed URL for a file in a private bucket. Two expiries
  // stacked on purpose: the link expires in months, this URL in minutes.
  let reportUrl: string | null = null;
  if (report && report.finalized_at) {
    const path = `${access.job_id}/report/report.pdf`;
    const { data: signed } = await admin.storage
      .from('inspection-media')
      .createSignedUrl(path, SIGNED_URL_MINUTES * 60);
    reportUrl = signed ? signed.signedUrl : null;
  }

  // v235 (Tal, 17 Dec 2026: "yes to 16"): the client page's rule, not "marked
  // sent". Only an invoice the SERVER emailed to this client's own address
  // (client_emailed_to / client_emailed_at, migration 079, written only by
  // send-report-email), the address on the invoice and on the job; not one
  // only pushed to Xero, a draft, one emailed to an agent, one that bounced,
  // one voided in Xero, or one changed since. Pay online only when that email
  // carried the button. jobInvoice() in _shared/client-links.js decides, the
  // same code as ?c= (and the suite runs it). The columns are ?c='s: line
  // items only to total them here, the addresses only to check them,
  // sent_changes only for when each change was made. None of those leaves.
  // Until 079 is applied the read fails and no invoice is shown.
  const { data: invoices, error: invoiceError } = await admin
    .from('invoices')
    .select(CLIENT_INVOICE_COLUMNS)
    .eq('job_id', access.job_id)
    .eq('org_id', job.org_id)
    .not('client_emailed_at', 'is', null);
  if (invoiceError) console.error('[client-portal] could not read invoices:', invoiceError.message);
  const invoice = invoiceError ? null : jobInvoice({ job, invoices: invoices || [], nowMs: now, timeZone: biz.timeZone });

  // v236 (Tal, 17 Dec 2026: "yes do it"): "Next appointment" only once the
  // client has been told that time, as on their own page (?c=). The client's
  // live acceptances of this job's inspection agreement, and the start each
  // was for, are one of the proofs. One that cannot be read proves nothing:
  // the line waits for another proof, and the page still loads.
  const { data: agreedRows, error: agreedError } = await admin
    .from('client_acceptances')
    .select(CLIENT_AGREEMENT_COLUMNS)
    .eq('job_id', access.job_id)
    .eq('org_id', job.org_id)
    .eq('kind', 'agreement')
    .is('superseded_at', null);
  if (agreedError) console.error('[client-portal] could not read agreements:', agreedError.message);
  const nextVisitAt = jobNextVisit({ job, agreements: agreedError ? [] : (agreedRows || []), nowMs: now });

  // Only built when the link was issued asking for acceptance. A link sent
  // purely so somebody can read their report does not put a contract in front
  // of them.
  let acceptance = null;
  if (access.acceptance_requested_at) {
    const sections = report ? (report.sections as Row) : null;
    acceptance = {
      quote: quoteFrom(sections),
      accepted: await liveAcceptanceFor(access.job_id, job.org_id),
      signedOnSite: signedOnSite(sections),
      // Nothing to accept until the document the client is agreeing to
      // actually exists in final form.
      ready: !!(report && report.finalized_at),
    };
  }

  // The inspection agreement, only when the link was issued asking for it and
  // the job is an inspection that starts with one. Once the report is
  // finalized the inspection has happened and there is nothing to agree to in
  // advance, so the card goes.
  // v236 review (C1/U2): its "Booked for" line follows the same rule as
  // "Next appointment": a booked time the client has not been told stays off
  // the card too.
  let agreement = null;
  if (access.agreement_requested_at && agreementApplies(job, report)) {
    const sections = report ? (report.sections as Row) : null;
    agreement = {
      ...agreementFrom({ sections, address: job.address, scheduledAt: nextVisitAt }),
      accepted: await liveAcceptanceFor(access.job_id, job.org_id, 'agreement'),
      signedOnSite: agreementSignedOnSite(sections),
    };
  }

  // Best effort. A counter that fails must never stop a client reading their
  // own report.
  admin.from('client_access')
    .update({ last_seen_at: now, view_count: (access.view_count || 0) + 1, updated_at: now })
    .eq('token', token)
    .then(() => {}, (e: unknown) => console.warn('[client-portal] could not stamp view', e));

  // Assembled field by field. Nothing is spread from a row, so a column added
  // to any table above cannot start appearing here by accident.
  return json({
    // Three fields, picked by name. loadBusiness returns more (ABN, address),
    // and none of it goes out unless it is written here: the portal shows a
    // name and a way to reach somebody, and that is all a homeowner needs.
    // Plus the brand (v196): the page draws itself in the business's colour
    // with its logo at the top. Both are the business's own, nothing private.
    business: { name: biz.name, phone: biz.phone, email: biz.email, logo: biz.logo || '', colour: biz.colour || '' },
    // v255: the clock every time on the page is read on.
    timeZone: biz.timeZone,
    // v246 (PROD-2): how to pay, only beside an invoice that is owed.
    pay: invoice && (invoice.state === 'due' || invoice.state === 'overdue') ? paymentView(await loadPayment(admin, job.org_id)) : null,
    client: { name: job.name || '', address: job.address || '' },
    visit: {
      jobType: job.job_type === 'pest_treatment' ? 'pest_treatment' : 'termite',
      // Whether this was a pre-purchase inspection (AS 4349.3), so the page
      // names it the way the report does (v157). One yes/no, not the section.
      prePurchase: /^pre-purchase/i.test(String(report?.sections?.clientDetails?.inspectionClassification || '')),
      date: job.inspection_date || null,
      completedAt: job.inspection_ended_at || null,
      nextDueAt: job.next_due_at || null,
      // v236: only a time the client has been told (jobNextVisit above).
      scheduledAt: nextVisitAt,
    },
    report: report && report.finalized_at
      ? { documentType: report.document_type || null, finalizedAt: report.finalized_at, url: reportUrl, urlMinutes: SIGNED_URL_MINUTES }
      : null,
    invoice,
    acceptance,
    agreement,
    expiresAt: access.expires_at,
  });
}

function agreementApplies(job: Row, report: Row | null) {
  if (report && report.finalized_at) return false;
  const doc = (report && report.document_type) || job.preferred_document_type || '';
  return needsAgreement(job.job_type, doc);
}

async function handleAgree(req: Request, body: Row) {
  const g = await gate(req);
  if (g.fail) return g.fail;
  const { token, access, job, report } = g;

  // A link not asking for the agreement gets the same refusal as a made-up one.
  if (!access.agreement_requested_at) return json(REFUSAL, 404);
  if (!agreementApplies(job, report)) {
    return json({
      error: 'not-needed',
      message: 'There is nothing to sign here any more. If you have a question, please get in touch.',
    }, 409);
  }

  const sections = report ? (report.sections as Row) : null;
  if (agreementSignedOnSite(sections)) {
    return json({ error: 'already-signed', message: 'This has already been signed. There is nothing more to do.' }, 409);
  }
  const existing = await liveAcceptanceFor(access.job_id, job.org_id, 'agreement');
  if (existing) return json({ error: 'already-accepted', accepted: existing }, 409);

  const name = str(body.name).slice(0, MAX_NAME_CHARS);
  const signature = str(body.signature);
  const problem = checkAcceptance({ name, signature });
  if (problem === 'need-name') return json({ error: problem, message: 'Please type your full name.' }, 400);
  if (problem === 'need-signature') return json({ error: problem, message: 'Please sign in the box above.' }, 400);
  if (problem) {
    return json({ error: 'need-signature', message: 'That signature did not come through. Please try again.' }, 400);
  }

  const now = Date.now();
  const row = {
    id: `ag_${crypto.randomUUID().replace(/-/g, '')}`,
    kind: 'agreement',
    job_id: access.job_id,
    token,
    document_type: 'timber_pest_inspection',
    report_finalized_at: null,
    accepted_name: name,
    signature,
    accepted_at: now,
    // Word for word what the page showed, with its version. Never a lookup.
    // v236 review (C3/U3): the booked time only if the client has already
    // been told it, worked out again now as the page would show it
    // (jobNextVisit; no live acceptance exists here, or this insert is
    // refused as a second one). So signing never makes an untold time, or
    // one moved while the page was open, count as told. (If the booking was
    // moved AND the client told the new time while the page was open, this
    // records the new, told time: v236 review F3.)
    presented: agreementFrom({ sections, address: job.address, scheduledAt: jobNextVisit({ job, agreements: [], nowMs: now }) }),
    ip: callerIp(req),
    user_agent: (req.headers.get('user-agent') || '').slice(0, 400),
    org_id: job.org_id,
    created_at: now,
    updated_at: now,
  };

  const { error } = await admin.from('client_acceptances').insert(row);
  if (error) {
    if (String((error as Row).code) === '23505') {
      return json({ error: 'already-accepted', accepted: await liveAcceptanceFor(access.job_id, job.org_id, 'agreement') }, 409);
    }
    console.error('[client-portal] could not record agreement', error);
    return json({ error: 'unavailable', message: 'Something went wrong. Please try again shortly.' }, 500);
  }
  return json({ accepted: { name, at: now }, version: AGREEMENT_VERSION });
}

async function handleAccept(req: Request) {
  const g = await gate(req);
  if (g.fail) return g.fail;
  const { token, access, job, report } = g;

  // Not every link is asking for one. A POST to a link that was sent as a
  // read-only copy of a report gets the same refusal as a made-up token.
  if (!access.acceptance_requested_at) return json(REFUSAL, 404);

  let body: Row = {};
  try {
    body = (await req.json()) as Row;
  } catch {
    return json({ error: 'bad-request', message: 'Could not read that. Please try again.' }, 400);
  }
  if (str(body.action) !== 'accept') {
    return json({ error: 'bad-request', message: 'Could not read that. Please try again.' }, 400);
  }

  if (!report || !report.finalized_at) {
    return json({ error: 'not-ready', message: 'This quote is not ready to accept yet. Please get in touch.' }, 409);
  }

  const sections = report.sections as Row;
  if (signedOnSite(sections)) {
    return json({
      error: 'already-signed',
      message: 'This has already been signed. There is nothing more to do.',
    }, 409);
  }

  // Checked here as well as by the unique index, so the ordinary case gets a
  // sentence rather than a constraint violation. The index is what actually
  // guarantees it.
  const existing = await liveAcceptanceFor(access.job_id, job.org_id);
  if (existing) {
    return json({ error: 'already-accepted', accepted: existing }, 409);
  }

  const name = str(body.name).slice(0, MAX_NAME_CHARS);
  const signature = str(body.signature);
  // The rules live in _shared/acceptance.js, which is where the test suite
  // covers them. The same checks already ran on the page; they run again here
  // because that copy is the client's and can be skipped.
  const problem = checkAcceptance({ name, signature });
  if (problem === 'need-name') {
    return json({ error: problem, message: 'Please type your full name.' }, 400);
  }
  if (problem === 'need-signature') {
    return json({ error: problem, message: 'Please sign in the box above.' }, 400);
  }
  if (problem) {
    return json({ error: 'need-signature', message: 'That signature did not come through. Please try again.' }, 400);
  }

  const now = Date.now();
  const row = {
    id: `ac_${crypto.randomUUID().replace(/-/g, '')}`,
    job_id: access.job_id,
    token,
    document_type: str(report.document_type),
    report_finalized_at: report.finalized_at,
    accepted_name: name,
    signature,
    accepted_at: now,
    // The snapshot. What the page showed them, frozen at the moment they
    // agreed — see migration 030 on why this must never become a live lookup.
    presented: {
      quote: quoteFrom(sections),
      documentType: str(report.document_type),
      finalizedAt: report.finalized_at,
      address: str(job.address),
    },
    ip: callerIp(req),
    user_agent: (req.headers.get('user-agent') || '').slice(0, 400),
    // Written explicitly. See the note on the job select in gate().
    org_id: job.org_id,
    created_at: now,
    updated_at: now,
  };

  const { error } = await admin.from('client_acceptances').insert(row);
  if (error) {
    // 23505 is the one-live-acceptance index doing its job — two taps, or two
    // tabs. The client has accepted; telling them it failed would invite them
    // to do it again.
    if (String((error as Row).code) === '23505') {
      return json({ error: 'already-accepted', accepted: await liveAcceptanceFor(access.job_id, job.org_id) }, 409);
    }
    console.error('[client-portal] could not record acceptance', error);
    return json({ error: 'unavailable', message: 'Something went wrong. Please try again shortly.' }, 500);
  }

  return json({ accepted: { name, at: now } });
}

// ---------------------------------------------------------------------------
// v230: A STAND-ALONE QUOTE (migration 075), portal.html?q=<token>.
//
// The token is the quote's own link_token: 64 hex characters, made on the
// device that sent the quote. It opens that ONE quote and nothing else: no
// job, no report, no invoice, no other quote. What goes out is quoteView()
// (_shared/quote-portal.js): the last copy the client was sent, field by
// field. The quote's chase notes, who made it, its lead and its job stay
// behind.
//
// THE ONE THING IT WRITES: the client's answer (accepted with their typed
// name, or declined with an optional reason), into quotes.client_response,
// once per revision, and only while the quote has not ended (valid until),
// been answered or been booked. It never writes a job, an invoice or
// anything else; booking the work is the office's, from the app.
//
// Until migration 075 is applied there is no quotes table: the page is told
// online quotes are not switched on yet (NOT_YET), never an error.
// ---------------------------------------------------------------------------
const QUOTE_COLUMNS = 'id, org_id, number, sent_copies, client_response, office_response, booked_job_id, removed_at, link_token, link_expires_at, updated_at';

const missingTable = (e: Row | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205'
  || /relation .* does not exist|could not find the table|schema cache/i.test(String(e.message || '')));

type QuoteGate = { fail?: Response; token: string; row: Row; biz: Row };

async function quoteGate(req: Request): Promise<QuoteGate> {
  const token = (new URL(req.url).searchParams.get('q') || '').trim();
  const none = (res: Response): QuoteGate => ({ fail: res, token: '', row: {}, biz: {} });
  if (!/^[a-f0-9]{64}$/.test(token)) return none(json(REFUSAL, 404));
  const { data: row, error } = await admin.from('quotes').select(QUOTE_COLUMNS).eq('link_token', token).maybeSingle();
  if (error) {
    if (missingTable(error as Row)) return none(json(NOT_YET, 404));
    console.error('[client-portal] quote read failed', error.message);
    return none(json({ error: 'unavailable', message: 'Something went wrong. Try again shortly.' }, 500));
  }
  if (!row) return none(json(REFUSAL, 404));
  // Read for the quote's own business, for its name, phone and brand only.
  const b = await loadBusiness(admin, row.org_id, BUSINESS_ENV);
  const biz = { name: b.name, phone: b.phone, email: b.email, logo: b.logo || '', colour: b.colour || '', timeZone: b.timeZone };
  // Taken back (a draft thrown away), or a link past its life: the same
  // refusal as any other, with who to call.
  if (row.removed_at || (row.link_expires_at && Number(row.link_expires_at) < Date.now())) {
    return none(json({ ...REFUSAL, business: { name: biz.name, phone: biz.phone || '' } }, 404));
  }
  return { token, row: row as Row, biz };
}

async function handleQuoteGet(req: Request) {
  const g = await quoteGate(req);
  if (g.fail) return g.fail;
  const quote = quoteView(g.row, Date.now(), g.biz.timeZone);
  if (!quote) {
    return json({ error: 'not-available', message: refusalWords('not-ready', g.biz), business: { name: g.biz.name, phone: g.biz.phone || '' } }, 404);
  }
  // Assembled field by field: the business's five, and the quote's view.
  return json({
    business: { name: g.biz.name, phone: g.biz.phone, email: g.biz.email, logo: g.biz.logo, colour: g.biz.colour },
    quote,
    timeZone: g.biz.timeZone,
  });
}

async function handleQuotePost(req: Request) {
  const g = await quoteGate(req);
  if (g.fail) return g.fail;
  let body: Row = {};
  try { body = (await req.json()) as Row; } catch { return json({ error: 'bad-request', message: refusalWords('bad-request', g.biz) }, 400); }
  const action = qstr(body.action);
  // The copy the client's page showed them (review R1-2): an answer is only
  // taken for that copy, never for one sent after the page was opened.
  const seen = body.revision;
  const now = Date.now();
  let row = g.row;
  // Twice at most: a write that changed something else on the quote (a
  // chase noted, the office's notes) between the read and the answer is
  // read again and the answer tried once more against what is there now.
  for (let attempt = 0; attempt < 2; attempt++) {
    const problem = checkAnswer({ row, action, name: body.name, nowMs: now, revision: seen, timeZone: g.biz.timeZone });
    if (problem) {
      const status = problem === 'need-name' || problem === 'bad-request' ? 400 : 409;
      return json({ error: problem, message: refusalWords(problem, g.biz), quote: quoteView(row, now, g.biz.timeZone) }, status);
    }
    const answer = {
      ...answerFrom({ row, action, name: body.name, reason: body.reason, nowMs: now, revision: seen }),
      ip: callerIp(req),
      userAgent: (req.headers.get('user-agent') || '').slice(0, 400),
    };
    // Only while this revision has no answer: two taps or two tabs write one.
    // An answer kept from an earlier revision (declined, then a new copy was
    // sent) does not stop this one; it is replaced by it. And only while the
    // quote is exactly as it was read (updated_at): a new copy sent in
    // between is never answered by a page that showed the old one.
    const rev = Math.max(0, Math.floor(Number(answer.revision) || 0));
    let update = admin.from('quotes')
      .update({ client_response: answer, updated_at: Math.max(now, (Number(row.updated_at) || 0) + 1) })
      .eq('id', g.row.id)
      .eq('link_token', g.token)
      .or(`client_response.is.null,client_response->>revision.neq.${rev}`);
    if (row.updated_at != null) update = update.eq('updated_at', row.updated_at);
    const { data: written, error } = await update.select(QUOTE_COLUMNS);
    if (error) {
      console.error('[client-portal] could not record the quote answer', error.message);
      return json({ error: 'unavailable', message: 'Something went wrong. Please try again shortly.' }, 500);
    }
    const after = Array.isArray(written) && written[0] ? written[0] as Row : null;
    if (after) return json({ answered: { kind: answer.kind, name: answer.name, at: now }, quote: quoteView(after, now, g.biz.timeZone) });
    const { data: again } = await admin.from('quotes').select(QUOTE_COLUMNS).eq('id', g.row.id).maybeSingle();
    if (!again) break;
    row = again as Row;
  }
  // Still not written: answered or sent again meanwhile (said as it now
  // stands), or changed twice in a moment ('busy': try again).
  const problem = checkAnswer({ row, action, name: body.name, nowMs: now, revision: seen, timeZone: g.biz.timeZone }) || 'busy';
  return json({ error: problem, message: refusalWords(problem, g.biz), quote: quoteView(row, now, g.biz.timeZone) }, problem === 'need-name' || problem === 'bad-request' ? 400 : 409);
}

// ---------------------------------------------------------------------------
// v232: ONE LINK PER CLIENT (migration 076), portal.html?c=<token>.
//
// GET only: it shows, and writes nothing but its own counter. The token is
// the link's own (client_links.token, 64 hex characters, made on the owner's
// device). Every read below is keyed on THAT ROW's org_id AND client_id,
// never on anything in the request, and clientView()
// (_shared/client-links.js) filters every row again by both before a field
// leaves. What goes out: the jobs whose live per-job link has already been
// opened (their ?t= tokens, so each opens its own page as before), the quotes
// already sent with a live link (their ?q= tokens), the booked visits still
// to come that the client has been told about for that time (v234: day,
// time, service name; the address only when they are at more than one), the
// invoices already emailed to them (v234: number, date, total, paid or due,
// and the pay-online link only when that email carried it) and the
// business's five. Nothing else: no technician, notes, prices of jobs,
// photos, line items, other clients.
//
// Revoked, expired or made up: the standard refusal (with who to call when
// the link was real), exactly as ?t= does. Until 076 is applied there is no
// table, and every token gets the bare refusal.
// ---------------------------------------------------------------------------
const CLIENT_LINK_COLUMNS = 'id, org_id, client_id, token, expires_at, revoked_at, view_count';
// Named columns only; never *. org_id and client_id are read to be checked
// again in clientView() and are never returned.
// v234: and whether the client was told of each visit at its time: the two
// server stamps (migration 019) and the office's "Client has been told",
// which lives in the job's follow-up record (one number read out of it, not
// the record: client_told_for_at is follow_up->clientToldForAt).
// client_email says which invoices were emailed to this client
// (sentInvoices; v235 the ?t= path too, jobInvoice). Neither it nor name is
// returned.
const CLIENT_JOB_COLUMNS = 'id, org_id, client_id, address, job_type, service_name, inspection_date, inspection_ended_at, scheduled_at, scheduled_duration_mins, status, confirmation_sent_for_at, day_before_sent_for_at, client_told_for_at:follow_up->clientToldForAt, name, client_email';
// v234: the client's live acceptances of the inspection agreement, and the
// start each was for (one number out of what was presented). Not the name,
// signature, address, IP or device.
const CLIENT_AGREEMENT_COLUMNS = 'job_id, org_id, kind, superseded_at, agreed_for:presented->scheduledAt';
// v234: the invoices of the client's jobs that the server emailed to the
// client (v234 review, SEC-2: client_emailed_to / client_emailed_at, written
// only by send-report-email, migration 079). line_items only to total them
// here; client_email and client_emailed_to only to check the address;
// sent_changes only for when each change was made. None of those leaves.
// Until 079 is applied the read fails and no invoice is listed.
const CLIENT_INVOICE_COLUMNS = 'id, org_id, job_id, number, issue_date, due_date, property_address, line_items, gst_registered, status, xero_status, email_status, paid_at, square_status, square_public_url, sent_changes, client_email, client_emailed_to, client_emailed_at, pay_link_sent_at';
const columnMissing = (e: Row | null, col: string) => !!e && (e.code === '42703' || e.code === 'PGRST204' || /does not exist|could not find/i.test(String(e.message || '')))
  && String(e.message || '').includes(col);
// A client with more jobs than this (a large strata) shows the newest.
const CLIENT_MAX_JOBS_READ = 300;
const CLIENT_IN_CHUNK = 100;

const chunks = <T>(list: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

// ---------------------------------------------------------------------------
// v241: FREE TIMES WITH AN ORDER (migration 082), on the ?c= path.
//
// Only when the link has ordering switched on (081 orders_on) AND the
// business's owner switched time-picking on (082 organisations
// .order_times_on, off by default). The diary is read for THAT LINK's
// business only, and only when and who: a job's start, length and who it is
// given to; blocked-out time; who is on the team; the hours and services.
// Nothing about any job, client or person leaves: timesView() hands back
// start times per service and nothing else.
//
// A diary that cannot be read whole (an error, or more rows than are read)
// offers NO times rather than times that might clash. Every read is paged
// (v241 review R1-1: the server hands back at most 1000 rows a request, so a
// single read cut a busy diary short without saying so, and times were
// offered over real jobs). The GET's answer is kept for TIMES_KEEP_MS per
// link in this copy of the function, so opening the page again and again
// reads the diary at most twice a minute per link.
//
// The order's check (POST, timesChecker in client-booking.js) takes only a
// time this link was shown, refusing any other from the answer kept, with
// no read (v241 review R2-241-1/2: otherwise the order told free from busy
// for every half hour, and each refusal read the whole diary). A time that
// was shown is checked against the diary read fresh, at most
// FRESH_CHECKS_PER_MIN times a minute per link.
// ---------------------------------------------------------------------------
const TIMES_KEEP_MS = 30000;
const FRESH_CHECKS_PER_MIN = 6;
const timesKept = new Map<string, { at: number; state: Row }>();
const freshChecks = new Map<string, number[]>();
// A read already under way for a link: a burst of requests sent at once
// shares it rather than each reading the diary.
const timesReading = new Map<string, Promise<Row>>();

// { off: true } (switched off, or before 082), { unreadable: true }, or
// { services, diary }.
async function diaryFor(link: Row, now: number): Promise<Row> {
  const org = String(link.org_id);
  const { data: biz, error: bizError } = await admin.from('organisations')
    .select('order_times_on, working_hours, services, state, address')
    .eq('id', org)
    .maybeSingle();
  if (bizError) {
    // Before 082 (no such column): off.
    if (columnMissing(bizError as Row, 'order_times_on')) return { off: true };
    console.error('[client-portal] business read failed', bizError.message);
    return { unreadable: true };
  }
  if (!biz || biz.order_times_on !== true) return { off: true };
  // v255: the business's own clock and public holidays.
  const state = Places.stateOf(biz);
  const w = readWindowOf(now, Places.zoneOf(state));
  // The bookings the times are worked out around, every one, a page at a
  // time in a fixed order.
  const { rows: jobs, error: jobsError, tooMany: jobsTooMany } = await readPaged((from: number, to: number) => admin.from('jobs')
    .select('id, scheduled_at, scheduled_duration_mins, assigned_to')
    .eq('org_id', org)
    .gte('scheduled_at', w.jobsFrom)
    .lt('scheduled_at', w.jobsTo)
    .order('id')
    .range(from, to), BOOKING.maxJobsRead);
  if (jobsError) { console.error('[client-portal] diary read failed', jobsError.message); return { unreadable: true }; }
  if (jobsTooMany || !Array.isArray(jobs)) return { unreadable: true };
  const { rows: blocks, error: blocksError, tooMany: blocksTooMany } = await readPaged((from: number, to: number) => admin.from('unavailability')
    .select('id, person_email, starts_at, ends_at, repeat_weekly, deleted_at')
    .eq('org_id', org)
    .is('deleted_at', null)
    .or(`repeat_weekly.eq.true,ends_at.gt.${Math.floor(w.blocksFrom)}`)
    .order('id')
    .range(from, to), BOOKING.maxBlocksRead);
  if (blocksError) { console.error('[client-portal] blocked-out read failed', blocksError.message); return { unreadable: true }; }
  if (blocksTooMany || !Array.isArray(blocks)) return { unreadable: true };
  // Who jobs were given to in the weeks before: who only. Not read, or only
  // in part: fewer people doing jobs, which only ever offers fewer times.
  const { rows: recent, error: recentError } = await readPaged((from: number, to: number) => admin.from('jobs')
    .select('assigned_to')
    .eq('org_id', org)
    .gte('scheduled_at', w.recentFrom)
    .lt('scheduled_at', w.jobsFrom)
    .neq('assigned_to', '')
    .order('id')
    .range(from, to), BOOKING.maxRecentRead);
  if (recentError) console.error('[client-portal] team jobs read failed', recentError.message);
  // Who is on the team. Not read: one diary of every job, the strictest.
  const { data: team, error: teamError } = await admin.from('user_roles')
    .select('email')
    .eq('org_id', org)
    .limit(BOOKING.maxPeople * 4);
  if (teamError) console.error('[client-portal] team read failed', teamError.message);
  return {
    services: biz.services ?? null,
    diary: {
      jobs: jobsFrom(jobs),
      blocks: blocksFrom(blocks, w.blocksFrom, w.blocksTo, Places.zoneOf(state)),
      team: teamError ? [] : ((team || []) as Row[]).map((r) => String(r.email || '')),
      recent: recentError ? [] : ((recent || []) as Row[]).map((r) => String(r.assigned_to || '')),
      hours: hoursOf(biz.working_hours),
      state,
    },
  };
}

// The times for this link, read now: { off } | { unreadable } |
// { times, read }. Kept (without the diary) for the next TIMES_KEEP_MS.
async function timesNow(link: Row, ordering: Row, now: number): Promise<Row> {
  let state: Row;
  try {
    const d = await diaryFor(link, now);
    state = d.diary
      ? { times: timesView({ diary: d.diary, services: ordering.services, allServices: d.services, nowMs: now }), read: d }
      : (d.off === true ? { off: true } : { unreadable: true });
  } catch (e) {
    console.error('[client-portal] free times failed', (e as Error).message || 'unknown');
    state = { unreadable: true };
  }
  if (timesKept.size > 500) timesKept.clear();
  timesKept.set(String(link.id), { at: now, state: state.times ? { times: state.times } : state });
  return state;
}

// What this link was last shown, kept TIMES_KEEP_MS, else read now (once,
// however many ask at the same moment).
async function timesShown(link: Row, ordering: Row, now: number): Promise<Row> {
  const key = String(link.id);
  const kept = timesKept.get(key);
  if (kept && now - kept.at >= 0 && now - kept.at < TIMES_KEEP_MS) return kept.state;
  const reading = timesReading.get(key);
  if (reading) return reading;
  const read = timesNow(link, ordering, now).finally(() => timesReading.delete(key));
  timesReading.set(key, read);
  return read;
}

// { [serviceId]: [start, ...] } for this link, or null (none offered).
async function timesFor(link: Row, ordering: Row | null, now: number) {
  if (!ordering) return null;
  const s = await timesShown(link, ordering, now);
  return s && s.times ? s.times : null;
}

// At most FRESH_CHECKS_PER_MIN fresh reads a minute for one link's orders.
function freshCheckAllowed(link: Row, now: number) {
  const key = String(link.id);
  const recent = (freshChecks.get(key) || []).filter((t) => now - t >= 0 && now - t < 60000);
  if (recent.length >= FRESH_CHECKS_PER_MIN) { freshChecks.set(key, recent); return false; }
  recent.push(now);
  if (freshChecks.size > 500) freshChecks.clear();
  freshChecks.set(key, recent);
  return true;
}

// The order's check of a picked time (timesChecker, client-booking.js).
function timesCheckFor(link: Row, ordering: Row | null, now: number) {
  if (!ordering) return undefined;
  return timesChecker({
    nowMs: now,
    shown: () => timesShown(link, ordering, now),
    fresh: () => timesNow(link, ordering, now),
    allow: () => freshCheckAllowed(link, now),
  });
}

// ---------------------------------------------------------------------------
// v240: AN AGENT ORDERS AN INSPECTION (migration 081), POST portal.html?c=.
//
// Only for a link that works and that the owner switched ordering on for
// (client_links.orders_on). Every read and the one write are keyed on THAT
// LINK's business and client, never on anything in the request: a saved
// location is taken by its id from the client's own record, a service only
// from the business's orderable list (orderingView). takeOrder()
// (_shared/client-orders.js) checks and caps every field, hands back the
// order already made for a key it has seen (a double tap or a retry), and
// refuses more than 5 orders an hour or 15 a day per link, or 20 waiting
// per client.
//
// THE ONE THING IT WRITES: one row in client_orders (insert only; 081 grants
// this role nothing else on it). It never makes a job or holds a time, and
// the only thing it sends is the office's own new-order alert (v246, below):
// the office books the order as a normal job, or declines it. (v241:
// a time the agent picked is kept on the order as a request, checked free.)
// Nothing about the order is logged: only the database's own error message.
// The limits are held by the database too, in the same step as the insert
// (081 client_orders_keep, 'too-many'), so a burst sent at once cannot pass
// (v240 review R2-1). A booked order whose job was since deleted reads as
// not booked (v240 review R1-4; withJobsChecked).
// ---------------------------------------------------------------------------
// v241: and the time they asked for (082), never who was free then.
const ORDER_COLUMNS = 'id, org_id, client_id, link_id, request_key, site_id, address, unit, service_id, service_name, from_day, to_day, created_at, status, booked_job_id, decline_reason, requested_at';

// Booked orders whose job is no longer there (deleted in the office) are
// marked, so the agent is not told "Booked" for a visit that will not come.
// Only this business's jobs are looked at, by id; the ids never leave. A
// read that fails marks nothing.
async function withJobsChecked(org: string, rows: Row[]) {
  const ids = bookedJobIds(rows);
  if (!ids.length) return rows;
  const found = new Set<string>();
  for (const part of chunks(ids, CLIENT_IN_CHUNK)) {
    const { data, error } = await admin.from('jobs').select('id').eq('org_id', org).in('id', part);
    if (error) { console.error('[client-portal] order jobs read failed', error.message); return rows; }
    for (const j of (data || []) as Row[]) found.add(String(j.id));
  }
  return markJobsGone(rows, found) as Row[];
}

// The owner's switch and what may be ordered, or null (off, or before 081).
async function orderingFor(link: Row) {
  try {
    const { data: sw, error: swError } = await admin.from('client_links').select('orders_on').eq('id', link.id).maybeSingle();
    if (swError || !sw || sw.orders_on !== true) return null;
    const { data: client, error: clientError } = await admin.from('clients')
      .select('id, org_id, sites')
      .eq('id', String(link.client_id))
      .eq('org_id', String(link.org_id))
      .maybeSingle();
    if (clientError) console.error('[client-portal] client places read failed', clientError.message);
    const { data: org, error: orgError } = await admin.from('organisations')
      .select('services')
      .eq('id', String(link.org_id))
      .maybeSingle();
    if (orgError) { console.error('[client-portal] services read failed', orgError.message); return null; }
    return orderingView({ link, on: true, client: clientError ? null : client, services: org ? org.services : null });
  } catch (_e) {
    return null;
  }
}

async function ordersFor(link: Row, now: number) {
  const { data, error } = await admin.from('client_orders')
    .select(ORDER_COLUMNS)
    .eq('org_id', String(link.org_id))
    .eq('client_id', String(link.client_id))
    .order('created_at', { ascending: false })
    .limit(40);
  if (error) {
    if (!missingTable(error as Row)) console.error('[client-portal] client orders read failed', error.message);
    return [];
  }
  return ordersView({ link, rows: await withJobsChecked(String(link.org_id), (data || []) as Row[]), nowMs: now });
}

// v246 (audit OPS-7): a new order (or online booking request) emails the
// business's OWN office address one line, "A new order is waiting in
// Scope", with how many are waiting: no client, address or service in it.
// Only while the owner's switch is on, at most one every few minutes, inside
// the business's test mode and daily limit, and recorded in the send log
// (see _shared/order-alert.js). Never a client. Anything that goes wrong
// costs the alert, never the order: the agent's answer is already decided.
async function alertOfficeOfOrder(orgId: string) {
  try {
    const biz = await loadBusiness(admin, orgId, BUSINESS_ENV);
    const from = fromLine(biz, RESEND_FROM_ADDRESS);
    const plan = orderAlertPlan({ biz, tests: testListsFor(biz, TEST_ENV), configured: !!(RESEND_API_KEY && from) });
    if (!plan.send) return;
    const { count, error: countError } = await admin.from('client_orders').select('id', { count: 'exact', head: true })
      .eq('org_id', orgId).eq('status', 'waiting');
    const took = await takeSend(admin, { orgId, userId: null, kind: 'order_alert', channel: 'email', count: 1, automatic: true, gapMinutes: ORDER_ALERT_GAP });
    if (!took.ok) return;
    const words = orderAlertWords(countError ? null : count);
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from, to: [plan.to], subject: words.subject, text: words.text,
        html: emailShell({ business: biz, bodyHtml: words.html }),
        ...(biz.replyTo ? { reply_to: biz.replyTo } : {}),
      }),
    }).catch(() => null);
    await sendDone(admin, took.id, res && res.ok ? 'sent' : 'failed');
    if (!res || !res.ok) console.error('[client-portal] new-order alert refused by Resend', res ? res.status : 'no answer');
  } catch (_e) {
    console.error('[client-portal] new-order alert failed');
  }
}

async function handleClientOrder(req: Request) {
  const token = (new URL(req.url).searchParams.get('c') || '').trim();
  if (!CLIENT_TOKEN_RE.test(token)) return json(REFUSAL, 404);
  const { data: link, error } = await admin.from('client_links').select(CLIENT_LINK_COLUMNS).eq('token', token).maybeSingle();
  if (error) {
    if (missingTable(error as Row)) return json(REFUSAL, 404);
    console.error('[client-portal] client link read failed', error.message);
    return json({ error: 'unavailable', message: 'Something went wrong. Try again shortly.' }, 500);
  }
  if (!link) return json(REFUSAL, 404);
  const now = Date.now();
  const b = await loadBusiness(admin, String(link.org_id), BUSINESS_ENV).catch(() => null);
  const biz = { name: b ? b.name : '', phone: b ? (b.phone || '') : '' };
  // Turned off or ended: the standard refusal, with who to call.
  if (!linkUsable(link, now)) return json(b && b.fromRecord ? { ...REFUSAL, business: biz } : REFUSAL, 404);

  // Read as text first, so a huge body is refused before it is parsed.
  let body: Row = {};
  try {
    const raw = await req.text();
    if (raw.length > ORDER_LIMITS.body) return json({ error: 'bad-request', message: 'That was too long to send. Please shorten the notes.' }, 413);
    body = JSON.parse(raw) as Row;
  } catch {
    return json({ error: 'bad-request', message: 'Could not read that. Please try again.' }, 400);
  }

  const ordering = await orderingFor(link as Row);
  const org = String(link.org_id);
  const clientId = String(link.client_id);
  const store = {
    async findByKey(linkId: string, key: string) {
      const { data } = await admin.from('client_orders').select(ORDER_COLUMNS)
        .eq('link_id', linkId).eq('request_key', key).eq('org_id', org).eq('client_id', clientId).maybeSingle();
      return data || null;
    },
    async countSince(linkId: string, since: number) {
      const { count, error: e } = await admin.from('client_orders').select('id', { count: 'exact', head: true })
        .eq('link_id', linkId).gt('created_at', since);
      if (e) throw new Error(e.message);
      return count || 0;
    },
    async countWaiting(orgId: string, cId: string) {
      const { count, error: e } = await admin.from('client_orders').select('id', { count: 'exact', head: true })
        .eq('org_id', orgId).eq('client_id', cId).eq('status', 'waiting');
      if (e) throw new Error(e.message);
      return count || 0;
    },
    async insert(row: Row) {
      const { error: e } = await admin.from('client_orders').insert(row);
      if (!e) return { ok: true };
      if (String((e as Row).code) === '23505') return { duplicate: true };
      // 081's own count, under its lock (a burst sent at once).
      if (String((e as Row).code) === 'P0001' && /too-many/.test(String(e.message || ''))) return { tooMany: true };
      console.error('[client-portal] could not record an order', e.message);
      return { error: true };
    },
    async list(orgId: string, cId: string) {
      const { data } = await admin.from('client_orders').select(ORDER_COLUMNS)
        .eq('org_id', orgId).eq('client_id', cId).order('created_at', { ascending: false }).limit(40);
      return withJobsChecked(org, (data || []) as Row[]);
    },
  };
  try {
    const out = await takeOrder({
      link, body, ordering, biz, store, nowMs: now,
      newId: () => `co_${crypto.randomUUID().replace(/-/g, '')}`,
      // v241: a picked time, checked again (diaryFor above).
      times: timesCheckFor(link as Row, ordering, now),
    });
    // v246 (audit OPS-7): a NEW order tells the office. A retry of one
    // already taken (again) does not. Sent after the answer is decided, and
    // kept going past it where the server allows.
    if (out.status === 200 && out.body && (out.body as Row).again === false) {
      const alerting = alertOfficeOfOrder(org);
      // deno-lint-ignore no-explicit-any
      const runtime = (globalThis as any).EdgeRuntime;
      if (runtime && typeof runtime.waitUntil === 'function') runtime.waitUntil(alerting);
      else await alerting;
    }
    return json(out.body, out.status);
  } catch (e) {
    console.error('[client-portal] order failed', (e as Error).message || 'unknown');
    return json({ error: 'busy', message: 'Something went wrong. Please try again shortly.' }, 500);
  }
}

async function handleClientGet(req: Request) {
  const token = (new URL(req.url).searchParams.get('c') || '').trim();
  if (!CLIENT_TOKEN_RE.test(token)) return json(REFUSAL, 404);
  const unavailable = () => json({ error: 'unavailable', message: 'Something went wrong. Try again shortly.' }, 500);

  const { data: link, error } = await admin.from('client_links').select(CLIENT_LINK_COLUMNS).eq('token', token).maybeSingle();
  if (error) {
    if (missingTable(error as Row)) return json(REFUSAL, 404);
    console.error('[client-portal] client link read failed', error.message);
    return unavailable();
  }
  if (!link) return json(REFUSAL, 404);
  const now = Date.now();
  if (!linkUsable(link, now)) {
    let who: { name: string; phone: string } | null = null;
    try {
      const b = await loadBusiness(admin, link.org_id, BUSINESS_ENV);
      if (b && b.fromRecord) who = { name: b.name, phone: b.phone || '' };
    } catch (_e) { who = null; }
    return json(who ? { ...REFUSAL, business: who } : REFUSAL, 404);
  }
  const org = String(link.org_id);
  const clientId = String(link.client_id);
  const biz = await loadBusiness(admin, org, BUSINESS_ENV);

  const { data: jobs, error: jobsError } = await admin.from('jobs')
    .select(CLIENT_JOB_COLUMNS)
    .eq('org_id', org)
    .eq('client_id', clientId)
    .order('updated_at', { ascending: false })
    .limit(CLIENT_MAX_JOBS_READ);
  if (jobsError) {
    console.error('[client-portal] client jobs read failed', jobsError.message);
    return unavailable();
  }
  const jobIds = (jobs || []).map((j: Row) => String(j.id));

  // The per-job links that are live now, of this business, for these jobs.
  // clientView() lists only those already opened (view_count, last_seen_at):
  // a row on its own is no proof the link ever reached the client.
  const access: Row[] = [];
  for (const part of chunks(jobIds, CLIENT_IN_CHUNK)) {
    const { data, error: accessError } = await admin.from('client_access')
      .select('token, job_id, org_id, expires_at, revoked_at, created_at, view_count, last_seen_at')
      .eq('org_id', org)
      .in('job_id', part)
      .is('revoked_at', null)
      .gt('expires_at', now);
    if (accessError) {
      console.error('[client-portal] client job links read failed', accessError.message);
      return unavailable();
    }
    access.push(...((data || []) as Row[]));
  }

  // Whether each shared job's report is signed: one yes/no each.
  const reports: Row[] = [];
  const sharedIds = [...new Set(access.map((a) => String(a.job_id)))];
  for (const part of chunks(sharedIds, CLIENT_IN_CHUNK)) {
    const { data, error: reportError } = await admin.from('reports').select('job_id, finalized_at').eq('org_id', org).in('job_id', part);
    if (reportError) { console.error('[client-portal] client reports read failed', reportError.message); break; }
    reports.push(...((data || []) as Row[]));
  }

  // Quotes sent with a link, of this business and client. Before 075 there
  // are none.
  let quotes: Row[] = [];
  {
    const { data, error: quoteError } = await admin.from('quotes')
      .select(`${QUOTE_COLUMNS}, client_id`)
      .eq('org_id', org)
      .eq('client_id', clientId)
      .not('link_token', 'is', null)
      .is('removed_at', null)
      .order('updated_at', { ascending: false })
      .limit(100);
    if (quoteError) {
      if (!missingTable(quoteError as Row)) console.error('[client-portal] client quotes read failed', quoteError.message);
    } else quotes = (data || []) as Row[];
  }

  // v234: the inspection agreements accepted for the visits still to come,
  // of this business. One that cannot be read tells nothing (the visit
  // waits for another proof); it never stops the page.
  // v236 review (F1): and for any job not finished yet, whose booked start
  // may stand in for its date in the Reports list (sharedJobs), so a time
  // told only by the agreement still dates it once the visit has started.
  const agreements: Row[] = [];
  const comingIds = (jobs || [])
    .filter((j: Row) => (String(j.status || 'new') === 'new' && Number(j.scheduled_at) > now - 86400000) || (j.scheduled_at != null && !j.inspection_ended_at))
    .map((j: Row) => String(j.id));
  for (const part of chunks(comingIds, CLIENT_IN_CHUNK)) {
    const { data, error: agreeError } = await admin.from('client_acceptances')
      .select(CLIENT_AGREEMENT_COLUMNS)
      .eq('org_id', org)
      .eq('kind', 'agreement')
      .is('superseded_at', null)
      .in('job_id', part);
    if (agreeError) { console.error('[client-portal] client agreements read failed', agreeError.message); break; }
    agreements.push(...((data || []) as Row[]));
  }

  // v234: the invoices of these jobs that were emailed, of this business.
  // One that cannot be read leaves the list empty; it never stops the page.
  const invoices: Row[] = [];
  for (const part of chunks(jobIds, CLIENT_IN_CHUNK)) {
    const { data, error: invoiceError } = await admin.from('invoices').select(CLIENT_INVOICE_COLUMNS)
      .eq('org_id', org)
      .in('job_id', part)
      .not('client_emailed_at', 'is', null)
      .order('client_emailed_at', { ascending: false })
      .limit(200);
    if (invoiceError) {
      if (!columnMissing(invoiceError, 'client_emailed')) console.error('[client-portal] client invoices read failed', invoiceError.message);
      invoices.length = 0;
      break;
    }
    invoices.push(...((data || []) as Row[]));
  }

  const view = clientView({ link, business: biz, jobs: jobs || [], access, reports, quotes, agreements, invoices, nowMs: now });
  if (!view) return json(REFUSAL, 404);

  // v240: ordering (only when the owner switched it on for this link) and
  // this client's own orders. Neither ever stops the page.
  const ordering = await orderingFor(link as Row);
  const orders = await ordersFor(link as Row, now);
  // v241: the free times to pick from, when the owner offers them. Start
  // times only (timesFor above).
  const times = await timesFor(link as Row, ordering, now);

  // Best effort, as ?t= does: a counter that fails never stops the page.
  admin.from('client_links')
    .update({ last_seen_at: now, view_count: (Number(link.view_count) || 0) + 1 })
    .eq('id', link.id)
    .then(() => {}, (e: unknown) => console.warn('[client-portal] could not stamp client link view', e));

  // v246 (audit PROD-2): how to pay, only when an invoice listed is owed.
  // deno-lint-ignore no-explicit-any
  const owed = (view.invoices || []).some((i: any) => i && (i.state === 'due' || i.state === 'overdue'));
  const pay = owed ? paymentView(await loadPayment(admin, org)) : null;

  return json({ ...view, timeZone: biz.timeZone, pay, ordering, orders, times });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  // v232: ?c= alone is one client's link. A request carrying ?t= or ?q= goes
  // on exactly as before. v240: POST is an order (handleClientOrder), the
  // only write on this path besides its counter.
  {
    const p = new URL(req.url).searchParams;
    if (p.has('c') && !p.has('t') && !p.has('q')) {
      if (req.method === 'GET') return handleClientGet(req);
      if (req.method === 'POST') return handleClientOrder(req);
      return json({ error: 'bad-request', message: 'Not supported.' }, 405);
    }
  }
  // v230: ?q= is a stand-alone quote. Anything with ?t= goes on as before.
  if (new URL(req.url).searchParams.has('q')) {
    if (req.method === 'POST') return handleQuotePost(req);
    if (req.method === 'GET') return handleQuoteGet(req);
    return json({ error: 'bad-request', message: 'Not supported.' }, 405);
  }
  if (req.method === 'POST') {
    // Read from a copy, so handleAccept can still read the original itself.
    const body = (await req.clone().json().catch(() => ({}))) as Row;
    if (body && str(body.action) === 'agree') return handleAgree(req, body);
    return handleAccept(req);
  }
  if (req.method === 'GET') return handleGet(req);
  return json({ error: 'bad-request', message: 'Not supported.' }, 405);
});
