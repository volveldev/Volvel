import { writeFileSync } from "node:fs";
import { relative } from "node:path";

/**
 * Writes how long each test file took, in milliseconds, to the file named by `UNIT_TIMES`:
 * what a worker spent on it, from setting up its environment to its last test. The full lane's
 * shards upload these, and `unit-shards.mjs record` turns them into `unit-times.json`.
 */
export default class UnitTimesReporter {
  onInit(vitest) {
    this.root = vitest.config.root;
  }

  onTestRunEnd(testModules) {
    const times = {};
    for (const module of testModules) {
      const d = module.diagnostic();
      const ms =
        d.environmentSetupDuration +
        d.prepareDuration +
        d.collectDuration +
        d.setupDuration +
        d.duration;
      times[relative(this.root, module.moduleId).split("\\").join("/")] = Math.round(ms);
    }
    writeFileSync(process.env.UNIT_TIMES, `${JSON.stringify(times, null, 2)}\n`);
  }
}
