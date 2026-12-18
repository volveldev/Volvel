import { parseEgressAllow } from "../../../apps/control-plane/dist/kernel/egress.js";
import { hold, none, only, text, textLike } from "../harness.mjs";
import extracted from "../seeds/egress.json" with { type: "json" };

const seeds = [
  "",
  "10.0.0.0/8",
  "10.0.0.5/32,db.internal",
  "fd00::/8, 192.168.1.0/24 ,metadata.google.internal",
  "::1/128",
  "0.0.0.0/0",
  "*.internal",
  "10.0.0.0/33",
  "a..b",
  ...extracted,
];

const words = `, / . : :: * - 0 1 8 10 32 33 128 129 255 256 10.0.0.0 127.0.0.1 ::ffff: fe80::
  0.0.0.0 169.254.169.254 localhost example.com xn-- %00 [ ] \u3002 \uFF0E`.split(/\s+/);

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "egress",
  what:
    "parseEgressAllow (EGRESS_ALLOW): it never throws; it gives back the networks and names it " +
    "allows, or a problem in words.",
  seeds,
  arbitrary: (fc) => textLike(fc, { seeds, words }),
  ...text,
  sync: true,
  runs: 15000,
  instrument: ["apps/control-plane/dist/kernel/egress.js", "packages/"],
  check(value) {
    const result = only(none, () => parseEgressAllow(value));
    hold(
      typeof result === "string"
        ? result.length > 0
        : typeof result === "object" && result !== null,
      "it gave back neither what it allows nor a problem",
    );
  },
};
