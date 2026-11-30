import { FLOW_STEPS, type FlowBody, type SchemaContext } from "@volvel/manifest";
import { SelectField, TextField } from "@volvel/ui";
import {
  Braces,
  ClipboardCheck,
  Clock,
  FileCode2,
  GitMerge,
  type LucideIcon,
  OctagonX,
  Repeat,
  Reply,
  Split,
  TriangleAlert,
  Workflow,
  Zap,
} from "lucide-react";
import { type ReactNode, useId } from "react";
import { useLoad } from "../api.ts";
import { useContractIndex, useFlowContracts } from "../kit/flowContracts.ts";
import { LoadState } from "../kit/LoadState.tsx";
import { StatePill } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { Link, TEXT_LINK } from "../router.tsx";
import type { Problem } from "./FlowEditor.tsx";
import { StartSends } from "./FlowStart.tsx";
import { KIND_MOTION, kindFamily, kindScope } from "./flow/kindFamily.ts";

/**
 * The inspector of the flow builder: one panel, the same for every kind of step. A step's settings
 * are in sections in the design's order, and a kind draws only the sections it uses. What each
 * kind puts in a section is the body it gives; no kind draws a heading of its own.
 */

/** The sections of a step's panel, in the order they are drawn. */
export const SECTION_ORDER = [
  "runs",
  "arrives",
  "input",
  "who",
  "uses",
  "next",
  "where",
  "fails",
] as const;
export type SectionName = (typeof SECTION_ORDER)[number];

/** Each section's heading, in the design's words. */
export const SECTION_TITLES: Record<SectionName, string> = {
  runs: "Runs",
  arrives: "What arrives",
  input: "Input",
  who: "Who decides",
  uses: "Uses",
  next: "Then",
  where: "Where each goes",
  fails: "If it fails",
};

/** The sections of the steps that have settings of their own, before what their ports add. */
const OWN_SECTIONS: Record<string, readonly SectionName[]> = {
  trigger: ["runs"],
  script: ["runs", "input", "uses"],
  foreach: ["runs", "input", "uses"],
  subflow: ["runs", "input"],
  delay: ["runs", "input"],
  approval: ["runs", "input", "who"],
  fail: ["runs", "input"],
  respond: ["runs", "input"],
  branch: ["runs"],
  set: ["runs", "input"],
  join: ["runs", "arrives"],
};

/**
 * The sections a step uses, in order. The sections that say where it goes are made from its ports
 * (`outputs()` in the editor), so the canvas and the panel cannot disagree on what a step offers:
 * a branch's cases are WHERE EACH GOES, a next is THEN, and an error path is IF IT FAILS.
 */
export function sectionsFor(type: string, ports: readonly { id: string }[]): SectionName[] {
  const used = new Set<SectionName>(OWN_SECTIONS[type] ?? ["runs"]);
  if (ports.some((port) => port.id.startsWith("case:"))) used.add("where");
  if (ports.some((port) => port.id === "next")) used.add("next");
  if (ports.some((port) => port.id === "error")) used.add("fails");
  return SECTION_ORDER.filter((name) => used.has(name));
}

/**
 * What each section is called to a screen reader. The visible heading is the design's word; the
 * region is named differently so that "Input", the field, is the only thing found by that name.
 */
export const SECTION_LABELS: Record<SectionName, string> = {
  runs: "What the step is",
  arrives: "What arrives",
  input: "What it takes",
  who: "Who may decide",
  uses: "What it reaches",
  next: "What follows",
  where: "Where each outcome goes",
  fails: "Failure path",
};

export const HEADING =
  "m-0 text-meta font-semibold uppercase tracking-wider text-ink-subtle [font-variant-caps:all-small-caps]";

/** A titled group of a panel: a labelled region with a heading and a stable name to find it by. */
function Group({
  name,
  title,
  label = title,
  note,
  children,
  headingRef,
}: {
  name: string;
  title: string;
  /** A few words at the end of the heading's line. */
  note?: string | undefined;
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
      {note ? (
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <h3
            id={id}
            tabIndex={headingRef ? -1 : undefined}
            className={`${HEADING} min-w-0 break-all outline-none`}
          >
            {title}
          </h3>
          <span className="text-meta text-ink-muted">{note}</span>
        </div>
      ) : (
        <h3 id={id} tabIndex={headingRef ? -1 : undefined} className={`${HEADING} outline-none`}>
          {title}
        </h3>
      )}
      {children}
    </section>
  );
}

/** One section of a step's panel. */
export function InspectorSection({
  section,
  title = SECTION_TITLES[section],
  note,
  children,
}: {
  section: SectionName;
  /** A kind's own words for the heading, where it has some. */
  title?: string;
  note?: string | undefined;
  children: ReactNode;
}) {
  return (
    <Group name={section} title={title} label={SECTION_LABELS[section]} note={note}>
      {children}
    </Group>
  );
}

/** The sections a step uses, each with the body its kind gives, in the one fixed order. */
export function StepSections({
  type,
  ports,
  bodies,
  headings,
}: {
  type: string;
  ports: readonly { id: string }[];
  bodies: Partial<Record<SectionName, ReactNode>>;
  /** A kind's own heading and note for a section, in place of the shared words. */
  headings?: Partial<Record<SectionName, { title: string; note?: string }>>;
}) {
  return (
    <>
      {sectionsFor(type, ports)
        // A section a kind uses only in some of its settings (USES of a For each that runs a flow) is left out when it has nothing.
        .filter((name) => bodies[name] !== null && bodies[name] !== undefined)
        .map((name) => (
          <InspectorSection
            key={name}
            section={name}
            {...(headings?.[name]
              ? { title: headings[name].title, note: headings[name].note }
              : {})}
          >
            {bodies[name]}
          </InspectorSection>
        ))}
    </>
  );
}

const KIND_ICONS: Record<string, LucideIcon> = {
  trigger: Zap,
  script: FileCode2,
  subflow: Workflow,
  foreach: Repeat,
  branch: Split,
  join: GitMerge,
  set: Braces,
  delay: Clock,
  approval: ClipboardCheck,
  respond: Reply,
  fail: OctagonX,
};

/** What a step is, in a sentence or two: the start of its words, and a second sentence when the first is a few words. */
export const sentenceOf = (type: string): string => {
  const words = (FLOW_STEPS as Record<string, { description: string } | undefined>)[type];
  const sentences = (words?.description.replace(/`/g, "") ?? "").split(/(?<=\.)\s/);
  const first = sentences[0] ?? "";
  return (first.length < 30 && sentences[1] ? `${first} ${sentences[1]}` : first).trim();
};

/** The top of a step's panel: its kind's icon and name, its name to change, and how its test went. */
export function InspectorHeader({
  type,
  state,
  children,
}: {
  type: string;
  /** How the step did in the test being shown, when one ran. */
  state?: string | undefined;
  /** The field that names the step. */
  children: ReactNode;
}) {
  const Icon = KIND_ICONS[type] ?? FileCode2;
  const label = (FLOW_STEPS as Record<string, { label: string } | undefined>)[type]?.label ?? type;
  return (
    // The drawer is the chosen step's: its kind's colour shows while it is open (#218).
    <header {...kindScope(kindFamily(type), true)} className="flex min-w-0 items-start gap-3">
      <span
        aria-hidden="true"
        className={`mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-control border border-line bg-kind-soft text-kind ${KIND_MOTION}`}
      >
        <Icon size={16} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {children}
        <p className="m-0 flex flex-wrap items-center gap-x-2 text-meta text-ink-muted">
          <span className={`text-kind ${KIND_MOTION}`}>{label} step</span>
          {state ? <StatePill state={state} /> : null}
        </p>
      </div>
    </header>
  );
}

/** What a step is, and for a script what it does, with a way to the script. */
export function RunsNote({
  type,
  root,
  link,
  script,
  back,
  core,
  sentence = true,
}: {
  type: string;
  root: string;
  link: string;
  /** Whether it starts with what the step is: off where it is said above it already. */
  sentence?: boolean;
  /** The path of the script the step runs, for a script step: empty when none is chosen. */
  script?: string | undefined;
  /** Where "Open script" brings the person back to: this flow, with this step chosen. A flow not saved yet has none. */
  back?: { flow: string; step: string } | undefined;
  /** What the platform says of the script when it is one it comes with, not one of the workspace's. */
  core?: { description: string } | undefined;
}) {
  const contracts = useFlowContracts(script !== undefined ? root : null);
  const index = useContractIndex(contracts.data);
  const found = script ? index.script.get(script) : undefined;
  const ready = contracts.data !== undefined;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-meta text-ink-muted">
      {sentence ? <p className="m-0">{sentenceOf(type)}</p> : null}
      {script !== undefined && contracts.error && !ready ? (
        <p className="m-0 text-danger" role="alert">
          Could not read the workspace's scripts. {contracts.error.message}{" "}
          <button
            type="button"
            onClick={() => void contracts.reload()}
            className="cursor-pointer bg-transparent p-0 text-action underline underline-offset-2"
          >
            Try again
          </button>
        </p>
      ) : null}
      {script !== undefined && ready && contracts.data?.scripts?.length === 0 ? (
        <p className="m-0">
          This workspace has no scripts yet.{" "}
          <Link to={`${link}/scripts/new`} className={TEXT_LINK}>
            Create one
          </Link>
        </p>
      ) : null}
      {script &&
      ready &&
      !found &&
      !core &&
      !contracts.error &&
      (contracts.data?.scripts?.length ?? 0) > 0 ? (
        <p className="m-0 break-words text-danger" role="alert">
          <span className="break-all font-mono">{script}</span> is not a script of this workspace.
          It may have been removed. Choose another script.
        </p>
      ) : null}
      {found?.description || core?.description ? (
        <p className="m-0 break-words text-ink">{found?.description ?? core?.description}</p>
      ) : null}
      {script && found ? (
        <p className="m-0">
          <Link
            to={`${link}/scripts/edit/${script}${back ? `?back=${encodeURIComponent(back.flow)}&backStep=${encodeURIComponent(back.step)}` : ""}`}
            className={TEXT_LINK}
          >
            Open script
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/** A step a connection may go to, with what it is beside its name. */
export interface Target {
  id: string;
  /** The kind's label: "Script", "Branch". */
  kind: string;
}

const FAILS_HINT = "Same as dragging from the step's failure dot on the canvas.";
const GOES_HINT = "Same as dragging from the case's dot on the canvas.";
const THEN_HINT = "Same as dragging from the step's next dot on the canvas.";

/**
 * Where a step goes, chosen from lists instead of by dragging between dots. Each choice makes or
 * removes the connection a drag would, undone as one step. Which ports exist is the editor's
 * `outputs()`, never decided here, so the panel and the canvas agree.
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
  section: "next" | "where" | "fails";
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
  const name = (target: string) => {
    const found = targets.find((one) => one.id === target);
    return found ? `${found.id} (${found.kind})` : target;
  };
  const choices = (taken: string[] = []) =>
    targets
      .filter((one) => !taken.includes(one.id))
      .map((one) => ({ value: one.id, label: `${one.id} (${one.kind})` }));
  if (section === "next") {
    const now = leaving("next");
    return (
      <div className="flex flex-col gap-2">
        {now.length === 0 ? (
          <SelectField
            name={`next-of-${id}`}
            label="Next"
            hint={THEN_HINT}
            value=""
            options={[{ value: "", label: "End of flow" }, ...choices()]}
            onChange={(target) => {
              if (target) onConnect("next", target);
            }}
          />
        ) : (
          now.map((target) => (
            <SelectField
              key={target}
              name={now.length === 1 ? `next-of-${id}` : `next-of-${id}-${target}`}
              label={now.length === 1 ? "Next" : `Next, ${name(target)}`}
              {...(now.length === 1 ? { hint: THEN_HINT } : {})}
              value={target}
              options={[
                { value: "", label: "End of flow" },
                ...choices(now.filter((one) => one !== target)),
              ]}
              onChange={(next) => {
                if (next === target) return;
                // Changing where a step goes is one change to undo, not two.
                if (next) onConnect("next", next, target);
                else onDisconnect("next", target);
              }}
            />
          ))
        )}
        {now.length > 0 && choices(now).length > 0 ? (
          <SelectField
            name={`also-next-of-${id}`}
            label="Also go to"
            hint="The step goes on to both, at the same time."
            value=""
            options={[{ value: "", label: "Choose a step…" }, ...choices(now)]}
            onChange={(target) => {
              if (target) onConnect("next", target);
            }}
          />
        ) : null}
      </div>
    );
  }
  if (section === "fails") {
    return (
      <SelectField
        name={`error-of-${id}`}
        label="When it fails"
        hint={FAILS_HINT}
        value={leaving("error")[0] ?? ""}
        options={[{ value: "", label: "Stop and mark the run failed" }, ...choices()]}
        onChange={(target) => (target ? onConnect("error", target) : onDisconnect("error"))}
      />
    );
  }
  const cases = ports.filter((port) => port.id.startsWith("case:"));
  return (
    <div className="flex flex-col gap-3">
      {cases.map((port) => {
        const words = describe ? describe(port) : { label: port.label, none: "End of flow" };
        if (!words) return null;
        return (
          <SelectField
            key={port.id}
            name={`${port.id}-of-${id}`}
            label={`${words.label} goes to`}
            value={leaving(port.id)[0] ?? ""}
            options={[{ value: "", label: words.none }, ...choices()]}
            onChange={(target) => (target ? onConnect(port.id, target) : onDisconnect(port.id))}
          />
        );
      })}
      <p className="m-0 text-meta text-ink-muted">{GOES_HINT}</p>
    </div>
  );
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
              className="min-w-0 cursor-pointer break-words bg-transparent p-0 text-left text-body-sm text-ink underline-offset-2 hover:underline"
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
