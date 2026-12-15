import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * Scripts has a search box of its own (#734): `/` puts the cursor in it, a typo still finds the
 * script (#733), the address keeps the search through a reload, a search that finds nothing says
 * so with Clear, and Esc empties the box.
 *
 * A folder is found by its title (#767, decision 0031 section 11): the palette finds it first and
 * opens its folder page, a list finds what is in it, the breadcrumb names it by its title, and a
 * palette search that finds nothing offers the search of All resources.
 */

const stamp = Date.now().toString(36);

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

test("Scripts are found by a search with a typo, kept through a reload, and cleared with Esc @operate", async ({
  browser,
}) => {
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `find-${stamp}`,
    name: "Finding scripts",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  const L = `/t/${tenant.id}/workspaces/${dev.id}`;
  for (const [path, description] of [
    ["reminders/send", "Texts every owner whose pet has a visit tomorrow"],
    ["invoices/export", "Writes the month's invoices to a file"],
  ]) {
    await call(page, "PUT", `${W}/drafts/${path}`, {
      kind: "script",
      schemaVersion: 1,
      create: true,
      body: {
        description,
        input: { type: "object" },
        output: { type: "object" },
        timeoutSeconds: 60,
        retries: { limit: 0, delaySeconds: 0, backoff: false },
        uses: { connections: [], secrets: [], variables: [] },
        source: { language: "typescript", code: "export default async () => ({});\n" },
      },
    });
  }

  await page.goto(`${L}/scripts`);
  const main = page.locator("main");
  // In its folder, a script shows its own name (#858).
  await expect(main.getByRole("link", { name: "send", exact: true })).toBeVisible();
  // `/` puts the cursor in the list's own box, not the palette.
  await page.locator("body").press("/");
  const box = page.getByRole("searchbox", { name: "Find a script" });
  await expect(box).toBeFocused();
  await page.keyboard.type("invoce");
  await expect(main.getByRole("link", { name: "export", exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: "send", exact: true })).toHaveCount(0);
  await expect(main.getByText("1 of 2")).toBeVisible();
  await expect(page).toHaveURL(/[?&]q=invoce/);

  // A reload keeps the search.
  await page.reload();
  await expect(box).toHaveValue("invoce");
  await expect(main.getByRole("link", { name: "export", exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: "send", exact: true })).toHaveCount(0);

  // Nothing found says so, and Clear shows every script.
  await box.fill("zzqq");
  await expect(main.getByText("No scripts match “zzqq”")).toBeVisible();
  await main.getByRole("button", { name: "Clear" }).click();
  await expect(main.getByRole("link", { name: "send", exact: true })).toBeVisible();

  // Esc empties the box.
  await box.fill("reminders");
  await expect(main.getByRole("link", { name: "export", exact: true })).toHaveCount(0);
  await box.press("Escape");
  await expect(box).toHaveValue("");
  await expect(main.getByRole("link", { name: "export", exact: true })).toBeVisible();
});

test("a folder is found by its title in the palette and a list, and named by it in the breadcrumb @operate", async ({
  browser,
}) => {
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `folders-${stamp}`,
    name: "Finding folders",
    addCreator: true,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  const L = `/t/${tenant.id}/workspaces/${dev.id}`;
  // A folder whose title is not its path: "Inventory" is in no path.
  await call(page, "PUT", `${W}/drafts/stockroom/reorder`, {
    kind: "flow",
    schemaVersion: 1,
    create: true,
    body: {
      nodes: {
        start: { type: "trigger", trigger: { type: "manual" } },
        done: { type: "set", values: { ok: "true" } },
      },
      edges: [{ from: "start", to: "done" }],
    },
  });
  await call(page, "PUT", `${W}/drafts/stockroom/folder`, {
    kind: "folder",
    schemaVersion: 1,
    create: true,
    title: "Inventory",
    body: { description: "Stock at each clinic." },
  });
  await call(page, "POST", `${W}/changes/deploy`, {});

  // The palette finds the folder by its title, first, with its path beside it, and opens its page.
  await page.goto(`${L}/flows`);
  const main = page.locator("main");
  await expect(main.getByRole("button", { name: /^Inventory, folder/ })).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Go to" });
  await palette.getByRole("combobox").fill("Inventory");
  const first = palette.getByRole("option").first();
  await expect(first).toContainText("Inventory");
  await expect(first).toContainText("stockroom");
  await expect(first).toContainText("Folder");
  await expect(palette.getByRole("option", { name: /stockroom\/reorder/ })).toContainText(
    "In Inventory",
  );
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${L}/resources/f/stockroom$`));

  // A list finds what is in the folder by the folder's title.
  await page.goto(`${L}/flows`);
  await page.locator("body").press("/");
  await page.keyboard.type("Inventory");
  await expect(main.getByRole("link", { name: "reorder", exact: true })).toHaveAttribute(
    "title",
    "stockroom/reorder",
  );

  // The breadcrumb names the folder by its title, with its path in a tooltip, and leads to the
  // Flows tree opened at it.
  await page.goto(`${L}/flows/stockroom/reorder`);
  const trail = page.getByRole("navigation", { name: "Where you are" });
  const crumb = trail.getByRole("link", { name: "Inventory" });
  await expect(crumb).toHaveAttribute("title", "stockroom");
  await crumb.click();
  await expect(page).toHaveURL(new RegExp(`${L}/flows\\?folder=stockroom$`));

  // Nothing matches: the palette says so and offers the search of All resources.
  await page.keyboard.press("Control+k");
  await palette.getByRole("combobox").fill("zzqqxx");
  await expect(palette.getByText("Nothing matches “zzqqxx”.").first()).toBeVisible();
  await expect(
    palette.getByRole("option", { name: "Search All resources for “zzqqxx”" }),
  ).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${L}/resources\\?q=zzqqxx$`));
});
