/**
 * A model's preview (#403): its SELECT run on a sample, read-only, as a query runs, with a row
 * limit and the time it may take shown; the columns its derived table will have; and, for a
 * merge, whether its key picks out one row each.
 */
import { Button, type GridColumn, Notice, TextField } from "@volvel/ui";
import { Play } from "lucide-react";
import { useState } from "react";
import { type ApiError, api } from "../api.ts";
import { PermissionTo } from "../kit/Can.tsx";
import { Elapsed } from "../kit/Elapsed.tsx";
import { count } from "../kit/format.ts";
import { formatCombo, keysOf } from "../kit/keys.ts";
import { ReadTable } from "../kit/ReadTable.tsx";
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
  refusal?: { message: string; line?: number; column?: number } | undefined;
  /** When the preview that is running started. */
  started?: string | undefined;
  /** The SQL the answer is for: one typed since is not what it shows. */
  sql?: string | undefined;
}

/**
 * The rows a preview asks for, from the **Rows to preview** field: a whole number from 1 to the
 * most a preview may give, or nothing while the field holds another value.
 */
export function previewLimit(wanted: string, most: number): number | undefined {
  const asked = Number(wanted);
  return Number.isInteger(asked) && asked >= 1 && asked <= most && wanted.trim() !== ""
    ? asked
    : undefined;
}

export function usePreview(root: string) {
  const [state, setState] = useState<PreviewState>({});
  // Kept here, not in the field, so the Preview button and Ctrl+Enter in the SQL ask for the same
  // number of rows (#494).
  const [wanted, setWanted] = useState("100");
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
        refusal: { message: caught.fields?.[0]?.message ?? caught.message, ...(place ?? {}) },
      });
      if (place) onPlace?.(place);
    }
  };
  return { state, run, clear: () => setState({}), wanted, setWanted };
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
  const { wanted, setWanted } = preview;
  const asked = previewLimit(wanted, most);
  const rowsProblem =
    asked === undefined ? `Must be a whole number from 1 to ${count(most)}.` : undefined;
  const { answer, refusal, started } = preview.state;
  const changedSince = preview.state.sql !== undefined && preview.state.sql !== sql;
  const go = () => {
    if (asked === undefined || sql.trim() === "" || !maySql) return;
    void preview.run(
      sql,
      { limit: asked, mergeKey: writeMode === "merge" ? mergeKey : undefined },
      onPlace,
    );
  };

  const grid: GridColumn[] = (answer?.columns ?? []).map((column) => ({
    name: column.name,
    type: column.type === "number" ? "number" : column.type === "json" ? "json" : "text",
  }));
  const rows = (answer?.rows ?? []).map((row, at) => ({
    ...Object.fromEntries(
      (answer?.columns ?? []).map((column, index) => [column.name, row[index]]),
    ),
    __at: String(at),
  }));

  return (
    <section aria-label="Preview" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-[calc(12rem*var(--vx-type-scale,1))]">
          <TextField
            name="previewRows"
            label="Rows to preview"
            type="number"
            required={false}
            value={wanted}
            hint={`Up to ${count(most)}.`}
            {...(rowsProblem ? { error: rowsProblem } : {})}
            onChange={setWanted}
          />
        </div>
        <Button
          variant="primary"
          loading={Boolean(started)}
          disabled={!maySql || sql.trim() === ""}
          onClick={go}
          keys={keysOf("run")}
        >
          <Play aria-hidden="true" size={16} /> Preview
        </Button>
        <p className="m-0 self-center text-body-sm text-ink-muted" aria-live="polite">
          {started ? (
            <>
              Running for <Elapsed from={started} />
              {limits ? `, and stops at ${limits.timeoutSeconds} seconds.` : "."}
            </>
          ) : limits ? (
            `A preview stops after ${limits.timeoutSeconds} seconds.`
          ) : null}
        </p>
      </div>
      {maySql ? (
        <p className="m-0 text-body-sm text-ink-muted">
          The preview reads as you do, so rows your access hides are left out of it. A run of the
          model reads every row.
        </p>
      ) : (
        <Notice tone="plain">
          A preview runs the SQL, which takes <PermissionTo permission="sql:read" />, which a role
          has only when it names it. Ask whoever manages roles in this tenant. The checks still run
          as you type.
        </Notice>
      )}
      {changedSince && (answer || refusal) ? (
        <p className="m-0 text-body-sm text-attention">
          The SQL changed since this preview. Preview again to see what it gives now.
        </p>
      ) : null}
      {refusal ? (
        <Notice tone="danger">
          {refusal.line ? `Line ${refusal.line}, column ${refusal.column}: ` : ""}
          {refusal.message}
        </Notice>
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
          <p className="m-0 text-body-sm text-ink-muted">
            {count(answer.rows.length)} {answer.rows.length === 1 ? "row" : "rows"}
            {answer.truncated ? ", and there are more" : ""} · {count(answer.tookMs)} ms
            {answer.tables.length > 0 ? ` · read ${answer.tables.join(", ")}` : ""}
          </p>
          {answer.rows.length === 0 ? (
            <p className="m-0 rounded-panel border border-line border-dashed px-4 py-3 text-ink-muted">
              The SELECT ran and gave no rows. Its table would be empty.
            </p>
          ) : (
            <ReadTable
              label="A sample of its rows"
              columns={grid}
              rows={rows}
              rowKey={(row) => String(row.__at)}
            />
          )}
        </>
      ) : !refusal && !started && maySql ? (
        <p className="m-0 text-ink-muted">
          Press Preview, or {formatCombo("Mod+Enter")} in the SQL, to see a sample of the rows it
          gives and the columns its table will have.
        </p>
      ) : null}
    </section>
  );
}
