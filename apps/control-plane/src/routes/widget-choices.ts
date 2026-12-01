import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import { displayColumn } from "../kernel/data/query/inputs.js";
import { workspaceCatalog } from "../kernel/data/query/widget.js";
import { describeTable, findRows, scopeFor, withData } from "../kernel/data/rows.js";
import { badRequest, forbiddenBecause, notFound } from "../kernel/errors.js";
import { access, guestLimit, type RequestContext } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { locatePage, UUID } from "../kernel/pages/locate.js";
import { Id } from "./shared.js";

/** The most choices one answer holds. */
const MAX_CHOICES = 50;
/** How many rows are looked through for a name that is not text (a number, a date), searched here. */
const SEARCHED_ROWS = 1000;

/**
 * What a field of a form may be set to (S9, Forms): for a reference column, the rows it may
 * point to, by their display name, as the caller may read that table; for an enum, its values.
 * Authorized as the widget data of the page is.
 */
export function widgetChoicesRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    app.get(
      "/tenants/:t/workspaces/:w/widget-choices",
      {
        config: {
          access: access.custom(
            "Needs `data:read` at the table the column belongs to, and the table's row policy applies. An app may call it for someone who is not signed in only where the table is open to anyone.",
          ),
          rateLimit: guestLimit,
        },
        schema: {
          summary: "What a column of a widget's table may be set to",
          description:
            "For a reference column: the rows it may point to, by display name, searched with " +
            "`search`, at most 50, read as the caller reads that table (its row policy applies). " +
            "For an enum column: its values. The table is the one the widget's data input reads, " +
            'or the page\'s record table for a `{ record: "this" }` source. Authorized as the ' +
            "widget data of the page is.",
          tags: ["apps", "dashboards"],
          params: Type.Object({ t: Id, w: Id }),
          querystring: Type.Object({
            of: Type.Union([Type.Literal("interface"), Type.Literal("dashboard")]),
            path: Type.String({ minLength: 1, maxLength: 255 }),
            page: Type.Optional(Type.String({ maxLength: 40 })),
            widget: Type.String({ minLength: 1, maxLength: 40 }),
            input: Type.String({ minLength: 1, maxLength: 40 }),
            column: Type.String({ minLength: 1, maxLength: 100 }),
            search: Type.Optional(Type.String({ maxLength: 200 })),
            record: Type.Optional(Type.String({ maxLength: 80 })),
            draft: Type.Optional(Type.String({ maxLength: 5 })),
            chosen: Type.Optional(
              Type.String({
                maxLength: 37 * MAX_CHOICES,
                description:
                  "For a reference column: the IDs of rows already chosen, separated by commas, " +
                  "at most 50. They are named in `named`, so a chosen row not among the 50 is " +
                  "shown by its name. A row the caller may not read is left out.",
              }),
            ),
          }),
          response: {
            200: Type.Object({
              choices: Type.Array(Type.Object({ value: Type.String(), label: Type.String() })),
              more: Type.Optional(
                Type.Literal(true, {
                  description: "There are more than 50: a search finds the others.",
                }),
              ),
              named: Type.Optional(
                Type.Array(Type.Object({ value: Type.String(), label: Type.String() }), {
                  description:
                    "The rows asked for by `chosen` that the caller may read, by display name.",
                }),
              ),
            }),
          },
        },
      },
      async ({ ctx, params, query }) => {
        if (query.record !== undefined && !UUID.test(query.record)) throw notFound("The record");
        const { at, widgets, recordTable } = await locatePage(
          kernel,
          ctx as RequestContext,
          params,
          query,
        );
        const widget = widgets.find((one) => one.id === query.widget);
        if (!widget) throw notFound("The widget");
        const input = widget.data?.[query.input];
        if (!input) throw notFound(`The data "${query.input}" of the widget`);
        const tableName =
          "visual" in input.source
            ? input.source.visual.table
            : "record" in input.source
              ? recordTable
              : undefined;
        if (!tableName)
          throw badRequest("This data is not a table's: it has no columns to choose.");

        const catalog = await workspaceCatalog(kernel, at.tenantId, at.workspaceId);
        const table = catalog.tables.get(tableName);
        const column = table?.columns.find(
          (one) => one.name === query.column && one.status === "active",
        );
        if (!table || !column) throw notFound("The column");
        const search = (query.search ?? "").trim();
        const chosen = [
          ...new Set(
            (query.chosen ?? "")
              .split(",")
              .map((one) => one.trim())
              .filter((one) => one !== ""),
          ),
        ];
        if (chosen.length > MAX_CHOICES || chosen.some((one) => !UUID.test(one))) {
          throw badRequest(`\`chosen\` takes up to ${MAX_CHOICES} row IDs, separated by commas.`);
        }

        if (!column.referenceTable) {
          const values = column.options?.values;
          if (!values || values.length === 0) {
            throw badRequest("This column offers no choices: it is not a reference or an enum.");
          }
          // An enum's values need no more than the right to read its table.
          const allowed = await ctx.allowed("data:read", {
            ...at,
            resourceId: table.resourceId ?? undefined,
          });
          if (!allowed)
            throw forbiddenBecause(
              `This needs the data:read permission on the table "${table.name}".`,
            );
          const found = values
            .map((one) => ({ value: one.value, label: one.label ?? one.value }))
            .filter(
              (one) =>
                search === "" ||
                one.label.toLowerCase().includes(search.toLowerCase()) ||
                one.value.toLowerCase().includes(search.toLowerCase()),
            );
          return {
            choices: found.slice(0, MAX_CHOICES),
            ...(found.length > MAX_CHOICES ? { more: true as const } : {}),
          };
        }

        // A reference: the rows of the table it points to, as the caller reads that table.
        const target = catalog.tables.get(column.referenceTable);
        if (!target) throw notFound("The table the column points to");
        const where = { ...at, resourceId: target.resourceId ?? undefined };
        if (!(await ctx.allowed("data:read", where))) {
          throw forbiddenBecause(
            `This needs the data:read permission on the table "${target.name}".`,
          );
        }
        const owner = (await kernel.data.forTenant(at.tenantId)).owner;
        const described = await describeTable(owner, at.workspaceId, target.name);
        const display = displayColumn(described);
        if (!display) {
          throw badRequest(`The table "${target.name}" has no column that names its rows.`);
        }
        const scope = await scopeFor(
          kernel,
          at.tenantId,
          ctx.principal,
          await ctx.allowed("data_all:read", where),
        );
        // Text is searched by the database. Any other kind of name (a number, a date) is not
        // text, so it is searched as it is written, over the first rows in its order.
        const text = described.columns.find((one) => one.name === display)?.type === "text";
        // A name that is not text is searched here, over the first rows in its order.
        const scanned = search !== "" && !text;
        const read = await withData(kernel, at.tenantId, scope, (data) =>
          findRows(data, described, {
            ...(search !== "" && text
              ? { filter: { column: display, op: "contains", value: search } }
              : {}),
            sort: [display],
            // One more than is given, to know there are others.
            limit: scanned ? SEARCHED_ROWS : MAX_CHOICES + 1,
          }),
        );
        const wanted = search.toLowerCase();
        const found = read.items
          .filter((row) => row[display] !== null && row[display] !== undefined)
          .map((row) => ({ value: String(row.id), label: String(row[display]) }))
          .filter((one) => text || one.label.toLowerCase().includes(wanted));
        const more =
          found.length > MAX_CHOICES ||
          (scanned ? read.items.length === SEARCHED_ROWS : read.items.length > MAX_CHOICES);
        // The rows already chosen, by name, read under the same rules: one the caller may not
        // read is left out, and the field says so in words.
        const named =
          chosen.length === 0
            ? undefined
            : (
                await withData(kernel, at.tenantId, scope, (data) =>
                  findRows(data, described, {
                    filter: { column: "id", op: "in", value: chosen },
                    limit: chosen.length,
                  }),
                )
              ).items.map((row) => ({
                value: String(row.id),
                label:
                  row[display] === null || row[display] === undefined
                    ? String(row.id)
                    : String(row[display]),
              }));
        return {
          choices: found.slice(0, MAX_CHOICES),
          ...(more ? { more: true as const } : {}),
          ...(named ? { named } : {}),
        };
      },
    );
  };
}
