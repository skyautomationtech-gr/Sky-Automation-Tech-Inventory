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

/**
 * Business week range in Asia/Dhaka starting on Saturday (Sat..Fri).
 */
export function getDhakaWeekRange(dateInput: Date | number | string = new Date()): DhakaDateRange {
  const parts = getDhakaParts(dateInput);
  // Saturday = 6 -> 0 days back; Sunday = 0 -> 1 day back; ... Friday = 5 -> 6 days back
  const daysSinceSaturday = (parts.dayOfWeek + 1) % 7;
  const startIso = shiftDhakaIsoDate(-daysSinceSaturday, dateInput);
  const endDate = new Date(Date.UTC(parts.year, parts.monthIndex, parts.day - daysSinceSaturday + 6));
  const endIso = `${endDate.getUTCFullYear()}-${pad2(endDate.getUTCMonth() + 1)}-${pad2(endDate.getUTCDate())}`;
  return {
    startIso,
    endIso,
    startMs: getDhakaDayStartMs(startIso),
    endMs: getDhakaDayEndMs(endIso),
  };
}

/**
 * Returns the YYYY-MM-DD start of the business week (Saturday) in Asia/Dhaka.
 */
export function getDhakaWeekStart(dateInput: Date | number | string = new Date()): string {
  return getDhakaWeekRange(dateInput).startIso;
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
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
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
