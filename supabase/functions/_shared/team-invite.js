// The rules for joining a business's team by invite (v247, audit PROD-3).
//
// Shared by the team-invite Edge Function, the join page (join-team.html)
// and the browser test suite, so all three agree on what a code looks like,
// what a joining person must type, and what each refusal says. No imports
// and no platform calls.
//
// The link an owner sends carries the code and nothing else, after a "#",
// so it never reaches a web server's logs: join-team.html#<64 hex>.

export const CODE_PATTERN = /^[a-f0-9]{64}$/;
export function validCode(c) {
  return typeof c === 'string' && CODE_PATTERN.test(c);
}

// What is after the "#" of the page's address, as a code, or ''.
export function codeFromHash(hash) {
  const c = String(hash || '').replace(/^#/, '').trim().toLowerCase();
  return validCode(c) ? c : '';
}

// The page an invited person opens. base is the address of the app (or
// any page in its folder), e.g. https://example.github.io/field-inspect/
export function inviteLink(base, code) {
  if (!validCode(code)) return '';
  const b = String(base || '').split('#')[0].split('?')[0].replace(/[^/]*$/, '');
  return b ? `${b}join-team.html#${code}` : '';
}

// The roles Scope has (user_roles.role). No new ones.
export const ROLES = ['technician', 'admin'];
export function roleLabel(role) {
  return role === 'admin' ? 'Owner' : 'Technician';
}

export const INVITE_DAYS = 7;
export const LIMITS = { name: 80, email: 200, passwordMin: 8, passwordMax: 200 };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const oneLine = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// What a joining person typed, tidied and checked. The password is not
// trimmed: it is theirs, exactly as typed.
export function checkJoin(input) {
  const v = input || {};
  const value = {
    name: oneLine(v.name, LIMITS.name + 1),
    email: oneLine(v.email, LIMITS.email + 1).toLowerCase(),
    password: typeof v.password === 'string' ? v.password : '',
  };
  const errors = {};
  if (value.name.length > LIMITS.name) errors.name = `A name can be at most ${LIMITS.name} characters.`;
  if (!EMAIL.test(value.email) || value.email.length > LIMITS.email) errors.email = 'Enter your email address. You will sign in to Scope with it.';
  if (value.password.length < LIMITS.passwordMin) errors.password = `A password has at least ${LIMITS.passwordMin} characters.`;
  else if (value.password.length > LIMITS.passwordMax) errors.password = 'That password is too long.';
  return { ok: Object.keys(errors).length === 0, value, errors };
}

// One sentence per answer. The same words whether or not an email address
// already has a Scope login: a wrong password and an unknown address are
// not told apart.
export const REFUSALS = {
  'not-a-code': 'This invite link is not complete. Ask the business that sent it to send it again.',
  'not-found': 'This invite link is not right. Ask the business that sent it for a new one.',
  used: 'This invite has been used already. Ask the business that sent it for a new one if you still need to join.',
  cancelled: 'The business cancelled this invite. Ask them for a new one if you still need to join.',
  expired: `This invite has run out (an invite lasts ${INVITE_DAYS} days). Ask the business that sent it for a new one.`,
  'too-many-tries': 'Too many tries. Wait an hour, then try again.',
  'other-business': 'This login already belongs to another business in Scope, and one login works for one business. Use a different email address to join.',
  subcontractor: 'This login is a subcontractor\'s login in Scope. Use a different email address to join the team.',
  'sign-in': 'We could not sign you in with that email address and password. Check them and try again.',
  'no-login': 'Something went wrong on our side. Nothing was changed. Try again shortly.',
  unavailable: 'Something went wrong on our side. Nothing was changed. Try again shortly.',
};
export function refusalText(reason) {
  return REFUSALS[reason] || REFUSALS.unavailable;
}

// What an owner is told when making an invite fails.
export const CREATE_REFUSALS = {
  'not-owner': 'Only the business owner can invite people to the team.',
  'sign-in': 'Sign in again, then make the invite.',
  unavailable: 'The invite was not made. Check your signal and try again.',
};
