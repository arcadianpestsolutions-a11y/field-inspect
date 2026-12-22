// ---------------------------------------------------------------------------
// quick-texts.js - "On my way" and review requests: two short messages a
// technician sends from their own phone, with the words filled in by Scope.
//
// PURPOSE   v228 (Tal, 15 Dec 2026, item 1 of the plan: '"On my way"' and
//           "review requests").
//           On my way: on Today and on the job, for a job booked today with
//           a mobile on file. Pick when you will get there (15, 30, 45 or 60
//           minutes; the drive from the job before is the starting guess),
//           read the text, change it if you like, and Messages opens with it
//           filled in. On a PC, Copy text.
//           Review requests: the owner turns them on in Settings and gives
//           the business's Google review link. Then a finished job (report
//           sent or invoice paid) offers "Ask for a review", and Follow-ups
//           lists the clients finished in the last 14 days who have not been
//           asked. The text (with the link) opens in Messages or email.
// NOTHING IS SENT BY SCOPE. Each one opens the person's own Messages or
//           email app; they press send. Nothing happens by itself, and review
//           requests stay off until the owner switches them on. A client who
//           asked for no messages, or was offboarded, is never offered a
//           review request. A subcontractor is offered neither: messages to
//           the client are the business's to manage (v166).
// STORED    On the job, in its follow-up record (jobs.follow_up, migration
//           046, so it syncs with no new column):
//             followUp.ownMessages = [{ kind: 'on_my_way' | 'review',
//               at, via: 'text' | 'email' | 'copy' | 'skipped', by, etaAt? }]
//           the newest 20. It is the job's history of what was opened, shown
//           on the job and in the client's "Messages and calls".
//           The review link and switch: organisations.review_link and
//           review_requests_on (migration 073), or this device until then.
// EXPOSES   window.QuickTexts = { ownMessages, record, historyEntries,
//           renderJobRow, openComposer, ROW_ID }
//           window.OnMyWay = { canOffer, defaultMins, words, etaAt, open,
//           lastToday, CHOICES }
//           window.ReviewRequests = { settings, isOn, supported, cleanLink,
//           linkProblem, settingsSection, finishedAt, items, words, compose,
//           skip, isAsked, DAYS, STOP_SMS, STOP_EMAIL }
// DEPENDS   DB, ServiceReminders (contact, greeting, linkFor, openLink,
//           copyWords, optedOut), Org, Today (timeLabel), Availability
//           (travelMinutesBetween, optional), Common, VoiceTyping (optional).
// TESTS     tests/run-tests.js - "On my way (v228)", "Review requests (v228)".
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.QuickTexts) return;

  const DAY = 86400000;
  const LOG_MAX = 20;
  const ROW_ID = 'job-quick-texts';
  const PANEL_ID = 'quick-text-panel';
  const MAX_WORDS = 640;
  // v246 (audit PROD-8): a review request asks a client for something, so
  // it is a marketing message under the Spam Act and must carry a way to opt
  // out, exactly as Follow-up drafts does for the same message. The same
  // words as supabase/functions/_shared/followup-drafts.js STOP_SMS and
  // STOP_EMAIL (the suite checks they match). Added by Scope when the
  // message opens, never left to the box, so it cannot be typed away.
  const STOP_SMS = 'Reply STOP to opt out.';
  const STOP_EMAIL = 'If you would rather not get these messages, reply and let us know and we will stop.';

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const fu = (job) => (job && job.followUp && typeof job.followUp === 'object' ? job.followUp : {});
  const lower = (s) => String(s || '').toLowerCase();
  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  const SR = () => window.ServiceReminders || null;
  const isSub = () => !!(window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub());
  const onPc = () => !!(window.matchMedia && window.matchMedia('(min-width: 900px) and (pointer: fine)').matches);
  const org = () => (window.Org && typeof window.Org.get === 'function' ? window.Org.get() : {});
  const fmtDay = (ts) => new Date(ts).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  function timeLabel(ts) {
    if (window.Today && window.Today.timeLabel) return window.Today.timeLabel(ts);
    const d = new Date(ts);
    const h = d.getHours();
    const m = d.getMinutes();
    return `${h % 12 === 0 ? 12 : h % 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
  }
  const startOfDay = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const sameDay = (a, b) => startOfDay(a) === startOfDay(b);

  // Who is signed in, for "by" on the record ('' in the demo and the suite).
  function myEmail() {
    try {
      const u = window.Sync && typeof window.Sync.currentUser === 'function' ? window.Sync.currentUser() : null;
      return u && u.email ? lower(u.email) : '';
    } catch (e) { return ''; }
  }
  // "Sam", from the person's own details, else the team list.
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
  const bizName = () => (window.Org && window.Org.businessName ? window.Org.businessName() : '') || '';

  // The client's current details (the client record wins), as service
  // reminders read them: { phone, mobile, email }.
  function contactOf(job, client) {
    const S = SR();
    if (S && S.contact) return S.contact(job, client);
    const phone = String((client && client.phone) || (job && job.clientPhone) || '').trim();
    const email = String((client && client.email) || (job && job.clientEmail) || '').trim();
    const mobile = /^(?:\+?614|04)\d{8}$/.test(phone.replace(/[^\d+]/g, '')) ? phone : '';
    return { phone, mobile, email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '' };
  }
  function greetingFor(job, client) {
    const S = SR();
    if (S && S.greeting) return S.greeting(job, client);
    const first = String((client && client.name) || (job && job.name) || '').trim().split(/\s+/)[0];
    return first ? `Hi ${first}` : 'Hi there';
  }
  const nameOf = (job, client) => (client && window.Clients && window.Clients.labelFor ? window.Clients.labelFor(client) : '')
    || (job && (job.name || job.address)) || 'the client';

  // ---------- The job's record of what was opened ----------
  function ownMessages(job) {
    const list = fu(job).ownMessages;
    return Array.isArray(list) ? list.filter((e) => e && typeof e === 'object' && num(e.at) !== null) : [];
  }

  // Adds one entry to the job's record and saves it. Keeps the rest of the
  // follow-up record exactly as it was. Resolves to the saved job or null.
  async function record(jobId, entry) {
    const fresh = await window.DB.getJob(jobId);
    if (!fresh) return null;
    const f = { ...fu(fresh) };
    const list = ownMessages(fresh);
    const e = { kind: String(entry.kind || ''), at: num(entry.at) || Date.now(), via: String(entry.via || ''), by: myEmail() };
    if (num(entry.etaAt)) e.etaAt = entry.etaAt;
    list.push(e);
    f.ownMessages = list.slice(-LOG_MAX);
    const saved = await window.DB.updateJob(fresh.id, { followUp: f });
    document.dispatchEvent(new CustomEvent('scope-quick-texts', { detail: { jobId: fresh.id } }));
    return saved;
  }

  const VIA_WORDS = { text: 'Messages', email: 'email', copy: 'a copied text' };
  // For the client's "Messages and calls" (client-history.js).
  function historyEntries(job) {
    const out = [];
    for (const e of ownMessages(job)) {
      if (e.kind === 'on_my_way') {
        out.push({
          at: e.at, kind: 'text',
          title: e.via === 'copy' ? '"On my way" text copied to send' : '"On my way" text opened in Messages',
          detail: [num(e.etaAt) ? `Said about ${timeLabel(e.etaAt)}` : '', job.address].filter(Boolean).join(' · '),
          status: '',
        });
      } else if (e.kind === 'followup') {
        // v231: a follow-up draft opened from Follow-ups > Drafts
        // (followup-drafts.js).
        const what = { due: 'Follow-up', service: 'Service reminder', invoice: 'Invoice reminder' }[e.topic] || 'Follow-up';
        out.push({
          at: e.at, kind: 'text',
          title: e.via === 'copy' ? `${what} copied to send` : `${what} opened in ${VIA_WORDS[e.via] || 'Messages'}`,
          detail: job.address || '',
          status: '',
        });
      } else if (e.kind === 'booking_told') {
        // v234: "Client has been told" on a booking (booking-notice.js).
        out.push({
          at: e.at, kind: 'text',
          // v242: or by the owner bringing the booking in from a calendar.
          title: e.via === 'import' ? 'Marked as told of the booking (it was booked before Scope)' : 'Marked as told of the booking (by phone or in person)',
          detail: [num(e.forAt) ? `For ${new Date(e.forAt).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })} ${timeLabel(e.forAt)}` : '', job.address].filter(Boolean).join(' · '),
          status: '',
        });
      } else if (e.kind === 'review' && e.via !== 'skipped') {
        out.push({
          at: e.at, kind: 'text',
          title: e.via === 'copy' ? 'Review request copied to send' : `Review request opened in ${VIA_WORDS[e.via] || 'Messages'}`,
          detail: job.address || '',
          status: '',
        });
      }
    }
    return out;
  }

  // ---------- The text, shown before anything opens ----------
  // One panel for both: who it goes to, the words (to change if you like),
  // and the buttons that open Messages or email, or copy. `choices` adds the
  // "when will you get there" row. Resolves to how it went ('text', 'email',
  // 'copy') or null when closed.
  function make(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function openComposer(o) {
    const old = document.getElementById(PANEL_ID);
    if (old) { old.remove(); if (old.__resolve) old.__resolve(null); }
    return new Promise((resolve) => {
      const panel = make('section', 'modal');
      panel.id = PANEL_ID;
      panel.__resolve = resolve;
      const card = make('div', 'business-card quick-text-card');
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
      card.setAttribute('aria-labelledby', 'quick-text-title');
      const h = make('h2', '', o.title);
      h.id = 'quick-text-title';
      h.tabIndex = -1;
      card.appendChild(h);
      const to = [o.mobile, o.email].filter(Boolean).join(' · ');
      const toLine = make('p', 'business-hint quick-text-to', `To ${o.name}${to ? ': ' + to : ''}`);
      toLine.id = 'quick-text-to';
      card.appendChild(toLine);

      const box = make('textarea', 'quick-text-words');
      box.id = 'quick-text-words';
      box.rows = 5;
      box.maxLength = MAX_WORDS;
      box.value = o.text;

      // "Getting there in about": changes the time in the words. Words the
      // person changed keep their changes; only the time is swapped.
      let shownTime = o.timeWords || '';
      // v228 review (R2-4): the words as they started, kept in step with the
      // time picked, so Cancel (Back and Esc press it) can tell whether the
      // person changed them.
      let startedAs = box.value;
      if (o.choices) {
        const label = make('p', 'business-label quick-text-eta-label', 'Getting there in about');
        label.id = 'quick-text-eta-label';
        const row = make('div', 'quick-text-eta');
        row.id = 'quick-text-eta';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-labelledby', 'quick-text-eta-label');
        for (const mins of o.choices.list) {
          const b = make('button', 'quick-text-eta-btn', `${mins} min`);
          b.type = 'button';
          b.dataset.mins = String(mins);
          b.setAttribute('aria-pressed', String(mins === o.choices.picked));
          b.addEventListener('click', () => {
            row.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
            const next = o.choices.onPick(mins);
            if (next && next.timeWords && shownTime && box.value.includes(shownTime)) box.value = box.value.split(shownTime).join(next.timeWords);
            if (next && next.timeWords && shownTime && startedAs.includes(shownTime)) startedAs = startedAs.split(shownTime).join(next.timeWords);
            if (next && next.timeWords) shownTime = next.timeWords;
          });
          row.appendChild(b);
        }
        card.append(label, row);
        if (o.choices.note) {
          const note = make('p', 'business-hint quick-text-eta-note', o.choices.note);
          note.id = 'quick-text-eta-note';
          card.appendChild(note);
        }
      }

      const field = make('label', 'business-field quick-text-field');
      field.setAttribute('for', 'quick-text-words');
      field.appendChild(make('span', 'business-label', 'The message'));
      card.appendChild(field);
      card.appendChild(box);
      if (window.VoiceTyping) window.VoiceTyping.attach(box);
      // v246 (audit PROD-8): the opt-out line, said under the box (it is
      // added when the message opens), with what to do when a client
      // replies STOP to the person's own phone.
      if (o.stopLines) {
        // v246 review (R2-6): the line for each way it can go (a client
        // with a mobile and an email gets either, by the button tapped).
        const added = o.mobile && o.email
          ? `Scope adds a line at the end. By text: "${o.stopLines.text}" By email: "${o.stopLines.email}"`
          : `Scope adds this at the end: "${o.mobile ? o.stopLines.text : o.stopLines.email}"`;
        const stopNote = make('p', 'business-hint quick-text-stop',
          `${added} If they ask to stop${o.mobile ? ' (or reply STOP)' : ''}, open their job and turn automated messages off, so Scope does not message them again.`);
        stopNote.id = 'quick-text-stop';
        card.appendChild(stopNote);
      }
      const how = make('p', 'business-hint quick-text-how', o.how || 'Your Messages app opens with this filled in. Nothing is sent until you press send there.');
      card.appendChild(how);
      const err = make('p', 'two-step-error hidden');
      err.id = 'quick-text-error';
      err.setAttribute('role', 'alert');
      card.appendChild(err);

      const actions = make('div', 'quick-text-actions');
      let busy = false;
      const done = (value) => { panel.remove(); resolve(value); };
      const words = () => {
        const t = box.value.replace(/[ \t]+\n/g, '\n').trim();
        err.textContent = t ? '' : 'Write something to send first.';
        err.classList.toggle('hidden', !!t);
        return t;
      };
      const S = SR();
      // v246 (audit PROD-8): the opt-out line for the way it goes: a text
      // gets "Reply STOP", an email the reply-to-stop line, a copy the one
      // for the client's mobile (or email when there is none).
      const withStop = (t, via) => {
        if (!o.stopLines) return t;
        const line = via === 'email' || (via === 'copy' && !o.mobile) ? o.stopLines.email : o.stopLines.text;
        if (t.includes(line)) return t;
        return via === 'email' || (via === 'copy' && !o.mobile) ? `${t}\n\n${line}` : `${t} ${line}`;
      };
      const go = async (via) => {
        if (busy) return;
        const typed = words();
        if (!typed) return;
        const text = withStop(typed, via);
        busy = true;
        try {
          let result = '';
          if (via === 'copy') {
            // Straight from the tap: a phone only lets a page copy then.
            if (S && S.copyWords) await S.copyWords(text);
            result = 'copied';
          } else {
            const href = S && S.linkFor ? S.linkFor(via === 'email' ? 'email' : 'text', via === 'email' ? o.email : o.mobile, { text, subject: o.subject || '' }) : '';
            result = S && S.openLink ? S.openLink(href) : 'demo';
          }
          if (o.onOpened) await o.onOpened(via, text, result);
          done(via);
        } catch (e) {
          if (window.ErrorLog) window.ErrorLog.note(e, 'quick texts: open');
          err.textContent = 'That could not be opened. Copy the text instead.';
          err.classList.remove('hidden');
        } finally { busy = false; }
      };
      const btn = (text, cls, id, on) => {
        const b = make('button', `btn ${cls} full`, text);
        b.type = 'button';
        b.id = id;
        b.addEventListener('click', on);
        return b;
      };
      // The first button is the main one. On a phone: Messages (or email
      // with no mobile). On a PC an sms: link often opens nothing (as service
      // reminders found), so email or Copy text comes first there.
      const pc = onPc();
      const sms = o.mobile ? btn('Open in Messages', 'btn-secondary', 'quick-text-sms', () => go('text')) : null;
      const mail = o.email ? btn('Open in email', 'btn-secondary', 'quick-text-email', () => go('email')) : null;
      const copy = btn('Copy text', 'btn-secondary', 'quick-text-copy', () => go('copy'));
      let asking = false;
      const cancel = btn('Cancel', 'btn-secondary', 'quick-text-cancel', async () => {
        if (busy || asking) return;
        if (box.value !== startedAs && window.Common && window.Common.askConfirm) {
          asking = true;
          let leave = false;
          try {
            leave = await window.Common.askConfirm('Your changes to the message will be lost.',
              { title: 'Leave without sending?', okLabel: 'Leave', cancelLabel: 'Keep editing' });
          } finally { asking = false; }
          if (!leave) { box.focus(); return; }
        }
        done(null);
      });
      const order = (pc ? (o.preferCopyOnPc ? [copy, mail, sms] : [mail, copy, sms]) : [sms, mail, copy]).filter(Boolean);
      order[0].classList.replace('btn-secondary', 'btn-primary');
      order.forEach((b) => actions.appendChild(b));
      actions.appendChild(cancel);
      card.appendChild(actions);
      panel.appendChild(card);
      document.body.appendChild(panel);
      h.focus();
    });
  }

  // ---------- On my way ----------
  const CHOICES = [15, 30, 45, 60];
  const coordsOf = (j) => !!j && typeof j.addressLat === 'number' && typeof j.addressLng === 'number';

  // Offered for a job booked today, not started yet, with a mobile on file,
  // to the person doing it (anyone, with no sign-in), never a subcontractor.
  function canOffer(job, now, client) {
    if (!job || isSub()) return false;
    if (job.status && job.status !== 'new') return false;
    // Someone else's job (a team's "Everyone" day): they are the one driving.
    const me = window.Team && typeof window.Team.me === 'function' ? window.Team.me() : myEmail();
    if (me && job.assignedTo && lower(job.assignedTo) !== lower(me)) return false;
    const at = num(job.scheduledAt);
    if (!at || !sameDay(at, num(now) || Date.now())) return false;
    return !!contactOf(job, client).mobile;
  }

  // The starting guess: the drive from the job booked before this one today
  // (the same person's, with a team), rounded up to a choice. 30 minutes
  // when it cannot be worked out.
  function defaultMins(job, jobs) {
    const at = num(job && job.scheduledAt);
    const A = window.Availability;
    if (!at || !coordsOf(job) || !A || typeof A.travelMinutesBetween !== 'function') return { mins: 30, estimated: false };
    const from = startOfDay(at);
    const who = lower(job.assignedTo);
    const prev = (jobs || [])
      .filter((j) => j && j.id !== job.id && num(j.scheduledAt) !== null && j.scheduledAt >= from && j.scheduledAt < at
        && coordsOf(j) && (!who || !j.assignedTo || lower(j.assignedTo) === who))
      .sort((a, b) => b.scheduledAt - a.scheduledAt)[0];
    const est = prev ? A.travelMinutesBetween(prev, job) : null;
    if (est == null) return { mins: 30, estimated: false };
    return { mins: CHOICES.find((c) => c >= est) || 60, estimated: true, est, from: prev };
  }

  // Now plus the minutes, up to the next five minutes: "about 2:35pm".
  const FIVE = 5 * 60000;
  const etaAt = (mins, now) => Math.ceil(((num(now) || Date.now()) + mins * 60000) / FIVE) * FIVE;

  function words(job, client, eta) {
    const tech = myFirstName();
    const biz = bizName();
    const who = tech && biz ? `it's ${tech} from ${biz}` : (tech ? `it's ${tech}` : (biz ? `it's ${biz}` : ''));
    return `${greetingFor(job, client)}${who ? ', ' + who : ''}. I'm on my way and should be there about ${timeLabel(eta)}.`;
  }

  // The last "On my way" opened today, if any.
  function lastToday(job, now) {
    const t = num(now) || Date.now();
    return ownMessages(job).filter((e) => e.kind === 'on_my_way' && sameDay(e.at, t)).pop() || null;
  }

  let openingOmw = false;
  async function openOnMyWay(jobId, opts) {
    if (openingOmw) return null;
    openingOmw = true;
    try {
      const job = await window.DB.getJob(jobId);
      if (!job) return null;
      const client = job.clientId && window.DB.getClient ? await window.DB.getClient(job.clientId).catch(() => null) : null;
      const who = contactOf(job, client);
      if (!who.mobile) { toast('There is no mobile number for this client.'); return null; }
      const jobs = (opts && Array.isArray(opts.jobs)) ? opts.jobs : await window.DB.getJobs().catch(() => []);
      const guess = defaultMins(job, jobs);
      let picked = guess.mins;
      let eta = etaAt(picked);
      const note = guess.estimated
        ? `About ${guess.est} min drive from ${(guess.from && (guess.from.name || guess.from.address)) || 'the job before'}.`
        : '';
      // The guard is for the moment before the panel is up (a double tap);
      // once it is, the panel itself is under the finger.
      openingOmw = false;
      const via = await openComposer({
        title: 'On my way',
        name: nameOf(job, client),
        mobile: who.mobile,
        email: '',
        text: words(job, client, eta),
        timeWords: `about ${timeLabel(eta)}`,
        preferCopyOnPc: true,
        choices: {
          list: CHOICES,
          picked,
          note,
          onPick(mins) {
            picked = mins;
            eta = etaAt(mins);
            return { text: words(job, client, eta), timeWords: `about ${timeLabel(eta)}` };
          },
        },
        onOpened: async (how, text, result) => {
          await record(job.id, { kind: 'on_my_way', via: how === 'copy' ? 'copy' : 'text', etaAt: eta });
          if (how === 'copy') return; // copyWords said so
          toast(result === 'demo'
            ? 'Demo: your Messages app would open with this text. Nothing is sent from the demo.'
            : 'Messages is open with the text. Press send there.');
        },
      });
      return via;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'on my way');
      toast('That could not be opened. Try again.');
      return null;
    } finally {
      openingOmw = false;
    }
  }

  // ---------- Review requests: the owner's settings ----------
  // Its own key in the demo, so trying Settings there never touches the
  // owner's real choice kept on the same device.
  const DEVICE_KEY = 'scope.reviews.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  const DAYS = 14;
  // Asked once in this long per client, whichever job it was on.
  const ASKED_WITHIN_DAYS = 180;

  function cleanLink(v) {
    // v228 review (R1-4): "Https://" from a phone's auto-capitals is kept as
    // "https://", the only way the server's check (migration 073) takes it.
    const s = String(v == null ? '' : v).trim().replace(/^https:\/\//i, 'https://');
    return /^https:\/\/\S+$/.test(s) && s.length <= 500 ? s : '';
  }
  function linkProblem(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return '';
    if (/\s/.test(s)) return 'The review link has a space in it. Copy it again from Google.';
    if (!/^https:\/\//i.test(s)) return 'The review link should start with https://. Copy it again from Google.';
    if (s.length > 500) return 'That review link is too long. Copy the short one Google gives you.';
    return '';
  }
  // v228 review (R1-2): the device copy belongs to one business. Another
  // business signed in on the same phone never gets its link or its switch.
  const orgId = () => String(org().id || '');
  function deviceCopy() {
    try {
      const v = JSON.parse(localStorage.getItem(DEVICE_KEY) || 'null');
      if (!v || typeof v !== 'object') return null;
      const mine = String(v.org || '') === orgId() && (!!v.org || !!window.IS_DEMO || !!window.IS_TEST);
      return mine ? { on: v.on === true, link: cleanLink(v.link) } : null;
    } catch (e) { return null; }
  }
  function keepOnDevice(value) {
    try {
      if (value) localStorage.setItem(DEVICE_KEY, JSON.stringify({ on: value.on === true, link: cleanLink(value.link), org: orgId() }));
      else localStorage.removeItem(DEVICE_KEY);
      return true;
    } catch (e) { return false; }
  }
  // The server keeps them (migration 073), or this is the demo.
  const supported = () => !!window.IS_DEMO || !!org().reviewsSupported;

  // { on, link }: the business's once the server keeps them (v228 review,
  // R1-2: final, even off with no link), else this device's, else off.
  function settings() {
    const o = org();
    if (o.reviewsSupported) return { on: o.reviewRequestsOn === true, link: cleanLink(o.reviewLink) };
    return deviceCopy() || { on: false, link: '' };
  }
  const isOn = () => { if (isSub()) return false; const s = settings(); return s.on && !!s.link; };

  // A choice kept on the owner's device before the server had the columns
  // goes up once it does, by the owner's device. Tried once a visit.
  let sending = false;
  let triedSend = false;
  document.addEventListener('scope-org', () => {
    if (sending || triedSend || window.IS_DEMO || window.IS_TEST) return;
    const o = org();
    const kept = deviceCopy();
    if (!kept || !o.reviewsSupported) return;
    // v228 review (R1-2): the business has its own choice now. This
    // device's older copy is dropped, never sent over it later.
    if (o.reviewRequestsOn || cleanLink(o.reviewLink)) { keepOnDevice(null); return; }
    if (!window.Sync || typeof window.Sync.isAdmin !== 'function' || !window.Sync.isAdmin()) return;
    sending = true;
    triedSend = true;
    window.Org.save({ reviewRequestsOn: kept.on, reviewLink: kept.link })
      .then(() => { keepOnDevice(null); document.dispatchEvent(new Event('scope-reviews')); })
      .catch((e) => { if (window.ErrorLog) window.ErrorLog.note(e, 'review requests: send the device copy'); })
      .finally(() => { sending = false; });
  });

  // Settings > Review requests: the switch and the link. Saved with the rest
  // of Settings (app.js): value() goes into Org.save, and afterSave() keeps
  // it on this device while the server has no columns for it.
  function settingsSection() {
    const s = settings();
    const node = make('div', 'review-settings');
    node.appendChild(make('h3', 'business-subhead', 'Review requests'));
    node.appendChild(make('p', 'business-hint',
      'When this is on, a finished job (report sent or invoice paid) offers "Ask for a review", and Follow-ups lists the clients finished in the last 14 days. '
      + 'Each one opens your own Messages or email with the words and your link filled in. Nothing is sent by itself. '
      + 'Clients who asked for no messages are left out.'));
    const toggle = make('label', 'business-toggle');
    const box = make('input');
    box.type = 'checkbox';
    box.id = 'business-reviews-on';
    box.checked = !!s.on;
    toggle.append(box, document.createTextNode(' Suggest asking finished clients for a review'));
    node.appendChild(toggle);
    const field = make('label', 'business-field');
    field.appendChild(make('span', 'business-label', 'Your Google review link'));
    const input = make('input');
    input.type = 'url';
    input.id = 'business-review-link';
    input.inputMode = 'url';
    input.autocapitalize = 'none';
    input.spellcheck = false;
    input.maxLength = 500;
    input.placeholder = 'https://g.page/r/…/review';
    input.value = s.link || '';
    field.appendChild(input);
    node.appendChild(field);
    node.appendChild(make('p', 'business-hint',
      'In your Google Business Profile, tap "Ask for reviews" (or "Get more reviews") and copy the link it gives you.'));
    if (!supported()) {
      const note = make('p', 'business-hint review-device-note', 'Kept on this device until Scope’s server has its next update. Then everyone in the business gets the suggestions.');
      note.id = 'business-reviews-device-note';
      node.appendChild(note);
    }
    // v228 review (R1-4): a good link is saved as cleanLink makes it
    // ("Https://" as "https://"), which the server's check always takes.
    const value = () => ({ reviewRequestsOn: box.checked, reviewLink: cleanLink(input.value) || input.value.trim() });
    const problem = () => {
      const v = value();
      const bad = linkProblem(v.reviewLink);
      if (bad) return bad;
      if (v.reviewRequestsOn && !cleanLink(v.reviewLink)) return 'Add your Google review link, or turn review requests off.';
      return '';
    };
    const afterSave = () => {
      const v = value();
      if (supported()) keepOnDevice(null);
      else keepOnDevice({ on: v.reviewRequestsOn, link: v.reviewLink });
      document.dispatchEvent(new Event('scope-reviews'));
    };
    return { node, value, problem, afterSave };
  }

  // ---------- Review requests: who to ask ----------
  const msOf = (v) => (typeof v === 'number' ? v : (typeof v === 'string' && v ? Date.parse(v) : NaN));
  // "2024-03-01" as that day's local midnight, or NaN.
  function localDayMs(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN;
  }
  // When the job was finished, as far as asking for a review goes: the
  // report sent, or an invoice paid, whichever came last. null: not yet.
  function finishedAt(job, report, invoices) {
    let at = null;
    const sent = report && report.jobId === job.id ? num(report.emailedAt) : null;
    if (sent) at = sent;
    const I = window.Invoicing;
    for (const inv of invoices || []) {
      if (!inv || inv.jobId !== job.id) continue;
      const paid = I && I.isPaid ? I.isPaid(inv) : !!inv.paidAt;
      if (!paid) continue;
      let t = msOf(inv.paidAt);
      // v228 review (R2-2): paid in Xero with no paid date kept. Never the
      // row's last change (updatedAt): any touch made an invoice paid years
      // ago read as "paid today" and put the client on the list. Its issue
      // date instead, which never moves (a paid invoice was issued first).
      if (!Number.isFinite(t)) t = localDayMs(inv.issueDate);
      if (!Number.isFinite(t)) t = num(inv.createdAt);
      if (Number.isFinite(t) && (at === null || t > at)) at = t;
    }
    return at;
  }
  const isAsked = (job) => ownMessages(job).some((e) => e.kind === 'review');
  const tail = (p) => String(p || '').replace(/\D/g, '').slice(-9);
  // Asked lately on any job of the same client (or the same mobile).
  function askedLately(job, jobs, client, now) {
    const since = now - ASKED_WITHIN_DAYS * DAY;
    const mine = tail((client && client.phone) || job.clientPhone);
    return (jobs || []).some((j) => j && (j.id === job.id
      || (job.clientId && j.clientId === job.clientId)
      || (mine.length === 9 && tail(j.clientPhone) === mine))
      && ownMessages(j).some((e) => e.kind === 'review' && e.at >= since));
  }
  // Never to a client who asked for no messages, was offboarded, or whose
  // follow-ups were stopped.
  function blocked(job, jobs, client) {
    if (client && client.archivedAt) return true;
    if (fu(job).stoppedAt) return true;
    const S = SR();
    return !!(S && S.optedOut ? S.optedOut(job, jobs, client) : job.commsOptOut);
  }

  // The jobs finished in the last 14 days whose client has not been asked,
  // newest first, one per client.
  function items(jobs, clients, reports, invoices, now) {
    const t = num(now) || Date.now();
    const all = jobs || [];
    const byClient = new Map((clients || []).map((c) => [c.id, c]));
    const reportOf = new Map((reports || []).filter(Boolean).map((r) => [r.jobId, r]));
    const invoicesOf = new Map();
    for (const inv of invoices || []) {
      if (!inv || !inv.jobId) continue;
      if (!invoicesOf.has(inv.jobId)) invoicesOf.set(inv.jobId, []);
      invoicesOf.get(inv.jobId).push(inv);
    }
    const out = [];
    const seen = new Set();
    const candidates = [];
    for (const job of all) {
      if (!job || isAsked(job)) continue;
      const at = finishedAt(job, reportOf.get(job.id), invoicesOf.get(job.id));
      if (at === null || at > t + DAY || t - at > DAYS * DAY) continue;
      candidates.push({ job, at });
    }
    candidates.sort((a, b) => b.at - a.at);
    for (const { job, at } of candidates) {
      const client = job.clientId ? byClient.get(job.clientId) || null : null;
      if (blocked(job, all, client) || askedLately(job, all, client, t)) continue;
      const who = contactOf(job, client);
      if (!who.mobile && !who.email) continue;
      const key = job.clientId || tail(who.mobile) || lower(who.email);
      if (seen.has(key)) continue;
      seen.add(key);
      const report = reportOf.get(job.id);
      out.push({
        kind: 'review', job, client, finishedAt: at,
        how: report && num(report.emailedAt) === at ? 'report' : 'paid',
        mobile: who.mobile, email: who.email,
      });
    }
    return out;
  }

  function reviewWords(job, client, link) {
    const tech = myFirstName();
    const biz = bizName();
    const who = tech && biz ? `it's ${tech} from ${biz}` : (tech ? `it's ${tech}` : (biz ? `it's ${biz}` : ''));
    return `${greetingFor(job, client)}${who ? ', ' + who : ''}. Thanks for having us out. `
      + 'If you were happy with the job, would you mind leaving us a quick Google review? '
      + `${link} Thank you!`;
  }

  // Opens the text for one job's client. Resolves to how it went, or null.
  let composingReview = false;
  async function compose(jobId) {
    if (composingReview) return null;
    composingReview = true;
    try {
      const s = settings();
      if (!isOn()) { toast('Review requests are off. The owner turns them on in Settings.'); return null; }
      const job = await window.DB.getJob(jobId);
      if (!job) return null;
      const client = job.clientId && window.DB.getClient ? await window.DB.getClient(job.clientId).catch(() => null) : null;
      const jobs = await window.DB.getJobs().catch(() => []);
      let stop = blocked(job, jobs, client);
      if (!stop && typeof window.numberOptOutFor === 'function') {
        stop = !!(await window.numberOptOutFor({ ...job, clientPhone: (client && client.phone) || job.clientPhone }).catch(() => null));
      }
      if (stop) { toast('This client asked not to get messages, so no review request.'); return null; }
      const who = contactOf(job, client);
      if (!who.mobile && !who.email) { toast('There is no mobile or email for this client.'); return null; }
      const biz = bizName();
      // v246 (audit PROD-8): a marketing message must say who it is from.
      if (!biz) { toast('Add your business name in Settings > Business details first, so the client knows who is asking.'); return null; }
      composingReview = false; // as for On my way: the panel is up now
      return await openComposer({
        title: 'Ask for a review',
        name: nameOf(job, client),
        mobile: who.mobile,
        email: who.email,
        text: reviewWords(job, client, s.link),
        subject: biz ? `A quick favour from ${biz}` : 'A quick favour',
        stopLines: { text: STOP_SMS, email: STOP_EMAIL },
        how: `Your ${who.mobile ? 'Messages' : 'email'} app opens with this filled in, and it is marked as asked. Nothing is sent until you press send there.`,
        onOpened: async (how, text, result) => {
          await record(job.id, { kind: 'review', via: how });
          if (how === 'copy') return;
          toast(result === 'demo'
            ? `Demo: your ${how === 'email' ? 'email' : 'Messages'} app would open with this text. Nothing is sent from the demo.`
            : `Marked as asked. Press send in ${how === 'email' ? 'your email' : 'Messages'}.`);
        },
      });
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'review request');
      toast('That could not be opened. Try again.');
      return null;
    } finally {
      composingReview = false;
    }
  }

  // "Not this one": off the list without a message.
  async function skip(jobId) {
    const saved = await record(jobId, { kind: 'review', via: 'skipped' });
    if (saved) toast('Taken off the list. Nothing was sent.');
    return !!saved;
  }

  // ---------- The line on the job screen ----------
  // Under the client's details: "On my way" for a job booked today, and
  // "Ask for a review" once the job is finished. Nothing when neither fits.
  let rowTicket = 0;
  let rowJobId = null;
  let rowOpts = null;
  async function renderJobRow(job, opts) {
    const ticket = ++rowTicket;
    const host = document.querySelector('#view-job .content');
    const drop = () => { const old = document.getElementById(ROW_ID); if (old) old.remove(); };
    rowJobId = job ? job.id : null;
    rowOpts = opts || null;
    if (!host || !job || isSub() || (opts && opts.canEdit === false)) { drop(); return null; }
    const now = Date.now();
    const client = job.clientId && window.DB.getClient ? await window.DB.getClient(job.clientId).catch(() => null) : null;
    let review = null;
    if (isOn()) {
      const [report, invoices, jobs] = await Promise.all([
        window.DB.getReport ? window.DB.getReport(job.id).catch(() => null) : null,
        window.DB.getInvoicesForJob ? window.DB.getInvoicesForJob(job.id).catch(() => []) : [],
        window.DB.getJobs().catch(() => []),
      ]);
      const at = finishedAt(job, report, invoices);
      const who = contactOf(job, client);
      if (at !== null && (who.mobile || who.email) && !blocked(job, jobs, client)) {
        review = { asked: ownMessages(job).filter((e) => e.kind === 'review').pop() || null };
      }
    }
    if (ticket !== rowTicket) return null;
    const omw = canOffer(job, now, client);
    if (!omw && !review) { drop(); return null; }

    const row = make('div', 'card job-quick-texts');
    row.id = ROW_ID;
    if (omw) {
      const line = make('div', 'quick-text-line');
      const b = make('button', 'btn btn-outline quick-text-btn', 'On my way');
      b.type = 'button';
      b.id = 'job-on-my-way';
      b.setAttribute('aria-label', `On my way: text ${nameOf(job, client)} when you will get there`);
      b.addEventListener('click', () => openOnMyWay(job.id));
      line.appendChild(b);
      const last = lastToday(job, now);
      if (last) {
        line.appendChild(make('p', 'quick-text-state', last.via === 'copy'
          ? `Text copied at ${timeLabel(last.at)}${num(last.etaAt) ? `, saying about ${timeLabel(last.etaAt)}` : ''}.`
          : `Opened in Messages at ${timeLabel(last.at)}${num(last.etaAt) ? `, saying about ${timeLabel(last.etaAt)}` : ''}.`));
      }
      row.appendChild(line);
    }
    if (review) {
      const line = make('div', 'quick-text-line');
      const asked = review.asked;
      if (asked) {
        line.appendChild(make('p', 'quick-text-state', asked.via === 'skipped'
          ? `Left off the review list on ${fmtDay(asked.at)}.`
          : `Review request ${asked.via === 'copy' ? 'copied' : `opened in ${VIA_WORDS[asked.via] || 'Messages'}`} on ${fmtDay(asked.at)}.`));
      }
      const b = make('button', `btn ${asked ? 'btn-secondary' : 'btn-outline'} quick-text-btn`, asked ? 'Ask for a review again' : 'Ask for a review');
      b.type = 'button';
      b.id = 'job-ask-review';
      b.addEventListener('click', () => compose(job.id));
      line.appendChild(b);
      row.appendChild(line);
    }
    const old = document.getElementById(ROW_ID);
    if (old) old.replaceWith(row);
    else {
      const card = document.getElementById('job-details-card');
      if (card && card.parentNode === host) card.insertAdjacentElement('afterend', row);
      else host.appendChild(row);
    }
    return row;
  }

  // Drawn again on the job after something was opened, and when the owner's
  // settings change.
  async function redrawRow() {
    const view = document.getElementById('view-job');
    if (!rowJobId || !view || view.classList.contains('hidden')) return;
    const job = await window.DB.getJob(rowJobId).catch(() => null);
    if (job) renderJobRow(job, rowOpts);
  }
  document.addEventListener('scope-quick-texts', redrawRow);
  document.addEventListener('scope-reviews', redrawRow);

  window.QuickTexts = { ownMessages, record, historyEntries, renderJobRow, openComposer, ROW_ID };
  window.OnMyWay = { canOffer, defaultMins, words, etaAt, open: openOnMyWay, lastToday, CHOICES };
  window.ReviewRequests = {
    settings, isOn, supported, cleanLink, linkProblem, settingsSection, finishedAt, items,
    words: reviewWords, compose, skip, isAsked, DAYS, STOP_SMS, STOP_EMAIL,
    // The suite only: forget this device's copy.
    _clearDevice() { keepOnDevice(null); },
  };
})();
