/**
 * The model editor's settings (#403), each where the file has it, so that what they show is what
 * the file says (parity): what it reads, its columns and who sees its rows. How it updates is
 * `HowItUpdates.tsx` (#680), when it runs `WhenItRuns.tsx` (#681), its tests `ModelTests.tsx` (#683).
 */
import { MultiSelectField, SelectField, TextAreaField, TextField } from "@volvel/ui";
import type { ReactNode } from "react";
import { SectionLabel } from "../kit/layout.tsx";
import { objectHref } from "../kit/objects.tsx";
import { Link } from "../router.tsx";
import { type Policy, RowRulesEditor } from "../screens/RowRules.tsx";
import {
  type ModelBody,
  type ModelChange,
  type ModelInputRead,
  type ModelIssue,
  PLATFORM_COLUMNS,
  settingOf,
} from "./model.ts";

/** A part of the model's settings, as the rail opens them (#679). */
export type SettingsPart =
  | "lineage"
  | "updates"
  | "runs"
  | "tests"
  | "columns"
  | "access"
  | "about";

/** A column the derived table will have: its name, and its type once a preview has said it. */
export interface KnownColumn {
  name: string;
  type?: string | undefined;
}

/** A part of the drawer: a heading, what is wrong with its settings, then the settings. */
function Part({
  label,
  problems,
  children,
}: {
  label: string;
  problems?: readonly ModelIssue[];
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className="flex min-w-0 flex-col gap-2">
      <SectionLabel>{label}</SectionLabel>
      {(problems ?? []).map((problem) => (
        <p
          key={`${problem.field}:${problem.message}`}
          role="alert"
          className="m-0 text-body-sm text-danger"
        >
          {problem.sentence ?? problem.message}
        </p>
      ))}
      {children}
    </section>
  );
}

/** A table a model reads, as a chip: a link to it, or marked when it is not there. */
export function InputChip({
  input,
  link,
  onReveal,
}: {
  input: ModelInputRead;
  link: string;
  onReveal: (at: { line: number; column: number }) => void;
}) {
  const base =
    "inline-flex max-w-full items-center gap-1 rounded-inner border px-1.5 py-0.5 font-mono text-code-sm [overflow-wrap:anywhere]";
  if (input.kind === "unknown") {
    return (
      <button
        type="button"
        data-input={input.name}
        className={`${base} border-danger/40 bg-danger-soft text-danger`}
        onClick={() => onReveal({ line: input.line, column: input.column })}
        aria-label={`${input.name}: not a table of this workspace. Show it in the SQL, line ${input.line}.`}
      >
        {input.name}
        <span className="font-sans text-meta">not found</span>
      </button>
    );
  }
  return (
    <Link
      data-input={input.name}
      to={
        input.kind === "model"
          ? objectHref(link, "model", input.name)
          : `${link}/tables/${input.name}`
      }
      className={`${base} border-line bg-sunken text-ink hover:border-line-strong`}
    >
      {input.name}
      {input.kind === "model" ? (
        <span className="font-sans text-meta text-ink-muted">model</span>
      ) : null}
    </Link>
  );
}

export function ModelSettings({
  root,
  link,
  body,
  change,
  readOnly,
  columns,
  inputs,
  problems,
  onReveal,
  version,
  code,
  extract,
  only,
}: {
  root: string;
  link: string;
  path: string;
  body: ModelBody;
  /** The body as it is deployed, or nothing for a model only a draft makes. */
  deployed: ModelBody | undefined;
  /** A setting changed. `label` names it for Undo; `key` joins changes typed into one field. */
  change: (next: ModelChange, label: string, key?: string) => void;
  readOnly: boolean;
  /** The columns the SELECT gives, or nothing while only the database can say (a `*`). */
  columns: KnownColumn[] | undefined;
  /** The workspace's tables and derived tables, for a column that points to a row of one (#682). */
  tables: string[];
  /** What the check found the SQL reads; nothing until it has answered. */
  inputs: ModelInputRead[] | undefined;
  problems: readonly ModelIssue[];
  onReveal: (at: { line: number; column: number }) => void;
  /** Changes when the body is put back (Undo, a reload): the parts that keep their own state start again. */
  version: number;
  isNew: boolean;
  /** A draft, saved or not, changes the deployed model: what the table becomes waits for its deploy. */
  drafted: boolean;
  /**
   * A code model's own settings (decision 0017; #526): what it declares it reads, in place of the
   * tables its SQL names, and what it runs on a worker with.
   */
  code?: { reads: ReactNode; runsOn: ReactNode } | undefined;
  /**
   * An extract's source table (decision 0018; #527): its one input, in place of the tables a SQL
   * model's SELECT names. Its rows are copied, so its sentence says what it copies.
   */
  extract?: { source: string; table: string } | undefined;
  /**
   * The parts to show, for one of the rail's editors (#679): what it reads and what reads it, how
   * it updates, when it runs, its tests, its columns, who sees its rows. Left out, every part.
   */
  only?: readonly SettingsPart[] | undefined;
}) {
  const show = (part: SettingsPart) => !only || only.includes(part);
  const of = (...settings: string[]) =>
    problems.filter((problem) => settings.includes(settingOf(problem)));
  // What a list of the columns says while they are not known: a code model's come from its output.
  const noColumns = code
    ? "Save the code to read its output's columns."
    : extract
      ? "Choose a table a worker has read to list its columns."
      : "Preview the SQL to list its columns.";
  const names = (columns ?? []).map((column) => column.name);
  const columnOptions = (current: readonly string[] = []) => [
    ...names.map((name) => ({ value: name, label: name })),
    // A column the body names that the SELECT does not give is kept, so the field shows what is saved.
    ...current
      .filter((name) => name && !names.includes(name))
      .map((name) => ({ value: name, label: name })),
  ];

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {show("lineage") ? (
        <Part label="Reads" problems={of(...(code ? ["reads"] : []))}>
          {code ? (
            code.reads
          ) : extract ? (
            extract.source && extract.table ? (
              <ul aria-label="Tables it reads" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                <li className="min-w-0 max-w-full">
                  <Link
                    data-input={`${extract.source}.${extract.table}`}
                    to={`${link}/sources/${extract.source}?item=${encodeURIComponent(extract.table)}`}
                    className="inline-flex max-w-full items-center gap-1 rounded-inner border border-line bg-sunken px-1.5 py-0.5 font-mono text-code-sm text-ink [overflow-wrap:anywhere] hover:border-line-strong"
                  >
                    {extract.source}.{extract.table}
                    <span className="font-sans text-meta text-ink-muted">data source</span>
                  </Link>
                </li>
              </ul>
            ) : (
              <p className="m-0 text-body-sm text-ink-muted">
                Choose a data source and its table to copy.
              </p>
            )
          ) : inputs === undefined ? (
            <p className="m-0 text-body-sm text-ink-muted">Reading the SQL…</p>
          ) : inputs.length === 0 ? (
            <p className="m-0 text-body-sm text-ink-muted">
              Its SQL names no table yet. Name one after <code className="font-mono">from</code>,
              and the editor offers the workspace's tables.
            </p>
          ) : (
            <ul aria-label="Tables it reads" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {inputs.map((input) => (
                <li key={input.name} className="min-w-0 max-w-full">
                  <InputChip input={input} link={link} onReveal={onReveal} />
                </li>
              ))}
            </ul>
          )}
        </Part>
      ) : null}

      {show("columns") ? (
        <Part label="Columns" problems={of("columns", "display", "indexes")}>
          {columns === undefined ? (
            extract ? (
              <p className="m-0 text-body-sm text-ink-muted">
                Its columns are its source table's, as a worker last read them. They are listed once
                a table is chosen.
              </p>
            ) : code ? (
              <p className="m-0 text-body-sm text-ink-muted">
                Its columns are the fields of its code's <code className="font-mono">output</code>,
                in their order. They are listed once a worker has read the output from the saved
                code.
              </p>
            ) : (
              <p className="m-0 text-body-sm text-ink-muted">
                Its columns are the SELECT's. They are listed once the SQL names them, or once it is
                previewed when it selects <code className="font-mono">*</code>.
              </p>
            )
          ) : (
            <>
              <ul aria-label="Its columns" className="m-0 flex list-none flex-col gap-2 p-0">
                {columns.map((column) => (
                  <li key={column.name} className="flex min-w-0 flex-col gap-1">
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <code className="font-mono text-code [overflow-wrap:anywhere]">
                        {column.name}
                      </code>
                      {column.type ? (
                        <span className="text-meta text-ink-muted">{column.type}</span>
                      ) : null}
                    </span>
                    <TextField
                      name={`column-${column.name}`}
                      label={`What ${column.name} holds`}
                      labelHidden
                      required={false}
                      maxLength={500}
                      placeholder="What it holds"
                      disabled={readOnly}
                      value={body.columns?.[column.name]?.description ?? ""}
                      onChange={(text) =>
                        change(
                          {
                            columns: {
                              ...body.columns,
                              [column.name]: { ...body.columns?.[column.name], description: text },
                            },
                          },
                          `the note on ${column.name}`,
                          `note-${column.name}`,
                        )
                      }
                    />
                  </li>
                ))}
              </ul>
              <p className="m-0 text-meta text-ink-muted">
                Volvel adds {PLATFORM_COLUMNS.join(", ")} to every row.
              </p>
            </>
          )}
          <SelectField
            name="display"
            label="Shown as"
            hint="The column that stands for a row where it is shown in place of its ID."
            value={body.display ?? ""}
            disabled={readOnly}
            options={[
              { value: "", label: "Its name, else its title, else its first text column" },
              ...columnOptions(body.display ? [body.display] : []),
            ]}
            onChange={(next) =>
              change({ display: next || undefined }, "the change to how a row is shown")
            }
          />
          <MultiSelectField
            label="Index"
            hint="Columns to look rows up by quickly. One index on them all; a merge's key has its own."
            value={body.indexes?.[0] ?? []}
            options={columnOptions(body.indexes?.[0])}
            disabled={readOnly}
            empty={columns ? "Nothing matches." : noColumns}
            onChange={(next) =>
              change(
                {
                  indexes:
                    next.length > 0
                      ? [next.slice(0, 5), ...(body.indexes ?? []).slice(1)]
                      : (body.indexes ?? []).slice(1),
                },
                "the change to the index",
              )
            }
          />
          {(body.indexes?.length ?? 0) > 1 ? (
            <p className="m-0 text-meta text-ink-muted">
              And {(body.indexes?.length ?? 1) - 1} more, kept as the file has them:{" "}
              {(body.indexes ?? [])
                .slice(1)
                .map((one) => one.join(", "))
                .join("; ")}
              .
            </p>
          ) : null}
        </Part>
      ) : null}

      {show("access") ? (
        <Part label="Who sees its rows" problems={of("rules")}>
          <p className="m-0 text-body-sm text-ink-muted">
            A model reads every row of what it reads. Its table has its own rules, and its own{" "}
            <code className="font-mono">data:read</code>: rows of an input that some people may not
            see can reach its table.
          </p>
          <RowRulesEditor
            key={version}
            policy={(body.rules ?? { type: "open" }) as Policy}
            columns={(columns ?? []).map((column) => ({
              name: column.name,
              // Until a preview says, a column may be compared as text: the check says if it cannot.
              type: column.type === "number" ? "integer" : (column.type ?? "text"),
            }))}
            root={root}
            readsOnly
            readOnly={readOnly}
            onChange={(policy) => change({ rules: policy }, "the change to who sees rows")}
          />
        </Part>
      ) : null}

      {show("about") ? (
        <Part label="About" problems={of("description")}>
          <TextAreaField
            name="description"
            label="What it is for"
            rows={2}
            maxLength={500}
            disabled={readOnly}
            value={body.description ?? ""}
            onChange={(text) => change({ description: text }, "the description", "description")}
          />
        </Part>
      ) : null}
    </div>
  );
}
