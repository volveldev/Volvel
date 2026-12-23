import { Button } from "@volvel/ui";
import { useState } from "react";
import { ApiError, api } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { useMayDraft } from "./Can.tsx";
import { putOnDraftNow } from "./draftApi.ts";
import { keepPlace } from "./focus.ts";

/** What was done: a draft thrown away, or a draft that removes the resource saved. */
export type RemoveResult = "discarded" | "removed" | "kept";

/**
 * Where the resource stands: a changed draft, a deployed one, one from the repository (which is
 * removed there, so no button is drawn), or one already drafted for removal.
 */
export type RemoveState = "draft" | "deployed" | "repository" | "removed";

/** The words a person reads: what it does, said before it is done. */
export function removeWords(
  state: RemoveState,
  noun: string,
  then?: string,
  /** What removing it does, when it is not "Delete": a table is retired, its rows kept. */
  verb: "Delete" | "Retire" = "Delete",
) {
  const draft = state === "draft";
  if (state === "removed")
    return {
      title: `Keep this ${noun}?`,
      text: `This throws away the draft that removes it. The ${noun} stays as it was last deployed.`,
      action: `Keep this ${noun}`,
      button: `Keep this ${noun}`,
    };
  return {
    title: draft ? "Delete this draft?" : `${verb} this ${noun}?`,
    text: draft
      ? `The ${noun} goes back to its deployed version. One that was never deployed is not created. A copy of the draft stays in its history.`
      : `This saves a draft that ${verb === "Retire" ? "retires" : "deletes"} it. Nothing changes until that draft is deployed.${then ? ` ${then}` : ""}`,
    action: draft ? "Delete draft" : verb === "Delete" ? "Delete" : `${verb} ${noun}`,
    button: draft ? "Delete draft" : verb === "Delete" ? "Delete" : `${verb} ${noun}`,
  };
}

interface RemoveOptions {
  root: string;
  kind: string;
  path: string;
  /** What it is called to a person: "script", "flow". */
  noun: string;
  state: RemoveState;
  /** Resources that go with it, removed in the same step. */
  also?: { kind: string; path: string }[];
  /** More that a person should know first, said after the standard text. */
  then?: string;
  /** "Retire" for a table, whose rows are kept. */
  verb?: "Delete" | "Retire";
  onDone: (result: RemoveResult) => void;
}

/**
 * Removing a resource, or discarding its draft, from wherever it is offered: a button, or an item
 * of a ⋯ menu (F9). It asks first and says what it will do. `offered` is false for one the
 * repository keeps, which is removed there. `refusal` says why this member may not, and is for
 * the greyed control.
 */
export function useRemoveDraft({
  root,
  kind,
  path,
  noun,
  state,
  also = [],
  then,
  verb,
  onDone,
}: RemoveOptions) {
  const [busy, setBusy] = useState(false);
  const { reason: refusal } = useMayDraft(root, kind);
  const words = removeWords(state, noun, then, verb);
  const draft = state === "draft" || state === "removed";
  const run = async (opener?: HTMLElement | null) => {
    const settle = keepPlace(opener ?? null);
    const sure = await ask.confirm({
      title: words.title,
      text: words.text,
      action: words.action,
      danger: state !== "removed",
    });
    if (!sure) return;
    setBusy(true);
    try {
      for (const [at, one] of [{ kind, path }, ...also].entries()) {
        // What goes along may have no draft or no deployed copy to act on: that is not a failure.
        const apart = (error: unknown) => {
          if (at > 0 && error instanceof ApiError && error.status === 404) return;
          throw error;
        };
        if (draft) await api.delete(`${root}/drafts/${one.path}`).catch(apart);
        else
          await putOnDraftNow(root, one.path, {
            kind: one.kind,
            schemaVersion: 1,
            body: {},
            deleted: true,
          }).catch(apart);
      }
      onDone(state === "removed" ? "kept" : draft ? "discarded" : "removed");
    } catch (error) {
      notify.error(error);
    } finally {
      setBusy(false);
      settle();
    }
  };
  return { words, busy, run, refusal, offered: state !== "repository" };
}

/**
 * Removing a resource, or discarding its draft, from where it is shown. It
 * asks first and says what it will do. A draft that was changed goes back to how
 * it was deployed; a deployed resource gets a draft that removes it, which the
 * release screen shows and which can be taken back until it is deployed.
 */
export function RemoveDraftButton({
  disabled = false,
  size,
  ...options
}: RemoveOptions & {
  disabled?: boolean;
  size?: "small";
}) {
  const { words, busy, run, refusal, offered } = useRemoveDraft(options);
  const { noun, state } = options;
  // The repository's own are removed there: the server refuses a draft that removes one,
  // so no button is offered that would only be refused (POLISH-010).
  if (!offered) {
    return (
      <span className="text-meta text-ink-muted">
        Managed in the repository: the {noun} is removed there.
      </span>
    );
  }
  return (
    <Button
      variant={state === "removed" ? "secondary" : "danger"}
      {...(size ? { size } : {})}
      disabled={disabled || busy || refusal !== undefined}
      {...(refusal ? { tooltip: refusal } : {})}
      onClick={(event) => void run(event.currentTarget)}
    >
      {words.button}
    </Button>
  );
}
