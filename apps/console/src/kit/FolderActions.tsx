import { Button, Dialog, type MenuItem, Notice, TextField } from "@volvel/ui";
import { Move, Pencil, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { api, useLoad } from "../api.ts";
import { failureText, notify, WorkspaceLine } from "../ask.tsx";
import { navigate } from "../router.tsx";
import { putOnDraftNow, readDraft } from "./draftApi.ts";
import { EditFolder } from "./EditFolder.tsx";
import {
  type DeployedRow,
  type DraftListed,
  type FolderDeletePlan,
  goingKinds,
  planFolderDelete,
} from "./folderDelete.ts";
import { byKindOrder, kindCounts, kindGroupTitle, kindNouns } from "./folderKinds.ts";
import type { FolderInfo } from "./folderTree.ts";
import { ErrorState, Loading } from "./LoadState.tsx";
import { MoveFolder } from "./MoveFolder.tsx";
import { Mono } from "./status.tsx";

/*
 * A folder's actions (#766, decision 0031 §10; #859, board 5): the one place a folder is changed
 * from, whether from its folder page or from a kind screen's folder list (#764), so every folder's
 * ⋯ offers the same actions in the same words and order (POLISH-013).
 *
 * - **Edit folder…**: its title, description, icon and order, in a side panel (`EditFolder`),
 *   saved as a draft of its `folder.yaml` (the resource `<folder>/folder`). Clearing the title, the
 *   description and the icon deletes the file.
 * - **Move or rename…**: the folder's move (#765, `MoveFolder`). A path is both.
 * - What the place adds, such as **Pause** for a folder that is a pipeline.
 * - Last, apart and in red: **Delete folder…**, which lists every resource first, and is
 *   confirmed by typing the folder's path.
 */

/** The address of a folder's file, the resource `<folder>/folder`. */
export const folderFilePath = (folder: string) => `${folder}/folder`;

/** Said in the icon picker of a folder: where its icon shows in the console. */
export const FOLDER_ICON_NOTE =
  "The console shows the icon in the folder tree and on its folder page.";

/** What the file of a folder says, as a draft of it is saved. */
export interface FolderFileFields {
  title: string | null;
  description: string | null;
  icon: string | null;
  order: string[] | null;
}

/**
 * Saves a folder's file as a draft, from what it says now and what changes. A field left empty
 * is left out of the file. Based on the draft there is now, or on none.
 */
export async function saveFolderFile(
  root: string,
  folder: string,
  now: FolderFileFields,
  change: Partial<FolderFileFields>,
): Promise<void> {
  const next = { ...now, ...change };
  const body: Record<string, unknown> = {};
  if (next.description?.trim()) body.description = next.description.trim();
  if (next.icon) body.icon = next.icon;
  if (next.order && next.order.length > 0) body.order = next.order;
  // What else a draft of the file says (a later `pipeline:` section) is kept.
  const draft = await readDraft(root, folderFilePath(folder));
  const kept = { ...(draft?.body ?? {}) };
  for (const key of ["description", "icon", "order"]) delete kept[key];
  await putOnDraftNow(root, folderFilePath(folder), {
    kind: "folder",
    schemaVersion: 1,
    body: { ...kept, ...body },
    title: next.title?.trim() ? next.title.trim() : null,
  });
}

/** The fields of a folder, from what `GET …/folders` says of it. */
export const fieldsOf = (
  folder: Pick<FolderInfo, "title" | "description" | "icon" | "order">,
): FolderFileFields => ({
  title: folder.title,
  description: folder.description,
  icon: folder.icon,
  order: folder.order,
});

type Open = { what: "edit" | "move" | "delete"; folder: FolderInfo; kind?: string } | undefined;

/**
 * A folder's actions and the dialogs they open. `menu` gives the ⋯'s items for a folder; put
 * `dialogs` once on the screen.
 */
export function useFolderActions({
  root,
  link,
  onChanged,
  onMoved,
  onDeleted,
}: {
  /** The workspace's API root. */
  root: string;
  /** The workspace's console address. */
  link: string;
  /** Something was saved: read again. */
  onChanged: () => void;
  /** The folder was moved: where it is now. */
  onMoved?: ((from: string, to: string) => void) | undefined;
  /** The folder's deletion was saved as drafts. */
  onDeleted?: ((folder: string) => void) | undefined;
}): {
  menu: (folder: FolderInfo, extra?: MenuItem[], kind?: string) => MenuItem[];
  dialogs: ReactNode;
} {
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const folder = open?.folder;

  const menu = (one: FolderInfo, extra: MenuItem[] = [], kind?: string): MenuItem[] => {
    const holds = kindCounts(
      Object.fromEntries(
        Object.entries(one.kinds)
          // A folder's own file, and a pipeline's, go with it, but are not counted as what it holds.
          .filter(([name]) => name !== "folder" && name !== "pipeline")
          .map(([name, count]) => [name, count.total]),
      ),
    );
    return [
      {
        label: "Edit folder…",
        icon: <Pencil aria-hidden="true" size={16} />,
        description: "Title, description, icon, order",
        onSelect: () => setOpen({ what: "edit", folder: one, ...(kind ? { kind } : {}) }),
      },
      // A folder made only by a draft has nothing in it to move yet.
      ...(one.empty
        ? []
        : [
            {
              label: "Move or rename…",
              icon: <Move aria-hidden="true" size={16} />,
              description: <span className="font-mono">{one.path}</span>,
              onSelect: () => setOpen({ what: "move", folder: one }),
            },
          ]),
      ...extra,
      {
        label: "Delete folder…",
        icon: <Trash2 aria-hidden="true" size={16} />,
        description: holds || "Nothing is in it",
        danger: true,
        separated: true,
        onSelect: () => setOpen({ what: "delete", folder: one }),
      },
    ];
  };

  const dialogs = (
    <>
      <EditFolder
        open={open?.what === "edit"}
        root={root}
        folder={open?.what === "edit" ? folder : undefined}
        kind={open?.kind}
        onClose={close}
        onSaved={() => {
          close();
          onChanged();
        }}
      />
      <MoveFolder
        open={open?.what === "move"}
        root={root}
        link={link}
        from={open?.what === "move" ? folder?.path : undefined}
        mode="both"
        onClose={close}
        onMoved={(to) => {
          const from = folder?.path;
          onChanged();
          if (from !== undefined) onMoved?.(from, to);
        }}
      />
      <DeleteFolder
        open={open?.what === "delete"}
        root={root}
        link={link}
        folder={open?.what === "delete" ? folder : undefined}
        onClose={close}
        onDeleted={(path) => {
          close();
          onChanged();
          onDeleted?.(path);
        }}
      />
    </>
  );
  return { menu, dialogs };
}

/** The most one batch of drafts saves (`POST …/drafts/batch`). */
const BATCH_LIMIT = 500;

/**
 * Delete folder and everything in it: every resource in the folder is listed first, by kind, with
 * what stays and why. Typing the folder's path offers the button, which saves one batch of drafts
 * that delete them. The deploy review shows the batch as one deleted folder, and one **Delete N
 * drafts** there takes it back.
 */
function DeleteFolder({
  open,
  root,
  link,
  folder,
  onClose,
  onDeleted,
}: {
  open: boolean;
  root: string;
  link: string;
  folder: FolderInfo | undefined;
  onClose: () => void;
  onDeleted: (folder: string) => void;
}) {
  const deployed = useLoad<{ items: DeployedRow[] }>(open && folder ? `${root}/resources` : null);
  const drafts = useLoad<{ items: DraftListed[] }>(open && folder ? `${root}/drafts` : null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (open) {
      setTyped("");
      setFailed(undefined);
    }
  }, [open]);
  const plan = useMemo<FolderDeletePlan | undefined>(
    () =>
      folder && deployed.data && drafts.data
        ? planFolderDelete(folder.path, deployed.data.items, drafts.data.items)
        : undefined,
    [folder, deployed.data, drafts.data],
  );
  const count = plan?.goes.filter((one) => one.kind !== "folder").length ?? 0;
  const tooMany = plan !== undefined && plan.changes.length > BATCH_LIMIT;
  const ready =
    plan !== undefined && plan.changes.length > 0 && !tooMany && typed === folder?.path && !busy;
  const error = deployed.error ?? drafts.error;

  const go = async () => {
    if (!ready || !folder || !plan) return;
    setBusy(true);
    setFailed(undefined);
    try {
      await api.post(`${root}/drafts/batch`, { changes: plan.changes });
      notify.success(
        `Saved the deletion of ${folder.path} as drafts. Deploy them to delete the folder.`,
        { action: { label: "Open Deploy", onClick: () => navigate(`${link}/release`) } },
      );
      onDeleted(folder.path);
    } catch (caught) {
      setFailed(failureText(caught));
      deployed.reload();
      drafts.reload();
    } finally {
      setBusy(false);
    }
  };

  const byKind = new Map<string, FolderDeletePlan["goes"]>();
  for (const one of plan?.goes ?? []) {
    const list = byKind.get(one.kind) ?? [];
    list.push(one);
    byKind.set(one.kind, list);
  }
  const action =
    count > 0 ? `Delete ${count === 1 ? "1 resource" : `${count} resources`}` : "Delete";
  return (
    <Dialog
      open={open}
      onClose={onClose}
      icon={<Trash2 aria-hidden="true" size={20} />}
      title={folder ? `Delete ${folder.path} and everything in it?` : "Delete folder"}
      description="Each resource gets a draft that deletes it. Nothing is deleted until you deploy the drafts. A rollback to an earlier version restores them."
      size="wide"
      footer={
        <span className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            loading={busy}
            disabled={!ready}
            onClick={() => void go()}
            data-testid="delete-folder-go"
          >
            {action}
          </Button>
        </span>
      }
    >
      <div className="flex min-w-0 flex-col gap-4 text-body-sm" data-testid="delete-folder">
        <WorkspaceLine />
        {error ? (
          <ErrorState
            error={error}
            what="what is in the folder"
            onRetry={() => {
              deployed.reload();
              drafts.reload();
            }}
          />
        ) : !plan ? (
          <Loading lines={3} />
        ) : (
          <>
            {plan.goes.length === 0 && plan.stays.length === 0 ? (
              <p className="m-0 text-ink-muted">Nothing is in the folder.</p>
            ) : null}
            {count > 0 ? (
              <section className="flex flex-col gap-2">
                <h3 className="m-0 text-body font-medium">
                  {count === 1 ? "1 resource goes" : `${count} resources go`}:{" "}
                  {kindCounts(goingKinds(plan.goes))}
                </h3>
                <div className="flex max-h-64 flex-col gap-3 overflow-y-auto">
                  {[...byKind.keys()]
                    .filter((kind) => kind !== "folder" && kind !== "pipeline")
                    .sort(byKindOrder)
                    .map((kind) => (
                      <div key={kind} className="flex flex-col gap-1">
                        <span className="text-meta font-medium text-ink-muted">
                          {kindGroupTitle(kind)}
                        </span>
                        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                          {(byKind.get(kind) ?? []).map((one) => (
                            <li
                              key={one.path}
                              className="flex min-w-0 flex-wrap items-baseline gap-x-2"
                            >
                              <Mono>{one.path}</Mono>
                              {one.title ? (
                                <span className="text-ink-muted">{one.title}</span>
                              ) : null}
                              {one.draftOnly ? (
                                <span className="text-meta text-ink-muted">
                                  only a draft: the draft is deleted
                                </span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                </div>
              </section>
            ) : null}
            {plan.stays.length > 0 ? (
              <Notice tone="attention">
                {plan.stays.length === 1
                  ? "1 resource stays, because the repository's code defines it. Delete it in the repository: "
                  : `${plan.stays.length} resources stay, because the repository's code defines them. Delete them in the repository: `}
                {plan.stays.map((one, index) => (
                  <span key={one.path}>
                    {index > 0 ? ", " : ""}
                    <Mono>{one.path}</Mono>
                  </span>
                ))}
                .
              </Notice>
            ) : null}
            {plan.beside.map((one) => (
              <p key={one.path} className="m-0 text-ink-muted">
                The {kindNouns(one.kind)[0]} <Mono>{one.path}</Mono> is beside this folder, not in
                it. It stays.
              </p>
            ))}
            {tooMany ? (
              <Notice tone="danger">
                This needs {plan.changes.length} drafts. One batch saves at most {BATCH_LIMIT}.
                Delete a part of the folder first.
              </Notice>
            ) : null}
            {plan.changes.length > 0 && !tooMany && folder ? (
              <TextField
                name="delete-folder-confirm"
                label={`Type ${folder.path} to confirm`}
                value={typed}
                onChange={setTyped}
                autoComplete="off"
              />
            ) : null}
            {failed ? <Notice tone="danger">{failed}</Notice> : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
