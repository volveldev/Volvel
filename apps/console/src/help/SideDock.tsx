import { Appear, iconClassesOf, Tooltip } from "@volvel/ui";
import { BookOpen, PictureInPicture2, Sparkles, X } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AssistantPanel } from "../assistant/AssistantPanel.tsx";
import type { AssistantAccess } from "../assistant/access.ts";
import { assistantShowing, pendingReplies, useReplies } from "../assistant/attention.ts";
import { useChat } from "../assistant/chat.ts";
import { ReplyDot } from "../assistant/ReplyDot.tsx";
import { ErrorBoundary } from "../kit/ErrorBoundary.tsx";
import { Docking, useInspectorDocked, useWide, WIDE } from "../kit/layout.tsx";
import { useUrlParam } from "../router.tsx";
import { FloatingSlot } from "./FloatingSlot.tsx";
import { HelpPanel } from "./HelpPanel.tsx";
import {
  clampDock,
  closeHelp,
  DOCK,
  dockLimits,
  enterSlotSession,
  focusOnSlotTabs,
  openHelp,
  type SlotMode,
  type SlotTab,
  setDockWidth,
  setSlotMode,
  showTab,
  takeOpener,
  useHelp,
  useSlotLayout,
} from "./store.ts";

/** From here up there is room for a list, its inspector and the slot, all three side by side. */
const THREE_ACROSS = 1680;

/** Where the slot is drawn: beside the work, over it as a sheet, over the whole screen, or as a window. */
type Where = "docked" | "over" | "full" | "floating";

/**
 * What the minimized window's pill says (#387): what the assistant is doing while it works or has
 * news, and otherwise which tab the window shows.
 */
function PillWords({
  tenantId,
  tab,
  strip,
  pending,
}: {
  tenantId: string | undefined;
  tab: SlotTab;
  strip: boolean;
  pending: "ready" | "waiting" | undefined;
}) {
  const { conversation } = useHelp();
  const { turn } = useChat(tenantId ?? "", strip ? conversation : undefined);
  if (!strip) return <>Help</>;
  if (turn && turn.phase !== "ending") {
    const step = turn.tools.filter((one) => one.phase !== "running").length + 1;
    return <>Assistant · working, step {step}</>;
  }
  if (turn?.stop?.reason === "waiting" || pending === "waiting") {
    return <>Assistant · waiting for you</>;
  }
  if (pending === "ready") return <>Assistant · reply ready</>;
  return <>{tab === "help" ? "Help" : "Assistant"}</>;
}

const TABS: { id: SlotTab; label: string }[] = [
  { id: "help", label: "Help" },
  { id: "assistant", label: "Assistant" },
];

/** No assistant: for a screen with no tenant, and before anyone has asked. */
const NONE: AssistantAccess = {
  may: false,
  state: undefined,
  loading: false,
  reload: async () => {},
};

/**
 * The right-hand slot (#268): the help, and for a person who has it the assistant, as two tabs of
 * one dock. On a wide screen it is docked beside the work and takes room from it, the room given
 * and taken back smoothly. Narrower, or while an inspector is already beside a list, it slides over
 * the right edge on a scrim. On a phone it takes the screen. Both tabs follow the same rules,
 * because they are this one component.
 *
 * It is never a dialog: nothing behind it is dimmed or put out of reach, and the keyboard is not
 * held in it. Escape closes it while focus is inside. Each tab, once shown, stays mounted while the
 * slot is open, so moving between them keeps the help's place and the chat's scroll and words.
 */
export function SideDock({
  tenantId,
  workspaceId,
  workspaceSlug,
  operator = false,
  assistant = NONE,
}: {
  /** Where the reader is, for what their own team has added to the help, and for the assistant. */
  tenantId?: string | undefined;
  workspaceId?: string | undefined;
  workspaceSlug?: string | undefined;
  operator?: boolean;
  /** Whether the person has the assistant here: its tab, and the strip, only then. */
  assistant?: AssistantAccess;
} = {}) {
  // The tenant's slot as this tab's session kept it (#386): before anything else asks the store,
  // so a reload opens it as it was and the address's own requests are read after.
  useLayoutEffect(() => enterSlotSession(tenantId), [tenantId]);
  const slot = useHelp();
  const { open } = slot;
  // A reply that ended or waits on the person, and that they do not see now (#725): the tab, and
  // the minimized window's pill, say so.
  const pending = pendingReplies(
    useReplies(),
    assistantShowing(slot.conversation) ? slot.conversation : undefined,
  )[0]?.state as "ready" | "waiting" | undefined;
  const { dockWidth } = useSlotLayout();
  const windowWidth = useWindowWidth();
  const width = clampDock(dockWidth, windowWidth);
  const wide = useWide(WIDE.inspector);
  const widest = useWide(THREE_ACROSS);
  const tablet = useWide(WIDE.rail);
  const inspector = useInspectorDocked();
  const wasOpen = useRef(false);
  const shell = useRef<HTMLDivElement>(null);
  const floater = useRef<HTMLDivElement>(null);
  // The assistant is drawn for a person who has it, and for one who reached it by a link, who is
  // told they do not. With no tenant there is none, and the slot is the help.
  const tab: SlotTab = slot.tab === "assistant" && tenantId ? "assistant" : "help";
  const strip = assistant.may && tenantId !== undefined;
  // Popped out (#387): from a tablet's width up there is room for a window over the page. On a
  // phone the slot takes the screen whatever its mode, and there is no Pop out.
  const floatable = tablet;
  const floating = floatable && slot.mode !== "docked";
  const minimized = floating && slot.mode === "minimized";
  const inSlot = (node: Node | null) =>
    !!node && (!!shell.current?.contains(node) || !!floater.current?.contains(node));

  // The tabs shown since the slot opened: each stays mounted until it closes.
  const [shown, setShown] = useState<ReadonlySet<SlotTab>>(() => new Set([tab]));
  if (open && !shown.has(tab)) setShown(new Set([...shown, tab]));
  if (!open && (shown.size !== 1 || !shown.has(tab))) setShown(new Set([tab]));

  // Closed: put focus back where it was when the slot opened, if it was in the slot. What had
  // focus is kept by the store when it opens, as the panel's own mount moves focus to its heading
  // before this effect could ask.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `inSlot` reads only refs
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const was = takeOpener();
    // Focus is on the body once the leaving panel is put out of reach, or still in it before then.
    const here = document.activeElement;
    const lost = !here || here === document.body || inSlot(here);
    if (was instanceof HTMLElement && was.isConnected && lost) {
      was.focus();
    }
  }, [open]);

  // The first thing in the shown tab: the help's heading, or the composer.
  const firstIn = (root: HTMLElement | null) => {
    const panel = root?.querySelector<HTMLElement>(`[data-slot-tab="${tab}"]`);
    return (
      panel?.querySelector<HTMLElement>("[data-slot-focus]") ??
      panel?.querySelector<HTMLElement>('h2[tabindex="-1"]')
    );
  };

  // Another tab while open: focus goes to what it begins with, the help's heading or the composer.
  const lastTab = useRef(tab);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `firstIn` reads only refs and the tab
  useEffect(() => {
    if (lastTab.current === tab) return;
    lastTab.current = tab;
    if (!open) return;
    // Moved by the tablist's own keys: focus stays on the tab, as the tablist pattern has it.
    if (focusOnSlotTabs()) return;
    firstIn(floating ? floater.current : shell.current)?.focus({ preventScroll: true });
  }, [tab, open]);

  // Popped out, docked, minimized or brought back (#387): focus follows the panel to where it is
  // drawn now, to the button that undoes what was pressed, while it was in the panel to begin with.
  const lastMode = useRef<SlotMode>(slot.mode);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `inSlot` and `firstIn` read only refs and the tab
  useEffect(() => {
    const was = lastMode.current;
    lastMode.current = slot.mode;
    if (was === slot.mode || !open || !floatable) return;
    const here = document.activeElement;
    const lost =
      !here ||
      here === document.body ||
      inSlot(here) ||
      !!here.closest("[data-slot-pill]") ||
      !(here as HTMLElement).offsetParent;
    if (slot.mode === "minimized") {
      if (lost) document.querySelector<HTMLElement>("[data-slot-pill]")?.focus();
    } else if (slot.mode === "docked") {
      // The docked panel is put on the page a render after it is asked for.
      if (lost) {
        requestAnimationFrame(() =>
          shell.current?.querySelector<HTMLElement>("[data-slot-popout]")?.focus(),
        );
      }
    } else if (was === "minimized") {
      // Brought back from its pill, or by a key or a link asking for it: what it was asked for.
      firstIn(floater.current)?.focus({ preventScroll: true });
    } else if (lost) {
      floater.current?.querySelector<HTMLElement>("[data-slot-dock]")?.focus();
    }
  }, [slot.mode, open]);

  const besideWork = wide && (!inspector || widest);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    // A popover inside the panel closes itself first.
    if (target.closest("[role=dialog]:not([data-slot-shell])")) return;
    // Text selected in the composer: Escape is the field's, to let go of the selection.
    if (
      (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) &&
      target.selectionStart !== target.selectionEnd
    ) {
      return;
    }
    event.stopPropagation();
    closeHelp();
  };

  const closeLabel = tab === "help" ? "Close help" : "Close the assistant";
  const button = iconClassesOf("quiet", "small");
  // Pop out (#387): where there is room for a window, in the docked or sheet panel's header.
  const popOut = floatable ? (
    <Tooltip label="Pop out">
      <button
        type="button"
        data-slot-popout=""
        aria-label="Pop out the panel"
        onClick={() => setSlotMode("floating")}
        className={button}
      >
        <PictureInPicture2 aria-hidden="true" size={16} />
      </button>
    </Tooltip>
  ) : null;

  // The header: the tabs, and the panel's own buttons (#385): Pop out and Close (#387). Without
  // the assistant there is one tab, and the help's own title bar is the header, with Pop out in
  // it. A copy on its way out carries no ids, as the one arriving has them.
  const header = (leaving: boolean) =>
    strip ? (
      <div
        data-slot-header=""
        className="flex h-12 shrink-0 items-center gap-2 border-line border-b bg-surface pr-2 pl-3"
      >
        <SlotTabs tab={tab} shown={shown} pending={pending} ids={!leaving} />
        <span className="flex-1" />
        {popOut}
        <Tooltip label="Close" keys="Esc">
          <button type="button" aria-label={closeLabel} onClick={closeHelp} className={button}>
            <X aria-hidden="true" size={16} />
          </button>
        </Tooltip>
      </div>
    ) : null;

  // Each tab is a column that does not scroll: only its page of help, or its messages, does.
  const panels = (leaving: boolean, where: Where) => {
    const live = open && !leaving;
    return (
      <>
        {shown.has("help") ? (
          <aside
            aria-label="Help"
            data-slot-tab="help"
            data-help-panel={where}
            hidden={tab !== "help"}
            inert={leaving}
            className={tab === "help" ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"}
          >
            <TabPanel id="help" strip={strip} ids={!leaving}>
              <ErrorBoundary what="The help" compact>
                <HelpPanel
                  tenantId={tenantId}
                  workspaceId={workspaceId}
                  shown={live && tab === "help"}
                  // In the window, its header is the window's, which says it is the help.
                  ownHeader={!strip && where !== "floating"}
                  controls={!strip && where !== "floating" ? popOut : null}
                  backToChat={strip}
                />
              </ErrorBoundary>
            </TabPanel>
          </aside>
        ) : null}
        {tenantId && shown.has("assistant") ? (
          <aside
            aria-label="Assistant"
            data-slot-tab="assistant"
            data-assistant-panel={where}
            hidden={tab !== "assistant"}
            inert={leaving}
            className={
              tab === "assistant" ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"
            }
          >
            <TabPanel id="assistant" strip={strip} ids={!leaving}>
              <ErrorBoundary what="The assistant" compact>
                <AssistantPanel
                  tenantId={tenantId}
                  workspaceId={workspaceId}
                  workspaceSlug={workspaceSlug}
                  operator={operator}
                  access={assistant}
                  full={where === "full"}
                  shown={live && tab === "assistant"}
                  closeButton={!strip}
                />
              </ErrorBoundary>
            </TabPanel>
          </aside>
        ) : null}
      </>
    );
  };

  // Popped out (#387): a window over the page, which is drawn at its full width. Docked or over
  // the page, the panel leaves as it does when it closes, while the window arrives.
  const floatingWindow = floatable ? (
    <FloatingSlot
      // The two layouts below draw it at different places among their children: its key keeps it the
      // same window, with its focus, as the browser window is made narrower or wider (#958).
      key="window"
      open={open && floating}
      minimized={minimized}
      label={strip ? "Help and Assistant" : "Help"}
      title={
        strip ? (
          <SlotTabs tab={tab} shown={shown} pending={pending} ids={floating} />
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 truncate text-meta font-medium text-ink">
            <BookOpen aria-hidden="true" size={14} />
            Help
          </span>
        )
      }
      closeLabel={closeLabel}
      onClose={closeHelp}
      onKeyDown={onKeyDown}
      windowRef={floater}
      pill={<PillWords tenantId={tenantId} tab={tab} strip={strip} pending={pending} />}
    >
      {panels(!floating, "floating")}
    </FloatingSlot>
  ) : null;

  if (besideWork) {
    // Beside the work: the room it takes is given and taken back as the inspector's is
    // (`Docking`), so the page reflows as the panel moves, not after it, over the panel's own
    // 200 ms (#386). Its left edge sets its width, which the session keeps.
    return (
      <>
        <Docking open={open && !floating} speed="dock" fade>
          {(leaving) => (
            // biome-ignore lint/a11y/noStaticElementInteractions: Escape from anywhere in the slot, its header too, closes it
            <div
              ref={shell}
              id={leaving ? undefined : "slot-shell"}
              data-slot-shell="docked"
              onKeyDown={onKeyDown}
              style={{ width }}
              className="relative flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-line border-l"
            >
              {leaving ? null : <DockEdge width={width} windowWidth={windowWidth} shell={shell} />}
              {header(leaving)}
              {panels(leaving, "docked")}
            </div>
          )}
        </Docking>
        {floatingWindow}
      </>
    );
  }
  // Over the work, it slides in from its edge as the other sheets do, over a scrim that is not a
  // trap: a click on it closes the slot, but the keyboard and the page behind stay as they were.
  const sheet = open && !floating;
  return (
    <>
      {/* Always there, and open only beside a tablet's slot: a window made narrower than a tablet
          takes the scrim away with its motion, as closing does. */}
      <Appear
        open={sheet && tablet}
        data-help-scrim=""
        aria-hidden="true"
        onClick={() => closeHelp()}
        // overlay-allowed: the scrim is drawn by the kit's Appear, which carries the motion.
        className="fixed inset-0 layer-sheet bg-scrim transition-opacity motion-slow data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
      >
        {null}
      </Appear>
      <Appear
        open={sheet}
        ref={shell}
        data-slot-shell={tablet ? "over" : "full"}
        onKeyDown={onKeyDown}
        className={`flex min-h-0 flex-col overflow-hidden bg-surface transition-[translate] motion-slow data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full ${
          tablet
            ? "fixed inset-y-0 right-0 layer-sheet w-[380px] max-w-full border-line border-l shadow-overlay"
            : "fixed inset-0 layer-sheet"
        }`}
      >
        {header(!sheet)}
        {panels(!sheet, tablet ? "over" : "full")}
      </Appear>
      {floatingWindow}
    </>
  );
}

/** The window's width, kept up to date as it is resized. */
function useWindowWidth(): number {
  return useSyncExternalStore(
    (listener) => {
      addEventListener("resize", listener);
      return () => removeEventListener("resize", listener);
    },
    () => innerWidth,
    () => 1440,
  );
}

/**
 * The docked panel's left edge (#386): dragged, it sets the panel's width, from 340 px to half the
 * window, with the width beside it while it moves; double-clicked, it goes back to 420 px. It is a
 * separator with a value, so the keyboard and a screen reader can read and change it too: the
 * arrow keys by 16 px, Home back to 420 px.
 *
 * While it is dragged, the panel's width is set on the page directly and given to the store once
 * let go: nothing else is drawn again, and nothing animates, while the edge moves.
 */
function DockEdge({
  width,
  windowWidth,
  shell,
}: {
  width: number;
  windowWidth: number;
  shell: RefObject<HTMLDivElement | null>;
}) {
  const { min, max } = dockLimits(windowWidth);
  const drag = useRef<{ x: number; from: number; to: number } | undefined>(undefined);
  // The width shown beside the edge: while it is dragged, and while the keyboard is on it.
  const [live, setLive] = useState<number | undefined>(undefined);
  const [keyed, setKeyed] = useState(false);
  const label = useRef<HTMLSpanElement>(null);
  const shown = live ?? (keyed ? width : undefined);

  // The label stands beside the edge, over the page, vertically in the middle of the panel.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again whenever the width it shows changes
  useLayoutEffect(() => {
    const box = shell.current?.getBoundingClientRect();
    if (!label.current || !box) return;
    label.current.style.right = `${innerWidth - box.left + 8}px`;
    label.current.style.top = `${box.top + box.height / 2}px`;
  }, [shown, windowWidth, shell]);

  const resizeTo = (next: number) => setDockWidth(clampDock(next, windowWidth));

  const end = (event: PointerEvent<HTMLDivElement>) => {
    const was = drag.current;
    if (!was) return;
    drag.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    document.documentElement.removeAttribute("data-resizing-slot");
    setLive(undefined);
    resizeTo(was.to);
  };

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a separator that moves is a widget, not an hr */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the panel"
        aria-controls="slot-shell"
        aria-valuenow={width}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuetext={`${width} pixels wide`}
        tabIndex={0}
        data-slot-edge=""
        data-dragging={live === undefined ? undefined : ""}
        onPointerDown={(event) => {
          if (event.button !== 0 || !shell.current) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          const from = shell.current.offsetWidth;
          drag.current = { x: event.clientX, from, to: from };
          document.documentElement.setAttribute("data-resizing-slot", "");
          setLive(from);
        }}
        onPointerMove={(event) => {
          const was = drag.current;
          if (!was || !shell.current) return;
          // The edge is on the panel's left: moving it left makes the panel wider.
          const to = clampDock(was.from + was.x - event.clientX, windowWidth);
          if (to === was.to) return;
          was.to = to;
          shell.current.style.width = `${to}px`;
          setLive(to);
        }}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onDoubleClick={() => resizeTo(DOCK.initial)}
        onFocus={(event) => setKeyed(event.currentTarget.matches(":focus-visible"))}
        onBlur={() => setKeyed(false)}
        onKeyDown={(event) => {
          const next =
            event.key === "ArrowLeft"
              ? width + DOCK.step
              : event.key === "ArrowRight"
                ? width - DOCK.step
                : event.key === "Home"
                  ? DOCK.initial
                  : undefined;
          if (next === undefined) return;
          event.preventDefault();
          setKeyed(true);
          resizeTo(next);
        }}
        className="group absolute inset-y-0 left-0 layer-sticky w-1.5 cursor-col-resize touch-none outline-none"
      >
        {/* The edge's line and its grip, in the action colour while it is pointed at, held or
            focused. */}
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-0.5 bg-action opacity-0 transition-opacity motion-fast group-hover:opacity-100 group-focus-visible:bg-focus group-focus-visible:opacity-100 group-data-[dragging]:bg-action group-data-[dragging]:opacity-100"
        />
        <span
          aria-hidden="true"
          className="absolute top-1/2 left-0 h-8 w-1 -translate-y-1/2 rounded-full bg-action opacity-0 transition-opacity motion-fast group-hover:opacity-100 group-focus-visible:bg-focus group-focus-visible:opacity-100 group-data-[dragging]:bg-action group-data-[dragging]:opacity-100"
        />
      </div>
      {shown === undefined ? null : (
        <span
          ref={label}
          aria-hidden="true"
          data-slot-width=""
          className="pointer-events-none fixed layer-popover -translate-y-1/2 rounded-control border border-line bg-raised px-2 py-1 font-mono text-meta text-ink shadow-overlay"
        >
          {shown} px
        </span>
      )}
    </>
  );
}

/**
 * The slot's two tabs, after the tablist pattern: the arrow keys, Home and End move between them
 * and show the one reached, and only the one shown is in the Tab order. The assistant's carries a
 * dot while a reply the person has not seen is ready, or waits on them (#385, #725).
 */
function SlotTabs({
  tab,
  shown,
  pending,
  ids,
}: {
  tab: SlotTab;
  shown: ReadonlySet<SlotTab>;
  pending: "ready" | "waiting" | undefined;
  /** Whether this copy carries the tabs' ids: not one on its way out as another arrives (#387). */
  ids: boolean;
}) {
  const choose = (next: SlotTab) => showTab(next);
  return (
    <div
      role="tablist"
      aria-label="Beside the work"
      className="flex shrink-0 items-center gap-0.5 rounded-control border border-line bg-canvas p-0.5"
      onKeyDown={(event) => {
        const at = TABS.findIndex((one) => one.id === tab);
        const to =
          event.key === "ArrowRight"
            ? (at + 1) % TABS.length
            : event.key === "ArrowLeft"
              ? (at - 1 + TABS.length) % TABS.length
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? TABS.length - 1
                  : undefined;
        if (to === undefined) return;
        event.preventDefault();
        const next = (TABS[to] as (typeof TABS)[number]).id;
        choose(next);
        event.currentTarget.querySelector<HTMLElement>(`[data-slot-tabbutton="${next}"]`)?.focus();
      }}
    >
      {TABS.map((one) => {
        const Icon = one.id === "help" ? BookOpen : Sparkles;
        const dot = one.id === "assistant" && tab !== "assistant" ? pending : undefined;
        return (
          <button
            key={one.id}
            type="button"
            role="tab"
            id={ids ? `slot-tab-${one.id}` : undefined}
            data-slot-tabbutton={one.id}
            aria-selected={tab === one.id}
            {...(ids && shown.has(one.id) ? { "aria-controls": `slot-panel-${one.id}` } : {})}
            tabIndex={tab === one.id ? 0 : -1}
            onClick={() => choose(one.id)}
            className="flex h-7 items-center gap-1.5 rounded-inner px-3 text-meta font-medium text-ink-muted hover:text-ink aria-selected:bg-sunken aria-selected:text-ink forced-colors:aria-selected:underline"
          >
            <Icon aria-hidden="true" size={14} />
            {one.label}
            {dot ? <ReplyDot state={dot} /> : null}
          </button>
        );
      })}
    </div>
  );
}

/** A tab's content, as the tablist's panel when there are tabs. */
function TabPanel({
  id,
  strip,
  ids,
  children,
}: {
  id: SlotTab;
  strip: boolean;
  ids: boolean;
  children: ReactNode;
}) {
  return (
    <div
      id={ids ? `slot-panel-${id}` : undefined}
      {...(strip ? { role: "tabpanel" } : {})}
      {...(strip && ids ? { "aria-labelledby": `slot-tab-${id}` } : {})}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {children}
    </div>
  );
}

/**
 * Opens the help from the address: `?help=data-tables` opens the panel at
 * that topic, or at a page by its path. The address is then put back as it
 * was, so that moving on does not carry the help along. The panel's own
 * "copy a link" writes such an address.
 *
 * `?panel=floating` (or `minimized`, or `docked`) shows the panel that way (#387), for a link to
 * the window, the documentation's pictures and the browser tests' measures. It too is taken out.
 */
export function useHelpInAddress() {
  const [mode, setMode] = useUrlParam("panel");
  useEffect(() => {
    if (mode === undefined) return;
    if (mode === "floating" || mode === "minimized" || mode === "docked") setSlotMode(mode);
    setMode(undefined);
  }, [mode, setMode]);
  const [asked, setAsked] = useUrlParam("help");
  useEffect(() => {
    if (asked === undefined) return;
    // docs:dynamic an address a reader or an older link gave: pageFor answers for what it does not know
    openHelp(asked === "" ? undefined : asked);
    setAsked(undefined);
  }, [asked, setAsked]);
}
