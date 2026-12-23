import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/**
 * A screen compared with its reviewed picture. Whatever differs from one run to
 * the next is masked (IDs and other values set in mono) or, when its size
 * changes too, not drawn: times, given one width, and anything a screen marks
 * `data-volatile`, such as the live indicator (`screenshot.css`). A change that is meant is a new picture, made
 * with `pnpm e2e --update-snapshots` and reviewed in the commit that causes it.
 */
export async function snap(page: Page, name: string, options: { fullPage?: boolean } = {}) {
  // Nothing hovered, and the screen's own requests answered.
  const size = page.viewportSize();
  if (size) await page.mouse.move(size.width - 1, size.height - 1);
  await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
  // A page whose theme is pinned is drawn in it before its picture is taken.
  const theme = pinned.get(page);
  if (theme) {
    await expect(page.locator("html"), `${name} is in ${theme}`).toHaveAttribute(
      "data-theme",
      theme,
    );
  }
  await page.waitForTimeout(300);
  // Soft: one run reports every screen that differs, not just the first.
  await expect.soft(page).toHaveScreenshot(`${name}.png`, {
    stylePath: new URL("./screenshot.css", import.meta.url).pathname,
    mask: [page.locator(".font-mono"), page.locator(".tabular-nums")],
    animations: "disabled",
    caret: "hide",
    fullPage: options.fullPage ?? false,
  });
}

type Theme = "light" | "dark";
const pinned = new WeakMap<Page, Theme>();

/**
 * Draws this page in one theme, whatever else runs on the instance (#710). The theme is one of
 * the member's settings, kept on the server: every spec signed in as the same person shares it,
 * so a spec beside this one that chose dark turned this page dark the next time it loaded its
 * settings. Pinned, the page reads this theme in the server's answer, keeps its own choice to
 * itself rather than sending it, and `snap` waits until the page is drawn in it.
 *
 * The page must be on the console already (signed in): the choice is written to its storage, so
 * that the next page load draws in it from the first paint.
 */
export async function pinTheme(page: Page, theme: Theme) {
  if (!pinned.has(page)) {
    await page.route("**/api/v1/me/preferences", async (route) => {
      const choice = pinned.get(page);
      if (route.request().method() !== "GET" || !choice) return route.fallback();
      try {
        const response = await route.fetch();
        if (!response.ok()) return await route.fulfill({ response });
        const body = (await response.json()) as { items: { key: string; value: unknown }[] };
        const items = body.items.filter((item) => item.key !== "theme");
        items.push({ key: "theme", value: choice });
        return await route.fulfill({ response, json: { ...body, items } });
      } catch (error) {
        // The test ended and closed its page while this read was on its way: nobody waits for it.
        if (!/has been (closed|disposed)/.test(String(error))) throw error;
      }
    });
    // Not sent to the member's settings, where it would turn every other spec's pages.
    await page.route("**/api/v1/me/preferences/theme", (route) => route.fulfill({ status: 204 }));
  }
  pinned.set(page, theme);
  await page.evaluate((choice) => {
    localStorage.removeItem("vx-theme");
    localStorage.setItem("vx-pref:theme", JSON.stringify(choice));
  }, theme);
}

/** No serious or critical accessibility violation on the page as it is now. */
export async function expectNoAxeViolations(page: Page, where: string) {
  // A dialog or menu that is closing is still in the page for its transition: let it go first.
  await page
    .waitForFunction(() => !document.querySelector("[data-ending-style]"), undefined, {
      timeout: 3000,
    })
    .catch(() => {});
  const result = await new AxeBuilder({ page })
    // Colour contrast is checked against the tokens by their own test, for both themes.
    .disableRules(["color-contrast"])
    .analyze();
  const serious = result.violations
    .filter((one) => one.impact === "serious" || one.impact === "critical")
    .map(
      (one) =>
        `${one.id}: ${one.help} (${one.nodes
          .map((node) => node.target.join(" "))
          .slice(0, 3)
          .join(" | ")})`,
    );
  expect(serious, `accessibility violations on ${where}`).toEqual([]);
}

/**
 * The lists whose description is shown on a first visit and kept behind help
 * after (phase 16, P4-1), by their help key: the screen's `helpKey`, or its title as `keyOf`
 * makes it (kit/CollectionView.tsx), so the Apps list's is `apps`. A picture is taken with each
 * one read, so it does not depend on which spec opened the list first.
 */
const LISTS = [
  "approvals",
  "end-users",
  "end-user-groups",
  "events",
  "flows",
  "apps",
  "scripts",
  "service-accounts",
  "triggers",
  "access",
  "groups",
  "members",
  "roles",
  "audit-log",
  "all-members",
  "operators",
  "tenants",
  "workspaces",
  "resources",
  "tables",
  "connections",
  "instance-audit-log",
];

/** Marks every list's description read for the signed-in member. */
export async function readEveryList(page: Page) {
  await page.evaluate(async (keys) => {
    for (const key of keys) {
      await fetch(`/api/v1/me/preferences/seen:${key}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: true }),
      });
    }
  }, LISTS);
  // The console keeps the server's settings in this browser as it loads: loaded once more, it
  // has them before the next screen draws.
  const loaded = page.waitForResponse((response) => response.url().endsWith("/me/preferences"));
  await page.reload();
  await loaded;
  await page.waitForTimeout(200);
}
