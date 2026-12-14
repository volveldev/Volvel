import { LoaderCircle } from "lucide-react";
import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
  ReactElement,
  ReactNode,
  Ref,
} from "react";
import { Tooltip } from "./Tooltip.tsx";

/**
 * The boards' four looks: `primary` (main) is solid cyan with dark text,
 * `secondary` (normal) an outline in `line-button`, `quiet` a ghost: an outline
 * in the lighter `line-control`, so primary, secondary and quiet still read in
 * that order, and every button looks like a button at rest, not only when
 * pointed at (#736). Every edge is 3:1 or more against canvas, surface and
 * raised (WCAG 1.4.11). `danger` is an outline with red words. A disabled
 * button keeps its outline, dimmed. `dashed` is the dashed box that stands for an add place:
 * "+ Add a step".
 *
 * A button that shows only an icon is exempt from the outline at rest (owner, #788): drawn with
 * `IconButton`, or `iconClassesOf` for a trigger the kit draws itself. Its icon alone says it is a
 * button, and a strip of outlined squares (the ⋯ menus, ✕, the toolbars) is noise beside the
 * buttons with words. It shows its edge when it is pointed at, open or pressed.
 * The one exception (owner, 2026-12-13): the flow canvas's round + on an edge ("Add a step
 * between …") keeps its ring, as it sits on a line, not a surface, and the ring makes it a control.
 */
const styles = {
  primary:
    "bg-action text-action-ink font-semibold hover:brightness-110 forced-colors:border-2 forced-colors:border-[ButtonText]",
  secondary: "border border-line-button bg-transparent text-ink hover:bg-hover",
  quiet: "border border-line-control bg-transparent text-ink hover:bg-hover",
  danger: "border border-danger text-danger hover:bg-danger-soft",
  "danger-solid":
    "bg-danger text-action-ink font-semibold hover:brightness-110 forced-colors:border-2 forced-colors:border-[ButtonText]",
  /** Reserved for the one action that changes production. */
  promote:
    "bg-attention text-canvas font-semibold hover:brightness-110 forced-colors:border-2 forced-colors:border-[ButtonText]",
  dashed:
    "border border-dashed border-line-control bg-transparent text-ink-muted hover:bg-hover hover:text-ink",
};

/**
 * An icon-only button's looks (#788). `quiet` has no edge at rest: its icon is `ink-muted`, 4.5:1 or
 * more against canvas, surface and raised. Pointed at, it gets the `hover` fill and the ghost's
 * `line-control` edge (3:1 or more, WCAG 1.4.11), as it does when its menu or panel is open
 * (`aria-expanded`) or it is on (`aria-pressed`), with the `selected` fill. A keyboard's focus gets
 * the focus ring. `danger` and `primary` keep their own looks: a red edge, a fill.
 */
const ICON_STYLES = {
  quiet:
    "border border-transparent bg-transparent text-ink-muted hover:border-line-control hover:bg-hover hover:text-ink aria-expanded:border-line-control aria-expanded:bg-selected aria-expanded:text-ink aria-pressed:border-line-control aria-pressed:bg-selected aria-pressed:text-ink",
  danger: "border border-danger text-danger hover:bg-danger-soft",
  primary:
    "bg-action text-action-ink hover:brightness-110 forced-colors:border-2 forced-colors:border-[ButtonText]",
};

/**
 * Square. `tiny` (24 px, 32 on a touch screen) is for a control inside a row or a chip, `small`
 * (28 px, 32 on a touch screen) for a pane's toolbar, `medium` (32 px) beside a heading, `regular`
 * the page's own control height, 36 px. `own` sets none: the call gives its size in its classes.
 */
const ICON_SIZES = {
  own: "",
  tiny: "size-6 pointer-coarse:size-8",
  small: "size-7 pointer-coarse:size-8",
  medium: "size-8",
  regular: "h-control aspect-square",
  large: "size-10",
};

/** The boards' names for the same looks, so a call reads as the board does. */
const ALIASES = { main: "primary", normal: "secondary" } as const;

interface Shared {
  variant?: keyof typeof styles | keyof typeof ALIASES;
  /**
   * `regular` is the page's own control height, 36 px. `small` is 28 px (32 on a touch screen), for
   * toolbars inside a pane; `large` is 40 px, for sign-in.
   */
  size?: "regular" | "small" | "large";
  /**
   * The work it started is under way: a spinner beside the label, which stays,
   * and it cannot be pressed again. Screen readers hear it as busy.
   */
  loading?: boolean;
  /**
   * Said when the button is pointed at or focused: what an icon-only button
   * does, or why a disabled one cannot be pressed. Not a replacement for an
   * accessible name.
   */
  tooltip?: ReactNode;
  /** The shortcut that does the same, shown in the tooltip: `⌘Z`. */
  keys?: string | undefined;
  children: ReactNode;
}

/**
 * A button, or with `href` a link that looks like one. Use the link form when
 * pressing it goes somewhere, so it opens in a new tab and reads as a link to a
 * screen reader.
 */
export type ButtonProps = Shared &
  (
    | (Omit<ButtonHTMLAttributes<HTMLButtonElement>, "size"> & { href?: undefined })
    | (Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "size"> & { href: string })
  );

const SIZES = {
  small: "h-7 gap-1.5 px-2 pointer-coarse:h-8",
  regular: "h-control gap-2 px-3",
  large: "h-10 gap-2 px-4",
};

/** The classes of a button of this look: for a trigger the kit draws itself, such as a menu's. */
export const classesOf = (
  named: keyof typeof styles | keyof typeof ALIASES,
  size: "regular" | "small" | "large",
  extra = "",
) => {
  const variant =
    named in ALIASES ? ALIASES[named as keyof typeof ALIASES] : (named as keyof typeof styles);
  return `${BASE} ${SIZES[size]} ${styles[variant]} ${extra}`;
};

/**
 * Every button's own classes. In forced colors (Windows high contrast) every button, an icon-only
 * one too, has a `ButtonText` edge.
 */
const BASE =
  "inline-flex items-center justify-center rounded-control text-body-sm font-medium whitespace-nowrap no-underline transition-[background-color,border-color,filter] motion-fast forced-colors:border forced-colors:border-[ButtonText] forced-colors:disabled:border-[GrayText] active:brightness-95 disabled:opacity-50 disabled:pointer-events-none aria-disabled:opacity-50 aria-disabled:pointer-events-none";

export type IconLook = keyof typeof ICON_STYLES;
export type IconSize = keyof typeof ICON_SIZES;

/**
 * The classes of an icon-only button (#788): for one the kit cannot draw as `IconButton`, such as a
 * menu's trigger (`triggerClassName`) or a toggle that must stay a `<button>`.
 */
export const iconClassesOf = (look: IconLook = "quiet", size: IconSize = "small", extra = "") =>
  `${BASE} shrink-0 p-0 ${ICON_SIZES[size]} ${ICON_STYLES[look]} ${extra}`;

export function Button({ tooltip, keys, ...props }: ButtonProps) {
  return withTooltip(
    <Plain {...props} />,
    tooltip,
    keys,
    props.href === undefined && props.disabled,
  );
}

function withTooltip(
  drawn: ReactElement,
  tooltip: ReactNode,
  keys: string | undefined,
  disabled: boolean | undefined,
) {
  if (tooltip === undefined) return drawn;
  // A disabled button takes no pointer or focus: a wrapper that does says why.
  // A loading button is not disabled: it keeps the focus it has while it works.
  return (
    <Tooltip label={tooltip} keys={keys} tapToShow={disabled === true}>
      {disabled ? (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: focus is how a keyboard user hears why it is disabled
        <span tabIndex={0} className="inline-flex rounded-control">
          {drawn}
        </span>
      ) : (
        drawn
      )}
    </Tooltip>
  );
}

export type IconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "aria-label" | "children"
> & {
  /** Its name for a screen reader, and what its tooltip says: required, as the icon says nothing. */
  label: string;
  /** The icon, `aria-hidden`. */
  children: ReactElement;
  /** Its own look: `quiet` has no edge at rest. `danger` and `primary` keep theirs. */
  variant?: IconLook;
  size?: IconSize;
  /** Said when pointed at or focused, when it says more than `label` (a reason, a shortcut); `false` for none, as when another tooltip is drawn around it. */
  tooltip?: ReactNode | false;
  keys?: string | undefined;
  /** A toggle: on or off, heard as pressed and drawn with the `selected` fill and its edge. */
  pressed?: boolean;
  loading?: boolean;
  /** React 19 passes a ref as a prop: a popover's or a menu's trigger sets one. */
  ref?: Ref<HTMLButtonElement>;
};

/**
 * A button that shows only an icon (#788): square, with its name as `aria-label` and as its
 * tooltip. It has no outline at rest; buttons with words keep theirs (#736).
 */
export function IconButton({
  label,
  children,
  variant = "quiet",
  size = "small",
  tooltip,
  keys,
  pressed,
  loading = false,
  className,
  ...rest
}: IconButtonProps) {
  if (label.trim() === "") throw new Error("An icon-only button needs a label: its name.");
  return withTooltip(
    <Plain
      {...rest}
      {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
      aria-label={label}
      loading={loading}
      look={iconClassesOf(variant, size, className)}
    >
      {loading ? null : children}
    </Plain>,
    // Its name is its tooltip, but not while disabled: a disabled button with a tooltip takes a
    // place in the keyboard's order, which is for a reason (`tooltip`), not for its name.
    tooltip === false ? undefined : (tooltip ?? (rest.disabled ? undefined : label)),
    keys,
    rest.disabled,
  );
}

function Plain({
  variant = "secondary",
  size = "regular",
  loading = false,
  look,
  children,
  ...rest
}: Omit<ButtonProps, "tooltip" | "keys"> & {
  /** All its classes, in place of the variant's and the size's: an icon-only button's. */
  look?: string;
}) {
  const classes = (extra?: string) => look ?? classesOf(variant, size, extra);
  const label = loading ? (
    <>
      <LoaderCircle aria-hidden="true" size={14} className="shrink-0 animate-spin" />
      {children}
    </>
  ) : (
    children
  );
  if (rest.href !== undefined) {
    const { className, ...link } = rest as AnchorHTMLAttributes<HTMLAnchorElement>;
    return (
      <a
        {...link}
        {...(loading ? { "aria-busy": true, "aria-disabled": true } : {})}
        className={classes(className)}
      >
        {label}
      </a>
    );
  }
  const { className, ...button } = rest as ButtonHTMLAttributes<HTMLButtonElement>;
  // Inactive yet reachable: `aria-disabled` keeps its place for the keyboard, with the reason as
  // its description, and a press does nothing.
  const inactive =
    loading || button["aria-disabled"] === true || button["aria-disabled"] === "true";
  return (
    <button
      type="button"
      {...button}
      disabled={button.disabled}
      // Busy, not disabled: a disabled button gives up the keyboard's place, and the focus drops to the page.
      aria-disabled={inactive || undefined}
      aria-busy={loading || undefined}
      onClick={
        inactive
          ? (event) => {
              event.preventDefault();
            }
          : button.onClick
      }
      className={classes(className)}
    >
      {label}
    </button>
  );
}
