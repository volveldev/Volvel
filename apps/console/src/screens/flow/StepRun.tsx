import { Button } from "@volvel/ui";
import { useId, useState } from "react";
import { askForAccess } from "../../api.ts";
import { ask, notify } from "../../ask.tsx";
import { between } from "../../kit/format.ts";
import { StatePill } from "../../kit/status.tsx";
import { Time } from "../../kit/Time.tsx";
import { type FlowRunDetail, StepLogs, type StepRow } from "../Flows.tsx";
import {
  GOT_NOTE,
  isStored,
  kindOf,
  rowsOf,
  sizeWords,
  stepOver,
  type ValueRow,
} from "./runState.ts";
import { saveSample } from "./samples.ts";

/** A value as one line, or folded: a list or an object says how big it is and opens on request. */
function Folded({ value }: { value: unknown }) {
  const kind = kindOf(value);
  if ((kind === "list" || kind === "object") && value !== null) {
    return (
      <details className="min-w-0 text-right">
        <summary className="cursor-pointer text-ink-muted">{sizeWords(value)}</summary>
        <pre className="m-0 mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-control bg-sunken p-2 text-left font-mono text-code">
          {JSON.stringify(value, null, 2)}
        </pre>
      </details>
    );
  }
  if (kind === "nothing") return <span className="text-ink-subtle">nothing</span>;
  return (
    <span className="min-w-0 break-all font-mono text-code" title={String(value)}>
      {typeof value === "string" ? JSON.stringify(value) : String(value)}
    </span>
  );
}

/** The rows of one side of a step: field, its kind, its value. Masked and kept-elsewhere values stay so. */
export function ValueRows({
  label,
  value,
  declared,
  empty,
}: {
  label: string;
  value: unknown;
  declared?: Record<string, unknown> | undefined;
  /** What to say when there is nothing: each kind of step has its own words. */
  empty: string;
}) {
  if (isStored(value)) {
    return (
      <p className="m-0 text-meta text-ink-muted">
        {value.missing
          ? "This value is not in the file storage any more."
          : "Too large to show. Read it in a script."}
      </p>
    );
  }
  const rows: ValueRow[] =
    kindOf(value) === "object"
      ? rowsOf(value, declared)
      : value === null || value === undefined
        ? []
        : [
            {
              name: "value",
              kind: kindOf(value),
              value,
              masked: false,
            },
          ];
  if (rows.length === 0) return <p className="m-0 text-meta text-ink-muted">{empty}</p>;
  return (
    <ul
      aria-label={label}
      className="m-0 flex list-none flex-col overflow-hidden rounded-control border border-line p-0"
    >
      {rows.map((row) => (
        <li
          key={row.name}
          className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-line px-3 py-2 text-body-sm [&+&]:border-t"
        >
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="break-all font-mono text-code" title={row.name}>
              {row.name}
            </span>
            <span className="shrink-0 rounded-control bg-sunken px-1.5 text-meta text-ink-muted">
              {row.kind}
            </span>
          </span>
          {row.masked ? (
            <span className="text-ink-muted" title="It looks secret, so it is hidden.">
              hidden
            </span>
          ) : (
            <Folded value={row.value} />
          )}
          {row.mismatch ? (
            <span className="basis-full text-meta text-danger" role="note">
              {row.mismatch}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const SIDE = "m-0 text-meta font-semibold uppercase tracking-wide text-ink-muted";

/** What one step, or one item of it, got and gave. */
function GotGave({
  step,
  type,
  declared,
}: {
  step: StepRow;
  type: string;
  declared?: Record<string, unknown> | undefined;
}) {
  const over = stepOver(step);
  return (
    <>
      <section aria-label="It got" className="flex min-w-0 flex-col gap-1">
        <h4 className={SIDE}>It got</h4>
        <ValueRows
          label={`What ${step.node} got`}
          value={step.input}
          empty={GOT_NOTE[type] ?? "It was given nothing."}
        />
      </section>
      <section aria-label="It gave" className="flex min-w-0 flex-col gap-1">
        <h4 className={SIDE}>It gave</h4>
        {step.status === "succeeded" ? (
          <ValueRows
            label={`What ${step.node} gave`}
            value={step.output}
            declared={declared}
            empty="It gave nothing."
          />
        ) : (
          <p className="m-0 text-meta text-ink-muted">
            {over ? "It gave nothing: the step did not succeed." : "It has not given anything yet."}
          </p>
        )}
      </section>
    </>
  );
}

/**
 * What a step did in the test run being shown, in the inspector: its state and time, what it got
 * and gave as typed rows, its log, and the two things to do with it: run again from it, and keep
 * what the run started with as a sample.
 */
export function StepRun({
  run,
  node,
  type,
  root,
  declared,
  maySave = true,
  onTestFrom,
  onSaved,
}: {
  run: FlowRunDetail;
  node: string;
  /** The kind of step, for what its "It got" means. */
  type: string;
  /** The root of the workspace's API address, to read the log and keep a sample. */
  root: string;
  /** What the step is declared to give, to say where a value is not that. */
  declared?: Record<string, unknown> | undefined;
  /** Whether this person may keep a sample: `resource:write`, as the server asks, a sample being part of authoring the flow. */
  maySave?: boolean;
  onTestFrom?: ((node: string) => Promise<void>) | undefined;
  onSaved?: (() => void) | undefined;
}) {
  const [item, setItem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const whyNot = useId();
  const step = run.steps.find((one) => one.node === node && one.item === "");
  if (!step) {
    return (
      <p className="m-0 text-body-sm text-ink-muted">
        The test run did not reach <code className="font-mono text-code">{node}</code>
        {run.state === "succeeded" || run.state === "failed" || run.state === "canceled"
          ? ": the path it took went another way."
          : " yet."}
      </p>
    );
  }
  const items = run.steps.filter((one) => one.node === node && one.item !== "");
  const failedItems = items.filter((one) => one.status === "failed");
  const shown = items.find((one) => one.item === item) ?? step;
  const keep = async () => {
    const name = await ask.prompt({
      title: "Save as a sample",
      text: `Keeps what ${run.triggerNode} was given in this test run, so the suggestions and previews can use it.`,
      label: "Name",
      required: true,
      action: "Save the sample",
    });
    if (name === null) return;
    setSaving(true);
    try {
      await saveSample(root, { flow: run.flow, start: run.triggerNode, name, flowRunId: run.id });
      notify.success(`Saved the sample “${name}” for ${run.triggerNode}.`);
      onSaved?.();
    } catch (caught) {
      notify.error(caught);
    } finally {
      setSaving(false);
    }
  };
  return (
    <section aria-label="This run" className="flex min-w-0 flex-col gap-3">
      <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-body-sm">
        <StatePill state={step.state} until={step.wakeAt} />
        {step.finishedAt ? (
          <span className="text-ink-muted">· {between(step.startedAt, step.finishedAt)}</span>
        ) : (
          <span className="text-ink-muted">· in progress</span>
        )}
        <span className="text-ink-muted">· this run</span>
        <span className="text-meta text-ink-subtle">
          started <Time value={step.startedAt} />
        </span>
      </p>
      {step.outputName ? (
        <p className="m-0 break-words text-meta text-ink-muted">
          Went on by <code className="font-mono text-code">{step.outputName}</code>
          {step.decided ? `. ${step.decided}` : ""}.
        </p>
      ) : null}
      {step.error ? (
        <p className="m-0 break-words text-danger">
          {step.error.message}
          {step.handled ? (
            <span className="text-ink-muted"> The flow carried on down its error path.</span>
          ) : null}
        </p>
      ) : null}
      {items.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-meta text-ink-muted">
            {items.filter((one) => one.status === "succeeded").length} of {items.length} items done
            {failedItems.length > 0
              ? `. Failed: ${failedItems
                  .slice(0, 3)
                  .map((one) => one.error?.message ?? one.item)
                  .join("; ")}`
              : ""}
            .
          </p>
          <fieldset className="m-0 flex max-h-24 min-w-0 flex-wrap gap-1 overflow-y-auto border-0 p-0">
            <legend className="sr-only">Items</legend>
            {items.map((one) => (
              <button
                key={one.item}
                type="button"
                aria-pressed={shown === one}
                onClick={() => setItem(shown === one ? undefined : one.item)}
                className={`rounded-control border px-2 py-0.5 font-mono text-code ${
                  shown === one ? "border-action bg-selected" : "border-line-control hover:bg-hover"
                } ${one.status === "failed" ? "text-danger" : ""}`}
              >
                {one.item}
              </button>
            ))}
          </fieldset>
        </div>
      ) : null}
      <GotGave step={shown} type={type} declared={declared} />
      {step.runId ? (
        <section aria-label="Log" className="flex min-w-0 flex-col gap-1">
          <h4 className={SIDE}>Log</h4>
          <StepLogs root={root} runId={step.runId} />
        </section>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {onTestFrom && node !== run.triggerNode && step.status !== "running" ? (
          <Button size="small" onClick={() => void onTestFrom(node).catch(() => {})}>
            Run from this step again
          </Button>
        ) : null}
        <Button
          size="small"
          loading={saving}
          disabled={!maySave}
          aria-describedby={maySave ? undefined : whyNot}
          onClick={() => void keep()}
        >
          Save as a sample
        </Button>
      </div>
      {maySave ? null : (
        <p id={whyNot} className="m-0 text-meta text-ink-muted">
          Keeping a sample is part of building the flow: it needs{" "}
          <code className="font-mono text-code">resource:write</code> in this workspace, as changing
          a draft does. {askForAccess()}
        </p>
      )}
      <p className="m-0 text-meta text-ink-subtle">
        Running from this step again keeps what the steps before it did in this run, and runs {node}{" "}
        and what follows on the draft as it is now. These samples feed the suggestions and previews
        while you edit.
      </p>
    </section>
  );
}
