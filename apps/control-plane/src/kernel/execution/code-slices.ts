/**
 * What one export of a bundle's code is, as text, so that a deploy can tell which scripts' code
 * changed when their manifests did not. A bundle's code is one ES module. Its top-level
 * statements start at the first column, as a bundler writes them; an export is the statement
 * that declares it, or the one an `export { local as name }` list points at.
 */

import { type Bundle, type BundleManifest, splitAs } from "@volvel/manifest";

const START =
  /^(?:export\s+)?(?:async\s+function|function|class|var|let|const)\s+([A-Za-z_$][\w$]*)/;

export function exportSlices(code: string): Map<string, string> {
  const chunks: { local?: string; exported: boolean; text: string[] }[] = [];
  for (const line of code.split("\n")) {
    const begins = /^\S/.test(line) && !/^[)}\]]/.test(line);
    if (begins || chunks.length === 0) {
      const declared = START.exec(line);
      chunks.push({
        ...(declared?.[1] ? { local: declared[1] } : {}),
        exported: /^export\s/.test(line),
        text: [line],
      });
    } else {
      chunks[chunks.length - 1]?.text.push(line);
    }
  }
  const byLocal = new Map<string, string>();
  const slices = new Map<string, string>();
  for (const chunk of chunks) {
    if (chunk.local === undefined) continue;
    const text = chunk.text.join("\n");
    byLocal.set(chunk.local, text);
    if (chunk.exported) slices.set(chunk.local, text);
  }
  // `export { a as b, c };`
  for (const match of code.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of (match[1] ?? "").split(",")) {
      const [local, name] = splitAs(part.trim());
      if (!local) continue;
      const text = byLocal.get(local);
      if (text !== undefined) slices.set(name ?? local, text);
    }
  }
  return slices;
}

/** The slices of the modules read last: a comparison asks them of the same two for every script. */
const recent = new Map<string, Map<string, string>>();
const RECENT_MOST = 4;

function slicesOf(code: string): Map<string, string> {
  const slices = recent.get(code) ?? exportSlices(code);
  recent.delete(code);
  recent.set(code, slices);
  if (recent.size > RECENT_MOST) recent.delete(recent.keys().next().value as string);
  return slices;
}

/**
 * Whether the code behind one export is not what it was. An export that cannot be found in
 * either module counts as changed when the modules differ at all: better to say a script was
 * updated than to say nothing changed.
 */
export function exportChanged(before: string, after: string, name: string): boolean {
  if (before === after) return false;
  const was = slicesOf(before).get(name);
  const now = slicesOf(after).get(name);
  if (was === undefined || now === undefined) return true;
  return was !== now;
}

/** The files a bundle carries for one app or widget, each with what it holds, in one order. */
const filesOf = (bundle: Pick<Bundle, "assets">, path: string) =>
  (bundle.assets ?? [])
    .filter((asset) => asset.app === path)
    .map((asset) => `${asset.path} ${asset.sha256}`)
    .sort()
    .join("\n");

/**
 * Whether what a manifest runs is not what it was, for a manifest that says the same as before.
 * An app's and a widget's `entry` is one of its files, so their files are compared. Any other
 * kind's is the name of an export of the bundle's code.
 */
export function codeChanged(
  before: Pick<Bundle, "code" | "assets">,
  after: Pick<Bundle, "code" | "assets">,
  manifest: Pick<BundleManifest, "kind" | "path" | "body">,
): boolean {
  if (manifest.kind === "app" || manifest.kind === "widget") {
    return filesOf(before, manifest.path) !== filesOf(after, manifest.path);
  }
  const entry = (manifest.body as { entry?: unknown }).entry;
  return typeof entry === "string" && exportChanged(before.code, after.code, entry);
}
