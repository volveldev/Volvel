import { type Bundle, type BundleManifest, bundleDigest } from "@volvel/manifest";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { fireDueSchedules, scheduleProblem, scheduleSeed } from "./kernel/execution/triggers.js";
import { startTestApp, type TestApp } from "./testing.js";

// One schedule's problem never holds up another's: a schedule whose next time cannot be worked
// out fires its time, says so on itself and moves on, and the schedules due after it, of any
// tenant, still fire. Times around a change of the clocks go forward. A tick ends in time.
// No worker runs here, so what starts stays queued.

let t: TestApp;

const manifest = (kind: string, path: string, body: Record<string, unknown>): BundleManifest => ({
  kind,
  schemaVersion: 1,
  path,
  ownership: "code",
  body,
});
const work = manifest("script", "work", {
  entry: "work",
  input: { type: "object" },
  output: { type: "object" },
  timeoutSeconds: 30,
  retries: { limit: 0, delaySeconds: 0, backoff: false },
  uses: { connections: [], secrets: [], variables: [] },
});

type Schedule = { path: string; cron: string; timezone?: string };

function bundle(manifests: BundleManifest[]): Bundle {
  const body = {
    formatVersion: 1 as const,
    sdkVersion: "0.5.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [work, ...manifests],
    code: "export const work = { execute: async () => ({}) };",
  };
  return { ...body, digest: bundleDigest(body) } as Bundle;
}
const schedules = (list: Schedule[]) =>
  list.map((one) =>
    manifest("schedule", one.path, {
      script: "work",
      cron: one.cron,
      ...(one.timezone ? { timezone: one.timezone } : {}),
    }),
  );

/** A tenant with one workspace. */
async function tenant(slug: string) {
  const id = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const role = await t.db
    .selectFrom("role")
    .select("id")
    .where("builtin", "=", true)
    .where("name", "=", "tenant_admin")
    .executeTakeFirstOrThrow();
  await t.admin.post(`/tenants/${id}/access-grants`, { reason: "Setup", roleId: role.id });
  const created = await t.admin.post(`/tenants/${id}/workspaces`, {
    slug: "main",
    name: "Main",
    type: "production",
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return {
    ws: `/tenants/${id}/workspaces/${created.body.id}`,
    workspaceId: created.body.id as string,
  };
}

async function deploy(ws: string, manifests: BundleManifest[]) {
  const uploaded = await t.admin.post(`${ws}/bundles`, bundle(manifests));
  expect(uploaded.status, JSON.stringify(uploaded.body)).toBeLessThan(300);
  return t.admin.post(`${ws}/deployments`, { bundleId: uploaded.body.id });
}

/** A tenant with its schedules deployed. */
async function tenantWith(slug: string, list: Schedule[]) {
  const made = await tenant(slug);
  const deployed = await deploy(made.ws, schedules(list));
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  return made;
}

const listed = async (ws: string, path: string) =>
  ((await t.admin.get(`${ws}/triggers`)).body.items as Record<string, any>[]).find(
    (one) => one.path === path,
  ) as Record<string, any>;
const dueAt = (workspaceId: string, at: string) =>
  t.db
    .updateTable("trigger_state")
    .set({ next_fire_at: new Date(at) })
    .where("workspace_id", "=", workspaceId)
    .execute();
const turnOff = (workspaceId?: string) => {
  const all = t.db.updateTable("trigger_state").set({ enabled: false });
  return (workspaceId ? all.where("workspace_id", "=", workspaceId) : all).execute();
};
const runsOf = async (workspaceId: string) =>
  Number(
    (
      await t.db
        .selectFrom("run")
        .select((eb) => eb.fn.countAll().as("n"))
        .where("workspace_id", "=", workspaceId)
        .executeTakeFirstOrThrow()
    ).n,
  );
const nextOf = async (workspaceId: string) =>
  (
    await t.db
      .selectFrom("trigger_state")
      .select("next_fire_at")
      .where("workspace_id", "=", workspaceId)
      .execute()
  ).map((row) => row.next_fire_at);

/** A tick, or "still going" when it has not ended within the time. */
const tick = (now: string, within = 8_000) =>
  Promise.race([
    fireDueSchedules(t.kernel, new Date(now)).then(
      (fired) => `fired ${fired}`,
      (error: Error) => `threw ${error.message}`,
    ),
    new Promise<string>((done) => setTimeout(() => done("still going"), within)),
  ]);

beforeAll(async () => {
  t = await startTestApp();
});

// Each test's schedules are its own: those of the tests before it no longer fire.
afterEach(async () => {
  await turnOff();
});

afterAll(async () => {
  await t?.stop();
});

test("a schedule whose next time cannot be worked out fires its time, and does not stop another tenant's schedule", async () => {
  const first = await tenantWith("first", [{ path: "weekly", cron: "0 9 * * 0" }]);
  const second = await tenantWith("second", [{ path: "hourly", cron: "0 * * * *" }]);
  // A schedule kept from before its line was checked as it is now.
  await t.db
    .updateTable("trigger_state")
    .set({ config: JSON.stringify({ cron: "61 * * * *" }) })
    .where("workspace_id", "=", first.workspaceId)
    .execute();
  await dueAt(first.workspaceId, "2027-03-28T22:00:00Z");
  await dueAt(second.workspaceId, "2027-03-29T00:00:00Z");

  expect(await tick("2027-03-30T00:00:00Z")).toBe("fired 2");

  // The other tenant's schedule started its run, and moved on to its next time.
  expect(await runsOf(second.workspaceId)).toBe(1);
  expect(await nextOf(second.workspaceId)).toEqual([new Date("2027-03-30T01:00:00Z")]);
  // The one with the problem started the run that was due, and says why it has no next time
  // where its tenant sees why a trigger is not starting anything.
  expect(await runsOf(first.workspaceId)).toBe(1);
  const held = await listed(first.ws, "weekly");
  expect(held.nextFireAt).toBeNull();
  expect(held.lastRefusal).toMatchObject({ reason: "error" });
  expect(held.lastRefusal.problem).toBe(
    '"61 * * * *" is not a usable cron expression: Constraint error, got value 61 expected ' +
      "range 0-59. It does not start again until you deploy it with a cron line the scheduler " +
      "can calculate.",
  );

  expect(await tick("2027-03-30T00:00:00Z")).toBe("fired 0");
});

test("a schedule with H keeps the minute it was deployed with, at every run", async () => {
  const { ws } = await tenantWith("spread", [{ path: "spread", cron: "H * * * *" }]);
  const deployed = new Date((await listed(ws, "spread")).nextFireAt);
  const minute = deployed.getUTCMinutes();
  let at = deployed;
  for (let hour = 0; hour < 3; hour += 1) {
    expect(await tick(new Date(at.getTime() + 1000).toISOString())).toBe("fired 1");
    at = new Date((await listed(ws, "spread")).nextFireAt);
    expect(at.getUTCMinutes()).toBe(minute);
  }
});

test("every hour on Lord Howe Island goes forward through its change of the clocks, and the other tenants' schedules fire", async () => {
  const howe = await tenantWith("howe", [
    { path: "hourly", cron: "0 * * * *", timezone: "Australia/Lord_Howe" },
  ]);
  const other = await tenantWith("other", [{ path: "hourly", cron: "5 * * * *" }]);
  // 4 April 2027: 02:00 becomes 01:30, at 15:00 UTC.
  await dueAt(howe.workspaceId, "2027-04-03T14:00:00Z");
  await dueAt(other.workspaceId, "2027-04-03T14:00:03Z");

  expect(await tick("2027-04-03T14:00:05Z")).toBe("fired 2");
  expect(await runsOf(howe.workspaceId)).toBe(1);
  expect(await runsOf(other.workspaceId)).toBe(1);
  // 02:00 shows once, after the clocks went back, at 15:30 UTC.
  expect(await nextOf(howe.workspaceId)).toEqual([new Date("2027-04-03T15:30:00Z")]);
});

test("ten schedules near a change of the clocks do not hold up another tenant's schedule", async () => {
  const many = await tenantWith(
    "many",
    Array.from({ length: 10 }, (_, i) => ({
      path: `weekly-${i}`,
      cron: "0 9 * * 0",
      timezone: "Australia/Lord_Howe",
    })),
  );
  const victim = await tenantWith("victim", [{ path: "hourly", cron: "30 * * * *" }]);
  await dueAt(many.workspaceId, "2027-03-27T22:00:00Z");
  await dueAt(victim.workspaceId, "2027-03-27T22:30:00Z");

  const started = performance.now();
  expect(await tick("2027-03-27T22:30:05Z")).toBe("fired 11");
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(await runsOf(victim.workspaceId)).toBe(1);
  // Sunday 09:00 on Lord Howe a week later is 22:30 UTC: the clocks went back on 4 April.
  expect(new Set((await nextOf(many.workspaceId)).map((one) => one?.toISOString()))).toEqual(
    new Set(["2027-04-03T22:30:00.000Z"]),
  );
});

test("a key that changes what H stands for is checked again when it is deployed", async () => {
  const flow = (key: string) =>
    manifest("flow", "nightly", {
      nodes: {
        tick: { type: "trigger", key, trigger: { type: "schedule", cron: "0 3,H * * *" } },
        step: { type: "script", script: "work" },
      },
      edges: [{ from: "tick", to: "step" }],
    });
  const { ws, workspaceId } = await tenant("keyed");
  // A first key whose H is not 3.
  let first = "";
  for (let i = 0; i < 20 && !first; i += 1) {
    if ((await deploy(ws, [flow(`first_${i}`)])).status === 201) first = `first_${i}`;
  }
  expect(first).not.toBe("");
  const row = await t.db
    .selectFrom("trigger_state")
    .select("resource_id")
    .where("workspace_id", "=", workspaceId)
    .executeTakeFirstOrThrow();
  // A key whose H is 3 for this schedule.
  let three = "";
  for (let i = 0; i < 1000 && !three; i += 1) {
    if (scheduleProblem({ cron: "0 3,H * * *", seed: scheduleSeed(row.resource_id, `k${i}`) })) {
      three = `k${i}`;
    }
  }
  const refused = await deploy(ws, [flow(three)]);
  expect(refused.status).toBe(400);
  expect(JSON.stringify(refused.body)).toContain(
    "H stands for 3 for this schedule, and the line already has 3.",
  );
});

test("every five minutes on the Chatham Islands goes forward through its change of the clocks", async () => {
  const chatham = await tenantWith("chatham", [
    { path: "often", cron: "*/5 * * * *", timezone: "Pacific/Chatham" },
  ]);
  const bystander = await tenantWith("bystander", [{ path: "hourly", cron: "1 * * * *" }]);
  // 4 April 2027: 03:45 becomes 02:45, at 14:00 UTC.
  await dueAt(chatham.workspaceId, "2027-04-03T13:05:00Z");
  await dueAt(bystander.workspaceId, "2027-04-03T13:10:01Z");

  expect(await tick("2027-04-03T13:05:02Z")).toBe("fired 1");
  expect(await nextOf(chatham.workspaceId)).toEqual([new Date("2027-04-03T13:10:00Z")]);
  expect(await tick("2027-04-03T13:10:02Z")).toBe("fired 2");
  expect(await runsOf(bystander.workspaceId)).toBe(1);
  expect(await nextOf(chatham.workspaceId)).toEqual([new Date("2027-04-03T13:15:00Z")]);
  await turnOff(bystander.workspaceId);
  // Through the change: every real five minutes, the repeated hour too, and never back.
  let at = Date.parse("2027-04-03T13:15:00Z");
  for (let i = 0; i < 20; i += 1) {
    expect(await tick(new Date(at + 2_000).toISOString())).toBe("fired 1");
    const [next] = await nextOf(chatham.workspaceId);
    expect(next?.getTime()).toBe(at + 5 * 60_000);
    at = next?.getTime() ?? 0;
  }
});

test("a deploy of a hundred schedules in a zone whose clocks change takes less than 5 seconds", async () => {
  const { ws, workspaceId } = await tenant("hundred");
  const started = performance.now();
  const deployed = await deploy(
    ws,
    schedules(
      Array.from({ length: 100 }, (_, i) => ({
        path: `every-minute-${i}`,
        cron: "* * * * *",
        timezone: "America/New_York",
      })),
    ),
  );
  const took = performance.now() - started;
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
  // 0.8 s on a developer's machine and up to 2.1 s on a shared CI runner; checking every line
  // again, as before, took 5.4 s here and 17 s on CI, so 5 s still tells the two apart.
  expect(took).toBeLessThan(5_000);
  expect(await nextOf(workspaceId)).toHaveLength(100);
});
