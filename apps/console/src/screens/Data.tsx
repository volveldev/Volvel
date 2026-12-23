import {
  type ChangeColumn,
  displayGuess,
  ENUM_COLORS,
  enumColor,
  type RowEstimate,
  type SourceConfig,
  type SourceConnectorName,
  type SourceTls,
  sourceConnector,
  sourceConnectorTitle,
  sourceTls,
} from "@volvel/manifest";
import {
  Button,
  Closing,
  CodeField,
  ComboboxField,
  classesOf,
  DateField,
  Dialog,
  EmptyState,
  Grid,
  type GridColumn,
  type GridSort,
  iconClassesOf,
  isUntouched,
  keepsKey,
  localWall,
  Menu,
  MoveButtons,
  MultiSelectField,
  Notice,
  Popover,
  parseValue,
  type RowFieldProps,
  SchemaRowField,
  SelectField,
  SideSheet,
  type Suggestions,
  showValue,
  stopAtHalfTyped,
  TermText,
  TextAreaField,
  TextField,
  useFlip,
  utcOf,
  ValueChip,
  withItsBreaks,
} from "@volvel/ui";
import { exactJson, foundIn } from "@volvel/widgets/internal/json";
import { Download, Ellipsis, Keyboard, Lock } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, api, JsonText, useLoad, useLoadOf, withCode } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { AttachedPages, workspaceOf } from "../help/glossary.tsx";
import { useAddressBox } from "../kit/addressBox.ts";
import { type Needs, useMay, useNeeds } from "../kit/Can.tsx";
import { useEditedObject } from "../kit/current.ts";
import { DataTable } from "../kit/DataTable.tsx";
import { type DraftBase, putDraft, putOnDraftNow, readDraft } from "../kit/draftApi.ts";
import { FolderCollection } from "../kit/FolderCollection.tsx";
import { useFolders } from "../kit/FolderTable.tsx";
import { count, counted } from "../kit/format.ts";
import { HealthCell } from "../kit/health.tsx";
import { useHistory } from "../kit/history.ts";
import { columnSuggestions } from "../kit/inspector/catalog.ts";
import { useShortcut } from "../kit/keys.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { Inspector, KeyValues, useWide } from "../kit/layout.tsx";
import { OwnName } from "../kit/objects.tsx";
import { ownershipSentence, ownershipWord } from "../kit/ownership.ts";
import {
  DerivedNote,
  DerivedTag,
  derivedNote,
  isDerived,
  type MaybeDerived,
} from "../kit/pipelines.tsx";
import { DraftPresence } from "../kit/presence.tsx";
import { APPLIED_LABEL, ApplyingNotice, useProposalApplier } from "../kit/proposals.tsx";
import { TakeOverBar } from "../kit/ReadOnlyBar.tsx";
import { RemoveDraftButton } from "../kit/RemoveDraftButton.tsx";
import { useRowClash } from "../kit/RowClash.tsx";
import { ReferenceList, UsedBy, useReferences } from "../kit/references.tsx";
import { RowStrip } from "../kit/rowActions.tsx";
import {
  boundAs,
  byWorkers,
  ChangeSource,
  ConnectSource,
  connectConfig,
  formConnector,
  poolPhrase,
  type SourceBinding,
  storedSecretWords,
  useSourceWrite,
} from "../kit/SourceForm.tsx";
import { SourceTableList } from "../kit/SourceTableList.tsx";
import { Code, DraftMark, StatePill, Tag } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { UndoRedo } from "../kit/UndoRedo.tsx";
import { ColumnsMenu, ViewsMenu } from "../kit/views.tsx";
import {
  askingWords,
  isNoWorker,
  NoWorkerNotice,
  ReadByLine,
  useAsking,
  WorkerWaitScope,
  workerFailure,
} from "../kit/WorkerWait.tsx";
import { askToRemove, CreateDialog, Page, RemoveButton } from "../ListScreen.tsx";
import { DerivedPartitions } from "../pipelines/DerivedPartitions.tsx";
import {
  DerivedFacts,
  DerivedHistory,
  type DerivedModelFacts,
  DerivedTests,
} from "../pipelines/DerivedTable.tsx";
import {
  NoSourceReader,
  ReadTablesButton,
  SourceReadState,
  useSourceReads,
} from "../pipelines/ExtractEditor.tsx";
import { BackfillButton } from "../pipelines/ModelBackfill.tsx";
import { folderOf } from "../pipelines/model.ts";
import { openNewModel } from "../pipelines/newModel.ts";
import {
  LastCopy,
  SourceExtracts,
  SourceFacts,
  SourceFindings,
  SourceHeadline,
  SourceSchema,
  useSourceExtracts,
  useSourceKept,
  useSourceSchema,
} from "../pipelines/SourcePage.tsx";
import { Link, navigate, useNavigationGuard, useUrlParam, useUrlState } from "../router.tsx";
import {
  ChangeTypeDialog,
  ColumnRulesDialog,
  DefaultField,
  draftsOf,
  hasNoDefault,
  IndexDialog,
  MAX_INDEXES,
  MoreColumnsField,
  typesFrom,
} from "./ColumnControls.tsx";
import { filterNode, toFilter } from "./gridFilter.ts";
import { ResourceIdentity } from "./ResourceIdentity.tsx";
import { type Policy, policyText, RowRulesEditor, type Rule, SeeItAs } from "./RowRules.tsx";
import { draftBase, TableDraftNotice, type TableDraftRow, useTableDraft } from "./TableDraft.tsx";

const PAGE = 50;

const TYPES: { value: string; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "integer", label: "Whole number" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "Yes or no" },
  { value: "timestamp", label: "Date and time" },
  { value: "date", label: "Date" },
  { value: "json", label: "JSON" },
  { value: "uuid", label: "ID" },
  { value: "reference", label: "Row of another table" },
  { value: "file", label: "File" },
  { value: "enum", label: "One of a list" },
  { value: "enum_list", label: "Several of a list" },
];

/**
 * The Values field of a form that makes a column, shared by Create table and Add column: an
 * enum or a list of values with none could not be made, and said so with no field named.
 */
const VALUES_FIELD = {
  name: "values",
  label: "Values",
  required: false,
  placeholder: "new, paid, shipped",
  hint: "Separated by commas, in the order they are offered. Labels and colors are set afterwards, under Values.",
  when: (values: Record<string, string>) => values.type === "enum" || values.type === "enum_list",
};

/** What a column's definition holds when it is made with these values from a form. */
function newColumn(type: string, values: string | undefined) {
  return {
    type,
    ...(type === "enum" || type === "enum_list" ? { values: listOf(values ?? "") } : {}),
  };
}

/** One value an enum column offers, with what people read and the color it is drawn on. */
interface ColumnValue {
  value: string;
  label?: string;
  color?: string;
}

/** A value of an enum column as a chip: its label on its color. One the column no longer offers is plain. */
function ValueOf({ column, value }: { column: RowColumn; value: string }) {
  const found = column.values?.find((one) => one.value === value);
  return <ValueChip color={enumColor(found?.color)}>{found?.label ?? value}</ValueChip>;
}
const typeLabel = (type: string) => TYPES.find((entry) => entry.value === type)?.label ?? type;

// ----- Rows: shared by workspace tables and the tables of an external source -----

interface RowColumn {
  name: string;
  /** What the column holds, shown behind its heading's ⓘ. */
  description?: string | undefined;
  type: string;
  required: boolean;
  /** False for columns the platform fills in, and for types it only reads. */
  writable: boolean;
  /** For an enum or an enum_list: the values it offers, in order. */
  values?: ColumnValue[];
  /** For a reference: the table it points to. */
  references?: string | null;
}

interface RowsBrowserProps {
  /** The name the grid is announced by. */
  label: string;
  /** Lists rows with GET and adds one with POST. */
  rowsPath: string;
  /** The address of one row, or null when rows cannot be changed. */
  rowPath: ((key: string) => string) | null;
  keyColumn: string | null;
  /** Whether a row can be added, when that is not what changing one takes (a source's table with no key). */
  canAdd?: boolean;
  /** Whether a row's values can be changed, where it may be deleted but not changed. Default yes. */
  canEdit?: boolean;
  /** Whether a row can be deleted, where it may be changed but not deleted. Default yes. */
  canDelete?: boolean;
  columns: RowColumn[];
  /** Where files are uploaded to, when the table can hold them. */
  filesPath?: string;
  /** Explains why rows cannot be changed, when they cannot. */
  readOnlyNote?: string;
  /** What changing a row takes, and where: without it, rows are not changed and the line says so. */
  needs?: Needs | undefined;
  /** What the table is, whatever it is called: its saved views are kept under this. */
  tableId?: string | undefined;
  /** Where the table's indexes are changed, when the person may: a read stopped for taking too long points there. */
  indexesAt?: string | undefined;
  /**
   * A narrowing the page offers beside the filters, on until it is taken off: a history's "Current
   * versions only" (decision 0020 §9). While on, only rows whose `column` is `value` are read and
   * counted, with the filters typed as well. Whether it is off is kept in the address.
   */
  scope?: { label: string; column: string; value: unknown } | undefined;
  /**
   * For rows a worker reads (a source only workers reach, decision 0024): the pool asked. Past a
   * second a page's wait says "Asking a worker of the "clinic" pool…", and no worker, or the
   * source refusing the worker, is said by the waiting piece (`kit/WorkerWait.tsx`, #600). A page
   * still waited for when another is asked, or the table is left, is let go of.
   */
  worker?: { pool: string | null; link: string; source: string } | undefined;
  /** What can be done about a page that could not be read, beside Try again, when the screen knows. */
  failedHelp?: ((error: unknown) => ReactNode) | undefined;
}

type DataRow = Record<string, unknown>;

export { toFilter };

/**
 * The sort after a heading is pressed, as the address and the API write it (`a,-b`). A press
 * alone sorts by that column up, then down, then not at all. With Shift the column is added to
 * the others, after them, and pressing it again turns it down and then takes it off.
 */
export function nextSort(sort: GridSort[], column: string, additive: boolean): string | undefined {
  const here = sort.find((one) => one.column === column);
  const write = (list: GridSort[]) =>
    list.length > 0
      ? list.map((one) => `${one.descending ? "-" : ""}${one.column}`).join(",")
      : undefined;
  if (!additive) {
    // The column alone: another sort is let go of, and this one goes up, down, off.
    if (!here || sort.length > 1) return write([{ column, descending: false }]);
    return here.descending ? undefined : write([{ column, descending: true }]);
  }
  if (!here) return write([...sort, { column, descending: false }]);
  if (!here.descending)
    return write(sort.map((one) => (one.column === column ? { ...one, descending: true } : one)));
  return write(sort.filter((one) => one.column !== column));
}

/** What the rows of a table show: in the address, so a link opens the same view. */
const ROWS_URL = {
  sort: { type: "string" },
  filter: { type: "string" },
  page: { type: "string" },
  /** The columns shown, in order. Empty means every column, as the table has them. */
  cols: { type: "list" },
  /** What links and saved views from before phase 18 say: the columns left out. Read, never written. */
  hide: { type: "list" },
  /** "any" when a row needs to satisfy one filter box and not every one. */
  match: { type: "string" },
  /** "1" when the first column scrolls away with the rest. It stays in view otherwise. */
  unlock: { type: "string" },
  /** "1" when the page's narrowing (a history's current versions) is taken off. */
  every: { type: "string" },
  density: { type: "string", default: "standard" },
  row: { type: "string", push: true },
  /** The cursors of the pages before this one, nearest last (`-` for the first page), so Previous survives a reload. */
  back: { type: "list" },
} as const;

const NONE_CHECKED: Set<string> = new Set();

/** The kinds of column whose filter box lists the values the column holds. */
const LISTED_IN_FILTER = new Set(["text", "reference", "enum"]);

/**
 * How each filter box of a workspace table reads its column's values (`column-values`, the
 * builder's list too): the most common first, searched on the server as typed. A reference lists
 * the rows it points to by their names, and puts in their key; an enum puts in its label, as its
 * cells read it. A source's table is not listed: its box is typed in, as before. One function per
 * column for as long as the table is shown, so the box does not read its values again each draw.
 */
function useFilterValues(rowsPath: string) {
  const [root, table] = rowsPath.includes("/rows/") ? rowsPath.split("/rows/") : [];
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new table starts a new set
  const made = useMemo(
    () => new Map<string, (search: string) => Promise<Suggestions>>(),
    [rowsPath],
  );
  return {
    of(column: RowColumn) {
      if (!root || !table || !LISTED_IN_FILTER.has(column.type)) return undefined;
      const known = made.get(column.name);
      if (known) return known;
      const read = columnSuggestions(root, table, column.name);
      const labels = new Map((column.values ?? []).map((one) => [one.value, one.label]));
      const reader =
        column.type === "enum"
          ? async (search: string) => {
              const found = await read(search);
              return {
                ...found,
                values: found.values.map((one) => ({
                  value: labels.get(one.value) ?? one.value,
                  ...(one.count !== undefined ? { count: one.count } : {}),
                })),
              };
            }
          : read;
      made.set(column.name, reader);
      return reader;
    },
  };
}

function RowsBrowser(
  props: RowsBrowserProps & {
    fill?: boolean;
    /** What leads the toolbar's row, such as the table's tabs, so they take no row of their own. */
    lead?: ReactNode;
    /** Says the read-only note under the rows, by the count, not in the toolbar's row: for a long
     * one beside tabs, which would push the first row down (P4-1). */
    noteBelow?: boolean;
  },
) {
  const { columns, keyColumn, rowPath } = props;
  const [url, setUrl] = useUrlState(ROWS_URL);
  const sort: GridSort[] = url.sort
    ? url.sort
        .split(",")
        .filter(Boolean)
        .map((entry) => ({ column: entry.replace(/^-/, ""), descending: entry.startsWith("-") }))
    : [];
  const applied = (() => {
    try {
      return url.filter ? (JSON.parse(url.filter) as Record<string, string>) : {};
    } catch {
      return {};
    }
  })();
  // What is typed reaches the address, and the server, once typing pauses. A filter put in the
  // address from elsewhere (a saved view, a link, Back) is what the boxes show.
  const [typed, setTyped] = useAddressBox<Record<string, string>>(
    url.filter,
    (text) => {
      try {
        return text ? (JSON.parse(text) as Record<string, string>) : {};
      } catch {
        return {};
      }
    },
    (boxes) => {
      const kept = Object.fromEntries(Object.entries(boxes).filter(([, text]) => text.trim()));
      return Object.keys(kept).length > 0 ? JSON.stringify(kept) : undefined;
    },
    (next) => setUrl({ filter: next, page: undefined, back: [] }),
  );
  const [adding, setAdding] = useState(false);
  // What is checked belongs to the page, order and filter it was checked on: on another, it is
  // not there to see, and a delete must not take it along.
  const scope = `${url.page ?? ""}|${url.sort ?? ""}|${url.filter ?? ""}|${url.match ?? ""}`;
  const [picked, setPicked] = useState<{ scope: string; ids: Set<string> }>({
    scope,
    ids: new Set(),
  });
  const checked = picked.scope === scope ? picked.ids : NONE_CHECKED;
  const setChecked = (ids: Set<string>) => setPicked({ scope, ids });
  // The columns shown, in order: as chosen, or all of them less what an older link hides.
  const known = new Set(columns.map((column) => column.name));
  const chosen = url.cols.filter((name) => known.has(name));
  const hidden = new Set(url.hide);
  const order =
    chosen.length > 0
      ? chosen
      : columns.filter((column) => !hidden.has(column.name)).map((column) => column.name);
  const lockFirst = url.unlock !== "1";
  const compact = url.density === "compact";

  // What the filter boxes hold in the address, as a filter, and what in them cannot be read.
  // Worked out from the text each time, so a message goes with the text that caused it.
  const parts: object[] = [];
  const filterErrors: Record<string, string> = {};
  for (const column of columns) {
    try {
      const text = applied[column.name] ?? "";
      // A reference is found by its row's name, key or ID: the server reads the table it points to.
      const built = toFilter(column.type, text, column.values);
      if (built) parts.push(filterNode(column.name, built));
    } catch (error) {
      filterErrors[column.name] = (error as Error).message;
    }
  }
  const filterBroken = Object.keys(filterErrors).length > 0;
  // While a box cannot be read nothing is asked for: showing every row as if it were filtered,
  // or exporting them, would say something the filter does not.
  const any = url.match === "any";
  const typedFilter: object | undefined =
    parts.length > 0 && !filterBroken ? (any ? { or: parts } : { and: parts }) : undefined;
  // The page's narrowing holds whatever the filters match on: it is and-ed with them.
  const scopeOn = props.scope !== undefined && url.every !== "1";
  const scoped =
    props.scope && scopeOn
      ? filterNode(props.scope.column, { op: "eq", value: props.scope.value })
      : undefined;
  const filter: object | undefined =
    scoped && typedFilter ? { and: [scoped, typedFilter] } : (scoped ?? typedFilter);
  const query = new URLSearchParams({ limit: String(PAGE) });
  if (filter) query.set("filter", JSON.stringify(filter));
  if (url.sort) query.set("sort", url.sort);
  if (url.page) query.set("cursor", url.page);
  // What stands for the rows a reference points to comes with the page, for up to five of the
  // columns shown, in the order shown.
  const pointing = order
    .flatMap((name) => columns.find((column) => column.name === name) ?? [])
    .filter((column) => column.references)
    .slice(0, 5);
  if (pointing.length > 0) query.set("expand", pointing.map((column) => column.name).join(","));
  const page = useLoad<{
    items: DataRow[];
    nextCursor: string | null;
    expanded?: Record<string, Record<string, unknown>>;
  }>(filterBroken ? null : `${props.rowsPath}?${query}`, { cancel: props.worker !== undefined });
  const pageData = filterBroken ? undefined : page.data;
  // A worker reads these rows: past a second, the wait is said, and who is asked (decision 0024 §6).
  const asking = useAsking(props.worker !== undefined && page.loading);
  const waiting = props.worker ? askingWords(props.worker.pool) : undefined;
  // No worker, or the source refusing the worker, said as every read through one says it (#600).
  const workerSaid =
    props.worker && page.error
      ? workerFailure(page.error, { ...props.worker, onRetry: page.reload, sourceLink: false })
      : undefined;
  const may = useNeeds(props.needs);
  const canChange = rowPath !== null && keyColumn !== null && may.can;
  const canEdit = canChange && props.canEdit !== false;
  const canDelete = canChange && props.canDelete !== false;
  /** A row may be added to a table with no key: only changing and deleting need one. */
  const canAdd = props.canAdd ?? (rowPath !== null && keyColumn !== null);
  const keyOf = (row: DataRow) => String(row[keyColumn ?? ""] ?? JSON.stringify(row));
  // Rows saved in place since this page was loaded. They are shown as saved without loading again.
  const [saved, setSaved] = useState<{ of: unknown; rows: Record<string, DataRow> }>();
  const changed = saved && saved.of === pageData ? saved.rows : {};
  const pageNow = useRef(pageData);
  pageNow.current = pageData;
  const rows = (pageData?.items ?? []).map((row) => changed[keyOf(row)] ?? row);
  const toFirst = { page: undefined, back: [] as string[] };
  // How many rows the filters leave, from the totals of a custom table. A source has none.
  const custom = props.rowsPath.includes("/rows/");
  const totalPath = custom
    ? `${props.rowsPath.replace("/rows/", "/aggregate/")}${filter ? `?filter=${encodeURIComponent(JSON.stringify(filter))}` : ""}`
    : null;
  const total = useLoad<{ items: { values: { count?: number } }[] }>(totalPath);
  const counted = (filterBroken ? undefined : total.data)?.items[0]?.values.count;
  const shown = rows.find((row) => keyOf(row) === url.row);
  // A link to a row that is not on the page shown reads the row by its ID, where a table can.
  // Closed, it asks for nothing and gives nothing: a read kept from before would keep it open (#856).
  const lookup = useLoadOf<DataRow>(
    url.row && !shown && pageData && rowPath && custom ? rowPath(url.row) : null,
  );
  const open = shown ?? lookup.data;
  const goneRow = url.row && !shown && lookup.error ? lookup.error : undefined;
  // Edits typed in the inspector and not saved: another row, or closing it, asks first.
  const unsaved = useRef(false);
  const choose = async (next: string | undefined) => {
    // The open row again: it stays, with what is typed in it.
    if (next === url.row) return;
    if (unsaved.current) {
      const leave = await ask.confirm({
        title: "Leave without saving?",
        text: "Your changes to this row are not saved.",
        action: "Leave",
        cancel: "Stay",
        danger: true,
      });
      if (!leave) return;
    }
    unsaved.current = false;
    setUrl({ row: next });
  };
  // Several rows are deleted at once in the platform's own tables; a source's rows one by one.
  const canBatch = canChange && custom;
  const exportQuery = new URLSearchParams();
  if (filter) exportQuery.set("filter", JSON.stringify(filter));
  if (url.sort) exportQuery.set("sort", url.sort);
  const exportHref =
    custom && !filterBroken
      ? `/api/v1${props.rowsPath.replace("/rows/", "/rows-export/")}?${exportQuery}`
      : null;
  const suggesters = useFilterValues(props.rowsPath);
  const grid: GridColumn[] = order
    .flatMap((name) => columns.find((column) => column.name === name) ?? [])
    .map((column) => ({
      name: column.name,
      description: column.description,
      type: column.type,
      editable: canEdit && column.writable && column.type !== "file",
      control: CELL_CONTROLS.has(column.type),
      clearable: !column.required,
      sortable: !["json", "enum_list"].includes(column.type),
      filterable: !["json", "ARRAY"].includes(column.type),
      // An enum's filter box offers its values as its cells read them.
      ...(column.values ? { choices: column.values.map((one) => one.label ?? one.value) } : {}),
      ...(suggesters.of(column) ? { suggest: suggesters.of(column) } : {}),
    }));
  const clash = useRowClash();
  /** A value as the question of a clash shows it: by its name, where it has one. */
  const inWords = (name: string, value: unknown, whose: "Their" | "Your") => {
    const meta = columns.find((one) => one.name === name);
    if (value === null || value === undefined || value === "" || !meta)
      return <span className="text-ink-muted">Empty</span>;
    if (meta.type === "file") return `${whose} file`;
    if (meta.type === "reference")
      return <PointedRow column={meta} rowsPath={props.rowsPath} id={String(value)} />;
    if (meta.type === "enum" || meta.type === "enum_list")
      return (Array.isArray(value) ? value : [value])
        .map((one) => meta.values?.find((known) => known.value === one)?.label ?? String(one))
        .join(", ");
    return showValue(meta.type, value);
  };
  /**
   * Saves values of a row, each with the value the person began from. When someone else changed
   * one of them since, the person is asked which to keep (#1189). Gives the row as it is then, and
   * whether anything was written; a question closed without an answer is a refusal, so what was typed stays.
   */
  const saveRow = async (
    row: DataRow,
    values: Record<string, unknown>,
    from: Record<string, unknown>,
  ): ReturnType<SaveRow> => {
    if (!rowPath) return { row, wrote: false };
    const at = rowPath(keyOf(row));
    const keep = (now: DataRow) =>
      // Two rows can be saved at the same time: each is added to what is there when it ends.
      setSaved((held) => ({
        of: pageNow.current,
        rows: { ...(held?.of === pageNow.current ? held?.rows : {}), [keyOf(row)]: now },
      }));
    let send = values;
    let began = from;
    for (;;) {
      try {
        const saved = await api.post<DataRow>(
          at.replace(/\/(row|source-row)\//, "/$1-changes/"),
          changeOf(send, began),
        );
        keep(saved);
        return { row: saved, wrote: true };
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "row_changed")) throw error;
        const names = error.fields.map((field) => field.path.slice(1));
        const now = await api.get<DataRow>(at);
        const kept = await clash.ask(
          names.map((name) => ({
            name,
            theirs: inWords(name, now[name], "Their"),
            mine: inWords(name, send[name], "Your"),
          })),
          Object.keys(send).length > names.length,
        );
        if (!kept) throw error;
        // What was shown is what the answer is about: a later change is asked about again.
        began = { ...began, ...Object.fromEntries(names.map((name) => [name, now[name]])) };
        if (kept === "theirs") {
          send = Object.fromEntries(Object.entries(send).filter(([name]) => !names.includes(name)));
          if (Object.keys(send).length === 0) {
            // Someone can have saved the row again while the question was open: it is shown as it is.
            const latest = await api.get<DataRow>(at).catch(() => now);
            keep(latest);
            return { row: latest, wrote: false };
          }
          began = Object.fromEntries(Object.keys(send).map((name) => [name, began[name]]));
        }
      }
    }
  };
  const deleteChecked = async () => {
    const ids = [...checked];
    const sure = await ask.confirm({
      title: `Delete ${ids.length === 1 ? "this row" : `these ${ids.length} rows`}?`,
      text: "They are removed for everyone. This cannot be undone.",
      action: ids.length === 1 ? "Delete the row" : `Delete ${ids.length} rows`,
      danger: true,
    });
    if (!sure) return;
    try {
      const done = await api.post<{ deleted: string[]; missing: string[] }>(
        props.rowsPath.replace("/rows/", "/row-deletions/"),
        { ids },
      );
      notify.success(
        `${done.deleted.length} ${done.deleted.length === 1 ? "row" : "rows"} deleted.${
          done.missing.length > 0
            ? ` ${done.missing.length} were gone already, or were not yours to delete.`
            : ""
        }`,
      );
      setChecked(new Set());
      page.reload();
    } catch (error) {
      notify.error(error);
    }
  };

  const fill = props.fill === true;
  return (
    <div className={`flex flex-col gap-3 ${fill ? "min-h-0 flex-1" : ""}`}>
      {may.line}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        {props.lead}
        {/* What a read-only table says stands in the row. The keys are behind a button: two
            lines above every grid kept its first row far from the top (P4-1). */}
        {props.readOnlyNote && !props.noteBelow ? (
          // A long table path in it breaks where it must, never past a phone's edge (#408).
          <p className="m-0 min-w-0 text-body-sm text-ink-muted [overflow-wrap:anywhere]">
            {props.readOnlyNote}
          </p>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {props.scope ? (
            <label className="flex min-h-8 items-center gap-2 text-body-sm">
              <input
                type="checkbox"
                checked={scopeOn}
                onChange={(event) =>
                  setUrl({ every: event.currentTarget.checked ? undefined : "1", ...toFirst })
                }
                className="size-4 accent-[var(--color-action)]"
              />
              {props.scope.label}
            </label>
          ) : null}
          {props.readOnlyNote ? null : (
            <Popover
              title="Keys in the table"
              trigger={
                <Button size="small" variant="quiet">
                  <Keyboard aria-hidden="true" size={14} /> Keys
                </Button>
              }
            >
              <p className="m-0">
                Arrow keys move between cells; Enter or F2 changes one, Escape puts it back. Shift
                with Enter or a click on a heading adds a column to the sort.
              </p>
              <p className="m-0 mt-2">In a filter, type:</p>
              <ul className="m-0 mt-1 flex flex-col gap-0.5 pl-5">
                <li>text to look for, or a value to match</li>
                <li>
                  <Code>{"> 100"}</Code>, <Code>{">= 100"}</Code>, <Code>{"< 100"}</Code> or{" "}
                  <Code>{"<= 100"}</Code>
                </li>
                <li>
                  <Code>{"10..20"}</Code> for a range, both ends included. <Code>{"10.."}</Code> and{" "}
                  <Code>{"..20"}</Code> leave one end open
                </li>
                <li>
                  <Code>{"!x"}</Code> for rows that are not exactly x, <Code>{"!~x"}</Code> for text
                  that does not hold x
                </li>
                <li>
                  <Code>{"a | b"}</Code> for rows that are a or b
                </li>
                <li>
                  <Code>empty</Code> for rows with no value, <Code>{"!empty"}</Code> for rows with
                  one
                </li>
              </ul>
            </Popover>
          )}
          <ColumnsMenu
            columns={columns.map((column) => ({ key: column.name, label: column.name }))}
            shown={order.length === columns.length && chosen.length === 0 ? undefined : order}
            onChange={(next) => setUrl({ cols: next ?? [], hide: [] })}
          >
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={lockFirst}
                onChange={() => setUrl({ unlock: lockFirst ? "1" : undefined })}
                className="mt-0.5 size-4 accent-[var(--color-action)]"
              />
              <span className="flex flex-col">
                Lock the first column
                <span className="text-body-sm text-ink-muted">
                  It stays in view when the table is scrolled sideways. Put the column you want
                  first.
                </span>
              </span>
            </label>
          </ColumnsMenu>
          <Button
            size="small"
            aria-pressed={compact}
            onClick={() => setUrl({ density: compact ? "standard" : "compact" })}
          >
            {compact ? "Standard rows" : "Compact rows"}
          </Button>
          {parts.length > 1 ? (
            <SelectField
              inline
              name="match"
              label="Rows must match"
              value={any ? "any" : "all"}
              options={[
                { value: "all", label: "every filter" },
                { value: "any", label: "any filter" },
              ]}
              onChange={(next) => setUrl({ match: next === "any" ? "any" : undefined, ...toFirst })}
            />
          ) : null}
          {viewsOf(props.rowsPath, props.tableId) ? (
            <ViewsMenu
              {...(viewsOf(props.rowsPath, props.tableId) as ViewsOf)}
              omit={["row", "page", "back"]}
            />
          ) : null}
          {exportHref ? (
            <Button size="small" href={exportHref} download>
              <Download aria-hidden="true" size={14} /> CSV
            </Button>
          ) : custom ? (
            <Button size="small" disabled>
              <Download aria-hidden="true" size={14} /> CSV
            </Button>
          ) : null}
          {canAdd ? (
            <Button
              variant="primary"
              disabled={!may.can}
              {...(may.reason ? { tooltip: may.reason } : {})}
              onClick={() => setAdding(true)}
            >
              Add row
            </Button>
          ) : null}
        </span>
      </div>
      {url.row && !shown && pageData && !open && (goneRow || !custom || !rowPath) ? (
        <Notice
          tone="attention"
          action={
            <Button size="small" onClick={() => void choose(undefined)}>
              Close
            </Button>
          }
        >
          {goneRow && (goneRow as { status?: number }).status !== 404
            ? "That row could not be read. Try the link again."
            : custom && rowPath
              ? "That row is gone: it was deleted, or its ID is not one of this table's."
              : "That row is not on this page, and this source cannot read one row alone."}
        </Notice>
      ) : null}
      {filterBroken ? (
        <Notice tone="danger">
          {Object.entries(filterErrors)
            .map(([column, message]) => `${column}: ${message}`)
            .join(" ")}
        </Notice>
      ) : null}
      {workerSaid ? (
        workerSaid
      ) : page.error ? (
        <ErrorState
          error={page.error}
          what="the rows"
          onRetry={page.reload}
          help={
            props.failedHelp?.(page.error) ??
            (props.indexesAt && (page.error as Partial<ApiError>).code === "too_slow" ? (
              <>
                An index on the columns you filter and sort by makes this faster.{" "}
                <Link to={props.indexesAt} className="text-action underline">
                  Add an index
                </Link>
              </>
            ) : undefined)
          }
        />
      ) : null}
      {checked.size > 0 && canBatch ? (
        <div
          role="toolbar"
          aria-label="What to do with the selected rows"
          className="flex flex-wrap items-center gap-3 rounded-control bg-action-soft px-3 py-2"
        >
          <span className="text-body-sm font-medium">
            {checked.size} {checked.size === 1 ? "row" : "rows"} selected
          </span>
          <Button size="small" variant="danger" onClick={() => void deleteChecked()}>
            {checked.size === 1 ? "Delete the row" : `Delete ${checked.size} rows`}
          </Button>
          <Button size="small" variant="quiet" onClick={() => setChecked(new Set())}>
            Clear
          </Button>
        </div>
      ) : null}
      <div className={`flex min-h-0 gap-4 ${fill ? "flex-1" : ""}`}>
        <div className={`min-w-0 flex-1 ${fill ? "flex min-h-0 flex-col" : ""}`}>
          {/* grid-allowed: a table's own rows, edited in place and filtered by the server */}
          <Grid<DataRow>
            fill={fill}
            navigation="grid"
            lockFirst={lockFirst}
            density={compact ? "compact" : "standard"}
            label={props.label}
            columns={grid}
            rows={rows}
            rowKey={keyOf}
            selectedKey={url.row}
            onSelect={(row) => void choose(keyOf(row))}
            {...(canBatch ? { checked, onCheck: setChecked } : {})}
            sort={sort}
            onSort={(column, additive) => {
              setUrl({ sort: nextSort(sort, column, additive), ...toFirst });
            }}
            editor={({ column: edited, value, save, cancel, changed }) => {
              const meta = columns.find((one) => one.name === edited.name);
              return meta && CELL_CONTROLS.has(meta.type) ? (
                <CellControl
                  column={meta}
                  value={value}
                  rowsPath={props.rowsPath}
                  save={save}
                  cancel={cancel}
                  changed={changed}
                />
              ) : undefined;
            }}
            onEditLost={(column, lost) => sayLost(column, lost)}
            filters={typed}
            filterErrors={filterErrors}
            onFilter={(column, text) => {
              setTyped((current) => ({ ...current, [column]: text }));
            }}
            {...(canEdit
              ? {
                  onEdit: (row: DataRow, column: string, value: unknown, from: unknown) =>
                    saveRow(row, { [column]: value }, { [column]: from ?? null }),
                }
              : {})}
            cell={(row, column) => {
              const value = row[column.name];
              if (column.type === "file" && typeof value === "string" && props.filesPath) {
                return (
                  <a className="text-action" href={`/api/v1${props.filesPath}/${value}/content`}>
                    Download
                  </a>
                );
              }
              const meta = columns.find((one) => one.name === column.name);
              if (meta && column.type === "enum" && typeof value === "string") {
                return <ValueOf column={meta} value={value} />;
              }
              if (meta && column.type === "enum_list" && Array.isArray(value)) {
                return (
                  <span className="inline-flex flex-wrap gap-1">
                    {value.map((one) => (
                      <ValueOf key={String(one)} column={meta} value={String(one)} />
                    ))}
                  </span>
                );
              }
              if (column.type === "reference" && typeof value === "string") {
                // The row it points to, by what that table says stands for a row.
                const label = pageData?.expanded?.[column.name]?.[value];
                if (label !== undefined && label !== null) return String(label);
                return (
                  <span className="font-mono text-code-sm text-ink-muted">{String(value)}</span>
                );
              }
              if (column.name === keyColumn && column.type === "uuid") {
                return (
                  <span className="font-mono text-code-sm text-ink-muted">{String(value)}</span>
                );
              }
              return undefined;
            }}
            empty={
              !pageData
                ? asking
                  ? (waiting ?? "")
                  : props.worker && isNoWorker(page.error)
                    ? `The rows are shown once a worker of ${poolPhrase(props.worker.pool)} answers.`
                    : ""
                : url.page
                  ? // The rows it held were deleted since, or the filter no longer reaches here.
                    "This page has no rows."
                  : filter
                    ? "No rows match the filters."
                    : "This table has no rows yet."
            }
          />
        </div>
        {clash.question}
        <Inspector
          open={open !== undefined}
          label="The chosen row"
          title="Row"
          eyebrow={open ? keyOf(open) : undefined}
          subject={url.row}
          onClose={() => void choose(undefined)}
          footer={
            open && canDelete && rowPath ? (
              <RemoveButton
                label="Delete row"
                confirm="Delete this row? It is removed for everyone. This cannot be undone."
                run={() => api.delete(rowPath(keyOf(open)))}
                onDone={() => {
                  setUrl({ row: undefined });
                  page.reload();
                }}
              />
            ) : undefined
          }
        >
          {open ? (
            <RowEditor
              key={keyOf(open)}
              row={open}
              columns={columns}
              editable={canEdit}
              rowsPath={props.rowsPath}
              filesPath={props.filesPath}
              onSave={(values, from) => saveRow(open, values, from)}
              onDirty={(now) => {
                unsaved.current = now;
              }}
            />
          ) : null}
        </Inspector>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-body-sm text-ink-muted">
        <span aria-live="polite">
          {/* The first page waited for is shown waiting in the grid; here it is only announced. */}
          {asking && !pageData ? (
            <span className="sr-only">{waiting}</span>
          ) : asking ? (
            waiting
          ) : rows.length === 0 ? (
            ""
          ) : (
            `${rows.length} ${rows.length === 1 ? "row" : "rows"} on this page${
              typeof counted === "number"
                ? `, of ${count(counted)}${filter ? " that match" : ""}`
                : ""
            }`
          )}
        </span>
        {props.readOnlyNote && props.noteBelow ? (
          <p className="m-0 min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]">
            {props.readOnlyNote}
          </p>
        ) : null}
        <span className="flex gap-2">
          <Button
            size="small"
            disabled={!url.page}
            onClick={() => {
              const before = url.back.at(-1);
              setUrl({
                back: url.back.slice(0, -1),
                page: before && before !== "-" ? before : undefined,
              });
            }}
          >
            Previous
          </Button>
          <Button
            size="small"
            disabled={!pageData?.nextCursor}
            // While a page is read, what is shown is the page before it, and so is its cursor.
            loading={page.stale === true}
            onClick={() => {
              // One step forward: the page shown now is where Previous comes back to.
              setUrl({
                back: [...url.back, url.page ?? "-"],
                page: pageData?.nextCursor ?? undefined,
              });
            }}
          >
            Next
          </Button>
        </span>
      </div>
      <AddRow
        open={adding}
        onClose={() => setAdding(false)}
        columns={columns.filter((column) => column.writable)}
        rowsPath={props.rowsPath}
        {...(props.filesPath ? { filesPath: props.filesPath } : {})}
        onAdded={() => {
          setAdding(false);
          page.reload();
        }}
      />
    </div>
  );
}

/** A row's values, changed in the inspector beside the grid and saved together. */
/** What an enum column offers in a form: nothing, then each value by its label. A value it holds and no longer offers stays in the list. */
function valueOptions(column: RowColumn, held: string) {
  const offered = (column.values ?? []).map((one) => ({
    value: one.value,
    label: one.label ?? one.value,
  }));
  return [
    { value: "", label: column.required ? "Select" : "No value" },
    ...offered,
    ...(held && !offered.some((one) => one.value === held)
      ? [{ value: held, label: `${held} (no longer offered)` }]
      : []),
  ];
}
const listOf = (text: string) =>
  text
    .split(",")
    .map((one) => one.trim())
    .filter(Boolean);

/** Whether the list of a select is open, where the browser can say it. */
const listIsOpen = (select: HTMLSelectElement) => {
  try {
    return select.matches(":open");
  } catch {
    return false;
  }
};

/** The types whose cell is changed in the grid by a control of its own, not by typing the raw value. */
const CELL_CONTROLS = new Set(["enum", "enum_list", "reference", "date", "timestamp"]);

/**
 * Says that a change to a cell was not saved because its row left the list, and offers the text.
 * Where the browser gives no clipboard, the message comes back with the whole text to copy by hand.
 */
function sayLost(column: string, lost: string, whole = false) {
  const text = lost.length > 80 && !whole ? `${lost.slice(0, 80)}…` : lost;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(lost);
      notify.success("Copied what you entered.");
    } catch {
      sayLost(column, lost, true);
    }
  };
  notify.error(
    new Error(
      `Your change to ${column} was not saved, because its row is not in this list any more.${text ? ` You entered: ${text}` : ""}`,
    ),
    lost && !whole ? { action: { label: "Copy what I entered", onClick: () => void copy() } } : {},
  );
}

/**
 * The control that changes one cell of the grid, where a value is chosen and not typed: a list's
 * value in a select, and a several-valued list, a row of another table, a day or a moment in a
 * small dialog that holds the field the row's inspector has. Escape puts the cell back.
 */
function CellControl({
  column,
  value,
  rowsPath,
  save,
  cancel,
  changed,
}: {
  column: RowColumn;
  value: unknown;
  rowsPath: string;
  save: (next: unknown, from: unknown) => Promise<void>;
  cancel: () => void;
  /** Told what was chosen and not saved yet, in words. */
  changed: (chosen: string) => void;
}) {
  const held = Array.isArray(value) ? value.map(String) : value == null ? [] : [String(value)];
  const [text, setText] = useState(
    column.type === "enum_list"
      ? held.join(",")
      : column.type === "timestamp" && typeof value === "string"
        ? localWall(value, "T")
        : value == null
          ? ""
          : String(value),
  );
  const choose = (next: string) => {
    setText(next);
    // An ID says nothing to a person: that a row was chosen is said without it.
    changed(column.type === "reference" ? "" : next.split(",").join(", "));
  };
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // An arrow key in a closed select changes its value at once, on the way to the one that is meant:
  // it is kept here, and saved by Enter or by leaving the cell. A press on a choice saves it.
  const byKey = useRef(false);
  const ended = useRef(false);
  /** The choice the person made, and the one the cell held then. Someone else can change the row meanwhile. */
  const [chosen, setChosen] = useState<string>();
  const from = useRef(held[0] ?? "");
  if (chosen === undefined) from.current = held[0] ?? "";
  // The dialog's field begins with the value the cell held when it was opened.
  const [opened] = useState(value);
  const [start] = useState(text);
  // The dialog is put on the page shut and opened, so that it arrives with its motion.
  const [arrived, setArrived] = useState(false);
  useEffect(() => setArrived(true), []);
  if (column.type === "enum") {
    const keep = (next: string | undefined) => {
      if (ended.current) return;
      if (next === undefined || next === from.current) {
        cancel();
        return;
      }
      ended.current = true;
      setBusy(true);
      void save(next === "" ? null : next, from.current === "" ? null : from.current)
        // Refused: the cell says why, and it can be chosen again.
        .catch(() => {
          ended.current = false;
        })
        .finally(() => setBusy(false));
    };
    return (
      <select
        // biome-ignore lint/a11y/noAutofocus: the person just asked to change this cell
        autoFocus
        aria-label={column.name}
        value={chosen ?? held[0] ?? ""}
        disabled={busy}
        className="-mx-1.5 h-7 w-[calc(100%+0.75rem)] min-w-24 rounded-inner border border-action bg-surface px-1.5 text-ink"
        onChange={(event) => {
          const next = event.currentTarget.value;
          setChosen(next);
          changed(event.currentTarget.selectedOptions[0]?.textContent ?? next);
          if (!byKey.current) keep(next);
        }}
        onPointerDown={() => {
          byKey.current = false;
        }}
        onBlur={() => keep(chosen)}
        onKeyDown={(event) => {
          // The grid's own keys are not for a cell being changed; the page's go on.
          if (keepsKey(event)) event.stopPropagation();
          byKey.current = true;
          // Firefox tells the page of the keys of its open list too: Enter and Escape are the list's.
          if (listIsOpen(event.currentTarget)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            keep(chosen);
          }
          if (event.key === "Escape") {
            // The blur that follows as the select goes must not save what the arrows reached.
            ended.current = true;
            cancel();
          }
        }}
      >
        {valueOptions(column, held[0] ?? "").map((one) => (
          <option key={one.value} value={one.value}>
            {one.label}
          </option>
        ))}
      </select>
    );
  }
  const offered = valueOptions(column, "").slice(1);
  const options = [
    ...offered,
    ...held
      .filter((one) => !offered.some((known) => known.value === one))
      .map((one) => ({ value: one, label: `${one} (no longer offered)` })),
  ];
  return (
    // A press inside the dialog bubbles through the portal to the row, which would choose it.
    // biome-ignore lint/a11y/noStaticElementInteractions: only keeps the press from reaching the row behind the dialog.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the dialog's own controls take the keys.
    <span onClick={(event) => event.stopPropagation()}>
      <Dialog open={arrived} onClose={cancel} title={`Change ${column.name}`}>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (stopAtHalfTyped(event.currentTarget)) return;
            // Nothing was changed: what someone else saved meanwhile stays.
            if (isUntouched(column.type, text, start)) {
              cancel();
              return;
            }
            setError(undefined);
            setBusy(true);
            try {
              await save(parseValue(column.type, text), opened);
            } catch (caught) {
              setError(failureText(caught));
            } finally {
              setBusy(false);
            }
          }}
        >
          {column.type === "enum_list" ? (
            <MultiSelectField
              label={column.name}
              inline
              value={listOf(text)}
              options={options}
              onChange={(next) => choose(next.join(","))}
            />
          ) : column.type === "reference" ? (
            <ReferenceField column={column} rowsPath={rowsPath} value={text} onChange={choose} />
          ) : (
            <DateField
              name={column.name}
              label={column.name}
              value={text}
              required={false}
              {...(column.type === "timestamp" ? { withTime: true, hint: "Your time zone." } : {})}
              onChange={choose}
            />
          )}
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={cancel}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy}>
              Save
            </Button>
          </div>
        </form>
      </Dialog>
    </span>
  );
}

/** A yes/no column: one control in every form, a select, since a typed word is only refused at save. */
function BooleanField({
  column,
  value,
  error,
  onChange,
}: {
  column: RowColumn;
  value: string;
  error?: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <SelectField
      name={column.name}
      label={column.name}
      value={value}
      required={column.required}
      options={[
        { value: "", label: column.required ? "Select" : "No value" },
        { value: "true", label: "Yes" },
        { value: "false", label: "No" },
      ]}
      error={error}
      onChange={onChange}
    />
  );
}

/** How many rows of the table a reference points to are offered by name, before the typing. */
const OFFERED = 50;
/** How long after the last key what is typed is sent to the server. */
const TYPING_MS = 250;

/**
 * What a typed search asks of a table whose rows are named by this column: text is looked for
 * inside the name, a number or a yes or no is matched whole, and a column that cannot be searched
 * (JSON, a file, a list) or text that does not read as its type asks for nothing.
 */
export function pickerFilter(
  display: string | undefined,
  type: string | undefined,
  text: string,
): object | null {
  const typed = text.trim();
  if (!display || typed === "") return null;
  if (type === undefined || type === "text")
    return { column: display, op: "contains", value: text };
  if (["json", "file", "enum_list"].includes(type)) return null;
  try {
    return { column: display, op: "eq", value: parseValue(type, typed) };
  } catch {
    return null;
  }
}

/** The table a reference points to, and what stands for one of its rows. */
function usePointedTable(column: RowColumn, rowsPath: string) {
  const target = column.references ?? "";
  const root = rowsPath.includes("/rows/") ? rowsPath.split("/rows/")[0] : undefined;
  const table = useLoad<{
    display?: string | null;
    columns?: { name: string; type: string; status?: string }[];
  }>(root ? `${root}/tables/${target}` : null);
  // What stands for a row, or, when the table names none, its name or title, or its first text
  // column: a person picks a pet by its name, never by an ID (A2-06; Fernhill's pets name none).
  const display = table.data?.display ?? displayGuess(table.data?.columns ?? []);
  const labelOf = (row: DataRow) => {
    const named = display ? row[display] : undefined;
    return named === undefined || named === null ? String(row.id) : String(named);
  };
  return { target, root, table, display, labelOf };
}

/** The name of the row with this ID in the table a reference points to; nothing asked without one. */
function usePointedName(
  { root, target, table, labelOf }: ReturnType<typeof usePointedTable>,
  id: string | undefined,
): string {
  const row = useLoad<DataRow>(root && table.data && id ? `${root}/row/${id}/${target}` : null);
  if (row.data) return labelOf(row.data);
  // One the person may not read is said in words, never by its ID (#300).
  if (row.error)
    return row.error.status === 403 || row.error.status === 404
      ? "A row you can't see"
      : (id ?? "");
  return table.error ? (id ?? "") : "Reading…";
}

/** The row a reference points to, by its name. */
function PointedRow({ column, rowsPath, id }: { column: RowColumn; rowsPath: string; id: string }) {
  return <>{usePointedName(usePointedTable(column, rowsPath), id)}</>;
}

/**
 * A reference column: the row it points to is chosen by what its table says stands for a row,
 * as the grid shows it, and the ID is not typed. What is typed is sent to the server, which
 * finds the rows whose name contains it, so a row past the first page can be found. Where the
 * table cannot be read, the ID is typed.
 */
function ReferenceField({
  column,
  rowsPath,
  value,
  error,
  onChange,
}: {
  column: RowColumn;
  rowsPath: string;
  value: string;
  error?: string | undefined;
  onChange: (value: string) => void;
}) {
  const pointed = usePointedTable(column, rowsPath);
  const { target, root, table, display, labelOf } = pointed;
  const [typed, setTyped] = useState("");
  const [sent, setSent] = useState("");
  useEffect(() => {
    if (typed === sent) return;
    const timer = setTimeout(() => setSent(typed), TYPING_MS);
    return () => clearTimeout(timer);
  }, [typed, sent]);
  const asked = pickerFilter(
    display,
    table.data?.columns?.find((one) => one.name === display)?.type,
    sent,
  );
  const filter = asked ? `&filter=${encodeURIComponent(JSON.stringify(asked))}` : "";
  const rows = useLoad<{ items: DataRow[]; nextCursor: string | null }>(
    root && table.data ? `${root}/rows/${target}?limit=${OFFERED}${filter}` : null,
  );
  // The same list until the server answers again: a list that changes under the box resets what is typed in it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: labelOf follows display
  const options = useMemo(
    () => (rows.data?.items ?? []).map((row) => ({ value: String(row.id), label: labelOf(row) })),
    [rows.data, display],
  );
  const held = value !== "" && !options.some((one) => one.value === value);
  // The row now chosen is shown by its name even when it is not among those listed.
  const heldLabel = usePointedName(pointed, held ? value : undefined);
  const offered = useMemo(
    () => (held ? [{ value, label: heldLabel }, ...options] : options),
    [held, value, heldLabel, options],
  );
  // The ID is typed only where the table cannot be read at all. A search that fails keeps the picker.
  if (!root || table.error || (rows.error && !filter)) {
    return (
      <TextField
        name={column.name}
        label={column.name}
        value={value}
        required={false}
        hint={`The ID of a row of ${target}`}
        error={error}
        onChange={onChange}
      />
    );
  }
  const chosen = options.find((one) => one.value === value)?.label ?? heldLabel;
  return (
    <ComboboxField
      label={column.name}
      required={column.required}
      options={offered}
      value={value || undefined}
      error={error}
      hint={
        rows.data?.nextCursor
          ? `A row of ${target}. Type to find more.`
          : `A row of ${target}${column.required ? "" : ", optional"}`
      }
      placeholder={rows.data ? "Select a row" : "Loading…"}
      onChange={(next) => onChange(next ?? "")}
      // Choosing a row puts its name in the box: that is not a search for it.
      {...(display ? { onSearch: (text: string) => setTyped(text === chosen ? "" : text) } : {})}
    />
  );
}

/**
 * Every form drawn from a schema in a workspace (Start a flow, Test run, a schedule's input) asks
 * for a field that is a row of a table (`x-row-of`) with the same picker a reference column has
 * in Add row: the rows by what names them, searched as typed.
 */
export function WorkspaceRowPicker({ root, children }: { root: string; children: ReactNode }) {
  return (
    <RowsRoot.Provider value={root}>
      <SchemaRowField.Provider value={RowOf}>{children}</SchemaRowField.Provider>
    </RowsRoot.Provider>
  );
}

/** The workspace whose rows a form's row picker offers. */
const RowsRoot = createContext("");

function RowOf(props: RowFieldProps) {
  const root = useContext(RowsRoot);
  return (
    <ReferenceField
      column={{
        name: props.label,
        type: "reference",
        required: props.required,
        writable: true,
        references: props.table,
      }}
      rowsPath={`${root}/rows/${props.table}`}
      value={props.value}
      error={props.error}
      onChange={(next) => props.onChange(next === "" ? undefined : next)}
    />
  );
}

/** The button of a file field, in the inspector and in Add row: it chooses a file, or replaces the one there is. */
function ChooseFileButton({
  chosen,
  loading,
  onClick,
}: {
  chosen: boolean;
  loading?: boolean;
  onClick: () => void;
}) {
  return (
    <Button {...(loading !== undefined ? { loading } : {})} onClick={onClick}>
      {chosen ? "Replace" : "Select a file"}
    </Button>
  );
}

/**
 * The file in a file column, replaced or removed from the inspector. Each is asked about first,
 * and says that the old file stays in the row's history, so nothing is lost by saying yes.
 */
function FileField({
  column,
  value,
  filesPath,
  editable,
  onSave,
}: {
  column: RowColumn;
  value: unknown;
  filesPath: string | undefined;
  editable: boolean;
  onSave: SaveRow;
}) {
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const has = typeof value === "string" && value !== "";
  const change = async (next: File | null) => {
    // With no file there is nothing to replace and no history to say: choosing one just adds it.
    const sure =
      (!has && next) ||
      (await ask.confirm({
        title: next
          ? `Replace the file in ${column.name}?`
          : `Remove the file from ${column.name}?`,
        text: `${
          next ? `${next.name} takes its place. ` : "The row will have no file. "
        }The old file stays in this row's history, until that history expires.`,
        action: next ? "Replace" : "Remove",
        danger: next === null,
      }));
    if (!sure) return;
    setBusy(true);
    try {
      const stored = next
        ? await api.upload<{ id: string }>(
            `${filesPath}?name=${encodeURIComponent(next.name)}`,
            next,
          )
        : null;
      const { wrote } = await onSave(
        { [column.name]: stored ? stored.id : null },
        { [column.name]: value ?? null },
      );
      if (wrote) notify.success(next ? (has ? "File replaced." : "File added.") : "File removed.");
    } catch (error) {
      notify.error(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <span className="text-body-sm text-ink-muted">{column.name}</span>
      <div className="flex flex-wrap items-center gap-2">
        {has && filesPath ? (
          <a className="text-action" href={`/api/v1${filesPath}/${value}/content`}>
            Download
          </a>
        ) : (
          <span className="font-mono text-code">{has ? String(value) : "—"}</span>
        )}
        {editable && filesPath ? (
          <>
            <input
              ref={input}
              type="file"
              hidden
              aria-label={`New file for ${column.name}`}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void change(file);
              }}
            />
            <ChooseFileButton chosen={has} loading={busy} onClick={() => input.current?.click()} />
            {has ? (
              <Button disabled={busy} onClick={() => void change(null)}>
                Remove
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

/** The body that saves values of a row. In `from`, a long number is as the database has it. */
function changeOf(values: Record<string, unknown>, from: Record<string, unknown>): JsonText {
  const began = Object.entries(from).map(([name, value]) => {
    // Not all of its long numbers are known here: it goes back as the API gave it.
    const given = foundIn(value).more ? JSON.stringify(value) : exactJson(value ?? null);
    return `${JSON.stringify(name)}:${given}`;
  });
  return new JsonText(`{"values":${JSON.stringify(values)},"from":{${began.join(",")}}}`);
}

/** Saves values of a row, given what each was when the person began. */
type SaveRow = (
  values: Record<string, unknown>,
  from: Record<string, unknown>,
) => Promise<{ row: DataRow; wrote: boolean }>;

/** Text longer than this is edited in a text area, as the kit's forms do. */
const LONG_TEXT = 200;

/** What a refused save says of each field it names, by the column's name: for the field itself. */
function fieldMessages(error: unknown): Record<string, string> {
  return Object.fromEntries(
    ((error as ApiError).fields ?? []).map((field) => [field.path.slice(1), field.message]),
  );
}

function RowEditor({
  row,
  columns,
  editable,
  rowsPath,
  filesPath,
  onSave,
  onDirty,
}: {
  row: DataRow;
  columns: RowColumn[];
  editable: boolean;
  rowsPath: string;
  filesPath?: string | undefined;
  onSave: SaveRow;
  /** Whether there are edits not saved, for the table to ask before another row is chosen. */
  onDirty: (dirty: boolean) => void;
}) {
  const [text, setText] = useState<Record<string, string>>({});
  // The value each changed field began from: the row can be read again while the person types.
  const [began, setBegan] = useState<DataRow>({});
  const change = (name: string, value: string) => {
    if (!(name in text)) setBegan((current) => ({ ...current, [name]: row[name] ?? null }));
    setText((current) => ({ ...current, [name]: value }));
  };
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const inField = (column: RowColumn, value: unknown) =>
    column.type === "enum_list"
      ? showValue("enum_list", value)
      : value === null || value === undefined
        ? ""
        : column.type === "json" || typeof value === "object"
          ? exactJson(value, 2)
          : column.type === "timestamp"
            ? // The reader's own clock, as a date field holds it; what is stored shows on hover.
              localWall(String(value), "T")
            : String(value);
  const shown = (column: RowColumn) => inField(column, row[column.name]);
  /** Whether a field holds something else than it began with. One put back as it was is no change. */
  const isChanged = ([name, typed]: [string, string]) => {
    const column = columns.find((one) => one.name === name);
    if (!column) return true;
    const text = withItsBreaks(typed, began[name]);
    return !isUntouched(column.type, text, inField(column, began[name]));
  };
  // Counts each Discard: a date that could not be read is taken out of its box too.
  const [discarded, setDiscarded] = useState(0);
  const dirty = Object.entries(text).some(isChanged);
  useNavigationGuard(dirty, "Your changes to this row are not saved.");
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  // Text that is already long or runs over lines gets room to be read. JSON is a code field.
  const roomy = (column: RowColumn) => {
    const value = shown(column);
    return value.length > LONG_TEXT || value.includes("\n");
  };
  return (
    <form
      className="flex flex-col gap-3"
      // A field left as it began shows what the row holds now, which someone else can have changed.
      onBlur={() =>
        setText((current) =>
          Object.entries(current).every(isChanged)
            ? current
            : Object.fromEntries(Object.entries(current).filter(isChanged)),
        )
      }
      onSubmit={async (event) => {
        event.preventDefault();
        if (stopAtHalfTyped(event.currentTarget)) return;
        const values: Record<string, unknown> = {};
        const wrong: Record<string, string> = {};
        for (const [name, typed] of Object.entries(text).filter(isChanged)) {
          const column = columns.find((one) => one.name === name);
          if (!column) continue;
          try {
            values[name] = parseValue(column.type, withItsBreaks(typed, began[name]), began[name]);
          } catch (error) {
            wrong[name] = (error as Error).message;
          }
        }
        setErrors(wrong);
        if (Object.keys(wrong).length > 0 || !dirty) return;
        setBusy(true);
        try {
          const names = Object.keys(values);
          const { row: now, wrote } = await onSave(
            values,
            Object.fromEntries(names.map((name) => [name, began[name]])),
          );
          if (wrote) notify.success("Row saved.");
          // What was typed meanwhile goes on from what the row holds now.
          setBegan((current) => ({
            ...current,
            ...Object.fromEntries(names.map((name) => [name, now[name] ?? null])),
          }));
          // What was typed while the row was saved is not saved yet: it stays in its field.
          setText((current) =>
            Object.fromEntries(
              Object.entries(current).filter(([name, typed]) => typed !== text[name]),
            ),
          );
        } catch (error) {
          // A refusal that names fields says so under each; one that names none is a toast.
          const named = fieldMessages(error);
          setErrors(named);
          if (Object.keys(named).length === 0) notify.error(error);
          else notify.error(new Error((error as Error).message));
        } finally {
          setBusy(false);
        }
      }}
    >
      {columns.map((column) =>
        editable && column.writable && column.type === "boolean" ? (
          <BooleanField
            key={column.name}
            column={column}
            value={text[column.name] ?? shown(column)}
            error={errors[column.name]}
            onChange={(value) => change(column.name, value)}
          />
        ) : editable && column.writable && column.type === "reference" && column.references ? (
          <ReferenceField
            key={column.name}
            column={column}
            rowsPath={rowsPath}
            value={text[column.name] ?? shown(column)}
            error={errors[column.name]}
            onChange={(value) => change(column.name, value)}
          />
        ) : editable && column.writable && column.type === "enum" ? (
          <SelectField
            key={column.name}
            name={column.name}
            label={column.name}
            value={text[column.name] ?? shown(column)}
            options={valueOptions(column, text[column.name] ?? shown(column))}
            error={errors[column.name]}
            onChange={(value) => change(column.name, value)}
          />
        ) : editable && column.writable && column.type === "enum_list" ? (
          <MultiSelectField
            key={column.name}
            label={column.name}
            value={listOf(text[column.name] ?? shown(column))}
            options={valueOptions(column, "").slice(1)}
            error={errors[column.name]}
            onChange={(value) => change(column.name, value.join(","))}
          />
        ) : editable &&
          column.writable &&
          (column.type === "date" || column.type === "timestamp") ? (
          <DateField
            key={`${column.name} ${discarded}`}
            name={column.name}
            label={column.name}
            value={text[column.name] ?? shown(column)}
            required={column.required}
            {...(column.type === "timestamp" ? { withTime: true } : {})}
            {...(column.type === "timestamp" && typeof row[column.name] === "string"
              ? { hint: `Your time zone. Stored as ${utcOf(String(row[column.name]))}` }
              : {})}
            error={errors[column.name]}
            onChange={(value) => change(column.name, value)}
          />
        ) : editable && column.writable && column.type === "json" ? (
          <CodeField
            key={column.name}
            name={column.name}
            label={column.name}
            language="json"
            value={text[column.name] ?? shown(column)}
            required={column.required}
            error={errors[column.name]}
            onChange={(value) => change(column.name, value)}
          />
        ) : editable && column.writable && column.type !== "file" && roomy(column) ? (
          <TextAreaField
            key={column.name}
            name={column.name}
            label={column.name}
            value={text[column.name] ?? shown(column)}
            required={column.required}
            error={errors[column.name]}
            onChange={(value) => change(column.name, value)}
          />
        ) : editable && column.writable && column.type !== "file" ? (
          <TextField
            key={column.name}
            name={column.name}
            label={column.name}
            value={text[column.name] ?? shown(column)}
            required={column.required}
            error={errors[column.name]}
            onChange={(value) => change(column.name, value)}
          />
        ) : column.type === "file" ? (
          <FileField
            key={column.name}
            column={column}
            value={row[column.name]}
            filesPath={filesPath}
            editable={editable && column.writable}
            onSave={onSave}
          />
        ) : (
          <div key={column.name} className="flex flex-col gap-0.5">
            <span className="text-body-sm text-ink-muted">{column.name}</span>
            <span className="font-mono text-code break-words">
              {showValue(column.type, row[column.name]) || "—"}
            </span>
          </div>
        ),
      )}
      {editable ? (
        <div className="flex gap-2">
          <Button type="submit" variant="primary" loading={busy} disabled={!dirty}>
            Save row
          </Button>
          {dirty ? (
            <Button
              onClick={() => {
                setText({});
                setErrors({});
                setDiscarded((count) => count + 1);
              }}
            >
              Discard changes
            </Button>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}

function AddRow({
  open,
  onClose,
  columns,
  rowsPath,
  filesPath,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  columns: RowColumn[];
  rowsPath: string;
  filesPath?: string;
  onAdded: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, File>>({});
  const fileInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  // The files this form has stored, by column, so a try that is refused does not store them again.
  const uploaded = useRef<Record<string, { file: File; id: string }>>({});
  // Opened again, it does not still hold what the last try was refused for.
  useEffect(() => {
    if (open) {
      setErrors({});
      setFailure(undefined);
    }
  }, [open]);

  const submit = async () => {
    const row: DataRow = {};
    const found: Record<string, string> = {};
    for (const column of columns) {
      if (column.type === "file") continue;
      if (column.required && (values[column.name] ?? "").trim() === "") {
        found[column.name] = `${column.name} needs a value.`;
        continue;
      }
      try {
        const value = parseValue(column.type, values[column.name] ?? "");
        if (value !== null) row[column.name] = value;
      } catch (error) {
        found[column.name] = (error as Error).message;
      }
    }
    setErrors(found);
    setFailure(undefined);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      for (const [column, file] of Object.entries(files)) {
        // A file already stored for this form is kept between tries: a refused row does not
        // upload it again and leave one that no row names.
        let stored = uploaded.current[column];
        if (stored?.file !== file) {
          const made = await api.upload<{ id: string }>(
            `${filesPath}?name=${encodeURIComponent(file.name)}`,
            file,
          );
          stored = { file, id: made.id };
          uploaded.current[column] = stored;
        }
        row[column] = stored.id;
      }
      await api.post(rowsPath, row);
      notify.success("Row added.");
      setValues({});
      setFiles({});
      uploaded.current = {};
      onAdded();
    } catch (caught) {
      setErrors(fieldMessages(caught));
      setFailure((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const ordered = [
    ...columns.filter((column) => column.required),
    ...columns.filter((column) => !column.required),
  ];
  const firstOptional = ordered.find((column) => !column.required)?.name;
  return (
    <SideSheet
      open={open}
      onClose={onClose}
      title="Add row"
      description="Required values first. A value left empty is stored as none, or the column's default."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="add-row" variant="primary" loading={busy}>
            Add row
          </Button>
        </>
      }
    >
      <form
        id="add-row"
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (stopAtHalfTyped(event.currentTarget)) return;
          void submit();
        }}
      >
        {ordered.length > 0 && ordered[0]?.required ? (
          <p className="m-0 text-label text-ink-subtle uppercase">Required</p>
        ) : null}
        {ordered.map((column) => [
          column.name === firstOptional ? (
            <p
              key={`${column.name}-heading`}
              className="m-0 mt-2 text-label text-ink-subtle uppercase"
            >
              Optional
            </p>
          ) : null,
          column.type === "boolean" ? (
            <BooleanField
              key={column.name}
              column={column}
              value={values[column.name] ?? ""}
              error={errors[column.name]}
              onChange={(value) => setValues((current) => ({ ...current, [column.name]: value }))}
            />
          ) : column.type === "reference" && column.references ? (
            <ReferenceField
              key={column.name}
              column={column}
              rowsPath={rowsPath}
              value={values[column.name] ?? ""}
              error={errors[column.name]}
              onChange={(value) => setValues((current) => ({ ...current, [column.name]: value }))}
            />
          ) : column.type === "enum" ? (
            <SelectField
              key={column.name}
              name={column.name}
              label={column.name}
              value={values[column.name] ?? ""}
              options={valueOptions(column, "")}
              required={column.required}
              error={errors[column.name]}
              onChange={(value) => setValues((current) => ({ ...current, [column.name]: value }))}
            />
          ) : column.type === "enum_list" ? (
            <MultiSelectField
              key={column.name}
              label={column.name}
              value={listOf(values[column.name] ?? "")}
              options={valueOptions(column, "").slice(1)}
              error={errors[column.name]}
              onChange={(value) =>
                setValues((current) => ({ ...current, [column.name]: value.join(",") }))
              }
            />
          ) : column.type === "file" ? (
            <div key={column.name} className="flex flex-col gap-1">
              <span className="text-body-sm text-ink-muted">{column.name}</span>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="file"
                  hidden
                  aria-label={`File for ${column.name}`}
                  ref={(node) => {
                    fileInputs.current[column.name] = node;
                  }}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    setFiles((current) => {
                      const { [column.name]: _removed, ...rest } = current;
                      return file ? { ...rest, [column.name]: file } : rest;
                    });
                  }}
                />
                <ChooseFileButton
                  chosen={Boolean(files[column.name])}
                  onClick={() => fileInputs.current[column.name]?.click()}
                />
                {files[column.name] ? (
                  <>
                    <span className="font-mono text-code break-all">
                      {files[column.name]?.name}
                    </span>
                    <Button
                      onClick={() => {
                        const input = fileInputs.current[column.name];
                        if (input) input.value = "";
                        setFiles((current) => {
                          const { [column.name]: _removed, ...rest } = current;
                          return rest;
                        });
                      }}
                    >
                      Remove
                    </Button>
                  </>
                ) : (
                  <span className="text-ink-subtle">No file chosen</span>
                )}
              </div>
            </div>
          ) : column.type === "date" || column.type === "timestamp" ? (
            <DateField
              key={column.name}
              name={column.name}
              label={column.name}
              value={values[column.name] ?? ""}
              required={column.required}
              {...(column.type === "timestamp" ? { withTime: true } : {})}
              hint={`${typeLabel(column.type)}${column.required ? "" : ", optional"}${column.type === "timestamp" ? ", in your time zone." : ""}`}
              error={errors[column.name]}
              onChange={(value) => setValues((current) => ({ ...current, [column.name]: value }))}
            />
          ) : column.type === "json" ? (
            <CodeField
              key={column.name}
              name={column.name}
              label={column.name}
              language="json"
              value={values[column.name] ?? ""}
              required={column.required}
              hint={`${typeLabel(column.type)}${column.required ? "" : ", optional"}`}
              error={errors[column.name]}
              onChange={(value) => setValues((current) => ({ ...current, [column.name]: value }))}
            />
          ) : (
            <TextField
              key={column.name}
              name={column.name}
              label={column.name}
              value={values[column.name] ?? ""}
              required={column.required}
              hint={`${typeLabel(column.type)}${column.required ? "" : ", optional"}`}
              error={errors[column.name]}
              onChange={(value) => setValues((current) => ({ ...current, [column.name]: value }))}
            />
          ),
        ])}
        {failure ? <Notice tone="danger">{failure}</Notice> : null}
      </form>
    </SideSheet>
  );
}

// ----- Tables -----

interface TableSummary extends MaybeDerived {
  /** Tells apart two retired tables that had one name. */
  id?: string;
  name: string;
  description: string;
  /** `draft` for a table a draft makes, not deployed yet. */
  status: "active" | "retired" | "draft";
  managedIn: "code" | "ui";
  columnCount: number;
  rowCount: number;
  policy: { type: string; column?: string };
  /** Whether a draft waits to change it. Given to whoever may read drafts. */
  draft?: "new" | "changed" | "removed" | null;
}

/** Who sees a table's rows, in a word or two for its row in the list: the whole is its title. */
export function policyShort(policy: { type: string; rules?: unknown[] }): string {
  if (policy.type === "owner") return "Own rows";
  if (policy.type === "rules") {
    const rules = policy.rules?.length ?? 0;
    return rules === 0 ? "No rule" : `${rules} ${rules === 1 ? "rule" : "rules"}`;
  }
  return "Everyone";
}

/** A table's page: a retired one by its ID, and a draft at its definition. */
const tableHref = (link: string, row: TableSummary) =>
  `${link}/tables/${row.name}${row.status === "retired" && row.id ? `?id=${row.id}` : row.status === "draft" ? "?view=definition" : ""}`;

/** The table's state beside its name: retired, or what a draft does to it, and derived. */
function TableMarks({ row }: { row: TableSummary }) {
  return (
    <>
      {/* The pill keeps its word whole: it is the name that gives way. */}
      {row.status === "retired" ? (
        <span className="shrink-0">
          <StatePill state="retired" />
        </span>
      ) : row.draft ? (
        <span className="shrink-0">
          <DraftMark draft={row.draft} />
        </span>
      ) : null}
      {isDerived(row) ? (
        <span className="shrink-0">
          <DerivedTag />
        </span>
      ) : null}
    </>
  );
}

export function Tables({ root, link }: { root: string; link: string }) {
  // A derived table is made by a model (kind `model`), so its folder holds a model and no table
  // (#854). A folder with only models shows no row here: the tree is drawn from the tables listed.
  const folders = useFolders(root, "table,model", true);
  return (
    <FolderCollection<TableSummary>
      title="Tables"
      folders={{
        folders,
        pathOf: (row) => row.name,
        noun: ["table", "tables"],
        link,
        newField: "name",
      }}
      search={{
        label: "Find a table",
        placeholder: "Find by name or description",
        noun: "tables",
        fields: ["name", "description"],
      }}
      chips={[
        {
          value: "derived",
          label: "Derived",
          keeps: isDerived,
          none: "No derived tables",
        },
        {
          // Rules, or each person's own rows: not every member sees every row.
          value: "rules",
          label: "With rules",
          keeps: (row) => row.policy.type !== "open",
          none: "No tables with rules",
        },
      ]}
      needs={{ base: root, permission: "resource:write", what: "this workspace's tables" }}
      description="The data this workspace keeps. A table defined in the repository changes when a bundle is deployed. Nothing is ever dropped by a deploy: what leaves a definition is retired and its data kept."
      path={`${root}/tables?drafts=true`}
      rowKey={(row) => `${row.name}:${row.status}:${row.id ?? ""}`}
      columns={[
        {
          header: "Table",
          cell: (row) => {
            // In its folder, a table shows its own name: the folder row above says the rest (#855).
            const own = row.name.split("/").at(-1) ?? row.name;
            return (
              <span className="flex min-w-0 flex-col">
                {/* A state too long to sit beside the name goes under it: neither is cut to nothing. */}
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <Link
                    to={tableHref(link, row)}
                    {...(own !== row.name ? { title: row.name } : {})}
                    className="min-w-0 font-mono text-code text-ink no-underline [overflow-wrap:anywhere]"
                  >
                    {own}
                  </Link>
                  <TableMarks row={row} />
                </span>
                {row.description ? (
                  <span className="text-meta text-ink-subtle">
                    <TermText>{row.description}</TermText>
                  </span>
                ) : null}
              </span>
            );
          },
        },
        // A phone keeps the name and the rows: the name needs the room more than this does.
        {
          header: "Who sees rows",
          priority: 3,
          cell: (row) => (
            <span
              className="inline-flex items-center gap-1.5 whitespace-nowrap text-ink-muted"
              title={policyText(row.policy)}
            >
              <Lock aria-hidden="true" size={14} className="shrink-0" />
              {policyShort(row.policy)}
            </span>
          ),
        },
        { header: "Columns", priority: 3, cell: (row) => row.columnCount, align: "end" },
        { header: "Rows", cell: (row) => count(row.rowCount), align: "end" },
      ]}
      inspect={{
        eyebrow: "Table",
        title: (row) => row.name,
        body: (row) => (
          <div className="flex flex-col gap-4">
            {row.status === "retired" || row.draft || isDerived(row) ? (
              <span className="flex flex-wrap items-center gap-2">
                <TableMarks row={row} />
              </span>
            ) : null}
            <p className="m-0 text-ink-muted">
              {row.description ? <TermText>{row.description}</TermText> : "No description."}
            </p>
            <KeyValues
              rows={[
                { label: "Who sees rows", value: policyText(row.policy) },
                { label: "Columns", value: String(row.columnCount), mono: true },
                { label: "Rows", value: count(row.rowCount), mono: true },
                { label: "Managed in", value: ownershipWord(row.managedIn) },
                ...(row.builtBy ? [{ label: "Built by", value: row.builtBy, mono: true }] : []),
              ]}
            />
          </div>
        ),
        footer: (row) => (
          <Button variant="primary" onClick={() => navigate(tableHref(link, row))}>
            Open table
          </Button>
        ),
      }}
      empty={{
        title: "No tables yet",
        text: "Write a <path>.table.yaml file in your repository's resources folder (or use defineTable in code) and deploy it, or create one here to try things out.",
      }}
      create={{
        action: "Create table",
        description:
          "A table made here is a draft until it is deployed, and then managed as files, which the console and the repository both edit. Every table also gets an ID and the times each row was created and changed.",
        fields: [
          {
            name: "name",
            label: "Name",
            placeholder: "notes",
            hint: "Lowercase letters, digits and dashes.",
          },
          {
            name: "description",
            label: "What it holds",
            required: false,
            placeholder: "Notes taken in meetings",
            hint: "In plain words. Shown under the table's name.",
            maxLength: 500,
          },
          { name: "column", label: "First column", placeholder: "title" },
          { name: "type", label: "It holds", options: TYPES },
          {
            name: "references",
            label: "Which table",
            required: false,
            when: (values) => values.type === "reference",
            choose: {
              path: `${root}/tables`,
              // Nothing refers to a derived table: its rows' IDs are not kept across a run
              // (decision 0013, section 5).
              option: (item: { name: string; status?: string } & MaybeDerived) =>
                item.status === "retired" || isDerived(item)
                  ? undefined
                  : { value: item.name, label: item.name },
            },
          },
          VALUES_FIELD,
          {
            name: "more",
            label: "More columns",
            render: ({ value, onChange }) => (
              <MoreColumnsField root={root} value={value} onChange={onChange} />
            ),
          },
          {
            name: "policy",
            label: "Who sees rows",
            options: [
              { value: "open", label: "Everyone who may use the table sees every row" },
              { value: "owner", label: "Each person sees only the rows they added" },
            ],
            hint: "Changed later, with more rules, under Definition. A table of each person's own rows gets an owner_id column that holds who added the row.",
          },
        ],
        submit: async ({
          name = "",
          description = "",
          column = "",
          type = "text",
          references,
          values,
          more,
          policy = "open",
        }) => {
          const made: Record<string, Record<string, unknown>> = {};
          const add = (columnName: string, kind: string, listed?: string, table?: string) => {
            if (!columnName.trim()) throw new Error("Name every column, or remove the empty one.");
            if (made[columnName] || ["id", "created_at", "updated_at"].includes(columnName))
              throw new Error(
                `There is already a column called "${columnName}". Choose another name.`,
              );
            if (kind === "reference" && !table)
              throw new Error(`Choose the table that "${columnName}" points to.`);
            made[columnName] = {
              ...newColumn(kind, listed),
              ...(kind === "reference" ? { references: table } : {}),
            };
          };
          add(column, type, values, references);
          for (const extra of draftsOf(more ?? ""))
            add(extra.name.trim(), extra.type, extra.values, extra.references);
          if (policy === "owner" && !made.owner_id) made.owner_id = { type: "uuid" };
          // A draft, as a new script or flow is: the table is made when it is deployed. One
          // already at this name, deployed or drafted, is said so, not replaced.
          await putDraft(
            root,
            name,
            {
              kind: "table",
              schemaVersion: 1,
              body: {
                ...(description.trim() ? { description: description.trim() } : {}),
                columns: made,
                ...(policy === "owner" ? { policy: { type: "owner", column: "owner_id" } } : {}),
              },
            },
            { create: true },
          );
          navigate(`${link}/tables/${name}?view=definition`);
        },
        done: (_result, sent) =>
          `The table ${sent.name} is saved as a draft. Deploy it to add rows.`,
      }}
    />
  );
}

interface TableColumn {
  /** Tells apart two retired columns that had one name. */
  id?: string;
  name: string;
  /** What the column holds, when its definition says. */
  description?: string;
  type: string;
  required: boolean;
  unique: boolean;
  default: unknown;
  references: string | null;
  /** For a reference: restrict, set_null or cascade. */
  onDelete?: string | null;
  values?: ColumnValue[];
  /** Values the column had and no longer offers. Rows may still hold them. */
  retiredValues?: string[];
  status: "active" | "retired";
  /** For a retired column: when it left the definition. */
  retiredAt?: string | null;
  held: number | null;
}

interface TableDetail extends MaybeDerived {
  id?: string;
  name: string;
  /** What the table is for, when its definition says. */
  description?: string;
  status: "active" | "retired";
  managedIn: "code" | "ui";
  policy: { type: string; column?: string; rules?: Rule[] };
  /** The column that stands for a row where another table refers to it. */
  display?: string | null;
  /** The indexes the definition lists, each a list of column names. */
  indexes?: string[][];
  rowCount: number;
  stored: { schema: string; table: string };
  columns: TableColumn[];
  /** When a statement last wrote its rows (#423). */
  changedAt?: string | null;
  /** For a derived table: how its model writes it, its tests and its runs (#408). */
  model?: DerivedModelFacts;
}

const SYSTEM_COLUMNS: RowColumn[] = [
  { name: "created_at", type: "timestamp", required: true, writable: false },
  { name: "updated_at", type: "timestamp", required: true, writable: false },
  { name: "id", type: "uuid", required: true, writable: false },
];

/** A column as a definition says it, in the shape the table screen shows: what a draft holds. */
function columnsOfBody(body: TableBody, live: TableColumn[] = []): TableColumn[] {
  type Said = string | { value: string; label?: string; color?: string };
  const wasOf = (name: string, column: Record<string, unknown>) => {
    const from = typeof column.renamedFrom === "string" ? column.renamedFrom : name;
    return live.findIndex(
      (one) => one.status === "active" && (one.name === from || one.name === name),
    );
  };
  // In the order the table shows them now, and what the draft adds after: a draft does not
  // shuffle the columns it leaves as they are.
  const place = (at: number) => (at < 0 ? Number.MAX_SAFE_INTEGER : at);
  const entries = Object.entries(body.columns).sort(
    ([a, one], [b, other]) => place(wasOf(a, one)) - place(wasOf(b, other)),
  );
  return entries.map(([name, column]) => {
    const was = live[wasOf(name, column)];
    const values = Array.isArray(column.values)
      ? (column.values as Said[]).map((one) =>
          typeof one === "string"
            ? { value: one }
            : {
                value: one.value,
                ...(one.label ? { label: one.label } : {}),
                ...(one.color ? { color: one.color } : {}),
              },
        )
      : undefined;
    return {
      ...(was?.id ? { id: was.id } : {}),
      name,
      ...(typeof column.description === "string" ? { description: column.description } : {}),
      type: String(column.type),
      required: column.required === true,
      unique: column.unique === true,
      default: column.default ?? null,
      references: typeof column.references === "string" ? column.references : null,
      onDelete: typeof column.onDelete === "string" ? column.onDelete : null,
      ...(values ? { values } : {}),
      ...(was?.retiredValues ? { retiredValues: was.retiredValues } : {}),
      status: "active" as const,
      held: null,
    };
  });
}

/** The table as its draft would make it: the draft's definition, with what is deployed of it. */
export function detailWithDraft(
  live: TableDetail | undefined,
  name: string,
  body: TableBody,
): TableDetail {
  return {
    ...(live?.id ? { id: live.id } : {}),
    name,
    ...(body.description ? { description: body.description } : {}),
    status: "active",
    managedIn: "ui",
    policy: (body.policy ?? { type: "open" }) as TableDetail["policy"],
    display: body.display ?? null,
    indexes: body.indexes ?? [],
    rowCount: live?.rowCount ?? 0,
    stored: live?.stored ?? { schema: "", table: "" },
    columns: [
      ...columnsOfBody(body, live?.columns),
      ...(live?.columns.filter((column) => column.status === "retired") ?? []),
    ],
  };
}

/** What the table is for, as the start of a sentence: "Notes taken in meetings. " */
const saidFor = (description: string | undefined) => {
  if (!description) return "";
  const said = description.trimEnd();
  return `${said.endsWith(".") ? said : `${said}.`} `;
};

export function TableView({ root, name, link }: { root: string; name: string; link: string }) {
  // Two retired tables can have had one name: the list opens the one it shows by its ID.
  const [which] = useUrlParam("id");
  const table = useLoad<TableDetail>(`${root}/tables/${name}${which ? `?id=${which}` : ""}`);
  // A change to the definition is a draft until it is deployed (#272).
  const drafted = useTableDraft<TableBody>(root, name);
  useEditedObject("This table", root, "table", name);
  // A new model is a draft of the workspace's resources: offered only with resource:write (#494).
  const may = useMay(root, "resource:write");
  const [asked, setView] = useUrlParam<"rows" | "definition" | "history" | "partitions" | "tests">(
    "view",
    "rows",
    { push: true },
  );
  // The definition waits for the draft the first time only: after that, a draft made or saved
  // is read while the editor stays up, with its undo history.
  const read = useRef(false);
  if (drafted.ready) read.current = true;
  const reload = () => {
    void table.reload();
    void drafted.reload();
  };
  const missing = table.error instanceof ApiError && table.error.status === 404;
  // A table only a draft makes: nothing is deployed of it yet.
  const onlyDraft =
    missing && drafted.row && !drafted.row.deleted && drafted.row.renamedFrom === undefined
      ? drafted.row
      : undefined;
  // A workbench has no page padding of its own, so these two carry it.
  if (table.error && !(missing && (drafted.row === undefined || onlyDraft))) {
    return (
      <div className="px-4 py-4 md:px-8">
        <ErrorState error={table.error} onRetry={reload} />
      </div>
    );
  }
  if ((!table.data && !onlyDraft) || (onlyDraft && !drafted.body)) {
    return (
      <div className="px-4 py-4 md:px-8">
        <Loading />
      </div>
    );
  }
  const live = onlyDraft ? undefined : table.data;
  const data = live ?? detailWithDraft(undefined, name, drafted.body as TableBody);
  const draft = drafted.row ?? null;
  const retired = data.status === "retired";
  // A derived table also has its history and its tests (#408); any other table opens its rows there.
  const derived = Boolean(data.builtBy) && !retired;
  // A partitioned one has its partitions too (#529); a table that is not has no grid.
  const partition = derived ? data.model?.partition : undefined;
  const view =
    (!derived && (asked === "history" || asked === "tests")) ||
    (asked === "partitions" && !partition)
      ? "rows"
      : asked;
  const active = data.columns.filter((column) => column.status === "active");
  // The definition shows what the draft would make it; the rows are what is deployed.
  const defined =
    live && !retired && draft && !draft.deleted && drafted.body
      ? detailWithDraft(live, name, drafted.body)
      : data;
  const showRows = !onlyDraft && view === "rows";
  const tab = (value: typeof view, label: string) => (
    <button
      type="button"
      aria-pressed={view === value}
      className={`h-8 rounded-control px-3 font-medium ${view === value ? "bg-action-soft text-action" : "text-ink-muted hover:text-ink"}`}
      onClick={() => setView(value)}
    >
      {label}
    </button>
  );
  const tabs = onlyDraft ? null : (
    // A phone wraps the tabs: a derived table that is partitioned has five.
    <div className="flex max-w-full shrink-0 flex-wrap gap-1">
      {tab("rows", "Rows")}
      {/* A derived table's columns come from its model's SELECT: there is nothing to define here. */}
      {tab("definition", derived ? "Schema" : "Definition")}
      {derived ? tab("history", "History") : null}
      {partition ? tab("partitions", "Partitions") : null}
      {derived ? tab("tests", "Tests") : null}
    </div>
  );

  return (
    <Page
      fill
      helpKey="table"
      title={data.name}
      state={data.builtBy ? <DerivedTag /> : undefined}
      action={
        !retired && !onlyDraft && (may("resource:write") || (derived && data.builtBy)) ? (
          <span className="flex flex-wrap items-center gap-2">
            {/* A model that reads only new rows backfills a range from here too (#530). */}
            {derived && data.builtBy ? (
              <BackfillButton root={root} link={link} path={data.builtBy} />
            ) : null}
            {may("resource:write") ? (
              <Button
                size="small"
                onClick={() =>
                  // In the pipeline that builds it, when a model does (#678).
                  openNewModel({
                    reads: data.name,
                    ...(data.builtBy ? { pipeline: folderOf(data.builtBy) } : {}),
                  })
                }
              >
                New model reading this
              </Button>
            ) : null}
          </span>
        ) : undefined
      }
      description={
        onlyDraft
          ? `${saidFor(data.description)}A draft, never deployed. ${policyText(defined.policy)}.`
          : // A derived table is kept where its model is: the facts below say In the console or In
            // the repository, as the model does, so the older "Managed as files" is not said (#494).
            `${saidFor(data.description)}${counted(data.rowCount, "row")}. ${policyText(data.policy)}.${derived ? "" : ` ${ownershipSentence(data.managedIn, retired)}`}`
      }
    >
      <AttachedPages {...workspaceOf(root)} kind="table" path={data.name} />
      {derived && data.builtBy ? (
        <DerivedFacts
          root={root}
          link={link}
          table={{
            name: data.name,
            builtBy: data.builtBy,
            managedIn: data.managedIn,
            changedAt: data.changedAt,
            model: data.model,
          }}
        />
      ) : null}
      {draft ? (
        <TableDraftNotice
          root={root}
          link={link}
          name={name}
          draft={draft}
          onChanged={reload}
          onDiscarded={() => {
            // A table that was only a draft is gone with it, and so is its place in the history.
            if (onlyDraft) navigate(`${link}/tables`, { replace: true });
            else reload();
          }}
          onReview={showRows ? () => setView("definition") : undefined}
        />
      ) : null}
      {retired ? (
        <Notice
          tone="attention"
          action={
            <span className="flex flex-wrap gap-2">
              {data.managedIn === "ui" && !draft && !data.builtBy ? (
                <BringBackButton root={root} table={data} onDone={reload} />
              ) : null}
              <PurgeButton
                root={root}
                table={data.name}
                {...(data.id ? { tableId: data.id } : {})}
                onDone={() => navigate(`${link}/tables`)}
              />
            </span>
          }
        >
          This table is retired. It left its definition, so nothing can read or write it, and its{" "}
          {counted(data.rowCount, "row")} {data.rowCount === 1 ? "is" : "are"} kept.{" "}
          {draft && !draft.deleted
            ? "A draft restores it: deploy it to use the table again."
            : data.managedIn === "ui"
              ? "Bring it back to use it again, with its columns, its rows and who sees them as they were. Bringing it back is a draft, deployed as any other change."
              : "Deploying a definition with this name brings it back."}
        </Notice>
      ) : showRows ? null : (
        // The definition is the table's draft: who else has it open shows beside the tabs.
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {tabs}
          <DraftPresence root={root} path={draft?.path ?? data.name} editing noun="table" />
        </div>
      )}
      {!retired && showRows ? (
        <RowsBrowser
          fill
          lead={tabs}
          key={active.map((column) => column.name).join(",")}
          label={`Rows of ${data.name}`}
          tableId={data.id}
          {...(data.managedIn === "ui"
            ? { indexesAt: `${link}/tables/${data.name}?view=definition&at=indexes` }
            : {})}
          // A history's table opens on its current versions, which a person can take off (decision 0020 §9).
          {...(data.model?.writeMode === "history" &&
          active.some((column) => column.name === "is_current")
            ? { scope: { label: "Current versions only", column: "is_current", value: true } }
            : {})}
          // A derived table's rows are its model's to write: they are read here, never changed.
          {...(data.builtBy
            ? { readOnlyNote: derivedNote(data.builtBy) }
            : {
                needs: {
                  base: root,
                  permission: "data:write",
                  what: "the rows of this table",
                  resource: { kind: "table", path: data.name },
                },
              })}
          rowsPath={`${root}/rows/${data.name}`}
          rowPath={data.builtBy ? null : (key) => `${root}/row/${key}/${data.name}`}
          keyColumn="id"
          filesPath={`${root}/files`}
          columns={[
            ...active.map((column) => ({
              name: column.name,
              description: column.description,
              type: column.type,
              required:
                column.required && (column.default === null || column.default === undefined),
              writable: true,
              ...(column.values ? { values: column.values } : {}),
              references: column.references,
            })),
            ...SYSTEM_COLUMNS,
          ]}
        />
      ) : retired ? null : derived &&
        data.builtBy &&
        (view === "history" || view === "tests" || view === "partitions") ? (
        // The one scroller of this tab, as the definition's is.
        <div className="min-h-0 flex-1 overflow-auto">
          {view === "partitions" && partition ? (
            <DerivedPartitions
              root={root}
              link={link}
              builtBy={data.builtBy}
              grain={partition}
              by={data.model?.incremental?.by}
            />
          ) : view === "history" ? (
            <DerivedHistory
              link={link}
              builtBy={data.builtBy}
              model={data.model}
              changedAt={data.changedAt}
            />
          ) : (
            <DerivedTests link={link} builtBy={data.builtBy} model={data.model} />
          )}
        </div>
      ) : (
        // The one scroller of this tab: the page itself does not scroll.
        <div className="min-h-0 flex-1 overflow-auto">
          {read.current ? (
            <Definition
              root={root}
              link={link}
              table={defined}
              draft={draft}
              undeployed={Boolean(onlyDraft)}
              reload={reload}
            />
          ) : (
            <Loading />
          )}
        </div>
      )}
    </Page>
  );
}

/**
 * The definition a retired table comes back with: its active columns as the catalog holds them,
 * and who sees its rows. What the definition said that the catalog does not (the columns' words)
 * is not kept, and retired columns stay retired.
 */
export function bodyOfRetired(table: TableDetail): TableBody {
  const columns: TableBody["columns"] = {};
  for (const column of table.columns.filter((one) => one.status === "active")) {
    columns[column.name] = {
      type: column.type,
      ...(column.required ? { required: true } : {}),
      ...(column.unique ? { unique: true } : {}),
      ...(column.default !== null && column.default !== undefined
        ? { default: column.default }
        : {}),
      ...(column.references ? { references: column.references } : {}),
      ...(column.references && column.onDelete && column.onDelete !== "restrict"
        ? { onDelete: column.onDelete }
        : {}),
      ...(column.values ? { values: column.values } : {}),
      ...(column.description ? { description: column.description } : {}),
    };
  }
  return {
    columns,
    ...(table.description ? { description: table.description } : {}),
    policy: table.policy as TableBody["policy"],
    ...(table.display ? { display: table.display } : {}),
    ...(table.indexes && table.indexes.length > 0 ? { indexes: table.indexes } : {}),
  } as TableBody;
}

/** Makes a retired table of the console active again: a draft of the definition it had, deployed as any other. */
function BringBackButton({
  root,
  table,
  onDone,
}: {
  root: string;
  table: TableDetail;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  // Bringing a table back drafts its definition again: `PUT drafts/*` asks resource:write.
  const need = useNeeds({ base: root, permission: "resource:write", what: "this table" });
  return (
    <Button
      size="small"
      loading={busy}
      {...(need.can ? {} : { disabled: true, tooltip: need.reason })}
      onClick={async () => {
        setBusy(true);
        try {
          await putOnDraftNow(root, table.name, {
            kind: "table",
            schemaVersion: 1,
            body: bodyOfRetired(table),
          });
          notify.success(
            `A draft restores ${table.name}, with its rows. Deploy it to use the table again.`,
          );
          onDone();
        } catch (error) {
          notify.error(error);
        } finally {
          setBusy(false);
        }
      }}
    >
      Restore
    </Button>
  );
}

function PurgeButton({
  root,
  table,
  column,
  columnId,
  tableId,
  onDone,
}: {
  root: string;
  table: string;
  column?: string;
  /** Which retired column, for two that had the name. */
  columnId?: string;
  tableId?: string;
  onDone: () => void;
}) {
  const what = column ? `the retired column "${column}"` : `the retired table "${table}"`;
  // `POST table-purges` asks table:write, which a person who may edit definitions need not hold.
  const need = useNeeds({ base: root, permission: "table:write", what: "retired data" });
  return (
    <RemoveButton
      label="Delete for good"
      disabled={need.can ? undefined : need.reason}
      confirm={`Delete ${what} and everything in it? This is the one action that destroys data, and it cannot be undone.`}
      typeToConfirm={column ?? table}
      run={() =>
        api.post(`${root}/table-purges`, {
          table,
          ...(column ? { column } : {}),
          ...(columnId ? { columnId } : {}),
          ...(tableId ? { tableId } : {}),
        })
      }
      onDone={onDone}
    />
  );
}

/** What a reference does when the row it points to is deleted. */
const ON_DELETE = [
  {
    value: "restrict",
    label: "Refuse the deletion",
    short: "A row that is pointed to cannot be deleted",
  },
  {
    value: "set_null",
    label: "Empty this column",
    short: "Emptied when the row it points to is deleted",
  },
  {
    value: "cascade",
    label: "Delete this row too",
    short: "Deleted when the row it points to is deleted",
  },
];

function OnDeleteDialog({
  column,
  open,
  onClose,
  onSave,
}: {
  column: TableColumn;
  open: boolean;
  onClose: () => void;
  onSave: (onDelete: string) => Promise<void>;
}) {
  const [rule, setRule] = useState(column.onDelete ?? "restrict");
  const [busy, setBusy] = useState(false);
  // Why the save was refused: said here, with the choice kept, until it is saved or canceled.
  const [error, setError] = useState<string>();
  return (
    <Dialog open={open} onClose={onClose} title={`When a row ${column.name} points to is deleted`}>
      <div className="flex flex-col gap-4">
        <SelectField
          name="onDelete"
          label={`What happens to the row that holds ${column.name}`}
          value={rule}
          options={ON_DELETE.map((one) => ({ value: one.value, label: one.label }))}
          onChange={setRule}
        />
        {rule === "cascade" ? (
          <Notice tone="attention">
            Deleting a row of {column.references} will delete every row here that points to it.
          </Notice>
        ) : null}
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              setError(undefined);
              try {
                await onSave(rule);
                onClose();
              } catch (caught) {
                setError(failureText(caught));
              } finally {
                setBusy(false);
              }
            }}
          >
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

const COLOR_NAMES = Object.keys(ENUM_COLORS);

interface EditedValue {
  /** Stays the same while the value is retyped, so the list does not lose its place. */
  key: number;
  value: string;
  label: string;
  color: string;
  /** The value as it was when the dialog opened: retyped, rows that hold it are rewritten. */
  was?: string;
}

/** The values of an enum column: what each is called, the color it is drawn on, and their order. */
function ValuesDialog({
  column,
  open,
  onClose,
  onSave,
}: {
  column: TableColumn;
  open: boolean;
  onClose: () => void;
  onSave: (values: (string | Record<string, string>)[]) => Promise<void>;
}) {
  const [rows, setRows] = useState<EditedValue[]>(() =>
    (column.values ?? []).map((one, key) => ({
      key,
      value: one.value,
      label: one.label ?? "",
      color: one.color ?? "",
      was: one.value,
    })),
  );
  const [busy, setBusy] = useState(false);
  // Why the save was refused: said here, with everything typed kept, until it is saved or canceled.
  const [error, setError] = useState<string>();
  const edit = (key: number, change: Partial<EditedValue>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...change } : row)));
  const move = (at: number, by: -1 | 1) =>
    setRows((current) => {
      const to = at + by;
      if (to < 0 || to >= current.length) return current;
      const next = [...current];
      [next[at], next[to]] = [next[to] as EditedValue, next[at] as EditedValue];
      return next;
    });
  const list = useFlip<HTMLUListElement>(rows.map((row) => row.key).join(" "));
  const typed = rows.map((row) => row.value.trim());
  const ownColor = (color: string) => color !== "" && !COLOR_NAMES.includes(color);
  const problem = typed.some((value) => value === "")
    ? "Every value needs to be typed."
    : new Set(typed).size !== typed.length
      ? "Two values are the same."
      : rows.some((row) => ownColor(row.color) && !/^#[0-9a-fA-F]{6}$/.test(row.color))
        ? "A color of your own is written as # and six digits, such as #7c3aed."
        : rows.length === 0
          ? "A column needs at least one value."
          : undefined;
  const gone = (column.values ?? [])
    .map((one) => one.value)
    .filter((value) => !rows.some((row) => row.was === value));
  return (
    <Dialog open={open} onClose={onClose} title={`Values of ${column.name}`}>
      <div className="flex flex-col gap-4">
        <ul
          ref={list}
          className="m-0 flex list-none flex-col gap-3 p-0"
          aria-label="Values, in order"
        >
          {rows.map((row, at) => (
            <li
              key={row.key}
              data-flip-key={row.key}
              className="flex flex-col gap-2 rounded-panel border border-line p-3"
            >
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-32 flex-1">
                  <TextField
                    name={`value-${row.key}`}
                    label="Value"
                    value={row.value}
                    onChange={(value) => edit(row.key, { value })}
                  />
                </div>
                <div className="min-w-32 flex-1">
                  <TextField
                    name={`label-${row.key}`}
                    label="Shown as"
                    required={false}
                    value={row.label}
                    onChange={(label) => edit(row.key, { label })}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-40">
                  <SelectField
                    name={`color-${row.key}`}
                    label="Color"
                    value={ownColor(row.color) ? "custom" : row.color}
                    options={[
                      { value: "", label: "None" },
                      ...COLOR_NAMES.map((name) => ({ value: name, label: name })),
                      { value: "custom", label: "One of your own" },
                    ]}
                    onChange={(color) =>
                      edit(row.key, { color: color === "custom" ? "#7c3aed" : color })
                    }
                  />
                </div>
                {ownColor(row.color) ? (
                  <div className="w-32">
                    <TextField
                      name={`hex-${row.key}`}
                      label="As #rrggbb"
                      value={row.color}
                      onChange={(color) => edit(row.key, { color })}
                    />
                  </div>
                ) : null}
                <span className="flex h-control items-center">
                  <ValueChip color={enumColor(row.color || undefined)}>
                    {row.label || row.value || "Value"}
                  </ValueChip>
                </span>
                <span className="ml-auto inline-flex gap-1">
                  <MoveButtons
                    label={row.value || "this value"}
                    at={at}
                    count={rows.length}
                    onMove={(by) => move(at, by)}
                  />
                  <Button
                    size="small"
                    variant="quiet"
                    onClick={() =>
                      setRows((current) => current.filter((one) => one.key !== row.key))
                    }
                  >
                    Remove
                  </Button>
                </span>
              </div>
              {row.was !== undefined && row.was !== row.value.trim() && row.value.trim() !== "" ? (
                <p className="m-0 text-body-sm text-ink-muted">
                  Rows that hold <Code>{row.was}</Code> will hold <Code>{row.value.trim()}</Code>.
                </p>
              ) : null}
            </li>
          ))}
        </ul>
        <div>
          <Button
            size="small"
            onClick={() =>
              setRows((current) => [
                ...current,
                {
                  key: Math.max(-1, ...current.map((one) => one.key)) + 1,
                  value: "",
                  label: "",
                  color: "",
                },
              ])
            }
          >
            Add a value
          </Button>
        </div>
        {gone.length > 0 ? (
          <Notice tone="plain">
            {gone.join(", ")} will no longer be offered. Rows that hold{" "}
            {gone.length === 1 ? "it" : "them"} keep {gone.length === 1 ? "it" : "them"}.
          </Notice>
        ) : null}
        {problem ? (
          <Notice tone="danger">{problem}</Notice>
        ) : error ? (
          <Notice tone="danger">{error}</Notice>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={problem !== undefined}
            onClick={async () => {
              setBusy(true);
              setError(undefined);
              try {
                await onSave(
                  rows.map((row) => {
                    const value = row.value.trim();
                    const full: Record<string, string> = {
                      value,
                      ...(row.label.trim() ? { label: row.label.trim() } : {}),
                      ...(row.color ? { color: row.color } : {}),
                      ...(row.was !== undefined && row.was !== value
                        ? { renamedFrom: row.was }
                        : {}),
                    };
                    return Object.keys(full).length === 1 ? value : full;
                  }),
                );
                onClose();
              } catch (caught) {
                setError(failureText(caught));
              } finally {
                setBusy(false);
              }
            }}
          >
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

interface TableBody {
  description?: string;
  columns: Record<string, Record<string, unknown>>;
  policy?: { type: string; column?: string; rules?: Rule[] };
  /** The column that stands for a row where another table refers to it. */
  display?: string;
  indexes?: string[][];
  [key: string]: unknown;
}

/**
 * Renames a column, or with no new name retires it, everywhere the definition names it: the
 * column that stands for a row, the indexes, and the rules for who sees rows. One piece for
 * both, so a rename never leaves a name behind that the server then refuses, and a retire
 * never leaves an index or a display on a column that is gone. A column a rule needs to say
 * whose a row is cannot be retired until that rule is changed, and the message says which.
 */
export function moveColumn(body: TableBody, from: string, to?: string) {
  const policy = body.policy;
  const rules = policy?.rules ?? [];
  if (to === undefined) {
    if (policy?.type === "owner" && policy.column === from) {
      throw new Error(
        `"${from}" says whose a row is, in this table's rule for who sees rows. Change that rule, then retire the column.`,
      );
    }
    const used = rules.findIndex((rule) => "column" in rule.when && rule.when.column === from);
    if (used >= 0) {
      throw new Error(
        `"${from}" is used by rule ${used + 1} of who sees rows. Change that rule, then retire the column.`,
      );
    }
  }
  const { [from]: definition, ...others } = body.columns;
  body.columns = others;
  if (to !== undefined && definition) {
    const { renamedFrom: _old, ...kept } = definition;
    body.columns[to] = { ...kept, renamedFrom: from };
  }
  if (body.display === from) {
    if (to !== undefined) body.display = to;
    else delete body.display;
  }
  if (body.indexes) {
    const moved = body.indexes
      .map((index) =>
        to !== undefined
          ? index.map((name) => (name === from ? to : name))
          : index.filter((name) => name !== from),
      )
      .filter((index) => index.length > 0);
    if (moved.length > 0) body.indexes = moved;
    else delete body.indexes;
  }
  if (to !== undefined) {
    if (policy?.column === from) policy.column = to;
    for (const rule of rules) {
      if ("column" in rule.when && rule.when.column === from) rule.when.column = to;
    }
  }
}

/** Stops a change that would put a column over one that has its name, and says so. */
function takenColumn(body: TableBody, name: string) {
  if (body.columns[name] || ["id", "created_at", "updated_at"].includes(name))
    throw new Error(
      `There is already a column called "${name}". Choose another name, or change that one.`,
    );
}

/**
 * The definition to save to go back to `state` from `now`. What was renamed since keeps its data
 * when it goes back, so each is given the name it has now as the one it was called: a column,
 * and a value of a choice.
 */
export function bodyToRestore(state: TableBody, now: TableBody | undefined): TableBody {
  const back = structuredClone(state);
  for (const [name, column] of Object.entries(now?.columns ?? {})) {
    const from = column.renamedFrom;
    if (typeof from === "string" && back.columns[from] && !back.columns[name]) {
      back.columns[from] = { ...back.columns[from], renamedFrom: name };
    }
    const wasValues = back.columns[name]?.values;
    if (!Array.isArray(column.values) || !Array.isArray(wasValues)) continue;
    type Entry = string | { value: string; renamedFrom?: string };
    const worded = (one: Entry) => (typeof one === "string" ? one : one.value);
    for (const entry of column.values as Entry[]) {
      if (typeof entry === "string" || typeof entry.renamedFrom !== "string") continue;
      const at = (wasValues as Entry[]).findIndex((one) => worded(one) === entry.renamedFrom);
      if (at < 0 || (wasValues as Entry[]).some((one) => worded(one) === entry.value)) continue;
      const old = wasValues[at] as Entry;
      wasValues[at] = {
        ...(typeof old === "string" ? { value: old } : old),
        renamedFrom: entry.value,
      };
    }
  }
  return back;
}

interface ColumnAction {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/**
 * A value as text with its keys in order, so that two that say the same compare equal whatever order
 * the store returned their keys in (a rule comes back with `when` before `allow`).
 */
function sameJson(value: unknown): string {
  return JSON.stringify(value, (_key, each) =>
    each && typeof each === "object" && !Array.isArray(each)
      ? Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : each,
  );
}

/**
 * A table's columns. From a tablet up each is a row of cells with its actions as buttons in the last
 * one. On a phone the Rules and "When not given" cells are hidden by priority, and a last column
 * would sit past the right edge, so the rules and the default stand under the name and the actions
 * are one menu there, both seen at first view and reached with no sideways scroll.
 */
export function ColumnsTable({
  rows,
  actionsOf,
}: {
  rows: TableColumn[];
  actionsOf: ((row: TableColumn) => ColumnAction[]) | undefined;
}) {
  const roomy = useWide(640);
  const rulesOf = (row: TableColumn) =>
    [row.required ? "Required" : "", row.unique ? "No two rows alike" : ""]
      .filter(Boolean)
      .join(", ");
  const defaultOf = (row: TableColumn) =>
    row.default === null || row.default === undefined ? (
      ""
    ) : (
      <Code>{showValue(row.type, row.default)}</Code>
    );
  return (
    <DataTable<TableColumn>
      variant="static"
      framed
      label="Columns"
      rows={rows}
      rowKey={(row) => row.name}
      empty={<p className="m-0 text-ink-muted">No columns.</p>}
      columns={[
        {
          header: "Column",
          width: "w-[18%]",
          cell: (row) => (
            <span className="flex flex-col gap-0.5">
              <Code>{row.name}</Code>
              {row.description ? (
                <span className="max-w-measure text-meta text-ink-muted">
                  <TermText>{row.description}</TermText>
                </span>
              ) : null}
              {roomy ? null : (
                <span data-column-stack className="flex flex-col gap-1 text-meta">
                  {rulesOf(row) ? <span>{rulesOf(row)}</span> : null}
                  {row.default === null || row.default === undefined ? null : (
                    <span>When not given: {defaultOf(row)}</span>
                  )}
                  {actionsOf ? (
                    <span>
                      <Menu
                        ariaLabel={`Actions for ${row.name}`}
                        triggerClassName={iconClassesOf("quiet", "regular")}
                        label={<Ellipsis aria-hidden="true" size={16} />}
                        items={actionsOf(row).filter((one) => !one.disabled)}
                      />
                    </span>
                  ) : null}
                </span>
              )}
            </span>
          ),
        },
        {
          header: "Holds",
          width: "w-[13%]",
          cell: (row) =>
            row.references ? (
              <span className="flex flex-col">
                <span>A row of {row.references}</span>
                <span className="text-meta text-ink-muted">
                  {ON_DELETE.find((one) => one.value === (row.onDelete ?? "restrict"))?.short}
                </span>
              </span>
            ) : row.values ? (
              <span className="flex flex-col gap-1">
                <span>{typeLabel(row.type)}</span>
                <span className="inline-flex flex-wrap gap-1">
                  {row.values.map((one) => (
                    <ValueChip key={one.value} color={enumColor(one.color)}>
                      {one.label ?? one.value}
                    </ValueChip>
                  ))}
                </span>
                {row.retiredValues && row.retiredValues.length > 0 ? (
                  <span className="text-meta text-ink-muted">
                    No longer offered, kept on the rows that hold them:{" "}
                    {row.retiredValues.join(", ")}
                  </span>
                ) : null}
              </span>
            ) : (
              typeLabel(row.type)
            ),
        },
        {
          header: "Rules",
          priority: 2,
          width: "w-[15%]",
          cell: rulesOf,
        },
        {
          header: "When not given",
          priority: 3,
          width: "w-[12%]",
          cell: defaultOf,
        },
        ...(actionsOf && roomy
          ? [
              {
                header: "",
                align: "end" as const,
                // Up to five buttons, in a line at 1440 (the table is table-layout: fixed, so widths are
                // all the say a column has); narrower, they wrap inside the column.
                width: "w-[42%]",
                cell: (row: TableColumn) => (
                  <span className="flex flex-wrap justify-end gap-1">
                    {actionsOf(row).map((one) => (
                      <Button
                        key={one.label}
                        size="small"
                        variant={one.danger ? "danger" : "quiet"}
                        {...(one.disabled ? { disabled: true } : {})}
                        onClick={one.onSelect}
                      >
                        {one.label}
                      </Button>
                    ))}
                  </span>
                ),
              },
            ]
          : []),
      ]}
    />
  );
}

function Definition({
  root,
  link,
  table,
  draft,
  undeployed,
  reload,
}: {
  root: string;
  link: string;
  /** The table as its draft would make it, when there is a draft; else as it is deployed. */
  table: TableDetail;
  /** The draft waiting to change it, if any. */
  draft: TableDraftRow | null;
  /** A table only a draft makes: it has no rows and is not stored yet. */
  undeployed: boolean;
  reload: () => void;
}) {
  // A definition is saved as a draft of the workspace's resource: `PUT drafts/*` asks resource:write.
  const mayDefine = useNeeds({
    base: root,
    permission: "resource:write",
    what: "this table's definition",
  });
  // A production workspace takes no drafts: its tables change by promotion (and a table in code
  // is not taken over there).
  const production = useLoad<{ type?: string }>(root).data?.type === "production";
  // Where its draft is: the path a draft that renames it gives it, else its name.
  const path = draft?.path ?? table.name;
  const editable =
    !table.builtBy &&
    table.managedIn === "ui" &&
    table.status === "active" &&
    mayDefine.can &&
    !production &&
    draft?.deleted !== true;
  const [takingOver, setTakingOver] = useState(false);
  // `/tenants/<id>`, the part of the workspace's address the tenant's people are listed under.
  const tenantBase = root.split("/workspaces/")[0];
  const [adding, setAdding] = useState(false);
  // The column whose values, or whose rule for a delete, are being changed.
  const [optionsOf, setOptionsOf] = useState<TableColumn>();
  // The column whose rules (required, no two alike, what it is given) or whose type is being changed.
  const [rulesOf, setRulesOf] = useState<TableColumn>();
  const [typeOf, setTypeOf] = useState<TableColumn>();
  const [indexing, setIndexing] = useState(false);
  // A link from a read that was stopped for taking too long lands here, on the indexes.
  const [at] = useUrlParam("at", "");
  const indexesHeading = useRef<HTMLHeadingElement>(null);
  // A derived table's header lists the first of what reads it, and links here for the rest.
  const readersHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (at === "indexes") indexesHeading.current?.scrollIntoView?.({ block: "start" });
    if (at === "readers") readersHeading.current?.scrollIntoView?.({ block: "start" });
  }, [at]);
  const indexes = table.indexes ?? [];
  const [failure, setFailure] = useState<string>();
  // What was chosen for "What stands for a row" shows at once, until the save has answered.
  const [chosenDisplay, setChosenDisplay] = useState<string>();
  // The rules editor is started afresh when the rules change from elsewhere (an undo, a deploy),
  // and not when its own save comes back: it would lose its "Saved" and its place.
  const rules = useRef<{ json: string; own: string | undefined; version: number }>({
    json: sameJson(table.policy),
    own: undefined,
    version: 0,
  });
  const policyNow = sameJson(table.policy);
  if (policyNow !== rules.current.json) {
    rules.current.json = policyNow;
    if (policyNow !== rules.current.own) rules.current.version += 1;
  }
  const active = table.columns.filter((column) => column.status === "active");
  const retired = table.columns.filter((column) => column.status === "retired");
  // The definition as last saved from here, and every change made to it, for ⌘Z.
  const stored = useRef<TableBody>(undefined);
  // The revision of the draft as this screen last saved it. Undo names it, so that one made after
  // someone else's save, or after the draft was deployed or discarded, is refused and does not
  // take their change back.
  const held = useRef<number>(undefined);
  /** What is deployed of the table: what a change starts from when there is no draft. */
  const deployedBody = async () =>
    (await api.get<{ body: TableBody }>(`${root}/resources/${table.name}`)).body;
  const restoring = useRef<(state: TableBody) => void>(() => {});
  const history = useHistory<TableBody | undefined>(
    () => stored.current,
    (state) => state && restoring.current(state),
  );
  restoring.current = async (state) => {
    setFailure(undefined);
    const now = stored.current;
    const back = bodyToRestore(state, now);
    try {
      const at = await readDraft<TableBody>(root, path);
      const deployed = undeployed ? undefined : await deployedBody();
      // Undone back to what is deployed: the draft that held only that change is thrown away, so
      // no draft is left waiting that changes nothing. One that renames or takes over is kept.
      const onlyThat =
        at !== undefined &&
        at.revision === held.current &&
        (at as { change?: string }).change === "update" &&
        deployed !== undefined &&
        sameJson(deployed) === sameJson(back);
      if (onlyThat) {
        await api.delete(`${root}/drafts/${path}`);
        held.current = undefined;
      } else {
        const saved = await putDraft(
          root,
          path,
          { kind: "table", schemaVersion: 1, body: back },
          held.current !== undefined
            ? { revision: held.current }
            : at
              ? { revision: at.revision }
              : { first: true },
        );
        held.current = saved.revision;
      }
      stored.current = back;
    } catch (error) {
      // What is saved is not what the history thinks it is: it cannot be trusted any more.
      history.clear();
      // Another window's change is on the page already (it is read again below): it is not to be reloaded.
      setFailure(
        error instanceof ApiError && error.code === "draft_changed"
          ? `Someone else changed ${table.name} after you opened it. This page shows what is saved now, so undo and redo start again from there.`
          : `${failureText(error)} Undo and redo start again from what is saved now.`,
      );
    }
    reload();
  };
  useShortcut("undo", history.undo, { enabled: editable });
  useShortcut("redo", history.redo, { enabled: editable });
  // The draft as it is on the server and the revision to save on top of, kept read so that the
  // assistant's proposal can be checked against it at once (the applier's `read` cannot wait).
  const known = useRef<{ body: TableBody; base: DraftBase } | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again when the draft or the table changes
  useEffect(() => {
    if (!editable) return;
    let live = true;
    known.current = undefined;
    draftBase<TableBody>(root, path, deployedBody).then(
      (found) => {
        if (live) known.current = found;
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [root, path, editable, draft?.revision, table]);
  // The assistant's proposals for this table's draft land here while it is open (decision 0010, 3):
  // saved as the draft on the revision they were checked against, and one step to undo.
  const { applying } = useProposalApplier({
    kind: "table",
    path,
    read: () => (known.current?.body ?? {}) as unknown as Record<string, unknown>,
    write: async (merged) => {
      const found = known.current;
      if (!found) throw new Error("The table's draft could not be read. Try again.");
      setFailure(undefined);
      try {
        const saved = await putDraft(
          root,
          path,
          { kind: "table", schemaVersion: 1, body: merged },
          found.base,
        );
        held.current = saved?.revision;
        stored.current = found.body;
        history.record(APPLIED_LABEL);
        stored.current = merged as unknown as TableBody;
        reload();
      } catch (error) {
        setFailure(failureText(error));
        throw error;
      }
    },
    readOnly: !editable,
  });
  const describeTable = async () => {
    const next = await ask.prompt({
      title: `What ${table.name} is for`,
      label: "Description",
      hint: "In plain words, 500 characters at most. Shown under the table's name. Leave it empty to say nothing.",
      initial: table.description ?? "",
      action: "Save",
      required: false,
      multiline: true,
      maxLength: 500,
    });
    if (next === null) return;
    const said = next.trim();
    if (said === (table.description ?? "")) return;
    await change(
      (body) => {
        if (said === "") delete body.description;
        else body.description = said;
      },
      { label: `the description of ${table.name}` },
    ).catch(() => undefined);
  };

  /**
   * Loads the definition (its draft, or what is deployed), changes it, and saves it as the draft.
   * Nothing changes in the table until the draft is deployed; the deploy works out what to do.
   */
  const change = async (
    edit: (body: TableBody) => void,
    {
      report = true,
      label = "the change",
    }: {
      /** Off where a dialog says what went wrong itself, so it is not said twice. */
      report?: boolean;
      /** What undoing it is called: "the rename of status". */
      label?: string;
    } = {},
  ) => {
    setFailure(undefined);
    try {
      // The draft as it is now, or what is deployed when there is none: a change made after
      // someone else's is refused, and never takes theirs back.
      const { body: read, base } = await draftBase<TableBody>(root, path, deployedBody);
      const body = structuredClone(read);
      const before = structuredClone(read);
      edit(body);
      const saved = await putDraft(root, path, { kind: "table", schemaVersion: 1, body }, base);
      held.current = saved?.revision;
      // What it was before is what undoing takes back to; what it is now, what redoing does.
      stored.current = before;
      history.record(label);
      stored.current = body;
      reload();
    } catch (error) {
      if (report) {
        const caught = error as ApiError;
        const first = caught.fields?.[0];
        setFailure(withCode(first ? `${caught.message} ${first.message}` : caught.message, caught));
      }
      throw error;
    }
  };
  const quietly = (run: Promise<unknown>) => run.catch(() => undefined);

  /** Takes a table defined in code over: saves its definition as files, which the console edits. */
  const takeOver = async () => {
    setTakingOver(true);
    setFailure(undefined);
    try {
      // A draft over the table from code, as a script is taken over: deployed, the console
      // manages it from then on. Until then it is changed here as that draft.
      const body = await deployedBody();
      await putOnDraftNow(root, table.name, { kind: "table", schemaVersion: 1, body });
      stored.current = body;
      notify.success(
        `A draft takes ${table.name} over. Deploy it, and the console manages the table from then on.`,
      );
      reload();
    } catch (error) {
      const caught = error as ApiError;
      setFailure(withCode(caught.message, caught));
    } finally {
      setTakingOver(false);
    }
  };

  /** What can be done to a column, as buttons where there is room and as one menu on a phone. */
  const columnActions = (row: TableColumn): ColumnAction[] => [
    ...(row.values || row.references
      ? [
          {
            label: row.values ? "Values" : "On delete",
            onSelect: () => setOptionsOf(row),
          },
        ]
      : []),
    ...(hasNoDefault(row.type) && row.type === "file"
      ? []
      : [{ label: "Rules", onSelect: () => setRulesOf(row) }]),
    ...(row.references || typesFrom(row.type).length > 1
      ? [
          {
            label: row.references ? "Change table" : "Change type",
            onSelect: () => setTypeOf(row),
          },
        ]
      : []),
    {
      label: "Describe",
      onSelect: async () => {
        const next = await ask.prompt({
          title: `What ${row.name} holds`,
          label: "Description",
          hint: "In plain words, 500 characters at most. Shown on the column's heading. Leave it empty to say nothing.",
          initial: row.description ?? "",
          action: "Save",
          required: false,
          multiline: true,
          maxLength: 500,
        });
        if (next === null) return;
        const said = next.trim();
        if (said === (row.description ?? "")) return;
        void quietly(
          change(
            (body) => {
              const column = body.columns[row.name];
              if (!column) return;
              if (said === "") delete column.description;
              else column.description = said;
            },
            { label: `the description of ${row.name}` },
          ),
        );
      },
    },
    {
      label: "Rename",
      onSelect: async () => {
        await ask.prompt({
          title: `Rename ${row.name}`,
          label: "New name",
          initial: row.name,
          action: "Rename",
          // Said on the field, with the name kept: no request is made for a name that is taken.
          submit: async (typed) => {
            const next = typed.trim();
            if (!next || next === row.name) return undefined;
            try {
              await change(
                (body) => {
                  takenColumn(body, next);
                  moveColumn(body, row.name, next);
                },
                { label: `renaming ${row.name} to ${next}`, report: false },
              );
              return undefined;
            } catch (error) {
              return failureText(error);
            }
          },
        });
      },
    },
    {
      label: "Retire",
      danger: true,
      disabled: active.length === 1,
      onSelect: async () => {
        const sure = await ask.confirm({
          title: `Retire ${row.name}?`,
          text: "It is hidden and its data kept. You can bring it back.",
          action: "Retire",
          danger: true,
        });
        if (!sure) return;
        void quietly(
          change((body) => moveColumn(body, row.name), { label: `retiring ${row.name}` }),
        );
      },
    },
  ];

  return (
    <div className="relative flex flex-col gap-5">
      <ApplyingNotice applying={applying} />
      {table.builtBy ? (
        // Its columns come from its model's SELECT (decision 0013): the model is what changes.
        <Notice tone="plain">
          <DerivedNote builtBy={table.builtBy} link={link} />
        </Notice>
      ) : table.status === "active" && table.managedIn !== "ui" ? (
        // The thin bar (#679): the consequences are said in the confirm, not here.
        <TakeOverBar
          noun="table"
          name={table.name}
          how="code"
          busy={takingOver}
          onTakeOver={production || !mayDefine.can ? undefined : takeOver}
          more={
            <>
              Scripts typed against its <Code>{"defineTable"}</Code> export should use{" "}
              <Code>{`ctx.table("${table.name}")`}</Code>, which is typed from the generated types.
            </>
          }
        />
      ) : null}
      {production && table.managedIn === "ui" ? (
        <Notice tone="plain">
          Tables are changed in a dev workspace and reach this one by promotion, as scripts and
          flows do.
        </Notice>
      ) : null}
      {!table.builtBy && (table.managedIn === "ui" || table.status === "active")
        ? mayDefine.line
        : null}
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      {editable ? (
        <section className="flex flex-wrap items-center gap-2" aria-label="About this table">
          <ResourceIdentity
            root={root}
            link={link}
            // Its draft's path: a second rename moves the draft that renames it.
            row={{ path, kind: "table", ownership: "ui" }}
            label="Rename table"
            onDone={(next) => {
              // A table only a draft makes is at its new name at once; one deployed keeps its
              // name, and its draft says what it will be called, until the draft is deployed.
              if (undeployed && next !== table.name)
                navigate(`${link}/tables/${next}?view=definition`, { replace: true });
              else reload();
            }}
          />
          <Button size="small" onClick={() => void describeTable()}>
            {table.description ? "Describe the table again" : "Describe the table"}
          </Button>
          <span className="ml-auto">
            <UndoRedo history={history} />
          </span>
        </section>
      ) : null}
      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <h2 className="m-0 text-title font-semibold">Columns</h2>
          {editable ? <Button onClick={() => setAdding(true)}>Add column</Button> : null}
        </div>
        <ColumnsTable rows={active} actionsOf={editable ? columnActions : undefined} />
        <p className="m-0 text-body-sm text-ink-muted">
          Every table also has <Code>{"id"}</Code>, <Code>{"created_at"}</Code> and{" "}
          <Code>{"updated_at"}</Code>, which Volvel fills in.
        </p>
      </section>

      {table.builtBy ? (
        <section className="flex flex-col gap-2" aria-labelledby="readers-heading">
          <h2
            id="readers-heading"
            ref={readersHeading}
            tabIndex={-1}
            className="m-0 text-title font-semibold"
          >
            What reads it
          </h2>
          <ReferenceList root={root} link={link} kind="table" name={table.name} />
        </section>
      ) : null}

      {retired.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="m-0 text-title font-semibold">Retired columns</h2>
          <p className="m-0 max-w-measure text-ink-muted">
            {table.builtBy
              ? "These left the model's SELECT. They are hidden from rows, and what they held is kept until someone deletes it here."
              : "These left the definition. They are hidden from rows, and what they held is kept until someone deletes it here."}
          </p>
          <DataTable<TableColumn>
            variant="static"
            framed
            label="Retired columns"
            rows={retired}
            rowKey={(row) => row.id ?? row.name}
            empty={null}
            columns={[
              { header: "Column", cell: (row) => <Code>{row.name}</Code> },
              { header: "Held", priority: 2, cell: (row) => typeLabel(row.type) },
              {
                header: "Left",
                cell: (row) =>
                  row.retiredAt ? (
                    <Time value={row.retiredAt} mode="ago" />
                  ) : (
                    <span className="text-ink-subtle">Not recorded</span>
                  ),
              },
              {
                header: "Still holds",
                priority: 2,
                cell: (row) => `${count(row.held ?? 0)} ${row.held === 1 ? "value" : "values"}`,
              },
              {
                header: "",
                align: "end",
                cell: (row) => (
                  <span className="inline-flex gap-1">
                    {editable ? (
                      <Button
                        size="small"
                        variant="quiet"
                        onClick={() =>
                          void quietly(
                            change(
                              (body) => {
                                takenColumn(body, row.name);
                                body.columns[row.name] = {
                                  type: row.type,
                                  ...(row.references ? { references: row.references } : {}),
                                  // An enum comes back with every value its rows may hold.
                                  ...(row.values
                                    ? { values: [...row.values, ...(row.retiredValues ?? [])] }
                                    : {}),
                                };
                              },
                              { label: `restoring ${row.name}` },
                            ),
                          )
                        }
                      >
                        Restore
                      </Button>
                    ) : null}
                    <PurgeButton
                      root={root}
                      table={table.name}
                      column={row.name}
                      {...(row.id ? { columnId: row.id } : {})}
                      onDone={reload}
                    />
                  </span>
                ),
              },
            ]}
          />
        </section>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-title font-semibold">What stands for a row</h2>
        <p className="m-0 max-w-measure text-ink-muted">
          Where another table points to a row of this one, this column is shown in place of the
          row's ID.
        </p>
        {editable ? (
          <div className="max-w-xs">
            <SelectField
              name="display"
              label="The column that stands for a row"
              labelHidden
              value={chosenDisplay ?? table.display ?? ""}
              options={[
                { value: "", label: "None: the row's ID" },
                ...active
                  .filter((column) => !["json", "file", "enum_list"].includes(column.type))
                  .map((column) => ({ value: column.name, label: column.name })),
              ]}
              onChange={(display) => {
                setChosenDisplay(display);
                void quietly(
                  change(
                    (body) => {
                      if (display) body.display = display;
                      else delete body.display;
                    },
                    { label: "the change to what stands for a row" },
                  ),
                ).finally(() => setChosenDisplay(undefined));
              }}
            />
          </div>
        ) : (
          <p className="m-0">{table.display ? <Code>{table.display}</Code> : "The row's ID."}</p>
        )}
      </section>

      <section className="flex flex-col gap-2" aria-labelledby="indexes-heading">
        <h2
          id="indexes-heading"
          ref={indexesHeading}
          tabIndex={-1}
          className="m-0 text-title font-semibold"
        >
          Indexes
        </h2>
        <p className="m-0 max-w-measure text-ink-muted">
          An index on the columns rows are filtered or sorted by keeps a read of a large table from
          being stopped for taking too long. It makes writes a little slower.
        </p>
        {indexes.length === 0 ? (
          <p className="m-0 text-ink-muted">No indexes. Only the ID is indexed.</p>
        ) : (
          <DataTable<{ columns: string[] }>
            variant="static"
            framed
            label="Indexes"
            rows={indexes.map((columns) => ({ columns }))}
            rowKey={(row) => row.columns.join(",")}
            empty={null}
            columns={[
              {
                header: "Columns, in order",
                cell: (row) => <Code>{row.columns.join(", ")}</Code>,
              },
              ...(editable
                ? [
                    {
                      header: "",
                      align: "end" as const,
                      cell: (row: { columns: string[] }) => (
                        <Button
                          size="small"
                          variant="quiet"
                          aria-label={`Remove the index on ${row.columns.join(", ")}`}
                          onClick={() =>
                            void quietly(
                              change(
                                (body) => {
                                  const left = (body.indexes ?? []).filter(
                                    (one) => one.join(",") !== row.columns.join(","),
                                  );
                                  if (left.length > 0) body.indexes = left;
                                  else delete body.indexes;
                                },
                                { label: `removing the index on ${row.columns.join(", ")}` },
                              ),
                            )
                          }
                        >
                          Remove
                        </Button>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
        {editable ? (
          <div>
            <Button
              size="small"
              disabled={indexes.length >= MAX_INDEXES}
              onClick={() => setIndexing(true)}
            >
              Add an index
            </Button>
            {indexes.length >= MAX_INDEXES ? (
              <span className="ml-2 text-body-sm text-ink-muted">
                A table has at most {MAX_INDEXES} indexes. Remove one to add another.
              </span>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="m-0 text-title font-semibold">Who sees rows</h2>
        {editable ? (
          <RowRulesEditor
            key={`${table.name}:${rules.current.version}`}
            policy={table.policy as Policy}
            columns={active}
            root={root}
            onSave={(policy) => {
              rules.current.own = sameJson(policy);
              return change(
                (body) => {
                  body.policy = policy;
                },
                { label: "the change to who sees rows" },
              );
            }}
          />
        ) : (
          // Read only, as the same cards and sentences (POLISH-002): a derived table's rules only
          // let people read, and may be none.
          <RowRulesEditor
            key={`${table.name}:${JSON.stringify(table.policy)}`}
            policy={table.policy as Policy}
            columns={active}
            root={root}
            readsOnly={Boolean(table.builtBy)}
            readOnly
          />
        )}
        {table.policy.type !== "open" && tenantBase ? (
          <SeeItAs
            root={root}
            table={table.name}
            usersPath={`${tenantBase}/end-users`}
            columns={table.columns}
            groupsPaths={{
              endUsers: `${tenantBase}/end-user-groups`,
              members: `${tenantBase}/groups`,
            }}
          />
        ) : null}
      </section>

      {undeployed ? null : (
        <section className="flex flex-col gap-2">
          <h2 className="m-0 text-title font-semibold">Where it is stored</h2>
          <p className="m-0 max-w-measure text-ink-muted">
            In Postgres, as <Code wrap>{`${table.stored.schema}.${table.stored.table}`}</Code>. It
            is your data: you can read it there directly at any time.
          </p>
        </section>
      )}

      {/* A table that is only a draft is thrown away with its draft, from the notice above. */}
      {editable && !undeployed && (!draft || draft.path === table.name) ? (
        <section className="flex flex-col items-start gap-2">
          <h2 className="m-0 text-title font-semibold">Retire this table</h2>
          <p className="m-0 max-w-measure text-ink-muted">
            Retiring is a draft, as any change here is. Once it is deployed the table is hidden and
            its rows kept. Deleting them for good is a separate step.
          </p>
          <RemoveDraftButton
            root={root}
            kind="table"
            path={path}
            noun="table"
            verb="Retire"
            state="deployed"
            then="Deployed, the table is retired: its rows are kept, and nothing can read or write them until it is restored."
            onDone={reload}
          />
        </section>
      ) : null}

      <Closing subject={optionsOf?.values || optionsOf?.references ? optionsOf : undefined}>
        {(optionsOf, shown) =>
          optionsOf.values ? (
            <ValuesDialog
              open={shown}
              column={optionsOf}
              onClose={() => setOptionsOf(undefined)}
              onSave={(values) =>
                change(
                  (body) => {
                    const column = body.columns[optionsOf.name];
                    if (column) column.values = values;
                  },
                  { report: false, label: `the values of ${optionsOf.name}` },
                )
              }
            />
          ) : (
            <OnDeleteDialog
              open={shown}
              column={optionsOf}
              onClose={() => setOptionsOf(undefined)}
              onSave={(onDelete) =>
                change(
                  (body) => {
                    const column = body.columns[optionsOf.name];
                    if (!column) return;
                    if (onDelete === "restrict") delete column.onDelete;
                    else column.onDelete = onDelete;
                  },
                  { report: false, label: `what happens on delete for ${optionsOf.name}` },
                )
              }
            />
          )
        }
      </Closing>
      <IndexDialog
        key={indexes.length}
        open={indexing}
        columns={[...active.map((column) => column.name), "created_at", "updated_at", "id"]}
        existing={indexes}
        onClose={() => setIndexing(false)}
        onSave={(columns) =>
          change(
            (body) => {
              body.indexes = [...(body.indexes ?? []), columns];
            },
            { report: false, label: `the index on ${columns.join(", ")}` },
          )
        }
      />
      <Closing subject={rulesOf}>
        {(column, shown) => (
          <ColumnRulesDialog
            key={column.name}
            open={shown}
            column={column}
            onClose={() => setRulesOf(undefined)}
            onSave={(edit) =>
              change(
                (body) => {
                  const definition = body.columns[column.name];
                  if (definition) edit(definition);
                },
                { report: false, label: `the rules of ${column.name}` },
              )
            }
          />
        )}
      </Closing>
      <Closing subject={typeOf}>
        {(column, shown) => (
          <ChangeTypeDialog
            key={column.name}
            root={root}
            open={shown}
            column={column}
            onClose={() => setTypeOf(undefined)}
            onSave={(edit) =>
              change(
                (body) => {
                  const definition = body.columns[column.name];
                  if (definition) edit(definition);
                },
                {
                  report: false,
                  label: column.references
                    ? `the table ${column.name} points to`
                    : `the type of ${column.name}`,
                },
              )
            }
          />
        )}
      </Closing>
      <CreateDialog
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={() => setAdding(false)}
        config={{
          action: "Add column",
          description:
            "A required column on a table that already has rows needs a value to give those rows.",
          fields: [
            { name: "name", label: "Name", placeholder: "status" },
            { name: "type", label: "It holds", options: TYPES },
            {
              name: "references",
              label: "Which table",
              required: false,
              when: (values) => values.type === "reference",
              choose: {
                path: `${root}/tables`,
                option: (item: { name: string }) => ({ value: item.name, label: item.name }),
              },
            },
            {
              name: "onDelete",
              label: "When the row it points to is deleted",
              required: false,
              when: (values) => values.type === "reference",
              options: ON_DELETE.map((one) => ({ value: one.value, label: one.label })),
            },
            VALUES_FIELD,
            {
              name: "required",
              label: "Must every row have one?",
              options: [
                { value: "no", label: "No" },
                { value: "yes", label: "Yes" },
              ],
            },
            {
              name: "unique",
              label: "Must every row's value be different?",
              options: [
                { value: "no", label: "No" },
                { value: "yes", label: "Yes: no two rows alike" },
              ],
              when: (values) => !["json", "file", "enum_list"].includes(values.type ?? "text"),
            },
            {
              name: "fallback",
              label: "Value when none is given",
              required: false,
              when: (values) => !hasNoDefault(values.type ?? "text"),
              render: ({ value, values, error, onChange }) => (
                <DefaultField
                  // A new control when the type changes: a yes/no and a date hold different text.
                  key={values.type ?? "text"}
                  type={values.type ?? "text"}
                  values={listOf(values.values ?? "")}
                  value={value}
                  error={error}
                  onChange={onChange}
                />
              ),
            },
          ],
          done: (_result, sent) => `The column ${sent.name} is added in a draft.`,
          submit: ({
            name = "",
            type = "text",
            references,
            onDelete,
            values,
            required,
            unique,
            fallback,
          }) =>
            change(
              (body) => {
                takenColumn(body, name);
                body.columns[name] = {
                  type,
                  ...(type === "reference" && references ? { references } : {}),
                  ...(type === "reference" && onDelete && onDelete !== "restrict"
                    ? { onDelete }
                    : {}),
                  ...(type === "enum" || type === "enum_list"
                    ? { values: listOf(values ?? "") }
                    : {}),
                  ...(required === "yes" ? { required: true } : {}),
                  ...(unique === "yes" ? { unique: true } : {}),
                  ...(fallback && !hasNoDefault(type)
                    ? { default: parseValue(type, fallback) }
                    : {}),
                };
              },
              { label: `adding ${name}` },
            ),
        }}
      />
    </div>
  );
}

// ----- External data sources -----

/**
 * Why a source only workers reach is not being checked now (decision 0024 §7), or undefined while
 * a worker of its pool is online: not checked is not failing.
 */
function notCheckedWords(row: SourceBinding): ReactNode | undefined {
  if (!byWorkers(row) || !row.workers || row.workers.online) return undefined;
  const pool = poolPhrase(row.readBy?.pool);
  return row.workers.lastSeenAt ? (
    <>
      No worker of {pool} online since <Time value={row.workers.lastSeenAt} />.
    </>
  ) : (
    `No worker of ${pool} has ever connected.`
  );
}

/** Tests a data source from the server. The same word and the same busy state as a connection's Test. */
function TestSource({
  root,
  row,
  onDone,
  need,
}: {
  root: string;
  row: SourceBinding;
  onDone: () => void;
  need: { can: boolean; reason?: string | undefined };
}) {
  const [testing, setTesting] = useState(false);
  // A source only workers reach is tested by a worker of its pool: past a second, it says so, in
  // the waiting piece's words (#600).
  const workers = byWorkers(row);
  const asking = useAsking(testing && workers);
  const pool = row.readBy?.pool ?? null;
  return (
    <Button
      size="small"
      loading={testing}
      disabled={!need.can}
      {...(need.reason ? { tooltip: need.reason } : {})}
      onClick={async () => {
        setTesting(true);
        try {
          const result = await api.post<{ ok: boolean; problem: string | null }>(
            `${root}/data-source-checks/${row.path}`,
            {},
          );
          if (result.ok) notify.success(`${row.path}: reached.`);
          else
            notify.error(
              new Error(
                // The source's own words, and that it was a worker of its pool that tried (#600).
                workers
                  ? `A worker of ${poolPhrase(pool)} tried to reach ${row.path}: ${result.problem ?? "not reached"}`
                  : `${row.path}: ${result.problem ?? "not reached"}`,
              ),
            );
          onDone();
        } catch (caught) {
          notify.error(caught);
          // No worker answered: the page says so too, with whether one is online now.
          if (isNoWorker(caught)) onDone();
        } finally {
          setTesting(false);
        }
      }}
    >
      {asking ? askingWords(pool) : testing ? "Testing…" : "Test"}
    </Button>
  );
}

export function Sources({ root, link }: { root: string; link: string }) {
  const sourceUses = useReferences(root, "data_source");
  // Each source's open findings (#597): a mark on its row, its page says the rest.
  const schemas = useLoad<{ items: { path: string; findings: number }[] }>(
    `${root}/data-source-schemas`,
  );
  const findingsOf = new Map((schemas.data?.items ?? []).map((one) => [one.path, one.findings]));
  /** The kind of database of each source the Connect dialog offers, as its list said. */
  const declared = useRef(new Map<string, SourceConnectorName>());
  // Declaring a source is a resource of the workspace, which `PUT resources/*` guards.
  const declare = useNeeds({
    base: root,
    permission: "resource:write",
    what: "this workspace's data sources",
  });
  const folders = useFolders(root, "data_source", true);
  /** What the list says of the changes in a source that break an extract (#597). */
  const findings = (row: SourceBinding) =>
    (findingsOf.get(row.path) ?? 0) > 0 ? (
      <Link
        to={`${link}/sources/${row.path}`}
        className="text-body-sm text-danger underline"
        data-source-findings={findingsOf.get(row.path)}
      >
        {findingsOf.get(row.path) === 1
          ? "A change breaks an extract"
          : `${count(findingsOf.get(row.path) ?? 0)} changes break extracts`}
      </Link>
    ) : null;
  return (
    <FolderCollection<SourceBinding>
      title="Data sources"
      folders={{
        folders,
        pathOf: (row) => row.path,
        noun: ["data source", "data sources"],
        link,
        ...(declare.can
          ? {
              newHere: {
                label: "Declare source here",
                start: (folder) =>
                  navigate(`${link}/resources/new/data_source?in=${encodeURIComponent(folder)}`),
              },
            }
          : {}),
      }}
      search={{
        label: "Find a data source",
        placeholder: "Find by path or description",
        noun: "data sources",
        fields: ["path", "description"],
      }}
      needs={{ base: root, permission: "data_source:write", what: "this workspace's data sources" }}
      setupField="path"
      description="Databases outside Volvel that this workspace reads, and writes when they are PostgreSQL. The address and password are set here, never in the repository, so dev and production can point at different databases."
      path={`${root}/data-source-bindings`}
      rowKey={(row) => row.path}
      action={
        <Button
          disabled={!declare.can}
          {...(declare.reason ? { tooltip: declare.reason } : {})}
          onClick={() => navigate(`${link}/resources/new/data_source`)}
        >
          Declare source
        </Button>
      }
      columns={[
        {
          header: "Source",
          cell: (row) => (
            <span className="inline-flex flex-wrap items-center gap-2">
              {row.bound ? (
                <Link to={`${link}/sources/${row.path}`} className="font-medium text-action">
                  <OwnName path={row.path} />
                </Link>
              ) : (
                <Code>
                  <OwnName path={row.path} />
                </Code>
              )}
              {row.arrives ? <Tag tone="neutral">Arrives with the next promotion</Tag> : null}
              <Tag tone="neutral">{sourceConnector(formConnector(row)).title}</Tag>
              {/* A change in it breaks an extract (#597): the page says which, and what to do. */}
              {findings(row)}
            </span>
          ),
        },
        // On a phone a source keeps its name and its health; where it points, from a tablet up.
        {
          header: "For",
          priority: 3,
          cell: (row) => (
            <span className="text-ink-muted">
              {row.description ? <TermText>{row.description}</TermText> : null}
            </span>
          ),
        },
        {
          header: "Points to",
          priority: 2,
          cell: (row) =>
            row.setUpAgain ? (
              // The whole reason is the Health's and the source page's: here, what changed.
              <span className="text-ink-muted" title={row.setUpAgain}>
                Set up for {sourceConnector(row.connector).title}, now declared as{" "}
                {sourceConnector(formConnector(row)).title}
              </span>
            ) : row.bound ? (
              // A long database or user name wraps in its column, never over the next (POLISH-009).
              <span className="flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]">
                <span>{`${row.config?.database} on ${row.config?.host}, as ${boundAs(row.config).as}`}</span>
                {boundAs(row.config).id ? (
                  <span className="text-meta text-ink-muted">{boundAs(row.config).id}</span>
                ) : null}
                {/* Which pool reads it, and whether one of its workers is online (#600). */}
                <ReadByLine
                  pool={row.readBy?.pool ?? null}
                  workersOnly={byWorkers(row)}
                  presence={row.workers}
                  link={link}
                />
              </span>
            ) : (
              <StatePill state="unbound" />
            ),
        },
        // A tablet keeps where a source points and its health: what uses it is in its inspector.
        {
          header: "Used by",
          priority: 3,
          cell: (row) => (
            <UsedBy
              uses={sourceUses(row.path)}
              failed={sourceUses.failed}
              loaded={sourceUses.loaded}
              link={link}
            />
          ),
        },
        {
          header: "Secret",
          priority: 3,
          cell: (row) => storedSecretWords(row),
        },
        {
          header: "Health",
          cell: (row) =>
            row.bound ? <HealthCell health={row.health} notChecked={notCheckedWords(row)} /> : "",
        },
      ]}
      // Connect, or Change for one to set up again, stays in view: the source is not used until
      // then. The rest shows on hover and on focus, with Remove from here in the ⋯ (#860).
      rowActions={(row, reload) => (
        <SourceRowActions root={root} link={link} row={row} declare={declare} onDone={reload} />
      )}
      chips={[
        {
          value: "not-set-up",
          label: "Not set up",
          keeps: (row) => !row.bound,
          none: "Every data source is set up",
        },
        {
          value: "failing",
          label: "Failing",
          keeps: sourceFailing,
          none: "No data source is failing",
        },
        {
          value: "breaks",
          label: "Breaks an extract",
          keeps: (row) => (findingsOf.get(row.path) ?? 0) > 0,
          none: "No change in a data source breaks an extract",
        },
      ]}
      empty={{
        title: "No data sources yet",
        text: "Connect a PostgreSQL, MySQL or SQL Server database you already have. Its tables can then be browsed here and used by scripts.",
      }}
      inspect={{
        eyebrow: "Data source",
        title: (row) => row.path,
        body: (row) => (
          <div className="flex flex-col gap-4">
            {row.arrives || findingsOf.get(row.path) ? (
              <span className="flex flex-wrap items-center gap-2">
                {row.arrives ? <Tag tone="neutral">Arrives with the next promotion</Tag> : null}
                {findings(row)}
              </span>
            ) : null}
            <p className="m-0 text-ink-muted">
              {row.description ? <TermText>{row.description}</TermText> : "No description."}
            </p>
            <KeyValues
              rows={[
                { label: "Kind", value: sourceConnector(formConnector(row)).title },
                {
                  label: "Points to",
                  value: row.bound ? sourcePointsTo(row) : <StatePill state="unbound" />,
                },
                ...(row.bound
                  ? [
                      { label: "Read by", value: <SourceReachedBy row={row} link={link} /> },
                      {
                        label: "Health",
                        value: <HealthCell health={row.health} notChecked={notCheckedWords(row)} />,
                      },
                      { label: "Secret", value: storedSecretWords(row) },
                    ]
                  : []),
                {
                  label: "Used by",
                  value: (
                    <UsedBy
                      uses={sourceUses(row.path)}
                      failed={sourceUses.failed}
                      loaded={sourceUses.loaded}
                      link={link}
                    />
                  ),
                },
              ]}
            />
          </div>
        ),
        // A source set up here has a page; one that is not is connected first.
        footer: (row, reload) =>
          row.bound ? (
            <Button variant="primary" onClick={() => navigate(`${link}/sources/${row.path}`)}>
              Open data source
            </Button>
          ) : (
            <ConnectSource root={root} row={row} onDone={reload} />
          ),
      }}
      // The one form every place that binds a source draws (kit/SourceForm.tsx, POLISH-013).
      create={connectConfig(
        root,
        (values) => values.path ?? "",
        (values) => declared.current.get(values.path ?? "") ?? "postgres",
        {
          action: "Connect database",
          description:
            "Connecting a source that is already connected replaces its details. Leave the password or secret empty to keep the stored one. It is dropped when the host, port, user or way of signing in changes or the connection is protected less: then type it again. Volvel never changes the database's structure.",
          first: [
            {
              name: "path",
              label: "Source",
              hint: "The data sources this workspace's resources declare.",
              choose: {
                path: `${root}/data-source-bindings`,
                option: (item: SourceBinding) => {
                  // Which kind each is, so the fields below are the chosen one's.
                  declared.current.set(item.path, formConnector(item));
                  const kind = sourceConnector(formConnector(item)).title;
                  return {
                    value: item.path,
                    label: item.path,
                    hint: item.description ? `${kind}. ${item.description}` : kind,
                  };
                },
              },
            },
          ],
        },
      )}
    />
  );
}

/** Test, Change and Remove from here of a bound data source: the list's row and the source's own page share them. */
/** A source whose last check failed: not one that no worker took, which says nothing new. */
const sourceFailing = (row: SourceBinding) =>
  row.bound &&
  row.health !== null &&
  row.health !== undefined &&
  !row.health.ok &&
  row.health.state !== "unknown";

/** A data source's row actions in the list: a `RowStrip` (#860). */
function SourceRowActions({
  root,
  link,
  row,
  declare,
  onDone,
}: {
  root: string;
  link: string;
  row: SourceBinding;
  declare: { can: boolean; reason?: string | undefined };
  onDone: () => void;
}) {
  const need = useSourceWrite(root);
  // A link where it may be followed, so it opens in a new tab too; else switched off, with why.
  const edit = row.defined ? (
    declare.can ? (
      <Link
        to={`${link}/resources/edit/data_source/${row.path}`}
        aria-label={`Edit ${row.path}`}
        className={`${classesOf("secondary", "small")} no-underline`}
      >
        Edit
      </Link>
    ) : (
      <Button
        size="small"
        disabled
        aria-label={`Edit ${row.path}`}
        {...(declare.reason ? { tooltip: declare.reason } : {})}
      >
        Edit
      </Button>
    )
  ) : null;
  if (!row.bound)
    return (
      <RowStrip label={row.path} shown={<ConnectSource root={root} row={row} onDone={onDone} />}>
        {edit}
      </RowStrip>
    );
  const change = <ChangeSource root={root} row={row} onDone={onDone} need={need} />;
  return (
    <RowStrip
      label={row.path}
      shown={row.setUpAgain ? change : null}
      menu={[
        {
          label: "Remove from here",
          danger: true,
          disabled: !need.can,
          ...(need.reason ? { description: need.reason } : {}),
          onSelect: () =>
            void askToRemove({
              label: "Remove from here",
              confirm: `Remove "${row.path}" from here? Scripts that use it will fail until it is set up again. Nothing in that database changes.`,
              run: () => api.delete(`${root}/data-source-bindings/${row.path}`),
              onDone,
            }),
        },
      ]}
    >
      {edit}
      <TestSource root={root} row={row} onDone={onDone} need={need} />
      {row.setUpAgain ? null : change}
    </RowStrip>
  );
}

function SourceActions({
  root,
  row,
  onDone,
  onUnbound = onDone,
  className = "",
}: {
  root: string;
  row: SourceBinding;
  onDone: () => void;
  /** Told once the source is unbound, when that leaves nothing to show (its page). */
  onUnbound?: () => void;
  className?: string;
}) {
  const need = useSourceWrite(root);
  return (
    <span className={`inline-flex flex-wrap items-center gap-2 ${className}`}>
      <TestSource root={root} row={row} onDone={onDone} need={need} />
      <ChangeSource root={root} row={row} onDone={onDone} need={need} />
      <RemoveButton
        label="Remove from here"
        disabled={need.can ? undefined : need.reason}
        confirm={`Remove "${row.path}" from here? Scripts that use it will fail until it is set up again. Nothing in that database changes.`}
        run={() => api.delete(`${root}/data-source-bindings/${row.path}`)}
        onDone={onUnbound}
      />
    </span>
  );
}

interface SourceTable {
  name: string;
  key: string | null;
  /** What the source's user may do to the rows. An older instance does not say: all of it. */
  writes?: { insert: boolean; update: boolean; delete: boolean };
  /** Why none of it, when none. */
  readOnly?: string;
  columns: (RowColumn & { hasDefault?: boolean })[];
  /** About how many rows it holds (#672): null when not counted; absent when not said. */
  rows?: RowEstimate | null;
  /** The column that says when a row changed. An older instance does not say. */
  changes?: ChangeColumn | null;
}

/**
 * What a source's table says above its rows when some of what a table offers is not done there:
 * the source's user may not write it, or it has no key to change a row by.
 */
export function sourceTableNote(table: SourceTable): string | undefined {
  const writes = table.writes ?? { insert: true, update: true, delete: true };
  if (!writes.insert && !writes.update && !writes.delete)
    return `${table.readOnly ?? "The data source's user may only read this table."} Its rows are shown here, not changed.`;
  if (table.key === null)
    return writes.insert
      ? "This table has no primary key, so rows can be added but not changed or deleted."
      : "The data source's user may not add rows to this table, and it has no primary key to change or delete one by.";
  const may = [
    writes.insert ? "add" : null,
    writes.update ? "change" : null,
    writes.delete ? "delete" : null,
  ].filter((one): one is string => one !== null);
  if (may.length === 3) return undefined;
  const list = may.length === 1 ? may[0] : `${may.slice(0, -1).join(", ")} and ${may.at(-1)}`;
  return `The data source's user may only ${list} rows of this table.`;
}

/**
 * What a source that could not be read says. An answer with no reason of its own, from a source
 * set to encrypt, most likely met a server that does not offer encrypted connections: said so, with
 * the way out, instead of "Internal Server Error".
 */
export function sourceFailure(message: string, binding: SourceBinding | undefined): string {
  if (!/^internal server error\.?$/i.test(message.trim())) return message;
  return binding?.config?.ssl
    ? `${binding.path} could not be read. It is set to encrypt, and its server may not support encrypted connections. Choose Change and turn Encrypt off, or ask whoever runs the database.`
    : message;
}

/**
 * What a source's page says it is. A Postgres source is read and written where it is; MySQL and
 * SQL Server sources are read, never written (decision 0023), and the page says so before a
 * table is chosen, as its tables' note does.
 */
export function sourcePageDescription(connector: SourceConnectorName | null | undefined): string {
  if (!connector || connector === "postgres")
    return "An external database. Rows are read and written there directly. Volvel does not change its structure, and its own access rules apply.";
  return `An external ${sourceConnectorTitle(connector)} database. Volvel reads its rows there directly and does not write to them or change its structure, and its own access rules apply.`;
}

/** What a source's encryption is, in words. */
const TLS_WORDS: Record<SourceTls, string> = {
  off: "Not encrypted",
  encrypt: "Encrypted, its certificate not checked",
  verify: "Encrypted, its certificate checked",
};

/** Where a bound source points, as its page says it: its database, host, user and encryption. */
function sourcePointsTo(row: SourceBinding | undefined): ReactNode {
  if (!row?.bound || !row.config) return null;
  if (row.setUpAgain) return <span className="text-ink-muted">{row.setUpAgain}</span>;
  const connector = row.connector ?? "postgres";
  const config = row.config;
  // Who it signs in as, as the list says it: an Entra app's or identity's ID on a line of its own.
  const as = boundAs(config);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      {/* As the list's Points to says it, a long name wrapping in its column (POLISH-009). */}
      <span>{`${config.database} on ${config.host}${config.port ? `:${config.port}` : ""}, as ${as.as}`}</span>
      {as.id ? <span className="text-meta text-ink-muted">{as.id}</span> : null}
      <span className="text-meta text-ink-muted">
        {TLS_WORDS[sourceTls(connector, config as SourceConfig)]}
      </span>
    </span>
  );
}

/**
 * Who reaches a source here (decision 0024): Volvel itself, or only the workers of its pool, with
 * whether one is online. #600 says more of a pool with no worker; this is where it goes.
 */
function SourceReachedBy({ row, link }: { row: SourceBinding | undefined; link: string }) {
  if (!row?.bound) return <span className="text-ink-muted">Not set up here</span>;
  const pool = row.readBy?.pool ?? null;
  // Which pool, in the words of every place that names one (#600, POLISH-013). Whether a worker
  // of it is online is said on the page itself, beside its tables: not here as well.
  if (!byWorkers(row)) {
    return (
      <span className="flex min-w-0 flex-col gap-0.5">
        <span>This instance, directly</span>
        <ReadByLine pool={pool} workersOnly={false} presence={undefined} link={link} />
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-col gap-0.5" data-reached-by="workers">
      <span>Only workers, read-only</span>
      <ReadByLine pool={pool} workersOnly presence={undefined} link={link} />
    </span>
  );
}

/** The parts of a source's page below its tables' list, in the address as `view` (POLISH-006). */
type SourceSection = "rows" | "schema" | "extracts";

export function SourceView({ root, path, link }: { root: string; path: string; link: string }) {
  const tables = useLoad<{
    items: SourceTable[];
    /** How its copies are read, when there is something to say (SQL Server, decision 0023 §5). */
    note?: string;
    /** Who reaches it. An older instance does not say: the instance. */
    reach?: "instance" | "workers";
    pool?: string | null;
    /** For a source only workers reach: when a worker last read its tables. */
    describedAt?: string | null;
  }>(`${root}/data-source-tables/${path}`);
  const [chosen, setChosen] = useUrlParam("item", undefined, { push: true });
  const [section, setSection] = useUrlParam<SourceSection>("view", "rows", { push: true });
  // What it is, where it points and who reaches it, on asking: its rows keep the top (P4-1).
  const [aboutOpen, setAboutOpen] = useState(false);
  // Its schema as a worker last saw it, with its history and what a change breaks (#597).
  const schema = useSourceSchema(root, path);
  // What a source that could not be listed is still known by: the tables a worker last read.
  const items: SourceTable[] =
    tables.data?.items ??
    (tables.error
      ? (schema.data?.tables ?? [])
          .filter((one) => !one.gone)
          .map((one) => ({
            name: one.name,
            key: one.key,
            columns: one.columns.map((column) => ({
              name: column.name,
              type: column.type ?? "text",
              required: !column.nullable,
              writable: false,
            })),
          }))
      : []);
  const table = items.find((candidate) => candidate.name === chosen) ?? items[0];
  // What is done to the source is done here as in the list: its binding is read for the buttons.
  const bindings = useLoad<{ items: SourceBinding[] }>(`${root}/data-source-bindings`);
  const binding = bindings.data?.items.find((one) => one.path === path);
  const kept = useSourceKept(root, path);
  // What a worker last read of it, and a read of its tables asked again: the extract editor's
  // (POLISH-013). Workers of its pool online and none reading its database is said too (0023 §9).
  const reads = useSourceReads(root, path);
  const noReader = reads.read.data?.noReader ?? null;
  // Only workers reach it (decision 0024): its tables are what a worker last read, read-only.
  const throughWorkers = tables.data?.reach === "workers" || byWorkers(binding);
  const reloadTables = tables.reload;
  const reloadSchema = schema.reload;
  const wasReading = useRef(false);
  useEffect(() => {
    // A read that ended brought new tables, or said why not, and maybe a version of them.
    if (wasReading.current && !reads.reading) {
      void reloadTables();
      void reloadSchema();
    }
    wasReading.current = reads.reading;
  }, [reads.reading, reloadTables, reloadSchema]);
  const extracts = useSourceExtracts(root, path);
  const findings = schema.data?.findings ?? [];
  // Rows cannot be read from a source that did not answer: its schema and extracts still can.
  const view: SourceSection = tables.error && section === "rows" ? "schema" : section;
  const writes = table?.writes ?? { insert: true, update: true, delete: true };
  const note = table ? sourceTableNote(table) : undefined;
  const ofTable = extracts.items.filter((one) => one.table === table?.name).length;
  const tab = (value: SourceSection, label: string, n?: number) => (
    <button
      type="button"
      aria-pressed={view === value}
      className={`h-8 rounded-control px-3 font-medium ${view === value ? "bg-action-soft text-action" : "text-ink-muted hover:text-ink"}`}
      onClick={() => setSection(value)}
    >
      {label}
      {n !== undefined ? (
        <span className="ml-1.5 text-meta text-ink-subtle tabular-nums">{n}</span>
      ) : null}
    </button>
  );
  const tabs = table ? (
    <div className="flex max-w-full shrink-0 flex-wrap gap-1">
      {tables.error ? null : tab("rows", "Rows")}
      {tab("schema", "Schema and history")}
      {tab("extracts", "Extracts", extracts.loaded ? ofTable : undefined)}
    </div>
  ) : null;
  // The pool that reads it here: its binding's, its definition's, the default.
  const readBy = binding?.readBy?.pool ?? tables.data?.pool ?? null;
  // No worker of that pool online: said once, at the top, for the tables and the rows (#600).
  const offline = throughWorkers && binding?.workers ? !binding.workers.online : false;
  const connector = formConnector(binding);

  return (
    // A no-worker wait is said once on this page, whichever read met it first (#600).
    <WorkerWaitScope>
      <Page
        fill
        helpKey="source"
        title={path}
        state={
          <SourceHeadline
            open={aboutOpen}
            onToggle={() => setAboutOpen(!aboutOpen)}
            state={
              !bindings.data ? (
                <span className="text-ink-muted">…</span>
              ) : binding?.bound ? (
                <HealthCell brief health={binding.health} notChecked={notCheckedWords(binding)} />
              ) : (
                <StatePill state="unbound" />
              )
            }
            lastCopy={<LastCopy link={link} source={path} extracts={extracts} />}
          />
        }
        description={
          throughWorkers
            ? `An external database reached only through a worker of ${poolPhrase(tables.data?.pool ?? binding?.readBy?.pool)}: Volvel never connects to it. Its tables are as a worker last read them, and its rows are read by one as you browse.`
            : bindings.data
              ? sourcePageDescription(binding?.connector ?? binding?.declaredConnector)
              : "An external database."
        }
        // The way back to the list is the breadcrumb's: the heading keeps one row, with its state
        // and last copy beside the name (P4-1).
        action={
          binding?.bound ? (
            <SourceActions
              root={root}
              row={binding}
              onDone={() => {
                bindings.reload();
                tables.reload();
              }}
              onUnbound={() => navigate(`${link}/sources`)}
            />
          ) : undefined
        }
      >
        <SourceFacts
          open={aboutOpen}
          connector={sourceConnectorTitle(connector)}
          kept={kept}
          pointsTo={sourcePointsTo(binding)}
          reachedBy={<SourceReachedBy row={binding} link={link} />}
          state={
            !bindings.data ? (
              <span className="text-ink-muted">…</span>
            ) : binding?.bound ? (
              <HealthCell
                // A failure the notice below says in full, with Try again, is not said here as well.
                health={
                  tables.error && binding.health && !binding.health.ok
                    ? { ...binding.health, problem: null }
                    : binding.health
                }
                notChecked={notCheckedWords(binding)}
              />
            ) : (
              <StatePill state="unbound" />
            )
          }
        />
        {/* No worker of its pool online: said once, here, for the table list and the rows (#600). */}
        {offline && binding?.workers ? (
          <NoWorkerNotice
            rank={-1}
            pool={readBy}
            link={link}
            presence={binding.workers}
            kept={
              tables.data?.describedAt ? { what: "the tables", at: tables.data.describedAt } : null
            }
            onRetry={() => {
              bindings.reload();
              tables.reload();
            }}
          />
        ) : null}
        <SourceFindings findings={findings} link={link} chosen={table?.name} />
        {bindings.data && binding && !binding.bound ? (
          <Notice tone="attention" action={<Link to={`${link}/sources`}>Data sources</Link>}>
            {path} is not set up in this workspace: its connection is set on Data sources. Until it
            is, nothing reads it here, and its extracts' runs fail.
          </Notice>
        ) : null}
        {throughWorkers ? (
          <SourceReadState link={link} reads={reads} source={path} onSourcePage offline={offline} />
        ) : noReader ? (
          <NoSourceReader words={noReader} link={link} />
        ) : null}
        {/* With no table read yet, the empty state below says it and offers the read: said once. */}
        {throughWorkers && tables.data && (tables.data.describedAt || items.length > 0) ? (
          <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm text-ink-muted">
            {/* None online is said by the notice above: here, only which pool reads it. */}
            <ReadByLine
              pool={readBy}
              workersOnly
              presence={offline ? undefined : binding?.workers}
              link={link}
            />
            <span>
              {tables.data.describedAt ? (
                <>
                  Tables as a worker of {poolPhrase(tables.data.pool)} read them{" "}
                  <Time value={tables.data.describedAt} mode="ago" />.
                </>
              ) : (
                `No worker of ${poolPhrase(tables.data.pool)} has read its tables yet.`
              )}
            </span>
            <ReadTablesButton reads={reads} read={Boolean(tables.data.describedAt)} />
          </p>
        ) : null}
        {tables.error ? (
          <Notice tone="danger" action={<Button onClick={tables.reload}>Try again</Button>}>
            {sourceFailure(tables.error.message, binding)}
          </Notice>
        ) : null}
        {!tables.data && !tables.error ? (
          <Loading />
        ) : !table ? (
          tables.error ? null : throughWorkers ? (
            reads.reading ? null : (
              <EmptyState
                title={tables.data?.describedAt ? "No tables found" : "No tables read yet"}
                action={
                  tables.data?.describedAt ? undefined : (
                    <ReadTablesButton reads={reads} read={false} />
                  )
                }
              >
                {tables.data?.describedAt
                  ? "A worker read the schema it is connected to, and found no tables."
                  : `A worker of ${poolPhrase(tables.data?.pool)} reads them from the database once one is online. Read the tables to ask one now.`}
              </EmptyState>
            )
          ) : (
            <EmptyState title="No tables found">
              The database was reached, but the schema it is connected to has no tables.
            </EmptyState>
          )
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row md:gap-4">
            {/* The list of tables scrolls on its own, beside the rows (A2-08). The extract editor
              chooses a table from the same list (POLISH-002). */}
            <div className="flex min-h-0 min-w-0 shrink-0 flex-col gap-3 md:w-56">
              <SourceTableList
                label="Tables of this source"
                className="max-h-40 shrink-0 md:max-h-none md:min-h-0 md:shrink"
                tables={items.map((item) => ({
                  name: item.name,
                  columns: item.columns.length,
                  rows: item.rows,
                  key: item.key,
                  changes: item.changes,
                  ...(findings.some((one) => one.table === item.name)
                    ? { mark: "A change breaks an extract" }
                    : {}),
                }))}
                chosen={table.name}
                onChoose={setChosen}
              />
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
              {view === "rows" && throughWorkers ? (
                // Read through a worker of its pool, read-only (decision 0024): nothing to add, change
                // or delete, said once; a wait past a second says who is asked.
                <RowsBrowser
                  fill
                  lead={tabs}
                  noteBelow
                  key={table.name}
                  label={`Rows of ${table.name}`}
                  rowsPath={`${root}/source-rows/${encodeURIComponent(table.name)}/${path}`}
                  rowPath={null}
                  keyColumn={table.key}
                  canAdd={false}
                  canEdit={false}
                  canDelete={false}
                  columns={table.columns}
                  readOnlyNote={table.readOnly ?? "Reached only through a worker: read-only."}
                  worker={{ pool: readBy, link, source: path }}
                  failedHelp={(error) =>
                    (error as Partial<ApiError>).code === "source_changed" ? (
                      <ReadTablesButton reads={reads} read />
                    ) : undefined
                  }
                />
              ) : view === "rows" ? (
                <RowsBrowser
                  fill
                  lead={tabs}
                  noteBelow
                  key={table.name}
                  label={`Rows of ${table.name}`}
                  rowsPath={`${root}/source-rows/${encodeURIComponent(table.name)}/${path}`}
                  rowPath={
                    table.key && (writes.update || writes.delete)
                      ? (key) =>
                          `${root}/source-row/${encodeURIComponent(table.name)}/${encodeURIComponent(key)}/${path}`
                      : null
                  }
                  keyColumn={table.key}
                  needs={{
                    base: root,
                    permission: "data_source:write",
                    what: "the rows of this table",
                  }}
                  canAdd={writes.insert}
                  canEdit={writes.update}
                  canDelete={writes.delete}
                  // A column the database fills in (a sequence, a default) is not asked for.
                  columns={table.columns.map((column) => ({
                    ...column,
                    required: column.required && !column.hasDefault,
                  }))}
                  {...(note ? { readOnlyNote: note } : {})}
                />
              ) : (
                <>
                  {tabs}
                  {/* The one scroller of this part: the page itself does not scroll. */}
                  <div className="min-h-0 flex-1 overflow-auto">
                    {view === "schema" ? (
                      <SourceSchema
                        root={root}
                        source={path}
                        table={table.name}
                        schema={schema}
                        reads={reads}
                      />
                    ) : (
                      <SourceExtracts
                        link={link}
                        source={path}
                        table={table.name}
                        extracts={extracts}
                        note={tables.data?.note}
                      />
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </Page>
    </WorkerWaitScope>
  );
}

type ViewsOf = { tenantId: string; workspaceId: string; list: string };
/** A table's rows have saved views of their own, named for the table, kept to what a list name may be (a letter, then up to 39 letters, digits and dashes). */
export function viewsOf(rowsPath: string, tableId?: string): ViewsOf | undefined {
  const match = /^\/tenants\/([^/]+)\/workspaces\/([^/]+)\/rows\/(.+)$/.exec(rowsPath);
  if (!match) return undefined;
  const [, tenantId, workspaceId, table] = match as unknown as [string, string, string, string];
  // By what the table is: two names that differ only in marks are two lists, and a renamed
  // table keeps its views. The random end of its ID, since the start of one is a time.
  const slug = tableId
    ? `rows-${tableId
        .replace(/[^a-z0-9]/gi, "")
        .toLowerCase()
        .slice(-20)}`
    : `rows-${table.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.slice(0, 40).replace(/-+$/, "");
  return { tenantId, workspaceId, list: slug };
}
