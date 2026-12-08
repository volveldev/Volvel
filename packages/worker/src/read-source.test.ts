import { describe, expect, test } from "vitest";
import { readSource } from "./read-source.js";
import type { ServedPostgres } from "./source.js";

/**
 * A `read-source` task's check (decision 0024 §7), on the dev stack's Postgres (or
 * TEST_DATABASE_URL's): reached, with how long it took, or the source's own words, never an
 * error of the task.
 */
const adminUrl = new URL(
  process.env.TEST_DATABASE_URL ?? "postgres://platform:platform@localhost:54329/platform",
);
const served: ServedPostgres = {
  connector: "postgres",
  host: adminUrl.hostname,
  port: Number(adminUrl.port || 5432),
  database: adminUrl.pathname.slice(1),
  user: decodeURIComponent(adminUrl.username),
  password: decodeURIComponent(adminUrl.password),
  schema: "public",
  ssl: false,
};

describe("a read-source task", () => {
  test("a check of a source that answers is reached, with its time", async () => {
    const found = await readSource({ op: "check", source: "records" }, served, {});
    expect(found.ok).toBe(true);
    expect(found.latencyMs).toBeGreaterThanOrEqual(0);
  });

  test("a check of a source that refuses is the source's words, not a failed task", async () => {
    const found = await readSource(
      { op: "check", source: "records" },
      { ...served, password: "not-the-password" },
      {},
    );
    expect(found.ok).toBe(false);
    expect(found.problem).toContain("records");
  });

  test("a read this worker does not know is refused, saying to match the control plane's release", async () => {
    await expect(readSource({ op: "select", source: "records" }, served, {})).rejects.toThrow(
      'This worker does not do the read "select" of a data source.',
    );
  });
});
