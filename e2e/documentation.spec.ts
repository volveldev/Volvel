import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { bundleDigest } from "../packages/manifest/src/digest.ts";
import { signInAs } from "./as.ts";
import { type Browser, CODE_EDITOR, expect, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * Documentation (phase 20), walked in a browser: help beside every screen,
 * what a column is for on its heading, a page written and deployed from the
 * console, and a docs app read by someone who is not signed in, with scripts
 * and without.
 *
 * Pictures of each step are written to `e2e/results/documentation/`, to be
 * looked at. They are not compared with reviewed ones.
 */

const stamp = Date.now().toString(36);
const SHOTS = new URL("./results/documentation/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: `${SHOTS}${name}.png`, fullPage, animations: "disabled" });

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
const call = (page: Page, method: string, path: string, body?: unknown): Promise<any> =>
  page.evaluate(
    async ([method, path, body]) => {
      // A draft save names the draft it saw: its revision now, or none when there is none.
      if (
        method === "PUT" &&
        String(path).includes("/drafts/") &&
        body &&
        typeof body === "object" &&
        !("revision" in body) &&
        !("create" in body)
      ) {
        const seen = await fetch(`/api/v1${path}`);
        if (seen.ok) body = { ...body, revision: (await seen.json()).revision };
      }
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

const text = (frontmatter: string, body: string) => `---\n${frontmatter}\n---\n\n${body}`;

/** Each folder's file, folder.yaml: its title and the order of what is in it (decision 0031). */
const FOLDERS: Record<string, { title: string; body: Record<string, unknown> }> = {
  handbook: { title: "Shop handbook", body: { order: ["support"] } },
  "handbook/support": { title: "Customer support", body: { order: ["refunds", "returns"] } },
};

const PAGES: Record<string, string> = {
  "handbook/index": text(
    "title: Shop handbook\ndescription: How the shop runs, for everyone who works in it.",
    "Start with [refunds](support/refunds), or read [what we call things](support/refunds#words).\n",
  ),
  // A folder's own page with nothing at its top: it takes its folder's title from folder.yaml.
  "handbook/support/index": "What we do when a customer writes in.\n",
  "handbook/support/refunds": text(
    [
      "title: Refund an order",
      "description: Full and partial refunds, and who may give them.",
      "topic: support-refunds",
      "about:",
      "  - table: orders",
      "extends: [data-tables]",
      "terms:",
      "  - id: rma",
      "    term: RMA",
      "    aliases: [return authorisation]",
      "    short: A return authorisation, issued before a refund.",
    ].join("\n"),
    [
      "# Before you start",
      "",
      "Ask for the :term[RMA]{id=rma} first. The :term[status]{table=orders column=status} column says where the order is.",
      "",
      ":::alert[Mind the limit]{type=warning}",
      "A refund over 500 needs a second person.",
      ":::",
      "",
      ":::tabs",
      "::::tab{label=Card}",
      "Refund to the card it was paid with.",
      "::::",
      "::::tab{label=Cash}",
      "Refund at the till, and keep the receipt.",
      "::::",
      ":::",
      "",
      "## Words",
      "",
      "| Word | Means |",
      "| --- | --- |",
      "| RMA | A return authorisation |",
      "",
      "See [returns](returns).",
    ].join("\n"),
  ),
  "handbook/support/returns": text("title: Returns", "Parcels come back on Tuesdays.\n"),
};

interface Setup {
  tenant: string;
  slug: string;
  dev: string;
}

async function signedIn(browser: Browser, width = 1440, height = 900): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  await signInAs(page, "operator");
  return page;
}

let made: Setup;

test.describe.configure({ mode: "serial" });

test("a workspace is given a table that says what its columns hold, and a handbook about it @docs", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const page = await signedIn(browser);
  const slug = `docs-${stamp}`;
  const tenant = await call(page, "POST", "/tenants", { slug, name: "Docs", addCreator: true });
  const dev = await call(page, "POST", `/tenants/${tenant.id}/workspaces`, {
    slug: "dev",
    name: "Dev",
    type: "dev",
  });
  const W = `/tenants/${tenant.id}/workspaces/${dev.id}`;
  await call(page, "PUT", `${W}/drafts/orders`, {
    kind: "table",
    schemaVersion: 1,
    body: {
      description: "What customers bought.",
      columns: {
        number: { type: "text", required: true, description: "The number printed on the order." },
        status: { type: "text", description: "Where the order is in its life." },
        total: { type: "number" },
      },
    },
  });
  for (const [path, source] of Object.entries(PAGES)) {
    await call(page, "PUT", `${W}/drafts/${path}`, {
      kind: "doc",
      schemaVersion: 1,
      body: { source },
    });
  }
  for (const [folder, file] of Object.entries(FOLDERS)) {
    await call(page, "PUT", `${W}/drafts/${folder}/folder`, {
      kind: "folder",
      schemaVersion: 1,
      ...file,
    });
  }
  await call(page, "PUT", `${W}/drafts/help`, {
    kind: "app",
    schemaVersion: 1,
    body: { title: "Shop handbook", docs: "handbook" },
  });
  const deployed = await call(page, "POST", `${W}/changes/deploy`, {});
  expect(deployed.applied.length).toBeGreaterThanOrEqual(6);
  // Open to anyone: bound once the app is there to bind at.
  await call(page, "PUT", `${W}/drafts/bindings/help`, {
    kind: "binding",
    schemaVersion: 1,
    body: { role: "portal_user", principal: { type: "anonymous" }, resource: "help" },
  });
  await call(page, "POST", `${W}/changes/deploy`, {});
  await call(page, "POST", `${W}/rows/orders`, {
    rows: [
      { number: "A-1", status: "open", total: 40 },
      { number: "A-2", status: "refunded", total: 12 },
    ],
  });
  made = { tenant: tenant.id, slug, dev: dev.id };
  await page.context().close();
});

test("a screen has help beside it on F1, with the team's own notes, and nothing is fetched from outside @docs", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const page = await signedIn(browser);
  const outside: string[] = [];
  page.on("request", (request) => {
    const host = new URL(request.url()).hostname;
    if (host !== "localhost" && host !== "127.0.0.1") outside.push(request.url());
  });
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));

  await page.goto(`/t/${made.tenant}/workspaces/${made.dev}/tables/orders`);
  const grid = page.getByRole("grid", { name: "Rows of orders" });
  await expect(grid.getByText("A-2", { exact: true })).toBeVisible({ timeout: 30_000 });

  // What a column holds is behind its heading.
  await grid.getByRole("button", { name: "About status" }).click();
  await expect(page.getByText("Where the order is in its life.")).toBeVisible();
  await shot(page, "01-column-description");
  await page.keyboard.press("Escape");
  // The pages that document the table are listed on its screen.
  await expect(
    page
      .getByRole("region", { name: "Documentation" })
      .getByRole("link", { name: /Refund an order/ }),
  ).toBeVisible();

  // Help, from the keyboard.
  await page.keyboard.press("F1");
  const help = page.getByRole("complementary", { name: "Help" });
  await expect(help.getByRole("heading", { name: "Tables", exact: true })).toBeVisible();
  await expect(help).toHaveAttribute("data-help-panel", "docked");
  await expect(help.getByText(/A table holds rows the workspace owns/)).toBeVisible();
  const team = help.getByRole("region", { name: "From your team" });
  await expect(team.getByRole("link", { name: /Refund an order/ })).toBeVisible();
  // The work is still there beside it, and in use.
  await expect(grid).toBeVisible();
  await shot(page, "02-help-docked");
  await expectNoAxeViolations(page, "a table with the help beside it");

  // It is searched, and a result opens inside it.
  await help.getByRole("searchbox", { name: "Search the help" }).fill("approval");
  await help
    .getByRole("list", { name: "Pages found" })
    .getByRole("button", { name: /^Approvals Console ›/ })
    .click();
  await expect(help.getByRole("heading", { name: /Approvals/ })).toBeVisible();
  await help.getByRole("button", { name: "Back to the help for this page" }).click();
  await expect(help.getByRole("heading", { name: "Tables", exact: true })).toBeVisible();

  // It follows to another screen, even across a page load, as the tab keeps it (#386), at the
  // width it was left at. Escape closes it from inside, and F1 opens it again.
  const edge = page.getByRole("separator", { name: "Resize the panel" });
  await edge.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(edge).toHaveAttribute("aria-valuenow", "452");
  await page.goto(`/t/${made.tenant}/workspaces/${made.dev}/runs`);
  await expect(help.getByRole("heading", { name: "Runs", exact: true })).toBeVisible();
  await expect(edge).toHaveAttribute("aria-valuenow", "452");
  await help.getByRole("heading", { name: "Runs", exact: true }).press("Escape");
  await expect(help).toHaveCount(0);
  await page.locator("#main").focus();
  await page.keyboard.press("F1");
  await expect(help.getByRole("heading", { name: "Runs", exact: true })).toBeVisible();
  await help.getByRole("heading", { name: "Runs", exact: true }).press("Escape");
  await expect(help).toHaveCount(0);

  // Narrower, it lies over the edge. On a phone it takes the screen.
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.getByRole("button", { name: "Help for this page" }).click();
  await expect(help).toHaveAttribute("data-help-panel", "over");
  await shot(page, "03-help-over");
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(help).toHaveAttribute("data-help-panel", "full");
  await expect(help.getByRole("heading", { name: "Runs", exact: true })).toBeVisible();
  await shot(page, "04-help-phone");
  // In the panel's header, beside the tabs when the assistant is there too (#385).
  await page.getByRole("button", { name: "Close help" }).click();

  // The reference is in the help too, written from the code.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/t/${made.tenant}/workspaces/${made.dev}/runs?help=errors%23draft_changed`);
  await expect(help.getByRole("heading", { name: "Error codes" })).toBeVisible();
  await expect(help.getByText(/Nothing was overwritten/)).toBeVisible();
  await expect(page).toHaveURL(/\/runs$/);
  await shot(page, "05-help-reference");

  expect(outside, "requests to somewhere other than the instance").toEqual([]);
  expect(failures, "errors thrown in the page").toEqual([]);
  await page.context().close();
});

test("a page is read, written with a live preview, checked as it is typed, and deployed from the console @docs", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const page = await signedIn(browser, 1500, 950);
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  const W = `/t/${made.tenant}/workspaces/${made.dev}`;

  await page.goto(`${W}/docs`);
  await expect(page.getByRole("heading", { level: 1, name: "Documentation" })).toBeVisible();
  const tree = page.getByRole("tree", { name: "Pages" });
  await tree.getByRole("treeitem", { name: "Refund an order" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Refund an order" })).toBeVisible();
  // A term means what its writer may know: the team's own, and the column's.
  await page.getByRole("button", { name: "RMA", exact: true }).first().click();
  await expect(page.getByText("A return authorisation, issued before a refund.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "status", exact: true }).click();
  await expect(page.getByText("Where the order is in its life.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tab", { name: "Cash" })).toBeVisible();
  await shot(page, "06-docs-reader", true);
  await expectNoAxeViolations(page, "the Documentation section");

  // The editor: Monaco, the page as it is served, and its problems.
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page.locator(CODE_EDITOR).first()).toBeVisible({ timeout: 30_000 });
  const preview = page.getByRole("region", { name: "The page as it will be served" });
  await expect(preview.getByRole("heading", { name: "Refund an order" })).toBeVisible();
  await expect(preview.locator(".vd-alert-warning")).toContainText("A refund over 500");
  await expect(page.getByText("This page would deploy as it is.")).toBeVisible();
  await shot(page, "07-editor");

  // Typed at the end: a link that leads nowhere. It is said at once, on its line.
  await page
    .locator(".monaco-editor textarea, .monaco-editor .native-edit-context")
    .first()
    .focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n\nAnd [a page that is not there](nowhere).\n");
  const problems = page.getByRole("region", { name: "Problems" });
  await expect(problems.getByText("1 problem")).toBeVisible();
  await expect(problems.getByRole("button")).toContainText('The link to "nowhere" leads nowhere');
  // Undo takes it back, a step at a time as Monaco keeps them, and Redo makes it again.
  const fine = page.getByText("This page would deploy as it is.");
  for (let step = 0; step < 20 && (await fine.count()) === 0; step++) {
    await page.getByRole("button", { name: /^Undo/ }).click();
  }
  await expect(fine).toBeVisible();
  for (let step = 0; step < 20 && (await problems.getByText("1 problem").count()) === 0; step++) {
    await page.getByRole("button", { name: /^Redo/ }).click();
  }
  await expect(problems.getByText("1 problem")).toBeVisible();
  await expect(page.locator(".monaco-editor .squiggly-error").first()).toBeVisible();
  await expect(preview.getByText("And a page that is not there.")).toBeVisible();
  await shot(page, "08-editor-problem");

  // Mended, saved with the keyboard, and deployed by name.
  // Undone, back to the page as it was opened, however the editor closed the brackets.
  for (let i = 0; i < 60; i++) await page.keyboard.press("Control+z");
  await expect(page.getByText("This page would deploy as it is.")).toBeVisible();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n\nExchanges are the same, the other way round.\n");
  await expect(page.getByText("This page would deploy as it is.")).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(page.getByText(/Saved as a draft/)).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("Draft · not deployed").first()).toBeVisible();
  // Before it is deployed its writers see it in the app itself, at an address nobody else reaches.
  const previewAt = await page
    .getByRole("link", { name: "Preview with drafts" })
    .getAttribute("href");
  expect(previewAt).toContain("/help/_draft/support/refunds");
  const preview2 = await page.context().newPage();
  await preview2.goto(previewAt as string);
  await expect(preview2.getByRole("status")).toContainText(
    "A preview, with the workspace's drafts.",
  );
  await expect(preview2.getByText("Exchanges are the same, the other way round.")).toBeVisible();
  await shot(preview2, "08b-draft-preview", true);
  await preview2.close();
  const stranger = await (await browser.newContext()).newPage();
  expect((await stranger.goto(previewAt as string))?.status()).toBe(404);
  // What is deployed does not have the change yet.
  await stranger.goto((previewAt as string).replace("/_draft/", "/"));
  await expect(stranger.getByRole("heading", { level: 1, name: "Refund an order" })).toBeVisible();
  await expect(stranger.getByText("Exchanges are the same")).toHaveCount(0);
  await stranger.context().close();

  // And beside what is deployed, in the editor.
  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page.locator(CODE_EDITOR).first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Compare with deployed" }).click();
  await expect(page.getByRole("region", { name: "What changes" })).toContainText(
    "Exchanges are the same, the other way round.",
  );
  await shot(page, "08c-compare", true);
  await page.getByRole("button", { name: "Done" }).click();

  await page.getByRole("button", { name: "Deploy 1 change" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Deploy" }).click();
  await expect(page.getByText("The documentation is deployed.")).toBeVisible();
  await expect(page.getByText("Draft · not deployed")).toHaveCount(0);

  // Roles: what a permission allows is behind one control, not a browser's own tooltip.
  await page.goto(`/t/${made.tenant}/roles`);
  await page
    .getByRole("button", { name: /New role|Create role|Add role/ })
    .first()
    .click();
  await page.getByRole("button", { name: "What Documentation allows" }).click();
  await expect(page.getByText(/Write and change pages of documentation/)).toBeVisible();
  await shot(page, "09-roles-toggletip");
  await page.keyboard.press("Escape");

  expect(failures, "errors thrown in the page").toEqual([]);
  await page.context().close();
});

test("the docs app is read by someone who is not signed in, with scripts and without @docs", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const address = `/apps/${made.slug}/dev/help/`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => {
    // A policy that refused something says so on the console.
    if (message.type() === "error") failures.push(message.text());
  });

  await page.goto(address);
  await expect(page.getByRole("heading", { level: 1, name: "Shop handbook" })).toBeVisible();
  await page.getByRole("link", { name: "refunds", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${address}support/refunds$`));
  await expect(page.getByRole("heading", { level: 1, name: "Refund an order" })).toBeVisible();
  // What was edited in the console is what is served.
  await expect(page.getByText("Exchanges are the same, the other way round.")).toBeVisible();
  // With the script, tabs are tabs, and a term opens when it is pressed.
  await expect(page.getByRole("tab", { name: "Card" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Cash" }).click();
  await expect(page.getByText("Refund at the till, and keep the receipt.")).toBeVisible();
  await expect(page.getByText("Refund to the card it was paid with.")).toBeHidden();
  await page.getByRole("button", { name: "RMA", exact: true }).click();
  await expect(
    page.getByRole("tooltip").filter({ hasText: "A return authorisation" }),
  ).toBeVisible();
  await shot(page, "10-docs-app", true);
  await expectNoAxeViolations(page, "a page of the docs app");
  await page.keyboard.press("Escape");

  // The column's meaning is not told to someone who may not read the table.
  await expect(page.getByText("Where the order is in its life.")).toHaveCount(0);

  // Search answers as it is typed, in a dialog, with the section where the words are.
  await page.keyboard.press("Control+k");
  const finder = page.getByRole("dialog", { name: "Search" });
  await finder.getByRole("combobox", { name: "Search" }).fill("tuesdays");
  await expect(finder.getByRole("option", { name: /Returns/ }).first()).toBeVisible();
  await shot(page, "11-docs-search");
  await page.keyboard.press("Escape");
  // Without the dialog, search is a form, and its answer a page.
  await page.goto(`${address}_search?q=tuesdays`);
  await expect(page.getByRole("link", { name: "Returns" }).last()).toBeVisible();

  // On a phone the navigation folds and the page still reads.
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto(`${address}support/refunds`);
  await expect(page.getByRole("heading", { level: 1, name: "Refund an order" })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, "the page scrolls sideways on a phone").toBeLessThanOrEqual(1);
  await shot(page, "12-docs-phone", true);
  // The navigation sheet is walked by keyboard: it takes focus, the page behind is out of reach,
  // and Escape gives focus back to the button that opened it.
  const menu = page.getByRole("link", { name: "Open the navigation" });
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("link", { name: "Close the navigation" })).toBeFocused();
  await expect(page.locator(".page")).toHaveAttribute("inert", "");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const inside = await page.evaluate(() => document.activeElement?.closest(".side") !== null);
  expect(inside, "Tab leaves the navigation sheet for the page behind it").toBe(true);
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await expect(page.locator(".page")).not.toHaveAttribute("inert", "");
  expect(failures, "errors on the served pages").toEqual([]);
  // A search the site does not answer says so, and offers the full results. The refused
  // request is itself an error on the console, so it is looked for after the check above.
  await page.route("**/_search.json*", (route) => route.abort());
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog", { name: "Search" }).getByRole("combobox").fill("refund");
  await expect(page.getByText("The search did not answer.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the full results" })).toBeVisible();
  await expectNoAxeViolations(page, "the served search");
  await page.keyboard.press("Escape");
  await page.unroute("**/_search.json*");
  await context.close();

  // With scripts off everything is still there: tabs as sections, and a term on focus.
  const plain = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    javaScriptEnabled: false,
  });
  const still = await plain.newPage();
  await still.goto(`${address}support/refunds`);
  await expect(still.getByRole("heading", { level: 1, name: "Refund an order" })).toBeVisible();
  await expect(still.getByText("Refund to the card it was paid with.")).toBeVisible();
  await expect(still.getByText("Refund at the till, and keep the receipt.")).toBeVisible();
  await still.getByRole("button", { name: "RMA", exact: true }).focus();
  await expect(
    still.getByRole("tooltip").filter({ hasText: "A return authorisation" }),
  ).toBeVisible();
  await still.getByRole("link", { name: "returns", exact: true }).click();
  await expect(still.getByRole("heading", { level: 1, name: "Returns" })).toBeVisible();
  await shot(still, "13-docs-no-script", true);
  await plain.close();
});

/** A picture of one color, `width` by `height`, as PNG: big enough to be fitted to the window. */
function picture(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  const rows = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("a picture of a docs app opens centered and whole each time, and a scroll does not move it (#792) @docs", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  // Pictures are files of a repository: a workspace of its own is given them as a deploy is.
  const owner = await signedIn(browser);
  const space = await call(owner, "POST", `/tenants/${made.tenant}/workspaces`, {
    slug: "pictures",
    name: "Pictures",
    type: "dev",
  });
  const W = `/tenants/${made.tenant}/workspaces/${space.id}`;
  const files = [
    { path: "img/one.png", bytes: picture(1600, 1000, [40, 90, 160]) },
    { path: "img/two.png", bytes: picture(1200, 900, [160, 90, 40]) },
  ].map((one) => ({ ...one, sha256: createHash("sha256").update(one.bytes).digest("hex") }));
  for (const file of files) {
    await owner.evaluate(
      async ([path, data]) => {
        const bytes = Uint8Array.from(atob(data), (one) => one.charCodeAt(0));
        const answer = await fetch(`/api/v1${path}`, {
          method: "PUT",
          headers: { "content-type": "image/png" },
          body: bytes,
        });
        if (answer.status >= 300)
          throw new Error(`${path}: ${answer.status} ${await answer.text()}`);
      },
      [`${W}/bundle-assets/${file.sha256}`, file.bytes.toString("base64")] as const,
    );
  }
  const words = Array.from(
    { length: 30 },
    (_, n) => `Line ${n + 1} of the words between the pictures.`,
  ).join("\n\n");
  const manifests = [
    { kind: "app", path: "help", body: { title: "Pictures", docs: "handbook" } },
    {
      kind: "binding",
      path: "bindings/help",
      body: { role: "portal_user", principal: { type: "anonymous" }, resource: "help" },
    },
    {
      kind: "doc",
      path: "handbook/index",
      body: {
        source: `---\ntitle: Pictures\n---\n\n${words}\n\n![The first picture](img/one.png)\n\n${words}\n\n![The second picture](img/two.png)\n\n${words}\n`,
      },
    },
  ].map((one) => ({ ...one, schemaVersion: 1, ownership: "code" }));
  const unsigned = {
    formatVersion: 4 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests,
    code: "export {};",
    assets: files.map((one) => ({
      app: "help",
      path: one.path,
      sha256: one.sha256,
      size: one.bytes.length,
      contentType: "image/png",
    })),
  };
  // The bundle as the CLI would send it.
  const stored = await call(owner, "POST", `${W}/bundles`, {
    ...unsigned,
    digest: bundleDigest(unsigned as unknown as Parameters<typeof bundleDigest>[0]),
  });
  await call(owner, "POST", `${W}/deployments`, { bundleId: stored.id });
  await owner.context().close();

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await page.goto(`/apps/${made.slug}/pictures/help/`);
  const first = page.getByRole("button", { name: "The first picture" });
  const second = page.getByRole("button", { name: "The second picture" });
  const dialog = page.getByRole("dialog", { name: "The first picture" });

  /** The larger picture, once its motion has ended: whole in the window, centered, and closable. */
  const whole = async (name: string) => {
    const shown = page.getByRole("dialog", { name });
    await expect(shown).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.getAnimations().length), {
        message: "a motion is still on the page",
      })
      .toBe(0);
    const box = await page.evaluate(() => {
      const big = document.querySelector(".vd-lightbox-img") as HTMLElement;
      const at = big.getBoundingClientRect();
      return {
        left: at.left,
        top: at.top,
        right: at.right,
        bottom: at.bottom,
        width: at.width,
        transform: getComputedStyle(big).transform,
        windowWidth: innerWidth,
        windowHeight: innerHeight,
      };
    });
    expect(box.transform, "the picture keeps a motion's last frame").toBe("none");
    expect(box.width).toBeGreaterThan(400);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(box.windowWidth);
    expect(box.bottom).toBeLessThanOrEqual(box.windowHeight);
    expect(
      Math.abs((box.left + box.right) / 2 - box.windowWidth / 2),
      "centered across",
    ).toBeLessThan(2);
    await expect(shown.getByRole("button", { name: "Close" })).toBeVisible();
    expect(
      await shown
        .getByRole("button", { name: "Close" })
        .evaluate((one) => getComputedStyle(one).opacity),
    ).toBe("1");
    await expect(shown.locator("figcaption")).toHaveText(name);
  };

  await first.scrollIntoViewIfNeeded();
  for (let time = 0; time < 3; time++) {
    if (time === 1) {
      await first.focus();
      await page.keyboard.press("Enter");
    } else await first.click();
    await whole("The first picture");
    // A scroll while it is open moves neither the picture nor the page behind it.
    const before = await page.evaluate(() => scrollY);
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => scrollY)).toBe(before);
    await whole("The first picture");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(first).toBeFocused();
  }
  // After a scroll of the page, another picture, then the first again.
  await page.mouse.wheel(0, 900);
  await second.scrollIntoViewIfNeeded();
  await second.click();
  await whole("The second picture");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(second).toBeFocused();
  await first.scrollIntoViewIfNeeded();
  await first.click();
  await whole("The first picture");
  await page.keyboard.press("Escape");
  await expect(first).toBeFocused();

  // With less motion it opens and closes at once, as many times.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (let time = 0; time < 3; time++) {
    await first.click();
    await whole("The first picture");
    await page.keyboard.press("Escape");
    await expect(first).toBeFocused();
  }
  expect(failures, "errors on the served page").toEqual([]);
  await context.close();
});

test("a picture open in the help panel holds the panel still, and Escape closes only the picture (#804) @docs", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await signedIn(browser);
  // Pictures of the console are taken when a version is released, so a build for tests has none:
  // the help is given one, as a release's build would have it.
  const PICTURE = "e2e-804/dashboard-edit.png";
  await page.route("**/help/manifest.json", async (route) => {
    const manifest = await (await route.fetch()).json();
    manifest.screenshotFiles = {
      ...manifest.screenshotFiles,
      "console/dashboard-edit": { light: PICTURE, dark: PICTURE },
    };
    await route.fulfill({ json: manifest });
  });
  await page.route(`**/help/assets/screenshots/${PICTURE}`, (route) =>
    route.fulfill({ contentType: "image/png", body: picture(1600, 1000, [40, 90, 160]) }),
  );
  await page.goto(
    `/t/${made.tenant}/workspaces/${made.dev}/runs?help=console/how-to/queries/make-and-share-a-dashboard`,
  );
  const help = page.getByRole("complementary", { name: "Help" });
  const small = help.getByRole("button", { name: /^A dashboard in the editor/ });
  await small.scrollIntoViewIfNeeded();
  const scroller = help.locator("[data-slot-scroll=help]");
  /** Where the panel is scrolled to, where the small picture is, and the lock's styles. */
  const where = () =>
    page.evaluate(() => {
      const area = document.querySelector("[data-slot-scroll=help]") as HTMLElement;
      const at = (
        document.querySelector("[data-slot-scroll=help] .vd-zoom") as HTMLElement
      ).getBoundingClientRect();
      return {
        top: area.scrollTop,
        left: at.left,
        width: at.width,
        page: document.documentElement.style.overflow,
        panel: area.style.overflow,
      };
    });
  expect(await scroller.evaluate((one) => one.scrollHeight > one.clientHeight)).toBe(true);
  const before = await where();
  expect(before).toMatchObject({ page: "", panel: "" });
  const dialog = page.getByRole("dialog", { name: /^A dashboard in the editor/ });

  for (const how of ["Enter", "click", "Space"]) {
    if (how === "click") await small.click();
    else {
      await small.focus();
      await page.keyboard.press(how);
    }
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    const held = await where();
    expect(held).toMatchObject({ page: "hidden", panel: "hidden" });
    // Nothing moved sideways when the lock came on.
    expect([held.left, held.width]).toEqual([before.left, before.width]);
    // The wheel and the keys move neither the panel nor the page.
    const box = await scroller.boundingBox();
    if (!box) throw new Error("the help panel's page has no box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 800);
    await page.keyboard.press("PageDown");
    await page.keyboard.press("End");
    await page.waitForTimeout(300);
    expect((await where()).top).toBe(before.top);
    await expect(dialog).toBeVisible();
    if (how === "Enter") await page.keyboard.press("Escape");
    else if (how === "Space") await dialog.getByRole("button", { name: "Close" }).press("Enter");
    else await page.mouse.click(4, box.y + box.height - 4);
    await expect(dialog).toBeHidden();
    // Escape closed the picture, not the help around it; focus is back on the small picture.
    await expect(help).toBeVisible();
    await expect(small).toBeFocused();
    expect(await where()).toEqual(before);
  }

  // With less motion it holds and lets go the same.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await small.click();
  await expect(dialog).toBeVisible();
  expect(await where()).toMatchObject({ page: "hidden", panel: "hidden" });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await where()).toEqual(before);

  // The help closed while the picture is open (F1) lets the page go too.
  await small.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("F1");
  await expect(help).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("");
  await page.context().close();
});

test("a page of an app names its help, and the app shows that page of the handbook @docs", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await signedIn(browser);
  const W = `/tenants/${made.tenant}/workspaces/${made.dev}`;
  await call(page, "PUT", `${W}/drafts/screens/desk`, {
    kind: "interface",
    schemaVersion: 2,
    body: {
      title: "Order desk",
      pages: [
        {
          id: "main",
          title: "Orders",
          help: "support-refunds",
          widgets: [
            {
              id: "list",
              type: "core/table",
              at: { x: 0, y: 0, w: 12, h: 8 },
              data: { rows: { source: { visual: { table: "orders" } } } },
              config: { columns: [{ column: "number" }, { column: "status" }] },
            },
          ],
        },
      ],
    },
  });
  await call(page, "PUT", `${W}/drafts/desk`, {
    kind: "app",
    schemaVersion: 1,
    body: { title: "Order desk", interface: "screens/desk" },
  });
  await call(page, "POST", `${W}/changes/deploy`, {});

  await page.goto(`/apps/${made.slug}/dev/desk/`);
  const table = page.getByRole("table").or(page.getByRole("grid")).first();
  await expect(table).toBeVisible({ timeout: 30_000 });
  // What a column holds is behind its heading here too, for someone who may read the rows.
  await page.getByRole("button", { name: /^About Status/i }).click();
  await expect(page.getByText("Where the order is in its life.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Help", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Refund an order" });
  await expect(sheet).toBeVisible();
  await expect(
    sheet.frameLocator("iframe").getByRole("heading", { level: 1, name: "Refund an order" }),
  ).toBeVisible();
  await shot(page, "15-app-help");
  await page.context().close();
});

test("a page is dragged to another folder, its details are a form, and a trigger says what it is for @docs", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await signedIn(browser);
  const W = `/tenants/${made.tenant}/workspaces/${made.dev}`;
  const at = `/t/${made.tenant}/workspaces/${made.dev}`;
  await call(page, "PUT", `${W}/drafts/handbook/questions`, {
    kind: "doc",
    schemaVersion: 1,
    body: { source: text("title: Questions", "What people ask.\n") },
  });

  await page.goto(`${at}/docs/handbook/questions`);
  const tree = page.getByRole("tree", { name: "Pages" });
  const dragged = tree.getByRole("treeitem", { name: /^Questions/ });
  await expect(dragged).toBeVisible({ timeout: 30_000 });
  await dragged.dragTo(tree.getByRole("treeitem", { name: /^Customer support/ }).first());
  await expect(page.getByText("Moved Questions into Customer support.")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${at}/docs/handbook/support/questions$`));
  await expect(page.getByRole("heading", { level: 2, name: "Questions" })).toBeVisible();
  await shot(page, "16-dragged");

  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page.locator(CODE_EDITOR).first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("tab", { name: "Page details" }).click();
  const details = page.getByRole("region", { name: "Page details" });
  await details.getByLabel(/^Description/).fill("What customers ask most.");
  await details.getByRole("button", { name: "Term" }).click();
  await details.getByLabel("Term", { exact: true }).fill("SLA");
  await details.getByLabel("Id", { exact: true }).fill("sla");
  await details.getByLabel("What it means").fill("How fast we answer.");
  // The form wrote the page's own source, and the preview is drawn from that.
  // The page's top is folded as the editor opens: it is opened to be read.
  const folded = page.locator(".monaco-editor .codicon-folding-collapsed").first();
  if (await folded.isVisible()) await folded.click();
  await expect(page.locator(".monaco-editor .view-lines").first()).toContainText(
    "description: What customers ask most.",
  );
  // The preview and the details share one side since phase 21: the preview is its own tab.
  await page.getByRole("tab", { name: "Preview" }).click();
  await expect(page.getByRole("region", { name: "The page as it will be served" })).toContainText(
    "What customers ask most.",
  );
  await expect(page.getByText("This page would deploy as it is.")).toBeVisible();
  await shot(page, "17-page-details", true);
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText(/^Saved as a draft/)).toBeVisible();
  const saved = await call(page, "GET", `${W}/docs/page/handbook/support/questions`);
  expect(saved.source).toContain("description: What customers ask most.\n");
  expect(saved.source).toContain("  - id: sla\n    term: SLA\n    short: How fast we answer.\n");
  expect(saved.source).toContain("What people ask.");

  await page.goto(`${at}/resources/new/trigger`);
  const purpose = page.getByLabel(/^What it is for/);
  await expect(purpose).toBeVisible({ timeout: 30_000 });
  await purpose.fill("Takes feedback from the shop's site.");
  await page.getByRole("button", { name: "About what it is for" }).click();
  await shot(page, "18-trigger-description");
  await page.context().close();
});

test("the kit's new pieces are on the kit sheet, and pass the accessibility check @docs", async ({
  browser,
}) => {
  const page = await signedIn(browser, 1440, 1000);
  await page.goto("/instance/kit");
  const section = page.getByRole("heading", { name: "A page of documentation" });
  await section.scrollIntoViewIfNeeded();
  await expect(page.getByRole("tree", { name: "Example pages" })).toBeVisible();
  await page.getByRole("button", { name: "workspace", exact: true }).click();
  await expect(page.getByText(/A place where a tenant's resources live/)).toBeVisible();
  await shot(page, "14-kit-sheet");
  await page.keyboard.press("Escape");
  await expectNoAxeViolations(page, "the kit sheet");
  await page.context().close();
});
