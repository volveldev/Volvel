import { Tooltip } from "@volvel/ui";
import { GripVertical, Minus, PanelRight, X } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { reducedMotion } from "../kit/motion.ts";
import {
  FLOAT,
  type FloatRect,
  firstFloatRect,
  fitFloat,
  floatCorner,
  resizeFloat,
  setFloatRect,
  setSlotMode,
  snapFloat,
  useSlotLayout,
} from "./store.ts";

/** How long the window takes to fade and scale in or out (#387), as the docked panel's 200 ms. */
const WINDOW_MS = 200;

/** The edges and corners the window is resized from. */
const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const;
type Edge = (typeof EDGES)[number];

const EDGE_PLACE: Record<Edge, string> = {
  n: "inset-x-3 -top-1 h-2 cursor-ns-resize",
  s: "inset-x-3 -bottom-1 h-2 cursor-ns-resize",
  e: "inset-y-3 -right-1 w-2 cursor-ew-resize",
  w: "inset-y-3 -left-1 w-2 cursor-ew-resize",
  ne: "-top-1 -right-1 size-3.5 cursor-nesw-resize",
  sw: "-bottom-1 -left-1 size-3.5 cursor-nesw-resize",
  nw: "-top-1 -left-1 size-3.5 cursor-nwse-resize",
  se: "-right-1 -bottom-1 size-3.5 cursor-nwse-resize",
};

/** The browser window's size, kept up to date as it is resized. */
export function useWindowSize(): { width: number; height: number } {
  const width = useSyncExternalStore(
    subscribeResize,
    () => innerWidth,
    () => 1440,
  );
  const height = useSyncExternalStore(
    subscribeResize,
    () => innerHeight,
    () => 900,
  );
  return { width, height };
}

function subscribeResize(listener: () => void) {
  addEventListener("resize", listener);
  return () => removeEventListener("resize", listener);
}

/**
 * The window arriving and leaving: it fades and scales from 0.98 (#387), and under reduced motion
 * only fades. While it leaves it stays on the page, out of reach.
 */
function useWindowPresence(open: boolean, node: RefObject<HTMLElement | null>) {
  const [present, setPresent] = useState(open);
  const [starting, setStarting] = useState(open);
  if (open && !present) {
    setPresent(true);
    setStarting(true);
  }
  useEffect(() => {
    if (!open || !starting) return undefined;
    if (reducedMotion()) {
      setStarting(false);
      const el = node.current;
      if (typeof el?.animate === "function") {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: WINDOW_MS, easing: "ease-out" });
      }
      return undefined;
    }
    // Two frames: one for the starting style to be drawn, one to leave it.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setStarting(false));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [open, starting, node]);
  useEffect(() => {
    if (open || !present) return undefined;
    const el = node.current;
    if (reducedMotion()) {
      if (typeof el?.animate !== "function") {
        setPresent(false);
        return undefined;
      }
      const fade = el.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: WINDOW_MS,
        easing: "ease-in",
        fill: "forwards",
      });
      fade.finished.catch(() => {});
      fade.onfinish = () => setPresent(false);
      return () => fade.cancel();
    }
    const gone = setTimeout(() => setPresent(false), WINDOW_MS + 40);
    return () => clearTimeout(gone);
  }, [open, present, node]);
  return { present: open || present, starting: open && starting, ending: !open && present };
}

/**
 * The Help and Assistant panel popped out (#387): a window over the page, which keeps its full
 * width. It is moved by its header and snaps to the browser window's edges and corners, resized
 * from any edge or corner, and kept on screen as the browser is resized. Minimized, it is a pill in
 * its corner that says what the assistant is doing, and is drawn again as it was when clicked.
 *
 * It is a dialog that is not modal: the page behind stays in reach, and focus is not held in it.
 * Its place and size are the session's, for this tenant (`setFloatRect`).
 */
export function FloatingSlot({
  open,
  minimized,
  label,
  title,
  closeLabel,
  onClose,
  onKeyDown,
  windowRef,
  pill,
  children,
}: {
  /** Open and floating, or minimized. */
  open: boolean;
  minimized: boolean;
  /** What the window is called: "Help and Assistant", or "Help". */
  label: string;
  /** What stands in the header after its grip: the tabs, or the help's name. */
  title: ReactNode;
  closeLabel: string;
  onClose: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  windowRef: RefObject<HTMLDivElement | null>;
  /** What the pill says while minimized: "Assistant · working, step 3". */
  pill: ReactNode;
  children: ReactNode;
}) {
  const screen = useWindowSize();
  const { floatRect } = useSlotLayout();
  const rect = fitFloat(
    floatRect ?? firstFloatRect(screen.width, screen.height),
    screen.width,
    screen.height,
  );
  const { present, starting, ending } = useWindowPresence(open, windowRef);
  const outline = useRef<HTMLDivElement>(null);
  const outlineWords = useRef<HTMLSpanElement>(null);
  const [moving, setMoving] = useState(false);
  /** A move or a resize under way: where it started, and where the window is now. */
  const gesture = useRef<
    { kind: "move" | Edge; x: number; y: number; from: FloatRect; to: FloatRect } | undefined
  >(undefined);

  const place = (to: FloatRect) => {
    const el = windowRef.current;
    if (!el) return;
    el.style.left = `${to.x}px`;
    el.style.top = `${to.y}px`;
    el.style.width = `${to.width}px`;
    el.style.height = `${to.height}px`;
  };

  const begin = (event: PointerEvent<HTMLElement>, kind: "move" | Edge) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { kind, x: event.clientX, y: event.clientY, from: rect, to: rect };
    document.documentElement.setAttribute("data-moving-slot", kind === "move" ? "move" : kind);
    setMoving(true);
  };

  const follow = (event: PointerEvent<HTMLElement>) => {
    const was = gesture.current;
    if (!was) return;
    const dx = event.clientX - was.x;
    const dy = event.clientY - was.y;
    if (was.kind === "move") {
      was.to = fitFloat(
        { ...was.from, x: was.from.x + dx, y: was.from.y + dy },
        innerWidth,
        innerHeight,
      );
      // Where it would settle if let go now, outlined, with words for it.
      const snapped = snapFloat(was.to, innerWidth, innerHeight);
      const box = outline.current;
      if (box) {
        box.hidden = snapped.where === undefined;
        box.style.left = `${snapped.rect.x}px`;
        box.style.top = `${snapped.rect.y}px`;
        box.style.width = `${snapped.rect.width}px`;
        box.style.height = `${snapped.rect.height}px`;
      }
      if (outlineWords.current) {
        outlineWords.current.textContent = snapped.where
          ? `Release to snap to ${snapped.where}`
          : "";
      }
    } else {
      was.to = resizeFloat(was.from, was.kind, dx, dy, innerWidth, innerHeight);
    }
    place(was.to);
  };

  const end = (event: PointerEvent<HTMLElement>) => {
    const was = gesture.current;
    if (!was) return;
    gesture.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.documentElement.removeAttribute("data-moving-slot");
    setMoving(false);
    const to = was.kind === "move" ? snapFloat(was.to, innerWidth, innerHeight).rect : was.to;
    place(to);
    setFloatRect(to);
  };

  // The grip's keys: the arrows move it by 16 px, and with Shift resize it from its bottom-right.
  const onGripKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = FLOAT.step;
    const by: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = by[event.key];
    if (!move) return;
    event.preventDefault();
    const [dx, dy] = move;
    setFloatRect(
      event.shiftKey
        ? resizeFloat(rect, "se", dx, dy, innerWidth, innerHeight)
        : fitFloat({ ...rect, x: rect.x + dx, y: rect.y + dy }, innerWidth, innerHeight),
    );
  };

  const corner = floatCorner(rect, screen.width, screen.height);

  const button =
    "border border-line-control flex size-7 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-sunken hover:text-ink";

  return (
    <>
      {present ? (
        <div
          ref={windowRef}
          id="slot-window"
          // overlay-allowed: a window that is not modal, placed and sized by the person (#387); the kit's Dialog is modal and centred.
          role="dialog"
          aria-modal="false"
          aria-label={label}
          data-slot-shell="floating"
          data-starting-style={starting ? "" : undefined}
          data-ending-style={ending ? "" : undefined}
          data-moving={moving ? "" : undefined}
          hidden={minimized && !ending}
          inert={ending}
          onKeyDown={onKeyDown}
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
          className="fixed layer-sheet flex flex-col rounded-overlay border border-line bg-surface shadow-overlay transition-[opacity,scale] motion-dock data-[ending-style]:scale-[0.98] data-[starting-style]:scale-[0.98] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 data-[moving]:transition-none"
        >
          <div
            data-slot-header=""
            onPointerDown={(event) => {
              const target = event.target as HTMLElement;
              // Its buttons and tabs are pressed, not dragged; the grip is dragged as well.
              if (target.closest("button:not([data-slot-grip]), [role=tab], a, input")) return;
              begin(event, "move");
            }}
            onPointerMove={follow}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={end}
            className="flex h-12 shrink-0 cursor-grab touch-none select-none items-center gap-1.5 rounded-t-overlay border-line border-b bg-surface pr-2 pl-1"
          >
            <Tooltip label="Drag to move. Arrow keys move it; Shift and the arrow keys resize it.">
              <button
                type="button"
                data-slot-grip=""
                aria-label="Move or resize the panel"
                aria-describedby="slot-grip-keys"
                onKeyDown={onGripKey}
                className="flex h-7 w-5 shrink-0 cursor-grab items-center justify-center rounded-control text-ink-subtle hover:bg-sunken hover:text-ink"
              >
                <GripVertical aria-hidden="true" size={14} />
              </button>
            </Tooltip>
            <span id="slot-grip-keys" className="sr-only">
              Arrow keys move the panel by 16 pixels. Shift and the arrow keys resize it.
            </span>
            {title}
            <span className="min-w-2 flex-1" />
            <Tooltip label="Dock">
              <button
                type="button"
                data-slot-dock=""
                aria-label="Dock the panel"
                onClick={() => setSlotMode("docked")}
                className={button}
              >
                <PanelRight aria-hidden="true" size={16} />
              </button>
            </Tooltip>
            <Tooltip label="Minimize">
              <button
                type="button"
                data-slot-minimize=""
                aria-label="Minimize the panel"
                onClick={() => setSlotMode("minimized")}
                className={button}
              >
                <Minus aria-hidden="true" size={16} />
              </button>
            </Tooltip>
            <Tooltip label="Close" keys="Esc">
              <button type="button" aria-label={closeLabel} onClick={onClose} className={button}>
                <X aria-hidden="true" size={16} />
              </button>
            </Tooltip>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-overlay">
            {children}
          </div>
          {ending
            ? null
            : EDGES.map((edge) => (
                <div
                  key={edge}
                  aria-hidden="true"
                  data-slot-resize={edge}
                  onPointerDown={(event) => begin(event, edge)}
                  onPointerMove={follow}
                  onPointerUp={end}
                  onPointerCancel={end}
                  onLostPointerCapture={end}
                  className={`absolute touch-none ${EDGE_PLACE[edge]}`}
                />
              ))}
        </div>
      ) : null}
      {moving ? (
        <div
          ref={outline}
          hidden
          aria-hidden="true"
          data-slot-snap=""
          className="pointer-events-none fixed layer-sheet rounded-overlay border-2 border-action border-dashed bg-action-soft/40"
        >
          <span
            ref={outlineWords}
            className="absolute top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-control border border-line bg-raised px-2 py-1 text-meta text-ink shadow-overlay"
          />
        </div>
      ) : null}
      {open && minimized ? (
        <Tooltip label="Restore the panel">
          <button
            type="button"
            data-slot-pill=""
            onClick={() => setSlotMode("floating")}
            style={{
              [corner.across]: FLOAT.margin,
              [corner.down]: corner.down === "top" ? FLOAT.top + FLOAT.margin : FLOAT.margin,
            }}
            className="fixed layer-sheet flex h-9 max-w-[calc(100vw-2rem)] items-center gap-2 rounded-full border border-line-control bg-raised px-3 text-meta text-ink shadow-overlay hover:bg-sunken animate-arrive"
          >
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-action" />
            <span className="truncate">{pill}</span>
            <span className="sr-only"> (restore the panel)</span>
          </button>
        </Tooltip>
      ) : null}
    </>
  );
}
