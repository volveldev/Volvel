import type { KeptColumns } from "@volvel/widgets";
import { useCallback, useSyncExternalStore } from "react";

/**
 * A member's own settings, kept on the server so they follow the member from
 * browser to browser, and in this browser so a page draws with them at once
 * (phase 15). Keys are the server's (`PREFERENCE_KEY` in the control plane's
 * routes/preferences.ts): `theme`, `panel`, `shortcuts.single-key`,
 * `editor.<name>`, `density:<list>`, `split:<id>`, `palette.pins:<tenant>`,
 * `workbench:<workspace>`, `pipelines.view:<tenant>`, `columns:<where>`,
 * `folders.order:<list>`.
 *
 * Nothing waits on the server: a setting is read from this browser, changed
 * here first and sent after a moment, or as the page is left. Until the server
 * says it has the change, a mark beside the setting keeps it (`Unsent`). The
 * next page that loads the settings of the same member then sends it again,
 * unless the server has a later one from another browser (#1103). A change the
 * server refuses is not sent again.
 */

const LOCAL = "vx-pref:";
const UNSENT = "vx-pref-unsent:";
let sendAfterMs = 400;

const listeners = new Set<() => void>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
let loaded: Promise<void> | undefined;
/** Counts the loads begun and given up, so an answer to one given up is not used. */
let turn = 0;
/** Keys moved from the old ones on this page, which are newer than the server's copy. */
const moved = new Set<string>();
/** Keys changed since the settings were asked for: an answer on its way does not know of them. */
const changed = new Set<string>();
/** Whose settings these are, from the load on. A change is only ever sent again for its own member. */
let member: string | undefined;

function readLocal(key: string): unknown {
  try {
    const kept = localStorage.getItem(LOCAL + key);
    return kept === null ? undefined : JSON.parse(kept);
  } catch {
    return undefined;
  }
}

function writeLocal(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(LOCAL + key);
    else localStorage.setItem(LOCAL + key, JSON.stringify(value));
  } catch {
    // Storage that cannot be reached keeps the setting for this visit only.
  }
}

/** The settings this browser holds, by key; or, with `UNSENT`, those with a mark. */
function localKeys(prefix = LOCAL): string[] {
  try {
    return Object.keys(localStorage)
      .filter((name) => name.startsWith(prefix))
      .map((name) => name.slice(prefix.length));
  } catch {
    return [];
  }
}

/** A change the server has not said it has. */
interface Unsent {
  /** Which change it is: an answer to an older one says nothing about a newer. */
  id: string;
  /** When it was made, by this browser's clock. */
  at: number;
  member?: string | undefined;
  /** Left out for a setting that was forgotten. */
  value?: unknown;
}

function readUnsent(key: string): Unsent | undefined {
  try {
    const kept = JSON.parse(localStorage.getItem(UNSENT + key) ?? "null");
    return typeof kept?.id === "string" && typeof kept.at === "number" ? kept : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the mark could be kept: storage may be full, or refused. */
function writeUnsent(key: string, change: Unsent): boolean {
  try {
    localStorage.setItem(UNSENT + key, JSON.stringify(change));
    return true;
  } catch {
    return false;
  }
}

function dropUnsent(key: string) {
  try {
    localStorage.removeItem(UNSENT + key);
  } catch {
    // Storage that cannot be reached holds no mark.
  }
}

/** Every value is read again from storage; a snapshot per key keeps renders stable. */
const snapshots = new Map<string, { raw: string | null; value: unknown }>();
function snapshot(key: string): unknown {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LOCAL + key);
  } catch {
    raw = null;
  }
  const last = snapshots.get(key);
  if (last && last.raw === raw) return last.value;
  const value = readLocal(key);
  snapshots.set(key, { raw, value });
  return value;
}

let version = 0;
const notify = () => {
  version += 1;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What is waiting to be sent, so leaving the page sends it rather than dropping it. */
const waitingChanges = new Map<string, { change: Unsent; marked: boolean }>();

/** An answer that sending the same again would not change: not a session that ended, nor a wait. */
const isRefusal = (status: number) =>
  status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;

async function deliver(key: string, change: Unsent, marked: boolean) {
  pending.delete(key);
  waitingChanges.delete(key);
  // Its mark is gone or is another's: a second tab changed the setting after it, sent it already,
  // or signed the member out.
  if (marked && readUnsent(key)?.id !== change.id) return;
  const path = `/api/v1/me/preferences/${encodeURIComponent(key)}`;
  try {
    // keepalive: a setting changed just before leaving the page can still arrive.
    const response = await (change.value === undefined
      ? fetch(path, { method: "DELETE", keepalive: true })
      : fetch(path, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ value: change.value }),
          keepalive: true,
        }));
    if (!response.ok && !isRefusal(response.status)) return;
    if (readUnsent(key)?.id === change.id) dropUnsent(key);
  } catch {
    // Its mark stays, and the next page sends it.
  }
}

/**
 * Drops what is waiting to be sent, without sending it. For tests: a setting changed in one test
 * is otherwise sent a moment later, during the next.
 */
export function dropWaitingPreferences() {
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
  waitingChanges.clear();
}

/**
 * How long a changed setting waits before it is sent. For tests: a screen marks itself as seen when
 * it draws, and that request otherwise goes out in the middle of a test that takes longer than the
 * wait, among the requests the test looks at.
 */
export function sendPreferencesAfter(ms: number) {
  sendAfterMs = ms;
}

function send(key: string, value: unknown, { now = false } = {}) {
  const waiting = pending.get(key);
  if (waiting) clearTimeout(waiting);
  const at = Date.now();
  const change: Unsent = { id: `${at}-${Math.random()}`, at, member, value };
  const marked = writeUnsent(key, change);
  if (now) {
    void deliver(key, change, marked);
    return;
  }
  waitingChanges.set(key, { change, marked });
  pending.set(
    key,
    setTimeout(() => void deliver(key, change, marked), sendAfterMs),
  );
  listenForLeaving();
}

let leaving = false;
function listenForLeaving() {
  if (leaving || typeof addEventListener === "undefined") return;
  leaving = true;
  addEventListener("pagehide", () => {
    for (const [key, { change, marked }] of [...waitingChanges]) {
      const timer = pending.get(key);
      if (timer) clearTimeout(timer);
      void deliver(key, change, marked);
    }
  });
}

/** Reads one setting outside React: the theme before the first paint, for one. */
export function readPreference<T>(key: string, fallback: T): T {
  const value = readLocal(key);
  return value === undefined ? fallback : (value as T);
}

/** Changes one setting here at once, and on the server after a moment. `undefined` forgets it. */
export function setPreference(key: string, value: unknown) {
  writeLocal(key, value);
  changed.add(key);
  notify();
  send(key, value);
}

/** One setting, and a way to change it. Every component that reads the key sees the change. */
export function usePreference<T>(key: string, fallback: T): [T, (next: T | undefined) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => snapshot(key),
    () => undefined,
  );
  const change = useCallback((next: T | undefined) => setPreference(key, next), [key]);
  return [value === undefined ? fallback : (value as T), change];
}

/**
 * Where these settings were kept before they were kept on the server, and
 * what each becomes. Moved once, the first time a member signs in after.
 */
const LEGACY: [RegExp, (match: RegExpMatchArray, raw: string) => [string, unknown] | undefined][] =
  [
    // "system", or anything else, is the default: the setting is forgotten.
    [/^vx-theme$/, (_, raw) => ["theme", raw === "light" || raw === "dark" ? raw : undefined]],
    [/^vx-panel$/, (_, raw) => ["panel", raw !== "closed"]],
    [/^vx-density:([a-z][a-z0-9-]*)$/, (match, raw) => [`density:${match[1]}`, raw]],
    [
      /^vx-split:([a-z][a-z0-9-]*)$/,
      (match, raw) =>
        Number.isFinite(Number(raw)) ? [`split:${match[1]}`, Number(raw)] : undefined,
    ],
    [/^vx-editor-(pane|run)$/, (match, raw) => [`editor.${match[1]}`, raw]],
  ];

/** Moves settings kept the old way into the new keys. Returns the keys it moved. */
export function adoptLegacy(): string[] {
  const found: string[] = [];
  try {
    for (const name of Object.keys(localStorage)) {
      for (const [pattern, become] of LEGACY) {
        const match = name.match(pattern);
        if (!match) continue;
        const raw = localStorage.getItem(name);
        const next = raw === null ? undefined : become(match, raw);
        localStorage.removeItem(name);
        // Written after the last move, so newer than what the new key holds.
        if (next) {
          writeLocal(next[0], next[1]);
          found.push(next[0]);
          moved.add(next[0]);
        }
      }
    }
  } catch {
    // Without storage there is nothing to move.
  }
  return found;
}

interface Kept {
  key: string;
  value: unknown;
  updatedAt?: string;
}

/**
 * What to do about the changes this browser made on an earlier page that the server did not confirm.
 * Those the server has nothing later than stand, and are sent again. The rest give way to it.
 * `clock` is what to add to a time here to get the server's. Returns the keys that stand.
 */
function sendAgain(items: Kept[], clock: number): Set<string> {
  const stand = new Set<string>();
  for (const key of localKeys(UNSENT)) {
    if (changed.has(key)) continue;
    const change = readUnsent(key);
    const kept = items.find((item) => item.key === key);
    const later = kept?.updatedAt && Date.parse(kept.updatedAt) > (change?.at ?? 0) + clock;
    if (!change || member === undefined || change.member !== member || later) {
      dropUnsent(key);
      continue;
    }
    stand.add(key);
    writeLocal(key, change.value);
    void deliver(key, change, true);
  }
  return stand;
}

/**
 * How far the server's clock is ahead of this one, from the `Date` of its answer. That is in whole
 * seconds, and a little later than the asking: rounded so that this browser's change wins a tie.
 */
function clockAhead(response: Response, asked: number): number {
  const date = Date.parse(response.headers.get("date") ?? "");
  return Number.isNaN(date) ? 0 : date + 1000 - asked;
}

/**
 * Loads the settings of the member signed in (`of`, their ID) from the server, once per page. What
 * the server keeps replaces what this browser has, but for a change it has not confirmed and has
 * nothing later than. That, and a setting moved from the old keys, is sent to the server.
 */
export function loadPreferences(of?: string): Promise<void> {
  if (loaded) return loaded;
  // Not announced: it starts before the screens that read it draw (the console starts it while
  // it renders), and they read it as they draw. Its end is announced.
  waiting = true;
  member = of;
  changed.clear();
  for (const key of pending.keys()) changed.add(key);
  turn += 1;
  const mine = turn;
  loaded = (async () => {
    adoptLegacy();
    try {
      const asked = Date.now();
      const response = await fetch("/api/v1/me/preferences");
      if (!response.ok) return;
      const { items } = (await response.json()) as { items: Kept[] };
      // The member signed out while this was read: it is not the next one's.
      if (turn !== mine) return;
      const stand = sendAgain(items, clockAhead(response, asked));
      const newerHere = (key: string) => changed.has(key) || moved.has(key) || stand.has(key);
      const onServer = new Set(items.map((item) => item.key));
      for (const item of items) {
        if (!newerHere(item.key)) writeLocal(item.key, item.value);
      }
      // What the server no longer keeps was forgotten elsewhere: forgotten here too.
      for (const key of localKeys()) {
        if (!onServer.has(key) && !newerHere(key)) writeLocal(key, undefined);
      }
      // Sent at once: the next page may load before a delayed send would go.
      for (const key of moved) send(key, readLocal(key), { now: true });
      moved.clear();
      notify();
    } catch {
      // The server can't be reached: this browser's settings stand.
    } finally {
      if (turn === mine) {
        waiting = false;
        notify();
      }
    }
  })();
  return loaded;
}

/** Whether the member's settings are on their way from the server. */
let waiting = false;

/**
 * Whether the member's settings are on their way from the server: something
 * decided once per visit from a setting waits until they are here.
 */
export function usePreferencesWaiting(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => waiting,
    () => false,
  );
}

/** For tests: forgets what was loaded, so the next test loads again. */
export function resetPreferences() {
  loaded = undefined;
  turn += 1;
  waiting = false;
  member = undefined;
  moved.clear();
  changed.clear();
  for (const timer of pending.values()) clearTimeout(timer);
  pending.clear();
  waitingChanges.clear();
  snapshots.clear();
}

/**
 * Forgets everything of one member's settings that this browser holds, for the next person to
 * sign in here: the copies kept in storage, what waits to be sent or was not confirmed, and the
 * once-per-page load, so the next member's own settings are read from the server.
 */
export function forgetPreferences() {
  for (const key of localKeys()) writeLocal(key, undefined);
  for (const key of localKeys(UNSENT)) dropUnsent(key);
  resetPreferences();
  notify();
}

/**
 * The member's kept columns of tables (#731, #735), as a store the page renderer takes
 * (`ColumnsStore`): the `columns:<where>` settings, kept as any other.
 */
export const columnsPreferences = {
  get: (key: string) => readPreference<KeptColumns | undefined>(key, undefined),
  set: (key: string, value: KeptColumns | undefined) => setPreference(key, value),
  subscribe: (listener: () => void) => subscribe(listener),
  version: () => version,
};
