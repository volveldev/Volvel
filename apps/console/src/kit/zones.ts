import type { Option } from "@volvel/ui";
import { useRef } from "react";
import { zoneWords } from "./format.ts";

/**
 * The time zones IANA gave a new name, by the old one. Chromium and Node still list the old names
 * alone, and take both (#1052).
 */
const NEW_NAME: Readonly<Record<string, string>> = {
  "Africa/Asmera": "Africa/Asmara",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Coral_Harbour": "America/Atikokan",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Godthab": "America/Nuuk",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Louisville": "America/Kentucky/Louisville",
  "America/Mendoza": "America/Argentina/Mendoza",
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Europe/Kiev": "Europe/Kyiv",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Truk": "Pacific/Chuuk",
};

/** A time zone as a picker lists it: "Pacific · America/Los_Angeles", "UTC". */
export function zoneLabel(zone: string): string {
  const words = zoneWords(zone);
  return words === zone ? zone.replace(/_/g, " ") : `${words} · ${zone}`;
}

let known: Option[] | undefined;
/** The time zones there are, UTC first, each by its current name. The old name is in the label, so typing it finds the zone. */
function everyZone(): Option[] {
  if (known) return known;
  const listed =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const old = new Map(Object.entries(NEW_NAME).map(([was, now]) => [now, was]));
  const current = new Set(["UTC", ...listed.map((zone) => NEW_NAME[zone] ?? zone)]);
  known = [...current].map((zone) => {
    const was = old.get(zone);
    return {
      value: zone,
      label: was ? `${zoneLabel(zone)} (formerly ${was})` : zoneLabel(zone),
    };
  });
  return known;
}

const withStored = new Map<string, Option[]>();
/**
 * What a time zone is chosen from. Those given are always among them, whatever name they have (an
 * old one, or Etc/UTC), so the field shows a stored one and never looks empty. The same list for
 * the same zones: a list that changes under the box resets what is typed in it.
 */
export function zoneOptions(...given: (string | undefined)[]): Option[] {
  const zones = everyZone();
  const more = given.filter(
    (zone): zone is string => !!zone && !zones.some((one) => one.value === zone),
  );
  if (more.length === 0) return zones;
  const key = more.join(" ");
  const kept = withStored.get(key) ?? [
    ...more.map((zone) => ({ value: zone, label: zoneLabel(zone) })),
    ...zones,
  ];
  withStored.set(key, kept);
  return kept;
}

/** The choices of a field: every zone it has shown stays one, so the stored one can be chosen again. */
export function useZoneOptions(zone: string | undefined): Option[] {
  const shown = useRef<string[]>([]);
  if (zone && !shown.current.includes(zone)) shown.current = [...shown.current, zone];
  return zoneOptions(...shown.current);
}
