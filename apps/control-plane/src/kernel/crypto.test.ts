// The vault on its own, with no database: each test fails when one decision of `crypto.ts` is
// changed (issue #446, `pnpm mutation --module crypto`).
import { createCipheriv, createHash, createHmac, randomBytes, scryptSync } from "node:crypto";
import { describe, expect, test } from "vitest";
import { fingerprint, scryptCostAllowed, Vault } from "./crypto.js";

const master = Buffer.alloc(32, 1);
const second = Buffer.alloc(32, 2);
const other = Buffer.alloc(32, 3);
const id = { tenantId: "t1", workspaceId: "w1", name: "API_KEY" };

/** Seals as the vault's format says: version 1, a 12-byte nonce, a 16-byte tag, then the text. */
function sealByHand(key: Buffer, plain: Buffer, context: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), body]);
}

describe("the master key", () => {
  test("is 32 bytes, and so is the second one", () => {
    expect(() => new Vault(Buffer.alloc(31))).toThrow("The master key must be 32 bytes.");
    expect(() => new Vault(Buffer.alloc(33))).toThrow("The master key must be 32 bytes.");
    expect(() => new Vault(master, Buffer.alloc(16))).toThrow("The master key must be 32 bytes.");
    expect(() => new Vault(master, second)).not.toThrow();
  });

  test("is named by 16 hex characters of its hash, and the second one too when there is one", () => {
    const hash = createHash("sha256").update(master).digest("hex");
    expect(fingerprint(master)).toBe(hash.slice(0, 16));
    expect(new Vault(master).fingerprints).toEqual({ current: hash.slice(0, 16), secondary: null });
    expect(new Vault(master, second).fingerprints).toEqual({
      current: fingerprint(master),
      secondary: fingerprint(second),
    });
  });
});

describe("what the vault seals", () => {
  test("keeps the format older values were written in", () => {
    const vault = new Vault(master);
    const tenantKey = randomBytes(32);
    const sealed = sealByHand(tenantKey, Buffer.from("s3cret"), "secret:t1:w1:API_KEY");
    expect(vault.decrypt(tenantKey, id, sealed)).toBe("s3cret");
    const instance = sealByHand(master, Buffer.from("postgres://x"), "instance:db");
    expect(vault.openForInstance("db", instance)).toBe("postgres://x");
    const wrapped = sealByHand(master, tenantKey, "tenant-key:t1");
    expect(vault.unwrapTenantKey("t1", wrapped).equals(tenantKey)).toBe(true);
    // And what it seals now opens by hand the same way.
    const now = vault.encrypt(tenantKey, id, "v");
    expect(now[0]).toBe(1);
    expect(now.length).toBe(1 + 12 + 16 + 1);
  });

  test("opens only under the tenant, workspace and name it was sealed for", () => {
    const vault = new Vault(master);
    const key = randomBytes(32);
    const sealed = vault.encrypt(key, id, "value");
    expect(vault.decrypt(key, id, sealed)).toBe("value");
    for (const moved of [
      { ...id, tenantId: "t2" },
      { ...id, workspaceId: "w2" },
      { ...id, name: "OTHER" },
    ]) {
      expect(() => vault.decrypt(key, moved, sealed)).toThrow();
    }
    expect(() => vault.decrypt(randomBytes(32), id, sealed)).toThrow();
  });

  test("refuses a value of another version, or too short to hold a nonce and a tag", () => {
    const vault = new Vault(master);
    const key = randomBytes(32);
    const sealed = vault.encrypt(key, id, "value");
    const versioned = Buffer.from(sealed);
    versioned[0] = 2;
    expect(() => vault.decrypt(key, id, versioned)).toThrow("Unrecognized ciphertext format.");
    expect(() => vault.decrypt(key, id, sealed.subarray(0, 28))).toThrow(
      "Unrecognized ciphertext format.",
    );
    // Exactly a version, a nonce and a tag: the format is read, and the tag does not match.
    expect(() => vault.decrypt(key, id, sealed.subarray(0, 29))).toThrow(/auth|Unsupported state/i);
    const tampered = Buffer.from(sealed);
    tampered.writeUInt8(tampered.readUInt8(tampered.length - 1) ^ 1, tampered.length - 1);
    expect(() => vault.decrypt(key, id, tampered)).toThrow();
  });

  test("a value sealed for one purpose never opens as another", () => {
    const vault = new Vault(master);
    const { wrapped } = vault.newTenantKey("t1");
    // A tenant's key is not something the instance keeps for itself, whatever it is called.
    expect(() => vault.openForInstance("tenant-key:t1", wrapped)).toThrow();
    // Nor is something of the instance a tenant's key.
    const instance = vault.sealForInstance("t1", "x".repeat(32));
    expect(() => vault.unwrapTenantKey("instance:t1", instance)).toThrow();
    expect(() => vault.unwrapTenantKey("t1", instance)).toThrow();
    expect(() => vault.unwrapTenantKey("t2", wrapped)).toThrow();
  });
});

describe("two master keys, during a rotation", () => {
  test("a value opens with either, and is sealed again only when the second sealed it", () => {
    const old = new Vault(second);
    const both = new Vault(master, second);
    const fresh = both.sealForInstance("db", "v");
    expect(both.rewrap("instance:db", fresh)).toBeUndefined();
    const before = old.sealForInstance("db", "v");
    expect(both.openForInstance("db", before)).toBe("v");
    const moved = both.rewrap("instance:db", before) as Buffer;
    expect(moved).toBeInstanceOf(Buffer);
    // Sealed with the current key: the current key alone opens it.
    expect(new Vault(master).openForInstance("db", moved)).toBe("v");
    expect(() => old.openForInstance("db", moved)).toThrow();
  });

  test("a value neither key sealed is refused", () => {
    const sealed = new Vault(other).sealForInstance("db", "v");
    expect(() => new Vault(master, second).rewrap("instance:db", sealed)).toThrow();
    // The error is the cipher's own, not nothing.
    expect(() => new Vault(master, second).openForInstance("db", sealed)).toThrow(
      /authenticate|Unsupported state/,
    );
  });

  test("the current key seals, never the second", () => {
    const both = new Vault(master, second);
    const { key, wrapped } = both.newTenantKey("t1");
    expect(new Vault(master).unwrapTenantKey("t1", wrapped).equals(key)).toBe(true);
    expect(() => new Vault(second).unwrapTenantKey("t1", wrapped)).toThrow();
    expect(both.unwrapTenantKey("t1", wrapped).equals(key)).toBe(true);
  });
});

describe("a tenant's key in an export", () => {
  test("travels under the passphrase, opens under it alone, and for the same tenant only", () => {
    const here = new Vault(master);
    const { key, wrapped } = here.newTenantKey("t1");
    const exported = here.exportTenantKey("t1", wrapped, "correct horse");
    expect(exported).toMatchObject({
      kdf: "scrypt",
      n: 2 ** 15,
      r: 8,
      p: 1,
      cipher: "aes-256-gcm",
    });
    expect(Buffer.from(exported.salt, "base64")).toHaveLength(16);
    // The master key does not travel, and the key is not in the clear.
    expect(exported.wrapped).not.toContain(key.toString("base64"));
    const there = new Vault(other);
    const rewrapped = there.importTenantKey("t1", exported, "correct horse");
    expect(there.unwrapTenantKey("t1", rewrapped).equals(key)).toBe(true);
    expect(() => there.importTenantKey("t1", exported, "wrong horse")).toThrow();
    expect(() => there.importTenantKey("t2", exported, "correct horse")).toThrow();
  });

  test("the passphrase is compared as the same characters, however they are composed", () => {
    const here = new Vault(master);
    const { key, wrapped } = here.newTenantKey("t1");
    const exported = here.exportTenantKey("t1", wrapped, "caf\u00e9");
    const there = new Vault(other);
    const rewrapped = there.importTenantKey("t1", exported, "cafe\u0301");
    expect(there.unwrapTenantKey("t1", rewrapped).equals(key)).toBe(true);
  });

  test("an export written earlier, at the cost exports are written with, still opens", () => {
    const key = randomBytes(32);
    const salt = randomBytes(16);
    const derived = scryptSync("p", salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const exported = {
      kdf: "scrypt" as const,
      n: 2 ** 15,
      r: 8,
      p: 1,
      salt: salt.toString("base64"),
      cipher: "aes-256-gcm" as const,
      wrapped: sealByHand(derived, key, "tenant-export:t1").toString("base64"),
    };
    const there = new Vault(other);
    const rewrapped = there.importTenantKey("t1", exported, "p");
    expect(there.unwrapTenantKey("t1", rewrapped).equals(key)).toBe(true);
  });

  test("a wrapping it does not know, or a cost it does not take, is refused before any work", () => {
    const here = new Vault(master);
    const { wrapped } = here.newTenantKey("t1");
    const exported = here.exportTenantKey("t1", wrapped, "p");
    expect(() =>
      here.importTenantKey("t1", { ...exported, kdf: "argon2" as "scrypt" }, "p"),
    ).toThrow("Unrecognized key wrapping.");
    expect(() =>
      here.importTenantKey("t1", { ...exported, cipher: "aes-128-gcm" as "aes-256-gcm" }, "p"),
    ).toThrow("Unrecognized key wrapping.");
    expect(() => here.importTenantKey("t1", { ...exported, n: 2 ** 20 }, "p")).toThrow(
      "The export's key is wrapped with a cost this platform does not accept.",
    );
  });

  test("the cost taken is what an export writes, up to twice its work, and nothing odd", () => {
    const ok = { n: 2 ** 15, r: 8, p: 1 };
    expect(scryptCostAllowed(ok)).toBe(true);
    expect(scryptCostAllowed({ ...ok, n: 2 ** 16 })).toBe(true);
    expect(scryptCostAllowed({ ...ok, r: 1 })).toBe(true);
    expect(scryptCostAllowed({ ...ok, p: 2 })).toBe(true);
    for (const cost of [
      { ...ok, n: 2 ** 14 },
      { ...ok, n: 2 ** 17 },
      { ...ok, n: 2 ** 15 + 2 ** 14 },
      { ...ok, n: 2 ** 15 + 0.5 },
      { ...ok, n: "32768" },
      { ...ok, r: 0 },
      { ...ok, r: 9 },
      { ...ok, r: 1.5 },
      { ...ok, r: "8" },
      { ...ok, p: 0 },
      { ...ok, p: 3 },
      { ...ok, p: 1.5 },
      { ...ok, p: "1" },
      { ...ok, n: null },
    ]) {
      expect(scryptCostAllowed(cost), JSON.stringify(cost)).toBe(false);
    }
  });
});

describe("the list of an export's contents", () => {
  test("is authenticated with a key drawn from the tenant's own, as earlier exports were", () => {
    const vault = new Vault(master);
    const { key, wrapped } = vault.newTenantKey("t1");
    const derived = createHmac("sha256", key).update("tenant-export-manifest:t1").digest();
    const expected = createHmac("sha256", derived).update("contents").digest("hex");
    expect(vault.manifestMac("t1", wrapped, "contents")).toBe(expected);
  });

  test("matches only its own text, under its own tenant's key", () => {
    const vault = new Vault(master);
    const { wrapped } = vault.newTenantKey("t1");
    const { wrapped: otherWrapped } = vault.newTenantKey("t2");
    const mac = vault.manifestMac("t1", wrapped, "contents");
    expect(vault.manifestMacMatches("t1", wrapped, "contents", mac)).toBe(true);
    expect(vault.manifestMacMatches("t1", wrapped, "contents!", mac)).toBe(false);
    expect(vault.manifestMacMatches("t2", otherWrapped, "contents", mac)).toBe(false);
    expect(vault.manifestMacMatches("t1", wrapped, "contents", mac.slice(0, 62))).toBe(false);
    expect(vault.manifestMacMatches("t1", wrapped, "contents", `${mac}00`)).toBe(false);
    expect(vault.manifestMacMatches("t1", wrapped, "contents", undefined)).toBe(false);
    expect(vault.manifestMacMatches("t1", wrapped, "contents", Buffer.from(mac, "hex"))).toBe(
      false,
    );
  });
});
