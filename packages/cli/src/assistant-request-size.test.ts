import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type AssistantCall,
  type Client,
  CORE_VERSION,
  standInForAnthropic,
  startTestApp,
  type TestApp,
} from "@volvel/control-plane/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildRepository } from "./build.js";

/**
 * The fixed part of every request the assistant sends (#375): its instructions and its tools, the
 * same for every step of every reply, and most of what a step costs (78% of a six-step task on
 * Fernhill, #383). Measured here as Fernhill's practice owner, Maya, has it in the sandbox, so
 * that nothing makes it grow back unseen.
 *
 * The size is the characters of the instructions and of each tool's name, description and input
 * schema as JSON, as the provider package is given them; a token is about four of them. The test
 * fails when the whole passes `BUDGET`, and names each part that grew since `RECORDED`.
 *
 * A change that makes it smaller records the new sizes, with `RECORD_REQUEST_SIZE=1`, and lowers
 * the budget to just above the new total. One that has to make it larger says why, and raises it.
 */
// 27,763 when it was first measured (#375, after #369, #370 and #377): 2,667 of instructions and
// 46 tools. #373's patch form and #372's new reading inputs took it to 29,136 (the answers they
// save are not in this fixed part). #371's one run, start and describe, in place of a tool for
// each script and flow, took it to 21,566: 2,741 of instructions and 28 tools. The tool list alone
// has its own budget, in bytes, in `assistant-tools-fernhill.test.ts` (#370); this one is that
// list with the instructions, as the provider package is given them, so it stays above that
// budget plus the instructions. #380's four tools for the person's own dashboards (read, save, share
// and delete) took it to 23,681. #376's one draft_resource, in place of three draft tools, lowered
// it to 21,324, and #381's delete_resource and discard_draft took it to 22,176. #390 took it to
// 23,096 (+920): what the person may do, said once in the instructions (281 characters for Maya,
// under 610 for anyone) with the line that tells the model to check before it proposes, and can_i.
// It saves the steps a refused card costs. #379 took it to 24,115 (+1,019): set_up_binding, the line
// of the instructions that says never to ask for a password in the chat, and the summary's
// "set up data sources and connections" in place of "connections". #462 took it to 24,224 (+109):
// the sentence of the instructions that says a resource kept in the repository is changed there,
// so the model no longer learns it from a refused draft, a step and a card's worth of tokens.
// #409 took it to 24,519 (+295) with no new tool: models among draft_resource's and
// delete_resource's kinds and in the summary, what a model's body is, and a line saying that
// describe_table gives the model, SQL and inputs behind a table's numbers, to follow back. It saves
// a refused card on a model's first draft and the steps of finding a table's model by hand.
// #409's runs took it to 24,541 (+22), within the budget: "run models" in the summary, and "last
// run" in the describe_table line. `run` takes a model only in a workspace with models deployed,
// so Fernhill's tool list is the same bytes.
// #410 gave Fernhill a pipeline (`revenue/*`), so Maya's sandbox has models deployed and `run`
// takes one: 24,782 (+241), the `model`, `downstream` and `to` of `run` that every workspace with
// models has. Nothing in the assistant changed; the test now measures what a workspace with
// models sends.
// #531 took it to 25,156 (+374) with no new tool, for 0.11's pipelines: `run`'s `range`, so a
// backfill is the run the person already confirms on a card and Auto already gates (+201);
// draft_resource's sentence of a model's body naming an extract, history, `incremental` and a
// code model's `source` (+99), which saves a refused card on each kind's first draft; and the
// lineage line naming where a trail stops, an extract's source or a code model's connections
// (+74), which saves reading a source's rows to find out. With #562's partitions in that same
// sentence (`partition` and `keep`, +57), 25,213.
// #587 took it to 25,414 (+201) with no new tool: set_up_binding's sentence of each kind of
// database's config (MySQL has no schema, SQL Server signs in by `signIn`, both say `tls`) and
// `connector` naming the three, so a MySQL or SQL Server source is set up without a refused card
// first.
// #593 took it to 25,494 (+80) with no new tool: set_up_binding's `reach` and `pool`, bare, so a
// data source only a worker on the client's network reaches is set up by the assistant as in the
// console (decision 0024 §1).
// #629 took it to 25,592 (+98) with no new tool: draft_resource's sentence of a model's body names
// a SQL test (`type: sql`, its `name`, and `sql` selecting the rows of `this` that break its rule),
// so the assistant drafts one without a refused card first, which costs a step and a card.
// #601 left it at 25,583 (-9) with no new tool: the lineage line says describe_table gives what a
// source's change broke and never to change rows of a source said `readOnly` (+86); set_up_binding
// lost words the card and the connector list already say (-95). MySQL, SQL Server and workers-only
// sources are said in the tools' answers and refusals, not their descriptions.
// #673 took it to 25,696 (+113) with no new tool: `run`'s `upstream` and `pipeline`, so "run what it
// reads, then it" and "run the pipeline" are the runs the person confirms on a card and Auto gates,
// as the console's Run menu offers them. `run`'s sentence of a model's options was made shorter to
// carry them (+326 before).
// #686 took it to 25,878 (+182) with no new tool: the instructions say what a pipeline is (the
// models in one folder, with a page and an optional pipeline.yaml) and never to call it a folder,
// since the console, the docs and the Auto list say pipeline; `run`'s `pipeline` says it too.
// #767 took it to 26,099 (+210) with no new tool, for 0.13's folders (decision 0031, section 11):
// the instructions say what a folder is, that it is said by its title with its path, that a
// pipeline runs its sub-pipelines, and that the assistant does not move a folder (+126, in place
// of the line that said never to call a pipeline a folder); draft_resource drafts a folder's file,
// its kind and its body's three keys (+58); list_resources lists folders and each resource's
// folder, and its query matches a folder's title (+26). It saves a list of every resource to find
// what a folder's title names, and a refused card on a folder's first draft.
const BUDGET = 26_100;

const RECORDED = fileURLToPath(new URL("../assistant-request-size.json", import.meta.url));
// Fernhill whole: the sandbox, a dev workspace, takes its VetBase extract though it binds no
// old-records (#574), with a warning.
const FERNHILL = fileURLToPath(new URL("../../../examples/fernhill", import.meta.url));
const PASSWORD = "a-good-long-password";

let t: TestApp;
let restore: () => void;
const calls: AssistantCall[] = [];

let maya: Client;
let tenant: string;
let sandbox: string;

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION });
  const standIn = standInForAnthropic((call) => calls.push(call));
  restore = standIn.restore;
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((row) => [row.name, row.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "fernhill", name: "Fernhill Veterinary Group" }))
    .body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "maya.brooks@fernhill.example",
    name: "Maya Brooks",
    password: PASSWORD,
  });
  // As Fernhill's setup gives them: the practice owner, who uses the assistant.
  for (const role of ["tenant_admin", "assistant_user"]) {
    await t.admin.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: member.body.id,
      roleId: roles[role],
    });
  }
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  maya = await t.signIn("maya.brooks@fernhill.example", PASSWORD);
  const clinics = await maya.post(`/tenants/${tenant}/workspaces`, {
    slug: "clinics",
    name: "Clinics",
    type: "production",
  });
  sandbox = (
    await maya.post(`/tenants/${tenant}/workspaces`, {
      slug: "sandbox",
      name: "Sandbox",
      type: "dev",
      linkedWorkspaceId: clinics.body.id,
    })
  ).body.id;
  const ws = `/tenants/${tenant}/workspaces/${sandbox}`;
  for (const name of ["sms", "supplier"]) {
    const bound = await maya.put(`${ws}/connection-bindings/${name}`, {
      config: { baseUrl: `http://127.0.0.1:9/${name}`, auth: { type: "bearer" } },
      credential: `${name}-demo-key`,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBeLessThan(300);
  }
  await maya.put(`${ws}/secrets/PAYFERN_SIGNING_SECRET`, { value: "payfern-demo-secret" });

  // What its bindings name, made as Fernhill's setup makes them.
  for (const [path, body] of [
    ["service-accounts", { name: "phone-assistant", description: "The phone line's agent." }],
    ["groups", { name: "Practice managers" }],
    ["end-user-groups", { name: "Front desk" }],
  ] as const) {
    const made = await maya.post(`/tenants/${tenant}/${path}`, body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  }

  const built = await buildRepository({ directory: FERNHILL });
  // The files of its apps go first, as `volvel deploy` sends them.
  const url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  for (const sha256 of new Set((built.bundle.assets ?? []).map((asset) => asset.sha256))) {
    const sent = await fetch(`${url}/api/v1${ws}/bundle-assets/${sha256}`, {
      method: "PUT",
      headers: { ...maya.headers, "content-type": "application/octet-stream" },
      body: built.files.get(sha256) as Buffer,
    });
    expect(sent.ok, await sent.text()).toBe(true);
  }
  const uploaded = await maya.post(`${ws}/bundles`, built.bundle);
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  const deployed = await maya.post(`${ws}/deployments`, { bundleId: uploaded.body.id });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  // Its extract's source is not set up in the sandbox: said, not refused (#574).
  expect(JSON.stringify(deployed.body)).toContain(
    'the data source \\"old-records\\" is not set up in this workspace: a worker has nothing to read.',
  );

  const set = await maya.put(`/tenants/${tenant}/assistant/settings`, {
    provider: "anthropic",
    key: standIn.key,
    model: "scripted-quick",
    enabled: true,
  });
  expect(set.status, JSON.stringify(set.body)).toBe(200);
}, 180_000);

afterAll(async () => {
  restore?.();
  await t?.stop();
});

/** What one step sends that is the same for every step: the instructions, and each tool. */
async function fixedPart(): Promise<Record<string, number>> {
  const made = await maya.post(`/tenants/${tenant}/assistant/conversations`, {
    workspaceId: sandbox,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  // The reply is a stream; it is read whole once it ends.
  const asked = await maya.post(
    `/tenants/${tenant}/assistant/conversations/${made.body.id}/messages`,
    { text: "Hello", context: { area: "build", workspaceId: sandbox } },
  );
  expect(asked.status).toBe(200);
  const call = calls.at(-1);
  if (!call) throw new Error("The assistant sent no request.");
  const system = call.prompt
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n");
  const sizes: Record<string, number> = { "the instructions": system.length };
  for (const tool of call.tools ?? []) {
    if (tool.type !== "function") continue;
    sizes[`tool ${tool.name}`] = JSON.stringify({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }).length;
  }
  return sizes;
}

const tokens = (chars: number) => `about ${Math.round(chars / 4).toLocaleString("en")} tokens`;

test("the instructions and tools Maya's every request carries stay within the budget, and what grew is named", async () => {
  const sizes = await fixedPart();
  const total = Object.values(sizes).reduce((sum, one) => sum + one, 0);
  const tools = Object.keys(sizes).filter((one) => one.startsWith("tool ")).length;
  const largest = Object.entries(sizes)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([part, size]) => `  ${part}: ${size.toLocaleString("en")}`);
  console.log(
    [
      `The fixed part of a request: ${total.toLocaleString("en")} characters (${tokens(total)}), budget ${BUDGET.toLocaleString("en")}.`,
      `The instructions: ${sizes["the instructions"]?.toLocaleString("en")}; ${tools} tools: ${(total - (sizes["the instructions"] ?? 0)).toLocaleString("en")}.`,
      "The largest parts:",
      ...largest,
    ].join("\n"),
  );
  if (process.env.RECORD_REQUEST_SIZE) {
    writeFileSync(RECORDED, `${JSON.stringify({ total, sizes }, null, 2)}\n`);
  }

  const recorded = JSON.parse(readFileSync(RECORDED, "utf8")) as {
    total: number;
    sizes: Record<string, number>;
  };
  const grew = Object.entries(sizes)
    .map(([part, size]) => ({ part, size, was: recorded.sizes[part] }))
    .filter((one) => one.was === undefined || one.size > one.was)
    .sort((a, b) => b.size - (b.was ?? 0) - (a.size - (a.was ?? 0)))
    .map(({ part, size, was }) =>
      was === undefined
        ? `  ${part}: new, ${size.toLocaleString("en")}`
        : `  ${part}: ${was.toLocaleString("en")} → ${size.toLocaleString("en")} (+${(size - was).toLocaleString("en")})`,
    );
  expect(
    total,
    [
      `The fixed part of every request is ${total.toLocaleString("en")} characters (${tokens(total)}), past its budget of ${BUDGET.toLocaleString("en")}, and every step of every reply sends it. What grew since it was recorded:`,
      ...(grew.length > 0 ? grew : ["  nothing named: parts were left out of the record"]),
      "Make it smaller, or raise BUDGET in this test saying why.",
    ].join("\n"),
  ).toBeLessThanOrEqual(BUDGET);
}, 60_000);
