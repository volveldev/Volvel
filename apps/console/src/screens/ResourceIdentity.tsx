import { Button, Dialog, Notice, TextField } from "@volvel/ui";
import { Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api.ts";
import { failureText, notify } from "../ask.tsx";
import { putDraft } from "../kit/draftApi.ts";
import type { RenamesDraft } from "../kit/draftSave.ts";
import { keepPlace } from "../kit/focus.ts";
import { Loading } from "../kit/LoadState.tsx";
import { ownershipWord } from "../kit/ownership.ts";
import { ImpactPreview, type ImpactTable } from "../kit/pipelines.tsx";
import type { Reference } from "../kit/references.tsx";
import { navigate } from "../router.tsx";

export interface NamedResource {
  path: string;
  key: string;
  kind: string;
  title: string | null;
  ownership: string;
  /** The file in the repository that defines it, when that is known and is not the console's own. */
  definedIn: string | null;
}

/** Where a resource is defined, in the words a list has room for. */
export function definedWhere(row: NamedResource): string {
  if (row.definedIn) return `${ownershipWord(row.ownership)}, ${row.definedIn}`;
  return ownershipWord(row.ownership);
}

/** Why the console cannot rename a resource, or nothing when it can. */
export function cannotRename(row: {
  ownership: string;
  path: string;
  key?: string | undefined;
}): string | undefined {
  // A file is renamed like anything else: it moves with its resource, or says the new path.
  if (row.ownership === "code") {
    return `It is defined in the repository's code. Change its path or title there, and give it key: "${row.key ?? row.path}".`;
  }
  return undefined;
}

interface NamingDashboard {
  path: string;
  title: string;
  ownership: "ui" | "code";
  widgets: number;
}

/** The dashboards a rename of a query touches: the console's are drafted, the repository's are not. */
function NamingList({ dashboards }: { dashboards: NamingDashboard[] }) {
  const drafted = dashboards.filter((one) => one.ownership === "ui");
  const repository = dashboards.filter((one) => one.ownership === "code");
  const line = (one: NamingDashboard) => (
    <li key={one.path}>
      {one.title} <code className="font-mono text-code text-ink-muted">{one.path}</code>
      {one.widgets > 1 ? `, ${one.widgets} widgets` : ""}
    </li>
  );
  return (
    <div className="flex flex-col gap-2 text-body-sm" data-testid="naming">
      {drafted.length > 0 ? (
        <div>
          <p className="m-0 font-medium">
            {drafted.length === 1 ? "This dashboard is" : "These dashboards are"} saved as{" "}
            {drafted.length === 1 ? "a draft" : "drafts"} with the new path:
          </p>
          <ul className="m-0 ps-5">{drafted.map(line)}</ul>
        </div>
      ) : null}
      {repository.length > 0 ? (
        <div>
          <p className="m-0 font-medium">
            {repository.length === 1 ? "This dashboard is" : "These dashboards are"} the
            repository's, so {repository.length === 1 ? "it is" : "they are"} not changed here:
          </p>
          <ul className="m-0 ps-5">{repository.map(line)}</ul>
          <p className="m-0 text-ink-muted">
            Change the path in the repository. Until then its widgets find the query by its key.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** An app and an interface are titled where they are edited: the title is part of what they are. */
const titledInBody = (kind: string) => kind === "app" || kind === "interface";

interface Stored {
  kind: string;
  schemaVersion: number;
  body: Record<string, unknown>;
  key?: string;
  title?: string | null;
  revision?: number;
}

/**
 * What a resource is called: its key, which never changes, its path and its
 * title. Changing the path or the title saves a draft that keeps the key:
 * deployed, it is the same resource, with its history and what is bound to
 * it, and the old path keeps answering for a while. Nothing that runs changes
 * until the draft is deployed.
 *
 * The same button and dialog serve the list of resources and each editor.
 */
export function ResourceIdentity({
  root,
  link,
  row,
  draft,
  onDone,
  label = "Rename",
  unsaved = false,
  removing = false,
  pencil = false,
}: {
  root: string;
  /** The workspace's address in the console, for the way to the Releases screen. */
  link: string;
  /** An editor knows the path it opened and no key: the dialog reads the key itself. */
  row: Pick<NamedResource, "path" | "kind" | "ownership"> & { key?: string };
  /** In an editor of the draft, its save: what the dialog saves is then the editor's own. */
  draft?: RenamesDraft;
  /** Told the path the draft is at now, which is a new one after a rename. */
  onDone: (path: string) => void;
  label?: string;
  /** An editor with changes it has not saved: the draft renamed would not have them. */
  unsaved?: boolean;
  /** The resource is removed in the person's drafts: a name given to it would be given to nothing. */
  removing?: boolean;
  /** Drawn as a pencil beside the title it renames (F4), named `label` for the keyboard. */
  pencil?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const why = renameRefusal(row, { removing, unsaved });
  return (
    <>
      <Button
        size="small"
        {...(pencil
          ? { variant: "quiet" as const, "aria-label": label, className: "w-7 px-0" }
          : {})}
        disabled={why !== undefined}
        {...(why ? { tooltip: why } : pencil ? { tooltip: label } : {})}
        onClick={(event) => {
          opener.current = event.currentTarget;
          setOpen(true);
        }}
      >
        {pencil ? <Pencil aria-hidden="true" size={14} className="text-ink-muted" /> : label}
      </Button>
      <IdentityDialog
        root={root}
        link={link}
        row={row}
        open={open}
        onClose={() => setOpen(false)}
        opener={opener}
        {...(draft ? { draft } : {})}
        onDone={onDone}
      />
    </>
  );
}

/** Why a resource cannot be given another name or path now, or nothing when it can. */
export function renameRefusal(
  row: { ownership: string; path: string; kind: string; key?: string | undefined },
  { removing = false, unsaved = false }: { removing?: boolean; unsaved?: boolean } = {},
): string | undefined {
  return (
    cannotRename(row) ??
    (removing
      ? `The ${row.kind.replaceAll("_", " ")} is removed in your drafts. Keep it to give it another name.`
      : undefined) ??
    (unsaved ? "Save the draft first." : undefined)
  );
}

/**
 * The dialog that renames or moves a resource, opened by `ResourceIdentity`'s button or by an
 * item of a ⋯ menu. `opener` is where the keyboard goes back to once it has closed.
 */
export function IdentityDialog({
  root,
  link,
  row,
  open,
  onClose,
  opener,
  draft,
  onDone,
}: {
  root: string;
  link: string;
  row: Pick<NamedResource, "path" | "kind" | "ownership"> & { key?: string };
  open: boolean;
  onClose: () => void;
  opener: { current: HTMLElement | null };
  draft?: RenamesDraft;
  onDone: (path: string) => void;
}) {
  // A rename is told to the screen once the dialog has gone, so the screen it opens does not
  // take the dialog away mid-motion (found by the phase 23 walk, on Queries).
  const renamed = useRef<string | undefined>(undefined);
  const told = useRef(onDone);
  told.current = onDone;
  // The list a screen draws this from can change at once on a rename, and take the screen's own
  // button away before the dialog has gone: a rename that was saved is still told.
  useEffect(
    () => () => {
      const path = renamed.current;
      renamed.current = undefined;
      if (path !== undefined) told.current(path);
    },
    [],
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      onClosed={() => {
        const path = renamed.current;
        renamed.current = undefined;
        if (path !== undefined) {
          // The screen may draw itself again at the new path: the keyboard stays where it was.
          const settle = keepPlace(opener.current);
          onDone(path);
          settle();
        }
      }}
      title={`Name and path of ${row.path}`}
      description={`It stays the same ${row.kind.replaceAll("_", " ")}: its history, its data and what is bound to it come along, and ${row.path} keeps answering for 90 days. Nothing changes until the draft is deployed.`}
    >
      {open ? (
        <IdentityForm
          root={root}
          link={link}
          row={row}
          onClose={onClose}
          onDone={(path, over, revision) => {
            // At once, not when the dialog has gone: typing goes on under it as it closes.
            draft?.renamed(over, revision);
            renamed.current = path;
          }}
        />
      ) : null}
    </Dialog>
  );
}

function IdentityForm({
  root,
  link,
  row,
  onClose,
  onDone,
}: {
  root: string;
  link: string;
  row: Pick<NamedResource, "path" | "kind"> & { key?: string };
  onClose: () => void;
  /** Told the path, the revision this was saved over, if any, and the one it has now. */
  onDone: (path: string, over: number | undefined, revision: number) => void;
}) {
  const [stored, setStored] = useState<Stored>();
  const [draftRevision, setDraftRevision] = useState<number>();
  const [was, setWas] = useState("");
  const [path, setPath] = useState(row.path);
  const [title, setTitle] = useState("");
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  // For a query: the dashboards whose widgets name it, which a rename changes or leaves to the repository.
  const [naming, setNaming] = useState<NamingDashboard[]>([]);

  useEffect(() => {
    if (row.kind !== "query") return;
    let current = true;
    api
      .get<{ dashboards: NamingDashboard[] }>(`${root}/rename-effects/${row.path}`)
      .then((found) => current && setNaming(found?.dashboards ?? []))
      // What a rename would change is a help, not a condition: without it the dialog still renames.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [root, row.kind, row.path]);

  // For a model: what reads the table it builds, which a rename moves (#403). Shown before the
  // path is changed, so every reader is seen first.
  const [impact, setImpact] = useState<{ tables?: ImpactTable[]; error?: string }>({});
  const [askedImpact, setAskedImpact] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Try again asks again
  useEffect(() => {
    if (row.kind !== "model") return;
    let current = true;
    setImpact({});
    api
      .get<{ items: Reference[] }>(
        `${root}/references?kind=table&name=${encodeURIComponent(row.path)}&drafts=true`,
      )
      .then(
        (found) =>
          current &&
          setImpact({
            tables: [
              {
                path: row.path,
                builtBy: row.path,
                readers: found.items.map((one) => ({
                  kind: one.by.kind,
                  path: one.by.path,
                  how: one.how,
                  ...(one.draft ? { draft: true } : {}),
                })),
              },
            ],
          }),
      )
      .catch((error) => current && setImpact({ error: failureText(error) }));
    return () => {
      current = false;
    };
  }, [root, row.kind, row.path, askedImpact]);

  useEffect(() => {
    let current = true;
    const missing = (error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    };
    (async () => {
      // The draft is of the whole resource: what an open draft would make it, or what it is now.
      const [draft, deployed] = await Promise.all([
        api.get<Stored>(`${root}/drafts/${row.path}`).catch(missing),
        api.get<Stored>(`${root}/resources/${row.path}`).catch(missing),
      ]);
      const found = draft ?? deployed;
      if (!current) return;
      if (!found) {
        setProblem(`${row.path} is not there any more.`);
        return;
      }
      // A draft that does not speak of the title leaves the one the resource has.
      const now = (draft && draft.title !== null ? draft.title : deployed?.title) ?? "";
      setStored(found);
      setDraftRevision(draft?.revision);
      setWas(now);
      setTitle(now);
    })().catch((error) => current && setProblem(failureText(error)));
    return () => {
      current = false;
    };
  }, [root, row.path]);

  if (!stored) return problem ? <Notice tone="danger">{problem}</Notice> : <Loading />;
  const moved = path.trim() !== row.path;
  const retitled = title.trim() !== was;
  const save = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      // Based on the draft this dialog read when it opened, or on none when there was none.
      const saved = await putDraft(
        root,
        row.path,
        {
          kind: stored.kind,
          schemaVersion: stored.schemaVersion,
          body: stored.body,
          ...(moved ? { path: path.trim() } : {}),
          ...(retitled ? { title: title.trim() || null } : {}),
        },
        draftRevision !== undefined ? { revision: draftRevision } : { first: true },
      );
      notify.success(
        moved
          ? `A draft renames ${row.path} to ${path.trim()}.`
          : `A draft changes the title of ${row.path}.`,
        { action: { label: "Review and deploy", onClick: () => navigate(`${link}/release`) } },
      );
      onClose();
      onDone(path.trim(), draftRevision, saved.revision);
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && (moved || retitled) && path.trim() !== "") void save();
      }}
    >
      <div>
        <span className="block text-body-sm text-ink-muted">Key</span>
        <code className="font-mono text-code break-all">{stored.key ?? row.key ?? row.path}</code>
        <span className="block text-meta text-ink-muted">
          What the resource is, whatever it is called. It never changes.
        </span>
      </div>
      <TextField
        name="path"
        label="Path"
        value={path}
        required
        maxLength={255}
        onChange={setPath}
        hint="Where it is found: what code, addresses and tools call it by."
      />
      {titledInBody(row.kind) ? null : (
        <TextField
          name="title"
          label="Title"
          value={title}
          maxLength={200}
          onChange={setTitle}
          hint="What people read in lists. Leave it empty for none."
        />
      )}
      {moved && naming.length > 0 ? <NamingList dashboards={naming} /> : null}
      {row.kind === "model" ? (
        <div className="flex flex-col gap-1 text-body-sm">
          <ImpactPreview
            action="rename"
            link={link}
            tables={impact.tables}
            error={impact.error}
            onRetry={() => setAskedImpact((n) => n + 1)}
          />
          {impact.tables?.some((one) => one.readers.some((reader) => reader.kind === "model")) ? (
            <p className="m-0 text-ink-muted">
              A model that names it in its SQL is not changed: change its SQL to the new path, or
              its check fails at the deploy.
            </p>
          ) : null}
        </div>
      ) : null}
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          loading={busy}
          disabled={(!moved && !retitled) || path.trim() === ""}
        >
          Save as a draft
        </Button>
      </div>
    </form>
  );
}
