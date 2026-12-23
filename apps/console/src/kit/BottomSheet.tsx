import { iconClassesOf } from "@volvel/ui";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useLater } from "./later.ts";

/** How much of its frame a bottom sheet takes. */
export type SheetSize = "closed" | "half" | "full";

/** How far a drag on the grip goes before the sheet changes size, in pixels. */
const SWIPE = 40;

/**
 * How much of the bottom of the window the on-screen keyboard covers, from the visual viewport,
 * so what is over the keyboard can be lifted above it. Nothing where there is no keyboard.
 */
export function useKeyboardInset(on: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const view = typeof window === "undefined" ? undefined : window.visualViewport;
    if (!on || !view) return;
    const read = () =>
      setInset(Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop)));
    read();
    view.addEventListener("resize", read);
    view.addEventListener("scroll", read);
    return () => {
      view.removeEventListener("resize", read);
      view.removeEventListener("scroll", read);
      setInset(0);
    };
  }, [on]);
  return inset;
}

/**
 * A panel over the bottom of a working area that leaves the area above it in use: the flow
 * editor's step settings on a phone or a tablet (#159), and what is chosen on a pipeline's graph
 * on a phone (#506). It is not a dialog, so the canvas above
 * stays live. Half the frame's height when opened, all of it on a drag up or when something in it
 * asks for room (`data-wants-room`), and closed by its close button, Escape or a drag down. It
 * stays over the on-screen keyboard, and a field focused in it is scrolled clear of the keyboard.
 *
 * The side sheet of the kit (`SideSheet`) is modal: it covers and traps the page. This one is for
 * the one place where the work beneath must stay in reach.
 */
export function BottomSheet({
  size,
  onSize,
  label,
  title,
  children,
  onClose,
  headingRef,
  what = "the settings",
}: {
  size: SheetSize;
  onSize: (size: SheetSize) => void;
  /** Names the region for a screen reader: "The chosen step". */
  label: string;
  /** Said in the sheet's top bar. */
  title: ReactNode;
  children: ReactNode;
  /** Called after it is closed by the person, to give the focus back. */
  onClose?: () => void;
  /** The heading, where the focus goes when the sheet is opened by a tap. */
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  /** What it holds, as its buttons name it: "the settings" (a flow's step), "the details" (#506). */
  what?: string;
}) {
  const { onFrame } = useLater();
  const open = size !== "closed";
  const inset = useKeyboardInset(open);
  const body = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; id: number } | undefined>(undefined);
  const [pulled, setPulled] = useState(0);
  /**
   * Scrolls the sheet's own body, and nothing else, so a field is in its visible part. The
   * browser's `scrollIntoView` would also scroll the frame the sheet is in, moving the canvas.
   */
  const keepInView = (target: HTMLElement) => {
    const box = body.current;
    if (!box) return;
    const at = target.getBoundingClientRect();
    const room = box.getBoundingClientRect();
    if (at.bottom > room.bottom) box.scrollTop += at.bottom - room.bottom + 8;
    else if (at.top < room.top) box.scrollTop -= room.top - at.top + 8;
  };
  const close = () => {
    onSize("closed");
    onClose?.();
  };
  // A field focused while the keyboard opens is kept in view above it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the keyboard opening is the reason; keepInView reads refs
  useEffect(() => {
    if (!open || inset === 0) return;
    const at = document.activeElement;
    if (at instanceof HTMLElement && body.current?.contains(at)) keepInView(at);
  }, [inset, open]);
  return (
    <section
      aria-label={label}
      data-sheet={size}
      inert={!open}
      aria-hidden={open ? undefined : true}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        close();
      }}
      onFocus={(event) => {
        // A field focused in the sheet is not left under the keyboard, nor under the sheet's edge.
        const target = event.target;
        if (target instanceof HTMLElement && target !== body.current)
          onFrame(() => keepInView(target));
      }}
      onClickCapture={(event) => {
        if ((event.target as Element).closest?.("[data-wants-room]")) onSize("full");
      }}
      className={`absolute inset-x-0 layer-sticky flex flex-col rounded-t-panel border-line border-t bg-surface shadow-modal motion-slow ${
        // Seen from its first moment, and hidden only once it has gone down: the browser gives no
        // focus to what is still hidden, and the focus goes to a field as the sheet opens.
        !open
          ? "invisible translate-y-full transition-[height,translate,visibility]"
          : "transition-[height,translate]"
      }`}
      style={{
        bottom: inset,
        height:
          size === "full"
            ? `calc(100% - ${inset}px)`
            : `min(calc(50% + ${Math.round(-pulled)}px), calc(100% - ${inset}px))`,
        ...(pulled !== 0 ? { transitionDuration: "0ms" } : {}),
      }}
    >
      <div className="flex shrink-0 items-center gap-2 border-line border-b py-1 pr-1 pl-4">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="m-0 min-w-0 flex-1 truncate rounded-inner text-body-sm font-medium focus-visible:outline-2 focus-visible:outline-focus"
        >
          {title}
        </h2>
        <button
          type="button"
          aria-label={size === "full" ? `Make ${what} shorter` : `Make ${what} taller`}
          className="flex min-h-11 w-20 shrink-0 cursor-grab touch-none items-center justify-center gap-2 rounded-control text-ink-muted hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus"
          onClick={() => onSize(size === "full" ? "half" : "full")}
          onPointerDown={(event) => {
            drag.current = { y: event.clientY, id: event.pointerId };
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (drag.current?.id !== event.pointerId) return;
            setPulled(event.clientY - drag.current.y);
          }}
          onPointerUp={(event) => {
            const from = drag.current;
            drag.current = undefined;
            setPulled(0);
            if (!from) return;
            const moved = event.clientY - from.y;
            if (Math.abs(moved) < SWIPE) return;
            // A drag is not also a press.
            event.preventDefault();
            const block = (click: MouseEvent) => {
              click.stopPropagation();
              click.preventDefault();
            };
            event.currentTarget.addEventListener("click", block, { capture: true, once: true });
            setTimeout(() => event.currentTarget?.removeEventListener("click", block, true), 0);
            if (moved < 0) onSize("full");
            else if (size === "full") onSize("half");
            else close();
          }}
          onPointerCancel={() => {
            drag.current = undefined;
            setPulled(0);
          }}
        >
          <span aria-hidden="true" className="h-1 w-10 rounded-full bg-line-strong" />
          {size === "full" ? (
            <ChevronDown aria-hidden="true" size={14} />
          ) : (
            <ChevronUp aria-hidden="true" size={14} />
          )}
        </button>
        <button
          type="button"
          aria-label={`Close ${what}`}
          onClick={close}
          className={iconClassesOf("quiet", "own", "size-11")}
        >
          <X aria-hidden="true" size={16} />
        </button>
      </div>
      <div
        ref={body}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by the keyboard to scroll it
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain focus-visible:-outline-offset-2!"
      >
        {children}
      </div>
    </section>
  );
}
