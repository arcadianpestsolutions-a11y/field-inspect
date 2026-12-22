// ===========================================================================
// report-terms.js - the business's own terms on its reports (v214, E7-E9).
//
// Every report prints terms at the end. Until v214 they were Scope's wording
// for every business. The owner can now write their own, one text per kind
// of report, in Settings > Terms on your reports. Each starts as Scope's
// wording, which stays the default and is never changed here.
//
//   KINDS                   the texts the owner can change, in order
//   keyFor(report, job)     which text a report uses
//   scopeText(key)          Scope's wording as plain text (the starting text)
//   termsHtml(report, job, builtinHtml)
//                           what a report prints and shows (see below)
//   snapshot(report, job)   the text frozen into a report when it is signed
//   paragraphs(text)        plain text as escaped HTML paragraphs
//   clean(value)            the value kept on the business row
//   openEditor()            the owner's screen
//
// Which text a report prints:
//   - Signed with a frozen copy (sections.signedTerms, from v214): that
//     copy. A copy of Scope's wording prints Scope's built-in layout while
//     the wording is the same, so it looks as it always has.
//   - Signed before v214 (no frozen copy): Scope's built-in text, exactly as
//     before. Nothing about an old report changes.
//   - Not signed yet: the business's own text for that kind when it has one,
//     otherwise Scope's built-in text.
//
// Kept on the business row (organisations.report_terms, migration 061) as
// { v: 1, texts: { key: text } }. Only texts that differ from Scope's
// wording are kept. A database without 061 has no column: the editor says
// saving needs a server update, and every report prints Scope's wording.
// The pre-visit agreement is Scope's server's and is not changed here.
//
// v246 (audit PROD-14): CLAUSES THAT STAY. On the two inspection reports
// (AS 4349.3 and AS 3660.2) clauses 1, 2, 2a, 5 and 6 are locked: the
// nature of the inspection, its scope, the non-invasive limitation, the
// limitations and the notice about photos and software. Those are the limits
// that protect the business in a dispute, and the report still prints
// "Checked against" the Standard. The owner can add words to them (before,
// after, or at the end of a clause) but cannot take a word out: the editor
// will not save, the database refuses it too (migration 085,
// organisations_terms_keep), and a stored text missing one prints with the
// missing clause added back.
//
// SECURITY: the owner's text is printed through escapeHtml, one <p> per
// paragraph and <br> for a single line break. Nothing the owner types is
// ever read as HTML.
//
// EXPOSES: window.ReportTerms
// ===========================================================================
(() => {
  'use strict';

  const MAX_CHARS = 15000;
  // The server keeps the whole value under 256 KB (migration 061).
  const MAX_SAVED_BYTES = 250 * 1024;

  const KINDS = [
    { key: 'inspection_4349', label: 'Timber pest inspection (AS 4349.3)', about: 'Pre-purchase and other timber pest inspections.' },
    { key: 'inspection_3660', label: 'Termite inspection (AS 3660.2)', about: 'Regular termite inspections.' },
    { key: 'general_pest', label: 'General pest treatment report', about: 'General pest and other pest treatments.' },
    { key: 'action_plan', label: 'Action plan (existing building)', about: 'Termite management action plans for a building that is already up.' },
    { key: 'action_plan_new', label: 'Action plan (new building work)', about: 'Action plans written under AS 3660.1.' },
    { key: 'certificate', label: 'Certificate (existing building)', about: 'Certificates of installation for a building that is already up.' },
    { key: 'certificate_new', label: 'Certificate (new building work)', about: 'Certificates written under AS 3660.1.' },
    { key: 'certificate_bait', label: 'Certificate for a baiting system only', about: 'Used when the only system on a certificate is a baiting system. Leave it blank to use the certificate text above.', optional: true },
    { key: 'monitoring', label: 'Monitoring and service records', about: 'Monitoring station visits and service records.' },
  ];
  const KEYS = new Set(KINDS.map((k) => k.key));
  // v246 (audit PROD-14): the clauses that stay, by kind.
  const LOCKED = {
    inspection_4349: ['1', '2', '2a', '5', '6'],
    inspection_3660: ['1', '2', '2a', '5', '6'],
  };
  const kindOf = (key) => KINDS.find((k) => k.key === key) || null;

  const BAIT = 'Termite baiting system';
  const KNOWN_SYSTEMS = ['Chemical soil treated zone', 'Reticulation system', BAIT,
    'Physical barrier — sheet', 'Physical barrier — granular', 'Collar / penetration seal'];

  const esc = (s) => (window.Common ? window.Common.escapeHtml(s) : String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
  const toast = (m) => (window.Common ? window.Common.toast(m) : console.log(m));

  // ---------- Text ----------
  // Line endings made one kind, spaces at line ends dropped, no more than
  // one blank line in a row, nothing at either end.
  function normalise(text) {
    return String(text == null ? '' : text)
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  // For comparing wording only: every run of spaces and line breaks is one space.
  const squash = (text) => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'", nbsp: ' ' };
  // Scope's built-in HTML as plain text: one paragraph per <p>, the tags
  // dropped. The note to the business about legal advice (class
  // "empty-hint") is Scope's note about its own wording, not a term, and is
  // left out.
  function plainFromHtml(html) {
    const out = [];
    const re = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
    let m;
    while ((m = re.exec(String(html || '')))) {
      if (/empty-hint/.test(m[1])) continue;
      const text = m[2].replace(/<[^>]+>/g, '')
        .replace(/&(#39|[a-z]+);/g, (all, name) => (Object.prototype.hasOwnProperty.call(ENTITIES, name) ? ENTITIES[name] : all))
        .replace(/\s+/g, ' ').trim();
      if (text) out.push(text);
    }
    return out.join('\n\n');
  }

  function builtinHtml(key) {
    const P = window.ReportPrint;
    return P && typeof P.builtinTermsHtml === 'function' ? P.builtinTermsHtml(key) : '';
  }
  // Scope's wording for a kind, as the owner starts editing it. The
  // baiting-only certificate has none of its own: blank means the
  // certificate text.
  function scopeText(key) {
    if (key === 'certificate_bait') return '';
    return plainFromHtml(builtinHtml(key));
  }

  // ---------- Clauses that stay (v246, audit PROD-14) ----------
  // Scope's clauses for a kind: [{ no: '2a', title: 'Non-invasive
  // limitation', text }], from its wording ("2a. Non-invasive limitation. ...").
  function clausesOf(key) {
    return scopeText(key).split(/\n\n/).map((p) => {
      const m = /^(\d+a?)\.\s+([^.]+)\./.exec(p);
      return m ? { no: m[1], title: m[2].trim(), text: p } : null;
    }).filter(Boolean);
  }
  function lockedClauses(key) {
    const nos = LOCKED[key] || [];
    return clausesOf(key).filter((c) => nos.includes(c.no));
  }
  // The locked clauses this text no longer has word for word (more words
  // around them are fine). Blank text is Scope's wording, so none.
  function missingLocked(key, text) {
    const t = squash(text);
    if (!t) return [];
    return lockedClauses(key).filter((c) => !t.includes(squash(c.text)));
  }
  // A stored text that lacks one (saved before v246, or by an older app)
  // prints with it added back at the end.
  function withLocked(key, text) {
    const missing = missingLocked(key, text);
    return missing.length ? `${normalise(text)}\n\n${missing.map((c) => c.text).join('\n\n')}` : text;
  }
  // v246 review (R2-1): the rule is "the whole clause, word for word", so
  // the words say where the owner's own words can go: around it, not in it.
  const lockedWords = (kind, c) => `The ${kind ? kind.label : 'inspection'} terms must keep clause ${c.no} (${c.title}) word for word. Put your own words before or after it, not inside it.`;

  // v246 review (R1-4): Scope's own wording follows the report's answers
  // (report-print.js fitTermsToAnswers): an inspection that recorded
  // invasive work, with the owner's permission, does not say it was
  // non-invasive. The business's own terms must carry clauses 1 and 2a word
  // for word, so the same fitting is done to them: each locked clause is
  // swapped for Scope's fitted wording of it when that differs. Nothing
  // else in the owner's text is touched. Only for the Standard the report
  // is written to (clause 2 of that Standard is in the fitted wording).
  function fitToAnswers(key, text, report) {
    const locked = lockedClauses(key);
    const P = window.ReportPrint;
    if (!locked.length || !report || !P || typeof P.termsHtmlFor !== 'function') return text;
    const fitted = plainFromHtml(P.termsHtmlFor(report)).split(/\n\n/);
    const two = locked.find((c) => c.no === '2');
    if (two && !fitted.some((p) => squash(p) === squash(two.text))) return text;
    let out = String(text == null ? '' : text);
    for (const c of locked) {
      const f = fitted.find((p) => p.startsWith(`${c.no}. `));
      if (!f || squash(f) === squash(c.text)) continue;
      const words = c.text.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      out = out.replace(new RegExp(words.join('\\s+')), () => f);
    }
    return out;
  }

  // Plain text as HTML: a blank line starts a paragraph, a single line
  // break stays a line break. Every character escaped.
  function paragraphs(text) {
    const clean = normalise(text);
    if (!clean) return '';
    return clean.split(/\n\s*\n/)
      .map((p) => `<p class="terms-own">${esc(p.trim()).replace(/\n/g, '<br>')}</p>`)
      .join('\n');
  }

  // ---------- What the business has ----------
  // { key: text } for the texts that are the business's own. Anything
  // unexpected in the stored value is ignored rather than printed.
  function textsFrom(value) {
    const out = {};
    const texts = value && typeof value === 'object' && value.texts && typeof value.texts === 'object' ? value.texts : null;
    if (!texts) return out;
    for (const key of Object.keys(texts)) {
      if (!KEYS.has(key) || typeof texts[key] !== 'string') continue;
      const t = normalise(texts[key]).slice(0, MAX_CHARS);
      if (t) out[key] = t;
    }
    return out;
  }
  function stored() {
    const org = window.Org && typeof window.Org.get === 'function' ? (window.Org.get() || {}) : {};
    return org.reportTerms || null;
  }
  const businessTexts = () => textsFrom(stored());
  function ownText(key, texts) {
    const t = (texts || businessTexts())[key];
    return t && squash(t) !== squash(scopeText(key)) ? t : '';
  }
  function supported() {
    if (window.IS_DEMO) return true;
    const org = window.Org && typeof window.Org.get === 'function' ? (window.Org.get() || {}) : {};
    return !!org.termsSupported;
  }

  // The value kept on the business row: known kinds only, each within the
  // limit, and only where it differs from Scope's wording. Null when every
  // kind is Scope's wording.
  function clean(value) {
    const texts = {};
    const given = textsFrom(value);
    for (const kind of KINDS) {
      const t = given[kind.key];
      if (t && squash(t) !== squash(scopeText(kind.key))) texts[kind.key] = t;
    }
    return Object.keys(texts).length ? { v: 1, texts } : null;
  }

  // ---------- Which text a report uses ----------
  const isNewBuild = (standard) => /^AS 3660\.1/.test(String(standard || ''));
  // A certificate whose only known system is a baiting system.
  function isBaitOnly(report) {
    const ticked = (((report && report.sections) || {}).installation || {}).systemType;
    const list = Array.isArray(ticked) ? ticked : (ticked ? [ticked] : []);
    const known = list.filter((s) => KNOWN_SYSTEMS.includes(s));
    return known.length === 1 && known[0] === BAIT;
  }
  // texts: the business's texts (defaults to the stored ones). The baiting
  // text is only chosen when the business has written one.
  function keyFor(report, job, texts) {
    const doc = report && report.documentType;
    const answers = (report && report.sections) || {};
    const pest = job ? job.jobType === 'pest_treatment' : doc === 'general_pest';
    if (pest) return 'general_pest';
    if (doc === 'termite_action_plan') return isNewBuild((answers.basis || {}).standardApplied) ? 'action_plan_new' : 'action_plan';
    if (doc === 'termite_certificate') {
      if (isBaitOnly(report) && ownText('certificate_bait', texts)) return 'certificate_bait';
      return isNewBuild((answers.installation || {}).standardApplied) ? 'certificate_new' : 'certificate';
    }
    if (doc === 'termite_monitoring' || doc === 'termite_service_record') return 'monitoring';
    const U = window.ReportSchemaUtils;
    const std = U && U.inspectionStandard ? U.inspectionStandard(report) : null;
    return (!std || std.code === 'as4349') ? 'inspection_4349' : 'inspection_3660';
  }

  // builtinHtml: Scope's built-in terms for this report, worked out by
  // report-print.js exactly as before v214.
  function termsHtml(report, job, builtin) {
    const fallback = typeof builtin === 'string' ? builtin : builtinHtml(keyFor(report, job));
    if (report && report.finalizedAt) {
      const frozen = report.sections && report.sections.signedTerms;
      if (!frozen || typeof frozen.text !== 'string' || !frozen.text.trim()) return fallback;
      if (frozen.source === 'scope' && squash(frozen.text) === squash(plainFromHtml(fallback))) return fallback;
      return paragraphs(frozen.text);
    }
    const key = keyFor(report, job);
    const own = ownText(key);
    return own ? paragraphs(fitToAnswers(key, withLocked(key, own), report)) : fallback;
  }

  // Frozen into report.sections.signedTerms at signing (report.js). Kept
  // under sections because sections are what sync; no schema has a section
  // with this id, so nothing prints it as a section.
  const PREVIEW_GRACE_MS = 400;
  function snapshot(report, job) {
    const key = keyFor(report, job);
    const own = ownText(key);
    // v218 review (P5, P6): Scope's wording as this report prints it, which
    // follows some of its answers (report-print.js fitTermsToAnswers), so
    // the frozen copy is what the client was shown.
    const P = window.ReportPrint;
    const pest = key === 'general_pest';
    const fitted = !pest && P && typeof P.termsHtmlFor === 'function' ? plainFromHtml(P.termsHtmlFor(report)) : '';
    return own
      ? { key, source: 'business', text: fitToAnswers(key, withLocked(key, own), report), at: Date.now() }
      : { key, source: 'scope', text: fitted || scopeText(key), at: Date.now() };
  }

  // How many kinds use the business's own wording.
  function ownCount() {
    const texts = businessTexts();
    return KINDS.filter((k) => ownText(k.key, texts)).length;
  }

  // ---------- Who may change them ----------
  // The owner, as the database says (organisations is written by admins).
  function canEdit() {
    if (window.Subcontractor && typeof window.Subcontractor.isSub === 'function' && window.Subcontractor.isSub()) return false;
    if (window.IS_DEMO) return true;
    const S = window.Sync;
    if (S && typeof S.isAdmin === 'function') return !!S.isAdmin();
    return true;
  }

  const bytesOf = (x) => {
    const text = JSON.stringify(x);
    try { return new TextEncoder().encode(text).length; } catch (e) { return text.length * 3; }
  };
  const TOO_LONG = 'Your terms are too long to save. Shorten them and try again.';

  // wanted: { key: text } from the editor. base: the texts the editor
  // started from, so a kind changed on another screen meanwhile, and not
  // here, keeps that change.
  async function save(wanted, base) {
    if (!window.Org || typeof window.Org.save !== 'function') throw new Error('Business details are not loaded yet.');
    if (!window.IS_DEMO && window.Org && typeof window.Org.refresh === 'function') await window.Org.refresh().catch(() => {});
    if (!supported()) throw new Error('Your terms cannot be saved until Scope\'s server has its next update. Until then reports print Scope\'s wording.');
    const theirs = businessTexts();
    const merged = {};
    for (const kind of KINDS) {
      const key = kind.key;
      const mine = normalise(wanted[key]);
      const started = normalise(base && base[key]);
      // Not changed here: whatever is stored now, which may be another
      // screen's change (or Scope's wording again, which is kept as nothing).
      if (mine === started) merged[key] = Object.prototype.hasOwnProperty.call(theirs, key) ? theirs[key] : '';
      else merged[key] = mine;
      if (merged[key].length > MAX_CHARS) throw new Error(`The ${kind.label} terms are too long. Keep them under ${MAX_CHARS.toLocaleString('en-AU')} characters.`);
      // v246 (PROD-14): never saved without a clause that stays.
      const gone = missingLocked(key, merged[key]);
      if (gone.length) throw new Error(lockedWords(kind, gone[0]));
    }
    const value = clean({ texts: merged });
    if (value && bytesOf(value) > MAX_SAVED_BYTES) throw new Error(TOO_LONG);
    try {
      await window.Org.save({ reportTerms: value });
    } catch (e) {
      if (e && /locked clause/i.test(String(e.message || ''))) throw new Error('Your terms are missing a clause that must stay (1, 2, 2a, 5 or 6 on an inspection report). Put it back and save again.');
      if (e && (e.code === '23514' || /23514|check constraint/i.test(String(e.message || '')))) throw new Error(TOO_LONG);
      throw e;
    }
    document.dispatchEvent(new Event('scope-terms'));
    return value;
  }

  // ---------- Settings > Terms on your reports (the owner) ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  async function openEditor() {
    if (!canEdit()) { toast('Only the business owner can change the terms.'); return; }
    if (!window.IS_DEMO && window.Org && typeof window.Org.refresh === 'function') await window.Org.refresh().catch(() => {});
    const editable = supported();
    const startTexts = businessTexts();
    // What each box holds: the business's text, or Scope's wording.
    const startedAs = {};
    for (const k of KINDS) startedAs[k.key] = startTexts[k.key] || scopeText(k.key);
    const working = { ...startedAs };
    let current = KINDS[0].key;

    const old = document.getElementById('terms-panel');
    if (old) old.remove();
    const panel = el('section', 'modal');
    panel.id = 'terms-panel';
    const card = el('div', 'business-card terms-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'terms-title');
    const h = el('h2', '', 'Terms on your reports');
    h.id = 'terms-title';
    card.appendChild(h);
    card.appendChild(el('p', 'business-hint',
      'The terms printed at the end of each kind of report. Each one starts as Scope\'s wording. '
      + 'A report keeps the terms it was signed with, so a change here only changes reports signed from now on.'));
    card.appendChild(el('p', 'business-hint terms-advice',
      'Scope\'s wording is a starting point, not legal advice. Have a solicitor read your terms before you rely on them.'));
    const agreement = el('p', 'business-hint terms-agreement',
      'The agreement clients accept before a visit is set on Scope\'s server and is not changed here.');
    agreement.id = 'terms-agreement-note';
    card.appendChild(agreement);
    if (!editable) {
      const note = el('p', 'business-hint services-locked',
        'You can read the terms, but your own cannot be saved until Scope\'s server has its next update. Until then every report prints Scope\'s wording.');
      note.id = 'terms-locked';
      card.appendChild(note);
    }

    const pickWrap = el('label', 'business-field');
    pickWrap.appendChild(el('span', 'business-label', 'Which report'));
    const pick = document.createElement('select');
    pick.id = 'terms-kind';
    for (const k of KINDS) {
      const o = document.createElement('option');
      o.value = k.key;
      o.textContent = k.label;
      pick.appendChild(o);
    }
    pickWrap.appendChild(pick);
    card.appendChild(pickWrap);

    const about = el('p', 'business-hint terms-about');
    about.id = 'terms-about';
    const state = el('p', 'terms-state');
    state.id = 'terms-state';
    state.setAttribute('aria-live', 'polite');
    card.append(about, state);

    const boxWrap = el('label', 'business-field');
    boxWrap.appendChild(el('span', 'business-label', 'Terms (a blank line starts a new paragraph)'));
    const box = document.createElement('textarea');
    box.id = 'terms-text';
    box.rows = 14;
    box.maxLength = MAX_CHARS;
    box.readOnly = !editable;
    box.spellcheck = true;
    boxWrap.appendChild(box);
    card.appendChild(boxWrap);
    const count = el('p', 'terms-count');
    count.id = 'terms-count';
    card.appendChild(count);
    // v246 (PROD-14): on an inspection report, which clauses stay.
    const lockedNote = el('p', 'business-hint terms-locked-clauses');
    lockedNote.id = 'terms-locked-clauses';
    card.appendChild(lockedNote);

    const tools = el('div', 'terms-tools');
    const reset = el('button', 'btn btn-outline', 'Put back Scope\'s wording');
    reset.type = 'button';
    reset.id = 'terms-reset';
    const previewBtn = el('button', 'btn btn-outline', 'Preview');
    previewBtn.type = 'button';
    previewBtn.id = 'terms-preview-btn';
    previewBtn.setAttribute('aria-expanded', 'false');
    if (editable) tools.append(reset);
    tools.append(previewBtn);
    card.appendChild(tools);
    const preview = el('div', 'terms-text terms-preview hidden');
    preview.id = 'terms-preview';
    card.appendChild(preview);

    function statusOf(key, text) {
      const t = normalise(text);
      const gone = missingLocked(key, t);
      if (gone.length) return `Clause ${gone[0].no} (${gone[0].title}) has been changed or taken out. It must stay as it is: put it back, or tap Put back Scope's wording.`;
      if (key === 'certificate_bait') return t ? 'Your own wording.' : 'Blank: certificates for a baiting system print the certificate text.';
      if (!t) return 'Empty. Write your terms, or put back Scope\'s wording.';
      return squash(t) === squash(scopeText(key)) ? 'Scope\'s wording.' : 'Your own wording.';
    }
    function drawPreview() {
      const t = normalise(box.value);
      let html;
      if (current === 'certificate_bait' && !t) {
        // v226 (bug hunt CODEA-3): blank prints the certificate text, which
        // is the business's own when it has written one, not always Scope's.
        const cert = normalise(working.certificate || '');
        html = cert && squash(cert) !== squash(scopeText('certificate')) ? paragraphs(cert) : builtinHtml('certificate');
      } else if (t && squash(t) === squash(scopeText(current))) html = builtinHtml(current);
      else html = paragraphs(t);
      preview.innerHTML = html || '<p class="empty-hint">Nothing to show.</p>';
    }
    function draw() {
      const kind = kindOf(current);
      pick.value = current;
      about.textContent = kind ? kind.about : '';
      const locked = lockedClauses(current);
      lockedNote.textContent = locked.length
        ? `Clauses ${locked.map((c) => c.no).join(', ').replace(/, ([^,]*)$/, ' and $1')} stay in these terms, word for word: they set out what the inspection could and could not find, and the notice about photos and software. Put your own words before or after them, not inside them.`
        : '';
      lockedNote.classList.toggle('hidden', !locked.length);
      box.value = working[current];
      state.textContent = statusOf(current, box.value);
      count.textContent = `${box.value.length.toLocaleString('en-AU')} of ${MAX_CHARS.toLocaleString('en-AU')} characters`;
      reset.disabled = current === 'certificate_bait' ? !normalise(box.value) : squash(box.value) === squash(scopeText(current));
      if (!preview.classList.contains('hidden')) drawPreview();
    }
    pick.addEventListener('change', () => {
      working[current] = box.value;
      current = KEYS.has(pick.value) ? pick.value : KINDS[0].key;
      draw();
    });
    box.addEventListener('input', () => {
      working[current] = box.value;
      state.textContent = statusOf(current, box.value);
      count.textContent = `${box.value.length.toLocaleString('en-AU')} of ${MAX_CHARS.toLocaleString('en-AU')} characters`;
      reset.disabled = current === 'certificate_bait' ? !normalise(box.value) : squash(box.value) === squash(scopeText(current));
      if (!preview.classList.contains('hidden')) drawPreview();
    });
    reset.addEventListener('click', () => {
      if (!editable) return;
      working[current] = scopeText(current);
      draw();
      toast(current === 'certificate_bait'
        ? 'Cleared: the certificate text is used. Tap Save to keep it.'
        : 'Scope\'s wording is back. Tap Save to keep it.');
    });
    // v214 review: a double tap opened the preview and shut it again. A
    // second tap within 400 ms of the first is let go.
    let previewAt = 0;
    previewBtn.addEventListener('click', () => {
      const now = Date.now();
      if (now - previewAt < PREVIEW_GRACE_MS) return;
      previewAt = now;
      const opening = preview.classList.contains('hidden');
      preview.classList.toggle('hidden', !opening);
      previewBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
      previewBtn.textContent = opening ? 'Hide the preview' : 'Preview';
      if (opening) drawPreview();
    });

    // v214 review: the second tap of a double tap on Save or Cancel landed on
    // Settings underneath and unticked "Send the office a copy" there. The
    // tap guard (dialog.js) lets that ghost tap go.
    const close = () => {
      if (window.Dialog && typeof window.Dialog.armTapGuard === 'function') window.Dialog.armTapGuard();
      panel.remove();
    };
    const dirty = () => KINDS.some((k) => normalise(working[k.key]) !== normalise(startedAs[k.key]));
    const actions = el('div', 'row gap');
    const cancel = el('button', 'btn btn-secondary flex1', editable ? 'Cancel' : 'Close');
    cancel.type = 'button';
    cancel.id = 'terms-cancel';
    let asking = false;
    cancel.addEventListener('click', async () => {
      if (asking) return;
      working[current] = box.value;
      if (editable && dirty() && window.Common) {
        asking = true;
        let go = false;
        try {
          go = await window.Common.askConfirm('Your changes to the terms will be lost.',
            { title: 'Leave without saving?', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true });
        } finally { asking = false; }
        if (!go) return;
      }
      close();
    });
    actions.appendChild(cancel);
    if (editable) {
      const saveBtn = el('button', 'btn btn-primary flex1', 'Save');
      saveBtn.type = 'button';
      saveBtn.id = 'terms-save';
      saveBtn.addEventListener('click', async () => {
        working[current] = box.value;
        const empty = KINDS.find((k) => !k.optional && !normalise(working[k.key]));
        if (empty) {
          current = empty.key;
          draw();
          toast(`The ${empty.label} terms are empty. Write them, or tap Put back Scope's wording.`);
          return;
        }
        // v246 (PROD-14): a clause that stays was changed or taken out.
        const broken = KINDS.find((k) => missingLocked(k.key, working[k.key]).length);
        if (broken) {
          current = broken.key;
          draw();
          toast(lockedWords(broken, missingLocked(broken.key, working[broken.key])[0]));
          return;
        }
        saveBtn.disabled = true;
        try {
          await save(working, startedAs);
          toast('Terms saved. Reports signed from now on print them.');
          close();
        } catch (e) {
          if (window.ErrorLog) window.ErrorLog.note(e, 'report terms: save');
          toast((e && e.message) || 'Could not save the terms.');
          saveBtn.disabled = false;
        }
      });
      actions.appendChild(saveBtn);
    }
    card.appendChild(actions);
    panel.appendChild(card);
    document.body.appendChild(panel);
    draw();
    h.tabIndex = -1;
    h.focus();
  }

  window.ReportTerms = {
    KINDS, MAX_CHARS,
    normalise, plainFromHtml, scopeText, paragraphs,
    businessTexts, ownText, ownCount, supported, clean, canEdit,
    LOCKED, clausesOf, lockedClauses, missingLocked, withLocked, fitToAnswers,
    isBaitOnly, keyFor, termsHtml, snapshot,
    save, openEditor,
  };
})();
