import { Button, Dialog, Notice, SelectField, TextField } from "@volvel/ui";
import { FolderInput } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { api, useLoad } from "../api.ts";
import { failureText, notify } from "../ask.tsx";
import { navigate, useUrlParam } from "../router.tsx";
import { CheckResult, useCheck } from "./Check.tsx";
import { repositoryMoveWords } from "./folderMoves.ts";
import { ErrorState } from "./LoadState.tsx";
import { kindName } from "./objects.tsx";
import { Mono } from "./status.tsx";

/*
 * Move and Rename of a folder (decision 0031 §8, #765): one dialog for both. It asks for the new
 * path, with a picker of the workspace's folders, and shows what the move does before anything is
 * saved: what moves, by kind; what outside the folder is rewritten; what is beside the folder and
 * stays; what the repository's code is to change; and what is in the way. Its one filled button
 * says how many resources move. The move is one batch of drafts, deployed as one.
 *
 * It is the one place a folder is moved from. It opens from a pipeline's ⋯ (Rename, Move), and
 * from every folder's ⋯ through the shared folder actions (`FolderActions.tsx`, #766): on the
 * folder page and in each kind screen's folder tree (#764).
 */

export interface MovePlace {
  where: string;
  from: string;
  to: string;
}

export interface MoveReview {
  from: string;
  to: string;
  moves: {
    kind: string;
    key: string;
    path: string;
    to: string;
    title: string | null;
    ownership: "ui" | "code";
    file: string | null;
    places: MovePlace[];
  }[];
  kinds: Record<string, number>;
  rewrites: {
    kind: string;
    path: string;
    title: string | null;
    ownership: "ui" | "code";
    file: string | null;
    places: MovePlace[];
  }[];
  code: {
    kind: string;
    path: string;
    to: string;
    key: string;
    file: string | null;
    code: boolean;
    moveTo: string | null;
    write: string;
  }[];
  lines: { file: string; line: number; text: string; from: string; to: string }[];
  moreLines: number;
  beside: { kind: string; path: string; title: string | null }[];
  blocked: { path: string; kind: string; reason: string }[];
  changes: number;
  limit: number;
  problem: string | null;
}

interface FolderRow {
  path: string;
  title: string | null;
}

/** The path a folder's parts are written in. */
const FOLDER_PATH = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;

const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** "1 resource", "11 resources". */
export const resourcesWord = (n: number) => `${n} ${n === 1 ? "resource" : "resources"}`;

/** "6 scripts, 1 flow and 1 event", in the order of the most first. */
export function kindsSentence(kinds: Record<string, number>): string {
  const parts = Object.entries(kinds)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([kind, n]) => {
      const name = kindName(kind).toLowerCase();
      return `${n} ${n === 1 ? name : name.endsWith("y") ? `${name.slice(0, -1)}ies` : `${name}s`}`;
    });
  return parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** Why a new path cannot be used, before the server is asked. */
export function pathProblem(from: string, to: string): string | undefined {
  if (to === "") return "Write a name.";
  if (!FOLDER_PATH.test(to)) return "Use lowercase letters, digits, - and _, with / between parts.";
  if (to === from) return undefined;
  if (to.startsWith(`${from}/`)) return "A folder cannot go inside itself.";
  if (nameOf(to) === "folder") return '"folder" is the name of a folder\'s own file.';
  return undefined;
}

/** The value of the picker for the top of the workspace. */
const TOP = "~top";

/**
 * The dialog that moves or renames a folder. `from` is the folder; without it, the dialog first
 * asks which folder to move. `onMoved` is told the new path once the drafts are saved: the place
 * that opened it goes there.
 */
export function MoveFolder({
  open,
  root,
  link,
  from: given,
  mode = "move",
  onClose,
  onMoved,
}: {
  open: boolean;
  /** The workspace's API root. */
  root: string;
  /** The workspace's console address. */
  link: string;
  from?: string | undefined;
  /** What the title says: Move, Rename, or both, as a folder's ⋯ offers it (#859). */
  mode?: "move" | "rename" | "both";
  onClose: () => void;
  onMoved?: ((to: string) => void) | undefined;
}) {
  const folders = useLoad<{ items: FolderRow[] }>(open ? `${root}/folders?drafts=true` : null);
  // The folder and the new path are kept in the address, so a reload keeps the review open.
  const [kept, keep] = useUrlParam("moveTo");
  const [keptFrom, keepFrom] = useUrlParam("moveFrom");
  const [picked, setPicked] = useState(given ?? keptFrom ?? "");
  const from = given ?? picked;
  const start = kept !== undefined && from !== "" ? kept : from;
  const [parent, setParent] = useState(parentOf(start));
  const [name, setName] = useState(nameOf(start));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  // Another folder to move starts where it is: set at once, so nothing typed after is undone.
  const pick = (path: string) => {
    setPicked(path);
    setParent(parentOf(path));
    setName(nameOf(path));
    setFailed(undefined);
  };

  const to = parent === "" ? name.trim() : `${parent}/${name.trim()}`;
  useEffect(() => {
    if (!open) return;
    keep(from !== "" && to !== from ? to : undefined);
    if (given === undefined) keepFrom(from === "" ? undefined : from);
  }, [open, from, to, given, keep, keepFrom]);
  const close = () => {
    keep(undefined);
    keepFrom(undefined);
    // Opened again, it asks which folder again.
    if (given === undefined) pick("");
    onClose();
  };
  const problem = from === "" ? undefined : pathProblem(from, to);
  // Asked once typing stops, so each key is not a request.
  const [asked, setAsked] = useState<string>();
  useEffect(() => {
    if (!open || from === "" || problem || to === from) {
      setAsked(undefined);
      return;
    }
    const wait = setTimeout(() => setAsked(to), 300);
    return () => clearTimeout(wait);
  }, [open, from, to, problem]);
  const review = useCheck<MoveReview>(
    asked !== undefined && asked === to
      ? `${root}/move-effects/${from}?to=${encodeURIComponent(asked)}`
      : null,
  );
  const answer = review.answer;
  const count = answer?.moves.length ?? 0;
  const ready =
    answer !== undefined && answer.problem === null && count > 0 && !busy && to === answer.to;

  const go = async () => {
    if (!ready) return;
    setBusy(true);
    setFailed(undefined);
    try {
      await api.post(`${root}/drafts/batch`, { move: { from, to } });
      notify.success(
        `Moved ${resourcesWord(count)} from ${from} to ${to} in drafts. Deploy the drafts to make the move.`,
        { action: { label: "Open Deploy", onClick: () => navigate(`${link}/release`) } },
      );
      close();
      onMoved?.(to);
    } catch (caught) {
      setFailed(failureText(caught));
      void review.retry();
    } finally {
      setBusy(false);
    }
  };

  const options = [
    { value: TOP, label: "The top of the workspace" },
    ...(folders.data?.items ?? [])
      .filter((one) => one.path !== from && !one.path.startsWith(`${from}/`))
      .map((one) => ({
        value: one.path,
        label: one.title ? `${one.title} (${one.path})` : one.path,
      })),
  ];
  // A parent typed or kept that the tree does not list (a folder made by this move) is still offered.
  if (parent !== "" && !options.some((one) => one.value === parent)) {
    options.push({ value: parent, label: parent });
  }
  const label = mode === "rename" ? "Rename" : mode === "both" ? "Move or rename" : "Move";
  return (
    <Dialog
      open={open}
      onClose={close}
      icon={<FolderInput aria-hidden="true" size={20} />}
      title={from ? `${label} ${from}` : "Move a folder"}
      description="Everything in the folder moves with it, and keeps its key and history. The old paths keep working for 90 days. The move is saved as drafts. Nothing changes until you deploy them."
      size="wide"
      footer={
        <span className="flex flex-wrap justify-end gap-2">
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!ready}
            onClick={() => void go()}
            data-testid="move-folder-go"
          >
            {count > 0 && to === answer?.to ? `Move ${resourcesWord(count)}` : "Move"}
          </Button>
        </span>
      }
    >
      <div className="flex flex-col gap-4" data-testid="move-folder">
        {given === undefined ? (
          <SelectField
            name="move-folder-from"
            label="Folder to move"
            value={picked}
            options={[
              { value: "", label: "Select a folder" },
              ...(folders.data?.items ?? []).map((one) => ({
                value: one.path,
                label: one.title ? `${one.title} (${one.path})` : one.path,
              })),
            ]}
            onChange={pick}
          />
        ) : null}
        {from !== "" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              name="move-folder-parent"
              label="Put it in"
              value={parent === "" ? TOP : parent}
              options={options}
              onChange={(value) => setParent(value === TOP ? "" : value)}
            />
            <TextField
              name="move-folder-name"
              label="Name"
              value={name}
              onChange={setName}
              {...(problem ? { error: problem } : {})}
            />
          </div>
        ) : null}
        {from !== "" && !problem ? (
          <p className="m-0 text-body-sm text-ink-muted">
            New path: <Mono>{to}</Mono>
          </p>
        ) : null}
        {failed ? <Notice tone="danger">{failed}</Notice> : null}
        {from === "" || problem || to === from ? null : review.error ? (
          <ErrorState
            error={review.error}
            what="what the move changes"
            onRetry={() => void review.retry()}
          />
        ) : (
          <CheckResult
            checking={review.checking || asked !== to}
            words="Checking what the move changes…"
            said={
              answer && answer.problem === null
                ? `${resourcesWord(count)} move: ${kindsSentence(answer.kinds)}.`
                : undefined
            }
          >
            {(answer ?? review.last) ? (
              <MoveReviewList review={(answer ?? review.last) as MoveReview} />
            ) : null}
          </CheckResult>
        )}
      </div>
    </Dialog>
  );
}

/** A list that shows its first few lines, and the rest on request. */
function Some<T>({
  items,
  render,
  first = 6,
  what,
}: {
  items: T[];
  render: (item: T, index: number) => ReactNode;
  first?: number;
  what: string;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, first);
  return (
    <>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">{shown.map(render)}</ul>
      {items.length > first ? (
        <Button size="small" variant="quiet" onClick={() => setAll(!all)}>
          {all ? `Show the first ${first}` : `Show all ${items.length} ${what}`}
        </Button>
      ) : null}
    </>
  );
}

const sectionClass =
  "flex flex-col gap-2 border-t border-line border-solid border-x-0 border-b-0 pt-3";

/** What the move does, in the order a person decides by: what stops it, what moves, what else. */
export function MoveReviewList({ review }: { review: MoveReview }) {
  const kinds = kindsSentence(review.kinds);
  // Outside the folder, defined in the repository's code: the paths they name change (#830).
  const codeRewrites = review.rewrites.filter((one) => one.ownership === "code");
  return (
    <div className="flex min-w-0 flex-col gap-3 text-body-sm" data-testid="move-review">
      {review.problem ? (
        <Notice tone={review.blocked.length > 0 ? "attention" : "danger"}>{review.problem}</Notice>
      ) : null}
      {review.blocked.length > 1 ? (
        <ul className="m-0 flex flex-col gap-1 ps-5">
          {review.blocked.map((one) => (
            <li key={`${one.path}:${one.reason}`}>{one.reason}</li>
          ))}
        </ul>
      ) : null}
      {review.moves.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="m-0 text-body font-medium">
            {resourcesWord(review.moves.length)} move{kinds ? `: ${kinds}` : ""}
          </h3>
          <Some
            items={review.moves}
            what="resources"
            render={(one) => (
              <li key={one.key} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="text-ink-muted">{kindName(one.kind)}</span>
                <Mono>{one.path}</Mono>
                <span aria-hidden="true">→</span>
                <span className="sr-only">moves to</span>
                <Mono>{one.to}</Mono>
                {one.ownership === "code" ? (
                  <span className="text-meta text-ink-muted">defined in the repository</span>
                ) : null}
              </li>
            )}
          />
        </section>
      ) : null}
      {review.beside.length > 0 ? (
        <section className={sectionClass}>
          {review.beside.map((one) => (
            <p key={one.path} className="m-0 text-ink-muted">
              The {kindName(one.kind).toLowerCase()} <Mono>{one.path}</Mono> is beside this folder,
              not in it. It keeps its path.
            </p>
          ))}
        </section>
      ) : null}
      {review.rewrites.length > 0 ? (
        <section className={sectionClass}>
          <h3 className="m-0 text-body font-medium">
            {review.rewrites.length === 1
              ? "1 resource outside the folder names what moves. It is saved as a draft with the new path:"
              : `${review.rewrites.length} resources outside the folder name what moves. Each is saved as a draft with the new path:`}
          </h3>
          <Some
            items={review.rewrites}
            what="resources"
            render={(one) => (
              <li key={one.path} className="flex min-w-0 flex-col">
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-ink-muted">{kindName(one.kind)}</span>
                  <Mono>{one.path}</Mono>
                  {one.ownership === "code" ? (
                    <span className="text-meta text-ink-muted">defined in the repository</span>
                  ) : null}
                </span>
                <span className="text-meta text-ink-muted">
                  {one.places
                    .slice(0, 3)
                    .map((place) => `${place.where}: ${place.from} → ${place.to}`)
                    .join("; ")}
                  {one.places.length > 3 ? `, and ${one.places.length - 3} more` : ""}
                </span>
              </li>
            )}
          />
        </section>
      ) : null}
      {review.code.length > 0 || codeRewrites.length > 0 || review.lines.length > 0 ? (
        <section className={sectionClass}>
          <h3 className="m-0 text-body font-medium">Change the repository's code</h3>
          {review.code.length > 0 ? (
            <p className="m-0 text-ink-muted">
              {repositoryMoveWords(review.code.length, true)} The console cannot change code.
            </p>
          ) : null}
          {review.code.length > 0 ? (
            <Some
              items={review.code}
              what="resources"
              render={(one) => (
                <li key={one.key} className="flex min-w-0 flex-col">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-ink-muted">{kindName(one.kind)}</span>
                    <Mono>{one.path}</Mono>
                    {one.file ? (
                      <span className="text-meta text-ink-muted">in {one.file}</span>
                    ) : null}
                  </span>
                  <span className="text-meta">
                    {one.moveTo ? (
                      <>
                        Move the file to <Mono>{one.moveTo}</Mono>, and write{" "}
                        <Mono>{one.write}</Mono>
                      </>
                    ) : (
                      <>
                        Write <Mono>{one.write}</Mono>
                      </>
                    )}
                  </span>
                </li>
              )}
            />
          ) : null}
          {codeRewrites.length > 0 ? (
            <>
              <p className="m-0 text-ink-muted" data-code-rewrites="">
                {repositoryMoveWords(codeRewrites.length, false)}
              </p>
              <Some
                items={codeRewrites}
                what="resources"
                render={(one) => (
                  <li key={one.path} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <span className="text-ink-muted">{kindName(one.kind)}</span>
                    <Mono>{one.path}</Mono>
                    {one.file ? (
                      <span className="text-meta text-ink-muted">in {one.file}</span>
                    ) : null}
                  </li>
                )}
              />
            </>
          ) : null}
          {review.lines.length > 0 ? (
            <>
              <p className="m-0 text-ink-muted">
                These lines of code say an old path. They keep working while the old paths answer,
                for 90 days. <Mono>volvel pull</Mono> lists them again after the move:
              </p>
              <Some
                items={review.lines}
                what="lines"
                render={(one) => (
                  <li key={`${one.file}:${one.line}:${one.from}`} className="flex min-w-0 flex-col">
                    <Mono>
                      {one.file}:{one.line}
                    </Mono>
                    <span className="text-meta text-ink-muted">
                      {one.from} → {one.to}
                    </span>
                  </li>
                )}
              />
              {review.moreLines > 0 ? (
                <p className="m-0 text-meta text-ink-muted">
                  And {review.moreLines} more. <Mono>volvel pull</Mono> lists them all.
                </p>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}
      {review.problem === null && review.moves.length > 0 ? (
        <p className="m-0 text-meta text-ink-muted">
          {review.changes === 1 ? "1 draft is saved" : `${review.changes} drafts are saved`}. One
          move saves at most {review.limit}.
        </p>
      ) : null}
    </div>
  );
}
