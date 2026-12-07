// Fernhill's repository without its VetBase pipeline (platform/vetbase/), for a workspace where the
// data source old-records is not bound: a deploy of an extract reads the source table's columns on
// a worker, and is refused where there is nothing to read. The copy is made in .platform/, inside
// the example, where its code still finds its packages; the rest of Fernhill is the same.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const LEFT_OUT = join(HERE, "platform/vetbase");

/** Makes the copy, under `.platform/<name>`, again each time, and gives its directory. */
export function withoutOldRecords(name = "without-old-records") {
  const copy = join(HERE, ".platform", name);
  rmSync(copy, { recursive: true, force: true });
  mkdirSync(copy, { recursive: true });
  for (const entry of readdirSync(HERE)) {
    if ([".platform", "node_modules", "setup", "stand-ins"].includes(entry)) continue;
    cpSync(join(HERE, entry), join(copy, entry), {
      recursive: true,
      filter: (from) => from !== LEFT_OUT && !from.startsWith(`${LEFT_OUT}/`),
    });
  }
  // Its tsconfig extends the repository's, by a path that is two folders deeper from the copy.
  const tsconfig = join(copy, "tsconfig.json");
  const config = JSON.parse(readFileSync(tsconfig, "utf8"));
  config.extends = relative(copy, resolve(HERE, config.extends));
  writeFileSync(tsconfig, `${JSON.stringify(config, null, 2)}\n`);
  return copy;
}
