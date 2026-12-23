import type pg from "pg";

/**
 * What every pool of the platform's own connections, and of a tenant's data store, does as it
 * makes a connection: the session works in UTC, whatever zone the server or the database is set
 * to. A day, a partition and a backfill's slice are cut at midnight UTC (decision 0021), and so
 * is a day in the SQL people write.
 *
 * Set once connected, before the pool lends the connection, and not as a startup option, which
 * some poolers in front of Postgres refuse. PgBouncer follows a session's `TimeZone` from one
 * server connection to the next, also when it lends one for a transaction at a time.
 */
export const inUtc = {
  onConnect: async (client: pg.ClientBase) => {
    await client.query("set time zone 'UTC'");
  },
};
