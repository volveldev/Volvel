/**
 * Run ▾ (#679, #676, with #673's words): one menu for a model (the model editor, a pipeline page's
 * model panel) and for a whole pipeline (its page's header). When it opens, each choice is
 * checked (`check: true`, nothing started) and says under its name what it will do: "Rewrites
 * Dec 6 to now, about 40 rows", "vetbase/visits first, then this one", "2 models, vetbase/visits
 * first" (F13). A run going now is said instead, and the choice opens it (#687 decision 9).
 * Choosing one shows the plan, each model with what its run rewrites, before it starts.
 */
import { Button, Dialog, Menu, type MenuItem, Notice } from "@volvel/ui";
import { ChevronDown, Play } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { api } from "../api.ts";
import { ask, failureText, notify } from "../ask.tsx";
import { sayDeployFailed, sayNotDeployed } from "../kit/DeployMenu.tsx";
import { readDraft } from "../kit/draftApi.ts";
import type { DeploysDraft } from "../kit/draftSave.ts";
import { counted } from "../kit/format.ts";
import { Code } from "../kit/status.tsx";
import { Link, navigate } from "../router.tsx";
import {
  downstreamWords,
  type PlanModel,
  pipelineRunWords,
  type RunPlan,
  rewritesWords,
  runningRunOf,
  runningWords,
  upstreamWords,
} from "./runWords.ts";
import { type RunGroup, runGroups, runGroupWords } from "./subPipelines.ts";

type RunWay = "alone" | "upstream" | "downstream" | "full" | "pipeline";

const WAYS: Record<RunWay, { label: string; title: string }> = {
  alone: { label: "Run this model", title: "Run this model" },
  upstream: { label: "Run what it reads, then it", title: "Run what it reads, then it" },
  downstream: { label: "Run it and what reads it", title: "Run it and what reads it" },
  full: { label: "Run a full refresh…", title: "Run a full refresh" },
  pipeline: { label: "Run the pipeline", title: "Run the pipeline" },
};

/** What a way's check said: its plan, or why it would be refused. */
type Checked = { plan: RunPlan } | { refused: string };

/** What a choice will do, in the menu, from its check. */
function wayWords(way: RunWay, plan: RunPlan, path: string): string {
  const self = plan.models.find((one) => one.path === path);
  switch (way) {
    case "pipeline":
      return pipelineRunWords(plan, path);
    case "upstream":
      return upstreamWords(plan, path);
    case "downstream":
      return downstreamWords(plan, path);
    case "full":
      return "Reads every row and replaces its table whole";
    default:
      return self ? rewritesWords(self) : "Runs this model";
  }
}

/** What a full refresh of a model that adds rows deletes: its table can hold what its inputs no longer do. */
function RefreshDeletes({ model }: { model: PlanModel | undefined }) {
  const rows = model?.rowsReplaced;
  return (
    <Notice tone="danger">
      {rows == null ? null : (
        <>
          The table of {model?.path} has {rows >= 10_000 ? "about " : ""}
          {counted(rows, "row")} now.{" "}
        </>
      )}
      This run replaces all its rows with the rows that the SELECT gives now. Rows that the SELECT
      no longer gives are deleted, and you cannot get them back. Use it when rows are missing or are
      there twice, for example in a copy of a workspace.
    </Notice>
  );
}

/**
 * Run ▾. A run runs what is deployed: a model only a draft makes is not offered one, and a draft
 * over a deployed model is said in the plan. `pipeline` makes it the pipeline's, with `path` its
 * folder; `extra` adds choices that open elsewhere (Backfill…).
 */
export function RunMenu({
  root,
  link,
  path,
  pipeline = false,
  deployed,
  drafted,
  may,
  extra = [],
  full = false,
  size = "small",
}: {
  root: string;
  link: string;
  /** The model, or with `pipeline` the pipeline's folder. */
  path: string;
  pipeline?: boolean;
  deployed: boolean;
  /** A draft changes it: the run runs what is deployed. */
  drafted: boolean;
  /** `model_run:write`. */
  may: boolean;
  extra?: MenuItem[];
  /**
   * Offer a full refresh: for a model that reads only new rows (decision 0019 §5), and for one that
   * adds rows on each run (`adds`), where only this takes out rows that are there twice (#1182).
   */
  full?: boolean | "adds";
  /** `regular` in a page's heading, `small` in an editor's bar or a panel's foot. */
  size?: "small" | "regular";
}) {
  const ways: RunWay[] = pipeline
    ? ["pipeline"]
    : ["alone", "upstream", "downstream", ...(full ? (["full"] as const) : [])];
  const [asked, setAsked] = useState<RunWay>();
  const [checks, setChecks] = useState<Partial<Record<RunWay, Checked>>>({});
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string>();
  // Each opening asks again: what a run rewrites moves on as rows arrive.
  const asking = useRef(0);
  const request = (way: RunWay) =>
    way === "pipeline"
      ? { pipeline: path }
      : {
          model: path,
          ...(way === "upstream" ? { upstream: true } : {}),
          ...(way === "downstream" ? { downstream: true } : {}),
          ...(way === "full" ? { full: true } : {}),
        };
  const check = async () => {
    asking.current += 1;
    const turn = asking.current;
    setChecks({});
    const answers = await Promise.all(
      ways.map(async (way): Promise<[RunWay, Checked]> => {
        try {
          const answer = await api.post<{ plan: RunPlan }>(`${root}/models/run`, {
            ...request(way),
            check: true,
          });
          return [way, { plan: answer.plan }];
        } catch (error) {
          return [way, { refused: failureText(error) }];
        }
      }),
    );
    if (turn === asking.current) setChecks(Object.fromEntries(answers));
  };
  const open = (way: RunWay) => {
    setAsked(way);
    setRefused(undefined);
    // Checked again when chosen: the dialog's plan is the one that starts.
    void (async () => {
      try {
        const answer = await api.post<{ plan: RunPlan }>(`${root}/models/run`, {
          ...request(way),
          check: true,
        });
        setChecks((was) => ({ ...was, [way]: { plan: answer.plan } }));
      } catch (error) {
        setRefused(failureText(error));
      }
    })();
  };
  const start = async () => {
    if (!asked) return;
    setStarting(true);
    try {
      const { pipelineRun } = await api.post<{ pipelineRun: { id: string } }>(
        `${root}/models/run`,
        request(asked),
      );
      const plan = planOf(checks[asked]);
      const runs = plan ? plan.models.filter((one) => !one.paused && !one.skips).length : 0;
      setAsked(undefined);
      notify.success(
        `Started a run of ${plan && (runs > 1 || asked === "pipeline") ? counted(runs, "model") : path}.`,
        { link: { label: "Open the run", href: `${link}/pipeline-runs/${pipelineRun.id}` } },
      );
    } catch (error) {
      setRefused(failureText(error));
    } finally {
      setStarting(false);
    }
  };
  const items: MenuItem[] = [
    ...ways.map((way): MenuItem => {
      const checked = checks[way];
      const plan = planOf(checked);
      const self = pipeline ? undefined : path;
      const going = plan ? runningWords(plan, self) : undefined;
      const runId = plan ? runningRunOf(plan, self) : undefined;
      if (going && runId)
        return {
          label: WAYS[way].label,
          description: `${going} · Open the run`,
          onSelect: () => navigate(`${link}/pipeline-runs/${runId}`),
          separated: way === "full",
        };
      return {
        label: WAYS[way].label,
        description: !checked
          ? "Working out what it rewrites…"
          : "refused" in checked
            ? checked.refused
            : wayWords(way, checked.plan, path),
        disabled: checked !== undefined && "refused" in checked,
        onSelect: () => open(way),
        separated: way === "full",
      };
    }),
    ...extra,
  ];
  const plan = planOf(asked ? checks[asked] : undefined);
  const deletes = asked === "full" && full === "adds";
  // What runs: a model a pause holds is skipped, so the button counts the rest.
  const runs = plan ? plan.models.filter((one) => !one.paused && !one.skips).length : 0;
  const grouped =
    plan && asked === "pipeline"
      ? runGroups(plan.models, (one) => one.pipeline ?? "", plan.pipelines ?? [], path)
      : undefined;
  const line = (one: PlanModel) => (
    <li key={one.path}>
      <Code>{one.path}</Code>{" "}
      <span className="text-ink-muted">
        {asked === "full" ? "Reads every row and replaces its table" : rewritesWords(one)}.
        {one.running && !one.skips ? (
          <>
            {" "}
            It waits for{" "}
            <Link to={`${link}/pipeline-runs/${one.running.pipelineRunId}`}>the run going now</Link>
            .
          </>
        ) : null}
      </span>
    </li>
  );
  const trigger =
    size === "regular"
      ? "inline-flex h-8 shrink-0 items-center gap-2 rounded-control border border-line-control bg-surface px-3 text-body-sm font-medium text-ink hover:bg-hover pointer-coarse:h-10"
      : "inline-flex h-7 shrink-0 items-center gap-2 rounded-control border border-line-control bg-surface px-2 text-body-sm font-medium text-ink hover:bg-hover pointer-coarse:h-9";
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
          ariaLabel={pipeline ? `Run the pipeline ${path}` : `Run ${path}`}
          align="end"
          wide
          onOpenChange={(opened) => {
            if (opened) void check();
          }}
          triggerClassName={trigger}
          items={items}
        />
      ) : (
        <Button
          size={size === "regular" ? "regular" : "small"}
          disabled
          tooltip={
            deployed
              ? "Starting a run takes model_run:write."
              : pipeline
                ? "A run runs what is deployed: deploy a model of this pipeline first."
                : "A run runs what is deployed: deploy this model first."
          }
          aria-label={pipeline ? `Run the pipeline ${path}` : `Run ${path}`}
        >
          <Play aria-hidden="true" size={14} /> Run
        </Button>
      )}
      <Dialog
        open={asked !== undefined}
        onClose={() => setAsked(undefined)}
        title={asked ? WAYS[asked].title : "Run"}
        footer={
          <span className="flex flex-wrap justify-end gap-2">
            <Button
              onClick={() => setAsked(undefined)}
              // It opens on the safe answer, as each question about what cannot be undone does.
              {...(deletes ? { "data-autofocus": "" } : {})}
            >
              Cancel
            </Button>
            <Button
              variant={deletes ? "danger-solid" : "primary"}
              loading={starting}
              disabled={!plan || plan.models.length === 0 || (asked === "pipeline" && runs === 0)}
              onClick={() => void start()}
            >
              <Play aria-hidden="true" size={14} />{" "}
              {asked === "full"
                ? "Run a full refresh"
                : plan && (runs > 1 || asked === "pipeline")
                  ? `Run ${counted(runs, "model")}`
                  : "Run"}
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
          {asked === "full" && plan && !deletes ? (
            <p className="m-0 text-ink-muted">
              A full refresh reads every row and replaces the table whole, whatever its write mode.
            </p>
          ) : null}
          {deletes && plan ? <RefreshDeletes model={plan.models[0]} /> : null}
          {grouped ? (
            <PlanGroups
              groups={grouped}
              line={line}
              summary={runSummary(plan?.models.length ?? 0, runs)}
            />
          ) : plan ? (
            <ol aria-label="What it runs, in order" className="m-0 flex flex-col gap-2 ps-5">
              {plan.models.map(line)}
            </ol>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}

/** A model as a plan's groups list it: what a pause skips is counted on its group. */
type GroupedModel = { path: string; paused: boolean };

/**
 * A run of a pipeline in its confirmation (#763), and a backfill of one in its sheet (#797): its
 * models grouped by pipeline and sub-pipeline, each group with its count, and what a pause skips
 * said on each model it holds. `summary` says what it runs, above the groups.
 */
export function PlanGroups<T extends GroupedModel>({
  groups,
  line,
  summary,
}: {
  groups: RunGroup<T>[];
  line: (one: T) => ReactNode;
  summary: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-ink-muted">{summary}</p>
      {groups.map((group) => (
        <PlanGroup key={group.path || "~"} group={group} line={line} />
      ))}
    </div>
  );
}

/** What a run of a pipeline runs, above its groups: the models, and what a pause skips. */
const runSummary = (total: number, runs: number) => {
  const skipped = total - runs;
  return runs === 0
    ? `Nothing runs: a pause holds all ${counted(total, "model")}. Resume the pipeline, or the models, to run ${total === 1 ? "it" : "them"}.`
    : total === runs
      ? `It runs ${counted(runs, "model")}, each after the models it reads.`
      : `It runs ${counted(runs, "model")}, each after the models it reads. A pause holds ${counted(skipped, "other model")}, so the run skips ${skipped === 1 ? "it" : "them"}.`;
};

function PlanGroup<T extends GroupedModel>({
  group,
  line,
}: {
  group: RunGroup<T>;
  line: (one: T) => ReactNode;
}) {
  // Its own models only: a sub-pipeline's are said on its own group (#817).
  const skipped = group.items.filter((one) => one.paused).length;
  const titled = group.path !== "" && group.name !== group.path;
  return (
    <section
      aria-label={`${group.depth > 0 ? "Sub-pipeline" : "Pipeline"} ${group.name}`}
      data-plan-group={group.path}
      className={`flex min-w-0 flex-col gap-2 ${group.depth > 0 ? "border-line border-l-2 ps-3" : ""}`}
    >
      <h3 className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 text-body-sm font-semibold text-ink">
        <span className={titled ? "[overflow-wrap:anywhere]" : "break-all font-mono"}>
          {group.name}
        </span>
        {titled ? (
          <span className="break-all font-mono text-code-sm font-normal text-ink-subtle">
            {group.path}
          </span>
        ) : null}
        <span className="text-meta font-normal text-ink-muted">
          {runGroupWords(group)}
          {skipped > 0 ? ` · ${skipped} skipped` : ""}
        </span>
      </h3>
      {group.items.length > 0 ? (
        <ol aria-label={`${group.name}, in run order`} className="m-0 flex flex-col gap-2 ps-5">
          {group.items.map(line)}
        </ol>
      ) : null}
      {group.groups.map((one) => (
        <PlanGroup key={one.path} group={one} line={line} />
      ))}
    </section>
  );
}

const planOf = (checked: Checked | undefined): RunPlan | undefined =>
  checked && "plan" in checked ? checked.plan : undefined;

/**
 * Deploy draft: deploys this model's draft alone, after a question that says what it does. What
 * else is drafted stays a draft. `draft` is the editor's save, and `onDeployed` is called once it is
 * known to be deployed, which can be later when the answer was lost.
 */
export async function deployDraft(
  root: string,
  path: string,
  changes: string,
  draft: DeploysDraft,
  onDeployed: () => void,
): Promise<void> {
  const sure = await ask.confirm({
    title: `Deploy ${path}?`,
    text: `${changes} It becomes a version of this workspace, alone: your other drafts stay drafts. Its next run runs it.`,
    action: "Deploy",
  });
  if (!sure) return;
  /** `version` is not known when the answer of the deploy was lost. */
  const afterDeploy = (version?: number) => {
    onDeployed();
    notify.success(
      version === undefined ? `Deployed ${path}.` : `Deployed ${path} as version ${version}.`,
    );
  };
  try {
    const result = await draft.deploying({
      read: () => readDraft(root, path),
      deploy: () =>
        api.post<{ bundleVersion: number }>(`${root}/changes/deploy`, { paths: [path] }),
      found: (deployed) => (deployed ? afterDeploy() : sayNotDeployed(path)),
    });
    if (result) afterDeploy(result === "deployed" ? undefined : result.bundleVersion);
  } catch (error) {
    sayDeployFailed(error, draft);
  }
}
