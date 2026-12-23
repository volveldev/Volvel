import { Tabs as Base } from "@base-ui/react/tabs";
import { type ReactNode, useLayoutEffect, useRef } from "react";

export interface TabItem {
  /** Identifies the tab in `value` and `onChange`. */
  id: string;
  label: string;
  content: ReactNode;
  disabled?: boolean;
  /** A dot after the label: something in this tab needs fixing, said in these words. No dot otherwise. */
  attention?: string;
  /** A small drawing before the label: a page's icon in the menu. */
  icon?: ReactNode;
  /** A count after the label. `null` when it is not known yet: its room is kept, for two digits. */
  count?: number | null;
  /** A few quiet words after the label: what the tab holds now, such as `3 rows · 22 ms`. */
  note?: string;
  /**
   * How many characters the note may have, for one that comes and goes as the tab's content is
   * asked for. Its room is kept from the start, so that the tabs after it do not move under the
   * pointer when an answer comes.
   */
  noteRoom?: number;
}

export interface TabsProps {
  /** Names the row of tabs for screen readers: "Order sections". */
  label: string;
  tabs: TabItem[];
  /** The open tab. Leave it out to let the tabs keep track themselves, starting at the first. */
  value?: string;
  onChange?: (id: string) => void;
  /** Tighter tabs for a narrow panel (an inspector), so a row of four fits without scrolling. */
  dense?: boolean;
  /**
   * `underline` is a row of words with a line under the open one. `pills` is the
   * boards' segmented bar: a dark track, the open tab raised in it, the tabs
   * sharing its width.
   */
  variant?: "underline" | "pills";
  /** Drawn at the end of the row of tabs, on its line while there is room: a line or a chip. */
  end?: ReactNode;
  /**
   * The tabs fill the height they are given: the row of tabs stays, and the open tab's content
   * scrolls on its own, one scroll region (F8).
   */
  fill?: boolean;
}

/** Sections of one page, one visible at a time. The arrow keys move between the tabs. */
export function Tabs({
  label,
  tabs,
  value,
  onChange,
  dense = false,
  variant = "underline",
  end,
  fill = false,
}: TabsProps) {
  const pills = variant === "pills";
  const listRef = useRef<HTMLDivElement>(null);
  // What the strip holds: a count or a note that arrives later widens a tab.
  const held = tabs.map((tab) => `${tab.id}:${tab.label}:${tab.count}:${tab.note}`).join("|");
  // A strip too narrow for its tabs scrolls sideways: the open tab is scrolled into view, in the
  // strip alone, never the page, when it opens and when the tabs change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` is when the tabs' widths change.
  useLayoutEffect(() => {
    const strip = listRef.current;
    const open = strip?.querySelector<HTMLElement>("[role=tab][data-active]");
    if (!strip || !open || strip.scrollWidth <= strip.clientWidth) return;
    const box = strip.getBoundingClientRect();
    const tab = open.getBoundingClientRect();
    if (tab.left < box.left) strip.scrollLeft -= box.left - tab.left;
    else if (tab.right > box.right) strip.scrollLeft += tab.right - box.right;
  }, [value, held]);
  /*
   * The strip scrolls sideways only, never up and down (#728): `overflow-x: auto` alone turns
   * `overflow-y` to `auto` too, and anything a pixel below the strip then gave it a vertical
   * scrollbar. So the strip's line is drawn inside it (an inset box-shadow; a border in forced
   * colors, where shadows are not drawn), and the open tab's underline covers that line from
   * inside the strip, reaching nowhere below it.
   */
  const list = (
    <Base.List
      ref={listRef}
      aria-label={label}
      className={
        pills
          ? "grid auto-cols-fr grid-flow-col gap-0.5 overflow-x-auto overflow-y-hidden rounded-control border border-line bg-track p-1"
          : `flex ${dense ? "gap-0" : "gap-1"} overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--vx-line)] forced-colors:border-b forced-colors:border-[CanvasText]`
      }
    >
      {tabs.map((tab) => (
        <Base.Tab
          key={tab.id}
          value={tab.id}
          disabled={tab.disabled === true}
          className={
            pills
              ? "inline-flex h-7 items-center justify-center gap-1.5 rounded-inner px-2 text-body-sm font-medium whitespace-nowrap text-ink-muted hover:text-ink data-[active]:bg-raised data-[active]:text-ink data-[active]:shadow-[0_0_0_1px_var(--vx-line-strong)] forced-colors:data-[active]:underline forced-colors:data-[active]:underline-offset-4 data-[disabled]:opacity-50"
              : `border-b-2 border-transparent forced-colors:border-[Canvas] ${dense ? "px-2 text-body-sm" : "px-3"} py-2 font-medium whitespace-nowrap text-ink-muted hover:text-ink data-[active]:border-action data-[active]:text-action forced-colors:data-[active]:border-[Highlight] forced-colors:data-[active]:underline forced-colors:data-[active]:underline-offset-4 data-[disabled]:opacity-50`
          }
        >
          {tab.icon ? (
            <span aria-hidden="true" className="mr-1.5 inline-flex shrink-0 align-text-bottom">
              {tab.icon}
            </span>
          ) : null}
          {tab.label}
          {tab.count !== undefined ? (
            <span
              className={`inline-block min-w-[2ch] text-start text-meta text-ink-subtle tabular-nums ${pills ? "" : "ms-1.5"}`}
            >
              {tab.count === null ? null : (
                <>
                  {/* Said apart from the label: "Columns, 2", not "Columns2". */}
                  <span className="sr-only">, </span>
                  {tab.count}
                </>
              )}
            </span>
          ) : null}
          {tab.note !== undefined || tab.noteRoom !== undefined ? (
            <span
              className="ms-1.5 inline-block text-start font-mono text-code-sm font-normal text-ink-subtle tabular-nums"
              {...(tab.noteRoom === undefined ? {} : { style: { minWidth: `${tab.noteRoom}ch` } })}
            >
              {tab.note === undefined ? null : (
                <>
                  <span className="sr-only">, </span>
                  {tab.note}
                </>
              )}
            </span>
          ) : null}
          {tab.attention ? (
            <>
              <span
                aria-hidden="true"
                data-attention=""
                className="size-1.5 rounded-full bg-attention"
              />
              <span className="sr-only">, needs fixing: {tab.attention}</span>
            </>
          ) : null}
        </Base.Tab>
      ))}
    </Base.List>
  );
  return (
    <Base.Root
      {...(value === undefined ? { defaultValue: tabs[0]?.id } : { value })}
      onValueChange={(next: string) => onChange?.(next)}
      {...(fill ? { className: "flex min-h-0 flex-1 flex-col" } : {})}
    >
      {end === undefined ? (
        list
      ) : (
        <div
          className={`flex flex-wrap items-center justify-between gap-x-3 ${pills ? "" : "border-b border-line"}`}
        >
          <div className="min-w-0 ps-1 [&>[role=tablist]]:border-b-0 [&>[role=tablist]]:shadow-none">
            {list}
          </div>
          <div className="flex min-w-0 items-center gap-2 px-3 py-1">{end}</div>
        </div>
      )}
      {tabs.map((tab) => (
        <Base.Panel
          key={tab.id}
          value={tab.id}
          className={
            fill ? "min-h-0 flex-1 overflow-auto data-[hidden]:hidden" : pills ? "pt-3" : "pt-4"
          }
        >
          {tab.content}
        </Base.Panel>
      ))}
    </Base.Root>
  );
}
