// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Dashboards } from "./screens/Dashboards.tsx";
import { MemberList } from "./screens/Members.tsx";
import { Overview } from "./screens/Overview.tsx";
import { Release } from "./screens/Release.tsx";
import { TenantOverview } from "./screens/TenantOverview.tsx";
import { show } from "./testing.tsx";

// A part of a screen is asked for only by someone who may read it (#1279): to anyone else the server
// answers 403, and the browser logs an error for each. The screen says that they may not see it.

const base = "/tenants/t1";
const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";
const workspace = {
  id: "w1",
  slug: "dev",
  name: "Dev",
  type: "dev" as const,
  linkedWorkspaceId: null,
  triggersPaused: false,
};
const member = {
  id: "m2",
  email: "bo@acme.test",
  name: "Bo",
  suspended: false,
  createdAt: "2026-01-02T03:04:05Z",
};

let asked: string[];
let answers: Record<string, unknown>;
/** What the person holds, in the workspace and at the tenant. */
let holds: string[];
/** Whether the server says what they hold. */
let known: boolean;

beforeEach(() => {
  asked = [];
  answers = {
    [`${root}/run-stats`]: { succeeded: 0, failed: 0, running: 0, medianSeconds: null, hours: [] },
  };
  holds = [];
  known = true;
  history.replaceState(null, "", "/");
  vi.stubGlobal("fetch", async (address: string) => {
    const path = address.replace("/api/v1", "");
    asked.push(path.split("?")[0] as string);
    const body = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (path === "/me") {
      return body({
        principal: { type: "member", id: "m1", name: "Rae", email: "rae@acme.test" },
        instancePermissions: [],
        tenants: [{ id: "t1", slug: "acme", name: "Acme" }],
      });
    }
    if (path.includes("/access/member/")) {
      return known
        ? body({
            sources: [{ id: "s1", scope: { type: "tenant" }, counts: true }],
            permissions: holds.map((permission) => ({ permission, sources: ["s1"] })),
          })
        : body({ title: "Unavailable" }, 500);
    }
    if (path.includes("/allowed?")) {
      const wanted = decodeURIComponent(path).split("permissions=")[1]?.split("&")[0]?.split(",");
      return known
        ? body({ allowed: (wanted ?? []).filter((one) => holds.includes(one)) })
        : body({ title: "Unavailable" }, 500);
    }
    return body(answers[path.split("?")[0] as string] ?? { items: [] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const text = () => document.body.textContent ?? "";
const settle = () => new Promise((done) => setTimeout(done, 80));

const screens: {
  name: string;
  ui: () => ReactElement;
  parts: Record<string, string>;
  says: string[];
}[] = [
  {
    name: "a workspace's overview",
    ui: () => <Overview root={root} link={link} workspace={workspace} />,
    parts: {
      [base]: "tenant:read",
      [`${root}/triggers`]: "trigger:read",
      [`${root}/run-stats`]: "flow_run:read",
    },
    says: ["You cannot see what starts work here."],
  },
  {
    name: "a tenant's overview",
    ui: () => <TenantOverview base={base} tenantId="t1" />,
    parts: {
      [base]: "tenant:read",
      [`${base}/summary`]: "tenant:read",
      [`${base}/audit`]: "audit:read",
    },
    says: ["You cannot see the counts of this tenant.", "You cannot see what changed last."],
  },
  {
    name: "the members",
    ui: () => <MemberList base={base} />,
    parts: { [`${base}/roles`]: "role:read", [`${base}/bindings`]: "binding:read" },
    says: [],
  },
  {
    name: "the dashboards",
    ui: () => <Dashboards root={root} link={link} />,
    parts: { [`${root}/drafts`]: "doc:read" },
    says: [],
  },
];

for (const { name, ui, parts, says } of screens) {
  test(`${name}: a part is not asked for by someone who may not read it`, async () => {
    show(ui());
    await waitFor(() =>
      expect(asked.some((path) => /access\/member|allowed/.test(path))).toBe(true),
    );
    for (const words of says) await waitFor(() => expect(text()).toContain(words));
    await settle();
    expect(asked.filter((path) => path in parts)).toEqual([]);
    expect(text()).not.toMatch(
      /Nothing starts by itself yet|Nothing has changed yet|Nothing needs you/,
    );
  });

  test(`${name}: each part is asked for by someone who may read it`, async () => {
    holds = ["workspace:read", ...Object.values(parts)];
    show(ui());
    for (const path of Object.keys(parts)) await waitFor(() => expect(asked).toContain(path));
    for (const words of says) expect(text()).not.toContain(words);
  });

  test(`${name}: when it is not known what they may read, the server decides`, async () => {
    known = false;
    show(ui());
    for (const path of Object.keys(parts)) await waitFor(() => expect(asked).toContain(path));
  });
}

test("the dashboards are listed for someone who may not read drafts", async () => {
  answers[`${root}/dashboards`] = {
    items: [{ id: "d1", kind: "member", title: "Visits", mine: true, shared: false }],
  };
  show(<Dashboards root={root} link={link} />);
  expect(await screen.findByText("Visits")).toBeTruthy();
});

test("a member's roles are not said to be none to someone who may not read them", async () => {
  answers[`${base}/members`] = { items: [member], nextCursor: null };
  show(<MemberList base={base} />);
  fireEvent.click(await screen.findByText("Bo"));
  await waitFor(() => expect(text()).toContain("You cannot see the roles given directly."));
  expect(text()).not.toContain("Nothing. Whatever they hold");
});

const release = () => (
  <Release
    base={base}
    root={root}
    link={link}
    workspace={workspace}
    step="review"
    reload={() => {}}
  />
);
const draft = (path: string) => ({
  path,
  kind: "variable",
  change: "create",
  revision: 1,
  updatedAt: "2026-01-02T03:04:05Z",
  updatedBy: null,
});

test("the figures of runs are not asked for by someone who may read the workspace and no runs", async () => {
  holds = ["workspace:read"];
  show(<Overview root={root} link={link} workspace={workspace} />);
  await waitFor(() => expect(text()).toContain("You cannot see what starts work here."));
  await settle();
  expect(asked).not.toContain(`${root}/run-stats`);
});

test("Deploy does not say that nothing waits to someone who sees the drafts of some kinds", async () => {
  holds = ["doc:read", "deployment:read"];
  show(release());
  expect(await screen.findByText("No drafts that you can see")).toBeTruthy();
  expect(text()).toContain("the permission to read resources (resource:read)");
  expect(text()).not.toContain("Nothing waiting to be deployed");
  expect(text()).not.toContain("0 changes");
});

test("Deploy asks for no folders while there is no draft to group", async () => {
  holds = ["deployment:read", "resource:read"];
  show(release());
  expect(await screen.findByText("Nothing waiting to be deployed")).toBeTruthy();
  await settle();
  expect(asked).not.toContain(`${root}/folders`);
  expect(asked).not.toContain(`${root}/changes/preview`);
});

test("Deploy checks every draft only for someone who may, and the drafts selected for anyone", async () => {
  answers[`${root}/drafts`] = { items: [draft("tier"), draft("plan")] };
  answers[`${root}/changes/preview`] = { possible: false, refusal: null, summary: null };
  show(release());
  await waitFor(() =>
    expect(text()).toContain("You cannot see what a deploy of every draft changes."),
  );
  await settle();
  expect(asked).not.toContain(`${root}/changes/preview`);
  expect((screen.getByRole("button", { name: /^Deploy/ }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: /tier/ }));
  await waitFor(() => expect(asked).toContain(`${root}/changes/preview`));
  expect(text()).not.toContain("You cannot see what a deploy of every draft changes.");
});
