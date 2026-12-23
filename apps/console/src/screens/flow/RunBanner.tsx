import { Button, IconButton, Notice } from "@volvel/ui";
import { Play, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../api.ts";
import { ask, failureText } from "../../ask.tsx";
import { StateAnnouncer } from "../../kit/Announce.tsx";
import { between, middle } from "../../kit/format.ts";
import { Reconnecting } from "../../kit/Reconnecting.tsx";
import { Time } from "../../kit/Time.tsx";
import { Link } from "../../router.tsx";
import type { FlowRunDetail } from "../Flows.tsx";
import { runOver, waitingApprovals } from "./runState.ts";

/** What a test run does and does not do: said before one is started, and in its banner. */
export const TEST_RUN_DOES =
  "A test runs the steps for real: they can change data and send messages. It does not deploy the flow.";

/** The words under the test run's name: what it is doing, in the reader's terms. */
export function bannerWords(
  run: FlowRunDetail,
  sample: string | undefined,
): { lead: string; node?: string; tail?: string } {
  const how = sample ? `with the sample “${sample}”` : "with the input it was given";
  const started = `started by ${run.triggerNode} ${how}`;
  const waiting = waitingApprovals(run);
  switch (run.state) {
    case "queued":
      return { lead: "The test run is queued", tail: started };
    case "waiting_approval":
      return waiting[0]
        ? { lead: "The test run is waiting at", node: waiting[0].node, tail: started }
        : { lead: "The test run is waiting for an approval", tail: started };
    case "waiting_time": {
      const held = run.steps.find((step) => step.item === "" && step.state === "waiting_time");
      return held
        ? { lead: "The test run is waiting for a time at", node: held.node, tail: started }
        : { lead: "The test run is waiting for a time", tail: started };
    }
    case "succeeded":
      return {
        lead: `The test run succeeded${run.finishedAt ? ` in ${between(run.createdAt, run.finishedAt)}` : ""}`,
        tail: started,
      };
    case "failed": {
      const failed = run.steps.find((step) => step.status === "failed" && !step.handled);
      return failed
        ? { lead: "The test run failed at", node: failed.node, tail: started }
        : { lead: "The test run failed", tail: started };
    }
    case "canceled":
      return { lead: "The test run was stopped", tail: started };
    default:
      return { lead: "The test run is running", tail: started };
  }
}

/**
 * The test run, over the canvas's top edge: what it is doing, with the ways to decide the
 * approval it waits at as its starter, and to stop it. It says nothing of its own that the server
 * did not say: the words come from the run's state.
 */
export function RunBanner({
  root,
  link,
  run,
  error,
  reconnecting = false,
  saving = false,
  reading = false,
  changed = false,
  sample,
  mayRun = true,
  onClose,
  onRunAgain,
  onChanged,
}: {
  root: string;
  link: string;
  run: FlowRunDetail | undefined;
  /** Why the run could not be read, while it has not been. */
  error?: string | undefined;
  reconnecting?: boolean;
  /** The draft is being saved before the test starts. */
  saving?: boolean;
  /** The run is known and its first read has not come back yet. */
  reading?: boolean;
  /** The graph was changed after this run started. */
  changed?: boolean;
  /** The name of the sample the run was started with, when it was one. */
  sample?: string | undefined;
  /** Whether this person may decide and stop test runs. */
  mayRun?: boolean;
  onClose: () => void;
  onRunAgain?: (() => void) | undefined;
  /** Asks for the run again, after something was done to it. */
  onChanged?: (() => void) | undefined;
}) {
  const [notice, setNotice] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const over = run ? runOver(run) : false;
  // "Stopping…" lasts until the server says the run is over.
  useEffect(() => {
    if (over) setStopping(false);
  }, [over]);

  if (!run) {
    if (!saving && !reading && !error) return null;
    return (
      <Banner label="Test run status" onClose={onClose} closeLabel="Close the test run">
        <p className="m-0 min-w-0 flex-1 text-body-sm" role="status">
          {saving ? "Saving the draft, then starting the test…" : null}
          {!saving && error ? `The test run could not be read. ${error}` : null}
          {!saving && !error && reading ? "Reading the test run…" : null}
        </p>
      </Banner>
    );
  }
  const words = bannerWords(run, sample);
  const waiting = waitingApprovals(run);
  const decide = async (node: string, title: string, decision: "approve" | "reject") => {
    const comment = await ask.prompt({
      title:
        decision === "approve"
          ? `Approve “${title}” as yourself?`
          : `Refuse “${title}” as yourself?`,
      text: "This is a test run of your draft. The run records that you decided it, from a test.",
      label: decision === "approve" ? "Note (optional)" : "Why is it refused?",
      required: decision === "reject",
      multiline: true,
      action: decision === "approve" ? "Approve as me" : "Refuse as me",
      danger: decision === "reject",
    });
    if (comment === null) return;
    setDeciding(true);
    setNotice(undefined);
    try {
      await api.post(
        `${root}/flow-runs/${run.id}/approvals/${encodeURIComponent(node)}/test-decision`,
        {
          decision,
          ...(comment ? { comment } : {}),
        },
      );
      onChanged?.();
    } catch (caught) {
      setNotice(failureText(caught));
    } finally {
      setDeciding(false);
    }
  };
  const stop = async () => {
    setStopping(true);
    setNotice(undefined);
    try {
      await api.post(`${root}/flow-runs/${run.id}/cancel`, {});
      onChanged?.();
    } catch (caught) {
      setStopping(false);
      setNotice(failureText(caught));
    }
  };
  const several = waiting.length > 1;
  return (
    <Banner label="Test run status" onClose={onClose} closeLabel="Close the test run">
      <StateAnnouncer state={run.state} label="Test run" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="m-0 min-w-0 break-words text-body-sm">
          {words.lead}
          {words.node ? (
            <>
              {" "}
              <code className="font-mono text-code">{words.node}</code>
            </>
          ) : null}
          {words.tail ? <span className="text-ink-muted">, {words.tail}</span> : null}
          {run.state === "failed" && run.error ? (
            <span className="text-danger">. {run.error.message}</span>
          ) : null}
        </p>
        <p className="m-0 text-meta text-ink-muted">{TEST_RUN_DOES}</p>
        <p className="m-0 flex flex-wrap items-center gap-x-3 text-meta text-ink-muted">
          <span>
            Started <Time value={run.createdAt} />
          </span>
          <span title={`The run ${middle(run.id, 9)}`}>
            <Link to={`${link}/runs/${run.id}`} className="text-action">
              Open the run
            </Link>
          </span>
          {changed ? (
            <span className="text-attention">The flow changed since this test.</span>
          ) : null}
          <Reconnecting show={reconnecting} />
        </p>
        {notice ? <Notice tone="danger">{notice}</Notice> : null}
      </div>
      {mayRun ? (
        <div className="flex flex-wrap items-center gap-2">
          {waiting.map((step) => (
            <span key={step.node} className="flex flex-wrap items-center gap-2">
              <Button
                variant="promote"
                className="max-sm:h-11"
                disabled={deciding || stopping}
                onClick={() => void decide(step.node, String(step.detail.title), "approve")}
              >
                {several ? `Approve ${step.node} as me` : "Approve as me"}
              </Button>
              <Button
                className="max-sm:h-11"
                disabled={deciding || stopping}
                onClick={() => void decide(step.node, String(step.detail.title), "reject")}
              >
                {several ? `Refuse ${step.node} as me` : "Refuse as me"}
              </Button>
            </span>
          ))}
          {!over ? (
            <Button className="max-sm:h-11" disabled={stopping} onClick={() => void stop()}>
              {stopping ? "Stopping…" : "Stop"}
            </Button>
          ) : null}
          {over && onRunAgain ? (
            <Button className="max-sm:h-11" onClick={onRunAgain}>
              <Play aria-hidden="true" size={14} /> Run again
            </Button>
          ) : null}
        </div>
      ) : null}
    </Banner>
  );
}

function Banner({
  label,
  closeLabel,
  onClose,
  children,
}: {
  label: string;
  closeLabel: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  // The close button sits in the corner, over the room the text leaves for it, so on a phone it
  // never takes a row of its own from the graph below.
  return (
    <section
      aria-label={label}
      className="pointer-events-auto relative flex w-full max-w-3xl flex-wrap items-center gap-x-4 gap-y-2 rounded-panel border border-line bg-raised py-2 pr-12 pl-3 shadow-modal"
    >
      {children}
      <IconButton
        size="small"
        className="absolute top-1 right-1 max-sm:size-11"
        label={closeLabel}
        onClick={onClose}
      >
        <X aria-hidden="true" size={14} />
      </IconButton>
    </section>
  );
}
