// @vitest-environment happy-dom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Apps } from "./screens/Apps.tsx";
import { Branding, ContrastCheck, KIT, THEME_TOKENS } from "./screens/Branding.tsx";
import { Domains } from "./screens/Domains.tsx";
import { EndUsers } from "./screens/EndUsers.tsx";
import { answer, show } from "./testing.tsx";
import { loadInstanceTheme, refreshInstanceTheme } from "./theme.ts";

configure({ asyncUtilTimeout: 5000 });

const base = "/tenants/t1";
let calls: { method: string; url: string; body: unknown; headers: Record<string, string> }[];
let routes: Record<string, (body: unknown) => [number, unknown]>;

beforeEach(() => {
  calls = [];
  routes = {};
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://console.test");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({
      method,
      url: `${url.pathname}${url.search}`,
      body,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    const handler = routes[`${method} ${url.pathname}`];
    const [status, answer] = handler
      ? handler(body)
      : [404, { status: 404, detail: `No mock for ${method} ${url.pathname}` }];
    return new Response(answer === null ? null : JSON.stringify(answer), { status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
// A member's own settings are written in the background (which lists' descriptions they have
// read): not what these screens send.
const sent = (method: string) =>
  calls.filter((call) => call.method === method && !call.url.includes("/me/preferences"));

// ----- Apps -----

test("the apps of a workspace are listed with their addresses and who they are open to", async () => {
  routes[`GET /api/v1${base}/workspaces/w1/apps`] = () => [
    200,
    {
      items: [
        {
          id: "a1",
          path: "portal/orders",
          title: "Orders",
          description: "Customers follow their orders.",
          url: "https://apps.example.test/apps/acme/main/portal/orders/",
          domains: [
            { hostname: "orders.acme.example", url: "https://orders.acme.example/", enabled: true },
            { hostname: "old.acme.example", url: "https://old.acme.example/", enabled: false },
          ],
          files: 12,
          bytes: 348160,
          access: ["every end user", "Finance team"],
        },
        {
          id: "a2",
          path: "back-office",
          title: "Back office",
          description: null,
          url: "https://apps.example.test/apps/acme/main/back-office/",
          domains: [],
          files: 1,
          bytes: 900,
          access: [],
        },
      ],
    },
  ];
  show(<Apps root={`${base}/workspaces/w1`} />);
  const address = await screen.findByRole("link", {
    name: "apps.example.test/apps/acme/main/portal/orders/",
  });
  expect(address.getAttribute("target")).toBe("_blank");
  expect(screen.getByRole("link", { name: "orders.acme.example" }).getAttribute("href")).toBe(
    "https://orders.acme.example/",
  );
  // A hostname that is not enabled serves nothing, so it is not offered as a link.
  expect(screen.queryByRole("link", { name: "old.acme.example" })).toBeNull();
  const list = document.body.textContent ?? "";
  expect(list).toContain("every end user, Finance team");
  expect(list).toContain("Staff only");
  // The rest is in the inspector of the chosen app.
  fireEvent.click(screen.getByText("Orders"));
  const sheet = await screen.findByRole("dialog");
  expect(sheet.textContent).toContain("Customers follow their orders.");
  expect(sheet.textContent).toContain("12, 340 KB");
});

const appRow = (id: string, path: string, title: string, more: object = {}) => ({
  id,
  path,
  title,
  description: null,
  url: `https://apps.example.test/apps/acme/main/${path}/`,
  domains: [],
  files: 0,
  bytes: 0,
  access: [],
  builtWith: "builder",
  ownership: "ui",
  ...more,
});

test("APP-MP3: apps are searched, filtered by how they are built, sorted, and a console-made one is removed", async () => {
  routes[`GET /api/v1${base}/workspaces/w1/apps`] = () => [
    200,
    {
      items: [
        appRow("a1", "portal/orders", "Orders"),
        appRow("a2", "back-office", "Back office", { builtWith: "code", ownership: "code" }),
        appRow("a3", "alpha", "Alpha"),
      ],
    },
  ];
  routes[`PUT /api/v1${base}/workspaces/w1/drafts/portal/orders`] = () => [200, {}];
  show(<Apps root={`${base}/workspaces/w1`} />);
  await screen.findByText("Orders");
  // Search by title or path.
  fireEvent.input(screen.getByLabelText("Find an app"), { target: { value: "office" } });
  expect(screen.queryByText("Orders")).toBeNull();
  expect(screen.getByText("Back office")).toBeTruthy();
  fireEvent.input(screen.getByLabelText("Find an app"), { target: { value: "" } });
  // Filter by how it is built.
  fireEvent.click(screen.getByRole("radio", { name: /^In the repository/ }));
  expect(screen.queryByText("Orders")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: /^All/ }));
  // Sort by the title's header.
  fireEvent.click(
    screen.getByRole("columnheader", { name: /^App/ }).querySelector("button") as HTMLElement,
  );
  // The apps, past the folder rows (#764): folders come first, then the apps at the top.
  const titles = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .filter((row) => !row.querySelector("[data-folder]"))
      .map((row) => row.textContent ?? "");
  expect(titles()[1]).toContain("Alpha");
  // The folder portal comes first, with Orders in it.
  expect(screen.getByRole("button", { name: "portal, folder, 1 app" })).toBeTruthy();
  // A repository app is removed there; a console-made one is removed from its inspector.
  fireEvent.click(screen.getByText("Back office"));
  expect((await screen.findByRole("dialog")).textContent).toContain("Managed in the repository");
  cleanup();
  show(<Apps root={`${base}/workspaces/w1`} />);
  fireEvent.click(await screen.findByText("Orders"));
  const sheet = await screen.findByRole("dialog");
  fireEvent.click(within(sheet).getByRole("button", { name: "Delete" }));
  await answer("Delete");
  await waitFor(() =>
    expect(
      sent("PUT").find((call) => call.url.endsWith("/drafts/portal/orders"))?.body,
    ).toMatchObject({
      kind: "app",
      deleted: true,
    }),
  );
});

test("a workspace with no apps says where apps come from", async () => {
  routes[`GET /api/v1${base}/workspaces/w1/apps`] = () => [200, { items: [] }];
  show(<Apps root={`${base}/workspaces/w1`} />);
  await screen.findByText("No apps yet");
  expect(document.body.textContent).toContain("defineApp");
});

// ----- End users -----

const ada = {
  id: "u1",
  email: "ada@customer.example",
  name: "Ada",
  hasPassword: true,
  disabled: false,
  lastSignedInAt: "2026-11-10T09:00:00.000Z",
  createdAt: "2026-11-01T00:00:00.000Z",
};
const grace = { ...ada, id: "u2", email: "grace@customer.example", name: "Grace" };
const invited = { ...grace, hasPassword: false, lastSignedInAt: null as string | null };

test("inviting an end user shows the link once, and says to pass it on when no mail is sent", async () => {
  let users: (typeof invited)[] = [ada];
  routes[`GET /api/v1${base}/end-users`] = () => [200, { items: users, nextCursor: null }];
  routes[`POST /api/v1${base}/end-users`] = () => {
    users = [ada, invited];
    return [
      201,
      {
        endUser: invited,
        invitation: {
          url: "https://apps.example.test/portal/acme/invitation?token=abc",
          expiresAt: "2026-11-19T00:00:00.000Z",
          emailed: false,
        },
      },
    ];
  };
  show(<EndUsers base={base} />);
  await screen.findByText("ada@customer.example");
  expect(screen.getByText("Active")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Invite an end user" }));
  const form = (await screen.findByRole("dialog")).querySelector("form") as HTMLFormElement;
  fireEvent.input(screen.getByLabelText("Email"), { target: { value: "grace@customer.example" } });
  fireEvent.submit(form);
  await waitFor(() =>
    expect(screen.getByRole("dialog").textContent).toContain(
      "https://apps.example.test/portal/acme/invitation?token=abc",
    ),
  );
  // No name was typed, so none is sent.
  expect(sent("POST")[0]?.body).toEqual({ email: "grace@customer.example" });
  const dialog = screen.getByRole("dialog").textContent ?? "";
  expect(dialog).toContain("This instance sends no mail, so pass the link on yourself.");
  expect(dialog).toContain("It works once");
  expect(screen.getByRole("button", { name: "Copy the link" })).toBeTruthy();
  await screen.findByText("Invited");
});

test("an end user's address shows as proved, not proved, or waiting for the link", async () => {
  const waiting = { ...invited, id: "u3", email: "wes@customer.example", awaitingProof: true };
  const proved = { ...ada, emailProvedAt: "2026-11-02T10:00:00.000Z", awaitingProof: false };
  routes[`GET /api/v1${base}/end-users`] = () => [
    200,
    { items: [proved, { ...grace, emailProvedAt: null }, waiting], nextCursor: null },
  ];
  wide();
  show(<EndUsers base={base} />);
  await screen.findByText(ada.email);
  expect(screen.getAllByText("Proved")).toHaveLength(1);
  expect(screen.getAllByText("Not proved")).toHaveLength(1);
  expect(screen.getAllByText("Waiting for the link")).toHaveLength(1);
  // The inspector says when it was proved.
  fireEvent.click(screen.getByText(ada.email));
  expect(await screen.findByText("Email address")).toBeTruthy();
  expect(screen.getAllByText("Proved")).toHaveLength(2);
});

/** A wide screen: the inspector stands beside the list instead of over it. */
const wide = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

test("a link that was emailed says so and shows none, and the search is sent to the server", async () => {
  routes[`GET /api/v1${base}/end-users`] = () => [200, { items: [ada], nextCursor: null }];
  routes[`POST /api/v1${base}/end-users/u1/links`] = () => [
    201,
    {
      url: null,
      expiresAt: "2026-11-13T00:00:00.000Z",
      emailed: true,
    },
  ];
  wide();
  show(<EndUsers base={base} />);
  fireEvent.click(await screen.findByText(ada.email));
  // Ada has a password, so she is offered a reset and not a new invitation.
  expect(screen.queryByText("New invitation link")).toBeNull();
  // The same question, dialog and words as a member's link (#935).
  fireEvent.click(await screen.findByText("Create a password reset link"));
  const said = await answer("Create a password reset link");
  expect(said).toContain(`Create a password reset link for ${ada.email}?`);
  expect(said).toContain("ends all their other sign-ins");
  await waitFor(() =>
    expect(screen.getByRole("dialog").textContent).toContain(`It was emailed to ${ada.email}.`),
  );
  expect(screen.queryByText("Copy the link")).toBeNull();
  expect(sent("POST")[0]?.body).toEqual({ purpose: "reset" });

  fireEvent.input(screen.getByLabelText("Find an end user"), { target: { value: "ada" } });
  await waitFor(() =>
    expect(calls.at(-1)?.url).toBe(`/api/v1${base}/end-users?limit=50&search=ada`),
  );
});

test("an end user is disabled and deleted through their own routes, and both ask first", async () => {
  let users = [ada];
  routes[`GET /api/v1${base}/end-users`] = () => [200, { items: users, nextCursor: null }];
  routes[`PATCH /api/v1${base}/end-users/u1`] = (body) => {
    users = [{ ...ada, ...(body as { disabled: boolean }) }];
    return [200, users[0]];
  };
  routes[`DELETE /api/v1${base}/end-users/u1`] = () => {
    users = [];
    return [204, null];
  };
  wide();
  show(<EndUsers base={base} />);
  fireEvent.click(await screen.findByText(ada.email));
  fireEvent.click(await screen.findByRole("button", { name: "Disable" }));
  // Disabling signs them out of every app, so it is asked first.
  expect(await answer("Disable")).toContain(`Disable ${ada.email}?`);
  await screen.findAllByText("Disabled");
  expect(sent("PATCH")[0]?.url).toBe(`/api/v1${base}/end-users/u1`);
  expect(sent("PATCH")[0]?.body).toEqual({ disabled: true });

  // A disabled account is offered no link, and can be enabled again.
  await screen.findByRole("button", { name: "Enable" });
  expect(screen.queryByText("Create a password reset link")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(await answer("Cancel")).toContain("Their rows in tables are kept.");
  expect(sent("DELETE")).toHaveLength(0);

  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  await answer("Delete");
  await screen.findByText("No end users yet");
  expect(sent("DELETE")[0]?.url).toBe(`/api/v1${base}/end-users/u1`);
});

test("#1050: Next pressed twice goes one page on, and Previous comes back in one press", async () => {
  const person = (id: string) => ({
    id,
    email: `${id}@example.test`,
    name: id,
    status: "active",
    groups: [],
    createdAt: "2026-11-01T10:00:00.000Z",
    lastSeenAt: null,
  });
  const before = globalThis.fetch;
  let late: (() => void) | undefined;
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (address.includes("cursor=")) {
      await new Promise<void>((done) => (late = done));
      calls.push({ method: "GET", url: address, body: undefined, headers: {} });
      return new Response(JSON.stringify({ items: [person("second")], nextCursor: "c2" }));
    }
    return before(address, init);
  });
  routes[`GET /api/v1${base}/end-users`] = () => [
    200,
    { items: [person("first")], nextCursor: "c1" },
  ];
  routes[`GET /api/v1${base}/end-user-groups`] = () => [200, { items: [] }];
  show(<EndUsers base={base} />);
  await screen.findByText("first@example.test");
  const next = screen.getByRole("button", { name: "Next" });
  fireEvent.click(next);
  await waitFor(() => expect(late).toBeTruthy());
  fireEvent.click(next);
  late?.();
  await screen.findByText("second@example.test");
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  await screen.findByText("first@example.test");
});

test("the last person of the last page is deleted: the list goes to the page before", async () => {
  const person = (id: string) => ({
    id,
    email: `${id}@example.test`,
    name: id,
    status: "active",
    groups: [],
    createdAt: "2026-11-01T10:00:00.000Z",
    lastSeenAt: null,
  });
  let last = [person("second")];
  routes[`GET /api/v1${base}/end-users`] = () =>
    calls.at(-1)?.url.includes("cursor=")
      ? [200, { items: last, nextCursor: null }]
      : [200, { items: [person("first")], nextCursor: last.length > 0 ? "c1" : null }];
  routes[`GET /api/v1${base}/end-user-groups`] = () => [200, { items: [] }];
  routes[`DELETE /api/v1${base}/end-users/second`] = () => {
    last = [];
    return [204, null];
  };
  let saidNobody = false;
  const watch = new MutationObserver(() => {
    saidNobody ||= Boolean(document.body.textContent?.includes("No end users yet"));
  });
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  show(<EndUsers base={base} />);
  await screen.findByText("first@example.test");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  fireEvent.click(await screen.findByText("second@example.test"));
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  await answer("Delete");
  await screen.findByText("first@example.test");
  watch.disconnect();
  expect(saidNobody).toBe(false);
  // It is the only page now.
  await waitFor(() => expect(screen.queryByText(/^Page \d/)).toBeNull());
});

// ----- Branding -----

const portal = {
  signUp: false,
  theme: { tokens: { action: "#7c3aed" }, dark: {} },
  logo: false,
  logoVersion: null as string | null,
  mail: false,
  portalUrl: "https://apps.example.test/portal/acme/",
};

test("the kit's values written in the console are the ones in the kit's stylesheet", () => {
  const stylesheet = readFileSync(
    join(import.meta.dirname, "../../../packages/ui/src/tokens.css"),
    "utf8",
  );
  // The first block holds the light values. The dark ones are written twice, once for a
  // system set to dark and once for a person's own choice, and the two must not drift.
  const [tokens, dark, chosen] = [
    ...stylesheet.matchAll(
      /:root(?::not\(\[data-theme="light"\]\)|\[data-theme="dark"\])?\s*\{([^}]*)\}/g,
    ),
  ].map((block) =>
    Object.fromEntries(
      [...(block[1] ?? "").matchAll(/--vx-([a-z-]+):\s*([^;]+);/g)].map((line) => [
        line[1],
        line[2]?.trim(),
      ]),
    ),
  );
  expect(KIT).toEqual({ tokens, dark });
  expect(chosen).toEqual(dark);
  expect(Object.keys(KIT.tokens)).toEqual(THEME_TOKENS);
});

test("branding saves only the tokens that are set, and shows the server's error on its field", async () => {
  routes[`GET /api/v1${base}/portal`] = () => [200, portal];
  routes[`PUT /api/v1${base}/portal`] = (body) => {
    const { theme } = body as { theme: { tokens: Record<string, string> } };
    return theme.tokens.surface === "url(x)"
      ? [
          400,
          {
            status: 400,
            code: "bad_request",
            detail: "That is not a theme.",
            errors: [
              { path: "/tokens/surface", message: "must be a plain color, length or font list" },
            ],
          },
        ]
      : [200, { ...portal, theme }];
  };
  show(<Branding base={base} />);
  const action = (await screen.findByLabelText("action, light")) as HTMLInputElement;
  expect(action.value).toBe("#7c3aed");
  expect(action.placeholder).toBe("kit default");
  expect(screen.getAllByRole("textbox", { name: /, light$/ })).toHaveLength(THEME_TOKENS.length);
  expect(screen.getByRole("link", { name: portal.portalUrl })).toBeTruthy();
  expect(document.body.textContent).toContain("This instance sends no mail");
  // An override shows in its swatch, and an empty field shows the kit's own value.
  const swatch = (name: string) =>
    (document.querySelector(`[data-swatch="${name}"]`) as HTMLElement).style.background;
  expect(swatch("tokens-action")).toBe("#7c3aed");
  expect(swatch("tokens-surface")).toBe("#ffffff");
  expect(swatch("dark-surface")).toBe("#11161d");
  // The preview carries every value: the kit's, with what is typed over it.
  const preview = (scheme: string) =>
    (document.querySelector(`[data-preview="${scheme}"]`) as HTMLElement).style;
  expect(preview("light").getPropertyValue("--vx-action")).toBe("#7c3aed");
  expect(preview("dark").getPropertyValue("--vx-action")).toBe("#5cc2e6");

  fireEvent.input(screen.getByLabelText("surface, light"), { target: { value: "url(x)" } });
  fireEvent.input(screen.getByLabelText("ink, dark"), { target: { value: " #fafafa " } });
  fireEvent.input(screen.getByLabelText("line, light"), { target: { value: "   " } });
  expect(preview("dark").getPropertyValue("--vx-ink")).toBe("#fafafa");
  // The page's changes are saved together, from the bar that appeared.
  const bar = () => screen.getByRole("region", { name: "Unsaved changes" });
  fireEvent.click(within(bar()).getByRole("button", { name: "Save" }));
  expect((await screen.findByText("surface must be a plain color, length or font list")).role).toBe(
    "alert",
  );
  expect(sent("PUT")[0]?.body).toEqual({
    signUp: false,
    theme: { tokens: { action: "#7c3aed", surface: "url(x)" }, dark: { ink: "#fafafa" } },
  });

  fireEvent.input(screen.getByLabelText("surface, light"), { target: { value: "" } });
  fireEvent.click(within(bar()).getByRole("button", { name: "Save" }));
  await screen.findByText(/Branding saved/);
  expect(sent("PUT")[1]?.body).toEqual({
    signUp: false,
    theme: { tokens: { action: "#7c3aed" }, dark: { ink: "#fafafa" } },
  });
  expect(screen.queryByText("surface must be a plain color, length or font list")).toBeNull();

  // Clearing back to the kit's values is a change like any other, saved with the page.
  fireEvent.click(screen.getByRole("button", { name: "Clear back to the kit's values" }));
  await answer("Clear them");
  await waitFor(() =>
    expect((screen.getByLabelText("action, light") as HTMLInputElement).value).toBe(""),
  );
  fireEvent.click(within(bar()).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(sent("PUT")[2]?.body).toEqual({ signUp: false, theme: { tokens: {}, dark: {} } }),
  );
});

test("the sign-up setting says whether people who sign up can be proved", async () => {
  routes[`GET /api/v1${base}/portal`] = () => [200, { ...portal, signUp: true, mail: false }];
  const view = show(<Branding base={base} />);
  await screen.findByLabelText("People may create their own account");
  expect(document.body.textContent).toContain(
    "This instance sends no mail, so people who sign up cannot be proved to own their address. A table rule on email will not match them.",
  );
  view.unmount();
  routes[`GET /api/v1${base}/portal`] = () => [200, { ...portal, signUp: true, mail: true }];
  show(<Branding base={base} />);
  await screen.findByLabelText("People may create their own account");
  expect(document.body.textContent).toContain("A link is mailed to each person who signs up.");
});

test("self sign-up is saved with the page, and a logo is checked before it is sent", async () => {
  let current = portal;
  routes[`GET /api/v1${base}/portal`] = () => [200, current];
  routes[`PUT /api/v1${base}/portal`] = () => [200, current];
  routes[`PUT /api/v1${base}/portal/logo`] = () => {
    current = { ...portal, logo: true, logoVersion: "v2" };
    return [204, null];
  };
  show(<Branding base={base} />);
  fireEvent.click(await screen.findByLabelText("People may create their own account"));
  fireEvent.click(
    within(screen.getByRole("region", { name: "Unsaved changes" })).getByRole("button", {
      name: "Save",
    }),
  );
  await waitFor(() =>
    expect(sent("PUT")[0]?.body).toMatchObject({ signUp: true, theme: { dark: {} } }),
  );

  const input = screen.getByLabelText(/Upload a logo/);
  expect(input.getAttribute("accept")).toBe("image/png,image/jpeg,image/webp");
  const tooBig = new File([new Uint8Array(600 * 1024)], "big.png", { type: "image/png" });
  fireEvent.change(input, { target: { files: [tooBig] } });
  expect((await screen.findByRole("alert")).textContent).toBe(
    "That image is 600 KB. A logo can be 512 KB at most.",
  );
  fireEvent.change(input, {
    target: { files: [new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })] },
  });
  await screen.findByText("Choose a PNG, JPEG or WebP image.");
  expect(sent("PUT")).toHaveLength(1);

  const logo = new File(["png bytes"], "logo.png", { type: "image/png" });
  fireEvent.change(input, { target: { files: [logo] } });
  const image = await screen.findByAltText("The tenant's logo");
  // The address follows the logo stored, whoever put it there: a kept image is not shown (#1051).
  expect(image.getAttribute("src")).toBe(`/api/v1${base}/portal/logo?v=v2`);
  const upload = sent("PUT")[1];
  expect(upload?.url).toBe(`/api/v1${base}/portal/logo`);
  expect(upload?.headers["content-type"]).toBe("image/png");
  expect(upload?.body).toBe(logo);
});

// ----- Domains -----

const domain = {
  id: "d1",
  workspaceId: "w1",
  app: "portal/orders",
  hostname: "orders.acme.example",
  url: "https://orders.acme.example/",
  enabled: false,
  verifiedAt: null,
  checkedAt: null,
  checkError: null,
  recordGoneAt: null,
  challenge: {
    name: "_vx-challenge.orders.acme.example",
    host: "_vx-challenge.orders",
    zone: "acme.example",
    value: "vx-domain=0123abcd",
  },
  createdAt: "2026-11-12T00:00:00.000Z",
};

test("adding a hostname shows its TXT record, a check shows what is missing, and enabling unverified explains itself", async () => {
  let domains: (typeof domain)[] = [];
  routes[`GET /api/v1${base}/domains`] = () => [200, { items: domains }];
  routes[`GET /api/v1${base}/workspaces`] = () => [
    200,
    {
      items: [
        { id: "w0", name: "Dev" },
        { id: "w1", name: "Main" },
      ],
    },
  ];
  routes[`GET /api/v1${base}/workspaces/w0/apps`] = () => [200, { items: [] }];
  routes[`GET /api/v1${base}/workspaces/w1/apps`] = () => [
    200,
    { items: [{ id: "a1", path: "portal/orders", title: "Orders" }] },
  ];
  routes[`POST /api/v1${base}/domains`] = () => {
    domains = [domain];
    return [201, domain];
  };
  const missing =
    "Found the record at _vx-challenge.orders.acme.example.acme.example: your DNS provider added acme.example to the host. Set the host to _vx-challenge.orders.";
  routes[`POST /api/v1${base}/domains/d1/checks`] = () => {
    domains = [{ ...domain, checkedAt: "2026-11-12T10:00:00.000Z", checkError: missing } as never];
    return [200, domains[0]];
  };
  routes[`PATCH /api/v1${base}/domains/d1`] = () => [
    409,
    {
      status: 409,
      code: "domain_not_verified",
      detail: "Create the DNS TXT record and run a check first.",
    },
  ];
  routes[`DELETE /api/v1${base}/domains/d1`] = () => {
    domains = [];
    return [204, null];
  };

  show(<Domains base={base} />);
  await screen.findByText("No hostnames yet");
  expect(document.body.textContent).toContain("Volvel issues none");
  fireEvent.click(screen.getAllByRole("button", { name: "Add a hostname" })[0] as HTMLElement);
  await screen.findByRole("dialog");
  // The first workspace has no app to serve, so nothing can be added there.
  await screen.findByText(/This workspace has no apps/);
  expect((screen.getByRole("button", { name: "Add hostname" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.change(screen.getByLabelText("Workspace"), { target: { value: "w1" } });
  await screen.findByRole("option", { name: "Orders (portal/orders)" });
  fireEvent.input(screen.getByLabelText("Hostname"), {
    target: { value: " orders.acme.example " },
  });
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "Add hostname" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  fireEvent.submit(screen.getByLabelText("Hostname").closest("form") as HTMLFormElement);

  await screen.findByText("_vx-challenge.orders");
  expect(sent("POST")[0]?.body).toEqual({
    workspaceId: "w1",
    app: "portal/orders",
    hostname: "orders.acme.example",
  });
  // The dialog that added it is on its way out while this one opens.
  const details = () => screen.getAllByRole("dialog").at(-1)?.textContent ?? "";
  expect(details()).toContain("vx-domain=0123abcd");
  expect(details()).toContain("Not checked yet.");
  // The host as most providers want it, the full name beside it, the zone it is relative to.
  expect(details()).toContain("Type");
  expect(details()).toContain("TXT");
  expect(details()).toContain("Host");
  expect(details()).toContain("_vx-challenge.orders.acme.example");
  expect(details()).toContain("full name");
  expect(details()).toContain("acme.example");
  expect(details()).toContain("use the full name");
  expect(screen.getByRole("button", { name: "Copy host" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy full name" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy value" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Check now" }));
  await waitFor(() => expect(details()).toContain(missing));
  expect(sent("POST")[1]?.url).toBe(`/api/v1${base}/domains/d1/checks`);

  fireEvent.click(screen.getByRole("button", { name: "Enable" }));
  await waitFor(() => expect(details()).toContain("This hostname is not verified yet"));
  expect(sent("PATCH")[0]?.body).toEqual({ enabled: true });
  expect(details()).toContain("ask an operator of this instance");

  // The list behind the dialog shows the same state.
  const row = (await screen.findByRole("button", { name: /Details/, hidden: true })).closest("tr");
  expect(row?.textContent).toContain("Main");
  expect(row?.textContent).toContain("Not verified");
  expect(row?.textContent).toContain(missing);

  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(await answer("Remove")).toContain("sign-ins made at that hostname end");
  await screen.findByText("No hostnames yet");
  expect(sent("DELETE")[0]?.url).toBe(`/api/v1${base}/domains/d1`);
});

test("turning a served hostname off says what stops, and asks first (GOV-35)", async () => {
  const serving = {
    ...domain,
    enabled: true,
    verifiedAt: "2026-11-01T10:00:00.000Z",
    checkedAt: "2026-11-12T10:00:00.000Z",
  };
  routes[`GET /api/v1${base}/domains`] = () => [200, { items: [serving] }];
  routes[`GET /api/v1${base}/workspaces`] = () => [200, { items: [] }];
  routes[`PATCH /api/v1${base}/domains/d1`] = () => [200, { ...serving, enabled: false }];
  show(<Domains base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: /Details/, hidden: true }));
  fireEvent.click(await screen.findByRole("button", { name: "Disable" }));
  const said = await answer("Cancel");
  expect(said).toContain("Turn off orders.acme.example?");
  expect(said).toContain("stops answering");
  await waitFor(() => expect(screen.queryByText(/Turn off orders/)).toBeNull());
  expect(sent("PATCH")).toHaveLength(0);
  fireEvent.click(await screen.findByRole("button", { name: "Disable" }));
  await answer("Turn off");
  await waitFor(() => expect(sent("PATCH")[0]?.body).toEqual({ enabled: false }));
});

test("round 5: a hostname breaks at its dots when the column is narrow, never inside a word", async () => {
  routes[`GET /api/v1${base}/domains`] = () => [
    200,
    { items: [{ ...domain, hostname: "fernhill.localhost", enabled: true }] },
  ];
  routes[`GET /api/v1${base}/workspaces`] = () => [200, { items: [] }];
  show(<Domains base={base} />);
  const link = await screen.findByRole("link", { name: /fernhill/ });
  // One <wbr> after the dot: a break opportunity that is not a character, so copying keeps the name whole.
  expect(link.querySelectorAll("wbr")).toHaveLength(1);
  expect(link.textContent).toBe("fernhill.localhost");
  expect(link.className).not.toContain("break-words");
  cleanup();
  routes[`GET /api/v1${base}/domains`] = () => [200, { items: [{ ...domain, enabled: false }] }];
  show(<Domains base={base} />);
  const name = (await screen.findAllByText(/orders/)).find((one) => one.querySelector("wbr"));
  expect(name?.querySelectorAll("wbr").length).toBeGreaterThan(0);
});

test("a hostname an operator enabled without proof says it serves, though nothing proves the name is the tenant's", async () => {
  const unproved = { ...domain, enabled: true, verifiedAt: null };
  routes[`GET /api/v1${base}/domains`] = () => [200, { items: [unproved] }];
  routes[`GET /api/v1${base}/workspaces`] = () => [200, { items: [] }];
  show(<Domains base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: /Details/, hidden: true }));
  const sheet = (await screen.findAllByRole("dialog")).at(-1)?.textContent ?? "";
  expect(sheet).toContain("Serving, though the name is not verified");
  expect(sheet).toContain("An operator of this instance enabled it");
});

test("a member who may not change hostnames is told so, and the way to add one is off (GOV-37)", async () => {
  routes["GET /api/v1/me"] = () => [
    200,
    {
      principal: { type: "member", id: "m1", name: "Rae", email: null },
      instancePermissions: [],
      tenants: [],
    },
  ];
  routes[`GET /api/v1${base}/access/member/m1`] = () => [
    200,
    { principal: {}, sources: [], permissions: [{ permission: "domain:read" }] },
  ];
  routes[`GET /api/v1${base}/domains`] = () => [200, { items: [] }];
  routes[`GET /api/v1${base}/workspaces`] = () => [200, { items: [] }];
  show(<Domains base={base} />);
  await screen.findByText(/You can see this tenant's hostnames, not change it/);
  const add = screen.getAllByRole("button", { name: "Add a hostname" })[0] as HTMLButtonElement;
  expect(add.disabled).toBe(true);
});

test("a hostname can serve the portal and every app, even from a workspace with no app chosen", async () => {
  let domains: (typeof domain)[] = [];
  routes[`GET /api/v1${base}/domains`] = () => [200, { items: domains }];
  routes[`GET /api/v1${base}/workspaces`] = () => [200, { items: [{ id: "w0", name: "Dev" }] }];
  routes[`GET /api/v1${base}/workspaces/w0/apps`] = () => [200, { items: [] }];
  routes[`POST /api/v1${base}/domains`] = () => {
    domains = [{ ...domain, workspaceId: "w0", app: "", hostname: "apps.acme.example" }];
    return [201, domains[0]];
  };
  show(<Domains base={base} />);
  await screen.findByText("No hostnames yet");
  fireEvent.click(screen.getAllByRole("button", { name: "Add a hostname" })[0] as HTMLElement);
  fireEvent.change(await screen.findByLabelText("Serves"), { target: { value: "portal" } });
  expect(screen.queryByLabelText("App")).toBeNull();
  fireEvent.input(screen.getByLabelText("Hostname"), { target: { value: "apps.acme.example" } });
  fireEvent.submit(screen.getByLabelText("Hostname").closest("form") as HTMLFormElement);
  await waitFor(() =>
    expect(sent("POST")[0]?.body).toEqual({
      workspaceId: "w0",
      app: "",
      hostname: "apps.acme.example",
    }),
  );
  const row = (await screen.findByRole("button", { name: /Details/, hidden: true })).closest("tr");
  expect(row?.textContent).toContain("The portal and every app");
});

test("a hostname whose record is gone is not shown as plainly verified, and says what not serving means (GOV-24, GOV-25)", async () => {
  const gone = {
    ...domain,
    verifiedAt: "2026-11-01T10:00:00.000Z",
    checkedAt: "2026-11-12T10:00:00.000Z",
    checkError: "No TXT record _vx-challenge.orders.acme.example was found.",
    recordGoneAt: "2026-11-10T10:00:00.000Z",
  };
  let domains: object[] = [gone];
  routes[`GET /api/v1${base}/domains`] = () => [200, { items: domains }];
  routes[`GET /api/v1${base}/workspaces`] = () => [200, { items: [] }];
  show(<Domains base={base} />);
  const details = await screen.findByRole("button", { name: /Details/, hidden: true });
  const row = details.closest("tr") as HTMLElement;
  expect(row.textContent).toContain("record gone since");
  fireEvent.click(details);
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).not.toContain("Record created and found");
  expect(dialog.textContent).toContain("Verified");
  expect(dialog.textContent).toContain("has not been found since");
  // Verified and not enabled: it serves nothing.
  expect(dialog.textContent).toContain("not served here");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  // Not verified and not enabled: the name opens this instance's own address.
  domains = [{ ...domain }];
  cleanup();
  show(<Domains base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: /Details/, hidden: true }));
  expect((await screen.findByRole("dialog")).textContent).toContain("opens this instance");
});

// ----- The console's own colors -----

test("the instance's stylesheet is loaded once, never a tenant's, and again after a save", () => {
  // The test browser fetches no stylesheets. Without this it reports each one as an error.
  const browser = window as unknown as {
    happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } };
  };
  browser.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
  const links = () =>
    [...document.head.querySelectorAll('link[rel="stylesheet"]')].map((link) =>
      link.getAttribute("href"),
    );
  loadInstanceTheme();
  loadInstanceTheme();
  expect(links()).toEqual(["/api/v1/instance/theme.css"]);
  refreshInstanceTheme();
  expect(links()[0]).toMatch(/^\/api\/v1\/instance\/theme\.css\?saved=\d+$/);
  expect(links().some((href) => href?.includes("/tenants/"))).toBe(false);
  for (const link of document.head.querySelectorAll("link[data-instance-theme]")) link.remove();
});

test("a branding preview says which colors would be hard to read, and still lets them be saved", () => {
  const { rerender } = render(<ContrastCheck values={KIT.tokens} />);
  expect(screen.getByText("Every pair checked is easy to read.")).toBeTruthy();
  rerender(<ContrastCheck values={{ ...KIT.tokens, "ink-subtle": "#9aa4b0" }} />);
  expect(screen.getByText("4 pairs are hard to read:")).toBeTruthy();
  expect(screen.getAllByText(/needs 4\.5/, { selector: "li" })).toHaveLength(4);
  rerender(<ContrastCheck values={{ ...KIT.dark, ...KIT.tokens, "line-control": "#d3dae2" }} />);
  expect(screen.getByText("2 pairs are hard to read:")).toBeTruthy();
});

test("the contrast check reads any color, and says which pairs it could not check (GOV-22)", () => {
  const every = (value: string) =>
    Object.fromEntries(Object.keys(KIT.tokens).map((token) => [token, value]));
  // Every token the same color is not easy to read, whatever way the color is written.
  for (const white of ["white", "hsl(0 0% 100%)", "#ffffffff", "rgb(255 255 255)"]) {
    const { unmount } = render(<ContrastCheck values={{ ...KIT.tokens, ...every(white) }} />);
    expect(screen.queryByText("Every pair checked is easy to read.")).toBeNull();
    expect(screen.getByText(/pairs are hard to read/)).toBeTruthy();
    unmount();
  }
  // A faint ink is judged as the faint ink it is, not as solid black.
  render(
    <ContrastCheck
      values={{ ...KIT.tokens, ink: "rgba(0,0,0,0.05)", canvas: "#ffffff", surface: "#ffffff" }}
    />,
  );
  expect(screen.getAllByText(/hard to read/).length).toBeGreaterThan(0);
  cleanup();
  // A value the check cannot read is said, not passed.
  render(<ContrastCheck values={{ ...KIT.tokens, ink: "var(--brand)" }} />);
  expect(screen.queryByText("Every pair checked is easy to read.")).toBeNull();
  expect(screen.getByText(/could not be checked/)).toBeTruthy();
  expect(screen.getAllByText(/var\(--brand\)/).length).toBeGreaterThan(0);
});

test("the end users screen keeps its search and the person open in the address, and Back closes them first", async () => {
  routes[`GET /api/v1${base}/end-users`] = () => [200, { items: [ada], nextCursor: null }];
  routes[`GET /api/v1${base}/end-users/u1`] = () => [200, ada];
  wide();
  history.replaceState(null, "", "/t/t1/end-users?q=ada");
  show(<EndUsers base={base} />);
  // A reload, or a link, comes back to the same search.
  expect((await screen.findByLabelText("Find an end user")) as HTMLInputElement).toHaveProperty(
    "value",
    "ada",
  );
  fireEvent.click(await screen.findByText(ada.email));
  await waitFor(() => expect(new URLSearchParams(location.search).get("user")).toBe("u1"));
  history.back();
  await waitFor(() => expect(new URLSearchParams(location.search).get("user")).toBeNull());
  expect(location.pathname).toBe("/t/t1/end-users");
  expect(new URLSearchParams(location.search).get("q")).toBe("ada");
  history.replaceState(null, "", "/");
});

test("#856: an end user read alone, past the page shown, closes with Close", async () => {
  routes[`GET /api/v1${base}/end-users`] = () => [200, { items: [ada], nextCursor: "NTA" }];
  routes[`GET /api/v1${base}/end-users/u2`] = () => [200, grace];
  wide();
  history.replaceState(null, "", "/t/t1/end-users?user=u2");
  show(<EndUsers base={base} />);
  const inspector = await screen.findByRole("complementary");
  expect(await within(inspector).findByText(grace.email)).toBeTruthy();
  fireEvent.click(within(inspector).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
  expect(new URLSearchParams(location.search).get("user")).toBeNull();
  history.replaceState(null, "", "/");
});

test("a hostname is pointed at another app, or at the portal, without being removed (GOV-P6)", async () => {
  let domains: (typeof domain)[] = [domain];
  routes[`GET /api/v1${base}/domains`] = () => [200, { items: domains }];
  routes[`GET /api/v1${base}/workspaces`] = () => [200, { items: [{ id: "w1", name: "Main" }] }];
  routes[`GET /api/v1${base}/workspaces/w1/apps`] = () => [
    200,
    {
      items: [
        { id: "a1", path: "portal/orders", title: "Orders" },
        { id: "a2", path: "portal/billing", title: "Billing" },
      ],
    },
  ];
  routes[`PATCH /api/v1${base}/domains/d1`] = (body) => {
    domains = [{ ...domain, app: (body as { app: string }).app }];
    return [200, domains[0]];
  };
  show(<Domains base={base} />);
  fireEvent.click(await screen.findByRole("button", { name: /Details/, hidden: true }));
  const dialog = await screen.findByRole("dialog");
  const change = (await within(dialog).findByRole("button", {
    name: "Change what it serves",
  })) as HTMLButtonElement;
  // Nothing is different yet, so nothing can be sent.
  expect(change.disabled).toBe(true);
  const app = (await within(dialog).findByLabelText("App")) as HTMLSelectElement;
  await within(dialog).findByRole("option", { name: "Billing (portal/billing)" });
  expect(app.value).toBe("portal/orders");
  fireEvent.change(app, { target: { value: "portal/billing" } });
  expect(change.disabled).toBe(false);
  fireEvent.click(change);
  await waitFor(() => expect(sent("PATCH")[0]?.body).toEqual({ app: "portal/billing" }));
  await waitFor(() => expect(document.body.textContent).toContain("Serves portal/billing"));

  fireEvent.change(await within(dialog).findByLabelText("Serves"), { target: { value: "portal" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Change what it serves" }));
  await waitFor(() => expect(sent("PATCH")[1]?.body).toEqual({ app: "" }));
  await waitFor(() => expect(document.body.textContent).toContain("The portal and every app"));
});

test("an app that is opened is remembered for the palette's Recent list", async () => {
  routes[`GET /api/v1${base}/workspaces/w1/apps`] = () => [
    200,
    {
      items: [
        {
          id: "a2",
          path: "back-office",
          title: "Back office",
          description: null,
          url: "https://apps.example.test/apps/acme/main/back-office/",
          domains: [],
          files: 1,
          bytes: 900,
          access: [],
        },
      ],
    },
  ];
  routes["PUT /api/v1/me/recent-items"] = () => [204, null];
  show(<Apps root={`${base}/workspaces/w1`} />);
  fireEvent.click(await screen.findByText("Back office"));
  await waitFor(() =>
    expect(calls.find((one) => one.url === "/api/v1/me/recent-items")?.body).toEqual({
      tenantId: "t1",
      workspaceId: "w1",
      kind: "app",
      ref: "back-office",
    }),
  );
});

test("w-builder 1: an app named in the address by its path (as the palette's Recent list has it) opens", async () => {
  routes[`GET /api/v1${base}/workspaces/w1/apps`] = () => [
    200,
    {
      items: [appRow("a1", "portal/orders", "Orders"), appRow("a2", "back-office", "Back office")],
    },
  ];
  history.replaceState(null, "", "/?app=portal%2Forders");
  show(<Apps root={`${base}/workspaces/w1`} />);
  const sheet = await screen.findByRole("dialog");
  expect(sheet.textContent).toContain("Orders");
  expect(sheet.textContent).toContain("portal/orders");
  history.replaceState(null, "", "/?app=a2");
  cleanup();
  show(<Apps root={`${base}/workspaces/w1`} />);
  expect((await screen.findByRole("dialog")).textContent).toContain("Back office");
  history.replaceState(null, "", "/");
});

test("a second click makes no second link for an end user", async () => {
  // Someone with no password yet is offered an invitation, which asks nothing first.
  routes[`GET /api/v1${base}/end-users`] = () => [200, { items: [invited], nextCursor: null }];
  routes[`POST /api/v1${base}/end-users/u2/links`] = () => [
    201,
    { url: "https://x.test/link", expiresAt: "2026-11-13T00:00:00.000Z", emailed: false },
  ];
  wide();
  show(<EndUsers base={base} />);
  fireEvent.click(await screen.findByText(invited.email));
  const make = await screen.findByRole("button", { name: "New invitation link" });
  fireEvent.click(make);
  fireEvent.click(make);
  await screen.findByRole("dialog");
  expect(sent("POST")).toHaveLength(1);
});

test("a reset link that is being made is not asked for again", async () => {
  routes[`GET /api/v1${base}/end-users`] = () => [200, { items: [ada], nextCursor: null }];
  routes[`POST /api/v1${base}/end-users/u1/links`] = () => [
    201,
    { url: "https://x.test/link", expiresAt: "2026-11-13T00:00:00.000Z", emailed: false },
  ];
  wide();
  show(<EndUsers base={base} />);
  // The link's answer is held back, so that it is still being made when the button is pressed again.
  const served = globalThis.fetch;
  let arrive = () => {};
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const answered = await served(address, init);
    if (init?.method === "POST") await held;
    return answered;
  });
  fireEvent.click(await screen.findByText(ada.email));
  const name = "Create a password reset link";
  fireEvent.click(await screen.findByRole("button", { name }));
  await answer(name);
  await waitFor(() => expect(sent("POST")).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole("dialog")).toBeNull();
  arrive();
  expect((await screen.findByRole("dialog")).textContent).toContain("https://x.test/link");
  expect(sent("POST")).toHaveLength(1);
});

test("a refused link is said in the end user's panel, and on the page once the panel is closed", async () => {
  routes[`GET /api/v1${base}/end-users`] = () => [200, { items: [ada, grace], nextCursor: null }];
  routes[`POST /api/v1${base}/end-users/u1/links`] = () => [
    503,
    { status: 503, detail: "The database did not answer." },
  ];
  // A narrow screen: the panel is a sheet over the list.
  show(<EndUsers base={base} />);
  fireEvent.click(await screen.findByText(ada.email));
  const name = "Create a password reset link";
  fireEvent.click(await screen.findByRole("button", { name }));
  await waitFor(() => expect(screen.getByText(`${name} for ${ada.email}?`)).toBeTruthy());
  const question = screen.getByText(`${name} for ${ada.email}?`).closest('[role="dialog"]');
  fireEvent.click(within(question as HTMLElement).getByRole("button", { name }));
  const said = await screen.findByText("The database did not answer.");
  expect(said.closest('[role="dialog"]')?.textContent).toContain(ada.email);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(screen.getByText("The database did not answer.").closest('[role="dialog"]')).toBeNull(),
  );
});
