import { Popover as Base } from "@base-ui/react/popover";
import { X } from "lucide-react";
import {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { iconClassesOf } from "./Button.tsx";
import { keepTabInside } from "./SideSheet.tsx";

/**
 * Closes a popover when the focus goes to something that is not its own: a sheet, a dialog or a
 * panel that a button in it opened, which it would lie over. The library does this only until
 * something in the popover is pressed. What belongs to the popover keeps it open, also when it is
 * drawn elsewhere (a list, a dialog of its own): React tells the popover of a focus there.
 */
function useClosesWhenLeft(open: boolean, close: () => void) {
  const trigger = useRef<HTMLButtonElement>(null);
  const inside = useRef<Event>(undefined);
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    // Only once the focus was in it: one opened from elsewhere takes the focus a moment later.
    let entered = false;
    const moved = (event: FocusEvent) => {
      if (inside.current === event) {
        entered = true;
        return;
      }
      const to = event.target as Element | null;
      if (!entered || trigger.current?.contains(to)) return;
      // The library's own stops at the popover's ends, which send the focus on.
      if (to?.hasAttribute("data-base-ui-focus-guard")) return;
      latest.current();
    };
    document.addEventListener("focusin", moved);
    return () => document.removeEventListener("focusin", moved);
  }, [open]);
  return {
    trigger,
    onFocus: (event: { nativeEvent: Event }) => {
      inside.current = event.nativeEvent;
    },
  };
}

/**
 * A small panel of words or controls that opens from a control and closes on
 * Escape or a click outside (08 §3.17): what a page is for, behind its help
 * control. Focus moves into it while it is open and back to the control after.
 * It closes too when a button in it opens something elsewhere that takes the focus.
 */
export function Popover({
  trigger,
  title,
  children,
  side = "bottom",
  align = "start",
  open,
  onOpenChange,
  wide = false,
  titleHidden = false,
  anchor,
  framed = false,
}: {
  /** One element that takes focus: a button. */
  trigger: ReactElement;
  /** Names the panel for screen readers, and heads it. */
  title: string;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** Opened and closed from outside, such as by a key typed elsewhere. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** For a panel that holds a list to choose from, with no padding of its own. */
  wide?: boolean;
  /** The title names the panel for screen readers only, for one whose contents say what it is. */
  titleHidden?: boolean;
  /** What the panel is placed against, when that is more than its trigger: a split button's whole width. */
  anchor?: RefObject<Element | null>;
  /**
   * For a settings panel with its own header, body and footer (a model's When it runs, #681): it
   * draws no padding and does not scroll itself, so its body is its one scroll region and its
   * footer stays in view. Its children are not read as its description.
   */
  framed?: boolean;
}) {
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const change = (next: boolean) => {
    if (open === undefined) setOwn(next);
    onOpenChange?.(next);
  };
  const left = useClosesWhenLeft(shown, () => change(false));
  return (
    <Base.Root open={shown} onOpenChange={(next: boolean) => change(next)}>
      <Base.Trigger ref={left.trigger} render={trigger} />
      <Base.Portal>
        <Base.Positioner
          side={side}
          align={align}
          sideOffset={framed ? 12 : 6}
          collisionPadding={framed ? 8 : 5}
          {...(anchor ? { anchor } : {})}
          className="layer-popover"
        >
          <Base.Popup
            onFocus={left.onFocus}
            className={`max-h-(--available-height) rounded-panel border border-line-strong text-ink shadow-overlay transition-[opacity,translate] motion-base data-[ending-style]:opacity-0 data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0 ${
              framed
                ? "flex max-w-[calc(100vw-1rem)] flex-col overflow-hidden bg-raised p-0"
                : wide
                  ? "w-[23.875rem] max-w-[90vw] overflow-hidden overflow-y-auto bg-raised p-0"
                  : "max-w-sm overflow-y-auto bg-raised p-3"
            }`}
          >
            <Base.Title
              className={
                titleHidden || framed ? "sr-only" : "m-0 mb-1.5 text-body-sm font-semibold"
              }
            >
              {title}
            </Base.Title>
            {framed ? (
              <div className="flex min-h-0 flex-1 flex-col">{children}</div>
            ) : (
              <Base.Description render={<div />} className={wide ? "" : "text-ink-muted"}>
                {children}
              </Base.Description>
            )}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

/**
 * A panel that opens beside what it changes, for one decision (the How it updates popover of a
 * model's rail): a title with a close button, one scroll region, and a footer kept in view. It is
 * placed against `anchor`, holds the focus while open, and closes on Escape, a click outside or
 * its close button; the focus then goes to `returnFocus`. Its height is the room the window has,
 * so a short window scrolls its body, never the page.
 */
export function PanelPopover({
  open,
  onClose,
  anchor,
  title,
  children,
  footer,
  returnFocus,
  side = "left",
  align = "start",
  width = "27rem",
}: {
  open: boolean;
  onClose: () => void;
  /** What it opens beside: the card of the setting it changes. */
  anchor: RefObject<Element | null>;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  returnFocus?: RefObject<HTMLElement | null>;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** A CSS width; it never passes the window's. */
  width?: string;
}) {
  return (
    <Base.Root open={open} onOpenChange={(next: boolean) => !next && onClose()} modal="trap-focus">
      <Base.Portal>
        <Base.Positioner
          side={side}
          align={align}
          sideOffset={8}
          collisionPadding={8}
          anchor={anchor}
          className="layer-popover"
        >
          <Base.Popup
            data-panel-popover=""
            onKeyDown={keepTabInside}
            {...(returnFocus ? { finalFocus: returnFocus } : {})}
            style={{ width, maxWidth: "calc(100vw - 1rem)" }}
            className="flex max-h-(--available-height) flex-col overflow-hidden rounded-panel border border-line-strong bg-raised text-ink shadow-overlay transition-opacity motion-base data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
          >
            <div className="flex shrink-0 items-center justify-between gap-3 px-4 pt-3 pb-2">
              <Base.Title className="m-0 text-body font-semibold">{title}</Base.Title>
              <Base.Close aria-label="Close" className={iconClassesOf("quiet", "medium")}>
                <X aria-hidden="true" size={16} />
              </Base.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-3" data-panel-popover-body="">
              {children}
            </div>
            {footer ? (
              <div className="flex shrink-0 items-center justify-between gap-3 border-line border-t px-4 py-3">
                {footer}
              </div>
            ) : null}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
