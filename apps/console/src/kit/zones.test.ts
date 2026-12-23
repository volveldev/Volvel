// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { useZoneOptions, zoneOptions } from "./zones.ts";

const values = (stored?: string) => zoneOptions(stored).map((one) => one.value);

test("#1052: zones are offered by their current names, once each, UTC first", () => {
  const zones = values();
  expect(zones[0]).toBe("UTC");
  for (const name of ["Asia/Kolkata", "Europe/Kyiv", "America/Argentina/Buenos_Aires"])
    expect(zones).toContain(name);
  expect(zones).not.toContain("Asia/Calcutta");
  expect(new Set(zones).size).toBe(zones.length);
});

test("#1052: every zone offered is one the runtime knows", () => {
  for (const zone of values())
    expect(() => new Intl.DateTimeFormat("en", { timeZone: zone }), zone).not.toThrow();
});

test("#1052: an old name finds the zone, and the stored one is always offered as it is stored", () => {
  expect(zoneOptions(undefined).find((one) => one.value === "Asia/Kolkata")?.label).toContain(
    "Asia/Calcutta",
  );
  for (const stored of ["Asia/Calcutta", "Etc/UTC", "US/Pacific"]) {
    expect(values(stored)).toContain(stored);
    // The same list each time: a new one under the box would reset what is typed in it.
    expect(zoneOptions(stored)).toBe(zoneOptions(stored));
  }
  expect(values("UTC")).toEqual(values());
});

test("#1052: the stored zone can be chosen again after another was chosen", () => {
  const { result, rerender } = renderHook(({ zone }) => useZoneOptions(zone), {
    initialProps: { zone: "US/Pacific" },
  });
  const first = result.current;
  rerender({ zone: "Europe/Kyiv" });
  expect(result.current.map((one) => one.value)).toContain("US/Pacific");
  // The same list, so what is typed in the box stays.
  expect(result.current).toBe(first);
});
