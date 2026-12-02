import { describe, expect, test } from "vitest";
import { decidedVia, decidedWords, deciderLabel, viaWords } from "./decided-words.js";

const jane = { type: "member", name: "Jane", email: "jane@acme.example" };
const agent = { type: "service_account", name: "Nightly agent" };

describe("who decided, and how (#351)", () => {
  test.each([
    ["assistant", "Jane decided via AI assistant"],
    ["mcp", "Jane decided via MCP"],
    ["email", "Jane decided from the mail"],
    ["test", "Jane decided in a test run"],
    ["app", "Jane decided from an app"],
    ["console", "Jane decided"],
    ["api", "Jane decided"],
  ])("a person deciding by %s: %s", (via, words) => {
    expect(decidedWords(jane, via)).toBe(words);
  });

  test.each(["mcp", "api", "assistant", "console"])(
    "a service account is named alone, by %s too",
    (via) => {
      expect(decidedWords(agent, via)).toBe("Nightly agent decided");
    },
  );

  test("the name first, then the email, then 'A member'", () => {
    expect(deciderLabel(jane)).toBe("Jane");
    expect(deciderLabel({ type: "member", name: "", email: "jane@acme.example" })).toBe(
      "jane@acme.example",
    );
    expect(deciderLabel({ type: "member", name: null, email: null })).toBe("A member");
    expect(deciderLabel({ type: "service_account", name: null })).toBe("A service account");
    expect(decidedWords({ type: "member" }, "assistant")).toBe("A member decided via AI assistant");
  });

  test("no route, or one it does not know, says only who", () => {
    expect(decidedWords(jane, null)).toBe("Jane decided");
    expect(decidedWords(jane, "carrier-pigeon")).toBe("Jane decided");
  });

  test("the audit log's route is the same words, after the actor, and nothing for the rest (#358)", () => {
    expect(viaWords("member", "assistant")).toBe("via AI assistant");
    expect(viaWords("member", "mcp")).toBe("via MCP");
    expect(viaWords("member", "email")).toBe("from the mail");
    expect(viaWords("service_account", "assistant")).toBeUndefined();
    for (const other of [
      "console",
      "api",
      "scim",
      "page_action",
      "toString",
      "constructor",
      null,
    ]) {
      expect(viaWords("member", other)).toBeUndefined();
    }
  });

  test("a decision from before the route was kept is read from what it left", () => {
    expect(decidedVia({ decided_via: "assistant", by_link: true })).toBe("assistant");
    expect(decidedVia({ decided_via: null, by_link: true })).toBe("email");
    expect(decidedVia({ decided_via: null, by_app: true })).toBe("app");
    expect(decidedVia({ decided_via: null })).toBe("console");
  });
});
