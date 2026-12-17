import { publishPlatformEvent } from "../flows/events.js";
import type { Kernel } from "../kernel.js";

/** Tells subscribers that rows changed. Nothing is stored unless something listens. */
export async function announceRows(
  kernel: Kernel,
  tenantId: string,
  workspaceId: string,
  table: string,
  change: string,
  ids: string[],
  /** How many events led to this change: a script's run passes its own, so that a chain stops. */
  depth = 0,
) {
  // Only a change to a row that has an id is announced; anything else would store an event naming no row.
  if (!["inserted", "updated", "deleted"].includes(change)) return;
  for (const id of ids) {
    if (typeof id !== "string" || id.length === 0) continue;
    await publishPlatformEvent(kernel, {
      tenantId,
      workspaceId,
      name: "platform/row-changed",
      payload: { table, change, id },
      sourceId: id,
      depth,
    }).catch((error) =>
      kernel.log.error({ err: error }, "a platform event could not be published"),
    );
  }
}
