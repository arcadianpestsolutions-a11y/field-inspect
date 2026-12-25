// Keep this in sync with version.js's APP_VERSION — that's what drives the
// login screen's build-color/label indicator, so a mismatched bump here
// defeats the whole point of it.
const CACHE_NAME = 'field-inspect-v255';
// v245 (audit OPS-1): files that are not part of the shell (pdf.js, fetched
// the first time a PDF plan is opened) are kept in a cache of their own. It
// carries this version's name, so the next version clears it as it clears
// the shell. The shell's cache is written only at install, all together.
const RUNTIME_CACHE = `${CACHE_NAME}-runtime`;
const APP_SHELL = [
  './',
  './index.html',
  './error-log.js',
  './test-clock.js',
  './theme.js',
  './nav-history.js',
  './styles.css',
  './app.js',
  './html-safe.js',
  './brand.js',
  './undo-delete.js',
  './dialog.js',
  './common.js',
  './voice-typing.js',
  './motion.js',
  './photo-prep.js',
  './save-to-phone.js',
  './ios-install.js',
  './db.js',
  './comment-templates.js',
  './form-render.js',
  './report-schema.js',
  './pest-treatment-schema.js',
  './photo-checklists.js',
  './photo-walk.js',
  './photo-coach.js',
  './walk-rollup.js',
  './finish-step.js',
  './pest-products.js',
  './plan-options.js',
  './termite-management-schemas.js',
  './system-records.js',
  './swms-schema.js',
  './permissions.js',
  './invoicing.js',
  './availability.js',
  './routing.js',
  './reporting.js',
  './assets.js',
  './clients.js',
  './contacts-import.js',
  './qr-scan.js',
  './pipeline.js',
  './report-assurance.js',
  './standard-check.js',
  './report-terms.js',
  './report-templates.js',
  './report-print.js',
  './report-sketch.js',
  // v243: the builder's plan, marked up. pdf.js (vendor/pdfjs, 1.9 MB) is
  // not in this list: it is fetched the first time a PDF plan is opened and
  // kept then (the fetch handler below caches it).
  './plan-markup.js',
  // v244: where a PDF plan is opened and drawn, off the screen's thread.
  './plan-pdf-worker.js',
  // v234: the frozen copy of each signed version of a report.
  './kept-copies.js',
  './report.js',
  './report-client.js',
  './sync-merge.js',
  './two-step.js',
  './sync.js',
  './org.js',
  './payment-details.js',
  './working-hours.js',
  './services.js',
  './service-reminders.js',
  './quick-texts.js',
  './parts.js',
  './subcontractor.js',
  './subcontractors-ui.js',
  './partners-ui.js',
  './media.js',
  './xero.js',
  './sharepoint.js',
  './invoice-ui.js',
  './square.js',
  './swms-ui.js',
  './business-ui.js',
  './chem-register.js',
  './chem-register-ui.js',
  './stock.js',
  './stock-ui.js',
  './quotes.js',
  './quotes-ui.js',
  // v239: the Builds board.
  './builds.js',
  './builds-ui.js',
  './assets-ui.js',
  './leads-ui.js',
  './client-history.js',
  // v232: the records pack (a zip of one job's records, made on the device).
  './zip-writer.js',
  './records-pack.js',
  './export-all.js',
  './client-page-link.js',
  // v240: orders agents send from their client page.
  './client-orders.js',
  './contacts-import-ui.js',
  './clients-ui.js',
  './referrals.js',
  './referrals-ui.js',
  './portal-inbox.js',
  './sop-rules.js',
  './sop-templates.js',
  './sops-ui.js',
  './job-details.js',
  './job-layout.js',
  './today.js',
  './today-ui.js',
  './tabbar.js',
  './home.js',
  './home-ui.js',
  './desk.js',
  './whats-new.js',
  './sync-state.js',
  './client-agreement.js',
  './client-link.js',
  './scheduler.js',
  './unavailability.js',
  './tech-alert.js',
  './team.js',
  './job-requests.js',
  './team-ui.js',
  // v247: a phone that leaves a business (audit PROD-3).
  './team-leave.js',
  './help-ui.js',
  './schedule-agent.js',
  './calendar-feed.js',
  // v242: bringing bookings in from a calendar file.
  './calendar-import.js',
  './calendar-import-ui.js',
  './demo.js',
  './geo.js',
  './ai.js',
  './email.js',
  './demo-send.js',
  // v245 (audit OPS-9): the demo's send preview loads these with import()
  // (demo-send.js), and two of them import brand.js and sharepoint-names.js.
  // Kept here so the preview opens with no signal, as the send sheet does.
  './supabase/functions/_shared/email-shell.js',
  './supabase/functions/_shared/brand.js',
  './supabase/functions/_shared/report-email-names.js',
  './supabase/functions/_shared/sharepoint-names.js',
  './supabase/functions/_shared/quote-portal.js',
  // v246 (audit PROD-2): the demo's invoice email shows how to pay, in the
  // server's own words (demo-send.js imports it).
  './supabase/functions/_shared/payment-details.js',
  './send-sheet.js',
  // The send sheet's address rules (v212), shared with send-report-email.
  // Loaded by send-sheet.js with import(), so cached here for no signal.
  './supabase/functions/_shared/send-recipients.js',
  './comms.js',
  './booking-notice.js',
  './tester.js',
  './followups.js',
  './booking-edit.js',
  // v231: Follow-ups > Drafts, and its rules shared with the followup-drafts
  // function (loaded with import(), so cached here for no signal).
  './followup-drafts.js',
  './supabase/functions/_shared/followup-drafts.js',
  './followups-ui.js',
  './reminders-ui.js',
  './reminder-nudge.js',
  './backup.js',
  './restore.js',
  './sync-conflicts.js',
  './version.js',
  './portal.html',
  './portal-config.js',
  // Vendored third-party libs. Same-origin so the service worker can cache
  // them, which is what lets the app boot and export PDFs with no signal.
  './vendor/supabase.min.js',
  './vendor/html2pdf.bundle.min.js',
  './vendor/qrcode.min.js',
  './vendor/jsqr.min.js',
  './supabase-config.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-maskable.svg',
];

// Every shell file is fetched with cache: 'reload', which bypasses the
// browser's ordinary HTTP cache and goes to the network.
//
// Without it, cache.addAll() is served by the HTTP cache like any other
// fetch — and GitHub Pages sends these files with a ten-minute max-age that
// its CDN can stretch further. So a browser holding yesterday's app.js will
// copy YESTERDAY'S app.js into the new version's cache, where it then sits
// permanently: the service worker believes it precached the new build, the
// version bump that was supposed to fix things has already been spent, and
// nothing dislodges it until the NEXT deploy happens to catch the file
// fresh. Different files go stale at different moments, so what a device
// ends up running is a mix of builds, which is the worst possible failure
// mode — it looks like a bug in whichever feature happens to straddle the
// split rather than like a caching problem at all.
//
// Caught in the act on the live site: a browser running APP_VERSION v66
// while that same page's service-worker cache AND the network both held
// v79. Nothing was wrong with the deploy; the page had simply been handed a
// months-old version.js out of the HTTP cache. An app.js going stale the
// same way is what a report like "the demo asks me to log in" looks like
// from the outside, since that early return has not always been there.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => n !== CACHE_NAME && n !== RUNTIME_CACHE).map((n) => caches.delete(n)))
    ).then(() => self.clients.claim())
  );
});

// Finds the cached copy of a request. caches.match() compares the FULL url
// including the query string, so a cached "/" is not a hit for "/?demo=1" —
// which meant every mode the app is entered by (?demo=1, ?test=1, any link
// carrying a parameter) failed to open with no signal, while the bare URL
// worked. On a job site with no reception that is the difference between an
// app that opens and a browser error page.
//
// Only navigations get the relaxed match: a page is the same page whatever
// query it carries, but a versioned asset like foo.js?v=2 is genuinely a
// different file and must not be answered with the old one.
//
// The index.html fallback used to live in here too, and that was a mistake
// worth spelling out. Because this whole worker is cache-first, returning the
// shell from this function meant EVERY in-scope navigation that wasn't already
// cached was answered with the app's own login screen and never even tried the
// network. So tests/run-tests.html opened as the app with 33 missing scripts,
// a printable page outside the app was unreachable, and any page added to the app in future would
// have been invisible on every device that had ever loaded it. A fallback
// belongs where the network has actually failed, not ahead of it.
async function findCached(request) {
  const direct = await caches.match(request);
  if (direct) return direct;
  if (request.mode === 'navigate') {
    return await caches.match(request, { ignoreSearch: true });
  }
  return undefined;
}

// Genuinely last resort: a navigation with no signal, no cached copy of that
// exact page, and nothing else to show. The app is only ever entered at "/" or
// "/?demo=1", both of which findCached answers directly, so in practice this is
// for a deep link opened cold and offline.
async function navigationFallback() {
  return (await caches.match('./index.html')) || (await caches.match('./'));
}

// The shell's files by path (a query string does not make one a different
// file here: app.js?x=1 is still app.js, and is never kept at runtime).
const SHELL_PATHS = new Set(APP_SHELL.map((url) => new URL(url, self.location.href).pathname));
function isShellFile(url) {
  return SHELL_PATHS.has(new URL(url).pathname);
}

// Cache-first for same-origin GET requests. Files outside the shell fall back
// to the network and are kept in the runtime cache.
//
// v245 (audit OPS-1): a shell file is NEVER written into a cache at runtime.
// It used to be: every file fetched was written back into the running
// version's cache. After a release that only half downloaded (weak signal,
// so the new version's all-or-nothing install failed), the old version's
// cache was quietly filled with the NEW version.js, app.js and the rest, one
// file at a time, and the next open ran new code inside the old screen:
// buttons that do nothing, screens that fail to draw. Now the shell comes
// from the cache the install wrote, whole, until a new version installs
// whole. The network is asked for a shell file only when the cache has none,
// and that answer is used once, not kept.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cached = await findCached(request);
    // Navigations count as shell: the page is index.html whatever its query.
    const shell = request.mode === 'navigate' || isShellFile(request.url);
    if (cached && shell) return cached;
    const fromNetwork = fetch(request)
      .then((networkResponse) => {
        // Navigations are deliberately not written back. caches.put() keys on
        // the full URL, so every distinct query string stores ANOTHER copy of
        // the same document — the suite's cache-busted iframe loads alone had
        // put 8 identical copies of index.html in here, growing without bound.
        // The shell is precached at install, which is what actually makes the
        // app open with no signal, so runtime-caching a navigation buys
        // nothing.
        if (networkResponse && networkResponse.ok && !shell) {
          const clone = networkResponse.clone();
          caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, clone));
        }
        return networkResponse;
      })
      .catch(async () => {
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const shell = await navigationFallback();
          if (shell) return shell;
        }
        return Response.error();
      });
    return cached || fromNetwork;
  })());
});
