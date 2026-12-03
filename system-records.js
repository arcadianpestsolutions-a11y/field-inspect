// ===========================================================================
// system-records.js - v212: the parts of a termite system's records that are
// rows and counts rather than single answers (Formitize comparison).
//
//   Fill point rows   A reticulation certificate lists its fill points: where
//                     each one is, its pipe length and the litres of mix it
//                     needs, with the totals worked out. The refill record
//                     starts from those rows and adds this visit's litres,
//                     pressure and whether each point took product.
//   Bait station      A bait install certificate says how many stations of
//   counts            each kind went in. Signing it starts the property's
//                     station register (numbers and kinds, never results).
//
// The rules (numbers, totals, what carries over, what a row needs before it
// can be signed, the printed tables) are pure and live here so the form, the
// check before signing, the printed report and the tests use the same ones.
// The two screen controls are here too, as plain DOM, and report.js hands
// them its working copy of the section's answers.
//
// CARRY-OVER IS DESCRIPTIONS ONLY. A fill point's number, where it is, its
// pipe length and the litres it needs describe the system. The litres added
// this visit, the pressure and whether it took product are this visit's
// measurements: carryRows() never copies them, so they always start blank.
//
// EXPOSES: window.SystemRecords
// DEPENDS ON: Common.escapeHtml (optional; has its own), DB.uid (optional).
// TESTS: tests/run-tests.js ("System records (v212" group).
// ===========================================================================
(() => {
  'use strict';

  const esc = (s) => String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const uid = () => ((window.DB && typeof window.DB.uid === 'function')
    ? window.DB.uid()
    : `sr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`);

  // ---------- numbers ----------
  // What was typed, as a number: null when blank, NaN when it is not one.
  // "1,200" is 1200; "8 m" is not a number (the box asks for metres already).
  // v212 review: a comma counts only between thousands ("1,200", "12,500.5").
  // "12,5" (a decimal comma) used to be read as 125 and printed as "12,5"
  // over a total built from 125; it is now not a number, and the row says to
  // write part litres with a full stop.
  function num(v) {
    if (v === undefined || v === null) return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    let s = String(v).trim();
    if (!s) return null;
    if (s.includes(',')) {
      if (!/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return NaN;
      s = s.replace(/,/g, '');
    }
    return /^-?\d+(\.\d+)?$/.test(s) || /^-?\.\d+$/.test(s) ? Number(s) : NaN;
  }
  const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
  // A box's number when it is one that can count toward a total: not
  // negative and not past the column's limit. Anything else is left out of
  // the totals on screen and marked on its box (v212 review: "-5" m took
  // metres off the total and 99999999999 L showed as a total).
  function countable(v, max) {
    const n = num(v);
    return isNum(n) && n >= 0 && n <= max ? n : null;
  }
  const decimalComma = (v) => typeof v === 'string' && /^\s*-?\d+,\d{1,2}\s*$/.test(v);
  // 2 decimal places at most, no trailing zeros: 240, 12.5, 0.25.
  const fmt = (n) => String(Math.round(n * 100) / 100);
  const blankText = (v) => v === undefined || v === null || String(v).trim() === '';
  const rowsOf = (v) => (Array.isArray(v) ? v.filter((r) => r && typeof r === 'object') : []);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;

  // Limits a real row will never reach, so a slipped finger is caught.
  const LIMITS = { litres: 5000, metres: 2000, kpa: 2000, stations: 500 };
  const LIMIT_OF = { pipeLength: LIMITS.metres, litres: LIMITS.litres, litresNeeded: LIMITS.litres, litresAdded: LIMITS.litres, pressure: LIMITS.kpa };
  // How many number boxes in these rows cannot count toward a total.
  function badNumbers(value) {
    let n = 0;
    for (const r of rowsOf(value)) {
      for (const [k, max] of Object.entries(LIMIT_OF)) {
        if (!blankText(r[k]) && countable(r[k], max) === null) n += 1;
      }
    }
    return n;
  }

  // ---------- fill points ----------
  // The certificate's row: { id, point, location, pipeLength, litres }.
  // The refill record's row: { id, point, location, pipeLength, litresNeeded,
  //   litresAdded, pressure, took: 'Yes' | 'No' | '' }.
  function certTotals(value) {
    const rows = rowsOf(value);
    let metres = 0; let litres = 0; let anyMetres = false; let anyLitres = false;
    for (const r of rows) {
      const m = countable(r.pipeLength, LIMITS.metres); if (m !== null) { metres += m; anyMetres = true; }
      const l = countable(r.litres, LIMITS.litres); if (l !== null) { litres += l; anyLitres = true; }
    }
    return { points: rows.length, metres, litres, anyMetres, anyLitres };
  }

  function refillTotals(value) {
    const rows = rowsOf(value);
    let added = 0; let needed = 0; let anyAdded = false; let anyNeeded = false;
    let took = 0; let notTook = 0;
    for (const r of rows) {
      const a = countable(r.litresAdded, LIMITS.litres); if (a !== null) { added += a; anyAdded = true; }
      const n = countable(r.litresNeeded, LIMITS.litres); if (n !== null) { needed += n; anyNeeded = true; }
      if (r.took === 'Yes') took += 1;
      else if (r.took === 'No') notTook += 1;
    }
    return { points: rows.length, took, notTook, answered: took + notTook, added, anyAdded, needed, anyNeeded };
  }

  // "Fill points refilled": "11 of 12", once any point has been answered.
  function pointsDoneText(value) {
    const t = refillTotals(value);
    return t.points && t.answered ? `${t.took} of ${t.points}` : '';
  }
  // "Total mix pumped in" in litres, once any point has been answered.
  function totalMixText(value) {
    const t = refillTotals(value);
    return t.points && (t.answered || t.anyAdded) ? fmt(t.added) : '';
  }

  // The rows a refill record starts from: where each point is and what it
  // needs. Never what went in, the pressure or whether it took product.
  function carryRows(value) {
    return rowsOf(value)
      .filter((r) => !blankText(r.point) || !blankText(r.location) || !blankText(r.litres) || !blankText(r.litresNeeded))
      .map((r) => ({
        id: uid(),
        point: blankText(r.point) ? '' : String(r.point).trim(),
        location: blankText(r.location) ? '' : String(r.location).trim(),
        pipeLength: blankText(r.pipeLength) ? '' : String(r.pipeLength).trim(),
        litresNeeded: !blankText(r.litres) ? String(r.litres).trim() : (blankText(r.litresNeeded) ? '' : String(r.litresNeeded).trim()),
        litresAdded: '',
        pressure: '',
        took: '',
      }));
  }

  // A signed report's fill point rows, if it has any: a certificate's table
  // or a refill record's rows.
  function sourceRowsOf(report) {
    const s = (report && report.sections) || {};
    const doc = report && report.documentType;
    if (doc === 'termite_certificate') return rowsOf((s.installation || {}).reticFillPointTable);
    if (doc === 'termite_monitoring' || doc === 'termite_service_record') return rowsOf((s.reticRefill || {}).refillFillPoints);
    return [];
  }

  // ---------- bait station counts ----------
  const STATION_KINDS = [
    { key: 'soft', label: 'In-ground, soft ground', hint: 'soil, garden beds', type: 'In-ground (soft ground)' },
    { key: 'hard', label: 'In-ground, hard ground', hint: 'through concrete or paving', type: 'In-ground (hard ground)' },
    { key: 'above', label: 'Above-ground', hint: 'on a wall, a post or where termites are working', type: 'Above-ground' },
  ];
  const countsOf = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  // A count as a whole number 0-500, null when blank, NaN when it is not one.
  function countOf(value, key) {
    const n = num(countsOf(value)[key]);
    if (n === null) return null;
    return isNum(n) && Number.isInteger(n) && n >= 0 && n <= LIMITS.stations ? n : NaN;
  }
  function countTotal(value) {
    let total = 0;
    for (const k of STATION_KINDS) { const n = countOf(value, k.key); if (isNum(n)) total += n; }
    return total;
  }

  // The register a signed bait certificate starts: stations 1..N, each with
  // its kind and a lifelong identity, every result blank.
  function registerRows(value, makeId) {
    const id = typeof makeId === 'function' ? makeId : uid;
    const out = [];
    let n = 0;
    for (const k of STATION_KINDS) {
      const c = countOf(value, k.key);
      if (!isNum(c)) continue;
      for (let i = 0; i < c; i++) {
        n += 1;
        out.push({ id: id(), assetId: id(), stationNumber: String(n), stationType: k.type, location: '', status: '', action: '', note: '', installed: true });
      }
    }
    return out;
  }

  // v212 review: the register again after the counts on a signed certificate
  // were corrected, while no visit has used it. Numbers and kinds from the
  // new counts; a station of a kind that is still there keeps its identity
  // (the first soft-ground station stays the first, and so on), so a sticker
  // already printed for it still finds it. Never a result.
  function rebuildRegisterRows(existingRows, counts, makeId) {
    const fresh = registerRows(counts, makeId);
    const byType = {};
    for (const r of rowsOf(existingRows)) (byType[r.stationType] = byType[r.stationType] || []).push(r);
    const taken = {};
    return fresh.map((f) => {
      const i = taken[f.stationType] || 0;
      taken[f.stationType] = i + 1;
      const old = (byType[f.stationType] || [])[i];
      return old ? { ...f, id: old.id || f.id, assetId: old.assetId || f.assetId, location: old.location || '' } : f;
    });
  }

  // ---------- the check before signing ----------
  // Each: { kind, message }. report-schema.js adds the field id and label.
  function fieldErrors(field, value, opts) {
    const required = !!(opts && opts.required);
    const out = [];
    if (!field) return out;
    if (field.type === 'baitStationCounts') {
      for (const k of STATION_KINDS) {
        if (Number.isNaN(countOf(value, k.key))) {
          out.push({ kind: 'range', message: `Bait stations, ${k.label.toLowerCase()}: a whole number from 0 to ${LIMITS.stations}.` });
        }
      }
      if (required && !out.length && countTotal(value) < 1) {
        out.push({ kind: 'missing', message: `Needs an answer: ${field.label || 'Bait stations installed'} (how many of each kind)` });
      }
      return out;
    }
    if (field.type !== 'fillPointList') return out;
    const rows = rowsOf(value);
    if (!rows.length) {
      if (required) out.push({ kind: 'missing', message: 'Add the fill points: where each one is and the litres of mix it needs.' });
      return out;
    }
    const refill = field.mode === 'refill';
    const seen = new Map();
    rows.forEach((r, i) => {
      const name = blankText(r.point) ? `Fill point row ${i + 1}` : `Fill point ${String(r.point).trim()}`;
      const bad = (message) => out.push({ kind: 'rowIncomplete', message: `${name}: ${message}` });
      // "12,5": said plainly (v212 review).
      const why = (raw, words) => (decimalComma(raw) ? `${words.replace(/\.$/, '')} (use a full stop for part of a number, like 12.5).` : words);
      if (blankText(r.point)) bad('give it a number.');
      else {
        const key = String(r.point).trim().toLowerCase();
        if (seen.has(key)) bad('is listed twice.');
        seen.set(key, true);
      }
      const pipe = num(r.pipeLength);
      if (pipe !== null && !(isNum(pipe) && pipe >= 0 && pipe <= LIMITS.metres)) bad(why(r.pipeLength, 'pipe length should be a number of metres.'));
      if (!refill) {
        const l = num(r.litres);
        if (l === null) bad('the litres of mix it needs is blank.');
        else if (!(isNum(l) && l > 0 && l <= LIMITS.litres)) bad(why(r.litres, 'the litres it needs should be a number above 0.'));
        return;
      }
      const need = num(r.litresNeeded);
      if (need !== null && !(isNum(need) && need >= 0 && need <= LIMITS.litres)) bad(why(r.litresNeeded, 'the litres it needs should be a number.'));
      if (r.took !== 'Yes' && r.took !== 'No') bad('say whether it took product.');
      const added = num(r.litresAdded);
      if (r.took === 'Yes' && added === null) bad('the litres added is blank.');
      if (added !== null && !(isNum(added) && added >= 0 && added <= LIMITS.litres)) bad(why(r.litresAdded, 'the litres added should be a number.'));
      const kpa = num(r.pressure);
      if (kpa !== null && !(isNum(kpa) && kpa >= 0 && kpa <= LIMITS.kpa)) bad(why(r.pressure, 'the pressure should be a number (kPa).'));
    });
    return out;
  }

  // ---------- the printed tables ----------
  // '' when there is nothing to print, so an empty table never prints.
  const cell = (v) => `<td>${esc(blankText(v) ? '—' : String(v).trim())}</td>`;
  function printHtml(field, value) {
    if (!field) return '';
    if (field.type === 'baitStationCounts') {
      const total = countTotal(value);
      if (!total) return '';
      let h = '<table class="product-pdf-table system-record-table bait-count-table"><thead><tr><th>Kind of station</th><th>Number</th></tr></thead><tbody>';
      for (const k of STATION_KINDS) {
        const n = countOf(value, k.key);
        h += `<tr><td>${esc(k.label)} (${esc(k.hint)})</td><td>${esc(isNum(n) ? String(n) : '0')}</td></tr>`;
      }
      return h + `</tbody><tfoot><tr><th>Total</th><th>${esc(String(total))}</th></tr></tfoot></table>`;
    }
    if (field.type !== 'fillPointList') return '';
    const rows = rowsOf(value);
    if (!rows.length) return '';
    if (field.mode === 'refill') {
      const t = refillTotals(rows);
      let h = '<table class="product-pdf-table system-record-table fill-point-table"><thead><tr>'
        + '<th>Fill point</th><th>Where</th><th>Needs (L)</th><th>Added (L)</th><th>Pressure (kPa)</th><th>Took product</th>'
        + '</tr></thead><tbody>';
      for (const r of rows) {
        h += `<tr>${cell(r.point)}${cell(r.location)}${cell(r.litresNeeded)}${cell(r.litresAdded)}${cell(r.pressure)}${cell(r.took === 'Yes' || r.took === 'No' ? r.took : '')}</tr>`;
      }
      h += `</tbody><tfoot><tr><th>Total</th><td>${esc(plural(t.points, 'fill point'))}</td>`
        + `<th>${esc(t.anyNeeded ? fmt(t.needed) : '—')}</th><th>${esc(t.anyAdded ? fmt(t.added) : '—')}</th><td>—</td>`
        + `<th>${esc(t.answered ? `${t.took} of ${t.points}` : '—')}</th></tr></tfoot></table>`;
      return h;
    }
    const t = certTotals(rows);
    let h = '<table class="product-pdf-table system-record-table fill-point-table"><thead><tr>'
      + '<th>Fill point</th><th>Where</th><th>Pipe length (m)</th><th>Litres needed</th>'
      + '</tr></thead><tbody>';
    for (const r of rows) h += `<tr>${cell(r.point)}${cell(r.location)}${cell(r.pipeLength)}${cell(r.litres)}</tr>`;
    h += `</tbody><tfoot><tr><th>Total</th><td>${esc(plural(t.points, 'fill point'))}</td>`
      + `<th>${esc(t.anyMetres ? fmt(t.metres) : '—')}</th><th>${esc(t.anyLitres ? fmt(t.litres) : '—')}</th></tr></tfoot></table>`;
    return h;
  }

  // The audit trail's short line for one of these values, or '' if it is
  // not one of them.
  function summarise(value) {
    if (Array.isArray(value) && value.length && value[0] && typeof value[0] === 'object' && 'point' in value[0]) {
      return plural(value.length, 'fill point');
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && STATION_KINDS.some((k) => k.key in value)) {
      const parts = STATION_KINDS.map((k) => { const n = countOf(value, k.key); return isNum(n) && n ? `${n} ${k.key === 'above' ? 'above-ground' : k.key + ' ground'}` : ''; }).filter(Boolean);
      return `${parts.join(', ') || 'none'} (${plural(countTotal(value), 'station')})`;
    }
    return '';
  }

  // ---------- worked-out lines on the refill record ----------
  // With fill point rows, "Fill points refilled" and "Total mix pumped in"
  // are worked out from them; with none they stay typed answers.
  function applyWorkedOut(values) {
    if (!values || !rowsOf(values.refillFillPoints).length) return false;
    values.refillPointsDone = pointsDoneText(values.refillFillPoints);
    values.refillTotalMix = totalMixText(values.refillFillPoints);
    return true;
  }

  // The same, and the two boxes on screen follow: read-only, with a note,
  // while there are rows.
  // v212 review: when the last row is removed, the two figures worked out
  // from the rows are cleared, not left behind as typed answers ("1 of 1",
  // "7.5"): they are this visit's measurements and must be typed afresh.
  function syncWorkedOut(container, values) {
    const has = applyWorkedOut(values);
    if (!container || !container.querySelector) return has;
    for (const id of ['refillPointsDone', 'refillTotalMix']) {
      const row = container.querySelector(`[data-field-row="${id}"]`);
      const input = row && row.querySelector('input');
      if (!input) continue;
      if (!has && input.classList.contains('worked-out')) {
        values[id] = '';
        input.value = '';
      }
      if (has) input.value = values[id] || '';
      input.readOnly = has;
      input.classList.toggle('worked-out', has);
      let note = row.querySelector('.worked-out-note');
      if (has && !note) {
        note = document.createElement('p');
        note.className = 'field-from-note worked-out-note';
        note.textContent = 'Worked out from the fill points.';
        row.appendChild(note);
      } else if (!has && note) note.remove();
    }
    return has;
  }

  // ---------- screen: the fill point rows ----------
  function make(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function numberBox(cls, value, label, mode) {
    const input = make('input', `fp-input ${cls}`);
    input.type = 'text';
    input.inputMode = mode || 'decimal';
    input.autocomplete = 'off';
    input.maxLength = 12;
    input.value = blankText(value) ? '' : String(value);
    input.setAttribute('aria-label', label);
    return input;
  }
  function labelled(text, input, cls) {
    const wrap = make('label', `fp-cell${cls ? ' ' + cls : ''}`);
    wrap.appendChild(make('span', 'fp-cell-label', text));
    wrap.appendChild(input);
    return wrap;
  }

  // opts: { onChange(field, rows), container, carriedNote, readOnly }
  function renderFillPoints(field, values, opts) {
    const o = opts || {};
    const refill = field.mode === 'refill';
    const wrap = make('div', `fill-points${refill ? ' fill-points-refill' : ''}`);
    wrap.dataset.fillPoints = field.id;
    let rows = Array.isArray(values[field.id]) ? values[field.id] : null;
    const list = () => rows || [];
    const keep = () => { if (!rows) rows = []; values[field.id] = rows; };

    if (o.carriedNote) wrap.appendChild(make('p', 'field-from-note fp-carried', o.carriedNote));
    const cards = make('div', 'fp-rows');
    const totals = make('p', 'fp-totals');
    totals.setAttribute('aria-live', 'polite');
    const notTook = make('div', 'fp-not-took hidden');

    function drawTotals() {
      const r = rowsOf(list());
      if (!r.length) { totals.textContent = ''; totals.classList.add('hidden'); notTook.classList.add('hidden'); return; }
      totals.classList.remove('hidden');
      if (refill) {
        const t = refillTotals(r);
        totals.textContent = `Took product: ${t.answered ? `${t.took} of ${t.points}` : `not answered yet (${plural(t.points, 'fill point')})`}`
          + ` · Added ${t.anyAdded ? fmt(t.added) : '0'} L${t.anyNeeded ? ` (the certificate says ${fmt(t.needed)} L)` : ''}`;
        const refused = r.filter((x) => x.took === 'No').map((x) => (blankText(x.point) ? '?' : String(x.point).trim()));
        notTook.innerHTML = '';
        notTook.classList.toggle('hidden', !refused.length);
        if (refused.length) {
          const which = refused.length === 1 ? `Fill point ${refused[0]} did not` : `Fill points ${refused.join(', ')} did not`;
          notTook.appendChild(make('p', 'fp-not-took-text', `${which} take product. If you want it on the record, say so under Condition of the system and in the notes.`));
          const add = make('button', 'btn btn-outline fp-add-note', 'Add this to the notes');
          add.type = 'button';
          add.addEventListener('click', () => {
            const line = `${which} take product.`;
            const now = String(values.refillNotes || '').trim();
            if (now.includes(line)) return;
            values.refillNotes = now ? `${now}\n${line}` : line;
            const ta = o.container && o.container.querySelector('[data-field-row="refillNotes"] textarea');
            if (ta) ta.value = values.refillNotes;
            if (o.onChange) o.onChange(field, list(), 'notes');
            add.textContent = 'Added to the notes';
            add.disabled = true;
          });
          notTook.appendChild(add);
        }
      } else {
        const t = certTotals(r);
        totals.textContent = `Total: ${plural(t.points, 'fill point')}`
          + (t.anyMetres ? ` · ${fmt(t.metres)} m of pipe` : '')
          + (t.anyLitres ? ` · ${fmt(t.litres)} L of mix` : '');
      }
      const bad = badNumbers(r);
      if (bad) totals.textContent += ` · ${bad === 1 ? 'a number marked red is' : `${bad} numbers marked red are`} left out until fixed`;
    }

    function changed() { keep(); drawTotals(); if (o.onChange) o.onChange(field, list()); }

    function redraw() {
      cards.innerHTML = '';
      const r = list();
      if (!r.length) {
        cards.appendChild(make('p', 'empty-hint', 'No fill points yet. Tap "+ Add fill point" for each one.'));
      }
      r.forEach((row, idx) => {
        if (!row || typeof row !== 'object') return;
        const card = make('div', 'fp-row');
        card.dataset.fpRow = String(idx);
        // Laid out by styles.css (grid areas): on a phone the number and ✕
        // share the top line; on a PC each fill point is one line.
        const pointBox = numberBox('fp-point', row.point, 'Fill point number', 'numeric');
        card.appendChild(labelled('Fill point', pointBox, 'fp-point-cell'));
        const remove = make('button', 'product-card-remove fp-remove', '✕');
        remove.type = 'button';
        remove.setAttribute('aria-label', `Remove fill point ${blankText(row.point) ? idx + 1 : row.point}`);
        remove.addEventListener('click', () => {
          r.splice(idx, 1);
          changed();
          redraw();
          // v212 review: the next row's ✕ moves up under the finger, and the
          // second tap of a double tap removed that one too (dialog.js).
          if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
        });
        pointBox.addEventListener('input', () => { row.point = pointBox.value.trim(); changed(); });

        const where = make('input', 'fp-input fp-location');
        where.type = 'text';
        where.maxLength = 80;
        where.placeholder = 'e.g. Front left corner, by the tap';
        where.value = row.location || '';
        // v212 review: on a PC the box can be narrower than what was typed;
        // the whole of it shows on hover, and it prints in full.
        where.title = where.value;
        where.addEventListener('input', () => { row.location = where.value; where.title = where.value; changed(); });
        card.appendChild(labelled('Where', where, 'fp-where'));

        const grid = make('div', 'fp-grid');
        // A number box that is not a number this column can count is marked,
        // the same as a bait count (v212 review), and left out of the totals.
        const mark = (box, max) => {
          const raw = box.value.trim();
          const bad = !!raw && countable(raw, max) === null;
          box.classList.toggle('fp-bad', bad);
          if (bad) box.setAttribute('aria-invalid', 'true'); else box.removeAttribute('aria-invalid');
        };
        const bind = (key, box) => {
          mark(box, LIMIT_OF[key]);
          box.addEventListener('input', () => { row[key] = box.value.trim(); mark(box, LIMIT_OF[key]); changed(); });
        };
        if (refill) {
          const needs = numberBox('fp-needs', row.litresNeeded, 'Litres this fill point needs');
          const added = numberBox('fp-added', row.litresAdded, 'Litres added this visit');
          const kpa = numberBox('fp-pressure', row.pressure, 'Pressure this visit in kPa');
          bind('litresNeeded', needs); bind('litresAdded', added); bind('pressure', kpa);
          grid.append(labelled('Needs (L)', needs), labelled('Added (L)', added), labelled('Pressure (kPa)', kpa));
          card.appendChild(grid);
          const took = make('div', 'fp-took');
          took.appendChild(make('span', 'fp-cell-label', 'Took product?'));
          const toggle = make('div', 'yesno-toggle fp-took-toggle');
          toggle.setAttribute('role', 'group');
          for (const answer of ['Yes', 'No']) {
            const b = make('button', `yesno-btn fp-took-btn${row.took === answer ? ' active' : ''}`, answer);
            b.type = 'button';
            b.dataset.took = answer;
            b.setAttribute('aria-pressed', row.took === answer ? 'true' : 'false');
            b.addEventListener('click', () => {
              row.took = answer;
              toggle.querySelectorAll('.fp-took-btn').forEach((x) => {
                x.classList.toggle('active', x === b);
                x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
              });
              changed();
            });
            toggle.appendChild(b);
          }
          took.appendChild(toggle);
          card.appendChild(took);
        } else {
          const pipe = numberBox('fp-pipe', row.pipeLength, 'Pipe length in metres');
          const litres = numberBox('fp-litres', row.litres, 'Litres of mix this fill point needs');
          bind('pipeLength', pipe); bind('litres', litres);
          grid.append(labelled('Pipe length (m)', pipe), labelled('Litres it needs', litres));
          card.appendChild(grid);
        }
        card.appendChild(remove);
        cards.appendChild(card);
      });
      drawTotals();
    }

    const add = make('button', 'btn btn-outline fp-add', '+ Add fill point');
    add.type = 'button';
    add.addEventListener('click', () => {
      keep();
      const numbers = rowsOf(rows).map((x) => num(x.point)).filter(isNum);
      const next = numbers.length ? Math.max(...numbers) + 1 : rows.length + 1;
      rows.push(refill
        ? { id: uid(), point: String(next), location: '', pipeLength: '', litresNeeded: '', litresAdded: '', pressure: '', took: '' }
        : { id: uid(), point: String(next), location: '', pipeLength: '', litres: '' });
      changed();
      redraw();
      const last = cards.querySelector('.fp-row:last-child .fp-location');
      if (last && typeof last.focus === 'function') last.focus();
    });

    wrap.append(cards, totals, notTook, add);
    redraw();
    return wrap;
  }

  // ---------- screen: the bait station counts ----------
  function renderStationCounts(field, values, opts) {
    const o = opts || {};
    const wrap = make('div', 'bait-counts');
    wrap.dataset.baitCounts = field.id;
    const total = make('p', 'bc-total');
    total.setAttribute('aria-live', 'polite');
    const drawTotal = () => {
      const t = countTotal(values[field.id]);
      total.textContent = `Total: ${plural(t, 'station')}`;
    };
    for (const k of STATION_KINDS) {
      const row = make('label', 'bc-row');
      const words = make('span', 'bc-label', k.label);
      words.appendChild(make('small', 'bc-hint', k.hint));
      const input = make('input', 'bc-input');
      input.type = 'text';
      input.inputMode = 'numeric';
      input.pattern = '[0-9]*';
      // v212 review: no 3-character limit. At 3 characters the app's "that is
      // as much as this box holds" warning fired on every count from 100 to
      // 500 (nothing was dropped), and "1,000" became "1,0". The count is
      // checked instead, with the words under the box.
      input.maxLength = 6;
      input.autocomplete = 'off';
      input.dataset.kind = k.key;
      input.setAttribute('aria-label', `${k.label}: how many stations`);
      const now = countsOf(values[field.id])[k.key];
      input.value = blankText(now) ? '' : String(now);
      const why = make('span', 'bc-why hidden', `Whole number, 0 to ${LIMITS.stations}.`);
      why.id = `bc-why-${field.id}-${k.key}`;
      input.setAttribute('aria-describedby', why.id);
      const markBad = () => {
        const bad = Number.isNaN(countOf(values[field.id], k.key));
        input.classList.toggle('bc-bad', bad);
        if (bad) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
        why.classList.toggle('hidden', !bad);
      };
      input.addEventListener('input', () => {
        const typed = input.value.trim();
        const n = num(typed);
        // A new object each time: the saved answer is never changed in place.
        const next = { ...countsOf(values[field.id]) };
        if (!typed) delete next[k.key];
        else next[k.key] = isNum(n) && Number.isInteger(n) ? n : typed;
        values[field.id] = next;
        markBad();
        drawTotal();
        drawNote();
        if (o.onChange) o.onChange(field, next);
      });
      row.append(words, input, why);
      wrap.appendChild(row);
      markBad();
    }
    drawTotal();
    wrap.appendChild(total);
    // What signing did (opts.register: the certificate's stationRegister),
    // or what it will do.
    const reg = o.register || null;
    const noteEl = make('p', 'field-help bc-register-note');
    function drawNote() {
      noteEl.textContent = registerNote(reg, values[field.id]);
    }
    drawNote();
    wrap.appendChild(noteEl);
    return wrap;
  }

  // What the register note says (v212 review: after the counts were changed
  // on a signed certificate it still said "stations 1 to 8" beside "Total: 9
  // stations", with nothing about the station that is not on the register).
  function registerNote(reg, counts) {
    const started = reg && Array.isArray(reg.stationRecords) ? reg.stationRecords.length : 0;
    const total = countTotal(counts);
    if (reg && reg.leftAt) {
      return `The property already had ${plural(Number(reg.existing) || 0, 'station')} on its register when this was signed, so the register was left as it was.`;
    }
    if (reg && reg.startedAt) {
      const head = started
        ? `Signing this certificate started the property's station register: stations 1 to ${started}.`
        : 'Signing this certificate started the property\'s station register.';
      const rebuilt = reg.rebuiltAt ? ' It was updated when the counts were changed, before any visit had used it.' : '';
      if (total === started) return head + rebuilt;
      const more = total - started;
      const mend = more > 0
        ? `add the ${more === 1 ? 'new station' : `${more} new stations`} on the next monitoring visit`
        : `mark the ${-more === 1 ? 'station' : `${-more} stations`} taken out on the next monitoring visit`;
      if (reg.inUseAt) {
        return `${head}${rebuilt} The counts now add up to ${plural(total, 'station')}, but a monitoring visit had already used the register, so it still has ${started ? `1 to ${started}` : 'none'}: ${mend}.`;
      }
      return `${head}${rebuilt} The counts now add up to ${plural(total, 'station')}. Saving updates the register to match if no monitoring visit has used it yet; if one has, ${mend}.`;
    }
    return 'Signing this certificate starts the property\'s station register with these stations, numbered from 1. A property that already has stations keeps its register as it is.';
  }

  window.SystemRecords = {
    num, LIMITS, STATION_KINDS, countable, badNumbers,
    certTotals, refillTotals, pointsDoneText, totalMixText, carryRows, sourceRowsOf,
    countOf, countTotal, registerRows, rebuildRegisterRows, registerNote,
    fieldErrors, printHtml, summarise, applyWorkedOut, syncWorkedOut,
    renderFillPoints, renderStationCounts,
  };
})();
