import type { FlowBody, SchemaContext } from "@volvel/manifest";
import { TextField } from "@volvel/ui";
import { type LucideIcon, Plus, TriangleAlert } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { useLoad } from "../api.ts";
import { useContractIndex, useFlowContracts } from "../kit/flowContracts.ts";
import { LoadState } from "../kit/LoadState.tsx";
import { useLater } from "../kit/later.ts";
import { StatePill } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { Link, TEXT_LINK } from "../router.tsx";
import type { Problem } from "./FlowEditor.tsx";
import { StartSends } from "./FlowStart.tsx";
import { KIND_ICONS, KIND_MOTION, kindFamily, kindScope } from "./flow/kindFamily.ts";

/**
 * The inspector of the flow builder: when no step is chosen, the flow itself ("This flow"); when
 * one is, its drawer (`flow/StepDrawer.tsx`), the same for every kind. What sections a kind uses
 * is `sectionsFor`; where a step goes is `ConnectionsBody`; what it runs is `RunsNote`.
 */

/** The sections of a step's drawer, in the order they are drawn (board 8, rule 3). */
export const SECTION_ORDER = ["runs", "input", "gives", "reaches", "next", "options"] as const;
export type SectionName = (typeof SECTION_ORDER)[number];

/**
 * The sections of the steps, before what their ports add. Kind-specific settings take Runs: a
 * branch's cases, a join's arrivals, who decides an approval, a start's form or schedule.
 */
const OWN_SECTIONS: Record<string, readonly SectionName[]> = {
  trigger: ["runs"],
  script: ["runs", "input", "gives", "reaches", "options"],
  foreach: ["runs", "input", "gives", "reaches", "options"],
  subflow: ["runs", "input", "gives"],
  delay: ["input"],
  approval: ["runs", "input", "gives"],
  fail: ["input"],
  respond: ["runs", "input", "gives"],
  branch: ["runs"],
  set: ["input", "gives"],
  join: ["runs", "gives"],
};

/**
 * The sections a step uses, in order. THEN is there when the step has somewhere to go: its ports
 * (`outputs()` in the editor), so the canvas and the drawer cannot disagree on what a step offers.
 */
export function sectionsFor(type: string, ports: readonly { id: string }[]): SectionName[] {
  const used = new Set<SectionName>(OWN_SECTIONS[type] ?? ["runs"]);
  if (ports.length > 0) used.add("next");
  return SECTION_ORDER.filter((name) => used.has(name));
}

export const HEADING =
  "m-0 text-meta font-semibold uppercase tracking-wider text-ink-subtle [font-variant-caps:all-small-caps]";

/** A titled group of "This flow": a labelled region with a heading and a stable name to find it by. */
function Group({
  name,
  title,
  label = title,
  children,
  headingRef,
}: {
  name: string;
  title: string;
  /** The region's name for a screen reader, when it is not its heading. */
  label?: string;
  children: ReactNode;
  headingRef?: boolean;
}) {
  const id = useId();
  return (
    <section
      data-section={name}
      aria-label={label}
      className="flex min-w-0 flex-col gap-3 border-line border-t pt-3"
    >
      <h3 id={id} tabIndex={headingRef ? -1 : undefined} className={`${HEADING} outline-none`}>
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The icon of each kind of step: one table, `flow/kindFamily.ts`. */
export { KIND_ICONS };

/**
 * What a script step runs, under its picker: what the script says it does and the way to open
 * it, on one row (board 8, §3). What a script step is, in general, is the screen's help.
 */
export function RunsNote({
  root,
  link,
  script,
  back,
  core,
}: {
  root: string;
  link: string;
  /** The path of the script the step runs: empty when none is chosen. */
  script: string;
  /** Where "Open" brings the person back to: this flow, with this step chosen. A flow not saved yet has none. */
  back?: { flow: string; step: string } | undefined;
  /** What the platform says of the script when it is one it comes with, not one of the workspace's. */
  core?: { description: string } | undefined;
}) {
  const contracts = useFlowContracts(root);
  const index = useContractIndex(contracts.data);
  const found = script ? index.script.get(script) : undefined;
  const ready = contracts.data !== undefined;
  const description = found?.description || core?.description;
  const words =
    contracts.error && !ready ? (
      <p className="m-0 text-meta text-danger" role="alert">
        Could not read the workspace's scripts. {contracts.error.message}{" "}
        <button
          type="button"
          onClick={() => void contracts.reload()}
          className="cursor-pointer bg-transparent p-0 text-action underline underline-offset-2"
        >
          Try again
        </button>
      </p>
    ) : ready && contracts.data?.scripts?.length === 0 ? (
      <p className="m-0 text-meta text-ink-muted">
        This workspace has no scripts yet.{" "}
        <Link to={`${link}/scripts/new`} className={TEXT_LINK}>
          Create one
        </Link>
      </p>
    ) : script && ready && !found && !core && (contracts.data?.scripts?.length ?? 0) > 0 ? (
      <p className="m-0 break-words text-meta text-danger" role="alert">
        <span className="break-all font-mono">{script}</span> is not a script of this workspace. It
        may have been removed. Choose another script.
      </p>
    ) : null;
  if (!words && !description && !(script && found)) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {words}
      {description || (script && found) ? (
        <div className="flex min-w-0 items-start justify-between gap-3">
          {description ? (
            <p className="m-0 min-w-0 break-words text-meta text-ink-muted">{description}</p>
          ) : (
            <span />
          )}
          {script && found ? (
            <Link
              to={`${link}/scripts/edit/${script}${back ? `?back=${encodeURIComponent(back.flow)}&backStep=${encodeURIComponent(back.step)}` : ""}`}
              className={`shrink-0 text-meta ${TEXT_LINK}`}
              aria-label={`Open the script ${script}`}
            >
              Open
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** A step a connection may go to, with what it is beside its name. */
export interface Target {
  id: string;
  /** The kind's label: "Script", "Branch". */
  kind: string;
  /** Its type, as the manifest names it, for its kind's colour. */
  type?: string | undefined;
}

/** One row of THEN: a dot, what it is, and the step it goes to, chosen from a list, with that step's kind icon. */
function ThenRow({
  name,
  label,
  said,
  tone,
  familyOf,
  iconOf,
  value,
  options,
  onChange,
  autoFocus,
  onKeyDown,
}: {
  name: string;
  label: string;
  /** Read after the label by a screen reader only: " goes to" after a case's name. */
  said?: string;
  tone: "next" | "fails";
  /** The kind of the step chosen: its dot is in that kind's colour, quiet at rest. */
  familyOf?: (target: string) => ReturnType<typeof kindFamily>;
  /** The kind icon of the step chosen, drawn in the picker before its name. */
  iconOf?: (target: string) => LucideIcon | undefined;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  autoFocus?: boolean;
  onKeyDown?: (event: React.KeyboardEvent<HTMLSelectElement>) => void;
}) {
  const id = useId();
  const Icon = value ? iconOf?.(value) : undefined;
  return (
    <div
      data-then={name}
      {...kindScope(familyOf?.(value))}
      className="flex min-h-11 min-w-0 items-center gap-3 px-3 py-2"
    >
      <span
        aria-hidden="true"
        className={`size-2 shrink-0 rounded-full ${tone === "fails" ? "bg-danger" : `bg-kind ${KIND_MOTION}`}`}
      />
      <label htmlFor={id} className="min-w-0 flex-1 break-words text-body-sm text-ink">
        {label}
        {said ? <span className="sr-only">{said}</span> : null}
      </label>
      <span className="relative inline-flex min-w-0 max-w-[60%]">
        {Icon ? (
          <Icon
            size={14}
            aria-hidden
            className={`pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-kind ${KIND_MOTION}`}
          />
        ) : null}
        <select
          id={id}
          name={name}
          value={value}
          // biome-ignore lint/a11y/noAutofocus: "Also go to" opened it, to choose in
          autoFocus={autoFocus}
          onKeyDown={onKeyDown}
          onChange={(event) => onChange(event.target.value)}
          className={`h-8 max-w-full min-w-0 cursor-pointer truncate rounded-control border border-line-control bg-field px-2 font-mono text-code-sm text-ink focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60 ${Icon ? "pl-8" : ""}`}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </span>
    </div>
  );
}

/**
 * Where a step goes, as rows of THEN (board 8, §7): Next, a case's way, If it fails, and "+ Also
 * go to". Each choice makes or removes the connection a drag would, undone as one step. Which
 * ports exist is the editor's `outputs()`, never decided here, so the drawer and the canvas agree.
 */
export function ConnectionsBody({
  section,
  id,
  ports,
  targets,
  leaving,
  onConnect,
  onDisconnect,
  describe,
}: {
  /** Which rows: Next, a case's way, If it fails, or "+ Also go to" (after If it fails, as board 8 has it). */
  section: "next" | "where" | "fails" | "also";
  id: string;
  ports: { id: string; label: string }[];
  /** Every step but a start and the step itself. */
  targets: Target[];
  /** The steps a port leads to now. */
  leaving: (handle: string) => string[];
  onConnect: (handle: string, target: string, replacing?: string) => void;
  onDisconnect: (handle: string, target?: string) => void;
  /**
   * Words for a port of "where" in place of its name, with what happens when nothing is chosen.
   * Nothing back hides the port (an outcome that cannot happen).
   */
  describe?: (port: { id: string; label: string }) => { label: string; none: string } | null;
}) {
  const [adding, setAdding] = useState(false);
  const also = useRef<HTMLButtonElement>(null);
  const { onFrame } = useLater();
  const name = (target: string) => {
    const found = targets.find((one) => one.id === target);
    return found ? `${found.id} (${found.kind})` : target;
  };
  const familyOf = (target: string) => kindFamily(targets.find((one) => one.id === target)?.type);
  const iconOf = (target: string) =>
    KIND_ICONS[targets.find((one) => one.id === target)?.type ?? ""];
  const choices = (taken: string[] = []) =>
    targets
      .filter((one) => !taken.includes(one.id))
      .map((one) => ({ value: one.id, label: `${one.id} (${one.kind})` }));
  if (section === "next") {
    if (!ports.some((port) => port.id === "next")) return null;
    const now = leaving("next");
    const end = { value: "", label: "End of flow" };
    return (
      <>
        {now.length === 0 ? (
          <ThenRow
            name={`next-of-${id}`}
            label="Next"
            tone="next"
            familyOf={familyOf}
            iconOf={iconOf}
            value=""
            options={[end, ...choices()]}
            onChange={(target) => {
              if (target) onConnect("next", target);
            }}
          />
        ) : (
          now.map((target) => (
            <ThenRow
              key={target}
              name={now.length === 1 ? `next-of-${id}` : `next-of-${id}-${target}`}
              label={now.length === 1 ? "Next" : `Next, ${name(target)}`}
              tone="next"
              familyOf={familyOf}
              iconOf={iconOf}
              value={target}
              options={[end, ...choices(now.filter((one) => one !== target))]}
              onChange={(next) => {
                if (next === target) return;
                // Changing where a step goes is one change to undo, not two.
                if (next) onConnect("next", next, target);
                else onDisconnect("next", target);
              }}
            />
          ))
        )}
      </>
    );
  }
  if (section === "also") {
    if (!ports.some((port) => port.id === "next")) return null;
    const now = leaving("next");
    return (
      <>
        {now.length > 0 && choices(now).length > 0 ? (
          adding ? (
            <ThenRow
              name={`also-next-of-${id}`}
              label="Also go to"
              tone="next"
              familyOf={familyOf}
              iconOf={iconOf}
              value=""
              autoFocus
              options={[{ value: "", label: "Select a step…" }, ...choices(now)]}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                setAdding(false);
                onFrame(() => also.current?.focus());
              }}
              onChange={(target) => {
                if (!target) return;
                setAdding(false);
                onConnect("next", target);
              }}
            />
          ) : (
            <div className="px-3 py-2">
              <button
                ref={also}
                type="button"
                title="The step goes on to both, at the same time."
                onClick={() => setAdding(true)}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-control border border-line-control border-dashed bg-transparent px-3 text-body-sm text-ink-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Plus size={14} aria-hidden /> Also go to
              </button>
            </div>
          )
        ) : null}
      </>
    );
  }
  if (section === "fails") {
    if (!ports.some((port) => port.id === "error")) return null;
    return (
      <ThenRow
        name={`error-of-${id}`}
        label="If it fails"
        tone="fails"
        iconOf={iconOf}
        value={leaving("error")[0] ?? ""}
        options={[{ value: "", label: "Stop the run" }, ...choices()]}
        onChange={(target) => (target ? onConnect("error", target) : onDisconnect("error"))}
      />
    );
  }
  const cases = ports.filter((port) => port.id.startsWith("case:"));
  return (
    <>
      {cases.map((port) => {
        const words = describe ? describe(port) : { label: port.label, none: "End of flow" };
        if (!words) return null;
        return (
          <ThenRow
            key={port.id}
            name={`${port.id}-of-${id}`}
            label={words.label}
            said=" goes to"
            tone="next"
            familyOf={familyOf}
            iconOf={iconOf}
            value={leaving(port.id)[0] ?? ""}
            options={[{ value: "", label: words.none }, ...choices()]}
            onChange={(target) => (target ? onConnect(port.id, target) : onDisconnect(port.id))}
          />
        );
      })}
    </>
  );
}

/** THEN's rows in one box, with a note of the kind's under them where it has one. */
export function ThenRows({ children }: { children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset's own box would not stack as the rows do
    <div
      role="group"
      aria-label="Where it goes"
      className="flex min-w-0 flex-col divide-y divide-line rounded-panel border border-line"
    >
      {children}
    </div>
  );
}

/** A quiet line inside THEN's box, under its rows: what the kind says of where it goes. */
export function ThenNote({ children }: { children: ReactNode }) {
  return <div className="px-3 py-2 text-meta text-ink-muted empty:hidden">{children}</div>;
}

const PROBLEM_PLACE = "Choose the step and go to the field";

/** Whether a problem already says which step it is about, in its own words. */
const namesItsStep = (problem: Problem) =>
  problem.node !== undefined &&
  new RegExp(`(^|[^\\w])${problem.node}([^\\w]|$)`).test(problem.message);

/** What is wrong with the flow, one list: each item names its step and goes to the field. */
function ProblemsList({
  problems,
  onGo,
  link,
}: {
  problems: Problem[];
  onGo: (problem: Problem) => void;
  link: string;
}) {
  if (problems.length === 0) {
    return <p className="m-0 text-meta text-ink-muted">Nothing to fix.</p>;
  }
  return (
    <ul
      aria-label="To fix"
      className="m-0 flex list-none flex-col divide-y divide-line rounded-control border border-attention/45 bg-attention-soft p-0"
    >
      {problems.map((one, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two steps can have the same words
        <li key={`${at}:${one.message}`} className="flex min-w-0 items-start gap-2 px-3 py-2">
          <TriangleAlert aria-hidden="true" size={14} className="mt-1 shrink-0 text-attention" />
          {one.flow ? (
            // A refusal named another flow: it is said which, with the way to it.
            <span className="min-w-0 break-words text-body-sm">
              In the flow{" "}
              <Link to={`${link}/flows/edit/${one.flow}`} className={TEXT_LINK}>
                <span className="font-mono text-code">{one.flow}</span>
              </Link>
              : {one.message}
            </span>
          ) : one.node ? (
            <button
              type="button"
              title={PROBLEM_PLACE}
              onClick={() => onGo(one)}
              className="underline underline-offset-2 min-w-0 cursor-pointer break-words bg-transparent p-0 text-left text-body-sm text-ink underline-offset-2 hover:underline"
            >
              {namesItsStep(one) ? null : (
                <>
                  <span className="font-mono text-code font-semibold">{one.node}</span>
                  <span className="text-ink-muted">: </span>
                </>
              )}
              {one.message}
            </button>
          ) : (
            <span className="min-w-0 break-words text-body-sm">{one.message}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

interface RunRow {
  id: string;
  state: string;
  createdAt: string;
}

/** The newest runs of a flow: each with its state and time, and the way to all of them. */
function LastRuns({ root, link, path }: { root: string; link: string; path: string | undefined }) {
  const runs = useLoadRuns(root, path);
  if (path === undefined) {
    return <p className="m-0 text-meta text-ink-muted">No runs yet. Save the flow to run it.</p>;
  }
  return (
    <>
      <LoadState
        of={runs}
        what="the last runs"
        empty={<p className="m-0 text-meta text-ink-muted">This flow has not run yet.</p>}
        isEmpty={(data) => data.items.length === 0}
      >
        {(data) => (
          <ul className="m-0 flex list-none flex-col divide-y divide-line rounded-control border border-line p-0">
            {data.items.map((run) => (
              <li key={run.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <Link to={`${link}/runs/${run.id}`} className={`min-w-0 ${TEXT_LINK}`}>
                  <StatePill state={run.state} />
                </Link>
                <Time value={run.createdAt} mode="ago" className="text-meta text-ink-muted" />
              </li>
            ))}
          </ul>
        )}
      </LoadState>
      <p className="m-0 text-meta">
        <Link to={`${link}/runs?kind=flow&q=${encodeURIComponent(path)}`} className={TEXT_LINK}>
          All runs in Operate
        </Link>
      </p>
    </>
  );
}

const useLoadRuns = (root: string, path: string | undefined) =>
  useLoad<{ items: RunRow[] }>(
    path === undefined ? null : `${root}/flow-runs?flow=${encodeURIComponent(path)}&limit=4`,
  );

/**
 * The panel when no step is chosen: what the flow is, what is wrong with it, and how it last ran.
 * It says nothing of where the steps are drawn: a flow reads either way.
 */
export function ThisFlow({
  root,
  link,
  path,
  description,
  maxDescription,
  onDescription,
  problems,
  onGoToProblem,
  starts,
}: {
  root: string;
  link: string;
  /** What each start sends: drawn when the flow has two or more starts. */
  starts?: {
    body: Pick<FlowBody, "nodes" | "edges">;
    context: SchemaContext;
    onStep: (step: string) => void;
  };
  /** The path of a flow that is saved, nothing for a new one. */
  path: string | undefined;
  description: string;
  maxDescription: number;
  onDescription: (value: string) => void;
  problems: Problem[];
  onGoToProblem: (problem: Problem) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h2 className="m-0 text-title">This flow</h2>
      <Group name="about" title="About">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-meta text-ink-muted">Name and path</span>
          {path ? (
            <span className="break-all font-mono text-code">{path}</span>
          ) : (
            <span className="text-body-sm text-ink-muted">Named when it is first saved.</span>
          )}
        </div>
        <TextField
          name="description"
          label="What it does"
          maxLength={maxDescription}
          showCount
          value={description}
          required={false}
          onChange={onDescription}
        />
      </Group>
      <Group name="problems" title="Problems" headingRef>
        <ProblemsList problems={problems} onGo={onGoToProblem} link={link} />
      </Group>
      {starts &&
      Object.values(starts.body.nodes).filter((one) => one.type === "trigger").length > 1 ? (
        <StartSends body={starts.body} context={starts.context} onStep={starts.onStep} />
      ) : null}
      <Group name="last-runs" title="Last runs">
        <LastRuns root={root} link={link} path={path} />
      </Group>
      <p className="m-0 text-meta text-ink-muted">
        Choose a step to change it. Steps are added from Add step. Say where each one goes under its
        settings, or drag between the dots on the canvas.
      </p>
    </div>
  );
}

/** The words of the header's count: what it says, and what a screen reader hears it do. */
export const problemCount = (count: number) => ({
  text: `${count} problem${count === 1 ? "" : "s"} to fix`,
  label: `${count} problem${count === 1 ? "" : "s"} to fix, go to the first`,
});
