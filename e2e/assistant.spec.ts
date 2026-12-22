import { queryMssqlDatabase } from "../packages/db/src/testing-sources.ts";
import { asPerson } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { ringClipped } from "./measure.ts";
import { type Browser, expect, type Locator, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The assistant (0.9, #270), walked on Fernhill with the scripted provider, so CI needs no
 * provider's key. The seed (`examples/fernhill/setup/setup.mjs`) turns it on when the instance
 * offers that provider (`ASSISTANT_SCRIPTS_DIR`, as CI's docker run sets), and gives it to Maya,
 * Rowan and Devi; Amara has none of it. What each message is answered with is in
 * `examples/fernhill/setup/assistant-scripts/fernhill.json`, matched on the words sent.
 *
 * A change waits on its card (#269), "A change the assistant asks to make", with **Do it** and
 * **Don't**; once decided the card stays as its record ("Done by you", "You declined", "Declined:
 * you wrote again"), with a link to what was made. What the assistant read is a quiet line that
 * opens, and past chats are under **Chats** in the panel's header.
 */

const TENANT = fernhillTenant();

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
const get = (page: Page, path: string): Promise<any> =>
  page.evaluate(async (path) => {
    const response = await fetch(`/api/v1${path}`);
    return { status: response.status, body: response.ok ? await response.json() : null };
  }, path);

/** A call of the API as the person, which fails on a refusal. */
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

type Where = { tenant: string; api: string; console: string };

/** The sandbox's addresses, and whether the assistant is on there: the spec skips without it. */
async function sandbox(page: Page): Promise<Where> {
  await page.goto("/account/api-keys");
  const tenants = (await get(page, "/tenants")).body;
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === TENANT);
  test.skip(!tenant, `No tenant ${TENANT}: set up the Fernhill example first.`);
  const state = (await get(page, `/tenants/${tenant.id}/assistant`)).body;
  test.skip(
    state?.state !== "ready",
    "The assistant is not on in Fernhill: the instance needs ASSISTANT_SCRIPTS_DIR (see ci.yml).",
  );
  const workspaces = (await get(page, `/tenants/${tenant.id}/workspaces`)).body;
  const ws = workspaces.items.find((one: { slug: string }) => one.slug === "sandbox");
  return {
    tenant: tenant.id,
    api: `/tenants/${tenant.id}/workspaces/${ws.id}`,
    console: `/t/${tenant.id}/workspaces/${ws.id}`,
  };
}

async function as(browser: Browser, who: "maya" | "amara", width = 1440) {
  const context = await asPerson(browser, who, { viewport: { width, height: 900 } });
  const page = await context.newPage();
  return { page, where: await sandbox(page) };
}

const panelOf = (page: Page) => page.getByRole("complementary", { name: "Assistant" });
/** The conversation itself: a reply is also said once whole in a live region beside it. */
const logOf = (panel: Locator) => panel.getByRole("log", { name: "Conversation" });

/**
 * Sends a message from the composer, as a person does, with Enter. Its button reads Stop until the
 * last reply has ended, which is a moment after its words are all there, and Enter sends nothing
 * before then: the words stay in the composer.
 */
async function ask(panel: Locator, text: string) {
  const composer = panel.getByRole("textbox", { name: "Message the assistant" });
  await composer.fill(text);
  await expect(panel.getByRole("button", { name: "Send" })).toBeEnabled({ timeout: 60_000 });
  await composer.press("Enter");
}

/** The change waiting, or decided, in the conversation: its card. */
const cardOf = (panel: Locator) =>
  logOf(panel).getByRole("region", { name: "A change the assistant asks to make" }).last();

/** The new chat's address: the panel opens a conversation once its first message made it. */
async function newChat(page: Page, at: string) {
  await page.goto(`${at}?assistant=`);
  const panel = panelOf(page);
  await expect(panel.getByRole("textbox", { name: "Message the assistant" })).toBeFocused();
  return panel;
}

test.describe.configure({ mode: "serial" });

/**
 * Every try starts with no chats of Maya's: a try that failed leaves its own, and the assistant
 * button opens the chat of a reply she has not seen instead of a new one.
 */
test.beforeAll(async ({ browser }) => {
  const { page, where } = await as(browser, "maya");
  await call(page, "DELETE", `/tenants/${where.tenant}/assistant/conversations`);
  await page.context().close();
});

test("Maya sees the assistant set up on its screen, with what it used @fernhill @access @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  await page.goto(`/t/${where.tenant}/assistant`);
  await expect(
    page.getByText(/^On, with the scripted provider and scripted-quick\./),
  ).toBeVisible();
  await expect(page.getByLabel("Provider")).toBeVisible();
  await expect(page.getByRole("region", { name: "Who can use it" })).toContainText(
    /members? can use the assistant/,
  );
  await expect(page.getByRole("region", { name: "Usage this month" })).toBeVisible();
  await expectNoAxeViolations(page, "the assistant's settings, turned on");
  await page.context().close();
});

test("a question about the open flow is answered as it streams, and Stop ends one @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  // The button beside Help, and ⌘J/Ctrl+J, open it beside the work.
  await page.goto(`${where.console}/flows/inventory/reorder`);
  await page.getByRole("button", { name: "Ask the assistant" }).click();
  const panel = panelOf(page);
  await expect(panel).toHaveAttribute("data-assistant-panel", "docked");
  await ask(panel, "What does this flow do?");
  await expect(logOf(panel).getByText(/This flow orders stock that is running low/)).toBeVisible();
  await expect(page).toHaveURL(/[?&]assistant=[0-9a-f-]{36}/);
  await expectNoAxeViolations(page, "the assistant with a reply");

  // A long reply, stopped: what arrived stays, marked as stopped.
  await ask(panel, "Tell me everything about Fernhill");
  await expect(logOf(panel).getByText(/Fernhill runs three clinics/)).toBeVisible();
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(panel.locator("[data-stop='stopped']")).toBeVisible();
  await expect(logOf(panel).getByText(/stopped before it ends\.$/)).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Send" })).toBeVisible();

  // Stopped is kept as stopped. A reload while a reply is written leaves it running: the chat
  // reads it again, and it streams on to its end (#725).
  await ask(panel, "Tell me everything about Fernhill");
  await expect(logOf(panel).getByText(/Fernhill runs three clinics/)).toHaveCount(2);
  await page.reload();
  await expect(panel.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(logOf(panel).getByText(/so that it can be stopped before it ends\.$/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(panel.locator("[data-stop='stopped']")).toHaveCount(1);
  await expect(panel.locator("[data-stop='cut_off']")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Send" })).toBeVisible();

  // A read runs at once: no change to confirm.
  await ask(panel, "Which stock is low?");
  await expect(logOf(panel).getByText(/five stock lines with the least on hand/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Do it" })).toHaveCount(0);
  // What it read is one quiet line, closed; opened, it shows the tool and what it was given.
  const read = logOf(panel).getByRole("button", { name: /Read 5 rows of/ });
  await expect(read).toHaveAttribute("aria-expanded", "false");
  await read.click();
  await expect(read).toHaveAttribute("aria-expanded", "true");
  await expect(logOf(panel).getByText("read_rows", { exact: true })).toBeVisible();
  await expect(logOf(panel).getByText("table: inventory")).toBeVisible();
  await expectNoAxeViolations(page, "the assistant with a read opened");
  await page.context().close();
});

test("a reply goes on with the chat closed, and the assistant button says when it is ready @fernhill @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const panel = await newChat(page, `${where.console}/runs`);
  const ready = page.getByRole("button", { name: "Ask the assistant, a reply is ready" });
  const plain = page.getByRole("button", { name: "Ask the assistant", exact: true });
  await ask(panel, "Tell me everything about Fernhill");
  await expect(logOf(panel).getByText(/Fernhill runs three clinics/)).toBeVisible();
  // Closed with Esc while it is written (#725): it goes on, and the button says when it is done.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(plain).toBeVisible();
  await expect(ready).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-assistant-button] [data-reply-dot='ready']")).toBeVisible();
  // Kept with the chat: a reload still shows it.
  await page.reload();
  await expect(ready).toBeVisible();
  // The button opens the chat the dot is for, whole, and the dot goes, for good.
  await ready.click();
  await expect(logOf(panel).getByText(/so that it can be stopped before it ends\.$/)).toBeVisible();
  await expect(plain).toBeVisible();
  await page.reload();
  await expect(panel.getByRole("textbox", { name: "Message the assistant" })).toBeVisible();
  await expect(plain).toBeVisible();

  // New chat while a reply is written leaves it running, listed as being written, then ready.
  await ask(panel, "Tell me everything about Fernhill");
  await expect(logOf(panel).getByText(/Fernhill runs three clinics/)).toHaveCount(2);
  await panel.getByRole("button", { name: "New chat" }).click();
  await panel.getByRole("button", { name: "Chats" }).click();
  await expect(panel.locator("[data-chat-state='writing']")).toContainText("Writing a reply…");
  await expect(panel.locator("[data-chat-state='ready']")).toContainText("Reply ready", {
    timeout: 30_000,
  });
  await expect(ready).toBeVisible();
  await expectNoAxeViolations(page, "the chats, with a reply ready");
  await page.context().close();
});

test("a start waits for Do it, and the approval it waits on is decided the same way @fernhill @operate @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const panel = await newChat(page, `${where.console}/runs`);
  await ask(panel, "Reorder the lowest line");
  const doIt = panel.getByRole("button", { name: "Do it" });
  await expect(doIt).toBeVisible();
  await expect(cardOf(panel)).toContainText(/^Start inventory\/reorder with line /);
  // The row is named as people know it, not by its ID.
  await expect(cardOf(panel)).not.toContainText(/line [0-9a-f]{8}-[0-9a-f]{4}-/);
  // Nothing is pressed for the person: neither button has the focus.
  await expect(doIt).not.toBeFocused();
  await expectNoAxeViolations(page, "the assistant with a change waiting");

  // A reload draws it again, still waiting.
  await page.reload();
  await expect(panel.getByRole("button", { name: "Do it" })).toBeVisible();
  await panel.getByRole("button", { name: "Do it" }).click();
  // The start waits a short while for the run to end (#265) before the reply goes on.
  await expect(logOf(panel).getByText(/The reorder has started/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(panel.getByRole("button", { name: "Do it" })).toHaveCount(0);
  await expect(cardOf(panel).locator("[data-outcome='done']")).toContainText(/^Done by you · /);

  // The run is Maya's, started from the assistant.
  const conversation = new URL(page.url()).searchParams.get("assistant");
  const runs = (await get(page, `${where.api}/flow-runs?flow=inventory/reorder&limit=20`)).body;
  const started = runs.items.find(
    (one: { trigger?: { via?: string; conversationId?: string } }) =>
      one.trigger?.via === "assistant" && one.trigger.conversationId === conversation,
  );
  expect(started, "a flow run started from this conversation").toBeTruthy();

  // An order this large waits for a practice manager: Maya is one.
  await ask(panel, "Approve the stock order");
  await expect(cardOf(panel)).toContainText(
    /^Approve "Approve a stock order" in inventory\/reorder/,
  );
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/Approved\. The flow goes on/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(cardOf(panel)).toContainText("Approved.");
  // Approved, the flow places the order and ends.
  await expect
    .poll(async () => (await get(page, `${where.api}/flow-runs/${started.id}`)).body?.status, {
      timeout: 60_000,
    })
    .toBe("succeeded");
  // The card's link opens the run.
  await cardOf(panel)
    .getByRole("link", { name: /^Open the run/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`/runs/${started.id}`));
  await page.context().close();
});

test("#351: the approvals history says Maya decided via AI assistant, and names a service account alone, at phone width @fernhill @operate @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya", 390);
  // Fernhill's only approval names its approvers (a group), and a service account decides only
  // steps that name none, so its row is added to the list as the server words it (#351).
  await page.route("**/api/v1/**/approvals/decided*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const [first] = body.items;
    if (first) {
      body.items.push({
        ...first,
        flowRunId: "00000000-0000-7000-8000-0000000003f1",
        title: "Order 3 of SKU-200",
        comment: null,
        via: "mcp",
        decidedBy: {
          id: "00000000-0000-7000-8000-0000000003f2",
          label: "Nightly agent",
          type: "service_account",
          text: "Nightly agent decided",
        },
      });
    }
    await route.fulfill({ response, json: body });
  });
  const decided = async () => {
    await page.goto(`${where.console}/approvals`);
    await page.getByRole("radio", { name: /Decided/ }).click();
    // The approval the assistant decided for Maya, in the test before this one.
    const hers = page.getByText("Maya Brooks decided via AI assistant").first();
    await expect(hers).toBeVisible();
    const agent = page.getByText("Nightly agent decided");
    await expect(agent).toBeVisible();
    // It wraps at 390 px rather than cutting the name.
    for (const line of [hers, agent]) {
      expect(await line.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
    }
    // One line says who: no By column repeats it.
    await expect(page.getByRole("columnheader", { name: "By" })).toHaveCount(0);
  };
  await decided();
  await expectNoAxeViolations(page, "the decided approvals, with how each was decided");
  await page.reload();
  await decided();
  await page.context().close();
});

test("#377: a cancel waits on its card in Auto too, says what the run did, and is done by Do it @fernhill @operate @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const panel = await newChat(page, `${where.console}/runs`);
  await ask(panel, "Reorder the lowest line");
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/The reorder has started/)).toBeVisible({
    timeout: 60_000,
  });
  const conversation = new URL(page.url()).searchParams.get("assistant");
  const runs = (await get(page, `${where.api}/flow-runs?flow=inventory/reorder&limit=20`)).body;
  const started = runs.items.find(
    (one: { trigger?: { via?: string; conversationId?: string } }) =>
      one.trigger?.via === "assistant" && one.trigger.conversationId === conversation,
  );
  expect(started, "a flow run started from this conversation").toBeTruthy();

  // Canceling cannot be undone, so Auto does not do it by itself (owner, #377).
  const label = panel.locator("[data-assistant-auto] label").getByText("Auto", { exact: true });
  await label.click();
  await expect(panel.getByRole("switch", { name: /^Auto/ })).toBeChecked();
  await ask(panel, "Cancel the reorder you started");
  const card = cardOf(panel);
  await expect(card).toContainText(
    new RegExp(`^Cancel the flow run ${started.id} of inventory/reorder\\.`),
  );
  // What it did so far, and that it cannot be undone.
  await expect(card).toContainText(/waits? for an approval/);
  await expect(card).toContainText(
    "Canceling cannot be undone, and what it already did stays done.",
  );
  const doIt = panel.getByRole("button", { name: "Do it" });
  await expect(doIt).toBeVisible();
  await expect(doIt).not.toBeFocused();
  await expectNoAxeViolations(page, "the assistant asking to cancel a run");

  await doIt.click();
  await expect(logOf(panel).getByText(/The reorder is canceled/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(card.locator("[data-outcome='done']")).toContainText(/^Done by you · /);
  await expect
    .poll(async () => (await get(page, `${where.api}/flow-runs/${started.id}`)).body?.status)
    .toBe("cancelled");
  // A reload keeps the record, with a link to the run.
  await page.reload();
  await expect(cardOf(panel).locator("[data-outcome='done']")).toContainText(/^Done by you · /);
  // Turned off again, so a chat made later starts from asking first.
  await panel.locator("[data-assistant-auto] label").getByText("Auto", { exact: true }).click();
  await expect(panel.getByRole("switch", { name: /^Auto/ })).not.toBeChecked();
  await cardOf(panel)
    .getByRole("link", { name: /^Open the run/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`/runs/${started.id}`));
  await page.context().close();
});

test("#380: Maya's own dashboard is made on a card, changed by Auto, and shared and deleted only on cards @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const panel = await newChat(page, `${where.console}/dashboards`);
  await ask(panel, "Make me a dashboard of the stock");
  await expect(cardOf(panel)).toContainText(
    'Create your dashboard "Stock on hand" in sandbox, with 1 widget.',
  );
  await expect(cardOf(panel)).toContainText("+ The assistant's dashboard");
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/Stock on hand is made/)).toBeVisible({ timeout: 60_000 });
  const mine = (await get(page, `${where.api}/dashboards`)).body.items.find(
    (one: { title: string; mine: boolean }) => one.mine && one.title === "Stock on hand",
  );
  expect(mine, "the dashboard the assistant made").toBeTruthy();

  // A change runs by itself in Auto, with Undo; sharing and deleting still ask.
  await panel.locator("[data-assistant-auto] label").getByText("Auto", { exact: true }).click();
  await expect(panel.getByRole("switch", { name: /^Auto/ })).toBeChecked();
  await ask(panel, "Call my stock dashboard Stock across the clinics");
  await expect(logOf(panel).getByText(/renamed Stock across the clinics/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(panel.locator('[data-auto-action="done"]').last()).toContainText(
    'Saved your dashboard "Stock across the clinics"',
  );
  await ask(panel, "Show my stock dashboard to the practice managers");
  const share = cardOf(panel);
  await expect(share).toContainText(/the group Practice managers \(\d+ members?\)/);
  await expect(share.getByText("Will be seen by")).toBeVisible();
  await expectNoAxeViolations(page, "the assistant asking to share a dashboard");
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/practice managers can see it now/)).toBeVisible({
    timeout: 60_000,
  });
  const shared = (await get(page, `${where.api}/dashboards/${mine.id}`)).body;
  expect(shared.sharedWith.map((one: { name: string }) => one.name)).toEqual(["Practice managers"]);

  await ask(panel, "Delete my stock dashboard");
  await expect(cardOf(panel)).toContainText("Deleting cannot be undone.");
  await page.reload();
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(cardOf(panel).locator("[data-outcome='done']")).toContainText(/^Done by you · /, {
    timeout: 60_000,
  });
  expect((await get(page, `${where.api}/dashboards/${mine.id}`)).status).toBe(404);
  await panel.locator("[data-assistant-auto] label").getByText("Auto", { exact: true }).click();
  await expect(panel.getByRole("switch", { name: /^Auto/ })).not.toBeChecked();
  await page.context().close();
});

test("#381: a delete waits on its card in Auto too, names what uses it, and saves a draft a person deploys; deleting the draft puts it back @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const query = "reports/visits-by-clinic";
  const draft = async () =>
    (await get(page, `${where.api}/drafts`)).body?.items?.find(
      (one: { path: string }) => one.path === query,
    );
  const panel = await newChat(page, `${where.console}/release`);
  // Deleting always asks, in Auto too (owner, 2026-12-03).
  await panel.locator("[data-assistant-auto] label").getByText("Auto", { exact: true }).click();
  await expect(panel.getByRole("switch", { name: /^Auto/ })).toBeChecked();
  await ask(panel, "Delete the visits query");
  const card = cardOf(panel);
  await expect(card).toContainText(
    `Delete the saved query ${query}: save a draft that removes it. Nothing is removed until someone deploys it.`,
  );
  // What uses it, and how to bring it back.
  await expect(card).toContainText("The dashboard boards/clinic-visits names it");
  await expect(card).toContainText("roll the workspace back to the version before.");
  const doIt = panel.getByRole("button", { name: "Do it" });
  await expect(doIt).toBeVisible();
  await expect(doIt).not.toBeFocused();
  await expectNoAxeViolations(page, "the assistant asking to delete a resource");
  await doIt.click();
  await expect(logOf(panel).getByText(/The draft that deletes it is saved/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(card).toContainText(
    "Saved a draft that deletes it. Nothing is removed until someone deploys it.",
  );
  expect(await draft()).toMatchObject({ deleted: true });
  // Still deployed: the assistant never deploys.
  expect((await get(page, `${where.api}/resources/${query}`)).status).toBe(200);

  await ask(panel, "Delete that draft");
  const discard = cardOf(panel);
  await expect(discard).toContainText(
    `Delete the draft that removes the saved query ${query}: it stays as it is deployed.`,
  );
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/The draft is deleted/)).toBeVisible({ timeout: 60_000 });
  await expect(discard).toContainText("Draft deleted. What is deployed stays as it was.");
  expect(await draft()).toBeUndefined();
  // A reload keeps both records.
  await page.reload();
  await expect(cardOf(panel).locator("[data-outcome='done']")).toContainText(/^Done by you · /);
  await panel.locator("[data-assistant-auto] label").getByText("Auto", { exact: true }).click();
  await expect(panel.getByRole("switch", { name: /^Auto/ })).not.toBeChecked();
  await page.context().close();
});

/** Removes what a test made, as a person could from its screen: a draft, or a binding. */
const remove = (page: Page, path: string) =>
  page.evaluate(async (path) => (await fetch(`/api/v1${path}`, { method: "DELETE" })).status, path);

test("#376: a dashboard is drafted by its path on a card, and nothing is deployed @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const path = "assistant/stock";
  await remove(page, `${where.api}/drafts/${path}`);
  const panel = await newChat(page, `${where.console}/dashboards`);
  await ask(panel, "Draft a stock dashboard");
  const card = cardOf(panel);
  await expect(card).toContainText(/^Save a draft of (the dashboard )?assistant\/stock/);
  await expect(card).toContainText("dashboard");
  const doIt = panel.getByRole("button", { name: "Do it" });
  await expect(doIt).toBeVisible();
  await expect(doIt).not.toBeFocused();
  await expectNoAxeViolations(page, "the assistant asking to draft a dashboard");
  await doIt.click();
  await expect(logOf(panel).getByText(/The dashboard is saved as a draft/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(card).toContainText("Saved as a draft. Nothing is deployed.");
  expect((await get(page, `${where.api}/drafts/${path}`)).status).toBe(200);
  // The assistant never deploys: there is no dashboard at that path until someone does.
  expect((await get(page, `${where.api}/resources/${path}`)).status).toBe(404);
  // A reload keeps the record, with the way to the draft.
  await page.reload();
  await expect(cardOf(panel).locator("[data-outcome='done']")).toContainText(/^Done by you · /);
  await expect(cardOf(panel).getByRole("link", { name: "Open the draft" })).toBeVisible();
  await remove(page, `${where.api}/drafts/${path}`);
  await page.context().close();
});

test("#409: a model is drafted on a card that says how it writes and what reads it, and a change to it is applied in its open editor @fernhill @builder @assistant @pipelines", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const path = "assistant/stock_by_item";
  await remove(page, `${where.api}/drafts/${path}`);
  const panel = await newChat(page, `${where.console}/pipelines`);
  await ask(panel, "Draft a model of stock by item");
  const card = cardOf(panel);
  await expect(card).toContainText(`Save a draft of the model ${path} (new).`);
  // How it writes, and what reads its table, as the model editor says them.
  const model = card.getByTestId("draft-model");
  await expect(model).toContainText("Updates rows by sku. Not run yet.");
  await expect(model).toContainText("Nothing reads it.");
  // The diff is the file the repository keeps, its SQL a block.
  await expect(card).toContainText("sql: |");
  await expect(card).toContainText("from inventory");
  await expectNoAxeViolations(page, "the assistant asking to draft a model");
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/The model is saved as a draft/)).toBeVisible({
    timeout: 60_000,
  });
  expect((await get(page, `${where.api}/drafts/${path}`)).status).toBe(200);
  // Never deployed: there is no model, and no table, at that path until someone deploys it.
  expect((await get(page, `${where.api}/resources/${path}`)).status).toBe(404);

  // With the model open in its editor, the change lands there by Apply, and is kept as the draft.
  await page.goto(`${where.console}/pipelines/edit/${path}?assistant=`);
  const open = panelOf(page);
  const status = page.getByRole("complementary", { name: "The model's settings" });
  await expect(status).toContainText("Updates rows by sku.");
  await ask(open, "Make this model replace its rows");
  const change = cardOf(open);
  await expect(change.getByTestId("draft-model")).toContainText("Rebuilds the whole table.");
  await change.getByRole("button", { name: "Apply" }).click();
  await expect(status).toContainText("Rebuilds the whole table.");
  await expect(change.locator("[data-outcome='done']")).toBeVisible();
  // Applied in the editor, it is saved as any change there is: on its own, a moment later (#679).
  // Replace is the default, which the editor keeps by leaving it out, with no merge key.
  await expect
    .poll(async () => {
      const { writeMode = "replace", mergeKey } = (await get(page, `${where.api}/drafts/${path}`))
        .body.body;
      return { writeMode, mergeKey };
    })
    .toEqual({ writeMode: "replace", mergeKey: undefined });
  // Leaving the editor says so at once, so the next change to this draft is not held for Apply.
  await page.goto(`${where.console}/pipelines`);
  await expect(page.locator("main").first()).toBeVisible();
  await remove(page, `${where.api}/drafts/${path}`);
  await page.context().close();
});

/** Two models in the Sandbox's `assistant` folder, deployed once and kept: one adds up the stock of each item, one reads it. */
const MODELS: Record<string, string> = {
  "assistant/stock_on_hand":
    "select item, sum(on_hand) as on_hand\nfrom inventory\ngroup by item\n",
  "assistant/low_on_hand":
    'select item, on_hand\nfrom "assistant/stock_on_hand"\nwhere on_hand < 10\n',
};

/** Deploys the two models when they are not deployed yet. */
async function deployModels(page: Page, where: Where) {
  const missing: string[] = [];
  for (const [path, sql] of Object.entries(MODELS)) {
    if ((await get(page, `${where.api}/resources/${path}`)).status === 200) continue;
    missing.push(path);
    await page.evaluate(
      async ([url, sql]) =>
        fetch(url as string, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "model", schemaVersion: 1, body: { sql }, create: true }),
        }),
      [`/api/v1${where.api}/drafts/${path}`, sql] as const,
    );
  }
  if (missing.length > 0) {
    const deployed = await page.evaluate(
      async ([url, paths]) =>
        (
          await fetch(url as string, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ paths }),
          })
        ).status,
      [`/api/v1${where.api}/changes/deploy`, missing] as const,
    );
    expect(deployed).toBe(201);
  }
}

/** Sets the tenant's list of runs without asking, as its route takes it; answers the status. */
const setUnasked = (page: Page, tenant: string, runWithoutAsking: unknown[]) =>
  page.evaluate(
    async ([url, list]) =>
      (
        await fetch(url as string, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ runWithoutAsking: list }),
        })
      ).status,
    [`/api/v1/tenants/${tenant}/assistant/settings`, runWithoutAsking] as const,
  );

test("#409: a model and the model that reads it are run from a card, which links to their pipeline run, started from the assistant @fernhill @builder @assistant @pipelines", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const models = MODELS;
  await deployModels(page, where);

  const panel = await newChat(page, `${where.console}/pipelines`);
  await ask(panel, "Run the stock on hand model and what reads it");
  const card = cardOf(panel);
  await expect(card).toContainText(
    "Run the model assistant/stock_on_hand, then the model that reads it: assistant/low_on_hand. Each writes its table again.",
  );
  await expectNoAxeViolations(page, "the assistant asking to run a model and what reads it");
  await panel.getByRole("button", { name: "Do it" }).click();
  // The card links to the pipeline run, and says how it ended.
  const link = card.getByRole("link", { name: /Open the run/ });
  await expect(link).toHaveAttribute("href", /\/pipeline-runs\/[0-9a-f-]{36}$/, {
    timeout: 60_000,
  });
  await expect(card.getByText("Succeeded", { exact: true })).toBeVisible({ timeout: 60_000 });
  const id = ((await link.getAttribute("href")) ?? "").split("/").at(-1);
  const run = (await get(page, `${where.api}/pipeline-runs/${id}`)).body;
  expect(run.pipelineRun).toMatchObject({
    from: "assistant",
    downstream: true,
    models: ["assistant/stock_on_hand"],
  });
  expect(run.modelRuns.map((one: { path: string }) => one.path)).toEqual(Object.keys(models));
  // The link opens the pipeline run's own page (#406), the assistant's panel kept open beside it.
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/pipeline-runs/${id}([?&]|$)`));
  await expect(
    page.getByRole("grid", { name: "Model runs in run order" }).getByText("assistant/low_on_hand"),
  ).toBeVisible();
  await page.context().close();
});

test("#497: a tenant admin lists a pipeline on the AI assistant screen, and Auto then runs a model and what reads it with no card @fernhill @builder @assistant @pipelines", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  await deployModels(page, where);
  // What was listed before, put back at the end, as the route takes it.
  const before = (await get(page, `/tenants/${where.tenant}/assistant/settings`)).body
    .runWithoutAsking as {
    resourceId?: string;
    kind: string;
    path: string;
    workspace: { id: string };
  }[];
  const restore = before.map((one) =>
    one.resourceId ? one.resourceId : { workspaceId: one.workspace.id, folder: one.path },
  );
  const first = (await get(page, `${where.api}/resources/assistant/stock_on_hand`)).body;
  try {
    // Only the first model listed: a run of it with what reads it still asks, and says why.
    expect(
      await setUnasked(page, where.tenant, [
        ...restore.filter((one) => one !== first.id),
        first.id,
      ]),
    ).toBe(200);
    let panel = await newChat(page, `${where.console}/pipelines`);
    const label = panel.locator("[data-assistant-auto] label").getByText("Auto", { exact: true });
    await label.click();
    await expect(panel.getByRole("switch", { name: /^Auto/ })).toBeChecked();
    await ask(panel, "Run the stock on hand model and what reads it");
    await expect(cardOf(panel)).toContainText(
      "Auto asks first: assistant/low_on_hand is not listed to run without asking.",
    );
    await label.click();
    await expect(panel.getByRole("switch", { name: /^Auto/ })).not.toBeChecked();

    // The folder is added on the AI assistant screen, from what is deployed, and saved. It holds
    // this test's two models and any other this file keeps there: #531's daily_issued is deployed
    // after this test, so a retry of the file finds three (#642).
    const inFolder = (await get(page, `${where.api}/resources?kind=model`)).body.items.filter(
      (one: { path: string }) => one.path.startsWith("assistant/"),
    ).length;
    expect(inFolder).toBeGreaterThanOrEqual(2);
    await page.goto(`/t/${where.tenant}/assistant`);
    await page.getByRole("button", { name: "Add a flow, script or model" }).click();
    await page.getByLabel("Workspace").selectOption({ label: "Sandbox" });
    const pick = page.getByLabel("Flow, script or model");
    await expect(pick).toBeEnabled();
    await pick.selectOption({ label: `Pipeline assistant (${inFolder} models)` });
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const row = page.getByRole("listitem").filter({ hasText: "assistant" }).filter({
      hasText: "Pipeline",
    });
    await expect(row).toContainText(`${inFolder} models in it now`);
    await expectNoAxeViolations(page, "the AI assistant screen with a pipeline listed");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
    await page.reload();
    await expect(row).toContainText("in Sandbox");

    // In Auto, the run goes by itself: no card, a line saying Auto did it, linked to its run.
    panel = await newChat(page, `${where.console}/pipelines`);
    await label.click();
    await expect(panel.getByRole("switch", { name: /^Auto/ })).toBeChecked();
    await ask(panel, "Run the stock on hand model and what reads it");
    const done = logOf(panel).locator("[data-auto-action=done]");
    await expect(done).toHaveCount(1, { timeout: 60_000 });
    await expect(done).toContainText(
      "Done by itself: Ran the model assistant/stock_on_hand, then the model that reads it: assistant/low_on_hand.",
    );
    await expect(done.getByText("Succeeded", { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(done.getByRole("link", { name: /Open the run/ })).toHaveAttribute(
      "href",
      /\/pipeline-runs\/[0-9a-f-]{36}$/,
    );
    await expect(
      panel.getByRole("region", { name: "A change the assistant asks to make" }),
    ).toHaveCount(0);
    await expect(logOf(panel).getByText(/Auto did this by itself/)).toBeVisible();
    await expectNoAxeViolations(page, "the assistant after Auto ran two models");
    const audit = (
      await get(page, `/tenants/${where.tenant}/audit?action=pipeline_run.started&limit=1`)
    ).body;
    expect(audit?.items?.[0]?.details).toMatchObject({ via: "assistant", mode: "auto" });
    await label.click();
    await expect(panel.getByRole("switch", { name: /^Auto/ })).not.toBeChecked();
  } finally {
    expect(await setUnasked(page, where.tenant, restore)).toBe(200);
  }
  await page.context().close();
});

test("#531: an extract of the old records is drafted on a card that says the source's table it copies and the column it reads new rows by, and nothing is deployed @fernhill @builder @assistant @pipelines", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const path = "assistant/old_visits";
  await remove(page, `${where.api}/drafts/${path}`);
  const panel = await newChat(page, `${where.console}/pipelines`);
  await ask(panel, "Copy the visits table from the old records database, nightly, by updated_at");
  const card = cardOf(panel);
  await expect(card).toContainText(`Save a draft of the model ${path} (new).`);
  // Where its rows come from, then how they are written, before the diff (POLISH-010).
  const model = card.getByTestId("draft-model");
  await expect(model).toContainText(
    "A worker copies the table visit from the data source old-records.",
  );
  await expect(model).toContainText(
    "Updates rows by visit_no. Reads rows newer than its newest changed_at, less 1 day. Not run yet.",
  );
  // The schedule it starts once deployed is said before Do it.
  await expect(card.getByTestId("draft-reaches")).toBeVisible();
  await expect(card).toContainText("extract:");
  await expectNoAxeViolations(page, "the assistant asking to draft an extract");
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/The extract is saved as a draft/)).toBeVisible({
    timeout: 60_000,
  });
  const draft = (await get(page, `${where.api}/drafts/${path}`)).body;
  expect(draft.body.extract).toMatchObject({ source: "old-records", table: "visit" });
  expect((await get(page, `${where.api}/resources/${path}`)).status).toBe(404);
  // A reload keeps the card as its record, with the link to the draft in its editor.
  await page.reload();
  await expect(cardOf(panel)).toContainText(
    "A worker copies the table visit from the data source old-records",
  );
  await remove(page, `${where.api}/drafts/${path}`);
  await page.context().close();
});

/** An incremental model of the invoices issued each day, deployed once and kept, for a backfill. */
const DAILY_ISSUED = "assistant/daily_issued";

async function deployDailyIssued(page: Page, where: Where) {
  if ((await get(page, `${where.api}/resources/${DAILY_ISSUED}`)).status === 200) return;
  const status = await page.evaluate(
    async ([drafts, deploy, path]) => {
      await fetch(drafts as string, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "model",
          schemaVersion: 1,
          body: {
            sql: "select issued_on as day, count(*) as invoices, sum(total) as billed_cents\nfrom invoices\nwhere status <> 'void'\ngroup by issued_on\n",
            writeMode: "merge",
            mergeKey: ["day"],
            incremental: { by: "day" },
          },
          create: true,
        }),
      });
      return (
        await fetch(deploy as string, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ paths: [path] }),
        })
      ).status;
    },
    [
      `/api/v1${where.api}/drafts/${DAILY_ISSUED}`,
      `/api/v1${where.api}/changes/deploy`,
      DAILY_ISSUED,
    ] as const,
  );
  expect(status).toBe(201);
}

test("#531: March is backfilled from a card that says its slices and models first, and links to its run, started from the assistant @fernhill @builder @assistant @pipelines", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  await deployDailyIssued(page, where);
  const panel = await newChat(page, `${where.console}/pipelines`);
  await ask(panel, "Rerun March for the daily issued model");
  const card = cardOf(panel);
  await expect(card).toContainText(
    `Backfill the model ${DAILY_ISSUED} from 2026-03-01 to 2026-03-31: 6 slices of a week, each a run of its own, oldest first, that writes the rows of its days again. 6 model runs in all.`,
  );
  await expectNoAxeViolations(page, "the assistant asking to backfill a model");
  await panel.getByRole("button", { name: "Do it" }).click();
  const link = card.getByRole("link", { name: /Open the run/ });
  await expect(link).toHaveAttribute("href", /\/pipeline-runs\/[0-9a-f-]{36}$/, {
    timeout: 60_000,
  });
  await expect(card.getByText("Succeeded", { exact: true })).toBeVisible({ timeout: 120_000 });
  const id = ((await link.getAttribute("href")) ?? "").split("/").at(-1);
  const run = (await get(page, `${where.api}/pipeline-runs/${id}`)).body;
  expect(run.pipelineRun).toMatchObject({
    from: "assistant",
    models: [DAILY_ISSUED],
    range: { from: "2026-03-01", to: "2026-03-31", slice: "week" },
  });
  expect(run.modelRuns).toHaveLength(6);
  // The link opens the run's page, which lists the backfill's slices.
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/pipeline-runs/${id}([?&]|$)`));
  await page.context().close();
});

test("#379 and #378: a data source is set up with its password typed on the card, never in the chat, and then read @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const path = "old-records";
  // Fernhill's seed binds old-records in the sandbox, to its old records database with that
  // database's own read-only role (examples/fernhill/setup/old-records.mjs, whose password this
  // is). The card is then a change of the binding to the same address, and the binding is left as
  // the seed made it, for the specs that read the source. A draft a run before left is discarded.
  const oldRecordsPassword = "vetbase-read-2019";
  const clear = () => remove(page, `${where.api}/drafts/${path}`);
  await clear();
  const panel = await newChat(page, `${where.console}/sources`);
  await ask(panel, "Connect the old records database");
  const card = cardOf(panel);
  await expect(card).toContainText(
    /^Change the binding of the data source old-records in sandbox to localhost:54329\/old_records as old_records_reader\./,
  );
  await expect(card).toContainText("never to the assistant");
  await expect(card).toContainText("Leave the password empty to keep the stored one.");
  // The stored one is kept unless replaced: Replace opens the field.
  await card.getByRole("button", { name: "Replace the password" }).click();
  const password = card.getByLabel("Password");
  await expect(password).toHaveAttribute("type", "password");
  // Enter in the field presses nothing: only Do it sends what was typed.
  await password.fill(oldRecordsPassword);
  await password.press("Enter");
  await expect(panel.getByRole("button", { name: "Do it" })).toBeVisible();
  await expect(password).toHaveValue(oldRecordsPassword);
  await expectNoAxeViolations(page, "the assistant asking to set up a data source");
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(card).toContainText("Bound, and the check passed.", { timeout: 60_000 });
  // Declared by the repository, it is bound only: no draft is saved.
  await expect(card).not.toContainText("Its draft waits to be deployed.");
  await expect(logOf(panel).getByText(/The old records database is set up/)).toBeVisible();
  // The card forgets what was typed (that the provider and the chat never hold it is tested in
  // assistant-tools-bindings.test.ts, where the password is one only the test knows).
  await expect(card.getByLabel("Password")).toHaveCount(0);

  // Bound, it is read as the data-source browser reads it, and the line names it.
  await ask(panel, "What is in the old records?");
  await expect(
    logOf(panel).getByText(/These are the tables of the old records database/),
  ).toBeVisible({ timeout: 60_000 });
  await expect(logOf(panel)).toContainText("Listed the tables of the data source old-records");
  // A reload keeps the record, and its link opens the data source.
  await page.reload();
  await expect(cardOf(panel)).toContainText("Bound, and the check passed.");
  await cardOf(panel)
    .getByRole("link", { name: /^Open the data source/ })
    .click();
  await expect(page).toHaveURL(/\/sources\/old-records/);
  await clear();
  await page.context().close();
});

/**
 * Whether the seed set up a source of Fernhill's in the sandbox: bound, there being a MySQL, a SQL
 * Server and Docker where it ran (`vetsupply`, and `lab` with the clinic's worker).
 */
async function setUpHere(page: Page, api: string, path: string): Promise<boolean> {
  const bindings = (await get(page, `${api}/data-source-bindings`)).body;
  return (bindings.items ?? []).some((one: { path: string }) => one.path === path);
}

test("#601: VetSupply's MySQL is set up on a card with MySQL's fields, its password typed there, and its check said in its words @fernhill @builder @assistant @sources", async ({
  browser,
}) => {
  // The seed makes VetSupply's catalog only where there is a MySQL (E2E_MYSQL_URL in CI).
  test.skip(!process.env.E2E_MYSQL_URL, "Set E2E_MYSQL_URL to the MySQL Fernhill's seed used.");
  const { page, where } = await as(browser, "maya");
  test.skip(
    !(await setUpHere(page, where.api, "vetsupply")),
    "vetsupply is not set up: the seed had no MySQL.",
  );
  const path = "vetsupply";
  // Fernhill's seed binds vetsupply in the sandbox, to VetSupply's catalog with its read-only user
  // (examples/fernhill/setup/vetsupply.mjs, whose password this is). The card is then a change of
  // the binding to the same address, and the binding is left as the seed made it, for the specs
  // that read the source. A draft a run before left is discarded.
  const clear = () => remove(page, `${where.api}/drafts/${path}`);
  await clear();
  try {
    const panel = await newChat(page, `${where.console}/sources`);
    await ask(panel, "Connect VetSupply's MySQL");
    const card = cardOf(panel);
    // What connecting does, first (POLISH-010): MySQL's own fields, and that it is checked.
    await expect(card).toContainText(
      "Change the binding of the data source vetsupply in sandbox to the MySQL database 127.0.0.1:33069/vetsupply as vetsupply_reader, encrypted.",
    );
    await expect(card).toContainText("never to the assistant");
    await card.getByRole("button", { name: "Replace the password" }).click();
    const password = card.getByLabel("Password");
    await expect(password).toHaveAttribute("type", "password");
    await password.fill("vetsupply-read-2026");
    await expectNoAxeViolations(page, "the assistant asking to set up a MySQL data source");
    await panel.getByRole("button", { name: "Do it" }).click();
    await expect(card).toContainText("Bound, and the check passed.", { timeout: 60_000 });
    // Declared by the repository, it is bound only: no draft is saved.
    await expect(card).not.toContainText("Its draft waits to be deployed.");
    await expect(
      logOf(panel).getByText(/VetSupply's MySQL is set up as a data source/),
    ).toBeVisible();
    await expect(card.getByLabel("Password")).toHaveCount(0);
    // The password never went into the chat.
    const chat = new URL(page.url()).searchParams.get("assistant");
    const kept = await get(page, `/tenants/${where.tenant}/assistant/conversations/${chat}`);
    expect(JSON.stringify(kept.body)).not.toContain("vetsupply-read-2026");
  } finally {
    await clear();
    await page.context().close();
  }
});

test("#601: a change in Riverside's lab that breaks an extract is explained, with what changed, what it breaks and the fix @fernhill @builder @assistant @pipelines @sources", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  // The lab is SQL Server, read by the clinic's worker, which the seed runs where it has SQL
  // Server and Docker (E2E_MSSQL_URL in CI). The test adds a table of its own to the lab's
  // database, as the server's admin, and drops it after.
  test.skip(
    !process.env.E2E_MSSQL_URL,
    "Set E2E_MSSQL_URL to the SQL Server Fernhill's seed used.",
  );
  process.env.TEST_MSSQL_URL = process.env.E2E_MSSQL_URL;
  const { page, where } = await as(browser, "maya");
  test.skip(
    !(await setUpHere(page, where.api, "lab")),
    "lab is not set up: the clinic's worker is not running.",
  );
  const W = where.api;
  const source = "lab";
  // The path the scripted turn reads ("why did the lab results extract fail").
  const model = "lab/retyped_results";
  const table = `e2e_retyped_${Date.now().toString(36)}`;
  const lab = (sql: string) => queryMssqlDatabase("lab", sql);
  try {
    await lab(
      `CREATE TABLE dbo.${table} (lab_no int PRIMARY KEY, result decimal(8,2), taken_at datetime2(0)); INSERT INTO dbo.${table} VALUES (1, 4.2, '2026-03-05 08:30:00'), (2, 11.5, '2026-03-06 09:00:00');`,
    );
    // The clinic's worker reads the table, the extract is deployed from what it read.
    const schema = () => call(page, "GET", `${W}/data-source-schemas/${source}?table=${table}`);
    await expect
      .poll(
        async () => {
          await call(page, "POST", `${W}/data-source-reads/${source}`, { table }).catch(() => null);
          return (await schema()).tables.some((one: { name: string }) => one.name === table);
        },
        { timeout: 120_000, intervals: [5_000] },
      )
      .toBe(true);
    await call(page, "PUT", `${W}/drafts/${model}`, {
      kind: "model",
      schemaVersion: 1,
      create: true,
      body: { extract: { source, table } },
    });
    await call(page, "POST", `${W}/changes/deploy`, { paths: [model] });
    // The lab retypes a column the extract copies, and the next read finds it.
    await lab(`ALTER TABLE dbo.${table} ALTER COLUMN result nvarchar(20)`);
    await expect
      .poll(
        async () => {
          await call(page, "POST", `${W}/data-source-reads/${source}`, { table }).catch(() => null);
          return (await schema()).findings.length;
        },
        { timeout: 120_000, intervals: [5_000] },
      )
      .toBe(1);
    const finding = (await schema()).findings[0];

    const panel = await newChat(page, `${where.console}/pipelines`);
    await ask(panel, "Why did the lab results extract fail?");
    await expect(logOf(panel).getByText(/The lab database changed under the extract/)).toBeVisible({
      timeout: 60_000,
    });
    await expect(logOf(panel)).toContainText(`Read the columns of ${model}`);
    // What it read says the change in the words of the source's page, with the fix and links.
    const chat = new URL(page.url()).searchParams.get("assistant");
    const kept = JSON.stringify(
      (await get(page, `/tenants/${where.tenant}/assistant/conversations/${chat}`)).body,
    );
    expect(finding.words.headline).toMatch(
      new RegExp(`^${source} changed on .+, and it breaks ${model}\\.$`),
    );
    expect(kept).toContain(finding.words.headline);
    expect(kept).toContain("Deploy again.");
    expect(kept).toContain(`/pipelines/edit/${model}`);
    expect(kept).toContain(`/sources/${source}?item=${table}`);
    // A reload keeps the answer.
    await page.reload();
    await expect(
      logOf(panelOf(page)).getByText(/The lab database changed under the extract/),
    ).toBeVisible();
  } finally {
    await remove(page, `${W}/drafts/${model}`);
    if ((await get(page, `${W}/resources/${model}`)).status === 200) {
      await call(page, "PUT", `${W}/drafts/${model}`, {
        kind: "model",
        schemaVersion: 1,
        body: {},
        deleted: true,
      }).catch(() => undefined);
      await call(page, "POST", `${W}/changes/deploy`, { paths: [model] }).catch(() => undefined);
    }
    await lab(`DROP TABLE IF EXISTS dbo.${table}`).catch(() => undefined);
    await page.context().close();
  }
});

test("a declined change starts nothing @fernhill @operate @assistant", async ({ browser }) => {
  const { page, where } = await as(browser, "maya");
  const before = (await get(page, `${where.api}/flow-runs?flow=inventory/reorder&limit=50`)).body
    .items.length;
  const panel = await newChat(page, `${where.console}/runs`);
  await ask(panel, "Order more of the lowest line");
  await panel.getByRole("button", { name: "Don't" }).click();
  await expect(logOf(panel).getByText(/Understood\. Nothing was started/)).toBeVisible();
  await expect(cardOf(panel).locator("[data-outcome='declined']")).toContainText(
    /^You declined · /,
  );
  const after = (await get(page, `${where.api}/flow-runs?flow=inventory/reorder&limit=50`)).body
    .items.length;
  expect(after).toBe(before);

  // Writing again while a card waits declines it, and its record says so.
  await ask(panel, "Order more of the lowest line");
  await expect(panel.getByRole("button", { name: "Do it" })).toBeVisible();
  await ask(panel, "Which stock is low?");
  await expect(logOf(panel).getByText(/five stock lines with the least on hand/)).toBeVisible();
  await expect(cardOf(panel).locator("[data-outcome='declined']")).toHaveText(
    "Declined: you wrote again",
  );
  await page.context().close();
});

test("a flow is drafted, and nothing is deployed @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const panel = await newChat(page, `${where.console}/flows`);
  await ask(panel, "Draft a flow for large orders");
  await expect(cardOf(panel)).toContainText(/^Save a draft of (the flow )?assistant\/large-orders/);
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/The draft is saved\. Nothing is deployed/)).toBeVisible();
  await expect(cardOf(panel)).toContainText("Saved as a draft. Nothing is deployed.");
  const draft = await get(page, `${where.api}/drafts/assistant/large-orders`);
  expect(draft.status).toBe(200);
  const live = await get(page, `${where.api}/resources/assistant/large-orders`);
  expect(live.status).toBe(404);
  // "Open the draft" opens it in the flow editor, where deploying stays the person's own act.
  await cardOf(panel).getByRole("link", { name: "Open the draft" }).click();
  await expect(page).toHaveURL(/\/flows\/edit\/assistant\/large-orders/);
  // Leaving the editor says so at once, so the next change to this draft is not held for Apply.
  await page.goto(`${where.console}/runs`);
  await expect(page.locator("main").first()).toBeVisible();
  await page.context().close();
});

test("past chats are found under Chats, renamed in place and deleted @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const stamp = Date.now().toString(36);
  const panel = await newChat(page, `${where.console}/runs`);
  await ask(panel, `How do approvals work? (${stamp})`);
  await expect(logOf(panel).getByText(/An approval step stops a flow/)).toBeVisible();
  const first = `How do approvals work? (${stamp})`;

  await panel.getByRole("button", { name: "Chats" }).click();
  const list = panel.getByRole("list", { name: "Your chats" });
  await expect(list.getByText(first)).toBeVisible();
  await expectNoAxeViolations(page, "the assistant's past chats");
  // #468: a chat's buttons at the panel's edge show their whole focus ring, not cut off by a scroller.
  expect(
    await ringClipped(page, '[data-assistant-panel] [aria-label^="Delete How do approvals"]'),
  ).toEqual([]);

  // Renamed in place: Enter keeps it, and a reload still shows it.
  const renamed = `Approvals, explained ${stamp}`;
  await panel.getByRole("button", { name: `Rename ${first}` }).click();
  const title = panel.getByRole("textbox", { name: `Title of ${first}` });
  await title.fill(renamed);
  await title.press("Enter");
  await expect(list.getByText(renamed)).toBeVisible();
  await page.reload();
  await panel.getByRole("button", { name: "Chats" }).click();
  await expect(panel.getByRole("list", { name: "Your chats" }).getByText(renamed)).toBeVisible();

  // Deleted, after a confirm that says it is for good.
  await panel.getByRole("button", { name: `Delete ${renamed}` }).click();
  const confirm = page.getByRole("dialog", { name: "Delete this chat? It is removed for good." });
  await confirm.getByRole("button", { name: "Delete chat" }).click();
  await expect(panel.getByRole("list", { name: "Your chats" }).getByText(renamed)).toHaveCount(0);

  // Escape, from inside the list, goes back to the chat; F1 from inside the panel opens the help
  // about the assistant.
  await panel.getByRole("searchbox", { name: "Search your chats by title" }).press("Escape");
  await expect(panel.getByRole("textbox", { name: "Message the assistant" })).toBeVisible();
  await panel.getByRole("textbox", { name: "Message the assistant" }).press("F1");
  const help = page.getByRole("complementary", { name: "Help" });
  await expect(help.getByRole("heading", { name: "The assistant", exact: true })).toBeVisible();
  await page.context().close();
});

test("Amara, who was not given it, sees no button, and its address says why @fernhill @access @assistant", async ({
  browser,
}) => {
  const context = await asPerson(browser, "amara", { viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto("/account/api-keys");
  const tenants = (await get(page, "/tenants")).body;
  const tenant = tenants.items.find((one: { slug: string }) => one.slug === TENANT);
  test.skip(!tenant, `No tenant ${TENANT}.`);
  const workspaces = (await get(page, `/tenants/${tenant.id}/workspaces`)).body;
  const ws = workspaces.items.find((one: { slug: string }) => one.slug === "sandbox");
  const at = `/t/${tenant.id}/workspaces/${ws.id}/runs`;
  await page.goto(at);
  await expect(page.getByRole("button", { name: "Help for this page" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask the assistant" })).toHaveCount(0);
  await page.goto(`${at}?assistant=`);
  await expect(
    page.getByText("You don't have the assistant. A tenant admin can give it to you."),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message the assistant" })).toHaveCount(0);
  await expectNoAxeViolations(page, "the assistant refused");
  await context.close();
});

test("the panel lies beside, over the edge and over the whole screen, as the help does @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  await page.goto(`${where.console}/runs`);
  await page.locator("#main").focus();
  await page.keyboard.press("ControlOrMeta+j");
  const panel = panelOf(page);
  await expect(panel).toHaveAttribute("data-assistant-panel", "docked");
  // The work is still there beside it.
  await expect(page.locator("main").first()).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(panel).toHaveAttribute("data-assistant-panel", "over");
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(panel).toHaveAttribute("data-assistant-panel", "full");
  await expectNoAxeViolations(page, "the assistant on a phone");
  // The close button is in the panel's header, beside its tabs (#385).
  await page.getByRole("button", { name: "Close the assistant" }).click();
  await expect(panel).toHaveCount(0);
  await page.context().close();
});

test("#387: the panel pops out into a window that moves, resizes, follows across screens and a reload, and closes on leaving the tenant @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const panel = await newChat(page, `${where.console}/runs`);
  await ask(panel, "Which stock is low?");
  await expect(logOf(panel).getByText(/five stock lines with the least on hand/)).toBeVisible();

  // Pop out: the docked panel leaves, the page gets its width back, and the window arrives.
  await page.getByRole("button", { name: "Pop out the panel" }).click();
  const win = page.getByRole("dialog", { name: "Help and Assistant" });
  await expect(win).toBeVisible();
  await expect(win).toHaveAttribute("aria-modal", "false");
  await expect(win.getByRole("button", { name: "Dock the panel" })).toBeFocused();
  await expect(page.locator('[data-slot-shell="docked"]')).toHaveCount(0);
  await expect(panelOf(page)).toHaveAttribute("data-assistant-panel", "floating");
  const first = await win.boundingBox();
  expect(first && Math.round(first.x + first.width)).toBe(1440 - 16);

  // Moved by its header's grip, it snaps to the top-left corner when let go near it.
  const grab = await win.getByRole("button", { name: "Move or resize the panel" }).boundingBox();
  if (!first || !grab) throw new Error("the window is not drawn");
  const at = { x: grab.x + grab.width / 2, y: grab.y + grab.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x - (first.x - 24), at.y - (first.y - 70), { steps: 8 });
  await expect(page.getByText("Release to snap to the top-left corner")).toBeVisible();
  await page.mouse.up();
  await expect.poll(async () => (await win.boundingBox())?.x).toBe(16);
  await expect.poll(async () => (await win.boundingBox())?.y).toBe(64);

  // Resized from its bottom-right corner, and by the keyboard from its grip.
  const corner = await win.locator('[data-slot-resize="se"]').boundingBox();
  if (!corner) throw new Error("no corner to resize from");
  await page.mouse.move(corner.x + 4, corner.y + 4);
  await page.mouse.down();
  await page.mouse.move(corner.x + 84, corner.y - 96, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await win.boundingBox())?.width ?? 0)).toBe(500);
  await win.getByRole("button", { name: "Move or resize the panel" }).focus();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => Math.round((await win.boundingBox())?.width ?? 0)).toBe(516);
  await expect.poll(async () => (await win.boundingBox())?.y).toBe(80);
  const placed = await win.boundingBox();

  // Another screen of the tenant, and a reload: the same window, chat and place.
  await page.goto(`${where.console}/flows`);
  await expect(win).toBeVisible();
  await expect.poll(() => win.boundingBox()).toEqual(placed);
  await expect(logOf(panel).getByText(/five stock lines with the least on hand/)).toBeVisible();
  await page.reload();
  await expect(win).toBeVisible();
  await expect.poll(() => win.boundingBox()).toEqual(placed);
  await expect(logOf(panel).getByText(/five stock lines with the least on hand/)).toBeVisible();

  // Minimized, it is a pill in its corner; a click brings it back.
  await win.getByRole("button", { name: "Minimize the panel" }).click();
  const pill = page.locator("[data-slot-pill]");
  await expect(pill).toBeFocused();
  await expect(pill).toContainText("Assistant");
  await expect(win).toBeHidden();
  await pill.click();
  await expect(win).toBeVisible();
  await expect.poll(() => win.boundingBox()).toEqual(placed);

  // A browser made narrower keeps all of the window in view.
  await page.setViewportSize({ width: 900, height: 600 });
  await expect
    .poll(async () => {
      const box = await win.boundingBox();
      return box
        ? box.x >= 0 && box.y >= 0 && box.x + box.width <= 900 && box.y + box.height <= 600
        : false;
    })
    .toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectNoAxeViolations(page, "the assistant popped out");

  // Leaving the tenant closes it and forgets its place; back in the tenant, it opens docked.
  await page.goto("/account/api-keys");
  await expect(win).toHaveCount(0);
  await page.goto(`${where.console}/runs`);
  await expect(win).toHaveCount(0);
  await page.locator("#main").focus();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(panelOf(page)).toHaveAttribute("data-assistant-panel", "docked");

  // Dock from the window puts it back beside the work.
  await page.getByRole("button", { name: "Pop out the panel" }).click();
  await win.getByRole("button", { name: "Dock the panel" }).click();
  await expect(win).toHaveCount(0);
  await expect(panelOf(page)).toHaveAttribute("data-assistant-panel", "docked");
  await expect(page.getByRole("button", { name: "Pop out the panel" })).toBeFocused();

  // On a phone there is no window, and no Pop out.
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(panelOf(page)).toHaveAttribute("data-assistant-panel", "full");
  await expect(page.getByRole("button", { name: "Pop out the panel" })).toHaveCount(0);
  await page.context().close();
});

test("on a phone, a question, a confirmed start and a draft, end to end @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya", 390);
  await page.setViewportSize({ width: 390, height: 780 });
  const panel = await newChat(page, `${where.console}/runs`);
  await expect(panel).toHaveAttribute("data-assistant-panel", "full");
  await ask(panel, "How do approvals work?");
  await expect(logOf(panel).getByText(/An approval step stops a flow/)).toBeVisible();
  await ask(panel, "Draft a flow for large orders");
  await expect(panel.getByRole("button", { name: "Do it" })).toBeVisible();
  // Nothing on the page scrolls sideways, the change box included.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expectNoAxeViolations(page, "a change waiting, on a phone");
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/The draft is saved/)).toBeVisible();
  await expect(cardOf(panel).getByRole("link", { name: "Open the draft" })).toBeVisible();
  await page.context().close();
});

test("in Auto, drafts are saved by themselves with Undo, while a start and an approval still wait on a card, and a question waits for its answer @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const panel = await newChat(page, `${where.console}/flows`);
  // The switch is pressed by its words: a click on the control inside its label would be doubled.
  const label = panel.locator("[data-assistant-auto] label").getByText("Auto", { exact: true });
  const auto = panel.getByRole("switch", { name: /^Auto/ });
  await expect(auto).not.toBeChecked();
  await label.click();
  await expect(auto).toBeChecked();

  // Drafts other than code can be undone, so they are saved without a card, each as a quiet line.
  await ask(panel, "In Auto, draft the large orders flow");
  await expect(logOf(panel).getByText(/Both drafts are saved/)).toBeVisible({ timeout: 60_000 });
  await expect(
    panel.getByRole("region", { name: "A change the assistant asks to make" }),
  ).toHaveCount(0);
  const done = logOf(panel).locator("[data-auto-action=done]");
  await expect(done).toHaveCount(2);
  await expect(logOf(panel).getByText(/Auto did these 2 things by itself/)).toBeVisible();
  expect((await get(page, `${where.api}/drafts/assistant/auto-large-orders`)).status).toBe(200);
  expect((await get(page, `${where.api}/drafts/assistant/auto-small-orders`)).status).toBe(200);
  await expectNoAxeViolations(page, "the assistant after Auto saved two drafts");

  // A reload draws the switch and the lines again.
  await page.reload();
  await expect(panel.getByRole("switch", { name: /^Auto/ })).toBeChecked();
  await expect(done).toHaveCount(2);

  // Undo puts the first draft back as it was: the flow it created is gone again.
  await done.first().getByRole("button", { name: "Undo" }).click();
  await expect(logOf(panel).locator("[data-auto-action=undone]")).toHaveCount(1);
  await expect(done).toHaveCount(1);
  await expect
    .poll(async () => (await get(page, `${where.api}/drafts/assistant/auto-large-orders`)).status)
    .toBe(404);
  // The second is undone too, so a rerun on the same instance finds nothing taken.
  await done.first().getByRole("button", { name: "Undo" }).click();
  await expect(logOf(panel).locator("[data-auto-action=undone]")).toHaveCount(2);

  // A start is not on Auto's list: it still waits on its card, and so does an approval.
  await ask(panel, "In Auto, restock the lowest line");
  await expect(cardOf(panel)).toContainText(/^Start inventory\/reorder with line /);
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/The reorder has started/)).toBeVisible({ timeout: 60_000 });
  await ask(panel, "In Auto, sign off the stock order");
  await expect(cardOf(panel)).toContainText(
    /^Approve "Approve a stock order" in inventory\/reorder/,
  );
  await expect(panel.getByRole("button", { name: "Do it" })).toBeVisible();
  // Declined, so the approval is left to the people it names.
  await panel.getByRole("button", { name: "Don't" }).click();
  await expect(cardOf(panel).locator("[data-outcome='declined']")).toContainText(/^You declined/);

  // A question waits for the answer; a choice answers it, and the reply goes on.
  await ask(panel, "Which clinic is it for?");
  const question = logOf(panel).getByRole("region", { name: "A question from the assistant" });
  await expect(question).toContainText("Which clinic is the flow for?");
  await question.getByRole("button", { name: "Riverside" }).click();
  await expect(question).toContainText("You answered: Riverside");
  await expect(logOf(panel).getByText("Thanks.")).toBeVisible();

  // Turned off again, so a chat made later starts from asking first.
  await label.click();
  await expect(panel.getByRole("switch", { name: /^Auto/ })).not.toBeChecked();
  await page.context().close();
});

for (const width of [1440, 390]) {
  test(`#864: at ${width} px a long suggested answer wraps inside its button, and the question card does not scroll sideways @fernhill @builder @assistant`, async ({
    browser,
  }) => {
    const { page, where } = await as(browser, "maya", width);
    const panel = await newChat(page, `${where.console}/runs`);
    if (width === 1440) {
      // The docked panel at its narrowest, 340 px: the question card is about 300 px wide.
      const edge = page.getByRole("separator", { name: "Resize the panel" });
      await edge.focus();
      for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowRight");
      await expect(edge).toHaveAttribute("aria-valuenow", "340");
    }
    // The tool takes answers of 100 characters at most (`CHOICE_MAX`): two of the script's are
    // nearly that, and wider than the card on one line.
    await ask(panel, "Where do the prices come from?");
    const question = logOf(panel).getByRole("region", { name: "A question from the assistant" });
    await expect(question).toContainText("Where do the supplier's prices come from?");
    // The note under the card, in the console's verb list.
    await expect(logOf(panel).getByText(/Select one, or write your own\./)).toBeVisible();
    const long = question.getByRole("button", { name: /^A public API, such as a price service/ });
    const short = question.getByRole("button", { name: "A file", exact: true });
    await expect(long).toBeVisible();

    const measured = await question.evaluate((card) => {
      const box = card.getBoundingClientRect();
      const buttons = [...card.querySelectorAll("fieldset button")].map((one) => {
        const at = one.getBoundingClientRect();
        return { text: one.textContent ?? "", left: at.left, right: at.right, height: at.height };
      });
      const sideways = [card, ...card.querySelectorAll("*")].filter(
        (el) =>
          el.scrollWidth > el.clientWidth + 1 &&
          /(auto|scroll)/.test(getComputedStyle(el).overflowX),
      );
      return {
        left: box.left,
        right: box.right,
        width: box.width,
        buttons,
        sideways: sideways.length,
        cardScrolls: card.scrollWidth > card.clientWidth + 1,
        placeholderCut: (() => {
          const input = card.querySelector("input") as HTMLInputElement;
          const style = getComputedStyle(input);
          const pen = document.createElement("canvas").getContext("2d");
          if (!pen) return false;
          pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const room =
            input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return pen.measureText(input.placeholder).width > room + 0.5;
        })(),
      };
    });
    expect(measured.width).toBeLessThanOrEqual(width === 1440 ? 340 : 390);
    // Each answer keeps inside the card; the long ones are on more lines, the short one on one.
    for (const one of measured.buttons) {
      expect(one.left).toBeGreaterThanOrEqual(measured.left - 0.5);
      expect(one.right).toBeLessThanOrEqual(measured.right + 0.5);
    }
    const [first] = measured.buttons;
    expect(first?.height).toBeGreaterThan(40);
    expect(measured.buttons.at(-1)?.height).toBeLessThan(34);
    expect(measured.sideways).toBe(0);
    expect(measured.cardScrolls).toBe(false);
    // The field keeps its whole placeholder: Answer goes under it in a narrow card.
    expect(measured.placeholderCut).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    // Its words read from the left.
    await expect(long).toHaveCSS("text-align", "left");
    await expect(short).toBeVisible();

    // The question waits through a reload, and is answered by the keyboard: Tab to it, then Enter.
    await page.reload();
    const again = logOf(panelOf(page)).getByRole("region", {
      name: "A question from the assistant",
    });
    await expect(again).toContainText("Where do the supplier's prices come from?");
    const answer = again.getByRole("button", { name: /^I'll load it into a table first/ });
    await again.getByRole("button", { name: /^A public API, such as a price service/ }).focus();
    await page.keyboard.press("Tab");
    await expect(answer).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(again).toContainText("You answered: I'll load it into a table first");
    await expect(logOf(panelOf(page)).getByText("Thanks. I will plan it that way.")).toBeVisible();
    await page.context().close();
  });
}

/** What scrolls on the page: the panel's own regions, and the page itself. */
const scrolling = (page: Page) =>
  page.evaluate(() => {
    const inPanel = [...document.querySelectorAll("[data-slot-shell] *")].filter(
      (el) =>
        /(auto|scroll)/.test(getComputedStyle(el).overflowY) &&
        el.clientHeight > 0 &&
        el.scrollHeight > el.clientHeight + 1,
    );
    const doc = document.scrollingElement as Element;
    return {
      panel: inPanel.map((el) => (el as HTMLElement).dataset.slotScroll ?? el.tagName),
      page: doc.scrollHeight > doc.clientHeight + 1,
    };
  });

for (const width of [1440, 390]) {
  test(`#385: at ${width} px the panel scrolls once per tab, each tab keeps its place, and a help link leads back to the chat @fernhill @builder @assistant`, async ({
    browser,
  }) => {
    const { page, where } = await as(browser, "maya", width);
    // A long chat, asked through the API: each question is answered by the scripted provider.
    const made = await page.evaluate(
      async ([tenant, workspaceId]) => {
        const chat = await fetch(`/api/v1/tenants/${tenant}/assistant/conversations`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ workspaceId }),
        }).then((one) => one.json());
        for (let i = 0; i < 8; i += 1) {
          const text = i % 2 ? "Tell me everything" : "How do approvals work?";
          await fetch(`/api/v1/tenants/${tenant}/assistant/conversations/${chat.id}/messages`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text, context: { workspaceId } }),
          }).then((one) => one.text());
        }
        return chat.id as string;
      },
      [where.tenant, where.api.split("/").pop() as string] as const,
    );
    await page.goto(`${where.console}/events?assistant=${made}`);
    const panel = panelOf(page);
    const log = logOf(panel);
    await expect(log).toContainText("Fernhill runs three clinics");

    // One region scrolls, the conversation, and the page does not.
    await expect.poll(() => scrolling(page)).toEqual({ panel: ["assistant"], page: false });
    // It opens at its end.
    await expect
      .poll(() => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
      .toBeLessThan(30);

    // Read up, go to Help, and back: the same place.
    await log.evaluate((el) => {
      el.scrollTop = Math.round(el.scrollHeight / 3);
    });
    await expect(panel.getByRole("button", { name: "Jump to latest" })).toBeVisible();
    const place = await log.evaluate((el) => Math.round(el.scrollTop));
    await page.getByRole("tab", { name: "Help" }).click();
    const help = page.getByRole("complementary", { name: "Help" });
    await expect(help).toBeVisible();
    await expect.poll(async () => (await scrolling(page)).page).toBe(false);
    await page.getByRole("tab", { name: "Assistant" }).click();
    await expect.poll(() => log.evaluate((el) => Math.round(el.scrollTop))).toBe(place);

    // The tabs by keyboard: Home and End move between them and focus stays on the tab.
    await page.getByRole("tab", { name: "Assistant" }).press("Home");
    await expect(page.getByRole("tab", { name: "Help" })).toBeFocused();
    await expect(page.getByRole("tab", { name: "Help" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Help" }).press("End");
    await expect(page.getByRole("tab", { name: "Assistant" })).toBeFocused();
    await expect.poll(() => log.evaluate((el) => Math.round(el.scrollTop))).toBe(place);

    // Closed and opened again: the same place.
    await page.getByRole("tab", { name: "Assistant" }).press("Escape");
    await expect(panel).toHaveCount(0);
    await page.getByRole("button", { name: "Ask the assistant" }).click();
    await expect.poll(() => log.evaluate((el) => Math.round(el.scrollTop))).toBe(place);

    // A help link from the chat: the help says where it came from, and Back to chat returns.
    // Sent from where the chat was read up to, the reply is followed to the end (#642), and its
    // place is read once it has ended: a place read while it still grows is not the one kept.
    await ask(panel, "Where is that in the help?");
    await expect(log).toContainText("Approvals are explained");
    await expect(panel.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Jump to latest" })).toHaveCount(0);
    let before = -1;
    await expect
      .poll(async () => {
        const [top, gap] = await log.evaluate((el) => [
          Math.round(el.scrollTop),
          el.scrollHeight - el.scrollTop - el.clientHeight,
        ]);
        const settled = top === before && gap < 30;
        before = top;
        return settled;
      })
      .toBe(true);
    await log.getByRole("link", { name: "the Approvals page of the help" }).last().click();
    await expect(help.getByText("Opened from your chat")).toBeVisible();
    await expectNoAxeViolations(page, `the help opened from a chat at ${width} px`);
    await help.getByRole("button", { name: "Back to chat" }).click();
    await expect(log).toBeVisible();
    await expect.poll(() => log.evaluate((el) => Math.round(el.scrollTop))).toBe(before);
    await page.context().close();
  });
}

test("#460: two cards of one reply are decided in order, the second can't be pressed first, at phone width @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya", 390);
  await page.setViewportSize({ width: 390, height: 780 });
  const panel = await newChat(page, `${where.console}/runs`);
  await ask(panel, "Draft two handbook pages");
  const cards = logOf(panel).getByRole("region", { name: "A change the assistant asks to make" });
  await expect(cards).toHaveCount(2);
  const [first, second] = [cards.nth(0), cards.nth(1)];
  await expect(first.getByRole("button", { name: "Do it" })).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );
  // The second says it comes after, and its buttons are reached but not pressed.
  await expect(second).toContainText("After the one above.");
  const later = second.getByRole("button", { name: "Do it" });
  await expect(later).toHaveAttribute("aria-disabled", "true");
  await expect(later).toHaveAccessibleDescription("After the one above.");
  await later.click({ force: true });
  await expect(second).toContainText("After the one above.");
  await expect(first.getByRole("button", { name: "Do it" })).toBeVisible();
  // The message box stays open, and says what writing again does.
  await expect(panel.getByText("Writing again sets the waiting changes aside.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expectNoAxeViolations(page, "two cards waiting in order, on a phone");

  // Decided in order: the second wakes, with the focus on its first button.
  await first.getByRole("button", { name: "Don't" }).click();
  await expect(first.locator("[data-outcome='declined']")).toBeVisible();
  await expect(later).not.toHaveAttribute("aria-disabled", "true");
  await expect(later).toBeFocused();
  await second.getByRole("button", { name: "Don't" }).click();
  await expect(logOf(panel).getByText(/Both pages are decided as you chose/)).toBeVisible();
  await expect(second.locator("[data-outcome='declined']")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Send" })).toBeVisible();
  await page.context().close();
});

test("#462: a script kept in the repository is refused a draft in words that say where it is changed, at phone width @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya", 390);
  await page.setViewportSize({ width: 390, height: 780 });
  const panel = await newChat(page, `${where.console}/scripts`);
  await ask(panel, "Retry the reminders three times");
  await expect(logOf(panel).getByText(/so I can't draft it here/)).toBeVisible();
  // No card: the refusal is the tool's answer, not the manifest's error.
  await expect(panel.getByRole("button", { name: "Do it" })).toHaveCount(0);
  const line = () => logOf(panel).locator("[data-tool='draft_resource']");
  await expect(line()).toContainText("Failed: Used draft_resource");
  expect((await get(page, `${where.api}/drafts/reminders/send`)).status).toBe(404);
  // Reloaded, the line opens on what came back: the refusal, not the manifest's error.
  await page.reload();
  await expect(logOf(panel).getByText(/so I can't draft it here/)).toBeVisible();
  const opener = line().getByRole("button", { name: "Failed: Used draft_resource" });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(opener).toHaveAttribute("aria-expanded", "true");
  // Fernhill's scripts are defined in TypeScript, whose file a bundle does not name.
  await expect(line()).toContainText(
    "`reminders/send` is kept in the repository, and is changed there and deployed: the assistant does not draft it.",
  );
  await expect(line()).not.toContainText("manifest");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expectNoAxeViolations(page, "a draft refused for a script kept in the repository");
  await page.context().close();
});

test("#767: a folder is found by its title, said by its title with its path, and its file read @fernhill @builder @assistant", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  // "Phone assistant" is in no path: only the title in Fernhill's `agent/folder.yaml` says it.
  const panel = await newChat(page, `${where.console}/scripts`);
  await ask(panel, "What is in the phone assistant folder?");
  await expect(logOf(panel).getByText(/Phone assistant \(agent\) holds/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Do it" })).toHaveCount(0);
  // It found the folder by its title, then read its file at `<folder>/folder`: two reads, in one
  // line that opens to show each.
  // The reply's last part can draw the line again as it ends, closed: open it until it stays open.
  const both = logOf(panel).getByRole("button", { name: "Read 2 things" });
  const listed = logOf(panel).locator("[data-tool='list_resources']");
  await expect(async () => {
    if ((await both.getAttribute("aria-expanded")) !== "true") await both.click();
    await expect(listed).toHaveCount(1, { timeout: 1000 });
  }).toPass();
  const read = logOf(panel).locator("[data-tool='read_resource']");
  await read.getByRole("button").first().click();
  await expect(read).toContainText("agent/folder");
  await page.context().close();
});
