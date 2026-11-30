import { ComboboxField, type Option, SegmentedControl, Toggletip } from "@volvel/ui";
import type { ReactNode } from "react";
import { CelField, useAnswer } from "./CelField.tsx";
import { HEADING } from "./FlowInspector.tsx";
import { ChildInput, type ChildState, InputBoxes, SubflowRuns } from "./FlowStepRunFlow.tsx";
import { type PickableNode, RowMeta } from "./FlowSteps.tsx";

/**
 * The For each step's drawer (board 10): RUNS a script or a flow (one flow, or one each item
 * names from a list), INPUT the list and what each item is handed. How many run at once, and
 * whether a failed item stops the others, are in its Options row (`flow/StepOptions.tsx`).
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

/**
 * The change that makes a For each run a script, a flow, or a flow the data chooses. Items, and
 * what each item is handed, stay; it is one change, so one Undo brings back what it cleared.
 */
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

/** The scripts are still being read, or could not be (POLISH-001). */
export type ScriptsState = { loading: true } | { failed: string } | undefined;

/** RUNS of a For each: a script or a flow, which one, and the way to it. */
export function ForeachRuns({
  node,
  scripts,
  scriptsState,
  onRetryScripts,
  flows,
  child,
  link,
  scriptNote,
  onChange,
}: {
  node: Settings;
  scripts: Option[];
  scriptsState?: ScriptsState;
  onRetryScripts?: (() => void) | undefined;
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
      {/* The two segments share the box's width, as the board draws them. */}
      <div className="min-w-0 [&>fieldset]:flex [&>fieldset]:w-full [&_label]:flex-1">
        <SegmentedControl
          label="What it runs for each item"
          value={what === "script" ? "script" : "flow"}
          options={[
            { value: "script", label: "A script" },
            { value: "flow", label: "A flow" },
          ]}
          onChange={(to) => {
            if (to !== (what === "script" ? "script" : "flow")) onChange(switchRuns(node, to));
          }}
        />
      </div>
      {what === "script" ? (
        <>
          <ComboboxField
            field="script"
            label="Script"
            options={scripts}
            value={(node.script as string | undefined) || undefined}
            placeholder="Choose a script"
            empty={scripts.length === 0 ? "This workspace has no scripts yet." : "Nothing matches."}
            // With none, it is marked without words: they are said once, in the box under RUNS.
            {...(node.script ? {} : { error: "" })}
            onChange={(script) => onChange({ script })}
          />
          {scriptsState && "loading" in scriptsState ? (
            <p className="m-0 text-meta text-ink-muted" role="status">
              Reading the scripts…
            </p>
          ) : scriptsState && "failed" in scriptsState ? (
            <p className="m-0 break-words text-meta text-danger" role="alert">
              The scripts could not be read. {scriptsState.failed}{" "}
              {onRetryScripts ? (
                <button
                  type="button"
                  onClick={onRetryScripts}
                  className="cursor-pointer bg-transparent p-0 text-action underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  Try again
                </button>
              ) : null}
            </p>
          ) : null}
          {scriptNote}
        </>
      ) : (
        // The same choice as a Run a flow step's: always one flow, or the one each item names.
        <SubflowRuns
          node={node}
          options={flows}
          child={child}
          link={link}
          chosenFrom="item.flow"
          onChange={onChange}
        />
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

/** What Items is, after its name: a list, and needed. */
const LIST = { type: "array" };

/**
 * INPUT of a For each: the list, and what each item is handed. How many at once and what a failed
 * item does are its Options (`flow/StepOptions.tsx`).
 */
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
  onChange: (change: Settings, how?: { alone: true }) => void;
}) {
  const items = (node.items as string | undefined) ?? "";
  const what = runsWhat(node);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <CelField
          name="items"
          field="items"
          label="Items"
          mono
          meta={<RowMeta property={LIST} required />}
          expect="list"
          required
          preview={false}
          value={items}
          placeholder="A list"
          hint={`A list of at most ${MAX_ITEMS} items.`}
          onChange={(next) => onChange({ items: next })}
        />
        {items.trim() !== "" ? <ItemsCount items={items} /> : null}
      </div>
      {what === "script" && !node.script ? (
        <p className="m-0 text-meta text-ink-muted">
          Choose a script to map each item onto what it takes.
        </p>
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <h4 className={`m-0 ${HEADING}`}>Each item gets</h4>
            {/* What item and index are is an ⓘ, not a paragraph under the field. */}
            <Toggletip label="About item and index" title="Each item gets">
              Here <code className="font-mono text-code-sm">item</code> is one entry of Items, and{" "}
              <code className="font-mono text-code-sm">index</code> its place, from 0.
            </Toggletip>
          </div>
          {what === "script" ? (
            <InputBoxes
              schema={spec?.input}
              input={node.input as string | undefined}
              onChange={(input, how) => onChange({ input }, how)}
              itself
              here
              items={items}
              whose={spec ? spec.path : "The script"}
            />
          ) : (
            <ChildInput
              node={node}
              child={child}
              itself
              onChange={(input, how) => onChange({ input }, how)}
            />
          )}
        </div>
      )}
    </div>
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
