let fontLoadPromise: Promise<void> | null = null;

export const BENGALI_FONT_FAMILY =
  "'Noto Sans Bengali', 'Hind Siliguri', 'SolaimanLipi', 'Vrinda', 'Kalpurush', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

const BENGALI_CHAR_REGEX = /[\u0980-\u09FF]/;

/**
 * Returns true when the given text contains any character in the Unicode Bengali block.
 */
export function hasBengaliChars(text?: string | null): boolean {
  if (!text) return false;
  return BENGALI_CHAR_REGEX.test(text);
}

/**
 * Lazily loads locally bundled @fontsource/noto-sans-bengali (400 & 700 weights,
 * bengali + latin subsets) only when needed by Invoice Print/PDF or Barcode PDF.
 * Never loads from Google Fonts or external CDNs.
 */
export async function ensureBengaliFontLoaded(): Promise<void> {
  if (typeof window === 'undefined') return;

  if (!fontLoadPromise) {
    fontLoadPromise = Promise.all([
      import('@fontsource/noto-sans-bengali/bengali-400.css'),
      import('@fontsource/noto-sans-bengali/bengali-700.css'),
      import('@fontsource/noto-sans-bengali/latin-400.css'),
      import('@fontsource/noto-sans-bengali/latin-700.css'),
    ])
      .then(async () => {
        if (typeof document !== 'undefined' && 'fonts' in document) {
          await Promise.allSettled([
            document.fonts.load('400 16px "Noto Sans Bengali"', 'কক্ষস্টদ্ধন্ত্র'),
            document.fonts.load('700 16px "Noto Sans Bengali"', 'কক্ষস্টদ্ধন্ত্র'),
            document.fonts.load('400 16px "Noto Sans Bengali"', 'ABC123'),
            document.fonts.load('700 16px "Noto Sans Bengali"', 'ABC123'),
          ]);
          await document.fonts.ready;
        }
      })
      .catch((err) => {
        fontLoadPromise = null;
        console.warn('Failed to preload local Noto Sans Bengali font:', err);
      });
  }

  return fontLoadPromise;
}
