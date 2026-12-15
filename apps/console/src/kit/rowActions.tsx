import { iconClassesOf, Menu, type MenuItem } from "@volvel/ui";
import { MoreHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import type { DataColumn } from "./DataTable.tsx";
import { useWide } from "./layout.tsx";

/**
 * A row's actions that show on hover and on focus only (F9, #860): a few quiet buttons and a ⋯ of
 * the rest, at the row's end, as on a folder list's ⋯ (#858). A button that a row needs before it
 * works, such as **Set** or **Connect**, goes in `shown`: it stays in view. On a screen with no
 * hover, and under the name on a phone, the strip is always in view.
 *
 * In a column of actions the `shown` buttons start at the column's left edge and the strip ends at
 * its right edge, so **Set** and **Change** line up from row to row whatever each row's strip
 * holds (#879).
 */
export function RowStrip({
  shown,
  children,
  menu,
  label,
}: {
  /** Buttons that stay in view, before the strip. */
  shown?: ReactNode;
  /** Quiet buttons that show on hover and on focus: Open, Rename. */
  children?: ReactNode;
  /** The ⋯ menu's items: the rest, with what deletes or removes last and in red. */
  menu?: MenuItem[] | undefined;
  /** The row's name, for the ⋯'s name: "Actions for screens/front-desk". */
  label: string;
}) {
  const more = menu && menu.length > 0;
  return (
    <span data-row-strip="" className="inline-flex flex-wrap items-center justify-end gap-1.5">
      {shown}
      {children || more ? (
        <span
          data-strip=""
          className="vx-row-strip ms-auto inline-flex flex-wrap items-center gap-1"
        >
          {children}
          {more ? (
            <Menu
              label={<MoreHorizontal aria-hidden="true" size={16} />}
              ariaLabel={`Actions for ${label}`}
              items={menu}
              align="end"
              triggerClassName={iconClassesOf("quiet", "small")}
            />
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/**
 * The cell that holds a row's actions, for a table that draws its own column of them (Approvals, a
 * connection group's members): pressing an action is not choosing the row, and on a phone the
 * strip is always in view (#860).
 */
export function RowActionsCell({
  children,
  under,
  className = "",
}: {
  children: ReactNode;
  /** The actions sit under the row's name, where they are always in view. */
  under?: boolean;
  className?: string;
}) {
  const roomy = useWide(640);
  const column = !under;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only stops the click reaching the row
    // biome-ignore lint/a11y/useKeyWithClickEvents: the buttons inside take the keyboard
    <span
      // On a phone the strip is always in view. Under the name it starts at the left; in a column
      // of its own it keeps to the row's end.
      data-row-actions={roomy && column ? "" : "under"}
      // In a column of its own (#876): on one line, and the column is as wide as this is
      // (`DataTable` measures `data-fit`). It is a line of text high, so buttons that show only on
      // hover and on focus do not make the row taller; they sit over the row's padding. It fills
      // the column, so a `RowStrip`'s buttons that stay in view start at the same place in every
      // row (#879); `DataTable` measures it at the width it needs.
      data-fit={column ? "" : undefined}
      // A button wider than the cell breaks its words over two lines rather than run past it
      // (#364), between its words and not inside one (#876).
      // On a phone, in a column of its own, the buttons are always in view: one over the other,
      // and the column as wide as the widest of them.
      className={
        column && roomy
          ? `ml-auto flex h-5 w-max min-w-full items-center justify-end gap-2 [&_[data-row-strip]]:flex-1 [&_button]:[overflow-wrap:normal] ${className}`
          : column
            ? `ml-auto flex w-min flex-wrap items-center justify-end gap-1 [&>span]:justify-end [&_button]:h-auto [&_button]:min-h-7 [&_button]:whitespace-normal [&_button]:[overflow-wrap:normal] [&_button]:py-1 pointer-coarse:[&_button]:min-h-8 ${className}`
            : `flex flex-wrap items-center gap-2 [&_button]:h-auto [&_button]:min-h-7 [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:[overflow-wrap:normal] [&_button]:py-1 pointer-coarse:[&_button]:min-h-8 justify-start ${className}`
      }
      onClick={(event) => event.stopPropagation()}
    >
      {children}
    </span>
  );
}

/**
 * The column of actions every list with row actions has: ListCollection, ListScreen and
 * FolderCollection all draw it from here, so they cannot drift apart. Its cell holds a `RowStrip`
 * (#860): it has no heading, as a folder list's ⋯ has none, and what is in the strip shows on hover
 * and on focus.
 *
 * On a phone a row keeps what says what it is, and its actions sit under that, always in view; a
 * column of them past the right edge would be reached only by a sideways scroll nobody is told
 * about. The first column then keeps room for the buttons beside it (it is `wide`) and the buttons
 * wrap, starting at the left, inside it. From a tablet up the actions are the last column, of the
 * first tier: it keeps its room and is never the column that is dropped.
 */
export function useRowActionColumns<Row>(
  columns: DataColumn<Row>[],
  rowActions: ((row: Row, reload: () => void) => ReactNode) | undefined,
  { can, reload }: { can: boolean; reload: () => void },
): DataColumn<Row>[] {
  const roomy = useWide(640);
  const [first, ...rest] = columns;
  if (!rowActions || !first) return columns;
  const actionsOf = (one: Row, under = false) => (
    <RowActionsCell under={under}>
      <fieldset disabled={!can} className="contents">
        {rowActions(one, reload)}
      </fieldset>
    </RowActionsCell>
  );
  if (!roomy) {
    // No column of actions at all: the table is not made wider for one, and nothing is left for a
    // sideways scroll to find.
    return [
      {
        ...first,
        // The buttons wrap under the name, so this is the column that takes the room.
        wide: true,
        cell: (one) => (
          <>
            {first.cell(one)}
            <div className="mt-2">{actionsOf(one, true)}</div>
          </>
        ),
      },
      ...rest,
    ];
  }
  return [first, ...rest, { header: "", align: "end", wide: true, cell: (one) => actionsOf(one) }];
}
