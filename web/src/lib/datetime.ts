export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Australia/Sydney',
  'UTC',
] as const;

/**
 * Returns today's YYYY-MM-DD calendar date in the given IANA timezone.
 */
export function getTodayInTimezone(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDateString(dateStr: string): boolean {
  if (!DATE_ONLY_RE.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === dateStr;
}

/**
 * Adds `days` to a YYYY-MM-DD calendar string safely without browser-local timezone drift.
 */
export function addDaysToDateString(dateStr: string, days: number): string {
  if (!isValidDateString(dateStr)) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  return Number.isNaN(utc.getTime()) ? '' : utc.toISOString().slice(0, 10);
}

/**
 * Returns the Monday..Sunday YYYY-MM-DD dates for the week containing `dateStr`.
 */
export function getWeekDates(dateStr: string): string[] {
  if (!isValidDateString(dateStr)) return [];
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = utc.getUTCDay(); // 0=Sun..6=Sat
  const offsetToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(Date.UTC(y, m - 1, d + offsetToMonday));
  const dates: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    const dt = new Date(monday.getTime() + i * 86400000);
    dates.push(dt.toISOString().slice(0, 10));
  }
  return dates;
}

/**
 * Formats an ISO UTC timestamp as a local date string in the business timezone.
 */
export function formatDateInTimezone(iso: string, timezone: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(dt);
}

/**
 * Formats a YYYY-MM-DD calendar date nicely without browser timezone shift.
 */
export function formatCalendarDate(dateStr: string): string {
  if (!isValidDateString(dateStr)) return 'Select a date';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(dt);
}

/**
 * Formats an ISO UTC timestamp as 24-hour HH:mm or 12-hour time in the business timezone.
 */
export function formatTimeInTimezone(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
}

/**
 * Formats a time range (startsAt..endsAt) in the business timezone.
 */
export function formatTimeRangeInTimezone(
  startsAt: string,
  endsAt: string,
  timezone: string,
): string {
  return `${formatTimeInTimezone(startsAt, timezone)} – ${formatTimeInTimezone(endsAt, timezone)}`;
}

/**
 * Extracts YYYY-MM-DD of a UTC ISO timestamp in the business timezone.
 */
export function getLocalDateKey(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

export function formatPrice(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}
