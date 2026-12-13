// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Release } from "./screens/Release.tsx";
import { show } from "./testing.tsx";

/**
 * #726: the deploy check says it is checking, and never shows the last answer as the new one. Each
 * answer to `changes/preview` is held until the test lets it go, so a slow check, and two answers
 * that arrive out of order, can be made.
 */
const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";
const review = () => (
  <Release
    base="/tenants/t1"
    root={root}
    link={link}
    workspace={{ id: "w1", name: "Clinics dev", type: "dev", linkedWorkspaceId: null }}
    step="review"
    reload={() => {}}
  />
);
const drafts = [
  { path: "orders/sync", kind: "script", change: "update", deleted: false, revision: 3 },
  { path: "orders/size", kind: "variable", change: "create", deleted: false, revision: 1 },
].map((one) => ({ ...one, updatedAt: new Date().toISOString() }));
const refused = {
  possible: false,
  refusal: {
    code: "validation_failed",
    detail: "The code written in the console does not build.",
    errors: [{ path: "orders/sync.script.ts:2", message: 'Unexpected ";"' }],
  },
  summary: null,
};
const fine = (created: number) => ({
  possible: true,
  refusal: null,
  summary: { created, updated: 0, deleted: 0, data: [], changes: [] },
});

/** The asks for the check, by address, each answered when the test says. */
let asks: { url: string; answer: (value: unknown, status?: number) => void }[];

beforeEach(() => {
  asks = [];
  vi.stubGlobal("fetch", (address: string) => {
    if (!address.includes("/changes/preview")) {
      return Promise.resolve(new Response(JSON.stringify({ items: drafts }), { status: 200 }));
    }
    return new Promise<Response>((resolve) => {
      asks.push({
        url: address,
        answer: (value, status = 200) => resolve(new Response(JSON.stringify(value), { status })),
      });
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const deployButton = () =>
  screen.getByRole("button", { name: /^(Deploy|Checking)/ }) as HTMLButtonElement;
/** Whether the words are drawn as the answer: in the page, and not in the dimmed last check. */
const current = (words: RegExp) =>
  screen.queryAllByText(words).some((one) => one.closest("[data-last-check]") === null);
const asked = (only: string) => asks.filter((one) => one.url.endsWith(only));

test("a slow check after the choice changes says Checking, dims the old refusal and holds Deploy", async () => {
  show(review());
  await waitFor(() => expect(asks.length).toBe(1));
  asks[0]?.answer(refused);
  await screen.findByText(/These changes cannot be deployed yet\./);
  expect(current(/These changes cannot be deployed yet\./)).toBe(true);
  expect(deployButton().disabled).toBe(true);

  // A new choice: its check is slow.
  fireEvent.click(screen.getByLabelText("Select orders/size"));
  await waitFor(() => expect(asked("?paths=orders%2Fsize").length).toBe(1));
  // After a moment, it says so; the old refusal is kept only as the last check, dimmed and inert.
  await screen.findByText("Checking 1 change…", undefined, { timeout: 2000 });
  expect(current(/These changes cannot be deployed yet\./)).toBe(false);
  const last = document.querySelector("[data-last-check]") as HTMLElement;
  expect(last.hasAttribute("inert")).toBe(true);
  expect(last.textContent).toContain("Last check");
  // The button waits, and says why; a press does nothing.
  const waiting = deployButton();
  expect(waiting.textContent).toContain("Checking…");
  expect(waiting.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(waiting);

  asked("?paths=orders%2Fsize")[0]?.answer(fine(1));
  await screen.findByText(/Deploying creates 1, changes 0 and removes 0\./);
  expect(screen.queryByText(/These changes cannot be deployed yet\./)).toBeNull();
  expect(document.querySelector("[data-last-check]")).toBeNull();
  await waitFor(() => expect(deployButton().textContent).toBe("Deploy 1 selected draft"));
  expect(deployButton().disabled).toBe(false);
  // The live region heard the answer, in a few words.
  expect(document.body.textContent).toContain("Ready to deploy 1 change.");
});

test("a late answer to an earlier choice never replaces the answer to the newer one", async () => {
  show(review());
  await waitFor(() => expect(asks.length).toBe(1));
  asks[0]?.answer(fine(2));
  await screen.findByText(/Deploying creates 2, changes 0/);

  // First choice, then a second, before either is answered.
  fireEvent.click(screen.getByLabelText("Select orders/size"));
  await waitFor(() => expect(asked("?paths=orders%2Fsize").length).toBe(1));
  fireEvent.click(screen.getByLabelText("Select orders/sync"));
  await waitFor(() => expect(asks.some((one) => one.url.includes("orders%2Fsync"))).toBe(true));
  const newer = asks.find((one) => one.url.includes("orders%2Fsync")) as (typeof asks)[number];
  // The newer answers first: it refuses.
  newer.answer(refused);
  await screen.findByText(/These changes cannot be deployed yet\./);
  // The earlier one answers late: it would allow the deploy. It is not shown, nor obeyed.
  asked("?paths=orders%2Fsize")[0]?.answer(fine(1));
  await new Promise((wait) => setTimeout(wait, 50));
  expect(current(/These changes cannot be deployed yet\./)).toBe(true);
  expect(screen.queryByText(/Deploying creates 1,/)).toBeNull();
  expect(deployButton().disabled).toBe(true);
});

test("a check that fails to run says so, with Retry, and never reads as cannot be deployed", async () => {
  show(review());
  await waitFor(() => expect(asks.length).toBe(1));
  asks[0]?.answer({ code: "internal", detail: "The server is restarting." }, 503);
  await screen.findByText(/Could not load the deploy check\./, undefined, { timeout: 3000 });
  expect(screen.queryByText(/cannot be deployed/)).toBeNull();
  expect(deployButton().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /Try again|Retry/ }));
  await waitFor(() => expect(asks.length).toBe(2));
  asks[1]?.answer(fine(2));
  await screen.findByText(/Deploying creates 2, changes 0/);
});
