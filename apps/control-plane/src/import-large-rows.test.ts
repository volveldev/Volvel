import { createHash } from "node:crypto";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newId, sql } from "@volvel/db";
import { afterAll, beforeAll, expect, test } from "vitest";
import { workspaceSchema } from "./kernel/data/apply.js";
import { manifestText, partBytes } from "./kernel/tenancy/export.js";
import { TAR_END, tarEntry, tarIndex, tarRead } from "./kernel/tenancy/tar.js";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

// biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
type Any = any;
const PASSPHRASE = "correct horse battery";
let a: TestApp;
let b: TestApp;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "large-rows-"));
  [a, b] = await Promise.all([startTestApp(), startTestApp()]);
}, 120_000);
afterAll(async () => {
  await a?.stop();
  await b?.stop();
  await rm(dir, { recursive: true, force: true });
});
const fine = (r: Any) => {
  expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBeLessThan(300);
  return r.body;
};
const bring = (file: Buffer) =>
  b.admin.upload("/instance/tenant-imports", file, "application/x-tar", {
    "x-export-passphrase": PASSPHRASE,
  });

/** The archive with all rows of each custom table in one part, as exports before 0.15.0 had them. */
async function inOnePart(tenantId: string, archive: Buffer) {
  const path = join(dir, `${newId()}.tar`);
  await writeFile(path, archive);
  const file = await open(path);
  try {
    const joined = new Map<string, Buffer[]>();
    let manifest: Any;
    for (const entry of await tarIndex(file)) {
      const content = await tarRead(file, entry);
      if (entry.path === "manifest.json") manifest = JSON.parse(content.toString("utf8"));
      else {
        const custom = entry.path.startsWith("data/") && !entry.path.startsWith("data/catalog/");
        const to = custom ? entry.path.replace(/\.\d{4}\.jsonl$/, ".0001.jsonl") : entry.path;
        joined.set(to, [...(joined.get(to) ?? []), content]);
      }
    }
    const files = [...joined].map(([name, pieces]) => [name, Buffer.concat(pieces)] as const);
    delete manifest.authentication;
    manifest.entries = files.map(([name, content]) => ({
      path: name,
      bytes: content.length,
      sha256: createHash("sha256").update(content).digest("hex"),
    }));
    const { wrapped_key } = await a.db
      .selectFrom("tenant_key")
      .select("wrapped_key")
      .where("tenant_id", "=", tenantId)
      .executeTakeFirstOrThrow();
    const mac = a.kernel.vault.manifestMac(tenantId, wrapped_key, manifestText(manifest));
    manifest.authentication = { alg: "hmac-sha256", mac };
    return Buffer.concat([
      ...files.flatMap(([name, content]) => tarEntry(name, content)),
      ...tarEntry("manifest.json", Buffer.from(JSON.stringify(manifest))),
      TAR_END,
    ]);
  } finally {
    await file.close();
  }
}

/** 500 rows, more than Postgres takes in one JSON array. */
const SIZE = 600_000;
test.each(["now", "before 0.15.0"])(
  "a table of many large rows comes in from a file made %s (#1404)",
  async (made) => {
    const s = await tenantWith(a, `big${newId().slice(-10)}`, ["alice"]);
    const alice = s.clients.alice as Client;
    const w = fine(
      await alice.post(`/tenants/${s.id}/workspaces`, { slug: "dev", name: "Dev", type: "dev" }),
    ).id;
    const ws = `/tenants/${s.id}/workspaces/${w}`;
    const columns = { text: { type: "text" }, amount: { type: "integer" } };
    fine(
      await alice.put(`${ws}/resources/letters`, {
        kind: "table",
        schemaVersion: 1,
        ownership: "ui",
        body: { columns },
      }),
    );
    // One through the API: a row of this size is one that Volvel takes.
    fine(await alice.post(`${ws}/rows/letters`, { text: "é".repeat(SIZE / 2), amount: 1 }));
    const { name } = await a.db
      .selectFrom("data_table")
      .select("physical_name as name")
      .where("workspace_id", "=", w)
      .executeTakeFirstOrThrow();
    const target = sql.id(workspaceSchema(w), name);
    await sql`insert into ${target} (id, text, amount)
      select gen_random_uuid(), repeat('x', ${SIZE}::int), 9007199254740993
      from generate_series(1, 499)`.execute(a.db);

    const out = await alice.post(`/tenants/${s.id}/exports`, { passphrase: PASSPHRASE });
    expect(out.status).toBe(200);
    if (made === "now") {
      const path = join(dir, "now.tar");
      await writeFile(path, out.bytes);
      const file = await open(path);
      const largest = Math.max(...(await tarIndex(file)).map((entry) => entry.size));
      await file.close();
      expect(largest).toBeLessThan(partBytes(0) + 2 * SIZE);
    }
    fine(await bring(made === "now" ? out.bytes : await inOnePart(s.id, out.bytes)));
    const kept = await sql<Any>`
      select count(*)::int as n, max(amount)::text as most, sum(length(text))::int as letters
      from ${target}`.execute(b.db);
    // Numbers above what JavaScript holds exactly are not changed on the way.
    expect(kept.rows[0]).toEqual({
      n: 500,
      most: "9007199254740993",
      letters: 499 * SIZE + SIZE / 2,
    });
  },
  120_000,
);

test("the parts that a number of 4 digits can count hold more than an import takes", () => {
  let all = 0;
  for (let written = 0; written < 9999; written++) all += partBytes(written);
  expect(all).toBeGreaterThan(50 * 1024 ** 3);
});

test("a tenant comes in when another tenant here has proved its email domain (#1405)", async () => {
  const withDomain = async (t: TestApp, slug: string) => {
    const s = await tenantWith(t, slug, ["alice"]);
    const provider = newId();
    await t.db
      .insertInto("identity_provider")
      .values({
        id: provider,
        tenant_id: s.id,
        audience: "members",
        protocol: "oidc",
        name: "Entra",
        config: JSON.stringify({ issuer: "https://idp.example", clientId: "x" }),
      } as never)
      .execute();
    await t.db
      .insertInto("identity_domain")
      .values({
        id: newId(),
        provider_id: provider,
        tenant_id: s.id,
        audience: "members",
        domain: "shared.example",
        verified_at: new Date(),
        checked_at: new Date(),
        check_error: "an old answer",
      } as never)
      .execute();
    return s;
  };
  const from = await withDomain(a, "from");
  const here = await withDomain(b, "here");
  const out = await (from.clients.alice as Client).post(`/tenants/${from.id}/exports`, {
    passphrase: PASSPHRASE,
  });
  fine(await bring(out.bytes));
  const domains = (tenant: string) =>
    b.db
      .selectFrom("identity_domain")
      .select(["domain", "verified_at", "checked_at", "check_error"])
      .where("tenant_id", "=", tenant)
      .execute();
  expect(await domains(from.id)).toEqual([
    { domain: "shared.example", verified_at: null, checked_at: null, check_error: null },
  ]);
  // The proof of the tenant that was here stays.
  expect((await domains(here.id))[0]?.verified_at).not.toBeNull();
});
