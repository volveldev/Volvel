import { expect, test } from "vitest";
import { HttpError } from "../errors.js";
import { TenantGate } from "./gate.js";

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a tenant past its share waits its turn, and the others do not wait at all", async () => {
  const gate = new TenantGate(1, 2000);
  const order: string[] = [];
  const slow = gate.run("a", async () => {
    await later(150);
    order.push("a1");
  });
  const queued = gate.run("a", async () => {
    order.push("a2");
  });
  await gate.run("b", async () => {
    order.push("b");
  });
  await Promise.all([slow, queued]);
  expect(order).toEqual(["b", "a1", "a2"]);
  expect(gate.open("a")).toBe(0);
});

test("one that waits too long is told the database is busy, and when to try again", async () => {
  const gate = new TenantGate(1, 100);
  const held = gate.run("a", () => later(300));
  const refused = await gate.run("a", async () => "ran").catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(HttpError);
  expect(refused).toMatchObject({ statusCode: 503, problemCode: "busy" });
  expect((refused as HttpError).headers).toEqual({ "retry-after": "2" });
  await held;
  // Its place was given up: the next one gets a turn straight away.
  expect(await gate.run("a", async () => "ran")).toBe("ran");
});

test("a turn is handed on even when the work fails", async () => {
  const gate = new TenantGate(1, 1000);
  await expect(
    gate.run("a", async () => {
      throw new Error("no");
    }),
  ).rejects.toThrow("no");
  expect(await gate.run("a", async () => "ran")).toBe("ran");
});

test("the share is at least one, and is what was asked above that", () => {
  expect(new TenantGate(0).limit).toBe(1);
  expect(new TenantGate(-3).limit).toBe(1);
  expect(new TenantGate(3).limit).toBe(3);
});

test("a share of two lets two in at once, and counts them out one by one", async () => {
  const gate = new TenantGate(2, 1000);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = gate.run("a", () => hold);
  const second = gate.run("a", () => later(20));
  await later(5);
  expect(gate.open("a")).toBe(2);
  await second;
  // One left: the count goes down by one, not to nothing.
  expect(gate.open("a")).toBe(1);
  release();
  await first;
  expect(gate.open("a")).toBe(0);
});

test("each waiting request gets its turn in order, also after the first has had its own", async () => {
  const gate = new TenantGate(1, 1000);
  const order: string[] = [];
  const a = gate.run("a", async () => {
    await later(30);
    order.push("a1");
  });
  const b = gate.run("a", async () => {
    await later(30);
    order.push("a2");
  });
  const c = gate.run("a", async () => {
    order.push("a3");
  });
  await Promise.all([a, b, c]);
  expect(order).toEqual(["a1", "a2", "a3"]);
  expect(gate.open("a")).toBe(0);
});

test("a request handed its turn is not later counted as gone by its own timer", async () => {
  // b waits, and is handed its turn before its wait runs out. Its timer must then stop: if it
  // went off, it would drop the queue c waits in, and c would wait for a turn that never came.
  const gate = new TenantGate(1, 120);
  const a = gate.run("a", () => later(20));
  const b = gate.run("a", () => later(120));
  await later(100);
  const c = gate.run("a", async () => "ran");
  await Promise.all([a, b]);
  expect(await c).toBe("ran");
});

test("a request whose wait ran out leaves the queue, and the turn goes to the next", async () => {
  const gate = new TenantGate(1, 80);
  const held = gate.run("a", () => later(120));
  const gone = gate.run("a", async () => "ran").catch((error: unknown) => error);
  await later(100);
  const next = gate.run("a", async () => "next");
  expect(await gone).toBeInstanceOf(HttpError);
  await held;
  expect(await next).toBe("next");
  expect(gate.open("a")).toBe(0);
});

test("when one waiting request gives up, the ones behind it keep their place", async () => {
  const gate = new TenantGate(1, 100);
  const held = gate.run("a", () => later(130));
  const first = gate.run("a", async () => "first").catch((error: unknown) => error);
  await later(50);
  const second = gate.run("a", async () => "second");
  expect(await first).toBeInstanceOf(HttpError);
  await held;
  expect(await second).toBe("second");
});
