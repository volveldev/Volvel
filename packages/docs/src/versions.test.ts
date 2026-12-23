import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const README = fileURLToPath(new URL("../../../README.md", import.meta.url));
const CONTENT = fileURLToPath(new URL("../content", import.meta.url));
const { engines } = JSON.parse(
  readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
) as { engines: { node: string } };
const sdk = JSON.parse(
  readFileSync(new URL("../../sdk/package.json", import.meta.url), "utf8"),
).version;

/** Every match of `pattern` in the README and the pages whose first group is not `right`. */
function otherThan(right: string | undefined, pattern: RegExp): string[] {
  const pages = readdirSync(CONTENT, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .map((path) => [path, join(CONTENT, path)] as const);
  return [["README.md", README] as const, ...pages].flatMap(([name, file]) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        [...line.matchAll(pattern)]
          .filter((found) => found[1] !== right)
          .map((found) => `${name}:${index + 1} ${found[0]}`),
      ),
  );
}

test("the pages ask for the Node that the repository needs (#1028)", () => {
  const major = /\d+/.exec(engines.node)?.[0] as string;
  expect(otherThan(major, /(?:\bNode |node-version: )(\d+)/g)).toEqual([]);
});

test("no page gives a range of the SDK, which the next release would make old (#1028)", () => {
  expect(otherThan(undefined, /`\^(\d+\.\d+\.\d+)`/g)).toEqual([]);
});

// scripts/release-version.mjs writes each release's version into these commands, so the release
// pull request passes this. It fails for a page written with an older version.
test("a page that names an image to run names the current release's (#1146)", () => {
  expect(otherThan(sdk, /\bvolvel\/(?:volvel|worker):(\d+\.\d+\.\d+(?:-\w+(?:\.\w+)*)?)/g)).toEqual(
    [],
  );
});
