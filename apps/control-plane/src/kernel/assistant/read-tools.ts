/**
 * The assistant's tools that read the workspace (#264, decision 0010, 1 and 5): its resources,
 * tables and rows, runs and flow runs. Each is a read, so it runs at once, and each reads as the
 * person, through the code the API route reads with: the same permission checks, the same row
 * rules, the same masking. Masking is always on, the person's own runs included, because what a
 * tool returns is sent to a provider. Every answer is bounded, and every refusal says in words
 * what the person lacks.
 *
 * The four table tools also read a data source's tables (#378), an external database bound to the
 * workspace, as the console's data-source browser reads them: under `data_source:read`, through
 * the egress guard, with the source's own time limit. Reads only, and never its address, user or
 * password.
 *
 * Approvals, health and figures come from the shared list of #265, as MCP has them.
 */
import { type JSONValue, leanSchema } from "@volvel/assistant";
import { isRelayed } from "@volvel/db";
import {
  type BundleManifest,
  FOLDER_KIND,
  folderFilePath,
  folderOfFilePath,
  PIPELINE_KIND,
  platformKinds,
  renderResourceFiles,
  sourceUser,
} from "@volvel/manifest";
import { resourceManifest } from "../authoring.js";
import { modelRunsOf } from "../data/derived-facts.js";
import { ROW_DIALECTS, readOnlyWords } from "../data/dialect.js";
import { enterTable, pointedFor, type TableReader, tableDetail, tableList } from "../data/enter.js";
import {
  aggregateQueryFrom,
  aggregateRows,
  findRows,
  type Row,
  type RowTarget,
  withData,
} from "../data/rows.js";
import { poolOf } from "../data/source-descriptions.js";
import {
  bindingReach,
  poolWords,
  readOnlyWords as workersOnlyWords,
} from "../data/source-reach.js";
import { openFindings } from "../data/source-versions.js";
import { onSource, type SourceConfig, sourceTable, sourceTables } from "../data/sources.js";
import { EgressRefused } from "../egress.js";
import { badRequest, forbiddenBecause, GuidedRefusal, HttpError, notFound } from "../errors.js";
import { redact } from "../execution/redact.js";
import { listRuns, readableRun, runLogLines, shownPayloads } from "../execution/run-view.js";
import { flowRunDetail, listFlowRuns } from "../flows/run-view.js";
import { placeOf as folderPlaceOf, folderTitles } from "../folders.js";
import { draftManifest } from "../git.js";
import type { WorkspaceRef } from "../http.js";
import type { Kernel } from "../kernel.js";
import { tableLineage } from "../models.js";
import { resolveResource, resourcesOf } from "../resolve.js";
import { startable } from "../tools/workspace-tools.js";
import { editorLink } from "./draft-tools.js";
import { sayAssistantIn } from "./presence.js";
import type { AssistantTool, Caller, ToolSource } from "./tools.js";

/** The most any one tool's answer may be, as JSON: 100 KB (#261). */
export const ANSWER_MAX_BYTES = 100 * 1024;
/** The most of a resource's files that is sent. */
export const RESOURCE_MAX_BYTES = 60 * 1024;
/** The most rows one call reads, and how many it reads when not told. */
export const ROWS_MAX = 50;
export const ROWS_DEFAULT = 10;
/** A workspace table's columns the platform keeps, sent only when named (#372). */
/** What the model is told, and the person is not, when no worker of a source's pool is online. */
export const NO_WORKER_GUIDANCE =
  "Tell the person this once, and do not read this source again until they say a worker is running.";

const UNASKED = new Set(["created_at", "updated_at"]);
/** The most resources, tables, runs and flow runs one list gives. */
export const LIST_MAX = 200;

/** Every folder a path is in, from the top: `a`, `a/b` for `a/b/c`. */
function foldersAbove(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}
/** The most runs or flow runs one list gives, and how many it gives when not told. */
export const RUNS_MAX = 50;
export const RUNS_DEFAULT = 20;
/** A model run's statuses that end it with something to say: a skipped one wrote nothing. */
const ENDED = ["succeeded", "failed", "tests_failed", "blocked", "cancelled"];
/** The most of what reads a table that `describe_table` names (#409). */
const READERS_MAX = 20;
/** The most changes found in a data source one answer names (#601). */
const FINDINGS_MAX = 10;
/** The most of a flow run's failed and waiting steps that are given in full. */
export const HELD_MAX = 10;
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

const SOURCE_PROPERTY = { type: "string", minLength: 1, maxLength: 255 } as const;

/** The most of a data source's table names that a refusal lists. */
const NAMES_LISTED = 50;

/** Words of `text` that are `secret`, whole, put out of sight. */
const unsaid = (text: string, secret: string | undefined) =>
  secret && secret.length > 0
    ? text.replace(
        new RegExp(`(?<![\\w.-])${secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "gi"),
        "…",
      )
    : text;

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

/**
 * A resource as the model reads it: its schemas leaned as tool schemas are (`leanSchema`),
 * without `$schema`, a `pattern` restating its `format`, or the bounds of every safe integer. The
 * model copied them back into drafts, and they say nothing a draft needs (#372). Titles and the
 * console's own keywords stay: they are part of what a person built.
 */
export const leanManifest = (manifest: BundleManifest): BundleManifest => ({
  ...manifest,
  body: leanSchema(manifest.body) as Record<string, unknown>,
});

/**
 * One piece of a resource, as a manifest of its own so it is written as its file is: a step of
 * a flow with the edges in and out of it, or a column of a table. A name that is not there is
 * refused with the names that are.
 */
export function partOf(manifest: BundleManifest, part: string): BundleManifest {
  const body = manifest.body as {
    nodes?: Record<string, unknown>;
    edges?: { from?: unknown; to?: unknown }[];
    columns?: Record<string, unknown>;
  };
  const pieces =
    manifest.kind === "flow"
      ? { of: body.nodes, what: "step" }
      : manifest.kind === "table"
        ? { of: body.columns, what: "column" }
        : undefined;
  if (!pieces) {
    throw badRequest(
      `\`part\` reads a step of a flow or a column of a table, and \`${manifest.path}\` is a ${manifest.kind}. Read it whole, without \`part\`.`,
    );
  }
  const names = Object.keys(pieces.of ?? {});
  if (!names.includes(part)) {
    const listed = names.slice(0, 50).map((name) => `\`${name}\``);
    throw badRequest(
      `There is no ${pieces.what} \`${part}\` in \`${manifest.path}\`. ${names.length === 0 ? `It has no ${pieces.what}s.` : `Its ${pieces.what}s: ${listed.join(", ")}${names.length > 50 ? ", …" : ""}.`}`,
    );
  }
  const piece = { [part]: pieces.of?.[part] };
  return {
    ...manifest,
    body:
      manifest.kind === "flow"
        ? {
            nodes: piece,
            edges: (body.edges ?? []).filter((edge) => edge.from === part || edge.to === part),
          }
        : { columns: piece },
  };
}

/** What `read_resource` says of the draft beside the version it shows. */
function draftWords(given: {
  version: "draft" | "deployed";
  deployed: boolean;
  waiting: boolean;
  removes: boolean;
  differs: boolean;
}): string {
  if (!given.deployed) return "Not deployed yet: this is its draft.";
  if (!given.waiting) return "None: this is what is deployed.";
  if (given.removes) return "A draft waits to remove it. This is what is deployed.";
  if (!given.differs) return "A draft waits, the same as what is deployed.";
  return given.version === "draft"
    ? 'This is the draft, which differs from what is deployed. Read what is deployed with `version: "deployed"`.'
    : "A draft waits that differs from this. Read it without `version`.";
}

/** How long a run took, in milliseconds, once it has started. */
const tookMs = (started: Date | null, finished: Date | null) =>
  started && finished ? finished.getTime() - started.getTime() : null;

/** A time as the run lists send it: to the second. */
const second = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

/** Who started a run, and what started it only where that says more: a flow's run says `flow` once. */
const startedBy = (who: string, trigger: string) => ({
  startedBy: who,
  ...(trigger !== who ? { trigger } : {}),
});

const LIMIT_SCHEMA = { type: "integer", minimum: 1, maximum: RUNS_MAX } as const;

/** How many runs a list gives: what was asked, within 1 and `RUNS_MAX`, or `RUNS_DEFAULT`. */
const limitOf = (value: unknown) =>
  Math.min(Math.max(Math.trunc(Number(value ?? RUNS_DEFAULT)) || RUNS_DEFAULT, 1), RUNS_MAX);

type FlowStep = Awaited<ReturnType<typeof flowRunDetail>>["steps"][number];

/** A step's output, at most this, is given on its line of a flow run's summary. */
const STEP_LINE_OUTPUT = 512;

/** What a waiting step waits for: an approval by its title, a time, or an event or a reply. */
function waitOf(step: FlowStep) {
  if (step.status !== "waiting") return {};
  const title = (step.detail as { title?: unknown } | null)?.title;
  if (typeof title === "string") return { waitsFor: `the approval "${title}"` };
  return step.wakeAt ? { waitsUntil: step.wakeAt } : { waitsFor: "an event or a reply" };
}

/** One step in full: what it was given and gave, each within `max` bytes. */
function fullStep(step: FlowStep, max: number) {
  return {
    node: step.node,
    ...(step.item ? { item: step.item } : {}),
    state: step.state,
    ...waitOf(step),
    ...(step.input !== null && step.input !== undefined ? { input: bounded(step.input, max) } : {}),
    ...(step.output !== null && step.output !== undefined
      ? { output: bounded(step.output, max) }
      : {}),
    ...(step.error ? { error: step.error.message } : {}),
    ...(step.runId ? { runId: step.runId } : {}),
    ...(step.childFlowRunId ? { childFlowRunId: step.childFlowRunId } : {}),
  };
}

const countBy = (steps: FlowStep[]) => {
  const counts: Record<string, number> = {};
  for (const step of steps) counts[step.state] = (counts[step.state] ?? 0) + 1;
  return counts;
};

/**
 * A flow run's steps as `read_flow_run` sums them up (#372): a line for each step of the flow,
 * in the order they ran, with its state and a small output; a for-each's items counted by state;
 * and the failed and waiting steps, items too, in full. A for-each of a hundred items was most of
 * an 8.6k-token answer.
 */
export function stepSummary(steps: FlowStep[]) {
  const withItems = new Set(steps.flatMap((step) => (step.item ? [step.node] : [])));
  const lines = new Map<string, Record<string, unknown>>();
  for (const step of steps) {
    const line = lines.get(step.node) ?? { node: step.node };
    lines.set(step.node, line);
    if (step.item) continue;
    line.state = step.state;
    Object.assign(line, waitOf(step));
    if (step.output !== null && step.output !== undefined) {
      const size = bytes(step.output);
      if (size <= STEP_LINE_OUTPUT) line.output = step.output;
      else line.outputBytes = size;
    }
  }
  for (const node of withItems) {
    const line = lines.get(node);
    if (line) line.items = countBy(steps.filter((step) => step.node === node && step.item));
  }
  const held = steps.filter(
    (step) =>
      step.state === "failed" ||
      // A for-each waits on its items, which are listed themselves.
      (step.status === "waiting" && !(step.item === null && withItems.has(step.node))),
  );
  return fitList(
    {
      steps: [...lines.values()],
      ...(held.length > 0
        ? { held: held.slice(0, HELD_MAX).map((step) => fullStep(step, 4 * 1024)) }
        : {}),
      ...(held.length > HELD_MAX
        ? {
            heldMore: `${held.length - HELD_MAX} more steps failed or wait: read each with \`step\` and \`item\`.`,
          }
        : {}),
      ...(steps.length > 0
        ? {
            note: "A step's line has its output when small, else its size (`outputBytes`): read a step in full with `step`.",
          }
        : {}),
    },
    "steps",
  );
}

/** One step of a flow run in full, by its node and, for an item of a for-each, its key. */
export function oneStep(steps: FlowStep[], node: string, item: string | undefined) {
  const ran = steps.filter((step) => step.node === node);
  if (ran.length === 0) {
    const names = [...new Set(steps.map((step) => `\`${step.node}\``))];
    throw badRequest(
      `No step \`${node}\` ran in this flow run.${names.length > 0 ? ` These did: ${names.join(", ")}.` : ""}`,
    );
  }
  const items = ran.filter((step) => step.item);
  if (item !== undefined) {
    const one = items.findLast((step) => step.item === item);
    if (!one) {
      throw badRequest(
        items.length === 0
          ? `The step \`${node}\` is not a for-each: read it without \`item\`.`
          : `The step \`${node}\` has no item \`${item}\`. Its ${items.length} items are keyed ${items
              .slice(0, 20)
              .map((step) => `\`${step.item}\``)
              .join(", ")}${items.length > 20 ? ", …" : ""}.`,
      );
    }
    return { step: fullStep(one, 20 * 1024) };
  }
  const own = ran.findLast((step) => !step.item) ?? (ran.at(-1) as FlowStep);
  const held = items.filter((step) => step.state === "failed" || step.status === "waiting");
  return {
    step: {
      ...fullStep(own, 20 * 1024),
      ...(items.length > 0
        ? {
            items: countBy(items),
            ...(held.length > 0 ? { heldItems: held.slice(0, 50).map((step) => step.item) } : {}),
          }
        : {}),
    },
  };
}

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
  /** Data sources are offered where the tenant has bound one and the person may read them. */
  const sourcesOffered = async () =>
    (await kernel.db
      .selectFrom("data_source_binding")
      .select("id")
      .where("tenant_id", "=", tenantId)
      .limit(1)
      .executeTakeFirst()) !== undefined && (await offered("data_source:read"));
  const [resources, tables, sources] = await Promise.all([
    offered("resource:read"),
    offered("table:read"),
    sourcesOffered(),
  ]);

  /**
   * A table tool's input: with `source` where data sources are offered. It is described once, in
   * list_tables, so that it costs the other three a few characters each (#375).
   */
  const tableInput = (properties: Record<string, unknown>, required: string[] = []) =>
    object(sources ? { ...properties, source: SOURCE_PROPERTY } : properties, required);
  const sourceOf = (input: Record<string, unknown>) => (sources ? string(input.source) : undefined);

  // ------------------------------------------------------------------ resources

  function listResourcesTool(): AssistantTool {
    return {
      name: "list_resources",
      effect: "read",
      description: `Lists what is deployed in the workspace: scripts, flows, tables, apps, pages and the rest, each with its path, kind, title, folder, may (run or start) when the person may run or start it here, whether the console or a repository manages it, and whether a draft is waiting to change it. Drafts not deployed yet and folders are listed too. At most ${LIST_MAX}.`,
      inputSchema: object({
        kind: {
          type: "string",
          maxLength: 50,
          description: "Only this kind: script, flow, table, app, dashboard…",
        },
        query: {
          type: "string",
          maxLength: 100,
          description:
            "Only those whose path, title or folder's title holds these letters, in any case.",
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
        // What `run` and `start` take here, in the workspace the person is in (#371).
        const runnable =
          workspace.id === current?.id
            ? await startable(caller, at(workspace), deployed)
            : new Set<string>();
        // Each folder's title, as the drafts will make it (decision 0031, section 11).
        const titles = await folderTitles(kernel.db, workspace.id, { drafts: true });
        const isFile = (one: { kind: string }) =>
          one.kind === FOLDER_KIND || one.kind === PIPELINE_KIND;
        const placed = (path: string) => {
          const place = folderPlaceOf(path, titles);
          return place.folder === ""
            ? {}
            : {
                folder: place.folder,
                ...(place.folderTitle ? { folderTitle: place.folderTitle } : {}),
              };
        };
        const items = [
          ...deployed
            .filter((row) => !row.path.startsWith("core/") && !isFile(row))
            .map((row) => {
              const draft = draftOf.get(row.key);
              return {
                path: row.path,
                kind: row.kind,
                ...(runnable.has(row.id) ? { may: row.kind === "script" ? "run" : "start" } : {}),
                ...(row.title ? { title: row.title } : {}),
                ...placed(row.path),
                managedIn: row.ownership === "ui" ? "console" : "repository",
                draft: draft ? (draft.deleted ? "removes it" : "changes it") : "none",
              };
            }),
          ...drafts
            .filter((draft) => !keys.has(draft.key) && !draft.deleted && !isFile(draft))
            .map((draft) => ({
              path: draft.path,
              kind: draft.kind,
              ...(draft.title ? { title: draft.title } : {}),
              ...placed(draft.path),
              managedIn: "console",
              draft: "new: not deployed yet",
            })),
        ];
        // The folders of what is listed, and those a file names: a folder is said by its title
        // with its path, and its file is read and drafted at `<folder>/folder`.
        const files = new Set(
          [...deployed, ...drafts.filter((draft) => !draft.deleted)]
            .filter(isFile)
            .map((one) => (one.kind === PIPELINE_KIND ? one.path : folderOfFilePath(one.path)))
            .filter((one): one is string => one !== undefined),
        );
        const folderPaths = new Set<string>();
        for (const item of items) {
          for (const folder of foldersAbove(item.path)) folderPaths.add(folder);
        }
        if (kind === undefined) for (const folder of files) folderPaths.add(folder);
        const holds = (text: string | null | undefined) =>
          query !== undefined && (text ?? "").toLowerCase().includes(query);
        const titlesAbove = (path: string) =>
          foldersAbove(path).map((folder) => titles.get(folder) ?? null);
        const folders = [...folderPaths]
          .filter((path) => !path.startsWith("core/"))
          .map((path) => ({
            path,
            ...(titles.get(path) ? { title: titles.get(path) as string } : {}),
            ...(files.has(path) ? { file: folderFilePath(path) } : {}),
          }))
          .filter(
            (folder) =>
              query === undefined ||
              holds(folder.path) ||
              holds(folder.title) ||
              titlesAbove(folder.path).some(holds),
          )
          .sort((a, b) => a.path.localeCompare(b.path));
        const found = items
          .filter(
            (item) =>
              query === undefined ||
              holds(item.path) ||
              holds(item.title) ||
              titlesAbove(item.path).some(holds),
          )
          .sort((a, b) => a.path.localeCompare(b.path));
        return fitList(
          {
            workspace: workspace.slug,
            ...(folders.length > 0 ? { folders: folders.slice(0, LIST_MAX) } : {}),
            resources: found.slice(0, LIST_MAX),
            ...(found.length > LIST_MAX || folders.length > LIST_MAX ? { more: true } : {}),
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
      description: `Reads one resource by its path, as the files \`volvel pull\` writes (YAML, and a script's TypeScript): its draft when one waits, else what is deployed, and whether they differ. A renamed path is followed. Cut at ${RESOURCE_MAX_BYTES / 1024} KB.`,
      inputSchema: object(
        {
          path: {
            type: "string",
            minLength: 1,
            maxLength: 255,
            description: "The resource's path: `inventory/reorder`.",
          },
          version: { enum: ["deployed"], description: "What is deployed, when a draft waits." },
          part: {
            type: "string",
            maxLength: 100,
            description: "Only a step of a flow, or a column of a table, by its name.",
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
        const path = live?.path ?? draft?.path ?? asked;
        const deployed = live ? resourceManifest(live, live.ownership) : undefined;
        const drafted = draft && !draft.deleted ? draftManifest(draft, deployed) : undefined;
        if (input.version === "deployed" && !deployed) {
          throw badRequest(
            `\`${path}\` is not deployed yet: there is only its draft. Read it without \`version\`.`,
          );
        }
        const shown = input.version === "deployed" ? deployed : (drafted ?? deployed);
        if (!shown) {
          // A draft that removes something never deployed: nothing is left to read.
          throw notFound(`\`${path}\` in \`${workspace.slug}\``);
        }
        const rendered = (manifest: BundleManifest) =>
          renderResourceFiles([manifest], platformKinds).map((file) => file.content);
        const differs =
          deployed !== undefined &&
          drafted !== undefined &&
          JSON.stringify(rendered(deployed)) !== JSON.stringify(rendered(drafted));
        const version = shown === deployed ? "deployed" : "draft";
        const part = string(input.part);
        let budget = RESOURCE_MAX_BYTES;
        let cut = false;
        const files = renderResourceFiles(
          [leanManifest(part === undefined ? shown : partOf(shown, part))],
          platformKinds,
        ).map((file) => {
          const kept = cutText(file.content, Math.max(budget, 0));
          budget -= Buffer.byteLength(kept.text, "utf8");
          if (kept.cut) cut = true;
          return { file: file.path, content: kept.text };
        });
        return {
          workspace: workspace.slug,
          path,
          kind: shown.kind,
          ...(found?.alias
            ? {
                moved: `It was renamed: \`${found.alias.path}\` is now \`${found.alias.now}\`. Use the new path.`,
              }
            : {}),
          ...(live ? { managedIn: live.ownership === "ui" ? "console" : "repository" } : {}),
          version,
          draft: draftWords({
            version,
            deployed: deployed !== undefined,
            waiting: draft !== undefined,
            removes: draft?.deleted === true,
            differs,
          }),
          ...(part !== undefined ? { part } : {}),
          files,
          ...(cut
            ? {
                cut: `The files are longer than ${RESOURCE_MAX_BYTES / 1024} KB, and only their start is here.`,
              }
            : {}),
        } as unknown as JSONValue;
      },
    };
  }

  // ------------------------------------------------------------------ data sources

  /** The data sources bound in a workspace, by path, with their descriptions. */
  const boundSources = async (workspace: WorkspaceRef) => {
    const [bound, defined] = await Promise.all([
      kernel.db
        .selectFrom("data_source_binding")
        .select(["path", "config"])
        .where("workspace_id", "=", workspace.id)
        .orderBy("path")
        .execute(),
      kernel.db
        .selectFrom("resource")
        .select(["path", "body"])
        .where("workspace_id", "=", workspace.id)
        .where("kind", "=", "data_source")
        .execute(),
    ]);
    return bound.map((one) => {
      const description = (
        defined.find((row) => row.path === one.path)?.body as { description?: unknown } | undefined
      )?.description;
      return {
        path: one.path,
        ...(typeof description === "string" && description ? { description } : {}),
        config: one.config as unknown as SourceConfig,
      };
    });
  };

  /**
   * What reading a source could not do, as a refusal the model can act on: the source's own
   * failures (unreachable, refused, slow) are said as the rows route says them, and nothing names
   * where it is or who it signs in as. Anything else is not said word for word.
   */
  const sourceRefusal = (path: string, config: SourceConfig, error: unknown) => {
    const said = (text: string) => unsaid(unsaid(text, config.host), sourceUser(config));
    if (error instanceof HttpError) {
      const refused = new HttpError(
        error.statusCode < 500 ? error.statusCode : 422,
        error.problemCode,
        said(error.message),
        error.issues,
      );
      // Read through a worker (decision 0024 §6): asking again before one starts finds none. Said
      // to the model alone: the person's tool line shows only the words above (#641).
      return error.problemCode === "no_worker"
        ? new GuidedRefusal(refused, NO_WORKER_GUIDANCE)
        : refused;
    }
    if (error instanceof EgressRefused) {
      return new HttpError(
        422,
        "egress_refused",
        `The data source \`${path}\` is at a private or internal address, which the instance does not reach for a tenant. An operator can allow it with EGRESS_ALLOW.`,
      );
    }
    // A statement the source would not take (SQLSTATE classes 22 and 42) is about the read itself.
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^(22|42)/.test(code)) {
      return new HttpError(
        422,
        "source_refused",
        said(`The data source \`${path}\` would not read this: ${(error as Error).message}`),
      );
    }
    return new HttpError(
      422,
      "source_unreachable",
      `The data source \`${path}\` could not be read just now.`,
    );
  };

  /**
   * Runs `read` on a data source of the workspace as the console's data-source browser does: under
   * `data_source:read`, through the egress guard (`onSource`), with the source's time limit.
   */
  const onBound = async <T>(
    workspace: WorkspaceRef,
    path: string,
    read: Parameters<typeof onSource<T>>[4],
  ): Promise<T> => {
    await sayingWhy(
      (permission) =>
        `You may not read the data sources of \`${workspace.slug}\`: that needs \`${permission}\`.`,
      () => caller.authorize("data_source:read", at(workspace)),
    );
    const bound = await boundSources(workspace);
    const found = bound.find((one) => one.path === path);
    if (!found) {
      const listed = bound.map((one) => `\`${one.path}\``);
      throw new HttpError(
        404,
        "not_found",
        `There is no data source \`${path}\` bound in \`${workspace.slug}\`. ${listed.length > 0 ? `These are: ${listed.join(", ")}.` : "None is."}`,
      );
    }
    try {
      return await onSource(kernel, kernel.db, at(workspace), path, read);
    } catch (error) {
      throw sourceRefusal(path, found.config, error);
    }
  };

  /**
   * Why Volvel only reads a data source, in the words its table's page and a refused write say:
   * one only workers reach (decision 0024 §4), or of an engine Volvel does not write to (#630).
   * Nothing for a Postgres the instance reaches. Said in its answers, so that a person who asks to
   * change one of its rows is told so, not given a script that would be refused.
   */
  const readOnlyOf = async (workspace: WorkspaceRef, path: string) => {
    const binding = await bindingReach(kernel.db, at(workspace), path);
    if (!binding) return {};
    if (binding.reach === "workers") {
      return { readOnly: workersOnlyWords(path, await poolOf(kernel.db, workspace.id, path)) };
    }
    const dialect = ROW_DIALECTS[binding.connector as keyof typeof ROW_DIALECTS];
    return dialect && !dialect.write ? { readOnly: readOnlyWords(dialect.connector) } : {};
  };

  /**
   * What the turn's line says while read_rows or count_rows reads a source only workers reach:
   * that it asks a worker of the source's pool, which can take a while (POLISH-001, decision 0024
   * §6). list_tables and describe_table answer from what a worker last read (§5), and wait on none.
   */
  const waitingOn = async (input: Record<string, unknown>) => {
    const source = sourceOf(input);
    if (source === undefined) return undefined;
    const workspace = await placeOf(input);
    const binding = await bindingReach(kernel.db, at(workspace), source);
    if (binding?.reach !== "workers") return undefined;
    const pool = await poolOf(kernel.db, workspace.id, source);
    return `Asking a worker of ${poolWords(pool)} to read the data source \`${source}\`…`;
  };

  /**
   * The changes found in a data source that break an extract (decision 0026 §6, #597), as its
   * page, the graph and the alert say them: what changed and when, what it breaks, and what to do,
   * with links to the extract, the models it breaks and the source's table. To whoever may read
   * the workspace's data sources, as that page is. `about` picks a source's (and a table's), or
   * those that name a model: as the extract, or as one it breaks.
   */
  const changesFound = async (
    workspace: WorkspaceRef,
    about: { source: string; table?: string } | { model: string },
  ) => {
    if (!(await caller.allowed("data_source:read", at(workspace)))) return {};
    const found = (
      await openFindings(kernel.db, workspace.id, "source" in about ? about.source : undefined)
    ).filter((one) =>
      "model" in about
        ? one.extract === about.model ||
          [...one.breaks, ...one.unchecked].some((broken) => broken.model === about.model)
        : about.table === undefined || one.table === about.table,
    );
    if (found.length === 0) return {};
    const root = `/t/${workspace.tenantId}/workspaces/${workspace.id}`;
    return {
      changed: found.slice(0, FINDINGS_MAX).map((one) => ({
        source: one.source,
        table: one.table,
        foundAt: one.foundAt,
        extract: one.extract,
        said: one.words.text,
        links: {
          extract: editorLink(workspace, "model", one.extract),
          source: `${root}/sources/${encodeURI(one.source)}?item=${encodeURIComponent(one.table)}`,
          ...(one.breaks.length > 0
            ? {
                breaks: Object.fromEntries(
                  one.breaks.map((broken) => [
                    broken.model,
                    editorLink(workspace, "model", broken.model),
                  ]),
                ),
              }
            : {}),
        },
      })),
    };
  };

  /** A table of a data source, or a refusal that names the tables it has. */
  const sourceTarget = async (
    source: { db: Parameters<typeof sourceTables>[0]; schema: string },
    path: string,
    table: string,
  ) => {
    try {
      return await sourceTable(source.db, source.schema, path, table);
    } catch (error) {
      if (!(error instanceof HttpError) || error.statusCode !== 404) throw error;
      const names = (await sourceTables(source.db, source.schema)).map((one) => `\`${one.name}\``);
      throw badRequest(
        `There is no table \`${table}\` in the data source \`${path}\`. ${
          names.length === 0
            ? "It has no tables."
            : `Its tables: ${names.slice(0, NAMES_LISTED).join(", ")}${names.length > NAMES_LISTED ? ", …" : ""}.`
        }`,
      );
    }
  };

  /** Columns asked for by name, each checked against the table. */
  const checkColumns = (target: RowTarget, columns: string[] | undefined) => {
    for (const name of columns ?? []) {
      if (!target.columns.some((column) => column.name === name)) {
        throw badRequest(`There is no column \`${name}\` in \`${target.name}\`.`);
      }
    }
  };

  // ------------------------------------------------------------------ tables and rows

  function listTablesTool(): AssistantTool {
    return {
      name: "list_tables",
      effect: "read",
      description: `Lists the workspace's tables: each with its description, how many columns and rows it has, and the kind of its row policy (who sees which rows). Read one's columns with describe_table.${
        sources
          ? " Also lists the data sources, external databases bound to the workspace: with `source`, one's path, this tool, describe_table, read_rows and count_rows read its tables instead, read only."
          : ""
      }`,
      inputSchema: tableInput({}),
      call: async (input) => {
        const workspace = await placeOf(input);
        const source = sourceOf(input);
        if (source !== undefined) {
          const found = await onBound(workspace, source, (open) =>
            sourceTables(open.db, open.schema),
          );
          const items = found.map((table) => ({ name: table.name, columns: table.columns.length }));
          return fitList(
            {
              workspace: workspace.slug,
              source,
              ...(await readOnlyOf(workspace, source)),
              tables: items.slice(0, LIST_MAX),
              ...(items.length > LIST_MAX ? { more: true } : {}),
              ...(await changesFound(workspace, { source })),
            },
            "tables",
          ) as unknown as JSONValue;
        }
        // Someone who may read data sources and no table is still told of the sources.
        const [mayTables, listsSources] = await Promise.all([
          caller.allowed("table:read", at(workspace)),
          sources && caller.allowed("data_source:read", at(workspace)),
        ]);
        if (!mayTables && !listsSources) {
          await sayingWhy(
            (permission) =>
              `You may not see the tables of \`${workspace.slug}\`: that needs \`${permission}\`.`,
            () => caller.authorize("table:read", at(workspace)),
          );
        }
        const items = mayTables
          ? (await tableList(kernel, params(workspace)))
              .filter((table) => table.status === "active")
              .map((table) => ({
                name: table.name,
                ...(table.description ? { description: table.description } : {}),
                columns: table.columnCount,
                rows: table.rowCount,
                policy: policyWords(table.policy),
              }))
          : [];
        const bound = listsSources
          ? (await boundSources(workspace)).map(({ path, description }) => ({
              path,
              ...(description ? { description } : {}),
            }))
          : [];
        return fitList(
          {
            workspace: workspace.slug,
            ...(mayTables
              ? {}
              : {
                  only: "You may not see this workspace's tables (that needs `table:read`), only its data sources.",
                }),
            tables: items.slice(0, LIST_MAX),
            ...(items.length > LIST_MAX ? { more: true } : {}),
            ...(bound.length > 0 ? { sources: bound } : {}),
          },
          "tables",
        ) as unknown as JSONValue;
      },
    };
  }

  /**
   * A model's status and its last run, from the runs its table's page lists (#408, #409): a run
   * going, else how the last one ended. A skipped run wrote nothing, so it is no model's last run,
   * as on its status (#401).
   */
  async function modelStanding(workspace: WorkspaceRef, model: string) {
    const runs = await modelRunsOf(kernel, workspace.id, model, 10);
    const going = runs.find((one) => ["waiting", "queued", "running"].includes(one.status));
    const last = runs.find((one) => ENDED.includes(one.status));
    const runLink = (id: string | null) =>
      id ? { link: `/t/${workspace.tenantId}/workspaces/${workspace.id}/pipeline-runs/${id}` } : {};
    return {
      status: going?.status ?? last?.status ?? "never run",
      ...(last
        ? {
            lastRun: {
              status: last.status,
              finishedAt: last.finishedAt,
              ...(last.rows ? { rows: last.rows } : {}),
              ...(last.error ? { error: last.error } : {}),
              ...runLink(last.pipelineRunId),
            },
          }
        : {}),
    };
  }

  function describeTableTool(): AssistantTool {
    return {
      name: "describe_table",
      effect: "read",
      description:
        "Describes one table: its columns with their types, which are required, the values an enum offers and the table a reference points to; the kind of its row policy; how many rows it holds; and what builds and reads it. Read it before filtering rows by a column.",
      inputSchema: tableInput(
        {
          table: { type: "string", minLength: 1, maxLength: 255, description: "The table's name." },
        },
        ["table"],
      ),
      call: async (input) => {
        const workspace = await placeOf(input);
        const table = String(input.table);
        const source = sourceOf(input);
        if (source !== undefined) {
          const target = await onBound(workspace, source, (open) =>
            sourceTarget(open, source, table),
          );
          return bounded(
            {
              workspace: workspace.slug,
              source,
              name: target.name,
              ...(await readOnlyOf(workspace, source)),
              // Rows are told apart by it; a table without one has rows that may repeat.
              ...(target.key ? { key: target.key } : {}),
              columns: target.columns.map((column) => ({
                name: column.name,
                type: column.type,
                // Never empty in a row (`not null`).
                ...(column.required ? { required: true } : {}),
              })),
              ...(await changesFound(workspace, { source, table: target.name })),
            },
            ANSWER_MAX_BYTES,
          ) as JSONValue;
        }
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
        // Where its rows come from and what reads them (#409), to whoever may read the workspace's
        // resources: a model's SQL is one of them. Others are told only which model builds it.
        const lineage = (await caller.allowed("resource:read", at(workspace)))
          ? await tableLineage(kernel.db, workspace.id, detail.name)
          : undefined;
        const builtBy =
          lineage?.builtBy ??
          ((detail as { builtBy?: string | null }).builtBy
            ? { model: (detail as { builtBy: string }).builtBy }
            : undefined);
        const readers = lineage?.readers ?? [];
        // How its model stands, and its last run (#409), to whoever may read the model's runs.
        const runs =
          builtBy && (await caller.allowed("model_run:read", at(workspace)))
            ? await modelStanding(workspace, builtBy.model)
            : undefined;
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
            ...(builtBy
              ? {
                  builtBy: {
                    ...builtBy,
                    rows: "Written only by its model, never by people or apps.",
                    link: editorLink(workspace, "model", builtBy.model),
                    ...runs,
                  },
                }
              : {}),
            ...(lineage?.inputs ? { inputs: lineage.inputs } : {}),
            // A change in a data source that breaks its model, or the extract it reads (#601).
            ...(builtBy ? await changesFound(workspace, { model: builtBy.model }) : {}),
            ...(readers.length > 0
              ? {
                  readBy: readers.slice(0, READERS_MAX).map(({ kind, path, how }) => ({
                    kind,
                    path,
                    how,
                  })),
                  ...(readers.length > READERS_MAX ? { moreReaders: true } : {}),
                }
              : {}),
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
    const displays = await displaysOf(workspace, target, rows);
    return rows.map((row) => {
      const shown: Row = { ...row };
      for (const column of fileColumns) {
        const id = row[column.name];
        if (typeof id === "string") shown[column.name] = { file: names.get(id) ?? "a file" };
      }
      for (const [name, byId] of displays) {
        const id = row[name];
        const display = typeof id === "string" ? byId.get(id) : undefined;
        if (display !== undefined) shown[name] = { display, id };
      }
      return redact(shown) as Row;
    });
  };

  /**
   * What each reference in `rows` points to, by its display: column → ID → display. The rows
   * pointed to are read as the person may read them, under that table's permission and rules;
   * a reference to a table they may not read, or to a row they may not see, stays an ID.
   */
  const displaysOf = async (workspace: WorkspaceRef, target: RowTarget, rows: Row[]) => {
    const found = new Map<string, Map<string, string>>();
    const tables = new Map<string, Map<string, string>>();
    for (const column of target.columns) {
      if (!column.references) continue;
      const ids = [
        ...new Set(
          rows.flatMap((row) =>
            typeof row[column.name] === "string" ? [row[column.name] as string] : [],
          ),
        ),
      ];
      if (ids.length === 0) continue;
      const known = tables.get(column.references) ?? new Map<string, string>();
      tables.set(column.references, known);
      const unknown = ids.filter((id) => !known.has(id));
      if (unknown.length > 0) {
        try {
          const entry = await enterTable(
            kernel,
            readerOf(caller),
            params(workspace),
            column.references,
            "read",
          );
          const display = entry.target.display;
          if (display) {
            const pointed = await withData(
              kernel,
              { tenantId: workspace.tenantId, workspaceId: workspace.id },
              entry.scope,
              (data) =>
                findRows(data, entry.target, {
                  filter: { column: "id", op: "in", value: unknown },
                  limit: unknown.length,
                }),
            );
            for (const one of pointed.items) {
              const shown = (redact(one) as Row)[display];
              if (typeof one.id === "string" && shown !== null && shown !== undefined) {
                known.set(one.id, String(shown));
              }
            }
          }
        } catch (error) {
          // Not theirs to read, or gone: the reference is sent as its ID.
          if (!(error instanceof HttpError) || ![403, 404].includes(error.statusCode)) throw error;
        }
      }
      found.set(column.name, known);
    }
    return found;
  };

  function readRowsTool(): AssistantTool {
    return {
      name: "read_rows",
      effect: "read",
      waiting: waitingOn,
      description: `Reads rows of a table, as the person sees them: their permissions and the table's row policy decide which rows. ${ROWS_DEFAULT} unless told; \`more\` says some were left out. Name the \`columns\` you need, and filter. A reference is its row's display and ID. To count or total rows ("how many…", "how much…"), use count_rows instead.`,
      inputSchema: tableInput(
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
            description: "Only these, and `id`. `created_at` and `updated_at` only when named.",
          },
          limit: { type: "integer", minimum: 1, maximum: ROWS_MAX },
        },
        ["table"],
      ),
      call: async (input) => {
        const workspace = await placeOf(input);
        const table = String(input.table);
        const limit = Math.min(Math.max(Number(input.limit ?? ROWS_DEFAULT), 1), ROWS_MAX);
        const columns = strings(input.columns);
        const source = sourceOf(input);
        if (source !== undefined) {
          // As the data-source browser reads them: the source's rows, all of them, no row policy.
          const { target, found } = await onBound(workspace, source, async (open) => {
            const target = await sourceTarget(open, source, table);
            checkColumns(target, columns);
            const found = await findRows(open.db, target, {
              ...(input.filter !== undefined ? { filter: input.filter } : {}),
              sort: strings(input.sort) ?? [],
              limit,
            });
            return { target, found };
          });
          const rows = found.items.map(
            (row) =>
              redact(
                Object.fromEntries(
                  Object.entries(row).filter(
                    ([name]) => !columns || name === target.key || columns.includes(name),
                  ),
                ),
              ) as Row,
          );
          const more = found.nextOffset !== null || (found.nextAfter ?? null) !== null;
          return fitList(
            {
              workspace: workspace.slug,
              source,
              table: target.name,
              ...(await readOnlyOf(workspace, source)),
              rows,
              more,
              ...(more
                ? {
                    note: `There are more rows than these ${rows.length}. Narrow the filter, or count them with count_rows.`,
                  }
                : {}),
            },
            "rows",
          ) as unknown as JSONValue;
        }
        const { reader, target, scope, pointed } = await entered(workspace, table, input.filter);
        checkColumns(target, columns);
        const found = await withData(
          kernel,
          { tenantId: workspace.tenantId, workspaceId: workspace.id },
          scope,
          (data) =>
            findRows(data, target, {
              ...(input.filter !== undefined ? { filter: input.filter } : {}),
              pointed,
              sort: strings(input.sort) ?? [],
              limit,
            }),
        );
        const picked = found.items.map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(([name]) =>
              columns
                ? name === "id" || columns.includes(name)
                : !(target.managed && UNASKED.has(name)),
            ),
          ),
        );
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
      waiting: waitingOn,
      description:
        'Counts and totals a table\'s rows without reading them: "how many open orders", "the total by month". The person\'s permissions and the table\'s row policy apply, so it counts the rows they may see. `groupBy` is up to three columns, a date or time gathered as `created_at:month` (day, week, month or year). `measures` is up to five of `count`, `count:column`, `sum:column`, `avg:column`, `min:column` and `max:column`; left out, rows are counted.',
      inputSchema: tableInput(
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
        const query = aggregateQueryFrom({
          group: strings(input.groupBy),
          measure: strings(input.measures),
          filter: input.filter,
          limit: GROUPS_MAX,
        });
        const source = sourceOf(input);
        if (source !== undefined) {
          const { target, totals } = await onBound(workspace, source, async (open) => {
            const target = await sourceTarget(open, source, table);
            // In a transaction of its own, so the totals' shorter time limit holds there too. One
            // read through a worker is held to the worker's own limit, and holds no transaction.
            const totals = isRelayed(open.db)
              ? await aggregateRows(open.db, target, query)
              : await open.db.transaction().execute((trx) => aggregateRows(trx, target, query));
            return { target, totals };
          });
          return fitList(
            {
              workspace: workspace.slug,
              source,
              table: target.name,
              items: redact(totals.items) as unknown[],
              ...(totals.truncated ? { more: true } : {}),
            },
            "items",
          ) as unknown as JSONValue;
        }
        const { reader, target, scope, pointed } = await entered(workspace, table, input.filter);
        const asked = { ...query, pointed };
        const totals = await withData(
          kernel,
          { tenantId: workspace.tenantId, workspaceId: workspace.id },
          scope,
          (data) => aggregateRows(data, target, asked),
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
      description: `Lists runs of scripts in the workspace, newest first: each with its status, when it started, how long it took and who started it. ${RUNS_DEFAULT} unless told. Someone who may not read every run is shown the runs they started. Read one, with its log, with read_run.`,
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
        limit: LIMIT_SCHEMA,
      }),
      call: async (input) => {
        const workspace = await placeOf(input);
        const limit = limitOf(input.limit);
        const script = string(input.script);
        const { rows, own } = await listRuns(
          kernel,
          caller,
          params(workspace),
          {
            script,
            status: string(input.status) as "failed" | undefined,
            since: sinceOf(input.since),
            limit,
          },
          { orOwn: true },
        );
        const who = await startersOf(kernel, rows);
        const shown = rows.slice(0, limit);
        return fitList(
          {
            workspace: workspace.slug,
            ...(own
              ? {
                  only: "You may not read every run here (that needs `run:read`), so these are the runs you started.",
                }
              : {}),
            ...(script !== undefined ? { script } : {}),
            runs: shown.map((row) => ({
              runId: row.id,
              // Said once above when the list is of one script.
              ...(script === undefined ? { script: row.script_path } : {}),
              status: row.status,
              ...(row.started_at
                ? { startedAt: second(row.started_at) }
                : { queuedAt: second(row.created_at) }),
              ...(tookMs(row.started_at, row.finished_at) !== null
                ? { tookMs: tookMs(row.started_at, row.finished_at) }
                : {}),
              ...startedBy(who(row), row.trigger_type),
            })),
            more: rows.length > limit,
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
      description: `Lists runs of flows in the workspace, newest first: each with its state, when it started, how long it took and who started it. ${RUNS_DEFAULT} unless told. Someone who may not read every flow run is shown the ones they started. Read one with read_flow_run.`,
      inputSchema: object({
        flow: {
          type: "string",
          maxLength: 255,
          description: "Only this flow's runs, by its path.",
        },
        // `running` includes the runs that wait for an approval or a time.
        status: { enum: ["running", "succeeded", "failed", "cancelled"] },
        since: {
          type: "string",
          maxLength: 40,
          description: "Only flow runs started since this time: `2026-12-01T00:00:00Z`.",
        },
        limit: LIMIT_SCHEMA,
      }),
      call: async (input) => {
        const workspace = await placeOf(input);
        const limit = limitOf(input.limit);
        const flow = string(input.flow);
        const { rows, own } = await listFlowRuns(
          kernel,
          caller,
          params(workspace),
          {
            flow,
            status: string(input.status) as "failed" | undefined,
            since: sinceOf(input.since),
            limit,
          },
          { orOwn: true },
        );
        const who = await startersOf(kernel, rows);
        const shown = rows.slice(0, limit);
        return fitList(
          {
            workspace: workspace.slug,
            ...(own
              ? {
                  only: "You may not read every flow run here (that needs `flow_run:read`), so these are the ones you started.",
                }
              : {}),
            ...(flow !== undefined ? { flow } : {}),
            flowRuns: shown.map((row) => ({
              flowRunId: row.id,
              // Said once above when the list is of one flow.
              ...(flow === undefined ? { flow: row.flow_path } : {}),
              // Its state, which says what its status does and whether it waits for a person.
              state: row.state,
              startedAt: second(row.created_at),
              ...(tookMs(row.created_at, row.finished_at) !== null
                ? { tookMs: tookMs(row.created_at, row.finished_at) }
                : {}),
              ...startedBy(who(row), row.trigger_type),
            })),
            more: rows.length > limit,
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
        "Reads one flow run: its state, input and output, and its steps summed up: each step's state, a for-each's items counted, and the failed and waiting steps in full. `step` reads one step in full, and `item` one item of a for-each. Secret values are always masked. Someone who may not read every flow run sees how their own ended, without its steps.",
      inputSchema: object(
        {
          flowRunId: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "The flow run's ID.",
          },
          step: { type: "string", maxLength: 100, description: "A step's name." },
          item: { type: "string", maxLength: 100, description: "An item's key: `0`, `1`…" },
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
        const head = {
          workspace: workspace.slug,
          flowRunId: detail.id,
          flow: detail.flow,
          state: detail.state,
        };
        const asked = string(input.step);
        if (asked !== undefined) {
          return { ...head, ...oneStep(detail.steps, asked, string(input.item)) } as JSONValue;
        }
        const summary = stepSummary(detail.steps);
        return {
          ...head,
          startedAt: detail.createdAt,
          ...(detail.finishedAt ? { finishedAt: detail.finishedAt } : {}),
          ...(detail.error ? { error: detail.error.message } : {}),
          input: bounded(detail.input, 4 * 1024),
          ...(detail.status === "succeeded" ? { output: bounded(detail.output, 4 * 1024) } : {}),
          ...summary,
        } as unknown as JSONValue;
      },
    };
  }
  const tools: AssistantTool[] = [];
  if (resources) tools.push(listResourcesTool(), readResourceTool());
  if (tables || sources) tools.push(listTablesTool(), describeTableTool());
  tools.push(readRowsTool(), countRowsTool());
  tools.push(listRunsTool(), readRunTool(), listFlowRunsTool(), readFlowRunTool());
  // Each takes `workspace`, which the system text says once for all of them (#370).
  return tools.map((tool) => ({ ...tool, unsaid: ["workspace"] }));
};
