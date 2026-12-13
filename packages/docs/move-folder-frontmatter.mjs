// The codemod of 0.13 for the product's own pages (decision 0031, #762). Run once, and kept with
// the change that ran it: `node packages/docs/move-folder-frontmatter.mjs`.
//
// Each folder of pages said its title, description, icon and order (`pages:`) at the top of its
// index.md. From 0.13 a folder says them in a folder.yaml beside its pages, as every folder of a
// workspace does, and `pages:` is `order:`. This writes a folder.yaml beside each index.md under
// content/, and takes `pages:` and `icon:` off the page. The title and the description move too,
// unless a folder.yaml beside it already says another: then the page keeps its own. It is the same
// move `volvel upgrade` makes in a tenant's repository and the console makes at a folder's next
// change of order (`moveFolderFrontmatter` in @volvel/docs-engine).
//
// The generated pages are not touched: their generators write folder.yaml (generate.mjs).
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FOLDER_FILE_NAME,
  moveFolderFrontmatter,
  readFolderFile,
  writeFolderFile,
} from "@volvel/docs-engine";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTENT = join(HERE, "content");

function indexFiles(folder) {
  return readdirSync(folder)
    .sort()
    .flatMap((name) => {
      const full = join(folder, name);
      if (statSync(full).isDirectory()) return indexFiles(full);
      return name === "index.md" ? [full] : [];
    });
}

/** Moves the frontmatter of every index.md under `root` into its folder.yaml. Returns the files moved. */
export function moveAll(root = CONTENT) {
  const moved = [];
  for (const file of indexFiles(root)) {
    const beside = join(dirname(file), FOLDER_FILE_NAME);
    const before = existsSync(beside) ? readFileSync(beside, "utf8") : undefined;
    const existing = before === undefined ? {} : readFolderFile(before);
    if (existing === undefined) throw new Error(`${relative(root, beside)} cannot be read.`);
    const text = readFileSync(file, "utf8");
    const result = moveFolderFrontmatter(text, existing);
    if (result === undefined) throw new Error(`The top of ${relative(root, file)} cannot be read.`);
    if (!result.moved) continue;
    writeFileSync(beside, writeFolderFile(result.folder, before));
    writeFileSync(file, result.index);
    moved.push(relative(root, file).split("\\").join("/"));
  }
  return moved;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const moved = moveAll();
  console.log(
    `Moved the frontmatter of ${moved.length} index.md file${moved.length === 1 ? "" : "s"} into folder.yaml.`,
  );
}
