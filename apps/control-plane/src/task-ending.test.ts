import { sql } from "@volvel/db";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { endTask, onTaskEnded, queueTask } from "./kernel/execution/tasks.js";
import { startTestApp, type TestApp } from "./testing.js";

/**
 * #89. A task is ended, and what its kind does then is done, in one transaction: whoever waits
 * for the task to end and then reads what it wrote finds it there. Ended first and done after, a
 * draft's schema read from code was missing for a moment after its task said it had succeeded,
 * and the test that read it failed on a slow machine.
 */
let t: TestApp;
let at: { tenantId: string; workspaceId: string };

beforeAll(async () => {
  t = await startTestApp();
  const tenant = (await t.admin.post("/tenants", { slug: "ending", name: "Ending" })).body.id;
  const grant = await t.admin.post(`/tenants/${tenant}/access-grants`, {
    reason: "Setup",
    roleId: "00000000-0000-7000-8000-000000000002",
  });
  const workspace = (
    await t.admin.post(`/tenants/${tenant}/workspaces`, {
      slug: "main",
      name: "Main",
      type: "production",
    })
  ).body.id as string;
  await t.admin.delete(`/tenants/${tenant}/access-grants/${grant.body.id}`);
  at = { tenantId: tenant, workspaceId: workspace };
});
afterAll(async () => {
  await t?.stop();
});

const statusOf = async (id: string) =>
  (await t.db.selectFrom("task").select("status").where("id", "=", id).executeTakeFirstOrThrow())
    .status;

test("while a task's ending is done, nobody sees the task ended; once seen ended, its ending is done", async () => {
  const task = await queueTask(t.db, { ...at, kind: "deliver", request: {}, subject: "none:x" });
  const seenDuring: string[] = [];
  onTaskEnded("deliver", async (_kernel, ended, _outcome, db) => {
    // From another connection: not yet ended.
    seenDuring.push(await statusOf(ended.id));
    // From the ending's own: ended.
    seenDuring.push(
      (
        await db
          .selectFrom("task")
          .select("status")
          .where("id", "=", ended.id)
          .executeTakeFirstOrThrow()
      ).status,
    );
  });
  await endTask(t.kernel, undefined, task.id, { result: {} });
  expect(seenDuring).toEqual(["queued", "succeeded"]);
  expect(await statusOf(task.id)).toBe("succeeded");
});

test("an ending that fails is undone alone: the task stays ended, and the failure is logged", async () => {
  const task = await queueTask(t.db, { ...at, kind: "deliver", request: {}, subject: "none:y" });
  const logged = vi.spyOn(t.kernel.log, "error").mockImplementation(() => undefined);
  onTaskEnded("deliver", async (_kernel, _ended, _outcome, db) => {
    // A statement that fails, as a broken handler's would, inside the ending's transaction.
    await sql`select * from no_such_table`.execute(db);
  });
  await endTask(t.kernel, undefined, task.id, { result: {} });
  expect(await statusOf(task.id)).toBe("succeeded");
  expect(logged).toHaveBeenCalledWith(
    expect.objectContaining({ taskId: task.id }),
    "a task's ending failed",
  );
  logged.mockRestore();
});

test("a task another ended first is left as it is, and its ending not done again", async () => {
  const task = await queueTask(t.db, { ...at, kind: "deliver", request: {}, subject: "none:z" });
  let calls = 0;
  onTaskEnded("deliver", async () => {
    calls += 1;
  });
  await endTask(t.kernel, undefined, task.id, { result: {} });
  await endTask(t.kernel, undefined, task.id, { error: { message: "late" } });
  expect(calls).toBe(1);
  expect(await statusOf(task.id)).toBe("succeeded");
});
