import {
  Button,
  iconClassesOf,
  Menu,
  type MenuItem,
  SegmentedControl,
  useSortable,
} from "@volvel/ui";
import {
  ArrowDownAZ,
  ChevronRight,
  FolderOpen,
  GripVertical,
  ListOrdered,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import {
  type CSSProperties,
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useLoad } from "../api.ts";
import { notify } from "../ask.tsx";
import { usePreference } from "../prefs.ts";
import { navigate, useUrlParam } from "../router.tsx";
import { useMay } from "./Can.tsx";
import {
  type DataColumn,
  DataTable,
  type DataTableProps,
  type RowLook,
  type TreeRowFacts,
  useWhileHidden,
} from "./DataTable.tsx";
import { fieldsOf, saveFolderFile, useFolderActions } from "./FolderActions.tsx";
import { kindOfNoun } from "./folderKinds.ts";
import {
  countWords,
  FOLDERS_KEPT,
  type FolderFacts,
  type FolderInfo,
  type FolderNode,
  type FolderOrder,
  folderFacts,
  folderKey,
  folderLabel,
  foldersAbove,
  foldersOf,
  folderTree,
  folderWords,
  isFolderKey,
  movedOrder,
  nameOf,
  phonePath,
  type TreeRow,
  treeRows,
} from "./folderTree.ts";
import { FolderIcon } from "./IconPicker.tsx";
import { folderHref } from "./objects.tsx";
import { DraftMark } from "./status.tsx";

/** The workspace's folders that hold a kind, for one screen: titles, icons, order and drafts. */
export interface Folders extends FolderFacts {
  /** The titles of the folders a path is in, for the screen's search. */
  wordsOf: (path: string) => string;
  /**
   * The workspace's API root. In a dev workspace, for someone who may write its resources, each
   * folder's ⋯ then has the folder actions every folder has (#766, `FolderActions.tsx`).
   */
  root?: string | undefined;
  /** Reads the folders again: after a folder's order or details are saved as a draft. */
  reload?: (() => Promise<void>) | undefined;
}

/**
 * The workspace's folder tree, filtered to the screen's kinds (`GET …/folders?kind=`, #761). In a
 * dev workspace it is the tree as the drafts will make it, and a folder only a draft holds is
 * marked. While it loads, or when it cannot be read, the folders come from the items' paths alone,
 * without titles: the list still draws.
 */
export function useFolders(root: string, kinds: string | null, drafts: boolean): Folders {
  const now = useLoad<{ items: FolderInfo[] }>(
    kinds ? `${root}/folders?kind=${kinds}${drafts ? "&drafts=true" : ""}` : null,
  );
  const deployed = useLoad<{ items: FolderInfo[] }>(
    kinds && drafts ? `${root}/folders?kind=${kinds}` : null,
  );
  const reloadNow = now.reload;
  const reloadDeployed = deployed.reload;
  const reload = useCallback(async () => {
    await Promise.all([reloadNow(), drafts ? reloadDeployed() : undefined]);
  }, [reloadNow, reloadDeployed, drafts]);
  return useMemo(() => {
    const facts = folderFacts(now.data?.items, drafts ? deployed.data?.items : undefined);
    return { ...facts, wordsOf: (path: string) => folderWords(path, facts), root, reload };
  }, [now.data, deployed.data, drafts, root, reload]);
}

/** New … here, on a folder's ⋯: "New script here". */
export interface NewHere {
  label: string;
  start: (folder: string) => void;
}

/** What a list needs to draw its rows in folders. */
export interface FolderSetup<Row> {
  folders: Folders;
  /** An item's path, which says its folder. */
  pathOf: (row: Row) => string;
  /** Every item the screen has, before its search and filters: what a folder's count says. */
  all?: readonly Row[] | undefined;
  /** "script", "scripts": how a folder's count is said. */
  noun: readonly [string, string];
  /**
   * What a folder holds, said after its count in the list's first data column (#858): "1 draft"
   * makes "2 scripts · 1 draft". Given every item in the folder, at any depth, and the folder.
   */
  summary?: ((under: readonly Row[], folder: FolderNode<Row>) => string | undefined) | undefined;
  /** The workspace's address in the console, for Open folder. */
  link: string;
  /** New … here: the kind's way to make an item, started in the folder. One for each kind it lists. */
  newHere?: NewHere | readonly NewHere[] | undefined;
  /** More of a folder's actions, after the screen's own. */
  more?: ((folder: FolderNode<Row>) => MenuItem[]) | undefined;
  /** The key of the list's open folders and order, when a screen has two lists. */
  param?: string;
  /**
   * A folder row's own content in a column after the first, where the folder is more than a
   * folder: a pipeline's schedule, last run and status (#872). `undefined` leaves the column as
   * every folder has it: its summary, its ⋯ or nothing.
   */
  folderCell?: ((folder: FolderNode<Row>, column: number) => ReactNode | undefined) | undefined;
  /** Folders shown though they hold none of the rows: a pipeline with no models yet (#872). */
  shownFolders?: readonly string[] | undefined;
}

/**
 * A folder's menu (#859, board 5): Open folder, New … in it (one for each kind the list shows),
 * what the screen adds, then the folder actions every folder has (`manage`): Edit folder, Move or
 * rename and, apart, Delete folder.
 */
export function folderMenu<Row>(
  node: FolderNode<Row>,
  setup: FolderSetup<Row>,
  manage?: (folder: FolderInfo, extra?: MenuItem[], kind?: string) => MenuItem[],
): MenuItem[] {
  const info = setup.folders.byPath.get(node.path) ?? folderInfoOf(node);
  const kind = kindOfNoun(setup.noun[0]);
  return [
    {
      label: "Open folder",
      icon: <FolderOpen aria-hidden="true" size={16} />,
      onSelect: () => navigate(folderHref(setup.link, node.path)),
    },
    ...[setup.newHere ?? []].flat().map((one) => ({
      label: newIn(one.label, node.title),
      icon: <Plus aria-hidden="true" size={16} />,
      onSelect: () => one.start(node.path),
    })),
    ...(setup.more?.(node) ?? []),
    ...(manage ? manage(info, [], kind) : []),
  ];
}

/** "New script in Billing", from a screen's "New script here" or "New script". */
export const newIn = (label: string, folder: string) =>
  `${label.replace(/ here$/, "")} in ${folder}`;

/** What the tree knows of a folder the server did not give (it is loading): enough to act on. */
function folderInfoOf<Row>(node: FolderNode<Row>): FolderInfo {
  return {
    path: node.path,
    name: node.name,
    parent: node.path.includes("/") ? node.path.slice(0, node.path.lastIndexOf("/")) : "",
    title: node.title === node.name ? null : node.title,
    description: node.description,
    icon: node.icon,
    order: null,
    key: null,
    keptIn: null,
    draft: node.draft,
    kinds: {},
  };
}

/** Each level of a folder list steps in this far, with a guide line for each folder above (F3). */
const STEP = 22;
/** On a phone the steps stop at two, so a deep folder keeps its room for its name (#764). */
const PHONE_STEPS = 2;
/** The space above a row's first line, by the table's density: where a drag handle lines up. */
const ROW_TOP = { compact: 2, standard: 8, comfortable: 12 } as const;
/** How long a folder takes to open and to close (#858, board 4), and the stagger of its rows. */
const OPEN_MS = 180;
const CLOSE_MS = 140;
const STAGGER_MS = 20;
const STAGGERED = 8;

const still = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Indents a row by its depth: a step each, with a guide line under each folder it is in, as on the
 * docs sidebar (F3, #858). On a phone the steps stop at two. The guides are drawn the height of the
 * row's first cell, which the table positions (`tree`).
 */
function Indent({
  depth,
  inset,
  children,
}: {
  depth: number;
  /** The first cell's own left padding: wider when it is the table's first column. */
  inset: string;
  children: ReactNode;
}) {
  return (
    <>
      {Array.from({ length: depth }, (_, level) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: a guide is its level, and nothing else.
          key={level}
          aria-hidden="true"
          data-guide={level}
          style={{ left: `calc(var(--fold-inset) + ${level * STEP + 7}px)` }}
          className={`pointer-events-none absolute inset-y-0 w-px bg-line ${inset} ${
            level >= PHONE_STEPS ? "max-sm:hidden" : ""
          }`}
        />
      ))}
      <div
        data-depth={depth}
        style={
          {
            "--depth": depth,
            "--phone-depth": Math.min(depth, PHONE_STEPS),
          } as CSSProperties
        }
        className="min-w-0 ps-[calc(var(--phone-depth)*22px)] sm:ps-[calc(var(--depth)*22px)]"
      >
        {children}
      </div>
    </>
  );
}

/** A row's drag handle, in the gutter at its left, shown on hover and on focus with its ⋯ (F9). */
function Handle({
  label,
  inset,
  top,
  props,
}: {
  label: string;
  inset: string;
  top: number;
  props: ReturnType<ReturnType<typeof useSortable>["handle"]>;
}) {
  return (
    <button
      type="button"
      {...props}
      tabIndex={-1}
      data-strip=""
      aria-label={`Reorder ${label}. Alt and the up or down arrow move it.`}
      style={{ ...props.style, top: top + 2, left: "calc(var(--fold-inset) - 15px)" }}
      className={`vx-row-strip absolute grid h-4 w-3.5 cursor-grab place-items-center rounded-inner text-ink-subtle hover:text-ink ${inset}`}
    >
      <GripVertical aria-hidden="true" size={14} />
    </button>
  );
}

/** A folder's own row, in the first column: the button that opens it in place. */
function FolderCell<Row>({
  node,
  depth,
  open,
  here = false,
  noun,
  summary,
  summaryPriority,
  menu,
  inset,
  handle,
  onToggle,
}: {
  node: FolderNode<Row>;
  depth: number;
  open: boolean;
  /** The folder the address asks for (`?folder=`): marked. */
  here?: boolean;
  noun: readonly [string, string];
  /** What it holds: "2 scripts · 1 draft". */
  summary: string;
  /** The priority of the column that says the summary: under the title while it is hidden. */
  summaryPriority: 1 | 2 | 3 | undefined | "none";
  /** Its ⋯, when it sits at the end of this cell. */
  menu: ReactNode;
  inset: string;
  handle: ReactNode;
  onToggle: (event: MouseEvent) => void;
}) {
  const whileHidden = useWhileHidden(summaryPriority === "none" ? 3 : summaryPriority);
  const pathShown = node.title !== node.path;
  return (
    <Indent depth={depth} inset={inset}>
      {handle}
      {/* The button holds only the title, which starts its name, folderLabel: "Inventory, folder,
          6 scripts, draft". What else the row shows is beside it, not in it, so the visible
          words are always part of the name (axe: label-content-name-mismatch). */}
      <span className="flex min-w-0 flex-col">
        {/* The title, its path and Draft are one group. Where a pointer can hover, the ⋯ shows only
            on hover and on focus, and takes no room: it sits over the end of the line, on a fade
            (`.vx-folder-menu`, #879), so a hidden control never adds an empty line. On a touch
            screen it is always in view, and goes under the group when the line has no room for
            both, so the title is never squeezed to break inside a word (#872, #875). */}
        <span className="relative flex min-w-0 flex-wrap items-center gap-x-2">
          <span className="flex min-w-0 max-w-full grow items-center gap-x-2">
            <button /* button-look: a folder's row, which opens it in place, as a tree's row does */
              type="button"
              data-folder={node.path}
              data-main=""
              data-here={here || undefined}
              aria-expanded={open}
              aria-label={folderLabel(node, noun)}
              onClick={(event) => {
                // The row's own click would open it a second time.
                event.stopPropagation();
                onToggle(event);
              }}
              className={`flex min-w-0 items-center gap-1.5 rounded-control text-left text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus ${here ? "bg-selected" : ""}`}
            >
              <ChevronRight
                aria-hidden="true"
                size={16}
                className={`shrink-0 text-ink-subtle transition-transform motion-turn ${open ? "rotate-90" : ""}`}
              />
              <FolderIcon icon={node.icon} open={open} className="text-ink-muted" />
              {/* A name wraps only at its spaces (F14, #872). A word wider than the whole line is cut
                with an ellipsis rather than broken; the button's name has it whole. */}
              <span className="min-w-0 overflow-hidden text-ellipsis font-medium [overflow-wrap:normal]">
                {node.title}
              </span>
            </button>
            {/* Its path beside the title, in the code face (a folder named by its path says it once). */}
            {pathShown ? (
              <span
                data-folder-path=""
                title={node.path}
                // The path takes only the room the title leaves, so the title keeps its words whole
                // and the path is cut first (#872).
                className="w-0 min-w-0 max-w-max shrink grow basis-0 truncate font-mono text-code text-ink-subtle"
              >
                <span className="max-sm:hidden">{node.path}</span>
                <span className="sm:hidden">{phonePath(node.path, depth)}</span>
              </span>
            ) : null}
            {/* "Draft", as an item's draft is marked on the board: the longer "Draft, never
                deployed" left no room for the ⋯ beside it, and the ⋯ went under it, making the row
                taller than the other folders' (#879). Its name says "draft" too (folderLabel). */}
            {node.draft ? (
              <span className="flex shrink-0">
                <DraftMark draft />
              </span>
            ) : null}
          </span>
          {menu ? <span className="vx-folder-menu ms-auto shrink-0">{menu}</span> : null}
        </span>
        {/* What it holds, under the title while the column that says it is not shown. */}
        {summaryPriority === 1 ? null : (
          <span
            data-folder-facts=""
            className={`ps-[2.75rem] text-meta text-ink-subtle ${summaryPriority === "none" ? "" : whileHidden}`}
          >
            {summary}
          </span>
        )}
      </span>
    </Indent>
  );
}

/**
 * Where a list's folder controls go (**Your order | A–Z**, **Expand all**): the end of its
 * toolbar's line, given by `CollectionView`. A list without one draws them over its table.
 */
const ToolsHost = createContext<{
  slot: HTMLElement | null;
  setSlot: (node: HTMLElement | null) => void;
} | null>(null);

export function FolderToolsHost({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const host = useMemo(() => ({ slot, setSlot }), [slot]);
  return <ToolsHost.Provider value={host}>{children}</ToolsHost.Provider>;
}

/** The place in a toolbar's line where a folder list's controls show. */
export function FolderToolsSlot() {
  const host = useContext(ToolsHost);
  return <span ref={host?.setSlot} data-folder-tools-slot="" className="contents" />;
}

/**
 * A folder list's controls (#858, boards 1 to 3): **Your order | A–Z**, kept for the person, and
 * one button that says what it will do next, **Expand all** while any folder is closed, else
 * **Collapse all**. Every folder list has them; Pipelines' list, which is not a table, too.
 */
export function FolderTools({
  order,
  onOrder,
  anyClosed,
  onAll,
  label,
}: {
  order: FolderOrder;
  onOrder: (order: FolderOrder) => void;
  anyClosed: boolean;
  onAll: (open: boolean) => void;
  label: string;
}) {
  return (
    <span data-folder-tools="" className="inline-flex flex-wrap items-center gap-2">
      <SegmentedControl<FolderOrder>
        label={`Order of ${label.toLowerCase()}`}
        value={order}
        onChange={onOrder}
        options={[
          {
            value: "yours",
            label: "Your order",
            icon: <ListOrdered aria-hidden="true" size={14} />,
          },
          {
            value: "az",
            label: "A–Z",
            icon: <ArrowDownAZ aria-hidden="true" size={14} />,
          },
        ]}
      />
      <Button onClick={() => onAll(anyClosed)}>
        {anyClosed ? (
          <Maximize2 aria-hidden="true" size={14} />
        ) : (
          <Minimize2 aria-hidden="true" size={14} />
        )}
        {anyClosed ? "Expand all" : "Collapse all"}
      </Button>
    </span>
  );
}

/** A set of names kept for this tab's session (`sessionStorage`), like the Help panel's size. */
function useSessionSet(key: string): [ReadonlySet<string>, (next: ReadonlySet<string>) => void] {
  const read = useCallback((): ReadonlySet<string> => {
    try {
      const kept = JSON.parse(sessionStorage.getItem(key) ?? "[]");
      return new Set(Array.isArray(kept) ? kept.filter((one) => typeof one === "string") : []);
    } catch {
      return new Set();
    }
  }, [key]);
  const [state, setState] = useState(() => ({ key, value: read() }));
  // Another list in the same place (a workspace switched) reads its own.
  const value = state.key === key ? state.value : read();
  const set = useCallback(
    (next: ReadonlySet<string>) => {
      setState({ key, value: next });
      try {
        if (next.size === 0) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, JSON.stringify([...next].sort()));
      } catch {
        // Storage that cannot be written keeps the folders for this page only.
      }
    },
    [key],
  );
  return [value, set];
}

/** The element that scrolls a list: the nearest above it whose content can scroll. */
function scrollerOf(node: Element | null): HTMLElement | null {
  for (let up = node?.parentElement; up; up = up.parentElement) {
    const overflow = getComputedStyle(up).overflowY;
    if (overflow === "auto" || overflow === "scroll") return up;
  }
  return document.scrollingElement as HTMLElement | null;
}

/** The first cell's left padding, as a variable its guides and handle are placed from. */
const INSET_FIRST = "[--fold-inset:1rem] md:[--fold-inset:1.5rem]";
const INSET_AFTER_CHECK = "[--fold-inset:0.75rem]";

/**
 * A kind's list in the workspace's folders (#764, #858, decision 0031 section 10): the same table
 * as every list (`DataTable`), with a row for each folder that opens in place, and the kind's own
 * columns for its items. One shared piece for every kind screen, so they cannot drift apart (F1).
 *
 * - **Depth** (F3, F14): each level steps in 22 px, with a guide line under each folder above. A
 *   folder row says its title and its path; what it holds is said in the first data column.
 * - **Open and closed** (F8): a folder opens over 180 ms, its rows fading in 20 ms apart, and closes
 *   over 140 ms; under reduced motion at once. The whole row is the target; Alt and a click open or
 *   close everything inside too. Which are closed is kept per list for the session. **Expand all**
 *   and **Collapse all** keep the row at the top of the view where it is.
 * - A narrowed list (a search or a filter) opens the folders to what it shows. Clearing it returns
 *   to the folders as they were.
 * - **Your order | A–Z** (F7), kept for the person: A–Z sorts by name in each folder, folders first,
 *   and writes nothing. In Your order, where the person may change folders, a row is dragged by its
 *   handle or moved with Alt and Up or Down, which saves the folder's `order:` as a draft.
 * - **Row actions** (F9): the handle and the ⋯ show on hover and on focus.
 * - The keyboard is the tree's: Up and Down move between rows, Right opens a folder, Left closes it
 *   or goes to its parent, Shift+F10 opens a row's menu. The table is a `treegrid` for screen
 *   readers, and its rows' buttons are not Tab stops.
 */
export function FolderTable<Row>({
  folders: setup,
  narrowed = false,
  ...table
}: DataTableProps<Row> & {
  folders: FolderSetup<Row>;
  /** The list shows less than it has: a search or a filter. Its folders open to what it shows. */
  narrowed?: boolean;
}) {
  const { pathOf, noun } = setup;
  // The folder actions every folder has (#766), with their dialogs, in a dev workspace for someone
  // who may write its resources. The same says whether a folder's order may be changed here.
  const manage = useFolderManage(setup.folders.root, setup.link, setup.folders.reload);
  const listKey = `${typeof location === "undefined" ? "" : location.pathname}:${setup.param ?? table.id ?? table.label}`;
  const [closed, setClosed] = useSessionSet(`${FOLDERS_KEPT}${listKey}`);
  const [kept, keep] = usePreference<string>(
    `folders.order:${orderKey(setup.param ?? table.id ?? table.label)}`,
    "yours",
  );
  const order: FolderOrder = kept === "az" ? "az" : "yours";
  // What a person closed while the list is narrowed: forgotten when the narrowing changes.
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const rows = table.rows;
  const narrowedKey = narrowed ? rows?.map(table.rowKey).join("\n") : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search opens what it finds again
  useEffect(() => setShut(new Set()), [narrowedKey]);

  // A folder's order just moved here, shown at once while its draft is saved and read again.
  const [pending, setPending] = useState<ReadonlyMap<string, string[]>>(new Map());
  const facts = useMemo<FolderFacts>(() => {
    if (pending.size === 0) return setup.folders;
    const byPath = new Map(setup.folders.byPath);
    for (const [path, said] of pending) {
      const was = byPath.get(path);
      byPath.set(path, {
        ...(was ?? {
          path,
          name: nameOf(path),
          parent: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
          title: null,
          description: null,
          icon: null,
          key: null,
          keptIn: null,
          draft: false,
          kinds: {},
        }),
        order: said,
      });
    }
    return { byPath, draftOnly: setup.folders.draftOnly };
  }, [setup.folders, pending]);

  const tree = useMemo(
    () =>
      rows
        ? folderTree(rows, pathOf, facts, {
            all: setup.all,
            sorted: table.sort !== undefined,
            order,
            folders: setup.shownFolders,
          })
        : undefined,
    [rows, pathOf, facts, setup.all, table.sort, order, setup.shownFolders],
  );
  const everyFolder = useMemo(() => {
    const out: string[] = [];
    const visit = (node: FolderNode<Row>) => {
      out.push(node.path);
      for (const one of node.folders) visit(one);
    };
    for (const node of tree?.folders ?? []) visit(node);
    return out;
  }, [tree]);

  // The folders above the row that is open in the inspector open, so it is seen.
  const chosenPath = (() => {
    const row = table.selected
      ? rows?.find((one) => table.rowKey(one) === table.selected)
      : undefined;
    return row ? pathOf(row) : undefined;
  })();
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a newly chosen row opens its folders
  useEffect(() => {
    if (!chosenPath || narrowed) return;
    const above = foldersAbove(chosenPath);
    if (!above.some((one) => closed.has(one))) return;
    setClosed(new Set([...closed].filter((one) => !above.includes(one))));
  }, [chosenPath]);
  const found = useMemo(
    () => (narrowed && rows ? foldersOf(rows, pathOf) : new Set<string>()),
    [narrowed, rows, pathOf],
  );
  const isOpen = useCallback(
    (path: string) => (narrowed ? found.has(path) && !shut.has(path) : !closed.has(path)),
    [narrowed, found, shut, closed],
  );

  // Motion (#858, board 4). Closing, a folder's rows stay for its 140 ms, leaving; opening, the
  // rows that are new fade in, staggered. Neither under reduced motion.
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  const [entering, setEntering] = useState<ReadonlyMap<string, number>>(new Map());
  const animate = useRef(false);
  const timers = useRef<number[]>([]);
  useEffect(
    () => () => {
      for (const one of timers.current) clearTimeout(one);
    },
    [],
  );

  const shown = useMemo(() => (tree ? treeRows(tree, isOpen) : undefined), [tree, isOpen]);
  const drawnRows = useMemo(
    () =>
      tree && closing.size > 0
        ? treeRows(tree, (path) => isOpen(path) || closing.has(path)).map((row) =>
            row.type === "folder" ? { ...row, open: isOpen(row.node.path) } : row,
          )
        : shown,
    [tree, closing, isOpen, shown],
  );
  const rowKey = table.rowKey;
  const keyOf = useCallback(
    (row: TreeRow<Row>) => (row.type === "folder" ? folderKey(row.node.path) : rowKey(row.row)),
    [rowKey],
  );
  const shownKeys = useMemo(() => new Set((shown ?? []).map(keyOf)), [shown, keyOf]);

  // Expand all, Collapse all and Alt and a click keep the row at the top of the view where it is
  // (scroll anchoring): where each row was is noted before, and put back as the rows move.
  const box = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ tops: Map<string, number>; until: number } | undefined>(undefined);
  const noteAnchor = () => {
    const scroller = scrollerOf(box.current?.querySelector("table") ?? null);
    if (!scroller) return;
    const top = scroller.getBoundingClientRect().top;
    const tops = new Map<string, number>();
    for (const tr of box.current?.querySelectorAll<HTMLElement>("tbody tr[data-row]") ?? []) {
      const at = tr.getBoundingClientRect();
      if (at.bottom > top) tops.set(tr.dataset.row ?? "", at.top - top);
    }
    anchor.current = { tops, until: performance.now() + OPEN_MS + STAGGER_MS * STAGGERED + 200 };
  };

  const lastKeys = useRef<ReadonlySet<string>>(shownKeys);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on each new set of rows shown
  useLayoutEffect(() => {
    const before = lastKeys.current;
    lastKeys.current = shownKeys;
    if (!animate.current) return;
    animate.current = false;
    const fresh = [...shownKeys].filter((key) => !before.has(key));
    if (fresh.length > 0) {
      setEntering(new Map(fresh.map((key, index) => [key, Math.min(index, STAGGERED)])));
      timers.current.push(
        window.setTimeout(
          () => setEntering(new Map()),
          OPEN_MS * 2 + STAGGER_MS * STAGGERED,
        ) as unknown as number,
      );
    }
    // The row that was at the top of the view stays there while the rows move.
    const held = anchor.current;
    if (!held) return;
    const scroller = scrollerOf(box.current?.querySelector("table") ?? null);
    const stay = [...shownKeys].find((key) => held.tops.has(key) && !closing.has(key));
    if (!scroller || stay === undefined) return;
    const row = box.current?.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(stay)}"]`);
    const step = () => {
      if (!row || !anchor.current || performance.now() > anchor.current.until) return;
      const now = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const off = now - (held.tops.get(stay) ?? now);
      if (Math.abs(off) >= 1) scroller.scrollTop += off;
      requestAnimationFrame(step);
    };
    step();
  }, [shownKeys]);

  /** Opens or closes folders: `paths` to `open`, with their motion. */
  const change = (paths: readonly string[], open: boolean, keepTop = false) => {
    const moving = paths.filter((path) => isOpen(path) !== open);
    if (moving.length === 0) return;
    const reduced = still();
    if (keepTop) noteAnchor();
    animate.current = !reduced;
    if (!open && !reduced) {
      // What shows now under the folders that close stays while they close.
      const leaving = new Set([...closing, ...moving]);
      setClosing(leaving);
      timers.current.push(
        window.setTimeout(
          () => setClosing((was) => new Set([...was].filter((one) => !moving.includes(one)))),
          CLOSE_MS,
        ) as unknown as number,
      );
    }
    if (narrowed) {
      const next = new Set(shut);
      for (const path of moving) {
        if (open) next.delete(path);
        else next.add(path);
      }
      setShut(next);
      return;
    }
    const next = new Set(closed);
    for (const path of moving) {
      if (open) next.delete(path);
      else next.add(path);
    }
    setClosed(next);
  };
  /** A folder, and with Alt everything inside it too. */
  const toggle = (path: string, deep = false) => {
    const open = !isOpen(path);
    const inside = deep ? everyFolder.filter((one) => one.startsWith(`${path}/`)) : [];
    change([path, ...inside], open, deep);
  };
  const altClick = useRef(false);
  const anyClosed = (narrowed ? [...found] : everyFolder).some((path) => !isOpen(path));
  const all = (open: boolean) => change(narrowed ? [...found] : everyFolder, open, true);

  // `?folder=` opens the tree at a folder, as a breadcrumb's folder leads here (#767): the folder
  // and those above it open, and its row is scrolled to and marked.
  const [at] = useUrlParam("folder");
  const drawn = shown !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once a folder is asked for and drawn
  useEffect(() => {
    if (!at || !drawn) return;
    const above = [...foldersAbove(`${at}/`), at];
    if (!narrowed && above.some((one) => closed.has(one))) {
      setClosed(new Set([...closed].filter((one) => !above.includes(one))));
    }
    const frame = requestAnimationFrame(() =>
      document
        .querySelector(`[data-folder="${CSS.escape(at)}"]`)
        ?.scrollIntoView({ block: "center" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [at, drawn]);

  // Your order (F7, ADR 0031): in a dev workspace, for someone who may change folders, a row in a
  // folder is dragged by its handle or moved with Alt and Up or Down, among the rows of its kind
  // in the folder (folders among folders, items among items). The folder's `order:` is saved as
  // a draft. Not in A–Z, not while a column sorts the list or a search narrows it, and not at the
  // top of the workspace, which has no order.
  const ordering =
    order === "yours" && manage.menu !== undefined && !narrowed && table.sort === undefined;
  const groupOf = (row: TreeRow<Row>) => `${row.parent}\n${row.type}`;
  const movable = (row: TreeRow<Row>) => ordering && row.parent !== "";
  const nameIn = (row: TreeRow<Row>) =>
    row.type === "folder" ? row.node.name : nameOf(pathOf(row.row));
  const [group, setGroup] = useState<string>();
  const siblings = (shown ?? []).filter((row) => group !== undefined && groupOf(row) === group);
  const siblingIds = siblings.map(keyOf);
  const saveOrder = async (ids: string[], moved: string) => {
    const row = siblings.find((one) => keyOf(one) === moved);
    if (!row || !setup.folders.root) return;
    const folder = row.parent;
    const names = siblings.map(nameIn);
    const name = nameIn(row);
    const info = facts.byPath.get(folder);
    const next = movedOrder(info?.order, names, name, ids.indexOf(moved));
    setPending((was) => new Map(was).set(folder, next));
    try {
      await saveFolderFile(
        setup.folders.root,
        folder,
        fieldsOf(info ?? { title: null, description: null, icon: null, order: null }),
        { order: next },
      );
      await setup.folders.reload?.();
    } catch (error) {
      notify.error(error);
    } finally {
      setPending((was) => {
        const out = new Map(was);
        out.delete(folder);
        return out;
      });
    }
  };
  const sort = useSortable<HTMLDivElement>({
    ids: siblingIds,
    onReorder: (ids, moved) => void saveOrder(ids, moved),
    nameOf: (id) => {
      const row = siblings.find((one) => keyOf(one) === id);
      return row ? nameIn(row) : id;
    },
    focus: "[data-main], td[data-cell]",
  });
  // The handle and the box share one ref: the rows' motion is measured from it.
  const takeGroup = (target: EventTarget) => {
    const tr = (target as HTMLElement).closest<HTMLElement>("tr[data-row]");
    const row = tr ? (shown ?? []).find((one) => keyOf(one) === tr.dataset.row) : undefined;
    if (row && movable(row) && !sort.dragging && groupOf(row) !== group) setGroup(groupOf(row));
  };
  const holder = (node: HTMLDivElement | null) => {
    box.current = node;
    sort.list.current = node;
  };

  const columns = table.columns;
  const last = columns.at(-1);
  // Where a folder's ⋯ goes: the table's own menu, the column of row actions, or its first cell.
  const menuIn: "actions" | "column" | "first" = table.actions
    ? "actions"
    : columns.length > 1 && last && (last.header === "Actions" || last.header === "")
      ? "column"
      : "first";
  // What a folder holds is said in the first data column; with none, under its title.
  const summaryColumn = columns.length > 1 && menuIn !== "column" ? 1 : columns.length > 2 ? 1 : -1;
  const summaryPriority: 1 | 2 | 3 | undefined | "none" =
    summaryColumn < 0 ? "none" : (columns[summaryColumn]?.priority ?? 1);
  const summaryOf = (node: FolderNode<Row>) => {
    const more = setup.summary?.(node.under, node);
    return `${countWords(node.count, noun)}${more ? ` · ${more}` : ""}`;
  };
  const checking = table.checked !== undefined && table.onCheck !== undefined;
  const inset = checking ? INSET_AFTER_CHECK : INSET_FIRST;
  const top = ROW_TOP[table.density ?? "standard"];
  const menuOf = (node: FolderNode<Row>) => {
    const items = folderMenu(node, setup, manage.menu);
    return items.length > 0 ? (
      <span data-strip="" className="vx-row-strip inline-flex">
        <Menu
          label={<MoreHorizontal aria-hidden="true" size={16} />}
          ariaLabel={`Actions for the folder ${node.path}`}
          items={items}
          wide
          align="end"
          triggerClassName={iconClassesOf("quiet", "small")}
        />
      </span>
    ) : null;
  };
  const handleOf = (row: TreeRow<Row>) =>
    movable(row) ? (
      <Handle label={nameIn(row)} inset={inset} top={top} props={sort.handle(keyOf(row))} />
    ) : null;
  const stop = (event: MouseEvent) => event.stopPropagation();
  const treeColumns: DataColumn<TreeRow<Row>>[] = columns.map((column, index) => ({
    ...column,
    cell: (row: TreeRow<Row>) => {
      if (row.type === "item") {
        return (
          <Fold>
            {index === 0 ? (
              <Indent depth={row.depth} inset={inset}>
                {handleOf(row)}
                {column.cell(row.row)}
              </Indent>
            ) : (
              column.cell(row.row)
            )}
          </Fold>
        );
      }
      if (index === 0) {
        return (
          <Fold>
            <FolderCell
              node={row.node}
              depth={row.depth}
              open={row.open}
              here={row.node.path === at}
              noun={noun}
              summary={summaryOf(row.node)}
              summaryPriority={summaryPriority}
              inset={inset}
              handle={handleOf(row)}
              menu={
                menuIn === "first" ? (
                  // biome-ignore lint/a11y/noStaticElementInteractions: only stops the click reaching the row
                  // biome-ignore lint/a11y/useKeyWithClickEvents: the menu takes the keyboard
                  <span onClick={stop}>{menuOf(row.node)}</span>
                ) : null
              }
              onToggle={(event) => toggle(row.node.path, event.altKey)}
            />
          </Fold>
        );
      }
      const own = setup.folderCell?.(row.node, index);
      if (index === summaryColumn) {
        return (
          <Fold>
            {own ?? (
              <span data-folder-summary="" className="text-ink-muted">
                {summaryOf(row.node)}
              </span>
            )}
          </Fold>
        );
      }
      if (menuIn === "column" && index === columns.length - 1) {
        return (
          <Fold>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: only stops the click reaching the row */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: the menu takes the keyboard */}
            <span
              // As wide as it is, on one line and a line of text high, as a row's actions (#876).
              data-fit=""
              className="ml-auto flex h-5 w-max items-center justify-end gap-1"
              onClick={stop}
            >
              {own}
              {menuOf(row.node)}
            </span>
          </Fold>
        );
      }
      return own === undefined ? null : <Fold>{own}</Fold>;
    },
  }));

  // Checking a folder checks what it shows; it is checked when all of that is.
  const itemsUnder = (path: string) =>
    (shown ?? [])
      .filter(
        (one): one is Extract<TreeRow<Row>, { type: "item" }> =>
          one.type === "item" && pathOf(one.row).startsWith(`${path}/`),
      )
      .map((one) => table.rowKey(one.row));
  const checked = table.checked
    ? new Set([
        ...table.checked,
        ...(shown ?? [])
          .filter((one) => one.type === "folder")
          .filter((one) => {
            const under = itemsUnder(one.node.path);
            return under.length > 0 && under.every((key) => table.checked?.has(key));
          })
          .map(keyOf),
      ])
    : undefined;
  const onCheck = table.onCheck
    ? (keys: Set<string>) => {
        const next = new Set([...keys].filter((key) => !isFolderKey(key)));
        for (const one of shown ?? []) {
          if (one.type !== "folder") continue;
          const key = keyOf(one);
          const was = checked?.has(key) ?? false;
          if (keys.has(key) !== was) {
            for (const item of itemsUnder(one.node.path)) {
              if (keys.has(key)) next.add(item);
              else next.delete(item);
            }
          }
        }
        table.onCheck?.(next);
      }
    : undefined;

  // The rows' buttons (a folder's, a handle, a ⋯, a row's actions, #860) are reached by the arrow
  // keys, not by Tab: the list keeps one Tab stop (#844). Done after each draw, as a row's buttons are the screen's.
  useEffect(() => {
    for (const one of box.current?.querySelectorAll<HTMLElement>(
      "tbody [data-folder], tbody .vx-row-strip button, tbody button.vx-row-strip, tbody [data-row-actions] button, tbody [data-row-actions] a",
    ) ?? []) {
      one.tabIndex = -1;
    }
  });

  // Right opens a folder and Left closes it or goes to its parent, in the first column; Alt and Up
  // or Down move a row in Your order; Shift+F10 opens a row's menu. The other keys are the table's.
  const focusRow = (key: string) => {
    const at = (shown ?? []).findIndex((one) => keyOf(one) === key);
    if (at < 0) return;
    const position = checked ? 1 : 0;
    const cell = box.current?.querySelector<HTMLElement>(`[data-cell="${at}:${position}"]`);
    // A folder's own button, which says what it is and whether it is open; else as the table does.
    const inner = cell?.querySelectorAll<HTMLElement>(
      "a:not([tabindex='-1']),button:not([data-strip]):not([tabindex='-1']),input",
    );
    (
      cell?.querySelector<HTMLElement>("[data-folder]") ?? (inner?.length === 1 ? inner[0] : cell)
    )?.focus();
  };
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("[role=menu],input,textarea,select,[contenteditable=true]")) return;
    const tr = target.closest<HTMLElement>("tr[data-row]");
    if (!tr) return;
    const key = tr.dataset.row ?? "";
    const row = (shown ?? []).find((one) => keyOf(one) === key);
    if (!row) return;
    const stopKey = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      const menu = [...tr.querySelectorAll<HTMLElement>("[aria-haspopup=menu]")].at(-1);
      if (!menu) return;
      stopKey();
      menu.focus();
      menu.click();
      return;
    }
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      // Not a move the table makes: it would go to the next row.
      stopKey();
      if (!movable(row)) return;
      // The rows it moves among are set as it takes the focus (below): this is a first press only.
      if (group !== groupOf(row)) {
        setGroup(groupOf(row));
        return;
      }
      sort.rowKeyDown(event, key);
      return;
    }
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const cell = target.closest<HTMLElement>("[data-cell]");
    if (!cell) return;
    if (Number(cell.dataset.cell?.split(":")[1]) !== (checked ? 1 : 0)) return;
    if (event.key === "ArrowRight") {
      if (row.type !== "folder") return;
      stopKey();
      if (!row.open) toggle(row.node.path);
      else {
        const folder = row.node.folders[0];
        const item = row.node.items[0];
        if (folder) focusRow(folderKey(folder.path));
        else if (item !== undefined) focusRow(table.rowKey(item));
      }
      return;
    }
    if (row.type === "folder" && row.open) {
      stopKey();
      toggle(row.node.path);
      return;
    }
    if (row.parent) {
      stopKey();
      focusRow(folderKey(row.parent));
    }
  };

  const open = (row: TreeRow<Row>) => {
    if (row.type === "folder") toggle(row.node.path, altClick.current);
    else table.onOpen?.(row.row);
  };

  // What a screen reader hears of each row: its level and its place among its siblings.
  const places = useMemo(() => {
    const out = new Map<string, { position: number; size: number }>();
    const counts = new Map<string, number>();
    for (const row of drawnRows ?? []) counts.set(row.parent, (counts.get(row.parent) ?? 0) + 1);
    const seen = new Map<string, number>();
    for (const row of drawnRows ?? []) {
      const position = (seen.get(row.parent) ?? 0) + 1;
      seen.set(row.parent, position);
      out.set(keyOf(row), { position, size: counts.get(row.parent) ?? position });
    }
    return out;
  }, [drawnRows, keyOf]);
  const factsOf = (row: TreeRow<Row>): TreeRowFacts => {
    const place = places.get(keyOf(row));
    return {
      level: row.depth + 1,
      position: place?.position ?? 1,
      setSize: place?.size ?? 1,
      ...(row.type === "folder" ? { expanded: row.open } : {}),
    };
  };
  const lookOf = (row: TreeRow<Row>): RowLook | undefined => {
    const key = keyOf(row);
    const leaving = closing.size > 0 && !shownKeys.has(key);
    const stagger = entering.get(key);
    const sortable = group !== undefined && groupOf(row) === group ? sort.row(key) : undefined;
    const className = leaving
      ? "vx-fold-out"
      : stagger !== undefined
        ? "vx-fold-in"
        : sortable
          ? "data-[dragging]:bg-raised data-[dragging]:shadow-drag"
          : undefined;
    const style: CSSProperties = {
      ...(sortable?.style ?? {}),
      ...(stagger !== undefined ? ({ "--vx-stagger": stagger } as CSSProperties) : {}),
    };
    return {
      className,
      style,
      ...(sortable
        ? {
            ref: sortable.ref,
            data: {
              "data-flip-key": sortable["data-flip-key"],
              "data-sortable-row": "",
              ...(sortable["data-dragging"] !== undefined ? { "data-dragging": "" } : {}),
            },
          }
        : {}),
    };
  };

  const host = useContext(ToolsHost);
  const tools =
    tree && everyFolder.length > 0 ? (
      <FolderTools
        order={order}
        onOrder={(next) => keep(next === "yours" ? undefined : next)}
        anyClosed={anyClosed}
        onAll={all}
        label={table.label}
      />
    ) : null;

  return (
    // The table inside takes the keyboard: this only adds the tree's keys before it.
    <div
      ref={holder}
      className="contents"
      onKeyDownCapture={onKeyDownCapture}
      onClickCapture={(event) => {
        altClick.current = event.altKey;
      }}
      // The rows a drag or Alt and an arrow move among are those of the row pointed at or focused.
      onPointerOver={(event) => takeGroup(event.target)}
      onFocusCapture={(event) => takeGroup(event.target)}
    >
      {tools ? (
        host?.slot ? (
          createPortal(tools, host.slot)
        ) : (
          <div className="flex justify-end px-4 py-2 md:px-6">{tools}</div>
        )
      ) : null}
      <DataTable<TreeRow<Row>>
        {...(table as unknown as DataTableProps<TreeRow<Row>>)}
        variant={table.variant === "static" ? "interactive" : table.variant}
        columns={treeColumns}
        rows={drawnRows}
        rowKey={keyOf}
        onOpen={open}
        href={(row) => (row.type === "item" ? table.href?.(row.row) : undefined)}
        tree={factsOf}
        rowLook={lookOf}
        actionsOnHover
        actions={
          table.actions
            ? (row) =>
                row.type === "item"
                  ? (table.actions?.(row.row) ?? [])
                  : folderMenu(row.node, setup, manage.menu)
            : undefined
        }
        detail={
          table.detail
            ? (row) => (row.type === "item" ? table.detail?.(row.row) : undefined)
            : undefined
        }
        checked={checked}
        onCheck={onCheck}
      />
      <div role="status" aria-live="polite" className="sr-only">
        {sort.said}
      </div>
      {manage.dialogs}
    </div>
  );
}

/** A list's id for the person's order setting: `folders.order:<id>`, as the server takes it. */
function orderKey(id: string): string {
  return (
    id
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/^([^a-z])/, "x$1")
      .slice(0, 40) || "list"
  );
}

/**
 * A cell's content, which grows from nothing as its row comes in and shrinks as it goes (#858): a
 * box whose one row goes from `0fr` to `1fr`, so nothing is measured. At rest it draws no box.
 */
function Fold({ children }: { children: ReactNode }) {
  return (
    <div className="vx-fold">
      <div className="vx-fold-body">{children}</div>
    </div>
  );
}

/**
 * The folder actions every folder offers (#766), for a screen that draws folders: in a dev
 * workspace, for someone who may write its resources, `menu` gives them and `dialogs` draws them.
 * Otherwise there are none. The workspace is the shell's read, shared.
 */
export function useFolderManage(
  root: string | undefined,
  link: string,
  /** Something was saved: the folders are read again. */
  onChanged?: (() => unknown) | undefined,
): {
  menu: ((folder: FolderInfo, extra?: MenuItem[], kind?: string) => MenuItem[]) | undefined;
  dialogs: ReactNode;
} {
  const manage = useFolderActions({
    root: root ?? "",
    link,
    onChanged: () => void onChanged?.(),
  });
  const workspace = useLoad<{ type: string }>(root ?? null);
  const may = useMay(root ?? null, "resource:write");
  const managing = workspace.data?.type === "dev" && may("resource:write");
  return { menu: managing ? manage.menu : undefined, dialogs: managing ? manage.dialogs : null };
}
