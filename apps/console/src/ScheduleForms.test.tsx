// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NewScheduleSheet, WhenFields } from "./screens/ScheduleForm.tsx";
import { show } from "./testing.tsx";

const root = "/tenants/t1/workspaces/w1";
const link = "/t/t1/workspaces/w1";
let sent: { method: string; url: string; body: unknown }[];
let taken = false;

beforeEach(() => {
  sent = [];
  taken = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const url = address.replace("/api/v1", "");
    if (method !== "GET")
      sent.push({ method, url, body: JSON.parse((init.body as string) ?? "null") });
    const path = url.split("?")[0];
    if (method === "PUT" && taken) {
      return new Response(
        JSON.stringify({
          code: "path_taken",
          detail: "orders/sync-schedule is the path of a schedule.",
        }),
        { status: 409, headers: { "content-type": "application/problem+json" } },
      );
    }
    const value =
      path === root
        ? { id: "w1", name: "Dev", type: "dev", timeZone: "Europe/Berlin" }
        : path === `${root}/scripts`
          ? { items: [{ path: "orders/sync", inputSchema: { type: "object" } }] }
          : path === `${root}/schedule-preview`
            ? { times: ["2026-11-17T08:00:00.000Z"] }
            : method === "PUT"
              ? { revision: 1 }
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

test("a schedule made from a script's page starts it, in the workspace's zone, in two presses", async () => {
  show(
    <NewScheduleSheet
      root={root}
      link={link}
      open
      onClose={() => {}}
      target={{ kind: "script", path: "orders/sync" }}
    />,
  );
  // The path and the script are filled in; the zone is the workspace's, and said so.
  expect((screen.getByLabelText("Path") as HTMLInputElement).value).toBe("orders/sync-schedule");
  expect(await screen.findByText("This workspace's zone.")).toBeTruthy();
  // The next runs are said in the zone: 08:00 UTC is 09:00 in Berlin.
  expect(await screen.findByText(/^09:00 /)).toBeTruthy();
  const save = screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement;
  await waitFor(() => expect(save.disabled).toBe(false));
  fireEvent.click(save);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({
    method: "PUT",
    url: `${root}/drafts/orders/sync-schedule`,
    body: {
      kind: "schedule",
      body: { script: "orders/sync", cron: "0 9 * * *", timezone: "Europe/Berlin" },
      create: true,
    },
  });
});

test("a schedule added at a path that is held is refused on the path, and nothing typed is lost", async () => {
  taken = true;
  show(
    <NewScheduleSheet
      root={root}
      link={link}
      open
      onClose={() => {}}
      target={{ kind: "script", path: "orders/sync" }}
    />,
  );
  const save = screen.getByRole("button", { name: "Save draft" }) as HTMLButtonElement;
  await waitFor(() => expect(save.disabled).toBe(false));
  fireEvent.click(save);
  expect(await screen.findByText(/Something already exists at this path/)).toBeTruthy();
  expect((screen.getByLabelText("Path") as HTMLInputElement).value).toBe("orders/sync-schedule");
  // Choosing another path clears it.
  fireEvent.change(screen.getByLabelText("Path"), { target: { value: "orders/nightly" } });
  expect(screen.queryByText(/Something already exists at this path/)).toBeNull();
});

function Existing({ overlapDefault }: { overlapDefault: "allow" | "skip" }) {
  const [value, setValue] = useState<{
    cron?: string;
    timezone?: string;
    overlap?: "allow" | "skip" | undefined;
  }>({
    cron: "0 2 * * *",
  });
  return (
    <>
      <WhenFields
        root={root}
        value={value}
        change={(next) => setValue((before) => ({ ...before, ...next }))}
        readOnly={false}
        overlapDefault={overlapDefault}
      />
      <output>{JSON.stringify(value)}</output>
    </>
  );
}

test("a schedule that exists keeps its zone, and overlap follows its kind's own default", async () => {
  show(<Existing overlapDefault="skip" />);
  // Made before the workspace had a zone: it stays in UTC, and that is shown.
  expect(await screen.findByText("08:00 UTC")).toBeTruthy();
  expect(await screen.findByText(/^This workspace's zone is .*Europe\/Berlin\.$/)).toBeTruthy();
  // A flow's schedule skips by default: the box is on, and turning it off says so.
  const overlap = screen.getByLabelText(/Skip a time/) as HTMLInputElement;
  expect(overlap.checked).toBe(true);
  fireEvent.click(overlap);
  expect(document.querySelector("output")?.textContent).toBe(
    JSON.stringify({ cron: "0 2 * * *", overlap: "allow" }),
  );
});

test("#1052: a schedule's zone is shown whatever name it was stored by, and another change leaves it", async () => {
  function Stored() {
    const [value, setValue] = useState<Parameters<typeof WhenFields>[0]["value"]>({
      cron: "0 2 * * *",
      timezone: "Asia/Kolkata",
    });
    return (
      <>
        <WhenFields
          root={root}
          value={value}
          change={(next) => setValue((now) => ({ ...now, ...next }))}
          readOnly={false}
          overlapDefault="skip"
        />
        <output>{JSON.stringify(value)}</output>
      </>
    );
  }
  show(<Stored />);
  const zone = (await screen.findByRole("combobox", { name: "Time zone" })) as HTMLInputElement;
  await waitFor(() => expect(zone.value).toContain("Asia/Kolkata"));
  fireEvent.click(screen.getByLabelText(/Skip a time/));
  expect(document.querySelector("output")?.textContent).toContain('"timezone":"Asia/Kolkata"');
});

test("Daily, Monday to Friday, at 08:00 is the cron line 0 8 * * 1-5; Custom edits the line and the plain choice follows it", async () => {
  function Daily() {
    const [value, setValue] = useState<{ cron?: string; timezone?: string }>({
      cron: "0 9 * * *",
      timezone: "America/Denver",
    });
    return (
      <>
        <WhenFields
          root={root}
          value={value}
          change={(next) => setValue((before) => ({ ...before, ...next }))}
          readOnly={false}
          overlapDefault="skip"
        />
        <output>{value.cron}</output>
      </>
    );
  }
  show(<Daily />);
  const cron = () => document.querySelector("output")?.textContent;
  expect((screen.getByRole("radio", { name: "Day" }) as HTMLInputElement).checked).toBe(true);
  // Every day is on: Saturday and Sunday are turned off, by the keyboard's Space as by a press.
  fireEvent.click(screen.getByRole("button", { name: "Saturday" }));
  fireEvent.click(screen.getByRole("button", { name: "Sunday" }));
  fireEvent.change(screen.getByLabelText("At"), { target: { value: "08:00" } });
  expect(cron()).toBe("0 8 * * 1-5");
  expect(screen.getByRole("button", { name: /^As cron 0 8 \* \* 1-5/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Monday" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Sunday" }).getAttribute("aria-pressed")).toBe("false");
  // Weekly keeps one day; Hourly keeps the days and the minute.
  fireEvent.click(screen.getByRole("radio", { name: "Week" }));
  expect(cron()).toBe("0 8 * * 1");
  fireEvent.click(screen.getByRole("radio", { name: "Hour" }));
  expect(cron()).toBe("0 * * * 1");
  // Custom: the line is edited, and said in plain words when it is one of the choices.
  fireEvent.click(screen.getByRole("radio", { name: "Cron" }));
  fireEvent.change(screen.getByLabelText("Cron line"), { target: { value: "30 7 * * 1-5" } });
  expect(cron()).toBe("30 7 * * 1-5");
  expect(screen.getByText("Reads as every weekday at 07:30.")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Day" }));
  expect(cron()).toBe("30 7 * * 1-5");
  expect((screen.getByLabelText("At") as HTMLInputElement).value).toBe("07:30");
});

test("an invalid cron line says why under Custom, and no next runs are made up", async () => {
  vi.stubGlobal("fetch", async (address: string) => {
    const path = address.replace("/api/v1", "").split("?")[0];
    if (path === `${root}/schedule-preview`)
      return new Response(
        JSON.stringify({
          code: "bad_request",
          detail: "The schedule is not valid.",
          errors: [{ path: "/cron", message: '"61 * * * *" is not a usable cron expression' }],
        }),
        { status: 400, headers: { "content-type": "application/problem+json" } },
      );
    return new Response(JSON.stringify({ timeZone: "UTC" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  show(
    <WhenFields
      root={root}
      value={{ cron: "61 * * * *" }}
      change={() => {}}
      readOnly={false}
      overlapDefault="allow"
    />,
  );
  expect((screen.getByRole("radio", { name: "Cron" }) as HTMLInputElement).checked).toBe(true);
  expect(await screen.findByText(/is not a usable cron expression/)).toBeTruthy();
  expect(screen.getByText("Shown once the cron line is valid.")).toBeTruthy();
});
