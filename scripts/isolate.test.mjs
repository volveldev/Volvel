import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, test } from "vitest";
import { isolation } from "./isolate.mjs";

const OUTSIDE = process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : "";

describe.skipIf(process.platform !== "linux" || process.env.ISOLATED)(
  "a command runs in a process namespace of its own",
  () => {
    const node = (script, options) =>
      isolation()([process.execPath, "-e", script], { encoding: "utf8", ...options });

    test("a signal to every process reaches none outside it", async () => {
      const marker = spawn("sleep", ["60"]);
      await once(marker, "spawn");
      // The signal is sent only from another namespace: without one, this test fails and harms nothing.
      const { stdout } = node(`
      const here = require("node:fs").readlinkSync("/proc/self/ns/pid");
      if (!here || here === ${JSON.stringify(OUTSIDE)}) throw new Error("not isolated");
      const inner = require("node:child_process").spawn("sleep", ["60"]);
      inner.on("spawn", () => process.kill(-1, "SIGKILL"));
      inner.on("exit", (_, signal) => console.log("inside: " + signal));
    `);
      expect(stdout).toBe("inside: SIGKILL\n");
      // Its state, after its name: asleep, where one that was ended would be a zombie (Z).
      expect(readFileSync(`/proc/${marker.pid}/stat`, "utf8")).toMatch(/^\d+ \(sleep\) S /);
      marker.kill();
    });

    test("it has no token, and a home folder of its own", () => {
      process.env.ISOLATE_TEST_TOKEN = "a-token";
      process.env.TEST_ISOLATE = "kept";
      try {
        const { stdout } = node(
          "const { ISOLATE_TEST_TOKEN, TEST_ISOLATE, HOME } = process.env; console.log(JSON.stringify([ISOLATE_TEST_TOKEN ?? null, TEST_ISOLATE, HOME]))",
        );
        const [token, kept, home] = JSON.parse(stdout);
        expect([token, kept]).toEqual([null, "kept"]);
        expect(home).not.toBe(homedir());
      } finally {
        delete process.env.ISOLATE_TEST_TOKEN;
        delete process.env.TEST_ISOLATE;
      }
    });

    test("the command's exit code is given back", () => {
      expect(node("process.exit(3)").status).toBe(3);
    });

    test("where there is no namespace it refuses, and runs nothing", () => {
      // `env` starts the command as it is: the first process finds that it is not isolated.
      expect(() => isolation([() => ["env"], () => ["no-such-program"]])).toThrow(
        /The tests were not run.*env: Not in a process namespace of its own: nothing was run.*no-such-program/,
      );
    });
  },
);
