import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const CONTENT = fileURLToPath(new URL("../content", import.meta.url));
const { engines } = JSON.parse(
  readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
) as { engines: { node: string } };
const sdk = JSON.parse(
  readFileSync(new URL("../../sdk/package.json", import.meta.url), "utf8"),
).version;

/** Every match of `pattern` in the pages whose first group is not `right`, as "page:line text". */
function otherThan(right: string, pattern: RegExp): string[] {
  return readdirSync(CONTENT, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .flatMap((path) =>
      readFileSync(join(CONTENT, path), "utf8")
        .split("\n")
        .flatMap((line, index) =>
          [...line.matchAll(pattern)]
            .filter((found) => found[1] !== right)
            .map((found) => `${path}:${index + 1} ${found[0]}`),
        ),
    );
}

test("the pages ask for the Node that the repository needs (#1028)", () => {
  const major = /\d+/.exec(engines.node)?.[0] as string;
  expect(otherThan(major, /(?:\bNode |node-version: )(\d+)/g)).toEqual([]);
});

test("a page that names a range of the SDK names the one `volvel init` writes (#1028)", () => {
  expect(otherThan(sdk, /`\^(\d+\.\d+\.\d+)`/g)).toEqual([]);
});
