// ---------------------------------------------------------------------------
// partners-ui.js - pairing with a partner business (v197, stage 1 of the pool).
//
// PURPOSE   Tal: two separate businesses pool their jobs and technicians,
//           each keeping its own clients and branding, and "this is
//           something that has to be opted in for both businesses". This is
//           the opt-in: one owner makes a pairing code, gives it to the other
//           owner themselves, and the other owner types it in and accepts.
//           Either can end it. The screen under More > Partner business.
// EXPOSES   window.PartnersUI = { open, refreshMenu, normaliseCode,
//           formatCode, reasonText, eventText }
// DEPENDS   supabaseClient (partner_status, partner_invite_create,
//           partner_invite_cancel, partner_invite_preview, partner_accept,
//           partner_end: migration 052), Brand, Org, Common. Admin only; the
//           database enforces that, this only decides whether to offer it.
// TOUCHES   Nothing on the phone.
// TESTS     tests/run-tests.js - "Partners" group.
//
// PAIRING SHARES NOTHING YET. Sharing jobs and technicians is the next stage,
// and the screen says so, so nobody pairs expecting to see the other side's
// diary today.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const toast = (msg) => window.Common.toast(msg);

  // ---------- The code (the same rules as partner_clean_code) ----------
  // Twelve characters with no 0/O or 1/I/L, so it can be read out over the
  // phone. Spaces, dashes and lower case are forgiven.
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const CODE = new RegExp(`^[${ALPHABET}]{12}$`);
  function normaliseCode(text) {
    const c = String(text == null ? '' : text).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    return CODE.test(c) ? c : '';
  }
  function formatCode(text) {
    const c = normaliseCode(text);
    return c ? `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}` : '';
  }

  // Why a code was refused, as the server says it, in words.
  const REASONS = {
    'not-a-code': 'That is not a pairing code. A code is 12 letters and numbers, like ABCD-EFGH-JKMN.',
    'too-many-tries': 'Too many wrong codes in the last hour. Wait an hour, then try again.',
    'wrong-code': 'That code is not right. Check it with the other business and type it again.',
    'code-finished': 'That code has been used, cancelled, or is more than 7 days old. Ask the other business for a new one.',
    'own-code': 'That is your own code. Give it to the other business: they type it in on their phone.',
    'you-have-a-partner': 'You already have a partner business. End that partnership first.',
    'they-have-a-partner': 'That business already has a partner. They need to end that partnership before pairing with you.',
  };
  const reasonText = (reason) => REASONS[reason] || 'That did not work. Try again.';

  // One line of the history. e: { kind, at, note, byEmail, byBusiness, byUs }.
  function eventText(e) {
    const ev = e || {};
    const who = ev.byUs ? (ev.byEmail || 'Someone at your business') : (ev.byBusiness || 'Your partner');
    if (ev.kind === 'invite_made') return `${who} made a pairing code.`;
    if (ev.kind === 'invite_cancelled') return `${who} cancelled a pairing code.`;
    if (ev.kind === 'accepted') return `${ev.byUs ? who : (ev.byBusiness || 'Your partner')} accepted the code. The two businesses are paired.`;
    if (ev.kind === 'ended') return `${who} ended the partnership.${ev.note ? ` Their note: "${ev.note}"` : ''}`;
    if (ev.kind === 'code_wrong') return `A wrong code was typed in by ${who}.`;
    return '';
  }

  const fmtWhen = (iso) => {
    const d = new Date(iso || '');
    if (!Number.isFinite(d.getTime())) return '';
    return d.toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  };
  const fmtDay = (iso) => {
    const d = new Date(iso || '');
    return Number.isFinite(d.getTime()) ? d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  };

  // ---------- The demo: a made-up partner, kept in memory ----------
  // It answers the same calls the server does and forgets everything when the
  // page is closed. Any well-formed code pairs with the sample business.
  const DEMO_PARTNER = { id: 'demo-partner', name: 'Harbour Pest Co (sample)', brandColour: '#1d4ed8', phone: '0400 000 009', email: 'office@harbourpest.example' };
  let demo = null;
  function demoClient() {
    if (!demo) demo = { partnership: null, invite: null, code: '', history: [] };
    const ok = (data) => ({ data, error: null });
    const fail = (message) => ({ data: null, error: { message } });
    const note = (kind, extra) => demo.history.unshift(Object.assign({ kind, at: new Date().toISOString(), note: '', byEmail: 'you (demo)', byBusiness: 'Your business', byUs: true }, extra || {}));
    const check = (code) => {
      const clean = normaliseCode(code);
      if (!clean) return { ok: false, reason: 'not-a-code' };
      if (clean === demo.code && demo.invite) return { ok: false, reason: 'own-code' };
      if (demo.partnership) return { ok: false, reason: 'you-have-a-partner' };
      return { ok: true, business: { name: DEMO_PARTNER.name, brandColour: DEMO_PARTNER.brandColour } };
    };
    return {
      rpc: async (name, args) => {
        const a = args || {};
        if (name === 'partner_status') {
          return ok({ isAdmin: true, partnership: demo.partnership ? { ...demo.partnership } : null,
            invite: demo.invite ? { ...demo.invite } : null, history: demo.history.slice(0, 20) });
        }
        if (name === 'partner_invite_create') {
          if (demo.partnership) return fail('You already have a partner business. End that partnership before making a new code.');
          demo.code = Array.from({ length: 12 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');
          const now = Date.now();
          demo.invite = { createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 7 * 86400000).toISOString() };
          note('invite_made');
          return ok({ code: demo.code, expiresAt: demo.invite.expiresAt });
        }
        if (name === 'partner_invite_cancel') {
          const n = demo.invite ? 1 : 0;
          if (n) note('invite_cancelled');
          demo.invite = null;
          return ok({ cancelled: n });
        }
        if (name === 'partner_invite_preview') return ok(check(a.p_code));
        if (name === 'partner_accept') {
          const res = check(a.p_code);
          if (!res.ok) return ok(res);
          demo.partnership = { id: 'demo-pair', since: new Date().toISOString(), weInvited: false, partner: { ...DEMO_PARTNER } };
          demo.invite = null;
          note('accepted');
          return ok({ ok: true, partnershipId: 'demo-pair', business: res.business });
        }
        if (name === 'partner_end') {
          if (!demo.partnership) return fail('There is no partnership to end.');
          demo.partnership = null;
          note('ended', { note: String(a.p_note || '') });
          return ok({ ok: true, partnershipId: 'demo-pair' });
        }
        return fail('Not part of the demo.');
      },
    };
  }

  const client = () => (window.IS_DEMO ? demoClient() : (window.supabaseClient || null));
  const isAdmin = () => {
    if (window.Subcontractor && window.Subcontractor.isSub()) return false;
    if (window.IS_DEMO) return true;
    return !!(window.Sync && window.Sync.isAdmin && window.Sync.isAdmin());
  };

  // v258: pairing only records that two owners agreed; sharing jobs is not
  // built. Not offered in More until it does something.
  const OFFERED = false;

  function refreshMenu() {
    const more = document.getElementById('open-partners-btn');
    if (more) more.classList.toggle('hidden', !OFFERED || !isAdmin());
  }

  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    });
    (children || []).forEach((c) => { if (c) node.appendChild(c); });
    return node;
  }

  const offline = (e) => /fetch|network/i.test(String((e && e.message) || e));

  async function loadStatus() {
    const c = client();
    if (!c) throw new Error('You need to be online to pair with a partner business.');
    const { data, error } = await c.rpc('partner_status');
    if (error) throw error;
    return data || {};
  }

  async function open() {
    if (!isAdmin()) { toast('Only the business owner can pair with a partner business.'); return; }
    const sheet = document.getElementById('more-sheet');
    if (sheet) sheet.classList.add('hidden');
    let status;
    try {
      status = await loadStatus();
    } catch (e) {
      if (window.ErrorLog) window.ErrorLog.note(e, 'partners: open');
      toast(offline(e) ? 'Could not connect to Scope. Try again when you have signal.'
        : (/does not exist|could not find the function|schema cache/i.test(String(e.message || '')) ? 'Partner businesses are not switched on for this database yet.'
          : (e.message || 'Partner business could not be loaded.')));
      return;
    }
    draw(status, null);
  }

  // made: { code, expiresAt } straight after making a code, the only time the
  // code itself exists anywhere but on the other owner's phone.
  function draw(status, made) {
    const existing = document.getElementById('partners-panel');
    if (existing) existing.remove();
    const c = client();
    const ourName = (window.Org && window.Org.businessName()) || 'your business';
    const card = el('div', { class: 'business-card partners-card' });
    const panel = el('section', { id: 'partners-panel', class: 'modal' }, [card]);
    const message = el('p', { id: 'partners-message', class: 'business-hint partners-message', role: 'status' });
    const say = (text) => { message.textContent = text || ''; message.classList.toggle('hidden', !text); };
    say('');

    const redraw = async (newlyMade) => {
      try { draw(await loadStatus(), newlyMade || null); } catch (e) { toast(e.message || 'Could not refresh.'); }
    };
    const call = async (name, args, what) => {
      if (!c) { toast('You need to be online to do this.'); return null; }
      const { data, error } = await c.rpc(name, args || {});
      if (error) {
        if (window.ErrorLog) window.ErrorLog.note(error, `partners: ${what}`);
        say(offline(error) ? 'Could not connect to Scope. Try again when you have signal.' : (error.message || 'That did not save. Try again.'));
        return null;
      }
      return data || {};
    };

    card.appendChild(el('h2', { text: 'Partner business' }));
    if (window.IS_DEMO) {
      card.appendChild(el('p', { class: 'job-readonly-notice', text: 'Demo: the partner business is made up. Type any code, for example HRBR-2345-6789. Nothing is saved or sent.' }));
    }
    card.appendChild(el('p', {
      class: 'business-hint',
      text: 'Pair with one other business to share jobs and technicians. Each business keeps its own clients, its own branding and its own records. '
        + 'Nothing is shared until the owners of both businesses agree, and either of you can end it at any time.',
    }));
    card.appendChild(el('p', {
      class: 'business-hint partners-stage',
      id: 'partners-stage',
      text: 'What pairing does today: it records that both businesses agreed. Sharing jobs and technicians between you is not built yet, '
        + 'so pairing now changes nothing on either business\'s jobs, clients or diary.',
    }));
    card.appendChild(message);

    const pair = status.partnership;
    if (pair && pair.partner) {
      const p = pair.partner;
      const colour = window.Brand ? window.Brand.brandFrom(p.brandColour).colour : (p.brandColour || '#0a6b37');
      card.appendChild(el('h3', { class: 'business-subhead', text: 'Your partner' }));
      const contact = [p.phone, p.email].filter(Boolean).join(' · ');
      card.appendChild(el('div', { class: 'partner-card', id: 'partners-current' }, [
        el('span', { class: 'partner-swatch', style: `background:${colour}`, 'aria-hidden': 'true' }),
        el('div', { class: 'partner-card-text' }, [
          el('strong', { class: 'partner-name', text: p.name || 'Your partner' }),
          el('span', { class: 'partner-line', text: `Paired since ${fmtDay(pair.since)}. ${pair.weInvited ? 'You invited them.' : 'They invited you.'}` }),
          contact ? el('span', { class: 'partner-line', text: contact }) : null,
        ]),
      ]));
      const end = el('button', { type: 'button', id: 'partners-end', class: 'btn btn-secondary full', text: 'End the partnership' });
      end.addEventListener('click', async () => {
        if (!await window.Common.askConfirm(
          'Sharing stops for both businesses straight away. Each keeps its own jobs, clients and records. To pair again, one of you makes a new code.',
          { title: `End the partnership with ${p.name || 'your partner'}?`, okLabel: 'End the partnership', danger: true })) return;
        end.disabled = true;
        const res = await call('partner_end', { p_note: '' }, 'end');
        end.disabled = false;
        if (res) { toast('Partnership ended'); await redraw(); }
      });
      card.appendChild(end);
    } else {
      // ---- 1. Make a code ----
      card.appendChild(el('h3', { class: 'business-subhead', text: '1. Invite a business' }));
      if (made && made.code) {
        card.appendChild(el('p', { class: 'partner-code', id: 'partners-code', text: formatCode(made.code) }));
        card.appendChild(el('p', {
          class: 'business-hint',
          id: 'partners-code-hint',
          text: `Give this code to the owner of the other business yourself, by phone or in person. Scope does not send it. It works once, until ${fmtWhen(made.expiresAt)}. `
            + 'It is only shown now: if you lose it, make a new one.',
        }));
        const copy = el('button', { type: 'button', id: 'partners-copy', class: 'btn btn-secondary full', text: 'Copy the code' });
        copy.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(formatCode(made.code)); toast('Code copied'); } catch (e) { toast('Write the code down, or select it and copy it.'); }
        });
        card.appendChild(copy);
      } else if (status.invite) {
        card.appendChild(el('p', {
          class: 'business-hint',
          id: 'partners-code-hint',
          text: `You made a code on ${fmtWhen(status.invite.createdAt)}. It works until ${fmtWhen(status.invite.expiresAt)}. `
            + 'The code is only shown when it is made. If you no longer have it, make a new one and the old one stops working.',
        }));
      } else {
        card.appendChild(el('p', {
          class: 'business-hint',
          id: 'partners-code-hint',
          text: 'Make a code and give it to the owner of the other business. They type it in under More > Partner business on their own phone.',
        }));
      }
      const hasCode = !!((made && made.code) || status.invite);
      const make = el('button', { type: 'button', id: 'partners-make', class: 'btn btn-primary flex1', text: hasCode ? 'Make a new code' : 'Make a pairing code' });
      make.addEventListener('click', async () => {
        if (hasCode && !await window.Common.askConfirm('The code you made before stops working straight away.', { title: 'Make a new code?', okLabel: 'Make a new code' })) return;
        make.disabled = true;
        const res = await call('partner_invite_create', {}, 'make code');
        make.disabled = false;
        if (res && res.code) await redraw({ code: res.code, expiresAt: res.expiresAt });
      });
      const row = el('div', { class: 'row gap' }, [make]);
      if (hasCode) {
        const cancel = el('button', { type: 'button', id: 'partners-cancel', class: 'btn btn-outline flex1', text: 'Cancel the code' });
        cancel.addEventListener('click', async () => {
          const res = await call('partner_invite_cancel', {}, 'cancel code');
          if (res) { toast('Code cancelled. It no longer works.'); await redraw(); }
        });
        row.appendChild(cancel);
      }
      card.appendChild(row);

      // ---- 2. Use their code ----
      card.appendChild(el('h3', { class: 'business-subhead', text: '2. Have a code from them?' }));
      const input = el('input', {
        type: 'text', id: 'partners-code-input', placeholder: 'ABCD-EFGH-JKMN', autocomplete: 'off',
        autocapitalize: 'characters', spellcheck: 'false', maxlength: '20', 'aria-label': 'Pairing code from the other business',
      });
      card.appendChild(input);
      const checkBtn = el('button', { type: 'button', id: 'partners-check', class: 'btn btn-primary full', text: 'Check the code' });
      checkBtn.addEventListener('click', async () => {
        const code = normaliseCode(input.value);
        if (!code) { say(reasonText('not-a-code')); return; }
        checkBtn.disabled = true;
        try {
          const preview = await call('partner_invite_preview', { p_code: code }, 'preview');
          if (!preview) return;
          if (!preview.ok) { say(reasonText(preview.reason)); return; }
          const theirs = (preview.business && preview.business.name) || 'That business';
          say(`This code is from ${theirs}.`);
          if (!await window.Common.askConfirm(
            `${theirs} wants to pair with ${ourName}. Once sharing is built, the two businesses will share jobs and technicians. `
            + 'Your clients stay yours, and either of you can end it at any time.',
            { title: `Pair with ${theirs}?`, okLabel: 'Pair with them' })) return;
          const res = await call('partner_accept', { p_code: code }, 'accept');
          if (!res) return;
          if (!res.ok) { say(reasonText(res.reason)); return; }
          toast(`Paired with ${theirs}`);
          if (window.Motion) window.Motion.successTick();
          await redraw();
        } finally {
          checkBtn.disabled = false;
        }
      });
      card.appendChild(checkBtn);
    }

    // ---- What has happened ----
    const history = (status.history || []).map((e) => ({ e, text: eventText(e) })).filter((x) => x.text);
    if (history.length) {
      card.appendChild(el('h3', { class: 'business-subhead', text: 'What has happened' }));
      const list = el('ul', { class: 'partner-history', id: 'partners-history' });
      for (const { e, text } of history) list.appendChild(el('li', { text: `${fmtWhen(e.at)}: ${text}` }));
      card.appendChild(list);
    }

    const close = el('button', { type: 'button', id: 'partners-close', class: 'btn btn-secondary full', text: 'Close' });
    close.addEventListener('click', () => panel.remove());
    card.appendChild(close);
    document.body.appendChild(panel);
  }

  // The More item is in index.html; guarded for a stale cached page.
  const moreBtn = document.getElementById('open-partners-btn');
  if (moreBtn) {
    moreBtn.addEventListener('click', () => { open(); });
    if (window.IS_DEMO) refreshMenu();
  }

  window.PartnersUI = { open, refreshMenu, normaliseCode, formatCode, reasonText, eventText };
})();
