import { nextCronTime } from "../../../apps/control-plane/dist/kernel/execution/cron-times.js";
import {
  mergedNextRuns,
  NEXT_RUNS_MOST,
  nextFireTimes,
  scheduleProblem,
  scheduleSource,
} from "../../../apps/control-plane/dist/kernel/execution/triggers.js";
import { hold, none, only, textLike } from "../harness.mjs";
import crons from "../seeds/cron.json" with { type: "json" };

const ZONES = [
  "",
  "UTC",
  "Europe/London",
  "America/New_York",
  "Australia/Lord_Howe",
  "Asia/Kathmandu",
  "Pacific/Chatham",
  "America/Santiago",
  "Not/AZone",
  "Etc/GMT+14",
];
const seeds = [
  ...crons.map((cron) => ({ cron, timezone: "", seed: "", hours: 0 })),
  { cron: "30 2 * * *", timezone: "Europe/London", seed: "", hours: 0 },
  { cron: "30 1 * * *", timezone: "America/New_York", seed: "", hours: 5000 },
  { cron: "0 0 29 2 *", timezone: "UTC", seed: "", hours: 0 },
  { cron: "0 0 31 2 *", timezone: "UTC", seed: "", hours: 0 },
  { cron: "*/15 1-3 * 3,10 0", timezone: "America/New_York", seed: "", hours: 0 },
  { cron: "0 0 L * *", timezone: "UTC", seed: "", hours: 0 },
  { cron: "0 0 * * 5#3", timezone: "Asia/Kathmandu", seed: "", hours: 0 },
  { cron: "59 23 31 12 *", timezone: "Pacific/Chatham", seed: "", hours: 0 },
  { cron: "H H * * *", timezone: "Australia/Lord_Howe", seed: "res:nightly", hours: 7000 },
  { cron: "H/15 * * * *", timezone: "", seed: "", hours: 0 },
];
const words = `* */ / , - ? L W # H H/5 H(0-29) 0 1 5 7 12 13 23 24 29 30 31 32 59 60 99 JAN FEB
  DEC SUN MON SAT 1-5 5-1 0-59 */0 */100 1/0 L-3 LW 5L 5#5 6#6`.split(/\s+/);

/** A fixed moment, so that a run is the same every time: the night New York's clocks go forward. */
const AFTER = new Date("2026-03-08T01:30:00Z");
const HOUR = 3_600_000;
/** How many hours after `AFTER` a run may start from: the year that `scheduleProblem` checks. */
const YEAR_HOURS = 366 * 24;

/** @type {import("../harness.mjs").Harness} */
export default {
  name: "cron",
  what:
    "scheduleProblem and the scheduler's next times (nextCronTime, through scheduleSource.nextFire): " +
    "they never throw; a schedule it takes never throws when its next time is worked out at a run, " +
    "from any moment in the year it checked, and its next times always go forward, in any zone.",
  seeds,
  arbitrary: (fc) =>
    fc.record({
      cron: textLike(fc, { seeds: crons, words, maxLength: 120 }),
      timezone: fc.constantFrom(...ZONES),
      seed: fc.oneof(fc.constant(""), fc.string({ maxLength: 20 })),
      hours: fc.nat({ max: YEAR_HOURS }),
    }),
  fromBytes: (data) => {
    const [cron = "", timezone = "", seed = "", hours = "0"] = data.toString("utf8").split("\n");
    return { cron, timezone, seed, hours: Math.min(Math.abs(Number(hours) | 0), YEAR_HOURS) };
  },
  toBytes: ({ cron, timezone, seed, hours }) =>
    Buffer.from(`${cron}\n${timezone}\n${seed}\n${hours}`, "utf8"),
  sync: true,
  runs: 300,
  limitMs: 5000,
  instrument: ["apps/control-plane/dist/kernel/execution/", "cron-parser/"],
  check({ cron, timezone, seed, hours }) {
    const schedule = { cron, ...(timezone ? { timezone } : {}), ...(seed ? { seed } : {}) };
    const problem = only(none, () => scheduleProblem(schedule, AFTER));
    if (problem !== undefined) {
      hold(typeof problem === "string" && problem.length > 0, "a problem with no words");
      return;
    }
    const zone = timezone || "UTC";
    const lineSeed = seed || `${cron} ${zone}`;
    // At a run: from the time it was checked, and from any hour in the year after.
    for (const start of [AFTER, new Date(AFTER.getTime() + hours * HOUR + 1234)]) {
      let before = start;
      for (let i = 0; i < 5; i += 1) {
        const next = only(none, () => scheduleSource.nextFire(schedule, before));
        hold(
          next instanceof Date && next.getTime() > before.getTime(),
          () => `a next time after ${before.toISOString()} does not go forward`,
        );
        const direct = only(none, () => nextCronTime(cron, zone, before, lineSeed));
        hold(
          direct.getTime() === next.getTime(),
          "nextCronTime and the scheduler give other next times",
        );
        before = next;
      }
    }
    const times = only(none, () => mergedNextRuns([schedule], NEXT_RUNS_MOST, AFTER));
    hold(times.length > 0, "a schedule it takes never fires");
    let before = AFTER.getTime();
    for (const time of times) {
      hold(
        Number.isFinite(time.getTime()) && time.getTime() > before,
        "the next times do not go forward",
      );
      before = time.getTime();
    }
    if (!seed) only(none, () => nextFireTimes(cron, timezone || undefined, 5));
  },
};
