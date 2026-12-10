import { useEffect, useState } from "react";
import { api } from "../api.ts";
import type { ModelResource } from "./graph.ts";

/**
 * The bodies of the models a draft changes, by path: what starts them and their tests, as
 * drafted. A pipeline's graph and lineage both read them.
 */
export function useDraftBodies(
  root: string,
  paths: string[],
): ReadonlyMap<string, ModelResource["body"]> {
  const key = paths.join("\u0000");
  const [bodies, setBodies] = useState<ReadonlyMap<string, ModelResource["body"]>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key stands for the paths
  useEffect(() => {
    if (paths.length === 0) return setBodies(new Map());
    let live = true;
    void Promise.all(
      paths.map((path) =>
        api
          .get<{ body: ModelResource["body"]; deleted?: boolean }>(`${root}/drafts/${path}`)
          .then((draft) => [path, draft.body] as const)
          .catch(() => undefined),
      ),
    ).then((found) => {
      if (live) setBodies(new Map(found.filter((one) => one !== undefined)));
    });
    return () => {
      live = false;
    };
  }, [root, key]);
  return bodies;
}
