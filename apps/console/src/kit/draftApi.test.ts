import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readDeployed, readDraft, readResource } from "./draftApi.ts";

// #936: a resource is opened without asking for an address that is not there. The browser logs each
// 404 as an error, on every load.

const root = "/tenants/t1/workspaces/w1";
let drafts: Record<string, { change: string; revision: number; kind?: string }>;
let deployed: string[];
let missed: string[];
let asked: string[];
/** Whether the server knows `path` on the list. One from before 0.15.0 gives every draft. */
let narrows: boolean;

beforeEach(() => {
  drafts = {};
  deployed = [];
  missed = [];
  asked = [];
  narrows = true;
  vi.stubGlobal("fetch", async (address: string) => {
    const [path = "", query] = address.replace(`/api/v1${root}`, "").split("?");
    asked.push(address.replace(`/api/v1${root}`, ""));
    const answer = () => {
      if (path === "/drafts") {
        const only = narrows ? new URLSearchParams(query).get("path") : null;
        const items = Object.entries(drafts).map(([at, one]) => ({ path: at, ...one }));
        return { items: items.filter((one) => only === null || one.path === only) };
      }
      const draft = drafts[path.replace("/drafts/", "")];
      if (path.startsWith("/drafts/") && draft) return { ...draft, body: { from: "draft" } };
      if (deployed.includes(path.replace("/resources/", "")))
        return { kind: "table", body: { from: "deployed" } };
      return undefined;
    };
    const found = answer();
    if (!found) missed.push(path);
    return new Response(JSON.stringify(found ?? { detail: "Not found" }), {
      status: found ? 200 : 404,
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

const open = async (path: string) => {
  const draft = await readDraft(root, path);
  return { draft, deployed: await readDeployed<{ body: unknown }>(root, path, draft) };
};

test("what is deployed and has no draft is read without asking for a draft", async () => {
  deployed = ["billing/fee"];
  const found = await open("billing/fee");
  expect(found.draft).toBeUndefined();
  expect(found.deployed?.body).toEqual({ from: "deployed" });
  expect(missed).toEqual([]);
});

test("a new draft, and one that moves a resource, are read without asking for what is deployed there", async () => {
  drafts = {
    "billing/new": { change: "create", revision: 1 },
    "billing/moved": { change: "rename", revision: 2 },
  };
  for (const path of Object.keys(drafts)) {
    const found = await open(path);
    expect(found.draft?.body).toEqual({ from: "draft" });
    expect(found.deployed).toBeUndefined();
  }
  expect(missed).toEqual([]);
});

test("a draft over what is deployed gives both", async () => {
  deployed = ["billing/fee"];
  drafts = { "billing/fee": { change: "update", revision: 3 } };
  const found = await open("billing/fee");
  expect(found.draft?.revision).toBe(3);
  expect(found.deployed?.body).toEqual({ from: "deployed" });
  expect(missed).toEqual([]);
});

test("the list is asked for one path only, and a server that lists every draft gives the same", async () => {
  drafts = {
    "billing/fee": { change: "update", revision: 3 },
    "billing/new": { change: "create", revision: 1 },
  };
  for (const known of [true, false]) {
    narrows = known;
    asked = [];
    expect((await readDraft(root, "billing/new"))?.revision).toBe(1);
    expect(asked).toEqual(["/drafts?path=billing%2Fnew", "/drafts/billing/new"]);
    expect(await readDraft(root, "billing/none")).toBeUndefined();
  }
  expect(missed).toEqual([]);
});

test("a failure that is not a missing address is not taken for no draft", async () => {
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify({ detail: "Busy" }), { status: 503 }),
  );
  await expect(readDraft(root, "billing/fee")).rejects.toThrow("Busy");
});

test("the draft and the resource of another kind are not there for an editor", async () => {
  drafts = { visits: { change: "create", revision: 1, kind: "table" } };
  deployed = ["orders"];
  expect(await readDraft(root, "visits", "flow")).toBeUndefined();
  expect((await readDraft(root, "visits", "table"))?.revision).toBe(1);
  await expect(readResource(root, "orders", "script")).rejects.toMatchObject({
    status: 404,
    message: "The resource was not found.",
  });
  expect(await readResource(root, "orders", "table")).toMatchObject({ body: { from: "deployed" } });
  // The draft of the other kind is not even asked for.
  expect(asked.filter((one) => one === "/drafts/visits")).toHaveLength(1);
});
