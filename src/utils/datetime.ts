import { TimeFormat, DateFormat } from '../contexts/SettingsContext.js';

/**
 * Cache of `Intl.DateTimeFormat` instances keyed by locale + options.
 *
 * `Date.prototype.toLocaleTimeString(locale, options)` builds a fresh
 * `Intl.DateTimeFormat` on every call, which is slow: the telemetry charts call
 * `formatTime` once per data point and a trace of the Info tab spent ~0.9 s in
 * it. `toLocaleTimeString`/`toLocaleString` are specified as "create a
 * DateTimeFormat with these options, then format", so reusing one instance per
 * (locale, options) pair gives the same string.
 *
 * Instances capture the runtime's default time zone when created, exactly as a
 * fresh call would at that moment; the browser time zone does not change while
 * a page is open.
 */
const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>();

export function getCachedDateTimeFormat(
  locale: string | string[] | undefined,
  options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  const key = `${JSON.stringify(locale ?? null)}|${JSON.stringify(options)}`;
  let formatter = dateTimeFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    dateTimeFormatCache.set(key, formatter);
  }
  return formatter;
}

/** Zones this runtime rejected, so a bad one costs one throw, not one per tick. */
const unsupportedTimeZones = new Set<string>();

/**
 * A cached formatter that renders in `timeZone` (#6523). Falls back to the
 * runtime's own zone when `timeZone` is absent or this runtime does not know
 * it (the server's zone data can be newer than a browser's).
 */
export function getZonedDateTimeFormat(
  locale: string | string[] | undefined,
  options: Intl.DateTimeFormatOptions,
  timeZone?: string
): Intl.DateTimeFormat {
  if (timeZone && !unsupportedTimeZones.has(timeZone)) {
    try {
      return getCachedDateTimeFormat(locale, { ...options, timeZone });
    } catch {
      unsupportedTimeZones.add(timeZone);
    }
  }
  return getCachedDateTimeFormat(locale, options);
}

/**
 * `date.toLocaleString([], options)`, or the same in `timeZone` when given.
 * With no zone it is exactly the old call, so existing output is unchanged.
 */
export function formatInTimeZone(
  date: Date,
  options: Intl.DateTimeFormatOptions,
  timeZone?: string
): string {
  if (!timeZone) return date.toLocaleString([], options);
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  return getZonedDateTimeFormat([], options, timeZone).format(date);
}

const TIME_12H_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true
};

const DATE_PARTS_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
};

const TIME_24H_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
};

/**
 * Formats a time according to the user's preferred time format
 * @param date - Date object to format
 * @param format - '12' for 12-hour format, '24' for 24-hour format
 * @param timeZone - IANA zone to render in (#6523); the runtime's zone when absent
 * @returns Formatted time string
 */
export function formatTime(date: Date, format: TimeFormat = '24', timeZone?: string): string {
  // toLocaleTimeString returns this for an invalid date; Intl's format() throws.
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  return getZonedDateTimeFormat('en-US', format === '12' ? TIME_12H_OPTIONS : TIME_24H_OPTIONS, timeZone).format(date);
}

/**
 * Formats a date according to the user's preferred date format
 * @param date - Date object to format
 * @param format - 'MM/DD/YYYY', 'DD/MM/YYYY', or 'YYYY-MM-DD' (ISO 8601)
 * @param timeZone - IANA zone to render in (#7019); the runtime's zone when absent
 * @returns Formatted date string
 */
export function formatDate(date: Date, format: DateFormat = 'MM/DD/YYYY', timeZone?: string): string {
  let month = String(date.getMonth() + 1).padStart(2, '0');
  let day = String(date.getDate()).padStart(2, '0');
  let year = String(date.getFullYear());
  if (timeZone && !Number.isNaN(date.getTime())) {
    const parts = getZonedDateTimeFormat('en-US', DATE_PARTS_OPTIONS, timeZone).formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
    month = part('month');
    day = part('day');
    year = part('year');
  }

  if (format === 'DD/MM/YYYY') {
    return `${day}/${month}/${year}`;
  } else if (format === 'YYYY-MM-DD') {
    return `${year}-${month}-${day}`;
  } else {
    return `${month}/${day}/${year}`;
  }
}

/**
 * Formats a complete date and time according to user preferences
 * @param date - Date object to format
 * @param timeFormat - '12' for 12-hour format, '24' for 24-hour format
 * @param dateFormat - 'MM/DD/YYYY', 'DD/MM/YYYY', or 'YYYY-MM-DD' (ISO 8601)
 * @returns Formatted date and time string
 */
export function formatDateTime(
  date: Date,
  timeFormat: TimeFormat = '24',
  dateFormat: DateFormat = 'MM/DD/YYYY'
): string {
  return `${formatDate(date, dateFormat)} ${formatTime(date, timeFormat)}`;
}

/**
 * Compact "last heard"-style label: show the TIME when `date` falls on the
 * current local day, otherwise show the DATE. Keeps recent activity readable as
 * a time while disambiguating older activity by date (#3656). "Today" is the
 * local calendar day (consistent with how times are otherwise displayed).
 * @param date - Date to format
 * @param timeFormat - '12' or '24' (used when the date is today)
 * @param dateFormat - 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD' (used otherwise)
 */
export function formatTimeOrDate(
  date: Date,
  timeFormat: TimeFormat = '24',
  dateFormat: DateFormat = 'MM/DD/YYYY'
): string {
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return isToday ? formatTime(date, timeFormat) : formatDate(date, dateFormat);
}

/**
 * Formats a timestamp (milliseconds since epoch) according to user preferences
 * @param timestamp - Timestamp in milliseconds
 * @param timeFormat - '12' for 12-hour format, '24' for 24-hour format
 * @param dateFormat - 'MM/DD/YYYY', 'DD/MM/YYYY', or 'YYYY-MM-DD' (ISO 8601)
 * @returns Formatted date and time string
 */
function formatTimestamp(
  timestamp: number,
  timeFormat: TimeFormat = '24',
  dateFormat: DateFormat = 'MM/DD/YYYY'
): string {
  const date = new Date(timestamp);
  return formatDateTime(date, timeFormat, dateFormat);
}

/**
 * Formats a relative time (e.g., "5 minutes ago") with optional absolute time
 * @param timestamp - Timestamp in milliseconds
 * @param timeFormat - '12' for 12-hour format, '24' for 24-hour format
 * @param dateFormat - 'MM/DD/YYYY', 'DD/MM/YYYY', or 'YYYY-MM-DD' (ISO 8601)
 * @param showAbsolute - Whether to include absolute time in parentheses
 * @param opts.coarseHour - Report anything under an hour as "within the last hour"
 * @returns Formatted relative time string
 */
export function formatRelativeTime(
  timestamp: number,
  timeFormat: TimeFormat = '24',
  dateFormat: DateFormat = 'MM/DD/YYYY',
  showAbsolute: boolean = false,
  opts?: { coarseHour?: boolean }
): string {
  const now = Date.now();
  const diffMs = now - timestamp;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  let relative: string;
  if (opts?.coarseHour && diffSec < 3600) {
    // Times are floored to the hour, so a finer age would be false precision.
    relative = 'within the last hour';
  } else if (diffSec < 60) {
    relative = 'just now';
  } else if (diffMin < 60) {
    relative = `${diffMin} minute${diffMin !== 1 ? 's' : ''} ago`;
  } else if (diffHour < 24) {
    relative = `${diffHour} hour${diffHour !== 1 ? 's' : ''} ago`;
  } else if (diffDay < 7) {
    relative = `${diffDay} day${diffDay !== 1 ? 's' : ''} ago`;
  } else {
    // For older dates, just show the absolute date
    return formatTimestamp(timestamp, timeFormat, dateFormat);
  }

  if (showAbsolute) {
    const absolute = formatTimestamp(timestamp, timeFormat, dateFormat);
    return `${relative} (${absolute})`;
  }

  return relative;
}

/**
 * Smart datetime formatting for messages based on how recent they are
 * - Today: just time (12:34 PM)
 * - Yesterday: "Yesterday 12:34 PM"
 * - This week: "Mon 12:34 PM"
 * - This year: "Nov 8 12:34 PM"
 * - Older: full date (11/08/2024 12:34 PM)
 *
 * @param date - Date object to format
 * @param timeFormat - '12' for 12-hour format, '24' for 24-hour format
 * @param dateFormat - 'MM/DD/YYYY', 'DD/MM/YYYY', or 'YYYY-MM-DD' (ISO 8601) (used for older dates)
 * @returns Smart formatted datetime string
 */
export function formatMessageTime(
  date: Date,
  timeFormat: TimeFormat = '24',
  dateFormat: DateFormat = 'MM/DD/YYYY'
): string {
  const now = new Date();
  const time = formatTime(date, timeFormat);

  // Helper to check if two dates are on the same day
  const isSameDay = (d1: Date, d2: Date) =>
    d1.getFullYear() === d2.getFullYear() &&
    d1.getMonth() === d2.getMonth() &&
    d1.getDate() === d2.getDate();

  // Today - just show time
  if (isSameDay(date, now)) {
    return time;
  }

  // Yesterday
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(date, yesterday)) {
    return `Yesterday ${time}`;
  }

  // This week (within last 7 days)
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays < 7) {
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dayName = dayNames[date.getDay()];
    return `${dayName} ${time}`;
  }

  // This year - show month and day
  if (date.getFullYear() === now.getFullYear()) {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthName = monthNames[date.getMonth()];
    const day = date.getDate();
    return `${monthName} ${day} ${time}`;
  }

  // Older - show full date
  return `${formatDate(date, dateFormat)} ${time}`;
}

/**
 * Get the date string for a message (for date separators)
 * @param date - Date object
 * @param _dateFormat - 'MM/DD/YYYY', 'DD/MM/YYYY', or 'YYYY-MM-DD' (ISO 8601) (reserved for future use)
 * @returns Formatted date string for separator
 */
export function getMessageDateSeparator(
  date: Date,
  _dateFormat: DateFormat = 'MM/DD/YYYY'
): string {
  const now = new Date();

  // Helper to check if two dates are on the same day
  const isSameDay = (d1: Date, d2: Date) =>
    d1.getFullYear() === d2.getFullYear() &&
    d1.getMonth() === d2.getMonth() &&
    d1.getDate() === d2.getDate();

  // Today
  if (isSameDay(date, now)) {
    return 'Today';
  }

  // Yesterday
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(date, yesterday)) {
    return 'Yesterday';
  }

  // This year - show full date without year
  if (date.getFullYear() === now.getFullYear()) {
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
                        'July', 'August', 'September', 'October', 'November', 'December'];
    return `${monthNames[date.getMonth()]} ${date.getDate()}`;
  }

  // Older - show full date with year
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
                      'July', 'August', 'September', 'October', 'November', 'December'];
  return `${monthNames[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

/**
 * Check if a date separator should be shown between two messages
 * @param prevDate - Previous message date (or null if first message)
 * @param currentDate - Current message date
 * @returns true if a separator should be shown
 */
export function shouldShowDateSeparator(
  prevDate: Date | null,
  currentDate: Date
): boolean {
  if (!prevDate) return true;

  return prevDate.getFullYear() !== currentDate.getFullYear() ||
         prevDate.getMonth() !== currentDate.getMonth() ||
         prevDate.getDate() !== currentDate.getDate();
}

const AXIS_DATE_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

/**
 * Formats a timestamp for chart X-axis display.
 * Shows date + time if the time range spans more than 24 hours,
 * otherwise just shows time.
 *
 * @param timestamp - Timestamp in milliseconds
 * @param timeRange - Tuple of [minTimestamp, maxTimestamp] in milliseconds, or null
 * @param timeFormat - '12' for 12-hour format, '24' for 24-hour format
 * @param timeZone - IANA zone to render in (#6523); the runtime's zone when absent
 * @returns Formatted string like "Dec 9 14:32" (multi-day) or "14:32" (single day)
 */
export function formatChartAxisTimestamp(
  timestamp: number,
  timeRange: [number, number] | null,
  timeFormat: TimeFormat = '24',
  timeZone?: string
): string {
  const date = new Date(timestamp);
  const timeStr = formatTime(date, timeFormat, timeZone);

  // If no time range provided, default to time-only format
  if (!timeRange) {
    return timeStr;
  }

  const [minTime, maxTime] = timeRange;
  const rangeMs = maxTime - minTime;
  const twentyFourHours = 24 * 60 * 60 * 1000;

  // If range is more than 24 hours, include the date
  if (rangeMs > twentyFourHours) {
    if (timeZone) {
      // Month and day in the node's zone, not the browser's (#6523).
      let monthName = '';
      let day = '';
      for (const part of getZonedDateTimeFormat('en-US', AXIS_DATE_OPTIONS, timeZone).formatToParts(date)) {
        if (part.type === 'month') monthName = part.value;
        else if (part.type === 'day') day = part.value;
      }
      return `${monthName} ${day} ${timeStr}`;
    }
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthName = monthNames[date.getMonth()];
    const day = date.getDate();
    return `${monthName} ${day} ${timeStr}`;
  }

  return timeStr;
}
