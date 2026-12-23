import { Badge, Button, Notice, SelectField } from "@volvel/ui";
import { useEffect, useState } from "react";
import { api, askForAccess, setRead, useLoad, useLoadOf } from "../api.ts";
import { failureText, notify } from "../ask.tsx";
import { Can, useCan, useMay } from "../kit/Can.tsx";
import { ago } from "../kit/format.ts";
import { ErrorState, Loading } from "../kit/LoadState.tsx";
import { OwnershipTag, StatePill } from "../kit/status.tsx";
import { Page } from "../ListScreen.tsx";
import { folderOf, pipelineHref } from "../pipelines/pipelineRows.ts";
import { RunName } from "../pipelines/RunName.tsx";
import { Link, useNavigationGuard } from "../router.tsx";
import { type TaskState, useTaskEnd } from "../tasks.ts";

interface AlertRow {
  /** A failed run, flow run or pipeline run, or a model's table past its freshness. */
  kind: "run" | "flow_run" | "pipeline_run" | "model_stale";
  id: string;
  name: string;
  /** A pipeline run of a whole pipeline: the pipeline, which titles it (#812). */
  pipeline?: string | null;
  pipelineTitle?: string | null;
  at: string;
  error: string | null;
  notified: boolean | null;
  notifyError: string | null;
  handlerRunId: string | null;
  handlerError: string | null;
  repeats: number;
}
interface Settings {
  default: { script?: string; notify?: string };
  overrides: { path: string; ownership: string; script?: string; notify?: string }[];
}

type Choice = keyof Settings["default"];
type Chosen = { to: string; from: string };
const CHOICES: Record<Choice, string> = {
  script: "Start a script",
  notify: "Post to a connection",
};

/**
 * Failure alerts: who is told when a run fails for the last time, and what was
 * sent. A script's own `onFailure` replaces the workspace's default. Failures
 * of one script within ten minutes of an alert are counted on it, not sent.
 */
export function Alerts({
  root,
  link,
  workspaceRoot,
  editable,
}: {
  root: string;
  link: string;
  /** The workspace itself, where its default is changed. */
  workspaceRoot: string;
  editable: boolean;
}) {
  const settings = useLoadOf<Settings>(`${root}/alert-settings`);
  const scripts = useLoad<{ items: { path: string }[] }>(`${root}/scripts`);
  const connections = useLoad<{ items: { path: string; connector: string; bound: boolean }[] }>(
    `${root}/connection-bindings`,
  );
  /** What this person chose, and what was stored when they did. The other choice is as stored. */
  const [chosen, setChosen] = useState<Partial<Record<Choice, Chosen>>>({});
  const stored = (choice: Choice) => settings.data?.default[choice] ?? "";
  const script = chosen.script?.to ?? stored("script");
  const notifyPath = chosen.notify?.to ?? stored("notify");
  const choose = (choice: Choice) => (to: string) =>
    setChosen((was) => ({ ...was, [choice]: { to, from: was[choice]?.from ?? stored(choice) } }));
  /** Said when someone else changed the same choice meanwhile: this person decides. */
  const [clash, setClash] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string>();
  const [tested, setTested] = useState<{ tone: "success" | "danger"; text: string }>();
  const [before, setBefore] = useState<string>();
  const alerts = useLoad<{ items: AlertRow[]; nextBefore: string | null }>(
    `${root}/alerts${before ? `?before=${encodeURIComponent(before)}` : ""}`,
  );
  const [shown, setShown] = useState<AlertRow[]>([]);
  useEffect(() => {
    if (!alerts.data) return;
    const page = alerts.data.items;
    setShown((held) =>
      before ? [...held.filter((one) => !page.some((p) => p.id === one.id)), ...page] : page,
    );
  }, [alerts.data, before]);
  const following = useTaskEnd(root, testing, (task: TaskState) => {
    setTesting(undefined);
    setTested(
      task.status === "succeeded"
        ? { tone: "success", text: "The test alert was posted." }
        : { tone: "danger", text: task.error?.message ?? "The test alert was not posted." },
    );
  });

  const changed = script !== stored("script") || notifyPath !== stored("notify");
  const save = async () => {
    setSaving(true);
    setClash(undefined);
    try {
      // The two are stored as one value, so what someone else chose since is read and sent with it.
      const read = await api.get<Settings>(`${root}/alert-settings`);
      const mine = Object.entries(chosen) as [Choice, Chosen][];
      const now = (choice: Choice) => read.default[choice] ?? "";
      const theirs = mine.filter(([choice, { to, from }]) => ![from, to].includes(now(choice)));
      if (theirs.length > 0) {
        setRead(`${root}/alert-settings`, read);
        setChosen(
          Object.fromEntries(mine.map(([choice, { to }]) => [choice, { to, from: now(choice) }])),
        );
        setClash(
          `Someone else changed this since you opened it: ${theirs
            .map(([choice]) => `“${CHOICES[choice]}” is now ${now(choice) || "None"}`)
            .join(", and ")}. Nothing was saved. To use your choice instead, select Save again.`,
        );
        return;
      }
      const next = { ...read.default };
      for (const [choice, { to }] of mine) {
        if (to) next[choice] = to;
        else delete next[choice];
      }
      await api.patch(workspaceRoot, { failureAlert: next });
      setRead(`${root}/alert-settings`, { ...read, default: next });
      setChosen({});
      // What is stored now, which can hold a choice of someone else that this screen did not show.
      notify.success(
        next.script || next.notify
          ? "Alerts will go there from the next failure."
          : "This workspace sends no alert by default now. A script's own onFailure still applies.",
      );
    } catch (error) {
      notify.error(error);
    } finally {
      setSaving(false);
    }
  };
  const httpConnections = (connections.data?.items ?? []).filter(
    (one) => one.connector === "http" && one.bound,
  );
  // A value that is set but no longer offered stays listed, so the select does not read "None"
  // while alerts still go there. Only once the list has loaded: before that, "None" would be a guess.
  const held = (path: string, offered: { value: string; label: string }[], what: string) =>
    path && !offered.some((one) => one.value === path)
      ? [...offered, { value: path, label: `${path} (${what})` }]
      : offered;
  const scriptOptions = (scripts.data?.items ?? []).map((one) => ({
    value: one.path,
    label: one.path,
  }));
  const connectionOptions = httpConnections.map((one) => ({ value: one.path, label: one.path }));
  const loadErrors: [string, { error?: unknown; reload: () => void }][] = [
    ["the alert settings", settings],
    ["the scripts", scripts],
    ["the connections", connections],
  ];

  // Saving the default changes the workspace; the test posts through a connection, which is its own
  // permission (`connection:write`), so a developer who may do the one is not shut out of the other.
  const mayChange = useCan(workspaceRoot, "workspace:write");
  useNavigationGuard(changed && mayChange, "Your changes to the alerts are not saved.");
  const mayTest = useMay(workspaceRoot, "connection:write")("connection:write");

  return (
    <Page
      title="Alerts"
      description="Who is told when a script, a flow or a model run fails for the last time. A script's own onFailure replaces this workspace's default, as a whole. More failures of one script within ten minutes of an alert are counted on it, not sent again."
    >
      <section aria-label="Default" className="flex max-w-2xl flex-col gap-3">
        <h2 className="m-0 text-title font-semibold">This workspace's default</h2>
        {loadErrors.map(([what, load]) =>
          load.error ? (
            <ErrorState key={what} what={what} error={load.error} onRetry={load.reload} />
          ) : null,
        )}
        {settings.data ? (
          <>
            <Can
              base={workspaceRoot}
              permission="workspace:write"
              what="where this workspace's alerts go"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <SelectField
                  name="handler"
                  label={CHOICES.script}
                  value={script}
                  disabled={!editable}
                  options={[
                    { value: "", label: "None" },
                    ...(scripts.data || scripts.error
                      ? held(script, scriptOptions, "not found")
                      : scriptOptions),
                  ]}
                  onChange={choose("script")}
                />
                <SelectField
                  name="notify"
                  label={CHOICES.notify}
                  value={notifyPath}
                  disabled={!editable}
                  options={[
                    { value: "", label: "None" },
                    ...(connections.data || connections.error
                      ? held(notifyPath, connectionOptions, "no longer set up here")
                      : connectionOptions),
                  ]}
                  onChange={choose("notify")}
                />
              </div>
              <p className="m-0 text-body-sm text-ink-muted">
                The script is given the failed run. The connection is posted a summary as JSON, with
                a line of text a chat webhook shows as it is.
              </p>
            </Can>
            {clash ? <Notice tone="attention">{clash}</Notice> : null}
            <div className="flex flex-wrap items-center gap-2">
              {editable ? (
                <Button
                  variant="primary"
                  disabled={!changed || saving || !mayChange}
                  onClick={save}
                >
                  Save
                </Button>
              ) : null}
              {notifyPath ? (
                <Button
                  disabled={following.waiting || !mayTest}
                  {...(mayTest ? {} : { tooltip: `It needs connection:write. ${askForAccess()}` })}
                  onClick={async () => {
                    setTested(undefined);
                    try {
                      const task = await api.post<{ id: string }>(`${root}/alert-tests`, {
                        connection: notifyPath,
                      });
                      setTesting(task.id);
                    } catch (error) {
                      setTested({ tone: "danger", text: failureText(error) });
                    }
                  }}
                >
                  {following.waiting
                    ? following.slow
                      ? "Waiting for a worker…"
                      : "Sending…"
                    : "Send a test alert"}
                </Button>
              ) : null}
              {tested ? <Badge tone={tested.tone}>{tested.text}</Badge> : null}
            </div>
          </>
        ) : settings.error ? null : (
          // A save replaces both choices, so neither is offered before the stored ones are known.
          <Loading what="the alert settings" />
        )}
      </section>

      {(settings.data?.overrides.length ?? 0) > 0 ? (
        <section aria-label="Set by scripts" className="flex flex-col gap-2">
          <h2 className="m-0 text-title font-semibold">Set by scripts themselves</h2>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {settings.data?.overrides.map((one) => (
              <li key={one.path} className="flex flex-wrap items-center gap-2 text-body">
                <Link to={`${link}/scripts/edit/${one.path}`} className="font-mono text-code">
                  {one.path}
                </Link>
                <span className="text-ink-muted">
                  {[
                    one.script ? `starts ${one.script}` : null,
                    one.notify ? `posts to ${one.notify}` : null,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </span>
                {one.ownership === "code" ? <OwnershipTag place="repository" /> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label="Recent alerts" className="flex flex-col gap-2">
        <h2 className="m-0 text-title font-semibold">Recent alerts</h2>
        {alerts.error ? (
          <ErrorState error={alerts.error} onRetry={alerts.reload} />
        ) : shown.length === 0 ? (
          <p className="m-0 text-ink-muted">
            {alerts.data ? "No alert has been sent from this workspace." : "Loading…"}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {shown.map((one) => (
              <li key={one.id} className="flex flex-col gap-0.5 py-2">
                <span className="flex flex-wrap items-center gap-2">
                  <Link
                    to={
                      one.kind === "pipeline_run"
                        ? `${link}/pipeline-runs/${one.id}`
                        : one.kind === "model_stale"
                          ? pipelineHref(link, folderOf(one.name), one.name)
                          : `${link}/runs/${one.id}`
                    }
                    className={one.pipeline ? "text-code" : "font-mono text-code"}
                  >
                    {one.kind === "pipeline_run" && one.pipeline ? (
                      // A run of a whole pipeline is titled by the pipeline, with its path (#812).
                      <RunName
                        run={{
                          model: one.name,
                          pipeline: one.pipeline,
                          pipelineTitle: one.pipelineTitle,
                        }}
                      />
                    ) : (
                      one.name
                    )}
                  </Link>
                  {one.kind === "model_stale" ? <Badge>Stale</Badge> : null}
                  <span className="text-meta text-ink-muted">{ago(one.at)}</span>
                  {one.notified === true ? (
                    <StatePill state="posted" />
                  ) : one.notified === false ? (
                    <StatePill state="not_posted" />
                  ) : null}
                  {one.repeats > 0 ? <Badge>+{one.repeats} more</Badge> : null}
                </span>
                {one.error ? (
                  <span className="text-body-sm text-ink-muted">{one.error}</span>
                ) : null}
                {one.notifyError ? (
                  <span className="text-body-sm text-danger">{one.notifyError}</span>
                ) : null}
                {one.handlerRunId ? (
                  <Link to={`${link}/runs/${one.handlerRunId}`} className="text-meta">
                    The script it started
                  </Link>
                ) : one.handlerError ? (
                  <span className="text-body-sm text-danger">{one.handlerError}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {alerts.data?.nextBefore ? (
          <div>
            <Button size="small" onClick={() => setBefore(alerts.data?.nextBefore ?? undefined)}>
              Older alerts
            </Button>
          </div>
        ) : null}
      </section>
    </Page>
  );
}
