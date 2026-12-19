import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";

/**
 * volvel-confine (deploy/image/volvel-confine.c), which the worker host starts every worker
 * through: built here with the machine's C compiler, as the image's build does with gcc.
 */
const source = fileURLToPath(new URL("../../../deploy/image/volvel-confine.c", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "confine-"));
const confine = join(dir, "volvel-confine");
const built =
  process.platform === "linux" &&
  spawnSync("cc", ["-O2", "-Wall", "-Werror", "-o", confine, source], { encoding: "utf8" })
    .status === 0;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Runs a Node program through volvel-confine and gives back what it printed. */
const confined = (program: string) =>
  spawnSync(confine, [process.execPath, "-e", program], { encoding: "utf8", timeout: 20_000 });

describe.skipIf(!built)("a program started through volvel-confine", () => {
  test("cannot listen on or connect to a unix socket, abstract or not, and still runs children on pipes", () => {
    const result = confined(`
      const net = require("node:net");
      const { join } = require("node:path");
      const { execFileSync } = require("node:child_process");
      const tried = (what, start) => new Promise((done) => {
        const server = start();
        server.on("error", (error) => done(what + " " + error.code));
        server.on("listening", () => { server.close(); done(what + " listening"); });
        server.on("connect", () => done(what + " connected"));
      });
      (async () => {
        console.log(await tried("abstract", () => net.createServer().listen("\\0volvel-confine-test")));
        console.log(await tried("path", () => net.createServer().listen(join(${JSON.stringify(dir)}, "s.sock"))));
        console.log(await tried("connect", () => net.connect("\\0volvel-confine-test")));
        console.log("child " + execFileSync(process.execPath, ["-e", "console.log('ran')"]).toString().trim());
      })();
    `);
    expect(result.stdout.split("\n").filter(Boolean)).toEqual([
      "abstract EACCES",
      "path EACCES",
      "connect EACCES",
      "child ran",
    ]);
  });

  test("cannot make System V shared memory, and says so with --check", () => {
    const ipcmk = spawnSync(confine, ["ipcmk", "-M", "4096"], { encoding: "utf8" });
    if (!ipcmk.error) {
      expect(ipcmk.status).not.toBe(0);
      expect(ipcmk.stderr).toMatch(/Operation not permitted/);
    }
    const checked = spawnSync(confine, ["--check"], { encoding: "utf8" });
    expect(checked.status).toBe(0);
    expect(checked.stdout).toMatch(/^seccomp filter loaded; Landlock ABI \d+/);
  });

  test("cannot use io_uring, keys, namespaces, another personality or a socket family but IPv4, IPv6 and netlink routing, which Fly's kernel would otherwise allow", () => {
    const probe = join(dir, "probe");
    const source = join(dir, "probe.c");
    writeFileSync(
      source,
      `#define _GNU_SOURCE
#include <errno.h>
#include <linux/keyctl.h>
#include <sched.h>
#include <stdio.h>
#include <string.h>
#include <sys/personality.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>
static void say(const char *what, long result) { printf("%s %s\\n", what, result < 0 ? strerror(errno) : "allowed"); }
int main(void) {
  char params[120] = {0};
  say("io_uring_setup", syscall(__NR_io_uring_setup, 1, params));
  say("add_key", syscall(__NR_add_key, "user", "volvel-test", "x", 1, KEY_SPEC_USER_KEYRING));
  say("keyctl", syscall(__NR_keyctl, KEYCTL_GET_KEYRING_ID, KEY_SPEC_USER_KEYRING, 0));
  say("unshare", unshare(CLONE_NEWUSER));
  say("personality", personality(ADDR_NO_RANDOMIZE));
  say("clone3", syscall(__NR_clone3, NULL, 0));
  say("vsock", socket(AF_VSOCK, SOCK_STREAM, 0));
  say("packet", socket(AF_PACKET, SOCK_DGRAM, 0));
  say("netlink sock_diag", socket(AF_NETLINK, SOCK_RAW, 4));
  say("netlink route", socket(AF_NETLINK, SOCK_RAW, 0));
  say("inet", socket(AF_INET, SOCK_DGRAM, 0));
  say("inet6", socket(AF_INET6, SOCK_STREAM, 0));
  return 0;
}
`,
    );
    expect(spawnSync("cc", ["-O2", "-o", probe, source]).status).toBe(0);
    const result = spawnSync(confine, [probe], { encoding: "utf8" });
    expect(result.stdout.split("\n").filter(Boolean)).toEqual([
      "io_uring_setup Function not implemented",
      "add_key Operation not permitted",
      "keyctl Operation not permitted",
      "unshare Operation not permitted",
      "personality Operation not permitted",
      "clone3 Function not implemented",
      // socket() makes IPv4, IPv6 and netlink's routing protocol alone: vsock would reach the
      // virtual machine's host past the firewall.
      "vsock Permission denied",
      "packet Permission denied",
      "netlink sock_diag Permission denied",
      "netlink route allowed",
      "inet allowed",
      "inet6 allowed",
    ]);
  });

  test("a program that cannot be started is said, and nothing runs", () => {
    const result = spawnSync(confine, [join(dir, "missing")], { encoding: "utf8" });
    expect(result.status).toBe(127);
    expect(result.stderr).toContain("could not be started");
  });
});
