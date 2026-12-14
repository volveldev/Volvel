import { iconClassesOf, Menu, type MenuItem, pageIconOf, type TreeNode } from "@volvel/ui";
import { ChevronRight, Folder, FolderOpen, MoreHorizontal } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLoad } from "../api.ts";
import { navigate, useUrlParam } from "../router.tsx";
import { useMay } from "./Can.tsx";
import { type DataColumn, DataTable, type DataTableProps } from "./DataTable.tsx";
import { useFolderActions } from "./FolderActions.tsx";
import {
  countWords,
  type FolderFacts,
  type FolderInfo,
  type FolderNode,
  folderFacts,
  folderKey,
  folderLabel,
  foldersAbove,
  foldersOf,
  folderTree,
  folderWords,
  isFolderKey,
  phonePath,
  type Tree,
  type TreeRow,
  treeRows,
} from "./folderTree.ts";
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
  return useMemo(() => {
    const facts = folderFacts(now.data?.items, drafts ? deployed.data?.items : undefined);
    return { ...facts, wordsOf: (path: string) => folderWords(path, facts), root };
  }, [now.data, deployed.data, drafts, root]);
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
  /** The workspace's address in the console, for Open folder. */
  link: string;
  /** New … here: the kind's way to make an item, started in the folder. One for each kind it lists. */
  newHere?: NewHere | readonly NewHere[] | undefined;
  /** More of a folder's actions, after the screen's own. */
  more?: ((folder: FolderNode<Row>) => MenuItem[]) | undefined;
  /** The address's key for the closed folders, when a screen has two lists. `closed` by default. */
  param?: string;
}

/**
 * A folder's menu: Open folder, New … here, what the screen adds, then the folder actions every
 * folder has (`manage`).
 */
export function folderMenu<Row>(
  node: FolderNode<Row>,
  setup: FolderSetup<Row>,
  manage?: (folder: FolderInfo) => MenuItem[],
): MenuItem[] {
  const info = setup.folders.byPath.get(node.path) ?? folderInfoOf(node);
  return [
    { label: "Open folder", onSelect: () => navigate(folderHref(setup.link, node.path)) },
    ...[setup.newHere ?? []].flat().map((one) => ({
      label: one.label,
      onSelect: () => one.start(node.path),
    })),
    ...(setup.more?.(node) ?? []),
    ...(manage
      ? manage(info).map((item, index) => (index === 0 ? { ...item, separated: true } : item))
      : []),
  ];
}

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

const MENU_LOOK =
  "border border-line-control inline-flex size-7 items-center justify-center rounded-control text-ink-muted hover:bg-sunken hover:text-ink";

/**
 * Indents a row by its depth: a step each from a tablet up, and at most two steps on a phone, so a
 * deep folder keeps its room for its name (#764).
 */
function Indent({ depth, children }: { depth: number; children: ReactNode }) {
  if (depth === 0) return <>{children}</>;
  return (
    <div
      data-depth={depth}
      style={{ "--depth": depth, "--phone-depth": Math.min(depth, 2) } as CSSProperties}
      className="min-w-0 ps-[calc(var(--phone-depth)*1rem)] sm:ps-[calc(var(--depth)*1.25rem)]"
    >
      {children}
    </div>
  );
}

/** A folder's own row, in the first column: the button that opens it in place. */
function FolderCell<Row>({
  node,
  depth,
  open,
  here = false,
  noun,
  onToggle,
}: {
  node: FolderNode<Row>;
  depth: number;
  open: boolean;
  /** The folder the address asks for (`?folder=`): marked. */
  here?: boolean;
  noun: readonly [string, string];
  onToggle: () => void;
}) {
  const Icon = pageIconOf(node.icon ?? undefined) ?? (open ? FolderOpen : Folder);
  return (
    <Indent depth={depth}>
      {/* The button holds only the title, which starts its name, folderLabel: "Inventory, folder,
          6 scripts, draft". What else the row shows is beside it, not in it, so the visible
          words are always part of the name (axe: label-content-name-mismatch). */}
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-0.5">
          <button /* button-look: a folder's row, which opens it in place, as a tree's row does */
            type="button"
            data-folder={node.path}
            data-here={here || undefined}
            aria-expanded={open}
            aria-label={folderLabel(node, noun)}
            onClick={(event) => {
              // The row's own click would open it a second time.
              event.stopPropagation();
              onToggle();
            }}
            className={`flex min-w-0 items-start gap-1.5 rounded-control text-left text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus ${here ? "bg-selected" : ""}`}
          >
            <ChevronRight
              aria-hidden="true"
              size={16}
              className={`mt-0.5 shrink-0 text-ink-subtle transition-transform motion-fast motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
            />
            <Icon aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-ink-muted" />
            <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{node.title}</span>
          </button>
          {node.draft ? (
            <span className="shrink-0">
              <DraftMark draft="new" />
            </span>
          ) : null}
        </span>
        {/* Under the title: the path beside it (a folder named by its path says it once), and
            the count. Indented past the chevron and the icon. */}
        <span
          data-folder-facts=""
          className="flex min-w-0 flex-wrap items-center gap-x-2 ps-[2.75rem] text-meta text-ink-subtle"
        >
          {node.title !== node.path ? (
            <>
              <span
                title={node.path}
                className="hidden min-w-0 max-w-full truncate font-mono text-code sm:inline"
              >
                {node.path}
              </span>
              <span
                title={node.path}
                className="min-w-0 max-w-full truncate font-mono text-code sm:hidden"
              >
                {phonePath(node.path, depth)}
              </span>
            </>
          ) : null}
          <span className="shrink-0">{countWords(node.count, noun)}</span>
        </span>
      </span>
    </Indent>
  );
}

/**
 * A kind's list in the workspace's folders (#764, decision 0031 section 10): the same table as
 * every list (`DataTable`), with a row for each folder that opens in place, and the kind's own
 * columns for its items. One shared piece for every kind screen, so they cannot drift apart.
 *
 * - Folders are open until a person closes one. Which are closed is kept in the address
 *   (`?closed=`), so a reload, a link and Back keep the tree as it was. Open, nothing that a flat
 *   list showed is hidden; the console's `Tree` starts open too.
 * - A narrowed list (a search or a filter) opens the folders to what it shows. Closing the search
 *   returns to the folders as they were.
 * - The keyboard is the tree's (`Tree`, packages/ui): Up and Down move between rows, Right opens a
 *   folder, Left closes it or goes to its parent, Enter opens. In the other columns Right and Left
 *   move between cells, as in every list.
 * - A folder's ⋯ has Open folder, New … here, and what the screen adds. It is the list's column
 *   of actions when it has one, else it sits beside the folder's name.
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
  // The folder actions every folder has, with their dialogs, where folders can be changed.
  // The folder actions every folder has (#766): Edit details, Edit icon, Move, Rename, Remove
  // title and description, and Delete folder and everything in it. In a dev workspace, for
  // someone who may write its resources; the workspace is the shell's read, shared.
  const manage = useFolderManage(setup.folders.root, setup.link);
  const [param, setParam] = useUrlParam(setup.param ?? "closed", "");
  const closed = useMemo(() => new Set(param.split(",").filter(Boolean)), [param]);
  // What a person closed while the list is narrowed: forgotten when the narrowing changes.
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const rows = table.rows;
  const narrowedKey = narrowed ? rows?.map(table.rowKey).join("\n") : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search opens what it finds again
  useEffect(() => setShut(new Set()), [narrowedKey]);

  const tree = useMemo(
    () =>
      rows
        ? folderTree(rows, pathOf, setup.folders, {
            all: setup.all,
            sorted: table.sort !== undefined,
          })
        : undefined,
    [rows, pathOf, setup.folders, setup.all, table.sort],
  );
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
    setParam([...closed].filter((one) => !above.includes(one)).join(",") || undefined);
  }, [chosenPath]);
  const found = useMemo(
    () => (narrowed && rows ? foldersOf(rows, pathOf) : new Set<string>()),
    [narrowed, rows, pathOf],
  );
  const isOpen = (path: string) =>
    narrowed ? found.has(path) && !shut.has(path) : !closed.has(path);
  const toggle = (path: string) => {
    if (narrowed) {
      const next = new Set(shut);
      if (isOpen(path)) next.add(path);
      else next.delete(path);
      setShut(next);
      return;
    }
    const next = new Set(closed);
    if (isOpen(path)) next.add(path);
    else next.delete(path);
    setParam([...next].sort().join(",") || undefined);
  };
  const shown = tree ? treeRows(tree, isOpen) : undefined;

  // `?folder=` opens the tree at a folder, as a breadcrumb's folder leads here (#767): the folder
  // and those above it open, and its row is scrolled to and marked.
  const [at] = useUrlParam("folder");
  const drawn = shown !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once a folder is asked for and drawn
  useEffect(() => {
    if (!at || !drawn) return;
    const above = [...foldersAbove(`${at}/`), at];
    if (!narrowed && above.some((one) => closed.has(one))) {
      setParam([...closed].filter((one) => !above.includes(one)).join(",") || undefined);
    }
    const frame = requestAnimationFrame(() =>
      document
        .querySelector(`[data-folder="${CSS.escape(at)}"]`)
        ?.scrollIntoView({ block: "center" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [at, drawn]);

  const keyOf = (row: TreeRow<Row>) =>
    row.type === "folder" ? folderKey(row.node.path) : table.rowKey(row.row);
  const columns = table.columns;
  const last = columns.at(-1);
  // Where a folder's ⋯ goes: the table's own menu, the column of row actions, or beside its name.
  const menuIn: "actions" | "column" | "first" = table.actions
    ? "actions"
    : columns.length > 1 && last && (last.header === "Actions" || last.header === "")
      ? "column"
      : "first";
  const menuOf = (node: FolderNode<Row>) => {
    const items = folderMenu(node, setup, manage.menu);
    return items.length > 0 ? (
      <Menu
        label={<MoreHorizontal aria-hidden="true" size={16} />}
        ariaLabel={`Actions for the folder ${node.path}`}
        items={items}
        align="end"
        triggerClassName={MENU_LOOK}
      />
    ) : null;
  };
  const treeColumns: DataColumn<TreeRow<Row>>[] = columns.map((column, index) => ({
    ...column,
    cell: (row: TreeRow<Row>) => {
      if (row.type === "item") {
        return index === 0 ? (
          <Indent depth={row.depth}>{column.cell(row.row)}</Indent>
        ) : (
          column.cell(row.row)
        );
      }
      if (index === 0) {
        const cell = (
          <FolderCell
            node={row.node}
            depth={row.depth}
            open={row.open}
            here={row.node.path === at}
            noun={noun}
            onToggle={() => toggle(row.node.path)}
          />
        );
        return menuIn === "first" ? (
          <span className="flex min-w-0 items-start gap-2">
            <span className="min-w-0 flex-1">{cell}</span>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: only stops the click reaching the row */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: the menu takes the keyboard */}
            <span onClick={(event) => event.stopPropagation()}>{menuOf(row.node)}</span>
          </span>
        ) : (
          cell
        );
      }
      if (menuIn === "column" && index === columns.length - 1) {
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: only stops the click reaching the row
          // biome-ignore lint/a11y/useKeyWithClickEvents: the menu takes the keyboard
          <span className="flex justify-end" onClick={(event) => event.stopPropagation()}>
            {menuOf(row.node)}
          </span>
        );
      }
      return null;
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

  // Right opens a folder and Left closes it or goes to its parent, in the first column; the other
  // keys are the table's.
  const box = useRef<HTMLDivElement>(null);
  const focusRow = (key: string) => {
    const at = (shown ?? []).findIndex((one) => keyOf(one) === key);
    if (at < 0) return;
    const position = checked ? 1 : 0;
    const cell = box.current?.querySelector<HTMLElement>(`[data-cell="${at}:${position}"]`);
    // A folder's own button, which says what it is and whether it is open; else as the table does.
    const inner = cell?.querySelectorAll<HTMLElement>("a,button,input");
    (
      cell?.querySelector<HTMLElement>("[data-folder]") ?? (inner?.length === 1 ? inner[0] : cell)
    )?.focus();
  };
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target as HTMLElement;
    if (target.closest("[role=menu],input,textarea,select,[contenteditable=true]")) return;
    const cell = target.closest<HTMLElement>("[data-cell]");
    const tr = target.closest<HTMLElement>("tr[data-row]");
    if (!cell || !tr) return;
    if (Number(cell.dataset.cell?.split(":")[1]) !== (checked ? 1 : 0)) return;
    const key = tr.dataset.row ?? "";
    const row = (shown ?? []).find((one) => keyOf(one) === key);
    if (!row) return;
    const stop = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "ArrowRight") {
      if (row.type !== "folder") return;
      stop();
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
      stop();
      toggle(row.node.path);
      return;
    }
    if (row.parent) {
      stop();
      focusRow(folderKey(row.parent));
    }
  };

  const open = (row: TreeRow<Row>) => {
    if (row.type === "folder") toggle(row.node.path);
    else table.onOpen?.(row.row);
  };

  return (
    // The table inside takes the keyboard: this only adds the tree's keys before it.
    <div ref={box} className="contents" onKeyDownCapture={onKeyDownCapture}>
      <DataTable<TreeRow<Row>>
        {...(table as unknown as DataTableProps<TreeRow<Row>>)}
        variant={table.variant === "static" ? "interactive" : table.variant}
        columns={treeColumns}
        rows={shown}
        rowKey={keyOf}
        onOpen={open}
        href={(row) => (row.type === "item" ? table.href?.(row.row) : undefined)}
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
      {manage.dialogs}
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
): { menu: ((folder: FolderInfo) => MenuItem[]) | undefined; dialogs: ReactNode } {
  const manage = useFolderActions({ root: root ?? "", link, onChanged: () => {} });
  const workspace = useLoad<{ type: string }>(root ?? null);
  const may = useMay(root ?? null, "resource:write");
  const managing = workspace.data?.type === "dev" && may("resource:write");
  return { menu: managing ? manage.menu : undefined, dialogs: managing ? manage.dialogs : null };
}

/** The id of a folder's node in a `Tree`: apart from the ids a screen gives its items. */
export const folderNodeId = (path: string) => `folder:${path}`;

/**
 * The same folders for a screen drawn as a `Tree` (Queries' side pane, #764): each folder a node
 * that opens, with its icon, its title, its path in the code face and how many it holds.
 */
export function folderNodes<Row>(
  tree: Tree<Row>,
  itemNode: (row: Row) => TreeNode,
  noun: readonly [string, string],
  /** A folder's ⋯: `folderMenu`, as a table's folders have it. */
  menuOf?: (folder: FolderNode<Row>) => MenuItem[],
): TreeNode[] {
  const node = (folder: FolderNode<Row>): TreeNode => {
    const Icon = pageIconOf(folder.icon ?? undefined) ?? Folder;
    return {
      id: folderNodeId(folder.path),
      label: folder.title,
      icon: <Icon aria-hidden="true" size={14} className="shrink-0 text-ink-subtle" />,
      ...(folder.draft ? { badge: <DraftMark draft="new" /> } : {}),
      detail: <span className="font-mono text-code-sm">{folder.path}</span>,
      trailing: (
        <span className="shrink-0 text-meta text-ink-subtle">
          {" "}
          {countWords(folder.count, noun)}
        </span>
      ),
      ...(menuOf
        ? {
            actions: (
              <Menu
                label={<MoreHorizontal aria-hidden="true" size={14} />}
                ariaLabel={`Actions for the folder ${folder.path}`}
                items={menuOf(folder)}
                align="end"
                // A tree's row actions look as the Documentation tree's do.
                triggerClassName={iconClassesOf("quiet", "tiny")}
              />
            ),
          }
        : {}),
      children: [...folder.folders.map(node), ...folder.items.map(itemNode)],
    };
  };
  return [...tree.folders.map(node), ...tree.top.map(itemNode)];
}
