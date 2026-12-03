/**
 * The assistant's tools that read the workspace (#264, decision 0010, 1 and 5): its resources,
 * tables and rows, runs and flow runs. Each is a read, so it runs at once, and each reads as the
 * person, through the code the API route reads with: the same permission checks, the same row
 * rules, the same masking. Masking is always on, the person's own runs included, because what a
 * tool returns is sent to a provider. Every answer is bounded, and every refusal says in words
 * what the person lacks.
 *
 * Approvals, health and figures come from the shared list of #265, as MCP has them.
 */
import type { JSONValue } from "@volvel/assistant";
import { platformKinds, renderResourceFiles } from "@volvel/manifest";
import { resourceManifest } from "../authoring.js";
import { enterTable, pointedFor, type TableReader, tableDetail, tableList } from "../data/enter.js";
import {
  aggregateQueryFrom,
  aggregateRows,
  findRows,
  type Row,
  type RowTarget,
  withData,
} from "../data/rows.js";
import { badRequest, forbiddenBecause, HttpError, notFound } from "../errors.js";
import { redact } from "../execution/redact.js";
import { listRuns, readableRun, runLogLines, shownPayloads } from "../execution/run-view.js";
import { flowRunDetail, listFlowRuns } from "../flows/run-view.js";
import { draftManifest } from "../git.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { resolveResource, resourcesOf } from "../resolve.js";
import { sayAssistantIn } from "./presence.js";
import type { AssistantTool, Caller, ToolSource } from "./tools.js";

/** The most any one tool's answer may be, as JSON: 100 KB (#261). */
export const ANSWER_MAX_BYTES = 100 * 1024;
/** The most of a resource's files that is sent. */
export const RESOURCE_MAX_BYTES = 60 * 1024;
/** The most rows one call reads, and how many it reads when not told. */
export const ROWS_MAX = 50;
export const ROWS_DEFAULT = 20;
/** The most resources, tables, runs and flow runs one list gives. */
export const LIST_MAX = 200;
export const RUNS_MAX = 50;
/** The most of a run's log that is sent: its last lines. */
export const LOG_LINES = 200;
/** The most groups `count_rows` answers, as the totals route does by default. */
export const GROUPS_MAX = 200;

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");

/** Cut to `max` bytes of UTF-8, never inside a character. */
function cutText(text: string, max: number): { text: string; cut: boolean } {
  const all = Buffer.from(text, "utf8");
  if (all.length <= max) return { text, cut: false };
  return { text: all.subarray(0, max).toString("utf8").replace(/�+$/, ""), cut: true };
}

/**
 * A value as it is sent: itself, or, when larger than `max` as JSON, the start of its JSON and a
 * note saying it was cut.
 */
export function bounded(value: unknown, max: number): unknown {
  if (bytes(value) <= max) return value;
  const { text } = cutText(JSON.stringify(value), max);
  return {
    cut: `This is larger than ${Math.round(max / 1024)} KB as JSON, and only its start is here.`,
    start: text,
  };
}

/**
 * An answer with a list, within `ANSWER_MAX_BYTES`: items are left off its end until it fits, and
 * `more` and a note say so.
 */
function fitList<T extends Record<string, unknown>>(answer: T, key: keyof T & string): T {
  if (bytes(answer) <= ANSWER_MAX_BYTES) return answer;
  const items = [...(answer[key] as unknown[])];
  let fitted: T = answer;
  while (items.length > 0) {
    items.pop();
    fitted = {
      ...answer,
      [key]: items,
      more: true,
      cut: `Only the first ${items.length} fit in ${ANSWER_MAX_BYTES / 1024} KB. Ask for fewer, or narrow it down.`,
    };
    if (bytes(fitted) <= ANSWER_MAX_BYTES) return fitted;
  }
  return fitted;
}

/** The permission a refusal names, when it is the plain "This needs the … permission." */
const neededPermission = (error: unknown): string | undefined =>
  error instanceof HttpError && error.statusCode === 403
    ? /^This needs the (\S+) permission\.$/.exec(error.message)?.[1]
    : undefined;

/**
 * Runs `read`, and says a plain refusal in the reader's words (POLISH-009): what they may not do,
 * and the permission it needs. A refusal with its own sentence is kept as it is.
 */
async function sayingWhy<T>(
  words: (permission: string) => string,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const permission = neededPermission(error);
    if (permission) throw forbiddenBecause(words(permission));
    throw error;
  }
}

const WORKSPACE_PROPERTY = {
  type: "string",
  minLength: 1,
  maxLength: 100,
  description:
    "The workspace's slug, to read another workspace of the tenant than the one the person is in.",
} as const;
// A provider is not told of `workspace` in each schema (`unsaid`): the system text says it once.

const object = (
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> => ({
  type: "object",
  properties: { ...properties, workspace: WORKSPACE_PROPERTY },
  ...(required.length > 0 ? { required } : {}),
  additionalProperties: false,
});

const FILTER_SCHEMA = {
  description:
    'A filter, as the rows API takes it: `{ "column": "status", "op": "eq", "value": "open" }`, or `{ "and": [...] }` / `{ "or": [...] }` of such, at most 50 conditions. `op` is one of eq, ne, gt, gte, lt, lte, in, not_in, contains, not_contains, starts_with, is_null, has. A reference column takes the ID, key or display of the row it points to.',
  type: "object",
};

const string = (value: unknown) => (typeof value === "string" ? value : undefined);
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : undefined;

/** A time the model gave, as a date, or a refusal in words. */
function sinceOf(value: unknown): Date | undefined {
  if (value === undefined) return undefined;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw badRequest("`since` must be a date and time, such as 2026-12-01T00:00:00Z.");
  }
  return date;
}

/** An ID as the model gave it: one that is not an ID at all names nothing that is there. */
function idOf(id: string, what: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw notFound(`The ${what} \`${id}\``);
  }
  return id;
}

/** A table's row policy, in words: who sees which rows. */
export function policyWords(policy: Record<string, unknown>): string {
  if (policy.type === "owner") {
    return `owner: each person sees the rows they own (by \`${String(policy.column)}\`), unless they may read every row`;
  }
  if (policy.type === "rules") return "rules: the table's row rules decide who sees which rows";
  return "open: whoever may read the table sees every row";
}

/** How long a run took, in milliseconds, once it has started. */
const tookMs = (started: Date | null, finished: Date | null) =>
  started && finished ? finished.getTime() - started.getTime() : null;

/** The person's own `Caller`, as the shared code reads with it; `moved` is set on a rename. */
const readerOf = (caller: Caller): TableReader => ({
  principal: caller.principal,
  allowed: (permission, target) => caller.allowed(permission, target),
  authorize: (permission, target) => caller.authorize(permission, target),
  moved: undefined,
});

/** Who started runs, by name, for the people among them. */
async function startersOf(
  kernel: Kernel,
  rows: { started_by_type: string; started_by_id: string | null }[],
): Promise<(row: { started_by_type: string; started_by_id: string | null }) => string> {
  const ids = [
    ...new Set(
      rows.flatMap((row) =>
        row.started_by_type === "member" && row.started_by_id ? [row.started_by_id] : [],
      ),
    ),
  ];
  const names = new Map(
    ids.length === 0
      ? []
      : (
          await kernel.db
            .selectFrom("member")
            .select(["id", "name"])
            .where("id", "in", ids)
            .execute()
        ).map((one) => [one.id, one.name]),
  );
  return (row) => {
    if (row.started_by_type === "member" && row.started_by_id) {
      return names.get(row.started_by_id) ?? "a member";
    }
    return row.started_by_type === "system" ? "Volvel" : row.started_by_type.replace(/_/g, " ");
  };
}

/**
 * The reading tools, for a person in a tenant: in the workspace they are in, or one they name by
 * its slug. A tool whose permission the person lacks in the workspace they are in is not offered;
 * the rows and runs are, since a person may hold `data:read` on one table only, and may always
 * read the runs they started.
 */
export const readTools: ToolSource = async (kernel, caller, current, chat) => {
  const tenantId = current?.tenantId ?? chat?.tenantId;
  if (!tenantId) return [];

  /** The workspace a call reads: the one named, or the one the person is in. */
  const placeOf = async (input: Record<string, unknown>): Promise<WorkspaceRef> => {
    const slug = string(input.workspace);
    if (slug === undefined || slug === current?.slug) {
      if (current) return current;
      throw badRequest("The person has no workspace open. Name one with `workspace`, by its slug.");
    }
    const found = await kernel.db
      .selectFrom("workspace")
      .select(["id", "tenant_id", "slug"])
      .where("tenant_id", "=", tenantId)
      .where("slug", "=", slug)
      .executeTakeFirst();
    if (!found) throw notFound(`The workspace \`${slug}\``);
    return { id: found.id, tenantId: found.tenant_id, slug: found.slug };
  };
  const params = (workspace: WorkspaceRef) => ({ t: workspace.tenantId, w: workspace.id });
  const at = (workspace: WorkspaceRef) => ({
    tenantId: workspace.tenantId,
    workspaceId: workspace.id,
  });
  const offered = async (permission: string) =>
    !current || (await caller.allowed(permission, at(current)));
  const [resources, tables] = await Promise.all([offered("resource:read"), offered("table:read")]);

  // ------------------------------------------------------------------ resources

  function listResourcesTool(): AssistantTool {
    return {
      name: "list_resources",
      effect: "read",
      description: `Lists what is deployed in the workspace: scripts, flows, tables, apps, pages and the rest, each with its path, kind, title, whether the console or a repository manages it, and whether a draft is waiting to change it. Drafts of things not deployed yet are listed too. At most ${LIST_MAX}.`,
      inputSchema: object({
        kind: {
          type: "string",
          maxLength: 50,
          description: "Only this kind: script, flow, table, app, dashboard…",
        },
        query: {
          type: "string",
          maxLength: 100,
          description: "Only those whose path or title holds these letters, in any case.",
        },
      }),
      call: async (input) => {
        const workspace = await placeOf(input);
        await sayingWhy(
          (permission) =>
            `You may not see what is in \`${workspace.slug}\`: that needs \`${permission}\`.`,
          () => caller.authorize("resource:read", at(workspace)),
        );
        const kind = string(input.kind);
        const query = string(input.query)?.toLowerCase();
        const deployed = await resourcesOf(kernel.db, workspace.id, kind);
        const drafts = await kernel.db
          .selectFrom("resource_draft")
          .select(["key", "path", "kind", "title", "deleted"])
          .where("workspace_id", "=", workspace.id)
          .$if(kind !== undefined, (select) => select.where("kind", "=", kind as string))
          .execute();
        const draftOf = new Map(drafts.map((draft) => [draft.key, draft]));
        const keys = new Set(deployed.map((row) => row.key));
        const items = [
          ...deployed
            .filter((row) => !row.path.startsWith("core/"))
            .map((row) => {
              const draft = draftOf.get(row.key);
              return {
                path: row.path,
                kind: row.kind,
                ...(row.title ? { title: row.title } : {}),
                managedIn: row.ownership === "ui" ? "console" : "repository",
                draft: draft ? (draft.deleted ? "removes it" : "changes it") : "none",
              };
            }),
          ...drafts
            .filter((draft) => !keys.has(draft.key) && !draft.deleted)
            .map((draft) => ({
              path: draft.path,
              kind: draft.kind,
              ...(draft.title ? { title: draft.title } : {}),
              managedIn: "console",
              draft: "new: not deployed yet",
            })),
        ]
          .filter(
            (item) =>
              query === undefined ||
              item.path.toLowerCase().includes(query) ||
              (item.title ?? "").toLowerCase().includes(query),
          )
          .sort((a, b) => a.path.localeCompare(b.path));
        return fitList(
          {
            workspace: workspace.slug,
            resources: items.slice(0, LIST_MAX),
            ...(items.length > LIST_MAX ? { more: true } : {}),
          },
          "resources",
        ) as unknown as JSONValue;
      },
    };
  }

  function readResourceTool(): AssistantTool {
    return {
      name: "read_resource",
      effect: "read",
      description: `Reads one resource by its path: its definition as it is deployed, and its draft's when one is waiting, each as the files \`volvel pull\` writes (YAML, and a script's TypeScript). A path it had before a rename is followed, and the answer says its new path. Cut at ${RESOURCE_MAX_BYTES / 1024} KB.`,
      inputSchema: object(
        {
          path: {
            type: "string",
            minLength: 1,
            maxLength: 255,
            description: "The resource's path: `inventory/reorder`.",
          },
        },
        ["path"],
      ),
      call: async (input) => {
        const workspace = await placeOf(input);
        await sayingWhy(
          (permission) =>
            `You may not read the resources of \`${workspace.slug}\`: that needs \`${permission}\`.`,
          () => caller.authorize("resource:read", at(workspace)),
        );
        const asked = String(input.path);
        const found = await resolveResource(kernel.db, workspace.id, asked);
        const live = found?.resource;
        const draft = await kernel.db
          .selectFrom("resource_draft")
          .selectAll()
          .where("workspace_id", "=", workspace.id)
          .where((eb) => (live ? eb("key", "=", live.key) : eb("path", "=", asked)))
          .executeTakeFirst();
        if (!live && !draft) {
          throw new HttpError(
            404,
            "not_found",
            `There is nothing at \`${asked}\` in \`${workspace.slug}\`, deployed or drafted.`,
          );
        }
        // Whoever has its editor open sees that the assistant reads it.
        await sayAssistantIn(
          kernel,
          caller,
          chat,
          workspace,
          live?.path ?? draft?.path ?? asked,
          "reading",
        );
        const deployed = live ? resourceManifest(live, live.ownership) : undefined;
        let budget = RESOURCE_MAX_BYTES;
        let cut = false;
        const files = (manifest: Parameters<typeof renderResourceFiles>[0][number]) =>
          renderResourceFiles([manifest], platformKinds).map((file) => {
            const shown = cutText(file.content, Math.max(budget, 0));
            budget -= Buffer.byteLength(shown.text, "utf8");
            if (shown.cut) cut = true;
            return { file: file.path, content: shown.text };
          });
        return {
          workspace: workspace.slug,
          path: live?.path ?? draft?.path ?? asked,
          kind: live?.kind ?? draft?.kind ?? "",
          ...(found?.alias
            ? {
                moved: `It was renamed: \`${found.alias.path}\` is now \`${found.alias.now}\`. Use the new path.`,
              }
            : {}),
          ...(live
            ? {
                managedIn: live.ownership === "ui" ? "console" : "repository",
                deployed: deployed ? files(deployed) : [],
              }
            : { deployed: "Not deployed yet: there is only a draft." }),
          ...(draft
            ? {
                draft: draft.deleted
                  ? "A draft waits to remove it."
                  : files(draftManifest(draft, deployed)),
              }
            : {}),
          ...(cut
            ? {
                cut: `The files are longer than ${RESOURCE_MAX_BYTES / 1024} KB, and only their start is here.`,
              }
            : {}),
        } as unknown as JSONValue;
      },
    };
  }

  // ------------------------------------------------------------------ tables and rows

  function listTablesTool(): AssistantTool {
    return {
      name: "list_tables",
      effect: "read",
      description:
        "Lists the workspace's tables: each with its description, how many columns and rows it has, and the kind of its row policy (who sees which rows). Read one's columns with describe_table.",
      inputSchema: object({}),
      call: async (input) => {
        const workspace = await placeOf(input);
        await sayingWhy(
          (permission) =>
            `You may not see the tables of \`${workspace.slug}\`: that needs \`${permission}\`.`,
          () => caller.authorize("table:read", at(workspace)),
        );
        const items = (await tableList(kernel, params(workspace)))
          .filter((table) => table.status === "active")
          .map((table) => ({
            name: table.name,
            ...(table.description ? { description: table.description } : {}),
            columns: table.columnCount,
            rows: table.rowCount,
            policy: policyWords(table.policy),
          }));
        return fitList(
          {
            workspace: workspace.slug,
            tables: items.slice(0, LIST_MAX),
            ...(items.length > LIST_MAX ? { more: true } : {}),
          },
          "tables",
        ) as unknown as JSONValue;
      },
    };
  }

  function describeTableTool(): AssistantTool {
    return {
      name: "describe_table",
      effect: "read",
      description:
        "Describes one table: its columns with their types, which are required, the values an enum offers and the table a reference points to; the kind of its row policy; and how many rows it holds. Read it before filtering rows by a column.",
      inputSchema: object(
        {
          table: { type: "string", minLength: 1, maxLength: 255, description: "The table's name." },
        },
        ["table"],
      ),
      call: async (input) => {
        const workspace = await placeOf(input);
        const table = String(input.table);
        await sayingWhy(
          (permission) =>
            `You may not see the tables of \`${workspace.slug}\`: that needs \`${permission}\`.`,
          () => caller.authorize("table:read", at(workspace)),
        );
        const reader = readerOf(caller);
        const detail = await tableDetail(kernel, reader, params(workspace), table);
        // A table's draft is at its name: its definition's editor shows that the assistant reads it.
        await sayAssistantIn(
          kernel,
          caller,
          chat,
          workspace,
          (detail as { name?: string }).name ?? table,
          "reading",
        );
        const active = detail.columns.filter((column) => column.status === "active");
        const retired = detail.columns.filter((column) => column.status === "retired");
        return bounded(
          {
            workspace: workspace.slug,
            name: detail.name,
            ...(reader.moved
              ? {
                  moved: `It was renamed: \`${reader.moved.path}\` is now \`${reader.moved.now}\`.`,
                }
              : {}),
            ...(detail.description ? { description: detail.description } : {}),
            policy: policyWords(detail.policy),
            rows: detail.rowCount,
            ...(detail.display ? { display: detail.display } : {}),
            columns: active.map((column) => ({
              name: column.name,
              type: column.type,
              ...(column.description ? { description: column.description } : {}),
              ...(column.required ? { required: true } : {}),
              ...(column.unique ? { unique: true } : {}),
              ...(column.references ? { references: column.references } : {}),
              ...("values" in column && column.values
                ? { values: column.values.map((one) => one.value) }
                : {}),
            })),
            ...(retired.length > 0 ? { retiredColumns: retired.map((column) => column.name) } : {}),
          },
          ANSWER_MAX_BYTES,
        ) as JSONValue;
      },
    };
  }

  /** A table's rows as the person may read them, through the rows API's own entry. */
  const entered = async (workspace: WorkspaceRef, table: string, filter: unknown) => {
    const reader = readerOf(caller);
    const entry = await sayingWhy(
      (permission) => `You may not read rows of \`${table}\`: that needs \`${permission}\`.`,
      () => enterTable(kernel, reader, params(workspace), table, "read"),
    );
    const { pointed, scope } = await pointedFor(
      kernel,
      reader,
      params(workspace),
      entry.target,
      filter,
      entry.scope,
    );
    return { reader, target: entry.target, scope, pointed };
  };

  /** Rows as they are sent: secret-named cells masked, and a file named, never read. */
  const shownRows = async (workspace: WorkspaceRef, target: RowTarget, rows: Row[]) => {
    const fileColumns = target.columns.filter((column) => column.type === "file");
    const ids = [
      ...new Set(
        rows.flatMap((row) =>
          fileColumns.flatMap((column) =>
            typeof row[column.name] === "string" ? [row[column.name] as string] : [],
          ),
        ),
      ),
    ];
    const names = new Map(
      ids.length === 0
        ? []
        : (
            await kernel.db
              .selectFrom("file")
              .select(["id", "name"])
              .where("workspace_id", "=", workspace.id)
              .where("id", "in", ids)
              .execute()
          ).map((one) => [one.id, one.name]),
    );
    return rows.map((row) => {
      const shown: Row = { ...row };
      for (const column of fileColumns) {
        const id = row[column.name];
        if (typeof id === "string") shown[column.name] = { file: names.get(id) ?? "a file" };
      }
      return redact(shown) as Row;
    });
  };

  function readRowsTool(): AssistantTool {
    return {
      name: "read_rows",
      effect: "read",
      description: `Reads rows of a table, as the person sees them: their permissions and the table's row policy decide which rows. At most ${ROWS_MAX} rows, ${ROWS_DEFAULT} when not told; \`more\` says some were left out. Filter and pick columns to read only what is needed. To count or total rows ("how many…", "how much…"), use count_rows instead.`,
      inputSchema: object(
        {
          table: { type: "string", minLength: 1, maxLength: 255, description: "The table's name." },
          filter: FILTER_SCHEMA,
          sort: {
            type: "array",
            items: { type: "string", minLength: 1, maxLength: 100 },
            maxItems: 3,
            description: "Column names; a leading minus sorts that one downwards: `-created_at`.",
          },
          columns: {
            type: "array",
            items: { type: "string", minLength: 1, maxLength: 100 },
            maxItems: 50,
            description: "Only these columns. `id` is always given.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: ROWS_MAX,
            description: `How many rows, at most ${ROWS_MAX}. Default ${ROWS_DEFAULT}.`,
          },
        },
        ["table"],
      ),
      call: async (input) => {
        const workspace = await placeOf(input);
        const table = String(input.table);
        const limit = Math.min(Math.max(Number(input.limit ?? ROWS_DEFAULT), 1), ROWS_MAX);
        const { reader, target, scope, pointed } = await entered(workspace, table, input.filter);
        const columns = strings(input.columns);
        for (const name of columns ?? []) {
          if (!target.columns.some((column) => column.name === name)) {
            throw badRequest(`There is no column \`${name}\` in \`${target.name}\`.`);
          }
        }
        const found = await withData(kernel, workspace.tenantId, scope, (data) =>
          findRows(data, target, {
            ...(input.filter !== undefined ? { filter: input.filter } : {}),
            pointed,
            sort: strings(input.sort) ?? [],
            limit,
          }),
        );
        const picked = columns
          ? found.items.map((row) =>
              Object.fromEntries(
                Object.entries(row).filter(([name]) => name === "id" || columns.includes(name)),
              ),
            )
          : found.items;
        const more = found.nextOffset !== null || (found.nextAfter ?? null) !== null;
        return fitList(
          {
            workspace: workspace.slug,
            table: target.name,
            ...(reader.moved
              ? {
                  moved: `It was renamed: \`${reader.moved.path}\` is now \`${reader.moved.now}\`.`,
                }
              : {}),
            rows: await shownRows(workspace, target, picked),
            more,
            ...(more
              ? {
                  note: `There are more rows than these ${picked.length}. Narrow the filter, or count them with count_rows.`,
                }
              : {}),
          },
          "rows",
        ) as unknown as JSONValue;
      },
    };
  }

  function countRowsTool(): AssistantTool {
    return {
      name: "count_rows",
      effect: "read",
      description:
        'Counts and totals a table\'s rows without reading them: "how many open orders", "the total by month". The person\'s permissions and the table\'s row policy apply, so it counts the rows they may see. `groupBy` is up to three columns, a date or time gathered as `created_at:month` (day, week, month or year). `measures` is up to five of `count`, `count:column`, `sum:column`, `avg:column`, `min:column` and `max:column`; left out, rows are counted.',
      inputSchema: object(
        {
          table: { type: "string", minLength: 1, maxLength: 255, description: "The table's name." },
          filter: FILTER_SCHEMA,
          groupBy: {
            type: "array",
            items: { type: "string", minLength: 1, maxLength: 120 },
            maxItems: 3,
          },
          measures: {
            type: "array",
            items: { type: "string", minLength: 1, maxLength: 120 },
            maxItems: 5,
          },
        },
        ["table"],
      ),
      call: async (input) => {
        const workspace = await placeOf(input);
        const table = String(input.table);
        const { reader, target, scope, pointed } = await entered(workspace, table, input.filter);
        const asked = {
          ...aggregateQueryFrom({
            group: strings(input.groupBy),
            measure: strings(input.measures),
            filter: input.filter,
            limit: GROUPS_MAX,
          }),
          pointed,
        };
        const totals = await withData(kernel, workspace.tenantId, scope, (data) =>
          aggregateRows(data, target, asked),
        );
        return fitList(
          {
            workspace: workspace.slug,
            table: target.name,
            ...(reader.moved
              ? {
                  moved: `It was renamed: \`${reader.moved.path}\` is now \`${reader.moved.now}\`.`,
                }
              : {}),
            items: redact(totals.items) as unknown[],
            ...(totals.truncated ? { more: true } : {}),
          },
          "items",
        ) as unknown as JSONValue;
      },
    };
  }

  // ------------------------------------------------------------------ runs

  function listRunsTool(): AssistantTool {
    return {
      name: "list_runs",
      effect: "read",
      description: `Lists runs of scripts in the workspace, newest first: each with its status, when it started, how long it took and who started it. At most ${RUNS_MAX}. Someone who may not read every run is shown the runs they started. Read one, with its log, with read_run.`,
      inputSchema: object({
        script: {
          type: "string",
          maxLength: 255,
          description: "Only this script's runs, by its path.",
        },
        status: { enum: ["queued", "running", "succeeded", "failed", "cancelled"] },
        since: {
          type: "string",
          maxLength: 40,
          description: "Only runs started since this time: `2026-12-01T00:00:00Z`.",
        },
      }),
      call: async (input) => {
        const workspace = await placeOf(input);
        const { rows, own } = await listRuns(
          kernel,
          caller,
          params(workspace),
          {
            script: string(input.script),
            status: string(input.status) as "failed" | undefined,
            since: sinceOf(input.since),
            limit: RUNS_MAX,
          },
          { orOwn: true },
        );
        const who = await startersOf(kernel, rows);
        const shown = rows.slice(0, RUNS_MAX);
        return fitList(
          {
            workspace: workspace.slug,
            ...(own
              ? {
                  only: "You may not read every run here (that needs `run:read`), so these are the runs you started.",
                }
              : {}),
            runs: shown.map((row) => ({
              runId: row.id,
              script: row.script_path,
              status: row.status,
              createdAt: row.created_at.toISOString(),
              ...(row.started_at ? { startedAt: row.started_at.toISOString() } : {}),
              ...(tookMs(row.started_at, row.finished_at) !== null
                ? { tookMs: tookMs(row.started_at, row.finished_at) }
                : {}),
              startedBy: who(row),
              trigger: row.trigger_type,
            })),
            more: rows.length > RUNS_MAX,
          },
          "runs",
        ) as unknown as JSONValue;
      },
    };
  }

  function readRunTool(): AssistantTool {
    return {
      name: "read_run",
      effect: "read",
      description: `Reads one run of a script: its status, what it was given, what it gave or its error, and the last ${LOG_LINES} lines of its log. Secret values are always masked.`,
      inputSchema: object(
        { runId: { type: "string", minLength: 1, maxLength: 64, description: "The run's ID." } },
        ["runId"],
      ),
      call: async (input) => {
        const workspace = await placeOf(input);
        const id = String(input.runId);
        const { row } = await sayingWhy(
          (permission) => `You may not read the run \`${id}\`: that needs \`${permission}\`.`,
          () => readableRun(kernel, caller, { ...params(workspace), id: idOf(id, "run") }),
        );
        const shown = await shownPayloads(kernel, row);
        // The log needs what the logs route needs: `run:read`, at the workspace or the script.
        const mayLog = await caller.allowed("run:read", {
          ...at(workspace),
          ...(row.resource_id ? { resourceId: row.resource_id } : {}),
        });
        const log = mayLog
          ? await runLogLines(kernel, row, { limit: LOG_LINES, last: true })
          : undefined;
        const who = await startersOf(kernel, [row]);
        const answer = {
          workspace: workspace.slug,
          runId: row.id,
          script: row.script_path,
          status: row.status,
          attempt: row.attempt,
          createdAt: row.created_at.toISOString(),
          ...(row.started_at ? { startedAt: row.started_at.toISOString() } : {}),
          ...(row.finished_at ? { finishedAt: row.finished_at.toISOString() } : {}),
          startedBy: who(row),
          input: bounded(shown.input, 20 * 1024),
          ...(row.status === "succeeded" ? { output: bounded(shown.output, 20 * 1024) } : {}),
          ...(shown.error ? { error: shown.error.message } : {}),
          log: log
            ? log.items.map((line) => ({
                time: line.time,
                level: line.level,
                message: line.message,
                ...(Object.keys(line.fields).length > 0 ? { fields: line.fields } : {}),
              }))
            : "You may not read this run's log: that needs `run:read`.",
        };
        return (Array.isArray(answer.log)
          ? fitList(answer, "log")
          : answer) as unknown as JSONValue;
      },
    };
  }

  function listFlowRunsTool(): AssistantTool {
    return {
      name: "list_flow_runs",
      effect: "read",
      description: `Lists runs of flows in the workspace, newest first: each with its status, when it started, how long it took and who started it. At most ${RUNS_MAX}. Someone who may not read every flow run is shown the ones they started. Read one, step by step, with read_flow_run.`,
      inputSchema: object({
        flow: {
          type: "string",
          maxLength: 255,
          description: "Only this flow's runs, by its path.",
        },
        status: { enum: ["running", "succeeded", "failed", "cancelled"] },
        since: {
          type: "string",
          maxLength: 40,
          description: "Only flow runs started since this time: `2026-12-01T00:00:00Z`.",
        },
      }),
      call: async (input) => {
        const workspace = await placeOf(input);
        const { rows, own } = await listFlowRuns(
          kernel,
          caller,
          params(workspace),
          {
            flow: string(input.flow),
            status: string(input.status) as "failed" | undefined,
            since: sinceOf(input.since),
            limit: RUNS_MAX,
          },
          { orOwn: true },
        );
        const who = await startersOf(kernel, rows);
        const shown = rows.slice(0, RUNS_MAX);
        return fitList(
          {
            workspace: workspace.slug,
            ...(own
              ? {
                  only: "You may not read every flow run here (that needs `flow_run:read`), so these are the ones you started.",
                }
              : {}),
            flowRuns: shown.map((row) => ({
              flowRunId: row.id,
              flow: row.flow_path,
              status: row.status,
              state: row.state,
              startedAt: row.created_at.toISOString(),
              ...(tookMs(row.created_at, row.finished_at) !== null
                ? { tookMs: tookMs(row.created_at, row.finished_at) }
                : {}),
              startedBy: who(row),
              trigger: row.trigger_type,
            })),
            more: rows.length > RUNS_MAX,
          },
          "flowRuns",
        ) as unknown as JSONValue;
      },
    };
  }

  function readFlowRunTool(): AssistantTool {
    return {
      name: "read_flow_run",
      effect: "read",
      description:
        "Reads one flow run: its status, what it was given and gave, and each step's status and output, with the approval or the wait a step is held at. Secret values are always masked. Someone who may not read every flow run sees how their own ended, without its steps.",
      inputSchema: object(
        {
          flowRunId: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "The flow run's ID.",
          },
        },
        ["flowRunId"],
      ),
      call: async (input) => {
        const workspace = await placeOf(input);
        const id = String(input.flowRunId);
        const detail = await sayingWhy(
          (permission) => `You may not read the flow run \`${id}\`: that needs \`${permission}\`.`,
          () => flowRunDetail(kernel, caller, { ...params(workspace), id: idOf(id, "flow run") }),
        );
        const answer = {
          workspace: workspace.slug,
          flowRunId: detail.id,
          flow: detail.flow,
          status: detail.status,
          state: detail.state,
          startedAt: detail.createdAt,
          ...(detail.finishedAt ? { finishedAt: detail.finishedAt } : {}),
          ...(detail.error ? { error: detail.error.message } : {}),
          input: bounded(detail.input, 10 * 1024),
          ...(detail.status === "succeeded" ? { output: bounded(detail.output, 10 * 1024) } : {}),
          steps: detail.steps.map((step) => {
            const title = (step.detail as { title?: unknown }).title;
            const held =
              step.status === "waiting"
                ? typeof title === "string"
                  ? { waitsFor: `the approval "${title}"` }
                  : step.wakeAt
                    ? { waitsUntil: step.wakeAt }
                    : { waitsFor: "an event or a reply" }
                : {};
            return {
              node: step.node,
              ...(step.item ? { item: step.item } : {}),
              status: step.status,
              ...held,
              ...(step.output !== null && step.output !== undefined
                ? { output: bounded(step.output, 4 * 1024) }
                : {}),
              ...(step.error ? { error: step.error.message } : {}),
              ...(step.runId ? { runId: step.runId } : {}),
              ...(step.childFlowRunId ? { childFlowRunId: step.childFlowRunId } : {}),
            };
          }),
        };
        return fitList(answer, "steps") as unknown as JSONValue;
      },
    };
  }
  const tools: AssistantTool[] = [];
  if (resources) tools.push(listResourcesTool(), readResourceTool());
  if (tables) tools.push(listTablesTool(), describeTableTool());
  tools.push(readRowsTool(), countRowsTool());
  tools.push(listRunsTool(), readRunTool(), listFlowRunsTool(), readFlowRunTool());
  // Each takes `workspace`, which the system text says once for all of them (#370).
  return tools.map((tool) => ({ ...tool, unsaid: ["workspace"] }));
};
