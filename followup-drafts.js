// ---------------------------------------------------------------------------
// followup-drafts.js - Follow-ups > Drafts (v231): a text and an email ready
// for each customer to chase today, written by Scope's AI, checked and sent
// by a person.
//
// WHY       Tal, 15 Dec 2026, step 2 of his list: "AI follow-up drafts". His
//           to-do item 1.3: "AI-written follow-up drafts each night (quiet
//           quotes, due inspections, unpaid invoices), a person approves
//           every one".
//
// WHAT      Follow-ups gets a "Drafts" tab: customers due or coming up for
//           their next visit, client reminders a service set that are due to
//           send, quotes with no answer (v230), invoices past their due date,
//           and review requests (only while the owner has them on). Each has
//           a text and an email (subject and words), both changeable, then
//           "Open in Messages", "Open in email", "Copy text" or "Skip".
//
// NOTHING IS SENT BY SCOPE. Opening one opens the person's own Messages or
//           email app with the words filled in; they press send there. There
//           is no "send all". Clients who asked for no messages (on any of
//           their jobs, or their number on the server's STOP list), were
//           offboarded, or whose follow-ups were stopped never get a draft,
//           and that is checked again the moment one is opened.
//
// WHEN      Once a day: the first time this person opens Follow-ups that day
//           (and "Write fresh drafts"), one batch goes to Scope's AI (the
//           followup-drafts Edge Function), and the drafts are kept on this
//           device for the day. With no signal, signed out, or if the AI
//           fails or is slow, Scope's standard wording is used instead, and
//           the AI is tried again on the next open with signal (after a
//           failure: on an open at least 5 minutes later, up to 3 tries a
//           day). Up to 25 customers go in a batch; any more use the
//           standard wording.
//           A true nightly run needs the pg_cron extension switched on (see
//           the function's header).
//
// PRIVACY   What leaves the phone is only { tone, items }, each item made of
//           a kind, a visit kind from a fixed list, overdue or coming up, and
//           whole numbers (supabase/functions/_shared/followup-drafts.js,
//           cleanItem). No names, addresses, phone numbers, emails, amounts
//           or record numbers. The AI's words come back with placeholders
//           that are filled in here, as plain text.
//
// RECORDED  Opening one is kept where the follow-up lists look:
//             - a due visit or a service reminder: on the job's follow-up
//               record, as a message opened (followUp.ownMessages, kind
//               'followup') and as a try in its chase log; a service
//               reminder is also marked sent when the person says it went
//               ("Did it go?", as its own card asks; v231 review R2-1);
//             - a review request: as asked (kind 'review', quick-texts.js);
//             - a quote: as a chase (Quotes.withChase, v230);
//             - an invoice: on its job (kind 'followup', topic 'invoice').
//           A customer chased in the last 7 days is not drafted again.
//           What was opened or skipped today is listed under "Done today".
//
// SETTINGS  Settings > Follow-up drafts (the owner): on or off (on unless
//           switched off), Friendly or Professional, and a sign-off line.
//           Kept on this device, for this business.
//
// EXPOSES   window.FollowUpDrafts = { settings, saveSettings, mayDraft,
//           collect, requestFor, ensureToday, pending, renderTab, openDraft,
//           skip, bringBack, focusOf, settingsSection, readDay, shared,
//           clearDevice, CHASE_DAYS }
// DEPENDS   FollowUps, ServiceReminders, QuickTexts, ReviewRequests, Quotes,
//           QuotesUI, Invoicing, Clients, Services, Org, Parts, Sync, DB,
//           Common; the shared rules by import().
// TESTS     tests/run-tests.js "(v231 drafts ...)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.FollowUpDrafts) return;

  const DAY = 86400000;
  const CHASE_DAYS = 7;
  // The function asks the AI in parts side by side, each allowed 40 seconds
  // (supabase/functions/followup-drafts/index.ts): this waits a little more.
  const TIMEOUT_MS = 60000;
  // A try that failed (slow, an error, nothing usable) is tried again on an
  // open at least RETRY_MS later, up to MAX_TRIES a day: never every open,
  // as each try counts against the AI allowance (v231 review R1-1).
  const RETRY_MS = 5 * 60000;
  const MAX_TRIES = 3;
  const SUFFIX = window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : '');
  const SETTINGS_KEY = 'scope.followupDrafts.settings.v1' + SUFFIX;
  const DAY_KEY = 'scope.followupDrafts.day.v1' + SUFFIX;

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const lower = (s) => String(s || '').trim().toLowerCase();
  const fu = (job) => (job && job.followUp && typeof job.followUp === 'object' ? job.followUp : {});
  const tail = (p) => String(p || '').replace(/\D/g, '').slice(-9);
  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  const isSub = () => !!(window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub());
  const onPc = () => !!(window.matchMedia && window.matchMedia('(min-width: 900px) and (pointer: fine)').matches);
  const org = () => (window.Org && typeof window.Org.get === 'function' ? window.Org.get() : {});
  const SR = () => window.ServiceReminders || null;
  const money = (cents) => (window.Invoicing && window.Invoicing.formatMoney ? window.Invoicing.formatMoney(cents) : `$${(cents / 100).toFixed(2)}`);
  const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  const fmtShort = (ts) => new Date(ts).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  function timeLabel(ts) {
    if (window.Today && window.Today.timeLabel) return window.Today.timeLabel(ts);
    const d = new Date(ts);
    const h = d.getHours();
    const m = d.getMinutes();
    return `${h % 12 === 0 ? 12 : h % 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
  }
  const calDays = (a, b) => (window.Common && window.Common.calendarDays ? window.Common.calendarDays(a, b) : Math.floor((b - a) / DAY));
  const plural = (k, one, many) => `${k} ${k === 1 ? one : (many || one + 's')}`;
  function isoDay(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function localMsOf(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null;
  }
  function myEmail() {
    try {
      const u = window.Sync && typeof window.Sync.currentUser === 'function' ? window.Sync.currentUser() : null;
      return u && u.email ? lower(u.email) : '';
    } catch (e) { return ''; }
  }
  function myFirstName() {
    const O = window.Org;
    let name = O && O.me ? String((O.me() || {}).displayName || '') : '';
    if (!name && O && O.nameFor) {
      const email = myEmail();
      const n = email ? O.nameFor(email) : '';
      if (n && !n.includes('@')) name = n;
    }
    return name.trim().split(/\s+/)[0] || '';
  }
  // "Sam" for whoever opened it ("you" when it was this person).
  function whoLabel(by) {
    if (!by || by === myEmail()) return 'you';
    const n = window.Org && window.Org.nameFor ? window.Org.nameFor(by) : by;
    return String(n || by).split(/\s+/)[0];
  }
  const bizName = () => (window.Org && window.Org.businessName ? window.Org.businessName() : '') || '';

  // ---------- The shared rules (one file with the Edge Function) ----------
  let loading = null;
  function shared() {
    if (!loading) {
      loading = import('./supabase/functions/_shared/followup-drafts.js')
        .catch((e) => { loading = null; throw e; });
    }
    return loading;
  }

  // ---------- Settings, on this device for this business ----------
  // On unless switched off: nothing is ever sent, and the AI sees no client
  // details. The suite starts with it off so no other test meets the tab.
  const DEFAULTS = { on: !window.IS_TEST, tone: 'friendly', signOff: '' };
  const orgId = () => String(org().id || '');
  function settings() {
    try {
      const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
      if (v && typeof v === 'object' && String(v.org || '') === orgId()) {
        return {
          on: typeof v.on === 'boolean' ? v.on : DEFAULTS.on,
          tone: v.tone === 'professional' ? 'professional' : 'friendly',
          signOff: String(v.signOff || '').slice(0, 120),
        };
      }
    } catch (e) { /* the defaults */ }
    return { ...DEFAULTS };
  }
  function saveSettings(next) {
    const before = settings();
    const v = { ...before, ...(next || {}) };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ org: orgId(), on: v.on === true, tone: v.tone === 'professional' ? 'professional' : 'friendly', signOff: String(v.signOff || '').trim().slice(0, 120) }));
    } catch (e) { /* not fatal */ }
    // A new tone: today's drafts are written again on the next open.
    if (before.tone !== settings().tone) {
      const day = readDay();
      if (day) writeDay({ ...day, stale: true });
    }
    document.dispatchEvent(new Event('scope-followup-drafts'));
    return settings();
  }

  // Who gets drafts: the business's own people, with Follow-ups switched on
  // for the business and drafts on.
  function mayDraft() {
    if (isSub()) return false;
    if (window.Parts && typeof window.Parts.isOn === 'function' && !window.Parts.isOn('followups')) return false;
    return settings().on;
  }

  // ---------- Today's drafts, kept on this device ----------
  function readDay(now) {
    try {
      const v = JSON.parse(localStorage.getItem(DAY_KEY) || 'null');
      if (!v || typeof v !== 'object') return null;
      if (String(v.org || '') !== orgId() || String(v.user || '') !== myEmail()) return null;
      if (v.day !== isoDay(num(now) || Date.now())) return null;
      return v;
    } catch (e) { return null; }
  }
  function writeDay(v) {
    try { localStorage.setItem(DAY_KEY, JSON.stringify(v)); return true; } catch (e) { return false; }
  }
  function blankDay(now) {
    return { v: 1, org: orgId(), user: myEmail(), day: isoDay(now), at: 0, source: '', note: '', aiTried: false, drafts: {}, done: {} };
  }

  // ---------- Who is due a follow-up ----------
  // The server's STOP list, read once in a while (never in the suite or the
  // demo, where tests hand one in).
  let stopCache = { at: 0, tails: new Set() };
  async function stopTails(now) {
    if (typeof api.stopList === 'function') return new Set(await api.stopList());
    if (window.IS_TEST || window.IS_DEMO || !window.supabaseClient || typeof window.supabaseClient.from !== 'function') return new Set();
    const t = num(now) || Date.now();
    if (t - stopCache.at < 5 * 60000) return stopCache.tails;
    try {
      const { data, error } = await window.supabaseClient.from('comms_opt_outs').select('phone_e164');
      if (error) return stopCache.tails;
      stopCache = { at: t, tails: new Set((data || []).map((r) => tail(r.phone_e164)).filter((x) => x.length === 9)) };
    } catch (e) { /* keep the last list */ }
    return stopCache.tails;
  }

  function topicOf(job, serviceId) {
    const S = window.Services;
    const svc = S && serviceId && S.get ? S.get(serviceId) : (S && S.forJob ? S.forJob(job) : null);
    const name = `${serviceId || ''} ${(svc && svc.name) || job.serviceName || ''}`;
    if (/retic/i.test(name)) return 'reticulation refill';
    const doc = (svc && svc.documentType) || job.preferredDocumentType || '';
    if (doc === 'termite_monitoring') return 'termite monitoring check';
    if (doc === 'termite_certificate') return 'termite system check';
    if (doc === 'timber_pest_inspection') return 'termite inspection';
    if (job.jobType === 'pest_treatment') return 'pest treatment';
    if (job.jobType === 'termite' || !job.jobType) return 'termite inspection';
    return 'service';
  }
  // The service as the words say it: short and in lower case ("termite
  // inspection"), without a long name's tail ("Commercial rodent stations -
  // set up / refill" reads "commercial rodent stations"; v231 review R2-6).
  function serviceWords(job, serviceName) {
    const S = window.Services;
    const named = serviceName || (S && S.labelFor ? S.labelFor(job) : '') || (job.jobType === 'pest_treatment' ? 'Pest treatment' : 'Termite inspection');
    const short = String(named).split(/\s+[-\u2013\u2014:]\s+|\s*[(/+]\s*/)[0].trim() || String(named);
    return short.toLowerCase();
  }
  const firstNameOf = (job, client) => {
    const S = SR();
    const g = S && S.greeting ? S.greeting(job || {}, client) : '';
    return /^Hi (?!there$)/.test(g) ? g.slice(3) : '';
  };
  const labelOf = (client, fallback) => (client && window.Clients && window.Clients.labelFor ? window.Clients.labelFor(client) : '') || fallback || 'Customer';
  const monthsSince = (ts, now) => (num(ts) ? Math.max(0, Math.min(600, Math.round((now - ts) / (30.44 * DAY)))) : null);

  // Chased lately: a message opened (or a call logged) in the last 7 days.
  function chasedLately(job, topic, ref, now) {
    const since = now - CHASE_DAYS * DAY;
    const own = Array.isArray(fu(job).ownMessages) ? fu(job).ownMessages : [];
    if (own.some((e) => e && e.kind === 'followup' && e.topic === topic && (!ref || e.ref === ref) && num(e.at) >= since)) return true;
    if (topic === 'due' || topic === 'service') {
      const log = Array.isArray(fu(job).log) ? fu(job).log : [];
      const last = log[log.length - 1];
      if (last && num(last.at) >= since) return true;
    }
    return false;
  }

  // Every follow-up a draft can be written for, most pressing first:
  // invoices, quotes, due visits, service reminders, review requests.
  // Each entry: { key, kind, name, why, address, who, fact, values, job,
  // client, quote, invoice }. `fact` is what the AI may be told.
  async function collect(now) {
    const t = num(now) || Date.now();
    if (!window.DB || isSub()) return [];
    const [jobs, clients] = await Promise.all([window.DB.getJobs().catch(() => []), window.DB.getClients().catch(() => [])]);
    const byClient = new Map((clients || []).map((c) => [c.id, c]));
    const stops = await stopTails(t);
    const S = SR();
    const o = org();
    const base = { business: bizName(), sender: myFirstName() || bizName(), phone: String(o.phone || '').trim() };
    const blocked = (job, client, phone) => {
      if (client && client.archivedAt) return true;
      if (job && fu(job).stoppedAt) return true;
      const probe = job || { id: '__draft', clientId: client ? client.id : null, clientPhone: phone };
      if (S && S.optedOut && S.optedOut(probe, jobs, client)) return true;
      const tl = tail((client && client.phone) || phone || (job && job.clientPhone));
      return tl.length === 9 && stops.has(tl);
    };
    const contact = (job, client, phone, email) => {
      if (S && S.contact) {
        const c = S.contact({ ...(job || {}), clientPhone: (job && job.clientPhone) || phone || '', clientEmail: (job && job.clientEmail) || email || '' }, client);
        // A quote or invoice's own address is the one it went to.
        if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) c.email = String(email).trim();
        return c;
      }
      return { phone: phone || '', mobile: '', email: email || '' };
    };
    const invoices = [];
    const quotes = [];
    const visits = [];
    const services = [];
    const reviews = [];

    // Invoices past their due date, sent and not paid: the ones this person sees.
    const I = window.Invoicing;
    if (I && window.DB.getAllInvoices) {
      const all = await window.DB.getAllInvoices().catch(() => []);
      const mine = I.visibleInvoices ? I.visibleInvoices(all, jobs) : all;
      const today = new Date(t); today.setHours(0, 0, 0, 0);
      for (const inv of mine) {
        if (!inv || I.isPaid(inv) || String(inv.xeroStatus || '').toUpperCase() === 'VOIDED') continue;
        const sent = inv.status === 'sent' || !!inv.emailedAt || !!inv.xeroInvoiceId;
        const due = localMsOf(inv.dueDate);
        if (!sent || due === null || due >= today.getTime()) continue;
        const job = inv.jobId ? jobs.find((j) => j.id === inv.jobId) || null : null;
        const client = job && job.clientId ? byClient.get(job.clientId) || null : null;
        if (blocked(job, client, job && job.clientPhone)) continue;
        if (job && chasedLately(job, 'invoice', inv.id, t)) continue;
        const who = contact(job, client, job && job.clientPhone, inv.clientEmail);
        if (!who.mobile && !who.email) continue;
        const total = I.computeTotals(inv).totalCents;
        const days = Math.max(1, calDays(due, t));
        const link = /^https:\/\/\S+$/.test(String(inv.squarePublicUrl || '')) && !/^(CANCELED|FAILED|REFUNDED|PAID)$/i.test(String(inv.squareStatus || '')) ? inv.squarePublicUrl : '';
        invoices.push({
          key: `invoice:${inv.id}`, kind: 'invoice', job, client, invoice: inv, who,
          name: labelOf(client, inv.clientName || (job && job.name)),
          why: `Invoice ${inv.number || ''} · ${money(total)} · ${plural(days, 'day')} overdue`.replace('Invoice  ·', 'Invoice ·'),
          address: inv.propertyAddress || (job && job.address) || '',
          fact: { kind: 'invoice', days_overdue: days, has_link: !!link },
          values: { ...base, first_name: firstNameOf({ name: inv.clientName || (job && job.name) }, client), address: inv.propertyAddress || (job && job.address) || '', invoice_number: inv.number || '', amount: money(total), due_date: fmtDay(due), link },
          sort: -days,
        });
      }
    }

    // Quotes with no answer (v230): only the ones this person may chase.
    const QUI = window.QuotesUI;
    const Q = window.Quotes;
    if (QUI && QUI.followUpItems && Q) {
      const got = await QUI.followUpItems(t).catch(() => ({ quiet: [] }));
      for (const item of got.quiet || []) {
        const q = item.quote;
        const client = q.clientId ? byClient.get(q.clientId) || null : null;
        if (blocked(null, client, q.clientPhone)) continue;
        const who = contact(null, client, q.clientPhone, q.clientEmail);
        if (!who.mobile && !who.email) continue;
        const c = Q.lastSent ? Q.lastSent(q) : null;
        const totalCents = Q.totals ? Q.totals(c && !(Q.changedSinceSent && Q.changedSinceSent(q)) ? { ...c, lineItems: c.lineItems || [] } : q).totalCents : 0;
        const link = Q.linkFor ? Q.linkFor(q) : '';
        quotes.push({
          key: `quote:${q.id}`, kind: 'quote', quote: q, client, who,
          name: labelOf(client, q.clientName || q.number),
          why: `${q.number || 'Quote'} · ${money(totalCents)} · ${item.text}`,
          address: q.propertyAddress || '',
          fact: { kind: 'quote', state: item.expired ? 'ended' : 'no_answer', days_since_sent: c && num(c.at) ? Math.max(0, calDays(c.at, t)) : undefined, has_link: !!link },
          values: { ...base, first_name: firstNameOf({ name: q.clientName }, client), address: q.propertyAddress || '', quote_number: q.number || '', quote_total: money(totalCents), link },
          sort: item.at || 0,
        });
      }
    }

    // Due visits and service reminders (followups.js, service-reminders.js).
    const F = window.FollowUps;
    if (F && F.dueItems) {
      for (const it of F.dueItems(jobs, clients, t)) {
        if (it.kind !== 'due' && it.kind !== 'service') continue;
        // A service reminder is due to send once its date has come.
        if (it.kind === 'service' ? it.level !== 'overdue' : (it.level !== 'overdue' && it.level !== 'soon')) continue;
        if (it.kind === 'service' && it.optedOut) continue;
        const { job, client } = it;
        if (blocked(job, client, job.clientPhone)) continue;
        if (chasedLately(job, it.kind, '', t)) continue;
        const who = contact(job, client);
        if (!who.mobile && !who.email) continue;
        const svcId = it.kind === 'service' && it.reminder ? it.reminder.serviceId : '';
        const topic = topicOf(job, svcId);
        const overdue = it.level === 'overdue';
        const entry = {
          key: `${it.kind}:${job.id}`, kind: it.kind, job, client, who,
          name: labelOf(client, job.name || job.address),
          why: it.kind === 'service'
            ? `${it.serviceName} reminder · due ${fmtShort(it.dueAt)}`
            : `${it.what} · ${overdue ? (it.daysOverdue ? `${plural(it.daysOverdue, 'day')} overdue` : 'due today') : `due in ${plural(it.daysUntil, 'day')}`}`,
          address: job.address || '',
          fact: { kind: it.kind, topic, state: overdue ? 'overdue' : 'due_soon', days: overdue ? it.daysOverdue : it.daysUntil, months_since_visit: monthsSince(job.inspectionEndedAt || job.scheduledAt, t) },
          values: { ...base, first_name: firstNameOf(job, client), address: job.address || '', service: serviceWords(job, it.kind === 'service' ? it.serviceName : it.what), due_date: fmtDay(it.dueAt) },
          sort: it.dueAt,
        };
        (it.kind === 'service' ? services : visits).push(entry);
      }
    }

    // Review requests (v228), only while the owner has them on.
    const RR = window.ReviewRequests;
    if (RR && RR.isOn && RR.isOn()) {
      const [reports, invs] = await Promise.all([
        window.DB.getAllReports ? window.DB.getAllReports().catch(() => []) : [],
        window.DB.getAllInvoices ? window.DB.getAllInvoices().catch(() => []) : [],
      ]);
      for (const it of RR.items(jobs, clients, reports, invs, t)) {
        const { job, client } = it;
        if (blocked(job, client, job.clientPhone)) continue;
        reviews.push({
          key: `review:${job.id}`, kind: 'review', job, client,
          who: { mobile: it.mobile, email: it.email },
          name: labelOf(client, job.name || job.address),
          why: `${it.how === 'report' ? 'Report sent' : 'Paid'} ${fmtShort(it.finishedAt)} · ask for a review`,
          address: job.address || '',
          fact: { kind: 'review', days_since_finished: Math.max(0, calDays(it.finishedAt, t)) },
          values: { ...base, first_name: firstNameOf(job, client), link: RR.settings().link },
          sort: -it.finishedAt,
        });
      }
    }

    const bySort = (a, b) => a.sort - b.sort;
    return invoices.sort(bySort).concat(quotes.sort(bySort), visits.sort(bySort), services.sort(bySort), reviews.sort(bySort));
  }

  // What is sent to Scope's AI for these entries: the tone, and for each of
  // the first 25 only its `fact`, with an id that means nothing outside
  // this request. Returns { body, keys } (keys[i] is the entry of items[i]).
  function requestFor(entries, tone) {
    const list = (entries || []).slice(0, 25);
    const items = list.map((e, i) => {
      const f = { id: `i${i + 1}` };
      for (const [k, v] of Object.entries(e.fact || {})) if (v !== undefined && v !== null) f[k] = v;
      return f;
    });
    return { body: { tone: tone === 'professional' ? 'professional' : 'friendly', items }, keys: list.map((e) => e.key) };
  }

  // ---------- Asking Scope's AI ----------
  async function callFunction(body) {
    const c = window.supabaseClient;
    if (!c || !c.functions || typeof c.functions.invoke !== 'function') return { skipped: 'signed-out' };
    if (!window.IS_TEST && window.Sync && typeof window.Sync.currentUser === 'function' && !window.Sync.currentUser()) return { skipped: 'signed-out' };
    if (navigator.onLine === false) return { skipped: 'offline' };
    let timer = null;
    const slow = new Promise((resolve) => { timer = setTimeout(() => resolve({ failed: 'slow' }), api.timeoutMs || TIMEOUT_MS); });
    const call = (async () => {
      try {
        const { data, error } = await c.functions.invoke('followup-drafts', { body });
        if (error) {
          let detail = null;
          try { if (error.context && typeof error.context.json === 'function') detail = await error.context.json(); } catch (e) { detail = null; }
          return { failed: detail && detail.limited ? 'limited' : 'error', message: detail && detail.error ? String(detail.error) : '' };
        }
        if (!data || typeof data !== 'object') return { failed: 'error' };
        if (data.aiFailed) return { failed: 'ai' };
        return { data };
      } catch (e) {
        return { failed: 'error' };
      }
    })();
    try { return await Promise.race([call, slow]); } finally { clearTimeout(timer); }
  }

  // Today's drafts: written once a day (or `fresh`), else what is kept.
  // Resolves to the day's record. Never throws.
  let writing = null;
  function ensureToday(opts) {
    const o = opts || {};
    if (!mayDraft()) return Promise.resolve(null);
    const kept = readDay(o.now);
    const at = num(o.now) || Date.now();
    const retry = !!(kept && kept.retryAt && at >= kept.retryAt && (kept.tries || 0) < MAX_TRIES);
    if (!o.fresh && kept && kept.aiTried && !kept.stale && !retry) return Promise.resolve(kept);
    if (writing) return writing;
    writing = (async () => {
      const now = num(o.now) || Date.now();
      try {
        const mod = await shared();
        const entries = await collect(now);
        const prev = readDay(now);
        const day = blankDay(now);
        if (prev) day.done = prev.done || {};
        const triesBefore = (prev && prev.tries) || 0;
        const s = settings();
        const { body, keys } = requestFor(entries, s.tone);
        let aiDrafts = {};
        let source = 'template';
        let note = '';
        if (window.IS_DEMO) {
          // The demo never calls anything: hand-written sample drafts.
          body.items.forEach((item, i) => { aiDrafts[keys[i]] = mod.demoDraft(mod.cleanItem(item, i), s.tone); });
          source = 'demo';
          day.aiTried = true;
        } else if (body.items.length) {
          const got = await callFunction(body);
          if (got.skipped) {
            note = got.skipped;
          } else {
            day.aiTried = true;
            if (got.data) {
              const items = body.items.map((it, i) => mod.cleanItem(it, i));
              // Checked again here: the same rules as the server.
              const ok = mod.validateOutput({ drafts: Object.entries(got.data.drafts || {}).map(([id, d]) => ({ ...(d || {}), id })) }, items);
              body.items.forEach((item, i) => { if (ok[item.id]) aiDrafts[keys[i]] = ok[item.id]; });
              source = Object.keys(aiDrafts).length ? 'ai' : 'template';
              if (!Object.keys(aiDrafts).length) note = 'ai';
            } else {
              note = got.failed || 'error';
              if (got.failed === 'limited' && got.message) day.limitText = got.message.slice(0, 300);
            }
          }
        } else {
          day.aiTried = true;
        }
        for (const e of entries) {
          const d = aiDrafts[e.key];
          day.drafts[e.key] = d ? { ...d, source: source === 'demo' ? 'demo' : 'ai' } : { ...mod.fallbackDraft(mod.cleanItem({ ...e.fact, id: 'i1' }, 0), s.tone), source: 'template' };
        }
        // A try that failed is tried again later (not the allowance: that
        // waits for tomorrow, or "Write fresh drafts").
        if (day.aiTried && !window.IS_DEMO && body.items.length && (note === 'slow' || note === 'error' || note === 'ai')) {
          day.tries = triesBefore + 1;
          if (day.tries < MAX_TRIES) day.retryAt = now + RETRY_MS;
        }
        day.at = now;
        day.source = source;
        day.note = note;
        day.tone = s.tone;
        writeDay(day);
        document.dispatchEvent(new CustomEvent('scope-followup-drafts', { detail: { written: true } }));
        return day;
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'follow-up drafts: write');
        return readDay(o.now);
      } finally {
        writing = null;
      }
    })();
    return writing;
  }
  const isWriting = () => !!writing;

  // The entries still to do today (not opened or skipped).
  async function pending(now) {
    if (!mayDraft()) return [];
    const entries = await collect(now);
    const day = readDay(now);
    const done = (day && day.done) || {};
    return entries.filter((e) => !done[e.key]);
  }

  // ---------- On screen ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  // What the person has changed, until they open, skip or leave the app.
  const edits = new Map();

  function wordsFor(entry, day, mod) {
    const changed = edits.get(entry.key);
    if (changed) return changed;
    const s = settings();
    const kept = day && day.drafts ? day.drafts[entry.key] : null;
    const draft = kept && kept.sms ? kept : mod.fallbackDraft(mod.cleanItem({ ...entry.fact, id: 'i1' }, 0), s.tone);
    return mod.finish(draft, entry.kind, entry.values, s.signOff);
  }

  const NOTE_WORDS = {
    offline: 'No signal, so these use Scope\'s standard wording. Scope\'s AI writes them the next time you open Follow-ups with signal.',
    'signed-out': 'These use Scope\'s standard wording: sign in for drafts written by Scope\'s AI.',
    slow: 'Scope\'s AI took too long, so these use Scope\'s standard wording. It tries again the next time you open Follow-ups.',
    ai: 'Scope\'s AI could not write them just now, so these use Scope\'s standard wording. It tries again the next time you open Follow-ups.',
    error: 'Scope\'s AI could not be reached, so these use Scope\'s standard wording. It tries again the next time you open Follow-ups.',
  };
  function statusWords(day, entries) {
    if (writing) return 'Writing today\'s drafts…';
    if (!day) return 'These use Scope\'s standard wording.';
    if (day.source === 'demo') return 'Sample drafts for the demo. Nothing is sent from the demo.';
    if (day.note === 'limited') return day.limitText || 'Scope\'s AI has done all it can for now, so these use Scope\'s standard wording.';
    if (day.source === 'ai') {
      const standard = entries.filter((e) => !day.drafts[e.key] || day.drafts[e.key].source !== 'ai').length;
      return `Written by Scope's AI at ${timeLabel(day.at)}.${standard ? ` ${standard === 1 ? 'One uses' : `${standard} use`} Scope's standard wording.` : ''} Read each one before you send it.`;
    }
    const words = NOTE_WORDS[day.note] || 'These use Scope\'s standard wording.';
    // Tried three times today: not again until "Write fresh drafts".
    return (day.tries || 0) >= MAX_TRIES ? words.replace(/ It tries again the next time you open Follow-ups\.$/, ' Tap "Write fresh drafts" to try again.') : words;
  }

  const VIA_DONE = { text: 'Opened in Messages', email: 'Opened in email', copy: 'Text copied', skipped: 'Skipped', optedout: 'Not opened (asked for no messages)' };

  // The Drafts tab, drawn into `list` (followups-ui.js). `entries` are the
  // ones still to do; `after` redraws Follow-ups.
  // Where the person is typing in Drafts, so a redraw (drafts arriving from
  // Scope's AI, a sync) puts them back in the same box at the same place
  // (v231 review R2-3). Taken just before the list is emptied.
  const BOXES = ['fdraft-sms', 'fdraft-subject', 'fdraft-body'];
  function focusOf(list) {
    const a = document.activeElement;
    if (!a || !list || !list.contains(a)) return null;
    const box = BOXES.find((c) => a.classList.contains(c));
    const cardEl = a.closest('.fdraft-card');
    if (!box || !cardEl) return null;
    return { key: cardEl.dataset.key, box, start: a.selectionStart, end: a.selectionEnd, scroll: a.scrollTop };
  }
  function putFocusBack(list, f) {
    if (!f) return;
    const cardEl = Array.from(list.querySelectorAll('.fdraft-card')).find((n) => n.dataset.key === f.key);
    const box = cardEl && cardEl.querySelector(`.${f.box}`);
    if (!box) return;
    box.focus({ preventScroll: true });
    const n = box.value.length;
    try { box.setSelectionRange(Math.min(f.start == null ? n : f.start, n), Math.min(f.end == null ? n : f.end, n)); } catch (e) { /* not a text box */ }
    box.scrollTop = f.scroll || 0;
  }

  async function renderTab(list, entries, after, keptFocus) {
    const mod = await shared();
    // Two redraws close together (a tap, then a sync) each waited above:
    // only the last one's cards stay.
    const focus = keptFocus || focusOf(list);
    list.textContent = '';
    const day = readDay();
    list.appendChild(el('p', 'followups-hint', 'A text and an email for each customer to chase today, ready to check. '
      + 'Change the words if you like, then open them in your own Messages or email and press send there. Nothing is sent by Scope.'));
    const bar = el('div', 'fdraft-bar');
    const state = el('p', 'fdraft-state', statusWords(day, entries));
    state.id = 'fdraft-state';
    state.setAttribute('role', 'status');
    const fresh = el('button', 'btn btn-secondary fdraft-fresh', writing ? 'Writing…' : 'Write fresh drafts');
    fresh.type = 'button';
    fresh.id = 'fdraft-fresh';
    fresh.disabled = !!writing;
    fresh.addEventListener('click', async () => {
      if (writing || fresh.disabled) return;
      fresh.disabled = true;
      fresh.textContent = 'Writing…';
      state.textContent = 'Writing today\'s drafts…';
      // Words the person changed stay as they are: only the drafts nobody
      // touched are written again (v231 review R2-2).
      const kept = entries.filter((e) => edits.has(e.key)).length;
      await ensureToday({ fresh: true });
      if (kept) toast(kept === 1 ? 'Fresh drafts written. The one you changed keeps your words.' : `Fresh drafts written. The ${kept} you changed keep your words.`);
      if (after) await after();
    });
    bar.append(state, fresh);
    list.appendChild(bar);
    const done = day && day.done ? Object.entries(day.done) : [];
    if (!entries.length) {
      // Everything opened or skipped today: done, not "nobody" (R2-8).
      list.appendChild(el('p', 'empty-hint', done.length
        ? 'All done for today. Overdue and the other tabs still list everyone due, to call or book.'
        : 'Nobody to chase today. Drafts are written for customers due for a visit, quotes with no answer, overdue invoices and review requests.'));
    }
    entries.forEach((entry, i) => list.appendChild(card(entry, i, day, mod, after)));
    if (done.length) {
      const box = el('div', 'fdraft-done');
      box.id = 'fdraft-done';
      box.appendChild(el('h3', 'fdraft-done-title', 'Done today'));
      done.sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
      for (const [key, d] of done) {
        const line = el('p', 'fdraft-done-line', `${d.name || 'Customer'}: ${VIA_DONE[d.via] || 'Done'} by ${whoLabel(d.by)} at ${timeLabel(d.at)}`);
        line.dataset.key = key;
        // A skip can be undone the same day (v231 review R2-5).
        if (d.via === 'skipped') {
          const back = el('button', 'btn btn-secondary fdraft-back', 'Bring back');
          back.type = 'button';
          back.dataset.action = 'draft-bring-back';
          back.setAttribute('aria-label', `Bring back ${d.name || 'this customer'}`);
          back.addEventListener('click', async () => { if (bringBack(key) && after) await after(); });
          const row = el('div', 'fdraft-done-row');
          row.append(line, back);
          box.appendChild(row);
        } else {
          box.appendChild(line);
        }
      }
      list.appendChild(box);
    }
    putFocusBack(list, focus);
  }

  function card(entry, i, day, mod, after) {
    const words = wordsFor(entry, day, mod);
    const kept = day && day.drafts ? day.drafts[entry.key] : null;
    const c = el('div', `followup-card fdraft-card fdraft-${entry.kind}`);
    c.dataset.key = entry.key;
    const head = el('div', 'followup-head');
    head.append(el('span', 'followup-name', entry.name));
    if (kept && kept.source === 'ai') head.append(el('span', 'followup-tag fdraft-tag', 'AI draft'));
    c.appendChild(head);
    if (entry.address) c.appendChild(el('div', 'followup-address', entry.address));
    c.appendChild(el('div', 'followup-what', entry.why));
    const keep = () => {
      edits.set(entry.key, {
        sms: sms ? sms.value : words.sms,
        subject: subject ? subject.value : words.subject,
        body: body ? body.value : words.body,
      });
    };
    let sms = null;
    let subject = null;
    let body = null;
    if (entry.who.mobile) {
      const lab = el('label', 'fdraft-label', 'Text message');
      lab.htmlFor = `fdraft-sms-${i}`;
      sms = el('textarea', 'fdraft-sms');
      sms.id = `fdraft-sms-${i}`;
      sms.rows = 4;
      sms.maxLength = 640;
      sms.value = words.sms;
      const count = el('p', 'fdraft-count');
      const recount = () => {
        const n = sms.value.length;
        count.textContent = n > mod.SMS_MAX ? `${n} characters: long for a text` : `${n} characters`;
        count.classList.toggle('fdraft-count-long', n > mod.SMS_MAX);
      };
      recount();
      sms.addEventListener('input', () => { recount(); keep(); });
      c.append(lab, sms, count);
      if (window.VoiceTyping) window.VoiceTyping.attach(sms);
    }
    if (entry.who.email) {
      const lab1 = el('label', 'fdraft-label', 'Email subject');
      lab1.htmlFor = `fdraft-subject-${i}`;
      subject = el('input', 'fdraft-subject');
      subject.type = 'text';
      subject.id = `fdraft-subject-${i}`;
      subject.maxLength = 150;
      subject.value = words.subject;
      subject.addEventListener('input', keep);
      const lab2 = el('label', 'fdraft-label', 'Email');
      lab2.htmlFor = `fdraft-body-${i}`;
      body = el('textarea', 'fdraft-body');
      body.id = `fdraft-body-${i}`;
      body.rows = 7;
      body.maxLength = 2000;
      body.value = words.body;
      body.addEventListener('input', keep);
      c.append(lab1, subject, lab2, body);
      if (window.VoiceTyping) window.VoiceTyping.attach(body);
    }
    const err = el('p', 'two-step-error hidden');
    err.setAttribute('role', 'alert');
    c.appendChild(err);
    const row = el('div', 'followup-actions fdraft-actions');
    const button = (text, action, on) => {
      const b = el('button', 'btn btn-secondary', text);
      b.type = 'button';
      b.dataset.action = action;
      b.addEventListener('click', on);
      return b;
    };
    const go = (via) => async () => {
      const text = via === 'email' ? (body ? body.value.trim() : '') : (via === 'copy' ? ((sms && sms.value.trim()) || (body && body.value.trim()) || '') : (sms ? sms.value.trim() : ''));
      if (!text) {
        err.textContent = 'Write something to send first.';
        err.classList.remove('hidden');
        return;
      }
      err.classList.add('hidden');
      if (await openDraft(entry, via, { text, subject: subject ? subject.value.trim() : '' }) && after) await after();
    };
    const smsB = entry.who.mobile ? button('Open in Messages', 'draft-sms', go('text')) : null;
    const mailB = entry.who.email ? button('Open in email', 'draft-email', go('email')) : null;
    const copyB = button('Copy text', 'draft-copy', go('copy'));
    const order = (onPc() ? [mailB, copyB, smsB] : [smsB, mailB, copyB]).filter(Boolean);
    order[0].classList.replace('btn-secondary', 'btn-primary');
    order.forEach((b) => row.appendChild(b));
    row.appendChild(button('Skip', 'draft-skip', async () => { if (await skip(entry) && after) await after(); }));
    c.appendChild(row);
    return c;
  }

  // ---------- Opening one, and skipping one ----------
  let acting = false;
  const askIt = (m, o) => (window.Common && window.Common.askConfirm ? window.Common.askConfirm(m, o) : Promise.resolve(false));
  function markDone(entry, via) {
    const day = readDay() || blankDay(Date.now());
    day.done = { ...(day.done || {}), [entry.key]: { via, at: Date.now(), by: myEmail(), name: String(entry.name || '').slice(0, 120), kind: entry.kind } };
    writeDay(day);
  }

  // On the job's follow-up record: the message opened, and for a due visit
  // or a service reminder a try in its chase log as well.
  async function recordOnJob(jobId, entry, via, reminderSent) {
    const fresh = await window.DB.getJob(jobId);
    if (!fresh) return null;
    const S = SR();
    const f = reminderSent && S && S.sent ? { ...S.sent(fresh, via === 'email' ? 'email' : 'text') } : { ...fu(fresh) };
    const own = Array.isArray(f.ownMessages) ? f.ownMessages.slice() : [];
    const e = { kind: 'followup', topic: entry.kind, at: Date.now(), via, by: myEmail() };
    if (entry.invoice) e.ref = String(entry.invoice.id).slice(0, 80);
    own.push(e);
    f.ownMessages = own.slice(-20);
    if (entry.kind === 'due' || entry.kind === 'service') {
      const note = via === 'email' ? 'by email' : (via === 'copy' ? 'copied' : 'by text');
      f.log = (Array.isArray(f.log) ? f.log : []).concat([{ at: e.at, outcome: 'message', note }]).slice(-50);
    }
    const saved = await window.DB.updateJob(fresh.id, { followUp: f });
    document.dispatchEvent(new CustomEvent('scope-quick-texts', { detail: { jobId: fresh.id } }));
    return saved;
  }

  // Asked not to get messages since the list was drawn? Checked again now,
  // with the server's STOP list too.
  async function stillAllowed(entry) {
    const S = SR();
    const jobs = await window.DB.getJobs().catch(() => []);
    const job = entry.job ? (await window.DB.getJob(entry.job.id).catch(() => null)) || entry.job : null;
    const client = entry.client && window.DB.getClient ? (await window.DB.getClient(entry.client.id).catch(() => null)) || entry.client : entry.client;
    if (client && client.archivedAt) return false;
    if (job && fu(job).stoppedAt) return false;
    const phone = (client && client.phone) || (job && job.clientPhone) || (entry.quote && entry.quote.clientPhone) || '';
    const probe = job || { id: '__draft', clientId: client ? client.id : null, clientPhone: phone };
    if (S && S.optedOut && S.optedOut(probe, jobs, client)) return false;
    const tl = tail(phone);
    if (tl.length === 9 && (await stopTails()).has(tl)) return false;
    if (typeof window.numberOptOutFor === 'function') {
      const hit = await window.numberOptOutFor({ ...(job || {}), clientPhone: phone }).catch(() => null);
      if (hit) return false;
    }
    return true;
  }

  // Opens one draft in the person's own app ('text', 'email') or copies it
  // ('copy'), and records it. Resolves true when it was opened.
  async function openDraft(entry, via, words) {
    if (acting) return false;
    acting = true;
    try {
      if (!(await stillAllowed(entry))) {
        toast('This client asked not to get messages, so nothing was opened.');
        markDone(entry, 'optedout');
        return true;
      }
      const S = SR();
      let result = '';
      if (via === 'copy') {
        if (S && S.copyWords) await S.copyWords(words.text);
        result = 'copied';
      } else {
        const to = via === 'email' ? entry.who.email : entry.who.mobile;
        if (!to) { toast(via === 'email' ? 'There is no email address for this client.' : 'There is no mobile number for this client.'); return false; }
        const href = S.linkFor(via === 'email' ? 'email' : 'text', to, { text: words.text, subject: words.subject || '' });
        result = S.openLink(href);
      }
      let wentAsReminder = false;
      if (entry.kind === 'review' && window.QuickTexts) {
        await window.QuickTexts.record(entry.job.id, { kind: 'review', via });
      } else if (entry.kind === 'quote' && window.Quotes) {
        const fresh = await window.Quotes.get(entry.quote.id);
        if (fresh) await window.Quotes.save(window.Quotes.withChase(fresh));
        if (window.QuotesUI && window.QuotesUI.refreshCounts) window.QuotesUI.refreshCounts();
      } else if (entry.job) {
        // A client reminder a service set: marked sent as its own card
        // marks it (service-reminders.js), only when the person says it
        // went, so Overdue stops asking for it to be sent (R2-1). The demo
        // opens nothing, so there it counts as gone, as the card does.
        if (entry.kind === 'service' && S && S.sent) {
          wentAsReminder = result === 'demo' || await askIt(
            `Did the reminder go to ${entry.name || 'the client'}? Scope only marks it sent when you say so.`,
            { title: 'Did you send it?', okLabel: 'Yes, it went', cancelLabel: 'Not yet' });
          if (!wentAsReminder) toast('Not marked as sent. It stays in Follow-ups to send.');
        }
        await recordOnJob(entry.job.id, entry, via, wentAsReminder);
      }
      markDone(entry, via);
      edits.delete(entry.key);
      if (entry.kind === 'service' && result !== 'demo') {
        if (wentAsReminder) toast('Marked as sent.');
      } else if (via !== 'copy') {
        const app = via === 'email' ? 'email' : 'Messages';
        toast(result === 'demo'
          ? `Demo: your ${app} app would open with these words. Nothing is sent from the demo.`
          : `${via === 'email' ? 'Your email' : 'Messages'} is open with the words. Press send there.`);
      }
      return true;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'follow-up drafts: open');
      toast('That could not be opened. Copy the text instead.');
      return false;
    } finally {
      acting = false;
    }
  }

  // A customer skipped today, back on today's list.
  function bringBack(key) {
    const day = readDay();
    if (!day || !day.done || !day.done[key] || day.done[key].via !== 'skipped') return false;
    const done = { ...day.done };
    delete done[key];
    writeDay({ ...day, done });
    toast('Back on today\'s list.');
    return true;
  }

  async function skip(entry) {
    if (acting) return false;
    acting = true;
    try {
      markDone(entry, 'skipped');
      edits.delete(entry.key);
      toast('Skipped for today. Nothing was sent.');
      return true;
    } finally {
      acting = false;
    }
  }

  // ---------- Settings > Follow-up drafts ----------
  function settingsSection() {
    const s = settings();
    const node = el('div', 'fdraft-settings');
    node.appendChild(el('h3', 'business-subhead', 'Follow-up drafts'));
    node.appendChild(el('p', 'business-hint',
      'Each day, the first time you open Follow-ups, Scope\'s AI writes a text and an email for each customer to chase: visits due, quotes with no answer, overdue invoices and review requests. '
      + 'You read each one and send it from your own phone or email. Nothing is sent by itself. '
      + 'Scope\'s AI is never given names, addresses, phone numbers or emails: those are filled in on this device.'));
    const toggle = el('label', 'business-toggle');
    const box = el('input');
    box.type = 'checkbox';
    box.id = 'business-drafts-on';
    box.checked = !!s.on;
    toggle.append(box, document.createTextNode(' Write follow-up drafts each day'));
    node.appendChild(toggle);
    const toneField = el('label', 'business-field');
    toneField.appendChild(el('span', 'business-label', 'How they sound'));
    const tone = el('select');
    tone.id = 'business-drafts-tone';
    for (const [value, label] of [['friendly', 'Friendly'], ['professional', 'Professional']]) {
      const opt = el('option', '', label);
      opt.value = value;
      tone.appendChild(opt);
    }
    tone.value = s.tone;
    toneField.appendChild(tone);
    node.appendChild(toneField);
    const signField = el('label', 'business-field');
    signField.appendChild(el('span', 'business-label', 'Sign-off line (optional)'));
    const sign = el('input');
    sign.type = 'text';
    sign.id = 'business-drafts-signoff';
    sign.maxLength = 120;
    sign.placeholder = 'For example: Licensed pest control since 2005';
    sign.value = s.signOff;
    signField.appendChild(sign);
    node.appendChild(signField);
    node.appendChild(el('p', 'business-hint', 'Added to the end of every email. Kept on this device.'));
    const value = () => ({ on: box.checked, tone: tone.value === 'professional' ? 'professional' : 'friendly', signOff: sign.value.trim().slice(0, 120) });
    const afterSave = () => saveSettings(value());
    return { node, value, afterSave };
  }

  // Everything kept on this device for drafts (today's and the settings):
  // the demo's Reset demo calls it, so a reset demo starts clean (R2-9).
  function clearDevice() {
    try { localStorage.removeItem(DAY_KEY); localStorage.removeItem(SETTINGS_KEY); } catch (e) { /* nothing kept */ }
    edits.clear();
  }

  const api = {
    settings, saveSettings, mayDraft, collect, requestFor, ensureToday, isWriting, pending, renderTab,
    openDraft, skip, bringBack, focusOf, settingsSection, readDay, shared, clearDevice, CHASE_DAYS,
    // The suite only: a STOP list to use, how long "slow" is, and a clean slate.
    stopList: null,
    timeoutMs: 0,
    autoInTest: false,
    _clear() { clearDevice(); },
  };
  window.FollowUpDrafts = api;
})();
