import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  assistantToolsOf,
  CORE_VERSION,
  type ListedTool,
  startTestApp,
  type TestApp,
  toolListsOf,
} from "@volvel/control-plane/testing";
import { type BundleManifest, platformKinds, renderResourceFiles } from "@volvel/manifest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildRepository } from "./build.js";

/**
 * The assistant's tools on Fernhill, as a provider is given them, carry only what the model
 * needs (#370), while MCP lists every tool as it did. Measured at a976a9cc: the tools were 78% of
 * what a 6-step task sent.
 */

const fernhill = fileURLToPath(new URL("../../../examples/fernhill", import.meta.url));
/** The tools MCP listed for Fernhill, recorded on 2026-12-01 (#318). */
const recorded = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("../../assistant/src/fixtures/gemini/fernhill-tools.json", import.meta.url),
    ),
    "utf8",
  ),
) as { tools: ListedTool[] };

/** The bytes of a list, as a provider is sent it: names, descriptions and schemas. */
const size = (tools: ListedTool[]) => Buffer.byteLength(JSON.stringify(tools));

/**
 * The most the assistant's list on Fernhill may be. It was 28,462 bytes in 48 tools before #370,
 * and 23,189 in 42 after. #377's cancel and pause tools took it to 25,151 in 46, #373's
 * `changes` on draft_flow and draft_table to 25,985, and #372's `version`, `part`, `step`,
 * `item` and `limit` of the reading tools further, to about 26,460. #371's one run, start and
 * describe, in place of a tool for each script and flow, took it to 18,868 in 28, and it no
 * longer grows with the workspace. #380's four tools for the person's own dashboards took it to
 * 20,993. #376's one draft_resource, in place of draft_flow, draft_script and draft_table, lowered
 * it to 18,638. #381's delete_resource and discard_draft, which always ask, took it to 19,492.
 * #390's can_i, which answers whether the person may do something to a path without trying it,
 * added 355, to 19,847 in 33. #379's set_up_binding, one tool for data sources and connections
 * with no place for a password, added 896, to 20,743 in 34. #409 added 158, to 20,901, with no
 * new tool: `model` among draft_resource's and delete_resource's kinds, one sentence of what a
 * model's body is (so a model is drafted without a refused card first), and describe_table saying
 * it gives what builds and reads a table. #531 added 156, to 21,057, with no new tool: 0.11's
 * models in draft_resource's one sentence of a model's body (`extract`, history, `incremental`,
 * `partition` and `keep`, and a code model given as `source`), so each kind is drafted without a
 * refused card first. #587 added 201, to 21,258, with no new tool: set_up_binding's sentence of
 * each kind of database's config (MySQL, SQL Server) and `connector` naming the three, so such a
 * source is set up without a refused card first. #593 added 80, to 21,338, with no new tool:
 * set_up_binding's `reach` and `pool`, bare, so a source only a worker reaches is set up by the
 * assistant as in the console (decision 0024 §1). #629 added 98, to 21,436, with no new tool:
 * draft_resource's sentence of a model's body names a SQL test (`type: sql`, `name`, `sql`
 * selecting the rows of `this` that break its rule), so the assistant drafts one without a refused
 * card first. A change that grows it past this raises it here, and says why.
 */
const BUDGET = 21_450;

let t: TestApp;
let lists: { mcp: ListedTool[]; assistant: ListedTool[] };
let sandbox: { id: string; tenantId: string; slug: string };
let mayaId: string;
let manifests: BundleManifest[];

beforeAll(async () => {
  const built = await buildRepository({ directory: fernhill });
  t = await startTestApp({ version: CORE_VERSION });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const tenantId = (await t.admin.post("/tenants", { slug: "fernhill", name: "Fernhill" })).body
    .id as string;
  const grant = await t.admin.post(`/tenants/${tenantId}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const maya = await t.admin.post(`/tenants/${tenantId}/members`, {
    email: "maya@fernhill.example",
    name: "Maya",
    password: "a-good-long-password",
  });
  await t.admin.post(`/tenants/${tenantId}/bindings`, {
    principalType: "member",
    principalId: maya.body.id,
    roleId: roles.tenant_admin,
  });
  const workspace = await t.admin.post(`/tenants/${tenantId}/workspaces`, {
    slug: "sandbox",
    name: "Sandbox",
    type: "dev",
  });
  await t.admin.delete(`/tenants/${tenantId}/access-grants/${grant.body.id}`);
  // What the tools are made from: Fernhill's scripts and flows, as a deploy keeps them.
  const deployed = built.bundle.manifests.filter((one) => ["script", "flow"].includes(one.kind));
  await t.db
    .insertInto("resource")
    .values(
      deployed.map((one) => ({
        id: randomUUID(),
        tenant_id: tenantId,
        workspace_id: workspace.body.id,
        kind: one.kind,
        schema_version: one.schemaVersion,
        key: one.key ?? one.path,
        path: one.path,
        title: null,
        meta: JSON.stringify(one.mcp ? { mcp: one.mcp } : {}),
        ownership: one.ownership,
        version: 1,
        body: JSON.stringify(one.body),
        updated_at: new Date(),
      })),
    )
    .execute();
  sandbox = { id: workspace.body.id, tenantId, slug: "sandbox" };
  mayaId = maya.body.id;
  manifests = built.bundle.manifests;
  lists = await toolListsOf(t, mayaId, sandbox);
}, 120_000);

afterAll(async () => {
  await t?.stop();
});

test("MCP lists every script, flow and fixed tool, with its schema, as it did", () => {
  const names = lists.mcp.map((tool) => tool.name);
  expect(names).toEqual(recorded.tools.map((tool) => tool.name));
  for (const tool of recorded.tools) {
    expect(lists.mcp.find((one) => one.name === tool.name)?.inputSchema, tool.name).toEqual(
      tool.inputSchema,
    );
  }
  expect(JSON.stringify(lists.mcp)).toContain('"x-order"');
});

test("the assistant is not offered the step and seed scripts, nor MCP's run readers", () => {
  const names = lists.assistant.map((tool) => tool.name);
  for (const left of [
    "run_core__table_read",
    "run_core__table_write",
    "run_core__publish_event",
    "run_setup__seed_demo",
    "get_run",
    "get_flow_run",
  ]) {
    expect(names, left).not.toContain(left);
  }
  // What it reads runs with, and the one run, start and describe for every script and flow.
  for (const kept of ["read_run", "read_flow_run", "run", "start", "describe"]) {
    expect(names, kept).toContain(kept);
  }
});

test("the assistant gets no tool for each script or flow: run and start take the path (#371)", () => {
  const names = lists.assistant.map((tool) => tool.name);
  expect(names.filter((name) => /^(run|start)_/.test(name))).toEqual([]);
  expect(lists.mcp.map((tool) => tool.name)).toContain("start_inventory__reorder");
});

test("no schema the assistant sends carries the console's keywords, titles or each tool's workspace", () => {
  for (const tool of lists.assistant) {
    const sent = JSON.stringify(tool.inputSchema);
    for (const keyword of ['"x-order"', '"x-pick"', '"x-row-of"', '"title":"']) {
      expect(sent, `${tool.name} ${keyword}`).not.toContain(keyword);
    }
    const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
    expect(Object.keys(properties), tool.name).not.toContain("workspace");
  }
});

test("the assistant's list on Fernhill stays within its budget", () => {
  expect(size(lists.assistant)).toBeLessThanOrEqual(BUDGET);
});

/**
 * `read_resource` on Fernhill's `inventory/reorder` (#372). It sent the deployed files and the
 * draft's, both unleaned: 3,303 bytes without a draft and 6,550 with one, measured on a seeded
 * instance at 670b0414. It sends the draft alone, leaned.
 */
test("read_resource sends the draft alone, leaned: under half what it sent with a draft", async () => {
  const flow = manifests.find((one) => one.path === "inventory/reorder") as BundleManifest;
  const body = flow.body as { description: string };
  const drafted = { ...body, description: `${body.description} Checked again.` };
  await t.db
    .insertInto("resource_draft")
    .values({
      tenant_id: sandbox.tenantId,
      workspace_id: sandbox.id,
      key: flow.key ?? flow.path,
      title: null,
      path: flow.path,
      kind: flow.kind,
      schema_version: flow.schemaVersion,
      body: JSON.stringify(drafted),
      updated_by_type: "member",
      updated_by_id: mayaId,
    })
    .execute();
  const read = (await assistantToolsOf(t, mayaId, sandbox)).find(
    (one) => one.name === "read_resource",
  );
  if (!read) throw new Error("Maya is not offered read_resource");
  const answer = JSON.stringify(await read.call({ path: "inventory/reorder" }));
  // What it sent before: both versions' files, as they are kept.
  const files = (manifest: BundleManifest) =>
    renderResourceFiles([manifest], platformKinds).map((file) => ({
      file: file.path,
      content: file.content,
    }));
  const before = JSON.stringify({
    path: flow.path,
    kind: flow.kind,
    deployed: files(flow),
    draft: files({ ...flow, ownership: "ui", body: drafted }),
  });
  expect(answer).toContain("Checked again.");
  for (const gone of ["$schema", "9007199254740991"]) expect(answer, gone).not.toContain(gone);
  expect(Buffer.byteLength(answer)).toBeLessThan(Buffer.byteLength(before) / 2);
  // A step of it alone is smaller again.
  const part = JSON.stringify(await read.call({ path: "inventory/reorder", part: "approve" }));
  expect(Buffer.byteLength(part)).toBeLessThan(Buffer.byteLength(answer) / 3);
});
