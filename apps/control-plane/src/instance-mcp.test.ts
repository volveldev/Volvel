import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { newId } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { insertApiKey } from "./routes/identity.js";
import { startTestApp, type TestApp } from "./testing.js";

/** The instance's MCP server (#36): for a key holding `instance:read`, and for no one else. */
let t: TestApp;
let url: string;
const READER = "00000000-0000-7000-8000-000000000020";
const roleIds: Record<string, string> = {};

async function account(roleId?: string): Promise<{ id: string; key: string }> {
  const id = newId();
  await t.db
    .insertInto("service_account")
    .values({ id, tenant_id: null, name: `agent-${id.slice(-6)}`, disabled_at: null })
    .execute();
  if (roleId) {
    await t.db
      .insertInto("binding")
      .values({
        id: newId(),
        scope_type: "instance",
        tenant_id: null,
        workspace_id: null,
        resource_id: null,
        principal_type: "service_account",
        principal_id: id,
        role_id: roleId,
        source_resource_id: null,
      })
      .execute();
  }
  const key = await insertApiKey(t.db as never, { type: "service_account", id }, { name: "test" });
  return { id, key: key.token };
}

const endpoint = (path: string, key?: string) =>
  new StreamableHTTPClientTransport(new URL(`${url}/api/v1${path}`), {
    requestInit: { headers: key ? { authorization: `Bearer ${key}` } : {} },
  });
async function connect(path: string, key?: string): Promise<McpClient> {
  const client = new McpClient({ name: "test-agent", version: "1.0.0" });
  await client.connect(endpoint(path, key));
  return client;
}
// biome-ignore lint/suspicious/noExplicitAny: tool answers are read freely
const answer = (result: any) => JSON.parse(result.content[0].text);

beforeAll(async () => {
  t = await startTestApp({ version: "0.7.0" });
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  for (const row of await t.db
    .selectFrom("role")
    .select(["id", "name"])
    .where("builtin", "=", true)
    .execute()) {
    roleIds[row.name] = row.id;
  }
});
afterAll(async () => {
  await t?.stop();
});

describe("the instance's endpoint", () => {
  test("an instance reader is offered the instance's tools, and each one answers", async () => {
    const tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
    const reader = await account(READER);
    const client = await connect("/mcp", reader.key);
    expect(client.getServerVersion()?.name).toBe("volvel:instance");
    const listed = (await client.listTools()).tools.map((one) => one.name).sort();
    expect(listed).toEqual([
      "get_instance_figures",
      "get_instance_health",
      "get_tenant_figures",
      "get_tenant_health",
      "list_tenants",
      "why_runs_wait",
    ]);

    const health = answer(await client.callTool({ name: "get_instance_health", arguments: {} }));
    expect(["ok", "waiting", "failing"]).toContain(health.status);

    const tenants = answer(
      await client.callTool({ name: "list_tenants", arguments: { search: "acm" } }),
    );
    expect(tenants.tenants).toEqual([{ id: tenant, slug: "acme", name: "Acme", status: "ok" }]);

    for (const which of ["acme", tenant]) {
      const one = answer(
        await client.callTool({ name: "get_tenant_health", arguments: { tenant: which } }),
      );
      expect(one.status).toBe("ok");
    }
    const figures = answer(
      await client.callTool({
        name: "get_tenant_figures",
        arguments: { tenant: "acme", names: ["runs.ended"], every: "all" },
      }),
    );
    expect(figures.every).toBe("all");
    const all = answer(
      await client.callTool({
        name: "get_instance_figures",
        arguments: { names: ["runs.ended"], every: "all", by: "tenant" },
      }),
    );
    expect(all.figures).toHaveProperty("runs.ended");
    const why = answer(
      await client.callTool({ name: "why_runs_wait", arguments: { tenant: "acme" } }),
    );
    expect(why).toMatchObject({ tenant: "acme", status: "ok" });
    expect(why.lastHour).toHaveProperty("wait.slots");

    const missing = await client.callTool({
      name: "get_tenant_health",
      arguments: { tenant: "nowhere" },
    });
    expect(missing.isError).toBe(true);
    await client.close();
  });

  test("an operator's own key connects too", async () => {
    const admin = await t.admin.post("/api-keys", { name: "mcp" });
    expect(admin.status, JSON.stringify(admin.body)).toBeLessThan(300);
    const client = await connect("/mcp", admin.body.token);
    expect((await client.listTools()).tools.length).toBe(6);
    await client.close();
  });

  test("no key, a key without instance:read, and a tenant's own account are refused", async () => {
    const post = (key?: string) =>
      fetch(`${url}/api/v1/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
    expect((await post()).status).toBe(401);
    const nothing = await account();
    expect((await post(nothing.key)).status).toBe(403);

    const tenant = (await t.admin.post("/tenants", { slug: "own", name: "Own" })).body.id;
    const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Setup",
      roleId: roleIds.tenant_admin,
    });
    const own = await t.admin.post(`/tenants/${tenant}/service-accounts`, { name: "own" });
    const key = await t.admin.post(`/tenants/${tenant}/service-accounts/${own.body.id}/api-keys`, {
      name: "k",
    });
    await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
    expect((await post(key.body.token)).status).toBe(403);
  });
});

describe("the workspace's endpoint, for an instance account", () => {
  test("one the tenant bound to a role connects and reads health; one with no standing is not told it exists", async () => {
    const tenant = (await t.admin.post("/tenants", { slug: "shared", name: "Shared" })).body.id;
    const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
      reason: "Setup",
      roleId: roleIds.tenant_admin,
    });
    const workspace = (
      await t.admin.post(`/tenants/${tenant}/workspaces`, {
        slug: "main",
        name: "Main",
        type: "production",
      })
    ).body.id;
    const consented = await account();
    const bound = await t.admin.post(`/tenants/${tenant}/bindings`, {
      workspaceId: workspace,
      principalType: "service_account",
      principalId: consented.id,
      roleId: roleIds.viewer,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBe(201);
    const stranger = await account(READER);
    await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);

    const path = `/tenants/${tenant}/workspaces/${workspace}/mcp`;
    const client = await connect(path, consented.key);
    const names = (await client.listTools()).tools.map((one) => one.name);
    expect(names).toContain("get_health");
    const health = answer(await client.callTool({ name: "get_health", arguments: {} }));
    expect(health.status).toBe("ok");
    await client.close();

    await expect(connect(path, stranger.key)).rejects.toThrow(/404|not found/i);
  });
});
