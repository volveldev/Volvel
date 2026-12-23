import {
  Button,
  iconClassesOf,
  Menu,
  OnHeading,
  Popover,
  SelectField,
  Toggletip,
} from "@volvel/ui";
import { ChevronDown, ChevronUp, Ellipsis, ListFilter } from "@volvel/ui/icons";
import type { ColumnFilter, ColumnInfo, RowsData, WidgetViewProps } from "@volvel/widgets";
import { countText, droppedColumn, movedColumn, orderedColumns } from "@volvel/widgets";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type ColumnSpec,
  cellOf,
  columnsToShow,
  headingOf,
  isNumeric,
  isRight,
  largest,
  rowId,
  sortableColumn,
  sortedBy,
  totalOf,
} from "./cells.tsx";
import {
  ColumnFilterField,
  FilterChips,
  type FilterKind,
  filteredRows,
  filterKind,
  moneyFormat,
} from "./columnFilters.tsx";
import { GroupHeading, type GroupRows, groupsOf, type RowGroup, underItsDay } from "./groups.tsx";
import {
  CANNOT_NOW,
  listensTo,
  PRESSABLE,
  press,
  type RowAction,
  RowActionButtons,
  useRunning,
  type WithSelected,
} from "./press.tsx";
import { RowsBox } from "./rowsBox.tsx";

/** A button on the table's heading line: the shape of an Action group's. */
interface TableButton {
  id: string;
  label: string;
  tone?: "primary" | "default" | "danger";
  action: unknown;
}

interface TableConfig {
  columns?: ColumnSpec[];
  pageSize?: number;
  rowActions?: RowAction[];
  buttons?: TableButton[];
  /** Checkboxes, so a row action runs on every row chosen. */
  select?: boolean;
  rowHeight?: "comfortable" | "compact";
  /** What the table says with no rows. The host draws it; see `PageView`. */
  empty?: string;
  stripes?: boolean;
  /** A heading over the rows of each day, or of each value of a column. */
  groupRows?: GroupRows;
  /** Whether a reader may filter the rows by a column, under its heading (#731). On unless `false`. */
  filterByColumn?: boolean;
  /** Whether a reader may put the columns in another order, which is kept for them (#731). On unless `false`. */
  rearrangeColumns?: boolean;
}

/** "Show more", for a view whose rows come a page at a time. */
export function ShowMore({ data }: { data: RowsData }) {
  if (!data.more) return null;
  const left = data.total !== undefined ? data.total - data.rows.length : undefined;
  return (
    <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
      {data.total !== undefined ? (
        <span role="status" className="text-body-sm text-ink-muted tabular-nums">
          Showing {countText(data.rows.length)} of {countText(data.total)}
        </span>
      ) : null}
      <Button size="small" onClick={() => data.more?.()}>
        {left !== undefined && left > 0
          ? `Show ${countText(Math.min(left, data.rows.length))} more`
          : "Show more"}
      </Button>
    </div>
  );
}

/**
 * A long value is cut to two lines, whole in its tooltip (and in the record's detail), so that one
 * long value does not make a row twelve lines tall. A word with no break in it breaks anywhere.
 */
const LONG_VALUE = 40;
export const clamped = (value: unknown, node: ReactNode): ReactNode =>
  typeof value === "string" && value.length > LONG_VALUE ? (
    <span title={value} className="line-clamp-2 [overflow-wrap:anywhere]">
      {node}
    </span>
  ) : (
    node
  );

type Shown = { spec: ColumnSpec; info: ColumnInfo | undefined }[];

const VARIANT = { primary: "primary", default: "secondary", danger: "danger-solid" } as const;

/** The buttons above the table: each runs its action, grayed with its reason when it may not be pressed. */
function TableButtons({
  buttons,
  props,
}: {
  buttons: readonly TableButton[];
  props: Pick<WidgetViewProps, "act" | "can" | "why" | "building" | "viewing">;
}) {
  const { running, run } = useRunning();
  if (buttons.length === 0) return null;
  return (
    <OnHeading>
      {/* On the widget's heading row, beside its title; with no such row, above the table. */}
      <div
        data-table-buttons=""
        className="flex flex-wrap items-center justify-end gap-2 [:not([data-heading-controls])>&]:mb-2 [[data-heading-controls]>&]:my-0.5"
      >
        {buttons.map((one, at) => {
          const where = `config/buttons/${at}/action`;
          const inert = !props.viewing && (props.building || !props.act);
          const allowed = inert ? false : (props.can?.(where) ?? true);
          return (
            <Button
              key={one.id}
              size="small"
              variant={VARIANT[one.tone ?? (at === 0 ? "primary" : "default")]}
              disabled={!allowed || running !== undefined}
              loading={running === one.id}
              tooltip={
                !allowed && (!props.building || props.viewing)
                  ? (props.why?.(where) ?? CANNOT_NOW)
                  : undefined
              }
              onClick={() => void run(one.id, () => props.act?.(where))}
            >
              {one.label}
            </Button>
          );
        })}
      </div>
    </OnHeading>
  );
}

/**
 * The bar that appears with rows chosen: how many, the row actions that may be run on every one
 * of them, and Clear. An action that may not be run on one of them is not offered.
 */
/** The most rows an action is run on at once: what the server takes. */
export const MAX_CHOSEN = 200;

/** Whether an action's steps show rows or narrow the page, which the server does for one row only. */
const forOneRow = (action: unknown): boolean =>
  Array.isArray((action as { steps?: unknown } | undefined)?.steps) &&
  (action as { steps: { do?: string }[] }).steps.some(
    (step) => step.do === "rows" || step.do === "narrow",
  );

function ChosenBar({
  count,
  note,
  rows,
  actions,
  props,
  onClear,
  onDone,
}: {
  count: number;
  /** Said after the count: that only the rows shown can be chosen, when more are waiting. */
  note?: string | undefined;
  rows: readonly Readonly<Record<string, unknown>>[];
  actions: readonly RowAction[];
  props: Pick<WidgetViewProps, "act" | "can" | "why" | "building" | "viewing">;
  onClear: () => void;
  onDone: () => void;
}) {
  const { running, run } = useRunning();
  const offered = actions
    .map((item, at) => ({ item, where: `config/rowActions/${at}/action` }))
    .filter(
      ({ item, where }) =>
        !props.building &&
        props.act &&
        // Showing rows or narrowing the page is for one row: the server refuses it for several.
        (rows.length < 2 || !forOneRow(item.action)) &&
        rows.every((row) => props.can?.(where, row) ?? true),
    );
  return (
    <section
      aria-label="Rows selected"
      className="mb-2 flex flex-wrap items-center gap-2 rounded-control border border-action bg-action-soft px-3 py-1.5 text-body-sm"
    >
      <strong className="font-medium">{count} selected</strong>
      {note ? <span className="text-ink-muted">{note}</span> : null}
      {count >= MAX_CHOSEN ? <span className="text-ink-muted">{MAX_CHOSEN} at most.</span> : null}
      {offered.map(({ item, where }) => (
        <Button
          key={item.id}
          size="small"
          variant={item.tone === "danger" ? "danger" : "quiet"}
          disabled={running !== undefined}
          loading={running === item.id}
          onClick={() =>
            void run(item.id, async () => {
              const ids = rows.map((row, at) => rowId(row, at));
              const outcome = await props.act?.(where, { records: ids });
              if (outcome?.ok) onDone();
              return outcome ?? { ok: false as const, message: "" };
            })
          }
        >
          {item.label}
        </Button>
      ))}
      <Button size="small" variant="quiet" className="ml-auto" onClick={onClear}>
        Clear
      </Button>
    </section>
  );
}

const CHECKBOX = "size-4 accent-(--vx-action)";

/**
 * A table as a list, which is what it is on a phone (board 6): the first column is the title,
 * the first figure sits at the right, the first status under it, and the other columns are said
 * in a line under the title. A column with `phone: false` is left out.
 */
export function PhoneRows({
  data,
  specs,
  onRow,
  pressable = false,
  selected,
  actions = [],
  view,
  ticked,
  onTick,
  groupRows,
  groups,
}: {
  data: RowsData;
  specs: ColumnSpec[] | undefined;
  onRow: (id: string) => void;
  /** Something listens for a row being pressed: it is drawn so. */
  pressable?: boolean;
  /** The row whose sheet is open, or that was chosen. */
  selected?: string | undefined;
  actions?: readonly RowAction[];
  view?: Pick<WidgetViewProps, "act" | "can" | "why" | "building" | "viewing">;
  /** With rows to tick: which are, and how to tick one. */
  ticked?: ReadonlySet<string>;
  onTick?: (id: string, on: boolean) => void;
  /** With the rows grouped: by what, and the groups. */
  groupRows?: GroupRows | undefined;
  groups?: readonly RowGroup[] | undefined;
}) {
  const shown = columnsToShow(specs, data).filter(({ spec }) => spec.phone !== false);
  const [head, ...rest] = shown;
  if (!head) return null;
  const isBadge = ({ spec, info }: Shown[number]) =>
    spec.as === "badge" || (spec.as !== "text" && info?.type === "enum");
  const badge = rest.find(isBadge);
  const right = rest.find((one) => one !== badge && isNumeric(one.info));
  const under = rest.filter((one) => one !== badge && one !== right);
  const drawn = (column: string, value: unknown, spec: ColumnSpec, info: ColumnInfo | undefined) =>
    underItsDay(groupRows, data, column, value) ?? cellOf(spec, info, value, data);
  const listOf = (items: readonly { row: Readonly<Record<string, unknown>>; id: string }[]) => (
    <ul className="m-0 flex list-none flex-col p-0">
      {items.map(({ row, id }) => {
        const lines = under
          .map(({ spec, info }) => ({
            key: spec.column,
            value: row[spec.column],
            node: drawn(spec.column, row[spec.column], spec, info),
          }))
          .filter((one) => one.value !== null && one.value !== undefined && one.value !== "");
        return (
          <li
            key={id}
            className={`group/row flex items-start gap-3 border-b border-line px-1 py-3 last:border-b-0 ${
              pressable ? `${PRESSABLE} data-[selected]:bg-action-soft` : ""
            }`}
            // biome-ignore lint/a11y/useKeyWithClickEvents: only a row something listens to is pressed, and that one takes Enter
            {...press(pressable, () => onRow(id), selected === id, id)}
          >
            {onTick ? (
              <input
                type="checkbox"
                className={`${CHECKBOX} mt-1 shrink-0`}
                aria-label={`Select ${String(row[head.spec.column] ?? id)}`}
                checked={ticked?.has(id) ?? false}
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => onTick(id, event.currentTarget.checked)}
              />
            ) : null}
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <strong className="block truncate font-medium">
                {drawn(head.spec.column, row[head.spec.column], head.spec, head.info)}
              </strong>
              {lines.length > 0 ? (
                <span className="flex flex-wrap items-baseline gap-x-1 text-body-sm text-ink-muted">
                  {lines.map((one, index) => (
                    <span key={one.key} className="min-w-0 break-words">
                      {index > 0 ? <span aria-hidden="true">· </span> : null}
                      {clamped(one.value, one.node)}
                    </span>
                  ))}
                </span>
              ) : null}
              {view && actions.length > 0 ? (
                <span className="mt-1 flex">
                  <RowActionButtons actions={actions} row={row} record={id} props={view} always />
                </span>
              ) : null}
            </span>
            {right || badge ? (
              <span className="flex shrink-0 flex-col items-end gap-1">
                {right ? (
                  <span className="font-medium">
                    {cellOf(right.spec, right.info, row[right.spec.column], data)}
                  </span>
                ) : null}
                {badge ? cellOf(badge.spec, badge.info, row[badge.spec.column], data) : null}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
  return groups ? (
    <div className="contents">
      {groups.map((group) => (
        <section key={group.id} aria-label={group.name} data-row-group={group.id}>
          <h3 className="m-0 border-b border-line px-1 pt-3 pb-1.5 text-meta font-semibold text-ink-muted">
            <GroupHeading group={group} />
          </h3>
          {listOf(group.rows)}
        </section>
      ))}
    </div>
  ) : (
    listOf(data.rows.map((row, at) => ({ row, id: rowId(row, at) })))
  );
}

/**
 * Classes of a heading's small controls: the kit's icon-only look (#788), shown on hover and focus,
 * always on a touch screen, and while in use. Hidden, they keep their room in the heading (#789), so
 * nothing moves when they show and nothing is drawn over the name, the sort mark or the ⓘ. Their
 * negative margin keeps the heading as tall as its name makes it: 24 px controls (32 on a touch
 * screen) in a 16 px line, reaching into the heading's padding.
 */
const HEAD_CONTROL = iconClassesOf(
  "quiet",
  "tiny",
  "-my-1 pointer-coarse:-my-2 opacity-0 group-hover/head:opacity-100 group-focus-within/head:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 data-[popup-open]:opacity-100 pointer-coarse:opacity-100",
);

/** A column's filter, behind a control on its heading: lit while a filter is set on it. */
function HeadFilter({
  spec,
  heading,
  info,
  kind,
  filter,
  open,
  onOpen,
  anchor,
  onChange,
}: {
  spec: ColumnSpec;
  heading: string;
  info: ColumnInfo | undefined;
  kind: FilterKind;
  filter: ColumnFilter | undefined;
  open: boolean;
  onOpen: (open: boolean) => void;
  anchor: { current: Element | null };
  onChange: (filter: ColumnFilter | undefined) => void;
}) {
  return (
    <Popover
      open={open}
      onOpenChange={onOpen}
      title={`Filter by ${heading}`}
      titleHidden
      framed
      align="start"
      anchor={anchor}
      trigger={
        <button
          type="button"
          aria-label={filter ? `Filter by ${heading}, set` : `Filter by ${heading}`}
          data-filter-control={spec.column}
          data-active={filter ? "" : undefined}
          className={`${HEAD_CONTROL} data-[active]:bg-action-soft data-[active]:text-action data-[active]:opacity-100`}
        >
          <ListFilter aria-hidden="true" size={14} />
        </button>
      }
    >
      <div className="flex w-64 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3 text-left font-normal normal-case">
        <ColumnFilterField
          spec={spec}
          heading={heading}
          info={info}
          kind={kind}
          filter={filter}
          onChange={onChange}
        />
        {filter ? (
          <div className="flex justify-end">
            <Button size="small" variant="quiet" onClick={() => onChange(undefined)}>
              Clear
            </Button>
          </div>
        ) : null}
      </div>
    </Popover>
  );
}

/** On a phone, where the table is a list with no headings: one Filter button, a column, and its field. */
function PhoneFilter({
  columns,
  filters,
  onChange,
}: {
  columns: {
    column: string;
    heading: string;
    info: ColumnInfo | undefined;
    kind: FilterKind;
    spec: ColumnSpec;
  }[];
  filters: readonly ColumnFilter[];
  onChange: (column: string, filter: ColumnFilter | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [column, setColumn] = useState(columns[0]?.column);
  const chosen = columns.find((one) => one.column === column) ?? columns[0];
  if (!chosen) return null;
  return (
    <div className="mb-2 flex">
      <Popover
        open={open}
        onOpenChange={setOpen}
        title="Filter by column"
        titleHidden
        framed
        trigger={
          <Button size="small" variant="quiet" data-filter-control="">
            <ListFilter aria-hidden="true" size={14} />
            {filters.length > 0 ? `Filter · ${filters.length}` : "Filter"}
          </Button>
        }
      >
        <div className="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3">
          <SelectField
            name="filter-column"
            label="Column"
            value={chosen.column}
            options={columns.map((one) => ({ value: one.column, label: one.heading }))}
            onChange={setColumn}
          />
          <ColumnFilterField
            key={chosen.column}
            spec={chosen.spec}
            heading={chosen.heading}
            info={chosen.info}
            kind={chosen.kind}
            filter={filters.find((one) => one.column === chosen.column)}
            onChange={(filter) => onChange(chosen.column, filter)}
          />
        </div>
      </Popover>
    </div>
  );
}

const NO_FILTERS: readonly ColumnFilter[] = [];

export function TableView(props: WithSelected<TableConfig>) {
  const { config, data, size, emit, building, selectedRecord } = props;
  const [own, setOwn] = useState<{ column: string; descending: boolean }>();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // A reader's filters by column and order of the columns, when the host keeps none (#731).
  const [ownFilters, setOwnFilters] = useState<readonly ColumnFilter[]>(NO_FILTERS);
  const [ownOrder, setOwnOrder] = useState<readonly string[]>();
  const [opened, setOpened] = useState<string>();
  const [said, setSaid] = useState("");
  const [dragging, setDragging] = useState<string>();
  const [dropAt, setDropAt] = useState<{ column: string; after: boolean }>();
  const [refocus, setRefocus] = useState<string>();
  const heads = useRef(new Map<string, HTMLTableCellElement>());
  // A column moved by the keyboard keeps the focus on its heading.
  useEffect(() => {
    if (!refocus) return;
    const head = heads.current.get(refocus);
    const control = head?.querySelector<HTMLElement>("button");
    control?.focus();
    setRefocus(undefined);
  }, [refocus]);
  const rows = data.rows;
  if (rows?.shape !== "rows") return null;
  const filterable = config.filterByColumn !== false && !building;
  const rearrangeable = config.rearrangeColumns !== false && !building;
  const filters = filterable
    ? rows.filterBy
      ? (rows.filtered ?? NO_FILTERS)
      : ownFilters
    : NO_FILTERS;
  const setFilters = (next: readonly ColumnFilter[]) =>
    rows.filterBy ? rows.filterBy(next) : setOwnFilters(next);
  const setFilter = (column: string, filter: ColumnFilter | undefined) =>
    setFilters([...filters.filter((one) => one.column !== column), ...(filter ? [filter] : [])]);
  // Rows that come a page at a time are put in order by the server, over all of them; the rest, here.
  const remote = rows.sortBy !== undefined;
  const sort = remote ? rows.sorted : own;
  const setSort = remote ? (rows.sortBy as NonNullable<RowsData["sortBy"]>) : setOwn;
  const authored = columnsToShow(config.columns, rows);
  // The columns in the order the reader keeps, with the author's changes since.
  const kept = rearrangeable ? (props.columns ? props.columns.order : ownOrder) : undefined;
  const order = orderedColumns(
    authored.map(({ spec }) => spec.column),
    kept,
  );
  const shown = order.flatMap((column) => authored.filter(({ spec }) => spec.column === column));
  const setOrder = (next: readonly string[] | undefined) => {
    // The author's order is not kept: it is what Reset gives.
    const same = next?.every((column, at) => authored[at]?.spec.column === column) ?? true;
    if (props.columns) props.columns.set(same ? undefined : next);
    else setOwnOrder(same ? undefined : next);
  };
  const move = (column: string, by: -1 | 1) => {
    const next = movedColumn(order, column, by);
    const at = next.indexOf(column);
    if (at === order.indexOf(column)) return;
    setOrder(next);
    const named = shown.find(({ spec }) => spec.column === column);
    setSaid(
      `${named ? headingOf(named.spec, rows) : column} moved to column ${at + 1} of ${next.length}`,
    );
    setRefocus(column);
  };
  const reset = () => {
    setOrder(undefined);
    setSaid("Columns are back in their first order");
  };
  const pressable = listensTo(props, "rowClick");
  const actions = config.rowActions ?? [];
  const buttons = config.buttons ?? [];
  const sortable =
    sort &&
    shown.some(({ spec, info }) => spec.column === sort.column && sortableColumn(spec, info));
  // Sorting is of the rows read: the rows shown, in the browser.
  // Rows that are all here are filtered here; the server filtered the others already.
  const narrowed =
    filters.length > 0 && !rows.filteredOnServer && !rows.filtering
      ? filteredRows(rows, rows.rows, filters)
      : rows.rows;
  const ordered =
    sortable && !remote ? sortedBy(narrowed, rows, sort.column, sort.descending) : narrowed;
  const groups = groupsOf(rows, config.groupRows, ordered);
  const idOf = (row: Record<string, unknown>) => rowId(row, rows.rows.indexOf(row));
  // Only rows that are still there stay chosen (an action ran, or the filters changed).
  const here = new Set(ordered.map(idOf));
  const chosen = [...ticked].filter((id) => here.has(id));
  const chosenRows = ordered.filter((row) => ticked.has(idOf(row)));
  const tick = (id: string, on: boolean) =>
    setTicked((now) => {
      const next = new Set(now);
      if (on) {
        // At most what an action is run on at once.
        if (next.size < MAX_CHOSEN) next.add(id);
      } else next.delete(id);
      return next;
    });
  const selecting = config.select === true;
  // Nothing to list: the frame says so, and the buttons stay on the heading row, still pressable.
  if (rows.rows.length === 0 && filters.length === 0)
    return <TableButtons buttons={buttons} props={props} />;
  const headingFor = (column: string) => {
    const one = authored.find(({ spec }) => spec.column === column);
    return one ? headingOf(one.spec, rows) : column;
  };
  const infoFor = (column: string) => rows.columns.find((one) => one.name === column);
  const filterColumns = shown.flatMap(({ spec, info }) => {
    const kind = filterKind(info);
    return filterable && kind
      ? [{ column: spec.column, heading: headingOf(spec, rows), info, kind, spec }]
      : [];
  });
  const chips = (
    <FilterChips
      filters={filters}
      headingOf={headingFor}
      infoOf={infoFor}
      formatOf={(column) =>
        moneyFormat(authored.find(({ spec }) => spec.column === column)?.spec, infoFor(column))
      }
      onRemove={(column) => setFilter(column, undefined)}
      onClear={() => setFilters([])}
      filtering={rows.filtering === true}
      count={
        rows.filtering || rows.filterProblem !== undefined
          ? undefined
          : narrowed !== rows.rows
            ? { shown: narrowed.length, of: rows.rows.length }
            : rows.total !== undefined
              ? { shown: rows.total }
              : rows.more
                ? undefined
                : { shown: rows.rows.length }
      }
    />
  );
  const noMatch = filters.length > 0 && ordered.length === 0 && !rows.filtering;
  const noMatchWords = (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span>
        {rows.filterProblem === undefined
          ? "No rows match these filters"
          : "The rows cannot be read with these filters"}
      </span>
      <Button size="small" onClick={() => setFilters([])}>
        Clear
      </Button>
    </span>
  );
  const announcer = (
    <span role="status" aria-live="polite" className="sr-only">
      {said}
    </span>
  );
  const bar =
    selecting && chosen.length > 0 ? (
      <ChosenBar
        count={chosen.length}
        note={
          rows.more
            ? `Only the ${countText(rows.rows.length)} rows shown can be selected.`
            : undefined
        }
        rows={chosenRows}
        actions={actions}
        props={props}
        onClear={() => setTicked(new Set())}
        onDone={() => setTicked(new Set())}
      />
    ) : null;
  // On a phone a table is drawn as a list: the definition says so.
  if (size.narrow) {
    return (
      <>
        <TableButtons buttons={buttons} props={props} />
        {filterColumns.length > 0 ? (
          <PhoneFilter columns={filterColumns} filters={filters} onChange={setFilter} />
        ) : null}
        {chips}
        {bar}
        {noMatch ? <p className="m-0 py-3 text-body-sm text-ink-muted">{noMatchWords}</p> : null}
        <PhoneRows
          data={{ ...rows, rows: ordered }}
          specs={shown.map(({ spec }) => spec)}
          onRow={(record) => emit("rowClick", { record })}
          pressable={pressable}
          selected={selectedRecord}
          actions={actions}
          view={props}
          groupRows={config.groupRows}
          groups={groups}
          {...(selecting ? { ticked, onTick: tick } : {})}
        />
        <ShowMore data={rows} />
      </>
    );
  }
  const most = new Map(shown.map(({ spec }) => [spec.column, largest(rows.rows, spec.column)]));
  const width = shown.length + (selecting ? 1 : 0) + (actions.length > 0 ? 1 : 0);
  /** Where a column held by the pointer lands: before the column after the marker. */
  const drop = () => {
    if (!dragging || !dropAt) return;
    const rest = order.filter((column) => column !== dragging);
    const at = rest.indexOf(dropAt.column);
    const before = dropAt.after ? rest[at + 1] : dropAt.column;
    const next = droppedColumn(order, dragging, before);
    setDragging(undefined);
    setDropAt(undefined);
    if (next.join() === order.join()) return;
    setOrder(next);
    setSaid(
      `${headingFor(dragging)} moved to column ${next.indexOf(dragging) + 1} of ${next.length}`,
    );
  };
  const pad = config.rowHeight === "compact" ? "py-1" : "py-[9px]";
  const totals = shown.some(({ spec }) => spec.total);
  const allTicked = ordered.length > 0 && chosen.length === Math.min(ordered.length, MAX_CHOSEN);
  const edge = "px-3";
  const rowOf = (row: Readonly<Record<string, unknown>>, id: string, at: number) => {
    return (
      <tr
        key={id}
        data-box-row=""
        className={`group/row border-b border-line/70 last:border-b-0 ${
          config.stripes && at % 2 === 1 ? "bg-sunken/50" : ""
        } ${pressable ? PRESSABLE : ""}`}
        // biome-ignore lint/a11y/useKeyWithClickEvents: only a row something listens to is pressed, and that one takes Enter
        {...press(pressable, () => emit("rowClick", { record: id }), selectedRecord === id, id)}
      >
        {selecting ? (
          <td className={`${edge} ${pad} align-middle`}>
            <input
              type="checkbox"
              className={CHECKBOX}
              aria-label={`Select ${String(row[shown[0]?.spec.column ?? "id"] ?? id)}`}
              checked={ticked.has(id)}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => tick(id, event.currentTarget.checked)}
            />
          </td>
        ) : null}
        {shown.map(({ spec, info }) => (
          <td
            key={spec.column}
            style={spec.width === "fixed" ? { width: "10rem", maxWidth: "10rem" } : undefined}
            className={`${edge} ${pad} align-middle ${isRight(spec, info) ? "text-right" : ""} ${
              spec.width === "fixed" ? "truncate" : ""
            } ${
              // A number, a date or a code is never broken across lines ("INV-" and "9338").
              typeof row[spec.column] === "number" ||
              info?.type === "timestamp" ||
              info?.type === "date" ||
              (typeof row[spec.column] === "string" && (row[spec.column] as string).length <= 20)
                ? "whitespace-nowrap"
                : ""
            }`}
          >
            {clamped(
              row[spec.column],
              underItsDay(config.groupRows, rows, spec.column, row[spec.column]) ??
                cellOf(spec, info, row[spec.column], rows, most.get(spec.column)),
            )}
          </td>
        ))}
        {actions.length > 0 ? (
          <td className={`${edge} ${pad} text-right align-middle whitespace-nowrap`}>
            <RowActionButtons
              actions={actions}
              row={row}
              record={id}
              props={props}
              always={false}
            />
          </td>
        ) : null}
      </tr>
    );
  };
  return (
    <>
      <TableButtons buttons={buttons} props={props} />
      {announcer}
      {chips}
      {bar}
      <RowsBox label={`${props.title ?? "Rows"} rows`}>
        {/* table-allowed: a widget's rows are drawn by its view, which the page owns; the kit's grid is for editing data */}
        <table className="w-full border-collapse text-left text-[calc(13.5px*var(--vx-type-scale,1))]">
          <thead>
            <tr>
              {selecting ? (
                <th
                  scope="col"
                  className="sticky top-0 w-8 border-b border-line bg-surface px-3 py-2"
                >
                  <input
                    type="checkbox"
                    className={CHECKBOX}
                    aria-label={rows.more ? "Select every row shown" : "Select every row"}
                    checked={allTicked}
                    onChange={(event) =>
                      setTicked(
                        event.currentTarget.checked
                          ? new Set(ordered.slice(0, MAX_CHOSEN).map(idOf))
                          : new Set(),
                      )
                    }
                  />
                </th>
              ) : null}
              {shown.map(({ spec, info }) => {
                const text = headingOf(spec, rows);
                const sorting = sortableColumn(spec, info) && !building;
                const on = sorting && sort?.column === spec.column ? sort : undefined;
                const kind = filterable ? filterKind(info) : undefined;
                const place = order.indexOf(spec.column);
                const column = spec.column;
                return (
                  <th
                    key={spec.column}
                    ref={(element) => {
                      if (element) heads.current.set(column, element);
                      else heads.current.delete(column);
                    }}
                    data-column-head={column}
                    draggable={rearrangeable ? true : undefined}
                    onDragStart={
                      rearrangeable
                        ? (event) => {
                            setDragging(column);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", column);
                          }
                        : undefined
                    }
                    onDragOver={
                      rearrangeable
                        ? (event) => {
                            if (!dragging || dragging === column) return;
                            event.preventDefault();
                            const box = event.currentTarget.getBoundingClientRect();
                            const after = event.clientX > box.left + box.width / 2;
                            if (dropAt?.column !== column || dropAt.after !== after)
                              setDropAt({ column, after });
                          }
                        : undefined
                    }
                    onDrop={
                      rearrangeable
                        ? (event) => {
                            event.preventDefault();
                            drop();
                          }
                        : undefined
                    }
                    onDragEnd={
                      rearrangeable
                        ? () => {
                            setDragging(undefined);
                            setDropAt(undefined);
                          }
                        : undefined
                    }
                    onKeyDown={
                      rearrangeable
                        ? (event) => {
                            // Alt and an arrow moves the column, as its menu's Move left and Move right do.
                            if (!event.altKey) return;
                            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                            event.preventDefault();
                            move(column, event.key === "ArrowLeft" ? -1 : 1);
                          }
                        : undefined
                    }
                    scope="col"
                    aria-sort={
                      on
                        ? on.descending
                          ? "descending"
                          : "ascending"
                        : sorting
                          ? "none"
                          : undefined
                    }
                    style={
                      spec.width === "fixed" ? { width: "10rem", maxWidth: "10rem" } : undefined
                    }
                    className={`group/head sticky top-0 border-b border-line bg-surface ${edge} py-2 text-meta font-medium whitespace-nowrap text-ink-muted ${
                      isRight(spec, info) ? "text-right" : ""
                    } ${dragging === column ? "opacity-50" : ""} ${rearrangeable ? "cursor-grab active:cursor-grabbing" : ""}`}
                  >
                    {dropAt?.column === column ? (
                      // Where the column held by the pointer will land.
                      <span
                        aria-hidden="true"
                        data-drop-marker=""
                        className={`pointer-events-none absolute inset-y-1 w-0.5 rounded-full bg-action ${
                          dropAt.after ? "right-0" : "left-0"
                        }`}
                      />
                    ) : null}
                    {building ? (
                      <button
                        type="button"
                        title="Change this column"
                        className="rounded-inner font-medium text-inherit hover:text-ink"
                        onClick={(event) => {
                          event.stopPropagation();
                          // The builder opens this column's settings: `PageView` hands it to `editing.onColumn`.
                          emit("column", { group: { column: spec.column } });
                        }}
                      >
                        {text}
                      </button>
                    ) : (
                      // One row in the flow (#789): the name and its sort mark, the ⓘ, then the
                      // controls, each with room of its own, so none is drawn over another at any
                      // width. A column on the right has its controls on its start side; the tab
                      // order stays the sort, the ⓘ, the filter, the ⋯. The console's grid
                      // (`Grid` in @volvel/ui) puts its ⓘ in the flow too, and its filters in a row
                      // of their own. A name too long for a column of fixed width is cut, whole in
                      // its title.
                      <span
                        className={`flex max-w-full items-center gap-1 ${
                          isRight(spec, info) ? "justify-end" : ""
                        }`}
                      >
                        {sorting ? (
                          <button
                            type="button"
                            title={`Sort by ${text}`}
                            className="inline-flex min-w-0 items-center gap-1 rounded-inner font-medium text-inherit hover:text-ink focus-visible:outline-2 focus-visible:outline-action"
                            onClick={() =>
                              // Ascending, then descending, then as read.
                              setSort(
                                !on
                                  ? { column: spec.column, descending: false }
                                  : on.descending
                                    ? undefined
                                    : { column: spec.column, descending: true },
                              )
                            }
                          >
                            <span className="truncate">{text}</span>
                            {on ? (
                              on.descending ? (
                                <ChevronDown aria-hidden="true" size={14} className="shrink-0" />
                              ) : (
                                <ChevronUp aria-hidden="true" size={14} className="shrink-0" />
                              )
                            ) : null}
                          </button>
                        ) : (
                          <span className="min-w-0 truncate" title={text}>
                            {text}
                          </span>
                        )}
                        {info?.description ? (
                          // What the column holds, as its table's definition says.
                          <span className="inline-flex shrink-0 font-normal normal-case">
                            <Toggletip label={`About ${text}`} title={text}>
                              {info.description}
                            </Toggletip>
                          </span>
                        ) : null}
                        {kind || rearrangeable ? (
                          <span
                            data-head-controls=""
                            className={`flex shrink-0 items-center gap-0.5 font-normal normal-case ${
                              isRight(spec, info) ? "order-first" : ""
                            }`}
                          >
                            {kind ? (
                              <HeadFilter
                                spec={spec}
                                heading={text}
                                info={info}
                                kind={kind}
                                filter={filters.find((one) => one.column === column)}
                                open={opened === column}
                                onOpen={(open) => setOpened(open ? column : undefined)}
                                anchor={{ current: heads.current.get(column) ?? null }}
                                onChange={(filter) => setFilter(column, filter)}
                              />
                            ) : null}
                            {rearrangeable ? (
                              <Menu
                                label={<Ellipsis aria-hidden="true" size={14} />}
                                ariaLabel={`${text} column`}
                                triggerClassName={HEAD_CONTROL}
                                align="end"
                                items={[
                                  {
                                    label: "Move left",
                                    keys: "Alt ←",
                                    disabled: place <= 0,
                                    onSelect: () => move(column, -1),
                                  },
                                  {
                                    label: "Move right",
                                    keys: "Alt →",
                                    disabled: place >= order.length - 1,
                                    onSelect: () => move(column, 1),
                                  },
                                  {
                                    label: "Reset columns",
                                    separated: true,
                                    disabled: kept === undefined,
                                    onSelect: reset,
                                  },
                                ]}
                              />
                            ) : null}
                          </span>
                        ) : null}
                      </span>
                    )}
                  </th>
                );
              })}
              {actions.length > 0 ? (
                <th scope="col" className="sticky top-0 border-b border-line bg-surface px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          {groups ? (
            groups.map((group) => (
              <tbody key={group.id} data-row-group={group.id}>
                <tr>
                  <th
                    scope="rowgroup"
                    colSpan={width}
                    className={`border-b border-line ${edge} pt-3 pb-1.5 text-left text-meta font-semibold text-ink-muted`}
                  >
                    <GroupHeading group={group} />
                  </th>
                </tr>
                {group.rows.map(({ row, id }, at) => rowOf(row, id, at))}
              </tbody>
            ))
          ) : noMatch ? (
            <tbody>
              <tr>
                <td colSpan={width} className={`${edge} py-6 text-center text-ink-muted`}>
                  {noMatchWords}
                </td>
              </tr>
            </tbody>
          ) : (
            <tbody>{ordered.map((row, at) => rowOf(row, rowId(row, at), at))}</tbody>
          )}
          {totals ? (
            <tfoot>
              <tr className="border-t border-line-strong font-medium">
                {selecting ? <td className={`${edge} ${pad}`} /> : null}
                {shown.map(({ spec, info }, index) => (
                  <td
                    key={spec.column}
                    className={`${edge} ${pad} align-middle ${isRight(spec, info) ? "text-right" : ""}`}
                  >
                    {spec.total ? (
                      <span className="tabular-nums">{totalOf(ordered, spec, info)}</span>
                    ) : index === 0 ? (
                      <span className="text-ink-muted">Total</span>
                    ) : null}
                  </td>
                ))}
                {actions.length > 0 ? <td /> : null}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </RowsBox>
      <ShowMore data={rows} />
    </>
  );
}
