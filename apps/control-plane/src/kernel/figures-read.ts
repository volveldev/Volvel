import { sql } from "@volvel/db";
import {
  type FigureName as AnyFigure,
  COUNTED_FIGURES,
  FIGURE_FACTS,
  FIGURE_NAMES,
  type FigureRow,
} from "@volvel/manifest";
import type { Db } from "./audit.js";
import { FIGURES, type FigureName } from "./figures.js";

/**
 * Reading figures (#30): the five-minute buckets summed into the periods asked for, with the
 * averages and rates people read worked out from them. A `.max` figure is the greatest of its
 * buckets; every other is their sum.
 */

/** Figures worked out from the counted ones, and what each means. */
export const DERIVED = Object.fromEntries(
  FIGURE_NAMES.filter((name) => !COUNTED_FIGURES.includes(name)).map((name) => [
    name,
    FIGURE_FACTS[name].help,
  ]),
) as Record<Exclude<AnyFigure, FigureName>, string>;

export type ReadableFigure = AnyFigure;
export const READABLE: readonly ReadableFigure[] = [
  ...(Object.keys(FIGURES) as FigureName[]),
  ...(Object.keys(DERIVED) as (keyof typeof DERIVED)[]),
];

const ENDED: FigureName[] = [
  "runs.succeeded",
  "runs.failed",
  "runs.timed_out",
  "runs.lost",
  "runs.cancelled",
];

/** The counted figures a readable one needs. */
function needs(name: ReadableFigure): FigureName[] {
  switch (name) {
    case "runs.ended":
      return ENDED;
    case "runs.failed_share":
      return ENDED;
    case "runs.avg_ms":
      return [...ENDED, "runs.ms"];
    case "queue_wait.avg_ms":
      return ["queue_wait.ms", "queue_wait.count"];
    case "memory.avg_mb":
      return ["memory.mb", "memory.count"];
    case "requests.avg_ms":
      return ["requests.ms", "requests.count"];
    case "refused.count":
      return ["refused.auth", "refused.rate", "refused.webhook"];
    case "wait.count":
      return ["wait.workspace_limit", "wait.slots", "wait.share", "wait.memory"];
    default:
      return [name];
  }
}

const sum = (values: Record<string, number>, names: FigureName[]) =>
  names.reduce((total, one) => total + (values[one] ?? 0), 0);
const ratio = (top: number, bottom: number) => (bottom > 0 ? top / bottom : null);

function derive(name: ReadableFigure, values: Record<string, number>): number | null {
  switch (name) {
    case "runs.ended":
      return sum(values, ENDED);
    case "runs.failed_share":
      return ratio(sum(values, ENDED) - (values["runs.succeeded"] ?? 0), sum(values, ENDED));
    case "runs.avg_ms":
      return ratio(values["runs.ms"] ?? 0, sum(values, ENDED));
    case "queue_wait.avg_ms":
      return ratio(values["queue_wait.ms"] ?? 0, values["queue_wait.count"] ?? 0);
    case "memory.avg_mb":
      return ratio(values["memory.mb"] ?? 0, values["memory.count"] ?? 0);
    case "requests.avg_ms":
      return ratio(values["requests.ms"] ?? 0, values["requests.count"] ?? 0);
    case "refused.count":
      return sum(values, needs("refused.count"));
    case "wait.count":
      return sum(values, needs("wait.count"));
    default:
      return values[name] ?? 0;
  }
}

export type Every = "5m" | "hour" | "day" | "all";
const INTERVAL: Record<Exclude<Every, "all">, string> = {
  "5m": "5 minutes",
  hour: "1 hour",
  day: "1 day",
};

export interface FiguresAsk {
  /** One tenant's, or every tenant's (the instance's) when absent. */
  tenantId?: string;
  workspaceId?: string;
  names: readonly ReadableFigure[];
  from: Date;
  to: Date;
  /** The length of each period, or one period for the whole span. */
  every: Every;
  /** For periods of a day: the moment each begins where the reader is. UTC's days when left out. */
  days?: readonly string[];
  /** A row for each tenant, or each workspace, besides each period. */
  by?: "tenant" | "workspace";
}

export interface FiguresRow {
  /** The start of the period; the start of the span with `every: "all"`. */
  at: Date;
  tenantId?: string;
  workspaceId?: string | null;
  values: Record<string, number | null>;
}

export async function readFigures(db: Db, ask: FiguresAsk): Promise<FiguresRow[]> {
  const counted = [...new Set(ask.names.flatMap(needs))];
  const period =
    ask.every === "all"
      ? sql`${ask.from}::timestamptz`
      : ask.days
        ? sql`(${ask.days}::timestamptz[])[width_bucket(bucket, ${ask.days}::timestamptz[])]`
        : sql`date_bin(${INTERVAL[ask.every]}::interval, bucket, timestamptz '2000-01-01')`;
  const byTenant = ask.by === "tenant" || ask.by === "workspace";
  const byWorkspace = ask.by === "workspace";
  const rows = await sql<{
    at: Date;
    tenant_id: string | null;
    workspace_id: string | null;
    name: string;
    value: number;
  }>`
    select ${period} as at,
      ${byTenant ? sql`tenant_id` : sql`null::uuid`} as tenant_id,
      ${byWorkspace ? sql`workspace_id` : sql`null::uuid`} as workspace_id,
      name,
      case when name like '%.max' then max(value) else sum(value) end as value
    from figure
    where bucket >= ${ask.from} and bucket < ${ask.to}
      and name = any(${counted}::text[])
      ${ask.tenantId ? sql`and tenant_id = ${ask.tenantId}` : sql``}
      ${ask.workspaceId ? sql`and workspace_id = ${ask.workspaceId}` : sql``}
    group by 1, 2, 3, name
    order by 1, 2, 3
  `.execute(db);
  const grouped = new Map<string, FiguresRow & { raw: Record<string, number> }>();
  for (const row of rows.rows) {
    const key = `${row.at.toISOString()}|${row.tenant_id ?? ""}|${row.workspace_id ?? ""}`;
    let one = grouped.get(key);
    if (!one) {
      one = {
        at: row.at,
        ...(byTenant ? { tenantId: row.tenant_id as string } : {}),
        ...(byWorkspace ? { workspaceId: row.workspace_id } : {}),
        values: {},
        raw: {},
      };
      grouped.set(key, one);
    }
    one.raw[row.name] = Number(row.value);
  }
  return [...grouped.values()].map(({ raw, ...one }) => ({
    ...one,
    values: Object.fromEntries(ask.names.map((name) => [name, derive(name, raw)])),
  }));
}

/** Figures rows as the API answers them: tenant and workspace IDs given with their slugs. */
export async function namedFigures(db: Db, rows: FiguresRow[]): Promise<FigureRow[]> {
  const tenants = [...new Set(rows.flatMap((row) => (row.tenantId ? [row.tenantId] : [])))];
  const workspaces = [
    ...new Set(rows.flatMap((row) => (row.workspaceId ? [row.workspaceId] : []))),
  ];
  const tenantRows =
    tenants.length > 0
      ? await db
          .selectFrom("tenant")
          .select(["id", "slug", "name"])
          .where("id", "in", tenants)
          .execute()
      : [];
  const workspaceRows =
    workspaces.length > 0
      ? await db
          .selectFrom("workspace")
          .select(["id", "slug"])
          .where("id", "in", workspaces)
          .execute()
      : [];
  const tenantBy = new Map(tenantRows.map((one) => [one.id, one]));
  const workspaceBy = new Map(workspaceRows.map((one) => [one.id, one]));
  return rows.map((row) => ({
    at: row.at.toISOString(),
    ...(row.tenantId
      ? {
          tenant: tenantBy.get(row.tenantId) ?? {
            id: row.tenantId,
            slug: "gone",
            name: "Gone",
          },
        }
      : {}),
    ...(row.workspaceId !== undefined
      ? {
          workspace:
            row.workspaceId === null
              ? null
              : (workspaceBy.get(row.workspaceId) ?? { id: row.workspaceId, slug: "gone" }),
        }
      : {}),
    values: row.values,
  }));
}
