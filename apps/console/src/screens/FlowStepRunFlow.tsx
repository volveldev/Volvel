import { schemaToScopeType, stepOutputSchema } from "@volvel/manifest";
import { Button, ComboboxField, MultiSelectField, type Option, SegmentedControl } from "@volvel/ui";
import { useMemo, useState } from "react";
import { contextFromContracts, describeType } from "../kit/celScope.ts";
import { type FlowContracts, useFlowContracts } from "../kit/flowContracts.ts";
import { Link, TEXT_LINK } from "../router.tsx";
import { CelField } from "./CelField.tsx";
import { fieldsOfWhole, kindOf, type PickableNode, RowMeta, wholeOf } from "./FlowSteps.tsx";

/**
 * What Run a flow and For each share: choosing the flow (always the same one, or chosen by the
 * data from a list), what that flow takes as one box per field of its manual start, and what it
 * gives. The child's start and output come from the workspace's flow contracts, drafts included.
 */

type Settings = Record<string, unknown>;
type ChildContract = FlowContracts["flows"][number];

/** How much is known of the flow a step runs. */
export type ChildState =
  | { state: "none" }
  | { state: "loading"; path: string }
  | { state: "failed"; path: string; message: string; retry: () => void }
  | { state: "missing"; path: string }
  | { state: "ready"; path: string; flow: ChildContract; manualStarts: number };

/** The flow a step names, as the contracts know it. */
export function useChildFlow(root: string, path: string | undefined): ChildState {
  const contracts = useFlowContracts(path ? root : null);
  if (!path) return { state: "none" };
  if (contracts.error && !contracts.data)
    return {
      state: "failed",
      path,
      message: contracts.error.message,
      retry: () => void contracts.reload(),
    };
  if (!contracts.data) return { state: "loading", path };
  const flow = (contracts.data.flows ?? []).find((one) => one.path === path);
  if (!flow) return { state: "missing", path };
  return {
    state: "ready",
    path,
    flow,
    manualStarts: flow.starts.filter((one) => one === "manual").length,
  };
}

/** What is wrong with the flow a step runs, as the flow's problems list says it. */
export function childFlowProblems(
  id: string,
  node: Settings,
  flows: ReadonlyMap<string, { starts: string[] }> | undefined,
): { message: string; field: string }[] {
  if (!flows || (node.type !== "subflow" && node.type !== "foreach")) return [];
  if (node.flowFrom !== undefined) {
    return ((node.allow as string[] | undefined) ?? [])
      .filter((path) => flows.has(path) && !flows.get(path)?.starts.includes("manual"))
      .map((path) => ({
        message: `${id} may start ${path}, which has no manual start, so it cannot be started from another flow.`,
        field: "allow",
      }));
  }
  const path = typeof node.flow === "string" ? node.flow : "";
  if (!path) return [];
  const child = flows.get(path);
  if (!child)
    return [
      {
        message: `${id} runs ${path}, which is not a flow of this workspace. It may have been removed.`,
        field: "flow",
      },
    ];
  if (!child.starts.includes("manual"))
    return [
      {
        message: `${id} runs ${path}, which has no manual start, so it cannot be started from another flow.`,
        field: "flow",
      },
    ];
  return [];
}

/** What is said under the chosen flow: what it is, and anything that stops it being started. */
export function ChildFlowNote({ child, link }: { child: ChildState; link: string }) {
  if (child.state === "none") return null;
  const name = <span className="break-all font-mono">{child.path}</span>;
  const open = (
    <Link to={`${link}/flows/edit/${child.path}`} className={TEXT_LINK}>
      Open flow
    </Link>
  );
  if (child.state === "loading")
    return (
      <p className="m-0 text-meta text-ink-muted" role="status">
        Reading what {name} takes…
      </p>
    );
  if (child.state === "failed")
    return (
      <p className="m-0 break-words text-meta text-danger" role="alert">
        Could not read the workspace's flows, so what {name} takes is not known. {child.message}{" "}
        <button
          type="button"
          onClick={child.retry}
          className="cursor-pointer bg-transparent p-0 text-action underline underline-offset-2"
        >
          Try again
        </button>
      </p>
    );
  if (child.state === "missing")
    return (
      <p className="m-0 break-words text-meta text-danger" role="alert">
        {name} is not a flow of this workspace. It may have been removed. Choose another flow.
      </p>
    );
  const { flow, manualStarts } = child;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-meta text-ink-muted">
      {flow.description ? <p className="m-0 break-words text-ink">{flow.description}</p> : null}
      {flow.draft && !flow.deployed ? (
        <p className="m-0">It is a draft, not yet deployed: deploy it before this step runs.</p>
      ) : null}
      {manualStarts === 0 ? (
        <p className="m-0 break-words text-danger" role="alert">
          {name} has no manual start, so it cannot be started from another flow. Add a "By hand"
          start to it.
        </p>
      ) : manualStarts > 1 ? (
        <p className="m-0 break-words">
          {name} has {manualStarts} manual starts. The first of them is the one started, and what it
          takes is what is listed here.
        </p>
      ) : null}
      <p className="m-0">{open}</p>
    </div>
  );
}

/** The one flow a step runs, from the workspace's flows, drafts included. */
export function FlowPick({
  value,
  options,
  label = "Flow",
  onChange,
}: {
  value: string | undefined;
  options: Option[];
  label?: string;
  onChange: (flow: string | undefined) => void;
}) {
  return (
    <ComboboxField
      field="flow"
      label={label}
      options={options}
      value={value || undefined}
      placeholder="Choose a flow"
      empty="This workspace has no other flows yet."
      onChange={onChange}
    />
  );
}

/** A flow chosen by the data: the expression that gives its path, and the list it must be one of. */
export function ChosenFlow({
  node,
  options,
  onChange,
}: {
  node: Settings;
  options: Option[];
  onChange: (change: Settings) => void;
}) {
  return (
    <>
      <CelField
        name="flowFrom"
        field="flowFrom"
        label="The flow's path"
        expect="string"
        required
        value={(node.flowFrom as string | undefined) ?? ""}
        items={node.type === "foreach" ? (node.items as string | undefined) : undefined}
        hint="An expression that gives text: one of the flows below, or the step fails."
        onChange={(flowFrom) => onChange({ flowFrom })}
      />
      <div data-field="allow" className="min-w-0">
        <MultiSelectField
          label="Flows it may start"
          options={options}
          value={(node.allow as string[] | undefined) ?? []}
          empty="This workspace has no other flows yet."
          hint="Nothing outside this list is ever started, whatever the data says. The order does not matter."
          onChange={(allow) => onChange({ allow })}
        />
      </div>
    </>
  );
}

/** RUNS of a Run a flow step: which flow, and the way to it. */
export function SubflowRuns({
  node,
  options,
  child,
  link,
  onChange,
}: {
  node: Settings;
  options: Option[];
  child: ChildState;
  link: string;
  onChange: (change: Settings) => void;
}) {
  const chosen = node.flowFrom !== undefined;
  return (
    <>
      <SegmentedControl
        label="Which flow"
        value={chosen ? "chosen" : "named"}
        options={[
          { value: "named", label: "Always the same one" },
          { value: "chosen", label: "Chosen by the data, from a list" },
        ]}
        onChange={(which) =>
          onChange(
            which === "chosen"
              ? {
                  flow: undefined,
                  flowFrom: "trigger.flow",
                  allow: node.flow ? [node.flow as string] : [],
                }
              : {
                  flow: (node.allow as string[] | undefined)?.[0] ?? "",
                  flowFrom: undefined,
                  allow: undefined,
                },
          )
        }
      />
      {chosen ? (
        <ChosenFlow node={node} options={options} onChange={onChange} />
      ) : (
        <>
          <FlowPick
            value={node.flow as string | undefined}
            options={options}
            onChange={(flow) => onChange({ flow: flow ?? "" })}
          />
          <ChildFlowNote child={child} link={link} />
        </>
      )}
    </>
  );
}

/** The schema of a manual start as the boxes read it. */
const asInput = (schema: unknown): PickableNode["input"] | undefined =>
  schema && typeof schema === "object" ? (schema as PickableNode["input"]) : undefined;

/**
 * What a step hands the script or flow it runs, written into its one `input` expression: one box
 * per field of the schema, written as a map, or one expression. A For each may also hand over
 * the item itself, as it does when `input` is left out.
 */
export function InputBoxes({
  schema,
  input,
  onChange,
  itself = false,
  items,
  whose,
}: {
  schema: PickableNode["input"] | undefined;
  input: string | undefined;
  onChange: (input: string | undefined) => void;
  /** A For each: no input hands over the item itself. */
  itself?: boolean;
  /** A For each's items, so that a box's preview takes the first. */
  items?: string | undefined;
  /** What takes the input, in words: "the script", "inventory/quote". */
  whose: string;
}) {
  const properties = Object.entries(schema?.properties ?? {});
  const required = new Set(schema?.required ?? []);
  const fields = fieldsOfWhole(input);
  const fits =
    fields !== undefined && Object.keys(fields).every((name) => schema?.properties?.[name]);
  const derived =
    input === undefined
      ? itself
        ? "itself"
        : "fields"
      : fits && properties.length > 0
        ? "fields"
        : "whole";
  const [mode, setMode] = useState<"itself" | "fields" | "whole">(derived);
  const [leaving, setLeaving] = useState(false);
  // What is shown follows the stored input when it cannot be what was chosen (an undo).
  const shown =
    mode === "itself" && input !== undefined
      ? derived
      : (mode === "fields" && (input !== undefined ? !fits : itself)) ||
          (mode === "whole" && input === undefined && itself)
        ? derived
        : mode;
  const set = (name: string, expression: string) => {
    const next = { ...(fields ?? {}) };
    if (expression.trim() === "") delete next[name];
    else next[name] = expression;
    onChange(wholeOf(next));
  };
  const options = [
    ...(itself ? [{ value: "itself" as const, label: "The item itself" }] : []),
    ...(properties.length > 0 ? [{ value: "fields" as const, label: "Field by field" }] : []),
    { value: "whole" as const, label: "One expression" },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {options.length > 1 ? (
        <SegmentedControl
          label="How the input is given"
          value={shown}
          options={options}
          onChange={(next) => {
            setLeaving(false);
            if (next === "itself") {
              setMode("itself");
              onChange(undefined);
            } else if (next === "whole") {
              setMode("whole");
              onChange(input ?? (itself ? "item" : "{}"));
            } else if (input === undefined || fits) {
              setMode("fields");
              onChange(wholeOf(fields ?? {}));
            } else setLeaving(true);
          }}
        />
      ) : null}
      {leaving ? (
        <div
          role="alert"
          className="flex min-w-0 flex-col gap-2 rounded-control border border-attention/45 bg-attention-soft px-3 py-2 text-body-sm"
        >
          <p className="m-0 break-words">
            This expression is more than a list of fields, so going field by field would drop it and
            leave every box empty.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="small"
              variant="secondary"
              onClick={() => {
                setLeaving(false);
                setMode("fields");
                onChange("{}");
              }}
            >
              Drop it and go field by field
            </Button>
            <Button size="small" variant="quiet" onClick={() => setLeaving(false)}>
              Keep the expression
            </Button>
          </div>
        </div>
      ) : null}
      {shown === "itself" ? (
        <p className="m-0 break-words text-meta text-ink-muted">
          Each run is given the item as it is in the list.
          {properties.length > 0
            ? ` ${whose} takes ${properties.map(([name]) => name).join(", ")}: the item must have them.`
            : ""}
        </p>
      ) : shown === "whole" ? (
        <CelField
          name="input"
          field="input"
          label="Input"
          expect="object"
          items={items}
          value={input ?? ""}
          hint={
            properties.length > 0
              ? `Gives { ${properties.map(([name]) => `${name}${required.has(name) ? "" : "?"}`).join(", ")} }, the fields marked ? being optional.`
              : "An expression that gives what is handed over."
          }
          onChange={(next) => onChange(next)}
        />
      ) : (
        properties.map(([name, property]) => (
          <div
            key={name}
            data-input={name}
            className="flex min-w-0 flex-col gap-1.5 border-line border-b pb-3 last:border-b-0 last:pb-0"
          >
            <CelField
              name={`input-${name}`}
              field="input"
              label={name}
              mono
              meta={<RowMeta property={property} required={required.has(name)} />}
              expect={kindOf(property)}
              prefer={name}
              items={items}
              value={fields?.[name] ?? ""}
              placeholder={required.has(name) ? "Not set" : "Not sent"}
              about={property.description}
              onChange={(value) => set(name, value)}
            />
          </div>
        ))
      )}
    </div>
  );
}

/** INPUT of a Run a flow step, or of a For each that runs a flow: what the flow takes. */
export function ChildInput({
  node,
  child,
  onChange,
  itself = false,
}: {
  node: Settings;
  child: ChildState;
  onChange: (input: string | undefined) => void;
  itself?: boolean;
}) {
  const input = node.input as string | undefined;
  const items = node.type === "foreach" ? (node.items as string | undefined) : undefined;
  const schema =
    child.state === "ready" && child.manualStarts > 0 ? asInput(child.flow.input) : undefined;
  const typed = schema && Object.keys(schema.properties ?? {}).length > 0;
  if (node.flowFrom !== undefined || child.state !== "ready" || !typed) {
    const why =
      node.flowFrom !== undefined
        ? "The flow is chosen by the data, so each of the flows it may start is given this."
        : child.state === "loading"
          ? "What it takes is being read."
          : child.state === "failed"
            ? "What it takes could not be read, so this is not checked against it."
            : child.state === "missing"
              ? "That flow is not here, so what it takes is not known."
              : child.state === "ready" && child.manualStarts === 0
                ? "It has no manual start, so nothing it is given is used."
                : child.state === "ready"
                  ? "Its manual start does not say what it takes, so anything is accepted."
                  : undefined;
    return itself ? (
      <div className="flex min-w-0 flex-col gap-2">
        <InputBoxes
          schema={undefined}
          input={input}
          onChange={onChange}
          itself
          items={items}
          whose="The flow"
        />
        {why ? <p className="m-0 text-meta text-ink-muted">{why}</p> : null}
      </div>
    ) : (
      <div className="flex min-w-0 flex-col gap-2">
        <CelField
          name="input"
          field="input"
          label="Input"
          expect="object"
          value={input ?? ""}
          placeholder="Nothing: {}"
          hint={why}
          onChange={(next) => onChange(next === "" ? undefined : next)}
        />
      </div>
    );
  }
  return (
    <InputBoxes
      schema={schema}
      input={input}
      onChange={onChange}
      itself={itself}
      items={items}
      whose={child.path}
    />
  );
}

/** "It gives …": the type of a step's output, from its schema and the contracts it reads. */
export function GivesNote({
  root,
  node,
  lead = "It gives",
  untyped,
}: {
  root: string;
  node: Settings;
  lead?: string;
  /** Said when what it gives is not declared. */
  untyped?: string;
}) {
  const contracts = useFlowContracts(root);
  const words = useMemo(() => {
    try {
      const schema = stepOutputSchema(node as never, contextFromContracts(contracts.data));
      if (!schema) return undefined;
      const type = schemaToScopeType(schema);
      return type.kind === "any" ? undefined : describeType(type);
    } catch {
      return undefined;
    }
  }, [node, contracts.data]);
  if (!words && !untyped) return null;
  return (
    <p className="m-0 break-words text-meta text-ink-muted">
      <span className="font-medium text-ink">{lead}:</span> {words ?? untyped}
    </p>
  );
}
