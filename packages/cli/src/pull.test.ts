import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { pulledFile, pullInto } from "./pull.js";

const directory = mkdtempSync(join(tmpdir(), "vx-pull-test-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const put = (path: string, content: string) => {
  mkdirSync(dirname(join(directory, path)), { recursive: true });
  writeFileSync(join(directory, path), content);
};
const read = (path: string) => readFileSync(join(directory, path), "utf8");
const pull = (
  files: { path: string; content: string }[],
  elsewhere: { path: string; content: string; resource?: string }[],
  options: { force?: boolean; drafts?: { path: string; revision: number }[] } = {},
) =>
  pullInto(
    join(directory, "platform"),
    pulledFile(directory),
    "ws-1",
    files,
    options.force === true,
    options.drafts ?? [],
    { directory, files: elsewhere },
  );

describe("a pull of files the repository keeps outside platform/", () => {
  const limit = (value: string) => `schemaVersion: 1\nbody:\n  default: "${value}"\n`;

  test("a file that says the same is left as its author wrote it, and one never pulled is not overwritten", async () => {
    const written = `# Ours.\nbody: { default: "5" }\nschemaVersion: 1\n`;
    put("src/lending/limit.variable.yaml", written);
    const same = await pull([], [{ path: "src/lending/limit.variable.yaml", content: limit("5") }]);
    expect(same).toMatchObject({ written: [], unchanged: 1, kept: [] });
    expect(read("src/lending/limit.variable.yaml")).toBe(written);

    // Changed in the console and written by hand here since: the developer's stays.
    put("src/lending/limit.variable.yaml", limit("7"));
    const kept = await pull(
      [],
      [{ path: "src/lending/limit.variable.yaml", content: limit("6"), resource: "lending/limit" }],
      { drafts: [{ path: "lending/limit", revision: 3 }] },
    );
    expect(kept.kept).toEqual([
      {
        path: "/src/lending/limit.variable.yaml",
        why: "changed here since it was pulled",
        force: true,
      },
    ]);
    expect(read("src/lending/limit.variable.yaml")).toBe(limit("7"));
    // The draft was not taken, so a deploy of this repository must not clear it.
    expect(JSON.parse(readFileSync(pulledFile(directory), "utf8")).drafts).toEqual({});
  });

  test("with --force the console's is written where the file is, and a file it wrote is removed when the resource moves", async () => {
    const taken = await pull(
      [],
      [{ path: "src/lending/limit.variable.yaml", content: limit("6"), resource: "lending/limit" }],
      { force: true, drafts: [{ path: "lending/limit", revision: 3 }] },
    );
    expect(taken.written).toEqual([{ path: "/src/lending/limit.variable.yaml", how: "updated" }]);
    expect(read("src/lending/limit.variable.yaml")).toBe(limit("6"));
    expect(JSON.parse(readFileSync(pulledFile(directory), "utf8")).drafts).toEqual({
      "lending/limit": 3,
    });

    // Renamed in the console: the file it wrote goes, and the new one is written.
    put("src/lending/other.variable.yaml", limit("1"));
    const moved = await pull(
      [],
      [{ path: "src/lending/cap.variable.yaml", content: `key: lending/limit\n${limit("6")}` }],
    );
    expect(moved.written).toEqual([{ path: "/src/lending/cap.variable.yaml", how: "new" }]);
    expect(moved.removed).toEqual(["/src/lending/limit.variable.yaml"]);
    // What a pull never wrote is the repository's own, and is not removed.
    expect(read("src/lending/other.variable.yaml")).toBe(limit("1"));
  });
});

describe("a pull over files written by hand", () => {
  const limit = (value: string) => `schemaVersion: 1\nbody:\n  default: "${value}"\n`;

  test("a change made in the console is written into the file as its author wrote it", async () => {
    const written = `# Ours.\nbody: { default: "5" } # one hand\nschemaVersion: 1\n`;
    put("src/notes/hours.variable.yaml", written);
    put("platform/notes/days.variable.yaml", `# Days.\n${limit("1")}`);
    // Both were pulled as they are, so a later change from the console may be written.
    const first = await pull(
      [{ path: "notes/days.variable.yaml", content: limit("1") }],
      [{ path: "src/notes/hours.variable.yaml", content: limit("5") }],
    );
    expect(first).toMatchObject({ written: [], unchanged: 2 });
    const second = await pull(
      [{ path: "notes/days.variable.yaml", content: limit("2") }],
      [{ path: "src/notes/hours.variable.yaml", content: limit("6") }],
    );
    expect(second.written.map((one) => one.path).sort()).toEqual([
      "/src/notes/hours.variable.yaml",
      "notes/days.variable.yaml",
    ]);
    expect(read("src/notes/hours.variable.yaml")).toBe(written.replace('"5"', '"6"'));
    expect(read("platform/notes/days.variable.yaml")).toBe(`# Days.\n${limit("2")}`);
    // What it wrote is what it remembers: the next pull finds nothing to do.
    const third = await pull(
      [{ path: "notes/days.variable.yaml", content: limit("2") }],
      [{ path: "src/notes/hours.variable.yaml", content: limit("6") }],
    );
    expect(third).toMatchObject({ written: [], unchanged: 2 });
  });
});

describe("a pull of pages and of a folder with files of its own", () => {
  const own = mkdtempSync(join(tmpdir(), "vx-pull-pages-"));
  afterAll(() => rmSync(own, { recursive: true, force: true }));
  const folder = join(own, "platform");
  const go = (
    files: { path: string; content: string }[],
    options: { force?: boolean; drafts?: { path: string; revision: number }[] } = {},
  ) =>
    pullInto(folder, pulledFile(own), "ws-1", files, options.force === true, options.drafts ?? []);
  const page = { path: "docs/guide/intro.md", content: "# Intro\n" };

  test("a page kept as it is here leaves its draft out, and one the console deleted is removed (CLI-02, CLI-03)", async () => {
    await go([page]);
    writeFileSync(join(folder, "docs/guide/intro.md"), "# Mine\n");
    const kept = await go([{ ...page, content: "# Console\n" }], {
      drafts: [{ path: "guide/intro", revision: 4 }],
    });
    expect(kept.kept.map((one) => one.path)).toEqual(["docs/guide/intro.md"]);
    expect(JSON.parse(readFileSync(pulledFile(own), "utf8")).drafts).toEqual({});

    // Pulled as it is, then deleted in the console: the file goes, so a deploy cannot bring it back.
    writeFileSync(join(folder, "docs/guide/intro.md"), "# Intro\n");
    await go([page], { force: true });
    const gone = await go([]);
    expect(gone.removed).toEqual(["docs/guide/intro.md"]);
    expect(existsSync(join(folder, "docs/guide/intro.md"))).toBe(false);
  });

  test("--force removes only what a pull wrote (CLI-04)", async () => {
    mkdirSync(join(folder, "helpers"), { recursive: true });
    writeFileSync(join(folder, "helpers/format.ts"), "export const x = 1;\n");
    writeFileSync(join(folder, "new.script.yaml"), "schemaVersion: 1\n");
    const forced = await go([], { force: true });
    expect(forced.removed).toEqual([]);
    expect(existsSync(join(folder, "helpers/format.ts"))).toBe(true);
    expect(existsSync(join(folder, "new.script.yaml"))).toBe(true);
    expect(forced.kept.map((one) => one.path).sort()).toEqual([
      "helpers/format.ts",
      "new.script.yaml",
    ]);
  });
});

describe("a pull of a folder's file (decision 0031)", () => {
  const own = mkdtempSync(join(tmpdir(), "vx-pull-folder-"));
  afterAll(() => rmSync(own, { recursive: true, force: true }));
  const folder = join(own, "platform");
  const go = (
    files: { path: string; content: string }[],
    drafts: { path: string; revision: number }[] = [],
  ) => pullInto(folder, pulledFile(own), "ws-1", files, false, drafts);
  const file = (description: string) => `schemaVersion: 1\nbody:\n  description: ${description}\n`;

  test("is written in the folder it names, and its draft is taken by the file's path", async () => {
    const first = await go(
      [{ path: "vetbase/folder.yaml", content: file("Visits, counted each night.") }],
      [{ path: "vetbase/folder", revision: 2 }],
    );
    expect(first.written).toEqual([{ path: "vetbase/folder.yaml", how: "new" }]);
    expect(readFileSync(join(folder, "vetbase/folder.yaml"), "utf8")).toBe(
      file("Visits, counted each night."),
    );
    expect(JSON.parse(readFileSync(pulledFile(own), "utf8")).drafts).toEqual({
      "vetbase/folder": 2,
    });

    // Changed here since: kept, and the draft of the folder's file is not taken.
    writeFileSync(join(folder, "vetbase/folder.yaml"), file("Mine."));
    const kept = await go(
      [{ path: "vetbase/folder.yaml", content: file("The console's.") }],
      [{ path: "vetbase/folder", revision: 3 }],
    );
    expect(kept.kept.map((one) => one.path)).toEqual(["vetbase/folder.yaml"]);
    expect(JSON.parse(readFileSync(pulledFile(own), "utf8")).drafts).toEqual({});
  });

  test("replaces a pipeline.yaml an earlier pull wrote", async () => {
    const other = mkdtempSync(join(tmpdir(), "vx-pull-pipeline-"));
    const into = join(other, "platform");
    const pull = (files: { path: string; content: string }[]) =>
      pullInto(into, pulledFile(other), "ws-1", files, false, []);
    try {
      await pull([{ path: "vetbase/pipeline.yaml", content: file("Visits.") }]);
      const next = await pull([{ path: "vetbase/folder.yaml", content: file("Visits.") }]);
      expect(next.written).toEqual([{ path: "vetbase/folder.yaml", how: "new" }]);
      expect(next.removed).toEqual(["vetbase/pipeline.yaml"]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("a pull after a folder's move in the console (#829)", () => {
  const made: string[] = [];
  afterAll(() => {
    for (const one of made) rmSync(one, { recursive: true, force: true });
  });
  const event = "schemaVersion: 1\nbody: {}\n";
  /** A repository of its own for each test: what one pull remembers is not another's. */
  const repository = () => {
    const own = mkdtempSync(join(tmpdir(), "vx-pull-moved-"));
    made.push(own);
    const folder = join(own, "platform");
    const write = (path: string, content: string) => {
      mkdirSync(dirname(join(own, path)), { recursive: true });
      writeFileSync(join(own, path), content);
    };
    const go = (
      files: { path: string; content: string }[],
      options: {
        force?: boolean;
        elsewhere?: { path: string; content: string; resource?: string }[];
        moved?: Map<string, string>;
      } = {},
    ) =>
      pullInto(
        folder,
        pulledFile(own),
        "ws-1",
        files,
        options.force === true,
        [],
        { directory: own, files: options.elsewhere ?? [] },
        options.moved,
      );
    return { folder, write, go };
  };

  test("a docs folder's file that the workspace keeps elsewhere is not said to be missing from the console", async () => {
    const { folder, write, go } = repository();
    const file = "schemaVersion: 1\nbody:\n  title: Handbook\n";
    write("platform/docs/handbook/folder.yaml", file);
    const report = await go([], {
      elsewhere: [
        { path: "platform/docs/handbook/folder.yaml", content: file, resource: "handbook/folder" },
      ],
    });
    expect(report.kept).toEqual([]);
    expect(report.unchanged).toBe(1);
    expect(existsSync(join(folder, "docs/handbook/folder.yaml"))).toBe(true);
  });

  test("a file at a moved resource's old path is said as moved, and --force removes it", async () => {
    const { folder, write, go } = repository();
    // Written by hand, never pulled: before the fix, "not in the console", and --force did nothing.
    write("platform/inventory/low.event.yaml", event);
    write("platform/mine/new.event.yaml", event);
    const moved = new Map([["inventory/low", "stock/low"]]);
    const files = [{ path: "stock/low.event.yaml", content: event }];
    const first = await go(files, { moved });
    expect(first.written).toEqual([{ path: "stock/low.event.yaml", how: "new" }]);
    expect(first.kept).toEqual([
      {
        path: "inventory/low.event.yaml",
        why: "moved in the console to stock/low. Delete this file",
        force: true,
      },
      {
        path: "mine/new.event.yaml",
        why: "not in the console: a deploy of this folder would add it",
        force: false,
      },
    ]);
    expect(existsSync(join(folder, "inventory/low.event.yaml"))).toBe(true);

    const forced = await go(files, { moved, force: true });
    expect(forced.removed).toEqual(["inventory/low.event.yaml"]);
    expect(existsSync(join(folder, "inventory/low.event.yaml"))).toBe(false);
    // What the repository wrote and the console never had stays, --force or not.
    expect(forced.kept.map((one) => one.path)).toEqual(["mine/new.event.yaml"]);
    expect(existsSync(join(folder, "mine/new.event.yaml"))).toBe(true);
  });

  test("a file at an old path is not said as moved when the console has nothing at the new one", async () => {
    const { write, go } = repository();
    write("platform/old/gone.event.yaml", event);
    const report = await go([], { moved: new Map([["old/gone", "elsewhere/gone"]]), force: true });
    expect(report.removed).toEqual([]);
    expect(report.kept).toContainEqual({
      path: "old/gone.event.yaml",
      why: "not in the console: a deploy of this folder would add it",
      force: false,
    });
  });
});

describe("a pull writes only inside the repository", () => {
  const root = mkdtempSync(join(tmpdir(), "vx-pull-inside-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "home", "dev", "repo");
  const outside = join(root, "home", "outside");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  // A folder and a file of the repository that are links to somewhere else on the machine.
  symlinkSync(outside, join(repo, "linked"));
  symlinkSync(join(outside, "new.variable.yaml"), join(repo, "src", "dangling.variable.yaml"));
  const content = 'schemaVersion: 1\nbody:\n  default: "1"\n';
  const into = (
    files: { path: string; content: string }[],
    elsewhere: { path: string; content: string; resource?: string }[],
  ) =>
    pullInto(join(repo, "platform"), pulledFile(repo), "ws-1", files, true, [], {
      directory: repo,
      files: elsewhere,
    });

  test("a file whose path leads out of the repository is not written, and the pull says so", async () => {
    const report = await into(
      [
        { path: "../../outside/a.variable.yaml", content },
        { path: "lending/kept.variable.yaml", content },
      ],
      [
        { path: "../outside/b.variable.yaml", content, resource: "b" },
        { path: "src/../../../outside/c.variable.yaml", content, resource: "c" },
        { path: "/home/outside/d.variable.yaml", content, resource: "d" },
        { path: "src\\..\\..\\e.variable.yaml", content, resource: "e" },
        { path: ".git/hooks/pre-commit.variable.yaml", content, resource: "f" },
        { path: ".claude/skills/g/SKILL.md", content, resource: "g" },
        { path: "GIT~1/config.variable.yaml", content, resource: "h" },
        { path: "src/lending/limit.variable.yaml", content, resource: "lending/limit" },
      ],
    );
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(repo).sort()).toEqual([".platform", "linked", "platform", "src"]);
    expect(report.written.map((one) => one.path).sort()).toEqual([
      "/src/lending/limit.variable.yaml",
      "lending/kept.variable.yaml",
    ]);
    const why = "is not a path inside the repository, so it was not written";
    expect(report.kept).toEqual([
      { path: "../../outside/a.variable.yaml", why, force: false },
      { path: "/../outside/b.variable.yaml", why, force: false },
      { path: "/src/../../../outside/c.variable.yaml", why, force: false },
      { path: "//home/outside/d.variable.yaml", why, force: false },
      { path: "/src\\..\\..\\e.variable.yaml", why, force: false },
      { path: "/.git/hooks/pre-commit.variable.yaml", why, force: false },
      { path: "/.claude/skills/g/SKILL.md", why, force: false },
      { path: "/GIT~1/config.variable.yaml", why, force: false },
    ]);
  });

  test("a link inside the repository to a place outside it is not written through", async () => {
    const report = await into(
      [],
      [
        { path: "linked/placed.variable.yaml", content, resource: "placed" },
        { path: "src/dangling.variable.yaml", content, resource: "dangling" },
      ],
    );
    expect(readdirSync(outside)).toEqual([]);
    expect(report.written).toEqual([]);
    expect(report.kept.map((one) => one.path)).toEqual([
      "/linked/placed.variable.yaml",
      "/src/dangling.variable.yaml",
    ]);
  });
});

describe("a pull writes nothing through a link at the repository's top", () => {
  const root = mkdtempSync(join(tmpdir(), "vx-pull-top-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const content = 'schemaVersion: 1\nbody:\n  default: "1"\n';

  test("a platform folder that is a link to somewhere else is not written into", async () => {
    const repo = join(root, "folder-link", "repo");
    const outside = join(root, "folder-link", "outside");
    mkdirSync(repo, { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(repo, "platform"));
    const report = await pullInto(
      join(repo, "platform"),
      pulledFile(repo),
      "ws-1",
      [{ path: "lending/limit.variable.yaml", content }],
      true,
      [],
      { directory: repo, files: [] },
    );
    expect(readdirSync(outside)).toEqual([]);
    expect(report.written).toEqual([]);
    expect(report.kept.map((one) => one.path)).toEqual(["lending/limit.variable.yaml"]);
  });

  test("a .platform folder that is a link to somewhere else stops the pull before it writes", async () => {
    const repo = join(root, "record-link", "repo");
    const outside = join(root, "record-link", "outside");
    mkdirSync(repo, { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(repo, ".platform"));
    await expect(
      pullInto(
        join(repo, "platform"),
        pulledFile(repo),
        "ws-1",
        [{ path: "lending/limit.variable.yaml", content }],
        true,
        [],
        { directory: repo, files: [] },
      ),
    ).rejects.toThrow("leads outside the repository, through a link");
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(join(repo, "platform"))).toBe(false);
  });
});

describe("a pull of console folders and of what an earlier pull wrote", () => {
  const root = mkdtempSync(join(tmpdir(), "vx-pull-names-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const content = 'schemaVersion: 1\nbody:\n  default: "1"\n';

  test("a console folder named build, dist or node_modules is written as any other", async () => {
    const repo = join(root, "folders");
    mkdirSync(repo, { recursive: true });
    const report = await pullInto(
      join(repo, "platform"),
      pulledFile(repo),
      "ws-1",
      ["build", "dist", "node_modules"].map((name) => ({
        path: `${name}/deploy.variable.yaml`,
        content,
      })),
      false,
      [],
      { directory: repo, files: [] },
    );
    expect(report.kept).toEqual([]);
    expect(report.written.map((one) => one.path)).toEqual([
      "build/deploy.variable.yaml",
      "dist/deploy.variable.yaml",
      "node_modules/deploy.variable.yaml",
    ]);
    expect(readFileSync(join(repo, "platform", "build", "deploy.variable.yaml"), "utf8")).toBe(
      content,
    );
  });

  test("a file an earlier pull wrote at a name no pull writes now is said once, then forgotten", async () => {
    const repo = join(root, "earlier");
    mkdirSync(join(repo, ".platform"), { recursive: true });
    writeFileSync(
      pulledFile(repo),
      JSON.stringify({
        workspace: "ws-1",
        at: "2026-12-01T00:00:00.000Z",
        files: {},
        elsewhere: { ".github/workflows/limit.variable.yaml": "abc" },
      }),
    );
    const report = await pullInto(join(repo, "platform"), pulledFile(repo), "ws-1", [], true, [], {
      directory: repo,
      files: [],
    });
    expect(report.removed).toEqual([]);
    expect(report.kept).toEqual([
      {
        path: "/.github/workflows/limit.variable.yaml",
        why: "is not a path inside the repository, so it was not written",
        force: false,
      },
    ]);
    // Said once, then forgotten: the next pull has nothing to say about it.
    expect(JSON.parse(readFileSync(pulledFile(repo), "utf8")).elsewhere).toBeUndefined();
    const again = await pullInto(join(repo, "platform"), pulledFile(repo), "ws-1", [], true, [], {
      directory: repo,
      files: [],
    });
    expect(again.kept).toEqual([]);
  });
});
