// ---------------------------------------------------------------------------
// stock-ui.js - the Chemical stock screen (v230), over stock.js.
//
// WHERE IT SHOWS
//   - More > Chemical stock (beside the chemical register), phone and PC:
//     what is running low, every tracked product with what is on hand, and
//     "+ Track stock for a product" for the owner.
//   - A product: on hand and how it was worked out, the jobs that used it
//     (each opens its job), its deliveries and counts with who and when, and
//     its safety data sheet and label.
//   - The owner records a delivery or a stock count, and changes a
//     product's settings. A technician sees the stock and opens the safety
//     data sheet and label; nothing to change.
//   - On a treatment report's product, a small "Safety data sheet" link
//     when one is saved, and what is on hand for the office (report.js asks
//     productNote).
//   - The count of products running low: a badge on More, and a line under
//     Needs attention on the PC's Home (home-ui.js), for the office.
// Nothing here sends anything to anyone.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const view = document.getElementById('view-chem-stock');
  const S = () => window.Stock;
  const toast = (m) => window.Common.toast(m);
  const lower = (s) => String(s || '').toLowerCase();

  function make(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(cls, text, id) {
    const b = make('button', cls, text);
    b.type = 'button';
    if (id) b.id = id;
    return b;
  }
  function link(cls, text, href) {
    const a = make('a', cls, text);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }

  // "16 Nov" (the year when it is not this one).
  function fmtDate(iso) {
    const ms = S().dayMs(iso);
    if (!Number.isFinite(ms)) return '';
    const d = new Date(ms);
    const same = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString('en-AU', same ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function fmtWhen(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${fmtDate(S().isoDay(ms))} ${d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, '').toLowerCase()}`;
  }
  function who(email) {
    // No email: made on this phone before anyone signed in (the server
    // stamps every record it keeps), so it was whoever is holding it.
    if (!email) return S().currentEmail() ? '' : 'you';
    if (email === S().currentEmail()) return 'you';
    return (window.Org && window.Org.nameFor ? window.Org.nameFor(email) : email) || email;
  }
  const q = (n, unit) => S().fmtQty(n, unit);
  const unitShort = (unit) => (unit === 'each' ? '' : ` ${unit}`);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;

  // ---------- The screen ----------
  const body = () => document.getElementById('stock-body');
  let lastFocus = '';

  async function open(focus) {
    if (!view) return;
    lastFocus = focus || '';
    if (window.hideAllAppViews) window.hideAllAppViews();
    view.classList.remove('hidden');
    render();
    try { await S().refresh({ force: true }); } catch (e) { if (window.ErrorLog) window.ErrorLog.note(e, 'stock: refresh'); }
    render();
    if (lastFocus === 'low') {
      const low = document.getElementById('stock-low');
      if (low) low.scrollIntoView({ block: 'start' });
    }
  }
  const shown = () => !!view && !view.classList.contains('hidden');

  function notes(host) {
    const canRecord = S().canRecord();
    if (!canRecord) {
      host.appendChild(make('p', 'business-note stock-note', 'The owner records deliveries and counts. You can see what is on hand, and open the safety data sheet or label where one is saved.'));
    } else if (S().serverReady() === false) {
      const n = make('p', 'business-note stock-note', 'Kept on this device until Scope’s server has its next update. Then the rest of the team sees it too.');
      n.id = 'stock-device-note';
      host.appendChild(n);
    }
  }

  function productRow(p) {
    const b = button(`stock-row${p.low ? ' stock-row-low' : ''}`);
    b.dataset.key = p.key;
    b.append(
      make('span', 'stock-row-name', p.name),
      make('span', 'stock-row-qty', `${q(p.onHand, p.unit)}${p.unit === 'each' ? ' on hand' : ''}`),
    );
    const meta = [];
    if (p.negative) meta.push('More used than recorded: count it');
    else if (p.low) meta.push(`Low: reorder (low at ${q(p.lowLevel, p.unit)})`);
    else if (p.lowLevel != null) meta.push(`Low at ${q(p.lowLevel, p.unit)}`);
    meta.push(p.lastCount ? `Counted ${fmtDate(p.lastCount.onDate)}` : 'Not counted yet');
    if (p.notCounted) meta.push(`${plural(p.notCounted, 'amount')} not counted`);
    b.appendChild(make('span', 'stock-row-meta', meta.join(' · ')));
    b.addEventListener('click', () => openProduct(p.key));
    return b;
  }

  function render() {
    const host = body();
    if (!host || !S()) return;
    const snap = S().snapshot();
    host.textContent = '';
    notes(host);
    const canRecord = S().canRecord();
    if (snap.low.length) {
      const card = make('div', 'card stock-low-card');
      card.id = 'stock-low';
      card.appendChild(make('h2', 'stock-h', `Running low (${snap.low.length})`));
      card.appendChild(make('p', 'stock-hint', canRecord ? 'At or below the level you set. Order more, then record the delivery.' : 'Tell the office when it’s getting low.'));
      const list = make('ul', 'stock-list');
      for (const p of snap.low) { const li = make('li'); li.appendChild(productRow(p)); list.appendChild(li); }
      card.appendChild(list);
      host.appendChild(card);
    }
    host.appendChild(make('h2', 'stock-h', 'Tracked products'));
    if (!snap.products.length) {
      host.appendChild(make('p', 'business-note stock-empty', canRecord
        ? 'No products tracked yet. Pick the ones you want to keep an eye on: Scope works out what is left from your deliveries, your counts and the amounts on your treatment reports.'
        : 'The owner has not set up any products yet.'));
    } else {
      const list = make('ul', 'stock-list');
      list.id = 'stock-list';
      for (const p of snap.products) { const li = make('li'); li.appendChild(productRow(p)); list.appendChild(li); }
      host.appendChild(list);
    }
    if (canRecord) {
      const add = button('btn btn-primary full stock-track-btn', '+ Track stock for a product', 'stock-track-btn');
      add.addEventListener('click', () => openTrack());
      host.appendChild(add);
    }
    host.appendChild(make('p', 'business-note', 'How it is worked out: the last count, plus deliveries since, less what the treatment reports since then say was used (the concentrate, or the amount of a gel, bait or dust). Products only proposed in a plan are never counted. Change or delete a report and the stock follows.'));
    const reg = button('link-btn stock-register-link', 'Open the chemical register', 'stock-open-register');
    reg.addEventListener('click', () => { if (window.ChemRegisterUI) window.ChemRegisterUI.open(); });
    host.appendChild(reg);
  }

  // ---------- A product ----------
  let openKey = '';
  function closeProduct() {
    const p = document.getElementById('stock-product-panel');
    if (p) p.remove();
    openKey = '';
  }

  function openProduct(key) {
    closeProduct();
    const p = S().snapshot().byKey.get(key);
    if (!p) return null;
    openKey = key;
    const panel = make('section', 'modal stock-panel');
    panel.id = 'stock-product-panel';
    const card = make('div', 'business-card stock-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'stock-product-title');
    fillProduct(card, p);
    panel.appendChild(card);
    panel.addEventListener('click', (e) => { if (e.target === panel) closeProduct(); });
    document.body.appendChild(panel);
    if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(panel);
    const h = document.getElementById('stock-product-title');
    if (h) h.focus();
    return panel;
  }

  function fillProduct(card, p) {
    const canRecord = S().canRecord();
    card.textContent = '';
    const h = make('h2', 'stock-title', p.name);
    h.id = 'stock-product-title';
    h.tabIndex = -1;
    card.appendChild(h);
    const big = make('p', `stock-big${p.low ? ' stock-big-low' : ''}`);
    big.id = 'stock-product-onhand';
    big.append(make('span', 'stock-big-figure', q(p.onHand, p.unit)), make('span', 'stock-big-label', ' on hand'));
    card.appendChild(big);
    if (p.negative) {
      card.appendChild(make('p', 'stock-warn', 'More has been used than was counted and delivered. A delivery may not be recorded yet: count what is on the shelf to start again from there.'));
    } else if (p.low) {
      card.appendChild(make('p', 'stock-warn', `At or below your low-stock level of ${q(p.lowLevel, p.unit)}. Time to order more.`));
    }
    // How it was worked out.
    const parts = [];
    parts.push(p.lastCount ? `Counted ${q(p.lastCount.qty, p.unit)} on ${fmtDate(p.lastCount.onDate)}` : `No count yet (tracked since ${fmtDate(S().isoDay(p.since || Date.now()))})`);
    if (p.deliveries.length) parts.push(`+ ${q(p.delivered, p.unit)} delivered`);
    const counted = p.usedRows.filter((u) => u.qty != null);
    // No zero parts (v230 review R2-9): "− 0 L used on 0 jobs" read like a
    // machine.
    if (counted.length) parts.push(`− ${q(p.used, p.unit)} used on ${plural(counted.length, 'job')}`);
    const sum = make('p', 'stock-sum', parts.join(' ') + (counted.length ? '' : `. Nothing used ${p.lastCount ? 'since' : 'yet'}.`));
    sum.id = 'stock-product-sum';
    card.appendChild(sum);
    if (p.notCounted) {
      card.appendChild(make('p', 'stock-warn stock-warn-soft', `${plural(p.notCounted, 'amount')} on reports could not be counted: see Used on jobs below. ${canRecord ? 'Fix the report, or count the stock.' : 'Fix the report, or tell the office.'}`));
    }
    if (p.unreadable.length) {
      card.appendChild(make('p', 'stock-warn stock-warn-soft', `${plural(p.unreadable.length, 'record')} in another unit could not be counted.`));
    }
    if (!p.lastCount && canRecord) {
      card.appendChild(make('p', 'stock-hint', 'Count what is on the shelf once, and Scope works it out from there.'));
    }

    if (canRecord) {
      const acts = make('div', 'stock-actions');
      const del = button('btn btn-outline', 'Record a delivery', 'stock-delivery-btn');
      del.addEventListener('click', () => openRecord(p.key, 'delivery'));
      const cnt = button('btn btn-outline', 'Record a stock count', 'stock-count-btn');
      cnt.addEventListener('click', () => openRecord(p.key, 'count'));
      const set = button('btn btn-secondary', 'Settings', 'stock-settings-btn');
      set.addEventListener('click', () => openTrack(p.key));
      acts.append(del, cnt, set);
      card.appendChild(acts);
    }

    // Safety data sheet and label.
    card.appendChild(make('h3', 'business-subhead', 'Safety data sheet and label'));
    const safety = make('div', 'stock-links');
    safety.id = 'stock-product-links';
    const st = p.settings;
    if (st.sdsUrl) safety.appendChild(link('btn btn-outline stock-link', 'Safety data sheet', st.sdsUrl));
    if (st.labelUrl) safety.appendChild(link('btn btn-outline stock-link', 'Label', st.labelUrl));
    const apvma = S().apvmaLabelUrl(st.apvma);
    if (apvma && apvma !== st.labelUrl) safety.appendChild(link('btn btn-outline stock-link', 'Label on the APVMA register', apvma));
    if (!safety.childNodes.length) {
      safety.appendChild(make('p', 'stock-hint', canRecord
        ? 'None saved yet. Add the links in Settings, so anyone can open them on site.'
        : 'None saved yet.'));
    }
    card.appendChild(safety);
    if (st.sdsUrl || st.labelUrl || apvma) card.appendChild(make('p', 'stock-hint', 'They open from the web, so they need signal.'));
    const facts = [];
    if (st.supplier) facts.push(`Supplier: ${st.supplier}`);
    if (st.packSize) facts.push(`Pack: ${q(st.packSize, p.unit)}`);
    if (st.apvma) facts.push(`APVMA ${st.apvma}`);
    if (facts.length) card.appendChild(make('p', 'stock-hint', facts.join(' · ')));

    // Used on jobs.
    card.appendChild(make('h3', 'business-subhead', p.lastCount ? `Used on jobs since the count on ${fmtDate(p.lastCount.onDate)}` : 'Used on jobs'));
    if (!p.usedRows.length) {
      card.appendChild(make('p', 'stock-hint', 'None yet.'));
    } else {
      const ul = make('ul', 'stock-used');
      ul.id = 'stock-used-list';
      for (const u of p.usedRows) {
        const li = make('li');
        const b = button(`stock-used-row${u.qty == null ? ' stock-used-not' : ''}`);
        b.dataset.job = u.jobId;
        b.append(
          make('span', 'stock-used-where', u.address || 'No address'),
          // In the report's own unit ("72 mL"), as the technician wrote it.
          make('span', 'stock-used-qty', u.qty != null ? usedText(u, p.unit) : (u.pending ? 'not yet' : 'not counted')),
          make('span', 'stock-used-meta', [fmtDate(u.date), u.amountText && u.qty == null ? `“${u.amountText}”` : '', u.reason, u.signed ? '' : 'not signed'].filter(Boolean).join(' · ')),
        );
        b.addEventListener('click', () => {
          closeProduct();
          if (window.showJobViewById) window.showJobViewById(u.jobId);
        });
        li.appendChild(b);
        ul.appendChild(li);
      }
      card.appendChild(ul);
    }

    // Deliveries and counts.
    card.appendChild(make('h3', 'business-subhead', 'Deliveries and counts'));
    if (!p.records.length) {
      card.appendChild(make('p', 'stock-hint', 'None recorded yet.'));
    } else {
      const ul = make('ul', 'stock-history');
      ul.id = 'stock-history';
      for (const r of p.records.slice(0, 60)) {
        const li = make('li', `stock-rec${r.removedAt ? ' stock-rec-removed' : ''}`);
        li.dataset.id = r.id;
        const what = r.kind === 'delivery' ? 'Delivery' : 'Count';
        const amount = `${S().fmtQty(r.amount, r.unit)}${r.unit === 'each' ? '' : ''}`;
        const line = make('p', 'stock-rec-line', `${what}: ${amount} · ${fmtDate(r.onDate)}`);
        const extra = [];
        if (r.details.batch) extra.push(`batch ${r.details.batch}`);
        if (r.details.expiry) extra.push(`expires ${fmtDate(r.details.expiry)}`);
        if (r.details.note) extra.push(r.details.note);
        const meta = make('p', 'stock-rec-meta', [extra.join(' · '), `by ${who(r.createdByEmail) || 'someone'}, ${fmtWhen(r.createdAt)}`].filter(Boolean).join(' · '));
        li.append(line, meta);
        if (r.removedAt) li.appendChild(make('p', 'stock-rec-meta', `Taken back by ${who(r.removedByEmail) || 'someone'}, ${fmtWhen(r.removedAt)}. Not counted.`));
        if (S().canRemove(r)) {
          const b = button('link-btn stock-rec-btn', r.removedAt ? 'Undo' : 'Take back');
          b.dataset.action = r.removedAt ? 'undo' : 'remove';
          b.addEventListener('click', async () => {
            b.disabled = true;
            try {
              if (r.removedAt) {
                await S().undoRemove(r.id);
                toast(`${what} put back.`);
              } else {
                await S().removeRecord(r.id);
                toast(`${what} taken back. Tap Undo beside it to put it back.`);
              }
              redrawProduct();
              // Undo is drawn where Take back was: the second tap of a double
              // tap must not put it straight back (v230 review R2-4).
              if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
            } catch (e) {
              toast((e && e.message) || 'Could not change that record.');
              b.disabled = false;
            }
          });
          li.appendChild(b);
        }
        ul.appendChild(li);
      }
      card.appendChild(ul);
      if (canRecord) card.appendChild(make('p', 'stock-hint', 'A mistake? Take it back, or record a new count.'));
    }

    const close = button('btn btn-secondary full stock-close', 'Close', 'stock-product-close');
    close.addEventListener('click', closeProduct);
    card.appendChild(close);
  }

  function usedText(u, unit) {
    const parsed = S().parseAmount(u.amountText);
    return parsed ? S().fmtQty(parsed.qty, parsed.unit || 'each') : q(u.qty, unit);
  }

  function redrawProduct() {
    const panel = document.getElementById('stock-product-panel');
    if (!panel || !openKey) return;
    const p = S().snapshot().byKey.get(openKey);
    if (!p) { closeProduct(); return; }
    const card = panel.querySelector('.stock-card');
    const scroll = card.scrollTop;
    fillProduct(card, p);
    card.scrollTop = scroll;
  }

  // ---------- A sheet over it ----------
  function sheet(id, title) {
    const old = document.getElementById(id);
    if (old) old.remove();
    const panel = make('section', 'modal stock-panel');
    panel.id = id;
    const card = make('div', 'business-card stock-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    const h = make('h2', 'stock-title', title);
    h.id = `${id}-title`;
    h.tabIndex = -1;
    card.setAttribute('aria-labelledby', h.id);
    card.appendChild(h);
    panel.appendChild(card);
    return { panel, card, h };
  }
  function field(card, labelText, input, hint) {
    // A label for one box; a group (an amount and its unit, the pack
    // buttons) is a plain block with its name on it.
    const one = input.tagName === 'INPUT' || input.tagName === 'SELECT';
    const wrap = make(one ? 'label' : 'div', 'business-field stock-field');
    if (!one) wrap.setAttribute('role', 'group');
    wrap.appendChild(make('span', 'business-label', labelText));
    wrap.appendChild(input);
    if (hint) wrap.appendChild(make('span', 'stock-field-hint', hint));
    card.appendChild(wrap);
    return wrap;
  }
  function input(id, type, value, attrs) {
    const i = make('input');
    i.id = id;
    i.type = type || 'text';
    if (value != null) i.value = String(value);
    for (const [k, v] of Object.entries(attrs || {})) i.setAttribute(k, v);
    return i;
  }
  function unitSelect(id, chosen, only) {
    const s = make('select', 'stock-select');
    s.id = id;
    for (const u of S().STOCK_UNITS) {
      if (only && !S().sameDim(u.unit, only)) continue;
      const o = make('option', '', u.label);
      o.value = u.unit;
      s.appendChild(o);
    }
    s.value = chosen;
    return s;
  }
  function errorLine(card, id) {
    const e = make('p', 'two-step-error hidden stock-error');
    e.id = id;
    e.setAttribute('role', 'alert');
    card.appendChild(e);
    return (text) => { e.textContent = text || ''; e.classList.toggle('hidden', !text); };
  }
  // Cancel asks first when something was typed (as working hours does).
  function actions(card, panel, idBase, saveText, onSave, changed) {
    const row = make('div', 'row gap stock-sheet-actions');
    const cancel = button('btn btn-secondary flex1', 'Cancel', `${idBase}-cancel`);
    const save = button('btn btn-primary flex1', saveText, `${idBase}-save`);
    let asking = false;
    cancel.addEventListener('click', async () => {
      if (asking) return;
      if (changed() && window.Common && window.Common.askConfirm) {
        asking = true;
        let leave = false;
        try {
          leave = await window.Common.askConfirm('What you typed will be lost.',
            { title: 'Leave without saving?', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true });
        } finally { asking = false; }
        if (!leave) return;
      }
      panel.remove();
    });
    let busy = false;
    save.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      save.disabled = true;
      try {
        if (await onSave() !== false) panel.remove();
      } finally {
        busy = false;
        save.disabled = false;
      }
    });
    row.append(cancel, save);
    card.appendChild(row);
  }

  // ---------- Record a delivery or a count ----------
  function openRecord(key, kind) {
    const p = S().snapshot().byKey.get(key);
    if (!p || !S().canRecord()) return null;
    const delivery = kind === 'delivery';
    const { panel, card, h } = sheet('stock-record-panel', `${delivery ? 'Delivery' : 'Stock count'}: ${p.name}`);
    card.appendChild(make('p', 'business-hint', delivery
      ? 'What came in. It is added to what is on hand.'
      : 'What is on the shelf now. Scope starts again from this count: jobs finished before now are already in it.'));
    const amount = input('stock-record-amount', 'text', '', { inputmode: 'decimal', autocomplete: 'off', placeholder: delivery ? 'e.g. 5' : 'e.g. 2.5' });
    const unit = unitSelect('stock-record-unit', p.unit, p.unit);
    const amountRow = make('div', 'stock-amount-row');
    amountRow.append(amount, unit);
    field(card, delivery ? 'How much came in' : 'How much is there', amountRow);
    if (delivery && p.settings.packSize) {
      const chips = make('div', 'stock-pack-chips');
      chips.id = 'stock-record-packs';
      for (const n of [1, 2, 4, 6]) {
        const c = button('stock-pack-chip', `${n} ${n === 1 ? 'pack' : 'packs'}`);
        c.addEventListener('click', () => {
          amount.value = String(Number((n * p.settings.packSize).toFixed(3)));
          unit.value = p.unit;
        });
        chips.appendChild(c);
      }
      field(card, `Packs of ${q(p.settings.packSize, p.unit)}`, chips);
    }
    const today = S().isoDay(Date.now());
    const date = input('stock-record-date', 'date', today, { max: today });
    field(card, delivery ? 'Date it came' : 'Date counted', date);
    let batch = null;
    let expiry = null;
    if (delivery) {
      batch = input('stock-record-batch', 'text', '', { maxlength: '60', autocomplete: 'off', placeholder: 'from the label (optional)' });
      field(card, 'Batch number', batch);
      expiry = input('stock-record-expiry', 'date', '');
      field(card, 'Expiry date (optional)', expiry);
    }
    const note = input('stock-record-note', 'text', '', { maxlength: '300', autocomplete: 'off', placeholder: 'optional' });
    field(card, 'Note', note);
    const say = errorLine(card, 'stock-record-error');
    actions(card, panel, 'stock-record', 'Save', async () => {
      say('');
      try {
        await S().addRecord({
          kind, key, amount: amount.value, unit: unit.value, onDate: date.value,
          batch: batch ? batch.value : '', expiry: expiry ? expiry.value : '', note: note.value,
        });
      } catch (e) {
        say((e && e.message) || 'Could not save it.');
        return false;
      }
      toast(delivery ? `Delivery saved: ${p.name} is now ${S().onHandText(key)}.` : `Count saved: ${p.name} is ${S().onHandText(key)}.`);
      render();
      redrawProduct();
      return true;
    }, () => !!(amount.value.trim() || note.value.trim() || (batch && batch.value.trim())));
    document.body.appendChild(panel);
    if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(panel);
    h.focus();
    return panel;
  }

  // ---------- Track a product, or change its settings ----------
  const OTHER = '__other__';
  async function openTrack(key) {
    if (!S().canRecord()) return null;
    const editing = key ? S().snapshot().byKey.get(key) : null;
    if (key && !editing) return null;
    const { panel, card, h } = sheet('stock-track-panel', editing ? `Settings: ${editing.name}` : 'Track stock for a product');
    if (!editing) {
      card.appendChild(make('p', 'business-hint', 'Scope works out what is left from your deliveries, your counts and the amounts on your treatment reports.'));
    }
    const st = editing ? editing.settings : {};
    let pick = null;
    let other = null;
    let otherWrap = null;
    if (!editing) {
      pick = make('select', 'stock-select');
      pick.id = 'stock-track-product';
      pick.appendChild(Object.assign(make('option', '', 'Choose a product…'), { value: '' }));
      for (const c of await S().productChoices()) {
        const o = make('option', '', c.active ? `${c.name} (${c.active})` : c.name);
        o.value = c.name;
        pick.appendChild(o);
      }
      pick.appendChild(Object.assign(make('option', '', 'Other product (type it in)'), { value: OTHER }));
      field(card, 'Product', pick);
      other = input('stock-track-other', 'text', '', { maxlength: '120', autocomplete: 'off', placeholder: 'as it is on the label' });
      otherWrap = field(card, 'Product name', other);
      otherWrap.classList.add('hidden');
    }
    const unit = unitSelect('stock-track-unit', editing ? editing.unit : 'L',
      editing && editing.records.some((r) => !r.removedAt) ? editing.unit : null);
    field(card, 'Measured in', unit);
    const suffix = () => (unit.value === 'each' ? '' : ` (${unit.value})`);
    let start = null;
    let startWrap = null;
    if (!editing) {
      start = input('stock-track-start', 'text', '', { inputmode: 'decimal', autocomplete: 'off', placeholder: 'e.g. 4.5' });
      startWrap = field(card, 'How much you have now', start, 'Count it now, or leave it blank and record a count later.');
    }
    const low = input('stock-track-low', 'text', st.lowLevel != null ? st.lowLevel : '', { inputmode: 'decimal', autocomplete: 'off', placeholder: 'e.g. 1' });
    const lowWrap = field(card, 'Low-stock level', low, 'At or below this, it shows under Running low.');
    const pack = input('stock-track-pack', 'text', st.packSize != null ? st.packSize : '', { inputmode: 'decimal', autocomplete: 'off', placeholder: 'e.g. 5 (optional)' });
    const packWrap = field(card, 'Pack size', pack);
    const supplier = input('stock-track-supplier', 'text', st.supplier || '', { maxlength: '120', autocomplete: 'off', placeholder: 'optional' });
    field(card, 'Supplier', supplier);
    const sds = input('stock-track-sds', 'url', st.sdsUrl || '', { autocomplete: 'off', placeholder: 'https://… (optional)', inputmode: 'url' });
    field(card, 'Safety data sheet (web link)', sds);
    const label = input('stock-track-label', 'url', st.labelUrl || '', { autocomplete: 'off', placeholder: 'https://… (optional)', inputmode: 'url' });
    field(card, 'Label (web link)', label);
    const apvmaNote = make('p', 'stock-hint');
    apvmaNote.id = 'stock-track-apvma';
    card.appendChild(apvmaNote);
    card.appendChild(make('p', 'stock-hint', 'Links only: copy them from the supplier’s or maker’s website. They open from the web, so they need signal.'));
    // The words beside each amount follow the unit chosen.
    const relabel = () => {
      const s = suffix();
      for (const [wrap, text] of [[lowWrap, 'Low-stock level'], [packWrap, 'Pack size'], [startWrap, 'How much you have now']]) {
        if (wrap) wrap.querySelector('.business-label').textContent = `${text}${s}`;
      }
    };
    const productName = () => (editing ? editing.name : (pick.value === OTHER ? other.value.trim() : pick.value));
    const showApvma = () => {
      const c = (window.PEST_PRODUCTS || []).find((x) => S().keyFor(x.name) === S().keyFor(productName()));
      const num = (editing && editing.settings.apvma) || (c && c.apvma) || '';
      const url = S().apvmaLabelUrl(num);
      apvmaNote.textContent = '';
      if (url) {
        apvmaNote.append(document.createTextNode(`APVMA number ${num}: `), link('stock-inline-link', 'its label on the APVMA register', url));
      }
    };
    unit.addEventListener('change', relabel);
    if (pick) {
      pick.addEventListener('change', () => {
        otherWrap.classList.toggle('hidden', pick.value !== OTHER);
        if (pick.value && pick.value !== OTHER) unit.value = S().suggestedUnit(pick.value);
        relabel();
        showApvma();
        if (pick.value === OTHER) other.focus();
      });
    }
    relabel();
    showApvma();
    if (editing) {
      const stop = button('link-btn stock-stop-btn', 'Stop tracking this product', 'stock-track-stop');
      stop.addEventListener('click', async () => {
        const ok = window.Common && window.Common.askConfirm
          ? await window.Common.askConfirm(`${editing.name} comes off the stock list. Its deliveries and counts are kept: track it again to pick up where it was.`,
            { title: 'Stop tracking?', okLabel: 'Stop tracking', cancelLabel: 'Keep it' })
          : true;
        if (!ok) return;
        try {
          await S().stopTracking(editing.key);
          panel.remove();
          closeProduct();
          render();
          toast(`${editing.name} is no longer tracked.`);
        } catch (e) { toast((e && e.message) || 'Could not change it.'); }
      });
      card.appendChild(stop);
    }
    const say = errorLine(card, 'stock-track-error');
    const startedAs = () => [unit.value, low.value, pack.value, supplier.value, sds.value, label.value, pick ? pick.value : '', other ? other.value : '', start ? start.value : ''].join('|');
    const first = startedAs();
    actions(card, panel, 'stock-track', editing ? 'Save' : 'Start tracking', async () => {
      say('');
      const values = { lowLevel: low.value, packSize: pack.value, supplier: supplier.value, sdsUrl: sds.value, labelUrl: label.value };
      try {
        if (editing) {
          await S().updateProduct(editing.key, { unit: unit.value, ...values });
        } else {
          const name = productName();
          if (!name) throw new Error(pick.value === OTHER ? 'Type the product name.' : 'Choose a product.');
          await S().track({ name, unit: unit.value, startCount: start.value, ...values });
        }
      } catch (e) {
        say((e && e.message) || 'Could not save it.');
        return false;
      }
      toast(editing ? `${editing.name}: settings saved.` : `${productName()} is now tracked.`);
      render();
      redrawProduct();
      return true;
    }, () => startedAs() !== first);
    document.body.appendChild(panel);
    if (window.Dialog && window.Dialog.armOpenGuard) window.Dialog.armOpenGuard(panel);
    h.focus();
    return panel;
  }

  // ---------- On a report's product (report.js) ----------
  // A small line under the product: its safety data sheet when one is
  // saved (else its label), and what is on hand for the office. Null when there is nothing
  // to say. Fills in again once the stock has been worked out.
  function productNote(productName) {
    if (!S() || !productName) return null;
    const box = make('p', 'product-stock-note');
    const fill = () => {
      box.textContent = '';
      const key = S().keyFor(productName);
      const p = S().snapshot().byKey.get(key);
      if (!p) { box.hidden = true; return; }
      if (p.settings.sdsUrl) box.appendChild(link('product-stock-link', 'Safety data sheet', p.settings.sdsUrl));
      // No safety data sheet saved: the label, so a technician on site has
      // one of the two (v230 review R2-5).
      else if (S().labelFor(key)) box.appendChild(link('product-stock-link', 'Label', S().labelFor(key)));
      if (S().canRecord()) {
        const span = make('span', `product-stock-onhand${p.low ? ' product-stock-low' : ''}`, `${q(p.onHand, p.unit)}${p.unit === 'each' ? '' : ''} on hand${p.low ? ' (low)' : ''}`);
        box.appendChild(span);
      }
      box.hidden = !box.childNodes.length;
    };
    fill();
    S().ready().then(fill).catch(() => {});
    return box;
  }

  // ---------- The count of products running low ----------
  function drawBadge() {
    const badge = document.getElementById('stock-more-badge');
    if (!badge || !S()) return;
    const n = S().canRecord() ? S().lowCount() : 0;
    badge.textContent = n ? String(n) : '';
    badge.classList.toggle('hidden', !n);
    badge.setAttribute('aria-label', n ? `${plural(n, 'product')} running low` : '');
  }

  document.addEventListener('scope-stock', () => {
    drawBadge();
    if (shown()) render();
    redrawProduct();
  });
  const openBtn = document.getElementById('open-chem-stock-btn');
  if (openBtn) openBtn.addEventListener('click', () => open());
  const backBtn = document.getElementById('stock-back-btn');
  if (backBtn) backBtn.addEventListener('click', () => { if (window.showJobListView) window.showJobListView(); });

  window.StockUI = { open, render, openProduct, closeProduct, openRecord, openTrack, productNote, drawBadge };
})();
