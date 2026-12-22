// ---------------------------------------------------------------------------
// parts.js - which optional parts of Scope a business uses (v174).
//
// PURPOSE   Scope grew a screen for everything a pest business might do:
//           enquiries, follow-ups, referrals, safety statements, an SOP
//           library, a station register, business figures, invoices, a booking
//           assistant. A one-person business uses three of them and looks at
//           all of them. Each is now a switch in Settings. Switched off, a
//           part leaves the menus; nothing is deleted, and switching it back
//           on brings everything in it back.
// HOW       The business's choice is a list of part ids kept on its own row
//           (organisations.parts_off, migration 049) and cached with the rest
//           of the profile (org.js), so it holds with no signal. Here it
//           becomes classes on <body> ("part-off-referrals"), and styles.css
//           hides that part's way in. Nothing else in the app has to know.
//           A business that exists already has nothing switched off.
// v246:     (audit PROD-7, migration 085) A new business starts with
//           Invoices, Enquiries and Follow-ups ON and the rest off
//           (NEW_BUSINESS_OFF, the column's default). It used to start with
//           all of them off, and a new owner found no Invoice button and
//           thought Scope could not invoice. The welcome card (help-ui.js)
//           says which are on and where to switch on the others.
// v225:     "Help improve Scope's AI" (Data Agreement clause 8.3) is offered
//           here too, but kept in its own column (organisations.
//           ai_learning_off, migration 071), never in this list: an older
//           app saving this list could otherwise switch it back on. Anything
//           that ever gathers photos or findings to teach Scope's AI must
//           skip a business that has it off.
// EXPOSES   window.Parts = { PARTS, NEW_BUSINESS_OFF, off, isOn, apply,
//           settingsSection, aiLearningOn, aiLearningSection, onNames,
//           isNewBusinessChoice }
// DEPENDS   Org (org.js) for the list; styles.css for the hiding.
// TESTS     tests/run-tests.js - "Quiet mode" group.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  // `hides` is what styles.css hides for body.part-off-<id>. It is here as
  // well so a test can hold the two together.
  const PARTS = [
    { id: 'invoices', label: 'Invoices and Xero', blurb: 'The Invoice button on a job. Leave it off if you invoice from your accounts package.', hides: ['#view-invoice-btn'] },
    { id: 'enquiries', label: 'Enquiries', blurb: 'The Enquiries tab: people who have asked for a quote or a call back.', hides: ['#tab-leads', '#open-leads-btn'] },
    { id: 'followups', label: 'Follow-ups', blurb: 'Customers due or overdue for their next service, and the line about them on the home screen.', hides: ['#open-followups-btn', '#followups-banner'] },
    { id: 'referrals', label: 'Referrals', blurb: 'Who sends you work, and what they are owed for it.', hides: ['#open-referrals-btn'] },
    { id: 'swms', label: 'Safety statements', blurb: 'Safe work method statements, for builders and commercial sites.', hides: ['#open-swms-btn'] },
    { id: 'sops', label: 'SOP library', blurb: 'Your written procedures.', hides: ['#open-sops-btn'] },
    { id: 'stations', label: 'Station register', blurb: 'Bait and monitoring stations by property, and their QR stickers.', hides: ['#open-assets-btn'] },
    { id: 'figures', label: 'Business figures', blurb: 'Money in, work done and what is coming up.', hides: ['#open-business-btn'] },
    { id: 'assistant', label: 'Booking assistant', blurb: 'The chat box in the Diary that books and moves jobs when you ask it to.', hides: ['#agent-open'] },
  ];
  const KNOWN = new Set(PARTS.map((p) => p.id));
  // v246 (audit PROD-7): what a new business starts with switched off, the
  // same list as organisations.parts_off's default (migration 085).
  const NEW_BUSINESS_OFF = ['referrals', 'swms', 'sops', 'stations', 'figures', 'assistant'];

  // The ids switched off for this business. Anything unknown is ignored: an
  // older app meeting a newer list must not hide the wrong thing.
  function off() {
    const org = window.Org && window.Org.get ? window.Org.get() : null;
    const list = org && Array.isArray(org.partsOff) ? org.partsOff : [];
    return list.filter((id) => KNOWN.has(id));
  }

  function isOn(id) { return !off().includes(id); }

  // v246 (PROD-7): the names of the parts switched on, in menu order.
  const onNames = () => PARTS.filter((p) => isOn(p.id)).map((p) => p.label);
  // Whether the business still has exactly what a new business starts with
  // (nobody has chosen yet).
  function isNewBusinessChoice() {
    const now = off().slice().sort().join(',');
    return now === NEW_BUSINESS_OFF.slice().sort().join(',');
  }

  function apply() {
    if (!document.body) return;
    const offNow = new Set(off());
    for (const p of PARTS) document.body.classList.toggle('part-off-' + p.id, offNow.has(p.id));
  }

  // The "What you use" part of Settings. Returns the element to put on the
  // screen and a way to read back what is now switched off.
  function settingsSection() {
    const offNow = new Set(off());
    const node = document.createElement('div');
    node.className = 'parts-settings';
    const head = document.createElement('h3');
    head.className = 'business-subhead';
    head.textContent = 'What you use';
    const about = document.createElement('p');
    about.className = 'business-hint';
    about.textContent = 'Switch off the parts of Scope you do not use and they leave the menus, for everyone in the business. '
      + 'Nothing is deleted: switch one back on and everything in it is still there.';
    node.append(head, about);
    const boxes = [];
    for (const p of PARTS) {
      const row = document.createElement('label');
      row.className = 'parts-row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = 'part-' + p.id;
      box.checked = !offNow.has(p.id);
      const words = document.createElement('span');
      words.className = 'parts-words';
      const name = document.createElement('strong');
      name.textContent = p.label;
      const blurb = document.createElement('span');
      blurb.className = 'parts-blurb';
      blurb.textContent = p.blurb;
      words.append(name, blurb);
      row.append(box, words);
      node.appendChild(row);
      boxes.push([p.id, box]);
    }
    // v225: ids this section does not show (the AI choice below, or a part
    // a newer app knows) are kept as they were, not dropped on save.
    const others = rawList().filter((id) => !KNOWN.has(id));
    return { node, value: () => others.concat(boxes.filter(([, box]) => !box.checked).map(([id]) => id)) };
  }

  function rawList() {
    const org = window.Org && window.Org.get ? window.Org.get() : null;
    return org && Array.isArray(org.partsOff) ? org.partsOff.filter((id) => typeof id === 'string') : [];
  }

  // ---------- "Help improve Scope's AI" (v225) ----------
  // An opt-out, never asked up front: on until the owner switches it off.
  function aiLearningOn(org) {
    const o = org || (window.Org && window.Org.get ? window.Org.get() : null);
    return !(o && o.aiLearningOff === true);
  }
  function aiLearningSection() {
    const node = document.createElement('div');
    node.className = 'ai-learning-settings';
    const head = document.createElement('h3');
    head.className = 'business-subhead';
    head.textContent = 'Help improve Scope\'s AI';
    const row = document.createElement('label');
    row.className = 'parts-row';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.id = 'ai-learning-on';
    box.checked = aiLearningOn();
    const org = window.Org && window.Org.get ? window.Org.get() : null;
    const words = document.createElement('span');
    words.className = 'parts-words';
    const name = document.createElement('strong');
    name.textContent = 'Use our jobs to make Scope\'s AI better';
    const blurb = document.createElement('span');
    blurb.className = 'parts-blurb';
    blurb.textContent = 'Photos, findings and report wording from your jobs help teach Scope to spot termites, moisture and other findings, '
      + 'with names, addresses, phone numbers, signatures and photo locations removed first, and photos of people left out. '
      + 'They are never sold or shown to another business. Switch this off at any time: from then on none of your jobs are used. '
      + 'Your price and features stay the same either way.';
    words.append(name, blurb);
    if (org && org.aiLearningChangedAt) {
      const when = document.createElement('span');
      when.className = 'parts-blurb ai-learning-when';
      when.textContent = `Last changed ${new Date(org.aiLearningChangedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}.`;
      words.appendChild(when);
    }
    row.append(box, words);
    node.append(head, row);
    return { node, value: () => box.checked };
  }

  // The profile is read from this phone at once, then from the server when
  // there is a signal (org.js says when).
  document.addEventListener('scope-org', apply);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
  else apply();

  window.Parts = { PARTS, NEW_BUSINESS_OFF, off, isOn, apply, settingsSection, aiLearningOn, aiLearningSection, onNames, isNewBusinessChoice };
})();
