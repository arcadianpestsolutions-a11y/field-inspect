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
  document.addEventListener('pointerdown', (e) => { if (e.isTrusted) lastPointer = { x: e.clientX, y: e.clientY, t: Date.now() }; }, true);
  // When the last real tap (or Enter) that got through landed. A screen that
  // is drawn a moment after the tap (the next one-at-a-time question, about
  // 300 ms later) is guarded from that tap, not from when it was drawn: the
  // window used to end 750 ms after the tap, so a deliberate answer to the
  // new question 600 ms later was dropped (v211 review, F1).
  let lastTapAt = 0;

  // THE OTHER HALF (v211, button-mash run on v209): a question or sheet that
  // OPENS under the finger. The second tap of a double tap answered it before
  // it was read: "Yes, send it to the client" after Create Job, "Bank
  // transfer" after Mark as paid, "Stop plan", the sign-off tick. So for a
  // moment after one opens, a real tap inside it on the spot of the tap that
  // opened it is dropped, and a click made by Enter or Space (a double Enter)
  // for a shorter moment. A deliberate tap is never that quick: the question
  // has to be read first. Only real taps; a script's el.click() is not one.
  const OPEN_GUARD_MS = 450;
  const OPEN_KEY_GUARD_MS = 300;
  const OPEN_BACKDROP_MS = 400;
  // Where the finger was counts only if it was there just now: an overlay
  // opened by the keyboard, or by itself, has no finger to guard against.
  const POINTER_FRESH_MS = 1500;
  // One for each overlay that opened just now: a panel and the question it
  // opens straight away each keep their own (v211 review: panels are armed as
  // they appear, below, and that must not take the guard off a question).
  let openGuards = [];
  function armOpenGuard(overlay) {
    if (!overlay) return;
    const now = Date.now();
    const at = lastPointer && now - lastPointer.t <= POINTER_FRESH_MS ? { x: lastPointer.x, y: lastPointer.y } : null;
    openGuards = openGuards.filter((g) => now < g.until && g.overlay !== overlay);
    openGuards.push({ overlay, at, until: now + OPEN_GUARD_MS, keyUntil: now + OPEN_KEY_GUARD_MS });
    overlay.__openedAt = now;
  }
  // A click made by a key has no position and a click count of 0.
  const byKey = (e) => e.detail === 0 && !e.clientX && !e.clientY;
  function ghostOnOpen(e, now, guard, at) {
    if (byKey(e)) return now < guard.keyUntil;
    const point = at === undefined ? guard.at : at;
    if (!point || typeof e.clientX !== 'number') return false;
    return Math.hypot(e.clientX - point.x, e.clientY - point.y) <= TAP_GUARD_PX;
  }

  function swallowsTap(e, nowMs, at) {
    if (!e || !e.isTrusted) return false;
    const now = nowMs == null ? Date.now() : nowMs;
    const t = e.target;
    // The overlay drawn on top of the others first: a question over a panel.
    for (let i = openGuards.length - 1; i >= 0; i--) {
      const g = openGuards[i];
      if (now < g.until && t && g.overlay.contains(t)) return ghostOnOpen(e, now, g, at);
    }
    if (now >= tapGuardUntil) return false;
    if (t && t.closest && t.closest('.app-dialog')) return false;
    const point = at === undefined ? tapGuardAt : at;
    if (point && typeof e.clientX === 'number' && (e.clientX || e.clientY)) {
      return Math.hypot(e.clientX - point.x, e.clientY - point.y) <= TAP_GUARD_PX;
    }
    return true;
  }
  // Any click at all, a real one or a script's (v226): a screen that changes
  // straight after one was changed by it, so it is guarded (below,
  // armForNewScreen); one that changes by itself is not.
  let lastClickAt = 0;
  function guardTap(e) {
    lastClickAt = Date.now();
    if (!swallowsTap(e)) { if (e && e.isTrusted) lastTapAt = Date.now(); return; }
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  document.addEventListener('click', guardTap, true);
  // v239 review (R3-7): the press of a tap the guard drops is dropped too.
  // Only the click was, so the second tap of a double tap on "Book
  // pre-slab" still put the cursor in New Job's Address (the phone's
  // keyboard came up over the form) and a mouse double click selected a
  // word. Its press moves no cursor and selects nothing; nothing else
  // changes (the same taps, the same spot, the same moment).
  function guardPress(e) {
    if (!swallowsTap(e)) return false;
    e.preventDefault();
    return true;
  }
  document.addEventListener('mousedown', guardPress, true);

  function present(overlay, { onCancel, initialFocus }) {
    const previouslyFocused = document.activeElement;
    openCount += 1;
    labelForScreenReaders(overlay);
    document.body.appendChild(overlay);
    document.body.classList.add('dialog-open');
    armOpenGuard(overlay);
    const openedAt = overlay.__openedAt;
    // What Back and the other ways out of a question do (nav-history.js): the
    // same as Esc, never a guess at one of its buttons (v211: on "Before you
    // start" the first plain button was "Start anyway").
    overlay.__dismiss = onCancel;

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
    // The backdrop too: the second click of a double-click on "Won" landed
    // beside the card and cancelled the question it had just opened.
    overlay.addEventListener('mousedown', (e) => {
      if (e.target !== overlay) return;
      if (Date.now() - openedAt < OPEN_BACKDROP_MS) return;
      onCancel();
    });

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

      // `dismissValue` (v211): what Esc, a tap outside and Back answer, when
      // that is not the same as the Cancel button. On "Before you start" the
      // Cancel button is "Start anyway", and Back started the inspection
      // with no agreement; dismissed, it now answers null: nothing happens.
      const dismissValue = Object.prototype.hasOwnProperty.call(opts, 'dismissValue') ? opts.dismissValue : false;
      const finish = (value) => { dismiss(); resolve(value); };
      // A dangerous question starts on Cancel (v211): one Enter deleted a
      // client or threw typed text away, and a double Enter did it before the
      // question was even seen. `startOnCancel` does the same for a question
      // that is not dangerous enough to be red, but whose yes should never be
      // one Enter away: "Book anyway" over a clash (v211 review, E10).
      const startOnCancel = !!(opts.danger || opts.startOnCancel);
      const dismiss = present(overlay, { onCancel: () => finish(dismissValue), initialFocus: startOnCancel ? cancelBtn : (tick || okBtn) });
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
      // v243 review (R3-2): the number pad for a figure (the plan's scale).
      if (opts.inputMode) input.setAttribute('inputmode', opts.inputMode);
      if (opts.placeholder) input.placeholder = opts.placeholder;
      // v217: a short note (a job request's) has a limit the box keeps to.
      if (Number.isInteger(opts.maxLength) && opts.maxLength > 0) input.maxLength = opts.maxLength;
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
        // The second Enter of the double Enter that opened it (v211).
        if (e.isTrusted && Date.now() - (overlay.__openedAt || 0) < OPEN_KEY_GUARD_MS) return;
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
  //
  // Measured from the tap that changed the screen (v211 review, F1), with a
  // short time after the drawing for a tap that was waiting to be handled:
  // `since` names that tap when the caller knows it (the one-at-a-time
  // questions), otherwise the last real tap of the last moment is used. A
  // deliberate tap about 600 ms after the last one always acts; the second
  // tap of a double tap (up to half a second) never does.
  const TAP_GUARD_FROM_TAP_MS = 520;
  const TAP_GUARD_AFTER_DRAW_MS = 250;
  function armTapGuard(opts) {
    const now = Date.now();
    let since = opts && Number(opts.since) > 0 ? Number(opts.since) : 0;
    if (!since && lastTapAt && now - lastTapAt <= POINTER_FRESH_MS) since = lastTapAt;
    tapGuardUntil = since && since <= now
      ? Math.max(now + TAP_GUARD_AFTER_DRAW_MS, since + TAP_GUARD_FROM_TAP_MS)
      : now + TAP_GUARD_MS;
    tapGuardAt = lastPointer;
  }

  // v226 (bug hunt on v225, "ghost second tap"): about a dozen places
  // changed the screen without arming the guard, so the second tap of a
  // double tap pressed whatever was drawn there next: a job row's second tap
  // started the job, "Business figures" made a draft invoice, Save on a
  // client opened a blank new client. Rather than one call in each place,
  // every whole screen that appears (a .view shown or added) and every panel
  // that goes away (the screen behind it is under the finger again) arms
  // the guard here, so a screen added later is guarded too. Never shortens a
  // guard that is already running.
  function armForNewScreen() {
    // Only after a click (a tap, Enter, or a script's) just now: a screen
    // that changes by itself (sync, a timer, the start-up) has no finger on
    // it to guard against, and a tap straight after must never be dropped.
    if (!lastClickAt || Date.now() - lastClickAt > POINTER_FRESH_MS) return;
    const before = tapGuardUntil;
    armTapGuard();
    if (before > tapGuardUntil) tapGuardUntil = before;
  }
  let screensShown = null;
  const isScreen = (n) => !!n && n.nodeType === 1 && !!n.classList && n.classList.contains('view');
  function screenRecord(r) {
    if (r.type === 'attributes') return isScreen(r.target);
    for (const n of r.addedNodes) if (isScreen(n)) return true;
    for (const n of r.removedNodes) if (isScreen(n)) return true;
    return false;
  }
  function keepScreens() {
    const now = new Set(Array.from(document.querySelectorAll('.view')).filter((v) => !v.classList.contains('hidden')));
    const appeared = screensShown && Array.from(now).some((v) => !screensShown.has(v));
    screensShown = now;
    if (appeared) armForNewScreen();
  }

  // ---------- Panels over the screen (v211, L8) ----------
  // Team, Help, Settings, Block out time, a Home list, the photo and the rest
  // are drawn over the screen without present(), and keyboard focus walked
  // out of them: Tab reached the page behind and Enter acted there (Enter on
  // More opened the More sheet over a photo). Kept here, in one place, for
  // every panel at once: while one is open the bars behind it cannot be
  // reached, the focus starts inside it, Tab goes round inside it, and
  // closing it gives the focus back to where it was.
  const PANEL_FOCUSABLE = 'button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
  const BARS_BEHIND = ['desk-bar', 'tab-bar'];
  function panelFocusables(panel) {
    return Array.from(panel.querySelectorAll(PANEL_FOCUSABLE))
      .filter((el) => !el.disabled && el.getClientRects().length > 0 && !el.closest('[inert]'));
  }
  function isOpenPanel(n) {
    return !!n && n.nodeType === 1 && n.parentNode === document.body
      && (n.classList.contains('modal') || n.classList.contains('tester-feedback'))
      && !n.classList.contains('hidden') && n.getClientRects().length > 0;
  }
  function openPanels() {
    return document.body ? Array.from(document.body.children).filter(isOpenPanel) : [];
  }
  // Drawn on top: the higher stacking level, and for a tie the later one.
  function topPanel() {
    let top = null;
    let topZ = -Infinity;
    for (const p of openPanels()) {
      const z = parseInt(getComputedStyle(p).zIndex, 10) || 0;
      if (z >= topZ) { top = p; topZ = z; }
    }
    return top;
  }
  function focusInto(panel) {
    if (!panel.hasAttribute('tabindex')) {
      // The panel itself, not its first box: a phone would open its keyboard.
      panel.setAttribute('tabindex', '-1');
      panel.style.outline = 'none';
    }
    try { panel.focus({ preventScroll: true }); } catch (e) { /* not focusable */ }
  }
  // The last few things that had the focus. Most panels put the focus on
  // their first box as they open (Settings, Services, the plan sheet), so by
  // the time this file sees the panel the focus is already inside it and the
  // button that opened it was not remembered: Esc left the focus nowhere
  // (v211 review, F2 and E9). The opener is the last one outside the panel.
  const focusTrail = [];
  document.addEventListener('focusin', (e) => {
    const t = e.target;
    if (!t || t === document.body || t === document.documentElement || t.nodeType !== 1) return;
    if (focusTrail[focusTrail.length - 1] === t) return;
    focusTrail.push(t);
    if (focusTrail.length > 12) focusTrail.shift();
  }, true);
  function openerOf(panel) {
    for (let i = focusTrail.length - 1; i >= 0; i--) {
      const el = focusTrail[i];
      if (el && el.isConnected && !panel.contains(el) && el.getClientRects().length) return el;
    }
    return null;
  }
  // A panel is a question too, as far as a finger is concerned (v211 review,
  // E4): "Change service" opened under the finger and the second tap of the
  // double tap picked a diary colour. Each panel is guarded as it appears,
  // unless it was just now (a question, or a sheet that arms its own).
  const OPEN_ARMED_RECENTLY_MS = 1000;
  let panelsShown = new Set();
  let panelOnTop = null;
  function keepPanels() {
    const now = openPanels();
    const nowSet = new Set(now);
    const closed = Array.from(panelsShown).filter((p) => !nowSet.has(p));
    const active = document.activeElement;
    for (const p of now) {
      if (panelsShown.has(p)) continue;
      if (!(p.__openedAt && Date.now() - p.__openedAt < OPEN_ARMED_RECENTLY_MS)) armOpenGuard(p);
      if (p.__returnFocus && p.__returnFocus.isConnected) continue;
      p.__returnFocus = active && active !== document.body && !p.contains(active) ? active : openerOf(p);
    }
    panelsShown = nowSet;
    // v226: a panel that goes away puts the screen behind it under the
    // finger (Settings' Save, double-clicked, opened the Home list behind).
    if (closed.length) armForNewScreen();
    const top = topPanel();
    for (const id of BARS_BEHIND) {
      const bar = document.getElementById(id);
      if (bar && bar.inert !== !!top) bar.inert = !!top;
    }
    if (closed.length) {
      const here = document.activeElement;
      const lost = !here || here === document.body || !here.isConnected || closed.some((p) => p.contains(here));
      for (const p of closed.reverse()) {
        const back = p.__returnFocus;
        p.__returnFocus = null;
        if (!lost || !back || !back.isConnected || back.disabled || !back.getClientRects().length) continue;
        if (top && !top.contains(back)) continue;
        try { back.focus({ preventScroll: true }); } catch (e) { /* gone */ }
        if (document.activeElement === back) break;
      }
    }
    if (top && top !== panelOnTop && !top.contains(document.activeElement)) focusInto(top);
    panelOnTop = top;
  }
  function onPanelKey(e) {
    if (e.key !== 'Tab' || e.defaultPrevented || openCount > 0) return; // a question keeps its own
    const top = topPanel();
    if (!top) return;
    const items = panelFocusables(top);
    const here = document.activeElement;
    if (!items.length) { e.preventDefault(); focusInto(top); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (!top.contains(here)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }
    if (e.shiftKey && (here === first || here === top)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && here === last) { e.preventDefault(); first.focus(); }
  }
  function watchPanels() {
    if (!document.body) return;
    new MutationObserver((records) => {
      let panels = false;
      let screens = false;
      for (const r of records) {
        if (!panels && (r.type === 'childList' ? r.target === document.body : r.target.parentNode === document.body)) panels = true;
        if (!screens && screenRecord(r)) screens = true;
        if (panels && screens) break;
      }
      if (screens) { try { keepScreens(); } catch (e) { /* never break the page */ } }
      if (panels) { try { keepPanels(); } catch (e) { /* never break the page */ } }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    document.addEventListener('keydown', onPanelKey);
    keepPanels();
    keepScreens();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchPanels);
  else watchPanels();

  // armForNewScreen (v226): the same guard for a list or card drawn again in
  // place, armed only when a click just now caused it (never a sync's redraw).
  window.Dialog = { confirm, prompt, alert, copyText, photoFiling, swallowsTap, guardPress, armTapGuard, armOpenGuard, armForNewScreen };
})();
