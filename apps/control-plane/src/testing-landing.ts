import { sql } from "@volvel/db";
import type { BundleManifest } from "@volvel/manifest";
import { httpLanding } from "@volvel/worker";
import { workspaceSchema } from "./kernel/data/apply.js";
import { runModelJobs, settleModelJobs } from "./kernel/pipelines.js";
import type { TestApp } from "./testing.js";
import { manifest, place, until } from "./testing-flows.js";

/** For tests: code models whose rows a worker lands, with the worker played by the test. */

export type Row = { region: string; amount: number };
export const LANDED_MODES = ["replace", "append", "merge"] as const;
export type LandedMode = (typeof LANDED_MODES)[number];

/** A code model that gives a region and an amount, tried again twice when its code is lost. */
export const codeModel = (path: string, mode: LandedMode): BundleManifest =>
  manifest("model", path, {
    language: "typescript",
    entry: "work",
    output: {
      type: "object",
      properties: { region: { type: "string" }, amount: { type: "integer" } },
      "x-order": ["region", "amount"],
    },
    reads: [],
    writeMode: mode,
    retries: { limit: 2, delaySeconds: 0, backoff: false },
    ...(mode === "merge" ? { mergeKey: ["region"] } : {}),
  });

export interface Taken {
  runId: string;
  attempt: number;
}

const sorted = (rows: readonly Row[]) =>
  rows
    .map((row) => ({ region: row.region, amount: row.amount }))
    .sort((a, b) => a.region.localeCompare(b.region) || a.amount - b.amount);

/** What one run that gives `rows` leaves of a table that held `before`. */
export function after(mode: LandedMode, before: Row[], rows: Row[]): Row[] {
  if (mode === "replace") return sorted(rows);
  if (mode === "append") return sorted([...before, ...rows]);
  const given = new Set(rows.map((row) => row.region));
  return sorted([...before.filter((row) => !given.has(row.region)), ...rows]);
}

export async function placeWithWorker(t: TestApp, models: BundleManifest[]) {
  const p = await place(t, models);
  const made = await t.admin.post(`/tenants/${p.tenant}/worker-credentials`, {
    name: "lands",
    workspaceId: p.workspace,
  });
  const token = made.body.token as string;

  /** `fetch`, answered by the app in this process. */
  const inProcess: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body;
    const answer = await t.app.inject({
      method: (init?.method ?? "GET") as "GET",
      url: url.pathname + url.search,
      headers: init?.headers as Record<string, string>,
      ...(body === undefined || body === null
        ? {}
        : { payload: typeof body === "string" ? body : Buffer.from(body as Uint8Array) }),
    });
    return new Response(answer.statusCode === 204 ? null : new Uint8Array(answer.rawPayload), {
      status: answer.statusCode,
      headers: Object.entries(answer.headers).map(([name, value]) => [name, String(value)]),
    });
  };
  const asWorker = async (path: string, body: object) => {
    const said = await t.app.inject({
      method: "POST",
      url: `/api/v1/worker${path}`,
      headers: { authorization: `Bearer ${token}` },
      payload: body,
    });
    return { status: said.statusCode, body: said.body ? said.json() : undefined };
  };
  /** The control plane's step for models, to its end. */
  const step = async () => {
    await runModelJobs(t.kernel);
    await settleModelJobs(t.kernel);
  };
  const claim = async (): Promise<Taken | undefined> =>
    (
      await asWorker("/claim", {
        workerId: "018f0000-0000-7000-8000-0000000006a9",
        waitSeconds: 0,
        kinds: ["run"],
      })
    ).body?.job;

  /** Starts a model, and takes its run as a worker does. */
  async function underWay(path: string) {
    const started = await t.admin.post(`${p.ws}/models/run`, { model: path });
    if (started.status !== 201) throw new Error(JSON.stringify(started.body));
    const job = await until(async () => {
      await step();
      return claim();
    });
    const { model_run_id: modelRunId } = await t.db
      .selectFrom("run")
      .select("model_run_id")
      .where("id", "=", job.runId)
      .executeTakeFirstOrThrow();
    return { job, modelRunId: modelRunId as string };
  }

  /** Runs the queued writes, and gives the model run's record once it has ended. */
  const written = (modelRunId: string) =>
    until(async () => {
      await step();
      const run = await t.db
        .selectFrom("model_run")
        .selectAll()
        .where("id", "=", modelRunId)
        .executeTakeFirstOrThrow();
      return run.finished_at ? run : undefined;
    });

  /** The rows of a model's table, read beside the platform. */
  async function rowsOf(path: string): Promise<Row[]> {
    const { owner } = await t.kernel.data.forTenant(p.tenant);
    const table = await owner
      .selectFrom("data_table")
      .select(["id", "physical_name"])
      .where("workspace_id", "=", p.workspace)
      .where("name", "=", path)
      .executeTakeFirstOrThrow();
    const columns = await owner
      .selectFrom("data_column")
      .select(["name", "physical_name"])
      .where("table_id", "=", table.id)
      .execute();
    const at = (name: string) =>
      sql.id(columns.find((one) => one.name === name)?.physical_name as string);
    const { rows } = await sql<Row>`
      select ${at("region")} as region, ${at("amount")}::int as amount
      from ${sql.id(workspaceSchema(p.workspace), table.physical_name)}
    `.execute(owner);
    return sorted(rows);
  }

  /** What a worker's code lands through, over the network given. */
  const landing = (job: Taken, send: typeof fetch = inProcess) =>
    httpLanding({
      url: "http://control-plane.test",
      token,
      holder: `/runs/${job.runId}`,
      attempt: job.attempt,
      fetch: send,
    });

  return { ...p, asWorker, claim, inProcess, landing, rowsOf, step, underWay, written };
}
