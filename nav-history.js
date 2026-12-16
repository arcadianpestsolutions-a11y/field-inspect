// The phone's own Back button, made to mean "back one screen".
//
// WHY THIS EXISTS. The app is a single page that swaps screens by hiding and
// showing them, and until now it never told the browser it had moved. So the
// browser's history held one entry however deep somebody had gone, and the
// system Back button (Android's, or the edge swipe that stands in for it) left
// the app altogether from any screen: from the middle of a report section, with
// half a sentence typed, one reflex press and the app was gone. It is the most
// natural gesture on a phone and the one thing here that did not work.
//
// THE DESIGN IS ONE SENTINEL ENTRY, NOT A STACK.
// While anything is open that Back should close — a screen other than the job
// list, a dialog, a panel — exactly one extra history entry sits above the
// page's own. Pressing Back removes it, which is the browser telling us it
// happened; we answer by doing precisely what tapping the on-screen Back button
// would do, and put the sentinel straight back if there is still somewhere to
// go. At the job list with nothing open there is no sentinel, so Back behaves
// as it always did and leaves the app — the ordinary way out.
//
// WHY NOT ONE ENTRY PER SCREEN. Every on-screen Back button would then need to
// pop an entry too, in every module, and the first one forgotten leaves history
// out of step with the screens for the rest of the session. One sentinel is
// restored by a single observer, whatever route got somebody to a screen, so
// there is nothing for any screen to remember.
//
// "WHAT WOULD TAPPING BACK DO" IS DELIBERATELY NOT RE-IMPLEMENTED. This clicks
// the button a person would have tapped. Every screen's Back already does the
// right thing for that screen — asks before discarding typed text, closes the
// scanner, puts a photo away — and all of it comes along for free.
(() => {
  'use strict';

  if (window.NavHistory) return;

  // Screens with nowhere above them. The login screen is here too: nothing to go
  // back to, and a Back press there should leave.
  const ROOT_VIEWS = new Set(['view-joblist', 'view-login']);
  // On a PC (desk.js, v208) Home is the screen with nowhere above it, and the
  // job list is a place Back leaves for Home. Only once Home exists: a stale
  // page without it keeps the phone's rule.
  const deskHome = () => !!(document.body && document.body.classList.contains('desk') && document.getElementById('view-home'));
  function isRoot(view) {
    if (view === 'view-login') return true;
    if (deskHome()) return view === 'view-home';
    return ROOT_VIEWS.has(view);
  }

  // Overlays Back should close first, nearest-to-the-finger first. Ids, because
  // every one of them already has a working close or cancel button and that is
  // the thing to press.
  const OVERLAY_CLOSERS = [
    'detail-close', 'bulk-zone-cancel', 'qr-cancel-btn', 'slot-picker-cancel',
    'client-link-close', 'agent-close', 'calendar-feed-close', 'reminders-close',
    'selection-cancel-btn', 'more-close-btn', 'job-form-cancel',
  ];

  // The inspection screen. Back does NOT close this: it would end an inspection with a
  // reflex, halfway through the photo walk.
  // Swallowed with a word of explanation instead.
  const GUARDED_MODALS = ['inspection-modal'];

  // The history API behind a seam. A page inside an iframe shares session
  // history with the page that holds it, so the test suite must not push real
  // entries; it swaps this for a recorder.
  const realHistory = {
    push() { try { window.history.pushState({ scopeNav: 1 }, ''); } catch (e) { /* history unavailable */ } },
    back() { try { window.history.back(); } catch (e) { /* history unavailable */ } },
  };
  const defaultHistory = window.IS_TEST ? { push() {}, back() {} } : realHistory;
  let hist = defaultHistory;

  let hasSentinel = false;
  // Removing the sentinel ourselves also raises a popstate. That one is not a
  // person pressing Back and must not be acted on. Time-limited, so a browser
  // that never raises it cannot leave the next real Back press ignored.
  let ignoreUntil = 0;
  const IGNORE_WINDOW_MS = 700;
  // The suite sets this itself (setHistory): a browser pane that clamps every
  // timer to a second ran the 700 ms window out before a test could look.
  let ignoreWindowMs = IGNORE_WINDOW_MS;

  const $ = (id) => document.getElementById(id);
  const shown = (el) => !!el && el.getBoundingClientRect().width > 1
    && !el.closest('.hidden') && getComputedStyle(el).visibility !== 'hidden';

  function currentView() {
    const open = Array.from(document.querySelectorAll('section.view')).filter((v) => !v.classList.contains('hidden'));
    return open.length ? open[open.length - 1].id : '';
  }
  const openDialog = () => document.querySelector('body > .app-dialog');
  const guardedOpen = () => GUARDED_MODALS.map($).find((m) => m && !m.classList.contains('hidden'));
  const openCloser = () => OVERLAY_CLOSERS.map($).find(shown);
  // Bottom sheets built on the fly (the booking sheet, paid-by, feedback):
  // Back cancels the sheet, not the page under it (break-it test, v186: Back
  // took the job page away and left "Change the booking" floating on Today).
  const openSheet = () => document.querySelector('body > .tester-feedback');
  // Any other panel laid over the screen (v201, twenty-tester run): Settings,
  // Block out time, Partner business, the assign picker, the demo's email,
  // Subcontractors and the rest are built on the fly as <section class="modal">
  // on the body, and none was on the list above. With one open on the job
  // list Back left the app; on any other screen Back went back a screen and
  // left the panel floating over the next one. The topmost open one.
  const openPanel = () => Array.from(document.querySelectorAll('body > .modal'))
    .filter((m) => !m.classList.contains('hidden') && !GUARDED_MODALS.includes(m.id) && shown(m))
    .pop();

  // When a panel and one of the listed overlays are both open, Back closes the
  // one drawn on top, as a finger would reach it. The booking assistant sits
  // inside the diary; open Block out time over it and Back closed the
  // assistant underneath first (v201). Drawn on top means the higher stacking
  // level, and for a tie the one later on the page.
  function layerOf(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const style = getComputedStyle(n);
      if (style.position === 'fixed') return { root: n, z: parseInt(style.zIndex, 10) || 0 };
    }
    return { root: null, z: -Infinity }; // part of a screen, under any overlay
  }
  function drawnAbove(a, b) {
    if (a.contains(b)) return false;
    if (b.contains(a)) return true; // something open inside it
    const la = layerOf(a);
    const lb = layerOf(b);
    if (!lb.root) return !!la.root;
    if (!la.root) return false;
    if (la.z !== lb.z) return la.z > lb.z;
    return !!(lb.root.compareDocumentPosition(la.root) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  // The topmost of the listed overlays and the panels, or nothing.
  function topOverlay() {
    const closer = openCloser();
    const panel = openPanel();
    if (closer && panel) return drawnAbove(panel, closer) ? panel : closer;
    return closer || panel || null;
  }

  // A sheet's own way out, never a guess at a button: on the paid-by sheet the
  // first .btn-secondary was "Cash" (overnight run, 29 Nov 2026), so Back would
  // have marked the invoice paid.
  function closeSheet(sheetOpen) {
    const byText = Array.from(sheetOpen.querySelectorAll('button')).find((b) => /^(cancel|close|not now|stay)$/i.test((b.textContent || '').trim()));
    const cancel = sheetOpen.querySelector('[data-cancel]') || sheetOpen.querySelector('[data-action$="-cancel"]') || byText;
    if (cancel) cancel.click(); else sheetOpen.remove();
    return 'closed a sheet';
  }

  // A panel's own way out, as a person would tap it: Close or Cancel (the last
  // one, which is the panel's own rather than a row's), never a guess.
  function closePanel(panel) {
    // v233 review (R2-2): a panel with a layer of its own inside (Report
    // templates: a question half typed) says what Back puts away first.
    if (typeof panel.__back === 'function') {
      try { const r = panel.__back(); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (e) { if (window.ErrorLog) window.ErrorLog.note(e, 'going back in a panel'); }
      return 'closed ' + (panel.id || 'a panel');
    }
    const buttons = Array.from(panel.querySelectorAll('button')).filter(shown);
    const own = buttons.filter((b) => /-(close|cancel)$/.test(b.id || ''));
    const byText = buttons.filter((b) => /^(close|cancel|not now)$/i.test((b.textContent || '').trim()));
    const way = own.pop() || byText.pop();
    if (way) way.click(); else panel.remove();
    return 'closed ' + (panel.id || 'a panel');
  }

  // Closes the listed overlay or panel on top (the listed ones by their own
  // button), and says what it closed.
  function closeOverlay(top) {
    if (OVERLAY_CLOSERS.includes(top.id)) { top.click(); return 'closed ' + top.id; }
    return closePanel(top);
  }

  // Esc on a keyboard closes what is on top, the way Back does, but never
  // leaves a screen or the inspection: Esc means "put that away", not "go
  // back" (v202: in the twenty-tester run Esc did nothing on Block out time,
  // Settings or any other panel). Says what it closed, or '' for nothing.
  function escape() {
    try {
      if (openDialog()) return ''; // a question answers its own Esc (dialog.js)
      const sheetOpen = openSheet();
      if (sheetOpen) return closeSheet(sheetOpen);
      const top = topOverlay();
      if (!top) return '';
      const guarded = guardedOpen();
      if (guarded && !drawnAbove(top, guarded)) return ''; // under the inspection
      return closeOverlay(top);
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'handling the Esc key');
      return '';
    }
  }
  function onKey(e) {
    if ((e.key !== 'Escape' && e.key !== 'Esc') || e.defaultPrevented) return;
    if (escape()) e.preventDefault();
  }

  // Is there something open that a Back press should close?
  function needsSentinel() {
    const view = currentView();
    if (!view) return false;
    return !isRoot(view) || !!openDialog() || !!openSheet() || !!guardedOpen() || !!openCloser() || !!openPanel();
  }

  // Brings the sentinel in line with what is on screen. Cheap, and safe to call
  // as often as anything changes: it only acts when the two disagree.
  function sync() {
    const need = needsSentinel();
    if (need && !hasSentinel) {
      // NEVER PUSH WHILE OUR OWN REMOVAL IS STILL IN FLIGHT. history.back() is
      // not instant, and a pushState issued before it completes lands first: the
      // browser's belated "back" then removes the NEW entry instead of the old
      // one. The page believes an entry is armed that is not, and the next real
      // Back press leaves the app. Caught by a test that went from the job list
      // into a screen within a few milliseconds; any code that returns to the
      // list and carries straight on can do the same. Wait for the removal's
      // popstate (or the time limit), then look again.
      if (Date.now() < ignoreUntil) { setTimeout(sync, 30); return; }
      hist.push();
      hasSentinel = true;
    } else if (!need && hasSentinel) {
      // Nothing left for Back to close: take our entry away, so the next press
      // leaves the app instead of seeming to do nothing.
      hasSentinel = false;
      ignoreUntil = Date.now() + ignoreWindowMs;
      hist.back();
    }
  }

  // Does what tapping Back would do, and says what that was. Never throws: a
  // Back press that breaks something is worse than one that does nothing.
  function handleBack() {
    try {
      const dialog = openDialog();
      if (dialog) {
        // The question's own "put it away" (dialog.js), the same as Esc: on
        // "Before you start" the plain button was "Start anyway" (v211).
        if (typeof dialog.__dismiss === 'function') { dialog.__dismiss(); return 'closed a dialog'; }
        const cancel = dialog.querySelector('.btn-secondary') || dialog.querySelector('button');
        if (cancel) cancel.click();
        return 'closed a dialog';
      }
      const sheetOpen = openSheet();
      if (sheetOpen) return closeSheet(sheetOpen);
      if (guardedOpen()) {
        // Asks before leaving (app.js leaveInspection, v186): a stray Back
        // must not drop the walk, and a deliberate one must have a way out.
        if (typeof window.leaveInspection === 'function') {
          window.leaveInspection();
          return 'asked: leave the inspection?';
        }
        if (typeof window.appToast === 'function') window.appToast('Finish or leave the inspection first.');
        return 'ignored: inspection in progress';
      }
      const top = topOverlay();
      if (top) return closeOverlay(top);

      const view = currentView();
      if (!view || isRoot(view)) return 'nothing to go back to';
      // On a PC the job list has no Back button of its own: Home is above it.
      if (view === 'view-joblist' && deskHome() && window.HomeUI) {
        window.HomeUI.open();
        return 'back to home';
      }
      // Exact suffix, not a loose match: "backlog" is an id on the scheduler too.
      const back = Array.from(document.querySelectorAll('#' + view + ' button[id$="back-btn"]')).find(shown);
      if (back) { back.click(); return 'back from ' + view; }
      return 'no back button on ' + view;
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'handling the Back button');
      return 'failed';
    }
  }

  // The browser reports a Back press by removing the sentinel.
  function onPop(ev) {
    if (Date.now() < ignoreUntil) {
      ignoreUntil = 0;
      // The removal is finished. A screen opened while it was in flight has been
      // waiting for exactly this to get its entry.
      schedule();
      return 'ignored: our own';
    }
    // Landing ON the sentinel is the Forward button re-entering the entry we
    // removed earlier, not somebody pressing Back. Treat it as the sentinel
    // existing again and let sync() keep or remove it as the screen requires;
    // otherwise a stale entry would make the next Back press look like nothing
    // happened, and leaving the app would take two.
    if (ev && ev.state && ev.state.scopeNav) {
      hasSentinel = true;
      sync();
      return 'forward onto the sentinel';
    }
    hasSentinel = false;
    // Restore the sentinel FIRST, before acting. A second press that arrives
    // while the first is still being handled must find something to remove, or
    // it removes the page's own entry and takes the app with it.
    if (needsSentinel()) { hist.push(); hasSentinel = true; }
    const did = handleBack();
    // The press may have navigated, closed an overlay, or opened a confirmation
    // ("discard your typing?"). Whatever it did, bring the sentinel into line
    // with the result.
    setTimeout(sync, 0);
    return did;
  }

  // Watches for any screen, dialog or panel opening or closing. Class changes
  // are all this app ever uses to show or hide anything, so that is all that is
  // watched, collapsed to one check per burst of changes.
  //
  // A plain timer, not requestAnimationFrame: frames do not run while a page is
  // hidden, so a screen change made while the app was in the background would
  // leave the sentinel out of step until somebody looked at it again.
  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    setTimeout(() => { queued = false; try { sync(); } catch (e) { /* never break the page */ } }, 0);
  }
  // A reload (F5, a PC habit) keeps the history entry the page was on. When
  // that is our sentinel, it is still there above the page's own entry: say
  // so, and sync() keeps it or takes it away as the screen needs. Treated as
  // missing, the next screen pushed a second one and the first Back press
  // after the reload landed on the old one and did nothing (code review and
  // usability review, v208).
  function resume(state) {
    if (state && state.scopeNav) hasSentinel = true;
    schedule();
  }

  function start() {
    if (!document.body) return;
    new MutationObserver(schedule).observe(document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['class'],
    });
    window.addEventListener('popstate', onPop);
    document.addEventListener('keydown', onKey);
    let state = null;
    try { state = hist === realHistory ? window.history.state : null; } catch (e) { state = null; }
    resume(state);
  }

  window.NavHistory = {
    // For the suite and the chaos harness.
    handleBack, onPop, sync, needsSentinel, escape, resume,
    hasSentinel: () => hasSentinel,
    isConsuming: () => Date.now() < ignoreUntil,
    // Passing nothing restores the default, which under test is a no-op: never
    // the real history, which a test iframe shares with the page that holds it.
    setHistory(h, opts) {
      hist = h || defaultHistory; hasSentinel = false; ignoreUntil = 0;
      ignoreWindowMs = (opts && opts.ignoreWindowMs > 0) ? opts.ignoreWindowMs : IGNORE_WINDOW_MS;
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
