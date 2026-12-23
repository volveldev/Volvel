import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";

/**
 * An example's setup asks for what it needs before it writes (#1027). On an instance that sends
 * mail, it needs the folder of that mail: a setup that found this out halfway left a workspace
 * that could not be filled again.
 */

let writes: string[];
let url: string;
let close: () => void;

beforeEach(async () => {
  writes = [];
  const server = createServer((request, response) => {
    const path = (request.url ?? "").split("?")[0] ?? "";
    const signIn = path.endsWith("/auth/sign-in/email");
    if (request.method !== "GET" && !signIn) writes.push(`${request.method} ${path}`);
    const items = path.endsWith("/tenants")
      ? [{ id: "t", slug: "higher-ed" }]
      : path.endsWith("/workspaces")
        ? [{ id: "w", slug: "devices" }]
        : path.endsWith("/service-accounts")
          ? [{ id: "s", key: "helpdesk-assistant" }]
          : [];
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ mail: true, id: "x", invitation: {}, items }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => {
    server.closeAllConnections();
    server.close();
  };
});
afterEach(() => close());

const setup = (example: string, args: string[], env: Record<string, string>) =>
  new Promise<{ code: unknown; err: string }>((done) => {
    const script = fileURLToPath(
      new URL(`../../../examples/${example}/setup/setup.mjs`, import.meta.url),
    );
    const { MAIL_CAPTURE_DIR: _, E2E_MAIL_DIR: __, ...rest } = process.env;
    execFile(
      process.execPath,
      [script, ...args],
      {
        env: { ...rest, VOLVEL_URL: url, STAND_INS: url, FERNHILL_SLUG: "setup-test", ...env },
        timeout: 20_000,
      },
      (error, _out, err) => done({ code: error?.code ?? 0, err }),
    );
  });

const target = ["--tenant", "higher-ed", "--workspace", "devices"];
test.each([
  ["higher-ed-devices", target],
  ["fernhill", []],
])("the %s setup writes nothing when it cannot read the instance's mail", async (example, args) => {
  const unset = await setup(example, args, {});
  expect(writes).toEqual([]);
  expect(unset).toMatchObject({ code: 1, err: expect.stringContaining("Set MAIL_CAPTURE_DIR") });
  const wrong = await setup(example, args, { MAIL_CAPTURE_DIR: "/no/such/folder" });
  expect(writes).toEqual([]);
  expect(wrong).toMatchObject({ code: 1, err: expect.stringContaining("no such folder") });
});
