import { Button, Notice } from "@volvel/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, api, type Me, useLoad, useLoadOf } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { CollectionView } from "../kit/CollectionView.tsx";
import { count } from "../kit/format.ts";
import { ErrorState } from "../kit/LoadState.tsx";
import { useWide } from "../kit/layout.tsx";
import { LoadMore, usePagedList } from "../kit/paged.tsx";
import { StatePill } from "../kit/status.tsx";
import { Time } from "../kit/Time.tsx";
import { useUrlParam } from "../router.tsx";
import { type Framed, toolbarOf } from "./Members.tsx";

interface Change {
  change: string;
  kind: string;
  key: string;
  label: string;
}
interface AccessRelease {
  id: string;
  number: number;
  scope: string;
  status: string;
  origin: string;
  message: string | null;
  summary: {
    created: number;
    updated: number;
    deleted: number;
    changes: Change[];
    /** What the access change did not do, or does that its asker should have read before approving. */
    warnings?: string[];
  };
  createdBy: string | null;
  createdByType?: string;
  createdById?: string | null;
  createdAt: string;
  decidedBy: string | null;
  comment: string | null;
}

/** Each status as a state the console already has a mark for, with the words for it here. */
const STATUS: Record<string, [string, string]> = {
  applied: ["Applied", "succeeded"],
  awaiting_approval: ["Waits for approval", "waiting_approval"],
  declined: ["Declined", "declined"],
  withdrawn: ["Withdrawn", "canceled"],
  superseded: ["Superseded", "skipped"],
};
const ORIGIN: Record<string, string> = {
  cli: "From the repository",
  api: "Through the API",
  console: "In the console",
  rollback: "Going back",
};
const KIND: Record<string, string> = {
  group: "group",
  end_user_group: "group of end users",
  service_account: "service account",
  tenant_role: "role",
  tenant_binding: "access",
};
const VERB: Record<string, string> = { created: "Makes", updated: "Changes", deleted: "Removes" };

/** One change in words: "Makes the group Night shift", "Gives developer to group night-shift". */
function phrase(one: AccessRelease["summary"]["changes"][number]): string {
  if (one.kind === "tenant_binding") {
    const verb = { created: "Gives", updated: "Changes what is given:", deleted: "Takes away" }[
      one.change as "created" | "updated" | "deleted"
    ];
    return `${verb ?? one.change} ${one.label}`;
  }
  return `${VERB[one.change] ?? one.change} the ${KIND[one.kind] ?? one.kind} ${one.label}`;
}

/** What an access change did, or would do, in words: at most three, then how many more. */
function what(release: AccessRelease): string {
  const changes = release.summary.changes;
  if (changes.length === 0) return "Changed nothing";
  const said = changes.slice(0, 3).map(phrase);
  return `${said.join(". ")}${changes.length > 3 ? `, and ${changes.length - 3} more` : ""}.`;
}
/** Every change an access change made or would make, one to a line. */
function Changes({ release, intro }: { release: AccessRelease; intro: ReactNode }) {
  const changes = release.summary.changes;
  const warnings = release.summary.warnings ?? [];
  return (
    <span className="flex flex-col gap-2">
      <span>{intro}</span>
      {changes.length === 0 ? (
        <span>Nothing.</span>
      ) : (
        <ul className="m-0 max-h-64 overflow-auto pl-5 text-left">
          {changes.map((one) => (
            <li key={`${one.kind}/${one.key}/${one.change}`}>{phrase(one)}</li>
          ))}
        </ul>
      )}
      {warnings.length > 0 ? (
        <span className="flex flex-col gap-1">
          <span className="font-medium">
            {release.status === "awaiting_approval" ? "Read before you answer:" : "Warnings:"}
          </span>
          <ul className="m-0 max-h-40 overflow-auto pl-5 text-left">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </span>
      ) : null}
    </span>
  );
}
/** What the changes of an access change are, by how it ended: only one that is applied changed anything. */
const introOf = (status: string) =>
  status === "applied"
    ? "It changed:"
    : status === "awaiting_approval"
      ? "It would change:"
      : "Nothing of it was applied. What it asked for:";

/** The status of an access change, the same in its row and in its dialog. */
function Status({ status }: { status: string }) {
  const [label, state] = STATUS[status] ?? [status, "skipped"];
  return <StatePill state={state}>{label}</StatePill>;
}

// The cause is in the refusal's own fields, so it is worded as everywhere else in the console.
const failed = (error: unknown) => failureText(error);

/**
 * Every change to the tenant's access, as it was released: who asked, who
 * approved, and what it did. One that waits is answered here, and an earlier
 * one can be gone back to.
 */
export function AccessReleases({ base, framed }: { base: string; framed?: Framed }) {
  // Every one there is, a page at a time (#1045).
  const releases = usePagedList<AccessRelease>(`${base}/access/releases`);
  // Those that wait for an answer come first, however many newer ones there are.
  const waits = usePagedList<AccessRelease>(`${base}/access/releases?status=awaiting_approval`, {
    limit: 200,
  });
  const first = new Set((waits.items ?? []).map((one) => one.id));
  const rows =
    releases.items && (waits.items || waits.error)
      ? [...(waits.items ?? []), ...releases.items.filter((one) => !first.has(one.id))]
      : undefined;
  const reload = () => {
    releases.reload();
    waits.reload();
  };
  const access = useLoad<{ approval: boolean; mayChange?: boolean }>(`${base}/access`);
  const [problem, setProblem] = useState<string>();
  // One access change, with all its changes and what it warns of, has an address: `?release=<id>`.
  const [openId, setOpenId] = useUrlParam<string>("release", undefined, { push: true });
  const shown = useRef<string | undefined>(undefined);
  // A link to one past the pages loaded opens it all the same: it is read by itself.
  const listed = rows?.find((one) => one.id === openId);
  const alone = useLoadOf<AccessRelease>(
    openId && rows && !listed ? `${base}/access/releases/${openId}` : null,
  );
  const opened = listed ?? alone.data;
  const me = useLoad<Me>("/me");
  // From a tablet up the answers have a column of their own. On a phone they sit under the text,
  // where nothing is clipped, and the column is not drawn.
  const wide = useWide(640);
  const approval = access.data?.approval ?? false;
  // The button that was pressed leaves the list once it is answered: focus goes to what is left of
  // the list, not to the page body.
  const [refocus, setRefocus] = useState(false);
  const ready = rows !== undefined;
  useEffect(() => {
    if (!refocus || !ready) return;
    const table = document.querySelector<HTMLElement>("table");
    const target =
      table?.querySelector<HTMLElement>("tbody button, tbody a") ??
      document.querySelector<HTMLElement>("h1, h2");
    if (target) {
      if (!target.matches("button, a")) target.tabIndex = -1;
      target.focus();
    }
    setRefocus(false);
  }, [refocus, ready]);
  // An older server does not say, and then the server's own refusal answers.
  const mayChange = access.data?.mayChange ?? true;
  const askedByMe = (release: AccessRelease) =>
    me.data?.principal !== undefined &&
    release.createdByType === me.data.principal.type &&
    release.createdById === me.data.principal.id;

  const decide = async (release: AccessRelease, decision: "approve" | "decline" | "withdraw") => {
    setProblem(undefined);
    let comment: string | undefined;
    if (decision === "decline") {
      const why = await ask.prompt({
        title: `Decline access change ${release.number}?`,
        text: <Changes release={release} intro="Nothing of it is applied. What it asked for:" />,
        label: "Why (kept with the access change, shown to whoever asked)",
        action: "Decline",
        danger: true,
        required: false,
        multiline: true,
      });
      if (why === null) return;
      if (why) comment = why;
    } else {
      const sure = await ask.confirm({
        title:
          decision === "approve"
            ? `Approve access change ${release.number}?`
            : `Withdraw access change ${release.number}?`,
        text: (
          <Changes
            release={release}
            intro={
              decision === "approve"
                ? "It applies at once, and does all of this:"
                : "Nothing of it is applied. What it asked for:"
            }
          />
        ),
        action: decision === "approve" ? "Approve" : "Withdraw",
        danger: decision !== "approve",
      });
      if (!sure) return;
    }
    try {
      await api.post(`${base}/access/releases/${release.id}/decision`, {
        decision,
        ...(comment ? { comment } : {}),
      });
      notify.success(
        decision === "approve"
          ? `Access change ${release.number} is applied.`
          : `Access change ${release.number} is ${decision === "decline" ? "declined" : "withdrawn"}.`,
      );
      reload();
      setRefocus(true);
    } catch (error) {
      setProblem(failed(error));
    }
  };
  /** What can be done with an access change: answer it, withdraw it, or go back to it. */
  const actionsOf = (row: AccessRelease) => {
    if (row.status === "awaiting_approval") {
      if (!mayChange && !askedByMe(row))
        return <span className="text-meta text-ink-muted">You may read this, not answer it.</span>;
      if (askedByMe(row))
        return (
          <span className="inline-flex flex-col items-end gap-1">
            <span className="text-meta text-ink-muted">
              You asked for this. Someone else approves it.
            </span>
            <Button size="small" onClick={() => decide(row, "withdraw")}>
              Withdraw
            </Button>
          </span>
        );
      return (
        <span className="inline-flex flex-wrap justify-end gap-1">
          <Button size="small" variant="primary" onClick={() => decide(row, "approve")}>
            Approve
          </Button>
          <Button size="small" onClick={() => decide(row, "decline")}>
            Decline
          </Button>
        </span>
      );
    }
    return row.status === "applied" && mayChange ? (
      <Button size="small" onClick={() => back(row)}>
        Roll back to this
      </Button>
    ) : null;
  };
  useEffect(() => {
    if (!openId) {
      shown.current = undefined;
      return;
    }
    if (shown.current === openId) return;
    if (!opened) {
      if (!alone.error) return;
      shown.current = openId;
      setProblem(
        alone.error.status === 404
          ? "No access change you may read has that address."
          : failed(alone.error),
      );
      setOpenId(undefined);
      return;
    }
    shown.current = openId;
    void showAll(opened).then(() => setOpenId(undefined));
  });
  /** Every change of an access change, whatever its status: the list shows three. */
  const showAll = (release: AccessRelease) =>
    ask.confirm({
      title: `Access change ${release.number}`,
      text: (
        <Changes
          release={release}
          intro={
            // A link can open one with no row beside it: how it ended is said here too.
            <span className="flex flex-col items-start gap-2">
              <Status status={release.status} />
              {release.comment ? <span>“{release.comment}”</span> : null}
              <span>{introOf(release.status)}</span>
            </span>
          }
        />
      ),
      action: "Close",
      cancel: "Back",
    });
  const back = async (release: AccessRelease) => {
    setProblem(undefined);
    // What going back removes, asked of the server before anyone is asked to agree.
    let removes: { kind: string; key: string; label: string }[];
    let left: string[] = [];
    try {
      const looked = await api.get<{
        removes: { kind: string; key: string; label: string }[];
        warnings?: string[];
      }>(`${base}/access/releases/${release.id}/rollback`);
      removes = looked.removes;
      left = looked.warnings ?? [];
    } catch (error) {
      setProblem(failed(error));
      return;
    }
    const removing = removes.length > 0;
    const sure = await ask.confirm({
      title: `Roll back to access change ${release.number}?`,
      text: (
        <span className="flex flex-col gap-2">
          <Changes
            release={release}
            intro={`The tenant's groups, service accounts, roles and what they are given become what they were after access change ${release.number}. Who is in each group is not changed, and groups an identity provider made are left alone. A service account that is gone is made again with no API keys: keys belong to the account, not to an access change.${approval ? " It waits for a second person." : ""} Access change ${release.number} itself did:`}
          />
          {removing ? (
            <span>
              These are removed:
              <ul className="m-0 mt-1 max-h-48 overflow-auto pl-5 text-left">
                {removes.map((one) => (
                  <li key={`${one.kind}/${one.key}`}>
                    the {KIND[one.kind] ?? one.kind} {one.label}
                  </li>
                ))}
              </ul>
            </span>
          ) : (
            <span>Nothing is removed.</span>
          )}
          {left.length > 0 ? (
            <span>
              Left out, because it no longer exists:
              <ul className="m-0 mt-1 max-h-32 overflow-auto pl-5 text-left">
                {left.map((one) => (
                  <li key={one}>{one}</li>
                ))}
              </ul>
            </span>
          ) : null}
        </span>
      ),
      action: "Roll back to this",
      danger: removing,
    });
    if (!sure) return;
    try {
      const made = await api.post<{ number: number; status: string }>(
        `${base}/access/releases/${release.id}/rollback`,
        {},
      );
      // With a second person asked for, going back is an access change that waits: nothing has changed yet.
      notify.success(
        made.status === "awaiting_approval"
          ? `Going back to access change ${release.number} is access change ${made.number}, and waits for a second person. Nothing has changed yet.`
          : `The tenant's access is what access change ${release.number} left.`,
      );
      reload();
    } catch (error) {
      // A change that waits has not happened: it is said to wait, not to be done, and not as a failure.
      if (error instanceof ApiError && error.code === "awaiting_approval") {
        notify.info(error.message);
        reload();
        return;
      }
      setProblem(failed(error));
    }
  };

  return (
    <CollectionView<AccessRelease>
      title={framed?.title ?? "Access changes"}
      helpKey="access-changes"
      description="Every change to the tenant's groups, service accounts, roles and what they are given, from the console or from the repository, with who made it and who approved it."
      actions={
        <Button
          onClick={async () => {
            setProblem(undefined);
            if (approval) {
              // Asked of the server: one that waits can be on a page that is not loaded.
              const waiting = await api
                .get<{ items: unknown[] }>(`${base}/access/releases?status=awaiting_approval`)
                .then(
                  (found) => found.items.length,
                  () => undefined,
                );
              const sure = await ask.confirm({
                title: "Stop asking for a second person?",
                text: `From now on, a change to the tenant's groups, service accounts and roles, and to what they are given, applies as soon as it is made, with nobody else approving it. ${
                  waiting === undefined || waiting === 0
                    ? "Access changes that wait now stay waiting"
                    : waiting === 1
                      ? "The 1 access change that waits now stays waiting"
                      : `The ${count(waiting)} access changes that wait now stay waiting`
                } until someone answers them. Asking again needs two people who may approve access changes.`,
                action: "Stop asking",
                danger: true,
              });
              if (!sure) return;
            }
            try {
              await api.put(`${base}/access/approval`, { required: !approval });
              notify.success(
                approval
                  ? "Changes to access apply at once."
                  : "Changes to access now wait for a second person.",
              );
              access.reload();
            } catch (error) {
              setProblem(failed(error));
            }
          }}
        >
          {approval ? "Stop asking for a second person" : "Ask for a second person"}
        </Button>
      }
      toolbar={toolbarOf(
        framed,
        <>
          {approval ? (
            <Notice tone="attention" bare>
              A change to access waits until someone other than whoever made it approves it.
            </Notice>
          ) : null}
          {problem ? <Notice tone="danger">{problem}</Notice> : null}
          {waits.error && !releases.error ? (
            <ErrorState
              error={waits.error}
              what="the access changes that wait for approval"
              onRetry={waits.reload}
            />
          ) : null}
        </>,
      )}
      label="Access changes"
      rows={rows}
      error={releases.error}
      onRetry={reload}
      rowKey={(row) => row.id}
      table={{
        footer: (
          <LoadMore
            shown={rows?.length ?? 0}
            hasMore={releases.hasMore}
            loading={releases.loadingMore}
            error={releases.moreError}
            noun="access changes"
            onMore={releases.loadMore}
          />
        ),
      }}
      columns={[
        {
          header: "#",
          cell: (row) => (
            <Button
              size="small"
              variant="quiet"
              aria-label={`Open access change ${row.number}`}
              onClick={() => setOpenId(row.id)}
            >
              {row.number}
            </Button>
          ),
        },
        {
          header: "What",
          cell: (row) => (
            <span className="flex flex-col">
              <span className="font-medium">{row.message ?? what(row)}</span>
              {row.message ? <span className="text-meta text-ink-muted">{what(row)}</span> : null}
              {row.comment ? (
                <span className="text-meta text-ink-muted">“{row.comment}”</span>
              ) : null}
              {(row.summary.warnings ?? []).map((warning) => (
                <span key={warning} className="text-meta text-ink-muted">
                  {warning}
                </span>
              ))}
              {row.summary.changes.length > 3 ? (
                <span>
                  <Button size="small" onClick={() => setOpenId(row.id)}>
                    All {row.summary.changes.length} changes
                  </Button>
                </span>
              ) : null}
              {/* On a phone the columns beside this one are not shown: who, when, and what to do. */}
              {wide ? null : (
                <span className="mt-1 flex flex-col gap-1">
                  <span className="text-meta text-ink-muted">
                    {row.createdBy ?? ORIGIN[row.origin] ?? row.origin},{" "}
                    <Time value={row.createdAt} mode="ago" />
                  </span>
                  <span className="flex flex-wrap gap-1">{actionsOf(row)}</span>
                </span>
              )}
            </span>
          ),
        },
        {
          header: "Status",
          cell: (row) => <Status status={row.status} />,
        },
        {
          header: "By",
          priority: 2,
          cell: (row) => (
            <span className="flex flex-col">
              <span>{row.createdBy ?? ORIGIN[row.origin] ?? row.origin}</span>
              <span className="text-meta text-ink-muted">
                {ORIGIN[row.origin] ?? row.origin}
                {row.decidedBy ? `, answered by ${row.decidedBy}` : ""}
              </span>
            </span>
          ),
        },
        { header: "When", priority: 2, cell: (row) => <Time value={row.createdAt} mode="ago" /> },
        ...(wide
          ? [
              {
                header: "",
                align: "end" as const,
                // "Go back to this" and Approve beside Decline, whole at the width help leaves.
                width: "w-44",
                cell: (row: AccessRelease) => actionsOf(row),
              },
            ]
          : []),
      ]}
      empty={{
        title: "No access changes yet",
        text: "An access change is recorded when a group, a service account, a role or what one is given changes.",
      }}
    />
  );
}
