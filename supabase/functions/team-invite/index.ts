// Owners invite their own staff; the invited person joins (v247, audit PROD-3).
//
// SCOPE SENDS NOTHING. An owner makes an invite in the app and gets a link
// back; the owner sends that link themselves (text, email, whatever they
// use). This function never emails or texts anyone.
//
//   POST { action: 'create', role, name }   (the owner's own login)
//     -> { ok, invite: { id, code, role, name, expiresAt } }
//        The caller's token is checked by the database, not here: the call
//        is made as them (public.team_invite_create), which reads their
//        business and their role from user_roles and refuses anyone who is
//        not an owner (admin). No business id is taken from the body.
//        The code comes back once; only its hash is kept.
//   POST { action: 'preview', code }        (the invited person, no login)
//     -> { ok, business: { name }, role, name }  or  { ok: false, reason, message }
//   POST { action: 'join', code, email, password, name }   (no login yet)
//     -> { ok, business: { name }, role, already }  or a refusal
//        Makes a login with that email and password, or, when the email
//        already has one, signs in with it to prove it is theirs, then adds
//        them to the business (public.team_invite_redeem, service role).
//        The answer is the same sentence for a wrong password as for any
//        other sign-in failure, and an unknown address simply gets a login,
//        so the page cannot be used to ask whether an address has an
//        account (unlike subcontractor-join, audit 2.8). Wrong codes from
//        one place and wrong passwords on one invite are limited in the
//        database (20 and 5 an hour).
//
// THE GATEWAY'S JWT CHECK IS OFF (supabase/config.toml), like
// subcontractor-join: the invited person has no login yet, and the app's
// publishable key is not a JWT, so the gateway would turn their page away.
// The owner's 'create' is still checked: its token goes to the database
// with the call, and PostgREST refuses a token it did not sign.
//
// THE PASSWORD is the person's own. It arrives over HTTPS, goes straight to
// the login service, and is never logged, stored or returned by this code.
//
// Required secrets: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
// (all built in).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.117.3';
import { checkJoin, refusalText, validCode, CREATE_REFUSALS, ROLES } from '../_shared/team-invite.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private' },
  });
}

const refuse = (reason: string, status = 400) => json({ ok: false, reason, message: refusalText(reason) }, status);
const trouble = () => refuse('unavailable', 500);

type Row = Record<string, any>;

// Where the request came from, as a hash: enough to count wrong codes from
// one place, never the address itself.
async function whoHash(req: Request): Promise<string> {
  const ip = String(req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || 'unknown').split(',')[0].trim();
  const bytes = new TextEncoder().encode(`scope-team-invite:${ip}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function createInvite(req: Request, body: Row) {
  const authHeader = req.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+/.test(authHeader)) return json({ ok: false, error: CREATE_REFUSALS['sign-in'] }, 401);
  const role = String(body.role || '');
  if (!ROLES.includes(role)) return json({ ok: false, error: 'An invite is for a technician or an owner.' }, 400);
  const name = String(body.name || '');
  // As the caller: the database decides who they are and whether they own
  // the business (team_invite_create reads user_roles).
  const asCaller = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await asCaller.rpc('team_invite_create', { p_role: role, p_name: name });
  if (error) {
    const code = String((error as Row).code || '');
    if (code === '42501') return json({ ok: false, error: CREATE_REFUSALS['not-owner'] }, 403);
    if (code === '28000' || /jwt|token/i.test(String(error.message || ''))) return json({ ok: false, error: CREATE_REFUSALS['sign-in'] }, 401);
    // The database's own sentence (too many waiting, a name too long).
    if (code === '22023' || code === '54000') return json({ ok: false, error: String(error.message || CREATE_REFUSALS.unavailable) }, 400);
    console.error('[team-invite] create:', code);
    return json({ ok: false, error: CREATE_REFUSALS.unavailable }, 500);
  }
  const d = (data || {}) as Row;
  if (!validCode(String(d.code || ''))) return json({ ok: false, error: CREATE_REFUSALS.unavailable }, 500);
  return json({ ok: true, invite: { id: d.id, code: d.code, role: d.role, name: d.name || '', expiresAt: d.expiresAt } });
}

async function checkCode(code: string, who: string) {
  const { data, error } = await admin.rpc('team_invite_check', { p_code: code, p_who: who });
  if (error) { console.error('[team-invite] check:', String((error as Row).code || '')); return null; }
  return (data || {}) as Row;
}

// The login for this email: made new, or proved by its password. Returns
// { userId, made } or { reason }.
async function loginFor(email: string, password: string): Promise<Row> {
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    // The owner chose to invite this person and handed them the link
    // themselves; the project's built-in mail cannot reach outside
    // addresses. Same as subcontractor-join.
    email_confirm: true,
    user_metadata: { scope_kind: 'staff' },
  });
  if (!createError && created && created.user) return { userId: created.user.id, made: true };
  const msg = String((createError && createError.message) || '');
  if (/password/i.test(msg) && !/already|registered|exists/i.test(msg)) return { reason: 'weak-password' };
  if (!/already|registered|exists/i.test(msg)) {
    console.error('[team-invite] create login failed');
    return { reason: 'unavailable' };
  }
  // The address has a login already: it joins only with its own password.
  const asPerson = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: signedIn, error: signInError } = await asPerson.auth.signInWithPassword({ email, password });
  if (signInError || !signedIn || !signedIn.user) return { reason: 'sign-in' };
  // That sign-in was only the proof: its session is ended here, and no
  // other session of theirs is touched.
  await asPerson.auth.signOut({ scope: 'local' }).catch(() => {});
  return { userId: signedIn.user.id, made: false };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) return trouble();

  try {
    const body = (await req.json().catch(() => ({}))) as Row;
    const action = String(body.action || '');

    if (action === 'create') return await createInvite(req, body);
    if (action !== 'preview' && action !== 'join') return json({ ok: false, error: 'unknown-action' }, 400);

    const code = String(body.code || '').trim().toLowerCase();
    const who = await whoHash(req);
    // Counted even when it is not the shape of a code (team_invite_check).
    const checked = await checkCode(code, who);
    if (!checked) return trouble();
    if (!checked.ok) return refuse(String(checked.reason || 'not-found'), checked.reason === 'too-many-tries' ? 429 : 404);
    const business = { name: String(checked.business || '') };

    if (action === 'preview') {
      return json({ ok: true, business, role: checked.role, name: String(checked.name || '') });
    }

    const check = checkJoin(body);
    if (!check.ok) return json({ ok: false, reason: 'invalid', errors: check.errors }, 400);
    const v = check.value;

    const login = await loginFor(v.email, v.password);
    if (login.reason === 'weak-password') {
      return json({ ok: false, reason: 'invalid', errors: { password: 'That password was not accepted. Choose a longer one that is harder to guess.' } }, 400);
    }
    if (login.reason === 'sign-in') {
      await admin.rpc('team_invite_failed_signin', { p_code: code, p_who: who });
      return refuse('sign-in', 401);
    }
    if (login.reason) return trouble();

    const { data, error } = await admin.rpc('team_invite_redeem', { p_code: code, p_user: login.userId, p_name: v.name });
    const answer = (data || {}) as Row;
    if (error || !answer.ok) {
      // A login made just now with nothing behind it would stop this person
      // trying again with the same email. Take it back out.
      if (login.made) {
        await admin.auth.admin.deleteUser(login.userId).catch(() => console.error('[team-invite] could not undo a new login'));
      }
      if (error) { console.error('[team-invite] redeem:', String((error as Row).code || '')); return trouble(); }
      return refuse(String(answer.reason || 'unavailable'), answer.reason === 'other-business' || answer.reason === 'subcontractor' ? 409 : 404);
    }
    return json({ ok: true, business: { name: String(answer.business || business.name) }, role: answer.role, already: answer.already === true });
  } catch (err) {
    console.error('[team-invite]', err instanceof Error ? err.name : 'error');
    return trouble();
  }
});
