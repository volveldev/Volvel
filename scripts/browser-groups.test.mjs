import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { OUTPUT, RESULTS } from "../e2e/outputs.mjs";
import {
  cut,
  E2E,
  estimate,
  groupsOf,
  isAlone,
  isFernhill,
  merge,
  plan,
  readsEngines,
  readTimes,
  specFiles,
} from "./browser-groups.mjs";
import { reach, specTags, TAGS } from "./browser-reach.mjs";

/** CI's number of groups (BROWSER_GROUPS in ci.yml). */
const COUNT = Number(
  readFileSync(join(E2E, "../.github/workflows/ci.yml"), "utf8").match(
    /BROWSER_GROUPS: (\d+)/,
  )?.[1],
);
const specs = specFiles();

describe("what a failing browser group keeps (#646)", () => {
  const workflow = readFileSync(join(E2E, "../.github/workflows/ci.yml"), "utf8");
  const upload = workflow.match(/name: browser-test-results-[^\n]*\n\s*path: ([^\n]+)/)?.[1];
  const root = join(E2E, "..");

  test("CI uploads the folder `pnpm e2e` writes into", () => {
    expect(upload?.trim()).toBe(RESULTS);
  });

  test("each go writes into a folder of its own, inside the uploaded one", () => {
    // A go empties its own folder when it starts: a shared one kept only the last go's.
    const folders = Object.values(OUTPUT).map((one) => join(E2E, one));
    expect(new Set(folders).size).toBe(folders.length);
    for (const folder of folders) {
      expect(folder.startsWith(`${join(root, RESULTS)}/`), folder).toBe(true);
      // Outside e2e/, where a go side by side with it still lists its specs.
      expect(folder.startsWith(`${E2E}/`), folder).toBe(false);
    }
  });

  test("run.mjs gives each go its folder, in both ways of running", () => {
    const run = readFileSync(join(E2E, "run.mjs"), "utf8");
    expect(run).toContain("E2E_OUTPUT: OUTPUT.main");
    expect(run).toContain("E2E_OUTPUT: OUTPUT.alone");
    expect(run.match(/go\("main", mainEnv\)/g)).toHaveLength(2);
    expect(run.match(/go\("alone", aloneEnv\)/g)).toHaveLength(2);
  });
});

describe("browser groups cut by time", () => {
  test("CI's count of groups is read from ci.yml", () => {
    expect(COUNT).toBeGreaterThan(1);
  });

  test("every spec is in exactly one group", () => {
    const placed = groupsOf(COUNT).flatMap((one) => one.files);
    expect(placed.toSorted()).toEqual(specs.toSorted());
  });

  test("a Fernhill spec is only in a group that seeds Fernhill", () => {
    for (const one of groupsOf(COUNT)) {
      if (one.files.some(isFernhill)) expect(one.fernhill).toBe(true);
    }
  });

  test("the groups are expected to end within a minute of each other", () => {
    const seconds = groupsOf(COUNT).map((one) => one.seconds);
    expect(Math.max(...seconds) - Math.min(...seconds)).toBeLessThan(60);
  });

  test("a spec that walks Fernhill is listed as one", () => {
    // Elsewhere it would run in a group that does not seed Fernhill, and skip itself unnoticed.
    for (const file of specs) {
      const text = readFileSync(join(E2E, file), "utf8");
      const suites = [...text.matchAll(/from "\.\/([\w.-]+\.suite\.ts)"/g)].map((m) => m[1]);
      const uses = [text, ...suites.map((one) => readFileSync(join(E2E, one), "utf8"))].some(
        (one) => one.includes("fernhillTenant"),
      );
      if (uses) expect(isFernhill(file), file).toBe(true);
    }
  });

  test("the specs that must run alone exist", () => {
    expect(specs.filter(isAlone).length).toBe(4);
  });

  test("the longest specs go first, each to the group it ends soonest in", () => {
    // A runner gets 2.5 workers' work done: a takes 100 s whatever runs beside it, and b, c and d
    // end sooner together (60 s, their 150 s spread over the work) than beside a.
    const times = {
      "a.spec.ts": 100,
      "b.spec.ts": 60,
      "c.spec.ts": 50,
      "d.spec.ts": 40,
    };
    const groups = cut(Object.keys(times), times, 2);
    expect(groups.map((one) => one.files)).toEqual([
      ["a.spec.ts"],
      ["b.spec.ts", "c.spec.ts", "d.spec.ts"],
    ]);
    // With more work than four workers hold, the next spec goes to the group that ends sooner.
    const more = {
      ...times,
      "e.spec.ts": 90,
      "f.spec.ts": 90,
      "g.spec.ts": 90,
    };
    const split = cut(Object.keys(more), more, 2);
    expect(split.map((one) => one.seconds)).toEqual([112, 96]);
  });

  test("a group's Fernhill specs are one line, its seed comes first, and alone comes last", () => {
    const cost = (file) => ({ "phase-22.spec.ts": 100, "phase-23.spec.ts": 100 })[file] ?? 40;
    // 50 s of seed, then the two Fernhill specs one after the other (200 s, a tenth slower beside
    // the others), with the 4 × 40 s of the rest beside them, then 40 s alone.
    expect(
      estimate(
        ["phase-22.spec.ts", "phase-23.spec.ts", "a.spec.ts", "b.spec.ts", "redesign.spec.ts"],
        cost,
      ),
    ).toBe(50 + 220 + 40);
    // Without Fernhill, no seed, and the work is spread over what a runner gets done: 160 / 2.5.
    expect(estimate(["a.spec.ts", "b.spec.ts", "c.spec.ts", "d.spec.ts"], () => 40)).toBe(64);
    // A spec whose tests spread over the workers is not one long line, and counts for less
    // beside the others (400 × 0.64 / 2.5).
    expect(estimate(["polish.spec.ts"], () => 400, ["polish.spec.ts"])).toBe(102);
  });

  test("the plan runs only the groups that have a spec of the change, and seeds only where needed", () => {
    const all = plan(COUNT, []);
    expect(all.map((one) => one.group)).toEqual(
      Array.from({ length: COUNT }, (_, index) => String(index + 1)),
    );
    const one = plan(COUNT, ["views.spec.ts"]);
    expect(one).toHaveLength(1);
    expect(one[0]?.fernhill).toBe(false);
    expect(plan(COUNT, ["phase-27.spec.ts"])[0]?.fernhill).toBe(true);
  });

  test("only a group with a spec that reads MySQL or SQL Server starts them", () => {
    expect(plan(COUNT, []).every((one) => typeof one.sources === "boolean")).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "browser-groups-"));
    try {
      writeFileSync(join(dir, "plain.spec.ts"), 'test("a @data", () => {});');
      writeFileSync(join(dir, "mysql.spec.ts"), "const url = process.env.E2E_MYSQL_URL;");
      writeFileSync(join(dir, "uses.spec.ts"), 'import { x } from "./engines.suite.ts";');
      writeFileSync(join(dir, "engines.suite.ts"), "process.env.E2E_MSSQL_URL;");
      expect(readsEngines("plain.spec.ts", dir)).toBe(false);
      expect(readsEngines("mysql.spec.ts", dir)).toBe(true);
      expect(readsEngines("uses.spec.ts", dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a run's times are put together", () => {
    expect(merge([{ b: 10, a: 1 }, { c: 3 }])).toEqual({ a: 1, b: 10, c: 3 });
  });

  test("times are recorded for the specs", () => {
    const times = readTimes();
    const missing = specs.filter((file) => !(file in times));
    // A new spec counts as the average until a run of main has measured it.
    expect(missing.length).toBeLessThan(5);
  });
});

describe("the browser specs a change reaches", () => {
  const tagsOf = new Map(specs.map((file) => [file, specTags(file)]));

  test("every spec has a tag", () => {
    const untagged = specs.filter((file) => tagsOf.get(file)?.size === 0);
    expect(untagged).toEqual([]);
  });

  test("every tag a spec uses is reached from at least one path", () => {
    const used = new Set(specs.flatMap((file) => [...(tagsOf.get(file) ?? [])]));
    expect([...used].filter((tag) => !(tag in TAGS))).toEqual([]);
  });

  test("every tag of the map is used by a spec", () => {
    const used = new Set(specs.flatMap((file) => [...(tagsOf.get(file) ?? [])]));
    expect(Object.keys(TAGS).filter((tag) => !used.has(tag))).toEqual([]);
  });

  test("a console screen reaches the specs of its area and the polish specs, not every spec", () => {
    const { all, specs: reached } = reach(["apps/console/src/screens/Data.tsx"]);
    expect(all).toBe(false);
    expect(reached).toContain("data-grid.spec.ts");
    expect(reached).toContain("polish-layout.spec.ts");
    expect(reached).not.toContain("phase-27.spec.ts");
    // Data.tsx holds the data sources' screens too.
    expect(
      reached.every((file) =>
        ["@data", "@sources", "@polish"].some((tag) => tagsOf.get(file)?.has(tag)),
      ),
    ).toBe(true);
    expect(reach(["apps/console/src/screens/builder/AppBuilder.tsx"]).specs).toContain(
      "phase-28-1.spec.ts",
    );
  });

  test("a source's reader reaches the source specs, not the worker's others (#602)", () => {
    for (const path of [
      "packages/worker/src/source-mysql.ts",
      "apps/control-plane/src/kernel/data/sources-sqlserver.ts",
      "apps/control-plane/src/routes/source-reads.ts",
    ]) {
      const { all, specs: reached } = reach([path]);
      expect(all, path).toBe(false);
      expect(reached, path).toContain("sources-engines.spec.ts");
      expect(reached, path).toContain("pipelines-sources.spec.ts");
      expect(
        reached.every((file) =>
          ["@sources", "@pipelines"].some((tag) => tagsOf.get(file)?.has(tag)),
        ),
        path,
      ).toBe(true);
    }
    // The rest of the worker is still the Operate specs'.
    expect(reach(["packages/worker/src/worker.ts"]).specs).not.toContain("sources-engines.spec.ts");
  });

  test("a control-plane change with no screen of its own reaches no spec", () => {
    for (const path of [
      "apps/control-plane/src/kernel/kernel.ts",
      "packages/assistant/src/index.ts",
      "packages/db/src/queue.ts",
    ]) {
      expect(reach([path]), path).toEqual({ all: false, specs: [], why: [] });
    }
  });

  test("a route a screen calls reaches that screen's specs", () => {
    expect(reach(["apps/control-plane/src/routes/sso.ts"]).specs).toContain(
      "exit-criterion.spec.ts",
    );
  });

  test("the assistant reaches its own specs and the polish specs, not every spec", () => {
    for (const path of [
      "apps/console/src/assistant/AssistantPanel.tsx",
      "apps/console/src/assistant/chat.ts",
      "apps/console/src/screens/AssistantSettings.tsx",
    ]) {
      const { all, specs: reached } = reach([path]);
      expect(all, path).toBe(false);
      expect(reached, path).toContain("assistant.spec.ts");
      expect(reached, path).toContain("polish-layout.spec.ts");
      expect(
        reached.every(
          (file) => tagsOf.get(file)?.has("@assistant") || tagsOf.get(file)?.has("@polish"),
        ),
        path,
      ).toBe(true);
    }
    for (const path of [
      "apps/control-plane/src/routes/assistant.ts",
      "apps/control-plane/src/routes/assistant-conversations.ts",
      "apps/control-plane/src/kernel/assistant/loop.ts",
      "apps/control-plane/src/kernel/assistant.ts",
    ]) {
      const reached = reach([path]).specs;
      expect(reached, path).toContain("assistant.spec.ts");
      expect(
        reached.every((file) => tagsOf.get(file)?.has("@assistant")),
        path,
      ).toBe(true);
    }
  });

  test("the scripted provider's scripts reach the assistant's and the polish specs, not every Fernhill spec", () => {
    const reached = reach(["examples/fernhill/setup/assistant-scripts/fernhill.json"]).specs;
    expect(reached).toContain("assistant.spec.ts");
    expect(reached).toContain("polish-layout.spec.ts");
    expect(reached).not.toContain("phase-27.spec.ts");
  });

  test("what the shell asks of the assistant on every screen reaches every spec", () => {
    for (const path of [
      "apps/console/src/assistant/access.ts",
      "apps/console/src/assistant/address.ts",
    ]) {
      expect(reach([path]).all, path).toBe(true);
    }
  });

  test("pipelines reach their own specs and the polish specs, not every spec", () => {
    for (const path of [
      "apps/console/src/pipelines/PipelineSamples.tsx",
      "apps/console/src/screens/Pipelines.tsx",
      "apps/console/src/screens/ModelEditor.tsx",
      "apps/console/src/screens/DerivedTable.tsx",
    ]) {
      const { all, specs: reached } = reach([path]);
      expect(all, path).toBe(false);
      expect(reached, path).toContain("pipelines.spec.ts");
      expect(reached, path).toContain("polish-layout.spec.ts");
      expect(
        reached.every(
          (file) => tagsOf.get(file)?.has("@pipelines") || tagsOf.get(file)?.has("@polish"),
        ),
        path,
      ).toBe(true);
    }
    // The routes, the runner and its kernel have no screen of their own: they reach the
    // pipelines specs, which exercise them, and nothing else.
    for (const path of [
      "apps/control-plane/src/routes/models.ts",
      "apps/control-plane/src/routes/pipeline-runs.ts",
      "apps/control-plane/src/kernel/models/runner.ts",
      "apps/control-plane/src/kernel/pipelines.ts",
    ]) {
      const reached = reach([path]).specs;
      expect(reached, path).toContain("pipelines.spec.ts");
      expect(
        reached.every((file) => tagsOf.get(file)?.has("@pipelines")),
        path,
      ).toBe(true);
    }
    // The shared pieces are the kit's: they reach every spec, as the kit does.
    expect(reach(["apps/console/src/kit/pipelines.tsx"]).all).toBe(true);
  });

  test("the CLI's source reaches the builder's specs, its recordings none", () => {
    expect(reach(["packages/cli/src/cli.ts"]).specs).toContain("widget-dev.spec.ts");
    expect(reach(["packages/cli/assistant-request-size.json"]).specs).toEqual([]);
  });

  test("the component kit, the console's shell and the browser tests' helpers reach every spec", () => {
    for (const path of [
      "packages/ui/src/Button.tsx",
      "packages/widgets-core/src/table.tsx",
      "apps/console/src/Shell.tsx",
      "apps/console/src/kit/DataTable.tsx",
      "e2e/as.ts",
      "e2e/playwright.config.ts",
      "Dockerfile",
    ]) {
      const result = reach([path]);
      expect(result.all, path).toBe(true);
      expect(result.specs).toEqual(specs);
    }
  });

  test("a spec reaches itself, a suite its parts, and a unit test nothing", () => {
    expect(reach(["e2e/views.spec.ts"]).specs).toEqual(["views.spec.ts"]);
    expect(reach(["e2e/snapshots/redesign.spec.ts/tenants-light.png"]).specs).toEqual([
      "redesign.spec.ts",
    ]);
    expect(reach(["e2e/phase-28.suite.ts"]).specs).toEqual([
      "phase-28-1.spec.ts",
      "phase-28-2.spec.ts",
      "phase-28-3.spec.ts",
    ]);
    expect(reach(["packages/ui/src/Button.test.tsx"]).specs).toEqual([]);
    expect(reach(["docs/adr/0001.md", "README.md"]).specs).toEqual([]);
  });

  test("the seeded example reaches the specs that walk it", () => {
    const reached = reach(["examples/fernhill/setup/setup.mjs"]).specs;
    expect(reached).toContain("phase-27.spec.ts");
    expect(reached.every((file) => tagsOf.get(file)?.has("@fernhill"))).toBe(true);
  });
});
