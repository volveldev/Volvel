import { sql } from "@volvel/db";
import { type Bundle, bundleDigest, PERMISSION_KINDS } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  AccessLockNeeded,
  changingAccess,
  HELD_AGAIN,
  heldAgain,
  lockAccess,
  mayRunAgain,
} from "./kernel/access-lock.js";
import type { Trx } from "./kernel/audit.js";
import { type ApiResponse, startTestApp, type TestApp } from "./testing.js";

/**
 * A write that matters asks the caller's access again inside its transaction, under the access
 * lock (#327). Each test takes the lock the way a change to access does, lets a write in, waits
 * until it waits for the lock, then takes the caller's access away and lets go: the write must be
 * judged by where the caller stands then.
 */

const PASSWORD = "a-good-long-password";

let t: TestApp;
let roles: Record<string, string>;

beforeAll(async () => {
  t = await startTestApp();
  roles = Object.fromEntries(
    (
      await t.db.selectFrom("role").select(["id", "name"]).where("builtin", "=", true).execute()
    ).map((role) => [role.name, role.id]),
  );
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

/** A bundle with one script, and with a role defined in code when `role` is given. */
const bundle = (role?: string): Bundle => {
  const unsigned = {
    formatVersion: 1 as const,
    sdkVersion: "0.2.0",
    core: { min: "0.0.0", below: "99.0.0" },
    manifests: [
      {
        kind: "script",
        schemaVersion: 1,
        path: "greet",
        ownership: "code" as const,
        body: {
          entry: "greet",
          input: { type: "object", properties: {} },
          output: { type: "object", properties: {} },
          timeoutSeconds: 30,
          retries: { limit: 0, delaySeconds: 0, backoff: false },
          uses: { connections: [], secrets: [], variables: [] },
        },
      },
      ...(role
        ? [
            {
              kind: "role",
              schemaVersion: 1,
              path: `roles/${role}`,
              ownership: "code" as const,
              body: { name: role, permissions: ["run:read"] },
            },
          ]
        : []),
    ],
    code: "export const greet = { execute: async () => ({}) };",
  };
  return { ...unsigned, digest: bundleDigest(unsigned) };
};

/** A tenant whose admin is Rex, with Vic a member who holds nothing, and a dev workspace. */
async function tenantOfRex(slug: string) {
  const id = (await t.admin.post("/tenants", { slug, name: slug })).body.id as string;
  const grant = await t.admin.post(`/tenants/${id}/access-grants`, {
    reason: "Setup",
    roleId: roles.tenant_admin,
  });
  const member = async (name: string) =>
    (
      await t.admin.post(`/tenants/${id}/members`, {
        email: `${name}@${slug}.example`,
        name,
        password: PASSWORD,
      })
    ).body.id as string;
  const rex = await member("rex");
  const vic = await member("vic");
  await t.admin.post(`/tenants/${id}/bindings`, {
    principalType: "member",
    principalId: rex,
    roleId: roles.tenant_admin,
  });
  await t.admin.delete(`/tenants/${id}/access-grants/${grant.body.id}`);
  const client = await t.signIn(`rex@${slug}.example`, PASSWORD);
  const dev = (
    await client.post(`/tenants/${id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" })
  ).body.id as string;
  return { id, rex, vic, dev, client };
}

/**
 * Holds the tenant's access lock alone, as a change to its access does, while `write` is sent.
 * Once the write waits for the lock, `change` runs in the same transaction, which then commits.
 */
async function whileAccessChanges(
  tenantId: string,
  write: () => Promise<ApiResponse>,
  change: (trx: Trx) => Promise<unknown>,
): Promise<ApiResponse> {
  let sent: Promise<ApiResponse> | undefined;
  await t.db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext('volvel:access'), hashtext(${tenantId}))`.execute(
      trx,
    );
    sent = write();
    await vi.waitFor(
      async () => {
        const waiting = await sql<{ n: number }>`
          select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and wait_event = 'advisory'`.execute(t.db);
        expect(waiting.rows[0]?.n).toBeGreaterThanOrEqual(1);
      },
      { timeout: 10_000, interval: 20 },
    );
    await change(trx);
  });
  return sent as Promise<ApiResponse>;
}

/** Takes away Rex's tenant admin role: he stays a member, with nothing. */
const unbind = (tenantId: string, memberId: string) => (trx: Trx) =>
  trx
    .deleteFrom("binding")
    .where("tenant_id", "=", tenantId)
    .where("principal_type", "=", "member")
    .where("principal_id", "=", memberId)
    .execute();

describe("which writes ask again (#327)", () => {
  test("every permission kind says whether a write it lets in is asked again, and how", () => {
    const kinds = PERMISSION_KINDS.map((one) => one.kind).sort();
    expect(Object.keys(HELD_AGAIN).sort()).toEqual(kinds);
    expect(heldAgain("binding:write")).toBe("exclusive");
    expect(heldAgain("secret:write")).toBe("shared");
    expect(heldAgain("binding:read")).toBeUndefined();
    expect(heldAgain("data:write")).toBeUndefined();
  });
});

describe("the access lock inside one transaction", () => {
  /** The advisory locks this connection holds, by mode. */
  const held = async (trx: Trx) =>
    (
      await sql<{ mode: string }>`
        select mode from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
        order by mode`.execute(trx)
    ).rows.map((row) => row.mode);

  test("asked again as it is held, or shared when it is held alone, it is not taken again", async () => {
    await t.db.transaction().execute(async (trx) => {
      await lockAccess(trx, "place-a", "shared");
      await lockAccess(trx, "place-a", "shared");
      expect(await held(trx)).toEqual(["ShareLock"]);
      await lockAccess(trx, "place-b", "exclusive");
      await lockAccess(trx, "place-b", "shared");
      await lockAccess(trx, "place-b", "exclusive");
      expect(await held(trx)).toEqual(["ExclusiveLock", "ShareLock"]);
      // Held alone, a change to access goes on.
      mayRunAgain(trx);
      await changingAccess(trx, "place-b");
    });
  });

  test("shared, it is not then taken alone: the write path runs again, anything else is a mistake", async () => {
    await t.db.transaction().execute(async (trx) => {
      await lockAccess(trx, "place-c", "shared");
      await expect(lockAccess(trx, "place-c", "exclusive")).rejects.toThrow(
        "A change to access at place-c came inside a write that took its lock shared.",
      );
    });
    await t.db.transaction().execute(async (trx) => {
      mayRunAgain(trx);
      await lockAccess(trx, "place-d", "shared");
      const error = await lockAccess(trx, "place-d", "exclusive").catch((one: unknown) => one);
      expect(error).toBeInstanceOf(AccessLockNeeded);
      expect((error as AccessLockNeeded).place).toBe("place-d");
    });
  });

  test("a change to access takes the lock alone, or has the write path run again with it", async () => {
    await t.db.transaction().execute(async (trx) => {
      await changingAccess(trx, "place-e");
      expect(await held(trx)).toEqual(["ExclusiveLock"]);
    });
    await t.db.transaction().execute(async (trx) => {
      mayRunAgain(trx);
      await expect(changingAccess(trx, "place-f")).rejects.toBeInstanceOf(AccessLockNeeded);
      expect(await held(trx)).toEqual([]);
    });
  });
});

describe("a write whose caller's access is taken while it waits is refused (#327)", () => {
  test("access: an admin whose role was taken does not give a role to someone else", async () => {
    const a = await tenantOfRex("again-access");
    const given = await whileAccessChanges(
      a.id,
      () =>
        a.client.post(`/tenants/${a.id}/bindings`, {
          principalType: "member",
          principalId: a.vic,
          roleId: roles.tenant_admin,
        }),
      unbind(a.id, a.rex),
    );
    expect(given.status, JSON.stringify(given.body)).toBe(403);
    const vics = await t.db
      .selectFrom("binding")
      .select("id")
      .where("tenant_id", "=", a.id)
      .where("principal_id", "=", a.vic)
      .execute();
    expect(vics).toEqual([]);
  });

  test("secrets: an admin removed from the tenant does not set a secret", async () => {
    const a = await tenantOfRex("again-secret");
    const ws = `/tenants/${a.id}/workspaces/${a.dev}`;
    // Nothing taken while it waited: the write goes through once the change is done.
    const kept = await whileAccessChanges(
      a.id,
      () => a.client.put(`${ws}/secrets/FIRST`, { value: "one" }),
      async () => {},
    );
    expect(kept.status, JSON.stringify(kept.body)).toBe(204);
    const set = await whileAccessChanges(
      a.id,
      () => a.client.put(`${ws}/secrets/TOKEN`, { value: "s3cret" }),
      async (trx) => {
        await unbind(a.id, a.rex)(trx);
        await trx
          .deleteFrom("tenant_member")
          .where("tenant_id", "=", a.id)
          .where("member_id", "=", a.rex)
          .execute();
      },
    );
    // No longer in the tenant: answered as one who never was.
    expect(set.status, JSON.stringify(set.body)).toBe(404);
    const names = (
      await t.db.selectFrom("secret").select("name").where("workspace_id", "=", a.dev).execute()
    ).map((one) => one.name);
    expect(names).toEqual(["FIRST"]);
  });

  test("deploys: a developer whose role was taken does not deploy", async () => {
    const a = await tenantOfRex("again-deploy");
    const ws = `/tenants/${a.id}/workspaces/${a.dev}`;
    const uploaded = await a.client.post(`${ws}/bundles`, bundle());
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const deployed = await whileAccessChanges(
      a.id,
      () => a.client.post(`${ws}/deployments`, { bundleId: uploaded.body.id }),
      unbind(a.id, a.rex),
    );
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(403);
    const active = await t.db
      .selectFrom("workspace")
      .select("active_bundle_id")
      .where("id", "=", a.dev)
      .executeTakeFirstOrThrow();
    expect(active.active_bundle_id).toBeNull();
  });

  test("settings: an admin whose role was taken does not rename the tenant", async () => {
    const a = await tenantOfRex("again-settings");
    const renamed = await whileAccessChanges(
      a.id,
      () => a.client.patch(`/tenants/${a.id}`, { name: "Taken over" }),
      unbind(a.id, a.rex),
    );
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(403);
    const now = await t.db
      .selectFrom("tenant")
      .select("name")
      .where("id", "=", a.id)
      .executeTakeFirstOrThrow();
    expect(now.name).toBe("again-settings");
  });

  test("a deploy takes the lock alone only when it brings roles or bindings", async () => {
    const a = await tenantOfRex("again-deploy-kinds");
    const ws = `/tenants/${a.id}/workspaces/${a.dev}`;
    const plain = (await a.client.post(`${ws}/bundles`, bundle())).body.id as string;
    const withRole = (await a.client.post(`${ws}/bundles`, bundle("readers"))).body.id as string;
    let second: Promise<ApiResponse> | undefined;
    await t.db.transaction().execute(async (trx) => {
      // Held shared, as a secret being set holds it.
      await sql`select pg_advisory_xact_lock_shared(hashtext('volvel:access'), hashtext(${a.id}))`.execute(
        trx,
      );
      // Without access in it, a deploy shares the lock: it goes through while the lock is held,
      // so it would not hold back an access change for longer than its own transaction.
      const first = await a.client.post(`${ws}/deployments`, { bundleId: plain });
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      // With a role, it takes the lock alone, so it waits for the writes that share it.
      second = a.client.post(`${ws}/deployments`, { bundleId: withRole });
      await vi.waitFor(
        async () => {
          const waiting = await sql<{ n: number }>`
            select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and wait_event = 'advisory'`.execute(t.db);
          expect(waiting.rows[0]?.n).toBeGreaterThanOrEqual(1);
        },
        { timeout: 10_000, interval: 20 },
      );
    });
    const deployed = await (second as Promise<ApiResponse>);
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(201);
    const role = await t.db
      .selectFrom("role")
      .select("name")
      .where("tenant_id", "=", a.id)
      .where("name", "=", "readers")
      .executeTakeFirst();
    expect(role?.name).toBe("readers");
  });

  test("an ordinary write does not wait for a change to access", async () => {
    const a = await tenantOfRex("again-ordinary");
    const ws = `/tenants/${a.id}/workspaces/${a.dev}`;
    const uploaded = await a.client.post(`${ws}/bundles`, bundle());
    expect(
      (await a.client.post(`${ws}/deployments`, { bundleId: uploaded.body.id })).status,
    ).toBeLessThan(300);
    await t.db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext('volvel:access'), hashtext(${a.id}))`.execute(
        trx,
      );
      // Started and answered while the lock is held: a run start is not asked again.
      const started = await a.client.post(`${ws}/runs`, { script: "greet", input: {} });
      expect(started.status, JSON.stringify(started.body)).toBe(201);
    });
  });
});
