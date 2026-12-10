/**
 * The model editor's Run ▾ (#679, with #673's words): run the model, run what it reads then it, or
 * run it and what reads it. Each is checked first (`check: true`) and its plan shown, with what
 * each model's run would rewrite, before it starts (F13). Deploy draft deploys this model's
 * draft alone.
 */
import { Button, Dialog, Menu, Notice } from "@volvel/ui";
import { ChevronDown, Play } from "lucide-react";
import { useState } from "react";
import { api } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { counted } from "../kit/format.ts";
import { Code } from "../kit/status.tsx";
import { Link } from "../router.tsx";

/** What `POST …/models/run` with `check: true` says of each model of the run. */
interface PlanModel {
  path: string;
  paused: boolean;
  window: { by: string; from: string; to: string | null } | null;
  whole: boolean;
  running: { pipelineRunId: string; since: string } | null;
}

type RunWay = "alone" | "upstream" | "downstream";

const WAYS: { way: RunWay; label: string; title: string }[] = [
  { way: "alone", label: "Run it", title: "Run this model" },
  { way: "upstream", label: "Run what it reads, then it", title: "Run what it reads, then it" },
  { way: "downstream", label: "Run it and what reads it", title: "Run it and what reads it" },
];

/**
 * Run ▾. A run runs what is deployed: a model only a draft makes is not offered one, and a draft
 * over a deployed model is said in the plan.
 */
export function RunMenu({
  root,
  link,
  path,
  deployed,
  drafted,
  may,
}: {
  root: string;
  link: string;
  path: string;
  deployed: boolean;
  /** A draft changes it: the run runs what is deployed. */
  drafted: boolean;
  /** `model_run:write`. */
  may: boolean;
}) {
  const [asked, setAsked] = useState<(typeof WAYS)[number]>();
  const [plan, setPlan] = useState<PlanModel[]>();
  const [refused, setRefused] = useState<string>();
  const [starting, setStarting] = useState(false);
  const request = (way: RunWay) => ({
    model: path,
    ...(way === "upstream" ? { upstream: true } : {}),
    ...(way === "downstream" ? { downstream: true } : {}),
  });
  const open = async (choice: (typeof WAYS)[number]) => {
    setAsked(choice);
    setPlan(undefined);
    setRefused(undefined);
    try {
      const answer = await api.post<{ plan: { models: PlanModel[] } }>(`${root}/models/run`, {
        ...request(choice.way),
        check: true,
      });
      setPlan(answer.plan.models);
    } catch (error) {
      setRefused(failureText(error));
    }
  };
  const start = async () => {
    if (!asked) return;
    setStarting(true);
    try {
      const { pipelineRun } = await api.post<{ pipelineRun: { id: string } }>(
        `${root}/models/run`,
        request(asked.way),
      );
      setAsked(undefined);
      notify.success(
        `Started a run of ${plan && plan.length > 1 ? counted(plan.length, "model") : path}.`,
        { link: { label: "Open the run", href: `${link}/pipeline-runs/${pipelineRun.id}` } },
      );
    } catch (error) {
      setRefused(failureText(error));
    } finally {
      setStarting(false);
    }
  };
  return (
    <>
      {deployed && may ? (
        <Menu
          label={
            <>
              <Play aria-hidden="true" size={14} /> Run
              <ChevronDown aria-hidden="true" size={14} />
            </>
          }
          ariaLabel={`Run ${path}`}
          align="end"
          triggerClassName="inline-flex h-7 shrink-0 items-center gap-2 rounded-control border border-line bg-surface px-2 text-body-sm font-medium text-ink hover:bg-hover pointer-coarse:h-9"
          items={WAYS.map((choice) => ({
            label: choice.label,
            onSelect: () => void open(choice),
          }))}
        />
      ) : (
        <Button
          size="small"
          disabled
          tooltip={
            deployed
              ? "Starting a run takes model_run:write."
              : "A run runs what is deployed: deploy this model first."
          }
          aria-label={`Run ${path}`}
        >
          <Play aria-hidden="true" size={14} /> Run
        </Button>
      )}
      <Dialog
        open={asked !== undefined}
        onClose={() => setAsked(undefined)}
        title={asked?.title ?? "Run"}
        footer={
          <span className="flex flex-wrap justify-end gap-2">
            <Button onClick={() => setAsked(undefined)}>Cancel</Button>
            <Button
              variant="primary"
              loading={starting}
              disabled={!plan || plan.length === 0}
              onClick={() => void start()}
            >
              <Play aria-hidden="true" size={14} />{" "}
              {plan && plan.length > 1 ? `Run ${counted(plan.length, "model")}` : "Run"}
            </Button>
          </span>
        }
      >
        <div className="flex flex-col gap-3 text-body-sm">
          {drafted ? (
            <p className="m-0 text-ink-muted">
              A run runs what is deployed. Your draft runs once it is deployed.
            </p>
          ) : null}
          {refused ? <Notice tone="danger">{refused}</Notice> : null}
          {!plan && !refused ? <p className="m-0 text-ink-muted">Checking the run…</p> : null}
          {plan ? (
            <ol aria-label="What it runs, in order" className="m-0 flex flex-col gap-2 ps-5">
              {plan.map((one) => (
                <li key={one.path}>
                  <Code>{one.path}</Code>{" "}
                  <span className="text-ink-muted">
                    {one.paused
                      ? "is paused, so it is skipped."
                      : one.whole || !one.window
                        ? "reads every row and rewrites its table."
                        : `rewrites the rows whose ${one.window.by} is from ${one.window.from}${one.window.to ? ` to ${one.window.to}` : ""}.`}
                    {one.running ? (
                      <>
                        {" "}
                        It waits for{" "}
                        <Link to={`${link}/pipeline-runs/${one.running.pipelineRunId}`}>
                          the run going now
                        </Link>
                        .
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}

/**
 * Deploy draft: deploys this model's draft alone, after a question that says what it does. What
 * else is drafted stays a draft. Resolves to whether it was deployed.
 */
export async function deployDraft(root: string, path: string, changes: string): Promise<boolean> {
  const sure = await ask.confirm({
    title: `Deploy ${path}?`,
    text: `${changes} It becomes a version of this workspace, alone: your other drafts stay drafts. Its next run runs it.`,
    action: "Deploy",
  });
  if (!sure) return false;
  try {
    const result = await api.post<{ bundleVersion: number }>(`${root}/changes/deploy`, {
      paths: [path],
    });
    notify.success(`Deployed ${path} as version ${result.bundleVersion}.`);
    return true;
  } catch (error) {
    notify.error(error);
    return false;
  }
}
