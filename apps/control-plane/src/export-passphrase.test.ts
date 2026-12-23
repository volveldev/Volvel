import { newId } from "@volvel/db";
import { passphraseHeaders } from "@volvel/manifest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type Client, startTestApp, type TestApp, tenantWith } from "./testing.js";

/** The passphrase an export was made with opens it at the import, whatever characters it has (#1403). */

let a: TestApp;
let b: TestApp;
let urlB: string;
beforeAll(async () => {
  [a, b] = await Promise.all([startTestApp(), startTestApp()]);
  // Over real HTTP: what a header can carry is what this is about.
  urlB = await b.app.listen({ host: "127.0.0.1", port: 0 });
}, 120_000);
afterAll(async () => {
  await a?.stop();
  await b?.stop();
});

async function exported(passphrase: string) {
  const s = await tenantWith(a, `p${newId().slice(-10)}`, ["alice"]);
  const alice = s.clients.alice as Client;
  const made = await alice.post(`/tenants/${s.id}/exports`, { passphrase });
  expect(made.status).toBe(200);
  return made.bytes;
}
async function send(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: Uint8Array<ArrayBuffer>,
) {
  const answer = await fetch(`${urlB}/api/v1/instance/tenant-imports${path}`, {
    method,
    headers: {
      ...b.admin.headers,
      origin: b.config.publicUrl,
      ...(body ? { "content-type": "application/x-tar" } : {}),
      ...headers,
    },
    ...(body ? { body } : {}),
  });
  // biome-ignore lint/suspicious/noExplicitAny: answers are inspected freely
  return { status: answer.status, body: (await answer.json()) as any };
}

test.each([
  "correct horse battery",
  "crème brûlée à Zürich",
  "правильная лошадь",
  "zażółć gęślą jaźń",
  " a space at each end ",
])("the passphrase %j opens its export, at the check and at the import", async (passphrase) => {
  const file = new Uint8Array(await exported(passphrase));
  const headers = passphraseHeaders(passphrase);
  const staged = await send("POST", "/staged", headers, file);
  expect(staged.body.inspection).toMatchObject({ passphraseOk: true, authenticated: true });
  const again = await send("GET", `/staged/${staged.body.id}`, headers);
  expect(again.body.inspection.passphraseOk).toBe(true);
  const wrong = await send(
    "GET",
    `/staged/${staged.body.id}`,
    passphraseHeaders(`${passphrase} and more`),
  );
  expect(wrong.body.inspection.passphraseOk).toBe(false);
  const came = await send("POST", `/staged/${staged.body.id}/import`, headers);
  expect(came.status, JSON.stringify(came.body)).toBe(201);
});

test("the plain header of an older command line still opens an export, in one request too", async () => {
  const file = new Uint8Array(await exported("crème brûlée à Zürich"));
  const plain = { "x-export-passphrase": "crème brûlée à Zürich" };
  const staged = await send("POST", "/staged", plain, file);
  expect(staged.body.inspection.passphraseOk).toBe(true);
  const came = await send("POST", "", plain, file);
  expect(came.status, JSON.stringify(came.body)).toBe(201);
});

test("an import without a passphrase, or with one that is not encoded, says what to send", async () => {
  const file = new Uint8Array(await exported("correct horse battery"));
  const none = await send("POST", "", {}, file);
  expect([none.status, none.body.detail]).toEqual([
    400,
    "Send the export's passphrase in the header x-export-passphrase-encoded.",
  ]);
  const bad = await send("POST", "", { "x-export-passphrase-encoded": "100%" }, file);
  expect([bad.status, bad.body.detail]).toEqual([
    400,
    "The header x-export-passphrase-encoded is not percent-encoded UTF-8 text.",
  ]);
});
