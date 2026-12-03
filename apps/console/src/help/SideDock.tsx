import { Appear, Tooltip } from "@volvel/ui";
import { BookOpen, Sparkles, X } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { AssistantPanel } from "../assistant/AssistantPanel.tsx";
import type { AssistantAccess } from "../assistant/access.ts";
import { ErrorBoundary } from "../kit/ErrorBoundary.tsx";
import { Docking, useInspectorDocked, useWide, WIDE } from "../kit/layout.tsx";
import { useUrlParam } from "../router.tsx";
import { HelpPanel } from "./HelpPanel.tsx";
import {
  closeHelp,
  focusOnSlotTabs,
  openHelp,
  type SlotTab,
  showTab,
  takeOpener,
  useHelp,
} from "./store.ts";

/** From here up there is room for a list, its inspector and the slot, all three side by side. */
const THREE_ACROSS = 1680;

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
  const slot = useHelp();
  const { open } = slot;
  const wide = useWide(WIDE.inspector);
  const widest = useWide(THREE_ACROSS);
  const tablet = useWide(WIDE.rail);
  const inspector = useInspectorDocked();
  const wasOpen = useRef(false);
  const shell = useRef<HTMLDivElement>(null);
  // The assistant is drawn for a person who has it, and for one who reached it by a link, who is
  // told they do not. With no tenant there is none, and the slot is the help.
  const tab: SlotTab = slot.tab === "assistant" && tenantId ? "assistant" : "help";
  const strip = assistant.may && tenantId !== undefined;

  // The tabs shown since the slot opened: each stays mounted until it closes.
  const [shown, setShown] = useState<ReadonlySet<SlotTab>>(() => new Set([tab]));
  if (open && !shown.has(tab)) setShown(new Set([...shown, tab]));
  if (!open && (shown.size !== 1 || !shown.has(tab))) setShown(new Set([tab]));

  // Closed: put focus back where it was when the slot opened, if it was in the slot. What had
  // focus is kept by the store when it opens, as the panel's own mount moves focus to its heading
  // before this effect could ask.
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
    const lost = !here || here === document.body || shell.current?.contains(here);
    if (was instanceof HTMLElement && was.isConnected && lost) {
      was.focus();
    }
  }, [open]);

  // Another tab while open: focus goes to what it begins with, the help's heading or the composer.
  const lastTab = useRef(tab);
  useEffect(() => {
    if (lastTab.current === tab) return;
    lastTab.current = tab;
    if (!open) return;
    // Moved by the tablist's own keys: focus stays on the tab, as the tablist pattern has it.
    if (focusOnSlotTabs()) return;
    const panel = shell.current?.querySelector<HTMLElement>(`[data-slot-tab="${tab}"]`);
    const first =
      panel?.querySelector<HTMLElement>("[data-slot-focus]") ??
      panel?.querySelector<HTMLElement>('h2[tabindex="-1"]');
    first?.focus({ preventScroll: true });
  }, [tab, open]);

  const placement = wide && (!inspector || widest) ? "docked" : tablet ? "over" : "full";
  const docked = placement === "docked";

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    // A popover inside the panel closes itself first.
    if (target.closest("[role=dialog]")) return;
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

  // The header: the tabs, and the panel's own buttons (#385). A pop-out and a dock button join the
  // close button here (#386, #387). Without the assistant there is one tab, and the help's own
  // title bar is the header.
  const header = strip ? (
    <div
      data-slot-header=""
      className="flex h-12 shrink-0 items-center gap-2 border-line border-b bg-surface pr-2 pl-3"
    >
      <SlotTabs tab={tab} shown={shown} unread={slot.unread} shell={shell} />
      <span className="flex-1" />
      <Tooltip label="Close" keys="Esc">
        <button
          type="button"
          aria-label={tab === "help" ? "Close help" : "Close the assistant"}
          onClick={closeHelp}
          className="flex size-7 shrink-0 items-center justify-center rounded-control text-ink-muted hover:bg-sunken hover:text-ink"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </Tooltip>
    </div>
  ) : null;

  // Each tab is a column that does not scroll: only its page of help, or its messages, does.
  const panels = (leaving: boolean) => (
    <>
      {shown.has("help") ? (
        <aside
          aria-label="Help"
          data-slot-tab="help"
          data-help-panel={placement}
          hidden={tab !== "help"}
          inert={leaving}
          className={tab === "help" ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"}
        >
          <TabPanel id="help" strip={strip}>
            <ErrorBoundary what="The help" compact>
              <HelpPanel
                tenantId={tenantId}
                workspaceId={workspaceId}
                shown={open && tab === "help"}
                ownHeader={!strip}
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
          data-assistant-panel={placement}
          hidden={tab !== "assistant"}
          inert={leaving}
          className={
            tab === "assistant" ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"
          }
        >
          <TabPanel id="assistant" strip={strip}>
            <ErrorBoundary what="The assistant" compact>
              <AssistantPanel
                tenantId={tenantId}
                workspaceId={workspaceId}
                workspaceSlug={workspaceSlug}
                operator={operator}
                access={assistant}
                full={placement === "full"}
                shown={open && tab === "assistant"}
                closeButton={!strip}
              />
            </ErrorBoundary>
          </TabPanel>
        </aside>
      ) : null}
    </>
  );

  if (docked) {
    // Beside the work: the room it takes is given and taken back over the same time and curve
    // as the inspector's (`Docking`), so the page reflows as the panel moves, not after it.
    return (
      <Docking open={open}>
        {(leaving) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: Escape from anywhere in the slot, its header too, closes it
          <div
            ref={shell}
            data-slot-shell="docked"
            onKeyDown={onKeyDown}
            className="flex h-full min-h-0 w-[380px] shrink-0 flex-col overflow-hidden border-line border-l"
          >
            {header}
            {panels(leaving)}
          </div>
        )}
      </Docking>
    );
  }
  // Over the work, it slides in from its edge as the other sheets do, over a scrim that is not a
  // trap: a click on it closes the slot, but the keyboard and the page behind stay as they were.
  return (
    <>
      {/* Always there, and open only beside a tablet's slot: a window made narrower than a tablet
          takes the scrim away with its motion, as closing does. */}
      <Appear
        open={open && tablet}
        data-help-scrim=""
        aria-hidden="true"
        onClick={() => closeHelp()}
        // overlay-allowed: the scrim is drawn by the kit's Appear, which carries the motion.
        className="fixed inset-0 layer-sheet bg-scrim transition-opacity motion-slow data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
      >
        {null}
      </Appear>
      <Appear
        open={open}
        ref={shell}
        data-slot-shell={placement}
        onKeyDown={onKeyDown}
        className={`flex min-h-0 flex-col overflow-hidden bg-surface transition-[translate] motion-slow data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full ${
          tablet
            ? "fixed inset-y-0 right-0 layer-sheet w-[380px] max-w-full border-line border-l shadow-overlay"
            : "fixed inset-0 layer-sheet"
        }`}
      >
        {header}
        {panels(false)}
      </Appear>
    </>
  );
}

/**
 * The slot's two tabs, after the tablist pattern: the arrow keys, Home and End move between them
 * and show the one reached, and only the one shown is in the Tab order. The assistant's carries a
 * dot while it did something the person has not seen (#385).
 */
function SlotTabs({
  tab,
  shown,
  unread,
  shell,
}: {
  tab: SlotTab;
  shown: ReadonlySet<SlotTab>;
  unread: boolean;
  shell: RefObject<HTMLElement | null>;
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
        shell.current?.querySelector<HTMLElement>(`[data-slot-tabbutton="${next}"]`)?.focus();
      }}
    >
      {TABS.map((one) => {
        const Icon = one.id === "help" ? BookOpen : Sparkles;
        const dot = one.id === "assistant" && unread && tab !== "assistant";
        return (
          <button
            key={one.id}
            type="button"
            role="tab"
            id={`slot-tab-${one.id}`}
            data-slot-tabbutton={one.id}
            aria-selected={tab === one.id}
            {...(shown.has(one.id) ? { "aria-controls": `slot-panel-${one.id}` } : {})}
            tabIndex={tab === one.id ? 0 : -1}
            onClick={() => choose(one.id)}
            className="flex h-7 items-center gap-1.5 rounded-inner px-3 text-meta font-medium text-ink-muted hover:text-ink aria-selected:bg-sunken aria-selected:text-ink forced-colors:aria-selected:underline"
          >
            <Icon aria-hidden="true" size={14} />
            {one.label}
            {dot ? (
              <span data-slot-unread="" className="size-1.5 rounded-full bg-action">
                <span className="sr-only"> (new activity)</span>
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** A tab's content, as the tablist's panel when there are tabs. */
function TabPanel({ id, strip, children }: { id: SlotTab; strip: boolean; children: ReactNode }) {
  return (
    <div
      id={`slot-panel-${id}`}
      {...(strip ? { role: "tabpanel", "aria-labelledby": `slot-tab-${id}` } : {})}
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
 */
export function useHelpInAddress() {
  const [asked, setAsked] = useUrlParam("help");
  useEffect(() => {
    if (asked === undefined) return;
    // docs:dynamic an address a reader or an older link gave: pageFor answers for what it does not know
    openHelp(asked === "" ? undefined : asked);
    setAsked(undefined);
  }, [asked, setAsked]);
}
