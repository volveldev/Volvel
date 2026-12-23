// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApproveLink } from "./screens/ApproveLink.tsx";
import { show } from "./testing.tsx";

let calls: { method: string; url: string; body: unknown }[];
let gone: boolean;
/** The status every answer of the link has, when it is not its usual one. */
let refuse: number | undefined;

beforeEach(() => {
  calls = [];
  gone = false;
  refuse = undefined;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: address, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (address.includes("/approval-links/")) {
      if (refuse) return json({ status: refuse, detail: "Rate limit exceeded" }, refuse);
      if (gone) {
        return json({ status: 410, code: "link_expired", detail: "This link has been used." }, 410);
      }
      if (method === "POST") {
        return json({
          decision: body.decision,
          title: "Refund the Brooks family",
          approver: { name: "Bob" },
          flowRunId: "fr1",
          tenantId: "t1",
          workspaceId: "w1",
        });
      }
      return json({
        title: "Refund the Brooks family",
        detail: { amount: 120, reason: "Double charge" },
        flow: "refunds/approve",
        flowRunId: "fr1",
        workspace: { id: "w1", name: "Clinics", type: "production" },
        tenant: { id: "t1", name: "Fernhill" },
        approver: { name: "Bob" },
        waitingSince: "2026-11-15T10:00:00Z",
        expiresAt: "2026-11-17T10:00:00Z",
        test: false,
      });
    }
    return json({});
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("shows what is asked, without a sign-in, and approves with a comment", async () => {
  show(<ApproveLink token="abc123abc123abc123abc123" />);
  expect(await screen.findByRole("heading", { name: "Refund the Brooks family" })).toBeTruthy();
  expect(screen.getByText(/Fernhill · Clinics/)).toBeTruthy();
  expect(document.body.textContent).toContain("Double charge");
  expect(screen.getByText(/Asked of Bob/)).toBeTruthy();
  // Nothing was decided by opening it.
  expect(calls.every((call) => call.method === "GET")).toBe(true);
  fireEvent.change(screen.getByLabelText("Comment (needed to reject)"), {
    target: { value: "Receipt checked" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(await screen.findByRole("heading", { name: "Approved. Thank you, Bob." })).toBeTruthy();
  expect(calls.find((call) => call.method === "POST")).toEqual({
    method: "POST",
    url: "/api/v1/approval-links/abc123abc123abc123abc123",
    body: { decision: "approve", comment: "Receipt checked" },
  });
  expect(screen.getByRole("link", { name: "Open the run" }).getAttribute("href")).toBe(
    "/t/t1/workspaces/w1/runs/fr1",
  );
});

test("rejecting needs a comment", async () => {
  show(<ApproveLink token="abc123abc123abc123abc123" />);
  fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
  expect(screen.getByText(/Say why it is rejected/)).toBeTruthy();
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  fireEvent.change(screen.getByLabelText("Comment (needed to reject)"), {
    target: { value: "No receipt" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  await waitFor(() =>
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      decision: "reject",
      comment: "No receipt",
    }),
  );
  expect(await screen.findByRole("heading", { name: "Rejected. Thank you, Bob." })).toBeTruthy();
  // The same sentence as the console's approvals say about rejecting (OPS-28).
  expect(
    screen.getByText(
      /Rejecting takes the flow down its refused path, or fails the flow if it has none\./,
    ),
  ).toBeTruthy();
});

test("a link that does not work says so, and where to look instead", async () => {
  gone = true;
  show(<ApproveLink token="abc123abc123abc123abc123" />);
  expect(await screen.findByRole("heading", { name: "Nothing to decide here" })).toBeTruthy();
  expect(screen.getByRole("link", { name: /See the approvals waiting/ })).toBeTruthy();
});

test("the decided list shows each decision's comment, and which were decided from a mail", async () => {
  vi.stubGlobal("fetch", async (address: string) => {
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (address.includes("/approvals/decided")) {
      return json({
        items: [
          {
            flowRunId: "fr1",
            workspaceId: "w1",
            flow: "refunds/approve",
            node: "ask",
            title: "Refund the Brooks family",
            approved: true,
            comment: "Receipt checked",
            decidedBy: {
              id: "m2",
              label: "Bob Hale",
              text: "Bob Hale decided from the mail",
            },
            decidedAt: "2026-11-15T10:05:00Z",
            via: "email",
            waitedSeconds: 300,
          },
        ],
      });
    }
    if (address.endsWith("/workspaces")) {
      return json({ items: [{ id: "w1", name: "Clinics", type: "production" }] });
    }
    return json({ items: [] });
  });
  const { ApprovalsQueue } = await import("./screens/Operate.tsx");
  show(<ApprovalsQueue base="/tenants/t1" tenantId="t1" />);
  fireEvent.click(await screen.findByRole("radio", { name: /Decided/ }));
  expect(await screen.findByText(/Receipt checked/)).toBeTruthy();
  expect(screen.getByText("Bob Hale decided from the mail")).toBeTruthy();
});

test("#351: the decided list says who decided and how in one line: a person via AI assistant, a service account by its name", async () => {
  const decided = (title: string, via: string, comment: string | null, text: string) => ({
    flowRunId: `fr-${via}`,
    workspaceId: "w1",
    flow: "inventory/reorder",
    node: "approve",
    title,
    approved: true,
    comment,
    decidedBy: { id: "m2", label: text.replace(/ decided.*$/, ""), text },
    decidedAt: "2026-11-15T10:05:00Z",
    via,
    waitedSeconds: 300,
  });
  vi.stubGlobal("fetch", async (address: string) => {
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (address.includes("/approvals/decided")) {
      return json({
        items: [
          decided("Order 40 of SKU-118", "assistant", null, "Jane Ortiz decided via AI assistant"),
          decided(
            "Order 12 of VAC-DHPP",
            "assistant",
            "Price checked",
            "Jane Ortiz decided via AI assistant",
          ),
          decided("Order 3 of SKU-200", "mcp", null, "Nightly agent decided"),
          decided("Order 5 of SKU-300", "console", "Fine", "Jane Ortiz decided"),
        ],
      });
    }
    if (address.endsWith("/workspaces")) {
      return json({ items: [{ id: "w1", name: "Clinics", type: "production" }] });
    }
    return json({ items: [] });
  });
  const { ApprovalsQueue } = await import("./screens/Operate.tsx");
  show(<ApprovalsQueue base="/tenants/t1" tenantId="t1" />);
  fireEvent.click(await screen.findByRole("radio", { name: /Decided/ }));
  expect(await screen.findByText("Order 40 of SKU-118")).toBeTruthy();
  expect(screen.getAllByText("Jane Ortiz decided via AI assistant")).toHaveLength(2);
  // The comment is its own line; who decided is the next, never folded into it.
  expect(screen.getByText(/“Price checked”/).textContent).toBe("“Price checked”");
  expect(screen.getByText("Nightly agent decided")).toBeTruthy();
  expect(screen.getByText("Jane Ortiz decided")).toBeTruthy();
  // One line says who: there is no separate By column to repeat it.
  expect(screen.queryByRole("columnheader", { name: "By" })).toBeNull();
});

test("WLK-15: the times on the page say their zone", async () => {
  show(<ApproveLink token="abc123abc123abc123abc123" />);
  await screen.findByRole("heading", { name: "Refund the Brooks family" });
  expect(document.body.textContent).toMatch(/since \d{4}-\d\d-\d\d \d\d:\d\d:\d\d \S+\./);
  expect(document.body.textContent).toMatch(/until \d{4}-\d\d-\d\d \d\d:\d\d:\d\d \S+, or/);
});

test("past the limit, the page says there were too many tries, and Try again opens the approval", async () => {
  refuse = 429;
  show(<ApproveLink token="abc123abc123abc123abc123" />);
  expect(await screen.findByRole("heading", { name: "Too many tries" })).toBeTruthy();
  expect(screen.getByText(/Wait one minute, then try again\./)).toBeTruthy();
  expect(screen.queryByText("Nothing to decide here")).toBeNull();
  refuse = undefined;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: "Refund the Brooks family" })).toBeTruthy();
  // A decision past the limit is not lost: the page says when to press again.
  refuse = 429;
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(await screen.findByText(/Wait one minute, then press Approve again\./)).toBeTruthy();
});

test("a link that could not be checked says so, and not that there is nothing to decide", async () => {
  refuse = 503;
  show(<ApproveLink token="abc123abc123abc123abc123" />);
  expect(
    await screen.findByRole("heading", { name: "The link could not be checked" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});
