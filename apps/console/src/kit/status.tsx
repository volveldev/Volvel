import {
  Ban,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleHelp,
  CircleMinus,
  CircleOff,
  CirclePause,
  CircleSlash,
  CircleX,
  Clock,
  ClockAlert,
  GitBranch,
  Hourglass,
  Info,
  Layers,
  LinkBroken,
  LoaderCircle,
  Lock,
  type LucideIcon,
  Mail,
  Monitor,
  OctagonMinus,
  PencilLine,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  ToggleRight,
  TriangleAlert,
  UserRoundCheck,
} from "lucide-react";
import type { ReactNode } from "react";
import { clock } from "./format.ts";
import { type OwnedIn, ownedInWord } from "./ownership.ts";
import { Breakable } from "./Truncate.tsx";

/**
 * What a run, a flow run or a step is doing, as the server says it (`state`):
 * one vocabulary for every screen.
 */
export type RunState =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_time"
  | "succeeded"
  | "failed"
  | "canceled"
  | "skipped";

/**
 * The states of a run that is not over: the ones that can be canceled. One rule for the Runs row
 * menu and the run page.
 */
export const LIVE_STATES: readonly RunState[] = [
  "queued",
  "running",
  "waiting_approval",
  "waiting_time",
];

type Tone = "neutral" | "subtle" | "action" | "attention" | "success" | "danger";
const TONE: Record<Tone, string> = {
  neutral: "text-ink-muted",
  subtle: "text-ink-subtle",
  action: "text-action",
  attention: "text-attention",
  success: "text-success",
  danger: "text-danger",
};

/**
 * Every state the console shows, in one map: a word, an icon and a tone. If a
 * value changes over an object's life it is a state, shown with `StatePill`.
 * If it is fixed when the object is made (its kind, where it comes from) it is
 * a `Tag`; if it is a number, a `Badge`.
 */
const STATES = {
  // A run's states, and a step's.
  queued: ["Queued", Clock, "neutral"],
  running: ["Running", LoaderCircle, "action"],
  waiting_approval: ["Waiting for approval", UserRoundCheck, "attention"],
  waiting_time: ["Waiting", Hourglass, "attention"],
  succeeded: ["Succeeded", CircleCheck, "success"],
  failed: ["Failed", CircleX, "danger"],
  canceled: ["Canceled", CircleSlash, "neutral"],
  skipped: ["Skipped", CircleDashed, "subtle"],
  // Something waiting on someone, or on a time.
  waiting: ["Waiting", CirclePause, "attention"],
  approved: ["Approved", CircleCheck, "success"],
  declined: ["Declined", CircleX, "danger"],
  // Lifecycle: what was written, and what runs.
  new: ["Not saved", CircleDashed, "subtle"],
  draft: ["Draft", PencilLine, "action"],
  unsaved: ["Unsaved changes", PencilLine, "attention"],
  deployed: ["Deployed", CircleCheck, "success"],
  repository: ["In the repository", GitBranch, "neutral"],
  retired: ["Retired", CircleMinus, "subtle"],
  outdated: ["Older version", TriangleAlert, "attention"],
  // A branch against what the workspace runs.
  never_pushed: ["Not pushed yet", CircleDashed, "subtle"],
  synced: ["In sync", CircleCheck, "success"],
  ahead: ["Ahead of the branch", CircleAlert, "attention"],
  behind: ["Behind the branch", CircleAlert, "attention"],
  conflict: ["Conflict", TriangleAlert, "danger"],
  sync_failed: ["Last sync failed", CircleX, "danger"],
  // Availability: of a person, a key or a grant.
  active: ["Active", CircleCheck, "success"],
  invited: ["Invited", Mail, "attention"],
  suspended: ["Suspended", CirclePause, "attention"],
  disabled: ["Disabled", Ban, "subtle"],
  revoked: ["Revoked", Ban, "danger"],
  expired: ["Expired", Clock, "subtle"],
  ended: ["Ended", CircleMinus, "subtle"],
  // A switch. Paused is also a model whose schedule and "inputs changed" are paused.
  on: ["On", ToggleRight, "success"],
  off: ["Off", CircleOff, "subtle"],
  paused: ["Paused", CirclePause, "attention"],
  // A model and its derived table (#402), beside queued, running, failed and paused above. What
  // each means for the rows people read is `modelStatusSentence` in `pipelines.tsx`.
  fresh: ["Fresh", CircleCheck, "success"],
  stale: ["Stale", ClockAlert, "attention"],
  tests_failing: ["Tests failing", ShieldX, "danger"],
  blocked: ["Blocked", OctagonMinus, "attention"],
  never_built: ["Never built", CircleDashed, "subtle"],
  // A partition of a derived table (decision 0021 §5), beside the run states above: rows no run
  // recorded (from before it was partitioned, a full refresh, a clone or an import), or none.
  built_no_record: ["Built, no record", CircleDot, "neutral"],
  never_run: ["Never run", CircleDashed, "subtle"],
  // Health: whether something answers, or was proved.
  ok: ["OK", CircleCheck, "success"],
  unchecked: ["Not tested", CircleDashed, "subtle"],
  verified: ["Verified", ShieldCheck, "success"],
  unverified: ["Not verified", ShieldAlert, "attention"],
  // A person's email address: proved by a mailed link, or by their identity provider.
  email_proved: ["Proved", ShieldCheck, "success"],
  email_unproved: ["Not proved", ShieldAlert, "subtle"],
  awaiting_proof: ["Waiting for the link", Mail, "attention"],
  bound: ["Set up here", CircleCheck, "success"],
  unbound: ["Not set up here", LinkBroken, "attention"],
  disconnected: ["Not connected", LinkBroken, "attention"],
  posted: ["Posted", CircleCheck, "success"],
  not_posted: ["Not posted", CircleX, "danger"],
  allowed: ["Allowed", CircleCheck, "success"],
  denied: ["Denied", Ban, "danger"],
  // Notes.
  warning: ["Needs attention", TriangleAlert, "attention"],
  info: ["Note", Info, "action"],
  locked: ["Read-only", Lock, "neutral"],
  unknown: ["Unknown", CircleHelp, "neutral"],
} satisfies Record<string, [label: string, icon: LucideIcon, tone: Tone]>;

export type State = keyof typeof STATES;
export const STATE_NAMES = Object.keys(STATES) as State[];

/** A state's word, icon and tone. A value this console does not know is shown as it is. */
export const lookUp = (state: string): [string, LucideIcon, string] => {
  const known = Object.hasOwn(STATES, state) ? STATES[state as State] : undefined;
  if (!known) return [state || "Unknown", CircleHelp, TONE.neutral];
  return [known[0], known[1], TONE[known[2] as Tone]];
};

/**
 * A state as an icon and a word in its color, never a filled chip, so color is
 * never the only sign. `children` says the same state in more words; `detail`
 * follows it, muted. A run waiting for a time says until when, given `until`.
 * Running is the one thing that moves, and not under reduced motion.
 */
export function StatePill({
  state,
  children,
  detail,
  until,
}: {
  state: State | (string & {});
  children?: ReactNode;
  detail?: ReactNode;
  until?: string | null | undefined;
}) {
  const [label, Icon, tone] = lookUp(state);
  const word = state === "waiting_time" && until ? `Waiting until ${clock(until)}` : label;
  // A state's words are never cut: a label that does not fit wraps at its spaces, and what follows
  // it (the detail) wraps under it before it takes the label's room. A cell too narrow for both
  // shows the whole of each in two lines, never "Reach…" or a stray "4…".
  const shown = typeof children === "string" ? children : children === undefined ? word : null;
  const oneWord = shown !== null && !/\s/.test(shown);
  return (
    <span data-state-pill="" className="inline-flex max-w-full flex-wrap items-baseline gap-x-1.5">
      <span className="inline-flex min-w-0 max-w-full items-start gap-1.5">
        <Icon
          aria-hidden="true"
          size={14}
          className={`mt-[3px] shrink-0 ${tone} ${state === "running" ? "animate-spin-slow" : ""}`}
        />
        <span
          data-label=""
          // A word is never broken, and it does not shrink: a table cell that may break anywhere would otherwise give it less than its width (round 6).
          className={`break-words ${oneWord ? "shrink-0 whitespace-nowrap" : "min-w-0"} ${tone}`}
        >
          {children ?? word}
        </span>
      </span>
      {detail ? (
        <span data-detail="" className="min-w-0 break-words text-meta text-ink-subtle">
          {/* A name in it (a database, a host) wraps after its marks, not inside a word (#930). */}
          {typeof detail === "string" ? <Breakable>{detail}</Breakable> : detail}
        </span>
      ) : null}
    </span>
  );
}

export const stateOf = (status: string): State =>
  (Object.hasOwn(STATES, status) ? status : "unknown") as State;

/** A run state's word, for places that show no icon, such as a node's accessible name. */
export const stateLabel = (state: State) => lookUp(state)[0];

/** The color of a run state, as a token, for drawings such as a flow's graph. */
export const STATE_STROKE: Record<RunState, string> = {
  queued: "var(--vx-ink-muted)",
  running: "var(--vx-action)",
  waiting_approval: "var(--vx-attention)",
  waiting_time: "var(--vx-attention)",
  succeeded: "var(--vx-success)",
  failed: "var(--vx-danger)",
  canceled: "var(--vx-ink-muted)",
  skipped: "var(--vx-ink-subtle)",
};

const TONE_STROKE: Record<Tone, string> = {
  neutral: "var(--vx-ink-muted)",
  subtle: "var(--vx-ink-subtle)",
  action: "var(--vx-action)",
  attention: "var(--vx-attention)",
  success: "var(--vx-success)",
  danger: "var(--vx-danger)",
};

/**
 * The color of any state, as a token, for drawings that show no word (a graph's minimap, a
 * card's edge): the tone its pill is drawn in. A state this console does not know is muted.
 */
export const stateStroke = (state: string): string => {
  const known = Object.hasOwn(STATES, state) ? STATES[state as State] : undefined;
  return TONE_STROKE[(known?.[2] ?? "neutral") as Tone];
};

export type TagTone =
  "dev" | "production" | "draft" | "repository" | "live" | "neutral" | "attention" | "danger";

const TAGS: Record<TagTone, string> = {
  dev: "border-action/45 text-action",
  /** Filled, where everything else is outlined: production is the one thing never to miss. */
  production: "border-attention bg-attention text-canvas",
  draft: "border-action/60 border-dashed text-action",
  repository: "border-line-strong text-ink-muted",
  live: "border-success/45 text-success",
  neutral: "border-line-strong text-ink-muted",
  /** Something to notice that is not production, such as an operator's action. */
  attention: "border-attention/45 text-attention",
  danger: "border-danger/45 text-danger",
};

/** A tag in capitals, outlined (production filled): an environment, where something comes from, or a lifecycle. */
export function Tag({
  tone = "neutral",
  wrap = false,
  children,
}: {
  tone?: TagTone;
  /** Words that may break at their spaces in a narrow cell, rather than be cut at its edge. */
  wrap?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      // Wrapped, its words break at their spaces only, even in a cell that breaks anywhere: never
      // "REPOSIT / ORY" (#675).
      className={`inline-flex items-center gap-1 rounded-inner border px-1.5 py-1 font-mono text-tag uppercase ${wrap ? "max-w-full [overflow-wrap:normal] [word-break:normal]" : "shrink-0 whitespace-nowrap"} ${TAGS[tone]}`}
    >
      {children}
    </span>
  );
}

/** What a draft does to a thing that is listed: makes it, changes it, or removes it. */
export type DraftChange = "new" | "changed" | "removed";

/**
 * The one mark of a draft, wherever a thing with a draft is listed or open: "Draft, never
 * deployed" for one a draft makes, "Draft" for one it changes, "Removing" for one it removes.
 * Nothing when there is no draft. `children` says it in other words where the place needs them
 * ("Not published"). The pipeline graph marks a model in a draft with it too (#404).
 */
export function DraftMark({
  draft,
  children,
}: {
  draft: DraftChange | boolean | null | undefined;
  children?: ReactNode;
}) {
  if (!draft) return null;
  const word =
    draft === "new" ? "Draft, never deployed" : draft === "removed" ? "Removing" : "Draft";
  return <StatePill state="draft">{children ?? word}</StatePill>;
}

/** Each place's icon: a short badge carries one (F14). */
const PLACE_ICON: Record<OwnedIn | "both", LucideIcon> = {
  repository: GitBranch,
  console: Monitor,
  both: Layers,
};

/**
 * Where a thing is kept, in the same words everywhere: "In the repository" or "In the console",
 * with its icon. Fixed when the thing is made, so a tag and not a state. `ownedIn` in
 * `ownership.ts` turns a resource's `ownership` into the place. `short` is the word alone, under
 * a heading that says the rest ("Lives in": Repository, Console, or Both for a pipeline kept in
 * both, #675); it is read out in full.
 */
export function OwnershipTag({
  place,
  short = false,
}: {
  place: OwnedIn | "both";
  short?: boolean;
}) {
  const Icon = PLACE_ICON[place];
  const word = place === "both" ? "In both" : ownedInWord(place);
  const shown = short
    ? place === "both"
      ? "Both"
      : place === "repository"
        ? "Repository"
        : "Console"
    : word;
  // Three words, longer than the one-word tags it replaced: in a narrow cell they wrap.
  return (
    <Tag wrap tone={place === "repository" ? "repository" : "neutral"}>
      <Icon aria-hidden="true" size={14} className="shrink-0" />
      {short ? (
        <>
          <span aria-hidden="true">{shown}</span>
          <span className="sr-only">{word}</span>
        </>
      ) : (
        word
      )}
    </Tag>
  );
}

/** The environment of a workspace, the same everywhere: production is always amber. */
export function EnvTag({ type }: { type: "production" | "dev" }) {
  return (
    <Tag tone={type === "production" ? "production" : "dev"}>
      {type === "production" ? "Production" : "Dev"}
    </Tag>
  );
}

/**
 * A name as it is typed: a path, a header, a command. `wrap` lets a long one break anywhere.
 * `nowrap` keeps a short command such as `volvel tenant export` on one line in a paragraph.
 */
export function Code({
  children,
  wrap = false,
  nowrap = false,
}: {
  children: ReactNode;
  wrap?: boolean;
  nowrap?: boolean;
}) {
  const extra = wrap ? " break-all" : nowrap ? " whitespace-nowrap" : "";
  return <code className={`font-mono text-code${extra}`}>{children}</code>;
}

/** Counts, durations, identifiers and versions are set in the code face, so columns line up. */
export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  // A key such as `decides_approvals` wraps after its underscores, never inside a word (#876).
  return (
    <span className={`font-mono text-code ${className}`}>
      {typeof children === "string" ? <Breakable>{children}</Breakable> : children}
    </span>
  );
}

/** One name a row reaches, as a chip: a table, a connection. */
export interface NameChip {
  name: string;
  /** What it is, said to a screen reader and in its tooltip: "table", "connection". */
  what: string;
  icon?: ReactNode;
}

/**
 * The names a row reaches, as chips (#858, board 1): `pets`, `clinics`, `appointments`, then `+1`
 * for the rest, whose names are in its tooltip. Each chip's icon says what it is.
 */
export function NameChips({ chips, most = 3 }: { chips: readonly NameChip[]; most?: number }) {
  const shown = chips.slice(0, most);
  const rest = chips.slice(most);
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {shown.map((chip) => (
        <span
          key={`${chip.what}:${chip.name}`}
          title={`${chip.what} ${chip.name}`}
          className="inline-flex max-w-full items-center gap-1 rounded-inner border border-line px-1.5 py-0.5 font-mono text-code-sm text-ink"
        >
          {chip.icon ? <span className="shrink-0 text-ink-subtle">{chip.icon}</span> : null}
          <span className="sr-only">{chip.what} </span>
          <span className="min-w-0 truncate">{chip.name}</span>
        </span>
      ))}
      {rest.length > 0 ? (
        <span
          title={rest.map((chip) => `${chip.what} ${chip.name}`).join(", ")}
          className="text-meta text-ink-subtle tabular-nums"
        >
          <span aria-hidden="true">+{rest.length}</span>
          <span className="sr-only">
            and {rest.map((chip) => `${chip.what} ${chip.name}`).join(", ")}
          </span>
        </span>
      ) : null}
    </span>
  );
}
