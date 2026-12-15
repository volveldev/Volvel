import { filter as fuzzyFilter } from "@volvel/markup/fuzzy";
import {
  Button,
  classesOf,
  Dialog,
  EmptyState,
  Menu,
  type MenuItem,
  Notice,
  TextField,
} from "@volvel/ui";
import { ChevronDown, FolderPlus, MoreHorizontal } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type ApiError, api, useLoad, useLoadOf } from "../api.ts";
import { failureText, notify } from "../ask.tsx";
import { useMay } from "../kit/Can.tsx";
import { Current } from "../kit/current.ts";
import { type DataColumn, DataTable } from "../kit/DataTable.tsx";
import { folderFilePath, useFolderActions } from "../kit/FolderActions.tsx";
import type { DraftListed } from "../kit/folderDelete.ts";
import { byKindOrder, kindCounts, kindGroupTitle, kindNouns } from "../kit/folderKinds.ts";
import { folderMoveOf } from "../kit/folderMoves.ts";
import { type FolderInfo, folderFacts, folderOf, folderWords, nameOf } from "../kit/folderTree.ts";
import { FolderIcon } from "../kit/IconPicker.tsx";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { EmptyCanvas, FilterChips, PageHeader } from "../kit/layout.tsx";
import { EDITED_KINDS, folderHref, kindName, objectHref } from "../kit/objects.tsx";
import { noMatch, SearchBox } from "../kit/SearchBox.tsx";
import { DraftMark, type DraftChange as Mark, Mono } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { useTitleObject } from "../kit/title.ts";
import { Link, navigate, useUrlParam } from "../router.tsx";
import { definedWhere, type NamedResource, ResourceIdentity } from "./ResourceIdentity.tsx";

/*
 * The folder page (#766, decision 0031 §10): All resources, made folder-first. `…/resources` is the
 * top of the workspace, and `…/resources/f/<folder>` is a folder. It shows, in this order: the
 * folder's icon, title, path, description and where its file is kept; its sub-folders, each with
 * what it holds by kind; then its items, one group for each kind, in the order of the navigation.
 * A search looks through everything under the folder, at any depth, and the kind filter narrows
 * the groups and the sub-folders; both are kept in the address, so a link shares them.
 */

/** What deploying an item's draft does, as `GET …/folders/<path>` says it. */
type ItemDraft = "create" | "update" | "delete" | "take_over" | "rename" | null;

export interface FolderItem {
  kind: string;
  path: string;
  key: string;
  title: string | null;
  ownership: "code" | "ui";
  draft: ItemDraft;
  /** Shown as deployed while a draft renames it out of this folder: its new path. */
  movingTo?: string | undefined;
}

/** Where a sub-folder goes when the drafts are deployed: deleted, or moved (to its new path). */
export type FolderGoing = { mark: "removing" } | { mark: "moving"; to: string | undefined };

/** A sub-folder as the page shows it: one that the drafts take away stays, marked. */
export type ShownFolder = FolderInfo & { going?: FolderGoing };

/** `GET …/folders/<path>`: one folder, or with an empty path the top of the workspace. */
export interface FolderAnswer extends FolderInfo {
  parents: { path: string; title: string | null }[];
  folders: FolderInfo[];
  items: FolderItem[];
}

type ResourceRow = NamedResource & { id: string; version: number; updatedAt: string };

/** The mark of an item's draft: one it makes, one it deletes, or one it changes. */
export const itemMark = (draft: ItemDraft): Mark | null =>
  draft === null ? null : draft === "create" ? "new" : draft === "delete" ? "removed" : "changed";

/**
 * The items to show, as the drafts will make them, with what a draft deletes put back and marked:
 * `now` is the answer with drafts, `deployed` the one without.
 */
export function shownItems(
  now: readonly FolderItem[],
  deployed: readonly FolderItem[] | undefined,
  drafts: readonly DraftListed[] = [],
): FolderItem[] {
  const keys = new Set(now.map((item) => item.key));
  const draftOf = new Map(drafts.map((draft) => [draft.key, draft]));
  const going = (deployed ?? []).flatMap((item): FolderItem[] => {
    if (keys.has(item.key)) return [];
    const draft = draftOf.get(item.key);
    if (item.draft === "delete" || draft?.deleted) return [{ ...item, draft: "delete" }];
    // Renamed out of this folder by a draft: it stays here, marked with where it goes.
    if (draft && draft.path !== item.path)
      return [{ ...item, draft: "rename", movingTo: draft.path }];
    return [];
  });
  return [...now, ...going];
}

/**
 * Where the drafts take a sub-folder that is deployed and is not in the folder as the drafts make
 * it: the move that a draft renaming something in it belongs to, as the deploy review groups it
 * (`kit/folderMoves.ts`), or else its deletion.
 */
export function folderGoing(folder: string, drafts: readonly DraftListed[]): FolderGoing {
  let moved = false;
  for (const draft of drafts) {
    const from = draft.renamedFrom;
    if (!from?.startsWith(`${folder}/`) || draft.deleted) continue;
    moved = true;
    const move = folderMoveOf(from, draft.path);
    if (move && (move.from === folder || folder.startsWith(`${move.from}/`))) {
      return { mark: "moving", to: `${move.to}${folder.slice(move.from.length)}` };
    }
  }
  return moved ? { mark: "moving", to: undefined } : { mark: "removing" };
}

/** The sub-folders to show: as the drafts make them, then those the drafts take away, marked. */
export function shownFolders(
  now: readonly FolderInfo[],
  deployed: readonly FolderInfo[] | undefined,
  drafts: readonly DraftListed[],
): ShownFolder[] {
  const paths = new Set(now.map((one) => one.path));
  const gone = (deployed ?? [])
    .filter((one) => !paths.has(one.path))
    .map((one) => ({ ...one, going: folderGoing(one.path, drafts) }));
  return [...now, ...gone];
}

/** The items in one group for each kind, the groups in the order of the navigation. */
export function itemGroups(items: readonly FolderItem[]): [string, FolderItem[]][] {
  const groups = new Map<string, FolderItem[]>();
  for (const item of items) {
    const list = groups.get(item.kind) ?? [];
    list.push(item);
    groups.set(item.kind, list);
  }
  return [...groups.entries()].sort(([a], [b]) => byKindOrder(a, b));
}

/** How much of each kind a folder holds, at any depth, for "2 flows, 6 scripts". */
export const totals = (folder: Pick<FolderInfo, "kinds">): Record<string, number> =>
  Object.fromEntries(Object.entries(folder.kinds).map(([kind, count]) => [kind, count.total]));

/** The kinds a person can make in the console, in the New menu, and where each is made. */
export function newKinds(link: string, folder: string): { label: string; href: string }[] {
  const at = folder ? `?in=${encodeURIComponent(folder)}` : "";
  return [
    { label: "Flow", href: `${link}/flows/new${at}` },
    { label: "Script", href: `${link}/scripts/new${at}` },
    // A page of documentation, started in the folder (the docs editor reads `?in=`, #766).
    { label: "Page", href: `${link}/docs/new${at}` },
    ...EDITED_KINDS.map((kind) => ({
      label: kindName(kind),
      href: `${link}/resources/new/${kind}${at}`,
    })),
  ];
}

/** Why a new folder's name cannot be used, before the server is asked. */
export function newFolderProblem(name: string, taken: readonly string[]): string | undefined {
  if (name === "") return "Write a name.";
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) {
    return "Use lowercase letters, digits, - and _. Start with a letter or a digit.";
  }
  if (name === "folder") return '"folder" is the name of a folder\'s own file.';
  if (taken.includes(name)) return `There is a folder ${name} here already.`;
  return undefined;
}

/** Where a folder's file is kept, said under its title. */
const keptWords = (folder: Pick<FolderInfo, "keptIn" | "key" | "path">) =>
  folder.keptIn === "repository"
    ? `Its folder.yaml is kept in the repository.`
    : folder.keptIn === "console"
      ? "Its folder.yaml is kept in the console."
      : "It has no folder.yaml.";

const EMPTY_WORDS = "Empty. Add something to it before you deploy it.";

export function FolderPage({
  root,
  link,
  path,
  editable,
}: {
  /** The workspace's API root. */
  root: string;
  /** The workspace's console address. */
  link: string;
  /** The folder, or `""` for the top of the workspace. */
  path: string;
  /** A dev workspace: drafts are shown, and folders can be changed. */
  editable: boolean;
}) {
  const [query, setQuery] = useUrlParam("q", "");
  const [kind, setKind] = useUrlParam("kind", "all");
  const searching = query.trim() !== "";
  const drafts = editable ? "?drafts=true" : "";
  const here = useLoadOf<FolderAnswer>(`${root}/folders/${path}${drafts}`);
  // As deployed: what a draft deletes is still in it, marked.
  const asDeployed = useLoadOf<FolderAnswer>(editable ? `${root}/folders/${path}` : null);
  const deep = useLoadOf<FolderAnswer>(
    searching ? `${root}/folders/${path}?deep=true${editable ? "&drafts=true" : ""}` : null,
  );
  const tree = useLoad<{ items: FolderInfo[] }>(`${root}/folders${drafts}`);
  const deployedTree = useLoad<{ items: FolderInfo[] }>(editable ? `${root}/folders` : null);
  // Each resource's version, when it changed and where it is defined. Someone who reads only
  // some kinds may not list them: the page still draws, without those columns' values.
  const resources = useLoad<{ items: ResourceRow[] }>(`${root}/resources`);
  // Where a draft renames what is here: a sub-folder or an item that moves away shows its new path.
  const draftList = useLoad<{ items: DraftListed[] }>(editable ? `${root}/drafts` : null);
  const may = useMay(root, "resource:write", "trigger:write");
  const writable = editable && may("resource:write");

  const facts = useMemo(
    () => folderFacts(tree.data?.items, editable ? deployedTree.data?.items : undefined),
    [tree.data, deployedTree.data, editable],
  );
  const byKey = useMemo(
    () => new Map((resources.data?.items ?? []).map((row) => [row.key, row])),
    [resources.data],
  );

  const reload = () => {
    void here.reload();
    void asDeployed.reload();
    void tree.reload();
    void deployedTree.reload();
    void resources.reload();
    void draftList.reload();
    if (searching) void deep.reload();
  };
  const folder = here.data;
  const isPipeline = path !== "" && (folder?.kinds.model?.total ?? 0) > 0;
  const status = useLoad<{ pausedFolders: string[] }>(isPipeline ? `${root}/models/status` : null);
  const paused = (status.data?.pausedFolders ?? []).includes(path);
  const actions = useFolderActions({
    root,
    link,
    onChanged: reload,
    onMoved: (from, to) => {
      // The page of the folder that moved, or of one in it, follows it.
      if (path === from || path.startsWith(`${from}/`)) {
        navigate(folderHref(link, `${to}${path.slice(from.length)}`), { replace: true });
      }
    },
    onDeleted: (gone) => {
      if (path === gone || path.startsWith(`${gone}/`)) {
        const up = folderOf(gone);
        navigate(up ? folderHref(link, up) : `${link}/resources`);
      }
    },
  });
  const [creating, setCreating] = useState(false);

  // An old address of a moved folder answers as the folder it is now: the address follows.
  useEffect(() => {
    if (path !== "" && folder && folder.path !== path) {
      navigate(`${folderHref(link, folder.path)}${location.search}`, { replace: true });
    }
  }, [folder, path, link]);

  const workspaceId = root.split("/workspaces/")[1] ?? null;
  const title = path === "" ? "All resources" : folder ? folder.title || folder.name : nameOf(path);
  useTitleObject(path === "" ? undefined : title);

  const setPaused = async (next: boolean) => {
    try {
      if (next) await api.put(`${root}/models/pauses/${path}`, {});
      else await api.delete(`${root}/models/pauses/${path}`);
      notify.success(
        next
          ? `Paused ${path}. Its schedules and inputs-changed starts wait; Run still runs.`
          : `Resumed ${path}. Its schedules and inputs start it again.`,
      );
      void status.reload();
    } catch (caught) {
      notify.error(caught);
    }
  };
  const pipelineItems = (one: FolderInfo, pausedNow: boolean | undefined): MenuItem[] =>
    (one.kinds.model?.total ?? 0) > 0
      ? [
          {
            label: "Open pipeline",
            onSelect: () => navigate(`${link}/pipelines/p/${encodeURI(one.path)}`),
          },
          ...(pausedNow !== undefined && editable && may("trigger:write")
            ? [
                {
                  label: pausedNow ? "Resume" : "Pause",
                  onSelect: () => void setPaused(!pausedNow),
                },
              ]
            : []),
        ]
      : [];
  const menuOf = (one: FolderInfo, pausedNow?: boolean): MenuItem[] =>
    writable
      ? // Edit folder opens on the order of the kind the page shows (#859).
        actions.menu(one, pipelineItems(one, pausedNow), kind === "all" ? undefined : kind)
      : pipelineItems(one, undefined);

  // The kinds to filter by: what is in the folder and under it.
  const kinds = useMemo(
    () =>
      Object.entries(folder?.kinds ?? {})
        .filter(([, count]) => count.total > 0)
        .map(([one, count]) => [one, count.total] as const)
        .sort(([a], [b]) => byKindOrder(a, b)),
    [folder],
  );
  const chosen = kind !== "all" && kinds.some(([one]) => one === kind) ? kind : "all";
  // A search looks through everything under the folder: its sub-folders at any depth, by title
  // and path, and every item, by title, path, kind and the titles of the folders it is in.
  const found = useSearch(query, path, deep.data?.items, tree.data?.items, facts);

  if (here.error) {
    return (
      <section className="flex flex-1 flex-col gap-5">
        <PageHeader title={title} />
        {here.error.status === 404 ? (
          <MissingFolder path={path} link={link} />
        ) : (
          <ErrorState
            error={here.error}
            what={path === "" ? "the workspace's folders" : `the folder ${path}`}
            onRetry={here.reload}
          />
        )}
      </section>
    );
  }

  const draftItems = draftList.data?.items ?? [];
  const items = folder ? shownItems(folder.items, asDeployed.data?.items, draftItems) : [];
  const ofKind = (one: { kind: string }) => chosen === "all" || one.kind === chosen;
  const folders = shownFolders(folder?.folders ?? [], asDeployed.data?.folders, draftItems).filter(
    (one) => chosen === "all" || (one.kinds[chosen]?.total ?? 0) > 0,
  );

  const newMenu =
    writable && folder ? (
      <Menu
        label={
          <span className="flex items-center gap-1.5">
            New
            <ChevronDown aria-hidden="true" size={14} />
          </span>
        }
        align="end"
        triggerClassName={classesOf("primary", "regular")}
        items={[
          {
            label: "Folder",
            icon: <FolderPlus aria-hidden="true" size={16} />,
            onSelect: () => setCreating(true),
          },
          ...newKinds(link, path).map((one, index) => ({
            label: one.label,
            ...(index === 0 ? { separated: true } : {}),
            onSelect: () => navigate(one.href),
          })),
        ]}
      />
    ) : null;
  const own = folder && path !== "" ? menuOf(folder, isPipeline ? paused : undefined) : [];
  const more =
    own.length > 0 && folder ? (
      <Menu
        label={<MoreHorizontal aria-hidden="true" size={16} />}
        ariaLabel={`Actions for the folder ${folder.path}`}
        align="end"
        wide
        triggerClassName="border border-line-control inline-flex size-8 items-center justify-center rounded-control text-ink-muted hover:bg-sunken hover:text-ink"
        items={own}
      />
    ) : null;

  const counts = folder ? kindCounts(totals(folder)) : "";
  const header = (
    <PageHeader
      eyebrow={path === "" ? undefined : isPipeline ? "Folder · pipeline" : "Folder"}
      title={
        <span className="inline-flex max-w-full items-start gap-2">
          {path !== "" ? (
            <span className="mt-[0.3em] flex shrink-0">
              <FolderIcon icon={folder?.icon} size={20} />
            </span>
          ) : null}
          <span className="min-w-0">{title}</span>
        </span>
      }
      state={
        path !== "" && folder ? (
          <span className="flex flex-wrap items-center gap-2">
            {facts.draftOnly.has(path) || folder.empty ? <DraftMark draft="new" /> : null}
            {!facts.draftOnly.has(path) && !folder.empty && folder.draft ? (
              <DraftMark draft="changed" />
            ) : null}
            {paused ? <span className="text-meta text-ink-muted">Paused</span> : null}
          </span>
        ) : undefined
      }
      description={
        path === ""
          ? "The workspace's folders, and what is in each. A folder is a part of a path: inventory/reorder is in the folder inventory. Open a folder to see its title, its description and what is in it."
          : (folder?.description ?? undefined)
      }
      meta={
        path !== "" && folder ? (
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-ink-muted">
            {folder.title && folder.title !== folder.path ? (
              <Mono className="[overflow-wrap:anywhere]">{folder.path}</Mono>
            ) : null}
            <span>{keptWords(folder)}</span>
            {counts ? <span>{counts}</span> : null}
          </span>
        ) : counts ? (
          <span className="text-meta text-ink-muted">{counts}</span>
        ) : undefined
      }
      actions={
        newMenu || more ? (
          <span className="flex flex-wrap items-center gap-2">
            {newMenu}
            {more}
          </span>
        ) : undefined
      }
      toolbar={
        folder && (folder.items.length > 0 || folder.folders.length > 0) ? (
          <div className="flex flex-wrap items-center gap-3">
            <SearchBox
              label={path === "" ? "Find a resource" : `Find in ${title}`}
              placeholder="Find by title, path or kind"
              value={query}
              onChange={(value) => setQuery(value || undefined)}
              {...(searching && found
                ? { count: { shown: found.items.length + found.folders.length, of: found.of } }
                : {})}
            />
            {kinds.length > 1 ? (
              <FilterChips
                label="Kind"
                value={chosen}
                onChange={(value) => setKind(value === "all" ? undefined : value)}
                options={[
                  { value: "all", label: "All" },
                  ...kinds.map(([one, count]) => ({
                    value: one,
                    label: kindGroupTitle(one),
                    count,
                  })),
                ]}
              />
            ) : null}
          </div>
        ) : undefined
      }
    />
  );

  let body: ReactNode;
  if (!folder) body = <Loading lines={6} />;
  else if (searching) {
    body = deep.error ? (
      <ErrorState error={deep.error} what="what is in the folder" onRetry={deep.reload} />
    ) : !found ? (
      <Loading lines={4} />
    ) : found.items.filter(ofKind).length === 0 && found.folders.length === 0 ? (
      (() => {
        const said = noMatch("resources", query, () => setQuery(undefined));
        return (
          <EmptyState title={said.title} action={said.action}>
            {said.text}
          </EmptyState>
        );
      })()
    ) : (
      <Contents
        link={link}
        folders={found.folders.filter(
          (one) => chosen === "all" || (one.kinds[chosen]?.total ?? 0) > 0,
        )}
        items={found.items.filter(ofKind)}
        facts={facts}
        byKey={byKey}
        menuOf={menuOf}
        root={root}
        writable={writable}
        reload={reload}
        whole
      />
    );
  } else if (folders.length === 0 && items.length === 0 && chosen === "all") {
    body =
      path === "" ? (
        <EmptyCanvas
          title="No resources yet"
          text="Resources show here when they are deployed from the tenant's repository, or made here in a dev workspace."
          action={newMenu}
        />
      ) : (
        <EmptyCanvas
          title="Nothing is in this folder"
          text={folder.empty ? EMPTY_WORDS : "What was in it is deleted or moved in a draft."}
          action={newMenu}
        />
      );
  } else if (folders.length === 0 && items.filter(ofKind).length === 0) {
    body = (
      <EmptyState
        title="Nothing of this kind here"
        action={
          <Button size="small" onClick={() => setKind(undefined)}>
            Show all
          </Button>
        }
      >
        Select another kind, or show all.
      </EmptyState>
    );
  } else {
    body = (
      <Contents
        link={link}
        folders={folders}
        items={items.filter(ofKind)}
        facts={facts}
        byKey={byKey}
        menuOf={menuOf}
        root={root}
        writable={writable}
        reload={reload}
      />
    );
  }

  return (
    <section className="flex flex-1 flex-col gap-5" data-folder-page={path}>
      {header}
      {folder && path !== "" ? (
        // The palette offers Pin for this folder, and New folder here (#767).
        <Current
          object={{
            heading: "This folder",
            commands: writable
              ? [
                  {
                    key: "new-folder",
                    label: "New folder here",
                    icon: FolderPlus,
                    run: () => setCreating(true),
                  },
                ]
              : [],
            pin: {
              kind: "folder",
              ref: path,
              id: folder.key ?? `${workspaceId}:${path}`,
              workspaceId,
              title,
              // Said beside the title in the palette, in the code face (#767).
              ...(title !== path ? { path } : {}),
            },
          }}
        />
      ) : null}
      {body}
      {actions.dialogs}
      <NewFolder
        open={creating}
        root={root}
        link={link}
        parent={path}
        taken={(folder?.folders ?? []).map((one) => one.name)}
        onClose={() => setCreating(false)}
        onCreated={() => {
          setCreating(false);
          reload();
        }}
      />
    </section>
  );
}

/** What a search finds under a folder. Nothing while what it looks through loads. */
function useSearch(
  query: string,
  path: string,
  items: readonly FolderItem[] | undefined,
  tree: readonly FolderInfo[] | undefined,
  facts: ReturnType<typeof folderFacts>,
): { folders: FolderInfo[]; items: FolderItem[]; of: number } | undefined {
  return useMemo(() => {
    if (query.trim() === "" || !items) return undefined;
    const under = (tree ?? []).filter((one) => path === "" || one.path.startsWith(`${path}/`));
    return {
      folders: fuzzyFilter(query, under, ["title", "path", "description"]),
      items: fuzzyFilter(query, items, [
        "title",
        "path",
        (item) => kindNouns(item.kind).join(" "),
        (item) => folderWords(item.path, facts),
      ]),
      of: under.length + items.length,
    };
  }, [query, path, items, tree, facts]);
}

/** A folder that is not there, or that holds nothing the person may read: a 404 that names it. */
function MissingFolder({ path, link }: { path: string; link: string }) {
  return (
    <EmptyCanvas
      title={`There is no folder ${path}`}
      text="The folder was moved or deleted, or you are not allowed to read what is in it. A folder is there while something is in it."
      action={
        <Link to={`${link}/resources`} className="font-medium text-action">
          Open All resources
        </Link>
      }
    />
  );
}

/** A folder's sub-folders, then its items in one group for each kind. */
function Contents({
  link,
  root,
  folders,
  items,
  facts,
  byKey,
  menuOf,
  writable,
  reload,
  whole = false,
}: {
  link: string;
  root: string;
  folders: ShownFolder[];
  items: FolderItem[];
  facts: ReturnType<typeof folderFacts>;
  byKey: ReadonlyMap<string, ResourceRow>;
  menuOf: (one: FolderInfo) => MenuItem[];
  writable: boolean;
  reload: () => void;
  /** A search's results: the paths are said whole, as the items come from many folders. */
  whole?: boolean;
}) {
  // Where a sub-folder's row leads: its page, or for one a draft moves, its page at the new path.
  // One that a draft deletes has no page in the drafts' view.
  const hrefOf = (one: ShownFolder) =>
    !one.going
      ? folderHref(link, one.path)
      : one.going.mark === "moving" && one.going.to
        ? folderHref(link, one.going.to)
        : undefined;
  const folderColumns: DataColumn<ShownFolder>[] = [
    {
      header: "Folder",
      cell: (one) => {
        const to = hrefOf(one);
        return (
          <span className="flex min-w-0 items-start gap-2">
            <span className="mt-0.5 flex shrink-0">
              <FolderIcon icon={one.icon} />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                {one.going?.mark === "removing" || !to ? (
                  <span
                    className={`min-w-0 font-medium text-ink-muted [overflow-wrap:anywhere] ${one.going?.mark === "removing" ? "line-through" : ""}`}
                  >
                    {one.title || one.name}
                  </span>
                ) : (
                  <Link
                    to={to}
                    className="min-w-0 font-medium text-ink no-underline hover:underline [overflow-wrap:anywhere]"
                  >
                    {one.title || one.name}
                  </Link>
                )}
                {one.going ? (
                  <GoingMark going={one.going} />
                ) : (
                  <>
                    {facts.draftOnly.has(one.path) || one.empty ? <DraftMark draft="new" /> : null}
                    {!facts.draftOnly.has(one.path) && !one.empty && one.draft ? (
                      <DraftMark draft="changed" />
                    ) : null}
                  </>
                )}
              </span>
              {one.title && one.title !== one.path ? (
                <Mono className="text-meta text-ink-subtle [overflow-wrap:anywhere]">
                  {whole ? one.path : one.path}
                </Mono>
              ) : null}
              {one.description ? (
                <span className="text-meta text-ink-muted">{one.description}</span>
              ) : null}
              {/* What it holds, under its name: a column of its own broke words on a phone. */}
              <span className="text-meta text-ink-muted">
                {one.empty ? EMPTY_WORDS : kindCounts(totals(one))}
              </span>
            </span>
          </span>
        );
      },
    },
  ];
  const groups = itemGroups(items);
  return (
    <div className="flex flex-col gap-6">
      {folders.length > 0 ? (
        <section className="flex flex-col gap-2" aria-labelledby="folders-heading">
          <h2 id="folders-heading" className="m-0 flex items-center gap-2 text-title">
            Folders
            <span className="font-mono text-code font-normal text-ink-subtle">
              {folders.length}
            </span>
          </h2>
          <DataTable<ShownFolder>
            label="Folders"
            framed
            columns={folderColumns}
            rows={folders}
            rowKey={(one) => one.path}
            href={hrefOf}
            onOpen={(one) => {
              const to = hrefOf(one);
              if (to) navigate(to);
            }}
            {...(writable || folders.some((one) => menuOf(one).length > 0)
              ? {
                  // What the drafts take away is changed by its drafts, on Deploy.
                  actions: (one: ShownFolder) => (one.going ? [] : menuOf(one)),
                }
              : {})}
            empty={{ title: "No folders" }}
          />
        </section>
      ) : null}
      {groups.map(([kind, list]) => (
        <ItemGroup
          key={kind}
          kind={kind}
          items={list}
          link={link}
          root={root}
          byKey={byKey}
          writable={writable}
          reload={reload}
        />
      ))}
    </div>
  );
}

/** A kind's word for a column's heading: "Page", "App Builder app". */
const nounOf = (kind: string) => {
  const [one] = kindNouns(kind);
  return one.charAt(0).toUpperCase() + one.slice(1);
};

/** One kind's items: their title and path, where each is defined, its version and when it changed. */
function ItemGroup({
  kind,
  items,
  link,
  root,
  byKey,
  writable,
  reload,
}: {
  kind: string;
  items: FolderItem[];
  link: string;
  root: string;
  byKey: ReadonlyMap<string, ResourceRow>;
  writable: boolean;
  reload: () => void;
}) {
  const heading = `items-${kind}`;
  const columns: DataColumn<FolderItem>[] = [
    {
      header: nounOf(kind),
      wide: true,
      cell: (item) => {
        const mark = itemMark(item.draft);
        return (
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              {item.draft === "delete" ? (
                <span
                  className={`min-w-0 font-medium text-ink-muted [overflow-wrap:anywhere] ${item.draft === "delete" ? "line-through" : ""}`}
                >
                  {item.title || nameOf(item.path)}
                </span>
              ) : (
                <Link
                  to={objectHref(link, item.kind, item.movingTo ?? item.path)}
                  className="min-w-0 font-medium text-ink no-underline hover:underline [overflow-wrap:anywhere]"
                >
                  {item.title || nameOf(item.path)}
                </Link>
              )}
              {item.movingTo !== undefined ? (
                <GoingMark going={{ mark: "moving", to: item.movingTo }} />
              ) : (
                <DraftMark draft={mark} />
              )}
            </span>
            <Mono className="text-meta text-ink-subtle [overflow-wrap:anywhere]">{item.path}</Mono>
          </span>
        );
      },
    },
    {
      header: "Defined in",
      priority: 3,
      // The same widths in every group, so the columns line up down the page.
      width: "w-32",
      cell: (item) => {
        const row = byKey.get(item.key);
        return row ? definedWhere(row) : item.draft === "create" ? "A draft" : "";
      },
    },
    {
      header: "Version",
      priority: 3,
      width: "w-20",
      align: "end",
      cell: (item) => byKey.get(item.key)?.version ?? "",
    },
    {
      header: "Changed",
      priority: 2,
      width: "w-28",
      cell: (item) => {
        const row = byKey.get(item.key);
        return row ? <Time value={row.updatedAt} mode="ago" /> : "";
      },
    },
    ...(writable
      ? [
          {
            header: "",
            width: "w-28",
            cell: (item: FolderItem) => {
              const row = byKey.get(item.key);
              return row && item.draft !== "delete" && item.movingTo === undefined ? (
                <ResourceIdentity root={root} link={link} row={row} onDone={reload} />
              ) : null;
            },
          } satisfies DataColumn<FolderItem>,
        ]
      : []),
  ];
  return (
    <section className="flex flex-col gap-2" aria-labelledby={heading} data-kind-group={kind}>
      <h2 id={heading} className="m-0 flex items-center gap-2 text-title">
        {kindGroupTitle(kind)}
        <span className="font-mono text-code font-normal text-ink-subtle">{items.length}</span>
      </h2>
      <DataTable<FolderItem>
        label={kindGroupTitle(kind)}
        framed
        variant="static"
        columns={columns}
        rows={items}
        rowKey={(item) => item.key}
        empty={{ title: "None" }}
      />
    </section>
  );
}

/** New folder: a name and a title, saved as a draft of the folder's file. */
function NewFolder({
  open,
  root,
  link,
  parent,
  taken,
  onClose,
  onCreated,
}: {
  open: boolean;
  root: string;
  link: string;
  parent: string;
  taken: readonly string[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (!open) return;
    setName("");
    setTitle("");
    setTried(false);
    setFailed(undefined);
  }, [open]);
  const problem = newFolderProblem(name.trim(), taken);
  const path = parent ? `${parent}/${name.trim()}` : name.trim();
  const create = async () => {
    setTried(true);
    if (problem) return;
    setBusy(true);
    setFailed(undefined);
    try {
      await api.put(`${root}/drafts/${folderFilePath(path)}`, {
        kind: "folder",
        schemaVersion: 1,
        body: {},
        title: title.trim() || null,
        create: true,
      });
      notify.success(`Created the folder ${path} as a draft. ${EMPTY_WORDS}`, {
        action: { label: "Open", onClick: () => navigate(folderHref(link, path)) },
      });
      onCreated();
    } catch (caught) {
      setFailed(
        (caught as ApiError | undefined)?.code === "path_taken"
          ? `There is a folder file at ${path} already.`
          : failureText(caught),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      icon={<FolderPlus aria-hidden="true" size={20} />}
      title={parent ? `New folder in ${parent}` : "New folder"}
      description="Saved as a draft of the folder's folder.yaml. A folder is deployed once something is in it."
      footer={
        <span className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void create()}>
            Create folder
          </Button>
        </span>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <TextField
          name="folder-name"
          label="Name"
          hint={`The last part of its path${parent ? `, after ${parent}/` : ""}. Lowercase letters, digits, - and _.`}
          value={name}
          onChange={setName}
          maxLength={100}
          autoComplete="off"
          {...(tried && problem ? { error: problem } : {})}
        />
        <TextField
          name="folder-title"
          label="Title"
          hint="What people read in place of the name. Optional."
          value={title}
          onChange={setTitle}
          maxLength={200}
        />
        {failed ? <Notice tone="danger">{failed}</Notice> : null}
        {/* button-look: hidden, so that Enter in a field saves the dialog. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/**
 * The mark of what the drafts take away from this folder, in the deploy review's words:
 * "Removing", or "Moving to" and the new path.
 */
function GoingMark({ going }: { going: FolderGoing }) {
  if (going.mark === "removing") return <DraftMark draft="removed" />;
  return (
    <DraftMark draft="changed">
      {going.to ? (
        <>
          Moving to <span className="font-mono">{going.to}</span>
        </>
      ) : (
        "Moving"
      )}
    </DraftMark>
  );
}
