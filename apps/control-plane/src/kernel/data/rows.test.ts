import { newId } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestApp, type TestApp } from "../../testing.js";
import { scopeFor, signedClaim } from "./rows.js";

/**
 * Who a request for rows is made for: the claim a table's rules read, and what it says of the
 * person (#446). The rules themselves are held in `data-access.test.ts` and
 * `row-rules-reference.test.ts`.
 */

describe("a claim", () => {
  /** A store that signs nothing, so the claim can be read as it is written. */
  const plain = { sign: (claim: string) => claim };
  const at = { tenantId: newId(), workspaceId: newId() };

  test("is good for as long as a statement may run, and five minutes more", () => {
    const before = Math.floor(Date.now() / 1000);
    const claim = JSON.parse(signedClaim(plain, at, { principalId: newId(), all: false }, 2500));
    const after = Math.floor(Date.now() / 1000);
    expect(claim.exp).toBeGreaterThanOrEqual(before + 3 + 300);
    expect(claim.exp).toBeLessThanOrEqual(after + 3 + 300);
  });

  test("names the tenant and workspace, and for someone with no groups or attributes, none", () => {
    const claim = JSON.parse(signedClaim(plain, at, { principalId: null, all: false }, 1000));
    expect(claim).toEqual({
      tenant: at.tenantId,
      workspace: at.workspaceId,
      principal: "",
      all: false,
      groups: [],
      attrs: {},
      exp: claim.exp,
    });
  });
});

describe("an end user's scope", () => {
  let t: TestApp;
  let acme: string;
  let globex: string;
  let user: string;
  let customers: string;
  let elsewhere: string;

  beforeAll(async () => {
    t = await startTestApp();
    acme = (await t.admin.post("/tenants", { slug: "acme", name: "Acme" })).body.id as string;
    globex = (await t.admin.post("/tenants", { slug: "globex", name: "Globex" })).body.id as string;
    user = newId();
    await t.db
      .insertInto("end_user")
      .values({
        id: user,
        tenant_id: acme,
        email: "ed@rows.example",
        name: "Ed",
        attributes: JSON.stringify({ region: "north" }),
      } as never)
      .execute();
    customers = newId();
    elsewhere = newId();
    await t.db
      .insertInto("end_user_group")
      .values([
        { id: customers, tenant_id: acme, name: "customers" },
        { id: elsewhere, tenant_id: globex, name: "theirs" },
      ] as never)
      .execute();
    await t.db
      .insertInto("end_user_group_member")
      .values([
        { group_id: customers, end_user_id: user },
        { group_id: elsewhere, end_user_id: user },
      ] as never)
      .execute();
  }, 60_000);

  afterAll(async () => {
    await t?.stop();
  });

  test("holds their groups and attributes in their own tenant, and no group of another", async () => {
    const scope = await scopeFor(t.kernel, acme, { type: "end_user", id: user }, false);
    expect(scope.principalId).toBe(user);
    expect(scope.groups).toContain(customers);
    expect(scope.groups).toContain("customers");
    expect(scope.groups).not.toContain(elsewhere);
    expect(scope.groups).not.toContain("theirs");
    expect(scope.attributes).toEqual({ region: "north" });
  });

  test("holds none of their attributes in another tenant", async () => {
    const scope = await scopeFor(t.kernel, globex, { type: "end_user", id: user }, false);
    expect(scope.attributes).toEqual({});
    expect(scope.groups).not.toContain(customers);
  });
});
