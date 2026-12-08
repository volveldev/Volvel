import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * The one way an editor takes a change the assistant proposed (#266, decision 0010, 3): never
 * while the person types, never saved behind their back. The assistant only reads, then proposes;
 * the person presses **Apply**, and the open editor:
 *
 * 1. checks the parts the change touches against what the assistant read: a part the person
 *    changed since refuses it, "This flow changed since the assistant read it", and nothing of
 *    theirs is overwritten;
 * 2. turns read-only for that instant, saying so ("The assistant is applying a change…");
 * 3. lands it as one step to undo, labeled as the assistant's, which its own autosave saves;
 * 4. gives the focus back where it was.
 *
 * Each editor registers once with `useProposalApplier` (POLISH-013); the assistant's card asks
 * `openEditorFor` whether the draft is open, and `applyInEditor` to apply it. With no editor
 * open, the draft is saved on the server at Do it, with the revision check, as the editor saves.
 */

/** The kinds the assistant drafts by path (#376), each saved as its editor saves it. */
export const DRAFT_KINDS = [
  "flow",
  "script",
  "table",
  "model",
  "dashboard",
  "app",
  "interface",
  "doc",
  "query",
  "schedule",
  "trigger",
] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];
export const isDraftKind = (kind: unknown): kind is DraftKind =>
  (DRAFT_KINDS as readonly unknown[]).includes(kind);

/** A change to a draft, as the assistant's draft tool writes it on the card (the action's `diff`). */
export interface DraftProposal {
  kind: DraftKind;
  path: string;
  file: string;
  before: string;
  after: string;
  beforeLabel: string;
  afterLabel: string;
  base: { revision: number | null; create: boolean };
  /** The parts the change touches: `nodes/<step>`, `columns/<name>`, or a key of the body. */
  parts: string[];
  body: { before: Record<string, unknown> | null; after: Record<string, unknown> };
  link: string;
  /** What the draft does outside once deployed: a schedule that starts runs, a public address (#376). */
  reaches?: string[];
  /** For a model (#409): how it writes, what its SQL reads, what reads its table, what is wrong. */
  model?: {
    writeMode: "replace" | "append" | "merge" | "history";
    mergeKey?: string[];
    inputs: string[];
    readers: { kind: string; path: string; how?: string; draft?: boolean }[];
    problems: string[];
    /** For an incremental model: the column it reads new rows by (#531, decision 0019). */
    incremental?: { by: string; lookback?: string | number };
    /** For a partitioned model: its table's partitions, and how much is kept (#531, decision 0021). */
    partition?: { grain: string; keep?: string };
    /**
     * For an extract: the data source's table it copies (#531, decision 0018), and what the deploy
     * review says of its types, as the extract editor lists it (#601).
     */
    extract?: { source: string; table: string; notes?: string[] };
    /** For a code model: the connections and data sources its code uses (#531, decision 0017). */
    code?: { connections: string[]; sources: string[] };
  };
}

/** What applying a proposal in an open editor came to. */
export type Applied =
  | { applied: true }
  | { applied: false; reason: "changed" | "not_open" | "read_only"; words: string };

/** What each kind is called, in "This flow changed since the assistant read it." */
const NOUNS: Record<DraftKind, string> = {
  flow: "flow",
  script: "script",
  table: "table",
  model: "model",
  dashboard: "dashboard",
  app: "app",
  interface: "app",
  doc: "page",
  query: "query",
  schedule: "schedule",
  trigger: "trigger",
};

/** What a person is told while a change is applied, and after it is refused. */
export const APPLYING_WORDS = "The assistant is applying a change…";
export const changedWords = (kind: DraftProposal["kind"]) =>
  `This ${NOUNS[kind]} changed since the assistant read it. Ask again to have it propose the change from what is there now.`;
/** The label of the step to undo that an applied change makes. */
export const APPLIED_LABEL = "the assistant's change";

/** JSON with its keys in order, so that two equal values read the same however they were built. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** The value at a part: `nodes/start` is `body.nodes.start`, `edges` is `body.edges`, `widgets` is `body.widgets`. */
function partOf(body: Record<string, unknown> | null, part: string): unknown {
  const [head = "", ...rest] = part.split("/");
  const top = body?.[head];
  if (rest.length === 0) return top;
  return (top as Record<string, unknown> | undefined)?.[rest.join("/")];
}

function withPart(
  body: Record<string, unknown>,
  part: string,
  value: unknown,
): Record<string, unknown> {
  const [head = "", ...rest] = part.split("/");
  if (rest.length === 0) {
    const { [head]: _gone, ...others } = body;
    return value === undefined ? others : { ...others, [head]: value };
  }
  const key = rest.join("/");
  const { [key]: _gone, ...inner } = (body[head] ?? {}) as Record<string, unknown>;
  return { ...body, [head]: value === undefined ? inner : { ...inner, [key]: value } };
}

/**
 * The editor's body with the proposal's parts laid on it, or the refusal when the person changed
 * one of those parts since the assistant read it. Parts it does not touch are the person's, as
 * they are now: their typing elsewhere is kept.
 */
export function mergeProposal(
  current: Record<string, unknown>,
  proposal: Pick<DraftProposal, "kind" | "parts" | "body">,
): { ok: true; body: Record<string, unknown> } | { ok: false; words: string } {
  for (const part of proposal.parts) {
    if (stable(partOf(current, part)) !== stable(partOf(proposal.body.before, part))) {
      return { ok: false, words: changedWords(proposal.kind) };
    }
  }
  let body = current;
  for (const part of proposal.parts) body = withPart(body, part, partOf(proposal.body.after, part));
  return { ok: true, body };
}

/** An open editor's way in: what it holds now, and how it takes a change as one step to undo. */
interface Applier {
  kind: DraftProposal["kind"];
  path: string;
  apply: (proposal: DraftProposal) => Promise<Applied>;
}

const open = new Set<Applier>();
/** Told when an editor opens or closes, so a card offers Apply while one is open (#276). */
const watchers = new Set<() => void>();
let opened = 0;
const changed = () => {
  opened += 1;
  for (const watcher of watchers) watcher();
};

/** Whether the draft is open in an editor in this tab, which then takes the change by Apply. */
export const openEditorFor = (kind: DraftKind, path: string): boolean =>
  [...open].some((one) => one.kind === kind && one.path === path);

/** `openEditorFor`, kept current as editors open and close: the card's Apply follows it. */
export function useEditorOpenFor(kind: string | undefined, path: string | undefined): boolean {
  useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      return () => {
        watchers.delete(watcher);
      };
    },
    () => opened,
    () => opened,
  );
  return isDraftKind(kind) && path !== undefined && openEditorFor(kind, path);
}

/** Applies a proposal in the editor that has its draft open, or says why it was not. */
export async function applyInEditor(proposal: DraftProposal): Promise<Applied> {
  const editor = [...open].find((one) => one.kind === proposal.kind && one.path === proposal.path);
  if (!editor) {
    return {
      applied: false,
      reason: "not_open",
      words: `The ${NOUNS[proposal.kind]} is not open in its editor any more.`,
    };
  }
  return editor.apply(proposal);
}

/**
 * Registers an open editor to take the assistant's proposals for its draft. `read` gives the body
 * as it is on screen now; `write` lays a body on the editor as one step to undo, labeled
 * `APPLIED_LABEL`, after which its autosave saves it. `applying` is true for the instant of
 * applying: the editor is read-only and draws `ApplyingNotice`.
 */
export function useProposalApplier(options: {
  kind: DraftProposal["kind"];
  /** The draft's path, or nothing while the editor holds something not yet saved. */
  path: string | undefined;
  read: () => Record<string, unknown>;
  /** May be async (a table saves at once); a refusal it throws is the card's to say. */
  write: (body: Record<string, unknown>) => void | Promise<void>;
  /** The person may not change it here: a flow drafted for removal, or no permission. */
  readOnly?: boolean;
}): { applying: boolean } {
  const [applying, setApplying] = useState(false);
  const latest = useRef(options);
  latest.current = options;
  const { kind, path } = options;
  useEffect(() => {
    if (!path) return;
    const applier: Applier = {
      kind,
      path,
      apply: async (proposal) => {
        const now = latest.current;
        if (now.readOnly) {
          return {
            applied: false,
            reason: "read_only",
            words: `This ${NOUNS[kind]} cannot be changed here.`,
          };
        }
        const merged = mergeProposal(now.read(), proposal);
        if (!merged.ok) return { applied: false, reason: "changed", words: merged.words };
        const focused = document.activeElement as HTMLElement | null;
        setApplying(true);
        try {
          await now.write(merged.body);
          // One frame read-only, so the change is seen to land and is never typed over.
          await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
        } catch (error) {
          // A save that is refused (the draft moved on): nothing was applied.
          return {
            applied: false,
            reason: "changed",
            words:
              `The change could not be saved. ${error instanceof Error ? error.message : ""}`.trim(),
          };
        } finally {
          setApplying(false);
          if (focused?.isConnected) focused.focus();
        }
        return { applied: true };
      },
    };
    open.add(applier);
    changed();
    return () => {
      open.delete(applier);
      changed();
    };
  }, [kind, path]);
  return { applying };
}

/**
 * What an editor shows while a change is applied: over the editor, taking no clicks, and said to
 * screen readers.
 */
export function ApplyingNotice({ applying }: { applying: boolean }) {
  return (
    <>
      <span role="status" aria-live="polite" className="sr-only">
        {applying ? APPLYING_WORDS : ""}
      </span>
      {applying ? (
        <div
          aria-hidden="true"
          data-testid="assistant-applying"
          className="absolute inset-0 layer-sticky flex items-center justify-center bg-surface/60"
        >
          <p className="m-0 rounded-md border border-line bg-raised px-3 py-2 text-meta shadow-overlay">
            {APPLYING_WORDS}
          </p>
        </div>
      ) : null}
    </>
  );
}
