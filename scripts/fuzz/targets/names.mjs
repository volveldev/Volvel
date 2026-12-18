import {
  assetPathProblem,
  checkFlow,
  docsPictureType,
  RESPONSE_HEADERS_REFUSED,
} from "../../../packages/manifest/dist/index.js";
import { hold, none, only, text, textLike } from "../harness.mjs";

const seeds = [
  "index.html",
  "assets/index-3f9a.js",
  "_commonjsHelpers-1a2b.js",
  ".well-known/assetlinks.json",
  "_/frame.html",
  "a/../b",
  "a/./b",
  "../secret",
  "/etc/passwd",
  "a\\b",
  "pictures/One.PNG",
  "pictures/shot.svg",
  "pictures/page.html",
  "a.png/b",
  "a.png.html",
  "Set-Cookie",
  "set-cookie",
  "X-Custom",
  "Content-Security-Policy",
  "content-length ",
  "x\r\nSet-Cookie: a=b",
];
const words = `/ . .. _ ~ @ - \\ %2e %2f %00 : ? # .png .PNG .jpg .jpeg .gif .webp .avif .svg .html
  .htm .js .png. index.html _/ a b Set-Cookie set-cookie SET-COOKIE content-length Connection
  \u212A \u0130 \u017F \r \n \t \u0000 é`.split(/\s+/);

const PICTURES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/svg+xml",
]);
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

const respond = (name) => ({
  nodes: {
    go: { type: "trigger", trigger: { type: "webhook", respond: "flow" } },
    answer: { type: "respond", status: 200, headers: { [name]: "'x'" } },
  },
  edges: [{ from: "go", to: "answer" }],
});

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "names",
  what:
    "The names a tenant gives files and headers: assetPathProblem takes no path that climbs out " +
    "of its app or is not a plain name; docsPictureType gives only a picture's type; a flow's " +
    "respond step is refused each header the platform keeps, whatever its case.",
  seeds,
  arbitrary: (fc) => textLike(fc, { seeds, words, maxLength: 600 }),
  ...text,
  sync: true,
  runs: 30000,
  instrument: ["packages/manifest/dist/"],
  check(name) {
    if (only(none, () => assetPathProblem(name)) === undefined) {
      const parts = name.split("/");
      hold(name.length > 0 && name.length <= 500, "a path of the wrong length was taken");
      hold(
        !parts.some((part) => part === "" || part === "." || part === ".."),
        () => `the path ${name} was taken`,
      );
      hold(!/[\\:%?#\s]|[^ -~]/.test(name), () => `the path ${JSON.stringify(name)} was taken`);
      hold(!name.startsWith("_/"), "a path Volvel keeps was taken");
    }
    const type = only(none, () => docsPictureType(name));
    if (type !== undefined) {
      hold(PICTURES.has(type), () => `${name} is served as ${type}`);
      hold(!name.endsWith("/"), "a folder is served as a picture");
    }
    const issues = only(none, () => checkFlow(respond(name)));
    const refused = issues.some((issue) => issue.message.includes("may not set the header"));
    if (TOKEN.test(name) && RESPONSE_HEADERS_REFUSED.includes(name.toLowerCase())) {
      hold(refused, () => `a flow may set the header ${name}`);
    }
  },
};
