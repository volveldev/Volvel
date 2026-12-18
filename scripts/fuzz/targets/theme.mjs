import { isThemeValue, THEME_VALUE_PATTERN } from "../../../packages/manifest/dist/index.js";
import { hold, none, only, text, textLike } from "../harness.mjs";

const seeds = [
  "#0b0f14",
  "#fff",
  "rgb(10, 20, 30)",
  "hsl(210 40% 50%)",
  "rgba(0,0,0,.5)",
  "12px",
  "1.5rem",
  "0",
  '"Inter", "Helvetica Neue", Arial, sans-serif',
  "'IBM Plex Mono', monospace",
  "calc(100% - 2px)",
  "url(x)",
  "red; background: url(x)",
  "image-set('a' 1x)",
  "var(--x)",
  "expression(alert(1))",
  "a}b{",
  "\\75 rl(x)",
];

const words = `# ( ) , . % " ' - url URL Url image image-set expression var( env( attr( src( calc(
  rgb( hsl( ; : { } \\ / * < > @import ! important \n \r \t \u0000 u\\72l`.split(/\s+/);

/** What a value is written into: `--vx-<token>: <value>;` on a line of its own, in a stylesheet. */
const ENDS_OR_ESCAPES = /[;:{}<>\\/@!]|\p{Cc}/u;
const FETCHES = /url|image|expression|var\(|env\(|attr\(/i;

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "theme",
  what:
    "isThemeValue (theme token values): it never throws; a value it takes holds nothing that ends " +
    "or escapes its declaration, and names no function that fetches.",
  seeds,
  arbitrary: (fc) => textLike(fc, { seeds, words, maxLength: 220 }),
  ...text,
  sync: true,
  runs: 30000,
  instrument: ["packages/manifest/dist/kinds.js"],
  check(value) {
    if (!only(none, () => isThemeValue(value))) return;
    hold(new RegExp(THEME_VALUE_PATTERN).test(value), "a value outside the pattern was taken");
    hold(
      !ENDS_OR_ESCAPES.test(value),
      () => `a value that ends its declaration was taken: ${value}`,
    );
    hold(!FETCHES.test(value), () => `a value that fetches was taken: ${value}`);
    hold(value.length >= 1 && value.length <= 200, "a value of the wrong length was taken");
  },
};
