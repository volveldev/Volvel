import { type Field, filter as fuzzyFilter } from "@volvel/markup/fuzzy";
import { Button, Notice } from "@volvel/ui";
import { type ReactNode, useEffect, useState } from "react";
import { useLoad } from "../api.ts";
import { type CreateConfig, CreateDialog } from "../ListScreen.tsx";
import { useQueryValue, useUrlParam } from "../router.tsx";
import { type Needs, useNeeds } from "./Can.tsx";
import { type CollectionColumn, CollectionView } from "./CollectionView.tsx";
import type { FolderSetup } from "./FolderTable.tsx";
import { FilterChips, Inspector } from "./layout.tsx";
import { useRowActionColumns } from "./rowActions.tsx";
import { noMatch, SearchBox } from "./SearchBox.tsx";

/** One chip of a list's filter: its words, and which rows it keeps. */
export interface FilterChip<Row> {
  value: string;
  label: string;
  keeps: (row: Row) => boolean;
  /** What the list says when no row is kept: "No derived tables". */
  none: string;
}

/**
 * A workspace's list of one kind's items, in the Scripts layout (#855): it fills the work area,
 * its search and chips are in the toolbar, its rows are drawn in the workspace's folders, and a
 * row opens an inspector beside the list. It reads one GET route that answers `{ items }`.
 *
 * It takes what `ListScreen` took, so a list moves to it without losing anything: the create
 * dialog (and `?setup=` filling it), a second action beside it, the column of row actions, what
 * changing the list needs, and New … here on a folder. Tables, Data sources, Connections and
 * Variables use it.
 */
export function FolderCollection<Row>({
  title,
  description,
  path,
  columns,
  rowKey,
  empty,
  create,
  setupField,
  action,
  rowActions,
  needs,
  search: searchBy,
  chips,
  folders: tree,
  inspect,
  after,
}: {
  title: string;
  /** What the list is: in the ⓘ beside the title, and in the empty list. */
  description: string;
  /** A GET route returning `{ items: Row[] }`. */
  path: string;
  columns: CollectionColumn<Row>[];
  rowKey: (row: Row) => string;
  empty: { title: string; text?: ReactNode };
  create?: CreateConfig | undefined;
  /**
   * The create field that `?setup=<value>` fills: a refused deploy or promotion links to a list
   * with the name of what it lacks, and the dialog that makes it opens with that name in.
   */
  setupField?: string;
  /**
   * A button beside the title, for a screen whose way to add something is not a dialog. With
   * `create`, it stands before that button, for a second way in.
   */
  action?: ReactNode;
  /** A last column of actions on each row: a `RowStrip`, which shows on hover and on focus. */
  rowActions?: (row: Row, reload: () => void) => ReactNode;
  /** What changing the list takes: without it, the controls to change are greyed with the reason. */
  needs?: Needs;
  /** The search box, kept in the address as `q`. A row is found by `fields` and its folders' titles. */
  search: {
    /** What a screen reader says: "Find a table". */
    label: string;
    placeholder: string;
    /** The rows, in the plural, for "No tables match …". */
    noun: string;
    fields: readonly Field<Row>[];
  };
  /** Chips beside the search box, each keeping some rows, after All. Kept in the address as `show`. */
  chips?: readonly FilterChip<Row>[];
  /** The kind's folders (#764). With `newField`, a folder's New … here opens the create dialog. */
  folders: Omit<FolderSetup<Row>, "all"> & { newField?: string; newLabel?: string };
  /** A part of the screen under the list, in its scrolling pane (`CollectionView`'s `after`). */
  after?: ReactNode;
  /** The inspector of the row chosen, which is kept in the address as `item`. */
  inspect: {
    /** "Table": what the row is, over its name. */
    eyebrow: string;
    title: (row: Row) => string;
    body: (row: Row, reload: () => void) => ReactNode;
    /** Its main action first: the button that opens the item's page. */
    footer: (row: Row, reload: () => void) => ReactNode;
  };
}) {
  const list = useLoad<{ items: Row[] }>(path);
  const items = list.data?.items;
  const [query, setQuery] = useUrlParam("q", "");
  const [chip, setChip] = useUrlParam("show", "all");
  const [chosen, setChosen] = useUrlParam("item", undefined, { push: true });
  const fields = [...searchBy.fields, (row: Row) => tree.folders.wordsOf(tree.pathOf(row))];
  const found = items ? fuzzyFilter(query, items, fields) : undefined;
  const kept = chips?.find((one) => one.value === chip);
  const rows = found && kept ? found.filter(kept.keeps) : found;
  const searching = query.trim() !== "";

  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<ReactNode>();
  const [setup, setSetup] = useQueryValue("setup");
  const [filling, setFilling] = useState<string>();
  // New … here on a folder: the dialog opens with its path started at the folder (#764).
  const [startIn, setStartIn] = useState<string>();
  useEffect(() => {
    // Only a list that makes things this way reads it: Connections reads its own.
    if (!setup || !create || !setupField) return;
    setFilling(setup);
    setCreating(true);
    setSetup(null);
  }, [setup, create, setupField, setSetup]);

  const { can, line, reason } = useNeeds(needs);
  const allColumns = useRowActionColumns<Row>(columns, rowActions, {
    can,
    reload: list.reload,
    // A row's actions are a strip that shows on hover and on focus (#860).
    strip: true,
  });
  const createButton = create ? (
    <Button
      variant="primary"
      disabled={!can}
      {...(reason ? { tooltip: reason } : {})}
      onClick={() => setCreating(true)}
    >
      {create.action}
    </Button>
  ) : null;
  const actions =
    action || createButton ? (
      <span className="inline-flex flex-wrap items-center gap-2">
        {action}
        {createButton}
      </span>
    ) : undefined;

  const open = chosen ? items?.find((row) => rowKey(row) === chosen) : undefined;
  const close = () => setChosen(undefined);

  return (
    <>
      <CollectionView<Row>
        title={title}
        description={description}
        actions={actions}
        // What changing the list needs is said here, not given to the view: the screen's second
        // action may need another permission, and keeps its own.
        toolbar={
          <div className="flex flex-col gap-3">
            {line}
            {created ? <Notice tone="attention">{created}</Notice> : null}
            <div className="flex flex-wrap items-center gap-3">
              <SearchBox
                label={searchBy.label}
                placeholder={searchBy.placeholder}
                value={query}
                onChange={setQuery}
                {...(items && rows ? { count: { shown: rows.length, of: items.length } } : {})}
              />
              {chips && chips.length > 0 ? (
                <FilterChips
                  label="Show"
                  value={kept ? chip : "all"}
                  onChange={(value) => setChip(value === "all" ? undefined : value)}
                  options={[
                    { value: "all", label: "All", count: items?.length ?? 0 },
                    ...chips.map((one) => ({
                      value: one.value,
                      label: one.label,
                      count: (items ?? []).filter(one.keeps).length,
                    })),
                  ]}
                />
              ) : null}
            </div>
          </div>
        }
        folders={{
          ...tree,
          all: items,
          ...(!tree.newHere && tree.newField && create && can
            ? {
                newHere: {
                  label: tree.newLabel ?? `${create.action} here`,
                  start: (folder: string) => {
                    setStartIn(`${folder}/`);
                    setCreating(true);
                  },
                },
              }
            : {}),
        }}
        narrowed={searching || (rows?.length ?? 0) !== (items?.length ?? 0)}
        columns={allColumns}
        rows={rows}
        rowKey={rowKey}
        selected={chosen}
        onSelect={(row) => setChosen(rowKey(row))}
        error={list.error}
        onRetry={list.reload}
        loading={!list.data && !list.error}
        after={after}
        empty={
          searching && (items?.length ?? 0) > 0
            ? noMatch(searchBy.noun, query, () => setQuery(undefined))
            : kept && (items?.length ?? 0) > 0
              ? {
                  title: kept.none,
                  text: "Show them all instead.",
                  action: (
                    <Button size="small" onClick={() => setChip(undefined)}>
                      Show all
                    </Button>
                  ),
                }
              : { ...empty, ...(actions ? { action: actions } : {}) }
        }
        inspector={
          open ? (
            <Inspector
              open
              label={`The chosen ${tree.noun[0]}`}
              title={inspect.title(open)}
              eyebrow={inspect.eyebrow}
              onClose={close}
              footer={inspect.footer(open, list.reload)}
            >
              {inspect.body(open, list.reload)}
            </Inspector>
          ) : null
        }
      />
      {create && can ? (
        <CreateDialog
          // A name given by the address starts the form again, with the name in.
          key={filling ?? startIn ?? ""}
          config={create}
          open={creating}
          {...(filling && setupField
            ? { initial: { [setupField]: filling } }
            : startIn && tree.newField
              ? { initial: { [tree.newField]: startIn } }
              : {})}
          onClose={() => {
            setCreating(false);
            setStartIn(undefined);
          }}
          onCreated={(result) => {
            setCreating(false);
            setStartIn(undefined);
            setCreated(create.afterCreate?.(result, () => setCreated(undefined)));
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}
