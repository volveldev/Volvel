import type { ReactNode } from "react";
import { type Needs, useNeeds } from "./Can.tsx";
import { ResetWidthsHost, ResetWidthsSlot } from "./columnWidths.tsx";
import { type DataColumn, DataTable, type DataTableProps } from "./DataTable.tsx";
import { type FolderSetup, FolderTable, FolderToolsHost, FolderToolsSlot } from "./FolderTable.tsx";
import { MasterDetail } from "./layout.tsx";
import { PageHeader } from "./PageHeader.tsx";

/** "End-user groups" → "end-user-groups": a list's id from its title. */
export const keyOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^([^a-z])/, "x$1")
    .slice(0, 40);

/** A column of a collection: the same shape as `DataTable`'s. */
export type CollectionColumn<Row> = DataColumn<Row>;

/**
 * A collection that fills the work area: a heading with the screen's one primary
 * action, a toolbar of filters, a list whose rows open an inspector beside it,
 * and the inspector itself. The list scrolls on its own, so choosing a row never
 * loses the place.
 */
export function CollectionView<Row>({
  title,
  description,
  actions,
  toolbar,
  columns,
  rows,
  rowKey,
  selected,
  onSelect,
  inspector,
  side,
  empty,
  error,
  onRetry,
  loading,
  label,
  table,
  helpKey,
  state,
  needs,
  folders,
  narrowed,
  after,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  toolbar?: ReactNode;
  columns: CollectionColumn<Row>[];
  rows: Row[] | undefined;
  rowKey: (row: Row) => string;
  selected?: string | undefined;
  onSelect?: (row: Row) => void;
  inspector?: ReactNode;
  side?: ReactNode;
  empty: { title: string; text?: ReactNode; action?: ReactNode };
  /** What failed: the error itself, so its request ID shows, or a sentence. */
  error?: unknown;
  /** Asks again, offered beside an error. */
  onRetry?: (() => void) | undefined;
  loading?: boolean;
  /** Names the list for screen readers. */
  label?: string;
  /** Anything else the table takes: sort, row actions, checkboxes, density, a footer. */
  table?: Partial<Omit<DataTableProps<Row>, "columns" | "rows" | "rowKey">>;
  /** The list's id, for its description once read; its title's words by default. */
  helpKey?: string;
  /** Something about the whole list, beside its title: a `HeadNote`. */
  state?: ReactNode;
  /**
   * What changing the list takes. Where this member does not hold it, a line says so under the
   * title, the screen's actions are switched off, and so is the column of row actions (the one
   * with no header, or "Actions"). Reading is not hidden (GOV-37).
   */
  needs?: Needs;
  /**
   * The rows are a kind's items, drawn in the workspace's folders (#764): a row for each folder,
   * which opens in place (`FolderTable`).
   */
  folders?: FolderSetup<Row> | undefined;
  /** A search or a filter shows less than the list has: the folders open to what it shows. */
  narrowed?: boolean;
  /**
   * A part of the screen under the list, in the list's own scrolling pane: Connections keeps its
   * connection groups there.
   */
  after?: ReactNode;
}) {
  const { can, line } = useNeeds(needs);
  const offered =
    can || !actions ? (
      actions
    ) : (
      <fieldset disabled className="contents">
        {actions}
      </fieldset>
    );
  const emptyAction =
    can || !empty.action ? (
      empty.action
    ) : (
      <fieldset disabled className="contents">
        {empty.action}
      </fieldset>
    );
  const shown: CollectionColumn<Row>[] = can
    ? columns
    : columns.map((column) =>
        column.header === "" || column.header === "Actions"
          ? {
              ...column,
              cell: (row: Row) => (
                <fieldset disabled className="contents">
                  {column.cell(row)}
                </fieldset>
              ),
            }
          : column,
      );
  const list: DataTableProps<Row> = {
    ...table,
    beside: inspector !== undefined && inspector !== null,
    label: label ?? title,
    columns: shown,
    rows,
    rowKey,
    selected,
    ...(onSelect ? { onOpen: onSelect } : {}),
    // An empty list offers what the page offers: making the first one.
    empty: {
      ...(emptyAction || !offered
        ? { ...empty, action: emptyAction }
        : { ...empty, action: offered }),
      // The sentence that was folded into help stays where a first list is made.
      text: empty.text ?? description,
    },
    error,
    onRetry,
    loading,
  };
  return (
    <ResetWidthsHost>
      <FolderToolsHost>
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="border-line border-b px-4 py-3 md:px-6">
            <PageHeader
              title={title}
              description={description}
              actions={offered}
              toolbar={
                line ? (
                  <div className="flex flex-col gap-3">
                    {line}
                    {inLine(toolbar, folders !== undefined)}
                  </div>
                ) : (
                  inLine(toolbar, folders !== undefined)
                )
              }
              helpKey={helpKey ?? keyOf(title)}
              state={state}
              oneRow
            />
          </div>
          <MasterDetail inspector={inspector} side={side}>
            {folders ? (
              <FolderTable<Row> {...list} folders={folders} narrowed={narrowed ?? false} />
            ) : (
              <DataTable {...list} />
            )}
            {after}
          </MasterDetail>
        </div>
      </FolderToolsHost>
    </ResetWidthsHost>
  );
}

/**
 * The toolbar's line, with the table's Reset widths first, on the left, once a width is changed
 * (#787). The slot draws nothing until then, so the toolbar is as it was. A folder list's controls
 * (Your order | A–Z, Expand all) end the line (#858), and wrap under it when the search and its
 * chips would have less than 28rem.
 */
function inLine(toolbar: ReactNode, folders = false): ReactNode {
  if (!toolbar && !folders) return toolbar;
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
      {/* No box at all until it holds the button. */}
      <div className="hidden items-center self-center has-[button]:flex">
        <ResetWidthsSlot fallback />
      </div>
      {/* The search and its chips keep a line's room: the folder controls go under them first. */}
      <div className="min-w-[min(100%,28rem)] flex-1">{toolbar}</div>
      {folders ? (
        <div className="hidden shrink-0 items-center self-center has-[button]:flex">
          <FolderToolsSlot />
        </div>
      ) : null}
    </div>
  );
}
