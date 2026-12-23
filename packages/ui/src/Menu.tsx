import { Menu as Base } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";
import { classesOf } from "./Button.tsx";
import { Kbd } from "./Tooltip.tsx";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  /** Drawn before the label. */
  icon?: ReactNode;
  /** Marks an action that removes or ends something. */
  danger?: boolean;
  /** Draws a line above this item, to set a group apart. */
  separated?: boolean;
  /** Marks the item that is the current one, in a menu that switches between things. */
  current?: boolean;
  /** The shortcut that does the same, written for people: `⌘D`. */
  keys?: string | undefined;
  /** Drawn after the label, such as a tag that says what kind the item is. */
  detail?: ReactNode;
  /**
   * A line under the label that says what choosing it will do, before it is chosen (F13):
   * "Rewrites Dec 6 to now, about 40 rows". It is read with the label.
   */
  description?: ReactNode;
  /** Shown but not chosen; its `description` says why. */
  disabled?: boolean;
  /**
   * Where the focus goes once the menu closes after this item is chosen, in place of the menu's
   * button: the row an item moved, say. Nothing, and it goes back to the button.
   */
  focusAfter?: () => HTMLElement | null | undefined;
}

export interface MenuProps {
  /** What the trigger button shows. */
  label: ReactNode;
  items: MenuItem[];
  /** Names the trigger for screen readers when its label is only an icon. */
  ariaLabel?: string;
  /** Replaces the trigger's own look, for a trigger that is part of a bar or a header. */
  triggerClassName?: string;
  /** Which edge of the trigger the menu lines up with. */
  align?: "start" | "end";
  /** Told when the menu opens and shuts: a menu whose items say what they will do asks then. */
  onOpenChange?: (open: boolean) => void;
  /** A wider menu, for items with a line under the label. */
  wide?: boolean;
  /** Shown but not opened, in the look of the trigger's own class. */
  disabled?: boolean;
}

export function Menu({
  label,
  items,
  ariaLabel,
  triggerClassName,
  align = "start",
  onOpenChange,
  wide = false,
  disabled = false,
}: MenuProps) {
  // Where the focus goes as the menu closes, when the item chosen says so. Only then is it given:
  // otherwise the menu's own way is kept, which leaves the focus where an item put it (a field).
  const [focusAfter, setFocusAfter] = useState<MenuItem["focusAfter"]>();
  return (
    <Base.Root
      onOpenChange={(open: boolean) => {
        if (open) setFocusAfter(undefined);
        onOpenChange?.(open);
      }}
    >
      <Base.Trigger
        {...(ariaLabel ? { "aria-label": ariaLabel } : {})}
        disabled={disabled}
        // Its own look is the ghost button's, with a chevron, so it reads as a button that opens a
        // menu (#736).
        className={triggerClassName ?? classesOf("quiet", "regular")}
      >
        {label}
        {triggerClassName === undefined ? (
          <ChevronDown aria-hidden="true" size={14} className="-me-1 shrink-0 text-ink-muted" />
        ) : null}
      </Base.Trigger>
      <Base.Portal>
        <Base.Positioner sideOffset={6} align={align} className="layer-popover">
          <Base.Popup
            {...(focusAfter ? { finalFocus: () => focusAfter() ?? true } : {})}
            className={`max-h-[70vh] ${
              wide ? "w-80 max-w-[calc(100vw-2rem)]" : "min-w-48"
            } overflow-y-auto rounded-panel border border-line-strong bg-raised p-1.5 shadow-overlay transition-[opacity,translate] motion-base data-[ending-style]:opacity-0 data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0`}
          >
            {items.map((item) => (
              <div key={item.label}>
                {item.separated ? <Base.Separator className="my-1.5 h-px bg-line" /> : null}
                <Base.Item
                  onClick={() => {
                    // A function is kept in state as what a function returns.
                    if (item.focusAfter) setFocusAfter(() => item.focusAfter);
                    item.onSelect();
                  }}
                  disabled={item.disabled === true}
                  className={`flex cursor-default gap-2 rounded-inner px-3 text-body-sm data-[disabled]:opacity-60 data-[highlighted]:bg-hover ${
                    item.description === undefined ? "items-center py-1.5" : "items-start py-2"
                  } ${item.danger ? "text-danger data-[highlighted]:bg-danger-soft" : ""} ${
                    item.current ? "font-medium" : ""
                  }`}
                >
                  {item.icon ? (
                    <span
                      className={`flex w-4 shrink-0 justify-center ${
                        item.description === undefined ? "" : "mt-0.5"
                      }`}
                    >
                      {item.icon}
                    </span>
                  ) : null}
                  {item.description === undefined ? (
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  ) : (
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="break-words">{item.label}</span>
                      <span
                        data-menu-description=""
                        className="break-words text-meta text-ink-muted"
                      >
                        {item.description}
                      </span>
                    </span>
                  )}
                  {item.detail}
                  {item.current ? <Check aria-hidden="true" size={14} /> : null}
                  {item.keys ? <Kbd>{item.keys}</Kbd> : null}
                </Base.Item>
              </div>
            ))}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
