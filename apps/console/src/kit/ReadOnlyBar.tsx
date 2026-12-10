/**
 * The thin read-only bar (#679; #687 settled item 4): one line above what cannot be changed here,
 * saying why, with the one way to change it here when there is one. It replaces the amber
 * paragraphs that sat above every editor of a resource the repository owns (F9: a notice for a
 * thing nobody is trying to change). The consequences of taking a resource over are said only in
 * the confirm, when someone asks to (POLISH-002, POLISH-013: every editor that offers a take-over
 * uses this piece and these words).
 */
import { Button } from "@volvel/ui";
import { GitBranch, Lock, Monitor, Pencil } from "lucide-react";
import type { ReactNode } from "react";
import { ask } from "../ask.tsx";
import { Code } from "./status.tsx";

/**
 * How a resource the repository owns is taken over:
 * - `kept`: a file last deployed from the repository (a model, #485). Taking it over makes a draft.
 * - `code`: defined in TypeScript in the repository. Its draft, deployed, makes it a file.
 * - `publish`: defined in code, and taken over by its next publish (an app).
 */
export type TakeOverHow = "kept" | "code" | "publish";

/** The bar: a lock, why it is read only, and what can be done about it, in one line. */
export function ReadOnlyBar({
  children,
  action,
  edge = false,
}: {
  /** Why it is read only, in one sentence. */
  children: ReactNode;
  /** The one way to change it here, when there is one. */
  action?: ReactNode;
  /** Drawn edge to edge across a workbench, with a line under it, not as a rounded strip. */
  edge?: boolean;
}) {
  return (
    <div
      role="note"
      data-read-only-bar=""
      className={`flex min-h-9 min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 bg-sunken px-3 py-1 text-meta text-ink-muted ${
        edge ? "border-line border-b" : "rounded-inner"
      }`}
    >
      <Lock aria-hidden="true" size={14} className="shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
      {action ? <span className="shrink-0">{action}</span> : null}
    </div>
  );
}

/** What the bar says of a resource the repository owns. */
export const repositoryOwnsWords = (noun: string, mayTakeOver: boolean): string =>
  mayTakeOver
    ? `Read-only. The repository owns this ${noun}; change it there, or take it over to change it here.`
    : `Read-only. The repository owns this ${noun}; change it there.`;

/** The three lines of a take-over's confirm: what you can do, who owns it, what the repository does. */
export function takeOverLines(how: TakeOverHow): { icon: ReactNode; text: ReactNode }[] {
  const icon = (Icon: typeof Pencil) => (
    <Icon aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-ink-muted" />
  );
  const named = (text: string) => <Code>{text}</Code>;
  const published = how === "publish";
  return [
    {
      icon: icon(Pencil),
      text: published
        ? "You can change it here. Your changes are kept until you publish."
        : "You can change it here. Your changes are a draft until you deploy.",
    },
    {
      icon: icon(Monitor),
      text:
        how === "kept"
          ? "Once deployed, the console owns it."
          : `Once ${published ? "published" : "deployed"}, the console owns it, as a file the console and the repository both edit.`,
    },
    {
      icon: icon(GitBranch),
      text:
        how === "kept" ? (
          <>
            Repository deploys are then refused until {named("volvel pull")} brings your change into
            the repository, or {named("--force")} takes it back.
          </>
        ) : (
          <>
            Remove its definition from the code: {named("volvel pull")} writes its file. Until then
            a repository deploy is refused, or {named("--force")} takes it back.
          </>
        ),
    },
  ];
}

/**
 * Asks before a take-over, with the three lines (board 07). `more` adds what only this kind
 * needs said. Resolves to whether the person went ahead.
 */
export function confirmTakeOver({
  name,
  how,
  more,
}: {
  /** The resource's path or name: "Take over vetbase/daily_visits?". */
  name: string;
  how: TakeOverHow;
  more?: ReactNode;
}): Promise<boolean> {
  return ask.confirm({
    title: `Take over ${name}?`,
    text: (
      <div className="flex flex-col gap-3" data-take-over-lines="">
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {takeOverLines(how).map((line, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: three fixed lines, in order
            <li key={at} className="flex gap-2 text-ink">
              {line.icon}
              <span>{line.text}</span>
            </li>
          ))}
        </ul>
        {more ? <p className="m-0 text-ink-muted">{more}</p> : null}
      </div>
    ),
    action: "Take over",
  });
}

/**
 * The bar of a resource the repository owns: read only, with Take over… for whoever may change
 * it here. `onTakeOver` runs once the confirm is answered yes.
 */
export function TakeOverBar({
  noun,
  name,
  how,
  onTakeOver,
  more,
  busy = false,
  edge = false,
}: {
  /** "model", "flow", "query". */
  noun: string;
  name: string;
  how: TakeOverHow;
  /** Left out, the person may not take it over: the bar says only where to change it. */
  onTakeOver?: (() => unknown) | undefined;
  more?: ReactNode;
  busy?: boolean;
  edge?: boolean;
}) {
  return (
    <ReadOnlyBar
      edge={edge}
      action={
        onTakeOver ? (
          <Button
            size="small"
            loading={busy}
            onClick={async () => {
              if (await confirmTakeOver({ name, how, more })) await onTakeOver();
            }}
          >
            Take over…
          </Button>
        ) : undefined
      }
    >
      {repositoryOwnsWords(noun, onTakeOver !== undefined)}
    </ReadOnlyBar>
  );
}
