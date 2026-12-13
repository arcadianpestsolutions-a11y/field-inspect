// Team: each person's name, mobile and licence number, set in the app (v204).
//
// WHY THIS EXISTS. Since v200 Scope texts a technician when a job is given to
// them, to the mobile on their team record (user_roles.phone). Nothing in the
// app could set that number, or a teammate's name or licence number: the only
// way was by hand in the database. Tal: "make all fixes".
//
// WHO CAN CHANGE WHAT. Anyone, their own details; the business owner (admin),
// anyone's on the team. The server holds that line (migration 056,
// public.team_member_save); this screen only decides what to offer, and it
// changes nothing else about a person: never their role or their email.
// A subcontractor never sees this screen: their details are their own
// ("My details", subcontractor.js), not the business's.
//
// PERMISSIONS (v216). Tal: "put it on a permissions base so you should be
// able to allow or disallow. start as allowed as default". The owner sees a
// switch on each technician's card for every permission in permissions.js
// (for now one: "Can invoice jobs nobody is assigned to", on by default).
// Not on the owner's own card, and not shown to a technician at all. A tap
// asks the server (migration 062, public.team_member_set_permission), which
// holds the line: only the owner, only for a technician of the same
// business. The phone it is about picks it up when it next syncs.
//
// EXPOSES   window.TeamUI = { open, check, isMobile, refreshMenu, setPermission,
//           _demoReset, _useClient }
// DEPENDS   Common (toast), Sync (current user, isAdmin), Org (refresh, for
//           the names everywhere else), Subcontractor (isSub), Permissions
//           (the list, v216). The demo and the test page have no cloud: they
//           use a made-up team in memory (or the suite's stand-in client).
(() => {
  'use strict';

  if (window.TeamUI) return;

  const { toast } = window.Common;
  const MAX_NAME = 80;
  const MAX_LICENCE = 40;
  const MAX_PHONE = 20;

  const isSub = () => !!(window.Subcontractor && window.Subcontractor.isSub && window.Subcontractor.isSub());
  // The suite's stand-in for the cloud (v216): with it, this screen talks to
  // it exactly as it would to Supabase, so the requests can be checked.
  let testClient = null;
  const client = () => testClient || window.supabaseClient;
  const offline = () => !testClient && !!(window.IS_DEMO || window.IS_TEST || !window.supabaseClient);
  const P = () => window.TeamPermissions || null;

  // The made-up team the demo and the suite use: the same two people the demo
  // roster has everywhere else.
  let demoTeam = null;
  function demoRows() {
    if (!demoTeam) {
      demoTeam = [
        { userId: 'demo-sam', email: 'sam@samplepest.example', role: 'admin', displayName: 'Sam Rivera', phone: '0400 000 000', licenceNumber: 'DEMO-0001' },
        // v218 (B40): Alex's licence is the one on the sample reports he
        // signed (demo.js DEMO_PEOPLE). Still no mobile, so the job alert
        // line and the welcome card's mobiles step can be seen.
        { userId: 'demo-alex', email: 'alex@samplepest.example', role: 'technician', displayName: 'Alex Chen', phone: '', licenceNumber: 'DEMO-0004', permissions: {} },
      ];
      // v226 (OWN-9): details changed on this screen in the demo are kept
      // until "Reset demo" (org.js setDemoTeamMember).
      const kept = window.Org && window.Org.demoTeamKept ? window.Org.demoTeamKept() : {};
      for (const r of demoTeam) {
        const k = kept[r.email];
        if (k && typeof k === 'object') Object.assign(r, { displayName: k.displayName || r.displayName, phone: k.phone || '', licenceNumber: k.licenceNumber || '' });
      }
    }
    return demoTeam;
  }

  function myId() {
    if (offline()) return 'demo-sam';
    return (window.Sync && window.Sync.currentUserId && window.Sync.currentUserId()) || '';
  }
  function amAdmin() {
    if (isSub()) return false;
    if (offline()) return true;
    return !!(window.Sync && window.Sync.isAdmin && window.Sync.isAdmin());
  }
  const canEdit = (row) => !!row && (row.userId === myId() || amAdmin());

  // The same checks the server makes (migration 056), so a mistake is said
  // before the round trip. The server's word is still the one that counts.
  function check({ displayName, phone, licenceNumber }) {
    const name = String(displayName || '').trim();
    const lic = String(licenceNumber || '').trim();
    const ph = String(phone || '').trim();
    if (name.length > MAX_NAME) return `A name can be at most ${MAX_NAME} characters.`;
    if (lic.length > MAX_LICENCE) return `A licence number can be at most ${MAX_LICENCE} characters.`;
    if (ph) {
      if (!/^\+?[0-9 ()-]+$/.test(ph)) return 'A phone number can only have digits, spaces, brackets, dashes and a + at the front.';
      const digits = ph.replace(/\D/g, '').length;
      if (digits < 8 || digits > 15) return `That phone number has ${digits} digits; a phone number has 8 to 15.`;
    }
    return '';
  }

  // Can a text be sent to it? The same rule the server uses to send one
  // (_shared/reminder-sms.js normaliseAuMobile): an Australian mobile, 04
  // and eight more digits once the 0, 61 or +61 is taken off.
  function isMobile(phone) {
    let digits = String(phone || '').trim().replace(/[\s()\-.]/g, '');
    const hadPlus = digits.startsWith('+');
    digits = digits.replace(/\D/g, '');
    if (!hadPlus && digits.startsWith('0011')) digits = digits.slice(4);
    let national = digits;
    if (digits.startsWith('61')) national = digits.slice(2);
    else if (digits.startsWith('0')) national = digits.slice(1);
    return /^4\d{8}$/.test(national);
  }

  const cleanPerms = (p) => (P() ? P().clean(p) : {});

  async function load() {
    if (offline()) return demoRows().map((r) => ({ ...r, permissions: cleanPerms(r.permissions) }));
    const ask = (cols) => client().from('user_roles').select(cols).order('email');
    // v216: with each person's permissions. A server without migration 062
    // has no such column: the team is read without it (the defaults).
    let { data, error } = await ask('user_id, email, role, display_name, phone, licence_number, permissions');
    if (error && P() && P().columnMissing(error)) {
      ({ data, error } = await ask('user_id, email, role, display_name, phone, licence_number'));
    }
    if (error) throw error;
    return (data || []).map((r) => ({
      userId: r.user_id, email: r.email || '', role: r.role || '',
      displayName: r.display_name || '', phone: r.phone || '', licenceNumber: r.licence_number || '',
      permissions: cleanPerms(r.permissions),
    }));
  }

  // May the owner switch this person's permissions? A technician of the
  // business, never the owner's own card (the server's rule, migration 062).
  // Not at all without the list (v216 review: a page with an older cached
  // permissions.js missing drew the heading with no switch under it).
  const permissionsFor = (row) => !!row && !!P() && typeof P().list === 'function' && P().list().length > 0 && amAdmin() && row.role === 'technician' && row.userId !== myId();

  // Switches one permission for one technician (v216). Resolves their
  // permissions as now kept; throws an Error with words to show.
  async function setPermission(row, key, allowed) {
    const Pm = P();
    if (!Pm || !Pm.known(key)) throw new Error('Scope does not know that permission.');
    if (typeof allowed !== 'boolean') throw new Error('A permission is either on or off.');
    // The screen offers it to the owner only; the server holds the line.
    if (!amAdmin()) throw new Error('Only the business owner can change what someone can do.');
    if (offline()) {
      const target = demoRows().find((r) => r.userId === (row && row.userId));
      if (!target) throw new Error('That person is not on your team.');
      if (target.role !== 'technician' || target.userId === myId()) throw new Error('Only a technician\'s permissions can be changed. The owner can do everything.');
      target.permissions = Object.assign(cleanPerms(target.permissions), { [key]: allowed });
      return cleanPerms(target.permissions);
    }
    let res;
    try {
      res = await client().rpc('team_member_set_permission', { p_user: row.userId, p_key: key, p_allowed: allowed });
    } catch (e) {
      throw new Error('Not changed: Scope could not reach the server. Try again when you have signal.');
    }
    const { data, error } = res || {};
    if (error) {
      // A database without migration 062 has no such function yet.
      // v217 review (R217 P4): a server with 062 but not 063 does not know
      // takeUnassigned yet (22023, "Scope does not know that permission.").
      const unknownKey = error.code === '22023' && /does not know that permission/i.test(String(error.message || ''));
      if (Pm.functionMissing(error) || unknownKey) throw new Error('Permissions cannot be changed yet: the server needs one more update. Nothing was changed.');
      if (/fetch|network/i.test(String(error.message || ''))) throw new Error('Not changed: Scope could not reach the server. Try again when you have signal.');
      throw new Error(error.message || 'Not changed. Try again.');
    }
    return cleanPerms(data);
  }

  async function save(row, changes) {
    const said = check(changes);
    if (said) throw new Error(said);
    const clean = {
      displayName: String(changes.displayName || '').trim(),
      phone: String(changes.phone || '').trim(),
      licenceNumber: String(changes.licenceNumber || '').trim(),
    };
    if (offline()) {
      const target = demoRows().find((r) => r.userId === row.userId);
      if (!target) throw new Error('That person is not on your team.');
      if (!canEdit(target)) throw new Error('Only the business owner can change someone else\'s details.');
      Object.assign(target, clean);
      // v226 (OWN-9): the new name reaches the diary, the jobs and new
      // reports, and is kept on this device (the demo has no server).
      if (window.Org && window.Org.setDemoTeamMember) window.Org.setDemoTeamMember(target.email, clean);
      return { ...target };
    }
    const { data, error } = await client().rpc('team_member_save', {
      p_user: row.userId, p_display_name: clean.displayName, p_phone: clean.phone, p_licence: clean.licenceNumber,
    });
    if (error) {
      // A database without migration 056 has no such function yet.
      if (/team_member_save|function .* does not exist|PGRST202/i.test(`${error.message} ${error.code}`)) {
        throw new Error('Team details cannot be saved yet: the server needs one more update. Nothing was changed.');
      }
      throw new Error(error.message || 'Not saved. Try again.');
    }
    return { ...row, ...clean, saved: !!data };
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

  const shownName = (row) => row.displayName || row.email || 'Unnamed';

  // True when it is all right to throw away what is typed in `scope` (one
  // person's form, or the whole panel): nothing was changed, or the person
  // said so. Starts on Keep editing.
  let askingToLeave = false;
  async function mayLeave(scope) {
    const forms = scope && scope.classList && scope.classList.contains('team-form')
      ? [scope] : Array.from((scope || document).querySelectorAll('.team-form'));
    if (!forms.some((f) => typeof f.__unsaved === 'function' && f.__unsaved())) return true;
    if (askingToLeave) return false;
    const ask = window.Common && window.Common.askConfirm;
    if (!ask) return true;
    askingToLeave = true;
    try {
      return !!(await ask('What you typed in the team details has not been saved.',
        { title: 'Leave without saving?', okLabel: 'Leave without saving', cancelLabel: 'Keep editing', danger: true }));
    } finally {
      askingToLeave = false;
    }
  }

  // The owner's switches for one technician (v216): one row per permission
  // in permissions.js. A tap is saved at once; if the server says no, the
  // switch goes back and the toast says why.
  function permissionsBlock(row, index) {
    const Pm = P();
    const block = el('div', { class: 'team-perms', id: `team-perms-${index}` });
    block.appendChild(el('h3', { class: 'team-perms-head', text: 'Permissions' }));
    for (const perm of Pm ? Pm.list() : []) {
      const id = `team-perm-${index}-${perm.key}`;
      const box = el('input', { type: 'checkbox', id, role: 'switch', 'data-perm': perm.key, 'aria-describedby': `${id}-help` });
      box.checked = Pm.resolve(row.permissions, perm.key);
      const label = el('label', { class: 'team-perm-row', for: id }, [
        box,
        el('span', { class: 'team-perm-words' }, [
          el('strong', { class: 'team-perm-label', text: perm.label }),
          el('span', { class: 'team-perm-help', id: `${id}-help`, text: perm.help }),
        ]),
      ]);
      block.appendChild(label);
      let saving = false;
      box.addEventListener('change', async () => {
        if (saving) return;
        const want = box.checked;
        saving = true;
        box.disabled = true;
        try {
          const kept = await setPermission(row, perm.key, want);
          row.permissions = kept;
          box.checked = Pm.resolve(kept, perm.key);
          toast(`${shownName(row)} ${box.checked ? perm.saidOn : perm.saidOff}`);
        } catch (e) {
          box.checked = !want;
          toast(e.message || 'Not changed. Try again.');
        } finally {
          saving = false;
          box.disabled = false;
        }
      });
    }
    block.appendChild(el('p', { class: 'team-perm-note', text: 'Changes reach their phone next time it syncs.' }));
    return block;
  }

  function personCard(row, index, redraw) {
    const card = el('li', { class: 'card team-person', 'data-user': row.userId });
    const me = row.userId === myId();
    card.appendChild(el('div', { class: 'team-person-head' }, [
      el('strong', { class: 'team-person-name', text: shownName(row) + (me ? ' (you)' : '') }),
      el('span', { class: 'team-person-role', text: row.role === 'admin' ? 'Owner' : 'Technician' }),
    ]));
    if (row.displayName && row.email) card.appendChild(el('div', { class: 'team-person-email', text: row.email }));
    const mobileLine = !row.phone
      ? 'No mobile: job alerts go by email only.'
      : (isMobile(row.phone) ? `Mobile ${row.phone}` : `Phone ${row.phone} (not a mobile, so no texts)`);
    card.appendChild(el('div', { class: `team-person-line${row.phone && isMobile(row.phone) ? '' : ' team-person-warn'}`, text: mobileLine }));
    card.appendChild(el('div', { class: 'team-person-line', text: row.licenceNumber ? `Licence ${row.licenceNumber}` : 'No licence number' }));
    if (permissionsFor(row)) card.appendChild(permissionsBlock(row, index));

    if (!canEdit(row)) return card;
    const edit = el('button', { type: 'button', class: 'btn btn-secondary team-edit', id: `team-edit-${index}`, text: me ? 'Edit my details' : 'Edit' });
    card.appendChild(edit);
    edit.addEventListener('click', () => {
      edit.remove();
      const form = el('div', { class: 'team-form' });
      const field = (label, id, value, attrs) => {
        const input = el('input', Object.assign({ id, type: 'text', autocomplete: 'off' }, attrs || {}));
        input.value = value || '';
        form.appendChild(el('div', { class: 'business-field' }, [
          el('label', { for: id, class: 'business-label', text: label }),
          input,
        ]));
        return input;
      };
      const nameIn = field('Name', `team-name-${index}`, row.displayName, { maxlength: String(MAX_NAME) });
      const phoneIn = field('Mobile', `team-phone-${index}`, row.phone, { maxlength: String(MAX_PHONE), inputmode: 'tel', placeholder: '04xx xxx xxx' });
      const hint = el('p', { class: 'team-hint', id: `team-hint-${index}` });
      form.appendChild(hint);
      const licIn = field('Licence number', `team-licence-${index}`, row.licenceNumber, { maxlength: String(MAX_LICENCE) });
      const sayHint = () => {
        const v = phoneIn.value.trim();
        hint.textContent = !v ? 'Without a mobile, job alerts go by email only.'
          : (check({ phone: v }) || (isMobile(v) ? 'Scope texts this number when a job is given to them.'
            : 'That looks like a landline. It is kept, but texts need a mobile (04…).'));
      };
      phoneIn.addEventListener('input', sayHint);
      sayHint();
      const saveBtn = el('button', { type: 'button', class: 'btn btn-primary', id: `team-save-${index}`, text: 'Save' });
      const cancelBtn = el('button', { type: 'button', class: 'btn btn-secondary', id: `team-cancel-row-${index}`, text: 'Back to the list' });
      form.appendChild(el('div', { class: 'team-form-actions' }, [saveBtn, cancelBtn]));
      card.appendChild(form);
      // What the form opened with, so leaving it (Back to the list, Close,
      // Esc, the phone's Back) asks before typed details are thrown away
      // (v211 review, E8: they went without a word).
      const typedNow = () => JSON.stringify([nameIn.value, phoneIn.value, licIn.value]);
      const openedAs = typedNow();
      form.__unsaved = () => form.isConnected && typedNow() !== openedAs;
      nameIn.focus();
      cancelBtn.addEventListener('click', async () => {
        if (!(await mayLeave(form))) return;
        redraw();
      });
      let saving = false;
      saveBtn.addEventListener('click', async () => {
        if (saving) return; // one save per tap, however fast the taps
        saving = true;
        saveBtn.disabled = true;
        try {
          const saved = await save(row, { displayName: nameIn.value, phone: phoneIn.value, licenceNumber: licIn.value });
          toast(me ? 'Your details are saved.' : `Saved ${shownName(saved)}'s details.`);
          // v218 (B31): the welcome card's mobiles step looks again.
          try { document.dispatchEvent(new CustomEvent('scope-team-changed')); } catch (e) { /* nothing listening */ }
          if (window.Org && window.Org.refresh && !offline()) window.Org.refresh().catch(() => {});
          redraw();
        } catch (e) {
          toast(e.message || 'Not saved. Try again.');
          saving = false;
          saveBtn.disabled = false;
        }
      });
    });
    return card;
  }

  async function open() {
    if (isSub()) {
      // Their details are their own, kept with their subcontractor record.
      if (window.Subcontractor && window.Subcontractor.openMyDetails) window.Subcontractor.openMyDetails();
      return;
    }
    const old = document.getElementById('team-panel');
    if (old) old.remove();
    const list = el('ul', { class: 'team-list', id: 'team-list' });
    const close = el('button', { type: 'button', class: 'btn btn-secondary full', id: 'team-close', text: 'Close' });
    const card = el('div', { class: 'business-card team-card' }, [
      el('h2', { text: 'Team' }),
      el('p', { class: 'business-hint team-intro', text: amAdmin()
        ? 'Each person\'s mobile is where Scope texts them when you give them a job. Names and licence numbers go on their reports.'
        : 'Your mobile is where Scope texts you when you are given a job. Your name and licence number go on your reports.' }),
      list,
      close,
    ]);
    const panel = el('section', { id: 'team-panel', class: 'modal' }, [card]);
    document.body.appendChild(panel);
    close.addEventListener('click', async () => {
      if (!(await mayLeave(panel))) return;
      panel.remove();
    });

    const redraw = async () => {
      if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
      list.innerHTML = '';
      list.appendChild(el('li', { class: 'empty-hint', text: 'Loading…' }));
      let rows;
      try {
        rows = await load();
      } catch (e) {
        list.innerHTML = '';
        list.appendChild(el('li', { class: 'empty-hint', text: 'Could not load the team. Check the connection and open it again.' }));
        return;
      }
      list.innerHTML = '';
      // You first, then by name.
      rows.sort((a, b) => (b.userId === myId()) - (a.userId === myId()) || shownName(a).localeCompare(shownName(b)));
      if (!rows.length) list.appendChild(el('li', { class: 'empty-hint', text: 'Nobody on the team yet.' }));
      rows.forEach((row, i) => list.appendChild(personCard(row, i, redraw)));
      // v226 (OWN-2): the list is drawn where the form was, so the second
      // click of a double-click on Save landed on a permission row (the
      // whole row is its switch's label) and turned it off unseen.
      if (window.Dialog && window.Dialog.armTapGuard) window.Dialog.armTapGuard();
    };
    await redraw();
  }

  // The More item: for the business's own people, never a subcontractor.
  function refreshMenu() {
    const btn = document.getElementById('open-team-btn');
    if (btn) btn.classList.toggle('hidden', isSub());
  }

  function wire() {
    const btn = document.getElementById('open-team-btn');
    if (btn) {
      btn.addEventListener('click', () => {
        const sheet = document.getElementById('more-sheet');
        if (sheet) sheet.classList.add('hidden');
        open();
      });
    }
    refreshMenu();
    document.addEventListener('scope-org', refreshMenu);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();

  // v218 (30-user test, B31): has every technician got a mobile a job alert
  // can be texted to? The welcome card's "Add your team's mobiles" step
  // ticks itself off on this, not on Team being opened. A team that could
  // not be read (no signal) is not done; nor is one with a landline only.
  async function mobilesDone() {
    if (isSub()) return false;
    let rows;
    try { rows = await load(); } catch (e) { return false; }
    const techs = (rows || []).filter((r) => r && r.role === 'technician');
    return techs.every((r) => isMobile(r.phone));
  }

  window.TeamUI = {
    open, check, isMobile, refreshMenu, setPermission, mobilesDone,
    _demoReset: () => { demoTeam = null; if (window.Org && window.Org.clearDemoTeam) window.Org.clearDemoTeam(); },
    // The suite only: a stand-in client (null puts the made-up team back).
    _useClient: (c) => { testClient = c || null; },
  };
})();
