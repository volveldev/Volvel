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
  path: string,
): {
  incremental: boolean;
  offered: boolean;
  mayRun: boolean;
  /** Opens the sheet, on these days, and on another model than `path` (a row of the grid). */
  open: (initial?: BackfillStart, model?: string) => void;
  sheet: ReactNode;
} {
  const wide = useWide(WIDE.rail);
  const deployed = useLoad<ModelGraphAnswer>(`${root}/models/graph`);
  const resources = useLoad<{ items: ModelResource[] }>(`${root}/resources?kind=model`);
  const tables = useLoad<{ items: TableAnswer[] }>(`${root}/tables`);
  const runner = useLoad<ModelStatusList>(`${root}/models/status`);
  const readers = useReferences(root, "table");
  const may = useMay(root, "model_run:write");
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
  const isIncremental = (one: string) => {
    const node = pipeline?.nodes.get(one);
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
