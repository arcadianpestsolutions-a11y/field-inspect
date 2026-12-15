// A client's record, the office side (v214): their invoices, and what has
// been sent to them and said to them, newest first.
//
// READ-ONLY. Nothing here sends anything, and nothing on the screens it
// fills offers to. It reads what this device already holds (the reports and
// invoices emailed from it, calls logged in Follow-ups, the service
// reminders someone said they sent) and, when signed in and online, two
// tables the whole team may read: client_messages (every booking notice and
// reminder Scope's server sent, migration 019) and sms_inbound (texts
// clients sent back, migration 032). Both are read with a plain select for
// this client's jobs; the server's rules decide which rows come back.
//
// Invoices are only the ones this login may see: every one for the owner,
// those on their own jobs for a technician (invoicing.js, migration 057).
//
// EXPOSES: window.ClientHistory
(() => {
  'use strict';

  const DAY = 86400000;
  const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  const isoMs = (iso) => {
    const r = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return r ? new Date(+r[1], +r[2] - 1, +r[3]).getTime() : null;
  };
  const startOfDay = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

  // ---------- Invoices ----------
  const STATE_LABEL = { draft: 'Draft', sent: 'Sent', paid: 'Paid', overdue: 'Overdue', voided: 'Voided' };
  function invoiceState(inv, now) {
    const I = window.Invoicing;
    if (String(inv.xeroStatus || '').toUpperCase() === 'VOIDED') return 'voided';
    if (I && I.isPaid(inv)) return 'paid';
    const sent = inv.status === 'sent' || !!inv.emailedAt || !!inv.xeroInvoiceId;
    if (!sent) return 'draft';
    const due = isoMs(inv.dueDate);
    return due !== null && due < startOfDay(typeof now === 'number' ? now : Date.now()) ? 'overdue' : 'sent';
  }

  // The invoices on this client's jobs that this login may see, newest first.
  function invoicesFor(client, jobs, invoices, who, now) {
    const I = window.Invoicing;
    if (!client || !I) return [];
    const theirs = (jobs || []).filter((j) => j && j.clientId === client.id);
    const ids = new Set(theirs.map((j) => j.id));
    const visible = I.visibleInvoices((invoices || []).filter((inv) => inv && ids.has(inv.jobId)), theirs, who);
    return visible.map((inv) => {
      const state = invoiceState(inv, now);
      return {
        id: inv.id,
        jobId: inv.jobId,
        number: inv.number || '',
        date: isoMs(inv.issueDate) || inv.createdAt || 0,
        totalCents: I.computeTotals(inv).totalCents,
        state,
        label: STATE_LABEL[state],
      };
    }).sort((a, b) => b.date - a.date || String(b.number).localeCompare(String(a.number)));
  }

  // ---------- Messages and calls ----------
  const EMAIL_WORDS = {
    sent: 'Sent', delivered: 'Delivered', opened: 'Opened', clicked: 'Opened', bounced: 'Bounced: check the address',
    complained: 'Marked as spam', delivery_delayed: 'Delayed', failed: 'Not delivered', unknown: '',
  };
  const NOTICE_WORDS = {
    opt_out: 'Not sent: they asked for no messages', opted_out: 'Not sent: they asked for no messages',
    skipped: 'Not sent', error: 'Not delivered', undelivered: 'Not delivered', queued: 'Waiting to go',
  };
  function statusWords(status) {
    const key = String(status || '').toLowerCase().replace(/[\s-]+/g, '_');
    if (Object.prototype.hasOwnProperty.call(EMAIL_WORDS, key) && EMAIL_WORDS[key]) return EMAIL_WORDS[key];
    if (NOTICE_WORDS[key]) return NOTICE_WORDS[key];
    const plain = String(status || '').replace(/_/g, ' ').trim();
    return plain ? plain.charAt(0).toUpperCase() + plain.slice(1) : '';
  }
  const ROLE_WORDS = { client: '', agent: 'agent', extra: '', office: 'office copy' };
  const KIND_WORDS = {
    booking_confirmation: 'Booking confirmation',
    day_before: 'Reminder the day before',
    report_ready: 'Report ready notice',
    due_reminder: 'Due reminder',
  };
  const outcomeWords = (key) => {
    const F = window.FollowUps;
    const o = F && F.outcome ? F.outcome(key) : null;
    if (o) return o.label;
    if (key === 'stop_messages') return 'Asked us to stop messages';
    return String(key || 'Call').replace(/_/g, ' ');
  };
  const whatJob = (job) => (window.Services && window.Services.labelFor && window.Services.labelFor(job))
    || (job && job.jobType === 'pest_treatment' ? 'Pest treatment' : 'Termite inspection');

  // Who an email went to, from the device's list of sends when it has one.
  function sentTo(rec, fallback) {
    const SS = window.SendSheet;
    const sends = SS && SS.currentSends ? SS.currentSends(rec) : [];
    if (sends.length) {
      return sends.map((s) => {
        const role = ROLE_WORDS[s.role] || '';
        return role ? `${s.email} (${role})` : s.email;
      }).filter(Boolean).join(', ');
    }
    return fallback || '';
  }

  // Everything this device knows: each { at, kind, title, detail, status }.
  function localEntries(client, jobs, reports, invoiceRows, invoices) {
    if (!client) return [];
    const out = [];
    const theirs = (jobs || []).filter((j) => j && j.clientId === client.id);
    const byJob = new Map(theirs.map((j) => [j.id, j]));
    for (const rep of reports || []) {
      const job = rep && byJob.get(rep.jobId);
      if (!job || !rep.emailedAt) continue;
      const cd = (rep.sections && rep.sections.clientDetails) || {};
      out.push({
        at: rep.emailedAt, kind: 'report',
        title: `${whatJob(job)} report emailed`,
        detail: [sentTo(rep, cd.clientEmail || job.clientEmail), job.address].filter(Boolean).join(' · '),
        status: EMAIL_WORDS[rep.emailStatus] || '',
      });
    }
    // Only the invoices this login may see (invoiceRows, from invoicesFor).
    const mayShow = new Set((invoiceRows || []).map((r) => r.id));
    for (const inv of invoices || []) {
      if (!inv || !mayShow.has(inv.id) || !inv.emailedAt) continue;
      out.push({
        at: inv.emailedAt, kind: 'invoice',
        title: inv.number ? `Invoice ${inv.number} emailed` : 'Invoice emailed',
        detail: sentTo(inv, inv.clientEmail),
        status: EMAIL_WORDS[inv.emailStatus] || '',
      });
    }
    const calls = (f, where) => {
      for (const e of (f && Array.isArray(f.log) ? f.log : [])) {
        if (!e || typeof e.at !== 'number') continue;
        out.push({ at: e.at, kind: 'call', title: `Call: ${outcomeWords(e.outcome)}`, detail: [e.note, where].filter(Boolean).join(' · '), status: '' });
      }
    };
    for (const job of theirs) {
      const f = job.followUp && typeof job.followUp === 'object' ? job.followUp : null;
      calls(f, job.address);
      // v228: "On my way" and review requests opened in the person's own
      // Messages or email (quick-texts.js keeps the words for them).
      if (window.QuickTexts && window.QuickTexts.historyEntries) out.push(...window.QuickTexts.historyEntries(job));
      const r = f && f.serviceReminder;
      if (r && typeof r.sentAt === 'number') {
        out.push({
          at: r.sentAt, kind: 'reminder',
          title: `Service reminder sent by ${r.sentBy === 'email' ? 'email' : 'text'}`,
          detail: [r.serviceName, 'you said it went'].filter(Boolean).join(' · '),
          status: '',
        });
      }
    }
    calls(client.followUp, '');
    return out;
  }

  // What the server sent (client_messages) and texts back (sms_inbound).
  function serverEntries(rows, sms, jobs) {
    const byJob = new Map((jobs || []).map((j) => [j.id, j]));
    const out = [];
    // bigint columns come back as numbers; a string of digits is read too.
    const when = (v) => (typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN));
    for (const r of rows || []) {
      const at = r ? when(r.sent_at) : NaN;
      if (!Number.isFinite(at)) continue;
      const job = byJob.get(r.job_id);
      const by = r.channel === 'sms' ? 'text' : 'email';
      out.push({
        at, kind: 'notice',
        title: `${KIND_WORDS[r.kind] || String(r.kind || 'Message').replace(/_/g, ' ')} sent by ${by}`,
        detail: [r.recipient, job && job.address].filter(Boolean).join(' · '),
        // v214 review: the same words as an email's status, not the
        // server's own ("delivered", "opt out").
        status: r.status && r.status !== 'sent' ? statusWords(r.status) : '',
      });
    }
    for (const m of sms || []) {
      const at = m ? when(m.received_at) : NaN;
      if (!Number.isFinite(at)) continue;
      const body = String(m.body || '').replace(/\s+/g, ' ').trim();
      out.push({
        at, kind: 'reply',
        title: m.kind === 'stop' ? 'Text from the client: asked to stop messages' : 'Text from the client',
        detail: body.length > 300 ? body.slice(0, 300) + '...' : body,
        status: '',
      });
    }
    return out;
  }

  const newestFirst = (list) => list.slice().sort((a, b) => b.at - a.at);

  // ---------- Reading the server's records ----------
  // The demo has no server: demo.js hands sample rows over.
  let demo = { rows: [], sms: [] };
  function setDemoRows(rows, sms) { demo = { rows: rows || [], sms: sms || [] }; }

  const LIMIT_MS = 8000;
  async function fetchServer(jobIds) {
    const ids = Array.from(new Set((jobIds || []).filter(Boolean)));
    if (window.IS_DEMO) {
      const want = new Set(ids);
      return { ok: true, rows: demo.rows.filter((r) => want.has(r.job_id)), sms: demo.sms.filter((m) => want.has(m.job_id)) };
    }
    const sc = window.supabaseClient;
    const S = window.Sync;
    let user = null;
    try { user = S && typeof S.currentUser === 'function' ? S.currentUser() : null; } catch (e) { user = null; }
    if (!sc || !user) return { ok: false, reason: 'no-cloud', rows: [], sms: [] };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, reason: 'offline', rows: [], sms: [] };
    if (!ids.length) return { ok: true, rows: [], sms: [] };
    const late = () => new Promise((_, reject) => setTimeout(() => reject(new Error('took too long')), LIMIT_MS));
    try {
      const rows = [];
      let sms = [];
      let smsOk = true;
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        // eslint-disable-next-line no-await-in-loop
        const { data, error } = await Promise.race([
          sc.from('client_messages').select('id, job_id, kind, channel, recipient, subject, sent_at, status')
            .in('job_id', chunk).order('sent_at', { ascending: false }).limit(200),
          late(),
        ]);
        if (error) throw error;
        rows.push(...(data || []));
        try {
          // eslint-disable-next-line no-await-in-loop
          const got = await Promise.race([
            sc.from('sms_inbound').select('id, job_id, body, kind, received_at')
              .in('job_id', chunk).order('received_at', { ascending: false }).limit(100),
            late(),
          ]);
          if (got.error) smsOk = false; else sms = sms.concat(got.data || []);
        } catch (e) { smsOk = false; }
      }
      return { ok: true, rows, sms, smsOk };
    } catch (e) {
      return { ok: false, reason: 'failed', rows: [], sms: [] };
    }
  }

  // What to say when the server's records are not shown.
  function missingWords(result) {
    if (!result || result.ok) return '';
    if (result.reason === 'offline' || result.reason === 'failed') {
      return 'Booking notices, reminders and text replies could not be loaded just now (no signal?). What this device has is shown.';
    }
    return 'Booking notices, reminders and text replies sent through Scope show here when you are signed in and online.';
  }

  window.ClientHistory = {
    STATE_LABEL, invoiceState, invoicesFor, localEntries, serverEntries, newestFirst, statusWords,
    fetchServer, setDemoRows, missingWords, fmtDay, DAY,
  };
})();
