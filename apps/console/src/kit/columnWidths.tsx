import { Button } from "@volvel/ui";
import { columnsKey, type KeptColumns } from "@volvel/widgets";
import {
  createContext,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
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
  /** Sets several at once: every column's drawn width, when one is resized (#861). */
  const setMany = useCallback(
    (some: Readonly<Record<string, number>>) => {
      const next: Record<string, number> = { ...(kept?.widths ?? {}) };
      for (const [column, width] of Object.entries(some)) next[column] = Math.round(width);
      keep({ ...(kept ?? {}), widths: next });
    },
    [kept, keep],
  );
  const reset = useCallback(() => {
    const rest: KeptColumns = { ...(kept ?? {}) };
    delete (rest as { widths?: unknown }).widths;
    keep(Object.keys(rest).length > 0 ? rest : undefined);
  }, [kept, keep]);
  return { widths, set, setMany, reset, any: Object.keys(widths).length > 0 };
}
const NONE: Readonly<Record<string, number>> = Object.freeze({});

/** How wide a cell is drawn, in whole pixels, rounded down. */
export function drawnWidth(cell: Element): number {
  const box = cell.getBoundingClientRect().width;
  return Math.floor(box > 0 ? box : cell instanceof HTMLElement ? cell.offsetWidth : 0);
}

/**
 * How wide a row's cells are drawn, side by side, in whole pixels. Each edge is rounded where it
 * is, so no cell moves by more than half a pixel, and the last is rounded down, so they add up to
 * no more than the room they had: pinned, they draw what was drawn. A cell not shown is 0.
 */
export function drawnWidths(cells: readonly Element[]): number[] {
  const boxes = cells.map((cell) => cell.getBoundingClientRect());
  const shown = boxes.filter((box) => box.width > 0);
  if (shown.length === 0) return cells.map(drawnWidth);
  const origin = Math.min(...shown.map((box) => box.left));
  const last = boxes.lastIndexOf(shown[shown.length - 1] as DOMRect);
  return boxes.map((box, at) =>
    box.width > 0
      ? (at === last ? Math.floor(box.right - origin) : Math.round(box.right - origin)) -
        Math.round(box.left - origin)
      : 0,
  );
}

/**
 * Resizing one column moves only the edge that is dragged (#861). A table that is as wide as its
 * box gives the room a column takes or leaves to the columns that have no width of their own, on
 * both sides of it. So when a person starts to resize a column, every column shown is pinned at
 * the width it is drawn: the columns on its left stay where they are, the ones on its right move
 * with the edge, and the table is as wide as its columns. Wider than its box, it scrolls
 * sideways; narrower, the room is left at its right end. A drag, a key and a double click to fit
 * all do this.
 *
 * `measure` gives the drawn width of each column shown, by its key.
 */
export function usePinnedResize(
  kept: ReturnType<typeof useKeptWidths>,
  measure: () => Record<string, number>,
) {
  const [live, setLive] = useState<Record<string, number> | undefined>();
  const pinned = useRef<Record<string, number> | undefined>(undefined);
  const latest = useRef(measure);
  latest.current = measure;
  const { setMany } = kept;
  /** While dragging (`done` false), and once at the end, a key or a fit (`done` true). */
  const resize = useCallback(
    (column: string, width: number, done: boolean) => {
      const base = pinned.current ?? latest.current();
      if (done) {
        pinned.current = undefined;
        setLive(undefined);
        setMany({ ...base, [column]: width });
      } else {
        pinned.current = base;
        setLive({ ...base, [column]: width });
      }
    },
    [setMany],
  );
  /** A drag that ends where it started changes nothing. */
  const cancel = useCallback(() => {
    pinned.current = undefined;
    setLive(undefined);
  }, []);
  return { live, resize, cancel };
}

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

interface Look {
  font: string;
  /** Cut on purpose, or said only to a screen reader: no word of it needs the room. */
  cut: boolean;
  /** Said under the value: it wraps there, and does not ask for a line of its own. */
  detail: boolean;
  around: number;
}

/**
 * Whether an element is drawn. One that draws no box of its own (`display: contents`, as the
 * wrapper of a folder list's cells) is drawn when what holds it is, but `checkVisibility` says it
 * is not: so what holds it is asked (#930).
 */
function isDrawn(element: Element, cell: Element): boolean {
  let at = element;
  while (at !== cell && at.parentElement && getComputedStyle(at).display === "contents")
    at = at.parentElement;
  return at.checkVisibility ? at.checkVisibility() : true;
}

/**
 * The pieces of text a cell draws, each with its own font: a name in mono is measured in mono.
 * What is not drawn (a line shown only while another column is hidden, #876) is left out.
 */
function drawnTexts(cell: Element): (Look & { text: string })[] {
  const out: (Look & { text: string })[] = [];
  const fonts = new Map<Element, Look | null>();
  const inside = (found: Element | null) => found !== null && cell.contains(found);
  const walker = cell.ownerDocument.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !node.textContent) continue;
    let look = fonts.get(parent);
    if (look === undefined) {
      const style = getComputedStyle(parent);
      look = !isDrawn(parent, cell)
        ? null
        : {
            font: style.font || `${style.fontSize} ${style.fontFamily}`,
            cut: style.textOverflow === "ellipsis" || inside(parent.closest(".sr-only")),
            detail: inside(parent.closest("[data-detail]")),
            around: around(parent, cell),
          };
      fonts.set(parent, look);
    }
    if (look !== null) out.push({ text: node.textContent, ...look });
  }
  return out;
}

/**
 * The room a text's boxes take beside it inside the cell: the padding and border of each box
 * around it that is not plain inline text, such as a button's, and an icon beside it in a row and
 * the gap.
 */
function around(element: Element, cell: Element): number {
  let sum = 0;
  for (let at: Element | null = element; at && at !== cell; at = at.parentElement) {
    const style = getComputedStyle(at);
    // An icon beside the text in a row (a button's, a state's) is beside each of its words.
    if (style.display.endsWith("flex") && style.flexDirection.startsWith("row")) {
      const icons = [...at.children].filter((one) => !one.textContent?.trim());
      sum += icons.reduce((total, one) => total + one.getBoundingClientRect().width, 0);
      sum += icons.length * (Number.parseFloat(style.columnGap) || 0);
    }
    if (style.display === "inline") continue;
    sum +=
      (Number.parseFloat(style.paddingLeft) || 0) +
      (Number.parseFloat(style.paddingRight) || 0) +
      (Number.parseFloat(style.borderLeftWidth) || 0) +
      (Number.parseFloat(style.borderRightWidth) || 0);
  }
  return sum;
}

/** How wide a cell's text is on one line: a value cut in its middle counts whole (`data-full`). */
function lineWidth(cell: Element, font: string): number {
  const full = cell.querySelector<HTMLElement>("[data-full]")?.dataset.full;
  if (full) return textWidth(full, font);
  const pieces = drawnTexts(cell).filter((one) => !one.detail);
  const sum = pieces.reduce((total, one) => total + textWidth(one.text, one.font), 0);
  // Spaces at the ends of the cell are not drawn.
  const first = pieces[0];
  const last = pieces.at(-1);
  const ends =
    (first && /^\s/.test(first.text) ? textWidth(" ", first.font) : 0) +
    (last && /\s$/.test(last.text) ? textWidth(" ", last.font) : 0);
  // An icon beside the text, a button's padding: the most any piece has around it.
  const beside = pieces.reduce((most, one) => Math.max(most, one.around), 0);
  return Math.max(0, sum - ends) + beside;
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
    widest = Math.max(widest, lineWidth(cell, font));
  }
  return Math.min(cap, Math.ceil(widest + pad + 16));
}

/**
 * The width the longest word in the cells needs, with the cell's padding (#876): a column narrower
 * than that breaks the word inside it. A word ends at a space or after a hyphen, and where two
 * pieces of text meet, such as at a `<wbr>` (`Breakable` puts one after a path's slash). The words
 * of a detail under a state count too (#930). What is not drawn (a line shown only while another
 * column is hidden) and what a cell cuts on purpose are not counted.
 */
export function longestWord(cells: readonly Element[], cap = MAX_NATURAL): number {
  let widest = 0;
  for (const cell of cells.slice(0, 100)) {
    const pad = padding(getComputedStyle(cell));
    for (const { text, font, cut, around } of drawnTexts(cell)) {
      if (cut) continue;
      for (const word of text.split(/\s+|(?<=-)/)) {
        if (word) widest = Math.max(widest, textWidth(word, font) + around + pad);
      }
    }
  }
  return Math.min(cap, Math.ceil(widest));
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
  onCancel,
}: {
  /** The column's heading, for its name. */
  heading: string;
  /** The width the column is set to, when it is set. */
  width: number | undefined;
  /** Called while dragging (`done` false) and once at the end (`done` true). */
  onResize: (width: number, done: boolean) => void;
  onFit: () => void;
  /** Called when a drag ends where it started. */
  onCancel?: () => void;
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
    const cell = self.current?.parentElement;
    const from = (cell ? drawnWidth(cell) : 0) || now;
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
    else onCancel?.();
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
 * Where **Reset widths** goes (#787). A list's toolbar line takes it, on the left, so nothing on the
 * page changes while no width is changed: the wrapper that draws the toolbar (`CollectionView`,
 * `ListScreen`, Runs) wraps the toolbar and the table in `ResetWidthsHost`, and puts
 * `ResetWidthsSlot` first in the toolbar's line. A toolbar whose controls are in rows of their own
 * (a search over tabs) puts a slot first in its row of controls, and the wrapper's slot is then
 * only a fallback. The first table in a host takes the slot. A table
 * with no host, or whose host draws no slot, has a line of its own above its headings, only while
 * the button shows: an inset or framed table, a model's columns, the kit page.
 */
interface Host {
  /** The slot a toolbar's own row offers, or else the one its wrapper offers. */
  slot: HTMLElement | null;
  setSlot: (slot: HTMLElement | null) => void;
  setFallback: (slot: HTMLElement | null) => void;
  owner: string | undefined;
  claim: (owner: string) => void;
  release: (owner: string) => void;
}
const HostContext = createContext<Host | null>(null);

export function ResetWidthsHost({ children }: { children: ReactNode }) {
  const [own, setSlot] = useState<HTMLElement | null>(null);
  const [fallback, setFallback] = useState<HTMLElement | null>(null);
  const slot = own ?? fallback;
  const [owner, setOwner] = useState<string | undefined>();
  const claim = useCallback(
    (one: string) => setOwner((was) => (was === undefined ? one : was)),
    [],
  );
  const release = useCallback(
    (one: string) => setOwner((was) => (was === one ? undefined : was)),
    [],
  );
  const host = useMemo(
    () => ({ slot, setSlot, setFallback, owner, claim, release }),
    [slot, owner, claim, release],
  );
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}

/**
 * The place in a toolbar's line where a table's **Reset widths** shows. It draws no box of its own,
 * so the line is the same while the button is not there.
 */
export function ResetWidthsSlot({ fallback = false }: { fallback?: boolean }) {
  const host = useContext(HostContext);
  return (
    <span
      ref={fallback ? host?.setFallback : host?.setSlot}
      data-reset-widths-slot=""
      className="contents"
    />
  );
}

/**
 * **Reset widths**, for a table whose columns a person can resize: in its host's toolbar when there
 * is one, else on a line of its own above the headings, at the left with the first column. It
 * shows once a width was changed. Pressed, the focus goes to the first column's handle, which
 * stays, and not to the top of the page. Under 640 px there are no handles, and no button.
 */
export function ResetWidths({
  changed,
  onReset,
  table,
  inset = "px-4 md:px-6",
  own = false,
}: {
  /** A width was changed: the button shows. */
  changed: boolean;
  onReset: () => void;
  /** The table, for its first handle. */
  table: RefObject<HTMLElement | null>;
  /** The left padding of the table's first cells, so the line's button lines up with their text. */
  inset?: string;
  /** Always on its own line, whatever host it is in: a table inside a page's part. */
  own?: boolean;
}) {
  const outer = useContext(HostContext);
  const host = own ? null : outer;
  const me = useId();
  const claim = host?.claim;
  const release = host?.release;
  useLayoutEffect(() => {
    if (!claim || !release) return;
    claim(me);
    return () => release(me);
  }, [claim, release, me]);
  if (!changed) return null;
  const button = (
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
  );
  if (host?.slot && host.owner === me) {
    return createPortal(
      <span data-reset-widths="" className="inline-flex items-center max-sm:hidden">
        {button}
      </span>,
      host.slot,
    );
  }
  return (
    <div data-reset-widths="" className={`flex items-center pt-2 pb-1 max-sm:hidden ${inset}`}>
      {button}
    </div>
  );
}
