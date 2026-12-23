import pg from "pg";
import { inUtc } from "./utc.js";

/** One connection of its own, outside every pool, for what is held as long as it is there. */
export interface Session {
  query(text: string, values?: unknown[]): Promise<Record<string, unknown>[]>;
  /** Everything that the session holds in the database is let go of. */
  close(): void;
}

/** Opens a session. `onLost` is called once if it ends in another way than by `close`. */
export async function openSession(connectionString: string, onLost: () => void): Promise<Session> {
  const client = new pg.Client({ connectionString, application_name: "volvel-holds" });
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
    await inUtc.onConnect(client);
  } catch (error) {
    end();
    throw error;
  }
  open = true;
  return {
    async query(text, values) {
      return (await client.query(text, values)).rows;
    },
    close: end,
  };
}
