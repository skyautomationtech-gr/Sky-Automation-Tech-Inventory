/**
 * WCAG AA Contrast Checking Script: scripts/check-contrast.mjs
 * Computes luminance and contrast ratio for color token pairs in light and dark modes,
 * failing the build if any required pair falls below WCAG AA thresholds (4.5:1 for normal text, 3:1 for large text/ui controls).
 */

import fs from 'fs';
import path from 'path';

// Helper to convert hex to sRGB relative luminance
function parseHexToRgb(hex) {
  let clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    clean = clean.split('').map(c => c + c).join('');
  }
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function getChannelLuminance(c) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function getLuminance(hex) {
  if (hex.startsWith('rgba')) {
    // If rgba or similar, approximate for contrast check or assume card bg
    return 0.9;
  }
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

const LIGHT_PAIRS = [
  { name: 'Primary Text on Card BG', text: '#0f172a', bg: '#ffffff', min: 4.5 },
  { name: 'Secondary Text on Card BG', text: '#334155', bg: '#ffffff', min: 4.5 },
  { name: 'Muted Text on Card BG', text: '#475569', bg: '#ffffff', min: 4.5 },
  { name: 'Placeholder on Input BG', text: '#64748b', bg: '#ffffff', min: 4.5 },
  { name: 'Success Text on Success BG', text: '#065f46', bg: '#ecfdf5', min: 4.5 },
  { name: 'Warning Text on Warning BG', text: '#92400e', bg: '#fffbeb', min: 4.5 },
  { name: 'Danger Text on Danger BG', text: '#991b1b', bg: '#fef2f2', min: 4.5 },
  { name: 'Info Text on Info BG', text: '#1e40af', bg: '#eff6ff', min: 4.5 },
  { name: 'Gold Accent on Card BG', text: '#a68019', bg: '#ffffff', min: 3.0 },
];

const DARK_PAIRS = [
  { name: 'Primary Text on Dark Card', text: '#f8fafc', bg: '#0f172a', min: 4.5 },
  { name: 'Secondary Text on Dark Card', text: '#cbd5e1', bg: '#0f172a', min: 4.5 },
  { name: 'Muted Text on Dark Card', text: '#94a3b8', bg: '#0f172a', min: 4.5 },
  { name: 'Placeholder on Dark Input', text: '#94a3b8', bg: '#0f172a', min: 4.5 },
  { name: 'Success Text on Dark Success BG', text: '#34d399', bg: '#0f172a', min: 4.5 },
  { name: 'Warning Text on Dark Warning BG', text: '#fbbf24', bg: '#0f172a', min: 4.5 },
  { name: 'Danger Text on Dark Danger BG', text: '#f87171', bg: '#0f172a', min: 4.5 },
  { name: 'Info Text on Dark Info BG', text: '#60a5fa', bg: '#0f172a', min: 4.5 },
  { name: 'Gold Accent on Dark Card', text: '#d4af37', bg: '#0f172a', min: 3.0 },
];

function runContrastAudit() {
  console.log('[check-contrast] Starting WCAG AA contrast ratio audit...');
  let failures = 0;
  const results = [];

  const auditGroup = (pairs, modeName) => {
    pairs.forEach(pair => {
      const ratio = getContrastRatio(pair.text, pair.bg);
      const passed = ratio >= pair.min;
      results.push({ mode: modeName, ...pair, ratio: ratio.toFixed(2), passed });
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
