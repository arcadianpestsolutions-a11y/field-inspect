// A phone that leaves a business: removed by the owner, or signed out on
// purpose (v247, audit PROD-3 and the old roadmap note P11).
//
// WHY. A technician who left, or was let go, kept every client's name,
// address, phone and report on their phone: signing out wiped nothing, and
// nothing told the phone they had gone. Now:
//
//   1. REMOVED BY THE OWNER (More > Team > Remove from team). While someone
//      is on a team, each of their phones registers a random secret with the
//      server (team_device_register, migration 086). The phone asks one
//      question with it, with or without a login (team_removed_check): was
//      this person removed from this business since this phone registered,
//      and are they still out? It asks when the app opens with signal, when
//      the signal comes back (at most every 10 minutes), and at once when a
//      sign-in finds no team row. ONLY a "yes" (HTTP 200, removed: true)
//      deletes the business's work from the phone. A network error, a
//      timeout, a refused or expired login, a missing team row, any other
//      answer: nothing is deleted.
//   2. SIGNING OUT. "Log out" asks: log out and keep the work here (as
//      before), or log out and remove this business's data from this phone.
//      If anything has not uploaded yet, it says how many, and the person
//      chooses to keep it or remove it anyway.
//
// WHAT IS DELETED. Scope's database for this business on this phone
// (IndexedDB field-inspect-db: jobs, reports, photos and voice notes,
// clients, invoices, the waiting lists), the signed copies of reports
// (scope-kept-copies), and every Scope setting kept on the phone that is not
// the demo's or the test suite's (localStorage and sessionStorage keys that
// start with "scope" or "field-inspect"), then the sign-in itself. The
// colour theme stays (it is the phone's, not the business's). The app's own
// files stay, so it still opens.
//
// THE DEMO NEVER WIPES ANYTHING, and the real app never touches the demo's
// or the suite's data: each has its own database and its own keys (db.js,
// sync.js WAITING_KEY), and a wipe is refused outside the real app.
//
// EXPOSES   window.TeamLeave = { mode, namesFor, isBusinessKey, decide,
//           askServer, checkNow, afterRole, wipeLocal, wipeAndLeave,
//           takeNotice, offerSignOut, waitingWords, DEVICE_KEY, _use }
// DEPENDS   window.SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY (the question),
//           DB.closeForWipe, KeptCopies.closeForWipe, Sync.signOut,
//           SyncState / SyncWaiting / KeptCopies (what has not uploaded),
//           Org (the business's name for the one sentence), Common.toast.
(() => {
  'use strict';

  if (window.TeamLeave) return;

  const DEVICE_KEY = 'scope.team-device.v1';
  // Written after the wipe (so it survives it), read once by app.js.
  const NOTICE_KEY = 'scope-left-notice';
  const KEEP_KEYS = ['scope-theme', NOTICE_KEY];
  const CHECK_EVERY_MS = 10 * 60000;

  let testHooks = null;
  const mode = () => (testHooks && testHooks.mode) || (window.IS_TEST ? 'test' : window.IS_DEMO ? 'demo' : 'real');

  // Each mode's own places (the same names db.js, kept-copies.js and sync.js
  // choose). Pure.
  function namesFor(m) {
    if (m === 'test') return { db: 'field-inspect-db-test', kept: 'scope-kept-copies-test', waiting: 'scope.waiting.v1.test' };
    if (m === 'demo') return { db: 'field-inspect-db-demo', kept: 'scope-kept-copies-demo', waiting: 'scope.waiting.v1.demo' };
    return { db: 'field-inspect-db', kept: 'scope-kept-copies', waiting: 'scope.waiting.v1' };
  }

  // A key the real app's business data lives under. Not the demo's or the
  // suite's ("...demo...", "...test..." as a word of the key), not the theme.
  const OTHER_MODE = /(^|[.:_-])(demo|test)([.:_-]|$)/i;
  function isBusinessKey(key) {
    const k = String(key || '');
    if (!/^(scope|field-inspect)/i.test(k)) return false;
    if (KEEP_KEYS.includes(k)) return false;
    return !OTHER_MODE.test(k);
  }
  // The sign-in Supabase keeps on the phone.
  const isSignInKey = (key) => /^sb-[a-z0-9]+-auth-token(-code-verifier)?$/i.test(String(key || ''));

  // The ONE answer a phone wipes on. Pure.
  function decide(reply) {
    return !!reply && reply.status === 200 && !!reply.body && typeof reply.body === 'object'
      && !Array.isArray(reply.body) && reply.body.removed === true;
  }

  // { userId, orgId, secret } kept for this phone, or null.
  function record() {
    try {
      const r = JSON.parse(localStorage.getItem(DEVICE_KEY) || 'null');
      const uuid = /^[0-9a-f-]{36}$/i;
      if (r && uuid.test(String(r.userId)) && uuid.test(String(r.orgId)) && /^[a-f0-9]{64}$/.test(String(r.secret))) return r;
    } catch (e) { /* none */ }
    return null;
  }
  function randomSecret() {
    const a = new Uint8Array(32);
    crypto.getRandomValues(a);
    return Array.from(a).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Asks the server. Returns { status, body } for any HTTP answer, or null
  // when there was none (no signal, a timeout). Never throws.
  async function askServer(rec, opts) {
    const o = opts || {};
    const url = o.url || window.SUPABASE_URL;
    const key = o.key || window.SUPABASE_PUBLISHABLE_KEY;
    const go = o.fetch || (testHooks && testHooks.fetch) || (typeof fetch === 'function' ? fetch.bind(window) : null);
    if (!rec || !url || !key || !go) return null;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), o.timeoutMs || (testHooks && testHooks.timeoutMs) || 8000) : null;
    try {
      const res = await go(`${url}/rest/v1/rpc/team_removed_check`, {
        method: 'POST',
        // No login: the secret is the question's only key. A removed
        // person's sessions have been ended, so a login could not be used.
        headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_user: rec.userId, p_org: rec.orgId, p_secret: rec.secret }),
        signal: ctl ? ctl.signal : undefined,
        cache: 'no-store',
      });
      let body = null;
      try { body = await res.json(); } catch (e) { body = null; }
      return { status: res.status, body };
    } catch (e) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  let lastAskedAt = 0;
  let asking = null;
  // Asks now (real app, with signal, with a registered phone) and wipes on
  // a definite "removed". Resolves true when it wiped.
  function checkNow(opts) {
    const force = !!(opts && opts.force);
    if (mode() !== 'real') return Promise.resolve(false);
    if (asking) return asking;
    const rec = record();
    if (!rec || navigator.onLine === false) return Promise.resolve(false);
    if (!force && Date.now() - lastAskedAt < CHECK_EVERY_MS) return Promise.resolve(false);
    lastAskedAt = Date.now();
    asking = (async () => {
      const reply = await askServer(rec);
      if (!decide(reply)) return false;
      await ((testHooks && testHooks.leave) || wipeAndLeave)('removed');
      return true;
    })().catch(() => false).finally(() => { asking = null; });
    return asking;
  }

  // Called by sync.js after it has read this login's team row.
  //   member: true  - on a team: this phone is registered (once per page).
  //   member: false - a DEFINITE "no row" (not a failed read): ask now.
  let confirmedFor = '';
  async function afterRole(info) {
    const i = info || {};
    if (mode() !== 'real' || !i.userId) return;
    if (!i.member) {
      const rec = record();
      if (rec && rec.userId === i.userId) await checkNow({ force: true });
      return;
    }
    const client = i.client || window.supabaseClient;
    if (!client || typeof client.rpc !== 'function' || confirmedFor === i.userId) return;
    let rec = record();
    if (rec && rec.userId !== i.userId) rec = null;
    try {
      const secret = rec ? rec.secret : randomSecret();
      const { data, error } = await client.rpc('team_device_register', { p_secret: secret });
      if (error || !data || data.registered !== true || !data.orgId) return; // e.g. 086 not run yet: asked again next start
      if (rec && rec.orgId !== data.orgId) {
        // On a different team now: a new secret for it.
        const fresh = randomSecret();
        const again = await client.rpc('team_device_register', { p_secret: fresh });
        if (again.error || !again.data || again.data.registered !== true) return;
        localStorage.setItem(DEVICE_KEY, JSON.stringify({ userId: i.userId, orgId: again.data.orgId, secret: fresh }));
      } else if (!rec) {
        localStorage.setItem(DEVICE_KEY, JSON.stringify({ userId: i.userId, orgId: data.orgId, secret }));
      }
      confirmedFor = i.userId;
    } catch (e) { /* asked again next start */ }
  }

  function deleteDatabase(name, waitMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      let req;
      try { req = indexedDB.deleteDatabase(name); } catch (e) { finish(false); return; }
      req.onsuccess = () => finish(true);
      req.onerror = () => finish(false);
      // Another tab still has it open: it is told to close (db.js reloads
      // it) and the delete finishes then. Not waited for for ever.
      req.onblocked = () => { setTimeout(() => finish('blocked'), waitMs || 4000); };
    });
  }
  function storages(o) {
    if (o.storages) return o.storages;
    const out = [];
    try { out.push(window.localStorage); } catch (e) { /* none */ }
    try { out.push(window.sessionStorage); } catch (e) { /* none */ }
    return out;
  }

  // Deletes this business's data from the phone. Only in the real app; the
  // suite may pass its own names and storage (never the page's own).
  // Resolves { wiped, databases, keys } or { wiped: false, reason }.
  async function wipeLocal(opts) {
    const o = opts || {};
    const m = mode();
    if (m === 'demo') return { wiped: false, reason: 'demo' };
    if (m !== 'real' && !(m === 'test' && o.names && o.storages)) return { wiped: false, reason: m };
    const names = o.names || namesFor('real');
    if (m === 'test' && (names.db === (window.DB && window.DB.name) || names.db === 'field-inspect-db' || names.db === 'field-inspect-db-demo')) {
      return { wiped: false, reason: 'not-the-suites' };
    }
    // This page lets go of its own databases first, for good.
    if (window.DB && window.DB.name === names.db && typeof window.DB.closeForWipe === 'function') await window.DB.closeForWipe();
    const kc = window.KeptCopies;
    if (kc && typeof kc.dbName === 'function' && kc.dbName() === names.kept && typeof kc.closeForWipe === 'function') await kc.closeForWipe();
    const databases = {};
    for (const n of [names.db, names.kept]) databases[n] = await deleteDatabase(n, o.waitMs);
    let keys = 0;
    for (const store of storages(o)) {
      if (!store) continue;
      const names2 = [];
      for (let i = 0; i < store.length; i += 1) names2.push(store.key(i));
      for (const k of names2) {
        if (isBusinessKey(k) || (m === 'real' && isSignInKey(k))) { store.removeItem(k); keys += 1; }
      }
    }
    return { wiped: true, databases, keys };
  }

  function businessName() {
    try {
      const o = window.Org && window.Org.get ? window.Org.get() : null;
      return String((o && (o.tradingName || o.name)) || '').trim();
    } catch (e) { return ''; }
  }
  function sentenceFor(why, name) {
    if (why === 'removed') {
      return name
        ? `You are no longer on the team at ${name}, so Scope has removed the business's work from this phone.`
        : 'You are no longer on the business\'s team, so Scope has removed its work from this phone.';
    }
    return 'This business\'s work has been removed from this phone.';
  }

  // Wipes, signs out, and opens the sign-in screen with one sentence.
  let leaving = false;
  async function wipeAndLeave(why) {
    if (mode() !== 'real' || leaving) return false;
    leaving = true;
    const name = businessName();
    const S = window.Sync;
    // The sign-in goes first, while the client still has it; its own
    // storage key is removed by the wipe either way.
    if (S && typeof S.signOut === 'function') { try { await S.signOut(); } catch (e) { /* removed below */ } }
    await wipeLocal();
    try { sessionStorage.setItem(NOTICE_KEY, sentenceFor(why, name)); } catch (e) { /* said nowhere */ }
    try { location.replace(location.pathname); } catch (e) { /* stays */ }
    return true;
  }

  // The sentence to show on the sign-in screen after a wipe, once.
  function takeNotice() {
    try {
      const t = sessionStorage.getItem(NOTICE_KEY) || '';
      sessionStorage.removeItem(NOTICE_KEY);
      return t;
    } catch (e) { return ''; }
  }

  // ---------- Log out ----------
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;
  const andList = (parts) => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);
  // "3 photos and 1 job", or '' for nothing waiting. Pure.
  function waitingWords(c) {
    const w = c || {};
    const r = w.records || {};
    const parts = [];
    for (const [k, one] of [['jobs', 'job'], ['reports', 'report'], ['invoices', 'invoice'], ['clients', 'client']]) {
      if (Number(r[k]) > 0) parts.push(plural(Number(r[k]), one));
    }
    if (Number(w.photos) > 0) parts.push(plural(Number(w.photos), 'photo'));
    if (Number(w.copies) > 0) parts.push(plural(Number(w.copies), 'signed copy', 'signed copies'));
    return andList(parts);
  }
  async function countWaiting() {
    const out = { photos: 0, records: {}, copies: 0 };
    try { if (window.SyncState && window.SyncState.countPending) out.photos = await window.SyncState.countPending(); } catch (e) { /* none counted */ }
    try { if (window.SyncState && window.SyncState.countRecords) out.records = await window.SyncState.countRecords(); } catch (e) { /* none counted */ }
    try { if (window.KeptCopies && window.KeptCopies.pendingCount) out.copies = await window.KeptCopies.pendingCount(); } catch (e) { /* none counted */ }
    return out;
  }

  function el(tag, props, kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v);
    }
    for (const c of kids || []) if (c) n.appendChild(c);
    return n;
  }

  // The Log out button. Resolves 'kept' (logged out, work kept), 'removed'
  // (logged out, work removed), or 'stayed'.
  async function offerSignOut() {
    const h = testHooks || {};
    const signOut = h.signOut || (async () => { if (window.Sync && window.Sync.signOut) await window.Sync.signOut(); });
    const old = document.getElementById('signout-sheet');
    if (old) old.remove();
    const waiting = waitingWords(await (h.counts || countWaiting)());
    const canRemove = mode() !== 'demo';
    const keepBtn = el('button', { type: 'button', class: 'btn btn-primary full', id: 'signout-keep', text: 'Log out' });
    const removeBtn = canRemove ? el('button', { type: 'button', class: 'btn btn-danger full', id: 'signout-remove',
      text: waiting ? 'Remove anyway and log out' : 'Log out and remove this business\'s data from this phone' }) : null;
    const stayBtn = el('button', { type: 'button', class: 'btn btn-secondary full', id: 'signout-stay', text: 'Stay signed in' });
    const card = el('div', { class: 'business-card signout-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'signout-title' }, [
      el('h2', { id: 'signout-title', text: 'Log out' }),
      el('p', { class: 'business-hint', id: 'signout-keep-note', text: 'Logging out keeps this business\'s work on this phone, so it opens with no signal next time you sign in.' }),
      canRemove ? el('p', { class: 'business-hint', id: 'signout-remove-note', text: 'If this phone is not yours to keep, or you are leaving the business, remove the data instead. It is all kept on Scope\'s server.' }) : null,
      waiting && canRemove ? el('p', { class: 'signout-waiting', id: 'signout-waiting', role: 'alert',
        text: `${waiting} on this phone ${/^1 [a-z ]+$/.test(waiting) ? 'has' : 'have'} not uploaded yet. Removing the data now loses ${/^1 [a-z ]+$/.test(waiting) ? 'it' : 'them'} for good. To keep ${/^1 [a-z ]+$/.test(waiting) ? 'it' : 'them'}, log out without removing, and sync when you have signal.` }) : null,
      el('div', { class: 'signout-actions' }, [keepBtn, removeBtn, stayBtn]),
    ]);
    const sheet = el('section', { id: 'signout-sheet', class: 'modal signout-sheet' }, [card]);
    document.body.appendChild(sheet);
    if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(sheet);
    try { keepBtn.focus(); } catch (e) { /* fine */ }
    return new Promise((resolve) => {
      let busy = false;
      const done = (v) => { sheet.remove(); resolve(v); };
      stayBtn.addEventListener('click', () => { if (!busy) done('stayed'); });
      keepBtn.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        try { await signOut(); } catch (e) { /* the sign-in screen says */ }
        done('kept');
      });
      if (removeBtn) removeBtn.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        removeBtn.disabled = true;
        if (h.wipe) {
          try { await signOut(); } catch (e) { /* removed with the data */ }
          await h.wipe();
        } else {
          await wipeAndLeave('chosen');
        }
        done('removed');
      });
    });
  }

  // When the signal comes back: ask again (at most every 10 minutes).
  window.addEventListener('online', () => { checkNow().catch(() => {}); });

  window.TeamLeave = {
    mode, namesFor, isBusinessKey, decide, askServer, checkNow, afterRole, wipeLocal, wipeAndLeave,
    takeNotice, offerSignOut, waitingWords, sentenceFor, record, DEVICE_KEY, NOTICE_KEY,
    // The suite only: { mode, signOut, wipe, counts, fetch, timeoutMs, leave }
    // (null puts them back).
    _use: (hooks) => { testHooks = hooks || null; lastAskedAt = 0; confirmedFor = ''; },
  };
})();
