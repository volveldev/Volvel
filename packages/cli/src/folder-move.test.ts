import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Client,
  CORE_VERSION,
  startTestApp,
  type TestApp,
} from "@volvel/control-plane/testing";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildRepository } from "./build.js";
import { movedLines, movedReport, ofConsole } from "./moved.js";

/**
 * Moving Fernhill's `inventory` to `stock` (#765, decision 0031 §8 and §9): one batch of drafts
 * and one deploy. Every resource in the folder moves with its key, the six scripts its TypeScript
 * defines stay the repository's, the flow's steps name the new paths, the folder's pause moves,
 * the old paths answer, the review lists the lines of `src/scripts.ts` to change, and a deploy of
 * the repository that still says the old paths is refused, naming the fix.
 */

const FERNHILL = fileURLToPath(new URL("../../../examples/fernhill", import.meta.url));
const PASSWORD = "a-good-long-password";

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;

let t: TestApp;
let maya: Client;
let tenant: string;
let sandbox: string;
let ws: string;
let built: Awaited<ReturnType<typeof buildRepository>>;
let url: string;

async function upload(): Promise<string> {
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
  return uploaded.body.id;
}

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION });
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
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  maya = await t.signIn("maya.brooks@fernhill.example", PASSWORD);
  sandbox = (
    await maya.post(`/tenants/${tenant}/workspaces`, {
      slug: "sandbox",
      name: "Sandbox",
      type: "dev",
    })
  ).body.id;
  ws = `/tenants/${tenant}/workspaces/${sandbox}`;
  for (const name of ["sms", "supplier"]) {
    const bound = await maya.put(`${ws}/connection-bindings/${name}`, {
      config: { baseUrl: `http://127.0.0.1:9/${name}`, auth: { type: "bearer" } },
      credential: `${name}-demo-key`,
    });
    expect(bound.status, JSON.stringify(bound.body)).toBeLessThan(300);
  }
  await maya.put(`${ws}/secrets/PAYFERN_SIGNING_SECRET`, { value: "payfern-demo-secret" });
  for (const [path, body] of [
    ["service-accounts", { name: "phone-assistant", description: "The phone line's agent." }],
    ["groups", { name: "Practice managers" }],
    ["end-user-groups", { name: "Front desk" }],
  ] as const) {
    const made = await maya.post(`/tenants/${tenant}/${path}`, body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  }
  built = await buildRepository({ directory: FERNHILL });
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  const deployed = await maya.post(`${ws}/deployments`, { bundleId: await upload() });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}, 240_000);

afterAll(async () => {
  await t?.stop();
});

const resource = async (path: string) =>
  t.db
    .selectFrom("resource")
    .select(["id", "key", "path", "ownership", "body", "meta"])
    .where("workspace_id", "=", sandbox)
    .where("path", "=", path)
    .executeTakeFirst();

test("moving inventory to stock: the review, one batch, one deploy, and the repository's next deploy", async () => {
  const quote = await resource("inventory/quote");
  expect(quote?.ownership).toBe("code");
  // The folder's pause, as a pipeline's is kept: by the folder's path.
  await t.db
    .insertInto("trigger_pause")
    .values({ workspace_id: sandbox, tenant_id: tenant, path: "inventory", paused_by: null })
    .execute();

  // The review, before anything is saved.
  const review = (await maya.get(`${ws}/move-effects/inventory?to=stock`)) as Any;
  expect(review.status, JSON.stringify(review.body)).toBe(200);
  const said = review.body;
  expect(said.problem).toBeNull();
  expect(said.blocked).toEqual([]);
  const moves = new Map(said.moves.map((one: Any) => [one.path, one]));
  expect(moves.get("inventory/quote")).toMatchObject({
    to: "stock/quote",
    key: "inventory/quote",
    ownership: "code",
  });
  expect(moves.get("inventory/reorder")).toMatchObject({ kind: "flow", to: "stock/reorder" });
  expect(said.kinds.script).toBe(6);
  // The flow names three of the scripts: rewritten in the flow's own draft.
  expect((moves.get("inventory/reorder") as Any).places.map((one: Any) => one.to).sort()).toEqual(
    expect.arrayContaining(["stock/quote", "stock/place-order", "stock/record-refused"]),
  );
  // What is beside the folder stays: the table inventory.
  expect(said.beside).toContainEqual({ kind: "table", path: "inventory", title: null });
  // What to write in the repository's code, and the lines that say the old paths.
  expect(said.code).toContainEqual(
    expect.objectContaining({
      path: "inventory/quote",
      write: 'path: "stock/quote", key: "inventory/quote"',
      code: true,
    }),
  );
  expect(said.lines).toContainEqual(
    expect.objectContaining({ file: "src/scripts.ts", from: "inventory/quote", to: "stock/quote" }),
  );
  expect(said.changes).toBeLessThanOrEqual(said.limit);

  const inside = (await maya.get(`${ws}/move-effects/inventory?to=inventory/deeper`)) as Any;
  expect(inside.body.problem).toBe("A folder cannot go inside itself.");

  // The move: one request.
  const moved = await maya.post(`${ws}/drafts/batch`, { move: { from: "inventory", to: "stock" } });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  expect(moved.body.paths).toContain("stock/quote");
  const drafts = (await maya.get(`${ws}/drafts`)).body.items as Any[];
  const draftOf = (path: string) => drafts.find((one) => one.path === path);
  expect(draftOf("stock/quote")).toMatchObject({
    change: "rename",
    renamedFrom: "inventory/quote",
    keptInRepository: true,
  });
  expect(draftOf("stock/reorder")?.change).toBe("rename");

  // One deploy.
  const deployed = await maya.post(`${ws}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
  const after = await resource("stock/quote");
  expect(after).toMatchObject({ id: quote?.id, key: "inventory/quote", ownership: "code" });
  expect((after as Any).meta.moved).toMatchObject({ from: "inventory/quote" });
  expect(await resource("inventory/quote")).toBeUndefined();
  const flow = await resource("stock/reorder");
  const steps = JSON.stringify((flow as Any).body.nodes);
  expect(steps).toContain('"stock/quote"');
  expect(steps).not.toContain('"inventory/quote"');
  // The folder's pause moved with it.
  const pauses = await t.db
    .selectFrom("trigger_pause")
    .select("path")
    .where("workspace_id", "=", sandbox)
    .where("node_id", "=", "")
    .execute();
  expect(pauses.map((one) => one.path)).toContain("stock");
  expect(pauses.map((one) => one.path)).not.toContain("inventory");
  // The old path answers, for the resource it names now.
  const old = await maya.get(`${ws}/resources/inventory/reorder`);
  expect(old.status).toBe(200);
  expect(old.body.path).toBe("stock/reorder");
  // The table beside the folder kept its path.
  expect(await resource("inventory")).toBeDefined();

  // `volvel pull` is told what moved, and lists the lines of the repository's code.
  const files = await maya.get(`${ws}/resource-files`);
  const listed = files.body.moved as Any[];
  expect(listed).toContainEqual(
    expect.objectContaining({ key: "inventory/quote", from: "inventory/quote", to: "stock/quote" }),
  );
  const lines = await movedLines(FERNHILL, listed);
  expect(lines).toContainEqual(
    expect.objectContaining({
      file: "src/scripts.ts",
      from: "inventory/quote",
      write: 'path: "stock/quote", key: "inventory/quote"',
    }),
  );
  // The console's own resources that moved are said too, and the pull lists each line of the
  // repository's code that the review listed, whoever keeps the resource it names (#829).
  const own = files.body.consoleMoved as Any[];
  expect(own).toContainEqual({
    kind: "flow",
    key: "inventory/reorder",
    from: "inventory/reorder",
    to: "stock/reorder",
    drafted: false,
  });
  expect(own.map((one) => one.from)).not.toContain("inventory/quote");
  const every = await movedLines(FERNHILL, [...listed, ...ofConsole(own)]);
  expect(said.lines.length).toBeGreaterThan(lines.length);
  for (const line of said.lines as Any[]) {
    expect(every).toContainEqual(
      expect.objectContaining({ file: line.file, line: line.line, from: line.from }),
    );
  }
  const report = await movedReport(FERNHILL, listed, own);
  expect(report[0]).toContain("The console moved");
  expect(report).toContainEqual(
    expect.stringMatching(/^ {2}src\/scripts\.ts:\d+ {2}inventory\/low {2}write "stock\/low"$/),
  );
  // Another file's reference to a moved script says its new path; the script's own line says the key too.
  expect(
    report.some((line) =>
      /^ {2}src\/apps\.ts:\d+ {2}inventory\/reorder-line {2}write "stock\/reorder-line"$/.test(
        line,
      ),
    ),
  ).toBe(true);

  // A deploy of the repository that still says the old paths is refused, naming the fix. (Its
  // files of the console's resources are as before the move, which `volvel pull` would write: so
  // it is forced past that check, to reach this one.)
  const bundleId = await upload();
  const again = await maya.post(`${ws}/deployments`, { bundleId, force: true });
  expect(again.status, JSON.stringify(again.body)).toBe(409);
  expect(JSON.stringify(again.body)).toContain(
    'Write path: \\"stock/quote\\", key: \\"inventory/quote\\"',
  );
  expect(JSON.stringify(again.body)).toContain("--allow-move inventory/quote");
  // Allowed by name, each moves back.
  const back = await maya.post(`${ws}/deployments`, {
    bundleId,
    force: true,
    allowMove: (again.body.errors as Any[]).map((one) => one.path),
  });
  expect(back.status, JSON.stringify(back.body)).toBe(201);
  expect(await resource("inventory/quote")).toMatchObject({ id: quote?.id, ownership: "code" });
  const home = (await resource("inventory/quote")) as Any;
  expect(home.meta.moved).toBeUndefined();
}, 240_000);

test("moving registrations: the flow's tell step names the event at its new path, and the move deploys (#828)", async () => {
  const review = (await maya.get(
    `${ws}/move-effects/registrations?to=front-office/registrations`,
  )) as Any;
  expect(review.status, JSON.stringify(review.body)).toBe(200);
  const flow = (review.body.moves as Any[]).find((one) => one.path === "registrations/new-client");
  expect(flow.places).toContainEqual({
    where: "/nodes/tell/with/events/0",
    from: "registrations/received",
    to: "front-office/registrations/received",
  });
  const moved = await maya.post(`${ws}/drafts/batch`, {
    move: { from: "registrations", to: "front-office/registrations" },
  });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  const deployed = await maya.post(`${ws}/changes/deploy`, {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
  const after = await resource("front-office/registrations/new-client");
  expect((after as Any).body.nodes.tell.with.events).toEqual([
    "front-office/registrations/received",
  ]);
}, 240_000);

test("a file that names a moved path in quotes is listed, with what to write", async () => {
  const dir = await mkdtemp(join(tmpdir(), "volvel-moved-"));
  try {
    await mkdir(join(dir, "src"));
    await writeFile(
      join(dir, "src/scripts.ts"),
      [
        "export const quote = defineScript({",
        '  path: "inventory/quote",',
        "});",
        "await run('inventory/quote');",
        '  steps: [{ do: "script", path: "inventory/quote" }],',
      ].join("\n"),
    );
    const one = {
      kind: "script",
      key: "inventory/quote",
      from: "inventory/quote",
      to: "stock/quote",
      code: true,
      drafted: false,
    };
    expect(await movedLines(dir, [one])).toEqual([
      {
        file: "src/scripts.ts",
        line: 2,
        from: "inventory/quote",
        write: 'path: "stock/quote", key: "inventory/quote"',
      },
      { file: "src/scripts.ts", line: 4, from: "inventory/quote", write: '"stock/quote"' },
      { file: "src/scripts.ts", line: 5, from: "inventory/quote", write: '"stock/quote"' },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
