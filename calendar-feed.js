// Calendar feed — lets Scope's bookings show up on any external
// calendar (Google Calendar, Outlook, Apple Calendar) without knowing or
// caring which one, by publishing a standard iCalendar (.ics) subscription
// URL. The URL is generated and shown here; it's actually served by the
// `calendar-feed` Edge Function reading the token this module writes.
//
// The token in that URL is the ENTIRE access control for the feed — anyone
// holding it can see every booked job's name and address, with no login
// (v245: no longer the client's phone or the job notes). That's unavoidable (a calendar app subscribing to a URL cannot log
// in), so this treats the link the way a password reset link is treated
// elsewhere: shown once, copyable, and replaceable if it ever leaks.
//
// v245 (audit SEC-5): the link is the OWNER's. It lists every booked client
// and keeps working after a technician leaves, so only an owner (admin) sees
// the Calendar button, and the server agrees (migration 084: admin-only
// rules, and the link is switched off when someone leaves the business).
(() => {
  'use strict';

  const openBtn = document.getElementById('calendar-feed-open');
  const closeBtn = document.getElementById('calendar-feed-close');
  const panel = document.getElementById('calendar-feed-panel');
  const urlInput = document.getElementById('calendar-feed-url');
  const copyBtn = document.getElementById('calendar-feed-copy');
  const generateBtn = document.getElementById('calendar-feed-generate');
  const regenerateBtn = document.getElementById('calendar-feed-regenerate');
  const hintEl = document.getElementById('calendar-feed-hint');
  if (!openBtn || !panel) return; // markup not present — nothing to wire up

  const { toast } = window.Common;

  // Demo, and a phone with no sign-in, show it, as every owner screen does
  // (app.js isAdminUser): there is no server there to agree or refuse.
  function mayUseFeed() {
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (!S || typeof S.isAdmin !== 'function') return true;
    if (window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub()) return false;
    try { return !!S.isAdmin(); } catch (e) { return false; }
  }
  function syncButton() {
    const allowed = mayUseFeed();
    openBtn.classList.toggle('hidden', !allowed);
    if (!allowed) panel.classList.add('hidden');
  }

  // ai.js's humanError exists for a different domain (Edge Function/network
  // failures) and falls through to the raw string for anything it doesn't
  // recognise — which is exactly what a missing-table Postgres error is.
  // "Could not find the table 'public.calendar_feed' in the schema cache"
  // reads like the app is broken; it actually means one SQL file hasn't
  // been run yet, which is a very different, very fixable thing to hear.
  function feedErrorText(err) {
    const raw = String((err && err.message) || err || '');
    if (/relation .* does not exist|could not find the table|schema cache/i.test(raw)) {
      // v246 (audit PROD-15): plain words; the detail goes to the problem log.
      return 'The calendar link is not ready yet. Try again later, or tell Scope support in Help > Report a problem.';
    }
    if (/not authenticated|jwt|permission denied|42501/i.test(raw)) {
      return 'Sign in again, then try generating the link.';
    }
    if (/failed to fetch|networkerror|load failed/i.test(raw) || navigator.onLine === false) {
      return 'No connection — try again once you have signal.';
    }
    return 'Could not create the calendar link — try again.';
  }

  // Mirrors ai.js/email.js/sync.js: if Supabase isn't configured (local dev,
  // demo mode), the feature simply isn't available rather than throwing.
  function client() {
    return window.supabaseClient || null;
  }

  // Every function endpoint in this project lives under the same base as
  // the configured Supabase URL — built directly rather than stored twice,
  // so the two can never drift apart.
  function functionsBaseUrl() {
    if (!window.SUPABASE_URL) return null;
    return window.SUPABASE_URL.replace(/\.supabase\.co\/?$/, '.supabase.co/functions/v1');
  }

  function feedUrlFor(token) {
    const base = functionsBaseUrl();
    return base ? `${base}/calendar-feed?token=${token}` : null;
  }

  function randomToken() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function loadCurrentToken() {
    const c = client();
    if (!c) return null;
    // Row-level security already limits this to your own business, so an
    // unfiltered select returns your feed and nothing else. It is NOT looked
    // up by id = 'default' any more: that was a single-tenant assumption
    // hiding in a primary key, and two businesses cannot both be 'default'.
    const { data, error } = await c.from('calendar_feed').select('token').limit(1).maybeSingle();
    if (error) {
      // 42P01 = table doesn't exist yet — migration 010 not run. Anything
      // else is worth seeing in the console, but neither should crash the
      // scheduler screen over a feature that is entirely optional.
      console.warn('[calendar-feed] could not load token:', error.message || error);
      return null;
    }
    return data ? data.token : null;
  }

  async function saveToken(token) {
    const c = client();
    if (!c) throw new Error('Sign in to set up the calendar feed.');
    const user = window.Sync && window.Sync.currentUser ? window.Sync.currentUser() : null;
    // Keyed by the business, so regenerating replaces your own row rather
    // than fighting another business for 'default'. org_id itself is left to
    // the column's server-side default (see migration 023) — the app cannot
    // set it, which is the whole point: a row can only ever be written into
    // the caller's own organisation.
    const orgId = (window.Org && window.Org.get().id) || '';
    if (!orgId) throw new Error('Business details have not loaded yet — try again in a moment.');
    const { error } = await c.from('calendar_feed').upsert({
      id: orgId,
      token,
      created_by: user ? user.id : null,
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    if (error) throw error;
  }

  function render(token) {
    const url = token ? feedUrlFor(token) : null;
    if (url) {
      urlInput.value = url;
      urlInput.classList.remove('hidden');
      copyBtn.classList.remove('hidden');
      regenerateBtn.classList.remove('hidden');
      generateBtn.classList.add('hidden');
      hintEl.textContent = 'Copy this link. In Google Calendar, Outlook or Apple Calendar, choose to add or subscribe to a calendar from a link (some call it a URL), and paste it. '
        + 'It updates on its own — most calendar apps check every 12–24 hours, not instantly.';
    } else {
      urlInput.classList.add('hidden');
      copyBtn.classList.add('hidden');
      regenerateBtn.classList.add('hidden');
      generateBtn.classList.remove('hidden');
      hintEl.textContent = 'Make a link to see your Scope jobs in the calendar on your phone or computer. '
        + 'Anyone with this link can see booked jobs’ names and addresses — treat it like a password.';
    }
  }

  async function openPanel() {
    if (!mayUseFeed()) { syncButton(); return; }
    // Both this and the booking assistant are panels inside the same
    // scheduler screen, opened from adjacent header icons — without this,
    // opening one after the other left both stacked on screen at once.
    for (const id of ['agent-panel', 'reminders-panel']) {
      const other = document.getElementById(id);
      if (other) other.classList.add('hidden');
    }
    panel.classList.remove('hidden');
    hintEl.textContent = 'Loading…';
    try {
      const token = await loadCurrentToken();
      render(token);
    } catch (e) {
      hintEl.textContent = 'The calendar link could not be loaded. Try again when you have signal.';
    }
  }

  openBtn.addEventListener('click', openPanel);
  // Asked again whenever the Diary opens and whenever who-may-do-what
  // changes, since the role is learnt after the app has drawn.
  syncButton();
  document.addEventListener('scope-access-changed', syncButton);
  const diary = document.getElementById('view-scheduler');
  if (diary && typeof MutationObserver === 'function') {
    new MutationObserver(() => { if (!diary.classList.contains('hidden')) syncButton(); })
      .observe(diary, { attributes: true, attributeFilter: ['class'] });
  }
  if (closeBtn) closeBtn.addEventListener('click', () => panel.classList.add('hidden'));

  generateBtn.addEventListener('click', async () => {
    generateBtn.disabled = true;
    try {
      const token = randomToken();
      await saveToken(token);
      render(token);
      toast('Calendar link created');
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'calendar link: create');
      toast(feedErrorText(e));
    } finally {
      generateBtn.disabled = false;
    }
  });

  regenerateBtn.addEventListener('click', async () => {
    // In-app confirm (common.js): a native one never renders in an installed iOS app.
    const { askConfirm } = window.Common;
    if (!await askConfirm('This replaces the current link. Any calendar already subscribed to the old one will stop updating.',
      { title: 'Replace the calendar link?', okLabel: 'Replace link', danger: true })) return;
    regenerateBtn.disabled = true;
    try {
      const token = randomToken();
      await saveToken(token);
      render(token);
      toast('New calendar link created — the old one no longer works');
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'calendar link: replace');
      toast(feedErrorText(e));
    } finally {
      regenerateBtn.disabled = false;
    }
  });

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(urlInput.value);
      toast('Link copied');
    } catch (e) {
      // Clipboard permission can be denied or unavailable (older WebViews,
      // some in-app browsers) — the value is already selected and visible
      // in a plain text input, so a manual copy is never actually blocked.
      urlInput.select();
      toast('Copy blocked here — link is selected, use your keyboard to copy');
    }
  });

  // Exposed so the suite can assert on the wording a technician actually
  // reads, same reasoning as sync.js's window.SyncMessages.
  window.CalendarFeedMessages = { feedErrorText, randomToken, feedUrlFor, mayUseFeed, syncButton };
})();
