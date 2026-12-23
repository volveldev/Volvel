import { Button, CheckboxField, IconButton, Notice, SelectField } from "@volvel/ui";
import { X } from "lucide-react";
import { InputForm } from "../InputDialog.tsx";
import { between } from "../kit/format.ts";
import { StatePill } from "../kit/status.tsx";
import type { FlowRunDetail, StepRow } from "./Flows.tsx";
import { TEST_RUN_DOES } from "./flow/RunBanner.tsx";
import type { FlowSample } from "./flow/samples.ts";

/** How long a step took, said briefly. */
export function took(step: { startedAt: string; finishedAt: string | null }): string | undefined {
  return step.finishedAt ? between(step.startedAt, step.finishedAt) : undefined;
}

/** The steps of a run as the editor's graph shows them: one per node, the trigger first. */
export function stepsOf(run: FlowRunDetail): StepRow[] {
  return run.steps
    .filter((step) => step.item === "")
    .sort((a, b) => Number(b.node === run.triggerNode) - Number(a.node === run.triggerNode));
}

/**
 * What the test form starts from: the chosen sample's input; else the input of the run on screen,
 * when it began at the chosen start, so "Run again" after a reload runs what was run; else nothing.
 * `key` changes with it, so the form is filled again when it does.
 */
export function formStart({
  run,
  trigger,
  triggers = [],
  samples = [],
  sample,
}: {
  run: FlowRunDetail | undefined;
  trigger: string | undefined;
  triggers?: { node: string }[];
  samples?: FlowSample[];
  sample: string | undefined;
}): { input: unknown; sample: string | undefined; key: string } {
  const chosen = samples.find((one) => one.id === sample);
  if (chosen) return { input: chosen.input, sample: chosen.id, key: `sample:${chosen.id}` };
  const at = trigger ?? triggers[0]?.node;
  if (run && (at === undefined || run.triggerNode === at)) {
    return { input: run.input, sample: undefined, key: `run:${run.id}` };
  }
  return { input: undefined, sample: undefined, key: "" };
}

/**
 * Tries the draft from its editor: input for its manual trigger, then the run's
 * steps as they go. What each step produced is shown when its node is chosen.
 */
export function FlowTestPanel({
  path,
  schema,
  triggers = [],
  trigger,
  onTrigger,
  blocked,
  run,
  error,
  refused,
  samples = [],
  sample,
  onSample,
  onRun,
  withAll,
  onWithAll,
  onChoose,
  onClose,
  note,
}: {
  path: string;
  /** The chosen trigger's input, for a manual one. */
  schema: Record<string, unknown> | undefined;
  /** One line over the input: what the chosen start fills in by itself. */
  note?: string | undefined;
  /** The flow's triggers, by node, to test it from any of them. */
  triggers?: { node: string; label: string }[];
  trigger?: string | undefined;
  onTrigger?: ((node: string) => void) | undefined;
  /** Why a test cannot be run now. */
  blocked: string | undefined;
  run: FlowRunDetail | undefined;
  error: string | undefined;
  /** The run was refused for what is wrong in the flow: how many, and the way to the first. They are listed in its problems. */
  refused?: { count: string; goToFirst?: (() => void) | undefined } | undefined;
  /** The samples kept for the chosen start, to fill the form from. */
  samples?: FlowSample[];
  sample?: string | undefined;
  onSample?: ((id: string | undefined) => void) | undefined;
  onRun: (input: unknown) => Promise<void>;
  /** Test with every draft of the workspace, not only this flow's and those it uses. */
  withAll?: boolean | undefined;
  onWithAll?: ((all: boolean) => void) | undefined;
  onChoose: (node: string) => void;
  onClose: () => void;
}) {
  const steps = run ? stepsOf(run) : [];
  const start = formStart({ run, trigger, triggers, samples, sample });
  return (
    <section
      aria-label="The test run"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto border-line border-t bg-surface px-4 py-3 md:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="m-0 text-title">Test the draft</h2>
        <IconButton size="small" label="Close the test panel" onClick={onClose}>
          <X aria-hidden="true" size={14} />
        </IconButton>
      </div>
      <p className="m-0 text-meta text-ink-muted">
        Runs {path} as it is saved now, in this workspace.
        {/* The banner over the canvas says it once there is a run. */}
        {run ? null : ` ${TEST_RUN_DOES}`}
      </p>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="min-w-0" data-test-form="">
          {blocked ? (
            <Notice tone="plain">{blocked}</Notice>
          ) : (
            <div className="flex flex-col gap-3">
              {triggers.length > 1 && onTrigger ? (
                <SelectField
                  name="trigger"
                  label="Start from"
                  value={trigger ?? triggers[0]?.node ?? ""}
                  onChange={onTrigger}
                  options={triggers.map((one) => ({ value: one.node, label: one.label }))}
                  hint="The input is what that trigger would receive."
                />
              ) : null}
              {onWithAll ? (
                <CheckboxField
                  name="with-all-drafts"
                  label="Build with all drafts"
                  checked={withAll === true}
                  onChange={onWithAll}
                  hint="Off: this flow's draft and the drafts it uses. On: every draft of the workspace, so another draft that does not build stops the test."
                />
              ) : null}
              {samples.length > 0 && onSample ? (
                <SelectField
                  name="sample"
                  label="Use a sample"
                  value={start.sample ?? ""}
                  onChange={(id) => onSample(id === "" ? undefined : id)}
                  options={[
                    { value: "", label: "Type the input" },
                    ...samples.map((one) => ({ value: one.id, label: one.name })),
                  ]}
                  hint="A sample is an input kept for this start. Choosing one fills the form."
                />
              ) : null}
              {note ? <p className="m-0 text-meta text-ink-muted">{note}</p> : null}
              <InputForm
                key={`${trigger ?? ""}:${start.key}`}
                schema={schema}
                initial={start.input}
                action={run ? "Run again" : "Run a test"}
                onSubmit={onRun}
              />
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          {refused ? (
            <Notice tone="danger">
              <p className="m-0">
                The test did not start: {refused.count} in the flow. They are under This flow,
                Problems, each at its step and field.
              </p>
              {refused.goToFirst ? (
                <Button size="small" variant="secondary" onClick={refused.goToFirst}>
                  Go to the first
                </Button>
              ) : null}
            </Notice>
          ) : null}
          {error ? <Notice tone="danger">{error}</Notice> : null}
          {run ? (
            <>
              {run.error ? <p className="m-0 text-danger">{run.error.message}</p> : null}
              {/* The state of each step is drawn on the graph and said in the banner above it. This list is for reading a run without the canvas. */}
              <ul className="sr-only" aria-label="Steps of the test">
                {steps.map((step) => (
                  <li key={step.node}>
                    <button /* button-look: for screen readers only, never seen */
                      type="button"
                      onClick={() => onChoose(step.node)}
                    >
                      {step.node} <StatePill state={step.state} detail={took(step)} />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="m-0 text-meta text-ink-subtle">
                Choose a step on the graph to see what it got and gave.
              </p>
            </>
          ) : (
            <p className="m-0 text-meta text-ink-subtle">
              Each step's state shows on the graph as it runs.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
