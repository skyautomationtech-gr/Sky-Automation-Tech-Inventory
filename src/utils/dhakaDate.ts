/**
 * Asia/Dhaka (UTC+6) date/time formatting and calendar boundary helpers.
 * Eliminates off-by-one date shifts caused by UTC `.toISOString().split('T')[0]` or browser-local Date methods.
 * Note: Bangladesh Standard Time (Asia/Dhaka) is fixed UTC+6 year-round with no daylight saving transitions.
 */

export const DHAKA_TIMEZONE = 'Asia/Dhaka';
export const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

export interface DhakaCalendarParts {
  year: number;
  month: number; // 1..12
  monthIndex: number; // 0..11
  day: number; // 1..31
  dayOfWeek: number; // 0=Sun .. 6=Sat
  hour: number;
  minute: number;
  second: number;
  isoDate: string; // YYYY-MM-DD
  monthPrefix: string; // YYYY-MM
}

export interface DhakaDateRange {
  startIso: string;
  endIso: string;
  startMs: number;
  endMs: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toValidDate(dateInput: Date | number | string = new Date()): Date {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/**
 * Returns Asia/Dhaka calendar components for a given instant without using browser-local timezone.
 */
export function getDhakaParts(dateInput: Date | number | string = new Date()): DhakaCalendarParts {
  const date = toValidDate(dateInput);
  const shifted = new Date(date.getTime() + DHAKA_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const monthIndex = shifted.getUTCMonth();
  const month = monthIndex + 1;
  const day = shifted.getUTCDate();
  const dayOfWeek = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const second = shifted.getUTCSeconds();
  const monthPrefix = `${year}-${pad2(month)}`;
  const isoDate = `${monthPrefix}-${pad2(day)}`;
  return {
    year,
    month,
    monthIndex,
    day,
    dayOfWeek,
    hour,
    minute,
    second,
    isoDate,
    monthPrefix,
  };
}

/**
 * Returns YYYY-MM-DD in Asia/Dhaka timezone.
 */
export function getDhakaIsoDate(dateInput: Date | number | string = new Date()): string {
  return getDhakaParts(dateInput).isoDate;
}

/**
 * Alias for getDhakaIsoDate: returns YYYY-MM-DD in Asia/Dhaka (UTC+6) timezone.
 */
export function getDhakaTodayString(dateInput: Date | number | string = new Date()): string {
  return getDhakaIsoDate(dateInput);
}

/**
 * Returns YYYY-MM in Asia/Dhaka timezone.
 */
export function getDhakaMonthPrefix(dateInput: Date | number | string = new Date()): string {
  return getDhakaParts(dateInput).monthPrefix;
}

/**
 * Returns YYYY-MM-DD in Asia/Dhaka shifted by `deltaDays` (negative for past days).
 */
export function shiftDhakaIsoDate(
  deltaDays: number,
  dateInput: Date | number | string = new Date()
): string {
  const parts = getDhakaParts(dateInput);
  const shifted = new Date(Date.UTC(parts.year, parts.monthIndex, parts.day + deltaDays));
  const y = shifted.getUTCFullYear();
  const m = pad2(shifted.getUTCMonth() + 1);
  const d = pad2(shifted.getUTCDate());
  return `${y}-${m}-${d}`;
}

export function getDhakaDateNDaysAgoIso(
  daysAgo: number,
  dateInput: Date | number | string = new Date()
): string {
  return shiftDhakaIsoDate(-Math.abs(daysAgo), dateInput);
}

/**
 * Parses a YYYY-MM-DD string (or Date/timestamp) into start-of-day epoch ms in Asia/Dhaka (00:00:00.000 BDT).
 */
export function getDhakaDayStartMs(dateOrIso: string | Date | number = new Date()): number {
  if (typeof dateOrIso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateOrIso.trim())) {
    const [y, m, d] = dateOrIso.trim().slice(0, 10).split('-').map(Number);
    return Date.UTC(y, m - 1, d, 0, 0, 0, 0) - DHAKA_OFFSET_MS;
  }
  const parts = getDhakaParts(dateOrIso);
  return Date.UTC(parts.year, parts.monthIndex, parts.day, 0, 0, 0, 0) - DHAKA_OFFSET_MS;
}

/**
 * Parses a YYYY-MM-DD string (or Date/timestamp) into end-of-day epoch ms in Asia/Dhaka (23:59:59.999 BDT).
 */
export function getDhakaDayEndMs(dateOrIso: string | Date | number = new Date()): number {
  if (typeof dateOrIso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateOrIso.trim())) {
    const [y, m, d] = dateOrIso.trim().slice(0, 10).split('-').map(Number);
    return Date.UTC(y, m - 1, d, 23, 59, 59, 999) - DHAKA_OFFSET_MS;
  }
  const parts = getDhakaParts(dateOrIso);
  return Date.UTC(parts.year, parts.monthIndex, parts.day, 23, 59, 59, 999) - DHAKA_OFFSET_MS;
}

/**
 * Exact integer calendar-day difference (`to - from`) in Asia/Dhaka timezone.
 */
export function getDhakaDayDiff(
  fromDateOrIso: string | Date | number,
  toDateOrIso: string | Date | number = new Date()
): number {
  const fromMs = getDhakaDayStartMs(fromDateOrIso);
  const toMs = getDhakaDayStartMs(toDateOrIso);
  return Math.round((toMs - fromMs) / (24 * 60 * 60 * 1000));
}

export function getDhakaDayRange(dateOrIso: string | Date | number = new Date()): DhakaDateRange {
  const iso =
    typeof dateOrIso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateOrIso.trim())
      ? dateOrIso.trim().slice(0, 10)
      : getDhakaIsoDate(dateOrIso);
  return {
    startIso: iso,
    endIso: iso,
    startMs: getDhakaDayStartMs(iso),
    endMs: getDhakaDayEndMs(iso),
  };
}

export const DHAKA_WEEKDAY_LABELS: ReadonlyArray<{ value: 0 | 1 | 2 | 3 | 4 | 5 | 6; label: string; short: string }> = [
  { value: 6, label: 'Saturday', short: 'Sat' },
  { value: 0, label: 'Sunday', short: 'Sun' },
  { value: 1, label: 'Monday', short: 'Mon' },
  { value: 2, label: 'Tuesday', short: 'Tue' },
  { value: 3, label: 'Wednesday', short: 'Wed' },
  { value: 4, label: 'Thursday', short: 'Thu' },
  { value: 5, label: 'Friday', short: 'Fri' },
];

export function normalizeWeekStartDay(day: number | undefined | null): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  if (typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6) {
    return day as 0 | 1 | 2 | 3 | 4 | 5 | 6;
  }
  return 6; // Default: Saturday
}

export function getDhakaWeekdayLabel(day: number | undefined | null): string {
  const norm = normalizeWeekStartDay(day);
  return DHAKA_WEEKDAY_LABELS.find((d) => d.value === norm)?.label || 'Saturday';
}

/**
 * Business week range in Asia/Dhaka starting on configurable `weekStartsOn` (default 6 = Saturday: Sat..Fri).
 */
export function getDhakaWeekRange(
  dateInput: Date | number | string = new Date(),
  weekStartsOn: number = 6
): DhakaDateRange {
  const parts = getDhakaParts(dateInput);
  const startDow = normalizeWeekStartDay(weekStartsOn);
  const daysSinceStart = (parts.dayOfWeek - startDow + 7) % 7;
  const startIso = shiftDhakaIsoDate(-daysSinceStart, dateInput);
  const startParts = getDhakaParts(getDhakaDayStartMs(startIso));
  const endDate = new Date(Date.UTC(startParts.year, startParts.monthIndex, startParts.day + 6));
  const endIso = `${endDate.getUTCFullYear()}-${pad2(endDate.getUTCMonth() + 1)}-${pad2(endDate.getUTCDate())}`;
  return {
    startIso,
    endIso,
    startMs: getDhakaDayStartMs(startIso),
    endMs: getDhakaDayEndMs(endIso),
  };
}

/**
 * Returns the YYYY-MM-DD start of the business week in Asia/Dhaka (default Saturday).
 */
export function getDhakaWeekStart(
  dateInput: Date | number | string = new Date(),
  weekStartsOn: number = 6
): string {
  return getDhakaWeekRange(dateInput, weekStartsOn).startIso;
}

/**
 * Returns the previous complete business week range in Asia/Dhaka.
 */
export function getDhakaLastWeekRange(
  dateInput: Date | number | string = new Date(),
  weekStartsOn: number = 6
): DhakaDateRange {
  const current = getDhakaWeekRange(dateInput, weekStartsOn);
  const prevEndIso = shiftDhakaIsoDate(-1, getDhakaDayStartMs(current.startIso));
  const prevStartIso = shiftDhakaIsoDate(-7, getDhakaDayStartMs(current.startIso));
  return {
    startIso: prevStartIso,
    endIso: prevEndIso,
    startMs: getDhakaDayStartMs(prevStartIso),
    endMs: getDhakaDayEndMs(prevEndIso),
  };
}

/**
 * Enumerates YYYY-MM-DD dates inclusively between startIso and endIso (capped safely at 1500 days).
 */
export function enumerateDhakaDates(startIso: string, endIso: string): string[] {
  if (!startIso || !endIso || startIso > endIso) return [];
  const startMs = getDhakaDayStartMs(startIso);
  const out: string[] = [];
  let cursor = startIso;
  let guard = 0;
  while (cursor <= endIso && guard < 1500) {
    out.push(cursor);
    guard += 1;
    cursor = shiftDhakaIsoDate(guard, startMs);
  }
  return out;
}

/**
 * Returns the immediately preceding equal-duration period [prevStartIso .. prevEndIso] for delta comparisons.
 */
export function getPreviousEqualDhakaRange(startIso: string, endIso: string): DhakaDateRange {
  const safeStart = startIso <= endIso ? startIso : endIso;
  const safeEnd = endIso >= startIso ? endIso : startIso;
  const startDayMs = getDhakaDayStartMs(safeStart);
  const endDayMs = getDhakaDayStartMs(safeEnd);
  const spanDays = Math.max(1, Math.round((endDayMs - startDayMs) / (24 * 60 * 60 * 1000)) + 1);
  const prevEndIso = shiftDhakaIsoDate(-1, startDayMs);
  const prevStartIso = shiftDhakaIsoDate(-spanDays, startDayMs);
  return {
    startIso: prevStartIso,
    endIso: prevEndIso,
    startMs: getDhakaDayStartMs(prevStartIso),
    endMs: getDhakaDayEndMs(prevEndIso),
  };
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDhakaDisplayDate(isoDate: string): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return isoDate || '';
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  const mName = SHORT_MONTHS[(m || 1) - 1] || 'Jan';
  return `${pad2(d)} ${mName} ${y}`;
}

export function formatDhakaRangeLabel(startIso: string, endIso: string): string {
  if (!startIso || !endIso) return '';
  if (startIso === endIso) return formatDhakaDisplayDate(startIso);
  return `${formatDhakaDisplayDate(startIso)} - ${formatDhakaDisplayDate(endIso)}`;
}

export function getDhakaMonthRange(dateInput: Date | number | string = new Date()): DhakaDateRange {
  const parts = getDhakaParts(dateInput);
  const startIso = `${parts.year}-${pad2(parts.month)}-01`;
  const lastDayObj = new Date(Date.UTC(parts.year, parts.monthIndex + 1, 0));
  const endIso = `${lastDayObj.getUTCFullYear()}-${pad2(lastDayObj.getUTCMonth() + 1)}-${pad2(
    lastDayObj.getUTCDate()
  )}`;
  return {
    startIso,
    endIso,
    startMs: getDhakaDayStartMs(startIso),
    endMs: getDhakaDayEndMs(endIso),
  };
}

/**
 * Returns YYYY-MM-01 for the month in Asia/Dhaka.
 */
export function getDhakaMonthStart(dateInput: Date | number | string = new Date()): string {
  return getDhakaMonthRange(dateInput).startIso;
}

/**
 * Returns YYYY-MM-DD for the last day of the month in Asia/Dhaka.
 */
export function getDhakaMonthEnd(dateInput: Date | number | string = new Date()): string {
  return getDhakaMonthRange(dateInput).endIso;
}

export function getDhakaLastMonthRange(dateInput: Date | number | string = new Date()): DhakaDateRange {
  const parts = getDhakaParts(dateInput);
  const firstDayLastMonth = new Date(Date.UTC(parts.year, parts.monthIndex - 1, 1));
  const lastDayLastMonth = new Date(Date.UTC(parts.year, parts.monthIndex, 0));
  const startIso = `${firstDayLastMonth.getUTCFullYear()}-${pad2(
    firstDayLastMonth.getUTCMonth() + 1
  )}-01`;
  const endIso = `${lastDayLastMonth.getUTCFullYear()}-${pad2(
    lastDayLastMonth.getUTCMonth() + 1
  )}-${pad2(lastDayLastMonth.getUTCDate())}`;
  return {
    startIso,
    endIso,
    startMs: getDhakaDayStartMs(startIso),
    endMs: getDhakaDayEndMs(endIso),
  };
}

const FULL_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Exact closed calendar month boundaries for `YYYY-MM` in Asia/Dhaka (UTC+6):
 * 1st 00:00:00.000 to exact last day (28/29/30/31) 23:59:59.999.
 */
export function getDhakaMonthCalendarRange(yearMonth: string): DhakaDateRange & {
  yearMonth: string;
  year: number;
  month: number;
  daysInMonth: number;
} {
  const match = /^(\d{4})-(\d{2})$/.exec((yearMonth || '').trim());
  const fallbackParts = getDhakaParts();
  const year = match ? Number(match[1]) : fallbackParts.year;
  const month = match ? Math.min(12, Math.max(1, Number(match[2]))) : fallbackParts.month;
  const monthIndex = month - 1;
  const lastDayObj = new Date(Date.UTC(year, monthIndex + 1, 0));
  const daysInMonth = lastDayObj.getUTCDate();
  const cleanYm = `${year}-${pad2(month)}`;
  const startIso = `${cleanYm}-01`;
  const endIso = `${cleanYm}-${pad2(daysInMonth)}`;
  return {
    yearMonth: cleanYm,
    year,
    month,
    daysInMonth,
    startIso,
    endIso,
    startMs: getDhakaDayStartMs(startIso),
    endMs: getDhakaDayEndMs(endIso),
  };
}

/**
 * Month-to-date range for a given `YYYY-MM` (or current Asia/Dhaka month) up to `today 23:59:59.999`.
 */
export function getDhakaMonthToDateRange(
  yearMonth?: string,
  nowInput: Date | number | string = new Date()
): DhakaDateRange & { yearMonth: string } {
  const todayIso = getDhakaIsoDate(nowInput);
  const currentYm = todayIso.slice(0, 7);
  const targetYm = yearMonth && /^\d{4}-\d{2}$/.test(yearMonth.trim()) ? yearMonth.trim() : currentYm;
  const cal = getDhakaMonthCalendarRange(targetYm);
  const endIso = targetYm === currentYm && todayIso < cal.endIso ? todayIso : cal.endIso;
  return {
    yearMonth: cal.yearMonth,
    startIso: cal.startIso,
    endIso,
    startMs: cal.startMs,
    endMs: getDhakaDayEndMs(endIso),
  };
}

export function shiftDhakaYearMonth(yearMonth: string, deltaMonths: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec((yearMonth || '').trim());
  const base = match
    ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + deltaMonths, 1))
    : new Date(Date.UTC(getDhakaParts().year, getDhakaParts().monthIndex + deltaMonths, 1));
  return `${base.getUTCFullYear()}-${pad2(base.getUTCMonth() + 1)}`;
}

export function enumerateYearMonthsBetween(startYm: string, endYm: string): string[] {
  if (!/^\d{4}-\d{2}$/.test(startYm) || !/^\d{4}-\d{2}$/.test(endYm) || startYm > endYm) {
    return [];
  }
  const out: string[] = [];
  let cursor = startYm;
  let guard = 0;
  while (cursor <= endYm && guard < 240) {
    out.push(cursor);
    guard += 1;
    cursor = shiftDhakaYearMonth(cursor, 1);
  }
  return out;
}

export function formatDhakaMonthTitle(yearMonth: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec((yearMonth || '').trim());
  if (!match) return yearMonth || '';
  const year = match[1];
  const monthIdx = Math.min(11, Math.max(0, Number(match[2]) - 1));
  return `${FULL_MONTHS[monthIdx]} ${year}`;
}

export function getDhakaYearRange(dateInput: Date | number | string = new Date()): DhakaDateRange {
  const parts = getDhakaParts(dateInput);
  const startIso = `${parts.year}-01-01`;
  const endIso = `${parts.year}-12-31`;
  return {
    startIso,
    endIso,
    startMs: getDhakaDayStartMs(startIso),
    endMs: getDhakaDayEndMs(endIso),
  };
}

export function isTimestampInDhakaRange(
  ts: number | undefined | null,
  startIso?: string,
  endIso?: string
): boolean {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return false;
  if (startIso && ts < getDhakaDayStartMs(startIso)) return false;
  if (endIso && ts > getDhakaDayEndMs(endIso)) return false;
  return true;
}

export function isIsoOrTimestampInDhakaRange(
  isoDate: string | undefined | null,
  fallbackTs: number | undefined | null,
  startIso?: string,
  endIso?: string
): boolean {
  const effectiveIso =
    isoDate && /^\d{4}-\d{2}-\d{2}/.test(isoDate.trim())
      ? isoDate.trim().slice(0, 10)
      : typeof fallbackTs === 'number' && Number.isFinite(fallbackTs) && fallbackTs > 0
      ? getDhakaIsoDate(fallbackTs)
      : '';
  if (!effectiveIso) return false;
  if (startIso && effectiveIso < startIso) return false;
  if (endIso && effectiveIso > endIso) return false;
  return true;
}

export function formatDhakaDateTimeInputValue(dateInput: Date | number = new Date()): string {
  const p = getDhakaParts(dateInput);
  return `${p.isoDate}T${pad2(p.hour)}:${pad2(p.minute)}`;
}

export function formatDhakaTimeHHmm(dateInput: Date | number | string = new Date()): string {
  const p = getDhakaParts(dateInput);
  const safeHour = Number.isFinite(p.hour) ? Math.min(23, Math.max(0, Math.trunc(p.hour))) : 0;
  const safeMinute = Number.isFinite(p.minute) ? Math.min(59, Math.max(0, Math.trunc(p.minute))) : 0;
  return `${pad2(safeHour)}:${pad2(safeMinute)}`;
}

/**
 * Returns formatted date/time string in Asia/Dhaka timezone for backup & UI labels.
 */
export function formatDhakaDateTime(dateInput: Date | number = new Date()): string {
  const date = toValidDate(dateInput);
  try {
    return date.toLocaleString('en-GB', {
      timeZone: DHAKA_TIMEZONE,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return date.toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}

export type CompanyDigitLanguage = 'en' | 'bn';
export type CompanyDateFormat = 'DD MMM YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD';

const BENGALI_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

export function normalizeDigitLanguage(val: unknown): CompanyDigitLanguage {
  return val === 'bn' ? 'bn' : 'en';
}

export function normalizeDateFormat(val: unknown): CompanyDateFormat {
  if (val === 'DD/MM/YYYY' || val === 'YYYY-MM-DD' || val === 'DD MMM YYYY') {
    return val;
  }
  return 'DD MMM YYYY';
}

export function normalizeCurrencySymbol(val: unknown): string {
  const s = typeof val === 'string' ? val.trim() : '';
  return s ? s.slice(0, 8) : '৳';
}

export function formatCompanyDigits(
  input: string | number,
  digitLanguage: CompanyDigitLanguage = 'en'
): string {
  const raw = String(input ?? '');
  if (digitLanguage !== 'bn') return raw;
  return raw.replace(/\d/g, (d) => BENGALI_DIGITS[Number(d)] ?? d);
}

export function formatCompanyDate(
  dateInput: Date | number | string = new Date(),
  options?: {
    dateFormat?: CompanyDateFormat;
    digitLanguage?: CompanyDigitLanguage;
  }
): string {
  const parts = getDhakaParts(dateInput);
  const fmt = normalizeDateFormat(options?.dateFormat);
  const lang = normalizeDigitLanguage(options?.digitLanguage);
  let formatted = '';
  if (fmt === 'DD/MM/YYYY') {
    formatted = `${pad2(parts.day)}/${pad2(parts.month)}/${parts.year}`;
  } else if (fmt === 'YYYY-MM-DD') {
    formatted = parts.isoDate;
  } else {
    formatted = `${pad2(parts.day)} ${SHORT_MONTHS[parts.monthIndex] || 'Jan'} ${parts.year}`;
  }
  return formatCompanyDigits(formatted, lang);
}

export function formatCompanyCurrency(
  amount: number,
  options?: {
    currencySymbol?: string;
    digitLanguage?: CompanyDigitLanguage;
  }
): string {
  const sym = normalizeCurrencySymbol(options?.currencySymbol);
  const lang = normalizeDigitLanguage(options?.digitLanguage);
  const safeNum = Number.isFinite(amount) ? Math.round(amount) : 0;
  const formattedNum = safeNum.toLocaleString('en-US');
  return `${sym}${formatCompanyDigits(formattedNum, lang)}`;
}

