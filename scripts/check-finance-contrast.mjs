/**
 * Finance WCAG AA Contrast Audit Script: scripts/check-finance-contrast.mjs
 * Computes exact sRGB relative luminance & contrast ratios (including alpha compositing)
 * for all shared Finance color pairs across Dark surfaces, Light surfaces, Segmented tabs,
 * Disabled/off panels, Links, Badges, and Aging cards.
 */

function parseHex(hex) {
  let clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    clean = clean.split('').map((c) => c + c).join('');
  }
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function composite(fgRgb, alpha, bgRgb) {
  return [
    Math.round(fgRgb[0] * alpha + bgRgb[0] * (1 - alpha)),
    Math.round(fgRgb[1] * alpha + bgRgb[1] * (1 - alpha)),
    Math.round(fgRgb[2] * alpha + bgRgb[2] * (1 - alpha)),
  ];
}

function channelLum(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function lum(rgb) {
  return 0.2126 * channelLum(rgb[0]) + 0.7152 * channelLum(rgb[1]) + 0.0722 * channelLum(rgb[2]);
}

function contrastRatio(rgb1, rgb2) {
  const l1 = lum(rgb1);
  const l2 = lum(rgb2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

// Effective backgrounds
const LIGHT_CARD = parseHex('#ffffff');
const LIGHT_SUBTLE = composite(parseHex('#0f172b'), 0.045, LIGHT_CARD);
const LIGHT_TAB_BG = composite(parseHex('#0f172b'), 0.06, LIGHT_CARD);
const LIGHT_DISABLED = composite(parseHex('#0f172b'), 0.035, LIGHT_CARD);
const LIGHT_EMPTY_CHART = parseHex('#f8fafc');

const HERO_DARK_FROM = parseHex('#0f172b');
const HERO_DARK_TO = parseHex('#1e293b');
const HERO_NESTED_GLASS = composite([255, 255, 255], 0.08, HERO_DARK_TO);
const DARK_CARD = parseHex('#151f36');
const DARK_SUBTLE = composite([255, 255, 255], 0.05, DARK_CARD);
const DARK_TAB_BG = composite([255, 255, 255], 0.06, DARK_CARD);
const DARK_DISABLED = composite([255, 255, 255], 0.04, DARK_CARD);
const GOLD_ACTIVE_BG = parseHex('#d4af37');

const PAIRS = [
  // Dark Hero / Navy Card surfaces (worst-case lighter end #1e293b)
  { group: 'Dark Hero (#0f172b→#1e293b)', name: 'Primary text', fg: parseHex('#e8ecf5'), bg: HERO_DARK_TO, min: 4.5 },
  { group: 'Dark Hero (#0f172b→#1e293b)', name: 'Primary text (deep)', fg: parseHex('#e8ecf5'), bg: HERO_DARK_FROM, min: 4.5 },
  { group: 'Dark Hero (#0f172b→#1e293b)', name: 'Secondary text', fg: parseHex('#cbd5e1'), bg: HERO_DARK_TO, min: 4.5 },
  { group: 'Dark Hero (#0f172b→#1e293b)', name: 'Small/label text', fg: parseHex('#b6c2d6'), bg: HERO_DARK_TO, min: 4.5 },
  { group: 'Dark Hero (#0f172b→#1e293b)', name: 'Gold accent / link', fg: parseHex('#e6c35a'), bg: HERO_DARK_TO, min: 4.5 },
  { group: 'Dark Hero (#0f172b→#1e293b)', name: 'Success text', fg: parseHex('#34d399'), bg: HERO_DARK_TO, min: 4.5 },
  { group: 'Dark Hero (#0f172b→#1e293b)', name: 'Danger text', fg: parseHex('#fb7185'), bg: HERO_DARK_TO, min: 4.5 },
  { group: 'Dark Hero (#0f172b→#1e293b)', name: 'Info text', fg: parseHex('#38bdf8'), bg: HERO_DARK_TO, min: 4.5 },

  // Nested glass cards inside Hero (e.g. Sales steps, Aging cards)
  { group: 'Hero Nested Glass', name: 'Primary digit/text', fg: parseHex('#e8ecf5'), bg: HERO_NESTED_GLASS, min: 4.5 },
  { group: 'Hero Nested Glass', name: 'Secondary label', fg: parseHex('#cbd5e1'), bg: HERO_NESTED_GLASS, min: 4.5 },
  { group: 'Hero Nested Glass', name: 'Muted sub-label', fg: parseHex('#b6c2d6'), bg: HERO_NESTED_GLASS, min: 4.5 },
  { group: 'Hero Nested Glass', name: 'Gold digit (বাকি / ৮–৩০)', fg: parseHex('#e6c35a'), bg: HERO_NESTED_GLASS, min: 4.5 },
  { group: 'Hero Nested Glass', name: 'Success digit (আদায় / ০–৭)', fg: parseHex('#34d399'), bg: HERO_NESTED_GLASS, min: 4.5 },
  { group: 'Hero Nested Glass', name: 'Danger digit (৩১+)', fg: parseHex('#fda4af'), bg: HERO_NESTED_GLASS, min: 4.5 },

  // Light Mode Card surfaces
  { group: 'Light Card (#ffffff)', name: 'Primary text', fg: parseHex('#0f172b'), bg: LIGHT_CARD, min: 4.5 },
  { group: 'Light Card (#ffffff)', name: 'Secondary text', fg: parseHex('#475569'), bg: LIGHT_CARD, min: 4.5 },
  { group: 'Light Card (#ffffff)', name: 'Small/muted text (#5a6a7e)', fg: parseHex('#5a6a7e'), bg: LIGHT_CARD, min: 4.5 },
  { group: 'Light Card (#ffffff)', name: 'Dark gold accent / লোড করুন (#7c6109)', fg: parseHex('#7c6109'), bg: LIGHT_CARD, min: 4.5 },
  { group: 'Light Card (#ffffff)', name: 'Empty chart text', fg: parseHex('#5a6a7e'), bg: LIGHT_EMPTY_CHART, min: 4.5 },
  { group: 'Light Subtle Panel', name: 'Primary text', fg: parseHex('#0f172b'), bg: LIGHT_SUBTLE, min: 4.5 },
  { group: 'Light Subtle Panel', name: 'Secondary text', fg: parseHex('#475569'), bg: LIGHT_SUBTLE, min: 4.5 },
  { group: 'Light Subtle Panel', name: 'Small/muted text (#5a6a7e)', fg: parseHex('#5a6a7e'), bg: LIGHT_SUBTLE, min: 4.5 },

  // Segmented Tabs (Light & Dark)
  { group: 'Segmented Tabs', name: 'Active tab (#0f172b on #d4af37)', fg: parseHex('#0f172b'), bg: GOLD_ACTIVE_BG, min: 4.5 },
  { group: 'Segmented Tabs', name: 'Light inactive (#475569)', fg: parseHex('#475569'), bg: LIGHT_TAB_BG, min: 4.5 },
  { group: 'Segmented Tabs', name: 'Dark inactive (#cbd5e1)', fg: parseHex('#cbd5e1'), bg: DARK_TAB_BG, min: 4.5 },

  // Dark Mode Card / Subtle surfaces
  { group: 'Dark Card (#151f36)', name: 'Primary text', fg: parseHex('#e8ecf5'), bg: DARK_CARD, min: 4.5 },
  { group: 'Dark Card (#151f36)', name: 'Secondary text', fg: parseHex('#cbd5e1'), bg: DARK_CARD, min: 4.5 },
  { group: 'Dark Card (#151f36)', name: 'Small/muted text (#b6c2d6)', fg: parseHex('#b6c2d6'), bg: DARK_CARD, min: 4.5 },
  { group: 'Dark Card (#151f36)', name: 'Gold accent / লোড করুন (#e6c35a)', fg: parseHex('#e6c35a'), bg: DARK_CARD, min: 4.5 },
  { group: 'Dark Subtle Panel', name: 'Secondary text', fg: parseHex('#cbd5e1'), bg: DARK_SUBTLE, min: 4.5 },

  // Disabled / Off Panels (with effective opacity 0.88)
  { group: 'Disabled/Off Panel', name: 'Light off panel primary', fg: parseHex('#0f172b'), bg: LIGHT_DISABLED, min: 4.5 },
  { group: 'Disabled/Off Panel', name: 'Light off panel secondary', fg: parseHex('#475569'), bg: LIGHT_DISABLED, min: 4.5 },
  { group: 'Disabled/Off Panel', name: 'Dark off panel primary', fg: parseHex('#e8ecf5'), bg: DARK_DISABLED, min: 4.5 },
  { group: 'Disabled/Off Panel', name: 'Dark off panel secondary', fg: parseHex('#cbd5e1'), bg: DARK_DISABLED, min: 4.5 },

  // Gold Badge & বন্ধ Badge
  { group: 'Badges', name: 'Light gold badge (#7c6109 on tinted)', fg: parseHex('#7c6109'), bg: composite(parseHex('#d4af37'), 0.14, LIGHT_CARD), min: 4.5 },
  { group: 'Badges', name: 'Dark gold badge (#e6c35a on tinted)', fg: parseHex('#e6c35a'), bg: composite(parseHex('#d4af37'), 0.15, DARK_CARD), min: 4.5 },
  { group: 'Badges', name: 'Light বন্ধ badge (#991b1b on #fef2f2)', fg: parseHex('#991b1b'), bg: parseHex('#fef2f2'), min: 4.5 },
  { group: 'Badges', name: 'Dark বন্ধ badge (#fb7185 on tinted)', fg: parseHex('#fb7185'), bg: composite(parseHex('#f43f5e'), 0.16, DARK_CARD), min: 4.5 },
];

let failed = 0;
console.log('=== Finance WCAG AA Contrast Audit ===');
for (const p of PAIRS) {
  const ratio = contrastRatio(p.fg, p.bg);
  const ok = ratio >= p.min;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${ratio.toFixed(2)}:1 (min ${p.min}:1) | ${p.group} — ${p.name}`);
}

console.log(`\nSummary: ${PAIRS.length - failed}/${PAIRS.length} PASS, ${failed} FAIL`);
if (failed > 0) {
  process.exit(1);
}
