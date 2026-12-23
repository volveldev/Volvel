// @vitest-environment happy-dom
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { repositoryMoveWords } from "./kit/folderMoves.ts";
import { MoveReviewList } from "./kit/MoveFolder.tsx";
import { RefusalList } from "./kit/RefusalList.tsx";
import { type ModelReview, ModelReviewList } from "./pipelines/ModelReview.tsx";
import { Release } from "./screens/Release.tsx";
import { show } from "./testing.tsx";

/**
 * The deploy review for models (#407): what a deploy does to each model's derived table, with
 * what reads it, and the warning when its row rules are looser than an input's. Rules it cannot
 * compare with an input's are a softer note (#505).
 */

const link = "/t/acme/w/dev";

const daily: ModelReview = {
  path: "sales/daily",
  change: "updated",
  writeMode: "merge",
  mergeKey: ["region"],
  changed: ["SQL", "merge key"],
  rows: 1204,
  fromScratch: false,
  why: "It carries on: the 1,204 rows it holds are kept, and its next run merges into them on `region`.",
  table: [
    "Column `top` is added. The 1,204 rows already there have no value in it until a run merges into them.",
  ],
  warnings: [
    "`sales/daily`: everyone with `data:read` sees every row of its table, and it reads `orders`, whose rows each person sees only their own of (by `owner_id`). A model reads every row of what it reads.",
  ],
  readers: [
    { kind: "model", path: "sales/weekly", how: "reads it in its SELECT" },
    { kind: "dashboard", path: "sales/overview", how: "shows it" },
  ],
};
const weekly: ModelReview = {
  path: "sales/weekly",
  change: "created",
  writeMode: "replace",
  changed: [],
  rows: null,
  fromScratch: false,
  why: "A new derived table: it replaces all its rows at each run, and is empty until its first run.",
  table: [],
  warnings: [],
  notes: [
    "`sales/weekly`: its row rules differ from those of `sales/daily`, and the review cannot tell whether they are as strict. Check that they show no one what those of `sales/daily` would hide.",
  ],
  readers: [],
};
const top: ModelReview = {
  path: "sales/top",
  change: "inputs",
  writeMode: "replace",
  changed: [],
  rows: 3,
  fromScratch: true,
  why: "A replace model writes every row again at its next run.",
  table: ["Column `n` changes from integer to text, and keeps its values."],
  warnings: [],
  readers: [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("each model's table: what changed, whether it carries on or is rebuilt, its columns and readers", () => {
  show(<ModelReviewList models={[daily, weekly, top]} link={link} />);
  const section = screen.getByRole("region", { name: "Models and their tables" });
  expect(section.textContent).toContain("This deploy changes 3 tables");
  // The warning comes first, with names as code, never as backticks.
  const check = within(section).getByText("Check before deploying").closest("div") as HTMLElement;
  expect(check.textContent).toContain(
    "sales/daily: everyone with data:read sees every row of its table",
  );
  expect(check.textContent).not.toContain("sales/weekly");
  // Rules the review cannot compare are noted apart, never as a warning.
  const note = within(section).getByText("Rules to check").closest("div") as HTMLElement;
  expect(note.textContent).toContain(
    "sales/weekly: its row rules differ from those of sales/daily, and the review cannot tell",
  );
  expect(note.textContent).not.toContain("everyone with data:read");
  expect(section.textContent).not.toContain("`");

  const one = section.querySelector('[data-model-review="sales/daily"]') as HTMLElement;
  expect(one.textContent).toContain("Changed");
  expect(one.textContent).toContain("Its SQL and merge key change.");
  expect(one.textContent).toContain("It carries on: the 1,204 rows it holds are kept");
  expect(
    within(one).getByRole("list", { name: "What happens to the columns of sales/daily" })
      .textContent,
  ).toContain("top is added");
  // Readers, models first as the server sends them, each a link to its page.
  const readers = within(section).getByRole("list", { name: "What reads sales/daily" });
  const names = within(readers)
    .getAllByRole("link")
    .map((a) => a.textContent);
  expect(names).toEqual(["sales/weekly", "sales/overview"]);

  const created = section.querySelector('[data-model-review="sales/weekly"]') as HTMLElement;
  expect(created.textContent).toContain("New");
  expect(created.textContent).toContain("empty until its first run");

  const touched = section.querySelector('[data-model-review="sales/top"]') as HTMLElement;
  expect(touched.textContent).toContain("The model is the same; a table it reads changed.");
  // A rebuild is said once, by the preview's own line.
  expect(section.textContent).toContain(
    "Rebuilt from scratch. A replace model writes every row again at its next run.",
  );
  expect(touched.textContent).not.toContain("A replace model writes");
});

test("a model whose rows the new SQL did not make offers a full refresh, linked to its Run menu (#528)", () => {
  const orders: ModelReview = {
    path: "sales/orders",
    change: "updated",
    writeMode: "merge",
    mergeKey: ["order_id"],
    changed: ["SQL", "which rows it reads"],
    rows: 40,
    fromScratch: false,
    why: "It carries on: the 40 rows it holds are kept, and its next run merges into them on `order_id`.",
    table: [
      "It now reads only new rows, by `changed_at`: its next run reads from the highest `changed_at` its table holds, less 1 day, to when it starts.",
    ],
    warnings: [
      "`sales/orders` now reads only new rows, and its SQL changes: the 40 rows it holds were made by the old SQL.",
    ],
    fullRefresh: true,
    readers: [],
  };
  const { container } = show(<ModelReviewList models={[orders, weekly]} link={link} />);
  const offered = container.querySelectorAll("[data-full-refresh-offered]");
  expect(offered).toHaveLength(1);
  expect(offered[0]?.textContent).toContain("After the deploy, run a full refresh");
  expect(
    within(offered[0] as HTMLElement)
      .getByRole("link")
      .getAttribute("href"),
  ).toBe(`${link}/pipelines/p/sales?model=sales%2Forders`);
  expect(container.textContent).toContain("It now reads only new rows, by changed_at");
});

test("nothing is drawn when no model changes", () => {
  const { container } = show(<ModelReviewList models={[]} link={link} />);
  expect(container.textContent).toBe("");
});

test("a model refused at deploy is named, with its words as code and a way to its editor", () => {
  show(
    <RefusalList
      link={link}
      errors={[
        {
          path: "sales/daily",
          message: "repeats one value of its new merge key: n 2 is in 2 rows.",
          model: "sales/daily",
        },
        {
          path: "sales/daily, line 1",
          message: "A model's SQL reads `ordrs`. Did you mean `orders`?",
          model: "sales/daily",
        },
      ]}
    />,
  );
  expect(screen.getAllByRole("link", { name: "Open the model" })).toHaveLength(2);
  expect(document.body.textContent).not.toContain("`");
});

let preview: object;
beforeEach(() => {
  preview = {
    possible: true,
    refusal: null,
    summary: {
      created: 1,
      updated: 1,
      deleted: 0,
      data: ["Table sales/weekly created."],
      changes: [],
      models: [daily, weekly],
    },
  };
});

test("the release screen's review shows it beside what the deploy does", async () => {
  vi.stubGlobal("fetch", async (address: string) => {
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (address.endsWith("/changes/preview")) return json(preview);
    if (address.endsWith("/drafts")) {
      return json({
        items: [
          {
            path: "sales/daily",
            kind: "model",
            change: "update",
            deleted: false,
            updatedAt: new Date().toISOString(),
            about: ["Changes its SQL and merge key."],
          },
        ],
      });
    }
    return json({ items: [] });
  });
  show(
    <Release
      base="/tenants/t1"
      root="/tenants/t1/workspaces/w1"
      link={link}
      workspace={{ id: "w1", name: "Dev", type: "dev", linkedWorkspaceId: null }}
      step="review"
      reload={() => {}}
    />,
  );
  const section = await screen.findByRole("region", { name: "Models and their tables" });
  expect(section.textContent).toContain("Check before deploying");
  expect(section.textContent).toContain("This deploy changes 2 tables");
});

test("only what is not set up is said to be, and any other warning says its own words alone", async () => {
  preview = {
    possible: true,
    refusal: null,
    summary: {
      created: 1,
      updated: 0,
      deleted: 0,
      data: [],
      changes: [],
      warnings: [
        {
          path: "/connections/mail",
          message: 'the connection "mail" is not set up in this workspace',
          notSetUp: true,
        },
        { path: "handbook/index", message: "handbook/index says its order. Move it." },
        { path: "handbook/index", message: "handbook/index says its icon. Move it." },
      ],
    },
  };
  vi.stubGlobal("fetch", async (address: string) => {
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (address.endsWith("/changes/preview")) return json(preview);
    if (address.endsWith("/drafts")) {
      return json({
        items: [
          {
            path: "sales/daily",
            kind: "model",
            change: "update",
            deleted: false,
            updatedAt: new Date().toISOString(),
            about: ["Changes its SQL and merge key."],
          },
        ],
      });
    }
    return json({ items: [] });
  });
  show(
    <Release
      base="/tenants/t1"
      root="/tenants/t1/workspaces/w1"
      link={link}
      workspace={{ id: "w1", name: "Dev", type: "dev", linkedWorkspaceId: null }}
      step="review"
      reload={() => {}}
    />,
  );
  const box = async (title: RegExp) =>
    (await screen.findByText(title)).closest("div") as HTMLElement;
  const missing = await box(/Not set up here/);
  expect(
    within(missing)
      .getAllByRole("listitem")
      .map((one) => one.textContent),
  ).toEqual([
    'the connection "mail" is not set up in this workspace. A run that reaches it fails until it is set up.',
  ]);
  const rest = await box(/Check these/);
  expect(
    within(rest)
      .getAllByRole("listitem")
      .map((one) => one.textContent),
  ).toEqual(["handbook/index says its order. Move it.", "handbook/index says its icon. Move it."]);
});

test("a folder deleted with everything in it is one group, and one Delete N drafts takes it back (#766)", async () => {
  const sent: { address: string; body: unknown }[] = [];
  const deletion = (path: string, kind: string) => ({
    path,
    kind,
    change: "delete",
    deleted: true,
    updatedAt: new Date().toISOString(),
  });
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (init?.method === "POST") {
      sent.push({ address, body: JSON.parse(String(init.body)) });
      return json({ done: 3, failed: [] });
    }
    if (address.endsWith("/changes/preview")) return json({ possible: true, refusal: null });
    if (address.endsWith("/drafts")) {
      return json({
        items: [
          deletion("inventory/reorder", "flow"),
          deletion("inventory/low", "event"),
          deletion("inventory/folder", "folder"),
          deletion("billing/send", "script"),
        ],
      });
    }
    // As deployed there is a folder inventory; as the drafts will make it, there is none.
    if (address.endsWith("/folders"))
      return json({ items: [{ path: "inventory" }, { path: "billing" }] });
    if (address.endsWith("/folders?drafts=true")) return json({ items: [{ path: "billing" }] });
    return json({ items: [] });
  });
  show(
    <Release
      base="/tenants/t1"
      root="/tenants/t1/workspaces/w1"
      link={link}
      workspace={{ id: "w1", name: "Dev", type: "dev", linkedWorkspaceId: null }}
      step="review"
      reload={() => {}}
    />,
  );
  const group = await screen.findByTestId("deleted-folder");
  expect(group.textContent).toContain("Deleted folder");
  expect(group.textContent).toContain("inventory");
  expect(group.textContent).toContain("3 resources");
  expect(group.textContent).not.toContain("billing/send");
  within(group).getByRole("button", { name: "Delete 3 drafts" }).click();
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Each resource stays as it is deployed.");
  within(dialog).getByRole("button", { name: "Delete 3 drafts" }).click();
  await vi.waitFor(() =>
    expect(sent).toContainEqual({
      address: "/api/v1/tenants/t1/workspaces/w1/drafts/batch-discard",
      body: { paths: ["inventory/reorder", "inventory/low", "inventory/folder"] },
    }),
  );
});

test("a move's draft of code the repository defines says whether it moves or keeps its path, as the move's review does (#830)", async () => {
  const draft = (path: string, kind: string, renamedFrom?: string) => ({
    path,
    kind,
    change: renamedFrom ? "rename" : "update",
    ...(renamedFrom ? { renamedFrom } : {}),
    keptInRepository: true,
    deleted: false,
    updatedAt: new Date().toISOString(),
  });
  vi.stubGlobal("fetch", async (address: string) => {
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (address.endsWith("/changes/preview")) return json({ possible: true, refusal: null });
    if (address.endsWith("/drafts")) {
      return json({
        items: [
          draft("stock/check", "script", "inventory/check"),
          draft("stock/quote", "script", "inventory/quote"),
          draft("screens/operations", "interface"),
        ],
      });
    }
    return json({ items: [] });
  });
  show(
    <Release
      base="/tenants/t1"
      root="/tenants/t1/workspaces/w1"
      link={link}
      workspace={{ id: "w1", name: "Dev", type: "dev", linkedWorkspaceId: null }}
      step="review"
      reload={() => {}}
    />,
  );
  const said = async (path: string) => {
    const box = await screen.findByRole("checkbox", { name: `Select ${path}` });
    let row: HTMLElement | null = box;
    while (row && !row.querySelector("[data-kept-in-repository]")) row = row.parentElement;
    return row?.querySelector("[data-kept-in-repository]")?.textContent ?? "";
  };
  expect(await said("stock/check")).toBe(repositoryMoveWords("script", true));
  expect(await said("stock/check")).toContain("It moves with its folder");
  // Outside the folder: it keeps its path, and only the paths it names change.
  const outside = await said("screens/operations");
  expect(outside).toBe(repositoryMoveWords("interface", false));
  expect(outside).not.toContain("moves with");
  expect(outside).toContain("It keeps its path");
  // The move's review says the same of it, by the same rule.
  cleanup();
  const review = {
    from: "inventory",
    to: "stock",
    moves: [
      {
        kind: "script",
        key: "inventory/check",
        path: "inventory/check",
        to: "stock/check",
        title: null,
        ownership: "code" as const,
        file: "src/scripts.ts",
        places: [],
      },
    ],
    kinds: { script: 1 },
    rewrites: [
      {
        kind: "interface",
        path: "screens/operations",
        title: null,
        ownership: "code" as const,
        file: "src/operations.ts",
        places: [{ where: "/pages/4", from: "inventory/reorder", to: "stock/reorder" }],
      },
      {
        kind: "binding",
        path: "access/agent-reorder",
        title: null,
        ownership: "ui" as const,
        file: null,
        places: [{ where: "/resource", from: "inventory/reorder", to: "stock/reorder" }],
      },
    ],
    code: [
      {
        kind: "script",
        path: "inventory/check",
        to: "stock/check",
        key: "inventory/check",
        file: "src/scripts.ts",
        code: true,
        moveTo: null,
        write: 'path: "stock/check", key: "inventory/check"',
      },
    ],
    lines: [],
    moreLines: 0,
    beside: [],
    blocked: [],
    changes: 3,
    limit: 500,
    problem: null,
  };
  show(<MoveReviewList review={review} />);
  const list = screen.getByTestId("move-review");
  expect(list.textContent).toContain(repositoryMoveWords(1, true));
  expect(list.querySelector("[data-code-rewrites]")?.textContent).toBe(
    repositoryMoveWords(1, false),
  );
  expect(repositoryMoveWords(1, false)).toContain("outside this folder");
  expect(repositoryMoveWords(2, false)).toContain("They keep their paths");
});
