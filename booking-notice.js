// Booking notice (v149) — "Send client booking details?"
//
// WHY THIS EXISTS
// A booking used to email the client the moment a new job was saved with a
// time, and a job booked from the diary emailed nobody at all. Tal's rule
// (16 Nov 2026): never email a client straight away, because part of the job
// may have been entered wrongly, and never let the email be forgotten either.
//
// So every booking asks one question with three answers:
//   Yes, send it          the confirmation goes now
//   Not yet               nothing goes; the job keeps saying so until it does
//   Let me change details opens the job's details to fix first
//
// "Not forgotten" does not depend on the question being answered. A job with
// a time ahead whose confirmation has not gone for THAT time (the server
// stamps confirmationSentForAt with the appointment it wrote about) shows a
// reminder on the job and a mark in the diary, however it came to be booked:
// the diary, the assistant, a rebooking, or a changed time.
//
// This file sends nothing. Sending is app.js confirmBookingByEmail, which
// hands a job id to the server (comms.js); the server holds the address and
// decides whether the client may be emailed at all.
//
// v234 "Client has been told": for a booking made by phone or in person.
// The reminder offers it beside "Send booking details". After a question it
// records, on the job's follow-up record (jobs.follow_up, migration 046, so
// it syncs with no new column):
//   followUp.clientToldForAt = the booking time they were told about
//   followUp.ownMessages += { kind: 'booking_told', via: 'phone', at, by,
//                             forAt } (the job's history, quick-texts.js)
// Told for THAT time: the reminder goes, and the client page
// (portal.html?c=, _shared/client-links.js) shows the visit. A time changed
// afterwards needs telling again. Nothing is sent to anyone.
//
// v234 review: the booking question offers "They already know (told by
// phone)" too (R3-6), and a client with automated messages off still gets
// the "Client has been told" button on the job (R3-2). Nothing is sent.
//
// v235 (Tal, 17 Dec 2026: "yes to 17"): ONE rule for "the client knows this
// time" (knowsTime below): a booking confirmation or a day-before reminder
// the server sent for THIS start, or the office's "Client has been told" for
// THIS start. The diary's "client not told yet" mark and the job's reminder
// (needsSending) and the "Client has been told" button (needsTelling) both
// ask it, so they never disagree. A booking moved after any of them needs
// telling again. (The client page, _shared/client-links.js toldOfVisit,
// counts the same three, plus the client's own acceptance of the inspection
// agreement for that start, which the app does not hold.) Before v235 the
// reminder did not count a day-before reminder. Route planning (routing.js
// hasBeenTold) asks something else: was the client told ANY time (the
// office's mark counts from v235), because moving them is a phone call even
// when the time they were told is an old one (v235 review, R1-1). v235
// review (R2-2): offer() does not ask about a time the client already knows.
//
// EXPOSES: window.BookingNotice = { needsSending, needsTelling, summaryLines,
//          ask, offer, renderReminder, toldFor, markTold, knowsTime }
(() => {
  'use strict';

  const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function hasEmail(job) {
    return !!(job && EMAIL_SHAPE.test(String(job.clientEmail || '').trim()));
  }

  // v234: the booking time the office marked the client as told about, or
  // null.
  function toldFor(job) {
    const f = job && job.followUp && typeof job.followUp === 'object' ? job.followUp : null;
    const at = f ? Number(f.clientToldForAt) : NaN;
    return Number.isFinite(at) && at > 0 ? at : null;
  }

  // v235: whether the client knows the booking AS IT NOW STANDS (see the top
  // of this file). Every proof names the start it was about.
  function knowsTime(job) {
    const at = job ? Number(job.scheduledAt) : NaN;
    if (!Number.isFinite(at) || at <= 0) return false;
    const same = (v) => v != null && v !== '' && Number(v) === at;
    return same(job.confirmationSentForAt) || same(job.dayBeforeSentForAt) || toldFor(job) === at;
  }

  // Whether this job has an appointment ahead that the client has not been
  // sent. A client who turned automated messages off is never chased. v234:
  // nor one the office marked as told about this time. v235: nor one whose
  // day-before reminder went for this time (knowsTime).
  function needsSending(job, now) {
    if (!job || !job.scheduledAt) return false;
    if (job.status === 'completed' || job.commsOptOut) return false;
    if (job.scheduledAt <= (typeof now === 'number' ? now : Date.now())) return false;
    return !knowsTime(job);
  }

  function myEmail() {
    try {
      const u = window.Sync && typeof window.Sync.currentUser === 'function' ? window.Sync.currentUser() : null;
      return u && u.email ? String(u.email).trim().toLowerCase() : '';
    } catch (e) { return ''; }
  }

  // v234 review (R3-2): whether the office could still mark this booking as
  // told. Unlike needsSending, also for a client who turned automated
  // messages off (they are never chased, but the office still phones them,
  // and their client page shows a visit only once they were told).
  function needsTelling(job, now) {
    if (!job || !job.scheduledAt || job.status === 'completed') return false;
    if (job.scheduledAt <= (typeof now === 'number' ? now : Date.now())) return false;
    return !knowsTime(job);
  }

  // v234: records that the client has been told about the booking as it now
  // stands (by phone or in person). Read fresh, so nothing else on the
  // follow-up record is lost, and only for the time the job has NOW: a job
  // moved meanwhile is not marked. Resolves to the saved job, or null.
  async function markTold(jobId, forAt, now) {
    const fresh = await window.DB.getJob(jobId);
    if (!fresh || !fresh.scheduledAt || fresh.scheduledAt !== forAt) return null;
    const f = { ...(fresh.followUp && typeof fresh.followUp === 'object' ? fresh.followUp : {}) };
    const at = typeof now === 'number' ? now : Date.now();
    const list = (Array.isArray(f.ownMessages) ? f.ownMessages : []).filter((e) => e && typeof e === 'object');
    list.push({ kind: 'booking_told', via: 'phone', at, by: myEmail(), forAt });
    f.ownMessages = list.slice(-20);
    f.clientToldForAt = forAt;
    const saved = await window.DB.updateJob(fresh.id, { followUp: f });
    document.dispatchEvent(new CustomEvent('scope-quick-texts', { detail: { jobId: fresh.id } }));
    return saved || null;
  }

  function fmtWhen(ts) {
    const d = new Date(ts);
    const day = d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const time = d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
    return `${day} at ${time}`;
  }

  // What the technician checks before saying yes: exactly the facts the
  // client is about to be told, and where they are going.
  function summaryLines(job) {
    return [
      ['Client', job.name || 'No name'],
      ['Email', hasEmail(job) ? String(job.clientEmail).trim() : 'No email address on this job'],
      ['When', job.scheduledAt ? fmtWhen(job.scheduledAt) : 'No time booked'],
      ['Where', job.address || 'No address on this job'],
    ];
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  // The question. Resolves 'send', 'later', 'edit' or (v234 review, R3-6)
  // 'told': booked by phone, they already know. Own DOM, like
  // dialog.js, so it works whichever index.html the device has cached.
  function ask(job) {
    return new Promise((resolve) => {
      const overlay = el('div', 'modal app-dialog booking-notice');
      const card = el('div', 'app-dialog-card');
      overlay.appendChild(card);
      const canSend = hasEmail(job);
      card.appendChild(el('h2', 'app-dialog-title', canSend ? 'Send client booking details?' : 'No email address for this client'));
      card.appendChild(el('p', 'app-dialog-message', canSend
        ? 'Check these are right first. This is what the client will be told.'
        : 'The booking is saved, but there is nowhere to send the details. Add the client’s email, or leave it for now.'));
      const list = el('dl', 'booking-notice-facts');
      for (const [label, value] of summaryLines(job)) {
        list.appendChild(el('dt', null, label));
        list.appendChild(el('dd', null, value));
      }
      card.appendChild(list);

      const row = el('div', 'booking-notice-actions');
      let answered = false;
      const done = (choice) => {
        if (answered) return;
        answered = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        // The job screen is under the finger now (dialog.js).
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        resolve(choice);
      };
      // Back (nav-history.js) and Esc: "not yet", the safe answer.
      overlay.__dismiss = () => done('later');
      function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); done('later'); } }
      const add = (label, cls, choice) => {
        const b = el('button', cls, label);
        b.type = 'button';
        b.dataset.choice = choice;
        b.addEventListener('click', () => done(choice));
        row.appendChild(b);
        return b;
      };
      let first;
      if (canSend) {
        // The safe answer is the big one, first and focused (v163): in the
        // usability test a thumb-slip after dragging a booking would have
        // emailed the client. Sending is one deliberate tap away, and the
        // job keeps reminding until it is done, so nothing is forgotten.
        first = add('Not yet', 'btn btn-primary full', 'later');
        add('They already know (told by phone)', 'btn btn-outline full booking-told', 'told');
        add('Let me change the details', 'btn btn-outline full', 'edit');
        add('Yes, send it to the client', 'btn btn-outline full booking-send', 'send');
      } else {
        first = add('Add the email', 'btn btn-primary full', 'edit');
        add('They already know (told by phone)', 'btn btn-outline full booking-told', 'told');
        add('Not now', 'btn btn-outline full', 'later');
      }
      card.appendChild(row);
      // Tapping outside is "not yet": the safe answer, and it leaves the reminder.
      overlay.addEventListener('click', (e) => { if (e.target === overlay) done('later'); });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(overlay);
      // v211 (button-mash run): the second tap of a double tap on Create Job
      // landed on "Yes, send it to the client", the bottom button, where
      // Create Job had been. A tap there straight after it opens is dropped.
      if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(overlay);
      try { first.focus(); } catch (e) { /* focus is a nicety */ }
    });
  }

  function say(text) {
    if (window.Common && window.Common.toast) window.Common.toast(text);
  }

  // Ask, then do what was answered. `deps` exists so the suite can watch
  // what would be sent without anything being able to reach a client.
  async function offer(job, opts) {
    const o = opts || {};
    if (!job || !job.scheduledAt) return 'none';
    if (job.commsOptOut) return 'none';
    // Back-filling a day that has been: nobody needs telling.
    if (job.scheduledAt <= Date.now()) return 'none';
    // v235 review (R2-2): moved back to a time the client already knows
    // (sent, or told by phone): nothing to ask, and nothing to remind.
    if (knowsTime(job)) return 'none';
    // The suite books hundreds of jobs; only a test that hands in its own
    // `send` is asking to see the question.
    if (window.IS_TEST && !o.send) return 'none';
    const send = o.send || window.confirmBookingByEmail;
    const openJob = o.openJob || window.showJobViewById;
    const choice = await ask(job);
    if (choice === 'send') {
      if (typeof send !== 'function') { say('Not sent: this copy of Scope cannot send email.'); return choice; }
      await send(job, { agreement: !!o.agreement });
    } else if (choice === 'told') {
      // v234 review (R3-6): answered now, by the person who told them.
      // Nothing is sent; the time is the one shown in the question.
      let saved = null;
      try { saved = await markTold(job.id, job.scheduledAt); } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'booking: client told');
      }
      say(saved ? 'Noted: the client has been told about this booking. Nothing was sent.' : 'Not noted: the booking time changed. Look at the job again.');
    } else if (choice === 'edit') {
      if (typeof openJob === 'function') await openJob(job.id);
      const editBtn = document.getElementById('job-details-edit-btn');
      if (editBtn) editBtn.click();
      // v210 review (seen along the way): with no email on the job the
      // button reads "Add the email", so the toast names that one.
      say(hasEmail(job)
        ? 'Nothing sent. Fix the details, then tap “Send booking details” on the job.'
        : 'Nothing sent. Add the client’s email, then tap “Send booking details” on the job.');
    } else {
      say('Nothing sent to the client. The job will keep reminding you until it is.');
    }
    return choice;
  }

  // The reminder on the job screen: there until the confirmation has gone
  // for the time now booked.
  function renderReminder(job, opts) {
    const o = opts || {};
    const existing = document.getElementById('booking-notice-row');
    if (existing) existing.remove();
    // v234 review (R3-2): automated messages off: nothing to send, but the
    // office can still note they told the client (phone, in person).
    const tellOnly = !needsSending(job, o.now) && !!job && !!job.commsOptOut && needsTelling(job, o.now);
    if (!needsSending(job, o.now) && !tellOnly) return null;
    const anchor = o.anchor || document.getElementById('job-comms-row') || document.getElementById('job-subtitle');
    if (!anchor || !anchor.parentNode) return null;
    const row = el('div', `booking-notice-row${tellOnly ? ' booking-notice-tell-only' : ''}`);
    row.id = 'booking-notice-row';
    row.appendChild(el('span', 'booking-notice-text', tellOnly
      ? 'Automated messages are off for this client. Nothing is sent to them.'
      : hasEmail(job)
        ? 'Booking details have not been sent to the client.'
        : 'Booking details not sent: no client email on this job.'));
    if (!tellOnly) {
      const b = el('button', 'btn btn-outline booking-notice-send', hasEmail(job) ? 'Send booking details' : 'Add the email');
      b.type = 'button';
      b.disabled = o.canEdit === false;
      b.addEventListener('click', async () => {
        await offer(job, o);
        if (typeof o.after === 'function') o.after();
      });
      row.appendChild(b);
    }
    // v234: a booking made by phone or in person: the client already knows.
    const told = el('button', 'btn btn-outline booking-notice-told', 'Client has been told');
    told.type = 'button';
    told.disabled = o.canEdit === false;
    let telling = false;
    told.addEventListener('click', async () => {
      if (telling) return;
      telling = true;
      try {
        const forAt = job.scheduledAt;
        const ask2 = window.Common && window.Common.askConfirm;
        const yes = ask2 ? await ask2(`Only if you have told them yourself, by phone or in person, that you are coming ${fmtWhen(forAt)}. Nothing is sent to them. Their client page will show this visit.`,
          { title: 'Has the client been told?', okLabel: 'Yes, they know', cancelLabel: 'Not yet' }) : true;
        if (!yes) return;
        const saved = await markTold(job.id, forAt);
        say(saved ? 'Noted: the client has been told about this booking.' : 'Not noted: the booking time changed. Look at the job again.');
        if (typeof o.after === 'function') await o.after();
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'booking: client told');
        say('Could not note that. Try again.');
      } finally { telling = false; }
    });
    row.appendChild(told);
    anchor.parentNode.insertBefore(row, anchor.nextSibling);
    return row;
  }

  window.BookingNotice = { needsSending, needsTelling, summaryLines, ask, offer, renderReminder, toldFor, markTold, knowsTime };
})();
