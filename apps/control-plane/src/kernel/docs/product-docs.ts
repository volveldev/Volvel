import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type OpenedPackage, openPackage, type PageHit, urlOf } from "@volvel/docs-engine";
import { pageAt, pageMarkdown } from "@volvel/docs-site";
import { trimTrailingSlashes } from "@volvel/markup/slashes";
import type { Config } from "../../config.js";
import { helpFile } from "./help-files.js";
import { consoleDirectory } from "./product.js";

/**
 * The product's own documentation, as the console carries it for its help panel (`help/` beside
 * its files): opened once for as long as its build is the same, searched, and read a page at a
 * time. One reader for everything that reads it: the public `/docs` route and the assistant's
 * docs tools (#263). An instance without the console's build has none, and says so.
 */

/** The package, opened, and what is read beside it. */
export interface OpenedDocs {
  pkg: OpenedPackage;
  /** What says the build is the same: a hash of its manifest. */
  build: string;
  fields: () => Record<string, string> | undefined;
  hasAsset: (file: string) => boolean;
}

/** A page a search found, in words a reader can follow. */
export interface DocHit {
  /** The page's path in the set: what `readDocPage` and the help panel's `?help=` take. */
  path: string;
  /** Its address under `/docs/`. */
  url: string;
  title: string;
  /** Where on the page it was found: the address with `#anchor` when it is a section. */
  place: string;
  /** A few words of the page around what was asked for. */
  excerpt: string;
}

/** A page, read. */
export interface DocPage {
  path: string;
  url: string;
  title: string;
  /** The page as Markdown, with its title as the first heading and no frontmatter. */
  markdown: string;
  /** The address asked for, when the page moved from it. */
  movedFrom?: string;
}

export interface ProductDocs {
  /** The package, or nothing when the console's build is not on the instance. */
  open(): OpenedDocs | undefined;
  /** Pages, best first, with the places on each, as the help panel's search shows them. */
  grouped(
    query: string,
    options?: { collection?: string; type?: string; limit?: number },
  ): PageHit[] | undefined;
  /** The Markdown of `<page>.md`, as "Copy as Markdown" gives it. Nothing for any other address. */
  markdownAt(address: string): string | undefined;
  /** Pages for what was asked, best first, at most `limit`. Nothing when the docs are not installed. */
  searchDocs(query: string, options?: { limit?: number }): DocHit[] | undefined;
  /**
   * A page by its path, its address under `/docs/`, or an address it had before it moved.
   * `missing` when no page answers to it; nothing when the docs are not installed.
   */
  readDocPage(path: string): DocPage | "missing" | undefined;
}

const plain = (marked: { text: string }[]) => marked.map((one) => one.text).join("");

/** A path as a person or a model may write it: `/docs/a/b`, `a/b.md`, `a/b#part`, `?help=a/b`. */
export function docAddress(asked: string): string {
  let address = asked.trim();
  const help = /[?&]help=([^&#]*)/.exec(address);
  if (help) address = help[1] ?? "";
  try {
    address = decodeURIComponent(address);
  } catch {
    // Taken as it was written.
  }
  return trimTrailingSlashes(
    withoutQuery(
      address
        .replace(/^https?:\/\/[^/]+/i, "")
        .replace(/^\/+/, "")
        .replace(/^docs\//, ""),
    ).replace(/\.md$/, ""),
  );
}

/** The address without its `?query` or `#part`: from the first `?` or `#` on its last line. */
function withoutQuery(address: string): string {
  const lineStart =
    Math.max(
      address.lastIndexOf("\n"),
      address.lastIndexOf("\r"),
      address.lastIndexOf("\u2028"),
      address.lastIndexOf("\u2029"),
    ) + 1;
  for (let index = lineStart; index < address.length; index++) {
    const char = address[index];
    if (char === "?" || char === "#") return address.slice(0, index);
  }
  return address;
}

function makeReader(consoleDir: string | undefined): ProductDocs {
  let opened: { stamp: string; value: OpenedDocs } | undefined;

  function open(): OpenedDocs | undefined {
    if (!consoleDir) return undefined;
    const manifest = join(consoleDir, "help", "manifest.json");
    let stamp: string;
    try {
      const info = statSync(manifest);
      stamp = `${info.mtimeMs}:${info.size}`;
    } catch {
      return undefined;
    }
    if (opened?.stamp === stamp) return opened.value;
    const text = readFileSync(manifest, "utf8");
    const pkg = openPackage((name) => {
      const file = helpFile(consoleDir, name);
      return file ? file.body.toString("utf8") : undefined;
    });
    let fields: Record<string, string> | undefined;
    const value: OpenedDocs = {
      pkg,
      build: createHash("sha256").update(text).digest("hex").slice(0, 16),
      fields: () => {
        if (fields) return fields;
        const file = helpFile(consoleDir, "fields.json");
        try {
          fields = file ? JSON.parse(file.body.toString("utf8")) : undefined;
        } catch {
          fields = undefined;
        }
        return fields;
      },
      hasAsset: (file) => helpFile(consoleDir, `assets/${file}`) !== undefined,
    };
    opened = { stamp, value };
    return value;
  }

  const grouped: ProductDocs["grouped"] = (query, options = {}) =>
    open()?.pkg.search().grouped(query, options);

  const markdownAt = (address: string) => {
    const here = open();
    return here ? pageMarkdown(here.pkg.set, address, (path) => here.pkg.source(path)) : undefined;
  };

  return {
    open,
    grouped,
    markdownAt,
    searchDocs(query, { limit = 8 } = {}) {
      const hits = grouped(query.slice(0, 200), { limit });
      if (!hits) return undefined;
      return hits.map((hit) => {
        const place = hit.places[0];
        return {
          path: hit.path,
          url: hit.url,
          title: plain(hit.title),
          place: place?.url ?? hit.url,
          excerpt: (place ? plain(place.words) : hit.description).slice(0, 300),
        };
      });
    },
    readDocPage(asked) {
      const here = open();
      if (!here) return undefined;
      const address = docAddress(asked);
      if (address.includes("\0")) return "missing";
      let path = pageAt(here.pkg.set, address);
      let movedFrom: string | undefined;
      if (path === undefined) {
        path = here.pkg.moved(address);
        if (path !== undefined) movedFrom = address;
      }
      if (path === undefined) return "missing";
      const markdown = markdownAt(`${path}.md`);
      if (markdown === undefined) return "missing";
      return {
        path,
        url: urlOf(path),
        title: here.pkg.set.pages.get(path)?.frontmatter.title ?? path,
        markdown,
        ...(movedFrom !== undefined ? { movedFrom } : {}),
      };
    },
  };
}

const readers = new Map<string, ProductDocs>();
const none = makeReader(undefined);

/** The reader of the product's docs for this instance: one for each place the console is. */
export function productDocs(config: Pick<Config, "consoleDir">): ProductDocs {
  const folder = consoleDirectory(config);
  if (!folder) return none;
  let reader = readers.get(folder);
  if (!reader) {
    reader = makeReader(folder);
    readers.set(folder, reader);
  }
  return reader;
}
