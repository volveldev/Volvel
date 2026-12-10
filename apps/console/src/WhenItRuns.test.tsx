// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { zonedRunWords } from "./kit/format.ts";
import type { ModelBody, ModelChange } from "./pipelines/model.ts";
import {
  type AlertsTo,
  type NextRunsState,
  nextChips,
  startsSentence,
  WhenItRunsBody,
} from "./pipelines/WhenItRuns.tsx";
import { show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string) => {
    const path = address.replace("/api/v1", "").split("?")[0];
    const value =
      path === root
        ? { id: "w1", name: "Dev", type: "dev", timeZone: "America/Los_Angeles" }
        : path === `${root}/schedule-preview`
          ? { times: ["2026-12-10T14:30:00.000Z"] }
          : { items: [] };
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const text = (node: ReturnType<typeof startsSentence>) => {
  show(<p data-testid="said">{node}</p>);
  const said = screen.getByTestId("said").textContent;
  cleanup();
  return said;
};

describe("what starts it, in words (#681)", () => {
  test("schedules share their zone, named once; by hand is said, not offered", () => {
    expect(
      text(
        startsSentence({
          triggers: [
            { type: "schedule", cron: "0 * * * *", timezone: "America/Los_Angeles" },
            { type: "schedule", cron: "30 6 * * 1-5", timezone: "America/Los_Angeles" },
          ],
          inputs: ["invoices", "clinics"],
          after: [],
        }),
      ),
    ).toBe("Runs every hour at :00 and weekdays at 06:30, Pacific. Anyone can also press Run.");
    expect(
      text(
        startsSentence({
          triggers: [
            { type: "schedule", cron: "0 * * * *" },
            { type: "schedule", cron: "30 6 * * 1-5", timezone: "America/Los_Angeles" },
            { type: "inputs" },
          ],
          inputs: ["invoices", "clinics"],
          after: [],
        }),
      ),
    ).toBe(
      "Runs every hour at :00 (UTC) and weekdays at 06:30 (Pacific), and when invoices or clinics change. Anyone can also press Run.",
    );
    expect(text(startsSentence({ triggers: [{ type: "manual" }], inputs: [], after: [] }))).toBe(
      "Runs only when someone presses Run.",
    );
    expect(
      text(startsSentence({ triggers: [], inputs: ["vetbase/visits"], after: ["vetbase/visits"] })),
    ).toBe("Runs after vetbase/visits. Anyone can also press Run.");
  });

  test("the next runs say the day only when it is not today, in the schedule's zone", () => {
    const now = new Date("2026-12-10T05:30:00.000Z"); // Dec 9, 21:30 in Los Angeles
    expect(zonedRunWords("2026-12-10T06:00:00.000Z", "America/Los_Angeles", now)).toBe("22:00");
    expect(zonedRunWords("2026-12-10T08:00:00.000Z", "America/Los_Angeles", now)).toBe("Thu 00:00");
    expect(zonedRunWords("2026-12-30T08:00:00.000Z", "America/Los_Angeles", now)).toBe(
      "Dec 30 00:00",
    );
  });

  test("the chips: the soonest three, then each schedule's next not among them", () => {
    expect(
      nextChips({
        asked: "",
        merged: ["2026-12-10T06:00:00Z", "2026-12-10T07:00:00Z", "2026-12-10T08:00:00Z"],
        each: ["2026-12-10T06:00:00Z", "2026-12-10T14:30:00Z"],
        problems: new Map(),
      }).map((one) => one.at),
    ).toEqual([
      "2026-12-10T06:00:00Z",
      "2026-12-10T07:00:00Z",
      "2026-12-10T08:00:00Z",
      "…",
      "2026-12-10T14:30:00Z",
    ]);
  });
});

/** The popover's body over a model's settings, changed as the editor changes them. */
function Harness({
  start,
  next = { state: "none" },
  alerts = { to: "ops-alerts", failed: false, link: `${link}/alerts` },
  readOnly = false,
  extract = false,
  onBody,
}: {
  start: ModelBody;
  next?: NextRunsState;
  alerts?: AlertsTo;
  readOnly?: boolean;
  extract?: boolean;
  onBody?: (body: ModelBody) => void;
}) {
  const [body, setBody] = useState(start);
  const change = (next: ModelChange) =>
    setBody((before) => {
      const merged = { ...before, ...next } as ModelBody;
      for (const key of Object.keys(next) as (keyof ModelBody)[])
        if (next[key] === undefined) delete merged[key];
      onBody?.(merged);
      return merged;
    });
  return (
    <WhenItRunsBody
      root={root}
      body={body}
      deployed={start}
      change={change}
      readOnly={readOnly}
      inputs={["invoices", "clinics"]}
      after={[]}
      extract={extract}
      problems={[]}
      next={next}
      workspaceZone="America/Los_Angeles"
      alerts={alerts}
    />
  );
}

test("a schedule is a sentence until opened; it edits in place, and ⋯ duplicates or removes it", async () => {
  let last: ModelBody | undefined;
  show(
    <Harness
      start={{
        sql: "select 1",
        triggers: [
          { type: "manual" },
          { type: "schedule", cron: "0 * * * *", timezone: "America/Los_Angeles" },
        ],
      }}
      onBody={(body) => {
        last = body;
      }}
    />,
  );
  // By hand is said once, and not a control; the manual trigger in the file is kept.
  expect(screen.getByText(/Anyone can also press Run\./)).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: /hand/i })).toBeNull();
  const row = screen.getByRole("button", { name: /^Every hour at :00/ });
  expect(row.textContent).toContain("Every day of the week");
  expect(row.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(row);
  fireEvent.click(await screen.findByRole("radio", { name: "Day" }));
  fireEvent.click(screen.getByRole("button", { name: "Weekdays" }));
  fireEvent.change(screen.getByLabelText("At"), { target: { value: "06:30" } });
  expect(last?.triggers).toEqual([
    { type: "manual" },
    { type: "schedule", cron: "30 6 * * 1-5", timezone: "America/Los_Angeles" },
  ]);
  // A draft that differs from what is deployed says what is deployed.
  expect(screen.getByText("Deployed, it runs every hour at :00, Pacific.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close Weekdays at 06:30" }));
  fireEvent.click(screen.getByRole("button", { name: "More for Weekdays at 06:30" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
  expect(last?.triggers).toHaveLength(3);
  // A new schedule opens, in the workspace's zone.
  fireEvent.click(screen.getByRole("button", { name: /Schedule$/ }));
  await waitFor(() =>
    expect(last?.triggers?.[3]).toEqual({
      type: "schedule",
      cron: "0 6 * * *",
      timezone: "America/Los_Angeles",
    }),
  );
});

test("on change writes the inputs trigger; its waits are minutes, and the defaults write no keys", () => {
  let last: ModelBody | undefined;
  show(
    <Harness
      start={{ sql: "select 1" }}
      onBody={(body) => {
        last = body;
      }}
    />,
  );
  const on = screen.getByRole("switch", { name: "Also run when invoices or clinics change" });
  expect(screen.queryByLabelText("Minutes without a change")).toBeNull();
  // The switch's own box (happy-dom also passes the press on through its label).
  fireEvent.click(on.parentElement?.querySelector("input") as HTMLInputElement);
  expect(last?.triggers).toEqual([{ type: "inputs" }]);
  fireEvent.change(screen.getByLabelText("Minutes without a change"), { target: { value: "5" } });
  fireEvent.change(screen.getByLabelText("Minutes at most"), { target: { value: "30" } });
  expect(last?.triggers).toEqual([{ type: "inputs", quietSeconds: 300, longestWaitSeconds: 1800 }]);
  // Back to the default: the key goes.
  fireEvent.change(screen.getByLabelText("Minutes without a change"), { target: { value: "1" } });
  expect(last?.triggers).toEqual([{ type: "inputs", longestWaitSeconds: 1800 }]);
  // The switch's own box (happy-dom also passes the press on through its label).
  fireEvent.click(on.parentElement?.querySelector("input") as HTMLInputElement);
  expect(last?.triggers).toBeUndefined();
});

test("stale after is a sentence with blanks, and names where the workspace's alerts go", () => {
  let last: ModelBody | undefined;
  show(
    <Harness
      start={{ sql: "select 1" }}
      onBody={(body) => {
        last = body;
      }}
    />,
  );
  expect(screen.getByText("Not set: it is never called stale.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Stale after"), { target: { value: "2" } });
  expect(last?.freshness).toEqual({ withinSeconds: 7200 });
  const alerts = screen.getByText(/alerts go to/).closest("p") as HTMLElement;
  expect(alerts.textContent).toContain("ops-alerts");
  expect(within(alerts).getByRole("link", { name: "Change" }).getAttribute("href")).toBe(
    `${link}/alerts`,
  );
  fireEvent.change(screen.getByLabelText("Stale after, in"), { target: { value: "86400" } });
  expect(last?.freshness).toEqual({ withinSeconds: 172_800 });
  fireEvent.change(screen.getByLabelText("Stale after"), { target: { value: "" } });
  expect(last?.freshness).toBeUndefined();
});

test("with no alert destination, it says nobody is alerted: no promise of an alert not sent", () => {
  show(
    <Harness
      start={{ sql: "select 1", freshness: { withinSeconds: 3600 } }}
      alerts={{ to: null, failed: false, link: `${link}/alerts` }}
    />,
  );
  expect(screen.getByText("Nobody is alerted yet")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Set where alerts go" })).toBeTruthy();
  expect(screen.queryByText(/alerts go to/)).toBeNull();
});

test("a bad cron is marked on its row in the deploy's words; with the next runs unknown, no chips", () => {
  const triggers = [{ type: "schedule" as const, cron: "61 * * * *" }];
  const { unmount } = show(
    <Harness
      start={{ sql: "select 1", triggers }}
      next={{
        state: "known",
        runs: {
          asked: "",
          merged: [],
          each: [null],
          problems: new Map([[0, '"61 * * * *" is not a usable cron expression']]),
        },
      }}
    />,
  );
  const row = document.querySelector('[data-schedule-row="0"]') as HTMLElement;
  expect(within(row).getByText('"61 * * * *" is not a usable cron expression')).toBeTruthy();
  unmount();
  show(
    <Harness
      start={{ sql: "select 1", triggers: [{ type: "schedule", cron: "0 * * * *" }] }}
      next={{ state: "failed" }}
    />,
  );
  expect(document.querySelector("[data-when-sentence]")?.textContent).toBe(
    "Runs every hour at :00, UTC. Anyone can also press Run.",
  );
  expect(document.querySelector("[data-when-next]")).toBeNull();
});

test("read only, nothing can be changed, and nothing is added", () => {
  show(
    <Harness
      start={{ sql: "select 1", triggers: [{ type: "schedule", cron: "0 * * * *" }] }}
      readOnly
    />,
  );
  expect(screen.queryByRole("button", { name: /Schedule$/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
  expect(
    (screen.getByRole("switch", { name: /Also run when/ }) as HTMLElement).getAttribute(
      "aria-disabled",
    ) ?? (screen.getByRole("switch", { name: /Also run when/ }) as HTMLButtonElement).disabled,
  ).toBeTruthy();
  expect((screen.getByLabelText("Stale after") as HTMLInputElement).disabled).toBe(true);
});
