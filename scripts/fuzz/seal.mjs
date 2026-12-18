#!/usr/bin/env node
/**
 * What a fuzz run found, sealed so that only the maintainers read it (#447). The Fuzz workflow's
 * logs and artifacts are public, and a failing input may be a security weakness: the workflow
 * uploads it only sealed with the public key in the repository variable
 * `FUZZ_FINDINGS_PUBLIC_KEY` (RSA, PEM). The maintainer who holds the private key opens it.
 *
 *   node scripts/fuzz/seal.mjs seal <folder> <out.json>       every file of <folder>, sealed
 *   node scripts/fuzz/seal.mjs open <sealed.json> <private key file> <folder>
 *
 * The files are encrypted with a new AES-256-GCM key, and that key with RSA-OAEP (SHA-256).
 */
import {
  constants,
  createCipheriv,
  createDecipheriv,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const OAEP = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };

/** @param {Record<string, Buffer>} files @param {string} publicKey */
export function seal(files, publicKey) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plain = Buffer.from(
    JSON.stringify(
      Object.fromEntries(
        Object.entries(files).map(([name, bytes]) => [name, bytes.toString("base64")]),
      ),
    ),
  );
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    key: publicEncrypt({ key: publicKey, ...OAEP }, key).toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

/** @returns {Record<string, Buffer>} */
export function open(sealed, privateKey) {
  const key = privateDecrypt({ key: privateKey, ...OAEP }, Buffer.from(sealed.key, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(sealed.data, "base64")),
    decipher.final(),
  ]);
  return Object.fromEntries(
    Object.entries(JSON.parse(plain.toString("utf8"))).map(([name, text]) => [
      name,
      Buffer.from(text, "base64"),
    ]),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, from, to, folder] = process.argv.slice(2);
  if (command === "seal" && from && to) {
    const publicKey = process.env.FUZZ_FINDINGS_PUBLIC_KEY;
    if (!publicKey) {
      console.error(
        "FUZZ_FINDINGS_PUBLIC_KEY is not set: there is no key to seal the findings with.",
      );
      process.exit(1);
    }
    const files = Object.fromEntries(
      readdirSync(from)
        .filter((name) => statSync(join(from, name)).isFile())
        .map((name) => [name, readFileSync(join(from, name))]),
    );
    writeFileSync(to, JSON.stringify(seal(files, publicKey)));
    console.log(`Sealed ${Object.keys(files).length} files of ${from} in ${to}.`);
  } else if (command === "open" && from && to && folder) {
    const files = open(JSON.parse(readFileSync(from, "utf8")), readFileSync(to, "utf8"));
    mkdirSync(folder, { recursive: true });
    for (const [name, bytes] of Object.entries(files))
      writeFileSync(join(folder, basename(name)), bytes);
    console.log(`Opened ${Object.keys(files).length} files into ${folder}.`);
  } else {
    console.error(
      "Use: seal.mjs seal <folder> <out.json>, or seal.mjs open <sealed.json> <private key> <folder>.",
    );
    process.exit(2);
  }
}
