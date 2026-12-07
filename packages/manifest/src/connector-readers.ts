/**
 * Which worker reads which data source (decision 0023 §9). A worker says, when it asks for work,
 * the connectors it has a reader for; a task that reads a source is given only to a worker that
 * names the source's connector. A worker that says nothing, as one older than 0.12 does, reads
 * Postgres only.
 */

// TODO(#587): the names and titles come from the connector descriptions #587 adds to this
// package; this list stands in for them until it lands, and is replaced before #588 merges.
/** The connectors a data source may name, with the name a person reads. */
export const SOURCE_CONNECTOR_TITLES: Readonly<Record<string, string>> = {
  postgres: "Postgres",
  mysql: "MySQL",
  sqlserver: "SQL Server",
};

/** The connectors a worker that says nothing reads. */
export const READ_BY_EVERY_WORKER: readonly string[] = ["postgres"];

/** A connector's name as a person reads it; an unknown one as it is written. */
export const connectorTitle = (connector: string) =>
  SOURCE_CONNECTOR_TITLES[connector] ?? connector;

/**
 * What a source's read says while it waits for, or was not taken by, a worker that reads its
 * connector: workers of its pool are there, and none of them reads it. The one sentence the model
 * run, the extract editor, the source page and the Workers page say (POLISH-002).
 */
export const noSourceReaderWords = (pool: string | null, connector: string) =>
  `No worker of the ${pool ? `pool "${pool}"` : "default pool"} reads ${connectorTitle(connector)} sources. Upgrade the worker to 0.12 or later.`;
