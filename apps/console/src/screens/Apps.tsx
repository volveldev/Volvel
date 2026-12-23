import { type PageWidget, widgetTables } from "@volvel/manifest";
import * as fuzzy from "@volvel/markup/fuzzy";
import { Button, Notice, SelectField, SideSheet, Tabs, TermText } from "@volvel/ui";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { api, useLoad, useLoadOf } from "../api.ts";
import { ask, failureText, noteWaiting } from "../ask.tsx";
import { useNeeds } from "../kit/Can.tsx";
import { CollectionView } from "../kit/CollectionView.tsx";
import type { SortState } from "../kit/DataTable.tsx";
import { useFolders } from "../kit/FolderTable.tsx";
import { bytes, count } from "../kit/format.ts";
import { ErrorState, Pending } from "../kit/LoadState.tsx";
import { FilterChips, Inspector, KeyValues } from "../kit/layout.tsx";
import { consoleLink, OwnName } from "../kit/objects.tsx";
import { ownedInWord } from "../kit/ownership.ts";
import { RemoveDraftButton } from "../kit/RemoveDraftButton.tsx";
import { noMatch, SearchBox } from "../kit/SearchBox.tsx";
import { DraftMark, Mono, OwnershipTag, Tag } from "../kit/status.tsx";
import { useRecordRecent } from "../recent.ts";
import { useUrlParam } from "../router.tsx";

export interface AppSummary {
  id: string;
  path: string;
  title: string;
  description: string | null;
  url: string;
  domains: { hostname: string; url: string; enabled: boolean }[];
  files: number;
  bytes: number;
  /** Who is bound at the app itself: "anyone", "every end user", an email or a group's name. */
  access: string[];
  /** Who a binding at the workspace or at the tenant lets open it, and every other app. */
  broaderAccess?: { scope: "workspace" | "tenant"; label: string }[];
  /** False for a documentation app that is switched off: kept, and not served. */
  published?: boolean;
  builtWith?: "code" | "builder" | "docs";
  /** `code`: defined in the repository and removed there. */
  ownership?: string;
  /** For a docs app: the folder of pages it serves. */
  docs?: string | null;
  interface?: string | null;
  /** The tables it reads: declared by its code, or its interface's widgets. */
  reads?: string[];
}

interface TableInfo {
  name: string;
  policy: { type: string };
}

const POLICY: Record<string, string> = {
  open: "everyone it is shared with sees every row",
  owner: "each person sees the rows they own",
  rules: "the table's row rules decide, person by person",
};

/** How many rows of a table someone in a group sees, worked out as that group would. */
function RowsFor({ root, table, group }: { root: string; table: string; group: string }) {
  const counted = useLoadOf<{ items: { values: { count?: number } }[] }>(
    `${root}/aggregate/${table}?asGroup=${group}`,
  );
  if (counted.error) return <span className="text-ink-subtle">—</span>;
  if (!counted.data) return <span className="text-ink-subtle">…</span>;
  return <span className="font-mono text-code">{counted.data.items[0]?.values.count ?? 0}</span>;
}

const SCOPE = { workspace: "whole workspace", tenant: "whole tenant" } as const;

/** Everyone an app is open to, at the app and by a binding that reaches all apps. */
const openTo = (app: AppSummary) => [
  ...app.access,
  ...(app.broaderAccess ?? []).map((one) => `${one.label} (${SCOPE[one.scope]})`),
];
const isPublic = (app: AppSummary) =>
  app.access.includes("anyone") || (app.broaderAccess ?? []).some((one) => one.label === "anyone");

const external = (url: string, text: string) => (
  <a href={url} target="_blank" rel="noreferrer" className="break-all text-action">
    {text}
  </a>
);

export const size = (n: number) => bytes(n);

interface Binding {
  id: string;
  scopeType: string;
  resourceId: string | null;
  principalType: string;
  principalId: string | null;
  principalLabel: string;
  roleId?: string;
  roleName: string;
  managedByResource: boolean;
}
interface Named {
  id: string;
  name: string;
  builtin?: boolean;
}
interface Stored {
  id: string;
  kind: string;
  path: string;
  body: { interface?: string; pages?: { widgets: PageWidget[] }[] };
}

/**
 * Who may open one app. Opening an app made in the console is no use without
 * reading its tables, so sharing gives both: the app, and each table it shows.
 * Which rows a person then sees is the business of each table's row rules.
 */
function ShareDialog({
  root,
  app,
  onClose,
  onChanged,
}: {
  root: string;
  app: AppSummary | undefined;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [base = "", workspaceId = ""] = root.split("/workspaces/");
  const open = app !== undefined;
  const bindings = useLoad<{ items: Binding[] }>(
    open ? `${base}/bindings?workspaceId=${workspaceId}` : null,
  );
  const resources = useLoad<{ items: Stored[] }>(open ? `${root}/resources` : null);
  const groups = useLoad<{ items: Named[] }>(open ? `${base}/groups?limit=200` : null);
  const endUserGroups = useLoad<{ items: Named[] }>(
    open ? `${base}/end-user-groups?limit=200` : null,
  );
  const roles = useLoad<{ items: Named[] }>(open ? `${base}/roles?limit=200` : null);
  const apps = useLoad<{ items: AppSummary[] }>(open ? `${root}/apps` : null);
  const [who, setWho] = useState("end_users");
  const [may, setMay] = useState("portal_reader");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const stored = resources.data?.items ?? [];
  const shown = stored.find(
    (one) =>
      one.kind === "interface" && one.path === stored.find((x) => x.id === app?.id)?.body.interface,
  );
  // The tables its widgets read from menus: a saved query names its own, and is shared with them.
  const tablePaths =
    app?.reads ?? widgetTables((shown?.body.pages ?? []).flatMap((page) => page.widgets)).sort();
  const tableInfo = useLoad<{ items: TableInfo[] }>(open ? `${root}/tables` : null);
  const [tab, setTab] = useState("who");
  const tables = stored.filter((one) => one.kind === "table" && tablePaths.includes(one.path));
  const targets = app ? [app.id, ...tables.map((table) => table.id)] : [];
  const atApp = (bindings.data?.items ?? []).filter(
    (binding) => binding.scopeType === "resource" && binding.resourceId === app?.id,
  );
  // The portal roles are the built-in ones: a role of a workspace may be called the same.
  const portalRole = (name: string) =>
    roles.data?.items.find((role) => role.builtin && role.name === name);
  const options = [
    { value: "end_users", label: "Every end user who signs in" },
    ...(endUserGroups.data?.items ?? []).map((group) => ({
      value: `end_user_group:${group.id}`,
      label: `End users in ${group.name}`,
    })),
    ...(groups.data?.items ?? []).map((group) => ({
      value: `group:${group.id}`,
      label: `Members in ${group.name}`,
    })),
    { value: "anonymous", label: "Anyone, without signing in" },
  ];
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await action();
      bindings.reload();
      onChanged();
    } catch (error) {
      if (noteWaiting(error)) onChanged();
      else setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  };

  const audienceGroups = atApp.filter(
    (binding) => binding.principalType === "group" || binding.principalType === "end_user_group",
  );

  const who_ = (
    <div className="flex flex-col gap-4 pt-4">
      <div className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2">
        <span>Staff whose role lets them read this workspace</span>
        <span className="text-meta text-ink-subtle">always</span>
      </div>
      {(app?.broaderAccess ?? []).map((one) => (
        <div
          key={`${one.scope}:${one.label}`}
          className="flex items-center justify-between gap-2 rounded-control border border-line px-3 py-2"
        >
          <span>
            {one.label}{" "}
            <span className="text-ink-muted">may open every app of the {SCOPE[one.scope]}</span>
          </span>
          <span className="text-meta text-ink-subtle">under Access</span>
        </div>
      ))}
      {bindings.data === undefined ? (
        // Not read yet, or not readable: neither is the same as shared with nobody.
        <Pending of={bindings} what="who the app is shared with" />
      ) : atApp.length === 0 ? (
        <p className="m-0 text-ink-muted">Nobody else yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {atApp.map((binding) => (
            <li
              key={binding.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2"
            >
              <span>
                {binding.principalLabel}{" "}
                <span className="text-ink-muted">
                  {binding.roleId !== undefined &&
                  binding.roleId === portalRole("portal_reader")?.id
                    ? "may read"
                    : binding.roleId !== undefined &&
                        binding.roleId === portalRole("portal_user")?.id
                      ? "may read and change"
                      : `as ${binding.roleName}`}
                </span>
              </span>
              {binding.managedByResource ? (
                <OwnershipTag place="repository" />
              ) : (
                <Button
                  size="small"
                  // What it takes away with the app depends on the other apps and the tables.
                  disabled={busy || !apps.data || !resources.data}
                  aria-label={`Stop sharing with ${binding.principalLabel}`}
                  onClick={async () => {
                    // The same people's access to the app's tables goes with it.
                    const theirs = (bindings.data?.items ?? []).filter(
                      (other) =>
                        !other.managedByResource &&
                        other.scopeType === "resource" &&
                        targets.includes(other.resourceId ?? "") &&
                        other.principalType === binding.principalType &&
                        other.principalId === binding.principalId &&
                        other.roleName === binding.roleName,
                    );
                    // A table another app of the workspace reads, which is shared the same way,
                    // stays: that app would stop working for them.
                    const usedElsewhere = (one: Binding) => {
                      const path = tables.find((table) => table.id === one.resourceId)?.path;
                      if (!path) return [];
                      return (apps.data?.items ?? []).filter(
                        (other) =>
                          other.id !== app?.id &&
                          other.reads?.includes(path) &&
                          (bindings.data?.items ?? []).some(
                            (held) =>
                              held.resourceId === other.id &&
                              held.principalType === binding.principalType &&
                              held.principalId === binding.principalId &&
                              held.roleName === binding.roleName,
                          ),
                      );
                    };
                    const kept = new Set<string>();
                    const keptFor = new Set<string>();
                    for (const one of theirs) {
                      if (one.resourceId === app?.id) continue;
                      const others = usedElsewhere(one);
                      if (others.length === 0) continue;
                      kept.add(one.id);
                      for (const other of others) keptFor.add(other.title);
                    }
                    const tablesToo = theirs.filter(
                      (one) => one.resourceId !== app?.id && !kept.has(one.id),
                    ).length;
                    const sure = await ask.confirm({
                      title: `Stop sharing ${app?.title ?? "the app"} with ${binding.principalLabel}?`,
                      text: `${
                        tablesToo > 0
                          ? `They lose the app, and their access to its ${tablesToo} table${tablesToo === 1 ? "" : "s"} goes with it.`
                          : "They lose the app."
                      }${
                        kept.size > 0
                          ? ` ${kept.size} table${kept.size === 1 ? " stays" : "s stay"}, for ${keptFor.size} other app${keptFor.size === 1 ? "" : "s"} that use${keptFor.size === 1 ? "s" : ""} ${kept.size === 1 ? "it" : "them"}: ${[...keptFor].join(", ")}.`
                          : ""
                      }`,
                      action: "Stop sharing",
                      danger: true,
                    });
                    if (!sure) return;
                    await run(async () => {
                      for (const one of theirs) {
                        if (!kept.has(one.id)) await api.delete(`${base}/bindings/${one.id}`);
                      }
                    });
                  }}
                >
                  Stop sharing
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {resources.error || apps.error ? (
        <ErrorState
          error={resources.error ?? apps.error}
          what={resources.error ? "the app's tables" : "the other apps"}
          help={
            resources.error
              ? "Share and Stop sharing are off until this loads: both also change who may read the app's tables."
              : "Stop sharing is off until this loads: a table that another app uses must stay shared."
          }
          onRetry={() => {
            if (resources.error) void resources.reload();
            if (apps.error) void apps.reload();
          }}
        />
      ) : null}
      {roles.error ? (
        <ErrorState
          error={roles.error}
          what="the roles"
          help="Share is off until this loads."
          onRetry={roles.reload}
        />
      ) : null}
      <form
        className="flex flex-col gap-3 border-line border-t pt-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const [principalType, principalId] = who.split(":");
            const roleId = portalRole(may)?.id;
            if (!roleId) throw new Error("The role for this was not found.");
            for (const resourceId of targets) {
              const held = (bindings.data?.items ?? []).some(
                (binding) =>
                  binding.resourceId === resourceId &&
                  binding.principalType === principalType &&
                  binding.principalId === (principalId ?? null) &&
                  binding.roleId === roleId,
              );
              if (held) continue;
              await api.post(`${base}/bindings`, {
                workspaceId,
                resourceId,
                principalType,
                ...(principalId ? { principalId } : {}),
                roleId,
              });
            }
          });
        }}
      >
        <span className="text-label text-ink-subtle uppercase">Add an audience</span>
        <SelectField
          label="Share with"
          name="who"
          value={who}
          options={options}
          onChange={setWho}
        />
        <SelectField
          label="They may"
          name="may"
          value={may}
          options={[
            { value: "portal_reader", label: "Read" },
            { value: "portal_user", label: "Read and change" },
          ]}
          onChange={setMay}
        />
        <p className="m-0 text-meta text-ink-muted" hidden={!resources.data}>
          {tables.length > 0
            ? `Given along with the app: its ${tables.length === 1 ? "table" : "tables"} ${tables
                .map((table) => table.path)
                .join(", ")}. Which rows each person sees is decided by each table's row rules.`
            : "Only the app is given. If it reads tables, give access to those under Access."}
        </p>
        {who === "anonymous" ? (
          <Notice tone="attention">
            Anyone who has the address can then open the app and read what its tables let everyone
            read.
          </Notice>
        ) : null}
        {problem ? <Notice tone="danger">{problem}</Notice> : null}
        <div className="flex justify-end">
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={!bindings.data || !resources.data || !roles.data}
          >
            Share
          </Button>
        </div>
      </form>
    </div>
  );

  const reads = (
    <div className="flex flex-col gap-4 pt-4">
      {tablePaths.length === 0 ? (
        <p className="m-0 text-ink-muted">
          {app?.builtWith === "code" ? (
            <TermText>
              {
                "Its code declares no tables. Ask its developer to list them with `reads` in defineApp."
              }
            </TermText>
          ) : app?.builtWith === "docs" ? (
            "It serves pages of documentation, and reads no table."
          ) : resources.data ? (
            "It shows no table."
          ) : (
            "The tables it shows are not known yet."
          )}
        </p>
      ) : (
        tablePaths.map((table) => {
          const policy = tableInfo.data?.items?.find((one) => one.name === table)?.policy?.type;
          return (
            <div key={table} className="flex flex-col gap-2 rounded-control border border-line p-3">
              <span className="flex items-center justify-between gap-2">
                <Mono>{table}</Mono>
                {policy ? <Tag>{policy === "rules" ? "Row rules" : policy}</Tag> : null}
              </span>
              <span className="text-meta text-ink-muted">
                {policy
                  ? `Of its rows, ${POLICY[policy] ?? "its policy decides"}.`
                  : "Its policy is not known here."}
              </span>
              {audienceGroups.length > 0 && policy && policy !== "open" ? (
                <div className="flex flex-col gap-1">
                  {audienceGroups.map((binding) => (
                    <span
                      key={binding.id}
                      className="flex items-center justify-between gap-2 text-meta"
                    >
                      <span className="text-ink-muted">
                        Someone in {binding.principalLabel} sees
                      </span>
                      <span>
                        {binding.principalId ? (
                          <RowsFor root={root} table={table} group={binding.principalId} />
                        ) : (
                          "—"
                        )}{" "}
                        rows
                      </span>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })
      )}
      {atApp.some((binding) => binding.principalType === "anonymous") ? (
        <Notice tone="attention">
          Anyone with the address can open it. Whatever its tables let everyone read is public.
        </Notice>
      ) : null}
    </div>
  );

  return (
    <SideSheet
      open={open}
      onClose={onClose}
      title={app ? `Share ${app.title}` : ""}
      description={app?.url}
      size="wide"
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <Tabs
        label="Sharing"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "who", label: "Who has access", content: who_ },
          { id: "reads", label: "What they can read", content: reads },
        ]}
      />
    </SideSheet>
  );
}

/** The apps deployed to a workspace: where each is served and who may open it. */
export function Apps({ root }: { root: string }) {
  const [sharing, setSharing] = useState<AppSummary>();
  const [version, setVersion] = useState(0);
  return (
    <>
      <AppList root={root} refresh={version} onShare={setSharing} />
      <ShareDialog
        root={root}
        app={sharing}
        onClose={() => {
          setSharing(undefined);
          setVersion((before) => before + 1);
        }}
        onChanged={() => {}}
      />
    </>
  );
}

function AppList({
  root,
  refresh,
  onShare,
}: {
  root: string;
  /** Counted up when what is shared may have changed: the list is read again, and stays where it is. */
  refresh: number;
  onShare: (app: AppSummary) => void;
}) {
  const list = useLoad<{ items: AppSummary[] }>(`${root}/apps`);
  const reload = list.reload;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when `refresh` counts up
  useEffect(() => {
    if (refresh > 0) reload();
  }, [refresh]);
  const share = useNeeds({ base: root, permission: "binding:write", what: "who may open an app" });
  // Taking a draft back is a change of a draft: `interface:write` or `doc:write` is enough for an
  // app of their kind, as for any draft.
  const edit = useNeeds({
    base: root,
    permission: "resource:write",
    alone: ["interface:write", "doc:write"],
    what: "this workspace's apps",
  });
  const [chosen, setChosen] = useUrlParam("app", undefined, { push: true });
  // A link names an app by its ID or by its path: the palette's Recent list keeps paths.
  const open = list.data?.items.find((row) => row.id === chosen || row.path === chosen);
  const ids = /^\/tenants\/([^/]+)\/workspaces\/([^/]+)/.exec(root);
  useRecordRecent(ids?.[1], ids?.[2], open ? "app" : undefined, open?.path);
  const [search, setSearch] = useUrlParam("q", "");
  const [built, setBuilt] = useState<"all" | "builder" | "code" | "docs">("all");
  const [sort, setSort] = useState<SortState>();
  const items = list.data?.items ?? [];
  const folders = useFolders(root, "app", true);
  const shown = items
    .filter(
      (row) =>
        (built === "all" || (row.builtWith ?? "code") === built) &&
        fuzzy.matches(search, row.title, row.path, folders.wordsOf(row.path)),
    )
    .sort((a, b) => {
      if (!sort) return 0;
      const pick = (row: AppSummary) =>
        sort.key === "built" ? (row.builtWith ?? "code") : row.title.toLowerCase();
      return (pick(a) < pick(b) ? -1 : pick(a) > pick(b) ? 1 : 0) * (sort.dir === "asc" ? 1 : -1);
    });
  return (
    <CollectionView<AppSummary>
      title="Apps"
      folders={{
        folders,
        pathOf: (row) => row.path,
        all: list.data?.items,
        noun: ["app", "apps"],
        // "4 apps · 1 not published" (#858).
        summary: (under) => {
          const unpublished = under.filter((row) => row.published === false).length;
          return unpublished > 0 ? `${unpublished} not published` : undefined;
        },
        link: consoleLink(root),
      }}
      narrowed={shown.length !== items.length || search.trim() !== ""}
      description="What end users and staff can open: apps built in the repository, and apps made in the App Builder. Each has an address here, and can have hostnames of the tenant's own under Domains."
      toolbar={
        <div className="flex flex-wrap items-center gap-3">
          <SearchBox
            label="Find an app"
            placeholder="Find by name or path"
            value={search}
            onChange={setSearch}
            count={{ shown: shown.length, of: items.length }}
          />
          <FilterChips
            label="Built"
            value={built}
            onChange={setBuilt}
            options={[
              { value: "all", label: "All", count: items.length },
              {
                value: "builder",
                label: "App Builder",
                count: items.filter((row) => row.builtWith === "builder").length,
              },
              {
                value: "code",
                label: ownedInWord("repository"),
                count: items.filter((row) => (row.builtWith ?? "code") === "code").length,
              },
              {
                value: "docs",
                label: "Documentation",
                count: items.filter((row) => row.builtWith === "docs").length,
              },
            ]}
          />
        </div>
      }
      table={{ sort, onSort: setSort }}
      columns={[
        {
          header: "App",
          sort: "title",
          cell: (row) => (
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{row.title}</span>
              {/* In its folder, its own name: the folder row says the rest (#858). */}
              <Mono className="truncate text-ink-subtle">
                <OwnName path={row.path} />
              </Mono>
            </span>
          ),
        },
        {
          header: "Address",
          priority: 2,
          cell: (row) =>
            row.published === false ? (
              <DraftMark draft="new">Not published</DraftMark>
            ) : (
              <span className="flex min-w-0 flex-col">
                {external(row.url, row.url.replace(/^https?:\/\//, ""))}
                {row.domains
                  .filter((domain) => domain.enabled)
                  .map((domain) => (
                    <span key={domain.hostname}>{external(domain.url, domain.hostname)}</span>
                  ))}
              </span>
            ),
        },
        {
          header: "Open to",
          priority: 3,
          cell: (row) =>
            openTo(row).length > 0 ? (
              <span className={isPublic(row) ? "text-attention" : ""}>
                {openTo(row).join(", ")}
              </span>
            ) : (
              <span className="text-ink-subtle">Staff only</span>
            ),
        },
        {
          header: "Built",
          sort: "built",
          cell: (row) =>
            // Made in the console, in the tool that made it; or kept in the repository. Neither is
            // a draft, so neither is dashed.
            row.builtWith === "builder" ? (
              <Tag>App Builder</Tag>
            ) : row.builtWith === "docs" ? (
              <Tag>Documentation</Tag>
            ) : (
              <OwnershipTag place="repository" />
            ),
        },
      ]}
      rows={list.data ? shown : undefined}
      rowKey={(row) => row.id}
      selected={open?.id ?? chosen}
      onSelect={(row) => setChosen(row.id)}
      error={list.error}
      onRetry={list.reload}
      empty={
        search.trim() && items.length > 0
          ? noMatch("apps", search, () => setSearch(undefined))
          : {
              title: items.length > 0 ? "No app matches" : "No apps yet",
              text:
                items.length > 0
                  ? "Choose All to see every app."
                  : "An app is defined in the tenant's repository with defineApp, or made in the App Builder. It is served once it is deployed here.",
            }
      }
      inspector={
        open ? (
          <Inspector
            open
            label="The chosen app"
            title={open.title}
            eyebrow={open.path}
            onClose={() => setChosen(undefined)}
            footer={
              <>
                <Button
                  variant="primary"
                  disabled={!share.can}
                  {...(share.reason ? { tooltip: share.reason } : {})}
                  onClick={() => onShare(open)}
                >
                  Share
                </Button>
                {open.ownership === "code" ? (
                  <span className="text-meta text-ink-muted">
                    Managed in the repository: the app is removed there.
                  </span>
                ) : (
                  <fieldset disabled={!edit.can} className="contents">
                    <RemoveDraftButton
                      root={root}
                      kind="app"
                      path={open.path}
                      noun="app"
                      state="deployed"
                      then="Its address stops serving once that draft is deployed."
                      onDone={() => list.reload()}
                    />
                  </fieldset>
                )}
                {open.published === false ? null : (
                  <a
                    href={open.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-meta"
                  >
                    Open the live app <ArrowUpRight aria-hidden="true" size={14} />
                  </a>
                )}
              </>
            }
          >
            <div className="flex flex-col gap-4">
              {open.description ? <p className="m-0 text-ink-muted">{open.description}</p> : null}
              {isPublic(open) ? (
                <Notice tone="attention">
                  Anyone with the address can open it, without signing in.
                </Notice>
              ) : null}
              <KeyValues
                rows={[
                  {
                    label: "Address",
                    value:
                      open.published === false
                        ? "Not published: switched off in the repository, so nothing is served"
                        : external(open.url, open.url),
                  },
                  ...open.domains.map((domain) => ({
                    label: domain.enabled ? "Hostname" : "Hostname (off)",
                    value: external(domain.url, domain.hostname),
                  })),
                  {
                    label: "Built",
                    value:
                      open.builtWith === "builder"
                        ? `In the App Builder (${open.interface})`
                        : open.builtWith === "docs"
                          ? `From the pages under ${open.docs}`
                          : "In the repository",
                  },
                  ...(open.builtWith !== "builder" && open.builtWith !== "docs"
                    ? [
                        {
                          label: "Files",
                          value: `${count(open.files)}, ${size(open.bytes)}`,
                          mono: true,
                        },
                      ]
                    : []),
                  {
                    label: "Reads",
                    value: open.reads?.length ? open.reads.join(", ") : "Nothing declared",
                    mono: true,
                  },
                  {
                    label: "Open to",
                    value:
                      openTo(open).length > 0
                        ? openTo(open).join(", ")
                        : "Staff whose role lets them read this workspace",
                  },
                ]}
              />
            </div>
          </Inspector>
        ) : null
      }
    />
  );
}
