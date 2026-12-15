// ---------------------------------------------------------------------------
// job-details.js - the "who and where" card at the top of a job: one-tap Call,
// Directions, and an Edit form for the client's name, address, phone, email and
// notes.
//
// PURPOSE   Before this existed a job's name, address, phone and email could
//           never be corrected after creation, and nothing on the job screen
//           could be tapped to ring the client or open the map. A mistyped
//           phone number meant reminders going to a stranger, with no fix
//           except deleting the job.
// EXPOSES   window.JobDetails = { LIMITS, clean, validate, validateField,
//           changesFor, clientUpdateFor, offerClientUpdate, telHref,
//           directionsUrl, render, leave, subNotesLine }
// DEPENDS   DB (updateJob), HtmlSafe (not needed: all text uses textContent).
// TOUCHES   IndexedDB jobs store through DB.updateJob only.
// TESTS     tests/run-tests.js - "Job details" group.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  // Upper bounds on what one text box may hold. Nothing legitimate is longer, and
  // an unbounded box lets a paste of a whole document into "phone" through.
  const LIMITS = { name: 120, address: 200, phone: 20, email: 120, notes: 2000, extra: 800 };

  const str = (v) => String(v == null ? '' : v);

  // Trim, collapse stray whitespace in single-line fields, and cut to the limit.
  function clean(values) {
    const v = values || {};
    const oneLine = (x, max) => str(x).replace(/\s+/g, ' ').trim().slice(0, max);
    return {
      name: oneLine(v.name, LIMITS.name),
      address: oneLine(v.address, LIMITS.address),
      phone: oneLine(v.phone, LIMITS.phone),
      email: oneLine(v.email, LIMITS.email),
      notes: str(v.notes).trim().slice(0, LIMITS.notes),
    };
  }

  // Returns a sentence for the technician, or null when the values may be saved.
  // Deliberately lenient about phone and email shape: a technician typing at a
  // job site is better served by being warned about an obvious slip than by
  // being blocked by a strict rule, and the server re-validates before any
  // message is sent.
  // The first problem, and which box it is in: { field, message }, or null.
  function validateField(values) {
    const v = clean(values);
    if (!v.name) return { field: 'name', message: 'Enter a job name.' };
    if (v.phone && v.phone.replace(/\D/g, '').length < 6) {
      return { field: 'phone', message: 'That phone number looks too short. Check it, or clear it.' };
    }
    if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) {
      return { field: 'email', message: 'That email address does not look right. Check it, or clear it.' };
    }
    const extra = extraProblem(values && values.extra, v.email);
    if (extra) return { field: 'extra', message: extra };
    return null;
  }

  // "Also send the report to" (v212): up to three more addresses for this
  // job's report and invoice, typed with ; or , between them. The office
  // enters an agent's email here at booking; the send sheet then has it
  // filled in. Checked with the same rules the send sheet and the server use
  // (supabase/functions/_shared/send-recipients.js, through SendSheet), or a
  // plain shape check in the moment before those have loaded.
  const rulesNow = () => (window.SendSheet && window.SendSheet.rules ? window.SendSheet.rules() : null);
  function extraParts(text) {
    const R = rulesNow();
    return R ? R.splitAddresses(str(text)) : str(text).split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
  }
  // The client's own address does not count toward the three (v212 review):
  // it is dropped from the list anyway (extraList), so "the client and three
  // others" is three extra addresses.
  function extraProblem(text, clientEmail) {
    if (!str(text).trim()) return null;
    const R = rulesNow();
    const parts = extraParts(text);
    const bad = parts.find((p) => !(R ? R.isEmail(p) : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p)));
    if (bad) return `"${bad}" is not a complete email address. Check it, or remove it.`;
    const max = R ? R.MAX_EXTRA : 3;
    const client = str(clientEmail).trim().toLowerCase();
    if (new Set(parts.map((p) => p.toLowerCase()).filter((p) => p !== client)).size > max) return `Up to ${max} extra addresses. Remove one.`;
    return null;
  }
  // The list to keep on the job: one of each, at most three, never the
  // client's own address.
  function extraList(text, clientEmail) {
    const R = rulesNow();
    if (R) return R.cleanList(str(text), clientEmail);
    const seen = new Set([str(clientEmail).trim().toLowerCase()]);
    return extraParts(text).filter((p) => { const k = p.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 3);
  }
  function validate(values) {
    const problem = validateField(values);
    return problem ? problem.message : null;
  }

  // What to write to the job: only the boxes changed since the form opened
  // with `job` (v211, button-mash M16). Sending all five wrote the form's old
  // copy over anything saved meanwhile (another tab, a sync pull): saving a
  // new phone number blanked notes saved elsewhere. A changed address clears
  // the saved map position: keeping coordinates that belong to the OLD
  // address would route and schedule the technician to the wrong place while
  // the screen shows the new one.
  const FIELD_KEYS = { name: 'name', address: 'address', phone: 'clientPhone', email: 'clientEmail', notes: 'notes' };
  function changesFor(job, values) {
    const v = clean(values);
    const j = job || {};
    const was = clean({ name: j.name, address: j.address, phone: j.clientPhone, email: j.clientEmail, notes: j.notes });
    const out = {};
    for (const [box, key] of Object.entries(FIELD_KEYS)) if (v[box] !== was[box]) out[key] = v[box];
    if ('address' in out) {
      out.addressLat = null;
      out.addressLng = null;
    }
    // v212: only when the form has the box, and only when the list changed.
    // A job that never had one, left blank, stays without one.
    if (values && 'extra' in values) {
      const next = extraList(values.extra, 'clientEmail' in out ? out.clientEmail : j.clientEmail);
      const had = Array.isArray(j.extraEmails) ? j.extraEmails : null;
      const same = had && had.length === next.length && had.every((e, i) => str(e).toLowerCase() === next[i].toLowerCase());
      if ((had || next.length) && !same) out.extraEmails = next;
    }
    return out;
  }

  // v226 (OFF-4): the boxes this form is about to write (`mine`, from
  // changesFor) that were also changed in the stored job since the form
  // opened on `opened`, and differ from what this form would write. Each as
  // { label, now } in plain words.
  const CLASH_LABELS = { name: 'The client name', address: 'The address', clientPhone: 'The phone', clientEmail: 'The email', notes: 'The notes' };
  function clashesFor(opened, stored, mine) {
    const o = opened || {};
    const s = stored || {};
    const out = [];
    for (const key of Object.keys(CLASH_LABELS)) {
      if (!(key in (mine || {}))) continue;
      const was = str(o[key]);
      const now = str(s[key]);
      if (now !== was && now !== str(mine[key])) out.push({ label: CLASH_LABELS[key], now: now || '(empty)' });
    }
    return out;
  }

  // Job and client details drifting apart (break-it run, 28 Nov 2026): a
  // phone fixed on the job stayed wrong on the client record, so the next job
  // booked for them started from the old one. The job keeps its own copy on
  // purpose (clients.js says why), so the client is never changed silently:
  // this says what would change, only for what was edited just now, and the
  // technician is asked.
  function clientUpdateFor(client, before, after) {
    if (!client) return null;
    const C = window.Clients;
    const phoneKey = (p) => (C ? C.normalisePhone(p) : str(p).replace(/\D/g, ''));
    const emailKey = (e) => (C && C.normaliseEmail ? C.normaliseEmail(e) : str(e).trim().toLowerCase());
    const b = before || {};
    const a = after || {};
    const out = {};
    const newPhone = str(a.clientPhone).trim();
    const newEmail = str(a.clientEmail).trim();
    if (newPhone && phoneKey(newPhone) !== phoneKey(b.clientPhone) && phoneKey(newPhone) !== phoneKey(client.phone)) out.phone = newPhone;
    if (newEmail && emailKey(newEmail) !== emailKey(b.clientEmail) && emailKey(newEmail) !== emailKey(client.email)) out.email = newEmail;
    return Object.keys(out).length ? out : null;
  }

  async function offerClientUpdate(before, after) {
    if (!after || !after.clientId || !window.DB || !window.DB.getClient) return false;
    const client = await window.DB.getClient(after.clientId);
    const change = clientUpdateFor(client, before, after);
    if (!change) return false;
    const who = (window.Clients && window.Clients.labelFor(client)) || 'this client';
    const what = [change.phone ? `phone ${change.phone}` : '', change.email ? `email ${change.email}` : ''].filter(Boolean).join(' and ');
    const ask = window.Common && window.Common.askConfirm;
    if (!ask) return false;
    const yes = await ask(`Save the new ${what} on ${who}'s client record as well, for the next job booked for them? Reports already done keep the details they had.`,
      { title: 'Update the client too?', okLabel: 'Update client', cancelLabel: 'Only this job' });
    if (!yes) return false;
    await window.DB.saveClient({ ...client, ...change });
    if (window.Common.toast) window.Common.toast(`${who}'s client record updated too`);
    return true;
  }

  // tel: wants digits and a leading plus only. '' when there is nothing dialable.
  function telHref(phone) {
    const cleaned = str(phone).replace(/[^0-9+]/g, '');
    return cleaned.replace(/\D/g, '').length >= 3 ? `tel:${cleaned}` : '';
  }

  // Opens the phone's maps app (or the web map). Prefers exact coordinates when
  // the address was picked from the suggestions, else the typed address.
  function directionsUrl(job) {
    const j = job || {};
    const q = (typeof j.addressLat === 'number' && typeof j.addressLng === 'number')
      ? `${j.addressLat},${j.addressLng}`
      : str(j.address).trim();
    return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : '';
  }

  // ---------- The card ----------
  // Built here, not in index.html: a stale cached index.html paired with this
  // fresh script would otherwise leave the card silently missing.
  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, val]) => {
      if (k === 'class') node.className = val;
      else if (k === 'text') node.textContent = val;
      else node.setAttribute(k, val);
    });
    (children || []).forEach((c) => node.appendChild(c));
    return node;
  }

  function field(id, label, value, attrs) {
    const input = attrs && attrs.tag === 'textarea'
      ? el('textarea', Object.assign({ id, rows: '3' }, attrs.attrs || {}))
      : el('input', Object.assign({ id, autocomplete: 'off' }, (attrs && attrs.attrs) || {}));
    input.value = value;
    return [el('label', { class: 'field-label', for: id, text: label }), input];
  }

  // v218 (G38): a subcontractor given a job reads its notes word for word
  // (sub_my_jobs). Said plainly wherever notes are written or shown, once the
  // business has subcontractors or this job is with one. '' otherwise, and
  // never on a subcontractor's own phone.
  function subNotesLine(job) {
    const O = window.Org;
    if (!O || (window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub())) return '';
    const to = job && job.assignedTo;
    if (to && O.isSubcontractorEmail && O.isSubcontractorEmail(to)) {
      const name = (O.nameFor && O.nameFor(to)) || to;
      return `${name} (subcontractor) can read these notes, word for word.`;
    }
    const subs = O.subcontractors ? O.subcontractors() : [];
    return subs.length ? 'Subcontractors can read these notes, word for word, if this job is given to one.' : '';
  }

  // The Edit details form while it is open (see leave below).
  let openForm = null;

  function render(job, hooks) {
    const host = document.querySelector('#view-job .content');
    if (!host || !job) return;
    const old = document.getElementById('job-details-card');
    // v218 review (R1): drawn again for the same job (the report's Back
    // arrow redraws the job) while Edit details is open, what was typed
    // stays typed. It used to be dropped without a word.
    const kept = old && openForm && openForm.jobId === job.id && typeof openForm.typedNow === 'function'
      ? openForm.typedNow() : null;
    if (old) old.remove();
    openForm = null;

    const canEdit = !hooks || hooks.canEdit !== false;
    const card = el('div', { id: 'job-details-card', class: 'card job-details-card' });
    const view = el('div', { class: 'job-details-view' });
    const form = el('div', { class: 'job-details-form job-form hidden' });
    card.appendChild(view);
    card.appendChild(form);

    function line(label, text, href, linkText) {
      const row = el('div', { class: 'job-details-row' }, [
        el('span', { class: 'job-details-label', text: label }),
        el('span', { class: 'job-details-value', text: text || 'Not set' }),
      ]);
      // An email wraps after the @, not mid-word as "example.co / m" (v165).
      const at = String(text || '').indexOf('@');
      if (label === 'Email' && at > 0) {
        const v = row.querySelector('.job-details-value');
        v.textContent = '';
        v.append(document.createTextNode(text.slice(0, at + 1)), document.createElement('wbr'), document.createTextNode(text.slice(at + 1)));
        v.style.overflowWrap = 'break-word';
      }
      if (href) {
        const a = el('a', { class: 'link-btn job-details-link', href, text: linkText });
        // Maps opens outside the PWA; mark it so it never replaces the app.
        if (/^https?:/.test(href)) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); }
        row.appendChild(a);
      }
      return row;
    }

    // v226 (sweep for the ghost second tap): the card and the form take each
    // other's place under the finger (Edit details, Save, Cancel).
    const armGuard = () => { if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(); };
    function showView(current) {
      if (openForm) armGuard();
      openForm = null;
      view.textContent = '';
      view.appendChild(line('Phone', current.clientPhone, telHref(current.clientPhone), 'Call'));
      // A subcontractor is not given the client's email (v166): no row at all,
      // rather than one that says "Not set" about an address that exists.
      if (!(hooks && hooks.hideEmail)) {
        view.appendChild(line('Email', current.clientEmail,
          /^[^\s@]+@[^\s@]+$/.test(str(current.clientEmail)) ? `mailto:${current.clientEmail}` : '', 'Email'));
      }
      view.appendChild(line('Address', current.address, directionsUrl(current), 'Directions'));
      // v212: who else the report goes to, when anyone.
      if (!(hooks && hooks.hideEmail) && Array.isArray(current.extraEmails) && current.extraEmails.length) {
        // One address a line (v212 review: at 360 wide they broke mid-word,
        // with only commas between them).
        const also = line('Also send to', current.extraEmails.join('\n'));
        also.classList.add('job-details-also');
        const alsoValue = also.querySelector('.job-details-value');
        if (alsoValue) { alsoValue.style.overflowWrap = 'anywhere'; alsoValue.style.whiteSpace = 'pre-line'; }
        view.appendChild(also);
      }
      if (str(current.notes).trim()) {
        view.appendChild(line('Notes', current.notes));
        const who = subNotesLine(current);
        if (who) view.appendChild(el('p', { class: 'calendar-feed-hint job-notes-sub-note', id: 'job-notes-sub-note', text: who }));
      }
      if (canEdit) {
        const edit = el('button', { type: 'button', id: 'job-details-edit-btn', class: 'btn btn-outline full', text: 'Edit details' });
        edit.addEventListener('click', () => showForm(current));
        view.appendChild(edit);
      }
      view.classList.remove('hidden');
      form.classList.add('hidden');
    }

    function showForm(current, opts) {
      armGuard();
      form.textContent = '';
      const parts = [];
      parts.push(...field('jd-name', 'Client name (who the report and invoice are for)', str(current.name), { attrs: { type: 'text', maxlength: String(LIMITS.name), autocapitalize: 'words' } }));
      parts.push(...field('jd-address', 'Property address', str(current.address), { attrs: { type: 'text', maxlength: String(LIMITS.address) } }));
      parts.push(...field('jd-phone', 'Client phone', str(current.clientPhone), { attrs: { type: 'tel', maxlength: String(LIMITS.phone) } }));
      parts.push(...field('jd-email', 'Client email', str(current.clientEmail), { attrs: { type: 'email', maxlength: String(LIMITS.email), autocapitalize: 'none' } }));
      parts.push(...field('jd-notes', 'Notes', str(current.notes), { tag: 'textarea', attrs: { maxlength: String(LIMITS.notes) } }));
      const subNote = subNotesLine(current);
      if (subNote) parts.push(el('p', { class: 'calendar-feed-hint job-notes-sub-note', id: 'jd-notes-sub-note', text: subNote }));
      // v212: under the job's other details, never on New Job. Not for a
      // subcontractor, who is not given the client's email either.
      // v212 review: not while this business's database has no place for it
      // (migration 060 not applied yet, as the last sync found): typed on
      // the office PC, the agent's address would never reach the phone, and
      // nothing said so. A job that already has a list keeps the box, with a
      // line saying the list stays on this device for now.
      const hasList = Array.isArray(current.extraEmails) && current.extraEmails.length > 0;
      const columnMissing = !!(window.SyncJobExtras && window.SyncJobExtras.column && window.SyncJobExtras.column() === 'no');
      const withExtra = !(hooks && hooks.hideEmail) && (!columnMissing || hasList);
      if (withExtra) {
        parts.push(...field('jd-extra', 'Also send the report to (agent or property manager, up to 3)',
          (Array.isArray(current.extraEmails) ? current.extraEmails : []).join('; '),
          // Two lines, so two or three addresses can all be read before saving.
          { tag: 'textarea', attrs: { rows: '2', inputmode: 'email', maxlength: String(LIMITS.extra), autocapitalize: 'none', spellcheck: 'false', placeholder: 'agent@example.com; pm@example.com' } }));
        if (columnMissing) parts.push(el('p', { class: 'calendar-feed-hint', id: 'jd-extra-local', text: 'This list stays on this device for now: the online database has not been updated for it yet.' }));
      }
      parts.forEach((p) => form.appendChild(p));
      // v228: speak the notes instead of typing them (voice-typing.js).
      if (window.VoiceTyping) window.VoiceTyping.attach(form.querySelector('#jd-notes'));

      // A problem is drawn red (v212 review: it was the grey of a hint).
      const note = el('p', { class: 'calendar-feed-hint jd-problem', id: 'jd-hint', text: '', role: 'alert' });
      form.appendChild(note);
      const cancel = el('button', { type: 'button', id: 'jd-cancel', class: 'btn btn-secondary flex1', text: 'Cancel' });
      const save = el('button', { type: 'button', id: 'jd-save', class: 'btn btn-primary flex1', text: 'Save' });
      form.appendChild(el('div', { class: 'row gap' }, [cancel, save]));

      cancel.addEventListener('click', () => showView(current));
      const typed = () => ({
        name: form.querySelector('#jd-name').value,
        address: form.querySelector('#jd-address').value,
        phone: form.querySelector('#jd-phone').value,
        email: form.querySelector('#jd-email').value,
        notes: form.querySelector('#jd-notes').value,
        ...(withExtra ? { extra: form.querySelector('#jd-extra').value } : {}),
      });
      let saving = false;
      // v226 (OFF-4): set when the person chose to keep editing rather than
      // save over a change made elsewhere, so Back does not ask again.
      let keptEditing = false;
      // Returns true once saved (or there was nothing to save).
      async function saveTyped() {
        if (saving) return false; // a double tap must not write twice
        keptEditing = false;
        const values = typed();
        const problem = validate(values);
        if (problem) { note.textContent = problem; return false; }
        saving = true; save.disabled = true;
        try {
          const mine = changesFor(current, values);
          // v226 (OFF-4, bug hunt on v225): the job as stored now. A box
          // changed here that was also changed somewhere else since this form
          // opened (another tab, a sync from the office) is asked about,
          // naming what is there now; before, the last save won and the
          // other notes were gone without a word. Boxes not changed here are
          // never written (changesFor), so they keep whatever is newer.
          const stored = await window.DB.getJob(current.id).catch(() => null);
          const clash = stored ? clashesFor(current, stored, mine) : [];
          if (clash.length) {
            const ask = window.Common && window.Common.askConfirm;
            const said = clash.map((c) => `${c.label} now: "${c.now.length > 120 ? c.now.slice(0, 119).trimEnd() + '…' : c.now}"`).join('\n');
            // v226 (review NEW-3): worded so it reads right for any label
            // ("The notes was changed" did not): "changed", never "was"/"were".
            const named = clash.map((c) => c.label).join(' and ');
            const yes = ask ? await ask(`${named} changed somewhere else after you opened this form.\n\n${said}\n\nSave yours over what is there now?`,
              { title: 'Changed somewhere else', okLabel: 'Save mine', cancelLabel: 'Keep editing', startOnCancel: true }) : false;
            if (!yes) {
              keptEditing = true;
              note.textContent = `Not saved. ${named} changed somewhere else after you opened this form. Check what is there now before saving.`;
              return false;
            }
          }
          const next = await window.DB.updateJob(current.id, mine);
          if (!next) {
            const gone = new Error('This job was deleted, so those changes were not saved.');
            gone.code = 'JOB_DELETED';
            throw gone;
          }
          const before = current;
          showView(next);
          if (hooks && hooks.onSaved) hooks.onSaved(next);
          offerClientUpdate(before, next).catch((e) => {
            if (window.ErrorLog) window.ErrorLog.note(e, 'job details: update the client too');
          });
          return true;
        } catch (err) {
          if (window.ErrorLog) window.ErrorLog.note(err, 'job details: save');
          note.textContent = window.DB.describeSaveFailure
            ? window.DB.describeSaveFailure(err, 'Those changes')
            : 'Could not save. Please try again.';
          return false;
        } finally {
          saving = false; save.disabled = false;
        }
      }
      save.addEventListener('click', () => { saveTyped(); });
      // Back with the form open (v211, button-mash M6): what was typed is
      // kept, as on the client screen, rather than dropped without a word.
      // Something that cannot be saved asks first, starting on Keep editing.
      openForm = {
        jobId: current.id,
        // Every box's text by its id, to be typed back in if the card is
        // drawn again for this job (see render above).
        typedNow() {
          const out = {};
          form.querySelectorAll('input[id], textarea[id]').forEach((b) => { out[b.id] = b.value; });
          return out;
        },
        // Plain true when nothing was changed, so leaving stays as quick as
        // before; a promise only when there is something to save or ask.
        leave() {
          if (saving) return false;
          if (!Object.keys(changesFor(current, typed())).length) return true;
          return this.keepOrAsk();
        },
        async keepOrAsk() {
          const problem = validateField(typed());
          const ask = window.Common && window.Common.askConfirm;
          if (!problem) {
            // v226 (NAV-5): no toast of its own here. The save already says
            // "Details saved" (app.js onSaved); this said it a second time.
            const ok = await saveTyped();
            if (ok) return true;
            // Kept editing rather than save over a change made elsewhere
            // (OFF-4): stays on the form, without a second question.
            if (keptEditing) return false;
            // The save itself failed (the job was deleted on another screen,
            // the phone is out of room): asked, the same as a box that cannot
            // be saved, rather than Back doing nothing (v211 review, R2).
            const why = String(note.textContent || '').trim() || 'Those changes could not be saved.';
            const leaveAnyway = ask ? await ask(`${why} Leave without saving your changes to the job details?`,
              { title: 'Not saved', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true }) : false;
            return !!leaveAnyway;
          }
          note.textContent = problem.message;
          const go = ask ? await ask(`${problem.message} Leave without saving your changes to the job details?`,
            { title: 'Not saved yet', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true }) : false;
          if (go) return true;
          const box = form.querySelector(`#jd-${problem.field}`);
          if (box) box.focus();
          return false;
        },
      };
      view.classList.add('hidden');
      form.classList.remove('hidden');
      const first = form.querySelector('#jd-name');
      if (first && !(opts && opts.noFocus)) first.focus();
    }

    showView(job);
    if (kept && canEdit) {
      showForm(job, { noFocus: true });
      Object.keys(kept).forEach((id) => {
        const box = form.querySelector('#' + id);
        if (box) box.value = kept[id];
      });
    }
    const anchor = host.querySelector('.inspection-card');
    if (anchor) host.insertBefore(card, anchor); else host.insertBefore(card, host.firstChild);
  }

  // Leaving the job screen (app.js leaveJob): true when it may go. An open
  // form with changes is saved first, or asks when it cannot be; then the
  // answer is a promise of true or false.
  function leave() {
    const f = openForm;
    if (!f || !document.getElementById('job-details-card')) return true;
    return f.leave();
  }

  window.JobDetails = { LIMITS, clean, validate, validateField, changesFor, clientUpdateFor, offerClientUpdate, telHref, directionsUrl, render, leave, subNotesLine };
})();
