// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Action, PageWidget } from "@volvel/manifest";
import { ToastProvider } from "@volvel/ui";
import { corePack } from "@volvel/widgets-core/views";
import { afterEach, expect, test, vi } from "vitest";
import { PageView } from "./PageView.tsx";
import { doneBefore, pressKey } from "./press.ts";
import { ActionError, NoAnswerError, type PageDataClient, viewRegistry } from "./types.ts";

// What a press says, and sends, when no answer came to the one before it (#1375).

afterEach(cleanup);

const place = { x: 0, y: 0, w: 6, h: 6 };
const add: Action = {
  steps: [{ do: "create", table: "customers", set: { name: { asked: "name" } } }],
  done: "Added",
};
const form: PageWidget = {
  id: "form",
  type: "core/form",
  at: place,
  data: { record: { source: { visual: { table: "customers" } } } },
  config: { mode: "create", fields: [{ column: "name", label: "Name" }], submit: add },
};
const button = (click: Action): PageWidget => ({
  id: "button",
  type: "core/button",
  at: place,
  config: { label: "Go" },
  on: { click },
});

function show(widget: PageWidget, more: Partial<PageDataClient> = {}) {
  const act = vi.fn<NonNullable<PageDataClient["act"]>>(async () => ({ client: [] }));
  render(
    <ToastProvider>
      <PageView
        widgets={[widget]}
        filters={[]}
        registry={viewRegistry(corePack)}
        client={{
          read: async () => ({
            inputs: {
              record: {
                shape: "record",
                record: null,
                columns: [{ name: "name", type: "text", label: "Name" }],
              },
            },
          }),
          act,
          ...more,
        }}
        filterValues={{}}
        onFilterValues={() => {}}
      />
    </ToastProvider>,
  );
  const typeName = async (text: string) =>
    fireEvent.change(await screen.findByLabelText(/Name/), { target: { value: text } });
  const press = async (times: number) => {
    const main = screen
      .getAllByRole("button")
      .find((one) => /^(Save|Go|Add|Create|Submit)/.test(one.textContent ?? ""));
    fireEvent.click(main as HTMLElement);
    await waitFor(() => expect(act).toHaveBeenCalledTimes(times));
  };
  const keys = () => act.mock.calls.map((call) => call[2].idempotencyKey);
  return { act, typeName, press, keys };
}
const dropped = () => Promise.reject(new TypeError("Failed to fetch"));
const NOT_KNOWN = /Volvel does not know if this was done. Check before you try again/;

test("a dropped connection is not called a failure, and the same form is sent with the same key", async () => {
  const { act, typeName, press, keys } = show(form);
  act.mockImplementationOnce(dropped);
  await typeName("Ann");
  await press(1);
  expect(await screen.findByText(NOT_KNOWN)).toBeTruthy();
  expect(screen.queryByText(/Failed to fetch|Nothing was changed/)).toBeNull();
  await press(2);
  await screen.findByText("Added");
  expect(keys()[1]).toBe(keys()[0]);
  expect(screen.queryByText(/not there twice/)).toBeNull();
});

test("a repeat is said in the place of the action's words, and the next press is a new one", async () => {
  const { act, typeName, press, keys } = show(form);
  const made = { table: "customers", id: "1" };
  act.mockImplementationOnce(dropped).mockImplementationOnce(async () => ({
    client: [{ do: "message", text: "Welcome" }],
    message: "Added",
    made,
    firstDoneAt: new Date().toISOString(),
  }));
  await typeName("Ann");
  await press(1);
  await screen.findByText(NOT_KNOWN);
  await press(2);
  expect(
    await screen.findByText(/already added at .*To add another one, send it again/),
  ).toBeTruthy();
  expect(screen.queryByText(/^(Added|Welcome)$/)).toBeNull();
  await typeName("Ann");
  await press(3);
  await screen.findByText("Added");
  expect(keys()[1]).toBe(keys()[0]);
  expect(keys()[2]).not.toBe(keys()[0]);
});

test("a key that the server does not know any more is not sent, and the person is told to check", async () => {
  const { act, typeName, press, keys } = show(form);
  act.mockImplementationOnce(dropped);
  await typeName("Ann");
  await press(1);
  await screen.findByText(NOT_KNOWN);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 24 * 60 * 60_000);
  try {
    await press(2);
    expect(await screen.findByText(/Check that it is not there twice/)).toBeTruthy();
  } finally {
    clock.mockRestore();
  }
  expect(keys()[1]).not.toBe(keys()[0]);
});

test("a repeat has the day when it was not today", () => {
  const now = new Date(2026, 11, 23, 14, 0);
  expect(doneBefore(new Date(2026, 11, 23, 9, 5).toISOString(), true, now)).toMatch(
    /added at 9:05/,
  );
  expect(doneBefore(new Date(2026, 11, 22, 9, 5).toISOString(), false, now)).toMatch(
    /done on .*22.*9:05.*press again/,
  );
});

test("a form changed after that is another press, and the person hears that the first may be there", async () => {
  const { act, typeName, press, keys } = show(form);
  act.mockImplementationOnce(dropped);
  await typeName("Ann");
  await press(1);
  await screen.findByText(NOT_KNOWN);
  act.mockImplementationOnce(() => Promise.reject(new ActionError("The name is taken.", 409)));
  await typeName("Anna");
  await press(2);
  expect(
    await screen.findByText(/The name is taken. An earlier attempt may have been done/),
  ).toBeTruthy();
  await typeName("Anne");
  await press(3);
  expect(await screen.findByText(/Check that it is not there twice/)).toBeTruthy();
  expect(new Set(keys()).size).toBe(3);
});

test("put back as it was, the form has the key of the press that it repeats", async () => {
  const { act, typeName, press, keys } = show(form);
  act.mockImplementationOnce(dropped).mockImplementationOnce(dropped);
  await typeName("Ann");
  await press(1);
  await screen.findByText(NOT_KNOWN);
  await typeName("Anna");
  await press(2);
  await screen.findByText(NOT_KNOWN);
  await typeName("Ann");
  await press(3);
  await screen.findByText("Added");
  expect(keys()[2]).toBe(keys()[0]);
});

test("a press after one that was answered is a new one", async () => {
  const { press, keys } = show(button({ steps: [{ do: "flow", path: "flows/ping" }] }));
  await press(1);
  await press(2);
  expect(new Set(keys()).size).toBe(2);
});

test("an answer from something before Volvel is no answer", async () => {
  const { act, press } = show(button({ steps: [{ do: "flow", path: "flows/ping" }] }));
  act.mockImplementationOnce(() => Promise.reject(new NoAnswerError()));
  await press(1);
  expect(await screen.findByText(NOT_KNOWN)).toBeTruthy();
});

test("an action that changes nothing has the words of a read, and no key", async () => {
  const { act, press, keys } = show(button({ steps: [{ do: "message", text: "Hello" }] }));
  act.mockImplementationOnce(dropped);
  await press(1);
  expect(await screen.findByText(/could not be reached. Check your connection/)).toBeTruthy();
  expect(keys()).toEqual([undefined]);
});

test("a key is a version 7 UUID of this moment", () => {
  const key = pressKey();
  expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const time = Number.parseInt(key.replaceAll("-", "").slice(0, 12), 16);
  expect(Math.abs(time - Date.now())).toBeLessThan(1000);
  expect(pressKey()).not.toBe(key);
});
