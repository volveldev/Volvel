import pg from "pg";
import { KEEP_ALIVE, setConnection } from "./lost-connection.js";
import { inUtc } from "./utc.js";

/** One connection of its own, outside every pool, for what is held as long as it is there. */
export interface Session {
  query(text: string, values?: unknown[]): Promise<void>;
  /** Everything that the session holds in the database is let go of. */
  close(): void;
}

/**
 * Opens a session. `onLost` is called once if it ends in another way than by `close`. A network
 * that drops it in silence is noticed on both sides: here, and by the server, which would keep
 * its locks for hours otherwise.
 */
export async function openSession(
  connectionString: string,
  onLost: () => void,
  onError?: (error: Error) => void,
): Promise<Session> {
  const client = new pg.Client({
    connectionString,
    application_name: "volvel-holds",
    ...KEEP_ALIVE,
  });
  let open = false;
  const end = () => {
    open = false;
    client.end().catch(() => {});
  };
  const lost = () => {
    if (!open) return;
    end();
    onLost();
  };
  client.on("error", lost);
  client.on("end", lost);
  try {
    await client.connect();
    await setConnection(client, onError);
    await inUtc.onConnect(client);
  } catch (error) {
    end();
    throw error;
  }
  open = true;
  return {
    async query(text, values) {
      await client.query(text, values);
    },
    close: end,
  };
}
