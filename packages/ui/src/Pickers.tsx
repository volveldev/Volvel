import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useId } from "react";
import { iconClassesOf } from "./Button.tsx";

export interface SegmentOption<Value extends string> {
  value: Value;
  label: string;
  /** An icon drawn before the label, hidden from screen readers: Your order's and A–Z's (#858). */
  icon?: ReactNode;
  /** A count shown after the label, such as how many are in that state. */
  count?: number;
  disabled?: boolean;
}

/**
 * One choice among a few, shown side by side: a view, a clinic, a period. It
 * is a group of native radio buttons: the arrow keys move the choice and Tab
 * leaves it. For more than about five choices use a select field.
 */
export function SegmentedControl<Value extends string>({
  label,
  options,
  value,
  onChange,
  size = "regular",
}: {
  /** Names the group for screen readers. */
  label: string;
  options: readonly SegmentOption<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  size?: "regular" | "small";
}) {
  const name = useId();
  return (
    <fieldset
      className={`m-0 inline-flex max-w-full min-w-0 flex-wrap items-stretch gap-0.5 rounded-control border border-line bg-track ${size === "small" ? "p-0.5" : "p-1"}`}
    >
      <legend className="sr-only">{label}</legend>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <label
            key={option.value}
            className={`relative inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-inner font-medium whitespace-nowrap has-[:disabled]:cursor-default has-[:disabled]:opacity-50 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus ${
              size === "small" ? "h-6 px-2 text-body-sm" : "h-7 px-3 text-body-sm"
            } ${on ? "bg-raised text-ink shadow-[0_0_0_1px_var(--vx-line-strong)]" : "text-ink-muted hover:text-ink"}`}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={on}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.icon}
            {option.label}
            {option.count !== undefined ? (
              <span className="text-meta text-ink-muted tabular-nums">{option.count}</span>
            ) : null}
          </label>
        );
      })}
    </fieldset>
  );
}

/** `YYYY-MM-DD` of a date, in the person's own calendar. */
export function isoDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const dayOf = (iso: string) => {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year as number, (month as number) - 1, day as number);
};

/**
 * A day, with buttons to the day before and after, and back to today. The
 * value is a `YYYY-MM-DD` date in the person's own calendar.
 */
export function DateStepper({
  value,
  onChange,
  min,
  max,
  label = "Day",
  locale,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The first and last days allowed, as `YYYY-MM-DD`. */
  min?: string;
  max?: string;
  /** Names the control for screen readers. */
  label?: string;
  /** How the day is written. The browser's own by default. */
  locale?: string;
}) {
  const today = isoDay(new Date());
  const shift = (days: number) => {
    const date = dayOf(value);
    date.setDate(date.getDate() + days);
    onChange(isoDay(date));
  };
  const written = dayOf(value).toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(value.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}),
  });
  const arrow = iconClassesOf("quiet", "medium");
  return (
    <fieldset className="m-0 flex min-w-0 items-center gap-2 border-0 p-0">
      <legend className="sr-only">{label}</legend>
      <button
        type="button"
        className={arrow}
        aria-label="The day before"
        disabled={min !== undefined && value <= min}
        onClick={() => shift(-1)}
      >
        <ChevronLeft aria-hidden="true" size={16} />
      </button>
      <span className="min-w-0 truncate font-semibold" aria-live="polite">
        {value === today ? `Today, ${written}` : written}
      </span>
      <button
        type="button"
        className={arrow}
        aria-label="The day after"
        disabled={max !== undefined && value >= max}
        onClick={() => shift(1)}
      >
        <ChevronRight aria-hidden="true" size={16} />
      </button>
      {value !== today ? (
        <button
          type="button"
          className="h-8 rounded-control px-2 font-medium text-action hover:bg-action-soft"
          onClick={() => onChange(today)}
        >
          Today
        </button>
      ) : null}
    </fieldset>
  );
}
