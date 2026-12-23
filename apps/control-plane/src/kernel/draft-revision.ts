import { sql } from "@volvel/db";
import type { Trx } from "./audit.js";

/** Where a deploy keeps, in its summary, the next revision the workspace had to give. */
const KEPT_AS = "nextDraftRevision";

/**
 * How many of the newest deployments are asked. The newest is enough: deploys go one after another,
 * and each keeps what the one before it kept. More are read for control planes whose clocks differ,
 * or one of an older version that keeps nothing.
 */
const NEWEST = 20;

/**
 * The revision of a draft at a path where it was not before: a new draft, or one that moves there.
 * It is higher than any draft of the workspace ever had, so that a number says one text at a path
 * for good. An editor left open on a draft that was deployed or deleted since then never holds the
 * number of the draft that came after it (#1474).
 *
 * It is asked of the whole workspace and not of the path, because nothing remembers a path that a
 * rename left. What a deploy removes is in no history, so the deploy keeps the number
 * (`keepingRevision`, and `keepAbove` for what it then removes).
 *
 * Part of the statement that writes the draft: it then sees what a deploy it waited for has kept.
 */
export const nextRevision = (workspaceId: string) => sql<number>`(
  select greatest(
    1,
    (select max(revision) + 1 from resource_draft where workspace_id = ${workspaceId}),
    (select max(revision) + 1 from resource_draft_history where workspace_id = ${workspaceId}),
    (select max((kept.summary->>${KEPT_AS}::text)::int) from (
      select summary from deployment where workspace_id = ${workspaceId}
      order by id desc limit ${NEWEST}
    ) as kept)
  )
)`;

/** A deployment's summary as it is stored, with the number that must outlive the drafts it removes. */
export async function keepingRevision(trx: Trx, workspaceId: string, summary: object) {
  const { next } = await trx
    .selectNoFrom(nextRevision(workspaceId).as("next"))
    .executeTakeFirstOrThrow();
  return { ...summary, [KEPT_AS]: next };
}

/**
 * Raises the number that the newest deployment keeps above the drafts that its deploy removed. One
 * of them can have been saved after `keepingRevision` read the numbers, because a save of a draft
 * does not wait for a deploy: its number is in no draft and in no history.
 */
export async function keepAbove(trx: Trx, workspaceId: string, removed: readonly number[]) {
  if (removed.length === 0) return;
  const next = Math.max(...removed) + 1;
  await sql`
    update deployment
    set summary = jsonb_set(summary, array[${KEPT_AS}::text], to_jsonb(${next}::int))
    where id = (
      select id from deployment where workspace_id = ${workspaceId} order by id desc limit 1
    ) and coalesce((summary->>${KEPT_AS}::text)::int, 0) < ${next}
  `.execute(trx);
}

/** A stored summary as the deploy said it. */
export function summaryAsSaid(stored: Record<string, unknown>): Record<string, unknown> {
  const { [KEPT_AS]: _, ...said } = stored;
  return said;
}
