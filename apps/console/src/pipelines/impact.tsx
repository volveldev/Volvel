import { type ImpactTable, NextRead, rebuiltFromScratch } from "../kit/pipelines.tsx";
import type { useReferences } from "../kit/references.tsx";
import type { Pipeline, PipelineNode } from "./graph.ts";

/** What a run of these models changes, for the impact preview: the same set the graph highlights. */
export function impactOf(
  pipeline: Pipeline,
  paths: readonly string[],
  readers: ReturnType<typeof useReferences>,
  full = false,
): ImpactTable[] {
  return paths.map((path) => {
    const node = pipeline.nodes.get(path) as PipelineNode;
    const mode = node.writeMode ?? "replace";
    const rebuilt = rebuiltFromScratch(mode, node.incremental, full);
    return {
      path,
      builtBy: path,
      rows: node.rows,
      ...rebuilt,
      // What an incremental model's run reads, said before it starts (decision 0019 §5), and what
      // a history's full refresh keeps (decision 0020 §11).
      ...((node.incremental && !full) || (full && mode === "history")
        ? {
            about: (
              <span className="flex flex-col gap-1">
                {node.incremental && !full ? (
                  <NextRead reads={node.incremental} rows={node.rows} kept={node.facts?.kept} />
                ) : null}
                {full && mode === "history" ? (
                  <span>
                    A history's full refresh reads every row and writes as history: every version is
                    kept, a key that changed is closed and opened again, and a key no longer given
                    is closed unless the model keeps it current.
                  </span>
                ) : null}
              </span>
            ),
          }
        : {}),
      readers: [
        ...node.readBy.map((by) => ({ kind: "model", path: by, how: "reads it in its SELECT" })),
        ...readers(path)
          .filter((one) => one.by.kind !== "model")
          .map((one) => ({
            kind: one.by.kind,
            path: one.by.path,
            how: one.how,
            ...(one.draft ? { draft: true } : {}),
          })),
      ],
    };
  });
}
