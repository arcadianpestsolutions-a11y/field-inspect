// ---------------------------------------------------------------------------
// motion.js - the small movements that make Scope feel like it answers a tap
// (v199, Tal 1 Dec 2026). Six of them, each with the numbers Tal gave:
//
//   01 Button press   sinks to 95%, then springs back        (styles.css)
//   02 Pull to refresh the finger moves 100%, the list 35%   pullToRefresh()
//   03 Rolling number  digits roll into place, 100 ms apart  rollNumber()
//   04 Drag to reorder lifts to 105%, the others slide away  reorderable()
//   05 Card expand     ease-out (fast, then slow), 350 ms    expand()
//   06 Success tick    circle first, then the tick, 470 ms   successTick()
//
// EXPOSES   window.Motion = { reduced, rollNumber, rollAll, expand, collapse,
//           successTick, pullToRefresh, reorderable, PULL_RATIO, EXPAND_MS,
//           ROLL_STAGGER_MS, TICK_MS, EASE_OUT }
// DEPENDS   nothing. Every function is safe to call on an old page or with an
//           element missing: it does nothing rather than throw.
//
// A phone set to reduce motion gets none of it: numbers simply change,
// cards simply open, no tick. Pull to refresh and drag to reorder still work,
// because the thing moving is under the finger, which is the point of them.
// ---------------------------------------------------------------------------
(() => {
  'use strict';

  const PULL_RATIO = 0.35;
  const PULL_TRIGGER = 64;      // px the LIST has moved (so ~183 px of finger)
  const ROLL_STAGGER_MS = 100;
  const ROLL_MS = 600;
  const EXPAND_MS = 350;
  const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const TICK_MS = 470;          // circle 270 ms, then the tick 200 ms

  function reduced() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
  }

  // ---------- 03 Rolling number ----------
  // Each digit is a column of 0-9 that slides to its digit; the next digit
  // starts 100 ms after the one before it, left to right. Everything that is
  // not a digit ($ , . % and words) is shown as it is. Screen readers get the
  // real text, once, from aria-label.
  function rollNumber(el, text) {
    if (!el) return;
    const value = String(text == null ? el.textContent : text);
    if (reduced() || !/\d/.test(value) || typeof el.animate !== 'function') { el.textContent = value; return; }
    el.textContent = '';
    el.setAttribute('aria-label', value);
    el.classList.add('roll');
    let n = 0;
    for (const ch of value) {
      if (!/\d/.test(ch)) {
        const s = document.createElement('span');
        s.className = 'roll-char';
        s.setAttribute('aria-hidden', 'true');
        s.textContent = ch;
        el.appendChild(s);
        continue;
      }
      const col = document.createElement('span');
      col.className = 'roll-digit';
      col.setAttribute('aria-hidden', 'true');
      const strip = document.createElement('span');
      strip.className = 'roll-strip';
      for (let d = 0; d <= 9; d++) {
        const s = document.createElement('span');
        s.textContent = String(d);
        strip.appendChild(s);
      }
      col.appendChild(strip);
      el.appendChild(col);
      const to = `translateY(-${Number(ch) * 10}%)`;
      strip.style.transform = to;
      strip.animate([{ transform: 'translateY(0%)' }, { transform: to }],
        { duration: ROLL_MS, delay: n * ROLL_STAGGER_MS, easing: EASE_OUT, fill: 'backwards' });
      n += 1;
    }
    // Once every digit has landed, the plain number goes back, so copying it
    // or reading the page afterwards finds "$3,564.00", not ten digit columns.
    const token = {};
    el.__roll = token;
    setTimeout(() => {
      if (el.__roll !== token) return;
      el.textContent = value;
      el.classList.remove('roll');
      el.removeAttribute('aria-label');
    }, (n - 1) * ROLL_STAGGER_MS + ROLL_MS + 60);
  }
  // Every element matching selector inside root, each from its own text.
  function rollAll(root, selector) {
    if (!root) return;
    root.querySelectorAll(selector || '[data-roll]').forEach((el) => rollNumber(el, el.textContent));
  }

  // ---------- 05 Card expand ----------
  // Height from nothing to its own, ease-out over 350 ms: most of the
  // movement in the first part, settling at the end. The element must already
  // be visible (shown) when this is called.
  function expand(el) {
    if (!el || reduced() || typeof el.animate !== 'function') return null;
    const h = el.scrollHeight;
    if (!h) return null;
    const prev = el.style.overflow;
    el.style.overflow = 'hidden';
    const a = el.animate([{ height: '0px', opacity: 0 }, { height: `${h}px`, opacity: 1 }], { duration: EXPAND_MS, easing: EASE_OUT });
    const done = () => { el.style.overflow = prev; };
    a.onfinish = done;
    a.oncancel = done;
    return a;
  }
  // The other way, then `after` (which hides it for real).
  function collapse(el, after) {
    const finish = () => { if (typeof after === 'function') after(); };
    if (!el || reduced() || typeof el.animate !== 'function' || !el.scrollHeight) { finish(); return null; }
    const prev = el.style.overflow;
    el.style.overflow = 'hidden';
    const a = el.animate([{ height: `${el.scrollHeight}px`, opacity: 1 }, { height: '0px', opacity: 0 }], { duration: EXPAND_MS, easing: EASE_OUT });
    a.onfinish = () => { el.style.overflow = prev; finish(); };
    a.oncancel = () => { el.style.overflow = prev; finish(); };
    return a;
  }

  // ---------- 06 Success tick ----------
  // A circle draws, then the tick inside it: 470 ms in all. Over the screen,
  // briefly, then gone. The words go wherever the caller already says them
  // (a toast), so this is decoration and never the only message.
  function successTick() {
    if (reduced()) return null;
    const old = document.getElementById('success-tick');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.id = 'success-tick';
    wrap.className = 'success-tick';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.innerHTML = '<svg viewBox="0 0 52 52" width="88" height="88">'
      + '<circle class="success-tick-circle" cx="26" cy="26" r="23" fill="none"/>'
      + '<path class="success-tick-check" fill="none" d="M15 27 l7 7 l15 -16"/></svg>';
    document.body.appendChild(wrap);
    setTimeout(() => wrap.classList.add('success-tick-out'), TICK_MS + 450);
    setTimeout(() => wrap.remove(), TICK_MS + 750);
    return wrap;
  }

  // ---------- 02 Pull to refresh ----------
  // On a scroller already at its top, a downward drag moves the list 35% of
  // the way the finger moves (so it feels held back), with a line above it
  // saying what letting go will do. Let go past the line: onRefresh() runs,
  // the line says so, and the list goes back when it finishes.
  function pullToRefresh(scroller, onRefresh) {
    if (!scroller || scroller.__pull) return;
    scroller.__pull = true;
    const bar = document.createElement('div');
    bar.className = 'pull-refresh';
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-live', 'polite');
    scroller.insertBefore(bar, scroller.firstChild);
    let startY = null;
    let pulled = 0;
    let busy = false;
    const say = (text) => { bar.textContent = text; };
    // The line above the list grows by the pulled distance, which moves the
    // list down by exactly that much.
    const move = (px) => {
      pulled = px;
      bar.style.height = `${px}px`;
      bar.classList.toggle('pull-ready', px >= PULL_TRIGGER);
    };
    const settle = () => {
      bar.classList.add('pull-settle');
      move(0);
      setTimeout(() => bar.classList.remove('pull-settle'), 260);
    };
    scroller.addEventListener('touchstart', (e) => {
      if (busy || scroller.scrollTop > 0 || e.touches.length !== 1) { startY = null; return; }
      startY = e.touches[0].clientY;
    }, { passive: true });
    scroller.addEventListener('touchmove', (e) => {
      if (startY === null || busy) return;
      const dy = e.touches[0].clientY - startY;
      if (dy <= 0 || scroller.scrollTop > 0) { if (pulled) move(0); return; }
      // The finger's whole movement in, 35% of it out.
      const px = Math.min(dy * PULL_RATIO, PULL_TRIGGER * 1.6);
      move(px);
      say(px >= PULL_TRIGGER ? 'Let go to sync' : 'Pull down to sync');
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    const end = async () => {
      if (startY === null) return;
      startY = null;
      if (pulled < PULL_TRIGGER || busy) { settle(); return; }
      busy = true;
      move(PULL_TRIGGER * 0.6);
      say('Syncing…');
      try { await onRefresh(); say('Up to date'); } catch (e) { say('Could not sync. Try again when you have signal.'); }
      setTimeout(() => { busy = false; settle(); }, 500);
    };
    scroller.addEventListener('touchend', end);
    scroller.addEventListener('touchcancel', end);
  }

  // ---------- 04 Drag to reorder ----------
  // Press and hold the handle (or just drag it): the item lifts to 105% and
  // follows the finger, and the others slide out of its way. Let go and
  // onMove(from, to) is told the new order. Arrow keys on the handle do the
  // same one place at a time, so nobody needs to drag.
  function reorderable(container, { item, handle, onMove }) {
    if (!container || container.__reorder) return;
    container.__reorder = true;
    let drag = null;
    const items = () => Array.from(container.querySelectorAll(item));
    // The nearest ancestor that scrolls, so a tall item can be carried past
    // the edge of the screen: holding it near the top or bottom scrolls.
    const scrollerOf = (el) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const oy = getComputedStyle(p).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
      }
      return document.scrollingElement || document.documentElement;
    };
    const EDGE = 70;
    function place() {
      if (!drag) return;
      const dy = drag.lastY - drag.startY + (drag.scroller.scrollTop - drag.startScroll);
      const r = drag.rects[drag.from];
      drag.el.style.transform = `translateY(${dy}px) scale(1.05)`;
      const centre = r.top + r.height / 2 + dy;
      let to = drag.from;
      drag.rects.forEach((rc, i) => {
        if (i < drag.from && centre < rc.top + rc.height / 2) to = Math.min(to, i);
        if (i > drag.from && centre > rc.top + rc.height / 2) to = Math.max(to, i);
      });
      drag.to = to;
      const gap = r.height + (parseFloat(getComputedStyle(drag.el).marginBottom) || 10);
      drag.list.forEach((x, i) => {
        if (x === drag.el) return;
        let shift = 0;
        if (drag.from < to && i > drag.from && i <= to) shift = -gap;
        if (drag.from > to && i < drag.from && i >= to) shift = gap;
        x.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    }
    function autoScroll() {
      if (!drag) return;
      const s = drag.scroller;
      const box = s === document.scrollingElement || s === document.documentElement
        ? { top: 0, bottom: window.innerHeight } : s.getBoundingClientRect();
      let step = 0;
      if (drag.lastY > box.bottom - EDGE) step = Math.ceil((drag.lastY - (box.bottom - EDGE)) / 6);
      else if (drag.lastY < box.top + EDGE) step = -Math.ceil(((box.top + EDGE) - drag.lastY) / 6);
      if (step) { s.scrollTop += step; place(); }
      drag.raf = requestAnimationFrame(autoScroll);
    }
    container.addEventListener('pointerdown', (e) => {
      const h = e.target.closest(handle);
      if (!h || !container.contains(h)) return;
      const el = h.closest(item);
      const list = items();
      const from = list.indexOf(el);
      if (from < 0 || list.length < 2) return;
      e.preventDefault();
      const rects = list.map((x) => x.getBoundingClientRect());
      const scroller = scrollerOf(container);
      drag = { el, from, to: from, startY: e.clientY, lastY: e.clientY, list, rects, id: e.pointerId, scroller, startScroll: scroller.scrollTop, raf: 0 };
      try { h.setPointerCapture(e.pointerId); } catch (err) { /* follows the container instead */ }
      el.classList.add('reorder-lifted');
      list.forEach((x) => { if (x !== el) x.classList.add('reorder-shift'); });
      drag.raf = requestAnimationFrame(autoScroll);
    });
    container.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag.lastY = e.clientY;
      place();
    });
    const drop = (e) => {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      const { el, from, to, list } = drag;
      cancelAnimationFrame(drag.raf);
      drag = null;
      el.classList.remove('reorder-lifted');
      list.forEach((x) => { x.classList.remove('reorder-shift'); x.style.transform = ''; });
      if (to !== from && typeof onMove === 'function') onMove(from, to);
    };
    container.addEventListener('pointerup', drop);
    container.addEventListener('pointercancel', drop);
    container.addEventListener('keydown', (e) => {
      const h = e.target.closest && e.target.closest(handle);
      if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      const list = items();
      const from = list.indexOf(h.closest(item));
      const to = from + (e.key === 'ArrowUp' ? -1 : 1);
      if (from < 0 || to < 0 || to >= list.length) return;
      e.preventDefault();
      if (typeof onMove === 'function') onMove(from, to);
    });
  }

  window.Motion = {
    reduced, rollNumber, rollAll, expand, collapse, successTick, pullToRefresh, reorderable,
    PULL_RATIO, EXPAND_MS, ROLL_STAGGER_MS, TICK_MS, EASE_OUT,
  };
})();
