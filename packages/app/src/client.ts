import { changeOf, runStream } from "./stream.ts";

/** What the platform tells an app about where it is served and for whom. */
export interface AppContext {
  /** The API's path on this address, for example `/api/v1`. */
  api: string;
  /** `logo` says whether the tenant has set one: see `logoUrl()`. */
  tenant: { id: string; slug: string; name: string; logo?: boolean; logoVersion?: string };
  workspace: { id: string; slug: string };
  /** `interface` is set on an app made in the console: the path of the interface it shows. */
  app: {
    path: string;
    title: string;
    interface?: string;
    /** The pages of an app made in the console, as the menu names them: known before its interface is read. */
    pages?: { id: string; title: string }[];
  };
  /** The path the app is served under, ending in a slash. Give it to your router. */
  base: string;
  /** Where the tenant's sign-in pages are, as a path on this address. */
  portal: string;
  /** Who the page was served to. */
  principal: Principal;
  /**
   * Set on a page of an app written as code, which is served sandboxed: it has no cookie, and
   * calls the API with this token, which the helpers here send and renew. Null when no one is
   * signed in. Absent on an app made in the console, which calls the API with its cookie.
   */
  token?: AppToken | null;
}

/** What a sandboxed page calls the API with. It lasts minutes and is renewed by `call`. */
export interface AppToken {
  token: string;
  expiresAt: string;
}

export interface Principal {
  type: "member" | "end_user" | "service_account" | "anonymous";
  id: string | null;
  name: string | null;
  email: string | null;
  /** The names of an end user's groups, such as their team; a member's too, in an app made in the console. */
  groups?: string[];
  /** The same groups by key, which stays when a group is renamed. */
  groupKeys?: string[];
  /**
   * An end user's attributes, the ones tables' rules match. Empty for anyone else. `email` is
   * built in: it holds the address once it is proved, and is missing before.
   */
  attributes?: Record<string, string>;
  /** Whether an end user's address is proved: a link mailed to it was used, or an identity provider vouched for it. */
  emailProved?: boolean;
}

/** A request the API refused, with the server's own code and explanation. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** One entry per field, on a validation error. */
  readonly errors: { path: string; message: string }[];

  constructor(
    status: number,
    problem: {
      code?: string;
      detail?: string;
      title?: string;
      errors?: { path: string; message: string }[];
    },
  ) {
    super(problem.detail ?? problem.title ?? `The request failed (${status}).`);
    this.name = "ApiError";
    this.status = status;
    this.code = problem.code ?? "error";
    this.errors = problem.errors ?? [];
  }
}

let cached: AppContext | undefined;

/**
 * The context the platform put in the page. It is read from an element the
 * platform adds when it serves the app, and when `volvel dev` serves it.
 */
export function appContext(): AppContext {
  if (cached) return cached;
  const element = globalThis.document?.getElementById("vx-context");
  if (!element?.textContent) {
    throw new Error(
      "This page was not served by Volvel. Open the app at its address, or run it with: volvel dev",
    );
  }
  cached = JSON.parse(element.textContent) as AppContext;
  return cached;
}

/** Replaces the context. For tests. */
export function setAppContext(context: AppContext | undefined): void {
  cached = context;
}

/** A token is renewed when less than this is left of it. */
const RENEW_BEFORE_MS = 4 * 60_000;
let renewing: Promise<AppToken | null> | undefined;

async function renew(held: AppToken): Promise<AppToken | null> {
  const context = appContext();
  const response = await fetch(`${context.api}/app-token`, {
    credentials: "omit",
    headers: { authorization: `Bearer ${held.token}` },
  });
  if (!response.ok) return null;
  const fresh = (await response.json()) as AppToken;
  context.token = fresh;
  return fresh;
}

/**
 * The Authorization header a page of an app written as code sends, renewing its token when it is
 * about to end. `force` renews it now, after the API refused it. Null when there is none to send.
 */
export async function appAuthorization(force = false): Promise<string | null> {
  const held = appContext().token;
  if (!held) return null;
  if (force || Date.parse(held.expiresAt) - Date.now() < RENEW_BEFORE_MS) {
    renewing ??= renew(held).finally(() => {
      renewing = undefined;
    });
    const fresh = await renewing;
    return fresh ? `Bearer ${fresh.token}` : null;
  }
  return `Bearer ${held.token}`;
}

/** Whether the page is sandboxed and acts with a token: an app written as code. */
export const sandboxed = () => appContext().token !== undefined;

/** How often a request is tried again when the platform is busy, and the longest wait between. */
const BUSY_RETRIES = 2;
const BUSY_WAIT_LIMIT_MS = 5000;

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const send = async (force = false) => {
    const authorization = await appAuthorization(force);
    return fetch(`${appContext().api}${path}`, {
      method,
      // A sandboxed page has no cookie of its own to send; one made by the console's page is never its.
      credentials: sandboxed() ? "omit" : "same-origin",
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(authorization ? { authorization } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };
  let response = await send();
  // A token that ended while the page slept is renewed once, if the sign-in it stands on lasts.
  if (response.status === 401 && appContext().token) response = await send(true);
  // Busy: nothing was done, and the platform says when to try again.
  for (let attempt = 0; attempt < BUSY_RETRIES; attempt += 1) {
    const after = response.headers.get("retry-after");
    if (response.status !== 503 || !after) break;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min((Number(after) || 1) * 1000, BUSY_WAIT_LIMIT_MS)),
    );
    response = await send();
  }
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text === "" ? null : JSON.parse(text);
  } catch {
    parsed = text;
  }
  if (!response.ok) {
    throw new ApiError(
      response.status,
      typeof parsed === "object" && parsed !== null ? parsed : {},
    );
  }
  return parsed as T;
}

/**
 * The platform's public API, for anything the helpers below do not cover.
 * Paths are as in the API description, without the `/api/v1` prefix.
 */
export const api = {
  get: <T = unknown>(path: string) => call<T>("GET", path),
  post: <T = unknown>(path: string, body?: unknown) => call<T>("POST", path, body ?? {}),
  put: <T = unknown>(path: string, body?: unknown) => call<T>("PUT", path, body ?? {}),
  patch: <T = unknown>(path: string, body?: unknown) => call<T>("PATCH", path, body ?? {}),
  delete: <T = unknown>(path: string) => call<T>("DELETE", path),
};

const workspacePath = () => {
  const { tenant, workspace } = appContext();
  return `/tenants/${tenant.id}/workspaces/${workspace.id}`;
};

// ----- Tables -----

/** A condition on rows. Combine conditions with `and` and `or`. */
export type Filter =
  | { and: Filter[] }
  | { or: Filter[] }
  | {
      column: string;
      /** Default `eq`. */
      op?:
        | "eq"
        | "ne"
        | "gt"
        | "gte"
        | "lt"
        | "lte"
        | "in"
        | "has"
        | "contains"
        | "not_contains"
        | "is_null";
      value?: unknown;
    };

export interface FindOptions {
  filter?: Filter;
  /** Column names. A leading minus sorts that column downwards. */
  sort?: string[];
  /** At most 1,000. Default 50. */
  limit?: number;
  /** `nextCursor` from the page before. */
  cursor?: string;
}

export interface Page<Row> {
  items: Row[];
  /** Pass it back as `cursor` for the next page. Null on the last. */
  nextCursor: string | null;
}

export interface AggregateOptions {
  /**
   * Columns to group by, up to three. A date or a time can be gathered into
   * periods: `"created_at:month"`, with `day`, `week`, `month` or `year`.
   */
  group?: string[];
  /**
   * Totals to work out, up to five: `"count"`, `"count:column"`, `"sum:column"`,
   * `"avg:column"`, `"min:column"`, `"max:column"`. Without any, rows are counted.
   */
  measures?: string[];
  filter?: Filter;
  /** Names as they come back, a group's or a total's. A leading minus sorts downwards. */
  sort?: string[];
  /** The most groups to return. At most 1,000. Default 200. */
  limit?: number;
}

/**
 * Totals, one item for each group. With no groups there is one item.
 *
 * `values` is keyed by the measure as it was asked for: `"count"`,
 * `"sum:total"`. A count, a sum and an average are always numbers, or null
 * when no row had a value. A least or a most is a value of its column, so it
 * may be text or a date. `totalOf` reads one number for you.
 */
export interface Aggregated {
  items: { by: Record<string, unknown>; values: Record<string, number | string | null> }[];
  /** True when there were more groups than `limit`. */
  truncated: boolean;
}

/**
 * One measure as a number, added up over every group: the figure for a page's
 * headline. A missing or null value counts as 0.
 *
 *     const owed = totalOf(await table("invoices").aggregate({ measures: ["sum:total"] }), "sum:total");
 */
export function totalOf(result: Aggregated, measure: string): number {
  return result.items.reduce((sum, item) => {
    const value = Number(item.values[measure] ?? 0);
    return sum + (Number.isFinite(value) ? value : 0);
  }, 0);
}

/** Anything that carries a table's row types: what `defineTable` returns. */
interface TableTypes {
  readonly __row?: unknown;
  readonly __insert?: unknown;
}
type Known<T> = unknown extends T ? Record<string, unknown> : NonNullable<T>;
type RowOf<T> = T extends { readonly __row?: infer Row } ? Known<Row> : Record<string, unknown>;
type InsertOf<T> = T extends { readonly __insert?: infer Insert }
  ? Known<Insert>
  : Record<string, unknown>;

/** Reads and writes the rows of one table, as the person using the app. */
export interface AppTable<Row, Insert> {
  /**
   * The rows, as many as `limit` (default 50). The table's row policy decides
   * which rows the person sees. It answers what a script's `find()` answers.
   */
  find(options?: FindOptions): Promise<Row[]>;
  /** One page of rows, and the cursor of the next page, for going through many. */
  page(options?: FindOptions): Promise<Page<Row>>;
  /** The row with this ID, or null when there is none the person may see. */
  get(id: string): Promise<Row | null>;
  insert(row: Insert): Promise<Row>;
  /** Up to 1,000 rows. Either all are inserted or none. */
  insertMany(rows: Insert[]): Promise<Row[]>;
  update(id: string, changes: Partial<Insert>): Promise<Row>;
  delete(id: string): Promise<void>;
  /**
   * Counts, sums, averages, the least and the most, over the rows the person
   * may see, or over groups of them.
   */
  aggregate(options?: AggregateOptions): Promise<Aggregated>;
}

/**
 * A table of the app's workspace, by its path. For typed rows, give the type of
 * the table's definition, imported as a type so that none of the repository's
 * server code reaches the browser:
 *
 *     import type { orders } from "../../src/index.ts";
 *     const rows = await table<typeof orders>("orders").find();
 *
 * `find()` answers the rows, as a script's does; `page()` answers a page and
 * the cursor of the next one.
 */
export function table<Definition extends TableTypes = TableTypes>(
  path: string,
): AppTable<RowOf<Definition>, InsertOf<Definition>> {
  type Row = RowOf<Definition>;
  type Insert = InsertOf<Definition>;
  const rows = () => `${workspacePath()}/rows/${path}`;
  const row = (id: string) => `${workspacePath()}/row/${encodeURIComponent(id)}/${path}`;
  const page = (options: FindOptions = {}) => {
    const query = new URLSearchParams();
    if (options.filter) query.set("filter", JSON.stringify(options.filter));
    if (options.sort?.length) query.set("sort", options.sort.join(","));
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    if (options.cursor) query.set("cursor", options.cursor);
    const text = query.toString();
    return api.get<Page<Row>>(`${rows()}${text ? `?${text}` : ""}`);
  };
  return {
    async find(options = {}) {
      return (await page(options)).items;
    },
    page,
    async get(id) {
      try {
        return await api.get<Row>(row(id));
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    async insert(values: Insert) {
      const created = await api.post<{ items: Row[] }>(rows(), values);
      return created.items[0] as Row;
    },
    async insertMany(values: Insert[]) {
      return (await api.post<{ items: Row[] }>(rows(), { rows: values })).items;
    },
    update: (id, changes) => api.patch<Row>(row(id), changes),
    async delete(id) {
      await api.delete(row(id));
    },
    aggregate(options = {}) {
      const query = new URLSearchParams();
      if (options.group?.length) query.set("group", options.group.join(","));
      if (options.measures?.length) query.set("measure", options.measures.join(","));
      if (options.filter) query.set("filter", JSON.stringify(options.filter));
      if (options.sort?.length) query.set("sort", options.sort.join(","));
      if (options.limit !== undefined) query.set("limit", String(options.limit));
      const text = query.toString();
      return api.get<Aggregated>(`${workspacePath()}/aggregate/${path}${text ? `?${text}` : ""}`);
    },
  };
}

// ----- Scripts -----

export interface Run<Output = unknown> {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  output: Output | null;
  error: { message: string } | null;
}

/** A run that ended without succeeding. */
export class RunError extends Error {
  readonly run: Run;
  constructor(run: Run) {
    super(run.error?.message ?? `The run ended as ${run.status}.`);
    this.name = "RunError";
    this.run = run;
  }
}

const ENDED = new Set(["succeeded", "failed", "cancelled"]);
/** With the stream open, a change ends the wait; this is only the look taken in case one was missed. */
const BACKSTOP_MS = 5000;

/** Waits for the next change of a run, then for longer and longer between looks when there is no stream. */
async function nextLook(id: string, pause: number, deadline: number): Promise<number> {
  const left = Math.max(0, deadline - Date.now());
  await changeOf(id, Math.min(runStream.connected ? BACKSTOP_MS : pause, left + 1));
  return Math.min(pause * 1.5, 2000);
}

/**
 * Starts a script and waits for what it returns. The script runs on a worker,
 * as itself. It can read who started it from `ctx.run.startedBy` and act for
 * that person. The person needs `run:write` on the script.
 *
 * Throws `RunError` when the run fails, and when it has not ended after
 * `timeoutMs` (default 60 seconds). The run itself goes on. It learns that the
 * run ended from the platform's stream as it happens, and looks now and then
 * where there is no stream.
 */
export async function runScript<Output = unknown>(
  script: string,
  input: unknown = {},
  options: { timeoutMs?: number; idempotencyKey?: string } = {},
): Promise<Output> {
  const runs = `${workspacePath()}/runs`;
  let run = await api.post<Run<Output>>(runs, {
    script,
    input,
    ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
  });
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  let pause = 200;
  while (!ENDED.has(run.status)) {
    if (Date.now() > deadline) {
      throw new RunError({
        ...run,
        error: { message: "The script is still running. Try again in a moment." },
      });
    }
    pause = await nextLook(run.id, pause, deadline);
    run = await api.get<Run<Output>>(`${runs}/${run.id}`);
  }
  if (run.status !== "succeeded") throw new RunError(run);
  return run.output as Output;
}

/** A run this person started: whether it has ended, and what it gave. */
export async function scriptRun<Output = unknown>(id: string): Promise<Run<Output>> {
  return api.get<Run<Output>>(`${workspacePath()}/runs/${id}`);
}

/** A flow run as an app sees it: how it ended and what it gave. */
export interface FlowRun<Output = unknown> {
  id: string;
  flow: string;
  status: "running" | "succeeded" | "failed" | "cancelled";
  output?: Output;
  error?: { message: string } | null;
}

/** Thrown by `runFlow` when the flow fails, is canceled, or has not ended in time. */
export class FlowRunError extends Error {
  constructor(readonly flowRun: FlowRun) {
    super(flowRun.error?.message ?? `The flow ended as ${flowRun.status}.`);
    this.name = "FlowRunError";
  }
}

/**
 * Starts a flow from its manual trigger and returns at once, with the flow
 * run's ID. A flow can wait for hours, for an approval or a delay, so an app
 * usually starts one and says that it has started. Read it later with
 * `flowRun`. The person needs `flow_run:write` on the flow.
 */
export async function startFlow(
  flow: string,
  input: unknown = {},
  options: { idempotencyKey?: string } = {},
): Promise<FlowRun> {
  return api.post<FlowRun>(`${workspacePath()}/flow-runs`, {
    flow,
    input,
    ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
  });
}

/** A flow run this person started: whether it has ended, and what it gave. */
export async function flowRun<Output = unknown>(id: string): Promise<FlowRun<Output>> {
  return api.get<FlowRun<Output>>(`${workspacePath()}/flow-runs/${id}`);
}

/**
 * Starts a flow and waits for what it gives. For a flow that ends within
 * seconds. Throws `FlowRunError` when it fails, and when it has not ended
 * after `timeoutMs` (default 60 seconds). The flow itself goes on.
 */
export async function runFlow<Output = unknown>(
  flow: string,
  input: unknown = {},
  options: { timeoutMs?: number; idempotencyKey?: string } = {},
): Promise<Output> {
  let run = (await startFlow(flow, input, options)) as FlowRun<Output>;
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  let pause = 200;
  while (run.status === "running") {
    if (Date.now() > deadline) {
      throw new FlowRunError({
        ...run,
        error: { message: "The flow is still running. Look again in a moment." },
      });
    }
    pause = await nextLook(run.id, pause, deadline);
    run = await flowRun<Output>(run.id);
  }
  if (run.status !== "succeeded") throw new FlowRunError(run);
  return run.output as Output;
}

// ----- What the workspace's words mean -----

/** A page of a docs app the person may open, and where it is served. */
export interface DocPage {
  /** The docs app the page is in, by the app's path. */
  app: string;
  /** The page, by its path in the workspace. */
  path: string;
  title: string;
  url: string;
}

/** A glossary term the workspace's documentation defines. */
export interface Term {
  id: string;
  /** The term as it is written in text. */
  term: string;
  aliases: string[];
  /** What it means, in plain text. */
  short: string;
  /** Where to read more. */
  page: DocPage | null;
}

/** What a resource of the workspace is for. */
export interface Described {
  kind: string;
  path: string;
  title: string | null;
  description: string | null;
  /** For a table: its columns that say what they hold. */
  columns?: { name: string; description: string }[];
}

export interface Terms {
  terms: Term[];
  resources: Described[];
  /** The pages that say they document a resource. */
  attachments: { kind: string; resource: string; page: DocPage }[];
  /** The pages that add notes to a topic of the product's own help. */
  extensions: { topic: string; page: DocPage }[];
  /** The names the workspace's documentation gives its own pages. */
  topics: { topic: string; page: DocPage }[];
}

/**
 * The glossary terms of the app's workspace, what its tables, columns,
 * scripts and flows are for, and the pages of documentation that go with
 * them, as far as the person using the app may know: a table's and its
 * columns' when they may read its rows, a script's or a flow's when they may
 * start it, a page when they may open the docs app it is in. Nothing is said
 * of anything else.
 */
export function terms(): Promise<Terms> {
  return api.get(`${workspacePath()}/terms`);
}

/**
 * Where the page of documentation with a topic is served, for a link to help
 * from an app: `helpUrl("support-refunds")`. Null when no page has that topic,
 * or the person may not open it. The topic stays the same when the page moves.
 */
export async function helpUrl(topic: string): Promise<string | null> {
  const found = (await terms()).topics.find((one) => one.topic === topic);
  return found?.page.url ?? null;
}

// ----- Who is using the app -----

export interface Session {
  /** Who it is. An end user's `groups` and `attributes` are filled in. */
  principal: Principal;
  /** Whether people may make their own account in this tenant. */
  signUp: boolean;
}

/** Who is using the app now. The page's own context says who it was served to. */
export function session(): Promise<Session> {
  return api.get<Session>(`/tenants/${appContext().tenant.id}/session`);
}

const here = () => `${globalThis.location.pathname}${globalThis.location.search}`;

/** The address of the sign-in page, which sends the person back to where they are now. */
export function signInUrl(returnTo: string = here()): string {
  return `${appContext().portal}/sign-in?return=${encodeURIComponent(returnTo)}`;
}

/** The address that signs a member of staff in to this app. */
export function staffSignInUrl(returnTo: string = here()): string {
  return `${appContext().portal}/staff?return=${encodeURIComponent(returnTo)}`;
}

/** Ends the person's sign-in to this tenant's apps. A member's console session is left alone. */
export async function signOut(): Promise<void> {
  await api.post(`/tenants/${appContext().tenant.id}/end-user-auth/sign-out`);
  // The sign-in the token stood on has ended; a sandboxed page now calls as no one.
  const context = appContext();
  if (context.token) context.token = null;
}

/**
 * The address of the tenant's logo, or null when it has none, so a page never
 * shows a broken image. A page served by an older platform does not say, and
 * gets the address.
 */
export function logoUrl(): string | null {
  const context = appContext();
  if (context.tenant.logo === false) return null;
  const { id, logoVersion } = context.tenant;
  return `${context.api}/tenants/${id}/portal/logo${logoVersion ? `?v=${logoVersion}` : ""}`;
}
