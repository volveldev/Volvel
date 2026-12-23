import { createServer, type Server } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CORE_NODES } from "./index.js";

type Run = (input: object, ctx: object) => Promise<{ status: number; body: unknown }>;

let run: Run;
let server: Server;
let base: string;
let answer: { type: string; text: string };

beforeAll(async () => {
  const code = CORE_NODES.find((one) => one.path === "core/http-request")?.code as string;
  const plain = Buffer.from(stripTypeScriptTypes(code)).toString("base64");
  run = (await import(`data:text/javascript;base64,${plain}`)).default;
  server = createServer((_, response) => {
    response.setHeader("content-type", answer.type);
    response.end(answer.text);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => new Promise((done) => server.close(done)));

/** What the step gives and logs for an answer, called at a full address and through a connection. */
async function stepFor(text: string, type = "application/json") {
  answer = { type, text };
  const both = [];
  for (const input of [{ url: base }, { url: "/", connection: "api" }]) {
    const said: string[] = [];
    const client = {
      request: async () => {
        const got = await fetch(base);
        return {
          status: got.status,
          ok: got.ok,
          headers: Object.fromEntries(got.headers),
          text: await got.text(),
        };
      },
    };
    const ctx = {
      signal: new AbortController().signal,
      connection: async () => client,
      log: { warn: (line: string) => said.push(line) },
    };
    both.push({ body: (await run(input, ctx)).body, said });
  }
  expect(both[1]?.said).toEqual(both[0]?.said);
  expect(JSON.stringify(both[1]?.body).length).toBe(JSON.stringify(both[0]?.body).length);
  return both[0] as { body: unknown; said: string[] };
}

describe("the answer of an HTTP request step", () => {
  test("says in the run's log which numbers it rounded, and where they are", async () => {
    const { body, said } = await stepFor(
      '{"id":1234567890123456789,"a/b":[{"n":1},{"n":-98765432109876543210}],"fine":12.5}',
    );
    // The type of a value does not change without a request: a number stays a number.
    expect(body).toEqual({
      id: 1234567890123456800,
      "a/b": [{ n: 1 }, { n: -98765432109876540000 }],
      fine: 12.5,
    });
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("2 numbers");
    expect(said[0]).toContain("/id, /a~1b/1/n");
    // Where, and never which: an answer can hold what is not for the log.
    expect(said[0]).not.toContain("1234567890123456789");
  });

  test("names a few of many, and one that is the whole answer", async () => {
    const many = await stepFor(`[${Array.from({ length: 30 }, () => "1234567890123456789")}]`);
    expect(many.said[0]).toContain("30 numbers");
    expect(many.said[0]).toContain("/0, /1, /2, /3, /4 and 25 more");
    const whole = await stepFor("1234567890123456789");
    expect(whole.body).toBe(1234567890123456800);
    expect(whole.said[0]).toContain("1 number ");
  });

  test("says nothing of numbers it keeps, of text, and of what is not JSON", async () => {
    for (const text of [
      '{"id":"1234567890123456789","n":9007199254740991}',
      "[1.0, 1e3, 0.10000000000000001, 0.1000000000000000000, 100000000000000000000, -0.0]",
      "{not json 1234567890123456789",
      "",
    ]) {
      expect((await stepFor(text)).said, text).toEqual([]);
    }
    expect((await stepFor("1234567890123456789", "text/plain")).said).toEqual([]);
  });

  test("comes also when it has too many levels to be looked through", async () => {
    const levels = 20_000;
    const { body } = await stepFor(`${"[".repeat(levels)}1234567890123456789${"]".repeat(levels)}`);
    expect(Array.isArray(body)).toBe(true);
  });

  test("counts as rounded what the rest of Volvel does", async () => {
    // As `isRounded` of the widget SDK has it: this package does not depend on that one.
    for (const [number, rounded] of [
      ["1234567890123456789", true],
      ["-1234567890123456789", true],
      ["9007199254740993", true],
      ["9007199254740992", false],
      ["0.12345678901234567890", true],
      ["0.10000000000000001", false],
      ["12345678901234600000000", false],
      ["5457455243612187e-2", false],
      ["1234567890123456789e-4", true],
      ["1234567890.1234567890", true],
      ["1.2345678901234567890e5", true],
    ] as const) {
      expect((await stepFor(`[${number}]`)).said.length === 1, number).toBe(rounded);
    }
  });
});
