import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sql } from "@volvel/db";
import { folderInIndexMessage } from "@volvel/docs-engine";
import { type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { contentHash } from "./kernel/execution/basis.js";
import { type Client, CORE_VERSION, startTestApp, type TestApp } from "./testing.js";

const PASSWORD = "a-good-long-password";
const TOKEN = "tok-git-9f31c2aa-secret";

let t: TestApp;
let tenant: string;
let dev: string;
let prod: string;
let alice: Client;
let scratch: string;
let remote: Server;
let repoUrl: string;
/** A developer's clone of the repository, used to change it from the other side. */
let clone: string;

const ws = (id = dev) => `/tenants/${tenant}/workspaces/${id}`;
const sh = (args: string[], cwd: string) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const bare = () => join(scratch, "repo.git");
const scriptBody = (code: string) => ({
  description: "Written in the console.",
  input: { type: "object" },
  output: { type: "object" },
  timeoutSeconds: 30,
  retries: { limit: 0, delaySeconds: 0, backoff: false },
  uses: { connections: [], secrets: [], variables: [] },
  source: { language: "typescript", code },
});
async function deployDraft(path: string, code: string, message?: string) {
  const saved = await alice.put(`${ws()}/drafts/${path}`, {
    kind: "script",
    schemaVersion: 1,
    body: scriptBody(code),
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  const deployed = await alice.post(`${ws()}/changes/deploy`, message ? { message } : {});
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
}
const basis = async (path: string) =>
  (
    await t.db
      .selectFrom("resource")
      .select(["basis_hash", "path", "key", "title", "body"])
      .where("workspace_id", "=", dev)
      .where("path", "=", path)
      .executeTakeFirstOrThrow()
  ).basis_hash;
const state = async () => (await alice.get(`${ws()}/git`)).body.state as string;
const sourceOf = async (path: string) =>
  ((await alice.get(`${ws()}/resources/${path}`)).body.body.source as { code: string }).code;
/** Fetches the workspace's branch into the developer's clone and checks it out. */
function checkout(branch = "vx/dev") {
  sh(["fetch", "-q", "origin", branch], clone);
  sh(["checkout", "-q", "-B", "work", "FETCH_HEAD"], clone);
}
/** Changes files on the branch as a developer would, and pushes. */
function commitOnBranch(files: Record<string, string | null>, message: string) {
  checkout();
  commitHere(files, message);
}
/** The same, over what is already changed in the clone. */
function commitHere(files: Record<string, string | null>, message: string) {
  for (const [path, content] of Object.entries(files)) {
    const file = join(clone, path);
    if (content === null) rmSync(file);
    else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
  }
  sh(["add", "-A"], clone);
  sh(
    ["-c", "user.name=Dev", "-c", "user.email=dev@acme.example", "commit", "-q", "-m", message],
    clone,
  );
  sh(["push", "-q", "origin", "work:vx/dev"], clone);
}

beforeAll(async () => {
  // A repository served over HTTP by git's own backend, behind a token.
  scratch = mkdtempSync(join(tmpdir(), "vx-git-test-"));
  sh(["init", "-q", "--bare", "-b", "main", "repo.git"], scratch);
  sh(["config", "http.receivepack", "true"], bare());
  const seed = join(scratch, "seed");
  mkdirSync(join(seed, "src"), { recursive: true });
  sh(["init", "-q", "-b", "main"], seed);
  writeFileSync(join(seed, "src/index.ts"), "export {};\n");
  writeFileSync(join(seed, "README.md"), "# Acme\n");
  sh(["add", "."], seed);
  sh(
    ["-c", "user.name=Seed", "-c", "user.email=seed@acme.example", "commit", "-q", "-m", "Start"],
    seed,
  );
  sh(["push", "-q", bare(), "main"], seed);

  const expected = `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;
  remote = createServer((request, response) => {
    if (request.headers.authorization !== expected) {
      response.writeHead(401, { "www-authenticate": "Basic" }).end();
      return;
    }
    const [path = "", query = ""] = (request.url ?? "").split("?");
    const cgi = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: scratch,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: path,
        QUERY_STRING: query,
        REQUEST_METHOD: request.method ?? "GET",
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        REMOTE_USER: "token",
      },
    });
    request.pipe(cgi.stdin);
    let pending = Buffer.alloc(0);
    let headed = false;
    cgi.stdout.on("data", (chunk: Buffer) => {
      if (headed) return void response.write(chunk);
      pending = Buffer.concat([pending, chunk]);
      const end = pending.indexOf("\r\n\r\n");
      if (end < 0) return;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of pending.subarray(0, end).toString().split("\r\n")) {
        const [name = "", ...value] = line.split(": ");
        if (name.toLowerCase() === "status") status = Number(value.join(": ").split(" ")[0]);
        else headers[name] = value.join(": ");
      }
      response.writeHead(status, headers);
      response.write(pending.subarray(end + 4));
      headed = true;
    });
    cgi.stdout.on("end", () => response.end());
  });
  await new Promise<void>((resolve) => remote.listen(0, "127.0.0.1", resolve));
  repoUrl = `http://127.0.0.1:${(remote.address() as AddressInfo).port}/repo.git`;
  clone = join(scratch, "clone");
  sh(["clone", "-q", bare(), "clone"], scratch);

  t = await startTestApp({ version: CORE_VERSION });
  const roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
  tenant = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = await t.admin.post(`/tenants/${tenant}/members`, {
    email: "alice@acme.example",
    name: "Alice Admin",
    password: PASSWORD,
  });
  await t.admin.post(`/tenants/${tenant}/bindings`, {
    principalType: "member",
    principalId: member.body.id,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  alice = await t.signIn("alice@acme.example", PASSWORD);
  prod = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id;
  dev = (
    await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "main-dev",
      name: "Dev",
      type: "dev",
      linkedWorkspaceId: prod,
    })
  ).body.id;
}, 60_000);

afterAll(async () => {
  await t.stop();
  await new Promise((resolve) => remote.close(resolve));
  rmSync(scratch, { recursive: true, force: true });
});

describe("connecting a repository", () => {
  test("it is reached before it is saved, and the token is never given back", async () => {
    const wrong = await alice.put(`/tenants/${tenant}/git-repository`, {
      url: repoUrl,
      token: "nope",
    });
    expect(wrong.status).toBe(409);
    expect(wrong.body.code).toBe("repository_unreachable");
    expect(wrong.body.detail).toContain("refused the access token");
    expect((await alice.get(`/tenants/${tenant}/git-repository`)).body.repository).toBeNull();

    // A repository that was just made holds nothing to start a branch from, and one whose
    // default branch goes by another name is told its branches.
    sh(["init", "-q", "--bare", "-b", "main", "empty.git"], scratch);
    const empty = await alice.put(`/tenants/${tenant}/git-repository`, {
      url: repoUrl.replace("repo.git", "empty.git"),
      token: TOKEN,
    });
    expect(empty.status).toBe(409);
    expect(empty.body.detail).toBe(
      "The repository is empty. Make a first commit on main there (a README will do), then try again: each workspace's branch starts from it.",
    );
    const misnamed = await alice.put(`/tenants/${tenant}/git-repository`, {
      url: repoUrl,
      token: TOKEN,
      defaultBranch: "trunk",
    });
    expect(misnamed.status).toBe(409);
    expect(misnamed.body.detail).toBe(
      "The repository has no branch called trunk. It has main: give one of them as the default branch.",
    );
    expect((await alice.get(`/tenants/${tenant}/git-repository`)).body.repository).toBeNull();

    const insecure = await alice.put(`/tenants/${tenant}/git-repository`, {
      url: "http://example.com/acme/repo.git",
      token: TOKEN,
    });
    expect(insecure.status).toBe(400);
    const withUser = await alice.put(`/tenants/${tenant}/git-repository`, {
      url: "https://user:pass@example.com/acme/repo.git",
      token: TOKEN,
    });
    expect(withUser.status).toBe(400);

    const saved = await alice.put(`/tenants/${tenant}/git-repository`, {
      url: repoUrl,
      token: TOKEN,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({
      url: repoUrl,
      defaultBranch: "main",
      folder: "platform",
      paused: false,
      credentialKind: "token",
      releaseBranch: "release",
    });
    expect(saved.body.verifiedAt).toEqual(expect.any(String));
    expect(
      JSON.stringify((await alice.get(`/tenants/${tenant}/git-repository`)).body),
    ).not.toContain(TOKEN);
    // Stored encrypted, and kept when the repository is saved again without one.
    const row = await t.db
      .selectFrom("git_repository")
      .select("credential")
      .executeTakeFirstOrThrow();
    expect(row.credential.toString("utf8")).not.toContain(TOKEN);
    const again = await alice.put(`/tenants/${tenant}/git-repository`, { url: repoUrl });
    expect(again.status).toBe(200);
  });

  test("a stored token does not follow a changed address to another host (D10)", async () => {
    const elsewhere = repoUrl.replace("127.0.0.1", "localhost");
    expect(elsewhere).not.toBe(repoUrl);
    const refused = await alice.put(`/tenants/${tenant}/git-repository`, { url: elsewhere });
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(refused.body.detail).toMatch(/Enter the access token again/);
    expect((await alice.get(`/tenants/${tenant}/git-repository`)).body.repository.url).toBe(
      repoUrl,
    );
    // The same host, another path: the token is still for it.
    const samePlace = await alice.put(`/tenants/${tenant}/git-repository`, { url: repoUrl });
    expect(samePlace.status).toBe(200);
  });

  test("a dev workspace follows a branch of its own, never the default one", async () => {
    expect((await alice.put(`${ws()}/git`, { branch: "main" })).status).toBe(409);
    expect((await alice.put(`${ws()}/git`, { branch: "bad..name" })).status).toBe(400);
    const refused = await alice.put(`${ws(prod)}/git`, { branch: "vx/prod" });
    expect(refused.body.code).toBe("production_workspace");
    const followed = await alice.put(`${ws()}/git`, { branch: "vx/dev" });
    expect(followed.body).toMatchObject({ branch: "vx/dev", state: "never", syncedCommit: null });
  });
});

describe("pushing", () => {
  test("a deploy leaves the workspace ahead, and a push commits it as the person who asked", async () => {
    await deployDraft("orders/hello", "export default async () => ({ hello: 1 });\n", "Say hello");
    expect(await state()).toBe("ahead");
    const pushed = await alice.post(`${ws()}/git/push`, { message: "Say hello" });
    expect(pushed.body).toMatchObject({ status: "done", state: "synced" });
    expect(sh(["log", "--format=%an <%ae>|%cn|%s", "vx/dev", "-1"], bare())).toBe(
      "Alice Admin <alice@acme.example>|Platform|Say hello",
    );
    expect(sh(["rev-parse", "vx/dev"], bare())).toBe(pushed.body.commit);
    // The branch started from the default branch, and only the folder was written.
    expect(sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare()).split("\n")).toEqual([
      "README.md",
      "platform/orders/hello.script.ts",
      "platform/orders/hello.script.yaml",
      "src/index.ts",
    ]);
    expect(sh(["show", "vx/dev:platform/orders/hello.script.ts"], bare())).toBe(
      "export default async () => ({ hello: 1 });",
    );
    expect(sh(["rev-parse", "main"], bare())).toBe(sh(["rev-parse", "vx/dev~1"], bare()));
    expect((await alice.get(`${ws()}/git`)).body.syncedCommit).toBe(pushed.body.commit);
  });

  test("a push says the resources it wrote are what the repository has: a deploy of them is not held back", async () => {
    expect(await basis("orders/hello")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("pushing with nothing new says so and writes nothing", async () => {
    const before = sh(["rev-parse", "vx/dev"], bare());
    expect((await alice.post(`${ws()}/git/push`, {})).body).toMatchObject({ status: "nothing" });
    expect(sh(["rev-parse", "vx/dev"], bare())).toBe(before);
  });

  test("a change outside the folder on the branch does not get in the way", async () => {
    commitOnBranch({ "src/index.ts": "export const changed = true;\n" }, "Code change");
    await deployDraft("orders/hello", "export default async () => ({ hello: 2 });\n");
    const pushed = await alice.post(`${ws()}/git/push`, { message: "Second" });
    expect(pushed.body.status).toBe("done");
    expect(sh(["show", "vx/dev:src/index.ts"], bare())).toBe("export const changed = true;");
    expect(sh(["show", "vx/dev:platform/orders/hello.script.ts"], bare())).toContain("hello: 2");
  });

  test("a change inside the folder on the branch refuses the push until it is pulled", async () => {
    commitOnBranch(
      {
        "platform/orders/hello.script.ts":
          "export default async () => ({ hello: 'from the editor' });\n",
      },
      "Edit in an editor",
    );
    await deployDraft("orders/other", "export default async () => ({ other: true });\n");
    const refused = await alice.post(`${ws()}/git/push`, {});
    expect(refused.body).toMatchObject({
      status: "refused",
      state: "behind",
      changedOnBranch: ["platform/orders/hello.script.ts"],
    });
    expect(await state()).toBe("behind");
  });
});

describe("pulling", () => {
  test("what a developer changed on the branch is deployed, and what the workspace added is kept", async () => {
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    expect(pulled.body, JSON.stringify(pulled.body)).toMatchObject({
      status: "done",
      applied: ["platform/orders/hello.script"],
      conflicts: [],
      // The workspace still has `orders/other`, which the branch does not.
      state: "ahead",
    });
    expect(await sourceOf("orders/hello")).toContain("from the editor");
    expect(await sourceOf("orders/other")).toContain("other: true");
    // What was taken from the branch is in step with it; what is only here is not.
    const taken = await t.db
      .selectFrom("resource")
      .select(["basis_hash", "path", "key", "title", "body"])
      .where("workspace_id", "=", dev)
      .where("path", "=", "orders/hello")
      .executeTakeFirstOrThrow();
    expect(taken.basis_hash).toBe(contentHash(taken));
    expect(await basis("orders/other")).toBeNull();
    const deployment = await t.db
      .selectFrom("deployment")
      .select("message")
      .where("workspace_id", "=", dev)
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    expect(deployment.message).toMatch(/^Pulled [0-9a-f]{7} from vx\/dev$/);

    expect((await alice.post(`${ws()}/git/push`, { message: "Add other" })).body.status).toBe(
      "done",
    );
    expect(await state()).toBe("synced");
    expect(sh(["ls-tree", "-r", "--name-only", "vx/dev", "platform"], bare()).split("\n")).toEqual([
      "platform/orders/hello.script.ts",
      "platform/orders/hello.script.yaml",
      "platform/orders/other.script.ts",
      "platform/orders/other.script.yaml",
    ]);
  });

  test("a resource added and one removed on the branch are added and removed here", async () => {
    checkout();
    const yaml = readFileSync(join(clone, "platform/orders/other.script.yaml"), "utf8");
    commitOnBranch(
      {
        "platform/orders/third.script.yaml": yaml,
        "platform/orders/third.script.ts": "export default async () => ({ third: true });\n",
        "platform/orders/other.script.yaml": null,
        "platform/orders/other.script.ts": null,
      },
      "Add third, remove other",
    );
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    expect(pulled.body).toMatchObject({ status: "done", state: "synced" });
    expect(pulled.body.applied.sort()).toEqual([
      "platform/orders/other.script",
      "platform/orders/third.script",
    ]);
    expect(await sourceOf("orders/third")).toContain("third: true");
    expect((await alice.get(`${ws()}/resources/orders/other`)).status).toBe(404);
  });

  test("a page of documentation on the branch is pulled as the page it is, and pushed back as the same file", async () => {
    checkout();
    const page = "---\ntitle: Handbook\ndescription: How the shop runs.\n---\n\nStart here.\n";
    commitOnBranch(
      {
        "platform/docs/handbook/index.md": page,
        // Markdown outside the folder of pages is nobody's page.
        "platform/NOTES.md": "# Notes\n",
      },
      "Add the handbook",
    );
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    expect(pulled.body, JSON.stringify(pulled.body)).toMatchObject({
      status: "done",
      state: "synced",
      applied: ["platform/docs/handbook/index"],
    });
    const stored = await t.db
      .selectFrom("resource")
      .select(["kind", "title", "ownership", "body"])
      .where("workspace_id", "=", dev)
      .where("path", "=", "handbook/index")
      .executeTakeFirstOrThrow();
    expect(stored).toMatchObject({ kind: "doc", title: "Handbook", ownership: "ui" });
    expect(stored.body).toEqual({ source: page });
    // Nothing to push: what the workspace holds is the file, byte for byte.
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("nothing");
    checkout();
    expect(readFileSync(join(clone, "platform/docs/handbook/index.md"), "utf8")).toBe(page);
  });

  test("a resource changed on both sides is a conflict, settled one way or the other", async () => {
    commitOnBranch(
      { "platform/orders/hello.script.ts": "export default async () => ({ hello: 'theirs' });\n" },
      "Theirs",
    );
    await deployDraft("orders/hello", "export default async () => ({ hello: 'mine' });\n");
    const conflict = await alice.post(`${ws()}/git/pull`, {});
    expect(conflict.body).toMatchObject({
      status: "refused",
      state: "conflict",
      conflicts: ["platform/orders/hello.script"],
      applied: [],
    });
    expect(await sourceOf("orders/hello")).toContain("mine");

    // Keeping mine deploys nothing, and the next push puts mine on the branch.
    const mine = await alice.post(`${ws()}/git/pull`, {
      // As a resource was named before files were kept anywhere: still understood.
      resolutions: { "orders/hello.script": "mine" },
    });
    expect(mine.body).toMatchObject({ status: "nothing", state: "ahead", conflicts: [] });
    expect((await alice.post(`${ws()}/git/push`, { message: "Keep mine" })).body.status).toBe(
      "done",
    );
    expect(sh(["show", "vx/dev:platform/orders/hello.script.ts"], bare())).toContain("mine");

    // And the other way: taking theirs deploys the branch's version.
    commitOnBranch(
      {
        "platform/orders/hello.script.ts":
          "export default async () => ({ hello: 'theirs again' });\n",
      },
      "Theirs again",
    );
    await deployDraft("orders/hello", "export default async () => ({ hello: 'mine again' });\n");
    const theirs = await alice.post(`${ws()}/git/pull`, {
      resolutions: { "platform/orders/hello.script": "theirs" },
    });
    expect(theirs.body).toMatchObject({ status: "done", state: "synced" });
    expect(await sourceOf("orders/hello")).toContain("theirs again");
  });

  test("files on the branch that cannot be deployed are refused, and the workspace is left as it was", async () => {
    commitOnBranch(
      {
        "platform/orders/hello.script.ts":
          'import x from "../../src/index.ts";\nexport default async () => x;\n',
      },
      "Import the repository's code",
    );
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    expect(pulled.body.status).toBe("failed");
    expect(pulled.body.problem).toContain("may import only @volvel/sdk and node: modules");
    expect(await sourceOf("orders/hello")).toContain("theirs again");
    expect((await alice.get(`${ws()}/git`)).body).toMatchObject({ state: "error" });
    // Put right on the branch, the next pull goes through.
    commitOnBranch(
      { "platform/orders/hello.script.ts": "export default async () => ({ hello: 'fixed' });\n" },
      "Fix",
    );
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toBe("done");
    expect(await sourceOf("orders/hello")).toContain("fixed");
  });

  test("a folder holding far more than resources is not read in", async () => {
    const { PULL_LIMITS } = await import("./kernel/git.js");
    const before = { ...PULL_LIMITS };
    commitOnBranch(
      {
        "platform/notes/long.script.ts": `// ${"x".repeat(5000)}\nexport default async () => 1;\n`,
      },
      "A long file",
    );
    try {
      PULL_LIMITS.bytes = 2000;
      const pulled = await alice.post(`${ws()}/git/pull`, {});
      expect(pulled.body.status).toBe("failed");
      expect(pulled.body.problem).toContain("holds more than a pull takes in");
      expect((await alice.get(`${ws()}/git`)).body).toMatchObject({ state: "error" });
    } finally {
      Object.assign(PULL_LIMITS, before);
    }
    // Within the limit, the same branch is taken in.
    commitOnBranch({ "platform/notes/long.script.ts": null }, "Remove it");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toMatch(/done|nothing/);
  });
});

describe("seeing both sides, drafts and releases", () => {
  test("a file changed on both sides is shown side by side before anything is pulled", async () => {
    commitOnBranch(
      { "platform/orders/hello.script.ts": "export default async () => ({ hello: 'branch' });\n" },
      "Branch side",
    );
    await deployDraft("orders/hello", "export default async () => ({ hello: 'here' });\n");
    const compared = (await alice.get(`${ws()}/git/compare`)).body;
    expect(compared).toMatchObject({ branch: "vx/dev", exists: true, conflicts: 1 });
    expect(compared.head).toMatchObject({ message: "Branch side", author: "Dev" });
    const clash = compared.files.find(
      (file: { path: string }) => file.path === "platform/orders/hello.script.ts",
    );
    expect(clash).toMatchObject({ here: true, branch: true, conflict: true, change: "changed" });
    expect(clash.mine).toContain("here");
    expect(clash.theirs).toContain("branch");
    // Nothing changed by looking.
    expect(await sourceOf("orders/hello")).toContain("here");
    await alice.post(`${ws()}/git/pull`, {
      resolutions: { "platform/orders/hello.script": "mine" },
    });
    expect((await alice.post(`${ws()}/git/push`, { message: "Keep here" })).body.status).toBe(
      "done",
    );
  });

  test("drafts can be pushed before they are deployed, for a developer to pick up", async () => {
    const saved = await alice.put(`${ws()}/drafts/orders/drafted`, {
      kind: "script",
      schemaVersion: 1,
      body: scriptBody("export default async () => ({ drafted: true });\n"),
    });
    expect(saved.status).toBe(200);
    const withDrafts = (await alice.get(`${ws()}/git/compare?drafts=true`)).body;
    expect(withDrafts.files.map((file: { path: string }) => file.path)).toContain(
      "platform/orders/drafted.script.ts",
    );
    // A file the branch never had is new here, which is how a resource made in the console
    // or taken over from the repository's code first shows.
    expect(
      withDrafts.files.find(
        (file: { path: string }) => file.path === "platform/orders/drafted.script.yaml",
      ),
    ).toMatchObject({ here: true, branch: false, conflict: false, change: "new_here" });
    const pushed = await alice.post(`${ws()}/git/push`, {
      message: "Work in progress",
      drafts: true,
    });
    expect(pushed.body.status).toBe("done");
    expect(sh(["show", "vx/dev:platform/orders/drafted.script.ts"], bare())).toContain("drafted");
    // Set aside, and the next push takes it off the branch again.
    await alice.delete(`${ws()}/drafts/orders/drafted`);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
  });

  test("a plain push leaves on the branch the files of drafts that are still saved (REL-04)", async () => {
    await alice.put(`${ws()}/drafts/orders/kept`, {
      kind: "script",
      schemaVersion: 1,
      body: scriptBody("export default async () => ({ kept: true });\n"),
    });
    expect(
      (await alice.post(`${ws()}/git/push`, { message: "Work in progress", drafts: true })).body
        .status,
    ).toBe("done");
    const onBranch = () => sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare());
    expect(onBranch()).toContain("platform/orders/kept.script.ts");
    // A plain push is of what is deployed: the draft is still saved, so its file stays.
    const plain = await alice.post(`${ws()}/git/push`, {});
    expect(plain.body, JSON.stringify(plain.body)).toMatchObject({
      status: expect.stringMatching(/done|nothing/),
    });
    expect(onBranch()).toContain("platform/orders/kept.script.ts");
    expect((await alice.get(`${ws()}/git`)).body.state).toBe("synced");
    // Set aside, the next plain push takes it off.
    await alice.delete(`${ws()}/drafts/orders/kept`);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    expect(onBranch()).not.toContain("platform/orders/kept.script.ts");
  });

  test("a promotion commits what production now runs to its release branch", async () => {
    const promoted = await alice.post(`${ws()}/promotions`, {});
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(201);
    expect(promoted.body.release).toEqual({ status: "done", branch: "release/main" });
    expect(sh(["show", "release/main:platform/orders/hello.script.ts"], bare())).toContain("here");
    expect(sh(["log", "--format=%s", "release/main", "-1"], bare())).toMatch(
      /^Promoted version \d+ to main$/,
    );
    // Asked again, with nothing new, it writes nothing.
    expect((await alice.post(`${ws(prod)}/git/release`, {})).body).toEqual({
      status: "nothing",
      branch: "release/main",
    });
    // History tells a release commit from a push: the console words it "Release".
    const history = (await alice.get(`${ws(prod)}/git/operations`)).body.items;
    expect(history[0]).toMatchObject({ kind: "release", status: "nothing" });
    expect(history.find((one: { status: string }) => one.status === "done")).toMatchObject({
      kind: "release",
      detail: { release: "release/main" },
    });
    const branches = (await alice.get(`/tenants/${tenant}/git-branches`)).body.items;
    expect(branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ workspaceId: dev, branch: "vx/dev", mode: "follows" }),
        expect.objectContaining({ workspaceId: prod, branch: "release/main", mode: "release" }),
      ]),
    );
  });

  test("the repository can be checked again, and says when it last worked", async () => {
    const checked = await alice.post(`/tenants/${tenant}/git-repository/check`, {});
    expect(checked.body).toMatchObject({ ok: true, problem: null });
    expect(checked.body.repository.verifiedAt).toEqual(expect.any(String));
  });
});

/** A dev workspace of its own that follows a branch of its own, and what these tests do in it. */
async function following(name: string) {
  const made = await alice.post(`/tenants/${tenant}/workspaces`, {
    slug: name,
    name,
    type: "dev",
    linkedWorkspaceId: prod,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const at = ws(made.body.id);
  await alice.put(`/tenants/${tenant}/git-repository`, { url: repoUrl, token: TOKEN });
  expect((await alice.put(`${at}/git`, { branch: `vx/${name}` })).status).toBe(200);
  const save = async (path: string, value: string, extra: object = {}) => {
    const draft = await alice.get(`${at}/drafts/${path}`);
    const saved = await alice.put(`${at}/drafts/${path}`, {
      kind: "variable",
      schemaVersion: 1,
      body: { default: value },
      ...(draft.status === 200 ? { revision: draft.body.revision } : {}),
      ...extra,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  };
  const deploy = async (paths?: string[]) => {
    const done = await alice.post(`${at}/changes/deploy`, paths ? { paths } : {});
    expect(done.status, JSON.stringify(done.body)).toBe(201);
  };
  const push = async (drafts = false) =>
    (await alice.post(`${at}/git/push`, drafts ? { drafts: true } : {})).body;
  /** The variables on the branch, by file, with the value each says. */
  const onBranch = () =>
    Object.fromEntries(
      sh(["ls-tree", "-r", "--name-only", `vx/${name}`, "platform"], bare())
        .split("\n")
        .filter((file) => file.endsWith(".variable.yaml"))
        .map((file) => [
          file.replace("platform/", "").replace(".variable.yaml", ""),
          /default: "?([^"\n]*)/.exec(sh(["show", `vx/${name}:${file}`], bare()))?.[1],
        ]),
    );
  const differ = async () =>
    (await alice.get(`${at}/git/compare`)).body.files.map((file: { path: string }) => file.path);
  return { at, save, deploy, push, onBranch, differ };
}

describe("a plain push after a push with drafts (#1079)", () => {
  test("leaves a drafted rename as it is on the branch, through more saves, until the draft is deleted", async () => {
    const w = await following("drafted-rename");
    await w.save("one", "1");
    await w.save("two", "2");
    await w.deploy();
    expect((await w.push()).status).toBe("done");
    await w.save("one", "1", { path: "uno" });
    expect((await w.push(true)).status).toBe("done");
    expect(w.onBranch()).toEqual({ uno: "1", two: "2" });

    // Something else is deployed and pushed. The comparison counts that alone.
    await w.save("two", "3");
    await w.deploy(["two"]);
    expect(await w.differ()).toEqual(["platform/two.variable.yaml"]);
    const pushed = await w.push();
    expect(pushed, JSON.stringify(pushed)).toMatchObject({ status: "done", state: "synced" });
    expect(w.onBranch()).toEqual({ uno: "1", two: "3" });

    // Saved again, with another value and then at another path, the draft still holds its files.
    await w.save("uno", "4");
    expect((await w.push()).status).toBe("nothing");
    await w.save("uno", "4", { path: "eins" });
    expect((await w.push()).status).toBe("nothing");
    expect(w.onBranch()).toEqual({ uno: "1", two: "3" });
    // A pull takes nothing, and the push after it still knows.
    expect((await alice.post(`${w.at}/git/pull`, {})).body).toMatchObject({
      status: "nothing",
      state: "synced",
    });
    expect((await w.push()).status).toBe("nothing");

    // The draft is deleted: the branch is what is deployed again.
    expect((await alice.delete(`${w.at}/drafts/eins`)).status).toBe(204);
    expect(await w.differ()).toEqual(["platform/one.variable.yaml", "platform/uno.variable.yaml"]);
    expect((await w.push()).status).toBe("done");
    expect(w.onBranch()).toEqual({ one: "1", two: "3" });
  });

  test("leaves a drafted rename that is then deployed, and writes nothing more", async () => {
    const w = await following("drafted-deployed");
    await w.save("one", "1");
    await w.deploy();
    await w.push();
    await w.save("one", "1", { path: "uno" });
    await w.push(true);
    await w.deploy();
    expect((await w.push()).status).toBe("nothing");
    expect(w.onBranch()).toEqual({ uno: "1" });
  });

  test("leaves a drafted deletion deleted, and puts the file back once the draft is deleted", async () => {
    const w = await following("drafted-deletion");
    await w.save("one", "1");
    await w.save("two", "2");
    await w.deploy();
    await w.push();
    await w.save("one", "1", { deleted: true });
    expect((await w.push(true)).status).toBe("done");
    expect(w.onBranch()).toEqual({ two: "2" });
    expect(await w.differ()).toEqual([]);
    expect((await w.push()).status).toBe("nothing");
    expect(w.onBranch()).toEqual({ two: "2" });
    expect((await alice.delete(`${w.at}/drafts/one`)).status).toBe(204);
    expect((await w.push()).status).toBe("done");
    expect(w.onBranch()).toEqual({ one: "1", two: "2" });
  });

  test("leaves a drafted move of a folder", async () => {
    const w = await following("drafted-move");
    await w.save("inventory/limit", "1");
    await w.save("two", "2");
    await w.deploy();
    await w.push();
    const moved = await alice.post(`${w.at}/drafts/batch`, {
      move: { from: "inventory", to: "stock" },
    });
    expect(moved.status, JSON.stringify(moved.body)).toBeLessThan(300);
    expect((await w.push(true)).status).toBe("done");
    const plain = await w.push();
    expect(plain, JSON.stringify(plain)).toMatchObject({ status: "nothing" });
    expect(w.onBranch()).toEqual({ "stock/limit": "1", two: "2" });
    expect((await alice.delete(`${w.at}/drafts/stock/limit`)).status).toBe(204);
    expect((await w.push()).status).toBe("done");
    expect(w.onBranch()).toEqual({ "inventory/limit": "1", two: "2" });
  });

  test("leaves a drafted value beside what else is pushed", async () => {
    const w = await following("drafted-value");
    await w.save("one", "1");
    await w.save("two", "2");
    await w.deploy();
    await w.push();
    await w.save("one", "drafted");
    await w.push(true);
    await w.save("two", "3");
    await w.deploy(["two"]);
    const pushed = await w.push();
    expect(pushed, JSON.stringify(pushed)).toMatchObject({ status: "done" });
    expect(w.onBranch()).toEqual({ one: "drafted", two: "3" });
  });

  test("writes what is deployed where no push with drafts put or removed anything", async () => {
    const w = await following("drafted-unpushed");
    await w.save("one", "1");
    await w.deploy();
    await w.push();
    // Deployed since, and saved as drafts that were never pushed: one deleted, one as it was.
    await w.save("one", "2");
    await w.save("two", "2");
    await w.deploy();
    await w.save("two", "2", { deleted: true });
    await w.save("one", "1");
    expect((await w.push()).status).toBe("done");
    expect(w.onBranch()).toEqual({ one: "2", two: "2" });
  });
});

describe("a folder the console moved (decision 0031, #809)", () => {
  test("a pull of a branch that still has the old paths moves nothing back: sync never builds the code", async () => {
    const moves = (
      await alice.post(`/tenants/${tenant}/workspaces`, {
        slug: "moves",
        name: "Moves",
        type: "dev",
      })
    ).body.id as string;
    const mw = ws(moves);
    const rows = async () =>
      Object.fromEntries(
        (
          await t.db
            .selectFrom("resource")
            .select(["path", "key", "ownership", "meta"])
            .where("workspace_id", "=", moves)
            .execute()
        ).map((row) => [row.path, row]),
      );
    // A script the repository's TypeScript defines, as `volvel deploy` brings it.
    const unsigned = {
      formatVersion: 4 as const,
      sdkVersion: "0.13.0",
      core: { min: "0.0.0", below: "99.0.0" },
      manifests: [
        {
          kind: "script",
          schemaVersion: 1,
          path: "inventory/quote",
          ownership: "code",
          source: { file: "src/scripts.ts", generated: false },
          body: {
            entry: "quote",
            input: { type: "object" },
            output: { type: "object" },
            timeoutSeconds: 30,
            retries: { limit: 0, delaySeconds: 0, backoff: false },
            uses: { connections: [], secrets: [], variables: [] },
          },
        } as BundleManifest,
      ],
      code: "export const quote = { execute: async () => ({ quote: 1 }) };\n",
    };
    const uploaded = await alice.post(`${mw}/bundles`, {
      ...unsigned,
      digest: bundleDigest(unsigned),
    });
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const deployed = await alice.post(`${mw}/deployments`, { bundleId: uploaded.body.id });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    // And one the console owns, in the same folder.
    const saved = await alice.put(`${mw}/drafts/inventory/note`, {
      kind: "script",
      schemaVersion: 1,
      body: scriptBody("export default async () => ({ note: 1 });\n"),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await alice.post(`${mw}/changes/deploy`, {})).status).toBe(201);
    expect((await alice.put(`${mw}/git`, { branch: "vx/moves" })).status).toBe(200);
    expect((await alice.post(`${mw}/git/push`, {})).body.status).toBe("done");
    const old = sh(["rev-parse", "vx/moves"], bare());

    // The console moves the folder.
    const moved = await alice.post(`${mw}/drafts/batch`, {
      move: { from: "inventory", to: "stock" },
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await alice.post(`${mw}/changes/deploy`, {})).status).toBe(201);
    expect((await rows())["stock/quote"]).toMatchObject({
      key: "inventory/quote",
      ownership: "code",
      meta: { moved: { from: "inventory/quote" } },
    });

    // The branch still says the old paths. A pull takes nothing from it, and moves nothing back.
    const pulled = await alice.post(`${mw}/git/pull`, {});
    expect(pulled.body, JSON.stringify(pulled.body)).toMatchObject({
      status: "nothing",
      state: "ahead",
      commit: old,
    });
    let now = await rows();
    expect(Object.keys(now).sort()).toEqual(["stock/note", "stock/quote"]);

    // A developer's change on the branch elsewhere is pulled, and the folder stays where it is.
    sh(["fetch", "-q", "origin", "vx/moves"], clone);
    sh(["checkout", "-q", "-B", "moves", "FETCH_HEAD"], clone);
    const yaml = readFileSync(join(clone, "platform/inventory/note.script.yaml"), "utf8");
    mkdirSync(join(clone, "platform/orders"), { recursive: true });
    writeFileSync(
      join(clone, "platform/orders/count.script.yaml"),
      yaml
        .split("\n")
        .filter((line) => !line.startsWith("key:"))
        .join("\n"),
    );
    writeFileSync(
      join(clone, "platform/orders/count.script.ts"),
      "export default async () => ({ count: 1 });\n",
    );
    sh(["add", "-A"], clone);
    sh(
      ["-c", "user.name=Dev", "-c", "user.email=dev@acme.example", "commit", "-q", "-m", "Count"],
      clone,
    );
    sh(["push", "-q", "origin", "moves:vx/moves"], clone);
    const again = await alice.post(`${mw}/git/pull`, {});
    expect(again.body, JSON.stringify(again.body)).toMatchObject({
      status: "done",
      applied: ["platform/orders/count.script"],
    });
    now = await rows();
    expect(Object.keys(now).sort()).toEqual(["orders/count", "stock/note", "stock/quote"]);
    expect(now["stock/quote"]).toMatchObject({
      key: "inventory/quote",
      ownership: "code",
      meta: { moved: { from: "inventory/quote" } },
    });

    // A push writes the console's file at the new path, and none for what the code defines.
    expect((await alice.post(`${mw}/git/push`, {})).body.status).toBe("done");
    const files = sh(["ls-tree", "-r", "--name-only", "vx/moves", "platform"], bare()).split("\n");
    expect(files).toEqual([
      "platform/orders/count.script.ts",
      "platform/orders/count.script.yaml",
      "platform/stock/note.script.ts",
      "platform/stock/note.script.yaml",
    ]);
  }, 120_000);
});

describe("safety", () => {
  test("a paused repository is not pushed to, until it is saved again", async () => {
    await t.db
      .updateTable("git_repository")
      .set({ paused: true })
      .where("tenant_id", "=", tenant)
      .execute();
    const refused = await alice.post(`${ws()}/git/push`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("git_paused");
    await alice.put(`/tenants/${tenant}/git-repository`, { url: repoUrl });
    expect((await alice.post(`${ws()}/git/push`, {})).status).toBe(200);
  });

  test("a resource renamed in the console is committed as its file moved, saying the key it keeps", async () => {
    const code = "export default async () => ({ moved: true });\n";
    await deployDraft("moves/one", code);
    expect((await alice.post(`${ws()}/git/push`, {})).status).toBe(200);
    expect(sh(["show", "vx/dev:platform/moves/one.script.ts"], bare())).toBe(code.trim());

    const renamed = await alice.put(`${ws()}/drafts/moves/one`, {
      kind: "script",
      schemaVersion: 1,
      body: scriptBody(code),
      path: "moves/two",
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    const deployed = await alice.post(`${ws()}/changes/deploy`, {});
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(deployed.body.summary).toMatchObject({ renamed: 1, created: 0, deleted: 0 });
    expect((await alice.post(`${ws()}/git/push`, {})).status).toBe(200);

    expect(sh(["show", "vx/dev:platform/moves/two.script.yaml"], bare()).split("\n")[0]).toBe(
      "key: moves/one",
    );
    expect(sh(["show", "vx/dev:platform/moves/two.script.ts"], bare())).toBe(code.trim());
    expect(() => sh(["show", "vx/dev:platform/moves/one.script.yaml"], bare())).toThrow();
    // Read back from the branch it is the same resource: a pull finds nothing to do.
    expect(await state()).toBe("synced");
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    expect(pulled.status, JSON.stringify(pulled.body)).toBe(200);
    expect(pulled.body.applied).toEqual([]);
  });

  test("a file a developer keeps under src/ is pulled, edited in the console, and written back where it is", async () => {
    const written =
      '# How many devices one person may hold.\nschemaVersion: 1\nbody:\n  default: "5"\n';
    commitOnBranch(
      {
        "volvel.yaml": "roots:\n  - src\n",
        "src/lending/limit.variable.yaml": written,
      },
      "Keep the limit beside the code",
    );
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    expect(pulled.body, JSON.stringify(pulled.body)).toMatchObject({
      status: "done",
      state: "synced",
      applied: ["src/lending/limit.variable"],
    });
    expect((await alice.get(`${ws()}/resources/lending/limit`)).body).toMatchObject({
      ownership: "ui",
      definedIn: "src/lending/limit.variable.yaml",
      body: { default: "5" },
    });
    // Nothing was said differently here, so the file is left as its author wrote it.
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("nothing");
    expect(sh(["show", "vx/dev:src/lending/limit.variable.yaml"], bare())).toContain(
      "# How many devices",
    );

    // The developer changes it again. The workspace said nothing else in between, so this
    // is theirs to take, though the file was never in the console's own form.
    commitOnBranch(
      { "src/lending/limit.variable.yaml": written.replace('"5"', '"4" # for now') },
      "Fewer, for now",
    );
    const again = await alice.post(`${ws()}/git/pull`, {});
    expect(again.body, JSON.stringify(again.body)).toMatchObject({
      status: "done",
      state: "synced",
      conflicts: [],
    });
    expect((await alice.get(`${ws()}/resources/lending/limit`)).body.body).toEqual({
      default: "4",
    });

    // Changed in the console, it is committed where the repository keeps it.
    const saved = await alice.put(`${ws()}/drafts/lending/limit`, {
      kind: "variable",
      schemaVersion: 1,
      body: { default: "6" },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    expect((await alice.get(`${ws()}/resources/lending/limit`)).body.definedIn).toBe(
      "src/lending/limit.variable.yaml",
    );
    const before = sh(["rev-parse", "vx/dev:src/index.ts"], bare());
    const pushed = await alice.post(`${ws()}/git/push`, {});
    expect(pushed.body, JSON.stringify(pushed.body)).toMatchObject({
      status: "done",
      state: "synced",
    });
    // Only the value changed: the comments its author wrote are where they were.
    expect(sh(["show", "vx/dev:src/lending/limit.variable.yaml"], bare())).toBe(
      '# How many devices one person may hold.\nschemaVersion: 1\nbody:\n  default: "6" # for now',
    );
    // And the workspace and its branch agree: nothing is left to push or to pull.
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("nothing");
    expect((await alice.post(`${ws()}/git/pull`, {})).body).toMatchObject({
      status: "nothing",
      state: "synced",
    });
    expect((await alice.get(`${ws()}/git/compare`)).body.files).toEqual([]);
    expect(() => sh(["show", "vx/dev:platform/lending/limit.variable.yaml"], bare())).toThrow();
    expect(sh(["rev-parse", "vx/dev:src/index.ts"], bare())).toBe(before);
    expect(sh(["diff", "--name-only", "vx/dev~1", "vx/dev"], bare())).toBe(
      "src/lending/limit.variable.yaml",
    );
  });

  test("renamed in the console, a file under src/ moves there, and one that says its path stays", async () => {
    commitOnBranch(
      {
        "tools/retention.variable.yaml":
          'path: lending/retention\nschemaVersion: 1\nbody:\n  default: "30"\n',
      },
      "A file outside every root says its path",
    );
    expect((await alice.post(`${ws()}/git/pull`, {})).body).toMatchObject({
      status: "done",
      applied: ["tools/retention.variable"],
    });
    for (const [from, to] of [
      ["lending/limit", "lending/cap"],
      ["lending/retention", "lending/keep-for"],
    ]) {
      const current = (await alice.get(`${ws()}/resources/${from}`)).body.body;
      const renamed = await alice.put(`${ws()}/drafts/${from}`, {
        kind: "variable",
        schemaVersion: 1,
        body: current,
        path: to,
      });
      expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    }
    const deployed = await alice.post(`${ws()}/changes/deploy`, {});
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    expect(deployed.body.summary).toMatchObject({ renamed: 2, created: 0, deleted: 0 });
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");

    // The file moved with what its author wrote in it: the heading stays on top.
    expect(sh(["show", "vx/dev:src/lending/cap.variable.yaml"], bare()).split("\n")).toEqual([
      "# How many devices one person may hold.",
      "key: lending/limit",
      "schemaVersion: 1",
      "body:",
      '  default: "6" # for now',
    ]);
    expect(() => sh(["show", "vx/dev:src/lending/limit.variable.yaml"], bare())).toThrow();
    expect(sh(["show", "vx/dev:tools/retention.variable.yaml"], bare()).split("\n")).toEqual([
      "key: lending/retention",
      "path: lending/keep-for",
      "schemaVersion: 1",
      "body:",
      '  default: "30"',
    ]);
    // Read back from the branch they are the same resources: a pull finds nothing to do.
    const again = await alice.post(`${ws()}/git/pull`, {});
    expect(again.body, JSON.stringify(again.body)).toMatchObject({
      status: "nothing",
      state: "synced",
      applied: [],
    });
  });

  test("a rename here and a change there to the same file is one conflict, and deleting removes the file", async () => {
    commitOnBranch(
      {
        "src/lending/cap.variable.yaml":
          'key: lending/limit\nschemaVersion: 1\nbody:\n  default: "9"\n',
      },
      "Raise the cap",
    );
    const current = (await alice.get(`${ws()}/resources/lending/cap`)).body.body;
    await alice.put(`${ws()}/drafts/lending/cap`, {
      kind: "variable",
      schemaVersion: 1,
      body: current,
      path: "lending/ceiling",
    });
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    const compared = (await alice.get(`${ws()}/git/compare`)).body;
    expect(
      compared.files
        .filter((file: { resource: string }) => file.resource === "src/lending/cap.variable")
        .map((file: { path: string }) => file.path),
    ).toEqual(["src/lending/cap.variable.yaml", "src/lending/ceiling.variable.yaml"]);
    const conflict = await alice.post(`${ws()}/git/pull`, {});
    expect(conflict.body).toMatchObject({
      status: "refused",
      conflicts: ["src/lending/cap.variable"],
    });
    const theirs = await alice.post(`${ws()}/git/pull`, {
      resolutions: { "src/lending/cap.variable": "theirs" },
    });
    expect(theirs.body, JSON.stringify(theirs.body)).toMatchObject({
      status: "done",
      state: "synced",
    });
    expect((await alice.get(`${ws()}/resources/lending/cap`)).body).toMatchObject({
      key: "lending/limit",
      body: { default: "9" },
    });

    // Deleted in the console, its file goes from where it was, and nothing else does.
    const removed = await alice.put(`${ws()}/drafts/lending/keep-for`, {
      kind: "variable",
      schemaVersion: 1,
      body: {},
      deleted: true,
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    expect(sh(["diff", "--name-only", "vx/dev~1", "vx/dev"], bare())).toBe(
      "tools/retention.variable.yaml",
    );
  });

  test("the first push to a new branch leaves the files the workspace does not have, for a pull to bring in", async () => {
    // On the default branch, a resource file this workspace has never seen.
    sh(["fetch", "-q", "origin", "main"], clone);
    sh(["checkout", "-q", "-B", "trunk", "FETCH_HEAD"], clone);
    mkdirSync(join(clone, "src/billing"), { recursive: true });
    writeFileSync(
      join(clone, "src/billing/rate.variable.yaml"),
      'schemaVersion: 1\nbody:\n  default: "2"\n',
    );
    writeFileSync(join(clone, "volvel.yaml"), "roots:\n  - src\n");
    sh(["add", "-A"], clone);
    sh(
      ["-c", "user.name=Dev", "-c", "user.email=dev@acme.example", "commit", "-q", "-m", "Rate"],
      clone,
    );
    sh(["push", "-q", "origin", "trunk:main"], clone);

    expect((await alice.put(`${ws()}/git`, { branch: "vx/fresh" })).status).toBe(200);
    const pushed = await alice.post(`${ws()}/git/push`, {});
    expect(pushed.body, JSON.stringify(pushed.body)).toMatchObject({
      status: "done",
      state: "behind",
      changedOnBranch: ["src/billing/rate.variable.yaml"],
    });
    expect(sh(["show", "vx/fresh:src/billing/rate.variable.yaml"], bare())).toContain('"2"');
    expect(sh(["show", "vx/fresh:src/lending/cap.variable.yaml"], bare())).toContain('"9"');
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    expect(pulled.body, JSON.stringify(pulled.body)).toMatchObject({
      status: "done",
      state: "synced",
      applied: ["src/billing/rate.variable"],
    });
    expect((await alice.get(`${ws()}/resources/billing/rate`)).body.definedIn).toBe(
      "src/billing/rate.variable.yaml",
    );
    expect((await alice.put(`${ws()}/git`, { branch: "vx/dev" })).status).toBe(200);
  });

  test("a release of the tenant's access is committed to the tenant's branch, never the default one", async () => {
    const main = sh(["rev-parse", "main"], bare());
    const saved = await alice.put(`/tenants/${tenant}/git-repository`, {
      url: repoUrl,
      tenantBranch: "vx/access",
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.tenantBranch).toBe("vx/access");

    const made = await alice.post(`/tenants/${tenant}/groups`, {
      name: "Tech Desk",
      description: "Lends devices.",
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    // The commit is made once the change is in the database, a moment after the answer.
    const branchFile = async () => {
      for (let tries = 0; tries < 100; tries++) {
        try {
          return sh(["show", "vx/access:tenant/groups/tech-desk.group.yaml"], bare());
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      throw new Error("The tenant's access was not committed.");
    };
    expect(await branchFile()).toBe(
      ["title: Tech Desk", "schemaVersion: 1", "body:", "  description: Lends devices."].join("\n"),
    );
    expect(sh(["log", "-1", "--format=%s%n%an", "vx/access"], bare())).toBe(
      "Made the group Tech Desk\nAlice Admin",
    );
    // The default branch is where it was: a developer merges the tenant's branch.
    expect(sh(["rev-parse", "main"], bare())).toBe(main);
    // What a developer keeps beside it on that branch is untouched by the next commit.
    expect(
      (await alice.patch(`/tenants/${tenant}/groups/${made.body.id}`, { name: "IT Service Desk" }))
        .status,
    ).toBe(200);
    for (let tries = 0; tries < 100; tries++) {
      if (
        sh(["show", "vx/access:tenant/groups/tech-desk.group.yaml"], bare()).includes("IT Service")
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(sh(["show", "vx/access:tenant/groups/tech-desk.group.yaml"], bare())).toContain(
      "title: IT Service Desk",
    );
    expect(sh(["rev-list", "--count", `${main}..vx/access`], bare())).toBe("2");
  });

  test("a pull brings SQL into the workspace only for someone who may write it (DAT-02)", async () => {
    const role = await alice.post(`/tenants/${tenant}/roles`, {
      name: "puller",
      permissions: ["deployment:write", "code:write", "git:read", "resource:read", "data:read"],
    });
    expect(role.status, JSON.stringify(role.body)).toBe(201);
    const made = await alice.post(`/tenants/${tenant}/members`, {
      email: "puller@acme.example",
      name: "Puller",
      password: PASSWORD,
    });
    await alice.post(`/tenants/${tenant}/bindings`, {
      principalType: "member",
      principalId: made.body.id,
      roleId: role.body.id,
    });
    const puller = await t.signIn("puller@acme.example", PASSWORD);
    commitOnBranch(
      {
        "platform/reports/open.query.yaml": "schemaVersion: 1\nbody:\n  sql: select 1 as n\n",
      },
      "A query written in an editor",
    );
    const refused = await puller.post(`${ws()}/git/pull`, {});
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(refused.body.detail).toContain("sql:read");
    expect((await alice.get(`${ws()}/resources/reports/open`)).status).toBe(404);
    const taken = await alice.post(`${ws()}/git/pull`, {});
    expect(taken.body, JSON.stringify(taken.body)).toMatchObject({ status: "done" });
    expect((await alice.get(`${ws()}/resources/reports/open`)).status).toBe(200);
  });

  test("every push and pull is recorded, and the token is in none of it", async () => {
    const operations = (await alice.get(`${ws()}/git/operations`)).body.items as {
      kind: string;
      status: string;
    }[];
    expect(
      operations.filter((one) => one.kind === "push" && one.status === "done").length,
    ).toBeGreaterThan(3);
    expect(operations.some((one) => one.status === "refused")).toBe(true);
    const audit = (await alice.get(`/tenants/${tenant}/audit?limit=200`)).body.items as {
      action: string;
    }[];
    expect(audit.some((entry) => entry.action === "workspace_git.pushed")).toBe(true);
    expect(audit.some((entry) => entry.action === "workspace_git.pulled")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(TOKEN);
    expect(JSON.stringify(operations)).not.toContain(TOKEN);
  });

  test("a dev workspace stops following a branch, and the branch is left as it is (REL-09, D48)", async () => {
    const made = await alice.post(`/tenants/${tenant}/workspaces`, {
      slug: "side",
      name: "Side",
      type: "dev",
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const side = made.body.id as string;
    const followed = await alice.put(`${ws(side)}/git`, { branch: "vx/side" });
    expect(followed.body.branch, JSON.stringify(followed.body)).toBe("vx/side");
    const stopped = await alice.delete(`${ws(side)}/git`);
    expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
    expect(stopped.body).toMatchObject({ branch: null, state: null });
    // What the screen says to do is something the screen has.
    const none = await alice.get(`${ws(side)}/git/compare`);
    expect(none.body.code).toBe("no_branch");
    expect(none.body.detail).toContain("Git sync");
    expect(none.body.detail).not.toContain("Workspace settings");
    // Asked again, with nothing followed, it says so.
    expect((await alice.delete(`${ws(side)}/git`)).body.code).toBe("no_branch");
    // Production has no branch to follow, and says what it commits to instead.
    expect((await alice.delete(`${ws(prod)}/git`)).body.code).toBe("production_workspace");
    expect((await alice.get(`${ws(prod)}/git`)).body.repository.releaseBranch).toBe("release");
    const audit = (await alice.get(`/tenants/${tenant}/audit?limit=200`)).body.items as {
      action: string;
    }[];
    expect(audit.filter((entry) => entry.action === "workspace_git.cleared")).toHaveLength(1);
  });

  test("a pull that would delete what holds runs says which paths, and goes through when they are allowed (REL-10)", async () => {
    const code = "export default async () => ({ old: true });\n";
    await deployDraft("pulls/old", code, "Something that ran");
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    const started = await alice.post(`${ws()}/runs`, { script: "pulls/old", input: {} });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const yaml = sh(["show", "vx/dev:platform/pulls/old.script.yaml"], bare());
    commitOnBranch(
      {
        "platform/pulls/old.script.yaml": null,
        "platform/pulls/old.script.ts": null,
        "platform/pulls/new.script.yaml": yaml
          .split("\n")
          .filter((line) => !line.startsWith("key:"))
          .join("\n"),
        "platform/pulls/new.script.ts": code,
      },
      "Move it, or so it seems",
    );
    const refused = await alice.post(`${ws()}/git/pull`, {});
    expect(refused.body, JSON.stringify(refused.body)).toMatchObject({
      status: "failed",
      suspected: ["pulls/old"],
    });
    expect((await alice.get(`${ws()}/resources/pulls/old`)).status).toBe(200);
    const allowed = await alice.post(`${ws()}/git/pull`, { allowDelete: ["pulls/old"] });
    expect(allowed.body, JSON.stringify(allowed.body)).toMatchObject({ status: "done" });
    expect((await alice.get(`${ws()}/resources/pulls/old`)).status).toBe(404);
    expect((await alice.get(`${ws()}/resources/pulls/new`)).status).toBe(200);
  });

  test("the folder volvel.yaml names is where a push writes and a pull reads, and a bad one is said (D65)", async () => {
    const folderOf = async () =>
      (await alice.get(`/tenants/${tenant}/git-repository`)).body.repository;
    commitOnBranch(
      {
        "volvel.yaml": "roots:\n  - platform\n  - src\nresources: conf\n",
        "conf/yamlfolder/limit.variable.yaml": 'schemaVersion: 1\nbody:\n  default: "7"\n',
      },
      "Name the folder in the file",
    );
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    expect(pulled.body, JSON.stringify(pulled.body)).toMatchObject({ status: "done" });
    expect((await alice.get(`${ws()}/resources/yamlfolder/limit`)).body.body).toEqual({
      default: "7",
    });
    // The page is told which folder is in force, and that the file says it.
    expect(await folderOf()).toMatchObject({
      folder: "platform",
      folderInForce: "conf",
      folderFrom: "volvel.yaml",
    });
    // A resource made in the console is written there, and nowhere under the setting's folder.
    await alice.put(`${ws()}/drafts/yamlfolder/other`, {
      kind: "variable",
      schemaVersion: 1,
      body: { default: "9" },
    });
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    const pushed = await alice.post(`${ws()}/git/push`, {});
    expect(pushed.body, JSON.stringify(pushed.body)).toMatchObject({ status: "done" });
    expect(sh(["show", "vx/dev:conf/yamlfolder/other.variable.yaml"], bare())).toContain('"9"');
    expect(() => sh(["show", "vx/dev:platform/yamlfolder/other.variable.yaml"], bare())).toThrow();
    // A folder that is not a folder is a problem on the pull and the push, not a quiet fallback.
    commitOnBranch({ "volvel.yaml": "resources: ../outside\n" }, "A folder outside");
    for (const verb of ["pull", "push"]) {
      const refused = await alice.post(`${ws()}/git/${verb}`, {});
      expect(refused.body.status, JSON.stringify(refused.body)).toBe("failed");
      expect(refused.body.problem).toContain("volvel.yaml: resources");
      expect(refused.body.problem).toContain("It cannot use `..` to leave the repository");
    }
    // Taken out of the file, the setting's folder is in force again.
    commitOnBranch({ "volvel.yaml": "roots:\n  - platform\n  - src\n" }, "Leave it to the page");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    expect(await folderOf()).toMatchObject({ folderInForce: "platform", folderFrom: "setting" });
  });

  test("after a pull, a resource made here still counts toward what a push would write", async () => {
    await deployDraft("orders/madehere", "export default async () => ({ here: 1 });\n");
    commitOnBranch({ "notes/readme.txt": "Somebody was here.\n" }, "A note");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    const compared = (await alice.get(`${ws()}/git/compare`)).body;
    const made = compared.files.filter((file: { path: string }) =>
      file.path.startsWith("platform/orders/madehere."),
    );
    expect(made.length).toBeGreaterThan(0);
    for (const file of made) expect(file).toMatchObject({ change: "new_here", here: true });
    expect(compared.ahead).toBeGreaterThanOrEqual(made.length);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
  });

  test("a folder moved by volvel.yaml does not make an edited file changed on both sides", async () => {
    // The two agree, with the console's files in platform/.
    await deployDraft("orders/moveme", "export default async () => ({ here: 1 });\n");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    expect(sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare())).toContain(
      "platform/orders/moveme.script.ts",
    );
    // A developer moves the folder and says so; the workspace has not pulled it yet.
    checkout();
    sh(["mv", "platform", "moved"], clone);
    writeFileSync(join(clone, "volvel.yaml"), "roots:\n  - moved\n  - src\nresources: moved\n");
    sh(["add", "-A"], clone);
    sh(
      ["-c", "user.name=Dev", "-c", "user.email=dev@acme.example", "commit", "-q", "-m", "Move"],
      clone,
    );
    sh(["push", "-q", "origin", "work:vx/dev"], clone);
    await deployDraft("orders/moveme", "export default async () => ({ here: 2 });\n");
    const compared = (await alice.get(`${ws()}/git/compare`)).body;
    const edited = compared.files.filter((file: { path: string }) =>
      file.path.startsWith("moved/orders/moveme."),
    );
    expect(edited.length).toBeGreaterThan(0);
    for (const file of edited) {
      expect(file, JSON.stringify(file)).toMatchObject({
        here: true,
        branch: false,
        conflict: false,
        change: "changed",
      });
    }
    expect(compared.conflicts).toBe(0);
    // Put it back for what follows.
    checkout();
    sh(["mv", "moved", "platform"], clone);
    rmSync(join(clone, "volvel.yaml"));
    sh(["add", "-A"], clone);
    sh(
      ["-c", "user.name=Dev", "-c", "user.email=dev@acme.example", "commit", "-q", "-m", "Back"],
      clone,
    );
    sh(["push", "-q", "origin", "work:vx/dev"], clone);
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).not.toBe("failed");
  });

  test("after a push with drafts, the drafted file is not counted as removed here", async () => {
    await alice.put(`${ws()}/drafts/orders/sketch`, {
      kind: "script",
      schemaVersion: 1,
      body: scriptBody("export default async () => ({ sketch: true });\n"),
    });
    expect((await alice.post(`${ws()}/git/push`, { drafts: true })).body.status).toBe("done");
    const compared = (await alice.get(`${ws()}/git/compare`)).body;
    expect(
      compared.files.filter((file: { path: string }) => file.path.includes("orders/sketch.")),
    ).toEqual([]);
    expect(compared.ahead).toBe(0);
    expect((await alice.get(`${ws()}/git`)).body.state).toBe("synced");
    await alice.delete(`${ws()}/drafts/orders/sketch`);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
  });

  test("a pipeline.yaml on the branch is pulled as the folder's file, and the next push makes it folder.yaml in one commit (decision 0031)", async () => {
    const folderFile = "# What the shelves hold.\nschemaVersion: 1\nbody:\n  description: Stock.\n";
    commitOnBranch(
      {
        "platform/stock/limit.variable.yaml": 'schemaVersion: 1\nbody:\n  default: "5"\n',
        "platform/stock/pipeline.yaml": folderFile,
      },
      "A folder with a pipeline.yaml",
    );
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    // Said as `volvel deploy` says it (#836), and kept with the pull, for a reload to show.
    const renameIt =
      "platform/stock/pipeline.yaml is now platform/stock/folder.yaml. Run volvel upgrade to rename it.";
    expect(pulled.body, JSON.stringify(pulled.body)).toMatchObject({
      status: "done",
      warnings: [renameIt],
    });
    // The comparison reads the branch as it is now, and says the same.
    expect((await alice.get(`${ws()}/git/compare`)).body.warnings).toEqual([renameIt]);
    // What differs is what a push writes (#840): the console's deploy made the file a
    // folder.yaml, and the rename is two changes here, so the console's Push counts them.
    const renamedHere = async () => {
      const compared = (await alice.get(`${ws()}/git/compare`)).body;
      return {
        ahead: compared.ahead,
        behind: compared.behind,
        files: compared.files.map((file: { path: string; change: string; here: boolean }) => [
          file.path,
          file.change,
          file.here,
        ]),
      };
    };
    const renamed = {
      ahead: 2,
      behind: 0,
      files: [
        ["platform/stock/folder.yaml", "new_here", true],
        ["platform/stock/pipeline.yaml", "removed_here", true],
      ],
    };
    expect(await renamedHere()).toEqual(renamed);
    expect((await alice.get(`${ws()}/git`)).body.state).toBe("ahead");
    const lastOperation = async () => (await alice.get(`${ws()}/git/operations`)).body.items[0];
    expect(await lastOperation()).toMatchObject({
      kind: "pull",
      status: "done",
      detail: { warnings: [renameIt] },
    });
    // A pull of the same branch again still says it: the file is still there.
    expect((await alice.post(`${ws()}/git/pull`, {})).body).toMatchObject({
      status: "nothing",
      warnings: [renameIt],
    });
    expect((await alice.get(`${ws()}/resources/stock/folder`)).body).toMatchObject({
      kind: "folder",
      body: { description: "Stock." },
    });
    // A pull of the same branch again changes none of it.
    expect(await renamedHere()).toEqual(renamed);
    const pushed = await alice.post(`${ws()}/git/push`, {});
    // The push renamed it, so the branch it leaves has nothing to say.
    expect(pushed.body, JSON.stringify(pushed.body)).toMatchObject({
      status: "done",
      warnings: [],
    });
    expect((await lastOperation()).detail.warnings).toBeUndefined();
    expect((await alice.get(`${ws()}/git/compare`)).body.warnings).toEqual([]);
    expect(
      sh(["diff", "--name-status", "vx/dev~1", "vx/dev"], bare())
        .split("\n")
        .filter((line) => line.includes("platform/stock/")),
    ).toEqual(["R100\tplatform/stock/pipeline.yaml\tplatform/stock/folder.yaml"]);
    // The text is the author's, comments and all.
    expect(sh(["show", "vx/dev:platform/stock/folder.yaml"], bare())).toBe(folderFile.trimEnd());
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("nothing");
    // A pull with no old file on the branch says nothing of one.
    const again = await alice.post(`${ws()}/git/pull`, {});
    expect(again.body).toMatchObject({ status: "nothing", warnings: [] });
    expect((await lastOperation()).detail.warnings).toBeUndefined();
  });

  test("a docs folder's index.md that still says pages: is pulled, with the warning volvel deploy gives (#836)", async () => {
    const index = "---\ntitle: Manual\npages:\n  - second\n  - first\n---\n\nHow the shop works.\n";
    commitOnBranch(
      {
        "platform/manual.app.yaml": "schemaVersion: 1\nbody:\n  title: Manual\n  docs: manual\n",
        "platform/docs/manual/index.md": index,
        "platform/docs/manual/first.md": "---\ntitle: First\n---\n\nStart here.\n",
        "platform/docs/manual/second.md": "---\ntitle: Second\n---\n\nThen here.\n",
      },
      "A manual whose order is in index.md",
    );
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    const moveIt = folderInIndexMessage("manual", "pages");
    expect(moveIt).toBe(
      "manual/index.md says pages:. Folder order is now in manual/folder.yaml. Run volvel upgrade to move it.",
    );
    expect(pulled.body, JSON.stringify(pulled.body)).toMatchObject({
      status: "done",
      warnings: [moveIt],
    });
    const operations = (await alice.get(`${ws()}/git/operations`)).body.items;
    expect(operations[0].detail.warnings).toEqual([moveIt]);

    // Its order moved into the folder's file, as volvel upgrade moves it: nothing more to say.
    commitOnBranch(
      {
        "platform/docs/manual/index.md": "---\ntitle: Manual\n---\n\nHow the shop works.\n",
        "platform/docs/manual/folder.yaml": "schemaVersion: 1\nbody:\n  order: [second, first]\n",
      },
      "volvel upgrade",
    );
    const upgraded = await alice.post(`${ws()}/git/pull`, {});
    expect(upgraded.body, JSON.stringify(upgraded.body)).toMatchObject({
      status: "done",
      warnings: [],
    });
  });

  test("a docs folder's index.md with pages:, moved into a folder.yaml in the console, is counted and pushed (#840)", async () => {
    const index = "---\ntitle: Guide\npages:\n  - second\n  - first\n---\n\nHow it goes.\n";
    commitOnBranch(
      {
        "platform/guide.app.yaml": "schemaVersion: 1\nbody:\n  title: Guide\n  docs: guide\n",
        "platform/docs/guide/index.md": index,
        "platform/docs/guide/first.md": "---\ntitle: First\n---\n\nStart here.\n",
        "platform/docs/guide/second.md": "---\ntitle: Second\n---\n\nThen here.\n",
      },
      "A guide whose order is in index.md",
    );
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toBe("done");
    // Pulled as it is written: nothing differs until the order changes here.
    expect((await alice.get(`${ws()}/git/compare`)).body).toMatchObject({ ahead: 0, files: [] });
    // The console's docs tree moves pages: into the folder's file at the next change to the order.
    const reordered = await alice.post(`${ws()}/drafts/batch`, {
      changes: [
        {
          path: "guide/folder",
          kind: "folder",
          schemaVersion: 1,
          body: { order: ["first", "second"] },
        },
        { path: "guide/index", source: "---\ntitle: Guide\n---\n\nHow it goes.\n" },
      ],
    });
    expect(reordered.status, JSON.stringify(reordered.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    const compared = (await alice.get(`${ws()}/git/compare`)).body;
    const listed = compared.files.map((file: { path: string }) => file.path);
    expect(listed).toContain("platform/docs/guide/index.md");
    expect(listed.filter((path: string) => path.endsWith("guide/folder.yaml"))).toHaveLength(1);
    expect(compared.files.every((file: { here: boolean }) => file.here)).toBe(true);
    expect(compared.ahead).toBe(listed.length);
    // The push writes what Files that differ listed, and nothing else.
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    expect(sh(["diff", "--name-only", "vx/dev~1", "vx/dev"], bare()).split("\n")).toEqual(listed);
    expect(sh(["show", "vx/dev:platform/docs/guide/index.md"], bare())).not.toContain("pages:");
    expect((await alice.get(`${ws()}/git/compare`)).body).toMatchObject({ ahead: 0, files: [] });
  });

  test("a docs folder's folder.yaml is written beside its pages, and one in the resource folder moves there at the next push (#846)", async () => {
    // A folder of pages made in the console: its file goes under the docs root.
    const made = await alice.post(`${ws()}/drafts/batch`, {
      changes: [
        {
          path: "tours/folder",
          kind: "folder",
          schemaVersion: 1,
          title: "Tours",
          body: { order: ["second", "first"] },
        },
        { path: "tours/index", source: "---\ntitle: Tours\n---\n\nWhere to start.\n" },
        { path: "tours/first", source: "---\ntitle: First\n---\n\nOne.\n" },
        { path: "tours/second", source: "---\ntitle: Second\n---\n\nTwo.\n" },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    const onBranch = (folder: string) =>
      sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare())
        .split("\n")
        .filter((path) => path.includes(`${folder}/`));
    expect(onBranch("tours")).toEqual([
      "platform/docs/tours/first.md",
      "platform/docs/tours/folder.yaml",
      "platform/docs/tours/index.md",
      "platform/docs/tours/second.md",
    ]);

    // One the console wrote before, in the resource folder, is pulled as it is...
    const folderFile = "# The walks.\ntitle: Walks\nschemaVersion: 1\nbody:\n  order: [b, a]\n";
    commitOnBranch(
      {
        "platform/docs/walks/a.md": "---\ntitle: A\n---\n\nA.\n",
        "platform/docs/walks/b.md": "---\ntitle: B\n---\n\nB.\n",
        "platform/walks/folder.yaml": folderFile,
      },
      "Walks, with the folder's file where the console wrote it before",
    );
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toBe("done");
    expect((await alice.get(`${ws()}/resources/walks/folder`)).body).toMatchObject({
      kind: "folder",
      body: { order: ["b", "a"] },
    });
    // ...and the push moves it beside its pages, with its text, as Files that differ says.
    const compared = (await alice.get(`${ws()}/git/compare`)).body;
    expect(
      compared.files.map((file: { path: string; change: string; here: boolean }) => [
        file.path,
        file.change,
        file.here,
      ]),
    ).toEqual([
      ["platform/docs/walks/folder.yaml", "new_here", true],
      ["platform/walks/folder.yaml", "removed_here", true],
    ]);
    expect(compared.ahead).toBe(2);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    expect(
      sh(["diff", "--name-status", "vx/dev~1", "vx/dev"], bare())
        .split("\n")
        .filter((line) => line.includes("walks/")),
    ).toEqual(["R100\tplatform/walks/folder.yaml\tplatform/docs/walks/folder.yaml"]);
    expect(sh(["show", "vx/dev:platform/docs/walks/folder.yaml"], bare())).toBe(
      folderFile.trimEnd(),
    );
    expect((await alice.get(`${ws()}/git/compare`)).body).toMatchObject({ ahead: 0, files: [] });
  });

  test("a resource stored with a file outside the repository is pushed in the folder, and nothing outside it is written", async () => {
    const files = {
      "stray/up": "../../outside/up.variable.yaml",
      "stray/root": "/root.variable.yaml",
      "stray/hooks": ".git/hooks/hooks.variable.yaml",
      "stray/short": "GIT~1/short.variable.yaml",
    };
    for (const path of Object.keys(files)) {
      const saved = await alice.put(`${ws()}/drafts/${path}`, {
        kind: "variable",
        schemaVersion: 1,
        body: { default: "1" },
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    }
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    // As a row stored before a resource's file had to be a path inside the repository.
    for (const [path, file] of Object.entries(files)) {
      await sql`update resource set meta = jsonb_set(meta, '{source}', ${JSON.stringify({ file, generated: false })}::jsonb)
        where workspace_id = ${dev} and path = ${path}`.execute(t.db);
    }
    const pushed = await alice.post(`${ws()}/git/push`, {});
    expect(pushed.body.status, JSON.stringify(pushed.body)).toBe("done");
    const paths = sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare()).split("\n");
    expect(paths.filter((path) => path.includes("stray/"))).toEqual([
      "platform/stray/hooks.variable.yaml",
      "platform/stray/root.variable.yaml",
      "platform/stray/short.variable.yaml",
      "platform/stray/up.variable.yaml",
    ]);
    expect(paths.filter((path) => !/^[^/.][^/]*(\/[^/.][^/]*)*$/.test(path))).toEqual([]);
  });

  test("a console folder named build is written by the first push, as any other folder", async () => {
    const saved = await alice.put(`${ws()}/drafts/build/deploy`, {
      kind: "variable",
      schemaVersion: 1,
      body: { default: "1" },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    const pushed = await alice.post(`${ws()}/git/push`, {});
    expect(pushed.body.status, JSON.stringify(pushed.body)).toBe("done");
    // Written in the folder the console writes to, wherever volvel.yaml has put it.
    const written = sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare())
      .split("\n")
      .filter((path) => path.endsWith("/build/deploy.variable.yaml"));
    expect(written).toHaveLength(1);
    expect(sh(["show", `vx/dev:${written[0]}`], bare())).toContain('default: "1"');
    // The next pull does not read it. It asks, and says what keeps the resource.
    const asked = (await alice.post(`${ws()}/git/pull`, {})).body;
    expect(asked, JSON.stringify(asked)).toMatchObject({
      status: "failed",
      suspected: ["build/deploy"],
      unread: true,
    });
    expect(asked.problem).toContain("Rename the folder in the console. Then pull again.");
    expect(asked.problem).not.toContain("volvel.yaml");
    const renamed = await alice.put(`${ws()}/drafts/build/deploy`, {
      kind: "variable",
      schemaVersion: 1,
      path: "built/deploy",
      body: { default: "1" },
    });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    const after = (await alice.post(`${ws()}/git/pull`, {})).body;
    expect(["done", "nothing"], JSON.stringify(after)).toContain(after.status);
    const again = (await alice.post(`${ws()}/git/push`, {})).body;
    expect(again.status, JSON.stringify(again)).toBe("done");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toBe("nothing");
    expect((await alice.get(`${ws()}/resources/built/deploy`)).status).toBe(200);
  });

  test("a page made in the console is kept where docs: of volvel.yaml names, and the next pull does not remove it (#990)", async () => {
    checkout();
    sh(["mv", "platform/docs", "handbook"], clone);
    commitHere({ "volvel.yaml": "docs: [handbook]\n" }, "Pages in handbook/");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    const source = "---\ntitle: Guide\n---\n\nWhat a person wrote.\n";
    const made = await alice.post(`${ws()}/drafts/batch`, {
      changes: [{ path: "guide990", source }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    const pushed = await alice.post(`${ws()}/git/push`, {});
    expect(pushed.body.status, JSON.stringify(pushed.body)).toBe("done");
    // Nobody touched the branch: there is nothing to pull, and the page is still here.
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    const after = await alice.get(`${ws()}/resources/guide990`);
    expect([pulled.body.status, after.status], JSON.stringify(pulled.body)).toEqual([
      "nothing",
      200,
    ]);
    const onBranch = () =>
      sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare())
        .split("\n")
        .filter((path) => path.includes("guide990"));
    expect(onBranch()).toEqual(["handbook/guide990.md"]);

    // It stays the console's page after a pull that brings in something else.
    commitOnBranch(
      { "handbook/other990.md": "---\ntitle: Other\n---\n\nA developer's.\n" },
      "Another page",
    );
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toBe("done");
    const fileOf = async (path: string) =>
      (
        await t.db
          .selectFrom("resource")
          .select("meta")
          .where("workspace_id", "=", dev)
          .where("path", "=", path)
          .executeTakeFirstOrThrow()
      ).meta.source?.file;
    expect(await fileOf("guide990")).toBeUndefined();
    expect(await fileOf("other990")).toBe("handbook/other990.md");
  });

  test("a page no folder in docs: would hold stops a push and a pull, and is not lost (#990)", async () => {
    // build/ is never read, so a page there would be taken as removed.
    commitOnBranch({ "volvel.yaml": "docs: [build/pages, handbook]\n" }, "Pages in two folders");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    const made = await alice.post(`${ws()}/drafts/batch`, {
      changes: [{ path: "stray990", source: "---\ntitle: Stray\n---\n\nKept.\n" }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    expect(sh(["show", "vx/dev:handbook/stray990.md"], bare())).toContain("Kept.");

    // A page that is not on the branch yet, when docs: comes to name only a folder that is not read.
    const made2 = await alice.post(`${ws()}/drafts/batch`, {
      changes: [{ path: "late990", source: "---\ntitle: Late\n---\n\nKept too.\n" }],
    });
    expect(made2.status, JSON.stringify(made2.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    commitOnBranch({ "volvel.yaml": "docs: [build/pages]\n" }, "Only a folder that is not read");
    const pulled = await alice.post(`${ws()}/git/pull`, {});
    expect(pulled.body.status, JSON.stringify(pulled.body)).toBe("failed");
    expect(pulled.body.problem).toMatch(
      /^Nothing was changed\. .*: platform\/docs\/.* and \d+ more\. Change roots, docs, ignore or resources in volvel\.yaml on the branch/,
    );
    expect((await alice.get(`${ws()}/resources/late990`)).status).toBe(200);
    commitOnBranch({ "volvel.yaml": "docs: [handbook]\n" }, "Pages in handbook/ again");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
  });

  test("a push writes nothing when Volvel would not read a file back, and names it (#1113)", async () => {
    // The folder is a root itself: its file goes where it is read as the file of that folder.
    commitOnBranch(
      { "volvel.yaml": "docs: [handbook]\nroots: [platform/stock1113]\n" },
      "A root inside the console's folder",
    );
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    const made = await alice.post(`${ws()}/drafts/batch`, {
      changes: [
        {
          path: "stock1113/folder",
          kind: "folder",
          schemaVersion: 1,
          title: "Stock",
          body: { description: "What is on the shelves." },
        },
        { path: "stock1113/limit", kind: "variable", schemaVersion: 1, body: { default: "5" } },
      ],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    const pushed = await alice.post(`${ws()}/git/push`, {});
    expect(pushed.body.status, JSON.stringify(pushed.body)).toBe("done");
    const onBranch = () =>
      sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare())
        .split("\n")
        .filter((path) => path.includes("1113"));
    expect(onBranch()).toEqual([
      "handbook/stock1113/folder.yaml",
      "platform/stock1113/limit.variable.yaml",
    ]);
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toBe("nothing");
    expect((await alice.get(`${ws()}/resources/stock1113/folder`)).status).toBe(200);

    // A folder the repository leaves unread: the file would be taken as deleted at the next pull.
    commitOnBranch(
      { "volvel.yaml": "docs: [handbook]\nignore: [platform/scratch1113]\n" },
      "Leave a folder unread",
    );
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    const saved = await alice.put(`${ws()}/drafts/scratch1113/note`, {
      kind: "variable",
      schemaVersion: 1,
      body: { default: "1" },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    const before = sh(["rev-parse", "vx/dev"], bare());
    const refused = await alice.post(`${ws()}/git/push`, {});
    expect(refused.body.status, JSON.stringify(refused.body)).toBe("failed");
    expect(refused.body.problem).toContain("Nothing was written.");
    expect(refused.body.problem).toContain("platform/scratch1113/note.variable.yaml");
    expect(sh(["rev-parse", "vx/dev"], bare())).toBe(before);

    // Two folders whose one place left is the same file: a pull would keep the first alone.
    commitOnBranch({ "volvel.yaml": "docs: [handbook]\n" }, "Read every folder again");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    const folders = ["clinic1113/folder", "docs/clinic1113/folder"];
    const two = await alice.post(`${ws()}/drafts/batch`, {
      changes: [
        { path: "clinic1113/page", source: "---\ntitle: A page\n---\n\nText.\n" },
        {
          path: "docs/clinic1113/limit",
          kind: "variable",
          schemaVersion: 1,
          body: { default: "1" },
        },
        ...folders.map((path) => ({
          path,
          kind: "folder",
          schemaVersion: 1,
          title: path.replace("/folder", ""),
          body: {},
        })),
      ],
    });
    expect(two.status, JSON.stringify(two.body)).toBe(200);
    const deployed = await alice.post(`${ws()}/changes/deploy`, {});
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    commitOnBranch({ "volvel.yaml": "ignore: [platform]\n" }, "Leave the console's folder unread");
    const stopped = await alice.post(`${ws()}/git/pull`, {});
    expect(stopped.body.status, JSON.stringify(stopped.body)).toBe("failed");
    expect(stopped.body.problem).toContain("Nothing was changed.");
    expect(stopped.body.problem).toContain("platform/docs/clinic1113/folder.yaml");
    for (const path of folders) {
      expect((await alice.get(`${ws()}/resources/${path}`)).status, path).toBe(200);
    }
    commitOnBranch({ "volvel.yaml": "docs: [handbook]\n" }, "Read them all again");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
  });

  test("a pull asks before it deletes what is in a folder that volvel.yaml no longer reads (#1113)", async () => {
    expect(["done", "nothing"]).toContain((await alice.post(`${ws()}/git/pull`, {})).body.status);
    const saved = await alice.post(`${ws()}/drafts/batch`, {
      changes: ["left1113/limit", "left1113/moved", "left1113/other"].map((path) => ({
        path,
        kind: "variable",
        schemaVersion: 1,
        body: { default: "1" },
      })),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    // One file is deleted on the branch, which is taken as before. The other is left unread.
    const other = "platform/left1113/other.variable.yaml";
    commitOnBranch({ [other]: null }, "Delete one");
    commitOnBranch(
      { "volvel.yaml": "docs: [handbook]\nignore: [platform/left1113]\n" },
      "Leave the folder unread",
    );
    const there = async (path: string) =>
      (await alice.get(`${ws()}/resources/left1113/${path}`)).status;
    const asked = (await alice.post(`${ws()}/git/pull`, {})).body;
    expect(asked, JSON.stringify(asked)).toMatchObject({
      status: "failed",
      suspected: ["left1113/limit", "left1113/moved"],
      unread: true,
    });
    expect(asked.problem).toContain("platform/left1113/limit.variable.yaml");
    expect(asked.problem).not.toContain(other);
    expect([await there("limit"), await there("other")]).toEqual([200, 200]);

    expect(asked.problem).toContain(
      "The list ignore: in volvel.yaml on the branch names platform/left1113. Take it out of that list, or move its resources to another folder in the console. Then pull again.",
    );

    // Moved in the console, a resource is kept by the next pull, which asks for the rest.
    const moving = { kind: "variable", schemaVersion: 1, body: { default: "1" } };
    const moved = await alice.put(`${ws()}/drafts/left1113/moved`, {
      ...moving,
      path: "kept1113/moved",
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    expect((await alice.post(`${ws()}/git/pull`, {})).body.suspected).toEqual(["left1113/limit"]);

    // Said to be deletable, it goes. Its file stays, and a pull that reads it brings it back.
    const allowed = { allowDelete: ["left1113/limit"] };
    expect((await alice.post(`${ws()}/git/pull`, allowed)).body.status).toBe("done");
    expect((await alice.get(`${ws()}/resources/kept1113/moved`)).status).toBe(200);
    expect([await there("limit"), await there("other")]).toEqual([404, 404]);
    commitOnBranch(
      { "volvel.yaml": "docs: [handbook]\n", "platform/left1113/moved.variable.yaml": null },
      "Read the folder again, without the file of what moved",
    );
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toBe("done");
    expect([await there("limit"), await there("other")]).toEqual([200, 404]);
  });

  test("a push writes over no file, symlink or folder that somebody made by hand (#1209)", async () => {
    expect(["done", "nothing"]).toContain((await alice.post(`${ws()}/git/pull`, {})).body.status);
    const paths = ["way1209/by/file", "way1209/link/file", "way1209/whole"];
    const saved = await alice.post(`${ws()}/drafts/batch`, {
      changes: paths.map((path) => ({
        path,
        kind: "variable",
        schemaVersion: 1,
        body: { default: "1" },
      })),
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    // A file and a symlink with the name of a folder on the way, and a folder with the name of a file.
    checkout();
    mkdirSync(join(clone, "platform/way1209"), { recursive: true });
    symlinkSync("../../src", join(clone, "platform/way1209/link"));
    const whole = "platform/way1209/whole.variable.yaml";
    commitHere(
      { "platform/way1209/by": "Mine.\n", [`${whole}/note.txt`]: "Mine too.\n" },
      "By hand",
    );
    const before = sh(["rev-parse", "vx/dev"], bare());
    const refused = (await alice.post(`${ws()}/git/push`, {})).body;
    expect(refused.status, JSON.stringify(refused)).toBe("failed");
    expect(refused.problem).toContain(
      `Nothing was written. The branch has something else at a path that this push writes to: platform/way1209/by, platform/way1209/link, ${whole}.`,
    );
    expect(sh(["rev-parse", "vx/dev"], bare())).toBe(before);

    // Taken away on the branch, the push writes. What else is there by hand stays.
    commitOnBranch(
      {
        "platform/way1209/by": null,
        "platform/way1209/link": null,
        [`${whole}/note.txt`]: null,
        "platform/way1209/other": "Mine as well.\n",
      },
      "Out of the way",
    );
    const pushed = (await alice.post(`${ws()}/git/push`, {})).body;
    expect(pushed.status, JSON.stringify(pushed)).toBe("done");
    expect(sh(["show", `vx/dev:platform/way1209/other`], bare())).toBe("Mine as well.");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).not.toBe("failed");
  });

  test("the comparison says that a file is on the branch and not read, not that it was removed (#1253)", async () => {
    expect(["done", "nothing"]).toContain((await alice.post(`${ws()}/git/pull`, {})).body.status);
    const names = ["edited", "gone", "same"];
    const file = (name: string) => `platform/unread1253/${name}.variable.yaml`;
    const save = async (list: string[], value: string) => {
      const changes = list.map((name) => ({
        path: `unread1253/${name}`,
        kind: "variable",
        schemaVersion: 1,
        body: { default: value },
      }));
      expect((await alice.post(`${ws()}/drafts/batch`, { changes })).status).toBe(200);
      expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
    };
    await save(names, "1");
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
    commitOnBranch(
      {
        [file("gone")]: null,
        "volvel.yaml": "docs: [handbook]\nignore: [platform/unread1253]\n",
      },
      "Delete one, and leave the folder unread",
    );
    const compared = async () => {
      const { files, unreadAdvice } = (await alice.get(`${ws()}/git/compare`)).body as {
        files: { path: string; change: string; conflict: boolean; resource: string }[];
        unreadAdvice?: string;
      };
      return { files: files.filter((one) => one.path.includes("unread1253")), unreadAdvice };
    };
    const first = await compared();
    expect(first.files.map((one) => [one.path, one.change])).toEqual([
      [file("edited"), "unread_there"],
      [file("gone"), "removed_there"],
      [file("same"), "unread_there"],
    ]);
    expect(first.unreadAdvice).toBe(
      "The list ignore: in volvel.yaml on the branch names platform/unread1253. Take it out of that list, or move its resources to another folder in the console.",
    );

    // Edited here too, it is a conflict. Taking the branch's side deletes nothing unasked.
    await save(["edited"], "2");
    const edited = (await compared()).files.find((one) => one.path === file("edited"));
    expect(edited).toMatchObject({ change: "unread_there", conflict: true });
    const choose = async (side: "mine" | "theirs") =>
      (await alice.post(`${ws()}/git/pull`, { resolutions: { [edited?.resource ?? ""]: side } }))
        .body;
    const taken = await choose("theirs");
    expect(taken, JSON.stringify(taken)).toMatchObject({
      status: "failed",
      suspected: ["unread1253/edited", "unread1253/same"],
      unread: true,
    });
    const kept = await choose("mine");
    expect(kept, JSON.stringify(kept)).toMatchObject({
      status: "failed",
      suspected: ["unread1253/same"],
    });
    for (const name of names) {
      expect((await alice.get(`${ws()}/resources/unread1253/${name}`)).status, name).toBe(200);
    }

    // Read again, nothing is said of them any more.
    commitOnBranch({ "volvel.yaml": "docs: [handbook]\n" }, "Read the folder again");
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toBe("done");
    const last = await compared();
    expect(last.unreadAdvice).toBeUndefined();
    expect(last.files.map((one) => [one.path, one.change])).toEqual([[file("edited"), "changed"]]);
    expect((await alice.post(`${ws()}/git/push`, {})).body.status).toBe("done");
  });

  /** Puts a file where a branch has a folder, as a person would, and gives how to undo it. */
  const byHand = (branch: string, folder: string) => {
    const was = sh(["rev-parse", branch], bare());
    checkout(branch);
    rmSync(join(clone, folder), { recursive: true });
    writeFileSync(join(clone, folder), "Mine.\n");
    sh(["add", "-A"], clone);
    sh(["-c", "user.name=Dev", "-c", "user.email=d@acme.example", "commit", "-qm", "Mine"], clone);
    sh(["push", "-q", "origin", `work:${branch}`], clone);
    return () => sh(["update-ref", `refs/heads/${branch}`, was], bare());
  };

  test("a promotion writes over nothing that somebody made by hand on the release branch (#1209)", async () => {
    // The console's folder itself can be a file, too.
    for (const folder of ["platform/orders", "platform"]) {
      const undo = byHand("release/main", folder);
      expect((await alice.post(`${ws(prod)}/git/release`, {})).body).toMatchObject({
        status: "failed",
        problem: expect.stringContaining(`this push writes to: ${folder}.`),
      });
      expect(sh(["show", `release/main:${folder}`], bare())).toBe("Mine.");
      undo();
    }
  });

  test("an access change writes over no file with the name of its folder (#1209)", async () => {
    const undoAccess = byHand("vx/access", "tenant");
    const { pushTenantAccess } = await import("./kernel/git.js");
    expect(
      await pushTenantAccess(t.app.kernel, { principal: "system" } as never, tenant, { number: 1 }),
    ).toMatchObject({
      status: "failed",
      problem: expect.stringContaining("this push writes to: tenant."),
    });
    expect(sh(["show", "vx/access:tenant"], bare())).toBe("Mine.");
    undoAccess();
  });

  test("a page renamed in the console is pushed, though its file says no key", async () => {
    const page = {
      kind: "doc",
      schemaVersion: 1,
      body: { source: "---\ntitle: Moved\n---\n\nMoved.\n" },
    };
    const go = async (body: Record<string, unknown>) => {
      const saved = await alice.put(`${ws()}/drafts/renamed_page/before`, body);
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      expect((await alice.post(`${ws()}/changes/deploy`, {})).status).toBe(201);
      const pushed = (await alice.post(`${ws()}/git/push`, {})).body;
      expect(pushed.status, JSON.stringify(pushed)).toBe("done");
    };
    await go(page);
    await go({ ...page, path: "renamed_page/after" });
    const files = sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare()).split("\n");
    expect(files.filter((path) => path.includes("/renamed_page/"))).toEqual([
      "handbook/renamed_page/after.md",
    ]);
    // Nobody touched the branch, and the page stays the one it was.
    expect((await alice.post(`${ws()}/git/pull`, {})).body.status).toBe("nothing");
    expect((await alice.get(`${ws()}/resources/renamed_page/after`)).body.key).toBe(
      "renamed_page/before",
    );
  });

  test("a new resource at a renamed one's old path is pushed and pulled as itself, a page too (#1078)", async () => {
    expect(["done", "nothing"]).toContain((await alice.post(`${ws()}/git/pull`, {})).body.status);
    const save = async (path: string, body: Record<string, unknown>) => {
      const saved = await alice.put(`${ws()}/drafts/${path}`, body);
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    };
    const deploy = async () => {
      const deployed = await alice.post(`${ws()}/changes/deploy`, {});
      expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    };
    const limit = (value: string) => ({
      kind: "variable",
      schemaVersion: 1,
      body: { default: value },
    });
    const page = (text: string) => ({
      kind: "doc",
      schemaVersion: 1,
      body: { source: `---\ntitle: ${text}\n---\n\n${text}.\n` },
    });
    await save("kept/one", limit("1"));
    await save("kept/start", page("First"));
    await deploy();
    await save("kept/one", { ...limit("1"), path: "kept/uno" });
    await save("kept/start", { ...page("First"), path: "kept/first" });
    await deploy();
    await save("kept/one", { ...limit("new"), create: true });
    await save("kept/start", { ...page("Second"), create: true });
    await deploy();
    const held = async () =>
      await t.db
        .selectFrom("resource")
        .select(["id", "path", "key"])
        .where("workspace_id", "=", dev)
        .where("path", "like", "kept/%")
        .orderBy("path")
        .execute();
    const before = await held();
    expect(before.map((row) => [row.path, row.key])).toEqual([
      ["kept/first", "kept/start"],
      ["kept/one", "kept/one-2"],
      ["kept/start", "kept/start-2"],
      ["kept/uno", "kept/one"],
    ]);

    const pushed = (await alice.post(`${ws()}/git/push`, {})).body;
    expect(pushed.status, JSON.stringify(pushed)).toBe("done");
    expect((await alice.get(`${ws()}/git/compare`)).body.files).toEqual([]);
    // Someone changes all four on the branch, and each change comes to the resource it is of.
    const names = sh(["ls-tree", "-r", "--name-only", "vx/dev"], bare()).split("\n");
    const changed = Object.fromEntries(
      names
        .filter((name) => /\/kept\/[^/]+$/.test(name))
        .map((name) => {
          const text = `${sh(["show", `vx/dev:${name}`], bare())}\n`;
          return [
            name,
            name.endsWith(".md") ? `${text}More.\n` : text.replace(/default: .*/, 'default: "9"'),
          ];
        }),
    );
    expect(Object.keys(changed)).toHaveLength(4);
    commitOnBranch(changed, "Change them all");
    const pulled = (await alice.post(`${ws()}/git/pull`, {})).body;
    expect(pulled.status, JSON.stringify(pulled)).toBe("done");
    expect(pulled.applied).toHaveLength(4);
    expect(await held()).toEqual(before);
    expect((await alice.get(`${ws()}/git/compare`)).body.files).toEqual([]);
  });

  test("disconnecting leaves the repository as it is", async () => {
    const before = sh(["rev-parse", "vx/dev"], bare());
    expect((await alice.delete(`/tenants/${tenant}/git-repository`)).status).toBe(204);
    expect((await alice.get(`${ws()}/git`)).body).toMatchObject({ repository: null, branch: null });
    expect((await alice.post(`${ws()}/git/push`, {})).body.code).toBe("no_repository");
    expect(sh(["rev-parse", "vx/dev"], bare())).toBe(before);
  });

  test("every change left an audit entry, and every git route was used", () => {
    expect(t.unaudited).toEqual([]);
    expect(t.unexercised((route) => /\/(git-repository|git)(\/|$)/.test(route))).toEqual([]);
  });
});
