import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { signInAs } from "./as.ts";
import { GitServer } from "./git-server.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * A repository written before 0.13 (#769, decision 0031): a pipeline's `pipeline.yaml`, and a docs
 * folder whose `index.md` says its order in `pages:`. For one minor release it still deploys, with
 * a warning for each file that says to run `volvel upgrade`, and the console shows the pipeline's
 * description and the pages' order as the files say. `volvel upgrade` then writes each folder's
 * `folder.yaml`, and the next deploy says nothing of them and shows the same.
 *
 * Git sync reads the same files from a branch (#836): a pull gives the same warnings in the Git sync
 * screen, keeps them with the pull for a reload, and a pull of the upgraded files gives none.
 *
 * Every other fixture of the browser tests writes `folder.yaml`; this one keeps the old files on
 * purpose, until the release that refuses them.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "packages/cli/dist/bin.js");
const stamp = Date.now().toString(36);
const SLUG = `legacy-${stamp}`;

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
const call = (page: Page, method: string, path: string, body?: unknown): Promise<any> =>
  page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(`/api/v1${path}`, {
        method: method as string,
        headers: body ? { "content-type": "application/json" } : {},
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const text = await response.text();
      if (response.status >= 300) throw new Error(`${method} ${path}: ${response.status} ${text}`);
      return text ? JSON.parse(text) : null;
    },
    [method, path, body] as const,
  );

/** What the CLI said, both streams, and how it ended. */
const volvel = (args: string[], env: Record<string, string>, cwd: string) =>
  new Promise<{ code: number; out: string; err: string }>((done) => {
    execFile(
      "node",
      [cli, ...args],
      { cwd, env: { ...process.env, ...env }, timeout: 120_000 },
      (error, out, err) => {
        const code = error ? Number((error as { code?: number }).code ?? 1) : 0;
        done({ code, out: String(out), err: String(err) });
      },
    );
  });

const FILES: Record<string, string> = {
  "package.json": '{ "type": "module" }\n',
  // Nothing is written in TypeScript: the build still starts at the entry.
  "src/index.ts": "export {};\n",
  "platform/sales/pipeline.yaml":
    "# Kept since 0.12\nschemaVersion: 1\nbody:\n  description: What each region sold, a row a region.\n",
  "platform/sales/by_region.model.yaml":
    "schemaVersion: 1\nbody:\n  sql: |\n    select 'north' as region, 3 as sold\n",
  "platform/handbook.app.yaml":
    "schemaVersion: 1\nbody:\n  title: Sales handbook\n  docs: handbook\n",
  "platform/docs/handbook/index.md":
    "---\ntitle: Sales handbook\npages:\n  - second\n  - first\n---\n\nHow the sales team works.\n",
  "platform/docs/handbook/first.md": "---\ntitle: First steps\n---\n\nStart here.\n",
  "platform/docs/handbook/second.md": "---\ntitle: Second thoughts\n---\n\nThen here.\n",
};

const PIPELINE_WARNING =
  "platform/sales/pipeline.yaml is now platform/sales/folder.yaml. Run volvel upgrade to rename it.";
const PAGES_WARNING =
  "handbook/index.md says pages:. Folder order is now in handbook/folder.yaml. Run volvel upgrade to move it.";

let dir = "";
const git = new GitServer();

test.afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  await git.stop();
});

/** Puts the repository's `platform/` folder on a branch as a developer would commit it, in place of what was there. */
function commitPlatform(branch: string, from: string, message: string) {
  const clone = join(git.root, `clone-${Date.now()}`);
  git.git(["clone", "-q", git.bare, clone]);
  git.git(["checkout", "-q", "-B", branch], clone);
  git.git(["rm", "-r", "-q", "--ignore-unmatch", "platform"], clone);
  git.git(["--work-tree", from, "add", "platform"], clone);
  git.git(
    ["-c", "user.name=Dev", "-c", "user.email=dev@acme.example", "commit", "-q", "-m", message],
    clone,
  );
  git.git(["push", "-q", "-f", "origin", `${branch}:${branch}`], clone);
}

/** Pulls in the Git sync screen by keyboard, as a person would. */
async function pullInConsole(page: Page, at: string) {
  await page.goto(`${at}/git`);
  const pull = page.getByRole("button", { name: /^Pull \d+ changes?$/ });
  await expect(pull).toBeEnabled({ timeout: 30_000 });
  await pull.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Deployed what changed on the branch.")).toBeVisible({
    timeout: 60_000,
  });
}

test("a repository with a pipeline.yaml and a docs index.md's pages: deploys and pulls with a warning for each, and after volvel upgrade with none @pipelines @docs @operate", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: SLUG,
    name: "Before folders",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const L = `/t/${tenant.id}/workspaces/${dev.id}`;
  const key = await call(page, "POST", "/api-keys", { name: `folder files ${stamp}` });

  dir = await mkdtemp(join(tmpdir(), "folder-files-e2e-"));
  for (const [name, text] of Object.entries(FILES)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  await mkdir(join(dir, "node_modules/@volvel"), { recursive: true });
  await symlink(
    join(root, "examples/acme/node_modules/@volvel/sdk"),
    join(dir, "node_modules/@volvel/sdk"),
  );
  await mkdir(join(dir, ".config"));
  const env = {
    VOLVEL_URL: new URL(page.url()).origin,
    VOLVEL_TOKEN: key.token as string,
    XDG_CONFIG_HOME: join(dir, ".config"),
  };
  const deploy = () => volvel(["deploy", "--tenant", SLUG, "--workspace", "dev"], env, dir);

  // Deployed as it is: accepted, with a warning that names each old file and what to run.
  const first = await deploy();
  expect(first.code, first.err).toBe(0);
  expect(first.err).toContain(PIPELINE_WARNING);
  expect(first.err).toContain(PAGES_WARNING);

  // The console reads the old files as the folders' files: the pipeline's description, and the
  // pages in the order `pages:` gave.
  const shown = async () => {
    await page.goto(`${L}/pipelines/p/sales`);
    await expect(page.getByText("What each region sold, a row a region.").first()).toBeVisible();
    await page.goto(`${L}/docs/handbook`);
    const tree = page.getByRole("tree", { name: "Pages" });
    await expect(tree.getByRole("treeitem", { name: /^First steps/ })).toBeVisible({
      timeout: 30_000,
    });
    const titles = await tree
      .getByRole("treeitem", { name: /^(First steps|Second thoughts)/ })
      .allTextContents();
    expect(titles.map((one) => (one.startsWith("First") ? "first" : "second"))).toEqual([
      "second",
      "first",
    ]);
  };
  await shown();

  // Git sync reads the same files from a branch, and its pull says the same words in the console.
  await git.start();
  await call(page, "PUT", `/tenants/${tenant.id}/git-repository`, {
    url: git.url,
    token: git.token,
  });
  const synced = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "synced",
    name: "Synced",
    type: "dev",
  });
  await call(page, "PUT", `/tenants/${tenant.id}/workspaces/${synced.id}/git`, {
    branch: "vx/synced",
  });
  const S = `/t/${tenant.id}/workspaces/${synced.id}`;
  commitPlatform("vx/synced", dir, "Files from before 0.13");
  await pullInConsole(page, S);
  const warned = page
    .getByRole("status")
    .filter({ hasText: /^The files on the branch have 2 warnings/ });
  await expect(warned).toContainText(PIPELINE_WARNING);
  await expect(warned).toContainText(PAGES_WARNING);
  await expect(page.getByText("2 warnings", { exact: true })).toBeVisible();
  // The branch still has the files: a reload shows them again, and the pull's record keeps its two.
  await page.reload();
  await expect(warned).toContainText(PIPELINE_WARNING);
  await expect(page.getByText("2 warnings", { exact: true })).toBeVisible();
  // The pull's deploy made the pipeline.yaml a folder.yaml: Push counts the rename it lists (#840).
  await expect(page.getByRole("button", { name: "Push 2 changes" })).toBeEnabled();

  // volvel upgrade writes each folder's folder.yaml, keeping the pipeline file's comment.
  const upgraded = await volvel(["upgrade"], env, dir);
  expect(upgraded.code, upgraded.err).toBe(0);
  expect(upgraded.out).toContain("Renamed 1 pipeline.yaml file to folder.yaml:");
  expect(await readFile(join(dir, "platform/sales/folder.yaml"), "utf8")).toBe(
    FILES["platform/sales/pipeline.yaml"],
  );
  expect(await readFile(join(dir, "platform/docs/handbook/folder.yaml"), "utf8")).toContain(
    "order:",
  );

  // The next deploy says nothing of the old files, and the console shows the same.
  const second = await deploy();
  expect(second.code, second.err).toBe(0);
  expect(second.err).not.toContain("pipeline.yaml");
  expect(second.err).not.toContain("pages:");
  await shown();

  // A pull of the upgraded files gives no warning, and the notice is gone from the screen.
  commitPlatform("vx/synced", dir, "volvel upgrade");
  await pullInConsole(page, S);
  await expect(page.getByText(/^The files on the branch have/)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: /^Pull \d+ changes?$/ })).toBeVisible();
  await expect(page.getByText(/^The files on the branch have/)).toHaveCount(0);
  const operations = await call(
    page,
    "GET",
    `/tenants/${tenant.id}/workspaces/${synced.id}/git/operations`,
  );
  expect(operations.items[0].detail.warnings).toBeUndefined();
  expect(operations.items[1].detail.warnings).toEqual([PIPELINE_WARNING, PAGES_WARNING]);

  await call(page, "POST", `/tenants/${tenant.id}/deletion`, { confirm: SLUG }).catch(() => {});
  await page.context().close();
});
