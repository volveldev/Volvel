// @vitest-environment happy-dom

// Fernhill's front desk says that there is nothing only when it read that, for the day, the clinic
// and the client on the screen. A read that failed is said in its own words (#1281).
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, expect, test } from "vitest";
import { openApp, says, tables, text } from "./example-apps.suite.ts";

const AWAY = { fail: "The database is away." };
const clinic = (code: string, name: string) => ({ id: `id-${code}`, code, name, phone: "555" });
const client = { id: "c1", code: "C-1001", name: "Ines Moreau", phone: "555-0101" };
const visit = {
  id: "v1",
  number: "V-1",
  pet: "p1",
  client: "c1",
  clinic: "id-northside",
  status: "booked",
  starts_at: new Date(Date.now() + 60_000).toISOString(),
  minutes: 20,
  reason: "Checkup",
};

const go = (section: string) =>
  act(async () => {
    location.hash = section;
    dispatchEvent(new Event("hashchange"));
  });

beforeAll(async () => {
  tables.clinics = [clinic("northside", "Northside"), clinic("riverside", "Riverside")];
  await openApp(
    new URL("../../../examples/fernhill/apps/front-desk/main.tsx", import.meta.url).pathname,
    {},
  );
  await says("Northside");
});
beforeEach(async () => {
  for (const name of ["appointments", "pets", "clients", "inventory", "registrations"])
    delete tables[name];
  await go("callbacks");
  await says("To call back");
});

test("a board that could not be read is not a day without visits", async () => {
  tables.appointments = AWAY;
  await go("today");
  await says("The database is away.");
  expect(text()).not.toContain("No visits this day");
  // The counts of a day that was not read are not 0.
  expect(text()).not.toContain("Still to see");
});

test("a day that is not read yet does not get the words of the day before", async () => {
  await go("today");
  await says("No visits this day");
  tables.appointments = "wait";
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "The day after" }));
  });
  expect(text()).not.toContain("No visits this day");
});

test("the board says that the pets could not be read, for their alerts are not there", async () => {
  tables.appointments = [visit];
  tables.pets = AWAY;
  await go("today");
  await says("V-1");
  await says("The pets could not be read");
});

const search = (words: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: /Find a client|Who is it for/ }), {
    target: { value: words },
  });

test("a search that failed does not say that nobody matches", async () => {
  tables.clients = AWAY;
  await go("clients");
  search("Ines");
  await says("The database is away.");
  expect(text()).not.toContain("Nobody matches");
  tables.clients = [];
  search("Ine");
  await says("Nobody matches “Ine”");
});

test("a client who is not there is said not to be there, not to be loading", async () => {
  tables.clients = [client];
  await go("clients");
  search("Ines");
  await says("Ines Moreau");
  tables.clients = [];
  fireEvent.click(screen.getByRole("button", { name: /Ines Moreau/ }));
  await says("No such client");
});

test("booking does not say that a client has no pets when they could not be read, or are not yet", async () => {
  tables.clients = [client];
  await go("book");
  search("Ines");
  await says("Ines Moreau");
  tables.pets = "wait";
  fireEvent.click(screen.getByRole("button", { name: /Ines Moreau/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Change" })).toBeTruthy());
  expect(text()).not.toContain("no pets on file");
  tables.pets = undefined as never;
  await go("callbacks");
  await go("book");
  search("Ines");
  await says("Ines Moreau");
  tables.pets = AWAY;
  fireEvent.click(screen.getByRole("button", { name: /Ines Moreau/ }));
  await says("The pets could not be read");
  expect(text()).not.toContain("no pets on file");
});

test("booking says that the day's bookings could not be read, not that the day is free", async () => {
  await go("book");
  await says("The day is free.");
  tables.appointments = AWAY;
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "The day after" }));
  });
  await says("The day's bookings could not be read");
  expect(text()).not.toContain("The day is free.");
});

test("another clinic's stock and callbacks are not said to be none before they are read", async () => {
  await says("Nobody waiting");
  tables.registrations = "wait";
  await act(async () => {
    fireEvent.click(screen.getByRole("radio", { name: "Riverside" }));
  });
  expect(text()).not.toContain("Nobody waiting");
  await go("stock");
  await says("No stock lines");
  tables.inventory = "wait";
  await act(async () => {
    fireEvent.click(screen.getByRole("radio", { name: "Northside" }));
  });
  expect(text()).not.toContain("No stock lines");
});
