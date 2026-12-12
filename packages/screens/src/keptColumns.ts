import type { KeptColumns } from "@volvel/widgets";
import { useCallback, useSyncExternalStore } from "react";

/**
 * What a person keeps of a table's columns in a served app (#731): kept on the server, under
 * their own sign-in (`/tenants/<t>/session/preferences`), so it follows them from browser to
 * browser, and in this browser so a page draws with it at once. Someone not signed in keeps it
 * in this browser only. Nothing waits on the server: a change is made here first and sent after
 * a moment.
 */
export interface ColumnsStore {
  get(key: string): KeptColumns | undefined;
  set(key: string, value: KeptColumns | undefined): void;
  subscribe(listener: () => void): () => void;
  /** Changes with every change, for a hook to read. */
  version(): number;
}

const LOCAL = "vx-columns:";
const SEND_AFTER_MS = 400;

const readLocal = (key: string): KeptColumns | undefined => {
  try {
    const raw = globalThis.localStorage?.getItem(LOCAL + key);
    return raw ? (JSON.parse(raw) as KeptColumns) : undefined;
  } catch {
    return undefined;
  }
};
const writeLocal = (key: string, value: KeptColumns | undefined) => {
  try {
    if (value === undefined) globalThis.localStorage?.removeItem(LOCAL + key);
    else globalThis.localStorage?.setItem(LOCAL + key, JSON.stringify(value));
  } catch {
    // Storage that cannot be reached keeps it for this visit only.
  }
};

/**
 * A store of kept columns. `remote` reads and writes the person's own settings on the server;
 * left out (no one is signed in), only this browser keeps them.
 */
export function columnsStore(remote?: {
  load(): Promise<readonly { key: string; value: unknown }[]>;
  put(key: string, value: KeptColumns): Promise<unknown>;
  remove(key: string): Promise<unknown>;
}): ColumnsStore {
  const held = new Map<string, KeptColumns | undefined>();
  const listeners = new Set<() => void>();
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  let version = 0;
  const notify = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  if (remote) {
    remote.load().then(
      (items) => {
        for (const item of items) {
          if (!item.key.startsWith("columns:") || waiting.has(item.key)) continue;
          const value = item.value as KeptColumns;
          held.set(item.key, value);
          writeLocal(item.key, value);
        }
        notify();
      },
      () => {
        // The server can't be reached: what this browser holds stands.
      },
    );
  }
  return {
    get(key) {
      if (!held.has(key)) held.set(key, readLocal(key));
      return held.get(key);
    },
    set(key, value) {
      held.set(key, value);
      writeLocal(key, value);
      notify();
      if (!remote) return;
      const before = waiting.get(key);
      if (before) clearTimeout(before);
      waiting.set(
        key,
        setTimeout(() => {
          waiting.delete(key);
          (value === undefined ? remote.remove(key) : remote.put(key, value)).catch(() => {
            // Kept in this browser; the next change sends it.
          });
        }, SEND_AFTER_MS),
      );
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
  };
}

/**
 * The order of a table's columns, as `PageView` takes it (`columnOrder`), from a store, under
 * the key `keyOf` makes for a widget. Draws again when the store changes.
 */
export function useColumnOrder(
  store: Pick<ColumnsStore, "get" | "set" | "subscribe" | "version"> | undefined,
  keyOf: (widget: string) => string,
):
  | {
      of(widget: string): readonly string[] | undefined;
      set(widget: string, order: readonly string[] | undefined): void;
    }
  | undefined {
  const noop = useCallback(() => () => {}, []);
  useSyncExternalStore(
    store ? store.subscribe : noop,
    () => store?.version() ?? 0,
    () => 0,
  );
  if (!store) return undefined;
  return {
    of: (widget) => store.get(keyOf(widget))?.order,
    set: (widget, order) => {
      const key = keyOf(widget);
      const { order: _old, ...rest } = store.get(key) ?? {};
      const next: KeptColumns = { ...rest, ...(order ? { order } : {}) };
      store.set(key, Object.keys(next).length > 0 ? next : undefined);
    },
  };
}
