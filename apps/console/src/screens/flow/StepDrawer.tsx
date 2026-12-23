import { FLOW_STEPS } from "@volvel/manifest";
import { iconClassesOf, Menu } from "@volvel/ui";
import { ChevronRight, Ellipsis, FileCode2, Pencil, TriangleAlert, X } from "lucide-react";
import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { type Chip, chipsOf } from "../../kit/celChips.ts";
import { useLater } from "../../kit/later.ts";
import { StatePill } from "../../kit/status.tsx";
import { InputHeading } from "./inputMode.tsx";
import { chipFamily, KIND_ICONS, KIND_MOTION, kindFamily, kindScope, LIT } from "./kindFamily.ts";
import type { SentencePart } from "./stepSentence.ts";

/**
 * A step's drawer, the same for every kind (board 8, "Step drawer anatomy and the seven rules"):
 *
 * 1. one header line: the kind's icon and word, the name with a pencil to rename, the problem
 *    count, a ⋯ menu (Duplicate, Remove) and ×;
 * 2. a summary sentence written from the settings;
 * 3. the same sections in the same order, Runs → Input → Gives → Then → Options, each left out
 *    when it has nothing; kind-specific settings (cases, the form, the schedule) take Runs;
 * 4. rows that show values, with their help shown only when a row is empty, wrong or
 *    focused (the `vx-drawer` rule in styles.css);
 * 6. problems on their section, in plain words, with no button to fix them.
 *
 * What goes in each slot is the kind's: the drawer draws the frame and nothing of a kind.
 */

/** The parts of a drawer below the sentence, in the order they are drawn. */
export const DRAWER_SECTIONS = ["runs", "input", "gives", "reaches", "next", "options"] as const;
export type DrawerSection = (typeof DRAWER_SECTIONS)[number];

/** The sections that have a heading, in the design's words. Reaches and Options are a row each. */
export const DRAWER_TITLES: Partial<Record<DrawerSection, string>> = {
  runs: "Runs",
  input: "Input",
  gives: "Gives",
  next: "Then",
};

/**
 * What each section is called to a screen reader. The visible heading is the design's word; the
 * region is named differently so that "Input", the field, is the only thing found by that name.
 */
export const DRAWER_LABELS: Record<DrawerSection, string> = {
  runs: "What the step is",
  input: "What it takes",
  gives: "What it gives",
  reaches: "What it reaches",
  next: "What follows",
  options: "Options",
};

export const HEADING =
  "m-0 text-meta font-semibold uppercase tracking-wider text-ink-subtle [font-variant-caps:all-small-caps]";

/** A problem of the step, as the editor's checks say it, and the setting it is about. */
export interface DrawerProblem {
  message: string;
  /** The setting it is about: `script`, `inputs`, `cases`… It decides the section it sits under. */
  field?: string | undefined;
  /**
   * Said on its field already: an expression's mistake, underlined in the field with its words
   * under it. It is counted in the header, and not said again in a box.
   */
  onField?: boolean | undefined;
}

/** Where a setting sits in the drawer, so its problem is said under it. */
const FIELD_SECTIONS: Record<string, DrawerSection> = {
  script: "runs",
  flow: "runs",
  flowFrom: "runs",
  allow: "runs",
  cases: "runs",
  event: "runs",
  filter: "runs",
  secret: "runs",
  "verify-timestamp-header": "runs",
  tags: "runs",
  fields: "runs",
  cron: "runs",
  approvers: "runs",
  inputs: "input",
  input: "input",
  items: "input",
  title: "input",
  detail: "input",
  message: "input",
  values: "input",
  until: "input",
  seconds: "input",
  body: "input",
  headers: "input",
  status: "input",
  concurrency: "options",
  continueOnError: "options",
  retries: "options",
  timeoutSeconds: "options",
};

/** The section a problem is said in: its setting's, or the first drawn when it names none. */
export function sectionOfProblem(
  problem: DrawerProblem,
  drawn: readonly DrawerSection[],
): DrawerSection | undefined {
  const field = problem.field?.split("/")[0];
  const home = field ? FIELD_SECTIONS[field] : undefined;
  if (home && drawn.includes(home)) return home;
  return drawn.find((one) => one === "runs" || one === "input") ?? drawn[0];
}

/** The kind's word: "Script", "For each". A start is a "Start". */
export const kindWord = (type: string): string =>
  type === "trigger"
    ? "Start"
    : ((FLOW_STEPS as Record<string, { label: string } | undefined>)[type]?.label ?? type);

export interface StepDrawerProps {
  /** The step's kind, as the manifest names it: `script`, `foreach`, `trigger`… */
  kind: string;
  /** The step's name. */
  name: string;
  /**
   * Renames the step, or says why it cannot (a reserved or taken name). Left out, the name is
   * read only: no pencil.
   */
  onRename?: ((to: string) => string | undefined) | undefined;
  /** ⋯ Duplicate. The menu is drawn when there is Duplicate or Remove. */
  onDuplicate?: (() => void) | undefined;
  /** ⋯ Remove. Never a red button at the bottom. */
  onRemove?: (() => void) | undefined;
  /** × closes the drawer. */
  onClose?: (() => void) | undefined;
  /** How the step did in the test run on show. */
  state?: string | undefined;
  /** What is wrong with the step: each is said under its section, and the header counts them. */
  problems?: readonly DrawerProblem[] | undefined;
  /** The values that no field can show, as `OddValues` draws them. Above the sections. */
  odd?: ReactNode;
  /** The summary sentence. */
  sentence?: readonly SentencePart[] | undefined;
  /** The kind of a step named in the sentence, for its chip's icon. */
  kindOf?: ((step: string) => string | undefined) | undefined;
  /** What the step did in the test run on show, drawn under the sentence. */
  run?: ReactNode;
  /** RUNS: what it runs, or the kind's own settings (the cases, the form, the schedule). */
  runs?: ReactNode;
  /** INPUT: what it takes. An `InputModeSwitch` inside it is drawn on the heading. */
  input?: ReactNode;
  /** GIVES: what it gives, field by field (`GivesRows`). */
  gives?: ReactNode;
  /** The Reaches row: what the step may reach outside the flow. */
  reaches?: ReactNode;
  /** THEN: where it goes on (`ConnectionsBody`'s rows). */
  then?: ReactNode;
  /** The Options row: what differs from the defaults (the per-step options of 0.8.1 fill it, with a `DrawerRow`). */
  options?: ReactNode;
  /** Which of the sections the kind uses (`sectionsFor`); a section left out of it is not drawn. */
  sections?: readonly DrawerSection[] | undefined;
  /**
   * Runs and Input are drawn in a box of their own, as board 8 does. A section whose settings
   * draw boxes themselves (a branch's cases, an approval's detail rows) is named here and drawn
   * without one, so no box sits inside another (the polish rule).
   */
  bare?: readonly DrawerSection[] | undefined;
  /** Read, not changed (forbidden, or a flow drafted for removal): no pencil, no ⋯, every setting disabled. × still closes. */
  readOnly?: boolean | undefined;
  /** A heading in the kind's words in place of the design's: "Cases, tried in order" for a branch's Runs. */
  titles?: Partial<Record<DrawerSection, string>> | undefined;
  /** The quiet line under THEN, in the kind's words. Left out: "Or drag from a dot on the canvas." */
  thenHint?: string | undefined;
}

/** Whether a slot has anything to draw: a section with nothing is never drawn empty. */
const has = (node: ReactNode): boolean =>
  node !== null &&
  node !== undefined &&
  node !== false &&
  node !== "" &&
  !(Array.isArray(node) && !node.some(has));

export function StepDrawer(props: StepDrawerProps) {
  const {
    kind,
    problems = [],
    odd,
    sentence,
    run,
    sections = DRAWER_SECTIONS,
    kindOf,
    readOnly = false,
    bare = [],
    titles = {},
    thenHint = "Or drag from a dot on the canvas.",
  } = props;
  const root = useRef<HTMLDivElement>(null);
  const [inputHeading, setInputHeading] = useState<HTMLElement | null>(null);
  const bodies: Record<DrawerSection, ReactNode> = {
    runs: props.runs,
    input: props.input,
    gives: props.gives,
    reaches: props.reaches,
    next: props.then,
    options: props.options,
  };
  const drawn = DRAWER_SECTIONS.filter((one) => sections.includes(one) && has(bodies[one]));
  const placed = new Map<DrawerSection | undefined, DrawerProblem[]>();
  for (const problem of problems) {
    if (problem.onField) continue;
    const at = sectionOfProblem(problem, drawn);
    placed.set(at, [...(placed.get(at) ?? []), problem]);
  }
  const goToFirstProblem = () => {
    // The first in the drawer's order: a box, or a field that marks its own mistake.
    const first = root.current?.querySelector<HTMLElement>('[data-problem], [aria-invalid="true"]');
    first?.scrollIntoView?.({ block: "nearest" });
    first?.focus();
  };
  return (
    <div
      ref={root}
      // The chosen step's drawer: its kinds' colours show, chips included.
      {...LIT}
      className="vx-drawer flex min-w-0 flex-col gap-4"
      data-step-drawer={kind}
    >
      <DrawerHeader
        {...props}
        {...(readOnly ? { onRename: undefined, onDuplicate: undefined, onRemove: undefined } : {})}
        problemCount={problems.length}
        onProblems={goToFirstProblem}
      />
      {sentence && sentence.length > 0 ? (
        <p
          data-sentence=""
          className="m-0 break-words rounded-panel border border-line bg-sunken px-3 py-3 text-body-sm text-ink-muted leading-relaxed"
        >
          <SentenceView parts={sentence} kindOf={kindOf} />
        </p>
      ) : null}
      <fieldset
        disabled={readOnly}
        aria-label={readOnly ? "Read only" : undefined}
        className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
      >
        {placed.get(undefined)?.map((one, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two problems can have the same words
          <ProblemBox key={`${at}:${one.message}`} message={one.message} />
        ))}
        {has(odd) ? odd : null}
        {has(run) ? run : null}
        <InputHeading.Provider value={inputHeading}>
          {drawn.map((section) => (
            <section
              key={section}
              data-section={section}
              aria-label={DRAWER_LABELS[section]}
              className="flex min-w-0 flex-col gap-2"
            >
              {(titles[section] ?? DRAWER_TITLES[section]) ? (
                <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h3 className={HEADING}>{titles[section] ?? DRAWER_TITLES[section]}</h3>
                  {section === "input" ? (
                    <span ref={setInputHeading} data-input-mode="" className="contents" />
                  ) : null}
                </div>
              ) : null}
              {section === "gives" ||
              section === "next" ||
              section === "reaches" ||
              section === "options" ? (
                bodies[section]
              ) : (
                <div
                  className={`flex min-w-0 flex-col gap-3 ${bare.includes(section) ? "" : "rounded-panel border border-line p-3"}`}
                >
                  {bodies[section]}
                </div>
              )}
              {placed.get(section)?.map((one, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two problems can have the same words
                <ProblemBox key={`${at}:${one.message}`} message={one.message} />
              ))}
              {section === "next" ? (
                <p className="m-0 text-meta text-ink-muted">{thenHint}</p>
              ) : null}
            </section>
          ))}
        </InputHeading.Provider>
      </fieldset>
    </div>
  );
}

function DrawerHeader({
  kind,
  name,
  onRename,
  onDuplicate,
  onRemove,
  onClose,
  state,
  problemCount,
  onProblems,
}: StepDrawerProps & { problemCount: number; onProblems: () => void }) {
  const Icon = KIND_ICONS[kind] ?? FileCode2;
  const word = kindWord(kind);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(name);
  const [error, setError] = useState<string>();
  const pencil = useRef<HTMLButtonElement>(null);
  const { onFrame } = useLater();
  const errorId = useId();
  // Another step chosen, or this one renamed: the name shown is the step's, not a half-typed one.
  useEffect(() => {
    setEditing(false);
    setText(name);
    setError(undefined);
  }, [name]);
  const stop = (focus = true) => {
    setEditing(false);
    setError(undefined);
    if (focus) onFrame(() => pencil.current?.focus());
  };
  const commit = () => {
    if (!onRename) return;
    if (text === name) return stop();
    const why = onRename(text);
    if (why) setError(why);
    // Back on the pencil, under the new name.
    else stop();
  };
  const menu = [
    ...(onDuplicate ? [{ label: "Duplicate", onSelect: onDuplicate }] : []),
    ...(onRemove ? [{ label: "Remove", onSelect: onRemove, danger: true, separated: true }] : []),
  ];
  const iconButton = iconClassesOf("quiet", "medium");
  return (
    <header
      {...kindScope(kindFamily(kind), true)}
      className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5"
    >
      <span
        aria-hidden="true"
        className={`row-span-2 flex size-9 items-center justify-center rounded-control border border-line bg-kind-soft text-kind ${KIND_MOTION}`}
      >
        <Icon size={16} />
      </span>
      <div className="col-start-2 row-start-1 flex min-w-0 items-center gap-1">
        {editing ? (
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <input
              // biome-ignore lint/a11y/noAutofocus: the pencil opened it, to type in
              autoFocus
              name="id"
              aria-label="Step name"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              value={text}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setText(event.target.value);
                setError(undefined);
              }}
              onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commit();
                } else if (event.key === "Escape") {
                  // Escape restores the name, and stays in the drawer.
                  event.preventDefault();
                  event.stopPropagation();
                  setText(name);
                  stop();
                }
              }}
              onBlur={() => {
                if (text === name) stop(false);
              }}
              className={`h-8 w-full min-w-0 rounded-control border bg-field px-2 font-mono text-code text-ink outline-none focus-visible:outline-2 focus-visible:outline-ring ${error ? "border-danger" : "border-line-control"}`}
            />
            {error ? (
              <span id={errorId} role="alert" className="text-meta text-danger">
                {error}
              </span>
            ) : null}
          </span>
        ) : (
          <>
            <h2 className="m-0 min-w-0 break-all font-mono text-title font-medium text-ink">
              {name}
            </h2>
            {onRename ? (
              <button
                ref={pencil}
                type="button"
                aria-label={`Rename ${name}`}
                title="Rename. Expressions that read this step follow the new name."
                onClick={() => {
                  setText(name);
                  setError(undefined);
                  setEditing(true);
                }}
                className={iconButton}
              >
                <Pencil size={14} aria-hidden />
              </button>
            ) : null}
          </>
        )}
      </div>
      <div className="col-start-3 row-start-1 flex items-center gap-0.5 self-start">
        {menu.length > 0 ? (
          <Menu
            label={<Ellipsis size={16} aria-hidden />}
            ariaLabel={`More for ${name}`}
            align="end"
            triggerClassName={iconButton}
            items={menu}
          />
        ) : null}
        {onClose ? (
          <button
            type="button"
            aria-label="Close the step's settings"
            title="Close"
            onClick={onClose}
            className={iconButton}
          >
            <X size={16} aria-hidden />
          </button>
        ) : null}
      </div>
      <p className="col-start-2 col-end-4 row-start-2 m-0 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-muted">
        <span className={`inline-flex items-center gap-1 text-kind ${KIND_MOTION}`}>
          <Icon size={14} aria-hidden />
          {word}
        </span>
        {problemCount > 0 ? (
          <button
            type="button"
            onClick={onProblems}
            aria-label={`${problemCount} problem${problemCount === 1 ? "" : "s"} on this step, go to the first`}
            className="border border-danger inline-flex cursor-pointer items-center gap-1 rounded-inner bg-transparent px-1 text-danger hover:bg-danger-soft focus-visible:outline-2 focus-visible:outline-ring"
          >
            <TriangleAlert size={14} aria-hidden />
            {problemCount}
          </button>
        ) : null}
        {state ? <StatePill state={state} /> : null}
      </p>
    </header>
  );
}

/** A problem under its row, in plain words: a red box with no button (owner decision, 0.8.1). */
export function ProblemBox({ message }: { message: string }) {
  return (
    <p
      data-problem=""
      tabIndex={-1}
      className="m-0 flex min-w-0 items-start gap-2 break-words rounded-control border border-danger/45 bg-danger-soft px-3 py-2 text-body-sm text-danger outline-none focus-visible:outline-2 focus-visible:outline-ring"
    >
      <TriangleAlert size={14} aria-hidden className="mt-0.5 shrink-0" />
      <span className="min-w-0">{message}</span>
    </p>
  );
}

/** A list of rows in one box: GIVES, THEN. */
export function DrawerRows({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div
      {...(label ? { role: "group", "aria-label": label } : {})}
      className="flex min-w-0 flex-col divide-y divide-line rounded-panel border border-line"
    >
      {children}
    </div>
  );
}

/**
 * One row: a label, its value, and when it opens something, the way to it (a chevron). The row
 * a section like Reaches or Options is made of; with `onOpen` the whole row is one button, with
 * `expanded` saying whether what it opens is open.
 */
export function DrawerRow({
  label,
  value,
  onOpen,
  expanded,
  icon,
  help,
  children,
}: {
  label: string;
  value: ReactNode;
  onOpen?: (() => void) | undefined;
  /** For a row that opens what is under it in place. */
  expanded?: boolean | undefined;
  /** Drawn before the value. */
  icon?: ReactNode;
  /** Shown only when the row is empty, wrong or focused. */
  help?: string | undefined;
  /** What the row opened, under it. */
  children?: ReactNode;
}) {
  const inner = (
    <>
      <span className="shrink-0 text-body-sm text-ink-muted">{label}</span>
      <span className="flex min-w-0 flex-1 items-center justify-end gap-2 text-right text-body-sm text-ink">
        {icon ? <span className="shrink-0 text-ink-muted">{icon}</span> : null}
        <span className="min-w-0 break-words">{value}</span>
      </span>
      {onOpen ? (
        <ChevronRight
          size={14}
          aria-hidden
          className={`shrink-0 text-ink-muted transition-transform motion-base ${expanded ? "rotate-90" : ""}`}
        />
      ) : null}
    </>
  );
  return (
    <div data-row={label} className="flex min-w-0 flex-col rounded-panel border border-line">
      {onOpen ? (
        <button /* button-look: a row that opens and closes what is under it */
          type="button"
          onClick={onOpen}
          {...(expanded !== undefined ? { "aria-expanded": expanded } : {})}
          className="flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-3 rounded-panel bg-transparent px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-ring"
        >
          {inner}
        </button>
      ) : (
        <div className="flex min-h-11 min-w-0 items-center gap-3 px-3 py-2">{inner}</div>
      )}
      {help ? (
        <p data-help="" className="m-0 px-3 pb-2 text-meta text-ink-muted">
          {help}
        </p>
      ) : null}
      {children ? (
        <div className="flex min-w-0 flex-col gap-3 border-line border-t p-3">{children}</div>
      ) : null}
    </div>
  );
}

/** The summary sentence, its chips the same as the fields'. */
export function SentenceView({
  parts,
  kindOf,
}: {
  parts: readonly SentencePart[];
  kindOf?: ((step: string) => string | undefined) | undefined;
}) {
  return (
    <>
      {parts.map((part, at) => {
        const key = `${at}`;
        if ("text" in part) return <span key={key}>{part.text}</span>;
        if ("gap" in part)
          return (
            <span key={key} data-gap="" className="text-danger">
              {part.gap}
            </span>
          );
        if ("code" in part)
          return (
            <code
              key={key}
              className="rounded-inner border border-line bg-surface px-1 py-px font-mono text-code-sm text-ink"
            >
              {part.code}
            </code>
          );
        if ("step" in part) {
          const Icon = KIND_ICONS[kindOf?.(part.step) ?? ""] ?? FileCode2;
          return (
            <span
              key={key}
              {...kindScope(kindFamily(kindOf?.(part.step)))}
              className="inline-flex items-center gap-1 rounded-inner border border-line bg-surface px-1 py-px align-baseline font-mono text-code-sm text-ink"
            >
              <Icon size={14} aria-hidden className={`text-kind ${KIND_MOTION}`} />
              {part.step}
            </span>
          );
        }
        return <ExpressionChips key={key} expression={part.expr} kindOf={kindOf} />;
      })}
    </>
  );
}

/**
 * What stands between two chips of an expression in a sentence. A field sets them apart with
 * space; a sentence needs the marks: a name is followed by its value, and the parts by a comma.
 */
const between = (before: Chip | undefined, chip: Chip): string =>
  !before
    ? ""
    : before.kind === "key"
      ? ": "
      : chip.kind === "key" || chip.kind === "more"
        ? ", "
        : " ";

/** An expression at rest, as its field draws it: a path is a chip, a literal is text. */
function ExpressionChips({
  expression,
  kindOf,
}: {
  expression: string;
  kindOf?: ((step: string) => string | undefined) | undefined;
}) {
  const chips = chipsOf(expression);
  return (
    <>
      {chips.map((chip, at) => {
        const key = `${at}:${chip.source}`;
        return (
          <Fragment key={key}>
            {between(chips[at - 1], chip)}
            <SentenceChip chip={chip} kindOf={kindOf} />
          </Fragment>
        );
      })}
    </>
  );
}

function SentenceChip({
  chip,
  kindOf,
}: {
  chip: Chip;
  kindOf?: ((step: string) => string | undefined) | undefined;
}) {
  if (chip.kind === "path")
    return (
      <span
        {...kindScope(chipFamily(chip.root, (step) => kindOf?.(step)))}
        className="inline-flex items-center rounded-inner bg-selected px-1 py-px align-baseline font-mono text-code-sm text-ink"
      >
        <span className={`text-kind ${KIND_MOTION}`}>{chip.root}</span>
        <span className="whitespace-pre">{chip.parts.map((one) => ` · ${one}`).join("")}</span>
      </span>
    );
  if (chip.kind === "key") return <span className="font-mono text-code-sm">{chip.name}</span>;
  if (chip.kind === "text") return <span className="text-ink">{chip.text}</span>;
  // How many parts are not shown: words of the sentence, not code.
  if (chip.kind === "more") return <span>{chip.source}</span>;
  return <code className="break-all font-mono text-code-sm text-ink">{chip.source}</code>;
}
