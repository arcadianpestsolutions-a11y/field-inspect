// ---------------------------------------------------------------------------
// tech-alert.js - telling a technician a job is theirs (v200).
//
// PURPOSE   When a job is assigned to someone other than the person doing it,
//           ask the notify-technician Edge Function to email them (and text
//           them, once texting is set up). The function finds their address
//           and phone itself; this only says which job.
// EXPOSES   window.TechAlert = { queue, flush, pending, sayResult }
// DEPENDS   supabaseClient (functions.invoke), Sync (pushJob, currentUser),
//           DB, Org (names), Common (toast).
// TESTS     tests/run-tests.js - "Job alerts" group.
//
// OFFLINE. The job is assigned on the phone straight away; the alert waits
// in a small queue on the phone and goes when there is signal, after the job
// itself has reached the server (the function reads the job from there). The
// server keeps a record of every alert sent, so asking twice sends once.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const KEY = 'scope.techalert.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  const GIVE_UP_MS = 24 * 60 * 60 * 1000;
  const lower = (s) => String(s == null ? '' : s).trim().toLowerCase();
  const toast = (m) => (window.Common ? window.Common.toast(m) : null);
  const nameOf = (email) => (window.Org && window.Org.nameFor ? window.Org.nameFor(email) : email);

  function load() { try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function save(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { /* tried again next time */ } }

  function me() {
    const u = window.Sync && window.Sync.currentUser ? window.Sync.currentUser() : null;
    return lower(u && u.email);
  }

  // The app's own address, for the link in the message.
  function appUrl() {
    try { return location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, ''); } catch (e) { return ''; }
  }

  // What to say once the server answers. Plain words, never a code.
  function sayResult(name, res) {
    const r = res || {};
    if (r.sent) {
      const how = r.channels.includes('email') && r.channels.includes('sms') ? 'an email and a text'
        : (r.channels.includes('sms') ? 'a text' : 'an email');
      return `${name} has been sent ${how} about the job.`;
    }
    if (r.reason === 'not-on-team') return `${name} is not on your team in Scope, so they were not sent anything.`;
    if ((r.skipped || []).includes('email-not-set-up')) return `${name} was not told: email sending is not set up yet.`;
    if ((r.skipped || []).includes('email-not-on-test-list')) return `${name} was not told: test mode is on and they are not on the test list.`;
    // v246 (audit PROD-1, SEC-8): the business's own email, and the day's limit.
    if ((r.skipped || []).includes('email-no-business-email')) return `${name} was not told: your business has no email address. The owner adds one in Settings > Business details.`;
    if ((r.skipped || []).includes('email-send-limit')) return `${name} was not told: today's limit of emails and texts has been reached.`;
    return '';
  }

  // Assigned to `email`: tell them, unless it is you.
  // opts.from (v213 review): who had the job just before. A job given to
  // Ben and straight back to Ana (a drag there and back in the diary) is
  // not news for Ana: Ben's alert, if it has not gone yet, is dropped and
  // nobody is told anything.
  const demoFrom = new Map();
  function queue(jobId, email, opts) {
    const who = lower(email);
    if (!jobId || !who) return;
    const from = lower(opts && opts.from);
    if (window.IS_DEMO) {
      const back = demoFrom.get(jobId);
      if (back !== undefined && back === who) { demoFrom.delete(jobId); return; }
      demoFrom.set(jobId, from);
      // v218 (30-user test, B33): only someone on the team (or an approved
      // subcontractor) would be told. Live, notify-technician refuses
      // anyone else, so the demo no longer promises an email to them.
      if (who !== 'sam@samplepest.example') {
        const known = typeof window.onTeamOrSub === 'function' ? window.onTeamOrSub(who) : true;
        toast(known
          ? `Demo: ${nameOf(who)} would now get an email (and a text, once texting is set up) about this job.`
          : `Demo: ${who} is not on your team in Scope, so nobody would be told about this job.`);
      }
      return;
    }
    const waiting = load().find((x) => x.jobId === jobId);
    if (waiting && waiting.from !== undefined && waiting.from === who) {
      save(load().filter((x) => x.jobId !== jobId));
      return;
    }
    if (who === me()) return;
    const list = load().filter((x) => x.jobId !== jobId);
    // Who had it before this queue's chain began: Ana -> Ben -> Cal and back
    // to Ana is still nothing new for Ana.
    list.push({ jobId, email: who, from: waiting && waiting.from !== undefined ? waiting.from : from, at: Date.now(), tries: 0 });
    save(list);
    flush({ soon: true });
  }

  let busy = false;
  let timer = null;
  async function flush(opts) {
    clearTimeout(timer);
    if (opts && opts.soon) { timer = setTimeout(() => flush(), 1500); return; }
    if (busy) return;
    const c = window.supabaseClient;
    if (!c || navigator.onLine === false) return;
    busy = true;
    try {
      const list = load();
      const keep = [];
      for (const item of list) {
        if (Date.now() - item.at > GIVE_UP_MS) continue;
        const job = window.DB ? await window.DB.getJob(item.jobId).catch(() => null) : null;
        // Reassigned again since, or deleted: the newer queue entry (if any) speaks.
        if (!job || lower(job.assignedTo) !== item.email) continue;
        try {
          // The function reads the job from the server, so it has to be there.
          if (window.Sync && window.Sync.pushJob) await window.Sync.pushJob(job);
          const { data, error } = await c.functions.invoke('notify-technician', { body: { jobId: item.jobId, expected: item.email, appUrl: appUrl() } });
          if (error) throw error;
          if (data && data.reason === 'mismatch') { item.tries += 1; if (item.tries < 20) keep.push(item); continue; }
          const said = sayResult(data && data.name ? data.name : nameOf(item.email), data);
          if (said) toast(said);
        } catch (e) {
          item.tries += 1;
          if (item.tries < 20) keep.push(item);
          if (window.ErrorLog && item.tries === 1) window.ErrorLog.note(e, 'tech alert: send');
        }
      }
      // An alert queued while this pass was sending (v211, button-mash M14):
      // the list is read again, and only what this pass sent, dropped or is
      // trying again is changed. Writing back the list read at the start
      // lost the second of two jobs assigned a second apart, without a word.
      const same = (a, b) => a.jobId === b.jobId && a.email === b.email && a.at === b.at;
      const queuedSince = load().filter((x) => !list.some((y) => same(x, y)));
      // A newer entry for the same job speaks for it (see queue).
      save(keep.filter((k) => !queuedSince.some((n) => n.jobId === k.jobId)).concat(queuedSince));
      clearTimeout(timer);
      if (queuedSince.length) timer = setTimeout(() => flush(), 1500);
      else if (keep.length) timer = setTimeout(() => flush(), 60000);
    } finally {
      busy = false;
    }
  }

  window.addEventListener('online', () => flush());
  // A queue left from last time, on opening the app.
  if (!window.IS_TEST) setTimeout(() => { if (load().length) flush(); }, 8000);

  window.TechAlert = { queue, flush, pending: load, sayResult };
})();
