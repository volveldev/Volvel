import { Button } from "@volvel/ui";
import { type ReactNode, useMemo, useState } from "react";
import { useLoad } from "../api.ts";
import { useMay } from "../kit/Can.tsx";
import { BackfillSheet, type BackfillStart, MAY_NOT_RUN_BACKFILL } from "./Backfill.tsx";
import {
  buildPipeline,
  factsOf,
  type ModelGraphAnswer,
  type ModelResource,
  type ModelStatusList,
  type TableAnswer,
} from "./graph.ts";
import type { PartitionRunAsk } from "./PartitionGrid.tsx";

/**
 * A backfill of one model, started from a screen that is not the pipeline's (#530, #685): the
 * model editor, a derived table's page and its partition grid, and a backfill's run page. It opens
 * the one backfill sheet over the pipeline as it is deployed, which is what a backfill runs, so
 * each place picks and plans the same way (POLISH-013).
 *
 * `offered` is whether a backfill can be started here: the model is deployed and reads only new
 * rows. The sheet is full-screen on a phone, so it is offered at every width (#685).
 */
export function useModelBackfill(
  root: string,
  link: string,
  /** Left out, nothing is loaded and nothing offered: a run page with no grid. */
  path: string | undefined,
): {
  incremental: boolean;
  offered: boolean;
  mayRun: boolean;
  /** Opens the sheet, on these days, and on another model than `path` (a row of the grid). */
  open: (initial?: BackfillStart, model?: string) => void;
  sheet: ReactNode;
} {
  const on = path !== undefined;
  const deployed = useLoad<ModelGraphAnswer>(on ? `${root}/models/graph` : null);
  const resources = useLoad<{ items: ModelResource[] }>(on ? `${root}/resources?kind=model` : null);
  const tables = useLoad<{ items: TableAnswer[] }>(on ? `${root}/tables` : null);
  const runner = useLoad<ModelStatusList>(on ? `${root}/models/status` : null);
  const may = useMay(on ? root : null, "model_run:write");
  const mayRun = may("model_run:write");
  const [state, setState] = useState<{
    open: boolean;
    opening: number;
    initial?: BackfillStart | undefined;
    model?: string | undefined;
  }>({ open: false, opening: 0 });

  const pipeline = useMemo(
    () =>
      deployed.data
        ? buildPipeline({
            deployed: deployed.data,
            resources: resources.data?.items ?? [],
            tables: tables.data?.items ?? [],
            facts: factsOf(runner.data),
            factsKnown: !(runner.error && !runner.data),
          })
        : undefined,
    [deployed.data, resources.data, tables.data, runner.data, runner.error],
  );
  const isIncremental = (one: string | undefined) => {
    const node = one === undefined ? undefined : pipeline?.nodes.get(one);
    return node?.kind === "model" && Boolean(node.incremental);
  };
  const incremental = isIncremental(path);
  const chosen = state.model ?? path;
  return {
    incremental,
    offered: incremental,
    mayRun,
    open: (initial, model) =>
      setState((was) => ({ open: true, opening: was.opening + 1, initial, model })),
    sheet: pipeline ? (
      <BackfillSheet
        root={root}
        link={link}
        pipeline={pipeline}
        model={chosen}
        opening={state.opening}
        open={state.open}
        onClose={() => setState((was) => ({ ...was, open: false }))}
        drafts={false}
        mayRun={mayRun}
        initial={state.initial}
      />
    ) : null,
  };
}

/** "Backfill…" beside a model's other actions, shown only for a model that reads only new rows. */
export function BackfillButton({ root, link, path }: { root: string; link: string; path: string }) {
  const backfill = useModelBackfill(root, link, path);
  if (!backfill.incremental) return null;
  return (
    <>
      <Button
        size="small"
        onClick={() => backfill.open()}
        disabled={!backfill.mayRun}
        {...(backfill.mayRun ? {} : { tooltip: MAY_NOT_RUN_BACKFILL })}
      >
        Backfill…
      </Button>
      {backfill.sheet}
    </>
  );
}

/**
 * A partition grid's runs (#529, #685): a partition, or a range of them, is a backfill of it
 * (decision 0021 §3), so it opens the backfill sheet with those cells picked. Each grid that
 * offers runs takes these, so the derived table's grid and a run's grid say the same
 * (POLISH-013).
 */
export function usePartitionRuns(
  root: string,
  link: string,
  /** A model of the grid; left out, the grid offers no runs and nothing is loaded. */
  model: string | undefined,
): { onRun: (ask: PartitionRunAsk) => void; sheets: ReactNode } {
  const backfill = useModelBackfill(root, link, model);
  return {
    onRun: (ask) =>
      backfill.open({ from: ask.from, to: ask.to, downstream: ask.downstream }, ask.model),
    sheets: backfill.sheet,
  };
}
