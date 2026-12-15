import { Tooltip } from "@volvel/ui";
import { ago, clock, fullTime, logTime, stamp, type When, zoneName } from "./format.ts";

/**
 * A time on screen (07 §7.3): "5m ago" or "16:38:54", with its full local time, UTC and age
 * shown on hover. No part of it wraps, but a date and time ("2026-11-16 16:38:54") may break
 * between the day and the hour where the room is narrow, as a table's column is on a phone: the
 * whole of it stays inside its cell rather than running under the column beside it (#364).
 */
export function Time({
  value,
  mode = "clock",
  className = "",
  zone = false,
}: {
  value: When;
  /**
   * `ago` for lists, `clock` for a time to the second, `stamp` for one shape on every line, and
   * `log` for a log's rows (Runs, Events): "Today 09:14:07", with how long ago in the tooltip.
   */
  mode?: "ago" | "clock" | "stamp" | "log";
  className?: string;
  /** Says the reader's zone after the time, for a page read away from the console. */
  zone?: boolean;
}) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return <span className={className}>—</span>;
  const text =
    mode === "ago"
      ? ago(date)
      : mode === "stamp"
        ? stamp(date)
        : mode === "log"
          ? logTime(date)
          : clock(date);
  const zoned = zone ? `${text} ${zoneName(date)}`.trim() : text;
  // "5m ago" and "in 2m" are one piece; a day and an hour are two. A log's day may be several
  // words ("Dec 14, 2025,"), and the hour is the last.
  const words = zoned.split(" ");
  const [day, ...rest] =
    mode === "ago"
      ? [zoned]
      : mode === "log" && !zone
        ? [words.slice(0, -1).join(" "), words.at(-1) as string]
        : words;
  return (
    <Tooltip label={fullTime(date)}>
      <time dateTime={date.toISOString()} className={`tabular-nums ${className}`}>
        {rest.length === 0 ? (
          <span className="whitespace-nowrap">{day}</span>
        ) : (
          <>
            <span className="whitespace-nowrap">{day}</span>{" "}
            <span className="whitespace-nowrap">{rest.join(" ")}</span>
          </>
        )}
      </time>
    </Tooltip>
  );
}
