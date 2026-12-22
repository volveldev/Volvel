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
import { afterAll, beforeAll, expect, test } from "vitest";
import { PROVIDER_ADAPTERS } from "./kernel/assistant.js";
import { redactText } from "./kernel/execution/redact.js";
import { sealRow } from "./kernel/execution/sealed.js";
import { forgetHeld, heldKnown, servedValues } from "./kernel/execution/served.js";
import { setSecret } from "./kernel/secrets.js";
import { type Client, startTestApp, type TestApp } from "./testing.js";

/**
 * Masking by every value a workspace holds stays quick in a workspace that holds many: 2,000
 * secrets and 800 connections with a credential and OAuth tokens. The values are read and made
 * ready once, and again only when they change: reads at once share one read, and a write adds
 * its values to those made before.
 *
 * With `MASKING_TIMES` set to a file, the times are written there.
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

test("a workspace of 2,000 secrets and 800 connections is masked quickly", async () => {
  const run = await t.db
    .selectFrom("run")
    .selectAll()
    .where("id", "=", runId)
    .executeTakeFirstOrThrow();
  expect(run.status).toBe("succeeded");
  const getRun = await timed("GET run", async () => {
    expect((await alice.get(`${ws()}/runs/${runId}`)).status).toBe(200);
  });
  // A worker's log batch, as its route stores it: the values, then each line masked.
  const batch = await timed("log batch of 100 lines", async () => {
    const known = await servedValues(t.kernel, t.db, run);
    for (let i = 0; i < 100; i++) redactText(`line ${i} ${"x".repeat(200)}`, known);
  });
  const id = (await alice.post(`/tenants/${tenant}/assistant/conversations`, { workspaceId: dev }))
    .body.id as string;
  let round = 0;
  const reply = await timed(
    "assistant reply with one read",
    async () => {
      round++;
      say(
        `read it ${round}`,
        [{ type: "tool_call", id: `read_${round}`, name: "read_run", input: { runId } }],
        [{ type: "text", text: "Read." }],
      );
      expect(await ask(id, `read it ${round}`)).toBe(200);
    },
    3,
  );
  const conversation = await timed("GET conversation", async () => {
    expect((await alice.get(`/tenants/${tenant}/assistant/conversations/${id}`)).status).toBe(200);
  });
  // Generous: a shared runner is slow. Reading and preparing every value each time took seconds.
  expect(getRun).toBeLessThan(1000);
  expect(batch).toBeLessThan(1000);
  expect(reply).toBeLessThan(3000);
  expect(conversation).toBeLessThan(1000);
}, 600_000);

test("forty reads at once, just after a secret is written, share one read and mask it", async () => {
  const run = (await alice.get(`${ws()}/runs/${runId}`)).body;
  // A value the run shows: written as a secret now, it is masked in the next answer.
  const shown = run.output.ref as string;
  expect(shown.length).toBeGreaterThanOrEqual(8);
  expect((await alice.put(`${ws()}/secrets/JUST_WRITTEN`, { value: shown })).status).toBe(204);
  const start = performance.now();
  const answers = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      alice.get(i % 2 === 0 ? `${ws()}/runs/${runId}` : `${ws()}/runs/${runId}/logs`),
    ),
  );
  const took = Math.round(performance.now() - start);
  times["40 reads at once after a write"] = took;
  for (const answer of answers) {
    expect(answer.status).toBe(200);
    expect(JSON.stringify(answer.body)).not.toContain(shown);
  }
  expect(JSON.stringify(answers[0]?.body)).toContain("[redacted]");
  expect(took).toBeLessThan(1000);
  await alice.delete(`${ws()}/secrets/JUST_WRITTEN`);
}, 120_000);

test("secrets written over and over in one workspace do not slow reads in another", async () => {
  const read = async () => {
    const start = performance.now();
    expect((await alice.get(`${ws()}/runs/${runId}`)).status).toBe(200);
    return performance.now() - start;
  };
  await read();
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
    while (loud.length < 10 || written < 2) loud.push(await read());
  } finally {
    writing = false;
  }
  await writes;
  const average = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
  times["GET run, quiet"] = Math.round(average(quiet));
  times["GET run, while another workspace writes"] = Math.round(average(loud));
  times["writes meanwhile"] = written;
  expect(average(loud)).toBeLessThan(Math.max(250, average(quiet) * 4));
  expect(Math.max(...loud)).toBeLessThan(1000);
}, 300_000);

test("making a large workspace's values ready never holds the event loop for long", async () => {
  forgetHeld();
  let last = performance.now();
  let longest = 0;
  const ticker = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 1);
  const start = performance.now();
  try {
    // Read, then used for a first line, as a run's answer does.
    const known = await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: dev });
    redactText("a first line", known);
    await new Promise((resolve) => setTimeout(resolve, 5));
  } finally {
    clearInterval(ticker);
  }
  times["cold read of 2,000 secrets and 800 connections"] = Math.round(performance.now() - start);
  times["longest hold of the event loop meanwhile"] = Math.round(longest);
  // The read is made in slices, so no slice holds the loop for long. The gap
  // between two ticks also holds a garbage collection and the runner's own
  // scheduling: about 30 ms on a developer's machine, and 52–56 ms on a shared
  // CI runner. The whole read takes about 450 ms here.
  expect(longest).toBeLessThan(150);
}, 120_000);

test("another tenant's large workspaces do not push out this tenant's values", async () => {
  const warm = async () => {
    const start = performance.now();
    await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: dev });
    return performance.now() - start;
  };
  await warm();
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
  const after = await warm();
  times["warm read after another tenant's 4 workspaces of 60 x 64 KB"] = Math.round(after);
  expect(after).toBeLessThan(50);
}, 600_000);

test("a workspace of 1,500 values of 64 KB keeps the memory masking takes bounded", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const used = () => {
    collect();
    const memory = process.memoryUsage();
    return memory.heapUsed + memory.arrayBuffers;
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
  const before = used();
  const start = performance.now();
  let reading = true;
  let longest = 0;
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (reading) setImmediate(tick);
  };
  setImmediate(tick);
  const known = await heldKnown(t.kernel, t.db, { tenantId: tenant, workspaceId: huge });
  reading = false;
  times["longest hold of the event loop while they are read"] = Math.round(longest);
  // Most of what holds it is collecting the memory the values took while they were read:
  // 62–66 ms on a developer's machine, and up to 254 ms on a shared CI runner. The whole
  // read takes about 1,000 ms here.
  expect(longest).toBeLessThan(500);
  redactText("a first line", known);
  times["read of 1,500 values of 64 KB"] = Math.round(performance.now() - start);
  const grown = used() - before;
  times["memory kept for them, MB"] = Math.round(grown / 1e6);
  // At most 4 M characters are looked for in a workspace, about 100 MB ready to mask with.
  expect(grown).toBeLessThan(160 * 1024 * 1024);
}, 600_000);
