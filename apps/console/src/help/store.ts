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

export interface HelpState {
  open: boolean;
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

function set(next: Partial<HelpState>) {
  const merged = { ...state, ...next };
  if ((Object.keys(merged) as (keyof HelpState)[]).every((key) => merged[key] === state[key]))
    return;
  state = merged;
  for (const listener of listeners) listener();
}

function retopic() {
  const topic = declared.at(-1)?.topic ?? section;
  // Another screen: what was followed from the last one is left behind.
  if (topic !== state.topic) set({ topic, target: undefined, fromChat: false });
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
  if (!state.open && typeof document !== "undefined") opener = document.activeElement;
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
  if (state.open && state.tab === "assistant") return;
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
  if (state.open && state.tab === "help") closeHelp();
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
  if (state.open && state.tab === "assistant") closeHelp();
  else openAssistant();
}

/**
 * Shows a tab of the open slot. The assistant's, once shown, has nothing unread, and the help is
 * no longer on an errand from the chat.
 */
export function showTab(tab: SlotTab) {
  set(tab === "assistant" ? { tab, unread: false, fromChat: false } : { tab });
}

/** Goes back to the screen's own help. */
export function showPageHelp() {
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
  state = CLOSED;
  for (const listener of listeners) listener();
}

/**
 * Whether focus is on the slot's tabs: a tab shown by the tablist's keys keeps it there, as the
 * tablist pattern has it, and the tab's own content does not take it (#385).
 */
export function focusOnSlotTabs(): boolean {
  if (typeof document === "undefined") return false;
  return !!document.activeElement?.closest('[role="tablist"]')?.closest("[data-slot-shell]");
}
