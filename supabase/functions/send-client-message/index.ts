// Automated client messages — booking confirmation, day-before reminder, and
// "your report is ready". One function for all of them, because they share
// every part that matters: who may trigger a send, who is allowed to receive
// one, and what has to be true before anything leaves.
//
// THE CENTRAL DESIGN DECISION: THE CALLER NEVER NAMES THE RECIPIENT.
// A caller sends a job id. This function reads client_email from that row
// itself. That is the whole reason the request shape looks the way it does,
// and it is not negotiable — the moment an address is an input, any bug,
// stale build, or tampered request can point a client's name, address and
// service history at somewhere it should never go. Compare send-report-email,
// which takes recipientEmail directly: that is acceptable only because a
// technician is looking at the screen and typed it. Nobody is watching these.
//
// OPT-OUT IS CHECKED HERE, NOT IN THE APP.
// jobs.comms_opt_out suppresses every automated send, transactional ones
// included. A client who says "stop emailing me" means all of it, and a rule
// with an exception list is a rule somebody gets wrong later. Manual sends by
// a technician still work; this only governs what happens with no human in
// the loop.
//
// AUSTRALIAN SPAM ACT 2003.
// Two categories, treated differently on purpose:
//   - booking_confirmation, day_before, report_ready are TRANSACTIONAL. The
//     client booked a service; telling them when it is happening is not a
//     commercial message. Sender identification is included anyway, because
//     an email that does not say plainly who sent it is a bad email.
//   - due_reminder is COMMERCIAL. It solicits a booking. It carries full
//     sender identification and a functional unsubscribe: a List-Unsubscribe
//     header and a visible line, both pointing at a mailto. A mailto is a
//     valid unsubscribe facility and needs no public endpoint, which matters
//     because a public endpoint is another thing to secure and keep running.
//
// THE DAY-BEFORE REMINDER GOES BY SMS.
// An email reminder competes with everything else in an inbox on the one
// evening it has to be read. A text does not. So once a texting account is
// configured this kind switches channel; until then it keeps going by email,
// which makes turning it on a switch rather than a cutover. The wording is
// split five ways by what the visit actually is — an inspection needs the
// roof void and subfloor, a station round needs the side gate and nobody
// home, a spray needs the benches clear — because instructions that do not
// match the visit get ignored, and then the van arrives to no access.
// See _shared/reminder-sms.js; the suite covers the wording.
//
// Required secrets:
//   RESEND_API_KEY, RESEND_FROM_ADDRESS   (already set for send-report-email)
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
// Required only for SMS. Absent, day_before quietly stays on email:
//   CLICKSEND_USERNAME, CLICKSEND_API_KEY
// Optional, for SMS:
//   SMS_SENDER_ID      up to 11 characters, shown as the sender. v246 (audit
//                      PROD-1): the earliest business's only; every business
//                      sets its own in Settings > Business details (sms_name).
// Optional, test mode (see _shared/allow-list.js): when set, ONLY these get
// messages. v246: every business also has its own test mode in Settings >
// Business details; while that is off, these still apply (testListsFor).
//   SMS_ALLOWED_NUMBERS      comma-separated mobiles
//   EMAIL_ALLOWED_ADDRESSES  comma-separated email addresses
// Optional, the portal page for the agreement link in sweeps (v120):
//   PORTAL_URL
//
// WHO IS SENDING comes from the business's own record (the organisations row
// you edit under Business in the app) — name, ABN, address, phone and email —
// read per job by _shared/business.js. There is nothing to set for it.
// These secrets still work, but ONLY to fill a field the record leaves blank,
// the record wins whenever it says something, and (v246) only for the
// earliest business on the project, the one they were set for:
//   BUSINESS_NAME, BUSINESS_SMS_NAME, BUSINESS_ABN, BUSINESS_PHONE,
//   BUSINESS_ADDRESS, BUSINESS_REPLY_TO

import { twoStepDone, TWO_STEP_REFUSAL } from '../_shared/access.js';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
// Shared with tests/run-tests.js, which dynamic-imports this same file in a
// browser. The wording a client reads and the rule for what counts as a
// textable number are covered by the suite rather than living only here,
// where nothing on this machine can run them.
import { composeReminder } from '../_shared/reminder-sms.js';
import '../_shared/availability.js';
import { isNumberOptedOut } from '../_shared/sms-inbound.js';
// The timing rules for the annual re-inspection reminder, which used to live
// in a second function of their own. See _shared/due-reminder.js.
import { BUSINESS_UNREAD, NO_BUSINESS_EMAIL, fromLine, loadBusiness } from '../_shared/business.js';
// v246 (audit SEC-8): every send is counted and recorded first, inside the
// daily limits (migration 085 send_log / take_send).
import { sendDone, takeSend } from '../_shared/send-log.js';
// The frame every client email shares (v196): colour bar, name, contact line.
import { emailShell } from '../_shared/email-shell.js';
// v220: two emails, at 9 and 11 months, for general pest and termite
// inspection clients who have not rebooked. dueReminderStep says which one
// (if any) is due; remindedDocument and rebookedBy say who gets them at all.
import {
  dueReminderStep, needsAPhoneCall as stillNotRebooked, remindedDocument, rebookedBy, sydneyDayStart, clientOptedOut,
} from '../_shared/due-reminder.js';
// Which jobs start with the inspection agreement (migration 034).
import { needsAgreement } from '../_shared/agreement.js';
// Test mode: the only numbers and addresses messages may go to, when on.
// v246 (audit PROD-1): each business's own (biz.tests, from testListsFor);
// the old secrets below hold every business whose own test mode is off.
import { emailAllowed, numberAllowed, testListsFor } from '../_shared/allow-list.js';
const TEST_ENV = {
  SMS_ALLOWED_NUMBERS: Deno.env.get('SMS_ALLOWED_NUMBERS') || '',
  EMAIL_ALLOWED_ADDRESSES: Deno.env.get('EMAIL_ALLOWED_ADDRESSES') || '',
};

// Reasons a job was skipped that are NOT something for a person to act on.
// The skipped list is a call list — a landline, a missing mobile, a typo in an
// email — so a job that is simply not due yet, or not on an annual cycle, must
// not land on it. 'already-sent' is the dedupe working, not a failure.
const NOT_WORTH_CHASING = new Set([
  'already-sent', 'too-early', 'not-an-annual-cycle', 'no-due-date',
  // Somebody who has asked us to stop is the opposite of a client to ring.
  'opted-out',
  // v220 reminder emails. Past due: the stillDue list is the call list for
  // them. Rebooked, not a pest service or inspection, or waiting for the
  // second email's time: nothing to chase.
  'past-due', 'rebooked', 'not-general-pest-or-inspection', 'too-early-for-second', 'too-soon-after-first',
  'follow-up-stopped',
  // v220 review: on a repeat plan, which books the next visit itself.
  'on-a-plan',
  // Test mode is on and this client is not on the list: nothing to chase.
  'not-on-test-list',
]);

// Read as "string or empty", never with a non-null assertion. The assertion
// does not check anything at runtime — it only stops the compiler asking — so
// a missing secret used to surface as "Cannot read properties of undefined
// (reading 'replace')" from somewhere deep in the send, which tells whoever
// is reading it nothing at all. missingSecrets() below turns the same
// situation into a sentence naming the variable to set.
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') || '';
const RESEND_FROM_ADDRESS = Deno.env.get('RESEND_FROM_ADDRESS') || '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

// SMS. Deliberately NOT in missingSecrets() — every other kind of message
// still works without these, and a business that has not set up a texting
// account should get its day-before reminders refused with a sentence saying
// so, not have the whole function refuse to start.
const CLICKSEND_USERNAME = Deno.env.get('CLICKSEND_USERNAME') || '';
const CLICKSEND_API_KEY = Deno.env.get('CLICKSEND_API_KEY') || '';
// What shows up as the sender. Australian carriers allow an alphanumeric
// sender ID of up to 11 characters, which is why a full business name does
// not fit. A client who cannot tell who texted them deletes it.
//
// EMPTY BY DEFAULT, and that is deliberate. An alphanumeric sender ID has to
// be registered with the provider before it will carry anything, and a new
// account has none — so a hardcoded default would have every message
// rejected by a service that was set up correctly, which is about the worst
// first impression a feature can make. Left unset, no `from` is sent at all
// and the provider uses a working number of its own. The message names the
// business in its first three words either way, so nothing is lost while
// this is blank.
// v246 (audit PROD-1): read per business (biz.smsFrom): the business's own
// sender name, or this secret for the earliest business only.
// The name inside the message. Separate from BUSINESS_NAME because every
// character is paid for: "Arcadian Pest Solutions" is 23 of the 306 a
// two-part message gets, and "Arcadian Pest" says the same thing.

const SMS_CONFIGURED = !!(CLICKSEND_USERNAME && CLICKSEND_API_KEY);

function missingSecrets(): string[] {
  return Object.entries({
    RESEND_API_KEY, RESEND_FROM_ADDRESS,
    SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_KEY,
  }).filter(([, v]) => !v).map(([k]) => k);
}

// WHO IS SENDING is read from the business's own record (organisations), per
// job, by loadBusiness — not from these. They remain only as a fallback for a
// field the record leaves blank, so a deployment that already set them keeps
// working. See _shared/business.js for the precedence and the reasons.
const BUSINESS_ENV = {
  BUSINESS_NAME: Deno.env.get('BUSINESS_NAME') || '',
  BUSINESS_SMS_NAME: Deno.env.get('BUSINESS_SMS_NAME') || '',
  BUSINESS_ABN: Deno.env.get('BUSINESS_ABN') || '',
  BUSINESS_PHONE: Deno.env.get('BUSINESS_PHONE') || '',
  BUSINESS_ADDRESS: Deno.env.get('BUSINESS_ADDRESS') || '',
  BUSINESS_REPLY_TO: Deno.env.get('BUSINESS_REPLY_TO') || '',
  SMS_SENDER_ID: Deno.env.get('SMS_SENDER_ID') || '',
};

// v255: a business's state and clock (availability.js).
// deno-lint-ignore no-explicit-any
const Places = (globalThis as any).Availability;

type Biz = {
  timeZone: string;
  name: string; smsName: string; abn: string; phone: string;
  email: string; replyTo: string; address: string; fromRecord: boolean;
  logo: string; colour: string;
  // v246 (audit PROD-1): who texts show as from, whether the row was read,
  // and this business's test lists (testListsFor).
  smsFrom: string; readOk: boolean; first: boolean;
  tests: { on: boolean; email: Set<string> | null; sms: Set<string> | null };
};

// The business a message is sent for, with its own test lists (v246).
async function businessFor(orgId: string | null): Promise<Biz> {
  const b = await loadBusiness(admin, orgId, BUSINESS_ENV) as unknown as Biz;
  b.tests = testListsFor(b, TEST_ENV);
  return b;
}

// v246: the reasons a whole send is refused for the business rather than for
// one client. Said to the person (comms.js REFUSALS), never put on a call list.
function businessRefusal(biz: Biz, sms: boolean): string | null {
  if (!biz.readOk) return 'business-unread';
  if (!sms && !biz.replyTo) return 'no-business-email';
  return null;
}
const LIMIT_REASON: Record<string, string> = { user: 'send-limit-user', business: 'send-limit-business' };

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

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const TRANSACTIONAL = new Set(['booking_confirmation', 'day_before', 'report_ready']);
const COMMERCIAL = new Set(['due_reminder']);
const ALL_KINDS = new Set([...TRANSACTIONAL, ...COMMERCIAL]);

// ---------------------------------------------------------------- text ---

// Pulls the bare address out of either "Name <a@b.com>" or a plain "a@b.com".
// Returns '' rather than throwing when handed nothing, because the caller
// decides what a missing address means — for a commercial message it is fatal,
// everywhere else it is simply unused.
function bareAddress(from: string): string {
  const match = /<([^>]+)>/.exec(from || '');
  return (match ? match[1] : (from || '')).trim();
}

function esc(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// v255: both on the business's own clock.
function whenText(epochMs: number | null, timeZone: string): string {
  if (!epochMs) return '';
  return new Date(epochMs).toLocaleString('en-AU', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone,
  });
}

function dateText(epochMs: number | null, timeZone: string): string {
  if (!epochMs) return '';
  return new Date(epochMs).toLocaleDateString('en-AU', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone,
  });
}

// Sender identification (required on a commercial message, carried on every
// message) is drawn by _shared/email-shell.js from the same business record.

function unsubscribeBlock(unsubMailto: string): string {
  return `<p style="font-size:12px;color:#6b767e;line-height:1.5;margin:8px 0 0">
      Don't want reminders like this? <a href="${esc(unsubMailto)}"
      style="color:#6b767e">Unsubscribe</a> and we'll stop sending them.
    </p>`;
}

type JobRow = {
  id: string;
  name: string | null;
  address: string | null;
  client_email: string | null;
  client_phone: string | null;
  scheduled_at: number | null;
  next_due_at: number | null;
  job_type: string | null;
  // Which of the five things Arcadian turns up to do this is. It decides the
  // access instructions in the reminder, which are different for an
  // inspection, a spray, a station round and a treatment.
  preferred_document_type: string | null;
  recurring_from_id: string | null;
  comms_opt_out: boolean | null;
  // Added by migration 012. Null on jobs older than it, which is treated as
  // "not an annual cycle" rather than assumed — see _shared/due-reminder.js.
  reinspection_interval_months: number | null;
  reminder_sent_for_due_at: number | null;
  org_id: string | null;
  // Migration 046: the chase on this property. Only stoppedAt is read here:
  // a customer offboarded in the app is not reminded that they are due.
  follow_up: { stoppedAt?: number } | null;
  // v220 (migration 069), read only by the reminder-email sweep
  // (DUE_JOB_COLUMNS): the second email's stamp and when the last one went.
  reminder2_sent_for_due_at?: number | null;
  reminder_last_sent_at?: number | null;
  client_id?: string | null;
  status?: string | null;
  created_at?: number | null;
  inspection_ended_at?: number | null;
  recurrence_months?: number | null;
};

// v220: which reminder email, and for which kind of visit. Only the
// due_reminder kind has one.
type DueEmail = { step: 1 | 2; document: string };

function serviceLabel(jobType: string | null): string {
  return jobType === 'pest_treatment' ? 'pest treatment' : 'termite inspection';
}

// v220: the 9 and 11 month reminder emails, worded for the visit they follow.
// A general pest client is due for a yearly treatment; a termite inspection
// client for the yearly inspection the Australian Standard recommends for
// most homes. No warranty sentence for pest: a spray has no termite warranty.
// The second email is short: a quick reminder, nothing new to say.
function composeDueReminder(job: JobRow, biz: Biz, due: DueEmail): { subject: string; body: string } {
  const greeting = job.name ? `Hi ${esc(job.name)},` : 'Hi,';
  const where = job.address ? ` at ${esc(job.address)}` : '';
  const when = `<strong>${esc(dateText(job.next_due_at, biz.timeZone))}</strong>`;
  const pest = due.document === 'general_pest';
  const what = pest ? 'yearly pest treatment' : 'yearly termite inspection';
  const book = 'Reply to this email or give us a call and we\'ll book a time that suits you.';
  if (due.step === 2) {
    return {
      subject: `A quick reminder: your ${what} — ${biz.name}`,
      body: `<p>${greeting}</p>
          <p>A quick reminder that your ${what}${where} is due around ${when}.</p>
          <p>${book}</p>`,
    };
  }
  if (pest) {
    return {
      subject: `Your yearly pest treatment is coming up — ${biz.name}`,
      body: `<p>${greeting}</p>
          <p>Your yearly pest treatment${where} is due around ${when}.</p>
          <p>Treating once a year keeps cockroaches, spiders and ants from settling back in.
          ${book}</p>`,
    };
  }
  return {
    subject: `Your yearly termite inspection is coming up — ${biz.name}`,
    body: `<p>${greeting}</p>
          <p>Your next termite inspection${where} is due around ${when}.</p>
          <p>The Australian Standard for termite management (AS 3660.2) recommends an
          inspection at least once a year for most homes, and more often where the risk
          is higher. Regular inspections find termite activity early, while it's easier
          and cheaper to deal with. If your home has a termite barrier or bait system,
          its warranty usually depends on these inspections too.</p>
          <p>${book}</p>`,
  };
}

function compose(kind: string, job: JobRow, biz: Biz, due: DueEmail | null = null): { subject: string; body: string } {
  if (kind === 'due_reminder' && due) return composeDueReminder(job, biz, due);
  const greeting = job.name ? `Hi ${esc(job.name)},` : 'Hi,';
  const where = job.address ? ` at ${esc(job.address)}` : '';
  const service = serviceLabel(job.job_type);

  switch (kind) {
    case 'booking_confirmation':
      return {
        subject: `Your ${service} is booked — ${biz.name}`,
        body: `<p>${greeting}</p>
          <p>Your ${service}${where} is booked for
          <strong>${esc(whenText(job.scheduled_at, biz.timeZone))}</strong>.</p>
          <p>Someone needs to be home to let us in, and it helps if we can get
          to the meter box, the subfloor access and under the sinks.</p>
          <p>If that time no longer suits, reply to this email or give us a call
          and we'll move it.</p>`,
      };

    case 'day_before':
      return {
        subject: `Reminder: we're coming tomorrow — ${biz.name}`,
        body: `<p>${greeting}</p>
          <p>Just a reminder that we're booked for your ${service}${where}
          <strong>tomorrow, ${esc(whenText(job.scheduled_at, biz.timeZone))}</strong>.</p>
          <p>Please make sure we can get to the meter box, the subfloor access
          and under the sinks, and that any pets are secured.</p>
          <p>If something has come up, reply to this email or call us.</p>`,
      };

    case 'report_ready':
      return {
        subject: `Your ${service} report — ${biz.name}`,
        body: `<p>${greeting}</p>
          <p>Your ${service} report${where} is finished and attached to a
          separate email from us.</p>
          <p>If anything in it isn't clear, reply and we'll talk you through it.</p>`,
      };

    case 'due_reminder':
      // Always handed which email it is (above). Without that, the first
      // email for the job's own kind.
      return composeDueReminder(job, biz, {
        step: 1, document: job.job_type === 'pest_treatment' ? 'general_pest' : 'timber_pest_inspection',
      });

    default:
      throw new Error(`Unknown message kind: ${kind}`);
  }
}

// --------------------------------------------------------------- guards ---

// Dedupe is per-kind and keyed on what the message is ABOUT, not on when it
// was sent. A rescheduled job has a different scheduled_at, so it correctly
// earns a fresh confirmation; a technician saving the same job twice does not.
function alreadySentColumn(kind: string): string | null {
  if (kind === 'booking_confirmation') return 'confirmation_sent_for_at';
  if (kind === 'day_before') return 'day_before_sent_for_at';
  // v220: due_reminder has two stamps (reminder_sent_for_due_at for the
  // first email, reminder2_sent_for_due_at for the second), and both are
  // CLAIMED before the email goes (claimReminder), not stamped after it.
  return null; // report_ready is sent once per finalize, guarded by the caller
}

function subjectValue(kind: string, job: JobRow): number | null {
  if (kind === 'due_reminder') return job.next_due_at;
  return job.scheduled_at;
}

// Returns a reason string when the job must NOT be emailed, or null when it may.
// The day-before reminder goes out as a text once a texting account is set
// up, because that is what gets read the evening before a visit. Until those
// secrets exist it keeps going by email exactly as it did, so setting this up
// is a switch that gets thrown rather than a feature that has to land all at
// once. Nothing else ever goes by SMS: a report is an attachment, and a
// booking confirmation is sent while the technician is standing there.
function isSmsKind(kind: string): boolean {
  return kind === 'day_before' && SMS_CONFIGURED;
}

// Everybody in this business who has texted STOP, as normalised numbers.
//
// Keyed by NUMBER rather than read off the job, because jobs.comms_opt_out is
// per job and a new job starts false: a client who texted STOP would be texted
// again the moment they booked their next visit. See migration 032.
//
// FAILS CLOSED. If the list cannot be read, this throws and nothing is sent. The
// alternative — carry on without it — turns a database hiccup into texts going
// to people who asked us to stop, and nobody would know it had happened.
async function optedOutNumbers(orgId: string | null): Promise<Set<string>> {
  if (!orgId) return new Set();
  const { data, error } = await admin.from('comms_opt_outs').select('phone_e164').eq('org_id', orgId);
  if (error) throw new Error(`Could not read the opt-out list, so nothing was sent: ${error.message}`);
  // PostgREST silently stops at 1000 rows (max_rows in config.toml). A list that
  // long is far past anything a business this size produces, and a truncated
  // one would let the rest through unnoticed — so it refuses instead.
  if ((data || []).length >= 1000) {
    throw new Error('The opt-out list is too long to check safely, so nothing was sent.');
  }
  return new Set((data || []).map((r) => String((r as { phone_e164: string }).phone_e164)));
}

function refuse(kind: string, job: JobRow, now: number, biz: Biz, optedOut: Set<string>): string | null {
  if (!job) return 'job-not-found';
  if (job.comms_opt_out) return 'opted-out';
  // The same person on a different job, or on one the flag never reached.
  if (isNumberOptedOut(job.client_phone, optedOut)) return 'opted-out';

  // The reminder emails are the only kind that nothing a technician just did
  // sets off. They go only through their own sweep (sweepDueReminders), which
  // has the timing, the kind of visit, the rebooked check and the claim.
  if (kind === 'due_reminder') return 'sweep-only';

  if (isSmsKind(kind)) {
    // A mobile, not an email address, is what has to be on file. The refusal
    // reason distinguishes a landline from a typo, because they mean
    // different things to whoever works through the list afterwards: one is
    // fixable, the other is a client who will always need a phone call.
    const composed = composeReminder({ businessName: biz.smsName, timeZone: biz.timeZone, job });
    if (!composed.sendable) return composed.reason as string;
    if (!numberAllowed(composed.to, biz.tests.sms)) return 'not-on-test-list';
  } else {
    const to = (job.client_email || '').trim();
    if (!to) return 'no-email-on-file';
    if (!EMAIL_PATTERN.test(to)) return 'email-not-valid';
    if (!emailAllowed(to, biz.tests.email)) return 'not-on-test-list';
  }

  const col = alreadySentColumn(kind);
  if (col) {
    const about = subjectValue(kind, job);
    if (about == null) return 'nothing-to-send-about';
    if ((job as unknown as Record<string, unknown>)[col] === about) return 'already-sent';
  }
  return null;
}

// Marking the job and recording the message, shared by both channels so the
// two can never drift.
//
// org_id is set from the job explicitly. It used to be left to the column
// default, which is public.my_org_id() — and that reads auth.uid(), which is
// null on the service_role key this function runs under. So every row this
// function has ever written landed with a null org_id and belonged to nobody,
// which is exactly the orphan count migration 023 tells you to go and check.
async function markSentAndLog(
  kind: string,
  job: JobRow,
  triggeredBy: string | null,
  entry: { channel: string; recipient: string; subject?: string | null; segments?: number | null; providerId?: string | null },
) {
  // The job is marked BEFORE the row is written. If the insert fails, the
  // worst case is a message that is not in the log, which is a reporting gap.
  // The other order risks sending the same reminder again tomorrow, which the
  // client experiences directly.
  let stamped = true;
  const col = alreadySentColumn(kind);
  if (col) {
    const { error: stampError } = await admin.from('jobs').update({ [col]: subjectValue(kind, job) }).eq('id', job.id);
    if (stampError) {
      // THE MESSAGE HAS ALREADY GONE. If this stamp cannot be saved, the next
      // sweep finds the job unstamped and sends the same reminder again. This
      // used to be unchecked, so a missing grant on jobs would have meant every
      // client texted a second time, every day, with nothing anywhere saying so.
      // The caller is told, and a sweep stops rather than repeat it for the
      // next client (whose stamp will fail for the same reason).
      stamped = false;
      console.error('[send-client-message] SENT BUT NOT RECORDED, this client would be messaged again:',
        job.id, stampError.code, stampError.message);
    }
  }

  const { error: logError } = await admin.from('client_messages').insert({
    id: crypto.randomUUID(),
    job_id: job.id,
    org_id: job.org_id ?? null,
    kind,
    channel: entry.channel,
    recipient: entry.recipient,
    subject: entry.subject ?? null,
    segments: entry.segments ?? null,
    sent_at: Date.now(),
    provider_id: entry.providerId ?? null,
    status: 'sent',
    triggered_by: triggeredBy,
  });
  // A reporting gap, not a repeat: the stamp above is what prevents a re-send.
  if (logError) {
    console.error('[send-client-message] sent, but not written to the log:', job.id, logError.code, logError.message);
  }
  return { stamped };
}

// A recurring program books a NEW job for each visit and links it back with
// recurring_from_id, so the last visit's report hangs off the parent rather
// than off the job being reminded about. Both are looked up, newest first —
// it is the only way to tell a rodent round from a spray, and getting it
// wrong means texting somebody spray instructions for a bait station visit.
async function lastReportFor(job: JobRow): Promise<Record<string, unknown> | null> {
  const row = job as unknown as Record<string, unknown>;
  const ids = [job.id, row.recurring_from_id].filter(Boolean) as string[];
  if (!ids.length) return null;

  const { data, error } = await admin
    .from('reports')
    .select('job_id, sections, document_type, updated_at')
    .in('job_id', ids)
    .order('updated_at', { ascending: false })
    .limit(1);

  if (error) {
    // Not fatal, on purpose. Without it the wording falls back to general
    // pest, which is wrong for a rodent round and still far better than
    // sending nothing at all.
    console.warn('[send-client-message] could not read the last report:', error.message);
    return null;
  }
  return (data && data[0]) || null;
}

async function sendSmsOne(kind: string, job: JobRow, triggeredBy: string | null, biz: Biz, automatic = false) {
  const lastReport = await lastReportFor(job);
  const composed = composeReminder({ businessName: biz.smsName, timeZone: biz.timeZone, job, lastReport });
  if (!composed.sendable) {
    // refuse() already asked this question. Reaching here means the row
    // changed underneath us between the check and the send.
    return { jobId: job.id, kind, sent: false, reason: composed.reason };
  }

  const message: Record<string, unknown> = {
    source: 'scope',
    to: composed.to,
    body: composed.text,
    custom_string: job.id,
  };
  // Only sent when one has actually been registered. An unregistered sender
  // ID is refused outright by the carrier, so an empty string here would be
  // worse than no field at all.
  // v246 (audit PROD-1): the business's own sender name (Settings > Business
  // details), or for the earliest business the old SMS_SENDER_ID secret.
  if (biz.smsFrom) message.from = biz.smsFrom;
  // Checked again at the last moment, in case anything ever reaches here
  // without going through refuse() first.
  if (!numberAllowed(composed.to, biz.tests.sms)) return { jobId: job.id, kind, sent: false, reason: 'not-on-test-list' };
  // v246 (audit SEC-8): counted and recorded before it goes.
  const took = await takeSend(admin, { orgId: job.org_id, userId: triggeredBy, kind, channel: 'sms', count: 1, jobId: job.id, automatic });
  if (!took.ok) return { jobId: job.id, kind, sent: false, reason: LIMIT_REASON[took.reason] || 'send-limit-unchecked' };

  const auth = btoa(`${CLICKSEND_USERNAME}:${CLICKSEND_API_KEY}`);
  const res = await fetch('https://rest.clicksend.com/v3/sms/send', {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [message] }),
  }).catch(async (e) => { await sendDone(admin, took.id, 'failed'); throw e; });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    await sendDone(admin, took.id, 'failed');
    throw new Error(`The SMS provider refused the message (${res.status}). `
      + String(JSON.stringify(payload)).slice(0, 300));
  }

  // ClickSend answers 200 with a per-message status inside the body, so an
  // HTTP 200 does not mean the text went anywhere. Anything but SUCCESS is a
  // failure, and treating it as a send would mark the job reminded and leave
  // the client hearing nothing.
  const envelope = payload as { data?: { messages?: Array<Record<string, unknown>> } };
  const first = (envelope.data && envelope.data.messages && envelope.data.messages[0]) || {};
  const status = String(first.status || '').toUpperCase();
  await sendDone(admin, took.id, status === 'SUCCESS' ? 'sent' : 'failed');
  if (status !== 'SUCCESS') {
    throw new Error(`The SMS was not accepted: ${first.status || 'no status returned'} `
      + `${first.error_text || ''}`.trim());
  }

  const { stamped } = await markSentAndLog(kind, job, triggeredBy, {
    channel: 'sms',
    recipient: composed.to as string,
    subject: null,
    segments: composed.segments,
    providerId: (first.message_id as string) || null,
  });

  return {
    jobId: job.id,
    kind,
    sent: true,
    channel: 'sms',
    visitKind: composed.visitKind,
    segments: composed.segments,
    providerId: (first.message_id as string) || null,
    // false means the message went but could not be recorded as sent; see markSentAndLog.
    stamped,
  };
}

// One business's sweep. org_id is a required argument rather than an optional
// filter, which is the whole point: there is no way to call this and end up
// with a query that spans businesses, however it is reached.
async function sweepOneOrg(
  kind: string,
  orgId: string,
  dryRun: boolean,
  triggeredBy: string | null,
  now: number,
) {
  // v220: the reminder emails have a sweep of their own (below).
  if (kind === 'due_reminder') return sweepDueReminders(orgId, dryRun, triggeredBy, now);
  // Once per business per sweep, not once per client. Every message in this
  // sweep is sent on behalf of the same business.
  const biz = await businessFor(orgId);
  // v246: a business that could not be read, or (by email) has no email of
  // its own to reply to, sends nothing this run, and says why.
  const unsendable = businessRefusal(biz, isSmsKind(kind));
  if (unsendable) {
    return { sweep: kind, dryRun, channel: isSmsKind(kind) ? 'sms' : 'email', skipped: unsendable,
      message: unsendable === 'no-business-email' ? NO_BUSINESS_EMAIL : BUSINESS_UNREAD,
      checked: 0, results: [], wouldSend: [], needsAPhoneCall: [], stillDue: [] };
  }
  // Once per sweep, and before the first job is looked at.
  const optedOut = await optedOutNumbers(orgId);

  const windowStart = now + 20 * 60 * 60 * 1000; // ~20h out
  const windowEnd = now + 32 * 60 * 60 * 1000;   // ~32h out

  let query = admin.from('jobs').select(JOB_COLUMNS)
    .eq('org_id', orgId)
    .eq('comms_opt_out', false);
  if (kind === 'day_before') {
    query = query.gte('scheduled_at', windowStart).lte('scheduled_at', windowEnd);
  } else {
    query = query.not('next_due_at', 'is', null);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const jobs = (data || []) as JobRow[];
  const sendable = jobs.filter((j) => refuse(kind, j, now, biz, optedOut) === null);
  const sms = isSmsKind(kind);

  if (dryRun) {
    const wouldSend = [];
    for (const j of sendable) {
      const row: Record<string, unknown> = {
        jobId: j.id, name: j.name,
        when: whenText(subjectValue(kind, j), biz.timeZone),
      };
      if (sms) {
        // The exact words, the exact number, and what the carrier will bill
        // for. A message that goes to a real client is not something to find
        // out the wording of afterwards.
        const composed = composeReminder({
          businessName: biz.smsName, timeZone: biz.timeZone, job: j, lastReport: await lastReportFor(j),
        });
        row.channel = 'sms';
        row.to = composed.to;
        row.visitKind = composed.visitKind;
        row.segments = composed.segments;
        row.text = composed.text;
      } else {
        row.channel = 'email';
        row.to = j.client_email;
      }
      wouldSend.push(row);
    }

    // Who is NOT getting one, and why. With a one-way reminder this is the
    // half that needs a human: a landline or a missing mobile means that
    // client hears nothing at all unless somebody rings them. 'already-sent'
    // is left out because it is not a problem, it is the dedupe working.
    const needsAPhoneCall = jobs
      .map((j) => ({ jobId: j.id, name: j.name, phone: j.client_phone || null, reason: refuse(kind, j, now, biz, optedOut) }))
      .filter((s) => s.reason !== null && !NOT_WORTH_CHASING.has(s.reason));

    // Reminded about this exact due date, and the date has now gone past
    // with nothing rebooked. Nothing further is emailed — chasing somebody
    // who ignored a reminder is a phone call, not a second email — so they
    // are listed for a person to work through. This is the half of the old
    // send-due-reminders function that was worth keeping.
    const stillDue = kind === 'due_reminder'
      ? jobs.filter((j) => stillNotRebooked(j as unknown as Record<string, unknown>, now))
          .map((j) => ({ jobId: j.id, name: j.name, phone: j.client_phone || null, dueDate: j.next_due_at }))
      : [];

    return {
      sweep: kind, dryRun: true, channel: sms ? 'sms' : 'email',
      checked: jobs.length, wouldSend, needsAPhoneCall, stillDue,
    };
  }

  const results = [];
  let halted: string | null = null;
  for (const j of sendable) {
    try {
      const r = await sendOne(kind, j, triggeredBy, biz, '', null, true) as { stamped?: boolean; reason?: string };
      results.push(r);
      // v246 (audit SEC-8): the day's limit is reached. The rest wait for
      // tomorrow's run rather than each being refused in turn.
      if (r.reason && /^send-limit/.test(r.reason)) {
        halted = 'The daily sending limit was reached, so the rest were not sent. They go on the next run.';
        break;
      }
      // A message that went out but could not be recorded as sent would be sent
      // AGAIN by tomorrow's sweep. If one stamp fails the next will too (same
      // cause: a missing grant, a database that is down), so stop here rather
      // than send every remaining client a message that will be repeated.
      if (r.stamped === false) {
        halted = 'A message was sent but could not be recorded as sent, so the rest were not sent. '
          + 'Fix the database permissions before running this again, or those clients would be messaged twice.';
        console.error('[send-client-message] sweep halted:', kind, 'after', j.id);
        break;
      }
    } catch (err) {
      console.error(`[send-client-message] ${kind} ${j.id}:`, err);
      results.push({ jobId: j.id, kind, sent: false, error: String(err) });
    }
  }
  // Even on a live run, whoever could not be reached is the actionable half.
  const needsAPhoneCall = jobs
    .map((j) => ({ jobId: j.id, name: j.name, phone: j.client_phone || null, reason: refuse(kind, j, now, biz, optedOut) }))
    .filter((s) => s.reason !== null && !NOT_WORTH_CHASING.has(s.reason));

  // Reminded about this exact due date, and the date has now gone past
  // with nothing rebooked. Nothing further is emailed — chasing somebody
  // who ignored a reminder is a phone call, not a second email — so they
  // are listed for a person to work through. This is the half of the old
  // send-due-reminders function that was worth keeping.
  const stillDue = kind === 'due_reminder'
    ? jobs.filter((j) => stillNotRebooked(j as unknown as Record<string, unknown>, now))
        .map((j) => ({ jobId: j.id, name: j.name, phone: j.client_phone || null, dueDate: j.next_due_at }))
    : [];

  return {
    sweep: kind, dryRun: false, channel: sms ? 'sms' : 'email',
    checked: jobs.length, results, needsAPhoneCall, stillDue,
    ...(halted ? { halted } : {}),
  };
}

// ------------------------------------------- reminder emails (v220) ---
//
// Tal, 9 Dec 2026: "general pests and termite inspections should be
// automatically sent client reminder emails 9 months after service and then
// again at 11 months after service if not rebooked."
//
// WHAT MUST BE TRUE FOR ONE TO GO (all of it, checked here, never in the app):
//   - a live run only for a business whose owner switched them on
//     (organisations.due_reminders_on, migration 069), whoever calls, and at
//     most once a day per business (due_reminders_last_run, claimed below);
//   - the job's visit was a general pest service or a termite inspection
//     (its own report's document_type, else the job), on a 12-month cycle;
//   - 9 months (first email) or 11 months (second) since the visit, and the
//     due date not yet come: past due is a phone call (stillDue), never an
//     email, which is also what stops a first run reaching years back;
//   - the client has not rebooked (rebookedBy: a later job for the same client
//     or place, or one that follows this one);
//   - not offboarded, not opted out (the job's tick or the STOP list), an
//     email that looks like one, and on the test list when test mode is on;
//   - CLAIMED first: the stamp is written by a conditional update that only
//     one run can win, before the email goes. Two runs at once (two devices
//     open, or the app and a schedule) can never both send it.
// Anything that cannot be read (the opt-out list, the reports, the jobs)
// stops the run with nothing sent.

// The reminder sweep's columns: the usual ones, plus what migration 069 adds
// and what the rebooked check needs. Kept apart from JOB_COLUMNS so the other
// kinds of message keep working on a database without 069.
const DUE_EXTRA_COLUMNS = 'reminder2_sent_for_due_at, reminder_last_sent_at, client_id, status, created_at, inspection_ended_at, recurrence_months';
// v220 review: also what says a client asked not to be emailed on ANY of
// their jobs (clientOptedOut), not only the one being reminded about.
const REBOOK_COLUMNS = 'id, client_id, address, status, scheduled_at, created_at, inspection_ended_at, recurring_from_id, '
  + 'comms_opt_out, client_email, client_phone, follow_up';
// The name the app's Settings preview and daily send use (comms.js).
const REMINDER_SWEEP = 'reminder_emails';
const EARLY_REASONS = new Set(['no-due-date', 'not-an-annual-cycle', 'too-early']);
const NO_EMAIL_REASONS = new Set(['no-email-on-file', 'email-not-valid', 'opted-out', 'follow-up-stopped']);

// Every row, page after page. PostgREST stops at max_rows without saying so,
// and a list of jobs cut short would hide a rebooking. Each page starts where
// the rows received so far end, so a smaller cap than asked for still reads
// everything.
// deno-lint-ignore no-explicit-any
async function allRows(page: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: { message: string } | null }>) {
  const out: Record<string, unknown>[] = [];
  for (let guard = 0; guard < 500; guard++) {
    const { data, error } = await page(out.length, out.length + 999);
    if (error) throw new Error(`Could not read the jobs, so nothing was sent: ${error.message}`);
    const rows = data || [];
    if (!rows.length) return out;
    out.push(...rows);
  }
  throw new Error('Too many jobs to check safely, so nothing was sent.');
}

// The document each job's own report is (document_type), by job id. Fails
// closed: without it a certificate could be taken for an inspection.
async function reportTypesFor(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await admin.from('reports').select('job_id, document_type').in('job_id', ids.slice(i, i + 100));
    if (error) throw new Error(`Could not read the reports, so nothing was sent: ${error.message}`);
    for (const r of (data || []) as Array<{ job_id: string; document_type: string | null }>) {
      out.set(String(r.job_id), String(r.document_type || ''));
    }
  }
  return out;
}

// jobEmails: the email typed on each in-window job, kept when the client
// record's current email replaced it for sending (see sweepDueReminders).
// emailList: this business's test list (v246), null when test mode is off.
type DueContext = { reportTypes: Map<string, string>; everyJob: Record<string, unknown>[]; jobEmails: Map<string, string>; emailList: Set<string> | null };

// v220 review: the client's CURRENT email (the client record wins, as the app
// does for a rebooking and for service reminders), by client id. Only valid
// addresses. Fails closed like the other reads: an unreadable client list
// stops the run with nothing sent.
async function clientEmailsFor(orgId: string, clientIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(clientIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await admin.from('clients').select('id, email').eq('org_id', orgId).in('id', ids.slice(i, i + 100));
    if (error) throw new Error(`Could not read the clients, so nothing was sent: ${error.message}`);
    for (const c of (data || []) as Array<{ id: string; email: string | null }>) {
      const email = String(c.email || '').trim();
      if (email && EMAIL_PATTERN.test(email)) out.set(String(c.id), email);
    }
  }
  return out;
}

// A reason the reminder must not go to this job now, or null when it may.
// The order matters for the counts the preview shows: a client is counted
// as rebooked or past due before anything about their email is looked at,
// and only clients whose email is due now are counted as "no email".
function refuseDue(job: JobRow, now: number, optedOut: Set<string>, ctx: DueContext): string | null {
  const row = job as unknown as Record<string, unknown>;
  const timing = dueReminderStep(row, now);
  if (timing.reason && EARLY_REASONS.has(timing.reason)) return timing.reason;
  if (!remindedDocument(row, ctx.reportTypes.get(job.id))) return 'not-general-pest-or-inspection';
  // v220 review: a job on a repeat plan (a monthly or quarterly contract) is
  // booked by its plan, not reminded about a yearly visit.
  if (Number(job.recurrence_months) > 0) return 'on-a-plan';
  if (rebookedBy(row, ctx.everyJob)) return 'rebooked';
  if (timing.reason) return timing.reason;
  if (job.follow_up && job.follow_up.stoppedAt) return 'follow-up-stopped';
  if (job.comms_opt_out) return 'opted-out';
  if (isNumberOptedOut(job.client_phone, optedOut)) return 'opted-out';
  // v220 review: comms_opt_out is kept per job and a job made through New
  // Job starts false, so a client turned off on an earlier job counts as
  // turned off here too (same client, email or mobile; the app's rule in
  // service-reminders.js optedOut), and so does the address the email would
  // now go to (the client record's, ctx.clientEmails).
  if (clientOptedOut(row, ctx.everyJob, [ctx.jobEmails.get(job.id)])) return 'opted-out';
  const to = (job.client_email || '').trim();
  if (!to) return 'no-email-on-file';
  if (!EMAIL_PATTERN.test(to)) return 'email-not-valid';
  if (!emailAllowed(to, ctx.emailList)) return 'not-on-test-list';
  return null;
}

// The switch, and today's run. Returns null when this run may send, or why
// not: 'switched-off' (off, or a database without migration 069) or
// 'already-ran-today'. The day is claimed by a conditional update, so of
// several runs at once exactly one gets it.
async function claimTodaysRun(orgId: string, now: number): Promise<string | null> {
  const { data: org, error } = await admin.from('organisations').select('due_reminders_on, state, address').eq('id', orgId).maybeSingle();
  if (error) {
    console.warn('[send-client-message] reminder emails: could not read the switch, so nothing was sent:', error.message);
    return 'switched-off';
  }
  if (!org || (org as { due_reminders_on?: boolean }).due_reminders_on !== true) return 'switched-off';
  const { data, error: claimError } = await admin.from('organisations')
    .update({ due_reminders_last_run: now })
    .eq('id', orgId)
    .eq('due_reminders_on', true)
    .or(`due_reminders_last_run.is.null,due_reminders_last_run.lt.${sydneyDayStart(now, Places.zoneOf(Places.stateOf(org)))}`)
    .select('id');
  if (claimError) throw new Error(`Could not record today's run, so nothing was sent: ${claimError.message}`);
  return data && data.length ? null : 'already-ran-today';
}

// Claims one email BEFORE it is sent: writes its stamp (the due date it is
// for) and reminder_last_sent_at, only if nobody has since. The update
// matches only while the stamp is not yet this due date AND
// reminder_last_sent_at is still what this run read, so a second run that
// read the same row matches nothing. 'claimed' means this run sends it;
// 'taken' means another run did (or the job changed); 'error' stops the run.
async function claimReminder(job: JobRow, step: 1 | 2, now: number): Promise<'claimed' | 'taken' | 'error'> {
  const due = job.next_due_at as number;
  const stamp = step === 1 ? 'reminder_sent_for_due_at' : 'reminder2_sent_for_due_at';
  let q = admin.from('jobs')
    .update({ [stamp]: due, reminder_last_sent_at: now })
    .eq('id', job.id)
    .eq('org_id', job.org_id as string)
    .eq('next_due_at', due)
    .not('comms_opt_out', 'is', true)
    .or(`${stamp}.is.null,${stamp}.neq.${due}`);
  q = job.reminder_last_sent_at == null
    ? q.is('reminder_last_sent_at', null)
    : q.eq('reminder_last_sent_at', job.reminder_last_sent_at);
  if (step === 2) q = q.eq('reminder_sent_for_due_at', due);
  const { data, error } = await q.select('id');
  if (error) {
    console.error('[send-client-message] could not claim a reminder email, so it was not sent:', job.id, error.code, error.message);
    return 'error';
  }
  return data && data.length ? 'claimed' : 'taken';
}

// Gives a claim back when the email certainly did not go (the mail service
// said no, or the test list refused it at the last moment), so tomorrow's
// run tries again. Only while the claim is still this run's.
async function releaseClaim(job: JobRow, step: 1 | 2, now: number) {
  const stamp = step === 1 ? 'reminder_sent_for_due_at' : 'reminder2_sent_for_due_at';
  const before = step === 1 ? job.reminder_sent_for_due_at : job.reminder2_sent_for_due_at;
  const { error } = await admin.from('jobs')
    .update({ [stamp]: before ?? null, reminder_last_sent_at: job.reminder_last_sent_at ?? null })
    .eq('id', job.id)
    .eq(stamp, job.next_due_at as number)
    .eq('reminder_last_sent_at', now);
  if (error) console.error('[send-client-message] a reminder did not go and its claim could not be given back:', job.id, error.message);
}

async function sweepDueReminders(orgId: string, dryRun: boolean, triggeredBy: string | null, now: number) {
  const kind = 'due_reminder';
  // A live run: the switch, and once a day. A dry run (the preview in
  // Settings) works with the switch off: that is how the owner sees who
  // would get one before turning it on.
  if (!dryRun) {
    const skipped = await claimTodaysRun(orgId, now);
    if (skipped) return { sweep: kind, dryRun: false, channel: 'email', skipped, checked: 0, results: [], needsAPhoneCall: [], stillDue: [] };
  }
  const biz = await businessFor(orgId);
  // v246: no email of its own to reply to (and to unsubscribe at), or not
  // read: nothing goes, and the preview says why.
  const unsendable = businessRefusal(biz, false);
  if (unsendable) {
    return { sweep: kind, dryRun, channel: 'email', skipped: unsendable,
      message: unsendable === 'no-business-email' ? NO_BUSINESS_EMAIL : BUSINESS_UNREAD,
      checked: 0, results: [], wouldSend: [], needsAPhoneCall: [], stillDue: [] };
  }
  const optedOut = await optedOutNumbers(orgId);

  // Every job of this business with a due date, and every job at all for
  // the rebooked check. Both scoped to this one business.
  const jobs = await allRows((from, to) => admin.from('jobs').select(`${JOB_COLUMNS}, ${DUE_EXTRA_COLUMNS}`)
    .eq('org_id', orgId).not('next_due_at', 'is', null).order('id').range(from, to)) as unknown as JobRow[];
  const inWindow = jobs.filter((j) => {
    const t = dueReminderStep(j as unknown as Record<string, unknown>, now);
    return !(t.reason && EARLY_REASONS.has(t.reason));
  });
  const everyJob = inWindow.length
    ? await allRows((from, to) => admin.from('jobs').select(REBOOK_COLUMNS).eq('org_id', orgId).order('id').range(from, to))
    : [];
  const reportTypes = await reportTypesFor(inWindow.map((j) => j.id));
  // v220 review: send to the client record's current email when it has a
  // valid one (a client who changed address, or a rental whose agent
  // changed). The job's own email is kept for the opt-out match. Every check
  // below (valid, test list) is on the address actually used.
  const currentEmails = await clientEmailsFor(orgId, inWindow.map((j) => String(j.client_id || '')));
  const jobEmails = new Map<string, string>();
  for (const j of inWindow) {
    jobEmails.set(j.id, String(j.client_email || ''));
    const current = j.client_id ? currentEmails.get(String(j.client_id)) : undefined;
    if (current) j.client_email = current;
  }
  const ctx: DueContext = { reportTypes, everyJob, jobEmails, emailList: biz.tests.email };

  const verdicts = inWindow.map((j) => ({ job: j, reason: refuseDue(j, now, optedOut, ctx) }));
  // What the owner reads before turning it on: "N would get one now. M have
  // no email or opted out. K already rebooked."
  const counts = { wouldSend: 0, noEmailOrOptedOut: 0, rebooked: 0, pastDue: 0, notOnTestList: 0 };
  for (const v of verdicts) {
    if (!v.reason) counts.wouldSend++;
    else if (NO_EMAIL_REASONS.has(v.reason)) counts.noEmailOrOptedOut++;
    else if (v.reason === 'rebooked') counts.rebooked++;
    else if (v.reason === 'past-due') counts.pastDue++;
    else if (v.reason === 'not-on-test-list') counts.notOnTestList++;
  }
  // A missing or broken email is something a person can fix: the call list.
  const needsAPhoneCall = verdicts
    .filter((v) => v.reason !== null && !NOT_WORTH_CHASING.has(v.reason))
    .map((v) => ({ jobId: v.job.id, name: v.job.name, phone: v.job.client_phone || null, reason: v.reason }));
  // Emailed about this due date, now past it, and not rebooked: ring them.
  const stillDue = verdicts
    .filter((v) => v.reason === 'past-due' && stillNotRebooked(v.job as unknown as Record<string, unknown>, now))
    .map((v) => ({ jobId: v.job.id, name: v.job.name, phone: v.job.client_phone || null, dueDate: v.job.next_due_at }));
  const dueEmailOf = (j: JobRow): DueEmail => ({
    step: dueReminderStep(j as unknown as Record<string, unknown>, now).step as 1 | 2,
    document: remindedDocument(j as unknown as Record<string, unknown>, reportTypes.get(j.id)),
  });

  if (dryRun) {
    const wouldSend = verdicts.filter((v) => !v.reason).map((v) => {
      const due = dueEmailOf(v.job);
      return {
        jobId: v.job.id, name: v.job.name, when: whenText(v.job.next_due_at, biz.timeZone),
        channel: 'email', to: v.job.client_email, step: due.step, document: due.document,
        subject: composeDueReminder(v.job, biz, due).subject,
      };
    });
    return { sweep: kind, dryRun: true, channel: 'email', checked: jobs.length, wouldSend, needsAPhoneCall, stillDue, counts };
  }

  const results = [];
  let halted: string | null = null;
  for (const v of verdicts) {
    if (v.reason) continue;
    const j = v.job;
    const due = dueEmailOf(j);
    const claim = await claimReminder(j, due.step, now);
    if (claim === 'error') {
      // v246 (audit PROD-15): the cause goes to the log; the words say who to tell.
      console.error('[send-client-message] reminder claim failed: check the reminder stamp grants (migration 069)');
      halted = 'A reminder email could not be recorded before sending, so none of the rest were sent. '
        + 'Nothing was sent twice. Tell Scope support in Help > Report a problem before the next run.';
      break;
    }
    if (claim === 'taken') { results.push({ jobId: j.id, kind, sent: false, reason: 'claimed-elsewhere' }); continue; }
    try {
      const r = await sendOne(kind, j, triggeredBy, biz, '', due, true) as { sent?: boolean; reason?: string };
      if (!r.sent) await releaseClaim(j, due.step, now);
      results.push({ ...r, step: due.step });
      // v246 (audit SEC-8): the day's limit is reached; the rest go tomorrow
      // (their claims were never taken).
      if (r.reason && /^send-limit/.test(r.reason)) {
        halted = 'The daily sending limit was reached, so the rest were not sent. They go on the next run.';
        break;
      }
    } catch (err) {
      // The mail service said no: certainly not sent, so the claim is given
      // back. Anything else (the connection dropped mid-send) may have gone,
      // so the claim stays: a missed email is better than a doubled one.
      if (err && (err as { notSent?: boolean }).notSent) await releaseClaim(j, due.step, now);
      console.error(`[send-client-message] ${kind} ${j.id}:`, err);
      results.push({ jobId: j.id, kind, sent: false, step: due.step, error: String(err) });
    }
  }
  return {
    sweep: kind, dryRun: false, channel: 'email', checked: jobs.length, results, needsAPhoneCall, stillDue, counts,
    ...(halted ? { halted } : {}),
  };
}

// ------------------------------------------------- inspection agreement ---
//
// When the app booked a timber pest inspection it also made the client's link
// asking for the inspection agreement (client_access.agreement_requested_at,
// migration 034). The booking confirmation and the day-before email carry
// that link until the agreement is signed. The link is read here, for this
// job, from the database, never taken from the request: the same rule as the
// recipient address.
//
// Anything that goes wrong finding it (no link, the migration not run, a read
// error) means the email goes without it. A booking confirmation must never
// fail because the extra paragraph could not be built.
//
// Where the portal page lives. A booking sent from the app says (the app knows
// its own address); a sweep has no app behind it and uses PORTAL_URL if that
// is set, otherwise goes without the link. Either way it must look exactly
// like a portal page on https, so a tampered request cannot point a client
// anywhere else. Nothing here names a business: see _shared/business.js.
const PORTAL_URL = (Deno.env.get('PORTAL_URL') || '').trim();
const PORTAL_PATTERN = /^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._~-]+)*\/portal\.html$/;

function portalBase(fromRequest: unknown): string {
  for (const candidate of [String(fromRequest || '').trim(), PORTAL_URL]) {
    if (PORTAL_PATTERN.test(candidate)) return candidate;
  }
  return '';
}
const AGREEMENT_KINDS = new Set(['booking_confirmation', 'day_before']);

async function agreementLinkFor(job: JobRow, base: string): Promise<string | null> {
  if (!base) return null;
  if (!needsAgreement(job.job_type, job.preferred_document_type)) return null;
  try {
    const { data, error } = await admin.from('client_access')
      .select('token, created_at')
      .eq('job_id', job.id)
      .is('revoked_at', null)
      .not('agreement_requested_at', 'is', null)
      .gt('expires_at', Date.now())
      .order('created_at', { ascending: false })
      .limit(1);
    if (error || !data || !data[0] || !/^[a-f0-9]{64}$/i.test(String(data[0].token))) return null;
    const { data: signed, error: signedError } = await admin.from('client_acceptances')
      .select('id')
      .eq('job_id', job.id)
      .eq('kind', 'agreement')
      .is('superseded_at', null)
      .limit(1);
    if (signedError || (signed && signed.length)) return null;
    return `${base}?t=${data[0].token}`;
  } catch (e) {
    console.warn('[send-client-message] no agreement link:', e);
    return null;
  }
}

function agreementBlock(url: string): string {
  return `<p><strong>Before we arrive:</strong> please read and sign your inspection
      agreement. It explains what the inspection covers and what it cannot, and
      takes about a minute.</p>
    <p><a href="${esc(url)}" style="display:inline-block;background:#0a7a3d;color:#ffffff;
      text-decoration:none;font-weight:600;padding:10px 18px;border-radius:8px">Read and sign the agreement</a></p>`;
}

// automatic (v246): a sweep's send, counted against the business's daily
// limit only, never the person whose open app set the run off.
async function sendOne(kind: string, job: JobRow, triggeredBy: string | null, biz: Biz, portalUrl = '', due: DueEmail | null = null, automatic = false) {
  if (isSmsKind(kind)) return sendSmsOne(kind, job, triggeredBy, biz, automatic);

  const to = (job.client_email || '').trim();
  if (!emailAllowed(to, biz.tests.email)) return { jobId: job.id, kind, sent: false, reason: 'not-on-test-list' };
  // v246 (audit PROD-1): sent as this business: its name on the From line,
  // its own email to reply to. Without one, nothing goes.
  const from = fromLine(biz, RESEND_FROM_ADDRESS);
  if (!biz.replyTo || !from) return { jobId: job.id, kind, sent: false, reason: biz.replyTo ? 'not-configured' : 'no-business-email' };
  const composed = compose(kind, job, biz, due);
  const subject = composed.subject;
  let body = composed.body;
  if (AGREEMENT_KINDS.has(kind)) {
    const link = await agreementLinkFor(job, portalBase(portalUrl));
    if (link) body += agreementBlock(link);
  }

  const isCommercial = COMMERCIAL.has(kind);

  // Only built when it is actually needed. It used to be computed for every
  // message, so a transactional booking confirmation — which carries no
  // unsubscribe at all — still crashed on a missing from-address.
  //
  // A commercial message without a working unsubscribe is not a slightly
  // worse email, it is a breach of the Spam Act. So if one cannot be built,
  // the send is refused rather than quietly going out non-compliant.
  let unsubMailto = '';
  if (isCommercial) {
    // The business's own email first: replies and unsubscribes should reach a
    // person. The sending address is the fallback, and on a sandbox sender it
    // is somewhere nobody reads — which is why this used to be worth setting.
    const target = biz.replyTo || bareAddress(RESEND_FROM_ADDRESS);
    if (!target) {
      const noUnsub = new Error('Refusing to send a commercial message with no unsubscribe '
        + 'address. Put an email on the business record, or set a valid RESEND_FROM_ADDRESS.');
      // Nothing went (v220): the reminder sweep gives its claim back.
      (noUnsub as Error & { notSent?: boolean }).notSent = true;
      throw noUnsub;
    }
    unsubMailto = `mailto:${target}?subject=${encodeURIComponent('Unsubscribe')}`;
  }
  // The business's colour bar, name and contact details frame the words
  // (v196, _shared/email-shell.js); the sender line it draws is the one
  // senderBlock used to draw here.
  const html = emailShell({
    business: biz,
    bodyHtml: `${body}
      <p>Kind regards,<br>${esc(biz.name)}</p>`,
    footerHtml: isCommercial ? unsubscribeBlock(unsubMailto) : '',
  });

  const payload: Record<string, unknown> = {
    from,
    to: [to],
    subject,
    html,
  };
  if (biz.replyTo) payload.reply_to = biz.replyTo;
  // A real List-Unsubscribe header is what mail clients surface as a
  // one-click unsubscribe, and it is the difference between complying and
  // looking like you comply.
  if (isCommercial) payload.headers = { 'List-Unsubscribe': `<${unsubMailto}>` };

  // v246 (audit SEC-8): counted and recorded before it goes.
  const took = await takeSend(admin, { orgId: job.org_id, userId: triggeredBy, kind, channel: 'email', count: 1, jobId: job.id, automatic });
  if (!took.ok) return { jobId: job.id, kind, sent: false, reason: LIMIT_REASON[took.reason] || 'send-limit-unchecked' };

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  }).catch(async (e) => { await sendDone(admin, took.id, 'failed'); throw e; });
  await sendDone(admin, took.id, res.ok ? 'sent' : 'failed');
  if (!res.ok) {
    const refused = new Error(`Resend API error (${res.status}): ${await res.text()}`);
    // The mail service answered no: this email certainly did not go (v220:
    // the reminder sweep gives its claim back so tomorrow tries again).
    (refused as Error & { notSent?: boolean }).notSent = true;
    throw refused;
  }
  const result = await res.json();

  // Mark sent only after a confirmed send. An interrupted run should retry
  // this job next time, not skip it forever believing it was done.
  const { stamped } = await markSentAndLog(kind, job, triggeredBy, {
    channel: 'email',
    recipient: to,
    subject,
    providerId: result.id || null,
  });

  return { jobId: job.id, kind, sent: true, channel: 'email', providerId: result.id || null, stamped };
}

const JOB_COLUMNS = 'id, name, address, client_email, client_phone, scheduled_at, next_due_at, '
  + 'job_type, preferred_document_type, recurring_from_id, comms_opt_out, '
  + 'confirmation_sent_for_at, day_before_sent_for_at, reminder_sent_for_due_at, org_id, '
  + 'reinspection_interval_months, follow_up';

// ----------------------------------------------------------------- serve ---

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  // Checked before anything else, so a missing secret is reported as the
  // setup problem it is rather than as a runtime error from wherever it
  // first gets used.
  // v246 (audit PROD-15): the setting names go to the function's own log,
  // never to the person sending.
  const missing = missingSecrets();
  if (missing.length) {
    console.error(`[send-client-message] not set up: ${missing.join(', ')} not set`);
    return json({ error: 'Messages to clients are not set up on Scope\'s server yet, so nothing was sent. Try again later, or tell Scope support in Help > Report a problem.' }, 500);
  }

  try {
    // Two legitimate callers, and they authenticate differently. A technician's
    // app carries a user session. A schedule has no user to be, so it presents
    // the service-role key, which only something server-side can hold.
    const authHeader = req.headers.get('Authorization') || '';
    const bearer = authHeader.replace(/^Bearer\s+/i, '').trim();
    const isScheduled = bearer.length > 0 && bearer === SERVICE_ROLE_KEY;

    let triggeredBy: string | null = null;
    let callerOrgId: string | null = null;
    if (!isScheduled) {
      const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: { user }, error: authError } = await userClient.auth.getUser();
      if (authError || !user) return json({ error: 'Not authenticated' }, 401);
      if (!(await twoStepDone(userClient))) return json({ error: TWO_STEP_REFUSAL }, 403);
      triggeredBy = user.id;

      // Which business the caller belongs to. Everything below runs on the
      // service_role key, which bypasses row-level security — so "signed in"
      // is not the same as "allowed to see this job", and without this the
      // function would happily email another business's client on request.
      const { data: role, error: roleError } = await admin
        .from('user_roles').select('org_id').eq('user_id', user.id).maybeSingle();
      if (roleError) {
        console.error('[send-client-message] could not read user_roles:', roleError.message);
        return json({ error: 'Could not check which business your account belongs to. Nothing was sent.' }, 500);
      }
      callerOrgId = (role && role.org_id) || null;
      if (!callerOrgId) return json({ error: 'Your account is not linked to a business yet.' }, 403);
    }

    const body = await req.json().catch(() => ({}));

    // ---- sweep mode: find everything due for a given kind and send it ----
    // Defaults to a dry run. Turning a sweep loose on a real client list
    // should be something you did on purpose, having first read what it
    // would do.
    if (body.sweep) {
      // v220 review: the app asks for the reminder emails by a name only this
      // version knows (REMINDER_SWEEP). An older copy of this function answers
      // "Unknown kind" to it and sends nothing, so a failed or rolled-back
      // deploy can never turn the app's daily send into the old due_reminder
      // sweep, which had no switch and no end date.
      const kind = String(body.sweep) === REMINDER_SWEEP ? 'due_reminder' : String(body.sweep);
      if (!ALL_KINDS.has(kind)) return json({ error: `Unknown kind: ${kind}` }, 400);
      if (kind !== 'day_before' && kind !== 'due_reminder') {
        return json({ error: `${kind} is not a sweepable kind` }, 400);
      }
      const dryRun = body.dryRun !== false;
      const now = Date.now();

      // A signed-in caller sweeps their own business and nothing else.
      if (callerOrgId) {
        return json(await sweepOneOrg(kind, callerOrgId, dryRun, triggeredBy, now));
      }

      // A scheduled run has no user, and therefore no business of its own.
      // This used to fall straight through to a query with no org filter at
      // all — one cron tick, every business's client list, from a single
      // request. It now does the thing a person cannot: it asks which
      // businesses exist and sweeps each one separately, so every query that
      // touches a job is scoped even though nobody is signed in.
      const { data: orgs, error: orgError } = await admin.from('organisations').select('id');
      if (orgError) return json({ error: orgError.message }, 500);
      const orgIds = (orgs || []).map((o) => (o as { id: string }).id).filter(Boolean);
      if (!orgIds.length) return json({ sweep: kind, dryRun, businesses: 0, runs: [] });

      const runs = [];
      for (const id of orgIds) {
        // One business failing is not a reason the rest go unreminded.
        try {
          runs.push({ orgId: id, ...(await sweepOneOrg(kind, id, dryRun, triggeredBy, now)) });
        } catch (err) {
          console.error(`[send-client-message] sweep ${kind} for org ${id}:`, err);
          runs.push({ orgId: id, error: String(err) });
        }
      }
      return json({ sweep: kind, dryRun, businesses: orgIds.length, runs });
    }

    // ---- single mode: one job, one message ----
    const kind = String(body.kind || '');
    const jobId = String(body.jobId || '');
    if (!ALL_KINDS.has(kind)) return json({ error: `Unknown kind: ${kind}` }, 400);
    // v220: a reminder email goes only through its sweep, which checks the
    // switch, the timing, the kind of visit and rebooking, and claims it
    // before it goes. Never one at a time on request.
    if (kind === 'due_reminder') return json({ error: 'Reminder emails go out only through the daily send.', sent: false }, 400);
    if (!jobId) return json({ error: 'jobId is required' }, 400);

    const { data, error } = await admin
      .from('jobs').select(JOB_COLUMNS).eq('id', jobId).maybeSingle();
    if (error) return json({ error: error.message }, 500);

    const job = data as JobRow | null;
    if (!job) return json({ error: 'job-not-found', sent: false }, 404);

    // Same answer as a job that does not exist, deliberately. Distinguishing
    // "not yours" from "not found" tells a caller which job ids are real in
    // other businesses, which is information they should not be able to
    // collect one request at a time.
    if (callerOrgId && job.org_id !== callerOrgId) {
      return json({ error: 'job-not-found', sent: false }, 404);
    }

    // A refusal is a normal outcome, not a failure. The app shows these to a
    // technician as plain sentences, so they stay machine-readable here.
    // Looked up from the JOB's own business, not the caller's: whoever it is
    // sent on behalf of is a property of the job.
    const biz = await businessFor(job.org_id);
    const unsendable = businessRefusal(biz, isSmsKind(kind));
    if (unsendable) return json({ sent: false, reason: unsendable });
    const reason = refuse(kind, job, Date.now(), biz, await optedOutNumbers(job.org_id));
    if (reason) return json({ sent: false, reason });

    return json(await sendOne(kind, job, triggeredBy, biz, String(body.portalUrl || '')));
  } catch (err) {
    console.error(err);
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});

// ---------------------------------------------------------------------------
// THE 9 AND 11 MONTH REMINDER EMAILS (v220), once this is deployed:
//
//   1. Run supabase-migration-069-reminder-emails.sql FIRST. Until it is
//      run, the preview fails and a live run sends nothing ('switched-off').
//   2. Nothing is sent until the owner turns "Reminder emails" on in the
//      app's Settings. The switch starts off. "Check who would get one"
//      there is the dry run ({ "sweep": "due_reminder" }) for that business.
//   3. Once it is on, the app sends once a day while an owner has Scope open
//      and online ({ "sweep": "due_reminder", "dryRun": false }). The day is
//      claimed here (due_reminders_last_run), so several devices open at
//      once, or a schedule as well, still run it once a day per business.
//   4. Test mode first, if wanted: Settings > Business details > Test mode,
//      with your own address on the list, and only that address gets one.
//
// TO TURN ON THE DAY-BEFORE REMINDER, once this is deployed:
//
//   1. Run supabase-migration-024-sms-reminders.sql.
//   2. Set CLICKSEND_USERNAME and CLICKSEND_API_KEY in the dashboard, under
//      Edge Functions → Secrets. Until both exist the reminder keeps going
//      out by email exactly as it did, so this step is the switch.
//   3. Call it once with { "sweep": "day_before" } and nothing else. dryRun
//      defaults to true, so nothing is sent: the reply contains the exact
//      text of every message, the number it would go to, and how many parts
//      the carrier would bill for. Read it.
//   4. It also returns needsAPhoneCall — the clients who get nothing because
//      the number on file is a landline, a typo, or missing. With a one-way
//      reminder that list is the half that needs a person.
//   5. If the wording is right, call again with
//      { "sweep": "day_before", "dryRun": false }.
//   6. Only then set a daily schedule: Supabase dashboard → Edge Functions →
//      send-client-message → Cron. Mid-afternoon is the right time: late
//      enough that the day's bookings have settled, early enough that a
//      client can still ring back. Once a day is enough — the 20-to-32-hour
//      window means a run at any hour still catches tomorrow's jobs, and the
//      dedupe stamp means an accidental second run that day sends nothing.
//
// A scheduled run carries the service-role key and no user, so it has no
// business of its own. It does NOT sweep everything at once: it lists the
// businesses and sweeps each one under its own org_id. Adding a second
// business to this platform therefore changes nothing about what the cron
// does to the first one.
// ---------------------------------------------------------------------------
