import { useReactFlow } from "@xyflow/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Positions } from "../flowCanvas.ts";
import { FIT, readableView } from "../screens/CanvasFrame.tsx";
import type { CanvasNode } from "../screens/FlowCanvasParts.tsx";
import { type DrawnGraph, drawnSize, frameFolderOf, LARGE, layOut, layoutKey } from "./graph.ts";

/**
 * A pipeline run's graph (#406) on the flow canvas: its layout and its fit. A pipeline's own page
 * draws fixed columns (decision 0028, #676); a run's page keeps the canvas.
 */

/** Layouts kept for this visit, by the graph they lay out: a graph is laid out once until it changes. */
const LAID_OUT = new Map<string, Positions>();
const remember = (key: string, positions: Positions) => {
  LAID_OUT.set(key, positions);
  if (LAID_OUT.size > 24) LAID_OUT.delete(LAID_OUT.keys().next().value as string);
};

/**
 * The positions of a drawn graph. Up to `LARGE` nodes as the page draws; above, in a Web Worker,
 * and undefined until it answers, so the screen does not stop (decision 0015, section 2). Both
 * give each pipeline its frame (#810); `top` is the pipeline the run was asked for.
 */
export function usePipelineLayout(graph: DrawnGraph, top?: string): Positions | undefined {
  const key = useMemo(() => layoutKey(graph, top), [graph, top]);
  const large = graph.nodes.length > LARGE && typeof Worker !== "undefined";
  const [answered, setAnswered] = useState<{ key: string; positions: Positions }>();
  const now = useMemo(() => {
    const kept = LAID_OUT.get(key);
    if (kept || large) return kept;
    const positions = layOut(graph, top);
    remember(key, positions);
    return positions;
  }, [key, large, graph, top]);
  useEffect(() => {
    if (!large || LAID_OUT.has(key)) return;
    const worker = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{ key: string; positions: Positions }>) => {
      remember(event.data.key, event.data.positions);
      setAnswered(event.data);
      worker.terminate();
    };
    worker.postMessage({
      key,
      nodes: graph.nodes.map((node) => ({
        id: node.id,
        folder: frameFolderOf(node),
        ...drawnSize(node),
      })),
      edges: graph.edges.map((edge) => ({ from: edge.from, to: edge.to })),
      top,
    });
    return () => worker.terminate();
  }, [key, large, graph, top]);
  return now ?? (answered?.key === key ? answered.positions : undefined);
}

/**
 * Fits the graph in view when what is drawn changes. A pipeline run's graph (#406) fits by it;
 * `testId` is the canvas's.
 */
export function FitsWhenChanged({
  token,
  on,
  testId = "pipeline-graph",
}: {
  token: string;
  on?: readonly string[] | undefined;
  testId?: string;
}) {
  const flow = useReactFlow<CanvasNode>();
  const last = useRef<string>(undefined);
  useEffect(() => {
    if (last.current === token) return;
    // The cards are measured a frame or two after they are drawn; the fit waits for them.
    let frame = 0;
    let tries = 0;
    const fit = () => {
      const cards = flow.getNodes();
      // The canvas must have its size (its styles come with the screen's code, and may arrive
      // after it), and its cards theirs. It is controlled: what it measured is on its own copy.
      const box = document.querySelector(`[data-testid="${testId}"]`)?.getBoundingClientRect();
      if (
        box &&
        box.width > 0 &&
        box.height > 0 &&
        cards.length > 0 &&
        cards.every((one) => flow.getInternalNode(one.id)?.measured?.width)
      ) {
        // The whole graph as every read-only canvas fits it: a graph wider than the canvas at a
        // size text can be read at opens on its first column, where what runs first is (#506).
        const whole =
          on && on.length > 0 ? undefined : readableView(flow.getNodesBounds(cards), box);
        const looking = whole
          ? flow.setViewport(whole).then(() => true)
          : flow.fitView({ ...FIT, nodes: (on ?? []).map((id) => ({ id })) });
        void looking.then(() => {
          const { x, y, zoom } = flow.getViewport();
          tries += 1;
          // A fit that could not be worked out is tried again on the next frame.
          if (![x, y, zoom].every(Number.isFinite)) {
            if (tries < 60) frame = requestAnimationFrame(fit);
            return;
          }
          last.current = token;
        });
        return;
      }
      tries += 1;
      if (tries < 60) frame = requestAnimationFrame(fit);
    };
    frame = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(frame);
  }, [token, flow, on, testId]);
  return null;
}
