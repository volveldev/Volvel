import {
  Button,
  Dialog,
  type MenuItem,
  Notice,
  pageIconOf,
  SortableRows,
  TextAreaField,
  TextField,
} from "@volvel/ui";
import { Folder, FolderPen, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { api, useLoad } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { navigate } from "../router.tsx";
import { putOnDraftNow, readDraft } from "./draftApi.ts";
import {
  type DeployedRow,
  type DraftListed,
  type FolderDeletePlan,
  goingKinds,
  planFolderDelete,
} from "./folderDelete.ts";
import { byKindOrder, kindCounts, kindGroupTitle, kindNouns } from "./folderKinds.ts";
import type { FolderInfo } from "./folderTree.ts";
import { IconPicker, isSiteIcon, SiteIcon } from "./IconPicker.tsx";
import { ErrorState, Loading } from "./LoadState.tsx";
import { MoveFolder } from "./MoveFolder.tsx";
import { Mono } from "./status.tsx";

/*
 * A folder's actions (#766, decision 0031 §10): the one place a folder is changed from, whether
 * from its folder page or from a kind screen's folder tree (#764), so every folder's ⋯ offers the
 * same actions in the same words and order (POLISH-013).
 *
 * - **Edit details…**: its title, description, icon and order, saved as a draft of its
 *   `folder.yaml` (the resource `<folder>/folder`).
 * - **Edit icon…**: the icon alone, with the icon picker (#800).
 * - **Move…** and **Rename…**: the folder's move (#765, `MoveFolder`).
 * - What the place adds, such as **Pause** for a folder that is a pipeline.
 * - Last, what removes: **Remove title and description**, which deletes its file only, and
 *   **Delete folder and everything in it…**, which lists every resource first, and is confirmed by
 *   typing the folder's path.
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

/** A folder's icon, drawn: its own, or a folder. */
export function FolderIcon({
  icon,
  size = 16,
}: {
  icon: string | null | undefined;
  size?: number;
}) {
  if (isSiteIcon(icon)) return <SiteIcon name={icon} size={size} className="text-ink-muted" />;
  const Icon = pageIconOf(icon ?? undefined) ?? Folder;
  return <Icon aria-hidden="true" size={size} className="shrink-0 text-ink-muted" />;
}

type Open =
  | { what: "details" | "icon" | "move" | "rename" | "delete"; folder: FolderInfo }
  | undefined;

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
}): { menu: (folder: FolderInfo, extra?: MenuItem[]) => MenuItem[]; dialogs: ReactNode } {
  const [open, setOpen] = useState<Open>();
  const close = () => setOpen(undefined);
  const folder = open?.folder;

  const removeFile = async (one: FolderInfo) => {
    const sure = await ask.confirm({
      title: `Remove the title and description of ${one.path}?`,
      text: `The folder's file, ${one.path}/folder.yaml, is deleted once this is deployed. The folder is then called ${one.name}, with no description, icon or order. What is in it stays.`,
      action: "Remove title and description",
      danger: true,
    });
    if (!sure) return;
    try {
      const draft = await readDraft(root, folderFilePath(one.path));
      await api.post(`${root}/drafts/batch`, {
        changes: [
          {
            path: folderFilePath(one.path),
            kind: "folder",
            deleted: true,
            ...(draft ? { revision: draft.revision } : {}),
          },
        ],
      });
      notify.success(
        one.empty || (draft && !one.key)
          ? `Deleted the draft of the file of ${one.path}.`
          : `The title and description of ${one.path} are removed when you deploy.`,
      );
      onChanged();
    } catch (caught) {
      notify.error(caught);
    }
  };

  const menu = (one: FolderInfo, extra: MenuItem[] = []): MenuItem[] => [
    { label: "Edit details…", onSelect: () => setOpen({ what: "details", folder: one }) },
    { label: "Edit icon…", onSelect: () => setOpen({ what: "icon", folder: one }) },
    // A folder made only by a draft has nothing in it to move yet.
    ...(one.empty
      ? []
      : [
          { label: "Move…", onSelect: () => setOpen({ what: "move", folder: one }) },
          { label: "Rename…", onSelect: () => setOpen({ what: "rename", folder: one }) },
        ]),
    ...extra,
    ...(one.key !== null
      ? [
          {
            label: "Remove title and description",
            danger: true,
            separated: true,
            onSelect: () => void removeFile(one),
          },
        ]
      : []),
    {
      label: "Delete folder and everything in it…",
      danger: true,
      ...(one.key === null ? { separated: true } : {}),
      onSelect: () => setOpen({ what: "delete", folder: one }),
    },
  ];

  const dialogs = (
    <>
      <FolderDetails
        open={open?.what === "details"}
        root={root}
        folder={open?.what === "details" ? folder : undefined}
        onClose={close}
        onSaved={() => {
          close();
          onChanged();
        }}
      />
      <IconPicker
        open={open?.what === "icon"}
        title={folder ? `Edit the icon of ${folder.title || folder.name}` : "Edit icon"}
        value={folder?.icon ?? undefined}
        note={FOLDER_ICON_NOTE}
        onClose={close}
        onSave={async (icon) => {
          if (!folder) return undefined;
          try {
            await saveFolderFile(root, folder.path, fieldsOf(folder), { icon: icon ?? null });
            notify.success(
              icon
                ? `${folder.title || folder.name} has the icon ${icon} in a draft.`
                : `${folder.title || folder.name} has no icon in a draft.`,
            );
            close();
            onChanged();
            return undefined;
          } catch (caught) {
            return failureText(caught);
          }
        }}
      />
      <MoveFolder
        open={open?.what === "move" || open?.what === "rename"}
        root={root}
        link={link}
        from={open?.what === "move" || open?.what === "rename" ? folder?.path : undefined}
        mode={open?.what === "rename" ? "rename" : "move"}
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

/** One name in a folder's order: a sub-folder, an item, or both at one name. */
interface OrderEntry {
  name: string;
  label: string;
  what: string;
}

/**
 * Edit details: a folder's title, description, icon and order, saved as one draft of its file.
 * The order is the folder's sub-folders and items together, dragged or moved with Alt and an
 * arrow key, as the docs tree's are.
 */
function FolderDetails({
  open,
  root,
  folder,
  onClose,
  onSaved,
}: {
  open: boolean;
  root: string;
  folder: FolderInfo | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  // What is directly in the folder, as the drafts will make it: what its order can name.
  const inside = useLoad<{
    folders: { name: string; title: string | null }[];
    items: { kind: string; path: string; title: string | null }[];
  }>(open && folder ? `${root}/folders/${folder.path}?drafts=true` : null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  const [order, setOrder] = useState<string[] | undefined>();
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  // Each time it opens, it starts from what the folder says now.
  useEffect(() => {
    if (!open || !folder) return;
    setTitle(folder.title ?? "");
    setDescription(folder.description ?? "");
    setIcon(folder.icon);
    setOrder(undefined);
    setFailed(undefined);
  }, [open, folder]);

  const entries = useMemo<OrderEntry[]>(() => {
    const data = inside.data;
    if (!data) return [];
    const byName = new Map<string, OrderEntry>();
    // The server gives each list in the folder's order: sub-folders first, then the items.
    for (const one of data.folders) {
      byName.set(one.name, { name: one.name, label: one.title || one.name, what: "folder" });
    }
    for (const item of data.items) {
      const name = item.path.slice(item.path.lastIndexOf("/") + 1);
      const known = byName.get(name);
      const noun = kindNouns(item.kind)[0];
      if (known) known.what = `${known.what} and ${noun}`;
      else byName.set(name, { name, label: item.title || name, what: noun });
    }
    const said = folder?.order ?? [];
    const place = (name: string) => {
      const at = said.indexOf(name);
      return at < 0 ? Number.MAX_SAFE_INTEGER : at;
    };
    return [...byName.values()]
      .map((entry, index) => ({ entry, index }))
      .sort((a, b) => place(a.entry.name) - place(b.entry.name) || a.index - b.index)
      .map((one) => one.entry);
  }, [inside.data, folder]);
  const shown = order
    ? order
        .map((name) => entries.find((entry) => entry.name === name))
        .filter((entry): entry is OrderEntry => entry !== undefined)
    : entries;

  const save = async () => {
    if (!folder) return;
    setBusy(true);
    setFailed(undefined);
    try {
      await saveFolderFile(root, folder.path, fieldsOf(folder), {
        title: title.trim() || null,
        description: description.trim() || null,
        icon,
        // The order is written only when it was changed here: a folder with none keeps none.
        ...(order ? { order } : {}),
      });
      notify.success(`Saved the details of ${folder.path} as a draft.`);
      onSaved();
    } catch (caught) {
      setFailed(failureText(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open={open && !picking}
        onClose={onClose}
        icon={<FolderPen aria-hidden="true" size={20} />}
        title={folder ? `Edit the details of ${folder.path}` : "Edit details"}
        description="Saved as a draft of the folder's folder.yaml. Nothing changes until you deploy it."
        size="wide"
        footer={
          <span className="flex flex-wrap justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void save()}>
              Save
            </Button>
          </span>
        }
      >
        <div className="flex flex-col gap-4" data-testid="folder-details">
          <TextField
            name="folder-title"
            label="Title"
            {...(folder ? { hint: `Without one, the folder is called ${folder.name}.` } : {})}
            value={title}
            onChange={setTitle}
            maxLength={200}
          />
          <TextAreaField
            name="folder-description"
            label="Description"
            value={description}
            onChange={setDescription}
            rows={2}
          />
          <div className="flex flex-col gap-1.5">
            <span className="text-body-sm font-medium" id="folder-icon-label">
              Icon
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <span className="flex min-w-0 items-center gap-2 text-body-sm">
                <FolderIcon icon={icon} />
                {icon ? <Mono>{icon}</Mono> : <span className="text-ink-muted">No icon</span>}
              </span>
              <Button
                size="small"
                aria-describedby="folder-icon-label"
                onClick={() => setPicking(true)}
              >
                Select icon…
              </Button>
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-body-sm font-medium">Order</span>
            <span className="text-meta text-ink-muted">
              Drag a name, or press Alt and the up or down arrow on it. What the order leaves out
              comes after it, by title.
            </span>
            {inside.error ? (
              <ErrorState
                error={inside.error}
                what="what is in the folder"
                onRetry={inside.reload}
              />
            ) : !inside.data ? (
              <Loading lines={2} />
            ) : shown.length === 0 ? (
              <p className="m-0 text-body-sm text-ink-muted">Nothing is in the folder yet.</p>
            ) : (
              <div className="max-h-72 overflow-y-auto rounded-control border border-line">
                <SortableRows
                  label={`The order of ${folder?.path ?? "the folder"}`}
                  items={shown.map((entry) => ({
                    id: entry.name,
                    label: entry.label,
                    sub: `${entry.name}, ${entry.what}`,
                  }))}
                  onReorder={setOrder}
                />
              </div>
            )}
          </div>
          {failed ? <Notice tone="danger">{failed}</Notice> : null}
        </div>
      </Dialog>
      <IconPicker
        open={open && picking}
        title={folder ? `Select the icon of ${folder.title || folder.name}` : "Select icon"}
        value={icon ?? undefined}
        note={FOLDER_ICON_NOTE}
        onClose={() => setPicking(false)}
        onSave={(next) => {
          setIcon(next ?? null);
          setPicking(false);
          return undefined;
        }}
      />
    </>
  );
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
