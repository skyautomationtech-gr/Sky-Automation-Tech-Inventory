/**
 * WCAG AA Contrast Checking Script: scripts/check-contrast.mjs
 * Computes luminance and contrast ratio for color token pairs in light and dark modes
 * (including composited glass surfaces, active/inactive chips, inputs & placeholders),
 * failing the build if any required pair falls below WCAG AA thresholds (4.5:1 for normal text, 3:1 for large text/ui controls).
 */

function parseHexToRgb(hex) {
  let clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    clean = clean.split('').map(c => c + c).join('');
  }
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function compositeRgbaOverHex(fgRgba, bgHex) {
  const m = fgRgba.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)/i);
  if (!m) return fgRgba;
  const fr = Number(m[1]);
  const fg = Number(m[2]);
  const fb = Number(m[3]);
  const alpha = m[4] !== undefined ? Number(m[4]) : 1;
  const [br, bg, bb] = parseHexToRgb(bgHex);
  const r = Math.round(fr * alpha + br * (1 - alpha));
  const g = Math.round(fg * alpha + bg * (1 - alpha));
  const b = Math.round(fb * alpha + bb * (1 - alpha));
  return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}

function getChannelLuminance(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function getLuminance(hex) {
  const [r, g, b] = parseHexToRgb(hex);
  const lr = getChannelLuminance(r);
  const lg = getChannelLuminance(g);
  const lb = getChannelLuminance(b);
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function getContrastRatio(hex1, hex2) {
  const lum1 = getLuminance(hex1);
  const lum2 = getLuminance(hex2);
  const brightest = Math.max(lum1, lum2);
  const darkest = Math.min(lum1, lum2);
  return (brightest + 0.05) / (darkest + 0.05);
}

const LIGHT_GLASS_BG = compositeRgbaOverHex('rgba(255, 255, 255, 0.88)', '#f1f5f9');
const DARK_GLASS_BG = compositeRgbaOverHex('rgba(255, 255, 255, 0.05)', '#0f172b');

const LIGHT_PAIRS = [
  { name: 'Primary Text on Card BG', text: '#0f172b', bg: '#ffffff', min: 4.5 },
  { name: 'Secondary Text on Card BG', text: '#475569', bg: '#ffffff', min: 4.5 },
  { name: 'Muted Text on Card BG', text: '#475569', bg: '#ffffff', min: 4.5 },
  { name: 'Placeholder on Input BG', text: '#64748b', bg: '#ffffff', min: 4.5 },
  { name: 'Primary Text on Light Glass', text: '#0f172b', bg: LIGHT_GLASS_BG, min: 4.5 },
  { name: 'Secondary Text on Light Glass', text: '#475569', bg: LIGHT_GLASS_BG, min: 4.5 },
  { name: 'Small Label (#64748b) on Light Glass', text: '#64748b', bg: LIGHT_GLASS_BG, min: 4.5 },
  { name: 'Success Text on Success BG', text: '#065f46', bg: '#ecfdf5', min: 4.5 },
  { name: 'Warning Text on Warning BG', text: '#92400e', bg: '#fffbeb', min: 4.5 },
  { name: 'Danger Text on Danger BG', text: '#991b1b', bg: '#fef2f2', min: 4.5 },
  { name: 'Info Text on Info BG', text: '#1e40af', bg: '#eff6ff', min: 4.5 },
  { name: 'Gold Accent on Card BG', text: '#a68019', bg: '#ffffff', min: 3.0 },
  { name: 'Active Chip: All Items (Gold)', text: '#0f172b', bg: '#d4af37', min: 4.5 },
  { name: 'Active Chip: In Stock (Teal 700)', text: '#ffffff', bg: '#0f766e', min: 4.5 },
  { name: 'Active Chip: Low Stock (Amber 700)', text: '#ffffff', bg: '#b45309', min: 4.5 },
  { name: 'Active Chip: Out of Stock (Rose 600)', text: '#ffffff', bg: '#e11d48', min: 4.5 },
  { name: 'Tracking Completed Badge (Emerald 700)', text: '#ffffff', bg: '#047857', min: 4.5 },
];

const DARK_PAIRS = [
  { name: 'Primary Text on Dark Card', text: '#e8ecf5', bg: '#151f36', min: 4.5 },
  { name: 'Secondary Text on Dark Card', text: '#cbd5e1', bg: '#151f36', min: 4.5 },
  { name: 'Muted Text on Dark Card', text: '#b6c2d6', bg: '#151f36', min: 4.5 },
  { name: 'Primary Text on Navy Glass', text: '#e8ecf5', bg: DARK_GLASS_BG, min: 4.5 },
  { name: 'Secondary Text on Navy Glass', text: '#cbd5e1', bg: DARK_GLASS_BG, min: 4.5 },
  { name: 'Small Label (#b6c2d6) on Navy Glass', text: '#b6c2d6', bg: DARK_GLASS_BG, min: 4.5 },
  { name: 'Input Text on Dark Input', text: '#e8ecf5', bg: '#111a2e', min: 4.5 },
  { name: 'Placeholder on Dark Input', text: '#94a3b8', bg: '#111a2e', min: 4.5 },
  { name: 'Success Text on Dark Success BG', text: '#34d399', bg: DARK_GLASS_BG, min: 4.5 },
  { name: 'Warning Text on Dark Warning BG', text: '#fbbf24', bg: DARK_GLASS_BG, min: 4.5 },
  { name: 'Danger Text on Dark Danger BG', text: '#fb7185', bg: DARK_GLASS_BG, min: 4.5 },
  { name: 'Info Text on Dark Info BG', text: '#38bdf8', bg: DARK_GLASS_BG, min: 4.5 },
  { name: 'Gold Accent on Navy Glass', text: '#d4af37', bg: DARK_GLASS_BG, min: 3.0 },
  { name: 'Active Chip: All Items (Gold)', text: '#0f172b', bg: '#d4af37', min: 4.5 },
  { name: 'Active Chip: In Stock (Teal 700)', text: '#ffffff', bg: '#0f766e', min: 4.5 },
  { name: 'Active Chip: Low Stock (Amber 700)', text: '#ffffff', bg: '#b45309', min: 4.5 },
  { name: 'Active Chip: Out of Stock (Rose 600)', text: '#ffffff', bg: '#e11d48', min: 4.5 },
];

function runContrastAudit() {
  console.log(`[check-contrast] Starting WCAG AA contrast ratio audit (Light Glass=${LIGHT_GLASS_BG}, Dark Glass=${DARK_GLASS_BG})...`);
  let failures = 0;

  const auditGroup = (pairs, modeName) => {
    pairs.forEach(pair => {
      const ratio = getContrastRatio(pair.text, pair.bg);
      const passed = ratio >= pair.min;
      if (!passed) {
        console.error(`[CONTRAST FAIL] ${modeName} - ${pair.name}: ratio ${ratio.toFixed(2)}:1 is below required ${pair.min}:1 (Text: ${pair.text}, BG: ${pair.bg})`);
        failures++;
      } else {
        console.log(`[CONTRAST PASS] ${modeName} - ${pair.name}: ratio ${ratio.toFixed(2)}:1 (Required >= ${pair.min}:1)`);
      }
    });
  };

  auditGroup(LIGHT_PAIRS, 'Light Mode');
  auditGroup(DARK_PAIRS, 'Dark Mode');

  if (failures > 0) {
    console.error(`[check-contrast] AUDIT FAILED: ${failures} color token pair(s) failed WCAG AA contrast requirements.`);
    process.exit(1);
  } else {
    console.log('[check-contrast] AUDIT PASSED: All token color pairs meet or exceed WCAG AA requirements.');
  }
}

runContrastAudit();
