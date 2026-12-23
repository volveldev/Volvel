import { Button, Notice, SelectAll, selectionState, TextField } from "@volvel/ui";
import { ArrowRight, History, Rocket, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, askForAccess, useLoad } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { type BatchAnswer, inSlices, useBatch } from "../kit/BatchResult.tsx";
import { MayNotRead, permissionTo, useKnown, useNeeds } from "../kit/Can.tsx";
import { ChangeList } from "../kit/ChangeList.tsx";
import { CheckResult, useCheck } from "../kit/Check.tsx";
import { CodeWords } from "../kit/CodeWords.tsx";
import { Current } from "../kit/current.ts";
import { DraftHistory } from "../kit/DraftHistory.tsx";
import { type FolderDeleteGroup, groupFolderDeletes } from "../kit/folderDelete.ts";
import { type FolderMoveGroup, groupFolderMoves, repositoryMoveWords } from "../kit/folderMoves.ts";
import { ago } from "../kit/format.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import {
  EmptyCanvas,
  HistoryRow,
  KeyValues,
  PageHeader,
  Panel,
  SectionLabel,
  Stepper,
} from "../kit/layout.tsx";
import { Junction } from "../kit/motifs.tsx";
import { kindName, objectHref } from "../kit/objects.tsx";
import { RefusalList } from "../kit/RefusalList.tsx";
import { RetiredData } from "../kit/RetiredData.tsx";
import { SplitPane } from "../kit/SplitPane.tsx";
import { EnvTag, Mono, StatePill, Tag } from "../kit/status.tsx";
import { Truncate } from "../kit/Truncate.tsx";
import { type ModelReview, ModelReviewList } from "../pipelines/ModelReview.tsx";
import { Link, navigate, useUrlParam } from "../router.tsx";
import { DriftView } from "./Drift.tsx";
import { DeployVersion } from "./Execution.tsx";
import { type PromotionRequest, RequestPromotion } from "./Promotion.tsx";
import { breakingOf, PromotionConfirm, sentence } from "./PromotionConfirm.tsx";

interface Workspace {
  id: string;
  name: string;
  type: "production" | "dev";
  linkedWorkspaceId: string | null;
}

interface DraftRow {
  path: string;
  kind: string;
  deleted: boolean;
  change: "create" | "update" | "delete" | "take_over" | "rename";
  /** The path the resource has now, when the draft renames it. */
  renamedFrom?: string;
  /**
   * A folder's move of a resource the repository defines: it stays the repository's. With
   * `renamedFrom` it moves; without, it is outside the folder and names what moves.
   */
  keptInRepository?: boolean;
  updatedAt: string;
  about?: string[];
}

interface DeployWarning {
  path: string;
  message: string;
  /** It is not set up in this workspace: a run that reaches it fails until it is. */
  notSetUp?: true;
}

interface Summary {
  created: number;
  updated: number;
  deleted: number;
  data: string[];
  /** Resources whose path changed and that are still the same resource. */
  renamed?: number;
  changes: { change: string; kind: string; path: string; from?: string }[];
  warnings?: DeployWarning[];
  /** Changes to a name something outside calls: an agent's tool. */
  breaking?: { path: string; message: string }[];
  /** Data the deploy takes out of use and keeps: a retired table's rows, a retired column's values. */
  cautions?: { path: string; message: string }[];
  /** What the deploy does to each model's derived table, and what reads it (#407). */
  models?: ModelReview[];
}

/** A draft saved more than a day ago: likely not part of what is being released now. */
export const isOld = (row: { updatedAt: string }, now = Date.now()) =>
  now - new Date(row.updatedAt).getTime() > 86_400_000;

interface Refusal {
  code: string;
  detail: string;
  errors: { path: string; message: string }[];
}

interface Ledger {
  id: string;
  bundleId: string;
  bundleVersion: number;
  message?: string | null;
  createdBy?: string;
  createdAt: string;
  promotedFromWorkspaceId: string | null;
  runningIn?: { id: string; name: string; type: string }[];
  summary: { created?: number; updated?: number; deleted?: number };
}

export interface PromotionPreview {
  target: { id: string; name: string; type: Workspace["type"] };
  bundle: { digest: string; version: number };
  possible: boolean;
  refusal: Refusal | null;
  summary: Summary | null;
  tried: { runs: number; failed: number; flowRuns: number; flowRunsFailed: number };
  triggers: number;
  /** Whether the one looking may promote. One who may not can ask. */
  canPromote?: boolean;
  request?: PromotionRequest | null;
}

const CHANGE_TAG: Record<DraftRow["change"], [string, "draft" | "live" | "danger" | "repository"]> =
  {
    create: ["New", "live"],
    update: ["Changed", "draft"],
    delete: ["Removed", "danger"],
    take_over: ["Takes over from code", "repository"],
    rename: ["Renamed", "draft"],
  };

/** A section's heading: the kind's name, in the plural. */
const kindHeading = (kind: string) => {
  if (kind === "interface") return "Apps";
  const name = kindName(kind);
  return name.endsWith("y") ? `${name.slice(0, -1)}ies` : `${name}s`;
};

/** "1 draft", "3 drafts". */
const draftsWord = (n: number) => `${n} draft${n === 1 ? "" : "s"}`;

/** The Deploy button's words, the same in the panel and in the page's actions (#751). */
const deployWords = (count: number, chosen: boolean) =>
  chosen
    ? `Deploy ${count} selected ${count === 1 ? "draft" : "drafts"}`
    : `Deploy ${count} ${count === 1 ? "change" : "changes"}`;

/**
 * What deleting one draft does, said before it is done (#750): the resource goes back to its
 * deployed version, or, never deployed, is not created. The server keeps the draft in its history.
 */
export const deleteDraftText = (row: Pick<DraftRow, "path" | "change" | "renamedFrom">) =>
  `${
    row.change === "create"
      ? `${row.path} has no deployed version, so it is not created.`
      : row.change === "delete"
        ? `${row.path} is not removed: it stays as it is deployed.`
        : row.change === "rename" && row.renamedFrom
          ? `${row.renamedFrom} keeps its path and goes back to its deployed version.`
          : `${row.path} goes back to its deployed version.`
  } A copy of the draft stays in its history.`;

/**
 * What deleting the drafts of a folder's move does, said before it is done: every draft of the
 * move goes, and the drafts that rewrote what names a moved path, so no half of a move is left.
 */
export const moveDeleteText = (move: { from: string; to: string; rows: unknown[] }) =>
  `This deletes the ${move.rows.length} drafts that move ${move.from} to ${move.to}, and the drafts the move saved to change what names them. Each resource keeps its deployed path. A copy of each draft stays in its history.`;

/** What deleting the drafts of a folder's deletion does, said before it is done (#766). */
export const folderDeleteText = (group: { folder: string; rows: unknown[] }) =>
  `This deletes the ${group.rows.length} drafts that delete ${group.folder} and everything in it. Each resource stays as it is deployed. A copy of each draft stays in its history.`;

export type ReleaseStep = "review" | "deploy" | "promote";

/**
 * Releasing what was made here: review the drafts and deploy them to this dev
 * workspace, then promote what runs here to production. Two different acts,
 * with production's always the amber one.
 */
export function Release({
  base,
  root,
  link,
  workspace,
  step: initial,
  reload,
}: {
  base: string;
  root: string;
  link: string;
  workspace: Workspace;
  step: ReleaseStep;
  reload: () => void;
}) {
  // The step is in the address: a link, a reload or Back lands on the same one.
  const [asked, setStep] = useUrlParam<ReleaseStep>(
    "step",
    workspace.type === "production" ? "deploy" : initial,
    { push: true },
  );
  const drafts = useLoad<{ items: DraftRow[] }>(workspace.type === "dev" ? `${root}/drafts` : null);
  const workspaces = useLoad<{ items: Workspace[] }>(`${base}/workspaces`);
  const target = workspaces.data?.items.find((one) => one.id === workspace.linkedWorkspaceId);
  // The check of every draft needs `deployment:read`, and `resource:read` shows drafts of every kind.
  const known = useKnown(root, ["deployment:read", "resource:read"]);
  const count = drafts.data?.items.length ?? 0;
  // The server leaves out the drafts the person may not see: a count of none is said only to one
  // who sees them all.
  const counted = drafts.data && (count > 0 || known("resource:read"));

  const steps =
    workspace.type === "production"
      ? [{ key: "deploy", label: "What runs here", detail: "Versions and roll back" }]
      : [
          {
            key: "review",
            label: "Review draft",
            detail: counted ? `${count} change${count === 1 ? "" : "s"}` : "What a deploy changes",
          },
          { key: "deploy", label: "Deploy to dev", detail: workspace.name },
          ...(workspace.linkedWorkspaceId
            ? [{ key: "promote", label: "Promote", detail: target?.name ?? "Linked workspace" }]
            : []),
        ];

  // An address can name a step this workspace does not have (review in production, promote with
  // nowhere to promote to): it opens the first one that there is.
  const step = steps.some((one) => one.key === asked) ? asked : (steps[0]?.key as ReleaseStep);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow={workspace.type === "production" ? "Versions" : "Deploy"}
        title={workspace.type === "production" ? "Versions" : "Deploy"}
        description={
          workspace.type === "production"
            ? "What runs here, and what ran before. Rolling back deploys an earlier version; promotion from the dev workspace is how changes arrive."
            : "Drafts become a version of this dev workspace when deployed. A version reaches production only when it is promoted, and that is a separate, deliberate step."
        }
        meta={<EnvTag type={workspace.type} />}
      />
      {steps.length > 1 ? (
        <Panel className="px-3 py-2">
          <Stepper steps={steps} current={step} onChoose={(key) => setStep(key as ReleaseStep)} />
        </Panel>
      ) : null}
      {step === "review" ? (
        <ReviewStep
          root={root}
          link={link}
          drafts={drafts.data?.items}
          known={known}
          error={drafts.error?.message}
          reload={drafts.reload}
          onDeployed={(text) => {
            drafts.reload();
            reload();
            setStep("deploy");
            notify.success(
              text,
              target
                ? {
                    action: {
                      label: `Promote to ${target.name}`,
                      onClick: () => setStep("promote"),
                    },
                  }
                : undefined,
            );
          }}
        />
      ) : step === "deploy" ? (
        <LedgerStep root={root} workspace={workspace} />
      ) : target ? (
        <PromoteStep
          root={root}
          link={link}
          workspace={workspace}
          target={target}
          onStale={() => {
            reload();
            workspaces.reload();
            drafts.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function ReviewStep({
  root,
  link,
  drafts,
  known,
  error,
  reload,
  onDeployed,
}: {
  root: string;
  link: string;
  drafts: DraftRow[] | undefined;
  /** Whether the person holds a permission here; undefined while that is not known. */
  known: ReturnType<typeof useKnown>;
  error: string | undefined;
  reload: () => void;
  onDeployed: (said: string) => void;
}) {
  // Drafts checked to deploy, or delete, without the rest. None checked means all of them.
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const picked = (drafts ?? []).filter((row) => chosen.has(row.path)).map((row) => row.path);
  const count = picked.length > 0 ? picked.length : (drafts?.length ?? 0);
  const only = picked.length > 0 ? `?paths=${picked.map(encodeURIComponent).join(",")}` : "";
  // Without `deployment:read`, the server still checks drafts that are named, for one who may
  // write them.
  const mayCheckAll = known("deployment:read");
  const mayCheck = picked.length > 0 || mayCheckAll;
  // The check follows the choice: an answer for the drafts chosen before is never this one's (#726).
  const preview = useCheck<{ possible: boolean; refusal: Refusal | null; summary: Summary | null }>(
    count > 0 && mayCheck ? `${root}/changes/preview${only}` : null,
  );
  const verdict = preview.answer ?? preview.last;
  const batch = useBatch();
  // The folders as deployed and as the drafts will make them: a folder that is in the first and
  // not the second, with deletion drafts in it, is deleted whole, and shown as one group (#766).
  // Not asked for with no draft to group: also of someone who may not read them.
  const group = drafts !== undefined && drafts.length > 0;
  const treeNow = useLoad<{ items: { path: string }[] }>(
    group ? `${root}/folders?drafts=true` : null,
  );
  const treeThen = useLoad<{ items: { path: string }[] }>(group ? `${root}/folders` : null);
  /** Deploys the chosen drafts, or every draft when none is chosen. */
  const deployNow = async () => {
    if (!preview.answer?.possible || busy) return;
    setBusy(true);
    try {
      const result = await api.post<{ bundleVersion: number; applied: string[] }>(
        `${root}/changes/deploy`,
        { ...(message ? { message } : {}), ...(picked.length > 0 ? { paths: picked } : {}) },
      );
      setMessage("");
      setChosen(new Set());
      // A folder's move deploys many at once: the toast names a few, and counts the rest.
      const named =
        result.applied.length > 6
          ? `${result.applied.slice(0, 5).join(", ")} and ${result.applied.length - 5} more`
          : result.applied.join(", ");
      onDeployed(`Deployed as version ${result.bundleVersion}: ${named}.`);
    } catch (caught) {
      notify.error(caught);
      void preview.retry();
    } finally {
      setBusy(false);
    }
  };
  const deleteChosen = async () => {
    const sure = await ask.confirm({
      title: `Delete ${draftsWord(picked.length)}?`,
      text: `${picked.slice(0, 3).join(", ")}${picked.length > 3 ? ` and ${picked.length - 3} more` : ""}. Each goes back to its deployed version${(drafts ?? []).some((row) => chosen.has(row.path) && row.change === "create") ? ", and a new one is not created" : ""}. A copy of each draft stays in its history.`,
      action: `Delete ${draftsWord(picked.length)}`,
      danger: true,
    });
    if (!sure) return;
    const send = (some: string[]) =>
      inSlices(some, (slice) =>
        api.post<BatchAnswer>(`${root}/drafts/batch-discard`, { paths: slice }),
      );
    await batch.run(() => send(picked), {
      title: "Deleting drafts",
      done: (n) => `${draftsWord(n)} deleted.`,
      retry: send,
    });
    setChosen(new Set());
    reload();
    void preview.retry();
  };
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string>();
  /** Chooses, or stops choosing, some drafts, and leaves the rest as they are. */
  const choose = (paths: string[], on: boolean) => {
    const next = new Set(chosen);
    for (const path of paths) {
      if (on) next.add(path);
      else next.delete(path);
    }
    setChosen(next);
  };

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!drafts) return <Loading />;
  const seesAll = known("resource:read");
  if (drafts.length === 0)
    return seesAll === undefined ? (
      <Loading />
    ) : (
      <div className="flex flex-col gap-3">
        {seesAll ? (
          <EmptyCanvas
            title="Nothing waiting to be deployed"
            text="Save a flow, a script or an app in this workspace and it appears here, with what it changes."
          />
        ) : (
          <EmptyCanvas
            title="No drafts that you can see"
            text={`This workspace can have drafts of other kinds. To see them, you need ${permissionTo("resource:read")}. ${askForAccess()}`}
          />
        )}
      </div>
    );

  // A folder's move is one group, with its resources under it, each as a rename (decision 0031).
  const { moves, rest } = groupFolderMoves(drafts, (row) =>
    row.change === "rename" && row.renamedFrom
      ? { from: row.renamedFrom, to: row.path }
      : undefined,
  );
  const moveOf = new Map(
    moves.flatMap((move) => move.rows.map((row) => [row.path, move] as const)),
  );
  // A folder deleted with everything in it is one group too, with its deletions under it.
  const stays = new Set((treeNow.data?.items ?? []).map((one) => one.path));
  const was = new Set((treeThen.data?.items ?? []).map((one) => one.path));
  const { deletes, rest: others } =
    treeNow.data && treeThen.data
      ? groupFolderDeletes(
          rest,
          (row) => (row.change === "delete" ? row.path : undefined),
          (folder) => was.has(folder) && !stays.has(folder),
        )
      : { deletes: [] as FolderDeleteGroup<DraftRow>[], rest };
  const deleteOf = new Map(
    deletes.flatMap((group) => group.rows.map((row) => [row.path, group] as const)),
  );
  const groups = [...new Set(others.map((row) => kindHeading(row.kind)))];
  /** Deletes the drafts of a folder's deletion, all of them in one request. */
  const deleteFolderDrafts = async (group: FolderDeleteGroup<DraftRow>) => {
    const sure = await ask.confirm({
      title: `Delete the drafts that delete ${group.folder}?`,
      text: folderDeleteText(group),
      action: `Delete ${draftsWord(group.rows.length)}`,
      danger: true,
    });
    if (!sure) return;
    const paths = group.rows.map((row) => row.path);
    const send = (some: string[]) =>
      inSlices(some, (slice) =>
        api.post<BatchAnswer>(`${root}/drafts/batch-discard`, { paths: slice }),
      );
    await batch.run(() => send(paths), {
      title: "Deleting drafts",
      done: (n) => `${draftsWord(n)} deleted.`,
      retry: send,
    });
    choose(paths, false);
    reload();
    void preview.retry();
  };
  /** Deletes the drafts of a folder's move: one is enough, the control plane deletes the rest. */
  const deleteMove = async (move: FolderMoveGroup<DraftRow>) => {
    const sure = await ask.confirm({
      title: `Delete the drafts of the move of ${move.from} to ${move.to}?`,
      text: moveDeleteText(move),
      action: `Delete ${draftsWord(move.rows.length)}`,
      danger: true,
    });
    if (!sure) return;
    await api.delete(`${root}/drafts/${move.rows[0]?.path}`).then(reload, notify.error);
    void preview.retry();
  };
  // With none chosen, every draft is deployed: one saved days ago goes with the rest.
  const old = chosen.size === 0 && drafts.length > 1 ? drafts.filter((row) => isOld(row)) : [];
  const editLink = (row: DraftRow) =>
    row.deleted
      ? undefined
      : row.kind === "flow"
        ? `${link}/flows/edit/${row.path}`
        : row.kind === "script"
          ? `${link}/scripts/edit/${row.path}`
          : row.kind === "interface"
            ? `${link}/screens/${row.path}`
            : row.kind === "table"
              ? // Its definition, under the name it has now: a draft that renames it is shown there.
                `${link}/tables/${row.renamedFrom ?? row.path}?view=definition`
              : objectHref(link, row.kind, row.path);

  /** One draft's line: its box, its path and change, its history and its delete. */
  const draftLine = (row: DraftRow) => {
    const to = editLink(row);
    return (
      <div key={row.path} className="flex flex-col gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2">
            <input
              type="checkbox"
              aria-label={`Select ${row.path}`}
              checked={chosen.has(row.path)}
              onChange={(event) => choose([row.path], event.target.checked)}
              className="size-4 accent-[var(--color-action)]"
            />
            {to ? (
              <Link to={to} className="min-w-0 font-mono text-code">
                <Truncate mode="middle">{row.path}</Truncate>
              </Link>
            ) : (
              <span className="min-w-0 font-mono text-code">
                <Truncate mode="middle">{row.path}</Truncate>
              </span>
            )}
            <Tag tone={CHANGE_TAG[row.change][1]}>{CHANGE_TAG[row.change][0]}</Tag>
            {row.renamedFrom ? (
              <span className="text-meta text-ink-muted">
                from <Mono>{row.renamedFrom}</Mono>
              </span>
            ) : null}
          </span>
          <span className="flex items-center gap-1">
            <span className="text-meta text-ink-subtle">saved {ago(row.updatedAt)}</span>
            <Button size="small" variant="quiet" onClick={() => setHistory(row.path)}>
              <History aria-hidden="true" size={14} /> History
            </Button>
            <Button
              size="small"
              variant="danger"
              onClick={async () => {
                const sure = await ask.confirm({
                  title: `Delete the draft of ${row.path}?`,
                  text: moveOf.has(row.path)
                    ? moveDeleteText(moveOf.get(row.path) as FolderMoveGroup<DraftRow>)
                    : deleteOf.has(row.path)
                      ? `${deleteDraftText(row)} The rest of the deletion of ${deleteOf.get(row.path)?.folder} stays.`
                      : deleteDraftText(row),
                  action: "Delete draft",
                  danger: true,
                });
                if (!sure) return;
                await api.delete(`${root}/drafts/${row.path}`).then(reload, notify.error);
                void preview.retry();
              }}
            >
              Delete draft
            </Button>
          </span>
        </div>
        {row.change === "take_over" ? (
          <p className="m-0 text-meta text-ink-muted">
            The repository's code defines this {row.kind.replaceAll("_", " ")} now. Deployed, it
            becomes a file the console owns, which git sync then carries. A deploy from the
            repository that still defines it takes it back.
          </p>
        ) : null}
        {row.keptInRepository ? (
          <p className="m-0 text-meta text-ink-muted" data-kept-in-repository="">
            {/* A draft that renames it moves it with its folder. One that keeps its path is
                outside the folder: only the paths in it changed (#830). */}
            {repositoryMoveWords(row.kind.replaceAll("_", " "), row.renamedFrom !== undefined)}
          </p>
        ) : null}
        {row.about && row.about.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-meta text-ink-muted">
            {row.about.map((line) => (
              <li key={line} className="flex items-start gap-2">
                <span className="mt-[5px]">
                  <Junction kind="plain" size={5} />
                </span>
                {line}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <Current
        object={{
          heading: "This release",
          commands: preview.answer?.possible
            ? [
                {
                  key: "deploy",
                  label: deployWords(count, picked.length > 0),
                  icon: Rocket,
                  run: deployNow,
                },
              ]
            : [],
        }}
      />
      <SplitPane
        id="release"
        label="Resize the drafts and the deploy panel"
        initial={60}
        minFirst={360}
        minSecond={300}
        first={
          <div className="flex flex-col gap-5 lg:pr-6">
            {/* What is done to the chosen drafts, over the list it acts on (#751). It is there with
                none chosen too, so the list does not move when the first box is checked; it stays
                in view while the list scrolls. */}
            <fieldset
              data-chosen-bar=""
              className="sticky top-0 layer-sticky m-0 -mx-1 flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-x-0 border-t-0 border-b border-line border-solid bg-canvas px-1 py-2"
            >
              <legend className="sr-only">Selected drafts</legend>
              {/* biome-ignore lint/a11y/noLabelWithoutControl: SelectAll is the checkbox, inside it */}
              <label className="flex cursor-pointer items-center gap-2 text-body-sm text-ink">
                <SelectAll
                  label={`Select all ${drafts.length}`}
                  checked={selectionState(picked.length, drafts.length)}
                  onChange={(all) =>
                    setChosen(all ? new Set(drafts.map((row) => row.path)) : new Set())
                  }
                />
                <span aria-hidden="true">Select all {drafts.length}</span>
              </label>
              <span aria-live="polite" className="text-meta font-medium text-ink-muted">
                {picked.length > 0 ? `${picked.length} selected` : ""}
              </span>
              {/* The buttons' line is there before the first draft is chosen, so the list does not
                  move: on a phone it is a line of its own, and says what choosing is for. */}
              <span className="flex h-8 items-center gap-2 max-sm:basis-full">
                {picked.length > 0 ? (
                  <>
                    <Button size="small" variant="danger" onClick={() => void deleteChosen()}>
                      Delete {draftsWord(picked.length)}
                    </Button>
                    <Button size="small" variant="quiet" onClick={() => setChosen(new Set())}>
                      Clear
                    </Button>
                  </>
                ) : (
                  <span className="text-meta text-ink-subtle">
                    Select drafts to deploy or delete
                  </span>
                )}
              </span>
            </fieldset>
            {old.length > 0 ? (
              <Notice tone="attention">
                {`${old.length === 1 ? "One of these was" : `${old.length} of these were`} saved more than a day ago: ${old
                  .slice(0, 3)
                  .map((row) => row.path)
                  .join(", ")}${
                  old.length > 3 ? ` and ${old.length - 3} more` : ""
                }. Deploying deploys every draft here. Check the ones you mean, or delete the drafts you no longer want.`}
              </Notice>
            ) : null}
            {moves.map((move) => {
              const some = move.rows.filter((row) => chosen.has(row.path)).length;
              return (
                <section
                  key={`${move.from}>${move.to}`}
                  className="flex flex-col gap-2"
                  data-testid="moved-folder"
                >
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <SelectAll
                        label={`Select all of the move of ${move.from}`}
                        checked={selectionState(some, move.rows.length)}
                        onChange={(all) =>
                          choose(
                            move.rows.map((row) => row.path),
                            all,
                          )
                        }
                      />
                      <SectionLabel>Moved folder</SectionLabel>
                      <Mono>{move.from}</Mono>
                      <span className="text-meta text-ink-muted">to</span>
                      <Mono>{move.to}</Mono>
                      <span className="text-meta text-ink-muted">{move.rows.length} resources</span>
                    </span>
                    <Button size="small" variant="danger" onClick={() => void deleteMove(move)}>
                      Delete {draftsWord(move.rows.length)}
                    </Button>
                  </span>
                  <Panel as="div" className="divide-y divide-line">
                    {move.rows.map(draftLine)}
                  </Panel>
                </section>
              );
            })}
            {deletes.map((group) => {
              const some = group.rows.filter((row) => chosen.has(row.path)).length;
              return (
                <section
                  key={`deleted>${group.folder}`}
                  className="flex flex-col gap-2"
                  data-testid="deleted-folder"
                >
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <SelectAll
                        label={`Select all of the deletion of ${group.folder}`}
                        checked={selectionState(some, group.rows.length)}
                        onChange={(all) =>
                          choose(
                            group.rows.map((row) => row.path),
                            all,
                          )
                        }
                      />
                      <SectionLabel>Deleted folder</SectionLabel>
                      <Mono>{group.folder}</Mono>
                      <span className="text-meta text-ink-muted">
                        {group.rows.length} resources
                      </span>
                    </span>
                    <Button
                      size="small"
                      variant="danger"
                      onClick={() => void deleteFolderDrafts(group)}
                    >
                      Delete {draftsWord(group.rows.length)}
                    </Button>
                  </span>
                  <Panel as="div" className="divide-y divide-line">
                    {group.rows.map(draftLine)}
                  </Panel>
                </section>
              );
            })}
            {groups.map((group) => {
              const inGroup = others.filter((row) => kindHeading(row.kind) === group);
              const some = inGroup.filter((row) => chosen.has(row.path)).length;
              return (
                <section key={group} className="flex flex-col gap-2">
                  <span className="flex items-center gap-2">
                    <SelectAll
                      label={`Select all ${group.toLowerCase()}`}
                      checked={selectionState(some, inGroup.length)}
                      onChange={(all) =>
                        choose(
                          inGroup.map((row) => row.path),
                          all,
                        )
                      }
                    />
                    <SectionLabel>{group}</SectionLabel>
                  </span>
                  <Panel as="div" className="divide-y divide-line">
                    {inGroup.map(draftLine)}
                  </Panel>
                </section>
              );
            })}
          </div>
        }
        second={
          <Panel className="flex h-fit flex-col gap-3 p-4 lg:ml-6">
            <SectionLabel>Deploy to this dev workspace</SectionLabel>
            {mayCheck === false ? (
              <>
                <MayNotRead
                  what="what a deploy of every draft changes"
                  permission="deployment:read"
                />
                <p className="m-0 text-ink-muted">
                  You can still check the drafts of screens, apps and documentation that you can
                  change. Select them.
                </p>
              </>
            ) : preview.error ? (
              // The check could not be made: said as that, with a way to ask again, never as a refusal.
              <ErrorState
                error={preview.error}
                what="the deploy check"
                onRetry={() => void preview.retry()}
              />
            ) : (
              <CheckResult
                checking={preview.checking}
                words={`Checking ${count} ${count === 1 ? "change" : "changes"}…`}
                said={
                  preview.answer?.summary && !preview.answer.refusal
                    ? `Ready to deploy ${count} ${count === 1 ? "change" : "changes"}.`
                    : undefined
                }
              >
                {verdict?.refusal ? (
                  <Notice tone="danger">
                    <p className="m-0">
                      <strong>These changes cannot be deployed yet.</strong>
                    </p>
                    <p className="m-0 mt-1">{verdict.refusal.detail}</p>
                    <RefusalList errors={verdict.refusal.errors} link={link} />
                  </Notice>
                ) : verdict?.summary ? (
                  <>
                    <p className="m-0 text-ink-muted">
                      Deploying creates {verdict.summary.created}, changes {verdict.summary.updated}{" "}
                      and removes {verdict.summary.deleted}.
                      {verdict.summary.data.length > 0 ? ` ${verdict.summary.data.join(" ")}` : ""}
                    </p>
                    <RetiredData cautions={verdict.summary.cautions} />
                    <ModelReviewList models={verdict.summary.models} link={link} />
                    <DeployWarnings warnings={verdict.summary.warnings ?? []} />
                  </>
                ) : null}
              </CheckResult>
            )}
            <TextField
              name="message"
              label="What changed"
              value={message}
              required={false}
              placeholder="Send large orders for approval"
              hint="Kept with the version, and used as the commit message when the workspace follows a branch."
              onChange={setMessage}
            />
            <Button
              variant="primary"
              loading={busy || preview.checking}
              // Only the answer to what is chosen now decides it; while that is asked it waits.
              disabled={!preview.checking && !(preview.answer ?? preview.last)?.possible}
              onClick={() => void deployNow()}
            >
              {preview.checking ? "Checking…" : deployWords(count, picked.length > 0)}
            </Button>
            <p className="m-0 text-meta text-ink-subtle">
              {picked.length > 0
                ? `This deploys the ${draftsWord(picked.length)} you selected, to this dev workspace only.`
                : "With no draft selected, this deploys all of them, to this dev workspace only."}{" "}
              Production is untouched.
            </p>
          </Panel>
        }
      />
      {batch.dialog}
      <DraftHistory
        root={root}
        path={history}
        onClose={() => setHistory(undefined)}
        onRestored={reload}
      />
    </div>
  );
}

/** What the deploy goes ahead with: what is not set up here yet, and apart from it the rest. */
function DeployWarnings({ warnings }: { warnings: readonly DeployWarning[] }) {
  const groups = [
    {
      title: "Not set up here, and the deploy still works",
      items: warnings.filter((one) => one.notSetUp),
      after: " A run that reaches it fails until it is set up.",
    },
    {
      title: "Check these. The deploy still works",
      items: warnings.filter((one) => !one.notSetUp),
      after: "",
    },
  ];
  return groups
    .filter(({ items }) => items.length > 0)
    .map(({ title, items, after }) => (
      <Notice key={title} tone="attention">
        <span className="flex items-center gap-1.5 font-medium">
          <TriangleAlert aria-hidden="true" size={14} className="shrink-0" /> {title}
        </span>
        <ul className="mt-1 mb-0 break-words pl-5">
          {items.map((one) => (
            <li key={`${one.path} ${one.message}`}>
              <CodeWords>{`${one.message.replace(/\.$/, "")}.${after}`}</CodeWords>
            </li>
          ))}
        </ul>
      </Notice>
    ));
}

interface BundleItem {
  id: string;
  version: number;
  active: boolean;
  createdAt: string;
}

function LedgerStep({ root, workspace }: { root: string; workspace: Workspace }) {
  const ledger = useLoad<{ items: Ledger[] }>(`${root}/deployments`);
  const bundles = useLoad<{ items: BundleItem[] }>(`${root}/bundles`);
  const reload = () => {
    ledger.reload();
    bundles.reload();
  };
  const runningBundle = bundles.data?.items.find((one) => one.active);
  const running = runningBundle?.id;
  const ran = new Set(ledger.data?.items.map((row) => row.bundleId));
  const neverRun = (bundles.data?.items ?? []).filter((one) => !ran.has(one.id));
  // A version is one row, however often it was deployed (a rollback deploys an earlier one
  // again): the latest deployment of it speaks, newest first, and the count is said.
  const times = new Map<string, number>();
  for (const row of ledger.data?.items ?? [])
    times.set(row.bundleId, (times.get(row.bundleId) ?? 0) + 1);
  const versions = (ledger.data?.items ?? []).filter(
    (row, at, all) => all.findIndex((one) => one.bundleId === row.bundleId) === at,
  );
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <SectionLabel>Versions of {workspace.name}</SectionLabel>
        {ledger.error ? (
          <ErrorState error={ledger.error} onRetry={ledger.reload} />
        ) : !ledger.data || !bundles.data ? (
          <Loading />
        ) : ledger.data.items.length === 0 ? (
          <EmptyCanvas title="Nothing deployed here yet" />
        ) : (
          <Panel as="div" className="divide-y divide-line">
            {versions.map((row) => (
              <HistoryRow
                key={row.id}
                lead={
                  <>
                    <Mono className="w-12 shrink-0 text-ink">v{row.bundleVersion}</Mono>
                    {(row.runningIn ?? []).map((one) => (
                      <Tag key={one.id} tone={one.type === "production" ? "production" : "dev"}>
                        Running in {one.name}
                      </Tag>
                    ))}
                  </>
                }
                message={row.message ?? (row.promotedFromWorkspaceId ? "Promoted" : "No message")}
                detail={`${row.createdBy ?? "—"}${
                  (times.get(row.bundleId) ?? 1) > 1
                    ? ` · deployed ${times.get(row.bundleId)} times`
                    : ""
                }`}
                when={ago(row.createdAt)}
                actions={
                  row.bundleId !== running ? (
                    <DeployVersion
                      running={runningBundle?.version ?? null}
                      root={root}
                      workspace={workspace}
                      bundleId={row.bundleId}
                      version={row.bundleVersion}
                      onDone={reload}
                    />
                  ) : null
                }
              />
            ))}
          </Panel>
        )}
      </section>
      {neverRun.length > 0 ? (
        <section className="flex flex-col gap-2">
          <SectionLabel>Not yet run here</SectionLabel>
          <Panel as="div" className="divide-y divide-line">
            {neverRun.map((one) => (
              <HistoryRow
                key={one.id}
                lead={<Mono className="w-12 shrink-0 text-ink">v{one.version}</Mono>}
                message="Uploaded, never run here"
                when={ago(one.createdAt)}
                actions={
                  one.active ? null : (
                    <DeployVersion
                      running={runningBundle?.version ?? null}
                      root={root}
                      workspace={workspace}
                      bundleId={one.id}
                      version={one.version}
                      onDone={reload}
                    />
                  )
                }
              />
            ))}
          </Panel>
        </section>
      ) : null}
    </div>
  );
}

/** What the promote button says: "production" for production, the workspace's own name otherwise. */
export function promoteLabel(target: { name: string; type: string }): string {
  return `Promote to ${target.type === "production" ? "production" : target.name}`;
}

/** The confirm for a promotion: it names the workspace it really reaches. */
export function promoteConfirm(
  target: { name: string; type: string },
  version: number | undefined,
  breaking: string[],
): { title: string; text: string; action: string } {
  return {
    title: `Promote to ${target.name}?`,
    text: `${target.name} starts running version ${version} at once. Runs in progress there finish on the version they started with.${
      breaking.length > 0 ? ` It also changes what an agent calls: ${breaking.join(" ")}` : ""
    }`,
    action: promoteLabel(target),
  };
}

function PromoteStep({
  root,
  link,
  workspace,
  target: linked,
  onStale,
}: {
  root: string;
  link: string;
  workspace: Workspace;
  target: Workspace;
  /**
   * Reads the page again: called when the check names another workspace than the page (the link
   * moved since it loaded), and when a promotion was refused because something changed.
   */
  onStale: () => void;
}) {
  /** Paths whoever promotes said may be deleted, after the preview refused to delete them. */
  const [allowed, setAllowed] = useState<string[]>([]);
  // Asked again when "allow delete" changes: the answer for the paths allowed before is not this one's (#726).
  const preview = useCheck<PromotionPreview>(
    `${root}/promotion-preview${allowed.length > 0 ? `?allowDelete=${encodeURIComponent(allowed.join(","))}` : ""}`,
  );
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    bundleVersion: number;
    bundleId: string;
    workspaceId: string;
    release?: { status: string; branch: string | null; problem?: string };
  }>();
  // A fix made from a failed run there: once promoted, it can be run again on the fix.
  const [fromRun] = useUrlParam("fromRun");
  const [problem, setProblem] = useState<string>();
  // What is drawn: the answer, or while it is asked again, the last one, dimmed as that.
  const data = preview.answer ?? preview.last;
  // The workspace the check was made for is the one named, and the one a promotion is sent to.
  // When the link moved after the page loaded, the check names the new one: the page reads it again.
  const target = data?.target ?? linked;
  const movedTo =
    preview.answer && preview.answer.target.id !== linked.id ? preview.answer.target.id : undefined;
  const stale = useRef(onStale);
  stale.current = onStale;
  useEffect(() => {
    if (movedTo) stale.current();
  }, [movedTo]);
  /** Counts the refusals that said what runs here changed: the comparison below is read again. */
  const [refused, setRefused] = useState(0);
  const moving = useNeeds({
    base: root,
    permission: "workspace:write",
    what: "where this workspace promotes to",
  });
  // Only production has agents that were told a name and cannot be told another at once.
  const breaking = breakingOf(data);

  return (
    <div className="flex flex-col gap-5">
      <div className="grid items-center gap-3 md:grid-cols-[1fr_auto_1fr]">
        <Panel className="flex flex-col gap-1.5 p-4">
          <span className="text-label text-ink-subtle uppercase">From</span>
          <span className="flex items-center gap-2 font-medium">
            {workspace.name} <EnvTag type="dev" />
          </span>
          <span className="text-meta text-ink-muted">
            {data ? (
              <>
                Runs <Mono>v{data.bundle.version}</Mono>
              </>
            ) : preview.error ? (
              "Nothing is deployed here."
            ) : (
              "Reading what runs…"
            )}
          </span>
        </Panel>
        <ArrowRight
          aria-hidden="true"
          className="mx-auto rotate-90 text-ink-subtle md:rotate-0"
          size={20}
        />
        <Panel className="flex flex-col gap-1.5 border-attention/40 p-4">
          <span className="text-label text-ink-subtle uppercase">To</span>
          <span className="flex items-center gap-2 font-medium">
            {target.name} <EnvTag type={target.type} />
          </span>
          <span className="text-meta text-ink-muted">
            Gets the same bundle, by its digest. Nothing is rebuilt.
          </span>
        </Panel>
      </div>

      {preview.error ? (
        // A workspace with nothing deployed is a state, not a failure to retry.
        preview.error.status === 409 ? (
          <Notice tone="plain">{preview.error.message}</Notice>
        ) : (
          <ErrorState
            error={preview.error}
            what="the promotion check"
            onRetry={() => void preview.retry()}
          />
        )
      ) : (
        <CheckResult checking={preview.checking} words="Working out what promoting would do…">
          {data ? (
            <PreviewPanels
              data={data}
              targetName={target.name}
              link={link}
              onRetry={() => void preview.retry()}
            />
          ) : null}
        </CheckResult>
      )}
      {data ? (
        <PromotionConfirm
          data={data}
          targetName={target.name}
          allowed={allowed}
          onAllow={setAllowed}
        />
      ) : null}
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      {result ? (
        <Notice tone="success">
          {target.name} now runs version {result.bundleVersion}.
          {result.release?.status === "done" ? ` Committed to ${result.release.branch}.` : ""}
          {result.release?.status === "failed" ? (
            <>
              {" "}
              The release branch was not updated: {result.release.problem ?? "the push failed"}.{" "}
              <Link
                to={`${link.split("/workspaces/")[0]}/workspaces/${target.id}/git`}
                className="text-action"
              >
                Try again from Git sync
              </Link>
              .
            </>
          ) : null}
        </Notice>
      ) : null}
      {data && data.canPromote === false ? (
        <RequestPromotion
          root={root}
          tenantId={root.split("/")[2] as string}
          version={data.bundle.version}
          targetName={target.name}
          request={data.request ?? null}
          onChanged={() => void preview.retry()}
        />
      ) : null}
      {data && data.canPromote !== false && data.request?.status === "pending" ? (
        <Notice tone="attention">
          {data.request.requestedBy.name} asked for v{data.request.version} to be promoted.
          Promoting here sends v{data.bundle.version}; the request is decided from the tenant's
          overview.
        </Notice>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {data?.canPromote === false ? null : (
          <Button
            variant="promote"
            loading={busy || preview.checking}
            // While a check runs it waits, and says so after a moment; a press acts on the new answer alone.
            disabled={!preview.checking && !(preview.answer ?? preview.last)?.possible}
            {...(!data && preview.error
              ? {
                  tooltip:
                    "There is nothing to promote until this workspace has something deployed.",
                }
              : {})}
            onClick={async () => {
              if (!preview.answer?.possible) return;
              const sure = await ask.confirm({
                ...promoteConfirm(
                  target,
                  data?.bundle.version,
                  breaking.map((one) => sentence(one.message)),
                ),
                danger: true,
                elsewhere: true,
              });
              if (!sure) return;
              setBusy(true);
              setProblem(undefined);
              try {
                const promoted = await api.post<NonNullable<typeof result>>(`${root}/promotions`, {
                  // The bundle checked above: if this workspace deployed again since, it is refused.
                  digest: preview.answer.bundle.digest,
                  // The workspace checked above: if this workspace links elsewhere since, it is refused.
                  targetId: preview.answer.target.id,
                  // Each was shown above and in the question just answered.
                  ...(breaking.length > 0 ? { confirmBreaking: true } : {}),
                  ...(allowed.length > 0 ? { allowDelete: allowed } : {}),
                });
                setAllowed([]);
                setResult(promoted);
                void preview.retry();
                const [runWorkspace, runId] = (fromRun ?? "").split(":");
                const tenantRoot = root.split("/workspaces/")[0] as string;
                const targetLink = `${link.split("/workspaces/")[0]}/workspaces/${promoted.workspaceId}`;
                notify.success(
                  `${target.name} runs version ${promoted.bundleVersion}.`,
                  runWorkspace === promoted.workspaceId && runId
                    ? {
                        action: {
                          label: `Run the failed run again on v${promoted.bundleVersion}`,
                          onClick: () =>
                            void api
                              .post<{ id: string }>(
                                `${tenantRoot}/workspaces/${promoted.workspaceId}/runs/${runId}/rerun`,
                                { bundleId: promoted.bundleId },
                              )
                              .then(
                                (again) => navigate(`${targetLink}/runs/${again.id}`),
                                notify.error,
                              ),
                        },
                      }
                    : {
                        action: {
                          label: `Open ${target.name}`,
                          onClick: () => navigate(`${targetLink}/overview`),
                        },
                      },
                );
              } catch (caught) {
                setProblem(failureText(caught));
                // Refused because what runs here, or where it goes, changed: check again and read
                // the page again, so the panels and the comparison show what is there now.
                if (caught instanceof ApiError && caught.status === 409) {
                  void preview.retry();
                  stale.current();
                  setRefused((n) => n + 1);
                }
              } finally {
                setBusy(false);
              }
            }}
          >
            {preview.checking ? (
              "Checking…"
            ) : (
              <>
                <Rocket aria-hidden="true" size={16} /> {promoteLabel(target)}
              </>
            )}
          </Button>
        )}
        {/* The link is changed by saving the workspace's settings: `workspace:write` of the workspace. */}
        <Button
          variant="quiet"
          disabled={!moving.can}
          {...(moving.reason ? { tooltip: moving.reason } : {})}
          onClick={() => navigate(`${link}/settings`)}
        >
          Change where this promotes to
        </Button>
      </div>
      {/* Read again when the link moves or a promotion was refused: it compares with what is there. */}
      <DriftView key={`${linked.id}:${refused}`} root={root} hereName={workspace.name} />
    </div>
  );
}

/**
 * A check that gave way to another change in the workspace: not a refusal of what is sent, so it
 * is said as a wait, with the way to check again (`onRetry`).
 */
export function BusyNotice({ detail, onRetry }: { detail: string; onRetry?: () => void }) {
  return (
    <Notice tone="attention">
      <p className="m-0">{detail}</p>
      {onRetry ? (
        <div className="mt-2">
          <Button size="small" onClick={onRetry}>
            Check again
          </Button>
        </div>
      ) : null}
    </Notice>
  );
}

/** What a promotion would change, and how the version has done before it goes. */
export function PreviewPanels({
  data,
  targetName,
  link,
  onRetry,
}: {
  data: PromotionPreview;
  targetName: string;
  link: string;
  /** Checks again: offered when the check gave way to another change there. */
  onRetry?: () => void;
}) {
  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <section className="flex flex-col gap-2">
        <SectionLabel>What changes in {targetName}</SectionLabel>
        <Panel className="flex flex-col gap-2 p-4">
          {data.refusal?.code === "busy" ? (
            <BusyNotice detail={data.refusal.detail} {...(onRetry ? { onRetry } : {})} />
          ) : data.refusal ? (
            <Notice tone="danger">
              <p className="m-0">
                <strong>It cannot be promoted yet.</strong>
              </p>
              <p className="m-0 mt-1">{data.refusal.detail}</p>
              <RefusalList
                errors={data.refusal.errors}
                link={link.replace(/\/workspaces\/[^/]+$/, `/workspaces/${data.target.id}`)}
              />
            </Notice>
          ) : data.summary ? (
            <>
              <p className="m-0 text-ink-muted">
                Creates {data.summary.created}, changes {data.summary.updated}
                {data.summary.renamed ? `, renames ${data.summary.renamed}` : ""} and removes{" "}
                {data.summary.deleted}.
              </p>
              <ChangeList changes={data.summary.changes} />
              {data.summary.data.length > 0 ? (
                <p className="m-0 text-meta text-ink-muted">{data.summary.data.join(" ")}</p>
              ) : (
                <p className="m-0 text-meta text-ink-muted">No table changes.</p>
              )}
              <ModelReviewList
                models={data.summary.models}
                link={link.replace(/\/workspaces\/[^/]+$/, `/workspaces/${data.target.id}`)}
              />
            </>
          ) : data.canPromote === false ? (
            <p className="m-0 text-ink-muted">
              Only someone who can promote to {targetName} sees what changes there. Ask them below.
            </p>
          ) : null}
        </Panel>
      </section>
      <section className="flex flex-col gap-2">
        <SectionLabel>Before it goes</SectionLabel>
        <Panel className="flex flex-col gap-3 p-4">
          <KeyValues
            rows={[
              {
                label: "Tried here",
                value: `${data.tried.runs + data.tried.flowRuns} runs, ${data.tried.failed + data.tried.flowRunsFailed} failed`,
                mono: true,
              },
              { label: "Triggers there", value: `${data.triggers} stay running`, mono: true },
            ]}
          />
          {data.tried.runs + data.tried.flowRuns === 0 ? (
            <Notice tone="attention">
              This version has not run here yet. Try it before it reaches production.
            </Notice>
          ) : data.tried.failed + data.tried.flowRunsFailed > 0 ? (
            <Notice tone="attention">
              Some of its runs here failed. <Link to={`${link}/runs?status=failed`}>See them</Link>
            </Notice>
          ) : (
            <StatePill state="succeeded">Every run here succeeded</StatePill>
          )}
        </Panel>
      </section>
    </div>
  );
}
