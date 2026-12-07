/**
 * The partition grid (#529, decision 0021): models down, partitions across, newest first, each
 * cell its state in the shared words and icons (`partitionState`, POLISH-002). From a cell, open
 * its last run, or run it, or it and the models that read it, through the impact preview; select
 * a range of a model's cells (Shift with an arrow or a click) to run them as one backfill.
 *
 * One piece for every place that shows partitions (POLISH-013):
 * - a pipeline run's page, for what a backfill did (`gridOfRun`);
 * - a partitioned derived table's page, for that table's partitions (`gridOfModel`);
 * - the backfill dialog (#530), for its progress, which may pass `onRun` to take the run over.
 *
 * It is a real grid for the keyboard and screen readers: arrows move, Home and End go to a row's
 * ends, Enter opens a cell, Escape lets the choice go, and each cell is named "<model>, <partition>,
 * <state>". Its columns are virtualised, so a year of days by twenty models stays quick. Below a
 * tablet's width it is a list, each model with its partitions, and offers no run: phones show
 * status and history only (#412).
 *
 * What it keeps in the address: the cell opened (`cell`, `<first day>/<model>`) and "Only failed"
 * (`only=failed`), so a reload or a link shows the same (POLISH-006).
 */
import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import { Button, EmptyState, Notice, SideSheet } from "@volvel/ui";
import { ClockAlert, Play } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api, useLoad } from "../api.ts";
import { failureText, notify } from "../ask.tsx";
import { permissionTo, useMay } from "../kit/Can.tsx";
import { count, counted, listOf } from "../kit/format.ts";
import { FilterChips, useWide, WIDE } from "../kit/layout.tsx";
import {
  ImpactPreview,
  type ImpactTable,
  PARTITION_STATES,
  partitionSentence,
  partitionState,
} from "../kit/pipelines.tsx";
import type { Reference } from "../kit/references.tsx";
import { Code, lookUp, StatePill } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { Breakable } from "../kit/Truncate.tsx";
import { Link, useUrlParam } from "../router.tsx";
import type { ModelGraphAnswer } from "./graph.ts";
import {
  cellOf,
  columnHeading,
  FAILED_STATES,
  type Grain,
  type GridCell,
  type GridColumn,
  type GridRow,
  onlyFailed,
  partitionWords,
  spanWords,
} from "./partitions.ts";

/** A run of some partitions of a model, as a cell or a range of cells asks for it. */
export interface PartitionRunAsk {
  model: string;
  /** The first day of the oldest partition, and the last day of the newest, both included. */
  from: string;
  to: string;
  grain: Grain;
  /** How many partitions, and the words for them. */
  partitions: number;
  words: string;
  /** With every model that reads it, directly or not. */
  downstream: boolean;
}

/** A cell's width, in pixels: the icon and room around it, and a day's number in its heading. */
const CELL = 36;
/** The models' column, in pixels: room for a path of a few folders, which breaks where it must. */
const MODEL = 224;

/** "Inputs changed since its last run" (decision 0021 §6, the owner): said of a model, never of a cell. */
export function InputsChanged({ inputs }: { inputs: readonly string[] }) {
  if (inputs.length === 0) return null;
  return (
    <span
      data-inputs-changed=""
      className="inline-flex min-w-0 items-start gap-1.5 text-meta text-attention"
    >
      <ClockAlert aria-hidden="true" size={14} className="mt-[3px] shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        Inputs changed since its last run: {listOf([...inputs])}
      </span>
    </span>
  );
}

/** What each cell's icon means: the states a cell is drawn in, each with its word. */
export function PartitionLegend() {
  return (
    <ul
      aria-label="What each cell means"
      className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-meta"
    >
      {PARTITION_STATES.map((state) => (
        <li key={state}>
          <StatePill state={state} />
        </li>
      ))}
    </ul>
  );
}

export function PartitionGrid({
  label,
  grain,
  columns: all,
  rows: allRows,
  root,
  link,
  heading,
  onRun,
  runHref,
  empty,
}: {
  /** The grid's name for a screen reader: "Partitions of sales/daily". */
  label: string;
  grain: Grain;
  /** Newest first. */
  columns: readonly GridColumn[];
  rows: readonly GridRow[];
  /** The workspace's API address, for a run and the impact preview. */
  root: string;
  /** The workspace's console address, for links to runs. */
  link: string;
  /** Above the grid, beside its filter: a page's name and its arrows. */
  heading?: ReactNode;
  /**
   * Starts a run of the partitions asked for. Left out, the grid asks with its own sheet, which
   * says first what the run changes (POLISH-010).
   */
  onRun?: ((ask: PartitionRunAsk) => void) | undefined;
  /** Said in place of the grid when it has no column at all. */
  empty?: ReactNode;
  /** Where a cell's run opens. Left out, its model run's page. */
  runHref?: ((cell: GridCell) => string) | undefined;
}) {
  const hrefOf = (cell: GridCell) =>
    runHref?.(cell) ?? `${link}/pipeline-runs/${cell.pipelineRunId}/models/${cell.modelRunId}`;
  const wide = useWide(WIDE.rail);
  const [only, setOnly] = useUrlParam<"all" | "failed">("only", "all");
  const [opened, setOpened] = useUrlParam("cell");
  const [asked, setAsked] = useState<PartitionRunAsk>();
  const failedCount = useMemo(
    () =>
      allRows.reduce(
        (sum, row) =>
          sum + [...row.cells.values()].filter((cell) => FAILED_STATES.has(cell.state)).length,
        0,
      ),
    [allRows],
  );
  const shown = useMemo(
    () =>
      only === "failed" ? onlyFailed(all, allRows) : { columns: [...all], rows: [...allRows] },
    [only, all, allRows],
  );
  const open = cellOf(opened);
  const run = onRun ?? setAsked;

  if (all.length === 0) {
    return <>{empty ?? <EmptyState title="No partitions to show" />}</>;
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {heading ?? <span />}
        <FilterChips<"all" | "failed">
          label="Which partitions"
          value={only}
          onChange={(next) => setOnly(next === "all" ? undefined : next)}
          options={[
            { value: "all", label: "All" },
            { value: "failed", label: "Only failed", count: failedCount },
          ]}
        />
      </div>
      {shown.rows.length === 0 ? (
        <EmptyState
          title="Nothing failed here"
          action={<Button onClick={() => setOnly(undefined)}>Show every partition</Button>}
        >
          No run failed, failed its tests or was blocked for these partitions.
        </EmptyState>
      ) : wide ? (
        <CellGrid
          label={label}
          grain={grain}
          columns={shown.columns}
          rows={shown.rows}
          opened={open}
          onOpen={(cell) => setOpened(cell ? `${cell.starts}/${cell.model}` : undefined)}
          details={(chosen) => (
            <CellDetails
              root={root}
              hrefOf={hrefOf}
              grain={grain}
              chosen={chosen}
              onRun={run}
              onClose={() => setOpened(undefined)}
            />
          )}
        />
      ) : (
        <PartitionList grain={grain} columns={shown.columns} rows={shown.rows} hrefOf={hrefOf} />
      )}
      <PartitionLegend />
      {onRun ? null : (
        <PartitionRunSheet
          root={root}
          link={link}
          ask={asked}
          onClose={() => setAsked(undefined)}
        />
      )}
    </div>
  );
}

/** What the grid has chosen: one model's cells, from one column to another, and the one opened. */
interface Chosen {
  row: GridRow;
  /** Oldest first. */
  columns: GridColumn[];
  /** The cell opened: the last one chosen. */
  column: GridColumn;
  cell: GridCell | undefined;
}

/** The grid itself, from a tablet's width up. */
function CellGrid({
  label,
  grain,
  columns,
  rows,
  opened,
  onOpen,
  details,
}: {
  label: string;
  grain: Grain;
  columns: readonly GridColumn[];
  rows: readonly GridRow[];
  opened: { starts: string; model: string } | undefined;
  onOpen: (cell: { starts: string; model: string } | undefined) => void;
  details: (chosen: Chosen) => ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const openedAt = opened
    ? {
        row: rows.findIndex((row) => row.model === opened.model),
        col: columns.findIndex((column) => column.starts === opened.starts),
      }
    : undefined;
  const found = openedAt && openedAt.row >= 0 && openedAt.col >= 0 ? openedAt : undefined;
  // The cell the keyboard is on, and where a range chosen with Shift started.
  const [active, setActive] = useState(found ?? { row: 0, col: 0 });
  const [anchor, setAnchor] = useState<number | undefined>(found?.col);
  const at = {
    row: Math.min(active.row, rows.length - 1),
    col: Math.min(active.col, columns.length - 1),
  };
  // A cell opened from the address, or by a link, is the one the keyboard is on.
  const openedKey = found ? `${found.row}:${found.col}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the cell opened, by its place
  useEffect(() => {
    if (found) setActive(found);
  }, [openedKey]);

  const keep = useRef(at.col);
  keep.current = at.col;
  const virtualizer = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => CELL,
    overscan: 12,
    // The cell the keyboard is on is always drawn, so Tab finds it, wherever the grid is scrolled.
    rangeExtractor: (range) => {
      const shown = new Set<number>();
      for (
        let index = Math.max(0, range.startIndex - range.overscan);
        index <= Math.min(range.count - 1, range.endIndex + range.overscan);
        index++
      ) {
        shown.add(index);
      }
      if (keep.current < range.count) shown.add(keep.current);
      return [...shown].sort((a, b) => a - b);
    },
    // A grid in a page that is not drawn yet (a test's page) still draws its first cells.
    initialRect: { width: 1024, height: 0 },
    observeElementRect: (instance, report) =>
      observeElementRect(instance, (rect) =>
        report(rect.width > 0 ? rect : { width: 1024, height: rect.height }),
      ),
  });

  const focusCell = useCallback(
    (row: number, col: number) => {
      virtualizer.scrollToIndex(col, { align: "auto" });
      const find = () =>
        scroller.current?.querySelector<HTMLElement>(`[data-cell="${row}:${col}"]`);
      // A cell drawn already takes the focus at once; one scrolled into view, once it is drawn.
      const drawn = find();
      if (drawn) drawn.focus();
      else requestAnimationFrame(() => find()?.focus());
    },
    [virtualizer],
  );

  // The range chosen: from where Shift started to the cell the keyboard is on, in its row.
  const range =
    anchor !== undefined && found && found.row === at.row
      ? { from: Math.min(anchor, at.col), to: Math.max(anchor, at.col) }
      : found
        ? { from: found.col, to: found.col }
        : undefined;

  const openCell = (row: number, col: number, extend: boolean) => {
    const target = rows[row];
    const column = columns[col];
    if (!target || !column) return;
    setActive({ row, col });
    if (!extend || anchor === undefined || found?.row !== row) setAnchor(col);
    onOpen({ starts: column.starts, model: target.model });
  };

  const go = (row: number, col: number, extend: boolean) => {
    const r = Math.max(0, Math.min(rows.length - 1, row));
    const c = Math.max(0, Math.min(columns.length - 1, col));
    setActive({ row: r, col: c });
    focusCell(r, c);
    // Shift with an arrow chooses a range in the row: it opens the cell it reaches.
    if (extend && r === at.row) {
      const target = rows[r];
      const column = columns[c];
      if (anchor === undefined || found?.row !== r) setAnchor(at.col);
      if (target && column) onOpen({ starts: column.starts, model: target.model });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    const extend = event.shiftKey;
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        return go(at.row, at.col - 1, extend);
      case "ArrowRight":
        event.preventDefault();
        return go(at.row, at.col + 1, extend);
      case "ArrowUp":
        event.preventDefault();
        return go(at.row - 1, at.col, false);
      case "ArrowDown":
        event.preventDefault();
        return go(at.row + 1, at.col, false);
      case "Home":
        event.preventDefault();
        return go(event.ctrlKey ? 0 : at.row, 0, extend);
      case "End":
        event.preventDefault();
        return go(event.ctrlKey ? rows.length - 1 : at.row, columns.length - 1, extend);
      case "Enter":
      case " ":
        if (!(event.target as HTMLElement).dataset.cell) return;
        event.preventDefault();
        return openCell(at.row, at.col, extend);
      case "Escape":
        if (!found) return;
        event.preventDefault();
        setAnchor(undefined);
        return onOpen(undefined);
    }
  };

  const total = virtualizer.getTotalSize();
  const items = virtualizer.getVirtualItems();
  const chosenRow = found ? rows[found.row] : undefined;
  const chosen: Chosen | undefined =
    found && chosenRow && range
      ? {
          row: chosenRow,
          columns: columns.slice(range.from, range.to + 1).reverse(),
          column: columns[found.col] as GridColumn,
          cell: chosenRow.cells.get((columns[found.col] as GridColumn).starts),
        }
      : undefined;

  // The columns not drawn take their room in a cell before and after the ones drawn, so the
  // table's layout holds them where the virtualiser placed them.
  const before = items[0]?.start ?? 0;
  const after = Math.max(0, total - (items[items.length - 1]?.end ?? 0));
  const spacer = (width: number) =>
    width > 0 ? <td aria-hidden="true" className="p-0" style={{ width }} /> : null;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {/* The one scroller of the grid: across, for the partitions. Rows are never cut. */}
      <div ref={scroller} className="min-w-0 overflow-x-auto rounded-panel border border-line">
        {/* table-allowed: a grid of cells to move through by key, not a list to read */}
        <table
          // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a grid of cells moved through by key, as the date picker's days are
          role="grid"
          aria-label={label}
          aria-rowcount={rows.length + 1}
          aria-colcount={columns.length + 1}
          aria-multiselectable="true"
          data-partition-grid=""
          onKeyDown={onKeyDown}
          className="table-fixed border-separate border-spacing-0"
          style={{ width: MODEL + total }}
        >
          <thead>
            <tr aria-rowindex={1}>
              <th
                scope="col"
                aria-colindex={1}
                className="sticky left-0 layer-sticky bg-canvas px-3 pb-1.5 text-start align-bottom font-normal text-meta text-ink-subtle"
                style={{ width: MODEL }}
              >
                Model
              </th>
              {spacer(before)}
              {items.map((item) => {
                const column = columns[item.index] as GridColumn;
                const heading = columnHeading(column, grain);
                // A week's month and a month's year are said where they change, and on the
                // first column drawn; a day's weekday on each.
                const newer = columns[item.index - 1];
                const over =
                  grain === "day" ||
                  item.index === items[0]?.index ||
                  !newer ||
                  columnHeading(newer, grain).over !== heading.over
                    ? heading.over
                    : "";
                return (
                  <th
                    key={column.starts}
                    scope="col"
                    aria-colindex={item.index + 2}
                    aria-label={partitionWords(column, grain)}
                    title={partitionWords(column, grain)}
                    className="h-11 p-0 pb-1 align-bottom font-normal text-meta leading-tight"
                    style={{ width: CELL }}
                  >
                    <span aria-hidden="true" className="block min-h-[1lh] text-ink-subtle">
                      {over}
                    </span>
                    <span
                      aria-hidden="true"
                      className="block font-mono text-ink-muted tabular-nums"
                    >
                      {heading.under}
                    </span>
                  </th>
                );
              })}
              {spacer(after)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={row.model} aria-rowindex={r + 2}>
                <th
                  scope="row"
                  aria-colindex={1}
                  className="sticky left-0 layer-sticky border-line border-t bg-canvas px-3 py-1.5 text-start font-normal"
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-mono text-code [overflow-wrap:anywhere]">
                      <Breakable>{row.model}</Breakable>
                    </span>
                    {row.inputsChanged ? <InputsChanged inputs={row.inputsChanged} /> : null}
                  </span>
                </th>
                {spacer(before)}
                {items.map((item) => {
                  const column = columns[item.index] as GridColumn;
                  return (
                    <Cell
                      key={column.starts}
                      model={row.model}
                      words={partitionWords(column, grain)}
                      cell={row.cells.get(column.starts)}
                      at={`${r}:${item.index}`}
                      colIndex={item.index + 2}
                      active={at.row === r && at.col === item.index}
                      chosen={
                        found?.row === r &&
                        range !== undefined &&
                        item.index >= range.from &&
                        item.index <= range.to
                      }
                      opened={found?.row === r && found.col === item.index}
                      onClick={(extend) => openCell(r, item.index, extend)}
                    />
                  );
                })}
                {spacer(after)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {chosen ? details(chosen) : null}
    </div>
  );
}

/** A cell's ground, in its state's tone. */
const GROUNDS: Record<string, string> = {
  danger: "bg-danger-soft",
  success: "bg-success-soft",
  attention: "bg-attention-soft",
  action: "bg-action-soft",
};

/** One cell: the state's icon in its tone, on its tone's ground, named in words. */
function Cell({
  model,
  words,
  cell,
  at,
  colIndex,
  active,
  chosen,
  opened,
  onClick,
}: {
  model: string;
  words: string;
  cell: GridCell | undefined;
  at: string;
  colIndex: number;
  active: boolean;
  chosen: boolean;
  opened: boolean;
  onClick: (extend: boolean) => void;
}) {
  const state = cell ? partitionState(cell.state) : undefined;
  const [word, Icon, tone] = state ? lookUp(state) : ["Not in this run", null, "text-ink-subtle"];
  const ground = GROUNDS[/text-(danger|success|attention|action)\b/.exec(tone)?.[1] ?? ""] ?? "";
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the grid takes its cells' keys (Enter opens one)
    <td
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a cell of the grid, focused by its roving tabIndex
      role="gridcell"
      aria-colindex={colIndex}
      aria-label={`${model}, ${words}, ${word}`}
      aria-selected={chosen}
      data-cell={at}
      data-state={cell?.state ?? "none"}
      tabIndex={active ? 0 : -1}
      title={`${words}: ${word}`}
      onClick={(event) => onClick(event.shiftKey)}
      className="cursor-pointer border-line border-t p-0.5"
      // The focus ring every control has, drawn inside the cell so it does not cover its neighbours.
      style={{ width: CELL, outlineOffset: -2 }}
    >
      <span
        className={`mx-auto flex size-8 items-center justify-center rounded-inner ${ground} ${chosen ? "ring-1 ring-action" : ""} ${opened ? "ring-2 ring-action" : ""}`}
      >
        {Icon ? (
          <Icon
            aria-hidden="true"
            size={16}
            className={`${tone} ${state === "running" ? "animate-spin-slow" : ""}`}
          />
        ) : null}
      </span>
    </td>
  );
}

/** The cell opened, or the range chosen: its state, what it means, its run, and running it. */
function CellDetails({
  root,
  hrefOf,
  grain,
  chosen,
  onRun,
  onClose,
}: {
  root: string;
  hrefOf: (cell: GridCell) => string;
  grain: Grain;
  chosen: Chosen;
  onRun: (ask: PartitionRunAsk) => void;
  onClose: () => void;
}) {
  const may = useMay(root, "model_run:write");
  const mayRun = may("model_run:write");
  const { row, column, cell, columns } = chosen;
  const first = columns[0] as GridColumn;
  const last = columns[columns.length - 1] as GridColumn;
  const many = columns.length > 1;
  const span: GridColumn = { starts: first.starts, last: last.last };
  const words = many
    ? `${counted(columns.length, "partition")}, ${spanWords(span)}`
    : partitionWords(column, grain);
  const ask = (downstream: boolean): PartitionRunAsk => ({
    model: row.model,
    from: span.starts,
    to: span.last,
    grain,
    partitions: columns.length,
    words,
    downstream,
  });
  const state = cell?.state;
  const states = many
    ? [
        ...columns
          .map((one) => row.cells.get(one.starts)?.state)
          .reduce((all, one) => {
            if (one) all.set(one, (all.get(one) ?? 0) + 1);
            return all;
          }, new Map<string, number>()),
      ]
    : [];
  return (
    <section
      aria-label={`${row.model}, ${words}`}
      data-partition-details=""
      className="flex min-w-0 flex-col gap-2 rounded-panel border border-line p-3"
    >
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
          <Code wrap>{row.model}</Code>, {words}
        </span>
        <Button size="small" onClick={onClose}>
          Close
        </Button>
      </div>
      {many ? (
        <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
          {states.map(([one, n]) => (
            <li key={one}>
              <StatePill state={partitionState(one)} detail={count(n)} />
            </li>
          ))}
        </ul>
      ) : state ? (
        <StatePill state={partitionState(state)} detail={partitionSentence(state)} />
      ) : (
        <span className="text-ink-muted">This run did not run it.</span>
      )}
      {!many && cell ? (
        <dl className="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-body-sm">
          {typeof cell.rows === "number" ? (
            <>
              <dt className="text-ink-subtle">Rows</dt>
              <dd className="m-0 tabular-nums">{count(cell.rows)}</dd>
            </>
          ) : null}
          {cell.succeededAt ? (
            <>
              <dt className="text-ink-subtle">Last succeeded</dt>
              <dd className="m-0">
                <Time value={cell.succeededAt} mode="ago" />
              </dd>
            </>
          ) : null}
          {cell.finishedAt ? (
            <>
              <dt className="text-ink-subtle">Last run ended</dt>
              <dd className="m-0">
                <Time value={cell.finishedAt} mode="ago" />
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}
      {many ? null : (
        <p className="m-0 text-meta text-ink-muted">
          Shift with an arrow, or a click, chooses more of this model's partitions to run at once.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!many && cell?.modelRunId && cell.pipelineRunId ? (
          <Link
            to={hrefOf(cell)}
            className="inline-flex h-8 items-center rounded-control border border-line px-3 text-meta hover:bg-surface"
          >
            Open its last run
          </Link>
        ) : null}
        <Button
          size="small"
          variant="primary"
          disabled={!mayRun}
          {...(mayRun ? {} : { tooltip: MAY_NOT_RUN })}
          onClick={() => onRun(ask(false))}
        >
          <Play aria-hidden="true" size={14} />
          {many ? `Run these ${count(columns.length)} partitions…` : "Run it…"}
        </Button>
        <Button
          size="small"
          disabled={!mayRun}
          {...(mayRun ? {} : { tooltip: MAY_NOT_RUN })}
          onClick={() => onRun(ask(true))}
        >
          {many ? "Run these and what reads it…" : "Run it and what reads it…"}
        </Button>
        {mayRun ? null : <span className="text-meta text-ink-muted">{MAY_NOT_RUN}</span>}
      </div>
    </section>
  );
}

const MAY_NOT_RUN = `Running a model takes ${permissionTo("model_run:write")} in this workspace. Ask whoever manages roles in this tenant.`;

/** A phone's form: each model with its partitions in a list, newest first. Status and history only. */
function PartitionList({
  grain,
  columns,
  rows,
  hrefOf,
}: {
  grain: Grain;
  columns: readonly GridColumn[];
  rows: readonly GridRow[];
  hrefOf: (cell: GridCell) => string;
}) {
  return (
    <div data-partition-list="" className="flex min-w-0 flex-col gap-4">
      {rows.map((row) => {
        const tally = new Map<string, number>();
        for (const column of columns) {
          const state = row.cells.get(column.starts)?.state;
          if (state) tally.set(state, (tally.get(state) ?? 0) + 1);
        }
        return (
          <section key={row.model} aria-label={row.model} className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="font-mono text-code [overflow-wrap:anywhere]">
                <Breakable>{row.model}</Breakable>
              </span>
              {row.inputsChanged ? <InputsChanged inputs={row.inputsChanged} /> : null}
              <ul
                aria-label={`How the partitions of ${row.model} stand`}
                className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-meta"
              >
                {[...tally].map(([state, n]) => (
                  <li key={state}>
                    <StatePill state={partitionState(state)} detail={count(n)} />
                  </li>
                ))}
              </ul>
            </div>
            <ul
              aria-label={`Partitions of ${row.model}`}
              className="m-0 flex list-none flex-col divide-y divide-line rounded-panel border border-line p-0"
            >
              {columns.map((column) => {
                const cell = row.cells.get(column.starts);
                return (
                  <li
                    key={column.starts}
                    data-state={cell?.state ?? "none"}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2"
                  >
                    <span className="min-w-0">{partitionWords(column, grain)}</span>
                    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      {cell ? (
                        <StatePill state={partitionState(cell.state)} />
                      ) : (
                        <span className="text-ink-subtle">Not in this run</span>
                      )}
                      {cell?.modelRunId && cell.pipelineRunId ? (
                        <Link
                          to={hrefOf(cell)}
                          className="text-meta"
                          aria-label={`Open the last run of ${row.model}, ${partitionWords(column, grain)}`}
                        >
                          Its run
                        </Link>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** Every model that reads `from`, directly or not, in the order they run. */
function downstreamOf(graph: ModelGraphAnswer, from: string): string[] {
  const seen = new Set<string>();
  const next = [from];
  while (next.length > 0) {
    const at = next.shift() as string;
    for (const edge of graph.edges) {
      if (edge.from !== at || edge.draft || seen.has(edge.to)) continue;
      seen.add(edge.to);
      next.push(edge.to);
    }
  }
  seen.delete(from);
  return graph.order.filter((path) => seen.has(path));
}

/**
 * Running some partitions: what the run changes first (POLISH-010), then Run. A run of a range of
 * partitions is a backfill of it (decision 0021 §3): each partition, oldest first, read again and
 * written whole; with what reads it, those models after it.
 */
export function PartitionRunSheet({
  root,
  link,
  ask,
  onClose,
}: {
  root: string;
  link: string;
  ask: PartitionRunAsk | undefined;
  onClose: () => void;
}) {
  const may = useMay(root, "model_run:write");
  const mayRun = may("model_run:write");
  const graph = useLoad<ModelGraphAnswer>(ask?.downstream ? `${root}/models/graph` : null);
  const references = useLoad<{ items: Reference[] }>(ask ? `${root}/references?kind=table` : null);
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string>();
  // A new ask starts clean.
  const key = ask ? `${ask.model}|${ask.from}|${ask.to}|${ask.downstream}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is refused belongs to one ask
  useEffect(() => setRefused(undefined), [key]);

  const tables = useMemo((): ImpactTable[] | undefined => {
    if (!ask || !references.data || (ask.downstream && !graph.data)) return undefined;
    const items = references.data.items;
    const paths = [
      ask.model,
      ...(ask.downstream && graph.data ? downstreamOf(graph.data, ask.model) : []),
    ];
    const readsIt = (path: string) =>
      (graph.data?.edges ?? [])
        .filter((edge) => edge.from === path && !edge.draft)
        .map((edge) => ({ kind: "model", path: edge.to, how: "reads it in its SELECT" }));
    return paths.map((path) => ({
      path,
      builtBy: path,
      fromScratch: false,
      about:
        path === ask.model
          ? ask.partitions === 1
            ? `Runs ${ask.words} again: the partition is read again and written whole. Readers see its rows as they were until the run ends.`
            : `Runs ${ask.words}, oldest first, one after another: each partition is read again and written whole. Readers see its rows as they were until its run ends.`
          : "Runs the same partitions after it if it reads new rows by a date or a time, or else once, after the last.",
      readers: [
        ...(ask.downstream ? readsIt(path) : []),
        ...items
          .filter((one) => one.target.name === path && (one.by.kind !== "model" || !ask.downstream))
          .map((one) => ({
            kind: one.by.kind,
            path: one.by.path,
            how: one.how,
            ...(one.draft ? { draft: true } : {}),
          })),
      ],
    }));
  }, [ask, references.data, graph.data]);

  const start = async () => {
    if (!ask) return;
    setStarting(true);
    setRefused(undefined);
    try {
      const { pipelineRun } = await api.post<{ pipelineRun: { id: string } }>(
        `${root}/models/run`,
        {
          model: ask.model,
          range: { from: ask.from, to: ask.to },
          slice: ask.grain,
          ...(ask.downstream ? { downstream: true } : {}),
        },
      );
      onClose();
      notify.success(`Started a run of ${ask.model}, ${ask.words}.`, {
        link: { label: "Open the run", href: `${link}/pipeline-runs/${pipelineRun.id}` },
      });
    } catch (caught) {
      // Said where the person is looking, not in a toast behind the sheet.
      setRefused(failureText(caught));
    } finally {
      setStarting(false);
    }
  };

  const error = references.error ?? graph.error;
  return (
    <SideSheet
      open={ask !== undefined}
      onClose={onClose}
      title={ask?.downstream ? "Run these partitions and what reads them" : "Run these partitions"}
      size="wide"
      footer={
        <div className="flex flex-col gap-2">
          {refused ? <Notice tone="danger">{refused}</Notice> : null}
          {mayRun ? null : <p className="m-0 text-meta text-ink-muted">{MAY_NOT_RUN}</p>}
          <span className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={!mayRun || starting} onClick={() => void start()}>
              <Play size={14} aria-hidden />
              {starting ? "Starting…" : "Run"}
            </Button>
            <Button onClick={onClose}>Close</Button>
          </span>
        </div>
      }
    >
      {ask ? (
        <div className="flex min-w-0 flex-col gap-3">
          <p className="m-0">
            <Code wrap>{ask.model}</Code>, {ask.words}.
          </p>
          <ImpactPreview
            action={ask.downstream ? "run_downstream" : "run"}
            tables={tables}
            error={error ? error.message : undefined}
            onRetry={() => {
              void references.reload();
              void graph.reload();
            }}
            link={link}
          />
        </div>
      ) : null}
    </SideSheet>
  );
}
