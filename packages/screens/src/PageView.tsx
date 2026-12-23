import type { Page, PageFilter, PageWidget, WidgetIn } from "@volvel/manifest";
import { type ActingUser, conditionWords } from "@volvel/manifest/action";
import { own } from "@volvel/manifest/own";
import { childrenOf, isContainer, type Roles, tabsOf, topLevel } from "@volvel/manifest/parts";
import { EmptyState, Panel, useFlip, useToastIfAny } from "@volvel/ui";
import { EyeOff, GripHorizontal } from "@volvel/ui/icons";
import type {
  ActOutcome,
  Choice,
  Choices,
  ColumnFilter,
  ColumnInfo,
  DecideOutcome,
  EventPayload,
  FilterHost,
  ValueFormat,
} from "@volvel/widgets";
import { calloutEdge, valueFor } from "@volvel/widgets-core/views";
import type React from "react";
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ActionsHost,
  actionAt,
  asksOfThis,
  groupOf,
  holds,
  mayRun,
  type NavigateTo,
  type RecordState,
  type Request,
  recordOf,
  seenByTag,
  seenByUser,
  useActions,
  waitsForRecord,
  whyNotRun,
} from "./actions.tsx";
import type { ConfirmFacts } from "./confirmWords.ts";
import { Frame, nameOf } from "./Frame.tsx";
import { KeptReads, useFilterHost } from "./filterHost.ts";
import {
  duplicated,
  fitContainers,
  gridOf,
  hasSetHeight,
  limitsOf,
  putAt,
  sizedByHand,
  sizeWords,
  without,
} from "./layout.ts";
import {
  type Device,
  hiddenOnPhone,
  intoTablet,
  onTablet,
  phoneMoved,
  phoneOrder,
  phoneSpans,
} from "./narrow.ts";
import { useOneStop } from "./oneStop.ts";
import {
  type Box,
  CARRIED,
  type Carrying,
  focusWidget,
  GRID,
  type HowMoved,
  isControl,
  neighbourOf,
  type Card as PlaceCard,
  type Placement,
  usePlacement,
} from "./placement.ts";
import { recallTab, rememberTab } from "./tabMemory.ts";
import {
  ActionError,
  type FilterValues,
  type PageDataClient,
  type ViewEntry,
  type ViewRegistry,
  type WireData,
} from "./types.ts";
import { useWidgetData } from "./useWidgetData.ts";

export interface PageViewProps {
  widgets: readonly PageWidget[];
  filters: readonly PageFilter[];
  registry: ViewRegistry;
  client: PageDataClient;
  filterValues: FilterValues;
  onFilterValues(values: FilterValues): void;
  /** Bumped to make every widget read again. */
  refreshKey?: number;
  /**
   * An action ran here. A host that draws other pages at once (a side sheet over its page)
   * tells them, so the table under a sheet shows what the sheet's button changed.
   */
  onActed?: () => void;
  /** For a choice filter that lists a table's column: what was read for it, by filter name. */
  filterOptions?: Readonly<Record<string, readonly (string | { value: string; label: string })[]>>;
  /** How each number filter is typed, by name, for a host that knows: the builder, from its tables. */
  filterFormats?: Readonly<Record<string, ValueFormat>>;
  /** A widget raised an event its definition declares. Told after the page has done what its widget says to do. */
  onEvent?: (widget: string, event: string, payload: EventPayload) => void;
  /**
   * Building a side sheet or a modal: it is drawn as it opens, so a form shows the Cancel it
   * will have (inert here), as the served page does.
   */
  overlay?: "sheet" | "modal";
  /** The record the page is open on: a record page, a side sheet or a modal. */
  record?: string;
  /** Who is looking, for drawing `when` and `showWhen`. The server checks again. */
  user?: ActingUser;
  /** An action opens a page, or closes the sheet or modal it is in. Left out, they are not followed. */
  onNavigate?(to: NavigateTo): void;
  /** The page is shown as a side sheet or a modal: its views are given `close`. */
  over?: boolean;
  /** The record whose side sheet or modal is open over this page: its row, in the widget that lists it, is marked (`selectedRecord`). */
  overRecord?: string;
  /** The pages of the app, so that `open` knows whether its target is a page, a sheet or a modal. */
  pages?: readonly Page[];
  /**
   * Which tab of each Tabs is open, by the Tabs' widget id, and how to open another: the served
   * app keeps it in its address. Left out, and while building, the page keeps it itself.
   */
  tabs?: { open: Readonly<Record<string, string>>; choose(widget: string, tab: string): void };
  /** The question an action asks, as the host keeps it in the address (`widget|at|record`). */
  ask?: { open: string | undefined; set(ref: string | undefined): void };
  /**
   * A table's filters by column (#731), by its widget id, as the host keeps them: the served app
   * and a dashboard keep them in the address, so a reload and a link keep them. Left out, the
   * page keeps them itself until it is left.
   */
  columnFilters?: {
    value: Readonly<Record<string, readonly ColumnFilter[]>>;
    set(widget: string, filters: readonly ColumnFilter[]): void;
  };
  /**
   * The order of a table's columns that the person looking keeps (#731), by its widget id, and
   * how to keep another (`undefined` is the author's order). Left out, nothing is kept.
   */
  columnOrder?: {
    of(widget: string): readonly string[] | undefined;
    set(widget: string, order: readonly string[] | undefined): void;
  };
  /**
   * Names where a folded Section is kept in this browser (`volvel.fold.<foldKey>.<widget>`): the
   * app's path and the page. Left out, a fold lasts until the page is left. A remembered tab is kept
   * under it too, so two pages with a Tabs of one id do not share one.
   */
  foldKey?: string;
  /**
   * The screen size the page is drawn for. The tablet draws each widget at the place set for it
   * (`layout.tablet.at`), and a move or a stretch on it is written there, after `editing.askLayout`.
   * The phone orders widgets by priority and its own places, and a move on it writes its own place.
   * Left out, the page is the desktop's; the phone's rules follow the room the grid is given.
   */
  device?: Device;
  /**
   * While building: draw the page as this group sees it (`key` is the group's key). A widget it
   * may not see is faded and says so, an action it may not run is grayed with the reason, a
   * `showWhen` on the user is judged for it. Rows are not: they are read as the builder.
   */
  viewAs?: { key: string; name: string };
  /** What each group named in the rules is called now, by its path: the builder knows them; a served app is told them with the page (`user.groupNames`). */
  groupNames?: Readonly<Record<string, string>>;
  /** Present while building: the canvas. */
  editing?: {
    /**
     * Asked before a move or a stretch on the tablet's or the phone's drawing writes that device's
     * own layout. Left out, it is written.
     */
    askLayout?(device: "tablet" | "phone"): Promise<boolean>;
    selected: string | undefined;
    /**
     * `via: "focus"` is a widget chosen only because the keyboard arrived on it, which the host may
     * leave alone when the focus was handed back (a sheet closing returns it to a widget).
     */
    onSelect(id: string | undefined, via?: "focus"): void;
    /** Every change of place or size, or a removal or duplicate, as a new widget list, with words for Undo ("Moved Invoices"). */
    onChange(widgets: PageWidget[], label: string): void;
    onRename(id: string, title: string): void;
    /** A column heading was clicked in a table while building. */
    onColumn?(id: string, column: string): void;
    /** A Text widget was double-clicked: its words are to be written where they are. */
    onEditText?(id: string): void;
    /**
     * Something carried onto the page from outside it ("Add to page"), from where the
     * pointer was when the carrying began. A new value starts a new carry. `onDrop` is
     * told where it landed, or nothing when it was let go off the page or Esc was pressed.
     */
    carrying?: CarryRequest | undefined;
    /** Someone who may not edit looks at the page: widgets are chosen, never moved, stretched, renamed or removed. */
    readOnly?: boolean;
  };
}

/** A widget not yet on the page, held by the pointer. */
export interface CarryRequest {
  card: PlaceCard;
  from: { x: number; y: number };
  onDrop(at: Box | undefined, into?: WidgetIn): void;
}

type Editing = NonNullable<PageViewProps["editing"]>;

/** The room a page is given, below which its widgets stack in reading order: 42rem, as the stylesheet says. */
const NARROW_REM = 42;
/** The room below which a served page is laid out as its tablet's: a tablet held upright, and no laptop. */
const TABLET_REM = 58;
/** A container with less room than this stacks what it holds, whatever the page does (Tailwind's `@md`). */
const INNER_NARROW_REM = 28;

/** Whether a filter widget has a filter that is not a search. */
const hasMoreThanSearch = (filters: unknown): boolean =>
  Array.isArray(filters) &&
  filters.some((one) => (one as { type?: unknown } | null)?.type !== "search");

/** Whether the element is narrower than a phone's width or so. Measured at once, and kept as it changes. */
function useNarrow(ref: RefObject<HTMLElement | null>, under = NARROW_REM): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const measure = (width: number) => setNarrow(width > 0 && width < under * rem);
    measure(node.getBoundingClientRect().width);
    if (typeof ResizeObserver !== "function") return;
    const watching = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width !== undefined) measure(width);
    });
    watching.observe(node);
    return () => watching.disconnect();
  }, [ref, under]);
  return narrow;
}

/** Whether a widget reads the record the page is open on. */
const readsThis = (widget: PageWidget) =>
  Object.values(widget.data ?? {}).some(
    (one) => "record" in one.source && one.source.record === "this",
  );

/** What the page shares with every grid it draws, the page's own and each container's. */
interface GridContext {
  /** The page itself is narrower than its breakpoint. */
  narrow: boolean;
  registry: ViewRegistry;
  roles: Roles;
  client: PageDataClient;
  filterValues: FilterValues;
  refreshKey: number;
  emptyMessage: string;
  /** A way out of the filters that leave nothing, when some narrow what is read. */
  offer: { label: string; run: () => void } | undefined;
  /** The filters that hold a value now, by name. */
  holding: ReadonlySet<string>;
  /** Where each widget that is empty is drawn, so that the page makes its offer once. */
  emptied: ReadonlySet<string>;
  /** The widget that is empty now and is first on the page. */
  offerAt: string | undefined;
  reportEmpty(id: string, empty: boolean): void;
  /** The row last chosen in each table or list that something on the page follows, by widget id. */
  chosen: Readonly<Record<string, string>>;
  /** The tables and lists some widget follows (`{ selected: id }`): a click on a row chooses it. */
  followed: ReadonlySet<string>;
  choose(widget: string, record: string): void;
  editing: Editing | undefined;
  onEvent: PageViewProps["onEvent"];
  run(request: Request): Promise<ActOutcome>;
  /** Decides an approval an Approvals widget shows; the page reads again after, so what depends on it is true. */
  decide(
    widget: string,
    id: string,
    decision: "approve" | "reject",
    comment?: string,
  ): Promise<DecideOutcome>;
  /** Makes every widget read again. */
  refresh(): void;
  /** What each widget last read, for one that is drawn again somewhere else. */
  kept: Map<string, { of: string; inputs: Record<string, WireData> }>;
  /** The page's record id, and its row when a widget has read it. */
  record: string | undefined;
  thisRow: Readonly<Record<string, unknown>> | undefined;
  /** What was read with the page's record: the names its references point at, for `{column}`. */
  thisFacts: ConfirmFacts | undefined;
  user: ActingUser | undefined;
  /** While building as a group ("View as"): who the page is judged for, and what to call them. */
  viewing: { user: ActingUser; name: string } | undefined;
  /** What each group named in the rules is called now, by the path the rules name it by. */
  groupNames: Readonly<Record<string, string>> | undefined;
  /** A reorder on the phone's drawing: the widget is read before another, or last. */
  movePhone(id: string, before: string | undefined): void;
  onRecord(row: Readonly<Record<string, unknown>>, facts?: ConfirmFacts): void;
  /** Where the page's record is, as the widgets that read it say. */
  recordState: RecordState;
  /** A widget that reads the page's record says where its read is, and `undefined` when it leaves. */
  reportRecord(widget: string, state: "loading" | "failed" | undefined): void;
  /** Closes the sheet or modal the page is shown in; absent when it is not. */
  onClose: (() => void) | undefined;
  overRecord: string | undefined;
  /** The pages of the app, to say by name what a click opens. */
  pages: readonly Page[] | undefined;
  placement: Placement;
  /** Every widget as it is drawn now: held ones where they would land, containers as tall as they are. */
  drawn: readonly PageWidget[];
  /** Every widget as it is stored. */
  stored: ReadonlyMap<string, PageWidget>;
  /** The widgets seen since the page was opened: those not in it have just arrived. */
  known: ReadonlySet<string>;
  shownNow(widget: PageWidget): boolean;
  /** Where what is held or carried would land, when that is a grid it is not on. */
  landing: { card: PlaceCard; in: WidgetIn | undefined } | undefined;
  /** The tab of a container that is open, and how to open another. */
  tab: {
    open(container: PageWidget): string | undefined;
    choose(container: string, tab: string): void;
  };
  /** Whether a Section is folded as its reader left it, and how to fold it. */
  fold: { folded(container: PageWidget): boolean; set(container: string, folded: boolean): void };
  /** A table's filters by column, by widget id, and how to set them. */
  columnFilters: {
    of(widget: string): readonly ColumnFilter[] | undefined;
    set(widget: string, filters: readonly ColumnFilter[]): void;
  };
  /** The order of a table's columns that the person keeps, when the host keeps one. */
  columnOrder: PageViewProps["columnOrder"];
  remove(id: string): void;
  duplicate(id: string): void;
  nameOf(id: string): string;
  /** What a Search and filter widget is given, for the filters it declares. */
  hostFor(filters: readonly PageFilter[]): FilterHost;
  /** A widget drawn at its own height (a Search and filter) says how tall it is, in pixels. */
  measured(id: string, pixels: number): void;
}

/**
 * What a widget draws, measured when `on`: its height is told as it changes (a filter bar that
 * wraps on a narrow page), so the page can draw it as tall as it is. Otherwise only what it draws.
 */
function Measured({
  on,
  onSize,
  children,
}: {
  on: boolean;
  onSize: (pixels: number) => void;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const told = useRef(onSize);
  told.current = onSize;
  useEffect(() => {
    const node = box.current;
    if (!on || !node || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => told.current(node.offsetHeight));
    watch.observe(node);
    return () => watch.disconnect();
  }, [on]);
  return on ? (
    <div ref={box} className="shrink-0">
      {children}
    </div>
  ) : (
    children
  );
}

/** Whether an event is for this cell and not for a widget drawn inside it. */
const isOwn = (event: { target: EventTarget | null; currentTarget: EventTarget }) =>
  (event.target as HTMLElement | null)?.closest?.("[data-widget-cell]") === event.currentTarget;

function Cell({
  ctx,
  widget,
  entry,
  at,
  held,
  lifted,
  over,
  arriving,
  narrow,
  selected,
  handlers,
  fade,
  hiddenFor,
  span,
  place,
}: {
  ctx: GridContext;
  /** While building "View as" a group that may not see it: drawn faded, saying so ("Hidden for Billing"). */
  hiddenFor: string | undefined;
  /** How many of the phone's two columns it takes. */
  span: 1 | 2;
  /** While building, what decides when the widget is shown: it is drawn faded, with this said. */
  fade: string | undefined;
  widget: PageWidget;
  entry: ViewEntry | undefined;
  at: Box;
  held: boolean;
  /** Being dragged: it keeps this size and follows the pointer, over the place it would land. */
  lifted: { width: number; height: number } | undefined;
  /** It holds what is being dragged, which is drawn over its neighbours too. */
  over: boolean;
  /** It is new on the page since the page was opened: it fades in where it lands. */
  arriving: boolean;
  narrow: boolean;
  selected: boolean;
  /** A container's: the drawing of what it holds, in `tab` for Tabs. */
  place: ((tab?: string) => React.ReactNode) | undefined;
  handlers: {
    onPointerDown: (event: React.PointerEvent<HTMLElement>, how: HowMoved) => void;
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  };
}) {
  const {
    client,
    filterValues,
    refreshKey,
    emptyMessage,
    editing,
    onEvent,
    run,
    record,
    thisRow,
    thisFacts,
    user,
    onRecord,
    recordState,
    reportRecord,
    onClose,
    overRecord,
  } = ctx;
  const definition =
    (widget.version !== undefined ? entry?.versions?.get(widget.version) : undefined) ??
    entry?.definition;
  // A container is drawn on the page as it is, its heading and what it holds, with no card.
  const container = place !== undefined;
  // A widget drawn on the page as it is, with no card: a button.
  const bare = definition?.layout.frame === "none" || container;
  // A Text is as tall as its words, and no shorter than its place, unless its height was set by hand.
  const growsWithText = widget.type === "core/text" && !hasSetHeight(widget);
  // A form in a published modal or sheet is the overlay's own content: the overlay is its card
  // and its only scroller, so it has no frame, no padding and no scroll box of its own.
  const flat = onClose !== undefined && editing === undefined && widget.type === "core/form";
  // Whether it arrived is as of when it first drew: the next draw must not stop its fade.
  const [arrived] = useState(arriving);
  // A widget added before its source was chosen has nothing to ask for yet.
  // A summary with fewer values or breakdowns than it needs (a pivot broken down one way) is not
  // finished either.
  // A widget that reads the page's record has nothing to ask for when no record is chosen: it is
  // not asked (the server would say there is no such record), and says so.
  const noRecord =
    record === undefined && Object.values(widget.data ?? {}).some((one) => "record" in one.source);
  const waiting =
    definition !== undefined &&
    Object.entries(definition.data).some(([input, declared]) => {
      const given = widget.data?.[input];
      if (!given) return declared.required !== false;
      if (declared.shape !== "summary" || !("visual" in given.source)) return false;
      const { measures = [], groupBy = [] } = given.source.visual;
      return (
        measures.length < (declared.values?.min ?? 1) ||
        groupBy.length < (declared.breakdowns?.min ?? 0)
      );
    });
  // The rows chosen in the tables and lists this widget's sources follow (`{ selected }`).
  const follows = Object.values(widget.data ?? {}).flatMap((given) =>
    "selected" in given.source ? [given.source.selected] : [],
  );
  const chosenAsked = Object.fromEntries(
    follows.flatMap((id) => (ctx.chosen[id] !== undefined ? [[id, ctx.chosen[id]]] : [])),
  ) as Record<string, string>;
  // Filters it does not follow are not why it is empty.
  const filtered = Object.values(widget.data ?? {}).some((given) =>
    given.filters?.some((one) => ctx.holding.has(one.filter)),
  );
  const reading = useWidgetData({
    client,
    widget,
    reads:
      definition !== undefined && Object.keys(definition.data).length > 0 && !waiting && !noRecord,
    filterValues,
    refreshKey,
    // A table says what it says when empty, in the words its maker chose; filters that narrow
    // what it reads are said first (what was searched for, or the filters).
    emptyMessage:
      !(ctx.offer && filtered) &&
      widget.type === "core/table" &&
      typeof widget.config?.empty === "string" &&
      widget.config.empty
        ? widget.config.empty
        : filtered
          ? emptyMessage
          : "There is nothing here yet.",
    chosen: Object.keys(chosenAsked).length > 0 ? chosenAsked : undefined,
    kept: ctx.kept,
    // A reader's filters by column: for a page that is read, not one being built, and unless the
    // table's author turned them off.
    ...(editing === undefined && widget.config?.filterByColumn !== false
      ? {
          columnFilters: ctx.columnFilters.of(widget.id),
          onColumnFilters: (filters: readonly ColumnFilter[]) =>
            ctx.columnFilters.set(widget.id, filters),
        }
      : {}),
  });
  const building = editing !== undefined;
  // On the canvas a widget is one stop for the keyboard: Enter goes in, Esc comes out.
  const oneStop = useOneStop(building);
  // A Section the reader folded is folded as they left it, whatever the page says it starts as.
  const folds = container && widget.config?.folds === true;
  const config = {
    ...definition?.defaults,
    ...widget.config,
    ...(folds ? { folded: ctx.fold.folded(widget) } : {}),
    // On a phone the filters sit behind one "Filters · n" button, beside the search. A search alone stays a box.
    ...(narrow && definition?.role === "filters" && hasMoreThanSearch(widget.config?.filters)
      ? { sit: "button" }
      : {}),
  };
  // Who the page is judged for: the builder's own view as a group, or the person looking.
  const actor = ctx.viewing?.user ?? user;
  const View = entry?.View;
  const emit = (event: string, payload: EventPayload) => {
    // A container's fold is the host's, which keeps it for the reader.
    if (folds && event === "fold") {
      const folded = (payload as { group?: { folded?: unknown } }).group?.folded;
      if (!building && typeof folded === "boolean") ctx.fold.set(widget.id, folded);
      return;
    }
    // A column heading clicked while building is the builder's: it opens that column's settings.
    if (building && event === "column") {
      const column = (payload as { group?: { column?: unknown } }).group?.column;
      if (typeof column === "string") editing?.onColumn?.(widget.id, column);
      return;
    }
    // Events are for a page that is read, and only those the definition declares.
    if (building || !definition || !(event in definition.events)) return;
    // The row clicked in a table or list that another widget follows is the one chosen in it.
    if (event === "rowClick" && ctx.followed.has(widget.id)) {
      const chosenId = recordOf(payload);
      if (chosenId) ctx.choose(widget.id, chosenId);
    }
    if (widget.on?.[event]) {
      const id = recordOf(payload);
      void run({
        widget,
        at: `on/${event}`,
        record: id,
        row: id ? lookup(id) : undefined,
        facts: factsOf(rowsRead ?? recordRead) ?? thisFacts,
        group: groupOf(payload),
        input: groupInput,
        // A tenant's frame can send an event with no click: what it would change is confirmed first.
        ...(widget.type.startsWith("x/")
          ? { gate: { widget: name, event, label: definition.events[event]?.label } }
          : {}),
        ...amongOf(),
      });
    }
    onEvent?.(widget.id, event, payload);
  };
  // The rows the widget read, to find a row by its id and to step through them.
  const rowsRead = Object.values(reading.read ?? {}).find((wire) => wire.shape === "rows");
  // A record the widget read (a Record detail's) is found too, and the page's own record:
  // a confirmation names what it is about ("Mark INV-9339 as paid?").
  const recordRead = Object.values(reading.read ?? {}).find((wire) => wire.shape === "record");
  // It follows the row chosen in a table, and none is.
  const unchosen =
    recordRead?.shape === "record" && recordRead.record === null
      ? follows.find((id) => ctx.chosen[id] === undefined)
      : undefined;
  // The record the view is drawn for. Another one starts the view again, so that nothing opened,
  // typed or chosen for the one before is still there. A frame of the tenant's own is told instead,
  // and a form that makes a record is about none: it keeps what was typed.
  const makes = widget.config?.mode === "create";
  const shownRecord =
    recordRead?.shape === "record" && !makes && !widget.type.startsWith("x/")
      ? String(recordRead.record?.id ?? "")
      : undefined;
  // The next record is chosen and not read yet: what is drawn is the one before.
  const before =
    reading.ofAnother ||
    (record !== undefined &&
      recordRead?.shape === "record" &&
      recordRead.record != null &&
      Object.values(widget.data ?? {}).some((one) => "record" in one.source) &&
      String(recordRead.record.id) !== record);
  // What a view holds that was typed and not saved, in the words to say if it goes with its record.
  const unsaved = useRef<string>(undefined);
  const reportUnsaved = useCallback((words: string | undefined) => {
    unsaved.current = words;
  }, []);
  // The record on screen may no longer be read: nobody left the field that is open on it.
  const taken = useRef(false);
  taken.current = reading.state.status === "forbidden" && !before && !widget.type.startsWith("x/");
  const toast = useToastIfAny();
  const wasShown = useRef(shownRecord);
  const gone = before && reading.state.status !== "ready" && reading.state.status !== "loading";
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once, as the record goes; before the new view reports its own
  useLayoutEffect(() => {
    if (wasShown.current === shownRecord && !gone) return;
    wasShown.current = shownRecord;
    if (unsaved.current) toast?.info(unsaved.current);
    unsaved.current = undefined;
  }, [shownRecord, gone]);
  const lookup = (id: string) =>
    rowsRead?.rows.find((row) => row.id === id) ??
    (recordRead?.shape === "record" && recordRead.record?.id === id
      ? recordRead.record
      : undefined) ??
    (thisRow?.id === id ? thisRow : undefined);
  const amongIds = () =>
    rowsRead?.rows.map((row) => row.id).filter((id): id is string => typeof id === "string");
  const rowsInput = Object.entries(reading.read ?? {}).find(
    ([, wire]) => wire.shape === "rows",
  )?.[0];
  /** The list a row was clicked in: its ids, how many rows there are in all, and how to read the ones not loaded yet. */
  const amongOf = () => {
    const ids = amongIds();
    if (!ids) return {};
    let cursor = rowsRead?.next;
    const input = rowsInput;
    return {
      among: ids,
      ...(rowsRead?.total !== undefined ? { amongTotal: rowsRead.total } : {}),
      ...(cursor !== undefined && input !== undefined
        ? {
            amongMore: async () => {
              if (cursor === undefined) return [];
              const more = await reading.readAfter(input, cursor);
              cursor = more?.next;
              return (more?.rows ?? [])
                .map((row) => row.id)
                .filter((id): id is string => typeof id === "string");
            },
          }
        : {}),
    };
  };
  // The summary input a clicked group belongs to: the rows behind it are read for that input.
  const groupInput = Object.entries(definition?.data ?? {}).find(
    ([, declared]) => declared.shape === "summary",
  )?.[0];
  // A widget that shows the page's record tells the page what it holds, for `when` and `{column}`.
  const seen = reading.read;
  // biome-ignore lint/correctness/useExhaustiveDependencies: told again only when something new was read
  useLayoutEffect(() => {
    if (!record) return;
    for (const wire of Object.values(seen ?? {})) {
      if (wire.shape === "record" && wire.record && String(wire.record.id) === record)
        onRecord(wire.record, factsOf(wire));
    }
  }, [seen, record]);
  // It says where the read is too, before the page is painted: an action that needs the record waits.
  const readsRecord = record !== undefined && readsThis(widget);
  const { status } = reading.state;
  const readNow =
    status === "loading" || (status === "ready" && before)
      ? "loading"
      : status === "failed" || status === "forbidden" || recordRead?.record === null
        ? "failed"
        : undefined;
  const reads = readsRecord ? readNow : undefined;
  const waits = (at: string, row: unknown) =>
    building ? undefined : waitsForRecord(actionAt(widget, at), recordState, row !== undefined);
  useLayoutEffect(() => {
    if (reads === undefined) return;
    reportRecord(widget.id, reads);
    return () => reportRecord(widget.id, undefined);
  }, [reads, reportRecord, widget.id]);
  // What views read beyond the contract's props: how to close the sheet they are in, and which row is open.
  const chosenHere = ctx.followed.has(widget.id) ? ctx.chosen[widget.id] : undefined;
  const selectedRecord =
    overRecord && lookup(overRecord)
      ? overRecord
      : chosenHere && lookup(chosenHere)
        ? chosenHere
        : undefined;
  const keptOrder = ctx.columnOrder;
  const extras = {
    ...(onClose ? { close: onClose } : {}),
    ...(building ? {} : { unsaved: reportUnsaved }),
    ...(keptOrder && !building
      ? {
          columns: {
            order: keptOrder.of(widget.id),
            set: (order: readonly string[] | undefined) => keptOrder.set(widget.id, order),
          },
        }
      : {}),
    ...(selectedRecord ? { selectedRecord } : {}),
    ...(definition?.role === "filters"
      ? {
          filters: ctx.hostFor(
            Array.isArray(widget.config?.filters) ? (widget.config.filters as PageFilter[]) : [],
          ),
        }
      : {}),
  };
  const name = nameOf(widget, definition);
  // Building: a table or list says what a click on a row does.
  const opened = widget.on?.rowClick?.steps.find((step) => step.do === "open");
  const opens =
    building && definition && "rowClick" in definition.events && opened?.do === "open"
      ? (ctx.pages?.find((one) => one.id === opened.page)?.title ?? opened.page)
      : undefined;
  const style = (lifted
    ? { "--col": "auto", "--row": "auto", ...lifted }
    : {
        "--col": `${at.x + 1} / span ${at.w}`,
        "--row": `${at.y + 1} / span ${at.h}`,
      }) as unknown as CSSProperties;
  const tab = container
    ? {
        tab: {
          open: ctx.tab.open(widget),
          choose: (to: string) => ctx.tab.choose(widget.id, to),
        },
      }
    : {};
  return (
    <Card
      bare={bare || flat}
      building={building}
      ref={oneStop.ref}
      aria-label={name}
      // What is held follows the pointer, and is not played from where it was.
      data-flip-key={held ? undefined : widget.id}
      data-lifted={lifted ? "" : undefined}
      data-widget-cell={widget.id}
      data-selected={selected ? "" : undefined}
      style={style}
      // A view may size what it draws by its cell's width: the container named `cell`.
      className={`@container/cell ${lifted ? "absolute top-0 left-0" : "relative"} flex min-h-0 min-w-0 flex-col ${calloutEdge(widget.type, widget.config)} ${span === 2 ? "col-span-2" : ""} @2xl/page:@md/grid:[grid-column:var(--col)] @2xl/page:@md/grid:[grid-row:var(--row)] ${
        selected ? "ring-2 ring-action" : building ? "hover:ring-1 hover:ring-action/40" : ""
      } ${fade ? "opacity-60" : ""} ${hiddenFor ? "opacity-40" : ""} ${held ? "layer-sticky shadow-drag" : over ? "layer-sticky" : ""} ${arrived ? "animate-arrive" : ""} ${
        building
          ? editing?.readOnly
            ? "cursor-default select-none"
            : "cursor-grab touch-pan-y select-none active:cursor-grabbing"
          : ""
      }`}
      {...(building
        ? {
            role: "group",
            tabIndex: 0,
            // A press, a click or a key inside a widget in this one is that widget's, not this one's.
            onClick: (event: React.MouseEvent<HTMLElement>) => {
              if (isOwn(event)) editing?.onSelect(widget.id);
            },
            // Arriving by keyboard chooses it, so that the keys that follow are for it.
            ...(editing?.onEditText && widget.type === "core/text"
              ? {
                  onDoubleClick: (event: React.MouseEvent<HTMLElement>) => {
                    if (isOwn(event) && !isControl(event.target)) editing.onEditText?.(widget.id);
                  },
                }
              : {}),
            onFocus: (event: React.FocusEvent<HTMLElement>) => {
              oneStop.props.onFocus?.(event);
              if (event.target === event.currentTarget && !selected)
                editing?.onSelect(widget.id, "focus");
            },
            onBlur: oneStop.props.onBlur,
            onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
              if (isOwn(event)) handlers.onPointerDown(event, "move");
            },
            onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
              oneStop.props.onKeyDown?.(event);
              if (isOwn(event) && !event.defaultPrevented) handlers.onKeyDown(event);
            },
          }
        : {})}
    >
      <Frame
        widget={widget}
        definition={definition}
        reading={
          recordRead
            ? { ...reading, keepsView: makes || (reading.keepsView === true && !before) }
            : reading
        }
        selected={selected}
        building={building}
        onRename={
          editing && !editing.readOnly ? (title) => editing.onRename(widget.id, title) : undefined
        }
        tabbable={!narrow}
        container={container}
        flat={flat}
        opens={opens}
        offer={ctx.offerAt === widget.id && filtered ? ctx.offer : undefined}
        quiet={filtered && ctx.emptied.size > 1 && ctx.offerAt !== widget.id}
        onEmpty={(empty) => ctx.reportEmpty(widget.id, empty && filtered)}
      >
        {noRecord ? (
          <p className="m-0 text-ink-muted">
            {building
              ? "No record to show yet. Choose a sample record."
              : "Open a record to see it here."}
          </p>
        ) : waiting ? (
          <p className="m-0 text-ink-muted">
            {building ? "Choose what it shows in Data." : "Nothing is set up here yet."}
          </p>
        ) : unchosen !== undefined ? (
          <p className="m-0 text-ink-muted">
            {`Choose a row in ${ctx.nameOf(unchosen)} to see it here.`}
          </p>
        ) : View ? (
          <Measured
            on={
              entry?.definition.role === "filters" ||
              entry?.definition.role === "container" ||
              growsWithText
            }
            // A text's card is its content and the card's own room around it (its padding, and its heading).
            onSize={(pixels) =>
              ctx.measured(
                widget.id,
                growsWithText ? pixels + 28 + (widget.title || widget.subtitle ? 36 : 0) : pixels,
              )
            }
          >
            <View
              key={shownRecord}
              config={config}
              data={reading.data}
              {...(widget.type.startsWith("x/") ? { state: reading.state } : {})}
              size={{ w: at.w, h: at.h, narrow }}
              emit={emit}
              building={building}
              {...(building && ctx.viewing ? { viewing: true } : {})}
              {...(widget.title ? { title: widget.title } : {})}
              {...(widget.version ? { version: widget.version } : {})}
              {...extras}
              {...(place ? { place } : {})}
              {...tab}
              {...(building ? {} : { refresh: () => ctx.refresh() })}
              {...(building || !client.decide
                ? {}
                : {
                    decide: (id: string, decision: "approve" | "reject", comment?: string) =>
                      ctx.decide(widget.id, id, decision, comment),
                  })}
              {...(building || !client.act
                ? {}
                : {
                    act: (
                      at: string,
                      given?: {
                        record?: string;
                        records?: readonly string[];
                        inputs?: Readonly<Record<string, unknown>>;
                      },
                    ) =>
                      taken.current
                        ? Promise.resolve({
                            ok: false as const,
                            message: "You may not see this record any more.",
                          })
                        : run({
                            widget,
                            at,
                            record: given?.record,
                            // Several rows chosen: the first stands for them in the confirmation.
                            ...(given?.records ? { records: given.records } : {}),
                            row:
                              (given?.record ?? given?.records?.[0])
                                ? lookup((given.record ?? given.records?.[0]) as string)
                                : record
                                  ? thisRow
                                  : undefined,
                            facts: factsOf(rowsRead ?? recordRead) ?? thisFacts,
                            input: groupInput,
                            inputs: given?.inputs,
                            ...amongOf(),
                          }),
                  })}
              can={(at, row) =>
                // Typed for the record on screen, a field and a form are saved to it still.
                (!before || at === "config/edit" || at === "config/submit") &&
                !waits(at, row) &&
                ((building && !ctx.viewing) || mayRun(actionAt(widget, at), actor)) &&
                holds(
                  actionAt(widget, at)?.when,
                  { this: record ? thisRow : null, event: row },
                  actor,
                )
              }
              why={(at, row) => {
                const denied =
                  building && !ctx.viewing
                    ? undefined
                    : whyNotRun(
                        actionAt(widget, at),
                        actor,
                        ctx.groupNames,
                        at === "config/edit" ? "edit this" : "do this",
                      );
                if (denied) return denied;
                if (before) return "The record is loading.";
                const wait = waits(at, row);
                if (wait) return wait;
                const when = actionAt(widget, at)?.when;
                const records = { this: record ? thisRow : null, event: row };
                const failing = (when ?? []).filter((one) => !holds([one], records, actor));
                return failing.length > 0
                  ? `Only when ${failing.map((one) => conditionWords(one)).join(" and ")}.`
                  : undefined;
              }}
              listens={(event) =>
                !building &&
                (widget.on?.[event] !== undefined ||
                  (event === "rowClick" && ctx.followed.has(widget.id)))
              }
              {...(user
                ? {
                    viewer: {
                      id: user.id,
                      ...(user.email ? { email: user.email } : {}),
                      ...(user.name ? { name: user.name } : {}),
                    },
                  }
                : {})}
              {...(client.choices
                ? {
                    choices: (
                      input: string,
                      column: string,
                      search: string,
                      chosen?: readonly string[],
                    ): Promise<Choices> =>
                      client.choices?.(widget.id, input, column, search, chosen) ??
                      Promise.resolve([]),
                  }
                : {})}
            />
          </Measured>
        ) : null}
      </Frame>
      {fade ? (
        <p className="m-0 px-3 pb-2 text-meta text-ink-muted">Shown only when {fade}</p>
      ) : null}
      {hiddenFor ? (
        <span
          data-hidden-for=""
          className="pointer-events-none absolute top-1 left-1 layer-sticky rounded-inner bg-sunken px-1.5 text-meta text-ink-muted"
        >
          {hiddenFor}
        </span>
      ) : building && seenByTag(widget.rules, ctx.groupNames) ? (
        <span
          data-seen-by=""
          // On the top edge, as a label on it, so that it is not over the widget's own heading or its chip.
          className="pointer-events-none absolute top-0 left-3 layer-sticky max-w-[calc(100%-1.5rem)] -translate-y-1/2 truncate rounded-inner border border-line bg-surface px-1.5 text-meta leading-4 text-ink-muted"
          title={seenByTag(widget.rules, ctx.groupNames)}
        >
          {seenByTag(widget.rules, ctx.groupNames)}
        </span>
      ) : null}
      {(selected || held) && !editing?.readOnly ? (
        <>
          <span
            aria-hidden="true"
            data-chrome="handle"
            className="pointer-events-none absolute -top-3 left-1/2 layer-sticky flex h-4 w-7 -translate-x-1/2 items-center justify-center rounded-inner bg-action text-action-ink"
          >
            <GripHorizontal size={14} />
          </span>
          {!narrow ? (
            <span
              aria-hidden="true"
              data-chrome="resize"
              title="Drag to change its size"
              className="absolute -right-1 -bottom-1 layer-sticky size-2.5 cursor-nwse-resize touch-none rounded-none border border-canvas bg-action after:absolute after:-inset-2 after:content-['']"
              onPointerDown={(event) => {
                event.stopPropagation();
                handlers.onPointerDown(event, "stretch");
              }}
            />
          ) : null}
          {lifted ? null : (
            <span
              aria-hidden="true"
              data-chrome="size"
              className="pointer-events-none absolute top-[calc(100%+4px)] right-2 layer-sticky rounded-inner border border-line-strong bg-raised px-2 py-0.5 font-mono text-meta leading-4 whitespace-nowrap text-ink @max-[11rem]/cell:px-1 @max-[11rem]/cell:text-tag"
            >
              {narrow ? (span === 2 ? "Full width" : "Half width") : sizeWords(at)}
            </span>
          )}
        </>
      ) : null}
    </Card>
  );
}

/** What a page remembers of how a Section was left, for the reader, in this browser. Never needed: every access may fail. */
function foldStored(key: string): boolean | undefined {
  try {
    const value = window.localStorage.getItem(key);
    return value === "1" ? true : value === "0" ? false : undefined;
  } catch {
    return undefined;
  }
}
function foldKept(key: string, folded: boolean) {
  try {
    window.localStorage.setItem(key, folded ? "1" : "0");
  } catch {
    // Not kept: it is folded for now, and starts as the page says after a reload.
  }
}

/**
 * Widgets on twelve columns: the page's own, or, inside a container, that container's (or one
 * tab of it). The one piece that draws a grid, so a container's is the page's: the same classes,
 * the same reading order on a phone, the same container query by the room it is given, the
 * same places and the same moves. Each widget in it is drawn as any widget of the page is.
 */
function WidgetGrid({
  ctx,
  widgets,
  inner,
  gridRef,
}: {
  ctx: GridContext;
  /** What is on this grid, as it is drawn. */
  widgets: readonly PageWidget[];
  /** Absent for the page's own grid. */
  inner?: { container: string; tab?: string };
  /** The page's grid is measured by the page too. */
  gridRef?: RefObject<HTMLDivElement | null>;
}) {
  const own = useRef<HTMLDivElement>(null);
  const ref = gridRef ?? own;
  // A container's grid is narrow where the page is, or where it has less room than a phone.
  const tight = useNarrow(ref, inner ? INNER_NARROW_REM : NARROW_REM);
  const narrow = inner ? tight || ctx.narrow : tight;
  const { editing, placement, drawn } = ctx;
  // Top to bottom and left to right, so the page reads in order without the grid.
  // On a phone: by priority, then by the phone's own places (narrow.ts).
  const ordered = useMemo(
    () =>
      narrow
        ? phoneOrder(widgets)
        : [...widgets].sort((a, b) => a.at.y - b.at.y || a.at.x - b.at.x),
    [widgets, narrow],
  );
  // On a phone one that would stand alone in a row takes it whole; what is hidden stands in the way of a pairing, drawn or not.
  const spans = useMemo(
    () =>
      narrow
        ? phoneSpans(ordered, (one) => hiddenOnPhone(one, ctx.registry.get(one.type)?.definition))
        : new Map<string, 1 | 2>(),
    [narrow, ordered, ctx.registry],
  );
  // A press on a widget on the phone, dragged up or down and let go, reads it before the one it
  // was let go above (or last): written as the phone's own place, once it is asked about.
  const reorderOnPhone = (event: React.PointerEvent<HTMLElement>, id: string) => {
    if (
      event.pointerType !== "mouse" ||
      event.button !== 0 ||
      inner ||
      !editing ||
      editing.readOnly
    )
      return;
    const startY = event.clientY;
    const stop = () => {
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", onEscape, true);
    };
    // Esc and a cancelled pointer let go of it where it was: nothing is written.
    const onEscape = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      stop();
    };
    const done = (up: PointerEvent) => {
      stop();
      if (Math.abs(up.clientY - startY) < 8) return;
      const cells = [...(ref.current?.children ?? [])].filter(
        (node): node is HTMLElement =>
          node instanceof HTMLElement && node.dataset.widgetCell !== undefined,
      );
      const target = cells.find((cell) => {
        if (cell.dataset.widgetCell === id) return false;
        const box = cell.getBoundingClientRect();
        return up.clientY < box.top + box.height / 2;
      });
      const ids = ordered.map((one) => one.id);
      const before = target?.dataset.widgetCell;
      // Where it already is: nothing to write.
      const next = ids[ids.indexOf(id) + 1];
      if (before === next) return;
      ctx.movePhone(id, before);
    };
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", onEscape, true);
  };
  const stepOnPhone = (id: string, by: -1 | 1) => {
    const ids = ordered.map((one) => one.id);
    const at = ids.indexOf(id) + by;
    if (at < 0 || at >= ids.length) return;
    ctx.movePhone(id, by < 0 ? ids[at] : ids[at + 1]);
  };
  useFlip(JSON.stringify(ordered.map((one) => ({ id: one.id, at: one.at }))), { ref });
  const into: WidgetIn | undefined = inner
    ? { widget: inner.container, ...(inner.tab !== undefined ? { tab: inner.tab } : {}) }
    : undefined;
  const landingHere =
    ctx.landing !== undefined &&
    ctx.landing.in?.widget === into?.widget &&
    ctx.landing.in?.tab === into?.tab;
  const grid = (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the empty page lets go of the chosen widget; Esc does the same from the keyboard
    // biome-ignore lint/a11y/noStaticElementInteractions: as above
    <div
      ref={ref}
      {...(inner
        ? {
            "data-grid-in": inner.container,
            ...(inner.tab !== undefined ? { "data-grid-tab": inner.tab } : {}),
          }
        : {})}
      className={`relative grid grid-cols-2 gap-3 ${
        // In a published modal or sheet the overlay is the one scroller: rows are as tall as what is in them.
        ctx.onClose && !editing ? "" : "@2xl/page:@md/grid:auto-rows-[2.5rem]"
      } @2xl/page:@md/grid:grid-cols-12 ${inner && editing ? "min-h-10 rounded-inner" : ""} ${
        inner && landingHere ? "outline-2 outline-dashed outline-action/50 outline-offset-2" : ""
      }`}
      onClick={(event) => {
        if (editing && event.target === event.currentTarget) editing.onSelect(undefined);
      }}
    >
      {inner && editing && widgets.length === 0 ? (
        <p className="m-0 flex min-h-10 items-center justify-center rounded-inner bg-sunken/50 px-3 text-body-sm text-ink-muted [grid-column:1/-1]">
          Drag a widget here
        </p>
      ) : null}
      {ordered.map((widget) => {
        // What is carried or dragged in from elsewhere lands where this says.
        if (widget.id === CARRIED) {
          return ctx.landing ? (
            <Landing key={CARRIED} card={ctx.landing.card} at={widget.at} />
          ) : null;
        }
        const entry = ctx.registry.get(widget.type);
        // On a phone a widget its layout (or else its definition) hides is not shown at all; building, a dashed place-holder stands in, which chooses it.
        if (narrow && hiddenOnPhone(widget, entry?.definition)) {
          if (!editing) return null;
          return (
            <HiddenOnPhone
              key={widget.id}
              id={widget.id}
              name={ctx.nameOf(widget.id)}
              selected={editing.selected === widget.id}
              onSelect={() => editing.onSelect(widget.id)}
            />
          );
        }
        // Served, a widget whose conditions do not hold is not drawn; building, it is drawn faded and says when.
        const showWhen = widget.rules?.showWhen;
        if (!editing && !ctx.shownNow(widget)) return null;
        if (!editing && !seenByUser(widget.rules, ctx.user)) return null;
        // Building as a group: a widget it may not see is drawn faded, and says for whom it is hidden.
        const viewing = ctx.viewing;
        const hiddenFor =
          editing && viewing
            ? !seenByUser(widget.rules, viewing.user) ||
              !holds(
                (showWhen ?? []).filter((one) => "user" in one),
                {},
                viewing.user,
              )
              ? `Hidden for ${viewing.name}`
              : undefined
            : undefined;
        const fade =
          editing && showWhen && showWhen.length > 0
            ? showWhen
                .map((one) => conditionWords(one, (field) => field.replace(/_/g, " ")))
                .join(" and ")
            : undefined;
        const selected = editing?.selected === widget.id;
        const stored = ctx.stored.get(widget.id) ?? widget;
        const holding = placement.held?.id === widget.id ? placement.held : undefined;
        const container = entry?.definition.role === "container";
        return (
          <Cell
            key={widget.id}
            ctx={ctx}
            widget={widget}
            entry={entry}
            at={widget.at}
            held={holding !== undefined}
            lifted={holding?.size}
            over={
              placement.held !== undefined &&
              ctx.stored.get(placement.held.id)?.in?.widget === widget.id
            }
            arriving={editing !== undefined && !ctx.known.has(widget.id)}
            narrow={narrow}
            selected={selected}
            fade={fade}
            hiddenFor={hiddenFor}
            span={narrow ? (spans.get(widget.id) ?? 2) : 2}
            place={
              container
                ? (tab) => (
                    <WidgetGrid
                      ctx={ctx}
                      inner={{ container: widget.id, ...(tab !== undefined ? { tab } : {}) }}
                      widgets={childrenOf(drawn, widget.id, tab)}
                    />
                  )
                : undefined
            }
            handlers={{
              onPointerDown: (event, how) => {
                // On a phone a press is a click, or a drag up or down that reorders it.
                if (narrow && how === "move") return reorderOnPhone(event, widget.id);
                placement.grab(
                  event,
                  widget.id,
                  // What is stretched starts at the size it is drawn at: a Text's words may hold it open.
                  how === "stretch" ? { ...stored.at, h: widget.at.h } : stored.at,
                  how,
                  widget.in,
                  nameOf(widget, entry?.definition),
                );
              },
              onKeyDown: (event) => {
                if (!editing || isControl(event.target)) return;
                if (
                  narrow &&
                  !inner &&
                  (event.key === "ArrowUp" || event.key === "ArrowDown") &&
                  !event.metaKey &&
                  !event.ctrlKey
                ) {
                  event.preventDefault();
                  stepOnPhone(widget.id, event.key === "ArrowUp" ? -1 : 1);
                } else if (event.key === "Escape") {
                  editing.onSelect(undefined);
                } else if (event.key === "Delete") {
                  event.preventDefault();
                  ctx.remove(widget.id);
                } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d") {
                  // The browser's own answer to this is a bookmark.
                  event.preventDefault();
                  ctx.duplicate(widget.id);
                } else if (!event.metaKey && !event.ctrlKey) {
                  placement
                    .keys(
                      widget.id,
                      nameOf(widget, entry?.definition),
                      event.shiftKey ? { ...stored.at, h: widget.at.h } : stored.at,
                      stored.in,
                    )
                    .onKeyDown(event);
                }
              },
            }}
          />
        );
      })}
    </div>
  );
  // The page lays itself out by the room it is given, not by the window's width: an app served
  // full-width and a preview drawn at a phone's width both get the layout of their size. What is
  // in a container is laid out as the page is, so a Section's row is a row wherever the page's is,
  // unless the container itself has less room than a phone.
  return (
    <div
      className={
        inner
          ? "@container/grid min-w-0"
          : "[container-name:page_grid] [container-type:inline-size] min-w-0"
      }
    >
      {grid}
    </div>
  );
}

const gridKey = (into: WidgetIn | undefined) => gridOf({ in: into });

/**
 * A page: its widgets on twelve columns. Each widget reads its
 * own data, under the viewer's permissions, from the client. A Section or Tabs holds widgets
 * on a grid of its own, drawn the same way. With `editing` it
 * is the builder's canvas: a click chooses a widget, which is dragged by
 * itself (into a Section or a tab, or out of one) and stretched by its
 * corner, moved a cell with the arrows, changed in
 * size with Shift and the arrows, copied with ⌘D or Ctrl+D, removed with
 * Delete, and let go with Esc.
 */
/** What a widget read of its columns and of the names references point at: the words of a confirmation. */
const factsOf = (
  wire: WireData | undefined,
): { columns: ColumnInfo[]; names?: Record<string, Record<string, string>> } | undefined =>
  wire?.shape === "rows" || wire?.shape === "record"
    ? { columns: wire.columns, ...(wire.names ? { names: wire.names } : {}) }
    : undefined;

/** Nothing, no words and `null` are one value: the filter narrows nothing. */
const sameValue = (a: unknown, b: unknown) => {
  const norm = (value: unknown) =>
    JSON.stringify(value === undefined || value === "" ? null : value);
  return norm(a) === norm(b);
};

export function PageView({
  widgets: given,
  device,
  viewAs,
  groupNames,
  filters,
  registry,
  client,
  filterValues,
  onFilterValues: onValuesGiven,
  refreshKey = 0,
  onActed,
  filterOptions,
  filterFormats,
  onEvent,
  record,
  user,
  onNavigate,
  over,
  overlay,
  overRecord,
  pages,
  tabs: tabHost,
  ask: askHost,
  columnFilters: filtersHost,
  columnOrder,
  foldKey,
  editing,
}: PageViewProps) {
  // A table's filters by column: the host's (in its address), or the page's own.
  const [ownColumnFilters, setOwnColumnFilters] = useState<
    Readonly<Record<string, readonly ColumnFilter[]>>
  >({});
  const columnFiltersNow = filtersHost?.value ?? ownColumnFilters;
  // The tablet draws each widget where its own layout puts it; what is changed there is written back as that layout.
  // Served, the page is a tablet's while it has a tablet's room; a sheet or a modal is not a screen.
  const gridRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(gridRef);
  const tabletRoom = useNarrow(gridRef, TABLET_REM);
  const asTablet =
    device === "tablet" || (device === undefined && !editing && !over && tabletRoom && !narrow);
  const widgets = useMemo(() => (asTablet ? onTablet(given) : given), [given, asTablet]);
  // Building as a group: who the page is judged for. Rows are still the builder's.
  const viewUser = useMemo<ActingUser | undefined>(
    () =>
      editing && viewAs
        ? {
            id: user?.id ?? "builder",
            ...(user?.email ? { email: user.email } : {}),
            // Served, a person's groups come as names (for "user in group" conditions) and as keys (for who may run).
            groups: [viewAs.name, viewAs.key],
          }
        : undefined,
    [editing, viewAs, user],
  );
  // A filter that is set to nothing where it starts as nothing is not set at all: the address
  // never holds `null` for it, and a value it does hold is one that means something (all time
  // over a range that starts on the last 30 days).
  const onFilterValues = useCallback(
    (next: FilterValues) =>
      onValuesGiven(
        Object.fromEntries(
          Object.entries(next).filter(([name, value]) => {
            if (value === undefined) return false;
            if (value !== null && value !== "") return true;
            const filter = filters.find((one) => one.name === name);
            return filter !== undefined && filter.default !== undefined && filter.default !== null;
          }),
        ),
      ),
    [onValuesGiven, filters],
  );
  const [told, setTold] = useState("");
  // The widgets that are empty now: the page offers a way out of its filters once, at the
  // first of them, and the others say it quietly.
  const [emptied, setEmptied] = useState<ReadonlySet<string>>(new Set());
  // Each action that ran makes every widget read again, on top of the host's own refresh.
  const [ran, setRan] = useState(0);
  // The page's record as a widget read it. It is only ever the record the page is open on: after a
  // move to the next one, there is none until that one is read.
  const readRef = useRef<{ row: Readonly<Record<string, unknown>>; facts?: ConfirmFacts }>(
    undefined,
  );
  const recordReads = useRef(new Map<string, "loading" | "failed">());
  const [, setRecordTick] = useState(0);
  const onRecord = useCallback((row: Readonly<Record<string, unknown>>, facts?: ConfirmFacts) => {
    readRef.current = { row, ...(facts ? { facts } : {}) };
    setRecordTick((count) => count + 1);
  }, []);
  const reportRecord = useCallback((widget: string, state: "loading" | "failed" | undefined) => {
    if (state === undefined) recordReads.current.delete(widget);
    else recordReads.current.set(widget, state);
    setRecordTick((count) => count + 1);
  }, []);
  const recordHeld = () =>
    record !== undefined && String(readRef.current?.row.id) === record
      ? readRef.current
      : undefined;
  const thisRow = recordHeld()?.row;
  const thisFacts = recordHeld()?.facts;
  // Read when it is asked, not as of the last draw: a widget says it before the page draws again.
  const recordState = (): RecordState => {
    if (record === undefined) return "none";
    if (recordHeld()) return "ready";
    const states = [...recordReads.current.values()];
    return states.includes("loading") ? "loading" : states.includes("failed") ? "failed" : "none";
  };
  // The row last chosen in each table or list another widget follows, by widget id.
  const [chosen, setChosen] = useState<Readonly<Record<string, string>>>({});
  const followed = useMemo(
    () =>
      new Set(
        widgets.flatMap((one) =>
          Object.values(one.data ?? {}).flatMap((given) =>
            "selected" in given.source ? [given.source.selected] : [],
          ),
        ),
      ),
    [widgets],
  );
  // The question the address names, as a request again: its widget is on this page, and its row is read.
  const findRequest = async (ref: string): Promise<Request | undefined> => {
    const [id = "", at = "", record = ""] = ref.split("|");
    const widget = byIdRef.current.get(id);
    if (!widget || at === "") return undefined;
    const held = recordHeld();
    const facts = held?.facts ? { facts: held.facts } : {};
    if (record === "") return { widget, at, ...(held ? { row: held.row, ...facts } : {}) };
    try {
      const read = await client.read(id, filterValues);
      for (const one of Object.values(read.inputs)) {
        const rows = one.shape === "rows" ? one.rows : one.shape === "record" ? [one.record] : [];
        const row = rows.find((each) => each && String(each.id ?? "") === record);
        const found = factsOf(one);
        if (row) return { widget, at, record, row, ...(found ? { facts: found } : {}) };
      }
    } catch {
      // Not read: it is not asked, as below.
    }
    if (held && String(held.row.id) === record)
      return { widget, at, record, row: held.row, ...facts };
    // The row is not among what is read: a question that cannot name it is not asked again.
    askHost?.set(undefined);
    return undefined;
  };
  const host: ActionsHost = {
    client,
    registry,
    record,
    recordState,
    pages,
    filterValues,
    onFilterValues,
    onNavigate,
    // A host that hears of actions makes every page on screen read again, this one too;
    // otherwise this page does it for itself.
    refresh: () => (onActed ? onActed() : setRan((count) => count + 1)),
    label: (value) => value,
    ...(askHost ? { asked: askHost.open, onAsk: askHost.set, find: findRequest } : {}),
  };
  const actions = useActions(host);
  // What decides whether a widget is shown, as far as the browser knows it.
  // The widgets that read the page's record, and the boxes they are in.
  const readers = useMemo(() => {
    const ids = new Set<string>();
    for (const widget of widgets) {
      if (!readsThis(widget)) continue;
      for (let one: PageWidget | undefined = widget; one && !ids.has(one.id); ) {
        ids.add(one.id);
        const box: string | undefined = one.in?.widget;
        one = widgets.find((other) => other.id === box);
      }
    }
    return ids;
  }, [widgets]);
  /**
   * A rule about the record is not guessed while the record is read, or when it could not be. A
   * widget that reads the record itself is drawn all the same: without it, nothing might read it.
   */
  const shownNow = (widget: PageWidget) => {
    const conditions = widget.rules?.showWhen;
    if (asksOfThis(conditions) && !readers.has(widget.id)) {
      const state = recordState();
      if (state === "loading" || state === "failed") return false;
    }
    return holds(conditions, { this: record ? thisRow : null }, user);
  };
  // Another page's client is another page's rows.
  const kept = useRef(new KeptReads());
  const keptFor = useRef(client);
  if (keptFor.current !== client) {
    keptFor.current = client;
    kept.current = new KeptReads();
  }
  // What each Search and filter widget is given: the filters are drawn where the widget sits.
  const hostFor = useFilterHost({
    filters,
    values: filterValues,
    onValues: onFilterValues,
    client,
    given: filterOptions,
    formats: filterFormats,
    widgets,
    kept: kept.current,
  });
  const roles = useMemo<Roles>(
    () => ({ get: (type: string) => registry.get(type)?.definition }),
    [registry],
  );
  const byId = useMemo(() => new Map(widgets.map((widget) => [widget.id, widget])), [widgets]);
  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  const name = useCallback(
    (id: string) => {
      const widget = byId.get(id);
      return widget ? nameOf(widget, registry.get(widget.type)?.definition) : id;
    },
    [byId, registry],
  );

  // Which tab of each Tabs is open: in the served app's address (a reload and a link keep it),
  // and while building, here.
  const [openTabs, setOpenTabs] = useState<Readonly<Record<string, string>>>({});
  const tabsNow = !editing && tabHost ? tabHost.open : openTabs;
  const openTab = (container: PageWidget) => {
    const ids = tabsOf(container).map((tab) => tab.id);
    // The address (or, building, the builder's choice) wins; then the last tab this person had
    // here on this device (`remember`), then `opensFirst`, then the first.
    const wanted = tabsNow[container.id];
    if (wanted !== undefined && ids.includes(wanted)) return wanted;
    const config = container.config as { remember?: boolean; opensFirst?: string } | undefined;
    const last =
      !editing && config?.remember ? recallTab(user?.id, container.id, foldKey) : undefined;
    for (const one of [last, config?.opensFirst])
      if (one !== undefined && ids.includes(one)) return one;
    return ids[0];
  };
  const chooseTab = (container: string, tab: string) => {
    if (!editing && byId.get(container)?.config?.remember === true)
      rememberTab(user?.id, container, tab, foldKey);
    if (!editing && tabHost) tabHost.choose(container, tab);
    else setOpenTabs((now) => ({ ...now, [container]: tab }));
  };
  // Choosing a widget in a tab that is not open opens that tab; so does the chosen widget being
  // moved onto one (⋯ › Move to), so that it is still in sight.
  const selectedId = editing?.selected;
  const selectedIn = selectedId ? byId.get(selectedId)?.in : undefined;
  const selectedPlace = selectedIn ? `${selectedIn.widget}/${selectedIn.tab ?? ""}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: opened when the choice, or where it is, changes
  useEffect(() => {
    const chosen = selectedId ? byId.get(selectedId) : undefined;
    const container = chosen?.in ? byId.get(chosen.in.widget) : undefined;
    if (chosen?.in?.tab && container && openTab(container) !== chosen.in.tab)
      setOpenTabs((now) => ({ ...now, [container.id]: chosen.in?.tab as string }));
  }, [selectedId, selectedPlace]);

  // A Section folded by its reader stays folded for them: kept in this browser, if it will.
  const [folds, setFolds] = useState<Readonly<Record<string, boolean>>>({});
  const foldedNow = (container: PageWidget): boolean => {
    // Building, a Section is open, so that what is in it can be reached.
    if (editing || container.config?.folds !== true) return false;
    const seen = folds[container.id];
    if (seen !== undefined) return seen;
    const kept = foldKey ? foldStored(`volvel.fold.${foldKey}.${container.id}`) : undefined;
    return kept ?? container.config?.folded === true;
  };
  const setFolded = (container: string, folded: boolean) => {
    setFolds((now) => ({ ...now, [container]: folded }));
    if (foldKey) foldKept(`volvel.fold.${foldKey}.${container}`, folded);
  };

  // Every change the page makes to its widgets: containers kept as tall as what they hold.
  const change = (next: PageWidget[], label: string, pin?: string) => {
    if (!editing || editing.readOnly) return;
    const made = [...fitContainers(next, roles, pin ? { pin } : {})];
    if (device !== "tablet") return editing.onChange(made, label);
    // On the tablet a move is the tablet's own place: it is asked about first, and the desktop's stays.
    const written = intoTablet(given, widgets, made, pin);
    const was = new Map(given.map((widget) => [widget.id, JSON.stringify(widget.layout?.tablet)]));
    const byHand = written.some(
      (widget) =>
        was.has(widget.id) && JSON.stringify(widget.layout?.tablet) !== was.get(widget.id),
    );
    const apply = () => editing.onChange(written, label);
    if (!byHand || !editing.askLayout) return apply();
    void editing.askLayout("tablet").then((yes) => yes && apply());
  };
  /** On the phone: the widget is read before another, or last. Asked about first, and marked as changed by hand. */
  const movePhone = (id: string, before: string | undefined) => {
    if (!editing || editing.readOnly) return;
    const apply = () =>
      editing.onChange(phoneMoved(given, id, before), `Moved ${name(id)} on the phone`);
    if (!editing.askLayout) return apply();
    void editing.askLayout("phone").then((yes) => yes && apply());
  };
  // Where everything is when nothing is held: what a drag is measured against.
  const resting = useRef<readonly PageWidget[]>(widgets);
  const drawnTall = (id: string) =>
    resting.current.find((one) => one.id === id)?.at.h ?? byId.get(id)?.at.h ?? 0;
  const placement = usePlacement({
    grid: gridRef,
    limits: (id) => limitsOf(registry.get(byId.get(id)?.type ?? "")?.definition),
    onGrabbed: (id) => editing?.onSelect(id),
    // A container is not put in another: it has no grid to drop on.
    targets: (id) => {
      const held = byId.get(id);
      const node = gridRef.current;
      if (!node || (held && isContainer(held, roles))) return [];
      const bottomOf = (container: string, tab: string | undefined) =>
        childrenOf(widgets, container, tab)
          .filter((one) => one.id !== id)
          .reduce((low, one) => Math.max(low, one.at.y + one.at.h), 0);
      const grids = [...node.querySelectorAll<HTMLElement>("[data-grid-in]")].flatMap((grid) => {
        const widget = grid.dataset.gridIn as string;
        const tab = grid.dataset.gridTab;
        const rest = resting.current.find((one) => one.id === widget)?.at;
        return rest
          ? [
              {
                into: { widget, ...(tab !== undefined ? { tab } : {}) },
                node: grid,
                bottom: bottomOf(widget, tab),
                rest,
              },
            ]
          : [];
      });
      // Each tab of a Tabs that is not open, by its name in the strip: held over, it opens.
      const headers = grids.flatMap((grid) => {
        const container = byId.get(grid.into.widget);
        const cell = grid.node.closest<HTMLElement>("[data-widget-cell]");
        if (!container || !cell) return [];
        const names = [...cell.querySelectorAll<HTMLElement>('[role="tab"]')];
        return tabsOf(container).flatMap((tab, index) => {
          const header = names[index];
          return header && tab.id !== grid.into.tab
            ? [
                {
                  into: { widget: container.id, tab: tab.id },
                  node: grid.node,
                  header,
                  bottom: bottomOf(container.id, tab.id),
                  rest: grid.rest,
                },
              ]
            : [];
        });
      });
      return [...grids, ...headers];
    },
    isContainer: (id) => {
      const one = byId.get(id);
      return one !== undefined && isContainer(one, roles);
    },
    onOpen: (into) => {
      if (into.tab) chooseTab(into.widget, into.tab);
    },
    onMove:
      editing && !editing.readOnly
        ? (id, at, _by, how, into) => {
            const was = byId.get(id)?.in;
            const next = putAt(
              how === "stretch"
                ? widgets.map((one) =>
                    one.id === id
                      ? { ...sizedByHand({ ...one, at }, drawnTall(id)), at: one.at }
                      : one,
                  )
                : widgets,
              id,
              at,
              into,
              roles,
            );
            const where =
              gridKey(was) === gridKey(into)
                ? ""
                : into
                  ? ` into ${name(into.widget)}`
                  : ` out of ${name(was?.widget ?? "")}`;
            change(next, `${how === "move" ? "Moved" : "Resized"} ${name(id)}${where}`, id);
          }
        : undefined,
  });

  const remove = (id: string) => {
    if (!editing || editing.readOnly) return;
    const label = name(id);
    const after = neighbourOf(widgets, id);
    change(without(widgets, id), `Removed ${label}`);
    editing.onSelect(undefined);
    focusWidget(after);
    setTold(`${label} is removed.`);
  };
  const duplicate = (id: string) => {
    if (!editing || editing.readOnly) return;
    const made = duplicated(widgets, id);
    if (!made) return;
    change(made.widgets, `Duplicated ${name(id)}`);
    editing.onSelect(made.copy.id);
    setTold(`${name(id)} is copied.`);
  };

  // Where everything is drawn: while something is held or carried, where it would all be
  // if it were let go now, so what is in the way is seen to move aside as it travels. What is
  // dragged to a grid it is not on (another container's, the page's) stays where it was, and a
  // landing is drawn where it would go.
  const carrying = placement.carrying;
  const held = placement.held;
  const heldWas = held ? byId.get(held.id) : undefined;
  const leaving =
    held !== undefined && heldWas !== undefined && gridKey(held.in) !== gridKey(heldWas.in);
  // The rows a Search and filter needs at the width it is drawn: its bar wraps on a narrow page,
  // and it is drawn as tall as that, what is below moved down (the page keeps the height it was given).
  const [needs, setNeeds] = useState<Readonly<Record<string, number>>>({});
  const foldedKey = widgets
    .filter((one) => foldedNow(one))
    .map((one) => one.id)
    .join(",");
  const drawn = useMemo(() => {
    let list: readonly PageWidget[] = widgets;
    const ghost = (at: Box, into: WidgetIn | undefined): PageWidget =>
      ({ id: CARRIED, type: "", at, ...(into ? { in: into } : {}) }) as PageWidget;
    const lifted = held?.how === "move" ? heldWas : undefined;
    if (held && lifted && !held.open) {
      // Just come over a container: it says it would take it, and nothing moves until it is rested there.
      list = widgets;
    } else if (held && lifted) {
      // What is dragged follows the pointer; where it would land is drawn in its place.
      const tall = needs[held.id];
      const at =
        tall !== undefined &&
        tall > held.at.h &&
        !hasSetHeight(lifted) &&
        !isContainer(lifted, roles)
          ? { ...held.at, h: Math.min(tall, 40) }
          : held.at;
      // Dragged to another grid it keeps its own place until it is let go, or what it left would shut on it.
      const kept = leaving ? widgets : widgets.filter((one) => one.id !== held.id);
      list = putAt([...kept, ghost(at, held.in)], CARRIED, at, held.in, roles);
    } else if (held && heldWas) {
      list = putAt(widgets, held.id, held.at, held.in, roles);
    } else if (carrying?.at && carrying.open) {
      list = putAt(
        [...widgets, ghost(carrying.at, carrying.in)],
        CARRIED,
        carrying.at,
        carrying.in,
        roles,
      );
    }
    // A container is as tall as what it holds: exactly so while building, and at least so when
    // served; a folded one is short.
    const fitted = fitContainers(list, roles, {
      ...(editing ? {} : { grow: true }),
      least: (id) => (held?.how === "stretch" && held.id === id ? undefined : needs[id]),
      folded: (id) => foldedKey.split(",").includes(id),
      // What is held, or what is carried, stays where it is put: the landing is drawn where it lands.
      ...(held && !lifted
        ? { pin: held.id }
        : (lifted && held?.open) || (carrying?.at && carrying.open)
          ? { pin: CARRIED }
          : {}),
    });
    if (held?.open && lifted && !leaving) return [...fitted, { ...lifted, at: held.at }];
    return fitted;
  }, [
    widgets,
    held,
    heldWas,
    leaving,
    carrying?.at,
    carrying?.in,
    carrying?.open,
    roles,
    editing,
    foldedKey,
    needs,
  ]);
  if (!held && !carrying?.at) resting.current = drawn;
  // It is lifted and under the pointer in the same frame, and stays there as the page is drawn again.
  useLayoutEffect(() => placement.follow());
  const restingTall = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (editing && !held && !carrying) restingTall.current = gridRef.current?.offsetHeight;
  });
  // What was let go goes from where it was held to where it landed, or back.
  useLayoutEffect(() => {
    if (held) return;
    const dropped = placement.letGo.current;
    placement.letGo.current = undefined;
    if (!dropped || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const card = gridRef.current?.querySelector<HTMLElement>(
      `[data-widget-cell="${CSS.escape(dropped.id)}"]`,
    );
    if (!card) return;
    const to = card.getBoundingClientRect();
    const k = card.offsetWidth > 0 && to.width > 0 ? to.width / card.offsetWidth : 1;
    card.animate?.(
      [
        {
          transform: `translate(${(dropped.from.left - to.left) / k}px, ${(dropped.from.top - to.top) / k}px)`,
        },
        { transform: "translate(0, 0)" },
      ],
      { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }, [held, placement.letGo]);

  // A widget that was not on the page when it was opened has arrived: added, copied or carried in.
  const known = useRef<Set<string> | undefined>(undefined);
  known.current ??= new Set(widgets.map((widget) => widget.id));
  const seen = known.current;
  useEffect(() => {
    for (const widget of widgets) known.current?.add(widget.id);
  });

  // A carry asked for by the host starts once per request.
  const carryRequest = editing?.carrying;
  const endRow = () =>
    topLevel(widgets).reduce((low, widget) => Math.max(low, widget.at.y + widget.at.h), 0);
  const narrowNow = useRef(narrow);
  narrowNow.current = narrow;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a request is started once, when it is new
  useEffect(() => {
    if (!carryRequest) return;
    placement.carry(carryRequest.card, carryRequest.from, carryRequest.onDrop, {
      narrow: () => narrowNow.current,
      endRow,
    });
  }, [carryRequest]);
  // The filters narrow what is read when any holds a value: a read that finds nothing then says so
  // and offers to take them off.
  const holding = (filter: PageFilter) => {
    const value = valueFor(filter, filterValues);
    return value !== undefined && value !== null && value !== "";
  };
  const narrowed = filters.some(holding);
  // "Clear filters" puts every filter back to how it STARTS (the widget's own words, its default),
  // so a page that opens on the last 30 days opens on them again. When they already are, what is
  // left to offer is to take them off: "Show everything".
  const startsAs = (filter: PageFilter) =>
    sameValue(valueFor(filter, filterValues), filter.default);
  const moved = filters.some((filter) => !startsAs(filter));
  const offer = !narrowed
    ? undefined
    : moved
      ? {
          label: "Clear filters",
          run: () =>
            onFilterValues({
              ...filterValues,
              ...Object.fromEntries(
                filters
                  .filter((filter) => !startsAs(filter))
                  .map((filter) => [filter.name, undefined]),
              ),
            }),
        }
      : {
          label: "Show everything",
          run: () =>
            onFilterValues({
              ...filterValues,
              ...Object.fromEntries(filters.filter(holding).map((filter) => [filter.name, null])),
            }),
        };
  const searched = filters.flatMap((filter) => {
    const value = valueFor(filter, filterValues);
    return filter.type === "search" && typeof value === "string" && value.trim() !== ""
      ? [value.trim()]
      : [];
  });
  const emptyMessage = narrowed
    ? searched.length > 0
      ? `Nothing matches “${searched.join(" ")}”`
      : "Nothing matches the filters."
    : "There is nothing here yet.";

  // The first of the empty widgets, top to bottom and left to right, holds the page's one offer.
  const offerAt = [...emptied]
    .map((id) => byId.get(id))
    .filter((one): one is PageWidget => one !== undefined)
    .sort((a, b) => a.at.y - b.at.y || a.at.x - b.at.x)[0]?.id;

  const landing = carrying?.at
    ? { card: carrying.card, in: carrying.in }
    : held?.how === "move" && heldWas
      ? {
          card: {
            title: name(held.id),
            kind: registry.get(heldWas.type)?.definition.title ?? heldWas.type,
            size: { w: held.at.w, h: held.at.h },
            limits: limitsOf(registry.get(heldWas.type)?.definition),
          },
          in: held.in,
        }
      : undefined;

  const ctx: GridContext = {
    narrow,
    registry,
    roles,
    client,
    filterValues,
    refreshKey: refreshKey + ran,
    emptyMessage,
    offer,
    holding: new Set(filters.filter(holding).map((one) => one.name)),
    emptied,
    offerAt,
    reportEmpty: (id, empty) =>
      setEmptied((now) => {
        if (now.has(id) === empty) return now;
        const next = new Set(now);
        if (empty) next.add(id);
        else next.delete(id);
        return next;
      }),
    chosen,
    followed,
    choose: (widget, row) =>
      setChosen((now) => (now[widget] === row ? now : { ...now, [widget]: row })),
    editing,
    onEvent,
    run: actions.run,
    refresh: host.refresh,
    kept: kept.current,
    decide: async (widget, id, decision, comment) => {
      if (!client.decide) return { ok: false, message: "Deciding isn't available here." };
      try {
        const done = await client.decide(widget, id, decision, comment);
        host.refresh();
        return {
          ok: true,
          message: `${decision === "approve" ? "Approved" : "Rejected"} “${done.title}” as ${done.by}.`,
        };
      } catch (error) {
        const message =
          error instanceof Error && error.message ? error.message : "It could not be decided.";
        if (error instanceof ActionError && error.status === 409) {
          // Someone else decided it: what they did is what is shown, and the page reads again.
          host.refresh();
          return { ok: false, conflict: true, message };
        }
        return { ok: false, message };
      }
    },
    record,
    thisRow,
    thisFacts,
    user,
    viewing: viewUser && viewAs ? { user: viewUser, name: viewAs.name } : undefined,
    groupNames: groupNames ?? user?.groupNames,
    movePhone,
    onRecord,
    recordState: recordState(),
    reportRecord,
    onClose: over ? () => onNavigate?.({ close: true }) : overlay ? () => {} : undefined,
    overRecord,
    pages,
    placement,
    drawn,
    stored: byId,
    known: seen,
    shownNow,
    landing,
    tab: { open: openTab, choose: chooseTab },
    fold: { folded: foldedNow, set: setFolded },
    columnFilters: {
      of: (widget) => own(columnFiltersNow, widget),
      set: (widget, filters) => {
        if (filtersHost) filtersHost.set(widget, filters);
        else
          setOwnColumnFilters((now) => {
            const { [widget]: _left, ...rest } = now;
            return filters.length > 0 ? { ...rest, [widget]: filters } : rest;
          });
      },
    },
    columnOrder,
    remove,
    duplicate,
    nameOf: name,
    hostFor,
    measured: (id, pixels) => {
      const rows = Math.max(1, Math.ceil((pixels + GRID.gap) / (GRID.row + GRID.gap)));
      setNeeds((now) => (now[id] === rows ? now : { ...now, [id]: rows }));
    },
  };

  return (
    <div className="flex flex-col gap-3">
      {widgets.length === 0 ? (
        <EmptyState
          title={editing ? "Nothing on this page yet" : "This page has nothing on it yet"}
        >
          {editing ? "Add a widget to start." : undefined}
        </EmptyState>
      ) : null}
      <div
        data-canvas=""
        tabIndex={editing ? -1 : undefined}
        className="outline-none"
        // While something is held the page is no shorter than it was: one that shortened under the
        // pointer would scroll, and what is held would shrink or move by that.
        style={held || carrying ? { minHeight: restingTall.current } : undefined}
      >
        <WidgetGrid ctx={ctx} widgets={topLevel(drawn)} gridRef={gridRef} />
        {carrying && !(carrying.at && carrying.open) ? <Carried carrying={carrying} /> : null}
        <span role="status" className="sr-only">
          {placement.said}
        </span>
        <span role="status" className="sr-only">
          {told}
        </span>
      </div>
      {actions.node}
    </div>
  );
}

/** Where something carried onto the page would land, at its size, with what it is. */
function Landing({ card, at }: { card: PlaceCard; at: Box }) {
  const style = {
    "--col": `${at.x + 1} / span ${at.w}`,
    "--row": `${at.y + 1} / span ${at.h}`,
  } as CSSProperties;
  return (
    <div
      aria-hidden="true"
      data-flip-key={CARRIED}
      data-landing=""
      style={style}
      className="relative col-span-2 flex min-h-24 flex-col justify-center gap-0.5 rounded-panel border-2 border-dashed border-action bg-action-soft px-4 @2xl/page:@md/grid:min-h-0 @2xl/page:@md/grid:[grid-column:var(--col)] @2xl/page:@md/grid:[grid-row:var(--row)]"
    >
      <span className="truncate font-semibold text-ink">{card.title}</span>
      <span className="text-body-sm text-ink-muted">{card.kind}</span>
      <span className="pointer-events-none absolute top-[calc(100%+4px)] right-2 layer-sticky rounded-inner border border-line-strong bg-raised px-2 py-0.5 font-mono text-meta leading-4 whitespace-nowrap text-ink @max-[11rem]/cell:px-1 @max-[11rem]/cell:text-tag">
        {sizeWords(at)}
      </span>
    </div>
  );
}

/** Building the phone's layout: a widget it hides is a dashed place-holder, which can be chosen to change that. */
function HiddenOnPhone({
  id,
  name,
  selected,
  onSelect,
}: {
  id: string;
  name: string;
  selected: boolean;
  onSelect(): void;
}) {
  return (
    <button
      type="button"
      data-widget-cell={id}
      data-hidden-on-phone=""
      data-selected={selected ? "" : undefined}
      aria-pressed={selected}
      onClick={onSelect}
      className={`col-span-2 flex min-h-10 items-center gap-2 rounded-panel border border-dashed border-action bg-action-soft px-3 py-2 text-left text-body-sm text-ink ${
        selected ? "ring-2 ring-action" : ""
      }`}
    >
      <EyeOff aria-hidden="true" size={14} className="shrink-0 text-action" />
      <span className="min-w-0 truncate">{name} is hidden on phones</span>
    </button>
  );
}

/** What is being carried, under the pointer, while it is not over the page. */
function Carried({ carrying }: { carrying: Carrying }) {
  return (
    <div
      aria-hidden="true"
      data-carried=""
      style={{ left: carrying.pointer.x, top: carrying.pointer.y }}
      className="pointer-events-none fixed layer-sticky flex -translate-x-1/2 translate-y-2 flex-col rounded-panel border border-line-strong bg-raised px-3 py-2 shadow-drag"
    >
      <span className="font-medium text-ink">{carrying.card.title}</span>
      <span className="text-body-sm text-ink-muted">Over the page to place it · Esc to cancel</span>
    </div>
  );
}

/**
 * What a widget is drawn on: a card (the kit's panel), or, for a widget whose definition says
 * `frame: "none"`, the page itself. While building, a bare widget keeps a dashed outline, so it
 * can be seen, chosen and moved.
 */
function Card({
  bare,
  building,
  className = "",
  children,
  ref,
  ...rest
}: Omit<React.HTMLAttributes<HTMLElement>, "onSelect" | "title"> & {
  ref?: React.Ref<HTMLElement>;
  bare: boolean;
  building: boolean;
  className?: string;
  children?: React.ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  if (!bare) {
    return (
      <Panel as="section" className={className} {...(ref ? { ref } : {})} {...rest}>
        {children}
      </Panel>
    );
  }
  return (
    <section
      {...rest}
      {...(ref ? { ref } : {})}
      className={`${className} ${building ? "rounded-panel border border-dashed border-line" : ""}`}
    >
      {children}
    </section>
  );
}
