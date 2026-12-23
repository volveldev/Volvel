import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../api.ts";
import { isDraftClash } from "./draftApi.ts";

/** The answer of a deploy was lost, and the draft could not be read to see whether it went through. */
export class DeployUnknown extends Error {
  constructor() {
    super(
      "Volvel does not know if the deploy went through, because the answer did not arrive. What you changed is still here.",
    );
  }
}

/** Whether a request may have been carried out all the same: no answer came, or a proxy gave its own. */
const answerLost = (error: unknown) =>
  !(error instanceof ApiError) ||
  [502, 503, 504].includes(error.status) ||
  error.code === "unreadable_response";

/** A draft as a read or a save gives it. The body and the title are there when the server says them. */
interface Kept {
  revision: number;
  body?: unknown;
  title?: string | null | undefined;
}

/** What is deployed, as far as it says whether a deploy was this editor's. */
export interface Live {
  body: unknown;
  title?: string | null;
}

/** The same JSON, whatever the order of its keys and without the order of fields a deploy notes. */
function sameBody(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = (of: object) =>
    Object.entries(of).flatMap(([key, value]) =>
      key === "x-order" || value === undefined ? [] : [key],
    );
  const mine = keys(a);
  return (
    mine.length === keys(b).length &&
    mine.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameBody((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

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
 *   (`reset`), or the one Name and path made of it (`renamed`). It is never taken from a later
 *   read: that would save over what someone else saved in between without a word.
 * - The editor's deploy goes through `deploying`: the deploy clears the draft, so the next save
 *   makes a new one, and what is typed meanwhile waits for it.
 * - A save the server refuses because someone else saved the draft first is not tried again and
 *   not reported to `failed`: `clashed` is true, for the editor to show `DraftClash`, until the
 *   editor loads their version (`reset`).
 * - One case of that is not someone else: a deploy of this editor whose answer was lost, and that
 *   went through after the editor had looked (#1265). Then what is deployed is what this editor
 *   saved, and the save is made again as a new draft.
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
  /** Set while it is not known whether a deploy went through: how to read it, and whom to tell. */
  const unsure = useRef<{
    read: () => Promise<Kept | undefined>;
    live: () => Promise<Live | undefined>;
    found: (deployed: boolean) => void;
    asking?: Promise<boolean>;
  }>(undefined);
  /** A deploy whose answer was lost with the draft still there: it can go through later. */
  const late = useRef<{
    read: () => Promise<Kept | undefined>;
    live: () => Promise<Live | undefined>;
    found: (deployed: boolean) => void;
    /** The draft as the server had it last from this editor. */
    kept: Kept;
  }>(undefined);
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
    unsure.current = undefined;
    late.current = undefined;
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

  /** The draft was deployed: it is gone, and the next save makes a new one. */
  const forget = useCallback(() => {
    revision.current = undefined;
    late.current = undefined;
    setShown(undefined);
  }, []);

  /** The deploy's answer was lost, and this is the draft all the same: it can still go through. */
  const mayStillDeploy = useCallback(
    (asked: Omit<NonNullable<typeof late.current>, "kept">, now: Kept) => {
      if (now.revision === revision.current)
        late.current = { read: asked.read, live: asked.live, found: asked.found, kept: now };
    },
    [],
  );

  /**
   * The draft is not the one this editor holds: whether its own deploy, whose answer was lost, took
   * it. It did when there is no draft and what is deployed is what this editor saved last. Throws
   * `DeployUnknown` when that cannot be read now.
   */
  const wentThrough = useCallback(async (): Promise<boolean> => {
    const open = late.current;
    if (!open) return false;
    try {
      const there = await open.read();
      const live = there ? undefined : await open.live();
      if (late.current !== open) return false;
      late.current = undefined;
      const { kept } = open;
      // A draft that says no title leaves the one the resource has.
      const titled = kept.title == null || (kept.title || null) === (live?.title || null);
      if (!live || !titled || !sameBody(live.body, kept.body)) return false;
    } catch (error) {
      // Not theirs to read: it is not known to be theirs.
      if (!answerLost(error)) return false;
      throw new DeployUnknown();
    }
    forget();
    open.found(true);
    return true;
  }, [forget]);

  /** Whether it is known what became of the last deploy, read now if it is not. */
  const findOut = useCallback(async (): Promise<boolean> => {
    const open = unsure.current;
    if (!open) return true;
    open.asking ??= open.read().then(
      (now) => {
        // A version loaded meanwhile answers it as well.
        if (unsure.current !== open) return true;
        unsure.current = undefined;
        if (now) mayStillDeploy(open, now);
        else forget();
        open.found(!now);
        return true;
      },
      () => {
        delete open.asking;
        return false;
      },
    );
    return open.asking;
  }, [forget, mayStillDeploy]);

  /**
   * Saves what is there now, and what is typed during the save after it. Resolves to whether
   * everything is saved. `force` saves a draft that has not changed (a new one).
   */
  const save = useCallback(
    (force = false): Promise<boolean> => {
      if (flight.current) return flight.current;
      // While the draft is deployed nothing is sent: it would be refused, or be deployed half typed.
      // A forced save of what the deploy took has nothing left to save.
      if (held.current) return held.current.then((deployed) => save(force && !deployed));
      if (unsure.current)
        return findOut().then((known) => {
          if (known) return save(force && revision.current !== undefined);
          hooks.current.failed?.(new DeployUnknown());
          return false;
        });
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
              let said = error;
              if (isDraftClash(error)) {
                try {
                  if (await wentThrough()) {
                    // The same again, as a new draft over what this editor deployed.
                    first = true;
                    continue;
                  }
                  clash.current = true;
                  setClashed(true);
                  return false;
                } catch (unknown) {
                  said = unknown;
                }
              }
              hooks.current.failed?.(said);
              return false;
            }
            if (late.current) late.current.kept = answer;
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
    },
    [findOut, wentThrough],
  );

  /**
   * Deploys the draft this editor holds. The draft is gone from then on, and the next save makes a
   * new one over what is deployed. Saves wait until the deploy ends.
   *
   * `read` gives the draft as the server has it, right before `deploy`: when it is not the one this
   * editor holds, nothing is deployed, `clashed` is true, and this resolves to nothing. The person
   * would deploy what they have not seen, and then save over it.
   *
   * When the answer of the deploy is lost, the draft is read once more. Gone, it was deployed, and
   * this resolves to `"deployed"`. If that read fails too, this throws `DeployUnknown`, and `found`
   * is told the outcome when `checkAgain`, or the next save, has read it. If the draft is still
   * there, the deploy can go through later: `live`, which gives what is deployed, then tells whether
   * it was this one (`wentThrough`).
   */
  const deploying = useCallback(
    async <R, C = never>({
      check,
      read,
      live,
      deploy,
      found,
    }: {
      /** What is asked before the deploy. An answer is a refusal: it is returned, and nothing is deployed. */
      check?: () => Promise<C | undefined>;
      read: () => Promise<Kept | undefined>;
      live: () => Promise<Live | undefined>;
      deploy: () => Promise<R>;
      found: (deployed: boolean) => void;
    }): Promise<R | C | "deployed" | undefined> => {
      while (held.current) await held.current;
      let gone = false;
      let release: (deployed: boolean) => void = () => {};
      held.current = new Promise((resolve) => {
        release = resolve;
      });
      try {
        await flight.current;
        if (clash.current) return undefined;
        const waited = unsure.current !== undefined;
        if (!(await findOut())) throw new DeployUnknown();
        if (waited && revision.current === undefined) {
          // The last deploy went through after all, which `found` has said.
          gone = true;
          return undefined;
        }
        const refused = await check?.();
        if ((await read())?.revision !== revision.current) {
          if (await wentThrough()) {
            gone = true;
            return undefined;
          }
          clash.current = true;
          setClashed(true);
          return undefined;
        }
        if (refused !== undefined) return refused;
        let done: R | "deployed";
        try {
          done = await deploy();
        } catch (error) {
          // With no draft of its own among what is deployed, a draft that is not there says nothing.
          if (revision.current === undefined || !answerLost(error)) throw error;
          let now: Kept | undefined;
          try {
            now = await read();
          } catch {
            unsure.current = { read, live, found };
            throw new DeployUnknown();
          }
          if (now) {
            mayStillDeploy({ read, live, found }, now);
            throw error;
          }
          done = "deployed";
        }
        gone = true;
        forget();
        return done;
      } finally {
        held.current = undefined;
        release(gone);
      }
    },
    [findOut, forget, mayStillDeploy, wentThrough],
  );

  /** Reads again whether the deploy went through, and saves what waited for it. */
  const checkAgain = useCallback(async (): Promise<boolean> => {
    const known = await findOut();
    if (known && version.current !== saved.current) void save();
    return known;
  }, [findOut, save]);

  /**
   * Name and path saved the draft with another title or path. `over` is the revision it was based
   * on. When that is what this editor holds, what is on the screen stays and the new revision is
   * its own: the text of the draft did not change. When it is not, someone else saved it between.
   */
  const renamed = useCallback((over: number | undefined, at: number) => {
    if (clash.current) return;
    if (over === revision.current) {
      revision.current = at;
      setShown(at);
    } else {
      clash.current = true;
      setClashed(true);
    }
  }, []);

  return {
    edit,
    reset,
    deploying,
    checkAgain,
    renamed,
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
  "deploying" | "checkAgain"
>;

/** What Name and path asks of the editor whose draft it saves. */
export type RenamesDraft = Pick<
  ReturnType<typeof useDraftSave<unknown, { revision: number }>>,
  "renamed"
>;
