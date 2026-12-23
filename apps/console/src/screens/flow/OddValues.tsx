import { type OddValue, oddPlace } from "@volvel/manifest";
import { Button } from "@volvel/ui";
import { useRef } from "react";
import { HEADING } from "./StepDrawer.tsx";

/**
 * The values of a step that are of the wrong kind, as they are in the draft. The code tools and
 * the API can save one, and no field of the editor can show it. Each stays in the draft until
 * the person gives its field a value, or removes it here.
 */
export function OddValues({
  values,
  onRemove,
}: {
  values: readonly OddValue[];
  /** Left out where the flow is only read. */
  onRemove?: ((at: readonly string[]) => void) | undefined;
}) {
  const whole = values.some((one) => one.at.length === 0);
  const box = useRef<HTMLElement>(null);
  const remove = (at: readonly string[]) => {
    const drawer = box.current?.parentElement;
    onRemove?.(at);
    // The button goes away with its row: the keyboard goes on from the next one, or the next field.
    requestAnimationFrame(() =>
      drawer
        ?.querySelector<HTMLElement>(
          "[data-odd] button, [data-section] :is(input, textarea, button, [contenteditable=true])",
        )
        ?.focus(),
    );
  };
  return (
    <section
      ref={box}
      data-odd=""
      aria-label="Values that cannot be used"
      className="flex min-w-0 flex-col gap-2"
    >
      <h3 className={HEADING}>Values that cannot be used</h3>
      <p className="m-0 text-meta text-ink-muted">
        {!onRemove
          ? "The draft has these values, and a run cannot use them."
          : whole
            ? "The editor cannot read this step. Remove the step, and add a new one in its place."
            : "The draft keeps each value until you fill in its field or remove the value."}
      </p>
      <ul className="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
        {values.map((one) => {
          const place = oddPlace(one.at);
          return (
            <li
              key={one.at.join("/")}
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-panel border border-line px-3 py-2"
            >
              <span className="text-body-sm text-ink-muted">{place}</span>
              <code className="max-h-32 min-w-0 flex-1 overflow-y-auto break-all font-mono text-body-sm text-ink">
                {JSON.stringify(one.value)}
              </code>
              {/* A whole step that cannot be read is removed as a step. */}
              {onRemove && one.at.length > 0 ? (
                <Button
                  size="small"
                  variant="quiet"
                  aria-label={`Remove the value of ${place}`}
                  onClick={() => remove(one.at)}
                >
                  Remove
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
