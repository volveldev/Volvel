import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { differences, type Names, normalise } from "./testing-both-ways.js";

/** What `sameBothWays` (#660) compares with: two workspaces with nothing different are equal. */

const names = (slug: string): Names => ({ workspace: randomUUID(), slug, since: Date.now() });

/** What a workspace answers about one flow run and its rows, with IDs and moments of its own. */
function answers({ workspace, slug }: Names, more: Record<string, unknown> = {}) {
  const run = randomUUID();
  const row = randomUUID();
  const now = () => new Date().toISOString();
  return {
    resource: {
      ownership: slug === "one" ? "ui" : "code",
      meta: slug === "one" ? {} : { keptIn: "repository" },
      body: { sql: "select 1", ownership: "a column", retries: { limit: 2 }, from: "2026-01-31" },
    },
    runs: [{ id: run, workspaceId: workspace, startedAt: now(), durationMs: Math.random() }],
    steps: [{ flowRunId: run, said: `run ${run} of ${slug} at ${now()}` }],
    rows: [{ id: row, total: 3, changed_at: "2026-01-31T09:30:00.000Z", row }],
    schema: `ws_${workspace.replaceAll("-", "")}.t_orders`,
    ...more,
  };
}

test("two workspaces with nothing different are equal", () => {
  const [one, other] = [names("one"), names("two")];
  expect(differences(normalise(answers(one), one), normalise(answers(other), other))).toEqual([]);
});

test("what a resource's author wrote is compared, whatever it is called", () => {
  const [one, other] = [names("one"), names("two")];
  const given = (body: object) => [
    normalise({ ...answers(one), resource: { body } }, one),
    normalise(answers(other), other),
  ];
  const body = answers(other).resource.body;
  const found = (changed: object) => {
    const [a, b] = given({ ...body, ...changed });
    return differences(a, b);
  };
  expect(found({ ownership: "another column" })[0]?.path).toBe("resource.body.ownership");
  expect(found({ retries: {} })).toContainEqual({
    path: "resource.body.retries.limit",
    console: undefined,
    repository: 2,
  });
  expect(found({ from: "2026-02-01" })).toContainEqual({
    path: "resource.body.from",
    console: "2026-02-01",
    repository: "2026-01-31",
  });
});

test("a moment that somebody wrote is compared, and one of the check is not", () => {
  const { since, ...rest } = names("one");
  const at = { since, ...rest };
  expect(normalise(["2026-01-31T09:30:00Z", new Date().toISOString()], at)).toEqual([
    "2026-01-31T09:30:00Z",
    "<now>",
  ]);
  // One that the check worked out, such as when an approval times out, is said as how far it is.
  const later = Math.ceil((since + 3_600_000) / 60_000) * 60_000;
  expect(normalise(new Date(later + 1).toISOString(), at)).toBe("<in 60 min>");
  // One on the whole minute is a schedule's.
  expect(normalise(new Date(later).toISOString(), at)).toBe(new Date(later).toISOString());
});

test("an ID that points at another row is a difference", () => {
  const [one, other] = [names("one"), names("two")];
  const [a, b, c, d] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const found = differences(
    normalise({ rows: [{ id: a }, { id: b, after: a }] }, one),
    normalise({ rows: [{ id: c }, { id: d, after: d }] }, other),
  );
  // Fields are met by name: `after` of the second row is met before its `id`.
  expect(found[0]).toMatchObject({ path: "rows[1].after", console: "<id 1>" });
});

test("a difference is said by its path, a row or a field more or less included", () => {
  expect(
    differences(
      { rows: [{ total: 1 }, { total: 2 }], "GET /a b": { status: 200 } },
      { rows: [{ total: 1 }, { total: 3 }, { total: 4 }], "GET /a b": { status: 404 } },
    ),
  ).toEqual([
    { path: '["GET /a b"].status', console: 200, repository: 404 },
    { path: "rows[1].total", console: 2, repository: 3 },
    { path: "rows[2]", console: undefined, repository: { total: 4 } },
  ]);
  expect(differences({ a: null }, {})).toEqual([
    { path: "a", console: null, repository: undefined },
  ]);
});
