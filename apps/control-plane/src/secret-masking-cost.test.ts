import { randomBytes, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  type AdapterOptions,
  type ProviderAdapter,
  SCRIPTED_KEY,
  type ScriptEvent,
  type ScriptTurn,
  scriptedAdapter,
} from "@volvel/assistant";
import { type Bundle, bundleDigest } from "@volvel/manifest";
import { Worker } from "@volvel/worker";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { redactText } from "./kernel/execution/redact.js";
import { sealRow } from "./kernel/execution/sealed.js";
import { forgetHeld, heldKnown, servedValues } from "./kernel/execution/served.js";
import { setSecret } from "./kernel/secrets.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Masking by every value a workspace holds stays cheap in a workspace that holds many: 2,000
 * secrets and 800 connections with a credential and OAuth tokens. The values are read and made
 * ready once, and again only when they change: reads at once share one read, and a write adds
 * its values to those made before.
 *
 * What is checked is work, not time, which on a busy machine says how busy it is: how many sealed
 * values were opened, and the processor time of this thread beside that of one whole read
 * (`cold`). With `MASKING_TIMES` set to a file, the times are written there, for a person to read.
 */

const PASSWORD = "a-good-long-password";
const SECRETS = 2000;
const CONNECTIONS = 800;

let t: TestApp;
let url: string;
let tenant: string;
let dev: string;
let alice: Client;
let worker: Worker;
let working: Promise<unknown>;
let runId: string;
let busy: string;

const turns: ScriptTurn[] = [];
const say = (text: string, ...steps: ScriptEvent[][]) => {
  for (const events of steps) turns.push({ when: "contains", text, events });
};
const standIn = (options: AdapterOptions): ProviderAdapter => ({
  ...scriptedAdapter({ script: { turns }, fetch: options.fetch }),
  id: "anthropic",
});

const times: Record<string, number> = {};

/** The processor time this thread has used, in ms: none passes while the machine runs others. */
const used = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};
/** The processor time of `work`, and the most that passed between two turns of the event loop. */
async function worked(work: () => Promise<unknown>) {
  let longest = 0;
  const start = used();
  let last = start;
  const ticker = setInterval(() => {
    const now = used();
    longest = Math.max(longest, now - last);
    last = now;
  }, 1);
  try {
    await work();
    // The turn after the work, which it may have held.
    await new Promise((resolve) => setTimeout(resolve, 5));
  } finally {
    clearInterval(ticker);
  }
  return { all: used() - start, longest };
}
/** How many sealed values `work` opened. */
async function openedBy(work: () => Promise<unknown>): Promise<number> {
  const decrypt = vi.spyOn(t.kernel.vault, "decrypt");
  try {
    await work();
    return decrypt.mock.calls.length;
  } finally {
    decrypt.mockRestore();
  }
}
/** Each connection keeps a credential and its tokens. */
const HELD = SECRETS + 2 * CONNECTIONS;
/** Reads every value of the workspace, and makes them ready, as the first answer after a start does. */
const coldRead = async () => {
  forgetHeld();
  redactText(
    "a first line",
    await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: dev }),
  );
};

const timed = async (label: string, work: () => Promise<unknown>, rounds = 5) => {
  await work();
  const start = performance.now();
  for (let i = 0; i < rounds; i++) await work();
  times[label] = Math.round((performance.now() - start) / rounds);
  return times[label] as number;
};

function bundle(): Bundle {
  const unsigned = {
    formatVersion: 5 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      {
        kind: "script",
        schemaVersion: 1,
        path: "cost/plain",
        ownership: "code" as const,
        body: {
          entry: "plain",
          input: { type: "object" },
          output: { type: "object" },
          timeoutSeconds: 30,
          retries: { limit: 0, delaySeconds: 0, backoff: false },
          uses: { connections: [], secrets: [], variables: [] },
        },
      },
    ],
    code: `export const plain = { execute: async (input, ctx) => {
  for (let i = 0; i < 50; i++) ctx.log.info("line " + i);
  return { note: "done", when: new Date().toISOString(), ref: "ref-" + Math.random().toString(36).slice(2) };
} };`,
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
}

const ws = (w = dev) => `/tenants/${tenant}/workspaces/${w}`;

async function ask(conversation: string, text: string) {
  const payload = JSON.stringify({ text, context: { area: "operate", workspaceId: dev } });
  const path = `/api/v1/tenants/${tenant}/assistant/conversations/${conversation}/messages`;
  return new Promise<number>((resolve, reject) => {
    const req = httpRequest(`${url}${path}`, {
      method: "POST",
      headers: {
        ...alice.headers,
        origin: t.config.publicUrl,
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
      },
    });
    req.on("response", (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

beforeAll(async () => {
  PROVIDER_ADAPTERS.anthropic = standIn;
  t = await startTestApp({ version: "0.5.0" });
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const aliceId = (
    await t.admin.post(`/tenants/${tenant}/members`, {
      email: "alice@acme.example",
      name: "alice",
      password: PASSWORD,
    })
  ).body.id;
  for (const roleId of [roles.tenant_admin, roles.assistant_user]) {
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: aliceId,
      roleId,
    });
  }
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;

  busy = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "busy", name: "Busy", type: "dev" })
  ).body.id;

  await t.db.transaction().execute(async (trx) => {
    for (let i = 0; i < SECRETS; i++) {
      for (const workspaceId of [dev, busy]) {
        await setSecret(
          trx,
          t.kernel.vault,
          { tenantId: tenant, workspaceId, name: `S${i}` },
          randomBytes(24).toString("base64"),
        );
      }
    }
    for (let i = 0; i < CONNECTIONS; i++) {
      const id = randomUUID();
      const row = { tenantId: tenant, workspaceId: dev, rowId: id, path: `c/conn${i}` };
      await trx
        .insertInto("connection_binding")
        .values({
          id,
          tenant_id: tenant,
          workspace_id: dev,
          path: row.path,
          config: JSON.stringify({}),
          credential: await sealRow(
            t.kernel,
            trx,
            "connection",
            row,
            randomBytes(24).toString("base64"),
          ),
          oauth_tokens: await sealRow(
            t.kernel,
            trx,
            "connection-oauth",
            row,
            JSON.stringify({
              accessToken: randomBytes(24).toString("hex"),
              refreshToken: randomBytes(24).toString("hex"),
            }),
          ),
          updated_at: new Date(),
        })
        .execute();
    }
  });

  const uploaded = await alice.post(`${ws()}/bundles`, bundle());
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  expect((await alice.post(`${ws()}/deployments`, { bundleId: uploaded.body.id })).status).toBe(
    201,
  );
  await alice.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: SCRIPTED_KEY,
    model: "scripted-quick",
    enabled: true,
  });
  const credential = await alice.post(`/tenants/${tenant}/worker-credentials`, { name: "test" });
  worker = new Worker({ url, token: credential.body.token, claimWaitSeconds: 1 });
  working = worker.run();
  runId = (await alice.post(`${ws()}/runs`, { script: "cost/plain", input: {} })).body.id;
  for (let i = 0; i < 600; i++) {
    const run = (await alice.get(`${ws()}/runs/${runId}`)).body;
    if (!["queued", "running"].includes(run.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}, 600_000);

afterAll(async () => {
  Reflect.deleteProperty(PROVIDER_ADAPTERS, "anthropic");
  worker?.stop();
  await working;
  await t?.stop();
  if (process.env.MASKING_TIMES) {
    appendFileSync(process.env.MASKING_TIMES, `${JSON.stringify(times)}\n`);
  }
});

test("a workspace of 2,000 secrets and 800 connections is read once, and not for each answer", async () => {
  const run = await t.db
    .selectFrom("run")
    .selectAll()
    .where("id", "=", runId)
    .executeTakeFirstOrThrow();
  expect(run.status).toBe("succeeded");
  expect(await openedBy(coldRead)).toBe(HELD);
  const cold = (await worked(coldRead)).all;
  times["cold read, processor time"] = Math.round(cold);
  /** One of these opens next to no sealed value, and is a small part of the work of a cold read. */
  const light = async (label: string, work: () => Promise<unknown>) => {
    await timed(label, work);
    expect(await openedBy(work), label).toBeLessThan(10);
    const costs: number[] = [];
    for (let i = 0; i < 3; i++) costs.push((await worked(work)).all);
    times[`${label}, processor time`] = Math.round(Math.min(...costs));
    expect(Math.min(...costs), label).toBeLessThan(cold / 2);
  };
  await light("GET run", async () => {
    expect((await alice.get(`${ws()}/runs/${runId}`)).status).toBe(200);
  });
  // A worker's log batch, as its route stores it: the values, then each line masked.
  await light("log batch of 100 lines", async () => {
    const known = await servedValues(t.kernel, t.db, run);
    for (let i = 0; i < 100; i++) redactText(`line ${i} ${"x".repeat(200)}`, known);
  });
  const id = (await alice.post(`/tenants/${tenant}/assistant/conversations`, { workspaceId: dev }))
    .body.id as string;
  let round = 0;
  await light("assistant reply with one read", async () => {
    round++;
    say(
      `read it ${round}`,
      [{ type: "tool_call", id: `read_${round}`, name: "read_run", input: { runId } }],
      [{ type: "text", text: "Read." }],
    );
    expect(await ask(id, `read it ${round}`)).toBe(200);
  });
  await light("GET conversation", async () => {
    expect((await alice.get(`/tenants/${tenant}/assistant/conversations/${id}`)).status).toBe(200);
  });
}, 600_000);

test("forty reads at once, just after a secret is written, share one read and mask it", async () => {
  const run = (await alice.get(`${ws()}/runs/${runId}`)).body;
  // A value the run shows: written as a secret now, it is masked in the next answer.
  const shown = run.output.ref as string;
  expect(shown.length).toBeGreaterThanOrEqual(8);
  expect((await alice.put(`${ws()}/secrets/JUST_WRITTEN`, { value: shown })).status).toBe(204);
  const start = performance.now();
  let answers: Awaited<ReturnType<Client["get"]>>[] = [];
  const opened = await openedBy(async () => {
    answers = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        alice.get(i % 2 === 0 ? `${ws()}/runs/${runId}` : `${ws()}/runs/${runId}/logs`),
      ),
    );
  });
  times["40 reads at once after a write"] = Math.round(performance.now() - start);
  for (const answer of answers) {
    expect(answer.status).toBe(200);
    expect(JSON.stringify(answer.body)).not.toContain(shown);
  }
  expect(JSON.stringify(answers[0]?.body)).toContain("[redacted]");
  // Each value once, the new one too: not once for each of the forty.
  expect(opened).toBeGreaterThan(HELD);
  expect(opened).toBeLessThan(HELD * 2);
  await alice.delete(`${ws()}/secrets/JUST_WRITTEN`);
}, 120_000);

test("secrets written over and over in one workspace do not slow reads in another", async () => {
  const read = async () => {
    const start = performance.now();
    expect((await alice.get(`${ws()}/runs/${runId}`)).status).toBe(200);
    return performance.now() - start;
  };
  await read();
  const held = () => heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: dev });
  const before = await held();
  const quiet: number[] = [];
  for (let i = 0; i < 10; i++) quiet.push(await read());
  let writing = true;
  let written = 0;
  const writes = (async () => {
    let i = 0;
    while (writing) {
      i++;
      await alice.put(`${ws(busy)}/secrets/LOOP${i % 5}`, {
        value: randomBytes(24).toString("hex"),
      });
      const known = await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: busy });
      redactText(`a line of the busy workspace ${i}`, known);
      written = i;
    }
  })();
  const loud: number[] = [];
  try {
    // Ten reads, and as many more as it takes for two writes to end among them: on a slow machine
    // ten reads can be over before the second write is.
    const { all, longest } = await worked(async () => {
      while (loud.length < 10 || written < 2) loud.push(await read());
    });
    times["longest hold while another workspace writes, processor time"] = Math.round(longest);
    // The other workspace's values are read in slices, between which this one's reads are answered.
    expect(longest).toBeLessThan(all / 4);
  } finally {
    writing = false;
  }
  await writes;
  // This workspace's values were not read again.
  expect(await held()).toBe(before);
  const average = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
  times["GET run, quiet"] = Math.round(average(quiet));
  times["GET run, while another workspace writes"] = Math.round(average(loud));
  times["writes meanwhile"] = written;
}, 300_000);

test("making a large workspace's values ready never holds the event loop for long", async () => {
  const { all, longest } = await worked(coldRead);
  times["cold read of 2,000 secrets and 800 connections, processor time"] = Math.round(all);
  times["longest hold of the event loop meanwhile, processor time"] = Math.round(longest);
  // The read is made in slices: no turn of the event loop does a large part of its work.
  expect(longest).toBeLessThan(all / 4);
}, 120_000);

test("another tenant's large workspaces do not push out this tenant's values", async () => {
  const held = () => heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: dev });
  const before = await held();
  const other = (await t.admin.post("/tenants", { slug: "globex", name: "Globex" })).body
    .id as string;
  const adminRole = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${other}/access-grants`, { reason: "Setup", roleId: adminRole.id });
  const big: string[] = [];
  for (let w = 0; w < 4; w++) {
    const made = await t.admin.post(`/tenants/${other}/workspaces`, {
      slug: `big${w}`,
      name: `Big ${w}`,
      type: "dev",
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const workspaceId = made.body.id as string;
    big.push(workspaceId);
    await t.db.transaction().execute(async (trx) => {
      for (let i = 0; i < 60; i++) {
        await setSecret(
          trx,
          t.kernel.vault,
          { tenantId: other, workspaceId, name: `B${i}` },
          randomBytes(48 * 1024)
            .toString("base64")
            .slice(0, 64 * 1024),
        );
      }
    });
  }
  for (let round = 0; round < 2; round++) {
    for (const workspaceId of big) {
      const known = await heldKnown(t.kernel, t.db, { tenantId: other, workspaceId });
      redactText("a line", known);
    }
  }
  // The same set, not one read again.
  expect(await openedBy(held)).toBe(0);
  expect(await held()).toBe(before);
}, 600_000);

test("a workspace of 1,500 values of 64 KB keeps the memory masking takes bounded", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const memory = () => {
    collect();
    const now = process.memoryUsage();
    return now.heapUsed + now.arrayBuffers;
  };
  const made = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: "huge",
    name: "Huge",
    type: "dev",
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const huge = made.body.id as string;
  await t.db.transaction().execute(async (trx) => {
    for (let i = 0; i < 1500; i++) {
      const value = randomBytes(48 * 1024).toString("base64");
      await setSecret(
        trx,
        t.kernel.vault,
        { tenantId: tenant, workspaceId: huge, name: `H${i}` },
        value,
      );
    }
  });
  const before = memory();
  const start = performance.now();
  let known: Awaited<ReturnType<typeof heldKnown>> = [];
  const { all, longest } = await worked(async () => {
    known = await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: huge });
  });
  times["longest hold of the event loop while they are read, processor time"] = Math.round(longest);
  // Most of what holds it is collecting the memory the values took while they were read.
  expect(longest).toBeLessThan(all / 2);
  redactText("a first line", known);
  times["read of 1,500 values of 64 KB"] = Math.round(performance.now() - start);
  const grown = memory() - before;
  times["memory kept for them, MB"] = Math.round(grown / 1e6);
  // At most 4 M characters are looked for in a workspace, about 100 MB ready to mask with.
  expect(grown).toBeLessThan(160 * 1024 * 1024);
}, 600_000);
