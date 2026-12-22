// ---------------------------------------------------------------------------
// send-sheet.js - who a report or invoice goes to (v212).
//
// PURPOSE   Formitize emails the report to the client "and also to any extra
//           address". Scope asked for one address and sent one email. Send
//           (a report) and Email invoice now open this sheet:
//             To              the client's email, filled in as before
//             Also send to    up to three more (an agent, a property
//                             manager), as plain rows to add and remove
//             Copy to the office   a tick showing the office's address,
//                             ticked to start with only when the business
//                             has office copies switched on
//           One Send button. Cancel, Back and Esc send nothing, and so does
//           a ghost second tap (the v211 open guard). Every address is checked
//           first and a bad one is named. "a@x.com; b@y.com" pasted into one
//           box becomes two rows. The same address twice is sent once.
// REMEMBERS Addresses typed for THIS job are kept on the job (job.extraEmails,
//           synced as jobs.extra_emails, migration 060), so sending it again,
//           or its invoice, has them filled in. Addresses used on the same
//           client's OTHER jobs are offered as one-tap chips but never filled
//           in: a house that has been sold must not send the new owner's
//           report to the old agent.
// RULES     supabase/functions/_shared/send-recipients.js, the same file the
//           server (send-report-email) checks with. Loaded as the page loads.
// EXPOSES   window.SendSheet = { ready, rules, open, outcome, tell,
//           rememberedFor, rememberOnJob, officeFor, drawSends, checkSends,
//           settingsSection, isOpen }
// TESTS     tests/run-tests.js - "Send sheet (v212)" tests.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  let rules = null;
  const loading = import('./supabase/functions/_shared/send-recipients.js')
    .then((m) => { rules = m; return m; })
    .catch((e) => {
      if (window.ErrorLog) window.ErrorLog.note(e, 'send sheet: loading the address rules');
      return null;
    });
  const ready = () => loading;

  const toast = (m) => (window.Common ? window.Common.toast(m) : console.log(m));
  const key = (e) => String(e == null ? '' : e).trim().toLowerCase();
  const onDesk = () => !!(document.body && document.body.classList.contains('desk'));

  // The office's address and whether its copy is ticked to start with.
  function officeFor(org) {
    const o = org || (window.Org && window.Org.get ? window.Org.get() : {}) || {};
    const address = rules ? rules.officeAddressFrom(o, o.email) : '';
    return { address, on: !!(address && o.officeCopyOn === true) };
  }

  // Addresses used on this client's other jobs, newest first: offered, never
  // filled in. `exclude` are addresses already on the sheet.
  function rememberedFor(job, jobs, exclude) {
    if (!job) return [];
    const C = window.Clients;
    const mine = (j) => j && j.id !== job.id && (
      (job.clientId && j.clientId === job.clientId)
      || (C && C.isSameClient && C.isSameClient(job, j)));
    const seen = new Set((exclude || []).map(key).filter(Boolean));
    const out = [];
    const theirs = (jobs || []).filter(mine).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    for (const j of theirs) {
      for (const e of (Array.isArray(j.extraEmails) ? j.extraEmails : [])) {
        const k = key(e);
        if (!k || seen.has(k)) continue;
        seen.add(k);
        out.push(String(e).trim());
      }
    }
    return out.slice(0, 6);
  }

  // Keeps what was sent to on the job, for the next send of it or its
  // invoice. A job that never had a list and was sent to the client alone is
  // left as it was.
  async function rememberOnJob(job, who) {
    if (!job || !job.id || !who || !rules || !window.DB) return null;
    const next = rules.cleanList(who.extras || [], who.to);
    const had = Array.isArray(job.extraEmails) ? job.extraEmails : null;
    if (!had && !next.length) return null;
    if (had && had.length === next.length && had.every((e, i) => key(e) === key(next[i]))) return null;
    return window.DB.updateJob(job.id, { extraEmails: next });
  }

  // ---------- the sheet ----------
  let openNow = null;
  const isOpen = () => !!(openNow && openNow.isConnected);

  function el(tag, props, kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else n.setAttribute(k, v);
    }
    for (const c of kids || []) if (c) n.appendChild(c);
    return n;
  }

  // opts: { kind: 'report' | 'invoice', title, summary, to, extras,
  //         remembered, office: { address, on } }
  // Resolves { to, extras, officeCopy, officeAddress } on Send, null on
  // Cancel, Back or Esc. Nothing is sent from here: the caller sends, and
  // only with what this resolves.
  async function open(opts) {
    const o = opts || {};
    if (isOpen()) return null; // one at a time: a double tap opens one sheet
    if (!rules) await loading;
    if (!rules) { toast('Sending needs the app to finish loading. Try again in a moment, with signal.'); return null; }
    const R = rules;
    const office = o.office || officeFor();
    const MAX = R.MAX_EXTRA;

    return new Promise((resolve) => {
      const overlay = el('div', { class: 'tester-feedback send-sheet', id: 'send-sheet' });
      const card = el('div', { class: 'tester-feedback-card send-sheet-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'send-sheet-title' });
      overlay.appendChild(card);
      openNow = overlay;
      card.appendChild(el('h2', { id: 'send-sheet-title', text: o.title || (o.kind === 'invoice' ? 'Send the invoice' : o.kind === 'quote' ? 'Send the quote' : 'Send the report') }));
      if (o.summary) card.appendChild(el('p', { class: 'tester-feedback-sub send-sheet-summary', text: o.summary }));

      const emailBox = (id, value, label) => {
        const input = el('input', {
          type: 'email', inputmode: 'email', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
          maxlength: '600', class: 'send-sheet-input', 'aria-label': label,
        });
        if (id) input.id = id;
        input.value = value || '';
        return input;
      };

      // v212 review: an address longer than its box (a 360-wide phone) is
      // also written out in full under it once the box is left, so the end
      // of it (the domain) can be checked before sending.
      const fullLine = (box, anchor) => {
        let line = box.__fullLine;
        if (!line) {
          line = el('div', { class: 'send-sheet-full hidden', 'aria-hidden': 'true' });
          box.__fullLine = line;
          (anchor || box).insertAdjacentElement('afterend', line);
        }
        const v = box.value.trim();
        const over = !!v && document.activeElement !== box && box.scrollWidth > box.clientWidth + 1;
        line.textContent = over ? v : '';
        line.classList.toggle('hidden', !over);
      };

      card.appendChild(el('label', { class: 'tester-feedback-label send-sheet-label', for: 'send-sheet-to', text: 'To' }));
      const toBox = emailBox('send-sheet-to', o.to || '', 'To: the client\'s email address');
      toBox.placeholder = 'client@example.com';
      card.appendChild(toBox);

      card.appendChild(el('div', { class: 'tester-feedback-label send-sheet-label', id: 'send-sheet-also-label', text: 'Also send to' }));
      const rowsHost = el('div', { class: 'send-sheet-rows', id: 'send-sheet-extras', role: 'group', 'aria-labelledby': 'send-sheet-also-label' });
      card.appendChild(rowsHost);
      // v212 review (button mash): five addresses typed into one box and Send
      // tapped straight away sent four. Leaving the box split them and dropped
      // the fifth, and the tap on Send then found nothing left over. What did
      // not fit is kept here, said in words, and Send waits until it has room
      // or is deliberately left out.
      const leftOutHost = el('div', { class: 'send-sheet-leftout hidden', id: 'send-sheet-leftout', role: 'status' });
      const leftOutWords = el('p', { class: 'send-sheet-leftout-words' });
      const leftOutDrop = el('button', { type: 'button', class: 'link-btn send-sheet-leftout-drop', id: 'send-sheet-leftout-drop', text: 'Leave it out' });
      leftOutHost.append(leftOutWords, leftOutDrop);
      card.appendChild(leftOutHost);
      const addBtn = el('button', { type: 'button', class: 'link-btn send-sheet-add', id: 'send-sheet-add', text: '+ Add an address (agent or property manager)' });
      card.appendChild(addBtn);

      const chipsHost = el('div', { class: 'send-sheet-chips hidden', id: 'send-sheet-chips' });
      card.appendChild(chipsHost);

      let officeTick = null;
      if (office && office.address) {
        officeTick = el('input', { type: 'checkbox', id: 'send-sheet-office' });
        officeTick.checked = !!office.on;
        const words = el('span', { class: 'send-sheet-office-words' });
        words.append(document.createTextNode('Send a copy to the office '), el('span', { class: 'send-sheet-office-address', text: office.address }));
        card.appendChild(el('label', { class: 'send-sheet-office', for: 'send-sheet-office' }, [officeTick, words]));
      }

      const problem = el('p', { class: 'tester-feedback-err send-sheet-problem', id: 'send-sheet-problem', role: 'alert' });
      card.appendChild(problem);
      const say = (words, box) => {
        problem.textContent = words || '';
        for (const b of card.querySelectorAll('.send-sheet-input')) b.removeAttribute('aria-invalid');
        if (box) { box.setAttribute('aria-invalid', 'true'); try { box.focus({ preventScroll: false }); } catch (e) { /* a nicety */ } }
      };

      const cancelBtn = el('button', { type: 'button', class: 'btn btn-secondary flex1', id: 'send-sheet-cancel', text: 'Cancel' });
      cancelBtn.setAttribute('data-cancel', ''); // what Back and Esc press (nav-history.js)
      const sendBtn = el('button', { type: 'button', class: 'btn btn-primary flex1', id: 'send-sheet-send', text: 'Send' });
      card.appendChild(el('div', { class: 'row gap send-sheet-actions' }, [cancelBtn, sendBtn]));

      const rowBoxes = () => Array.from(rowsHost.querySelectorAll('.send-sheet-extra'));
      const onSheet = () => [toBox.value, ...rowBoxes().map((b) => b.value)].flatMap((v) => R.splitAddresses(v)).map(key);

      // Drawn again as the boxes change, so an address already typed in is not
      // still offered below it; left alone when the offer has not changed.
      let chipsDrawn = null;
      function drawChips() {
        const offered = (o.remembered || []).filter((e) => !onSheet().includes(key(e)));
        const sig = offered.map(key).join('\n');
        if (sig === chipsDrawn) return;
        chipsDrawn = sig;
        chipsHost.textContent = '';
        chipsHost.classList.toggle('hidden', !offered.length);
        if (!offered.length) return;
        chipsHost.appendChild(el('span', { class: 'send-sheet-chips-label', text: 'Used before for this client. Tap to add:' }));
        for (const e of offered) {
          const chip = el('button', { type: 'button', class: 'zone-chip send-sheet-chip', text: e });
          chip.dataset.email = e;
          chip.addEventListener('click', () => {
            const empty = rowBoxes().find((b) => !b.value.trim());
            if (empty) empty.value = e;
            else if (rowBoxes().length < MAX) addRow(e, false);
            else { say(`Only ${MAX} extra addresses fit. Remove one first.`); return; }
            say('');
            drawChips();
            drawAdd();
            // The chip goes and "+ Add" may land under the finger (v212 review).
            guardSecondTap();
          });
          chipsHost.appendChild(chip);
        }
      }
      function drawAdd() {
        addBtn.classList.toggle('hidden', rowBoxes().length >= MAX);
        addBtn.textContent = rowBoxes().length ? '+ Add another address' : '+ Add an address (agent or property manager)';
      }

      // The second tap of a double tap, on the spot where a row was just
      // removed or added, is dropped (dialog.js): a double tap on ✕ removed
      // the row under it AND the one that moved up into its place, with no
      // undo; a double tap on "+ Add" added two rows (v212 review).
      const guardSecondTap = () => { if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(); };

      // What did not fit, in the order it was typed.
      let leftOut = [];
      function drawLeftOut() {
        leftOut = leftOut.filter((p) => !onSheet().includes(key(p)));
        leftOutHost.classList.toggle('hidden', !leftOut.length);
        if (!leftOut.length) { leftOutWords.textContent = ''; return; }
        const one = leftOut.length === 1;
        leftOutWords.textContent = `${one ? 'This did' : 'These did'} not fit (${MAX} extra addresses at most): ${leftOut.join(', ')}. Remove an address above to make room, or leave ${one ? 'it' : 'them'} out.`;
        leftOutDrop.textContent = one ? 'Leave it out' : 'Leave them out';
      }
      leftOutDrop.addEventListener('click', () => { leftOut = []; drawLeftOut(); say(''); });
      // Room again: the first one left out takes it.
      function takeLeftOut() {
        while (leftOut.length && rowBoxes().length < MAX) {
          const next = leftOut.shift();
          if (!onSheet().includes(key(next))) addRow(next, false);
        }
        drawLeftOut();
      }

      function addRow(value, focus) {
        const n = rowBoxes().length + 1;
        const box = emailBox('', value, `Also send to, address ${n}`);
        box.classList.add('send-sheet-extra');
        box.placeholder = 'agent@example.com';
        const remove = el('button', { type: 'button', class: 'send-sheet-remove', text: '✕' });
        remove.setAttribute('aria-label', 'Remove this address');
        const row = el('div', { class: 'send-sheet-row' }, [box, remove]);
        remove.addEventListener('click', () => {
          if (box.__fullLine) box.__fullLine.remove();
          row.remove();
          say('');
          guardSecondTap();
          takeLeftOut();
          drawAdd();
          drawChips();
        });
        box.addEventListener('input', (ev) => { if (pasted(ev)) spread(box); drawChips(); });
        box.addEventListener('blur', () => { spread(box); drawChips(); fullLine(box, row); });
        rowsHost.appendChild(row);
        drawAdd();
        if (focus) { try { box.focus(); } catch (e) { /* a nicety */ } } else requestAnimationFrame(() => fullLine(box, row));
        return box;
      }

      // Several addresses in one box (pasted, or typed with ; between them):
      // the first stays, the rest become rows below it, as many as fit. Done
      // as they are pasted, and when the box is left (never mid-typing, which
      // would move half an address into the next row). What did not fit is
      // kept (leftOut) until there is room or it is left out on purpose.
      // Returns what did not fit this time.
      function spread(box) {
        const parts = R.splitAddresses(box.value);
        if (parts.length < 2) {
          if (parts.length === 1 && parts[0] !== box.value) box.value = parts[0];
          return [];
        }
        box.value = parts[0];
        const left = [];
        for (const p of parts.slice(1)) {
          if (onSheet().includes(key(p))) continue; // the same address twice is sent once
          const empty = rowBoxes().find((b) => b !== box && !b.value.trim());
          if (empty) empty.value = p;
          else if (rowBoxes().length < MAX) addRow(p, false);
          else left.push(p);
        }
        for (const p of left) if (!leftOut.some((x) => key(x) === key(p))) leftOut.push(p);
        say('');
        drawLeftOut();
        drawChips();
        return left;
      }
      // A paste or a drop (or a script setting the box, as the tests do).
      const pasted = (ev) => !ev || !ev.inputType || /^insertFrom(Paste|Drop)$/.test(ev.inputType);
      toBox.addEventListener('input', (ev) => { if (pasted(ev)) spread(toBox); drawChips(); });
      toBox.addEventListener('blur', () => { spread(toBox); drawChips(); fullLine(toBox); });

      for (const e of (Array.isArray(o.extras) ? o.extras : []).slice(0, MAX)) addRow(e, false);
      addBtn.addEventListener('click', () => { addRow('', true); guardSecondTap(); });
      drawAdd();
      drawChips();

      const opener = document.activeElement;
      let answered = false;
      const finish = (value) => {
        if (answered) return;
        answered = true;
        overlay.remove();
        openNow = null;
        // What is under the finger now must not take the second tap (dialog.js).
        if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        try { if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true }); } catch (e) { /* gone */ }
        resolve(value);
      };
      cancelBtn.addEventListener('click', () => finish(null));
      sendBtn.addEventListener('click', () => {
        if (answered) return;
        [toBox, ...rowBoxes()].forEach((b) => spread(b));
        // Never fewer people than were typed in, without a word (v212 review).
        if (leftOut.length) {
          say(`${leftOut.join(', ')} did not fit. Remove an address above to make room, or tap "${leftOutDrop.textContent}" first.`);
          return;
        }
        const extras = rowBoxes().map((b) => b.value).filter((v) => v.trim());
        const officeCopy = !!(officeTick && officeTick.checked);
        const plan = R.planRecipients({ client: toBox.value, extras, office: officeCopy ? office.address : '', officeWanted: officeCopy });
        if (!plan.ok) {
          const first = plan.problems[0];
          let box = null;
          if (first && first.role === 'client') box = toBox;
          else if (first && first.email) box = rowBoxes().find((b) => R.splitAddresses(b.value).some((p) => p === first.email)) || null;
          say(R.planWords(plan), box);
          return;
        }
        finish({
          to: plan.recipients.find((r) => r.role === 'client').email,
          extras: plan.recipients.filter((r) => r.role === 'extra').map((r) => r.email),
          officeCopy,
          officeAddress: officeCopy ? office.address : '',
        });
      });

      document.body.appendChild(overlay);
      // v211: a sheet that opens under the finger ignores the second tap of a
      // double tap, so it can never press Send before it has been read.
      if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(overlay);
    });
  }

  // ---------- after sending ----------
  const roleWords = (r) => (r.role === 'office' ? `the office (${r.email || 'no address set'})` : r.email);
  function listWords(items) {
    if (items.length <= 1) return items.join('');
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
  }
  // v212 review: plain words, no codes in brackets inside brackets.
  const shortError = (e) => {
    const s = String(e || 'not sent');
    if (/^Resend API error \(429\)/.test(s)) return 'the email service was busy';
    if (/^Resend API error/.test(s)) return 'the email service would not take this address';
    if (/^Not sent: the email to the client failed first/.test(s)) return 'not sent, because the client\'s email failed first';
    return s.slice(0, 140);
  };

  // What a send did, from the server's answer. `asked` is what the sheet
  // resolved. A server older than v212 answers with one id and no list: it
  // sent to the client only, whatever else was asked, and this says so
  // (never that the others went).
  function outcome(data, asked, nowMs) {
    const d = data || {};
    const a = asked || {};
    const at = nowMs || Date.now();
    const wantedOthers = [
      ...(a.extras || []).map((e) => ({ email: e, role: 'extra' })),
      ...(a.officeCopy ? [{ email: a.officeAddress || '', role: 'office' }] : []),
    ];
    if (Array.isArray(d.results)) {
      const sends = d.results.filter((r) => r && r.id).map((r) => ({ email: String(r.email || ''), role: r.role || 'extra', id: String(r.id), sentAt: at }));
      const failed = d.results.filter((r) => r && !r.id).map((r) => ({ email: String(r.email || ''), role: r.role || 'extra', error: String(r.error || 'not sent') }));
      return { oldServer: false, clientId: String(d.id || ''), sends, failed };
    }
    const sends = d.id ? [{ email: a.to || '', role: 'client', id: String(d.id), sentAt: at }] : [];
    const failed = wantedOthers.map((r) => ({ ...r, error: 'the email server has not been updated yet' }));
    return { oldServer: true, clientId: String(d.id || ''), sends, failed };
  }

  // Says what happened: a toast when everyone got it, a message that stays
  // until it is read when anyone did not.
  async function tell(kind, out) {
    const Word = kind === 'invoice' ? 'Invoice' : kind === 'quote' ? 'Quote' : 'Report'; // v230: quotes
    const got = out.sends.map(roleWords);
    if (!out.failed.length) { toast(`${Word} emailed to ${listWords(got) || 'the client'}`); return 'toast'; }
    let words;
    if (out.oldServer) {
      words = `${Word} emailed to ${got[0] || 'the client'} only. NOT sent to ${listWords(out.failed.map(roleWords))}: the email server has not been updated for extra addresses yet. For now, save the PDF and email it to them yourself.`;
    } else {
      words = `${got.length ? `${Word} emailed to ${listWords(got)}. ` : ''}NOT sent to ${out.failed.map((f) => `${roleWords(f)}: ${shortError(f.error)}`).join('; ')}. Check the address. Sending again sends everyone a new copy.`;
    }
    if (window.Dialog && window.Dialog.alert) await window.Dialog.alert(words, { title: 'Not everyone got it' });
    else toast(words);
    return words;
  }

  // ---------- did they get it? (one line per address) ----------
  // labels: the delivery words report.js / invoice-ui.js already use.
  const ROLE_LABEL = { client: 'Client', extra: 'Also sent to', office: 'Office copy' };
  function drawSends(row, sends, labels) {
    if (!row) return;
    let list = row.querySelector('.email-sends');
    const many = Array.isArray(sends) && sends.length > 1;
    if (!many) { if (list) list.remove(); return; }
    if (!list) {
      list = el('ul', { class: 'email-sends' });
      row.appendChild(list);
    }
    list.textContent = '';
    for (const s of sends) {
      let label = (labels && labels[s.status]) || (s.status || 'Sent');
      // "Opened by client" is the client's line only: an agent or the office opened their own copy.
      if (s.role !== 'client') label = String(label).replace(/\s+by (the )?client\b/i, '');
      const li = el('li', { class: 'email-send' });
      li.dataset.email = s.email || '';
      li.append(
        el('span', { class: 'email-send-role', text: ROLE_LABEL[s.role] || 'Sent to' }),
        el('span', { class: 'email-send-address', text: s.email || '' }),
        el('span', { class: 'email-send-status', text: label }),
      );
      list.appendChild(li);
    }
  }

  // Asks after every address (check(id) -> { status }), one at a time.
  // Returns the list with each status filled in; one that cannot be checked
  // keeps what it had.
  async function checkSends(sends, check) {
    const out = [];
    for (const s of sends || []) {
      if (!s || !s.id) { out.push(s); continue; }
      try {
        const r = await check(s.id);
        out.push({ ...s, status: (r && r.status) || s.status || 'sent' });
      } catch (e) {
        out.push({ ...s, checkError: String((e && e.message) || e).slice(0, 140) });
      }
    }
    return out;
  }

  // ---------- Settings > Business details (owner only) ----------
  // v212 review: the box holds only an address the owner typed for the
  // office. Left blank, office copies go to the business email, whatever it
  // is at the time (it is shown as the box's grey example). It used to be
  // filled with the business email, so any save of Business details wrote
  // that address in for good, and changing the business email later left
  // office copies going to the old mailbox. The same address as the business
  // email is saved as blank, for the same reason.
  // businessEmail: () => the Email box as it is now on the same form.
  function settingsSection(current, businessEmail) {
    const c = current || {};
    const bizNow = () => String((typeof businessEmail === 'function' ? businessEmail() : c.email) || '').trim();
    const node = el('div', { class: 'send-office-settings', id: 'business-office-copy' });
    node.appendChild(el('h3', { class: 'business-subhead', text: 'Office copies' }));
    node.appendChild(el('p', {
      class: 'business-hint',
      text: 'The office gets its own copy of every report and invoice you email, with "Copy:" in front of the subject. It can still be unticked on any one send.',
    }));
    const tick = el('input', { type: 'checkbox', id: 'business-officeCopyOn' });
    tick.checked = c.officeCopyOn === true;
    const toggle = el('label', { class: 'business-toggle', for: 'business-officeCopyOn' }, [tick]);
    toggle.appendChild(document.createTextNode(' Send the office a copy of every report and invoice'));
    node.appendChild(toggle);
    const wrap = el('label', { class: 'business-field', for: 'business-officeCopyEmail' });
    wrap.appendChild(el('span', { class: 'business-label', text: 'Office email address' }));
    const box = el('input', { type: 'email', id: 'business-officeCopyEmail', autocapitalize: 'none', autocomplete: 'off', maxlength: '254' });
    const own = String(c.officeCopyEmail || '').trim();
    box.value = own && key(own) !== key(c.email) ? own : '';
    const hint = el('span', { class: 'business-hint business-office-hint' });
    const drawHint = () => {
      const b = bizNow();
      box.placeholder = b || 'office@example.com';
      hint.textContent = b ? `Leave blank to use the business email (${b}).` : 'Type the address office copies go to.';
    };
    drawHint();
    wrap.appendChild(box);
    wrap.appendChild(hint);
    node.appendChild(wrap);
    return {
      node,
      redraw: drawHint,
      value: () => {
        const v = box.value.trim();
        return { officeCopyOn: tick.checked, officeCopyEmail: v && key(v) !== key(bizNow()) ? v : '' };
      },
      // A sentence when it cannot be saved as it is, or ''.
      problem: () => {
        const v = box.value.trim();
        const okEmail = (e) => (rules ? rules.isEmail(e) : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
        if (!v) return tick.checked && !okEmail(bizNow()) ? 'Type the office email address, or untick office copies.' : '';
        if (!okEmail(v)) return 'The office email address does not look right. Check it.';
        return '';
      },
    };
  }

  // ---------- Settings > Business details: how Scope sends (v246) ----------
  // Audit PROD-1 and OPS-7 (migration 085). The owner's alone, saved with the
  // rest of Settings:
  //   - the name the business's texts show as from (organisations.sms_name):
  //     up to 11 letters, digits and spaces with a letter, the rule the
  //     carriers and the database's check use (_shared/business.js
  //     cleanSmsName). Used only once Scope has approved it (review R1-2).
  //     Blank: the text provider's own number, as before.
  //   - email the office when a client orders online (order_alerts_on, on
  //     unless switched off): one line, no client details.
  //   - the business's own test mode: while it is on, only the addresses and
  //     mobiles listed get anything from Scope (allow-list.js testListsFor).
  //     It used to be one server setting for every business.
  const SMS_NAME_MAX = 11;
  const smsNameOk = (v) => v.length <= SMS_NAME_MAX && /^[A-Za-z0-9 ]+$/.test(v) && /[A-Za-z]/.test(v);
  const listItems = (v) => String(v || '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  const mobileOk = (v) => /^(?:\+?61|0)4\d{8}$/.test(String(v).replace(/[\s()-]/g, ''));
  // officeAddress: () => where the new-order alert would go as the form
  // stands now (the office copy address, else the business email), or ''.
  function sendingSection(current, officeAddress) {
    const c = current || {};
    const node = el('div', { class: 'send-sending-settings', id: 'business-sending' });
    node.appendChild(el('h3', { class: 'business-subhead', text: 'Texts, order alerts and test mode' }));

    const nameWrap = el('label', { class: 'business-field', for: 'business-smsName' });
    nameWrap.appendChild(el('span', { class: 'business-label', text: 'Name your texts come from' }));
    const nameBox = el('input', { type: 'text', id: 'business-smsName', maxlength: String(SMS_NAME_MAX), autocomplete: 'off', placeholder: 'SmithPest' });
    nameBox.value = String(c.smsName || '');
    nameWrap.appendChild(nameBox);
    nameWrap.appendChild(el('span', {
      class: 'business-hint',
      text: 'Up to 11 letters, digits and spaces. Scope support registers the name before your texts show it. Until then, and with this blank, your texts come from the sender they use now.',
    }));
    // v246 review (R1-2): whether the name typed is the one Scope approved
    // (organisations.sms_name_approved, which only Scope can set). Texts
    // show it only then (_shared/business.js smsFromRow).
    const approved = String(c.smsNameApproved || '').trim();
    const nameState = el('span', { class: 'business-hint', id: 'business-smsName-status' });
    const drawNameState = () => {
      const v = nameBox.value.trim();
      nameState.textContent = !v ? ''
        : v === approved ? 'Approved. Your texts show this name.'
          : 'Not approved yet. Ask Scope support in Help > Report a problem. Until it is, your texts come from the sender they use now.';
      nameState.classList.toggle('hidden', !v);
    };
    nameBox.addEventListener('input', drawNameState);
    drawNameState();
    nameWrap.appendChild(nameState);
    node.appendChild(nameWrap);

    const alertTick = el('input', { type: 'checkbox', id: 'business-orderAlertsOn' });
    alertTick.checked = c.orderAlertsOn !== false;
    const alertToggle = el('label', { class: 'business-toggle', for: 'business-orderAlertsOn' }, [alertTick]);
    alertToggle.appendChild(document.createTextNode(' Email the office when a client orders online'));
    node.appendChild(alertToggle);
    // v246 review (R2-3): it names the address the alert goes to, or says
    // there is none (the server skips the alert then, without a word).
    const alertHint = el('p', { class: 'business-hint', id: 'business-orderAlerts-hint' });
    const drawAlertHint = () => {
      const to = String((typeof officeAddress === 'function' ? officeAddress() : (c.officeCopyEmail || c.email)) || '').trim();
      alertHint.textContent = to
        ? `One short email to ${to}: \u201cA new order is waiting in Scope.\u201d No client details are in it.`
        : 'There is no business email yet, so no alert can go. Add the business email above.';
      alertHint.classList.toggle('field-note-warn', !to && alertTick.checked);
    };
    alertTick.addEventListener('change', drawAlertHint);
    drawAlertHint();
    node.appendChild(alertHint);

    const testTick = el('input', { type: 'checkbox', id: 'business-testModeOn' });
    testTick.checked = c.testModeOn === true;
    const testToggle = el('label', { class: 'business-toggle', for: 'business-testModeOn' }, [testTick]);
    testToggle.appendChild(document.createTextNode(' Test mode: only send to the addresses and mobiles below'));
    node.appendChild(testToggle);
    const lists = el('div', { class: 'send-test-lists', id: 'business-test-lists' });
    const listBox = (id, label, value, hint) => {
      const wrap = el('label', { class: 'business-field', for: id });
      wrap.appendChild(el('span', { class: 'business-label', text: label }));
      const box = el('textarea', { id, rows: '2', autocapitalize: 'none', autocomplete: 'off', spellcheck: 'false' });
      box.value = String(value || '');
      wrap.appendChild(box);
      wrap.appendChild(el('span', { class: 'business-hint', text: hint }));
      lists.appendChild(wrap);
      return box;
    };
    const emailsBox = listBox('business-testEmails', 'Test email addresses', c.testEmails, 'Separate them with commas. Clients get nothing while test mode is on.');
    const numbersBox = listBox('business-testNumbers', 'Test mobiles', c.testNumbers, 'Australian mobiles, separated with commas.');
    node.appendChild(lists);
    const drawLists = () => lists.classList.toggle('hidden', !testTick.checked);
    testTick.addEventListener('change', drawLists);
    drawLists();

    return {
      node,
      redraw: drawAlertHint,
      value: () => ({
        smsName: nameBox.value.trim(),
        orderAlertsOn: alertTick.checked,
        testModeOn: testTick.checked,
        testEmails: listItems(emailsBox.value).join(', '),
        testNumbers: listItems(numbersBox.value).join(', '),
      }),
      // A sentence when it cannot be saved as it is, or ''.
      problem: () => {
        const name = nameBox.value.trim();
        if (name && !smsNameOk(name)) return 'The name your texts come from can be up to 11 letters, digits and spaces, with at least one letter.';
        const okEmail = (e) => (rules ? rules.isEmail(e) : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
        const emails = listItems(emailsBox.value);
        const numbers = listItems(numbersBox.value);
        const badEmail = emails.find((e) => !okEmail(e));
        if (badEmail) return `"${badEmail}" in the test email addresses does not look like an email address.`;
        const badNumber = numbers.find((n) => !mobileOk(n));
        if (badNumber) return `"${badNumber}" in the test mobiles is not an Australian mobile number.`;
        if (emails.join(', ').length > 2000 || numbers.join(', ').length > 1000) return 'The test lists are too long. Keep them to a few of your own.';
        if (testTick.checked && !emails.length && !numbers.length) return 'Add at least one test email address or mobile, or turn test mode off.';
        return '';
      },
    };
  }

  // v212 review: the list of who a record's email went to, only while it is
  // about the latest send (one of its lines is the client email the record
  // names). Sent again from another device, the old list is not shown or
  // checked: that send is the one the record now describes.
  function currentSends(rec) {
    const r = rec || {};
    const list = Array.isArray(r.emailSends) ? r.emailSends : [];
    return r.emailProviderId && list.length > 1 && list.some((s) => s && s.id === r.emailProviderId) ? list : [];
  }

  // The delivery line's headline (v212 review): with more than one address it
  // is the client's, and says so, and says when another address had a
  // problem, so "Delivered" is not read as "everyone got it".
  const PROBLEM = new Set(['bounced', 'complained', 'failed']);
  function statusHeadline(rec, labels) {
    const r = rec || {};
    const label = (labels && labels[r.emailStatus]) || r.emailStatus || 'Sent';
    const sends = currentSends(r);
    if (!sends.length) return label;
    const problems = sends.filter((s) => s && s.role !== 'client' && (PROBLEM.has(s.status) || s.checkError)).length;
    return `Client: ${label}${problems ? ` · ${problems === 1 ? '1 problem' : `${problems} problems`} below` : ''}`;
  }

  window.SendSheet = {
    ready, rules: () => rules, open, outcome, tell, rememberedFor, rememberOnJob, officeFor,
    drawSends, checkSends, settingsSection, isOpen, onDesk, currentSends, statusHeadline,
    // v246: Settings > Business details, the sending settings.
    sendingSection,
  };
})();
