// Working hours (v228).
//
// WHY. Tal, 15 Dec 2026, item 1 of the launch plan: "working hours". The
// diary, one-tap Book and the booking assistant all worked to 7am-6pm every
// day of the week, written into the code (scheduler.js, schedule-agent.js).
// A business that does not work Sundays, or stops at 4 on a Friday, had no
// way to say so.
//
// WHAT. The owner sets which days the business is open and its hours, in
// Settings > Working hours. Then:
//   - the diary shades the closed half hours and closed days;
//   - booking outside them asks first ("Book it anyway?"), never refuses:
//     an emergency at 7pm is real work;
//   - one-tap Book and the booking assistant only offer open times;
//   - a better order for the day says when it would run past closing.
// Until the owner chooses, every day is 7am-6pm and nothing is shaded or
// asked, exactly as before.
//
// WHERE IT IS KEPT. With the business (organisations.working_hours, migration
// 073), so every phone in the team sees the same hours. A server without the
// column yet: kept on the owner's device, and sent up by itself once the
// column exists. The demo keeps it until "Reset demo" (org.js).
//
// SHAPE. { v: 1, days: { "0": [7, 18], ..., "6": null } }: Sunday is 0, as
// Date.getDay() counts; each open day is [opens, closes] in hours on the
// local clock, in half hours (7.5 is 7:30am); null is closed.
(() => {
  'use strict';

  const DEFAULT_OPEN = 7;
  const DEFAULT_CLOSE = 18;
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  // The week as a diary reads it: Monday first.
  const WEEK = [1, 2, 3, 4, 5, 6, 0];
  // The times on offer: 5am to 10pm in half hours.
  const FIRST = 5;
  const LAST = 22;
  const DEVICE_KEY = 'scope.workingHours.v1' + (window.IS_TEST ? ':test' : '');

  function defaults() {
    const days = {};
    for (let d = 0; d < 7; d++) days[d] = [DEFAULT_OPEN, DEFAULT_CLOSE];
    return days;
  }
  const halfHour = (n) => Math.round(Number(n) * 2) / 2;
  const okTime = (n) => Number.isFinite(Number(n)) && Number(n) >= 0 && Number(n) <= 24;

  // A stored value made safe, or null when it is not one.
  function clean(v) {
    if (!v || typeof v !== 'object') return null;
    const src = v.days && typeof v.days === 'object' ? v.days : null;
    if (!src) return null;
    const days = {};
    let any = false;
    for (let d = 0; d < 7; d++) {
      const w = src[d] !== undefined ? src[d] : src[String(d)];
      if (Array.isArray(w) && w.length === 2 && okTime(w[0]) && okTime(w[1]) && halfHour(w[1]) > halfHour(w[0])) {
        days[d] = [halfHour(w[0]), halfHour(w[1])];
        any = true;
      } else {
        days[d] = null;
      }
    }
    return any ? { v: 1, days } : null;
  }

  // v228 review (R1-2): the device copy belongs to one business. Another
  // business signed in on the same phone never gets these hours, in its
  // diary or sent up into its own business.
  const orgId = () => String(org().id || '');
  function deviceCopy() {
    try {
      const v = JSON.parse(localStorage.getItem(DEVICE_KEY) || 'null');
      if (!v || typeof v !== 'object') return null;
      const mine = String(v.org || '') === orgId() && (!!v.org || !!window.IS_DEMO || !!window.IS_TEST);
      return mine ? clean(v) : null;
    } catch (e) { return null; }
  }
  function keepOnDevice(value) {
    try {
      if (value) localStorage.setItem(DEVICE_KEY, JSON.stringify(Object.assign({}, value, { org: orgId() })));
      else localStorage.removeItem(DEVICE_KEY);
      return true;
    } catch (e) { return false; }
  }

  const org = () => (window.Org && typeof window.Org.get === 'function' ? window.Org.get() : {});
  // The server can keep them (migration 073), or this is the demo.
  const supported = () => !!window.IS_DEMO || !!org().hoursSupported;

  // The owner's choice: the business's, then this device's, then none.
  let memo = null;
  function stored() {
    if (memo) return memo.value;
    const fromOrg = clean(org().workingHours);
    const value = fromOrg || deviceCopy();
    memo = { value };
    return value;
  }
  const forget = () => { memo = null; };
  document.addEventListener('scope-org', forget);
  document.addEventListener('scope-hours', forget);

  // Whether the owner has chosen hours. Until then nothing is shaded or
  // asked, as before v228.
  const isSet = () => !!stored();
  function days() {
    const s = stored();
    const out = {};
    const d0 = s ? s.days : defaults();
    for (let d = 0; d < 7; d++) out[d] = d0[d] ? d0[d].slice() : null;
    return out;
  }
  // [opens, closes] for a day (a Date, a time, or 0-6), or null when closed.
  function forDay(day) {
    const dow = typeof day === 'number' && day >= 0 && day <= 6 && Number.isInteger(day) ? day : new Date(day).getDay();
    const w = days()[dow];
    return w ? w.slice() : null;
  }
  // For availability.js: the same shape its config takes.
  const availHours = () => days();
  // The first and last hour the diary draws: never narrower than 7am-6pm
  // (an early start can still be booked on purpose), wider when the
  // business opens earlier or closes later.
  function gridHours() {
    let lo = DEFAULT_OPEN;
    let hi = DEFAULT_CLOSE;
    const d = days();
    for (let i = 0; i < 7; i++) {
      if (!d[i]) continue;
      lo = Math.min(lo, Math.floor(d[i][0]));
      hi = Math.max(hi, Math.ceil(d[i][1]));
    }
    return [lo, hi];
  }
  // Whether a half hour of a day (minutes from midnight) is outside the
  // hours. Only once the owner has chosen hours.
  function closedAt(day, minuteOfDay) {
    if (!isSet()) return false;
    const w = forDay(day);
    if (!w) return true;
    const h = minuteOfDay / 60;
    return h < w[0] || h >= w[1];
  }

  const pad = (n) => String(n).padStart(2, '0');
  function fmt(h) {
    const mins = Math.round(h * 60);
    const hh = Math.floor(mins / 60) % 24;
    const mm = mins % 60;
    const h12 = hh % 12 === 0 ? 12 : hh % 12;
    return `${h12}${mm ? `:${pad(mm)}` : ''}${hh >= 12 ? 'pm' : 'am'}`;
  }
  const span = (w) => (w ? `${fmt(w[0])}–${fmt(w[1])}` : 'closed');
  function describeDay(day) {
    const dow = typeof day === 'number' ? day : new Date(day).getDay();
    return `${DAY_NAMES[dow]} ${span(forDay(dow))}`;
  }
  // "Mon–Fri 7am–6pm, Sat 8am–12pm, Sun closed".
  function summary() {
    const d = days();
    const groups = [];
    for (const dow of WEEK) {
      const words = span(d[dow]);
      const last = groups[groups.length - 1];
      if (last && last.words === words) last.to = dow; else groups.push({ from: dow, to: dow, words });
    }
    return groups.map((g) => `${DAY_SHORT[g.from]}${g.to !== g.from ? `–${DAY_SHORT[g.to]}` : ''} ${g.words}`).join(', ');
  }

  // Why a booking is outside the hours, in a sentence, or '' when it is
  // inside them (or the owner has not chosen hours).
  function outsideWords(startAt, durationMins) {
    if (!isSet() || !Number.isFinite(Number(startAt))) return '';
    const at = new Date(Number(startAt));
    const dow = at.getDay();
    const w = forDay(dow);
    const name = DAY_NAMES[dow];
    if (!w) return `The business is closed on ${name}s.`;
    const start = at.getHours() + at.getMinutes() / 60;
    const end = start + (Number(durationMins) > 0 ? Number(durationMins) : 60) / 60;
    if (start < w[0]) return `That starts before you open (${fmt(w[0])} on ${name}s).`;
    if (start >= w[1]) return `That starts after you close (${fmt(w[1])} on ${name}s).`;
    if (end > w[1] + 1e-9) return `That runs past closing time (${fmt(w[1])} on ${name}s).`;
    return '';
  }

  // Saves the owner's choice. Resolves to 'business' (everyone's diary) or
  // 'device' (this device only, until the server has the column).
  async function save(value) {
    const c = clean(value);
    if (!c) throw new Error('Keep at least one day open.');
    let where = 'device';
    if (supported() && window.Org && typeof window.Org.save === 'function') {
      await window.Org.save({ workingHours: c });
      keepOnDevice(null);
      where = 'business';
    } else if (!keepOnDevice(c)) {
      throw new Error('The working hours could not be kept on this device.');
    }
    forget();
    document.dispatchEvent(new Event('scope-hours'));
    return where;
  }

  // A choice kept on the owner's device before the server had the column
  // goes up once it does: the owner's own hours, by the owner's device.
  // Tried once a visit: a refusal is not retried on every refresh.
  let sending = false;
  let triedSend = false;
  document.addEventListener('scope-org', () => {
    if (sending || triedSend || window.IS_DEMO || window.IS_TEST) return;
    const o = org();
    const kept = deviceCopy();
    if (!kept || !o.hoursSupported) return;
    // v228 review (R1-2): the business has its own hours now; this device's
    // older copy is dropped, never sent over them later.
    if (clean(o.workingHours)) { keepOnDevice(null); forget(); return; }
    if (!window.Sync || typeof window.Sync.isAdmin !== 'function' || !window.Sync.isAdmin()) return;
    sending = true;
    triedSend = true;
    window.Org.save({ workingHours: kept })
      .then(() => { keepOnDevice(null); forget(); document.dispatchEvent(new Event('scope-hours')); })
      .catch((e) => { if (window.ErrorLog) window.ErrorLog.note(e, 'working hours: send the device copy'); })
      .finally(() => { sending = false; });
  });

  // ---------- Settings > Working hours ----------
  function make(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const toast = (m) => { if (window.Common && window.Common.toast) window.Common.toast(m); };

  function timeSelect(id, value, label) {
    const s = make('select', 'booking-edit-select hours-select');
    s.id = id;
    s.setAttribute('aria-label', label);
    for (let h = FIRST; h <= LAST; h += 0.5) {
      const o = make('option', '', fmt(h));
      o.value = String(h);
      s.appendChild(o);
    }
    // A stored time outside the list (set elsewhere) is kept, not lost.
    if (!Array.from(s.options).some((o) => Number(o.value) === value)) {
      const o = make('option', '', fmt(value));
      o.value = String(value);
      s.insertBefore(o, Array.from(s.options).find((x) => Number(x.value) > value) || null);
    }
    s.value = String(value);
    return s;
  }

  function openEditor() {
    const old = document.getElementById('working-hours-panel');
    if (old) old.remove();
    const panel = make('section', 'modal');
    panel.id = 'working-hours-panel';
    const card = make('div', 'business-card working-hours-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'working-hours-title');
    const h = make('h2', '', 'Working hours');
    h.id = 'working-hours-title';
    h.tabIndex = -1;
    card.appendChild(h);
    card.appendChild(make('p', 'business-hint',
      'The days and times the business takes bookings. The diary shades the rest, and booking outside them asks first. '
      + 'One-tap Book and the booking assistant only offer these times.'));
    if (!supported()) {
      const note = make('p', 'business-hint hours-device-note',
        'Kept on this device until Scope’s server has its next update. Then everyone’s diary uses them.');
      note.id = 'working-hours-device-note';
      card.appendChild(note);
    }

    const start = days();
    const rows = {};
    const list = make('div', 'hours-list');
    list.id = 'working-hours-list';
    for (const dow of WEEK) {
      const w = start[dow];
      const row = make('div', 'hours-row');
      row.dataset.day = String(dow);
      const toggle = make('label', 'business-toggle hours-day');
      const box = make('input');
      box.type = 'checkbox';
      box.id = `working-hours-open-${dow}`;
      box.checked = !!w;
      toggle.append(box, document.createTextNode(` ${DAY_NAMES[dow]}`));
      const times = make('div', 'hours-times');
      const from = timeSelect(`working-hours-from-${dow}`, w ? w[0] : DEFAULT_OPEN, `${DAY_NAMES[dow]} opens`);
      const to = timeSelect(`working-hours-to-${dow}`, w ? w[1] : DEFAULT_CLOSE, `${DAY_NAMES[dow]} closes`);
      const fromWrap = make('label', 'hours-time');
      fromWrap.append(make('span', 'business-label', 'Opens'), from);
      const toWrap = make('label', 'hours-time');
      toWrap.append(make('span', 'business-label', 'Closes'), to);
      times.append(fromWrap, toWrap);
      const closedWord = make('p', 'hours-closed', 'Closed');
      const drawRow = () => {
        times.classList.toggle('hidden', !box.checked);
        closedWord.classList.toggle('hidden', box.checked);
      };
      box.addEventListener('change', drawRow);
      row.append(toggle, times, closedWord);
      drawRow();
      rows[dow] = { box, from, to, drawRow };
      list.appendChild(row);
    }
    card.appendChild(list);

    const reset = make('button', 'link-btn hours-reset', 'Use 7am–6pm every day');
    reset.type = 'button';
    reset.id = 'working-hours-reset';
    reset.addEventListener('click', () => {
      for (const dow of WEEK) {
        const r = rows[dow];
        r.box.checked = true;
        r.from.value = String(DEFAULT_OPEN);
        r.to.value = String(DEFAULT_CLOSE);
        r.drawRow();
      }
    });
    card.appendChild(reset);

    const err = make('p', 'two-step-error hidden');
    err.id = 'working-hours-error';
    err.setAttribute('role', 'alert');
    card.appendChild(err);

    const value = () => {
      const d = {};
      for (const dow of WEEK) {
        const r = rows[dow];
        d[dow] = r.box.checked ? [Number(r.from.value), Number(r.to.value)] : null;
      }
      return { v: 1, days: d };
    };
    const startedAs = JSON.stringify(value());
    const problem = (v) => {
      for (const dow of WEEK) {
        const w = v.days[dow];
        if (w && !(w[1] > w[0])) return `On ${DAY_NAMES[dow]}, the closing time has to be after the opening time.`;
      }
      if (!WEEK.some((dow) => v.days[dow])) return 'Keep at least one day open.';
      return '';
    };

    const actions = make('div', 'row gap');
    const cancel = make('button', 'btn btn-secondary flex1', 'Cancel');
    cancel.type = 'button';
    cancel.id = 'working-hours-cancel';
    let asking = false;
    cancel.addEventListener('click', async () => {
      if (asking) return;
      if (JSON.stringify(value()) !== startedAs && window.Common && window.Common.askConfirm) {
        asking = true;
        let leave = false;
        try {
          leave = await window.Common.askConfirm('Your changes to the working hours will be lost.',
            { title: 'Leave without saving?', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true });
        } finally { asking = false; }
        if (!leave) return;
      }
      panel.remove();
    });
    const saveBtn = make('button', 'btn btn-primary flex1', 'Save');
    saveBtn.type = 'button';
    saveBtn.id = 'working-hours-save';
    let busy = false;
    saveBtn.addEventListener('click', async () => {
      if (busy) return;
      const v = value();
      const why = problem(v);
      err.textContent = why;
      err.classList.toggle('hidden', !why);
      if (why) return;
      busy = true;
      saveBtn.disabled = true;
      try {
        const where = await save(v);
        toast(where === 'business'
          ? `Working hours saved: ${summary()}.`
          : `Working hours saved on this device: ${summary()}.`);
        panel.remove();
      } catch (e) {
        if (window.ErrorLog) window.ErrorLog.note(e, 'working hours: save');
        toast((e && e.message) || 'Could not save the working hours.');
        saveBtn.disabled = false;
      } finally { busy = false; }
    });
    actions.append(cancel, saveBtn);
    card.appendChild(actions);
    panel.appendChild(card);
    document.body.appendChild(panel);
    h.focus();
    return panel;
  }

  // The part of Settings that opens it.
  function settingsSection() {
    const node = make('div', 'working-hours-settings');
    const head = make('h3', 'business-subhead', 'Working hours');
    const about = make('p', 'business-hint');
    about.id = 'business-hours-state';
    const open = make('button', 'btn btn-outline full', 'Change working hours');
    open.type = 'button';
    open.id = 'business-hours-open';
    const draw = () => {
      about.textContent = isSet()
        ? `${summary()}. The diary shades the rest and asks before booking outside them.`
        : `${summary()}, until you choose your own. Nothing is shaded in the diary until then.`;
    };
    draw();
    about.__redraw = draw;
    if (!window.__hoursSummaryListener) {
      window.__hoursSummaryListener = true;
      document.addEventListener('scope-hours', () => {
        const host = document.getElementById('business-hours-state');
        if (host && host.__redraw) host.__redraw();
      });
    }
    open.addEventListener('click', openEditor);
    node.append(head, about, open);
    return { node };
  }

  window.WorkingHours = {
    DEFAULT_OPEN, DEFAULT_CLOSE, DAY_NAMES,
    clean, days, forDay, availHours, gridHours, closedAt, isSet, supported,
    fmt, describeDay, summary, outsideWords, save, openEditor, settingsSection,
    // The suite only: forget this device's copy.
    _clearDevice() { keepOnDevice(null); forget(); },
  };
})();
