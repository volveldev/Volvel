/**
 * A model's row rules checked as a person (#670): how many of its derived table's rows, and of a
 * column's values, they would see under rules that may not be deployed yet. The rules are compiled
 * by the one compiler a deploy uses (`derivedReadClause`), never by a second one (POLISH-013), and
 * read the person from a signed claim as a policy does.
 */
import { sql } from "@volvel/db";
import type { TablePolicy } from "@volvel/manifest";
import type { Trx } from "../audit.js";
import type { Kernel } from "../kernel.js";
import { derivedReadClause, workspaceSchema } from "./apply.js";
import { type DataScope, signedClaim, translate } from "./rows.js";

/** What a check of rules as a person found. */
export interface SeenCount {
  seen: number;
  total: number;
  column?: { name: string; seen: number; total: number };
}

/** Carries the answer out of the transaction that is rolled back. */
class Counted extends Error {
  constructor(readonly answer: SeenCount) {
    super("counted");
  }
}

/**
 * Counts the rows of a derived table a person would see under `policy`, and with `column` its
 * different values (empty ones not counted): those they would see, and all the table holds.
 *
 * It runs on the tenant's owner connection, which the table's deployed policy does not filter,
 * so the given policy alone decides. A rule that follows a reference creates its function as a
 * deploy does, so the transaction is always rolled back: nothing a check does is kept.
 */
export async function countSeenRows(
  kernel: Kernel,
  at: { tenantId: string; workspaceId: string },
  table: { id: string; physicalName: string },
  policy: TablePolicy,
  scope: DataScope,
  column?: { name: string; physicalName: string },
): Promise<SeenCount> {
  const store = await kernel.data.forTenant(at.tenantId);
  const timeoutMs = kernel.config.limits.dataStatementTimeoutMs;
  const schema = workspaceSchema(at.workspaceId);
  const work = async () => {
    try {
      await store.owner.transaction().execute(async (trx) => {
        await sql`select
          set_config('app.claim', ${signedClaim(store, at, scope, timeoutMs)}, true),
          set_config('statement_timeout', ${String(timeoutMs)}, true),
          set_config('TimeZone', 'UTC', true)`.execute(trx);
        const kept = await derivedReadClause(
          trx as unknown as Trx,
          store.role,
          schema,
          table.id,
          policy,
        );
        const target = sql.id(schema, table.physicalName);
        const values = column ? sql.id(column.physicalName) : undefined;
        const found = await sql<{
          seen: string;
          total: string;
          column_seen: string | null;
          column_total: string | null;
        }>`
          select count(*) filter (where ${kept}) as seen, count(*) as total,
            ${values ? sql`count(distinct ${values}::text) filter (where ${kept})` : sql`null`} as column_seen,
            ${values ? sql`count(distinct ${values}::text)` : sql`null`} as column_total
          from ${target}
        `.execute(trx);
        const row = found.rows[0];
        throw new Counted({
          seen: Number(row?.seen ?? 0),
          total: Number(row?.total ?? 0),
          ...(column
            ? {
                column: {
                  name: column.name,
                  seen: Number(row?.column_seen ?? 0),
                  total: Number(row?.column_total ?? 0),
                },
              }
            : {}),
        });
      });
    } catch (error) {
      if (error instanceof Counted) return error.answer;
      throw translate(error, timeoutMs);
    }
    throw new Error("A check of row rules ended without a count.");
  };
  // It takes one of the tenant's row connections' share, as a read of its rows does.
  return kernel.data.gate.run(at.tenantId, work);
}
