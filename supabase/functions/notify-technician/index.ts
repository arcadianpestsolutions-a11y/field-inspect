// Tells a technician a job has been given to them: an email, and a text when
// a texting account is set up and they have a mobile on file (v200).
//
// Tal: "there should be an email or a text sent to the phone of the assigned
// technician when a new job is added to his list."
//
// THE CALLER NEVER NAMES THE RECIPIENT. The app sends a job id (and who it
// believes the job is now assigned to, only so a stale server copy can be
// told apart from a change). The recipient is read from the job's own
// assigned_to, and their phone from the business's own team list. Same rule
// as send-client-message, for the same reason: an address in the request is
// an address a bug or a tampered request can point anywhere.
//
// ONLY TO THE TEAM. The assign box accepts any typed email. A job's client,
// address and time are not sent to an address that is not one of this
// business's logins or its approved subcontractors: those get nothing, and
// the app is told why.
//
// ONCE. public.technician_notifications has one row per job, person and
// channel (migration 054). The app can ask as often as it likes; a second
// ask about the same assignment sends nothing.
//
// Not to yourself: assigning a job to your own login sends nothing.
//
// Required secrets: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
// For email: RESEND_API_KEY, RESEND_FROM_ADDRESS (as for reports).
// For texts: CLICKSEND_USERNAME, CLICKSEND_API_KEY; optional SMS_SENDER_ID.
// Test mode (see _shared/allow-list.js): the business's own (Settings >
// Business details, v246), or, while that is off, the old server-wide
// SMS_ALLOWED_NUMBERS / EMAIL_ALLOWED_ADDRESSES - when on, ONLY these get
// anything. v246 (audit PROD-1): sent as the business (its name on the From
// line, its email to reply to, its own text sender name). v246 (audit
// SEC-8): every send counted and recorded first (send-log.js).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { fromLine, loadBusiness } from '../_shared/business.js';
import { emailShell } from '../_shared/email-shell.js';
import { ACCESS_REFUSAL, callerAccess, mayUse } from '../_shared/access.js';
import { emailAllowed, numberAllowed, testListsFor } from '../_shared/allow-list.js';
import { sendDone, takeSend } from '../_shared/send-log.js';
import { composeTechAlert, mobileFor } from '../_shared/tech-alert.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') || '';
const RESEND_FROM_ADDRESS = Deno.env.get('RESEND_FROM_ADDRESS') || '';
const CLICKSEND_USERNAME = Deno.env.get('CLICKSEND_USERNAME') || '';
const CLICKSEND_API_KEY = Deno.env.get('CLICKSEND_API_KEY') || '';
// The old server-wide test lists: every business whose own test mode is
// off (allow-list.js testListsFor, review R1-5).
const TEST_ENV = {
  SMS_ALLOWED_NUMBERS: Deno.env.get('SMS_ALLOWED_NUMBERS') || '',
  EMAIL_ALLOWED_ADDRESSES: Deno.env.get('EMAIL_ALLOWED_ADDRESSES') || '',
};
const BUSINESS_ENV = {
  BUSINESS_NAME: Deno.env.get('BUSINESS_NAME') || '',
  BUSINESS_SMS_NAME: Deno.env.get('BUSINESS_SMS_NAME') || '',
  BUSINESS_REPLY_TO: Deno.env.get('BUSINESS_REPLY_TO') || '',
  SMS_SENDER_ID: Deno.env.get('SMS_SENDER_ID') || '',
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
});
type Row = Record<string, any>;
const lower = (s: unknown) => String(s == null ? '' : s).trim().toLowerCase();

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

// Who this person is on the business's team: a login (user_roles) or an
// approved subcontractor. Null when they are neither.
// Compared exactly, in lower case, here: a pattern match would let a typed
// "%" or "_" in an email stand for someone else's address.
async function teamMember(orgId: string, email: string) {
  const { data: roles } = await admin.from('user_roles').select('email, display_name, phone').eq('org_id', orgId);
  const role = (roles || []).find((r: Row) => lower(r.email) === email);
  if (role) return { name: role.display_name || '', phone: role.phone || '' };
  const { data: subs } = await admin.from('subcontractors').select('email, full_name, phone, status')
    .eq('org_id', orgId).eq('status', 'active');
  const sub = (subs || []).find((r: Row) => lower(r.email) === email);
  if (sub) return { name: sub.full_name || '', phone: sub.phone || '' };
  return null;
}

async function alreadySent(jobId: string, email: string) {
  const { data } = await admin.from('technician_notifications').select('channel')
    .eq('job_id', jobId).eq('assignee_email', email);
  return new Set((data || []).map((r: Row) => r.channel));
}

async function record(orgId: string, jobId: string, email: string, channel: string, providerId: string | null, by: string) {
  const { error } = await admin.from('technician_notifications').insert({
    org_id: orgId, job_id: jobId, assignee_email: email, channel, sent_at: Date.now(), provider_id: providerId, triggered_by: by,
  });
  // 23505: another request got there first. It was sent once, which is right.
  if (error && String((error as Row).code) !== '23505') console.error('[notify-technician] not recorded:', jobId, channel, error.message);
}

async function sendEmail(from: string, to: string, subject: string, html: string, replyTo: string) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  if (!res.ok) throw new Error(`email refused (${res.status})`);
  const out = await res.json().catch(() => ({}));
  return (out && out.id) || null;
}

async function sendSms(senderName: string, to: string, body: string, jobId: string) {
  const message: Row = { source: 'scope', to, body, custom_string: `job:${jobId}` };
  if (senderName) message.from = senderName;
  const res = await fetch('https://rest.clicksend.com/v3/sms/send', {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa(`${CLICKSEND_USERNAME}:${CLICKSEND_API_KEY}`)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [message] }),
  });
  const payload = await res.json().catch(() => ({}));
  const first = (payload && payload.data && payload.data.messages && payload.data.messages[0]) || {};
  if (!res.ok || String(first.status || '').toUpperCase() !== 'SUCCESS') throw new Error(`text refused (${res.status} ${first.status || ''})`);
  return first.message_id || null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SERVICE_ROLE_KEY) return json({ error: 'Not configured.' }, 500);

  try {
    const authHeader = req.headers.get('Authorization') || '';
    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHeader } } });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return json({ error: 'Not authenticated' }, 401);
    const access = await callerAccess(userClient);
    if (!access) return json({ error: ACCESS_REFUSAL.unknown }, 503);
    // Only a business's own people assign work.
    if (!mayUse(access, 'business')) return json({ error: ACCESS_REFUSAL.business }, 403);

    const { data: role } = await admin.from('user_roles').select('org_id, display_name').eq('user_id', user.id).maybeSingle();
    const orgId = role && role.org_id;
    if (!orgId) return json({ error: 'Your account is not linked to a business yet.' }, 403);

    const body = await req.json().catch(() => ({}));
    const jobId = String((body && body.jobId) || '').slice(0, 80);
    if (!jobId) return json({ error: 'jobId is required' }, 400);

    const { data: job } = await admin.from('jobs')
      .select('id, name, address, scheduled_at, job_type, assigned_to, org_id')
      .eq('id', jobId).maybeSingle();
    // Another business's job is "not found", the same as no job.
    if (!job || job.org_id !== orgId) return json({ sent: false, reason: 'not-found' }, 404);

    const assignee = lower(job.assigned_to);
    if (!assignee) return json({ sent: false, reason: 'unassigned' });
    // The app's own idea of who it is for. Different means the server copy
    // has not caught up (try again shortly) or it has changed since.
    if (body.expected && lower(body.expected) !== assignee) return json({ sent: false, reason: 'mismatch' });
    if (assignee === lower(user.email)) return json({ sent: false, reason: 'self' });

    const member = await teamMember(orgId, assignee);
    if (!member) return json({ sent: false, reason: 'not-on-team' });

    const biz = await loadBusiness(admin, orgId, BUSINESS_ENV);
    // v246: a business that could not be read sends nothing (its test mode
    // is not known).
    if (!biz.readOk) return json({ sent: false, reason: 'business-unread' });
    const tests = testListsFor(biz, TEST_ENV);
    const from = fromLine(biz, RESEND_FROM_ADDRESS);
    const msg = composeTechAlert({
      job, businessName: biz.name, smsName: biz.smsName, recipientName: member.name,
      assignedBy: (role && role.display_name) || '', appUrl: body.appUrl, timeZone: biz.timeZone,
    });

    const done = await alreadySent(jobId, assignee);
    const channels: string[] = [];
    const skipped: string[] = [];

    if (done.has('email')) skipped.push('email-already-sent');
    else if (!RESEND_API_KEY || !from) skipped.push('email-not-set-up');
    else if (!biz.replyTo) skipped.push('email-no-business-email');
    else if (!emailAllowed(assignee, tests.email)) skipped.push('email-not-on-test-list');
    else {
      const took = await takeSend(admin, { orgId, userId: user.id, kind: 'tech_alert', channel: 'email', count: 1, jobId });
      if (!took.ok) skipped.push('email-send-limit');
      else {
        try {
          const id = await sendEmail(from, assignee, msg.subject, emailShell({ business: biz, bodyHtml: msg.html }), biz.replyTo);
          await sendDone(admin, took.id, 'sent');
          await record(orgId, jobId, assignee, 'email', id, user.id);
          channels.push('email');
        } catch (e) { await sendDone(admin, took.id, 'failed'); console.error('[notify-technician] email', jobId, e instanceof Error ? e.message : e); skipped.push('email-failed'); }
      }
    }

    const mobile = mobileFor(member.phone);
    if (done.has('sms')) skipped.push('sms-already-sent');
    else if (!CLICKSEND_USERNAME || !CLICKSEND_API_KEY) skipped.push('sms-not-set-up');
    else if (!mobile) skipped.push('no-mobile');
    else if (!numberAllowed(mobile, tests.sms)) skipped.push('sms-not-on-test-list');
    else {
      const took = await takeSend(admin, { orgId, userId: user.id, kind: 'tech_alert', channel: 'sms', count: 1, jobId });
      if (!took.ok) skipped.push('sms-send-limit');
      else {
        try {
          const id = await sendSms(biz.smsFrom, mobile, msg.sms, jobId);
          await sendDone(admin, took.id, 'sent');
          await record(orgId, jobId, assignee, 'sms', id, user.id);
          channels.push('sms');
        } catch (e) { await sendDone(admin, took.id, 'failed'); console.error('[notify-technician] sms', jobId, e instanceof Error ? e.message : e); skipped.push('sms-failed'); }
      }
    }

    const already = done.size > 0 && !channels.length;
    return json({
      sent: channels.length > 0,
      channels,
      skipped,
      reason: channels.length ? 'sent' : (already ? 'already-sent' : 'nothing-sent'),
      name: member.name || '',
    });
  } catch (err) {
    console.error('[notify-technician]', err instanceof Error ? err.message : err);
    return json({ error: 'Something went wrong. The technician was not told.' }, 500);
  }
});
