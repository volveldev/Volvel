import { expect, test } from "vitest";
import { callerAddress } from "./caller-address.js";

test.each([
  ["2001:db8::1:5678", "2001:db8::1:5678"],
  ["[2001:db8::1]", "2001:db8::1"],
  ["fe80::1%eth0", "fe80::1"],
  ["203.0.113.9:port", undefined],
  ["203.0.113.900", undefined],
  ["", undefined],
  [undefined, undefined],
])("the address in %s is %s", (said, address) => {
  expect(callerAddress(said)).toBe(address);
});
