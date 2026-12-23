import { codeSpan } from "@volvel/manifest";
import { Button } from "@volvel/ui";
import { useEffect, useState } from "react";
import { invalidatePrefix, useLoad } from "../api.ts";
import { StateAnnouncer } from "../kit/Announce.tsx";
import { ANY_CREDENTIAL, CREDENTIAL } from "../kit/credentialWords.ts";
import { DiffView } from "../kit/DiffView.tsx";
import { Elapsed } from "../kit/Elapsed.tsx";
import { KeyValues } from "../kit/layout.tsx";
import { ObjectLink, objectHref, triggerKey } from "../kit/objects.tsx";
import { ImpactPreview, rebuiltFromScratch, WriteModeSentence } from "../kit/pipelines.tsx";
import {
  applyInEditor,
  type DraftKind,
  type DraftProposal,
  isDraftKind,
  useEditorOpenFor,
} from "../kit/proposals.tsx";
import { SecretField } from "../kit/SecretField.tsx";
import { useShowAll } from "../kit/ShowAll.tsx";
import { CertificateField, sourceSecretWords } from "../kit/SourceForm.tsx";
import { EnvTag, StatePill, stateOf } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { workersHref } from "../kit/WorkerWait.tsx";
import { Link, TEXT_LINK } from "../router.tsx";
import {
  AFTER_WORDS,
  afterId,
  behindProps,
  Confirmation,
  ConfirmationAccepted,
  ConfirmationActions,
  ConfirmationRejected,
  ConfirmationRequest,
  type ConfirmationState,
  ConfirmationTitle,
} from "./Confirmation.tsx";
import type { Action, Refusal } from "./chat.ts";
import { ReplyText } from "./Reply.tsx";
import { shortId } from "./toolWords.ts";

/**
 * A value longer than this many characters, or than `VALUE_LINES` lines, is cut to that many lines
 * until **Show all**: about what the panel's width holds in 12 lines.
 */
const VALUE_SHOWN = 600;
const VALUE_LINES = 12;

/**
 * One input as a card lists it: the whole value, as text, wrapped (#265). Do it runs with this
 * value, so none of it is cut away for good: a long one is cut to 12 lines, and **Show all** shows
 * the rest.
 */
export function InputValue({ value }: { value: string }) {
  const long = [...value].length > VALUE_SHOWN || value.split("\n").length > VALUE_LINES;
  const { box, cutting, button } = useShowAll<HTMLSpanElement>(long);
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      <span
        ref={box}
        data-input-value=""
        className={`w-full min-w-0 whitespace-pre-wrap font-mono text-code [overflow-wrap:anywhere] ${cutting ? "line-clamp-12" : "block"}`}
      >
        {value}
      </span>
      {button}
    </span>
  );
}

/** A card's diff, cut to 12 rem until **Show all**. A diff that is all in view has no button. */
function CardDiff({
  diff,
}: {
  diff: Pick<DraftProposal, "before" | "after" | "beforeLabel" | "afterLabel">;
}) {
  const { box, cutting, button } = useShowAll<HTMLPreElement>(diff.before !== diff.after);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <DiffView
        before={diff.before}
        after={diff.after}
        beforeLabel={diff.beforeLabel}
        afterLabel={diff.afterLabel}
        maxHeight={cutting ? "12rem" : "none"}
        boxRef={box}
      />
      {button}
    </div>
  );
}

/** A list of names as code: `a`, `a` and `b`, `a`, `b` and `c`. */
const codeList = (names: readonly string[]) => {
  const coded = names.map((one) => codeSpan(one));
  return coded.length > 1 ? `${coded.slice(0, -1).join(", ")} and ${coded.at(-1)}` : coded[0];
};

/**
 * Where a drafted model's rows come from, when it is not a SELECT over the workspace's tables
 * (#531): an extract copies a data source's table, and a code model's code makes them, both on a
 * worker. Nothing for a SQL model.
 */
export function modelOriginWords(model: NonNullable<DraftProposal["model"]>): string | undefined {
  if (model.extract) {
    return `A worker copies the table ${codeSpan(model.extract.table)} from the data source ${codeSpan(model.extract.source)}.`;
  }
  if (model.code) {
    const uses = [
      model.code.connections.length > 0
        ? `the ${model.code.connections.length === 1 ? "connection" : "connections"} ${codeList(model.code.connections)}`
        : "",
      model.code.sources.length > 0
        ? `the data ${model.code.sources.length === 1 ? "source" : "sources"} ${codeList(model.code.sources)}`
        : "",
    ].filter(Boolean);
    return `Its rows come from its code, run on a worker${uses.length > 0 ? `, which uses ${uses.join(" and ")}` : ""}.`;
  }
  return undefined;
}

/**
 * A partitioned model's table, for its card (#531, decision 0021; #680): "Partitions are months
 * in UTC, each rewritten whole; it deletes what is older than 24 months." The sentence above it
 * says "stored by month".
 */
export function partitionWords(partition: { grain: string; keep?: string }): string {
  return `Partitions are ${partition.grain}s in UTC, each rewritten whole${partition.keep ? `; it deletes what is older than ${partition.keep}` : ""}.`;
}

/** The change to a draft an action carries, when it is one (#266): what Apply lays on its editor. */
export const draftProposalOf = (diff: unknown): DraftProposal | undefined => {
  const one = diff as Partial<DraftProposal> | null | undefined;
  return one &&
    typeof one.path === "string" &&
    isDraftKind(one.kind) &&
    Array.isArray(one.parts) &&
    one.body
    ? (one as DraftProposal)
    : undefined;
};

/**
 * A change to a dashboard of the person's own an action carries (#380): which one, and for a save
 * the diff, for a share who sees it now and after. It has no editor to apply in.
 */
export interface DashboardProposal {
  kind: "dashboard";
  id: string | null;
  title: string;
  link: string | null;
  before?: string;
  after?: string;
  beforeLabel?: string;
  afterLabel?: string;
  base?: { revision: number | null; create: boolean };
  audience?: { now: string; after: string };
}
export const dashboardProposalOf = (diff: unknown): DashboardProposal | undefined => {
  const one = diff as Partial<DashboardProposal> | null | undefined;
  return one && one.kind === "dashboard" && typeof one.title === "string"
    ? (one as DashboardProposal)
    : undefined;
};

/**
 * The binding an action sets up, when it is one (#379): the card draws a secure field for its
 * password from this. What is typed there goes with Do it to the instance, never to the model.
 */
export interface BindingProposal {
  kind: "data_source" | "connection";
  path: string;
  connector: string;
  /** A secret is stored now. */
  stored: boolean;
  /** Leaving the field empty keeps the stored one. */
  keepsStored: boolean;
  /** How a SQL Server data source signs in: its secret is named by it, and the Azure identity has none. */
  signIn?: string;
}

export const bindingOf = (diff: unknown): BindingProposal | undefined => {
  const one = (diff as { binding?: Partial<BindingProposal> } | null | undefined)?.binding;
  return one &&
    (one.kind === "data_source" || one.kind === "connection") &&
    typeof one.path === "string" &&
    typeof one.connector === "string"
    ? {
        kind: one.kind,
        path: one.path,
        connector: one.connector,
        stored: one.stored === true,
        keepsStored: one.keepsStored === true,
        ...(typeof one.signIn === "string" ? { signIn: one.signIn } : {}),
      }
    : undefined;
};

/**
 * What the binding's secret is called on the card, in the words of its own screen: a data
 * source's by how it signs in (kit/SourceForm.tsx). None for one that keeps no secret.
 */
export const secretWords = (binding: BindingProposal) =>
  binding.kind === "data_source"
    ? sourceSecretWords(binding.signIn)
    : (CREDENTIAL[binding.connector] ?? ANY_CREDENTIAL);

/** What the tool answered for this action, as the conversation keeps it. */
export interface ActionResult {
  content: unknown;
  isError: boolean;
}

/** The words of a refusal a tool answered with: `{error}`, or words. */
const refusalWords = (content: unknown): string => {
  if (typeof content === "string") return content;
  const error = (content as { error?: unknown } | null)?.error;
  return typeof error === "string" ? error : "It was not done.";
};

/** Whether a change was begun and nobody knows its end: the instance stopped while it did it. */
export const notKnown = (result: ActionResult | undefined): boolean =>
  (result?.content as { unknown?: unknown } | null | undefined)?.unknown === true;

/** What a run a result names is of: a script, a flow, or models (a pipeline run, #409). */
type RunKind = "script" | "flow" | "pipeline";

/** A run a result names: the script's, the flow's, or the models' (#409). */
const runOf = (content: unknown): { id: string; status: string; kind: RunKind } | undefined => {
  const one = (content ?? {}) as Record<string, unknown>;
  const id = one.pipelineRunId ?? one.flowRunId ?? one.runId;
  if (typeof id !== "string") return undefined;
  return {
    id,
    status: typeof one.status === "string" ? one.status : "running",
    kind:
      typeof one.pipelineRunId === "string"
        ? "pipeline"
        : typeof one.flowRunId === "string"
          ? "flow"
          : "script",
  };
};

/** Where each kind of run is read, and where its page is. */
const RUN_ROUTE: Record<RunKind, { api: string; page: string }> = {
  script: { api: "runs", page: "runs" },
  flow: { api: "flow-runs", page: "runs" },
  pipeline: { api: "pipeline-runs", page: "pipeline-runs" },
};

/** The card's state, from the action as kept and what this tab knows of it. */
export function cardState(
  action: Pick<Action, "status" | "expiresAt">,
  options: {
    refusal?: Refusal | undefined;
    working?: boolean;
    now: number;
    result?: ActionResult | undefined;
  },
): ConfirmationState {
  switch (action.status) {
    case "pending":
      if (options.refusal && !WAITS.includes(options.refusal.code)) return "refused";
      if (options.working) return "working";
      if (action.expiresAt && Date.parse(action.expiresAt) <= options.now) return "expired";
      return "waiting";
    case "running":
      return "working";
    case "done":
      return "done";
    case "declined":
      return "declined";
    case "expired":
      return "expired";
    case "failed":
      // A run that was started and then failed was done: its record links to the failed run.
      if (runOf(options.result?.content)) return "done";
      return notKnown(options.result) ? "unknown" : "refused";
  }
}

/** Refusals after which the card still waits: the draft is open somewhere, or it changed. */
const WAITS = ["draft_open", "changed", "not_open"];

/** Now, again when the card's time limit passes, so a card left open reads as expired. */
function useExpiry(expiresAt: string | undefined, waiting: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!waiting || !expiresAt) return;
    const left = Date.parse(expiresAt) - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(left + 50, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [expiresAt, waiting]);
  return now;
}

/** Whether a run is still going. */
const going = (status: string) =>
  ["queued", "running", "waiting_approval", "waiting_time"].includes(status);

/** A run started from the chat: its state, read again until it ends, and a link to its page. */
function RunResult({
  tenantId,
  workspaceId,
  run,
}: {
  tenantId: string;
  workspaceId: string;
  run: { id: string; status: string; kind: RunKind };
}) {
  const [live, setLive] = useState(() => going(run.status));
  const root = `/tenants/${tenantId}/workspaces/${workspaceId}`;
  const route = RUN_ROUTE[run.kind];
  const loaded = useLoad<{
    status: string;
    state?: string;
    startedAt?: string | null;
    finishedAt?: string | null;
    // A pipeline run is answered inside `pipelineRun`, with its model runs (#409).
    pipelineRun?: { status: string; createdAt: string; finishedAt: string | null };
  }>(`${root}/${route.api}/${run.id}`, { every: live ? 3000 : undefined });
  const pipeline = loaded.data?.pipelineRun;
  const data: { status: string; state?: string | undefined } | undefined = pipeline
    ? { status: pipeline.status }
    : loaded.data;
  const startedAt = pipeline ? pipeline.createdAt : loaded.data?.startedAt;
  const finishedAt = pipeline ? pipeline.finishedAt : loaded.data?.finishedAt;
  const status = data?.status ?? run.status;
  // The state the runs list shows (a flow held at an approval, a run canceled), not the stored
  // status, whose `cancelled` no pill knows (#377).
  const state = stateOf(data?.state ?? (status === "cancelled" ? "canceled" : status));
  const ended = data !== undefined && !going(data.status);
  useEffect(() => {
    if (ended) setLive(false);
  }, [ended]);
  return (
    <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta">
      <StatePill state={state} />
      {startedAt ? <Elapsed from={startedAt} to={finishedAt} /> : null}
      <Link
        to={`/t/${tenantId}/workspaces/${workspaceId}/${route.page}/${run.id}`}
        className={TEXT_LINK}
      >
        Open the run <span className="font-mono">{shortId(run.id)}</span>
      </Link>
      <StateAnnouncer state={state} label="The run" />
    </p>
  );
}

/** What a done action made: a run (started or canceled), a decided approval's run, a trigger paused or resumed, a draft, or a deletion or a discard. */
export function Made({
  tenantId,
  action,
  result,
}: {
  tenantId: string;
  action: Action;
  result: ActionResult | undefined;
}) {
  const workspace = action.workspace;
  const content = (result?.content ?? {}) as Record<string, unknown>;
  // A dashboard of the person's own changed (#380): the Dashboards screen behind shows it now.
  const dashboardDone =
    dashboardProposalOf(action.diff) !== undefined && result !== undefined && !result.isError;
  const workspaceId = workspace?.id;
  // Read again once it is done, and again once it is undone.
  const changed = `${dashboardDone}:${action.undoneAt ?? ""}`;
  useEffect(() => {
    if (changed.startsWith("true") && workspaceId) {
      invalidatePrefix(`/tenants/${tenantId}/workspaces/${workspaceId}/dashboards`);
    }
  }, [changed, tenantId, workspaceId]);
  const run = runOf(content);
  if (run && workspace)
    return <RunResult tenantId={tenantId} workspaceId={workspace.id} run={run} />;
  const flowRunId = action.inputs?.find((one) => one.name === "flowRunId")?.value;
  if (typeof content.decided === "string" && workspace && flowRunId) {
    return (
      <p className="m-0 text-meta">
        {content.decided === "approved" ? "Approved." : "Rejected."}{" "}
        <Link
          to={`/t/${tenantId}/workspaces/${workspace.id}/runs/${flowRunId}`}
          className={TEXT_LINK}
        >
          Open the run <span className="font-mono">{shortId(flowRunId)}</span>
        </Link>
      </p>
    );
  }
  // A dashboard of the person's own made, saved, shared or deleted (#380), and where it is.
  const dashboard = dashboardProposalOf(action.diff);
  if (dashboard && typeof content.dashboard === "object" && content.dashboard) {
    const made = content.dashboard as { new?: unknown };
    const said = content.deleted
      ? "Deleted."
      : typeof content.shownTo === "string"
        ? `Shown to ${content.shownTo}.`
        : made.new
          ? "Created. Only you see it until you share it."
          : "Saved.";
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-meta">
        <ReplyText text={said} />
        {!content.deleted && typeof content.link === "string" ? (
          <Link to={content.link} className={TEXT_LINK}>
            Open the dashboard
          </Link>
        ) : null}
      </div>
    );
  }
  // A trigger paused or resumed (#377): what it is now, and its row on the Triggers screen.
  if (typeof content.paused === "boolean" && typeof content.trigger === "string" && workspace) {
    const key = triggerKey({
      path: content.trigger,
      node: typeof content.node === "string" ? content.node : null,
    });
    const held =
      content.stillHeldBy === "instance"
        ? " The instance's pause still holds it."
        : content.stillHeldBy === "workspace"
          ? " The workspace's pause still holds it."
          : "";
    return (
      <p className="m-0 min-w-0 text-meta">
        {content.paused ? "Paused." : "Resumed."}
        {held}{" "}
        <Link
          to={`/t/${tenantId}/workspaces/${workspace.id}/triggers?trigger=${encodeURIComponent(key)}`}
          className={`${TEXT_LINK} break-all`}
        >
          Open the trigger <span className="font-mono">{key}</span>
        </Link>
      </p>
    );
  }
  // A draft that deletes a resource, or a draft deleted (#381, #750): what it did, and the Deploy
  // screen, where deploying or discarding stays the person's own act.
  if ((content.deletes || content.discarded) && typeof content.link === "string") {
    return (
      <p className="m-0 flex flex-wrap items-center gap-x-2 text-meta">
        <span>
          {content.deletes
            ? "Saved a draft that deletes it. Nothing is removed until someone deploys it."
            : content.stillDeployed
              ? "Draft deleted. What is deployed stays as it was."
              : "Draft deleted."}
        </span>
        <Link to={content.link} className={TEXT_LINK}>
          Open the Deploy screen
        </Link>
      </p>
    );
  }
  // A data source or connection bound (#379): what its check found, and its page.
  const binding = bindingOf(action.diff);
  if (binding && content.bound === true && workspace) {
    const check = typeof content.check === "string" ? content.check : "";
    // Reached only through a worker of a pool with none online: bound, and not checked, in the
    // words every wait for a worker says, with the way to the workers (#600).
    const unchecked = check.startsWith("not checked: ");
    const said =
      check === "passed"
        ? "Bound, and the check passed."
        : check.startsWith("failed: ")
          ? `Bound, but the check failed: ${check.slice("failed: ".length)}`
          : unchecked
            ? `Bound, and not checked: ${check.slice("not checked: ".length)}`
            : `Bound.${check ? ` The check: ${check}.` : ""}`;
    const workspaceLink = `/t/${tenantId}/workspaces/${workspace.id}`;
    return (
      <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta">
        <span
          className={`[overflow-wrap:anywhere] ${check.startsWith("failed: ") || unchecked ? "text-attention" : ""}`}
          {...(unchecked ? { "data-worker-wait": "no_worker" } : {})}
        >
          {said}
          {content.drafted ? " Its draft waits to be deployed." : ""}
        </span>
        {unchecked ? (
          <Link to={workersHref(workspaceLink)} className={TEXT_LINK}>
            See the workers
          </Link>
        ) : null}
        <Link
          to={objectHref(workspaceLink, binding.kind, binding.path)}
          className={`${TEXT_LINK} break-all`}
        >
          Open the {binding.kind === "data_source" ? "data source" : "connection"}{" "}
          <span className="font-mono">{binding.path}</span>
        </Link>
      </p>
    );
  }
  const proposal = draftProposalOf(action.diff);
  const link = typeof content.link === "string" ? content.link : proposal?.link;
  if (link) {
    return (
      <p className="m-0 flex flex-wrap items-center gap-x-2 text-meta">
        <span>
          {content.applied ? "Applied in the editor." : "Saved as a draft."} Nothing is deployed.
        </span>
        {/* The draft opens in its editor, where deploying stays the person's own act. */}
        <Link to={link} className={TEXT_LINK}>
          Open the draft
        </Link>
      </p>
    );
  }
  return null;
}

/**
 * A change the assistant asks to make (#269): what will happen, where, the details, and Do it or
 * Don't. Nothing is written until Do it. Neither button is focused for the person, and Enter in
 * the composer never presses one (POLISH-010). Once decided, it stays as the record of what
 * happened.
 *
 * A change to a draft whose editor is open in this tab is **Apply**, not Do it: it lands in the
 * editor as one step to undo, and is never saved behind the person (decision 0010, 3). One open
 * elsewhere is refused at Do it with the `draft_open` words, and waits for Apply (#276).
 */
export function ActionCard({
  tenantId,
  action,
  result,
  refusal,
  deciding = false,
  behind = false,
  onDecide,
  onRefused,
  onAskAgain,
}: {
  tenantId: string;
  action: Action;
  result?: ActionResult | undefined;
  refusal?: Refusal | undefined;
  deciding?: boolean;
  /**
   * An earlier change of the same reply still waits (#460): this one says "After the one above.",
   * and its buttons are inactive until that one is decided.
   */
  behind?: boolean;
  /**
   * None while the reply that proposed it is still being written, or when the person can't send.
   * `secret` is what the person typed in a binding's secure field (#379).
   */
  onDecide?: ((decision: "do" | "decline" | "applied", secret?: string) => void) | undefined;
  /** Apply was refused in the open editor: the card says why. */
  onRefused?: ((refusal: Refusal) => void) | undefined;
  /** Sends a message that asks for the change again. */
  onAskAgain?: (() => void) | undefined;
}) {
  const proposal = draftProposalOf(action.diff);
  const dashboard = dashboardProposalOf(action.diff);
  // What the diff is of: a draft's file, or a dashboard of the person's own (#380).
  const diff =
    proposal ??
    (dashboard && typeof dashboard.before === "string" && typeof dashboard.after === "string"
      ? {
          before: dashboard.before,
          after: dashboard.after,
          beforeLabel: dashboard.beforeLabel ?? "Saved",
          afterLabel: dashboard.afterLabel ?? "The assistant's change",
        }
      : undefined);
  const binding = bindingOf(action.diff);
  const words = binding ? secretWords(binding) : undefined;
  // Typed on this card only, sent with Do it, and forgotten once it is pressed (#379).
  const [secret, setSecret] = useState("");
  const here = useEditorOpenFor(proposal?.kind, proposal?.path);
  const [applying, setApplying] = useState(false);
  const working = deciding || applying;
  const now = useExpiry(action.expiresAt, action.status === "pending");
  const state = cardState(action, { refusal, working, now, ...(result ? { result } : {}) });
  const production = action.workspace?.type === "production";
  const cardId = `assistant-action-${action.id}`;
  // Only a card that waits is held behind another: one being done, or decided, is not.
  const held = behind && state === "waiting";
  const workspaceLink = action.workspace ? `/t/${tenantId}/workspaces/${action.workspace.id}` : "";

  const apply = async () => {
    if (!proposal || !onDecide || held) return;
    setApplying(true);
    try {
      const applied = await applyInEditor(proposal);
      if (applied.applied) onDecide("applied");
      else onRefused?.({ code: applied.reason, words: applied.words });
    } finally {
      setApplying(false);
    }
  };

  const rows = [
    ...(action.workspace
      ? [
          {
            label: "Where",
            value: (
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">{action.workspace.name}</span>
                {production ? <EnvTag type="production" /> : null}
              </span>
            ),
          },
        ]
      : []),
    ...(proposal && workspaceLink
      ? [
          {
            label: kindLabel(proposal.kind),
            value: (
              // A long path is cut, with the whole of it on hover and read whole by a screen reader.
              <span title={proposal.path} className="block min-w-0">
                <ObjectLink
                  link={workspaceLink}
                  kind={proposal.kind}
                  path={proposal.path}
                  className="block min-w-0 truncate font-mono text-code"
                />
              </span>
            ),
          },
        ]
      : []),
    // A dashboard of the person's own: which one, and for a share who sees it now and after.
    ...(dashboard
      ? [
          {
            label: "Dashboard",
            value:
              dashboard.link && state !== "done" ? (
                <Link
                  to={dashboard.link}
                  className={`${TEXT_LINK} block min-w-0 [overflow-wrap:anywhere]`}
                >
                  {dashboard.title}
                </Link>
              ) : (
                <span className="block min-w-0 [overflow-wrap:anywhere]">{dashboard.title}</span>
              ),
          },
          ...(dashboard.audience
            ? [
                { label: "Seen now by", value: <ReplyText text={dashboard.audience.now} /> },
                { label: "Will be seen by", value: <ReplyText text={dashboard.audience.after} /> },
              ]
            : []),
        ]
      : []),
    // A binding is said whole in its summary; its path is the row.
    ...(binding
      ? [
          {
            label: binding.kind === "data_source" ? "Data source" : "Connection",
            value: (
              <span title={binding.path} className="block min-w-0 truncate font-mono text-code">
                {binding.path}
              </span>
            ),
          },
        ]
      : []),
    // A draft's change is its diff; anything else shows what it is given.
    ...(proposal || dashboard || binding
      ? []
      : (action.inputs ?? []).map((one) => ({
          label: one.name,
          // The value is code; its Show all is a control, in the card's own type.
          value: <InputValue value={one.value} />,
        }))),
  ];

  return (
    <Confirmation
      id={cardId}
      state={state}
      production={production}
      label="A change the assistant asks to make"
    >
      <ConfirmationTitle>
        <ReplyText text={action.summary} />
      </ConfirmationTitle>
      {production && (state === "waiting" || state === "working") ? (
        <p className="m-0 text-meta text-attention">
          This is a production workspace. What this changes, changes in production.
        </p>
      ) : null}
      {rows.length > 0 ? <KeyValues stacked rows={rows} /> : null}
      {proposal?.reaches?.length ? (
        // What the draft does outside once deployed, before the person says yes to it (#376).
        <div className="flex min-w-0 flex-col gap-1 text-meta" data-testid="draft-reaches">
          <p className="m-0 font-medium text-ink">Once deployed</p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-attention [overflow-wrap:anywhere]">
            {proposal.reaches.map((one) => (
              <li key={one}>
                <ReplyText text={one} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {proposal?.model ? (
        // A model's card says how it writes and what reads its table, as its editor does (#409).
        <div className="flex min-w-0 flex-col gap-2 text-meta" data-testid="draft-model">
          {modelOriginWords(proposal.model) ? (
            // Where an extract's or a code model's rows come from, before how they are written (#531).
            <p className="m-0 [overflow-wrap:anywhere]" data-model-origin="">
              <ReplyText text={modelOriginWords(proposal.model) as string} />
            </p>
          ) : null}
          {proposal.model.extract?.notes?.length ? (
            // What the deploy review will say of the columns it copies, in the extract editor's
            // words and heading (#601): a time without a zone is read as UTC unless `zones:` says.
            <section
              aria-label="What the deploy review says of its types"
              className="flex min-w-0 flex-col gap-1"
              data-model-notes=""
            >
              <p className="m-0 font-medium text-ink">What the deploy review says of its types</p>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 [overflow-wrap:anywhere]">
                {proposal.model.extract.notes.map((one) => (
                  <li key={one}>
                    <ReplyText text={one} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <p className="m-0">
            <WriteModeSentence
              mode={proposal.model.writeMode}
              keys={proposal.model.mergeKey ?? []}
              reads={proposal.model.incremental}
              stored={proposal.model.partition?.grain as "day" | "week" | "month" | undefined}
              // A new model has not run; a change to a deployed one says nothing of its runs (#494).
              ran={proposal.base.create ? false : undefined}
            />
          </p>
          {proposal.model.partition ? (
            <p className="m-0" data-model-partition="">
              {partitionWords(proposal.model.partition)}
            </p>
          ) : null}
          <ImpactPreview
            action="save"
            link={workspaceLink || undefined}
            tables={[
              {
                path: proposal.path,
                builtBy: proposal.path,
                ...rebuiltFromScratch(proposal.model.writeMode, proposal.model.incremental),
                readers: proposal.model.readers,
              },
            ]}
          />
        </div>
      ) : null}
      {diff ? <CardDiff diff={diff} /> : null}
      {binding && onDecide && (state === "waiting" || state === "working") && words ? (
        // The password is typed here, and goes with Do it to this instance only (#379). There is
        // no form: Enter in the field never presses Do it (POLISH-010). A certificate is a file,
        // chosen as on Data sources (kit/SourceForm.tsx); the worker's Azure identity keeps none.
        <div className="flex min-w-0 flex-col gap-1" data-binding-secret="">
          {binding.signIn === "entra-certificate" ? (
            <CertificateField
              value={secret}
              error={undefined}
              stored={binding.keepsStored ? {} : undefined}
              disabled={working || held}
              onChange={setSecret}
              after=" It goes to this instance, sealed, and never to the assistant."
            />
          ) : (
            <SecretField
              label={words.label}
              name={`assistant-secret-${action.id}`}
              stored={binding.keepsStored}
              value={secret}
              onChange={setSecret}
              disabled={working || held}
              hint={`${words.hint} It goes to this instance, sealed, and never to the assistant.`}
            />
          )}
        </div>
      ) : null}
      <ConfirmationRequest>
        {refusal && WAITS.includes(refusal.code) ? (
          <div role="alert" className="flex flex-col gap-1.5 text-meta text-attention">
            <p className="m-0">{refusal.words}</p>
            {refusal.code === "changed" && onAskAgain ? (
              <Button size="small" onClick={onAskAgain} className="self-start">
                Ask again
              </Button>
            ) : null}
          </div>
        ) : held && onDecide ? (
          <p id={afterId(cardId)} className="m-0 text-meta text-ink-muted" data-behind="">
            {AFTER_WORDS}
          </p>
        ) : (
          <p className="m-0 text-meta text-ink-muted">
            {state === "working"
              ? "Being done…"
              : !onDecide
                ? "Waits for you once the reply ends."
                : here
                  ? `The ${proposal ? kindLabel(proposal.kind).toLowerCase() : "draft"} is open here: Apply puts the change in its editor as one step to undo.`
                  : "Nothing is done until you press Do it."}
          </p>
        )}
      </ConfirmationRequest>
      {onDecide ? (
        <ConfirmationActions>
          {here ? (
            <Button
              size="small"
              variant="primary"
              loading={working}
              {...(held ? behindProps(cardId) : {})}
              onClick={() => void apply()}
            >
              Apply
            </Button>
          ) : (
            <Button
              size="small"
              variant="primary"
              loading={working}
              {...(held ? behindProps(cardId) : {})}
              onClick={() => {
                if (working || held) return;
                if (binding && secret !== "") {
                  const typed = secret;
                  setSecret("");
                  onDecide("do", typed);
                } else onDecide("do");
              }}
            >
              Do it
            </Button>
          )}
          <Button
            size="small"
            disabled={working}
            {...(held ? behindProps(cardId) : {})}
            onClick={() => {
              if (!held) onDecide("decline");
            }}
          >
            Don't
          </Button>
        </ConfirmationActions>
      ) : null}
      <ConfirmationAccepted>
        <p className="m-0 text-meta text-ink-muted" data-outcome="done">
          Done by you
          {action.decidedAt ? (
            <>
              {" · "}
              <Time value={action.decidedAt} />
            </>
          ) : null}
        </p>
        <Made tenantId={tenantId} action={action} result={result} />
      </ConfirmationAccepted>
      <ConfirmationRejected>
        <div className="flex flex-col gap-1.5 text-meta" data-outcome={state}>
          <p
            className={`m-0 ${state === "refused" ? "text-danger" : state === "unknown" ? "text-attention" : "text-ink-muted"}`}
          >
            {outcomeWords(state, action, refusal, result)}
            {state === "declined" && !action.wroteAgain && action.decidedAt ? (
              <>
                {" · "}
                <Time value={action.decidedAt} />
              </>
            ) : null}
          </p>
          {state === "unknown" ? <WhereToLook link={workspaceLink} action={action} /> : null}
          {state === "expired" && onAskAgain ? (
            <Button size="small" onClick={onAskAgain} className="self-start">
              Ask again
            </Button>
          ) : null}
          {state === "refused" && action.status === "pending" && onDecide ? (
            // Refused, yet still waiting on the instance: Don't sets it aside, so the changes
            // after it can be decided (#460). Declining needs no permission.
            <Button
              size="small"
              loading={deciding}
              className="self-start"
              onClick={() => onDecide("decline")}
            >
              Don't
            </Button>
          ) : null}
        </div>
      </ConfirmationRejected>
    </Confirmation>
  );
}

/** The screen that shows whether a change was made, by the tool that makes it. */
const SCREENS: Record<string, { page: string; name: string }> = {
  run: { page: "runs", name: "the runs" },
  start: { page: "runs", name: "the runs" },
  cancel_run: { page: "runs", name: "the runs" },
  cancel_flow_run: { page: "runs", name: "the runs" },
  decide_approval: { page: "runs", name: "the runs" },
  delete_resource: { page: "changes", name: "the Deploy screen" },
  discard_draft: { page: "changes", name: "the Deploy screen" },
  pause_trigger: { page: "triggers", name: "the Triggers screen" },
  resume_trigger: { page: "triggers", name: "the Triggers screen" },
};

/**
 * The way to where a person sees whether a change was made. A draft and a dashboard have their
 * link in the change itself, except where Auto lists it.
 */
export function WhereToLook({ link, action }: { link: string; action: Action }) {
  const screen = SCREENS[action.tool];
  const binding = bindingOf(action.diff);
  const to = !link
    ? undefined
    : screen
      ? { href: `${link}/${screen.page}`, name: screen.name }
      : binding
        ? {
            href: objectHref(link, binding.kind, binding.path),
            name: binding.kind === "data_source" ? "the data source" : "the connection",
          }
        : undefined;
  const made = draftProposalOf(action.diff)?.link ?? dashboardProposalOf(action.diff)?.link;
  const shown =
    to ??
    (action.auto && made
      ? { href: made, name: draftProposalOf(action.diff) ? "the draft" : "the dashboard" }
      : undefined);
  return shown ? (
    <Link to={shown.href} className={`${TEXT_LINK} self-start`}>
      Open {shown.name}
    </Link>
  ) : null;
}

/** What the card's row names the draft by. */
const KIND_LABELS: Record<DraftKind, string> = {
  flow: "Flow",
  script: "Script",
  table: "Table",
  model: "Model",
  dashboard: "Dashboard",
  app: "App",
  interface: "Interface",
  doc: "Page",
  query: "Query",
  schedule: "Schedule",
  trigger: "Trigger",
};
const kindLabel = (kind: DraftKind) => KIND_LABELS[kind];

/** The record of a change that was not done, in words. */
export function outcomeWords(
  state: ConfirmationState,
  action: Pick<Action, "wroteAgain">,
  refusal: Refusal | undefined,
  result: ActionResult | undefined,
): string {
  if (state === "declined") return action.wroteAgain ? "Declined: you wrote again" : "You declined";
  if (state === "expired") return "Expired: ask again";
  if (state === "unknown") return refusalWords(result?.content);
  if (state === "refused") {
    return `Refused: ${refusal ? refusal.words : refusalWords(result?.content)}`;
  }
  return "";
}

/** What a screen reader is told when a card arrives, and when it is decided. */
export function announcement(action: Action, state: ConfirmationState): string {
  // A summary is Markdown: its code marks are not read out, and an escaped mark is read as itself.
  const plain = action.summary
    .replaceAll("**", "")
    .replace(/\\([!-/:-@[-`{-~])|`/g, (_mark, escaped: string | undefined) => escaped ?? "");
  // A question the assistant asks, and what Auto did by itself, are said in their own words (#288).
  if (action.tool === "ask_person") {
    return state === "waiting"
      ? `The assistant asks you: ${plain}`
      : state === "done"
        ? "You answered the assistant's question."
        : "";
  }
  if (action.auto) {
    return state === "done" ? `Done by itself in Auto: ${plain}` : "";
  }
  switch (state) {
    case "waiting":
      return `The assistant asks: ${plain} Do it or Don't.`;
    case "working":
      return "";
    case "done":
      return `Done: ${plain}`;
    case "declined":
      return action.wroteAgain
        ? "The change was declined: you wrote again."
        : "You declined the change.";
    case "refused":
      return "The change was refused, and nothing was done.";
    case "unknown":
      return `It is not known whether this was done: ${plain}`;
    case "expired":
      return "The change expired, and nothing was done. Ask again if you still want it.";
  }
}
