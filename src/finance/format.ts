import { FinNumberDisplayFormat } from '../types';

const BANGLA_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'] as const;

const BANGLA_TO_ENGLISH_MAP: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

export function toBanglaDigits(input: string): string {
  return String(input).replace(/[0-9]/g, (digit) => BANGLA_DIGITS[Number(digit)] ?? digit);
}

export function toEnglishDigits(input: string): string {
  return String(input).replace(/[০-৯]/g, (digit) => BANGLA_TO_ENGLISH_MAP[digit] ?? digit);
}

export function formatDigits(
  input: string | number,
  format: FinNumberDisplayFormat = 'bn'
): string {
  const str = String(input ?? '');
  return format === 'bn' ? toBanglaDigits(str) : toEnglishDigits(str);
}

export function roundMoney2(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Parses numeric input supporting both Bangla (০-৯) and English (0-9) digits,
 * optional commas, whitespace, and optional leading currency symbol (৳).
 * Returns null if blank or invalid.
 */
export function parseFlexibleNumber(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? roundMoney2(raw) : null;
  }
  const normalized = toEnglishDigits(String(raw))
    .replace(/[৳,\s]/g, '')
    .trim();
  if (!normalized) return null;
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(normalized)) {
    return null;
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  return roundMoney2(parsed);
}

export function formatNumberPlain(
  amount: number,
  format: FinNumberDisplayFormat = 'bn'
): string {
  const safe = roundMoney2(amount);
  const absFormatted = Math.abs(safe).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const signed = safe < 0 ? `-${absFormatted}` : absFormatted;
  return format === 'bn' ? toBanglaDigits(signed) : signed;
}

export function formatBDTAmount(
  amount: number,
  format: FinNumberDisplayFormat = 'bn',
  options?: { showSymbol?: boolean; showPlus?: boolean }
): string {
  const showSymbol = options?.showSymbol !== false;
  const showPlus = options?.showPlus === true;
  const safe = roundMoney2(amount);
  const absFormatted = Math.abs(safe).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const localized = format === 'bn' ? toBanglaDigits(absFormatted) : absFormatted;
  const symbol = showSymbol ? '৳' : '';
  if (safe < 0) return `-${symbol}${localized}`;
  if (safe > 0 && showPlus) return `+${symbol}${localized}`;
  return `${symbol}${localized}`;
}

export function formatFinInteger(
  value: number,
  format: FinNumberDisplayFormat = 'bn'
): string {
  const safe = Math.trunc(Number(value) || 0);
  const formatted = safe.toLocaleString('en-US');
  return format === 'bn' ? toBanglaDigits(formatted) : formatted;
}

export function formatFinDateLabel(
  isoDate: string,
  format: FinNumberDisplayFormat = 'bn'
): string {
  if (!isoDate) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return format === 'bn' ? toBanglaDigits(isoDate) : isoDate;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthIdx = Number(match[2]) - 1;
  const label = `${match[3]} ${months[monthIdx] || match[2]} ${match[1]}`;
  return format === 'bn' ? toBanglaDigits(label) : label;
}
