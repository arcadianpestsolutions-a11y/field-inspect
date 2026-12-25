// Who is sending this. Read from the business's own record, not from secrets.
//
// Four Edge Functions used to carry the business name as a string of their
// own, and the contact details came from secrets that were never set. The
// visible result: a client opening their report saw "Any questions about this
// report — get in touch" with nothing to get in touch with, while the
// business had spent twenty minutes filling in exactly those details in the
// app. Three copies of one fact, and the one the owner actually maintained was
// the one nothing read.
//
// So there is now one source, the organisations row, and this is the one place
// that reads it. Shared between the Edge Functions (Deno) and the browser test
// suite, which is why it is a plain ES module with no imports — same
// arrangement as _shared/reminder-sms.js. The part that decides what the
// details ARE is pure and tested; only loadBusiness touches the database.
//
// PRECEDENCE, and why:
//   1. The business's own record. It is what the owner edits and sees, so it
//      has to be what is used.
//   2. The old secrets (BUSINESS_NAME and friends), but only for a field the
//      record leaves blank. A deployment that already set them keeps working,
//      and nothing changes until the record says something different.
//   3. A neutral phrase, never a particular business's name. A function that
//      cannot find who it is sending for should say so blandly, not quietly
//      sign off as somebody else.

// Last resort only. Deliberately not any real business.
export const NEUTRAL_NAME = 'your pest control provider';

// Trailing words that say what KIND of company this is rather than who it is.
// Dropped for the SMS sender name, where every character counts and a message
// that opens "Arcadian Pest Solutions Pty Ltd:" has spent a fifth of itself on
// the word "Pty". Matched at the end only, and repeatedly, so
// "Arcadian Services Pty Ltd" loses both ends but "Pest Solutions Pty Ltd"
// keeps "Pest".
import './availability.js';

const A = globalThis.Availability;
const TRAILING_GENERIC = /\s+(pty\.?|ltd\.?|limited|proprietary|solutions|services|group|company|co\.?)$/i;

const clean = (v) => (v == null ? '' : String(v)).trim();

// The name a client recognises. Trading name first: a company registered as
// one thing and known as another should print the name the client knows. This
// is the same rule the app uses (org.js businessName), and the two must agree
// or an email and the report attached to it would be signed differently.
export function displayName(row) {
  const r = row || {};
  return clean(r.trading_name) || clean(r.name);
}

// "Arcadian Pest Solutions" -> "Arcadian Pest". Never returns empty for a
// non-empty name: a name that is ONLY generic words ("Services Pty Ltd") is
// kept whole rather than reduced to nothing.
export function shortName(name) {
  let n = clean(name);
  for (let i = 0; i < 6; i++) {
    const next = n.replace(TRAILING_GENERIC, '').trim();
    if (!next || next === n) break;
    n = next;
  }
  return n || clean(name);
}

// v246 (audit PROD-1): the name a business's texts come from, as the phone
// shows it. Australian carriers take an alphanumeric sender of up to 11
// letters, digits and spaces, with at least one letter. The same rule as the
// database's check (migration 085, organisations_sms_name_shape) and the
// app's Settings box (send-sheet.js). '' when it is not one.
export const SMS_NAME_MAX = 11;
export function cleanSmsName(v) {
  const s = clean(v);
  return s.length <= SMS_NAME_MAX && /^[A-Za-z0-9 ]+$/.test(s) && /[A-Za-z]/.test(s) ? s : '';
}
// v246 review (R1-2): the sender a business's texts may use: the name its
// owner asked for (sms_name), only when it is the one Scope approved
// (sms_name_approved, written only from the server side). '' otherwise.
export function smsFromRow(row) {
  const r = row || {};
  const asked = cleanSmsName(r.sms_name);
  const approved = cleanSmsName(r.sms_name_approved);
  return asked && approved && asked === approved ? approved : '';
}

// `row` is an organisations row or null. `env` is a plain object of the old
// secrets, passed in rather than read from Deno so this stays testable and
// platform-free.
//
// v246 (audit PROD-1): loadBusiness hands the old secrets in ONLY for the
// earliest business on the project (the one they were set for). Every other
// business gets {} and is itself alone: its own name, its own email, its own
// text sender, its own test mode. businessFrom itself does not know which
// business is the earliest; envFor() decides.
export function businessFrom(row, env) {
  const r = row || {};
  const e = env || {};
  const name = displayName(r) || clean(e.BUSINESS_NAME) || NEUTRAL_NAME;
  const email = clean(r.email) || clean(e.BUSINESS_REPLY_TO);
  return {
    name,
    // An explicit SMS name is a deliberate setting and wins; otherwise derive.
    smsName: clean(e.BUSINESS_SMS_NAME) || shortName(name),
    // v246: who a text shows as from. The business's own sender name, but
    // only once Scope has approved it (review R1-2): the owner asks for one
    // in Settings > Business details (organisations.sms_name), and Scope
    // support registers it on the platform's text account and copies it into
    // sms_name_approved, a column only the server side can write (migration
    // 085 section C). A name the owner typed and nobody approved is never
    // sent: an unregistered sender is refused by the carriers, and an
    // unchecked one could be another business's or a bank's. Otherwise the
    // old SMS_SENDER_ID secret for the earliest business, or '' (no sender
    // sent: the provider's own number, as before).
    smsFrom: smsFromRow(r) || clean(e.SMS_SENDER_ID).slice(0, SMS_NAME_MAX),
    // Whether the name the owner asked for is the approved one (for Settings).
    smsNameApproved: !!smsFromRow(r),
    // v246: the business's own test mode (Settings > Business details). On:
    // only the addresses and mobiles in its lists get anything. See
    // allow-list.js testListsFor, which also applies the old secrets to the
    // earliest business while its own test mode is off.
    testModeOn: r.test_mode_on === true,
    testEmails: clean(r.test_emails),
    testNumbers: clean(r.test_numbers),
    // v246 (audit OPS-7): email the office when a client orders online. On
    // unless the owner switched it off.
    orderAlertsOn: r.order_alerts_on !== false,
    // The office's own address for that alert: the one set for office
    // copies, else the business email (send-recipients.js officeAddressFrom
    // is the same rule).
    officeEmail: clean(r.office_copy_email) || email,
    abn: clean(r.abn) || clean(e.BUSINESS_ABN),
    phone: clean(r.phone) || clean(e.BUSINESS_PHONE),
    email,
    // Where a client's answer goes. Same address as the contact email, on
    // purpose: two different "ways to reach us" is how a reply lands in an
    // inbox nobody reads.
    replyTo: email,
    address: clean(r.address) || clean(e.BUSINESS_ADDRESS),
    // v255 (migration 089): the business's state, and the clock its clients
    // are told times on (availability.js STATES).
    state: A.stateOf(r),
    timeZone: A.zoneOf(A.stateOf(r)),
    // The brand (v196): the logo as a data: URL and the colour as #rrggbb,
    // both '' when the business has none. What the client page and the
    // emails draw themselves in; see _shared/brand.js for the colour rules.
    logo: /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(clean(r.logo_data_url)) ? clean(r.logo_data_url) : '',
    colour: /^#[0-9a-f]{6}$/.test(clean(r.brand_colour).toLowerCase()) ? clean(r.brand_colour).toLowerCase() : '',
    // The referral reward (v198, migration 053), in cents. $50 when the row
    // does not say: what every business offered before it could choose.
    referralCreditCents: Number.isInteger(r.referral_credit_cents) && r.referral_credit_cents >= 0 && r.referral_credit_cents <= 100000
      ? r.referral_credit_cents : 5000,
    // True when the record itself supplied the name, false when it fell back.
    // Lets a caller say so rather than silently signing off as a stranger.
    fromRecord: !!displayName(r),
  };
}

// Business names go into HTML emails. This is the owner's own text, not an
// attacker's, but "Smith & Sons" would still break the markup, and a name is
// not something to trust to be tag-free.
export function escapeHtml(s) {
  return clean(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// v246 (audit PROD-1): the From line of an email. The address is the
// platform's verified sending address (RESEND_FROM_ADDRESS, the part inside
// < >); the name in front of it is the business's own, so a client sees
// "Smith Pest Control", never another business's name. Characters that
// would break the header are dropped, and a name with anything but plain
// letters, digits and spaces is quoted. '' when there is no address.
export function bareAddress(from) {
  const s = clean(from);
  const m = /<([^<>]+)>/.exec(s);
  return (m ? m[1] : s).trim();
}
export function fromLine(biz, platformFrom) {
  const addr = bareAddress(platformFrom);
  if (!addr || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(addr)) return '';
  const name = clean(biz && biz.name).replace(/["\\<>\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 78);
  if (!name) return addr;
  return /^[A-Za-z0-9 ]+$/.test(name) ? `${name} <${addr}>` : `"${name}" <${addr}>`;
}

// v246 (audit PROD-1): every email goes out with the business's own email
// as the reply-to. A business with none set gets this sentence and nothing
// is sent, rather than a client's reply going to a mailbox nobody reads or
// to another business.
export const NO_BUSINESS_EMAIL = 'Not sent. Your business has no email address for clients to reply to. '
  + 'The owner adds one in Settings > Business details.';
export const BUSINESS_UNREAD = 'Not sent. Scope could not read your business details just now. Try again shortly.';

// v246 (audit PROD-1): the old secrets (BUSINESS_*, SMS_SENDER_ID and the
// test lists) were set for one business, the first on the project. They
// apply to that business only, so its sending is unchanged, and to no other.
// The earliest-created business is found once per server start and kept.
// Review R1-1: no owner can make their business the earliest by changing
// its created_at: migration 085 section C keeps that column as it was on
// every update (organisations_keep_fixed), and signed-in people cannot add
// a business row at all.
// true, false, or null when it could not be found out just now (a sending
// function then sends nothing: the earliest business may be in test mode
// through the old secrets, and a guess could let a message past it).
let firstBusinessId = null;
export async function isFirstBusiness(admin, orgId) {
  if (!admin || !orgId) return false;
  try {
    if (!firstBusinessId) {
      const { data, error } = await admin.from('organisations').select('id')
        .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1);
      if (error || !data || !data[0] || !data[0].id) return null;
      firstBusinessId = String(data[0].id);
    }
    return firstBusinessId === String(orgId);
  } catch (_e) {
    return null;
  }
}
// The old secrets for this business: all of them for the earliest one, none
// for any other (or when that cannot be told).
export async function envFor(admin, orgId, env) {
  return (await isFirstBusiness(admin, orgId)) === true ? (env || {}) : {};
}

const BUSINESS_COLUMNS = 'name, trading_name, abn, phone, email, address, logo_data_url, brand_colour, referral_credit_cents';
// v246 (migration 085): the sender name, test mode, the order alert switch
// and the office address. Read separately so a database without 085 still
// gives the business's details (and no test mode of its own).
const SENDING_COLUMNS = 'sms_name, sms_name_approved, test_mode_on, test_emails, test_numbers, order_alerts_on, office_copy_email, state';
const SENDING_NAMES = SENDING_COLUMNS.split(', ');

// Review R1-3: whether a failed read failed only because the database has
// no 085 columns yet (Postgres 42703 "column ... does not exist", or
// PostgREST's own words for a column it does not know). Any other failure
// (a timeout, a dropped connection, a grant taken away) is NOT that, and the
// business is treated as unread: reading it again without its test mode
// would send to real clients while the business is in test mode.
export function missingSendingColumn(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const words = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`;
  const namesOne = SENDING_NAMES.some((c) => words.includes(c));
  if (code === '42703') return namesOne || /does not exist/.test(words);
  if (code === 'PGRST204' || code === 'PGRST100') return namesOne;
  return false;
}

// The only function here that touches the database. `admin` is a service-role
// supabase client; `orgId` is the business whose details are wanted. A failed
// read degrades to the neutral name rather than throwing, because "could not
// look up the business name" must never be the reason a client page does not
// open. `readOk` says whether the row was read: the sending functions refuse
// to send when it was not (BUSINESS_UNREAD), so a message never goes under
// the wrong name or outside the business's test mode.
// `first`: whether this is the earliest business (the old secrets apply).
export async function loadBusiness(admin, orgId, env) {
  if (!admin || !orgId) return { ...businessFrom(null, {}), readOk: false, first: false };
  const known = await isFirstBusiness(admin, orgId);
  const first = known === true;
  const ownEnv = first ? (env || {}) : {};
  try {
    let { data, error } = await admin
      .from('organisations')
      .select(`${BUSINESS_COLUMNS}, ${SENDING_COLUMNS}`)
      .eq('id', orgId)
      .maybeSingle();
    // A database without 085: read again without its columns (no test mode
    // of its own there, as before). Any other failure: not read, not sent.
    if (error && !missingSendingColumn(error)) return { ...businessFrom(null, ownEnv), readOk: false, first };
    if (error) ({ data, error } = await admin.from('organisations').select(BUSINESS_COLUMNS).eq('id', orgId).maybeSingle());
    if (error || !data) return { ...businessFrom(null, ownEnv), readOk: false, first };
    // Read, but not known whether it is the earliest business: shown, never sent from.
    return { ...businessFrom(data, ownEnv), readOk: known !== null, first };
  } catch (_e) {
    return { ...businessFrom(null, ownEnv), readOk: false, first };
  }
}

// Which business a signed-in user belongs to. For the two functions that act
// for whoever is logged in rather than for a job. service_role bypasses RLS,
// so this reads exactly one user's own row and nothing wider.
export async function orgIdForUser(admin, userId) {
  if (!admin || !userId) return null;
  try {
    const { data } = await admin.from('user_roles').select('org_id').eq('user_id', userId).maybeSingle();
    return (data && data.org_id) || null;
  } catch (_e) {
    return null;
  }
}
