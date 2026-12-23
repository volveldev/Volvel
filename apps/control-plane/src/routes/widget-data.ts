import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { DataInput, FilterBinding } from "@volvel/manifest";
import {
  type ColumnFilter,
  choiceWords,
  columnFiltersProblem,
  type FormatColumn,
  filterFormats,
} from "@volvel/widgets";
import { Type } from "typebox";
import { resolveFilters } from "../kernel/data/query/filters.js";
import { readWidget } from "../kernel/data/query/inputs.js";
import { runQuery } from "../kernel/data/query/run.js";
import type { ExtraCondition } from "../kernel/data/query/visual.js";
import { conditionsFor, workspaceCatalog, writeVisual } from "../kernel/data/query/widget.js";
import { scopeFor } from "../kernel/data/rows.js";
import { badRequest, forbiddenBecause, notFound } from "../kernel/errors.js";
import { access, guestLimit, type RequestContext } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { locatePage, UUID, widgetGone } from "../kernel/pages/locate.js";
import { isTimeZone, todayIn } from "../kernel/zones.js";
import { AnyObject, Id, PageAsked } from "./shared.js";

/** The most values a choice filter offers. */
const MAX_OPTIONS = 200;

/**
 * What one widget of a page shows (S9, Reading data). The browser names the widget and sets
 * the page's filters; the server reads the page as it is stored, compiles each data input of
 * the widget, and runs it for whoever is looking, under each table's row policy.
 */
export function widgetDataRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const locate = (
      ctx: RequestContext,
      params: { t: string; w: string },
      query: {
        of: "interface" | "dashboard";
        path: string;
        page?: string | undefined;
        draft?: string | undefined;
      },
    ) => locatePage(kernel, ctx, params, query);

    app.get(
      "/tenants/:t/workspaces/:w/widget-data",
      {
        config: {
          access: access.custom(
            "Needs what the page needs to be opened, and `data:read` at each table a widget reads, with the row policy applied. An app may call it for someone who is not signed in only where the page and its tables are open to anyone.",
          ),
          rateLimit: guestLimit,
        },
        schema: {
          summary: "What one widget of an interface or a dashboard shows",
          description:
            "Reads the widget's data inputs from the page as it is stored, with the page's " +
            "filters as `filters` sets them, and answers each input as rows, a summary (breakdowns " +
            "and values) or a record. Whoever asks needs `data:read` on each table, and is given " +
            "the rows each table's policy gives them: two people looking at one page may see " +
            "different rows. For an interface: `app:read` on an app that serves it, or " +
            "`interface:read`. For a dashboard: `dashboard:read`, and for a member's own, that " +
            "it is theirs or shared with them. `draft=1` reads the draft of a resource, for " +
            "someone who may edit it, in a dev workspace.",
          tags: ["apps", "dashboards"],
          params: Type.Object({ t: Id, w: Id }),
          querystring: Type.Object({
            of: Type.Union([Type.Literal("interface"), Type.Literal("dashboard")]),
            path: Type.String({
              minLength: 1,
              maxLength: 255,
              description: "An interface's path, or a dashboard's ID or path.",
            }),
            page: Type.Optional(
              Type.String({ maxLength: 40, description: "An interface's page, by its ID." }),
            ),
            widget: Type.String({ minLength: 1, maxLength: 40 }),
            filters: Type.Optional(
              Type.String({
                maxLength: 4000,
                description:
                  'The page\'s filters by name, as JSON. A date range is a name (`"last_30_days"`) or {"from":"2026-01-01","to":"2026-01-31"}, with both days included. `null` narrows nothing; a filter left out takes its default.',
              }),
            ),
            input: Type.Optional(
              Type.String({ maxLength: 41, description: "Read only this data input, to page it." }),
            ),
            size: Type.Optional(
              Type.Integer({
                minimum: 1,
                maximum: 1000,
                description:
                  "With `input`: how many rows to read, in place of the widget's own page size.",
              }),
            ),
            sort: Type.Optional(
              Type.String({
                minLength: 1,
                maxLength: 80,
                description:
                  "A rows input of a table in the order of this column (`-name` for descending), over all its rows.",
              }),
            ),
            filter: Type.Optional(
              Type.String({
                maxLength: 4000,
                description:
                  'A rows input of a table narrowed by its reader\'s filters by column, as a JSON list, over every row the page\'s filters leave: `[{"column":"client","op":"contains","value":"eva"}]`. `op` is `contains`, `in` (a list), `gte`, `lte` (a number or a day) or `between` (`[from, to]`, both included). The count with the first page is of the rows they leave.',
              }),
            ),
            zone: Type.Optional(
              Type.String({
                minLength: 1,
                maxLength: 64,
                description:
                  "The reader's time zone, such as Europe/Berlin: which day a time is on, for rows a list or a table groups by day, week or month. UTC when left out.",
              }),
            ),
            cursor: Type.Optional(
              Type.String({
                maxLength: 200,
                description: "A rows input's `next`, for the page after.",
              }),
            ),
            record: Type.Optional(
              Type.String({
                maxLength: 80,
                description:
                  'The record the page is open on, by its ID: it feeds a `{ record: "this" }` source and the `{ record: column }` values of a query\'s conditions. It is read as the caller reads the table.',
              }),
            ),
            behind: Type.Optional(
              Type.String({
                maxLength: 2000,
                description:
                  'With `input`: for a summary of a table, the rows behind one group, as JSON by the group\'s name, e.g. {"team":"finance"}. The rows are read with the same filters and the page\'s filters, and answered as a `rows` input.',
              }),
            ),
            chosen: Type.Optional(
              Type.String({
                maxLength: 4000,
                description:
                  'The rows chosen in the page\'s tables and lists, as JSON by widget ID: {"list":"<record id>"}. It feeds a `{ selected: "<widget id>" }` source, read as the caller reads that table; with none chosen the input is empty and says "Choose a row in <Table>".',
              }),
            ),
            draft: Type.Optional(Type.String({ maxLength: 5 })),
          }),
          response: {
            200: Type.Object({ inputs: Type.Record(Type.String(), AnyObject) }),
          },
        },
      },
      async (request) => {
        const { ctx, params, query } = request;
        if (query.cursor !== undefined && query.input === undefined) {
          throw badRequest("A cursor pages one data input: say which with `input`.");
        }
        if (query.zone !== undefined && !isTimeZone(query.zone)) {
          throw badRequest(`${query.zone} is not a time zone.`);
        }
        let given: unknown;
        if (query.filters !== undefined) {
          try {
            given = JSON.parse(query.filters);
          } catch {
            throw badRequest("The filters must be JSON.");
          }
        }
        let columnFilters: ColumnFilter[] | undefined;
        if (query.filter !== undefined) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(query.filter);
          } catch {
            throw badRequest("`filter` must be JSON.");
          }
          const problem = columnFiltersProblem(parsed);
          if (problem) throw badRequest(`\`filter\`: ${problem}.`);
          columnFilters = parsed as ColumnFilter[];
        }
        let behind: Record<string, unknown> | undefined;
        if (query.behind !== undefined) {
          if (query.input === undefined) {
            throw badRequest(
              "The rows behind a group are of one data input: say which with `input`.",
            );
          }
          try {
            const parsed: unknown = JSON.parse(query.behind);
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw 0;
            behind = parsed as Record<string, unknown>;
          } catch {
            throw badRequest("`behind` must be a JSON object, by the groups' names.");
          }
        }
        if (query.record !== undefined && !UUID.test(query.record)) throw notFound("The record");
        let chosen: Record<string, string> | undefined;
        if (query.chosen !== undefined) {
          try {
            const parsed: unknown = JSON.parse(query.chosen);
            if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw 0;
            chosen = Object.fromEntries(
              Object.entries(parsed).filter(
                (pair): pair is [string, string] => typeof pair[1] === "string",
              ),
            );
          } catch {
            throw badRequest("`chosen` must be a JSON object, by the widgets' IDs.");
          }
        }
        const { at, surface, filters, widgets, follow, recordTable } = await locate(
          ctx,
          params,
          query,
        );

        const widget = widgets.find((one) => one.id === query.widget);
        if (!widget) throw widgetGone();
        const values = resolveFilters(filters, given, todayIn(query.zone));
        const inputs = await readWidget(kernel, {
          ...at,
          ctx: ctx as RequestContext,
          surface,
          widget,
          filters,
          values,
          ...(query.input !== undefined
            ? { only: { input: query.input, cursor: query.cursor } }
            : {}),
          ...(follow ? { follow } : {}),
          ...(recordTable !== undefined ? { recordTable } : {}),
          ...(query.record !== undefined ? { record: query.record } : {}),
          ...(behind ? { behind } : {}),
          ...(chosen ? { chosen } : {}),
          ...(query.sort !== undefined ? { sort: query.sort } : {}),
          ...(columnFilters && columnFilters.length > 0 ? { columnFilters } : {}),
          ...(query.zone !== undefined ? { zone: query.zone } : {}),
          ...(query.size !== undefined && query.input !== undefined ? { size: query.size } : {}),
          ...(query.draft === "1" || query.draft === "true" ? { draft: true } : {}),
          widgets,
        });
        return { inputs: inputs as unknown as Record<string, Record<string, unknown>> };
      },
    );

    app.get(
      "/tenants/:t/workspaces/:w/filter-formats",
      {
        config: {
          access: access.custom(
            "Needs what the widget data of the page needs. A format that a widget of the page gives is returned. What the definition of a table says of its columns is used only where the caller may read that table (`data:read`).",
          ),
          rateLimit: guestLimit,
        },
        schema: {
          summary: "How the number filters of a page are typed",
          description:
            "For each filter of type `number`, by its name: how the columns it narrows are shown, " +
            "from a widget's own format or from what the table's definition says, such as money " +
            "kept in cents. The filter's value is always the number the column keeps: 10000 for " +
            "$100.00, 0.25 for 25%. A filter is left out when it is a plain number, when its " +
            "columns are kept in different ways, or when it fills a query's parameter. A column of " +
            "a table that the caller may not read is not looked at. " +
            "Authorized as the widget data of the page is.",
          tags: ["apps", "dashboards"],
          params: Type.Object({ t: Id, w: Id }),
          querystring: Type.Object(PageAsked),
          response: { 200: Type.Object({ formats: Type.Record(Type.String(), AnyObject) }) },
        },
      },
      async ({ ctx, params, query }) => {
        const { at, filters, widgets } = await locate(ctx, params, query);
        if (!filters.some((one) => one.type === "number")) return { formats: {} };
        const catalog = await workspaceCatalog(kernel, at.tenantId, at.workspaceId);
        // The tables the page reads and the ones their rows point to, as far as the caller may.
        const read = new Set(
          widgets
            .flatMap((widget) => Object.values(widget.data ?? {}))
            .flatMap((input) => ("visual" in input.source ? [input.source.visual.table] : []))
            .flatMap((path) => [
              path,
              ...(catalog.tables.get(path)?.columns ?? []).flatMap(
                (one) => one.referenceTable ?? [],
              ),
            ]),
        );
        const readable = new Set<string>();
        const refused = new Set<string>();
        for (const path of read) {
          const resourceId = catalog.tables.get(path)?.resourceId ?? undefined;
          const may = await ctx.allowed("data:read", { ...at, resourceId });
          (may ? readable : refused).add(path);
        }
        const columnOf = (path: string, name: string): FormatColumn | null | undefined => {
          if (refused.has(path)) return null;
          if (!readable.has(path)) return undefined;
          const column = catalog.tables
            .get(path)
            ?.columns.find((one) => one.name === name && one.status === "active");
          if (!column) return undefined;
          return {
            type: column.type,
            description: catalog.described.get(path)?.get(name),
            references: column.referenceTable,
          };
        };
        const formats = filterFormats(widgets, filters, columnOf);
        return { formats: formats as unknown as Record<string, Record<string, unknown>> };
      },
    );

    app.get(
      "/tenants/:t/workspaces/:w/filter-options",
      {
        config: {
          access: access.custom(
            "Needs what the widget data of the page needs, and the values are read as the caller reads the table: `data:read` and its row policy.",
          ),
          rateLimit: guestLimit,
        },
        schema: {
          summary: "The values a choice filter of a page offers",
          description:
            "For a filter of type `choice` that names a table's column with `from` and lists " +
            "no `choices`: the column's distinct values, sorted, at most 200, read as the " +
            "caller reads the table (its row policy applies), each with how many rows hold it " +
            "in `counts`. An enum column gives its own values, in its own order, a value no " +
            "row holds counting 0. A reference column gives the rows it points to, each by the " +
            "value a link names it by (its table's unique key, or else its display), with its " +
            "display as the label, read as the caller reads both tables. With `filters`, the " +
            "values stay the same and the counts are of the rows the page's other filters " +
            "leave, as they narrow the page's inputs of this table. Authorized as the widget " +
            "data of the page is.",
          tags: ["apps", "dashboards"],
          params: Type.Object({ t: Id, w: Id }),
          querystring: Type.Object({
            ...PageAsked,
            filter: Type.String({ minLength: 1, maxLength: 60 }),
            filters: Type.Optional(
              Type.String({
                maxLength: 4000,
                description:
                  "The page's filters by name, as JSON, as `widget-data` takes them: the counts are of the rows the other filters leave. This filter's own value is not applied.",
              }),
            ),
            zone: Type.Optional(
              Type.String({
                minLength: 1,
                maxLength: 64,
                description:
                  "The reader's time zone, for a date range and the day a time falls on. UTC when left out.",
              }),
            ),
          }),
          response: {
            200: Type.Object({
              values: Type.Array(Type.String()),
              labels: Type.Optional(Type.Record(Type.String(), Type.String())),
              counts: Type.Optional(Type.Record(Type.String(), Type.Integer())),
            }),
          },
        },
      },
      async ({ ctx, params, query }) => {
        if (query.of === "interface" && query.page === undefined) {
          throw badRequest("An interface's filter is on a page: say which with `page`.");
        }
        if (query.zone !== undefined && !isTimeZone(query.zone)) {
          throw badRequest(`${query.zone} is not a time zone.`);
        }
        let given: unknown;
        if (query.filters !== undefined) {
          try {
            given = JSON.parse(query.filters);
          } catch {
            throw badRequest("The filters must be JSON.");
          }
        }
        const { at, filters, widgets } = await locate(ctx, params, query);
        const filter = filters.find((one) => one.name === query.filter);
        if (!filter) throw notFound("The filter");
        if (filter.type !== "choice" || !filter.from) {
          throw badRequest("This filter does not offer the values of a column.");
        }
        const catalog = await workspaceCatalog(kernel, at.tenantId, at.workspaceId);
        const table = catalog.tables.get(filter.from.table);
        const column = table?.columns.find(
          (one) => one.name === filter.from?.column && one.status === "active",
        );
        if (!table || !column) throw notFound("The column the filter offers");
        const allowed = await ctx.allowed("data:read", {
          ...at,
          resourceId: table.resourceId ?? undefined,
        });
        if (!allowed) {
          throw forbiddenBecause(
            `This needs the data:read permission on the table "${table.name}".`,
          );
        }
        // The page's other filters, as they are set now, narrow the counts the way they narrow
        // the page's own reads of this table: through the bindings of the inputs that read it
        // and are narrowed by this filter. This filter's own value is left out, so every choice
        // keeps the count it would have if it were the one chosen.
        const others: FilterBinding[] = [];
        const joined = new Set<string>();
        for (const widget of widgets) {
          for (const input of Object.values(widget.data ?? {})) {
            if (!("visual" in input.source) || input.source.visual.table !== table.name) continue;
            const bindings = input.filters ?? [];
            if (!bindings.some((one) => one.filter === filter.name)) continue;
            for (const via of input.source.visual.joins ?? []) joined.add(via);
            for (const binding of bindings) {
              if (binding.filter === filter.name) continue;
              const same = JSON.stringify(binding);
              if (!others.some((one) => JSON.stringify(one) === same)) others.push(binding);
            }
          }
        }
        const { [filter.name]: _own, ...values } = resolveFilters(
          filters,
          given,
          todayIn(query.zone),
        );
        const narrowing = conditionsFor(
          { source: { visual: { table: table.name } }, filters: others } as DataInput,
          new Map(filters.map((one) => [one.name, one])),
          values,
        );
        const scope = await scopeFor(
          kernel,
          at.tenantId,
          ctx.principal,
          await ctx.allowed("data_all:read", {
            ...at,
            resourceId: table.resourceId ?? undefined,
          }),
        );
        const mayRead = async (read: { name: string; resourceId?: string | null }) => {
          if (read.name === table.name) return;
          const may = await ctx.allowed("data:read", {
            ...at,
            resourceId: read.resourceId ?? undefined,
          });
          if (!may) {
            throw forbiddenBecause(
              `This needs the data:read permission on the table "${read.name}".`,
            );
          }
        };
        /** The table's rows by `groupBy`, each group with how many rows it has, as the caller reads them. */
        const grouped = async (
          groupBy: string[],
          sortBy: string,
          extra: ExtraCondition[],
          joins: string[],
        ) => {
          const written = writeVisual(
            {
              table: table.name,
              ...(joins.length > 0 ? { joins } : {}),
              groupBy: groupBy.map((one) => ({ column: one })),
              measures: [{ fn: "count", as: "rows" }],
              sort: [{ by: sortBy }],
              limit: MAX_OPTIONS,
            },
            catalog.visual,
            [{ column: groupBy[0] as string, op: "not_null" }, ...extra],
            "/filter",
            undefined,
            query.zone,
          );
          return (
            await runQuery(kernel, {
              ...at,
              scope,
              text: written.sql,
              parameters: written.parameters,
              limit: MAX_OPTIONS,
              mayRead,
            })
          ).rows;
        };
        /** How many rows each value has with the other filters applied: read only when one is set. */
        const narrowed = async (
          column: string,
          joins: string[],
        ): Promise<Map<string, number> | undefined> => {
          if (narrowing.length === 0) return undefined;
          const rows = await grouped([column], column, narrowing, [
            ...new Set([...joins, ...joined]),
          ]);
          const counts = new Map<string, number>();
          for (const [value, count] of rows) {
            if (value === null || value === undefined) continue;
            const text = String(value);
            counts.set(text, (counts.get(text) ?? 0) + Number(count ?? 0));
          }
          return counts;
        };

        const enumValues = column.options?.values;
        if (enumValues && enumValues.length > 0) {
          const named = enumValues.slice(0, MAX_OPTIONS);
          // A choice is offered in its own words ("Paid"), as the table's chips say it.
          const labels = Object.fromEntries(
            named.flatMap((one) => {
              const words = choiceWords({ values: named }, one.value);
              return words !== one.value ? [[one.value, words]] : [];
            }),
          );
          // Every value the enum has is offered, in its own order: one no row holds counts 0.
          const counted =
            (await narrowed(column.name, [])) ??
            new Map(
              (await grouped([column.name], column.name, [], [])).map(([value, count]) => [
                String(value),
                Number(count ?? 0),
              ]),
            );
          return {
            values: named.map((one) => one.value),
            ...(Object.keys(labels).length > 0 ? { labels } : {}),
            counts: Object.fromEntries(
              named.map((one) => [one.value, counted.get(one.value) ?? 0]),
            ),
          };
        }
        // A reference offers the rows it points to: each by the value a link names it by, its
        // display as the label, and how many rows point to it. They are read through the other
        // table's view, so a row the reader's rules hide there is not offered.
        const pointsTo = column.referenceTable;
        const other = pointsTo ? catalog.visual.get(pointsTo) : undefined;
        const through = other?.key && other.display ? other : undefined;
        const key = through ? `${column.name}.${through.key}` : column.name;
        const shown = through ? `${column.name}.${through.display}` : column.name;
        // A table named by its display has one column to read for both, as a plain column has.
        const same = key === shown;
        const joins = through ? [column.name] : [];
        // The choices are the same whatever else is set, so the list does not shift under the
        // reader: only their counts follow the other filters.
        const rows = await grouped(same ? [key] : [key, shown], shown, [], joins);
        const offered: string[] = [];
        const labels: Record<string, string> = {};
        const counts: Record<string, number> = {};
        for (const row of rows) {
          const [value, label, count] = same ? [row[0], row[0], row[1]] : row;
          if (value === null || value === undefined || value === "") continue;
          const text = String(value);
          // A display that is not unique names each of its rows: they are one choice.
          if (!(text in counts)) offered.push(text);
          counts[text] = (counts[text] ?? 0) + Number(count ?? 0);
          if (label !== null && label !== undefined && String(label) !== text)
            labels[text] = String(label);
        }
        const now = await narrowed(key, joins);
        if (now) for (const text of offered) counts[text] = now.get(text) ?? 0;
        return {
          values: offered,
          ...(Object.keys(labels).length > 0 ? { labels } : {}),
          counts,
        };
      },
    );
  };
}
