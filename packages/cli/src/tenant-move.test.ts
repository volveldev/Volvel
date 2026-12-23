import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { passphraseOf } from "@volvel/manifest";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { type Io, run } from "./cli.js";
import { endedBecause, sendStream } from "./tenant-move.js";

/**
 * Moving a tenant from the command line: an export is written to disk as it arrives and says why
 * it stopped, and an import is sent as a stream, looked at, and made on confirmation. The
 * instance here is a stand-in that answers as the routes do.
 */

const SECRET = { VOLVEL_EXPORT_PASSPHRASE: "a passphrase long enough" };
const ARCHIVE = Buffer.concat([
  Buffer.from("an archive of some size ".repeat(100)),
  Buffer.alloc(1024),
]);

let server: Server;
let home: string;
let url: string;
let exportAnswers: ((res: ServerResponse) => void)[];
let uploaded: Buffer | undefined;
let calls: string[];
let inspection: Record<string, unknown>;
let importQuery: string | undefined;
let importAnswer: ((res: ServerResponse) => void) | undefined;
/** What the look at a staged file answers before the inspection, in order. */
let lookAnswers: ((res: ServerResponse) => void)[];
/** The passphrase that each request to an import carried, as an instance reads it. */
let passphrases: (string | undefined)[];

const good = {
  problem: null,
  tenant: { id: "t1", slug: "big", name: "Big" },
  exportedAt: "2026-11-26T10:00:00.000Z",
  coreVersion: "1.0.0",
  levelMatches: true,
  history: false,
  workspaces: [{ name: "main", type: "production" }],
  rows: 1234,
  members: 3,
  accountsToCreate: 2,
  pendingRuns: 0,
  notCarried: [],
  passphraseOk: true,
  authenticated: true,
  tenantPresent: false,
  slugTaken: false,
};

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

async function body(req: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "cli-move-"));
  server = createServer(async (req, res) => {
    const path = `${req.method} ${req.url?.split("?")[0]}`;
    calls.push(path);
    if (path.includes("tenant-imports") && req.method !== "DELETE")
      passphrases.push(passphraseOf(req.headers));
    if (path === "GET /api/v1/tenants")
      return json(res, 200, { items: [{ id: "t1", slug: "big" }] });
    if (path === "GET /api/v1/me") return json(res, 200, {});
    if (path === "POST /api/v1/tenants/t1/exports") {
      const answer = exportAnswers.shift();
      if (!answer) return json(res, 500, { detail: "no answer set" });
      return answer(res);
    }
    if (path === "POST /api/v1/instance/tenant-imports/staged") {
      uploaded = await body(req);
      return json(res, 201, {
        id: "s1",
        fileName: "x.tar",
        sizeBytes: uploaded.length,
        inspection,
      });
    }
    if (path === "GET /api/v1/instance/tenant-imports/staged/s1") {
      const first = lookAnswers.shift();
      if (first) return first(res);
      return json(res, 200, { id: "s1", fileName: "x.tar", sizeBytes: 1, inspection });
    }
    if (path === "DELETE /api/v1/instance/tenant-imports/staged/s1") {
      res.writeHead(204);
      return res.end();
    }
    if (path === "POST /api/v1/instance/tenant-imports/staged/s1/import") {
      importQuery = req.url?.split("?")[1];
      if (importAnswer) return importAnswer(res);
      return json(res, 201, {
        tenant: { slug: "big", dataLocation: null },
        counts: { a: 1234 },
        objects: 2,
        members: { created: 3, linked: 0, withPassword: 0, withoutPassword: 3 },
        pausedWorkspaces: 1,
        heldModels: [{ workspace: "main", model: "sales/log" }],
        cancelled: { runs: 0, flowRuns: 0 },
        notCarried: [],
      });
    }
    return json(res, 404, { detail: path });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));
beforeEach(() => {
  exportAnswers = [];
  uploaded = undefined;
  importQuery = undefined;
  importAnswer = undefined;
  lookAnswers = [];
  calls = [];
  passphrases = [];
  inspection = good;
});

async function cli(args: string[], extra: Partial<Io> = {}, env: Record<string, string> = SECRET) {
  const out: string[] = [];
  const err: string[] = [];
  const waits: number[] = [];
  const code = await run(args, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: { XDG_CONFIG_HOME: home, VOLVEL_URL: url, VOLVEL_TOKEN: "key", ...env },
    sleep: async (ms) => {
      waits.push(ms);
    },
    ...extra,
  });
  return { code, out: out.join("\n"), err: err.join("\n"), waits };
}

const sendArchive = (res: ServerResponse, headers: Record<string, string> = {}) => {
  res.writeHead(200, { "content-type": "application/x-tar", ...headers });
  res.end(ARCHIVE);
};

const badGateway = (res: ServerResponse) => {
  res.writeHead(502, { "content-type": "text/html" });
  res.end("<html>Bad gateway</html>");
};

describe("tenant export", () => {
  test("asks again after a dropped connection and a proxy's 502, for it changes nothing (#1025)", async () => {
    exportAnswers = [(res) => void res.destroy(), badGateway, sendArchive];
    const file = join(home, "again.tar");
    const result = await cli(["tenant", "export", "--tenant", "big", "--out", file]);
    expect(result.code, result.err).toBe(0);
    expect(result.err.match(/Trying again/g)).toHaveLength(1);
  });

  test("is written to disk as it arrives, shows progress, and is moved to its name when whole", async () => {
    const file = join(home, "a.tar");
    exportAnswers.push((res) => sendArchive(res));
    const lines: string[] = [];
    const done = await cli(["tenant", "export", "--tenant", "big", "--out", file], {
      progress: (line) => lines.push(line),
    });
    expect(done.err).toBe("");
    expect(done.out).toMatch(/Exported big to .*a\.tar \(0\.0 MB, /);
    // The closing lines say what "Export a tenant" says about values the tenant's own code gave.
    expect(done.out).toContain(
      "the export holds it in plain text. Volvel masks secrets where it shows them, but not in the export.",
    );
    expect(done.out.split("\n").at(-1)).toBe("Keep the file somewhere safe.");
    expect((await readFile(file)).equals(ARCHIVE)).toBe(true);
    // The partial file is gone: only the finished one is left.
    expect((await readdir(home)).filter((name) => name.endsWith(".part"))).toEqual([]);
    expect(lines.at(-1)).toBe("");
    // Said as the tenant's name too, as the routes name it.
    exportAnswers.push((res) => sendArchive(res));
    const positional = await cli(["tenant", "export", "big", "--out", file]);
    expect(positional.code).toBe(0);
  });

  test("never prints the passphrase, and does not run without one", async () => {
    const file = join(home, "b.tar");
    exportAnswers.push((res) => sendArchive(res));
    const done = await cli(["tenant", "export", "--tenant", "big", "--out", file]);
    expect(done.out + done.err).not.toContain(SECRET.VOLVEL_EXPORT_PASSPHRASE);
    const none = await cli(["tenant", "export", "--tenant", "big", "--out", file], {}, {});
    expect(none.code).toBe(1);
    expect(none.err).toContain("Set VOLVEL_EXPORT_PASSPHRASE");
  });

  test("an instance that is writing as many exports as it allows is waited for, by the time it says", async () => {
    const file = join(home, "c.tar");
    const busy = (res: ServerResponse) => {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "7" });
      res.end(JSON.stringify({ detail: "This tenant is already being exported." }));
    };
    exportAnswers.push(busy, busy, (res) => sendArchive(res));
    const done = await cli(["tenant", "export", "--tenant", "big", "--out", file]);
    expect(done.code).toBe(0);
    expect(done.waits).toEqual([7000, 7000]);
    expect(done.err).toContain("This tenant is already being exported. Waiting 7 s (try 1 of 10).");
    expect(done.err).toContain("(try 2 of 10)");
  });

  test("gives up after ten tries and says which settings to raise", async () => {
    const busy = (res: ServerResponse) => {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
      res.end(JSON.stringify({ detail: "Busy." }));
    };
    for (let i = 0; i < 10; i++) exportAnswers.push(busy);
    const failed = await cli(["tenant", "export", "--tenant", "big", "--out", join(home, "d.tar")]);
    expect(failed.code).toBe(1);
    expect(failed.waits).toHaveLength(9);
    expect(failed.err).toContain("after 10 tries");
    expect(failed.err).toContain("EXPORTS_AT_ONCE or EXPORTS_PER_TENANT");
  });

  test("an export that stopped for another reason than time says so, and leaves no file", async () => {
    const file = join(home, "e.tar");
    exportAnswers.push((res) => {
      res.writeHead(200, {
        "content-type": "application/x-tar",
        "x-export-limits": "max-minutes=0; stall-seconds=60",
      });
      res.write(ARCHIVE.subarray(0, 500));
      setTimeout(() => res.destroy(), 20);
    });
    // The time limit is read from the instance's own header: 0 is no limit, so it was not that.
    const stopped = await cli(["tenant", "export", "--tenant", "big", "--out", file]);
    expect(stopped.code).toBe(1);
    expect(stopped.err).toContain("It was not ended by the time limit.");
    expect(stopped.err).toContain("EXPORT_STALL_SECONDS");
    expect(stopped.err).toContain("The tenant's audit log says why");
    expect(stopped.err).toContain("Nothing is resumed");
    expect(
      await readdir(home).then((names) => names.includes("e.tar") || names.includes("e.tar.part")),
    ).toBe(false);
  });

  test("an export ended near the instance's time limit names EXPORT_MAX_MINUTES", () => {
    const limits = { maxMinutes: 30, stallSeconds: 60 };
    expect(endedBecause("terminated", limits, 1799, 9e9).message).toContain("EXPORT_MAX_MINUTES");
    expect(endedBecause("terminated", limits, 1799, 9e9).message).toContain("30 minutes");
    expect(endedBecause("terminated", limits, 600, 9e9).message).not.toContain(
      "EXPORT_MAX_MINUTES",
    );
    expect(endedBecause("terminated", { ...limits, maxMinutes: 0 }, 9999, 1).message).not.toContain(
      "EXPORT_MAX_MINUTES",
    );
  });

  test("a file that does not end as an archive does is not kept", async () => {
    const file = join(home, "f.tar");
    exportAnswers.push((res) => {
      res.writeHead(200, { "content-type": "application/x-tar" });
      res.end(Buffer.from("cut short"));
    });
    const stopped = await cli(["tenant", "export", "--tenant", "big", "--out", file]);
    expect(stopped.code).toBe(1);
    expect(stopped.err).toContain("does not end as a whole one does");
    expect((await readdir(home)).includes("f.tar")).toBe(false);
  });
});

describe("tenant import", () => {
  test("that gets no answer is asked for once, exits 6 and says where to look (#1025)", async () => {
    const file = join(home, "lost.tar");
    await writeFile(file, ARCHIVE);
    for (const answer of [(res: ServerResponse) => void res.destroy(), badGateway]) {
      calls = [];
      importAnswer = answer;
      const result = await cli(["tenant", "import", file, "--yes"]);
      expect(result.code, result.err).toBe(6);
      expect(result.err).toContain("The import can still go on");
      expect(result.err).toContain("All tenants");
      expect(calls.filter((call) => call.endsWith("/import"))).toHaveLength(1);
    }
  });

  const file = () => join(home, "in.tar");
  beforeEach(async () => {
    await writeFile(file(), ARCHIVE);
  });

  test("sends the file as it is, says what it holds, and imports with --yes", async () => {
    const lines: string[] = [];
    const done = await cli(["tenant", "import", file(), "--yes"], {
      progress: (line) => lines.push(line),
    });
    expect(done.err).toBe("");
    expect(uploaded?.equals(ARCHIVE)).toBe(true);
    expect(done.out).toContain("holds Big (big)");
    expect(done.out).toContain("1234 rows, 3 members, 1 workspaces (main, production)");
    expect(done.out).toContain("Imported big: 1234 rows, 2 stored objects");
    expect(done.out).toContain("These models do not start by themselves");
    expect(done.out).toContain("  main: sales/log");
    expect(calls).toContain("POST /api/v1/instance/tenant-imports/staged/s1/import");
    expect(lines.length).toBeGreaterThan(0);
    expect(done.out + done.err).not.toContain(SECRET.VOLVEL_EXPORT_PASSPHRASE);
  });

  test("says before asking that the accounts it creates have no password, and keeps none by default (p35)", async () => {
    const done = await cli(["tenant", "import", file(), "--yes"]);
    expect(done.out).toContain("2 accounts will be created here");
    expect(done.out).toContain("no password");
    expect(done.out).toContain("--keep-sign-ins");
    expect(new URLSearchParams(importQuery).has("keepSignIns")).toBe(false);
    expect(done.out).toContain("3 of the accounts created have no password");
  });

  test("--keep-sign-ins reaches the import, and the inspection says the passwords come with it (p35)", async () => {
    const done = await cli(["tenant", "import", file(), "--yes", "--keep-sign-ins"]);
    expect(new URLSearchParams(importQuery).get("keepSignIns")).toBe("true");
    expect(done.out).toContain(
      "2 accounts will be created here with the password the export holds",
    );
  });

  test("with nobody to ask and no --yes, imports nothing and throws the upload away", async () => {
    const done = await cli(["tenant", "import", file()]);
    expect(done.code).toBe(1);
    expect(done.err).toContain("Nothing was imported. Run it again with --yes");
    expect(calls).toContain("DELETE /api/v1/instance/tenant-imports/staged/s1");
    expect(calls).not.toContain("POST /api/v1/instance/tenant-imports/staged/s1/import");
  });

  test.each(["правильная лошадь", "a space at the end ", "crème brûlée à Zürich"])(
    "the passphrase %j reaches each request of an import whole (#1403)",
    async (passphrase) => {
      const done = await cli(
        ["tenant", "import", file(), "--yes", "--slug", "other"],
        {},
        { VOLVEL_EXPORT_PASSPHRASE: passphrase },
      );
      expect(done.err).toBe("");
      expect(done.code).toBe(0);
      expect(passphrases).toEqual([passphrase, passphrase, passphrase]);
    },
  );

  test("a look that is repeated carries the same passphrase each time", async () => {
    lookAnswers = [badGateway, (res) => void res.destroy()];
    const done = await cli(
      ["tenant", "import", file(), "--yes", "--slug", "other"],
      {},
      { VOLVEL_EXPORT_PASSPHRASE: "лошадь правильная " },
    );
    expect(done.code, done.err).toBe(0);
    // The upload, the look three times, and the import, which is sent once.
    expect(passphrases).toEqual(Array(5).fill("лошадь правильная "));
  });

  test("an older instance, which cannot read such a passphrase, is named as the reason", async () => {
    inspection = { ...good, passphraseOk: null, authenticated: null };
    const refused = await cli(
      ["tenant", "import", file(), "--yes"],
      {},
      { VOLVEL_EXPORT_PASSPHRASE: "правильная лошадь" },
    );
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("This instance is older than version 0.15.0");
    expect(calls.at(-1)).toBe("DELETE /api/v1/instance/tenant-imports/staged/s1");
  });

  test("asks first where someone can answer, and a no imports nothing", async () => {
    const no = await cli(["tenant", "import", file()], { confirm: async () => false });
    expect(no.code).toBe(0);
    expect(no.out).toContain("Nothing was imported.");
    expect(calls).not.toContain("POST /api/v1/instance/tenant-imports/staged/s1/import");
    calls = [];
    const yes = await cli(["tenant", "import", file()], { confirm: async () => true });
    expect(yes.out).toContain("Imported big");
  });

  test("an export that cannot come in is said so before anything is asked, with --yes too", async () => {
    inspection = { ...good, passphraseOk: false };
    const wrong = await cli(["tenant", "import", file(), "--yes"]);
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain("The passphrase does not open this export.");
    inspection = { ...good, slugTaken: true };
    const taken = await cli(["tenant", "import", file(), "--yes", "--slug", "other"]);
    expect(taken.err).toContain('The name "other" is taken here.');
    inspection = {
      ...good,
      problem: "The export is damaged: manifest.json is not what was written.",
    };
    const damaged = await cli(["tenant", "import", file(), "--yes"]);
    expect(damaged.err).toContain("The export is damaged");
    expect(calls).not.toContain("POST /api/v1/instance/tenant-imports/staged/s1/import");
  });
});

test("a file is sent as the connection takes it, and what was sent is not kept (#34)", async () => {
  // Node's fetch kept every byte of a streamed body until the request ended: a 3.8 GB import
  // took 3.8 GB of memory and was killed. sendStream must hold far less than it sends.
  let got = 0;
  const sink = createServer((req, res) => {
    req.on("data", (chunk: Buffer) => {
      got += chunk.length;
    });
    req.on("end", () =>
      res.writeHead(201, { "content-type": "application/json" }).end('{"id":"s1"}'),
    );
  });
  await new Promise<void>((done) => sink.listen(0, "127.0.0.1", done));
  const { port } = sink.address() as { port: number };
  const total = 512 * 1024 * 1024;
  const chunk = Buffer.alloc(1 << 16);
  let made = 0;
  const source = new Readable({
    read() {
      // A fresh buffer each time, as a file read gives: kept ones would show in the memory.
      this.push(made < total ? Buffer.from(chunk) : null);
      made += chunk.length;
    },
  });
  // What buffers hold, not the process's resident memory: that also counts memory freed and not
  // yet given back, which varies with the machine's load (it went 14 MB past the limit on CI).
  const before = process.memoryUsage().arrayBuffers;
  let peak = before;
  const watch = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().arrayBuffers);
  }, 20);
  const answer = await sendStream(
    `http://127.0.0.1:${port}/`,
    { "content-length": String(total), "content-type": "application/x-tar" },
    source,
  );
  clearInterval(watch);
  await new Promise<void>((done) => sink.close(() => done()));
  expect(answer.status).toBe(201);
  expect(await answer.json()).toEqual({ id: "s1" });
  expect(got).toBe(total);
  // Kept, it would be at least the whole 512 MB (fetch: 571 MB). Sent as it is read it stays far
  // under, though buffers freed and not yet collected still count: up to about 146 MB on a busy
  // CI runner. Half the file is between the two with room on each side.
  expect(peak - before, "buffers grew by").toBeLessThan(total / 2);
}, 60_000);
