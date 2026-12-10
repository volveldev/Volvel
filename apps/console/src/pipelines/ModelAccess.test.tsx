// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { show } from "../testing.tsx";
import { ModelAccess } from "./ModelAccess.tsx";
import type { SettingsProps } from "./ModelEditors.tsx";
import type { ModelBody } from "./model.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const root = "/tenants/t1/workspaces/w1";
const rules = {
  type: "rules" as const,
  rules: [{ allow: "read" as const, when: { column: "clinic", in: "groups" } }],
};

/** What the model editor gives the tab, for `revenue/daily_by_clinic`. */
function settings(body: Partial<ModelBody>, more: Partial<SettingsProps> = {}): SettingsProps {
  const whole = { sql: "select 1", ...body } as ModelBody;
  return {
    root,
    link: "/t/t1/workspaces/w1",
    path: "revenue/daily_by_clinic",
    body: whole,
    deployed: whole,
    change: vi.fn(),
    readOnly: false,
    columns: [
      { name: "day", type: "date" },
      { name: "clinic", type: "text" },
      { name: "invoices", type: "number" },
    ],
    tables: [],
    inputs: [{ name: "invoices", kind: "table", line: 1, column: 1 }],
    problems: [],
    onReveal: () => {},
    version: 0,
    isNew: false,
    drafted: false,
    ...more,
  };
}

/** Answers the reads the tab makes; `checkAs` answers the check. */
function serve({
  may = true,
  checkAs,
  invoices = rules,
}: {
  may?: boolean;
  checkAs?: (body: Record<string, unknown>) => Response;
  invoices?: unknown;
}) {
  const asked: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    const url = new URL(address, "http://x");
    const path = url.pathname.replace(/^\/api\/v1/, "");
    if (path === `${root}/allowed`)
      return new Response(JSON.stringify({ allowed: may ? ["data_all:read"] : [] }));
    if (path === "/tenants/t1/end-users")
      return new Response(
        JSON.stringify({
          items: [{ id: "u1", email: "dana@x.test", name: "Dana Ruiz", groups: ["northside"] }],
          nextCursor: null,
        }),
      );
    if (path === "/tenants/t1/end-user-groups")
      return new Response(JSON.stringify({ items: [{ id: "g1", name: "Finance" }] }));
    if (path === `${root}/tables/invoices`)
      return new Response(
        JSON.stringify({
          name: "invoices",
          policy: invoices,
          columns: [{ name: "clinic", type: "text" }],
        }),
      );
    if (path === `${root}/models/check-as` && init?.body) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      asked.push(body);
      return checkAs ? checkAs(body) : new Response("{}", { status: 500 });
    }
    return new Response(JSON.stringify({ items: [] }));
  });
  return asked;
}

const choose = async (name: RegExp) => {
  const box = await screen.findByRole("combobox", { name: "Check as" });
  fireEvent.click(box);
  fireEvent.keyDown(box, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name }));
};

test("Check as asks with the draft's rules and the rule's column, and says it as N of M", async () => {
  const asked = serve({
    checkAs: () =>
      new Response(
        JSON.stringify({
          seen: 1204,
          total: 3566,
          column: { name: "clinic", seen: 1, total: 3 },
          builtAt: "2026-12-10T21:00:00Z",
        }),
      ),
  });
  show(<ModelAccess settings={settings({ rules })} />);
  await choose(/Dana Ruiz · northside/);
  await screen.findByText(/1 of 3/);
  expect(screen.getByText(/1 of 3/).closest("[data-check-answer]")?.textContent).toBe(
    "sees 1 of 3 clinics, 1,204 of 3,566 rows.",
  );
  expect(asked[0]).toEqual({
    path: "revenue/daily_by_clinic",
    rules,
    as: "u1",
    column: "clinic",
  });
  // The foot, and the key it writes.
  expect(
    screen.getByText(
      "Nobody writes to it but the model. People with the all-rows permission see every row.",
    ),
  ).toBeTruthy();
  expect(screen.getByText("Writes rules")).toBeTruthy();
}, 30_000);

test("a group can be checked, and a table never built says to run it once", async () => {
  const asked = serve({
    checkAs: () =>
      new Response(JSON.stringify({ code: "not_built", title: "Never built", status: 409 }), {
        status: 409,
        headers: { "content-type": "application/problem+json" },
      }),
  });
  show(<ModelAccess settings={settings({ rules })} />);
  await choose(/Finance/);
  expect(await screen.findByText("Run it once to check who sees which rows.")).toBeTruthy();
  expect(asked[0]).toMatchObject({ asGroup: "g1" });
}, 30_000);

test("without the all-rows permission there is no Check as, and one line names it (POLISH-010)", async () => {
  serve({ may: false });
  show(<ModelAccess settings={settings({ rules })} />);
  expect(
    await screen.findByText("Checking who sees which rows needs the data_all:read permission."),
  ).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Check as" })).toBeNull();
});

test("the warning shows only when an input's rules would be exposed, and starts from them when it can", async () => {
  serve({
    invoices: {
      type: "rules",
      rules: [{ allow: "read", when: { column: "clinic", equals: { attribute: "clinic" } } }],
    },
  });
  const one = settings({ rules });
  show(<ModelAccess settings={one} />);
  // Rules that differ from the input's: the review cannot tell they are as strict.
  expect(
    await screen.findByText(
      /has its own rules, but this table keeps every row it builds. These rules are what protect them here./,
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Start from invoices' rules" }));
  expect(one.change).toHaveBeenCalledWith(
    {
      rules: {
        type: "rules",
        rules: [{ allow: "read", when: { column: "clinic", equals: { attribute: "clinic" } } }],
      },
    },
    "starting from an input's rules",
  );
  cleanup();

  // The same rules as the input's, or only the all-rows permission: nothing to say.
  serve({ invoices: rules });
  show(<ModelAccess settings={settings({ rules: { type: "rules", rules: [] } })} />);
  await screen.findByRole("radio", { name: /Only the all-rows permission/ });
  await new Promise((done) => setTimeout(done, 50));
  expect(document.querySelector("[data-access-warning]")).toBeNull();
  cleanup();

  // An open table over an input with rules shows every row to anyone who can read data.
  serve({ invoices: rules });
  show(<ModelAccess settings={settings({})} />);
  await waitFor(() =>
    expect(document.querySelector("[data-access-warning]")?.textContent).toContain(
      "Here everyone who can read data sees every one of them.",
    ),
  );
}, 30_000);
