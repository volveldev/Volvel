import { describe, expect, test } from "vitest";
import { parseWebhookBody } from "./triggers.js";

const form = (text: string) =>
  parseWebhookBody({
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    query: {},
    raw: Buffer.from(text),
  }) as Record<string, unknown>;

describe("a webhook's form body", () => {
  test("a field named constructor or __proto__ arrives as a plain field", () => {
    const fields = form("constructor=a&__proto__=b&toString=c&name=d");
    expect(Object.keys(fields)).toEqual(["constructor", "__proto__", "toString", "name"]);
    expect(Object.hasOwn(fields, "__proto__")).toBe(true);
    expect(fields.constructor).toBe("a");
    expect(fields.toString).toBe("c");
    expect(JSON.parse(JSON.stringify(fields))).toEqual(
      JSON.parse('{"constructor":"a","__proto__":"b","toString":"c","name":"d"}'),
    );
  });

  test("a field sent twice is a list, whatever its name", () => {
    const fields = form("constructor=a&constructor=b&__proto__=c&__proto__=d");
    expect(fields.constructor).toEqual(["a", "b"]);
    expect(Object.getOwnPropertyDescriptor(fields, "__proto__")?.value).toEqual(["c", "d"]);
  });
});
