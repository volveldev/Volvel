/**
 * The SQL workbench (#674): one piece for Queries and the model editor (POLISH-002; F7 "Two
 * editors for one job"). Tables on the left, in one browser with the same sections, words and
 * counts on both screens; the SQL in the middle; the rows below, in tabs. A row limit is a chip,
 * not a field with help under it (F2, F4).
 *
 * The browser's width, the tables opened in it and the rows tab chosen are kept per workspace,
 * with the member's other settings, so a reload finds them as they were (POLISH-006, F10).
 */
import * as fuzzy from "@volvel/markup/fuzzy";
import {
  type GridColumn,
  iconClassesOf,
  Menu,
  type TabItem,
  Tabs,
  Tree,
  type TreeNode,
} from "@volvel/ui";
import {
  ChevronDown,
  Database,
  FileText,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Table2,
} from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { type ApiError, api, type Loaded, useLoad } from "../api.ts";
import type { CodeEditorHandle } from "../editor/CodeEditor.tsx";
import { usePreference } from "../prefs.ts";
import { Elapsed } from "./Elapsed.tsx";
import { type Folders, FolderTable, useFolders } from "./FolderTable.tsx";
import { nameOf } from "./folderTree.ts";
import { count } from "./format.ts";
import { formatCombo } from "./keys.ts";
import { ErrorState } from "./LoadState.tsx";
import { useWide, WIDE } from "./layout.tsx";
import { ReadTable } from "./ReadTable.tsx";
import { SplitPane } from "./SplitPane.tsx";
import { DraftMark } from "./status.tsx";

/** A table as `…/queries/schema` gives it. */
export interface WorkbenchTable {
  name: string;
  /** False for a table whose path is too long for SQL to name: it can only be put on a page. */
  inSql?: boolean;
  display: string | null;
  /** For a derived table, the model that builds it (decision 0013). */
  builtBy?: string | null;
  /** About how many rows it holds, to whoever may see that on Data › Tables. */
  rows?: number;
  /** For a derived table whose model merges or keeps a history, its key's columns. */
  key?: string[];
  columns: {
    name: string;
    type: string;
    references: string | null;
    /** Whether no two rows hold the same value in it. */
    unique?: boolean;
    values?: { value: string; label?: string; color?: string }[];
  }[];
}

/** What `…/queries/schema` gives: what a query can name, and what the caller may do. */
export interface WorkbenchSchema {
  tables: WorkbenchTable[];
  functions: string[];
  /** Whether whoever is here holds `sql:read`. */
  maySql: boolean;
  /** Whether whoever is here may keep a query as a draft: whether they hold `resource:write`. */
  maySave?: boolean;
  /** The most rows one run of a query may ask for. */
  mostRows?: number;
}

/** A saved query, as the browser lists it. */
export interface BrowserQuery {
  path: string;
  title?: string;
  draft: "new" | "changed" | "removed" | null;
  /** The deployed path, when a draft renames the query. */
  renamedFrom?: string;
}

const PLAIN = /^[a-z_][a-z0-9_]*$/;

/** A table or a column as SQL names it: in double quotes unless it is a plain lowercase name. */
export function sqlName(name: string): string {
  return PLAIN.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

/**
 * Puts text where the cursor is in an editor, as one step its Undo takes back, and leaves the
 * cursor after it. Without the editor's handle (it is still loading), the text goes at the end.
 */
export function insertAtCursor(
  handle: RefObject<CodeEditorHandle | null>,
  text: string,
  value: string,
  onChange: (next: string) => void,
) {
  const editor = handle.current;
  if (!editor) {
    onChange(value === "" ? text : `${value}${/\s$/.test(value) ? "" : " "}${text}`);
    return;
  }
  const at = editor.selection();
  const next = value.slice(0, at.start) + text + value.slice(at.end);
  const end = at.start + text.length;
  editor.apply(next, { start: end, end });
  onChange(next);
  editor.focus();
}

/** The workspace id in an API root, `/tenants/<t>/workspaces/<w>`. */
function workspaceOf(root: string): string | undefined {
  return /\/workspaces\/([0-9a-f-]{36})/.exec(root)?.[1];
}

interface Kept {
  /** The tables open in the browser. */
  open?: string[];
  /** The rows tab chosen, by screen. */
  tab?: Record<string, string>;
}

/** The most tables kept open: a setting may be at most 4 KB. */
const MOST_KEPT_OPEN = 40;

/**
 * What the workbench keeps for this workspace: which tables are open in the browser, and the
 * rows tab chosen on each screen. Kept with the member's settings (`workbench:<workspace>`).
 */
export function useWorkbenchMemory(root: string, screen: "queries" | "model") {
  const workspace = workspaceOf(root);
  const [kept, keep] = usePreference<Kept>(`workbench:${workspace ?? "none"}`, {});
  // A test, or a root with no workspace in it, keeps nothing past the page.
  const [own, setOwn] = useState<Kept>({});
  const now = workspace ? (kept ?? {}) : own;
  const set = (next: Kept) => (workspace ? keep(next) : setOwn(next));
  return {
    open: now.open ?? [],
    setOpen: (next: string[]) => set({ ...now, open: next.slice(-MOST_KEPT_OPEN) }),
    tab: now.tab?.[screen],
    setTab: (next: string) => set({ ...now, tab: { ...now.tab, [screen]: next } }),
  };
}

/** A row's id in the browser's trees. */
const TABLE = "t:";
const COLUMN = "c:";
const SOURCE = "s:";
/** Kept in the memory for a folder of saved queries that was closed. */
const CLOSED = "closed:";
const SEP = "\u0000";

function Count({ n }: { n: number | undefined }) {
  if (n === undefined) return null;
  return (
    // The space keeps the row's visible text and its name alike: "pets 30" (WCAG 2.5.3).
    <span className="shrink-0 font-mono text-code-sm text-ink-subtle tabular-nums">
      {" "}
      {count(n)}
    </span>
  );
}

function Tag({ children }: { children: ReactNode }) {
  return <span className="shrink-0 font-mono text-code-sm text-action"> {children}</span>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-0.5" aria-label={title}>
      <h2 className="m-0 px-2 pt-3 pb-1 text-label text-ink-subtle uppercase">{title}</h2>
      {children}
    </section>
  );
}

/** A bound data source's tables, read when it is first opened. */
function useSourceTables(root: string, open: readonly string[]) {
  const [read, setRead] = useState<Record<string, { names?: string[]; failed?: string }>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const id of open) {
      if (!id.startsWith(SOURCE)) continue;
      const path = id.slice(SOURCE.length);
      if (asked.current.has(path)) continue;
      asked.current.add(path);
      api
        .get<{ items: { name: string }[] }>(`${root}/data-source-tables/${path}`)
        .then((answer) =>
          setRead((now) => ({ ...now, [path]: { names: answer.items.map((one) => one.name) } })),
        )
        .catch((error: ApiError) =>
          setRead((now) => ({ ...now, [path]: { failed: error.message } })),
        );
    }
  }, [root, open]);
  return read;
}

/**
 * The table browser: "Find a table or column", then the workspace's tables with their row
 * counts, the tables pipelines build, the data sources (read only), and, on Queries, the saved
 * queries. One scroll region (F8). A table or a column is dragged into the SQL, or put at the
 * cursor with Enter (or a tap); a table opens to its columns with a click or the arrow keys.
 */
export function TableBrowser({
  root,
  link,
  schema,
  saved,
  onInsert,
  leaveOut,
}: {
  root: string;
  /** The workspace's address in the console, for the way to Data › Tables. */
  link: string;
  schema: Loaded<WorkbenchSchema>;
  /** Queries' own: the saved queries, the one open, and how one is opened. */
  saved?:
    | {
        of: Loaded<{ items: BrowserQuery[] }>;
        current: string | undefined;
        onOpen: (path: string) => void;
      }
    | undefined;
  /** Puts a name in the SQL at the cursor. Left out where the SQL cannot be changed. */
  onInsert?: ((text: string) => void) | undefined;
  /** A table not to list: the model's own, in its editor. */
  leaveOut?: string | undefined;
}) {
  const memory = useWorkbenchMemory(root, "queries");
  const [find, setFind] = useState("");
  const sources = useLoad<{ items: { path: string; bound: boolean }[] }>(
    `${root}/data-source-bindings`,
  );
  const sourceTables = useSourceTables(root, memory.open);
  const term = find.trim().toLowerCase();
  const has = (text: string) => fuzzy.matches(term, text);

  const tables = (schema.data?.tables ?? []).filter(
    (table) => table.inSql !== false && table.name !== leaveOut,
  );
  // A table found by one of its columns is opened, to show the column; one found by its name shows
  // every column.
  const matched = term
    ? tables.flatMap((table) => {
        if (has(table.name)) return [{ table, columns: table.columns, byColumn: false }];
        const columns = table.columns.filter((column) => has(column.name));
        return columns.length > 0 ? [{ table, columns, byColumn: true }] : [];
      })
    : tables.map((table) => ({ table, columns: table.columns, byColumn: false }));
  const queryFolders = useFolders(root, saved ? "query" : null, true);
  const opened = term
    ? [
        ...memory.open,
        ...matched.filter((one) => one.byColumn).map((one) => TABLE + one.table.name),
      ]
    : memory.open;
  const keepOpen = (next: string[]) => {
    // What a search opened is not kept: only what was opened by hand. Folders of saved queries
    // were kept here as `closed:` before the shared list kept them (#872): they are let go.
    const kept = next.filter((id) => memory.open.includes(id) || !opened.includes(id));
    memory.setOpen(kept.filter((id) => !id.startsWith(CLOSED)));
  };

  const tableNode = (one: (typeof matched)[number]): TreeNode => ({
    id: TABLE + one.table.name,
    label: one.table.name,
    icon: <Table2 aria-hidden="true" size={14} className="shrink-0 text-ink-subtle" />,
    trailing: one.table.builtBy ? <Tag>model</Tag> : <Count n={one.table.rows} />,
    ...(onInsert ? { dragText: sqlName(one.table.name) } : {}),
    children: one.columns.map((column) => ({
      id: COLUMN + one.table.name + SEP + column.name,
      label: column.name,
      trailing: (
        <span className="max-w-[45%] shrink-0 truncate text-meta text-ink-subtle">
          {" "}
          {column.references ? `→ ${column.references}` : column.type}
        </span>
      ),
      ...(onInsert ? { dragText: sqlName(column.name) } : {}),
    })),
  });
  const own = matched.filter((one) => !one.table.builtBy).map(tableNode);
  const built = matched.filter((one) => one.table.builtBy).map(tableNode);

  const bound = (sources.data?.items ?? []).filter((one) => one.bound && (!term || has(one.path)));
  const sourceNodes: TreeNode[] = bound.map((one) => {
    const read = sourceTables[one.path];
    return {
      id: SOURCE + one.path,
      label: one.path,
      icon: <Database aria-hidden="true" size={14} className="shrink-0 text-ink-subtle" />,
      trailing: <span className="shrink-0 text-meta text-ink-subtle"> read only</span>,
      children: read?.names
        ? read.names.map((name) => ({ id: `${SOURCE}${one.path}${SEP}${name}`, label: name }))
        : [
            {
              id: `${SOURCE}${one.path}${SEP}`,
              label: read?.failed
                ? `Its tables could not be read: ${read.failed}`
                : "Reading its tables…",
            },
          ],
    };
  });

  // Saved queries in the workspace's folders, on the shared folder list (#764, #872).
  const queries = (saved?.of.data?.items ?? []).filter(
    (one) => !term || has(one.path) || has(one.title ?? "") || has(queryFolders.wordsOf(one.path)),
  );

  const choose = (id: string) => {
    if (!onInsert) return;
    if (id.startsWith(COLUMN)) onInsert(sqlName(id.slice(COLUMN.length).split(SEP)[1] ?? ""));
    else if (id.startsWith(TABLE)) onInsert(sqlName(id.slice(TABLE.length)));
  };
  const tree = (label: string, nodes: TreeNode[]) => (
    <Tree
      label={label}
      nodes={nodes}
      expanded={opened}
      onExpandedChange={keepOpen}
      clickToggles
      dense
      mono
      onSelect={(id) => choose(id)}
    />
  );

  const nothing = tables.length === 0;
  const found = own.length + built.length + sourceNodes.length + queries.length > 0;
  let body: ReactNode;
  if (schema.data === undefined && schema.error) {
    body = (
      <div className="p-2">
        <ErrorState error={schema.error} what="the tables" onRetry={schema.reload} />
      </div>
    );
  } else if (schema.data === undefined) {
    body = (
      <p aria-busy="true" className="m-0 px-2 py-3 text-body-sm text-ink-muted">
        Reading the tables…
      </p>
    );
  } else if (term && !found) {
    body = (
      <p className="m-0 px-2 py-3 text-body-sm text-ink-muted [overflow-wrap:anywhere]">
        No table or column matches “{find.trim()}”.
      </p>
    );
  } else {
    body = (
      <>
        {nothing && !term ? (
          <p className="m-0 px-2 py-3 text-body-sm text-ink-muted">
            No tables yet. Make one in{" "}
            <a href={`${link}/tables`} className="text-action underline">
              Data › Tables
            </a>
            .
          </p>
        ) : null}
        {own.length > 0 ? (
          <Section title="Workspace tables">{tree("Workspace tables", own)}</Section>
        ) : null}
        {built.length > 0 ? (
          <Section title="Built by pipelines">{tree("Built by pipelines", built)}</Section>
        ) : null}
        {sourceNodes.length > 0 ? (
          <Section title="Data sources">{tree("Data sources", sourceNodes)}</Section>
        ) : null}
        {saved && (queries.length > 0 || !term) ? (
          <SavedQueries
            saved={saved}
            rows={queries}
            narrowed={Boolean(term)}
            folders={queryFolders}
            link={link}
          />
        ) : null}
      </>
    );
  }

  return (
    <div data-table-browser="" className="flex min-h-0 flex-1 flex-col bg-structure">
      <div className="shrink-0 border-line border-b p-2">
        <label className="flex h-control items-center gap-2 rounded-control border border-line bg-surface px-2 focus-within:border-focus">
          <Search aria-hidden="true" size={14} className="shrink-0 text-ink-subtle" />
          <input
            type="search"
            value={find}
            onChange={(event) => setFind(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && find) {
                event.stopPropagation();
                setFind("");
              }
            }}
            placeholder="Find a table or column"
            aria-label="Find a table or column"
            className="min-w-0 flex-1 bg-transparent text-body-sm text-ink outline-none placeholder:text-ink-subtle"
          />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">{body}</div>
      {onInsert ? (
        <p className="m-0 shrink-0 border-line border-t px-3 py-2 text-meta text-ink-muted">
          Drag a table or column into the SQL.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Queries' saved queries, under the tables (#872): the shared folder list every kind has
 * (`FolderTable`), in one column that fits the browser's width. Its folders open and close with
 * the same motion and keys, Your order | A–Z and Expand all are over it, and a query opens in the
 * editor beside it.
 */
function SavedQueries({
  saved,
  rows,
  narrowed,
  folders,
  link,
}: {
  saved: NonNullable<Parameters<typeof TableBrowser>[0]["saved"]>;
  rows: BrowserQuery[];
  narrowed: boolean;
  folders: Folders;
  link: string;
}) {
  return (
    <section className="flex flex-col gap-0.5" aria-label="Saved queries">
      <h2 className="m-0 px-2 pt-3 pb-1 text-label text-ink-subtle uppercase">Saved queries</h2>
      <div data-saved-queries="" className="-mx-1">
        <FolderTable<BrowserQuery>
          label="Saved queries"
          id="saved-queries"
          density="compact"
          folders={{
            folders,
            pathOf: (one) => one.path,
            all: saved.of.data?.items,
            noun: ["query", "queries"],
            link,
          }}
          narrowed={narrowed}
          columns={[
            {
              header: "Query",
              cell: (one) => (
                <span className="flex min-w-0 flex-col" title={one.path}>
                  <span className="flex min-w-0 items-start gap-1.5">
                    <FileText
                      aria-hidden="true"
                      size={14}
                      className="mt-0.5 shrink-0 text-ink-subtle"
                    />
                    {/* Beside a name that leaves it no room, the mark goes under it: the name is what is looked for. */}
                    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
                      <span
                        className={`max-w-full truncate ${one.title ? "" : "font-mono text-code"}`}
                      >
                        {one.title ?? nameOf(one.path)}
                      </span>
                      {one.draft ? (
                        <span className="shrink-0">
                          <DraftMark draft={one.draft} />
                        </span>
                      ) : null}
                    </span>
                  </span>
                  {/* A title says its path under it, and a rename what it was. */}
                  {one.renamedFrom || one.title ? (
                    <span className="truncate ps-5 text-meta text-ink-subtle">
                      {one.renamedFrom
                        ? `${one.path}, renamed from ${one.renamedFrom} once deployed`
                        : one.path}
                    </span>
                  ) : null}
                </span>
              ),
            },
          ]}
          rows={saved.of.data ? rows : undefined}
          rowKey={(one) => one.path}
          selected={saved.current}
          onOpen={(one) => saved.onOpen(one.path)}
          loading={saved.of.data === undefined && !saved.of.error}
          error={saved.of.data === undefined ? saved.of.error : undefined}
          onRetry={saved.of.reload}
          empty={
            <p className="m-0 px-3 py-2 text-body-sm text-ink-muted">
              None yet. A query that is saved can be run by name, by anyone who may read its tables.
            </p>
          }
        />
      </div>
    </section>
  );
}

/**
 * The workbench's frame: the browser on the left and the rest beside it. Wide, the browser is a
 * pane whose width is kept and that folds to the left edge. On a tablet it is a button at the left
 * edge that opens it over the SQL. On a phone the browser, the SQL and the rows stack.
 */
export function WorkbenchFrame({ browser, children }: { browser: ReactNode; children: ReactNode }) {
  const wide = useWide(WIDE.panel);
  const tablet = useWide(WIDE.rail);
  const [over, setOver] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!over) return;
    panel.current?.querySelector<HTMLInputElement>("input[type=search]")?.focus();
  }, [over]);
  if (wide) {
    return (
      <SplitPane
        id="workbench-browser"
        label="Resize the tables and the SQL"
        orientation="horizontal"
        initial={24}
        minFirst={240}
        minSecond={480}
        collapsible="first"
        paneLabels={{ first: "the tables", second: "the SQL" }}
        className="min-h-0 flex-1"
        first={<div className="flex min-h-0 flex-1 flex-col border-line border-r">{browser}</div>}
        second={children}
      />
    );
  }
  if (tablet) {
    return (
      <div className="relative flex min-h-0 flex-1">
        <div className="flex w-10 shrink-0 flex-col items-center gap-1 border-line border-r bg-structure py-2">
          <button
            type="button"
            aria-label={over ? "Hide the tables" : "Show the tables"}
            aria-expanded={over}
            title={over ? "Hide the tables" : "Show the tables"}
            onClick={() => setOver(!over)}
            className={iconClassesOf("quiet", "medium")}
          >
            {over ? (
              <PanelLeftClose aria-hidden="true" size={16} />
            ) : (
              <PanelLeftOpen aria-hidden="true" size={16} />
            )}
          </button>
          <button
            type="button"
            aria-label="Find a table or column"
            title="Find a table or column"
            onClick={() => setOver(true)}
            className={iconClassesOf("quiet", "medium")}
          >
            <Search aria-hidden="true" size={16} />
          </button>
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
        {over ? (
          // Esc inside the panel closes it: the panel holds the focus while it is open.
          // biome-ignore lint/a11y/noStaticElementInteractions: the keys are its fields' and tree's
          <div
            ref={panel}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.defaultPrevented) {
                event.stopPropagation();
                setOver(false);
              }
            }}
            className="layer-popover absolute top-0 bottom-0 left-10 flex w-72 flex-col border-line border-r shadow-overlay"
          >
            {browser}
          </div>
        ) : null}
      </div>
    );
  }
  // A phone: one column that scrolls, each part with a height of its own.
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex h-72 shrink-0 flex-col border-line border-b">{browser}</div>
      {children}
    </div>
  );
}

/**
 * The SQL above the rows, with a divider between them that is dragged or moved by the keyboard
 * and kept. On a phone they stack, each with a height of its own.
 */
export function SqlAndRows({ sql, rows }: { sql: ReactNode; rows: ReactNode }) {
  const tablet = useWide(WIDE.rail);
  if (!tablet) {
    return (
      <>
        <div className="flex h-64 shrink-0 flex-col">{sql}</div>
        <div className="flex min-h-[24rem] shrink-0 flex-col">{rows}</div>
      </>
    );
  }
  return (
    <SplitPane
      id="workbench-rows"
      label="Resize the SQL and the rows"
      orientation="vertical"
      initial={45}
      minFirst={120}
      minSecond={160}
      className="min-h-0 flex-1"
      first={sql}
      second={rows}
    />
  );
}

/** The chip that says how many rows a run asks for, and changes it: 100, 1,000 or the most. */
export function LimitChip({
  value,
  most,
  onChange,
}: {
  value: number;
  /** The most rows the server gives one run. */
  most: number;
  onChange: (next: number) => void;
}) {
  const choices = [...new Set([100, 1000, most])].filter((n) => n <= most).sort((a, b) => a - b);
  return (
    <Menu
      label={
        <>
          Limit {count(value)}
          <ChevronDown aria-hidden="true" size={14} />
        </>
      }
      ariaLabel={`Limit ${count(value)} rows to return`}
      align="end"
      triggerClassName="inline-flex h-7 shrink-0 items-center gap-1 rounded-control border border-line-control px-2 text-meta text-ink-muted hover:bg-hover hover:text-ink pointer-coarse:h-8"
      items={choices.map((n) => ({
        label: n === most && n !== 100 && n !== 1000 ? `${count(n)}, the most` : count(n),
        current: n === value,
        onSelect: () => onChange(n),
      }))}
    />
  );
}

/** What a run of the SQL gave, or is doing. */
export interface RowsState {
  /** When the run that is going started. */
  started?: string | undefined;
  answer?:
    | {
        columns: { name: string; type: string }[];
        rows: unknown[][];
        truncated: boolean;
        tookMs?: number | undefined;
        /** The tables the run read. */
        tables?: string[] | undefined;
      }
    | undefined;
  refusal?: { message: string; line?: number; column?: number; code?: string } | undefined;
}

/** The rows tab's note: how many rows, and how long they took. */
export function rowsNote(state: RowsState): string | undefined {
  const { answer } = state;
  if (state.started) return "running";
  if (!answer) return undefined;
  const n = answer.rows.length;
  return `${count(n)}${answer.truncated ? "+" : ""} ${n === 1 ? "row" : "rows"}${
    answer.tookMs !== undefined ? ` · ${count(answer.tookMs)} ms` : ""
  }`;
}

/**
 * The rows a run gave, in each of its states: running, rows, none, refused in Postgres's words
 * with the place in the SQL (F6), and stopped by the time limit.
 */
export function RowsView({
  state,
  label,
  onPlace,
  empty,
  idle,
}: {
  state: RowsState;
  /** Names the table of rows: "The query's result". */
  label: string;
  /** Shows the place in the SQL a refusal points at. */
  onPlace: (at: { line: number; column?: number }) => void;
  /** Said when the run gave no rows. */
  empty: string;
  /** Said before anything has run. */
  idle: ReactNode;
}) {
  const { answer, refusal, started } = state;
  const grid: GridColumn[] = useMemo(
    () =>
      (answer?.columns ?? []).map((column) => ({
        name: column.name,
        type: column.type === "number" ? "number" : column.type === "json" ? "json" : "text",
      })),
    [answer],
  );
  const rows = useMemo(
    () =>
      (answer?.rows ?? []).map((row, at) => ({
        ...Object.fromEntries(
          (answer?.columns ?? []).map((column, index) => [column.name, row[index]]),
        ),
        __at: String(at),
      })),
    [answer],
  );
  if (started) {
    return (
      <p aria-live="polite" className="m-0 px-3 py-3 text-body-sm text-ink-muted">
        Running for <Elapsed from={started} />…
      </p>
    );
  }
  if (refusal) {
    const slow = refusal.code === "too_slow";
    return (
      <div
        role="alert"
        data-refusal={slow ? "too_slow" : "sql"}
        className={`m-3 flex flex-col gap-1 rounded-control border px-3 py-2 text-body-sm ${
          slow
            ? "border-attention/45 bg-attention-soft text-ink"
            : "border-danger/45 bg-danger-soft text-danger"
        }`}
      >
        {slow ? <strong className="font-medium">Stopped by the time limit.</strong> : null}
        <span className="[overflow-wrap:anywhere]">
          {refusal.line ? (
            <button
              type="button"
              className="me-1 font-mono text-code-sm underline"
              onClick={() =>
                onPlace({
                  line: refusal.line as number,
                  ...(refusal.column ? { column: refusal.column } : {}),
                })
              }
            >
              Line {refusal.line}
              {refusal.column ? `, column ${refusal.column}` : ""}:
            </button>
          ) : null}
          {refusal.message}
        </span>
      </div>
    );
  }
  if (answer) {
    if (answer.rows.length === 0) {
      return <p className="m-0 px-3 py-3 text-body-sm text-ink-muted">{empty}</p>;
    }
    return (
      <div className="px-3 py-2">
        <ReadTable
          label={label}
          columns={grid}
          rows={rows}
          rowKey={(row) => String(row.__at)}
          {...(answer.truncated || (answer.tables?.length ?? 0) > 0
            ? {
                note: [
                  (answer.tables?.length ?? 0) > 0 ? `Read ${answer.tables?.join(", ")}.` : "",
                  answer.truncated ? "There were more: the rows were cut at the limit." : "",
                ]
                  .filter(Boolean)
                  .join(" "),
              }
            : {})}
        />
      </div>
    );
  }
  return <div className="px-3 py-3 text-body-sm text-ink-muted">{idle}</div>;
}

/** The words said once under the SQL, before anything runs: how to run it. */
export function runHint(verb: "Run" | "Preview"): ReactNode {
  return (
    <>
      Press {verb}, or {formatCombo("Mod+Enter")} in the SQL.
    </>
  );
}

/** The one line said beside the rows' tabs, once (#674). */
export const LEFT_OUT = "Rows you aren't allowed to see are left out.";

/**
 * The rows' tabs: the rows themselves first, then what the screen adds (Columns, Tests…). The tab
 * chosen is kept per screen; the strip never scrolls, and the open tab's content is one scroll
 * region (F8).
 */
export function RowsTabs({
  root,
  screen,
  label,
  tabs,
  end,
  value,
  onChange,
}: {
  root: string;
  screen: "queries" | "model";
  label: string;
  tabs: TabItem[];
  /** Said or offered at the strip's end: the one line, and a chip. */
  end?: ReactNode;
  /** The tab chosen, for a screen that opens one from elsewhere (the model editor's rail). */
  value?: string | undefined;
  onChange?: ((id: string) => void) | undefined;
}) {
  const memory = useWorkbenchMemory(root, screen);
  const asked = value ?? memory.tab;
  const chosen = tabs.some((tab) => tab.id === asked && !tab.disabled)
    ? (asked as string)
    : (tabs[0]?.id ?? "");
  return (
    <div data-rows-tabs="" className="flex min-h-0 flex-1 flex-col border-line border-t">
      <Tabs
        label={label}
        tabs={tabs}
        value={chosen}
        onChange={onChange ?? memory.setTab}
        dense
        fill
        end={end ?? <span className="text-meta text-ink-muted">{LEFT_OUT}</span>}
      />
    </div>
  );
}
