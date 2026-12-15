// ---------------------------------------------------------------------------
// permissions.js - what each technician may do, switched by the owner (v216).
//
// WHY THIS EXISTS. Tal, 4 Dec 2026, on "any technician can invoice a job
// nobody is assigned to": "keep it for now but put it on a permissions base
// so you should be able to allow or disallow. start as allowed as default".
//
// THE LIST. One entry per permission: its key, what the owner reads on the
// Team screen (label, help), what the toast says once it is switched, and
// its default. The server keeps the same keys and defaults in
// public.team_permission_defaults() (migration 062; 075 the latest). A new permission is one
// entry here and one key there.
//
// HOW IT IS KEPT. user_roles.permissions on the server: a JSON object of
// key -> true / false. A key that is missing means its default, so every
// technician starts with the defaults and nothing has to be filled in.
//
// v217: takeUnassigned. Asked whether a technician with invoiceUnassigned
// off could still give a job nobody has to himself and invoice it, Tal
// said: "as default alex should be able to assign himself jobs or switch
// them around, or it opens a request to put it on someone else." On by
// default; off, taking a job nobody has becomes asking the owner for it
// (job-requests.js), and the server refuses the take (migration 063).
//
// WHO IT LIMITS. Technicians only. The owner (admin) is never limited, and a
// subcontractor has no team record at all (migration 048), so none of this
// reaches them. A phone that does not know (no signal since sign-in, a
// server without migration 062) goes by the defaults: allowed.
//
// EXPOSES   window.TeamPermissions = { LIST, list, keys, known, find, defaultFor,
//           clean, resolve, mine, columnMissing, functionMissing }
//           (not window.Permissions: every browser already has one, its own
//           Permissions API, and this file would have stepped aside for it.)
// DEPENDS   Sync (permissions(), isAdmin()), read when asked; nothing else.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.TeamPermissions) return;

  const LIST = Object.freeze([
    Object.freeze({
      key: 'invoiceUnassigned',
      label: 'Can invoice jobs nobody is assigned to',
      help: 'Off: they can invoice only jobs given to them. They can still do the job.',
      saidOn: 'can now invoice jobs nobody is assigned to.',
      saidOff: 'can now invoice only jobs given to them.',
      default: true,
    }),
    Object.freeze({
      key: 'takeUnassigned',
      label: 'Can take jobs nobody is assigned to',
      help: 'Off: they ask you for the job instead of taking it.',
      saidOn: 'can now take jobs nobody is assigned to.',
      saidOff: 'will now ask you for jobs nobody is assigned to.',
      default: true,
    }),
    // v230: stand-alone quotes (quotes.js, migration 075). On by default,
    // as Tal set the others ("start as allowed as default"): off, they see
    // the quotes on their own jobs and make none.
    Object.freeze({
      key: 'makeQuotes',
      label: 'Can make and send quotes',
      help: 'Off: they can see quotes on their own jobs, but you make and send them.',
      saidOn: 'can now make and send quotes.',
      saidOff: 'can no longer make or send quotes.',
      default: true,
    }),
  ]);

  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const byKey = new Map(LIST.map((p) => [p.key, p]));

  const list = () => LIST.slice();
  const keys = () => LIST.map((p) => p.key);
  const known = (key) => typeof key === 'string' && byKey.has(key);
  const find = (key) => (known(key) ? byKey.get(key) : null);
  // A key Scope does not know is never allowed.
  const defaultFor = (key) => (known(key) ? byKey.get(key).default === true : false);

  // Only known keys with a true / false value: anything else in a stored or
  // cached value is dropped, so it falls back to the default.
  function clean(value) {
    const out = {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
    for (const p of LIST) {
      if (has(value, p.key) && typeof value[p.key] === 'boolean') out[p.key] = value[p.key];
    }
    return out;
  }

  // What a set of permissions says for one key: its own true / false, or the
  // default when it says nothing.
  function resolve(perms, key) {
    if (!known(key)) return false;
    const c = clean(perms);
    return has(c, key) ? c[key] : defaultFor(key);
  }

  // What the person signed in on this device may do. The owner, the demo and
  // a page with no sign-in code (the test page) are never limited; a
  // technician goes by what sync.js last read for them, or the defaults.
  function mine(key) {
    if (!known(key)) return false;
    const S = window.Sync;
    if (window.IS_DEMO) return true;
    if (!S) return defaultFor(key);
    try { if (typeof S.isAdmin === 'function' && S.isAdmin()) return true; } catch (e) { /* asked as a technician below */ }
    let perms = null;
    try { perms = typeof S.permissions === 'function' ? S.permissions() : null; } catch (e) { perms = null; }
    return resolve(perms, key);
  }

  const words = (error) => `${(error && error.message) || ''} ${(error && error.details) || ''} ${(error && error.hint) || ''}`;
  // The server has no user_roles.permissions yet (migration 062 not run):
  // Postgres's "column ... does not exist" (42703), or PostgREST's schema
  // cache saying the same about this column.
  function columnMissing(error) {
    if (!error) return false;
    if (error.code === '42703' || error.code === 'PGRST204') return true;
    const w = words(error);
    return /permissions/i.test(w) && /does not exist|schema cache|could not find/i.test(w);
  }
  // A function the server does not have yet (PGRST202, or Postgres's own 42883).
  function functionMissing(error) {
    if (!error) return false;
    if (error.code === 'PGRST202' || error.code === '42883') return true;
    return /could not find the function|function .* does not exist/i.test(words(error));
  }

  window.TeamPermissions = { LIST, list, keys, known, find, defaultFor, clean, resolve, mine, columnMissing, functionMissing };
})();
