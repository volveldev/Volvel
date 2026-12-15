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
    <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
      {shown}
      {children || more ? (
        <span data-strip="" className="vx-row-strip inline-flex flex-wrap items-center gap-1">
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
 * The column of actions every list with row actions has (ListCollection and ListScreen both draw
 * it from here, so they cannot drift apart).
 *
 * On a phone a row keeps what says what it is, and its actions sit under that, where they are
 * seen at first view; a column of them past the right edge would be reached only by a sideways
 * scroll nobody is told about. The first column then keeps room for the buttons beside it (it is
 * `wide`) and the buttons wrap, starting at the left, inside it. From a tablet up the actions are
 * the last column. It is of the first tier: it keeps room for two buttons side by side and is
 * never the column that is dropped. A column of the second or third tier is, when the room the
 * table has is too small for it, and the buttons wrap inside it, never past the table.
 */
export function useRowActionColumns<Row>(
  columns: DataColumn<Row>[],
  rowActions: ((row: Row, reload: () => void) => ReactNode) | undefined,
  {
    can,
    reload,
    strip = false,
  }: {
    can: boolean;
    reload: () => void;
    /**
     * The actions are a `RowStrip` (#860): the column has no heading, as a folder list's ⋯ has
     * none, and its folder rows' ⋯ sits in it.
     */
    strip?: boolean;
  },
): DataColumn<Row>[] {
  const roomy = useWide(640);
  const [first, ...rest] = columns;
  if (!rowActions || !first) return columns;
  const actionsOf = (one: Row) => (
    // Pressing an action is not choosing the row.
    // biome-ignore lint/a11y/noStaticElementInteractions: only stops the click reaching the row
    // biome-ignore lint/a11y/useKeyWithClickEvents: the buttons inside take the keyboard
    <span
      data-row-actions={roomy ? "" : "under"}
      // A button wider than the cell breaks its words over two lines rather than run past it (#364).
      className={`flex flex-wrap items-center gap-2 [&_button]:h-auto [&_button]:min-h-7 [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:py-1 pointer-coarse:[&_button]:min-h-8 ${roomy ? "justify-end" : "justify-start"}`}
      onClick={(event) => event.stopPropagation()}
    >
      <fieldset disabled={!can} className="contents">
        {rowActions(one, reload)}
      </fieldset>
    </span>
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
            <div className="mt-2">{actionsOf(one)}</div>
          </>
        ),
      },
      ...rest,
    ];
  }
  // A strip has no heading, as a folder list's ⋯ has none (#860). It keeps the same room.
  if (strip) return [first, ...rest, { header: "", align: "end", wide: true, cell: actionsOf }];
  return [
    first,
    ...rest,
    {
      header: "Actions",
      align: "end",
      // Always shown: the other columns give way to it (they are measured against the room the
      // table has), never it to them. Room for two buttons side by side; past that they wrap
      // inside the cell, never past the table.
      wide: true,
      cell: actionsOf,
    },
  ];
}
