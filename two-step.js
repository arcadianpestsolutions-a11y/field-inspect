// Two-step login (v228).
//
// WHY. Tal, 15 Dec 2026, item 1 of the launch plan: "two-step login". A
// password alone is all that stands between a stranger and every client's
// name, address and phone number. With two-step login on, signing in also
// needs the 6-digit code from an authenticator app on the person's phone
// (Google Authenticator, Microsoft Authenticator, a password manager).
//
// HOW. Supabase's own TOTP factors (supabase.auth.mfa in vendor/supabase,
// 2.112.3). Nothing of ours keeps the secret: Supabase makes it, the phone's
// app keeps it, and Supabase checks each code.
//   Settings > Two-step login   set it up (QR code, or the key typed in,
//                               then a code to prove it worked) or turn it
//                               off (asked first, and it needs a current code)
//   Signing in                  after the password, when the account has it
//                               on, the code is asked for before the app opens
//
// NEVER FORCED. Each person turns it on for themselves; nobody is locked out
// by a setting someone else chose. Owners are told it is recommended.
//
// OFFLINE. A phone already signed in keeps working with no signal: a code
// cannot be checked without the internet, and a technician in a subfloor
// must not be locked out of the report they are writing. The question is
// asked at a real sign-in, and when the app is opened with signal on a
// device whose sign-in has not had its code yet (sync.js twoStepGate).
//
// WHAT IT DOES NOT DO (yet). The database does not refuse a password-only
// sign-in by itself; the app does. Making the server insist (row rules that
// read the sign-in's "aal2" level) is a separate, later change.
//
// The demo and the suite have no sign-in. The screen still opens there, and
// says it works on a real sign-in. The suite hands in a stand-in client
// (_useClient) to test every step.
(() => {
  'use strict';

  let testClient = null;
  const client = () => testClient || window.supabaseClient || null;
  const hasMfa = (c) => !!(c && c.auth && c.auth.mfa && typeof c.auth.mfa.listFactors === 'function');

  // v228: whose sign-in is still waiting for its code, kept on the device so
  // closing the app at the code screen and opening it again (even with no
  // signal) asks again rather than opening the app on a half sign-in.
  const PENDING_KEY = 'scope.twoStep.pending.v1' + (window.IS_TEST ? ':test' : '');

  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  function make(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(cls, text, id) {
    const b = make('button', cls, text);
    b.type = 'button';
    if (id) b.id = id;
    return b;
  }

  // ---------- the code itself ----------
  function cleanCode(v) { return String(v == null ? '' : v).replace(/[\s-]/g, ''); }
  function codeProblem(v) {
    const c = cleanCode(v);
    if (!c) return 'Type the 6-digit code from your authenticator app.';
    if (!/^\d{6}$/.test(c)) return 'The code is 6 numbers. Type the one your authenticator app shows now.';
    return '';
  }
  // What went wrong, in words a person can act on. Supabase answers a wrong
  // code with "Invalid TOTP code entered".
  function plainError(e) {
    const code = String((e && e.code) || '');
    const status = e && e.status;
    const msg = String((e && e.message) || '');
    if (code === 'mfa_verification_failed' || /invalid totp|invalid.*code/i.test(msg)) {
      return 'That code is not right. The code changes every 30 seconds: type the one showing now.';
    }
    if (code === 'mfa_challenge_expired' || /expired/i.test(msg)) return 'That took too long. Type the code showing now.';
    if (status === 429 || code === 'over_request_rate_limit' || code === 'mfa_verification_rejected' || /rate limit|too many/i.test(msg)) {
      return 'Too many tries. Wait a minute, then try again.';
    }
    if (navigator.onLine === false || /failed to fetch|network|load failed/i.test(msg)) {
      return 'No signal. Two-step login needs the internet to check the code. Try again when you have signal.';
    }
    return msg ? `That did not work: ${msg}` : 'That did not work. Try again.';
  }

  // ---------- talking to Supabase ----------
  // Whether this sign-in still needs its code: the account has a code set up
  // (nextLevel aal2) and this sign-in has not given one (currentLevel aal1).
  // Read from the session on the device, so it answers with no signal.
  async function needsCode(c) {
    const cl = c || client();
    if (!cl || !cl.auth || !cl.auth.mfa || typeof cl.auth.mfa.getAuthenticatorAssuranceLevel !== 'function') return false;
    try {
      const { data, error } = await cl.auth.mfa.getAuthenticatorAssuranceLevel();
      if (error || !data) return false;
      return data.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
    } catch (e) { return false; }
  }
  // The same question from a session in hand, with no call to Supabase at
  // all: sync.js asks it inside onAuthStateChange, where calling back into
  // the client (getSession takes the same lock) can hang the sign-in.
  // currentLevel is the sign-in's own "aal" claim; nextLevel is aal2 when
  // the account has a verified code set up.
  function levelsOf(session) {
    if (!session || !session.user) return null;
    let current = null;
    try {
      const part = String(session.access_token || '').split('.')[1] || '';
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      const claims = JSON.parse(atob(b64 + '==='.slice((b64.length + 3) % 4)));
      current = (claims && claims.aal) || null;
    } catch (e) { current = null; }
    const factors = Array.isArray(session.user.factors) ? session.user.factors : [];
    const on = factors.some((f) => f && f.status === 'verified');
    return { currentLevel: current, nextLevel: on ? 'aal2' : current };
  }
  function needsCodeFor(session) {
    const l = levelsOf(session);
    return !!l && l.nextLevel === 'aal2' && l.currentLevel !== 'aal2';
  }
  // Whether this account has it on, from the device's copy of the sign-in
  // (no signal needed). Used for the words on the Settings button only.
  // Does the server say this sign-in still owes its two-step code (086)?
  // Only a definite "false" from aal_ok counts; an older server or no
  // answer is no.
  async function serverWantsCode(cl) {
    try {
      const { data, error } = await cl.rpc('aal_ok');
      return !error && data === false;
    } catch (e) { return false; }
  }
  async function knownOn(c) {
    const cl = c || client();
    if (!cl || !cl.auth || !cl.auth.mfa || typeof cl.auth.mfa.getAuthenticatorAssuranceLevel !== 'function') return false;
    try {
      const { data } = await cl.auth.mfa.getAuthenticatorAssuranceLevel();
      return !!data && data.nextLevel === 'aal2';
    } catch (e) { return false; }
  }

  // { on, factor, unfinished } from the server (needs signal).
  async function status(c) {
    const cl = c || client();
    const { data, error } = await cl.auth.mfa.listFactors();
    if (error) throw error;
    const all = (data && Array.isArray(data.all) ? data.all : (data && data.totp) || []);
    const totp = all.filter((f) => f && (f.factor_type || f.factorType || 'totp') === 'totp');
    const on = totp.find((f) => f.status === 'verified') || null;
    return { on: !!on, factor: on, unfinished: totp.filter((f) => f.status !== 'verified') };
  }

  async function verifyFactor(cl, factorId, code) {
    const ch = await cl.auth.mfa.challenge({ factorId });
    if (ch.error) throw ch.error;
    const v = await cl.auth.mfa.verify({ factorId, challengeId: ch.data && ch.data.id, code: cleanCode(code) });
    if (v.error) throw v.error;
    return v.data;
  }

  // Starts setting it up: a new code key, shown as a QR code and as text.
  // A setup left half done (the app closed before the code was typed) is
  // cleared first: Supabase keeps it, and a second one would be refused.
  async function startSetup(c) {
    const cl = c || client();
    const s = await status(cl);
    if (s.on) throw new Error('Two-step login is already on.');
    for (const f of s.unfinished) {
      try { await cl.auth.mfa.unenroll({ factorId: f.id }); } catch (e) { /* tried; the new one still gets made */ }
    }
    const { data, error } = await cl.auth.mfa.enroll({
      factorType: 'totp', issuer: 'Scope',
      // Unique per account, as Supabase asks; never shown to anyone.
      friendlyName: `Scope ${new Date().toISOString().slice(0, 19)}`,
    });
    if (error) throw error;
    const t = (data && data.totp) || {};
    return { factorId: data.id, secret: t.secret || '', uri: t.uri || '', qr: t.qr_code || '' };
  }
  async function confirmSetup(factorId, code, c) {
    const problem = codeProblem(code);
    if (problem) throw new Error(problem);
    return verifyFactor(c || client(), factorId, code);
  }
  async function cancelSetup(factorId, c) {
    if (!factorId) return;
    try { await (c || client()).auth.mfa.unenroll({ factorId }); } catch (e) { /* it is cleared next time */ }
  }
  // Off: a current code first, so a phone left signed in on a bench cannot
  // be used to take it off.
  async function turnOff(code, c) {
    const cl = c || client();
    const problem = codeProblem(code);
    if (problem) throw new Error(problem);
    const s = await status(cl);
    if (!s.on) return false;
    await verifyFactor(cl, s.factor.id, code);
    const { error } = await cl.auth.mfa.unenroll({ factorId: s.factor.id });
    if (error) throw error;
    return true;
  }
  // The code at sign-in. Supabase then upgrades the sign-in, and sync.js
  // opens the app (its onAuthStateChange hears MFA_CHALLENGE_VERIFIED).
  async function verifySignIn(code, c) {
    const cl = c || client();
    const problem = codeProblem(code);
    if (problem) throw new Error(problem);
    const s = await status(cl);
    if (!s.on) {
      // Turned off from another phone meanwhile: a fresh sign-in no longer
      // lists a code, and sync.js lets the app open.
      clearPending();
      if (typeof cl.auth.refreshSession === 'function') { try { await cl.auth.refreshSession(); } catch (e) { /* the next open asks nothing */ } }
      return true;
    }
    await verifyFactor(cl, s.factor.id, code);
    clearPending();
    return true;
  }

  // Whether sync.js holds this sign-in for its code (v228 review: here, not
  // in sync.js, so the suite can ask it; no call to Supabase). Held:
  //   - at a real sign-in (the password typed on this device in the last
  //     minute);
  //   - while the code box is on screen (R1-1: going to the authenticator
  //     app and back makes Supabase send SIGNED_IN or TOKEN_REFRESHED, and
  //     letting that through opened the app over the box the person had
  //     gone to fetch the code for);
  //   - once a code was asked for on this device and not given;
  //   - when the app opens with signal.
  // o: { sinceSignIn (ms since the password was typed), online }.
  function holdFor(session, event, o) {
    if (!needsCodeFor(session)) return false;
    const p = o || {};
    const fresh = event === 'SIGNED_IN' && Number(p.sinceSignIn) < 60000;
    const opening = event === 'INITIAL_SESSION' || event === 'RESTORE';
    return fresh || signInStepShowing() || isPending(session.user.id) || (opening && !!p.online);
  }

  // v228 review (R1-3): a reset-password link opened on an account with
  // two-step login. Supabase refuses a new password until the code is given
  // ("AAL2 session is required"), so the question waits for the code and is
  // asked once it has been. For this visit only: the link signs in again.
  // Returns 'ask' (now), 'wait' (after the code), 'after-code' (the code
  // was just given: ask now) or '' (nothing to ask).
  let recoveryWaiting = false;
  function recoveryStep(event, session) {
    const needs = needsCodeFor(session);
    if (event === 'PASSWORD_RECOVERY') {
      if (needs) { recoveryWaiting = true; return 'wait'; }
      return 'ask';
    }
    if (!session) { recoveryWaiting = false; return ''; }
    if (recoveryWaiting && !needs) { recoveryWaiting = false; return 'after-code'; }
    return '';
  }
  // Supabase's words for a password change refused for want of the code
  // are not ones a technician knows. '' for any other error.
  function passwordWords(error) {
    const e = error || {};
    if (e.code === 'insufficient_aal' || /aal2/i.test(String(e.message || ''))) {
      return 'Password not saved: type your two-step login code first, then change your password from the Password button.';
    }
    return '';
  }

  function markPending(userId) { try { localStorage.setItem(PENDING_KEY, String(userId || '?')); } catch (e) { /* this visit only */ } }
  function isPending(userId) {
    try { const v = localStorage.getItem(PENDING_KEY); return !!v && (!userId || v === String(userId) || v === '?'); } catch (e) { return false; }
  }
  function clearPending() { try { localStorage.removeItem(PENDING_KEY); } catch (e) { /* nothing kept */ } }

  // ---------- the code box ----------
  function codeBox(id) {
    const input = make('input', 'two-step-code');
    input.id = id;
    input.type = 'text';
    input.inputMode = 'numeric';
    input.autocomplete = 'one-time-code';
    input.setAttribute('autocomplete', 'one-time-code');
    input.setAttribute('pattern', '[0-9 ]*');
    input.maxLength = 7;
    input.placeholder = '6-digit code';
    input.setAttribute('aria-label', '6-digit code from your authenticator app');
    return input;
  }
  function errorLine(id) {
    const p = make('p', 'two-step-error hidden');
    p.id = id;
    p.setAttribute('role', 'alert');
    return p;
  }
  function say(p, text) { p.textContent = text || ''; p.classList.toggle('hidden', !text); }
  // The key in groups of four, easier to type from one screen to another.
  const grouped = (s) => String(s || '').replace(/\s/g, '').replace(/(.{4})/g, '$1 ').trim();
  const fmtDate = (iso) => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  };

  // ---------- Settings > Two-step login ----------
  async function openSettings(opts) {
    const o = opts || {};
    const old = document.getElementById('two-step-panel');
    if (old) old.remove();
    const panel = make('section', 'modal');
    panel.id = 'two-step-panel';
    const card = make('div', 'business-card two-step-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'two-step-title');
    const h = make('h2', '', 'Two-step login');
    h.id = 'two-step-title';
    h.tabIndex = -1;
    const body = make('div', 'two-step-body');
    body.id = 'two-step-body';
    card.append(h, body);
    panel.appendChild(card);
    document.body.appendChild(panel);
    h.focus();

    let pendingFactor = '';
    let busy = false;
    const close = async () => {
      if (pendingFactor) { const f = pendingFactor; pendingFactor = ''; await cancelSetup(f); }
      panel.remove();
      if (typeof o.onClose === 'function') o.onClose();
    };
    // Back on a phone and Esc on a PC (nav-history.js) press the close button.
    const actions = (...btns) => { const row = make('div', 'row gap two-step-actions'); row.append(...btns); return row; };
    const closeBtn = (label) => { const b = button('btn btn-secondary flex1', label || 'Close', 'two-step-close'); b.addEventListener('click', close); return b; };
    const about = () => make('p', 'business-hint',
      'Each time you sign in, Scope also asks for a 6-digit code from an app on your phone, such as Google Authenticator '
      + 'or Microsoft Authenticator. Someone who learns your password still cannot get in without your phone.');
    const draw = (...nodes) => { body.innerHTML = ''; body.append(...nodes); };

    const cl = client();
    if (!hasMfa(cl) || window.IS_DEMO) {
      const demoNote = make('p', 'business-hint two-step-demo',
        window.IS_DEMO
          ? 'This works when you sign in to Scope with your own account. The demo has no sign-in, so there is nothing to set up here.'
          : 'This works when you are signed in to Scope with your own account.');
      demoNote.id = 'two-step-demo';
      draw(about(), demoNote, actions(closeBtn()));
      return panel;
    }

    function drawOff(s) {
      const state = make('p', 'two-step-state', 'Off.');
      state.id = 'two-step-state';
      const rec = make('p', 'business-hint', o.owner
        ? 'Recommended for owners and office staff: your sign-in can see every client and every invoice.'
        : 'Recommended: it keeps your jobs and your clients’ details safe if your password is ever guessed or leaked.');
      const start = button('btn btn-primary full', 'Set up two-step login', 'two-step-start');
      start.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        start.disabled = true;
        start.textContent = 'Getting it ready…';
        try {
          drawSetup(await startSetup(cl));
        } catch (e) {
          if (window.ErrorLog) window.ErrorLog.note(e, 'two-step: start setup');
          toast(plainError(e));
          start.disabled = false;
          start.textContent = 'Set up two-step login';
        } finally { busy = false; }
      });
      draw(state, about(), rec, start, actions(closeBtn()));
    }

    function drawSetup(setup) {
      pendingFactor = setup.factorId;
      const steps = make('ol', 'two-step-steps');
      steps.append(
        make('li', '', 'On your phone, open an authenticator app (Google Authenticator, Microsoft Authenticator, or your password manager). Add a new account in it.'),
        make('li', '', 'Scan this QR code with it. Or, if you are on the same phone, type the key below into the app instead.'),
        make('li', '', 'Type the 6-digit code the app now shows for Scope.'));
      const qr = make('div', 'two-step-qr');
      qr.id = 'two-step-qr';
      qr.setAttribute('role', 'img');
      qr.setAttribute('aria-label', 'QR code to scan with your authenticator app');
      let drawn = false;
      if (setup.uri && window.QRCode) {
        try {
          new window.QRCode(qr, { text: setup.uri, width: 184, height: 184, colorDark: '#000000', colorLight: '#ffffff', correctLevel: window.QRCode.CorrectLevel.M });
          drawn = true;
        } catch (e) { drawn = false; }
      }
      if (!drawn && setup.qr) {
        const img = make('img');
        img.alt = 'QR code to scan with your authenticator app';
        img.src = setup.qr;
        qr.appendChild(img);
        drawn = true;
      }
      if (!drawn) qr.classList.add('hidden');
      const keyLabel = make('p', 'business-label', 'Key to type in, if you cannot scan:');
      const key = make('p', 'two-step-key', grouped(setup.secret));
      key.id = 'two-step-key';
      const input = codeBox('two-step-code');
      const err = errorLine('two-step-error');
      const ok = button('btn btn-primary flex1', 'Turn on', 'two-step-confirm');
      const cancel = button('btn btn-secondary flex1', 'Cancel', 'two-step-cancel');
      cancel.addEventListener('click', close);
      const go = async () => {
        if (busy) return;
        const problem = codeProblem(input.value);
        if (problem) { say(err, problem); input.focus(); return; }
        busy = true;
        ok.disabled = true;
        say(err, '');
        try {
          await confirmSetup(setup.factorId, input.value, cl);
          pendingFactor = '';
          clearPending();
          toast('Two-step login is on. Scope will ask for a code each time you sign in.');
          await refresh();
        } catch (e) {
          say(err, plainError(e));
          input.select();
          ok.disabled = false;
        } finally { busy = false; }
      };
      ok.addEventListener('click', go);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      draw(steps, qr, keyLabel, key, input, err, actions(cancel, ok));
      input.focus();
    }

    function drawOn(s) {
      const state = make('p', 'two-step-state two-step-on', 'On.');
      state.id = 'two-step-state';
      const since = fmtDate(s.factor && (s.factor.created_at || s.factor.updated_at));
      const words = make('p', 'business-hint', `When you sign in, Scope asks for the 6-digit code from your authenticator app.${since ? ` Turned on ${since}.` : ''}`);
      const lost = make('p', 'business-hint', 'Getting a new phone? Turn this off on the old one first, then set it up again on the new one. Lost your phone? Ask the business owner to contact Scope support.');
      const off = button('btn btn-outline full two-step-off', 'Turn off two-step login', 'two-step-off');
      off.addEventListener('click', async () => {
        if (busy) return;
        const sure = window.Common && window.Common.askConfirm
          ? await window.Common.askConfirm('Anyone who learns your password could then sign in as you, without your phone.',
            { title: 'Turn off two-step login?', okLabel: 'Turn off', cancelLabel: 'Keep it on', danger: true, startOnCancel: true })
          : false;
        if (!sure) return;
        drawTurnOff();
      });
      draw(state, words, lost, off, actions(closeBtn()));
    }

    function drawTurnOff() {
      const words = make('p', 'business-hint', 'To turn it off, type the code your authenticator app shows for Scope now.');
      const input = codeBox('two-step-off-code');
      const err = errorLine('two-step-error');
      const ok = button('btn btn-danger flex1', 'Turn off', 'two-step-off-confirm');
      const keep = button('btn btn-secondary flex1', 'Keep it on', 'two-step-keep');
      keep.addEventListener('click', () => refresh());
      const go = async () => {
        if (busy) return;
        const problem = codeProblem(input.value);
        if (problem) { say(err, problem); input.focus(); return; }
        busy = true;
        ok.disabled = true;
        say(err, '');
        try {
          await turnOff(input.value, cl);
          toast('Two-step login is off. Signing in needs only your password now.');
          await refresh();
        } catch (e) {
          say(err, plainError(e));
          input.select();
          ok.disabled = false;
        } finally { busy = false; }
      };
      ok.addEventListener('click', go);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      draw(words, input, err, actions(keep, ok));
      input.focus();
    }

    async function refresh() {
      const wait = make('p', 'business-hint', 'Checking…');
      wait.id = 'two-step-checking';
      draw(wait);
      try {
        const s = await status(cl);
        if (!document.body.contains(panel)) return;
        if (s.on) drawOn(s); else drawOff(s);
      } catch (e) {
        if (!document.body.contains(panel)) return;
        const p = make('p', 'business-hint', navigator.onLine === false
          ? 'Two-step login needs signal to check or change. Try again when you have signal.'
          : `Could not check two-step login: ${plainError(e)}`);
        p.id = 'two-step-offline';
        draw(about(), p, actions(closeBtn()));
      }
    }
    await refresh();
    return panel;
  }

  // The part of Settings that opens it. Whether it is on is read from the
  // sign-in on the device, so Settings opens at once with no signal.
  function settingsSection(opts) {
    const o = opts || {};
    const node = make('div', 'two-step-settings');
    const head = make('h3', 'business-subhead', 'Two-step login');
    const hint = make('p', 'business-hint');
    hint.id = 'business-two-step-state';
    const open = button('btn btn-outline full', 'Set up two-step login', 'business-two-step-open');
    const drawn = (on) => {
      hint.textContent = on
        ? 'On. Scope asks for a code from your authenticator app each time you sign in.'
        : (o.owner
          // v247 (audit SEC-4): true since migration 086: the server gives
          // nothing to a sign-in that has not had its code.
          ? 'Off. Recommended for owners: signing in also asks for a code from your phone, so a stolen password is not enough.'
          : 'Off. Signing in can also ask for a code from your phone, so a stolen password is not enough.');
      open.textContent = on ? 'Change two-step login' : 'Set up two-step login';
    };
    drawn(false);
    knownOn().then(drawn).catch(() => {});
    open.addEventListener('click', () => { openSettings({ owner: o.owner, onClose: () => knownOn().then(drawn).catch(() => {}) }); });
    node.append(head, hint, open);
    return { node };
  }

  // ---------- the code at sign-in ----------
  // Drawn in place of the email and password, on the sign-in screen.
  function showSignInStep(opts) {
    const o = opts || {};
    const host = document.querySelector('#view-login .login-content') || document.getElementById('view-login');
    if (!host) return null;
    hideSignInStep();
    const loginCard = host.querySelector('.login-card:not(.two-step-signin)');
    if (loginCard) loginCard.classList.add('hidden');
    const card = make('div', 'login-card two-step-signin');
    card.id = 'two-step-signin';
    const title = make('h1', 'login-title', 'Two-step login');
    title.id = 'two-step-signin-title';
    title.tabIndex = -1;
    const sub = make('p', 'login-sub', `Open your authenticator app and type the 6-digit code it shows for Scope${o.email ? ` (${o.email})` : ''}.`);
    const input = codeBox('two-step-signin-code');
    const go = button('btn btn-primary full', 'Continue', 'two-step-signin-go');
    const err = errorLine('two-step-signin-error');
    err.classList.add('login-error');
    const other = button('link-btn login-forgot', 'Use a different account', 'two-step-signin-other');
    const help = make('p', 'login-hint', 'Lost your phone? Ask your business owner to contact Scope support.');
    card.append(title, sub, input, go, err, other, help);
    host.appendChild(card);
    if (navigator.onLine === false) say(err, 'No signal. Scope needs the internet to check the code. Try again when you have signal.');
    let busy = false;
    const submit = async () => {
      if (busy) return;
      const problem = codeProblem(input.value);
      if (problem) { say(err, problem); input.focus(); return; }
      busy = true;
      go.disabled = true;
      go.textContent = 'Checking…';
      say(err, '');
      try {
        await verifySignIn(input.value);
        go.textContent = 'Opening Scope…';
        if (typeof o.onVerified === 'function') o.onVerified();
      } catch (e) {
        say(err, plainError(e));
        go.disabled = false;
        go.textContent = 'Continue';
        input.select();
      } finally { busy = false; }
    };
    go.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    other.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      clearPending();
      try { if (typeof o.onOtherAccount === 'function') await o.onOtherAccount(); } finally { busy = false; }
      hideSignInStep();
    });
    input.focus();
    return card;
  }
  function hideSignInStep() {
    const step = document.getElementById('two-step-signin');
    if (step) step.remove();
    const loginCard = document.querySelector('#view-login .login-card.hidden:not(.two-step-signin)');
    if (loginCard) loginCard.classList.remove('hidden');
  }
  const signInStepShowing = () => !!document.getElementById('two-step-signin');

  window.TwoStep = {
    needsCode, serverWantsCode, needsCodeFor, levelsOf, knownOn, status, startSetup, confirmSetup, cancelSetup, turnOff, verifySignIn,
    codeProblem, cleanCode, plainError,
    markPending, isPending, clearPending,
    holdFor, recoveryStep, passwordWords,
    openSettings, settingsSection, showSignInStep, hideSignInStep, signInStepShowing,
    // The suite only: a stand-in Supabase client (null puts the real one back).
    _useClient(c) { testClient = c || null; },
  };
})();
