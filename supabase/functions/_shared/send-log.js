// ---------------------------------------------------------------------------
// send-log.js - every email and text an Edge Function sends is counted and
// recorded first (v246, audit SEC-8, migration 085). Shared by
// send-report-email, send-client-message, notify-technician and client-portal
// (the new-order alert), and loaded by the browser test suite with a stand-in
// for the database. Plain ES module, no imports.
//
// WHY       After a wrong-recipient send or a misused login, a business has to
//           be able to tell what went out, when and by whom (a notifiable
//           breach assessment needs it), and one login must not be able to
//           send without limit as the business: that can get the shared mail
//           account suspended, which stops every business's email.
//
// WHAT IS KEPT (public.send_log): the business, the person (none for an
//           automatic send), what kind of message, email or text, how many
//           people, the job id when there is one, and how it went. Never the
//           words, never an address or a number.
//
// THE LIMITS are checked by the database, in the same step that records the
//           send (public.take_send, one at a time per business), BEFORE
//           anything goes. Counted by people reached, over the last 24 hours:
//             one person                     200
//             one business, all together     600
//           A small pest business sends a few messages per job (booking,
//           reminder, report and invoice, each to up to five people with the
//           office copy), so 600 a day is several times a busy day; 200 lets
//           an office person send a month's invoices in one sitting.
//           Automatic sends (the daily reminder runs, the new-order alert)
//           count against the business only, never against the person whose
//           open app set them off.
// ---------------------------------------------------------------------------

export const SEND_CAPS = { perUser: 200, perBusiness: 600 };
export const KINDS = ['report', 'invoice', 'quote', 'booking_confirmation', 'day_before', 'report_ready', 'due_reminder', 'tech_alert', 'order_alert'];

// The sentence a person reads when a send is refused.
export function limitWords(result) {
  const r = result || {};
  const n = Number.isInteger(r.limit) ? r.limit : null;
  if (r.reason === 'user') {
    return `Not sent. You have sent ${n || SEND_CAPS.perUser} emails and texts in the last 24 hours, the most one person can send in a day. Try again tomorrow.`;
  }
  if (r.reason === 'business') {
    return `Not sent. Your business has sent ${n || SEND_CAPS.perBusiness} emails and texts in the last 24 hours, the most Scope sends for one business in a day. Try again tomorrow.`;
  }
  if (r.reason === 'too-soon') return 'Not sent. One was sent a few minutes ago.';
  return 'Not sent. Scope could not check its sending limit just now. Try again shortly.';
}

const PGRST_MISSING = new Set(['PGRST202', '42883']);
const clean = (v) => (v == null ? '' : String(v)).trim();

// Counts and records one send, before it goes. `admin` is a service-role
// client. Resolves:
//   { ok: true, id }                 go ahead (id: the send_log row)
//   { ok: true, id: null, unlogged } the database has no send log yet
//                                    (migration 085 not run): sent as before
//   { ok: false, reason, message }   refused, with the sentence to show
// Anything else that goes wrong refuses: an unchecked send is not sent.
export async function takeSend(admin, o) {
  const x = o || {};
  if (!admin || typeof admin.rpc !== 'function') return { ok: false, reason: 'unavailable', message: limitWords({}) };
  const count = Number.isInteger(x.count) ? x.count : 1;
  try {
    const { data, error } = await admin.rpc('take_send', {
      p_org: x.orgId || null,
      p_user: x.userId || null,
      p_kind: clean(x.kind).slice(0, 40),
      p_channel: x.channel === 'sms' ? 'sms' : 'email',
      p_count: count,
      p_job: x.jobId ? clean(x.jobId).slice(0, 200) : null,
      p_automatic: x.automatic === true,
      p_gap_minutes: Number.isInteger(x.gapMinutes) ? x.gapMinutes : 0,
    });
    if (error) {
      if (PGRST_MISSING.has(String(error.code || ''))) return { ok: true, id: null, unlogged: true };
      return { ok: false, reason: 'unavailable', message: limitWords({}) };
    }
    if (!data || data.allowed !== true) {
      const reason = data && data.reason ? String(data.reason) : 'unavailable';
      return { ok: false, reason, limit: data && data.limit, message: limitWords({ reason, limit: data && data.limit }) };
    }
    return { ok: true, id: data.id == null ? null : data.id };
  } catch (_e) {
    return { ok: false, reason: 'unavailable', message: limitWords({}) };
  }
}

// How it went, once it has: 'sent', 'partial' (some of the people) or
// 'failed'. Best effort: the message has gone (or not) either way.
export async function sendDone(admin, id, outcome) {
  if (!admin || id == null) return;
  const o = ['sent', 'partial', 'failed'].includes(outcome) ? outcome : 'failed';
  try {
    await admin.from('send_log').update({ outcome: o }).eq('id', id);
  } catch (_e) { /* the record keeps 'reserved' */ }
}
