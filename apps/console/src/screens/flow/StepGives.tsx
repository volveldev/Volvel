import { type JsonSchema, stepOutputSchema } from "@volvel/manifest";
import { orderedProperties } from "@volvel/widgets/schema-order";
import { useContext, useMemo } from "react";
import { contextFromContracts, sampleText } from "../../kit/celScope.ts";
import { useFlowContracts } from "../../kit/flowContracts.ts";
import { FlowScopeContext } from "../FlowScope.tsx";
import { type InputProperty, typeWords } from "../FlowSteps.tsx";
import { DrawerRows } from "./StepDrawer.tsx";
import { usedBy } from "./usedBy.ts";

type Settings = Record<string, unknown> & { type: string };

/** The names of what a step gives, when its output is typed as an object: for the sentence. */
export function givesNames(schema: JsonSchema | undefined): string[] | undefined {
  const properties = (schema as { properties?: Record<string, unknown> } | undefined)?.properties;
  return properties ? Object.keys(properties) : undefined;
}

/** A list's type in words, with what each entry is when that is typed: "list of object". */
export function listWords(items: unknown): string {
  const each = items && typeof items === "object" ? typeWords(items as InputProperty) : "any";
  return each === "any" ? "list" : `list of ${each}`;
}

/** "used by route and place". */
const usedWords = (steps: readonly string[] | undefined) =>
  steps && steps.length > 0 ? `used by ${steps.join(", ")}` : undefined;

/**
 * GIVES (board 8, §5): one row for each field the step gives, with its type, the value it held in
 * the last run when there was one, and the steps that read it. Without a run, the types only.
 * The output's type comes from the step's schema, as the typed scope reads it.
 */
export function GivesRows({
  root,
  id,
  node,
  nodes,
  source,
  untyped,
}: {
  root: string;
  id: string;
  node: Settings;
  /** Every step of the flow, to find which read this one. */
  nodes: Record<string, Record<string, unknown>>;
  /** Where the types come from, in words: "the script's return type". */
  source: string;
  /** Said when what it gives is not declared. Without it, a step that declares nothing has no GIVES. */
  untyped?: string | undefined;
}) {
  const contracts = useFlowContracts(root);
  const shared = useContext(FlowScopeContext);
  const schema = useMemo(() => {
    try {
      return stepOutputSchema(node as never, contextFromContracts(contracts.data));
    } catch {
      return undefined;
    }
  }, [node, contracts.data]);
  const used = useMemo(() => usedBy(id, nodes), [id, nodes]);
  const sample = shared?.samples?.steps[id];
  const from = shared?.samples?.from;
  if (contracts.loading && !contracts.data) {
    return (
      <p className="m-0 text-meta text-ink-muted" role="status">
        Reading what it gives…
      </p>
    );
  }
  if (contracts.error && !contracts.data) {
    return (
      <p className="m-0 text-meta text-danger" role="alert">
        Could not read what it gives. {contracts.error.message}{" "}
        <button
          type="button"
          onClick={() => void contracts.reload()}
          className="cursor-pointer bg-transparent p-0 text-action underline underline-offset-2"
        >
          Try again
        </button>
      </p>
    );
  }
  const typed = schema as (JsonSchema & { type?: unknown; properties?: unknown }) | undefined;
  const list = typed?.type === "array";
  const fields =
    typed?.properties && typeof typed.properties === "object"
      ? orderedProperties<InputProperty>(
          typed as { properties: Record<string, InputProperty>; required?: string[] },
        )
      : [];
  if (fields.length === 0 && !list) {
    return untyped ? <p className="m-0 text-meta text-ink-muted">{untyped}</p> : null;
  }
  const value = (field: string): string | undefined => {
    if (sample === undefined || sample === null || typeof sample !== "object") return undefined;
    const held = (sample as Record<string, unknown>)[field];
    return held === undefined ? undefined : sampleText(held, 32);
  };
  return (
    <>
      <DrawerRows label="What it gives">
        {list ? (
          <GivesRow
            name="(list)"
            type={listWords(typed?.items)}
            sample={Array.isArray(sample) ? `${sample.length} entries` : undefined}
            used={usedWords(used.get(""))}
            note={
              node.continueOnError === true
                ? "one entry per item, in order; a failed one is { error: { message } }"
                : "one entry per item, in order"
            }
          />
        ) : (
          fields.map(([name, property]) => (
            <GivesRow
              key={name}
              name={name}
              type={typeWords(property)}
              sample={value(name)}
              used={usedWords(used.get(name))}
            />
          ))
        )}
      </DrawerRows>
      <p className="m-0 text-meta text-ink-muted">
        {sample !== undefined && from
          ? `From ${source}. Samples are from ${from}.`
          : `From ${source}. Run a test to see samples.`}
      </p>
    </>
  );
}

export function GivesRow({
  name,
  type,
  sample,
  used,
  note,
}: {
  name: string;
  type: string;
  sample: string | undefined;
  used: string | undefined;
  note?: string;
}) {
  return (
    <div
      data-gives={name}
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
    >
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="break-all font-mono text-code text-ink">{name}</span>
        <span className="rounded-inner border border-line px-1 font-mono text-meta text-ink-muted">
          {type}
        </span>
      </span>
      <span className="ml-auto flex min-w-0 flex-col items-end text-right">
        {sample !== undefined ? (
          <span className="max-w-full break-all font-mono text-code-sm text-ink">{sample}</span>
        ) : note ? (
          <span className="font-mono text-code-sm text-ink-muted">{note}</span>
        ) : null}
        {used ? <span className="text-meta text-ink-muted">{used}</span> : null}
      </span>
    </div>
  );
}
