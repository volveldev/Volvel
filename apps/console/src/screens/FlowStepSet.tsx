import { type NamedRow, NamedRows, ResultTag, useMapRows } from "./FlowRows.tsx";
import type { RefusedNames } from "./flow/refusedNames.ts";

/**
 * The Set values step's panel: rows of a name and the expression it is worked out from, each with
 * what it gives. A later step reads a value as `<step>.<name>`, so a name is a word an expression
 * can read: lowercase letters, digits and underscores, from a letter, as step names are.
 */

/** The most values a Set step works out. */
export const MAX_SET_VALUES = 50;

/** A name an expression reads as `<step>.<name>`. */
export const VALUE_NAME = /^[a-z][a-z0-9_]*$/;
/** A name CEL can read after a dot at all, whatever its case. */
const READABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A typed name as a value's name: lowercase, with anything else an underscore, as the form designer does. */
export const valueName = (typed: string) => typed.toLowerCase().replace(/[^a-z0-9_]/g, "_");

/** Why a value's name cannot be used, or nothing. A name kept from before that is not a word is said under the row, not refused. */
export function setNameProblem(
  rows: readonly NamedRow[],
  at: number,
  /** The name each row is stored under: the row that asks for another's is the one refused. */
  stored?: readonly string[],
): string | undefined {
  const name = rows[at]?.name ?? "";
  if (name.trim() === "") return "A name is needed.";
  if (stored ? stored[at] !== name : rows.some((row, other) => other < at && row.name === name))
    return `The name "${name}" is used twice. Each needs its own.`;
  return undefined;
}

/** How a later step reads a value: `calc.total`, or `calc['my-total']` for a name that is not a word. */
export const readAs = (step: string, name: string) =>
  READABLE.test(name)
    ? `${step}.${name}`
    : `${step}['${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}']`;

const freshName = (rows: readonly NamedRow[]) => {
  let n = rows.length + 1;
  while (rows.some((row) => row.name === `value_${n}`)) n++;
  return `value_${n}`;
};

/** INPUT of a Set step: the values, each a name, an expression and what it gives. */
export function SetValues({
  step,
  values,
  refused,
  onChange,
}: {
  /** The step's name: what later steps read the values under. */
  step: string;
  values: Record<string, string>;
  refused?: RefusedNames | undefined;
  onChange: (values: Record<string, string>, refused: RefusedNames) => void;
}) {
  const [rows, setRows, stored] = useMapRows(values, onChange, undefined, refused);
  const field = (at: number) => `values/${stored[at]}`;
  return (
    <NamedRows
      rows={rows}
      onChange={setRows}
      listLabel="Values"
      itemWord="value"
      addLabel="Value"
      max={MAX_SET_VALUES}
      fewest={1}
      nameProblem={(list, at) => {
        const problem = setNameProblem(list, at, stored);
        return problem && `${problem} Until then, this value is saved as "${stored[at]}".`;
      }}
      normalise={valueName}
      fresh={(list) => ({ name: freshName(list), value: "" })}
      expressionOf={(_, at) => ({ field: field(at), label: "Worked out from" })}
      meta={(row, at) => <ResultTag value={row.value} field={field(at)} />}
      below={(row) =>
        row.name !== "" && !VALUE_NAME.test(row.name) ? (
          <p className="m-0 break-words text-meta text-attention">
            "{row.name}" is not a plain name, so later steps read it as{" "}
            <code className="font-mono text-code-sm">{readAs(step, row.name)}</code>. Typing in the
            name makes it one.
          </p>
        ) : null
      }
      empty="No values. Add one to name a value later steps read."
      unfinished="This value has no expression yet. Choose what it is worked out from, or remove it."
      notes={
        <p className="m-0 break-words text-meta text-ink-muted">
          Later steps read these as{" "}
          <code className="font-mono text-code-sm">
            {step}.{"<name>"}
          </code>
          . Names are lowercase letters, digits and underscores.
        </p>
      }
    />
  );
}
