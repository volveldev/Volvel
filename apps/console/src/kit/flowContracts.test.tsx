// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { api, makeQueryClient, setActiveClient } from "../api.ts";
import { type FlowContracts, flowContractsPath, useFlowContracts } from "./flowContracts.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ROOT = "/tenants/t1/workspaces/w1";
const EMPTY: FlowContracts = {
  scripts: [],
  coreNodes: [],
  events: [],
  flows: [],
  tables: [],
  groups: [],
  roles: [],
  connections: [],
  withheld: [],
};

function wrapper(client = makeQueryClient()) {
  setActiveClient(client);
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

test("the read is of the workspace's flow-contracts path", () => {
  expect(flowContractsPath(ROOT)).toBe(`${ROOT}/flow-contracts`);
});

test("two screens share one request, and a save under the tenant asks again", async () => {
  const seen: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method ?? "GET"} ${url}`);
      return json(init?.method === "PUT" ? {} : EMPTY);
    }),
  );
  const both = renderHook(() => [useFlowContracts(ROOT), useFlowContracts(ROOT)] as const, {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(both.result.current[0].data).toBeDefined());
  const reads = () => seen.filter((one) => one.endsWith("/flow-contracts")).length;
  expect(reads()).toBe(1);
  expect(both.result.current[1].data).toBe(both.result.current[0].data);

  await api.put(`${ROOT}/drafts/orders/hello`, { kind: "script" });
  await waitFor(() => expect(reads()).toBe(2));
});

test("with no workspace nothing is asked", () => {
  const fetching = vi.fn();
  vi.stubGlobal("fetch", fetching);
  const one = renderHook(() => useFlowContracts(null), { wrapper: wrapper() });
  expect(one.result.current.data).toBeUndefined();
  expect(fetching).not.toHaveBeenCalled();
});
