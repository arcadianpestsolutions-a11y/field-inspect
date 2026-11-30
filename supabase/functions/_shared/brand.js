// A business's brand colour, and the two colours that follow from it (v196).
//
// One colour per business, chosen in Settings and kept on its organisations
// row (brand_colour, migration 051). Everything a client sees takes it: the
// report PDFs, the invoice, the client page, the emails. Three things are
// derived here, and only here, so a report and the email it is attached to
// cannot disagree about what "the brand colour" means:
//
//   colour  the colour itself, normalised to #rrggbb, or '' for none
//   ink     black or white, whichever reads on a block of that colour
//   text    the colour darkened until it reads as TEXT on white (a pale
//           yellow brand is still a brand, but not for headings)
//
// Shared between the Edge Functions (Deno), the browser (brand.js wraps it
// as window.Brand) and the test suite, so this is a plain ES module with no
// imports: the same arrangement as _shared/business.js.

export const DEFAULT_COLOUR = '#0a6b37';

export function normalise(value) {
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

// WCAG relative luminance, 0 (black) to 1 (white).
export function luminance(hex) {
  const lin = channels(hex).map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function contrast(a, b) {
  const la = luminance(a); const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// Black or white text on a block of the colour: whichever contrasts more.
export function inkOn(hex) {
  return contrast(hex, '#ffffff') >= contrast(hex, '#14201a') ? '#ffffff' : '#14201a';
}

// The colour as text on a white page: darkened, a step at a time, until it
// reaches 4.5:1 (the WCAG level for body text). A dark brand is unchanged.
export function textOnWhite(hex) {
  let rgb = channels(hex);
  for (let i = 0; i < 20 && contrast(toHex(rgb), '#ffffff') < 4.5; i++) rgb = rgb.map((c) => c * 0.88);
  return toHex(rgb);
}

// The brand as a whole, from a row's colour (or anything that normalises).
export function brandFrom(value) {
  const colour = normalise(value) || DEFAULT_COLOUR;
  return { colour, ink: inkOn(colour), text: textOnWhite(colour), chosen: !!normalise(value) };
}

// CSS custom properties for an element's style attribute.
export function cssVars(value) {
  const b = brandFrom(value);
  return `--brand:${b.colour};--brand-ink:${b.ink};--brand-text:${b.text};`;
}
