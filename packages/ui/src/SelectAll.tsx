import { useEffect, useRef } from "react";

/** Whether every one of a set is selected, none, or some ("mixed"). */
export type SelectionState = boolean | "mixed";

/** The state of a checkbox that selects `all` things when `some` of them are selected. */
export const selectionState = (some: number, all: number): SelectionState =>
  some === 0 || all === 0 ? false : some >= all ? true : "mixed";

/**
 * The checkbox that selects every row of a list, or of one part of it (#752): checked when all
 * are selected, empty when none is, and mixed when some are. A click on a mixed box selects all; on
 * a checked one, none. The mixed state is the native `indeterminate`, and is said to a screen
 * reader as `aria-checked="mixed"`. Space works as on any checkbox.
 *
 * Every list that selects many rows uses it: the console's tables (`DataTable`), the tenant apps'
 * grid (`Grid`), and the drafts on Deploy, for all of them and for each kind.
 */
export function SelectAll({
  checked,
  onChange,
  label,
  tabIndex,
  disabled,
  className = "",
}: {
  checked: SelectionState;
  /** `true`: select all of them. `false`: select none. */
  onChange: (all: boolean) => void;
  /** What it does, for a screen reader: "Select all 6", "Select all models". */
  label: string;
  /** -1 in a grid, where the arrow keys move between cells. */
  tabIndex?: number;
  disabled?: boolean;
  className?: string;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = checked === "mixed";
  }, [checked]);
  return (
    <input
      ref={box}
      type="checkbox"
      aria-label={label}
      aria-checked={checked === "mixed" ? "mixed" : undefined}
      checked={checked === true}
      {...(tabIndex === undefined ? {} : { tabIndex })}
      {...(disabled === undefined ? {} : { disabled })}
      onChange={() => onChange(checked !== true)}
      className={`size-4 shrink-0 accent-(--vx-action) ${className}`}
    />
  );
}
