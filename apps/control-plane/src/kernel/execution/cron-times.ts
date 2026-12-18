import { CronExpressionParser } from "cron-parser";

/**
 * When a cron line fires next in a time zone. The line is matched on the zone's wall clock, as
 * if that clock were UTC, so the matching never meets a change of the clocks. Each wall time is
 * then turned into the real instants at which the zone's clock shows it:
 *
 *   - a wall time the clocks skip, when they go forward, fires once, at the instant they land;
 *   - a wall time the clocks show twice, when they go back, fires once, at the first instant,
 *     unless the line's hour is `*`: then every real hour fires, the repeated one too.
 *
 * The next time is always later than the time it is worked out from.
 */

const DAY = 86_400_000;
/** The most wall times looked at for one next time. Far more than a change of the clocks needs. */
const MOST_WALL_TIMES = 5_000;

const formats = new Map<string, Intl.DateTimeFormat>();

/** How far a zone's clock is ahead of UTC at an instant, in milliseconds. Throws for no zone. */
export function zoneOffset(zone: string, at: number): number {
  if (zone === "UTC") return 0;
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(zone, format);
  }
  const part: Record<string, number> = {};
  for (const one of format.formatToParts(at)) part[one.type] = Number(one.value);
  const wall = Date.UTC(
    part.year ?? 0,
    (part.month ?? 1) - 1,
    part.day ?? 1,
    part.hour ?? 0,
    part.minute ?? 0,
    part.second ?? 0,
  );
  return wall - Math.floor(at / 1000) * 1000;
}

/** Whether a name is a time zone this server knows. */
export function isTimeZone(zone: string): boolean {
  try {
    zoneOffset(zone, Date.now());
    return true;
  } catch {
    return false;
  }
}

/** The instants at which a zone's clock shows a wall time, as the rules above say. */
function instantsOf(zone: string, wall: number, offsets: number[], everyHour: boolean): number[] {
  const shown = [...new Set(offsets.map((offset) => wall - offset))]
    .filter((instant) => zoneOffset(zone, instant) === wall - instant)
    .sort((a, b) => a - b);
  if (shown.length === 0) {
    // Skipped: the instant the clocks land, between the last instant before and the first after.
    let lo = wall - Math.max(...offsets);
    let hi = wall - Math.min(...offsets);
    const before = zoneOffset(zone, lo);
    while (hi - lo > 1000) {
      const mid = Math.floor((lo + hi) / 2000) * 1000;
      if (zoneOffset(zone, mid) === before) lo = mid;
      else hi = mid;
    }
    return [hi];
  }
  return everyHour ? shown : shown.slice(0, 1);
}

/**
 * The first time after `after` at which a cron line fires in a zone. `seed` fixes what an `H`
 * stands for. Throws when the line cannot be read, or has no next time.
 */
export function nextCronTime(cron: string, zone: string, after: Date, seed: string): Date {
  const from = after.getTime();
  if (!Number.isFinite(from)) throw new Error("the time to start from is not a time");
  // The earliest wall time that can show at an instant after `from`.
  const start = from + Math.min(zoneOffset(zone, from), zoneOffset(zone, from + DAY));
  const expression = CronExpressionParser.parse(cron, {
    tz: "UTC",
    hashSeed: seed,
    currentDate: new Date(start - 1),
  });
  const everyHour = expression.fields.hour.values.length === 24;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < MOST_WALL_TIMES; i += 1) {
    const wall = expression.next().getTime();
    const offsets = [
      zoneOffset(zone, wall - DAY),
      zoneOffset(zone, wall),
      zoneOffset(zone, wall + DAY),
    ];
    // No later wall time shows before the best instant found.
    if (wall - Math.max(...offsets) > best) break;
    for (const instant of instantsOf(zone, wall, offsets, everyHour)) {
      if (instant > from && instant < best) best = instant;
    }
  }
  if (!Number.isFinite(best)) throw new Error("no next time was found");
  return new Date(best);
}
