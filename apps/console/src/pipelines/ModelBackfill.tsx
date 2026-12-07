import { Button } from "@volvel/ui";
import { type ReactNode, useMemo, useState } from "react";
import { useLoad } from "../api.ts";
import { useMay } from "../kit/Can.tsx";
import { useWide, WIDE } from "../kit/layout.tsx";
import { useReferences } from "../kit/references.tsx";
import { BackfillSheet, type BackfillStart, MAY_NOT_RUN_BACKFILL } from "./Backfill.tsx";
import {
  buildPipeline,
  factsOf,
  type ModelGraphAnswer,
  type ModelResource,
  type ModelStatusList,
  type TableAnswer,
} from "./graph.ts";
import { impactOf } from "./impact.tsx";
import { type PartitionRunAsk, PartitionRunSheet } from "./PartitionGrid.tsx";

/**
 * A backfill of one model, started from a screen that is not the graph (#530): the model
 * editor, a derived table's page and its partition grid. It opens the graph's own sheet over the
 * pipeline as it is deployed, which is what a backfill runs, so each place says the same plan
 * and the same impact (POLISH-013).
 *
 * `offered` is whether a backfill can be started here: the model is deployed, reads only new
 * rows, and the screen is a tablet's width or wider (on a phone the pipelines are status and
 * history, as the graph's are, #404). `incremental` says the model could be backfilled at all,
 * so a phone can say where it is started instead.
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
  const wide = useWide(WIDE.rail);
  const on = path !== undefined;
  const deployed = useLoad<ModelGraphAnswer>(on ? `${root}/models/graph` : null);
  const resources = useLoad<{ items: ModelResource[] }>(on ? `${root}/resources?kind=model` : null);
  const tables = useLoad<{ items: TableAnswer[] }>(on ? `${root}/tables` : null);
  const runner = useLoad<ModelStatusList>(on ? `${root}/models/status` : null);
  const readers = useReferences(root, "table", on);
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
    offered: incremental && wide,
    mayRun,
    open: (initial, model) =>
      setState((was) => ({ open: true, opening: was.opening + 1, initial, model })),
    sheet: pipeline ? (
      <BackfillSheet
        root={root}
        link={link}
        pipeline={pipeline}
        model={isIncremental(chosen) ? chosen : undefined}
        opening={state.opening}
        open={state.open}
        onClose={() => setState((was) => ({ ...was, open: false }))}
        impactOf={(paths) => impactOf(pipeline, paths, readers)}
        drafts={false}
        mayRun={mayRun}
        initial={state.initial}
      />
    ) : null,
  };
}

/**
 * "Backfill…" beside a model's other actions, shown only for a model that reads only new rows.
 * On a phone it says where a backfill is started instead.
 */
export function BackfillButton({ root, link, path }: { root: string; link: string; path: string }) {
  const backfill = useModelBackfill(root, link, path);
  if (!backfill.incremental) return null;
  return (
    <>
      {backfill.offered ? (
        <Button
          size="small"
          onClick={() => backfill.open()}
          disabled={!backfill.mayRun}
          {...(backfill.mayRun ? {} : { tooltip: MAY_NOT_RUN_BACKFILL })}
        >
          Backfill…
        </Button>
      ) : (
        // Its own line, after the other actions, so it does not sit between two buttons.
        <span className="order-last basis-full text-body-sm text-ink-muted">
          A backfill is started from a wider screen.
        </span>
      )}
      {backfill.sheet}
    </>
  );
}

/**
 * A partition grid's runs (#529): a range of partitions is a backfill of it (decision 0021 §3),
 * so it opens the backfill's sheet on those days, with what reads it when asked; one partition is
 * run again with the grid's own sheet. Each grid that offers runs takes these, so the derived
 * table's grid and a run's grid say the same (POLISH-013).
 */
export function usePartitionRuns(
  root: string,
  link: string,
  /** A model of the grid; left out, the grid offers no runs and nothing is loaded. */
  model: string | undefined,
): { onRun: (ask: PartitionRunAsk) => void; sheets: ReactNode } {
  const backfill = useModelBackfill(root, link, model);
  const [one, setOne] = useState<PartitionRunAsk>();
  return {
    onRun: (ask) => {
      if (ask.partitions > 1)
        backfill.open({ from: ask.from, to: ask.to, downstream: ask.downstream }, ask.model);
      else setOne(ask);
    },
    sheets: (
      <>
        {backfill.sheet}
        <PartitionRunSheet root={root} link={link} ask={one} onClose={() => setOne(undefined)} />
      </>
    ),
  };
}
