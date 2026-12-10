import { Clock, Code2, Database, FlaskConical, RefreshCw, Table2 } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { count, counted } from "../kit/format.ts";
import { type ModelStatus, writeModeSentence } from "../kit/pipelines.tsx";
import { DraftMark, lookUp, StatePill } from "../kit/status.tsx";
import { Link } from "../router.tsx";
import type { Pipeline, PipelineNode } from "./graph.ts";
import { SAID_ON_CHIP, startWords } from "./lineage.ts";

/**
 * A model as a card and as a chip (#677): the pieces lineage's lanes draw, and the pipeline page
 * (#676) draws its models with. A card says, each on its own line, what the model does, its
 * status with its rows and tests, and what starts it (F14: nothing is cut off). A chip says its
 * status by a dot, and in a word too when it needs a person (F14), so a closed lane still tells
 * the truth.
 */

/** The kind of a model, as its icon says it. */
function KindIcon({ node }: { node: PipelineNode }) {
  const Icon = node.code ? Code2 : node.dataSource ? Database : Table2;
  return <Icon size={16} aria-hidden className="shrink-0 text-ink-subtle" />;
}

/** "Fresh" with its icon, or nothing when the runner did not say (#494). */
const statusOf = (node: PipelineNode): ModelStatus | undefined =>
  node.statusKnown === false ? undefined : (node.status ?? "never_built");

/** What its tests say on the card: "2 pass" after a good run, "Tests failing", or "2 tests". */
function testsWords(node: PipelineNode): string | undefined {
  const tests = node.tests ?? 0;
  if (tests === 0) return undefined;
  const status = statusOf(node);
  if (status === "tests_failing") return undefined;
  if ((status === "fresh" || status === "stale") && node.facts?.last?.status === "succeeded")
    return `${count(tests)} pass`;
  return counted(tests, "test");
}

/** What it does, in one line: the write mode's sentence, said once for every screen (POLISH-002). */
export function doesWords(node: PipelineNode): string {
  if (!node.writeMode) return "";
  return writeModeSentence(node.writeMode, {
    key: node.mergeKey ?? [],
    reads: node.incremental ?? null,
    stored: node.partition,
    copies: Boolean(node.dataSource),
  }).replace(/\.$/, "");
}

/** What starts a model, with what it reads named as the card says it. */
export function modelStartWords(node: PipelineNode, pipeline: Pipeline): string {
  return startWords(
    node.triggers ?? [],
    node.reads.map((id) => {
      const read = pipeline.nodes.get(id);
      return {
        id: read?.dataSource ? read.dataSource.table : id,
        model: read?.kind === "model",
      };
    }),
  );
}

export function ModelCard({
  node,
  pipeline,
  href,
  onSelect,
  selected = false,
  dimmed = false,
  marked,
}: {
  node: PipelineNode;
  pipeline: Pipeline;
  /** Where its name leads: its place on its pipeline's page (lineage). */
  href?: string | undefined;
  /**
   * The pipeline's page (#676): its name is a button that chooses it, and the side panel opens.
   * Pressed with the whole card's words, so a screen reader hears what it chooses.
   */
  onSelect?: (() => void) | undefined;
  /** It is the model chosen: its panel is open. */
  selected?: boolean;
  /** Outside what a search found: drawn faint. */
  dimmed?: boolean;
  /** A search found it. */
  marked?: boolean | undefined;
}) {
  const status = statusOf(node);
  const tests = testsWords(node);
  const failing = status === "failed" || status === "tests_failing" || status === "blocked";
  const name = "min-w-0 break-words font-mono text-code-sm text-ink no-underline hover:underline";
  return (
    <article
      data-model-card={node.id}
      data-draft={node.draft ?? undefined}
      data-selected={selected ? "" : undefined}
      aria-label={`Model ${node.id}`}
      className={`relative flex w-64 shrink-0 flex-col gap-1.5 rounded-control border bg-surface p-3 text-meta ${
        node.draft ? "border-dashed" : ""
      } ${failing ? "border-danger/60" : selected ? "border-action" : "border-line-strong"} ${
        marked || selected ? "ring-2 ring-action" : ""
      } ${dimmed ? "opacity-40" : ""} border-l-4 ${accentOf(status)}`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <KindIcon node={node} />
        {onSelect ? (
          <button
            type="button"
            data-card-button=""
            aria-pressed={selected}
            onClick={onSelect}
            className={`${name} text-start after:absolute after:inset-0 after:rounded-control focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-focus`}
          >
            {breakable(node.id)}
          </button>
        ) : href ? (
          <Link to={href} className={name}>
            {breakable(node.id)}
          </Link>
        ) : (
          <span className={name}>{breakable(node.id)}</span>
        )}
      </span>
      {node.draft ? <DraftMark draft={node.draft} /> : null}
      {node.writeMode ? (
        <span className="flex items-start gap-2 text-ink-muted">
          <RefreshCw size={14} aria-hidden className="mt-[3px] shrink-0" />
          <span className="min-w-0 break-words">{doesWords(node)}</span>
        </span>
      ) : null}
      {/* As the list and the extract's editor say it (#574, #597): the card is where it is seen. */}
      {node.dataSource?.setUp === false ? (
        <span className="break-words text-warning">{node.dataSource.path} is not set up here</span>
      ) : null}
      {node.finding ? (
        <span className="break-words text-danger">{node.finding.headline}</span>
      ) : null}
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {status ? <StatePill state={status} /> : null}
        {node.rows !== null ? (
          <span className="font-mono text-ink-muted">{counted(node.rows, "row")}</span>
        ) : null}
        {tests ? (
          <span className="inline-flex items-center gap-1 text-ink-muted">
            <FlaskConical size={14} aria-hidden />
            {tests}
          </span>
        ) : null}
      </span>
      <span className="mt-1 flex items-start gap-2 border-line border-t pt-2 text-ink-muted">
        <Clock size={14} aria-hidden className="mt-[3px] shrink-0" />
        <span className="min-w-0 break-words">{modelStartWords(node, pipeline)}</span>
      </span>
    </article>
  );
}

/** A status dot, in the status's colour; dashed for a model never built. */
function Dot({ status }: { status: ModelStatus }) {
  const tone = lookUp(status)[2];
  return (
    <span
      aria-hidden
      className={`inline-block size-2 shrink-0 rounded-full ${
        status === "never_built" ? "border border-current border-dashed" : "bg-current"
      } ${tone}`}
    />
  );
}

export function ModelChip({
  node,
  href,
  marked,
  children,
}: {
  node: PipelineNode;
  href: string;
  marked?: boolean | undefined;
  children?: ReactNode;
}) {
  const status = statusOf(node);
  const said = status && SAID_ON_CHIP.includes(status);
  const label = `${node.id}${status ? `, ${lookUp(status)[0]}` : ""}${node.draft ? ", in a draft" : ""}`;
  // The console's Link draws only an anchor: what a chip is and says sits on a span around it.
  return (
    <span
      data-model-chip={node.id}
      data-status={status}
      data-draft={node.draft ?? undefined}
      className="inline-flex max-w-full"
    >
      <Link
        to={href}
        aria-label={label}
        className={`inline-flex min-h-7 max-w-full items-center gap-2 rounded-control border bg-surface px-2 py-1 text-ink no-underline hover:border-action focus-visible:border-action ${
          node.draft ? "border-line-strong border-dashed" : "border-line"
        } ${marked ? "ring-2 ring-action" : ""}`}
      >
        {said && status ? <StatePill state={status} /> : status ? <Dot status={status} /> : null}
        <span className="min-w-0 break-all font-mono text-code-sm">{node.id}</span>
        {node.draft ? (
          <span className="text-ink-subtle text-meta">
            {node.draft === "new" ? "New" : node.draft === "removed" ? "Removing" : "Draft"}
          </span>
        ) : null}
        {children}
      </Link>
    </span>
  );
}

/** A card's left edge, in its status's colour: never green for a model that is not fresh. */
function accentOf(status: ModelStatus | null | undefined): string {
  switch (status) {
    case "failed":
    case "tests_failing":
    case "blocked":
      return "border-l-danger";
    case "stale":
    case "paused":
      return "border-l-attention";
    case "running":
    case "queued":
      return "border-l-action";
    case "fresh":
      return "border-l-success/70";
    default:
      return "border-l-line-strong";
  }
}

/** A path that wraps after a slash or an underscore before it wraps inside a word. */
function breakable(path: string): ReactNode {
  return path.split(/(?<=[/_])/).map((part, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one path, in order, never move
    <Fragment key={at}>
      {at > 0 ? <wbr /> : null}
      {part}
    </Fragment>
  ));
}
