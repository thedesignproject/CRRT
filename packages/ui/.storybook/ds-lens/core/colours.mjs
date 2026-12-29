// Colour parsing and matching: any CSS colour to sRGB, "is this a token", and the closest token.

// CSS Color 4 -> sRGB 0-255. Browsers compute colours in the space they were written in (Tailwind 4:
// oklch; Next's CSS pipeline: lab), so the lens reads them all: rgb, oklab, oklch, lab, lch and
// color(srgb | srgb-linear | display-p3).
const mul = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const encode = (v) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
const decode = (v) => (Math.abs(v) <= 0.04045 ? v / 12.92 : Math.sign(v) * ((Math.abs(v) + 0.055) / 1.055) ** 2.4);
const XYZ65_TO_LRGB = [[3.2409699419045226, -1.537383177570094, -0.4986107602930034], [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559], [0.05563007969699366, -0.20397695888897652, 1.0569715142428786]];
const D50_TO_D65 = [[0.955473421488075, -0.02309845494876471, 0.06325924320057072], [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323], [0.012314014864481998, -0.020507649298898964, 1.330365926242124]];
const P3_TO_XYZ65 = [[0.4865709486482162, 0.26566769316909306, 0.1982172852343625], [0.2289745640697488, 0.6917385218365064, 0.079286914093745], [0, 0.04511338185890264, 1.043944368900976]];
const okToRgb = (L, a, b) => {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(encode);
};
const labToRgb = (L, a, b) => {
  const e = 216 / 24389, k = 24389 / 27, fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const xyz50 = [(fx ** 3 > e ? fx ** 3 : (116 * fx - 16) / k) * 0.3457 / 0.3585, L > k * e ? fy ** 3 : L / k, (fz ** 3 > e ? fz ** 3 : (116 * fz - 16) / k) * (1 - 0.3457 - 0.3585) / 0.3585];
  return mul(XYZ65_TO_LRGB, mul(D50_TO_D65, xyz50)).map(encode);
};
const N = '(-?[\\d.]+(?:e-?\\d+)?%?|none)';
const LAB_FN = new RegExp(`\\b(oklab|oklch|lab|lch)\\(\\s*${N}\\s+${N}\\s+${N}(?:deg)?(?:\\s*\\/\\s*${N})?\\s*\\)`, 'i');
const COLOR_FN = new RegExp(`\\bcolor\\(\\s*(srgb-linear|srgb|display-p3)\\s+${N}\\s+${N}\\s+${N}(?:\\s*\\/\\s*${N})?\\s*\\)`, 'i');
const num = (v, pct = 1) => (v === undefined || v === 'none' ? 0 : v.endsWith('%') ? (parseFloat(v) / 100) * pct : parseFloat(v));
const alpha = (v) => (v === undefined ? 1 : num(v));

export function parseRgb(value) {
  const v = String(value || '');
  const lab = LAB_FN.exec(v);
  if (lab) {
    const fn = lab[1].toLowerCase(), ok = fn.startsWith('ok');
    const L = num(lab[2], ok ? 1 : 100);
    let a = num(lab[3], ok ? 0.4 : fn === 'lch' ? 150 : 125), b = num(lab[4], ok ? 0.4 : 125);
    if (fn.endsWith('ch')) { const h = (parseFloat(lab[4]) || 0) * Math.PI / 180; [a, b] = [a * Math.cos(h), a * Math.sin(h)]; }
    const [r, g, bl] = ok ? okToRgb(L, a, b) : labToRgb(L, a, b);
    return { r, g, b: bl, a: alpha(lab[5]) };
  }
  const col = COLOR_FN.exec(v);
  if (col) {
    const c = [col[2], col[3], col[4]].map((x) => num(x));
    const lin = col[1] === 'srgb' ? c.map(decode) : col[1] === 'srgb-linear' ? c : mul(XYZ65_TO_LRGB, mul(P3_TO_XYZ65, c.map(decode)));
    const [r, g, b] = lin.map(encode);
    return { r, g, b, a: alpha(col[5]) };
  }
  const m = /rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)(?:[,\s/]+([\d.]+%?))?\s*\)/.exec(v);
  if (!m) return null;
  return { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]), a: alpha(m[4]) };
}

export function toHex(value) {
  const c = parseRgb(value);
  if (!c) return value;
  const hex = '#' + [c.r, c.g, c.b].map((n) => n.toString(16).padStart(2, '0')).join('');
  return c.a < 1 ? `${hex} at ${Math.round(c.a * 100)}%` : hex;
}

// A colour is on-token when its RGB is a token's, at any opacity: `bg-input/30`, `color-mix(var(--x) 30%,
// transparent)` and a translucent token are the token. Transparent is always fine. The tolerance absorbs
// rounding from oklab/oklch conversions.
// shortcut: a raw white or black at some opacity passes when a token is pure white or black; compare the
// declared value (var() in the stylesheet) if that lets real problems through.
export function onToken(value, tokenRgbs) {
  const c = parseRgb(value);
  if (!c) return value === 'transparent';
  if (c.a === 0) return true;
  return tokenRgbs.some((t) => Math.abs(t.r - c.r) <= 2 && Math.abs(t.g - c.g) <= 2 && Math.abs(t.b - c.b) <= 2);
}
// The colours in a computed background-image (gradient stops), or [] when it has none.
export const gradientColours = (image) => String(image || '').match(/\b(?:rgba?|oklab|oklch|lab|lch|color)\([^)]*\)|\btransparent\b/g) || [];

const PREFER = { Text: /text|fg|foreground|ink|content|copy/i, Background: /bg|background|surface|card|fill|canvas/i, Border: /border|line|divider|outline|stroke/i };
// Tokens that are never right for the property: a text colour isn't a background.
const AVOID = { Background: /foreground|(^|-)fg\b|text/i, Border: /foreground|(^|-)fg\b/i };

// Closest token by RGB distance, for "use --color-text instead" hints. A token named for
// the same property (a border token for a border) wins when its colour is reasonably close
// (within ~100 RGB units); otherwise the closest colour overall, so light grey text isn't
// pointed at a white "on-primary" text token.
export function nearestToken(value, tokens, property) {
  const c = parseRgb(value);
  if (!c) return null;
  const usable = [...tokens].filter(([, v]) => { const t = parseRgb(v); return t && t.a > 0; });
  // Data-visualisation tokens (chart-1, dataviz-*, series-*) colour charts, not UI.
  const fitting = usable.filter(([name]) => !/chart|data-?viz|series/i.test(name) && !(AVOID[property] && AVOID[property].test(name)));
  const all = fitting.length ? fitting : usable;
  const dist = ([, v]) => { const t = parseRgb(v); return (c.r - t.r) ** 2 + (c.g - t.g) ** 2 + (c.b - t.b) ** 2; };
  const best = (list) => list.reduce((b, x) => (!b || dist(x) < dist(b) ? x : b), null);
  const named = PREFER[property] ? best(all.filter(([name]) => PREFER[property].test(name))) : null;
  if (named && dist(named) <= 100 ** 2) return named[0];
  // A far-off "closest" colour (slate for a red) misleads more than no suggestion.
  const b = best(all);
  return b && dist(b) <= 120 ** 2 ? b[0] : null;
}
