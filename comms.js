// Automated client messages — the app's side of the send-client-message Edge
// Function.
//
// This module deliberately does very little. It does NOT decide whether a
// client may be emailed, it does not hold the recipient address, and it never
// sends one anywhere. It passes a job id to the server and turns whatever
// comes back into a sentence a technician can act on.
//
// That split is the point. Everything that could email the wrong person, or
// email someone who asked not to be, is decided in one place on the server
// where a stale cached build cannot reach it. See the header of
// supabase/functions/send-client-message/index.ts for why.
(() => {
  'use strict';

  // ---------- What the technician reads ----------
  // Above the configuration guards below, same as SyncMessages and
  // AIMessages: these are pure text, they depend on nothing, and the suite
  // has to assert on the exact wording with no Supabase session.

  // A refusal is not an error. The server checked, decided this message
  // should not go, and said why. Each of these tells the technician what
  // happened and what, if anything, to do about it.
  const REFUSALS = {
    // v246 (audit PROD-1): test mode is the business's own, in Settings.
    // It used to name two server settings nobody in a business can change.
    // v246 review (R1-5): Scope's own server-wide test mode still holds a
    // business whose own is off, so both are named.
    'not-on-test-list':
      'Not sent: test mode is on, and this client is not on the test list. The job is saved. '
      + 'To reach them now, phone them. The owner turns test mode off in Settings > Business details; '
      + 'if it is off there, Scope support has it on.',
    // v246 (audit PROD-1): every email goes out as the business, with its
    // own email to reply to.
    'no-business-email':
      'Not sent. Your business has no email address for clients to reply to. The job is saved. '
      + 'To reach them now, phone them. The owner can add one in Settings > Business details.',
    'business-unread':
      'Not sent. Scope could not read your business details just now. The job is saved. Try again shortly, or phone them.',
    // v246 (audit SEC-8): the daily sending limits.
    'send-limit-user':
      'Not sent. You have sent the most emails and texts one person can send in a day (200). '
      + 'The job is saved. Try again tomorrow, or phone them.',
    'send-limit-business':
      'Not sent. Your business has sent the most emails and texts Scope sends for one business in a day (600). '
      + 'The job is saved. Try again tomorrow, or phone them.',
    'send-limit-unchecked':
      'Not sent. Scope could not check its sending limit just now. The job is saved. Try again shortly, or phone them.',
    'opted-out':
      'Not sent. This client has asked not to receive automated email. '
      + 'You can still phone them, or send a report yourself from the report screen.',
    'follow-up-stopped':
      'Not sent. This customer has been offboarded, so they are not reminded that they are due. '
      + 'To chase them, phone them, or bring them back from their client record.',
    'no-email-on-file':
      'Not sent. There is no email address on this job. Add one in the job '
      + 'details and it will send next time you save.',
    'email-not-valid':
      'Not sent. The email address on this job does not look like an email '
      + 'address. Check it in the job details.',
    'already-sent':
      'Already sent for this time, so nothing was sent again. Changing the '
      + 'appointment time sends a fresh confirmation.',
    // The day-before reminder goes out as a text message, so what has to be
    // on file is a mobile. These three are separated on purpose: one is
    // missing, one is a typo, and one is a number that will never receive a
    // text no matter how many times it is tried.
    'no-phone-on-file':
      'Not sent. There is no mobile number on this job. Add one in the job '
      + 'details and the reminder will go out the day before.',
    'phone-not-valid':
      'Not sent. The number on this job does not look like an Australian '
      + 'mobile. Check it in the job details.',
    'landline-not-mobile':
      'Not sent. That is a landline, and a landline cannot receive a text. '
      + 'Add a mobile in the job details, or phone them the day before.',
    'nothing-to-send-about':
      'Not sent. This job has no appointment time yet, so there is nothing to '
      + 'confirm. Schedule it first.',
    'job-not-found':
      'Not sent. This job has not reached the cloud yet. It will send once '
      + 'the job syncs.',
  };

  function refusalText(reason) {
    return REFUSALS[reason]
      || 'Not sent. The server declined to send this message and did not say why.';
  }

  // supabase-js flattens every non-2xx into the same sentence and keeps the
  // real body on error.context. Without unwrapping it, a missing deployment
  // and a bad address read identically.
  async function edgeErrorMessage(error) {
    try {
      if (error && error.context && typeof error.context.json === 'function') {
        const source = typeof error.context.clone === 'function'
          ? error.context.clone() : error.context;
        const body = await source.json();
        if (body && body.error) return String(body.error);
      }
    } catch (e) { /* not JSON — fall through */ }
    return String((error && error.message) || error || '');
  }

  function failureText(detail) {
    const text = String(detail || '');
    if (/not\s*found|404/i.test(text)) {
      // v246 (audit PROD-15): no server part named; the problem log has it.
      return 'Automated email is not switched on yet on Scope\'s server. '
        + 'Nothing was lost — the job is saved. Tell Scope support in Help > Report a problem.';
    }
    if (/not authenticated|401|jwt/i.test(text)) {
      return 'The job is saved. Your login has expired, so the confirmation '
        + 'email did not go out. Log out and back in, then reschedule or save '
        + 'the job again to send it.';
    }
    if (/failed to fetch|network/i.test(text)) {
      return 'No connection, so no email went out. The job is saved on this '
        + 'device and you can send the confirmation later from the job.';
    }
    return `Could not send the confirmation: ${text}. The job itself is saved.`;
  }

  window.CommsMessages = { refusalText, failureText, REFUSALS };

  // ---------- Reminder emails, 9 and 11 months (v220) ----------
  // Tal, 9 Dec 2026: "general pests and termite inspections should be
  // automatically sent client reminder emails 9 months after service and
  // then again at 11 months after service if not rebooked."
  //
  // The app's part is small on purpose. The owner's switch and a preview in
  // Settings, and the once-a-day nudge that asks the server to send. WHO gets
  // an email, and whether one may go at all, is decided by send-client-message
  // (its reminder sweep): the switch, the 9 and 11 month windows, general pest
  // and termite inspections only, not rebooked, not opted out, never past due,
  // claimed before sending, once a day per business. A stale build cannot
  // send anything the server would not.
  //
  // Above the test/demo guard below so the suite can draw the section and
  // drive the daily nudge with a stand-in for CommsService. It looks for
  // window.CommsService when it is used, never before.
  const REMINDER_WORDS = {
    head: 'Reminder emails',
    about: 'Scope emails the client 9 months after a general pest service or a termite inspection, and again at 11 months '
      + 'if they haven\'t rebooked. They go once a day while the owner has Scope open. Nobody past their due date is '
      + 'emailed (they show in Follow-ups to phone), nor anyone with no email or who asked not to be emailed. '
      + 'General pest services signed before this update have no yearly due date, so they are not counted or emailed.',
    toggle: 'Email clients 9 and 11 months after a general pest service or termite inspection, unless they\'ve rebooked',
    needsServer: 'Needs a Scope server update first. Ask whoever looks after Scope\'s server.',
    check: 'Check who would get one',
    checking: 'Checking…',
    noCloud: 'Needs Scope\'s cloud. Sign in first.',
    failed: 'Could not check who would get one just now. Try again in a minute.',
    saveToTurnOn: 'Tap or click Save to turn them on.',
  };

  // v220 review: the reminder emails' sweep goes by a name only the v220
  // send-client-message knows (it runs its due_reminder sweep). An older
  // function answers "Unknown kind" and sends nothing, so a failed or rolled
  // back deploy can never turn the daily send into its old sweep, which had
  // no switch and no end date.
  const REMINDER_SWEEP = 'reminder_emails';

  const countOf = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Math.floor(Number(x)) : 0);
  // "3 would get one now. 2 have no email or opted out. 1 already rebooked."
  function remindersCountText(counts) {
    const c = counts || {};
    const m = countOf(c.noEmailOrOptedOut);
    let text = `${countOf(c.wouldSend)} would get one now. ${m} ${m === 1 ? 'has' : 'have'} no email or opted out. `
      + `${countOf(c.rebooked)} already rebooked.`;
    const t = countOf(c.notOnTestList);
    if (t) text += ` ${t} not on the test list (test mode is on).`;
    return text;
  }

  const confirmText = (n) => `${n} client${n === 1 ? '' : 's'} would get a reminder email now, and more each day as `
    + 'others reach 9 or 11 months since their visit. Emails go once a day while you have Scope open.';

  const askYes = (msg, opts) => (window.Common && window.Common.askConfirm
    ? window.Common.askConfirm(msg, opts)
    : Promise.resolve(window.confirm(msg)));

  // Settings > Reminder emails. The owner's alone (app.js decides who sees
  // it). Returns { node, value } like the Square part: value() is whether
  // the switch is on, saved with the rest of Settings.
  function remindersSettingsSection(current) {
    const cur = current || {};
    const supported = !!cur.remindersSupported;
    const node = document.createElement('div');
    node.id = 'business-reminders';
    const head = document.createElement('h3');
    head.className = 'business-subhead';
    head.textContent = REMINDER_WORDS.head;
    const about = document.createElement('p');
    about.className = 'business-hint';
    about.textContent = REMINDER_WORDS.about;
    const toggleWrap = document.createElement('label');
    toggleWrap.className = 'business-toggle';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.id = 'business-remindersOn';
    toggle.checked = supported && cur.remindersOn === true;
    toggle.disabled = !supported;
    toggleWrap.append(toggle, document.createTextNode(` ${REMINDER_WORDS.toggle}`));
    const state = document.createElement('p');
    state.className = 'business-hint';
    state.id = 'business-reminders-state';
    state.textContent = supported ? '' : REMINDER_WORDS.needsServer;
    const checkBtn = document.createElement('button');
    checkBtn.type = 'button';
    checkBtn.className = 'btn btn-outline full';
    checkBtn.id = 'business-reminders-check';
    checkBtn.textContent = REMINDER_WORDS.check;
    checkBtn.disabled = !supported;
    const count = document.createElement('p');
    count.className = 'business-hint';
    count.id = 'business-reminders-count';
    count.setAttribute('aria-live', 'polite');

    let busy = false;
    // The dry run for this business: nothing is sent. Resolves the counts,
    // or null when it could not be asked (and says so on screen).
    async function check() {
      const svc = window.CommsService;
      if (!svc || typeof svc.previewSweep !== 'function') { count.textContent = REMINDER_WORDS.noCloud; return null; }
      checkBtn.disabled = true;
      count.textContent = REMINDER_WORDS.checking;
      try {
        const r = await svc.previewSweep(REMINDER_SWEEP);
        // v220 review: an older send-client-message does not know this
        // sweep (it says "Unknown kind") and never gives counts. Its own
        // reminder run had no switch and no end date, so the switch must not
        // be turned on against it.
        if (r && !r.ok && /unknown kind/i.test(String(r.message || ''))) { count.textContent = REMINDER_WORDS.needsServer; return null; }
        if (!r || !r.ok) { count.textContent = REMINDER_WORDS.failed; return null; }
        // v246: the business has no email of its own (or was not read): said.
        if (r.skipped === 'no-business-email' || r.skipped === 'business-unread') { count.textContent = refusalText(r.skipped); return null; }
        const counts = r.counts && typeof r.counts === 'object' ? r.counts : null;
        if (!counts) { count.textContent = REMINDER_WORDS.needsServer; return null; }
        count.textContent = remindersCountText(counts);
        return counts;
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'reminder emails: check who would get one');
        count.textContent = REMINDER_WORDS.failed;
        return null;
      } finally {
        checkBtn.disabled = !supported;
      }
    }
    checkBtn.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      try { await check(); } finally { busy = false; }
    });
    // Turning it on asks first, naming how many would get one now. Off is
    // never asked about.
    toggle.addEventListener('change', async () => {
      if (!toggle.checked) { state.textContent = ''; return; }
      if (cur.remindersOn === true) { state.textContent = ''; return; }
      toggle.checked = false;
      if (busy) return;
      busy = true;
      try {
        const counts = await check();
        if (!counts) return;
        const n = countOf(counts.wouldSend);
        const yes = await askYes(confirmText(n), { title: 'Turn on reminder emails?', okLabel: 'Turn on', cancelLabel: 'Not now' });
        toggle.checked = !!yes;
        state.textContent = yes ? REMINDER_WORDS.saveToTurnOn : '';
      } finally { busy = false; }
    });

    node.append(head, about, toggleWrap, state, checkBtn, count);
    return { node, value: () => supported && toggle.checked };
  }

  // The once-a-day send. app.js calls it when an owner has Scope open
  // (after the business details load, coming back online, and coming back
  // to the app). It only ASKS the server to run the reminder sweep; the
  // server checks the switch again and claims the day, so several devices
  // open at once still run it once. Quiet: a toast only when something
  // went out, and problems go to the error log, never a dialog.
  //
  // deps (the suite only): { demo, test, org, admin, sub, online, comms,
  // now, storage, toast }. Each defaults to the real thing.
  const REMINDER_DAY_KEY = 'scope.reminder-emails.day.v1';
  let dailyBusy = false;
  const localDay = (t) => {
    const d = new Date(t);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  async function runDaily(deps) {
    const d = deps || {};
    const has = (k) => Object.prototype.hasOwnProperty.call(d, k);
    if ((has('demo') ? d.demo : !!window.IS_DEMO) || (has('test') ? d.test : !!window.IS_TEST)) return { ran: false, why: 'demo' };
    const org = has('org') ? d.org : (window.Org && typeof window.Org.get === 'function' ? window.Org.get() : null);
    if (!org || !org.id || !org.remindersSupported || org.remindersOn !== true) return { ran: false, why: 'off' };
    const admin = has('admin') ? d.admin : !!(window.Sync && typeof window.Sync.isAdmin === 'function' && window.Sync.isAdmin());
    const sub = has('sub') ? d.sub : !!(window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub());
    if (!admin || sub) return { ran: false, why: 'not-owner' };
    const online = has('online') ? d.online : !(typeof navigator !== 'undefined' && navigator.onLine === false);
    if (!online) return { ran: false, why: 'offline' };
    const comms = has('comms') ? d.comms : window.CommsService;
    if (!comms || typeof comms.sendSweep !== 'function') return { ran: false, why: 'no-service' };
    const now = typeof d.now === 'number' ? d.now : Date.now();
    const store = has('storage') ? d.storage : window.localStorage;
    const key = `${REMINDER_DAY_KEY}:${org.id}`;
    const today = localDay(now);
    let last = '';
    try { last = (store && store.getItem(key)) || ''; } catch (e) { last = ''; }
    if (last === today) return { ran: false, why: 'already-today' };
    if (dailyBusy) return { ran: false, why: 'busy' };
    dailyBusy = true;
    // Marked before asking: a reload half-way through does not ask again
    // today. (The server would refuse a second run today anyway.)
    try { if (store) store.setItem(key, today); } catch (e) { /* the server still guards the day */ }
    const note = (msg, where) => { if (window.ErrorLog) window.ErrorLog.note(new Error(msg), where); };
    try {
      const r = await comms.sendSweep(REMINDER_SWEEP);
      if (!r || !r.ok) {
        note((r && r.message) || 'no answer from the server', 'reminder emails: daily send');
        return { ran: true, ok: false };
      }
      if (r.halted) note(r.halted, 'reminder emails: daily send stopped');
      const errors = (r.failed || []).filter((f) => f && f.error);
      if (errors.length) note(`${errors.length} reminder email${errors.length === 1 ? '' : 's'} did not go: ${String(errors[0].error).slice(0, 300)}`, 'reminder emails: daily send');
      const sent = countOf(r.sent);
      if (sent) {
        const say = has('toast') ? d.toast : (window.Common && window.Common.toast);
        if (typeof say === 'function') say(`${sent} reminder email${sent === 1 ? '' : 's'} sent`);
      }
      return { ran: true, ok: true, sent, skipped: r.skipped || null };
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'reminder emails: daily send');
      return { ran: true, ok: false };
    } finally {
      dailyBusy = false;
    }
  }

  window.ReminderEmails = {
    settingsSection: remindersSettingsSection, runDaily, countText: remindersCountText, WORDS: REMINDER_WORDS, DAY_KEY: REMINDER_DAY_KEY, SWEEP: REMINDER_SWEEP,
  };

  // ---------- Guards ----------

  if (window.IS_TEST || window.IS_DEMO) {
    console.warn('[comms] test/demo mode — no client email is sent.');
    return;
  }
  if (!window.supabaseClient) {
    console.warn('[comms] Supabase not configured — automated email disabled.');
    return;
  }

  const client = window.supabaseClient;

  // A server that says no does not throw: supabase-js hands the failure back as a
  // returned error. That is the usual way these calls fail, so it has to be
  // recorded here as well as in the catch blocks below.
  const noteServerError = (error) => {
    if (window.ErrorLog) window.ErrorLog.note(error, 'messages: the server refused');
  };

  // Returns { sent, message } and never throws. A failure to email a client
  // must never be able to fail the thing the technician was actually doing,
  // which is saving a job.
  async function send(kind, jobId) {
    if (!jobId) return { sent: false, message: refusalText('job-not-found') };
    try {
      // portalUrl: where this app's portal page is, so a booking confirmation
      // can carry the inspection agreement link. The server checks its shape.
      const portalUrl = location.href.replace(/[^/]*([?#].*)?$/, '') + 'portal.html';
      const { data, error } = await client.functions.invoke('send-client-message', {
        body: { kind, jobId, portalUrl },
      });
      if (error) { noteServerError(error); return { sent: false, message: failureText(await edgeErrorMessage(error)) }; }
      if (data && data.sent) return { sent: true, message: null };
      return { sent: false, message: refusalText(data && data.reason) };
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'messages: send one');
      return { sent: false, message: failureText(e && e.message) };
    }
  }

  // A sweep with dryRun left at its default reports who WOULD be emailed and
  // sends nothing. That is the only form exposed to the app on purpose: a
  // live sweep over every client is a deliberate server-side act, not a
  // button someone can lean on.
  async function previewSweep(kind) {
    try {
      const { data, error } = await client.functions.invoke('send-client-message', {
        body: { sweep: kind },
      });
      if (error) { noteServerError(error); return { ok: false, message: failureText(await edgeErrorMessage(error)) }; }
      return {
        ok: true,
        channel: (data && data.channel) || 'email',
        wouldSend: (data && data.wouldSend) || [],
        // The clients who get nothing, and why. With a one-way reminder this
        // is the half that needs a person, so it is not an afterthought in
        // the response — it is half the answer.
        needsAPhoneCall: (data && data.needsAPhoneCall) || [],
        checked: (data && data.checked) || 0,
        // v220: the reminder emails' preview counts ({ wouldSend,
        // noEmailOrOptedOut, rebooked, pastDue, notOnTestList }).
        counts: (data && data.counts) || null,
        // v246: why nothing could be counted for this business (no email of
        // its own, or not read).
        skipped: (data && data.skipped) || null,
      };
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'messages: preview reminders');
      return { ok: false, message: failureText(e && e.message) };
    }
  }

  // The live counterpart to previewSweep. This used to be deliberately absent
  // on the grounds that a sweep over every client should not be a button
  // anyone can lean on — which was right about the danger and wrong about the
  // remedy, because the alternative was calling the Edge Function by hand
  // with a JSON body, and nobody should have to do that to find out what
  // their business is about to say to its customers.
  //
  // The rule is kept a different way: the button that calls this only appears
  // after a preview has been read, and it names the exact number of messages
  // in a confirm. Deliberate, but possible.
  async function sendSweep(kind) {
    try {
      const { data, error } = await client.functions.invoke('send-client-message', {
        body: { sweep: kind, dryRun: false },
      });
      if (error) { noteServerError(error); return { ok: false, message: failureText(await edgeErrorMessage(error)) }; }
      const results = (data && data.results) || [];
      return {
        ok: true,
        sent: results.filter((r) => r.sent).length,
        failed: results.filter((r) => !r.sent),
        // Set when the server stopped part-way because it could not record a
        // message as sent (it would have been sent again tomorrow). Passed on
        // untouched: it is written for the person reading it.
        halted: (data && data.halted) || null,
        // v220: why a reminder-email run sent nothing ('switched-off',
        // 'already-ran-today'), when it did not run at all.
        skipped: (data && data.skipped) || null,
      };
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'messages: send reminders');
      return { ok: false, message: failureText(e && e.message) };
    }
  }

  window.CommsService = {
    sendBookingConfirmation: (jobId) => send('booking_confirmation', jobId),
    sendReportReady: (jobId) => send('report_ready', jobId),
    previewSweep,
    sendSweep,
  };
})();
