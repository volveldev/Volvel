import { DOCS_ICON_NAMES, iconParts } from "@volvel/docs-site/icons";
import { rank } from "@volvel/markup/fuzzy";
import { Button, Dialog, Notice, pageIconOf } from "@volvel/ui";
import { Ban, Folder, FolderOpen, Search } from "lucide-react";
import {
  createElement,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

/**
 * An icon a docs site draws, by its name, drawn as the site draws it: the shapes come from
 * `@volvel/docs-site`, never a copy. A name the site does not know draws nothing.
 */
export function SiteIcon({
  name,
  size = 16,
  className = "",
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  const parts = iconParts(name);
  if (parts.length === 0) return null;
  // The same shapes the site writes as markup, built here as elements.
  return (
    <svg
      className={`icon shrink-0 ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-icon={name}
    >
      {parts.map((part, index) => createElement(part.tag, { key: index, ...part.attributes }))}
    </svg>
  );
}

/** Whether a docs site can draw an icon of this name. */
export const isSiteIcon = (name: string | null | undefined): name is string =>
  typeof name === "string" && DOCS_ICON_NAMES.includes(name);

/**
 * A folder's icon, drawn: the one rule for every place that draws one (#826). A name a site can
 * draw is drawn as the site draws it; a name only an app's page has (a folder's file from before
 * #807) is drawn as the page draws it; any other name, or none, is a folder, open when the folder
 * is. With `siteOnly`, a name no site draws is a folder too: for the Documentation tree, which
 * shows what the site will show.
 */
export function FolderIcon({
  icon,
  size = 16,
  open = false,
  siteOnly = false,
  className = "text-ink-muted",
}: {
  icon: string | null | undefined;
  size?: number;
  /** The folder is open: a plain folder is drawn open. */
  open?: boolean;
  /** Draw only a name a site can draw. */
  siteOnly?: boolean;
  /** Its color and place, beside `shrink-0`. */
  className?: string;
}) {
  if (isSiteIcon(icon)) return <SiteIcon name={icon} size={size} className={className} />;
  const page = siteOnly ? undefined : pageIconOf(icon ?? undefined);
  const Icon = page ?? (open ? FolderOpen : Folder);
  return (
    <Icon
      aria-hidden="true"
      size={size}
      className={`shrink-0 ${className}`}
      data-icon={page ? icon : open ? "folder-open" : "folder"}
    />
  );
}

/** The smallest a cell of the grid is, and the space between cells, in pixels. */
const CELL = 88;
const GAP = 8;
/** How many columns the grid has before it is measured: in a test, and on its first frame. */
const COLUMNS = 6;

/** "No icon", which is always the grid's first cell. */
const NONE = "";

/**
 * Selects an icon from the icons a docs site can draw, for a folder's `folder.yaml` (decision
 * 0031). The one place a folder's icon is picked: the docs tree's **Edit icon…** opens it, and so
 * can any kind's folder page. A grid of the icons, each drawn with its name, a search by name, and
 * **No icon**. **Save** hands the choice to `onSave`, **Cancel** changes nothing.
 *
 * By keyboard: typing goes to the search; ↓ from the search goes into the grid; the arrows move in
 * the grid and select; Enter saves what is selected; Esc closes, as Cancel.
 */
export function IconPicker({
  open,
  title,
  value,
  onClose,
  onSave,
  icons = DOCS_ICON_NAMES,
  note,
}: {
  open: boolean;
  title: string;
  /** The icon now, or nothing. */
  value: string | undefined;
  onClose: () => void;
  /** Saves the icon, or `undefined` for none. Gives back a problem to show, or nothing when it is saved. */
  onSave: (icon: string | undefined) => Promise<string | undefined> | string | undefined;
  /** The icons to offer. Left out, every icon a docs site can draw. */
  icons?: readonly string[];
  /** Said above the grid: where the icon shows, when that is not where the person may expect. */
  note?: string | undefined;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(value ?? NONE);
  const [at, setAt] = useState(0);
  const [columns, setColumns] = useState(COLUMNS);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  const found = useMemo(
    () => (query.trim() === "" ? [...icons] : rank(query, icons, [(name) => name])),
    [icons, query],
  );
  /** What the grid holds: No icon, then the icons that match the search. */
  const cells = useMemo(() => [NONE, ...found], [found]);
  const current = value ?? NONE;
  const unknown = current !== NONE && !icons.includes(current);

  // Each time it opens, it starts from the icon the folder has, with nothing typed.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setChosen(current);
    setProblem(undefined);
    setSaving(false);
    setAt(Math.max(0, [NONE, ...icons].indexOf(current)));
  }, [open, current, icons]);

  // A new search starts on the icon selected, when it matches, else on the one that matches best.
  // With nothing typed it starts on what is selected, which may be No icon.
  // biome-ignore lint/correctness/useExhaustiveDependencies: by the search only
  useEffect(() => {
    const here = cells.indexOf(chosen);
    if (query.trim() === "") setAt(Math.max(0, here));
    else setAt(here >= 1 ? here : Math.min(1, cells.length - 1));
  }, [query]);

  // The grid has as many columns as its width holds: fewer on a phone. It is measured once it is
  // drawn, which is after the dialog opens, and again whenever its width changes.
  const watching = useRef<ResizeObserver | undefined>(undefined);
  const gridRef = useCallback((box: HTMLDivElement | null) => {
    grid.current = box;
    watching.current?.disconnect();
    watching.current = undefined;
    if (!box || typeof ResizeObserver !== "function") return;
    const measure = () => {
      const width = box.clientWidth;
      if (width > 0) setColumns(Math.max(2, Math.floor((width + GAP) / (CELL + GAP))));
    };
    measure();
    watching.current = new ResizeObserver(measure);
    watching.current.observe(box);
  }, []);

  const cellId = (index: number) => `${id}-cell-${index}`;
  const focusCell = useCallback(
    (index: number) => {
      setAt(index);
      const cell = document.getElementById(`${id}-cell-${index}`);
      cell?.focus();
      cell?.scrollIntoView?.({ block: "nearest" });
    },
    [id],
  );

  // What is selected is in view when the picker opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it opens
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(
      () => document.getElementById(cellId(at))?.scrollIntoView?.({ block: "nearest" }),
      0,
    );
    return () => clearTimeout(timer);
  }, [open]);

  const save = async (icon: string) => {
    if (saving) return;
    if (icon === current) {
      onClose();
      return;
    }
    setSaving(true);
    setProblem(undefined);
    try {
      const failed = await onSave(icon === NONE ? undefined : icon);
      if (failed) setProblem(failed);
      else onClose();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const select = (index: number) => {
    const cell = cells[index];
    if (cell === undefined) return;
    setChosen(cell);
    focusCell(index);
  };

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>, index: number) => {
    const last = cells.length - 1;
    const move = (to: number) => {
      event.preventDefault();
      select(Math.max(0, Math.min(last, to)));
    };
    switch (event.key) {
      case "ArrowRight":
        return move(index + 1);
      case "ArrowLeft":
        return move(index - 1);
      case "ArrowDown":
        return move(index + columns > last ? index : index + columns);
      case "ArrowUp":
        if (index - columns < 0) {
          // From the top row, up goes back to the search.
          event.preventDefault();
          search.current?.focus();
          return;
        }
        return move(index - columns);
      case "Home":
        return move(event.ctrlKey ? 0 : index - (index % columns));
      case "End":
        return move(event.ctrlKey ? last : Math.min(last, index - (index % columns) + columns - 1));
      case "Enter":
        event.preventDefault();
        void save(cells[index] ?? NONE);
        return;
      case " ":
        event.preventDefault();
        select(index);
        return;
      case "Backspace":
        event.preventDefault();
        setQuery((now) => now.slice(0, -1));
        search.current?.focus();
        return;
      default:
        // Typing goes to the search, wherever the focus is in the grid.
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          setQuery((now) => now + event.key);
          search.current?.focus();
        }
    }
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusCell(Math.min(at, cells.length - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      // With words typed, Enter saves the icon that matches best; with none, what is selected.
      void save(query.trim() !== "" && found[0] !== undefined ? found[0] : chosen);
    }
  };

  const nameOf = (cell: string) => (cell === NONE ? "No icon" : cell);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      width={640}
      description="Select the icon of the folder."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void save(chosen)}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-3" data-icon-picker="">
        {note ? (
          <p className="m-0 text-body-sm text-ink-muted" data-icon-note="">
            {note}
          </p>
        ) : null}
        {unknown ? (
          <Notice tone="attention">
            The icon now, <code className="font-mono text-code-sm">{current}</code>, is not one a
            site can draw, so the site does not draw it. Select one of these.
          </Notice>
        ) : null}
        <div className="relative">
          <Search
            aria-hidden="true"
            size={14}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-muted"
          />
          <input
            ref={search}
            type="search"
            aria-label="Search the icons"
            aria-controls={`${id}-grid`}
            placeholder="Search by name"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKey}
            className="h-control w-full rounded-control border border-line-control bg-surface pr-3 pl-8 text-ink placeholder:text-ink-muted/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-action"
          />
        </div>
        <div
          ref={gridRef}
          id={`${id}-grid`}
          role="listbox"
          aria-label="Icons"
          className="grid max-h-[min(22rem,50vh)] min-w-0 gap-2 overflow-y-auto p-0.5"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {cells.map((cell, index) => {
            const selected = cell === chosen;
            return (
              <div
                key={cell || "none"}
                id={cellId(index)}
                role="option"
                aria-selected={selected}
                tabIndex={index === at ? 0 : -1}
                data-icon={cell}
                onClick={() => select(index)}
                onDoubleClick={() => void save(cell)}
                onKeyDown={(event) => onGridKey(event, index)}
                onFocus={() => setAt(index)}
                className={`flex min-w-0 cursor-pointer flex-col items-center justify-center gap-2 rounded-inner border px-1 py-2 text-center focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-action ${
                  selected
                    ? "border-action bg-action-soft text-ink"
                    : "border-line text-ink-muted hover:bg-hover hover:text-ink"
                }`}
              >
                {cell === NONE ? (
                  <Ban aria-hidden="true" size={20} className="shrink-0" />
                ) : (
                  <SiteIcon name={cell} size={20} />
                )}
                {/* A long name wraps at its hyphens rather than being cut. */}
                <span className="w-full text-meta leading-tight [overflow-wrap:anywhere]">
                  {nameOf(cell)}
                </span>
              </div>
            );
          })}
        </div>
        {found.length === 0 ? (
          <p className="m-0 text-body-sm text-ink-muted" role="status">
            No icon matches “{query}”.
          </p>
        ) : null}
        <p className="m-0 flex min-w-0 items-center gap-2 text-body-sm text-ink" aria-live="polite">
          <span className="text-ink-muted">Selected:</span>
          {chosen === NONE ? null : <SiteIcon name={chosen} size={16} />}
          <span className="truncate font-medium">{nameOf(chosen)}</span>
        </p>
        {problem ? <Notice tone="danger">{problem}</Notice> : null}
      </div>
    </Dialog>
  );
}
