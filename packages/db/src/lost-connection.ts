import type { Socket } from "node:net";
import type pg from "pg";

/** How long a connection is quiet before the network is asked whether the other side is there. */
export const KEEP_ALIVE_MS = 30_000;
/**
 * For every connection to a Postgres. A network that drops a connection in silence, as a firewall
 * that forgets it or a machine that disappears does, tells nobody. Without this, whoever waits
 * for an answer waits without end. With it Node asks 10 times, a second apart, once the
 * connection was quiet for `KEEP_ALIVE_MS`: a loss is known after about 40 seconds.
 * A statement that takes hours is not ended by it, since the other side's system answers.
 *
 * Two losses it does not find. A statement sent just as the network goes is sent again by the
 * system for about 15 minutes first (`tcp_retries2`). And a proxy that is alive, but passes
 * nothing on, answers for the server. `endWhenSilent` is for those, where a statement has a limit.
 */
export const KEEP_ALIVE = { keepAlive: true, keepAliveInitialDelayMillis: KEEP_ALIVE_MS } as const;

/**
 * Has the server find out, too, that its client is gone: within a minute or so, where its own
 * default is 2 hours. Until it does, it keeps the open transaction with its locks. It is no limit
 * on how long a statement or a transaction takes. Any role may set these, on a managed Postgres too.
 */
const NOTICE_LOST_CLIENT = {
  tcp_keepalives_idle: "30",
  tcp_keepalives_interval: "10",
  tcp_keepalives_count: "3",
  // Looked at during a statement as well, which is stopped when its client is gone.
  client_connection_check_interval: "10s",
};

/** Whether it was said once that a server did not take the settings. */
let settingsRefused = false;

/**
 * Gives a new connection its settings: `NOTICE_LOST_CLIENT`, and what its pool adds to them. A
 * server that does not know one of them (one on Windows) is used without them, which is said once.
 */
export async function setConnection(
  client: pg.ClientBase,
  onError?: (error: Error) => void,
  more: Record<string, string> = {},
): Promise<void> {
  const settings = Object.entries({ ...NOTICE_LOST_CLIENT, ...more });
  const set = client.query(
    `select ${settings.map((_, i) => `set_config($${2 * i + 1}, $${2 * i + 2}, false)`).join(", ")}`,
    settings.flat(),
  );
  await set.catch((error: Error & { code?: string }) => {
    // Not an answer of the server's: the connection itself was lost.
    if (!error.code || !/^[0-9A-Z]{5}$/.test(error.code) || /^(08|57P)/.test(error.code))
      throw error;
    if (settingsRefused) return;
    settingsRefused = true;
    onError?.(
      new Error(
        `Postgres refused the settings that let it notice a lost connection (${error.message}). It may keep the locks of one for about 2 hours.`,
      ),
    );
  });
}

/**
 * Ends a connection whose statement has no answer after `ms`. Only for one whose statements the
 * server itself stops earlier (`statement_timeout`): an answer that is later than that will not
 * come, so nothing healthy is ended. The error reads as any other lost connection.
 */
export function endWhenSilent(client: pg.ClientBase, ms: number): void {
  const query = client.query.bind(client) as (...given: unknown[]) => unknown;
  const { stream } = (client as unknown as { connection: { stream: Socket } }).connection;
  const watched = (...given: unknown[]) => {
    const asked = query(...given);
    if (!(asked instanceof Promise)) return asked;
    const timer = setTimeout(() => {
      stream.destroy(
        Object.assign(
          new Error(
            `Connection terminated: the database gave no answer in ${Math.round(ms / 1000)} seconds.`,
          ),
          { code: "ETIMEDOUT" },
        ),
      );
    }, ms);
    return asked.finally(() => clearTimeout(timer));
  };
  client.query = watched as typeof client.query;
}

/**
 * Keeps a connection that is lost while it is in use from ending the process.
 *
 * A pool listens for errors on its idle connections only. One that is checked out, in the middle
 * of a statement or between two of a transaction, says `error` when its server goes away, and an
 * `error` nobody listens for ends a Node process. In phase 35 the database was restarted under
 * load and the control plane exited three seconds later, taking every script in progress with
 * it; a data source a tenant points at a server of their own could do the same by hanging up.
 * The statement in progress is still refused, and the pool drops the connection when it is
 * given back: nothing is hidden by listening here.
 */
export function surviveLostConnections(pool: pg.Pool, onError?: (error: Error) => void): pg.Pool {
  pool.on("connect", (client) => {
    client.on("error", (error) => onError?.(error));
  });
  return pool;
}
