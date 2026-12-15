/**
 * The time window a log is narrowed to: Runs and Events read alike (#857, POLISH-013). The window
 * is kept in the address as `when` (hours, `between` or `all`), with `from` and `to` for Between.
 */

export const WINDOWS = [
  { value: "1", label: "Last hour" },
  { value: "24", label: "Last 24 hours" },
  { value: "168", label: "Last 7 days" },
  { value: "between", label: "Between…" },
  { value: "all", label: "Everything kept" },
];

/** The window the address asks for, or `fallback` when it asks for none that exists. */
export const windowOf = (when: string | undefined, fallback: string): string =>
  WINDOWS.some((one) => one.value === when) ? (when as string) : fallback;

/** A time as a date-time field holds it, in the reader's own zone. */
export const toField = (iso: string | undefined): string => {
  const at = iso ? new Date(iso) : undefined;
  if (!at || Number.isNaN(at.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
};
/** What a date-time field holds, as the address and the API keep it: one instant. */
export const fromField = (value: string): string | undefined => {
  const at = value ? new Date(value) : undefined;
  return at && !Number.isNaN(at.getTime()) ? at.toISOString() : undefined;
};

const FIELD = "h-8 rounded-control border border-line-control bg-surface px-2 text-body-sm";

/**
 * The When select, and for Between its From and To fields. `onChange` is given what goes into the
 * address. Between starts from the last day, so there is a window to change at once.
 */
export function WindowFields({
  when,
  from,
  to,
  onChange,
}: {
  when: string;
  /** The window's start and end, as instants. */
  from: string | undefined;
  to: string | undefined;
  onChange: (changes: {
    when?: string;
    from?: string | undefined;
    to?: string | undefined;
  }) => void;
}) {
  return (
    <>
      <select
        aria-label="When"
        value={when}
        onChange={(event) => {
          const value = event.currentTarget.value;
          onChange(
            value === "between"
              ? {
                  when: value,
                  from: from ?? new Date(Date.now() - 24 * 3_600_000).toISOString(),
                }
              : { when: value, from: undefined, to: undefined },
          );
        }}
        className={FIELD}
      >
        {WINDOWS.map((one) => (
          <option key={one.value} value={one.value}>
            {one.label}
          </option>
        ))}
      </select>
      {when === "between" ? (
        <>
          <label className="flex items-center gap-1.5 text-meta text-ink-muted">
            From
            <input
              type="datetime-local"
              value={toField(from)}
              onChange={(event) => onChange({ from: fromField(event.currentTarget.value) })}
              className={FIELD}
            />
          </label>
          <label className="flex items-center gap-1.5 text-meta text-ink-muted">
            To
            <input
              type="datetime-local"
              value={toField(to)}
              onChange={(event) => onChange({ to: fromField(event.currentTarget.value) })}
              className={FIELD}
            />
          </label>
        </>
      ) : null}
    </>
  );
}
