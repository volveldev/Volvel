import { sql } from "@volvel/db";
import type { TestApp } from "./testing.js";
import { until } from "./testing-flows.js";

/** A place something is stopped at, until it is let go. */
function gate() {
  let open = () => {};
  let arrive = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const stop = () => {
    arrive();
    return opened;
  };
  return { open, reached, stop };
}

/**
 * Stops a deploy or a start at a chosen place, with the locks it holds then, so that a test can let
 * the other come at that moment. `restore` goes in `afterEach`: it also lets go what a failed test
 * left stopped.
 */
export function holdsOf(app: () => TestApp) {
  const restore: (() => void)[] = [];

  /** Stops the first transaction that wrote what `wrote` finds after its work, before it commits. */
  function beforeCommit(wrote: (trx: TestApp["db"]) => Promise<unknown>) {
    const at = gate();
    // biome-ignore lint/suspicious/noExplicitAny: a stand-in for a slow commit
    const db = app().kernel.db as any;
    const transaction = db.transaction.bind(db);
    let stopped = false;
    db.transaction = () => ({
      execute: (work: (trx: TestApp["db"]) => Promise<unknown>) =>
        transaction().execute(async (trx: TestApp["db"]) => {
          const made = await work(trx);
          if (!stopped && (await wrote(trx))) {
            stopped = true;
            await at.stop();
          }
          return made;
        }),
    });
    restore.push(() => {
      at.open();
      db.transaction = transaction;
    });
    return at;
  }

  /** Stops the next deploy as it comes to the flow: it holds the workspace, and changed no start. */
  function beforeStarts() {
    const at = gate();
    const hook = app().kernel.hooks.get("flow") as {
      apply: (...given: unknown[]) => Promise<unknown>;
    };
    const apply = hook.apply;
    hook.apply = async (...given) => {
      await at.stop();
      return apply(...given);
    };
    restore.push(() => {
      at.open();
      hook.apply = apply;
    });
    return at;
  }
  /** Waits until something in the database waits for a lock. */
  const waiting = () =>
    until(async () => {
      const { rows } = await sql<{ n: number }>`
        select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`.execute(app().db);
      return (rows[0]?.n ?? 0) > 0;
    });

  return {
    beforeCommit,
    beforeStarts,
    waiting,
    restore: () => {
      for (const back of restore.splice(0)) back();
    },
  };
}
