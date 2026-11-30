import { createContext, type KeyboardEvent, useContext, useRef } from "react";
import { createPortal } from "react-dom";

/** Where an INPUT section's heading keeps the "Fields · Expression" switch of the input below it. */
export const InputHeading = createContext<HTMLElement | null>(null);

/**
 * How a step's input is given, "Fields · Expression", on the INPUT section's heading as board 8
 * draws it. Outside a drawer (a test, another screen) it is drawn where it is put.
 */
export function InputModeSwitch<T extends string>({
  value,
  options,
  onChange,
  label = "How the input is given",
  here = false,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  label?: string;
  /** Drawn where it is put, not on the heading: a For each's "Each item gets". */
  here?: boolean;
}) {
  const heading = useContext(InputHeading);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.max(
    0,
    options.findIndex((one) => one.value === value),
  );
  const move = (event: KeyboardEvent<HTMLElement>) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = (at + step + options.length) % options.length;
    const option = options[next];
    if (!option) return;
    onChange(option.value);
    buttons.current[next]?.focus();
  };
  const group = (
    <span
      role="radiogroup"
      aria-label={label}
      onKeyDown={move}
      className="inline-flex flex-wrap items-baseline gap-x-1.5 text-meta"
    >
      {options.map((option, index) => (
        <span key={option.value} className="inline-flex items-baseline gap-x-1.5">
          {index > 0 ? (
            <span aria-hidden="true" className="text-ink-subtle">
              ·
            </span>
          ) : null}
          {/* biome-ignore lint/a11y/useSemanticElements: a word to choose, drawn as text on the heading */}
          <button
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={option.value === value}
            tabIndex={option.value === value ? 0 : -1}
            onClick={() => {
              if (option.value !== value) onChange(option.value);
            }}
            className={`cursor-pointer rounded-inner bg-transparent p-0 underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring ${
              option.value === value
                ? "text-ink underline decoration-1"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            {option.label}
          </button>
        </span>
      ))}
    </span>
  );
  return heading && !here ? createPortal(group, heading) : group;
}
