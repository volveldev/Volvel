import type pg from "pg";

/**
 * Closes a connection that is given back to its pool with a transaction still open, and says so.
 * Postgres then rolls the transaction back, and the connection is not used again.
 *
 * This is the net under the code that ends its own transactions. The state is what the server
 * said after the last statement, so asking it costs no query.
 */
export function closeOpenTransactions(pool: pg.Pool, onError?: (error: Error) => void): pg.Pool {
  pool.on("release", (failed, client) => {
    // One that failed is closed by the pool.
    if (failed) return;
    const status = client.getTransactionStatus();
    if (status !== "T" && status !== "E") return;
    // The pool looks at this next, and does not keep a connection that is ending.
    void client.end();
    onError?.(
      new Error(
        "A connection was given back with a transaction still open. The connection was closed, and the transaction was rolled back.",
      ),
    );
  });
  return pool;
}
