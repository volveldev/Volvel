// Days and times as text. Alone in a file: a page in the browser reads it too, without the rest.

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_TEXT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/** Whether a year, month and day name a day that exists. Years run 0001 to 9999. */
function dayExists(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const last = [
    31,
    year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][month - 1] as number;
  return day <= last;
}

/** Whether text is a day that exists, written 2026-01-31. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const found = DATE_TEXT.exec(value);
  return found !== null && dayExists(Number(found[1]), Number(found[2]), Number(found[3]));
}

/**
 * Whether text is a moment that exists, in ISO 8601 with its zone: 2026-01-31T09:30:00Z or
 * 2026-01-31T09:30:00+02:00. A time with no zone means a different moment in each place, so it
 * is not taken.
 */
export function isIsoTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const found = TIME_TEXT.exec(value);
  if (!found) return false;
  const [, year, month, day, hour, minute, second] = found;
  return (
    dayExists(Number(year), Number(month), Number(day)) &&
    Number(hour) < 24 &&
    Number(minute) < 60 &&
    Number(second ?? 0) < 60 &&
    !Number.isNaN(Date.parse(value))
  );
}
