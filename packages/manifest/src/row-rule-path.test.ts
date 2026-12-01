import { describe, expect, test } from "vitest";
import type { BundleManifest } from "./bundle.js";
import { checkBundleManifests } from "./bundle-check.js";
import {
  checkTable,
  type RowCondition,
  type RulePathTable,
  rulePathProblem,
  type TableBody,
} from "./table.js";

/** A row rule's path through references (#274, #281): `pet.client.code`. */

const tables: Record<string, RulePathTable> = {
  pets: {
    name: "pets",
    columns: {
      name: { type: "text" },
      born: { type: "date" },
      client: { type: "reference", references: "clients" },
      ward: { type: "reference", references: "wards" },
    },
  },
  clients: {
    name: "clients",
    columns: {
      code: { type: "text" },
      vip: { type: "boolean" },
      home: { type: "reference", references: "clinics" },
    },
  },
};
const find = (name: string) => tables[name];
const groups = (column: string): RowCondition => ({ column, in: "groups" });

describe("a path through references", () => {
  test("one step and two steps that lead to a column the rule can compare", () => {
    expect(rulePathProblem(groups("pet.name"), tables.pets, find)).toBeUndefined();
    expect(rulePathProblem(groups("pet.client.code"), tables.pets, find)).toBeUndefined();
    expect(
      rulePathProblem({ column: "pet.client.code", is: "principal" }, tables.pets, find),
    ).toBeUndefined();
  });

  test("each broken step is named, with the whole path", () => {
    expect(rulePathProblem(groups("pet.client.code"), undefined, find)).toBe(
      '"pet.client.code" follows "pet" to a table this workspace does not have',
    );
    expect(rulePathProblem(groups("pet.owner.code"), tables.pets, find)).toBe(
      '"pet.owner.code" reads "owner", and "pets" has no such column',
    );
    expect(rulePathProblem(groups("pet.name.code"), tables.pets, find)).toBe(
      '"pet.name.code" follows "name" of "pets", which is a text column, not a reference',
    );
    expect(rulePathProblem(groups("pet.ward.code"), tables.pets, find)).toBe(
      '"pet.ward.code" follows "ward" to a table this workspace does not have',
    );
    expect(rulePathProblem(groups("pet.client.nope"), tables.pets, find)).toBe(
      '"pet.client.nope" reads "nope", and "clients" has no such column',
    );
    expect(rulePathProblem(groups("pet.client.vip"), tables.pets, find)).toBe(
      'a rule cannot compare the boolean column "pet.client.vip": use a text or uuid column, or an enum one',
    );
    expect(rulePathProblem(groups("pet.born"), tables.pets, find)).toContain(
      'the date column "pet.born"',
    );
  });

  test("a table that cannot be told stops the check without a problem", () => {
    expect(rulePathProblem(groups("pet.client.code"), tables.pets, () => "unknown")).toBe(
      undefined,
    );
  });

  test("the table's own check: the first step is a reference, and three steps at most", () => {
    const body = (column: string): TableBody => ({
      columns: {
        name: { type: "text" },
        pet: { type: "reference", references: "pets" },
      },
      policy: { type: "rules", rules: [{ allow: "read", when: groups(column) }] },
    });
    expect(checkTable(body("pet.client.code"))).toEqual([]);
    expect(checkTable(body("name.client.code"))).toEqual([
      {
        path: "/body/policy/rules/0/when/column",
        message: '"name.client.code" follows "name", which is a text column, not a reference',
      },
    ]);
    expect(checkTable(body("pet.client.home.code"))).toEqual([
      {
        path: "/body/policy/rules/0/when/column",
        message:
          '"pet.client.home.code" takes 4 steps, and a rule takes at most 3: two references, then the column it compares, as "pet.client.code"',
      },
    ]);
  });
});

describe("a bundle that holds the tables on the way", () => {
  const table = (path: string, body: Record<string, unknown>): BundleManifest => ({
    kind: "table",
    schemaVersion: 1,
    path,
    ownership: "code",
    body,
  });
  const clients = table("clients", { columns: { code: { type: "text" } } });
  const pets = table("pets", {
    columns: { client: { type: "reference", references: "clients" } },
  });
  const visits = (column: string) =>
    table("visits", {
      columns: { pet: { type: "reference", references: "pets" } },
      policy: { type: "rules", rules: [{ allow: "read", when: groups(column) }] },
    });

  test("a path through two of its tables is checked to the end", () => {
    expect(checkBundleManifests([clients, pets, visits("pet.client.code")])).toEqual([]);
    expect(checkBundleManifests([clients, pets, visits("pet.client.email")])).toEqual([
      'visits (table): /body/policy/rules/0/when/column "pet.client.email" reads "email", and "clients" has no such column',
    ]);
  });
});
