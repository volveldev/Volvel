import { exactJson } from "@volvel/widgets/internal/json";
import { afterEach, expect, test, vi } from "vitest";
import { api, makeQueryClient } from "./api.ts";

// A value read again looks the same when only a number that was rounded is another (#1160). What is
// shown, and what a field starts with, is what the last read said.

const A = "1234567890123456789";
const B = "1234567890123456788";
type Page = { items: { id: string; n: number; extra: unknown }[] };

const row = (id: string, n = 1) => `{"id":"${id}","n":${n},"extra":{"id":${Number(A)}}}`;
const page = (rows: string[], numbers: string[]) =>
  `{"items":[${rows.join()}],"nextCursor":null,"roundedNumbers":[${numbers
    .map((n, at) => `{"row":${at},"column":"extra","numbers":[{"path":"/id","number":"${n}"}]}`)
    .join()}]}`;

afterEach(() => vi.unstubAllGlobals());

/** Two reads of one path through the console's cache, as a screen makes them. */
async function twice(first: string, second: string): Promise<Page> {
  const answers = [first, second];
  vi.stubGlobal(
    "fetch",
    async () => new Response(answers.shift(), { headers: { "content-type": "application/json" } }),
  );
  const client = makeQueryClient();
  const queryKey = ["rows"];
  const read = () => client.fetchQuery({ queryKey, queryFn: () => api.get<Page>("/rows") });
  await read();
  await read();
  // What a screen is given: the cache's, and not the answer itself.
  return client.getQueryData(queryKey) as Page;
}
const shown = (page: Page) => page.items.map((one) => exactJson(one.extra));

test("another key of the row changed", async () => {
  const now = await twice(page([row("a")], [A]), page([row("a", 2)], [A]));
  expect(shown(now)).toEqual([`{"id":${A}}`]);
});

test("a new row on top", async () => {
  const now = await twice(page([row("a")], [A]), page([row("b"), row("a")], [B, A]));
  expect(shown(now)).toEqual([`{"id":${B}}`, `{"id":${A}}`]);
});

test("the number itself changed", async () => {
  const now = await twice(page([row("a")], [A]), page([row("a")], [B]));
  expect(shown(now)).toEqual([`{"id":${B}}`]);
});

test("the number is now one that is not rounded", async () => {
  const now = await twice(page([row("a")], [A]), page([row("a")], []));
  expect(shown(now)).toEqual([JSON.stringify({ id: Number(A) })]);
});

test("a read with no such number keeps the objects of the last one", async () => {
  const same = '{"items":[{"id":"a","n":1,"extra":{"id":5}}],"nextCursor":null}';
  vi.stubGlobal(
    "fetch",
    async () => new Response(same, { headers: { "content-type": "application/json" } }),
  );
  const client = makeQueryClient();
  const queryKey = ["rows"];
  const read = async () => {
    await client.fetchQuery({ queryKey, queryFn: () => api.get<Page>("/rows") });
    return client.getQueryData(queryKey);
  };
  expect(await read()).toBe(await read());
});
