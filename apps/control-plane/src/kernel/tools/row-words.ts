/**
 * A row named by its ID, said as people know it (POLISH-013, #270): a run's or a flow's input that
 * names a row (`x-row-of` in its schema) shows the row's display value, "line Gastrointestinal
 * diet, canine, 27.5 lb bag", not "line 01a235a7-…". One piece for the sentence of a card
 * (`describe`) and the details it lists (the conversation's `inputs`). The row is read as the
 * caller reads it: with their data:read on its table, through its row policy. A row that is not
 * found, or that they may not read, keeps its ID. Nothing the caller may not see is added.
 */
import { rowTableOf } from "@volvel/manifest";
import { displayColumn } from "../data/query/inputs.js";
import { workspaceCatalog } from "../data/query/widget.js";
import { describeTable, findRows, scopeFor, withData } from "../data/rows.js";
import type { Kernel } from "../kernel.js";
import { UUID } from "../pages/locate.js";
import type { Caller } from "./workspace-tools.js";

/** The most rows read for one table at once. */
const ROWS_MAX = 50;

type Schema = Record<string, unknown>;
const isObject = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The value with each row ID the schema names replaced by what `say` returns for it, if anything. */
function mapRows(
  schema: unknown,
  value: unknown,
  say: (table: string, id: string) => string | undefined,
): unknown {
  if (!isObject(schema)) return value;
  const table = rowTableOf(schema);
  if (typeof value === "string") {
    return table && UUID.test(value) ? (say(table, value) ?? value) : value;
  }
  if (Array.isArray(value)) return value.map((one) => mapRows(schema.items, one, say));
  if (isObject(value)) {
    const properties = isObject(schema.properties) ? schema.properties : {};
    return Object.fromEntries(
      Object.entries(value).map(([key, one]) => [key, mapRows(properties[key], one, say)]),
    );
  }
  return value;
}

/** Whether the schema could name a row at all, to skip every lookup when it cannot. */
const namesRows = (schema: unknown): boolean =>
  Array.isArray(schema)
    ? schema.some(namesRows)
    : isObject(schema) &&
      (rowTableOf(schema) !== undefined || Object.values(schema).some(namesRows));

/**
 * The input with each row it names by ID shown by the row's display value, as the caller may read
 * it, and its ID: "Hartley's (01J…)". The input itself is not changed.
 */
export async function rowsInWords(
  kernel: Kernel,
  ctx: Caller,
  workspace: { id: string; tenantId: string },
  schema: unknown,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!namesRows(schema)) return input;
  const wanted = new Map<string, Set<string>>();
  const root = { type: "object", properties: isObject(schema) ? schema.properties : undefined };
  mapRows(root, input, (table, id) => {
    wanted.set(table, (wanted.get(table) ?? new Set()).add(id));
    return undefined;
  });
  if (wanted.size === 0) return input;

  const names = new Map<string, string>();
  const catalog = await workspaceCatalog(kernel, workspace.tenantId, workspace.id);
  for (const [table, ids] of wanted) {
    try {
      const known = catalog.tables.get(table);
      if (!known) continue;
      const where = {
        tenantId: workspace.tenantId,
        workspaceId: workspace.id,
        resourceId: known.resourceId ?? undefined,
      };
      if (!(await ctx.allowed("data:read", where))) continue;
      const owner = (await kernel.data.forTenant(workspace.tenantId)).owner;
      const described = await describeTable(owner, workspace.id, table);
      const display = displayColumn(described);
      if (!display) continue;
      const scope = await scopeFor(
        kernel,
        workspace.tenantId,
        ctx.principal,
        await ctx.allowed("data_all:read", where),
      );
      const chosen = [...ids].slice(0, ROWS_MAX);
      const read = await withData(
        kernel,
        { tenantId: workspace.tenantId, workspaceId: workspace.id },
        scope,
        (data) =>
          findRows(data, described, {
            filter: { column: "id", op: "in", value: chosen },
            limit: chosen.length,
          }),
      );
      for (const row of read.items) {
        const shown = row[display];
        if (shown === null || shown === undefined || shown === "") continue;
        names.set(
          `${table}:${String(row.id)}`,
          shown instanceof Date ? shown.toISOString() : String(shown),
        );
      }
    } catch {
      // A table that cannot be read now keeps its IDs: the card is still true.
    }
  }
  // The id stays beside the label: Do it runs with the id, and two rows may share a label.
  return mapRows(root, input, (table, id) => {
    const name = names.get(`${table}:${id}`);
    return name === undefined ? undefined : `${name} (${id})`;
  }) as Record<string, unknown>;
}
