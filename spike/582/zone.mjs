// A wall time in an IANA zone as a moment, resolved as Postgres resolves it: a time that happens twice
// or never takes the offset of the side with the smaller UTC offset (standard time).
const fmt = new Map();
function offsetAt(zone, ms) {
  let f = fmt.get(zone);
  if (!f) fmt.set(zone, (f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })));
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
export function wallToMoment(wall, zone) {
  const [d, t = "00:00:00"] = wall.split(" ");
  const [y, mo, da] = d.split("-").map(Number); const [h, mi, s = "0"] = t.split(":");
  const [sec, frac = ""] = s.split(".");
  const asUtc = Date.UTC(y, mo - 1, da, +h, +mi, +sec);
  const offs = [...new Set([offsetAt(zone, asUtc - 86400000), offsetAt(zone, asUtc + 86400000)])];
  const fits = offs.filter((o) => offsetAt(zone, asUtc - o) === o);
  const o = Math.min(...(fits.length ? fits : offs));
  return new Date(asUtc - o).toISOString().slice(0, 19) + (frac ? "." + frac : "") + "Z";
}
for (const [w, z] of [["2026-10-25 02:30:00", "Europe/Paris"], ["2026-03-29 02:30:00", "Europe/Paris"], ["2026-07-01 12:00:00.123456", "Europe/Paris"], ["2026-04-05 02:30:00", "Australia/Sydney"], ["2026-10-04 02:30:00", "Australia/Sydney"]]) console.log(w, z, wallToMoment(w, z));
