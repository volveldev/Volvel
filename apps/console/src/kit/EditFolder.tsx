import {
  Button,
  Notice,
  SegmentedControl,
  SideSheet,
  SortableRows,
  TextAreaField,
  TextField,
} from "@volvel/ui";
import { ArrowDownAZ } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, useLoad } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { KIND_ICON } from "./CommandPalette.tsx";
import { readDraft } from "./draftApi.ts";
import { FOLDER_ICON_NOTE, fieldsOf, folderFilePath, saveFolderFile } from "./FolderActions.tsx";
import { byKindOrder, kindGroupTitle, kindNouns } from "./folderKinds.ts";
import { type FolderInfo, orderWithin } from "./folderTree.ts";
import { FolderIcon, IconPicker } from "./IconPicker.tsx";
import { ErrorState, Loading } from "./LoadState.tsx";
import { Mono } from "./status.tsx";

/*
 * Edit folder (#859, board 5): a side panel beside the list, which stays in view. It changes a
 * folder's title, description, icon (the icon picker, #800) and order, and saves them as one draft
 * of its `folder.yaml` (decision 0031). It is the one place a folder's file is changed from, on
 * every folder's ⋯ (`FolderActions.tsx`).
 *
 * The order has a tab for each kind in the folder. A kind's list shows only that kind, so its tab
 * orders only that kind's names in the folder's one `order:` list; the other names keep their
 * places. **All** orders the whole list, as the folder page shows it.
 */

/** One name in a folder's order: a sub-folder, an item, or several at one name. */
export interface OrderEntry {
  name: string;
  /** What is at the name: `folder`, `script`, or both. */
  kinds: string[];
}

/** What is directly in a folder, as `GET …/folders/<path>` answers it. */
interface Inside {
  folders: { name: string }[];
  items: { kind: string; path: string }[];
}

/**
 * The names in a folder, in its order: what `order:` names first, in that order, then the rest as
 * the server gives them (sub-folders first, then the items).
 */
export function orderEntries(inside: Inside, said: readonly string[] | null): OrderEntry[] {
  const byName = new Map<string, OrderEntry>();
  for (const one of inside.folders) byName.set(one.name, { name: one.name, kinds: ["folder"] });
  for (const item of inside.items) {
    const name = item.path.slice(item.path.lastIndexOf("/") + 1);
    const known = byName.get(name);
    if (known) {
      if (!known.kinds.includes(item.kind)) known.kinds.push(item.kind);
    } else byName.set(name, { name, kinds: [item.kind] });
  }
  const place = (name: string) => {
    const at = (said ?? []).indexOf(name);
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  return [...byName.values()]
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => place(a.entry.name) - place(b.entry.name) || a.index - b.index)
    .map((one) => one.entry);
}

/** The tabs of the order: All, then each kind of item in the folder, with how many. */
export function orderTabs(entries: readonly OrderEntry[]): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const kind of entry.kinds) {
      if (kind !== "folder") counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  }
  return [
    { value: "all", count: entries.length },
    ...[...counts.entries()]
      .sort(([a], [b]) => byKindOrder(a, b))
      .map(([value, count]) => ({ value, count })),
  ];
}

const nameSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/**
 * Whether a save removes the folder's file: the title, the description and the icon are all
 * cleared, and one of them was there (it replaces "Remove title and description", #770).
 */
export const removesFile = (
  folder: Pick<FolderInfo, "title" | "description" | "icon">,
  next: { title: string; description: string; icon: string | null },
) =>
  !next.title.trim() &&
  !next.description.trim() &&
  !next.icon &&
  Boolean(folder.title || folder.description || folder.icon);

export function EditFolder({
  open,
  root,
  folder,
  kind,
  onClose,
  onSaved,
}: {
  open: boolean;
  /** The workspace's API root. */
  root: string;
  folder: FolderInfo | undefined;
  /** The kind of the list it was opened from: its tab of the order is the first one shown. */
  kind?: string | undefined;
  onClose: () => void;
  onSaved: () => void;
}) {
  // What is directly in the folder, as the drafts will make it: what its order can name.
  const inside = useLoad<Inside>(
    open && folder ? `${root}/folders/${folder.path}?drafts=true` : null,
  );
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  const [order, setOrder] = useState<string[] | undefined>();
  const [tab, setTab] = useState("all");
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  // Each time it opens, it starts from what the folder says now, on the tab of its list.
  useEffect(() => {
    if (!open || !folder) return;
    setTitle(folder.title ?? "");
    setDescription(folder.description ?? "");
    setIcon(folder.icon);
    setOrder(undefined);
    setTab(kind ?? "all");
    setFailed(undefined);
    setPicking(false);
  }, [open, folder, kind]);

  const entries = useMemo(
    () => (inside.data ? orderEntries(inside.data, folder?.order ?? null) : []),
    [inside.data, folder],
  );
  const tabs = useMemo(() => orderTabs(entries), [entries]);
  const shownTab = tabs.some((one) => one.value === tab) ? tab : "all";
  const whole = order ?? entries.map((entry) => entry.name);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const rows = whole
    .map((name) => byName.get(name))
    .filter((entry): entry is OrderEntry => entry !== undefined)
    .filter((entry) => shownTab === "all" || entry.kinds.includes(shownTab));
  const reorder = (names: readonly string[]) =>
    setOrder(shownTab === "all" ? [...names] : orderWithin(whole, names));

  const changed =
    folder !== undefined &&
    (title !== (folder.title ?? "") ||
      description !== (folder.description ?? "") ||
      icon !== folder.icon ||
      order !== undefined);
  // A pipeline's file says more than these fields (its `pipeline:` part): it is kept.
  const removing =
    folder !== undefined &&
    changed &&
    !folder.kinds.model?.total &&
    removesFile(folder, { title, description, icon });
  const file = folder ? `${folder.path}/folder.yaml` : "folder.yaml";

  const close = async () => {
    if (busy) return;
    if (changed) {
      const leave = await ask.confirm({
        title: "Close without saving?",
        text: `Your changes to ${folder?.path ?? "the folder"} are not saved.`,
        action: "Discard changes",
        cancel: "Stay",
        danger: true,
        elsewhere: true,
      });
      if (!leave) return;
    }
    onClose();
  };

  const remove = async (one: FolderInfo) => {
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
        : `The file of ${one.path} is deleted when you deploy.`,
    );
  };

  const save = async () => {
    if (!folder) return;
    if (!changed) {
      onClose();
      return;
    }
    setBusy(true);
    setFailed(undefined);
    try {
      if (removing) await remove(folder);
      else {
        await saveFolderFile(root, folder.path, fieldsOf(folder), {
          title: title.trim() || null,
          description: description.trim() || null,
          icon,
          // The order is written only when it was changed here: a folder with none keeps none.
          ...(order ? { order } : {}),
        });
        notify.success(`Saved the changes to ${folder.path} as a draft.`);
      }
      onSaved();
    } catch (caught) {
      setFailed(failureText(caught));
    } finally {
      setBusy(false);
    }
  };

  const shownTitle = title.trim() || folder?.name || "";
  return (
    <SideSheet
      open={open}
      onClose={() => void close()}
      icon={<FolderIcon icon={icon} size={16} />}
      title={
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 [overflow-wrap:anywhere]">{shownTitle}</span>
          {folder ? (
            <span className="min-w-0 font-mono text-code font-normal text-ink-subtle [overflow-wrap:anywhere]">
              {folder.path}/
            </span>
          ) : null}
        </span>
      }
      footer={
        <>
          <span
            data-testid="edit-folder-file"
            // It wraps inside itself beside the buttons before the buttons go under it.
            className="min-w-0 flex-1 basis-40 text-meta text-ink-muted [overflow-wrap:anywhere]"
          >
            {removing ? (
              <>
                Saving deletes <Mono>{file}</Mono>
                {folder?.order?.length ? ", and its order with it" : ""}.
              </>
            ) : (
              <>
                Saved to the draft of <Mono>{file}</Mono>
              </>
            )}
          </span>
          <span className="flex shrink-0 gap-2">
            <Button onClick={() => void close()}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={() => void save()}>
              Save
            </Button>
          </span>
        </>
      }
    >
      <div className="flex flex-col gap-5" data-testid="edit-folder">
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
          rows={3}
        />
        <div className="flex flex-col gap-1.5">
          <span className="text-body-sm font-medium" id="folder-icon-label">
            Icon
          </span>
          <span className="flex flex-wrap items-center gap-3">
            <span
              aria-hidden="true"
              className="grid size-10 shrink-0 place-items-center rounded-control border border-line-control text-ink"
            >
              <FolderIcon icon={icon} size={20} />
            </span>
            <span className="min-w-0 text-body-sm">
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
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body-sm font-medium" id="folder-order-label">
              Order
            </span>
            {tabs.length > 1 ? (
              <SegmentedControl
                label="Order of"
                size="small"
                value={shownTab}
                onChange={setTab}
                options={tabs.map((one) => ({
                  value: one.value,
                  label: one.value === "all" ? "All" : kindGroupTitle(one.value),
                  count: one.count,
                }))}
              />
            ) : null}
          </div>
          {inside.error ? (
            <ErrorState error={inside.error} what="what is in the folder" onRetry={inside.reload} />
          ) : !inside.data ? (
            <Loading lines={2} />
          ) : rows.length === 0 ? (
            <p className="m-0 text-body-sm text-ink-muted">Nothing is in the folder yet.</p>
          ) : (
            <>
              <div className="rounded-control border border-line">
                <SortableRows
                  label={`The order of ${shownTab === "all" ? "everything" : kindNouns(shownTab)[1]} in ${folder?.path ?? "the folder"}`}
                  items={rows.map((entry) => ({
                    id: entry.name,
                    label: entry.name,
                    value: entry.kinds.map((one) => kindNouns(one)[0]).join(", "),
                    ...(KIND_ICON[entry.kinds[0] ?? ""]
                      ? { icon: KIND_ICON[entry.kinds[0] ?? ""] }
                      : {}),
                  }))}
                  onReorder={reorder}
                />
              </div>
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 flex-1 text-meta text-ink-muted">
                  Drag, or Alt + ↑/↓. Lists show this order unless someone picks A–Z.
                </span>
                <Button
                  size="small"
                  variant="quiet"
                  onClick={() => reorder(rows.map((entry) => entry.name).sort(nameSort))}
                >
                  <ArrowDownAZ aria-hidden="true" size={14} />
                  Sort A–Z
                </Button>
              </div>
            </>
          )}
        </div>
        {failed ? <Notice tone="danger">{failed}</Notice> : null}
      </div>
      <IconPicker
        open={open && picking}
        title={`Select the icon of ${shownTitle}`}
        value={icon ?? undefined}
        note={FOLDER_ICON_NOTE}
        onClose={() => setPicking(false)}
        onSave={(next) => {
          setIcon(next ?? null);
          setPicking(false);
          return undefined;
        }}
      />
    </SideSheet>
  );
}
