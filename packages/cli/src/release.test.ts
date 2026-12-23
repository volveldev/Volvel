import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import {
  type Client,
  CORE_VERSION,
  startTestApp,
  type TestApp,
} from "@volvel/control-plane/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { run, settingsPath } from "./cli.js";

/**
 * What a person releasing from a terminal can do: look before deploying, say why, go back,
 * read the answer as JSON, keep another sign-in, and say where the code is (phase 29, CLI-MP1 to 4, 6).
 */

const example = fileURLToPath(new URL("../../../examples/acme", import.meta.url));
const PASSWORD = "a-good-long-password";
const target = ["--tenant", "acme", "--workspace", "dev"];

let t: TestApp;
let url: string;
let alice: Client;
let home: string;
let repo: string;
let base: string;
let token: string;

async function cli(args: string[], env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: { XDG_CONFIG_HOME: home, ...env },
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const source = (word: string, more = "") => `
import { defineScript, z } from "@volvel/sdk";
${more}
export const greet = defineScript({
  path: "greet",
  input: z.object({}),
  output: z.object({ said: z.string() }),
  async run() {
    return { said: "${word}" };
  },
});
`;

beforeAll(async () => {
  t = await startTestApp({ version: CORE_VERSION });
  url = await t.app.listen({ host: "127.0.0.1", port: 0 });
  home = await mkdtemp(join(tmpdir(), "cli-release-"));
  repo = await mkdtemp(join(tmpdir(), "cli-release-repo-"));
  await mkdir(join(repo, "src"));
  await mkdir(join(repo, "node_modules", "@volvel"), { recursive: true });
  await symlink(
    join(example, "node_modules", "@volvel", "sdk"),
    join(repo, "node_modules", "@volvel", "sdk"),
  );
  await writeFile(join(repo, "package.json"), '{"type":"module"}');
  await writeFile(join(repo, "src", "index.ts"), source("one"));

  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  const tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const created = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "Alice",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: created.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  const dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id;
  base = `/tenants/${tenant}/workspaces/${dev}`;
  token = (await alice.post("/api-keys", { name: "cli" })).body.token;
  expect((await cli(["login", "--url", url, "--token", token])).code).toBe(0);
}, 120_000);

afterAll(async () => {
  await t?.stop();
  await rm(home, { recursive: true });
  await rm(repo, { recursive: true });
});

const deployments = async () => (await alice.get(`${base}/deployments`)).body.items;

test("deploy --preview says what would change, and changes nothing (CLI-MP1)", async () => {
  const before = (await deployments()).length;
  const preview = await cli(["deploy", ...target, "--dir", repo, "--preview"]);
  expect(preview.code, preview.err).toBe(0);
  expect(preview.out).toContain("Deploying would leave dev (dev) with: 1 created");
  expect(preview.out).toContain("Nothing was changed. Run it again without --preview to deploy.");
  expect(await deployments()).toHaveLength(before);
  // Nothing is running, and no resource was made.
  expect((await alice.get(`${base}/resources/greet`)).status).toBe(404);

  const done = await cli(["deploy", ...target, "--dir", repo]);
  expect(done.code, done.err).toBe(0);
  expect(await deployments()).toHaveLength(before + 1);
});

test("--message is kept with the version; in CI the last commit's subject is used (CLI-MP2)", async () => {
  await writeFile(join(repo, "src", "index.ts"), source("two"));
  const said = await cli(["deploy", ...target, "--dir", repo, "--message", "Say two"]);
  expect(said.code, said.err).toBe(0);
  expect((await deployments())[0].message).toBe("Say two");

  await writeFile(join(repo, "src", "index.ts"), source("three"));
  const { execFileSync } = await import("node:child_process");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t.test", "commit", "-q", "-m", "Make it three");
  const ci = await cli(["deploy", ...target, "--dir", repo], { CI: "true" });
  expect(ci.code, ci.err).toBe(0);
  expect((await deployments())[0].message).toBe("Make it three");
  // Outside CI nothing is read from git.
  await writeFile(join(repo, "src", "index.ts"), source("four"));
  expect((await cli(["deploy", ...target, "--dir", repo])).code).toBe(0);
  expect((await deployments())[0].message).toBeNull();
  expect((await cli(["deploy", ...target, "--dir", repo, "--message", " "])).err).toContain(
    "--message needs some words",
  );
});

test("rollback puts an earlier version back, and says when it cannot (CLI-MP3)", async () => {
  const bundles = (await alice.get(`${base}/bundles`)).body.items as {
    version: number;
    active: boolean;
  }[];
  const latest = bundles.find((one) => one.active)?.version as number;
  const earlier = Math.min(...bundles.map((one) => one.version));
  expect(earlier).toBeLessThan(latest);
  const back = await cli(["rollback", String(earlier), ...target]);
  expect(back.code, back.err).toBe(0);
  expect(back.out).toContain(`runs version ${earlier} again`);
  const now = (await alice.get(`${base}/bundles`)).body.items as typeof bundles;
  expect(now.find((one) => one.active)?.version).toBe(earlier);
  expect((await deployments())[0].message).toBe(`Went back to version ${earlier}`);

  expect((await cli(["rollback", String(earlier), ...target])).err).toContain(
    "is the one dev runs now",
  );
  expect((await cli(["rollback", "999", ...target])).err).toContain("has no version 999");
  expect((await cli(["rollback", "last", ...target])).err).toContain("Say which version");
});

describe("what the console changed", () => {
  const made: string[] = [];
  /** A workspace and a repository in step, at `limit` 5, and then 9 in the console. */
  async function changed(slug: string) {
    const dir = await mkdtemp(join(tmpdir(), "cli-release-kept-"));
    made.push(dir);
    await mkdir(join(dir, "src"));
    await mkdir(join(dir, "platform"));
    await mkdir(join(dir, "node_modules", "@volvel"), { recursive: true });
    await symlink(
      join(example, "node_modules", "@volvel", "sdk"),
      join(dir, "node_modules", "@volvel", "sdk"),
    );
    await writeFile(join(dir, "package.json"), '{"type":"module"}');
    await writeFile(join(dir, "src", "index.ts"), source("one"));
    const file = join(dir, "platform", "limit.variable.yaml");
    await writeFile(file, 'schemaVersion: 1\nbody:\n  default: "5"\n');
    const tenant = base.split("/")[2];
    const created = await alice.post(`/tenants/${tenant}/workspaces`, {
      slug,
      name: slug,
      type: "dev",
    });
    const at = `/tenants/${tenant}/workspaces/${created.body.id}`;
    const on = ["--tenant", "acme", "--workspace", slug];
    const first = await cli(["deploy", ...on, "--dir", dir]);
    expect(first.code, first.err).toBe(0);
    const saved = await alice.put(`${at}/drafts/limit`, {
      kind: "variable",
      schemaVersion: 1,
      body: { default: "9" },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await alice.post(`${at}/changes/deploy`, {})).status).toBe(201);
    const value = async () => (await alice.get(`${at}/resources/limit`)).body.body.default;
    return { at, id: created.body.id as string, dir, file, on, value };
  }
  afterAll(async () => {
    for (const dir of made) await rm(dir, { recursive: true });
  });

  test("a rollback over it is refused, says --force, and takes it", async () => {
    const { on, value } = await changed("rolled");
    const refused = await cli(["rollback", "1", ...on]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("limit: changed in the console");
    expect(refused.err).toContain("--force");
    expect(await value()).toBe("9");
    const forced = await cli(["rollback", "1", ...on, "--force"]);
    expect(forced.code, forced.err).toBe(0);
    expect(await value()).toBe("5");
  });

  test("a rollback over a later change of something made in the console is refused too (#1190)", async () => {
    const { at, on } = await changed("rolled-made");
    const extra = async () => (await alice.get(`${at}/resources/extra`)).body;
    for (const value of ["1", "2"]) {
      const before = await alice.get(`${at}/drafts/extra`);
      const saved = await alice.put(`${at}/drafts/extra`, {
        kind: "variable",
        schemaVersion: 1,
        body: { default: value },
        ...(before.status === 200 ? { revision: before.body.revision } : {}),
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect((await alice.post(`${at}/changes/deploy`, {})).status).toBe(201);
    }
    // Version 1 is the repository's, 2 changed `limit`, 3 made `extra` and 4 changed it.
    const refused = await cli(["rollback", "3", ...on]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("extra: made in the console");
    expect(refused.err).toContain("--force");
    expect((await extra()).body.default).toBe("2");
    const forced = await cli(["rollback", "3", ...on, "--force"]);
    expect(forced.code, forced.err).toBe(0);
    expect((await extra()).body.default).toBe("1");
  });

  test("a pull keeps it, where a rollback before 0.15 marked it as the repository's", async () => {
    const { at, id, dir, file, on, value } = await changed("marked");
    // What that rollback, and going forward again, left behind.
    const files = await alice.get(`${at}/resource-files?drafts=false`);
    const { hash } = files.body.basis.find((one: { path: string }) => one.path === "limit");
    await t.db
      .updateTable("resource")
      .set({ basis_hash: hash })
      .where("workspace_id", "=", id)
      .where("path", "=", "limit")
      .execute();
    const pulled = await cli(["pull", ...on, "--dir", dir]);
    expect(pulled.err + pulled.out).toContain("limit.variable.yaml");
    const forced = pulled.code === 0 ? pulled : await cli(["pull", ...on, "--dir", dir, "--force"]);
    expect(forced.code, forced.err).toBe(0);
    expect(await readFile(file, "utf8")).toContain("9");
    const deployed = await cli(["deploy", ...on, "--dir", dir]);
    expect(deployed.code, deployed.err).toBe(0);
    expect(await value()).toBe("9");
  });
});

test("--json gives one JSON document and nothing else (CLI-MP6)", async () => {
  const me = await cli(["whoami", "--json"]);
  expect(JSON.parse(me.out)).toMatchObject({
    url,
    principal: { email: "alice@acme.example" },
    tenants: [{ slug: "acme" }],
  });
  expect(JSON.parse((await cli(["status", "--json"])).out)).toMatchObject({
    url,
    version: CORE_VERSION,
    ready: true,
  });
  const listed = JSON.parse((await cli(["runs", ...target, "--json"])).out);
  expect(Array.isArray(listed.items)).toBe(true);

  const more = `export const extra = defineScript({ path: "extra", input: z.object({}), output: z.object({}), async run() { return {}; } });`;
  await writeFile(join(repo, "src", "index.ts"), source("five", more));
  const preview = await cli(["deploy", ...target, "--dir", repo, "--preview", "--json"]);
  expect(JSON.parse(preview.out)).toMatchObject({ preview: true, summary: { created: 1 } });
  const deployed = await cli(["deploy", ...target, "--dir", repo, "--json", "--message", "Five"]);
  expect(deployed.code, deployed.err).toBe(0);
  expect(JSON.parse(deployed.out)).toMatchObject({
    workspace: "dev",
    summary: { created: 1 },
    message: "Five",
  });
  const first = Math.min(
    ...((await alice.get(`${base}/bundles`)).body.items as { version: number }[]).map(
      (one) => one.version,
    ),
  );
  const back = await cli(["rollback", String(first), ...target, "--json"]);
  expect(JSON.parse(back.out)).toMatchObject({ workspace: "dev", version: first });
});

test("profiles keep several sign-ins; logout removes one (CLI-MP6)", async () => {
  const env = { XDG_CONFIG_HOME: home };
  expect((await cli(["login", "--url", url, "--token", token, "--profile", "staging"])).code).toBe(
    0,
  );
  const saved = settingsPath({ ...env, VOLVEL_PROFILE: "staging" });
  expect(JSON.parse(await readFile(saved, "utf8"))).toEqual({ url, token });
  expect(saved).not.toBe(settingsPath(env));
  const listed = await cli(["profiles"]);
  expect(listed.out).toContain("staging");
  expect(listed.out).toContain(url);
  // A profile is used by a flag or by the environment, and the default is untouched.
  expect((await cli(["whoami", "--profile", "staging"])).code).toBe(0);
  expect((await cli(["whoami"], { VOLVEL_PROFILE: "staging" })).code).toBe(0);
  expect((await cli(["whoami", "--profile", "nope"])).err).toContain("Not signed in");
  expect((await cli(["whoami", "--profile", "a b"])).err).toContain("A profile name is");

  const out = await cli(["logout", "--profile", "staging"]);
  expect(out.out).toContain("Signed out");
  expect((await cli(["whoami", "--profile", "staging"])).err).toContain("Not signed in");
  expect((await cli(["whoami"])).code).toBe(0);
  expect((await cli(["logout", "--profile", "staging"])).out).toContain("Nothing was saved");
});

test("the entry file and the console's folder come from a flag or volvel.yaml (CLI-MP4)", async () => {
  await mkdir(join(repo, "code"), { recursive: true });
  await writeFile(join(repo, "code", "main.ts"), source("six"));
  await writeFile(join(repo, "src", "index.ts"), "export {};\n");
  const refused = await cli(["build", "--dir", repo]);
  expect(refused.err).toContain("src/index.ts exports no resources");
  const flagged = await cli(["build", "--dir", repo, "--entry", "code/main.ts"]);
  expect(flagged.code, flagged.err).toBe(0);
  expect(flagged.out).toContain("greet");
  await writeFile(join(repo, "volvel.yaml"), "entry: code/main.ts\nresources: console\n");
  const said = await cli(["build", "--dir", repo]);
  expect(said.code, said.err).toBe(0);
  await writeFile(join(repo, "volvel.yaml"), "entry: 3\n");
  expect((await cli(["build", "--dir", repo])).err).toContain("entry is one path");
  await rm(join(repo, "volvel.yaml"));
});

test("promote --message is kept with the version it makes (CLI-MP2)", async () => {
  const seen: { path: string; body: string }[] = [];
  const { createServer } = await import("node:http");
  const server = createServer(async (request, response) => {
    // Decoded as one text: a character can be cut in two between chunks.
    const body = await text(request);
    const path = (request.url ?? "").split("?")[0] ?? "";
    seen.push({ path, body });
    const answer: [number, unknown] =
      path === "/api/v1/tenants"
        ? [200, { items: [{ id: "t1", slug: "acme", name: "Acme" }] }]
        : path === "/api/v1/tenants/t1/workspaces"
          ? [200, { items: [{ id: "w1", slug: "main", type: "dev" }] }]
          : path.endsWith("/promotion-preview")
            ? [
                200,
                {
                  target: { slug: "live", type: "production" },
                  bundle: { digest: "abcdef0123456789", version: 4 },
                  possible: true,
                  summary: { created: 0, updated: 1, deleted: 0, unchanged: 2 },
                },
              ]
            : [
                201,
                {
                  bundleVersion: 4,
                  summary: { created: 0, updated: 1, deleted: 0, unchanged: 2 },
                },
              ];
    response.writeHead(answer[0], { "content-type": "application/json" });
    response.end(JSON.stringify(answer[1]));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const result = await cli(
      ["promote", "--tenant", "acme", "--workspace", "main", "--message", "Ship it", "--json"],
      { VOLVEL_URL: address, VOLVEL_TOKEN: "k" },
    );
    expect(result.code, result.err).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ version: 4, message: "Ship it" });
    expect(JSON.parse(seen.find((one) => one.path.endsWith("/promotions"))?.body ?? "{}")).toEqual({
      message: "Ship it",
    });
  } finally {
    await new Promise((done) => server.close(done));
  }
});

test("a service account's key does everything a CI job needs, by tenant and workspace slug", async () => {
  const tenantId = (await alice.get("/tenants")).body.items[0].id as string;
  const admin = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  const account = await alice.post(`/tenants/${tenantId}/service-accounts`, { name: "ci" });
  expect(account.status, JSON.stringify(account.body)).toBe(201);
  const bound = await alice.post(`/tenants/${tenantId}/bindings`, {
    principalType: "service_account",
    principalId: account.body.id,
    roleId: admin.id,
  });
  expect(bound.status, JSON.stringify(bound.body)).toBe(201);
  const key = await alice.post(
    `/tenants/${tenantId}/service-accounts/${account.body.id}/api-keys`,
    {
      name: "ci",
    },
  );
  const env = {
    VOLVEL_URL: url,
    VOLVEL_TOKEN: key.body.token as string,
    XDG_CONFIG_HOME: "/nonexistent",
  };

  await writeFile(join(repo, "src", "index.ts"), source("from ci"));
  const deployed = await cli(["deploy", ...target, "--dir", repo], env);
  expect(deployed.err).not.toContain("Could not list tenants");
  expect(deployed.code, deployed.err).toBe(0);
  const preview = await cli(["promote", ...target, "--preview"], env);
  expect(preview.err).not.toContain("Could not list tenants");
  const runs = await cli(["runs", ...target], env);
  expect(runs.err).not.toContain("Could not list tenants");
  expect(runs.code, runs.err).toBe(0);
});
