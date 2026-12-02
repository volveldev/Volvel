import { asPerson } from "./as.ts";
import { fernhillTenant } from "./fernhill.ts";
import { type Browser, expect, type Locator, type Page, test } from "./test.ts";
import { expectNoAxeViolations } from "./visual.ts";

/**
 * The assistant (0.9, #270), walked on Fernhill with the scripted provider, so CI needs no
 * provider's key. The seed (`examples/fernhill/setup/setup.mjs`) turns it on when the instance
 * offers that provider (`ASSISTANT_SCRIPTS_DIR`, as CI's docker run sets), and gives it to Maya,
 * Rowan and Devi; Amara has none of it. What each message is answered with is in
 * `examples/fernhill/setup/assistant-scripts/fernhill.json`, matched on the words sent.
 *
 * The specs hold to what #269 (the cards, their results and the past chats) must keep: the
 * composer "Message the assistant", Send and Stop, the change's **Do it** and **Don't**, New chat,
 * the "Assistant" panel and its `data-assistant-panel` placement. The run link, "Open the draft",
 * the activity lines and the chats list are #269's to add here.
 */

const TENANT = fernhillTenant();

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
const get = (page: Page, path: string): Promise<any> =>
  page.evaluate(async (path) => {
    const response = await fetch(`/api/v1${path}`);
    return { status: response.status, body: response.ok ? await response.json() : null };
  }, path);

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

/** Sends a message from the composer, as a person does, with Enter. */
async function ask(panel: Locator, text: string) {
  const composer = panel.getByRole("textbox", { name: "Message the assistant" });
  await composer.fill(text);
  await composer.press("Enter");
}

/** The new chat's address: the panel opens a conversation once its first message made it. */
async function newChat(page: Page, at: string) {
  await page.goto(`${at}?assistant=`);
  const panel = panelOf(page);
  await expect(panel.getByRole("textbox", { name: "Message the assistant" })).toBeFocused();
  return panel;
}

test.describe.configure({ mode: "serial" });

test("Maya sees the assistant set up on its screen, with what it used @fernhill @access", async ({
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

test("a question about the open flow is answered as it streams, and Stop ends one @fernhill @builder", async ({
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

  // A read runs at once: no change to confirm.
  await ask(panel, "Which stock is low?");
  await expect(logOf(panel).getByText(/five stock lines with the least on hand/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Do it" })).toHaveCount(0);
  await page.context().close();
});

test("a start waits for Do it, and the approval it waits on is decided the same way @fernhill @operate", async ({
  browser,
}) => {
  const { page, where } = await as(browser, "maya");
  const panel = await newChat(page, `${where.console}/runs`);
  await ask(panel, "Reorder the lowest line");
  const doIt = panel.getByRole("button", { name: "Do it" });
  await expect(doIt).toBeVisible();
  await expect(logOf(panel).getByText(/^Start `inventory\/reorder` with line /)).toBeVisible();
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
  await expect(
    logOf(panel).getByText(/^Approve "Approve a stock order" in `inventory\/reorder`/),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/Approved\. The flow goes on/)).toBeVisible({
    timeout: 60_000,
  });
  // Approved, the flow places the order and ends.
  await expect
    .poll(async () => (await get(page, `${where.api}/flow-runs/${started.id}`)).body?.status, {
      timeout: 60_000,
    })
    .toBe("succeeded");
  await page.context().close();
});

test("a declined change starts nothing @fernhill @operate", async ({ browser }) => {
  const { page, where } = await as(browser, "maya");
  const before = (await get(page, `${where.api}/flow-runs?flow=inventory/reorder&limit=50`)).body
    .items.length;
  const panel = await newChat(page, `${where.console}/runs`);
  await ask(panel, "Order more of the lowest line");
  await panel.getByRole("button", { name: "Don't" }).click();
  await expect(logOf(panel).getByText(/Understood\. Nothing was started/)).toBeVisible();
  await expect(logOf(panel).getByText("You declined.")).toBeVisible();
  const after = (await get(page, `${where.api}/flow-runs?flow=inventory/reorder&limit=50`)).body
    .items.length;
  expect(after).toBe(before);
  await page.context().close();
});

test("a flow is drafted, and nothing is deployed @fernhill @builder", async ({ browser }) => {
  const { page, where } = await as(browser, "maya");
  const panel = await newChat(page, `${where.console}/flows`);
  await ask(panel, "Draft a flow for large orders");
  await expect(
    logOf(panel).getByText(/^Save a draft of (the flow )?`assistant\/large-orders`/),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Do it" }).click();
  await expect(logOf(panel).getByText(/The draft is saved\. Nothing is deployed/)).toBeVisible();
  const draft = await get(page, `${where.api}/drafts/assistant/large-orders`);
  expect(draft.status).toBe(200);
  const live = await get(page, `${where.api}/resources/assistant/large-orders`);
  expect(live.status).toBe(404);
  await page.context().close();
});

test("Amara, who was not given it, sees no button, and its address says why @fernhill @access", async ({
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

test("the panel lies beside, over the edge and over the whole screen, as the help does @fernhill @builder", async ({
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
  await panel.getByRole("button", { name: "Close the assistant" }).click();
  await expect(panel).toHaveCount(0);
  await page.context().close();
});

test("on a phone, a question, a confirmed start and a draft, end to end @fernhill @builder", async ({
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
  await page.context().close();
});
