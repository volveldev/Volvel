import { expect, test } from "vitest";
import { isDatabaseAway } from "./away.js";

const error = (code: string | undefined, message = "") =>
  Object.assign(new Error(message), code ? { code } : {});

test.each([
  "08000",
  "08006",
  "57P01",
  "57P02",
  "57P03",
  "25006",
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
])("%s: the database was away", (code) => {
  expect(isDatabaseAway(error(code))).toBe(true);
});

test.each([
  "Connection terminated unexpectedly",
  "Connection terminated due to connection timeout",
  "timeout exceeded when trying to connect",
  "Client has encountered a connection error and is not queryable",
])("%s: the database was away", (message) => {
  expect(isDatabaseAway(error(undefined, message))).toBe(true);
});

test("an answer of the database, or any other error, does not say so", () => {
  for (const code of ["57014", "40P01", "53100", "22012", "42P01", "XX000", undefined]) {
    expect(isDatabaseAway(error(code, "no"))).toBe(false);
  }
  expect(isDatabaseAway(undefined)).toBe(false);
});
