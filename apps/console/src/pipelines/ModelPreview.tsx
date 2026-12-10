/**
 * A model's preview (#403): its SELECT run on a sample, read-only, as a query runs, with a row
 * limit (the workbench's chip, #674) and the time it may take shown; the columns its derived
 * table will have; and, for a merge, whether its key picks out one row each.
 */
import { Button, Notice } from "@volvel/ui";
import { Play } from "lucide-react";
import { useState } from "react";
import { type ApiError, api } from "../api.ts";
import { PermissionTo } from "../kit/Can.tsx";
import { Elapsed } from "../kit/Elapsed.tsx";
import { count } from "../kit/format.ts";
import { keysOf } from "../kit/keys.ts";
import { LEFT_OUT, LimitChip, RowsView, rowsNote, runHint } from "../kit/SqlWorkbench.tsx";
import { Code } from "../kit/status.tsx";
import { PLATFORM_COLUMNS } from "./model.ts";

/** What the preview route answers. */
export interface PreviewAnswer {
  columns: { name: string; type: string }[];
  rows: unknown[][];
  truncated: boolean;
  tables: string[];
  tookMs: number;
  timeoutSeconds: number;
  keyRepeats: null | { count: number; examples: { values: unknown[]; rows: number }[] };
}

/** Where in the SQL a refusal points, read from the path the API gives it. */
function placeOf(error: ApiError): { line: number; column: number } | undefined {
  const at = /\/(\d+):(\d+)$/.exec(error.fields?.[0]?.path ?? "");
  return at ? { line: Number(at[1]), column: Number(at[2]) } : undefined;
}

/** The preview's state, kept by the editor so that it stays when the drawer or the view changes. */
export interface PreviewState {
  answer?: PreviewAnswer | undefined;
  refusal?: { message: string; line?: number; column?: number; code?: string } | undefined;
  /** When the preview that is running started. */
  started?: string | undefined;
  /** The SQL the answer is for: one typed since is not what it shows. */
  sql?: string | undefined;
}

/** The rows a preview asks for: the limit chip's choice, held to the most a preview may give. */
export function previewLimit(limit: number, most: number): number {
  return Math.max(1, Math.min(limit, most));
}

export function usePreview(root: string) {
  const [state, setState] = useState<PreviewState>({});
  // Kept here, not in the chip, so the Preview button and Ctrl+Enter in the SQL ask for the same
  // number of rows (#494).
  const [limit, setLimit] = useState(100);
  const run = async (
    sql: string,
    options: { limit: number; mergeKey?: string[] | undefined },
    onPlace?: (at: { line: number; column: number }) => void,
  ) => {
    if (state.started) return;
    setState((now) => ({ ...now, started: new Date().toISOString(), refusal: undefined }));
    try {
      const answer = await api.post<PreviewAnswer>(`${root}/models/preview`, {
        sql,
        limit: options.limit,
        ...(options.mergeKey && options.mergeKey.length > 0 ? { mergeKey: options.mergeKey } : {}),
      });
      setState({ answer, sql });
    } catch (error) {
      const caught = error as ApiError;
      const place = placeOf(caught);
      setState({
        sql,
        refusal: {
          message: caught.fields?.[0]?.message ?? caught.message,
          ...(caught.code ? { code: caught.code } : {}),
          ...(place ?? {}),
        },
      });
      if (place) onPlace?.(place);
    }
  };
  return { state, run, clear: () => setState({}), limit, setLimit };
}

export function ModelPreview({
  preview,
  sql,
  mergeKey,
  writeMode,
  limits,
  maySql,
  onPlace,
}: {
  preview: ReturnType<typeof usePreview>;
  sql: string;
  mergeKey: string[] | undefined;
  writeMode: string;
  /** What a preview may do, as the check says: the most rows and how long it may take. */
  limits: { timeoutSeconds: number; mostRows: number } | undefined;
  /** Whether whoever is here may run SQL of their own (`sql:read`). */
  maySql: boolean;
  onPlace: (at: { line: number; column: number }) => void;
}) {
  const most = limits?.mostRows ?? 1000;
  const asked = previewLimit(preview.limit, most);
  const { answer, refusal, started } = preview.state;
  const changedSince = preview.state.sql !== undefined && preview.state.sql !== sql;
  const go = () => {
    if (sql.trim() === "" || !maySql) return;
    void preview.run(
      sql,
      { limit: asked, mergeKey: writeMode === "merge" ? mergeKey : undefined },
      onPlace,
    );
  };
  const rowsState = {
    started,
    answer: answer ? { ...answer, tookMs: answer.tookMs } : undefined,
    refusal,
  };
  const note = rowsNote(rowsState);

  return (
    <section aria-label="Preview" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          variant="primary"
          loading={Boolean(started)}
          disabled={!maySql || sql.trim() === ""}
          onClick={go}
          keys={keysOf("run")}
        >
          <Play aria-hidden="true" size={16} /> Preview
        </Button>
        <LimitChip value={asked} most={most} onChange={preview.setLimit} />
        {note ? (
          <span className="font-mono text-code-sm text-ink-subtle tabular-nums">{note}</span>
        ) : null}
        <p className="m-0 text-meta text-ink-muted" aria-live="polite">
          {started ? (
            <>
              Running for <Elapsed from={started} />
              {limits ? `, and stops at ${limits.timeoutSeconds} seconds.` : "."}
            </>
          ) : maySql ? (
            <>
              {limits ? `A preview stops after ${limits.timeoutSeconds} seconds. ` : null}
              {LEFT_OUT}
            </>
          ) : null}
        </p>
      </div>
      {maySql ? null : (
        <Notice tone="plain">
          A preview runs the SQL, which takes <PermissionTo permission="sql:read" />. The checks
          still run as you type.
        </Notice>
      )}
      {changedSince && (answer || refusal) ? (
        <p className="m-0 text-body-sm text-attention">
          The SQL changed since this preview. Preview again to see what it gives now.
        </p>
      ) : null}
      {answer ? (
        <>
          <section aria-label="Its table's columns" className="flex min-w-0 flex-col gap-1">
            <h3 className="m-0 text-body-sm font-semibold">Its table's columns</h3>
            <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-body-sm">
              {answer.columns.map((column) => (
                <li key={column.name} className="min-w-0">
                  <Code wrap>{column.name}</Code>{" "}
                  <span className="text-ink-muted">{column.type}</span>
                </li>
              ))}
            </ul>
            <p className="m-0 text-meta text-ink-muted">
              And {PLATFORM_COLUMNS.join(", ")}, which Volvel adds. The deploy sets each column's
              type from the SQL.
            </p>
          </section>
          {writeMode === "merge" && (mergeKey?.length ?? 0) > 0 && answer.keyRepeats ? (
            answer.keyRepeats.count === 0 ? (
              <p className="m-0 text-body-sm text-success">
                Each value of the key is on one row, as a merge needs.
              </p>
            ) : (
              <Notice tone="danger">
                {count(answer.keyRepeats.count)}{" "}
                {answer.keyRepeats.count === 1 ? "value of the key is" : "values of the key are"} on
                more than one row, and a merge needs one row for each. For example:{" "}
                {answer.keyRepeats.examples
                  .map((one) => `${one.values.map(String).join(", ")} (${count(one.rows)} rows)`)
                  .join("; ")}
                .
              </Notice>
            )
          ) : null}
        </>
      ) : null}
      {started ? null : (
        <div className="-mx-3">
          <RowsView
            state={{ answer: rowsState.answer, refusal }}
            label="A sample of its rows"
            empty="The SELECT ran and gave no rows. Its table would be empty."
            onPlace={(at) => onPlace({ line: at.line, column: at.column ?? 1 })}
            idle={
              maySql ? <>{runHint("Preview")} A sample of the rows it gives shows here.</> : null
            }
          />
        </div>
      )}
    </section>
  );
}
