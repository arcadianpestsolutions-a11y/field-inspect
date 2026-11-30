// The business's brand colour in the browser (v196): window.Brand.
//
// A classic script, because the app is one. The rules live in
// supabase/functions/_shared/brand.js (an ES module the Edge Functions and
// the test suite use); this is the same code in script form, and a test
// holds the two to the same answers. Change both or neither.
//
// EXPOSES: window.Brand = { DEFAULT_COLOUR, normalise, luminance, contrast,
//   inkOn, textOnWhite, brandFrom, cssVars }
(() => {
  'use strict';

  const DEFAULT_COLOUR = '#0a6b37';

  function normalise(value) {
    let s = String(value == null ? '' : value).trim().toLowerCase();
    if (!s) return '';
    if (s[0] !== '#') s = '#' + s;
    if (/^#[0-9a-f]{3}$/.test(s)) s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    return /^#[0-9a-f]{6}$/.test(s) ? s : '';
  }

  function channels(hex) {
    const h = normalise(hex) || DEFAULT_COLOUR;
    return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const toHex = (rgb) => '#' + rgb.map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');

  function luminance(hex) {
    const lin = channels(hex).map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  }

  function contrast(a, b) {
    const la = luminance(a); const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  function inkOn(hex) {
    return contrast(hex, '#ffffff') >= contrast(hex, '#14201a') ? '#ffffff' : '#14201a';
  }

  function textOnWhite(hex) {
    let rgb = channels(hex);
    for (let i = 0; i < 20 && contrast(toHex(rgb), '#ffffff') < 4.5; i++) rgb = rgb.map((c) => c * 0.88);
    return toHex(rgb);
  }

  function brandFrom(value) {
    const colour = normalise(value) || DEFAULT_COLOUR;
    return { colour, ink: inkOn(colour), text: textOnWhite(colour), chosen: !!normalise(value) };
  }

  function cssVars(value) {
    const b = brandFrom(value);
    return `--brand:${b.colour};--brand-ink:${b.ink};--brand-text:${b.text};`;
  }

  window.Brand = { DEFAULT_COLOUR, normalise, luminance, contrast, inkOn, textOnWhite, brandFrom, cssVars };
})();
