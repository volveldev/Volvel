import { Button } from "@volvel/ui";
import { columnsKey, type KeptColumns } from "@volvel/widgets";
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { usePreference } from "../prefs.ts";

/**
 * The widths a person gives a console table's columns (#735), kept with their other settings under
 * `columns:console/<list>`: the key scheme the tables of apps use for their order (#731).
 */

/** The narrowest a column is made, whatever its heading. */
export const MIN_COLUMN = 64;
/** The widest a column is made by a drag, a key or a fit. */
export const MAX_COLUMN = 960;
/** How far an arrow key moves a handle, and with Shift. */
export const STEP = 16;
export const BIG_STEP = 64;
/** The widest a column is made by its content when nobody has set it. */
export const MAX_NATURAL = 448;

const clamp = (width: number, min: number) =>
  Math.round(Math.min(MAX_COLUMN, Math.max(min, MIN_COLUMN, width)));

/** The widths kept for one table, by column key, and how to change them. */
export function useKeptWidths(table: string) {
  const key = columnsKey("console", table);
  const [kept, keep] = usePreference<KeptColumns | undefined>(key, undefined);
  const widths = kept?.widths ?? NONE;
  const set = useCallback(
    (column: string, width: number | undefined) => {
      const next: Record<string, number> = { ...(kept?.widths ?? {}) };
      if (width === undefined) delete next[column];
      else next[column] = Math.round(width);
      const rest: KeptColumns = { ...(kept ?? {}) };
      delete (rest as { widths?: unknown }).widths;
      keep(
        Object.keys(next).length > 0
          ? { ...rest, widths: next }
          : Object.keys(rest).length > 0
            ? rest
            : undefined,
      );
    },
    [kept, keep],
  );
  const reset = useCallback(() => {
    const rest: KeptColumns = { ...(kept ?? {}) };
    delete (rest as { widths?: unknown }).widths;
    keep(Object.keys(rest).length > 0 ? rest : undefined);
  }, [kept, keep]);
  return { widths, set, reset, any: Object.keys(widths).length > 0 };
}
const NONE: Readonly<Record<string, number>> = Object.freeze({});

let canvas: CanvasRenderingContext2D | null | undefined;
/** How wide a text is drawn in a font, in pixels; an estimate where nothing can measure. */
export function textWidth(text: string, font: string): number {
  if (canvas === undefined) {
    try {
      canvas =
        typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    } catch {
      canvas = null;
    }
  }
  if (!canvas) return text.length * 7;
  canvas.font = font;
  return canvas.measureText(text).width;
}

/** The text a cell shows in full: a value cut in its middle keeps its whole in `data-full`. */
function fullText(cell: Element): string {
  const full = cell.querySelector<HTMLElement>("[data-full]")?.dataset.full;
  if (full) return full;
  let text = "";
  for (const node of cell.childNodes) {
    if (node instanceof HTMLElement && node.dataset.detail !== undefined) continue;
    text += node.textContent ?? "";
  }
  return text.trim();
}

const padding = (style: CSSStyleDeclaration) =>
  (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);

/**
 * How wide the cells need to be to show their values on one line: the widest of them, with their
 * padding and a little for a badge's or an icon's room.
 */
export function naturalWidth(cells: readonly Element[], cap = MAX_NATURAL): number {
  let widest = 0;
  let font: string | undefined;
  let pad = 0;
  for (const cell of cells.slice(0, 100)) {
    if (font === undefined) {
      const style = getComputedStyle(cell);
      font = style.font || `${style.fontSize} ${style.fontFamily}`;
      pad = padding(style);
    }
    widest = Math.max(widest, textWidth(fullText(cell), font));
  }
  return Math.min(cap, Math.ceil(widest + pad + 16));
}

/**
 * The width the widest cell that runs out needs: what it holds that does not wrap, with its
 * padding. A cell that cuts what it shows (`truncate`) is meant to, and is not counted.
 */
export function overrun(cells: readonly Element[]): number {
  let widest = 0;
  for (const cell of cells.slice(0, 100)) {
    if (!(cell instanceof HTMLElement) || cell.scrollWidth <= cell.clientWidth + 1) continue;
    const style = getComputedStyle(cell);
    if (style.overflowX !== "visible" || style.textOverflow === "ellipsis") continue;
    widest = Math.max(widest, cell.scrollWidth + (Number.parseFloat(style.paddingRight) || 0));
  }
  return Math.ceil(widest);
}

/** The narrowest a column is made: its heading whole, and never under `MIN_COLUMN`. */
export function headingMinimum(heading: Element): number {
  const style = getComputedStyle(heading);
  const words = textWidth(
    heading.textContent?.trim() ?? "",
    style.font || `${style.fontSize} ${style.fontFamily}`,
  );
  // A sort button's arrow beside it.
  const arrow = heading.querySelector("button") ? 16 : 0;
  return Math.max(MIN_COLUMN, Math.ceil(words + padding(style) + arrow + 8));
}

/**
 * The handle on a heading's right edge, inside the heading so it draws past nothing (#735): a thin
 * line shown on hover and focus. Dragged, it sets the column's width; by keyboard, Left and Right
 * move it 16 px (Shift: 64), and Home makes it as narrow as its heading allows. A double click fits
 * the column to its widest cell. Enter does nothing, and Up and Down go on to the table's rows. It
 * sits in a heading that is `relative`.
 */
export function ResizeHandle({
  heading,
  width,
  onResize,
  onFit,
}: {
  /** The column's heading, for its name. */
  heading: string;
  /** The width the column is set to, when it is set. */
  width: number | undefined;
  /** Called while dragging (`done` false) and once at the end (`done` true). */
  onResize: (width: number, done: boolean) => void;
  onFit: () => void;
}) {
  const self = useRef<HTMLDivElement | null>(null);
  const [drawn, setDrawn] = useState<number | undefined>();
  const going = useRef<{ x: number; from: number; min: number; to: number } | undefined>(undefined);
  // What the column measures, for `aria-valuenow` when nobody set it.
  useLayoutEffect(() => {
    const cell = self.current?.parentElement;
    if (!cell) return;
    const read = () => setDrawn(cell.offsetWidth || undefined);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(read);
    watch.observe(cell);
    return () => watch.disconnect();
  }, []);
  const now = width ?? drawn ?? MIN_COLUMN;
  const minimum = () => {
    const cell = self.current?.parentElement;
    return cell ? headingMinimum(cell) : MIN_COLUMN;
  };
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const from = self.current?.parentElement?.offsetWidth ?? now;
    going.current = { x: event.clientX, from, min: minimum(), to: from };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const drag = going.current;
    if (!drag) return;
    drag.to = clamp(drag.from + event.clientX - drag.x, drag.min);
    onResize(drag.to, false);
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    const drag = going.current;
    if (!drag) return;
    going.current = undefined;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (drag.to !== drag.from) onResize(drag.to, true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = event.shiftKey ? BIG_STEP : STEP;
    const to =
      event.key === "ArrowLeft"
        ? now - by
        : event.key === "ArrowRight"
          ? now + by
          : event.key === "Home"
            ? 0
            : undefined;
    // Enter does nothing here (#781): a person tabbing to a row passes the handles, and Enter on
    // the way would change a column and keep the width. A double click fits the column.
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (to === undefined) return;
    // The table's own arrows move between its cells: these are the handle's.
    event.preventDefault();
    event.stopPropagation();
    onResize(clamp(to, minimum()), true);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a separator that moves is a widget, not an <hr>
    <div
      ref={self}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Width of ${heading}`}
      aria-valuenow={Math.round(now)}
      aria-valuemin={MIN_COLUMN}
      aria-valuemax={MAX_COLUMN}
      tabIndex={0}
      data-resize-handle=""
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onFit();
      }}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={onKeyDown}
      className="group/handle absolute inset-y-0 right-0 z-[1] flex w-2 cursor-col-resize touch-none justify-end outline-none max-sm:hidden"
    >
      <span
        aria-hidden="true"
        className="my-1 w-px bg-line-strong opacity-0 transition-opacity motion-fast group-hover/handle:w-0.5 group-hover/handle:bg-action group-hover/handle:opacity-100 group-focus-visible/handle:w-0.5 group-focus-visible/handle:bg-focus group-focus-visible/handle:opacity-100 [th:hover_&]:opacity-100"
      />
    </div>
  );
}

/**
 * The line above a table whose columns a person can resize (#787): **Reset widths**, at the left
 * with the first column, once a width was changed. The line keeps its height when the button is
 * not there, so the table does not move when it shows or goes. Pressed, the focus goes to the first
 * column's handle, which stays, and not to the top of the page. Every resizable table draws it
 * the same way: `DataTable` and a model's columns. Under 640 px there are no handles, and no line.
 */
export function ResetWidthsLine({
  changed,
  onReset,
  table,
  inset = "px-4 md:px-6",
}: {
  /** A width was changed: the button shows. */
  changed: boolean;
  onReset: () => void;
  /** The table, for its first handle. */
  table: RefObject<HTMLElement | null>;
  /** The left padding of the table's first cells, so the button lines up with their text. */
  inset?: string;
}) {
  return (
    <div data-reset-widths="" className={`flex h-9 items-center max-sm:hidden ${inset}`}>
      {changed ? (
        <Button
          size="small"
          variant="quiet"
          onClick={() => {
            table.current?.querySelector<HTMLElement>("[data-resize-handle]")?.focus();
            onReset();
          }}
        >
          Reset widths
        </Button>
      ) : null}
    </div>
  );
}
