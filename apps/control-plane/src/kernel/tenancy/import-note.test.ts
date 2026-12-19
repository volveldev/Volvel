import { describe, expect, test } from "vitest";
import { leftOutNote } from "./import.js";

describe("what an import left out, in words", () => {
  test("nothing left out says nothing", () => {
    expect(leftOutNote([], new Map())).toBeNull();
  });

  test("two people are named, with each kind of record counted", () => {
    const note = leftOutNote(
      ["devi@fernhill.example", "rowan@fernhill.example"],
      new Map([
        ["identity_link", 2],
        ["scim_user", 2],
        ["scim_group_member", 3],
      ]),
    );
    expect(note?.note).toBe(
      "2 members already had an account on this instance: devi@fernhill.example and " +
        "rowan@fernhill.example. The import did not bring in their 2 single sign-on links, " +
        "2 records that a directory pushed over SCIM and 3 places in pushed groups. Once the " +
        "provider's domain is proved on this instance, each person is linked to the provider " +
        "again when they next sign in through it. A directory pushes them again.",
    );
  });

  test("a long list names five people and counts the rest, and keeps at most 50 emails", () => {
    const people = Array.from({ length: 120 }, (_, n) => `person${n}@example.com`);
    const note = leftOutNote(people, new Map([["identity_link", 120]]));
    expect(note?.people).toBe(120);
    expect(note?.accounts).toHaveLength(50);
    expect(note?.note).toContain("person4@example.com and 115 others.");
    expect(note?.note).toContain("their 120 single sign-on links.");
    expect(note?.note).not.toContain("person5@");
  });
});
