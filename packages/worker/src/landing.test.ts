import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  answerLanding,
  csvField,
  httpLanding,
  ipcLanding,
  Lander,
  type LandingCall,
  LandingError,
  type LandingSession,
  type LandingTransport,
  landRows,
} from "./landing.js";

const SESSION: LandingSession = {
  session: "01900000-0000-7000-8000-000000000001",
  columns: [
    { name: "id", type: "bigint" },
    { name: "name", type: "text" },
    { name: "at", type: "timestamp with time zone" },
    { name: "meta", type: "jsonb" },
  ],
  limits: { rows: 1_000_000, megabytes: 2048, chunkRows: 10_000, chunkBytes: 4 << 20, inFlight: 4 },
};

/** A control plane in memory: takes chunks once by sequence, and can be told to refuse some. */
function fake(
  options: {
    session?: LandingSession;
    /** Answers a chunk's nth try with this error, before taking it. */
    refuse?: (sequence: number, attempt: number) => LandingError | undefined;
    delayMs?: number;
  } = {},
) {
  const taken = new Map<number, string>();
  const tries = new Map<number, number>();
  let inFlight = 0;
  let mostInFlight = 0;
  const calls: string[] = [];
  const transport: LandingTransport = {
    async open() {
      calls.push("open");
      return options.session ?? SESSION;
    },
    async chunk(_session, sequence, body, firstRow) {
      const attempt = (tries.get(sequence) ?? 0) + 1;
      tries.set(sequence, attempt);
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 1));
        const refused = options.refuse?.(sequence, attempt);
        if (refused) throw refused;
        if (taken.has(sequence)) return { taken: false };
        taken.set(sequence, `${firstRow}|${gunzipSync(body).toString("utf8")}`);
        return { taken: true };
      } finally {
        inFlight -= 1;
      }
    },
    async commit(_session, totals) {
      calls.push(`commit ${totals.chunks} ${totals.rows}`);
    },
    async abort(_session, reason) {
      calls.push(`abort ${reason}`);
    },
  };
  return { transport, taken, tries, calls, mostInFlight: () => mostInFlight };
}

describe("the CSV a lander writes", () => {
  it("quotes every value, so an empty text is not a null, and writes each type as Postgres reads it", () => {
    expect(csvField(null, "text")).toBe("");
    expect(csvField(undefined, "bigint")).toBe("");
    expect(csvField("", "text")).toBe('""');
    expect(csvField('say "hi", then\nleave', "text")).toBe('"say ""hi"", then\nleave"');
    expect(csvField(12n ** 20n, "bigint")).toBe('"3833759992447475122176"');
    expect(csvField(1.5, "double precision")).toBe('"1.5"');
    expect(csvField(Number.NaN, "double precision")).toBe('"NaN"');
    expect(csvField(true, "boolean")).toBe('"true"');
    expect(csvField(new Date("2026-12-05T10:00:00Z"), "timestamp with time zone")).toBe(
      '"2026-12-05T10:00:00.000Z"',
    );
    expect(csvField(new Date("2026-12-05T10:00:00Z"), "date")).toBe('"2026-12-05"');
    expect(csvField({ a: [1, "b"] }, "jsonb")).toBe('"{""a"":[1,""b""]}"');
    expect(csvField("text", "jsonb")).toBe('"""text"""');
    expect(csvField(["a", null, 'q"'], "text[]")).toBe('"{""a"",NULL,""q\\""""}"');
  });
});

describe("a lander", () => {
  it("writes a header and the rows in the session's columns, cut into chunks, and commits the totals", async () => {
    const { transport, taken, calls } = fake();
    const totals = await landRows(
      transport,
      (async function* () {
        for (let at = 1; at <= 25; at += 1) yield { name: `n${at}`, id: at };
      })(),
      { chunkRows: 10 },
    );
    expect(totals).toEqual({ chunks: 3, rows: 25 });
    expect(calls).toEqual(["open", "commit 3 25"]);
    const first = taken.get(1) as string;
    expect(first.split("\n")[0]).toBe('1|"id","name","at","meta"');
    expect(first.split("\n")[1]).toBe('"1","n1",,');
    // Each chunk says where it starts in the run.
    expect(taken.get(3)?.startsWith("21|")).toBe(true);
    expect(taken.get(3)?.trim().split("\n")).toHaveLength(6);
  });

  it("cuts a chunk at its size in bytes as well as its rows", async () => {
    const { transport, taken } = fake();
    const lander = await Lander.open(transport, { chunkBytes: 1000 });
    for (let at = 0; at < 30; at += 1) await lander.write({ id: at, name: "x".repeat(90) });
    await lander.commit();
    expect(taken.size).toBeGreaterThan(3);
    for (const chunk of taken.values()) {
      expect(Buffer.byteLength(chunk.slice(chunk.indexOf("|") + 1))).toBeLessThanOrEqual(1000);
    }
  });

  it("refuses a field the table has no column for, and a row larger than a chunk", async () => {
    const lander = await Lander.open(fake().transport, { chunkBytes: 200 });
    await expect(lander.write({ id: 1, nope: 2 })).rejects.toThrow(
      'Row 1 has "nope", which the table has no column for.',
    );
    await expect(lander.write({ name: "y".repeat(500) })).rejects.toThrow(/Row 1 is .* MB as CSV/);
    await expect(lander.writeText(["1"])).rejects.toThrow(
      "Row 1 has 1 values; the table has 4 columns.",
    );
  });

  it("writes a reader's text as it is, in the session's order", async () => {
    const { transport, taken } = fake();
    const lander = await Lander.open(transport);
    await lander.writeText(["7", "seven", null, '{"a":1}']);
    await lander.commit();
    expect(taken.get(1)).toBe('1|"id","name","at","meta"\n"7","seven",,"{""a"":1}"\n');
  });

  it("sends at most as many chunks at once as allowed", async () => {
    const { transport, mostInFlight } = fake({ delayMs: 20 });
    await landRows(
      transport,
      Array.from({ length: 100 }, (_, id) => ({ id })),
      { chunkRows: 5, inFlight: 3 },
    );
    expect(mostInFlight()).toBe(3);
  });

  it("waits when told to, and sends a chunk again after a failure that may pass, with the same sequence", async () => {
    const { transport, tries, taken } = fake({
      refuse: (sequence, attempt) => {
        if (sequence === 1 && attempt <= 2) return new LandingError("busy", 429, 0.05);
        if (sequence === 2 && attempt === 1) return new LandingError("no answer");
        if (sequence === 3 && attempt === 1) return new LandingError("bad gateway", 502);
        return undefined;
      },
    });
    const totals = await landRows(
      transport,
      Array.from({ length: 30 }, (_, id) => ({ id })),
      {
        chunkRows: 10,
        backoffMs: 5,
      },
    );
    expect(totals).toEqual({ chunks: 3, rows: 30 });
    expect([...tries.entries()].sort()).toEqual([
      [1, 3],
      [2, 2],
      [3, 2],
    ]);
    expect(taken.size).toBe(3);
  });

  it("opens again when the answer was lost, as it commits again, and stops at a refusal", async () => {
    const { transport, calls } = fake();
    const answers = [new LandingError("socket hang up"), new LandingError("unavailable", 503)];
    const losing: LandingTransport = {
      ...transport,
      async open() {
        const session = await transport.open();
        const lost = answers.shift();
        if (lost) throw lost;
        return session;
      },
    };
    expect(await landRows(losing, [{ id: 1 }], { backoffMs: 1 })).toEqual({ chunks: 1, rows: 1 });
    expect(calls).toEqual(["open", "open", "open", "commit 1 1"]);

    let asked = 0;
    const refusing = (status?: number): LandingTransport => ({
      ...transport,
      async open() {
        asked += 1;
        throw new LandingError("no", status);
      },
    });
    await expect(landRows(refusing(409), [], { backoffMs: 1 })).rejects.toMatchObject({
      status: 409,
    });
    expect(asked).toBe(1);
    asked = 0;
    await expect(landRows(refusing(), [], { backoffMs: 1 })).rejects.toThrow("no");
    expect(asked).toBe(6);
  });

  it("stops at a refusal, aborts the session with the reason, and keeps nothing it held", async () => {
    const { transport, calls } = fake({
      refuse: (sequence) =>
        sequence === 2
          ? new LandingError('A value does not fit its column (row 12, column "id")', 400)
          : undefined,
    });
    const failed = landRows(
      transport,
      Array.from({ length: 50 }, (_, id) => ({ id })),
      { chunkRows: 10 },
    );
    await expect(failed).rejects.toMatchObject({ status: 400 });
    expect(calls.at(-1)).toBe('abort A value does not fit its column (row 12, column "id")');
    expect(calls.some((call) => call.startsWith("commit"))).toBe(false);
  });

  it("says why the session ended, not the refusal of a chunk that came after it and was answered first", async () => {
    // Chunk 3's value does not fit, so it ends the session; chunk 2, sent at the same time, finds
    // it ended and is answered 409 while chunk 3's answer is still on its way.
    const cause = 'A value does not fit its column (row 21, column "id")';
    const refusing = (): LandingTransport & { calls: string[] } => {
      const calls: string[] = [];
      return {
        calls,
        open: async () => SESSION,
        async chunk(_session, sequence) {
          await new Promise((resolve) => setTimeout(resolve, sequence === 3 ? 40 : 5));
          if (sequence === 3) throw new LandingError(cause, 400);
          if (sequence === 2) throw new LandingError(cause, 409);
          return { taken: true };
        },
        async commit() {
          calls.push("commit");
        },
        async abort(_session, reason) {
          calls.push(`abort ${reason}`);
        },
      };
    };
    const rows = Array.from({ length: 25 }, (_, id) => ({ id }));
    const committing = refusing();
    const lander = await Lander.open(committing, { chunkRows: 10 });
    await lander.writeMany(rows);
    await expect(lander.commit()).rejects.toMatchObject({ status: 400, message: cause });
    expect(committing.calls).toEqual([]);
    // Waiting for room to send a chunk, too.
    const writing = refusing();
    await expect(
      landRows(
        writing,
        Array.from({ length: 45 }, (_, id) => ({ id })),
        {
          chunkRows: 10,
          inFlight: 3,
        },
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(writing.calls).toEqual([`abort ${cause}`]);
  });

  it("gives up on a chunk after its tries", async () => {
    const { transport, tries } = fake({ refuse: () => new LandingError("down", 503 + 1) });
    await expect(
      landRows(transport, [{ id: 1 }], { tries: 3, backoffMs: 1 }),
    ).rejects.toMatchObject({ status: 504 });
    expect(tries.get(1)).toBe(3);
  });

  it("commits no rows as an empty table's worth", async () => {
    const { transport, calls } = fake();
    expect(await landRows(transport, [])).toEqual({ chunks: 0, rows: 0 });
    expect(calls).toEqual(["open", "commit 0 0"]);
  });
});

describe("the transports", () => {
  it("over HTTP, sends a gzipped chunk under the job's path with its attempt, and reads a refusal's words", async () => {
    const seen: { url: string; method: string; headers: Record<string, string>; body: unknown }[] =
      [];
    const http = httpLanding({
      url: "http://cp.test/",
      token: "tok",
      holder: "/runs/r1",
      attempt: 2,
      fetch: async (input, init) => {
        seen.push({
          url: String(input),
          method: String(init?.method),
          headers: init?.headers as Record<string, string>,
          body: init?.body,
        });
        if (String(input).includes("/chunks/2")) {
          return new Response(JSON.stringify({ detail: "Every connection is copying." }), {
            status: 429,
            headers: { "retry-after": "1" },
          });
        }
        return new Response(JSON.stringify({ taken: true }), { status: 200 });
      },
    });
    await http.chunk(SESSION.session, 1, new Uint8Array([1, 2]), 1);
    expect(seen[0]).toMatchObject({
      url: `http://cp.test/api/v1/worker/runs/r1/landing/${SESSION.session}/chunks/1?attempt=2`,
      method: "PUT",
      headers: {
        authorization: "Bearer tok",
        "content-type": "text/csv",
        "content-encoding": "gzip",
        "x-landing-first-row": "1",
      },
    });
    const refused = await http
      .chunk(SESSION.session, 2, new Uint8Array([1]), 11)
      .catch((error) => error);
    expect(refused).toBeInstanceOf(LandingError);
    expect(refused).toMatchObject({ status: 429, retryAfterSeconds: 1 });
    expect(refused.message).toContain("Every connection is copying.");
  });

  it("a landing session must be an id, and a chunk a whole number, before either is part of a path", async () => {
    const seen: string[] = [];
    const http = httpLanding({
      url: "http://cp.test",
      token: "tok",
      holder: "/runs/r1",
      attempt: 1,
      fetch: async (input) => {
        seen.push(String(input));
        return new Response(JSON.stringify({ taken: true }), { status: 200 });
      },
    });
    // What a script's process sends arrives here through `answerLanding`, as it says it.
    const asked = [
      {
        op: "chunk",
        session: "../../../tasks/t2/landing/x",
        sequence: 1,
        body: new Uint8Array([1]),
        firstRow: 1,
      },
      {
        op: "chunk",
        session: `${SESSION.session}/..`,
        sequence: 1,
        body: new Uint8Array([1]),
        firstRow: 1,
      },
      {
        op: "chunk",
        session: SESSION.session,
        sequence: "../../commit",
        body: new Uint8Array([1]),
        firstRow: 1,
      },
      {
        op: "chunk",
        session: SESSION.session,
        sequence: 0,
        body: new Uint8Array([1]),
        firstRow: 1,
      },
      { op: "commit", session: ".\t./.\t./.\t./r2/landing/x", chunks: 1, rows: 1 },
      { op: "commit", session: 7, chunks: 1, rows: 1 },
      { op: "abort", session: `${SESSION.session}?x=1`, reason: "no" },
      {
        op: "chunk",
        session: SESSION.session,
        sequence: 1,
        body: new Uint8Array([1]),
        firstRow: "1\r\nx-extra: 1",
      },
      {
        op: "chunk",
        session: SESSION.session,
        sequence: 1,
        body: new Uint8Array([1]),
        firstRow: 0.5,
      },
    ] as unknown as LandingCall[];
    for (const call of asked) {
      expect(await answerLanding(http, call), JSON.stringify(call)).toEqual({
        ok: false,
        message: expect.stringMatching(
          /Name the landing session|Number the chunks|Number a chunk's first row/,
        ),
      });
    }
    expect(seen).toEqual([]);
    expect(await answerLanding(http, { op: "drop" } as unknown as LandingCall)).toEqual({
      ok: false,
      message: "A landing call is one of open, chunk, commit or abort.",
    });
    const commit = { op: "commit", session: SESSION.session, chunks: 1, rows: 1 } as LandingCall;
    expect(await answerLanding(http, commit)).toEqual({ ok: true });
    expect(seen).toEqual([
      `http://cp.test/api/v1/worker/runs/r1/landing/${SESSION.session}/commit?attempt=1`,
    ]);
  });

  it("through the worker, carries a chunk's bytes and a refusal's status both ways", async () => {
    const { transport, taken } = fake({
      refuse: (sequence, attempt) =>
        sequence === 1 && attempt === 1 ? new LandingError("busy", 429, 0.01) : undefined,
    });
    // The runner's side asks; the worker's side answers on the job's own transport.
    const runner = ipcLanding((call) => answerLanding(transport, structuredClone(call)));
    expect(await landRows(runner, [{ id: 1, name: "a" }])).toEqual({ chunks: 1, rows: 1 });
    expect(taken.get(1)).toContain('"1","a",,');
  });
});
