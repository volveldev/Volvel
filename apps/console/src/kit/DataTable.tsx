import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import {
  Button,
  EmptyState,
  iconClassesOf,
  Menu,
  type MenuItem,
  SelectAll,
  Skeleton,
  selectionState,
} from "@volvel/ui";
import { MoreHorizontal, Rows3 } from "lucide-react";
import {
  type CSSProperties,
  createContext,
  isValidElement,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isRefused } from "../api.ts";
import { usePreference } from "../prefs.ts";
import { useRestoredScroll } from "../router.tsx";
import {
  drawnWidths,
  headingMinimum,
  longestWord,
  MAX_COLUMN,
  MIN_COLUMN,
  naturalWidth,
  overrun,
  ResetWidths,
  ResizeHandle,
  useKeptWidths,
  usePinnedResize,
} from "./columnWidths.tsx";
import { isTyping, singleKeysOn } from "./keys.ts";
import { ErrorState, useDelayed } from "./LoadState.tsx";
import { SidewaysScroll } from "./SidewaysScroll.tsx";
import { Breakable, fullOnHover } from "./Truncate.tsx";

/**
 * The one list: rows of like things, scannable, sortable, selectable, opened by
 * pointer or keyboard alike (08 §3.6). Every collection in the console is drawn
 * by it, so a list is learned once.
 */

export interface DataColumn<Row> {
  /** Unique within the table; the header text when `header` is not a string. */
  key?: string;
  header: string;
  cell: (row: Row) => ReactNode;
  /**
   * Which widths show it: 1 always, 2 from a tablet up, 3 on a wide screen.
   * On a phone a row keeps only what says what it is and its state.
   */
  priority?: 1 | 2 | 3;
  align?: "start" | "end";
  /** A width class, such as `w-40`, for columns whose content has a known size. */
  width?: string;
  /**
   * The width under a breakpoint, such as `max-lg:w-24`, for a column whose content is drawn
   * narrower there (a log's time, its day over its hour). Without it a phone's columns share the
   * row (`max-sm:w-auto`).
   */
  narrowWidth?: string;
  /**
   * A path or a name that must stay readable: the column keeps 14rem at every width, and the
   * table scrolls sideways before it is squeezed to a few characters. `"tablet"` keeps it from a
   * tablet up only, where a phone needs the room for the state beside it; either way the tiers of
   * columns count its 14rem, so the columns shown fit beside it (#494). A `width` given too is
   * added, for a wider screen.
   */
  wide?: boolean | "tablet";
  /**
   * Long values end in an ellipsis rather than wrapping the row, with the
   * whole value on hover. For a path or a name, put `Truncate mode="middle"`
   * in the cell instead, so its last part stays.
   */
  truncate?: boolean;
  /** The sort key the server or caller understands; the header becomes a sort button. */
  sort?: string;
}

export interface EmptyContent {
  title: string;
  text?: ReactNode;
  action?: ReactNode;
}
const isEmptyContent = (value: unknown): value is EmptyContent =>
  typeof value === "object" &&
  value !== null &&
  !isValidElement(value) &&
  typeof (value as { title?: unknown }).title === "string";

export type SortState = { key: string; dir: "asc" | "desc" } | undefined;
export type Density = "compact" | "standard" | "comfortable";

/** A cell that is a bare address or path may break after its @, dots and slashes, not in the middle of a word. */
const breakable = (cell: ReactNode): ReactNode =>
  typeof cell === "string" && /[@.\-_/]./.test(cell) ? <Breakable>{cell}</Breakable> : cell;

const SHOWN = { 1: "", 2: "hidden sm:table-cell", 3: "hidden lg:table-cell" } as const;
/**
 * Beside an inspector the list has a third less room: its second tier of columns waits for a wide
 * screen and its third for a wider one, so its last column (the actions) is not under the panel.
 */
const SHOWN_BESIDE = { 1: "", 2: "hidden xl:table-cell", 3: "hidden 2xl:table-cell" } as const;
/** The width, in rem, that each tier of columns needs: 7 for a column, 14 for a `wide` one, and the check and actions columns. */
export function tableMinimums<Row>(
  columns: DataColumn<Row>[],
  extras: { checking: boolean; actions: boolean; fits?: Record<string, number> },
): [number, number, number] {
  return ([1, 2, 3] as const).map((level) => {
    const shown = columns.filter((column) => (column.priority ?? 1) <= level);
    // A column as wide as what it holds (a row's actions, #876) needs that, in rem.
    const fitted = shown.reduce((sum, column) => sum + (extras.fits?.[columnKey(column)] ?? 0), 0);
    const units = shown
      .filter((column) => extras.fits?.[columnKey(column)] === undefined)
      .reduce((sum, column) => sum + (column.wide ? 2 : 1), 0);
    return units * 7 + fitted + (extras.checking ? 2.5 : 0) + (extras.actions ? 3 : 0);
  }) as [number, number, number];
}

/**
 * The highest tier of columns whose minimum fits the room the table has. Tiers are chosen by the
 * width of the table's own box and not the window's: a list under a navigation rail or beside an
 * inspector has less room than its window, and a column that does not fit is dropped, never left
 * to be cut at the box's edge or to push the actions out of reach.
 */
export function fittingTier(room: number, minimums: readonly number[], rem = 16): 1 | 2 | 3 {
  if ((minimums[2] ?? 0) * rem <= room) return 3;
  if ((minimums[1] ?? 0) * rem <= room) return 2;
  return 1;
}

/**
 * A value cut in its middle (`Truncate mode="middle"`) is shown whole, wrapping, while its cell or
 * the link in it has the focus: the keyboard's hover (#735).
 */
const WHOLE_ON_FOCUS =
  "[&:focus-within_[data-full]]:whitespace-normal [&:focus-within_[data-full]>.sr-only]:not-sr-only [&:focus-within_[data-full]>[aria-hidden]]:hidden";

const PAD: Record<Density, string> = { compact: "py-0.5", standard: "py-2", comfortable: "py-3" };
/** Row heights the virtual list estimates with, matching the paddings above. */
const HEIGHT: Record<Density, number> = { compact: 28, standard: 36, comfortable: 44 };
/** Rows are drawn only near the view once a list holds more than this many. */
const VIRTUAL_AFTER = 200;
/** What a column that is cut or wraps gets, in rem, where a table of facts scrolls sideways. */
const SIDEWAYS_COLUMN = 10;

export const columnKey = <Row,>(column: DataColumn<Row>) => column.key ?? column.header;

/** The room a column's width class asks for, in pixels, when it names one (`w-40`, `w-[14rem]`). */
export function classWidth<Row>(column: DataColumn<Row>, rem = 16): number | undefined {
  if (column.wide === true) return 14 * rem;
  const named = column.width?.match(/(?:^|\s)w-(\d+(?:\.\d+)?)(?:\s|$)/);
  if (named) return Number(named[1]) * (rem / 4);
  const exact = column.width?.match(/(?:^|\s)w-\[(\d+(?:\.\d+)?)(rem|px)\](?:\s|$)/);
  if (exact) return Number(exact[1]) * (exact[2] === "rem" ? rem : 1);
  return undefined;
}

/**
 * Widths for the columns nobody set, from what they hold (#735): each gets what its widest value
 * needs on one line, and room to spare is shared the same way, so an empty column does not take
 * the room a path needs. When they need more
 * than there is, the room is shared by what each needs, and a column whose share is under its
 * heading keeps its heading: the others share what is left, so the sum is never more than the
 * room. When the headings alone need more, nothing is set, and the table lays itself out.
 */
export function contentWidths(
  wants: readonly { key: string; natural: number; min: number }[],
  room: number,
): Record<string, number> {
  const total = wants.reduce((sum, one) => sum + one.natural, 0);
  // Room to spare is shared by what each needs: a table whose every column has a width gives what
  // is left to whichever it likes (a column of check boxes, say), and draws it there.
  if (total <= room) {
    return Object.fromEntries(
      wants.map((one) => [one.key, total > 0 ? Math.floor((one.natural * room) / total) : 0]),
    );
  }
  if (wants.reduce((sum, one) => sum + one.min, 0) > room) return {};
  const pinned = new Set<string>();
  for (;;) {
    const left = room - wants.reduce((sum, one) => sum + (pinned.has(one.key) ? one.min : 0), 0);
    const free = wants.filter((one) => !pinned.has(one.key));
    const need = free.reduce((sum, one) => sum + one.natural, 0);
    const under = free.filter((one) => (one.natural * left) / need < one.min);
    if (under.length === 0) {
      return Object.fromEntries(
        wants.map((one) => [
          one.key,
          pinned.has(one.key) ? one.min : Math.floor((one.natural * left) / need),
        ]),
      );
    }
    for (const one of under) pinned.add(one.key);
  }
}

const DENSITIES: Density[] = ["compact", "standard", "comfortable"];

/** A table's density, kept per table with the member's other settings. */
export function useDensity(id: string, fallback: Density = "standard") {
  const [kept, keep] = usePreference<string>(`density:${id}`, fallback);
  const density = DENSITIES.includes(kept as Density) ? (kept as Density) : fallback;
  const change = useCallback((next: Density) => keep(next), [keep]);
  return [density, change] as const;
}

/** The next sort for a header press: ascending, then descending, then none. */
export function nextSort(current: SortState, key: string): SortState {
  if (current?.key !== key) return { key, dir: "asc" };
  if (current.dir === "asc") return { key, dir: "desc" };
  return undefined;
}

export interface DataTableProps<Row> {
  /** Names the list for screen readers. */
  label: string;
  /** An inspector is drawn beside the list, so it has less room: fewer columns at each width. */
  beside?: boolean;
  columns: DataColumn<Row>[];
  rows: Row[] | undefined;
  rowKey: (row: Row) => string;
  /**
   * `interactive` rows open something and move by arrow keys (the default);
   * `static` is a plain reference table; `inset` sits inside a panel and shows
   * at most ten rows before "Show all".
   */
  variant?: "interactive" | "static" | "inset" | undefined;
  /** Keeps scroll for this table; pass the same id to `useDensity`. */
  id?: string | undefined;
  /** From `useDensity`, shared with the toolbar's `DensityMenu`. */
  density?: Density | undefined;
  /** Fills its container and scrolls on its own, so opening a row never loses the place. */
  fill?: boolean | undefined;
  /** The open row, mirrored in the address by the screen. */
  selected?: string | undefined;
  onOpen?: ((row: Row) => void) | undefined;
  /** Where a row leads, for ⌘↵ and a middle click to open it in a new tab. */
  href?: ((row: Row) => string | undefined) | undefined;
  /** Checked rows, for batch actions. Giving it adds a checkbox column. */
  checked?: ReadonlySet<string> | undefined;
  onCheck?: ((keys: Set<string>) => void) | undefined;
  /** Shown in place of the column header while any row is checked. */
  batch?: ((keys: Set<string>) => ReactNode) | undefined;
  sort?: SortState | undefined;
  onSort?: ((sort: SortState) => void) | undefined;
  /** The columns to show, by key, in order: the first column is always shown. All when absent. */
  columnsShown?: string[] | undefined;
  /** The row's "⋯" menu. */
  actions?: ((row: Row) => MenuItem[]) | undefined;
  /** A second line under a row that needs one, such as a failed run's error. */
  detail?: ((row: Row) => ReactNode) | undefined;
  loading?: boolean | undefined;
  /** Rows stay while newer ones load. */
  refreshing?: boolean | undefined;
  /** What failed: the error itself, so its request ID shows, or a sentence. */
  error?: unknown;
  onRetry?: (() => void) | undefined;
  /** What an empty list says: a title with text and an action, or anything to show instead. */
  empty: EmptyContent | ReactNode;
  /** A bordered panel, for a table set inside a page rather than filling a work area. */
  framed?: boolean | undefined;
  /** Set while filters hide every row: the empty state offers to clear them. */
  filtered?: { onClear: () => void } | undefined;
  /** Load more, or Previous and Next. */
  footer?: ReactNode | undefined;
  /** Rows that have just arrived live: they fade in, over `motion-base`, in place (07 §7.10). */
  arriving?: ReadonlySet<string> | undefined;
  /**
   * The rows are a tree (a folder list, #858): the table is a `treegrid`, and each row says its
   * level, its place among its siblings, and, for a folder, whether it is open.
   */
  tree?: ((row: Row) => TreeRowFacts) | undefined;
  /** Classes and a style for a row's `<tr>`: a folder list's motion as rows come and go. */
  rowLook?: ((row: Row) => RowLook | undefined) | undefined;
  /** The ⋯ of a row shows on hover and on focus only, in the row's strip of actions (F9, #858). */
  actionsOnHover?: boolean | undefined;
}

/**
 * A row's actions in a cell (`kit/rowActions.tsx`), in order: the controls a person can press, in
 * their column or under a phone's name.
 */
const actionsIn = (cell: HTMLElement): HTMLElement[] => [
  ...cell.querySelectorAll<HTMLElement>(
    "[data-row-actions] button:not(:disabled), [data-row-actions] a[href]",
  ),
];

/** What a list adds to a row's `<tr>`: its motion's classes and style, and a drag's ref and marks. */
export interface RowLook {
  className?: string | undefined;
  style?: CSSProperties | undefined;
  ref?: ((node: HTMLElement | null) => void) | undefined;
  data?: Record<`data-${string}`, string> | undefined;
}

/** What a screen reader hears of a row in a tree: its level, from 1, and its place among its siblings. */
export interface TreeRowFacts {
  level: number;
  position: number;
  setSize: number;
  /** A folder's: whether it is open. Absent for an item. */
  expanded?: boolean | undefined;
}

/**
 * The columns to draw: all of them, or those named in `shown`, in its order.
 * The first column says what a row is, so it is always drawn, first.
 */
export function chooseColumns<Row>(columns: DataColumn<Row>[], shown: string[] | undefined) {
  if (!shown || shown.length === 0) return columns;
  const [first, ...rest] = columns;
  if (!first) return columns;
  const byKey = new Map(rest.map((column) => [columnKey(column), column]));
  const picked = shown
    .map((key) => byKey.get(key))
    .filter((column): column is DataColumn<Row> => column !== undefined);
  return [first, ...picked];
}

/**
 * Which tier of columns the table shows (`fittingTier`), for a cell that says something only when
 * another column is not shown: undefined until the table is measured, when the window decides.
 */
const ShownTier = createContext<{ fit: 1 | 2 | 3 | undefined; beside: boolean }>({
  fit: undefined,
  beside: false,
});

/** Classes that show a thing only while a column of this priority is hidden (`ShownTier`). */
export function useWhileHidden(priority: 1 | 2 | 3 | undefined): string {
  const { fit, beside } = useContext(ShownTier);
  const level = priority ?? 1;
  if (level === 1) return "hidden";
  if (fit !== undefined) return level <= fit ? "hidden" : "";
  if (beside) return level === 2 ? "xl:hidden" : "2xl:hidden";
  return level === 2 ? "sm:hidden" : "lg:hidden";
}

/**
 * What a cell shows only while the columns of a priority are hidden: what a column says, kept in
 * the row (under its name) on a screen too narrow for the column. Nothing is only in a hidden
 * column (POLISH-005).
 */
export function WhileHidden({ priority, children }: { priority: 1 | 2 | 3; children: ReactNode }) {
  return <span className={useWhileHidden(priority)}>{children}</span>;
}

/**
 * The box of a table of facts, which scrolls sideways and says so while the table is too wide for
 * it. The same box either way, so a table that starts or stops scrolling keeps its focus.
 */
function Across({
  can,
  on,
  label,
  children,
}: {
  /** Whether this table ever scrolls so. It does not change while the table is drawn. */
  can: boolean;
  on: boolean;
  label: string;
  children: ReactNode;
}) {
  if (!can) return children;
  return (
    <SidewaysScroll
      label={label}
      off={!on}
      className={on ? "overflow-x-auto" : ""}
      outerClassName="[&>[data-scroll-sign]]:px-4 [&>[data-scroll-sign]]:pt-2"
    >
      {children}
    </SidewaysScroll>
  );
}

export function DataTable<Row>(props: DataTableProps<Row>) {
  const {
    label,
    columns: allColumns,
    columnsShown,
    rows: read,
    rowKey,
    variant = "interactive",
    id,
    fill = false,
    selected,
    onOpen,
    href,
    checked,
    onCheck,
    batch,
    sort,
    onSort,
    actions,
    detail,
    loading,
    refreshing,
    error,
    onRetry,
    empty,
    framed = false,
    filtered,
    footer,
    arriving,
    beside = false,
    tree,
    rowLook,
    actionsOnHover = false,
  } = props;
  // Rows whose list may no longer be read are not kept under the refusal.
  const rows = isRefused(error) ? undefined : read;
  const tier = beside ? SHOWN_BESIDE : SHOWN;
  const columns = useMemo(
    () => chooseColumns(allColumns, columnsShown),
    [allColumns, columnsShown],
  );
  const density = props.density ?? "standard";
  const region = useRef<HTMLDivElement | null>(null);
  // The box is also kept as state, so measuring starts when it is drawn (an empty list has none).
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const attach = useCallback((element: HTMLDivElement | null) => {
    region.current = element;
    setBox(element);
  }, []);
  useRestoredScroll(region, `table:${id ?? label}`);
  const [all, setAll] = useState(false);
  const grid = variant !== "static";
  const checking = checked !== undefined && onCheck !== undefined;

  const shown = rows && variant === "inset" && !all ? rows.slice(0, 10) : (rows ?? []);

  // A checked row that the table no longer has (a search or filter took it away) is not checked:
  // what a batch names is what the reader can see.
  const rowKeyRef = useRef(rowKey);
  rowKeyRef.current = rowKey;
  const kept = useMemo(() => {
    if (!checked || !rows) return checked;
    const have = new Set(rows.map((row) => rowKeyRef.current(row)));
    const stay = [...checked].filter((key) => have.has(key));
    return stay.length === checked.size ? checked : new Set(stay);
  }, [checked, rows]);
  useEffect(() => {
    if (checked && kept && kept !== checked) onCheck?.(new Set(kept));
  }, [checked, kept, onCheck]);
  const virtual = fill && shown.length > VIRTUAL_AFTER;
  const virtualizer = useVirtualizer({
    count: virtual ? shown.length : 0,
    getScrollElement: () => region.current,
    estimateSize: () => HEIGHT[density] + (detail ? 20 : 0),
    overscan: 12,
    // Draws a first screenful before the list has been measured, or where it measures nothing.
    initialRect: { width: 800, height: 600 },
    observeElementRect: (instance, report) =>
      observeElementRect(instance, (rect) =>
        report(rect.height > 0 ? rect : { width: rect.width || 800, height: 600 }),
      ),
  });

  // Roving focus: one cell of the grid is in the tab order; arrows move it.
  const [focus, setFocus] = useState<{ row: number; column: number }>({ row: 0, column: 0 });
  const [anchor, setAnchor] = useState<number | undefined>();
  const ranged = useRef(false);
  const width = columns.length + (checking ? 1 : 0) + (actions ? 1 : 0);
  const placeFocus = useCallback(
    (row: number, column: number) => {
      const target = { row: Math.max(0, Math.min(row, shown.length - 1)), column };
      setFocus(target);
      if (virtual) virtualizer.scrollToIndex(target.row);
      requestAnimationFrame(() => {
        const cell = region.current?.querySelector<HTMLElement>(
          `[data-cell="${target.row}:${target.column}"]`,
        );
        // A cell holding exactly one control lends it the focus, or the one it marks as its main
        // (a folder's own button, beside its row's hover actions, #858).
        const main = cell?.querySelector<HTMLElement>("[data-main]");
        const inner = cell?.querySelectorAll<HTMLElement>("a,button,input");
        // A column of row actions lends it to its first action: Left and Right go on among them.
        const action = cell?.querySelector<HTMLElement>('[data-row-actions=""]')
          ? actionsIn(cell)[0]
          : undefined;
        (main ?? action ?? (inner?.length === 1 ? inner[0] : cell))?.focus();
      });
    },
    [shown.length, virtual, virtualizer],
  );
  useEffect(() => {
    if (focus.row >= shown.length && shown.length > 0) setFocus({ row: 0, column: 0 });
  }, [focus.row, shown.length]);

  const toggle = (keys: string[], on: boolean) => {
    if (!onCheck) return;
    const next = new Set(kept);
    for (const key of keys) {
      if (on) next.add(key);
      else next.delete(key);
    }
    onCheck(next);
  };

  const open = (row: Row, newTab: boolean) => {
    const to = href?.(row);
    if (newTab && to) {
      window.open(to, "_blank", "noopener");
      return;
    }
    onOpen?.(row);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    if (!grid || shown.length === 0) return;
    const target = event.target as HTMLElement;
    // Typing in a field inside a cell is the field's business.
    if (isTyping(target) || target.closest("[role=menu]")) return;
    // j, k and x are single-key shortcuts, which a person may turn off (WCAG 2.1.4).
    // With Shift held a letter arrives in capitals: `J` is Shift+j.
    const letter = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (["j", "k", "x"].includes(letter) && !singleKeysOn()) return;
    const { row, column } = focus;
    const page = Math.max(1, Math.floor((region.current?.clientHeight ?? 360) / HEIGHT[density]));
    const current = shown[row];
    const key = current === undefined ? undefined : rowKey(current);
    const move = (to: number, col = column) => {
      event.preventDefault();
      placeFocus(to, col);
    };
    // From a column's resize handle in the heading, Down goes into the rows: to the row the table
    // last had, the first one at the start, not the one after it (#781).
    if (letter === "ArrowDown" && target.closest("thead")) return move(row);
    switch (letter) {
      case "ArrowDown":
      case "j":
        if (event.shiftKey && checking && key !== undefined) {
          const next = Math.min(row + 1, shown.length - 1);
          const from = anchor ?? row;
          const range = shown.slice(Math.min(from, next), Math.max(from, next) + 1).map(rowKey);
          toggle(range, true);
          setAnchor(from);
        }
        return move(row + 1);
      case "ArrowUp":
      case "k":
        if (event.shiftKey && checking && key !== undefined) {
          const next = Math.max(row - 1, 0);
          const from = anchor ?? row;
          const range = shown.slice(Math.min(from, next), Math.max(from, next) + 1).map(rowKey);
          toggle(range, true);
          setAnchor(from);
        }
        return move(row - 1);
      case "ArrowRight":
      case "ArrowLeft": {
        // In a column of row actions, Left and Right go from one action to the next before they
        // leave the cell (#860): a row's strip holds several buttons, none of them a Tab stop.
        const cell = target.closest<HTMLElement>("[data-cell]");
        const controls = cell ? actionsIn(cell) : [];
        const at = controls.indexOf(target);
        const next = controls[at + (letter === "ArrowRight" ? 1 : -1)];
        if ((at >= 0 || target === cell) && next) {
          event.preventDefault();
          next.focus();
          return;
        }
        // The last action of the row's last cell: the row ends there.
        if (at >= 0 && letter === "ArrowRight" && column >= width - 1) {
          event.preventDefault();
          return;
        }
        return letter === "ArrowRight"
          ? move(row, Math.min(column + 1, width - 1))
          : move(row, Math.max(column - 1, 0));
      }
      case "Home":
        return event.ctrlKey || event.metaKey ? move(0, column) : move(row, 0);
      case "End":
        return event.ctrlKey || event.metaKey
          ? move(shown.length - 1, column)
          : move(row, width - 1);
      case "PageDown":
        return move(row + page);
      case "PageUp":
        return move(row - page);
      case "Enter":
        if (!current || target.closest("a,button")) return;
        event.preventDefault();
        open(current, event.metaKey || event.ctrlKey);
        return;
      case " ":
      case "x":
        if (!checking || key === undefined || target.closest("a,button")) return;
        event.preventDefault();
        toggle([key], !kept?.has(key));
        setAnchor(row);
        return;
      case "a":
        if (!checking || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        toggle(shown.map(rowKey), true);
        return;
      case "Escape":
        if (checking && kept && kept.size > 0) {
          event.preventDefault();
          onCheck?.(new Set());
        }
        return;
    }
  };

  const slow = useDelayed(loading === true || rows === undefined);
  const edge = (index: number, count: number) =>
    `${index === 0 ? "pl-4 md:pl-6" : ""} ${index === count - 1 ? "pr-4 md:pr-6" : ""}`;
  // The width its columns need where they are shown, so no cell runs under the next and an action
  // column is never cut off. Where the box can be measured, the tier shown is the one that fits
  // it (`fittingTier`); before that, and where nothing is measured, the window's width decides.
  // A column of a row's actions is as wide as what it holds (#876): measured below, in pixels.
  const [fits, setFits] = useState<Record<string, number>>({});
  const remNow =
    typeof document === "undefined"
      ? 16
      : Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const mins = tableMinimums(columns, {
    checking,
    actions: actions !== undefined,
    fits: Object.fromEntries(Object.entries(fits).map(([key, px]) => [key, px / remNow])),
  });
  const minimums: Record<string, string> = {};
  mins.forEach((rem, index) => {
    minimums[`--table-min-${index + 1}`] = `${rem}rem`;
  });
  const [room, setRoom] = useState<number | undefined>();
  useLayoutEffect(() => {
    if (!box) {
      setRoom(undefined);
      return;
    }
    const read = () => setRoom(box.clientWidth > 0 ? box.clientWidth : undefined);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(read);
    watch.observe(box);
    return () => watch.disconnect();
  }, [box]);
  const rem =
    typeof document === "undefined"
      ? 16
      : Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const fit = room === undefined ? undefined : fittingTier(room, mins, rem);

  // Widths (#735). On a phone's width the columns take what they need, and no handle is drawn.
  const resizable = room !== undefined && room >= 640;
  const sized = useKeptWidths(id ?? label);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [byContent, setByContent] = useState<Record<string, number>>({});
  const [sideways, setSideways] = useState(false);
  const held = useRef<Record<string, number>>({});
  const visible = useMemo(
    () => columns.filter((column) => (column.priority ?? 1) <= (fit ?? 3)),
    [columns, fit],
  );
  const offset = checking ? 1 : 0;
  const cellsOf = useCallback((position: number) => {
    const table = tableRef.current;
    if (!table) return { heading: undefined, cells: [] as Element[] };
    return {
      heading: table.querySelectorAll("thead th")[position],
      cells: [...table.querySelectorAll(`tbody td[data-cell$=":${position}"]`)],
    };
  }, []);
  // Every column shown, at the width it is drawn: pinned when one is resized (#861).
  const measure = () => {
    const out: Record<string, number> = {};
    const headings = [...(tableRef.current?.querySelectorAll("thead th") ?? [])];
    const drawn = drawnWidths(headings);
    for (const column of visible) {
      const width = drawn[offset + columns.indexOf(column)] ?? 0;
      if (width > 0) out[columnKey(column)] = width;
    }
    return out;
  };
  const { live, resize, cancel } = usePinnedResize(sized, measure);
  // biome-ignore lint/correctness/useExhaustiveDependencies: byContent is read from the drawn table, not the hook
  useLayoutEffect(() => {
    // Columns take the room what they hold needs at every width (#876); a person sets widths only
    // where there is room to (`resizable`).
    if (room === undefined || !rows || rows.length === 0) {
      setSideways(false);
      setByContent((was) => (Object.keys(was).length === 0 ? was : {}));
      return;
    }
    let fixed = (checking ? 40 : 0) + (actions ? 48 : 0);
    const wants: { key: string; natural: number; min: number }[] = [];
    const words: Record<string, number> = {};
    for (const column of visible) {
      const key = columnKey(column);
      const fitted = fits[key];
      if (fitted !== undefined) {
        fixed += fitted;
        continue;
      }
      const set = resizable ? sized.widths[key] : undefined;
      // On a narrow screen a width class is not asked for (`max-sm:w-auto`): what it holds decides.
      const asked = column.wide === true || !resizable ? undefined : classWidth(column, rem);
      if (set !== undefined || asked !== undefined) {
        fixed += set ?? asked ?? 0;
        continue;
      }
      const { heading, cells } = cellsOf(offset + columns.indexOf(column));
      // What a cell holds that does not wrap (a badge, a count with its icon) is learned from the
      // cells it ran out of, and kept: the column is never made narrower than that again.
      held.current[key] = Math.max(held.current[key] ?? 0, overrun(cells));
      const min = Math.max(
        heading ? headingMinimum(heading) : MIN_COLUMN,
        column.wide ? 14 * rem : 0,
        held.current[key] ?? 0,
      );
      wants.push({ key, natural: Math.max(min, naturalWidth(cells)), min });
      words[key] = longestWord(cells);
    }
    // No column is made narrower than its longest word, so no word breaks inside it (#876), when
    // the words fit side by side. When they do not, each column gets the same part of what its
    // longest word needs beyond its heading, so the room short is shared and not taken from one
    // column. When even the headings do not fit, the table lays itself out, as before.
    const whole = wants.map((one) => {
      const word = Math.max(one.min, words[one.key] ?? 0);
      return { key: one.key, min: word, natural: Math.max(one.natural, word) };
    });
    const headings = wants.reduce((sum, one) => sum + one.min, 0);
    const beyond = whole.reduce((sum, one, index) => sum + one.min - (wants[index]?.min ?? 0), 0);
    const part = beyond > 0 ? Math.max(0, Math.min(1, (room - fixed - headings) / beyond)) : 1;
    const shared = whole.map((one, index) => {
      const heading = wants[index]?.min ?? 0;
      return { ...one, min: Math.floor(heading + (one.min - heading) * part) };
    });
    // The rows of a table of facts (`static`) open nothing, so nothing may be only in what is cut
    // or hidden: when even its headings do not fit, each column keeps its heading, and the table
    // scrolls sideways in its box (#930).
    const across = !grid && headings + fixed > room;
    setSideways(across);
    // On a narrow screen the columns are sized by what they hold only when its words fit; when
    // they do not, they share the row as before.
    const next = across
      ? Object.fromEntries(
          whole.map((one) => [
            one.key,
            Math.max(one.min, Math.min(one.natural, SIDEWAYS_COLUMN * rem)),
          ]),
        )
      : !resizable && part < 1
        ? {}
        : contentWidths(shared, room - fixed);
    setByContent((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  }, [
    grid,
    resizable,
    room,
    rows,
    visible,
    columns,
    sized.widths,
    checking,
    actions,
    offset,
    rem,
    cellsOf,
    fits,
    // Measured again once the widths are drawn, for a cell they made run out (it settles: what is
    // learned only grows).
    byContent,
  ]);
  // A column whose every cell holds a row's actions (`RowActionsCell`, marked `data-fit`) is as
  // wide as the widest of them, at every width (#876): a ⋯ alone takes the ⋯'s room, and the
  // columns beside it get the rest. A column with anything else in it is sized as before.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when what is drawn changes
  useLayoutEffect(() => {
    const next: Record<string, number> = {};
    // A cell of actions fills its column (#879): it is measured at the width it needs, with its
    // minimum let go for the reading and given back before anything is drawn.
    const own = [...(tableRef.current?.querySelectorAll<HTMLElement>("[data-fit]") ?? [])];
    for (const one of own) one.style.minWidth = "0";
    for (const column of visible) {
      const { cells } = cellsOf(offset + columns.indexOf(column));
      let widest = 0;
      let only = true;
      for (const cell of cells) {
        if (cell.getClientRects().length === 0) continue;
        const own = cell.querySelector<HTMLElement>("[data-fit]");
        if (!own) {
          if (cell.textContent?.trim() || cell.querySelector("button, a, input, svg, img")) {
            only = false;
            break;
          }
          continue;
        }
        const style = getComputedStyle(cell);
        widest = Math.max(
          widest,
          own.getBoundingClientRect().width +
            (Number.parseFloat(style.paddingLeft) || 0) +
            (Number.parseFloat(style.paddingRight) || 0),
        );
      }
      if (only && widest > 0) next[columnKey(column)] = Math.ceil(widest);
    }
    for (const one of own) one.style.minWidth = "";
    setFits((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  }, [rows, visible, columns, offset, cellsOf, room, density]);
  const widthOf = (key: string): number | undefined =>
    fits[key] ??
    (!resizable ? byContent[key] : (live?.[key] ?? sized.widths[key] ?? byContent[key]));
  const fitColumn = (column: DataColumn<Row>) => {
    const { heading, cells } = cellsOf(offset + columns.indexOf(column));
    const min = heading ? headingMinimum(heading) : MIN_COLUMN;
    resize(columnKey(column), Math.max(min, naturalWidth(cells, MAX_COLUMN)), true);
  };
  // Every column shown has a width a person set (or is being resized): the table is as wide as
  // they are, so a column narrowed leaves room at the right end and moves no other edge (#861).
  const pinned =
    resizable &&
    visible.length > 0 &&
    visible.every(
      (column) =>
        (fits[columnKey(column)] ??
          live?.[columnKey(column)] ??
          sized.widths[columnKey(column)]) !== undefined,
    ) &&
    visible.some((column) => fits[columnKey(column)] === undefined);
  // Set widths wider than the box make the table scroll sideways in it, never the page.
  const setTotal =
    resizable && (sized.any || live)
      ? visible.reduce(
          (sum, column) => sum + (widthOf(columnKey(column)) ?? classWidth(column, rem) ?? 7 * rem),
          (checking ? 40 : 0) + (actions ? 48 : 0),
        )
      : undefined;
  /** Which tier a column belongs to shows by the box when it is measured, by the window when not. */
  const shownAt = (priority: 1 | 2 | 3 | undefined) =>
    fit === undefined ? tier[priority ?? 1] : (priority ?? 1) <= fit ? "" : "hidden";
  const cells = [
    ...(checking ? [{ kind: "check" as const }] : []),
    ...columns.map((column) => ({ kind: "data" as const, column })),
    ...(actions ? [{ kind: "actions" as const }] : []),
  ];

  let body: ReactNode;
  if (error && !rows?.length) {
    body = (
      <div className="p-4 md:px-6">
        <ErrorState error={error} what={label.toLowerCase()} onRetry={onRetry} />
      </div>
    );
  } else if (loading || rows === undefined) {
    // Nothing for the first moments: most lists answer before a skeleton would help.
    body = !slow ? (
      <div aria-busy="true" className="min-h-24" />
    ) : (
      <div className="px-4 py-4 md:px-6">
        <Skeleton lines={6} className="h-6 w-full" label={`Loading ${label.toLowerCase()}`} />
      </div>
    );
  } else if (rows.length === 0) {
    if (!filtered && !isEmptyContent(empty)) return <>{empty}</>;
    // The same empty state as the screens made by ListScreen (Tables, Scripts, Connections): left,
    // in a dashed box, with its action under it.
    body = (
      <div className="p-4 md:p-6">
        {filtered ? (
          <EmptyState
            title="Nothing matches these filters"
            action={
              <Button size="small" onClick={filtered.onClear}>
                Clear filters
              </Button>
            }
          >
            Change or clear the filters to see more.
          </EmptyState>
        ) : isEmptyContent(empty) ? (
          <EmptyState title={empty.title} action={empty.action}>
            {empty.text}
          </EmptyState>
        ) : (
          empty
        )}
      </div>
    );
  } else {
    const items = virtual
      ? virtualizer.getVirtualItems()
      : shown.map((_, index) => ({ index, start: 0, size: 0, key: index }));
    const before = virtual ? (items[0]?.start ?? 0) : 0;
    const after = virtual
      ? virtualizer.getTotalSize() - ((items.at(-1)?.start ?? 0) + (items.at(-1)?.size ?? 0))
      : 0;
    const anyChecked = checking && (kept?.size ?? 0) > 0;
    // All shown, none, or some: the heading's box says which (#752).
    const shownChecked = checking ? shown.filter((row) => kept?.has(rowKey(row))).length : 0;
    body = (
      <>
        {/* In the toolbar's line when a wrapper offers one, else above the headings (#787). */}
        {resizable ? (
          <ResetWidths changed={sized.any} onReset={sized.reset} table={tableRef} />
        ) : null}
        {anyChecked && batch ? (
          <div
            role="toolbar"
            aria-label="Batch actions"
            className="sticky top-0 layer-sticky flex flex-wrap items-center gap-2 border-line border-b bg-action-soft px-4 py-1.5 md:px-6"
          >
            <span className="text-meta font-medium">{kept?.size} selected</span>
            {batch(new Set(kept))}
            <Button size="small" variant="quiet" onClick={() => onCheck?.(new Set())}>
              Clear
            </Button>
          </div>
        ) : null}
        <Across can={!grid} on={sideways} label={label}>
          <table
            ref={tableRef}
            aria-label={label}
            role={grid ? (tree ? "treegrid" : "grid") : undefined}
            aria-rowcount={grid ? shown.length + 1 : undefined}
            onKeyDown={onKeyDown}
            style={
              {
                ...minimums,
                // Measured: the minimum of the tier that fits, and never more than the box has.
                ...(fit !== undefined && !pinned
                  ? { minWidth: `min(var(--table-min-${fit}), 100%)` }
                  : {}),
                ...(setTotal !== undefined
                  ? { width: pinned ? setTotal : `max(100%, ${Math.ceil(setTotal)}px)` }
                  : {}),
              } as CSSProperties
            }
            className={`w-full table-fixed border-collapse text-left ${
              fit !== undefined
                ? ""
                : beside
                  ? "min-w-[var(--table-min-1)] xl:min-w-[var(--table-min-2)] 2xl:min-w-[var(--table-min-3)]"
                  : "min-w-[var(--table-min-1)] sm:min-w-[var(--table-min-2)] lg:min-w-[var(--table-min-3)]"
            }`}
            aria-busy={refreshing || undefined}
          >
            <thead
              className={`sticky ${anyChecked && batch ? "top-9" : "top-0"} layer-sticky bg-canvas`}
            >
              <tr className="border-line border-b text-meta text-ink-subtle">
                {cells.map((cell, index) => {
                  const edges = edge(index, cells.length);
                  if (cell.kind === "check")
                    return (
                      <th key="check" scope="col" className={`w-10 py-1 ${edges}`}>
                        <SelectAll
                          label="Select all shown"
                          checked={selectionState(shownChecked, shown.length)}
                          tabIndex={-1}
                          onChange={(all) => toggle(shown.map(rowKey), all)}
                        />
                      </th>
                    );
                  if (cell.kind === "actions")
                    return (
                      <th key="actions" scope="col" className={`w-12 py-1 ${edges}`}>
                        <span className="sr-only">Actions</span>
                      </th>
                    );
                  const { column } = cell;
                  const sorted = column.sort && sort?.key === column.sort ? sort : undefined;
                  const set = widthOf(columnKey(column));
                  return (
                    <th
                      key={columnKey(column)}
                      scope="col"
                      style={set !== undefined ? { width: set } : undefined}
                      aria-sort={
                        column.sort && onSort
                          ? sorted
                            ? sorted.dir === "asc"
                              ? "ascending"
                              : "descending"
                            : "none"
                          : undefined
                      }
                      // A width asked for is for a table with room: on a phone the columns take what they need, or the one beside it is squeezed.
                      className={`${resizable ? "relative" : ""} px-3 py-1 font-medium ${column.wide === "tablet" ? `md:w-[14rem] ${column.width ?? ""}` : column.wide ? "w-[14rem]" : column.width ? `${column.width} ${column.narrowWidth ?? "max-sm:w-auto"}` : ""} ${shownAt(column.priority)} ${
                        column.align === "end" ? "text-right" : ""
                      } ${edges}`}
                    >
                      {column.sort && onSort ? (
                        <button /* button-look: a column's heading, which sorts it */
                          type="button"
                          tabIndex={-1}
                          onClick={() => onSort(nextSort(sort, column.sort as string))}
                          className="inline-flex items-center gap-1 font-medium text-inherit hover:text-ink"
                        >
                          {column.header}
                          <span
                            aria-hidden="true"
                            className={sorted ? "text-action" : "text-ink-subtle opacity-60"}
                          >
                            {sorted ? (sorted.dir === "asc" ? "▲" : "▼") : "↕"}
                          </span>
                        </button>
                      ) : (
                        column.header
                      )}
                      {resizable && fits[columnKey(column)] === undefined ? (
                        <ResizeHandle
                          heading={column.header}
                          // Only a width the person set: else the handle says what the column draws.
                          width={live?.[columnKey(column)] ?? sized.widths[columnKey(column)]}
                          onResize={(width, done) => resize(columnKey(column), width, done)}
                          onFit={() => fitColumn(column)}
                          onCancel={cancel}
                        />
                      ) : null}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {before > 0 ? (
                <tr className="border-0">
                  <td colSpan={cells.length} style={{ height: before, padding: 0 }} />
                </tr>
              ) : null}
              {items.map(({ index }) => {
                const row = shown[index] as Row;
                const key = rowKey(row);
                const on = key === selected;
                const ticked = kept?.has(key) ?? false;
                const extra = detail?.(row);
                const facts = tree?.(row);
                const look = rowLook?.(row);
                return (
                  <tr
                    key={key}
                    data-row={key}
                    {...look?.data}
                    ref={look?.ref}
                    style={look?.style}
                    {...(grid && facts
                      ? {
                          "aria-level": facts.level,
                          "aria-posinset": facts.position,
                          "aria-setsize": facts.setSize,
                          ...(facts.expanded !== undefined
                            ? { "aria-expanded": facts.expanded }
                            : {}),
                        }
                      : {})}
                    aria-rowindex={grid ? index + 2 : undefined}
                    aria-selected={grid ? on || ticked : undefined}
                    onClick={
                      onOpen
                        ? (event) => {
                            if ((event.target as HTMLElement).closest("a,button,input,[role=menu]"))
                              return;
                            setFocus((was) => ({ row: index, column: was.column }));
                            open(row, event.metaKey || event.ctrlKey);
                          }
                        : undefined
                    }
                    onAuxClick={(event) => {
                      if (event.button === 1 && href?.(row)) open(row, true);
                    }}
                    className={`border-line border-b align-top ${look?.className ?? ""} ${arriving?.has(key) ? "animate-arrive" : ""} ${onOpen ? "cursor-pointer" : ""} ${
                      on
                        ? "bg-selected shadow-[inset_2px_0_0_var(--color-action)]"
                        : ticked
                          ? "bg-action-soft"
                          : onOpen
                            ? "hover:bg-surface"
                            : ""
                    }`}
                  >
                    {cells.map((cell, position) => {
                      const here = focus.row === index && focus.column === position;
                      const common = {
                        "data-cell": `${index}:${position}`,
                        role: grid ? "gridcell" : undefined,
                        tabIndex: grid ? (here ? 0 : -1) : undefined,
                        onFocus: grid
                          ? () =>
                              setFocus((was) =>
                                was.row === index && was.column === position
                                  ? was
                                  : { row: index, column: position },
                              )
                          : undefined,
                      };
                      const edges = edge(position, cells.length);
                      const ring =
                        "outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset";
                      if (cell.kind === "check")
                        return (
                          <td
                            key="check"
                            {...common}
                            className={`${PAD[density]} ${edges} ${ring}`}
                          >
                            <input
                              type="checkbox"
                              aria-label={`Select ${key}`}
                              checked={ticked}
                              tabIndex={-1}
                              onClick={(event) => {
                                // Shift and a click checks every row from the last one checked.
                                if (!event.shiftKey || anchor === undefined) return;
                                event.preventDefault();
                                const range = shown
                                  .slice(Math.min(anchor, index), Math.max(anchor, index) + 1)
                                  .map(rowKey);
                                toggle(range, true);
                                setAnchor(index);
                                // A browser sends no change after this; some test DOMs still do.
                                ranged.current = true;
                                setTimeout(() => {
                                  ranged.current = false;
                                });
                              }}
                              onChange={(event) => {
                                // The click that checked a range has done its work.
                                if (ranged.current) {
                                  ranged.current = false;
                                  return;
                                }
                                toggle([key], event.target.checked);
                                setAnchor(index);
                              }}
                              className="size-4 accent-[var(--color-action)]"
                            />
                          </td>
                        );
                      if (cell.kind === "actions") {
                        const items = actions?.(row) ?? [];
                        return (
                          <td
                            key="actions"
                            {...common}
                            className={`${PAD[density]} text-right ${edges} ${ring}`}
                          >
                            {items.length > 0 ? (
                              <span
                                className={actionsOnHover ? "vx-row-strip inline-flex" : "contents"}
                              >
                                <Menu
                                  label={<MoreHorizontal aria-hidden="true" size={16} />}
                                  ariaLabel={`Actions for ${key}`}
                                  items={items}
                                  // Items that say what they do under their labels need the room (#859).
                                  wide={items.some((item) => item.description !== undefined)}
                                  align="end"
                                  triggerClassName={iconClassesOf(
                                    "quiet",
                                    density === "compact" ? "tiny" : "small",
                                  )}
                                />
                              </span>
                            ) : null}
                          </td>
                        );
                      }
                      const { column } = cell;
                      return (
                        <td
                          key={columnKey(column)}
                          {...common}
                          className={`px-3 [overflow-wrap:anywhere] ${tree && position === offset ? "relative" : ""} ${PAD[density]} ${shownAt(column.priority)} ${
                            column.align === "end" ? "text-right tabular-nums" : ""
                          } ${column.truncate ? "truncate focus-within:overflow-visible focus-within:whitespace-normal" : ""} ${WHOLE_ON_FOCUS} ${edges} ${ring}`}
                          onPointerEnter={column.truncate ? fullOnHover : undefined}
                        >
                          {/* A value that is cut stays on one line: it is given no place to break. */}
                          {column.truncate ? column.cell(row) : breakable(column.cell(row))}
                          {position === (checking ? 1 : 0) && extra ? (
                            <div data-detail="" className="mt-0.5 truncate text-meta">
                              {extra}
                            </div>
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {after > 0 ? (
                <tr className="border-0">
                  <td colSpan={cells.length} style={{ height: after, padding: 0 }} />
                </tr>
              ) : null}
            </tbody>
          </table>
        </Across>
        {error ? (
          <div className="px-4 py-3 md:px-6">
            <ErrorState error={error} what={label.toLowerCase()} onRetry={onRetry} />
          </div>
        ) : null}
        {variant === "inset" && rows.length > 10 && !all ? (
          <div className="px-4 py-2 md:px-6">
            <Button size="small" variant="quiet" onClick={() => setAll(true)}>
              Show all {rows.length}
            </Button>
          </div>
        ) : null}
        {footer ? <div className="px-4 py-3 md:px-6">{footer}</div> : null}
      </>
    );
  }

  return (
    <ShownTier.Provider value={{ fit, beside }}>
      <div
        ref={attach}
        data-table={id}
        // Its rows are on the surface: what fades over a row's end takes that colour (#879).
        data-framed={framed || undefined}
        className={`${fill ? "min-h-0 flex-1 overflow-auto" : "overflow-x-auto"} ${
          // panel-allowed: a table drawn on its own carries the panel's edge itself.
          framed ? "rounded-panel border border-line bg-surface" : ""
        }`}
      >
        {body}
      </div>
    </ShownTier.Provider>
  );
}

/** Density as a small menu, for a table's toolbar. */
export function DensityMenu({
  density,
  onChange,
}: {
  density: Density;
  onChange: (density: Density) => void;
}) {
  const choices: Density[] = ["compact", "standard", "comfortable"];
  return (
    <Menu
      label={<Rows3 aria-hidden="true" size={16} />}
      ariaLabel="Row density"
      align="end"
      triggerClassName={iconClassesOf("quiet", "small")}
      items={choices.map((choice) => ({
        label: choice[0]?.toUpperCase() + choice.slice(1),
        current: choice === density,
        onSelect: () => onChange(choice),
      }))}
    />
  );
}
