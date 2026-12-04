import { layOutOnce } from "../flowCanvas.ts";

/**
 * A large pipeline's layout, off the main thread (decision 0015, section 2): above about 200
 * nodes one dagre pass takes long enough to stop the screen. It is given the cards' sizes and
 * the edges, and answers with the positions.
 */
self.onmessage = (
  event: MessageEvent<{
    key: string;
    sizes: Record<string, { width: number; height: number }>;
    edges: { from: string; to: string }[];
  }>,
) => {
  const { key, sizes, edges } = event.data;
  // The console is typed for a page: a worker's scope posts as a `Worker` does.
  (self as unknown as Worker).postMessage({ key, positions: layOutOnce(sizes, edges) });
};
