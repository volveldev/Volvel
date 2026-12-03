import { describe, expect, test } from "vitest";
import { secretsIn, withoutSecrets } from "./secrets.ts";

const hit = (text: string) => secretsIn(text).map((one) => text.slice(one.start, one.end));

describe("key-shaped text is found", () => {
  test.each([
    ["password=hunter2-very-long", "hunter2-very-long"],
    ["my password: hunter2!", "hunter2!"],
    ["PWD=abcd1234 and more", "abcd1234"],
    ['secret="s3cr3t value"', "s3cr3t"],
    ["api_key=abc123def456", "abc123def456"],
    ["use postgres://app:p4ss@db.example.com/shop", "p4ss"],
    ["mongodb+srv://u:pw0rd@cluster.mongodb.net", "pw0rd"],
    ["mysql://root:toor@localhost:3306/x", "toor"],
    ["sk-ant-api03-abcdefghijklmnop", "sk-ant-api03-abcdefghijklmnop"],
    ["sk-abcdefghijklmnopqrstuv", "sk-abcdefghijklmnopqrstuv"],
    ["sk_live_abcdefghijklmnop1234", "sk_live_abcdefghijklmnop1234"],
    ["pk_live_abcdefghijklmnop1234", "pk_live_abcdefghijklmnop1234"],
    ["rk_live_abcdefghijklmnop1234", "rk_live_abcdefghijklmnop1234"],
    ["ghp_abcdefghijklmnopqrstuvwx", "ghp_abcdefghijklmnopqrstuvwx"],
    ["github_pat_11ABCDEFG0abcdefghijkl", "github_pat_11ABCDEFG0abcdefghijkl"],
    ["xoxb-1234567890-abcdefghij", "xoxb-1234567890-abcdefghij"],
    ["AKIAIOSFODNN7EXAMPLE", "AKIAIOSFODNN7EXAMPLE"],
    [`AIza${"a".repeat(35)}`, `AIza${"a".repeat(35)}`],
    ["glpat-abcdefghijklmnopqrst", "glpat-abcdefghijklmnopqrst"],
    [
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc_def-123",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc_def-123",
    ],
    ["Authorization: Bearer abcdefghijklmnop1234", "abcdefghijklmnop1234"],
  ])("%s", (text, secret) => {
    expect(hit(text)).toEqual([secret]);
  });

  test("a private key block", () => {
    const block = "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----";
    expect(hit(`here: ${block} thanks`)).toEqual([block]);
  });
});

describe("ordinary text is left alone", () => {
  test.each([
    "what is the password field for?",
    "The password: required, it says",
    "Reset the token please",
    "inventory/reorder",
    "123e4567-e89b-12d3-a456-426614174000",
    "commit 9fceb02d0ae598e95dc970b74767f19372d61af8",
    "see https://example.com/docs and postgres://db.example.com/shop",
    "sk-short",
    "Bearer of good news",
    "Run the reorder flow every morning at 9",
  ])("%s", (text) => {
    expect(secretsIn(text)).toEqual([]);
  });
});

describe("withoutSecrets", () => {
  test("replaces each span and keeps the rest", () => {
    expect(withoutSecrets("connect with password=hunter2-long please")).toBe(
      "connect with password=[removed] please",
    );
    expect(withoutSecrets("hello")).toBe("hello");
  });
});
