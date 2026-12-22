import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { isDraftClash } from "./draftApi.ts";

/**
 * One way for an editor to save a draft. The editor keeps its own state for what is on the
 * screen and tells this hook each time it changes (`edit`); the hook sends a snapshot of the
 * newest value, so a save never carries what was typed before the last key.
 *
 * - It clears `dirty` only if nothing changed since the snapshot was taken.
 * - If something changed while a save was in flight, it saves again right after, with the
 *   revision the first save returned.
 * - What the server answers is given to `applied` with whether it is still the newest. An
 *   answer that is not must not replace what the person has typed since.
 * - The revision it sends is the one its own last save answered, or the one the editor opened
 *   (`reset`). It is never taken from a later read: that would save over what someone else saved
 *   in between without a word.
 * - The editor's deploy goes through `deploying`: the deploy clears the draft, so the next save
 *   makes a new one, and what is typed meanwhile waits for it.
 * - A save the server refuses because someone else saved the draft first is not tried again and
 *   not reported to `failed`: `clashed` is true, for the editor to show `DraftClash`, until the
 *   editor loads their version (`reset`).
 */
export function useDraftSave<T, A extends { revision: number }>(options: {
  /** Sends one snapshot. A refusal is thrown. */
  send: (value: T, revision: number | undefined) => Promise<A>;
  /** After a save went through. `current` is false when the value changed while it was sent. */
  applied?: (answer: A, sent: T, current: boolean) => void;
  /** After a save was refused. The draft stays unsaved. */
  failed?: (error: unknown) => void;
}) {
  const latest = useRef<T>(undefined);
  const version = useRef(0);
  const saved = useRef(0);
  const revision = useRef<number>(undefined);
  const flight = useRef<Promise<boolean>>(undefined);
  /** A deploy on its way, which saves wait for. Resolves to whether it went through. */
  const held = useRef<Promise<boolean>>(undefined);
  const clash = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [shown, setShown] = useState<number>();
  const [clashed, setClashed] = useState(false);
  const hooks = useRef(options);
  useLayoutEffect(() => {
    hooks.current = options;
  });

  /** The value on screen has changed. */
  const edit = useCallback((value: T) => {
    latest.current = value;
    version.current += 1;
    setDirty(true);
  }, []);

  /** A value loaded, or one given up for what is saved: nothing is unsaved. */
  const reset = useCallback((value: T, at?: number) => {
    latest.current = value;
    version.current += 1;
    saved.current = version.current;
    revision.current = at;
    setShown(revision.current);
    setDirty(false);
    clash.current = false;
    setClashed(false);
  }, []);

  /** What the server made of the value just saved, taken as the value without making it unsaved. */
  const adopt = useCallback((value: T) => {
    latest.current = value;
  }, []);

  const isDirty = useCallback(() => version.current !== saved.current, []);
  const value = useCallback((): T | undefined => latest.current, []);

  /**
   * Saves what is there now, and what is typed during the save after it. Resolves to whether
   * everything is saved. `force` saves a draft that has not changed (a new one).
   */
  const save = useCallback((force = false): Promise<boolean> => {
    if (flight.current) return flight.current;
    // While the draft is deployed nothing is sent: it would be refused, or be deployed half typed.
    // A forced save of what the deploy took has nothing left to save.
    if (held.current) return held.current.then((deployed) => save(force && !deployed));
    // Someone else's draft stands in the way: nothing is sent until their version is loaded.
    if (clash.current) return Promise.resolve(false);
    if (!force && version.current === saved.current) return Promise.resolve(true);
    const run = async () => {
      setSaving(true);
      let first = true;
      try {
        while (first || version.current !== saved.current) {
          first = false;
          const sent = latest.current as T;
          const at = version.current;
          let answer: A;
          try {
            answer = await hooks.current.send(sent, revision.current);
          } catch (error) {
            if (isDraftClash(error)) {
              clash.current = true;
              setClashed(true);
            } else hooks.current.failed?.(error);
            return false;
          }
          if (revision.current === undefined || answer.revision >= revision.current) {
            revision.current = answer.revision;
            setShown(answer.revision);
          }
          const current = version.current === at;
          if (current) {
            saved.current = at;
            setDirty(false);
          }
          hooks.current.applied?.(answer, sent, current);
        }
        return true;
      } finally {
        flight.current = undefined;
        setSaving(false);
      }
    };
    flight.current = run();
    return flight.current;
  }, []);

  /**
   * Deploys the draft this editor holds. `deploy` calls `deployed` once the server has deployed
   * it: the draft is gone from then on, and the next save makes a new one over what is deployed.
   * Saves wait until `deploy` ends. `read` gives the draft as the server has it now: when it is not
   * the one this editor holds, nothing is deployed, `clashed` is true, and this resolves to
   * nothing. The person would deploy what they have not seen, and then save over it.
   */
  const deploying = useCallback(
    async <R>(
      read: () => Promise<{ revision: number } | undefined>,
      deploy: (deployed: () => void) => Promise<R>,
    ): Promise<R | undefined> => {
      while (held.current) await held.current;
      let gone = false;
      let release: (deployed: boolean) => void = () => {};
      held.current = new Promise((resolve) => {
        release = resolve;
      });
      try {
        await flight.current;
        if (clash.current) return undefined;
        if ((await read())?.revision !== revision.current) {
          clash.current = true;
          setClashed(true);
          return undefined;
        }
        return await deploy(() => {
          gone = true;
          revision.current = undefined;
          setShown(undefined);
        });
      } finally {
        held.current = undefined;
        release(gone);
      }
    },
    [],
  );

  return {
    edit,
    reset,
    deploying,
    adopt,
    save,
    dirty,
    saving,
    /** Someone else saved the draft first: show `DraftClash`, and `reset` with their version. */
    clashed,
    /** The revision to show or to send with something else. */
    revision: shown,
    /** Read at the moment of a key press: the render may not have happened yet. */
    isDirty,
    /** The newest value, or none before one was loaded or edited. */
    value,
    /** The revision the next save sends. */
    known: () => revision.current,
    sending: () => flight.current !== undefined,
  };
}

/** What a deploy asks of the editor whose draft it deploys. */
export type DeploysDraft = Pick<
  ReturnType<typeof useDraftSave<unknown, { revision: number }>>,
  "deploying"
>;
