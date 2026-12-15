// ---------------------------------------------------------------------------
// voice-typing.js - a microphone button on the boxes where a technician
// writes sentences: report findings and comments, job notes, client notes.
//
// PURPOSE   v228 (Tal, 15 Dec 2026, item 1 of the plan: "voice-to-text").
//           Typing a paragraph about a subfloor on a phone, in gloves, is
//           slow. Tap the microphone, speak, tap it again to stop. What was
//           said is typed in where the cursor was.
// HOW       The phone's own browser does the listening (the Web Speech API):
//           Google in Chrome, Apple in Safari. Scope sends nothing anywhere
//           itself and keeps no recording. A one-time note says so before the
//           first use. It needs signal (Chrome sends the sound to Google), so
//           with none it says "Voice typing needs signal" instead of starting.
//           Where the browser cannot do it (Firefox, an old phone) there is
//           no button at all.
// EXPOSES   window.VoiceTyping = { supported, attach, stop, insertText,
//           listening, NOTE_KEY }
// DEPENDS   Common (toast, askConfirm), optional.
// TOUCHES   One localStorage key: that the note was read.
// TESTS     tests/run-tests.js - "Voice typing (v228)". The suite puts in a
//           stand-in SpeechRecognition, so nothing listens for real.
//
// The button sits inside the box's bottom-right corner (a wrapper around the
// textarea), so a report full of comment boxes grows no taller.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  if (window.VoiceTyping) return;

  const NOTE_KEY = 'scope.voice.noted.v1' + (window.IS_TEST ? ':test' : (window.IS_DEMO ? ':demo' : ''));
  // Read when needed, not once: the suite puts its stand-in in after load.
  const Recogniser = () => window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const supported = () => typeof Recogniser() === 'function';

  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };
  const ask = (m, o) => (window.Common && window.Common.askConfirm ? window.Common.askConfirm(m, o) : Promise.resolve(true));

  // The one box listening, if any: { rec, ta, btn }.
  let active = null;

  // A plain microphone, drawn (no emoji, so it looks the same on every phone).
  const MIC = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">'
    + '<rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/>'
    + '<path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

  function labelFor(ta) {
    const id = ta.id;
    let words = '';
    if (id) {
      const l = document.querySelector(`label[for="${window.CSS && CSS.escape ? CSS.escape(id) : id}"]`);
      if (l) words = l.textContent;
    }
    if (!words) {
      const row = ta.closest('.field-row, .form-field, label');
      const l = row && row.querySelector('label, .field-label');
      if (l && l !== ta) words = l.textContent;
    }
    if (!words) words = ta.getAttribute('aria-label') || ta.placeholder || '';
    words = String(words).replace(/\s+/g, ' ').replace(/[*:]+\s*$/, '').trim();
    return words.length > 60 ? words.slice(0, 59) + '…' : words;
  }

  function setState(btn, on) {
    if (!btn) return;
    btn.classList.toggle('voice-on', !!on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const what = btn.__what ? ` (${btn.__what})` : '';
    btn.setAttribute('aria-label', on ? `Stop voice typing${what}` : `Voice typing${what}: speak instead of typing`);
    btn.title = on ? 'Listening. Tap to stop.' : 'Voice typing';
  }

  // Puts `said` into the box where the cursor is (or was, before the tap on
  // the microphone took it away), with a space either side where words would
  // otherwise run together, and a capital at the start of a sentence. Keeps
  // to the box's limit. Tells the page it changed, so it is saved like typing.
  function insertText(ta, said) {
    let text = String(said || '').replace(/\s+/g, ' ').trim();
    if (!ta || !text) return '';
    const value = ta.value || '';
    const start = Number.isInteger(ta.selectionStart) ? ta.selectionStart : value.length;
    const end = Number.isInteger(ta.selectionEnd) ? Math.max(start, ta.selectionEnd) : start;
    const before = value.slice(0, start);
    const after = value.slice(end);
    if (!before.trim() || /[.!?]\s*$/.test(before) || /\n\s*$/.test(before)) text = text.charAt(0).toUpperCase() + text.slice(1);
    if (before && !/\s$/.test(before)) text = ' ' + text;
    if (after && !/^[\s.,!?;:)]/.test(after)) text += ' ';
    const max = ta.maxLength > 0 ? ta.maxLength : Infinity;
    const room = max - (before.length + after.length);
    if (room <= 0) { toast('That box is full.'); return ''; }
    // Cut to fit. The app's own "as much as this box holds" note (common.js)
    // says so when the box fills, as it does for typing.
    if (text.length > room) text = text.slice(0, room);
    ta.value = before + text + after;
    const at = before.length + text.length;
    try { ta.setSelectionRange(at, at); } catch (e) { /* not a text box any more */ }
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return text;
  }

  const WHY = {
    'not-allowed': 'Scope is not allowed to use the microphone. Allow it in your browser’s settings, then try again.',
    'service-not-allowed': 'Voice typing is turned off in this browser’s settings.',
    'audio-capture': 'No microphone was found.',
    network: 'Voice typing needs signal.',
    'no-speech': 'Nothing was heard. Tap the microphone and try again.',
    'language-not-supported': 'This browser cannot do voice typing in Australian English.',
  };

  // v228 review (R2-1): a box that is not on screen any more. Removed, or
  // only hidden: the report section editor, New Job and the views are put
  // away, not rebuilt, so isConnected alone said "still here".
  const gone = (ta) => !ta || !ta.isConnected || !ta.getClientRects().length || !!ta.closest('.hidden');

  // While listening, anything that changes the page is checked: leaving the
  // box's screen (Save & Back, Back, Discard, Cancel, another view) stops
  // listening at once, and nothing more is typed into it.
  let watcher = null;
  function unwatch() { if (watcher) { watcher.disconnect(); watcher = null; } }
  function watch() {
    unwatch();
    if (typeof MutationObserver !== 'function') return;
    watcher = new MutationObserver(() => { if (active && gone(active.ta)) drop(); });
    watcher.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  }
  // Stops and throws away anything still to come (abort, not stop).
  function drop() {
    const a = active;
    active = null;
    unwatch();
    if (!a) return;
    setState(a.btn, false);
    try { a.rec.abort(); } catch (e) { /* already stopped */ }
  }

  function stop() {
    const a = active;
    active = null;
    unwatch();
    if (!a) return;
    setState(a.btn, false);
    // stop(), not abort(): what was already said still comes through.
    try { a.rec.stop(); } catch (e) { /* already stopped */ }
  }

  function begin(ta, btn) {
    const R = Recogniser();
    if (!R) return;
    let rec;
    try { rec = new R(); } catch (e) { toast('Voice typing could not start on this phone.'); return; }
    rec.lang = 'en-AU';
    rec.continuous = true;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      // The box went or was put away (another screen): stop listening for
      // it and type nothing into it (v228 review, R2-1: words said after
      // Save & Back turned up in the saved report).
      if (gone(ta)) {
        if (active && active.rec === rec) drop();
        else { try { rec.abort(); } catch (x) { /* gone */ } }
        setState(btn, false);
        return;
      }
      const list = e && e.results ? e.results : [];
      for (let i = (e && e.resultIndex) || 0; i < list.length; i++) {
        const r = list[i];
        if (r && r.isFinal && r[0]) insertText(ta, r[0].transcript);
      }
    };
    rec.onerror = (e) => {
      const code = e && e.error;
      if (code && code !== 'aborted' && WHY[code]) toast(WHY[code]);
      else if (code && code !== 'aborted') toast('Voice typing stopped. Tap the microphone to try again.');
      if (active && active.rec === rec) { active = null; unwatch(); setState(btn, false); }
    };
    rec.onend = () => {
      if (active && active.rec === rec) { active = null; unwatch(); setState(btn, false); }
    };
    try {
      rec.start();
    } catch (e) {
      toast('Voice typing could not start. Try again.');
      return;
    }
    active = { rec, ta, btn };
    setState(btn, true);
    watch();
  }

  async function toggle(ta, btn) {
    if (active && active.btn === btn) { stop(); return; }
    stop();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { toast('Voice typing needs signal.'); return; }
    let noted = false;
    try { noted = localStorage.getItem(NOTE_KEY) === '1'; } catch (e) { noted = false; }
    if (!noted) {
      if (btn.__asking) return;
      btn.__asking = true;
      let yes = false;
      try {
        yes = await ask('Your phone’s browser turns what you say into text: Google does it in Chrome, Apple does it in Safari. '
          + 'What you say goes to them for that, then is typed in here. Scope keeps no recording.\n\n'
          + 'Speak, then tap the microphone again to stop. It needs signal.',
        { title: 'Voice typing', okLabel: 'Start speaking', cancelLabel: 'Not now' });
      } finally { btn.__asking = false; }
      if (!yes) return;
      try { localStorage.setItem(NOTE_KEY, '1'); } catch (e) { /* asked again next time */ }
      if (navigator.onLine === false) { toast('Voice typing needs signal.'); return; }
    }
    // Not focused first: on a phone that opens the keyboard over the screen.
    // The box remembers where its cursor was, and the words go there.
    begin(ta, btn);
  }

  // Adds the microphone to one box. Returns the button, or null where the
  // browser cannot listen, or the box is read-only or not on a page yet.
  function attach(ta) {
    if (!ta || ta.__voice || ta.tagName !== 'TEXTAREA' || !supported()) return null;
    if (ta.readOnly || ta.disabled || !ta.parentNode) return null;
    ta.__voice = true;
    const wrap = document.createElement('div');
    wrap.className = 'voice-wrap';
    ta.parentNode.insertBefore(wrap, ta);
    wrap.appendChild(ta);
    ta.classList.add('voice-box');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'voice-btn';
    btn.innerHTML = MIC;
    btn.__what = labelFor(ta);
    setState(btn, false);
    // Keeps the cursor in the box on a PC (the press would move it).
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); toggle(ta, btn); });
    wrap.appendChild(btn);
    return btn;
  }

  // Leaving the app (another app, the phone locked) stops listening.
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  window.addEventListener('offline', () => { if (active) { stop(); toast('Voice typing needs signal.'); } });

  window.VoiceTyping = {
    supported, attach, stop, insertText, NOTE_KEY,
    listening: () => !!active,
  };
})();
