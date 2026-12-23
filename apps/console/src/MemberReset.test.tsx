// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.setConfig({ testTimeout: 20_000 });

import { InstanceMembers } from "./screens/Instance.tsx";
import { MemberList } from "./screens/Members.tsx";
import { ResetPassword } from "./screens/ResetPassword.tsx";
import { answer, show } from "./testing.tsx";

// D4: a member's password is reset with a one-time link, made from the member's row.

const base = "/tenants/t1";
let calls: { method: string; url: string; body: unknown }[];
let made: { url: string | null; expiresAt: string; emailed: boolean };
let held: string[];
let refused: string | undefined;
/** What the link's page is answered, in place of the account. */
let linkFails: number | undefined;
/** The tenants the instance's list gives Pat, as the server says them. */
let tenants: { id: string; name: string; accessOpen?: boolean }[];

beforeEach(() => {
  calls = [];
  held = ["member:write"];
  refused = undefined;
  linkFails = undefined;
  tenants = [];
  made = {
    url: "https://vx.test/reset-password/tok123tok123tok123tok123",
    expiresAt: "2026-11-23T12:00:00Z",
    emailed: false,
  };
  history.replaceState(null, "", "/t/t1/members?member=m2");
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = address.replace("/api/v1", "");
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method, url: path, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (path === "/me") {
      return json({
        principal: { type: "member", id: "m1", name: "Rae", email: "rae@acme.test" },
        instancePermissions: held,
        tenants: [],
      });
    }
    if (path.includes("/access/member/")) {
      return json({
        principal: {},
        sources: [{ id: "s", scope: { type: "tenant" }, counts: true }],
        permissions: held.map((permission) => ({ permission, sources: ["s"] })),
      });
    }
    if (method === "POST" && path.endsWith("/password-link")) {
      if (refused) return json({ status: 409, code: "conflict", detail: refused }, 409);
      return json(made, 201);
    }
    if (path.startsWith(`${base}/members`) && method === "GET") {
      return json({
        items: [
          {
            id: "m2",
            name: "Pat",
            email: "pat@acme.test",
            createdAt: "2026-01-01T00:00:00Z",
            suspended: false,
            directRoles: 1,
            groups: 0,
          },
        ],
        nextCursor: null,
      });
    }
    if (path.startsWith("/members") && method === "GET") {
      return json({
        items: [
          {
            id: "m2",
            name: "Pat",
            email: "pat@acme.test",
            createdAt: "2026-01-01T00:00:00Z",
            tenants,
          },
          {
            id: "m1",
            name: "Rae",
            email: "rae@acme.test",
            createdAt: "2026-01-01T00:00:00Z",
            tenants: [],
          },
        ],
        nextCursor: null,
      });
    }
    if (path.startsWith("/member-password-links/")) {
      if (linkFails) return json({ status: linkFails, detail: "Rate limit exceeded" }, linkFails);
      if (method === "POST") return json(null, 204);
      return json({ email: "pat@acme.test", name: "Pat", expiresAt: "2026-11-23T12:00:00Z" });
    }
    return json({ items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("a tenant's member page makes the link, says what happens first, and shows it once", async () => {
  show(<MemberList base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: "Create a password reset link" }));
  const said = await answer("Create a password reset link");
  expect(said).toContain("Create a password reset link for pat@acme.test?");
  expect(said).toContain("ends all their other sign-ins");
  expect(said).toContain("Nobody sees the password");
  await screen.findByText(/This instance sends no mail/);
  expect(calls.find((call) => call.method === "POST")?.url).toBe(
    `${base}/members/m2/password-link`,
  );
  expect(document.body.textContent).toContain(
    "https://vx.test/reset-password/tok123tok123tok123tok123",
  );
});

test("item 26: the result takes the focus on Copy, and closing it gives the focus back to the trigger", async () => {
  show(<MemberList base={base} />);
  const trigger = await screen.findByRole("button", { name: "Create a password reset link" });
  trigger.focus();
  fireEvent.click(trigger);
  await answer("Create a password reset link");
  const copy = await screen.findByRole("button", { name: "Copy the link" });
  await waitFor(() => expect(document.activeElement).toBe(copy));
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("item 29: the link's expiry says the zone it is shown in", async () => {
  show(<MemberList base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: "Create a password reset link" }));
  await answer("Create a password reset link");
  const dialog = await screen.findByRole("dialog");
  const time = dialog.querySelector("time") as HTMLElement;
  expect(time.textContent).toMatch(/\d{2}:\d{2}:\d{2} \S+$/);
});

test("item 25: an operator's own row offers no reset link and says where to change the password", async () => {
  history.replaceState(null, "", "/");
  held = ["member:write", "member:read"];
  show(<InstanceMembers />);
  await screen.findAllByText("rae@acme.test");
  const own = screen
    .getAllByRole("row")
    .find((row) => row.textContent?.includes("Rae")) as HTMLElement;
  expect(within(own).queryByRole("button", { name: "Create a password reset link" })).toBeNull();
  const others = screen
    .getAllByRole("row")
    .find((row) => row.textContent?.includes("Pat")) as HTMLElement;
  within(others).getByRole("button", { name: "Create a password reset link" });
  expect(document.body.textContent).toContain("Change your own password on the Account screen");
});

test("where mail is set up it says the link was emailed and shows none", async () => {
  made = { url: null, expiresAt: made.expiresAt, emailed: true };
  show(<MemberList base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: "Create a password reset link" }));
  await answer("Create a password reset link");
  await screen.findByText(/It was emailed to pat@acme.test/);
  expect(document.body.textContent).not.toContain("reset-password/");
});

test("a refusal is said in words, and nothing is shown", async () => {
  refused = "pat@acme.test signs in with Okta, and passwords are turned off for them.";
  show(<MemberList base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: "Create a password reset link" }));
  await answer("Create a password reset link");
  await screen.findByText(/signs in with Okta/);
  expect(document.body.textContent).not.toContain("Password reset link");
});

test("without member:write the button is off and says what it needs", async () => {
  held = ["member:read"];
  show(<MemberList base={base} />);
  await screen.findAllByText("Create a password reset link");
  const button = () =>
    screen.getAllByText("Create a password reset link")[0]?.closest("button") as HTMLButtonElement;
  await waitFor(() => expect(button().disabled).toBe(true));
});

test("the instance's All members row makes it through the instance route", async () => {
  history.replaceState(null, "", "/");
  held = ["member:write", "member:read"];
  show(<InstanceMembers />);
  fireEvent.click(await screen.findByRole("button", { name: "Create a password reset link" }));
  await answer("Create a password reset link");
  await screen.findByText(/This instance sends no mail/);
  expect(calls.find((call) => call.method === "POST")?.url).toBe("/members/m2/password-link");
});

test("the link's page sets the password once the two match, and points to sign in", async () => {
  show(<ResetPassword token="tok123tok123tok123tok123" />);
  await screen.findByRole("heading", { name: "Choose a new password" });
  expect(document.body.textContent).toContain("pat@acme.test");
  const set = screen.getByRole("button", { name: "Set password" }) as HTMLButtonElement;
  expect(set.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/^New password$/), {
    target: { value: "a-long-new-password" },
  });
  fireEvent.change(screen.getByLabelText(/New password again/), {
    target: { value: "a-long-new-password" },
  });
  fireEvent.click(set);
  await screen.findByRole("heading", { name: "Your password is set" });
  expect(calls.find((call) => call.method === "POST")?.body).toEqual({
    password: "a-long-new-password",
  });
});

test("#935: All members grays out the reset link without operator access to the member's tenants, and names them", async () => {
  history.replaceState(null, "", "/");
  held = ["member:write", "member:read"];
  tenants = [
    { id: "t1", name: "Fernhill", accessOpen: true },
    { id: "t2", name: "Oakside", accessOpen: false },
  ];
  show(<InstanceMembers />);
  const button = (await screen.findByRole("button", {
    name: "Create a password reset link",
  })) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  // It takes the focus on a wrapper, so the keyboard reaches the reason too.
  fireEvent.focus(button.parentElement as HTMLElement);
  const reason = await screen.findAllByText(/Open operator access to Oakside first/);
  expect(reason[0]?.textContent).not.toContain("Fernhill");
});

test("#935: with operator access open to each tenant the reset link can be made", async () => {
  history.replaceState(null, "", "/");
  held = ["member:write", "member:read"];
  tenants = [{ id: "t1", name: "Fernhill", accessOpen: true }];
  show(<InstanceMembers />);
  const button = (await screen.findByRole("button", {
    name: "Create a password reset link",
  })) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
});

test("#935: past the limit the link's page says so and when to try again, and tries again", async () => {
  linkFails = 429;
  show(<ResetPassword token="tok123tok123tok123tok123" />);
  await screen.findByRole("heading", { name: "Too many tries" });
  expect(document.body.textContent).toContain("Wait one minute, then try again.");
  expect(document.body.textContent).not.toContain("Nothing to set here");
  linkFails = undefined;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Choose a new password" });
});

test("#935: a link's page that could not be read does not say the link is gone", async () => {
  linkFails = 503;
  show(<ResetPassword token="tok123tok123tok123tok123" />);
  await screen.findByRole("heading", { name: "The link could not be checked" });
  screen.getByRole("button", { name: "Try again" });
});

test("#935: a link that no longer works says so, and offers no second try", async () => {
  linkFails = 410;
  show(<ResetPassword token="tok123tok123tok123tok123" />);
  await screen.findByRole("heading", { name: "Nothing to set here" });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
