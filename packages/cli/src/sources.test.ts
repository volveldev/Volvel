import { afterEach, beforeEach, expect, test } from "vitest";
import { run } from "./cli.js";

/** `volvel sources` (decision 0026 §7): the instance's record of a source's schema, as the API gives it. */

const realFetch = globalThis.fetch;
let calls: { method: string; path: string; body: unknown }[];

const SCHEMA = {
  source: "old-records",
  bound: true,
  readEveryHours: 6,
  tables: [
    {
      name: "visit",
      gone: false,
      readAt: "2026-12-07T14:20:00.000Z",
      here: true,
      key: "visit_no",
      columns: [
        { name: "visit_no", sourceType: "integer", type: "integer", nullable: false },
        { name: "fee_amt", sourceType: "character varying(12)", type: "text", nullable: true },
      ],
      copiedBy: ["vetbase/visits"],
      versions: [
        {
          id: "v2",
          firstSeenAt: "2026-12-07T14:20:00.000Z",
          lastSeenAt: "2026-12-07T14:20:00.000Z",
          asked: "schedule",
          askedBy: null,
          gone: false,
          changes: [
            {
              said: "`fee_amt` is now `character varying(12)` (text); it was `numeric(9,2)` (number).",
              weight: "breaks",
            },
          ],
        },
        {
          id: "v1",
          firstSeenAt: "2026-12-01T09:00:00.000Z",
          lastSeenAt: "2026-12-07T08:20:00.000Z",
          asked: "deploy",
          askedBy: null,
          gone: false,
          changes: [{ said: "First read of `visit`.", weight: "none" }],
        },
      ],
      moreVersions: false,
    },
  ],
  findings: [
    {
      extract: "vetbase/visits",
      words: {
        text: "old-records changed on 7 December at 14:20 UTC, and it breaks vetbase/visits. Change the models, then deploy again.",
      },
    },
  ],
};

beforeEach(() => {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("http://x.test/api/v1", "");
    calls.push({
      method: init?.method ?? "GET",
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    let status = 200;
    let body: unknown;
    if (path.startsWith("/tenants?")) body = { items: [{ id: "t1", slug: "acme", name: "Acme" }] };
    else if (path === "/tenants/t1/workspaces")
      body = { items: [{ id: "w1", slug: "dev", type: "dev" }] };
    else if (path === "/tenants/t1/workspaces/w1/data-source-schemas")
      body = {
        items: [
          {
            path: "old-records",
            bound: true,
            tables: 4,
            readAt: "2026-12-07T14:20:00.000Z",
            findings: 1,
          },
          { path: "vetsupply", bound: false, tables: 0, readAt: null, findings: 0 },
        ],
      };
    else if (path.startsWith("/tenants/t1/workspaces/w1/data-source-schemas/old-records"))
      body = SCHEMA;
    else {
      status = 404;
      body = { code: "not_found" };
    }
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function cli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run([...args, "--tenant", "acme", "--workspace", "dev"], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: { VOLVEL_URL: "http://x.test", VOLVEL_TOKEN: "vxk_a", XDG_CONFIG_HOME: "/nonexistent" },
    sleep: async () => {},
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("lists the workspace's sources, with what was found", async () => {
  const { code, out } = await cli(["sources"]);
  expect(code).toBe(0);
  expect(out).toContain(
    "old-records                  4 tables, read 2026-12-07 14:20 UTC; 1 change breaks an extract",
  );
  expect(out).toContain("vetsupply                    not set up");
});

test("shows one source's schema as last seen, its history and its findings", async () => {
  const { code, out } = await cli(["sources", "old-records", "--table", "visit"]);
  expect(code).toBe(0);
  expect(calls.at(-1)?.path).toBe(
    "/tenants/t1/workspaces/w1/data-source-schemas/old-records?table=visit",
  );
  expect(out.split("\n")).toEqual([
    "old-records: 1 table as workers last read it. The tables extracts copy are read every 6 hours.",
    "",
    "! old-records changed on 7 December at 14:20 UTC, and it breaks vetbase/visits. Change the models, then deploy again.",
    "",
    "visit: read 2026-12-07 14:20 UTC. Copied by vetbase/visits.",
    "  visit_no                 integer                      integer, not empty, key",
    "  fee_amt                  character varying(12)        text",
    "  2026-12-07 14:20 UTC, by the schedule: `fee_amt` is now `character varying(12)` (text); it was `numeric(9,2)` (number).",
    "  2026-12-01 09:00 UTC, by a deploy: First read of `visit`.",
  ]);
});

test("--json prints what the instance answered", async () => {
  const { out } = await cli(["sources", "old-records", "--json"]);
  expect(JSON.parse(out)).toEqual(SCHEMA);
});
