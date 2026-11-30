/**
 * Shared DOM & CSS color sanitizer for html2canvas PDF / receipt exports.
 * Replaces Tailwind v4 modern color functions (`oklch(...)`, `oklab(...)`, `color-mix(...)`)
 * with high-contrast explicit hex fallbacks (`#0f172a` text, `#ffffff` backgrounds, `#e2e8f0` borders)
 * instead of `rgba(0, 0, 0, 0)` so captured invoices and receipts never render blank or throw parser errors.
 */

export const HTML2CANVAS_FALLBACK_HEX = {
  text: '#0f172a',
  background: '#ffffff',
  border: '#e2e8f0',
} as const;

const MODERN_COLOR_FN_RE = /(?:oklch|oklab|color-mix)\((?:[^()]+|\([^()]*\))*\)/gi;

function pickHexForProperty(propName: string, rawValue: string): string {
  const prop = propName.trim().toLowerCase();
  const val = rawValue.trim().toLowerCase();

  if (prop.startsWith('--')) {
    if (
      prop.includes('bg') ||
      prop.includes('surface') ||
      prop.includes('white') ||
      prop.endsWith('-50') ||
      prop.endsWith('-100')
    ) {
      return HTML2CANVAS_FALLBACK_HEX.background;
    }
    if (prop.includes('border') || prop.endsWith('-200') || prop.endsWith('-300')) {
      return HTML2CANVAS_FALLBACK_HEX.border;
    }
    return HTML2CANVAS_FALLBACK_HEX.text;
  }

  if (prop === 'background' || prop === 'background-color' || prop.startsWith('background-')) {
    return HTML2CANVAS_FALLBACK_HEX.background;
  }

  if (prop.includes('border') || prop.includes('outline') || prop.includes('ring') || prop.includes('divide')) {
    return HTML2CANVAS_FALLBACK_HEX.border;
  }

  if (val.includes('transparent')) {
    return HTML2CANVAS_FALLBACK_HEX.background;
  }

  return HTML2CANVAS_FALLBACK_HEX.text;
}

/**
 * Replaces `oklch(...)`, `oklab(...)`, and `color-mix(...)` in CSS text or inline style strings
 * using context-aware hex values (`#0f172a`, `#ffffff`, `#e2e8f0`).
 */
export function sanitizeCssModernColors(cssText: string): string {
  if (!cssText) return cssText;
  if (!/(?:oklch|oklab|color-mix)\(/i.test(cssText)) return cssText;

  // Replace property declarations (`prop: ...;`) with context-aware hex colors
  const pass1 = cssText.replace(
    /([a-zA-Z0-9_-]+)\s*:\s*([^;{}]+)(?=[;}]|$)/g,
    (fullMatch, propName: string, propVal: string) => {
      if (!/(?:oklch|oklab|color-mix)\(/i.test(propVal)) {
        return fullMatch;
      }
      const hex = pickHexForProperty(propName, propVal);
      const cleanedVal = propVal.replace(MODERN_COLOR_FN_RE, hex);
      return `${propName}: ${cleanedVal}`;
    }
  );

  // Catch any remaining standalone occurrences outside `prop: val` syntax
  return pass1.replace(MODERN_COLOR_FN_RE, HTML2CANVAS_FALLBACK_HEX.text);
}

/**
 * Normalizes a single computed color string if it somehow still contains oklch/oklab.
 */
function ensureHtml2CanvasSafeColor(value: string | null | undefined, fallbackHex: string): string {
  if (!value) return fallbackHex;
  if (/(?:oklch|oklab|color-mix)\(/i.test(value)) {
    return fallbackHex;
  }
  return value;
}

/**
 * Cloned-document sanitizer passed into html2canvas `onclone`.
 * 1. Copies live computed RGB colors from `printAreaId` (if present in DOM) onto the cloned tree.
 * 2. Strips/rewrites `oklch(...)` / `oklab(...)` / `color-mix(...)` in all cloned `<style>` sheets and inline styles
 *    using explicit `#0f172a` / `#ffffff` / `#e2e8f0` hex colors.
 */
export function sanitizeClonedDomForHtml2Canvas(clonedDoc: Document, printAreaId?: string): void {
  if (printAreaId && typeof window !== 'undefined' && typeof document !== 'undefined') {
    const origPrintArea = document.getElementById(printAreaId);
    const clonedPrintArea = clonedDoc.getElementById(printAreaId);

    if (origPrintArea && clonedPrintArea) {
      const origElements = [origPrintArea, ...Array.from(origPrintArea.querySelectorAll('*'))];
      const clonedElements = [clonedPrintArea, ...Array.from(clonedPrintArea.querySelectorAll('*'))];

      origElements.forEach((origEl, idx) => {
        const clonedEl = clonedElements[idx] as HTMLElement | undefined;
        if (origEl instanceof HTMLElement && clonedEl) {
          const computed = window.getComputedStyle(origEl);
          if (computed.color) {
            clonedEl.style.color = ensureHtml2CanvasSafeColor(computed.color, HTML2CANVAS_FALLBACK_HEX.text);
          }
          if (
            computed.backgroundColor &&
            computed.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            computed.backgroundColor !== 'transparent'
          ) {
            clonedEl.style.backgroundColor = ensureHtml2CanvasSafeColor(
              computed.backgroundColor,
              HTML2CANVAS_FALLBACK_HEX.background
            );
          }
          if (computed.borderColor) {
            clonedEl.style.borderColor = ensureHtml2CanvasSafeColor(
              computed.borderColor,
              HTML2CANVAS_FALLBACK_HEX.border
            );
          }
          if (computed.borderTopColor) {
            clonedEl.style.borderTopColor = ensureHtml2CanvasSafeColor(
              computed.borderTopColor,
              HTML2CANVAS_FALLBACK_HEX.border
            );
          }
          if (computed.borderBottomColor) {
            clonedEl.style.borderBottomColor = ensureHtml2CanvasSafeColor(
              computed.borderBottomColor,
              HTML2CANVAS_FALLBACK_HEX.border
            );
          }
          if (computed.borderLeftColor) {
            clonedEl.style.borderLeftColor = ensureHtml2CanvasSafeColor(
              computed.borderLeftColor,
              HTML2CANVAS_FALLBACK_HEX.border
            );
          }
          if (computed.borderRightColor) {
            clonedEl.style.borderRightColor = ensureHtml2CanvasSafeColor(
              computed.borderRightColor,
              HTML2CANVAS_FALLBACK_HEX.border
            );
          }
        }
      });
    }
  }

  const styleElements = clonedDoc.querySelectorAll('style');
  styleElements.forEach((styleEl) => {
    const rawCss = styleEl.textContent ?? styleEl.innerHTML ?? '';
    if (rawCss && /(?:oklch|oklab|color-mix)\(/i.test(rawCss)) {
      styleEl.textContent = sanitizeCssModernColors(rawCss);
    }
  });

  const allStyledElements = clonedDoc.querySelectorAll('[style]');
  allStyledElements.forEach((el) => {
    const inlineStyle = el.getAttribute('style');
    if (inlineStyle && /(?:oklch|oklab|color-mix)\(/i.test(inlineStyle)) {
      el.setAttribute('style', sanitizeCssModernColors(inlineStyle));
    }
  });

  if (printAreaId) {
    const clonedRoot = clonedDoc.getElementById(printAreaId) as HTMLElement | null;
    if (clonedRoot) {
      if (!clonedRoot.style.backgroundColor) {
        clonedRoot.style.backgroundColor = HTML2CANVAS_FALLBACK_HEX.background;
      }
      if (!clonedRoot.style.color) {
        clonedRoot.style.color = HTML2CANVAS_FALLBACK_HEX.text;
      }
    }
  }
}
