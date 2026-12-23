/**
 * A code model's preview (#526, decision 0017 §8): its saved draft run for real on a worker of
 * the model's pool, its rows checked against its output and shown in its declared columns, and
 * its log beside them in the script editor's log viewer. At most 100 rows and 60 seconds, or the
 * model's limit if lower. Nothing is landed or written to any table. The sibling of a SQL model's
 * preview (`ModelPreview`): the same table for the rows, the same key, the same place.
 */
import { Button, type GridColumn, LogViewer, Notice } from "@volvel/ui";
import { Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { ask, failureText } from "../ask.tsx";
import { Elapsed } from "../kit/Elapsed.tsx";
import { count } from "../kit/format.ts";
import { formatCombo, keysOf } from "../kit/keys.ts";
import { ReadTable } from "../kit/ReadTable.tsx";
import { Code } from "../kit/status.tsx";
import { usePreference } from "../prefs.ts";

/** What the editor says beside the button, and in the confirmation the first time (owner, 2026-12-06). */
export const PREVIEW_WARNING =
  "Preview runs your code on a worker. Its calls to outside services are really made, as in a run. Nothing is written to any table.";

/** A preview's caps (decision 0017 §8), as the server holds them. */
export const PREVIEW_ROWS = 100;
export const PREVIEW_SECONDS = 60;

/** `GET …/model-previews/:id`. */
export interface CodePreviewAnswer {
  runId: string;
  model: string;
  revision: number;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  rows: Record<string, unknown>[] | null;
  stopped: "rows" | "bytes" | null;
  error: string | null;
  failure: {
    code: string;
    message: string;
    stack?: string;
    location?: { file: string; line: number; column: number };
  } | null;
  logs: {
    seq: number;
    time: string;
    level: string;
    message: string;
    fields: Record<string, unknown>;
  }[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** A preview as the editor holds it: the one asked for, and what it has said so far. */
export interface CodePreviewState {
  /** The POST is on its way. */
  starting?: boolean;
  runId?: string | undefined;
  answer?: CodePreviewAnswer | undefined;
  /** Why it could not start, or could not be read. */
  refusal?: string | undefined;
  /** The code it ran: code typed since is not what it shows. */
  code?: string | undefined;
}

const going = (answer: CodePreviewAnswer | undefined) =>
  answer === undefined || answer.status === "queued" || answer.status === "running";

/** Starts a preview of the model's saved draft, and follows it until it ends. */
export function useCodePreview(root: string, path: string) {
  const [state, setState] = useState<CodePreviewState>({});
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  // While it goes, it is read again each second: a preview lasts at most a minute.
  useEffect(() => {
    const id = state.runId;
    if (!id || !going(state.answer)) return;
    let current = true;
    const read = () =>
      api
        .get<CodePreviewAnswer>(`${root}/model-previews/${id}`)
        .then((answer) => {
          if (current) setState((now) => (now.runId === id ? { ...now, answer } : now));
        })
        .catch((error) => {
          if (current) setState((now) => ({ ...now, refusal: failureText(error) }));
        });
    const timer = setTimeout(read, state.answer ? 1000 : 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [root, state.runId, state.answer]);

  const run = useCallback(
    async (code: string) => {
      setState({ starting: true, code });
      try {
        const started = await api.post<{ runId: string }>(`${root}/model-previews`, {
          model: path,
        });
        if (live.current) setState({ runId: started.runId, code });
      } catch (error) {
        if (live.current) setState({ refusal: failureText(error), code });
      }
    },
    [root, path],
  );
  const busy = state.starting === true || (state.runId !== undefined && going(state.answer));
  return { state, run, busy };
}

/** Whether this person has said yes to previewing this model before, and a way to say it. */
function useConfirmedOnce(path: string) {
  // A member's setting (`editor.*`, which the server keeps), at most 4 KB: the newest models kept.
  const [confirmed, keep] = usePreference<string[]>("editor.model-previewed", []);
  const ask = useCallback(async () => {
    if (confirmed.includes(path)) return true;
    const sure = await askToPreview(path);
    if (sure) {
      const next = [...confirmed.filter((one) => one !== path), path];
      while (next.length > 1 && JSON.stringify(next).length > 3800) next.shift();
      keep(next);
    }
    return sure;
  }, [confirmed, keep, path]);
  return ask;
}

const askToPreview = (path: string) =>
  ask.confirm({
    title: `Preview ${path}?`,
    text: PREVIEW_WARNING,
    action: "Preview",
    cancel: "Not now",
  });

/** A column of the output, as the preview's table draws it. */
export interface OutputColumnShown {
  name: string;
  type?: string | undefined;
}

export function CodePreview({
  preview,
  trigger,
  path,
  code,
  columns,
  pool,
  limitSeconds,
  dirty,
  describing,
  describeFailed = false,
  onSaveFirst,
  onPlace,
}: {
  preview: ReturnType<typeof useCodePreview>;
  /** Set to what the button does, so ⌘↵ in the code goes the same way. */
  trigger?: { current: () => void } | undefined;
  path: string;
  /** The code on screen now. */
  code: string;
  /** The columns the output declares, in order; none until it has been read. */
  columns: readonly OutputColumnShown[];
  /** The model's pool, or nothing for the default pool. */
  pool: string | undefined;
  /** The model's own time limit, when it is set. */
  limitSeconds: number | undefined;
  /** Changes not saved yet: the preview runs the saved draft, so they are saved first. */
  dirty: boolean;
  /** A worker is reading the output from the code that was saved. */
  describing: boolean;
  /** The last reading of the output failed: a preview of what was saved would not be checked. */
  describeFailed?: boolean;
  /** Saves the draft; false when it could not be saved. */
  onSaveFirst: () => Promise<boolean>;
  onPlace: (at: { line: number; column?: number }) => void;
}) {
  const confirm = useConfirmedOnce(path);
  const { state, busy } = preview;
  const { answer, refusal } = state;
  const seconds = Math.min(PREVIEW_SECONDS, limitSeconds ?? PREVIEW_SECONDS);
  const poolName = pool ? `"${pool}"` : "default";
  // Saved first, a preview waits for the output to be read from what was saved: its rows are
  // checked against it.
  const [afterSave, setAfterSave] = useState(false);
  useEffect(() => {
    if (!afterSave || describing) return;
    setAfterSave(false);
    if (!describeFailed) void preview.run(code);
  }, [afterSave, describing, describeFailed, preview.run, code]);
  const go = async () => {
    if (busy || describing || afterSave) return;
    if (!(await confirm())) return;
    if (dirty) {
      if (await onSaveFirst()) setAfterSave(true);
      return;
    }
    await preview.run(code);
  };
  if (trigger) trigger.current = () => void go();
  const changedSince = state.code !== undefined && state.code !== code && (answer || refusal);

  const grid: GridColumn[] = columns.map((column) => ({
    name: column.name,
    type:
      column.type === "number" || column.type === "integer"
        ? "number"
        : column.type === "json"
          ? "json"
          : "text",
  }));
  const rows = (answer?.rows ?? []).map((row, at) => ({
    ...Object.fromEntries(columns.map((column) => [column.name, row[column.name]])),
    __at: String(at),
  }));

  return (
    <section aria-label="Preview" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          loading={busy || afterSave}
          disabled={describing}
          onClick={() => void go()}
          keys={keysOf("run")}
        >
          <Play aria-hidden="true" size={16} /> {dirty ? "Save and preview" : "Preview"}
        </Button>
        <p className="m-0 min-w-0 flex-[1_1_16rem] text-body-sm text-ink-muted">
          {PREVIEW_WARNING}
        </p>
      </div>
      <p className="m-0 text-body-sm text-ink-muted" aria-live="polite">
        {describing ? (
          afterSave ? (
            "Saved. The preview starts once the output is read from your code."
          ) : (
            "The preview waits until the output is read from your code."
          )
        ) : state.starting ? (
          "Starting the preview…"
        ) : busy && answer?.status === "running" ? (
          <>
            Running for <Elapsed from={answer.startedAt ?? answer.createdAt} />, and stops at{" "}
            {seconds} seconds or {count(PREVIEW_ROWS)} rows.
          </>
        ) : busy ? (
          <>
            Waiting for a worker of the {poolName} pool (
            <Elapsed from={answer?.createdAt ?? new Date().toISOString()} />
            ). Without one in 30 seconds, the preview is canceled.
          </>
        ) : (
          `It stops at ${count(PREVIEW_ROWS)} rows or ${seconds} seconds, whichever comes first.`
        )}
      </p>
      {changedSince ? (
        <p className="m-0 text-body-sm text-attention">
          The code changed since this preview. Preview again to see what it gives now.
        </p>
      ) : null}
      {refusal ? <Notice tone="danger">The preview could not run: {refusal}</Notice> : null}
      {answer?.failure ? <PreviewFailure failure={answer.failure} onPlace={onPlace} /> : null}
      {answer?.status === "succeeded" ? (
        <>
          <p className="m-0 text-body-sm text-ink-muted" data-preview="succeeded">
            {count(answer.rows?.length ?? 0)} {(answer.rows?.length ?? 0) === 1 ? "row" : "rows"}
            {answer.stopped === "rows"
              ? `: it stopped at ${count(PREVIEW_ROWS)}, a preview's most, and ended the code. A run gives every row.`
              : answer.stopped === "bytes"
                ? ": it stopped where the rows passed 1 MB, a preview's most. A run gives every row."
                : "."}
            {answer.startedAt && answer.finishedAt ? (
              <>
                {" "}
                Took <Elapsed from={answer.startedAt} to={answer.finishedAt} />.
              </>
            ) : null}{" "}
            Nothing was written.
          </p>
          {rows.length === 0 ? (
            <p className="m-0 rounded-panel border border-line border-dashed px-4 py-3 text-ink-muted">
              The code ran and yielded no rows. Its table would be empty.
            </p>
          ) : (
            <ReadTable
              label="The rows the preview gave"
              columns={grid}
              rows={rows}
              rowKey={(row) => String(row.__at)}
            />
          )}
        </>
      ) : null}
      {state.runId ? (
        <section aria-label="The preview's log" className="flex min-w-0 flex-col gap-1">
          <h3 className="m-0 text-body-sm font-semibold">Log</h3>
          <LogViewer
            lines={answer?.logs ?? []}
            live={busy}
            maxHeight="18rem"
            fileName={`${path.replaceAll("/", "-")}-preview-${state.runId.slice(-12)}.log`}
            empty={
              !answer
                ? "Loading…"
                : answer.status === "queued"
                  ? "Nothing yet: no worker has taken the code."
                  : busy
                    ? "Waiting for the first line…"
                    : "The code logged nothing."
            }
          />
        </section>
      ) : !refusal && !state.starting ? (
        <p className="m-0 text-ink-muted">
          Press Preview, or {formatCombo("Mod+Enter")} in the code, to run the saved draft and see
          its rows in the table's columns, and its log.
        </p>
      ) : null}
    </section>
  );
}

/** How a preview ended without its rows, each way in its own words (POLISH-001, POLISH-009). */
function PreviewFailure({
  failure,
  onPlace,
}: {
  failure: NonNullable<CodePreviewAnswer["failure"]>;
  onPlace: (at: { line: number; column?: number }) => void;
}) {
  const tone =
    failure.code === "replaced" || failure.code === "cancelled"
      ? "plain"
      : failure.code === "no_worker"
        ? "attention"
        : "danger";
  const title: Record<string, string> = {
    no_worker: "No worker",
    busy: "Workers are busy",
    replaced: "Replaced by a newer preview",
    cancelled: "Canceled",
    timed_out: "Stopped at the time limit",
    out_of_memory: "Stopped at the memory limit",
    output: "A row does not match the output",
    code_failed: "The code threw",
    lost: "The worker stopped answering",
  };
  return (
    <Notice tone={tone}>
      <span className="flex min-w-0 flex-col gap-2" data-preview-failure={failure.code}>
        <strong>{title[failure.code] ?? "The preview failed"}</strong>
        <span className="[overflow-wrap:anywhere]">{failure.message}</span>
        {failure.code === "no_worker" ? (
          <span>Start a worker of that pool, or pick another pool under Runs on a worker.</span>
        ) : null}
        {/* Said as a model run's page says it (POLISH-002): where, then the stack folded. */}
        {failure.location ? (
          <span className="flex flex-wrap items-center gap-2 text-meta">
            <span>
              Thrown at{" "}
              <Code wrap>
                {failure.location.file}:{failure.location.line}
              </Code>
            </span>
            <Button
              size="small"
              onClick={() =>
                onPlace({
                  line: failure.location?.line as number,
                  column: failure.location?.column as number,
                })
              }
            >
              Go to line {failure.location.line}
            </Button>
          </span>
        ) : null}
        {failure.stack ? (
          <details>
            <summary className="cursor-pointer text-meta">Where in its code</summary>
            <pre
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by the keyboard to scroll it
              tabIndex={0}
              className="m-0 mt-2 max-h-60 overflow-auto rounded-control border border-line bg-sunken p-3 font-mono text-code whitespace-pre"
            >
              {failure.stack}
            </pre>
          </details>
        ) : null}
      </span>
    </Notice>
  );
}
