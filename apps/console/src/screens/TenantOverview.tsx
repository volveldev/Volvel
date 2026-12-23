import { CircleCheck, CirclePause, Cpu, Globe, LifeBuoy } from "lucide-react";
import type { ReactNode } from "react";
import { useLoad, useLoadOf } from "../api.ts";
import { actionWords } from "../audit-words.ts";
import { MayNotRead, useKnown } from "../kit/Can.tsx";
import { ErrorState, Loading, Pending } from "../kit/LoadState.tsx";
import { KeyValues, NextStep, PageHeader, Panel, SectionLabel } from "../kit/layout.tsx";
import { EnvTag, Mono, StatePill } from "../kit/status.tsx";
import { useInstanceStartsWorkers } from "../kit/useInstanceStartsWorkers.ts";
import { when } from "../ListScreen.tsx";
import { Link } from "../router.tsx";
import type { TenantCounts, WorkspaceCounts } from "../Shell.tsx";
import { ConsoleCodeButton, RenameTenantButton } from "./Environments.tsx";
import { FiguresSection, useMayReadFigures } from "./Figures.tsx";
import { PromotionRequests } from "./Promotion.tsx";

/** Actions that recorded a person's own preference, not a change. */
const QUIET_ACTIONS = new Set(["member.recent_set"]);

interface Workspace {
  id: string;
  slug: string;
  name: string;
  type: "production" | "dev";
  linkedWorkspaceId: string | null;
  triggersPaused: boolean;
  /** An operator has paused every trigger in the instance. */
  pausedByInstance?: boolean;
}

interface AuditEntry {
  id: string;
  occurredAt: string;
  actorLabel: string | null;
  /** How a person acted, when not in the console or the API: "via AI assistant" (#358). */
  viaLabel?: string | null;
  actorType: string;
  action: string;
}

const linkClass = "text-action hover:underline";

/** A link that reads as the step to take, beside a notice. */
const Go = ({ to, children }: { to: string; children: ReactNode }) => (
  <Link to={to} className={`${linkClass} text-body-sm font-medium`}>
    {children}
  </Link>
);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A tenant at a glance: what asks for someone, each workspace with its release
 * and its failures, who is here, and what changed last.
 */
export function TenantOverview({ base, tenantId }: { base: string; tenantId: string }) {
  // Each part is asked for only by someone who may read it: the server refuses anyone else.
  const known = useKnown(base, ["tenant:read", "audit:read"]);
  const mayReadTenant = known("tenant:read");
  const mayReadAudit = known("audit:read");
  const mayReadRecord = useKnown(base, ["tenant:read"], { orInstance: true })("tenant:read");
  const tenant = useLoadOf<{
    name: string;
    slug: string;
    managedWorkers?: boolean;
    mayRename?: boolean;
    consoleCode?: boolean;
  }>(mayReadRecord ? base : null);
  const mayReadFigures = useMayReadFigures(base);
  const startsWorkers = useInstanceStartsWorkers(base, tenant.data?.managedWorkers);
  const counts = useLoadOf<TenantCounts>(mayReadTenant ? `${base}/summary` : null);
  const instance = useLoad<{ mail?: boolean }>("/instance");
  const workspaces = useLoad<{ items: Workspace[] }>(`${base}/workspaces`);
  const recent = useLoadOf<{ items: AuditEntry[] }>(mayReadAudit ? `${base}/audit?limit=24` : null);
  // Entries from before moving between workspaces stopped being audited are no change to show.
  const changes = recent.data?.items
    .filter((entry) => !QUIET_ACTIONS.has(entry.action))
    .slice(0, 8);
  const c = counts.data;
  const t = (slug: string) => `/t/${tenantId}/${slug}`;

  // A count the viewer may not read is not zero.
  const unseen = c !== undefined && (c.approvalsWaiting == null || c.domainsToFix == null);
  const attention: ReactNode[] = [];
  const waiting = c?.approvalsWaiting ?? 0;
  // An older server does not say which are the viewer's: then none is claimed.
  const mine = c?.approvalsWaitingMine ?? 0;
  const others = Math.max(0, waiting - mine);
  const mailNote =
    instance.data?.mail === false
      ? "Mail is not set up on this instance, so approvers are not told."
      : "Those who may decide were emailed a link.";
  if (mine > 0) {
    attention.push(
      <NextStep
        key="approvals"
        tone="attention"
        icon={<CirclePause aria-hidden="true" size={16} />}
        title={`${plural(mine, "approval")} waiting for you`}
        detail={
          others > 0
            ? `${others} more wait${others === 1 ? "s" : ""} for someone else. A flow is paused until someone decides. ${mailNote}`
            : `A flow is paused until someone decides. ${mailNote}`
        }
        action={<Go to={t("approvals")}>Decide</Go>}
      />,
    );
  } else if (others > 0) {
    attention.push(
      <NextStep
        key="approvals"
        tone="attention"
        icon={<CirclePause aria-hidden="true" size={16} />}
        title={`${plural(others, "approval")} waiting for someone else to decide`}
        detail="You cannot decide these, but you can see who can and what each waits on."
        action={<Go to={`${t("approvals")}?show=others`}>See who</Go>}
      />,
    );
  }
  if (c?.domainsToFix) {
    attention.push(
      <NextStep
        key="domains"
        tone="attention"
        icon={<Globe aria-hidden="true" size={16} />}
        title={`${plural(c.domainsToFix, "hostname")} to check`}
        detail="Its last check failed, or it is waiting on its DNS record before it can serve."
        action={<Go to={t("domains")}>Check</Go>}
      />,
    );
  }
  if (c?.operatorAccessActive) {
    attention.push(
      <NextStep
        key="operators"
        tone="attention"
        icon={<LifeBuoy aria-hidden="true" size={16} />}
        title={`${plural(c.operatorAccessActive, "operator")} inside this tenant now`}
        detail="Under an access grant you can end at any time."
        action={<Go to={t("operator-access")}>Review</Go>}
      />,
    );
  }
  // Workers the instance starts on demand exit when idle: none online is then the normal state.
  if (c?.workersOnline === 0 && startsWorkers === false) {
    attention.push(
      // Whether a worker is connected is the machine's state, so a picture leaves this row out (screenshot.css).
      <div key="workers" data-worker-state>
        <NextStep
          tone="danger"
          icon={<Cpu aria-hidden="true" size={16} />}
          title="No worker is online"
          detail="Runs wait in the queue until one connects."
          action={<Go to={t("workers")}>Workers</Go>}
        />
      </div>,
    );
  }

  const items = workspaces.data?.items ?? [];
  const production = items.filter((one) => one.type === "production");
  const ordered = [...production, ...items.filter((one) => one.type === "dev")];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        size="display-lg"
        eyebrow="Tenant"
        title={tenant.data?.name ?? "Overview"}
        description="What asks for someone, how each workspace stands, and what changed last."
        meta={tenant.data ? <Mono>{tenant.data.slug}</Mono> : null}
        actions={
          tenant.data ? (
            <>
              <RenameTenantButton
                tenant={{ id: tenantId, ...tenant.data }}
                onDone={tenant.reload}
              />
              <ConsoleCodeButton tenant={{ id: tenantId, ...tenant.data }} onDone={tenant.reload} />
            </>
          ) : null
        }
      />
      {counts.error && c ? <ErrorState error={counts.error} onRetry={counts.reload} /> : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <section aria-labelledby="attention" className="flex flex-col gap-2">
            <SectionLabel>
              <span id="attention">Needs attention</span>
            </SectionLabel>
            {c?.promotionRequests && attention.length === 0 ? null : (
              <Panel className="divide-y divide-line">
                {mayReadTenant === false ? (
                  <div className="px-4 py-3">
                    <MayNotRead what="the counts of this tenant" permission="tenant:read" />
                  </div>
                ) : !c ? (
                  <Pending of={counts} what="the counts" />
                ) : attention.length > 0 ? (
                  attention
                ) : (
                  <NextStep
                    tone={unseen ? "action" : "success"}
                    icon={<CircleCheck aria-hidden="true" size={16} />}
                    title={unseen ? "Nothing you can see needs you" : "Nothing needs you"}
                    detail={
                      unseen
                        ? "Some counts here are not yours to read. Ask an administrator for read access if you need them."
                        : startsWorkers
                          ? "No approvals or promotions waiting, every hostname works, and the instance starts workers when there is work."
                          : "No approvals or promotions waiting, every hostname works, and workers are online."
                    }
                  />
                )}
              </Panel>
            )}
            {c?.promotionRequests ? (
              <PromotionRequests tenantId={tenantId} onDecided={counts.reload} />
            ) : null}
          </section>

          <section aria-labelledby="workspaces" className="flex flex-col gap-2">
            <SectionLabel action={<Go to={t("workspaces")}>All workspaces</Go>}>
              <span id="workspaces">Workspaces</span>
            </SectionLabel>
            {workspaces.error ? (
              <ErrorState error={workspaces.error} onRetry={workspaces.reload} />
            ) : (
              <Panel className="divide-y divide-line">
                {!workspaces.data ? (
                  <Loading />
                ) : ordered.length === 0 ? (
                  <p className="m-0 px-4 py-3 text-ink-muted">
                    No workspaces yet. <Go to={t("workspaces")}>Create one</Go>
                  </p>
                ) : (
                  ordered
                    .slice(0, 12)
                    .map((workspace) => (
                      <WorkspaceLine
                        key={workspace.id}
                        base={base}
                        tenantId={tenantId}
                        workspace={workspace}
                        target={items.find((one) => one.id === workspace.linkedWorkspaceId)}
                      />
                    ))
                )}
              </Panel>
            )}
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          {mayReadTenant === false ? null : (
            <section aria-labelledby="glance" className="flex flex-col gap-2">
              <SectionLabel>
                <span id="glance">At a glance</span>
              </SectionLabel>
              <Panel className="p-4">
                <KeyValues
                  rows={[
                    { label: "Workspaces", value: c?.workspaces ?? "—" },
                    {
                      label: "Members",
                      value:
                        c?.members === null || c?.members === undefined ? (
                          "—"
                        ) : (
                          <Link to={t("members")} className={linkClass}>
                            {c.members}
                          </Link>
                        ),
                    },
                    {
                      label: "Workers online",
                      value: c?.workersOnline ?? "—",
                    },
                    {
                      label: "Hostnames to fix",
                      value: c?.domainsToFix ?? "—",
                    },
                  ]}
                />
              </Panel>
            </section>
          )}

          <section aria-labelledby="recent" className="flex flex-col gap-2">
            <SectionLabel
              action={mayReadAudit === false ? undefined : <Go to={t("audit")}>Audit log</Go>}
            >
              <span id="recent">Recent changes</span>
            </SectionLabel>
            <Panel>
              {mayReadAudit === false ? (
                <div className="px-4 py-3">
                  <MayNotRead what="what changed last" permission="audit:read" />
                </div>
              ) : recent.error ? (
                <p className="m-0 px-4 py-3 text-ink-muted">
                  The audit log is not open to you here.
                </p>
              ) : !recent.data ? (
                <Loading />
              ) : !changes?.length ? (
                <p className="m-0 px-4 py-3 text-ink-muted">Nothing has changed yet.</p>
              ) : (
                <ol className="m-0 flex list-none flex-col p-0">
                  {changes.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex flex-col gap-0.5 border-line border-b px-4 py-2 last:border-b-0"
                    >
                      <span className="truncate font-medium" title={entry.action}>
                        {actionWords(entry.action)}
                      </span>
                      <span className="text-meta text-ink-muted">
                        {entry.actorLabel ?? entry.actorType}
                        {entry.viaLabel ? ` ${entry.viaLabel}` : ""} · {when(entry.occurredAt)}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </Panel>
          </section>
        </div>
      </div>

      {mayReadFigures ? <FiguresSection base={base} by="workspace" of="this tenant" /> : null}
    </div>
  );
}

/** One workspace: its kind, its release, what failed today and what is waiting in it. */
function WorkspaceLine({
  base,
  tenantId,
  workspace,
  target,
}: {
  base: string;
  tenantId: string;
  workspace: Workspace;
  target: Workspace | undefined;
}) {
  const summary = useLoad<WorkspaceCounts>(`${base}/workspaces/${workspace.id}/summary`);
  const s = summary.data;
  const failed = s?.failedRuns?.count ?? 0;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3">
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <Link
            to={`/t/${tenantId}/workspaces/${workspace.id}/overview`}
            className="font-medium text-action hover:underline"
          >
            {workspace.name}
          </Link>
          <EnvTag type={workspace.type} />
        </span>
        <span className="text-meta text-ink-muted">
          {s?.version ? `Running v${s.version}` : "Nothing deployed"}
          {target ? ` · promotes to ${target.name}` : ""}
          {workspace.pausedByInstance
            ? " · triggers paused by the instance"
            : workspace.triggersPaused
              ? " · triggers paused"
              : ""}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta">
        {s ? (
          <>
            {failed > 0 ? (
              <StatePill state="failed">{plural(failed, "failed run")} in 24 hours</StatePill>
            ) : (
              <StatePill state="ok">No failures in 24 hours</StatePill>
            )}
            {/* draft-allowed: a count of the tenant's drafts, not the mark of one thing. */}
            {s.drafts ? <StatePill state="draft">{plural(s.drafts, "draft")}</StatePill> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
