import {
  linkKind,
  PROFILES,
  parse,
  renderHtml,
  safeHref,
  validate,
} from "../../../packages/markup/dist/index.js";
import { hold, none, only, text, textLike } from "../harness.mjs";
import seeds from "../seeds/markup.json" with { type: "json" };

const words = `# ## ### > - * + 1. [ ] ( ) ![ ]( \` \`\`\` ~~~ ** __ ~~ | --- :::
  ::note ::: :product[] :term[] {#id} {.class} <script> </script> <img <a <iframe <svg <style
  onerror= onclick= href= src= javascript: JaVaScRiPt: data: vbscript: mailto: http: https:
  topic: // \\\\ &lt; &#106; &#x6A; %6A \n \n\n \t <!-- -->`.split(/\s+/);

const BASE = new URL("https://docs.example/folder/page");
/** Elements that run something, load something, or take input, which no Markdown may draw. */
const REFUSED_TAGS = new Set(
  `script iframe frame frameset object embed applet style link meta base form input textarea
  select option math template noscript portal`.split(/\s+/),
);
const KINDS = ["http", "mailto", "relative"];
/** Every set of link kinds a profile could allow. */
const KIND_SETS = Array.from(
  { length: 8 },
  (_, bits) => new Set(KINDS.filter((_, i) => bits & (1 << i))),
);

const decode = (value) =>
  value
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** A tag as `renderHtml` writes one: its name, then attributes whose values are escaped. */
const TAG = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'=<>/]+(?:="[^"]*")?)*)\s*\/?>/g;

/** Holds drawn HTML to what `renderHtml` promises: no script, no handler, no address it refuses. */
function holdHtml(html, profile) {
  const tags = new Set();
  for (const tag of html.matchAll(TAG)) {
    tags.add(tag.index);
    if (tag[0].startsWith("</")) continue;
    const name = tag[1].toLowerCase();
    hold(!REFUSED_TAGS.has(name), () => `the ${profile} profile drew a <${name}>`);
    for (const attribute of tag[2].matchAll(/\s+([^\s"'=<>/]+)(?:="([^"]*)")?/g)) {
      const attr = attribute[1].toLowerCase();
      hold(!attr.startsWith("on"), () => `the ${profile} profile drew a handler, ${attr}`);
      hold(attr !== "srcdoc" && attr !== "formaction", () => `the ${profile} profile drew ${attr}`);
      if ((attr === "href" || attr === "src") && attribute[2] !== undefined) {
        const address = decode(attribute[2]);
        let url;
        try {
          url = new URL(address, BASE);
        } catch {
          continue;
        }
        hold(
          ["http:", "https:", "mailto:"].includes(url.protocol),
          () => `the ${profile} profile drew ${attr}="${address}", which goes to ${url.protocol}`,
        );
      }
    }
  }
  // Every `<` starts a tag read above: in text, it is escaped.
  for (let at = html.indexOf("<"); at !== -1; at = html.indexOf("<", at + 1)) {
    hold(
      tags.has(at),
      () => `the ${profile} profile drew markup it did not make: ${html.slice(at, at + 80)}`,
    );
  }
}

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "markup",
  what:
    "parse, validate and renderHtml (packages/markup), and safeHref: none throws; drawn HTML has " +
    "no element that runs or loads anything, no handler, no markup from the input and no address " +
    "but http, https and mailto; safeHref lets through only the kinds it is given.",
  seeds,
  arbitrary: (fc) => textLike(fc, { seeds, words, maxLength: 600 }),
  ...text,
  sync: true,
  runs: 4500,
  instrument: ["packages/markup/dist/", "markdown-it/"],
  check(source) {
    const tree = only(none, () => parse(source));
    for (const profile of Object.keys(PROFILES)) {
      only(none, () => validate(tree, profile, { source }));
      holdHtml(
        only(none, () => renderHtml(tree, { profile })),
        profile,
      );
    }
    for (const allowed of KIND_SETS) {
      const href = only(none, () => safeHref(source, allowed));
      if (href === undefined) continue;
      hold(href === source.trim(), "safeHref changed the address it let through");
      hold(allowed.has(linkKind(href)), () => `safeHref let a ${linkKind(href)} link through`);
    }
  },
};
