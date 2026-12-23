import { MoneyField, NumberField } from "@volvel/ui";
import { keptNumber, shownNumber, type ValueFormat } from "@volvel/widgets";

/**
 * A number that is typed as its column is shown ("100" for $100.00, "25" for 25%), and handed on
 * as the column keeps it (10000, 0.25). With no format it is a plain number.
 */
export function ShownNumberField({
  format,
  value,
  onChange,
  ...shared
}: {
  name: string;
  label: string;
  required?: boolean;
  error?: string | undefined;
  format: ValueFormat | undefined;
  /** The number as the column keeps it. */
  value: number | undefined;
  onChange: (kept: number | undefined) => void;
}) {
  if (format?.style === "currency") {
    return (
      <MoneyField
        {...shared}
        value={value}
        {...(format.currency ? { currency: format.currency } : {})}
        minorUnits={format.minorUnits === true}
        // Text that is not an amount yet is said at the field, and nothing is handed on.
        onChange={(next, wrong) => wrong === undefined && onChange(next)}
      />
    );
  }
  return (
    <NumberField
      {...shared}
      label={format?.style === "percent" ? `${shared.label} (%)` : shared.label}
      value={value === undefined ? undefined : shownNumber(value, format)}
      onChange={(next) => onChange(next === undefined ? undefined : keptNumber(next, format))}
    />
  );
}
