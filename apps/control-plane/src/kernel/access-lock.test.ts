// Which writes are asked again under the access lock, and in what order places are locked, with no
// database (issue #446, `pnpm mutation --module access-lock`). held-again.test.ts runs the lock.
import { describe, expect, test } from "vitest";
import { HELD_AGAIN, heldAgain, INSTANCE_PLACE, placeOrder } from "./access-lock.js";

describe("which writes are asked again (#327)", () => {
  test("a change to who may do what takes the lock alone", () => {
    for (const kind of [
      "access",
      "access_grant",
      "binding",
      "end_user",
      "end_user_group",
      "group",
      "member",
      "role",
      "service_account",
      "sso",
    ]) {
      expect(heldAgain(`${kind}:write`), kind).toBe("exclusive");
      expect(heldAgain(`${kind}:delete`), kind).toBe("exclusive");
    }
  });

  test("credentials, settings, and what runs and where share it", () => {
    for (const kind of [
      "deployment",
      "git",
      "promotion",
      "tenant",
      "workspace",
      "approval",
      "assistant_settings",
      "connection",
      "data_source",
      "domain",
      "export",
      "instance",
      "portal",
      "secret",
      "worker",
      "workspace_production",
    ]) {
      expect(heldAgain(`${kind}:write`), kind).toBe("shared");
    }
  });

  test("the work done in a tenant is not asked again, and nor is a read", () => {
    const notAsked = Object.entries(HELD_AGAIN).filter(([, mode]) => mode === null);
    expect(notAsked.length).toBeGreaterThan(0);
    for (const [kind] of notAsked) expect(heldAgain(`${kind}:write`), kind).toBeUndefined();
    expect(heldAgain("binding:read")).toBeUndefined();
    expect(heldAgain("secret:read")).toBeUndefined();
    expect(heldAgain("nothing:write")).toBeUndefined();
    expect(heldAgain("binding")).toBe("exclusive");
  });
});

describe("the order places are locked in", () => {
  test("tenants by their id, and the instance after them all", () => {
    const places = [INSTANCE_PLACE, "t-b", "t-a", INSTANCE_PLACE, "t-c"];
    expect([...places].sort(placeOrder)).toEqual([
      "t-a",
      "t-b",
      "t-c",
      INSTANCE_PLACE,
      INSTANCE_PLACE,
    ]);
    expect(placeOrder(INSTANCE_PLACE, INSTANCE_PLACE)).toBe(0);
    expect(placeOrder(INSTANCE_PLACE, "t-a")).toBe(1);
    expect(placeOrder("t-a", INSTANCE_PLACE)).toBe(-1);
    expect(placeOrder("t-a", "t-a")).toBe(0);
    expect(placeOrder("t-a", "t-b")).toBeLessThan(0);
    expect(INSTANCE_PLACE).toBe("instance");
  });
});
