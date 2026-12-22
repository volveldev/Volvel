import { sql } from "@volvel/db";
import { APP_FACING_KINDS } from "@volvel/manifest";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { HELD_AGAIN } from "./kernel/access-lock.js";
import {
  type ApiResponse,
  type Client,
  startTestApp,
  type TestApp,
  tenantWith,
} from "./testing.js";

/**
 * A write that matters is refused when the key or the session it came with ended, or the account
 * behind it was turned off, after the request was let in and before the write commits (#346,
 * #347). The order is forced, never raced: a lock stops the write at a known point, the change is
 * made and committed, and the lock is let go.
 */

let t: TestApp;
let adminRole: string;

beforeAll(async () => {
  t = await startTestApp();
  adminRole = (
    await t.db
      .selectFrom("role")
      .select("id")
      .where("builtin", "=", true)
      .where("name", "=", "tenant_admin")
      .executeTakeFirstOrThrow()
  ).id;
}, 60_000);

afterAll(async () => {
  await t?.stop();
});

/** Waits until a statement of this database waits for one of these locks. */
const untilOneWaits = (...events: string[]) =>
  vi.waitFor(
    async () => {
      const waiting = await sql<{ n: number }>`
        select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and wait_event = any(${events})`.execute(t.db);
      expect(waiting.rows[0]?.n).toBeGreaterThanOrEqual(1);
    },
    { timeout: 10_000, interval: 20 },
  );

type Moment = "before it starts to write" | "before it commits";
const MOMENTS: Moment[] = ["before it starts to write", "before it commits"];

/** A place to write in: a tenant, and a workspace of it whose name is what the write changes. */
interface At {
  tenantId: string;
  workspaceId: string;
}

/**
 * Sends `write`, a change to the workspace's name, stops it, makes `change` and lets it go. It is
 * stopped either at the access lock, so nothing of it has run, or at the workspace's row, so its
 * permissions have been asked again already and only its commit is left.
 */
async function stopped(
  at: At,
  moment: Moment,
  write: () => Promise<ApiResponse>,
  change: () => Promise<unknown>,
): Promise<ApiResponse> {
  let sent: Promise<ApiResponse> | undefined;
  await t.db.transaction().execute(async (trx) => {
    await (moment === "before it commits"
      ? sql`select id from workspace where id = ${at.workspaceId} for update`
      : sql`select pg_advisory_xact_lock(hashtext('volvel:access'), hashtext(${at.tenantId}))`
    ).execute(trx);
    sent = write();
    await (moment === "before it commits"
      ? untilOneWaits("transactionid", "tuple")
      : untilOneWaits("advisory"));
    await change();
  });
  return sent as Promise<ApiResponse>;
}

const rename = (client: Client, at: At, name: string) =>
  client.patch(`/tenants/${at.tenantId}/workspaces/${at.workspaceId}`, { name });

const nameOf = async (at: At) =>
  (
    await t.db
      .selectFrom("workspace")
      .select("name")
      .where("id", "=", at.workspaceId)
      .executeTakeFirstOrThrow()
  ).name;

const ok = (response: ApiResponse) => {
  expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
  return response;
};

const workspaceOf = async (tenantId: string, admin: Client): Promise<At> => ({
  tenantId,
  workspaceId: ok(
    await admin.post(`/tenants/${tenantId}/workspaces`, { slug: "dev", name: "Dev", type: "dev" }),
  ).body.id,
});

/** One way to call, and what ends it. */
interface Caller {
  tenantId: string;
  admin: Client;
  client: Client;
  end: () => Promise<unknown>;
}

const disable = (id: string) => async () =>
  ok(await t.admin.patch(`/members/${id}`, { disabled: true }));

/** A service account of the tenant that administers it, and a key of its own. */
async function accountOf(tenantId: string, admin: Client) {
  const account = ok(await admin.post(`/tenants/${tenantId}/service-accounts`, { name: "robot" }))
    .body.id as string;
  ok(
    await admin.post(`/tenants/${tenantId}/bindings`, {
      principalType: "service_account",
      principalId: account,
      roleId: adminRole,
    }),
  );
  const key = ok(
    await admin.post(`/tenants/${tenantId}/service-accounts/${account}/api-keys`, { name: "k" }),
  ).body;
  return { account, keyId: key.id as string, client: t.withKey(key.token) };
}

const CALLERS: Record<string, (slug: string) => Promise<Caller>> = {
  "a person's key, revoked": async (slug) => {
    const a = await tenantWith(t, slug, ["rex"]);
    const rex = a.clients.rex as Client;
    const key = ok(await rex.post("/api-keys", { name: "k" })).body;
    return {
      tenantId: a.id,
      admin: a.clients.rex as Client,
      client: t.withKey(key.token),
      end: async () => ok(await rex.delete(`/api-keys/${key.id}`)),
    };
  },
  "a person's key, past its end": async (slug) => {
    const a = await tenantWith(t, slug, ["rex"]);
    const key = ok(await (a.clients.rex as Client).post("/api-keys", { name: "k" })).body;
    return {
      tenantId: a.id,
      admin: a.clients.rex as Client,
      client: t.withKey(key.token),
      end: () =>
        t.db
          .updateTable("api_key")
          .set({ expires_at: new Date(Date.now() - 1000) })
          .where("id", "=", key.id)
          .execute(),
    };
  },
  "a person's key, their account disabled": async (slug) => {
    const a = await tenantWith(t, slug, ["rex"]);
    const key = ok(await (a.clients.rex as Client).post("/api-keys", { name: "k" })).body;
    return {
      tenantId: a.id,
      admin: a.clients.rex as Client,
      client: t.withKey(key.token),
      end: disable(a.members.rex as string),
    };
  },
  "a console session, signed out": async (slug) => {
    const a = await tenantWith(t, slug, ["rex"]);
    const rex = a.clients.rex as Client;
    return {
      tenantId: a.id,
      admin: a.clients.rex as Client,
      client: rex,
      end: async () => ok(await rex.post("/auth/sign-out")),
    };
  },
  "a console session, past its end": async (slug) => {
    const a = await tenantWith(t, slug, ["rex"]);
    return {
      tenantId: a.id,
      admin: a.clients.rex as Client,
      client: a.clients.rex as Client,
      end: () =>
        t.db
          .updateTable("member_session" as never)
          .set({ expires_at: new Date(Date.now() - 1000) } as never)
          .where("member_id" as never, "=", a.members.rex as never)
          .execute(),
    };
  },
  "a console session, the account disabled": async (slug) => {
    const a = await tenantWith(t, slug, ["rex"]);
    return {
      tenantId: a.id,
      admin: a.clients.rex as Client,
      client: a.clients.rex as Client,
      end: disable(a.members.rex as string),
    };
  },
  "a service account's key, revoked": async (slug) => {
    const a = await tenantWith(t, slug, ["rex"]);
    const made = await accountOf(a.id, a.clients.rex as Client);
    return {
      tenantId: a.id,
      admin: a.clients.rex as Client,
      client: made.client,
      // Its route is a change to the tenant's access, so it waits for the write. What it writes:
      end: () =>
        t.db
          .updateTable("api_key")
          .set({ revoked_at: new Date() })
          .where("id", "=", made.keyId)
          .execute(),
    };
  },
  "an instance service account's key, the account turned off": async (slug) => {
    const a = await tenantWith(t, slug, ["rex"]);
    const at = "/instance/service-accounts";
    const account = ok(await t.admin.post(at, { name: slug, role: "instance_reader" })).body.id;
    ok(
      await (a.clients.rex as Client).post(`/tenants/${a.id}/bindings`, {
        principalType: "service_account",
        principalId: account,
        roleId: adminRole,
      }),
    );
    const key = ok(await t.admin.post(`${at}/${account}/api-keys`, { name: "k" })).body;
    return {
      tenantId: a.id,
      admin: a.clients.rex as Client,
      client: t.withKey(key.token),
      end: async () => ok(await t.admin.patch(`${at}/${account}`, { disabled: true })),
    };
  },
};

describe("a write that matters, from a caller that ended while it ran", () => {
  let made = 0;
  for (const [what, make] of Object.entries(CALLERS)) {
    test.each(MOMENTS)(`${what} %s: refused, and nothing is changed`, async (moment) => {
      const slug = `ended-${++made}`;
      const { tenantId, admin, client, end } = await make(slug);
      const at = await workspaceOf(tenantId, admin);
      // Nothing ended while it waited: it goes through.
      ok(
        await stopped(
          at,
          moment,
          () => rename(client, at, "Kept"),
          async () => {},
        ),
      );
      const refused = await stopped(at, moment, () => rename(client, at, "Changed"), end);
      expect(refused.status, JSON.stringify(refused.body)).toBe(401);
      expect(await nameOf(at)).toBe("Kept");
    });
  }
});

describe("the write and the end of its key, one at a time", () => {
  test("a write waits for a revocation that has not committed, and goes by how it ends", async () => {
    const a = await tenantWith(t, "ended-waits", ["rex"]);
    const at = await workspaceOf(a.id, a.clients.rex as Client);
    const key = ok(await (a.clients.rex as Client).post("/api-keys", { name: "k" })).body;
    const client = t.withKey(key.token);
    // Used once, so that a request notes no use of the key while its row is held.
    ok(await client.get("/me"));
    const during = async (name: string, commits: boolean) => {
      let sent: Promise<ApiResponse> | undefined;
      await t.db
        .transaction()
        .execute(async (trx) => {
          await trx
            .updateTable("api_key")
            .set({ revoked_at: new Date() })
            .where("id", "=", key.id)
            .execute();
          sent = rename(client, at, name);
          await untilOneWaits("transactionid", "tuple");
          if (!commits) throw new Error("taken back");
        })
        .catch((error: Error) => expect(error.message).toBe("taken back"));
      return sent as Promise<ApiResponse>;
    };
    ok(await during("Taken back", false));
    expect((await during("Revoked", true)).status).toBe(401);
    expect(await nameOf(at)).toBe("Taken back");
  });
});

describe("a change that ends its own caller goes through", () => {
  test("a service account revokes the key it calls with", async () => {
    const a = await tenantWith(t, "ends-own-key", ["rex"]);
    const { account, keyId, client } = await accountOf(a.id, a.clients.rex as Client);
    ok(await client.delete(`/tenants/${a.id}/service-accounts/${account}/api-keys/${keyId}`));
    expect((await client.get("/me")).status).toBe(401);
  });

  test("a person leaves their only tenant, which ends their sessions", async () => {
    const a = await tenantWith(t, "ends-own-session", ["rex", "ann"]);
    const rex = a.clients.rex as Client;
    ok(await rex.delete(`/tenants/${a.id}/members/${a.members.rex}`));
    expect((await rex.get("/me")).status).toBe(401);
  });
});

describe("what is not refused, and what does not wait", () => {
  test("changes one person makes at the same time do not stop each other", async () => {
    const all = await Promise.all(
      Array.from({ length: 8 }, (_, n) =>
        t.admin.post("/tenants", { slug: `at-once-${n}`, name: "At once" }),
      ),
    );
    expect(all.map((one) => one.status)).toEqual(all.map(() => 201));
  });

  test("no permission an app gives is asked again: an end user or an app sign-in makes no such write", () => {
    expect(APP_FACING_KINDS.filter((kind) => HELD_AGAIN[kind] !== null)).toEqual([]);
  });

  /** A copy with rows that was answered and waits for its turn, and `change` made while it does. */
  async function cloneWhile(
    slug: string,
    change: (rex: string, client: Client) => Promise<unknown>,
  ) {
    const a = await tenantWith(t, slug, ["rex"]);
    const rex = a.clients.rex as Client;
    const { workspaceId } = await workspaceOf(a.id, rex);
    let id = "";
    await t.db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext('workspace-clone-with-data'))`.execute(trx);
      id = ok(
        await rex.post(`/tenants/${a.id}/workspaces/${workspaceId}/clones`, {
          slug: "copy",
          name: "Copy",
          withData: true,
        }),
      ).body.id;
      await untilOneWaits("advisory");
      await change(a.members.rex as string, rex);
    });
    return vi.waitFor(
      async () => {
        const row = await t.db
          .selectFrom("workspace_clone")
          .select(["status", "error"])
          .where("id", "=", id)
          .executeTakeFirstOrThrow();
        expect(["succeeded", "failed"]).toContain(row.status);
        return row;
      },
      { timeout: 10_000, interval: 20 },
    );
  }

  test("a clone that was answered goes on after its person signs out", async () => {
    const done = await cloneWhile("clone-signed-out", (_, rex) => rex.post("/auth/sign-out"));
    expect(done).toEqual({ status: "succeeded", error: null });
  });

  test("a clone of a person whose account was disabled copies nothing", async () => {
    const done = await cloneWhile("clone-disabled", (rex) => disable(rex)());
    expect(done).toEqual({ status: "failed", error: "The account that started it is disabled." });
  });
});
