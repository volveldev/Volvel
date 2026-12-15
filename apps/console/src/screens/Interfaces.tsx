import { Button, Dialog, type MenuItem, Notice, TextField } from "@volvel/ui";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { ApiError, api, useLoad } from "../api.ts";
import { failureText, notify, takenText } from "../ask.tsx";
import { useNeeds } from "../kit/Can.tsx";
import { CollectionView } from "../kit/CollectionView.tsx";
import { putDraft } from "../kit/draftApi.ts";
import { useFolders } from "../kit/FolderTable.tsx";
import { nameOf } from "../kit/folderTree.ts";
import { ago } from "../kit/format.ts";
import { useRemoveDraft } from "../kit/RemoveDraftButton.tsx";
import { RowStrip, useRowActionColumns } from "../kit/rowActions.tsx";
import { DraftMark, Tag } from "../kit/status.tsx";
import { Truncate } from "../kit/Truncate.tsx";
import { Link, navigate } from "../router.tsx";
import { type Listed, slug, slugTyping } from "./builder/data.ts";
import { NAME_MAX } from "./builder/names.ts";
import { cannotRename } from "./ResourceIdentity.tsx";

/** The apps made in the console: each an interface, and the app that serves it. */
export function Interfaces({
  root,
  link,
  editable,
}: {
  root: string;
  link: string;
  /** Only a dev workspace is built in. Others are given what is promoted to them. */
  editable: boolean;
}) {
  const list = useLoad<{ items: Listed[] }>(`${root}/interfaces`);
  const apps = useLoad<{ items: { path: string; url: string }[] }>(`${root}/apps`);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string>();
  const [taken, setTaken] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<Listed>();
  const where = address || slug(title);
  const folders = useFolders(root, "interface", editable);

  const may = useNeeds({
    base: root,
    permission: "resource:write",
    alone: ["interface:write"],
    what: "this workspace's apps",
  });
  const create = editable ? (
    <Button
      variant="primary"
      disabled={!may.can}
      {...(may.reason ? { tooltip: may.reason } : {})}
      onClick={() => setCreating(true)}
    >
      Create app
    </Button>
  ) : undefined;
  const columns = useRowActionColumns<Listed>(
    [
      {
        header: "App",
        wide: true,
        cell: (row) => (
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              {/* In its folder, its own name: the folder row says the rest (#858). */}
              {editable ? (
                <Link
                  to={`${link}/screens/${row.path}`}
                  {...(nameOf(row.path) !== row.path ? { title: row.path } : {})}
                  className="min-w-0 font-mono text-code text-ink no-underline"
                >
                  <Truncate mode="middle">{nameOf(row.path)}</Truncate>
                </Link>
              ) : (
                <code
                  {...(nameOf(row.path) !== row.path ? { title: row.path } : {})}
                  className="min-w-0 font-mono text-code text-ink"
                >
                  <Truncate mode="middle">{nameOf(row.path)}</Truncate>
                </code>
              )}
              <AppDraftMark row={row} />
            </span>
            <span className="truncate text-meta text-ink-subtle">{row.title}</span>
          </span>
        ),
      },
      {
        header: "Pages",
        priority: 2,
        cell: (row) => <PagesCell row={row} />,
      },
      {
        header: "State",
        // Room for "Not published" on one line.
        width: "w-[9rem]",
        cell: (row) =>
          row.deployed ? (
            <span title="Published: deployed here">
              <Tag tone="live">{row.version ? `v${row.version}` : "Published"}</Tag>
            </span>
          ) : (
            <span className="text-attention">Not published</span>
          ),
      },
      {
        header: "Address",
        priority: 3,
        cell: (row) => {
          const url = apps.data?.items.find((app) => app.path === row.app)?.url;
          return url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              title={url}
              className="inline-flex max-w-full min-w-0 items-center gap-1 font-mono text-code text-action"
            >
              <span className="min-w-0 break-all">{shortAddress(url)}</span>
              <ArrowUpRight aria-hidden="true" size={14} className="shrink-0" />
            </a>
          ) : (
            <span className="text-ink-muted">
              {row.app ? "Once it is published" : "No app serves it"}
            </span>
          );
        },
      },
    ],
    editable
      ? (row) => (
          <AppActions
            root={root}
            link={link}
            row={row}
            onRename={() => setRenaming(row)}
            onDone={() => list.reload()}
          />
        )
      : undefined,
    { can: may.can, reload: list.reload, strip: true },
  );

  return (
    <>
      <CollectionView<Listed>
        title="App Builder"
        description="Apps over this workspace's tables, built without code: tables, cards, charts and forms, where choosing a row in one decides what another shows. A change is saved as you make it, and reaches people only when it is published."
        actions={create}
        toolbar={
          editable ? (
            may.line
          ) : (
            <Notice tone="plain">
              Apps are built in a dev workspace and promoted. Here they can be opened.
            </Notice>
          )
        }
        folders={{
          folders,
          pathOf: (row) => row.path,
          all: list.data?.items,
          noun: ["app", "apps"],
          // "4 apps · 1 not published" (#858).
          summary: (under) => {
            const unpublished = under.filter((row) => !row.deployed).length;
            return unpublished > 0 ? `${unpublished} not published` : undefined;
          },
          link,
        }}
        label="Apps"
        rows={list.data?.items}
        error={list.error}
        onRetry={list.reload}
        loading={!list.data && !list.error}
        rowKey={(row) => row.path}
        // A row opens the app in the builder, as its Open does.
        {...(editable
          ? { onSelect: (row: Listed) => navigate(`${link}/screens/${row.path}`) }
          : {})}
        empty={{
          title: "No apps made here yet",
          text: "Make one over a table of this workspace. Tables are under Data.",
          ...(create ? { action: create } : {}),
        }}
        columns={columns}
      />
      <RenameApp
        root={root}
        link={link}
        row={renaming}
        onClose={() => setRenaming(undefined)}
        onDone={() => list.reload()}
      />
      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        title="Create app"
        description="It starts with one empty page. Other builders of this workspace see the draft; people who use the app see nothing until you publish it."
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setError(undefined);
            setTaken(undefined);
            let screenMade = false;
            const path = `screens/${slug(where)}`;
            try {
              await putDraft(
                root,
                path,
                {
                  kind: "interface",
                  schemaVersion: 2,
                  body: {
                    title: title.trim(),
                    pages: [{ id: "main", title: title.trim(), widgets: [] }],
                  },
                },
                { create: true },
              );
              screenMade = true;
              await putDraft(
                root,
                slug(where),
                { kind: "app", schemaVersion: 1, body: { title: title.trim(), interface: path } },
                { create: true },
              );
              setCreating(false);
              setTitle("");
              setAddress("");
              navigate(`${link}/screens/${path}`);
            } catch (caught) {
              // The app's own address was taken after its screen was made: the screen is not left behind.
              if (screenMade) await api.delete(`${root}/drafts/${path}`).catch(() => {});
              const refused = takenText(caught);
              if (refused) setTaken(refused);
              else setError(failureText(caught));
            } finally {
              setBusy(false);
            }
          }}
        >
          <TextField
            label="Name"
            name="title"
            value={title}
            required
            maxLength={NAME_MAX}
            showCount
            onChange={(value) => {
              setTaken(undefined);
              setTitle(value);
            }}
          />
          <TextField
            label="Address"
            name="address"
            value={where}
            required
            hint="The app's address ends with this. Lower-case letters, digits and dashes."
            {...(taken ? { error: taken } : {})}
            onChange={(value) => {
              setTaken(undefined);
              setAddress(slugTyping(value));
            }}
          />
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="mt-1 flex justify-end gap-2">
            <Button onClick={() => setCreating(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={slug(where) === ""}>
              Create app
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

/** The mark beside an app's name: a draft, never published or with edits, or one that removes it. */
function AppDraftMark({ row }: { row: Listed }) {
  if (row.removing) return <DraftMark draft="removed" />;
  if (!row.draft && row.deployed) return null;
  const edited = row.editedAt ? `, edited ${ago(row.editedAt)}` : "";
  return (
    <span title={`${row.deployed ? "Edits not published" : "Not published yet"}${edited}`}>
      <DraftMark draft="changed">Draft</DraftMark>
    </span>
  );
}

/**
 * An app's address, short: its host and its own last part, with the tenant and workspace between
 * them as "…" (board 6): `fly.volvel.dev/apps/…/my-account`. The whole address is its tooltip.
 */
export function shortAddress(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length <= 2) return `${host}${pathname.replace(/\/$/, "")}`;
    return `${host}/${parts[0]}/…/${parts.at(-1)}`;
  } catch {
    return url;
  }
}

/** "4 pages · 4 tables", or "1 page · reads appointments" when it reads one table. */
function PagesCell({ row }: { row: Listed }) {
  const tables = row.tables ?? [];
  return (
    <span className="text-ink">
      {row.pages === undefined ? "—" : `${row.pages} ${row.pages === 1 ? "page" : "pages"}`}
      {tables.length === 1 ? (
        <span className="text-ink-subtle"> · reads {tables[0]}</span>
      ) : tables.length > 1 ? (
        <span className="text-ink-subtle" title={`Reads ${tables.join(", ")}`}>
          {" "}
          · {tables.length} tables
        </span>
      ) : null}
    </span>
  );
}

/**
 * An app's row actions (#860, board 6): **Open** and **Rename** on hover and on focus, and a ⋯
 * with **Delete draft** and **Delete** in red. One that the repository manages shows Rename
 * switched off, with its reason in a tooltip.
 */
function AppActions({
  root,
  link,
  row,
  onRename,
  onDone,
}: {
  root: string;
  link: string;
  row: Listed;
  onRename: () => void;
  onDone: () => void;
}) {
  const also = row.app ? [{ kind: "app", path: row.app }] : [];
  const repository = row.ownership === "code";
  const dropDraft = useRemoveDraft({
    root,
    kind: "interface",
    path: row.path,
    noun: "app",
    state: "draft",
    also,
    onDone,
  });
  const remove = useRemoveDraft({
    root,
    kind: "interface",
    path: row.path,
    noun: "app",
    state: row.removing
      ? "removed"
      : repository
        ? "repository"
        : row.deployed
          ? "deployed"
          : "draft",
    also,
    // biome-ignore lint/suspicious/noThenProperty: useRemoveDraft's own name for what follows its words
    then: `The app's address stops serving it once that is deployed.${row.draft && row.deployed ? " The edits not published are replaced by the removal. To delete only them, use Delete draft." : ""}`,
    onDone,
  });
  const why = cannotRename({ ownership: row.ownership ?? "console", path: row.path });
  const menu: MenuItem[] = [
    // Edits over what is published: thrown away, and the published app stays.
    ...(row.draft && row.deployed && !row.removing && !repository
      ? [
          {
            label: dropDraft.words.button,
            danger: true,
            disabled: dropDraft.busy,
            onSelect: () => void dropDraft.run(),
          },
        ]
      : []),
    remove.offered
      ? {
          label: remove.words.button,
          danger: !row.removing,
          disabled: remove.busy,
          onSelect: () => void remove.run(),
        }
      : {
          label: "Delete",
          danger: true,
          disabled: true,
          description: "Managed in the repository: the app is removed there.",
          onSelect: () => {},
        },
  ];
  return (
    <RowStrip label={row.path} menu={menu}>
      <Button size="small" onClick={() => navigate(`${link}/screens/${row.path}`)}>
        Open
      </Button>
      <Button
        size="small"
        disabled={why !== undefined}
        {...(why ? { tooltip: why } : {})}
        onClick={onRename}
      >
        Rename
      </Button>
    </RowStrip>
  );
}

interface Stored {
  kind: string;
  schemaVersion: number;
  body: Record<string, unknown>;
  /** Of a draft: the one the change is made over. */
  revision?: number;
}

/**
 * Changes an app's title, and only that: in the interface and in the app that
 * serves it, as one draft. The address stays, so links to it and what is
 * bound to it go on working.
 */
function RenameApp({
  root,
  link,
  row,
  onClose,
  onDone,
}: {
  root: string;
  link: string;
  row: Listed | undefined;
  onClose: () => void;
  onDone: () => void;
}) {
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setTitle(row?.title ?? "");
    setError(undefined);
  }, [row]);
  const unchanged = !row || title.trim() === row.title || title.trim() === "";
  const save = async () => {
    if (!row) return;
    setBusy(true);
    setError(undefined);
    try {
      // What each is now: its draft over what is deployed. The rest of each body is kept.
      const read = async (path: string): Promise<Stored | undefined> => {
        const missing = (caught: unknown) => {
          if (caught instanceof ApiError && caught.status === 404) return undefined;
          throw caught;
        };
        const [draft, deployed] = await Promise.all([
          api.get<Stored>(`${root}/drafts/${path}`).catch(missing),
          api.get<Stored>(`${root}/resources/${path}`).catch(missing),
        ]);
        // What is deployed has no draft's revision: the change is a new draft over it.
        return (
          draft ??
          (deployed
            ? { kind: deployed.kind, schemaVersion: deployed.schemaVersion, body: deployed.body }
            : undefined)
        );
      };
      const paths = [row.path, ...(row.app ? [row.app] : [])];
      const found = await Promise.all(paths.map(read));
      const changes = paths.flatMap((path, at) => {
        const one = found[at];
        return one
          ? [
              {
                path,
                kind: one.kind,
                schemaVersion: one.schemaVersion,
                body: { ...one.body, title: title.trim() },
                ...(one.revision ? { revision: one.revision } : {}),
              },
            ]
          : [];
      });
      if (changes.length === 0) throw new Error(`${row.path} is not there any more.`);
      await api.post(`${root}/drafts/batch`, { changes });
      notify.success(`A draft renames ${row.title} to ${title.trim()}.`, {
        action: { label: "Review and deploy", onClick: () => navigate(`${link}/release`) },
      });
      onClose();
      onDone();
    } catch (caught) {
      setError(failureText(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={row !== undefined}
      onClose={onClose}
      title={row ? `Rename ${row.title}` : "Rename"}
      description="Only its name changes. Its address does not, so links to it keep working. Nothing changes for people until you publish."
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && !unchanged) void save();
        }}
      >
        <TextField
          label="Name"
          name="title"
          value={title}
          required
          maxLength={NAME_MAX}
          showCount
          onChange={setTitle}
        />
        {row ? (
          <p className="m-0 text-meta text-ink-muted">
            The address stays <code className="font-mono">{row.app ?? row.path}</code>.
          </p>
        ) : null}
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={unchanged}>
            Save as a draft
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
