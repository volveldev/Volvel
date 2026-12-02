import { describe, expect, test } from "vitest";
import { assign, estimator, merge, readTimes } from "./unit-shards.mjs";

const files = (shards) => shards.map((shard) => shard.files);

describe("unit-test shards cut by time", () => {
  test("every file is in exactly one shard", () => {
    const all = Array.from({ length: 50 }, (_, index) => `f${index}.test.ts`);
    const times = Object.fromEntries(all.map((file, index) => [file, (index * 7919) % 300]));
    const placed = files(assign(all, times, 6)).flat();
    expect(placed.toSorted()).toEqual(all.toSorted());
  });

  test("the longest files go first, each to the shard with the least time so far", () => {
    const times = { a: 100, b: 60, c: 50, d: 40, e: 10 };
    expect(files(assign(Object.keys(times), times, 2))).toEqual([
      ["a", "d"],
      ["b", "c", "e"],
    ]);
  });

  test("a file with no time counts as the average of those that have one", () => {
    const cost = estimator({ a: 10, b: 30 });
    expect(cost("a")).toBe(10);
    expect(cost("new.test.ts")).toBe(20);
    const shards = assign(["a", "b", "new"], { a: 10, b: 30 }, 2);
    expect(shards.map((shard) => shard.total)).toEqual([30, 30]);
  });

  test("the same files give the same shards, in whatever order they are listed", () => {
    const times = { a: 5, b: 5, c: 5, d: 5 };
    expect(files(assign(["d", "c", "b", "a"], times, 2))).toEqual(
      files(assign(["a", "b", "c", "d"], times, 2)),
    );
  });

  test("a run's times are averaged over its Postgres versions", () => {
    expect(merge([{ b: 10, a: 1 }, { b: 30 }])).toEqual({ a: 1, b: 20 });
    expect(Object.keys(merge([{ b: 1, a: 1 }]))).toEqual(["a", "b"]);
  });

  test("times are recorded for the suite", () => {
    const times = readTimes();
    expect(Object.keys(times).length).toBeGreaterThan(100);
    for (const ms of Object.values(times)) expect(ms).toBeGreaterThanOrEqual(0);
  });
});
