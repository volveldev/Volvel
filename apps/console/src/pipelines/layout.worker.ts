import { layOutOnce } from "../flowCanvas.ts";
import { framedLayout } from "./frames.ts";

/**
 * A large pipeline's layout, off the main thread (decision 0015, section 2): above about 200
 * nodes one dagre pass takes long enough to stop the screen. It is given the cards, their
 * pipelines and the edges, and answers with the positions, each pipeline in a frame of its own
 * (#810) as the page lays a smaller run out.
 */
self.onmessage = (
  event: MessageEvent<{
    key: string;
    nodes: { id: string; folder: string; width: number; height: number }[];
    edges: { from: string; to: string }[];
    top?: string;
  }>,
) => {
  const { key, nodes, edges, top } = event.data;
  const sizes = Object.fromEntries(
    nodes.map((node) => [node.id, { width: node.width, height: node.height }]),
  );
  // The console is typed for a page: a worker's scope posts as a `Worker` does.
  (self as unknown as Worker).postMessage({
    key,
    positions: framedLayout(nodes, layOutOnce(sizes, edges), top),
  });
};
