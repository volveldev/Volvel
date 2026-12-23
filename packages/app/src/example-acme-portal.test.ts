// @vitest-environment happy-dom

// acme's portal says that there is nothing only when it read that there is nothing (#1281).
import { fireEvent, screen } from "@testing-library/react";
import { beforeAll, expect, test } from "vitest";
import { openApp, says, tables, text } from "./example-apps.suite.ts";

beforeAll(async () => {
  tables.orders = { fail: "The orders are away." };
  tables.notices = { fail: "The notices are away." };
  await openApp(
    new URL("../../../examples/acme/apps/portal/main.tsx", import.meta.url).pathname,
    {},
  );
});

test("a failed read of the orders is not no orders", async () => {
  await says("The orders are away.");
  expect(text()).not.toContain("No orders yet");
});

test("a failed read of the notices is said, and is not no notices", async () => {
  fireEvent.click(screen.getByRole("tab", { name: "Notices" }));
  await says("Write a notice");
  await says("The notices are away.");
  expect(text()).not.toContain("No notices");
});

test("orders that were read and are none are said to be none", async () => {
  tables.orders = [];
  fireEvent.click(screen.getByRole("tab", { name: "All orders" }));
  await says("No orders yet");
});
