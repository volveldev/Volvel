import { signInAs } from "./as.ts";
import { expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The add-step picker, in a browser: opened from a connection's +, by the key A, and at a phone's
 * width, in both themes. Each way adds the step where the picker said it would go, and one Undo
 * takes it back.
 */

const TENANT_ADMIN = "00000000-0000-7000-8000-000000000002";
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

const flow = {
  description: "Two steps in a row",
  nodes: {
    start: { type: "trigger", trigger: { type: "manual" } },
    quote: { type: "set", values: { total: "1" } },
    route: { type: "set", values: { done: "true" } },
  },
  edges: [
    { from: "start", to: "quote" },
    { from: "quote", to: "route" },
  ],
};

async function setup(browser: import("@playwright/test").Browser, name: string, theme: string) {
  const context = await browser.newContext({
    colorScheme: theme === "dark" ? "dark" : "light",
    viewport: name === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
  await signInAs(page, "operator");
  const tenant = await call(page, "POST", "/tenants", {
    slug: `sp-${name}-${theme}-${stamp}`,
    name: "Step picker",
  });
  await call(page, "POST", `/tenants/${tenant.id}/access-grants`, {
    reason: "The step picker's e2e test",
    roleId: TENANT_ADMIN,
  });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/orders/route`, {
    kind: "flow",
    schemaVersion: 1,
    body: flow,
  });
  await page.goto(`/t/${tenant.id}/workspaces/${dev.id}/flows/edit/orders/route?step=quote`);
  await page.getByRole("button", { name: "Add step" }).waitFor();
  return { page, errors, W };
}

for (const [width, theme] of [
  ["desktop", "light"],
  ["desktop", "dark"],
  ["phone", "light"],
  ["phone", "dark"],
] as const) {
  test(`the step picker adds a step from a +, and from the keyboard, at ${width} width in ${theme} @builder`, async ({
    browser,
  }) => {
    const { page, errors } = await setup(browser, width, theme);
    const picker = page.getByRole("complementary", { name: "Steps to add" });
    const edges = page.locator(".react-flow__edge");
    await expect(edges).toHaveCount(2);

    // From the key A, with quote chosen: the search has the focus and the line names the places.
    await page.getByTestId("flow-canvas").click({ position: { x: 5, y: 5 } });
    await page.locator('.react-flow__node[data-id="quote"]').click();
    await page.keyboard.press("a");
    await expect(picker.getByRole("combobox", { name: "Find a step" })).toBeFocused();
    await expect(picker).toContainText("Goes between quote and route; it gets quote's output.");
    await expect(picker.getByRole("group")).toHaveText([
      /Your scripts/,
      /Built in/,
      /Flow/,
      /Logic/,
    ]);
    await expect(picker.getByRole("group", { name: "Built in" }).getByRole("option")).toHaveText([
      /HTTP request/,
      /Send email/,
      /Read rows/,
      /Write a row/,
      /Publish an event/,
    ]);
    await expectNoAxeViolations(page, "the step picker");
    // Every tile is drawn from tokens: its title is the page's ink on the raised surface.
    const tile = picker.getByRole("option").first();
    const [ink, ground] = await tile.evaluate((one) => {
      const title = one.querySelector("span span");
      return [title ? getComputedStyle(title).color : "", getComputedStyle(one).backgroundColor];
    });
    expect(ink).not.toBe(ground);
    expect(ground).not.toBe("rgba(0, 0, 0, 0)");
    // Esc closes it and gives the focus back to the button that opened it.
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add step" })).toBeFocused();

    // From the keyboard alone: A, type, Enter, and the focus is in the new step's settings.
    await page.keyboard.press("a");
    await page.keyboard.type("approval");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("complementary", { name: "The chosen step" })).toBeVisible();
    await expect(
      page.getByRole("complementary", { name: "The chosen step" }).locator(":focus"),
    ).toHaveCount(1);
    await expect(edges).toHaveCount(3);

    // From a connection's +: the step goes on that connection, both are drawn, and one Undo
    // takes both back.
    await page.getByRole("button", { name: /^Undo/ }).first().click();
    await expect(edges).toHaveCount(2);
    await page.getByRole("button", { name: "Add a step between quote and route" }).click();
    await expect(picker).toContainText("Goes between quote and route");
    await picker.getByRole("option", { name: /^Approval/ }).click();
    await expect(edges).toHaveCount(3);
    await page.getByRole("button", { name: /^Undo/ }).first().click();
    await expect(edges).toHaveCount(2);
    expect(errors).toEqual([]);
  });
}
