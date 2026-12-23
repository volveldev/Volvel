import { passphraseHeaders } from "@volvel/manifest";
import {
  Button,
  CheckboxField,
  ComboboxField,
  Notice,
  NumberField,
  SelectField,
  SideSheet,
  TextField,
} from "@volvel/ui";
import { type ReactNode, useEffect, useState } from "react";
import { ApiError, api, apiFetch, askForAccess, useLoad, useLoadOf } from "../api.ts";
import { ask, notify } from "../ask.tsx";
import { Can, useLacking, useNeeds } from "../kit/Can.tsx";
import { count, counted, endSentence } from "../kit/format.ts";
import { ListCollection } from "../kit/ListCollection.tsx";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import {
  KeyValues,
  Panel,
  SectionLabel,
  SettingsRow,
  SettingsRows,
  Stepper,
} from "../kit/layout.tsx";
import { consoleLink } from "../kit/objects.tsx";
import { RowStrip } from "../kit/rowActions.tsx";
import { SaveBar } from "../kit/SaveBar.tsx";
import { Code, lookUp, Mono, OwnershipTag, StatePill } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { useZoneOptions } from "../kit/zones.ts";
import { CreateDialog, Page, RemoveButton, removeItem, when } from "../ListScreen.tsx";
import { Link, navigate, TEXT_LINK } from "../router.tsx";
import { GiveAccess } from "./GiveAccess.tsx";

export interface WorkspaceSummary {
  id: string;
  slug: string;
  name: string;
  type: "production" | "dev";
  linkedWorkspaceId: string | null;
  triggersPaused: boolean;
  /** An operator has paused every trigger in the instance. */
  pausedByInstance?: boolean;
}

const failed = (error: unknown) => {
  const failure = error as ApiError;
  return [failure.message, ...(failure.fields ?? []).map((field) => field.message)].join(" ");
};

// ----- Pause, clone and delete: shown under a workspace's name -----

interface Clone {
  id: string;
  workspaceId: string;
  status: "queued" | "running" | "succeeded" | "failed";
  error: string | null;
  report: {
    resources: number;
    connections: number;
    dataSources: number;
    connectionGroupMembers: number;
    secrets: number;
    tables: number;
    rows: number;
    files: number;
    /** The models that wait in the copy. A clone from before does not say it. */
    heldModels?: string[];
  };
}

export function WorkspaceControls({
  base,
  tenantId,
  workspace,
  reload,
  promotion,
}: {
  base: string;
  tenantId: string;
  workspace: WorkspaceSummary;
  reload: () => void;
  /** Where a dev workspace promotes to, shown among the settings. */
  promotion?: ReactNode;
}) {
  const root = `${base}/workspaces/${workspace.id}`;
  const [cloning, setCloning] = useState(false);
  const [problem, setProblem] = useState<string>();
  const setPaused = async (paused: boolean) => {
    setProblem(undefined);
    try {
      await api.patch(root, { triggersPaused: paused });
      notify.success(
        paused
          ? `Triggers in ${workspace.name} are paused. Runs started by hand still work.`
          : `Triggers in ${workspace.name} run again.`,
      );
      reload();
    } catch (error) {
      setProblem(failed(error));
    }
  };

  return (
    <div className="flex max-w-[60rem] flex-col gap-6">
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
      <SettingsRows label="Workspace actions">
        <SettingsRow
          title={
            workspace.pausedByInstance ? (
              <StatePill state="paused">Triggers are paused by the instance</StatePill>
            ) : workspace.triggersPaused ? (
              <StatePill state="paused">Triggers are paused</StatePill>
            ) : (
              <StatePill state="on">Triggers are on</StatePill>
            )
          }
          action={
            workspace.triggersPaused ? (
              <Button size="small" onClick={() => setPaused(false)}>
                Resume triggers
              </Button>
            ) : (
              <Button size="small" onClick={() => setPaused(true)}>
                Pause triggers
              </Button>
            )
          }
        >
          {workspace.pausedByInstance
            ? `An operator has paused every trigger in this instance, so nothing starts in this workspace until they resume them.${
                workspace.triggersPaused
                  ? " This workspace is paused on its own as well, and stays paused after that."
                  : " Runs you start by hand still work."
              }`
            : workspace.triggersPaused
              ? `No schedule, webhook or event starts anything in this workspace. Runs you start by hand still work.${
                  workspace.type === "dev"
                    ? " A dev workspace starts this way, so a schedule you try here does not run beside production's."
                    : ""
                }`
              : "Pausing stops every schedule, webhook and event here at once. One trigger can be paused alone under Triggers."}
        </SettingsRow>
        <SettingsRow
          title="Copy workspace"
          action={
            <Button size="small" onClick={() => setCloning(true)}>
              Clone workspace
            </Button>
          }
        >
          A new dev workspace with what is deployed here, and its rows and files if you choose. With
          Safety on it gets no connections, data sources, group members or secrets until you set
          them up. With Safety off it gets this workspace's. It keeps the time zone, the run limits
          and what is paused alone.
        </SettingsRow>
        <SettingsRow
          title={<span className="text-danger">Delete workspace</span>}
          action={
            <Button
              size="small"
              variant="danger"
              onClick={async () => {
                const production = workspace.type === "production";
                const sure = await ask.typeToConfirm({
                  title: `Delete ${workspace.name}?`,
                  text: production
                    ? "This is a production workspace. Deleting it deletes what the tenant runs: its resources, secrets, run history, tables with every row, and files. Nothing brings it back. Export the tenant first if any of it may be wanted."
                    : "This deletes the workspace with its resources, secrets, run history, tables and files. It cannot be undone.",
                  expected: workspace.slug,
                  action: production ? "Delete production workspace" : "Delete workspace",
                  danger: true,
                });
                if (!sure) return;
                try {
                  await api.delete(`${root}?confirm=${encodeURIComponent(workspace.slug)}`);
                  navigate(`/t/${tenantId}/workspaces`);
                } catch (error) {
                  setProblem(failed(error));
                }
              }}
            >
              Delete workspace
            </Button>
          }
        >
          {workspace.type === "production" ? (
            <>
              Deletes this production workspace with its resources, secrets, run history, tables and
              files. It needs the permission to delete production, which no role has until it is
              added to one by name: an administrator does not have it either.{" "}
              <Link to={`/t/${tenantId}/export`}>Export the tenant first</Link>
            </>
          ) : (
            "Deletes the workspace with its resources, secrets, run history, tables and files."
          )}
        </SettingsRow>
      </SettingsRows>
      {promotion && workspace.type === "dev" ? (
        <section className="flex flex-col gap-3">
          <SectionLabel>Promotion target</SectionLabel>
          {promotion}
        </section>
      ) : null}
      <CloneDialog
        open={cloning}
        onClose={() => setCloning(false)}
        base={base}
        tenantId={tenantId}
        workspace={workspace}
      />
    </div>
  );
}

/**
 * A whole number a workspace's settings screen changes, such as a limit: `null` while it is not
 * touched, `undefined` while it is emptied (which keeps what is stored: there is no workspace
 * without one), and whether what was typed is out of `min`..`max`.
 */
function useWholeSetting(stored: number | undefined, min: number, max: number) {
  const [typed, setTyped] = useState<number | undefined | null>(null);
  const bad =
    typed !== null &&
    typed !== undefined &&
    (!Number.isInteger(typed) || typed < min || typed > max);
  return {
    typed,
    set: setTyped,
    reset: () => setTyped(null),
    shown: typed === null ? stored : typed,
    bad,
    changed: typed !== null && typed !== undefined && typed !== stored,
    hint:
      typed === undefined && stored !== undefined
        ? `Left empty, it stays at ${stored}.`
        : `${min} to ${max}.`,
  };
}

/**
 * A workspace's settings screen. Its settings (where it promotes to, its time
 * zone, its limits) are changed together and saved from the bar at the foot;
 * pausing, copying and deleting are actions, and act at once.
 */
export function WorkspaceSettings({
  base,
  tenantId,
  workspace,
  reload,
}: {
  base: string;
  tenantId: string;
  workspace: WorkspaceSummary;
  reload: () => void;
}) {
  const root = `${base}/workspaces/${workspace.id}`;
  const detail = useLoad<{
    timeZone?: string;
    concurrencyLimit?: number;
    modelRunsAtOnce?: number;
  }>(root);
  const storedZone = detail.data?.timeZone ?? "UTC";
  const limit = useWholeSetting(detail.data?.concurrencyLimit, 1, 1000);
  const modelRuns = useWholeSetting(detail.data?.modelRunsAtOnce, 1, 10);
  const [zone, setZone] = useState<string>();
  const [linked, setLinked] = useState<string | null>();
  const [name, setName] = useState<string>();
  const [saving, setSaving] = useState(false);
  const draft = {
    name: name ?? workspace.name,
    timeZone: zone ?? storedZone,
    linkedWorkspaceId: linked !== undefined ? linked : workspace.linkedWorkspaceId,
  };
  const blank = draft.name.trim() === "" || limit.bad || modelRuns.bad;
  const dirty =
    limit.changed ||
    modelRuns.changed ||
    draft.name.trim() !== workspace.name ||
    draft.timeZone !== storedZone ||
    draft.linkedWorkspaceId !== workspace.linkedWorkspaceId;
  const discard = () => {
    setName(undefined);
    setZone(undefined);
    setLinked(undefined);
    limit.reset();
    modelRuns.reset();
  };
  const save = async () => {
    if (blank) {
      // The field says what is wrong, but at a phone's width it is out of sight: say it here too.
      notify.error(
        new Error(
          limit.bad
            ? "The run limit must be a whole number from 1 to 1000. Correct it, then save."
            : modelRuns.bad
              ? "Model runs at once must be a whole number from 1 to 10. Correct it, then save."
              : "A workspace needs a name. Give it one, then save.",
        ),
      );
      return;
    }
    setSaving(true);
    try {
      await api.patch(root, {
        ...(draft.name.trim() !== workspace.name ? { name: draft.name.trim() } : {}),
        ...(draft.timeZone !== storedZone ? { timeZone: draft.timeZone } : {}),
        ...(limit.changed ? { concurrencyLimit: limit.typed } : {}),
        ...(modelRuns.changed ? { modelRunsAtOnce: modelRuns.typed } : {}),
        ...(draft.linkedWorkspaceId !== workspace.linkedWorkspaceId
          ? { linkedWorkspaceId: draft.linkedWorkspaceId }
          : {}),
      });
      notify.success(`The settings of ${workspace.name} are saved.`);
      discard();
      detail.reload();
      reload();
    } catch (error) {
      notify.error(error);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Page
      title="Workspace settings"
      description="Pause what starts by itself, make a copy, or delete the workspace: these act at once. Its name, where it promotes to and its time zone are saved together, from the bar that appears below."
    >
      <Can base={root} permission="workspace:write" what="this workspace's settings">
        <section aria-labelledby="workspace-name" className="flex flex-col gap-3">
          <h2 id="workspace-name" className="m-0 text-title">
            Name
          </h2>
          <Panel className="flex flex-col gap-3 p-4">
            <div className="w-full max-w-sm">
              <TextField
                name="name"
                label="Workspace name"
                value={draft.name}
                maxLength={200}
                required
                onChange={setName}
                hint={`What people read in lists and the switcher. Its address, ${workspace.slug}, does not change.`}
                {...(draft.name.trim() === "" ? { error: "A workspace needs a name." } : {})}
              />
            </div>
          </Panel>
        </section>
        <WorkspaceControls
          key={workspace.id}
          base={base}
          tenantId={tenantId}
          workspace={workspace}
          reload={reload}
          promotion={
            <Promotion
              base={base}
              workspace={workspace}
              reload={reload}
              linked={draft.linkedWorkspaceId}
              onLink={setLinked}
            />
          }
        />
        <TimeZoneSetting zone={draft.timeZone} onZone={setZone} />
        <section aria-labelledby="run-limit" className="flex flex-col gap-3">
          <h2 id="run-limit" className="m-0 text-title">
            Run limits
          </h2>
          <Panel className="flex flex-col gap-3 p-4">
            <p className="m-0 text-ink-muted">
              How many runs of this workspace may be in progress at once. The rest wait their turn.
            </p>
            <div className="w-full max-w-xs">
              <NumberField
                name="concurrencyLimit"
                label="Runs at once"
                value={limit.shown}
                min={1}
                max={1000}
                step={1}
                onChange={limit.set}
                hint={limit.hint}
                {...(limit.bad ? { error: "A whole number from 1 to 1000." } : {})}
              />
            </div>
            <p className="m-0 text-ink-muted">
              How many models of this workspace may run at once; the rest wait their turn. More at
              once means more load on the database.
            </p>
            <div className="w-full max-w-xs">
              <NumberField
                name="modelRunsAtOnce"
                label="Model runs at once"
                value={modelRuns.shown}
                min={1}
                max={10}
                step={1}
                onChange={modelRuns.set}
                hint={modelRuns.hint}
                {...(modelRuns.bad ? { error: "A whole number from 1 to 10." } : {})}
              />
            </div>
          </Panel>
        </section>
      </Can>
      <WorkspaceAccess base={base} workspace={workspace} />
      <SaveBar
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onDiscard={discard}
        what={`the settings of ${workspace.name}`}
      />
    </Page>
  );
}

interface HeldHere {
  id: string;
  principalLabel: string;
  roleName: string;
  resourceKind: string | null;
  resourcePath: string | null;
  managedByResource: boolean;
}

/**
 * Who holds a role at this workspace, and giving it to someone here. For a workspace admin, who
 * may give access at the workspace and nowhere else: the people and roles are read here too.
 */
export function WorkspaceAccess({
  base,
  workspace,
}: {
  base: string;
  workspace: { id: string; name: string };
}) {
  const held = useLoad<{ items: HeldHere[] }>(`${base}/bindings?workspaceId=${workspace.id}`);
  const [giving, setGiving] = useState(false);
  const may = useNeeds({
    base: `${base}/workspaces/${workspace.id}`,
    permission: "binding:write",
    what: "who holds a role here",
  });
  return (
    <section aria-labelledby="workspace-access" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="workspace-access" className="m-0 text-title">
          Access
        </h2>
        <Button
          size="small"
          disabled={!may.can}
          {...(may.reason ? { tooltip: may.reason } : {})}
          onClick={() => setGiving(true)}
        >
          Give access
        </Button>
      </div>
      {may.line}
      <Panel className="flex flex-col gap-2 p-4">
        <p className="m-0 text-ink-muted">
          Who holds a role in {workspace.name}. Access given to the whole tenant applies here too
          and is changed under Members and access.
        </p>
        {held.error ? (
          <Notice tone="danger">{failed(held.error)}</Notice>
        ) : held.data === undefined ? (
          <Loading what="who holds a role here" lines={2} />
        ) : held.data.items.length === 0 ? (
          <p className="m-0 text-ink-muted">Nobody holds a role here yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {held.data.items.map((one) => (
              <li key={one.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="font-medium">{one.principalLabel}</span>
                  <Mono>{one.roleName}</Mono>
                  {one.resourcePath ? (
                    <span className="text-meta text-ink-muted">
                      at {one.resourceKind} {one.resourcePath}
                    </span>
                  ) : null}
                </span>
                {one.managedByResource ? (
                  <OwnershipTag place="repository" />
                ) : (
                  <RemoveButton
                    confirm={`Remove the ${one.roleName} role from ${one.principalLabel} in ${workspace.name}?`}
                    run={() => api.delete(`${base}/bindings/${one.id}`)}
                    onDone={held.reload}
                    disabled={may.reason}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <GiveAccess
        base={base}
        open={giving}
        inWorkspace={workspace}
        onClose={() => setGiving(false)}
        onGiven={held.reload}
      />
    </section>
  );
}

/** The time zone the workspace's new schedules start in. Saved with the page's other settings. */
function TimeZoneSetting({ zone, onZone }: { zone: string; onZone: (zone: string) => void }) {
  const zones = useZoneOptions(zone);
  return (
    <section aria-labelledby="time-zone" className="flex flex-col gap-3">
      <h2 id="time-zone" className="m-0 text-title">
        Time zone
      </h2>
      <Panel className="flex flex-col gap-3 p-4">
        <p className="m-0 text-ink-muted">
          New schedules here start in this zone, and every schedule form shows it. Schedules that
          exist keep the zone they were made with.
        </p>
        <div className="w-full max-w-sm">
          <ComboboxField
            label="Zone"
            options={zones}
            value={zone}
            onChange={(value) => onZone(value ?? "UTC")}
          />
        </div>
      </Panel>
    </section>
  );
}

function CloneDialog({
  open,
  onClose,
  base,
  tenantId,
  workspace,
}: {
  open: boolean;
  onClose: () => void;
  base: string;
  tenantId: string;
  workspace: WorkspaceSummary;
}) {
  const [name, setName] = useState(`${workspace.name} copy`);
  const [slug, setSlug] = useState(`${workspace.slug}-copy`);
  const [data, setData] = useState("no");
  const [safety, setSafety] = useState("on");
  const [problem, setProblem] = useState<ApiError | string>();
  const [clone, setClone] = useState<Clone>();
  const [posting, setPosting] = useState(false);
  /** Reads of the copy's progress that failed in a row. The asking stops at three. */
  const [misses, setMisses] = useState(0);

  // The copying goes on after the request is answered. Ask how it is going until it ends.
  useEffect(() => {
    if (clone?.status !== "running" && clone?.status !== "queued") return;
    if (misses >= 3) return;
    const timer = setInterval(async () => {
      try {
        setClone(await api.get<Clone>(`${base}/workspace-clones/${clone.id}`));
        setMisses(0);
        setProblem(undefined);
      } catch (error) {
        setProblem(failed(error));
        setMisses((n) => n + 1);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [clone, base, misses]);

  // What the server asks for Safety off: a copy of production also asks what a promotion asks.
  const lacking = useLacking(open ? `${base}/workspaces/${workspace.id}` : null, [
    "secret:write",
    "connection:write",
    "data_source:write",
    ...(workspace.type === "dev" ? [] : ["promotion:write"]),
  ]);
  const chosen = lacking.length > 0 ? "on" : safety;

  const field = (path: string) =>
    problem instanceof ApiError
      ? problem.fields.find((entry) => entry.path === `/body/${path}`)?.message
      : undefined;
  const counted = (n: number | undefined, one: string, many: string) =>
    `${count(n ?? 0)} ${n === 1 ? one : many}`;

  return (
    <SideSheet
      open={open}
      onClose={onClose}
      title={`Clone ${workspace.name}`}
      description="The copy is a dev workspace linked to this one. Its triggers start paused. It keeps the time zone and the run limits. What is paused alone here is also paused in the copy."
    >
      {clone ? (
        <div className="flex flex-col gap-3">
          {problem ? (
            <Notice tone="danger">
              {misses >= 3
                ? "The copy's progress cannot be read, so this stopped asking. The copy may still be going: close this and look for it in the workspace list. "
                : "The copy's progress could not be read. Asking again. "}
              {typeof problem === "string" ? problem : problem.message}
            </Notice>
          ) : null}
          {misses >= 3 ? (
            <div>
              <Button size="small" onClick={() => setMisses(0)}>
                Try again
              </Button>
            </div>
          ) : null}
          {clone.status === "queued" ? (
            <p className="m-0" role="status">
              Waiting for another clone to finish copying. One copies its rows at a time, so the
              rest of the instance stays quick.
            </p>
          ) : clone.status === "running" ? (
            <p className="m-0" role="status">
              Copying…
            </p>
          ) : clone.status === "failed" ? (
            <Notice tone="danger">
              The clone failed, and nothing was copied. {clone.error} The new workspace {name} is
              empty. To delete it, open{" "}
              <Link to={`/t/${tenantId}/workspaces/${clone.workspaceId}/settings`}>
                its settings
              </Link>{" "}
              and select Delete workspace.
            </Notice>
          ) : (
            <p className="m-0" role="status">
              Copied {counted(clone.report.resources, "resource", "resources")},{" "}
              {counted(clone.report.rows, "row", "rows")} in{" "}
              {counted(clone.report.tables, "table", "tables")} and{" "}
              {counted(clone.report.files, "file", "files")}.{" "}
              {clone.report.connections ||
              clone.report.secrets ||
              clone.report.dataSources ||
              clone.report.connectionGroupMembers
                ? "Its connections, data sources, group members and secrets were copied: it can reach the same systems as the original. A connection that signs in with OAuth is not signed in: connect it again."
                : "It has no connections, data sources, group members or secrets, so it cannot reach a real system until you set it up."}
            </p>
          )}
          {clone.status === "succeeded" && clone.report.heldModels?.length ? (
            <Notice tone="attention">
              <HeldModels models={clone.report.heldModels} />
            </Notice>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Close</Button>
            {clone.status !== "succeeded" ? null : (
              <Button
                variant="primary"
                onClick={() => {
                  const made = clone.workspaceId;
                  setClone(undefined);
                  onClose();
                  navigate(`/t/${tenantId}/workspaces/${made}/overview`);
                }}
              >
                Open the copy
              </Button>
            )}
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (posting) return;
            setProblem(undefined);
            setPosting(true);
            try {
              setClone(
                await api.post<Clone>(`${base}/workspaces/${workspace.id}/clones`, {
                  name,
                  slug,
                  withData: data === "yes",
                  safe: chosen === "on",
                }),
              );
            } catch (error) {
              setProblem(error as ApiError);
            } finally {
              setPosting(false);
            }
          }}
        >
          <TextField
            label="Name"
            name="name"
            value={name}
            onChange={setName}
            error={field("name")}
          />
          <TextField
            label="Slug"
            name="slug"
            value={slug}
            onChange={setSlug}
            hint="Lowercase letters, digits and hyphens."
            error={field("slug")}
          />
          <SelectField
            label="Rows and files"
            name="data"
            value={data}
            onChange={setData}
            options={[
              { value: "no", label: "Leave them behind: empty tables" },
              { value: "yes", label: "Copy them" },
            ]}
          />
          <SelectField
            label="Safety"
            name="safety"
            value={chosen}
            onChange={setSafety}
            hint={
              chosen === "off"
                ? "The copy gets this workspace's connections, data sources, group members and secrets. The audit log records this."
                : `The copy gets no connections, data sources, group members or secrets until you set them up.${
                    lacking.length > 0
                      ? ` To turn Safety off, you need ${new Intl.ListFormat("en-GB").format(lacking)} in ${workspace.name}. ${askForAccess()}`
                      : ""
                  }`
            }
            // Short enough to be read whole in the closed field on a phone.
            options={[
              { value: "on", label: "On: no access to real systems" },
              {
                value: "off",
                label: "Off: same access as the original",
                disabled: lacking.length > 0,
              },
            ]}
          />
          {problem ? (
            <Notice tone="danger">{typeof problem === "string" ? problem : problem.message}</Notice>
          ) : null}
          <div className="mt-1 flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" loading={posting}>
              Clone workspace
            </Button>
          </div>
        </form>
      )}
    </SideSheet>
  );
}

// ----- Promotion: shown above a dev workspace's deployments -----

export function Promotion({
  base,
  workspace,
  reload,
  linked,
  onLink,
}: {
  base: string;
  workspace: WorkspaceSummary;
  reload: () => void;
  /** Where it promotes to as the settings page has it, not yet saved. */
  linked?: string | null;
  /** Given by a page that saves its settings together: choosing changes the draft only. */
  onLink?: (id: string | null) => void;
}) {
  const root = `${base}/workspaces/${workspace.id}`;
  const others = useLoad<{ items: WorkspaceSummary[] }>(`${base}/workspaces`);
  const [problem, setProblem] = useState<string>();
  if (workspace.type !== "dev") return null;
  const target = others.data?.items.find((item) => item.id === workspace.linkedWorkspaceId);
  // A target chosen in the settings and not saved yet is not what a promotion goes to.
  const unsaved = linked !== undefined && linked !== (workspace.linkedWorkspaceId ?? null);

  return (
    <Panel className="flex flex-col gap-2 p-4">
      <h2 className="m-0 text-title">Promotion</h2>
      <p className="m-0 max-w-measure text-ink-muted">
        Promoting activates the bundle that is running here in the workspace this one is linked to.
        It is the same bundle: nothing is rebuilt.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-64">
          <SelectField
            label="Promotes to"
            name="link"
            value={(linked !== undefined ? linked : workspace.linkedWorkspaceId) ?? ""}
            options={[
              { value: "", label: "Nothing: not linked" },
              ...(others.data?.items ?? [])
                .filter((item) => item.id !== workspace.id)
                .map((item) => ({ value: item.id, label: `${item.name} (${item.type})` })),
            ]}
            onChange={async (value) => {
              if (onLink) {
                onLink(value === "" ? null : value);
                return;
              }
              setProblem(undefined);
              try {
                await api.patch(root, { linkedWorkspaceId: value === "" ? null : value });
                const target = others.data?.items.find((item) => item.id === value);
                notify.success(
                  target
                    ? `${workspace.name} now promotes to ${target.name}.`
                    : `${workspace.name} promotes nowhere now.`,
                );
                reload();
              } catch (error) {
                setProblem(failed(error));
              }
            }}
          />
        </div>
        {unsaved ? (
          <p className="m-0 max-w-measure text-ink-muted">
            {linked === null
              ? "Saved, this workspace promotes nowhere. Save to stop, or choose a target again."
              : "Save the new target to review a promotion to it."}
          </p>
        ) : target ? (
          // The one place that reviews, asks for and makes a promotion is the Release screen's promote step.
          <Button
            variant="primary"
            onClick={() =>
              navigate(`${consoleLink(base)}/workspaces/${workspace.id}/release?step=promote`)
            }
          >
            Review and promote
          </Button>
        ) : null}
      </div>
      {problem ? <Notice tone="danger">{problem}</Notice> : null}
    </Panel>
  );
}

// ----- Export: a tenant section -----

export function TenantExport({ base, slug }: { base: string; slug: string }) {
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [history, setHistory] = useState("no");
  const [state, setState] = useState<"idle" | "working" | "done">("idle");
  const [problem, setProblem] = useState<string>();
  const mismatch = again !== "" && again !== passphrase;
  const tooShort = passphrase !== "" && passphrase.length < 12;

  return (
    <Page
      title="Export"
      description="Everything this tenant has, in one file you can keep or take to another instance: resources, bindings, secrets, members, the audit log, tables and files. It is yours."
    >
      <Can base={base} permission="export:write" what="this tenant's export">
        <form
          className="flex max-w-md flex-col gap-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (mismatch || tooShort || passphrase !== again) return;
            setProblem(undefined);
            setState("working");
            try {
              const response = await apiFetch(`${base}/exports`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ passphrase, history: history === "yes" }),
              });
              if (!response.ok) throw new ApiError(response.status, await response.json());
              const file = await response.blob().catch(() => {
                throw new Error(
                  "The export stopped before the file was complete, so nothing was downloaded. A table that changes during the export stops it. Read the reason in this tenant's audit log, and then export again.",
                );
              });
              const link = document.createElement("a");
              link.href = URL.createObjectURL(file);
              link.download = `${slug}-${new Date().toISOString().slice(0, 10)}.tar`;
              link.click();
              URL.revokeObjectURL(link.href);
              setState("done");
              setPassphrase("");
              setAgain("");
            } catch (error) {
              setState("idle");
              setProblem(failed(error));
            }
          }}
        >
          <TextField
            label="Passphrase"
            name="passphrase"
            type="password"
            value={passphrase}
            required
            autoComplete="new-password"
            onChange={setPassphrase}
            error={tooShort ? "Use at least 12 characters." : undefined}
            hint="At least 12 characters. The passphrase protects the tenant's secrets, and the passwords of members who belong to no other tenant. Volvel does not keep the passphrase. Without it, nobody can read those secrets and passwords. Send it separately from the file."
          />
          <TextField
            label="Passphrase again"
            name="again"
            type="password"
            value={again}
            required
            autoComplete="new-password"
            onChange={setAgain}
            error={mismatch ? "The two do not match." : undefined}
          />
          <SelectField
            label="Run, flow and event history"
            name="history"
            value={history}
            onChange={setHistory}
            options={[
              { value: "no", label: "Leave it out" },
              { value: "yes", label: "Include it" },
            ]}
            hint="History can make the file much larger."
          />
          {problem ? <Notice tone="danger">{problem}</Notice> : null}
          {state === "done" ? (
            <Notice tone="attention">
              The export was downloaded. API keys and worker credentials are never in an export:
              make new ones wherever the tenant goes.
            </Notice>
          ) : null}
          <div>
            <Button
              type="submit"
              variant="primary"
              disabled={state === "working" || mismatch || tooShort}
            >
              {state === "working" ? "Exporting…" : "Export tenant"}
            </Button>
          </div>
          <p className="m-0 text-body-sm text-ink-muted">
            The passphrase protects the tenant's secrets and members' passwords in the file. A
            member who also belongs to another tenant, or who runs the instance, is exported without
            a password. The passphrase does not protect the rest: anyone who has the file can read
            its rows and files. If a script or flow returned a secret, passed it between steps or
            wrote it into a file, the export holds it in plain text. Volvel masks secrets where it
            shows them, but not in the export. Keep the file somewhere safe. For a large tenant, use
            the command line instead: <Code nowrap>{"volvel tenant export"}</Code>.
          </p>
        </form>
      </Can>
    </Page>
  );
}

// ----- For operators: database locations and import -----

/** The most a reason for moving a location to another database may say: the API's own limit. */
const LOCATION_REASON_MAX = 500;

interface Location {
  name: string;
  description: string;
  host: string;
  database: string;
  tenants: number;
  reachable: boolean;
  problem: string | null;
}

/**
 * The words of the Edit dialog for one location. Where no tenant keeps its tables, a new address
 * is saved as given. Where tenants do, the dialog says that the same database moves at once, and
 * that another database needs a reason, which each of those tenants sees in its audit log.
 */
export function editLocationWords(row: Pick<Location, "name" | "host" | "database" | "tenants">) {
  const now = row.host ? `Now ${row.database} on ${row.host}.` : "Its address cannot be read.";
  if (row.tenants === 0) {
    return `${now} No tenant keeps its tables here, so a new address is saved as given.`;
  }
  const who = row.tenants === 1 ? "1 tenant keeps its" : `${row.tenants} tenants keep their`;
  return `${now} ${who} tables here. A new address of the same database, such as a new host name, is saved as given. For another database, give a reason: the admins of each tenant here see it in their audit log.`;
}

/** Changes what a location is for, or its address: the dialog says first what a new address does to its tenants. */
function EditLocation({ row, onDone }: { row: Location; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="small" onClick={() => setOpen(true)}>
        Edit
      </Button>
      <CreateDialog
        open={open}
        onClose={() => setOpen(false)}
        initial={{ description: row.description }}
        config={{
          action: "Edit location",
          description: editLocationWords(row),
          fields: [
            { name: "description", label: "What it is for", required: false },
            {
              name: "connectionString",
              label: "New connection string",
              type: "secret",
              required: false,
              placeholder: "postgres://user:password@host:5432/database",
              hint: "Leave it empty to keep the address. Stored encrypted, and never shown again.",
            },
            {
              name: "reason",
              label: "Reason for the move",
              required: false,
              maxLength: LOCATION_REASON_MAX,
              hint: "Needed for another database. The admins of each tenant here see it.",
              when: (values) => row.tenants > 0 && Boolean(values.connectionString),
            },
          ],
          submit: ({ description = "", connectionString, reason }) =>
            api.put(`/instance/database-locations/${row.name}`, {
              description,
              ...(connectionString ? { connectionString } : {}),
              ...(connectionString && reason?.trim() ? { reason: reason.trim() } : {}),
            }),
          done: () => `${row.name} is saved.`,
        }}
        onCreated={() => {
          setOpen(false);
          onDone();
        }}
      />
    </>
  );
}

/** The tenants that keep their tables in one location: where an operator sees what removing or editing it touches. */
function LocationTenants({ name }: { name: string }) {
  const loaded = useLoadOf<{ items: { id: string; name: string; slug: string }[] }>(
    `/tenants?dataLocation=${encodeURIComponent(name)}&limit=50`,
  );
  if (loaded.error)
    return <ErrorState error={loaded.error} what="its tenants" onRetry={loaded.reload} />;
  if (!loaded.data) return <Loading what="its tenants" />;
  if (loaded.data.items.length === 0) {
    return <p className="m-0 text-body-sm text-ink-muted">No tenant keeps its tables here.</p>;
  }
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {loaded.data.items.map((one) => (
        <li key={one.id} className="flex flex-wrap items-baseline gap-2">
          <Link to={`/t/${one.id}`} className="font-medium text-action">
            {one.name}
          </Link>
          <Mono className="text-ink-subtle">{one.slug}</Mono>
        </li>
      ))}
      <li>
        <Link to={`/?location=${encodeURIComponent(name)}`} className="text-action text-meta">
          Show them in the tenant list
        </Link>
      </li>
    </ul>
  );
}

/** Where a location is, in its row and its inspector. */
const whereItIs = (row: Location) =>
  row.host ? `${row.database} on ${row.host}` : "Its address cannot be read";

export function DatabaseLocations() {
  return (
    <ListCollection<Location>
      title="Database locations"
      description="Databases, other than the instance's own, where a tenant's custom tables can live. A tenant is placed in one when it is created or imported."
      path="/instance/database-locations"
      needs={{ base: "/instance", permission: "instance:write", what: "the database locations" }}
      rowKey={(row) => row.name}
      columns={[
        { header: "Name", cell: (row) => <Code>{row.name}</Code> },
        // Where it is comes before what it is for: it is what a person picks a location by, and it
        // is the column a tablet should still have.
        {
          header: "For",
          priority: 3,
          cell: (row) => <span className="text-ink-muted">{row.description || "Not said"}</span>,
        },
        {
          header: "Database",
          priority: 2,
          cell: whereItIs,
        },
        { header: "Tenants", priority: 3, cell: (row) => row.tenants, align: "end" },
        {
          header: "Status",
          cell: (row) =>
            row.reachable ? (
              <StatePill state="ok">Reached</StatePill>
            ) : (
              <StatePill state="failed" detail={row.problem ?? undefined} />
            ),
        },
      ]}
      empty={{
        title: "No dedicated databases",
        text: "Every tenant's tables are in the instance's own database. Register another one to give a tenant a database of its own.",
      }}
      create={{
        action: "Register database",
        description:
          "Volvel connects first and prepares the database. The user must own it and be allowed to create roles. To change the address of a location, use Edit on its row.",
        fields: [
          {
            name: "name",
            label: "Name",
            placeholder: "acme-db",
            hint: "Lowercase letters, digits and hyphens.",
          },
          { name: "description", label: "What it is for", required: false },
          {
            name: "connectionString",
            label: "Connection string",
            type: "secret",
            placeholder: "postgres://user:password@host:5432/database",
            hint: "Stored encrypted, and never shown again.",
          },
        ],
        submit: ({ name = "", description, connectionString }) =>
          api.put(`/instance/database-locations/${name}`, {
            connectionString,
            ...(description ? { description } : {}),
          }),
      }}
      // Edit shows on hover and on focus; Remove, for a location no tenant uses, is in the ⋯ (#860).
      rowActions={(row, reload) => (
        <RowStrip
          label={row.name}
          menu={[
            removeItem({
              confirm: `Remove "${row.name}" from this instance? Nothing in that database is touched.`,
              run: () => api.delete(`/instance/database-locations/${row.name}`),
              onDone: reload,
              ...(row.tenants > 0
                ? { disabled: "Tenants keep their data here: move them first." }
                : {}),
            }),
          ]}
        >
          <EditLocation row={row} onDone={reload} />
        </RowStrip>
      )}
      inspect={{
        title: (row) => row.name,
        eyebrow: () => "Database location",
        body: (row) => (
          <div className="flex flex-col gap-5">
            <KeyValues
              rows={[
                { label: "For", value: row.description || "Not said" },
                {
                  label: "Database",
                  value: whereItIs(row),
                },
                {
                  label: "Status",
                  value: row.reachable
                    ? "Reached"
                    : `Failed${row.problem ? `: ${row.problem}` : ""}`,
                },
                { label: "Tenants", value: String(row.tenants) },
              ]}
            />
            <section aria-label="Tenants here" className="flex flex-col gap-2">
              <SectionLabel>Tenants here</SectionLabel>
              <LocationTenants name={row.name} />
            </section>
          </div>
        ),
      }}
    />
  );
}

/** Which models of a copy wait for a person, said where the copy ends: nothing else tells of them. */
function HeldModels({ models }: { models: string[] }) {
  return (
    <>
      {models.length === 1 ? "This model does" : "These models do"} not start by{" "}
      {models.length === 1 ? "itself" : "themselves"} for the rows that came with the copy, because
      Volvel does not know if {models.length === 1 ? "it" : "they"} had read them:{" "}
      <span className="break-words font-mono">{models.join(", ")}</span>. Look at the rows of{" "}
      {models.length === 1 ? "its table" : "their tables"}. If rows are missing, run a full refresh
      of the model.
    </>
  );
}

interface ImportReport {
  tenant: { id: string; slug: string; name: string; dataLocation: string | null };
  counts: Record<string, number>;
  members: { created: number; linked: number; withPassword?: number; withoutPassword?: number };
  objects: number;
  cancelled: { runs: number; flowRuns: number; pipelineRuns: number };
  pausedWorkspaces: number;
  /** An older instance does not say it. */
  heldModels?: { workspace: string; model: string }[];
  notCarried: string[];
  /** Links and pushed records of accounts already here, which the import left out. */
  leftOut?: { note: string } | null;
}

/** What became of the passwords of the members an import created, in words a person can act on. */
function PasswordsAfterImport({
  tenantId,
  members,
}: {
  tenantId: string;
  members: ImportReport["members"];
}) {
  const created = members.created;
  const kept = members.withPassword ?? 0;
  const without = created - kept;
  const people = (n: number) => (n === 1 ? "member" : "members");
  const link = (
    <>
      {without === 1 ? "they need" : "each needs"} a link made from{" "}
      <Link to={`/t/${tenantId}/members`} className={TEXT_LINK}>
        Members
      </Link>
    </>
  );
  if (without === 0) {
    return (
      <>
        The {people(created)} created can sign in with the {kept === 1 ? "password" : "passwords"}{" "}
        they had.
      </>
    );
  }
  if (kept === 0) {
    return (
      <>
        The {people(created)} created {created === 1 ? "has" : "have"} no password yet: {link}.
      </>
    );
  }
  return (
    <>
      {kept} of the {created} members created can sign in with the passwords they had. The other{" "}
      {without} {without === 1 ? "has" : "have"} no password yet: {link}.
    </>
  );
}

interface Inspection {
  problem: string | null;
  tenant: { id: string; slug: string; name: string } | null;
  exportedAt: string | null;
  coreVersion: string | null;
  migrationLevel: number | null;
  levelMatches: boolean;
  history: boolean;
  workspaces: { name: string; type: string }[];
  rows: number;
  members: number;
  pendingRuns: number;
  notCarried: string[];
  passphraseOk: boolean | null;
  formatVersion?: number | null;
  authenticated?: boolean | null;
  tenantPresent: boolean;
  slugTaken: boolean;
  /** How many accounts the import would create here. Older instances do not say. */
  accountsToCreate?: number;
}
interface Staged {
  id: string;
  fileName: string;
  sizeBytes: number;
  expiresAt: string;
  inspection: Inspection;
}

const bytes = (size: number) =>
  size < 1024 * 1024
    ? `${Math.max(1, Math.round(size / 1024))} KB`
    : size < 1024 ** 3
      ? `${(size / 1024 ** 2).toFixed(1)} MB`
      : `${(size / 1024 ** 3).toFixed(1)} GB`;

/** Sends the export's bytes as they are, with its passphrase in a header when one is given. */
async function sendTar<T>(path: string, file: File, passphrase: string): Promise<T> {
  const response = await apiFetch(path, {
    method: "POST",
    headers: {
      "content-type": "application/x-tar",
      ...passphraseHeaders(passphrase),
    },
    body: file,
  });
  const text = await response.text();
  const body = text === "" ? {} : JSON.parse(text);
  if (!response.ok) throw new ApiError(response.status, body);
  return body as T;
}

async function withPassphrase<T>(
  method: "GET" | "POST",
  path: string,
  passphrase: string,
): Promise<T> {
  const response = await apiFetch(path, {
    method,
    headers: passphraseHeaders(passphrase),
  });
  const text = await response.text();
  const body = text === "" ? {} : JSON.parse(text);
  if (!response.ok) throw new ApiError(response.status, body);
  return body as T;
}

/**
 * One line of what an inspection found, as a state and what it means. A long sentence wraps
 * under its icon, as it must in a card at a phone's width. `ok` is "note" for what allows the
 * import and still deserves a look: a warning, not a failure.
 */
function Check({ ok, children }: { ok: boolean | null | "note"; children: ReactNode }) {
  const [, Icon, tone] = lookUp(
    ok === null ? "unchecked" : ok === "note" ? "warning" : ok ? "ok" : "failed",
  );
  return (
    <li
      data-check={ok === "note" ? "note" : ok === null ? "unchecked" : ok ? "ok" : "failed"}
      className="flex items-start gap-1.5"
    >
      <Icon aria-hidden="true" size={14} className={`mt-1 shrink-0 ${tone}`} />
      <span className={`min-w-0 break-words ${tone}`}>{children}</span>
    </li>
  );
}

/** Uploads that were checked and not imported, still kept on the instance: they survive a reload. */
function WaitingUploads({ onOpen }: { onOpen: (upload: Staged) => void }) {
  const loaded = useLoad<{ items: (Staged & { here: boolean })[] }>(
    "/instance/tenant-imports/staged",
  );
  if (loaded.error) {
    return <ErrorState error={loaded.error} what="the uploads that wait" onRetry={loaded.reload} />;
  }
  if (!loaded.data) return <Loading what="the uploads that wait" />;
  if (loaded.data.items.length === 0) return null;
  return (
    <section aria-label="Uploads that wait" className="flex max-w-[60rem] flex-col gap-2">
      <SectionLabel>Uploads that wait</SectionLabel>
      <p className="m-0 text-body-sm text-ink-muted">
        Checked and not imported yet. Each is kept for an hour after it came, then removed.
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {loaded.data.items.map((one) => (
          <li
            key={one.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line p-3"
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium">
                {one.inspection.tenant ? one.inspection.tenant.name : one.fileName}
              </span>
              <span className="text-meta text-ink-muted">
                {one.fileName} · {bytes(one.sizeBytes)} · kept until {when(one.expiresAt)}
                {one.here ? "" : ". Another replica keeps the file: upload it again"}
              </span>
            </span>
            <span className="flex gap-2">
              {one.here ? (
                <Button size="small" onClick={() => onOpen(one)}>
                  Open
                </Button>
              ) : null}
              <RemoveButton
                label="Delete"
                confirm={`${one.fileName} is deleted from the instance. The export it came from is not touched.`}
                run={() => api.delete(`/instance/tenant-imports/staged/${one.id}`)}
                onDone={loaded.reload}
              />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function TenantImport() {
  const locations = useLoad<{ items: { name: string }[] }>("/instance/database-locations/names");
  const [file, setFile] = useState<File>();
  const [passphrase, setPassphrase] = useState("");
  const [slug, setSlug] = useState("");
  const [location, setLocation] = useState("");
  /** Off whenever a file is staged again, including after a reload: it is a choice made for one import. */
  const [keepSignIns, setKeepSignIns] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [staged, setStaged] = useState<Staged>();
  const [report, setReport] = useState<ImportReport>();
  /** What the verdict on the screen was made with: a changed slug or passphrase makes it old. */
  const [checkedWith, setCheckedWith] = useState<{ slug: string; passphrase: string }>();
  const step = report ? "done" : staged ? "inspect" : "upload";

  const lost = (error: unknown) => {
    if ((error as ApiError).code === "staged_elsewhere") {
      setStaged(undefined);
      setProblem(
        "The uploaded file is no longer here: another replica of the control plane kept it, or it was removed. Upload it again.",
      );
      return true;
    }
    return false;
  };
  const run = async (action: () => Promise<void>) => {
    setProblem(undefined);
    setWorking(true);
    try {
      await action();
    } catch (error) {
      if (!lost(error)) setProblem(failed(error));
    } finally {
      setWorking(false);
    }
  };
  const query = (more: Record<string, string>) => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(more)) if (value) params.set(name, value);
    const text = params.toString();
    return text ? `?${text}` : "";
  };
  const inspection = staged?.inspection;
  const accounts = inspection?.accountsToCreate ?? 0;
  const ready =
    inspection !== undefined &&
    !inspection.problem &&
    inspection.levelMatches &&
    inspection.passphraseOk === true &&
    !inspection.tenantPresent &&
    !inspection.slugTaken &&
    checkedWith?.slug === slug &&
    checkedWith.passphrase === passphrase;
  const recheck = () =>
    run(async () => {
      if (!staged) return;
      const answer = await withPassphrase<Staged>(
        "GET",
        `/instance/tenant-imports/staged/${staged.id}${query({ slug })}`,
        passphrase,
      );
      setStaged(answer);
      setCheckedWith({ slug, passphrase });
    });
  // The check is made again a moment after the slug or the passphrase stops changing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only what was typed starts it
  useEffect(() => {
    if (!staged || !passphrase || working) return;
    if (checkedWith?.slug === slug && checkedWith.passphrase === passphrase) return;
    const timer = setTimeout(() => void recheck(), 600);
    return () => clearTimeout(timer);
  }, [slug, passphrase, staged?.id, checkedWith]);
  const startOver = () => {
    setSlug("");
    setLocation("");
    setKeepSignIns(false);
    setPassphrase("");
    setCheckedWith(undefined);
  };
  /** What was still going on in the export, each kind that had any. */
  const unfinished = report
    ? [
        report.cancelled.runs > 0 ? counted(report.cancelled.runs, "run") : "",
        report.cancelled.flowRuns > 0 ? counted(report.cancelled.flowRuns, "flow run") : "",
        report.cancelled.pipelineRuns > 0
          ? counted(report.cancelled.pipelineRuns, "pipeline run")
          : "",
      ].filter(Boolean)
    : [];

  return (
    <Page
      title="Import a tenant"
      description="Brings a tenant exported from another instance into this one, whole or not at all. Upload the file first: it is checked from end to end and kept for an hour, and nothing is written until you import it."
    >
      <Stepper
        current={step}
        steps={[
          { key: "upload", label: "Upload", detail: "The export file", done: step !== "upload" },
          { key: "inspect", label: "Check", detail: "What it holds", done: step === "done" },
          { key: "done", label: "Import", detail: "As a new tenant" },
        ]}
      />
      {report ? (
        <div className="flex max-w-measure flex-col gap-3">
          <Notice tone="attention">
            <strong>{report.tenant.name}</strong> was imported:{" "}
            {counted(
              Object.values(report.counts).reduce((sum, n) => sum + n, 0),
              "row",
            )}{" "}
            and {counted(report.objects, "stored object")}. Members created:{" "}
            {report.members.created}. Members linked to accounts already here:{" "}
            {report.members.linked}.
          </Notice>
          {report.members.created > 0 ? (
            <Notice tone="attention">
              <PasswordsAfterImport tenantId={report.tenant.id} members={report.members} />
            </Notice>
          ) : null}
          {report.leftOut ? <Notice tone="attention">{report.leftOut.note}</Notice> : null}
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
            <li>
              Its custom tables are in{" "}
              {report.tenant.dataLocation
                ? `the database location "${report.tenant.dataLocation}".`
                : "the instance's own database."}
            </li>
            {report.pausedWorkspaces > 0 ? (
              <li>
                {report.pausedWorkspaces === 1
                  ? "The workspace arrived with its triggers paused. Resume it"
                  : `All ${report.pausedWorkspaces} workspaces arrived with their triggers paused. Resume each one`}{" "}
                when the instance it came from has stopped.
              </li>
            ) : (
              <li>The tenant had no workspaces, so there are no triggers to resume.</li>
            )}
            {report.heldModels?.length ? (
              <li>
                <HeldModels
                  models={report.heldModels.map((one) => `${one.workspace}: ${one.model}`)}
                />
              </li>
            ) : null}
            {unfinished.length > 0 ? (
              <li>
                Not finished in the export, and recorded here as canceled:{" "}
                {new Intl.ListFormat("en-GB").format(unfinished)}.
              </li>
            ) : null}
            {report.notCarried.map((line) => (
              <li key={line}>Not carried: {line}</li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => navigate(`/t/${report.tenant.id}/workspaces`)}>
              Open the tenant
            </Button>
            <Button
              onClick={() => {
                setReport(undefined);
                startOver();
              }}
            >
              Import another
            </Button>
          </div>
        </div>
      ) : staged && inspection ? (
        <div className="flex max-w-[60rem] flex-col gap-5">
          <Panel className="flex flex-col gap-4 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex min-w-0 flex-col gap-1">
                <h2 className="m-0 text-title">
                  {inspection.tenant ? inspection.tenant.name : staged.fileName}
                </h2>
                <span className="text-meta text-ink-muted">
                  {staged.fileName} · {bytes(staged.sizeBytes)} · kept until{" "}
                  {when(staged.expiresAt)}
                </span>
              </div>
              {inspection.tenant ? <Mono>{inspection.tenant.slug}</Mono> : null}
            </div>
            {inspection.problem ? <Notice tone="danger">{inspection.problem}</Notice> : null}
            <KeyValues
              rows={[
                {
                  label: "Exported",
                  value: inspection.exportedAt ? <Time value={inspection.exportedAt} /> : "Unknown",
                },
                { label: "From version", value: inspection.coreVersion ?? "Unknown", mono: true },
                {
                  label: "Workspaces",
                  value:
                    inspection.workspaces.length > 0
                      ? inspection.workspaces
                          .map((workspace) => `${workspace.name} (${workspace.type})`)
                          .join(", ")
                      : "None",
                },
                { label: "Rows", value: <Mono>{count(inspection.rows)}</Mono> },
                { label: "Members", value: <Mono>{inspection.members}</Mono> },
                {
                  label: "Run history",
                  value: inspection.history ? "Included" : "Left out of the export",
                },
                ...(inspection.pendingRuns > 0
                  ? [
                      {
                        label: "Unfinished runs",
                        value: `${inspection.pendingRuns}, recorded as canceled`,
                      },
                    ]
                  : []),
              ]}
            />
            <section className="flex flex-col gap-2">
              <SectionLabel>Can it come in</SectionLabel>
              <ul aria-label="Checks" className="m-0 flex list-none flex-col gap-1.5 p-0">
                <Check ok={inspection.levelMatches}>
                  {inspection.levelMatches
                    ? "Made by an instance at this version"
                    : "Made by an instance at another version: upgrade one of them first"}
                </Check>
                <Check ok={inspection.passphraseOk}>
                  {inspection.passphraseOk === null
                    ? "Passphrase not checked yet"
                    : inspection.passphraseOk
                      ? "The passphrase opens it"
                      : "The passphrase does not open it"}
                </Check>
                <Check
                  ok={
                    inspection.authenticated === false ? "note" : (inspection.authenticated ?? null)
                  }
                >
                  {inspection.authenticated === true
                    ? "Its list of contents is signed with its key, and the signature is right"
                    : inspection.authenticated === false
                      ? `Format ${inspection.formatVersion ?? 1} has no signature: nobody vouches that the file is as its author wrote it. It is held to the tenant's own rows and files, but import it only from a source you trust`
                      : "Signature not checked yet: enter the passphrase"}
                </Check>
                <Check ok={!inspection.tenantPresent}>
                  {inspection.tenantPresent
                    ? "This tenant is on this instance already"
                    : "The tenant is not here yet"}
                </Check>
                {/* A tenant that is here already holds the slug itself: that one line says all. */}
                {inspection.tenantPresent ? null : (
                  <Check ok={!inspection.slugTaken}>
                    {inspection.slugTaken
                      ? "Its slug is taken here: choose another below"
                      : "Its slug is free here"}
                  </Check>
                )}
              </ul>
            </section>
            {inspection.notCarried.length > 0 ? (
              <section className="flex flex-col gap-1">
                <SectionLabel>Not carried</SectionLabel>
                <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ink-muted">
                  {inspection.notCarried.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </section>
            ) : null}
          </Panel>
          <form
            className="flex max-w-md flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                const body = await withPassphrase<ImportReport>(
                  "POST",
                  `/instance/tenant-imports/staged/${staged.id}/import${query({ slug, dataLocation: location, keepSignIns: accounts > 0 && keepSignIns ? "true" : "" })}`,
                  passphrase,
                );
                setReport(body);
                setStaged(undefined);
                startOver();
                setFile(undefined);
              });
            }}
          >
            <TextField
              label="Its passphrase"
              name="passphrase"
              type="password"
              value={passphrase}
              required
              autoComplete="off"
              onChange={setPassphrase}
            />
            <TextField
              label="Slug on this instance"
              name="slug"
              value={slug}
              required={false}
              onChange={setSlug}
              hint="Leave empty to keep the slug it had."
            />
            <SelectField
              label="Where its custom tables go"
              name="location"
              value={location}
              onChange={setLocation}
              options={[
                { value: "", label: "The instance's own database" },
                ...(locations.data?.items ?? []).map((item) => ({
                  value: item.name,
                  label: item.name,
                })),
              ]}
            />
            <CheckboxField
              label="Bring the members' passwords in with the file"
              name="keep-sign-ins"
              checked={accounts > 0 && keepSignIns}
              disabled={accounts === 0}
              onChange={setKeepSignIns}
              hint={
                accounts === 0
                  ? "The file creates no accounts here, so there are no passwords to bring in."
                  : `The import will create ${accounts} ${accounts === 1 ? "account" : "accounts"}. Without this they have no password, and each person sets one with a link from Members. Tick it only for your own tenant, moved between your own instances, never for a file someone else made: whoever made it knows those passwords.`
              }
            />
            {problem ? <Notice tone="danger">{problem}</Notice> : null}
            <div className="flex flex-wrap gap-2">
              <Button disabled={working} onClick={() => void recheck()}>
                Check again
              </Button>
              <Button type="submit" variant="primary" loading={working} disabled={!ready}>
                {working ? "Importing…" : "Import tenant"}
              </Button>
              <Button
                variant="danger"
                disabled={working}
                onClick={() =>
                  run(async () => {
                    await api.delete(`/instance/tenant-imports/staged/${staged.id}`);
                    setStaged(undefined);
                    startOver();
                  })
                }
              >
                Throw it away
              </Button>
            </div>
          </form>
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          <WaitingUploads
            onOpen={(upload) => {
              setProblem(undefined);
              setStaged(upload);
              setCheckedWith(undefined);
            }}
          />
          <form
            className="flex max-w-md flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!file) return;
              void run(async () => {
                setStaged(
                  await sendTar<Staged>(
                    `/instance/tenant-imports/staged${query({ name: file.name })}`,
                    file,
                    passphrase,
                  ),
                );
                setCheckedWith({ slug: "", passphrase });
              });
            }}
          >
            <label className="flex flex-col gap-1 text-body-sm font-medium">
              Export file
              <input
                type="file"
                accept=".tar,application/x-tar"
                required
                className="font-normal"
                onChange={(event) => setFile(event.currentTarget.files?.[0])}
              />
            </label>
            <TextField
              label="Its passphrase"
              name="passphrase"
              type="password"
              value={passphrase}
              required={false}
              autoComplete="off"
              hint="With it, the check also says whether it opens the file."
              onChange={setPassphrase}
            />
            {problem ? <Notice tone="danger">{problem}</Notice> : null}
            <div>
              <Button type="submit" variant="primary" loading={working} disabled={!file}>
                {working ? "Uploading…" : "Upload and check"}
              </Button>
            </div>
            <p className="m-0 text-body-sm text-ink-muted">
              The export must come from an instance at the same version as this one. For a large
              file, use the command line: <Code nowrap>{"volvel tenant import <file>"}</Code>.
            </p>
          </form>
        </div>
      )}
    </Page>
  );
}

/** Renames a tenant. Its slug, which is in its addresses, stays. */
export function RenameTenantButton({
  tenant,
  onDone,
}: {
  tenant: { id: string; slug: string; name: string; mayRename?: boolean };
  onDone: () => void;
}) {
  // Offered only to someone the server lets rename it, wherever the button is drawn.
  if (tenant.mayRename === false) return null;
  return (
    <Button
      size="small"
      onClick={async () => {
        const name = await ask.prompt({
          title: `Rename ${tenant.name}`,
          text: `What people read in lists and the switcher. Its slug, ${tenant.slug}, is in its addresses and stays.`,
          label: "Name",
          initial: tenant.name,
          action: "Rename",
        });
        if (!name || name.trim() === tenant.name) return;
        try {
          await api.patch(`/tenants/${tenant.id}`, { name: name.trim() });
          notify.success(`${tenant.name} is now called ${name.trim()}.`);
          onDone();
        } catch (error) {
          notify.error(error);
        }
      }}
    >
      Rename
    </Button>
  );
}

/**
 * Says whether people with `code:write` may write code in the console for a tenant. Off, saving
 * and testing code is refused (`console_code_off`) and code comes from the tenant's repository.
 * Offered to whoever the server lets change the tenant, wherever the button is drawn.
 */
export function ConsoleCodeButton({
  tenant,
  onDone,
}: {
  tenant: { id: string; name: string; consoleCode?: boolean; mayRename?: boolean };
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  if (tenant.mayRename === false || tenant.consoleCode === undefined) return null;
  const on = tenant.consoleCode;
  return (
    <Button
      size="small"
      loading={busy}
      onClick={async () => {
        const sure = await ask.confirm({
          title: on
            ? `Turn off code in the console for ${tenant.name}?`
            : `Turn on code in the console for ${tenant.name}?`,
          text: on
            ? "People can no longer save or test scripts, connectors and trigger sources in the console, in any workspace of this tenant. Drafts are kept, and what is deployed keeps running. A tenant admin or an operator can turn it on again."
            : "People with the code permission can write and test code in the console again.",
          action: on ? "Turn off" : "Turn on",
          danger: on,
        });
        if (!sure) return;
        setBusy(true);
        try {
          await api.patch(`/tenants/${tenant.id}`, { consoleCode: !on });
          notify.success(
            on
              ? `Code in the console is off for ${tenant.name}.`
              : `Code in the console is on for ${tenant.name}.`,
          );
          onDone();
        } catch (error) {
          notify.error(error);
        } finally {
          setBusy(false);
        }
      }}
    >
      {on ? "Turn off code in the console" : "Turn on code in the console"}
    </Button>
  );
}

/** Lets an operator delete a tenant from the list, by typing its slug. */
export function DeleteTenantButton({
  tenant,
  onDone,
}: {
  tenant: { id: string; slug: string; name: string };
  onDone: () => void;
}) {
  return (
    <Button
      size="small"
      variant="danger"
      onClick={async () => {
        const sure = await ask.typeToConfirm({
          title: `Delete ${tenant.name}?`,
          text: "This deletes the tenant from this instance: every workspace, secret, table and file. Export it first if anything should be kept. It cannot be undone.",
          expected: tenant.slug,
          action: "Delete tenant",
          danger: true,
        });
        if (!sure) return;
        try {
          try {
            await api.post(`/tenants/${tenant.id}/deletion`, { confirm: tenant.slug });
          } catch (error) {
            if ((error as ApiError).code !== "data_location_unavailable") throw error;
            // The tenant's own database does not answer: its tables cannot be dropped now.
            const again = await ask.confirm({
              title: `Delete ${tenant.name} without dropping its tables?`,
              text: `${endSentence((error as ApiError).message)} If you go on, the tenant is deleted here and its tables stay in that database, where someone who runs it must drop them. The entry in the instance's log says which. If the database comes back first, cancel and delete again.`,
              action: "Delete anyway",
              danger: true,
            });
            if (!again) return;
            await api.post(`/tenants/${tenant.id}/deletion`, {
              confirm: tenant.slug,
              tablesLeftBehind: true,
            });
          }
          onDone();
        } catch (error) {
          notify.error(error);
        }
      }}
    >
      Delete
    </Button>
  );
}
