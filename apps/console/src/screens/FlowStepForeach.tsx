import {
  CheckboxField,
  ComboboxField,
  NumberField,
  type Option,
  SegmentedControl,
} from "@volvel/ui";
import type { ReactNode } from "react";
import { CelField, useAnswer } from "./CelField.tsx";
import { HEADING } from "./FlowInspector.tsx";
import {
  ChildFlowNote,
  ChildInput,
  type ChildState,
  ChosenFlow,
  FlowPick,
  InputBoxes,
} from "./FlowStepRunFlow.tsx";
import type { PickableNode } from "./FlowSteps.tsx";

/**
 * The For each step's panel: what it runs for each item (a script, a flow, or a flow the item
 * chooses from a list), the list, what each item is handed, how many run at once, and whether a
 * failed item stops the others.
 */

type Settings = Record<string, unknown>;

/** The most items a For each goes through, as the engine allows. */
export const MAX_ITEMS = 1000;
/** The most items that run at once, as the console offers. */
export const MAX_AT_ONCE = 20;

export type ForeachRunsWhat = "script" | "flow" | "chosen";

/** What a For each runs, from its settings. */
export const runsWhat = (node: Settings): ForeachRunsWhat =>
  node.flowFrom !== undefined ? "chosen" : node.flow !== undefined ? "flow" : "script";

/** The change that makes a For each run a script, a flow, or a flow the data chooses. */
export function switchRuns(node: Settings, to: ForeachRunsWhat): Settings {
  const named = (node.flow as string | undefined) || (node.allow as string[] | undefined)?.[0];
  if (to === "script")
    return { script: undefined, flow: undefined, flowFrom: undefined, allow: undefined };
  if (to === "flow")
    return {
      script: undefined,
      with: undefined,
      flow: named ?? "",
      flowFrom: undefined,
      allow: undefined,
    };
  return {
    script: undefined,
    with: undefined,
    flow: undefined,
    flowFrom: "item.flow",
    allow: named ? [named] : [],
  };
}

/** RUNS of a For each: what it runs for each item, and the way to it. */
export function ForeachRuns({
  node,
  scripts,
  flows,
  child,
  link,
  scriptNote,
  onChange,
}: {
  node: Settings;
  scripts: Option[];
  flows: Option[];
  child: ChildState;
  link: string;
  /** What is said of the chosen script, with the way to it. */
  scriptNote: ReactNode;
  onChange: (change: Settings) => void;
}) {
  const what = runsWhat(node);
  return (
    <>
      <SegmentedControl
        label="What it runs for each item"
        value={what}
        options={[
          { value: "script", label: "A script" },
          { value: "flow", label: "A flow" },
          { value: "chosen", label: "Chosen by the data, from a list" },
        ]}
        onChange={(to) => onChange(switchRuns(node, to))}
      />
      {what === "script" ? (
        <>
          <ComboboxField
            field="script"
            label="Script"
            options={scripts}
            value={(node.script as string | undefined) || undefined}
            placeholder="Choose a script"
            onChange={(script) => onChange({ script })}
          />
          {scriptNote}
        </>
      ) : what === "flow" ? (
        <>
          <FlowPick
            value={node.flow as string | undefined}
            options={flows}
            onChange={(flow) => onChange({ flow: flow ?? "" })}
          />
          <ChildFlowNote child={child} link={link} />
        </>
      ) : (
        <ChosenFlow node={node} options={flows} onChange={onChange} />
      )}
    </>
  );
}

/** How many items the list held in the run under the editor. */
function ItemsCount({ items }: { items: string }) {
  const answer = useAnswer(items, undefined);
  if (!answer || !("value" in answer) || answer.error) return null;
  const value = answer.value;
  if (!Array.isArray(value)) return null;
  const over = value.length > MAX_ITEMS;
  return (
    <p className={`m-0 text-meta ${over ? "text-danger" : "text-ink-muted"}`} role="status">
      {value.length === 0
        ? "An empty list in this run: nothing runs, and the step gives []."
        : over
          ? `${value.length} items in this run: more than ${MAX_ITEMS}, so the step would fail.`
          : `${value.length} item${value.length === 1 ? "" : "s"} in this run.`}
    </p>
  );
}

/** INPUT of a For each: the list, what each item is handed, how many at once, and on failure. */
export function ForeachInput({
  node,
  spec,
  child,
  onChange,
}: {
  node: Settings;
  /** The script it runs, when it runs one that is known. */
  spec: PickableNode | undefined;
  child: ChildState;
  onChange: (change: Settings) => void;
}) {
  const items = (node.items as string | undefined) ?? "";
  const what = runsWhat(node);
  const concurrency = node.concurrency as number | undefined;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <CelField
          name="items"
          field="items"
          label="Items"
          expect="list"
          required
          preview={false}
          value={items}
          placeholder="A list"
          hint={`An expression that gives a list, of at most ${MAX_ITEMS} items.`}
          onChange={(next) => onChange({ items: next })}
        />
        {items.trim() !== "" ? <ItemsCount items={items} /> : null}
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <h4 className={`m-0 ${HEADING}`}>Each item gets</h4>
        <p className="m-0 text-meta text-ink-muted">
          Here <code className="font-mono text-code-sm">item</code> is one entry of Items, and{" "}
          <code className="font-mono text-code-sm">index</code> its place, from 0.
        </p>
        {what === "script" ? (
          <InputBoxes
            schema={spec?.input}
            input={node.input as string | undefined}
            onChange={(input) => onChange({ input })}
            itself
            items={items}
            whose={spec ? spec.path : "The script"}
          />
        ) : (
          <ChildInput node={node} child={child} itself onChange={(input) => onChange({ input })} />
        )}
      </div>
      <NumberField
        name="concurrency"
        label="How many at once (optional)"
        value={concurrency}
        min={1}
        max={MAX_AT_ONCE}
        step={1}
        required={false}
        hint={`From 1 to ${MAX_AT_ONCE}. Left empty, one at a time.`}
        {...(typeof concurrency === "number" && (concurrency < 1 || concurrency > MAX_AT_ONCE)
          ? { error: `Choose a number from 1 to ${MAX_AT_ONCE}.` }
          : {})}
        onChange={(next) => onChange({ concurrency: next })}
      />
      <CheckboxField
        name="continueOnError"
        label="Keep going when an item fails"
        hint="A failed item gives { error: { message } } in the list, and the step still succeeds."
        checked={node.continueOnError === true}
        onChange={(checked) => onChange({ continueOnError: checked ? true : undefined })}
      />
    </div>
  );
}

/** What THEN says of a For each's output, beside what it is typed as. */
export function ForeachGivesWords({ node }: { node: Settings }) {
  return (
    <p className="m-0 break-words text-meta text-ink-muted">
      A list with what each item gave, in the order of the items.
      {node.continueOnError === true
        ? " An item that failed is { error: { message } } in the list."
        : ""}
    </p>
  );
}

/** What IF IT FAILS says of a For each. */
export function ForeachFailsWords({ node }: { node: Settings }) {
  return (
    <p className="m-0 break-words text-meta text-ink-muted">
      {node.continueOnError === true
        ? "Failed items are in the list, not failures of the step. The step fails only when its items cannot be worked out, or there are more than 1000."
        : "The first item to fail fails the step, and the items still running are stopped."}
    </p>
  );
}
