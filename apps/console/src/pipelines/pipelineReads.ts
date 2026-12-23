import { useEffect, useMemo, useState } from "react";
import { api, useLoad } from "../api.ts";
import { noneAt } from "../kit/draftApi.ts";
import { useStreamConnected } from "../stream.ts";
import {
  buildPipeline,
  factsOf,
  type ModelGraphAnswer,
  type ModelResource,
  type ModelStatusList,
  type Pipeline,
  type TableAnswer,
} from "./graph.ts";

/**
 * The bodies of the models a draft changes, by path: what starts them and their tests, as
 * drafted. A draft that is gone is left out. One
 * that could not be read is an `error`: without it the page would show what is deployed as the draft.
 */
function useDraftBodies(
  root: string,
  paths: string[],
): { bodies: ReadonlyMap<string, ModelResource["body"]>; error?: unknown; reload: () => void } {
  const key = paths.join("\u0000");
  const [bodies, setBodies] = useState<ReadonlyMap<string, ModelResource["body"]>>(new Map());
  const [error, setError] = useState<unknown>();
  const [again, setAgain] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the paths, and `again` reads them once more
  useEffect(() => {
    setError(undefined);
    if (paths.length === 0) return setBodies(new Map());
    let live = true;
    void Promise.all(
      paths.map((path) =>
        api
          .get<{ body: ModelResource["body"]; deleted?: boolean }>(`${root}/drafts/${path}`)
          .then((draft) => [path, draft.body] as const)
          .catch(noneAt),
      ),
    ).then(
      (found) => {
        if (live) setBodies(new Map(found.filter((one) => one !== undefined)));
      },
      (caught) => {
        if (live) setError(caught);
      },
    );
    return () => {
      live = false;
    };
  }, [root, key, again]);
  return { bodies, error, reload: () => setAgain((n) => n + 1) };
}

/**
 * What a pipeline's page and the lineage both draw from: the graph of the workspace, with its
 * drafts in a dev workspace (`editable`), and how the models run. `error` is of what the picture
 * cannot be drawn without, and `reload` reads all of that again. The runs are not of it: without
 * them the statuses are `unknown`.
 */
export function usePipelineReads(root: string, editable: boolean) {
  const deployed = useLoad<ModelGraphAnswer>(`${root}/models/graph`);
  const drafted = useLoad<ModelGraphAnswer>(editable ? `${root}/models/graph?drafts=true` : null);
  const resources = useLoad<{ items: ModelResource[] }>(`${root}/resources?kind=model`);
  const tables = useLoad<{ items: TableAnswer[] }>(
    `${root}/tables${editable ? "?drafts=true" : ""}`,
  );
  const streaming = useStreamConnected();
  const runner = useLoad<ModelStatusList>(`${root}/models/status`, {
    every: streaming ? undefined : 10_000,
  });
  const unknown = Boolean(runner.error) && !runner.data;
  const drafts = useDraftBodies(
    root,
    editable ? (drafted.data?.models.filter((one) => one.draft).map((one) => one.path) ?? []) : [],
  );
  const facts = useMemo(() => factsOf(runner.data), [runner.data]);
  const pipeline = useMemo<Pipeline | undefined>(() => {
    if (!deployed.data || (editable && !drafted.data)) return undefined;
    return buildPipeline({
      deployed: deployed.data,
      drafted: editable ? drafted.data : undefined,
      resources: resources.data?.items ?? [],
      draftBodies: drafts.bodies,
      tables: tables.data?.items ?? [],
      facts,
      factsKnown: !unknown,
    });
  }, [
    deployed.data,
    drafted.data,
    editable,
    resources.data,
    tables.data,
    drafts.bodies,
    facts,
    unknown,
  ]);
  return {
    deployed,
    drafted,
    resources,
    runner,
    unknown,
    pipeline,
    error: deployed.error ?? drafted.error ?? resources.error ?? drafts.error,
    reload: () => {
      deployed.reload();
      drafted.reload();
      resources.reload();
      drafts.reload();
    },
  };
}
