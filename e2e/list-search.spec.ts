import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";

/**
 * Scripts has a search box of its own (#734): `/` puts the cursor in it, a typo still finds the
 * script (#733), the address keeps the search through a reload, a search that finds nothing says
 * so with Clear, and Esc empties the box.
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
  await expect(main.getByRole("link", { name: "reminders/send" })).toBeVisible();
  // `/` puts the cursor in the list's own box, not the palette.
  await page.locator("body").press("/");
  const box = page.getByRole("searchbox", { name: "Find a script" });
  await expect(box).toBeFocused();
  await page.keyboard.type("invoce");
  await expect(main.getByRole("link", { name: "invoices/export" })).toBeVisible();
  await expect(main.getByRole("link", { name: "reminders/send" })).toHaveCount(0);
  await expect(main.getByText("1 of 2")).toBeVisible();
  await expect(page).toHaveURL(/[?&]q=invoce/);

  // A reload keeps the search.
  await page.reload();
  await expect(box).toHaveValue("invoce");
  await expect(main.getByRole("link", { name: "invoices/export" })).toBeVisible();
  await expect(main.getByRole("link", { name: "reminders/send" })).toHaveCount(0);

  // Nothing found says so, and Clear shows every script.
  await box.fill("zzqq");
  await expect(main.getByText("No scripts match “zzqq”")).toBeVisible();
  await main.getByRole("button", { name: "Clear" }).click();
  await expect(main.getByRole("link", { name: "reminders/send" })).toBeVisible();

  // Esc empties the box.
  await box.fill("reminders");
  await expect(main.getByRole("link", { name: "invoices/export" })).toHaveCount(0);
  await box.press("Escape");
  await expect(box).toHaveValue("");
  await expect(main.getByRole("link", { name: "invoices/export" })).toBeVisible();
});
