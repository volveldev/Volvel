import { describe, expect, test } from "vitest";
import type { ActRequest } from "./kernel/pages/act.js";
import type { LocatedPage } from "./kernel/pages/locate.js";
import { PRESS_KEY, pressOf } from "./kernel/pages/once.js";

const key = `${Date.now()
  .toString(16)
  .padStart(12, "0")
  .replace(/^(.{8})/, "$1-")}-7abc-8def-0123456789ab`;
const located = {
  at: { tenantId: "t1", workspaceId: "w1" },
  surface: "app",
  page: { id: "main" },
  app: "crm",
  path: "crm/home",
} as unknown as LocatedPage;
const request = {
  widget: "add",
  at: "on/click",
  records: { this: "r1" },
  inputs: { name: "Ann" },
  idempotencyKey: key,
} as unknown as ActRequest;
const ann = { type: "end_user", id: "ann" } as const;

describe("what a key names (#1375)", () => {
  test("the same press has the same names, and each step and round its own", () => {
    const [one, two] = [pressOf(ann, located, request), pressOf(ann, located, request)];
    expect(one?.row(0, 1)).toBe(two?.row(0, 1));
    expect(one?.start(0, 1)).toBe(two?.start(0, 1));
    const names = [one?.row(0, 0), one?.row(0, 1), one?.row(1, 0), one?.start(0, 0)];
    expect(new Set(names).size).toBe(4);
    expect(one?.row(0, 1)).toMatch(new RegExp(PRESS_KEY));
  });

  test("anything else about the press gives it another name", () => {
    const rows = [
      pressOf(ann, located, request),
      pressOf({ type: "end_user", id: "bob" }, located, request),
      pressOf({ type: "member", id: "ann" }, located, request),
      pressOf(ann, { ...located, at: { tenantId: "t2", workspaceId: "w1" } }, request),
      pressOf(ann, { ...located, at: { tenantId: "t1", workspaceId: "w2" } }, request),
      pressOf(ann, { ...located, app: "other" }, request),
      pressOf(ann, { ...located, path: "crm/other" }, request),
      pressOf(ann, { ...located, page: { id: "two" } as LocatedPage["page"] }, request),
      pressOf(ann, located, { ...request, widget: "edit" }),
      pressOf(ann, located, { ...request, at: "on/save" }),
      pressOf(ann, located, { ...request, records: { this: "r2" } }),
      pressOf(ann, located, { ...request, inputs: { name: "Bea" } }),
      pressOf(ann, located, { ...request, idempotencyKey: key.replace(/ab$/, "ac") }),
    ].map((press) => press?.row(0, 0));
    expect(rows).not.toContain(undefined);
    expect(new Set(rows).size).toBe(rows.length);
  });

  test("a caller with no ID, or a request with no key, has none", () => {
    expect(pressOf({ type: "anonymous", id: null }, located, request)).toBeUndefined();
    expect(pressOf(ann, located, { ...request, idempotencyKey: undefined })).toBeUndefined();
  });
});
