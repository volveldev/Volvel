/**
 * Which worker reads which data source (decision 0023 §9). A worker says, when it asks for work,
 * the connectors it has a reader for; a task that reads a source is given only to a worker that
 * names the source's connector. A worker that says nothing, as one older than 0.12 does, reads
 * Postgres only.
 */
import { type SourceConnectorName, sourceConnectorTitle } from "./source-connectors.js";

/** The connectors a worker that says nothing reads. */
export const READ_BY_EVERY_WORKER: readonly SourceConnectorName[] = ["postgres"];

/**
 * What a source's read says while it waits for, or was not taken by, a worker that reads its
 * connector: workers of its pool are there, and none of them reads it. The one sentence the model
 * run, the extract editor, the source page and the Workers page say (POLISH-002).
 */
export const noSourceReaderWords = (pool: string | null, connector: string) =>
  `No worker of the ${pool ? `pool "${pool}"` : "default pool"} reads ${sourceConnectorTitle(connector)} sources. Upgrade the worker to 0.12 or later.`;
