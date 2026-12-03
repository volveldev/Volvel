import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CORE_VERSION,
  type ListedTool,
  startTestApp,
  type TestApp,
  toolListsOf,
} from "@volvel/control-plane/testing";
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
 * and 23,189 in 42 after. #377's cancel and pause tools took it to 25,151 in 46, and
 * #373's `changes` on draft_flow and draft_table to 25,985. A change that
 * grows it past this raises it here, and says why; #371 (one run tool) lowers it.
 */
const BUDGET = 26_000;

let t: TestApp;
let lists: { mcp: ListedTool[]; assistant: ListedTool[] };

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
  lists = await toolListsOf(t, maya.body.id, {
    id: workspace.body.id,
    tenantId,
    slug: "sandbox",
  });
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
  // What it reads runs with, and the rest of Fernhill's scripts and flows, are there.
  for (const kept of [
    "read_run",
    "read_flow_run",
    "run_inventory__check",
    "start_inventory__reorder",
  ]) {
    expect(names, kept).toContain(kept);
  }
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
