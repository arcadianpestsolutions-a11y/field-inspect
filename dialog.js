// In-app replacements for window.confirm / prompt / alert.
//
// WHY THIS EXISTS
// This app's manifest declares display:standalone, and the whole point is
// that a technician installs it to their phone's home screen. On iOS, a web
// app launched that way has no browser chrome to host a native dialog:
// alert(), confirm() and prompt() return immediately with nothing on screen.
// Every flow sitting behind one of them silently does nothing — and in this
// app that included Finalize Report, deleting a job, sending a report, and
// the mandatory reason for amending a finalized report. A technician taps
// the button, nothing happens, and there is no error to explain why.
//
// So these are real DOM modals instead: promise-based, because a modal
// cannot block the way native confirm() does. Every caller awaits.
//
// THE MARKUP IS BUILT HERE, NOT IN index.html — deliberately. GitHub Pages
// serves assets through a CDN that does not invalidate them together, so a
// returning device can pair a fresh script with a stale cached index.html.
// If this needed markup that only lived in index.html, that mismatch would
// break every confirm in the app at once. Owning its own DOM means it works
// as long as this file loaded at all. Callers add a one-line fallback to
// native confirm() for the case where even that did not happen.
(() => {
  'use strict';

  let openCount = 0;

  function buildOverlay() {
    const overlay = document.createElement('div');
    overlay.className = 'modal app-dialog';
    const card = document.createElement('div');
    card.className = 'app-dialog-card';
    overlay.appendChild(card);
    return { overlay, card };
  }

  // Message text is set with textContent, never innerHTML — some of these
  // strings interpolate a client name or a job name straight from the
  // record, and those are user data, not markup.
  function addMessage(card, message) {
    const p = document.createElement('p');
    p.className = 'app-dialog-message';
    p.textContent = message == null ? '' : String(message);
    card.appendChild(p);
    return p;
  }

  function addButtonRow(card) {
    const row = document.createElement('div');
    row.className = 'row gap app-dialog-actions';
    card.appendChild(row);
    return row;
  }

  function makeButton(label, className) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn ' + className + ' flex1';
    btn.textContent = label;
    return btn;
  }

  // Shared open/close plumbing: focus restore, Escape to cancel, and click
  // on the backdrop to cancel — the three things a person expects from a
  // dialog and would otherwise have to be re-implemented per dialog type.
  //
  // It is also announced as a dialog (audit, 28 Nov 2026): a screen reader
  // used to get no sign a question had appeared, the sign-off tick included.
  // The title names it, the message describes it, and Tab stays inside it
  // until it is answered.
  let dialogSeq = 0;
  function labelForScreenReaders(overlay) {
    const card = overlay.querySelector('.app-dialog-card') || overlay;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    dialogSeq += 1;
    const title = card.querySelector('h2');
    const message = card.querySelector('.app-dialog-message');
    if (title) {
      title.id = title.id || `app-dialog-title-${dialogSeq}`;
      card.setAttribute('aria-labelledby', title.id);
    } else if (message) {
      card.setAttribute('aria-label', 'Question');
    }
    if (message) {
      message.id = message.id || `app-dialog-message-${dialogSeq}`;
      card.setAttribute('aria-describedby', message.id);
    }
  }

  function focusables(overlay) {
    return Array.from(overlay.querySelectorAll(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    )).filter((el) => !el.disabled && el.offsetParent !== null);
  }

  // The second tap of a double tap (break-it run, 28 Nov 2026): tapping
  // Delete twice deleted the job, then the second tap landed on the Jobs list
  // that had just appeared under the finger and opened a different job. For a
  // moment after a question closes, a real tap that lands outside any open
  // question is dropped. Only real taps: a script's el.click() is not one.
  const TAP_GUARD_MS = 450;
  const TAP_GUARD_PX = 60;
  let tapGuardUntil = 0;
  // Where the finger was when the question closed: only a second tap on
  // that same spot is a ghost. A deliberate tap elsewhere straight after
  // Cancel (Save & Back, the Back arrow) was being dropped too (overnight
  // run, 29 Nov 2026).
  let lastPointer = null;
  let tapGuardAt = null;
  document.addEventListener('pointerdown', (e) => { if (e.isTrusted) lastPointer = { x: e.clientX, y: e.clientY }; }, true);
  function swallowsTap(e, nowMs, at) {
    if (!e || !e.isTrusted) return false;
    if ((nowMs == null ? Date.now() : nowMs) >= tapGuardUntil) return false;
    const t = e.target;
    if (t && t.closest && t.closest('.app-dialog')) return false;
    const point = at === undefined ? tapGuardAt : at;
    if (point && typeof e.clientX === 'number' && (e.clientX || e.clientY)) {
      return Math.hypot(e.clientX - point.x, e.clientY - point.y) <= TAP_GUARD_PX;
    }
    return true;
  }
  function guardTap(e) {
    if (!swallowsTap(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  document.addEventListener('click', guardTap, true);

  function present(overlay, { onCancel, initialFocus }) {
    const previouslyFocused = document.activeElement;
    openCount += 1;
    labelForScreenReaders(overlay);
    document.body.appendChild(overlay);
    document.body.classList.add('dialog-open');

    function onKeyDown(e) {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); return; }
      if (e.key !== 'Tab') return;
      const items = focusables(overlay);
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const inside = overlay.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKeyDown);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) onCancel(); });

    if (initialFocus) {
      // A frame's grace so the element is actually laid out and focusable.
      requestAnimationFrame(() => { try { initialFocus.focus(); } catch (e) { /* not focusable yet */ } });
    }

    return function dismiss() {
      document.removeEventListener('keydown', onKeyDown);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      tapGuardUntil = Date.now() + TAP_GUARD_MS;
      tapGuardAt = lastPointer;
      openCount = Math.max(0, openCount - 1);
      if (openCount === 0) document.body.classList.remove('dialog-open');
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        try { previouslyFocused.focus(); } catch (e) { /* element may be gone */ }
      }
    };
  }

  // Resolves true/false, same as window.confirm. `danger: true` styles the
  // confirming button as destructive — used for the delete flows, so "this
  // cannot be undone" is visible in the button, not only in the sentence.
  // Whether a question is already on screen. Read from the page itself, not from
  // a counter: a counter that drifts (a dialog removed by something other than
  // its own buttons) would make every later question silently answer "no",
  // which would look exactly like Finalize and Delete having stopped working.
  function questionIsOpen() {
    return !!document.querySelector('body > .app-dialog');
  }

  function confirm(message, options) {
    const opts = options || {};
    // ONE QUESTION AT A TIME. A second ask while one is showing is declined.
    //
    // Two quick activations of the same button — a double Enter on a focused
    // button lands before focus has moved into the dialog, and a touch screen
    // can deliver a tap twice — each open their own dialog. Answering both then
    // runs the confirmed action twice, and the second run finds the screen it
    // belongs to already gone. Enquiry -> job twice made two jobs; "Send to Xero"
    // twice made two draft invoices; Delete read a job id that was null by then.
    //
    // "No" is the safe answer for all of them: every caller treats it as
    // cancel, and the question the person actually answers is the first one.
    if (questionIsOpen()) return Promise.resolve(false);
    return new Promise((resolve) => {
      const { overlay, card } = buildOverlay();
      if (opts.title) {
        const h = document.createElement('h2');
        h.textContent = opts.title;
        card.appendChild(h);
      }
      addMessage(card, message);

      // v183: `requireTick` is a statement the person must tick before OK
      // works (the technician's sign-off). OK stays disabled until it is.
      let tick = null;
      if (opts.requireTick) {
        const label = document.createElement('label');
        label.className = 'app-dialog-tick';
        tick = document.createElement('input');
        tick.type = 'checkbox';
        tick.className = 'app-dialog-tick-box';
        const words = document.createElement('span');
        words.textContent = opts.requireTick;
        label.appendChild(tick);
        label.appendChild(words);
        card.appendChild(label);
      }

      const row = addButtonRow(card);
      const cancelBtn = makeButton(opts.cancelLabel || 'Cancel', 'btn-secondary');
      const okBtn = makeButton(opts.okLabel || 'OK', opts.danger ? 'btn-danger' : 'btn-primary');
      row.appendChild(cancelBtn);
      row.appendChild(okBtn);
      if (tick) {
        okBtn.disabled = true;
        tick.addEventListener('change', () => { okBtn.disabled = !tick.checked; });
      }

      const finish = (value) => { dismiss(); resolve(value); };
      const dismiss = present(overlay, { onCancel: () => finish(false), initialFocus: tick || okBtn });
      cancelBtn.addEventListener('click', () => finish(false));
      okBtn.addEventListener('click', () => { if (!tick || tick.checked) finish(true); });
    });
  }

  // Resolves the entered string, or null if cancelled — matching
  // window.prompt, so call sites keep their existing null/empty handling.
  function prompt(message, defaultValue, options) {
    const opts = options || {};
    return new Promise((resolve) => {
      const { overlay, card } = buildOverlay();
      if (opts.title) {
        const h = document.createElement('h2');
        h.textContent = opts.title;
        card.appendChild(h);
      }
      addMessage(card, message);

      // Some of these prompts ask for a sentence (an amendment reason), not
      // a word — a textarea for those, a single-line input otherwise.
      const input = document.createElement(opts.multiline ? 'textarea' : 'input');
      input.className = 'app-dialog-input';
      if (!opts.multiline) input.type = opts.inputType || 'text';
      if (opts.placeholder) input.placeholder = opts.placeholder;
      input.value = defaultValue == null ? '' : String(defaultValue);
      card.appendChild(input);

      const row = addButtonRow(card);
      const cancelBtn = makeButton(opts.cancelLabel || 'Cancel', 'btn-secondary');
      const okBtn = makeButton(opts.okLabel || 'OK', 'btn-primary');
      row.appendChild(cancelBtn);
      row.appendChild(okBtn);

      const finish = (value) => { dismiss(); resolve(value); };
      const dismiss = present(overlay, { onCancel: () => finish(null), initialFocus: input });
      cancelBtn.addEventListener('click', () => finish(null));
      okBtn.addEventListener('click', () => finish(input.value));
      input.addEventListener('keydown', (e) => {
        // Enter submits a single-line prompt; in a textarea it should still
        // be able to make a new line, so only Ctrl/Cmd+Enter submits there.
        if (e.key !== 'Enter') return;
        if (opts.multiline && !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        finish(input.value);
      });
    });
  }

  // Something to hand on (v209 review: the pay-online link). A read-only box
  // with Copy, and Send where the phone can share. An iPhone only lets a page
  // copy during a tap, and the tap that asked for the link was spent waiting
  // for Square, so the Copy here is a fresh tap. Resolves when it is closed.
  function copyText(message, text, options) {
    const opts = options || {};
    const value = text == null ? '' : String(text);
    return new Promise((resolve) => {
      const { overlay, card } = buildOverlay();
      overlay.classList.add('app-dialog-copy');
      if (opts.title) {
        const h = document.createElement('h2');
        h.textContent = opts.title;
        card.appendChild(h);
      }
      addMessage(card, message);
      const input = document.createElement('input');
      input.className = 'app-dialog-input';
      input.type = 'text';
      input.readOnly = true;
      input.value = value;
      input.addEventListener('focus', () => { try { input.select(); } catch (e) { /* not selectable */ } });
      card.appendChild(input);

      const row = addButtonRow(card);
      const doneBtn = makeButton(opts.doneLabel || 'Done', 'btn-secondary');
      const copyBtn = makeButton('Copy', 'btn-primary');
      copyBtn.classList.add('app-dialog-copy-btn');
      row.appendChild(doneBtn);
      const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
      let shareBtn = null;
      if (canShare) {
        shareBtn = makeButton('Send', 'btn-secondary');
        shareBtn.classList.add('app-dialog-share-btn');
        row.appendChild(shareBtn);
      }
      row.appendChild(copyBtn);

      const finish = () => { dismiss(); resolve(); };
      const dismiss = present(overlay, { onCancel: finish, initialFocus: copyBtn });
      doneBtn.addEventListener('click', finish);
      // Shown only when the phone will not copy at all. The button keeps its
      // one short word so it never wraps on a narrow phone.
      const byHand = document.createElement('p');
      byHand.className = 'app-dialog-message app-dialog-copy-hint hidden';
      byHand.textContent = 'This phone won\'t copy it for you. The link is selected above: hold it and choose Copy.';
      card.insertBefore(byHand, row);
      const copied = () => { copyBtn.textContent = 'Copied'; byHand.classList.add('hidden'); };
      copyBtn.addEventListener('click', () => {
        // Called straight from the tap, before anything is awaited.
        let p = null;
        try { p = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(value) : null; } catch (e) { p = null; }
        const fallback = () => {
          try { input.focus(); input.select(); if (document.execCommand && document.execCommand('copy')) { copied(); return; } } catch (e) { /* select it by hand */ }
          byHand.classList.remove('hidden');
        };
        if (p && typeof p.then === 'function') p.then(copied, fallback);
        else fallback();
      });
      if (shareBtn) {
        shareBtn.addEventListener('click', () => {
          try {
            const p = navigator.share({ title: opts.shareTitle || opts.title || '', text: opts.shareText || '', url: value });
            if (p && typeof p.catch === 'function') p.catch(() => { /* closed without sending */ });
          } catch (e) { /* not allowed here: Copy still works */ }
        });
      }
    });
  }

  function alert(message, options) {
    const opts = options || {};
    return new Promise((resolve) => {
      const { overlay, card } = buildOverlay();
      if (opts.title) {
        const h = document.createElement('h2');
        h.textContent = opts.title;
        card.appendChild(h);
      }
      addMessage(card, message);

      const row = addButtonRow(card);
      const okBtn = makeButton(opts.okLabel || 'OK', 'btn-primary');
      row.appendChild(okBtn);

      const finish = () => { dismiss(); resolve(); };
      const dismiss = present(overlay, { onCancel: finish, initialFocus: okBtn });
      okBtn.addEventListener('click', finish);
    });
  }

  // Review of AI-proposed photo filings. Each row shows the photograph, where
  // it would be filed and why, with a tick the technician controls.
  //
  // Everything starts TICKED. The measured behaviour is that most proposals
  // are right — in the trial, ten of twelve rot photographs were correctly
  // left alone and every ant photograph too — so making someone tick twenty
  // correct rows to catch one wrong one would get the whole review dismissed
  // unread, which is worse than not having it. The job here is to make the
  // wrong one easy to SEE and one tap to remove.
  //
  // Resolves to an array of accepted sourceIds, or null if dismissed without
  // a decision, in which case the proposals are left for next time.
  function photoFiling(rows) {
    return new Promise((resolve) => {
      const { overlay, card } = buildOverlay();

      const h = document.createElement('h2');
      h.textContent = rows.length === 1 ? 'File this photo?' : `File these ${rows.length} photos?`;
      card.appendChild(h);

      addMessage(card, 'The AI has suggested where each of these belongs. Untick anything '
        + 'that looks wrong — it stays where it is now.');

      const list = document.createElement('div');
      list.className = 'photo-filing-list';

      const checkboxes = [];
      rows.forEach((row, i) => {
        const item = document.createElement('label');
        item.className = 'photo-filing-item';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.id = `photo-filing-${i}`;
        checkboxes.push({ cb, sourceId: row.proposal.sourceId });

        const img = document.createElement('img');
        img.className = 'photo-filing-thumb';
        img.alt = '';
        if (row.thumb) img.src = row.thumb;

        const text = document.createElement('span');
        text.className = 'photo-filing-detail';
        const dest = document.createElement('strong');
        dest.textContent = row.proposal.label;
        text.appendChild(dest);
        if (row.proposal.reason) {
          const why = document.createElement('span');
          why.className = 'photo-filing-reason';
          why.textContent = row.proposal.reason;
          text.appendChild(why);
        }

        item.append(cb, img, text);
        list.appendChild(item);
      });
      card.appendChild(list);

      const actionRow = addButtonRow(card);
      const cancelBtn = makeButton('Not now', 'btn-secondary');
      const okBtn = makeButton('File the ticked ones', 'btn-primary');
      actionRow.appendChild(cancelBtn);
      actionRow.appendChild(okBtn);

      const finish = (value) => { dismiss(); resolve(value); };
      const dismiss = present(overlay, { onCancel: () => finish(null), initialFocus: okBtn });
      cancelBtn.addEventListener('click', () => finish(null));
      okBtn.addEventListener('click', () => {
        finish(checkboxes.filter((c) => c.cb.checked).map((c) => c.sourceId));
      });
    });
  }

  // The same guard, armed by a screen that is about to change under a
  // finger (the section editor's Save & Back): a second tap on the same
  // spot hit whatever row of the list took the button's place (explorer 2,
  // 29 Nov 2026).
  function armTapGuard() {
    tapGuardUntil = Date.now() + TAP_GUARD_MS;
    tapGuardAt = lastPointer;
  }

  window.Dialog = { confirm, prompt, alert, copyText, photoFiling, swallowsTap, armTapGuard };
})();
