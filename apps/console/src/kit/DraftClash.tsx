import { Button, Notice } from "@volvel/ui";
import { useEffect, useState } from "react";
import { ApiError, api } from "../api.ts";
import { ask, copyText, notify } from "../ask.tsx";
import { readDraft } from "./draftApi.ts";
import { useDelayed } from "./LoadState.tsx";

/** What became of the draft: saved by someone else, or gone, with what is deployed there or nothing. */
type Fate = { was: "saved" | "deployed" | "deleted" | "gone" | "unknown"; deployed: boolean };
/** Until it is read, or when it cannot be. */
const UNKNOWN: Fate = { was: "unknown", deployed: false };

/** What is at an address: `none` when nothing is, `hidden` when it could not be read or may not be. */
const look = <T,>(path: string): Promise<T | "none" | "hidden"> =>
  api
    .get<T>(path)
    .catch((error) => (error instanceof ApiError && error.status === 404 ? "none" : "hidden"));

/**
 * Reads what became of a draft that is not the one the editor holds. A deleted draft is kept in the
 * draft's history, a deployed one is not: then what is deployed is newer than all that is kept.
 */
async function fateOf(root: string, path: string): Promise<Fate> {
  if (await readDraft(root, path)) return { was: "saved", deployed: false };
  const [live, history] = await Promise.all([
    look<{ updatedAt: string }>(`${root}/resources/${path}`),
    look<{ items: { reason: string; keptAt: string }[] }>(`${root}/draft-history/${path}`),
  ]);
  const deployed = live !== "none";
  // Someone who may read only apps or pages cannot see which it was.
  if (typeof live === "object" || live === "none") {
    const last = typeof history === "object" ? history.items[0] : undefined;
    if (
      typeof live === "object" &&
      typeof history === "object" &&
      (!last || Date.parse(live.updatedAt) >= Date.parse(last.keptAt))
    )
      return { was: "deployed", deployed };
    if (last?.reason === "set_aside") return { was: "deleted", deployed };
  }
  return { was: "gone", deployed };
}

const HAPPENED: Record<Fate["was"], (what: string) => string> = {
  saved: (what) =>
    `Someone else saved this ${what} after you opened it. Nothing of theirs was overwritten, and what you changed is still here, unsaved.`,
  deployed: (what) =>
    `Someone else deployed this ${what} after you opened it. What you changed is still here, unsaved.`,
  deleted: (what) =>
    `Someone else deleted the draft of this ${what} after you opened it. What you changed is still here, unsaved.`,
  unknown: (what) =>
    `Someone else saved, deployed or deleted the draft of this ${what} after you opened it. Nothing of theirs was overwritten, and what you changed is still here, unsaved.`,
  gone: (what) =>
    `The draft of this ${what} is not here any more. Someone else deployed, moved or deleted it after you opened it. What you changed is still here, unsaved.`,
};

/**
 * The page's answer when a save was refused because someone else saved the draft first. It says
 * what happened and what can be done; nothing of theirs was overwritten, and what the person
 * changed is still on the screen. Used by every editor that saves a draft, from `useDraftSave`'s
 * `clashed`.
 */
export function DraftClash({
  what = "draft",
  at,
  onTake,
  mine,
}: {
  /** What it is called: "draft", "page". */
  what?: string;
  /** Where the draft is, to say what became of it. Without it, it was saved. */
  at?: { root: string; path: string };
  /** Loads what the other person saved, in place of what is on the screen. */
  onTake: () => Promise<void> | void;
  /** The text on the screen, so it can be copied before it is replaced. */
  mine?: () => string | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [found, setFate] = useState<Fate | undefined>(
    at ? undefined : { was: "saved", deployed: false },
  );
  const slow = useDelayed(!found, 1000);
  const { root, path } = at ?? {};
  useEffect(() => {
    if (root === undefined || path === undefined) return;
    let current = true;
    fateOf(root, path).then(
      (found) => current && setFate(found),
      () => current && setFate(UNKNOWN),
    );
    return () => {
      current = false;
    };
  }, [root, path]);
  // Said once it is known, so that it is not read out two times. A slow answer is not waited for.
  const fate = found ?? (slow ? UNKNOWN : undefined);
  if (!fate) return null;
  const theirs = fate.was === "saved" || fate.was === "unknown";
  return (
    <Notice
      tone="danger"
      action={
        <div className="flex flex-wrap gap-2">
          {mine ? (
            <Button
              size="small"
              variant="secondary"
              onClick={() => void copyText(mine() ?? "", "Copied what you wrote.")}
            >
              Copy what I wrote
            </Button>
          ) : null}
          {theirs || fate.deployed ? (
            <Button
              size="small"
              loading={busy}
              onClick={async () => {
                const sure = await ask.confirm({
                  title: theirs ? "Load their version?" : "Load what is deployed?",
                  text: `What you changed since you opened the ${what} is replaced by what ${theirs ? "they saved" : "is deployed"}.${mine ? " Copy it first if you want to keep it." : ""}`,
                  action: theirs ? "Load theirs" : "Load it",
                  danger: true,
                });
                if (!sure) return;
                setBusy(true);
                try {
                  await onTake();
                } catch (error) {
                  notify.error(error);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {theirs ? "Load their version" : "Load what is deployed"}
            </Button>
          ) : null}
        </div>
      }
    >
      {HAPPENED[fate.was](what)}
    </Notice>
  );
}
