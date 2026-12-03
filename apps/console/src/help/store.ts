import { useEffect, useId, useSyncExternalStore } from "react";

/**
 * The right-hand slot (#268): whether it is open, which of its two tabs shows (the help, or the
 * assistant for a person who has it), and what each shows.
 *
 * Every screen has a help topic from where it is in the navigation. A page, a pane or a dialog can
 * say a topic of its own with `useHelpTopic`, and the one said last, which is the innermost, wins:
 * a dialog over its page, a page over its section. The help shows that topic until the reader
 * follows a link inside it, and goes back to it when they move to another screen.
 */

/**
 * What the panel shows in place of the screen's own topic: a topic's id or a
 * page's path, with `#heading` after it to open at a heading.
 */
export type HelpTarget = string;

/** The slot's two tabs. */
export type SlotTab = "help" | "assistant";

/**
 * How the slot is shown while it is open, and how it opens again (#386): docked beside the work,
 * floating over it as a window (#387), or floating and shrunk to a pill. Narrower than a tablet
 * there is no room for a window, and every mode is drawn over the whole screen.
 */
export type SlotMode = "docked" | "floating" | "minimized";

/** Where the floating window is, in the window's pixels (#387). */
export interface FloatRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The slot's size in each mode: what the person last made it, kept for the session. */
export interface SlotLayout {
  /** The docked panel's width, as the person left it. Drawn within `dockLimits` of the window. */
  dockWidth: number;
  /** The floating window's place and size, once it has one. */
  floatRect: FloatRect | undefined;
}

/** The docked panel's widths (#386): 340 px at least, half the window at most, 420 px to start. */
export const DOCK = { min: 340, initial: 420, step: 16, share: 0.5 } as const;

/** The widest and narrowest the docked panel may be in a window this wide. */
export function dockLimits(windowWidth: number): { min: number; max: number } {
  return { min: DOCK.min, max: Math.max(DOCK.min, Math.floor(windowWidth * DOCK.share)) };
}

/** A width the docked panel may have in a window this wide: the one asked for, within the limits. */
export function clampDock(width: number, windowWidth: number): number {
  const { min, max } = dockLimits(windowWidth);
  return Math.round(Math.min(max, Math.max(min, width)));
}

/**
 * The floating window (#387): 320 × 360 at least, 420 × 640 to start, kept 16 px inside the
 * browser's window and under the console's top bar, and snapped to an edge or a corner it is let
 * go within 16 px of. The keyboard moves and resizes it by 16 px.
 */
export const FLOAT = {
  minWidth: 320,
  minHeight: 360,
  width: 420,
  height: 640,
  margin: 16,
  snap: 16,
  step: 16,
  /** The console's top bar, which the window stays under. */
  top: 48,
} as const;

/** The room the floating window has in a browser window this big: inside its margins. */
function floatBounds(windowWidth: number, windowHeight: number) {
  const left = FLOAT.margin;
  const top = FLOAT.top + FLOAT.margin;
  const right = windowWidth - FLOAT.margin;
  const bottom = windowHeight - FLOAT.margin;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/** Where the floating window first opens: its starting size, in the bottom-right corner. */
export function firstFloatRect(windowWidth: number, windowHeight: number): FloatRect {
  const room = floatBounds(windowWidth, windowHeight);
  const width = Math.min(FLOAT.width, room.width);
  const height = Math.min(FLOAT.height, room.height);
  return { x: room.right - width, y: room.bottom - height, width, height };
}

/**
 * The floating window as it can be drawn in a browser window this big: no smaller than its least,
 * no larger than the room, and moved so it is wholly on screen (#387). A browser made smaller moves
 * or shrinks it; made larger again, it is as the person left it.
 */
export function fitFloat(rect: FloatRect, windowWidth: number, windowHeight: number): FloatRect {
  const room = floatBounds(windowWidth, windowHeight);
  const width = Math.round(
    Math.max(Math.min(FLOAT.minWidth, room.width), Math.min(rect.width, room.width)),
  );
  const height = Math.round(
    Math.max(Math.min(FLOAT.minHeight, room.height), Math.min(rect.height, room.height)),
  );
  const x = Math.round(Math.min(Math.max(rect.x, room.left), room.right - width));
  const y = Math.round(Math.min(Math.max(rect.y, room.top), room.bottom - height));
  return { x, y, width, height };
}

/** Where a window let go of settles: an edge or a corner, when within 16 px of it. */
export interface Snapped {
  rect: FloatRect;
  /** Words for where it snapped ("the top-right corner", "the left edge"), when it did. */
  where: string | undefined;
}

/**
 * Snaps a moved window to the edges it is within 16 px of (#387): at an edge it goes to the 16 px
 * margin, and at two it is in a corner. It is fitted to the window first.
 */
export function snapFloat(rect: FloatRect, windowWidth: number, windowHeight: number): Snapped {
  const room = floatBounds(windowWidth, windowHeight);
  const fitted = fitFloat(rect, windowWidth, windowHeight);
  let { x, y } = fitted;
  let across: "left" | "right" | undefined;
  let down: "top" | "bottom" | undefined;
  if (x - room.left <= FLOAT.snap) {
    x = room.left;
    across = "left";
  } else if (room.right - (x + fitted.width) <= FLOAT.snap) {
    x = room.right - fitted.width;
    across = "right";
  }
  if (y - room.top <= FLOAT.snap) {
    y = room.top;
    down = "top";
  } else if (room.bottom - (y + fitted.height) <= FLOAT.snap) {
    y = room.bottom - fitted.height;
    down = "bottom";
  }
  const where =
    across && down
      ? `the ${down}-${across} corner`
      : across
        ? `the ${across} edge`
        : down
          ? `the ${down} edge`
          : undefined;
  return { rect: { ...fitted, x, y }, where };
}

/**
 * The floating window resized from one of its edges or corners (`n`, `se`, …) by this much: the
 * opposite edges stay where they are, and it keeps to its least size and to the room (#387).
 */
export function resizeFloat(
  from: FloatRect,
  edge: string,
  dx: number,
  dy: number,
  windowWidth: number,
  windowHeight: number,
): FloatRect {
  const room = floatBounds(windowWidth, windowHeight);
  const minWidth = Math.min(FLOAT.minWidth, room.width);
  const minHeight = Math.min(FLOAT.minHeight, room.height);
  let left = from.x;
  let top = from.y;
  let right = from.x + from.width;
  let bottom = from.y + from.height;
  if (edge.includes("w")) left = Math.min(Math.max(left + dx, room.left), right - minWidth);
  if (edge.includes("e")) right = Math.max(Math.min(right + dx, room.right), left + minWidth);
  if (edge.includes("n")) top = Math.min(Math.max(top + dy, room.top), bottom - minHeight);
  if (edge.includes("s")) bottom = Math.max(Math.min(bottom + dy, room.bottom), top + minHeight);
  return fitFloat(
    { x: left, y: top, width: right - left, height: bottom - top },
    windowWidth,
    windowHeight,
  );
}

/** The corner of the browser's window nearest the floating window: where its pill sits. */
export function floatCorner(
  rect: FloatRect,
  windowWidth: number,
  windowHeight: number,
): { across: "left" | "right"; down: "top" | "bottom" } {
  return {
    across: rect.x + rect.width / 2 < windowWidth / 2 ? "left" : "right",
    down: rect.y + rect.height / 2 < windowHeight / 2 ? "top" : "bottom",
  };
}

export interface HelpState {
  open: boolean;
  /** How it shows while open, and how the top bar's buttons and keys open it again (#386). */
  mode: SlotMode;
  /** Which tab shows. The assistant's only for a person who has it. */
  tab: SlotTab;
  /** The screen's own topic, when it has one. */
  topic: string | undefined;
  /** What the reader went to from there. */
  target: HelpTarget | undefined;
  /** The assistant's conversation. None: a new chat, made when its first message is sent. */
  conversation: string | undefined;
  /** The help shows a page a chat led to: it offers the way back to that chat (#385). */
  fromChat: boolean;
  /** The assistant did something while its tab was not shown: the tab carries a dot (#385). */
  unread: boolean;
}

const CLOSED: HelpState = {
  open: false,
  mode: "docked",
  tab: "help",
  topic: undefined,
  target: undefined,
  conversation: undefined,
  fromChat: false,
  unread: false,
};

let section: string | undefined;
const declared: { owner: string; topic: string }[] = [];
let state: HelpState = CLOSED;
const listeners = new Set<() => void>();

const FIRST_LAYOUT: SlotLayout = { dockWidth: DOCK.initial, floatRect: undefined };
let layout: SlotLayout = FIRST_LAYOUT;
const layoutListeners = new Set<() => void>();

function set(next: Partial<HelpState>) {
  const merged = { ...state, ...next };
  if ((Object.keys(merged) as (keyof HelpState)[]).every((key) => merged[key] === state[key]))
    return;
  state = merged;
  for (const listener of listeners) listener();
  keep();
}

function setLayout(next: Partial<SlotLayout>) {
  const merged = { ...layout, ...next };
  if (merged.dockWidth === layout.dockWidth && merged.floatRect === layout.floatRect) return;
  layout = merged;
  for (const listener of layoutListeners) listener();
  keep();
}

/**
 * The topic the help's page was followed from, when that page was put back from the session (#386):
 * until the screen has said that topic again, the topics it passes through on the way (its
 * section's, then its page's) do not leave the page behind.
 */
let settling: string | undefined;
let settled: ReturnType<typeof setTimeout> | undefined;

/** How long a screen put back by a reload has to say its own topic again. */
const SETTLING_MS = 2000;

function endSettling() {
  settling = undefined;
  if (settled !== undefined) clearTimeout(settled);
  settled = undefined;
}

function retopic() {
  const topic = declared.at(-1)?.topic ?? section;
  if (topic === state.topic) return;
  if (settling !== undefined) {
    if (topic === settling) endSettling();
    set({ topic });
    return;
  }
  // Another screen: what was followed from the last one is left behind.
  set({ topic, target: undefined, fromChat: false });
}

/** Says the topic of where the reader is in the navigation. The shell's, and nobody else's. */
export function setSectionTopic(topic: string | undefined) {
  section = topic;
  retopic();
}

/** Says this page's, pane's or dialog's own topic, for as long as it is shown. */
export function useHelpTopic(topic: string | undefined) {
  const owner = useId();
  useEffect(() => {
    if (topic === undefined) return;
    declared.push({ owner, topic });
    retopic();
    return () => {
      const at = declared.findIndex((one) => one.owner === owner);
      if (at >= 0) declared.splice(at, 1);
      retopic();
    };
  }, [owner, topic]);
}

/** Says a topic from inside JSX, for a dialog whose body is drawn only while it is open. */
export function HelpTopic({ topic }: { topic: string }) {
  // docs:dynamic the caller's own topic, which check.mjs reads at the JSX's call site
  useHelpTopic(topic);
  return null;
}

/**
 * Where focus was when the slot opened, before the slot took it. Kept once for each opening, not
 * for each tab: moving between the tabs keeps the first.
 */
let opener: Element | null = null;

function opening() {
  restored = false;
  endSettling();
  if (!state.open && typeof document !== "undefined") opener = document.activeElement;
  // A window shrunk to its pill is brought back, so what was asked for is seen (#387).
  if (state.mode === "minimized") set({ mode: "floating" });
}

/** Opens the slot on the help: at the screen's own help, or at something else. */
export function openHelp(target?: HelpTarget) {
  opening();
  set(
    target
      ? { open: true, tab: "help", target, fromChat: false }
      : { open: true, tab: "help", fromChat: false },
  );
}

/**
 * Opens a page of the help that a chat led to, by a link the person clicked or one the assistant
 * opened. The help then offers "Back to chat", to the same chat at the same place (#385).
 */
export function openHelpFromChat(target: HelpTarget) {
  opening();
  set({ open: true, tab: "help", target, fromChat: true });
}

/**
 * Another page, chosen inside the help. A page reached from a chat keeps its way back: the reader
 * is still on the errand the chat sent them on.
 */
export function followHelp(target: HelpTarget) {
  endSettling();
  set({ open: true, tab: "help", target });
}

/**
 * Opens the slot on the assistant. A conversation's id opens that one, `null` a new chat, and
 * nothing the one it had.
 */
export function openAssistant(conversation?: string | null) {
  opening();
  set({
    open: true,
    tab: "assistant",
    fromChat: false,
    unread: false,
    ...(conversation === undefined ? {} : { conversation: conversation ?? undefined }),
  });
}

/**
 * The assistant wrote, read or proposed something. While its tab is not what the person sees, the
 * tab says so with a dot until it is shown (#385).
 */
export function noteAssistantActivity() {
  if (state.open && state.tab === "assistant" && state.mode !== "minimized") return;
  set({ unread: true });
}

/** The assistant's conversation is now this one: a new chat, once its first message made it. */
export function setConversation(conversation: string | undefined) {
  set({ conversation });
}

/** What had focus when the slot opened, once: for giving it back when the slot closes. */
export function takeOpener(): Element | null {
  const was = opener;
  opener = null;
  return was;
}

/** Closes the slot. Each tab keeps its place, for when it is opened again on the same screen. */
export function closeHelp() {
  set({ open: false });
}

/** The help's key: it closes the slot when the help shows, and shows the help otherwise. */
export function toggleHelp() {
  if (state.open && state.tab === "help" && state.mode !== "minimized") closeHelp();
  else openHelp();
}

/**
 * F1 (and ⌘/): from inside the assistant, the help about the assistant (#270); anywhere else,
 * the help's key.
 */
export function helpKey(event: Pick<Event, "target">) {
  const target =
    typeof Element !== "undefined" && event.target instanceof Element ? event.target : null;
  if (target?.closest("#slot-panel-assistant")) openHelp("volvel-assistant");
  else toggleHelp();
}

/** The assistant's key: it closes the slot when the assistant shows, and shows it otherwise. */
export function toggleAssistant() {
  if (state.open && state.tab === "assistant" && state.mode !== "minimized") closeHelp();
  else openAssistant();
}

/**
 * Shows a tab of the open slot. The assistant's, once shown, has nothing unread, and the help is
 * no longer on an errand from the chat.
 */
export function showTab(tab: SlotTab) {
  restored = false;
  set(tab === "assistant" ? { tab, unread: false, fromChat: false } : { tab });
}

/** Goes back to the screen's own help. */
export function showPageHelp() {
  endSettling();
  set({ target: undefined, fromChat: false });
}

/** The topic the screen has now, for a test or a caller outside a component. */
export const getHelpTopic = () => state.topic;

/** The slot as it is now, for a test or a caller outside a component. */
export const getSlot = (): Readonly<HelpState> => state;

/** The slot's state: whether it is open, its tab, and what each tab shows. */
export function useHelp(): HelpState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

/**
 * Where each tab, and each chat, was scrolled to, for the page's session (#385): a tab shown again,
 * a chat opened again, or the slot opened again, is where the person left it. `bottom` says they
 * were at the end, which a chat that has grown since keeps following.
 */
export interface ScrollPlace {
  top: number;
  bottom: boolean;
}

const places = new Map<string, ScrollPlace>();

/** Keeps where a scrolling region of the slot is, under its key ("page …" for the help, "chat …" for a chat). */
export function keepPlace(key: string, place: ScrollPlace) {
  places.set(key, place);
}

/** Where a scrolling region of the slot was left, if it was. */
export function placeOf(key: string): ScrollPlace | undefined {
  return places.get(key);
}

/** For tests: as if nothing had been opened or said. */
export function resetHelp() {
  section = undefined;
  declared.length = 0;
  opener = null;
  places.clear();
  sessionKey = undefined;
  restored = false;
  endSettling();
  forgetKeptSlots();
  state = CLOSED;
  layout = FIRST_LAYOUT;
  for (const listener of listeners) listener();
  for (const listener of layoutListeners) listener();
}

/**
 * Whether focus is on the slot's tabs: a tab shown by the tablist's keys keeps it there, as the
 * tablist pattern has it, and the tab's own content does not take it (#385).
 */
export function focusOnSlotTabs(): boolean {
  if (typeof document === "undefined") return false;
  return !!document.activeElement?.closest('[role="tablist"]')?.closest("[data-slot-shell]");
}

/** The slot's size in each mode, kept up to date. */
export function useSlotLayout(): SlotLayout {
  return useSyncExternalStore(
    (listener) => {
      layoutListeners.add(listener);
      return () => layoutListeners.delete(listener);
    },
    () => layout,
    () => layout,
  );
}

/** The slot's size in each mode as it is now, for a test or a caller outside a component. */
export const getSlotLayout = (): Readonly<SlotLayout> => layout;

/** The docked panel's width, as the person left it by its edge (#386). */
export function setDockWidth(width: number) {
  setLayout({ dockWidth: Math.round(width) });
}

/** The floating window's place and size, as the person left them (#387). */
export function setFloatRect(rect: FloatRect | undefined) {
  setLayout({ floatRect: rect });
}

/**
 * Shows the slot in another mode, which is also the one it opens in next: Pop out and Dock, and
 * the pill's minimize and restore (#387).
 */
export function setSlotMode(mode: SlotMode) {
  // Brought back from its pill on the assistant: what it did is seen now.
  const seen = mode !== "minimized" && state.open && state.tab === "assistant";
  set(seen ? { mode, unread: false } : { mode });
}

/**
 * What the tab's session keeps of the slot for each tenant (#386): the mode, the sizes, the tab,
 * the page of the help and the chat. Only for this tab on this device; none of it reaches the
 * server. Where each tab and chat was scrolled to is kept in memory, above, for the page's life.
 */
export interface KeptSlot {
  /** "closed", or the mode it was open in. */
  mode: "closed" | SlotMode;
  /** The mode it opens in next, which a closed slot needs as well. */
  opens: SlotMode;
  dockWidth: number;
  floatRect?: FloatRect | undefined;
  tab: SlotTab;
  /** The help's page, and the screen's topic it was followed from. */
  page?: { target: HelpTarget; topic?: string | undefined; fromChat: boolean } | undefined;
  /** The open chat. */
  chat?: string | undefined;
}

/** What the tab's session keeps of the slot is kept under names that begin with this. */
const KEPT_SLOT_PREFIX = "vx.slot:";

/** Forgets what the tab's session kept of the slot, for every tenant: at sign-out, and for tests. */
export function forgetKeptSlots() {
  try {
    for (const name of Object.keys(sessionStorage)) {
      if (name.startsWith(KEPT_SLOT_PREFIX)) sessionStorage.removeItem(name);
    }
  } catch {
    // Storage that cannot be reached holds nothing to forget.
  }
}

/** Where a tenant's slot is kept in the tab's session. With no tenant, the instance screens'. */
export const keptSlotKey = (tenantId: string | undefined) =>
  `${KEPT_SLOT_PREFIX}${tenantId ?? "instance"}`;

/** The session's key the slot is kept under now: none until the slot has said its tenant. */
let sessionKey: string | undefined;

/**
 * The slot was opened by the session, after a reload, and not by the person: its panels leave
 * focus where the page put it.
 */
let restored = false;

/** Whether the open slot was put back by the session, rather than opened by the person. */
export const openedByRestore = () => restored;

function keep() {
  if (sessionKey === undefined) return;
  const kept: KeptSlot = {
    mode: state.open ? state.mode : "closed",
    opens: state.mode,
    dockWidth: layout.dockWidth,
    floatRect: layout.floatRect,
    tab: state.tab,
    page:
      state.target === undefined
        ? undefined
        : { target: state.target, topic: settling ?? state.topic, fromChat: state.fromChat },
    chat: state.conversation,
  };
  try {
    sessionStorage.setItem(sessionKey, JSON.stringify(kept));
  } catch {
    // Without the tab's storage the slot still works; it is only not put back after a reload.
  }
}

const MODES: readonly string[] = ["docked", "floating", "minimized"];
const isMode = (value: unknown): value is SlotMode => MODES.includes(value as string);

/** What the session kept under a key, taking only what has the shape it should. */
function readKept(key: string): KeptSlot | undefined {
  let kept: Partial<KeptSlot> | null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return undefined;
    kept = JSON.parse(raw) as Partial<KeptSlot> | null;
  } catch {
    return undefined;
  }
  if (!kept || typeof kept !== "object") return undefined;
  const rect = kept.floatRect;
  const page = kept.page;
  return {
    mode: isMode(kept.mode) ? kept.mode : "closed",
    opens: isMode(kept.opens) ? kept.opens : "docked",
    dockWidth: Number.isFinite(kept.dockWidth) ? (kept.dockWidth as number) : DOCK.initial,
    floatRect:
      rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ? rect : undefined,
    tab: kept.tab === "assistant" ? "assistant" : "help",
    page:
      page && typeof page.target === "string"
        ? {
            target: page.target,
            topic: typeof page.topic === "string" ? page.topic : undefined,
            fromChat: page.fromChat === true,
          }
        : undefined,
    chat: typeof kept.chat === "string" ? kept.chat : undefined,
  };
}

/**
 * The slot of the tenant on screen (#386), said by the slot as each tenant is entered, and after a
 * reload. What the tab's session kept for that tenant is put back. A tenant with nothing kept
 * keeps how the slot is shown and its sizes, but not the last tenant's chat or page of the help.
 */
export function enterSlotSession(tenantId: string | undefined) {
  const key = keptSlotKey(tenantId);
  if (key === sessionKey) return;
  const first = sessionKey === undefined;
  // Leaving a tenant closes the floating window and forgets its place and size in the one left
  // (#387): it does not follow the person into another tenant, or wait for them in this one. The
  // chats stay on the server.
  if (!first && state.mode !== "docked") {
    set({ open: false, mode: "docked" });
    setLayout({ floatRect: undefined });
  }
  // A page loaded in another tenant than the tab's last (an address typed, a link that loads the
  // page) has left that one too: its window is closed and forgotten as above.
  if (first) {
    const last = readLastKey();
    if (last !== undefined && last !== key) closeKeptWindow(last);
  }
  // Nothing is written while the next tenant's is being put back.
  sessionKey = undefined;
  endSettling();
  const kept = readKept(key);
  if (kept) {
    const open = kept.mode !== "closed";
    if (open && !state.open) restored = true;
    if (kept.page && kept.page.topic !== state.topic) {
      const topic = kept.page.topic;
      settling = topic;
      // A screen that never says that topic again is another screen: the page is left behind.
      settled = setTimeout(() => {
        endSettling();
        if (state.topic !== topic) set({ target: undefined, fromChat: false });
      }, SETTLING_MS);
    }
    set({
      open,
      mode: kept.mode === "closed" ? kept.opens : kept.mode,
      tab: kept.tab,
      target: kept.page?.target,
      fromChat: kept.page?.fromChat ?? false,
      conversation: kept.chat,
      unread: false,
    });
    setLayout({ dockWidth: kept.dockWidth, floatRect: kept.floatRect });
  } else if (!first) {
    set({ target: undefined, fromChat: false, conversation: undefined, unread: false });
  }
  sessionKey = key;
  keep();
  try {
    sessionStorage.setItem(LAST_SLOT_KEY, key);
  } catch {
    // Without the tab's storage there is nothing kept to close on the next load.
  }
}

/** The tenant's slot the tab was last in, kept with the slots so that signing out forgets it. */
const LAST_SLOT_KEY = `${KEPT_SLOT_PREFIX}~last`;

function readLastKey(): string | undefined {
  try {
    return sessionStorage.getItem(LAST_SLOT_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Closes a tenant's kept window and forgets its place and size, as leaving that tenant does (#387). */
function closeKeptWindow(name: string) {
  const kept = readKept(name);
  if (!kept || kept.opens === "docked") return;
  const closed: KeptSlot = { ...kept, mode: "closed", opens: "docked", floatRect: undefined };
  try {
    sessionStorage.setItem(name, JSON.stringify(closed));
  } catch {
    // Storage that cannot be written keeps nothing to put back either.
  }
}
