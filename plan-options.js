// ===========================================================================
// plan-options.js - v214: the Termite Management Action Plan's options and
// prices, and the two tick lists that go with them (Formitize comparison,
// "the heart of Tal's Formitize plan").
//
//   Options and prices  One line per thing the client can say yes or no to:
//                       which group it is in (Inspection items, Our work,
//                       Future inspections), what it is, its price including
//                       GST, whether we recommend it (starts ticked), and
//                       whether the client agrees (Yes, No, or not asked
//                       yet). "Total recommended" and "Total agreed" are
//                       worked out as the lines change, and printed on the
//                       plan with both totals.
//   Quoted amount       With options, the plan's "Quoted amount (inc GST)"
//                       is worked out from them: the agreed total once any
//                       line has an answer, the recommended total until
//                       then. It is still stored where it always was
//                       (sections.warranty.quotedAmount), so the client
//                       page's online acceptance (_shared/acceptance.js
//                       quoteFrom) reads it unchanged. With no options it is
//                       the typed box it always was.
//                       v215 (Tal, 4 Dec 2026): when the client says No to
//                       every option it is blank, with a line saying there
//                       is nothing to quote, and the plan can still be
//                       signed (declinedAll). A blank amount means the
//                       client page shows no quote. A plan signed before
//                       v215 keeps the amount it was signed with.
//   Tick lists          "What the owner needs to do" and "What we will do",
//                       in Scope's own words, each with "Add other". They
//                       are proposals, never findings. A ticked "What we
//                       will do" item offers "+ Add a price", which puts it
//                       in the options as a line to price.
//   Invoice             The lines the client agreed to, as invoice lines
//                       (invoice-ui.js offers them; never by itself).
//
// MONEY IS WHOLE CENTS. A price is typed in dollars ("450", "450.50") and
// kept as an integer number of cents including GST. An invoice line is ex
// GST with GST added per line (invoicing.js), so an agreed line becomes the
// ex-GST amount whose GST brings it back to the agreed price to the cent.
//
// EXPOSES: window.PlanOptions
// DEPENDS ON: Invoicing (optional, for money words and GST), Services
//             (optional, for "Add from your services"), Common.escapeHtml
//             (optional; has its own).
// TESTS: tests/run-tests.js ("Action plan options (v214" and "(v215" groups).
// ===========================================================================
(() => {
  'use strict';

  const esc = (s) => String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const uid = () => ((window.DB && typeof window.DB.uid === 'function')
    ? window.DB.uid()
    : `po-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`);

  const GROUPS = [
    { id: 'inspection', label: 'Inspection items' },
    { id: 'work', label: 'Our work' },
    { id: 'future', label: 'Future inspections' },
  ];
  const GROUP_IDS = GROUPS.map((g) => g.id);
  const groupLabel = (id) => (GROUPS.find((g) => g.id === id) || GROUPS[1]).label;

  // Scope's own words. Proposals for the owner and for us; never findings.
  const OWNER_ACTIONS = [
    'Fix leaking taps, pipes, hot water and air conditioner overflows',
    'Fix or redirect downpipes and gutters so water drains away from the house',
    'Move stored items, timber and rubbish away from the walls',
    'Keep garden beds, soil and mulch below the slab edge and weep holes',
    'Remove timber touching the soil (sleepers, stakes, old formwork)',
    'Trim plants and trees back from the walls and roof',
    'Keep the subfloor dry and its vents clear',
    'Give us access to the roof space and the subfloor',
    'Clear the areas we need to reach before we arrive',
    'Keep people, pets and food away from treated areas until we say it is safe',
    'Do not dig into, disturb or build over the treated zone or the stations',
    'Tell us before any building, paving or landscaping work near the house',
    'Book the regular inspections that keep the warranty current',
  ];
  // Each with the group its price goes in when "+ Add a price" is tapped.
  const OUR_ACTION_GROUPS = {
    'Install bait stations around the house': 'work',
    'Check the bait stations and add bait while termites are feeding': 'work',
    'Treat a chemical zone in the soil around the outside walls': 'work',
    'Drill through paving or the slab and treat underneath': 'work',
    'Treat the soil under the subfloor': 'work',
    'Dust or foam the active termite workings': 'work',
    'Install monitoring stations': 'work',
    'Install a reticulation system and fill it': 'work',
    'Treat or remove a nest, tree or stump': 'work',
    'Fit a durable notice in the meter box': 'work',
    'Fill and make good the drill holes': 'work',
    'Carry out an invasive inspection where damage may be hidden': 'inspection',
    'Inspect again after the works': 'future',
  };
  const OUR_ACTIONS = Object.keys(OUR_ACTION_GROUPS);

  // v214 review: the plan asked the same thing twice ("Management method
  // proposed" and "What we will do"). The first time Options and Prices is
  // opened, "What we will do" starts ticked from the answers under Proposed
  // Management. A proposal, never a finding, and every tick can be taken
  // off. "What the owner needs to do" is not filled: the works needed before
  // we begin are typed there in the technician's own words.
  const FROM_METHOD = {
    'Chemical soil treated zone (AS 3660.2)': 'Treat a chemical zone in the soil around the outside walls',
    'Reticulation system': 'Install a reticulation system and fill it',
    'Termite baiting system': 'Install bait stations around the house',
    'Dusting / foaming of active workings': 'Dust or foam the active termite workings',
  };
  function ticksFromProposal(proposedWorks) {
    const p = proposedWorks && typeof proposedWorks === 'object' ? proposedWorks : {};
    const want = new Set();
    for (const m of Array.isArray(p.managementMethod) ? p.managementMethod : []) if (FROM_METHOD[m]) want.add(FROM_METHOD[m]);
    if (p.drillingRequired === 'Yes') want.add('Drill through paving or the slab and treat underneath');
    if (p.durableNoticeCommitted === 'Yes' && want.size) want.add('Fit a durable notice in the meter box');
    return OUR_ACTIONS.filter((a) => want.has(a));
  }

  // Limits a real plan never reaches, so a slipped finger is caught.
  const MAX_LINES = 40;
  const MAX_CENTS = 10000000; // $100,000.00 for one line
  const MAX_DESCRIPTION = 200;

  // ---------- money ----------
  // What was typed, as whole cents: null when blank, NaN when it is not a
  // price. Read as text, never through floating point: "1234.565" is
  // 123457 cents (half a cent rounds up), "0.1" is 10. A comma only between
  // thousands ("1,250.50"); a dollar sign and spaces are tidied away.
  function toCents(value) {
    if (value === undefined || value === null) return null;
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || value < 0) return NaN;
      return toCents(String(value));
    }
    let s = String(value).replace(/[\s$]/g, '');
    if (!s) return null;
    if (s.includes(',')) {
      if (!/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) return NaN;
      s = s.replace(/,/g, '');
    }
    const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
    if (!m || (!m[1] && !m[2])) return NaN;
    const whole = m[1] ? Number(m[1]) : 0;
    const frac = (m[2] || '').padEnd(3, '0');
    let cents = whole * 100 + Number(frac.slice(0, 2));
    if (Number(frac[2]) >= 5) cents += 1;
    if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) return NaN;
    return cents;
  }
  const isCents = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_CENTS;
  function money(cents) {
    if (window.Invoicing && typeof window.Invoicing.formatMoney === 'function') return window.Invoicing.formatMoney(cents);
    const abs = Math.abs(Math.round(cents));
    return `${cents < 0 ? '-' : ''}$${Math.floor(abs / 100).toLocaleString('en-AU')}.${String(abs % 100).padStart(2, '0')}`;
  }
  const BAD_PRICE = 'Type a price like 450 or 450.50';
  const TOO_BIG = "That's over $100,000 for one line";
  // A price that reads as a number but is over the one-line limit.
  function tooBig(raw) {
    const s = String(raw === undefined || raw === null ? '' : raw).replace(/[\s$,]/g, '');
    return /^\d*(\.\d*)?$/.test(s) && s !== '' && s !== '.' && Number(s) > MAX_CENTS / 100;
  }
  // A price as it goes back in its box: "450" or "450.50".
  const boxValue = (cents) => (isCents(cents) ? (cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100)) : '');

  // GST the way invoicing.js works it out: per line, half a cent away from zero.
  const gstOn = (exCents) => Math.sign(exCents * 0.1) * Math.round(Math.abs(exCents * 0.1));
  // The ex-GST amount whose GST brings it to `incCents` exactly, or, when
  // there is none, the largest one that stays under it. v214 review: with
  // GST rounded per line, about one price in eleven has no exact ex-GST
  // amount ($500, $1,600, $2,100: any total that is 5 more than a multiple
  // of 11 cents). For those the line is a cent under, and the cent is made
  // up by a GST-free rounding line (agreedInvoiceLines), so the invoice
  // comes to the agreed price exactly, here, in Xero and in Square.
  function exFromInc(incCents) {
    const guess = Math.round(incCents / 1.1);
    let under = null;
    for (let ex = guess - 3; ex <= guess + 3; ex++) {
      const inc = ex + gstOn(ex);
      if (inc === incCents) return ex;
      if (inc < incCents && (under === null || ex > under)) under = ex;
    }
    return under === null ? guess : under;
  }
  const incFromEx = (exCents) => exCents + gstOn(exCents);
  // The cents a line's ex-GST amount plus its GST falls short of its agreed
  // price (0 for ten prices in eleven, 1 for the rest).
  const shortBy = (incCents) => incCents - incFromEx(exFromInc(incCents));

  // ---------- the lines ----------
  const linesOf = (value) => (Array.isArray(value) ? value.filter((l) => l && typeof l === 'object') : []);
  const blankText = (v) => v === undefined || v === null || String(v).trim() === '';
  const answerOf = (l) => (l && (l.agreed === 'yes' || l.agreed === 'no') ? l.agreed : '');

  function totals(value) {
    const lines = linesOf(value);
    let recommendedCents = 0;
    let agreedCents = 0;
    let answered = 0;
    let agreed = 0;
    let recommended = 0;
    let unpriced = 0;
    for (const l of lines) {
      const priced = isCents(l.priceCents);
      if (!priced) unpriced++;
      const cents = priced ? l.priceCents : 0;
      if (l.recommended !== false) { recommended++; recommendedCents += cents; }
      const a = answerOf(l);
      if (a) answered++;
      if (a === 'yes') { agreed++; agreedCents += cents; }
    }
    return { lines: lines.length, recommended, recommendedCents, answered, agreed, agreedCents, unpriced, anyAnswered: answered > 0 };
  }

  // v215 (Tal, 4 Dec 2026): the client said No to every option. Only for
  // options that add up to something: options whose prices come to nothing
  // leave the box to type in, as they always did. One line not asked yet is
  // not this: the client has not finished.
  // v215 review: "add up to something" is any line with a price, whether or
  // not it is ticked Recommended. With nothing recommended (or only $0 lines
  // recommended) the plan asked for an amount to be typed.
  function declinedAll(value) {
    const lines = linesOf(value);
    if (!lines.length || !lines.every((l) => answerOf(l) === 'no')) return false;
    return lines.some((l) => isCents(l.priceCents) && l.priceCents > 0);
  }

  // The quoted amount these lines work out to, as the plan stores it
  // ("$3,850.00"), or '' when there are no lines. v214 review: the agreed
  // total once the client has said yes to a line; until then (nothing
  // answered, or a mix of No and not asked yet) the recommended total. Never
  // "$0.00": the client page would ask a client to accept a $0 quote.
  // Options that add up to nothing give '', and the box is typed as it
  // always was. v215: No to every option gives '' too: nothing to quote.
  function quoteFor(value) {
    const t = totals(value);
    if (!t.lines || declinedAll(value)) return '';
    const cents = t.agreed > 0 ? t.agreedCents : t.recommendedCents;
    return cents > 0 ? money(cents) : '';
  }

  // v215: what the warranty page's quoted amount is, for a plan and the
  // amount stored on it: { mode, amount }.
  //   typed     no options, or options that add up to nothing: the box to
  //             type in, as before (amount '').
  //   worked    worked out from the options (amount, read-only).
  //   declined  No to every option: blank and read-only, nothing to quote.
  // A plan signed before v215 with No to every option was signed with the
  // recommended total. Signed reports never change: it keeps that amount.
  function quoteBoxFor(report, stored) {
    const lines = optionsOfReport(report);
    if (!lines.length) return { mode: 'typed', amount: '' };
    if (declinedAll(lines)) {
      const kept = blankText(stored) ? '' : String(stored);
      if (report && report.finalizedAt && kept) return { mode: 'worked', amount: kept };
      return { mode: 'declined', amount: '' };
    }
    const q = quoteFor(lines);
    return q ? { mode: 'worked', amount: q } : { mode: 'typed', amount: '' };
  }
  const optionsOfReport = (report) => linesOf(report && report.sections && report.sections.actions
    ? report.sections.actions.priceOptions : null);
  const isPlan = (report) => !!report && report.documentType === 'termite_action_plan';

  // A line that exists must be complete: it is printed as a price the client
  // is asked to agree to. Nothing here makes the options required.
  function fieldErrors(field, value) {
    const out = [];
    linesOf(value).forEach((l, i) => {
      const name = blankText(l.description) ? `Option ${i + 1}` : `Option ${i + 1} (${String(l.description).trim().slice(0, 60)})`;
      if (blankText(l.description)) out.push({ kind: 'rowIncomplete', message: `${name}: say what it is.` });
      if (!isCents(l.priceCents)) out.push({ kind: 'rowIncomplete', message: `${name}: no price yet.` });
    });
    if (linesOf(value).length > MAX_LINES) out.push({ kind: 'range', message: `Keep the options to ${MAX_LINES} lines or fewer.` });
    return out;
  }

  // For the audit trail: one short line, or '' for a value that is not ours.
  function summarise(value) {
    if (!Array.isArray(value) || !value.length || !value.every((l) => l && typeof l === 'object' && 'priceCents' in l && 'agreed' in l)) return '';
    const t = totals(value);
    return `${t.lines} option${t.lines === 1 ? '' : 's'}: ${money(t.recommendedCents)} recommended, `
      + (t.anyAnswered ? `${money(t.agreedCents)} agreed` : 'not asked yet');
  }

  // ---------- printed ----------
  // The table on the plan: grouped, each line's price, recommended and the
  // client's answer, then both totals ("includes GST"). '' with no lines.
  function printHtml(field, value) {
    const lines = linesOf(value);
    if (!lines.length) return '';
    const t = totals(lines);
    let rows = '';
    for (const g of GROUPS) {
      const mine = lines.filter((l) => (GROUP_IDS.includes(l.group) ? l.group : 'work') === g.id);
      if (!mine.length) continue;
      rows += `<tr class="plan-group"><th colspan="4">${esc(g.label)}</th></tr>`;
      for (const l of mine) {
        const a = answerOf(l);
        rows += `<tr><td>${esc(String(l.description || '').trim())}</td>`
          + `<td>${isCents(l.priceCents) ? esc(money(l.priceCents)) : ''}</td>`
          + `<td>${l.recommended !== false ? 'Yes' : 'No'}</td>`
          + `<td>${a === 'yes' ? 'Yes' : a === 'no' ? 'No' : 'Not asked yet'}</td></tr>`;
      }
    }
    return `<table class="system-record-table plan-options-table"><thead><tr>`
      + `<th>Option</th><th>Price inc GST</th><th>Recommended</th><th>Client agrees</th>`
      + `</tr></thead><tbody>${rows}</tbody><tfoot>`
      + `<tr><th>Total recommended (includes GST)</th><td>${esc(money(t.recommendedCents))}</td><td colspan="2"></td></tr>`
      + `<tr><th>Total agreed (includes GST)</th><td>${t.anyAnswered ? esc(money(t.agreedCents)) : 'Not asked yet'}</td><td colspan="2"></td></tr>`
      + `</tfoot></table>`;
  }

  // ---------- the quoted amount follows the options ----------
  // Puts the worked-out amount on the report's warranty section. `before`
  // is the options as they were before this save: when the last line is
  // taken away, an amount that was worked out from them is cleared (it is
  // the typed box again, and must not keep a number nobody typed).
  // Returns { changed, from, to }.
  // v215: No to every option clears the amount (nothing to quote); a Yes
  // again brings the agreed total back. A signed plan whose options this
  // save did not change keeps the amount it was signed with.
  const sameLines = (a, b) => JSON.stringify(linesOf(a)) === JSON.stringify(linesOf(b));
  function applyQuote(report, before) {
    const out = { changed: false, from: '', to: '' };
    if (!isPlan(report) || !report.sections) return out;
    const warranty = { ...(report.sections.warranty || {}) };
    const from = warranty.quotedAmount === undefined || warranty.quotedAmount === null ? '' : String(warranty.quotedAmount);
    const lines = optionsOfReport(report);
    if (report.finalizedAt && before !== undefined && sameLines(before, lines)) return out;
    const now = quoteFor(lines);
    let to = from;
    if (now) to = now;
    else if (declinedAll(lines)) to = '';
    // No worked-out amount any more (the last line gone, or the options now
    // add up to nothing): one that was worked out is cleared; one typed by
    // hand is kept.
    else if (before !== undefined && from && from === quoteFor(before)) to = '';
    if (to === from) return out;
    if (to) warranty.quotedAmount = to; else delete warranty.quotedAmount;
    report.sections.warranty = warranty;
    return { changed: true, from, to };
  }

  // The warranty section's box, while its section is open: read-only with a
  // line saying where it came from when there are options, the plain typed
  // box when there are none.
  const WORKED_OUT_NOTE = 'Worked out from Options and Prices: the agreed total once the client has said yes to a line, the recommended total until then.';
  // v215: No to every option.
  const DECLINED_NOTE = 'The client said no to every option, so there is nothing to quote.';
  const NOTHING_QUOTED = 'None: the client said no to every option';
  function syncQuoteBox(container, values, report) {
    // Options that add up to nothing leave the box to type in (quoteBoxFor).
    const box = quoteBoxFor(report, values.quotedAmount);
    const has = box.mode !== 'typed';
    const declined = box.mode === 'declined';
    if (box.mode === 'worked') values.quotedAmount = box.amount;
    else if (declined) delete values.quotedAmount;
    if (!container || !container.querySelector) return has;
    const row = container.querySelector('[data-field-row="quotedAmount"]');
    const input = row && row.querySelector('input');
    if (!input) return has;
    if (has) input.value = box.amount;
    input.readOnly = has;
    input.classList.toggle('worked-out', has);
    if (!('planPlaceholder' in input.dataset)) input.dataset.planPlaceholder = input.placeholder || '';
    input.placeholder = declined ? 'None' : input.dataset.planPlaceholder;
    let note = row.querySelector('.plan-quote-note');
    if (has && !note) {
      note = document.createElement('p');
      note.className = 'field-from-note worked-out-note plan-quote-note';
      row.appendChild(note);
    } else if (!has && note) note.remove();
    if (has) note.textContent = declined ? DECLINED_NOTE : WORKED_OUT_NOTE;
    // Nothing to quote is not a missing answer: no "required" star on it.
    const star = row.querySelector('.field-label .required-dot');
    if (declined && star) star.remove();
    row.classList.toggle('plan-quote-declined', declined);
    return has;
  }

  // ---------- new lines ----------
  function lineFromAction(text) {
    return {
      id: uid(), group: OUR_ACTION_GROUPS[text] || 'work', description: String(text || '').slice(0, MAX_DESCRIPTION),
      priceCents: null, recommended: true, agreed: '', fromAction: String(text || '').slice(0, MAX_DESCRIPTION),
    };
  }
  // A service's starting price is ex GST (services.js); a line's is inc GST.
  function lineFromService(service) {
    const ex = service && Number.isInteger(service.priceCents) && service.priceCents >= 0 ? service.priceCents : null;
    const doc = service && service.documentType;
    return {
      id: uid(),
      group: doc === 'timber_pest_inspection' || doc === 'termite_monitoring' ? 'future' : 'work',
      description: String((service && service.name) || '').slice(0, MAX_DESCRIPTION),
      priceCents: ex === null ? null : Math.min(MAX_CENTS, incFromEx(ex)),
      recommended: true, agreed: '', fromService: String((service && service.id) || ''),
    };
  }
  const blankLine = () => ({ id: uid(), group: 'work', description: '', priceCents: null, recommended: true, agreed: '' });

  // The ticked "What we will do" items that have no line yet.
  function unpricedActions(values) {
    const ticked = Array.isArray(values && values.ourActions) ? values.ourActions : [];
    const lines = linesOf(values && values.priceOptions);
    const priced = new Set(lines.map((l) => String(l.fromAction || l.description || '').trim().toLowerCase()));
    return ticked.filter((t) => typeof t === 'string' && t.trim() && !priced.has(t.trim().toLowerCase()));
  }

  // ---------- the invoice: the agreed lines ----------
  // Invoice lines for the lines the client agreed to, each remembering which
  // plan line it came from (planLineId), so they are never added twice.
  // v214 review: when a line has no exact ex-GST amount (exFromInc), one
  // GST-free line of the missing cents follows the plan lines, so the
  // invoice totals the agreed prices exactly ($500 + $1,600 had come to
  // $2,099.98). It belongs to the plan (planRounding), is never remembered
  // as a rate, and is worked out again with the lines (reworkPlanLines).
  const ROUNDING_WORDS = 'Rounding to the agreed price (no GST)';
  function roundingLine(cents, planJobId) {
    return {
      id: uid(), description: ROUNDING_WORDS, quantity: 1, unitAmountCents: cents, taxExempt: true,
      planRounding: true, planJobId: planJobId || '',
    };
  }
  function agreedInvoiceLines(value, opts) {
    const o = opts || {};
    const gst = o.gstRegistered !== false;
    const skip = new Set(Array.isArray(o.skipIds) ? o.skipIds : []);
    const lines = linesOf(value)
      .filter((l) => answerOf(l) === 'yes' && isCents(l.priceCents) && !blankText(l.description) && !skip.has(l.id))
      .map((l) => ({
        id: uid(),
        description: String(l.description).trim().slice(0, MAX_DESCRIPTION),
        quantity: 1,
        unitAmountCents: gst ? exFromInc(l.priceCents) : l.priceCents,
        taxExempt: false,
        planLineId: l.id,
        planJobId: o.planJobId || '',
        // The agreed price including GST, so the line can be worked out
        // again if "Apply GST" is changed afterwards (invoice-ui.js).
        planPriceCents: l.priceCents,
      }));
    const short = gst ? lines.reduce((s, l) => s + shortBy(l.planPriceCents), 0) : 0;
    if (short > 0) lines.push(roundingLine(short, o.planJobId));
    return lines;
  }
  // The unit amount for a plan line under the invoice's GST setting.
  const planUnitCents = (priceCents, gstRegistered) => (gstRegistered !== false ? exFromInc(priceCents) : priceCents);

  // v214 review: the invoice's plan lines worked out again when "Apply GST"
  // changes. A plan line whose price was changed by hand is left as typed
  // (it used to be put back to the plan's price without a word), and the
  // rounding line follows the lines that still carry the plan's price.
  // Returns the new list of lines (the same objects, changed in place, plus
  // or minus the rounding line).
  function reworkPlanLines(lineItems, gstBefore, gstAfter) {
    const list = Array.isArray(lineItems) ? lineItems.slice() : [];
    const short = {};
    for (const line of list) {
      if (!line || !line.planLineId || !Number.isInteger(line.planPriceCents)) continue;
      if (Number(line.unitAmountCents) !== planUnitCents(line.planPriceCents, gstBefore) || Number(line.quantity) !== 1) continue;
      line.unitAmountCents = planUnitCents(line.planPriceCents, gstAfter);
      const key = line.planJobId || '';
      if (gstAfter !== false) short[key] = (short[key] || 0) + shortBy(line.planPriceCents);
    }
    const out = [];
    const seen = new Set();
    for (const line of list) {
      if (line && line.planRounding) {
        const key = line.planJobId || '';
        if (seen.has(key)) continue;
        seen.add(key);
        if (!short[key]) continue; // GST off: nothing to round
        line.unitAmountCents = short[key];
        out.push(line);
        continue;
      }
      out.push(line);
    }
    for (const [key, cents] of Object.entries(short)) if (cents > 0 && !seen.has(key)) out.push(roundingLine(cents, key));
    return out;
  }

  // Which plan's agreed lines can go on this invoice, if any: the plan on
  // the invoice's own job, or a plan for the same client at the same address
  // whose job is no more than 12 months older than the invoice's job. The
  // newest such plan with agreed lines not already on an invoice.
  const DAY = 86400000;
  const YEAR_MS = 366 * DAY;
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  function sameClient(a, b) {
    if (!a || !b) return false;
    if (a.clientId && b.clientId) return a.clientId === b.clientId;
    return !!norm(a.name) && norm(a.name) === norm(b.name);
  }
  function planDate(report, job) {
    const d = String(((report.sections || {}).clientDetails || {}).inspectionDate || '');
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
    return Number(report.finalizedAt) || Number(report.createdAt) || Number(job && job.createdAt) || 0;
  }
  // An invoice voided or deleted here or in Xero bills nothing.
  const isVoid = (inv) => inv.status === 'voided' || inv.status === 'deleted'
    || ['VOIDED', 'DELETED'].includes(String(inv.xeroStatus || '').toUpperCase());
  function invoicedPlanLineIds(invoices, exceptInvoiceId) {
    const ids = new Set();
    for (const inv of Array.isArray(invoices) ? invoices : []) {
      if (!inv || inv.id === exceptInvoiceId || isVoid(inv)) continue;
      for (const l of Array.isArray(inv.lineItems) ? inv.lineItems : []) if (l && l.planLineId) ids.add(l.planLineId);
    }
    return ids;
  }
  // v214 review:
  //   canSee(job): whether this login's device holds that job's invoices
  //     (the owner every job's; a technician only their own jobs', v209).
  //     A technician's phone does not hold the invoice of someone else's
  //     job, so lines already billed there looked new: when any job that
  //     could carry the plan's lines is one they cannot see, the offer is
  //     `unsure` (no button; "check with the office").
  //   Only the newest plan for the property is offered on a later job: an
  //     older plan replaced by a newer one is never offered again.
  //   onOtherInvoices: the numbers of other invoices (not void) that carry
  //     any of the lines on this invoice, so a double is said, not hidden.
  function planOfferFor({ invoice, job, jobs, reports, invoices, canSee }) {
    if (!invoice || !job) return null;
    const allJobs = (jobs || []).filter(Boolean);
    const jobById = new Map(allJobs.map((j) => [j.id, j]));
    const here = norm(job.address);
    const madeAt = Number(job.createdAt) || Number(job.scheduledAt) || Date.now();
    const onThis = new Set((invoice.lineItems || []).filter((l) => l && l.planLineId).map((l) => l.planLineId));
    const elsewhere = invoicedPlanLineIds(invoices, invoice.id);
    const inWindow = (planJob, other) => {
      const planMadeAt = Number(planJob.createdAt) || 0;
      const at = Number(other.createdAt) || Number(other.scheduledAt) || 0;
      return at >= planMadeAt - DAY && at <= planMadeAt + YEAR_MS;
    };
    const offers = [];
    for (const r of Array.isArray(reports) ? reports : []) {
      if (!isPlan(r)) continue;
      const planJob = jobById.get(r.jobId) || (r.jobId === job.id ? job : null);
      if (!planJob) continue;
      const own = planJob.id === job.id;
      if (!own) {
        if (!here || norm(planJob.address) !== here || !sameClient(planJob, job)) continue;
        const planMadeAt = Number(planJob.createdAt) || planDate(r, planJob);
        if (!(madeAt >= planMadeAt - DAY && madeAt <= planMadeAt + YEAR_MS)) continue;
      }
      const options = r.sections && r.sections.actions ? r.sections.actions.priceOptions : null;
      const agreed = linesOf(options)
        .filter((l) => answerOf(l) === 'yes' && isCents(l.priceCents) && !blankText(l.description));
      // v215 review: a plan the client said No to in full is still the plan
      // for its job and the newest for the property, so an older plan's lines
      // are not offered in its place. It has nothing to offer (below).
      if (!agreed.length && !declinedAll(options)) continue;
      const fresh = agreed.filter((l) => !onThis.has(l.id) && !elsewhere.has(l.id));
      // Every job whose invoice could carry these lines: the plan's own, and
      // later jobs for the same client at the same address in its window.
      let unsure = false;
      if (typeof canSee === 'function') {
        const carriers = [planJob].concat(allJobs.filter((j) => j.id !== planJob.id && norm(j.address) === norm(planJob.address)
          && sameClient(planJob, j) && inWindow(planJob, j)));
        unsure = carriers.some((j) => !canSee(j));
      }
      offers.push({
        report: r, planJob, own, date: planDate(r, planJob), agreed, fresh, unsure,
        allOnThis: agreed.every((l) => onThis.has(l.id)),
        onOther: agreed.some((l) => elsewhere.has(l.id)),
      });
    }
    if (!offers.length) return null;
    offers.sort((a, b) => (b.own - a.own) || (b.date - a.date));
    // The plan of this invoice's own job first; failing that the newest plan
    // for the property, whether or not its lines are billed yet. v215 review:
    // when that plan is one the client said No to in full, nothing.
    return offers[0].agreed.length ? offers[0] : null;
  }

  // The other invoices (not void or deleted) that carry any plan line this
  // invoice carries: [{ id, number }]. v214 review: two devices (or two
  // tabs) adding the same lines at once put them on two invoices with no
  // word afterwards.
  function planLinesAlsoOn(invoice, invoices) {
    const mine = new Set(((invoice && invoice.lineItems) || []).filter((l) => l && l.planLineId).map((l) => l.planLineId));
    if (!mine.size) return [];
    const out = [];
    for (const inv of Array.isArray(invoices) ? invoices : []) {
      if (!inv || inv.id === invoice.id || isVoid(inv)) continue;
      if ((inv.lineItems || []).some((l) => l && l.planLineId && mine.has(l.planLineId))) out.push({ id: inv.id, number: inv.number || '' });
    }
    return out;
  }

  // ---------- on screen ----------
  function make(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // The options control for the section editor. report.js hands it its
  // working copy of the section's answers; every change is made there.
  function renderOptions(field, values, opts) {
    const o = opts || {};
    const wrap = make('div', 'plan-options');
    wrap.dataset.planOptions = field.id;
    const keep = () => {
      if (!Array.isArray(values[field.id])) values[field.id] = [];
      return values[field.id];
    };
    const list = () => linesOf(values[field.id]);

    const offers = make('div', 'plan-offers');
    const cards = make('div', 'plan-lines');
    const totalsBox = make('div', 'plan-totals');
    totalsBox.setAttribute('aria-live', 'polite');

    function changed() { drawTotals(); if (o.onChange) o.onChange(field, list()); }

    function drawTotals() {
      const t = totals(list());
      totalsBox.innerHTML = '';
      if (!t.lines) { totalsBox.classList.add('hidden'); return; }
      totalsBox.classList.remove('hidden');
      const row = (label, value, cls) => {
        const r = make('p', `plan-total ${cls}`);
        r.append(make('span', 'plan-total-label', label), make('span', 'plan-total-value', value));
        totalsBox.appendChild(r);
      };
      row('Total recommended (inc GST)', money(t.recommendedCents), 'plan-total-recommended');
      row('Total agreed (inc GST)', t.anyAnswered ? money(t.agreedCents) : 'Not asked yet', 'plan-total-agreed');
      if (t.unpriced) totalsBox.appendChild(make('p', 'plan-total-note', `${t.unpriced === 1 ? 'One line has' : `${t.unpriced} lines have`} no price yet, so ${t.unpriced === 1 ? 'it is' : 'they are'} not counted.`));
      // v215: said here too, where the last No is tapped.
      if (declinedAll(list()) && !keepsSignedAmount()) totalsBox.appendChild(make('p', 'plan-total-note plan-total-declined', DECLINED_NOTE));
    }
    // v215 review: a plan signed before v215 with No to every option keeps
    // the amount it was signed with (quoteBoxFor) until its options are
    // changed (applyQuote), so it is not said to have nothing to quote.
    function keepsSignedAmount() {
      const r = typeof o.report === 'function' ? o.report() : o.report;
      if (!r || !r.finalizedAt) return false;
      const stored = r.sections && r.sections.warranty ? r.sections.warranty.quotedAmount : undefined;
      return !blankText(stored) && sameLines(optionsOfReport(r), list());
    }

    function drawOffers() {
      offers.innerHTML = '';
      const left = unpricedActions(values);
      offers.classList.toggle('hidden', !left.length);
      if (!left.length) return;
      offers.appendChild(make('p', 'plan-offers-head', 'Ticked under What we will do, with no price yet:'));
      for (const text of left) {
        const r = make('div', 'plan-offer');
        r.appendChild(make('span', 'plan-offer-text', text));
        const add = make('button', 'btn btn-outline plan-offer-add', '+ Add a price');
        add.type = 'button';
        add.dataset.action = text;
        add.addEventListener('click', () => {
          if (list().length >= MAX_LINES) { toast(`Keep the options to ${MAX_LINES} lines or fewer.`); return; }
          keep().push(lineFromAction(text));
          redraw();
          changed();
          focusLast();
          // v214 review: the new card scrolls under the finger, and a
          // second tap unticked its Recommended (dialog.js).
          guardTap();
        });
        r.appendChild(add);
        offers.appendChild(r);
      }
    }

    const guardTap = () => { if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard(); };

    function focusLast() {
      const boxes = cards.querySelectorAll('.plan-line-price');
      const last = boxes[boxes.length - 1];
      if (last) { try { last.focus({ preventScroll: false }); } catch (e) { /* no focus */ } }
    }

    function redraw() {
      cards.innerHTML = '';
      const lines = list();
      if (!lines.length) cards.appendChild(make('p', 'empty-hint plan-empty', 'No options yet. Add a line for each thing the client can say yes or no to.'));
      lines.forEach((line, idx) => {
        const card = make('div', 'plan-line');
        card.dataset.planLine = line.id || String(idx);

        const top = make('div', 'plan-line-top');
        const groupWrap = make('label', 'plan-cell plan-cell-group');
        groupWrap.appendChild(make('span', 'plan-cell-label', 'Group'));
        const group = make('select', 'plan-line-group');
        for (const g of GROUPS) {
          const op = make('option', '', g.label);
          op.value = g.id;
          if ((GROUP_IDS.includes(line.group) ? line.group : 'work') === g.id) op.selected = true;
          group.appendChild(op);
        }
        group.addEventListener('change', () => { line.group = group.value; changed(); });
        groupWrap.appendChild(group);
        const remove = make('button', 'product-card-remove plan-line-remove', '✕');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove option ${idx + 1}${blankText(line.description) ? '' : ` (${line.description})`}`);
        remove.addEventListener('click', () => {
          const arr = keep();
          const at = arr.indexOf(line);
          if (at >= 0) arr.splice(at, 1);
          redraw();
          changed();
          // The next line's ✕ moves up under the finger (dialog.js).
          if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        });
        top.append(groupWrap, remove);
        card.appendChild(top);

        const descWrap = make('label', 'plan-cell plan-cell-desc');
        descWrap.appendChild(make('span', 'plan-cell-label', 'What it is'));
        // Two lines, so a description like "Install bait stations around the
        // house (12 stations)" can be read whole on a phone.
        const desc = make('textarea', 'plan-line-desc');
        desc.rows = 2;
        desc.maxLength = MAX_DESCRIPTION;
        desc.autocomplete = 'off';
        desc.value = line.description || '';
        desc.placeholder = 'e.g. Bait stations around the house';
        desc.addEventListener('input', () => { line.description = desc.value; changed(); });
        descWrap.appendChild(desc);
        card.appendChild(descWrap);

        const nums = make('div', 'plan-line-nums');
        const priceWrap = make('label', 'plan-cell plan-cell-price');
        priceWrap.appendChild(make('span', 'plan-cell-label', 'Price inc GST ($)'));
        const price = make('input', 'plan-line-price');
        price.type = 'number';
        price.inputMode = 'decimal';
        price.min = '0';
        price.step = '0.01';
        price.max = String(MAX_CENTS / 100);
        price.autocomplete = 'off';
        price.value = boxValue(line.priceCents);
        price.setAttribute('aria-label', `Price including GST for option ${idx + 1}`);
        const bad = make('span', 'plan-line-bad hidden', BAD_PRICE);
        price.addEventListener('input', () => {
          const raw = price.value;
          const c = toCents(raw);
          const typedSomething = raw !== '' || (price.validity && price.validity.badInput);
          line.priceCents = isCents(c) ? c : null;
          const wrong = typedSomething && !isCents(c);
          // v214 review: a price over the limit said "Type a price like 450".
          bad.textContent = wrong && tooBig(raw) ? TOO_BIG : BAD_PRICE;
          bad.classList.toggle('hidden', !wrong);
          price.classList.toggle('plan-line-price-bad', wrong);
          changed();
        });
        // 660.5 reads back as 660.50 once the box is left.
        price.addEventListener('blur', () => {
          if (isCents(line.priceCents) && line.priceCents % 100 && price.value !== (line.priceCents / 100).toFixed(2)) {
            price.value = (line.priceCents / 100).toFixed(2);
          }
        });
        priceWrap.append(price, bad);
        nums.appendChild(priceWrap);

        const rec = make('label', 'checkbox-chip plan-line-recommended');
        const recBox = make('input');
        recBox.type = 'checkbox';
        recBox.checked = line.recommended !== false;
        recBox.addEventListener('change', () => { line.recommended = recBox.checked; changed(); });
        rec.append(recBox, document.createTextNode('Recommended'));
        nums.appendChild(rec);
        card.appendChild(nums);

        const agreeRow = make('div', 'plan-line-agree');
        agreeRow.appendChild(make('span', 'plan-cell-label', 'Client agrees'));
        const toggle = make('div', 'yesno-toggle plan-agree-toggle');
        toggle.setAttribute('role', 'group');
        toggle.setAttribute('aria-label', `Client agrees to option ${idx + 1}`);
        for (const [val, label] of [['yes', 'Yes'], ['no', 'No'], ['', 'Not asked']]) {
          const b = make('button', `yesno-btn plan-agree-${val || 'none'}${answerOf(line) === val ? ' active' : ''}`, label);
          b.type = 'button';
          b.setAttribute('aria-pressed', String(answerOf(line) === val));
          b.addEventListener('click', () => {
            line.agreed = val;
            toggle.querySelectorAll('.yesno-btn').forEach((x) => {
              const on = x === b;
              x.classList.toggle('active', on);
              x.setAttribute('aria-pressed', String(on));
            });
            changed();
          });
          toggle.appendChild(b);
        }
        agreeRow.appendChild(toggle);
        card.appendChild(agreeRow);
        cards.appendChild(card);
      });
      drawOffers();
    }

    // Adding: a typed line, or one of the business's services at its price.
    const addRow = make('div', 'plan-add-row');
    const addBtn = make('button', 'btn btn-outline plan-add-line', '+ Add a line');
    addBtn.type = 'button';
    addBtn.addEventListener('click', () => {
      if (list().length >= MAX_LINES) { toast(`Keep the options to ${MAX_LINES} lines or fewer.`); return; }
      keep().push(blankLine());
      redraw();
      changed();
      const descs = cards.querySelectorAll('.plan-line-desc');
      const last = descs[descs.length - 1];
      if (last) { try { last.focus(); } catch (e) { /* no focus */ } }
      guardTap();
    });
    addRow.appendChild(addBtn);
    // v214 review: a termite plan offers the termite services, not the
    // general pest ones.
    const services = (window.Services && typeof window.Services.list === 'function' ? window.Services.list() : [])
      .filter((s) => s && s.documentType !== 'general_pest');
    if (services.length) {
      const pick = make('select', 'plan-add-service');
      pick.setAttribute('aria-label', 'Add one of your services');
      const first = make('option', '', '+ Add from your services');
      first.value = '';
      pick.appendChild(first);
      for (const s of services) {
        const price = Number.isInteger(s.priceCents) ? ` (${money(incFromEx(s.priceCents))} inc GST)` : '';
        const op = make('option', '', `${s.name}${price}`);
        op.value = s.id;
        pick.appendChild(op);
      }
      pick.addEventListener('change', () => {
        const s = services.find((x) => x.id === pick.value);
        pick.value = '';
        if (!s) return;
        if (list().length >= MAX_LINES) { toast(`Keep the options to ${MAX_LINES} lines or fewer.`); return; }
        keep().push(lineFromService(s));
        redraw();
        changed();
        focusLast();
        guardTap();
      });
      addRow.appendChild(pick);
    }

    wrap.append(offers, cards, addRow, totalsBox);
    redraw();
    drawTotals();
    wrap.__redrawOffers = drawOffers;
    return wrap;
  }

  // The "What we will do" ticks changed: the offers under them follow.
  function refreshOffers(container) {
    const box = container && container.querySelector ? container.querySelector('[data-plan-options]') : null;
    if (box && typeof box.__redrawOffers === 'function') box.__redrawOffers();
  }

  const toast = (m) => (window.Common && window.Common.toast ? window.Common.toast(m) : console.log(m));

  window.PlanOptions = {
    GROUPS, OWNER_ACTIONS, OUR_ACTIONS, OUR_ACTION_GROUPS, MAX_LINES, MAX_CENTS,
    toCents, money, exFromInc, incFromEx, totals, quoteFor, isPlan, optionsOfReport,
    fieldErrors, summarise, printHtml, applyQuote, syncQuoteBox, WORKED_OUT_NOTE,
    lineFromAction, lineFromService, unpricedActions, agreedInvoiceLines, planUnitCents, planOfferFor,
    renderOptions, refreshOffers, groupLabel,
    // v214 review
    shortBy, reworkPlanLines, ROUNDING_WORDS, planLinesAlsoOn, TOO_BIG, ticksFromProposal,
    // v215
    declinedAll, quoteBoxFor, DECLINED_NOTE, NOTHING_QUOTED,
  };
})();
