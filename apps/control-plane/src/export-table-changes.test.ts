import { type Kysely, type PlatformSchema, sql } from "@volvel/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { exportTenant } from "./kernel/tenancy/export.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/**
 * An export reads from a snapshot. A change that puts a table's rows in a new file (a column's
 * type, a truncate, a drop) leaves an older snapshot an empty table, without an error. The export
 * must end then, and never hold a table without its rows.
 */

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery";
const fine = (r: Any) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};
const table = (columns: Record<string, unknown>) => ({
  kind: "table",
  schemaVersion: 1,
  ownership: "ui",
  body: { columns },
});
const integer = { amount: { type: "integer" }, note: { type: "text" } };

for (const own of [false, true]) {
  describe(own ? "in a tenant's own database" : "in Volvel's database", () => {
    let a: TestApp;
    let b: TestApp;
    beforeAll(async () => {
      [a, b] = await Promise.all([startTestApp({ tablesInOwnDatabase: own }), startTestApp()]);
    }, 120_000);
    afterAll(async () => {
      await a?.stop();
      await b?.stop();
    });

    interface Place {
      ws: string;
      alice: Client;
      data: Kysely<PlatformSchema>;
      target: ReturnType<typeof sql.id>;
    }
    /** Exports a table of 3 rows. `during` runs after the snapshot and before the table's turn. */
    async function exported(
      slug: string,
      during: (place: Place) => Promise<unknown>,
      before?: (place: Place) => Promise<unknown>,
    ) {
      const s = await tenantWith(a, slug, ["alice"]);
      const alice = s.clients.alice as Client;
      const w = fine(
        await alice.post(`/tenants/${s.id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" }),
      ).id;
      const ws = `/tenants/${s.id}/workspaces/${w}`;
      fine(await alice.put(`${ws}/resources/orders`, table(integer)));
      for (const amount of [1, 2, 3]) {
        fine(await alice.post(`${ws}/rows/orders`, { amount, note: "KEPT" }));
      }
      const data = (await a.kernel.data.forTenant(s.id)).owner;
      const { name } = await data
        .selectFrom("data_table")
        .select("physical_name as name")
        .where("workspace_id", "=", w)
        .executeTakeFirstOrThrow();
      const place = { ws, alice, data, target: sql.id(workspaceSchema(w), name) };
      await before?.(place);
      const parts: Buffer[] = [];
      let done = false;
      const pieces = exportTenant(a.kernel, s.id, { passphrase: PASSPHRASE, history: false });
      for await (const piece of pieces) {
        parts.push(piece);
        if (!done && piece.toString("latin1").includes("platform/")) {
          done = true;
          await during(place);
        }
      }
      expect(done).toBe(true);
      const report = fine(
        await b.admin.upload(
          "/instance/tenant-imports",
          Buffer.concat(parts),
          "application/x-tar",
          {
            "x-export-passphrase": PASSPHRASE,
          },
        ),
      );
      return report.counts[`${w}/${name}`] as number;
    }
    const ended = /the table "orders" changed while the export was made/;
    const retire = ({ ws, alice }: Place) => alice.delete(`${ws}/resources/orders`).then(fine);
    const purge = ({ ws, alice }: Place) =>
      alice.post(`${ws}/table-purges`, { table: "orders" }).then(fine);

    test("a column that gets another type ends the export", async () => {
      await expect(
        exported("widened", async ({ ws, alice }) => {
          const wider = table({ ...integer, amount: { type: "number" } });
          fine(await alice.put(`${ws}/resources/orders`, wider));
        }),
      ).rejects.toThrow(ended);
    });

    test("a table that is emptied, or written again whole, ends the export", async () => {
      await expect(
        exported("truncated", ({ data, target }) => sql`truncate ${target}`.execute(data)),
      ).rejects.toThrow(ended);
      await expect(
        exported("vacuumed", ({ data, target }) => sql`vacuum full ${target}`.execute(data)),
      ).rejects.toThrow(ended);
    });

    test("a table that is dropped ends the export, also when a new one has its name", async () => {
      await expect(exported("dropped", purge, retire)).rejects.toThrow(ended);
      await expect(
        exported(
          "again",
          async (place) => {
            await purge(place);
            fine(await place.alice.put(`${place.ws}/resources/orders`, table(integer)));
          },
          retire,
        ),
      ).rejects.toThrow(ended);
    });

    test("a retired column that is dropped ends the export", async () => {
      await expect(
        exported(
          "column",
          async ({ ws, alice }) =>
            fine(
              await alice.post(`${ws}/table-purges`, {
                table: "orders",
                column: "note",
              }),
            ),
          async ({ ws, alice }) =>
            fine(await alice.put(`${ws}/resources/orders`, table({ amount: { type: "integer" } }))),
        ),
      ).rejects.toThrow(ended);
    });

    test("work that keeps the table's rows does not end it, and every row is in it", async () => {
      expect(await exported("quiet", async () => {})).toBe(3);
      expect(
        await exported("added", async ({ ws, alice }) => {
          const more = { type: "text", required: true, default: "x" };
          fine(await alice.put(`${ws}/resources/orders`, table({ ...integer, more })));
        }),
      ).toBe(3);
      // As a model that replaces its rows does.
      expect(
        await exported("replaced", ({ data, target }) =>
          data.transaction().execute(async (trx) => {
            await sql`delete from ${target}`.execute(trx);
            await sql`insert into ${target} (id, amount) values (gen_random_uuid(), 9)`.execute(
              trx,
            );
          }),
        ),
      ).toBe(3);
    });

    if (own) return;

    test("one of Volvel's own tables that is written again whole ends it", async () => {
      await expect(
        exported("upgraded", ({ data }) => sql`vacuum full tenant_portal`.execute(data)),
      ).rejects.toThrow(/Volvel's own tables changed/);
    });

    test("the tenant's audit log says why an export stopped", async () => {
      const s = await tenantWith(a, "told", ["alice"]);
      const alice = s.clients.alice as Client;
      const { get } = a.kernel.storage;
      const file = await alice.upload(
        `/tenants/${s.id}/workspaces/${
          fine(
            await alice.post(`/tenants/${s.id}/workspaces`, {
              slug: "dev",
              name: "Dev",
              type: "dev",
            }),
          ).id
        }/files?name=a.txt`,
        "a",
        "text/plain",
      );
      fine(file);
      a.kernel.storage.get = async () => {
        throw new Error("a detail of the storage");
      };
      await alice.post(`/tenants/${s.id}/exports`, { passphrase: PASSPHRASE }).catch(() => {});
      a.kernel.storage.get = get;
      const log = fine(await alice.get(`/tenants/${s.id}/audit?action=tenant.export_stopped`));
      expect(log.items).toHaveLength(1);
      expect(log.items[0].details.reason).toContain("The log of the control plane has the reason");
      expect(JSON.stringify(log)).not.toContain("a detail of the storage");
    });
  });
}
