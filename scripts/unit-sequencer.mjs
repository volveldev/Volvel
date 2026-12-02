import { relative } from "node:path";
import { BaseSequencer } from "vitest/node";
import { assign, estimator, readTimes } from "./unit-shards.mjs";

/**
 * With `--shard`, Vitest asks this for each shard's files: they are cut by recorded time
 * (`unit-shards.mjs`), not by count, and run longest first. Without `--shard` (a developer's
 * run, the fast lane), Vitest's own order stands.
 */
export class TimedSequencer extends BaseSequencer {
  name(spec) {
    return relative(this.ctx.config.root, spec.moduleId).split("\\").join("/");
  }

  async shard(files) {
    const { index, count } = this.ctx.config.shard;
    const byName = new Map(files.map((spec) => [this.name(spec), spec]));
    const shards = assign([...byName.keys()], readTimes(), count);
    return shards[index - 1].files.map((name) => byName.get(name));
  }

  async sort(files) {
    if (!this.ctx.config.shard) return super.sort(files);
    const cost = estimator(readTimes());
    return [...files].sort((a, b) => cost(this.name(b)) - cost(this.name(a)));
  }
}
