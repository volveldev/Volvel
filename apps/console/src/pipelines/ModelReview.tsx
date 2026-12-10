import { Notice } from "@volvel/ui";
import { ShieldAlert, ShieldQuestion } from "lucide-react";
import { CodeWords } from "../kit/CodeWords.tsx";
import { listOf } from "../kit/format.ts";
import { ImpactPreview, type ImpactTable } from "../kit/pipelines.tsx";
import { Mono, Tag, type TagTone } from "../kit/status.tsx";
import { Link } from "../router.tsx";
import { folderOf, pipelineHref } from "./pipelineRows.ts";

/**
 * What a deploy does to a model's derived table, as the server's review says it (#407). The same
 * for a deploy of console drafts, a promotion and `volvel deploy --preview`, which prints these
 * words.
 */
export interface ModelReview {
  path: string;
  from?: string;
  change: "created" | "updated" | "renamed" | "deleted" | "inputs";
  writeMode: "replace" | "append" | "merge" | "history";
  mergeKey?: string[];
  /** What changed in the model: "SQL", "write mode", "merge key". */
  changed: string[];
  rows: number | null;
  fromScratch: boolean;
  why: string;
  table: string[];
  warnings: string[];
  /** What to check that the review cannot decide: rules it cannot compare (#505). Softer than a warning. */
  notes?: string[];
  /**
   * A full refresh is offered after the deploy: it reads only new rows, and the rows already
   * there were made by other SQL or read by another column (decision 0019 §5).
   */
  fullRefresh?: boolean;
  readers: { kind: string; path: string; how: string }[];
}

const CHANGE: Record<ModelReview["change"], [string, TagTone]> = {
  created: ["New", "live"],
  updated: ["Changed", "draft"],
  renamed: ["Renamed", "draft"],
  deleted: ["Removed", "danger"],
  inputs: ["An input changed", "neutral"],
};

/** What changed in a model, as a sentence: "Its SQL and write mode change." */
export function changedSentence(model: ModelReview): string | undefined {
  if (model.change === "inputs") return "The model is the same; a table it reads changed.";
  if (model.changed.length === 0) return undefined;
  return `Its ${listOf(model.changed)} ${model.changed.length === 1 ? "changes" : "change"}.`;
}

/** One model's lines under its table in the impact preview. */
function ModelAbout({ model, link }: { model: ModelReview; link?: string | undefined }) {
  const changed = changedSentence(model);
  return (
    <div data-model-review={model.path} className="flex min-w-0 flex-col gap-1">
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Tag tone={CHANGE[model.change][1]}>{CHANGE[model.change][0]}</Tag>
        {model.from ? (
          <span className="min-w-0 text-meta text-ink-muted [overflow-wrap:anywhere]">
            from <Mono>{model.from}</Mono>
          </span>
        ) : null}
        {changed ? <span className="text-ink-muted">{changed}</span> : null}
      </span>
      {/* A rebuild is said by the preview's own line; that the table carries on is said here. */}
      {model.fromScratch ? null : (
        <span>
          <CodeWords>{model.why}</CodeWords>
        </span>
      )}
      {model.table.length > 0 ? (
        <ul
          aria-label={`What happens to the columns of ${model.path}`}
          className="m-0 flex list-disc flex-col gap-1 pl-5"
        >
          {model.table.map((line) => (
            <li key={line} className="min-w-0">
              <CodeWords>{line}</CodeWords>
            </li>
          ))}
        </ul>
      ) : null}
      {/* The full refresh the review offers: run from the model's Run menu once it is deployed. */}
      {model.fullRefresh ? (
        <span data-full-refresh-offered="" className="text-body-sm">
          After the deploy, run a full refresh to make every row again
          {link ? (
            <>
              :{" "}
              <Link
                to={pipelineHref(link, folderOf(model.path), model.path)}
                className="text-action underline"
              >
                open {model.path} on its pipeline's page
              </Link>{" "}
              and choose Run a full refresh.
            </>
          ) : (
            "."
          )}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The deploy review's part for models: first what to check (rules looser than an input's, rows a
 * new write mode drops), then, softer, rules the review cannot compare with an input's, then each
 * model's table in the impact preview, with what changed, whether
 * it is rebuilt or carries on, its columns, and what reads it.
 */
export function ModelReviewList({
  models,
  link,
}: {
  models: readonly ModelReview[] | undefined;
  /** The console address of the workspace the deploy goes to: names become links there. */
  link?: string | undefined;
}) {
  if (!models || models.length === 0) return null;
  const warnings = models.flatMap((model) =>
    model.warnings.map((message) => ({ path: model.path, message })),
  );
  const notes = models.flatMap((model) =>
    (model.notes ?? []).map((message) => ({ path: model.path, message })),
  );
  const tables: ImpactTable[] = models.map((model) => ({
    path: model.path,
    builtBy: model.path,
    rows: model.rows,
    fromScratch: model.fromScratch,
    why: model.why,
    readers: model.readers,
    about: <ModelAbout model={model} link={link} />,
  }));
  return (
    <section aria-label="Models and their tables" className="flex min-w-0 flex-col gap-3">
      {warnings.length > 0 ? (
        <Notice tone="attention">
          <span className="flex items-center gap-1.5 font-medium">
            <ShieldAlert aria-hidden="true" size={14} /> Check before deploying
          </span>
          <ul className="mt-1 mb-0 flex flex-col gap-1 pl-5">
            {warnings.map((one) => (
              <li key={`${one.path} ${one.message}`}>
                <CodeWords>{one.message}</CodeWords>
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {notes.length > 0 ? (
        <Notice tone="info">
          <span className="flex items-center gap-1.5 font-medium">
            <ShieldQuestion aria-hidden="true" size={14} /> Rules to check
          </span>
          <ul className="mt-1 mb-0 flex flex-col gap-1 pl-5">
            {notes.map((one) => (
              <li key={`${one.path} ${one.message}`}>
                <CodeWords>{one.message}</CodeWords>
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      <ImpactPreview action="deploy" tables={tables} link={link} />
    </section>
  );
}
