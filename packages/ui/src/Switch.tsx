import { Switch as Base } from "@base-ui/react/switch";
import type { ReactNode } from "react";

/**
 * The boards' pill toggle: an on-or-off setting that takes effect as it is
 * pressed ("Full width", "Stored in cents"). The label sits before it, so the
 * whole row reads as one line, and can be pressed too. Use a checkbox for a
 * choice that is made with a form's Save.
 *
 * One rule for every row (#729): the switch is centered on the label's line, not on the label
 * and its hint together, so a row with a hint and a row without one put the switch at the same
 * height beside the words. The knob is centered in its track, off and on, and moves sideways only.
 */
export function Switch({
  label,
  hint,
  checked,
  onChange,
  disabled,
  name,
  labelHidden = false,
}: {
  label: ReactNode;
  /** A line under the label that says what on means. */
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
  /** The label names it for screen readers only, for a row that already says what it is. */
  labelHidden?: boolean;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the switch is the control, inside it
    <label className="flex cursor-pointer items-start justify-between gap-3 has-[:disabled]:cursor-default has-[:disabled]:opacity-60">
      <span className={labelHidden ? "sr-only" : "flex min-w-0 flex-col"}>
        <span className="text-body-sm text-ink">{label}</span>
        {hint ? <span className="text-meta text-ink-muted">{hint}</span> : null}
      </span>
      {/* One label line high, the switch centered in it: on the label's line, at any type scale. */}
      <span
        data-switch-line=""
        className={`flex shrink-0 items-center ${labelHidden ? "" : "h-(--text-body-sm--line-height)"}`}
      >
        <Base.Root
          checked={checked}
          {...(disabled === undefined ? {} : { disabled })}
          {...(name === undefined ? {} : { name })}
          onCheckedChange={(next: boolean) => onChange(next)}
          className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-line-strong bg-raised transition-colors motion-fast data-[checked]:border-transparent data-[checked]:bg-action"
        >
          {/* Centered on y by the track (`items-center`), moved on x alone. */}
          <Base.Thumb className="block size-3.5 translate-x-0.5 rounded-full bg-ink-muted transition-transform motion-fast data-[checked]:translate-x-[18px] data-[checked]:bg-action-ink forced-color-adjust-none forced-colors:bg-[ButtonText] forced-colors:data-[checked]:bg-[Highlight]" />
        </Base.Root>
      </span>
    </label>
  );
}
