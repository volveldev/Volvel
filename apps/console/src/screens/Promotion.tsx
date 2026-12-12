import { Button, Closing, Notice, SideSheet, TextAreaField } from "@volvel/ui";
import { GitPullRequestArrow } from "lucide-react";
import { useState } from "react";
import { api, useLoad } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { CheckResult, useCheck } from "../kit/Check.tsx";
import { ago } from "../kit/format.ts";
import { ErrorState } from "../kit/LoadState.tsx";
import { Panel, SectionLabel } from "../kit/layout.tsx";
import { RefusalList } from "../kit/RefusalList.tsx";
import { Mono, StatePill } from "../kit/status.tsx";
import { breakingOf, breakingText, PromotionConfirm } from "./PromotionConfirm.tsx";
import { PreviewPanels, type PromotionPreview } from "./Release.tsx";

/** A request for a promotion, as the API shows it. */
export interface PromotionRequest {
  id: string;
  source: { id: string; slug: string; name: string };
  target: { id: string; slug: string; name: string };
  version: number;
  digest: string;
  note: string | null;
  status: "pending" | "promoted" | "declined" | "withdrawn" | "superseded";
  requestedBy: { type: string; id: string | null; name: string };
  createdAt: string;
  /** `text` is who decided, in the words every decision is shown with: "Jane decided". */
  decidedBy: { type: string; id: string | null; name: string; text: string } | null;
  decidedAt: string | null;
  comment: string | null;
  sourceVersionNow: number | null;
  mayDecide: boolean;
  mine: boolean;
}

/**
 * For one who may not promote: ask those who may, with a note, and see what
 * became of the last request.
 */
export function RequestPromotion({
  root,
  tenantId,
  version,
  targetName,
  request,
  onChanged,
}: {
  root: string;
  tenantId: string;
  version: number | undefined;
  targetName: string;
  request: PromotionRequest | null;
  onChanged: () => void;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
      onChanged();
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  };
  // Only the one who asked may withdraw it. Anyone else sees who did, and may ask again,
  // which replaces it.
  const waiting = request?.status === "pending" && request.mine;
  return (
    <section className="flex flex-col gap-2" aria-label="Request promotion">
      <SectionLabel>Promoting to {targetName}</SectionLabel>
      <Panel className="flex flex-col gap-3 p-4">
        <p className="m-0 text-ink-muted">
          You may not promote to {targetName} yourself. Ask, and those who may are shown your
          request on the tenant's overview, with what it would change.
        </p>
        {request ? <RequestState request={request} /> : null}
        {problem ? <Notice tone="danger">{problem}</Notice> : null}
        {waiting ? (
          <div>
            <Button
              size="small"
              disabled={busy}
              onClick={() =>
                run(() => api.delete(`/tenants/${tenantId}/promotion-requests/${request.id}`))
              }
            >
              Withdraw the request
            </Button>
          </div>
        ) : (
          <>
            <TextAreaField
              name="note"
              label="A note for whoever decides (optional)"
              rows={2}
              value={note}
              onChange={setNote}
            />
            <div>
              <Button
                variant="primary"
                loading={busy}
                disabled={version === undefined}
                onClick={() =>
                  run(async () => {
                    await api.post(`${root}/promotion-requests`, note.trim() ? { note } : {});
                    setNote("");
                    notify.success(`Asked for version ${version} to be promoted.`);
                  })
                }
              >
                <GitPullRequestArrow aria-hidden="true" size={16} /> Request promotion of v
                {version ?? "…"}
              </Button>
            </div>
          </>
        )}
      </Panel>
    </section>
  );
}

/** Where a request stands, said in a line or two. */
export function RequestState({ request }: { request: PromotionRequest }) {
  const moved =
    request.sourceVersionNow !== null && request.sourceVersionNow > request.version
      ? ` ${request.source.name} has moved on to v${request.sourceVersionNow} since.`
      : "";
  if (request.status === "pending") {
    return (
      <p className="m-0 flex flex-wrap items-center gap-2">
        <StatePill state="waiting" />
        <span className="text-meta text-ink-muted">
          Asked {ago(request.createdAt)} by {request.requestedBy.name} for v{request.version}.
          {moved}
        </span>
      </p>
    );
  }
  if (request.status === "promoted") {
    return (
      <p className="m-0 flex flex-wrap items-center gap-2">
        <StatePill state="succeeded">Promoted</StatePill>
        <span className="text-meta text-ink-muted">
          v{request.version}. {request.decidedBy?.text}{" "}
          {request.decidedAt ? ago(request.decidedAt) : ""}.
        </span>
      </p>
    );
  }
  if (request.status === "declined") {
    return (
      <div className="flex flex-col gap-1">
        <p className="m-0 flex flex-wrap items-center gap-2">
          <StatePill state="declined" />
          <span className="text-meta text-ink-muted">
            v{request.version}. {request.decidedBy?.text}{" "}
            {request.decidedAt ? ago(request.decidedAt) : ""}.
          </span>
        </p>
        {request.comment ? (
          <blockquote className="m-0 border-line border-l-2 pl-3 text-ink">
            {request.comment}
          </blockquote>
        ) : null}
      </div>
    );
  }
  return null;
}

/**
 * Promotion requests waiting on the one looking, on the tenant's overview:
 * each reviewed and decided in place.
 */
export function PromotionRequests({
  tenantId,
  onDecided,
}: {
  tenantId: string;
  onDecided?: () => void;
}) {
  const list = useLoad<{ items: PromotionRequest[] }>(
    `/tenants/${tenantId}/promotion-requests?status=pending`,
  );
  const [open, setOpen] = useState<PromotionRequest>();
  const waiting = (list.data?.items ?? []).filter((one) => one.mayDecide);
  if (waiting.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="Promotion requests">
      <SectionLabel>Promotion requests</SectionLabel>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {waiting.map((request) => (
          <li key={request.id}>
            <Panel className="flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">
                  {request.requestedBy.name} asks to promote <Mono>v{request.version}</Mono> from{" "}
                  {request.source.name} to {request.target.name}
                </span>
                <span className="text-meta text-ink-muted">
                  {ago(request.createdAt)}
                  {request.note ? ` · “${request.note}”` : ""}
                  {request.sourceVersionNow !== null && request.sourceVersionNow > request.version
                    ? ` · ${request.source.name} is now at v${request.sourceVersionNow}`
                    : ""}
                </span>
              </div>
              <Button size="small" variant="primary" onClick={() => setOpen(request)}>
                Review
              </Button>
            </Panel>
          </li>
        ))}
      </ul>
      <Closing subject={open}>
        {(open, shown) => (
          <ReviewRequest
            open={shown}
            tenantId={tenantId}
            request={open}
            onClose={() => setOpen(undefined)}
            onDecided={() => {
              setOpen(undefined);
              list.reload();
              onDecided?.();
            }}
          />
        )}
      </Closing>
    </section>
  );
}

/** A request's promotion preview, with Promote and Decline. */
function ReviewRequest({
  tenantId,
  request,
  open,
  onClose,
  onDecided,
}: {
  tenantId: string;
  request: PromotionRequest;
  open: boolean;
  onClose: () => void;
  onDecided: () => void;
}) {
  const at = `/tenants/${tenantId}/promotion-requests/${request.id}`;
  /** Paths whoever decides said may be deleted, after the preview refused to delete them. */
  const [allowed, setAllowed] = useState<string[]>([]);
  // Asked again when "allow delete" changes: the answer for the paths allowed before is not this one's (#726).
  const preview = useCheck<PromotionPreview & { tried?: PromotionPreview["tried"] }>(
    `${at}/preview${allowed.length > 0 ? `?allowDelete=${encodeURIComponent(allowed.join(","))}` : ""}`,
  );
  // What is drawn: the answer, or while it is asked again, the last one, dimmed as that.
  const shown = preview.answer ?? preview.last;
  const breaking = breakingOf(shown);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const link = `/t/${tenantId}/workspaces/${request.source.id}`;
  const decide = async (decision: "promote" | "decline") => {
    let comment: string | null = null;
    if (decision === "decline") {
      comment = await ask.prompt({
        title: "Decline the request?",
        label: "Why? The one who asked reads it.",
        required: true,
        multiline: true,
        action: "Decline",
        danger: true,
      });
      if (comment === null) return;
    } else {
      const sure = await ask.confirm({
        title: `Promote v${request.version} to ${request.target.name}?`,
        text: `${request.target.name} starts running it at once. Runs in progress there finish on the version they started with.${breakingText(shown)}`,
        action: "Promote",
        danger: true,
      });
      if (!sure) return;
    }
    setBusy(true);
    setProblem(undefined);
    try {
      await api.post(`${at}/decision`, {
        decision,
        ...(comment ? { comment } : {}),
        // Each was shown in the review and in the question just answered.
        ...(decision === "promote" && breaking.length > 0 ? { confirmBreaking: true } : {}),
        ...(decision === "promote" && allowed.length > 0 ? { allowDelete: allowed } : {}),
      });
      notify.success(
        decision === "promote"
          ? `${request.target.name} now runs v${request.version}.`
          : "Declined. The one who asked is shown why.",
      );
      onDecided();
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SideSheet
      open={open}
      size="wide"
      onClose={onClose}
      title={`Promote v${request.version} to ${request.target.name}?`}
      description={`Asked by ${request.requestedBy.name} ${ago(request.createdAt)}, from ${request.source.name}.`}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button disabled={busy} onClick={() => decide("decline")}>
            Decline…
          </Button>
          <Button
            variant="promote"
            loading={busy || preview.checking}
            // While a check runs it waits, and says so after a moment; a press acts on the new answer alone.
            disabled={!preview.checking && !(preview.answer ?? preview.last)?.possible}
            onClick={() => (preview.answer?.possible ? decide("promote") : undefined)}
          >
            {preview.checking ? "Checking…" : "Promote"}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {request.note ? (
          <blockquote className="m-0 border-line border-l-2 pl-3">{request.note}</blockquote>
        ) : null}
        {request.sourceVersionNow !== null && request.sourceVersionNow > request.version ? (
          <Notice tone="attention">
            {request.source.name} has deployed v{request.sourceVersionNow} since. This promotes v
            {request.version}, what was asked for.
          </Notice>
        ) : null}
        {problem ? <Notice tone="danger">{problem}</Notice> : null}
        {preview.error ? (
          <ErrorState
            error={preview.error}
            what="the promotion check"
            onRetry={() => void preview.retry()}
          />
        ) : null}
        {shown ? (
          <PromotionConfirm
            data={shown}
            targetName={request.target.name}
            allowed={allowed}
            onAllow={setAllowed}
          />
        ) : null}
        {preview.error ? null : (
          <CheckResult checking={preview.checking} words="Working out what it would change…">
            {shown ? (
              shown.tried ? (
                <PreviewPanels data={shown} targetName={request.target.name} link={link} />
              ) : (
                <ChangesOnly data={shown} link={link} />
              )
            ) : null}
          </CheckResult>
        )}
      </div>
    </SideSheet>
  );
}

/** The changes alone, for a preview that says nothing of runs. */
function ChangesOnly({ data, link }: { data: PromotionPreview; link: string }) {
  if (data.refusal) {
    return (
      <Notice tone="danger">
        <strong>It cannot be promoted.</strong> {data.refusal.detail}
        <RefusalList
          errors={data.refusal.errors}
          link={link.replace(/\/workspaces\/[^/]+$/, `/workspaces/${data.target.id}`)}
        />
      </Notice>
    );
  }
  const summary = data.summary;
  if (!summary) return null;
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-ink-muted">
        Creates {summary.created}, changes {summary.updated}
        {summary.renamed ? `, renames ${summary.renamed}` : ""} and removes {summary.deleted}.
      </p>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {summary.changes.map((one) => (
          <li
            key={`${one.kind}-${one.path}`}
            className="flex flex-wrap items-center gap-2 text-meta"
          >
            <span className="text-ink-subtle">{one.change}</span>
            {one.from ? (
              <>
                <Mono>{one.from}</Mono>
                <span className="text-ink-subtle">to</span>
              </>
            ) : null}
            <Mono>{one.path}</Mono>
            <span className="text-ink-subtle">{one.kind}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
