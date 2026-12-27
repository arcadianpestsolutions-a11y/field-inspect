// The business, and the person signing. Both used to be constants in the
// source — "Arcadian Pest Solutions" across ten files, an inspector lookup
// table keyed by email address in report.js. Both are now rows.
//
// CACHED, BECAUSE A REPORT IS WRITTEN WITH NO SIGNAL. A report header needs
// the business name, the licence number and the phone at the moment a section
// is first opened, which is routinely in a subfloor with no reception. So the
// profile is fetched when the app can reach the network and kept in
// localStorage, and every read is served from there.
//
// FALLS BACK TO EMPTY, NEVER TO A GUESS. A blank provider line on a report is
// obvious and gets fixed. A stale or invented one gets signed.
(() => {
  'use strict';

  const ORG_KEY = 'scope.org.v1';
  const ME_KEY = 'scope.me.v1';

  const EMPTY_ORG = {
    id: '', name: '', tradingName: '', abn: '', licenceNumber: '',
    phone: '', email: '', address: '', website: '',
    // The client page assistant (migration 037). assistantSupported is whether
    // the server has the columns at all: saving them to a database without
    // them would fail the whole save, ABN and all.
    assistantSupported: false, assistantEnabled: false, assistantNotes: '',
    // A business trialling Scope (migration 045): tester.js records its use
    // and asks after each report. Never true for Arcadian.
    tester: false,
    // The business's logo, as a small data: URL kept in the row (migration
    // 048), so a report prints it with no signal. logoSupported is whether
    // the server has the column: see assistantSupported above.
    logoSupported: false, logoDataUrl: '',
    // The business's brand colour (v196, migration 051, brand.js): one
    // #rrggbb that every client-facing document, page and email takes.
    // Empty means Scope's own green. colourSupported: whether the server
    // has the column, as above.
    colourSupported: false, brandColour: '',
    // The referral reward in cents (v198, migration 053). $50 until the
    // business chooses. referralSupported: whether the server has the column.
    referralSupported: false, referralCreditCents: 5000,
    // Which optional parts of Scope the business has switched off (v174,
    // migration 049, parts.js). partsSupported: whether the server has the
    // column, as above. Empty means everything is on.
    partsSupported: false, partsOff: [],
    // Copy issued invoices into Square (v209, migration 058, square.js). Off
    // until the owner turns it on. squareSupported: whether the server has
    // the column, as above.
    squareSupported: false, squareOn: false,
    // The business's services (v210, migration 059, services.js): null means
    // the starting list. servicesSupported: whether the server has the
    // column, as above.
    servicesSupported: false, services: null,
    // Office copies (v212, migration 060, send-sheet.js): whether the send
    // sheet's "copy to the office" tick starts ticked, and the office's
    // address ('' means the business email). The server reads the address
    // from the row itself; the app never sends it. officeCopySupported:
    // whether the server has the columns, as above.
    officeCopySupported: false, officeCopyOn: false, officeCopyEmail: '',
    // The business's own terms on its reports (v214, migration 061,
    // report-terms.js): { v, texts: { kind: text } }, null for Scope's
    // wording everywhere. termsSupported: whether the server has the column.
    termsSupported: false, reportTerms: null,
    // Reminder emails 9 and 11 months after a general pest service or a
    // termite inspection (v220, migration 069, comms.js ReminderEmails). Off
    // until the owner turns it on. remindersSupported: whether the server
    // has the column, as above. remindersSince: when it was last turned on.
    remindersSupported: false, remindersOn: false, remindersSince: null,
    // "Help improve Scope's AI" (v225, migration 071): on unless the owner
    // switches it off in Settings. Its own column, so an older app saving
    // the rest of the business details can never switch it back on.
    // aiLearningChangedAt: when it was last switched, stamped by the server.
    aiLearningSupported: false, aiLearningOff: false, aiLearningChangedAt: null,
    // The business's working hours (v228, migration 073, working-hours.js):
    // { v, days: { 0..6: [opens, closes] or null } }, null until the owner
    // chooses (every day 7am-6pm). hoursSupported: whether the server has
    // the column, as above.
    hoursSupported: false, workingHours: null,
    // Review requests (v228, migration 073, quick-texts.js): the business's
    // Google review link, and whether Scope suggests asking finished clients
    // for a review. Off until the owner turns it on; a person sends each one
    // from their own phone. reviewsSupported: whether the server has the
    // columns, as above.
    reviewsSupported: false, reviewLink: '', reviewRequestsOn: false,
    // v241 (migration 082): clients ordering from their client page may pick
    // one of the business's free times (a request the office confirms). Off
    // until the owner turns it on in Settings > Online booking.
    // orderTimesSupported: whether the server has the column, as above.
    orderTimesSupported: false, orderTimesOn: false,
    // v246 (migration 085, audit PROD-1 and OPS-7, send-sheet.js
    // sendingSection): the name the business's texts show as from (up to 11
    // letters, digits and spaces), its own test mode and test lists, and
    // whether the office is emailed when a client orders online (on unless
    // switched off). sendingSupported: whether the server has the columns.
    sendingSupported: false, smsName: '', smsNameApproved: '', testModeOn: false, testEmails: '', testNumbers: '', orderAlertsOn: true,
    // v246 (migration 085, audit PROD-2, payment-details.js): whether the
    // business is registered for GST (the starting setting for new invoices
    // and quotes; true until the server has the column, as before), and how
    // its clients pay it: a bank account and/or its own words, and the days
    // they have. paymentSupported: whether the server has the columns.
    paymentSupported: false, gstRegistered: true,
    payBsb: '', payAccountName: '', payAccountNumber: '', payNote: '', payTermsDays: 14,
    // v255 (migration 089, audit DATA-4 and PROD-10): the state or territory
    // the business works in ('' until chosen: read from its address, else
    // NSW). Its clock and public holidays come from it: see state() and
    // timeZone(). stateSupported: whether the server has the column.
    stateSupported: false, state: '',
  };
  // availability.js holds the states, their clocks and their holidays.
  const P = () => window.Availability;
  const EMPTY_ME = { displayName: '', licenceNumber: '', phone: '', address: '' };

  // v246 review (R1-2): what the database's refusal of a name another
  // business on Scope uses means, in plain words.
  const NAME_TAKEN = 'Not saved. Another business on Scope already uses that name. Use your own business name, '
    + 'or tell Scope support in Help > Report a problem if it is yours.';

  function read(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? { ...fallback, ...JSON.parse(raw) } : { ...fallback };
    } catch (e) {
      // Private windows and cleared site data both land here. An org we
      // cannot read is an empty one, not a crash on boot.
      return { ...fallback };
    }
  }

  function write(key, value) {
    if (window.IS_DEMO) return; // the demo never replaces the real cached profile
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* not fatal */ }
  }

  const ROSTER_KEY = 'scope.roster.v1';
  // v237: user id -> email for the same people, so "What's new" can say who
  // booked a job (jobs.created_by is a user id). Its own key: the roster's
  // shape is read elsewhere (sync.js, the device owner check).
  const ROSTER_IDS_KEY = 'scope.roster-ids.v1';
  // The business's approved subcontractors (v166): [{ email, name, businessName }].
  // Kept apart from the roster because the app treats them differently: their
  // reports wait for the business to review and send.
  const SUBS_KEY = 'scope.subs.v1';

  // The demo is a made-up business (v165). It read the cached profile of
  // whoever last signed in on this device, so a tester trying the demo on
  // the owner's computer saw the real ABN, phone and email on every page.
  const DEMO_ORG = {
    ...EMPTY_ORG, id: '', name: 'Sample Pest Co Pty Ltd', tradingName: 'Sample Pest Co',
    abn: '00 000 000 000', licenceNumber: 'DEMO-0000', phone: '02 0000 0000',
    email: 'office@samplepest.example', address: '1 Example Street, Sampleton NSW 2000', website: '',
    // The demo shows the logo and brand colour settings too (v196): a change
    // there lasts the session (save, above) and never reaches a real row.
    logoSupported: true, colourSupported: true, referralSupported: true,
    // v210: the services can be changed for the session too.
    servicesSupported: true,
    // v212: office copies on, to the sample business's email, so the demo's
    // send sheet shows the office tick.
    officeCopySupported: true, officeCopyOn: true,
    // v214: the terms can be changed for the session too.
    termsSupported: true,
    // v228: and the working hours.
    hoursSupported: true,
    // v228: and review requests (off until switched on, as for a business).
    reviewsSupported: true,
    // v241: the sample business offers times to pick, so the sample agent's
    // page shows them (a real business starts with this off).
    orderTimesSupported: true, orderTimesOn: true,
    // v246: the sending settings can be changed for the session too.
    sendingSupported: true,
    // v246 (PROD-2): GST and how to pay, with a made-up bank account.
    paymentSupported: true, gstRegistered: true,
    payBsb: '000-000', payAccountName: 'Sample Pest Co', payAccountNumber: '00000000', payNote: '', payTermsDays: 14,
    // v255: and the state.
    stateSupported: true, state: 'NSW',
  };
  // Opened with &as=sub the demo is a subcontractor of the made-up business
  // (subcontractor.js): the business stays the provider, they are the inspector.
  const DEMO_ME = /[?&]as=sub(&|$)/.test(window.location.search || '')
    ? { displayName: 'Jordan Lee', licenceNumber: 'DEMO-0002', phone: '0400 000 001', address: '' }
    : { displayName: 'Sam Rivera', licenceNumber: 'DEMO-0001', phone: '0400 000 000', address: '' };
  // v218 (30-user test, B38): what was changed in the demo's Settings
  // (business details, logo, colour, services, terms, office copy) is kept
  // on this device until "Reset demo", like the demo's jobs. It used to
  // vanish on a reload straight after "Services saved". Its own key, never
  // the real cached profile.
  const DEMO_KEPT_KEY = 'scope.demo.org.v1' + (window.IS_TEST ? ':test' : '');
  function demoKept() {
    try {
      const v = JSON.parse(localStorage.getItem(DEMO_KEPT_KEY) || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) { return {}; }
  }
  function keepDemo(changes) {
    try {
      const next = Object.assign(demoKept(), changes || {});
      // Never what makes it the demo, or which business it is.
      delete next.id;
      localStorage.setItem(DEMO_KEPT_KEY, JSON.stringify(next));
      return true;
    } catch (e) { return false; }
  }
  let org = window.IS_DEMO ? { ...DEMO_ORG } : read(ORG_KEY, EMPTY_ORG);
  // v218 (B38): the demo's own saved Settings on top, never a business id.
  if (window.IS_DEMO) org = Object.assign(org, demoKept(), { id: '' });
  let me = window.IS_DEMO ? { ...DEMO_ME } : read(ME_KEY, EMPTY_ME);
  // email -> display name, for turning a job's assignedTo into something a
  // person recognises on a job list. Cached with the rest so a shared job list
  // still reads properly with no signal.
  // The demo has a made-up team of two (v200), so assigning a job and
  // blocking out someone's time can be tried.
  let roster = window.IS_DEMO ? { 'sam@samplepest.example': 'Sam Rivera', 'alex@samplepest.example': 'Alex Chen' } : read(ROSTER_KEY, {});
  let rosterIds = window.IS_DEMO ? { 'demo-sam': 'sam@samplepest.example', 'demo-alex': 'alex@samplepest.example' } : read(ROSTER_IDS_KEY, {});
  // v226 (OWN-9): a demo team member's details changed on the Team screen
  // reach the diary, the jobs and new reports, and are kept on this device
  // until "Reset demo". The rename used to say Saved and go nowhere, and was
  // lost on a reload. Its own key, never the real roster.
  const DEMO_TEAM_KEY = 'scope.demo.team.v1' + (window.IS_TEST ? ':test' : '');
  function demoTeamKept() {
    try {
      const v = JSON.parse(localStorage.getItem(DEMO_TEAM_KEY) || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) { return {}; }
  }
  const DEMO_ME_EMAIL = 'sam@samplepest.example';
  // What a demo change replaced, so clearDemoTeam puts it back exactly.
  const demoTouched = new Map();
  let demoMeBefore = null;
  function applyDemoTeam(kept) {
    for (const [email, d] of Object.entries(kept || {})) {
      if (!d || typeof d !== 'object') continue;
      const key = String(email).toLowerCase();
      if (d.displayName && Object.prototype.hasOwnProperty.call(roster, key)) roster[key] = d.displayName;
    }
  }
  if (window.IS_DEMO) {
    applyDemoTeam(demoTeamKept());
    // The demo's own person (Sam), unless it is opened as the subcontractor.
    const mine = demoTeamKept()[DEMO_ME_EMAIL];
    if (mine && !/[?&]as=sub(&|$)/.test(window.location.search || '')) {
      if (mine.displayName) me.displayName = mine.displayName;
      if (typeof mine.phone === 'string') me.phone = mine.phone;
      if (typeof mine.licenceNumber === 'string') me.licenceNumber = mine.licenceNumber;
    }
  }
  let subs = [];
  // v198: the demo's sample subcontractor, so the business's view labels
  // the two sample jobs assigned to them (demo.js) as a subcontractor's.
  if (window.IS_DEMO) subs = [{ email: 'jordan@leepest.example', name: 'Jordan Lee', businessName: 'Lee Pest Services' }];
  if (!window.IS_DEMO) {
    try { const raw = JSON.parse(localStorage.getItem(SUBS_KEY) || '[]'); if (Array.isArray(raw)) subs = raw; } catch (e) { /* none cached */ }
  }
  const lower = (s) => String(s || '').toLowerCase();
  // v214: the stored terms as report-terms.js keeps them, or null.
  function termsValue(v) {
    if (!v || typeof v !== 'object') return null;
    if (window.ReportTerms && typeof window.ReportTerms.clean === 'function') return window.ReportTerms.clean(v);
    return v.texts && typeof v.texts === 'object' ? v : null;
  }
  // v228: the stored working hours as working-hours.js keeps them, or null.
  function hoursValue(v) {
    if (!v || typeof v !== 'object') return null;
    if (window.WorkingHours && typeof window.WorkingHours.clean === 'function') return window.WorkingHours.clean(v);
    return v.days && typeof v.days === 'object' ? v : null;
  }

  // What a document should show as the provider. tradingName first: a company
  // registered as one thing and known to clients as another should print the
  // name the client recognises.
  function businessName() {
    return org.tradingName || org.name || '';
  }

  // v226 (BREAK-7): what is wrong with an ABN as typed, in words, or '' when
  // it is fine (or blank: it is optional). 11 digits, spaces allowed, that
  // pass the ATO's check (take 1 from the first digit, weight each digit
  // 10, 1, 3, 5 ... 19, and the total divides by 89). The demo's
  // 00 000 000 000 is allowed. A typo used to print on every tax invoice.
  function abnProblem(text) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return '';
    if (/[^\d\s]/.test(raw)) return 'An ABN is 11 numbers. This one has letters or other characters in it.';
    const d = raw.replace(/\s/g, '');
    if (d.length !== 11) return `An ABN is 11 numbers. This one has ${d.length}.`;
    if (/^0{11}$/.test(d)) return '';
    const W = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
    const sum = d.split('').reduce((s, c, i) => s + (Number(c) - (i === 0 ? 1 : 0)) * W[i], 0);
    return sum % 89 === 0 ? '' : 'Those 11 numbers are not a real ABN: one is probably mistyped.';
  }

  window.Org = {
    get: () => ({ ...org }),
    me: () => ({ ...me }),
    businessName,
    abnProblem,
    NAME_TAKEN,
    // v246 (PROD-2): whether new invoices and quotes start with GST, and how
    // clients pay (PaymentDetails.fromOrg: tidied, with the days to pay).
    // Read through get(), so everything that reads the profile agrees.
    gstDefault: () => (window.Org.get() || {}).gstRegistered !== false,
    payment: () => (window.PaymentDetails ? window.PaymentDetails.fromOrg(window.Org.get()) : { bsb: '', accountNumber: '', accountName: '', note: '', termsDays: 14 }),

    // Never blank: an unrecognised login shows as its email address, because
    // "someone" is always more use than nothing on a shared job list.
    nameFor(email) {
      if (!email) return '';
      const key = String(email).toLowerCase();
      if (roster[key]) return roster[key];
      const sub = subs.find((s) => lower(s.email) === key);
      return (sub && sub.name) || email;
    },

    // v237: the email of a team member from their user id, or ''.
    emailForUser: (uid) => (uid && rosterIds[String(uid)]) || '',

    // Everyone on the team (v200): [{ email, name }], named people first.
    team: () => Object.entries(roster).map(([email, name]) => ({ email, name: name || email }))
      .sort((a, b) => (a.name === a.email) - (b.name === b.email) || a.name.localeCompare(b.name)),

    // The business's logo for a document header, or '' when there is none.
    logo: () => org.logoDataUrl || '',

    // The brand colour and what follows from it (brand.js): { colour, ink,
    // text, chosen }. Scope's green when the business has not chosen one.
    brand: () => (window.Brand ? window.Brand.brandFrom(org.brandColour) : { colour: '#0a6b37', ink: '#ffffff', text: '#0a6b37', chosen: false }),
    // The same as CSS custom properties, for a document root's style="".
    brandVars: () => (window.Brand ? window.Brand.cssVars(org.brandColour) : ''),
    // The referral reward in cents (v198): $50 until the business sets one.
    referralCreditCents: () => (Number.isInteger(org.referralCreditCents) && org.referralCreditCents >= 0 ? org.referralCreditCents : 5000),
    // v220: whether the owner has the reminder emails on (Settings > Reminder
    // emails), on a server that has the switch. The job screen's plan line
    // reads it. The server checks the switch itself before anything is sent.
    remindersOn: () => !!(org.remindersSupported && org.remindersOn === true),

    // Approved subcontractors of this business (empty for a subcontractor's
    // own login, which cannot see the list).
    subcontractors: () => subs.map((s) => ({ ...s })),
    isSubcontractorEmail: (email) => !!email && subs.some((s) => lower(s.email) === lower(email)),
    // v218 (30-user test, B34): the demo has no server to read sub_roster
    // from, so the Subcontractors screen hands over who is working for the
    // business after an approval or a removal. Demo only; live reads the
    // list from the server (refresh, below).
    // v218 (B38): forgets the demo's kept Settings ("Reset demo").
    clearDemoSettings() {
      try { localStorage.removeItem(DEMO_KEPT_KEY); } catch (e) { /* nothing kept */ }
      window.Org.clearDemoTeam();
    },
    // v226 (OWN-9): the demo team's own names again ("Reset demo", and the
    // suite between tests).
    clearDemoTeam() {
      try { localStorage.removeItem(DEMO_TEAM_KEY); } catch (e) { /* nothing kept */ }
      for (const [key, was] of demoTouched) {
        if (was === undefined) delete roster[key]; else roster[key] = was;
      }
      demoTouched.clear();
      if (demoMeBefore) { me = demoMeBefore; demoMeBefore = null; }
      if (window.IS_DEMO) {
        roster['sam@samplepest.example'] = 'Sam Rivera';
        roster['alex@samplepest.example'] = 'Alex Chen';
        me = { ...DEMO_ME };
      }
    },
    // v226 (OWN-9): the demo's Team screen saved a person's details. Demo
    // only; the real app reads the team from the server.
    demoTeamKept: () => (window.IS_DEMO ? demoTeamKept() : {}),
    setDemoTeamMember(email, details) {
      if (!window.IS_DEMO || !email) return false;
      const key = String(email).toLowerCase();
      const d = {
        displayName: String((details && details.displayName) || '').trim(),
        phone: String((details && details.phone) || '').trim(),
        licenceNumber: String((details && details.licenceNumber) || '').trim(),
      };
      try {
        const all = demoTeamKept();
        all[key] = d;
        localStorage.setItem(DEMO_TEAM_KEY, JSON.stringify(all));
      } catch (e) { /* this visit only */ }
      if (d.displayName) {
        if (!demoTouched.has(key)) demoTouched.set(key, Object.prototype.hasOwnProperty.call(roster, key) ? roster[key] : undefined);
        roster[key] = d.displayName;
      }
      if (key === DEMO_ME_EMAIL && !/[?&]as=sub(&|$)/.test(window.location.search || '')) {
        if (!demoMeBefore) demoMeBefore = { ...me };
        me = { ...me, displayName: d.displayName || me.displayName, phone: d.phone, licenceNumber: d.licenceNumber };
      }
      document.dispatchEvent(new Event('scope-org'));
      return true;
    },
    // The suite only: what the demo keeps, and the key it keeps it under.
    _demoKept: () => ({ key: DEMO_KEPT_KEY, value: demoKept() }),
    setDemoSubcontractors(list) {
      if (!window.IS_DEMO || !Array.isArray(list)) return false;
      subs = list.filter((r) => r && r.email).map((r) => ({
        email: String(r.email).toLowerCase(),
        name: r.name || r.businessName || r.email,
        businessName: r.businessName || '',
      }));
      document.dispatchEvent(new Event('scope-org'));
      return true;
    },

    // The provider block every document carries. One place, so a report, an
    // invoice and an email cannot disagree about who issued them.
    provider: () => ({
      providerName: businessName(),
      providerPhone: org.phone || '',
      providerEmail: org.email || '',
      providerAddress: org.address || '',
      signedOnBehalfOf: businessName(),
      // A Safe Work Method Statement is handed to a principal contractor who
      // checks both of these before anyone is allowed on site, so they belong
      // in the block every document draws from rather than being retyped.
      providerAbn: org.abn || '',
      providerLicence: org.licenceNumber || '',
    }),

    // The signing technician's own details, for the inspector section.
    inspector: () => ({
      inspectorName: me.displayName || '',
      inspectorLicence: me.licenceNumber || '',
      inspectorPhone: me.phone || org.phone || '',
      inspectorAddress: me.address || '',
    }),

    // Turns a chosen image into something small enough to keep in the
    // business record and print on every report: at most 480 x 200 pixels,
    // PNG (which keeps a see-through background) unless that comes out too
    // big, then JPEG on white. Resolves to a data: URL, or throws a sentence
    // a person can act on.
    async prepareLogo(file) {
      if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type || '')) {
        throw new Error('Choose a PNG or JPG picture of your logo.');
      }
      const url = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('That picture could not be read. Try a different file.'));
          el.src = url;
        });
        const scale = Math.min(1, 480 / img.naturalWidth, 200 / img.naturalHeight);
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        let out = canvas.toDataURL('image/png');
        if (out.length > 150000) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          out = canvas.toDataURL('image/jpeg', 0.85);
        }
        if (out.length > 190000) throw new Error('That picture is too detailed to use as a logo. Try a simpler one.');
        return out;
      } finally {
        URL.revokeObjectURL(url);
      }
    },

    // Refreshes from the server. Best-effort and never throws: the app must
    // open on a cached profile when there is no signal, and an org that
    // cannot be refreshed is not a reason to stop working.
    // v255: the business's state ('NSW'...), always one: what it chose, else
    // its address's, else NSW. And the clock that goes with it, for a time
    // that must read the same whatever this device is set to.
    state() { return P() ? P().stateOf(window.Org.get()) : 'NSW'; },
    timeZone() { return P() ? P().zoneOf(P().stateOf(window.Org.get())) : 'Australia/Sydney'; },
    clockName() { return P() ? P().clockOf(P().stateOf(window.Org.get())) : 'Sydney'; },

    async refresh() {
      const client = window.supabaseClient;
      if (!client) return { ...org };
      try {
        const { data: orgRow } = await client
          .from('organisations').select('*').order('created_at').limit(1).maybeSingle();
        if (orgRow) {
          org = {
            id: orgRow.id || '',
            name: orgRow.name || '',
            tradingName: orgRow.trading_name || '',
            abn: orgRow.abn || '',
            licenceNumber: orgRow.licence_number || '',
            phone: orgRow.phone || '',
            email: orgRow.email || '',
            address: orgRow.address || '',
            website: orgRow.website || '',
            assistantSupported: Object.prototype.hasOwnProperty.call(orgRow, 'portal_assistant_enabled'),
            assistantEnabled: orgRow.portal_assistant_enabled === true,
            assistantNotes: orgRow.portal_assistant_notes || '',
            tester: orgRow.tester === true,
            logoSupported: Object.prototype.hasOwnProperty.call(orgRow, 'logo_data_url'),
            logoDataUrl: orgRow.logo_data_url || '',
            colourSupported: Object.prototype.hasOwnProperty.call(orgRow, 'brand_colour'),
            brandColour: (window.Brand ? window.Brand.normalise(orgRow.brand_colour) : String(orgRow.brand_colour || '')),
            referralSupported: Object.prototype.hasOwnProperty.call(orgRow, 'referral_credit_cents'),
            referralCreditCents: Number.isInteger(orgRow.referral_credit_cents) ? orgRow.referral_credit_cents : 5000,
            partsSupported: Object.prototype.hasOwnProperty.call(orgRow, 'parts_off'),
            partsOff: Array.isArray(orgRow.parts_off) ? orgRow.parts_off.filter((x) => typeof x === 'string') : [],
            squareSupported: Object.prototype.hasOwnProperty.call(orgRow, 'square_on'),
            squareOn: orgRow.square_on === true,
            servicesSupported: Object.prototype.hasOwnProperty.call(orgRow, 'services'),
            services: Array.isArray(orgRow.services) && orgRow.services.length ? orgRow.services : null,
            officeCopySupported: Object.prototype.hasOwnProperty.call(orgRow, 'office_copy_email'),
            officeCopyOn: orgRow.office_copy_on === true,
            officeCopyEmail: typeof orgRow.office_copy_email === 'string' ? orgRow.office_copy_email : '',
            termsSupported: Object.prototype.hasOwnProperty.call(orgRow, 'report_terms'),
            reportTerms: termsValue(orgRow.report_terms),
            remindersSupported: Object.prototype.hasOwnProperty.call(orgRow, 'due_reminders_on'),
            aiLearningSupported: Object.prototype.hasOwnProperty.call(orgRow, 'ai_learning_off'),
            aiLearningOff: orgRow.ai_learning_off === true,
            aiLearningChangedAt: Number.isFinite(Number(orgRow.ai_learning_changed_at)) && orgRow.ai_learning_changed_at != null ? Number(orgRow.ai_learning_changed_at) : null,
            remindersOn: orgRow.due_reminders_on === true,
            remindersSince: Number.isFinite(Number(orgRow.due_reminders_since)) && orgRow.due_reminders_since != null ? Number(orgRow.due_reminders_since) : null,
            // v228 (migration 073): the working hours, null until chosen.
            hoursSupported: Object.prototype.hasOwnProperty.call(orgRow, 'working_hours'),
            workingHours: hoursValue(orgRow.working_hours),
            // v228 (migration 073): review requests, off until switched on.
            reviewsSupported: Object.prototype.hasOwnProperty.call(orgRow, 'review_link'),
            reviewLink: typeof orgRow.review_link === 'string' ? orgRow.review_link : '',
            reviewRequestsOn: orgRow.review_requests_on === true,
            // v241 (migration 082): times to pick with an order, off until on.
            orderTimesSupported: Object.prototype.hasOwnProperty.call(orgRow, 'order_times_on'),
            orderTimesOn: orgRow.order_times_on === true,
            // v246 (migration 085): the sending settings.
            sendingSupported: Object.prototype.hasOwnProperty.call(orgRow, 'sms_name'),
            smsName: typeof orgRow.sms_name === 'string' ? orgRow.sms_name : '',
            // v246 review (R1-2): the name Scope approved (only the server
            // side writes it); texts show smsName only when the two match.
            smsNameApproved: typeof orgRow.sms_name_approved === 'string' ? orgRow.sms_name_approved : '',
            testModeOn: orgRow.test_mode_on === true,
            testEmails: typeof orgRow.test_emails === 'string' ? orgRow.test_emails : '',
            testNumbers: typeof orgRow.test_numbers === 'string' ? orgRow.test_numbers : '',
            orderAlertsOn: orgRow.order_alerts_on !== false,
            // v246 (migration 085, PROD-2): GST and how clients pay.
            paymentSupported: Object.prototype.hasOwnProperty.call(orgRow, 'gst_registered'),
            gstRegistered: orgRow.gst_registered !== false,
            payBsb: typeof orgRow.pay_bsb === 'string' ? orgRow.pay_bsb : '',
            payAccountName: typeof orgRow.pay_account_name === 'string' ? orgRow.pay_account_name : '',
            payAccountNumber: typeof orgRow.pay_account_number === 'string' ? orgRow.pay_account_number : '',
            payNote: typeof orgRow.pay_note === 'string' ? orgRow.pay_note : '',
            payTermsDays: Number.isInteger(orgRow.pay_terms_days) ? orgRow.pay_terms_days : 14,
            // v255 (migration 089): the state it works in.
            stateSupported: Object.prototype.hasOwnProperty.call(orgRow, 'state'),
            state: P() ? P().cleanState(orgRow.state) : '',
          };
          write(ORG_KEY, org);
        } else if (window.Sync && window.Sync.isActiveSubcontractor && window.Sync.isActiveSubcontractor()) {
          // A subcontractor cannot read the organisations table. What they
          // are given about their host (sub_my_hosts, migration 048) is what
          // goes on the documents they produce: the host's name, licence and
          // logo as the provider, and their own name and licence as the
          // inspector.
          const s = window.Sync.subcontractor();
          const b = (s && s.business) || {};
          const m = (s && s.me) || {};
          org = {
            ...EMPTY_ORG,
            id: (s && s.orgId) || '',
            name: b.name || '', tradingName: b.tradingName || '', abn: b.abn || '',
            licenceNumber: b.licenceNumber || '', phone: b.phone || '', email: b.email || '',
            address: b.address || '', website: b.website || '',
            logoDataUrl: b.logoDataUrl || '',
            brandColour: (window.Brand ? window.Brand.normalise(b.brandColour) : String(b.brandColour || '')),
            // v214 (061): the host's terms go on the reports they sign.
            reportTerms: termsValue(b.reportTerms),
          };
          write(ORG_KEY, org);
          me = {
            displayName: m.fullName || '', licenceNumber: m.licenceNumber || '',
            phone: m.phone || '', address: '',
          };
          write(ME_KEY, me);
          roster = {};
          write(ROSTER_KEY, roster);
          rosterIds = {};
          write(ROSTER_IDS_KEY, rosterIds);
          subs = [];
          write(SUBS_KEY, subs);
          return { ...org };
        }

        const { data: people } = await client
          .from('user_roles').select('user_id, email, display_name');
        if (Array.isArray(people)) {
          const next = {};
          const ids = {};
          // v200: everyone on the team, named or not, so the assign picker
          // and Block out time can list the whole team. A blank name falls
          // through to the email in nameFor.
          for (const p of people) {
            if (p.email) next[String(p.email).toLowerCase()] = p.display_name || '';
            if (p.email && p.user_id) ids[String(p.user_id)] = String(p.email).toLowerCase();
          }
          roster = next;
          write(ROSTER_KEY, roster);
          rosterIds = ids;
          write(ROSTER_IDS_KEY, rosterIds);
        }

        // Approved subcontractors, for names on job lists and the "assign to"
        // picker. A database without migration 048 has no such function, and
        // that is simply an empty list.
        try {
          const { data: subRows, error: subError } = await client.rpc('sub_roster');
          if (!subError && Array.isArray(subRows)) {
            subs = subRows.filter((r) => r && r.email).map((r) => ({
              email: String(r.email).toLowerCase(),
              name: r.full_name || r.business_name || r.email,
              businessName: r.business_name || '',
            }));
            write(SUBS_KEY, subs);
          }
        } catch (e) { /* keep the cached list */ }

        const uid = window.Sync && window.Sync.currentUserId && window.Sync.currentUserId();
        if (uid) {
          const { data: meRow } = await client
            .from('user_roles').select('display_name, licence_number, phone, address')
            .eq('user_id', uid).maybeSingle();
          if (meRow) {
            me = {
              displayName: meRow.display_name || '',
              licenceNumber: meRow.licence_number || '',
              phone: meRow.phone || '',
              address: meRow.address || '',
            };
            write(ME_KEY, me);
          }
        }
      } catch (e) {
        console.warn('[org] could not refresh business details:', e.message || e);
      }
      // Anything drawn from the profile (parts.js) can catch up.
      document.dispatchEvent(new Event('scope-org'));
      return { ...org };
    },

    // Admin-only server-side (see migration 022's policy); this only decides
    // whether to bother asking.
    async save(changes) {
      if (window.IS_DEMO) {
        // The demo keeps a change on this device until "Reset demo" (v218,
        // B38; it was for the session only), and never writes the real
        // cached profile (see the read above). It used to answer "Business
        // details are not loaded yet." to every Save.
        org = { ...org, ...changes };
        keepDemo(changes);
        document.dispatchEvent(new Event('scope-org'));
        return { ...org };
      }
      const client = window.supabaseClient;
      if (!client || !org.id) throw new Error('Business details are not loaded yet.');
      const row = {
        name: changes.name, trading_name: changes.tradingName, abn: changes.abn,
        licence_number: changes.licenceNumber, phone: changes.phone,
        email: changes.email, address: changes.address, website: changes.website,
        updated_at: new Date().toISOString(),
      };
      if (org.assistantSupported && 'assistantEnabled' in changes) {
        row.portal_assistant_enabled = changes.assistantEnabled === true;
        row.portal_assistant_notes = String(changes.assistantNotes || '').slice(0, 3000);
      }
      if (org.logoSupported && 'logoDataUrl' in changes) {
        row.logo_data_url = String(changes.logoDataUrl || '');
      }
      if (org.colourSupported && 'brandColour' in changes) {
        row.brand_colour = window.Brand ? window.Brand.normalise(changes.brandColour) : String(changes.brandColour || '');
      }
      if (org.referralSupported && 'referralCreditCents' in changes) {
        const c = Math.round(Number(changes.referralCreditCents));
        row.referral_credit_cents = Number.isFinite(c) ? Math.max(0, Math.min(100000, c)) : 5000;
      }
      if (org.partsSupported && 'partsOff' in changes) {
        row.parts_off = Array.isArray(changes.partsOff) ? changes.partsOff.filter((x) => typeof x === 'string').slice(0, 40) : [];
      }
      if (org.squareSupported && 'squareOn' in changes) {
        row.square_on = changes.squareOn === true;
      }
      // v210 (migration 059): the whole list, or null for the starting list.
      if (org.servicesSupported && 'services' in changes) {
        row.services = Array.isArray(changes.services) && changes.services.length ? changes.services.slice(0, 100) : null;
      }
      // v212 (migration 060): office copies. Only written to a database that
      // has the columns; the address within the database's limit.
      if (org.officeCopySupported && 'officeCopyOn' in changes) {
        row.office_copy_on = changes.officeCopyOn === true;
        row.office_copy_email = String(changes.officeCopyEmail || '').trim().slice(0, 254);
      }
      // v214 (migration 061): the terms, or null for Scope's wording.
      if (org.termsSupported && 'reportTerms' in changes) {
        row.report_terms = termsValue(changes.reportTerms);
      }
      // v220 (migration 069): the reminder emails switch. Turning it on
      // records when; turning it off clears that.
      if (org.remindersSupported && 'remindersOn' in changes) {
        const on = changes.remindersOn === true;
        row.due_reminders_on = on;
        if (on && !org.remindersOn) row.due_reminders_since = Date.now();
        if (!on) row.due_reminders_since = null;
        changes = { ...changes, remindersOn: on, remindersSince: on ? (org.remindersOn ? org.remindersSince : row.due_reminders_since) : null };
      }
      // v225 (migration 071): the AI choice, only when the owner changed it
      // on this screen. The server stamps when.
      if (org.aiLearningSupported && 'aiLearningOff' in changes) {
        row.ai_learning_off = changes.aiLearningOff === true;
        if (row.ai_learning_off !== (org.aiLearningOff === true)) changes = { ...changes, aiLearningChangedAt: Date.now() };
      }
      // v228 (migration 073): the working hours, only from the Working hours
      // screen, and only to a database that has the column.
      if (org.hoursSupported && 'workingHours' in changes) {
        row.working_hours = hoursValue(changes.workingHours);
      }
      // v228 (migration 073): review requests, only from Settings and only
      // to a database that has the columns. The link within its limit.
      if (org.reviewsSupported && 'reviewRequestsOn' in changes) {
        row.review_requests_on = changes.reviewRequestsOn === true;
        // v228 review (R1-4): "Https://" (a phone's auto-capitals) is sent
        // as "https://", so the rest of Settings is never refused for it.
        row.review_link = String(changes.reviewLink || '').trim().replace(/^https:\/\//i, 'https://').slice(0, 500) || null;
      }
      // v241 (migration 082): times to pick with an order, only from
      // Settings and only to a database that has the column.
      if (org.orderTimesSupported && 'orderTimesOn' in changes) {
        row.order_times_on = changes.orderTimesOn === true;
      }
      // v246 (migration 085): the sending settings, only from Settings and
      // only to a database that has the columns, within its limits.
      if (org.sendingSupported && 'smsName' in changes) {
        row.sms_name = String(changes.smsName || '').trim().slice(0, 11);
        row.test_mode_on = changes.testModeOn === true;
        row.test_emails = String(changes.testEmails || '').trim().slice(0, 2000);
        row.test_numbers = String(changes.testNumbers || '').trim().slice(0, 1000);
        row.order_alerts_on = changes.orderAlertsOn !== false;
      }
      // v246 (migration 085, PROD-2): GST and how clients pay, only from
      // Settings and only to a database that has the columns.
      if (org.paymentSupported && 'gstRegistered' in changes) {
        const P = window.PaymentDetails;
        const days = Number(changes.payTermsDays);
        row.gst_registered = changes.gstRegistered !== false;
        row.pay_bsb = P ? P.cleanBsb(changes.payBsb) : String(changes.payBsb || '').trim();
        row.pay_account_number = P ? P.cleanAccount(changes.payAccountNumber) : String(changes.payAccountNumber || '').trim();
        row.pay_account_name = row.pay_bsb ? String(changes.payAccountName || '').trim().slice(0, 100) : '';
        row.pay_note = String(changes.payNote || '').trim().slice(0, 200);
        row.pay_terms_days = Number.isInteger(days) && days >= 0 && days <= 120 ? days : 14;
      }
      // v255 (migration 089): the state, only from Settings and only to a
      // database that has the column.
      if (org.stateSupported && 'state' in changes) row.state = (P() && P().cleanState(changes.state)) || null;
      const { data, error } = await client
        .from('organisations').update(row).eq('id', org.id).select('id');
      // v246 review (R1-2, migration 085 section C): a name another
      // business on Scope uses is refused by the database, in its words.
      if (error && String(error.code) === '23505' && /business name/.test(String(error.message || ''))) {
        throw new Error(NAME_TAKEN);
      }
      if (error) throw error;
      // A row-level policy that refuses an update raises no error — Postgres
      // updates nothing and PostgREST reports success. Same silent shape the
      // sync layer already guards against.
      if (Array.isArray(data) && data.length === 0) {
        throw new Error('Not saved — only the owner can change the business details.');
      }
      org = { ...org, ...changes };
      write(ORG_KEY, org);
      document.dispatchEvent(new Event('scope-org'));
      return { ...org };
    },
  };
})();
