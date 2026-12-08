import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * #611: every task that reads a data source starts a process of its own, so what its modules
 * import is paid on every read. `@volvel/manifest`'s index took 425 ms of a 630 ms preview; the
 * reader needs only `./source-words`, the one type map, `./source-types`, and the connectors' names,
 * `./source-connectors`. Each case imports
 * what the build made, in a fresh process where loading the index throws, and lists the database
 * drivers it loaded.
 */
const dist = fileURLToPath(new URL("../dist/", import.meta.url));

/** The connectors' drivers (decision 0023): a task loads only the one its source needs. */
const DRIVERS = ["pg", "mysql2", "tedious", "mssql"];

const child = `
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
const drivers = new Set();
registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    if (/\\/manifest\\/dist\\/index\\.js$/.test(found.url)) {
      throw new Error("loaded @volvel/manifest's index, from " + context.parentURL);
    }
    const name = specifier.split("/")[0];
    if (${JSON.stringify(DRIVERS)}.includes(name)) drivers.add(name);
    return found;
  },
});
for (const file of JSON.parse(process.argv[1])) {
  await import(file.startsWith("@") ? file : pathToFileURL(${JSON.stringify(dist)} + file).href);
}
console.log(JSON.stringify([...drivers].sort()));
`;

const load = (...files: string[]) => {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", child, JSON.stringify(files)],
    {
      // The package's own directory, where `@volvel/manifest` resolves.
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { PATH: process.env.PATH ?? "" },
      encoding: "utf8",
      timeout: 20_000,
    },
  );
  return {
    status: result.status,
    stderr: result.stderr,
    drivers: result.status === 0 ? (JSON.parse(result.stdout.trim()) as string[]) : undefined,
  };
};

describe("what a task that reads a data source loads (#611)", () => {
  test("the check holds: importing the manifest's index fails in it", () => {
    const result = load("@volvel/manifest");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("loaded @volvel/manifest's index");
  });

  test("the runner loads neither the manifest's index nor a driver", () => {
    expect(load("runner.js")).toEqual({ status: 0, stderr: "", drivers: [] });
  });

  test("describe-source's reader loads Postgres's driver and no other, without the index", () => {
    expect(load("runner.js", "source.js")).toEqual({ status: 0, stderr: "", drivers: ["pg"] });
  });

  test("a read-source task loads no driver until it reads, and never the index (decision 0024 §3)", () => {
    expect(load("runner.js", "read-source.js")).toEqual({ status: 0, stderr: "", drivers: [] });
  });

  test("an extract loads Postgres's driver and no other, without the index", () => {
    expect(load("runner.js", "extract.js")).toEqual({ status: 0, stderr: "", drivers: ["pg"] });
  });

  test("SQL Server's reader loads tedious only when a SQL Server is read, without the index", () => {
    // `source.js` imports it only when a task opens a SQL Server source (#591).
    expect(load("runner.js", "source-sqlserver.js")).toEqual({
      status: 0,
      stderr: "",
      drivers: ["pg", "tedious"],
    });
  });
});
